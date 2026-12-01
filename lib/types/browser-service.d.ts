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
    }): Promise<SearchPageResult>;
}
export type LoginAction = 'search';
export type LoginState = 'ready' | 'needs_login' | 'unverified' | 'blocked' | 'unknown';
export type LoginOutcome = 'ok' | 'needs_login' | 'empty_unconfirmed' | 'blocked' | 'rate_limited' | 'profile_disconnected' | 'error';
export interface LoginStatusRow {
    platform: string;
    action: LoginAction;
    state: LoginState;
    evidence: 'observed' | 'checked';
    at: string;
    lastOkAt?: string;
    code?: string;
}
export interface LoginProfileView {
    id: string;
    label: string;
    opencliProfile?: string;
    platforms: string[];
    default: boolean;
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
export type BrowserService = Pick<DshBrowserService, 'render' | 'snapshot' | 'searchResults' | 'opencli' | 'close' | 'observe' | 'listTargets' | 'sessionState'> & SearchPageMethod & LoginProfileMethods;
export {};
