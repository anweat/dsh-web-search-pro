/**
 * An own platform as a search engine and a registry provider: it is registered next to the built-in and `customPlatforms` platforms, so
 * `search.run platform=<id>` (list or evidence mode) runs through the same router, cache, history and pipeline as every other source.
 * The `url` option carries the entry name (an own platform has no other use for it).
 * @module web-search-pro/own/engine
 */
import type { Engine, EngineDeps } from '../engines.ts';
import type { ProviderAdapter } from '../providers/registry.ts';
import type { OwnPlatform } from './model.ts';
/** Registry id of an own platform; its id is the route alias. */
export declare const ownProviderId: (id: string) => string;
export declare function ownPlatformEngine(id: string, deps: EngineDeps): Engine;
/** The provider an own platform is registered as. */
export declare function ownPlatformAdapter(platform: OwnPlatform): ProviderAdapter;
