import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../src/store.ts'
import { OwnPlatforms } from '../src/own/platforms.ts'
import { RateGate, BackoffError, type GateClock } from '../src/own/rate.ts'
import { awaitingDirection, missingDirection, requireDirection, PlatformNeedsDirectionError, domainCoveredBy, entryOf, hostOnDomains, platformForUrl, uncoveredDomains, urlProblem, SECTION_MAX_CHARS, GUIDE_MAX_CHARS } from '../src/own/model.ts'
import { rowsOfJson, landedOnLogin } from '../src/own/run.ts'
import { webPolicyDecision } from '../src/actions/approval.ts'
import { ActionArgError } from '../src/actions/types.ts'
import { SAVE_LOGIN_SCRIPT } from '../src/login-script.ts'
import { bootPlugin, type PluginHarness } from './plugin-harness.ts'
import { BROWSER_020 } from './browser-stub.ts'

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'wsp-own-'))
const POINTS = { find: 'Design docs about deployment and release', paths: 'Spaces ENG and OPS', login: 'SSO; one login lasts a day', traffic: 'No more than 30 requests a minute' }
const GUIDE = { id: 'wiki', name: 'Company wiki', summary: 'Internal design docs', domains: ['wiki.corp', 'sso.corp'], authProfile: 'corp', loginUrl: 'https://sso.corp/login' }

// ── model ───────────────────────────────────────────────────────────────────

test('domains: a login file covers a domain exactly, as a parent domain or with a *. prefix; entry URLs and templates must stay on the platform domains', () => {
  assert.equal(domainCoveredBy('wiki.corp', ['wiki.corp']), true)
  assert.equal(domainCoveredBy('wiki.corp', ['corp']), true)
  assert.equal(domainCoveredBy('wiki.corp', ['*.corp']), true)
  assert.equal(domainCoveredBy('corp', ['*.corp']), true)
  assert.equal(domainCoveredBy('wiki.corp', ['notwiki.corp']), false)
  assert.equal(domainCoveredBy('corp', ['wiki.corp']), false)
  assert.deepEqual(uncoveredDomains(['wiki.corp', 'jira.corp', 'x.example'], ['wiki.corp', '*.example']), ['jira.corp'])
  assert.equal(hostOnDomains('a.wiki.corp', ['wiki.corp']), true)
  assert.equal(hostOnDomains('xwiki.corp', ['wiki.corp']), false)
  assert.equal(urlProblem('https://wiki.corp/search?q={query}', ['wiki.corp'], 'url', true), undefined)
  assert.match(urlProblem('https://evil.example/s?q={query}', ['wiki.corp'], 'url', true)!, /outside the platform domains/)
  assert.match(urlProblem('ftp://wiki.corp/x', ['wiki.corp'], 'url')!, /http\(s\)/)
  assert.match(urlProblem('https://u:p@wiki.corp/x', ['wiki.corp'], 'url')!, /credentials/)
  assert.equal(platformForUrl([{ domains: ['wiki.corp'], id: 'a' }, { domains: ['10.0.0.5'], id: 'b' }], 'http://10.0.0.5:8080/x')?.id, 'b')
  assert.throws(() => entryOf({ kind: 'html', url: 'https://other.example/?q={query}', item: 'a', title: 'a', link: 'a' }, ['wiki.corp']), ActionArgError)
  assert.throws(() => entryOf({ kind: 'json', url: 'https://wiki.corp/api', items: 'a..b', title: 'title', link: 'url' }, ['wiki.corp']), /dot path/)
})

test('rowsOfJson: dot paths, $ for the root, relative links resolved, non-http and link-less rows dropped, count respected, a non-array path is an error', () => {
  const data = { data: { items: [{ t: 'One', u: '/p/1', s: 'snip', n: 7 }, { t: 'No link' }, { t: 'Mail', u: 'mailto:a@b.c' }, { t: 'Two', u: 'https://wiki.corp/p/2' }, { t: 'Three', u: '/p/3' }] } }
  const entry = { kind: 'json' as const, url: 'https://wiki.corp/api', items: 'data.items', title: 't', link: 'u', text: 's' }
  assert.deepEqual(rowsOfJson(data, entry, 'https://wiki.corp/api?q=x', 2), [{ url: 'https://wiki.corp/p/1', title: 'One', snippet: 'snip' }, { url: 'https://wiki.corp/p/2', title: 'Two' }])
  assert.deepEqual(rowsOfJson([{ u: 'https://wiki.corp/r' }], { ...entry, items: '$', title: 'zz' }, 'https://wiki.corp/', 5), [{ url: 'https://wiki.corp/r', title: 'https://wiki.corp/r' }])
  assert.throws(() => rowsOfJson(data, { ...entry, items: 'data.nothing' }, 'https://wiki.corp/', 5), /不是数组/)
  assert.equal(landedOnLogin('https://sso.corp/login', 'https://sso.corp/login?next=1'), true)
  assert.equal(landedOnLogin('https://wiki.corp/home', 'https://sso.corp/login'), false)
})

// ── storage, versions, revert ───────────────────────────────────────────────

test('every write is a new version; the newest is current; a revert is a new version that copies an old one; remove drops history and state', () => {
  const dir = tmp()
  const store = new Store(path.join(dir, 'store.db'))
  try {
    const platforms = new OwnPlatforms(store)
    assert.equal(platforms.create(GUIDE).version, 1)
    assert.equal(platforms.direction('wiki', POINTS).version, 2)
    assert.equal(platforms.note('wiki', 'paths', 'spaces ENG and OPS', 'append').version, 3)
    assert.equal(platforms.get('wiki')!.platform.guide.paths, 'spaces ENG and OPS')
    assert.equal(platforms.rate('wiki', { concurrency: 2, minGapMs: 500 }).version, 4)
    assert.equal(platforms.rate('wiki', { perMinute: 30 }).version, 5)
    assert.deepEqual(platforms.get('wiki')!.platform.rate, { concurrency: 2, minGapMs: 500, perMinute: 30 }, 'only the fields passed change')
    assert.deepEqual(platforms.history('wiki').map(h => h.version), [5, 4, 3, 2, 1])
    const reverted = platforms.revert('wiki', 2)
    assert.equal(reverted.version, 6, 'a revert is a new version')
    assert.equal(platforms.get('wiki')!.platform.guide.paths, undefined, 'version 2 had no paths section')
    assert.deepEqual(platforms.get('wiki')!.platform.rate, {}, 'version 2 had no rate')
    assert.equal(platforms.get('wiki')!.note, 'reverted to version 2')
    assert.deepEqual(platforms.list().map(r => [r.platform.id, r.version]), [['wiki', 6]])
    assert.throws(() => platforms.revert('wiki', 99), /no version 99/)
    platforms.setState('wiki', { login: { state: 'needs_login', at: 'now' } })
    assert.equal(platforms.state('wiki').login?.state, 'needs_login')
    assert.equal(platforms.remove('wiki'), true)
    assert.equal(platforms.get('wiki'), undefined)
    assert.deepEqual(platforms.history('wiki'), [])
    assert.deepEqual(platforms.state('wiki'), {})
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})

test('ids, section and guide limits, entry names, and entries outside the domains are refused; changing domains re-checks the entries', () => {
  const dir = tmp()
  const store = new Store(path.join(dir, 'store.db'))
  try {
    const platforms = new OwnPlatforms(store)
    for (const id of ['Wiki', '', '-x', 'a b', 'x'.repeat(33)]) assert.throws(() => platforms.create({ ...GUIDE, id }), /id must match/, id)
    platforms.create(GUIDE)
    assert.throws(() => platforms.create(GUIDE), /already exists/)
    assert.throws(() => platforms.note('wiki', 'bogus', 'x', 'replace'), /section must be one of/)
    assert.throws(() => platforms.note('wiki', 'paths', 'x'.repeat(SECTION_MAX_CHARS + 1), 'replace'), /limit is 8000/)
    for (const section of ['paths', 'search', 'login', 'notes'] as const) platforms.note('wiki', section, 'x'.repeat(SECTION_MAX_CHARS), 'replace')
    assert.equal(GUIDE_MAX_CHARS, 4 * SECTION_MAX_CHARS)
    assert.throws(() => platforms.note('wiki', 'open', 'x', 'replace'), /whole guide/)
    assert.throws(() => platforms.entry('wiki', 'Bad Name', { kind: 'html', url: 'https://wiki.corp/?q={query}', item: 'a', title: 'a', link: 'a' }), /entry name/)
    assert.throws(() => platforms.entry('wiki', 'x', { kind: 'html', url: 'https://elsewhere.example/?q={query}', item: 'a', title: 'a', link: 'a' }), /outside the platform domains/)
    platforms.entry('wiki', 'pages', { kind: 'html', url: 'https://wiki.corp/search?q={query}', item: 'li', title: 'h3', link: 'a' })
    assert.throws(() => platforms.update('wiki', { domains: ['sso.corp'] }), /outside the platform domains/, 'the entry would fall outside')
    assert.throws(() => platforms.login('wiki', { checkUrl: 'https://elsewhere.example/me', loggedInMarker: 'x' }), /outside the platform domains/)
    assert.equal(platforms.removeEntry('wiki', 'pages').version > 0, true)
    assert.throws(() => platforms.removeEntry('wiki', 'pages'), /no entry pages/)
    assert.throws(() => platforms.rate('wiki', { concurrency: 0 }), /whole number from 1 to 16/)
    assert.throws(() => platforms.rate('wiki', {}), /at least one/)
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})

// ── the rate gate (a fake clock, no real waiting) ───────────────────────────

function fakeClock(): { clock: GateClock; sleeps: number[]; now: () => number; advance: (ms: number) => void } {
  let t = 1_000_000
  const sleeps: number[] = []
  return { clock: { now: () => t, sleep: async ms => { sleeps.push(ms); t += ms } }, sleeps, now: () => t, advance: ms => { t += ms } }
}
const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

test('rate: undecided = one request at a time, no gap; a second request waits for the first to finish, in order', { timeout: 20_000 }, async () => {
  const gate = new RateGate(fakeClock().clock)
  const first = await gate.acquire('p', {})
  const order: string[] = []
  const second = gate.acquire('p', {}).then(t => { order.push('second'); return t })
  const third = gate.acquire('p', {}).then(t => { order.push('third'); return t })
  await tick()
  assert.deepEqual(order, [], 'both wait while the first runs')
  first.release()
  const t2 = await second
  await tick()
  assert.deepEqual(order, ['second'], 'one at a time')
  t2.release()
  ;(await third).release()
  assert.deepEqual(order, ['second', 'third'])
  assert.equal((await gate.acquire('other', {})).waitedMs, 0, 'another platform is not queued behind it')
})

test('rate: concurrency lets that many through; minGapMs spaces the starts; perMinute caps the starts in any 60 seconds', { timeout: 20_000 }, async () => {
  const c = fakeClock()
  const gate = new RateGate(c.clock)
  const a = await gate.acquire('p', { concurrency: 2 })
  const b = await gate.acquire('p', { concurrency: 2 })
  let third = false
  const pending = gate.acquire('p', { concurrency: 2 }).then(t => { third = true; return t })
  await tick()
  assert.equal(third, false)
  a.release()
  ;(await pending).release()
  b.release()

  const gap = fakeClock()
  const spaced = new RateGate(gap.clock)
  ;(await spaced.acquire('p', { minGapMs: 500 })).release()
  ;(await spaced.acquire('p', { minGapMs: 500 })).release()
  ;(await spaced.acquire('p', { minGapMs: 500 })).release()
  assert.deepEqual(gap.sleeps, [500, 500], 'each start waits out the gap after the previous one')

  const minute = fakeClock()
  const capped = new RateGate(minute.clock)
  for (let i = 0; i < 3; i++) (await capped.acquire('p', { perMinute: 3 })).release()
  assert.deepEqual(minute.sleeps, [])
  ;(await capped.acquire('p', { perMinute: 3 })).release()
  assert.deepEqual(minute.sleeps, [60_000], 'the fourth start in the same minute waits until the first one is 60 s old')
})

test('rate: minGapMs is measured from the previous request\'s completion as well as its start, so the gap at the site is never below the setting', { timeout: 20_000 }, async () => {
  const c = fakeClock()
  const gate = new RateGate(c.clock)
  const first = await gate.acquire('p', { minGapMs: 1500 })
  c.advance(1000)
  first.release()
  ;(await gate.acquire('p', { minGapMs: 1500 })).release()
  assert.deepEqual(c.sleeps, [1500], 'the next start waits a full gap after the first finished (start-to-start alone would wait 500)')
  c.advance(5000)
  ;(await gate.acquire('p', { minGapMs: 1500 })).release()
  assert.deepEqual(c.sleeps, [1500], 'a gap that has already passed adds no wait')
})

test('rate: a rate-limit answer backs off 30 s, doubling to 5 min; requests during the back-off fail at once; a success after it starts over; an abort leaves the queue', { timeout: 20_000 }, async () => {
  const c = fakeClock()
  const gate = new RateGate(c.clock)
  assert.equal(gate.limited('p').backoffMs, 30_000)
  assert.equal(gate.limited('p').backoffMs, 30_000, 'a second refusal during the same back-off does not double it')
  await assert.rejects(gate.acquire('p', {}), (error: unknown) => error instanceof BackoffError && error.remainingMs === 30_000 && /platforms\.rate/.test(error.message))
  c.advance(30_000)
  assert.equal(gate.limited('p').backoffMs, 60_000)
  c.advance(60_000)
  assert.equal(gate.limited('p').backoffMs, 120_000)
  c.advance(120_000)
  assert.equal(gate.limited('p').backoffMs, 240_000)
  c.advance(240_000)
  assert.equal(gate.limited('p').backoffMs, 300_000)
  c.advance(300_000)
  assert.equal(gate.limited('p').backoffMs, 300_000, 'capped at 5 minutes')
  c.advance(300_000)
  ;(await gate.acquire('p', {})).release()
  gate.served('p')
  assert.equal(gate.limited('p').backoffMs, 30_000, 'a request that went through resets the steps')

  const held = await gate.acquire('q', {})
  const controller = new AbortController()
  const waiting = gate.acquire('q', {}, controller.signal)
  controller.abort()
  await assert.rejects(waiting)
  held.release()
  ;(await gate.acquire('q', {})).release()
})

// ── the actions, through the plugin ─────────────────────────────────────────

interface Calls { searchPage: any[]; render: any[]; reports: any[]; help: any[] }

function fakeBrowser(h: PluginHarness, behaviour: {
  allowed?: Record<string, string[]>
  searchPage?: (url: string, spec: any, opts: any) => any
  render?: (url: string, rules: any, opts: any) => any
  help?: (input: any) => any
  noAuthView?: boolean
  mode?: string
} = {}): Calls {
  const calls: Calls = { searchPage: [], render: [], reports: [], help: [] }
  const allowed = behaviour.allowed ?? { corp: ['wiki.corp', 'sso.corp'] }
  h.services.browser = {
    ...BROWSER_020,
    status: async () => ({ automationMode: behaviour.mode ?? 'unrestricted' }),
    ...behaviour.noAuthView ? {} : { authProfileView: (id: string) => (allowed[id] ? { id, allowedDomains: allowed[id], hasStorageState: true } : undefined) },
    searchPage: async (url: string, spec: any, opts: any) => { calls.searchPage.push({ url, spec, opts }); return behaviour.searchPage ? behaviour.searchPage(url, spec, opts) : { state: 'ok', items: [{ url: 'https://wiki.corp/p/1', title: 'Onboarding guide', snippet: 'how to start' }], tookMs: 1 } },
    searchResults: async () => [],
    render: async (url: string, rules: any, opts: any) => { calls.render.push({ url, rules, opts }); return behaviour.render ? behaviour.render(url, rules, opts) : { title: 'Page', text: 'A page of the wiki with plenty of ordinary words about onboarding, spaces and the people who write there. '.repeat(10), html: '' } },
    snapshot: async () => ({}),
    opencli: async () => ({ code: 0, stdout: '', stderr: '' }),
    close: async () => {},
    loginHelp: (input: any) => { calls.help.push(input); return behaviour.help ? behaviour.help(input) : { platform: input.platform, auth: true, loginUrl: input.loginUrl, canOpenLogin: false, muted: false, saveLoginCommand: 'node scripts/save-login.mjs --url ' + input.loginUrl + ' --domains ' + (input.domains ?? []).join(',') + ' auth/corp.json' } },
    reportLoginOutcome: (input: any) => { calls.reports.push(input) },
  }
  return calls
}

/** A rejection whose message begins with the login suggestion line (it leads what the model reads). */
const suggestsLogin = (error: unknown): boolean => error instanceof Error && error.message.startsWith('建议登录：Company wiki')

const HTML_ENTRY = { id: 'wiki', name: 'pages', kind: 'html', url: 'https://wiki.corp/search?q={query}', item: '.hit', title: '.hit h3', link: '.hit a' }

async function withPlatform<T>(fn: (h: PluginHarness, calls: Calls) => Promise<T>, behaviour: Parameters<typeof fakeBrowser>[1] = {}, entry: Record<string, unknown> | false = HTML_ENTRY): Promise<T> {
  const h = bootPlugin()
  try {
    const calls = fakeBrowser(h, behaviour)
    await h.run('platforms.create', GUIDE)
    await h.run('platforms.direction', { id: 'wiki', ...POINTS })
    if (entry) await h.run('platforms.entry', entry)
    return await fn(h, calls)
  } finally { h.cleanup() }
}

test('platforms.create: every domain must be covered by the login file (dsh-browser says which); a missing profile, a missing authProfileView and an id that is a source or a customPlatforms key are refused', async () => {
  const h = bootPlugin({ customPlatforms: { mine: { name: 'Mine', url: 'https://x.example/?q={query}', item: 'a', title: 'a', link: 'a' } } })
  try {
    fakeBrowser(h, { allowed: { corp: ['wiki.corp'], wide: ['corp', '*.example'] } })
    await assert.rejects(h.run('platforms.create', GUIDE), /not allowed on sso\.corp \(it covers: wiki\.corp\)/)
    await assert.rejects(h.run('platforms.create', { ...GUIDE, authProfile: 'nope' }), /no AuthProfile "nope"/)
    const ok = await h.run('platforms.create', { ...GUIDE, domains: ['wiki.corp'] })
    assert.equal(ok.version, 1)
    assert.match(ok.line, /^wiki — Company wiki：Internal design docs · 等待方向要点：缺 找什么、路径、登录、访问量 · 未验证 · 限速未定 · 入口 无$/)
    await h.run('platforms.create', { ...GUIDE, id: 'broad', domains: ['jira.corp', 'x.example'], authProfile: 'wide' })
    await assert.rejects(h.run('platforms.update', { id: 'wiki', domains: ['wiki.corp', 'elsewhere.org'] }), /not allowed on elsewhere\.org/)
    await assert.rejects(h.run('platforms.create', { ...GUIDE, id: 'ddg', domains: ['wiki.corp'] }), /already a source/)
    await assert.rejects(h.run('platforms.create', { ...GUIDE, id: 'github', domains: ['wiki.corp'] }), /already a source/)
    await assert.rejects(h.run('platforms.create', { ...GUIDE, id: 'mine', domains: ['wiki.corp'] }), /customPlatforms key/)
    await assert.rejects(h.run('platforms.create', { ...GUIDE, id: 'wiki', domains: ['wiki.corp'] }), /already exists/)
    // A platform without a login file needs no check; clearing the login file with "" works.
    await h.run('platforms.create', { id: 'open', name: 'Open', summary: 'No login', domains: ['docs.example'] })
    assert.equal((await h.run('platforms.update', { id: 'wiki', authProfile: '' })).version, 2)
    assert.match((await h.run('platforms.list')).platforms.find((p: any) => p.id === 'wiki').login, /未绑定登录文件/)
    // dsh-browser too old: no authProfileView, no binding to a login file.
    delete (h.services.browser as any).authProfileView
    await assert.rejects(h.run('platforms.create', { ...GUIDE, id: 'late', domains: ['wiki.corp'] }), /no authProfileView/)
    await h.run('platforms.create', { id: 'late2', name: 'L', summary: 'x', domains: ['wiki.corp'] })
  } finally { h.cleanup() }
})

test('platforms.* writes are asked like rules.upsert (asked in standard mode, allowed when autonomous, denied read-only); the reads run unasked', () => {
  for (const name of ['platforms.create', 'platforms.update', 'platforms.direction', 'platforms.note', 'platforms.entry', 'platforms.rate', 'platforms.login', 'platforms.revert', 'platforms.remove']) {
    assert.equal(webPolicyDecision(name, { id: 'wiki' }, 'standard').kind, 'ask', name)
    assert.equal(webPolicyDecision(name, { id: 'wiki' }, undefined).kind, 'ask', name)
    assert.equal(webPolicyDecision(name, { id: 'wiki' }, 'autonomous').kind, 'allow', name)
    assert.equal(webPolicyDecision(name, { id: 'wiki' }, 'read-only').kind, 'deny', name)
  }
  assert.match((webPolicyDecision('platforms.note', { id: 'wiki' }, 'standard') as { reason: string }).reason, /platforms\.note id=wiki: Modify/)
  for (const name of ['platforms.list', 'platforms.guide', 'platforms.try']) for (const mode of ['standard', 'read-only'] as const) assert.equal(webPolicyDecision(name, { id: 'wiki' }, mode).kind, 'allow', name)
})

test('platforms.guide: the sections in order (empty ones named), entries, rate, login rules and the version history; platforms.list and web_index show one line each', async () => {
  await withPlatform(async h => {
    await h.run('platforms.note', { id: 'wiki', section: 'search', text: 'Search page at /search', mode: 'replace' })
    await h.run('platforms.rate', { id: 'wiki', concurrency: 2, minGapMs: 500 })
    await h.run('platforms.login', { id: 'wiki', checkUrl: 'https://wiki.corp/me', loggedInMarker: 'Sign out' })
    const guide = await h.run('platforms.guide', { id: 'wiki' })
    assert.deepEqual(guide.sections.map((s: any) => s.id), ['direction', 'paths', 'search', 'login', 'rate', 'notes', 'open'])
    assert.equal(guide.sections[0].title, '方向要点')
    assert.equal(guide.sections[0].text, '找什么：Design docs about deployment and release\n重要路径：Spaces ENG and OPS\n登录讲究：SSO; one login lasts a day\n承受的访问量：No more than 30 requests a minute')
    assert.deepEqual(guide.missing, ['路径', '登录规则', '限速', '注意事项', '待确认'])
    assert.deepEqual(guide.entries.map((e: any) => [e.name, e.kind, e.item]), [['pages', 'html', '.hit']])
    assert.deepEqual(guide.rateStrategy, { concurrency: 2, minGapMs: 500 })
    assert.equal(guide.loginRules.checkUrl, 'https://wiki.corp/me')
    assert.equal(guide.version, 6)
    assert.equal(guide.history[0].version, 6)
    await assert.rejects(h.run('platforms.guide', { id: 'nope' }), /no own platform nope/)

    const list = await h.run('platforms.list')
    assert.equal(list.platforms.length, 1)
    assert.equal(list.platforms[0].line, 'wiki — Company wiki：Internal design docs · 未验证 · 限速已定 · 入口 pages')
    const root = (await h.tools.get('web_index').execute({}, {})).text as string
    assert.match(root, /Own platforms \(platforms\.guide <id> before using one\):\n {2}wiki — Company wiki：Internal design docs · 未验证 · 限速已定 · 入口 pages\n/)
    const group = (await h.tools.get('web_index').execute({ group: 'platforms' }, {})).text as string
    assert.match(group, /Own platforms:\n {2}wiki — /)
  })
})

test('search.run platform=<own id>: the entry runs through the browser with the platform\'s login file, the call\'s own login arguments are refused, entries are picked or listed', async () => {
  await withPlatform(async (h, calls) => {
    const out = await h.run('search.run', { query: 'onboarding', platform: 'wiki' })
    assert.equal(out.platform, 'wiki')
    assert.deepEqual(out.sources.map((s: any) => [s.url, s.title]), [['https://wiki.corp/p/1', 'Onboarding guide']])
    assert.equal(calls.searchPage.length, 1)
    assert.equal(calls.searchPage[0].url, 'https://wiki.corp/search?q=onboarding')
    assert.equal(calls.searchPage[0].opts.authProfile, 'corp', 'the login file of the platform')
    assert.equal(calls.searchPage[0].opts.pacedBy, 'caller', 'the platform\'s own rate paces the browser')
    assert.deepEqual([calls.searchPage[0].spec.item, calls.searchPage[0].spec.title, calls.searchPage[0].spec.link], ['.hit', '.hit h3', '.hit a'])
    assert.deepEqual(calls.reports, [{ profile: 'auth:corp', platform: 'wiki', action: 'search', outcome: 'ok' }])
    assert.match((await h.run('platforms.list')).platforms[0].login, /^可用$/)

    await assert.rejects(h.run('search.run', { query: 'x', platform: 'wiki', authProfile: 'other' }), /own platform: it uses its own login file/)
    await assert.rejects(h.run('search.run', { query: 'x', platform: 'wiki', entry: 'nope' }), /no entry "nope" \(entries: pages\)/)
    await assert.rejects(h.run('search.run', { query: 'x', entry: 'pages' }), /entry only applies together with platform/)
    await assert.rejects(h.run('search.run', { query: 'x', platform: 'github', entry: 'pages' }), /entry only applies to an own platform/)
    await h.run('platforms.entry', { id: 'wiki', name: 'second', kind: 'html', url: 'https://wiki.corp/s2?q={query}', item: 'li', title: 'a', link: 'a' })
    await assert.rejects(h.run('search.run', { query: 'x', platform: 'wiki' }), /entry is required: wiki has several \(pages, second\)/)
    await h.run('search.run', { query: 'second one', platform: 'wiki', entry: 'second' })
    assert.equal(calls.searchPage.at(-1).url, 'https://wiki.corp/s2?q=second%20one')
    await h.run('platforms.entry', { id: 'wiki', name: 'second', remove: true })
    await h.run('platforms.entry', { id: 'wiki', name: 'pages', remove: true })
    await assert.rejects(h.run('search.run', { query: 'x', platform: 'wiki' }), /no search entry yet/)
  })
})

test('search.run on an own platform is never served from the cache (a live system, edited entries)', async () => {
  await withPlatform(async (h, calls) => {
    await h.run('search.run', { query: 'same', platform: 'wiki' })
    await h.run('search.run', { query: 'same', platform: 'wiki' })
    assert.equal(calls.searchPage.length, 2)
  })
})

test('search.run in evidence mode: an own platform is the explicit source, and the pages it returns are read through the browser with the login file', { timeout: 20_000 }, async () => {
  await withPlatform(async (h, calls) => {
    const out = await h.run('search.run', { query: 'onboarding', platform: 'wiki', task: 'how to start in the company', profile: 'general' })
    assert.ok(calls.searchPage.length >= 1)
    assert.equal(calls.searchPage[0].opts.authProfile, 'corp')
    assert.ok(calls.render.length >= 1, 'the result page was read')
    assert.ok(calls.render.every((c: any) => c.opts.authProfile === 'corp' && c.url.startsWith('https://wiki.corp/')))
    assert.ok(Array.isArray(out.evidence))
  })
})

test('a json entry: GET through render with the login file, the body parsed as JSON by dot paths; a reply that is not JSON says what it began with', async () => {
  await withPlatform(async (h, calls) => {
    await h.run('platforms.entry', { id: 'wiki', name: 'api', kind: 'json', url: 'https://wiki.corp/api/search?q={query}', items: 'data.items', title: 'title', link: 'url', text: 'summary' })
    calls.render.length = 0
    ;(h.services.browser as any).render = async (url: string, rules: any, opts: any) => { calls.render.push({ url, rules, opts }); return { title: '', text: JSON.stringify({ data: { items: [{ title: 'Spec', url: '/p/9', summary: 'the spec' }, { title: 'Other', url: 'https://wiki.corp/p/10' }] } }), html: '' } }
    const out = await h.run('platforms.try', { id: 'wiki', entry: 'api', query: 'spec' })
    assert.equal(out.count, 2)
    assert.deepEqual(out.first, { title: 'Spec', url: 'https://wiki.corp/p/9' })
    assert.deepEqual(Object.keys(out).sort(), ['count', 'entry', 'first', 'id', 'tookMs'], 'only the count and the first row')
    assert.equal(calls.render[0].url, 'https://wiki.corp/api/search?q=spec')
    assert.equal(calls.render[0].opts.authProfile, 'corp')
    assert.equal(calls.render[0].opts.pacedBy, 'caller')
    const search = await h.run('search.run', { query: 'spec', platform: 'wiki', entry: 'api' })
    assert.deepEqual(search.sources.map((s: any) => s.snippet), ['the spec', undefined])
    ;(h.services.browser as any).render = async () => ({ title: '', text: '<html>This is the docs home page</html>', html: '' })
    await assert.rejects(h.run('platforms.try', { id: 'wiki', entry: 'api', query: 'spec' }), /返回的不是 JSON.*<html>This is the docs home page/)
    ;(h.services.browser as any).render = async () => ({ title: '', text: '{"data":{"other":1}}', html: '' })
    await assert.rejects(h.run('platforms.try', { id: 'wiki', entry: 'api', query: 'spec' }), /items 路径「data\.items」不是数组/)
  }, {}, false)
})

test('needs_login: the suggestion leads the failure with the login page and the ABSOLUTE save command; the outcome is reported under auth:<AuthProfile>; sources.status says so', async () => {
  await withPlatform(async (h, calls) => {
    ;(h.services.browser as any).searchPage = async () => ({ state: 'needs_login', items: [], tookMs: 1, detail: 'the page is a sign-in form' })
    await assert.rejects(h.run('search.run', { query: 'x', platform: 'wiki' }), (error: Error) => {
      const first = error.message.split('\n')[0]!
      assert.ok(first.startsWith('建议登录：Company wiki — 登录文件已失效。登录页 https://sso.corp/login；重新保存登录文件：node "' + SAVE_LOGIN_SCRIPT + '" --url https://sso.corp/login --domains wiki.corp,sso.corp auth/corp.json'), first)
      return true
    })
    assert.deepEqual(calls.help.at(-1), { profile: 'auth:corp', platform: 'wiki', loginUrl: 'https://sso.corp/login', domains: ['wiki.corp', 'sso.corp'] })
    assert.deepEqual(calls.reports, [{ profile: 'auth:corp', platform: 'wiki', action: 'search', outcome: 'needs_login', code: 'ENGINE_AUTH' }])
    const status = await h.run('sources.status', {})
    assert.deepEqual(status.ownPlatforms, [{ id: 'wiki', name: 'Company wiki', state: '需要登录（登录文件已失效）' }])
    const { findAction } = await import('../src/actions/registry.ts')
    const top = findAction('sources.status')!.render(status, {}).split('\n').find((l: string) => l.includes(' wiki ['))
    assert.match(top!, /^⚠ wiki \[needs login\]/, 'the top line warns like other platforms whose login is missing')
    // 401 / 403 and a redirect to the login page count too.
    for (const res of [{ state: 'blocked', status: 403 }, { state: 'site_error', status: 401 }, { state: 'empty_unconfirmed', finalUrl: 'https://sso.corp/login' }]) {
      calls.reports.length = 0
      ;(h.services.browser as any).searchPage = async () => ({ items: [], tookMs: 1, ...res })
      await assert.rejects(h.run('search.run', { query: 'x', platform: 'wiki' }), suggestsLogin, JSON.stringify(res))
      assert.equal(calls.reports[0].outcome, 'needs_login')
    }
    // Back to a working login file: the state is ready again.
    ;(h.services.browser as any).searchPage = async () => ({ state: 'ok', items: [{ url: 'https://wiki.corp/a', title: 'A' }], tookMs: 1 })
    await h.run('search.run', { query: 'x', platform: 'wiki' })
    assert.equal((await h.run('sources.status', {})).ownPlatforms[0].state, '可用')
  })
})

test('a muted platform gets no suggestion; without loginHelp the suggestion still names the login page and the command shape', async () => {
  await withPlatform(async (h, calls) => {
    ;(h.services.browser as any).searchPage = async () => ({ state: 'needs_login', items: [], tookMs: 1 })
    await assert.rejects(h.run('search.run', { query: 'x', platform: 'wiki' }), (error: Error) => !error.message.includes('建议登录') && /要求登录/.test(error.message))
    delete (h.services.browser as any).loginHelp
    await assert.rejects(h.run('search.run', { query: 'x', platform: 'wiki' }), /建议登录：Company wiki — 登录文件已失效。登录页 https:\/\/sso\.corp\/login；重新保存登录文件：node ".*save-login\.mjs" --url "https:\/\/sso\.corp\/login" --domains wiki\.corp,sso\.corp <.*storageStatePath>/)
    assert.equal(calls.reports.length, 2)
  }, { help: input => ({ platform: input.platform, auth: true, canOpenLogin: false, muted: true }) })
})

test('no rows: login.checkUrl decides. Logged out (marker present / missing) = needs_login; logged in = an ordinary empty answer; no checkUrl = nothing claimed; the check runs only when the result looks wrong', async () => {
  await withPlatform(async (h, calls) => {
    await h.run('platforms.login', { id: 'wiki', checkUrl: 'https://wiki.corp/me', loggedInMarker: 'Sign out' })
    ;(h.services.browser as any).searchPage = async () => ({ state: 'empty_unconfirmed', items: [], tookMs: 1 })
    ;(h.services.browser as any).render = async (url: string, _r: any, opts: any) => { calls.render.push({ url, opts }); return { title: '', text: 'Please sign in', html: '' } }
    await assert.rejects(h.run('search.run', { query: 'x', platform: 'wiki' }), suggestsLogin)
    assert.deepEqual(calls.render.map((c: any) => c.url), ['https://wiki.corp/me'])
    assert.equal(calls.render[0].opts?.pacedBy, 'caller', 'the check page is paced by the platform too')
    assert.equal(calls.reports.at(-1).outcome, 'needs_login')

    ;(h.services.browser as any).render = async (url: string) => { calls.render.push({ url }); return { title: '', text: 'Welcome. Sign out', html: '' } }
    const empty = await h.run('search.run', { query: 'x', platform: 'wiki' })
    assert.deepEqual([empty.sources, empty.loginSuggestions], [[], undefined], 'the login holds: an empty answer, no suggestion')
    assert.match(empty.fallbackNote, /没取到结果/)
    assert.equal(calls.reports.at(-1).outcome, 'empty_unconfirmed')

    // A search that returned rows never opens the check page.
    ;(h.services.browser as any).searchPage = async () => ({ state: 'ok', items: [{ url: 'https://wiki.corp/a', title: 'A' }], tookMs: 1 })
    calls.render.length = 0
    await h.run('search.run', { query: 'x', platform: 'wiki' })
    assert.deepEqual(calls.render, [])

    // A logged-out marker works the other way round.
    await h.run('platforms.login', { id: 'wiki', checkUrl: 'https://wiki.corp/me', loggedOutMarker: 'SSO required' })
    ;(h.services.browser as any).searchPage = async () => ({ state: 'empty_unconfirmed', items: [], tookMs: 1 })
    ;(h.services.browser as any).render = async () => ({ title: '', text: 'SSO required', html: '' })
    await assert.rejects(h.run('search.run', { query: 'x', platform: 'wiki' }), suggestsLogin)
  })
})

test('a rate-limit answer: the error says to settle the rate with the user (platforms.rate), the platform backs off and the event is in the guide; the next call fails at once without asking the browser; the login outcome is rate_limited', async () => {
  await withPlatform(async (h, calls) => {
    ;(h.services.browser as any).searchPage = async (_url: string, _spec: any, _opts: any) => { calls.searchPage.push({}); return { state: 'rate_limited', items: [], tookMs: 1, status: 429 } }
    await assert.rejects(h.run('search.run', { query: 'x', platform: 'wiki' }), /限流了这次请求（HTTP 429）.*已退避 30 秒.*platforms\.rate/)
    assert.equal(calls.reports.at(-1).outcome, 'rate_limited')
    const before = calls.searchPage.length
    await assert.rejects(h.run('search.run', { query: 'y', platform: 'wiki' }), /cooldown/, 'the router cools the source down for the back-off')
    await assert.rejects(h.run('platforms.try', { id: 'wiki', entry: 'pages', query: 'y' }), /正在退避：刚被限流/)
    assert.equal(calls.searchPage.length, before, 'no request while backing off')
    const guide = await h.run('platforms.guide', { id: 'wiki' })
    assert.equal(guide.rateLimit.status, 429)
    assert.equal(guide.rateLimit.backoffMs, 30_000)
    assert.equal(guide.sections.find((s: any) => s.id === 'open').text, '', 'the guide is not written for you')
    assert.equal(guide.version, 3, 'and no version was created by the event')
  })
  // 503 (status only) is a limit too.
  await withPlatform(async (h) => {
    ;(h.services.browser as any).searchPage = async () => ({ state: 'site_error', items: [], tookMs: 1, status: 503 })
    await assert.rejects(h.run('search.run', { query: 'x', platform: 'wiki' }), /限流了这次请求（HTTP 503）/)
  })
})

test('platforms.try respects the rate and follows the same login rules', async () => {
  await withPlatform(async (h, calls) => {
    await h.run('platforms.rate', { id: 'wiki', concurrency: 1 })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let started = 0
    ;(h.services.browser as any).searchPage = async () => { started++; await gate; return { state: 'ok', items: [{ url: 'https://wiki.corp/a', title: 'A' }], tookMs: 1 } }
    const one = h.run('platforms.try', { id: 'wiki', entry: 'pages', query: 'a' })
    const two = h.run('platforms.try', { id: 'wiki', entry: 'pages', query: 'b' })
    await tick()
    await tick()
    assert.equal(started, 1, 'the second try waits for the first')
    release()
    assert.equal((await one).count, 1)
    assert.equal((await two).count, 1)
    assert.equal(started, 2)
    ;(h.services.browser as any).searchPage = async () => ({ state: 'needs_login', items: [], tookMs: 1 })
    await assert.rejects(h.run('platforms.try', { id: 'wiki', entry: 'pages', query: 'c' }), suggestsLogin)
    assert.ok(calls.reports.length >= 3)
  })
})

// ── read.fetch ──────────────────────────────────────────────────────────────

test('read.fetch on an own platform\'s domain: only the browser with the login file (no Jina, no plain request), also for a private address; other URLs are unchanged', { timeout: 20_000 }, async () => {
  const h = bootPlugin()
  try {
    const calls = fakeBrowser(h, { allowed: { corp: ['wiki.corp', '10.0.0.5'] } })
    await h.run('platforms.create', { ...GUIDE, domains: ['wiki.corp', '10.0.0.5'] })
    await h.run('platforms.direction', { id: 'wiki', ...POINTS })
    const page = await h.run('read.fetch', { url: 'https://wiki.corp/space/ENG', mode: 'auto' })
    assert.equal(page.source, 'playwright')
    assert.deepEqual(page.attempts.map((a: any) => a.source), ['playwright'], 'no other backend was tried')
    assert.equal(calls.render.length, 1)
    assert.equal(calls.render[0].opts.authProfile, 'corp')
    assert.equal(calls.render[0].opts.pacedBy, 'caller')
    assert.deepEqual(calls.reports.at(-1), { profile: 'auth:corp', platform: 'wiki', action: 'read', outcome: 'ok' })

    const priv = await h.run('read.fetch', { url: 'http://10.0.0.5:8080/doc', fresh: true })
    assert.equal(priv.source, 'playwright')
    assert.equal(calls.render.at(-1).opts.authProfile, 'corp')

    // A URL elsewhere is read as before: the private-address rule of anonymous reads still holds, and an explicit browser read carries no login file.
    await assert.rejects(h.run('read.fetch', { url: 'http://10.0.0.9/doc' }), /private|not allowed|blocked/i)
    const other = await h.run('read.fetch', { url: 'https://docs.example.org/x', mode: 'playwright' })
    assert.equal(other.source, 'playwright')
    assert.equal(calls.render.at(-1).opts.authProfile, undefined)
    assert.equal(calls.render.at(-1).opts.pacedBy, undefined, 'no login file, no pacedBy')
    // An explicit non-browser mode for an own login platform is refused: it would send the address out or go without the login.
    await assert.rejects(h.run('read.fetch', { url: 'https://wiki.corp/space/ENG', mode: 'jina' }), /own platform wiki.*mode auto or playwright/)
    await assert.rejects(h.run('read.fetch', { url: 'https://wiki.corp/space/ENG', mode: 'http' }), /own platform wiki/)
  } finally { h.cleanup() }
})

test('read.fetch: a login wall, a loggedOutMarker or a login.checkUrl that shows logged out is needs_login (suggestion first, outcome reported as a read); a rate-limit page backs the platform off', { timeout: 20_000 }, async () => {
  await withPlatform(async (h, calls) => {
    ;(h.services.browser as any).render = async () => ({ title: 'Sign in', text: 'Please sign in to continue', html: '' })
    await assert.rejects(h.run('read.fetch', { url: 'https://wiki.corp/space/ENG' }), /建议登录：Company wiki — 登录文件已失效。登录页 https:\/\/sso\.corp\/login；重新保存登录文件：node "/)
    assert.deepEqual(calls.reports.at(-1), { profile: 'auth:corp', platform: 'wiki', action: 'read', outcome: 'needs_login', code: 'ENGINE_AUTH' })
    assert.equal((await h.run('sources.status', {})).ownPlatforms[0].state, '需要登录（登录文件已失效）')

    // The text only looks like a login wall: the check page says the login holds.
    await h.run('platforms.login', { id: 'wiki', checkUrl: 'https://wiki.corp/me', loggedInMarker: 'Sign out' })
    ;(h.services.browser as any).render = async (url: string) => (url.endsWith('/me') ? { title: '', text: 'Sign out', html: '' } : { title: 'Doc', text: 'Please sign in to the build server before you run this.', html: '' })
    const ok = await h.run('read.fetch', { url: 'https://wiki.corp/space/ENG', fresh: true })
    assert.match(ok.text, /build server/)

    await h.run('platforms.login', { id: 'wiki', loggedOutMarker: 'SSO required' })
    ;(h.services.browser as any).render = async () => ({ title: '', text: 'Some words. SSO required. More words that make the page long enough to look like content. '.repeat(30), html: '' })
    await assert.rejects(h.run('read.fetch', { url: 'https://wiki.corp/space/OPS', fresh: true }), suggestsLogin)

    ;(h.services.browser as any).render = async () => ({ title: '', text: 'Too many requests', html: '' })
    await assert.rejects(h.run('read.fetch', { url: 'https://wiki.corp/space/QA', fresh: true }), /限流了这次请求.*platforms\.rate/)
    assert.equal(calls.reports.at(-1).outcome, 'rate_limited')
    await assert.rejects(h.run('read.fetch', { url: 'https://wiki.corp/space/QA2', fresh: true }), /正在退避/)
  })
})

test('read.fetch of an own platform without a login file still follows its rate: reads queue one at a time, and are not given a login', { timeout: 20_000 }, async () => {
  const h = bootPlugin()
  try {
    const calls = fakeBrowser(h)
    await h.run('platforms.create', { id: 'open', name: 'Open docs', summary: 'public docs', domains: ['docs.example'] })
    await h.run('platforms.direction', { id: 'open', ...POINTS })
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let started = 0
    ;(h.services.browser as any).render = async (url: string, rules: any, opts: any) => { started++; calls.render.push({ url, opts }); await held; return { title: 't', text: 'Plenty of ordinary words for a page about docs. '.repeat(20), html: '' } }
    const one = h.run('read.fetch', { url: 'https://docs.example/a', mode: 'playwright' })
    const two = h.run('read.fetch', { url: 'https://docs.example/b', mode: 'playwright' })
    await tick()
    await tick()
    assert.equal(started, 1)
    release()
    await one
    await two
    assert.equal(started, 2)
    assert.ok(calls.render.every((c: any) => c.opts.authProfile === undefined))
  } finally { h.cleanup() }
})

// ── what is shown ───────────────────────────────────────────────────────────

test('sources.status: one line for the own platforms with each one\'s login state; none without platforms', async () => {
  const h = bootPlugin()
  try {
    fakeBrowser(h)
    assert.equal((await h.run('sources.status', {})).ownPlatforms, undefined)
    await h.run('platforms.create', GUIDE)
    await h.run('platforms.create', { ...GUIDE, id: 'jira', name: 'Jira', domains: ['wiki.corp'] })
    await h.run('platforms.create', { id: 'docs', name: 'Docs', summary: 'x', domains: ['docs.example'] })
    const result = await h.run('sources.status', {})
    assert.deepEqual(result.ownPlatforms.map((p: any) => [p.id, p.state]), [['docs', '未绑定登录文件'], ['jira', '未验证'], ['wiki', '未验证']])
    const { findAction } = await import('../src/actions/registry.ts')
    const line = findAction('sources.status')!.render(result, {}).split('\n').find((l: string) => l.startsWith('自有平台'))
    assert.equal(line, '自有平台: docs 未绑定登录文件 · jira 未验证 · wiki 未验证')
  } finally { h.cleanup() }
})

test('platforms.revert and platforms.remove through the actions: the registration follows (a removed platform is no longer a platform id)', async () => {
  await withPlatform(async h => {
    await h.run('platforms.note', { id: 'wiki', section: 'paths', text: 'v-new', mode: 'replace' })
    const before = (await h.run('platforms.guide', { id: 'wiki' })).version
    const reverted = await h.run('platforms.revert', { id: 'wiki', version: before - 1 })
    assert.equal(reverted.version, before + 1)
    assert.equal((await h.run('platforms.guide', { id: 'wiki' })).sections.find((s: any) => s.id === 'paths').text, '')
    assert.match((await h.run('platforms.remove', { id: 'wiki' })).message, /Removed own platform wiki/)
    await assert.rejects(h.run('search.run', { query: 'x', platform: 'wiki' }), /unsupported platform: wiki/)
    assert.match((await h.run('platforms.remove', { id: 'wiki' })).message, /No own platform wiki/)
    assert.equal((await h.run('platforms.list')).platforms.length, 0)
  })
})

test('a 429 / 503 on the first response goes straight to the back-off: by the status the browser reports, by an error naming the status, or by a rate-limit page', { timeout: 20_000 }, async () => {
  const signals: [string, (h: PluginHarness) => void][] = [
    ['render status', h => { (h.services.browser as any).render = async () => ({ title: '', text: '{"data":{"items":[]}}', html: '', status: 429 }) }],
    ['render error', h => { (h.services.browser as any).render = async () => { throw new Error('browser render failed for https://wiki.corp/api: the server answered HTTP 503') } }],
    ['page text', h => { (h.services.browser as any).render = async () => ({ title: '', text: 'Too many requests, slow down', html: '' }) }],
  ]
  for (const [name, arm] of signals) {
    await withPlatform(async (h, calls) => {
      await h.run('platforms.entry', { id: 'wiki', name: 'api', kind: 'json', url: 'https://wiki.corp/api?q={query}', items: 'data.items', title: 'title', link: 'url' })
      arm(h)
      await assert.rejects(h.run('platforms.try', { id: 'wiki', entry: 'api', query: 'x' }), /限流了这次请求.*platforms\.rate/, name)
      assert.equal(calls.reports.at(-1).outcome, 'rate_limited', name)
      const guide = await h.run('platforms.guide', { id: 'wiki' })
      assert.equal(guide.rateLimit.backoffMs, 30_000, name)
      await assert.rejects(h.run('platforms.try', { id: 'wiki', entry: 'api', query: 'y' }), /正在退避/, name)
    }, {}, false)
  }
  // A read: the status of the page alone is enough.
  await withPlatform(async h => {
    ;(h.services.browser as any).render = async () => ({ title: '', text: 'A page body that is long enough to be content, with ordinary words. '.repeat(10), html: '', status: 503 })
    await assert.rejects(h.run('read.fetch', { url: 'https://wiki.corp/space/ENG', fresh: true }), /限流了这次请求（HTTP 503）/)
    assert.equal((await h.run('platforms.guide', { id: 'wiki' })).rateLimit.status, 503)
  })
})

// ── the direction gate ──────────────────────────────────────────────────────

const ASK_FIRST = /还在等待方向要点（缺 找什么、路径、登录、访问量），所以这次没有访问它。请现在就问用户这四个问题——要在这个平台上找什么；哪些空间或路径重要；登录有什么讲究；这个环境能承受多大的访问量——然后结束这一轮，等用户回答。用户答复了四点之后，用 platforms\.direction 记下用户的回答，再开始探索。不要自己回答这四个问题，也不要用猜测填；只说了要找什么的第一条消息不够。/

test('a platform is closed until the user\'s answers to all four questions are recorded: read.fetch, read.snapshot, platforms.try and search.run are refused (PLATFORM_NEEDS_DIRECTION) before any request, naming what is missing; platforms.direction opens it', { timeout: 20_000 }, async () => {
  const h = bootPlugin()
  try {
    const calls = fakeBrowser(h)
    const created = await h.run('platforms.create', GUIDE)
    assert.match(created.message, /NEXT: ask the user these four questions now and end this turn: \(1\) what to find there; \(2\) which spaces or paths matter; \(3\) anything special about logging in; \(4\) how much traffic the environment tolerates\./)
    assert.match(created.message, /not read \(read\.fetch, read\.snapshot, platforms\.try, search\.run\) until platforms\.direction records the user's answers to all four\. Do not answer them yourself; a first message that only says what to find is not enough\. Only when the user has answered all four \(in this or an earlier message\)/)
    assert.doesNotMatch(created.message, /already gave the direction points/)
    await h.run('platforms.entry', HTML_ENTRY)
    const refusals: [string, Record<string, unknown>][] = [
      ['read.fetch', { url: 'https://wiki.corp/space/ENG' }],
      ['read.snapshot', { url: 'https://wiki.corp/space/ENG' }],
      ['platforms.try', { id: 'wiki', entry: 'pages', query: 'x' }],
      ['search.run', { query: 'x', platform: 'wiki' }],
      ['search.run', { query: 'x', platform: 'wiki', task: 'find the onboarding docs', profile: 'general' }],
    ]
    for (const [action, args] of refusals) {
      const envelope = await h.envelope(action, args)
      assert.equal(envelope.ok, false, action)
      assert.equal(envelope.error.code, 'PLATFORM_NEEDS_DIRECTION', action)
      assert.match(envelope.error.message, ASK_FIRST, action)
      assert.match(envelope.error.hint, /先问用户这四个问题并结束这一轮.*platforms\.direction/, action)
    }
    assert.deepEqual([calls.searchPage.length, calls.render.length, calls.reports.length], [0, 0, 0], 'not one request was sent')
    // platforms.note cannot write the section: it points to platforms.direction.
    await assert.rejects(h.run('platforms.note', { id: 'wiki', section: 'direction', text: '帮我把它接成一个自有平台，以后好用它搜部署和发布相关的文档', mode: 'replace' }), /section direction is written only by platforms\.direction \{id, find, paths, login, traffic\}/)
    assert.equal((await h.envelope('read.fetch', { url: 'https://wiki.corp/x' })).error.code, 'PLATFORM_NEEDS_DIRECTION')
    // The refusal lists what is still missing; one point is not enough.
    await assert.rejects(h.run('platforms.direction', { id: 'wiki', find: 'docs', paths: ' ', login: 'SSO', traffic: '30/min' }), /paths is required/)
    await assert.rejects(h.run('platforms.direction', { id: 'wiki', find: 'x'.repeat(2001), paths: 'a', login: 'b', traffic: 'c' }), /find is longer than 2000/)
    assert.match((await h.envelope('read.fetch', { url: 'https://wiki.corp/x' })).error.message, /缺 找什么、路径、登录、访问量/)
    const done = await h.run('platforms.direction', { id: 'wiki', ...POINTS })
    assert.match(done.message, /the site can be explored now\. The traffic answer does not set the rate by itself: discuss it with the user and set it with platforms\.rate before heavy exploration\. With no rate set the default is one request at a time\./)
    const guide = await h.run('platforms.guide', { id: 'wiki' })
    assert.equal(guide.sections[0].text, '找什么：' + POINTS.find + '\n重要路径：' + POINTS.paths + '\n登录讲究：' + POINTS.login + '\n承受的访问量：' + POINTS.traffic)
    assert.equal((await h.run('platforms.try', { id: 'wiki', entry: 'pages', query: 'x' })).count, 1)
    assert.equal((await h.run('read.fetch', { url: 'https://wiki.corp/x' })).source, 'playwright')
    // Again replaces the answers (a new version).
    const again = await h.run('platforms.direction', { id: 'wiki', ...POINTS, traffic: 'No more than 10 requests a minute' })
    assert.equal(again.version, done.version + 1)
    assert.match((await h.run('platforms.guide', { id: 'wiki' })).sections[0].text, /承受的访问量：No more than 10 requests a minute$/)
  } finally { h.cleanup() }
})

test('the refusal and platforms.list / platforms.guide / web_index say which of the four points are missing; a stored platform with free-text direction and no four points is still awaiting; other URLs are not affected', { timeout: 20_000 }, async () => {
  const h = bootPlugin()
  try {
    const calls = fakeBrowser(h)
    await h.run('platforms.create', GUIDE)
    const list = await h.run('platforms.list')
    assert.equal(list.platforms[0].awaitingDirection, true)
    assert.match(list.platforms[0].line, /Internal design docs · 等待方向要点：缺 找什么、路径、登录、访问量 · /)
    const guide = await h.run('platforms.guide', { id: 'wiki' })
    assert.equal(guide.awaitingDirection, true)
    assert.equal(guide.missingDirection, '找什么、路径、登录、访问量')
    assert.match((await import('../src/actions/registry.ts')).findAction('platforms.guide')!.render(guide, {}), /状态：等待方向要点：缺 找什么、路径、登录、访问量。先问用户这四个问题/)
    assert.match((await h.tools.get('web_index').execute({}, {})).text, /wiki — Company wiki：Internal design docs · 等待方向要点：缺 找什么、路径、登录、访问量/)
    // A platform without a login file is closed too (its reads do not go through the login-file path).
    await h.run('platforms.create', { id: 'open', name: 'Open', summary: 'x', domains: ['docs.example'] })
    for (const [action, args] of [['read.fetch', { url: 'https://docs.example/a', mode: 'playwright' }], ['read.snapshot', { url: 'https://docs.example/a' }]] as const) {
      assert.equal((await h.envelope(action, args)).error.code, 'PLATFORM_NEEDS_DIRECTION', action)
    }
    assert.equal(calls.render.length, 0)
    // Elsewhere is read as before.
    await h.run('read.fetch', { url: 'https://docs.example.org/x', mode: 'playwright' })
    assert.equal(calls.render.length, 1)
    await h.run('platforms.direction', { id: 'wiki', ...POINTS })
    const after = await h.run('platforms.guide', { id: 'wiki' })
    assert.equal(after.awaitingDirection, false)
    assert.equal(after.missingDirection, '')
  } finally { h.cleanup() }
})

test('old free-text direction without the four points is awaiting (a stored document that has the section but no points)', () => {
  const dir = tmp()
  const store = new Store(path.join(dir, 'store.db'))
  try {
    const platforms = new OwnPlatforms(store)
    const record = platforms.create(GUIDE)
    store.platformAppend('wiki', JSON.stringify({ ...record.platform, guide: { direction: 'free text from an older version' } }), 'old')
    const stored = platforms.get('wiki')!.platform
    assert.equal(stored.guide.direction, 'free text from an older version')
    assert.equal(awaitingDirection(stored), true)
    assert.deepEqual(missingDirection(stored), ['find', 'paths', 'login', 'traffic'])
    assert.throws(() => requireDirection(stored), PlatformNeedsDirectionError)
    platforms.direction('wiki', POINTS)
    assert.equal(awaitingDirection(platforms.get('wiki')!.platform), false)
    assert.deepEqual(missingDirection({ directionPoints: { ...POINTS, login: '' } }), ['login'])
    assert.equal(awaitingDirection({ directionPoints: { ...POINTS, login: '' } }), true, 'one missing point keeps it closed')
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})

// ── read.snapshot ───────────────────────────────────────────────────────────

test('read.snapshot of an own platform\'s page carries the platform\'s login file and pacedBy, waits for the platform\'s rate and judges the page like read.fetch; other pages carry neither', { timeout: 20_000 }, async () => {
  await withPlatform(async (h, calls) => {
    const snaps: any[] = []
    ;(h.services.browser as any).snapshot = async (url: string, _rules: any, opts: any) => { snaps.push({ url, opts }); return { title: 'T', text: snaps.length === 3 ? 'Please sign in to continue' : 'The wiki page with ordinary words about onboarding.', htmlPath: '/tmp/x.html' } }
    const own = await h.run('read.snapshot', { url: 'https://wiki.corp/space/ENG', screenshot: false })
    assert.equal(snaps[0].opts.authProfile, 'corp')
    assert.equal(snaps[0].opts.pacedBy, 'caller')
    assert.match(own.text, /ordinary words/)
    assert.deepEqual(calls.reports.at(-1), { profile: 'auth:corp', platform: 'wiki', action: 'read', outcome: 'ok' })
    await h.run('read.snapshot', { url: 'https://elsewhere.example/p', screenshot: false })
    assert.equal(snaps[1].opts.authProfile, undefined)
    assert.equal(snaps[1].opts.pacedBy, undefined)
    // A login wall on a normal page is the login file gone: suggestion first, reported.
    await assert.rejects(h.run('read.snapshot', { url: 'https://wiki.corp/space/OPS', screenshot: false }), suggestsLogin)
    assert.equal(calls.reports.at(-1).outcome, 'needs_login')
    // The platform's rate: with one at a time, a second snapshot waits for the first.
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let started = 0
    ;(h.services.browser as any).snapshot = async () => { started++; await held; return { title: '', text: 'Plenty of ordinary words here.', htmlPath: '/tmp/x.html' } }
    const one = h.run('read.snapshot', { url: 'https://wiki.corp/a', screenshot: false })
    const two = h.run('read.snapshot', { url: 'https://wiki.corp/b', screenshot: false })
    await tick(); await tick()
    assert.equal(started, 1)
    release()
    await one; await two
    assert.equal(started, 2)
  })
})

// ── the login page itself ───────────────────────────────────────────────────

test('a URL that is the platform\'s loginUrl or looks like a login page is returned with a note when it is a login wall: no needs_login, no report, no suggestion; an ordinary page still is', { timeout: 20_000 }, async () => {
  await withPlatform(async (h, calls) => {
    ;(h.services.browser as any).render = async () => ({ title: 'Sign in', text: 'Please sign in to continue', html: '' })
    for (const url of ['https://sso.corp/login', 'https://wiki.corp/login?next=/', 'https://wiki.corp/sso/start', 'https://wiki.corp/user/signin']) {
      calls.reports.length = 0
      const page = await h.run('read.fetch', { url, fresh: true })
      assert.match(page.text, /这个网址本身就是登录页.*没有按「需要登录」处理/, url)
      assert.match(page.text, /Please sign in to continue/, url)
      assert.deepEqual(calls.reports, [], url + ': nothing reported')
    }
    assert.notEqual((await h.run('sources.status', {})).ownPlatforms[0].state, '需要登录（登录文件已失效）')
    // loginUrl set to the site root: reading the root is reading the login page.
    await h.run('platforms.update', { id: 'wiki', loginUrl: 'https://wiki.corp/' })
    assert.match((await h.run('read.fetch', { url: 'https://wiki.corp/', fresh: true })).text, /这个网址本身就是登录页/)
    // 401 on a login page is just the page.
    ;(h.services.browser as any).render = async () => ({ title: '', text: 'Sign in', html: '', status: 401 })
    await h.run('read.fetch', { url: 'https://wiki.corp/login', fresh: true })
    // Any other page that is a login wall is still the login file gone.
    ;(h.services.browser as any).render = async () => ({ title: 'Sign in', text: 'Please sign in to continue', html: '' })
    await assert.rejects(h.run('read.fetch', { url: 'https://wiki.corp/space/ENG', fresh: true }), suggestsLogin)
    assert.equal(calls.reports.at(-1).outcome, 'needs_login')
  })
})
