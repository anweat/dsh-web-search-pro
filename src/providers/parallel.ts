/** Anonymous web search via Parallel's remote MCP server. No host MCP registration or CLI required. */
import type { WebSearchSource } from '@deepseek-ai/dsh-web'
import pkg from '../../package.json' with { type: 'json' }
import { EngineError, type Engine, type EngineDeps } from '../engines.ts'
import { recordRequest, requestProvider, statusFailure } from './http.ts'
import type { ProviderAdapter } from './registry.ts'

const ID = 'parallel-mcp'
const ENDPOINT = 'https://mcp.parallel.ai/mcp'
type Fields = Record<string, unknown>
const object = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value)
function json(text: string): unknown {
  try { return JSON.parse(text) } catch { return undefined }
}

// Streamable HTTP may return JSON or an event stream with notifications before the matching reply.
function rpcResponse(body: unknown, text: string): Fields {
  if (object(body) && body.id === 1) return body
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart())
    if (!data.length) continue
    const frame = json(data.join('\n'))
    if (object(frame) && frame.id === 1) return frame
  }
  throw new EngineError('Parallel returned an invalid MCP response', 'ENGINE_ERROR', true)
}

function parseResults(rpc: Fields, count: number): WebSearchSource[] {
  const result = object(rpc.result) ? rpc.result : {}
  const blocks = Array.isArray(result.content) ? result.content : []
  const text = blocks.find(b => b?.type === 'text' && typeof b.text === 'string')?.text ?? ''
  if (rpc.error || result.isError) {
    const message = object(rpc.error) ? rpc.error.message : text
    if (typeof message === 'string' && /rate[ -]?limit|too many requests|\b429\b/i.test(message)) {
      throw new EngineError('Parallel rate limit', 'ENGINE_RATE_LIMIT', true)
    }
    throw new EngineError('Parallel web_search failed', 'ENGINE_ERROR', true)
  }
  const data = result.structuredContent ?? json(text)
  if (!object(data) || !Array.isArray(data.results)) throw new EngineError('Parallel returned invalid results', 'ENGINE_ERROR', true)
  const sources: WebSearchSource[] = []
  const seen = new Set<string>()
  for (const hit of data.results) {
    if (!object(hit) || typeof hit.url !== 'string') continue
    const url = URL.parse(hit.url)
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || seen.has(url.href)) continue
    seen.add(url.href)
    const title = typeof hit.title === 'string' ? hit.title.trim() : ''
    const snippet = Array.isArray(hit.excerpts) ? hit.excerpts.filter(x => typeof x === 'string').join(' ').trim().slice(0, 500) : ''
    sources.push({ url: hit.url.trim(), ...title ? { title } : {}, ...snippet ? { snippet } : {} })
    if (sources.length >= count) break
  }
  if (!sources.length) throw new EngineError('Parallel returned no results', 'ENGINE_EMPTY', true)
  return sources
}

export function parallelEngine(deps: EngineDeps): Engine {
  return {
    id: ID, label: 'Parallel', available: () => true,
    async search(query, count, signal) {
      const res = await requestProvider('Parallel', ENDPOINT, {
        deps, signal, method: 'POST', redirect: 'error',
        userAgent: `dsh-web-search-pro/${pkg.version}`,
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: { name: 'web_search', arguments: { objective: query, search_queries: [query] } },
        }),
      })
      if (!res.ok) throw statusFailure('Parallel', res.status, res.headers)
      recordRequest(deps, ID)
      return { sources: parseResults(rpcResponse(res.json, res.text), count) }
    },
  }
}

export const parallelAdapter: ProviderAdapter = {
  descriptor: {
    id: 'builtin:parallel-mcp', aliases: [ID], label: 'Parallel',
    adapterVersion: '1', contractVersion: 1, operations: ['search'],
    taskProfiles: ['general', 'news_fact', 'experience', 'compare', 'docs_code'],
    languages: ['*'], regions: ['global'], resultKinds: ['web'], sourceFamily: 'parallel',
    requirements: [], supportedFilters: [],
    costModel: { kind: 'free', unit: 'request', note: 'Anonymous MCP search, rate limited' },
    costTier: 'anonymous', priority: 90,
    verification: { live: true, note: 'live 2026-12-15: keyless web_search via dsh-web-mcp on docs_code task dc-01' },
  },
  probeLocal: () => ({ available: true, installation: 'not_required', credential: 'not_required' }),
  create: parallelEngine,
}
