/**
 * Platform backend chains (dev-plan M12): every platform provider resolves an ORDERED chain of backends - a standalone CLI
 * spec (xhs, rdt, zhihu, twitter, bili, yt-dlp, omnireach, gh, ...), the standalone OpenCLI (`opencli`), the dsh-browser
 * OpenCLI bridge (`browser-opencli`), dsh-browser's rendered search page (`browser-search`), or the plugin's REST client
 * (`rest`). The order is configurable (`platformBackends`). A backend that is missing, incompatible or not logged in is
 * skipped with its reason; the provider is unavailable only when the whole chain is, and its error names what to install
 * or run. Readiness is local: no search, no login.
 * @module web-search-pro/cli/chain
 */

import {
  githubCodeEngine, githubEngine, githubIssuesEngine, OPENCLI_PLATFORMS, opencliEngine, playwrightPlatformEngine, type Engine, type EngineDeps,
} from '../engines.ts'
import { PLATFORM_SEARCH_SPECS } from '../platform-search.ts'
import { browserGap } from '../browser-access.ts'
import type { ResolvedConfig } from '../config.ts'
import { BUILTIN_CLI_SPECS } from './builtin-specs.ts'
import { backendServes, CHAIN_PLATFORMS, DEFAULT_CHAINS, OPENCLI_SITE_OF } from './chains-spec.ts'
import { cliSpecEngine, disabledBySettings, probeError, specReadiness, type SpecReadiness } from './engine.ts'
import { discoverOpencliSite, OPENCLI_PROBE, opencliSiteVerification, planOpencliSearch, withWarmSession } from './opencli.ts'
import { cachedProbe, probeCli } from './probe.ts'
import { CliAdapterError, runCliSearchDetailed } from './runner.ts'
import { classifyOpencliConnect, opencliProfileProblem } from './opencli-profile.ts'
import { profileDisconnectedProblem, runWithLogin, withProfileHints } from '../login-profile.ts'
import { resolveCliAdapters, USER_DEFINED, type CliAdapterSpec } from './spec.ts'

export type BackendKind = 'cli' | 'opencli' | 'browser-opencli' | 'browser-search' | 'rest' | 'custom-cli'

export { DEFAULT_CHAINS, CHAIN_PLATFORMS }

export interface LegReadiness {
  ready: boolean
  installation: 'missing' | 'detected' | 'incompatible' | 'not_required'
  version?: string
  credential?: 'not_required' | 'missing' | 'configured'
  reason?: string
  /** Why it is skipped (absent when ready). */
  code?: 'disabled' | 'cli_missing' | 'cli_incompatible' | 'not_logged_in' | 'browser_missing' | 'unsupported'
}

export interface ChainLeg {
  /** Backend id as written in `platformBackends`. */
  id: string
  kind: BackendKind
  label: string
  engine: Engine
  readiness(): Promise<LegReadiness>
  /** How far this backend's contract was checked (`live`, `contract-only`, `docs-only`, `unverified`). */
  verification: string
}

export interface ChainResolution {
  legs: ChainLeg[]
  /** Problems of the configuration (an unknown or foreign backend id), for `sources.status`. */
  diagnostics: string[]
}

export interface ChainContext {
  deps: EngineDeps
  config: ResolvedConfig
}

/** All specs a chain may use: the built-ins by id and the user's `cliAdapters` as `custom-cli:<id>`. */
export function allSpecs(config: Pick<ResolvedConfig, 'cliAdapters'>): { specs: Map<string, CliAdapterSpec>; diagnostics: string[] } {
  const specs = new Map<string, CliAdapterSpec>(BUILTIN_CLI_SPECS.map(spec => [spec.id, spec]))
  const user = resolveCliAdapters(config.cliAdapters)
  for (const [id, spec] of user.specs) specs.set('custom-cli:' + id, spec)
  return { specs, diagnostics: user.diagnostics }
}

const fromSpec = (r: SpecReadiness): LegReadiness => ({
  ready: r.ready, installation: r.installation, ...r.version ? { version: r.version } : {}, ...r.credential ? { credential: r.credential } : {}, ...r.reason ? { reason: r.reason } : {},
  ...r.code !== 'ok' ? { code: r.code } : {},
})

function specLeg(id: string, spec: CliAdapterSpec, platform: string, ctx: ChainContext): ChainLeg {
  return {
    id, kind: id.startsWith('custom-cli:') ? 'custom-cli' : 'cli', label: spec.bins[0]!,
    engine: cliSpecEngine(spec, platform, ctx.deps, { id, label: spec.bins[0]!, ...id.startsWith('custom-cli:') ? { userDefined: true } : {} }),
    readiness: async () => fromSpec(await specReadiness(spec, ctx.deps)),
    verification: spec.verification?.status ?? (id.startsWith('custom-cli:') ? USER_DEFINED : 'unverified'),
  }
}

function opencliLeg(platform: string, ctx: ChainContext): ChainLeg {
  const site = OPENCLI_SITE_OF[platform]!
  const engine: Engine = {
    id: 'opencli',
    backend: 'opencli',
    label: 'OpenCLI (standalone)',
    available: () => !disabledBySettings({ id: 'opencli' }, ctx.deps) && (cachedProbe(OPENCLI_PROBE)?.state ?? 'detected') === 'detected',
    unavailableReason: () => {
      const probe = cachedProbe(OPENCLI_PROBE)
      return disabledBySettings({ id: 'opencli' }, ctx.deps) ?? (probe && probe.state !== 'detected' ? probeError(OPENCLI_PROBE, probe)?.message : undefined)
    },
    async search(query, count, signal, options) {
      const off = disabledBySettings({ id: 'opencli' }, ctx.deps)
      if (off) throw new CliAdapterError(off, 'CLI_NOT_FOUND')
      const probe = await probeCli(OPENCLI_PROBE)
      const failure = probe.state === 'detected' ? undefined : probeError(OPENCLI_PROBE, probe)
      if (failure) throw failure
      const plan = await planOpencliSearch(platform, site, probe.version)
      if (!plan.spec) throw new CliAdapterError(plan.problem ?? 'opencli site ' + site + ' cannot be used by this adapter', 'CLI_CONTRACT_MISMATCH', plan.hint)
      const spec = plan.spec
      const profileProblem = opencliProfileProblem(ctx.config.opencliProfile)
      if (profileProblem) throw new CliAdapterError('opencli: ' + profileProblem, 'CLI_FAILED', '在 wsp 设置 `opencliProfile` 里填 profile 的别名或 id（`opencli profile list` 可以查看），或留空使用 opencli 自己的默认')
      // `--profile` is a root option of opencli, placed before the subcommand; only this search touches the browser (`list`, `--version` and `--help` are local).
      // One shared loop (login-profile.ts) picks the profile(s): the setting, else the browser's login plan (candidates, failover, site turn), else the browser's rule.
      const browser = ctx.deps.browser
      const { value, notes, profile, suggestions } = await runWithLogin({
        browser, platform, setting: ctx.config.opencliProfile, scope: options?.login?.scope, signal,
        run: async (login, warm) => runCliSearchDetailed(warm ? withWarmSession(spec) : spec, { query, count, signal }, {
          platform, bin: probe.path ?? 'opencli', rootArgs: login.rootArgs,
          refineUnavailable: message => {
            const problem = classifyOpencliConnect(message)
            if (!problem) return undefined
            const own = problem.kind === 'profile_disconnected' && login.source === 'browser' && login.profile ? profileDisconnectedProblem(login, platform) : problem
            return { message: own.message, hint: own.hint, loginOutcome: 'profile_disconnected' }
          },
          ...probe.pathPrefix ? { pathPrefix: probe.pathPrefix } : {},
        }),
        // The browser already knows this profile is not connected: opencli would wait for the extension for most of a minute. Fail at once (nothing to report: no row would change).
        disconnected: login => {
          const problem = profileDisconnectedProblem(login, platform)
          const error = new CliAdapterError(problem.message, 'CLI_FAILED', problem.hint, false)
          error.loginOutcome = 'profile_disconnected'
          return error
        },
        busy: (message, hint) => new CliAdapterError('opencli: ' + message, 'CLI_FAILED', hint, true),
        exhausted: (message, hint, outcome) => {
          const error = new CliAdapterError('opencli: ' + message, outcome === 'needs_login' ? 'CLI_NOT_LOGGED_IN' : 'CLI_FAILED', hint, false)
          error.loginOutcome = outcome
          return error
        },
        decorate: (error, login) => withProfileHints(error, { browser, login, platform }),
      })
      const { sources, skipped } = value
      const resultNotes = [...notes, ...skipped ? [skipped + ' result' + (skipped === 1 ? '' : 's') + ' without a link skipped'] : []]
      return { sources, via: 'opencli', backend: 'opencli', ...profile ? { loginProfile: profile } : {}, ...resultNotes.length ? { notes: resultNotes } : {}, ...suggestions?.length ? { loginSuggestions: suggestions } : {} }
    },
  }
  return {
    id: 'opencli', kind: 'opencli', label: 'OpenCLI (standalone)', engine, verification: opencliSiteVerification(site).status,
    async readiness() {
      const off = disabledBySettings({ id: 'opencli' }, ctx.deps)
      if (off) return { ready: false, installation: 'missing', reason: 'opencli: ' + off, code: 'disabled' }
      const probe = await probeCli(OPENCLI_PROBE)
      if (probe.state !== 'detected') return { ready: false, installation: probe.state, ...probe.version ? { version: probe.version } : {}, reason: 'opencli: ' + (probe.reason ?? 'not installed') + (probe.state === 'missing' ? '' : ''), code: probe.state === 'missing' ? 'cli_missing' : 'cli_incompatible' }
      const found = await discoverOpencliSite(site, { version: probe.version })
      const entry = found.entry
      if (!entry) return { ready: false, installation: 'detected', ...probe.version ? { version: probe.version } : {}, reason: 'opencli: ' + (found.problem ?? 'no read `search` command for the site ' + site), code: 'unsupported' }
      return { ready: true, installation: 'detected', ...probe.version ? { version: probe.version } : {}, ...entry.strategy === 'public' ? { credential: 'not_required' as const } : {} }
    },
  }
}

function browserOpencliLeg(platform: string, ctx: ChainContext): ChainLeg {
  const engine: Engine = { ...opencliEngine(platform, ctx.deps), backend: 'browser-opencli' }
  return {
    id: 'browser-opencli', kind: 'browser-opencli', label: 'dsh-browser OpenCLI', engine, verification: 'unverified',
    async readiness() {
      const gap = browserGap(ctx.deps.browser, 'opencli', 'platform ' + platform)
      const off = !ctx.deps.enableCli ? 'CLI backends are disabled in settings (enableCliBackends)' : !ctx.deps.opencliEnabled ? 'the OpenCLI backend is disabled in settings (opencliEnabled)' : undefined
      const reason = gap ?? off
      const installation = !ctx.deps.browser ? 'missing' as const : gap ? 'incompatible' as const : 'detected' as const
      return reason ? { ready: false, installation, reason: 'browser-opencli: ' + reason, code: gap ? 'browser_missing' : 'disabled' } : { ready: true, installation }
    },
  }
}

function browserSearchLeg(platform: string, ctx: ChainContext): ChainLeg {
  const engine: Engine = { ...playwrightPlatformEngine(platform, ctx.deps), backend: 'browser-search' }
  return {
    id: 'browser-search', kind: 'browser-search', label: 'dsh-browser search page', engine, verification: 'unverified',
    async readiness() {
      const gap = browserGap(ctx.deps.browser, 'searchResults', 'platform ' + platform)
      const bound = ctx.config.browserBindings?.[platform]?.authProfile
      return gap
        ? { ready: false, installation: !ctx.deps.browser ? 'missing' : 'incompatible', ...bound ? { credential: 'configured' as const } : {}, reason: 'browser-search: ' + gap, code: 'browser_missing' }
        : { ready: true, installation: 'detected', ...bound ? { credential: 'configured' as const } : {} }
    },
  }
}

const REST_ENGINES: Readonly<Record<string, (deps: EngineDeps) => Engine>> = { github: githubEngine, 'github-issues': githubIssuesEngine, 'github-code': githubCodeEngine }

function restLeg(platform: string, ctx: ChainContext): ChainLeg {
  const engine: Engine = { ...REST_ENGINES[platform]!(ctx.deps), backend: 'rest' }
  return {
    id: 'rest', kind: 'rest', label: 'GitHub REST API', engine, verification: 'live',
    async readiness() {
      const ready = engine.available()
      return ready
        ? { ready, installation: 'not_required', credential: (ctx.deps.githubToken?.length ?? 0) > 0 ? 'configured' : 'not_required' }
        : { ready, installation: 'not_required', credential: 'missing', reason: 'rest: GitHub code search requires authentication: set $GITHUB_TOKEN (or config githubToken)', code: 'not_logged_in' }
    },
  }
}

/** The chain of one platform: the configured (`platformBackends`) or default order, each id turned into a leg or into a diagnostic. */
export function resolveChain(platform: string, ctx: ChainContext): ChainResolution {
  const { specs } = allSpecs(ctx.config)
  const configured = ctx.config.platformBackends?.[platform]
  const ids = configured ?? DEFAULT_CHAINS[platform] ?? (platform.startsWith('custom-cli:') ? [platform] : [])
  const legs: ChainLeg[] = []
  const diagnostics: string[] = []
  const skip = (id: string, why: string): void => { diagnostics.push('platformBackends.' + platform + ': "' + id + '" ' + why) }
  const serving = new Map([...specs].map(([id, spec]) => [id, spec.platforms] as const))
  for (const id of ids) {
    if (legs.some(leg => leg.id === id)) continue
    const served = backendServes(id, platform, serving)
    if (!served.ok) { skip(id, served.why ?? 'cannot serve this platform'); continue }
    if (id === 'opencli') legs.push(opencliLeg(platform, ctx))
    else if (id === 'browser-opencli') legs.push(browserOpencliLeg(platform, ctx))
    else if (id === 'browser-search') legs.push(browserSearchLeg(platform, ctx))
    else if (id === 'rest') legs.push(restLeg(platform, ctx))
    else legs.push(specLeg(id, specs.get(id)!, platform, ctx))
  }
  return { legs, diagnostics }
}

export interface ChainEntryReport {
  id: string
  kind: BackendKind
  label: string
  order: number
  state: 'ready' | 'skipped'
  installation?: string
  version?: string
  credential?: string
  reason?: string
  verification: string
}

/**
 * What a chain can do right now, one word for the text and the structured fields alike:
 * `ready` (a backend can run and its login is satisfied or not needed), `login_unverified` (a backend can run but its login
 * cannot be checked locally: a browser session, a keyring), `needs_login` (nothing can run and at least one backend lacks its
 * login or credential), `unavailable` (nothing can run: not installed, incompatible, disabled).
 */
export type ChainState = 'ready' | 'login_unverified' | 'needs_login' | 'unavailable'

export interface ChainReport {
  entries: ChainEntryReport[]
  available: boolean
  state: ChainState
  /** The first ready leg, or the best state among the skipped ones. */
  installation: 'missing' | 'detected' | 'incompatible' | 'not_required'
  credential?: 'not_required' | 'missing' | 'configured'
  /** Why nothing can run: every skip reason in chain order. */
  reason?: string
  diagnosticCode?: string
  diagnostics: string[]
}

/** The credential state a chain reports: its first ready leg's; else `configured` when any leg has one (a binding counts), else `missing` when a leg lacks one. */
function credentialOf(ready: LegReadiness['credential'], all: readonly LegReadiness['credential'][]): LegReadiness['credential'] {
  if (ready) return ready
  return all.includes('configured') ? 'configured' : all.includes('missing') ? 'missing' : undefined
}

/** Local readiness of a whole chain (one probe per leg, cached). */
export async function chainReport(platform: string, ctx: ChainContext): Promise<ChainReport> {
  const { legs, diagnostics } = resolveChain(platform, ctx)
  const checked = await Promise.all(legs.map(async leg => ({ leg, r: await leg.readiness().catch((error: unknown): LegReadiness => ({ ready: false, installation: 'missing', reason: leg.id + ': ' + (error instanceof Error ? error.message : String(error)), code: 'unsupported' })) })))
  const entries: ChainEntryReport[] = checked.map(({ leg, r }, index) => ({
    id: leg.id, kind: leg.kind, label: leg.label, order: index + 1, state: r.ready ? 'ready' : 'skipped', installation: r.installation,
    ...r.version ? { version: r.version } : {}, ...r.credential ? { credential: r.credential } : {}, ...r.reason ? { reason: r.reason } : {}, verification: leg.verification,
  }))
  const firstReady = checked.find(c => c.r.ready)
  const rank = { detected: 3, incompatible: 2, not_required: 3, missing: 1 } as const
  const best = checked.map(c => c.r).sort((a, b) => rank[b.installation] - rank[a.installation])[0]
  const credentials = checked.map(c => c.r.credential)
  const skipped = checked.filter(c => !c.r.ready)
  const confirmed = checked.find(c => c.r.ready && (c.r.credential === 'configured' || c.r.credential === 'not_required'))
  const state: ChainState = confirmed ? 'ready' : firstReady ? 'login_unverified' : skipped.some(c => c.r.credential === 'missing') ? 'needs_login' : 'unavailable'
  const unverified = checked.filter(c => c.r.ready && c.r.credential === undefined)
  return {
    entries,
    available: !!firstReady,
    state,
    installation: firstReady ? firstReady.r.installation : best?.installation ?? 'missing',
    ...credentialOf(firstReady?.r.credential, credentials) ? { credential: credentialOf(firstReady?.r.credential, credentials)! } : {},
    ...!firstReady ? {
      reason: legs.length
        ? 'no usable backend: ' + skipped.map(c => c.r.reason ?? c.leg.id + ' unavailable').join('; ')
        : 'no usable backend: ' + (diagnostics.join('; ') || 'the chain is empty'),
      diagnosticCode: skipped[0]?.r.code ?? 'no_backend',
    } : {
      ...state === 'login_unverified' ? { reason: 'login not verified: ' + unverified.map(c => c.leg.id).join(', ') + ' will use your own session, which cannot be checked locally' + (skipped.length ? '; skipped: ' + skipped.map(c => c.r.reason ?? c.leg.id + ' unavailable').join('; ') : '') } : {},
      diagnosticCode: ['browser-opencli', 'browser-search', 'opencli'].includes(firstReady.leg.kind) || (firstReady.r.credential === undefined && firstReady.leg.kind !== 'rest') ? 'login_unverified' : 'ok',
    },
    diagnostics,
  }
}
