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
export function createShimContext(options = {}) {
    const browser = options.browser;
    const getBrowser = typeof browser === 'function' ? browser : () => browser;
    const log = options.log ?? (() => { });
    const logger = (scope = 'web-search-pro') => ({
        info: message => log(`[${scope}] ${message}`),
        warn: message => log(`[${scope}] warn: ${message}`),
        error: message => log(`[${scope}] error: ${message}`),
        debug: () => { },
    });
    return {
        get(name) {
            if (name === 'browser')
                return getBrowser();
            if (name === 'credentials')
                return options.credentials;
            // web and anything else: not available outside dsh.
            return undefined;
        },
        logger,
    };
}
//# sourceMappingURL=ctx.js.map