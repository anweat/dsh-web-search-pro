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
import type { BrowserService, LoginOutcome, LoginProfilesView } from './browser-service.ts';
/** The browser profile a search is attributed to. */
export interface LoginProfileRef {
    id: string;
    label: string;
    opencliProfile?: string;
}
export interface ResolvedLogin {
    /** The opencli profile to pass as `--profile` (undefined: opencli's own default). */
    opencliProfile?: string;
    /** Root argv for opencli: `--profile X` or nothing. */
    rootArgs: string[];
    /** The browser profile outcomes are reported to; absent when none could be told (nothing is reported then). */
    profile?: LoginProfileRef;
    /** Where the profile choice came from: the wsp `opencliProfile` setting, or the browser's rule for the platform. */
    source?: 'setting' | 'browser';
    /** What the browser's profile list says about that profile's connection (absent: no list, or the profile is not in it). */
    connected?: 'yes' | 'no' | 'unknown';
}
/** The browser's own profile list, or undefined when it has no such method, throws, or is slow. */
export declare function readLoginProfiles(browser: BrowserService | undefined, budgetMs?: number): Promise<LoginProfilesView | undefined>;
/**
 * The profile choice of one opencli platform search:
 *  1. the wsp setting `opencliProfile`, when set (then the browser profile whose `opencliProfile` / `contextId` equals it, if any, is the
 *     one reported to);
 *  2. else the browser's `loginProfileFor({ platform })`: its `opencliProfile` is passed (none: opencli's default) and it is the one reported to;
 *  3. else nothing: no `--profile`, no report.
 */
export declare function resolveLoginProfile(input: {
    setting?: unknown;
    browser: BrowserService | undefined;
    platform: string;
    budgetMs?: number;
}): Promise<ResolvedLogin>;
/**
 * The failure for a profile that is not connected. When the profile came from the browser's rule it names the browser profile and points at
 * dsh-browser first; when it came from the wsp setting it keeps the wording of OpenCLI's own message (and mentions `loginProfiles` only
 * when the setting matched a browser profile).
 */
export declare function profileDisconnectedProblem(login: ResolvedLogin, platform: string): {
    message: string;
    hint: string;
};
/** Where to log in when the search ran in a known browser profile. */
export declare function profileLoginHint(profile: LoginProfileRef, platform: string): string;
/** Appended to the profile_required / profile_disconnected hints when the browser has login profiles. */
export declare const LOGIN_PROFILES_HINT = "\uFF1B\u4E5F\u53EF\u4EE5\u5728 dsh-browser \u7684 `loginProfiles` \u8BBE\u7F6E\u91CC\u7ED9\u8FD9\u4E2A\u5E73\u53F0\u6307\u5B9A profile";
/** Whether the browser has any login profile (a short, guarded read). */
export declare function browserHasProfiles(browser: BrowserService | undefined, login?: ResolvedLogin): Promise<boolean>;
/**
 * The same failure with the remedy that fits where the search ran: the not-logged-in hint names the Chrome profile to log in to;
 * the profile_required / profile_disconnected hint also points at the browser's `loginProfiles` setting when it has profiles.
 */
export declare function withProfileHints(error: unknown, ctx: {
    browser: BrowserService | undefined;
    login: ResolvedLogin;
    platform: string;
}): Promise<unknown>;
/** True when the search ended because the caller cancelled it (such a search says nothing about the login). */
export declare function isCancelled(error: unknown, signal?: AbortSignal): boolean;
/** The outcome dsh-browser records for a search that ended in `error`; `ok` for an explicit empty answer; undefined for a cancelled search. */
export declare function loginOutcomeOf(error: unknown, signal?: AbortSignal): {
    outcome: LoginOutcome;
    code?: string;
} | undefined;
/** Tells the browser what a search found out about a login. Never throws, never waits: a search is never failed or delayed by it. */
export declare function reportLogin(browser: BrowserService | undefined, login: ResolvedLogin | undefined, platform: string, outcome: {
    outcome: LoginOutcome;
    code?: string;
} | undefined): void;
