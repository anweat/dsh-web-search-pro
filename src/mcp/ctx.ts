/**
 * A minimal stand-in for the Cordis context the search services read.
 *
 * Outside dsh the router only ever asks the context for three services: `browser` (dsh-browser, optional), `credentials`
 * (the dsh credential store) and `web` (the Host's search seam). Here `browser` is the in-process standalone dsh-browser
 * service when one was loaded, and the other two are always undefined: keys then come from the process environment
 * (the router's own fallback), and the `seam` source reports itself unavailable.
 * @module web-search-pro/mcp/ctx
 */

import type { BrowserService } from '../browser-service.ts'

export interface ShimLogger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
  debug(message: string): void
}

export interface ShimContext {
  get(name: string): unknown
  logger(scope?: string): ShimLogger
}

export interface ShimOptions {
  /** The browser service, or a getter for it (read per call). Undefined: the browser is unavailable. */
  browser?: BrowserService | (() => BrowserService | undefined)
  /** Where log lines go (stderr in the server; MCP stdio owns stdout). */
  log?: (line: string) => void
}

export function createShimContext(options: ShimOptions = {}): ShimContext {
  const browser = options.browser
  const getBrowser = typeof browser === 'function' ? browser : () => browser
  const log = options.log ?? (() => {})
  const logger = (scope = 'web-search-pro'): ShimLogger => ({
    info: message => log(`[${scope}] ${message}`),
    warn: message => log(`[${scope}] warn: ${message}`),
    error: message => log(`[${scope}] error: ${message}`),
    debug: () => {},
  })
  return {
    get(name: string): unknown {
      if (name === 'browser') return getBrowser()
      // credentials, web and anything else: not available outside dsh.
      return undefined
    },
    logger,
  }
}
