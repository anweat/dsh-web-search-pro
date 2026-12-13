/**
 * The Chrome profile OpenCLI drives. Each Chrome profile with the Browser Bridge extension is one OpenCLI "profile" with its own logins;
 * the root option `--profile <alias|contextId>` (before the subcommand) picks it. Pure and import-free: the settings card (client bundle),
 * the standalone route and the dsh-browser route share it.
 * @module web-search-pro/cli/opencli-profile
 */
/** Why a configured `opencliProfile` cannot be used (undefined = fine or unset). */
export declare function opencliProfileProblem(value: unknown): string | undefined;
/** The configured profile when it is set and valid. */
export declare function opencliProfileOf(value: unknown): string | undefined;
/** The root argv of a command that talks to the browser: `--profile X` when a profile is configured, nothing otherwise. */
export declare function opencliProfileArgs(value: unknown): string[];
export interface OpencliConnectProblem {
    kind: 'profile_required' | 'profile_disconnected';
    /** The profile named by the "is not connected" message. */
    profile?: string;
    message: string;
    hint: string;
}
/**
 * Splits the profile cases off OpenCLI's BROWSER_CONNECT (exit 69) by its message: several profiles are connected and none is chosen, or the
 * chosen one is not connected. Everything else under that code (no extension, daemon down) returns undefined and keeps the generic handling.
 */
export declare function classifyOpencliConnect(message: string | undefined): OpencliConnectProblem | undefined;
