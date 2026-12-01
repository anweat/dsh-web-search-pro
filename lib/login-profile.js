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
import { classifyOpencliConnect, opencliProfileOf, opencliProfileProblem } from "./cli/opencli-profile.js";
import { CliAdapterError } from "./cli/runner.js";
/** How long a call waiting for the browser's profile list may delay a search. */
const LOOKUP_BUDGET_MS = 1000;
/** Resolves with `fallback` when the promise throws or takes longer than `ms`. The timer never keeps the process alive. */
async function within(promise, ms, fallback) {
    let timer;
    try {
        return await Promise.race([promise.catch(() => fallback), new Promise(resolve => { timer = setTimeout(() => resolve(fallback), ms); timer.unref?.(); })]);
    }
    finally {
        if (timer)
            clearTimeout(timer);
    }
}
const isText = (value) => typeof value === 'string' && value.length > 0;
function refOf(value) {
    if (value === null || typeof value !== 'object')
        return undefined;
    const { id, label, opencliProfile } = value;
    if (!isText(id))
        return undefined;
    return { id, label: isText(label) ? label : id, ...isText(opencliProfile) ? { opencliProfile } : {} };
}
/** The browser's own profile list, or undefined when it has no such method, throws, or is slow. */
export async function readLoginProfiles(browser, budgetMs = LOOKUP_BUDGET_MS) {
    if (typeof browser?.loginProfiles !== 'function')
        return undefined;
    try {
        const view = await within(Promise.resolve().then(() => browser.loginProfiles()), budgetMs, undefined);
        return view && Array.isArray(view.profiles) ? view : undefined;
    }
    catch {
        return undefined;
    }
}
/** `loginProfileFor` of the browser, guarded; a malformed answer counts as none. */
function profileFor(browser, platform) {
    if (typeof browser?.loginProfileFor !== 'function')
        return undefined;
    try {
        return refOf(browser.loginProfileFor({ platform }));
    }
    catch {
        return undefined;
    }
}
/**
 * The profile choice of one opencli platform search:
 *  1. the wsp setting `opencliProfile`, when set (then the browser profile whose `opencliProfile` / `contextId` equals it, if any, is the
 *     one reported to);
 *  2. else the browser's `loginProfileFor({ platform })`: its `opencliProfile` is passed (none: opencli's default) and it is the one reported to;
 *  3. else nothing: no `--profile`, no report.
 */
export async function resolveLoginProfile(input) {
    const setting = opencliProfileOf(input.setting);
    const assigned = profileFor(input.browser, input.platform);
    if (setting) {
        let profile = assigned?.opencliProfile === setting ? assigned : undefined;
        const view = await readLoginProfiles(input.browser, input.budgetMs);
        if (!profile) {
            const found = view?.profiles.find(p => p && (p.opencliProfile === setting || p.contextId === setting));
            profile = found ? refOf(found) : undefined;
        }
        return { opencliProfile: setting, rootArgs: ['--profile', setting], source: 'setting', ...profile ? { profile, ...connectedOf(view, profile) } : {} };
    }
    if (!assigned)
        return { rootArgs: [] };
    // A profile value opencli cannot take (whitespace, a leading "-") is the browser's mistake: ignore the whole rule rather than run a broken command.
    const value = assigned.opencliProfile === undefined ? undefined : opencliProfileOf(assigned.opencliProfile);
    if (assigned.opencliProfile !== undefined && (opencliProfileProblem(assigned.opencliProfile) || value === undefined))
        return { rootArgs: [] };
    const view = await readLoginProfiles(input.browser, input.budgetMs);
    return { ...value ? { opencliProfile: value } : {}, rootArgs: value ? ['--profile', value] : [], profile: assigned, source: 'browser', ...connectedOf(view, assigned) };
}
/** The connection state the browser's list gives a profile (nothing when there is no list or the profile is not in it). */
function connectedOf(view, profile) {
    const connected = view?.profiles.find(p => p && p.id === profile.id)?.connected;
    return connected === 'yes' || connected === 'no' || connected === 'unknown' ? { connected } : {};
}
/**
 * The failure for a profile that is not connected. When the profile came from the browser's rule it names the browser profile and points at
 * dsh-browser first; when it came from the wsp setting it keeps the wording of OpenCLI's own message (and mentions `loginProfiles` only
 * when the setting matched a browser profile).
 */
export function profileDisconnectedProblem(login, platform) {
    if (login.source === 'browser' && login.profile) {
        return {
            message: 'opencli: 登录 profile「' + login.profile.label + '」对应的 Chrome profile（' + (login.opencliProfile ?? 'opencli 默认') + '）没有连接（这不是登录问题）',
            hint: '在 Chrome 里打开这个 profile 并确认已启用 OpenCLI 扩展；或在 dsh-browser 的 `loginProfiles` 里把 ' + platform + ' 改到已连接的 profile',
        };
    }
    const own = classifyOpencliConnect('Browser profile "' + (login.opencliProfile ?? '') + '" is not connected');
    return { message: own.message, hint: own.hint + (login.profile ? LOGIN_PROFILES_HINT : '') };
}
// ── hints ───────────────────────────────────────────────────────────────────
const SITE_DOMAIN = {
    zhihu: 'zhihu.com', weibo: 'weibo.com', xiaohongshu: 'xiaohongshu.com', tieba: 'tieba.baidu.com', douyin: 'douyin.com', reddit: 'reddit.com', twitter: 'x.com',
    bilibili: 'bilibili.com', douban: 'douban.com', instagram: 'instagram.com', facebook: 'facebook.com', youtube: 'youtube.com', wechat: 'weixin.qq.com',
};
/** Where to log in when the search ran in a known browser profile. */
export function profileLoginHint(profile, platform) {
    return '在 Chrome profile「' + profile.label + '」里登录 ' + (SITE_DOMAIN[platform] ?? platform) + ' 后重试（opencli 用这个 profile 的登录态）';
}
/** Appended to the profile_required / profile_disconnected hints when the browser has login profiles. */
export const LOGIN_PROFILES_HINT = '；也可以在 dsh-browser 的 `loginProfiles` 设置里给这个平台指定 profile';
/** Whether the browser has any login profile (a short, guarded read). */
export async function browserHasProfiles(browser, login) {
    if (login?.profile)
        return true;
    return ((await readLoginProfiles(browser))?.profiles.length ?? 0) > 0;
}
/**
 * The same failure with the remedy that fits where the search ran: the not-logged-in hint names the Chrome profile to log in to;
 * the profile_required / profile_disconnected hint also points at the browser's `loginProfiles` setting when it has profiles.
 */
export async function withProfileHints(error, ctx) {
    if (!(error instanceof CliAdapterError))
        return error;
    let hint;
    if (error.code === 'CLI_NOT_LOGGED_IN' && ctx.login.profile)
        hint = profileLoginHint(ctx.login.profile, ctx.platform);
    else if (error.loginOutcome === 'profile_disconnected' && error.hint && !error.hint.includes('loginProfiles') && await browserHasProfiles(ctx.browser, ctx.login))
        hint = error.hint + LOGIN_PROFILES_HINT;
    if (!hint)
        return error;
    const next = new CliAdapterError(error.message, error.code, hint, error.retryable);
    if (error.loginOutcome)
        next.loginOutcome = error.loginOutcome;
    return next;
}
// ── outcomes ────────────────────────────────────────────────────────────────
const AUTH_CODES = new Set(['CLI_NOT_LOGGED_IN', 'ENGINE_AUTH', 'AUTH_REQUIRED']);
/** True when the search ended because the caller cancelled it (such a search says nothing about the login). */
export function isCancelled(error, signal) {
    if (signal?.aborted)
        return true;
    const name = error?.name;
    return name === 'AbortError';
}
/** The outcome dsh-browser records for a search that ended in `error`; `ok` for an explicit empty answer; undefined for a cancelled search. */
export function loginOutcomeOf(error, signal) {
    if (isCancelled(error, signal))
        return undefined;
    const fields = (error ?? {});
    const code = typeof fields.code === 'string' ? fields.code : undefined;
    const done = (outcome) => ({ outcome, ...code && outcome !== 'ok' ? { code } : {} });
    if (typeof fields.loginOutcome === 'string')
        return done(fields.loginOutcome);
    if (fields.outcome === 'empty_unconfirmed')
        return done('empty_unconfirmed');
    if (code === 'ENGINE_EMPTY')
        return done('ok');
    if (code !== undefined && AUTH_CODES.has(code))
        return done('needs_login');
    if (fields.outcome === 'captcha' || fields.outcome === 'blocked')
        return done('blocked');
    if (fields.outcome === 'rate_limited' || code === 'ENGINE_RATE_LIMIT')
        return done('rate_limited');
    if (fields.outcome === 'needs_login')
        return done('needs_login');
    return { outcome: 'error', ...code ? { code } : {} };
}
/** Tells the browser what a search found out about a login. Never throws, never waits: a search is never failed or delayed by it. */
export function reportLogin(browser, login, platform, outcome) {
    if (!outcome || !login?.profile || typeof browser?.reportLoginOutcome !== 'function')
        return;
    try {
        browser.reportLoginOutcome({ profile: login.profile.id, platform, action: 'search', outcome: outcome.outcome, ...outcome.code ? { code: outcome.code } : {} });
    }
    catch { /* the report is a courtesy */ }
}
//# sourceMappingURL=login-profile.js.map