/**
 * Loading the standalone dsh-browser into this process.
 *
 * The browser is optional, exactly as in dsh: when it cannot be loaded the search tools still work and the
 * browser-only capabilities (read.snapshot, login platforms, rendering) report themselves unavailable.
 *
 * Where it comes from, first match wins:
 * - `CLAUDE_WEB_BROWSER=off`: not loaded.
 * - `CLAUDE_WEB_BROWSER_MODULE`: a local path to dsh-browser's standalone entry (`src/standalone.ts` of a checkout,
 *   or `lib/standalone.js` of a build) — the way to use the `feat/mcp-server` branch before it is published.
 * - the package export `@anweat/dsh-browser/standalone`, when an installed version has it.
 * @module web-search-pro/mcp/browser
 */
import type { BrowserService } from '../browser-service.ts';
/** What the standalone entry hands back (dsh-browser `src/standalone.ts`); typed structurally, no import. */
export interface LoadedTool {
    name: string;
    description: string;
    inputSchema: {
        type: 'object';
        properties: Record<string, unknown>;
        required?: string[];
    };
    annotations?: Record<string, unknown>;
    handler(args: Record<string, unknown>, extra?: {
        signal?: AbortSignal;
    }): Promise<{
        text: string;
        isError: boolean;
        value?: unknown;
    }>;
}
export interface LoadedBrowser {
    service: BrowserService;
    tools: LoadedTool[];
    close(): Promise<void>;
}
export type BrowserLoad = {
    ok: true;
    browser: LoadedBrowser;
    source: string;
} | {
    ok: false;
    reason: string;
};
export interface BrowserLoadOptions {
    env?: NodeJS.ProcessEnv;
    dataDir: string;
    config?: Record<string, unknown>;
    /** Module importer (tests). */
    importer?: (specifier: string) => Promise<unknown>;
}
export declare function loadBrowser(options: BrowserLoadOptions): Promise<BrowserLoad>;
