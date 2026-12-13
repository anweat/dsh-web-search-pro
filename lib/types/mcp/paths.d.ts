/**
 * Where the MCP server keeps its data, and the guard that keeps it out of the dsh home.
 *
 * The MCP server never shares `store.db` with a running dsh (two writers on one SQLite file, two overlays): its home
 * is `~/.claude-web/` unless `CLAUDE_WEB_HOME` says otherwise, and every configured path is refused when it lies
 * inside `~/.dsh` (or the `DSH_HOME` the process was started with).
 * @module web-search-pro/mcp/paths
 */
export declare const HOME_ENV = "CLAUDE_WEB_HOME";
export interface McpPaths {
    home: string;
    /** SQLite store of the search plugin (its overlay file sits beside it). */
    dbPath: string;
    /** Data directory handed to the standalone dsh-browser. */
    browserDir: string;
    /** Optional plain configuration file (JSON). */
    configFile: string;
}
export declare function resolvePaths(env?: NodeJS.ProcessEnv, homedir?: string): McpPaths;
export declare function expandHome(value: string, homedir?: string): string;
/** The dsh homes this process must not touch: `~/.dsh` and an inherited `DSH_HOME`. */
export declare function dshHomes(env?: NodeJS.ProcessEnv, homedir?: string): string[];
/** True when `target` is one of `roots` or inside one. */
export declare function isInside(target: string, roots: readonly string[]): boolean;
/** Throws when a path the server would use lies in a dsh home. */
export declare function assertOutsideDsh(label: string, target: string, roots: readonly string[]): void;
