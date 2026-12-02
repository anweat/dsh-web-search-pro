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
import type { BrowserService, LoginOutcome, LoginPlan, LoginProfilesView } from './browser-service.ts';
import type { LoginSuggestion } from './engine-error.ts';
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
/** A profile id of `loginScope`, and how many a call may name. */
export declare const LOGIN_SCOPE_PATTERN: RegExp;
export declare const LOGIN_SCOPE_MAX = 8;
/** Why a `loginScope` value cannot be used (undefined = fine). */
export declare function loginScopeProblem(value: unknown): string | undefined;
/** The scope as the calls pass it on: deduplicated, absent when empty. */
export declare function loginScopeOf(value: unknown): string[] | undefined;
/** The id of the implicit plan candidate: OpenCLI's default profile when no login profile serves the platform. */
export declare const IMPLICIT_PROFILE = "@default";
/** The browser's login plan for a platform (and the scope the call named), or undefined when it has no such method, throws, is slow or answers nonsense. */
export declare function readLoginPlan(browser: BrowserService | undefined, platform: string, scope?: readonly string[], budgetMs?: number): Promise<LoginPlan | undefined>;
/**
 * The profile id the plan expects to answer first: the first candidate that is not skipped (a fixed or single plan looks at its first candidate only).
 * It keys the result cache before the search has run; the profile that really produced the result keys what is stored.
 */
export declare function expectedPlanProfile(plan: LoginPlan | undefined): string | undefined;
/** Expected profile id for the cache key of a search with this scope (no plan, no candidate: undefined). */
export declare function expectedLoginProfile(browser: BrowserService | undefined, platform: string, scope?: readonly string[]): Promise<string | undefined>;
/**
 * What to tell about the login problems of one platform in THIS request: one entry per profile the browser's `loginHelp` answers for.
 * A platform the user muted, a browser without `loginHelp`, a throwing or malformed answer: no entry (the M2 texts stay as they were).
 */
export declare function suggestionsFor(browser: BrowserService | undefined, platform: string, problems: readonly {
    profile: {
        id: string;
        label: string;
    };
    reason: LoginSuggestion['reason'];
}[]): LoginSuggestion[];
/** Union of suggestion lists without repeats (same platform, profile and reason). */
export declare function mergeSuggestions(...lists: readonly (readonly LoginSuggestion[] | undefined)[]): LoginSuggestion[];
/** Puts suggestions on a failure (merged with those it carries); returns the same error. */
export declare function attachSuggestions<E>(error: E, suggestions: readonly LoginSuggestion[]): E;
/** The suggestions a failure carries (none for anything else). */
export declare function suggestionsOfError(error: unknown): LoginSuggestion[];
/** One Chinese line per platform: what to log in to, where, and the button in the browser's settings card. */
export declare function suggestionLines(suggestions: readonly LoginSuggestion[]): string[];
/** The suggestion lines as one block, or '' for none. They go before everything else the model reads for that search. */
export declare function suggestionsText(suggestions: readonly LoginSuggestion[] | undefined): string;
/** `text` with the suggestion block in front (nothing in front when there are none). */
export declare function withSuggestionsFirst(text: string, suggestions: readonly LoginSuggestion[] | undefined): string;
/** What a route supplies so the loop can run, fail and report in its own error type. */
export interface LoginRunHooks<T> {
    browser: BrowserService | undefined;
    platform: string;
    /** The wsp `opencliProfile` setting (a valid one wins over everything the browser says). */
    setting?: unknown;
    /** `loginScope` of the call. */
    scope?: readonly string[] | undefined;
    signal?: AbortSignal | undefined;
    /** One search with this login; throws what it failed with. It never reports: the loop does. `warm`: keep the site tab (persistent session). */
    run(login: ResolvedLogin, warm: boolean): Promise<T>;
    /** The fast failure for a profile the browser's rule says is not connected (before the plan existed; nothing is reported). */
    disconnected(login: ResolvedLogin): Error;
    /** The site queue is busy: retryable. */
    busy(message: string, hint: string): Error;
    /** Every candidate was skipped or failed over: not retryable, carries the last cause. */
    exhausted(message: string, hint: string, outcome: 'needs_login' | 'profile_disconnected'): Error;
    /** Adds route-specific hints to a failure that ends the search. */
    decorate?(error: unknown, login: ResolvedLogin): Promise<unknown>;
    /** Test seam. */
    now?: () => number;
    /** Test seam: how long the quick login check may take (default 10 s). */
    probeBudgetMs?: number;
}
export interface LoginRunResult<T> {
    value: T;
    /** For the result's notes (scope, plan note, what was skipped or switched). */
    notes: string[];
    /** The browser profile id that produced the value (planned runs only). */
    profile?: string;
    /** Login problems met on the way (a profile skipped or failed over); the caller shows them before the results. */
    suggestions?: LoginSuggestion[];
}
/**
 * One platform search over the login profiles, for both opencli routes:
 *  - the wsp `opencliProfile` setting set: one run with it (M1); a `loginScope` of the call gets a note that the setting overrides it;
 *  - else the browser's `loginPlan`: its candidates in order; a skipped one is not run; each run waits for its site turn, uses the
 *    candidate's `--profile` (and a persistent site session when the plan is warm), and is reported once; only "not logged in" and
 *    "not connected" move on to the next candidate (never a captcha, a risk control, a rate limit, a timeout or a contract error);
 *  - else (no plan, or no candidates): M1 (the browser's rule for the platform, fail fast for a profile known to be disconnected).
 */
export declare function runWithLogin<T>(hooks: LoginRunHooks<T>): Promise<LoginRunResult<T>>;
