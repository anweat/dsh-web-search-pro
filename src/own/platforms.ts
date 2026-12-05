/**
 * Storage and edits of own platforms in the plugin's store.db. Every write stores a NEW version of the whole document; the newest is the
 * current one; a revert is a new version that copies an old one. Run-time state (the last rate-limit event, the last login outcome) is kept
 * apart and is not versioned.
 * @module web-search-pro/own/platforms
 */

import type { Store } from '../store.ts'
import { ActionArgError, ActionNotFoundError } from '../actions/types.ts'
import {
  applyNote, authProfileOf, awaitingDirection, DIRECTION_QUESTIONS, directionOf, directionText, missingText, rateDecided, checkDocument, domainsOf, entryNameOf, entryOf, idOf, loginRulesOf, loginUrlOf, nameOf, platformForUrl, rateOf, sectionOf, summaryOf,
  type LoginRules, type OwnPlatform, type OwnPlatformRecord, type PlatformState, type RateStrategy,
} from './model.ts'

export interface PlatformEdit {
  name?: string
  summary?: string
  domains?: string[]
  /** `''` clears it. */
  authProfile?: string
  /** `''` clears it. */
  loginUrl?: string
}

function parse(doc: string): OwnPlatform {
  return JSON.parse(doc) as OwnPlatform
}

export class OwnPlatforms {
  /** `source` prefixes the note of every version this instance writes (`card: direction`), so history shows who made a change. */
  constructor(private readonly store: Store, private readonly source?: string) {}

  /** The same platforms, with every write noted as made by `source` (the settings card's own clicks). */
  withSource(source: string): OwnPlatforms {
    return new OwnPlatforms(this.store, source)
  }

  /** The newest version of every platform, by id. */
  list(): OwnPlatformRecord[] {
    // A store double without own-platform support (an old test stub) has none.
    if (typeof this.store.platformsLatest !== 'function') return []
    return this.store.platformsLatest().flatMap(row => { try { return [recordOf(row)] } catch { return [] } })
  }

  get(id: string): OwnPlatformRecord | undefined {
    const row = this.store.platformVersion(id)
    try { return row ? recordOf(row) : undefined } catch { return undefined }
  }

  require(id: string): OwnPlatformRecord {
    const record = this.get(idOf(id))
    if (!record) throw new ActionNotFoundError('no own platform ' + id, 'platforms.list shows the platforms there are; platforms.create makes a new one.')
    return record
  }

  history(id: string, limit = 10): { version: number; at: string; note?: string }[] {
    return this.store.platformHistory(id, limit).map(row => ({ version: row.version, at: row.createdAt, ...row.note ? { note: row.note } : {} }))
  }

  /** The platform whose domains cover this URL. */
  forUrl(url: string): OwnPlatformRecord | undefined {
    return platformForUrl(this.list().map(record => ({ record, domains: record.platform.domains })), url)?.record
  }

  create(input: { id: string; name: string; summary: string; domains: string[]; authProfile?: string; loginUrl?: string }): OwnPlatformRecord {
    const id = idOf(input.id)
    if (this.get(id)) throw new ActionArgError('own platform ' + id + ' already exists', 'platforms.update changes it; platforms.guide shows it.')
    const authProfile = authProfileOf(input.authProfile)
    const loginUrl = loginUrlOf(input.loginUrl)
    const platform: OwnPlatform = {
      id, name: nameOf(input.name), summary: summaryOf(input.summary), domains: domainsOf(input.domains),
      ...authProfile ? { authProfile } : {}, ...loginUrl ? { loginUrl } : {},
      rate: {}, login: {}, guide: {}, entries: {},
    }
    return this.put(platform, 'created')
  }

  update(id: string, edit: PlatformEdit): OwnPlatformRecord {
    return this.mutate(id, 'updated ' + Object.keys(edit).join(', '), platform => {
      if (edit.name !== undefined) platform.name = nameOf(edit.name)
      if (edit.summary !== undefined) platform.summary = summaryOf(edit.summary)
      if (edit.domains !== undefined) platform.domains = domainsOf(edit.domains)
      if (edit.authProfile !== undefined) { const value = authProfileOf(edit.authProfile); if (value) platform.authProfile = value; else delete platform.authProfile }
      if (edit.loginUrl !== undefined) { const value = loginUrlOf(edit.loginUrl); if (value) platform.loginUrl = value; else delete platform.loginUrl }
    })
  }

  /** Records the user's four answers (replacing earlier ones): the gate opens, and the `direction` section shows them as four labelled lines. */
  direction(id: string, input: Record<string, unknown>): OwnPlatformRecord {
    const points = directionOf(input)
    return this.mutate(id, 'direction', platform => { platform.directionPoints = points; platform.guide.direction = directionText(points) })
  }

  note(id: string, section: unknown, text: string, mode: 'replace' | 'append'): OwnPlatformRecord {
    const sectionId = sectionOf(section)
    if (sectionId === 'direction') throw new ActionArgError('section direction is written only by platforms.direction {id, find, paths, login, traffic}: it records the USER\'s answers to the four questions', 'Ask the user (' + DIRECTION_QUESTIONS + '), end the turn, then call platforms.direction with their answers.')
    if (mode !== 'replace' && mode !== 'append') throw new ActionArgError('mode must be replace or append')
    return this.mutate(id, mode + ' ' + sectionId, platform => {
      const next = applyNote(platform.guide[sectionId], String(text ?? ''), mode)
      if (next === undefined) delete platform.guide[sectionId]; else platform.guide[sectionId] = next
    })
  }

  entry(id: string, name: unknown, input: Record<string, unknown>): OwnPlatformRecord {
    const entryName = entryNameOf(name)
    return this.mutate(id, 'entry ' + entryName, platform => { platform.entries[entryName] = entryOf(input, platform.domains) })
  }

  removeEntry(id: string, name: unknown): OwnPlatformRecord {
    const entryName = entryNameOf(name)
    return this.mutate(id, 'removed entry ' + entryName, platform => {
      if (!platform.entries[entryName]) throw new ActionNotFoundError('no entry ' + entryName + ' on ' + platform.id, 'Entries: ' + (Object.keys(platform.entries).join(', ') || 'none'))
      delete platform.entries[entryName]
    })
  }

  /** Sets the given rate fields; a field passed as `null`-free number replaces, unnamed fields stay as they are. */
  rate(id: string, input: Record<string, unknown>): OwnPlatformRecord {
    const next = rateOf(input)
    if (!Object.keys(next).length) throw new ActionArgError('give at least one of concurrency, minGapMs, perMinute')
    return this.mutate(id, 'rate ' + Object.keys(next).join(', '), platform => { platform.rate = { ...platform.rate, ...next } as RateStrategy })
  }

  /** Sets the whole rate: a field that is absent or null becomes undecided (the settings card's form), and all three may be cleared. */
  replaceRate(id: string, input: Record<string, unknown>): OwnPlatformRecord {
    const next = rateOf(input)
    return this.mutate(id, Object.keys(next).length ? 'rate ' + Object.keys(next).join(', ') : 'rate cleared', platform => { platform.rate = next })
  }

  login(id: string, input: Record<string, unknown>): OwnPlatformRecord {
    return this.mutate(id, 'login rules', platform => {
      const next = loginRulesOf(input, platform.domains)
      if (!Object.keys(next).length) throw new ActionArgError('give at least one of checkUrl, loggedInMarker, loggedOutMarker')
      platform.login = { ...platform.login, ...next } as LoginRules
    })
  }

  /** A new version that copies version `version`. */
  revert(id: string, version: number): OwnPlatformRecord {
    const platformId = idOf(id)
    this.require(platformId)
    const row = this.store.platformVersion(platformId, version)
    if (!row) throw new ActionNotFoundError('no version ' + version + ' of ' + platformId + ' (kept: ' + this.history(platformId, 50).map(h => h.version).join(', ') + ')')
    return this.put(parse(row.doc), 'reverted to version ' + version)
  }

  remove(id: string): boolean {
    return this.store.platformDelete(idOf(id))
  }

  state(id: string): PlatformState {
    try { return JSON.parse(this.store.platformStateGet(id) ?? '{}') as PlatformState } catch { return {} }
  }

  setState(id: string, patch: Partial<PlatformState>): void {
    if (!this.store.platformVersion(id)) return
    this.store.platformStateSet(id, JSON.stringify({ ...this.state(id), ...patch }))
  }

  private mutate(id: string, note: string, edit: (platform: OwnPlatform) => void): OwnPlatformRecord {
    const current = this.require(id)
    const platform = structuredClone(current.platform)
    edit(platform)
    return this.put(platform, note)
  }

  private put(platform: OwnPlatform, note: string): OwnPlatformRecord {
    checkDocument(platform)
    const noted = this.source ? this.source + ': ' + note : note
    const version = this.store.platformAppend(platform.id, JSON.stringify(platform), noted)
    if (!version) throw new ActionArgError('the store is closed; nothing was saved')
    return { version, updatedAt: new Date().toISOString(), note: noted, platform }
  }

  /** Each platform's login state for `sources.status`. */
  statuses(): OwnPlatformStatus[] {
    return this.list().map(({ platform }) => ({ id: platform.id, name: platform.name, state: loginStateText(platform, this.state(platform.id)) }))
  }

  /** One line per platform for `web_index`. */
  indexLines(limit = 12): string[] {
    const records = this.list()
    return [...records.slice(0, limit).map(record => lineOf(record.platform, this.state(record.platform.id))), ...records.length > limit ? ['… and ' + (records.length - limit) + ' more (platforms.list)'] : []]
  }
}

function recordOf(row: { version: number; doc: string; note: string | null; createdAt: string }): OwnPlatformRecord {
  return { version: row.version, updatedAt: row.createdAt, ...row.note ? { note: row.note } : {}, platform: normalized(parse(row.doc)) }
}

/** A stored document with every field present, whatever an older or hand-edited version left out. */
function normalized(platform: OwnPlatform): OwnPlatform {
  return { ...platform, rate: platform.rate ?? {}, login: platform.login ?? {}, guide: platform.guide ?? {}, entries: platform.entries ?? {}, domains: platform.domains ?? [] }
}

export interface OwnPlatformStatus { id: string; name: string; state: string }

/** `自有平台: wiki 可用 · jira 需要登录（登录文件已失效）`. */
export const ownPlatformsLine = (items: readonly OwnPlatformStatus[]): string => '自有平台: ' + items.map(item => item.id + ' ' + item.state).join(' · ')

export const loginStateText = (platform: OwnPlatform, state: PlatformState): string => {
  if (!platform.authProfile) return '未绑定登录文件'
  if (state.login?.state === 'needs_login') return '需要登录（登录文件已失效）'
  if (state.login?.state === 'ready') return '可用'
  return '未验证'
}

/** `wiki — Company wiki: pages and spaces · 可用 · 限速已定 · 入口 2`. */
export function lineOf(platform: OwnPlatform, state: PlatformState): string {
  const entries = Object.keys(platform.entries)
  const rate = rateDecided(platform.rate)
  return platform.id + ' — ' + platform.name + '：' + platform.summary + (awaitingDirection(platform) ? ' · 等待方向要点：缺 ' + missingText(platform) : '') + ' · ' + loginStateText(platform, state) + ' · 限速' + (rate ? '已定' : '未定') + ' · 入口 ' + (entries.length ? entries.join('/') : '无')
}

