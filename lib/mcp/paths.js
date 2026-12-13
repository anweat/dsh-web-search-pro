/**
 * Where the MCP server keeps its data, and the guard that keeps it out of the dsh home.
 *
 * The MCP server never shares `store.db` with a running dsh (two writers on one SQLite file, two overlays): its home
 * is `~/.claude-web/` unless `CLAUDE_WEB_HOME` says otherwise, and every configured path is refused when it lies
 * inside `~/.dsh` (or the `DSH_HOME` the process was started with).
 * @module web-search-pro/mcp/paths
 */
import os from 'node:os';
import path from 'node:path';
export const HOME_ENV = 'CLAUDE_WEB_HOME';
export function resolvePaths(env = process.env, homedir = os.homedir()) {
    const raw = env[HOME_ENV]?.trim();
    const home = path.resolve(raw ? expandHome(raw, homedir) : path.join(homedir, '.claude-web'));
    return {
        home,
        dbPath: path.join(home, 'web', 'store.db'),
        browserDir: path.join(home, 'browser'),
        configFile: path.join(home, 'config.json'),
    };
}
export function expandHome(value, homedir = os.homedir()) {
    return value === '~' ? homedir : value.startsWith('~/') ? path.join(homedir, value.slice(2)) : value;
}
/** The dsh homes this process must not touch: `~/.dsh` and an inherited `DSH_HOME`. */
export function dshHomes(env = process.env, homedir = os.homedir()) {
    const homes = [path.join(homedir, '.dsh')];
    const inherited = env.DSH_HOME?.trim();
    if (inherited)
        homes.push(path.resolve(expandHome(inherited, homedir)));
    return [...new Set(homes)];
}
/** True when `target` is one of `roots` or inside one. */
export function isInside(target, roots) {
    const resolved = path.resolve(target);
    return roots.some(root => {
        const rel = path.relative(path.resolve(root), resolved);
        return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    });
}
/** Throws when a path the server would use lies in a dsh home. */
export function assertOutsideDsh(label, target, roots) {
    if (isInside(target, roots))
        throw new Error(`${label} (${target}) is inside the dsh home; the MCP server keeps its own data. Set ${HOME_ENV} elsewhere.`);
}
//# sourceMappingURL=paths.js.map