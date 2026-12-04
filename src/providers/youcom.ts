/**
 * You.com web search. Keyless by default: `GET https://api.you.com/v1/agents/search`
 * with `query` and `count` (capped at 50; a higher count is rejected with HTTP 402).
 * When `YDC_API_KEY` is set the call switches to `POST https://ydc-index.io/v1/search`
 * (`X-API-Key`, count capped at 100) for higher limits. Both response shapes are
 * accepted: the keyless envelope nests hits under `results.web[]` (and `results.news[]`);
 * the keyed API may return the same envelope or a flat `results[]`. Entries without a
 * usable http(s) URL are dropped; an empty list is ENGINE_EMPTY.
 * @module web-search-pro/providers/youcom
 */

import type { WebSearchSource } from '@deepseek-ai/dsh-web'
import { EngineError, type Engine, type EngineDeps, type SearchOutcome } from '../engines.ts'
import { parseRetryAfter, recordRequest, requestProvider, safeDetail, statusFailure } from './http.ts'
import type { ProviderAdapter, ProviderDescriptor } from './registry.ts'

export const YOU_ROUTE_ID = 'you'
export const YOUCOM_USAGE_PROVIDER = 'you'
export const YOUCOM_KEY_ENV = 'YDC_API_KEY'
export const YOU_KEYLESS_URL = 'https://api.you.com/v1/agents/search'
export const YOU_KEYED_URL = 'https://ydc-index.io/v1/search'
/** The keyless endpoint rejects `count` above 50 with HTTP 402. */
export const YOU_KEYLESS_MAX_COUNT = 50
/** The keyed Search API accepts 1 to 100. */
export const YOU_KEYED_MAX_COUNT = 100
export const YOU_USER_AGENT = 'dsh-web-search-pro/0.2.4 youdotcom-integration/anweat-dsh-web-search-pro (+https://github.com/anweat/dsh-web-search-pro)'
const SNIPPET_CHARS = 500

export interface YouComHit {
  url?: string | null
  title?: string | null
  description?: string | null
  snippets?: unknown
}

function clampCount(count: number, max: number): number {
  return Math.min(Math.max(Math.floor(count), 1), max)
}

function snippetOf(hit: YouComHit): string {
  const parts = Array.isArray(hit.snippets) ? hit.snippets.filter((s): s is string => typeof s === 'string' && s.trim().length > 0) : []
  const text = (parts.length ? parts.join(' ') : (typeof hit.description === 'string' ? hit.description : '')).replace(/\s+/g, ' ').trim()
  if (!text) return ''
  return text.length > SNIPPET_CHARS ? text.slice(0, SNIPPET_CHARS) + '…' : text
}

export function mapYouCom(hits: readonly YouComHit[], count: number): WebSearchSource[] {
  const sources: WebSearchSource[] = []
  const seen = new Set<string>()
  for (const hit of hits) {
    const url = typeof hit?.url === 'string' ? hit.url.trim() : ''
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue
    seen.add(url)
    const title = typeof hit.title === 'string' ? hit.title.trim() : ''
    const snippet = snippetOf(hit)
    sources.push({ url, ...title ? { title } : {}, ...snippet ? { snippet } : {} })
    if (sources.length >= count) break
  }
  return sources
}

/** Collect hits from either `results.web` / `results.news` or a flat `results[]`. */
export function hitsOf(body: unknown): YouComHit[] {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new EngineError('You.com returned an unprocessable response body', 'ENGINE_ERROR', true)
  const results = (body as { results?: unknown }).results
  if (Array.isArray(results)) return results as YouComHit[]
  if (results !== null && typeof results === 'object' && !Array.isArray(results)) {
    const bag = results as { web?: unknown; news?: unknown }
    const web = Array.isArray(bag.web) ? bag.web : []
    const news = Array.isArray(bag.news) ? bag.news : []
    return [...web, ...news] as YouComHit[]
  }
  throw new EngineError('You.com returned an unprocessable response body', 'ENGINE_ERROR', true)
}

/** Parse a 2xx body: an unusable envelope is ENGINE_ERROR, no usable URLs is ENGINE_EMPTY. */
export function parseYouCom(body: unknown, count: number): WebSearchSource[] {
  const sources = mapYouCom(hitsOf(body), count)
  if (!sources.length) throw new EngineError('You.com returned no results', 'ENGINE_EMPTY', true)
  return sources
}

export function youComFailure(status: number, headers: Headers, body: unknown, keyed: boolean): EngineError {
  if (!keyed && (status === 402 || status === 429)) {
    const hint = ' Set ' + YOUCOM_KEY_ENV + ' for higher limits'
    if (status === 402) {
      return new EngineError('You.com keyless limit reached (HTTP 402).' + hint, 'ENGINE_QUOTA', false)
    }
    const wait = parseRetryAfter(headers.get('retry-after'))
    return new EngineError('You.com keyless limit reached (HTTP 429).' + hint, 'ENGINE_RATE_LIMIT', true, wait)
  }
  const detail = safeDetail(body !== null && typeof body === 'object' ? (body as { message?: unknown; errors?: unknown }).message : undefined)
  return statusFailure('You.com', status, headers, detail)
}

export function youComEngine(deps: EngineDeps): Engine {
  return {
    id: YOU_ROUTE_ID,
    label: 'You.com',
    available: () => true,
    async search(query, count, signal): Promise<SearchOutcome> {
      const key = deps.youcomApiKey?.trim() || undefined
      const n = clampCount(count, key ? YOU_KEYED_MAX_COUNT : YOU_KEYLESS_MAX_COUNT)
      const res = key
        ? await requestProvider('You.com', YOU_KEYED_URL, {
            deps, signal, method: 'POST', redirect: 'error',
            body: JSON.stringify({ query, count: n }),
            headers: { 'content-type': 'application/json', 'X-API-Key': key },
            userAgent: YOU_USER_AGENT,
          })
        : await requestProvider('You.com', YOU_KEYLESS_URL + '?' + new URLSearchParams({ query, count: String(n) }).toString(), {
            deps, signal, userAgent: YOU_USER_AGENT,
          })
      if (!res.ok) throw youComFailure(res.status, res.headers, res.json, !!key)
      recordRequest(deps, YOUCOM_USAGE_PROVIDER)
      if (res.json === undefined) throw new EngineError('You.com returned invalid JSON', 'ENGINE_ERROR', true)
      return { sources: parseYouCom(res.json, n) }
    },
  }
}

export const YOU_DESCRIPTOR: ProviderDescriptor = {
  id: 'builtin:you',
  aliases: [YOU_ROUTE_ID],
  label: 'You.com',
  adapterVersion: '1',
  contractVersion: 1,
  operations: ['search'],
  taskProfiles: ['general', 'news_fact', 'experience', 'compare', 'docs_code'],
  // Language-agnostic on purpose: S1 never promotes it ahead of the default web engines; it is chosen explicitly or recommended.
  languages: ['*'],
  regions: ['global'],
  resultKinds: ['web'],
  requirements: [{ kind: 'key', id: 'youcom-key', env: [YOUCOM_KEY_ENV], optional: true, note: 'optional: the keyless endpoint is rate limited; a key is not required to run' }],
  supportedFilters: [],
  costModel: { kind: 'free', unit: 'request', note: 'keyless endpoint by default, rate limited; set YDC_API_KEY for the keyed Search API and higher limits; requests counted in the usage ledger' },
  costTier: 'anonymous',
  priority: 90,
  verification: { live: true, note: 'live 2026-12-04: 1 keyless request answered 200 (fixture test/fixtures/youcom-search.json)' },
}

export const youComAdapter: ProviderAdapter = {
  descriptor: YOU_DESCRIPTOR,
  probeLocal: ({ deps }) => ({
    available: true,
    installation: 'not_required',
    credential: (deps.youcomApiKey?.length ?? 0) > 0 ? 'configured' : 'not_required',
    ...((deps.youcomApiKey?.length ?? 0) > 0 ? { costTier: 'free-quota' as const } : {}),
  }),
  create: deps => youComEngine(deps),
}
