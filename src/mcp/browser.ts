/**
 * Loading the standalone dsh-browser into this process.
 *
 * The browser is optional, exactly as in dsh: when it cannot be loaded the search tools still work and the
 * browser-only capabilities (read.snapshot, login platforms, rendering) report themselves unavailable.
 *
 * Where it comes from, first match wins:
 * - `CLAUDE_WEB_BROWSER=off`: not loaded.
 * - `CLAUDE_WEB_BROWSER_MODULE`: a local path to dsh-browser's standalone entry (`src/standalone.ts` of a checkout,
 *   or `lib/standalone.js` of a build) — the way to use the `feat/mcp-server` branch before it is published.
 * - the package export `@anweat/dsh-browser/standalone`, when an installed version has it.
 * @module web-search-pro/mcp/browser
 */

import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BrowserService } from '../browser-service.ts'
import { expandHome } from './paths.ts'

/** What the standalone entry hands back (dsh-browser `src/standalone.ts`); typed structurally, no import. */
export interface LoadedTool {
  name: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[] }
  annotations?: Record<string, unknown>
  handler(args: Record<string, unknown>, extra?: { signal?: AbortSignal }): Promise<{ text: string; isError: boolean; value?: unknown }>
}

export interface LoadedBrowser {
  service: BrowserService
  tools: LoadedTool[]
  close(): Promise<void>
}

export type BrowserLoad =
  | { ok: true; browser: LoadedBrowser; source: string }
  | { ok: false; reason: string }

interface StandaloneModule {
  createStandaloneBrowser(options: { dataDir: string; config?: Record<string, unknown>; ask?: 'allow' | 'deny'; policyAsk?: 'allow' | 'deny' }): LoadedBrowser
}

export interface BrowserLoadOptions {
  env?: NodeJS.ProcessEnv
  dataDir: string
  config?: Record<string, unknown>
  /** Module importer (tests). */
  importer?: (specifier: string) => Promise<unknown>
}

export async function loadBrowser(options: BrowserLoadOptions): Promise<BrowserLoad> {
  const env = options.env ?? process.env
  const importer = options.importer ?? (specifier => import(specifier))
  if ((env.CLAUDE_WEB_BROWSER ?? '').trim().toLowerCase() === 'off') return { ok: false, reason: 'disabled by CLAUDE_WEB_BROWSER=off' }
  const local = env.CLAUDE_WEB_BROWSER_MODULE?.trim()
  const specifier = local ? pathToFileURL(path.resolve(expandHome(local))).href : '@anweat/dsh-browser/standalone'
  let mod: Partial<StandaloneModule>
  try {
    mod = await importer(specifier) as Partial<StandaloneModule>
  } catch (error) {
    return { ok: false, reason: `dsh-browser standalone entry not loadable from ${local ? 'CLAUDE_WEB_BROWSER_MODULE' : '@anweat/dsh-browser/standalone'}: ${firstLine(error)}` }
  }
  if (typeof mod.createStandaloneBrowser !== 'function') return { ok: false, reason: 'the loaded dsh-browser has no createStandaloneBrowser (needs the feat/mcp-server branch or later)' }
  try {
    const ask = env.CLAUDE_WEB_BROWSER_ASK === 'deny' ? 'deny' : 'allow'
    const policyAsk = env.CLAUDE_WEB_BROWSER_POLICY_ASK === 'allow' ? 'allow' : 'deny'
    const browser = mod.createStandaloneBrowser({ dataDir: options.dataDir, ...options.config ? { config: options.config } : {}, ask, policyAsk })
    return { ok: true, browser, source: local ? 'CLAUDE_WEB_BROWSER_MODULE' : '@anweat/dsh-browser/standalone' }
  } catch (error) {
    return { ok: false, reason: `dsh-browser failed to start: ${firstLine(error)}` }
  }
}

function firstLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.split('\n')[0]!.slice(0, 300)
}
