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

import type { BrowserService, LoginOutcome, LoginProfilesView } from './browser-service.ts'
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
