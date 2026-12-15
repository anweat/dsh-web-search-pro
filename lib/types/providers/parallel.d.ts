import { type Engine, type EngineDeps } from '../engines.ts';
import type { ProviderAdapter } from './registry.ts';
export declare function parallelEngine(deps: EngineDeps): Engine;
export declare const parallelAdapter: ProviderAdapter;
