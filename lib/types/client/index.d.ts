import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { Context } from './context-types.ts';
import { type CredentialId, type RubricTextKey, type SettingField, type PlatformEndpoint, type PlatformWrite, type WebSearchCardState } from './form.ts';
import type { TrialRequest } from '../rpc-types.ts';
export declare const name = "web-search-pro-client";
export declare const inject: string[];
export declare const NS = "web-search-pro.card";
export type SettingsCardProps = PropsLocale<typeof NS> & {
    view: 'summary' | 'page';
    useWebSearchPro: <R>(selector: (snapshot: WebSearchCardState) => R) => R;
    edit: (field: SettingField, text: string) => void;
    resetField: (field: SettingField) => void;
    editCredential: (id: CredentialId, text: string) => void;
    editRubric: (id: string, key: RubricTextKey, text: string) => void;
    startRubric: (id: string) => void;
    restoreRubric: (id: string) => void;
    save: () => void;
    discard: () => void;
    refreshCredentials: () => void;
    refreshStatus: () => void;
    /** The agent overlay: read it again, drop entries (keys, or `'all'`), write one into the configuration and drop it. */
    refreshOverlay: () => void;
    revokeOverlay: (keys: readonly string[] | 'all') => void;
    adoptOverlay: (key: string) => void;
    /** The own platforms: read the list again, read one in full, and edit one as the user (see rpc-types.ts `platforms.*`). */
    refreshPlatforms: () => void;
    loadPlatform: (id: string) => void;
    writePlatform: (endpoint: PlatformEndpoint, payload: Record<string, unknown>) => Promise<PlatformWrite>;
    runTrial: (request: TrialRequest) => void;
    clearTrial: () => void;
};
export declare function apply(ctx: Context): void;
