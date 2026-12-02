/**
 * Consumer-side contract for the `browser` service provided by dsh-browser.
 * Keep this surface derived from the provider's public type so incompatible
 * browser changes fail web-search-pro's typecheck instead of drifting silently.
 * @module web-search-pro/browser-service
 */
import type { BrowserService as DshBrowserService } from '@anweat/dsh-browser';
import type { SearchPageOutcome } from './engine-error.ts';
/** A state of a rendered search page (docs/session-p0-contract.md in the dev repository). */
export type SearchPageState = SearchPageOutcome;
type SearchResultsArgs = Parameters<DshBrowserService['searchResults']>;
type RenderArgs = Parameters<DshBrowserService['render']>;
type SnapshotArgs = Parameters<DshBrowserService['snapshot']>;
/**
 * `pacedBy: 'caller'` (own platforms): the caller's own rate governs the host, so the browser neither retries 429 / 5xx nor delays per host.
 * The browser honours it only with an `authProfile` whose `allowedDomains` cover the URL; an older browser ignores it.
 */
export interface PacedBy {
    pacedBy?: 'caller';
}
/** `status` is the HTTP status of the main document, when the browser reports it (newer dsh-browser). */
export type RenderedPage = Awaited<ReturnType<DshBrowserService['render']>> & {
    status?: number;
};
/** The rows of a search page: the same shape `searchResults` returns. */
export type SearchPageItem = Awaited<ReturnType<DshBrowserService['searchResults']>>[number];
export interface SearchPageResult {
    state: SearchPageState;
    /** Only `ok` carries rows. */
    items: SearchPageItem[];
    tookMs: number;
    /** HTTP status of the main document. */
    status?: number;
    /** The final URL without query and hash. */
    finalUrl?: string;
    /** One English sentence saying what the verdict rests on; no cookie, token or page text. */
    detail?: string;
    /** The id of the AuthProfile the call used. */
    authProfile?: string;
}
/**
 * `searchPage` is OPTIONAL: it is written structurally here because the installed `@anweat/dsh-browser` types may not have it yet.
 * A service that has it is asked for a verdict; one that has not is driven through `searchResults` exactly as before.
 */
export interface SearchPageMethod {
    searchPage?(url: SearchResultsArgs[0], spec: SearchResultsArgs[1], opts?: NonNullable<SearchResultsArgs[2]> & {
        timeoutMs?: number;
    } & PacedBy): Promise<SearchPageResult>;
}
export type LoginAction = 'search' | 'read';
export type LoginState = 'ready' | 'needs_login' | 'unverified' | 'blocked' | 'unknown';
export type LoginOutcome = 'ok' | 'needs_login' | 'empty_unconfirmed' | 'blocked' | 'rate_limited' | 'profile_disconnected' | 'error';
export interface LoginStatusRow {
    platform: string;
    action: LoginAction;
    state: LoginState;
    evidence: 'observed' | 'checked' | 'probed';
    at: string;
    lastOkAt?: string;
    probedAt?: string;
    code?: string;
}
export interface LoginProfileView {
    id: string;
    label: string;
    opencliProfile?: string;
    platforms: string[];
    default: boolean;
    /** Platforms whose login strategies name this profile but that are not in `platforms` (their status rows are included). */
    strategyPlatforms?: string[];
    connected: 'yes' | 'no' | 'unknown';
    contextId?: string;
    status: LoginStatusRow[];
}
export interface LoginProfilesView {
    defaultProfile?: string;
    profiles: LoginProfileView[];
}
/**
 * The login profiles of dsh-browser (which Chrome profile logs in to which platform) are OPTIONAL too, written structurally for the same
 * reason as `searchPage`. A service without them (older, or no profiles configured) leaves every search exactly as it was.
 */
export interface LoginProfileMethods {
    loginProfiles?(): Promise<LoginProfilesView>;
    loginProfileFor?(input: {
        platform: string;
    }): {
        id: string;
        label: string;
        opencliProfile?: string;
    } | undefined;
    reportLoginOutcome?(input: {
        profile: string;
        platform: string;
        action: LoginAction;
        outcome: LoginOutcome;
        code?: string;
    }): void;
}
/** One login profile a platform search may try, in order (the browser decides the order and which are worth trying). */
export interface LoginPlanCandidate {
    id: string;
    label: string;
    opencliProfile?: string;
    skip?: {
        reason: 'disconnected' | 'needs_login';
        since?: string;
    }; /** Ask `loginProbe` before the site turn. */
    probe?: true; /** `@default` only: OpenCLI's own default profile, not a login profile (never probed, never reported, no suggestions). */
    implicit?: true;
}
/** How the browser wants one platform's searches spread over login profiles. */
export interface LoginPlan {
    mode: 'fixed' | 'failover' | 'single';
    candidates: LoginPlanCandidate[];
    scope: {
        source: 'user' | 'model' | 'none';
        profiles: string[];
        ignored?: string[];
    };
    /** Keep the site tab open between searches (`--site-session persistent`) instead of an ephemeral tab. */
    warm: boolean;
    note?: string;
}
/** The browser's login strategy and site queue: optional like the profile methods above. */
export interface LoginStrategyMethods {
    loginPlan?(input: {
        platform: string;
        scope?: string[];
    }): LoginPlan | Promise<LoginPlan>;
    /** Waits for this profile's turn on the site; rejects with code `SITE_BUSY` after 60 s, or with an AbortError. */
    siteTurn?(input: {
        platform: string;
        profile: string;
        signal?: AbortSignal;
    }): Promise<{
        release(): void;
        waitedMs: number;
    }>;
}
export type LoginProbeResult = 'not_logged_in' | 'cookie_present' | 'unknown' | 'unsupported' | 'not_connected' | 'error';
/** What the browser knows about logging in to a platform in a profile (M3a); both methods are optional. */
export interface LoginHelp {
    platform: string;
    profile?: {
        id: string;
        label: string;
    };
    loginUrl?: string;
    registerUrl?: string;
    canOpenLogin: boolean;
    muted: boolean;
    /** Own platforms (`profile: 'auth:<AuthProfile>'`): the command that saves the login file again (relative `node scripts/save-login.mjs ...`; wsp makes it absolute). `canOpenLogin` is false for them. */
    auth?: boolean;
    saveLoginCommand?: string;
}
export interface LoginHelpMethods {
    /** A quick cookie check of the profile's login (no site page is opened); never throws. */
    loginProbe?(input: {
        profile: string;
        platform: string;
        signal?: AbortSignal;
    }): Promise<{
        result: LoginProbeResult;
        message?: string;
    }>;
    /** `loginUrl` and `domains` are passed for an own platform (`profile: 'auth:<AuthProfile>'`), which the browser does not know by itself. */
    loginHelp?(input: {
        profile?: string;
        platform: string;
        loginUrl?: string;
        domains?: string[];
    }): LoginHelp;
}
/**
 * What dsh-browser says about an AuthProfile (login file) without giving anything of it away: its id, the domains it may be used on and
 * whether the file exists. Optional like the methods above: without it a platform cannot be bound to a login file.
 */
export interface AuthProfileView {
    id: string;
    allowedDomains: string[];
    hasStorageState: boolean;
}
export interface AuthProfileMethods {
    authProfileView?(id: string): AuthProfileView | undefined;
}
export type BrowserService = Pick<DshBrowserService, 'opencli' | 'close' | 'observe' | 'listTargets' | 'sessionState'> & {
    snapshot(url: SnapshotArgs[0], rules: SnapshotArgs[1], opts: SnapshotArgs[2] & PacedBy): ReturnType<DshBrowserService['snapshot']>;
    render(url: RenderArgs[0], rules: RenderArgs[1], opts?: NonNullable<RenderArgs[2]> & PacedBy): Promise<RenderedPage>;
    searchResults(url: SearchResultsArgs[0], spec: SearchResultsArgs[1], opts?: NonNullable<SearchResultsArgs[2]> & PacedBy): ReturnType<DshBrowserService['searchResults']>;
} & SearchPageMethod & LoginProfileMethods & LoginStrategyMethods & LoginHelpMethods & AuthProfileMethods;
export {};
