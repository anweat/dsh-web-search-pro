/**
 * What the pieces of own-platform support share: the platform store, the rate gate and the run-time facts. One instance per Store, so the
 * search engine, `read.fetch` and the actions queue behind the same gate.
 * @module web-search-pro/own/runtime
 */

import type { Store } from '../store.ts'
import { OwnPlatforms } from './platforms.ts'
import { RateGate } from './rate.ts'
import type { PlatformState } from './model.ts'

export class OwnRuntime {
  readonly platforms: OwnPlatforms
  readonly gate = new RateGate()

  constructor(store: Store) {
    this.platforms = new OwnPlatforms(store)
  }

  /** A rate-limit answer: back off and keep the event where `platforms.guide` shows it. */
  recordRateLimit(id: string, info: { status?: number; detail?: string }): { backoffMs: number } {
    const { backoffMs, until } = this.gate.limited(id)
    this.platforms.setState(id, { rateLimit: { at: new Date(this.gate.clock.now()).toISOString(), ...info.status !== undefined ? { status: info.status } : {}, backoffMs, until: new Date(until).toISOString(), ...info.detail ? { detail: info.detail.slice(0, 200) } : {} } })
    return { backoffMs }
  }

  recordLogin(id: string, state: 'ready' | 'needs_login', code?: string): void {
    const before = this.platforms.state(id).login
    if (before?.state === state && !code && Date.now() - Date.parse(before.at) < 60_000) return
    this.platforms.setState(id, { login: { state, at: new Date().toISOString(), ...code ? { code } : {} } } as Partial<PlatformState>)
  }
}

const runtimes = new WeakMap<Store, OwnRuntime>()

/** The shared runtime of a store. */
export function ownRuntimeOf(store: Store): OwnRuntime {
  let runtime = runtimes.get(store)
  if (!runtime) { runtime = new OwnRuntime(store); runtimes.set(store, runtime) }
  return runtime
}
