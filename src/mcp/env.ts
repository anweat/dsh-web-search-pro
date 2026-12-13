/**
 * The MCP server's own environment variables, under client-neutral names.
 *
 * Every setting is `DSH_WEB_<NAME>`. The names the server first shipped with, `CLAUDE_WEB_<NAME>`, stay accepted as
 * aliases so a registration written for them keeps working unchanged; when both are set the `DSH_WEB_` one wins.
 * @module web-search-pro/mcp/env
 */

export const ENV_PREFIX = 'DSH_WEB_'
export const LEGACY_ENV_PREFIX = 'CLAUDE_WEB_'

export interface EnvSetting {
  /** Trimmed value; undefined when neither name is set (or both are blank). */
  value: string | undefined
  /** The variable the value came from, for messages (the neutral name when nothing is set). */
  name: string
}

/** Read `DSH_WEB_<suffix>`, falling back to the legacy `CLAUDE_WEB_<suffix>`. */
export function webEnv(env: NodeJS.ProcessEnv, suffix: string): EnvSetting {
  for (const name of [ENV_PREFIX + suffix, LEGACY_ENV_PREFIX + suffix]) {
    const value = env[name]?.trim()
    if (value) return { value, name }
  }
  return { value: undefined, name: ENV_PREFIX + suffix }
}
