/**
 * Long operations the user may be waiting on (installing a CLI dependency with `sources.install`): what is running, since when
 * and for how long at most, and how the last ones ended. The settings card reads it through the `status` RPC and shows a
 * progress bar while something runs (DSH 0.3.0 plugin guideline: show progress for operations the user waits on). The Host's
 * tool system has no progress channel, so this is the only place the plugin can say it.
 *
 * Nothing secret goes in here: a label names the dependency and the installer, never a command line with values.
 * @module web-search-pro/long-ops
 */
export type LongOpKind = 'install';
export interface LongOpView {
    id: string;
    kind: LongOpKind;
    label: string;
    startedAt: number;
    /** The longest the operation may take (its timeout), for a progress bar measured against time. */
    timeoutMs: number;
    /** Present once it ended. */
    endedAt?: number;
    outcome?: 'ok' | 'failed';
    /** A short reason when it failed (exit code, timeout). */
    detail?: string;
}
/** How long a finished operation stays in the view, so the card can show how it ended. */
export declare const LONG_OP_KEEP_MS = 60000;
export declare class LongOps {
    private readonly now;
    private readonly ops;
    private seq;
    constructor(now?: () => number);
    start(kind: LongOpKind, label: string, timeoutMs: number): {
        end(outcome: 'ok' | 'failed', detail?: string): void;
    };
    /** Running operations, then the ones that ended in the last minute, oldest first. */
    view(): LongOpView[];
    running(): boolean;
}
/** The plugin's registry (one plugin instance per process; tests make their own). */
export declare const longOps: LongOps;
