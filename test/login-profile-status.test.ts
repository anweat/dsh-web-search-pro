import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { BROWSER_020 } from './browser-stub.ts'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-tools') return { url: 'data:text/javascript,export const defineTool = value => value', shortCircuit: true }
    return nextResolve(specifier, context)
  },
})
const plugin = await import('../src/index.ts')
const { findAction } = await import('../src/actions/registry.ts')
const { callAction, renderResult } = await import('./call-helper.ts')

const VIEW = {
  defaultProfile: 'work',
  profiles: [
    {
      id: 'work', label: '工作', opencliProfile: 'v4dr9abr', platforms: ['zhihu', 'weibo', 'xiaohongshu', 'patreon'], default: true, connected: 'yes', extraField: 'dropped',
      status: [
        { platform: 'zhihu', action: 'search', state: 'ready', evidence: 'observed', at: '2026-12-01T10:00:00Z', lastOkAt: '2026-12-01T10:00:00Z' },
        { platform: 'weibo', action: 'search', state: 'needs_login', evidence: 'checked', at: '2026-12-01T10:05:00Z', code: 'CLI_NOT_LOGGED_IN' },
      ],
    },
    { id: 'home', label: '私人', platforms: [], default: false, connected: 'no', status: [] },
  ],
}

function boot(browser: unknown) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsp-login-status-'))
  const tools = new Map<string, any>()
  const config: any = {
    engines: ['seam'], parallelEngines: false, searchMaxResults: 8, timeoutMs: 5_000, ttlSeconds: 60, memoryCacheEntries: 16, rrfConstant: 60, freshnessBoost: 0, authorityBoost: 0,
    freshnessDays: 30, authorityDomains: [], enableCliBackends: false, opencliEnabled: false, agentReachEnabled: false, registerProvider: false, providerId: 'web-search-pro',
    allowProxyFakeIp: false, verbose: false, dbPath: path.join(dir, 'store.db'), playwright: { enabled: true, snapshotDir: path.join(dir, 'shots') },
  }
  const disposers: (() => void)[] = []
  const ctx: any = {
    fiber: { config }, get: (name: string) => (name === 'browser' ? browser : undefined), effect: (fn: () => () => void) => { disposers.push(fn()) },
    logger: () => ({ info() {}, warn() {}, error() {} }), tools: { register: (d: any) => tools.set(d.name, d) }, systemPrompt: { section: () => {} }, on: () => () => {}, inject: () => {},
  }
  plugin.apply(ctx, config)
  return { run: (args: any = {}) => callAction(tools, 'sources.status', args), cleanup: () => { for (const d of disposers) d(); fs.rmSync(dir, { recursive: true, force: true }) } }
}

const browserWith = (extra: Record<string, unknown>) => ({
  ...BROWSER_020, render: async () => ({}), snapshot: async () => ({}), searchResults: async () => [], opencli: async () => ({ code: 0, stdout: '', stderr: '' }), close: async () => {}, ...extra,
})

const has = (text: string, re: RegExp): boolean => re.test(text)

test('sources.status: profiles are declared in the closed schema, optional, and detail is a boolean param', () => {
  const action = findAction('sources.status')!
  assert.equal(action.output.additionalProperties, false)
  assert.ok(action.output.properties.profiles)
  assert.equal(action.output.properties.profiles!.required, undefined)
  assert.equal((action.params as any).detail.type, 'boolean')
})

test('sources.status: with login profiles the JSON carries them (cleaned) and the text groups platforms per profile', async () => {
  const h = boot(browserWith({ loginProfiles: async () => VIEW }))
  try {
    const status = await h.run({})
    assert.equal(status.profiles.defaultProfile, 'work')
    assert.equal(status.profiles.profiles.length, 2)
    assert.equal('extraField' in status.profiles.profiles[0], false, 'fields the schema does not declare are not passed on')
    assert.equal(status.detail, false)
    // engines / providers stay in the JSON for the model.
    assert.ok(status.engines.some((e: any) => e.id === 'zhihu'))
    assert.ok(status.providers.some((p: any) => p.route === 'zhihu'))

    const text = renderResult('sources.status', status)
    assert.match(text, /^profile 工作 \(opencli v4dr9abr, 已连接, 默认\): zhihu 可用 · weibo 需要登录（检查过） · xiaohongshu 未检查 · patreon 未检查$/m)
    assert.match(text, /^profile 私人 \(未连接\): 没有指定平台$/m)
    // zhihu / weibo / xiaohongshu belong to a profile: no line of their own.
    assert.ok(!has(text, /^\S+ zhihu \[/m) && !has(text, /^ {2}platform zhihu/m), text)
    assert.ok(!has(text, /^ {2}platform weibo/m) && !has(text, /^ {2}platform xiaohongshu/m))
    // a login platform no profile lists is named once with its state word, and keeps its own line.
    assert.match(text, /^未归 profile 的登录平台: .*\btieba\b/m)
    assert.match(text, /^ {2}platform tieba/m)
    assert.ok(!/未归 profile 的登录平台: .*\bzhihu\b/.test(text))

    const detailed = renderResult('sources.status', await h.run({ detail: true }))
    assert.match(detailed, /^ {2}platform zhihu/m)
    assert.match(detailed, /^profile 工作 /m)
  } finally { h.cleanup() }
})

test('sources.status: an old browser, empty profiles, a throwing or a hanging loginProfiles render exactly as a browser without the method', async () => {
  const plain = boot(browserWith({}))
  let baseline: string
  try { const status = await plain.run({}); assert.equal('profiles' in status, false); baseline = renderResult('sources.status', status) } finally { plain.cleanup() }
  assert.match(baseline, /^ {2}platform zhihu/m)

  const cases: Array<[string, unknown, boolean]> = [
    ['throws', browserWith({ loginProfiles: async () => { throw new Error('boom') } }), false],
    ['throws synchronously', browserWith({ loginProfiles: () => { throw new Error('boom') } }), false],
    ['hangs', browserWith({ loginProfiles: () => new Promise(() => {}) }), false],
    ['empty', browserWith({ loginProfiles: async () => ({ profiles: [] }) }), true],
  ]
  for (const [name, browser, hasField] of cases) {
    const h = boot(browser)
    try {
      const started = Date.now()
      const status = await h.run({})
      assert.ok(Date.now() - started < 4000, name + ' must not delay by more than the 2 s budget')
      assert.equal('profiles' in status, hasField, name)
      assert.equal(renderResult('sources.status', status), baseline, name)
    } finally { h.cleanup() }
  }
  // No browser at all: no `profiles`, and the platform lines are still there.
  const none = boot(undefined)
  try {
    const status = await none.run({})
    assert.equal('profiles' in status, false)
    assert.doesNotMatch(renderResult('sources.status', status), /^profile |未归 profile/m)
  } finally { none.cleanup() }
})

test('sources.status: the effective strategy of each platform shows when it is not "single", with the scope the user set; the JSON field is declared', async () => {
  const plans: Record<string, any> = {
    zhihu: { mode: 'failover', candidates: [{ id: 'work', label: '工作' }, { id: 'home', label: '私人' }], scope: { source: 'user', profiles: ['work'] }, warm: false },
    weibo: { mode: 'fixed', candidates: [{ id: 'work', label: '工作' }], scope: { source: 'none', profiles: [] }, warm: true },
    xiaohongshu: { mode: 'single', candidates: [{ id: 'work', label: '工作' }], scope: { source: 'none', profiles: [] }, warm: false },
  }
  const asked: string[] = []
  const h = boot(browserWith({ loginProfiles: async () => VIEW, loginPlan: (input: { platform: string }) => { asked.push(input.platform); if (input.platform === 'patreon') throw new Error('boom'); return plans[input.platform] } }))
  try {
    const status = await h.run({})
    assert.ok(asked.includes('zhihu') && asked.includes('weibo'))
    assert.deepEqual(status.loginStrategy.scope, { source: 'user', profiles: ['work'] })
    assert.deepEqual(status.loginStrategy.platforms.find((p: any) => p.platform === 'zhihu'), { platform: 'zhihu', mode: 'failover', order: ['工作', '私人'], warm: false })
    assert.equal(status.loginStrategy.platforms.some((p: any) => p.platform === 'patreon'), false, 'a plan that throws is no plan')
    assert.ok(findAction('sources.status')!.output.properties.loginStrategy)
    const text = renderResult('sources.status', status)
    assert.match(text, /zhihu 可用 \[失败切换: 工作→私人\]/)
    assert.match(text, /weibo 需要登录（检查过） \[固定: 工作\]/)
    assert.match(text, /xiaohongshu 未检查 ·/, 'single: no tag')
    assert.doesNotMatch(text, /xiaohongshu 未检查 \[/)
    assert.match(text, /^范围（你设的）: 工作$/m)
  } finally { h.cleanup() }
  // Without loginPlan: no strategy field, no scope line, same lines as before.
  const old = boot(browserWith({ loginProfiles: async () => VIEW }))
  try {
    const status = await old.run({})
    assert.equal('loginStrategy' in status, false)
    assert.doesNotMatch(renderResult('sources.status', status), /失败切换|范围（你设的）|\[固定/)
  } finally { old.cleanup() }
})

test('sources.status: platforms a profile has only through a strategy follow the listed ones, marked, and are not repeated as unassigned', async () => {
  const view = {
    profiles: [{
      id: 'wsp', label: 'wsp', platforms: ['tieba', 'douyin'], strategyPlatforms: ['zhihu', 'tieba', 7], default: false, connected: 'yes',
      status: [{ platform: 'zhihu', action: 'search', state: 'needs_login', evidence: 'observed', at: '2026-12-01T10:00:00Z' }],
    }],
  }
  const h = boot(browserWith({ loginProfiles: async () => view }))
  try {
    const status = await h.run({})
    assert.deepEqual(status.profiles.profiles[0].strategyPlatforms, ['zhihu'], 'declared, cleaned, without what is already listed')
    const text = renderResult('sources.status', status)
    assert.match(text, /^profile wsp \(.*\): tieba 未检查 · douyin 未检查 · zhihu 需要登录（策略）$/m)
    assert.ok(!/未归 profile 的登录平台: .*\bzhihu\b/.test(text), text)
    assert.doesNotMatch(text, /^ {2}platform zhihu/m)
  } finally { h.cleanup() }
  // An older browser (no strategyPlatforms): no field, same line as before.
  const old = boot(browserWith({ loginProfiles: async () => ({ profiles: [{ ...view.profiles[0], strategyPlatforms: undefined }] }) }))
  try {
    const status = await old.run({})
    assert.equal('strategyPlatforms' in status.profiles.profiles[0], false)
    assert.match(renderResult('sources.status', status), /^profile wsp \(.*\): tieba 未检查 · douyin 未检查$/m)
  } finally { old.cleanup() }
})
