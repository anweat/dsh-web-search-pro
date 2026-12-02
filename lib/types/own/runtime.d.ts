/**
 * What the pieces of own-platform support share: the platform store, the rate gate and the run-time facts. One instance per Store, so the
 * search engine, `read.fetch` and the actions queue behind the same gate.
 * @module web-search-pro/own/runtime
 */
import type { Store } from '../store.ts';
import { OwnPlatforms } from './platforms.ts';
import { RateGate } from './rate.ts';
export declare class OwnRuntime {
    readonly platforms: OwnPlatforms;
    readonly gate: RateGate;
    constructor(store: Store);
    /** A rate-limit answer: back off and keep the event where `platforms.guide` shows it. */
    recordRateLimit(id: string, info: {
        status?: number;
        detail?: string;
    }): {
        backoffMs: number;
    };
    recordLogin(id: string, state: 'ready' | 'needs_login', code?: string): void;
}
/** The shared runtime of a store. */
export declare function ownRuntimeOf(store: Store): OwnRuntime;
