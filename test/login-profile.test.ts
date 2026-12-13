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
import { EngineError } from '../src/engine-error.ts'
import { CliAdapterError } from '../src/cli/runner.ts'
import { chainEngine } from '../src/providers/platforms.ts'
import { loginOutcomeOf, profileLoginHint, reportLogin, resolveLoginProfile } from '../src/login-profile.ts'
import { BROWSER_020 } from './browser-stub.ts'
import { fakeOpencli, posix, withCommands } from './cli-helpers.ts'
import { keepEventLoopAlive } from './keep-alive.ts'

keepEventLoopAlive()

// ── resolution (pure) ───────────────────────────────────────────────────────

const WORK = { id: 'work', label: '工作', opencliProfile: 'v4dr9abr' }
const bare = (extra: Record<string, unknown>): any => ({ ...BROWSER_020, ...extra })

test('resolution: the opencliProfile setting wins; the browser profile with that opencliProfile (or contextId) is the one reported to', async () => {
  const forPlatform = () => ({ id: 'home', label: '私人', opencliProfile: 'other' })
  // The rule gives another profile than the setting: the setting is passed, and the profile that owns it is found in the list.
  const browser = bare({
    loginProfileFor: forPlatform,
    loginProfiles: async () => ({ profiles: [{ ...WORK, platforms: [], default: false, connected: 'yes', status: [], contextId: 'ctx-1' }] }),
  })
  assert.deepEqual(await resolveLoginProfile({ setting: ' v4dr9abr ', browser, platform: 'zhihu' }), { opencliProfile: 'v4dr9abr', rootArgs: ['--profile', 'v4dr9abr'], source: 'setting', connected: 'yes', profile: WORK })
  assert.deepEqual((await resolveLoginProfile({ setting: 'ctx-1', browser, platform: 'zhihu' })).profile, WORK)
  // Nobody owns the setting: it is still passed, nothing is reported.
  assert.deepEqual(await resolveLoginProfile({ setting: 'nobody', browser, platform: 'zhihu' }), { opencliProfile: 'nobody', rootArgs: ['--profile', 'nobody'], source: 'setting' })
  // The rule's own profile equals the setting: no list needed.
  const same = bare({ loginProfileFor: () => WORK, loginProfiles: async () => { throw new Error('not asked') } })
  assert.deepEqual((await resolveLoginProfile({ setting: 'v4dr9abr', browser: same, platform: 'zhihu' })).profile, WORK)
})

test('resolution: without the setting the browser rule decides; a profile without opencliProfile means opencli\'s default', async () => {
  const asked: string[] = []
  const browser = bare({ loginProfileFor: (input: { platform: string }) => { asked.push(input.platform); return WORK } })
  assert.deepEqual(await resolveLoginProfile({ setting: undefined, browser, platform: 'weibo' }), { opencliProfile: 'v4dr9abr', rootArgs: ['--profile', 'v4dr9abr'], source: 'browser', profile: WORK })
  assert.deepEqual(asked, ['weibo'])
  const noValue = bare({ loginProfileFor: () => ({ id: 'default', label: '默认' }) })
  assert.deepEqual(await resolveLoginProfile({ setting: '', browser: noValue, platform: 'weibo' }), { rootArgs: [], source: 'browser', profile: { id: 'default', label: '默认' } })
})

test('resolution: no browser, an old browser, no rule, a throwing or malformed method, or an unusable value all mean "as before"', async () => {
  const none = { rootArgs: [] }
  assert.deepEqual(await resolveLoginProfile({ browser: undefined, platform: 'zhihu' }), none)
  assert.deepEqual(await resolveLoginProfile({ browser: bare({}), platform: 'zhihu' }), none)
  assert.deepEqual(await resolveLoginProfile({ browser: bare({ loginProfileFor: () => undefined }), platform: 'zhihu' }), none)
  assert.deepEqual(await resolveLoginProfile({ browser: bare({ loginProfileFor: () => { throw new Error('boom') } }), platform: 'zhihu' }), none)
  assert.deepEqual(await resolveLoginProfile({ browser: bare({ loginProfileFor: () => ({ label: 'no id' }) }), platform: 'zhihu' }), none)
  assert.deepEqual(await resolveLoginProfile({ browser: bare({ loginProfileFor: () => 'junk' }), platform: 'zhihu' }), none)
  assert.deepEqual(await resolveLoginProfile({ browser: bare({ loginProfileFor: () => ({ id: 'x', label: 'x', opencliProfile: '--evil' }) }), platform: 'zhihu' }), none, 'a value opencli cannot take never reaches the argv')
  assert.deepEqual(await resolveLoginProfile({ browser: bare({ loginProfileFor: () => ({ id: 'x', label: 'x', opencliProfile: 'a b' }) }), platform: 'zhihu' }), none)
  // The setting with a throwing / hanging list still resolves, quickly, without a profile to report to.
  const started = Date.now()
  assert.deepEqual(await resolveLoginProfile({ setting: 'w', browser: bare({ loginProfiles: () => new Promise(() => {}) }), platform: 'zhihu', budgetMs: 50 }), { opencliProfile: 'w', rootArgs: ['--profile', 'w'], source: 'setting' })
  assert.ok(Date.now() - started < 1000)
  assert.deepEqual(await resolveLoginProfile({ setting: 'w', browser: bare({ loginProfiles: async () => { throw new Error('boom') } }), platform: 'zhihu' }), { opencliProfile: 'w', rootArgs: ['--profile', 'w'], source: 'setting' })
})

// ── outcomes and reporting (pure) ───────────────────────────────────────────

test('outcome mapping: every kind of ending', () => {
  const tagged = (code: string, outcome: string): EngineError => { const e = new EngineError('x', code, false); e.loginOutcome = outcome as never; return e }
  const rows: Array<[string, unknown, string, string | undefined]> = [
    ['plain empty answer', new EngineError('none', 'ENGINE_EMPTY', false), 'ok', undefined],
    ['empty it cannot explain', new EngineError('none', 'ENGINE_EMPTY', false, undefined, 'empty_unconfirmed'), 'empty_unconfirmed', 'ENGINE_EMPTY'],
    ['CLI_NOT_LOGGED_IN', new CliAdapterError('x', 'CLI_NOT_LOGGED_IN'), 'needs_login', 'CLI_NOT_LOGGED_IN'],
    ['ENGINE_AUTH', new EngineError('x', 'ENGINE_AUTH', false), 'needs_login', 'ENGINE_AUTH'],
    ['AUTH_REQUIRED', Object.assign(new Error('x'), { code: 'AUTH_REQUIRED' }), 'needs_login', 'AUTH_REQUIRED'],
    ['captcha page', new EngineError('x', 'ENGINE_ERROR', false, undefined, 'captcha'), 'blocked', 'ENGINE_ERROR'],
    ['blocked page', new EngineError('x', 'ENGINE_ERROR', false, undefined, 'blocked'), 'blocked', 'ENGINE_ERROR'],
    ['risk control tag', tagged('CLI_FAILED', 'blocked'), 'blocked', 'CLI_FAILED'],
    ['rate limit tag', tagged('CLI_FAILED', 'rate_limited'), 'rate_limited', 'CLI_FAILED'],
    ['ENGINE_RATE_LIMIT', new EngineError('x', 'ENGINE_RATE_LIMIT'), 'rate_limited', 'ENGINE_RATE_LIMIT'],
    ['profile not connected', tagged('CLI_FAILED', 'profile_disconnected'), 'profile_disconnected', 'CLI_FAILED'],
    ['timeout', new EngineError('x', 'ENGINE_TIMEOUT'), 'error', 'ENGINE_TIMEOUT'],
    ['contract mismatch', new CliAdapterError('x', 'CLI_CONTRACT_MISMATCH'), 'error', 'CLI_CONTRACT_MISMATCH'],
    ['plain exception', new Error('boom'), 'error', undefined],
  ]
  for (const [name, error, outcome, code] of rows) assert.deepEqual(loginOutcomeOf(error), { outcome, ...code ? { code } : {} }, name)
  // A search the caller cancelled says nothing about the login.
  const controller = new AbortController()
  controller.abort()
  assert.equal(loginOutcomeOf(new EngineError('x', 'ENGINE_TIMEOUT'), controller.signal), undefined)
  assert.equal(loginOutcomeOf(Object.assign(new Error('aborted'), { name: 'AbortError' })), undefined)
})

test('reporting: only with a resolved profile and an existing method; a throwing method never propagates', () => {
  const seen: unknown[] = []
  const browser: any = { reportLoginOutcome: (input: unknown) => { seen.push(input) } }
  reportLogin(browser, { rootArgs: [], profile: WORK }, 'zhihu', { outcome: 'needs_login', code: 'CLI_NOT_LOGGED_IN' })
  reportLogin(browser, { rootArgs: [], profile: WORK }, 'zhihu', { outcome: 'ok' })
  reportLogin(browser, { rootArgs: [] }, 'zhihu', { outcome: 'ok' })
  reportLogin(browser, undefined, 'zhihu', { outcome: 'ok' })
  reportLogin(browser, { rootArgs: [], profile: WORK }, 'zhihu', undefined)
  reportLogin({} as any, { rootArgs: [], profile: WORK }, 'zhihu', { outcome: 'ok' })
  reportLogin(undefined, { rootArgs: [], profile: WORK }, 'zhihu', { outcome: 'ok' })
  assert.deepEqual(seen, [
    { profile: 'work', platform: 'zhihu', action: 'search', outcome: 'needs_login', code: 'CLI_NOT_LOGGED_IN' },
    { profile: 'work', platform: 'zhihu', action: 'search', outcome: 'ok' },
  ])
  assert.doesNotThrow(() => reportLogin({ reportLoginOutcome: () => { throw new Error('boom') } } as any, { rootArgs: [], profile: WORK }, 'zhihu', { outcome: 'ok' }))
})

test('hint: names the Chrome profile and the site', () => {
  assert.equal(profileLoginHint(WORK, 'zhihu'), '在 Chrome profile「工作」里登录 zhihu.com 后重试（opencli 用这个 profile 的登录态）')
  assert.match(profileLoginHint(WORK, 'unknownsite'), /登录 unknownsite 后重试/)
})

// ── through the router, both opencli routes ─────────────────────────────────

const yaml = (code: string, message: string): string => ['ok: false', 'error:', '  code: ' + code, '  message: ' + message, '  help: see opencli profile list', '  exitCode: 69'].join('\n')
const ROWS = JSON.stringify([{ rank: 1, title: 'Rust 异步运行时', type: 'article', author: 'author-a', votes: 12, url: 'https://zhuanlan.zhihu.com/p/100000001' }])
const REDDIT_ROWS = '- url: https://www.reddit.com/r/x/comments/1\n  title: browser reddit hit\n'
const REQUIRED = 'Multiple Browser Bridge profiles are connected'
const DISCONNECTED = 'Browser profile "work" is not connected'

interface Reported { profile: string; platform: string; action: string; outcome: string; code?: string }

function harness(options: { config?: Record<string, unknown>; rule?: unknown; profiles?: unknown; reportThrows?: boolean; hasMethods?: boolean; profilesMode?: 'throw' | 'hang' } = {}) {
  clearProbeCache()
  clearOpencliCache()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsp-loginprofile-'))
  const store = new Store(path.join(dir, 'store.db'))
  const opencli: string[][] = []
  const reports: Reported[] = []
  const asked: string[] = []
  let result: { code: number; stdout: string; stderr: string } = { code: 0, stdout: REDDIT_ROWS, stderr: '' }
  let onCall: (() => void) | undefined
  const browser: any = {
    ...BROWSER_020, render: async () => ({}), snapshot: async () => ({}), close: async () => {}, searchResults: async () => [],
    opencli: async (args: string[]) => { opencli.push(args); onCall?.(); return result },
    ...options.hasMethods === false ? {} : {
      loginProfileFor: (input: { platform: string }) => { asked.push(input.platform); return options.rule },
      loginProfiles: async () => { if (options.profilesMode === 'throw') throw new Error('list boom'); if (options.profilesMode === 'hang') return new Promise(() => {}); return options.profiles ?? { profiles: [] } },
      reportLoginOutcome: (input: Reported) => { if (options.reportThrows) throw new Error('report boom'); reports.push(input) },
    },
  }
  const config = resolveConfig({ engines: ['ddg'], dbPath: path.join(dir, 'store.db'), enableCliBackends: true, opencliEnabled: true, agentReachEnabled: true, ttlSeconds: 60, ...options.config } as never)
  const router = new SearchRouter({ get: () => undefined } as never, config, store, () => config, () => browser, undefined, createBuiltinRegistry())
  const search = (query: string, platform: string, signal?: AbortSignal) => router.search({ query, count: 3, fresh: true, multi: false, signal, platform: { id: platform } as never })
  return { search, opencli, reports, asked, setResult: (r: typeof result) => { result = r }, setOnCall: (fn: () => void) => { onCall = fn }, cleanup: () => { router.dispose(); store.close(); fs.rmSync(dir, { recursive: true, force: true }) } }
}

const lines = (dir: string, name: string): string[] => fs.readFileSync(path.join(dir, name), 'utf8').trim().split('\n')
const swallow = async (promise: Promise<unknown>): Promise<unknown> => { try { return await promise } catch (error) { return error } }

test('browser route: --profile comes from the setting, else from the browser rule, else is absent', async () => {
  const byRule = harness({ config: { platformBackends: { reddit: ['browser-opencli'] } }, rule: WORK })
  try {
    await byRule.search('rust', 'reddit')
    assert.deepEqual(byRule.opencli[0], ['--profile', 'v4dr9abr', 'reddit', 'search', 'rust', '-f', 'yaml'])
    assert.deepEqual(byRule.asked, ['reddit'])
  } finally { byRule.cleanup() }
  const bySetting = harness({ config: { platformBackends: { reddit: ['browser-opencli'] }, opencliProfile: 'chosen' }, rule: WORK })
  try {
    await bySetting.search('rust', 'reddit')
    assert.deepEqual(bySetting.opencli[0], ['--profile', 'chosen', 'reddit', 'search', 'rust', '-f', 'yaml'], 'the setting wins')
    assert.deepEqual(bySetting.reports, [], 'the setting owns no browser profile: nothing to report to')
  } finally { bySetting.cleanup() }
  const noValue = harness({ config: { platformBackends: { reddit: ['browser-opencli'] } }, rule: { id: 'default', label: '默认' } })
  try {
    await noValue.search('rust', 'reddit')
    assert.deepEqual(noValue.opencli[0], ['reddit', 'search', 'rust', '-f', 'yaml'], 'a profile without opencliProfile: opencli\'s default')
    assert.equal(noValue.reports[0]!.profile, 'default')
  } finally { noValue.cleanup() }
  for (const [name, rule, hasMethods] of [['no rule', undefined, true], ['an old browser', WORK, false]] as const) {
    const off = harness({ config: { platformBackends: { reddit: ['browser-opencli'] } }, rule, hasMethods })
    try {
      await off.search('rust', 'reddit')
      assert.deepEqual(off.opencli[0], ['reddit', 'search', 'rust', '-f', 'yaml'], name)
      assert.deepEqual(off.reports, [], name)
    } finally { off.cleanup() }
  }
})

test('browser route: the setting plus a profile that owns it is reported to', async () => {
  const h = harness({ config: { platformBackends: { reddit: ['browser-opencli'] }, opencliProfile: 'v4dr9abr' }, profiles: { profiles: [{ ...WORK, platforms: ['reddit'], default: true, connected: 'yes', status: [] }] } })
  try {
    await h.search('rust', 'reddit')
    assert.deepEqual(h.reports, [{ profile: 'work', platform: 'reddit', action: 'search', outcome: 'ok' }])
  } finally { h.cleanup() }
})

const BROWSER_CASES: Array<[string, { code: number; stdout: string; stderr: string }, string, string | undefined]> = [
  ['results', { code: 0, stdout: REDDIT_ROWS, stderr: '' }, 'ok', undefined],
  ['an empty answer', { code: 0, stdout: '[]', stderr: '' }, 'ok', undefined],
  ['NO_DATA', { code: 66, stdout: '', stderr: yaml('NO_DATA', 'nothing') }, 'ok', undefined],
  ['not logged in', { code: 77, stdout: '', stderr: yaml('AUTH_REQUIRED', 'Not logged in to reddit.com') }, 'needs_login', 'ENGINE_UNAVAILABLE'],
  ['empty it cannot explain', { code: 66, stdout: '', stderr: yaml('EMPTY_RESULT', 'No results, or you may need to log in') }, 'empty_unconfirmed', 'ENGINE_UNAVAILABLE'],
  ['risk control', { code: 1, stdout: '', stderr: yaml('SECURITY_BLOCK', 'blocked by reddit') }, 'blocked', 'ENGINE_UNAVAILABLE'],
  ['a login wall page', { code: 77, stdout: '', stderr: yaml('LOGIN_WALL', 'wall') }, 'blocked', 'ENGINE_UNAVAILABLE'],
  ['rate limit', { code: 1, stdout: '', stderr: yaml('RATE_LIMITED', 'slow down') }, 'rate_limited', 'ENGINE_UNAVAILABLE'],
  ['profile required', { code: 69, stdout: '', stderr: yaml('BROWSER_CONNECT', REQUIRED) }, 'profile_disconnected', 'ENGINE_UNAVAILABLE'],
  ['profile not connected', { code: 69, stdout: '', stderr: yaml('BROWSER_CONNECT', DISCONNECTED) }, 'profile_disconnected', 'ENGINE_UNAVAILABLE'],
  ['bridge down', { code: 69, stdout: '', stderr: yaml('BROWSER_CONNECT', 'Browser Bridge extension not connected') }, 'error', 'ENGINE_UNAVAILABLE'],
  ['a timeout', { code: 75, stdout: '', stderr: yaml('TIMEOUT', 'too slow') }, 'error', 'ENGINE_UNAVAILABLE'],
]

for (const [name, result, outcome, code] of BROWSER_CASES) {
  test('browser route reports "' + name + '" as ' + outcome + ', once', async () => {
    const h = harness({ config: { platformBackends: { reddit: ['browser-opencli'] } }, rule: WORK })
    try {
      h.setResult(result)
      await swallow(h.search('rust', 'reddit'))
      assert.deepEqual(h.reports, [{ profile: 'work', platform: 'reddit', action: 'search', outcome, ...code ? { code } : {} }])
    } finally { h.cleanup() }
  })
}

test('browser route: the not-logged-in and profile hints say where to act', async () => {
  const h = harness({ config: { platformBackends: { reddit: ['browser-opencli'] } }, rule: WORK })
  try {
    h.setResult({ code: 77, stdout: '', stderr: yaml('AUTH_REQUIRED', 'Not logged in') })
    await assert.rejects(h.search('rust', 'reddit'), (e: any) => { assert.match(e.message, /在 Chrome profile「工作」里登录 reddit\.com 后重试（opencli 用这个 profile 的登录态）/); return true })
    h.setResult({ code: 69, stdout: '', stderr: yaml('BROWSER_CONNECT', REQUIRED) })
    await assert.rejects(h.search('rust2', 'reddit'), (e: any) => { assert.match(e.message, /opencliProfile.*`loginProfiles`/s); assert.equal(e.message.split('opencliProfile').length - 1, 1); return true })
  } finally { h.cleanup() }
  // Without a resolved profile: no profile named, and no mention of loginProfiles when the browser has none.
  const plain = harness({ config: { platformBackends: { reddit: ['browser-opencli'] } } })
  try {
    plain.setResult({ code: 77, stdout: '', stderr: yaml('AUTH_REQUIRED', 'Not logged in') })
    await assert.rejects(plain.search('rust', 'reddit'), (e: any) => { assert.doesNotMatch(e.message, /Chrome profile「/); return true })
    plain.setResult({ code: 69, stdout: '', stderr: yaml('BROWSER_CONNECT', REQUIRED) })
    await assert.rejects(plain.search('rust2', 'reddit'), (e: any) => { assert.doesNotMatch(e.message, /loginProfiles/); return true })
  } finally { plain.cleanup() }
})

test('browser route: a cancelled search is not reported, and a throwing report does not break the search', async () => {
  const controller = new AbortController()
  const h = harness({ config: { platformBackends: { reddit: ['browser-opencli'] } }, rule: WORK })
  try {
    h.setResult({ code: 1, stdout: '', stderr: yaml('SECURITY_BLOCK', 'blocked') })
    h.setOnCall(() => controller.abort())
    await swallow(h.search('rust', 'reddit', controller.signal))
    assert.deepEqual(h.reports, [])
  } finally { h.cleanup() }
  const boom = harness({ config: { platformBackends: { reddit: ['browser-opencli'] } }, rule: WORK, reportThrows: true })
  try {
    assert.equal((await boom.search('rust', 'reddit')).sources[0]!.title, 'browser reddit hit')
    boom.setResult({ code: 77, stdout: '', stderr: yaml('AUTH_REQUIRED', 'Not logged in') })
    await assert.rejects(boom.search('rust2', 'reddit'), (e: any) => /not logged in/.test(e.message))
  } finally { boom.cleanup() }
})

const STANDALONE_CASES: Array<[string, { code?: number; stdout?: string; stderr?: string }, string, string | undefined]> = [
  ['results', { stdout: ROWS }, 'ok', undefined],
  ['NO_DATA', { code: 66, stderr: yaml('NO_DATA', 'nothing') }, 'ok', undefined],
  ['not logged in', { code: 77, stderr: yaml('AUTH_REQUIRED', 'Not logged in to zhihu.com') }, 'needs_login', 'CLI_NOT_LOGGED_IN'],
  ['empty it cannot explain', { code: 66, stderr: yaml('EMPTY_RESULT', 'No results, or you may need to log in') }, 'empty_unconfirmed', 'ENGINE_EMPTY'],
  ['risk control', { code: 1, stderr: yaml('SECURITY_BLOCK', 'blocked') }, 'blocked', 'CLI_FAILED'],
  ['a login wall page', { code: 77, stderr: yaml('LOGIN_WALL', 'wall') }, 'blocked', 'CLI_FAILED'],
  ['rate limit', { code: 1, stderr: yaml('RATE_LIMITED', 'slow down') }, 'rate_limited', 'CLI_FAILED'],
  ['profile required', { code: 69, stderr: yaml('BROWSER_CONNECT', REQUIRED) }, 'profile_disconnected', 'CLI_FAILED'],
  ['profile not connected', { code: 69, stderr: yaml('BROWSER_CONNECT', DISCONNECTED) }, 'profile_disconnected', 'CLI_FAILED'],
  ['bridge down', { code: 69, stderr: yaml('BROWSER_CONNECT', 'Browser Bridge extension not connected') }, 'error', 'CLI_FAILED'],
  ['a timeout', { code: 75, stderr: yaml('TIMEOUT', 'too slow') }, 'error', 'ENGINE_TIMEOUT'],
  ['an unknown failure', { code: 1, stderr: yaml('COMMAND_EXEC', 'it broke') }, 'error', 'CLI_FAILED'],
]

for (const [name, site, outcome, code] of STANDALONE_CASES) {
  test('standalone route reports "' + name + '" as ' + outcome + ', once', { skip: !posix }, async () => {
    await withCommands({ opencli: fakeOpencli({ zhihu: site }) }, async dir => {
      const h = harness({ config: { platformBackends: { zhihu: ['opencli'] } }, rule: WORK })
      try {
        await swallow(h.search('rust', 'zhihu'))
        assert.deepEqual(h.reports, [{ profile: 'work', platform: 'zhihu', action: 'search', outcome, ...code ? { code } : {} }])
        assert.match(lines(dir, 'argv.log')[0]!, /^--profile v4dr9abr zhihu search rust /, 'the browser rule reached the argv')
      } finally { h.cleanup() }
    })
  })
}

test('standalone route: the setting beats the browser rule; no rule means no --profile and no report', { skip: !posix }, async () => {
  await withCommands({ opencli: fakeOpencli({ zhihu: { stdout: ROWS } }) }, async dir => {
    const h = harness({ config: { platformBackends: { zhihu: ['opencli'] }, opencliProfile: 'chosen' }, rule: WORK })
    try {
      await h.search('rust', 'zhihu')
      assert.match(lines(dir, 'argv.log')[0]!, /^--profile chosen zhihu search rust /)
      assert.deepEqual(h.reports, [])
    } finally { h.cleanup() }
  })
  await withCommands({ opencli: fakeOpencli({ zhihu: { stdout: ROWS } }) }, async dir => {
    const h = harness({ config: { platformBackends: { zhihu: ['opencli'] } } })
    try {
      await h.search('rust', 'zhihu')
      assert.doesNotMatch(lines(dir, 'argv.log')[0]!, /--profile/)
      assert.deepEqual(h.reports, [])
    } finally { h.cleanup() }
  })
})

test('standalone route: hints name the profile; without one the old hint stays; the profile hint mentions loginProfiles', { skip: !posix }, async () => {
  await withCommands({ opencli: fakeOpencli({ zhihu: { code: 77, stderr: yaml('AUTH_REQUIRED', 'Not logged in to zhihu.com') } }) }, async () => {
    const h = harness({ config: { platformBackends: { zhihu: ['opencli'] } }, rule: WORK })
    try {
      await assert.rejects(h.search('rust', 'zhihu'), (e: any) => { assert.match(e.message, /在 Chrome profile「工作」里登录 zhihu\.com 后重试（opencli 用这个 profile 的登录态）/); return true })
    } finally { h.cleanup() }
    const plain = harness({ config: { platformBackends: { zhihu: ['opencli'] } } })
    try {
      await assert.rejects(plain.search('rust', 'zhihu'), (e: any) => { assert.doesNotMatch(e.message, /Chrome profile「/); assert.match(e.message, /not logged in/); return true })
    } finally { plain.cleanup() }
  })
  await withCommands({ opencli: fakeOpencli({ zhihu: { code: 69, stderr: yaml('BROWSER_CONNECT', REQUIRED) } }) }, async () => {
    const h = harness({ config: { platformBackends: { zhihu: ['opencli'] } }, rule: WORK })
    try {
      await assert.rejects(h.search('rust', 'zhihu'), (e: any) => { assert.match(e.message, /连着多个 Chrome profile.*`loginProfiles`/s); assert.equal(e.message.split('opencliProfile').length - 1, 1, e.message); return true })
    } finally { h.cleanup() }
    const plain = harness({ config: { platformBackends: { zhihu: ['opencli'] } } })
    try {
      await assert.rejects(plain.search('rust', 'zhihu'), (e: any) => { assert.doesNotMatch(e.message, /loginProfiles/); return true })
    } finally { plain.cleanup() }
  })
})

test('standalone route: a throwing report does not break the search', { skip: !posix }, async () => {
  await withCommands({ opencli: fakeOpencli({ zhihu: { stdout: ROWS } }) }, async () => {
    const boom = harness({ config: { platformBackends: { zhihu: ['opencli'] } }, rule: WORK, reportThrows: true })
    try {
      assert.equal((await boom.search('rust', 'zhihu')).sources[0]!.url, 'https://zhuanlan.zhihu.com/p/100000001')
    } finally { boom.cleanup() }
  })
})

// ── a profile the browser says is not connected ─────────────────────────────

const viewOf = (connected: string): unknown => ({ profiles: [{ ...WORK, platforms: ['zhihu', 'reddit'], default: true, connected, status: [] }] })

test('a disconnected profile fails at once on the browser route, without running opencli or reporting; unknown, a throwing and a hanging list still run', async () => {
  const h = harness({ config: { platformBackends: { reddit: ['browser-opencli'] } }, rule: WORK, profiles: viewOf('no') })
  try {
    await assert.rejects(h.search('rust', 'reddit'), (e: any) => {
      assert.match(e.message, /登录 profile「工作」对应的 Chrome profile（v4dr9abr）没有连接（这不是登录问题）/)
      assert.match(e.message, /在 Chrome 里打开这个 profile 并确认已启用 OpenCLI 扩展；或在 dsh-browser 的 `loginProfiles` 里把 reddit 改到已连接的 profile/)
      assert.doesNotMatch(e.message, /opencli: opencli|opencli reddit search failed: opencli:/)
      return true
    })
    assert.deepEqual(h.opencli, [])
    assert.deepEqual(h.reports, [])
  } finally { h.cleanup() }
  for (const [name, options] of [['unknown', { profiles: viewOf('unknown') }], ['yes', { profiles: viewOf('yes') }], ['no list', { profiles: undefined }], ['throwing list', { profilesMode: 'throw' as const }], ['hanging list', { profilesMode: 'hang' as const }]] as const) {
    const run = harness({ config: { platformBackends: { reddit: ['browser-opencli'] } }, rule: WORK, ...options })
    try {
      assert.equal((await run.search('rust', 'reddit')).sources[0]!.title, 'browser reddit hit', name)
      assert.equal(run.opencli.length, 1, name)
      assert.equal(run.reports[0]?.outcome, 'ok', name)
    } finally { run.cleanup() }
  }
})

test('a disconnected profile fails at once on the standalone route too (the setting that matches a browser profile counts)', { skip: !posix }, async () => {
  for (const config of [{}, { opencliProfile: 'v4dr9abr' }]) {
    await withCommands({ opencli: fakeOpencli({ zhihu: { stdout: ROWS } }) }, async dir => {
      const h = harness({ config: { platformBackends: { zhihu: ['opencli'] }, ...config }, rule: WORK, profiles: viewOf('no') })
      try {
        await assert.rejects(h.search('rust', 'zhihu'), (e: any) => {
          if ('opencliProfile' in config) {
            assert.match(e.message, /选定的 Chrome profile "v4dr9abr" 没有连接.*`opencliProfile`.*`loginProfiles`/s, 'the setting keeps today\'s wording')
          } else {
            assert.match(e.message, /登录 profile「工作」对应的 Chrome profile（v4dr9abr）没有连接.*dsh-browser 的 `loginProfiles` 里把 zhihu 改到/s)
            assert.doesNotMatch(e.message, /`opencliProfile`/)
          }
          assert.doesNotMatch(e.message, /opencli: opencli/)
          return true
        })
        assert.equal(fs.existsSync(path.join(dir, 'argv.log')), false, 'opencli was not asked to search')
        assert.deepEqual(h.reports, [])
      } finally { h.cleanup() }
    })
  }
  await withCommands({ opencli: fakeOpencli({ zhihu: { stdout: ROWS } }) }, async dir => {
    const h = harness({ config: { platformBackends: { zhihu: ['opencli'] } }, rule: WORK, profiles: viewOf('unknown') })
    try {
      await h.search('rust', 'zhihu')
      assert.equal(lines(dir, 'argv.log').length, 1)
    } finally { h.cleanup() }
  })
  await withCommands({ opencli: fakeOpencli({ zhihu: { stdout: ROWS } }) }, async dir => {
    const h = harness({ config: { platformBackends: { zhihu: ['opencli'] } }, rule: WORK, profilesMode: 'throw' })
    try {
      await h.search('rust', 'zhihu')
      assert.equal(lines(dir, 'argv.log').length, 1)
    } finally { h.cleanup() }
  })
})

test('a profile from the browser rule that opencli itself reports as not connected is worded the same way, once, on both routes', { skip: !posix }, async () => {
  const gone = yaml('BROWSER_CONNECT', DISCONNECTED)
  await withCommands({ opencli: fakeOpencli({ zhihu: { code: 69, stderr: gone } }) }, async () => {
    const h = harness({ config: { platformBackends: { zhihu: ['opencli'] } }, rule: WORK, profiles: viewOf('yes') })
    try {
      await assert.rejects(h.search('rust', 'zhihu'), (e: any) => { assert.match(e.message, /登录 profile「工作」对应的 Chrome profile（v4dr9abr）没有连接/); assert.doesNotMatch(e.message, /opencli: opencli/); assert.equal(e.message.split('loginProfiles').length - 1, 1, e.message); return true })
      assert.equal(h.reports[0]!.outcome, 'profile_disconnected')
    } finally { h.cleanup() }
  })
  const b = harness({ config: { platformBackends: { reddit: ['browser-opencli'] } }, rule: WORK, profiles: viewOf('yes') })
  try {
    b.setResult({ code: 69, stdout: '', stderr: gone })
    await assert.rejects(b.search('rust', 'reddit'), (e: any) => { assert.match(e.message, /登录 profile「工作」对应的 Chrome profile（v4dr9abr）没有连接/); assert.equal(e.message.split('loginProfiles').length - 1, 1, e.message); return true })
  } finally { b.cleanup() }
})

test('the chain note does not repeat the leg label', async () => {
  const failing = (id: string, message: string) => ({ id, label: id, available: () => true, search: async () => { throw new CliAdapterError(message, 'CLI_FAILED', undefined, false) } }) as never
  const skipped = { id: 'browser-search', label: 'x', available: () => false, unavailableReason: () => 'no browser', search: async () => ({ sources: [] }) } as never
  await assert.rejects(chainEngine('tieba', 'Tieba', [failing('opencli', 'opencli: 登录 profile 没有连接'), skipped]).search('q', 3, undefined), (e: any) => {
    assert.match(e.message, /^opencli: 登录 profile 没有连接/)
    assert.doesNotMatch(e.message, /opencli: opencli:/)
    return true
  })
})
