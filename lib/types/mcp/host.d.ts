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
import { type ResolvedConfig } from '../config.ts';
import type { ShimCredentials } from './dsh-credentials.ts';
import { type JsonSchemaObject } from './schema.ts';
import type { LoadedBrowser } from './browser.ts';
import type { Approver } from './approval.ts';
/** The source that only exists inside dsh (the Host's own DeepSeek search). */
export declare const SEAM_SOURCE = "seam";
/** Config keys that hold a secret literal: ignored here, keys come from the environment only. */
export declare const SECRET_LITERAL_KEYS: readonly ["exaApiKey", "jinaApiKey", "bochaApiKey", "githubToken", "twitterAuthToken", "twitterCt0"];
export interface ToolAnnotations {
    title?: string;
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
}
export interface ToolResult {
    text: string;
    isError: boolean;
    value?: unknown;
}
export interface McpTool {
    name: string;
    description: string;
    inputSchema: JsonSchemaObject;
    annotations: ToolAnnotations;
    /** `read` tools never change stored state; `write` tools may. */
    side: 'read' | 'write';
    handler(args: Record<string, unknown>, extra?: {
        signal?: AbortSignal;
    }): Promise<ToolResult>;
}
export interface WebHostOptions {
    dbPath: string;
    /** Plain search configuration (the dsh `web-search-pro` entry keys). Secret literals are dropped. */
    config?: Record<string, unknown>;
    /** The in-process browser, when one was loaded. */
    browser?: LoadedBrowser;
    /** Why the browser is not there (shown by web_index and sources.status-like messages). */
    browserReason?: string;
    /** Read-only view of source keys loaded from the dsh credential store (dsh-credentials.ts). */
    credentials?: ShimCredentials;
    /** Checked before every web_admin action. Without one, web_admin runs (tests and embedders that gate elsewhere). */
    approve?: Approver;
    /** Offer web_admin at all (false in the read-only approval mode). Default true. */
    admin?: boolean;
    /** One line on how writes are approved, for web_index. */
    approvalNote?: () => string;
    log?: (line: string) => void;
}
export interface WebHost {
    tools: McpTool[];
    config: () => ResolvedConfig;
    /** Names of secret literal keys found in the config and ignored (names only, never values). */
    ignoredSecrets: string[];
    close(): Promise<void>;
}
/** Drop secret literals from a plain configuration (top-level keys and `keyedSources.*.apiKey`). Returns the names dropped. */
export declare function stripSecretLiterals(config: Record<string, unknown>): {
    config: Record<string, unknown>;
    dropped: string[];
};
/** The configuration with `seam` disabled, whatever the file or the agent overlay say. */
export declare function withoutSeam(config: ResolvedConfig): ResolvedConfig;
export declare function createWebHost(options: WebHostOptions): WebHost;
