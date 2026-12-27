import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ScopeStub } from './settings-harness.ts'
import { createHandler } from '../src/rpc.ts'
import { platformsEndpoint } from '../src/rpc-platforms.ts'
import { RPC_CHANNEL, type PlatformDetail, type PlatformsList, type PlatformsRemoved } from '../src/rpc-types.ts'
import { Store } from '../src/store.ts'
import { OwnPlatforms } from '../src/own/platforms.ts'
import { WebSearchSettingsController } from '../src/client/form.ts'
import { bootPlugin, type PluginHarness } from './plugin-harness.ts'

const POINTS = { find: 'Design docs about deployment', paths: 'Spaces ENG and OPS', login: 'SSO; one login lasts a day', traffic: 'No more than 30 requests a minute' }
const OPEN = { id: 'wiki', name: 'Company wiki', summary: 'Internal design docs', domains: ['wiki.corp'] }

const call = async (h: PluginHarness, endpoint: string, payload: unknown = {}): Promise<any> => h.rpc.get(RPC_CHANNEL)(endpoint, payload)
const history = async (h: PluginHarness, id = 'wiki'): Promise<{ version: number; note?: string }[]> => (await h.run('platforms.guide', { id })).history

async function withPlatform(body: (h: PluginHarness) => Promise<void>, direction = false): Promise<void> {
  const h = bootPlugin()
  try {
    await h.run('platforms.create', OPEN)
    if (direction) await h.run('platforms.direction', { id: 'wiki', ...POINTS })
    await body(h)
  } finally { h.cleanup() }
}

test('platforms.list and platforms.detail: a platform that waits for direction says which points are missing; a ready one carries its points, rate, entries and history', async () => {
  await withPlatform(async h => {
    const first = (await call(h, 'platforms.list')).value as PlatformsList
    assert.deepEqual(first.platforms.map(row => [row.id, row.awaitingDirection, row.missing, row.rateDecided, row.entryCount, row.loginState, row.version]), [['wiki', true, ['find', 'paths', 'login', 'traffic'], false, 0, 'unbound', 1]])
    await h.run('platforms.direction', { id: 'wiki', ...POINTS })
    await h.run('platforms.rate', { id: 'wiki', concurrency: 2, minGapMs: 500 })
    await h.run('platforms.note', { id: 'wiki', section: 'paths', text: 'Spaces: ENG, OPS', mode: 'replace' })
    await h.run('platforms.entry', { id: 'wiki', name: 'pages', kind: 'html', url: 'https://wiki.corp/search?q={query}', item: '.result', title: 'h3', link: 'a' })
    const detail = (await call(h, 'platforms.detail', { id: 'wiki' })).value as PlatformDetail
    assert.deepEqual(detail.direction, POINTS)
    assert.deepEqual([detail.awaitingDirection, detail.missing, detail.rateDecided, detail.rate, detail.entryCount], [false, [], true, { concurrency: 2, minGapMs: 500 }, 1])
    assert.deepEqual(detail.entries.map(entry => [entry.name, entry.kind, entry.item]), [['pages', 'html', '.result']])
    assert.equal(detail.sections.find(section => section.id === 'paths')!.text, 'Spaces: ENG, OPS')
    assert.ok(!detail.sections.some(section => section.id === 'direction'), 'the direction points are their own field')
    assert.deepEqual(detail.history.map(entry => entry.version), [5, 4, 3, 2, 1], 'newest first')
    assert.equal((await call(h, 'platforms.detail', { id: 'nope' })).error.code, 'not-found')
    assert.equal((await call(h, 'platforms.detail', {})).ok, false)
  })
})

test('platforms.setDirection: all four points are required like platforms.direction; a refused edit stores nothing; an accepted one is a version noted card: direction', async () => {
  await withPlatform(async h => {
    for (const missing of ['find', 'paths', 'login', 'traffic']) {
      const answer = await call(h, 'platforms.setDirection', { id: 'wiki', ...POINTS, [missing]: '   ' })
      assert.equal(answer.ok, false, missing)
      assert.match(answer.error.message, new RegExp(missing + ' is required'))
    }
    assert.equal((await call(h, 'platforms.setDirection', { id: 'wiki', ...POINTS, find: 'x'.repeat(2001) })).ok, false, 'over the limit')
    assert.equal((await call(h, 'platforms.setDirection', { id: 'nope', ...POINTS })).error.code, 'not-found')
    assert.equal((await history(h)).length, 1, 'nothing was stored by the refused edits')
    const done = await call(h, 'platforms.setDirection', { id: 'wiki', ...POINTS })
    assert.equal(done.ok, true)
    assert.deepEqual([done.value.direction, done.value.awaitingDirection, done.value.version], [POINTS, false, 2])
    assert.deepEqual((await history(h)).map(entry => [entry.version, entry.note]), [[2, 'card: direction'], [1, 'created']], 'the agent sees the user changed it')
    // The agent's own write keeps its plain note, and a second card edit replaces the answers.
    await h.run('platforms.direction', { id: 'wiki', ...POINTS, traffic: 'Ten a minute' })
    await call(h, 'platforms.setDirection', { id: 'wiki', ...POINTS, traffic: 'Twenty a minute' })
    assert.deepEqual((await history(h)).map(entry => entry.note), ['card: direction', 'direction', 'card: direction', 'created'])
    assert.match((await h.run('platforms.guide', { id: 'wiki' })).sections.find((section: any) => section.id === 'direction').text, /Twenty a minute/)
  })
})

test('platforms.setRate: the same bounds as platforms.rate; null or absent means undecided and all three may be cleared; versions are noted card:', async () => {
  await withPlatform(async h => {
    for (const bad of [{ concurrency: 0 }, { concurrency: 17 }, { concurrency: 1.5 }, { minGapMs: -1 }, { minGapMs: 3_600_001 }, { perMinute: 0 }, { perMinute: 6001 }, { perMinute: '5' }]) {
      const answer = await call(h, 'platforms.setRate', { id: 'wiki', ...bad })
      assert.equal(answer.ok, false, JSON.stringify(bad))
      assert.match(answer.error.message, /must be a whole number from/)
    }
    assert.equal((await history(h)).length, 1)
    const set = await call(h, 'platforms.setRate', { id: 'wiki', concurrency: 2, minGapMs: 0, perMinute: 60 })
    assert.deepEqual([set.ok, set.value.rate, set.value.rateDecided], [true, { concurrency: 2, minGapMs: 0, perMinute: 60 }, true])
    // The form sends all three: a field left empty becomes undecided again (platforms.rate alone could never unset one).
    const part = await call(h, 'platforms.setRate', { id: 'wiki', concurrency: 1, minGapMs: null, perMinute: null })
    assert.deepEqual(part.value.rate, { concurrency: 1 })
    const cleared = await call(h, 'platforms.setRate', { id: 'wiki', concurrency: null, minGapMs: null, perMinute: null })
    assert.deepEqual([cleared.ok, cleared.value.rate, cleared.value.rateDecided], [true, {}, false])
    assert.deepEqual((await history(h)).map(entry => entry.note), ['card: rate cleared', 'card: rate concurrency', 'card: rate concurrency, minGapMs, perMinute', 'created'])
  })
})

test('platforms.revert: a new version that copies the old one, noted card:; an unknown version, a non-number and an unknown platform are refused', async () => {
  await withPlatform(async h => {
    await h.run('platforms.direction', { id: 'wiki', ...POINTS })
    await h.run('platforms.rate', { id: 'wiki', concurrency: 3 })
    assert.equal((await call(h, 'platforms.revert', { id: 'wiki', version: 9 })).ok, false)
    assert.match((await call(h, 'platforms.revert', { id: 'wiki', version: 9 })).error.message, /no version 9/)
    for (const version of [undefined, '1', 0, 1.5]) assert.equal((await call(h, 'platforms.revert', { id: 'wiki', version })).ok, false, String(version))
    assert.equal((await call(h, 'platforms.revert', { id: 'nope', version: 1 })).error.code, 'not-found')
    assert.equal((await history(h)).length, 3, 'nothing stored by the refusals')
    const back = await call(h, 'platforms.revert', { id: 'wiki', version: 2 })
    assert.equal(back.ok, true)
    assert.deepEqual([back.value.version, back.value.rateDecided, back.value.awaitingDirection], [4, false, false])
    assert.deepEqual((await history(h)).map(entry => entry.note), ['card: reverted to version 2', 'rate concurrency', 'direction', 'created'])
    const toStart = await call(h, 'platforms.revert', { id: 'wiki', version: 1 })
    assert.deepEqual([toStart.value.awaitingDirection, toStart.value.version], [true, 5])
  })
})

test('platforms.remove: confirms with the list as it is afterwards; removing nothing is not an error; a bad id is refused', async () => {
  await withPlatform(async h => {
    await h.run('platforms.create', { ...OPEN, id: 'second', name: 'Second' })
    const bad = await call(h, 'platforms.remove', { id: 'Not An Id' })
    assert.equal(bad.ok, false)
    const gone = (await call(h, 'platforms.remove', { id: 'wiki' })).value as PlatformsRemoved
    assert.deepEqual([gone.removed, gone.platforms.map(row => row.id)], [true, ['second']])
    assert.equal((await call(h, 'platforms.detail', { id: 'wiki' })).error.code, 'not-found')
    assert.equal((await h.run('platforms.list')).platforms.length, 1, 'the actions see the same store')
    const again = (await call(h, 'platforms.remove', { id: 'wiki' })).value as PlatformsRemoved
    assert.equal(again.removed, false)
  })
})

test('the card endpoints sync the router after a revert or a remove (as the actions do), and are not-found without a store; a bad payload never throws', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsp-card-'))
  const store = new Store(path.join(dir, 'store.db'))
  try {
    let syncs = 0
    const services = { store, syncPlatforms: () => { syncs += 1 } }
    new OwnPlatforms(store).create(OPEN)
    assert.equal(platformsEndpoint('platforms.setDirection', { id: 'wiki', ...POINTS }, services).ok, true)
    assert.equal(syncs, 0, 'direction and rate change nothing the router holds')
    assert.equal(platformsEndpoint('platforms.revert', { id: 'wiki', version: 1 }, services).ok, true)
    assert.equal(syncs, 1)
    assert.equal(platformsEndpoint('platforms.remove', { id: 'wiki' }, services).ok, true)
    assert.equal(syncs, 2)
    assert.equal(platformsEndpoint('platforms.nope', {}, services).ok, false)
    const bare = createHandler({ router: { providerReport: async () => [] } as never, dynamic: () => ({}) as never })
    return bare('platforms.list', {}).then(answer => {
      assert.deepEqual(answer, { ok: false, error: { code: 'not-found', message: 'own platforms are not available', details: {} } })
      return bare('platforms.setRate', null)
    }).then(answer => assert.equal(answer.ok, false))
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})

/** The card's controller wired to the plugin's real handler, the way the Host's connection would carry the calls. */
function cardOn(h: PluginHarness) {
  const handler = h.rpc.get(RPC_CHANNEL)
  const calls: string[] = []
  const rpc = { call: async (_channel: string, endpoint: string, payload: unknown) => { calls.push(endpoint); return handler(endpoint, payload) } }
  const ctx = { remote: { credentials: { describe: async () => ({ ok: true, value: {} }), set: async () => ({ ok: true, value: {} }) } }, get: (name: string) => (name === 'connection' ? { rpc } : name === 'remote:credentials' || name === 'remote.credentials' ? (ctx as unknown as { remote: { credentials: unknown } }).remote.credentials : undefined) }
  return { controller: new WebSearchSettingsController(new ScopeStub({ engines: ['ddg'] }), ctx as never), calls }
}

test('the card controller reads the platforms when it opens, loads one on demand, and shows a write\'s result or the plugin\'s refusal', async () => {
  await withPlatform(async h => {
    const { controller, calls } = cardOn(h)
    try {
      await controller.refreshPlatforms()
      assert.deepEqual(controller.snapshot().server.platforms.list?.map(row => [row.id, row.awaitingDirection]), [['wiki', true]])
      assert.deepEqual(controller.snapshot().server.platforms.details, {}, 'nothing is opened yet')
      await controller.loadPlatform('wiki')
      assert.equal(controller.snapshot().server.platforms.details.wiki!.version, 1)
      // A refusal: the message of the action's own check, the dialog shows it, the group does not repeat it, nothing was stored.
      const refused = await controller.writePlatform('platforms.setDirection', { id: 'wiki', ...POINTS, traffic: '' })
      assert.equal(refused.ok, false)
      assert.match((refused as { message: string }).message, /traffic is required/)
      assert.equal(controller.snapshot().server.platforms.error, undefined)
      assert.equal(controller.snapshot().server.platforms.busy, false)
      assert.equal((await history(h)).length, 1)
      // Accepted: the opened detail and the list row follow, the error is gone.
      assert.deepEqual(await controller.writePlatform('platforms.setDirection', { id: 'wiki', ...POINTS }), { ok: true })
      const state = controller.snapshot().server.platforms
      assert.equal(state.error, undefined)
      assert.deepEqual([state.details.wiki!.version, state.details.wiki!.awaitingDirection, state.list![0]!.awaitingDirection, state.list![0]!.version], [2, false, false, 2])
      assert.deepEqual(await controller.writePlatform('platforms.setRate', { id: 'wiki', concurrency: 2, minGapMs: null, perMinute: null }), { ok: true })
      assert.deepEqual(controller.snapshot().server.platforms.details.wiki!.rate, { concurrency: 2 })
      assert.deepEqual(await controller.writePlatform('platforms.revert', { id: 'wiki', version: 2 }), { ok: true })
      assert.deepEqual(controller.snapshot().server.platforms.list!.map(row => [row.version, row.rateDecided]), [[4, false]])
      assert.deepEqual(await controller.writePlatform('platforms.remove', { id: 'wiki' }), { ok: true })
      assert.deepEqual([controller.snapshot().server.platforms.list, controller.snapshot().server.platforms.details], [[], {}])
      assert.ok(calls.includes('platforms.list') && calls.includes('platforms.detail'))
    } finally { controller.dispose() }
  })
  // A plugin without the channel: the card says the platforms cannot be read, and a write is a value.
  const bare = new WebSearchSettingsController(new ScopeStub({ engines: ['ddg'] }), { remote: { credentials: { describe: async () => ({ ok: true, value: {} }), set: async () => ({ ok: true, value: {} }) } } } as never)
  try {
    await bare.refreshPlatforms()
    assert.equal(bare.snapshot().server.platforms.failed, true)
    assert.deepEqual(await bare.writePlatform('platforms.remove', { id: 'x' }), { ok: false, message: 'unavailable' })
  } finally { bare.dispose() }
})
