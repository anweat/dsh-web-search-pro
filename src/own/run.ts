/**
 * Running an own platform: one search through an entry, one page read, the judgement of "is the login still good", and what is reported
 * about it. Every request goes through the browser with the platform's AuthProfile; the caller holds the rate gate's ticket.
 * @module web-search-pro/own/run
 */

import type { WebSearchSource } from '@deepseek-ai/dsh-web'
import { EngineError, type LoginSuggestion } from '../engine-error.ts'
import { attachSuggestions, isCancelled, loginOutcomeOf, suggestionsText } from '../login-profile.ts'
import { requireBrowser } from '../browser-access.ts'
import type { BrowserService } from '../browser-service.ts'
import type { PlatformSearchSpec } from '../platform-search.ts'
import { sourcesOfSearchPage } from '../search-page.ts'
import { SAVE_LOGIN_COMMAND, absoluteSaveLoginCommand } from '../login-script.ts'
import type { ExtractRule } from '../extract.ts'
import type { OwnRuntime } from './runtime.ts'
import { requireDirection, type Entry, type JsonEntry, type OwnPlatform } from './model.ts'

export interface OwnDeps {
  runtime: OwnRuntime
  browser: BrowserService | undefined
}

/** The pages and replies that say "slow down", read from the page text of a short page. */
const RATE_TEXT = /(too many requests|rate[- ]?limit(?:ed)?|request limit|slow down|try again later|请求过于频繁|访问过于频繁|操作过于频繁|请稍后(?:再)?试|限流)/i
/** A page that is a sign-in form rather than content. */
const LOGIN_TEXT = /(sign[- ]?in|log[- ]?in|password|single sign[- ]?on|登录|登陆|密码|统一身份认证)/i

export const looksRateLimited = (text: string): boolean => text.length < 1_500 && RATE_TEXT.test(text)
export const looksLikeLoginPage = (text: string): boolean => text.length < 3_000 && LOGIN_TEXT.test(text)

const includes = (text: string, marker: string): boolean => text.toLowerCase().includes(marker.toLowerCase())

/** The login page URL a request landed on: the final URL equals the platform's `loginUrl` in host and path. */
export function landedOnLogin(finalUrl: string | undefined, loginUrl: string | undefined): boolean {
  if (!finalUrl || !loginUrl) return false
  try {
    const a = new URL(finalUrl)
    const b = new URL(loginUrl)
    return a.hostname === b.hostname && a.pathname.replace(/\/$/, '') === b.pathname.replace(/\/$/, '')
  } catch { return false }
}

// ── entries ─────────────────────────────────────────────────────────────────

/** The entry a call means: the named one, the only one, or an error that lists the names. */
export function pickEntry(platform: OwnPlatform, name: string | undefined): { name: string; entry: Entry } {
  const names = Object.keys(platform.entries)
  if (name !== undefined && name !== '') {
    const entry = platform.entries[name]
    if (!entry) throw new EngineError('自有平台 ' + platform.id + ' 没有入口「' + name + '」。现有入口：' + (names.join(', ') || '无') + '。', 'ENGINE_ERROR', false)
    return { name, entry }
  }
  if (names.length === 1) return { name: names[0]!, entry: platform.entries[names[0]!]! }
  if (!names.length) throw new EngineError('自有平台 ' + platform.id + ' 还没有搜索入口：先按它的说明文件探索，再用 platforms.entry 写一个并用 platforms.try 试跑；在此之前用 read.fetch 读它的页面。', 'ENGINE_ERROR', false)
  throw new EngineError('自有平台 ' + platform.id + ' 有多个入口，要用 entry 指定一个：' + names.join(', ') + '。', 'ENGINE_ERROR', false)
}

const fill = (template: string, query: string): string => template.replace(/{query}/g, () => encodeURIComponent(query))

function dig(value: unknown, path: string): unknown {
  if (path === '$') return value
  let current = value
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

const asText = (value: unknown): string | undefined => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : undefined) || undefined

/** The rows of a JSON reply, by the entry's dot paths; a link is resolved against the page URL and only http(s) rows are kept. */
export function rowsOfJson(data: unknown, entry: JsonEntry, pageUrl: string, count: number): WebSearchSource[] {
  const list = dig(data, entry.items)
  if (!Array.isArray(list)) throw new EngineError('JSON 回复里 items 路径「' + entry.items + '」不是数组：用 platforms.try 看回复的结构，再用 platforms.entry 改路径。', 'ENGINE_ERROR', false, undefined, 'contract_drift')
  const rows: WebSearchSource[] = []
  for (const item of list) {
    const href = asText(dig(item, entry.link))
    if (!href) continue
    let url: string
    try { url = new URL(href, pageUrl).href } catch { continue }
    if (!/^https?:/i.test(url)) continue
    const title = asText(dig(item, entry.title)) ?? url
    const snippet = entry.text ? asText(dig(item, entry.text)) : undefined
    rows.push({ url, title, ...snippet ? { snippet } : {} })
    if (rows.length >= count) break
  }
  return rows
}

// ── login ───────────────────────────────────────────────────────────────────

/** What every browser call of an own platform with a login file carries: the login file, and that the platform's own rate paces the host. */
export const loginOptions = (platform: OwnPlatform): { authProfile?: string; pacedBy?: 'caller' } => (platform.authProfile ? { authProfile: platform.authProfile, pacedBy: 'caller' } : {})

/** The rate-limit or login verdict of an HTTP status the browser reported for a page (429 / 503: slow down; 401 / 403: logged out). */
function checkStatus(deps: OwnDeps, platform: OwnPlatform, status: number | undefined, loginLike = false): void {
  if (status === 429 || status === 503) throw rateLimitedError(deps, platform, { status, detail: 'HTTP ' + status })
  // The login page itself answers 401 / 403 to some sites: that says nothing about the login file.
  if ((status === 401 || status === 403) && !loginLike) throw loggedOutError(deps, platform, 'HTTP ' + status)
}

/** The `auth:` name under which dsh-browser records an AuthProfile's login state. */
export const authKey = (platform: OwnPlatform): string => 'auth:' + platform.authProfile

/**
 * The suggestion that leads a result whose login file is no longer accepted: where to log in and the command that saves the file again.
 * dsh-browser's `loginHelp` composes the command (it knows the file's path); without it the command is built here with a placeholder for the path.
 * A platform the user muted gets none.
 */
export function ownLoginSuggestion(browser: BrowserService | undefined, platform: OwnPlatform): LoginSuggestion[] {
  if (!platform.authProfile) return []
  let help: Record<string, unknown> | undefined
  if (typeof browser?.loginHelp === 'function') {
    try {
      const got = (browser.loginHelp as (input: Record<string, unknown>) => unknown)({ profile: authKey(platform), platform: platform.id, ...platform.loginUrl ? { loginUrl: platform.loginUrl } : {}, domains: platform.domains })
      if (got && typeof got === 'object' && typeof (got as { then?: unknown }).then !== 'function') help = got as Record<string, unknown>
    } catch { /* the suggestion falls back to what is known here */ }
  }
  if (help?.muted === true) return []
  const loginUrl = typeof help?.loginUrl === 'string' && /^https?:\/\//i.test(help.loginUrl) ? help.loginUrl : platform.loginUrl
  const given = typeof help?.saveLoginCommand === 'string' && help.saveLoginCommand.trim() ? absoluteSaveLoginCommand(help.saveLoginCommand.trim()) : undefined
  const saveLoginCommand = given ?? (loginUrl ? SAVE_LOGIN_COMMAND + ' --url "' + loginUrl + '" --domains ' + platform.domains.join(',') + ' <这份登录文件（AuthProfile「' + platform.authProfile + '」）的 storageStatePath>' : undefined)
  return [{ platform: platform.id, profile: authKey(platform), reason: 'needs_login', canOpenLogin: false, own: true, name: platform.name, ...loginUrl ? { loginUrl } : {}, ...saveLoginCommand ? { saveLoginCommand } : {} }]
}

/** The failure for a login that is no longer accepted; the suggestion rides on it. */
export function loggedOutError(deps: OwnDeps, platform: OwnPlatform, detail: string): EngineError {
  const message = platform.authProfile
    ? platform.name + ' 要求登录：登录文件（AuthProfile「' + platform.authProfile + '」）已经失效（依据：' + detail + '）。请用户重新登录并保存登录文件；按上面的建议操作，之后再试。'
    : platform.name + ' 要求登录（依据：' + detail + '），而这个平台没有绑定登录文件。请用户先在 dsh-browser 声明一份按域名授权的 AuthProfile 并保存登录文件，再用 platforms.update 填 authProfile。'
  const error = new EngineError(message, 'ENGINE_AUTH', false, undefined, 'needs_login')
  error.loginOutcome = 'needs_login'
  return attachSuggestions(error, ownLoginSuggestion(deps.browser, platform))
}

/** The failure for a rate-limit answer: the gate backs off, the event is kept, and the message says to settle the rate with the user. */
export function rateLimitedError(deps: OwnDeps, platform: OwnPlatform, info: { status?: number; detail: string }): EngineError {
  const { backoffMs } = deps.runtime.recordRateLimit(platform.id, { ...info.status !== undefined ? { status: info.status } : {}, detail: info.detail })
  const error = new EngineError(
    platform.name + ' 限流了这次请求（' + info.detail + '）。已退避 ' + Math.round(backoffMs / 1000) + ' 秒，期间不再发请求。这个平台能承受多大的访问量，请和用户商量后用 platforms.rate 设定（并把结论记进说明文件的「限速」），不要自行加大频率。',
    'ENGINE_RATE_LIMIT', true, backoffMs, 'rate_limited',
  )
  error.loginOutcome = 'rate_limited'
  return error
}

type LoginVerdict = 'in' | 'out' | 'unknown'

/** Opens `login.checkUrl` (once, inside the request's own turn) and reads the markers. Only called when a result looks wrong. */
export async function checkLogin(deps: OwnDeps, platform: OwnPlatform, signal: AbortSignal | undefined): Promise<LoginVerdict> {
  const { checkUrl, loggedInMarker, loggedOutMarker } = platform.login
  if (!checkUrl || (!loggedInMarker && !loggedOutMarker) || typeof deps.browser?.render !== 'function') return 'unknown'
  try {
    const page = await deps.browser.render(checkUrl, [], { signal, maxChars: 100_000, ...loginOptions(platform) })
    if (loggedOutMarker && includes(page.text, loggedOutMarker)) return 'out'
    if (loggedInMarker) return includes(page.text, loggedInMarker) ? 'in' : 'out'
    return 'in'
  } catch (error) {
    if (isCancelled(error, signal)) throw error
    return 'unknown'
  }
}

/** Tells dsh-browser how the login did (once per call, never throws) and keeps the platform's own login state. */
export function reportOutcome(deps: OwnDeps, platform: OwnPlatform, action: 'search' | 'read', result: { error: unknown } | 'ok', signal: AbortSignal | undefined): void {
  const outcome = result === 'ok' ? { outcome: 'ok' as const } : loginOutcomeOf(result.error, signal)
  if (!outcome) return
  if (outcome.outcome === 'ok') deps.runtime.recordLogin(platform.id, 'ready')
  else if (outcome.outcome === 'needs_login') deps.runtime.recordLogin(platform.id, 'needs_login', outcome.code)
  if (!platform.authProfile || typeof deps.browser?.reportLoginOutcome !== 'function') return
  try { deps.browser.reportLoginOutcome({ profile: authKey(platform), platform: platform.id, action, outcome: outcome.outcome, ...outcome.code ? { code: outcome.code } : {} }) } catch { /* a courtesy */ }
}

/** `error` with the login suggestion lines in front of its message, for the paths that do not go through the router (platforms.try, read.fetch). */
export function withSuggestionLines(error: unknown): unknown {
  const list = (error as { loginSuggestions?: LoginSuggestion[] } | null)?.loginSuggestions
  if (!(error instanceof Error) || !list?.length) return error
  const text = suggestionsText(list)
  if (error.message.startsWith(text)) return error
  const wrapped = new EngineError(text + '\n' + error.message, (error as EngineError).code ?? 'ENGINE_ERROR', (error as EngineError).retryable ?? false, (error as EngineError).retryAfterMs, (error as EngineError).outcome)
  wrapped.loginSuggestions = list
  return wrapped
}

// ── one search ──────────────────────────────────────────────────────────────

/** Matches the HTTP statuses in a thrown message of the browser (`HTTP 429`, `status 503`). */
const statusIn = (error: unknown): number | undefined => {
  const hit = /\b(?:HTTP|status(?: code)?)\s*[: ]?\s*(401|403|429|503)\b/i.exec(error instanceof Error ? error.message : String(error))
  return hit ? Number(hit[1]) : undefined
}

async function htmlRows(deps: OwnDeps, platform: OwnPlatform, name: string, entry: Extract<Entry, { kind: 'html' }>, url: string, count: number, signal: AbortSignal | undefined): Promise<WebSearchSource[]> {
  const browser = requireBrowser(deps.browser, 'searchResults', 'searching ' + platform.name)
  const spec: PlatformSearchSpec = { id: 'own-' + platform.id + '-' + name, label: platform.name, url: () => url, item: entry.item, title: entry.title, link: entry.link, ...entry.text ? { text: entry.text } : {} }
  const options = { signal, count, ...loginOptions(platform) }
  if (typeof browser.searchPage !== 'function') {
    // An older browser cannot say what the page was: an empty list is checked against the login rules, nothing more is claimed.
    const rows = await browser.searchResults(url, spec, options)
    if (rows.length) return rows
    if (await checkLogin(deps, platform, signal) === 'out') throw loggedOutError(deps, platform, 'login.checkUrl 显示已退出')
    throw new EngineError(platform.name + ' 入口「' + name + '」没有取到结果：检查 url 的 {query}、item / title / link 选择器；这个 dsh-browser 版本没有搜索页判定，无法确认是不是登录问题。', 'ENGINE_EMPTY', false, undefined, 'empty_unconfirmed')
  }
  const res = await browser.searchPage(url, spec, options)
  if (res.state === 'ok' && res.items.length) return res.items
  if (res.state === 'rate_limited' || res.status === 429 || res.status === 503) throw rateLimitedError(deps, platform, { ...res.status !== undefined ? { status: res.status } : {}, detail: res.status !== undefined ? 'HTTP ' + res.status : '搜索页判定为限流' })
  if (res.state === 'needs_login' || res.status === 401 || res.status === 403 || landedOnLogin(res.finalUrl, platform.loginUrl)) {
    throw loggedOutError(deps, platform, res.state === 'needs_login' ? (res.detail ?? '搜索页是登录页') : res.status === 401 || res.status === 403 ? 'HTTP ' + res.status : '跳到了登录页 ' + platform.loginUrl)
  }
  // Nothing came back and nothing said why: the login rules decide whether the login still holds.
  if (!res.items.length && await checkLogin(deps, platform, signal) === 'out') throw loggedOutError(deps, platform, 'login.checkUrl 显示已退出')
  return sourcesOfSearchPage(res, { label: platform.name, platform: platform.id, custom: true, own: true, boundProfile: platform.authProfile })
}

async function jsonRows(deps: OwnDeps, platform: OwnPlatform, name: string, entry: JsonEntry, url: string, count: number, signal: AbortSignal | undefined): Promise<WebSearchSource[]> {
  const browser = requireBrowser(deps.browser, 'render', 'reading the ' + name + ' interface of ' + platform.name)
  let text: string
  try {
    const page = await browser.render(url, [], { signal, maxChars: 500_000, ...loginOptions(platform) })
    text = page.text.trim()
    checkStatus(deps, platform, page.status)
  } catch (error) {
    if (isCancelled(error, signal)) throw error
    if (error instanceof EngineError) throw error
    checkStatus(deps, platform, statusIn(error))
    throw error
  }
  if (looksRateLimited(text) && !text.startsWith('{') && !text.startsWith('[')) throw rateLimitedError(deps, platform, { detail: '回复是限流提示' })
  if (platform.login.loggedOutMarker && includes(text, platform.login.loggedOutMarker)) throw loggedOutError(deps, platform, '回复里有 loggedOutMarker')
  let data: unknown
  try { data = JSON.parse(text) } catch {
    if (looksLikeLoginPage(text) && await checkLogin(deps, platform, signal) !== 'in') throw loggedOutError(deps, platform, '接口返回的是登录页，不是 JSON')
    throw new EngineError(platform.name + ' 入口「' + name + '」返回的不是 JSON（或超过 500000 字符被截断）。开头是：' + text.slice(0, 120).replace(/\s+/g, ' ') + '。检查 url（是不是接口地址），或改用 html 入口。', 'ENGINE_ERROR', false, undefined, 'contract_drift')
  }
  const rows = rowsOfJson(data, entry, url, count)
  if (!rows.length && await checkLogin(deps, platform, signal) === 'out') throw loggedOutError(deps, platform, 'login.checkUrl 显示已退出')
  if (!rows.length) throw new EngineError(platform.name + ' 入口「' + name + '」没有结果（接口回复了，items 里没有可用的行）。', 'ENGINE_EMPTY', false)
  return rows
}

/**
 * One search through an entry: waits for its turn under the platform's rate, runs the entry, judges the login, reports once.
 * Returns the rows; failures are EngineErrors (login suggestions attached, a rate limit backs the platform off).
 */
export async function searchOwn(deps: OwnDeps, id: string, entryName: string | undefined, query: string, count: number, signal: AbortSignal | undefined): Promise<{ rows: WebSearchSource[]; entry: string }> {
  const record = deps.runtime.platforms.get(id)
  if (!record) throw new EngineError('自有平台 ' + id + ' 已不存在', 'ENGINE_UNAVAILABLE', false)
  const { platform } = record
  requireDirection(platform)
  const { name, entry } = pickEntry(platform, entryName)
  if (!query.trim() && entry.url.includes('{query}')) throw new EngineError('入口「' + name + '」的网址需要查询词（{query}）', 'ENGINE_ERROR', false)
  const url = fill(entry.url, query)
  const ticket = await deps.runtime.gate.acquire(id, platform.rate, signal)
  try {
    const rows = entry.kind === 'html' ? await htmlRows(deps, platform, name, entry, url, count, signal) : await jsonRows(deps, platform, name, entry, url, count, signal)
    deps.runtime.gate.served(id)
    reportOutcome(deps, platform, 'search', 'ok', signal)
    return { rows, entry: name }
  } catch (error) {
    reportOutcome(deps, platform, 'search', { error }, signal)
    throw error
  } finally {
    ticket.release()
  }
}

// ── one page read ───────────────────────────────────────────────────────────

const LOGIN_PATH = /\/(?:log-?in|sign-?in|signon|sso|cas|passport|oauth2?|auth(?:enticate)?|account\/login)(?:[/.?#]|$)/i

/** True when the URL is the platform's login page or its path looks like one: a login wall there is what the page is, not a sign the login file expired. */
export function looksLikeLoginUrl(url: string, platform: OwnPlatform): boolean {
  if (landedOnLogin(url, platform.loginUrl)) return true
  try { return LOGIN_PATH.test(new URL(url).pathname) } catch { return false }
}

const LOGIN_PAGE_NOTE = '【说明】这个网址本身就是登录页（或看起来像登录页）：页面是登录页不能说明登录文件已失效，所以没有按「需要登录」处理，也没有上报。要读站内内容，用站内的路径。'

/**
 * Judges one page an own platform returned (read.fetch, read.snapshot): a rate-limit status or page backs the platform off; a login page, a
 * login-wall text or a `loggedOutMarker` means the login is gone (the check URL, when there is one, breaks a tie), except on a URL that is itself
 * a login page. Reports once. `run` fetches the page; the caller holds the rate gate's ticket.
 */
async function judged<T extends { title?: string; text: string; status?: number }>(deps: OwnDeps, platform: OwnPlatform, url: string, signal: AbortSignal | undefined, isLoginWall: (text: string) => boolean, run: () => Promise<T>): Promise<T & { note?: string }> {
  const loginLike = looksLikeLoginUrl(url, platform)
  try {
    let page: T
    try {
      page = await run()
      checkStatus(deps, platform, page.status, loginLike)
    } catch (error) {
      if (isCancelled(error, signal) || error instanceof EngineError) throw error
      checkStatus(deps, platform, statusIn(error), loginLike)
      throw error
    }
    const text = page.text
    if (looksRateLimited(text.trim())) throw rateLimitedError(deps, platform, { detail: '页面是限流提示' })
    const marker = platform.login.loggedOutMarker && includes(text, platform.login.loggedOutMarker)
    if (marker || isLoginWall(text)) {
      if (loginLike) return { ...page, note: LOGIN_PAGE_NOTE }
      // A phrase that looks like a login wall may be an ordinary page: the check URL decides when there is one.
      if (marker || await checkLogin(deps, platform, signal) !== 'in') throw loggedOutError(deps, platform, marker ? '页面有 loggedOutMarker' : '页面是登录页')
    }
    deps.runtime.gate.served(platform.id)
    reportOutcome(deps, platform, 'read', 'ok', signal)
    return page
  } catch (error) {
    reportOutcome(deps, platform, 'read', { error }, signal)
    throw withSuggestionLines(error)
  }
}

/**
 * One page of an own platform, read by the browser (with its login file when it has one). `isLoginWall` is the caller's page classifier.
 * The caller holds the rate gate's ticket. Refused before any request while the platform waits for the user's direction points.
 */
export async function readOwn(deps: OwnDeps, platform: OwnPlatform, url: string, rules: ExtractRule[], maxChars: number, signal: AbortSignal | undefined, isLoginWall: (text: string) => boolean): Promise<{ title?: string; text: string; note?: string }> {
  requireDirection(platform)
  const browser = requireBrowser(deps.browser, 'render', 'reading ' + platform.name)
  return judged(deps, platform, url, signal, isLoginWall, () => browser.render(url, rules, { signal, maxChars, ...loginOptions(platform) }))
}

/** `read.snapshot` of a page of an own platform: the same turn under the rate, the same login file, the same judgement as {@link readOwn}. */
export async function snapshotOwn<T extends { title?: string; text: string }>(deps: OwnDeps, platform: OwnPlatform, url: string, signal: AbortSignal | undefined, isLoginWall: (text: string) => boolean, run: (options: { authProfile?: string; pacedBy?: 'caller' }) => Promise<T>): Promise<T & { note?: string }> {
  requireDirection(platform)
  const ticket = await deps.runtime.gate.acquire(platform.id, platform.rate, signal)
  try { return await judged(deps, platform, url, signal, isLoginWall, () => run(loginOptions(platform))) } finally { ticket.release() }
}
