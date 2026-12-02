/**
 * Running an own platform: one search through an entry, one page read, the judgement of "is the login still good", and what is reported
 * about it. Every request goes through the browser with the platform's AuthProfile; the caller holds the rate gate's ticket.
 * @module web-search-pro/own/run
 */
import type { WebSearchSource } from '@deepseek-ai/dsh-web';
import { EngineError, type LoginSuggestion } from '../engine-error.ts';
import type { BrowserService } from '../browser-service.ts';
import type { ExtractRule } from '../extract.ts';
import type { OwnRuntime } from './runtime.ts';
import { type Entry, type JsonEntry, type OwnPlatform } from './model.ts';
export interface OwnDeps {
    runtime: OwnRuntime;
    browser: BrowserService | undefined;
}
export declare const looksRateLimited: (text: string) => boolean;
export declare const looksLikeLoginPage: (text: string) => boolean;
/** The login page URL a request landed on: the final URL equals the platform's `loginUrl` in host and path. */
export declare function landedOnLogin(finalUrl: string | undefined, loginUrl: string | undefined): boolean;
/** The entry a call means: the named one, the only one, or an error that lists the names. */
export declare function pickEntry(platform: OwnPlatform, name: string | undefined): {
    name: string;
    entry: Entry;
};
/** The rows of a JSON reply, by the entry's dot paths; a link is resolved against the page URL and only http(s) rows are kept. */
export declare function rowsOfJson(data: unknown, entry: JsonEntry, pageUrl: string, count: number): WebSearchSource[];
/** What every browser call of an own platform with a login file carries: the login file, and that the platform's own rate paces the host. */
export declare const loginOptions: (platform: OwnPlatform) => {
    authProfile?: string;
    pacedBy?: "caller";
};
/** The `auth:` name under which dsh-browser records an AuthProfile's login state. */
export declare const authKey: (platform: OwnPlatform) => string;
/**
 * The suggestion that leads a result whose login file is no longer accepted: where to log in and the command that saves the file again.
 * dsh-browser's `loginHelp` composes the command (it knows the file's path); without it the command is built here with a placeholder for the path.
 * A platform the user muted gets none.
 */
export declare function ownLoginSuggestion(browser: BrowserService | undefined, platform: OwnPlatform): LoginSuggestion[];
/** The failure for a login that is no longer accepted; the suggestion rides on it. */
export declare function loggedOutError(deps: OwnDeps, platform: OwnPlatform, detail: string): EngineError;
/** The failure for a rate-limit answer: the gate backs off, the event is kept, and the message says to settle the rate with the user. */
export declare function rateLimitedError(deps: OwnDeps, platform: OwnPlatform, info: {
    status?: number;
    detail: string;
}): EngineError;
type LoginVerdict = 'in' | 'out' | 'unknown';
/** Opens `login.checkUrl` (once, inside the request's own turn) and reads the markers. Only called when a result looks wrong. */
export declare function checkLogin(deps: OwnDeps, platform: OwnPlatform, signal: AbortSignal | undefined): Promise<LoginVerdict>;
/** Tells dsh-browser how the login did (once per call, never throws) and keeps the platform's own login state. */
export declare function reportOutcome(deps: OwnDeps, platform: OwnPlatform, action: 'search' | 'read', result: {
    error: unknown;
} | 'ok', signal: AbortSignal | undefined): void;
/** `error` with the login suggestion lines in front of its message, for the paths that do not go through the router (platforms.try, read.fetch). */
export declare function withSuggestionLines(error: unknown): unknown;
/**
 * One search through an entry: waits for its turn under the platform's rate, runs the entry, judges the login, reports once.
 * Returns the rows; failures are EngineErrors (login suggestions attached, a rate limit backs the platform off).
 */
export declare function searchOwn(deps: OwnDeps, id: string, entryName: string | undefined, query: string, count: number, signal: AbortSignal | undefined): Promise<{
    rows: WebSearchSource[];
    entry: string;
}>;
/** True when the URL is the platform's login page or its path looks like one: a login wall there is what the page is, not a sign the login file expired. */
export declare function looksLikeLoginUrl(url: string, platform: OwnPlatform): boolean;
/**
 * One page of an own platform, read by the browser (with its login file when it has one). `isLoginWall` is the caller's page classifier.
 * The caller holds the rate gate's ticket. Refused before any request while the platform waits for the user's direction points.
 */
export declare function readOwn(deps: OwnDeps, platform: OwnPlatform, url: string, rules: ExtractRule[], maxChars: number, signal: AbortSignal | undefined, isLoginWall: (text: string) => boolean): Promise<{
    title?: string;
    text: string;
    note?: string;
}>;
/** `read.snapshot` of a page of an own platform: the same turn under the rate, the same login file, the same judgement as {@link readOwn}. */
export declare function snapshotOwn<T extends {
    title?: string;
    text: string;
}>(deps: OwnDeps, platform: OwnPlatform, url: string, signal: AbortSignal | undefined, isLoginWall: (text: string) => boolean, run: (options: {
    authProfile?: string;
    pacedBy?: 'caller';
}) => Promise<T>): Promise<T & {
    note?: string;
}>;
export {};
