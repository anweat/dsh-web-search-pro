/**
 * The request rate of an own platform, enforced here (dsh-browser's `siteTurn` only covers OpenCLI profiles).
 * Per platform: a first-in-first-out queue that honours `concurrency` (undecided = 1), `minGapMs` (undecided = 0) and `perMinute`;
 * and a back-off after a rate-limit answer (30 s, doubling, at most 5 min) during which new requests fail at once instead of waiting.
 * @module web-search-pro/own/rate
 */

import { EngineError } from '../engine-error.ts'
import type { RateStrategy } from './model.ts'

export interface GateClock {
  now(): number
  /** Resolves after `ms`, or rejects with the signal's reason when it aborts first. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>
}

export const realClock: GateClock = {
  now: () => Date.now(),
  sleep: (ms, signal) => new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException('aborted', 'AbortError'))
    const onAbort = (): void => { clearTimeout(timer); reject(signal!.reason ?? new DOMException('aborted', 'AbortError')) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  }),
}

export const BACKOFF_FIRST_MS = 30_000
export const BACKOFF_MAX_MS = 300_000

interface Lane {
  active: number
  lastStart: number
  /** When the latest request finished: the gap is measured from it too, so it holds at the site however late the request reached it. */
  lastEnd: number
  starts: number[]
  /** Settles when the request ahead in line has been admitted. */
  tail: Promise<void>
  wakers: (() => void)[]
  backoffUntil: number
  backoffMs: number
}

export interface Ticket { release(): void; waitedMs: number }

/** Thrown to a request that arrives while the platform is backing off. */
export class BackoffError extends EngineError {
  constructor(readonly platform: string, readonly remainingMs: number) {
    super('自有平台 ' + platform + ' 正在退避：刚被限流，还要等约 ' + Math.ceil(remainingMs / 1000) + ' 秒才再发请求。和用户商量这个平台的访问节奏，再用 platforms.rate 定下来。', 'ENGINE_RATE_LIMIT', true, remainingMs, 'rate_limited')
    this.loginOutcome = 'rate_limited'
  }
}

export class RateGate {
  private readonly lanes = new Map<string, Lane>()

  constructor(public clock: GateClock = realClock) {}

  private lane(id: string): Lane {
    let lane = this.lanes.get(id)
    if (!lane) { lane = { active: 0, lastStart: -Infinity, lastEnd: -Infinity, starts: [], tail: Promise.resolve(), wakers: [], backoffUntil: 0, backoffMs: 0 }; this.lanes.set(id, lane) }
    return lane
  }

  /** Waits for this request's turn under `rate`; the ticket's `release()` frees its place. Throws {@link BackoffError} while backing off. */
  async acquire(id: string, rate: RateStrategy, signal?: AbortSignal): Promise<Ticket> {
    const lane = this.lane(id)
    const startedAt = this.clock.now()
    const ahead = lane.tail
    let admitted!: () => void
    lane.tail = new Promise<void>(resolve => { admitted = resolve })
    try {
      await this.until(ahead, signal)
      const concurrency = rate.concurrency ?? 1
      const gap = rate.minGapMs ?? 0
      for (;;) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('aborted', 'AbortError')
        const now = this.clock.now()
        if (lane.backoffUntil > now) throw new BackoffError(id, lane.backoffUntil - now)
        if (lane.active >= concurrency) { await this.until(new Promise<void>(resolve => lane.wakers.push(resolve)), signal); continue }
        let wait = Math.max(0, lane.lastStart + gap - now, lane.lastEnd + gap - now)
        if (rate.perMinute !== undefined) {
          lane.starts = lane.starts.filter(at => at > now - 60_000)
          if (lane.starts.length >= rate.perMinute) wait = Math.max(wait, lane.starts[0]! + 60_000 - now)
        }
        if (wait > 0) { await this.clock.sleep(wait, signal); continue }
        lane.active++
        lane.lastStart = now
        lane.starts.push(now)
        let released = false
        return {
          waitedMs: now - startedAt,
          release: () => {
            if (released) return
            released = true
            lane.active--
            lane.lastEnd = this.clock.now()
            for (const wake of lane.wakers.splice(0)) wake()
          },
        }
      }
    } finally {
      admitted()
    }
  }

  /** The platform answered with a rate limit: back off (30 s, doubling to 5 min) and say for how long. */
  limited(id: string): { backoffMs: number; until: number } {
    const lane = this.lane(id)
    // Several requests in flight can all be refused: one refusal starts the back-off, the others do not double it.
    if (lane.backoffUntil > this.clock.now()) return { backoffMs: lane.backoffMs, until: lane.backoffUntil }
    lane.backoffMs = lane.backoffMs ? Math.min(lane.backoffMs * 2, BACKOFF_MAX_MS) : BACKOFF_FIRST_MS
    lane.backoffUntil = this.clock.now() + lane.backoffMs
    return { backoffMs: lane.backoffMs, until: lane.backoffUntil }
  }

  /** A request went through: the next limit starts the back-off from the beginning again. */
  served(id: string): void {
    const lane = this.lanes.get(id)
    if (lane && lane.backoffUntil <= this.clock.now()) lane.backoffMs = 0
  }

  /** Milliseconds of back-off left (0 = none). */
  backoffLeft(id: string): number {
    return Math.max(0, (this.lanes.get(id)?.backoffUntil ?? 0) - this.clock.now())
  }

  /** Forgets one platform's queue state (it was removed). */
  forget(id: string): void { this.lanes.delete(id) }

  private until(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
    if (!signal) return promise
    if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('aborted', 'AbortError'))
    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => reject(signal.reason ?? new DOMException('aborted', 'AbortError'))
      signal.addEventListener('abort', onAbort, { once: true })
      promise.then(() => { signal.removeEventListener('abort', onAbort); resolve() }, error => { signal.removeEventListener('abort', onAbort); reject(error) })
    })
  }
}
