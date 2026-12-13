/**
 * The MCP shell (src/mcp/): schema conversion, the read/write split, the ctx shim and its browser degradation, the
 * data-path guard, secret handling, and the tool handlers behind a real MCP client over an in-memory transport.
 * No network: every call that reaches the router is one that is refused or answered locally.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { ACTIONS } from '../src/actions/registry.ts'
import { toJsonSchema } from '../src/mcp/schema.ts'
import { adminActions, isReadOnlyAction, readOnlyActions } from '../src/mcp/access.ts'
import { createShimContext } from '../src/mcp/ctx.ts'
import { createWebHost, stripSecretLiterals, withoutSeam, SEAM_SOURCE, type WebHost } from '../src/mcp/host.ts'
import { loadBrowser, type LoadedBrowser } from '../src/mcp/browser.ts'
import { assertOutsideDsh, dshHomes, isInside, resolvePaths } from '../src/mcp/paths.ts'
import { registerHandlers, setupServer } from '../src/mcp/server.ts'
import { resolveConfig } from '../src/config.ts'

const tmp = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

function hasBooleanRequired(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(hasBooleanRequired)
  if (!node || typeof node !== 'object') return false
  return Object.entries(node).some(([key, value]) => (key === 'required' && typeof value === 'boolean') || hasBooleanRequired(value))
}

function hostFor(extra: Partial<Parameters<typeof createWebHost>[0]> = {}): { host: WebHost; dir: string } {
  const dir = tmp('wsp-mcp-host-')
  const host = createWebHost({ dbPath: path.join(dir, 'web', 'store.db'), ...extra })
  return { host, dir }
}

// ── schema conversion ──────────────────────────────────────────────────────────────────────────────────────────────

test('toJsonSchema: required flags move to the enclosing object, recursively', () => {
  const schema = toJsonSchema({
    url: { type: 'string', required: true, description: 'u' },
    opts: { type: 'object', properties: { a: { type: 'number', required: true }, b: { type: 'string' } } },
    list: { type: 'array', items: { type: 'object', properties: { id: { type: 'string', required: true } } } },
    mode: { type: 'string', enum: ['x', 'y'] },
  })
  assert.deepEqual(schema.required, ['url'])
  assert.deepEqual(schema.properties.url, { type: 'string', description: 'u' })
  assert.deepEqual((schema.properties.opts as { required: string[] }).required, ['a'])
  assert.deepEqual(((schema.properties.list as { items: { required: string[] } }).items).required, ['id'])
  assert.deepEqual((schema.properties.mode as { enum: string[] }).enum, ['x', 'y'])
  assert.equal(hasBooleanRequired(schema), false)
})

test('toJsonSchema: no required list when nothing is required', () => {
  const schema = toJsonSchema({ q: { type: 'string' } })
  assert.equal('required' in schema, false)
  assert.equal(schema.type, 'object')
})

test('toJsonSchema: every action schema of the registry converts to boolean-free JSON Schema', () => {
  for (const action of ACTIONS) {
    const schema = toJsonSchema(action.params as Record<string, unknown>)
    assert.equal(hasBooleanRequired(schema), false, action.name)
    const flagged = Object.entries(action.params).filter(([, node]) => (node as { required?: unknown }).required === true).map(([name]) => name)
    assert.deepEqual(schema.required ?? [], flagged, action.name)
  }
})

// ── read / write split ─────────────────────────────────────────────────────────────────────────────────────────────

test('split: every action is on exactly one side', () => {
  const read = new Set(readOnlyActions())
  const write = new Set(adminActions())
  assert.equal(read.size + write.size, ACTIONS.length)
  for (const action of ACTIONS) assert.notEqual(read.has(action.name), write.has(action.name), action.name)
})

test('split: the read-only side is exactly the agreed list', () => {
  assert.deepEqual(readOnlyActions().sort(), [
    'cache.stats', 'config.export', 'config.inspect',
    'history.expand', 'history.export', 'history.list', 'history.replay',
    'platforms.guide', 'platforms.list', 'platforms.try',
    'read.contents', 'read.fetch', 'read.snapshot',
    'rules.export', 'rules.list',
    'search.recommend', 'search.run',
    'sources.deps', 'sources.status',
  ].sort())
})

test('split: read-only actions are the ones dsh runs without approval and that do not mutate', () => {
  for (const action of ACTIONS) {
    if (isReadOnlyAction(action.name)) {
      assert.equal(action.approval, 'none', action.name)
      assert.equal(action.mutating, false, action.name)
    }
  }
  for (const name of ['sources.install', 'cache.clear', 'history.delete', 'rules.upsert', 'config.upsert_cli', 'platforms.create']) assert.equal(isReadOnlyAction(name), false, name)
  assert.equal(isReadOnlyAction('no.such'), false)
})

// ── ctx shim ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('ctx shim: browser comes from the option, credentials and web are always undefined', () => {
  const service = { observe() {}, listTargets() {}, sessionState() {} }
  const ctx = createShimContext({ browser: service as never })
  assert.equal(ctx.get('browser'), service)
  assert.equal(ctx.get('credentials'), undefined)
  assert.equal(ctx.get('web'), undefined)
  assert.equal(ctx.get('anything'), undefined)
  const none = createShimContext()
  assert.equal(none.get('browser'), undefined)
  let current: unknown
  const lazy = createShimContext({ browser: () => current as never })
  assert.equal(lazy.get('browser'), undefined)
  current = service
  assert.equal(lazy.get('browser'), service)
})

test('ctx shim: logger writes to the given sink only', () => {
  const lines: string[] = []
  createShimContext({ log: line => lines.push(line) }).logger('x').warn('hello')
  assert.deepEqual(lines, ['[x] warn: hello'])
})

// ── host: tools, seam, secrets, browser degradation ────────────────────────────────────────────────────────────────

test('host without a browser: five web tools, browser marked unavailable in the index', async () => {
  const { host } = hostFor({ browserReason: 'disabled by CLAUDE_WEB_BROWSER=off' })
  try {
    assert.deepEqual(host.tools.map(tool => tool.name), ['web_search', 'web_fetch', 'web_index', 'web_call', 'web_admin'])
    assert.deepEqual(host.tools.map(tool => tool.side), ['read', 'read', 'read', 'read', 'write'])
    for (const tool of host.tools) assert.equal(hasBooleanRequired(tool.inputSchema), false, tool.name)
    assert.deepEqual(host.tools.find(tool => tool.name === 'web_fetch')!.inputSchema.required, ['url'])
    const root = await host.tools.find(tool => tool.name === 'web_index')!.handler({})
    assert.match(root.text, /web_call runs read-only actions only/)
    assert.match(root.text, /Browser: unavailable here \(disabled by CLAUDE_WEB_BROWSER=off\)/)
    assert.match(root.text, /read\.snapshot/)
    const detail = await host.tools.find(tool => tool.name === 'web_index')!.handler({ action: 'cache.clear' })
    assert.match(detail.text, /run with web_admin/)
  } finally { await host.close() }
})

test('host: web_call refuses write actions, web_admin refuses read-only ones, both name the other tool', async () => {
  const { host } = hostFor()
  try {
    const call = host.tools.find(tool => tool.name === 'web_call')!
    const admin = host.tools.find(tool => tool.name === 'web_admin')!
    const denied = await call.handler({ action: 'cache.clear', args: {} })
    assert.equal(denied.isError, true)
    assert.match(denied.text, /POLICY_DENIED/)
    assert.match(denied.text, /web_admin/)
    const wrongSide = await admin.handler({ action: 'cache.stats', args: {} })
    assert.equal(wrongSide.isError, true)
    assert.match(wrongSide.text, /web_call/)
    const stats = await call.handler({ action: 'cache.stats', args: {} })
    assert.equal(stats.isError, false, stats.text)
    const unknown = await call.handler({ action: 'no.such', args: {} })
    assert.match(unknown.text, /UNKNOWN_ACTION/)
    const invalid = await host.tools.find(tool => tool.name === 'web_fetch')!.handler({})
    assert.match(invalid.text, /INVALID_ARGS/)
  } finally { await host.close() }
})

test('host: web_admin runs a write action (history.delete of a missing id is NOT_FOUND, not a refusal)', async () => {
  const { host } = hostFor()
  try {
    const result = await host.tools.find(tool => tool.name === 'web_admin')!.handler({ action: 'history.delete', args: { id: 'nope' } })
    assert.doesNotMatch(result.text, /POLICY_DENIED/)
  } finally { await host.close() }
})

test('host: seam is disabled in the effective config even when the config names it', async () => {
  const { host } = hostFor({ config: { engines: ['seam', 'ddg'], sources: { disabled: ['bing'] } } })
  try {
    const disabled = host.config().sources?.disabled ?? []
    assert.ok(disabled.includes(SEAM_SOURCE))
    assert.ok(disabled.includes('bing'))
  } finally { await host.close() }
  const plain = withoutSeam(resolveConfig({} as never))
  assert.deepEqual(plain.sources?.disabled, [SEAM_SOURCE])
  assert.equal(withoutSeam(plain), plain)
})

test('host: the store lives at the given path', async () => {
  const { host, dir } = hostFor()
  try { assert.ok(fs.existsSync(path.join(dir, 'web', 'store.db'))) } finally { await host.close() }
})

test('stripSecretLiterals drops literal keys and reports names only', () => {
  const { config, dropped } = stripSecretLiterals({ exaApiKey: 'S1', githubToken: 'S2', keyedSources: { tavily: { apiKey: 'S3', apiKeyEnv: 'TAVILY_API_KEY' }, brave: { apiKeyEnv: 'B' } }, ttlSeconds: 5 })
  assert.equal(config.exaApiKey, undefined)
  assert.equal(config.githubToken, undefined)
  assert.deepEqual(config.keyedSources, { tavily: { apiKeyEnv: 'TAVILY_API_KEY' }, brave: { apiKeyEnv: 'B' } })
  assert.equal(config.ttlSeconds, 5)
  assert.deepEqual(dropped.sort(), ['exaApiKey', 'githubToken', 'keyedSources.tavily.apiKey'])
  assert.equal(JSON.stringify(dropped).includes('S1'), false)
})

test('host with a browser: its two tools are appended; browser_call is on the write side', async () => {
  const fake: LoadedBrowser = {
    service: { observe() {}, listTargets() {}, sessionState() {}, render() {}, snapshot() {}, searchResults() {}, opencli() {} } as never,
    tools: [
      { name: 'browser_index', description: 'i', inputSchema: { type: 'object', properties: {} }, async handler() { return { text: 'index', isError: false } } },
      { name: 'browser_call', description: 'c', inputSchema: { type: 'object', properties: { action: { type: 'string' } }, required: ['action'] }, async handler(args) { return { text: 'ran ' + String(args.action), isError: false } } },
    ],
    async close() {},
  }
  const { host } = hostFor({ browser: fake })
  try {
    assert.deepEqual(host.tools.map(tool => tool.name).slice(-2), ['browser_index', 'browser_call'])
    assert.equal(host.tools.find(tool => tool.name === 'browser_call')!.side, 'write')
    assert.equal(host.tools.find(tool => tool.name === 'browser_index')!.side, 'read')
    assert.equal((await host.tools.find(tool => tool.name === 'browser_call')!.handler({ action: 'target.list' })).text, 'ran target.list')
    const root = await host.tools.find(tool => tool.name === 'web_index')!.handler({})
    assert.match(root.text, /in-process dsh-browser loaded/)
  } finally { await host.close() }
})

test('host with a legacy (0.1.x-shaped) browser degrades exactly like dsh: refused, not used', async () => {
  const legacy: LoadedBrowser = { service: { render() {} } as never, tools: [], async close() {} }
  const { host } = hostFor({ browser: legacy })
  try {
    const root = await host.tools.find(tool => tool.name === 'web_index')!.handler({})
    assert.match(root.text, /Browser: legacy/)
    assert.match(root.text, /Unavailable \(needs the dsh-browser plugin/)
  } finally { await host.close() }
})

// ── browser loading ────────────────────────────────────────────────────────────────────────────────────────────────

test('loadBrowser: off, missing module, module without the factory, and a working one', async () => {
  const dataDir = tmp('wsp-mcp-bdir-')
  assert.deepEqual(await loadBrowser({ env: { CLAUDE_WEB_BROWSER: 'off' }, dataDir }), { ok: false, reason: 'disabled by CLAUDE_WEB_BROWSER=off' })
  const missing = await loadBrowser({ env: {}, dataDir, importer: async () => { throw new Error('Cannot find module x\nstack') } })
  assert.equal(missing.ok, false)
  assert.match((missing as { reason: string }).reason, /not loadable from @anweat\/dsh-browser\/standalone: Cannot find module x$/)
  const old = await loadBrowser({ env: {}, dataDir, importer: async () => ({ default: {} }) })
  assert.match((old as { reason: string }).reason, /no createStandaloneBrowser/)
  let seen: Record<string, unknown> | undefined
  const good = await loadBrowser({
    env: { CLAUDE_WEB_BROWSER_MODULE: '/somewhere/src/standalone.ts' }, dataDir, config: { headless: true },
    importer: async specifier => {
      assert.equal(specifier, 'file:///somewhere/src/standalone.ts')
      return { createStandaloneBrowser: (options: Record<string, unknown>) => { seen = options; return { service: {}, tools: [], close: async () => {} } } }
    },
  })
  assert.equal(good.ok, true)
  assert.equal(seen?.dataDir, dataDir)
  assert.deepEqual(seen?.config, { headless: true })
  assert.equal(seen?.ask, 'allow')
  assert.equal(seen?.policyAsk, 'deny')
  const failing = await loadBrowser({ env: {}, dataDir, importer: async () => ({ createStandaloneBrowser: () => { throw new Error('boom') } }) })
  assert.match((failing as { reason: string }).reason, /failed to start: boom/)
})

// ── paths ──────────────────────────────────────────────────────────────────────────────────────────────────────────

test('paths: ~/.dsh-web by default, CLAUDE_WEB_HOME (legacy alias) overrides, ~ expands', () => {
  const none = (): boolean => false
  assert.equal(resolvePaths({}, '/h', none).home, '/h/.dsh-web')
  assert.equal(resolvePaths({}, '/h', none).dbPath, '/h/.dsh-web/web/store.db')
  assert.equal(resolvePaths({ CLAUDE_WEB_HOME: '~/x' }, '/h').home, '/h/x')
  assert.equal(resolvePaths({ CLAUDE_WEB_HOME: '/abs' }, '/h').browserDir, '/abs/browser')
})

test('paths: the dsh home (default and inherited DSH_HOME) is refused', () => {
  const roots = dshHomes({ DSH_HOME: '/opt/dsh' }, '/h')
  assert.deepEqual(roots, ['/h/.dsh', '/opt/dsh'])
  assert.equal(isInside('/h/.dsh', roots), true)
  assert.equal(isInside('/h/.dsh/data/x.db', roots), true)
  assert.equal(isInside('/h/.dshx', roots), false)
  assert.equal(isInside('/h/.claude-web', roots), false)
  assert.throws(() => assertOutsideDsh('CLAUDE_WEB_HOME', '/opt/dsh/sub', roots), /inside the dsh home/)
})

test('setupServer refuses a home inside ~/.dsh and touches nothing there', async () => {
  const home = tmp('wsp-mcp-userhome-')
  const previous = process.env.HOME
  process.env.HOME = home
  try {
    await assert.rejects(setupServer({ env: { CLAUDE_WEB_HOME: path.join(home, '.dsh', 'web') }, noBrowser: true, log: () => {} }), /inside the dsh home/)
    assert.equal(fs.existsSync(path.join(home, '.dsh')), false)
  } finally { process.env.HOME = previous }
})

// ── server: secrets and the protocol surface ───────────────────────────────────────────────────────────────────────

test('setupServer: secret literals in config.json are ignored and no secret value reaches the log', async () => {
  const home = tmp('wsp-mcp-secret-')
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ search: { exaApiKey: 'literal-secret-123', dbPath: '/elsewhere/x.db' } }))
  const lines: string[] = []
  const setup = await setupServer({ env: { CLAUDE_WEB_HOME: home, EXA_API_KEY: 'env-secret-456', DEEPSEEK_API_KEY: 'env-secret-789' }, noBrowser: true, log: line => lines.push(line) })
  try {
    const all = lines.join('\n')
    assert.match(all, /secret literals ignored .*exaApiKey/)
    assert.match(all, /dbPath is ignored/)
    for (const secret of ['literal-secret-123', 'env-secret-456', 'env-secret-789']) assert.equal(all.includes(secret), false, secret)
    assert.equal(setup.host.config().dbPath, path.join(home, 'web', 'store.db'))
    assert.equal(setup.host.config().exaApiKey, undefined)
  } finally { await setup.close() }
})

test('MCP protocol: tools/list returns JSON Schema and annotations; tools/call maps errors to isError', async () => {
  const { host } = hostFor()
  const server = new Server({ name: 't', version: '0' }, { capabilities: { tools: {} } })
  registerHandlers(server, host.tools)
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: 'c', version: '0' })
  await client.connect(clientSide)
  try {
    const listed = await client.listTools()
    assert.deepEqual(listed.tools.map(tool => tool.name), ['web_search', 'web_fetch', 'web_index', 'web_call', 'web_admin'])
    const byName = Object.fromEntries(listed.tools.map(tool => [tool.name, tool]))
    assert.equal(byName.web_search!.annotations?.readOnlyHint, true)
    assert.equal(byName.web_admin!.annotations?.readOnlyHint, false)
    assert.deepEqual(byName.web_call!.inputSchema.required, ['action'])
    assert.equal(hasBooleanRequired(listed.tools), false)
    const refused = await client.callTool({ name: 'web_call', arguments: { action: 'rules.upsert', args: {} } })
    assert.equal(refused.isError, true)
    const ok = await client.callTool({ name: 'web_call', arguments: { action: 'rules.list', args: {} } })
    assert.equal(ok.isError, false)
    const unknown = await client.callTool({ name: 'nope', arguments: {} })
    assert.equal(unknown.isError, true)
  } finally {
    await client.close()
    await server.close()
    await host.close()
  }
})
