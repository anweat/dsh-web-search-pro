/**
 * Credentials of the DeepSeek Search / Fetch API: the host's `ctx.deepseekAuth` first, then the plugin's own key.
 *
 * DSH 0.3.0 (`@deepseek-ai/dsh-deepseek-auth`, first shipped in 0.2.3-alpha.1) manages both DeepSeek credential kinds behind one
 * service: the API key (`DEEPSEEK_API_KEY` in DSH credentials, or the key of a connected model route) and the DeepSeek account
 * sign-in. The Search / Fetch API accepts both. When the host has the service, this module asks it first, so a user who only
 * signed in to their DeepSeek account can use the common source. When the host has no such service (the 0.2.0 - 0.2.2 lines),
 * or it has no credential for the endpoint, or it fails, the plugin's own key is used (settings literal -> DSH credentials ref
 * -> process environment, resolved by the router as before).
 *
 * The service's types are mirrored structurally here: importing the package would add a peer that 0.2.x hosts do not have.
 * Nothing here logs, caches or returns a credential except inside the {@link DeepSeekCredential} handed to one request.
 * @module web-search-pro/deepseek-auth
 */

export type DeepSeekCredentialSource = 'host-api-key' | 'host-account' | 'plugin-key'

/** The credential of one DeepSeek request, ready to send. */
export interface DeepSeekCredential {
  source: DeepSeekCredentialSource
  /** Absolute URL the request is sent to. */
  endpoint: string
  /** Credential headers (`authorization`, or what the account sign-in uses). */
  headers: Readonly<Record<string, string>>
  /** Values to redact from any error text. */
  secrets: readonly string[]
  /** Account sign-in only: invalidate this credential after a 401, so it is not sent again. */
  reject?: () => Promise<void>
  /** Account sign-in only: aborts when the user signs out while a request is in flight. */
  revoked?: AbortSignal
}

/** What `sources.status` and the readiness checks see: which credential a call would use now, without releasing it. */
export interface DeepSeekCredentialState {
  source?: DeepSeekCredentialSource
  /** Why the host's service could not be used (a misconfigured model route, an unreadable store); never a credential. */
  hostNote?: string
  /** True when the host has `ctx.deepseekAuth` at all. */
  hostService: boolean
}

export type DeepSeekPath = '/search' | '/fetch'

/** The `/v1/tools` prefix the Search and Fetch API live under, on the origin of the credential's deployment. */
export const DEEPSEEK_TOOLS_PATH = '/v1/tools'
export const DEEPSEEK_AUTH_CONSUMER = 'web-search-pro'

// ── the host service, structurally ──────────────────────────────────────────

type Kind = 'api-key' | 'account'
interface HostAuthorization {
  kind: Kind
  endpoint: string
  headers: Readonly<Record<string, string>>
  credentialHeaders?: Readonly<Record<string, string>> | undefined
  reject?(): Promise<void>
  revoked?: AbortSignal
}
interface HostCandidate { kind: Kind; endpoint: string; configured(): Promise<boolean>; resolve(signal?: AbortSignal): Promise<HostAuthorization | undefined> }
interface HostUnresolved { kind: Kind; unresolved: string; error: unknown }
interface HostRequest {
  consumer: string
  accepts: readonly Kind[]
  billing?: 'auto' | Kind
  route?: string | undefined
  destination: { path: string } | { url: string }
}
export interface HostDeepSeekAuth {
  candidates(request: HostRequest): (HostCandidate | HostUnresolved)[]
}

/** The host's service when it looks like `ctx.deepseekAuth`, else undefined (0.2.x hosts, tests). */
export function hostDeepSeekAuth(value: unknown): HostDeepSeekAuth | undefined {
  return value !== null && typeof value === 'object' && typeof (value as { candidates?: unknown }).candidates === 'function' ? value as HostDeepSeekAuth : undefined
}

/**
 * The request for one operation. The default endpoint is a path under the deployment of whichever kind is used (the API key
 * goes to `https://api.deepseek.com`, the account sign-in to the deployment the host names). A custom base URL in the settings
 * (`keyedSources.deepseek.baseUrl`) is an absolute destination: the host only binds a kind whose deployment has that origin, so
 * a host credential never reaches a gateway the user typed; the plugin's own key goes there instead. Billing is `auto`: on a
 * conversation that runs on the DeepSeek account route the account pays first, otherwise the API key, then the account.
 */
export function hostRequest(path: DeepSeekPath, customBase: string | undefined, route: string | undefined): HostRequest {
  return {
    consumer: DEEPSEEK_AUTH_CONSUMER,
    accepts: ['api-key', 'account'],
    billing: 'auto',
    ...route ? { route } : {},
    destination: customBase ? { url: customBase.replace(/\/+$/, '') + path } : { path: DEEPSEEK_TOOLS_PATH + path },
  }
}

const sourceOf = (kind: Kind): DeepSeekCredentialSource => (kind === 'account' ? 'host-account' : 'host-api-key')
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 300)

/** Credential header values, and the bare token of a `Bearer` value, for redaction. */
export function secretsOf(headers: Readonly<Record<string, string>>): string[] {
  const out = new Set<string>()
  for (const value of Object.values(headers)) {
    if (typeof value !== 'string' || value.length < 8) continue
    out.add(value)
    const bare = /^Bearer\s+(.+)$/i.exec(value)?.[1]
    if (bare && bare.length >= 8) out.add(bare)
  }
  return [...out]
}

/**
 * Which host kind would serve the request, in the order the host's billing tries them, asking each only whether a credential
 * is configured. An unresolved kind stops the walk (the host's own `authorize` would stop there too) and is reported as a note.
 */
export async function hostState(auth: HostDeepSeekAuth, request: HostRequest): Promise<{ source?: DeepSeekCredentialSource; note?: string }> {
  let candidates: (HostCandidate | HostUnresolved)[]
  try { candidates = auth.candidates(request) } catch (error) { return { note: 'ctx.deepseekAuth: ' + messageOf(error) } }
  for (const candidate of candidates) {
    if ('unresolved' in candidate) return { note: 'ctx.deepseekAuth: the ' + candidate.kind + ' ' + candidate.unresolved + ' does not resolve: ' + messageOf(candidate.error) }
    try { if (await candidate.configured()) return { source: sourceOf(candidate.kind) } } catch (error) { return { note: 'ctx.deepseekAuth: reading the ' + candidate.kind + ' credential failed: ' + messageOf(error) } }
  }
  return {}
}

/** Release the first configured host credential for the request; undefined (with a note when something failed) otherwise. */
export async function hostAuthorize(auth: HostDeepSeekAuth, request: HostRequest, signal?: AbortSignal): Promise<{ credential?: DeepSeekCredential; note?: string }> {
  let candidates: (HostCandidate | HostUnresolved)[]
  try { candidates = auth.candidates(request) } catch (error) { return { note: 'ctx.deepseekAuth: ' + messageOf(error) } }
  for (const candidate of candidates) {
    if ('unresolved' in candidate) return { note: 'ctx.deepseekAuth: the ' + candidate.kind + ' ' + candidate.unresolved + ' does not resolve: ' + messageOf(candidate.error) }
    let released: HostAuthorization | undefined
    try { released = await candidate.resolve(signal) } catch (error) {
      if (signal?.aborted) throw error
      return { note: 'ctx.deepseekAuth: the ' + candidate.kind + ' credential could not be used: ' + messageOf(error) }
    }
    if (!released) continue
    const reject = released.reject?.bind(released)
    return {
      credential: {
        source: sourceOf(released.kind),
        endpoint: released.endpoint,
        headers: released.headers,
        secrets: secretsOf({ ...released.headers, ...released.credentialHeaders }),
        ...reject ? { reject } : {},
        ...released.revoked ? { revoked: released.revoked } : {},
      },
    }
  }
  return {}
}

/** The plugin's own key as a credential: `Authorization: Bearer <key>` to `{base}{path}`. */
export function pluginCredential(key: string, base: string, path: DeepSeekPath): DeepSeekCredential {
  return { source: 'plugin-key', endpoint: base.replace(/\/+$/, '') + path, headers: { authorization: 'Bearer ' + key }, secrets: [key] }
}

/** One line for `sources.status`: which credential DeepSeek Search / Fetch uses. */
export function describeCredentialSource(source: DeepSeekCredentialSource | undefined): string {
  switch (source) {
    case 'host-api-key': return 'DSH host (ctx.deepseekAuth): API key'
    case 'host-account': return 'DSH host (ctx.deepseekAuth): DeepSeek account sign-in'
    case 'plugin-key': return 'plugin key (settings / credentials ref / environment)'
    default: return 'none'
  }
}

/**
 * Model route of the conversation that started the current tool call, when the host tells (0.3.0: `agents.currentInitiator()`),
 * so `auto` billing follows the conversation. Best effort: any failure means "no route" and the host's default order applies.
 */
export function currentRoute(agents: unknown): string | undefined {
  try {
    const initiator = (agents as { currentInitiator?: () => unknown } | undefined)?.currentInitiator?.() as { session?: { requestContext?: () => { provider?: unknown } | undefined } } | undefined
    const provider = initiator?.session?.requestContext?.()?.provider
    return typeof provider === 'string' && provider ? provider : undefined
  } catch { return undefined }
}
