/**
 * Long operations the user may be waiting on (installing a CLI dependency with `sources.install`): what is running, since when
 * and for how long at most, and how the last ones ended. The settings card reads it through the `status` RPC and shows a
 * progress bar while something runs (DSH 0.3.0 plugin guideline: show progress for operations the user waits on). The Host's
 * tool system has no progress channel, so this is the only place the plugin can say it.
 *
 * Nothing secret goes in here: a label names the dependency and the installer, never a command line with values.
 * @module web-search-pro/long-ops
 */

export type LongOpKind = 'install'

export interface LongOpView {
  id: string
  kind: LongOpKind
  label: string
  startedAt: number
  /** The longest the operation may take (its timeout), for a progress bar measured against time. */
  timeoutMs: number
  /** Present once it ended. */
  endedAt?: number
  outcome?: 'ok' | 'failed'
  /** A short reason when it failed (exit code, timeout). */
  detail?: string
}

/** How long a finished operation stays in the view, so the card can show how it ended. */
export const LONG_OP_KEEP_MS = 60_000

export class LongOps {
  private readonly ops = new Map<string, LongOpView>()
  private seq = 0

  constructor(private readonly now: () => number = Date.now) {}

  start(kind: LongOpKind, label: string, timeoutMs: number): { end(outcome: 'ok' | 'failed', detail?: string): void } {
    const id = kind + '-' + (++this.seq)
    this.ops.set(id, { id, kind, label, startedAt: this.now(), timeoutMs })
    return {
      end: (outcome, detail) => {
        const op = this.ops.get(id)
        if (op && op.endedAt === undefined) this.ops.set(id, { ...op, endedAt: this.now(), outcome, ...detail ? { detail: detail.slice(0, 200) } : {} })
      },
    }
  }

  /** Running operations, then the ones that ended in the last minute, oldest first. */
  view(): LongOpView[] {
    const now = this.now()
    for (const [id, op] of this.ops) if (op.endedAt !== undefined && now - op.endedAt > LONG_OP_KEEP_MS) this.ops.delete(id)
    return [...this.ops.values()].sort((a, b) => a.startedAt - b.startedAt)
  }

  running(): boolean {
    return [...this.ops.values()].some(op => op.endedAt === undefined)
  }
}

/** The plugin's registry (one plugin instance per process; tests make their own). */
export const longOps = new LongOps()
