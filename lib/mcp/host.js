/**
 * The web-search-pro services and the MCP tool set, without Cordis.
 *
 * Builds the same objects `index.ts` builds inside dsh (store, overlay, router, fetch, evidence) against a
 * {@link createShimContext} context, and projects the action registry onto MCP tools:
 *
 * | tool          | runs                                                       | side |
 * |---------------|------------------------------------------------------------|------|
 * | `web_search`  | `search.run` (evidence pack with `task`, plain list without) | read |
 * | `web_fetch`   | `read.fetch`                                               | read |
 * | `web_index`   | the catalog (no action runs)                               | read |
 * | `web_call`    | read-only actions only (see access.ts)                     | read |
 * | `web_admin`   | every other action: installs, writes, deletes, cache.clear | write|
 * | `browser_*`   | the in-process dsh-browser's own two tools, when loaded    | write|
 *
 * Differences from the dsh plugin, all deliberate:
 * - no credentials service: keys come from the process environment under the plugin's own variable names;
 * - no Host search seam: the `seam` source is always disabled (DeepSeek's API source works as before);
 * - no dsh approval prompt: write actions are split off into `web_admin`, which checks with an {@link Approver}
 *   (approval.ts: MCP elicitation by default, the client's own per-tool prompt only when configured) before running.
 * @module web-search-pro/mcp/host
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveConfig } from "../config.js";
import { SEARCH_CACHE_VERSION } from "../cache-key.js";
import { Store } from "../store.js";
import { browserState, usableBrowser } from "../browser-access.js";
import { SearchRouter } from "../router.js";
import { FetchService } from "../fetch.js";
import { EvidenceService } from "../pipeline/service.js";
import { OverlayStore, overlayFileFor } from "../overlay.js";
import { ownRuntimeOf } from "../own/runtime.js";
import { ACTIONS, findAction } from "../actions/registry.js";
import { renderIndex } from "../actions/index-view.js";
import { renderEnvelope, runAction } from "../actions/run.js";
import { DEFAULT_FETCH_CHARS } from "../actions/format.js";
import { INDEX_PARAMETERS } from "../tool-defs.js";
import { createShimContext } from "./ctx.js";
import { adminActions, isReadOnlyAction, readOnlyActions } from "./access.js";
import { toJsonSchema } from "./schema.js";
/** The source that only exists inside dsh (the Host's own DeepSeek search). */
export const SEAM_SOURCE = 'seam';
/** Config keys that hold a secret literal: ignored here, keys come from the environment only. */
export const SECRET_LITERAL_KEYS = ['exaApiKey', 'jinaApiKey', 'bochaApiKey', 'githubToken', 'twitterAuthToken', 'twitterCt0'];
/** Drop secret literals from a plain configuration (top-level keys and `keyedSources.*.apiKey`). Returns the names dropped. */
export function stripSecretLiterals(config) {
    const out = { ...config };
    const dropped = [];
    for (const key of SECRET_LITERAL_KEYS)
        if (out[key] !== undefined) {
            delete out[key];
            dropped.push(key);
        }
    const keyed = out.keyedSources;
    if (keyed && typeof keyed === 'object' && !Array.isArray(keyed)) {
        const copy = {};
        for (const [id, spec] of Object.entries(keyed)) {
            if (spec && typeof spec === 'object' && 'apiKey' in spec) {
                const { apiKey: _drop, ...rest } = spec;
                copy[id] = rest;
                dropped.push(`keyedSources.${id}.apiKey`);
            }
            else
                copy[id] = spec;
        }
        out.keyedSources = copy;
    }
    return { config: out, dropped };
}
/** The configuration with `seam` disabled, whatever the file or the agent overlay say. */
export function withoutSeam(config) {
    const sources = config.sources ?? {};
    const disabled = sources.disabled ?? [];
    if (disabled.includes(SEAM_SOURCE))
        return config;
    return { ...config, sources: { ...sources, disabled: [...disabled, SEAM_SOURCE] } };
}
const CALL_INPUT = toJsonSchema({
    action: { type: 'string', required: true, description: 'Action name, e.g. search.run.' },
    args: { type: 'object', additionalProperties: true, description: 'Action arguments (web_index({action}) shows the schema).' },
});
export function createWebHost(options) {
    const log = options.log ?? (() => { });
    const { config: fileConfig, dropped } = stripSecretLiterals(options.config ?? {});
    const userConfig = { ...fileConfig, dbPath: options.dbPath, registerProvider: false };
    const resolved = withoutSeam(resolveConfig(userConfig));
    fs.mkdirSync(path.dirname(resolved.dbPath), { recursive: true });
    const store = new Store(resolved.dbPath, { onDiagnostic: message => log('store: ' + message) });
    try {
        store.cleanupLegacySearchCache('search:v' + SEARCH_CACHE_VERSION + ':');
    }
    catch { /* non-fatal */ }
    const loaded = options.browser;
    const getBrowser = () => loaded?.service;
    const ctx = createShimContext({ browser: getBrowser, log, ...options.credentials ? { credentials: options.credentials } : {} });
    const baseline = () => withoutSeam(resolveConfig(userConfig));
    let routerRef;
    const overlay = new OverlayStore({
        file: overlayFileFor(resolved.dbPath),
        baseline,
        known: id => routerRef === undefined || routerRef.registry.routeId(id) !== undefined || Object.hasOwn(baseline().customPlatforms ?? {}, id),
        knownSignature: () => String(routerRef?.registry.revision ?? -1),
    });
    const dynamic = () => withoutSeam(overlay.effective());
    const router = new SearchRouter(ctx, resolved, store, dynamic, getBrowser);
    routerRef = router;
    const fetchSvc = new FetchService(store, dynamic, getBrowser, () => router.deepseekAccess());
    const evidence = new EvidenceService({ router, fetch: fetchSvc, store, dynamic });
    const services = {
        config: resolved, dynamic, store, router, fetch: fetchSvc, browser: getBrowser, overlay,
        evidence: () => evidence,
        outputCap: () => dynamic().fetchDefaultChars ?? DEFAULT_FETCH_CHARS,
    };
    const run = async (action, args, signal) => {
        const envelope = await runAction(action, args, { ...services, signal: signal ?? new AbortController().signal, sessionId: 'mcp' });
        return { text: renderEnvelope(envelope, args), isError: !envelope.ok, value: envelope };
    };
    const refuse = (action, message, hint) => {
        const envelope = { ok: false, action, error: { code: 'POLICY_DENIED', message, hint } };
        return { text: renderEnvelope(envelope), isError: true, value: envelope };
    };
    const argsOf = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const searchAction = findAction('search.run');
    const fetchAction = findAction('read.fetch');
    const readList = readOnlyActions();
    const adminList = adminActions();
    const browserNote = () => {
        if (!loaded)
            return 'Browser: unavailable here (' + (options.browserReason ?? 'not loaded') + '); read.snapshot, login platforms and rendering do not work.';
        const state = browserState(getBrowser());
        return state.state === 'ready' ? 'Browser: in-process dsh-browser loaded; browser_index / browser_call drive it directly.' : 'Browser: ' + state.state + (state.reason ? ' (' + state.reason + ')' : '');
    };
    const routing = () => [
        '',
        'MCP routing: search.run is also the tool web_search, read.fetch is web_fetch. web_call runs read-only actions only: ' + readList.join(', ') + '.',
        (options.admin === false ? 'Write actions are not available on this server (read-only): ' : 'Write actions run through web_admin, each after the user\'s approval: ') + adminList.join(', ') + '.',
        ...options.approvalNote ? [options.approvalNote()] : [],
        'The seam source (dsh\'s built-in search) does not exist here; keys come from environment variables only.',
        browserNote(),
    ].join('\n');
    const tools = [
        {
            name: 'web_search',
            side: 'read',
            description: 'Search the web. With `task` (one-sentence goal) and optionally `profile`/`needs`/`constraints`: an evidence pack of only the passages that answer the needs, with evidenceIds, citations and explicit gaps. Without `task`: a plain ranked source list. `platform` searches one platform instead. Same action as web_call search.run.',
            inputSchema: toJsonSchema(searchAction.params),
            annotations: { title: 'Web search (evidence pack)', readOnlyHint: true, openWorldHint: true },
            handler: (args, extra) => run('search.run', argsOf(args), extra?.signal),
        },
        {
            name: 'web_fetch',
            side: 'read',
            description: 'Fetch one URL as readable text (Jina reader / HTTP + extraction rules / browser rendering when available). Long pages: continue with offset=nextOffset. Same action as web_call read.fetch.',
            inputSchema: toJsonSchema(fetchAction.params),
            annotations: { title: 'Fetch a web page', readOnlyHint: true, openWorldHint: true },
            handler: (args, extra) => run('read.fetch', argsOf(args), extra?.signal),
        },
        {
            name: 'web_index',
            side: 'read',
            description: 'Web search and reading index. No args: groups. {group}: its actions. {action}: one schema. {query}: keyword search. Says which actions web_call (read-only) and web_admin (writes) run.',
            inputSchema: toJsonSchema(INDEX_PARAMETERS),
            annotations: { title: 'Web capability index', readOnlyHint: true, openWorldHint: false },
            async handler(args) {
                const a = argsOf(args);
                const env = { skillAvailable: false, browserReady: browserState(usableBrowser(getBrowser())).state === 'ready', ownPlatforms: ownRuntimeOf(store).platforms.indexLines() };
                const value = renderIndex(a, env);
                let text = value.text;
                if (value.level === 'root')
                    text += '\n' + routing();
                else if (value.level === 'action' && a.action && findAction(a.action))
                    text += '\n(run with ' + (isReadOnlyAction(a.action) ? 'web_call' : 'web_admin') + ')';
                return { text, isError: false, value: { ...value, text } };
            },
        },
        {
            name: 'web_call',
            side: 'read',
            description: 'Run one READ-ONLY web action: search.*, read.*, history.list|replay|expand|export, sources.status|deps, rules.list|export, cache.stats, platforms.list|guide|try, config.inspect|export. Writes go to web_admin. INVALID_ARGS replies carry the schema.',
            inputSchema: CALL_INPUT,
            annotations: { title: 'Run a read-only web action', readOnlyHint: true, openWorldHint: true },
            async handler(args, extra) {
                const a = argsOf(args);
                const action = typeof a.action === 'string' ? a.action : '';
                if (findAction(action) && !isReadOnlyAction(action))
                    return refuse(action, `${action} changes stored state or the machine; web_call runs read-only actions only`, options.admin === false ? 'This server is read-only; tell the user.' : `Call web_admin({action:"${action}", args}) instead; the user is asked to approve it.`);
                return run(action, argsOf(a.args), extra?.signal);
            },
        },
        {
            name: 'web_admin',
            side: 'write',
            description: 'Run one web action that WRITES or installs: sources.install, rules.upsert|remove|import, history.delete, cache.clear, platforms.create|update|note|direction|entry|rate|login|revert|remove, config.set_order|set_confidence|upsert_cli|remove_cli|reset. Each call needs the user\'s approval (asked through the client, or refused when it cannot be asked: then tell the user, do not retry). Read-only actions go to web_call.',
            inputSchema: CALL_INPUT,
            annotations: { title: 'Run a web action that changes state', readOnlyHint: false, destructiveHint: true, openWorldHint: true },
            async handler(args, extra) {
                const a = argsOf(args);
                const action = typeof a.action === 'string' ? a.action : '';
                if (findAction(action) && isReadOnlyAction(action))
                    return refuse(action, `${action} is read-only; web_admin runs write actions only`, `Call web_call({action:"${action}", args}) instead.`);
                if (findAction(action) && options.approve) {
                    const verdict = await options.approve(action, argsOf(a.args), extra?.signal);
                    if (!verdict.ok)
                        return refuse(action, verdict.message, verdict.hint);
                }
                return run(action, argsOf(a.args), extra?.signal);
            },
        },
    ];
    if (options.admin === false)
        tools.splice(tools.findIndex(tool => tool.name === 'web_admin'), 1);
    if (loaded) {
        for (const tool of loaded.tools) {
            tools.push({
                name: tool.name,
                side: tool.name === 'browser_index' ? 'read' : 'write',
                description: tool.description,
                inputSchema: tool.inputSchema,
                annotations: (tool.annotations ?? {}),
                handler: (args, extra) => tool.handler(args, extra),
            });
        }
    }
    // Every action is reachable through exactly one of web_call / web_admin.
    if (readList.length + adminList.length !== ACTIONS.length)
        throw new Error('action split does not cover the registry');
    return {
        tools,
        config: dynamic,
        ignoredSecrets: dropped,
        async close() {
            try {
                router.dispose();
            }
            catch { /* best-effort */ }
            try {
                store.close();
            }
            catch { /* best-effort */ }
            if (loaded) {
                try {
                    await loaded.close();
                }
                catch { /* best-effort */ }
            }
        },
    };
}
//# sourceMappingURL=host.js.map