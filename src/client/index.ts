import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { Context } from './context-types.ts'
import {
  WebSearchSettingsController,
  type CredentialId,
  type RubricTextKey,
  type SettingField,
  type PlatformEndpoint,
  type PlatformWrite,
  type WebSearchCardState,
} from './form.ts'
import { SettingsCard } from './SettingsCard.tsx'
import { en, zh } from './locales.ts'
import { ensureStyles } from './styles.ts'
import type { TrialRequest } from '../rpc-types.ts'
import { syncedConfigOf } from './synced-config.ts'
import { CREDENTIALS_REMOTE_KEYS } from './credentials-remote.ts'

export const name = 'web-search-pro-client'
// The credentials Remote namespace is `remote:credentials` on cordis 4.3 (DSH 0.4.0 line) and
// `remote.credentials` on cordis 4.0-4.2 (DSH 0.2.x / 0.3.0 lines); it is resolved at runtime instead
// of being named here, so the client activates on every supported line.
export const inject = ['slots', 'locale', 'remote', 'configForms']
export const NS = 'web-search-pro.card'

export type SettingsCardProps = PropsLocale<typeof NS> & {
  view: 'summary' | 'page'
  useWebSearchPro: <R>(selector: (snapshot: WebSearchCardState) => R) => R
  edit: (field: SettingField, text: string) => void
  resetField: (field: SettingField) => void
  editCredential: (id: CredentialId, text: string) => void
  editRubric: (id: string, key: RubricTextKey, text: string) => void
  startRubric: (id: string) => void
  restoreRubric: (id: string) => void
  save: () => void
  discard: () => void
  refreshCredentials: () => void
  refreshStatus: () => void
  /** The agent overlay: read it again, drop entries (keys, or `'all'`), write one into the configuration and drop it. */
  refreshOverlay: () => void
  revokeOverlay: (keys: readonly string[] | 'all') => void
  adoptOverlay: (key: string) => void
  /** The own platforms: read the list again, read one in full, and edit one as the user (see rpc-types.ts `platforms.*`). */
  refreshPlatforms: () => void
  loadPlatform: (id: string) => void
  writePlatform: (endpoint: PlatformEndpoint, payload: Record<string, unknown>) => Promise<PlatformWrite>
  runTrial: (request: TrialRequest) => void
  clearTrial: () => void
}
/**
 * `config`: on DSH 0.3.0+ the running plugin's volatile settings, one live reference per field (synced plugin configuration); on
 * 0.2.x nothing useful. The card works either way: configuration is always read and written through `configForms`, the synced
 * values only tell the card when the running plugin's settings changed so its live readiness is read again.
 */
export function apply(ctx: Context, config?: unknown): void {
  ensureStyles()
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'web-search-pro: settings dictionaries')

  const form = ctx.configForms.get<Record<string, unknown>>('web-search-pro')
  const controller = new WebSearchSettingsController(form, ctx, syncedConfigOf(config))
  ctx.effect(() => () => { controller.dispose() }, 'web-search-pro: settings controller')
  // The Host mounts Remote namespaces asynchronously; re-read the credential states once the running
  // host's credentials namespace arrives (the key cordis 4.2 does not know simply stays pending).
  for (const key of CREDENTIALS_REMOTE_KEYS) {
    ctx.inject([key], () => { void controller.refreshCredentials() })
  }

  // External bundles contribute configuration to their own Plugins detail
  // page, and only while the Host serves this entry's Config schema.
  ctx.effect(() => ctx.configForms.whileServed(['web-search-pro'], () =>
    ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
      name: 'plugins.bundle.config',
      key: 'dsh-web-search-pro',
      locale: NS,
      inject: () => controller.inject(),
    }, SettingsCard))), 'web-search-pro: bundle configuration')
}
