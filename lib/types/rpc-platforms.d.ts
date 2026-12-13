/**
 * The `platforms.*` endpoints of the settings card's RPC channel: the own platforms (自有平台), listed and edited by the user. They call
 * the same store functions as the `platforms.*` actions, so every check is the actions' check; they skip only the agent approval (the user
 * clicked), and store each version with a `card: ...` note. A refusal is a value, never a throw.
 * @module web-search-pro/rpc-platforms
 */
import type { Store } from './store.ts';
export type PlatformsResult = {
    ok: true;
    value: unknown;
} | {
    ok: false;
    error: {
        code: 'bad-request' | 'not-found';
        message: string;
        details: Record<string, unknown>;
    };
};
export interface PlatformsServices {
    store?: Store;
    /** Tells the search router that the set of platforms changed (what the actions do after a revert or a remove). */
    syncPlatforms?: () => void;
}
export declare const PLATFORM_ENDPOINTS: readonly ["platforms.list", "platforms.detail", "platforms.setDirection", "platforms.setRate", "platforms.revert", "platforms.remove"];
/** Handles a `platforms.*` endpoint; the caller has checked the name is one of {@link PLATFORM_ENDPOINTS}. */
export declare function platformsEndpoint(endpoint: string, payload: Record<string, unknown>, services: PlatformsServices): PlatformsResult;
