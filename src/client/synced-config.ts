/**
 * The running plugin's configuration as DSH 0.3.0 hands it to the browser face ("synced plugin configuration",
 * packages/client/modules README): the client `apply(ctx, config)` receives one reference per top-level `.volatile()` field of
 * the Host face's Config, `config.field.get()` reads the value the running plugin uses now, and `subscribe` fires when the Host
 * re-resolves it (a save from this card, another window, a hand-edited profile). Secret fields never arrive.
 *
 * On DSH 0.2.x the browser face gets no such object, so {@link syncedConfigOf} answers undefined and the card keeps its old
 * behaviour (read the readiness again after its own save). Nothing here is required for the card to work.
 * @module web-search-pro/client/synced-config
 */

export interface SyncedRef {
  get(): unknown
  subscribe(listener: () => void): () => void
}

/** Read-only view of the synced Config: field name -> reference (a 0.3.0 Proxy creates a reference for any name on first read). */
export type SyncedConfig = Readonly<Record<string, unknown>>

const isRef = (value: unknown): value is SyncedRef =>
  value !== null && typeof value === 'object' && typeof (value as SyncedRef).get === 'function' && typeof (value as SyncedRef).subscribe === 'function'

/**
 * The synced Config when `config` is one (DSH 0.3.0+): an object whose fields are references. `probe` names a field the Host face
 * declares volatile (the plugin's `engines`); on 0.2.x the argument is undefined or a plain object and the answer is undefined.
 */
export function syncedConfigOf(config: unknown, probe = 'engines'): SyncedConfig | undefined {
  if (config === null || typeof config !== 'object') return undefined
  try {
    if (isRef((config as Record<string, unknown>)[probe])) return config as SyncedConfig
    return Object.values(config).some(isRef) ? config as SyncedConfig : undefined
  } catch { return undefined }
}

/** The value the running plugin uses now for one field; undefined when the Host sends none (or it is secret). */
export function runningValue(config: SyncedConfig, field: string): unknown {
  try {
    const ref = config[field]
    return isRef(ref) ? ref.get() : undefined
  } catch { return undefined }
}

/**
 * Call `onChange` once after a burst of changes to any of `fields` (one save changes several fields; the Host sets them all before
 * notifying, but each reference notifies on its own). Returns the disposer.
 */
export function watchSynced(config: SyncedConfig, fields: Iterable<string>, onChange: () => void, delayMs = 250): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const fire = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => { timer = undefined; onChange() }, delayMs)
  }
  const stops: (() => void)[] = []
  for (const field of new Set(fields)) {
    try {
      const ref = config[field]
      if (isRef(ref)) stops.push(ref.subscribe(fire))
    } catch { /* a field the Host does not sync */ }
  }
  return () => {
    if (timer !== undefined) clearTimeout(timer)
    for (const stop of stops) { try { stop() } catch { /* already gone */ } }
  }
}
