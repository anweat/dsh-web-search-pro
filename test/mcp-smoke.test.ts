/**
 * Live smoke test of the MCP server (opt-in: `pnpm run test:mcp-smoke`, which sets WSP_LIVE_MCP=1).
 *
 * Starts `bin/dsh-web-mcp.mjs` as a real stdio child, lists the tools and runs `web_search` against anonymous sources
 * (Wikipedia, then DuckDuckGo + Wikipedia in evidence mode). The child gets a throw-away home and data directory, no
 * API keys (only PATH and HOME are passed on), and the browser switched off.
 *
 * Behind a TUN proxy with fake-IP DNS (Clash and the like) public hosts resolve to 198.18.0.0/15 and the plugin refuses
 * them; the test therefore sets `allowProxyFakeIp` unless WSP_SMOKE_FAKE_IP=0, as the bench harvester does.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const live = process.env.WSP_LIVE_MCP === '1'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('MCP smoke: stdio server answers web_search from anonymous sources', { skip: !live && 'set WSP_LIVE_MCP=1 (pnpm run test:mcp-smoke)', timeout: 240_000 }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wsp-mcp-smoke-'))
  const webHome = path.join(home, '.claude-web')
  fs.mkdirSync(webHome, { recursive: true })
  if (process.env.WSP_SMOKE_FAKE_IP !== '0') fs.writeFileSync(path.join(webHome, 'config.json'), JSON.stringify({ search: { allowProxyFakeIp: true } }))
  const stderr: string[] = []
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(root, 'bin', 'dsh-web-mcp.mjs')],
    env: { PATH: process.env.WSP_REAL_PATH ?? process.env.PATH ?? '', HOME: home, CLAUDE_WEB_HOME: webHome, CLAUDE_WEB_BROWSER: 'off' },
    stderr: 'pipe',
  })
  transport.stderr?.on('data', chunk => stderr.push(String(chunk)))
  const client = new Client({ name: 'smoke', version: '0' })
  await client.connect(transport)
  try {
    const tools = (await client.listTools()).tools.map(tool => tool.name)
    t.diagnostic('tools: ' + tools.join(', '))
    assert.deepEqual(tools, ['web_search', 'web_fetch', 'web_index', 'web_call', 'web_admin'])

    const started = Date.now()
    const plain = await client.callTool({ name: 'web_search', arguments: { query: 'SQLite STRICT tables', engines: 'wikipedia', count: 3 } })
    const plainText = (plain.content as { text: string }[])[0]!.text
    t.diagnostic(`plain (wikipedia) ${Date.now() - started} ms, isError=${plain.isError}: ${plainText.split('\n')[0]!.slice(0, 160)}`)
    assert.equal(plain.isError, false, plainText)
    assert.match(plainText, /wikipedia\.org/)

    const t2 = Date.now()
    const pack = await client.callTool({ name: 'web_search', arguments: { query: 'SQLite STRICT tables version', task: 'Which SQLite version introduced STRICT tables', profile: 'docs_code', engines: 'ddg,wikipedia', budget: 3000 } })
    const packText = (pack.content as { text: string }[])[0]!.text
    t.diagnostic(`evidence (ddg,wikipedia) ${Date.now() - t2} ms, isError=${pack.isError}: ${packText.split('\n')[0]!.slice(0, 160)}`)
    assert.equal(pack.isError, false, packText)
    assert.match(packText, /^Evidence pack /)

    assert.ok(fs.existsSync(path.join(webHome, 'web', 'store.db')), 'store under CLAUDE_WEB_HOME')
    assert.equal(fs.existsSync(path.join(home, '.dsh')), false, 'nothing under ~/.dsh')
  } finally {
    await client.close()
    t.diagnostic('server stderr: ' + stderr.join('').trim().replace(/\n/g, ' | '))
  }
})
