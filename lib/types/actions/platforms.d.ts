/**
 * `platforms` group: own platforms (自有平台). A site the user can use and that needs a login (a company system, a self-hosted service, a
 * subscribed database). Each one carries what makes it different from a normal logged-in search: the rate that fits its environment, its
 * login rules and its own paths and search entries, written down by the agent as a guide (after asking the user for direction points).
 * Reads are free; every write stores a new version of the platform and asks like `rules.upsert`.
 * @module web-search-pro/actions/platforms
 */
import { type ActionDef } from './types.ts';
export declare const PLATFORMS_ACTIONS: ActionDef[];
