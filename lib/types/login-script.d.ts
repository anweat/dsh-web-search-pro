/**
 * Where the login-state script lives, as a command the user can paste. The script ships in the package's `scripts/` folder,
 * one level above this module both in `src/` and in the built `lib/`, so the absolute path is right in either layout and
 * for someone who installed the npm package (a path relative to the package is not findable from their working directory).
 * @module web-search-pro/login-script
 */
/** Absolute path of `scripts/save-login.mjs`. */
export declare const SAVE_LOGIN_SCRIPT: string;
/** `node "<absolute path>"`: quoted, so it works on Windows and for paths with spaces. */
export declare const SAVE_LOGIN_COMMAND: string;
/**
 * A save-login command dsh-browser composed for an own platform's login file, made runnable from any directory: its leading `node scripts/save-login.mjs`
 * (relative to the plugin package) becomes this package's absolute `SAVE_LOGIN_COMMAND`. Any other text is left alone.
 */
export declare function absoluteSaveLoginCommand(command: string): string;
