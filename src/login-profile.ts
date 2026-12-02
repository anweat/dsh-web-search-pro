/**
 * Login profiles of the optional dsh-browser: which Chrome profile (= which OpenCLI profile) holds the login of a platform.
 * One small module for both opencli routes (the standalone `opencli` leg and the dsh-browser `browser-opencli` leg):
 *  - {@link resolveLoginProfile} picks the `--profile` of a platform search and the browser profile to report to;
 *  - {@link loginOutcomeOf} reads a finished search (a result or the error it ended in) as the outcome dsh-browser records;
 *  - {@link reportLogin} hands that outcome to the browser.
 * Every browser method here is optional and every call is guarded: an older dsh-browser, no dsh-browser, a browser with no profiles, or a
 * method that throws or hangs leaves the search exactly as it was (no `--profile` beyond the `opencliProfile` setting, no report).
 * @module web-search-pro/login-profile
 */

import type { BrowserService, LoginOutcome, LoginPlan, LoginPlanCandidate, LoginProfilesView } from './browser-service.ts'
import type { LoginSuggestion } from './engine-error.ts'
import { classifyOpencliConnect, opencliProfileOf, opencliProfileProblem } from './cli/opencli-profile.ts'
import { CliAdapterError } from './cli/runner.ts'

/** The browser profile a search is attributed to. */
export interface LoginProfileRef { id: string; label: string; opencliProfile?: string }

export interface ResolvedLogin {
  /** The opencli profile to pass as `--profile` (undefined: opencli's own default). */
  opencliProfile?: string
  /** Root argv for opencli: `--profile X` or nothing. */
  rootArgs: string[]
  /** The browser profile outcomes are reported to; absent when none could be told (nothing is reported then). */
  profile?: LoginProfileRef
  /** Where the profile choice came from: the wsp `opencliProfile` setting, or the browser's rule for the platform. */
  source?: 'setting' | 'browser'
  /** What the browser's profile list says about that profile's connection (absent: no list, or the profile is not in it). */
  connected?: 'yes' | 'no' | 'unknown'
}

/** How long a call waiting for the browser's profile list may delay a search. */
const LOOKUP_BUDGET_MS = 1000

/** Resolves with `fallback` when the promise throws or takes longer than `ms`. The timer never keeps the process alive. */
async function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise.catch(() => fallback), new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback), ms); timer.unref?.() })])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0

function refOf(value: unknown): LoginProfileRef | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const { id, label, opencliProfile } = value as Record<string, unknown>
  if (!isText(id)) return undefined
  return { id, label: isText(label) ? label : id, ...isText(opencliProfile) ? { opencliProfile } : {} }
}

/** The browser's own profile list, or undefined when it has no such method, throws, or is slow. */
export async function readLoginProfiles(browser: BrowserService | undefined, budgetMs = LOOKUP_BUDGET_MS): Promise<LoginProfilesView | undefined> {
  if (typeof browser?.loginProfiles !== 'function') return undefined
  try {
    const view = await within<LoginProfilesView | undefined>(Promise.resolve().then(() => browser.loginProfiles!()), budgetMs, undefined)
    return view && Array.isArray(view.profiles) ? view : undefined
  } catch { return undefined }
}

/** `loginProfileFor` of the browser, guarded; a malformed answer counts as none. */
function profileFor(browser: BrowserService | undefined, platform: string): LoginProfileRef | undefined {
  if (typeof browser?.loginProfileFor !== 'function') return undefined
  try { return refOf(browser.loginProfileFor({ platform })) } catch { return undefined }
}

/**
 * The profile choice of one opencli platform search:
 *  1. the wsp setting `opencliProfile`, when set (then the browser profile whose `opencliProfile` / `contextId` equals it, if any, is the
 *     one reported to);
 *  2. else the browser's `loginProfileFor({ platform })`: its `opencliProfile` is passed (none: opencli's default) and it is the one reported to;
 *  3. else nothing: no `--profile`, no report.
 */
export async function resolveLoginProfile(input: { setting?: unknown; browser: BrowserService | undefined; platform: string; budgetMs?: number }): Promise<ResolvedLogin> {
  const setting = opencliProfileOf(input.setting)
  const assigned = profileFor(input.browser, input.platform)
  if (setting) {
    let profile = assigned?.opencliProfile === setting ? assigned : undefined
    const view = await readLoginProfiles(input.browser, input.budgetMs)
    if (!profile) {
      const found = view?.profiles.find(p => p && (p.opencliProfile === setting || p.contextId === setting))
      profile = found ? refOf(found) : undefined
    }
    return { opencliProfile: setting, rootArgs: ['--profile', setting], source: 'setting', ...profile ? { profile, ...connectedOf(view, profile) } : {} }
  }
  if (!assigned) return { rootArgs: [] }
  // A profile value opencli cannot take (whitespace, a leading "-") is the browser's mistake: ignore the whole rule rather than run a broken command.
  const value = assigned.opencliProfile === undefined ? undefined : opencliProfileOf(assigned.opencliProfile)
  if (assigned.opencliProfile !== undefined && (opencliProfileProblem(assigned.opencliProfile) || value === undefined)) return { rootArgs: [] }
  const view = await readLoginProfiles(input.browser, input.budgetMs)
  return { ...value ? { opencliProfile: value } : {}, rootArgs: value ? ['--profile', value] : [], profile: assigned, source: 'browser', ...connectedOf(view, assigned) }
}

/** The connection state the browser's list gives a profile (nothing when there is no list or the profile is not in it). */
function connectedOf(view: LoginProfilesView | undefined, profile: LoginProfileRef): { connected?: 'yes' | 'no' | 'unknown' } {
  const connected = view?.profiles.find(p => p && p.id === profile.id)?.connected
  return connected === 'yes' || connected === 'no' || connected === 'unknown' ? { connected } : {}
}

/**
 * The failure for a profile that is not connected. When the profile came from the browser's rule it names the browser profile and points at
 * dsh-browser first; when it came from the wsp setting it keeps the wording of OpenCLI's own message (and mentions `loginProfiles` only
 * when the setting matched a browser profile).
 */
export function profileDisconnectedProblem(login: ResolvedLogin, platform: string): { message: string; hint: string } {
  if (login.source === 'browser' && login.profile) {
    return {
      message: 'opencli: 登录 profile「' + login.profile.label + '」对应的 Chrome profile（' + (login.opencliProfile ?? 'opencli 默认') + '）没有连接（这不是登录问题）',
      hint: '在 Chrome 里打开这个 profile 并确认已启用 OpenCLI 扩展；或在 dsh-browser 的 `loginProfiles` 里把 ' + platform + ' 改到已连接的 profile',
    }
  }
  const own = classifyOpencliConnect('Browser profile "' + (login.opencliProfile ?? '') + '" is not connected')!
  return { message: own.message, hint: own.hint + (login.profile ? LOGIN_PROFILES_HINT : '') }
}

// ── hints ───────────────────────────────────────────────────────────────────

const SITE_DOMAIN: Readonly<Record<string, string>> = {
  zhihu: 'zhihu.com', weibo: 'weibo.com', xiaohongshu: 'xiaohongshu.com', tieba: 'tieba.baidu.com', douyin: 'douyin.com', reddit: 'reddit.com', twitter: 'x.com',
  bilibili: 'bilibili.com', douban: 'douban.com', instagram: 'instagram.com', facebook: 'facebook.com', youtube: 'youtube.com', wechat: 'weixin.qq.com',
}

/** Where to log in when the search ran in a known browser profile. */
export function profileLoginHint(profile: LoginProfileRef, platform: string): string {
  return '在 Chrome profile「' + profile.label + '」里登录 ' + (SITE_DOMAIN[platform] ?? platform) + ' 后重试（opencli 用这个 profile 的登录态）'
}

/** Appended to the profile_required / profile_disconnected hints when the browser has login profiles. */
export const LOGIN_PROFILES_HINT = '；也可以在 dsh-browser 的 `loginProfiles` 设置里给这个平台指定 profile'

/** Whether the browser has any login profile (a short, guarded read). */
export async function browserHasProfiles(browser: BrowserService | undefined, login?: ResolvedLogin): Promise<boolean> {
  if (login?.profile) return true
  return ((await readLoginProfiles(browser))?.profiles.length ?? 0) > 0
}

/**
 * The same failure with the remedy that fits where the search ran: the not-logged-in hint names the Chrome profile to log in to;
 * the profile_required / profile_disconnected hint also points at the browser's `loginProfiles` setting when it has profiles.
 */
export async function withProfileHints(error: unknown, ctx: { browser: BrowserService | undefined; login: ResolvedLogin; platform: string }): Promise<unknown> {
  if (!(error instanceof CliAdapterError)) return error
  let hint: string | undefined
  if (error.code === 'CLI_NOT_LOGGED_IN' && ctx.login.profile) hint = profileLoginHint(ctx.login.profile, ctx.platform)
  else if (error.loginOutcome === 'profile_disconnected' && error.hint && !error.hint.includes('loginProfiles') && await browserHasProfiles(ctx.browser, ctx.login)) hint = error.hint + LOGIN_PROFILES_HINT
  if (!hint) return error
  const next = new CliAdapterError(error.message, error.code as ConstructorParameters<typeof CliAdapterError>[1], hint, error.retryable)
  if (error.loginOutcome) next.loginOutcome = error.loginOutcome
  return next
}

// ── outcomes ────────────────────────────────────────────────────────────────

const AUTH_CODES = new Set(['CLI_NOT_LOGGED_IN', 'ENGINE_AUTH', 'AUTH_REQUIRED'])

/** True when the search ended because the caller cancelled it (such a search says nothing about the login). */
export function isCancelled(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  const name = (error as { name?: unknown } | null)?.name
  return name === 'AbortError'
}

/** The outcome dsh-browser records for a search that ended in `error`; `ok` for an explicit empty answer; undefined for a cancelled search. */
export function loginOutcomeOf(error: unknown, signal?: AbortSignal): { outcome: LoginOutcome; code?: string } | undefined {
  if (isCancelled(error, signal)) return undefined
  const fields = (error ?? {}) as { code?: unknown; outcome?: unknown; loginOutcome?: unknown }
  const code = typeof fields.code === 'string' ? fields.code : undefined
  const done = (outcome: LoginOutcome): { outcome: LoginOutcome; code?: string } => ({ outcome, ...code && outcome !== 'ok' ? { code } : {} })
  if (typeof fields.loginOutcome === 'string') return done(fields.loginOutcome as LoginOutcome)
  if (fields.outcome === 'empty_unconfirmed') return done('empty_unconfirmed')
  if (code === 'ENGINE_EMPTY') return done('ok')
  if (code !== undefined && AUTH_CODES.has(code)) return done('needs_login')
  if (fields.outcome === 'captcha' || fields.outcome === 'blocked') return done('blocked')
  if (fields.outcome === 'rate_limited' || code === 'ENGINE_RATE_LIMIT') return done('rate_limited')
  if (fields.outcome === 'needs_login') return done('needs_login')
  return { outcome: 'error', ...code ? { code } : {} }
}

/** Tells the browser what a search found out about a login. Never throws, never waits: a search is never failed or delayed by it. */
export function reportLogin(browser: BrowserService | undefined, login: ResolvedLogin | undefined, platform: string, outcome: { outcome: LoginOutcome; code?: string } | undefined): void {
  if (!outcome || !login?.profile || typeof browser?.reportLoginOutcome !== 'function') return
  try {
    browser.reportLoginOutcome({ profile: login.profile.id, platform, action: 'search', outcome: outcome.outcome, ...outcome.code ? { code: outcome.code } : {} })
  } catch { /* the report is a courtesy */ }
}

// ── scope, plan and the candidate loop (M2) ─────────────────────────────────

/** A profile id of `loginScope`, and how many a call may name. */
export const LOGIN_SCOPE_PATTERN = /^[a-z0-9_-]{1,32}$/
export const LOGIN_SCOPE_MAX = 8

/** Why a `loginScope` value cannot be used (undefined = fine). */
export function loginScopeProblem(value: unknown): string | undefined {
  if (!Array.isArray(value)) return 'loginScope must be an array of profile ids'
  if (value.length > LOGIN_SCOPE_MAX) return 'loginScope names more than ' + LOGIN_SCOPE_MAX + ' profiles'
  const bad = value.find(id => typeof id !== 'string' || !LOGIN_SCOPE_PATTERN.test(id))
  return bad === undefined ? undefined : 'loginScope ids are lowercase letters, digits, "_" or "-" (1-32 characters): ' + JSON.stringify(bad)
}

/** The scope as the calls pass it on: deduplicated, absent when empty. */
export function loginScopeOf(value: unknown): string[] | undefined {
  if (loginScopeProblem(value) || !Array.isArray(value)) return undefined
  const ids = [...new Set(value as string[])]
  return ids.length ? ids : undefined
}

const PLAN_BUDGET_MS = 1000

/** The id of the implicit plan candidate: OpenCLI's default profile when no login profile serves the platform. */
export const IMPLICIT_PROFILE = '@default'

function candidateOf(value: unknown): LoginPlanCandidate | undefined {
  const ref = refOf(value)
  if (!ref) return undefined
  // `@default` is the browser's implicit candidate (OpenCLI's own default profile): accepted only with `implicit: true`, and nothing else may carry the flag.
  const implicit = (value as { implicit?: unknown }).implicit === true
  if (implicit !== (ref.id === IMPLICIT_PROFILE)) return undefined
  if (implicit) return { id: IMPLICIT_PROFILE, label: ref.label, implicit: true }
  if (!LOGIN_SCOPE_PATTERN.test(ref.id)) return undefined
  if (ref.opencliProfile !== undefined && (opencliProfileProblem(ref.opencliProfile) || opencliProfileOf(ref.opencliProfile) === undefined)) return undefined
  const skip = (value as { skip?: { reason?: unknown; since?: unknown } }).skip
  const reason = skip?.reason
  return { ...ref, ...reason === 'disconnected' || reason === 'needs_login' ? { skip: { reason, ...isText(skip?.since) ? { since: skip!.since as string } : {} } } : {}, ...(value as { probe?: unknown }).probe === true ? { probe: true as const } : {} }
}

/** A malformed plan counts as none (the search then behaves as before the plan existed). */
function planOf(value: unknown): LoginPlan | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const raw = value as Partial<Record<keyof LoginPlan, unknown>>
  if (raw.mode !== 'fixed' && raw.mode !== 'failover' && raw.mode !== 'single') return undefined
  if (!Array.isArray(raw.candidates)) return undefined
  const scope = (raw.scope ?? {}) as { source?: unknown; profiles?: unknown; ignored?: unknown }
  const texts = (list: unknown): string[] => (Array.isArray(list) ? list : []).filter(isText)
  return {
    mode: raw.mode,
    candidates: raw.candidates.flatMap(c => { const candidate = candidateOf(c); return candidate ? [candidate] : [] }),
    scope: { source: scope.source === 'user' || scope.source === 'model' ? scope.source : 'none', profiles: texts(scope.profiles), ...texts(scope.ignored).length ? { ignored: texts(scope.ignored) } : {} },
    warm: raw.warm === true,
    ...isText(raw.note) ? { note: raw.note } : {},
  }
}

/** The browser's login plan for a platform (and the scope the call named), or undefined when it has no such method, throws, is slow or answers nonsense. */
export async function readLoginPlan(browser: BrowserService | undefined, platform: string, scope?: readonly string[], budgetMs = PLAN_BUDGET_MS): Promise<LoginPlan | undefined> {
  if (typeof browser?.loginPlan !== 'function') return undefined
  try {
    const raw = await within<unknown>(Promise.resolve().then(() => browser.loginPlan!({ platform, ...scope?.length ? { scope: [...scope] } : {} })), budgetMs, undefined)
    return planOf(raw)
  } catch { return undefined }
}

/**
 * The profile id the plan expects to answer first: the first candidate that is not skipped (a fixed or single plan looks at its first candidate only).
 * It keys the result cache before the search has run; the profile that really produced the result keys what is stored.
 */
export function expectedPlanProfile(plan: LoginPlan | undefined): string | undefined {
  if (!plan) return undefined
  const tries = plan.mode === 'failover' ? plan.candidates : plan.candidates.slice(0, 1)
  return tries.find(c => !c.skip && !c.implicit)?.id
}

/** Expected profile id for the cache key of a search with this scope (no plan, no candidate: undefined). */
export async function expectedLoginProfile(browser: BrowserService | undefined, platform: string, scope?: readonly string[]): Promise<string | undefined> {
  return expectedPlanProfile(await readLoginPlan(browser, platform, scope))
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** 「6 小时内确认未登录（12-01 23:10）」 */
function confirmedAgo(since: string | undefined, now: number): string {
  const at = since ? Date.parse(since) : NaN
  if (Number.isNaN(at)) return '已确认未登录'
  const date = new Date(at)
  const hours = Math.max(1, Math.ceil((now - at) / 3_600_000))
  return (hours <= 48 ? hours + ' 小时内' : Math.floor(hours / 24) + ' 天前') + '确认未登录（' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + '）'
}

interface Cause { candidate: LoginPlanCandidate; why: 'disconnected' | 'needs_login'; skipped: boolean; /** The quick check (not a search) said the profile is not logged in. */ probed?: boolean }

function causeText(cause: Cause, now: number): string {
  const label = '「' + cause.candidate.label + '」'
  if (cause.why === 'disconnected') return label + '没有连接'
  return label + (cause.skipped ? confirmedAgo(cause.candidate.skip?.since, now) : cause.probed ? '快速检查显示未登录' : '未登录')
}

/** What to do for each profile that could not be used (named by its Chrome profile label). */
function causeHint(cause: Cause, platform: string): string {
  return cause.why === 'disconnected'
    ? '在 Chrome 里打开 profile「' + cause.candidate.label + '」并确认已启用 OpenCLI 扩展'
    : profileLoginHint({ id: cause.candidate.id, label: cause.candidate.label }, platform)
}

/** The notes a plan adds to a search: the scope that applied, what the browser ignored, the browser's own note. */
function planNotes(plan: LoginPlan): string[] {
  const label = (id: string): string => plan.candidates.find(c => c.id === id)?.label ?? id
  const notes: string[] = []
  if (plan.scope.source !== 'none' && plan.scope.profiles.length) notes.push('登录范围' + (plan.scope.source === 'user' ? '（你设的）' : '') + ': ' + plan.scope.profiles.map(label).join('、'))
  if (plan.scope.ignored?.length) notes.push('登录范围里被忽略的: ' + plan.scope.ignored.join('、'))
  if (plan.note) notes.push(plan.note)
  return notes
}

// ── pre-search probe (M3a) ──────────────────────────────────────────────────

const PROBE_BUDGET_MS = 10_000

/**
 * The browser's quick login check (a cookie look, no site page) of a candidate that asks for it, before its site turn.
 * `not_logged_in` / `not_connected` mean "do not search this candidate"; anything else (a cookie, unknown, unsupported, an error, a throw, no
 * answer within the budget) means "search as usual". The browser records what it found itself: nothing is reported from here.
 * A cancelled call throws like a cancelled search.
 */
async function probeCandidate<T>(hooks: LoginRunHooks<T>, candidate: LoginPlanCandidate): Promise<'not_logged_in' | 'not_connected' | undefined> {
  const { browser, platform, signal } = hooks
  if (candidate.probe !== true || typeof browser?.loginProbe !== 'function') return undefined
  const budget = hooks.probeBudgetMs ?? PROBE_BUDGET_MS
  const control = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const cancelled = new Promise<'cancelled'>(resolve => {
    onAbort = () => { control.abort(); resolve('cancelled') }
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
  })
  const timeout = new Promise<'timeout'>(resolve => { timer = setTimeout(() => { control.abort(); resolve('timeout') }, budget); timer.unref?.() })
  const answer = Promise.resolve().then(() => browser.loginProbe!({ profile: candidate.id, platform, signal: control.signal })).then(r => (r as { result?: unknown } | undefined)?.result, () => 'error')
  try {
    const result = await Promise.race([answer, timeout, cancelled])
    if (signal?.aborted) throw signal.reason ?? new DOMException('This operation was aborted', 'AbortError')
    return result === 'not_logged_in' || result === 'not_connected' ? result : undefined
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort) signal?.removeEventListener('abort', onAbort)
  }
}

// ── login suggestions (M3a) ─────────────────────────────────────────────────

const PLATFORM_NAME: Readonly<Record<string, string>> = {
  zhihu: '知乎', weibo: '微博', xiaohongshu: '小红书', tieba: '贴吧', douyin: '抖音', reddit: 'Reddit', twitter: 'X', bilibili: 'B 站', douban: '豆瓣',
  instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube', wechat: '微信',
}

const httpUrl = (value: unknown): string | undefined => (typeof value === 'string' && /^https?:\/\/\S+$/i.test(value) ? value : undefined)

/**
 * What to tell about the login problems of one platform in THIS request: one entry per profile the browser's `loginHelp` answers for.
 * A platform the user muted, a browser without `loginHelp`, a throwing or malformed answer: no entry (the M2 texts stay as they were).
 */
export function suggestionsFor(browser: BrowserService | undefined, platform: string, problems: readonly { profile: { id: string; label: string }; reason: LoginSuggestion['reason'] }[]): LoginSuggestion[] {
  if (typeof browser?.loginHelp !== 'function') return []
  const out: LoginSuggestion[] = []
  const seen = new Set<string>()
  for (const problem of problems) {
    if (seen.has(problem.profile.id)) continue
    seen.add(problem.profile.id)
    let help: unknown
    try { help = browser.loginHelp({ profile: problem.profile.id, platform }) } catch { continue }
    if (help === null || typeof help !== 'object' || typeof (help as { then?: unknown }).then === 'function') continue
    const { muted, canOpenLogin, loginUrl, registerUrl } = help as Record<string, unknown>
    if (muted === true) continue
    out.push({
      platform, profile: problem.profile.id, profileLabel: problem.profile.label, reason: problem.reason,
      ...httpUrl(loginUrl) ? { loginUrl: httpUrl(loginUrl)! } : {}, ...httpUrl(registerUrl) ? { registerUrl: httpUrl(registerUrl)! } : {}, canOpenLogin: canOpenLogin === true,
    })
  }
  return out
}

function suggestionsOfCauses(browser: BrowserService | undefined, platform: string, causes: readonly Cause[]): LoginSuggestion[] {
  return suggestionsFor(browser, platform, causes.map(c => ({ profile: c.candidate, reason: c.why === 'needs_login' ? 'needs_login' as const : 'not_connected' as const })))
}

function single(browser: BrowserService | undefined, platform: string, login: ResolvedLogin, reason: LoginSuggestion['reason']): LoginSuggestion[] {
  return login.profile ? suggestionsFor(browser, platform, [{ profile: login.profile, reason }]) : []
}

/** Union of suggestion lists without repeats (same platform, profile and reason). */
export function mergeSuggestions(...lists: readonly (readonly LoginSuggestion[] | undefined)[]): LoginSuggestion[] {
  const out: LoginSuggestion[] = []
  for (const list of lists) for (const s of list ?? []) if (!out.some(o => o.platform === s.platform && o.profile === s.profile && o.reason === s.reason)) out.push(s)
  return out
}

/** Puts suggestions on a failure (merged with those it carries); returns the same error. */
export function attachSuggestions<E>(error: E, suggestions: readonly LoginSuggestion[]): E {
  if (suggestions.length && error instanceof Error) {
    const target = error as Error & { loginSuggestions?: LoginSuggestion[] }
    target.loginSuggestions = mergeSuggestions(target.loginSuggestions, suggestions)
  }
  return error
}

/** The suggestions a failure carries (none for anything else). */
export function suggestionsOfError(error: unknown): LoginSuggestion[] {
  const list = (error as { loginSuggestions?: unknown } | null)?.loginSuggestions
  return Array.isArray(list) ? list as LoginSuggestion[] : []
}

function segmentOf(s: LoginSuggestion, name: string): string {
  // An own platform: the login is a file the user saves again; there is no Chrome profile and no button to open a login page.
  if (s.own) return '登录文件已失效。' + (s.loginUrl ? '登录页 ' + s.loginUrl + (s.saveLoginCommand ? '；' : '。') : '') + (s.saveLoginCommand ? '重新保存登录文件：' + s.saveLoginCommand : '')
  const where = 'Chrome profile「' + (s.profileLabel ?? s.profile ?? '') + '」'
  if (s.reason === 'not_connected') return '建议打开 ' + where + '并启用 OpenCLI 扩展（' + name + '在这个 profile 里）。'
  const domain = SITE_DOMAIN[s.platform] ?? s.platform
  const register = s.registerUrl ? '没有账号可以先注册 ' + s.registerUrl + ' ，注册后再登录。' : ''
  const login = s.loginUrl ? '登录页 ' + s.loginUrl + ' ' + (s.registerUrl ? '；' : '。') : '在 ' + where + '里登录 ' + domain + (s.registerUrl ? ' 。' : '。')
  return where + '未登录。' + login + register
}

/** One Chinese line per platform: what to log in to, where, and the button in the browser's settings card. */
export function suggestionLines(suggestions: readonly LoginSuggestion[]): string[] {
  const byPlatform = new Map<string, LoginSuggestion[]>()
  for (const s of suggestions) byPlatform.set(s.platform, [...byPlatform.get(s.platform) ?? [], s])
  return [...byPlatform].map(([platform, items]) => {
    const name = items.find(s => s.name)?.name ?? PLATFORM_NAME[platform] ?? platform
    const button = items.some(s => s.reason === 'needs_login' && s.canOpenLogin) ? ' 也可以在 dsh-browser 设置卡片的「OpenCLI 登录 profile」里点「打开登录页」。' : ''
    return '建议登录：' + name + ' — ' + items.map(s => segmentOf(s, name)).join(' ') + button
  })
}

/** The suggestion lines as one block, or '' for none. They go before everything else the model reads for that search. */
export function suggestionsText(suggestions: readonly LoginSuggestion[] | undefined): string {
  return suggestions?.length ? suggestionLines(suggestions).join('\n') : ''
}

/** `text` with the suggestion block in front (nothing in front when there are none). */
export function withSuggestionsFirst(text: string, suggestions: readonly LoginSuggestion[] | undefined): string {
  const block = suggestionsText(suggestions)
  return block ? block + '\n\n' + text : text
}

/** What a route supplies so the loop can run, fail and report in its own error type. */
export interface LoginRunHooks<T> {
  browser: BrowserService | undefined
  platform: string
  /** The wsp `opencliProfile` setting (a valid one wins over everything the browser says). */
  setting?: unknown
  /** `loginScope` of the call. */
  scope?: readonly string[] | undefined
  signal?: AbortSignal | undefined
  /** One search with this login; throws what it failed with. It never reports: the loop does. `warm`: keep the site tab (persistent session). */
  run(login: ResolvedLogin, warm: boolean): Promise<T>
  /** The fast failure for a profile the browser's rule says is not connected (before the plan existed; nothing is reported). */
  disconnected(login: ResolvedLogin): Error
  /** The site queue is busy: retryable. */
  busy(message: string, hint: string): Error
  /** Every candidate was skipped or failed over: not retryable, carries the last cause. */
  exhausted(message: string, hint: string, outcome: 'needs_login' | 'profile_disconnected'): Error
  /** Adds route-specific hints to a failure that ends the search. */
  decorate?(error: unknown, login: ResolvedLogin): Promise<unknown>
  /** Test seam. */
  now?: () => number
  /** Test seam: how long the quick login check may take (default 10 s). */
  probeBudgetMs?: number
}

export interface LoginRunResult<T> {
  value: T
  /** For the result's notes (scope, plan note, what was skipped or switched). */
  notes: string[]
  /** The browser profile id that produced the value (planned runs only). */
  profile?: string
  /** Login problems met on the way (a profile skipped or failed over); the caller shows them before the results. */
  suggestions?: LoginSuggestion[]
}

function loginOf(candidate: LoginPlanCandidate): ResolvedLogin {
  // The implicit candidate is no profile: no `--profile`, nothing to report to, nothing to name in a hint (the M1 texts for "no profile").
  if (candidate.implicit) return { rootArgs: [] }
  const value = candidate.opencliProfile === undefined ? undefined : opencliProfileOf(candidate.opencliProfile)
  return { ...value ? { opencliProfile: value } : {}, rootArgs: value ? ['--profile', value] : [], profile: { id: candidate.id, label: candidate.label, ...value ? { opencliProfile: value } : {} }, source: 'browser' }
}

async function takeTurn<T>(hooks: LoginRunHooks<T>, candidate: LoginPlanCandidate): Promise<{ release(): void } | undefined> {
  const { browser, platform, signal } = hooks
  if (typeof browser?.siteTurn !== 'function') return undefined
  try {
    const turn = await browser.siteTurn({ platform, profile: candidate.id, ...signal ? { signal } : {} })
    return turn && typeof turn.release === 'function' ? turn : undefined
  } catch (error) {
    if (isCancelled(error, signal)) throw error
    if ((error as { code?: unknown } | null)?.code === 'SITE_BUSY') throw hooks.busy('站点 ' + platform + ' 的搜索队列繁忙（profile「' + candidate.label + '」等了 60 秒仍没轮到）', '稍后重试；同一站点的搜索会排队，避免被风控')
    return undefined
  }
}

/**
 * One platform search over the login profiles, for both opencli routes:
 *  - the wsp `opencliProfile` setting set: one run with it (M1); a `loginScope` of the call gets a note that the setting overrides it;
 *  - else the browser's `loginPlan`: its candidates in order; a skipped one is not run; each run waits for its site turn, uses the
 *    candidate's `--profile` (and a persistent site session when the plan is warm), and is reported once; only "not logged in" and
 *    "not connected" move on to the next candidate (never a captcha, a risk control, a rate limit, a timeout or a contract error);
 *  - else (no plan, or no candidates): M1 (the browser's rule for the platform, fail fast for a profile known to be disconnected).
 */
export async function runWithLogin<T>(hooks: LoginRunHooks<T>): Promise<LoginRunResult<T>> {
  const { browser, platform, signal } = hooks
  const setting = opencliProfileOf(hooks.setting)
  const notes: string[] = []
  if (!setting && typeof browser?.loginPlan === 'function') {
    const plan = await readLoginPlan(browser, platform, hooks.scope)
    if (plan && plan.candidates.length) return planned(hooks, plan)
    if (plan) notes.push(...planNotes(plan))
  } else if (hooks.scope?.length) {
    notes.push(setting ? '本次搜索用 wsp 设置 opencliProfile（' + setting + '），它优先于 loginScope' : '登录范围没有生效：dsh-browser 没有提供登录策略（loginPlan）')
  }
  const login = await resolveLoginProfile({ setting: hooks.setting, browser, platform })
  if (login.connected === 'no') throw attachSuggestions(hooks.disconnected(login), single(browser, platform, login, 'not_connected'))
  try {
    const value = await hooks.run(login, false)
    reportLogin(browser, login, platform, { outcome: 'ok' })
    return { value, notes }
  } catch (error) {
    // One report per search, here: a cancelled search says nothing about the login and is not reported.
    const outcome = loginOutcomeOf(error, signal)
    reportLogin(browser, login, platform, outcome)
    const thrown = hooks.decorate ? await hooks.decorate(error, login) : error
    throw attachSuggestions(thrown, outcome?.outcome === 'needs_login' ? single(browser, platform, login, 'needs_login') : outcome?.outcome === 'profile_disconnected' ? single(browser, platform, login, 'not_connected') : [])
  }
}

async function planned<T>(hooks: LoginRunHooks<T>, plan: LoginPlan): Promise<LoginRunResult<T>> {
  const { browser, platform, signal } = hooks
  const now = hooks.now ?? Date.now
  const notes = planNotes(plan)
  const tries = plan.mode === 'failover' ? plan.candidates : plan.candidates.slice(0, 1)
  const causes: Cause[] = []
  for (const candidate of tries) {
    if (candidate.skip) { causes.push({ candidate, why: candidate.skip.reason, skipped: true }); continue }
    // The quick check goes first: a profile it finds logged out costs no site turn and no search.
    const checked = candidate.implicit ? undefined : await probeCandidate(hooks, candidate)
    if (checked) { causes.push({ candidate, why: checked === 'not_logged_in' ? 'needs_login' : 'disconnected', skipped: false, ...checked === 'not_logged_in' ? { probed: true } : {} }); continue }
    const login = loginOf(candidate)
    const turn = await takeTurn(hooks, candidate)
    try {
      const value = await hooks.run(login, plan.warm)
      if (!candidate.implicit) reportLogin(browser, login, platform, { outcome: 'ok' })
      if (causes.length) notes.push(causes.map(c => causeText(c, now())).join('；') + '，改用「' + candidate.label + '」')
      const suggestions = suggestionsOfCauses(browser, platform, causes)
      return { value, notes, ...candidate.implicit ? {} : { profile: candidate.id }, ...suggestions.length ? { suggestions } : {} }
    } catch (error) {
      if (candidate.implicit) throw attachSuggestions(hooks.decorate ? await hooks.decorate(error, login) : error, suggestionsOfCauses(browser, platform, causes))
      const outcome = loginOutcomeOf(error, signal)
      reportLogin(browser, login, platform, outcome)
      if (outcome && (outcome.outcome === 'needs_login' || outcome.outcome === 'profile_disconnected')) {
        causes.push({ candidate, why: outcome.outcome === 'needs_login' ? 'needs_login' : 'disconnected', skipped: false })
        if (plan.mode === 'failover') continue
      }
      throw attachSuggestions(hooks.decorate ? await hooks.decorate(error, login) : error, suggestionsOfCauses(browser, platform, causes))
    } finally {
      try { turn?.release() } catch { /* the turn is the browser's bookkeeping */ }
    }
  }
  const last = causes[causes.length - 1]!
  throw attachSuggestions(hooks.exhausted(
    '登录 profile 都不可用：' + causes.map(c => causeText(c, now())).join('；'),
    causes.map(c => causeHint(c, platform)).join('；'),
    last.why === 'needs_login' ? 'needs_login' : 'profile_disconnected',
  ), suggestionsOfCauses(browser, platform, causes))
}
