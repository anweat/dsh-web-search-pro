/**
 * The error every search engine and CLI adapter throws. Leaf module (no imports), so both engines.ts and the CLI adapter
 * layer can extend it without an import cycle.
 * @module web-search-pro/engine-error
 */

/**
 * What a rendered search page turned out to be, as dsh-browser's `searchPage` reports it (docs/session-p0-contract.md). It rides
 * on the error as `outcome`, so a chain's notes and `sources.status` can say what happened beyond the error code.
 */
export type SearchPageOutcome =
  | 'ok' | 'empty' | 'empty_unconfirmed' | 'needs_login' | 'captcha' | 'blocked' | 'rate_limited' | 'site_error' | 'network' | 'timeout' | 'contract_drift'

/** What a platform search tells dsh-browser about the login of the Chrome profile it ran in (see `login-profile.ts`). */
export type LoginOutcomeTag = 'ok' | 'needs_login' | 'empty_unconfirmed' | 'blocked' | 'rate_limited' | 'profile_disconnected' | 'error'

/**
 * A login problem a search met on a platform of THIS request, with what the browser knows about fixing it (`loginHelp`). It rides on the
 * outcome of a search that went on, and on the error of one that failed, up to the result text and the structured output.
 */
export interface LoginSuggestion {
  platform: string
  /** The browser profile (id) the problem was met in. */
  profile?: string
  profileLabel?: string
  reason: 'needs_login' | 'not_connected'
  loginUrl?: string
  registerUrl?: string
  canOpenLogin: boolean
  /** An own platform (platforms.*): its login is a file the user saves with `save-login.mjs --url`, never a Chrome profile. `name` is what the line calls it. */
  own?: boolean
  name?: string
  saveLoginCommand?: string
}

export class EngineError extends Error {
  /** The login problems this failure met (see {@link LoginSuggestion}); set by the login loop, merged by the chain. */
  loginSuggestions?: LoginSuggestion[]
  /** Set by the code that read the tool's own failure (a risk control, a rate limit, a profile that is not connected): the login outcome it stands for. Not part of any message. */
  loginOutcome?: LoginOutcomeTag
  /**
   * `retryAfterMs`: the service's own wait hint (Retry-After); the router uses it as the cooldown.
   * `outcome`: the state of the search page that led to this error, when a `searchPage` verdict did.
   */
  constructor(message: string, readonly code: string, readonly retryable = true, readonly retryAfterMs?: number, readonly outcome?: SearchPageOutcome) {
    super(message)
    this.name = 'EngineError'
  }
}

/**
 * What a failure tells the caller: its message, plus the remedy (`hint`, e.g. a CliAdapterError's login hint) when it has
 * one the message does not already contain. The one place a failure becomes text for a backend attempt or a chain note.
 */
export function describeFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const hint = (error as { hint?: unknown } | null)?.hint
  return typeof hint === 'string' && hint.trim() && !message.includes(hint) ? message + '（' + hint + '）' : message
}
