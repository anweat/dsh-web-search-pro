import type { Context } from './context-types.ts'

/**
 * The host's Remote namespace for credential references. cordis 4.3 (DSH 0.4.0 line) registers it
 * as `remote:credentials`; cordis 4.0-4.2 (DSH 0.2.x / 0.3.0 lines) as `remote.credentials`.
 * cordis 4.3 still normalizes the dotted name, but cordis 4.2 does not know the colon form, and
 * that normalization is announced for removal — so the client does not name either key in its
 * static `inject`: it resolves whichever service the running host provides (`index.ts` watches
 * both keys with `ctx.inject` and asks the controller to read again once one arrives).
 */
export const CREDENTIALS_REMOTE_KEYS = ['remote:credentials', 'remote.credentials'] as const

export type CredentialView = { configured?: boolean; writable?: boolean }
export type CredentialsDescribeResult =
  | { ok: true; value: Record<string, CredentialView | undefined> }
  | { ok: false; value?: undefined }

export interface CredentialsRemote {
  describe(refs: string[]): Promise<CredentialsDescribeResult>
  set(ref: string, value: string): Promise<{ ok: boolean }>
}

/** Read the running host's credentials namespace without the inject requirement (works on every cordis line). */
export function credentialsRemote(ctx: Context): CredentialsRemote | undefined {
  const read = (ctx as unknown as { get?: (name: string) => unknown }).get
  if (typeof read !== 'function') return undefined
  for (const key of CREDENTIALS_REMOTE_KEYS) {
    const service = read.call(ctx, key)
    if (service !== undefined) return service as CredentialsRemote
  }
  return undefined
}
