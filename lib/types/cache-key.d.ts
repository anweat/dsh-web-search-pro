/**
 * Bump when the search-result shape or parser changes so stale cached rows
 * (e.g. ddg results saved before the snippet-regex fix) stop being replayed.
 * Store.cleanupLegacyCacheKeys() purges rows whose key no longer matches this
 * version on startup.
 */
export declare const SEARCH_CACHE_VERSION = 4;
export interface SearchCacheInput {
    query: string;
    engines: readonly string[];
    count: number;
    multi: boolean;
    exa?: Record<string, unknown>;
    /** Auth profile / rule pack bindings of the platform providers in `engines` (absent when none applies, so existing keys are unchanged). */
    browser?: Record<string, {
        authProfile?: string;
        rulePack?: string;
    }>;
    /** `loginScope` of a call whose engines include an opencli platform (the browser's plan chooses among fewer profiles). */
    loginScope?: string[];
}
export interface PlatformCacheInput {
    platform: string;
    query: string;
    url?: string;
    count: number;
    authProfile?: string;
    rulePack?: string;
    /** The Chrome profile OpenCLI drives, for platforms an OpenCLI backend can answer (another profile may be logged in differently). Absent when unset, so existing keys are unchanged. */
    opencliProfile?: string;
    /** The dsh-browser login profile (id) that answers, or answered, the search under the browser's login plan. Absent without a plan, so existing keys are unchanged. */
    loginProfile?: string;
}
export declare function createSearchCacheKey(input: SearchCacheInput): string;
/** True when a persisted cache key was minted with the current search version. */
export declare function isCurrentSearchCacheKey(key: string): boolean;
export declare function createPlatformCacheKey(input: PlatformCacheInput): string;
