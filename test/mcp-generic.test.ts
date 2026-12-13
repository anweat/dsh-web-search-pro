/**
 * The MCP server as a client-neutral server: DSH_WEB_* names with their CLAUDE_WEB_* aliases, the ~/.dsh-web home with
 * its ~/.claude-web fallback, and the approval modes of web_admin (elicitation, client prompt, read-only), driven by
 * real MCP clients over an in-memory transport. No network: the only write action run is cache.clear on a temp store.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { webEnv } from '../src/mcp/env.ts'
import { defaultHome, resolvePaths } from '../src/mcp/paths.ts'
import { approvalMessage, approvalSetting, browserAskFor, createApprover } from '../src/mcp/approval.ts'
import { loadBrowser } from '../src/mcp/browser.ts'
import { setupServer } from '../src/mcp/server.ts'

const tmp = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

// ── names and paths ────────────────────────────────────────────────────────────────────────────────────────────────

test('webEnv: DSH_WEB_* wins, CLAUDE_WEB_* is the alias, blanks count as unset', () => {
  assert.deepEqual(webEnv({ DSH_WEB_HOME: '/a', CLAUDE_WEB_HOME: '/b' }, 'HOME'), { value: '/a', name: 'DSH_WEB_HOME' })
  assert.deepEqual(webEnv({ CLAUDE_WEB_HOME: '/b' }, 'HOME'), { value: '/b', name: 'CLAUDE_WEB_HOME' })
  assert.deepEqual(webEnv({ DSH_WEB_HOME: '  ', CLAUDE_WEB_HOME: '/b' }, 'HOME'), { value: '/b', name: 'CLAUDE_WEB_HOME' })
  assert.deepEqual(webEnv({}, 'HOME'), { value: undefined, name: 'DSH_WEB_HOME' })
})

test('paths: ~/.dsh-web by default; ~/.claude-web only when it alone exists; explicit names win', () => {
  const has = (...dirs: string[]) => (dir: string): boolean => dirs.includes(dir)
  assert.equal(defaultHome('/h', has()), '/h/.dsh-web')
  assert.equal(defaultHome('/h', has('/h/.claude-web')), '/h/.claude-web')
  assert.equal(defaultHome('/h', has('/h/.claude-web', '/h/.dsh-web')), '/h/.dsh-web')
  assert.equal(resolvePaths({ DSH_WEB_HOME: '~/n', CLAUDE_WEB_HOME: '/old' }, '/h', has()).home, '/h/n')
  assert.equal(resolvePaths({ CLAUDE_WEB_HOME: '/old' }, '/h', has()).home, '/old')
  assert.equal(resolvePaths({}, '/h', has('/h/.claude-web')).dbPath, '/h/.claude-web/web/store.db')
})

test('loadBrowser: DSH_WEB_BROWSER_MODULE and the legacy alias; ask follows the approval default unless DSH_WEB_BROWSER_ASK says', async () => {
  const seen: { specifier: string; ask?: string }[] = []
  const importer = async (specifier: string) => ({
    createStandaloneBrowser(options: { ask?: string }) { seen.push({ specifier, ask: options.ask }); return { service: {}, tools: [], async close() {} } },
  })
  const dataDir = tmp('wsp-mcp-br-')
  const neutral = await loadBrowser({ env: { DSH_WEB_BROWSER_MODULE: '/n/standalone.ts' }, dataDir, importer, defaultAsk: 'deny' })
  assert.equal(neutral.ok && neutral.source, 'DSH_WEB_BROWSER_MODULE')
  const legacy = await loadBrowser({ env: { CLAUDE_WEB_BROWSER_MODULE: '/l/standalone.ts', CLAUDE_WEB_BROWSER_ASK: 'allow' }, dataDir, importer, defaultAsk: 'deny' })
  assert.equal(legacy.ok && legacy.source, 'CLAUDE_WEB_BROWSER_MODULE')
  assert.deepEqual(seen, [{ specifier: 'file:///n/standalone.ts', ask: 'deny' }, { specifier: 'file:///l/standalone.ts', ask: 'allow' }])
  assert.deepEqual(await loadBrowser({ env: { DSH_WEB_BROWSER: 'off' }, dataDir, importer }), { ok: false, reason: 'disabled by DSH_WEB_BROWSER=off' })
})

// ── approval ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('approvalSetting: auto by default, known modes case-insensitive, unknown values fall back to auto', () => {
  assert.deepEqual(approvalSetting({}), { mode: 'auto', name: 'DSH_WEB_APPROVAL' })
  assert.equal(approvalSetting({ DSH_WEB_APPROVAL: 'Client' }).mode, 'client')
  assert.equal(approvalSetting({ CLAUDE_WEB_APPROVAL: 'readonly' }).mode, 'readonly')
  assert.deepEqual(approvalSetting({ DSH_WEB_APPROVAL: 'yes' }), { mode: 'auto', name: 'DSH_WEB_APPROVAL', invalid: 'yes' })
  assert.equal(browserAskFor('client'), 'allow')
  for (const mode of ['auto', 'elicit', 'readonly'] as const) assert.equal(browserAskFor(mode), 'deny')
})

test('createApprover: refuses without elicitation, asks with it, and a failed question is a refusal', async () => {
  const never = { supported: () => false, confirm: async () => 'approved' as const }
  assert.equal((await createApprover('auto', never)('cache.clear', {})).ok, false)
  assert.equal((await createApprover('elicit', never)('cache.clear', {})).ok, false)
  assert.deepEqual(await createApprover('client', never)('cache.clear', {}), { ok: true, by: 'client' })
  const asked: string[] = []
  const yes = { supported: () => true, confirm: async (message: string) => { asked.push(message); return 'approved' as const } }
  assert.deepEqual(await createApprover('auto', yes)('cache.clear', { scope: 'all' }), { ok: true, by: 'user' })
  assert.match(asked[0]!, /cache\.clear[\s\S]*"scope":"all"/)
  const broken = { supported: () => true, confirm: async () => { throw new Error('boom') } }
  const verdict = await createApprover('elicit', broken)('cache.clear', {})
  assert.equal(verdict.ok, false)
  assert.match(approvalMessage('x.y', { long: 'a'.repeat(2000) }), /…/)
})

async function connected(env: NodeJS.ProcessEnv, elicit?: (message: string) => { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> }) {
  const lines: string[] = []
  const setup = await setupServer({ env: { DSH_WEB_HOME: tmp('wsp-mcp-gen-'), DSH_WEB_DSH_CREDENTIALS: 'off', ...env }, noBrowser: true, log: line => lines.push(line) })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await setup.server.connect(serverSide)
  const client = new Client({ name: 'generic', version: '0' }, elicit ? { capabilities: { elicitation: { form: {} } } } : {})
  const asked: string[] = []
  if (elicit) client.setRequestHandler(ElicitRequestSchema, async request => { asked.push(request.params.message); return elicit(request.params.message) })
  await client.connect(clientSide)
  return {
    client, lines, asked,
    async close() { await client.close(); await setup.close() },
  }
}

const textOf = (result: { content?: unknown }): string => ((result.content as { text: string }[])[0]?.text) ?? ''

test('auto mode, client without elicitation: reads work, web_admin refuses with POLICY_DENIED and says how to enable', async () => {
  const c = await connected({})
  try {
    const tools = (await c.client.listTools()).tools.map(tool => tool.name)
    assert.deepEqual(tools, ['web_search', 'web_fetch', 'web_index', 'web_call', 'web_admin'])
    assert.equal((await c.client.callTool({ name: 'web_call', arguments: { action: 'cache.stats', args: {} } })).isError, false)
    const refused = await c.client.callTool({ name: 'web_admin', arguments: { action: 'cache.clear', args: {} } })
    assert.equal(refused.isError, true)
    assert.match(textOf(refused), /POLICY_DENIED[\s\S]*cannot be asked/)
    assert.match(textOf(refused), /DSH_WEB_APPROVAL=client/)
    assert.match(c.lines.join('\n'), /approval: auto .*does not support it/)
  } finally { await c.close() }
})

test('auto mode, client with elicitation: the user is asked; approve runs, decline does not', async () => {
  let answer: 'yes' | 'no' = 'yes'
  const c = await connected({}, () => answer === 'yes' ? { action: 'accept', content: { approve: true } } : { action: 'decline' })
  try {
    const ran = await c.client.callTool({ name: 'web_admin', arguments: { action: 'cache.clear', args: {} } })
    assert.equal(ran.isError, false, textOf(ran))
    assert.match(c.asked[0]!, /cache\.clear/)
    answer = 'no'
    const declined = await c.client.callTool({ name: 'web_admin', arguments: { action: 'cache.clear', args: {} } })
    assert.equal(declined.isError, true)
    assert.match(textOf(declined), /declined/)
    const index = await c.client.callTool({ name: 'web_index', arguments: {} })
    assert.match(textOf(index), /Approval mode: auto .*supports it/)
  } finally { await c.close() }
})

test('client mode trusts the client prompt; readonly does not offer web_admin', async () => {
  const trusted = await connected({ DSH_WEB_APPROVAL: 'client' })
  try {
    assert.equal((await trusted.client.callTool({ name: 'web_admin', arguments: { action: 'cache.clear', args: {} } })).isError, false)
  } finally { await trusted.close() }
  const reader = await connected({ DSH_WEB_APPROVAL: 'readonly' })
  try {
    const tools = (await reader.client.listTools()).tools.map(tool => tool.name)
    assert.deepEqual(tools, ['web_search', 'web_fetch', 'web_index', 'web_call'])
    const refused = await reader.client.callTool({ name: 'web_call', arguments: { action: 'cache.clear', args: {} } })
    assert.match(textOf(refused), /read-only; tell the user/)
  } finally { await reader.close() }
})
