import test from 'node:test'
import assert from 'node:assert/strict'
import { LongOps, LONG_OP_KEEP_MS } from '../src/long-ops.ts'
import { statusView } from '../src/rpc.ts'
import { trialBudgetMs } from '../src/client/form.ts'
import { findAction } from '../src/actions/registry.ts'
import { longOps } from '../src/long-ops.ts'

test('long operations: running, then ended with an outcome, then gone after a minute; the status RPC carries them', async () => {
  let now = 1_000
  const ops = new LongOps(() => now)
  const op = ops.start('install', 'yt-dlp (uv)', 180_000)
  assert.equal(ops.running(), true)
  assert.deepEqual(ops.view(), [{ id: 'install-1', kind: 'install', label: 'yt-dlp (uv)', startedAt: 1_000, timeoutMs: 180_000 }])
  now = 5_000
  op.end('failed', 'exit 1')
  op.end('ok')
  assert.equal(ops.running(), false)
  assert.deepEqual(ops.view()[0], { id: 'install-1', kind: 'install', label: 'yt-dlp (uv)', startedAt: 1_000, timeoutMs: 180_000, endedAt: 5_000, outcome: 'failed', detail: 'exit 1' }, 'the first end wins')
  const view = await statusView({ providerReport: async () => [] }, { longOps: ops })
  assert.equal(view.operations?.length, 1)
  now += LONG_OP_KEEP_MS + 1
  assert.deepEqual(ops.view(), [])
  assert.equal((await statusView({ providerReport: async () => [] }, { longOps: ops })).operations, undefined)
})

test('sources.install records its run (a failure too) for the progress bar', async () => {
  const action = findAction('sources.install')!
  const before = longOps.view().length
  await assert.rejects(action.execute({ backend: 'yt-dlp', installer: 'no-such-installer' } as never, {} as never), /unknown installer/)
  const last = longOps.view().at(-1)!
  assert.equal(longOps.view().length, before + 1)
  assert.deepEqual([last.kind, last.label, last.outcome, last.timeoutMs], ['install', 'yt-dlp (no-such-installer)', 'failed', 180_000])
  assert.match(last.detail!, /unknown installer/)
})

test('the trial progress budget: the probe plus the spec timeout', () => {
  assert.equal(trialBudgetMs({ timeoutMs: 20_000 }), 36_000)
  assert.equal(trialBudgetMs({}), 31_000)
  assert.equal(trialBudgetMs(null), 31_000)
})
