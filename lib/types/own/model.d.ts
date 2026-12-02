/**
 * Own platforms (自有平台): the data model, its limits and the checks every write goes through.
 *
 * An own platform is a site the user can use and that needs a login (a company system, a self-hosted service, a subscribed database).
 * What sets it apart from a normal logged-in search is kept next to the platform: the rate that fits its environment, its login rules,
 * and its own paths and search entries. The agent writes this guide step by step, after asking the user for direction points.
 * Everything here is pure (no store, no browser), so the same checks serve the actions and the tests.
 * @module web-search-pro/own/model
 */
/** An own platform id; also the `search.run platform=` value, the guide's key and the `platform` of login reports. */
export declare const OWN_ID_PATTERN: RegExp;
export declare const ENTRY_NAME_PATTERN: RegExp;
export declare const SECTION_IDS: readonly ["direction", "paths", "search", "login", "rate", "notes", "open"];
export type SectionId = typeof SECTION_IDS[number];
export declare const SECTION_TITLES: Readonly<Record<SectionId, string>>;
export declare const SECTION_MAX_CHARS = 8000;
export declare const GUIDE_MAX_CHARS = 32000;
export declare const MAX_ENTRIES = 16;
export declare const MAX_DOMAINS = 16;
export interface RateStrategy {
    /** Requests in flight at once; undecided = 1. */
    concurrency?: number;
    /** Least gap between the starts of two requests; undecided = 0. */
    minGapMs?: number;
    /** Most requests started in any 60 seconds; undecided = no cap. */
    perMinute?: number;
}
export interface LoginRules {
    /** A page that shows whether the login still holds (on the platform's domains). */
    checkUrl?: string;
    /** Text that is on `checkUrl` while logged in. */
    loggedInMarker?: string;
    /** Text that is on `checkUrl` (or on the page) when logged out. */
    loggedOutMarker?: string;
}
/** A search page whose rows are read with CSS selectors in the rendered page. */
export interface HtmlEntry {
    kind: 'html';
    url: string;
    item: string;
    title: string;
    link: string;
    text?: string;
}
/** A JSON interface: `items` is the dot path of the array, the others are dot paths inside one item (`$` = the root / the item itself). */
export interface JsonEntry {
    kind: 'json';
    url: string;
    items: string;
    title: string;
    link: string;
    text?: string;
}
export type Entry = HtmlEntry | JsonEntry;
export declare const DIRECTION_KEYS: readonly ["find", "paths", "login", "traffic"];
export type DirectionKey = typeof DIRECTION_KEYS[number];
export type DirectionPoints = Record<DirectionKey, string>;
/** The four points, as the guide section labels them and as a missing list names them. */
export declare const DIRECTION_LABELS: Readonly<Record<DirectionKey, {
    line: string;
    short: string;
}>>;
export declare const DIRECTION_POINT_MAX = 2000;
export interface OwnPlatform {
    id: string;
    name: string;
    /** One line: what the platform is and what it holds. */
    summary: string;
    domains: string[];
    /** The dsh-browser AuthProfile (login file) every request of this platform goes through. */
    authProfile?: string;
    /** Where the user logs in (it may be on another domain than `domains`: SSO). */
    loginUrl?: string;
    rate: RateStrategy;
    login: LoginRules;
    guide: Partial<Record<SectionId, string>>;
    entries: Record<string, Entry>;
    /** The user's four answers (platforms.direction); the `direction` section is their rendering. Absent = not asked yet. */
    directionPoints?: DirectionPoints;
}
/** A platform as stored: the newest version, or one asked for by number. */
export interface OwnPlatformRecord {
    version: number;
    updatedAt: string;
    note?: string;
    platform: OwnPlatform;
}
/** Run-time facts about a platform (not versioned, not part of the guide). */
export interface PlatformState {
    rateLimit?: {
        at: string;
        status?: number;
        backoffMs: number;
        until: string;
        detail?: string;
    };
    login?: {
        state: 'ready' | 'needs_login';
        at: string;
        code?: string;
    };
}
export declare const rateDecided: (rate: RateStrategy) => boolean;
/** A host name in canonical form (lower case, no leading dot), or undefined when it is not one. */
export declare function normalizeDomain(raw: unknown): string | undefined;
/** True when `host` is `domain` or one of its subdomains. */
export declare const hostOnDomain: (host: string, domain: string) => boolean;
export declare const hostOnDomains: (host: string, domains: readonly string[]) => boolean;
/** Whether the login file's allowed domain (`wiki.corp`, `corp`, `*.corp`) covers the platform's `domain`. */
export declare function domainCoveredBy(domain: string, allowed: readonly string[]): boolean;
/** The platform domains the login file does not cover (empty = all covered). */
export declare const uncoveredDomains: (domains: readonly string[], allowed: readonly string[]) => string[];
/** Why `url` cannot be used as an address of a platform on `domains`, or undefined. A template may carry `{query}`. */
export declare function urlProblem(url: string, domains: readonly string[], what: string, template?: boolean): string | undefined;
/** The platform whose domains cover this URL's host, among `platforms`. */
export declare function platformForUrl<T extends {
    domains: readonly string[];
}>(platforms: readonly T[], url: string): T | undefined;
/** A complete entry from its parts, checked against the platform's domains. */
export declare function entryOf(input: Record<string, unknown>, domains: readonly string[]): Entry;
export declare function entryNameOf(value: unknown): string;
export declare function idOf(value: unknown): string;
export declare function domainsOf(value: unknown): string[];
export declare function loginUrlOf(value: unknown): string | undefined;
export declare function authProfileOf(value: unknown): string | undefined;
export declare function rateOf(input: Record<string, unknown>): RateStrategy;
export declare function loginRulesOf(input: Record<string, unknown>, domains: readonly string[]): LoginRules;
export declare function nameOf(value: unknown): string;
export declare function summaryOf(value: unknown): string;
export declare function sectionOf(value: unknown): SectionId;
/** Checks the limits that span several fields of one document; throws ActionArgError. */
export declare function checkDocument(platform: OwnPlatform): void;
/** Joins a note into a section: `replace` swaps the text, `append` adds a paragraph. Empty text clears the section. */
export declare function applyNote(current: string | undefined, text: string, mode: 'replace' | 'append'): string | undefined;
/** The points of the user's direction that are not recorded yet (all four when none was ever recorded). */
export declare const missingDirection: (platform: Pick<OwnPlatform, "directionPoints">) => DirectionKey[];
/** A platform is awaiting direction until the user's answers to all four questions are recorded. */
export declare const awaitingDirection: (platform: Pick<OwnPlatform, "directionPoints">) => boolean;
export declare const missingText: (platform: Pick<OwnPlatform, "directionPoints">) => string;
export declare const DIRECTION_QUESTIONS = "\u8981\u5728\u8FD9\u4E2A\u5E73\u53F0\u4E0A\u627E\u4EC0\u4E48\uFF1B\u54EA\u4E9B\u7A7A\u95F4\u6216\u8DEF\u5F84\u91CD\u8981\uFF1B\u767B\u5F55\u6709\u4EC0\u4E48\u8BB2\u7A76\uFF1B\u8FD9\u4E2A\u73AF\u5883\u80FD\u627F\u53D7\u591A\u5927\u7684\u8BBF\u95EE\u91CF";
/** The four answers as checked from a call: each a non-empty string of at most 2000 characters. */
export declare function directionOf(input: Record<string, unknown>): DirectionPoints;
/** The `direction` section as four labelled lines. */
export declare const directionText: (points: DirectionPoints) => string;
/** Raised, before any request is sent, by every way of reading an own platform that is still waiting for the user's direction points. */
export declare class PlatformNeedsDirectionError extends Error {
    readonly platformId: string;
    readonly hint = "\u5148\u95EE\u7528\u6237\u8FD9\u56DB\u4E2A\u95EE\u9898\u5E76\u7ED3\u675F\u8FD9\u4E00\u8F6E\uFF1B\u7528\u6237\u7B54\u590D\u540E\u7528 platforms.direction \u8BB0\u4E0B\u4ED6\u7684\u56DE\u7B54\uFF0C\u518D\u63A2\u7D22\u3002";
    constructor(platformId: string, name: string, missing: string);
}
/** Throws {@link PlatformNeedsDirectionError} while the platform is waiting for direction points. */
export declare function requireDirection(platform: OwnPlatform): void;
