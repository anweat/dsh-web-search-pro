/**
 * The host's Remote namespace for credential references. cordis 4.3 (DSH 0.4.0 line) registers it
 * as `remote:credentials`; cordis 4.0-4.2 (DSH 0.2.x / 0.3.0 lines) as `remote.credentials`.
 * cordis 4.3 still normalizes the dotted name, but cordis 4.2 does not know the colon form, and
 * that normalization is announced for removal — so the client does not name either key in its
 * static `inject`: it resolves whichever service the running host provides (`index.ts` watches
 * both keys with `ctx.inject` and asks the controller to read again once one arrives).
 */
export const CREDENTIALS_REMOTE_KEYS = ['remote:credentials', 'remote.credentials'];
/** Read the running host's credentials namespace without the inject requirement (works on every cordis line). */
export function credentialsRemote(ctx) {
    const read = ctx.get;
    if (typeof read !== 'function')
        return undefined;
    for (const key of CREDENTIALS_REMOTE_KEYS) {
        const service = read.call(ctx, key);
        if (service !== undefined)
            return service;
    }
    return undefined;
}
//# sourceMappingURL=credentials-remote.js.map