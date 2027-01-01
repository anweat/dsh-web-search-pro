import { WebSearchSettingsController, } from "./form.js";
import { SettingsCard } from "./SettingsCard.js";
import { en, zh } from "./locales.js";
import { ensureStyles } from "./styles.js";
import { syncedConfigOf } from "./synced-config.js";
import { CREDENTIALS_REMOTE_KEYS } from "./credentials-remote.js";
export const name = 'web-search-pro-client';
// The credentials Remote namespace is `remote:credentials` on cordis 4.3 (DSH 0.4.0 line) and
// `remote.credentials` on cordis 4.0-4.2 (DSH 0.2.x / 0.3.0 lines); it is resolved at runtime instead
// of being named here, so the client activates on every supported line.
export const inject = ['slots', 'locale', 'remote', 'configForms'];
export const NS = 'web-search-pro.card';
/**
 * `config`: on DSH 0.3.0+ the running plugin's volatile settings, one live reference per field (synced plugin configuration); on
 * 0.2.x nothing useful. The card works either way: configuration is always read and written through `configForms`, the synced
 * values only tell the card when the running plugin's settings changed so its live readiness is read again.
 */
export function apply(ctx, config) {
    ensureStyles();
    ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'web-search-pro: settings dictionaries');
    const form = ctx.configForms.get('web-search-pro');
    const controller = new WebSearchSettingsController(form, ctx, syncedConfigOf(config));
    ctx.effect(() => () => { controller.dispose(); }, 'web-search-pro: settings controller');
    // The Host mounts Remote namespaces asynchronously; re-read the credential states once the running
    // host's credentials namespace arrives (the key cordis 4.2 does not know simply stays pending).
    for (const key of CREDENTIALS_REMOTE_KEYS) {
        ctx.inject([key], () => { void controller.refreshCredentials(); });
    }
    // External bundles contribute configuration to their own Plugins detail
    // page, and only while the Host serves this entry's Config schema.
    ctx.effect(() => ctx.configForms.whileServed(['web-search-pro'], () => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
        name: 'plugins.bundle.config',
        key: 'dsh-web-search-pro',
        locale: NS,
        inject: () => controller.inject(),
    }, SettingsCard))), 'web-search-pro: bundle configuration');
}
//# sourceMappingURL=index.js.map