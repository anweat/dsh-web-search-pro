/**
 * The login profiles of dsh-browser as `sources.status` shows them: the output schema, a copy of the browser's view reduced to the
 * documented fields, and the text lines that group the login platforms by Chrome profile.
 * @module web-search-pro/actions/login-profiles
 */

import type { BrowserService, LoginPlan, LoginProfilesView, LoginStatusRow } from '../browser-service.ts'
import { readLoginPlan } from '../login-profile.ts'
import type { ProviderReport } from '../router.ts'
import type { OutputNode } from './types.ts'

const ROW_SCHEMA: OutputNode = {
  type: 'object', additionalProperties: false,
  properties: {
    platform: { type: 'string', required: true }, action: { type: 'string', required: true }, state: { type: 'string', required: true }, evidence: { type: 'string', required: true },
    at: { type: 'string', required: true }, lastOkAt: { type: 'string' }, code: { type: 'string' },
  },
}

/** `profiles` of `sources.status`: the browser's own login profiles (present only when the browser has the method). */
export const LOGIN_PROFILES_SCHEMA: OutputNode = {
  type: 'object', additionalProperties: false,
  properties: {
    defaultProfile: { type: 'string' },
    profiles: {
      type: 'array', required: true,
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'string', required: true }, label: { type: 'string', required: true }, opencliProfile: { type: 'string' },
          platforms: { type: 'array', required: true, items: { type: 'string' } }, strategyPlatforms: { type: 'array', items: { type: 'string' } }, default: { type: 'boolean', required: true },
          connected: { type: 'string', required: true }, contextId: { type: 'string' }, status: { type: 'array', required: true, items: ROW_SCHEMA },
        },
      },
    },
  },
}

/** `loginStrategy` of `sources.status`: how the browser spreads each login platform over its profiles, and the scope the user set. */
export const LOGIN_STRATEGY_SCHEMA: OutputNode = {
  type: 'object', additionalProperties: false,
  properties: {
    scope: { type: 'object', additionalProperties: false, properties: { source: { type: 'string', required: true }, profiles: { type: 'array', required: true, items: { type: 'string' } } } },
    platforms: {
      type: 'array', required: true,
      items: { type: 'object', additionalProperties: false, properties: { platform: { type: 'string', required: true }, mode: { type: 'string', required: true }, order: { type: 'array', required: true, items: { type: 'string' } }, warm: { type: 'boolean', required: true } } },
    },
  },
}

export interface LoginStrategyView {
  scope?: { source: string; profiles: string[] }
  platforms: { platform: string; mode: string; order: string[]; warm: boolean }[]
}

/** The browser's plan for each platform (in parallel, each with the plan's own short budget); undefined when the browser has no plans. */
export async function readLoginStrategy(browser: BrowserService | undefined, platforms: Iterable<string>): Promise<LoginStrategyView | undefined> {
  if (typeof browser?.loginPlan !== 'function') return undefined
  const names = [...new Set(platforms)]
  const plans = await Promise.all(names.map(async platform => [platform, await readLoginPlan(browser, platform)] as const))
  // A plan that has only the implicit candidate is no profile strategy: it does not appear.
  const known = plans.filter((entry): entry is readonly [string, LoginPlan] => entry[1] !== undefined && entry[1].candidates.some(c => !c.implicit))
  if (!known.length) return undefined
  const scoped = known.find(([, plan]) => plan.scope.source !== 'none' && plan.scope.profiles.length)?.[1]
  return {
    ...scoped ? { scope: { source: scoped.scope.source, profiles: scoped.scope.profiles } } : {},
    platforms: known.map(([platform, plan]) => ({ platform, mode: plan.mode, order: plan.candidates.filter(c => !c.implicit).map(c => c.label), warm: plan.warm })),
  }
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)

/** The browser's view reduced to the declared fields (the strict output schema must never fail on a field the browser adds). */
export function cleanLoginProfiles(view: LoginProfilesView): LoginProfilesView {
  const rows = (list: unknown): LoginStatusRow[] => (Array.isArray(list) ? list : []).flatMap((row): LoginStatusRow[] => {
    const r = row as Partial<LoginStatusRow> | null
    if (!r || !text(r.platform)) return []
    return [{
      platform: r.platform!, action: 'search', state: (text(r.state) ?? 'unknown') as LoginStatusRow['state'], evidence: r.evidence === 'checked' ? 'checked' : 'observed', at: text(r.at) ?? '',
      ...text(r.lastOkAt) ? { lastOkAt: r.lastOkAt! } : {}, ...text(r.code) ? { code: r.code! } : {},
    }]
  })
  return {
    ...text(view.defaultProfile) ? { defaultProfile: view.defaultProfile! } : {},
    profiles: (Array.isArray(view.profiles) ? view.profiles : []).flatMap(p => (p && text(p.id) ? [{
      id: p.id, label: text(p.label) ?? p.id, ...text(p.opencliProfile) ? { opencliProfile: p.opencliProfile! } : {},
      platforms: (Array.isArray(p.platforms) ? p.platforms : []).filter((x): x is string => typeof x === 'string'), default: p.default === true,
      ...strategyOf(p),
      connected: p.connected === 'yes' || p.connected === 'no' ? p.connected : 'unknown' as const, ...text(p.contextId) ? { contextId: p.contextId! } : {}, status: rows(p.status),
    }] : [])),
  }
}

/** `strategyPlatforms` reduced to strings, without the ones already in `platforms`; absent when none (an older browser). */
function strategyOf(p: LoginProfilesView['profiles'][number]): { strategyPlatforms?: string[] } {
  const own = new Set(Array.isArray(p.platforms) ? p.platforms : [])
  const list = (Array.isArray(p.strategyPlatforms) ? p.strategyPlatforms : []).filter((x): x is string => typeof x === 'string' && !own.has(x))
  return list.length ? { strategyPlatforms: [...new Set(list)] } : {}
}

const STATE_WORD: Readonly<Record<string, string>> = { ready: '可用', needs_login: '需要登录', unverified: '未确认', blocked: '被拦', unknown: '未检查' }
const CONNECTED_WORD: Readonly<Record<string, string>> = { yes: '已连接', no: '未连接', unknown: '连接未知' }

/** Platforms that appear in a profile. */
export function profilePlatforms(view: LoginProfilesView | undefined): Set<string> {
  return new Set((view?.profiles ?? []).flatMap(p => [...p.platforms, ...p.strategyPlatforms ?? []]))
}

/** `[失败切换: 工作→个人]` / `[固定: 工作]`; nothing for a single profile or when the browser says nothing. */
function strategyTag(entry: LoginStrategyView['platforms'][number] | undefined): string {
  if (!entry || entry.mode === 'single' || !entry.order.length) return ''
  return ' [' + (entry.mode === 'failover' ? '失败切换: ' + entry.order.join('→') : '固定: ' + entry.order[0]) + ']'
}

/** One line per profile: where it is, whether it is connected, and the state of each of its platforms. */
export function profileLine(profile: LoginProfilesView['profiles'][number], strategy?: LoginStrategyView): string {
  const head = [profile.opencliProfile ? 'opencli ' + profile.opencliProfile : undefined, CONNECTED_WORD[profile.connected] ?? '连接未知', profile.default ? '默认' : undefined].filter(Boolean).join(', ')
  const cell = (platform: string, mark: string): string => {
    const row = profile.status.find(r => r.platform === platform && r.action === 'search')
    return platform + ' ' + (row ? STATE_WORD[row.state] ?? '未检查' : '未检查') + (row?.evidence === 'checked' ? '（检查过）' : '') + strategyTag(strategy?.platforms.find(p => p.platform === platform)) + mark
  }
  const platforms = [...profile.platforms.map(platform => cell(platform, '')), ...(profile.strategyPlatforms ?? []).filter(p => !profile.platforms.includes(p)).map(platform => cell(platform, '（策略）'))]
  return 'profile ' + profile.label + ' (' + head + '): ' + (platforms.join(' · ') || '没有指定平台')
}

/** The platform providers that need a login (their chain has a backend that runs in the user's own browser session). */
export function loginPlatformRoutes(providers: readonly ProviderReport[] | undefined): ProviderReport[] {
  return (providers ?? []).filter(p => p.kind === 'platform' && (!!p.needsBrowser || (p.chain ?? []).some(leg => leg.kind === 'opencli' || leg.kind === 'browser-opencli' || leg.kind === 'browser-search')))
}

const READINESS_WORD: Readonly<Record<string, string>> = { ready: '可用', login_unverified: '未确认', needs_login: '需要登录', unavailable: '不可用' }

/** The profile lines and the line for the login platforms no profile lists. */
export function profileSummaryLines(view: LoginProfilesView, providers: readonly ProviderReport[] | undefined, strategy?: LoginStrategyView): string[] {
  const listed = profilePlatforms(view)
  const lines = view.profiles.map(profile => profileLine(profile, strategy))
  if (strategy?.scope?.source === 'user') lines.push('范围（你设的）: ' + strategy.scope.profiles.map(id => view.profiles.find(p => p.id === id)?.label ?? id).join('、'))
  const loose = loginPlatformRoutes(providers).filter(p => !listed.has(p.route))
  if (loose.length) lines.push('未归 profile 的登录平台: ' + loose.map(p => p.route + ' ' + (p.readiness.state ? READINESS_WORD[p.readiness.state] ?? p.readiness.state : p.readiness.available ? '可用' : '不可用')).join(' · '))
  return lines
}
