/**
 * The login profiles of dsh-browser as `sources.status` shows them: the output schema, a copy of the browser's view reduced to the
 * documented fields, and the text lines that group the login platforms by Chrome profile.
 * @module web-search-pro/actions/login-profiles
 */

import type { LoginProfilesView, LoginStatusRow } from '../browser-service.ts'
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
          platforms: { type: 'array', required: true, items: { type: 'string' } }, default: { type: 'boolean', required: true },
          connected: { type: 'string', required: true }, contextId: { type: 'string' }, status: { type: 'array', required: true, items: ROW_SCHEMA },
        },
      },
    },
  },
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
      connected: p.connected === 'yes' || p.connected === 'no' ? p.connected : 'unknown' as const, ...text(p.contextId) ? { contextId: p.contextId! } : {}, status: rows(p.status),
    }] : [])),
  }
}

const STATE_WORD: Readonly<Record<string, string>> = { ready: '可用', needs_login: '需要登录', unverified: '未确认', blocked: '被拦', unknown: '未检查' }
const CONNECTED_WORD: Readonly<Record<string, string>> = { yes: '已连接', no: '未连接', unknown: '连接未知' }

/** Platforms that appear in a profile. */
export function profilePlatforms(view: LoginProfilesView | undefined): Set<string> {
  return new Set((view?.profiles ?? []).flatMap(p => p.platforms))
}

/** One line per profile: where it is, whether it is connected, and the state of each of its platforms. */
export function profileLine(profile: LoginProfilesView['profiles'][number]): string {
  const head = [profile.opencliProfile ? 'opencli ' + profile.opencliProfile : undefined, CONNECTED_WORD[profile.connected] ?? '连接未知', profile.default ? '默认' : undefined].filter(Boolean).join(', ')
  const platforms = profile.platforms.map(platform => {
    const row = profile.status.find(r => r.platform === platform && r.action === 'search')
    return platform + ' ' + (row ? STATE_WORD[row.state] ?? '未检查' : '未检查') + (row?.evidence === 'checked' ? '（检查过）' : '')
  })
  return 'profile ' + profile.label + ' (' + head + '): ' + (platforms.join(' · ') || '没有指定平台')
}

/** The platform providers that need a login (their chain has a backend that runs in the user's own browser session). */
export function loginPlatformRoutes(providers: readonly ProviderReport[] | undefined): ProviderReport[] {
  return (providers ?? []).filter(p => p.kind === 'platform' && (!!p.needsBrowser || (p.chain ?? []).some(leg => leg.kind === 'opencli' || leg.kind === 'browser-opencli' || leg.kind === 'browser-search')))
}

const READINESS_WORD: Readonly<Record<string, string>> = { ready: '可用', login_unverified: '未确认', needs_login: '需要登录', unavailable: '不可用' }

/** The profile lines and the line for the login platforms no profile lists. */
export function profileSummaryLines(view: LoginProfilesView, providers: readonly ProviderReport[] | undefined): string[] {
  const listed = profilePlatforms(view)
  const lines = view.profiles.map(profileLine)
  const loose = loginPlatformRoutes(providers).filter(p => !listed.has(p.route))
  if (loose.length) lines.push('未归 profile 的登录平台: ' + loose.map(p => p.route + ' ' + (p.readiness.state ? READINESS_WORD[p.readiness.state] ?? p.readiness.state : p.readiness.available ? '可用' : '不可用')).join(' · '))
  return lines
}
