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
/** True for an action `web_call` may run. Unknown names are not read-only. */
export declare function isReadOnlyAction(name: string): boolean;
/** Every registered action on the read-only side. */
export declare function readOnlyActions(): string[];
/** Every registered action on the write side (`web_admin`). */
export declare function adminActions(): string[];
