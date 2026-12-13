/**
 * Search orchestration: engine ordering/fallback (agent-reach style routing),
 * optional parallel multi-engine merging, SQLite caching, and persistence.
 * @module web-search-pro/router
 */

import type { Context } from '@deepseek-ai/cordis'
import type { WebRuntime, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { Store } from './store.ts'
import type { ResolvedConfig } from './config.ts'
import { effectiveChain } from './default-chain.ts'
import { OPENCLI_SITE_OF } from './cli/opencli-sites.ts'
import { opencliProfileOf } from './cli/opencli-profile.ts'
import { attachSuggestions, expectedLoginProfile, loginScopeOf, mergeSuggestions, suggestionsOfError, suggestionsText } from './login-profile.ts'
import type { LoginSuggestion } from './engine-error.ts'
import {
  EngineError, OPENCLI_PLATFORMS,
  type Engine, type EngineDeps, type SearchOutcome, type EngineSearchOptions, type UsageRecorder,
} from './engines.ts'
import { customCliAdapter, customCliProviderId, customKeyProblem, customPlatformAdapter } from './providers/platforms.ts'
import { ownPlatformAdapter } from './own/engine.ts'
import { ownRuntimeOf, type OwnRuntime } from './own/runtime.ts'
import type { ChainEntryReport, ChainReport } from './cli/chain.ts'
import { customCliPlatformIssues, isBackendId, platformBackendIssues } from './cli/chains-spec.ts'
import { DEFAULT_CUSTOM_CONFIDENCE, resolveCliAdapters } from './cli/spec.ts'
import { PlatformFailedError, SourceUnavailableError } from './providers/unavailable.ts'
import { defaultProviderRegistry, costTierOf, routeIdOf, type CostTier, type ProbeEnv, type ProviderDescriptor, type Readiness, type ProviderRegistry } from './providers/index.ts'
import { BOCHA_FALLBACK_KEY_ENV, BOCHA_KEY_ENV } from './providers/bocha.ts'
import { OPENALEX_KEY_ENV } from './providers/openalex.ts'
import { SEMANTICSCHOLAR_KEY_ENV } from './providers/semanticscholar.ts'
import { ANYSEARCH_KEY_ENV } from './providers/anysearch.ts'
import { YOUCOM_KEY_ENV } from './providers/youcom.ts'
import { KEYED_SOURCE_ENVS } from './providers/keyed.ts'
import { DEEPSEEK_DEFAULT_BASE, DEEPSEEK_ROUTE_ID } from './providers/deepseek.ts'
import { currentRoute, hostAuthorize, hostDeepSeekAuth, hostRequest, hostState, pluginCredential, type DeepSeekCredential, type DeepSeekCredentialState } from './deepseek-auth.ts'
import { resolveBudget, UsageLedger, type RequestBudgetState, type RequestTicket } from './pipeline/ledger.ts'
import { resolveSources, type SourceBudgetInput } from './pipeline/sources-spec.ts'
import { normQuery, shapeSources } from './util.ts'
import { LruCache } from './memory-cache.ts'
import type { BrowserService } from './browser-service.ts'
import { toBrowserGetter, type BrowserGetter } from './browser-access.ts'
import { createPlatformCacheKey, createSearchCacheKey } from './cache-key.ts'
import { allAttemptsBenign, allAttemptsEmpty, BackendRegistry, NoBackendError, type Backend, type BackendAttempt, type BackendDiagnostic } from './backend-registry.ts'
import { ExaClient, type ExaResult } from './exa-client.ts'
import { SingleFlight } from './singleflight.ts'
import { mergeCandidates, provenanceOf, type ProviderOutput } from './pipeline/candidates.ts'
import { guaranteeSeats } from './pipeline/confidence.ts'
import { fuseCandidates } from './pipeline/fusion.ts'
import type { ProviderCall, ProviderOutcome } from './pipeline/run.ts'
import type { ProviderStatus } from './pipeline/plan.ts'

export interface RouterSearchOptions {
  query: string
  /** Engine ids to try, in order. Defaults to config.engines. */
  engines?: string[]
  count: number
  /** Bypass the fresh-cache lookup. */
  fresh: boolean
  /** Run all requested engines in parallel and merge results. */
  multi: boolean
  signal: AbortSignal | undefined
  /** True when called from the ctx.web provider (prevents seam recursion). */
  skipSeam?: boolean
  /** Native Exa search controls; ignored by other engines. */
  exa?: EngineSearchOptions['exa']
  /**
   * Search ONE platform provider (`search.run platform=`): the same registry-backed run as a web engine, with the
   * platform's own cache key, history kind `platform` and an unavailable provider reported as an error. `engines`,
   * `multi` and `exa` are ignored; `query` may be empty for a feed. `authProfile` / `rulePack` fall back to `browserBindings`.
   */
  platform?: PlatformRequest
  /** Browser login profiles (ids) the platform searches of this call may use; the browser's own scope is the default. */
  loginScope?: string[]
}

export interface PlatformRequest {
  /** Platform id (route id, alias or full provider id, or a `customPlatforms` key). */
  id: string
  /** `rss` only: the feed URL (a feed URL in `query` is accepted too). */
  url?: string
  authProfile?: string
  rulePack?: string
}

/** A result row as the router returns it; `via`, `confidence` and `tag` appear for custom CLIs and for sources with a confidence below 1. */
export type RouterSource = { url: string; title?: string; snippet?: string; publishedAt?: string; via?: string; confidence?: number; tag?: string }

export interface RouterSearchResult {
  content?: string
  sources: RouterSource[]
  engine: string
  enginesTried: string[]
  fromCache: boolean
  /** Sources available before slicing to `count` (>= sources.length); drives `truncated`. */
  availableCount?: number
  /** Human-readable explanation of why the router fell back to `engine` (P1-1). */
  fallbackNote?: string
  /** Platform search: the backend of its chain that answered (`bili`, `browser-opencli`). */
  backend?: string
  /** Login problems met on the platforms of this search (never cached): the caller shows them before the results. */
  loginSuggestions?: LoginSuggestion[]
}

/** Where a result came from, as it is stored in `results.extra` and read back on a cache hit. */
type RowOrigin = { via?: string; tag?: string; confidence?: number }

function originExtra(origin: RowOrigin): { origin?: RowOrigin } {
  return origin.via || origin.tag || origin.confidence !== undefined ? { origin } : {}
}

function originFromExtra(extra: string | null | undefined): RowOrigin {
  if (!extra) return {}
  try {
    const origin = (JSON.parse(extra) as { origin?: RowOrigin }).origin
    return origin && typeof origin === 'object'
      ? { ...typeof origin.via === 'string' ? { via: origin.via } : {}, ...typeof origin.tag === 'string' ? { tag: origin.tag } : {}, ...typeof origin.confidence === 'number' ? { confidence: origin.confidence } : {} }
      : {}
  } catch { return {} }
}

type SearchInput = { query: string; count: number; signal?: AbortSignal; skipSeam: boolean; options?: EngineSearchOptions }

/** One provider as `sources.status` reports it: the registry descriptor plus local readiness by dimension. */
export interface ProviderReport {
  id: string
  /** Id used in tool output and history (the first alias, else `id`). */
  route: string
  aliases: string[]
  label: string
  /** `web` engine or `platform` (a site / community, `search.run platform=<route>`). */
  kind: 'web' | 'platform'
  /** Platform: the site domains it covers (a hard `site` constraint on one selects it). */
  domains?: string[]
  /** The dsh-browser method it runs through; absent = it does not need the browser. */
  needsBrowser?: string
  operations: string[]
  taskProfiles: string[]
  languages: string[]
  regions: string[]
  resultKinds: string[]
  sourceFamily?: string
  requirements: (Omit<ProviderDescriptor['requirements'][number], 'env'> & { env?: string[] })[]
  supportedFilters: string[]
  costModel: ProviderDescriptor['costModel']
  /** What it costs the user: `anonymous`, `free-quota` or `paid`; for a provider with two routes (Exa) the tier of the route that would run now. */
  costTier: CostTier
  /** Request budget (`sources.budget`): cap, used and remaining; only for a source that has one. */
  budget?: RequestBudgetState
  /** Not verified against the live service (descriptor.verification). */
  unverified?: boolean
  /** "常用": the plugin's recommended source (descriptor.common). With a resolved key it leads the default order. */
  common?: boolean
  /** Confidence (0..1) of what this source returns: 1 for a built-in source unless `sources.confidence` says otherwise; a custom CLI has its spec's. */
  confidence: number
  /** Platforms with an ordered backend chain: each backend, in order, with its readiness or the reason it is skipped. */
  chain?: (ChainEntryReport & { confidence: number })[]
  readiness: Readiness & { state?: ChainReport['state']; lastLocalCheck: string; lastRemoteSuccess?: string; lastError?: string; cooldownUntil?: string }
}

export class SearchRouter {
  /** In-flight de-duplication of identical non-fresh requests (C3). */
  private readonly searchFlights = new SingleFlight<RouterSearchResult>()
  private readonly getBrowser: BrowserGetter
  private readonly backends: BackendRegistry<SearchInput, SearchOutcome>
  /** Backend ids this router created from the registry (a stub a test installed under another id is never touched). */
  private readonly owned = new Set<string>()
  private syncedRevision = -1
  /** Custom platforms (settings `customPlatforms`) this router registered: key -> spec signature + unregister. A key the registry refused stays here with its problem so it is not retried on every call. */
  private readonly custom = new Map<string, { sig: string; off: () => void; problem?: string }>()
  /** User-defined CLI adapters (settings `cliAdapters`) this router registered as `custom-cli:<id>` platforms, with the diagnostics of the entries it ignored. */
  private readonly customCli = new Map<string, { sig: string; off: () => void; problem?: string }>()
  private cliAdapterDiagnostics: string[] = []
  /** Own platforms (platforms.*) this router registered: id -> what the registration shows (name, domains) + unregister. */
  private readonly own = new Map<string, { sig: string; off: () => void; problem?: string }>()
  private readonly ownRuntime: OwnRuntime
  /** Confidence of each registered custom CLI by route id (its spec's, default 0.5), rebuilt with the registrations. */
  private customConfidence = new Map<string, number>()
  /** Latest local probe per route id (read by providerStatuses for the credential dimension). */
  private readonly readiness = new Map<string, Readiness>()
  /** Last real call per route id: feeds the health dimension (never inferred from a local probe). */
  private readonly outcomes = new Map<string, { ok: boolean; at: string; message?: string; code?: string }>()

  constructor(
    private readonly ctx: Context,
    private readonly config: ResolvedConfig,
    private readonly store: Store,
    private readonly dynamic: () => ResolvedConfig = () => config,
    browser?: BrowserService | BrowserGetter,
    private readonly memory = new LruCache<RouterSearchResult>(config.memoryCacheEntries),
    readonly registry: ProviderRegistry = defaultProviderRegistry,
  ) {
    this.getBrowser = toBrowserGetter(browser)
    this.ownRuntime = ownRuntimeOf(store)
    this.backends = new BackendRegistry({ cooldownMs: 30_000 })
    this.syncBackends()
  }

  /** Mirror the registry into the backend registry: new providers appear, unregistered ones stop being scheduled. */
  private syncBackends(): void {
    this.syncCustomPlatforms()
    if (this.syncedRevision === this.registry.revision) return
    this.syncedRevision = this.registry.revision
    const wanted = new Map(this.registry.list({ operation: 'search' }).map(a => [routeIdOf(a.descriptor), a.descriptor] as const))
    for (const id of [...this.owned]) if (!wanted.has(id)) { this.backends.unregister(id); this.owned.delete(id) }
    for (const id of wanted.keys()) if (!this.backends.has(id)) { this.backends.register(this.backendFor(id)); this.owned.add(id) }
  }

  /**
   * Keep the registry's custom platform providers equal to the settings: new keys register, edited ones are replaced,
   * removed ones unregister (the revision bump then makes {@link syncBackends} drop their backends). A key that clashes
   * with a provider already registered is not registered (a user platform never replaces a built-in source); see {@link customPlatformProblems}.
   */
  private syncCustomPlatforms(): void {
    const specs = this.dynamic().customPlatforms ?? {}
    const next = new Map(Object.entries(specs).map(([key, spec]) => [key, JSON.stringify(spec)] as const))
    for (const [key, entry] of [...this.custom]) if (next.get(key) !== entry.sig) { entry.off(); this.custom.delete(key) }
    for (const [key, sig] of next) {
      if (this.custom.has(key)) continue
      const problem = customKeyProblem(key)
      if (problem) { this.custom.set(key, { sig, off: () => {}, problem }); continue }
      try { this.custom.set(key, { sig, off: this.registry.register(customPlatformAdapter(key, specs[key]!)) }) } catch (error) { this.custom.set(key, { sig, off: () => {}, problem: 'custom platform "' + key + '" was not registered: ' + (error instanceof Error ? error.message : String(error)) }) }
    }
    this.syncCustomCliAdapters()
    this.syncOwnPlatforms()
  }

  /**
   * The same for own platforms (platforms.*), read from the store: a new platform registers, an edit of its name or domains re-registers it,
   * a removed one unregisters. An id that a built-in source or a `customPlatforms` key already owns is not registered (and is reported).
   */
  private syncOwnPlatforms(): void {
    const next = new Map(this.ownRuntime.platforms.list().map(record => [record.platform.id, record.platform] as const))
    for (const [id, entry] of [...this.own]) {
      const platform = next.get(id)
      if (!platform || JSON.stringify([platform.name, platform.domains]) !== entry.sig) { entry.off(); this.own.delete(id); if (!platform) this.ownRuntime.gate.forget(id) }
    }
    for (const [id, platform] of next) {
      if (this.own.has(id)) continue
      const sig = JSON.stringify([platform.name, platform.domains])
      try { this.own.set(id, { sig, off: this.registry.register(ownPlatformAdapter(platform)) }) } catch (error) { this.own.set(id, { sig, off: () => {}, problem: 'own platform "' + id + '" was not registered: ' + (error instanceof Error ? error.message : String(error)) }) }
    }
  }

  /** The same for `cliAdapters`: valid specs become `custom-cli:<id>` platforms; an invalid entry is ignored and reported. */
  private syncCustomCliAdapters(): void {
    const { specs, diagnostics } = resolveCliAdapters(this.dynamic().cliAdapters)
    this.cliAdapterDiagnostics = diagnostics
    this.customConfidence = new Map([...specs].map(([id, spec]) => [customCliProviderId(id), spec.confidence ?? DEFAULT_CUSTOM_CONFIDENCE] as const))
    const next = new Map([...specs].map(([id, spec]) => [id, JSON.stringify(spec)] as const))
    for (const [id, entry] of [...this.customCli]) if (next.get(id) !== entry.sig) { entry.off(); this.customCli.delete(id) }
    for (const [id, sig] of next) {
      if (this.customCli.has(id)) continue
      try { this.customCli.set(id, { sig, off: this.registry.register(customCliAdapter(id, specs.get(id)!)) }) } catch (error) { this.customCli.set(id, { sig, off: () => {}, problem: 'cliAdapters.' + id + ' was not registered as ' + customCliProviderId(id) + ': ' + (error instanceof Error ? error.message : String(error)) }) }
    }
  }

  /** Configuration problems of the CLI adapter layer for `sources.status`: ignored `cliAdapters` entries and `platformBackends` that name nothing usable. */
  cliAdapterProblems(): string[] {
    this.syncCustomPlatforms()
    const cfg = this.dynamic()
    return [...this.cliAdapterDiagnostics, ...[...this.customCli.values()].flatMap(entry => (entry.problem ? [entry.problem] : [])), ...customCliPlatformIssues(cfg.cliAdapters), ...platformBackendIssues(cfg.platformBackends, cfg.cliAdapters)]
  }

  /** Brings the registered platforms up to date with the settings and the store (actions that just wrote a platform call it before they resolve its id). */
  syncPlatforms(): void {
    this.syncBackends()
  }

  /** Custom platforms the registry could not take (key clash, bad key), for `sources.status`. */
  customPlatformProblems(): string[] {
    this.syncCustomPlatforms()
    return [...this.custom.values(), ...this.own.values()].flatMap(entry => (entry.problem ? [entry.problem] : []))
  }

  /** Unregister what this router put into the registry (plugin unload). */
  dispose(): void {
    for (const entry of this.custom.values()) entry.off()
    this.custom.clear()
    for (const entry of this.own.values()) entry.off()
    this.own.clear()
    for (const entry of this.customCli.values()) entry.off()
    this.customCli.clear()
  }

  private backendFor(id: string): Backend<SearchInput, SearchOutcome> {
    return {
      id,
      probe: async () => {
        try {
          const adapter = this.registry.resolve(id)
          if (!adapter) return { available: false, reason: 'unregistered' }
          const readiness = await adapter.probeLocal(await this.probeEnv())
          this.readiness.set(id, readiness)
          // A source whose request budget is used up is skipped (never an error): the plan falls back to the other sources.
          const spent = readiness.available ? this.requestBudgetOf(id) : undefined
          if (spent?.exhausted) return { available: false, reason: spent.reason ?? 'request budget used up' }
          return { available: readiness.available, ...readiness.reason ? { reason: readiness.reason } : {} }
        } catch (error) {
          return { available: false, reason: error instanceof Error ? error.message : String(error) }
        }
      },
      run: async input => {
        // A capped source reserves its request first (atomic over the ledger); an adapter's own usage record settles that
        // reservation instead of booking a second row, and a failure before the service answered gives it back.
        const budget = this.budgetFor(id)
        let ticket: RequestTicket | undefined
        if (budget) {
          const reserved = new UsageLedger(this.store, resolveBudget(this.dynamic().evidence?.budget).caps).reserveRequest(id, budget)
          if ('refused' in reserved) throw new EngineError(id + ': ' + reserved.refused, 'ENGINE_BUDGET', false)
          ticket = reserved
        }
        const engine = await this.build(id, input.skipSeam, ticket ? { record: entry => { if (ticket && !ticket.closed) ticket.settle(entry.requests, entry.note); else this.usageRecorder().record(entry) } } : undefined).catch((error: unknown) => { ticket?.release(); throw error })
        if (!engine.available()) { ticket?.release(); throw new EngineError(engine.label + ' unavailable', 'ENGINE_UNAVAILABLE', false) }
        try {
          const outcome = await engine.search(input.query, input.count, input.signal, this.withBindings(id, input.options))
          ticket?.settle(1, 'request counted by the router (the adapter booked none)')
          this.outcomes.set(id, { ok: true, at: new Date().toISOString() })
          // The source's confidence rides with every row it returned (only when below 1: the built-in sources add nothing).
          const confidence = this.confidenceOf(id, outcome.backend)
          return { ...outcome, via: outcome.via ?? engine.id, ...confidence < 1 ? { sources: outcome.sources.map(source => ({ ...source, confidence })) } : {} }
        } catch (error) {
          const code = (error as { code?: unknown } | null)?.code
          // An empty answer is a request the service served; any other failure did not book one (the adapters count only 2xx answers).
          if (code === 'ENGINE_EMPTY') ticket?.settle(1, 'empty answer')
          else if (input.signal?.aborted || code === 'ENGINE_TIMEOUT') ticket?.settle(1, 'outcome unknown (timeout or abort): booked')
          else ticket?.release('failed before an answer: ' + (error instanceof Error ? error.message : String(error)).slice(0, 120))
          // An empty answer is the service working; a cancelled call says nothing about it.
          if (code === 'ENGINE_EMPTY') this.outcomes.set(id, { ok: true, at: new Date().toISOString() })
          else if (!input.signal?.aborted) this.outcomes.set(id, { ok: false, at: new Date().toISOString(), message: error instanceof Error ? error.message : String(error), ...typeof code === 'string' ? { code } : {} })
          throw error
        }
      },
      // Quality gate: a result whose snippet coverage is below 50% is usable
      // but thin — the router should keep probing later engines instead of
      // settling for titles-only output (the ddg-regex regression case).
      // Engines that produce descriptive snippets by construction (GitHub
      // metadata, bili video cards, YouTube meta lines) are exempt: their
      // snippet field carries structured info, not prose coverage.
      assess: outcome => {
        const sources = outcome.sources
        if (!sources.length) return { ok: true }
        const META_SNIPPET_ENGINES = new Set(['github', 'github-code', 'github-issues', 'bilibili', 'youtube'])
        if (META_SNIPPET_ENGINES.has(id)) return { ok: true }
        const withSnippet = sources.filter(s => s.snippet && s.snippet.trim()).length
        const ratio = withSnippet / sources.length
        if (ratio >= 0.5) return { ok: true }
        return { ok: true, lowQuality: true, detail: 'snippets=' + withSnippet + '/' + sources.length }
      },
    }
  }

  /** `browserBindings[id]` fills the auth profile / rule pack a call did not name itself (the call wins). */
  private withBindings(id: string, options: EngineSearchOptions | undefined): EngineSearchOptions | undefined {
    const binding = this.dynamic().browserBindings?.[id]
    if (!binding?.authProfile && !binding?.rulePack) return options
    const browser = { ...binding.authProfile ? { authProfile: binding.authProfile } : {}, ...binding.rulePack ? { rulePack: binding.rulePack } : {}, ...options?.browser }
    return { ...options, browser }
  }

  /** Bindings that apply to these providers, for cache keys: a rebound auth profile must not replay older results. */
  private bindingsOf(ids: readonly string[]): Record<string, { authProfile?: string; rulePack?: string }> | undefined {
    const all = this.dynamic().browserBindings ?? {}
    const out: Record<string, { authProfile?: string; rulePack?: string }> = {}
    for (const id of ids) {
      const b = all[id]
      if (b?.authProfile || b?.rulePack) out[id] = { ...b.authProfile ? { authProfile: b.authProfile } : {}, ...b.rulePack ? { rulePack: b.rulePack } : {} }
    }
    return Object.keys(out).length ? out : undefined
  }

  private async probeEnv(cli?: ReadonlyMap<string, boolean>): Promise<ProbeEnv> {
    return { deps: await this.deps(false), config: this.dynamic(), ...cli ? { cli } : {} }
  }

  /**
   * The default engine order for a search that names no `engines`: the configured `engines` list with the user's `sources.*`
   * preferences applied, then the default rule for "常用" (common) sources.
   *  1. an explicit `engines` of a call never comes through here;
   *  2. `sources.disabled` ids are removed, `sources.priority` ids that are in the list move to the front in their listed order;
   *  3. a common source (DeepSeek Search) whose key resolves leads what is left, while `engines` is still the default list (a
   *     list the user wrote is theirs: it keeps its order, and a common source in it keeps the position given). `sources.disabled`
   *     and `evidence.sourcePolicy: anonymous-only` switch it off.
   */
  private async preferred(ids: string[]): Promise<string[]> {
    const cfg = this.dynamic()
    const src = cfg.sources
    return effectiveChain({
      engines: ids,
      priority: this.canonicalIds(src?.priority ?? []),
      disabled: this.canonicalIds(src?.disabled ?? []),
      anonymousOnly: cfg.evidence?.sourcePolicy === 'anonymous-only',
      commonReady: await this.commonReady(),
    })
  }

  /** Route ids of the common ("常用") sources that are ready to run now (key resolved), best `priority` first. */
  private async commonReady(): Promise<string[]> {
    const common = this.registry.list({ operation: 'search' }).filter(a => a.descriptor.common && a.descriptor.kind !== 'platform')
    if (!common.length) return []
    const env = await this.probeEnv()
    const out: { id: string; priority: number }[] = []
    for (const adapter of common) {
      try {
        const readiness = await adapter.probeLocal(env)
        if (readiness.available && readiness.credential === 'configured') out.push({ id: routeIdOf(adapter.descriptor), priority: adapter.descriptor.priority ?? 100 })
      } catch { /* a probe that throws is not ready */ }
    }
    return out.sort((a, b) => a.priority - b.priority).map(x => x.id)
  }

  /**
   * The credential of one DeepSeek Fetch request for the fetch pipeline, or undefined when none resolves: the host's
   * `ctx.deepseekAuth` first (API key or account sign-in), then the plugin's own key (settings literal -> DSH credentials ref ->
   * process environment, the same order as the search side). Resolved per call; nothing is cached.
   */
  async deepseekAccess(signal?: AbortSignal): Promise<{ credential: DeepSeekCredential; allowProxyFakeIp: boolean; usage: UsageRecorder } | undefined> {
    const cfg = this.dynamic()
    const { sourceKeys, sourceBaseUrls } = await this.keyedSources(cfg, (ref, literal) => this.resolveKey(ref, literal))
    const credential = await this.deepseekAuthority(sourceKeys?.[DEEPSEEK_ROUTE_ID], sourceBaseUrls?.[DEEPSEEK_ROUTE_ID]).authorize('/fetch', signal)
    return credential ? { credential, allowProxyFakeIp: cfg.allowProxyFakeIp, usage: this.usageRecorder() } : undefined
  }

  /** What DeepSeek Search / Fetch would authenticate with now (for status and readiness); nothing is released. */
  async deepseekCredentialState(): Promise<DeepSeekCredentialState> {
    const { sourceKeys, sourceBaseUrls } = await this.keyedSources(this.dynamic(), (ref, literal) => this.resolveKey(ref, literal))
    return (await this.deepseekDeps(sourceKeys?.[DEEPSEEK_ROUTE_ID], sourceBaseUrls?.[DEEPSEEK_ROUTE_ID])).state
  }

  /**
   * DeepSeek credentials: the host's `ctx.deepseekAuth` when the host has it (DSH 0.3.0; absent on 0.2.x), then the plugin's own
   * key. The host never sees the plugin key and the plugin key never replaces a host credential that exists.
   */
  private deepseekAuthority(pluginKey: string | undefined, customBase: string | undefined): { host: ReturnType<typeof hostDeepSeekAuth>; authorize(path: '/search' | '/fetch', signal?: AbortSignal): Promise<DeepSeekCredential | undefined> } {
    const host = hostDeepSeekAuth((this.ctx as unknown as { get(name: string): unknown }).get('deepseekAuth'))
    const route = (): string | undefined => currentRoute((this.ctx as unknown as { get(name: string): unknown }).get('agents'))
    return {
      host,
      authorize: async (path, signal) => {
        if (host) {
          const released = await hostAuthorize(host, hostRequest(path, customBase, route()), signal)
          if (released.credential) return released.credential
        }
        return pluginKey ? pluginCredential(pluginKey, customBase ?? DEEPSEEK_DEFAULT_BASE, path) : undefined
      },
    }
  }

  private async deepseekDeps(pluginKey: string | undefined, customBase: string | undefined): Promise<NonNullable<EngineDeps['deepseek']>> {
    const authority = this.deepseekAuthority(pluginKey, customBase)
    const state: DeepSeekCredentialState = { hostService: authority.host !== undefined }
    if (authority.host) {
      const found = await hostState(authority.host, hostRequest('/search', customBase, currentRoute((this.ctx as unknown as { get(name: string): unknown }).get('agents'))))
      if (found.source) state.source = found.source
      if (found.note) state.hostNote = found.note
    }
    if (!state.source && pluginKey) state.source = 'plugin-key'
    return { state, authorize: authority.authorize }
  }

  /** Alias / full id -> route id; ids the registry does not know are kept as written (the backend then reports them unknown). */
  private canonicalIds(ids: readonly string[]): string[] {
    return [...new Set(ids.map(id => this.registry.routeId(id) ?? id))]
  }

  async backendDiagnostics(cliAvailability?: ReadonlyMap<string, boolean>): Promise<BackendDiagnostic[]> {
    this.syncBackends()
    const diagnostics = await this.backends.diagnosticsAsync()
    if (!cliAvailability || !this.dynamic().enableCliBackends) return diagnostics

    const cfg = this.dynamic()
    const exaKey = await this.resolveKey(cfg.exaApiKeyEnv, cfg.exaApiKey)
    // Platform providers (bilibili, youtube, ...) report their own chain readiness (src/cli/chain.ts); only Exa's MCP route is overruled here.
    const requiredCli = new Map<string, string>([
      ...exaKey ? [] : [['exa', 'mcporter'] as const],
    ])
    return diagnostics.map(diagnostic => {
      const dependency = requiredCli.get(diagnostic.id)
      if (!dependency || cliAvailability.get(dependency) !== false) return diagnostic
      return {
        ...diagnostic,
        available: false,
        state: 'unavailable',
        reason: dependency + ' executable not found',
      }
    })
  }

  async exaContents(urls: string[], signal?: AbortSignal): Promise<ExaResult[]> {
    const cfg = this.dynamic()
    const key = await this.resolveKey(cfg.exaApiKeyEnv, cfg.exaApiKey)
    if (!key) throw new Error('Exa is unavailable: configure exaApiKey or ' + cfg.exaApiKeyEnv)
    return new ExaClient({ apiKey: key }).contents(urls, signal)
  }

  /** Resolve a secret by credentials ref / environment variable name (credentials service first, then env). */
  resolveSecret(ref: string): Promise<string | undefined> {
    return this.resolveKey(ref)
  }

  /**
   * Availability of engines for source planning: the registry's probe and
   * cooldown state, without running a search. Ids the registry does not know are absent.
   */
  async providerStatuses(ids: readonly string[]): Promise<Map<string, ProviderStatus>> {
    this.syncBackends()
    const route = new Map(ids.map(id => [id, this.registry.routeId(id) ?? id] as const))
    const wanted = new Set(route.values())
    const byId = new Map<string, ProviderStatus>()
    for (const d of await this.backends.diagnosticsAsync()) {
      if (!wanted.has(d.id)) continue
      const reason = d.state === 'cooldown' ? d.lastError : d.reason
      const local = this.readiness.get(d.id)
      const adapter = this.registry.resolve(d.id)
      byId.set(d.id, {
        state: d.state, ...reason ? { reason } : {}, ...local?.credential ? { credential: local.credential } : {},
        ...adapter ? { costTier: local?.costTier ?? costTierOf(adapter.descriptor) } : {}, ...local?.keyless ? { keyless: true } : {},
        ...this.requestBudgetOf(d.id)?.exhausted ? { budgetExhausted: true } : {},
      })
    }
    const out = new Map<string, ProviderStatus>()
    for (const [id, r] of route) { const status = byId.get(r); if (status) out.set(id, status) }
    return out
  }

  /**
   * Run ONE engine through the registry (probe, cooldown, quality gate,
   * attempts) for the evidence pipeline. Not cached or persisted: the pipeline
   * persists its fused result once. Cancellation is rethrown; every other
   * outcome is a value. `skipSeam` keeps the ctx.web engine out (the caller IS the ctx.web provider: no recursion).
   */
  async runProvider(call: ProviderCall, opts: { skipSeam?: boolean } = {}): Promise<ProviderOutcome> {
    this.syncBackends()
    try {
      const selected = await this.backends.runSelected(
        { query: call.query, count: call.count, signal: call.signal, skipSeam: opts.skipSeam ?? false, ...call.options ? { options: call.options } : {} },
        { preferred: this.canonicalIds([call.id]), signal: call.signal },
      )
      const sources = selected.value.sources
      const suggestions = mergeSuggestions(selected.value.loginSuggestions, ...selected.attempts.map(a => a.loginSuggestions))
      return sources.length ? { state: 'ok', sources, ...selected.value.backend ? { backend: selected.value.backend } : {}, ...selected.value.notes?.length ? { notes: selected.value.notes } : {}, ...suggestions.length ? { loginSuggestions: suggestions } : {} } : { state: 'empty', ...suggestions.length ? { loginSuggestions: suggestions } : {} }
    } catch (error) {
      if (call.signal.aborted) throw error
      if (error instanceof NoBackendError) {
        if (allAttemptsEmpty(error.attempts)) {
          // Generic "returned no results" texts add nothing; a provider-specific hint (login, selectors) does.
          const detail = error.attempts.map(a => a.detail).find(d => d && !/returned no (results|parseable results)\b|^no results$/i.test(d) )
          const emptySuggestions = mergeSuggestions(...error.attempts.map(a => a.loginSuggestions))
          return { state: 'empty', ...detail ? { detail } : {}, ...emptySuggestions.length ? { loginSuggestions: emptySuggestions } : {} }
        }
        const skipped = error.attempts.find(a => a.outcome === 'skipped')
        if (skipped && allAttemptsBenign(error.attempts)) return { state: 'skipped', reason: skipped.detail ?? 'unavailable' }
      }
      const failed = mergeSuggestions(...error instanceof NoBackendError ? error.attempts.map(a => a.loginSuggestions) : [suggestionsOfError(error)])
      return { state: 'error', message: error instanceof Error ? error.message : String(error), ...failed.length ? { loginSuggestions: failed } : {} }
    }
  }

  /**
   * The credential variables of the CLI adapters under the names the tools read, each resolved like the plugin's other secrets:
   * settings literal -> DSH credentials ref (`twitterAuthTokenEnv`) -> process environment. Values only ever reach a command's environment.
   */
  async cliEnv(): Promise<Record<string, string>> {
    const cfg = this.dynamic()
    const out: Record<string, string> = {}
    const authToken = await this.resolveKey(cfg.twitterAuthTokenEnv ?? 'TWITTER_AUTH_TOKEN', cfg.twitterAuthToken)
    const ct0 = await this.resolveKey(cfg.twitterCt0Env ?? 'TWITTER_CT0', cfg.twitterCt0)
    if (authToken) out.TWITTER_AUTH_TOKEN = authToken
    if (ct0) out.TWITTER_CT0 = ct0
    return out
  }

  /** Sync twin of {@link cliEnv} for `available()` checks: settings literal and process environment only. */
  private cliEnvSync(): Record<string, string> {
    const cfg = this.dynamic()
    const out: Record<string, string> = {}
    const authToken = cfg.twitterAuthToken || this.envSync(cfg.twitterAuthTokenEnv ?? 'TWITTER_AUTH_TOKEN')
    const ct0 = cfg.twitterCt0 || this.envSync(cfg.twitterCt0Env ?? 'TWITTER_CT0')
    if (authToken) out.TWITTER_AUTH_TOKEN = authToken
    if (ct0) out.TWITTER_CT0 = ct0
    return out
  }

  /**
   * Sync secret lookup for the `available()` checks: process environment, then a credentials service that can answer
   * synchronously (`peekSync`, offered by the MCP server's read-only view of the dsh store; dsh's own credentials
   * service has none, so inside dsh this is the environment only, as before).
   */
  private envSync(name: string): string | undefined {
    const fromEnv = process.env[name]
    if (fromEnv) return fromEnv
    const credentials = this.ctx.get('credentials') as { peekSync?: (name: string) => string | undefined } | undefined
    try { return credentials?.peekSync?.(name) || undefined } catch { return undefined }
  }

  /** Resolve a key through credentials first, then process env. */
  private async resolveKey(ref: string, literal?: string): Promise<string | undefined> {
    if (literal && literal.length > 0) return literal
    const credentials = this.ctx.get('credentials')
    if (credentials) {
      try {
        const resolved = await credentials.resolve(credentialRef(ref))
        if (resolved?.value) return resolved.value
      } catch { /* fall through to env */ }
    }
    return process.env[ref]
  }

  private async deps(skipSeam: boolean): Promise<EngineDeps> {
    const cfg = this.dynamic()
    const web = this.ctx.get('web') as WebRuntime | undefined
    const browser = this.getBrowser()
    const exaApiKey = await this.resolveKey(cfg.exaApiKeyEnv, cfg.exaApiKey)
    const jinaApiKey = await this.resolveKey(cfg.jinaApiKeyEnv, cfg.jinaApiKey)
    const githubToken = await this.resolveKey(cfg.githubTokenEnv, cfg.githubToken)
    // One Bocha account key serves search and Jev: the search name first, then the documented Jev name.
    const bochaApiKey = await this.resolveKey(cfg.bochaApiKeyEnv ?? BOCHA_KEY_ENV, cfg.bochaApiKey) ?? await this.resolveKey(BOCHA_FALLBACK_KEY_ENV)
    // Optional free keys of the anonymous APIs: they raise limits, nothing needs them.
    const openalexApiKey = await this.resolveKey(OPENALEX_KEY_ENV)
    const semanticScholarApiKey = await this.resolveKey(SEMANTICSCHOLAR_KEY_ENV)
    const anysearchApiKey = await this.resolveKey(ANYSEARCH_KEY_ENV)
    const youcomApiKey = await this.resolveKey(YOUCOM_KEY_ENV)
    const keyed = await this.keyedSources(cfg, (ref, literal) => this.resolveKey(ref, literal))
    const deepseek = await this.deepseekDeps(keyed.sourceKeys?.[DEEPSEEK_ROUTE_ID], keyed.sourceBaseUrls?.[DEEPSEEK_ROUTE_ID])
    const cliEnv = await this.cliEnv()
    return {
      ...keyed,
      deepseek,
      ...Object.keys(cliEnv).length ? { cliEnv } : {},
      ...openalexApiKey ? { openalexApiKey } : {},
      ...semanticScholarApiKey ? { semanticScholarApiKey } : {},
      ...anysearchApiKey ? { anysearchApiKey } : {},
      ...youcomApiKey ? { youcomApiKey } : {},
      ...cfg.searxngUrl ? { searxngUrl: cfg.searxngUrl } : {},
      ...cfg.openalexMailto ? { openalexMailto: cfg.openalexMailto } : {},
      ...web !== undefined ? { web } : {},
      ...exaApiKey ? { exaApiKey } : {},
      ...jinaApiKey ? { jinaApiKey } : {},
      ...githubToken ? { githubToken } : {},
      ...bochaApiKey ? { bochaApiKey } : {},
      ...cfg.bochaBaseUrl ? { bochaBaseUrl: cfg.bochaBaseUrl } : {},
      ...cfg.bochaSummary !== undefined ? { bochaSummary: cfg.bochaSummary } : {},
      usage: this.usageRecorder(),
      enableCli: cfg.enableCliBackends,
      opencliEnabled: cfg.opencliEnabled,
      ...cfg.opencliProfile ? { opencliProfile: cfg.opencliProfile } : {},
      agentReachEnabled: cfg.agentReachEnabled,
      allowProxyFakeIp: cfg.allowProxyFakeIp,
      ...browser !== undefined ? { browser } : {},
      ...cfg.platformRules !== undefined ? { platformRules: cfg.platformRules } : {},
      ...cfg.customPlatforms !== undefined ? { customPlatforms: cfg.customPlatforms } : {},
      own: this.ownRuntime,
      skipSeam,
    }
  }

  /** Sync key check for available() (no credential resolution — env/literal only). */
  private depsSync(skipSeam: boolean): EngineDeps {
    const cfg = this.dynamic()
    const web = this.ctx.get('web') as WebRuntime | undefined
    const browser = this.getBrowser()
    const exaApiKey = cfg.exaApiKey || this.envSync(cfg.exaApiKeyEnv)
    const jinaApiKey = cfg.jinaApiKey || this.envSync(cfg.jinaApiKeyEnv)
    const githubToken = cfg.githubToken || this.envSync(cfg.githubTokenEnv) || this.envSync('GH_TOKEN')
    const bochaApiKey = cfg.bochaApiKey || this.envSync(cfg.bochaApiKeyEnv ?? BOCHA_KEY_ENV) || this.envSync(BOCHA_FALLBACK_KEY_ENV)
    const openalexApiKey = this.envSync(OPENALEX_KEY_ENV)
    const semanticScholarApiKey = this.envSync(SEMANTICSCHOLAR_KEY_ENV)
    const anysearchApiKey = this.envSync(ANYSEARCH_KEY_ENV)
    const youcomApiKey = this.envSync(YOUCOM_KEY_ENV)
    const keyed = this.keyedSourcesSync(cfg)
    const cliEnv = this.cliEnvSync()
    return {
      ...keyed,
      ...Object.keys(cliEnv).length ? { cliEnv } : {},
      ...openalexApiKey ? { openalexApiKey } : {},
      ...semanticScholarApiKey ? { semanticScholarApiKey } : {},
      ...anysearchApiKey ? { anysearchApiKey } : {},
      ...youcomApiKey ? { youcomApiKey } : {},
      ...cfg.searxngUrl ? { searxngUrl: cfg.searxngUrl } : {},
      ...cfg.openalexMailto ? { openalexMailto: cfg.openalexMailto } : {},
      ...web !== undefined ? { web } : {},
      ...exaApiKey ? { exaApiKey } : {},
      ...jinaApiKey ? { jinaApiKey } : {},
      ...githubToken ? { githubToken } : {},
      ...bochaApiKey ? { bochaApiKey } : {},
      ...cfg.bochaBaseUrl ? { bochaBaseUrl: cfg.bochaBaseUrl } : {},
      ...cfg.bochaSummary !== undefined ? { bochaSummary: cfg.bochaSummary } : {},
      usage: this.usageRecorder(),
      enableCli: cfg.enableCliBackends,
      opencliEnabled: cfg.opencliEnabled,
      ...cfg.opencliProfile ? { opencliProfile: cfg.opencliProfile } : {},
      agentReachEnabled: cfg.agentReachEnabled,
      allowProxyFakeIp: cfg.allowProxyFakeIp,
      ...browser !== undefined ? { browser } : {},
      ...cfg.platformRules !== undefined ? { platformRules: cfg.platformRules } : {},
      ...cfg.customPlatforms !== undefined ? { customPlatforms: cfg.customPlatforms } : {},
      own: this.ownRuntime,
      skipSeam,
    }
  }

  /**
   * Keys and base URLs of the keyed search sources (dev-plan M7c): per source the config literal, then the credentials ref /
   * environment variable (`keyedSources.<id>.apiKeyEnv`, else the documented default names in order).
   */
  private async keyedSources(cfg: ResolvedConfig, resolve: (ref: string, literal?: string) => Promise<string | undefined>): Promise<Pick<EngineDeps, 'sourceKeys' | 'sourceBaseUrls'>> {
    const sourceKeys: Record<string, string> = {}
    const sourceBaseUrls: Record<string, string> = {}
    for (const [id, defaults] of Object.entries(KEYED_SOURCE_ENVS)) {
      const own = cfg.keyedSources?.[id]
      const names = [...new Set([own?.apiKeyEnv, ...defaults].filter((n): n is string => !!n))]
      let key = own?.apiKey || undefined
      for (const name of names) { if (key) break; key = await resolve(name) }
      if (key) sourceKeys[id] = key
      if (own?.baseUrl) sourceBaseUrls[id] = own.baseUrl
    }
    return { ...Object.keys(sourceKeys).length ? { sourceKeys } : {}, ...Object.keys(sourceBaseUrls).length ? { sourceBaseUrls } : {} }
  }

  private keyedSourcesSync(cfg: ResolvedConfig): Pick<EngineDeps, 'sourceKeys' | 'sourceBaseUrls'> {
    const sourceKeys: Record<string, string> = {}
    const sourceBaseUrls: Record<string, string> = {}
    for (const [id, defaults] of Object.entries(KEYED_SOURCE_ENVS)) {
      const own = cfg.keyedSources?.[id]
      const names = [...new Set([own?.apiKeyEnv, ...defaults].filter((n): n is string => !!n))]
      const key = own?.apiKey || names.map(n => this.envSync(n)).find(Boolean)
      if (key) sourceKeys[id] = key
      if (own?.baseUrl) sourceBaseUrls[id] = own.baseUrl
    }
    return { ...Object.keys(sourceKeys).length ? { sourceKeys } : {}, ...Object.keys(sourceBaseUrls).length ? { sourceBaseUrls } : {} }
  }

  /** The configured request budgets by ROUTE id (aliases and full ids in `sources.budget` resolved; unknown ids are reported by {@link sourceDiagnostics}). */
  private budgets(): Map<string, SourceBudgetInput> {
    const resolved = resolveSources({ budget: this.dynamic().sources?.budget }, id => this.registry.routeId(id) !== undefined)
    const out = new Map<string, SourceBudgetInput>()
    for (const [id, cap] of Object.entries(resolved.budget)) out.set(this.registry.routeId(id) ?? id, cap)
    return out
  }

  private budgetFor(route: string): SourceBudgetInput | undefined {
    return this.budgets().get(route)
  }

  /** Used / remaining requests of a capped source (read-only), or undefined when no cap is set for it. */
  requestBudgetOf(route: string): RequestBudgetState | undefined {
    const cap = this.budgetFor(this.registry.routeId(route) ?? route)
    if (!cap) return undefined
    return new UsageLedger(this.store, resolveBudget(this.dynamic().evidence?.budget).caps).requestBudget(this.registry.routeId(route) ?? route, cap)
  }

  /** Problems of the `sources.*` settings (unknown ids, bad numbers), for `sources.status`. */
  sourceDiagnostics(): string[] {
    this.syncCustomPlatforms()
    const src = this.dynamic().sources
    return resolveSources({ priority: src?.priority, disabled: src?.disabled, budget: src?.budget, confidence: src?.confidence }, id => this.registry.routeId(id) !== undefined, isBackendId).diagnostics
  }

  /** The confidence of one platform backend as a leg of a chain (`xhs`, `custom-cli:echo`): its own, without the provider's. */
  backendConfidenceOf(id: string): number {
    return this.confidenceOf(id)
  }

  /** `sources.confidence` by canonical id (a provider's route id; a platform backend id as written), valid entries only. */
  private confidenceOverrides(): Map<string, number> {
    const resolved = resolveSources({ confidence: this.dynamic().sources?.confidence }, id => this.registry.routeId(id) !== undefined, isBackendId)
    return new Map(Object.entries(resolved.confidence).map(([id, value]) => [this.registry.routeId(id) ?? id, value] as const))
  }

  /**
   * The confidence (0..1) of what `route` returned, through `backend` when it is a platform chain: `sources.confidence` of the
   * provider times that of the backend that answered, each defaulting to the custom CLI's own (spec `confidence`, 0.5) and to 1
   * for every built-in source, so the built-in ones are 1 unless the user set something.
   */
  confidenceOf(route: string, backend?: string): number {
    this.syncCustomPlatforms()
    const overrides = this.confidenceOverrides()
    const own = (id: string): number => overrides.get(id) ?? this.customConfidence.get(id) ?? 1
    const provider = this.registry.routeId(route) ?? route
    const via = backend === undefined || backend === provider ? undefined : this.registry.routeId(backend) ?? backend
    return Math.round(own(provider) * (via === undefined ? 1 : own(via)) * 10_000) / 10_000
  }

  /** Counts a metered, non-model request (Bocha search) in the usage ledger; best effort, never throws into the search. */
  private usageRecorder(): UsageRecorder {
    return {
      record: entry => {
        try { new UsageLedger(this.store, resolveBudget(this.dynamic().evidence?.budget).caps).recordRequests(entry) } catch { /* the ledger is advisory for these providers */ }
      },
    }
  }

  /** Whether any configured engine is currently usable. */
  anyEngineAvailable(): boolean {
    this.syncBackends()
    const ids = this.canonicalIds(this.dynamic().engines)
    return ids.some(id => { try { return this.buildSync(id, false).available() } catch { return false } })
  }

  private async build(id: string, skipSeam: boolean, usage?: UsageRecorder): Promise<Engine> {
    const adapter = this.registry.resolve(id)
    if (!adapter) throw new EngineError(this.registry.unknownMessage([id]), 'ENGINE_UNAVAILABLE', false)
    const deps = await this.deps(skipSeam)
    return adapter.create(usage ? { ...deps, usage } : deps, this.dynamic())
  }

  private buildSync(id: string, skipSeam: boolean): Engine {
    const adapter = this.registry.resolve(id)
    if (!adapter) throw new EngineError(this.registry.unknownMessage([id]), 'ENGINE_UNAVAILABLE', false)
    return adapter.create(this.depsSync(skipSeam), this.dynamic())
  }

  /**
   * Every registered search provider with its descriptor and LOCAL readiness by dimension (installation / credential /
   * health), for `sources.status`. No network. Health is only `ready` after a real call succeeded in this process,
   * `cooldown` / `error` after failures; a provider that merely passed its local probe is `unknown`, not verified.
   */
  async providerReport(cliAvailability?: ReadonlyMap<string, boolean>): Promise<ProviderReport[]> {
    this.syncBackends()
    const diagnostics = new Map((await this.backendDiagnostics(cliAvailability)).map(d => [d.id, d]))
    const env = await this.probeEnv(cliAvailability)
    const now = new Date().toISOString()
    const out: ProviderReport[] = []
    for (const adapter of this.registry.list({ operation: 'search' })) {
      const d = adapter.descriptor
      const route = routeIdOf(d)
      let local: Readiness
      try { local = await adapter.probeLocal(env) } catch (error) { local = { available: false, reason: error instanceof Error ? error.message : String(error), diagnosticCode: 'probe_failed' } }
      const diag = diagnostics.get(route)
      // The CLI scan can overrule the engine's own check (same rule as backendDiagnostics).
      const available = diag ? diag.available : local.available
      const last = this.outcomes.get(route)
      const cooling = diag?.state === 'cooldown'
      const health = cooling ? 'cooldown' as const : last ? (last.ok ? 'ready' as const : 'error' as const) : 'unknown' as const
      // An own platform whose login file stopped working (this process saw it, or the stored state of an earlier run says so) is `needs_login`
      // like a platform chain whose login is missing, so the top line of `sources.status` is a warning and not a tick.
      const ownNeedsLogin = this.own.has(route) && !cooling && (last ? last.code === 'ENGINE_AUTH' : this.ownRuntime.platforms.state(route).login?.state === 'needs_login')
      const credential = last?.code === 'ENGINE_AUTH' || ownNeedsLogin ? 'rejected' as const : local.credential
      const reason = !available ? (diag?.reason ?? local.reason) : undefined
      let chain: (ChainEntryReport & { confidence: number })[] | undefined
      let chainReport: ChainReport | undefined
      if (adapter.chain) { try { chainReport = await adapter.chain(env); chain = chainReport.entries.map(entry => ({ ...entry, confidence: this.backendConfidenceOf(entry.id) })) } catch { chain = undefined } }
      out.push({
        id: d.id, route, aliases: [...d.aliases], label: d.label, kind: d.kind ?? 'web', ...d.domains?.length ? { domains: [...d.domains] } : {}, ...d.needsBrowser ? { needsBrowser: d.needsBrowser } : {}, operations: [...d.operations], taskProfiles: [...d.taskProfiles],
        languages: [...d.languages], regions: [...d.regions], resultKinds: [...d.resultKinds],
        ...d.sourceFamily ? { sourceFamily: d.sourceFamily } : {},
        requirements: d.requirements.map(({ env, ...r }) => ({ ...r, ...env ? { env: [...env] } : {} })), supportedFilters: [...d.supportedFilters], costModel: { ...d.costModel }, costTier: local.costTier ?? costTierOf(d),
        ...d.verification?.live ? {} : { unverified: true },
        ...d.common ? { common: true } : {},
        confidence: this.confidenceOf(route),
        ...chain ? { chain } : {},
        ...this.requestBudgetOf(route) ? { budget: this.requestBudgetOf(route)! } : {},
        readiness: {
          available,
          ...chainReport ? { state: chainReport.state } : ownNeedsLogin ? { state: 'needs_login' as const } : {},
          ...local.installation ? { installation: local.installation } : {},
          ...credential ? { credential } : {},
          ...local.credentialSource ? { credentialSource: local.credentialSource } : {},
          health,
          ...reason ? { reason } : chainReport?.state === 'login_unverified' && chainReport.reason ? { reason: chainReport.reason } : {},
          ...local.diagnosticCode ? { diagnosticCode: local.diagnosticCode } : {},
          lastLocalCheck: now,
          ...last?.ok ? { lastRemoteSuccess: last.at } : {},
          ...last && !last.ok && last.message ? { lastError: last.message } : {},
          ...diag?.cooldownUntil ? { cooldownUntil: diag.cooldownUntil } : {},
        },
      })
    }
    return out
  }

  /** Run a full search with caching + persistence. */
  async search(opts: RouterSearchOptions): Promise<RouterSearchResult> {
    const cfg = this.dynamic()
    this.syncBackends()
    const platform = opts.platform ? this.resolvePlatform(opts.platform, opts.query) : undefined
    // An own platform is a live system whose entries are edited as it is learned: its answers are never replayed from the cache.
    if (platform && this.own.has(platform.id) && !this.own.get(platform.id)!.problem && !opts.fresh) opts = { ...opts, fresh: true }
    const query = platform ? platform.query : opts.query.trim()
    if (!platform && !query) throw new Error('query must be a non-empty string')
    const ids = platform ? [platform.id] : opts.engines && opts.engines.length ? this.canonicalIds(opts.engines) : await this.preferred(this.canonicalIds(cfg.engines))
    const nq = normQuery(platform ? query || platform.url || platform.id : query)
    const count = Math.min(Math.max(opts.count, 1), 20)
    const multi = !platform && opts.multi && ids.length > 1
    const bindings = platform ? undefined : this.bindingsOf(ids)
    // A platform an opencli backend can answer is cached per login profile: the profile the browser's plan expects to answer first (the one that
    // produced a result keys what is stored, see runSearch). Only without the `opencliProfile` setting, and only when the browser has a plan.
    const opencliAnswerable = (id: string): boolean => !!(OPENCLI_SITE_OF[id] || OPENCLI_PLATFORMS[id])
    const scope = loginScopeOf(opts.loginScope)
    const planned = !opencliProfileOf(cfg.opencliProfile) && ids.some(opencliAnswerable)
    const expectedProfile = planned && platform ? await expectedLoginProfile(this.getBrowser(), platform.id, scope) : undefined
    const cacheKey = platform
      ? createPlatformCacheKey({ platform: platform.id, ...expectedProfile ? { loginProfile: expectedProfile } : {}, query: query || platform.url || platform.id, ...platform.url ? { url: platform.url } : {}, count, ...platform.authProfile ? { authProfile: platform.authProfile } : {}, ...platform.rulePack ? { rulePack: platform.rulePack } : {}, ...opencliProfileOf(cfg.opencliProfile) && (OPENCLI_SITE_OF[platform.id] || OPENCLI_PLATFORMS[platform.id]) ? { opencliProfile: opencliProfileOf(cfg.opencliProfile)! } : {} })
      : createSearchCacheKey({ query, engines: ids, count, multi, ...opts.exa ? { exa: opts.exa as Record<string, unknown> } : {}, ...bindings ? { browser: bindings } : {}, ...scope && planned ? { loginScope: scope } : {} })
    const memoryKey = cacheKey + ':count=' + count
    const run = (signal: AbortSignal | undefined): Promise<RouterSearchResult> => this.runSearch({ opts, query, nq, ids, count, multi, cacheKey, memoryKey, ...platform ? { platform } : {}, ...scope ? { scope } : {}, ...expectedProfile ? { expectedProfile } : {} }, signal)
    if (opts.fresh) return run(opts.signal)
    // skipSeam changes which engines can run, so it must be part of the flight identity.
    return this.searchFlights.do(memoryKey + (opts.skipSeam ? ':skipSeam' : ''), run, opts.signal)
  }

  /**
   * Normalise a platform request: the provider's route id; `rss` takes a feed URL from `query` when no `url` is given
   * (the old tool contract); the call's auth profile / rule pack, else the platform's `browserBindings`.
   */
  resolvePlatform(request: PlatformRequest, rawQuery: string): { id: string; query: string; url?: string; authProfile?: string; rulePack?: string } {
    const id = this.registry.routeId(request.id) ?? request.id
    const text = rawQuery.trim()
    const legacyFeed = id === 'rss' && !request.url && /^https?:\/\//i.test(text) ? text : undefined
    const url = request.url ?? legacyFeed
    const binding = this.dynamic().browserBindings?.[id]
    const authProfile = request.authProfile ?? binding?.authProfile
    const rulePack = request.rulePack ?? binding?.rulePack
    return { id, query: legacyFeed ? '' : text, ...url ? { url } : {}, ...authProfile ? { authProfile } : {}, ...rulePack ? { rulePack } : {} }
  }

  private async runSearch(
    p: { opts: RouterSearchOptions; query: string; nq: string; ids: string[]; count: number; multi: boolean; cacheKey: string; memoryKey: string; platform?: { id: string; url?: string; authProfile?: string; rulePack?: string }; scope?: string[]; expectedProfile?: string },
    signal: AbortSignal | undefined,
  ): Promise<RouterSearchResult> {
    const { opts, query, nq, ids, count, multi, platform, scope, expectedProfile } = p
    let { cacheKey, memoryKey } = p
    const kind = platform ? 'platform' : 'search'
    const cfg = this.dynamic()

    // 1. In-process LRU cache, then SQLite.
    if (!opts.fresh) {
      const hot = this.memory.get(memoryKey, cfg.ttlSeconds * 1000)
      if (hot) return { ...hot, fromCache: true }
      const cached = this.store.bestEffort(kind + ' cache read', () => {
        const hit = this.store.getCachedQuery(kind, cacheKey, cfg.ttlSeconds)
        return hit ? { hit, rows: this.store.resultsForQuery(hit.id) } : undefined
      })
      if (cached?.rows.length) {
        let detail: { content?: string; engine?: string; backend?: string; enginesTried?: string[]; requestedCount?: number; fallbackNote?: string } | undefined
        if (cached.hit.detail) { try { detail = JSON.parse(cached.hit.detail) } catch { /* ignore */ } }
        if (detail?.requestedCount === undefined || detail.requestedCount >= count) {
          const result: RouterSearchResult = {
            ...detail?.content ? { content: detail.content } : {},
            sources: shapeSources(cached.rows.map(r => ({ url: r.url, title: r.title, snippet: r.snippet, publishedAt: r.published, ...originFromExtra(r.extra) })), count),
            engine: detail?.engine ?? ids[0] ?? 'unknown',
            enginesTried: detail?.enginesTried ?? ids,
            fromCache: true,
            availableCount: cached.rows.length,
            ...detail?.backend ? { backend: detail.backend } : {},
            ...detail?.fallbackNote ? { fallbackNote: detail.fallbackNote } : {},
          }
          this.memory.set(memoryKey, result)
          return result
        }
      }
    }

    // 2. Run engines.
    const enginesTried: string[] = []
    let outcome: SearchOutcome | undefined
    let usedId: string | undefined
    let viaId: string | undefined
    let fallbackNote: string | undefined
    let availableCount: number | undefined
    let persistExtras: string[] | undefined
    let backendId: string | undefined
    let suggestions: LoginSuggestion[] = []

    if (multi) {
      // Every engine goes through the registry (probe, cooldown, quality gate,
      // attempts) in parallel; failures of one never cancel the others.
      const input = { query, count, signal, skipSeam: opts.skipSeam ?? false, ...opts.exa || scope ? { options: { ...opts.exa ? { exa: opts.exa } : {}, ...scope ? { login: { scope } } : {} } } : {} }
      const results = await Promise.allSettled(ids.map(id => this.backends.runSelected(input, { preferred: [id], ...signal ? { signal } : {} })))
      if (signal?.aborted) throw signal.reason ?? new DOMException('This operation was aborted', 'AbortError')
      enginesTried.push(...ids)
      suggestions = mergeSuggestions(...results.flatMap(r => r.status === 'fulfilled' ? [r.value.value.loginSuggestions, ...r.value.attempts.map(a => a.loginSuggestions)] : r.reason instanceof NoBackendError ? r.reason.attempts.map(a => a.loginSuggestions) : [suggestionsOfError(r.reason)]))
      // Merge by canonical URL (every provider/rank/query contribution kept),
      // then fuse: one normalised RRF term per provider, freshness/authority
      // bonuses once per URL (pipeline/fusion.ts).
      const outputs: ProviderOutput[] = []
      results.forEach((r, index) => {
        if (r.status === 'fulfilled' && r.value.value.sources.length) outputs.push({ providerId: ids[index]!, query, sources: r.value.value.sources })
      })
      if (!outputs.length) {
        // No engine failed at runtime: each answered with nothing or was skipped
        // (unavailable / cooling down). That is an empty result with a note, not an error.
        const benign = results.every(r => r.status === 'fulfilled' || (r.reason instanceof NoBackendError && allAttemptsBenign(r.reason.attempts)))
        if (benign) return { ...this.emptyResult(ids, 'multi(' + ids.join('+') + ')', results.flatMap(r => r.status === 'rejected' && r.reason instanceof NoBackendError ? r.reason.attempts : [])), ...suggestions.length ? { loginSuggestions: suggestions } : {} }
        const failures = results.map((r, index) => ids[index] + ': ' + (r.status === 'rejected' ? (r.reason instanceof Error ? r.reason.message : String(r.reason)) : 'empty')).join('; ')
        throw attachSuggestions(new Error((suggestions.length ? suggestionsText(suggestions) + '\n' : '') + 'all engines failed: ' + failures), suggestions)
      }
      const merged = mergeCandidates(outputs)
      // A source with a confidence below 1 weighs a little less in the fusion, and its best result keeps a place in the list (confidence.ts).
      const ranked = guaranteeSeats(fuseCandidates(merged, {
        k: cfg.rrfConstant,
        freshnessBoost: cfg.freshnessBoost,
        freshnessDays: cfg.freshnessDays,
        authorityBoost: cfg.authorityBoost,
        authorityDomains: cfg.authorityDomains,
        nProviders: outputs.length,
      }), count, ranked => ranked.candidate.contributions).slice(0, count)
      availableCount = merged.length
      outcome = { sources: ranked.map(({ candidate }) => ({ url: candidate.url, ...candidate.title ? { title: candidate.title } : {}, ...candidate.snippet ? { snippet: candidate.snippet } : {}, ...candidate.publishedAt ? { publishedAt: candidate.publishedAt } : {}, ...provenanceOf(candidate) })) }
      // Per-source provenance survives in results.extra (no schema change); a cache hit reads back the origin (`via`, `tag`, `confidence`) from it.
      persistExtras = ranked.map(({ candidate, score }) => JSON.stringify({ contributions: candidate.contributions, score: Number(score.toFixed(6)), ...originExtra(provenanceOf(candidate)) }))
      usedId = 'multi(' + ids.join('+') + ')'
    } else {
      try {
        const options: EngineSearchOptions = {
          ...opts.exa && !platform ? { exa: opts.exa } : {},
          ...platform?.url ? { url: platform.url } : {},
          ...scope ? { login: { scope } } : {},
          ...platform && (platform.authProfile || platform.rulePack) ? { browser: { ...platform.authProfile ? { authProfile: platform.authProfile } : {}, ...platform.rulePack ? { rulePack: platform.rulePack } : {} } } : {},
        }
        const selected = await this.backends.runSelected(
          // A platform without a query lists its latest items (a feed has no query at all).
          { query: platform ? query || (platform.url ? '' : 'latest') : query, count, signal, skipSeam: opts.skipSeam ?? false, ...Object.keys(options).length ? { options } : {} },
          { preferred: ids, ...signal ? { signal } : {} },
        )
        outcome = selected.value
        suggestions = mergeSuggestions(selected.value.loginSuggestions, ...selected.attempts.map(a => a.loginSuggestions))
        usedId = platform ? platform.id : selected.id
        viaId = selected.value.via ?? selected.id
        if (platform) backendId = selected.value.backend ?? viaId
        // The result is stored under the profile that really produced it (a failover answers from another profile than the one expected).
        const produced = selected.value.loginProfile
        if (platform && produced && produced !== expectedProfile) {
          cacheKey = createPlatformCacheKey({ platform: platform.id, query: query || platform.url || platform.id, loginProfile: produced, ...platform.url ? { url: platform.url } : {}, count, ...platform.authProfile ? { authProfile: platform.authProfile } : {}, ...platform.rulePack ? { rulePack: platform.rulePack } : {} })
          memoryKey = cacheKey + ':count=' + count
        }
        enginesTried.push(...ids.slice(0, Math.max(ids.indexOf(selected.id) + 1, 1)))
        // P1-1: explain the fallback (e.g. ddg returned results but none had snippets). A single platform has nothing to fall back to.
        const lowQualityAttempts = platform ? [] : selected.attempts.filter(a => a.outcome === 'low-quality')
        if (lowQualityAttempts.length) {
          const triedLine = selected.attempts
            .map(a => a.id + '(' + a.outcome + (a.detail ? ':' + a.detail : '') + ')')
            .join(' -> ')
          fallbackNote = 'fallback; ' + lowQualityAttempts.map(a => a.id + ' returned results but ' + (a.detail ?? 'low quality')).join('; ') + '\ntried: ' + triedLine
        }
        // A source whose request budget is used up was skipped: say so, the answer came from the next engine.
        const spent = selected.attempts.filter(a => a.outcome === 'skipped' && /request budget used up/.test(a.detail ?? ''))
        if (spent.length) fallbackNote = (fallbackNote ? fallbackNote + '\n' : '') + 'skipped: ' + spent.map(a => a.id + ': ' + a.detail).join('; ')
        // Notes of the engine itself: chain legs passed over (with reasons), results dropped for lack of a link.
        const engineNotes = selected.value.notes ?? []
        if (engineNotes.length) fallbackNote = (fallbackNote ? fallbackNote + '\n' : '') + engineNotes.join('\n')
      } catch (error) {
        if (signal?.aborted) throw error
        enginesTried.push(...ids)
        if (error instanceof NoBackendError) {
          // A platform that is down is an error with its reason; one that answered with nothing is an empty result that says so.
          if (platform) return this.platformFailure(platform.id, error)
          // Every engine answered empty or was skipped (no runtime failure): report that, do not fail or cache it.
          if (allAttemptsBenign(error.attempts)) return this.emptyResult(ids, 'none', error.attempts)
          // Engines of platforms (not one named platform) whose login was not usable: the same suggestions lead the message.
          const met = mergeSuggestions(...error.attempts.map(a => a.loginSuggestions))
          if (met.length) throw attachSuggestions(new NoBackendError(suggestionsText(met) + '\n' + error.message, error.attempts), met)
        }
        throw error
      }
    }
    availableCount ??= outcome.sources.length

    // 3. Persist (atomic query + rows). A storage failure must not lose results
    // the network already paid for: it is logged and the search still returns.
    const finalOutcome = outcome
    const finalId = usedId
    this.store.bestEffort('recordSearch', () => this.store.recordSearch({
      kind,
      query: nq,
      ...platform ? { platform: platform.id } : {},
      // History keeps naming the concrete backend that answered for a platform (`opencli-twitter`).
      engine: platform ? viaId ?? finalId : finalId,
      status: 'ok',
      cacheKey,
      detail: JSON.stringify({ ...finalOutcome.content ? { content: finalOutcome.content } : {}, engine: finalId, ...backendId ? { backend: backendId } : {}, enginesTried, requestedCount: count, ...fallbackNote ? { fallbackNote } : {} }),
    }, finalOutcome.sources.map((source, i) => {
      const extra = persistExtras ? persistExtras[i]! : JSON.stringify(originExtra({ ...source.via ? { via: source.via } : {}, ...source.tag ? { tag: source.tag } : {}, ...source.confidence !== undefined ? { confidence: source.confidence } : {} }))
      return extra === '{}' ? source : { ...source, extra }
    }), platform ? 'platform-' + platform.id : finalId))

    const result: RouterSearchResult = {
      ...outcome.content ? { content: outcome.content } : {},
      sources: shapeSources(outcome.sources, count),
      engine: usedId,
      enginesTried,
      fromCache: false,
      availableCount,
      ...backendId ? { backend: backendId } : {},
      ...fallbackNote ? { fallbackNote } : {},
    }
    // 4. Warm the in-process LRU (memory-only; survives across SQLite hits). Login suggestions belong to this run only: a later hit did not meet the problem.
    this.memory.set(memoryKey, result)
    return suggestions.length ? { ...result, loginSuggestions: suggestions } : result
  }

  /**
   * No engine failed at runtime: each returned ENGINE_EMPTY or was skipped
   * (unavailable / cooldown). Zero sources plus an explanation (never cached).
   */
  private emptyResult(ids: readonly string[], engine: string, attempts: readonly BackendAttempt[] = []): RouterSearchResult {
    const skipped = attempts.filter(a => a.outcome === 'skipped')
    return {
      sources: [],
      engine,
      enginesTried: [...ids],
      fromCache: false,
      availableCount: 0,
      fallbackNote: 'all engines returned no results' + (skipped.length ? ' or were unavailable' : '') + ' (tried: ' + ids.join(', ') + ')'
        + (skipped.length ? '; skipped: ' + skipped.map(a => a.id + ' (' + (a.detail ?? 'unavailable') + ')').join(', ') : ''),
    }
  }

  /**
   * A platform provider that did not answer. Empty (it ran and found nothing) is a result with the provider's own hint
   * (login, selectors); anything else is the error `platform <id> unavailable (tried: ...): <reason>`.
   */
  private platformFailure(id: string, error: NoBackendError): RouterSearchResult {
    if (allAttemptsEmpty(error.attempts)) {
      return { sources: [], engine: id, enginesTried: [id], fromCache: false, availableCount: 0, fallbackNote: 'no results: ' + (error.attempts[0]?.detail ?? id) }
    }
    const last = [...error.attempts].reverse().find(a => a.detail)
    const suggestions = mergeSuggestions(...error.attempts.map(a => a.loginSuggestions))
    const message = (suggestions.length ? suggestionsText(suggestions) + '\n' : '') + 'platform ' + id + ' unavailable (tried: ' + error.attempts.map(a => a.id).join(', ') + ')' + (last?.detail ? ': ' + last.detail : '')
    // Never ran (failed its local probe, cooling down): a structured "not available", with what is missing.
    if (error.attempts.length && error.attempts.every(a => a.outcome === 'skipped')) throw new SourceUnavailableError(message, id, error.attempts.map(a => a.detail ?? 'unavailable'))
    throw new PlatformFailedError(message, [id], suggestions)
  }

  /**
   * ctx.web provider adapter: route the seam request through this router.
   * Returns a WebSearchResult-shaped value for the built-in web_search tool.
   */
  async searchAsProvider(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const cfg = this.dynamic()
    const result = await this.search({
      query: request.query,
      count: request.maxResults ?? cfg.searchMaxResults,
      fresh: false,
      multi: cfg.parallelEngines,
      signal,
      skipSeam: true,
    })
    return {
      ...result.content ? { content: result.content } : {},
      sources: result.sources.map(s => ({ url: s.url, ...s.title ? { title: s.title } : {}, ...s.snippet ? { snippet: s.snippet } : {}, ...s.publishedAt ? { publishedAt: s.publishedAt } : {} })),
      // Cut only when the router really had more sources than it returned.
      truncated: (result.availableCount ?? result.sources.length) > result.sources.length,
    }
  }
}
