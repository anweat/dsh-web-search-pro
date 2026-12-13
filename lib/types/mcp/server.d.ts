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
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { type McpTool, type WebHost } from './host.ts';
import { type McpPaths } from './paths.ts';
export declare const SERVER_NAME = "dsh-web-mcp";
export interface ServerSetup {
    server: Server;
    host: WebHost;
    paths: McpPaths;
    close(): Promise<void>;
}
export interface SetupOptions {
    env?: NodeJS.ProcessEnv;
    log?: (line: string) => void;
    /** Skip loading the browser (tests). */
    noBrowser?: boolean;
    version?: string;
}
/** Plain configuration from `<home>/config.json`: `{ "search": {...}, "browser": {...} }`. Missing file: defaults. */
export declare function readConfigFile(file: string): {
    search?: Record<string, unknown>;
    browser?: Record<string, unknown>;
};
/** Build the host and an MCP server around it (not connected yet). */
export declare function setupServer(options?: SetupOptions): Promise<ServerSetup>;
export declare function registerHandlers(server: Server, tools: readonly McpTool[]): void;
/** Run over stdio until the client goes away. */
export declare function main(options?: SetupOptions): Promise<void>;
