/**
 * The MCP server's read-only view of the dsh credential store (src/mcp/dsh-credentials.ts): which names it takes,
 * precedence (environment > .credentials.yaml > .env), the off switch, value-free diagnostics, and the router seeing the
 * keys through the ctx shim without them ever reaching process.env or the log. Fake stores in temp dirs only.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  credentialsService, describeKeySources, dshCredentialsHome, loadDshCredentials, parseDotenv, parseDshCredentialsRefs, pluginSecretNames,
} from '../src/mcp/dsh-credentials.ts'
import { createShimContext } from '../src/mcp/ctx.ts'
import { setupServer } from '../src/mcp/server.ts'

const tmp = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix))
const DS = 'sk-fake-deepseek-0123456789abcdef'
const EXA = 'fake-exa-key-aaaa'
const LLM = 'fake-command-code-provider-key'

function fakeDshHome(credentials?: string, dotenv?: string): string {
  const home = tmp('wsp-fake-dsh-')
  if (credentials !== undefined) fs.writeFileSync(path.join(home, '.credentials.yaml'), credentials)
  if (dotenv !== undefined) fs.writeFileSync(path.join(home, '.env'), dotenv)
  return home
}

/** `available` of the deepseek engine in a sources.status envelope. */
const deepseekEngine = (envelope: unknown): boolean | undefined =>
  (envelope as { result?: { engines?: Array<{ id: string; available: boolean }> } }).result?.engines?.find(engine => engine.id === 'deepseek')?.available

const STORE = `# dsh credentials\nversion: 1\nrefs:\n  DEEPSEEK_API_KEY: ${DS}\n  EXA_API_KEY: "${EXA}"\n  COMMAND_CODE_API_KEY: ${LLM}\n  TAVILY_API_KEY: ""\nrecords:\n  "oauth:x":\n    kind: token\n`

test('pluginSecretNames: the plugin mapping plus config renames, nothing else', () => {
  const names = pluginSecretNames({ exaApiKeyEnv: 'MY_EXA', keyedSources: { tavily: { apiKeyEnv: 'MY_TAVILY' } }, jinaApiKeyEnv: 'not a name' })
  for (const name of ['DEEPSEEK_API_KEY', 'TAVILY_API_KEY', 'QIANFAN_API_KEY', 'EXA_API_KEY', 'JINA_API_KEY', 'BOCHA_SEARCH_API_KEY', 'GITHUB_TOKEN', 'MY_EXA', 'MY_TAVILY']) assert.ok(names.includes(name), name)
  assert.equal(names.includes('COMMAND_CODE_API_KEY'), false)
  assert.equal(names.includes('ANTHROPIC_API_KEY'), false)
  assert.equal(names.includes('not a name'), false)
})

test('parseDshCredentialsRefs: version-1 refs; empty values absent; errors never quote the document', () => {
  const refs = parseDshCredentialsRefs(STORE)
  assert.equal(refs.get('DEEPSEEK_API_KEY'), DS)
  assert.equal(refs.get('EXA_API_KEY'), EXA)
  assert.equal(refs.has('TAVILY_API_KEY'), false)
  assert.equal(parseDshCredentialsRefs('').size, 0)
  assert.throws(() => parseDshCredentialsRefs(`DEEPSEEK_API_KEY: ${DS}\n`), (error: Error) => /version/.test(error.message) && !error.message.includes(DS))
  assert.throws(() => parseDshCredentialsRefs(`version: 1\nrefs:\n  A: ${DS}\n   bad: [\n`), (error: Error) => /not valid YAML/.test(error.message) && !error.message.includes(DS))
})

test('parseDotenv: export, quotes, comments', () => {
  const env = parseDotenv(`# c\nexport DEEPSEEK_API_KEY="${DS}"\nEXA_API_KEY=${EXA} # note\nEMPTY=\nbad line\n`)
  assert.equal(env.get('DEEPSEEK_API_KEY'), DS)
  assert.equal(env.get('EXA_API_KEY'), EXA)
  assert.equal(env.has('EMPTY'), false)
})

test('loadDshCredentials: takes only wanted names; environment wins; .env is the lower layer', () => {
  const home = fakeDshHome(STORE, `JINA_API_KEY=fake-jina\nDEEPSEEK_API_KEY=from-dotenv\n`)
  const loaded = loadDshCredentials({ env: { DSH_HOME: home, EXA_API_KEY: 'env-exa' } })
  assert.equal(loaded.values.get('DEEPSEEK_API_KEY'), DS) // store above .env
  assert.equal(loaded.values.get('JINA_API_KEY'), 'fake-jina')
  assert.equal(loaded.values.has('EXA_API_KEY'), false) // the environment sets it
  assert.equal(loaded.values.has('COMMAND_CODE_API_KEY'), false) // not a plugin name
  assert.equal(loaded.sources.DEEPSEEK_API_KEY, 'dsh')
  assert.equal(loaded.sources.EXA_API_KEY, 'env')
  assert.equal(loaded.sources.TAVILY_API_KEY, 'none')
})

test('loadDshCredentials: default home is ~/.dsh of the given homedir; DSH_HOME overrides it', () => {
  const user = tmp('wsp-fake-user-')
  fs.mkdirSync(path.join(user, '.dsh'))
  fs.writeFileSync(path.join(user, '.dsh', '.credentials.yaml'), STORE)
  assert.equal(dshCredentialsHome({}, user), path.join(user, '.dsh'))
  assert.equal(loadDshCredentials({ env: {}, homedir: user }).values.get('DEEPSEEK_API_KEY'), DS)
  assert.equal(loadDshCredentials({ env: { DSH_HOME: tmp('wsp-empty-') }, homedir: user }).values.size, 0)
})

test('loadDshCredentials: CLAUDE_WEB_DSH_CREDENTIALS=off reads nothing', () => {
  const home = fakeDshHome(STORE)
  const loaded = loadDshCredentials({ env: { DSH_HOME: home, CLAUDE_WEB_DSH_CREDENTIALS: 'off' } })
  assert.equal(loaded.values.size, 0)
  assert.equal(loaded.sources.DEEPSEEK_API_KEY, 'none')
  assert.match(describeKeySources(loaded).join('\n'), /not read \(CLAUDE_WEB_DSH_CREDENTIALS=off\)[\s\S]*DeepSeek key: none/)
})

test('loadDshCredentials: missing or broken store degrades silently; diagnostics carry no values', () => {
  assert.equal(loadDshCredentials({ env: { DSH_HOME: tmp('wsp-nostore-') } }).values.size, 0)
  const broken = loadDshCredentials({ env: { DSH_HOME: fakeDshHome(`DEEPSEEK_API_KEY: ${DS}\n`) } })
  assert.equal(broken.values.size, 0)
  const text = describeKeySources(broken).join('\n')
  assert.match(text, /ignored: unsupported layout/)
  assert.match(text, /DeepSeek key: none/)
  assert.equal(text.includes(DS), false)
})

test('describeKeySources: one DeepSeek line by source, other names without values', () => {
  const env = describeKeySources(loadDshCredentials({ env: { DEEPSEEK_API_KEY: 'x', DSH_HOME: tmp('wsp-e-') } })).join('\n')
  assert.match(env, /DeepSeek key: environment/)
  const dsh = describeKeySources(loadDshCredentials({ env: { DSH_HOME: fakeDshHome(STORE) } })).join('\n')
  assert.match(dsh, /DeepSeek key: dsh credentials/)
  assert.match(dsh, /other source keys from dsh credentials: EXA_API_KEY/)
  for (const secret of [DS, EXA, LLM]) assert.equal(dsh.includes(secret), false)
})

test('credentials service and ctx shim: resolve / peekSync answer loaded names only', async () => {
  const service = credentialsService(new Map([['DEEPSEEK_API_KEY', DS]]))
  assert.deepEqual(await service.resolve('DEEPSEEK_API_KEY'), { value: DS, source: 'dsh' })
  assert.equal(await service.resolve('EXA_API_KEY'), undefined)
  assert.equal(service.peekSync('DEEPSEEK_API_KEY'), DS)
  assert.equal(createShimContext({ credentials: service }).get('credentials'), service)
  assert.equal(createShimContext().get('credentials'), undefined)
})

test('setupServer: DeepSeek key from a fake dsh store reaches the router, not process.env, not the log', async () => {
  const home = tmp('wsp-mcp-cred-')
  const dshHome = fakeDshHome(STORE)
  const before = process.env.DEEPSEEK_API_KEY
  delete process.env.DEEPSEEK_API_KEY
  const lines: string[] = []
  const setup = await setupServer({ env: { CLAUDE_WEB_HOME: home, DSH_HOME: dshHome }, noBrowser: true, log: line => lines.push(line) })
  try {
    assert.equal(process.env.DEEPSEEK_API_KEY, undefined)
    const call = setup.host.tools.find(tool => tool.name === 'web_call')!
    const status = await call.handler({ action: 'sources.status', args: {} })
    assert.equal(deepseekEngine(status.value), true)
    const all = lines.join('\n') + '\n' + status.text + '\n' + JSON.stringify(status.value)
    assert.match(lines.join('\n'), /DeepSeek key: dsh credentials/)
    for (const secret of [DS, EXA, LLM]) assert.equal(all.includes(secret), false, 'leaked ' + secret.slice(0, 8))
  } finally {
    await setup.close()
    if (before !== undefined) process.env.DEEPSEEK_API_KEY = before
  }
})

test('setupServer: with CLAUDE_WEB_DSH_CREDENTIALS=off the same store is not used', async () => {
  const lines: string[] = []
  const setup = await setupServer({ env: { CLAUDE_WEB_HOME: tmp('wsp-mcp-off-'), DSH_HOME: fakeDshHome(STORE), CLAUDE_WEB_DSH_CREDENTIALS: 'off' }, noBrowser: true, log: line => lines.push(line) })
  try {
    assert.match(lines.join('\n'), /DeepSeek key: none/)
    const status = await setup.host.tools.find(tool => tool.name === 'web_call')!.handler({ action: 'sources.status', args: {} })
    assert.equal(deepseekEngine(status.value), false)
  } finally { await setup.close() }
})
