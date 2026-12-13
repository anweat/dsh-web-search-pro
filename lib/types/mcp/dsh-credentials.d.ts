/**
 * Read-only access to the source keys the user already stored in dsh, for the MCP server.
 *
 * dsh keeps secrets in `$DSH_HOME/.credentials.yaml` (dsh-credentials-local: `version: 1`, `refs: { <ENV_NAME>: <value> }`,
 * plus `records:` this module ignores), with `$DSH_HOME/.env` as a read-only fallback below it. Inside dsh the search
 * plugin resolves its keys through that store (credentials ref, then process environment); outside dsh this module plays
 * the store's part, under three rules:
 *
 * - **Only the plugin's own names.** It reads exactly the variable names the plugin resolves (the keyed sources'
 *   `KEYED_SOURCE_ENVS`, the Exa / Jina / Bocha / GitHub / OpenAlex / Semantic Scholar / AnySearch / X names and any
 *   `*ApiKeyEnv` override in the MCP config). Every other entry of the file (LLM provider keys, OAuth records) is
 *   never kept.
 * - **The process environment wins.** A name already set in the environment is not read from dsh, matching dsh's own
 *   precedence (inherited environment > managed store > `.env`).
 * - **Memory only, never printed.** Values stay in a Map inside this process: never written to a file, never put into
 *   `process.env` (so child processes such as the browser do not inherit them), never logged. Diagnostics name
 *   variables and sources only; a YAML parse error is reported by its name, because the parser quotes source lines.
 *
 * `DSH_WEB_DSH_CREDENTIALS=off` (legacy alias `CLAUDE_WEB_DSH_CREDENTIALS`) turns the reading off. This is the one exception to "the MCP server does not touch
 * the dsh home": it opens these two files read-only and nothing else there; the data directory guard (paths.ts) stays.
 * @module web-search-pro/mcp/dsh-credentials
 */
export declare const DSH_CREDENTIALS_SWITCH = "DSH_WEB_DSH_CREDENTIALS";
export declare const DEEPSEEK_KEY_NAME = "DEEPSEEK_API_KEY";
/** The variable names this server may take from dsh: the plugin's mapping plus renames in its own config. */
export declare function pluginSecretNames(config?: Record<string, unknown>): string[];
export type KeySource = 'env' | 'dsh' | 'none';
export interface DshCredentials {
    /** name -> value, only for names taken from dsh (never for names the environment already sets). */
    values: ReadonlyMap<string, string>;
    /** Where each wanted name comes from. No values. */
    sources: Readonly<Record<string, KeySource>>;
    /** Log lines (names and sources only). */
    notes: string[];
}
export interface LoadOptions {
    env?: NodeJS.ProcessEnv;
    homedir?: string;
    /** Names to take (default: {@link pluginSecretNames} of an empty config). */
    names?: readonly string[];
}
/** The dsh home the credentials live in: an inherited `DSH_HOME`, else `~/.dsh`. */
export declare function dshCredentialsHome(env?: NodeJS.ProcessEnv, homedir?: string): string;
/** `refs` of a dsh credentials document; throws with a value-free message on anything unexpected. */
export declare function parseDshCredentialsRefs(text: string): Map<string, string>;
/** `NAME=value` lines of a dotenv file (export prefix, quotes and comments handled; no interpolation). */
export declare function parseDotenv(text: string): Map<string, string>;
/**
 * Load the wanted names from the dsh credential store and `.env`, skipping names the environment sets.
 * Never throws: a missing or unreadable store means "no keys from dsh".
 */
export declare function loadDshCredentials(options?: LoadOptions): DshCredentials;
/** The one startup line about the DeepSeek key, plus the other names taken from dsh. Never values. */
export declare function describeKeySources(credentials: DshCredentials): string[];
/**
 * The `credentials` service the router asks the context for: `resolve(ref)` like dsh-credentials (async), and a
 * synchronous `peekSync(name)` for the router's sync availability checks. Both answer only names loaded from dsh.
 */
export interface ShimCredentials {
    resolve(ref: string): Promise<{
        value: string;
        source: string;
    } | undefined>;
    peekSync(name: string): string | undefined;
}
export declare function credentialsService(values: ReadonlyMap<string, string>): ShimCredentials;
