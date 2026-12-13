import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveConfig } from '../src/config.ts'
import { createBuiltinRegistry } from '../src/providers/index.ts'
import { SearchRouter } from '../src/router.ts'
import { Store } from '../src/store.ts'
import { clearProbeCache } from '../src/cli/probe.ts'
import { clearOpencliCache } from '../src/cli/opencli.ts'
import { BROWSER_020 } from './browser-stub.ts'
import { fakeOpencli, OPENCLI_SILENT_HELP, posix, withCommands } from './cli-helpers.ts'

// ── the two routes behind one harness ────────────────────────────────────────
//   browser:    reddit through dsh-browser's OpenCLI (browser.opencli stub)
//   standalone: zhihu through a fake `opencli` command on PATH

export type Kind = 'ok' | 'needs_login' | 'disconnected' | 'blocked' | 'rate_limited' | 'timeout' | 'empty'
export type Route = 'browser' | 'standalone'

const yaml = (code: string, message: string): string => ['ok: false', 'error:', '  code: ' + code, '  message: ' + message, '  help: see opencli profile list', '  exitCode: 69'].join('\n')
const FAILURES: Record<Exclude<Kind, 'ok' | 'empty'>, { code: number; stderr: string }> = {
  needs_login: { code: 77, stderr: yaml('AUTH_REQUIRED', 'Not logged in') },
  disconnected: { code: 69, stderr: yaml('BROWSER_CONNECT', 'Browser profile "work" is not connected') },
  blocked: { code: 1, stderr: yaml('SECURITY_BLOCK', 'blocked') },
  rate_limited: { code: 1, stderr: yaml('RATE_LIMITED', 'slow down') },
  timeout: { code: 75, stderr: yaml('TIMEOUT', 'too slow') },
}
export const title = (profile: string): string => 'hit from ' + profile
const rowsOf = (route: Route, profile: string): string => route === 'browser'
  ? '- url: https://www.reddit.com/r/x/comments/1\n  title: ' + title(profile) + '\n'
  : JSON.stringify([{ rank: 1, title: title(profile), type: 'article', author: 'a', votes: 1, url: 'https://zhuanlan.zhihu.com/p/1' }])

export const WORK = { id: 'work', label: '工作', opencliProfile: 'pw' }
export const HOME = { id: 'home', label: '个人', opencliProfile: 'ph' }
export const failover = (candidates: unknown[], extra: Record<string, unknown> = {}): any => ({ mode: 'failover', candidates, scope: { source: 'none', profiles: [] }, warm: false, ...extra })

export interface Options {
  /** What each opencli profile (the `--profile` value; '' = none) answers. Default: ok. */
  results?: Record<string, Kind>
  plan?: unknown | ((input: { platform: string; scope?: string[] }) => unknown)
  hasPlan?: boolean
  siteTurn?: 'none' | 'ok' | 'busy' | 'abort'
  config?: Record<string, unknown>
  rule?: unknown
  reportThrows?: boolean
  /** `loginProbe` answers by browser profile id (a function: full control; absent: the browser has no `loginProbe`). */
  probe?: Record<string, string> | ((input: { profile: string; platform: string; signal?: AbortSignal }) => Promise<unknown>)
  /** `loginHelp` answers by browser profile id (absent: no such method). */
  help?: Record<string, unknown> | ((input: { profile?: string; platform: string }) => unknown)
}

export interface Env {
  route: Route
  platform: string
  search(opts?: { signal?: AbortSignal; fresh?: boolean; scope?: string[]; query?: string }): Promise<any>
  /** The opencli calls as one line each (`--profile pw reddit search ...`). */
  calls(): string[]
  /** The `--profile` values of the calls, in order ('' for none). */
  profiles(): string[]
  reports: Array<{ profile: string; platform: string; outcome: string; code?: string }>
  planCalls: Array<{ platform: string; scope?: string[] }>
  turns: string[]
  router: SearchRouter
  probes: Array<{ profile: string; platform: string; hasSignal: boolean; at: number }>
  helps: Array<{ profile?: string; platform: string }>
  setPlan(plan: unknown): void
  setResults(results: Record<string, Kind>): void
  dir: string
}

function standaloneScript(results: Record<string, Kind>): string {
  const pre = Object.entries(results).filter(([profile]) => profile !== '').map(([profile, kind]) => {
    const body = kind === 'ok' ? 'cat <<\'OUT\'\n' + rowsOf('standalone', profile) + '\nOUT\n'
      : kind === 'empty' ? 'echo "[]"\n'
        : 'cat >&2 <<\'ERR\'\n' + FAILURES[kind].stderr + '\nERR\n'
    const code = kind === 'ok' || kind === 'empty' ? 0 : FAILURES[kind].code
    return 'if [ "$1" = "--profile" ] && [ "$2" = "' + profile + '" ] && [ "$4" = "search" ] && [ "$5" != "--help" ]; then\nprintf \'%s\\n\' "$*" >> "$(dirname "$0")/argv.log"\n' + body + 'exit ' + code + '\nfi'
  }).join('\n')
  // No `--profile` (opencli's own default; the implicit candidate and M1 without a rule): `results['']` decides what it answers.
  const bare = results[''] ?? 'ok'
  const site = bare === 'ok' ? { stdout: rowsOf('standalone', 'default') } : bare === 'empty' ? { stdout: '[]' } : { stderr: FAILURES[bare].stderr, code: FAILURES[bare].code }
  return pre + '\n' + fakeOpencli({ zhihu: site })
}

export async function withEnv(route: Route, options: Options, fn: (env: Env) => Promise<void>): Promise<void> {
  clearProbeCache()
  clearOpencliCache()
  const platform = route === 'browser' ? 'reddit' : 'zhihu'
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsp-loginstrategy-'))
  const store = new Store(path.join(dir, 'store.db'))
  let results: Record<string, Kind> = options.results ?? {}
  let plan: unknown = options.plan
  const browserCalls: string[][] = []
  const reports: Env['reports'] = []
  const planCalls: Env['planCalls'] = []
  const turns: string[] = []
  const probes: Env['probes'] = []
  const helps: Env['helps'] = []
  let binDir = ''
  const countCalls = (): number => (route === 'browser' ? browserCalls.length : (fs.existsSync(path.join(binDir, 'argv.log')) ? fs.readFileSync(path.join(binDir, 'argv.log'), 'utf8').trim().split('\n').length : 0))
  const browser: any = {
    ...BROWSER_020, render: async () => ({}), snapshot: async () => ({}), close: async () => {}, searchResults: async () => [],
    opencli: async (args: string[]) => {
      browserCalls.push(args)
      const profile = args[0] === '--profile' ? args[1]! : ''
      const kind = results[profile] ?? 'ok'
      if (kind === 'ok') return { code: 0, stdout: rowsOf('browser', profile), stderr: '' }
      if (kind === 'empty') return { code: 0, stdout: '[]', stderr: '' }
      return { code: FAILURES[kind].code, stdout: '', stderr: FAILURES[kind].stderr }
    },
    loginProfileFor: () => options.rule,
    loginProfiles: async () => ({ profiles: [] }),
    reportLoginOutcome: (input: any) => { if (options.reportThrows) throw new Error('report boom'); reports.push(input) },
    ...options.probe ? {
      loginProbe: async (input: { profile: string; platform: string; signal?: AbortSignal }) => {
        probes.push({ profile: input.profile, platform: input.platform, hasSignal: input.signal instanceof AbortSignal, at: countCalls() })
        if (typeof options.probe === 'function') return options.probe(input)
        return { result: (options.probe as Record<string, string>)[input.profile] ?? 'unknown' }
      },
    } : {},
    ...options.help ? {
      loginHelp: (input: { profile?: string; platform: string }) => {
        helps.push(input)
        if (typeof options.help === 'function') return options.help(input)
        return (options.help as Record<string, unknown>)[input.profile ?? ''] ?? { platform: input.platform, canOpenLogin: false, muted: false }
      },
    } : {},
    ...options.hasPlan === false ? {} : {
      loginPlan: (input: { platform: string; scope?: string[] }) => { planCalls.push(input); return typeof plan === 'function' ? (plan as (i: unknown) => unknown)(input) : plan },
    },
    ...options.siteTurn && options.siteTurn !== 'none' ? {
      siteTurn: async (input: { platform: string; profile: string; signal?: AbortSignal }) => {
        turns.push('turn:' + input.profile + '@' + countCalls())
        if (options.siteTurn === 'busy') throw Object.assign(new Error('site busy'), { code: 'SITE_BUSY' })
        if (options.siteTurn === 'abort') throw Object.assign(new Error('aborted'), { name: 'AbortError' })
        return { waitedMs: 0, release: () => { turns.push('release:' + input.profile + '@' + countCalls()) } }
      },
    } : {},
  }
  const config = resolveConfig({ engines: ['ddg'], dbPath: path.join(dir, 'store.db'), enableCliBackends: true, opencliEnabled: true, agentReachEnabled: true, ttlSeconds: 60, platformBackends: { [platform]: [route === 'browser' ? 'browser-opencli' : 'opencli'] }, ...options.config } as never)
  const router = new SearchRouter({ get: () => undefined } as never, config, store, () => config, () => browser, undefined, createBuiltinRegistry())
  const run = async (): Promise<void> => {
    const env: Env = {
      route, platform, dir, router,
      search: opts => router.search({ query: opts?.query ?? 'rust', count: 3, fresh: opts?.fresh ?? true, multi: false, signal: opts?.signal, platform: { id: platform } as never, ...opts?.scope ? { loginScope: opts.scope } : {} }),
      calls: () => (route === 'browser' ? browserCalls.map(a => a.join(' ')) : (fs.existsSync(path.join(binDir, 'argv.log')) ? fs.readFileSync(path.join(binDir, 'argv.log'), 'utf8').trim().split('\n') : [])),
      profiles: () => env.calls().map(line => /^--profile (\S+) /.exec(line)?.[1] ?? ''),
      reports, planCalls, turns, probes, helps,
      setPlan: p => { plan = p }, setResults: r => { results = r },
    }
    try { await fn(env) } finally { router.dispose(); store.close(); fs.rmSync(dir, { recursive: true, force: true }) }
  }
  if (route === 'browser') return run()
  // The standalone script reads the profile -> answer table at write time; tests that change results mid-way use browser-route only or one table.
  return withCommands({ opencli: standaloneScript(results) }, async d => { binDir = d; await run() })
}

export const swallow = async (promise: Promise<unknown>): Promise<unknown> => { try { return await promise } catch (error) { return error } }
export const ROUTES: Route[] = posix ? ['browser', 'standalone'] : ['browser']
