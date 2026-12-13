import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { resolveConfig } from '../src/config.ts'
import { createBuiltinRegistry } from '../src/providers/index.ts'
import { SearchRouter } from '../src/router.ts'
import { Store } from '../src/store.ts'
import { CliAdapterError } from '../src/cli/runner.ts'
import { EngineError, type LoginSuggestion } from '../src/engine-error.ts'
import { chainEngine } from '../src/providers/platforms.ts'
import { PlatformFailedError } from '../src/providers/unavailable.ts'
import { mapError } from '../src/actions/errors.ts'
import { findAction } from '../src/actions/registry.ts'
import { checkOutput } from '../src/actions/schema.ts'
import { runWithLogin, suggestionLines, suggestionsFor, withSuggestionsFirst } from '../src/login-profile.ts'
import { BROWSER_020 } from './browser-stub.ts'
import { failover, HOME, ROUTES, swallow, title, withEnv, WORK } from './login-harness.ts'
import { keepEventLoopAlive } from './keep-alive.ts'

keepEventLoopAlive()

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-tools') return { url: 'data:text/javascript,export const defineTool = value => value', shortCircuit: true }
    return nextResolve(specifier, context)
  },
})
const { EvidenceService } = await import('../src/pipeline/service.ts')

const probing = (profile: { id: string; label: string; opencliProfile: string }): typeof WORK & { probe: true } => ({ ...profile, probe: true })
const PW = probing(WORK)
const PH = probing(HOME)
const NAME = { reddit: 'Reddit', zhihu: '知乎' } as const
const helpOf = (platform: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ platform, canOpenLogin: true, muted: false, loginUrl: 'https://login.test/' + platform, registerUrl: 'https://register.test/' + platform, ...extra })
const helpTable = (platform: string, extra: Record<string, Record<string, unknown>> = {}): Record<string, unknown> => ({ work: helpOf(platform, extra.work), home: helpOf(platform, extra.home) })

// ── the pre-search probe, both routes ────────────────────────────────────────

for (const route of ROUTES) {
  test(route + ': a probe that says not_logged_in skips the candidate: no opencli call, no site turn, no report; the next one answers', async () => {
    await withEnv(route, { plan: failover([PW, PH]), siteTurn: 'ok', probe: { work: 'not_logged_in', home: 'cookie_present' }, results: { pw: 'ok', ph: 'ok' } }, async env => {
      const out = await env.search()
      assert.deepEqual(env.probes.map(p => p.profile), ['work', 'home'])
      assert.ok(env.probes.every(p => p.hasSignal))
      assert.deepEqual(env.profiles(), ['ph'], 'the probed-out profile is never searched')
      assert.deepEqual(env.turns, ['turn:home@0', 'release:home@1'], 'the probe comes before the site turn, and the skipped candidate takes none')
      assert.deepEqual(env.reports.map(r => [r.profile, r.outcome]), [['home', 'ok']], 'a probe is never reported: the browser already recorded it')
      assert.equal(out.sources[0].title, title('ph'))
      assert.match(out.fallbackNote, /「工作」快速检查显示未登录，改用「个人」/)
    })
  })

  test(route + ': a probe that says not_connected skips the candidate like a profile that is not connected', async () => {
    await withEnv(route, { plan: failover([PW, PH]), probe: { work: 'not_connected', home: 'unknown' }, results: { pw: 'ok', ph: 'ok' } }, async env => {
      const out = await env.search()
      assert.deepEqual(env.profiles(), ['ph'])
      assert.match(out.fallbackNote, /「工作」没有连接，改用「个人」/)
      assert.deepEqual(env.reports.map(r => r.profile), ['home'])
    })
  })

  for (const result of ['cookie_present', 'unknown', 'unsupported', 'error', 'something_new'] as const) {
    test(route + ': a probe that says ' + result + ' lets the search run as usual', async () => {
      await withEnv(route, { plan: failover([PW, PH]), probe: { work: result }, results: { pw: 'ok' } }, async env => {
        const out = await env.search()
        assert.deepEqual(env.profiles(), ['pw'])
        assert.equal(out.sources[0].title, title('pw'))
        assert.deepEqual(env.reports.map(r => [r.profile, r.outcome]), [['work', 'ok']])
        assert.ok(!out.fallbackNote, 'nothing to say about a probe that did not stop anything')
      })
    })
  }

  test(route + ': a probe that throws or rejects does not stop the search', async () => {
    for (const probe of [async () => { throw new Error('probe boom') }, () => { throw new Error('sync boom') }, async () => undefined, async () => ({ result: 5 })]) {
      await withEnv(route, { plan: failover([PW]), probe: probe as never, results: { pw: 'ok' } }, async env => {
        const out = await env.search()
        assert.deepEqual(env.profiles(), ['pw'])
        assert.equal(out.sources[0].title, title('pw'))
      })
    }
  })

  test(route + ': only candidates that ask for a probe are probed; a skipped candidate and a browser without loginProbe are left alone', async () => {
    await withEnv(route, { plan: failover([WORK, PH]), probe: { work: 'not_logged_in', home: 'cookie_present' }, results: { pw: 'needs_login', ph: 'ok' } }, async env => {
      await env.search()
      assert.deepEqual(env.probes.map(p => p.profile), ['home'], 'WORK has no probe flag')
      assert.deepEqual(env.profiles(), ['pw', 'ph'], 'its not_logged_in probe answer was never asked for')
    })
    const skipped = failover([{ ...PW, skip: { reason: 'needs_login', since: new Date().toISOString() } }, PH])
    await withEnv(route, { plan: skipped, probe: { home: 'cookie_present' }, results: { ph: 'ok' } }, async env => {
      await env.search()
      assert.deepEqual(env.probes.map(p => p.profile), ['home'])
    })
    await withEnv(route, { plan: failover([PW]), results: { pw: 'ok' } }, async env => {
      const out = await env.search()
      assert.deepEqual(env.profiles(), ['pw'], 'no loginProbe on the browser: the flag changes nothing')
      assert.equal(out.sources[0].title, title('pw'))
    })
  })

  test(route + ': when every probe says not logged in nothing is searched and the message says why', async () => {
    await withEnv(route, { plan: failover([PW, PH]), probe: { work: 'not_logged_in', home: 'not_logged_in' } }, async env => {
      const error = await swallow(env.search()) as Error
      assert.match(error.message, /登录 profile 都不可用：「工作」快速检查显示未登录；「个人」快速检查显示未登录/)
      assert.deepEqual(env.profiles(), [])
      assert.deepEqual(env.reports, [])
    })
  })

  test(route + ': a fixed plan whose only candidate probes as logged out fails at once, without a search', async () => {
    await withEnv(route, { plan: { mode: 'fixed', candidates: [PW, PH], scope: { source: 'none', profiles: [] }, warm: false }, probe: { work: 'not_logged_in', home: 'cookie_present' } }, async env => {
      const error = await swallow(env.search()) as Error
      assert.match(error.message, /「工作」快速检查显示未登录/)
      assert.deepEqual(env.profiles(), [])
      assert.deepEqual(env.probes.map(p => p.profile), ['work'])
    })
  })

  test(route + ': a search cancelled while its probe runs is cancelled, not failed over', async () => {
    const ctl = new AbortController()
    await withEnv(route, { plan: failover([PW, PH]), probe: () => new Promise(() => { ctl.abort() }), results: { pw: 'ok', ph: 'ok' } }, async env => {
      const error = await swallow(env.search({ signal: ctl.signal })) as Error
      assert.equal(error.name, 'AbortError')
      assert.deepEqual(env.profiles(), [])
      assert.deepEqual(env.reports, [])
    })
  })
}

test('runWithLogin: a probe that does not answer within its budget is given up and the search runs; the probe is told to stop', async () => {
  let seen: AbortSignal | undefined
  const browser: any = {
    loginPlan: () => failover([PW]),
    loginProbe: (input: { signal: AbortSignal }) => { seen = input.signal; return new Promise(() => {}) },
  }
  const started = Date.now()
  const out = await runWithLogin({
    browser, platform: 'zhihu', probeBudgetMs: 30, run: async () => 'searched',
    disconnected: () => new Error('d'), busy: () => new Error('b'), exhausted: () => new Error('e'),
  })
  assert.equal(out.value, 'searched')
  assert.ok(Date.now() - started < 5_000)
  assert.equal(seen?.aborted, true)
})

// ── suggestions: wording ─────────────────────────────────────────────────────

const LOGGED_OUT: LoginSuggestion = { platform: 'zhihu', profile: 'work', profileLabel: '工作', reason: 'needs_login', loginUrl: 'https://www.zhihu.com/signin', registerUrl: 'https://www.zhihu.com/signup', canOpenLogin: true }

test('suggestion wording: URLs, register page and the settings button', () => {
  assert.deepEqual(suggestionLines([LOGGED_OUT]), ['建议登录：知乎 — Chrome profile「工作」未登录。登录页 https://www.zhihu.com/signin ；没有账号可以先注册 https://www.zhihu.com/signup ，注册后再登录。 也可以在 dsh-browser 设置卡片的「OpenCLI 登录 profile」里点「打开登录页」。'])
})

test('suggestion wording: without canOpenLogin there is no button sentence; without a register page there is no register sentence', () => {
  const noButton = suggestionLines([{ ...LOGGED_OUT, canOpenLogin: false }])[0]!
  assert.ok(!noButton.includes('打开登录页'))
  assert.match(noButton, /注册 https:\/\/www\.zhihu\.com\/signup ，注册后再登录。$/)
  const noRegister = suggestionLines([{ platform: 'zhihu', profile: 'work', profileLabel: '工作', reason: 'needs_login', loginUrl: 'https://www.zhihu.com/signin', canOpenLogin: false }])[0]!
  assert.equal(noRegister, '建议登录：知乎 — Chrome profile「工作」未登录。登录页 https://www.zhihu.com/signin 。')
})

test('suggestion wording: without URLs it says where to log in; a register page alone is still offered', () => {
  const bare = { platform: 'zhihu', profile: 'work', profileLabel: '工作', reason: 'needs_login' as const, canOpenLogin: false }
  assert.equal(suggestionLines([bare])[0], '建议登录：知乎 — Chrome profile「工作」未登录。在 Chrome profile「工作」里登录 zhihu.com。')
  assert.match(suggestionLines([{ ...bare, registerUrl: 'https://www.zhihu.com/signup' }])[0]!, /里登录 zhihu\.com 。没有账号可以先注册 https:\/\/www\.zhihu\.com\/signup ，注册后再登录。$/)
  assert.match(suggestionLines([{ ...bare, platform: 'unknownsite' }])[0]!, /^建议登录：unknownsite — .*里登录 unknownsite。/)
})

test('suggestion wording: a profile that is not connected is asked to open Chrome and enable the extension (no login page, no button)', () => {
  const [line] = suggestionLines([{ ...LOGGED_OUT, reason: 'not_connected' }])
  assert.equal(line, '建议登录：知乎 — 建议打开 Chrome profile「工作」并启用 OpenCLI 扩展（知乎在这个 profile 里）。')
})

test('suggestion wording: one line per platform, several profiles of a platform share it, platforms keep their order', () => {
  const lines = suggestionLines([LOGGED_OUT, { ...LOGGED_OUT, platform: 'reddit', loginUrl: undefined, registerUrl: undefined, canOpenLogin: false }, { ...LOGGED_OUT, profile: 'home', profileLabel: '个人', reason: 'not_connected' }])
  assert.equal(lines.length, 2)
  assert.match(lines[0]!, /^建议登录：知乎 — Chrome profile「工作」未登录。.*建议打开 Chrome profile「个人」并启用 OpenCLI 扩展/)
  assert.match(lines[1]!, /^建议登录：Reddit — /)
})

test('suggestionsFor: a muted platform, a missing, throwing, async or malformed loginHelp make no suggestion; URLs must be http(s)', () => {
  const problem = [{ profile: { id: 'work', label: '工作' }, reason: 'needs_login' as const }]
  assert.deepEqual(suggestionsFor(undefined, 'zhihu', problem), [])
  assert.deepEqual(suggestionsFor({} as never, 'zhihu', problem), [])
  assert.deepEqual(suggestionsFor({ loginHelp: () => helpOf('zhihu', { muted: true }) } as never, 'zhihu', problem), [])
  assert.deepEqual(suggestionsFor({ loginHelp: () => { throw new Error('boom') } } as never, 'zhihu', problem), [])
  assert.deepEqual(suggestionsFor({ loginHelp: () => Promise.resolve(helpOf('zhihu')) } as never, 'zhihu', problem), [])
  assert.deepEqual(suggestionsFor({ loginHelp: () => null } as never, 'zhihu', problem), [])
  const [one] = suggestionsFor({ loginHelp: () => helpOf('zhihu', { loginUrl: 'javascript:alert(1)', registerUrl: 5, canOpenLogin: 'yes' }) } as never, 'zhihu', [...problem, ...problem])
  assert.deepEqual(one, { platform: 'zhihu', profile: 'work', profileLabel: '工作', reason: 'needs_login', canOpenLogin: false })
})

test('withSuggestionsFirst puts the block in front and leaves a text without suggestions alone', () => {
  assert.equal(withSuggestionsFirst('body', undefined), 'body')
  assert.equal(withSuggestionsFirst('body', []), 'body')
  assert.ok(withSuggestionsFirst('body', [LOGGED_OUT]).startsWith('建议登录：知乎 — '))
  assert.ok(withSuggestionsFirst('body', [LOGGED_OUT]).endsWith('\n\nbody'))
})

// ── suggestions: what a search meets, both routes ────────────────────────────

for (const route of ROUTES) {
  const platform = route === 'browser' ? 'reddit' : 'zhihu'
  const name = NAME[platform]

  test(route + ': after a failover the result carries a suggestion for the profile that was left, only for this platform', async () => {
    await withEnv(route, { plan: failover([WORK, HOME]), results: { pw: 'needs_login', ph: 'ok' }, help: helpTable(platform) }, async env => {
      const out = await env.search()
      assert.equal(out.sources[0].title, title('ph'))
      assert.deepEqual(out.loginSuggestions, [{ platform, profile: 'work', profileLabel: '工作', reason: 'needs_login', loginUrl: 'https://login.test/' + platform, registerUrl: 'https://register.test/' + platform, canOpenLogin: true }])
      assert.deepEqual(env.helps, [{ profile: 'work', platform }], 'loginHelp is asked for the profile that had the problem, on this platform only')
      assert.ok(suggestionLines(out.loginSuggestions)[0]!.startsWith('建议登录：' + name + ' — Chrome profile「工作」未登录。'))
    })
  })

  test(route + ': a probe that says not logged in produces the same suggestion; a profile that is not connected is asked to connect', async () => {
    await withEnv(route, { plan: failover([PW, HOME]), probe: { work: 'not_logged_in' }, results: { ph: 'disconnected' }, help: helpTable(platform) }, async env => {
      const error = await swallow(env.search()) as Error & { loginSuggestions?: LoginSuggestion[] }
      assert.deepEqual(error.loginSuggestions?.map(s => [s.profile, s.reason]), [['work', 'needs_login'], ['home', 'not_connected']])
      assert.match(error.message, /^建议登录：/, 'the suggestions come first in the failure')
      assert.ok(error instanceof PlatformFailedError)
      assert.equal(error.message.split('建议登录：').length, 2, 'one line for the platform, once')
      assert.equal(error.message.split('platform ' + platform + ' unavailable').length, 2)
    })
  })

  test(route + ': a failure puts the suggestion before the message of the failure, which is kept; the error is typed and carries the structure', async () => {
    await withEnv(route, { plan: failover([WORK, HOME]), results: { pw: 'needs_login', ph: 'needs_login' }, help: helpTable(platform) }, async env => {
      const error = await swallow(env.search()) as PlatformFailedError
      assert.ok(error instanceof PlatformFailedError)
      const [first, ...rest] = error.message.split('\n')
      assert.match(first!, new RegExp('^建议登录：' + name + ' — Chrome profile「工作」未登录。.*Chrome profile「个人」未登录。'))
      assert.match(rest.join('\n'), /^platform \S+ unavailable \(tried: .*登录 profile 都不可用：「工作」未登录；「个人」未登录/)
      assert.equal(error.loginSuggestions.length, 2)
      assert.equal(mapError(error).code, 'ACTION_FAILED')
      assert.match(mapError(error).hint!, /建议登录/)
    })
  })

  test(route + ': no loginHelp on the browser: the M2 texts only, no structure', async () => {
    await withEnv(route, { plan: failover([WORK, HOME]), results: { pw: 'needs_login', ph: 'ok' } }, async env => {
      const out = await env.search()
      assert.ok(!('loginSuggestions' in out))
      assert.match(out.fallbackNote, /「工作」未登录，改用「个人」/)
    })
    await withEnv(route, { plan: failover([WORK, HOME]), results: { pw: 'needs_login', ph: 'needs_login' } }, async env => {
      const error = await swallow(env.search()) as PlatformFailedError
      assert.ok(!error.message.includes('建议登录'))
      assert.equal(error.loginSuggestions.length, 0)
    })
  })

  test(route + ': a muted platform gets no suggestion (per profile answer); a loginHelp that throws changes nothing else', async () => {
    await withEnv(route, { plan: failover([WORK, HOME]), results: { pw: 'needs_login', ph: 'ok' }, help: helpTable(platform, { work: { muted: true } }) }, async env => {
      const out = await env.search()
      assert.ok(!('loginSuggestions' in out))
      assert.equal(out.sources[0].title, title('ph'))
    })
    await withEnv(route, { plan: failover([WORK, HOME]), results: { pw: 'needs_login', ph: 'ok' }, help: () => { throw new Error('help boom') } }, async env => {
      const out = await env.search()
      assert.ok(!('loginSuggestions' in out))
      assert.equal(out.sources[0].title, title('ph'))
    })
  })

  test(route + ': a search that met no login problem has no suggestion and asks nothing', async () => {
    await withEnv(route, { plan: failover([WORK]), results: { pw: 'ok' }, help: helpTable(platform) }, async env => {
      const out = await env.search()
      assert.ok(!('loginSuggestions' in out))
      assert.deepEqual(env.helps, [])
    })
  })

  test(route + ': without a plan (the browser rule only) a profile that is not logged in or not connected still gets its suggestion', async () => {
    await withEnv(route, { hasPlan: false, rule: { id: 'work', label: '工作', opencliProfile: 'pw' }, results: { pw: 'needs_login' }, help: helpTable(platform) }, async env => {
      const error = await swallow(env.search()) as PlatformFailedError
      assert.ok(error instanceof PlatformFailedError)
      assert.match(error.message, /^建议登录：.* — Chrome profile「工作」未登录。/)
      assert.deepEqual(error.loginSuggestions.map(s => s.reason), ['needs_login'])
    })
  })

  test(route + ': a captcha after a failover still carries the suggestion of the profile left behind', async () => {
    await withEnv(route, { plan: failover([WORK, HOME]), results: { pw: 'needs_login', ph: 'blocked' }, help: helpTable(platform) }, async env => {
      const error = await swallow(env.search()) as PlatformFailedError
      assert.ok(error instanceof PlatformFailedError)
      assert.deepEqual(error.loginSuggestions.map(s => s.profile), ['work'])
      assert.ok(error.message.startsWith('建议登录：'))
    })
  })
}

// ── placement through the chain, the router, the evidence service and the action ─

const HINT = '在 Chrome profile「工作」里登录 zhihu.com 后重试'

test('chainEngine: the suggestions of failed legs survive in the error and in a later leg\'s answer, once', async () => {
  const suggestion: LoginSuggestion = { ...LOGGED_OUT }
  const failing = (id: string): never => ({ id, label: id, available: () => true, search: async () => { throw Object.assign(new CliAdapterError('opencli: ' + id + ' not logged in', 'CLI_NOT_LOGGED_IN', HINT), { loginSuggestions: [suggestion] }) } }) as never
  const good: never = { id: 'ok', label: 'ok', available: () => true, search: async () => ({ sources: [{ url: 'https://x.test/1' }] }) } as never
  const odd: never = { id: 'odd', label: 'odd', available: () => true, search: async () => { throw new EngineError('page blocked', 'ENGINE_ERROR', false) } } as never
  const a = await chainEngine('zhihu', 'Zhihu', [failing('opencli'), failing('browser-opencli'), good]).search('q', 3, undefined as never)
  assert.deepEqual(a.loginSuggestions, [suggestion])
  const error = await chainEngine('zhihu', 'Zhihu', [failing('opencli'), odd]).search('q', 3, undefined as never).then(() => undefined, (e: unknown) => e) as EngineError
  assert.deepEqual(error.loginSuggestions, [suggestion])
  assert.equal(error.message.split(HINT).length, 2, 'the leg hint is merged once, suggestions or not')
})

function evidenceHarness(zhihu: () => Promise<unknown>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsp-login-suggestions-'))
  const browser: any = { ...BROWSER_020, render: async () => ({}), snapshot: async () => ({}), close: async () => {}, opencli: async () => ({ code: 0, stdout: '', stderr: '' }), searchResults: async () => [] }
  const config = resolveConfig({ engines: ['ddg'], dbPath: path.join(dir, 'store.db'), enableCliBackends: true, opencliEnabled: true, agentReachEnabled: false, ttlSeconds: 60, timeoutMs: 5_000 } as never)
  const store = new Store(config.dbPath)
  const router = new SearchRouter({ get: () => undefined } as never, config, store, () => config, () => browser, undefined, createBuiltinRegistry())
  const entries = (router as any).backends.entries as Map<string, any>
  for (const id of [...entries.keys()]) entries.set(id, { id, probe: async () => ({ available: false, reason: 'stubbed out' }), run: async () => { throw new Error('a real backend ran: ' + id) } })
  entries.set('zhihu', { id: 'zhihu', probe: async () => ({ available: true }), run: zhihu })
  entries.set('ddg', { id: 'ddg', probe: async () => ({ available: true }), run: async () => ({ sources: [{ url: 'https://web.test/rust', title: 'Rust async runtimes tokio smol', snippet: 'tokio and smol runtime comparison' }] }) })
  const fetchSvc = { fetchPage: async (url: string) => ({ url, title: 'Page', text: 'Tokio is the most widely used runtime: multi-threaded work stealing, mature ecosystem, and the default choice for network services.\n\nsmol is small.', source: 'http', shellPage: false }) }
  const service = new EvidenceService({ router, fetch: fetchSvc as never, store, dynamic: () => config })
  return { router, service, cleanup: () => { store.close(); fs.rmSync(dir, { recursive: true, force: true }) } }
}

const TASK = { query: 'rust async runtime tokio smol', task: 'compare Rust async runtimes tokio and smol from real experience', profile: 'experience' as const, count: 5 }
const failWith = (...suggestions: LoginSuggestion[]) => async (): Promise<never> => { throw Object.assign(new CliAdapterError('opencli is not logged in', 'CLI_NOT_LOGGED_IN', HINT), { loginSuggestions: suggestions }) }

test('router: a platform failure leads with the suggestions and a result of engines of platforms carries them', async () => {
  const h = evidenceHarness(failWith(LOGGED_OUT))
  try {
    const error = await h.router.search({ query: 'q', count: 3, fresh: true, multi: false, signal: undefined, platform: { id: 'zhihu' } as never }).then(() => undefined, (e: unknown) => e) as PlatformFailedError
    assert.ok(error instanceof PlatformFailedError)
    assert.ok(error.message.startsWith('建议登录：知乎 — Chrome profile「工作」未登录。'))
    assert.match(error.message, /\nplatform zhihu unavailable \(tried: zhihu\): .*opencli is not logged in/)
    assert.equal(error.message.split(HINT).length, 2)
    // Classic mode over a platform and a web engine: the platform failed, the web engine answered.
    const out = await h.router.search({ query: 'q', count: 3, fresh: true, multi: false, signal: undefined, engines: ['zhihu', 'ddg'] })
    assert.equal(out.engine, 'ddg')
    assert.deepEqual(out.loginSuggestions, [LOGGED_OUT])
    const multi = await h.router.search({ query: 'q', count: 3, fresh: true, multi: true, signal: undefined, engines: ['zhihu', 'ddg'] })
    assert.deepEqual(multi.loginSuggestions, [LOGGED_OUT])
    const later = await h.router.search({ query: 'q', count: 3, fresh: false, multi: false, signal: undefined, engines: ['zhihu', 'ddg'] })
    assert.ok(!('loginSuggestions' in later), 'a later in-memory hit does not repeat it')
  } finally { h.cleanup() }
})

test('evidence: a failed platform leads the failure with its suggestions; the failure is typed and keeps the structure', async () => {
  const h = evidenceHarness(failWith(LOGGED_OUT))
  try {
    const error = await h.service.search({ ...TASK, platform: { id: 'zhihu' } }).then(() => undefined, (e: unknown) => e) as PlatformFailedError
    assert.ok(error instanceof PlatformFailedError)
    assert.ok(error.message.startsWith('建议登录：知乎'))
    assert.match(error.message, /\nall providers failed: zhihu: /)
    assert.equal(error.message.split(HINT).length, 2)
    assert.deepEqual(error.loginSuggestions, [LOGGED_OUT])
  } finally { h.cleanup() }
})

test('evidence: with allowFallback the pack carries the suggestions in its structure and its text starts with them; the note keeps the plain failure', async () => {
  const h = evidenceHarness(failWith(LOGGED_OUT))
  try {
    const out = await h.service.search({ ...TASK, platform: { id: 'zhihu' }, allowFallback: true })
    assert.deepEqual(out.loginSuggestions, [LOGGED_OUT])
    assert.ok(!out.notes.join('\n').includes('建议登录'), 'the suggestions are not repeated in the notes')
    const action = findAction('search.run')!
    assert.deepEqual(checkOutput(action.output, out), [])
    const text = action.render!(out as never) as string
    assert.ok(text.startsWith('建议登录：知乎 — Chrome profile「工作」未登录。'))
    assert.match(text, /\n\nEvidence pack /)
  } finally { h.cleanup() }
})

test('evidence: a platform that answered after a failover puts the suggestion first; one that met nothing has none', async () => {
  const withProblem = evidenceHarness(async () => ({ sources: [{ url: 'https://zhihu.test/1', title: 'Rust async runtimes tokio smol', snippet: 'tokio and smol runtime comparison' }], loginSuggestions: [LOGGED_OUT] }))
  try {
    const out = await withProblem.service.search({ ...TASK, platform: { id: 'zhihu' } })
    assert.deepEqual(out.loginSuggestions, [LOGGED_OUT])
    assert.ok((findAction('search.run')!.render!(out as never) as string).startsWith('建议登录：'))
  } finally { withProblem.cleanup() }
  const clean = evidenceHarness(async () => ({ sources: [{ url: 'https://zhihu.test/1', title: 'Rust async runtimes tokio smol', snippet: 'tokio and smol runtime comparison' }] }))
  try {
    const out = await clean.service.search({ ...TASK, platform: { id: 'zhihu' } })
    assert.ok(!('loginSuggestions' in out))
  } finally { clean.cleanup() }
})

test('search.run: the output schema declares loginSuggestions (strict) and the text of a list or platform result starts with them', () => {
  const action = findAction('search.run')!
  const platform = { platform: 'zhihu', sources: [{ url: 'https://x.test/1', title: 'X' }], engine: 'zhihu', fromCache: false, loginSuggestions: [LOGGED_OUT, { platform: 'reddit', reason: 'not_connected', canOpenLogin: false }] }
  assert.deepEqual(checkOutput(action.output, platform), [])
  assert.notDeepEqual(checkOutput(action.output, { ...platform, loginSuggestions: [{ platform: 'zhihu', reason: 'needs_login', canOpenLogin: true, bogus: 1 }] }), [])
  assert.notDeepEqual(checkOutput(action.output, { ...platform, loginSuggestions: [{ reason: 'needs_login', canOpenLogin: true }] }), [])
  const text = action.render!(platform as never) as string
  assert.ok(text.startsWith('建议登录：知乎'))
  assert.match(text, /\n建议登录：Reddit — .*\n\nPlatform: zhihu /)
  const list = { sources: [{ url: 'https://x.test/1', title: 'X' }], engine: 'ddg', enginesTried: ['zhihu', 'ddg'], fromCache: false, loginSuggestions: [LOGGED_OUT] }
  assert.deepEqual(checkOutput(action.output, list), [])
  assert.ok((action.render!(list as never) as string).startsWith('建议登录：知乎'))
  assert.ok(!(action.render!({ ...list, loginSuggestions: undefined } as never) as string).includes('建议登录'))
})

test('the search skill and the platform login guide tell the model to relay the suggestions', () => {
  const root = path.join(import.meta.dirname, '..')
  const read = (...parts: string[]): string => fs.readFileSync(path.join(root, ...parts), 'utf8')
  const guide = read('docs', 'guide', 'platform-login.md')
  assert.match(guide, /建议登录/)
  assert.match(guide, /快速检查/)
  const skill = read('assets', 'skills', 'dsh-web-search-pro', 'references', 'sources.md')
  assert.match(skill, /Relay them to the user as they are/)
  assert.match(skill, /do not retry the same platform in this turn/)
})

// A probe never reaches the browser's report, even through the shared loop.
test('runWithLogin: a probe is not reported and a probed-out candidate with no other candidate exhausts without running', async () => {
  const reports: unknown[] = []
  let ran = 0
  const browser: any = {
    loginPlan: () => failover([PW]),
    loginProbe: async () => ({ result: 'not_logged_in' }),
    reportLoginOutcome: (input: unknown) => { reports.push(input) },
    loginHelp: () => helpOf('zhihu'),
  }
  const error = await swallow(runWithLogin({
    browser, platform: 'zhihu', run: async () => { ran++; return 'x' },
    disconnected: () => new Error('d'), busy: () => new Error('b'), exhausted: message => new EngineError(message, 'ENGINE_UNAVAILABLE', false),
  })) as EngineError
  assert.equal(ran, 0)
  assert.deepEqual(reports, [])
  assert.match(error.message, /「工作」快速检查显示未登录/)
  assert.equal(error.loginSuggestions?.length, 1)
})
