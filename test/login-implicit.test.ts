import test from 'node:test'
import assert from 'node:assert/strict'
import { expectedPlanProfile, readLoginPlan } from '../src/login-profile.ts'
import { failover, HOME, ROUTES, swallow, title, withEnv, WORK } from './login-harness.ts'

// The browser's implicit candidate: OpenCLI's own default profile when no login profile serves the platform.
const IMPLICIT = { id: '@default', label: 'OpenCLI 默认', implicit: true }
const probes = { work: 'not_logged_in', home: 'not_logged_in' }
const help = (input: { profile?: string; platform: string }): unknown => ({ platform: input.platform, canOpenLogin: true, muted: false, loginUrl: 'https://login.test/' + input.platform })

for (const route of ROUTES) {
  test(route + ': the implicit candidate runs without --profile, takes its site turn, and is never probed, reported or suggested', { timeout: 20_000 }, async () => {
    // `probe: true` on the raw candidate must not make it probed.
    await withEnv(route, { plan: failover([{ ...IMPLICIT, probe: true }]), siteTurn: 'ok', probe: probes, help, results: { '': 'ok' } }, async env => {
      const out = await env.search()
      assert.deepEqual(env.profiles(), [''], 'no --profile')
      assert.ok(env.calls().every(line => !/--profile|@default/.test(line)), env.calls().join('\n'))
      assert.deepEqual(env.turns, ['turn:@default@0', 'release:@default@1'])
      assert.deepEqual(env.probes, [])
      assert.deepEqual(env.reports, [])
      assert.deepEqual(env.helps, [])
      assert.equal(out.sources[0].title, (route === 'browser' ? 'hit from' : title('default')))
      assert.ok(!out.loginSuggestions?.length)
    })
  })

  test(route + ': the implicit candidate uses the persistent session when the plan is warm, the one-shot flags when not', { timeout: 20_000 }, async () => {
    await withEnv(route, { plan: failover([IMPLICIT], { warm: true }), siteTurn: 'ok' }, async env => {
      await env.search()
      assert.match(env.calls()[0]!, /--window background --site-session persistent$/)
      assert.doesNotMatch(env.calls()[0]!, /ephemeral|--keep-tab|--profile/)
    })
    await withEnv(route, { plan: failover([IMPLICIT], { warm: false }), siteTurn: 'ok' }, async env => {
      await env.search()
      const line = env.calls()[0]!
      assert.doesNotMatch(line, /--profile|persistent/)
      if (route === 'standalone') assert.match(line, /--site-session ephemeral --keep-tab false$/)
    })
  })

  for (const kind of ['needs_login', 'disconnected'] as const) {
    test(route + ': an implicit candidate that is ' + kind + ' fails with the M1 text, no failover, no report, no suggestion', { timeout: 20_000 }, async () => {
      let m1 = ''
      await withEnv(route, { hasPlan: false, results: { '': kind }, probe: probes, help }, async env => {
        m1 = ((await swallow(env.search())) as Error).message
      })
      assert.ok(m1.length > 0)
      await withEnv(route, { plan: failover([IMPLICIT]), siteTurn: 'ok', results: { '': kind }, probe: probes, help }, async env => {
        const error = (await swallow(env.search())) as Error & { loginSuggestions?: unknown[] }
        assert.equal(error.message, m1)
        assert.equal(env.profiles().length, 1)
        assert.deepEqual(env.reports, [])
        assert.deepEqual(env.probes, [])
        assert.deepEqual(env.helps, [])
        assert.ok(!error.loginSuggestions?.length)
        assert.deepEqual(env.turns.length, 2, 'the turn is released')
      })
    })
  }

  test(route + ': the cache key of a search with only the implicit candidate equals the one without a plan', { timeout: 20_000 }, async () => {
    await withEnv(route, { plan: failover([IMPLICIT]), siteTurn: 'ok' }, async env => {
      const first = await env.search({ fresh: false })
      assert.equal(first.fromCache, false)
      assert.equal((await env.search({ fresh: false })).fromCache, true)
      assert.equal(env.profiles().length, 1)
      // Without a plan the same entry answers: the key has no login profile.
      env.setPlan(undefined)
      assert.equal((await env.search({ fresh: false })).fromCache, true)
    })
  })

  test(route + ': the opencliProfile setting still wins over the implicit candidate', { timeout: 20_000 }, async () => {
    await withEnv(route, { plan: failover([IMPLICIT]), siteTurn: 'ok', config: { opencliProfile: 'mine' }, results: { mine: 'ok' } }, async env => {
      await env.search()
      assert.deepEqual(env.profiles(), ['mine'])
      assert.deepEqual(env.turns, [])
    })
  })

  test(route + ': an implicit candidate after profiles that failed over answers and is not reported', { timeout: 20_000 }, async () => {
    await withEnv(route, { plan: failover([WORK, IMPLICIT]), siteTurn: 'ok', results: { pw: 'needs_login', '': 'ok' } }, async env => {
      const out = await env.search()
      assert.deepEqual(env.profiles(), ['pw', ''])
      assert.deepEqual(env.reports.map(r => [r.profile, r.outcome]), [['work', 'needs_login']])
      assert.equal(out.sources[0].title, (route === 'browser' ? 'hit from' : title('default')))
    })
  })
}

test('plan parser: @default is accepted only with implicit: true, and nothing else may carry the flag', { timeout: 20_000 }, async () => {
  const read = (candidates: unknown[]): Promise<unknown> => readLoginPlan({ loginPlan: () => failover(candidates) } as never, 'reddit')
  const ids = async (candidates: unknown[]): Promise<string[]> => ((await read(candidates)) as { candidates: { id: string }[] }).candidates.map(c => c.id)
  assert.deepEqual(await ids([IMPLICIT]), ['@default'])
  assert.deepEqual(await ids([{ id: '@default', label: 'x' }]), [], 'without the flag')
  assert.deepEqual(await ids([{ id: '@default', label: 'x', implicit: false }]), [])
  assert.deepEqual(await ids([{ id: 'home', label: 'x', implicit: true }]), [], 'the flag on a real profile')
  assert.deepEqual(await ids([{ id: '@other', label: 'x' }, { id: 'Bad Id', label: 'x' }]), [])
  assert.deepEqual(await ids([{ ...IMPLICIT, opencliProfile: 'p', skip: { reason: 'needs_login' }, probe: true }]), ['@default'])
  const plan = (await read([{ ...IMPLICIT, opencliProfile: 'p', skip: { reason: 'needs_login' }, probe: true }])) as { candidates: Record<string, unknown>[] }
  assert.deepEqual(plan.candidates[0], { id: '@default', label: 'OpenCLI 默认', implicit: true }, 'never skipped, never probed, no opencliProfile')
  assert.equal(expectedPlanProfile((await read([IMPLICIT, HOME])) as never), 'home')
  assert.equal(expectedPlanProfile((await read([IMPLICIT])) as never), undefined)
})
