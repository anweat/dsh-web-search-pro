/**
 * Loading the standalone dsh-browser into this process.
 *
 * The browser is optional, exactly as in dsh: when it cannot be loaded the search tools still work and the
 * browser-only capabilities (read.snapshot, login platforms, rendering) report themselves unavailable.
 *
 * Where it comes from, first match wins:
 * - `DSH_WEB_BROWSER=off`: not loaded.
 * - `DSH_WEB_BROWSER_MODULE`: a local path to dsh-browser's standalone entry (`src/standalone.ts` of a checkout,
 *   or `lib/standalone.js` of a build) — the way to use the `feat/mcp-server` branch before it is published.
 * - the package export `@anweat/dsh-browser/standalone`, when an installed version has it.
 *
 * (Each `DSH_WEB_*` name also answers to its legacy `CLAUDE_WEB_*` alias, see env.ts.)
 *
 * Calls the dsh approval rules would ask about are allowed (`ask: allow`) only when the approval mode trusts the
 * client's own per-tool prompt (`DSH_WEB_APPROVAL=client`); in every other mode they are refused, because the
 * standalone entry cannot ask per call. `DSH_WEB_BROWSER_ASK` (`allow` / `deny`) overrides that.
 * @module web-search-pro/mcp/browser
 */
var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expandHome } from "./paths.js";
import { webEnv } from "./env.js";
export async function loadBrowser(options) {
    const env = options.env ?? process.env;
    const importer = options.importer ?? (specifier => import(__rewriteRelativeImportExtension(specifier)));
    const off = webEnv(env, 'BROWSER');
    if ((off.value ?? '').toLowerCase() === 'off')
        return { ok: false, reason: `disabled by ${off.name}=off` };
    const module = webEnv(env, 'BROWSER_MODULE');
    const local = module.value;
    const from = local ? module.name : '@anweat/dsh-browser/standalone';
    const specifier = local ? pathToFileURL(path.resolve(expandHome(local))).href : '@anweat/dsh-browser/standalone';
    let mod;
    try {
        mod = await importer(specifier);
    }
    catch (error) {
        return { ok: false, reason: `dsh-browser standalone entry not loadable from ${from}: ${firstLine(error)}` };
    }
    if (typeof mod.createStandaloneBrowser !== 'function')
        return { ok: false, reason: 'the loaded dsh-browser has no createStandaloneBrowser (needs the feat/mcp-server branch or later)' };
    try {
        const askSetting = webEnv(env, 'BROWSER_ASK').value;
        const ask = askSetting === 'deny' ? 'deny' : askSetting === 'allow' ? 'allow' : options.defaultAsk ?? 'allow';
        const policyAsk = webEnv(env, 'BROWSER_POLICY_ASK').value === 'allow' ? 'allow' : 'deny';
        const browser = mod.createStandaloneBrowser({ dataDir: options.dataDir, ...options.config ? { config: options.config } : {}, ask, policyAsk });
        return { ok: true, browser, source: from };
    }
    catch (error) {
        return { ok: false, reason: `dsh-browser failed to start: ${firstLine(error)}` };
    }
}
function firstLine(error) {
    const text = error instanceof Error ? error.message : String(error);
    return text.split('\n')[0].slice(0, 300);
}
//# sourceMappingURL=browser.js.map