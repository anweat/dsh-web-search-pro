/**
 * What the real SettingsCard puts on the page, read from its rendered markup (not from a list of field names):
 * every control of the form model is rendered, the sections are there and collapsible, the route help names the
 * configured provider id, no secret value reaches the page, and both shipped dictionaries cover every key the card asks for.
 * The card is bundled with the rolldown that tsdown ships and rendered with react-dom/server.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { before, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { parse } from 'node-html-parser'
import { ALL_SPECS, CREDENTIAL_IDS } from '../src/client/form.ts'
import { JSON_FIELDS, SOURCE_DEFS, sourceFields } from '../src/client/field-keys.ts'
import { en, zh } from '../src/client/locales.ts'
import { ANONYMOUS_SOURCES } from '../src/client/sources-table.ts'
import { KEYED_SOURCE_IDS } from '../src/providers/keyed-meta.ts'
import { costTierOf } from '../src/providers/registry.ts'
import { BUILTIN_RUBRIC_IDS } from '../src/pipeline/rubrics-spec.ts'
import { builtinAdapters } from '../src/providers/builtin.ts'
import { harness } from './settings-harness.ts'
import type { PlatformDetail, PlatformRow } from '../src/rpc-types.ts'

const require = createRequire(import.meta.url)

type Render = (state: unknown, lang: 'zh' | 'en', view?: 'page' | 'summary') => { html: string; missingKeys: string[] }
let renderCard: Render | undefined
let renderForms: ((state: unknown, lang: 'zh' | 'en') => { html: string; missingKeys: string[] }) | undefined
let renderPlatformParts: ((state: unknown, lang: 'zh' | 'en', detail: PlatformDetail) => { html: string; missingKeys: string[] }) | undefined

before(async () => {
  // No skip on failure: the card is part of what ships, so an environment that cannot bundle it must fail loudly.
  {
    const fromTsdown = createRequire(require.resolve('tsdown/package.json'))
    const rolldown = await import(fromTsdown.resolve('rolldown'))
    const bundle = await rolldown.rolldown({
      input: new URL('./ui/ssr-entry.tsx', import.meta.url).pathname, platform: 'node', logLevel: 'silent',
      resolve: { alias: { '@deepseek-ai/dsh-client-ui-primitives': new URL('./ui/primitives-stub.ts', import.meta.url).pathname } },
      transform: { define: { 'process.env.NODE_ENV': '"development"' }, jsx: { runtime: 'automatic' } },
    } as never)
    const { output } = await bundle.generate({ format: 'esm' })
    await bundle.close()
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'web-search-pro-ssr-')), 'card.mjs')
    fs.writeFileSync(file, output[0]!.code)
    const mod = await import(pathToFileURL(file).href)
    renderCard = mod.renderCard
    renderForms = mod.renderForms
    renderPlatformParts = mod.renderPlatformParts
  }
})

const GROUPS = ['common', 'order', 'sources', 'cli', 'reading', 'judge', 'route', 'runtime', 'network', 'ranking', 'platforms', 'agent', 'advanced']

/** The card and every dialog body, parsed. `user` is the stored settings; `credentials` the refs that hold a secret. */
function page(lang: 'zh' | 'en', user: Record<string, unknown> = {}, credentials: Record<string, string> = {}) {
  const { controller, credentialValues } = harness(undefined, user)
  for (const [ref, value] of Object.entries(credentials)) credentialValues.set(ref, value)
  return controller.refreshCredentials().then(() => {
    const card = renderCard!(controller.snapshot(), lang)
    const forms = renderForms!(controller.snapshot(), lang)
    controller.dispose()
    return { card, forms, root: parse(card.html), formsRoot: parse(forms.html), html: card.html + forms.html, missingKeys: [...card.missingKeys, ...forms.missingKeys] }
  })
}

const entriesOf = (root: ReturnType<typeof parse>, field: string) => root.querySelectorAll(`[data-wsp-field="${field}"]`).length

test('the card is a status summary, thirteen accordion groups of which only Common is open, and a sticky save bar', async () => {
  const { root } = await page('en')
  assert.ok(root.querySelector('[data-wsp-summary]'), 'status summary on top')
  assert.deepEqual(root.querySelectorAll('details[data-wsp-group]').map(node => node.getAttribute('data-wsp-group')), GROUPS)
  assert.deepEqual(root.querySelectorAll('details[data-wsp-group]').filter(node => node.hasAttribute('open')).map(node => node.getAttribute('data-wsp-group')), ['common'], 'only the common group starts open')
  for (const group of root.querySelectorAll('details[data-wsp-group]')) {
    assert.ok(group.querySelector('summary strong'), 'a group has a heading that toggles it')
    assert.ok(group.querySelector('summary span span'), 'and a one-line summary')
  }
  assert.ok(root.querySelector('[data-wsp-savebar]'), 'the save bar')
  assert.equal(root.querySelectorAll('[data-web-search-pro-settings]').length, 1)
})

test('every public config field has exactly one entry in the card (or in the dialog of its list row), and every secret exactly one write-only input', async () => {
  const { root, formsRoot, html, missingKeys } = await page('en', { registerProvider: true })
  for (const spec of ALL_SPECS) {
    const where = entriesOf(root, spec.field) + entriesOf(formsRoot, spec.field)
    assert.equal(where, 1, `${spec.field} has exactly one entry (found ${where})`)
  }
  for (const id of CREDENTIAL_IDS) {
    assert.equal(root.querySelectorAll(`[data-wsp-credential="${id}"]`).length + formsRoot.querySelectorAll(`[data-wsp-credential="${id}"]`).length, 1, `credential ${id}`)
    assert.ok(formsRoot.querySelector(`input[id="web-search-pro-credential-${id}"][type=password]`), `write-only input of ${id}`)
  }
  assert.equal(parse(html).querySelectorAll('input[type=password]').length, CREDENTIAL_IDS.length)
  // Every control has an accessible name: a label tied to its id, or an aria-label (switches, chips, secrets).
  const labels = new Set([...root.querySelectorAll('label[for]'), ...formsRoot.querySelectorAll('label[for]')].map(node => node.getAttribute('for')))
  for (const node of [...root.querySelectorAll('input,select,textarea'), ...formsRoot.querySelectorAll('input,select,textarea')]) {
    assert.ok(node.getAttribute('aria-label') || labels.has(node.getAttribute('id') ?? '\u0000'), 'unnamed control: ' + node.outerHTML.slice(0, 120))
  }
  assert.deepEqual(missingKeys, [])
})

test('the route fields exist only while the route is on; the dialogs hold the keys, JSON objects, rubrics and the Twitter values', async () => {
  const off = await page('en')
  assert.equal(entriesOf(off.root, 'registerProvider'), 1)
  for (const field of ['providerId', 'provider.evidence', 'provider.deadlineMs']) assert.equal(entriesOf(off.root, field), 0, field + ' hidden while the route is off')
  const on = await page('en', { registerProvider: true })
  for (const field of ['providerId', 'provider.evidence', 'provider.deadlineMs']) assert.equal(entriesOf(on.root, field), 1, field)
  assert.equal(off.formsRoot.querySelectorAll('[data-form="source"]').length, SOURCE_DEFS.length)
  assert.deepEqual(off.formsRoot.querySelectorAll('[data-form="rubric"]').map(node => node.getAttribute('data-id')), [...BUILTIN_RUBRIC_IDS])
  assert.deepEqual(off.formsRoot.querySelectorAll('[data-form="json"]').map(node => node.getAttribute('data-id')), JSON_FIELDS.map(entry => entry.field))
  assert.deepEqual(off.formsRoot.querySelectorAll('[data-form="platform"]').map(node => node.getAttribute('data-id')), ['xiaohongshu', 'weibo'])
  assert.deepEqual(off.formsRoot.querySelectorAll('[data-form="cli"]').map(node => node.getAttribute('data-id')), ['echo'])
})

test('lists: one row per source with its tier, key state and the common mark; one per JSON object; one per rubric; dialogs stay closed until asked', async () => {
  const { root } = await page('en')
  const rows = root.querySelectorAll('[data-wsp-source-list] [data-wsp-item]').map(node => node.getAttribute('data-wsp-item'))
  assert.deepEqual(rows, ['deepseek', ...SOURCE_DEFS.map(def => def.id)], 'DeepSeek in Common, then every source in Sources')
  const common = root.querySelectorAll('[data-wsp-source-list] [data-wsp-item="deepseek"]')
  assert.equal(common.length, 2)
  for (const item of common) assert.match(item.text, /Common/)
  for (const item of root.querySelectorAll('[data-wsp-source-list] [data-wsp-item]').filter(node => node.getAttribute('data-wsp-item') !== 'deepseek')) assert.doesNotMatch(item.text, /Common/)
  assert.equal(root.querySelectorAll('[role=dialog]').length, 0, 'no dialog is open')
  // The JSON lists are in the groups they belong to: scoring, runtime, platforms and, for the two that have editors of their own, "Advanced".
  assert.deepEqual(root.querySelectorAll('[data-wsp-json-list] [data-wsp-item]').map(node => node.getAttribute('data-wsp-item')), (['judge', 'runtime', 'platform', 'advanced'] as const).flatMap(group => JSON_FIELDS.filter(entry => entry.group === group).map(entry => entry.field)))
  assert.deepEqual(root.querySelectorAll('details[data-wsp-group="advanced"] [data-wsp-json-list] [data-wsp-item]').map(node => node.getAttribute('data-wsp-item')), ['platformBackends', 'cliAdapters'], 'the raw JSON of the order and the CLIs moved to Advanced')
  assert.deepEqual(root.querySelectorAll('[data-wsp-rubrics] [data-wsp-item]').map(node => node.getAttribute('data-wsp-item')), [...BUILTIN_RUBRIC_IDS])
  assert.equal(root.querySelectorAll('textarea').length, 1, 'the only text box on the closed page is the text view')
})

test('the status summary shows the chain a search tries: DeepSeek leads once its key is stored, sources.disabled removes it, a customised engines list is left alone', async () => {
  const chain = (root: ReturnType<typeof parse>) => root.querySelector('[data-wsp-chain]')!.querySelectorAll('code').map(node => node.text)
  const none = await page('en')
  assert.deepEqual(chain(none.root), ['seam', 'exa', 'ddg'], 'the harness engines are seam, exa, ddg and a custom list is shown as it is')
  const withKey = await page('en', { engines: ['ddg', 'bing', 'exa', 'seam', 'jina'] }, { DEEPSEEK_API_KEY: 'x' })
  assert.deepEqual(chain(withKey.root), ['deepseek', 'ddg', 'bing', 'exa', 'seam', 'jina'])
  assert.match(withKey.root.querySelector('[data-wsp-summary]')!.text, /DeepSeek Search \/ Fetch · Common · ready/)
  const disabled = await page('en', { engines: ['ddg', 'bing', 'exa', 'seam', 'jina'], sources: { disabled: ['deepseek'] } }, { DEEPSEEK_API_KEY: 'x' })
  assert.deepEqual(chain(disabled.root), ['ddg', 'bing', 'exa', 'seam', 'jina'])
  const own = await page('en', { engines: ['bing', 'ddg'] }, { DEEPSEEK_API_KEY: 'x' })
  assert.deepEqual(chain(own.root), ['bing', 'ddg'])
  const summary = (await page('zh', {}, { DEEPSEEK_API_KEY: 'x' })).root.querySelector('[data-wsp-summary]')!.text
  assert.match(summary, /已配置 Key 的来源 1\/\d+/)
  assert.match(summary, /常用/)
})

test('the groups hold the fields the milestone names, and enum options are the schema values', async () => {
  const { root, formsRoot } = await page('en', { registerProvider: true })
  const within = (group: string, field: string) => root.querySelector(`details[data-wsp-group="${group}"] [data-wsp-field="${field}"]`)
  for (const field of ['searchMaxResults', 'parallelEngines', 'toolSurface', 'allowProxyFakeIp', 'deepseekFetch']) assert.ok(within('common', field), field)
  assert.equal(within('common', 'engines'), null, 'the engine list is edited in "Search order" now')
  assert.ok(within('order', 'engines'), 'engines')
  for (const field of ['evidence.sourcePolicy', 'sources.priority', 'sources.disabled', 'openalexMailto']) assert.ok(within('sources', field), field)
  for (const field of ['fetchDefaultChars', 'exaContentsPerUrlChars', 'exaContentsTotalChars', 'evidence.autoProviders', 'evidence.maxRounds', 'evidence.maxQueries']) assert.ok(within('reading', field), field)
  for (const field of ['evidence.judge.mode', 'evidence.hybridBorderline', 'evidence.judge.provider', 'evidence.maxJevQuestions', 'evidence.judge.allowLlm', 'evidence.coverage.mode', 'evidence.coverage.provider', 'evidence.coverage.thresholds.weak', 'evidence.coverage.thresholds.covered', 'evidence.budget.perSearchInputTokens', 'evidence.budget.dailyInputTokens', 'evidence.budget.timezone']) assert.ok(within('judge', field), field)
  for (const field of ['registerProvider', 'providerId', 'provider.evidence', 'provider.deadlineMs']) assert.ok(within('route', field), field)
  for (const field of ['enableCliBackends', 'opencliEnabled', 'agentReachEnabled']) assert.ok(within('runtime', field), field)
  for (const field of ['timeoutMs', 'ttlSeconds', 'memoryCacheEntries', 'dbPath', 'verbose']) assert.ok(within('network', field), field)
  for (const field of ['rrfConstant', 'freshnessBoost', 'freshnessDays', 'authorityBoost', 'authorityDomains']) assert.ok(within('ranking', field), field)
  const options = (id: string) => root.querySelectorAll(`select[id="web-search-pro-${id}"] option`).map(option => option.getAttribute('value'))
  assert.deepEqual(options('toolSurface'), ['indexed', 'flat'])
  assert.deepEqual(options('provider.evidence'), ['auto', 'off'])
  assert.deepEqual(options('evidence.judge.mode'), ['off', 'shadow', 'control', 'hybrid'])
  assert.deepEqual(options('evidence.coverage.mode'), ['off', 'shadow', 'control'])
  assert.deepEqual(options('evidence.sourcePolicy'), ['default', 'anonymous-only'])
  assert.deepEqual(options('evidence.judge.provider'), ['', 'bocha-jev', 'typesafe-jev', 'laya-local', 'jina-rerank', 'cohere-rerank'])
  // A source dialog holds, in this order: key reference, write-only key, endpoint, extras, budget.
  const fieldsIn = (id: string) => formsRoot.querySelectorAll(`[data-form="source"][data-id="${id}"] [data-wsp-field]`).map(node => node.getAttribute('data-wsp-field'))
  for (const def of SOURCE_DEFS) assert.deepEqual(fieldsIn(def.id), sourceFields(def), def.id)
})

test('the route help shows the profile patch for the configured provider id, and the sources group points at sources.status', async () => {
  const { root } = await page('zh', { providerId: 'my-search' })
  const help = root.querySelector('[data-wsp-route-help] pre')!.text
  assert.equal(help, "- id: web\n  name: '@deepseek-ai/dsh-web'\n  config:\n    searchProvider: my-search\n    fetchProvider: my-search")
  assert.match(root.querySelector('[data-wsp-status-line]')!.text, /web_call sources\.status/)
  assert.deepEqual(root.querySelectorAll('[data-wsp-anonymous] tbody tr').map(row => row.querySelector('code')!.text), ANONYMOUS_SOURCES.map(source => source.id))
})

test('stored problems and warnings are shown inline, with the server wording, and in the notices dialog count', async () => {
  const { root, formsRoot } = await page('en', { evidence: { judge: { provider: 'ghost' }, jevMode: 'shadow', rubrics: { 'gate.relevance': { version: 'v2', instructions: 'x {nope} {need} {candidate}' } } } })
  assert.match(root.querySelector('details[data-wsp-group="judge"] [data-wsp-field="evidence.judge.provider"]')!.text, /provider "ghost" is not defined/)
  assert.match(formsRoot.querySelector('[data-wsp-rubric="gate.relevance"] [data-wsp-rubric-problems]')!.text, /unknown variable \{nope\}/)
  assert.ok(formsRoot.querySelector('[data-wsp-rubric="gate.relevance"]')!.text.includes('Restore default'), 'an override can be restored')
  assert.ok(Number(root.querySelector('[data-wsp-warnings-count]')!.getAttribute('data-wsp-warnings-count')) >= 2, 'the summary counts both')
})

test('no secret value reaches the page', async () => {
  const { html } = await page('en', { exaApiKey: 'sk-literal-exa', keyedSources: { tavily: { apiKey: 'tvly-literal', apiKeyEnv: 'T_ENV' } }, evidence: { judge: { providers: { mine: { protocol: 'systemone', baseUrl: 'https://j.example.com', model: 'm', keyRef: 'MY_KEY' } } } } }, { DEEPSEEK_API_KEY: 'stored-secret-value' })
  assert.doesNotMatch(html, /sk-literal-exa|tvly-literal|stored-secret-value/)
  assert.match(html, /MY_KEY/, 'the keyRef name is shown')
  assert.match(html, /T_ENV/)
})

test('the summary view is the one-line description', () => {
  const { controller } = harness()
  assert.equal(renderCard!(controller.snapshot(), 'zh', 'summary').html, zh.description)
  controller.dispose()
})

/** Hints are one short line; the longer explanation sits behind the `?` (a `Help` entry) or in a note. */
const LONG_HINT_OK = new Set(['sourcesListHint', 'jsonDialogHint', 'twitterGroupHint', 'anonymousHint', 'keyedEnvHint', 'keyedBaseUrlHint', 'credentialWriteOnlyHint', 'credentialReadOnlyHint', 'textViewHint'])

test('both dictionaries have the same keys, every value is non-empty, hints are one short line, and the card asks for no key outside them', async () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  for (const [lang, dictionary] of [['zh', zh], ['en', en]] as const) {
    for (const [key, value] of Object.entries(dictionary)) if (key !== 'unitCount') assert.ok(value.trim().length > 0, `${lang}.${key} is empty`)
    for (const [key, value] of Object.entries(dictionary)) {
      if (key.endsWith('Hint') && !LONG_HINT_OK.has(key)) assert.ok(value.length <= (lang === 'zh' ? 40 : 80), `${lang}.${key} is ${value.length} characters: move the detail to ${key.replace(/Hint$/, 'Help')}`)
      if (key.endsWith('Help')) assert.ok(value.length <= 480, `${lang}.${key} is ${value.length} characters`)
    }
    assert.deepEqual((await page(lang, { registerProvider: true })).missingKeys, [])
  }
  // Rubric editing open with problems still only asks for dictionary keys.
  const { controller } = harness()
  controller.startRubric('score.support')
  controller.editRubric('score.support', 'instructions', 'broken {x}')
  for (const lang of ['zh', 'en'] as const) assert.deepEqual(renderForms!(controller.snapshot(), lang).missingKeys, [])
  controller.dispose()
})

test('the anonymous source table is pinned to the provider registry', () => {
  const descriptors = new Map(builtinAdapters().map(adapter => [adapter.descriptor.aliases[0]!, adapter.descriptor]))
  for (const source of ANONYMOUS_SOURCES) {
    const descriptor = descriptors.get(source.id)
    assert.ok(descriptor, `${source.id} is a registered source`)
    const needsKey = descriptor.requirements.some(requirement => requirement.kind !== 'key' ? requirement.kind === 'cli' || requirement.kind === 'browser' : !requirement.optional)
    assert.equal(needsKey, false, `${source.id} runs without a key, a CLI or the browser`)
    assert.ok(source.use in zh && source.use in en)
  }
})

test('the sources list is pinned to the provider registry: ids, tiers, the common mark, key variables, and every keyed source is listed', () => {
  const descriptors = new Map(builtinAdapters().map(adapter => [adapter.descriptor.aliases[0]!, adapter.descriptor]))
  for (const def of SOURCE_DEFS) {
    const descriptor = descriptors.get(def.id)
    assert.ok(descriptor, `${def.id} is a registered source`)
    if (!['github', 'searxng', 'exa'].includes(def.id)) assert.equal(costTierOf(descriptor), def.tier, `${def.id} tier`)
    assert.equal(Boolean(descriptor.common), Boolean(def.common), `${def.id} common`)
    if (def.credential) assert.ok((CREDENTIAL_IDS as readonly string[]).includes(def.credential), def.credential)
    const key = descriptor.requirements.find(requirement => requirement.kind === 'key')
    if (key?.env && def.defaultEnv) assert.ok(key.env.includes(def.defaultEnv), `${def.id} default variable`)
  }
  for (const id of KEYED_SOURCE_IDS) assert.ok(SOURCE_DEFS.some(def => def.id === id), `${id} has a row`)
  assert.deepEqual(SOURCE_DEFS.filter(def => def.common).map(def => def.id), ['deepseek'])
})


// ── own platforms (自有平台) ─────────────────────────────────────────────────────────────────────────────────────────

const ROW: PlatformRow = { id: 'wiki', name: 'Company wiki', summary: 'Internal design docs', loginState: 'ready', rateDecided: true, awaitingDirection: false, missing: [], entryCount: 1, version: 4, updatedAt: '2026-12-03T09:00:00.000Z' }
const WAITING: PlatformRow = { id: 'jira', name: 'Jira', summary: 'Tickets', loginState: 'unbound', rateDecided: false, awaitingDirection: true, missing: ['find', 'traffic'], entryCount: 0, version: 1, updatedAt: '2026-12-03T08:00:00.000Z' }
const DETAIL: PlatformDetail = {
  ...ROW, domains: ['wiki.corp', 'sso.corp'], authProfile: 'corp', loginUrl: 'https://sso.corp/login',
  direction: { find: 'Design docs\nabout deployment', paths: 'Spaces ENG and OPS', login: 'SSO; lasts a day', traffic: 'At most 30 a minute' },
  rate: { concurrency: 2, minGapMs: 500 }, loginRules: { checkUrl: 'https://wiki.corp/profile', loggedOutMarker: 'Sign in' },
  sections: [
    { id: 'paths', title: 'Paths', text: 'Spaces:\n- ENG\n- OPS' }, { id: 'search', title: 'How to search', text: 'x'.repeat(400) }, { id: 'login', title: 'Login', text: '' },
    { id: 'rate', title: 'Rate', text: '' }, { id: 'notes', title: 'Notes', text: '' }, { id: 'open', title: 'Open questions', text: '' },
  ],
  entries: [{ name: 'pages', kind: 'html', url: 'https://wiki.corp/search?q={query}', item: '.result', title: 'h3', link: 'a' }],
  rateLimit: { at: '2026-12-03T08:30:00.000Z', status: 429, backoffMs: 30_000, until: '2026-12-03T08:30:30.000Z' },
  history: [{ version: 4, at: '2026-12-03T09:00:00.000Z', note: 'card: direction' }, { version: 3, at: '2026-12-03T08:50:00.000Z', note: 'entry pages' }, { version: 2, at: '2026-12-03T08:40:00.000Z' }],
}

/** The card with the platforms the plugin would have reported; `controller` stays the real one so everything else is as on a Host. */
async function platformsPage(lang: 'zh' | 'en', platforms: { list?: PlatformRow[]; details?: Record<string, PlatformDetail>; error?: string; failed?: boolean }) {
  const { controller } = harness()
  const snapshot = controller.snapshot()
  const state = { ...snapshot, server: { ...snapshot.server, platforms: { loading: false, failed: platforms.failed ?? false, busy: false, details: {}, ...platforms } } }
  const card = renderCard!(state, lang)
  const parts = renderPlatformParts!(state, lang, DETAIL)
  controller.dispose()
  const group = parse(card.html).querySelector('[data-wsp-group="platforms"]')!
  return { card, group, parts: parse(parts.html), missingKeys: [...card.missingKeys, ...parts.missingKeys] }
}

test('own platforms, nothing connected yet: the group says the agent creates them and points to the docs page', async () => {
  for (const lang of ['zh', 'en'] as const) {
    const { group, missingKeys } = await platformsPage(lang, { list: [] })
    assert.ok(group, 'the group is there, closed')
    assert.equal(group.hasAttribute('open'), false)
    assert.equal(group.querySelectorAll('[data-wsp-platform]').length, 0)
    const empty = group.querySelector('[data-wsp-platforms-empty]')!
    assert.ok(empty, lang)
    assert.match(empty.text, /docs\/guide\/own-platforms\.md/)
    assert.match(empty.text, lang === 'zh' ? /它会创建/ : /agent creates/)
    assert.equal(group.querySelectorAll('summary > span:last-child [data-tag]').length, 0, 'no count badge without platforms')
    assert.deepEqual(missingKeys, [])
  }
  const unread = await platformsPage('en', { failed: true })
  assert.ok(unread.group.querySelector('[data-wsp-platforms-unavailable]'), 'without the channel the group says it cannot read them')
})

test('own platforms, one waiting for direction points and one ready: the list row carries login light, rate, entries and the missing points', async () => {
  for (const lang of ['zh', 'en'] as const) {
    const { group, missingKeys } = await platformsPage(lang, { list: [ROW, WAITING] })
    const rows = group.querySelectorAll('[data-wsp-platform]')
    assert.deepEqual(rows.map(row => row.getAttribute('data-wsp-platform')), ['wiki', 'jira'])
    const [wiki, jira] = rows as [typeof rows[number], typeof rows[number]]
    const words = lang === 'zh'
      ? { ready: '可用', unbound: '未绑定登录文件', rate: '限速已定', noRate: '限速未定', entries: '入口 1', waiting: '等待方向要点：缺 找什么、承受的访问量' }
      : { ready: 'Ready', unbound: 'No login file', rate: 'Rate set', noRate: 'Rate not set', entries: '1 entries', waiting: 'Waiting for direction points: missing What to find, Traffic it tolerates' }
    for (const text of [words.ready, words.rate, words.entries, 'Company wiki', 'wiki', 'Internal design docs']) assert.ok(wiki.text.includes(text), `${lang}: wiki row has ${text}`)
    assert.equal(wiki.querySelectorAll('[data-tag="warning"]').length, 0, 'a ready platform has no waiting badge')
    for (const text of [words.unbound, words.noRate, words.waiting]) assert.ok(jira.text.includes(text), `${lang}: jira row has ${text}`)
    assert.equal(wiki.querySelector('[data-tag="success"]')!.text, words.ready, 'the login light is a success tone')
    assert.equal(wiki.hasAttribute('open'), false, 'rows start closed')
    assert.ok(jira.querySelector('[data-wsp-platform-detail]') === null, 'a closed, not yet read row holds no detail')
    assert.ok(group.querySelector('summary')!.text.length > 0)
    assert.match(group.querySelector('summary')!.text, lang === 'zh' ? /1 个等待方向要点/ : /1 waiting for direction/)
    assert.deepEqual(missingKeys, [])
  }
})

test('own platforms, a ready platform opened: direction points, guide text with its line breaks (long ones folded), entries, login rules, last rate limit and history with a revert for every older version', async () => {
  for (const lang of ['zh', 'en'] as const) {
    const { group, parts, missingKeys } = await platformsPage(lang, { list: [ROW], details: { wiki: DETAIL } })
    assert.ok(group.querySelector('[data-wsp-platform="wiki"] [data-wsp-platform-detail="wiki"]'), 'the opened row shows the detail the plugin sent')
    const body = parts.querySelector('[data-part="body"]')!
    assert.deepEqual(body.querySelectorAll('[data-wsp-point]').map(node => node.getAttribute('data-wsp-point')), ['find', 'paths', 'login', 'traffic'])
    assert.equal(body.querySelector('[data-wsp-point="find"] p')!.text, 'Design docs\nabout deployment', 'line breaks are kept in the text')
    assert.equal(body.querySelector('[data-wsp-awaiting]'), null)
    assert.match(body.querySelector('[data-wsp-rate]')!.text, lang === 'zh' ? /同时 2 个 · 最小间隔 500 毫秒/ : /2 at once · at least 500 ms apart/)
    const sections = body.querySelectorAll('[data-wsp-section]')
    assert.equal(sections.length, 6)
    assert.equal(sections[0]!.querySelector('.wsp-plain')!.text, 'Spaces:\n- ENG\n- OPS', 'a short section is shown whole')
    assert.equal(sections[1]!.querySelectorAll('[data-wsp-fold]').length, 1, 'a long section is folded')
    assert.ok(sections[1]!.text.includes('x'.repeat(400)), 'and keeps its whole text')
    assert.match(sections[2]!.text, lang === 'zh' ? /（还没写）/ : /\(not written yet\)/)
    assert.deepEqual(body.querySelectorAll('[data-wsp-entry]').map(node => node.getAttribute('data-wsp-entry')), ['pages'])
    assert.ok(body.querySelector('[data-wsp-entry="pages"]')!.text.includes('item=.result'))
    assert.ok(body.querySelector('[data-wsp-login-rules]')!.text.includes('https://wiki.corp/profile'))
    assert.match(body.querySelector('[data-wsp-rate-limit]')!.text, /429/)
    const versions = body.querySelectorAll('[data-wsp-version]')
    assert.deepEqual(versions.map(node => node.getAttribute('data-wsp-version')), ['4', '3', '2'], 'newest first')
    assert.ok(versions[0]!.text.includes('card: direction'), 'the note tells the change came from the card')
    assert.equal(versions[0]!.querySelectorAll('[data-wsp-item], button').length, 0, 'the current version has no revert button')
    assert.deepEqual(versions.slice(1).map(node => node.querySelectorAll('button').length), [1, 1])
    assert.equal(body.querySelectorAll('button').filter(button => button.text === (lang === 'zh' ? '回退到此版' : 'Go back to this version')).length, 2)
    assert.equal(body.querySelectorAll('button').filter(button => button.text === (lang === 'zh' ? '删除平台' : 'Delete platform')).length, 1)
    assert.equal(body.querySelectorAll('button').filter(button => button.text === (lang === 'zh' ? '编辑' : 'Edit')).length, 2, 'direction and rate are the two things the user edits')
    // The forms: four required boxes, three optional ones that may stay empty; the confirmation names the consequence.
    const direction = parts.querySelector('[data-part="direction"]')!
    assert.equal(direction.querySelectorAll('textarea').length, 4)
    assert.equal(direction.querySelectorAll('textarea[aria-invalid]').length, 0)
    assert.equal(direction.querySelector('textarea')!.text, 'Design docs\nabout deployment')
    assert.deepEqual(parts.querySelectorAll('[data-part="rate"] input').map(input => input.getAttribute('value')), ['2', '500', ''])
    assert.deepEqual(parts.querySelectorAll('[data-part="rate"] input').map(input => input.getAttribute('placeholder')), lang === 'zh' ? ['未定', '未定', '未定'] : ['not set', 'not set', 'not set'])
    assert.match(parts.querySelector('[data-wsp-confirm]')!.text, lang === 'zh' ? /不能撤销/ : /cannot be undone/)
    assert.deepEqual(missingKeys, [])
  }
  // A platform that still waits: the notice and four empty points, and the form marks all four as required without calling an empty box invalid before anyone typed.
  const waiting = { ...DETAIL, ...WAITING, direction: { find: '', paths: 'Spaces', login: '', traffic: '' }, history: [] }
  const { controller } = harness()
  const parts = parse(renderPlatformParts!(controller.snapshot(), 'en', waiting).html)
  controller.dispose()
  assert.ok(parts.querySelector('[data-wsp-awaiting]'))
  assert.equal(parts.querySelectorAll('[data-part="body"] [data-wsp-point] span').filter(node => node.text === '(not set)').length, 3)
  assert.equal(parts.querySelectorAll('[data-part="direction"] textarea[aria-invalid]').length, 0)
  assert.equal(parts.querySelectorAll('[data-part="direction"] textarea[aria-required]').length, 4)
  assert.ok(parts.querySelector('[data-part="direction"]')!.text.includes('Required.'))
})
test('DSH 0.3.0 follow-ups in the summary: the live-sync mark, DeepSeek ready on the host credential, and an install with a progress bar or its outcome', async () => {
  const { controller } = harness(undefined, {})
  await controller.refreshCredentials()
  const base = controller.snapshot()
  controller.dispose()
  const now = Date.now()
  const state = {
    ...base,
    server: {
      ...base.server, live: true, available: true,
      status: {
        sources: { deepseek: { available: true, confidence: 1, credentialSource: 'DSH host (ctx.deepseekAuth): DeepSeek account sign-in' } }, legs: {},
        operations: [
          { id: 'install-1', kind: 'install', label: 'yt-dlp (uv)', startedAt: now - 30_000, timeoutMs: 180_000 },
          { id: 'install-2', kind: 'install', label: 'bili (pipx)', startedAt: now - 90_000, timeoutMs: 180_000, endedAt: now - 5_000, outcome: 'failed', detail: 'exit 1' },
        ],
      },
    },
  }
  for (const lang of ['zh', 'en'] as const) {
    const { html, missingKeys } = renderCard!(state, lang)
    assert.deepEqual(missingKeys, [])
    const doc = parse(html)
    assert.ok(doc.querySelector('[data-wsp-live-sync]'), 'live mark')
    const bar = doc.querySelector('[data-wsp-progress="install"] [role="progressbar"]')!
    assert.ok(bar, 'a running install has a progress bar')
    assert.equal(bar.getAttribute('aria-valuenow'), '17', '30 s of a 180 s budget')
    assert.match(doc.querySelector('[data-wsp-progress="install"]')!.text, lang === 'zh' ? /正在安装 yt-dlp \(uv\) · 已用 30 秒，最长约 180 秒/ : /Installing yt-dlp \(uv\) · 30s so far, at most about 180s/)
    assert.match(doc.querySelector('[data-wsp-op-done="failed"]')!.text, /bili \(pipx\).*exit 1/)
    assert.match(doc.querySelector('[data-wsp-summary]')!.text, lang === 'zh' ? /已就绪（用 DSH 的 DeepSeek 登录或 Key）/ : /ready \(DeepSeek sign-in or key from DSH\)/)
  }
})
