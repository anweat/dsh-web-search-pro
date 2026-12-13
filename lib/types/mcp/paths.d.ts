/**
 * Where the MCP server keeps its data, and the guard that keeps it out of the dsh home.
 *
 * The MCP server never shares `store.db` with a running dsh (two writers on one SQLite file, two overlays): its home
 * is `DSH_WEB_HOME` (legacy alias `CLAUDE_WEB_HOME`), else `~/.dsh-web/`, else, when only the directory of the first
 * releases exists, `~/.claude-web/` (used in place, never migrated). Every configured path is refused when it lies
 * inside `~/.dsh` (or the `DSH_HOME` the process was started with).
 * @module web-search-pro/mcp/paths
 */
export declare const HOME_ENV = "DSH_WEB_HOME";
export declare const DEFAULT_HOME_DIR = ".dsh-web";
/** The default home of the first releases; still used when it exists and the new one does not. */
export declare const LEGACY_HOME_DIR = ".claude-web";
export interface McpPaths {
    home: string;
    /** SQLite store of the search plugin (its overlay file sits beside it). */
    dbPath: string;
    /** Data directory handed to the standalone dsh-browser. */
    browserDir: string;
    /** Optional plain configuration file (JSON). */
    configFile: string;
}
export declare function resolvePaths(env?: NodeJS.ProcessEnv, homedir?: string, exists?: (dir: string) => boolean): McpPaths;
/** `~/.dsh-web`, unless only the legacy `~/.claude-web` exists. */
export declare function defaultHome(homedir?: string, exists?: (dir: string) => boolean): string;
export declare function expandHome(value: string, homedir?: string): string;
/** The dsh homes this process must not touch: `~/.dsh` and an inherited `DSH_HOME`. */
export declare function dshHomes(env?: NodeJS.ProcessEnv, homedir?: string): string[];
/** True when `target` is one of `roots` or inside one. */
export declare function isInside(target: string, roots: readonly string[]): boolean;
/** Throws when a path the server would use lies in a dsh home. */
export declare function assertOutsideDsh(label: string, target: string, roots: readonly string[]): void;
