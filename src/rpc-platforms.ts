/**
 * The `platforms.*` endpoints of the settings card's RPC channel: the own platforms (自有平台), listed and edited by the user. They call
 * the same store functions as the `platforms.*` actions, so every check is the actions' check; they skip only the agent approval (the user
 * clicked), and store each version with a `card: ...` note. A refusal is a value, never a throw.
 * @module web-search-pro/rpc-platforms
 */

import type { Store } from './store.ts'
import { ActionNotFoundError } from './actions/types.ts'
import { ownRuntimeOf } from './own/runtime.ts'
import { awaitingDirection, DIRECTION_KEYS, missingDirection, SECTION_IDS, SECTION_TITLES, type OwnPlatformRecord } from './own/model.ts'
import type { PlatformDetail, PlatformLoginState, PlatformRow, PlatformsList, PlatformsRemoved } from './rpc-types.ts'

export type PlatformsResult = { ok: true; value: unknown } | { ok: false; error: { code: 'bad-request' | 'not-found'; message: string; details: Record<string, unknown> } }

export interface PlatformsServices {
  store?: Store
  /** Tells the search router that the set of platforms changed (what the actions do after a revert or a remove). */
  syncPlatforms?: () => void
}

export const PLATFORM_ENDPOINTS = ['platforms.list', 'platforms.detail', 'platforms.setDirection', 'platforms.setRate', 'platforms.revert', 'platforms.remove'] as const

const fail = (code: 'bad-request' | 'not-found', message: string): PlatformsResult => ({ ok: false, error: { code, message: message.slice(0, 500), details: {} } })

function loginStateOf(record: OwnPlatformRecord, state: ReturnType<ReturnType<typeof ownRuntimeOf>['platforms']['state']>): PlatformLoginState {
  if (!record.platform.authProfile) return 'unbound'
  return state.login?.state ?? 'unverified'
}

function rowOf(record: OwnPlatformRecord, state: Parameters<typeof loginStateOf>[1]): PlatformRow {
  const { platform } = record
  return {
    id: platform.id, name: platform.name, summary: platform.summary, loginState: loginStateOf(record, state),
    rateDecided: platform.rate.concurrency !== undefined || platform.rate.minGapMs !== undefined || platform.rate.perMinute !== undefined,
    awaitingDirection: awaitingDirection(platform), missing: missingDirection(platform), entryCount: Object.keys(platform.entries).length,
    version: record.version, updatedAt: record.updatedAt,
  }
}

/** Handles a `platforms.*` endpoint; the caller has checked the name is one of {@link PLATFORM_ENDPOINTS}. */
export function platformsEndpoint(endpoint: string, payload: Record<string, unknown>, services: PlatformsServices): PlatformsResult {
  const { store } = services
  if (!store) return fail('not-found', 'own platforms are not available')
  try {
    const runtime = ownRuntimeOf(store)
    const platforms = runtime.platforms
    // The user's clicks: same functions, versions noted as coming from the card.
    const card = platforms.withSource('card')
    const list = (): PlatformsList => ({ platforms: platforms.list().map(record => rowOf(record, platforms.state(record.platform.id))) })
    const detail = (record: OwnPlatformRecord): PlatformDetail => {
      const { platform } = record
      const state = platforms.state(platform.id)
      return {
        ...rowOf(record, state),
        domains: platform.domains,
        ...platform.authProfile ? { authProfile: platform.authProfile } : {}, ...platform.loginUrl ? { loginUrl: platform.loginUrl } : {},
        direction: Object.fromEntries(DIRECTION_KEYS.map(key => [key, platform.directionPoints?.[key] ?? ''])) as PlatformDetail['direction'],
        rate: platform.rate, loginRules: platform.login,
        sections: SECTION_IDS.filter(id => id !== 'direction').map(id => ({ id, title: SECTION_TITLES[id], text: platform.guide[id] ?? '' })),
        entries: Object.entries(platform.entries).map(([name, entry]) => ({ name, kind: entry.kind, url: entry.url, ...entry.kind === 'html' ? { item: entry.item } : { items: entry.items }, title: entry.title, link: entry.link, ...entry.text ? { text: entry.text } : {} })),
        ...state.rateLimit ? { rateLimit: state.rateLimit } : {},
        history: platforms.history(platform.id, 30),
      }
    }
    const id = typeof payload.id === 'string' ? payload.id : ''
    switch (endpoint) {
      case 'platforms.list': return { ok: true, value: list() }
      case 'platforms.detail': return { ok: true, value: detail(platforms.require(id)) }
      case 'platforms.setDirection': {
        const { find, paths, login, traffic } = payload
        return { ok: true, value: detail(card.direction(id, { find, paths, login, traffic })) }
      }
      case 'platforms.setRate': {
        const { concurrency, minGapMs, perMinute } = payload
        return { ok: true, value: detail(card.replaceRate(id, { concurrency, minGapMs, perMinute })) }
      }
      case 'platforms.revert': {
        if (typeof payload.version !== 'number' || !Number.isInteger(payload.version) || payload.version < 1) return fail('bad-request', 'version must be a version number of the platform (a whole number from 1)')
        const record = card.revert(id, payload.version)
        services.syncPlatforms?.()
        return { ok: true, value: detail(record) }
      }
      case 'platforms.remove': {
        const removed = card.remove(id)
        services.syncPlatforms?.()
        const value: PlatformsRemoved = { removed, ...list() }
        return { ok: true, value }
      }
      default: return fail('not-found', 'unknown endpoint: ' + endpoint)
    }
  } catch (error) {
    return fail(error instanceof ActionNotFoundError ? 'not-found' : 'bad-request', String(error instanceof Error ? error.message : error))
  }
}
