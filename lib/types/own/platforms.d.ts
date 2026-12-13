/**
 * Storage and edits of own platforms in the plugin's store.db. Every write stores a NEW version of the whole document; the newest is the
 * current one; a revert is a new version that copies an old one. Run-time state (the last rate-limit event, the last login outcome) is kept
 * apart and is not versioned.
 * @module web-search-pro/own/platforms
 */
import type { Store } from '../store.ts';
import { type OwnPlatform, type OwnPlatformRecord, type PlatformState } from './model.ts';
export interface PlatformEdit {
    name?: string;
    summary?: string;
    domains?: string[];
    /** `''` clears it. */
    authProfile?: string;
    /** `''` clears it. */
    loginUrl?: string;
}
export declare class OwnPlatforms {
    private readonly store;
    private readonly source?;
    /** `source` prefixes the note of every version this instance writes (`card: direction`), so history shows who made a change. */
    constructor(store: Store, source?: string | undefined);
    /** The same platforms, with every write noted as made by `source` (the settings card's own clicks). */
    withSource(source: string): OwnPlatforms;
    /** The newest version of every platform, by id. */
    list(): OwnPlatformRecord[];
    get(id: string): OwnPlatformRecord | undefined;
    require(id: string): OwnPlatformRecord;
    history(id: string, limit?: number): {
        version: number;
        at: string;
        note?: string;
    }[];
    /** The platform whose domains cover this URL. */
    forUrl(url: string): OwnPlatformRecord | undefined;
    create(input: {
        id: string;
        name: string;
        summary: string;
        domains: string[];
        authProfile?: string;
        loginUrl?: string;
    }): OwnPlatformRecord;
    update(id: string, edit: PlatformEdit): OwnPlatformRecord;
    /** Records the user's four answers (replacing earlier ones): the gate opens, and the `direction` section shows them as four labelled lines. */
    direction(id: string, input: Record<string, unknown>): OwnPlatformRecord;
    note(id: string, section: unknown, text: string, mode: 'replace' | 'append'): OwnPlatformRecord;
    entry(id: string, name: unknown, input: Record<string, unknown>): OwnPlatformRecord;
    removeEntry(id: string, name: unknown): OwnPlatformRecord;
    /** Sets the given rate fields; a field passed as `null`-free number replaces, unnamed fields stay as they are. */
    rate(id: string, input: Record<string, unknown>): OwnPlatformRecord;
    /** Sets the whole rate: a field that is absent or null becomes undecided (the settings card's form), and all three may be cleared. */
    replaceRate(id: string, input: Record<string, unknown>): OwnPlatformRecord;
    login(id: string, input: Record<string, unknown>): OwnPlatformRecord;
    /** A new version that copies version `version`. */
    revert(id: string, version: number): OwnPlatformRecord;
    remove(id: string): boolean;
    state(id: string): PlatformState;
    setState(id: string, patch: Partial<PlatformState>): void;
    private mutate;
    private put;
    /** Each platform's login state for `sources.status`. */
    statuses(): OwnPlatformStatus[];
    /** One line per platform for `web_index`. */
    indexLines(limit?: number): string[];
}
export interface OwnPlatformStatus {
    id: string;
    name: string;
    state: string;
}
/** `自有平台: wiki 可用 · jira 需要登录（登录文件已失效）`. */
export declare const ownPlatformsLine: (items: readonly OwnPlatformStatus[]) => string;
export declare const loginStateText: (platform: OwnPlatform, state: PlatformState) => string;
/** `wiki — Company wiki: pages and spaces · 可用 · 限速已定 · 入口 2`. */
export declare function lineOf(platform: OwnPlatform, state: PlatformState): string;
