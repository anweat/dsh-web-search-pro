/**
 * web-search-pro — 增强型、可持久化的扩展网页搜索插件 for DeepSeek Harness.
 *
 * - Multi-backend search routing with automatic fallback (agent-reach style):
 *   ctx.web seam / Exa / DuckDuckGo / Bing / Jina + platform backends
 *   (bili-cli, yt-dlp, sov2ex, opencli, agent-reach).
 * - Persistent SQLite store (MediaCrawler style): search queries + results,
 *   page snapshots, and user-extended per-site extraction rules survive
 *   restarts and are reused within a configurable TTL.
 * - Userscript-style per-site extraction rules ("脚本猫/油猴" style) applied
 *   by the fetch pipeline (Jina Reader → HTTP+extraction → Playwright).
 * - Optional ctx.web provider registration so the built-in web_search /
 *   web_fetch tools can route through this plugin.
 *
 * @module web-search-pro
 */

import type { Context } from '@deepseek-ai/cordis'
import fs from 'node:fs'
import path from 'node:path'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-web'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-settings'
import { Config, resolveConfig, type ResolvedConfig } from './config.ts'
import { SEARCH_CACHE_VERSION } from './cache-key.ts'
import { Store } from './store.ts'
import type { BrowserService } from './browser-service.ts'
import { isLegacyBrowser, usableBrowser, type BrowserGetter } from './browser-access.ts'
import { SearchRouter } from './router.ts'
import { FetchService } from './fetch.ts'
import { registerTools } from './tools.ts'
import { createFetchProvider, createSearchProvider, readProviderState, type ProviderState } from './provider.ts'
import { EvidenceService } from './pipeline/service.ts'
import { buildPromptText } from './prompt.ts'
import { registerSkillWhenAvailable } from './skill.ts'
import { ACTIONS, findAction, flatToolName } from './actions/registry.ts'
import { automationModeOf, resolveWebCall, webCallDecision } from './actions/approval.ts'
import { registerRpc } from './rpc.ts'
import { OverlayStore, overlayFileFor } from './overlay.ts'
import { liveFiberConfig } from './fiber-config.ts'
import { pendingRestart, restartValues } from './restart.ts'
import { longOps } from './long-ops.ts'

export const name = 'web-search-pro'
// `browser` (dsh-browser) is deliberately NOT injected: Cordis 4.0.4 treats every
// `inject` entry as required (the fiber stays PENDING until it exists) and has no
// optional form. It is read per call with `ctx.get('browser')` instead.
export const inject = ['tools', 'systemPrompt']

export { Config }
export type { Config as WebSearchProConfig } from './config.ts'
export { ExaClient } from './exa-client.ts'
export type { ExaSearchRequest, ExaSearchType, ExaResult } from './exa-client.ts'
export { BackendRegistry } from './backend-registry.ts'
export type { Backend, BackendDiagnostic, BackendProbe } from './backend-registry.ts'

export function apply(ctx: Context, config: Config): void {
  const resolved: ResolvedConfig = resolveConfig(config)
  const dbPath = resolved.dbPath
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })

  // 1. Persistent store (closed on plugin unload). On startup, purge search
  //    rows minted with an older cache-key version so stale titles-only ddg
  //    results saved before the snippet-regex fix are never replayed.
  const store = new Store(dbPath, { onDiagnostic: message => { try { ctx.logger(name).warn(message) } catch { /* logging is best-effort */ } } })
  try {
    const purged = store.cleanupLegacySearchCache('search:v' + SEARCH_CACHE_VERSION + ':')
    if (purged.queries > 0) ctx.logger(name).info('web-search-pro: purged ' + purged.queries + ' legacy search rows (' + purged.results + ' results) from cache-key v<=' + (SEARCH_CACHE_VERSION - 1))
  } catch { /* non-fatal */ }
  ctx.effect(() => () => store.close())

  // 2. Browser service (provided by dsh-browser) is OPTIONAL and resolved lazily
  //    on every call: enabling/disabling dsh-browser after load is picked up
  //    (a host may still need a restart to load a newly installed plugin), and
  //    a removed service is never held on to. `ctx.get` returns undefined unless
  //    the providing fiber is active.
  const getBrowser: BrowserGetter = () => ctx.get('browser') as BrowserService | undefined

  // 3. Hot-reloadable config source. The plugin's Config schema marks live
  //    fields `volatile()` (schemastery), so the Host re-resolves this entry's
  //    config in place on every profile-patch edit and the fiber's resolved config
  //    (`effectiveConfig` on cordis 4.1, `config` on 4.0.x; see fiber-config.ts) reflects the new values without a remount. Every operation
  //    therefore reads through the SAME stable `dynamic` closure that
  //    dereferences the live config per call — hot-reloaded sections reach
  //    every consumer.
  //    Cordis 4.1 (dsh 0.2.2) keeps the RAW input in `fiber.config` (undefined for an unconfigured entry, no schema
  //    defaults, no hooks) and publishes the resolved object as `fiber.effectiveConfig`; 4.0.x has only `config`, and it
  //    is already resolved. Hence effectiveConfig first, then config, then {} (see fiber-config.ts).
  const baseline = (): ResolvedConfig => resolveConfig(liveFiberConfig<Config>(ctx.fiber))
  //    The agent overlay: run-time settings an agent may change (config.* actions), merged over the profile configuration on
  //    every read, so each consumer of `dynamic` sees them at once. It lives beside the database; whether an id is a registered
  //    source is the router's registry (built below, so it is read through `routerRef`; until then every id passes).
  let routerRef: SearchRouter | undefined
  const overlay = new OverlayStore({
    file: overlayFileFor(dbPath),
    baseline,
    known: id => routerRef === undefined || routerRef.registry.routeId(id) !== undefined || Object.hasOwn(baseline().customPlatforms ?? {}, id),
    knownSignature: () => String(routerRef?.registry.revision ?? -1),
  })
  const dynamic = (): ResolvedConfig => overlay.effective()
  //    Fields only read at start-up (restart.ts): what they were when the plugin mounted, to tell when the configuration moved on.
  const mountedValues = restartValues(resolved)
  const pending = () => { try { return pendingRestart(mountedValues, restartValues(baseline())) } catch { return [] } }

  // 4. Services.
  const router = new SearchRouter(ctx, resolved, store, dynamic, getBrowser)
  routerRef = router
  ctx.effect(() => () => router.dispose())
  const fetchSvc = new FetchService(store, dynamic, getBrowser, signal => router.deepseekAccess(signal))

  //    The settings card's private RPC channel (live readiness, "Try it" of a custom CLI); only where the Host has the transport.
  registerRpc(ctx, { router, store, dynamic, overlay, pendingRestart: pending, longOps })

  // 5. Tools: `web_index` + `web_call` (or one tool per action with toolSurface=flat). The bundled
  //    `dsh-web-search-pro` skill is registered only when the Host has a skill registry. It must not be
  //    a declared `inject` (Cordis 4.0.4 would hang the plugin without it); without it the web_index
  //    root carries a compact guide instead.
  const skill = registerSkillWhenAvailable(ctx)
  //    One evidence service serves search.run and the ctx.web provider (it keeps no per-call state).
  const evidence = new EvidenceService({ router, fetch: fetchSvc, store, dynamic })
  const providerState = (): ProviderState => readProviderState({ web: ctx.get('web'), registered: providerRegistered, id: dynamic().providerId, evidence: dynamic().provider.evidence })
  registerTools({ ctx, config: resolved, dynamic, store, router, fetch: fetchSvc, browser: getBrowser, evidence, providerState, skillAvailable: skill.isAvailable, overlay, pendingRestart: pending })

  //    Approval is decided per ACTION: web_call (and each flat tool) is resolved to its action first, so the user
  //    is asked about `cache.clear` or `sources.install bili`, not about a generic dispatcher. The old tools were
  //    gated by name from dsh-browser's hook; that hook cannot see inside web_call, so the rules live here and
  //    read dsh-browser's automationMode when the service is present (see actions/approval.ts).
  ctx.on('tools/pre-execute', async (exec, next) => {
    const downstream = await next()
    if (downstream.kind !== 'allow') return downstream
    const call = resolveWebCall(exec.name, exec.arguments)
    if (call?.kind !== 'action') return downstream
    const action = findAction(call.action)
    if (!action || action.approval === 'none') return downstream
    return webCallDecision(call.action, call.args, await automationModeOf(usableBrowser(getBrowser())))
  })

  // 5. Optional ctx.web provider registration (opt-in: `registerProvider`). The Host picks a provider only when the `web`
  //    entry pins its id (`searchProvider` / `fetchProvider`, or DSH_WEB_SEARCH_PROVIDER / DSH_WEB_FETCH_PROVIDER), or when it
  //    is the only usable one; two usable providers without a pin make every built-in web_search fail (WEB_PROVIDER_AMBIGUOUS),
  //    which is why registering is never the default. Once selected, the built-in web_search returns this plugin's evidence
  //    pack (`provider.evidence`) and web_fetch its budgeted pages. Registration is effect-scoped per fiber.
  const web = ctx.get('web')
  let providerRegistered = false
  if (web && resolved.registerProvider) {
    web.registerSearchProvider(createSearchProvider({ router, evidence: () => evidence, dynamic, id: () => dynamic().providerId, surface: resolved.toolSurface }))
    web.registerFetchProvider(createFetchProvider({ fetch: fetchSvc, dynamic, id: () => dynamic().providerId, surface: resolved.toolSurface }))
    providerRegistered = true
  }

  // 6. System prompt guidance; the text thunk runs at assembly time so the
  //    browser_* paragraph tracks the browser service's current presence.
  ctx.systemPrompt.section({
    name: 'tool:web-search-pro',
    order: 112,
    text: () => buildPromptText(usableBrowser(getBrowser()) !== undefined),
  })

  // 7. Apply marker for diagnostics (proves live registration).
  if (resolved.verbose) {
    try {
      const markerPath = path.join(path.dirname(dbPath), 'apply.log')
      fs.appendFileSync(markerPath, JSON.stringify({
        ts: new Date().toISOString(),
        plugin: name,
        dbPath,
        toolSurface: resolved.toolSurface,
        tools: resolved.toolSurface === 'flat' ? ACTIONS.map(flatToolName) : ['web_index', 'web_call'],
        provider: resolved.registerProvider ? resolved.providerId : undefined,
        engines: resolved.engines,
        browser: getBrowser() === undefined ? 'absent' : isLegacyBrowser(getBrowser()) ? 'legacy' : 'present',
      }) + '\n', 'utf8')
    } catch { /* marker is best-effort */ }
  }

  ctx.logger(name).info('web-search-pro loaded: db=' + dbPath + ' engines=[' + resolved.engines.join(',') + ']')
}

// The loader unwraps `default` before reading Config. A named export alone
// leaves the rc.2 entry without a schema-derived configuration form.
export default { name, inject, Config, apply }
