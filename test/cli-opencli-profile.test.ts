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
import { clearOpencliCache, opencliSearchSpec, parseOpencliList } from '../src/cli/opencli.ts'
import { classifyOpencliConnect, opencliProfileArgs, opencliProfileProblem } from '../src/cli/opencli-profile.ts'
import { runCliSearch, type CliRunOptions } from '../src/cli/runner.ts'
import { validateCliAdapterSpec } from '../src/cli/spec.ts'
import { describeFailure } from '../src/engine-error.ts'
import { createPlatformCacheKey } from '../src/cache-key.ts'
import { FIELD_SPECS } from '../src/client/form-specs.ts'
import { BROWSER_020 } from './browser-stub.ts'
import { baseSpec, fakeOpencli, posix, withCommands } from './cli-helpers.ts'
import type { CliResult } from '../src/util.ts'

const sites = parseOpencliList(fs.readFileSync(new URL('./fixtures/cli/opencli-list.json', import.meta.url), 'utf8'))
const spec = (site: string) => opencliSearchSpec(site, sites.get(site)!, { silent: true })!

/** OpenCLI 1.8.8 prints a failure as YAML on stderr; 2.x as one JSON line on stdout. */
const yaml = (code: string, message: string, help = 'see opencli profile list'): string => ['ok: false', 'error:', '  code: ' + code, '  message: ' + message, '  help: ' + help, '  exitCode: 69'].join('\n')
const json = (code: string, message: string): string => JSON.stringify({ ok: false, error: { code, message, help: 'help text', exitCode: 69 } })

const REQUIRED = 'Multiple Browser Bridge profiles are connected'
const DISCONNECTED = 'Browser profile "work" is not connected'

const shapes: Array<[string, (message: string) => CliResult]> = [
  ['1.8.8 YAML on stderr', message => ({ code: 69, stdout: '', stderr: yaml('BROWSER_CONNECT', message), timedOut: false })],
  ['2.x JSON line on stdout', message => ({ code: 69, stdout: json('BROWSER_CONNECT', message) + '\n', stderr: '', timedOut: false })],
]

async function failure(result: CliResult, options: CliRunOptions = {}): Promise<any> {
  try { await runCliSearch(spec('zhihu'), { query: 'q', count: 3 }, { platform: 'zhihu', skipCredentialGate: true, run: async () => result, ...options }) } catch (error) { return error }
  throw new Error('expected a failure')
}
const refined: CliRunOptions = { refineUnavailable: message => classifyOpencliConnect(message) }

for (const [shape, make] of shapes) {
  test('BROWSER_CONNECT is split by its message (' + shape + '): profile required, profile disconnected, anything else unchanged', async () => {
    const required = await failure(make(REQUIRED), refined)
    assert.deepEqual([required.code, required.retryable], ['CLI_FAILED', false])
    assert.match(required.message, /连着多个 Chrome profile，但没有选定用哪个/)
    assert.match(required.hint, /`opencliProfile`.*opencli profile list.*opencli profile use/)
    assert.doesNotMatch(required.message + required.hint, /not logged in|未登录|could not reach its browser/)
    // The wording of the 2.x daemon.
    const daemon = await failure(make('Multiple profiles found, choose one with --profile <name>'), refined)
    assert.match(daemon.message, /没有选定用哪个/)

    const gone = await failure(make(DISCONNECTED), refined)
    assert.deepEqual([gone.code, gone.retryable], ['CLI_FAILED', false])
    assert.match(gone.message, /"work" 没有连接/)
    assert.match(gone.hint, /OpenCLI 扩展.*opencliProfile/)
    assert.doesNotMatch(gone.message + gone.hint, /not logged in|未登录|could not reach its browser/)

    for (const message of ['Browser Bridge extension not connected', 'Failed to start opencli daemon']) {
      const other = await failure(make(message), refined)
      assert.equal(other.message, 'opencli could not reach its browser: ' + message)
      assert.match(other.hint, /OpenCLI Browser Bridge in your own Chrome/)
      assert.equal(other.retryable, false)
    }
    // Without the refinement (any other caller of the generic runner) the old wording stays, even for the profile messages.
    assert.match((await failure(make(REQUIRED))).message, /could not reach its browser: Multiple Browser Bridge profiles are connected/)
  })

  test('the profile hint reaches the model once (' + shape + ')', async () => {
    for (const message of [REQUIRED, DISCONNECTED]) {
      const text = describeFailure(await failure(make(message), refined))
      assert.equal(text.split('opencliProfile').length - 1, 1, text)
    }
  })
}

test('opencliProfile: trimmed, 1-64 characters, no whitespace, not starting with "-"', () => {
  for (const ok of [undefined, '', '  ', 'work', ' work ', 'a'.repeat(64), '4f9c1a2b-7e', 'Default']) assert.equal(opencliProfileProblem(ok), undefined, String(ok))
  for (const bad of ['a b', 'a\tb', '-x', '--profile', 'a'.repeat(65), 12]) assert.notEqual(opencliProfileProblem(bad), undefined, String(bad))
  assert.deepEqual(opencliProfileArgs(' work '), ['--profile', 'work'])
  assert.deepEqual(opencliProfileArgs(''), [])
  assert.deepEqual(opencliProfileArgs(undefined), [])
  assert.deepEqual(opencliProfileArgs('-x'), [], 'an invalid value never reaches the argv')
  // The settings card agrees.
  const field = FIELD_SPECS.find(f => f.field === 'opencliProfile')!
  assert.deepEqual(field.parse(' work '), { kind: 'set', value: 'work' })
  assert.deepEqual(field.parse(''), { kind: 'clear' })
  for (const bad of ['a b', '-x', 'a'.repeat(65)]) assert.equal(field.parse(bad), undefined, bad)
  assert.equal(resolveConfig({ opencliProfile: 'work' } as never).opencliProfile, 'work')
  assert.equal(resolveConfig({} as never).opencliProfile, undefined)
})

test('the profile is not part of any spec: a spec cannot carry root arguments, and the generated opencli argv starts with the site', () => {
  assert.equal(spec('zhihu').search.argv[0], 'zhihu')
  assert.ok(!spec('zhihu').search.argv.includes('--profile'))
  assert.deepEqual(validateCliAdapterSpec(spec('zhihu'), 'builtin').errors, [])
  const custom = { ...baseSpec(), rootArgs: ['--profile', 'x'] }
  assert.ok(validateCliAdapterSpec(custom, 'user').errors.some(e => /rootArgs is not a spec field/.test(e)))
})

function harness(extra: Record<string, unknown> = {}) {
  clearProbeCache()
  clearOpencliCache()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsp-oprofile-'))
  const store = new Store(path.join(dir, 'store.db'))
  const calls = { opencli: [] as string[][] }
  let browserResult: { code: number; stdout: string; stderr: string } = { code: 0, stdout: '- url: https://www.reddit.com/r/x/comments/1\n  title: browser reddit hit\n', stderr: '' }
  const browser: any = {
    ...BROWSER_020, render: async () => ({}), snapshot: async () => ({}), close: async () => {}, searchResults: async () => [],
    opencli: async (args: string[]) => { calls.opencli.push(args); return browserResult },
  }
  const config = resolveConfig({ engines: ['ddg'], dbPath: path.join(dir, 'store.db'), enableCliBackends: true, opencliEnabled: true, agentReachEnabled: true, ttlSeconds: 60, ...extra } as never)
  const router = new SearchRouter({ get: () => undefined } as never, config, store, () => config, () => browser, undefined, createBuiltinRegistry())
  const search = (query: string, platform: string) => router.search({ query, count: 3, fresh: true, multi: false, signal: undefined, platform: { id: platform } as never })
  return { search, calls, setBrowser: (r: typeof browserResult) => { browserResult = r }, cleanup: () => { router.dispose(); store.close(); fs.rmSync(dir, { recursive: true, force: true }) } }
}

const ZHIHU_ROWS = JSON.stringify([{ rank: 1, title: 'Rust 异步运行时', type: 'article', author: 'author-a', votes: 12, url: 'https://zhuanlan.zhihu.com/p/100000001' }])
const lines = (dir: string, name: string): string[] => fs.readFileSync(path.join(dir, name), 'utf8').trim().split('\n')

test('standalone route: --profile goes first on the search, never on --version, list or --help', { skip: !posix }, async () => {
  await withCommands({ opencli: fakeOpencli({ zhihu: { stdout: ZHIHU_ROWS } }) }, async dir => {
    const h = harness({ platformBackends: { zhihu: ['opencli'] }, opencliProfile: ' work ' })
    try {
      assert.equal((await h.search('rust', 'zhihu')).sources[0]!.url, 'https://zhuanlan.zhihu.com/p/100000001')
      assert.deepEqual(lines(dir, 'argv.log'), ['--profile work zhihu search rust --limit 3 -f json --window background --site-session ephemeral --keep-tab false'])
      const all = lines(dir, 'calls.log')
      assert.ok(all.some(l => l === '--version') && all.some(l => l.startsWith('list ')) && all.some(l => l.startsWith('zhihu search --help')), all.join('\n'))
      for (const l of all.filter(l => !l.includes(' search rust '))) assert.doesNotMatch(l, /--profile/, l)
    } finally { h.cleanup() }
  })
  await withCommands({ opencli: fakeOpencli({ zhihu: { stdout: ZHIHU_ROWS } }) }, async dir => {
    const h = harness({ platformBackends: { zhihu: ['opencli'] } })
    try {
      await h.search('rust', 'zhihu')
      assert.doesNotMatch(lines(dir, 'argv.log')[0]!, /--profile/, 'unset: opencli applies its own default')
    } finally { h.cleanup() }
  })
})

test('standalone route: an invalid opencliProfile stops the search before opencli is asked', { skip: !posix }, async () => {
  await withCommands({ opencli: fakeOpencli({ zhihu: { stdout: ZHIHU_ROWS } }) }, async dir => {
    const h = harness({ platformBackends: { zhihu: ['opencli'] }, opencliProfile: '-x' })
    try {
      await assert.rejects(h.search('rust', 'zhihu'), (e: any) => /opencliProfile must not start with "-"/.test(e.message))
      assert.equal(fs.existsSync(path.join(dir, 'argv.log')), false)
    } finally { h.cleanup() }
  })
})

test('standalone route end to end: the profile failures are not a login problem and the hint is in the failure text once', { skip: !posix }, async () => {
  for (const [shape, generation, stderr, stdout] of [['yaml', 1, yaml('BROWSER_CONNECT', REQUIRED), ''], ['json', 2, '', json('BROWSER_CONNECT', REQUIRED)]] as const) {
    await withCommands({ opencli: fakeOpencli({ zhihu: { code: 69, stderr, stdout } }, { version: generation === 1 ? '1.8.8' : '2.0.3', generation }) }, async () => {
      const h = harness({ platformBackends: { zhihu: ['opencli'] } })
      try {
        await assert.rejects(h.search('rust', 'zhihu'), (e: any) => {
          assert.match(e.message, /连着多个 Chrome profile/, shape)
          assert.doesNotMatch(e.message, /not logged in|未登录/, shape)
          assert.equal(e.message.split('opencliProfile').length - 1, 1, e.message)
          return true
        })
      } finally { h.cleanup() }
    })
  }
})

test('dsh-browser route: --profile is prepended to the adapter call; the profile failures are told apart', async () => {
  const on = harness({ platformBackends: { reddit: ['browser-opencli'] }, opencliProfile: 'work' })
  try {
    await on.search('rust', 'reddit')
    assert.deepEqual(on.calls.opencli[0], ['--profile', 'work', 'reddit', 'search', 'rust', '-f', 'yaml'])
    for (const [message, expected] of [[REQUIRED, /连着多个 Chrome profile/], [DISCONNECTED, /"work" 没有连接/]] as const) {
      on.setBrowser({ code: 69, stdout: '', stderr: yaml('BROWSER_CONNECT', message) })
      await assert.rejects(on.search('rust2', 'reddit'), (e: any) => { assert.match(e.message, expected); assert.doesNotMatch(e.message, /browser session connected\?/); assert.equal(e.message.split('opencliProfile').length - 1, 1, e.message); return true })
    }
    on.setBrowser({ code: 69, stdout: '', stderr: yaml('BROWSER_CONNECT', 'Browser Bridge extension not connected') })
    await assert.rejects(on.search('rust3', 'reddit'), (e: any) => /browser session connected\?.*Browser Bridge extension not connected/s.test(e.message))
  } finally { on.cleanup() }
  const off = harness({ platformBackends: { reddit: ['browser-opencli'] } })
  try {
    await off.search('rust', 'reddit')
    assert.deepEqual(off.calls.opencli[0], ['reddit', 'search', 'rust', '-f', 'yaml'])
  } finally { off.cleanup() }
  const bad = harness({ platformBackends: { reddit: ['browser-opencli'] }, opencliProfile: 'a b' })
  try {
    await assert.rejects(bad.search('rust', 'reddit'), (e: any) => /whitespace/.test(e.message))
    assert.equal(bad.calls.opencli.length, 0)
  } finally { bad.cleanup() }
})

test('cache key: the configured opencli profile separates platform results; unset keeps the old key', () => {
  const base = { platform: 'zhihu', query: 'rust', count: 3 }
  assert.notEqual(createPlatformCacheKey({ ...base, opencliProfile: 'a' }), createPlatformCacheKey({ ...base, opencliProfile: 'b' }))
  assert.notEqual(createPlatformCacheKey({ ...base, opencliProfile: 'a' }), createPlatformCacheKey(base))
  assert.equal(createPlatformCacheKey(base), createPlatformCacheKey({ ...base }))
})
