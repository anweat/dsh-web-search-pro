/**
 * The login profiles of dsh-browser as `sources.status` shows them: the output schema, a copy of the browser's view reduced to the
 * documented fields, and the text lines that group the login platforms by Chrome profile.
 * @module web-search-pro/actions/login-profiles
 */
import type { BrowserService, LoginProfilesView } from '../browser-service.ts';
import type { ProviderReport } from '../router.ts';
import type { OutputNode } from './types.ts';
/** `profiles` of `sources.status`: the browser's own login profiles (present only when the browser has the method). */
export declare const LOGIN_PROFILES_SCHEMA: OutputNode;
/** `loginStrategy` of `sources.status`: how the browser spreads each login platform over its profiles, and the scope the user set. */
export declare const LOGIN_STRATEGY_SCHEMA: OutputNode;
export interface LoginStrategyView {
    scope?: {
        source: string;
        profiles: string[];
    };
    platforms: {
        platform: string;
        mode: string;
        order: string[];
        warm: boolean;
    }[];
}
/** The browser's plan for each platform (in parallel, each with the plan's own short budget); undefined when the browser has no plans. */
export declare function readLoginStrategy(browser: BrowserService | undefined, platforms: Iterable<string>): Promise<LoginStrategyView | undefined>;
/** The browser's view reduced to the declared fields (the strict output schema must never fail on a field the browser adds). */
export declare function cleanLoginProfiles(view: LoginProfilesView): LoginProfilesView;
/** Platforms that appear in a profile. */
export declare function profilePlatforms(view: LoginProfilesView | undefined): Set<string>;
/** One line per profile: where it is, whether it is connected, and the state of each of its platforms. */
export declare function profileLine(profile: LoginProfilesView['profiles'][number], strategy?: LoginStrategyView): string;
/** The platform providers that need a login (their chain has a backend that runs in the user's own browser session). */
export declare function loginPlatformRoutes(providers: readonly ProviderReport[] | undefined): ProviderReport[];
/** The profile lines and the line for the login platforms no profile lists. */
export declare function profileSummaryLines(view: LoginProfilesView, providers: readonly ProviderReport[] | undefined, strategy?: LoginStrategyView): string[];
