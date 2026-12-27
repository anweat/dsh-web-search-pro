import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CREDENTIALS_REMOTE_KEYS, credentialsRemote } from '../src/client/credentials-remote.ts'

const service = (name: string) => ({ name, describe: async () => ({ ok: true, value: {} }), set: async () => ({ ok: true }) })

test('the client resolves the credentials Remote namespace by name, colon first', () => {
  assert.deepEqual([...CREDENTIALS_REMOTE_KEYS], ['remote:credentials', 'remote.credentials'])
  const colon = service('colon')
  const dotted = service('dotted')
  // cordis 4.3 (DSH 0.4.0 line): the host provides `remote:credentials`
  assert.equal(credentialsRemote({ get: (name: string) => (name === 'remote:credentials' ? colon : undefined) } as never), colon)
  // cordis 4.0-4.2 (DSH 0.2.x / 0.3.0 lines): the host provides `remote.credentials`
  assert.equal(credentialsRemote({ get: (name: string) => (name === 'remote.credentials' ? dotted : undefined) } as never), dotted)
  // both provided (cordis 4.3 normalizes the dotted legacy name too): the colon service wins
  assert.equal(credentialsRemote({ get: (name: string) => (name === 'remote:credentials' ? colon : dotted) } as never), colon)
  // not mounted yet, or a context without `get`
  assert.equal(credentialsRemote({ get: () => undefined } as never), undefined)
  assert.equal(credentialsRemote({} as never), undefined)
})

test('the client entry does not name the credentials namespace in its static inject', () => {
  // The key differs by cordis line and cordis 4.2 does not know the colon form, so naming either
  // key in static `inject` would keep the settings card from activating on the other line;
  // index.ts watches both keys with `ctx.inject` instead.
  const source = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  const line = /export const inject = \[([^\]]*)\]/.exec(source)
  assert.ok(line, 'src/client/index.ts has an inject list')
  assert.match(line[1]!, /'remote'/)
  assert.doesNotMatch(line[1]!, /credentials/)
  assert.match(source, /for \(const key of CREDENTIALS_REMOTE_KEYS\)\s*\{[\s\S]*?ctx\.inject\(\[key\]/)
})
