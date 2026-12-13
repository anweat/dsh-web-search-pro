/**
 * Own platforms (自有平台): the data model, its limits and the checks every write goes through.
 *
 * An own platform is a site the user can use and that needs a login (a company system, a self-hosted service, a subscribed database).
 * What sets it apart from a normal logged-in search is kept next to the platform: the rate that fits its environment, its login rules,
 * and its own paths and search entries. The agent writes this guide step by step, after asking the user for direction points.
 * Everything here is pure (no store, no browser), so the same checks serve the actions and the tests.
 * @module web-search-pro/own/model
 */

import { ActionArgError } from '../actions/types.ts'

/** An own platform id; also the `search.run platform=` value, the guide's key and the `platform` of login reports. */
export const OWN_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/
export const ENTRY_NAME_PATTERN = OWN_ID_PATTERN

export const SECTION_IDS = ['direction', 'paths', 'search', 'login', 'rate', 'notes', 'open'] as const
export type SectionId = typeof SECTION_IDS[number]
export const SECTION_TITLES: Readonly<Record<SectionId, string>> = {
  direction: '方向要点', paths: '路径', search: '搜索方法', login: '登录规则', rate: '限速', notes: '注意事项', open: '待确认',
}

export const SECTION_MAX_CHARS = 8_000
export const GUIDE_MAX_CHARS = 32_000
export const MAX_ENTRIES = 16
export const MAX_DOMAINS = 16

export interface RateStrategy {
  /** Requests in flight at once; undecided = 1. */
  concurrency?: number
  /** Least gap between the starts of two requests; undecided = 0. */
  minGapMs?: number
  /** Most requests started in any 60 seconds; undecided = no cap. */
  perMinute?: number
}

export interface LoginRules {
  /** A page that shows whether the login still holds (on the platform's domains). */
  checkUrl?: string
  /** Text that is on `checkUrl` while logged in. */
  loggedInMarker?: string
  /** Text that is on `checkUrl` (or on the page) when logged out. */
  loggedOutMarker?: string
}

/** A search page whose rows are read with CSS selectors in the rendered page. */
export interface HtmlEntry { kind: 'html'; url: string; item: string; title: string; link: string; text?: string }
/** A JSON interface: `items` is the dot path of the array, the others are dot paths inside one item (`$` = the root / the item itself). */
export interface JsonEntry { kind: 'json'; url: string; items: string; title: string; link: string; text?: string }
export type Entry = HtmlEntry | JsonEntry

export const DIRECTION_KEYS = ['find', 'paths', 'login', 'traffic'] as const
export type DirectionKey = typeof DIRECTION_KEYS[number]
export type DirectionPoints = Record<DirectionKey, string>
/** The four points, as the guide section labels them and as a missing list names them. */
export const DIRECTION_LABELS: Readonly<Record<DirectionKey, { line: string; short: string }>> = {
  find: { line: '找什么', short: '找什么' }, paths: { line: '重要路径', short: '路径' }, login: { line: '登录讲究', short: '登录' }, traffic: { line: '承受的访问量', short: '访问量' },
}
export const DIRECTION_POINT_MAX = 2_000

export interface OwnPlatform {
  id: string
  name: string
  /** One line: what the platform is and what it holds. */
  summary: string
  domains: string[]
  /** The dsh-browser AuthProfile (login file) every request of this platform goes through. */
  authProfile?: string
  /** Where the user logs in (it may be on another domain than `domains`: SSO). */
  loginUrl?: string
  rate: RateStrategy
  login: LoginRules
  guide: Partial<Record<SectionId, string>>
  entries: Record<string, Entry>
  /** The user's four answers (platforms.direction); the `direction` section is their rendering. Absent = not asked yet. */
  directionPoints?: DirectionPoints
}

/** A platform as stored: the newest version, or one asked for by number. */
export interface OwnPlatformRecord { version: number; updatedAt: string; note?: string; platform: OwnPlatform }

/** Run-time facts about a platform (not versioned, not part of the guide). */
export interface PlatformState {
  rateLimit?: { at: string; status?: number; backoffMs: number; until: string; detail?: string }
  login?: { state: 'ready' | 'needs_login'; at: string; code?: string }
}

export const rateDecided = (rate: RateStrategy): boolean => rate.concurrency !== undefined || rate.minGapMs !== undefined || rate.perMinute !== undefined

// ── domains ─────────────────────────────────────────────────────────────────

const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/

/** A host name in canonical form (lower case, no leading dot), or undefined when it is not one. */
export function normalizeDomain(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const d = raw.trim().toLowerCase().replace(/^\./, '')
  return d.length <= 253 && DOMAIN_PATTERN.test(d) ? d : undefined
}

/** True when `host` is `domain` or one of its subdomains. */
export const hostOnDomain = (host: string, domain: string): boolean => host === domain || host.endsWith('.' + domain)

export const hostOnDomains = (host: string, domains: readonly string[]): boolean => domains.some(domain => hostOnDomain(host.toLowerCase(), domain))

/** Whether the login file's allowed domain (`wiki.corp`, `corp`, `*.corp`) covers the platform's `domain`. */
export function domainCoveredBy(domain: string, allowed: readonly string[]): boolean {
  return allowed.some(rule => {
    const a = rule.trim().toLowerCase().replace(/^\*\./, '').replace(/^\./, '')
    return a !== '' && hostOnDomain(domain, a)
  })
}

/** The platform domains the login file does not cover (empty = all covered). */
export const uncoveredDomains = (domains: readonly string[], allowed: readonly string[]): string[] => domains.filter(domain => !domainCoveredBy(domain, allowed))

function parseUrl(url: string, template: boolean): URL | undefined {
  try { return new URL(template ? url.replace(/{query}/g, 'q') : url) } catch { return undefined }
}

/** Why `url` cannot be used as an address of a platform on `domains`, or undefined. A template may carry `{query}`. */
export function urlProblem(url: string, domains: readonly string[], what: string, template = false): string | undefined {
  const parsed = parseUrl(url, template)
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return what + ' must be an http(s) URL'
  if (parsed.username || parsed.password) return what + ' must not carry credentials'
  if (!hostOnDomains(parsed.hostname, domains)) return what + ' is on ' + parsed.hostname + ', which is outside the platform domains (' + domains.join(', ') + ')'
  return undefined
}

/** The platform whose domains cover this URL's host, among `platforms`. */
export function platformForUrl<T extends { domains: readonly string[] }>(platforms: readonly T[], url: string): T | undefined {
  const host = parseUrl(url, false)?.hostname.toLowerCase()
  return host === undefined ? undefined : platforms.find(platform => hostOnDomains(host, platform.domains))
}

// ── entries ─────────────────────────────────────────────────────────────────

function requireText(value: unknown, what: string, max: number): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) throw new ActionArgError(what + ' is required')
  if (text.length > max) throw new ActionArgError(what + ' is longer than ' + max + ' characters')
  return text
}

function optionalText(value: unknown, what: string, max: number): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return requireText(value, what, max)
}

/** `$` or `a.b.0.c`: no empty segment, no whitespace. */
function pathOf(value: unknown, what: string): string {
  const path = requireText(value, what, 200)
  if (path !== '$' && (/\s/.test(path) || path.split('.').some(segment => segment === ''))) throw new ActionArgError(what + ' must be a dot path like data.items or $ (no spaces, no empty parts)')
  return path
}

/** A complete entry from its parts, checked against the platform's domains. */
export function entryOf(input: Record<string, unknown>, domains: readonly string[]): Entry {
  const kind = input.kind
  if (kind !== 'html' && kind !== 'json') throw new ActionArgError('kind must be html or json')
  const url = requireText(input.url, 'url', 2_000)
  const problem = urlProblem(url, domains, 'url', true)
  if (problem) throw new ActionArgError(problem, 'An entry may only point at the platform domains; change the platform domains first (platforms.update) if the site really is elsewhere.')
  if (kind === 'html') {
    const text = optionalText(input.text, 'text', 500)
    return { kind, url, item: requireText(input.item, 'item', 500), title: requireText(input.title, 'title', 500), link: requireText(input.link, 'link', 500), ...text ? { text } : {} }
  }
  const text = input.text === undefined || input.text === '' ? undefined : pathOf(input.text, 'text')
  return { kind, url, items: pathOf(input.items, 'items'), title: pathOf(input.title, 'title'), link: pathOf(input.link, 'link'), ...text ? { text } : {} }
}

export function entryNameOf(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!ENTRY_NAME_PATTERN.test(name)) throw new ActionArgError('entry name must match ' + ENTRY_NAME_PATTERN.source + ' (lower case letters, digits, - and _)')
  return name
}

// ── the whole document ──────────────────────────────────────────────────────

export function idOf(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!OWN_ID_PATTERN.test(id)) throw new ActionArgError('id must match ' + OWN_ID_PATTERN.source + ' (lower case letters, digits, - and _; at most 32)')
  return id
}

export function domainsOf(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new ActionArgError('domains must be a non-empty array of host names')
  const out: string[] = []
  for (const raw of value) {
    const domain = normalizeDomain(raw)
    if (!domain) throw new ActionArgError('"' + String(raw) + '" is not a host name (write only the host, e.g. wiki.corp: no http:// and no path)')
    if (!out.includes(domain)) out.push(domain)
  }
  if (out.length > MAX_DOMAINS) throw new ActionArgError('at most ' + MAX_DOMAINS + ' domains')
  return out
}

export function loginUrlOf(value: unknown): string | undefined {
  const url = optionalText(value, 'loginUrl', 2_000)
  if (url === undefined) return undefined
  const parsed = parseUrl(url, false)
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) throw new ActionArgError('loginUrl must be an http(s) URL without credentials')
  return url
}

export function authProfileOf(value: unknown): string | undefined {
  const id = optionalText(value, 'authProfile', 64)
  if (id !== undefined && !/^[\w.-]+$/.test(id)) throw new ActionArgError('authProfile is the id of a dsh-browser AuthProfile (letters, digits, . _ -)')
  return id
}

export function rateOf(input: Record<string, unknown>): RateStrategy {
  const out: RateStrategy = {}
  const int = (value: unknown, name: string, min: number, max: number): number | undefined => {
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new ActionArgError(name + ' must be a whole number from ' + min + ' to ' + max)
    return value
  }
  const concurrency = int(input.concurrency, 'concurrency', 1, 16)
  const minGapMs = int(input.minGapMs, 'minGapMs', 0, 3_600_000)
  const perMinute = int(input.perMinute, 'perMinute', 1, 6_000)
  if (concurrency !== undefined) out.concurrency = concurrency
  if (minGapMs !== undefined) out.minGapMs = minGapMs
  if (perMinute !== undefined) out.perMinute = perMinute
  return out
}

export function loginRulesOf(input: Record<string, unknown>, domains: readonly string[]): LoginRules {
  const out: LoginRules = {}
  const checkUrl = optionalText(input.checkUrl, 'checkUrl', 2_000)
  if (checkUrl !== undefined) {
    const problem = urlProblem(checkUrl, domains, 'checkUrl')
    if (problem) throw new ActionArgError(problem)
    out.checkUrl = checkUrl
  }
  const inMarker = optionalText(input.loggedInMarker, 'loggedInMarker', 200)
  const outMarker = optionalText(input.loggedOutMarker, 'loggedOutMarker', 200)
  if (inMarker !== undefined) out.loggedInMarker = inMarker
  if (outMarker !== undefined) out.loggedOutMarker = outMarker
  return out
}

export function nameOf(value: unknown): string {
  const name = requireText(value, 'name', 60)
  if (/[\r\n]/.test(name)) throw new ActionArgError('name is one line')
  return name
}

export function summaryOf(value: unknown): string {
  const summary = requireText(value, 'summary', 200)
  if (/[\r\n]/.test(summary)) throw new ActionArgError('summary is one line (what the platform is and what it holds)')
  return summary
}

export function sectionOf(value: unknown): SectionId {
  if (!(SECTION_IDS as readonly unknown[]).includes(value)) throw new ActionArgError('section must be one of ' + SECTION_IDS.join(', ') + ' (' + SECTION_IDS.map(id => SECTION_TITLES[id]).join(' / ') + ')')
  return value as SectionId
}

/** Checks the limits that span several fields of one document; throws ActionArgError. */
export function checkDocument(platform: OwnPlatform): void {
  for (const id of SECTION_IDS) {
    const text = platform.guide[id]
    // The direction section is the four labelled answers: its labels come on top of the 4 x 2000 characters of the answers.
    const max = id === 'direction' ? SECTION_MAX_CHARS + 200 : SECTION_MAX_CHARS
    if (text !== undefined && text.length > max) throw new ActionArgError('section ' + id + ' would be ' + text.length + ' characters; the limit is ' + SECTION_MAX_CHARS, 'Keep a section to the facts that help the next use; move detail out or shorten it.')
  }
  const total = SECTION_IDS.reduce((sum, id) => sum + (platform.guide[id]?.length ?? 0), 0)
  if (total > GUIDE_MAX_CHARS) throw new ActionArgError('the whole guide would be ' + total + ' characters; the limit is ' + GUIDE_MAX_CHARS, 'Shorten sections with platforms.note mode=replace.')
  const names = Object.keys(platform.entries)
  if (names.length > MAX_ENTRIES) throw new ActionArgError('at most ' + MAX_ENTRIES + ' entries')
  for (const name of names) {
    const problem = urlProblem(platform.entries[name]!.url, platform.domains, 'entry ' + name + ' url', true)
    if (problem) throw new ActionArgError(problem)
  }
  if (platform.login.checkUrl) {
    const problem = urlProblem(platform.login.checkUrl, platform.domains, 'login.checkUrl')
    if (problem) throw new ActionArgError(problem)
  }
}

/** Joins a note into a section: `replace` swaps the text, `append` adds a paragraph. Empty text clears the section. */
export function applyNote(current: string | undefined, text: string, mode: 'replace' | 'append'): string | undefined {
  const next = mode === 'append' && current ? current.trimEnd() + '\n' + text.trim() : text.trim()
  return next === '' ? undefined : next
}

// ── the direction gate ──────────────────────────────────────────────────────

/** The points of the user's direction that are not recorded yet (all four when none was ever recorded). */
export const missingDirection = (platform: Pick<OwnPlatform, 'directionPoints'>): DirectionKey[] => DIRECTION_KEYS.filter(key => !platform.directionPoints?.[key]?.trim())

/** A platform is awaiting direction until the user's answers to all four questions are recorded. */
export const awaitingDirection = (platform: Pick<OwnPlatform, 'directionPoints'>): boolean => missingDirection(platform).length > 0

export const missingText = (platform: Pick<OwnPlatform, 'directionPoints'>): string => missingDirection(platform).map(key => DIRECTION_LABELS[key].short).join('、')

export const DIRECTION_QUESTIONS = '要在这个平台上找什么；哪些空间或路径重要；登录有什么讲究；这个环境能承受多大的访问量'

/** The four answers as checked from a call: each a non-empty string of at most 2000 characters. */
export function directionOf(input: Record<string, unknown>): DirectionPoints {
  const out = {} as DirectionPoints
  for (const key of DIRECTION_KEYS) {
    const text = typeof input[key] === 'string' ? (input[key] as string).trim() : ''
    if (!text) throw new ActionArgError(key + ' is required: the user\'s answer to "' + DIRECTION_LABELS[key].line + '"', 'Ask the user all four questions first (' + DIRECTION_QUESTIONS + '); if they say they do not know a point, write that ("用户：不清楚"), but only after asking.')
    if (text.length > DIRECTION_POINT_MAX) throw new ActionArgError(key + ' is longer than ' + DIRECTION_POINT_MAX + ' characters')
    out[key] = text
  }
  return out
}

/** The `direction` section as four labelled lines. */
export const directionText = (points: DirectionPoints): string => DIRECTION_KEYS.map(key => DIRECTION_LABELS[key].line + '：' + points[key]).join('\n')

/** Raised, before any request is sent, by every way of reading an own platform that is still waiting for the user's direction points. */
export class PlatformNeedsDirectionError extends Error {
  readonly hint = '先问用户这四个问题并结束这一轮；用户答复后用 platforms.direction 记下他的回答，再探索。'
  constructor(readonly platformId: string, name: string, missing: string) {
    super('自有平台 ' + platformId + '（' + name + '）还在等待方向要点（缺 ' + missing + '），所以这次没有访问它。请现在就问用户这四个问题——' + DIRECTION_QUESTIONS + '——然后结束这一轮，等用户回答。用户答复了四点之后，用 platforms.direction 记下用户的回答，再开始探索。不要自己回答这四个问题，也不要用猜测填；只说了要找什么的第一条消息不够。')
    this.name = 'PlatformNeedsDirectionError'
  }
}

/** Throws {@link PlatformNeedsDirectionError} while the platform is waiting for direction points. */
export function requireDirection(platform: OwnPlatform): void {
  if (awaitingDirection(platform)) throw new PlatformNeedsDirectionError(platform.id, platform.name, missingText(platform))
}
