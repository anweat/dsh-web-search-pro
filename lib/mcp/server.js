/**
 * The MCP server: one stdio process serving the web tools and, when loaded, the in-process dsh-browser tools.
 *
 * Uses the low-level `Server` of `@modelcontextprotocol/sdk` because the tool inputs are already JSON Schema
 * (converted from the dsh shorthand by schema.ts); the high-level `McpServer` wants zod shapes.
 *
 * Nothing secret is ever written: log lines name environment variables, never their values, and go to stderr
 * (stdout is the protocol channel).
 * @module web-search-pro/mcp/server
 */
import fs from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createWebHost } from "./host.js";
import { loadBrowser } from "./browser.js";
import { assertOutsideDsh, dshHomes, resolvePaths } from "./paths.js";
import { approvalSetting, browserAskFor, CONFIRM_SCHEMA, createApprover, describeApproval } from "./approval.js";
import { credentialsService, describeKeySources, loadDshCredentials, pluginSecretNames } from "./dsh-credentials.js";
export const SERVER_NAME = 'dsh-web-mcp';
/** Plain configuration from `<home>/config.json`: `{ "search": {...}, "browser": {...} }`. Missing file: defaults. */
export function readConfigFile(file) {
    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
    }
    catch {
        return {};
    }
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error(`${file} must hold a JSON object`);
    const record = parsed;
    const pick = (key) => record[key] && typeof record[key] === 'object' && !Array.isArray(record[key]) ? record[key] : undefined;
    return { ...pick('search') ? { search: pick('search') } : {}, ...pick('browser') ? { browser: pick('browser') } : {} };
}
/** Build the host and an MCP server around it (not connected yet). */
export async function setupServer(options = {}) {
    const env = options.env ?? process.env;
    const log = options.log ?? ((line) => process.stderr.write(line + '\n'));
    const forbidden = dshHomes(env);
    const paths = resolvePaths(env);
    assertOutsideDsh('DSH_WEB_HOME', paths.home, forbidden);
    const fileConfig = readConfigFile(paths.configFile);
    const searchConfig = { ...fileConfig.search };
    for (const key of ['dbPath']) {
        if (typeof searchConfig[key] === 'string') {
            log(`config.search.${key} is ignored: the MCP server keeps its store under ${paths.home}`);
            delete searchConfig[key];
        }
    }
    const browserConfig = { ...fileConfig.browser };
    for (const key of ['snapshotDir', 'downloadDir', 'browserDataDir', 'storageStatePath', 'executablePath']) {
        if (typeof browserConfig[key] === 'string')
            assertOutsideDsh(`config.browser.${key}`, browserConfig[key], forbidden);
    }
    for (const key of ['snapshotDir']) {
        const value = searchConfig.playwright?.[key];
        if (typeof value === 'string')
            assertOutsideDsh(`config.search.playwright.${key}`, value, forbidden);
    }
    const approval = approvalSetting(env);
    let browser;
    let browserReason;
    if (options.noBrowser)
        browserReason = 'not loaded (test)';
    else {
        const load = await loadBrowser({ env, dataDir: paths.browserDir, config: browserConfig, defaultAsk: browserAskFor(approval.mode) });
        if (load.ok) {
            browser = load.browser;
            log(`browser: loaded from ${load.source}`);
        }
        else {
            browserReason = load.reason;
            log(`browser: unavailable (${load.reason})`);
        }
    }
    // Source keys the user stored in dsh, read once into memory (never logged, never put into process.env); the
    // environment wins, DSH_WEB_DSH_CREDENTIALS=off skips it. See dsh-credentials.ts.
    const dshKeys = loadDshCredentials({ env, names: pluginSecretNames(searchConfig) });
    for (const line of describeKeySources(dshKeys))
        log(line);
    const credentials = dshKeys.values.size ? credentialsService(dshKeys.values) : undefined;
    // The server exists before the host so web_admin's approver can reach the client; tools are registered below.
    const server = new Server({ name: SERVER_NAME, version: options.version ?? '0.0.0' }, { capabilities: { tools: {} } });
    const elicitation = () => Boolean(server.getClientCapabilities()?.elicitation?.form);
    const elicitor = {
        supported: elicitation,
        async confirm(message, signal) {
            const result = await server.elicitInput({ mode: 'form', message, requestedSchema: CONFIRM_SCHEMA }, signal ? { signal } : undefined);
            if (result.action === 'accept')
                return result.content?.approve === true ? 'approved' : 'declined';
            return result.action === 'decline' ? 'declined' : 'cancelled';
        },
    };
    log(describeApproval(approval, undefined));
    server.oninitialized = () => { if (approval.mode === 'auto' || approval.mode === 'elicit')
        log(describeApproval(approval, elicitation())); };
    const host = createWebHost({
        dbPath: paths.dbPath, config: searchConfig, ...browser ? { browser } : {}, ...browserReason ? { browserReason } : {}, ...credentials ? { credentials } : {}, log,
        approve: createApprover(approval.mode, elicitor),
        admin: approval.mode !== 'readonly',
        approvalNote: () => describeApproval(approval, server.getClientCapabilities() ? elicitation() : undefined).replace(/^approval: /, 'Approval mode: '),
    });
    if (host.ignoredSecrets.length)
        log(`config: secret literals ignored (set the environment variables instead): ${host.ignoredSecrets.join(', ')}`);
    registerHandlers(server, host.tools);
    return {
        server, host, paths,
        async close() {
            try {
                await server.close();
            }
            catch { /* already closed */ }
            await host.close();
        },
    };
}
export function registerHandlers(server, tools) {
    const byName = new Map(tools.map(tool => [tool.name, tool]));
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: tools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema, annotations: tool.annotations })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
        const tool = byName.get(request.params.name);
        if (!tool)
            return { content: [{ type: 'text', text: `Unknown tool: ${request.params.name}` }], isError: true };
        try {
            const result = await tool.handler((request.params.arguments ?? {}), { signal: extra.signal });
            return { content: [{ type: 'text', text: result.text }], isError: result.isError };
        }
        catch (error) {
            return { content: [{ type: 'text', text: `${tool.name} failed: ${error instanceof Error ? error.message : String(error)}` }], isError: true };
        }
    });
}
/** Run over stdio until the client goes away. */
export async function main(options = {}) {
    const env = { ...(options.env ?? process.env) };
    const paths = resolvePaths(env);
    // Belt and braces: any default path inside the plugins that still reads DSH_HOME lands in our own home. The copy
    // above keeps the inherited DSH_HOME for the guard in setupServer.
    process.env.DSH_HOME = paths.home;
    const setup = await setupServer({ ...options, env });
    const transport = new StdioServerTransport();
    let closing = false;
    const shutdown = async () => {
        if (closing)
            return;
        closing = true;
        await setup.close();
        process.exit(0);
    };
    transport.onclose = () => void shutdown();
    process.stdin.on('end', () => void shutdown());
    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
    await setup.server.connect(transport);
}
//# sourceMappingURL=server.js.map