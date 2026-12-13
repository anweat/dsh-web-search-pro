/**
 * The web-search-pro services and the MCP tool set, without Cordis.
 *
 * Builds the same objects `index.ts` builds inside dsh (store, overlay, router, fetch, evidence) against a
 * {@link createShimContext} context, and projects the action registry onto MCP tools:
 *
 * | tool          | runs                                                       | side |
 * |---------------|------------------------------------------------------------|------|
 * | `web_search`  | `search.run` (evidence pack with `task`, plain list without) | read |
 * | `web_fetch`   | `read.fetch`                                               | read |
 * | `web_index`   | the catalog (no action runs)                               | read |
 * | `web_call`    | read-only actions only (see access.ts)                     | read |
 * | `web_admin`   | every other action: installs, writes, deletes, cache.clear | write|
 * | `browser_*`   | the in-process dsh-browser's own two tools, when loaded    | write|
 *
 * Differences from the dsh plugin, all deliberate:
 * - no credentials service: keys come from the process environment under the plugin's own variable names;
 * - no Host search seam: the `seam` source is always disabled (DeepSeek's API source works as before);
 * - no dsh approval prompt: write actions are split off into `web_admin`, which checks with an {@link Approver}
 *   (approval.ts: MCP elicitation by default, the client's own per-tool prompt only when configured) before running.
 * @module web-search-pro/mcp/host
 */

import fs from 'node:fs'
import path from 'node:path'
import { resolveConfig, type Config, type ResolvedConfig } from '../config.ts'
import { SEARCH_CACHE_VERSION } from '../cache-key.ts'
import { Store } from '../store.ts'
import type { BrowserService } from '../browser-service.ts'
import { browserState, usableBrowser, type BrowserGetter } from '../browser-access.ts'
import { SearchRouter } from '../router.ts'
import { FetchService } from '../fetch.ts'
import { EvidenceService } from '../pipeline/service.ts'
import { OverlayStore, overlayFileFor } from '../overlay.ts'
import { ownRuntimeOf } from '../own/runtime.ts'
import { ACTIONS, findAction } from '../actions/registry.ts'
import { renderIndex } from '../actions/index-view.ts'
import { renderEnvelope, runAction } from '../actions/run.ts'
import { DEFAULT_FETCH_CHARS } from '../actions/format.ts'
import { INDEX_PARAMETERS } from '../tool-defs.ts'
import type { ActionEnvelope, ActionServices } from '../actions/types.ts'
import { createShimContext } from './ctx.ts'
import type { ShimCredentials } from './dsh-credentials.ts'
import { adminActions, isReadOnlyAction, readOnlyActions } from './access.ts'
import { toJsonSchema, type JsonSchemaObject } from './schema.ts'
import type { LoadedBrowser } from './browser.ts'
import type { Approver } from './approval.ts'

/** The source that only exists inside dsh (the Host's own DeepSeek search). */
export const SEAM_SOURCE = 'seam'

/** Config keys that hold a secret literal: ignored here, keys come from the environment only. */
export const SECRET_LITERAL_KEYS = ['exaApiKey', 'jinaApiKey', 'bochaApiKey', 'githubToken', 'twitterAuthToken', 'twitterCt0'] as const

export interface ToolAnnotations { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }

export interface ToolResult { text: string; isError: boolean; value?: unknown }

export interface McpTool {
  name: string
  description: string
  inputSchema: JsonSchemaObject
  annotations: ToolAnnotations
  /** `read` tools never change stored state; `write` tools may. */
  side: 'read' | 'write'
  handler(args: Record<string, unknown>, extra?: { signal?: AbortSignal }): Promise<ToolResult>
}

export interface WebHostOptions {
  dbPath: string
  /** Plain search configuration (the dsh `web-search-pro` entry keys). Secret literals are dropped. */
  config?: Record<string, unknown>
  /** The in-process browser, when one was loaded. */
  browser?: LoadedBrowser
  /** Why the browser is not there (shown by web_index and sources.status-like messages). */
  browserReason?: string
  /** Read-only view of source keys loaded from the dsh credential store (dsh-credentials.ts). */
  credentials?: ShimCredentials
  /** Checked before every web_admin action. Without one, web_admin runs (tests and embedders that gate elsewhere). */
  approve?: Approver
  /** Offer web_admin at all (false in the read-only approval mode). Default true. */
  admin?: boolean
  /** One line on how writes are approved, for web_index. */
  approvalNote?: () => string
  log?: (line: string) => void
}

export interface WebHost {
  tools: McpTool[]
  config: () => ResolvedConfig
  /** Names of secret literal keys found in the config and ignored (names only, never values). */
  ignoredSecrets: string[]
  close(): Promise<void>
}

/** Drop secret literals from a plain configuration (top-level keys and `keyedSources.*.apiKey`). Returns the names dropped. */
export function stripSecretLiterals(config: Record<string, unknown>): { config: Record<string, unknown>; dropped: string[] } {
  const out: Record<string, unknown> = { ...config }
  const dropped: string[] = []
  for (const key of SECRET_LITERAL_KEYS) if (out[key] !== undefined) { delete out[key]; dropped.push(key) }
  const keyed = out.keyedSources
  if (keyed && typeof keyed === 'object' && !Array.isArray(keyed)) {
    const copy: Record<string, unknown> = {}
    for (const [id, spec] of Object.entries(keyed as Record<string, unknown>)) {
      if (spec && typeof spec === 'object' && 'apiKey' in (spec as object)) {
        const { apiKey: _drop, ...rest } = spec as Record<string, unknown>
        copy[id] = rest
        dropped.push(`keyedSources.${id}.apiKey`)
      } else copy[id] = spec
    }
    out.keyedSources = copy
  }
  return { config: out, dropped }
}

/** The configuration with `seam` disabled, whatever the file or the agent overlay say. */
export function withoutSeam(config: ResolvedConfig): ResolvedConfig {
  const sources = config.sources ?? {}
  const disabled = sources.disabled ?? []
  if (disabled.includes(SEAM_SOURCE)) return config
  return { ...config, sources: { ...sources, disabled: [...disabled, SEAM_SOURCE] } }
}

const CALL_INPUT = toJsonSchema({
  action: { type: 'string', required: true, description: 'Action name, e.g. search.run.' },
  args: { type: 'object', additionalProperties: true, description: 'Action arguments (web_index({action}) shows the schema).' },
})

export function createWebHost(options: WebHostOptions): WebHost {
  const log = options.log ?? (() => {})
  const { config: fileConfig, dropped } = stripSecretLiterals(options.config ?? {})
  const userConfig = { ...fileConfig, dbPath: options.dbPath, registerProvider: false } as unknown as Config
  const resolved = withoutSeam(resolveConfig(userConfig))
  fs.mkdirSync(path.dirname(resolved.dbPath), { recursive: true })

  const store = new Store(resolved.dbPath, { onDiagnostic: message => log('store: ' + message) })
  try { store.cleanupLegacySearchCache('search:v' + SEARCH_CACHE_VERSION + ':') } catch { /* non-fatal */ }

  const loaded = options.browser
  const getBrowser: BrowserGetter = () => loaded?.service as BrowserService | undefined
  const ctx = createShimContext({ browser: getBrowser, log, ...options.credentials ? { credentials: options.credentials } : {} })

  const baseline = (): ResolvedConfig => withoutSeam(resolveConfig(userConfig))
  let routerRef: SearchRouter | undefined
  const overlay = new OverlayStore({
    file: overlayFileFor(resolved.dbPath),
    baseline,
    known: id => routerRef === undefined || routerRef.registry.routeId(id) !== undefined || Object.hasOwn(baseline().customPlatforms ?? {}, id),
    knownSignature: () => String(routerRef?.registry.revision ?? -1),
  })
  const dynamic = (): ResolvedConfig => withoutSeam(overlay.effective())
  const router = new SearchRouter(ctx as never, resolved, store, dynamic, getBrowser)
  routerRef = router
  const fetchSvc = new FetchService(store, dynamic, getBrowser, () => router.deepseekAccess())
  const evidence = new EvidenceService({ router, fetch: fetchSvc, store, dynamic })

  const services: ActionServices = {
    config: resolved, dynamic, store, router, fetch: fetchSvc, browser: getBrowser, overlay,
    evidence: () => evidence,
    outputCap: () => dynamic().fetchDefaultChars ?? DEFAULT_FETCH_CHARS,
  }

  const run = async (action: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> => {
    const envelope: ActionEnvelope = await runAction(action, args, { ...services, signal: signal ?? new AbortController().signal, sessionId: 'mcp' })
    return { text: renderEnvelope(envelope, args), isError: !envelope.ok, value: envelope }
  }
  const refuse = (action: string, message: string, hint: string): ToolResult => {
    const envelope: ActionEnvelope = { ok: false, action, error: { code: 'POLICY_DENIED', message, hint } }
    return { text: renderEnvelope(envelope), isError: true, value: envelope }
  }
  const argsOf = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

  const searchAction = findAction('search.run')!
  const fetchAction = findAction('read.fetch')!
  const readList = readOnlyActions()
  const adminList = adminActions()

  const browserNote = (): string => {
    if (!loaded) return 'Browser: unavailable here (' + (options.browserReason ?? 'not loaded') + '); read.snapshot, login platforms and rendering do not work.'
    const state = browserState(getBrowser())
    return state.state === 'ready' ? 'Browser: in-process dsh-browser loaded; browser_index / browser_call drive it directly.' : 'Browser: ' + state.state + (state.reason ? ' (' + state.reason + ')' : '')
  }
  const routing = (): string => [
    '',
    'MCP routing: search.run is also the tool web_search, read.fetch is web_fetch. web_call runs read-only actions only: ' + readList.join(', ') + '.',
    (options.admin === false ? 'Write actions are not available on this server (read-only): ' : 'Write actions run through web_admin, each after the user\'s approval: ') + adminList.join(', ') + '.',
    ...options.approvalNote ? [options.approvalNote()] : [],
    'The seam source (dsh\'s built-in search) does not exist here; keys come from environment variables only.',
    browserNote(),
  ].join('\n')

  const tools: McpTool[] = [
    {
      name: 'web_search',
      side: 'read',
      description: 'Search the web. With `task` (one-sentence goal) and optionally `profile`/`needs`/`constraints`: an evidence pack of only the passages that answer the needs, with evidenceIds, citations and explicit gaps. Without `task`: a plain ranked source list. `platform` searches one platform instead. Same action as web_call search.run.',
      inputSchema: toJsonSchema(searchAction.params as Record<string, unknown>),
      annotations: { title: 'Web search (evidence pack)', readOnlyHint: true, openWorldHint: true },
      handler: (args, extra) => run('search.run', argsOf(args), extra?.signal),
    },
    {
      name: 'web_fetch',
      side: 'read',
      description: 'Fetch one URL as readable text (Jina reader / HTTP + extraction rules / browser rendering when available). Long pages: continue with offset=nextOffset. Same action as web_call read.fetch.',
      inputSchema: toJsonSchema(fetchAction.params as Record<string, unknown>),
      annotations: { title: 'Fetch a web page', readOnlyHint: true, openWorldHint: true },
      handler: (args, extra) => run('read.fetch', argsOf(args), extra?.signal),
    },
    {
      name: 'web_index',
      side: 'read',
      description: 'Web search and reading index. No args: groups. {group}: its actions. {action}: one schema. {query}: keyword search. Says which actions web_call (read-only) and web_admin (writes) run.',
      inputSchema: toJsonSchema(INDEX_PARAMETERS as unknown as Record<string, unknown>),
      annotations: { title: 'Web capability index', readOnlyHint: true, openWorldHint: false },
      async handler(args) {
        const a = argsOf(args) as { group?: string; action?: string; query?: string }
        const env = { skillAvailable: false, browserReady: browserState(usableBrowser(getBrowser())).state === 'ready', ownPlatforms: ownRuntimeOf(store).platforms.indexLines() }
        const value = renderIndex(a, env)
        let text = value.text
        if (value.level === 'root') text += '\n' + routing()
        else if (value.level === 'action' && a.action && findAction(a.action)) text += '\n(run with ' + (isReadOnlyAction(a.action) ? 'web_call' : 'web_admin') + ')'
        return { text, isError: false, value: { ...value, text } }
      },
    },
    {
      name: 'web_call',
      side: 'read',
      description: 'Run one READ-ONLY web action: search.*, read.*, history.list|replay|expand|export, sources.status|deps, rules.list|export, cache.stats, platforms.list|guide|try, config.inspect|export. Writes go to web_admin. INVALID_ARGS replies carry the schema.',
      inputSchema: CALL_INPUT,
      annotations: { title: 'Run a read-only web action', readOnlyHint: true, openWorldHint: true },
      async handler(args, extra) {
        const a = argsOf(args)
        const action = typeof a.action === 'string' ? a.action : ''
        if (findAction(action) && !isReadOnlyAction(action)) return refuse(action, `${action} changes stored state or the machine; web_call runs read-only actions only`, options.admin === false ? 'This server is read-only; tell the user.' : `Call web_admin({action:"${action}", args}) instead; the user is asked to approve it.`)
        return run(action, argsOf(a.args), extra?.signal)
      },
    },
    {
      name: 'web_admin',
      side: 'write',
      description: 'Run one web action that WRITES or installs: sources.install, rules.upsert|remove|import, history.delete, cache.clear, platforms.create|update|note|direction|entry|rate|login|revert|remove, config.set_order|set_confidence|upsert_cli|remove_cli|reset. Each call needs the user\'s approval (asked through the client, or refused when it cannot be asked: then tell the user, do not retry). Read-only actions go to web_call.',
      inputSchema: CALL_INPUT,
      annotations: { title: 'Run a web action that changes state', readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      async handler(args, extra) {
        const a = argsOf(args)
        const action = typeof a.action === 'string' ? a.action : ''
        if (findAction(action) && isReadOnlyAction(action)) return refuse(action, `${action} is read-only; web_admin runs write actions only`, `Call web_call({action:"${action}", args}) instead.`)
        if (findAction(action) && options.approve) {
          const verdict = await options.approve(action, argsOf(a.args), extra?.signal)
          if (!verdict.ok) return refuse(action, verdict.message, verdict.hint)
        }
        return run(action, argsOf(a.args), extra?.signal)
      },
    },
  ]
  if (options.admin === false) tools.splice(tools.findIndex(tool => tool.name === 'web_admin'), 1)

  if (loaded) {
    for (const tool of loaded.tools) {
      tools.push({
        name: tool.name,
        side: tool.name === 'browser_index' ? 'read' : 'write',
        description: tool.description,
        inputSchema: tool.inputSchema as JsonSchemaObject,
        annotations: (tool.annotations ?? {}) as ToolAnnotations,
        handler: (args, extra) => tool.handler(args, extra),
      })
    }
  }

  // Every action is reachable through exactly one of web_call / web_admin.
  if (readList.length + adminList.length !== ACTIONS.length) throw new Error('action split does not cover the registry')

  return {
    tools,
    config: dynamic,
    ignoredSecrets: dropped,
    async close() {
      try { router.dispose() } catch { /* best-effort */ }
      try { store.close() } catch { /* best-effort */ }
      if (loaded) { try { await loaded.close() } catch { /* best-effort */ } }
    },
  }
}
