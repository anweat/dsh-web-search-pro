/**
 * The request rate of an own platform, enforced here (dsh-browser's `siteTurn` only covers OpenCLI profiles).
 * Per platform: a first-in-first-out queue that honours `concurrency` (undecided = 1), `minGapMs` (undecided = 0) and `perMinute`;
 * and a back-off after a rate-limit answer (30 s, doubling, at most 5 min) during which new requests fail at once instead of waiting.
 * @module web-search-pro/own/rate
 */
import { EngineError } from '../engine-error.ts';
import type { RateStrategy } from './model.ts';
export interface GateClock {
    now(): number;
    /** Resolves after `ms`, or rejects with the signal's reason when it aborts first. */
    sleep(ms: number, signal?: AbortSignal): Promise<void>;
}
export declare const realClock: GateClock;
export declare const BACKOFF_FIRST_MS = 30000;
export declare const BACKOFF_MAX_MS = 300000;
export interface Ticket {
    release(): void;
    waitedMs: number;
}
/** Thrown to a request that arrives while the platform is backing off. */
export declare class BackoffError extends EngineError {
    readonly platform: string;
    readonly remainingMs: number;
    constructor(platform: string, remainingMs: number);
}
export declare class RateGate {
    clock: GateClock;
    private readonly lanes;
    constructor(clock?: GateClock);
    private lane;
    /** Waits for this request's turn under `rate`; the ticket's `release()` frees its place. Throws {@link BackoffError} while backing off. */
    acquire(id: string, rate: RateStrategy, signal?: AbortSignal): Promise<Ticket>;
    /** The platform answered with a rate limit: back off (30 s, doubling to 5 min) and say for how long. */
    limited(id: string): {
        backoffMs: number;
        until: number;
    };
    /** A request went through: the next limit starts the back-off from the beginning again. */
    served(id: string): void;
    /** Milliseconds of back-off left (0 = none). */
    backoffLeft(id: string): number;
    /** Forgets one platform's queue state (it was removed). */
    forget(id: string): void;
    private until;
}
