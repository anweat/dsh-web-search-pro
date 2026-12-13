/**
 * A minimal stand-in for the Cordis context the search services read.
 *
 * Outside dsh the router only ever asks the context for three services: `browser` (dsh-browser, optional), `credentials`
 * (the dsh credential store) and `web` (the Host's search seam). Here `browser` is the in-process standalone dsh-browser
 * service when one was loaded; `credentials` is a read-only view of the source keys loaded from the dsh store at
 * startup (dsh-credentials.ts) when any were, else undefined (keys then come from the process environment, the router's
 * own fallback); `web` is always undefined, so the `seam` source reports itself unavailable.
 * @module web-search-pro/mcp/ctx
 */
import type { BrowserService } from '../browser-service.ts';
import type { ShimCredentials } from './dsh-credentials.ts';
export interface ShimLogger {
    info(message: string): void;
    warn(message: string): void;
    error(message: string): void;
    debug(message: string): void;
}
export interface ShimContext {
    get(name: string): unknown;
    logger(scope?: string): ShimLogger;
}
export interface ShimOptions {
    /** The browser service, or a getter for it (read per call). Undefined: the browser is unavailable. */
    browser?: BrowserService | (() => BrowserService | undefined);
    /** Source keys loaded from the dsh credential store (memory only). Undefined: no credentials service. */
    credentials?: ShimCredentials;
    /** Where log lines go (stderr in the server; MCP stdio owns stdout). */
    log?: (line: string) => void;
}
export declare function createShimContext(options?: ShimOptions): ShimContext;
