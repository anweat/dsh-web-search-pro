/**
 * An own platform as a search engine and a registry provider: it is registered next to the built-in and `customPlatforms` platforms, so
 * `search.run platform=<id>` (list or evidence mode) runs through the same router, cache, history and pipeline as every other source.
 * The `url` option carries the entry name (an own platform has no other use for it).
 * @module web-search-pro/own/engine
 */

import type { Engine, EngineDeps } from '../engines.ts'
import { browserGap } from '../browser-access.ts'
import { descriptor } from '../providers/descriptor.ts'
import type { ProviderAdapter } from '../providers/registry.ts'
import { searchOwn } from './run.ts'
import type { OwnPlatform } from './model.ts'

/** Registry id of an own platform; its id is the route alias. */
export const ownProviderId = (id: string): string => 'own:' + id

export function ownPlatformEngine(id: string, deps: EngineDeps): Engine {
  const platform = (): OwnPlatform | undefined => deps.own?.platforms.get(id)?.platform
  const need = (): 'searchResults' | 'render' => (Object.values(platform()?.entries ?? {}).every(entry => entry.kind === 'json') && Object.keys(platform()?.entries ?? {}).length ? 'render' : 'searchResults')
  return {
    id: 'own-' + id,
    label: (platform()?.name ?? id) + ' (自有平台)',
    needsBrowser: need(),
    available: () => !!deps.own && !!platform() && !browserGap(deps.browser, need(), ''),
    unavailableReason: () => (!platform() ? 'the platform was removed' : browserGap(deps.browser, need(), 'own platform ' + id)),
    async search(query, count, signal, options) {
      const { rows } = await searchOwn({ runtime: deps.own!, browser: deps.browser }, id, options?.url, query, count, signal)
      return { sources: rows }
    },
  }
}

/** The provider an own platform is registered as. */
export function ownPlatformAdapter(platform: OwnPlatform): ProviderAdapter {
  return {
    descriptor: descriptor({
      id: ownProviderId(platform.id), aliases: [platform.id], label: platform.name + ' (自有平台)', kind: 'platform', taskProfiles: ['experience'], resultKinds: ['forum'],
      domains: platform.domains,
      requirements: [{ kind: 'browser', id: 'dsh-browser', optional: false, note: 'reads the platform through dsh-browser with its login file' }],
      costModel: { kind: 'free', note: 'your own platform; its rate is the one set with platforms.rate' }, costTier: 'free-quota',
      verification: { live: false, note: 'user-owned platform (platforms.*)' },
    }),
    create: (deps) => ownPlatformEngine(platform.id, deps),
    probeLocal(env) {
      const engine = ownPlatformEngine(platform.id, env.deps)
      const gap = engine.available() ? undefined : engine.unavailableReason?.()
      return {
        available: engine.available(),
        installation: !env.deps.browser ? 'missing' : gap ? 'incompatible' : 'detected',
        ...platform.authProfile ? { credential: 'configured' as const } : {},
        ...gap ? { reason: gap, diagnosticCode: 'browser_missing' } : {},
      }
    },
  }
}
