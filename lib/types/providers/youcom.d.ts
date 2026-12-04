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
import type { WebSearchSource } from '@deepseek-ai/dsh-web';
import { EngineError, type Engine, type EngineDeps } from '../engines.ts';
import type { ProviderAdapter, ProviderDescriptor } from './registry.ts';
export declare const YOU_ROUTE_ID = "you";
export declare const YOUCOM_USAGE_PROVIDER = "you";
export declare const YOUCOM_KEY_ENV = "YDC_API_KEY";
export declare const YOU_KEYLESS_URL = "https://api.you.com/v1/agents/search";
export declare const YOU_KEYED_URL = "https://ydc-index.io/v1/search";
/** The keyless endpoint rejects `count` above 50 with HTTP 402. */
export declare const YOU_KEYLESS_MAX_COUNT = 50;
/** The keyed Search API accepts 1 to 100. */
export declare const YOU_KEYED_MAX_COUNT = 100;
export declare const YOU_USER_AGENT = "dsh-web-search-pro/0.2.4 youdotcom-integration/anweat-dsh-web-search-pro (+https://github.com/anweat/dsh-web-search-pro)";
export interface YouComHit {
    url?: string | null;
    title?: string | null;
    description?: string | null;
    snippets?: unknown;
}
export declare function mapYouCom(hits: readonly YouComHit[], count: number): WebSearchSource[];
/** Collect hits from either `results.web` / `results.news` or a flat `results[]`. */
export declare function hitsOf(body: unknown): YouComHit[];
/** Parse a 2xx body: an unusable envelope is ENGINE_ERROR, no usable URLs is ENGINE_EMPTY. */
export declare function parseYouCom(body: unknown, count: number): WebSearchSource[];
export declare function youComFailure(status: number, headers: Headers, body: unknown, keyed: boolean): EngineError;
export declare function youComEngine(deps: EngineDeps): Engine;
export declare const YOU_DESCRIPTOR: ProviderDescriptor;
export declare const youComAdapter: ProviderAdapter;
