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
import { withWarmSession, opencliSearchSpec } from '../src/cli/opencli.ts'
import { createPlatformCacheKey, createSearchCacheKey } from '../src/cache-key.ts'
import { expectedPlanProfile, loginScopeOf, loginScopeProblem, readLoginPlan, runWithLogin } from '../src/login-profile.ts'
import { BROWSER_020 } from './browser-stub.ts'
import { fakeOpencli, OPENCLI_SILENT_HELP, posix, withCommands } from './cli-helpers.ts'
import { keepEventLoopAlive } from './keep-alive.ts'

keepEventLoopAlive()

// ── the two routes behind one harness ────────────────────────────────────────
//   browser:    reddit through dsh-browser's OpenCLI (browser.opencli stub)
//   standalone: zhihu through a fake `opencli` command on PATH

type Kind = 'ok' | 'needs_login' | 'disconnected' | 'blocked' | 'rate_limited' | 'timeout' | 'empty'
type Route = 'browser' | 'standalone'

const yaml = (code: string, message: string): string => ['ok: false', 'error:', '  code: ' + code, '  message: ' + message, '  help: see opencli profile list', '  exitCode: 69'].join('\n')
const FAILURES: Record<Exclude<Kind, 'ok' | 'empty'>, { code: number; stderr: string }> = {
  needs_login: { code: 77, stderr: yaml('AUTH_REQUIRED', 'Not logged in') },
  disconnected: { code: 69, stderr: yaml('BROWSER_CONNECT', 'Browser profile "work" is not connected') },
  blocked: { code: 1, stderr: yaml('SECURITY_BLOCK', 'blocked') },
  rate_limited: { code: 1, stderr: yaml('RATE_LIMITED', 'slow down') },
  timeout: { code: 75, stderr: yaml('TIMEOUT', 'too slow') },
}
const title = (profile: string): string => 'hit from ' + profile
const rowsOf = (route: Route, profile: string): string => route === 'browser'
  ? '- url: https://www.reddit.com/r/x/comments/1\n  title: ' + title(profile) + '\n'
  : JSON.stringify([{ rank: 1, title: title(profile), type: 'article', author: 'a', votes: 1, url: 'https://zhuanlan.zhihu.com/p/1' }])

const WORK = { id: 'work', label: '工作', opencliProfile: 'pw' }
const HOME = { id: 'home', label: '个人', opencliProfile: 'ph' }
const failover = (candidates: unknown[], extra: Record<string, unknown> = {}): any => ({ mode: 'failover', candidates, scope: { source: 'none', profiles: [] }, warm: false, ...extra })

interface Options {
  /** What each opencli profile (the `--profile` value; '' = none) answers. Default: ok. */
  results?: Record<string, Kind>
  plan?: unknown | ((input: { platform: string; scope?: string[] }) => unknown)
  hasPlan?: boolean
  siteTurn?: 'none' | 'ok' | 'busy' | 'abort'
  config?: Record<string, unknown>
  rule?: unknown
  reportThrows?: boolean
}

interface Env {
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
  return pre + '\n' + fakeOpencli({ zhihu: { stdout: rowsOf('standalone', 'default') } })
}

async function withEnv(route: Route, options: Options, fn: (env: Env) => Promise<void>): Promise<void> {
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
      route, platform, dir,
      search: opts => router.search({ query: opts?.query ?? 'rust', count: 3, fresh: opts?.fresh ?? true, multi: false, signal: opts?.signal, platform: { id: platform } as never, ...opts?.scope ? { loginScope: opts.scope } : {} }),
      calls: () => (route === 'browser' ? browserCalls.map(a => a.join(' ')) : (fs.existsSync(path.join(binDir, 'argv.log')) ? fs.readFileSync(path.join(binDir, 'argv.log'), 'utf8').trim().split('\n') : [])),
      profiles: () => env.calls().map(line => /^--profile (\S+) /.exec(line)?.[1] ?? ''),
      reports, planCalls, turns,
      setPlan: p => { plan = p }, setResults: r => { results = r },
    }
    try { await fn(env) } finally { router.dispose(); store.close(); fs.rmSync(dir, { recursive: true, force: true }) }
  }
  if (route === 'browser') return run()
  // The standalone script reads the profile -> answer table at write time; tests that change results mid-way use browser-route only or one table.
  return withCommands({ opencli: standaloneScript(results) }, async d => { binDir = d; await run() })
}

const swallow = async (promise: Promise<unknown>): Promise<unknown> => { try { return await promise } catch (error) { return error } }
const ROUTES: Route[] = posix ? ['browser', 'standalone'] : ['browser']

// ── plan order, skipping, failover ───────────────────────────────────────────

for (const route of ROUTES) {
  test(route + ': candidates run in plan order; failover on needs_login moves on and reports each run once', async () => {
    await withEnv(route, { plan: failover([WORK, HOME]), results: { pw: 'needs_login', ph: 'ok' } }, async env => {
      const out = await env.search()
      assert.deepEqual(env.profiles(), ['pw', 'ph'])
      assert.equal(out.sources[0].title, title('ph'))
      assert.deepEqual(env.reports.map(r => [r.profile, r.outcome]), [['work', 'needs_login'], ['home', 'ok']])
      assert.match(out.fallbackNote, /「工作」未登录，改用「个人」/)
    })
  })

  test(route + ': failover on profile_disconnected too', async () => {
    await withEnv(route, { plan: failover([WORK, HOME]), results: { pw: 'disconnected', ph: 'ok' } }, async env => {
      const out = await env.search()
      assert.deepEqual(env.profiles(), ['pw', 'ph'])
      assert.equal(out.sources[0].title, title('ph'))
      assert.deepEqual(env.reports.map(r => [r.profile, r.outcome]), [['work', 'profile_disconnected'], ['home', 'ok']])
    })
  })

  test(route + ': a skipped candidate is never run (no opencli call, no site turn, no report)', async () => {
    const plan = failover([{ ...WORK, skip: { reason: 'needs_login', since: new Date(Date.now() - 5.5 * 3_600_000).toISOString() } }, HOME])
    await withEnv(route, { plan, siteTurn: 'ok', results: { ph: 'ok' } }, async env => {
      const out = await env.search()
      assert.deepEqual(env.profiles(), ['ph'])
      assert.deepEqual(env.turns, ['turn:home@0', 'release:home@1'])
      assert.deepEqual(env.reports.map(r => r.profile), ['home'])
      assert.equal(out.sources[0].title, title('ph'))
      assert.match(out.fallbackNote, /「工作」\d+ 小时内确认未登录（\d\d-\d\d \d\d:\d\d）.*改用「个人」/)
    })
  })

  for (const kind of ['blocked', 'rate_limited', 'timeout'] as const) {
    test(route + ': ' + kind + ' never switches accounts', async () => {
      await withEnv(route, { plan: failover([WORK, HOME]), results: { pw: kind, ph: 'ok' } }, async env => {
        const error = await swallow(env.search())
        assert.ok(error instanceof Error, 'the search failed')
        assert.deepEqual(env.profiles(), ['pw'], 'the second candidate was not tried')
        assert.equal(env.reports.length, 1)
        assert.equal(env.reports[0]!.profile, 'work')
      })
    })
  }

  test(route + ': an empty answer is an answer: no failover', async () => {
    await withEnv(route, { plan: failover([WORK, HOME]), results: { pw: 'empty', ph: 'ok' } }, async env => {
      await swallow(env.search())
      assert.deepEqual(env.profiles(), ['pw'])
    })
  })

  test(route + ': a fixed plan runs its one candidate only, even when it is not logged in', async () => {
    await withEnv(route, { plan: { ...failover([WORK, HOME]), mode: 'fixed' }, results: { pw: 'needs_login', ph: 'ok' } }, async env => {
      const error = await swallow(env.search()) as Error
      assert.match(error.message, /not logged in|未登录/)
      assert.deepEqual(env.profiles(), ['pw'])
    })
    await withEnv(route, { plan: { ...failover([HOME]), mode: 'single' }, results: { ph: 'ok' } }, async env => {
      assert.equal((await env.search()).sources[0].title, title('ph'))
      assert.deepEqual(env.profiles(), ['ph'])
    })
  })

  test(route + ': a fixed plan whose one candidate is skipped does not fall to the next one', async () => {
    await withEnv(route, { plan: { ...failover([{ ...WORK, skip: { reason: 'disconnected' } }, HOME]), mode: 'fixed' }, results: { ph: 'ok' } }, async env => {
      const error = await swallow(env.search()) as Error
      assert.match(error.message, /「工作」没有连接/)
      assert.deepEqual(env.calls(), [])
    })
  })

  test(route + ': every candidate skipped: one failure that lists each of them and says where to log in / what to connect; nothing runs', async () => {
    const since = new Date(Date.now() - 5.5 * 3_600_000).toISOString()
    const plan = failover([{ ...WORK, skip: { reason: 'disconnected' } }, { ...HOME, skip: { reason: 'needs_login', since } }])
    await withEnv(route, { plan, siteTurn: 'ok' }, async env => {
      const error = await swallow(env.search()) as Error
      assert.match(error.message, /「工作」没有连接；「个人」6 小时内确认未登录（\d\d-\d\d \d\d:\d\d）/)
      assert.match(error.message, /在 Chrome 里打开 profile「工作」并确认已启用 OpenCLI 扩展/)
      assert.match(error.message, /在 Chrome profile「个人」里登录 /)
      assert.deepEqual(env.calls(), [])
      assert.deepEqual(env.turns, [])
      assert.deepEqual(env.reports, [])
    })
  })

  test(route + ': every candidate ran and failed over: the failure lists them and ends the search (both reported)', async () => {
    await withEnv(route, { plan: failover([WORK, HOME]), results: { pw: 'disconnected', ph: 'needs_login' } }, async env => {
      const error = await swallow(env.search()) as Error
      assert.match(error.message, /「工作」没有连接；「个人」未登录/)
      assert.deepEqual(env.profiles(), ['pw', 'ph'])
      assert.deepEqual(env.reports.map(r => r.outcome), ['profile_disconnected', 'needs_login'])
    })
  })

  test(route + ': the site turn is awaited before the run and released after it, on success and on failure', async () => {
    await withEnv(route, { plan: failover([WORK, HOME]), siteTurn: 'ok', results: { pw: 'needs_login', ph: 'ok' } }, async env => {
      await env.search()
      // turn:<profile>@<opencli calls so far>: the turn is taken before the run, released after it.
      assert.deepEqual(env.turns, ['turn:work@0', 'release:work@1', 'turn:home@1', 'release:home@2'])
    })
    await withEnv(route, { plan: failover([WORK, HOME]), siteTurn: 'ok', results: { pw: 'blocked' } }, async env => {
      await swallow(env.search())
      assert.deepEqual(env.turns, ['turn:work@0', 'release:work@1'])
    })
  })

  test(route + ': SITE_BUSY fails the leg with a retryable error; nothing runs and no other account is tried', async () => {
    await withEnv(route, { plan: failover([WORK, HOME]), siteTurn: 'busy' }, async env => {
      const error = await swallow(env.search()) as Error
      assert.match(error.message, /队列繁忙/)
      assert.deepEqual(env.calls(), [])
      assert.deepEqual(env.reports, [])
    })
  })

  test(route + ': an aborted site turn is a cancellation: no run, no report', async () => {
    const controller = new AbortController()
    await withEnv(route, { plan: failover([WORK, HOME]), siteTurn: 'abort' }, async env => {
      // The signal itself is not aborted: the turn's AbortError alone says the search was cancelled.
      const error = await swallow(env.search({ signal: controller.signal }))
      assert.ok(error instanceof Error)
      assert.deepEqual(env.calls(), [])
      assert.deepEqual(env.reports, [])
    })
  })

  test(route + ': the setting opencliProfile overrides the plan (a note says so when a loginScope was given); the plan is not even asked', async () => {
    await withEnv(route, { plan: failover([WORK, HOME]), config: { opencliProfile: 'chosen' }, results: { chosen: 'ok' } }, async env => {
      const out = await env.search({ scope: ['work'] })
      assert.deepEqual(env.profiles(), ['chosen'])
      assert.deepEqual(env.planCalls, [])
      assert.match(out.fallbackNote, /opencliProfile（chosen）.*loginScope/)
    })
    await withEnv(route, { plan: failover([WORK, HOME]), config: { opencliProfile: 'chosen' }, results: { chosen: 'ok' } }, async env => {
      const out = await env.search()
      assert.ok(!out.fallbackNote, 'no scope given: no note')
    })
  })

  test(route + ': no loginPlan at all is M1: the browser rule decides, and a scope that cannot apply is said so', async () => {
    await withEnv(route, { hasPlan: false, rule: WORK, results: { pw: 'ok' } }, async env => {
      const out = await env.search({ scope: ['work'] })
      assert.deepEqual(env.profiles(), ['pw'])
      assert.match(out.fallbackNote, /没有生效.*loginPlan/)
    })
  })

  test(route + ': a plan that is malformed, empty or throwing is M1', async () => {
    for (const plan of ['junk', { mode: 'weird', candidates: [] }, failover([]), () => { throw new Error('plan boom') }]) {
      await withEnv(route, { plan, rule: HOME, results: { ph: 'ok' } }, async env => {
        const out = await env.search()
        assert.deepEqual(env.profiles(), ['ph'])
        assert.equal(out.sources[0].title, title('ph'))
      })
    }
  })

  test(route + ': the scope and the plan note go into the notes once; the call\'s loginScope reaches the plan', async () => {
    const plan = failover([WORK], { scope: { source: 'user', profiles: ['work'], ignored: ['ghost'] }, note: '模型给的范围被你的范围覆盖' })
    await withEnv(route, { plan }, async env => {
      const out = await env.search({ scope: ['work', 'home', 'work'] })
      // Asked twice: by the router for the cache key, by the leg for the run; both with the scope, deduplicated.
      assert.ok(env.planCalls.length >= 1 && env.planCalls.every(c => c.platform === env.platform && JSON.stringify(c.scope) === '["work","home"]'), JSON.stringify(env.planCalls))
      const note: string = out.fallbackNote
      assert.equal(note.split('登录范围（你设的）: 工作').length, 2)
      assert.match(note, /登录范围里被忽略的: ghost/)
      assert.equal(note.split('模型给的范围被你的范围覆盖').length, 2)
    })
    await withEnv(route, { plan }, async env => {
      await env.search()
      assert.ok(env.planCalls.length >= 1 && env.planCalls.every(c => c.platform === env.platform && !('scope' in c)), 'no scope: none is sent')
    })
  })

  test(route + ': an async loginPlan is awaited too', async () => {
    await withEnv(route, { plan: async () => failover([HOME]), results: { ph: 'ok' } }, async env => {
      await env.search()
      assert.deepEqual(env.profiles(), ['ph'])
    })
  })

  test(route + ': the cache is keyed by the profile that produced the result', async () => {
    const results = { pw: 'needs_login', ph: 'ok' } as const
    await withEnv(route, { plan: failover([WORK, HOME]), results }, async env => {
      const first = await env.search({ fresh: false })
      assert.equal(first.fromCache, false)
      assert.equal(first.sources[0].title, title('ph'))
      assert.equal(env.profiles().length, 2)
      // The browser now knows work is not logged in: the expected first profile is home, which is where the result is stored.
      env.setPlan(failover([{ ...WORK, skip: { reason: 'needs_login' } }, HOME]))
      const second = await env.search({ fresh: false })
      assert.equal(second.fromCache, true)
      assert.equal(env.profiles().length, 2, 'served from the cache, no new run')
      // Work is expected first again: another key, a real run (which fails over again here).
      env.setPlan(failover([WORK, HOME]))
      const third = await env.search({ fresh: false })
      assert.equal(third.fromCache, false)
      assert.equal(env.profiles().length, 4)
    })
  })
}

test('standalone: warm uses a persistent site session instead of an ephemeral tab (background window stays); not warm keeps the ephemeral form', { skip: !posix }, async () => {
  await withEnv('standalone', { plan: failover([WORK], { warm: true }), results: { pw: 'ok' } }, async env => {
    await env.search()
    const line = env.calls()[0]!
    assert.match(line, /--window background --site-session persistent$/)
    assert.doesNotMatch(line, /ephemeral|--keep-tab/)
  })
  await withEnv('standalone', { plan: failover([WORK], { warm: false }), results: { pw: 'ok' } }, async env => {
    await env.search()
    assert.match(env.calls()[0]!, /--window background --site-session ephemeral --keep-tab false$/)
  })
})

test('standalone: an opencli whose command lacks the silent options gets none, warm or not', { skip: !posix }, async () => {
  const help = OPENCLI_SILENT_HELP.split('\n').filter(l => !l.includes('--keep-tab')).join('\n')
  clearProbeCache(); clearOpencliCache()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsp-loginstrategy-'))
  const store = new Store(path.join(dir, 'store.db'))
  const script = 'if [ "$1" = "--profile" ] && [ "$4" = "search" ] && [ "$5" != "--help" ]; then printf \'%s\\n\' "$*" >> "$(dirname "$0")/argv.log"; echo \'' + rowsOf('standalone', 'pw') + '\'; exit 0; fi\n' + fakeOpencli({ zhihu: { stdout: rowsOf('standalone', 'x'), help } })
  await withCommands({ opencli: script }, async bin => {
    const browser: any = { ...BROWSER_020, render: async () => ({}), snapshot: async () => ({}), close: async () => {}, searchResults: async () => [], opencli: async () => ({ code: 0, stdout: '', stderr: '' }), loginPlan: () => failover([WORK], { warm: true }) }
    const config = resolveConfig({ engines: ['ddg'], dbPath: path.join(dir, 'store.db'), enableCliBackends: true, opencliEnabled: true, ttlSeconds: 60, platformBackends: { zhihu: ['opencli'] } } as never)
    const router = new SearchRouter({ get: () => undefined } as never, config, store, () => config, () => browser, undefined, createBuiltinRegistry())
    try {
      await router.search({ query: 'rust', count: 3, fresh: true, multi: false, platform: { id: 'zhihu' } as never })
      assert.doesNotMatch(fs.readFileSync(path.join(bin, 'argv.log'), 'utf8'), /--site-session|--window|--keep-tab/)
    } finally { router.dispose(); store.close(); fs.rmSync(dir, { recursive: true, force: true }) }
  })
})

test('browser route: warm adds the persistent background session; not warm adds nothing', async () => {
  await withEnv('browser', { plan: failover([WORK], { warm: true }) }, async env => {
    await env.search()
    assert.equal(env.calls()[0], '--profile pw reddit search rust -f yaml --window background --site-session persistent')
  })
  await withEnv('browser', { plan: failover([WORK], { warm: false }) }, async env => {
    await env.search()
    assert.equal(env.calls()[0], '--profile pw reddit search rust -f yaml')
  })
  // A candidate without an opencli profile runs with opencli's own default.
  await withEnv('browser', { plan: failover([{ id: 'def', label: '默认' }]) }, async env => {
    await env.search()
    assert.equal(env.calls()[0], 'reddit search rust -f yaml')
  })
})

// ── the shared loop on its own ──────────────────────────────────────────────

function hooks(overrides: Record<string, unknown>) {
  const log: string[] = []
  const base = {
    browser: undefined as any, platform: 'zhihu',
    run: async () => 'done',
    disconnected: () => new Error('disconnected'),
    busy: (message: string, hint: string) => Object.assign(new Error('busy: ' + message), { retryable: true, hint }),
    exhausted: (message: string, hint: string, outcome: string) => Object.assign(new Error('exhausted: ' + message), { retryable: false, hint, outcome }),
  }
  return { log, hooks: { ...base, ...overrides } as any }
}

test('runWithLogin: SITE_BUSY is the busy hook (retryable) and a later candidate is not tried; the turn is not taken twice', async () => {
  const { hooks: h } = hooks({ browser: { loginPlan: () => failover([WORK, HOME]), siteTurn: async () => { throw Object.assign(new Error('x'), { code: 'SITE_BUSY' }) } } })
  await assert.rejects(runWithLogin(h), (e: any) => { assert.equal(e.retryable, true); assert.match(e.message, /队列繁忙/); return true })
})

test('runWithLogin: the exhausted failure is not retryable and carries the last cause; a throwing release does not matter', async () => {
  let released = 0
  const { hooks: h } = hooks({
    browser: { loginPlan: () => failover([WORK, HOME]), siteTurn: async () => ({ waitedMs: 0, release: () => { released++; throw new Error('release boom') } }) },
    run: async (login: any) => { throw Object.assign(new Error('x'), { code: 'CLI_NOT_LOGGED_IN', loginOutcome: login.profile.id === 'work' ? 'profile_disconnected' : 'needs_login' }) },
  })
  await assert.rejects(runWithLogin(h), (e: any) => { assert.equal(e.retryable, false); assert.equal(e.outcome, 'needs_login'); assert.match(e.hint, /Chrome 里打开 profile「工作」.*登录/); return true })
  assert.equal(released, 2)
})

test('runWithLogin: a cancelled run is rethrown as it is: no failover, no report', async () => {
  const reports: unknown[] = []
  const controller = new AbortController()
  const { hooks: h } = hooks({
    browser: { loginPlan: () => failover([WORK, HOME]), reportLoginOutcome: (r: unknown) => reports.push(r) },
    signal: controller.signal,
    run: async () => { controller.abort(); throw Object.assign(new Error('x'), { code: 'CLI_NOT_LOGGED_IN' }) },
  })
  await assert.rejects(runWithLogin(h), /x/)
  assert.deepEqual(reports, [])
})

test('runWithLogin: fixed and single plans look at their first candidate only', async () => {
  const seen: string[] = []
  for (const mode of ['fixed', 'single']) {
    const { hooks: h } = hooks({
      browser: { loginPlan: () => ({ ...failover([WORK, HOME]), mode }) },
      run: async (login: any) => { seen.push(login.profile.id); throw Object.assign(new Error('x'), { loginOutcome: 'needs_login' }) },
    })
    await assert.rejects(runWithLogin(h), /x/)
  }
  assert.deepEqual(seen, ['work', 'work'])
})

// ── pure helpers ─────────────────────────────────────────────────────────────

test('loginScope: ids are [a-z0-9_-]{1,32}, at most 8; the scope the calls pass on is deduplicated and absent when empty', () => {
  assert.equal(loginScopeProblem(['work', 'home_2', 'a-b']), undefined)
  assert.match(loginScopeProblem('work')!, /array/)
  assert.match(loginScopeProblem(['Work'])!, /loginScope ids/)
  assert.match(loginScopeProblem(['a b'])!, /loginScope ids/)
  assert.match(loginScopeProblem([''])!, /loginScope ids/)
  assert.match(loginScopeProblem(['a'.repeat(33)])!, /loginScope ids/)
  assert.equal(loginScopeProblem(['a'.repeat(32)]), undefined)
  assert.match(loginScopeProblem([1])!, /loginScope ids/)
  assert.equal(loginScopeProblem(Array.from({ length: 8 }, (_, i) => 'p' + i)), undefined)
  assert.match(loginScopeProblem(Array.from({ length: 9 }, (_, i) => 'p' + i))!, /more than 8/)
  assert.deepEqual(loginScopeOf(['a', 'b', 'a']), ['a', 'b'])
  assert.equal(loginScopeOf([]), undefined)
  assert.equal(loginScopeOf(['Bad']), undefined)
})

test('readLoginPlan: a slow, throwing, missing or malformed plan is none; a sync or async one is read; bad candidates are dropped', async () => {
  assert.equal(await readLoginPlan(undefined, 'zhihu'), undefined)
  assert.equal(await readLoginPlan({} as any, 'zhihu'), undefined)
  const started = Date.now()
  assert.equal(await readLoginPlan({ loginPlan: () => new Promise(() => {}) } as any, 'zhihu', undefined, 50), undefined)
  assert.ok(Date.now() - started < 1000)
  assert.equal(await readLoginPlan({ loginPlan: async () => { throw new Error('x') } } as any, 'zhihu'), undefined)
  const plan = await readLoginPlan({ loginPlan: () => failover([WORK, { id: 'bad', label: 'b', opencliProfile: '--evil' }, { label: 'no id' }, { ...HOME, skip: { reason: 'weird' } }], { warm: 'yes' }) } as any, 'zhihu')
  assert.deepEqual(plan!.candidates, [WORK, HOME])
  assert.equal(plan!.warm, false, 'only true is warm')
  assert.deepEqual(plan!.scope, { source: 'none', profiles: [] })
})

test('expectedPlanProfile: the first candidate that is not skipped (a fixed plan only looks at its first)', () => {
  const skip = { reason: 'needs_login' as const }
  assert.equal(expectedPlanProfile(failover([{ ...WORK, skip }, HOME])), 'home')
  assert.equal(expectedPlanProfile({ ...failover([{ ...WORK, skip }, HOME]), mode: 'fixed' }), undefined)
  assert.equal(expectedPlanProfile(failover([])), undefined)
  assert.equal(expectedPlanProfile(undefined), undefined)
})

test('cache keys: the login profile is part of a platform key only when given; a scope is part of a classic key only when given', () => {
  const base = { platform: 'zhihu', query: 'rust', count: 3 }
  assert.equal(createPlatformCacheKey(base), createPlatformCacheKey({ ...base, loginProfile: undefined }))
  assert.notEqual(createPlatformCacheKey(base), createPlatformCacheKey({ ...base, loginProfile: 'work' }))
  assert.notEqual(createPlatformCacheKey({ ...base, loginProfile: 'home' }), createPlatformCacheKey({ ...base, loginProfile: 'work' }))
  const classic = { query: 'rust', engines: ['zhihu'], count: 3, multi: false }
  assert.equal(createSearchCacheKey(classic), createSearchCacheKey({ ...classic, loginScope: undefined }))
  assert.notEqual(createSearchCacheKey(classic), createSearchCacheKey({ ...classic, loginScope: ['work'] }))
})

test('withWarmSession: persistent replaces ephemeral and the kept tab option goes; a spec without the silent options is unchanged', () => {
  const entry = { site: 'zhihu', hasLimit: true, browser: true, strategy: 'cookie' } as any
  const silent = opencliSearchSpec('zhihu', entry, { silent: true })!
  const warm = withWarmSession(silent)
  assert.deepEqual(warm.search.argv, ['zhihu', 'search', '{query}', '--limit', '{count}', '-f', 'json', '--window', 'background', '--site-session', 'persistent'])
  assert.notEqual(warm, silent)
  const plain = opencliSearchSpec('zhihu', entry, { silent: false })!
  assert.equal(withWarmSession(plain), plain)
  assert.match(silent.search.argv.join(' '), /ephemeral --keep-tab false/, 'the original is not changed')
})
