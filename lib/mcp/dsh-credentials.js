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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { load as yamlLoad } from 'js-yaml';
import { KEYED_SOURCE_ENVS } from "../providers/keyed-meta.js";
import { expandHome } from "./paths.js";
import { webEnv } from "./env.js";
export const DSH_CREDENTIALS_SWITCH = 'DSH_WEB_DSH_CREDENTIALS';
export const DEEPSEEK_KEY_NAME = 'DEEPSEEK_API_KEY';
const CREDENTIALS_FILE = '.credentials.yaml';
const ENV_FILE = '.env';
const DOCUMENT_VERSION = 1;
/** Names the plugin resolves besides the keyed sources (router.ts deps / cliEnv defaults). */
const PLUGIN_SECRET_NAMES = [
    'EXA_API_KEY', 'JINA_API_KEY', 'BOCHA_SEARCH_API_KEY', 'BOCHA_JEV_API_KEY', 'GITHUB_TOKEN', 'GH_TOKEN',
    'OPENALEX_API_KEY', 'SEMANTIC_SCHOLAR_API_KEY', 'ANYSEARCH_API_KEY', 'YDC_API_KEY', 'TWITTER_AUTH_TOKEN', 'TWITTER_CT0',
];
/** Config keys that rename a secret variable (config.ts `*Env`), plus `keyedSources.<id>.apiKeyEnv`. */
const RENAME_KEYS = ['exaApiKeyEnv', 'jinaApiKeyEnv', 'bochaApiKeyEnv', 'githubTokenEnv', 'twitterAuthTokenEnv', 'twitterCt0Env'];
const POSIX_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** The variable names this server may take from dsh: the plugin's mapping plus renames in its own config. */
export function pluginSecretNames(config = {}) {
    const names = new Set([...Object.values(KEYED_SOURCE_ENVS).flat(), ...PLUGIN_SECRET_NAMES]);
    for (const key of RENAME_KEYS)
        if (typeof config[key] === 'string')
            names.add(config[key]);
    const keyed = config.keyedSources;
    if (keyed && typeof keyed === 'object' && !Array.isArray(keyed)) {
        for (const spec of Object.values(keyed)) {
            const env = spec && typeof spec === 'object' ? spec.apiKeyEnv : undefined;
            if (typeof env === 'string')
                names.add(env);
        }
    }
    return [...names].filter(name => POSIX_NAME.test(name)).sort();
}
/** The dsh home the credentials live in: an inherited `DSH_HOME`, else `~/.dsh`. */
export function dshCredentialsHome(env = process.env, homedir = os.homedir()) {
    const inherited = env.DSH_HOME?.trim();
    return path.resolve(inherited ? expandHome(inherited, homedir) : path.join(homedir, '.dsh'));
}
/** `refs` of a dsh credentials document; throws with a value-free message on anything unexpected. */
export function parseDshCredentialsRefs(text) {
    let root;
    try {
        root = yamlLoad(text);
    }
    catch (error) {
        // js-yaml's message quotes the offending line, which here is a secret: report the error's name only.
        throw new Error(`not valid YAML (${error instanceof Error ? error.name : 'parse error'})`);
    }
    const out = new Map();
    if (root === undefined || root === null)
        return out;
    if (typeof root !== 'object' || Array.isArray(root))
        throw new Error('not a mapping');
    const fields = root;
    if (Object.keys(fields).length === 0)
        return out;
    if (fields.version !== DOCUMENT_VERSION)
        throw new Error(`unsupported layout (version ${JSON.stringify(fields.version ?? null)}, expected ${DOCUMENT_VERSION})`);
    const refs = fields.refs;
    if (refs === undefined || refs === null)
        return out;
    if (typeof refs !== 'object' || Array.isArray(refs))
        throw new Error('refs is not a mapping');
    for (const [name, value] of Object.entries(refs)) {
        // An empty stored value is absent (dsh's own rule); a non-string is skipped without quoting it.
        if (POSIX_NAME.test(name) && typeof value === 'string' && value.length > 0)
            out.set(name, value);
    }
    return out;
}
/** `NAME=value` lines of a dotenv file (export prefix, quotes and comments handled; no interpolation). */
export function parseDotenv(text) {
    const out = new Map();
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#'))
            continue;
        const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
        if (!match)
            continue;
        let value = match[2];
        const quote = value[0];
        if ((quote === '"' || quote === "'") && value.lastIndexOf(quote) > 0)
            value = value.slice(1, value.lastIndexOf(quote));
        else
            value = value.replace(/\s+#.*$/, '').trim();
        if (value.length > 0)
            out.set(match[1], value);
    }
    return out;
}
/**
 * Load the wanted names from the dsh credential store and `.env`, skipping names the environment sets.
 * Never throws: a missing or unreadable store means "no keys from dsh".
 */
export function loadDshCredentials(options = {}) {
    const env = options.env ?? process.env;
    const names = options.names ?? pluginSecretNames();
    const values = new Map();
    const sources = {};
    const notes = [];
    for (const name of names)
        sources[name] = env[name] ? 'env' : 'none';
    const wanted = names.filter(name => !env[name]);
    const off = webEnv(env, 'DSH_CREDENTIALS');
    if ((off.value ?? '').toLowerCase() === 'off') {
        notes.push(`dsh credentials: not read (${off.name}=off)`);
        return { values, sources, notes };
    }
    if (wanted.length === 0)
        return { values, sources, notes };
    const home = dshCredentialsHome(env, options.homedir);
    const layers = [
        [path.join(home, CREDENTIALS_FILE), parseDshCredentialsRefs],
        [path.join(home, ENV_FILE), parseDotenv],
    ];
    for (const [file, parse] of layers) {
        let text;
        try {
            text = fs.readFileSync(file, 'utf8');
        }
        catch (error) {
            const code = error.code;
            if (code !== 'ENOENT')
                notes.push(`dsh credentials: cannot read ${file} (${code ?? 'error'})`);
            continue;
        }
        let refs;
        try {
            refs = parse(text);
        }
        catch (error) {
            notes.push(`dsh credentials: ${file} ignored: ${error instanceof Error ? error.message : 'unreadable'}`);
            continue;
        }
        for (const name of wanted) {
            if (values.has(name))
                continue;
            const value = refs.get(name);
            if (value) {
                values.set(name, value);
                sources[name] = 'dsh';
            }
        }
    }
    return { values, sources, notes };
}
/** The one startup line about the DeepSeek key, plus the other names taken from dsh. Never values. */
export function describeKeySources(credentials) {
    const label = { env: 'environment', dsh: 'dsh credentials', none: 'none' };
    const deepseek = credentials.sources[DEEPSEEK_KEY_NAME] ?? 'none';
    const fromDsh = Object.entries(credentials.sources).filter(([name, source]) => source === 'dsh' && name !== DEEPSEEK_KEY_NAME).map(([name]) => name);
    return [
        ...credentials.notes,
        `DeepSeek key: ${label[deepseek]}`,
        ...fromDsh.length ? [`other source keys from dsh credentials: ${fromDsh.join(', ')}`] : [],
    ];
}
export function credentialsService(values) {
    return {
        async resolve(ref) {
            const value = values.get(String(ref));
            return value ? { value, source: 'dsh' } : undefined;
        },
        peekSync(name) {
            return values.get(name);
        },
    };
}
//# sourceMappingURL=dsh-credentials.js.map