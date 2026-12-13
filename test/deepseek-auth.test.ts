/**
 * DeepSeek Search / Fetch credentials: the DSH host's `ctx.deepseekAuth` (0.3.0) first, the plugin's own key second, and a host
 * without the service (0.2.x) works as before. The host service is a fake with the 0.3.0 shape (candidates / configured / resolve).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import dns from 'node:dns/promises'
import { SearchRouter } from '../src/router.ts'
import { resolveConfig } from '../src/config.ts'
import { Store } from '../src/store.ts'
import { describeCredentialSource, hostRequest, secretsOf } from '../src/deepseek-auth.ts'
import { fixture, reply, PUBLIC } from './keyed-harness.ts'

const KEY = 'sk-plugin-0123456789abcdef0123456789ab'
const HOST_KEY = 'sk-host-0123456789abcdef0123456789abcd'
const TOKEN = 'account-token-0123456789abcdef0123456789'

type Kind = 'api-key' | 'account'
interface FakeHost {
  kinds: Partial<Record<Kind, { origin?: string; configured: boolean }>>
  unresolved?: Kind
  requests: any[]
  rejected: number
}

/** A `ctx.deepseekAuth` with the 0.3.0 contract: kinds in `api-key, account` order, an absolute destination served only under the kind's origin. */
function fakeHost(host: FakeHost) {
  return {
    candidates(request: any) {
      host.requests.push(request)
      const out: any[] = []
      for (const kind of ['api-key', 'account'] as const) {
        if (!request.accepts.includes(kind)) continue
        if (host.unresolved === kind) { out.push({ kind, unresolved: 'connection', error: new Error('route settings are broken') }); continue }
        const k = host.kinds[kind]
        const origin = k?.origin ?? 'https://api.deepseek.com'
        let endpoint: string
        if ('path' in request.destination) endpoint = origin + request.destination.path
        else { if (new URL(request.destination.url).origin !== origin) continue; endpoint = request.destination.url }
        out.push({
          kind, endpoint,
          configured: async () => !!k?.configured,
          resolve: async () => k?.configured
            ? { kind, endpoint, headers: kind === 'account' ? { authorization: 'Bearer ' + TOKEN, 'x-client-platform': 'dsh' } : { authorization: 'Bearer ' + HOST_KEY }, ...kind === 'account' ? { reject: async () => { host.rejected++ } } : {} }
            : undefined,
        })
      }
      return out
    },
  }
}

function routerWith(host: FakeHost | undefined, over: Record<string, unknown> = {}, env: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsp-dsauth-'))
  const store = new Store(path.join(dir, 'store.db'))
  const saved = { DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY }
  delete process.env.DEEPSEEK_API_KEY
  Object.assign(process.env, env)
  const service = host ? fakeHost(host) : undefined
  const ctx = { get: (name: string) => (name === 'deepseekAuth' ? service : undefined) }
  const config = resolveConfig({ dbPath: path.join(dir, 'store.db'), allowProxyFakeIp: true, enableCliBackends: false, opencliEnabled: false, agentReachEnabled: false, ...over } as never)
  const router = new SearchRouter(ctx as never, config, store)
  return { router, store, cleanup: () => { if (saved.DEEPSEEK_API_KEY === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = saved.DEEPSEEK_API_KEY; store.close(); fs.rmSync(dir, { recursive: true, force: true }) } }
}

const newHost = (kinds: FakeHost['kinds'], unresolved?: Kind): FakeHost => ({ kinds, ...unresolved ? { unresolved } : {}, requests: [], rejected: 0 })
const deepseekOf = async (router: SearchRouter) => (await router.providerReport()).find(p => p.route === 'deepseek')!

function captureFetch(t: { mock: { method: typeof test.mock.method } }, respond: (url: string, headers: Record<string, string>) => Response) {
  t.mock.method(dns, 'lookup', PUBLIC)
  const calls: { url: string; headers: Record<string, string> }[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]))
    calls.push({ url: String(url), headers })
    return respond(String(url), headers)
  }) as typeof fetch
  return { calls, restore: () => { globalThis.fetch = real } }
}

test('request shape: both kinds, auto billing, a path under the deployment by default and an absolute URL for a custom base', () => {
  assert.deepEqual(hostRequest('/search', undefined, undefined), { consumer: 'web-search-pro', accepts: ['api-key', 'account'], billing: 'auto', destination: { path: '/v1/tools/search' } })
  assert.deepEqual(hostRequest('/fetch', 'https://gw.test/v1/tools/', 'deepseek-account').destination, { url: 'https://gw.test/v1/tools/fetch' })
  assert.equal(hostRequest('/fetch', undefined, 'deepseek-account').route, 'deepseek-account')
  assert.deepEqual(secretsOf({ authorization: 'Bearer ' + TOKEN, short: 'dsh' }), ['Bearer ' + TOKEN, TOKEN])
})

test('account sign-in only: DeepSeek is ready through the host, leads the default chain, and a search sends the account headers to the host endpoint', async t => {
  const host = newHost({ account: { configured: true } })
  const h = routerWith(host)
  const net = captureFetch(t, () => reply(200, fixture('deepseek-search.json').body))
  try {
    const ds = await deepseekOf(h.router)
    assert.deepEqual([ds.readiness.available, ds.readiness.credential, ds.readiness.credentialSource], [true, 'configured', describeCredentialSource('host-account')])
    const out = await h.router.search({ query: 'postgres logical replication', count: 3, fresh: true, multi: false, signal: undefined })
    assert.equal(out.engine, 'deepseek', 'the common source leads the default chain on the host credential')
    const sent = net.calls.find(c => c.url.includes('/v1/tools/search'))!
    assert.equal(sent.url, 'https://api.deepseek.com/v1/tools/search')
    assert.equal(sent.headers.authorization, 'Bearer ' + TOKEN)
    assert.equal(sent.headers['x-client-platform'], 'dsh', 'every header the host releases is sent')
    assert.match(JSON.stringify(out), /credential from the DSH host \(DSH host \(ctx\.deepseekAuth\): DeepSeek account sign-in\)/)
  } finally { net.restore(); h.cleanup() }
})

test('the host credential wins over the plugin key; without one the plugin key is used; a broken host route falls back with a note', async t => {
  const both = routerWith(newHost({ 'api-key': { configured: true } }), {}, { DEEPSEEK_API_KEY: KEY })
  try {
    const access = await both.router.deepseekAccess()
    assert.deepEqual([access?.credential.source, access?.credential.headers.authorization], ['host-api-key', 'Bearer ' + HOST_KEY])
  } finally { both.cleanup() }
  const empty = routerWith(newHost({}), {}, { DEEPSEEK_API_KEY: KEY })
  try {
    const access = await empty.router.deepseekAccess()
    assert.deepEqual([access?.credential.source, access?.credential.endpoint], ['plugin-key', 'https://api.deepseek.com/v1/tools/fetch'])
    assert.equal((await deepseekOf(empty.router)).readiness.credentialSource, describeCredentialSource('plugin-key'))
  } finally { empty.cleanup() }
  const broken = routerWith(newHost({ account: { configured: true } }, 'api-key'), {}, { DEEPSEEK_API_KEY: KEY })
  try {
    assert.equal((await broken.router.deepseekAccess())?.credential.source, 'plugin-key')
    const ds = await deepseekOf(broken.router)
    assert.match(ds.readiness.credentialSource!, /^plugin key .*; ctx\.deepseekAuth: the api-key connection does not resolve: route settings are broken$/)
  } finally { broken.cleanup() }
  const none = routerWith(newHost({}))
  try {
    const ds = await deepseekOf(none.router)
    assert.deepEqual([ds.readiness.available, ds.readiness.credentialSource], [false, 'none'])
    assert.match(ds.readiness.reason!, /sign in to DeepSeek or add the API key in DSH \(used through ctx\.deepseekAuth\), or set \$DEEPSEEK_API_KEY/)
    assert.equal(await none.router.deepseekAccess(), undefined)
  } finally { none.cleanup() }
})

test('a custom base URL never receives a host credential of another origin: the plugin key goes there instead', async () => {
  const host = newHost({ 'api-key': { configured: true } })
  const h = routerWith(host, { keyedSources: { deepseek: { baseUrl: 'https://gw.example.test/v1/tools' } } }, { DEEPSEEK_API_KEY: KEY })
  try {
    const access = await h.router.deepseekAccess()
    assert.deepEqual([access?.credential.source, access?.credential.endpoint], ['plugin-key', 'https://gw.example.test/v1/tools/fetch'])
    assert.deepEqual(host.requests.at(-1).destination, { url: 'https://gw.example.test/v1/tools/fetch' })
  } finally { h.cleanup() }
})

test('a DSH 0.2.x host (no ctx.deepseekAuth) behaves as before: the plugin key, the old wording', async () => {
  const h = routerWith(undefined, {}, { DEEPSEEK_API_KEY: KEY })
  try {
    assert.equal((await h.router.deepseekAccess())?.credential.source, 'plugin-key')
    assert.equal((await deepseekOf(h.router)).readiness.credentialSource, describeCredentialSource('plugin-key'))
  } finally { h.cleanup() }
  const bare = routerWith(undefined)
  try { assert.match((await deepseekOf(bare.router)).readiness.reason!, /^no DeepSeek API key \(set \$DEEPSEEK_API_KEY/) } finally { bare.cleanup() }
})

test('a 401 on the account sign-in invalidates it once, says to sign in again, and no credential reaches the error or the status', async t => {
  const host = newHost({ account: { configured: true } })
  const h = routerWith(host, { engines: ['deepseek'] })
  const net = captureFetch(t, () => reply(401, { error: { message: 'token ' + TOKEN + ' expired' } }))
  try {
    const failure = await h.router.search({ query: 'x', count: 3, fresh: true, multi: false, signal: undefined, engines: ['deepseek'] }).catch(e => e)
    const text = JSON.stringify({ failure: String(failure?.message ?? failure), attempts: failure?.attempts, status: await h.router.providerReport() })
    assert.match(text, /rejected the DeepSeek account sign-in \(HTTP 401/)
    assert.ok(!text.includes(TOKEN), 'the token is redacted everywhere')
    assert.equal(host.rejected, 1)
    assert.equal(net.calls.length, 1, 'a 401 is not retried')
  } finally { net.restore(); h.cleanup() }
})
