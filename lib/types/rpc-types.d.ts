/**
 * The private RPC channel between the settings card and the running plugin: the shapes it carries. Free of runtime imports (the card
 * bundle includes this file); the server half is src/rpc.ts. The calls:
 *  - `status`: what the plugin can tell about each source and backend right now (installed, ready, why not), from the same local probes
 *    as `sources.status`; never a search, never a login;
 *  - `trial`: runs ONE search of a custom CLI spec that is still a draft in the dialog, the way a real search would run it (probe, then the
 *    spec's command through the same runner and the same read-only guard), and reports what it parsed and what the tool said;
 *  - `overlay`: what the agent overlay holds (the settings an agent changed with `config.*`) and its newest audit entries;
 *  - `overlay.revoke`: drop overlay entries (one or several keys, or all), as the user: the card's "Revoke" and the second half of
 *    "Adopt" (the card writes the value into the profile first, then asks the plugin to drop the entry). Audited with actor `user`.
 *  - `platforms.list` / `platforms.detail`: the own platforms (自有平台) as the card's group shows them;
 *  - `platforms.setDirection`, `platforms.setRate`, `platforms.revert`, `platforms.remove`: the user's own edits from the card. They go
 *    through the same store functions and checks as the `platforms.*` actions (but not through the agent approval: the user clicked), and
 *    every version they store is noted `card: ...`. A refused edit comes back as `ok: false` with the message the action would give.
 * @module web-search-pro/rpc-types
 */
import type { OverlayView } from './overlay-types.ts';
import type { PendingRestart } from './restart.ts';
import type { LongOpView } from './long-ops.ts';
/** The channel prefix this plugin registers with the Host transport (Browser registers `/dsh-browser-assets` the same way). */
export declare const RPC_CHANNEL = "/dsh-web-search-pro";
/** `status`: readiness by source route id and by the backend legs of each platform chain (`<platform>/<backend>`). */
export interface StatusView {
    /** `credentialSource`: where a ready source's credential comes from (DeepSeek: the DSH host's ctx.deepseekAuth or the plugin key). */
    sources: Record<string, {
        available: boolean;
        reason?: string;
        confidence: number;
        credentialSource?: string;
    }>;
    legs: Record<string, {
        ready: boolean;
        reason?: string;
        confidence: number;
    }>;
    /** Settings the configuration holds that the running plugin only reads at start-up (the card shows "restart the plugin"). */
    pendingRestart?: PendingRestart[];
    /** Long operations running now (installing a CLI dependency) and those that ended in the last minute: the card shows progress. */
    operations?: LongOpView[];
    /** The agent overlay in one line: how many keys it overrides and whether it is being ignored. */
    overlay?: {
        revision: number;
        count: number;
        valid: boolean;
        problem?: string;
    };
}
export type { LongOpView, OverlayView, PendingRestart };
/** `overlay.revoke`: the keys to drop (`OverlayItem.key`), or `'all'`; `adopted` says the value was first written into the configuration. */
export interface RevokeRequest {
    keys: string[] | 'all';
    adopted?: boolean;
}
export interface TrialRequest {
    /** The key of the entry (`cliAdapters.<id>`). */
    id: string;
    /** The spec as the dialog has it now (validated by the server with the rule every spec goes through). */
    spec: unknown;
    /** The sample query; the dialog proposes one. */
    query: string;
}
/** What a trial found: the first results (as the runner mapped them) and the tool's own words, or the stage it stopped at and why. */
export type TrialResult = {
    ok: true;
    stage: 'search';
    probe: {
        version?: string;
        path?: string;
    };
    sources: {
        url: string;
        title?: string;
        snippet?: string;
        publishedAt?: string;
    }[];
    total: number;
    raw: string;
    elapsedMs: number;
} | {
    ok: false;
    stage: 'disabled' | 'validate' | 'probe' | 'search';
    message: string;
    errors?: string[];
    code?: string;
    hint?: string;
    raw?: string;
    elapsedMs?: number;
};
export type PlatformLoginState = 'ready' | 'needs_login' | 'unverified' | 'unbound';
export type DirectionPointKey = 'find' | 'paths' | 'login' | 'traffic';
/** One line of the platform list. */
export interface PlatformRow {
    id: string;
    name: string;
    summary: string;
    loginState: PlatformLoginState;
    rateDecided: boolean;
    /** The user's four direction points are not all recorded: the platform is closed to reads and searches. */
    awaitingDirection: boolean;
    /** Which of the four points are missing, in the order find, paths, login, traffic. */
    missing: DirectionPointKey[];
    entryCount: number;
    version: number;
    updatedAt: string;
}
export interface PlatformRate {
    concurrency?: number;
    minGapMs?: number;
    perMinute?: number;
}
/** A platform in full, as the card expands it. */
export interface PlatformDetail extends PlatformRow {
    domains: string[];
    authProfile?: string;
    loginUrl?: string;
    /** The user's four answers; a point not recorded is an empty string. */
    direction: Record<DirectionPointKey, string>;
    rate: PlatformRate;
    loginRules: {
        checkUrl?: string;
        loggedInMarker?: string;
        loggedOutMarker?: string;
    };
    /** The guide sections other than the direction points (paths, search, login, rate, notes, open), in order, empty ones included. */
    sections: {
        id: string;
        title: string;
        text: string;
    }[];
    entries: {
        name: string;
        kind: 'html' | 'json';
        url: string;
        item?: string;
        items?: string;
        title: string;
        link: string;
        text?: string;
    }[];
    rateLimit?: {
        at: string;
        status?: number;
        backoffMs: number;
        until: string;
        detail?: string;
    };
    /** Newest first. */
    history: {
        version: number;
        at: string;
        note?: string;
    }[];
}
export interface PlatformsList {
    platforms: PlatformRow[];
}
/** `platforms.remove`: whether there was a platform to remove, and the list as it is afterwards. */
export interface PlatformsRemoved extends PlatformsList {
    removed: boolean;
}
