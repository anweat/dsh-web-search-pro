/**
 * Which actions are read-only on the MCP surface.
 *
 * Claude Code grants permissions per tool name, so the split is by tool: `web_call` runs only the actions listed here,
 * `web_admin` runs every other action (installs, writes to rules / config / own platforms, deletes, cache.clear). A user can
 * then allow `web_search`, `web_fetch`, `web_index` and `web_call` once and still be asked for every `web_admin` call.
 *
 * The list is explicit (not derived from `approval === 'none'`) so a new action lands on the write side until someone
 * decides otherwise.
 * @module web-search-pro/mcp/access
 */
import { ACTIONS } from "../actions/registry.js";
/** Whole groups whose every action is read-only. */
const READ_ONLY_GROUPS = new Set(['search', 'read']);
/** Read-only actions of the mixed groups. */
const READ_ONLY_NAMES = new Set([
    'history.list', 'history.replay', 'history.expand', 'history.export',
    'sources.status', 'sources.deps',
    'rules.list', 'rules.export',
    'cache.stats',
    'platforms.list', 'platforms.guide', 'platforms.try',
    'config.inspect', 'config.export',
]);
/** True for an action `web_call` may run. Unknown names are not read-only. */
export function isReadOnlyAction(name) {
    if (!ACTIONS.some(action => action.name === name))
        return false;
    if (READ_ONLY_NAMES.has(name))
        return true;
    return READ_ONLY_GROUPS.has(name.split('.')[0] ?? '');
}
/** Every registered action on the read-only side. */
export function readOnlyActions() {
    return ACTIONS.map(action => action.name).filter(isReadOnlyAction);
}
/** Every registered action on the write side (`web_admin`). */
export function adminActions() {
    return ACTIONS.map(action => action.name).filter(name => !isReadOnlyAction(name));
}
//# sourceMappingURL=access.js.map