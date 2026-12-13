/**
 * Where the MCP server keeps its data, and the guard that keeps it out of the dsh home.
 *
 * The MCP server never shares `store.db` with a running dsh (two writers on one SQLite file, two overlays): its home
 * is `DSH_WEB_HOME` (legacy alias `CLAUDE_WEB_HOME`), else `~/.dsh-web/`, else, when only the directory of the first
 * releases exists, `~/.claude-web/` (used in place, never migrated). Every configured path is refused when it lies
 * inside `~/.dsh` (or the `DSH_HOME` the process was started with).
 * @module web-search-pro/mcp/paths
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { webEnv } from './env.ts'

export const HOME_ENV = 'DSH_WEB_HOME'
export const DEFAULT_HOME_DIR = '.dsh-web'
/** The default home of the first releases; still used when it exists and the new one does not. */
export const LEGACY_HOME_DIR = '.claude-web'

export interface McpPaths {
  home: string
  /** SQLite store of the search plugin (its overlay file sits beside it). */
  dbPath: string
  /** Data directory handed to the standalone dsh-browser. */
  browserDir: string
  /** Optional plain configuration file (JSON). */
  configFile: string
}

export function resolvePaths(env: NodeJS.ProcessEnv = process.env, homedir: string = os.homedir(), exists: (dir: string) => boolean = fs.existsSync): McpPaths {
  const raw = webEnv(env, 'HOME').value
  const home = path.resolve(raw ? expandHome(raw, homedir) : defaultHome(homedir, exists))
  return {
    home,
    dbPath: path.join(home, 'web', 'store.db'),
    browserDir: path.join(home, 'browser'),
    configFile: path.join(home, 'config.json'),
  }
}

/** `~/.dsh-web`, unless only the legacy `~/.claude-web` exists. */
export function defaultHome(homedir: string = os.homedir(), exists: (dir: string) => boolean = fs.existsSync): string {
  const current = path.join(homedir, DEFAULT_HOME_DIR)
  const legacy = path.join(homedir, LEGACY_HOME_DIR)
  return !exists(current) && exists(legacy) ? legacy : current
}

export function expandHome(value: string, homedir: string = os.homedir()): string {
  return value === '~' ? homedir : value.startsWith('~/') ? path.join(homedir, value.slice(2)) : value
}

/** The dsh homes this process must not touch: `~/.dsh` and an inherited `DSH_HOME`. */
export function dshHomes(env: NodeJS.ProcessEnv = process.env, homedir: string = os.homedir()): string[] {
  const homes = [path.join(homedir, '.dsh')]
  const inherited = env.DSH_HOME?.trim()
  if (inherited) homes.push(path.resolve(expandHome(inherited, homedir)))
  return [...new Set(homes)]
}

/** True when `target` is one of `roots` or inside one. */
export function isInside(target: string, roots: readonly string[]): boolean {
  const resolved = path.resolve(target)
  return roots.some(root => {
    const rel = path.relative(path.resolve(root), resolved)
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
  })
}

/** Throws when a path the server would use lies in a dsh home. */
export function assertOutsideDsh(label: string, target: string, roots: readonly string[]): void {
  if (isInside(target, roots)) throw new Error(`${label} (${target}) is inside the dsh home; the MCP server keeps its own data. Set ${HOME_ENV} elsewhere.`)
}
