import type { SnapshotStore } from '@deepseek-ai/dsh-client-store';
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client';
import { type RubricKind } from '../pipeline/rubrics-spec.ts';
import type { Context } from './context-types.ts';
import { BUDGET_SPECS, CREDENTIAL_IDS, FIELD_SPECS, KEYED_SPECS, PATH_SPECS, type CredentialId, type FieldSpec, type SettingField } from './form-specs.ts';
import { type OverlayView, type PlatformDetail, type PlatformRow, type StatusView, type TrialRequest, type TrialResult } from '../rpc-types.ts';
import { type SyncedConfig } from './synced-config.ts';
export { BUDGET_SPECS, CREDENTIAL_IDS, FIELD_SPECS, KEYED_SPECS, PATH_SPECS };
export type { CredentialId, SettingField };
export interface CardFieldState {
    text: string;
    overridden: boolean;
    invalid: boolean;
    /** What is wrong with the value, as the server's own validation words it (shown instead of the hint). */
    message?: string;
    /** Accepted, but unlikely to do what was meant (shown next to the hint). */
    warning?: string;
}
export interface CredentialState {
    text: string;
    configured: boolean;
    writable: boolean;
    loading: boolean;
}
/** What the rubric editor edits of one override entry, as draft text. */
export declare const RUBRIC_TEXT_KEYS: readonly ["version", "instructions", "criteria", "maxStateChars", "maxCandidateChars"];
export type RubricTextKey = typeof RUBRIC_TEXT_KEYS[number];
export interface RubricCardState {
    id: string;
    kind: RubricKind;
    description: string;
    builtin: {
        version: string;
        instructions: string;
        criteria: string[];
        maxStateChars: number;
        maxCandidateChars: number;
    };
    /** Version in effect: the override's when it is valid, else the built-in's. */
    activeVersion: string;
    /** An override entry exists (stored or being drafted). */
    editing: boolean;
    /** The entry's fields as text; `criteria` is one level per line. */
    entry: Record<RubricTextKey, string>;
    /** Whether the entry is stored in the user layer. */
    overridden: boolean;
    invalid: boolean;
    problems: string[];
}
/** What the card knows of the agent overlay (the settings an agent changed with `config.*`), read over the RPC channel. */
export interface OverlayCardState {
    loading: boolean;
    /** The channel answered with an error, or there is none. */
    failed: boolean;
    /** An adopt or revoke is running: the buttons wait. */
    busy: boolean;
    /** The last adopt / revoke that did not go through, as a dictionary key with its `{why}`. */
    error?: {
        key: 'agentAdoptFailed' | 'agentAdoptHalf' | 'agentRevokeFailed';
        why?: string;
    };
    view?: OverlayView;
}
/** What the card knows of the own platforms (自有平台), read and edited over the RPC channel. */
export interface PlatformsCardState {
    loading: boolean;
    /** The channel answered with an error, or there is none. */
    failed: boolean;
    /** A write is running: the buttons wait. */
    busy: boolean;
    /** The last read or write that did not go through, as the plugin worded it. */
    error?: string;
    list?: PlatformRow[];
    /** The platforms the user has opened, by id. */
    details: Record<string, PlatformDetail>;
}
/** The outcome of an own-platform edit from the card. */
export type PlatformWrite = {
    ok: true;
} | {
    ok: false;
    message: string;
};
export type PlatformEndpoint = 'platforms.setDirection' | 'platforms.setRate' | 'platforms.revert' | 'platforms.remove';
/** What the card knows from the running plugin over its private RPC channel (rpc-types.ts); empty where the Host has no transport. */
export interface ServerState {
    /** The Host has the transport: live readiness and "Try it" are possible. */
    available: boolean;
    loading: boolean;
    failed: boolean;
    status?: StatusView;
    /**
     * DSH 0.3.0+: the browser face receives the running plugin's volatile settings (synced Config) and the card reads the readiness
     * again whenever they change, wherever the change came from. False on 0.2.x hosts (the card refreshes after its own save only).
     */
    live: boolean;
    /** The trial run of a custom CLI draft: idle, running, or the last outcome. */
    trial: {
        state: 'idle' | 'running' | 'done' | 'failed';
        id?: string;
        result?: TrialResult;
        error?: string;
        startedAt?: number;
        budgetMs?: number;
    };
    overlay: OverlayCardState;
    platforms: PlatformsCardState;
}
export interface WebSearchCardState {
    available: boolean;
    writable: boolean;
    dirty: boolean;
    /** How many staged edits a save would write: fields whose draft differs from what is stored, plus pending secrets. */
    changes: number;
    invalid: boolean;
    saving: boolean;
    failed: boolean;
    fields: Record<SettingField, CardFieldState>;
    credentials: Record<CredentialId, CredentialState>;
    /** Ids the judge / coverage provider controls offer: the presets plus the valid custom entries of the draft. */
    providerChoices: string[];
    rubrics: RubricCardState[];
    /** Settings read only when the plugin starts (restart.ts) that have an edit waiting to be saved: a save would not take effect until a restart. */
    restartTouched: string[];
    /** Overrides in settings that name no built-in rubric. */
    unknownRubrics: string[];
    server: ServerState;
}
/** Every field spec of the form model, in display order. */
export declare const ALL_SPECS: readonly FieldSpec[];
/** The specs of the dynamic fields among `fields` (the text view prints them next to the fixed ones). */
export declare function dynamicSpecsOf(fields: Readonly<Record<string, unknown>>): FieldSpec[];
/**
 * The longest a trial may take: the probe (`--version` and `--help`, 8 s each, cli/probe.ts) and then the search under the spec's
 * own timeout (15 s when the draft has none). The progress bar is measured against it.
 */
export declare function trialBudgetMs(spec: unknown): number;
export declare class WebSearchSettingsController {
    private readonly scope;
    private readonly ctx;
    private readonly staged;
    private readonly secretDrafts;
    /** The criteria textarea of a rubric as typed: blank lines must survive while the person is still typing. */
    private readonly criteriaRaw;
    private readonly listeners;
    private readonly store;
    private readonly unsubscribe;
    private saving;
    private failed;
    private credentialGeneration;
    private credentialRefSignature;
    private credentialStates;
    private server;
    private trialGeneration;
    /** Stops watching the synced Config (DSH 0.3.0+); a no-op otherwise. */
    private readonly stopSync;
    /** When the synced Config last changed (ms), to tell whether a save was already followed by a push. */
    private lastSync;
    constructor(scope: ConfigForm<Record<string, unknown>>, ctx: Context, synced?: SyncedConfig);
    /** The Host's RPC client, read when it is used (the service may arrive after the card was registered); undefined where there is none. */
    private rpc;
    /** Ask the plugin what is ready now (the same local probes as `sources.status`). Silent when the Host has no transport. */
    refreshStatus(): Promise<void>;
    private pollTimer;
    private disposed;
    private pollStatus;
    private setOverlay;
    /** Read what the agent overlay holds (once when the panel opens, and on the refresh button). Silent where the Host has no transport. */
    refreshOverlay(): Promise<void>;
    /** Drop overlay entries (keys, or `'all'`) as the user. The plugin audits it; the card shows the overlay as it is afterwards. */
    revokeOverlay(keys: readonly string[] | 'all', adopted?: boolean): Promise<boolean>;
    /**
     * "Adopt into configuration": write the overlay item's value into the profile with the Host's atomic `mutate` (the same call the save bar
     * makes, at the leaf the item is about), and only when that landed ask the plugin to drop the entry. A failed write leaves both as they were.
     */
    adoptOverlay(key: string): Promise<boolean>;
    private setPlatforms;
    /** Read the own platforms (once when the panel opens, after every write, and on the refresh button); the ones the user has open are read again too. */
    refreshPlatforms(): Promise<void>;
    /** Read one platform in full (when its row is opened). */
    loadPlatform(id: string): Promise<void>;
    /**
     * An edit of a platform as the user (direction points, rate, revert, remove). The plugin checks it like the agent action and stores a
     * version noted `card: ...`; a refusal comes back as its message, for the dialog to show (the group does not repeat it). The list is read again after.
     */
    writePlatform(endpoint: PlatformEndpoint, payload: Record<string, unknown>): Promise<PlatformWrite>;
    /** Run one search of a custom CLI draft (rpc-types.ts `trial`). The outcome lands in `server.trial`. */
    runTrial(request: TrialRequest): Promise<void>;
    clearTrial(): void;
    inject(): {
        hooks: {
            webSearchPro: SnapshotStore<WebSearchCardState>;
        };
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
        refreshOverlay: () => void;
        revokeOverlay: (keys: readonly string[] | "all") => void;
        adoptOverlay: (key: string) => void;
        refreshPlatforms: () => void;
        loadPlatform: (id: string) => void;
        writePlatform: (endpoint: PlatformEndpoint, payload: Record<string, unknown>) => Promise<PlatformWrite>;
        runTrial: (request: TrialRequest) => void;
        clearTrial: () => void;
    };
    snapshot(): WebSearchCardState;
    edit(field: SettingField, text: string): void;
    resetField(field: SettingField): void;
    editCredential(id: CredentialId, text: string): void;
    /** The entry the editor shows: the staged draft when there is one, else what is stored; undefined = no override. */
    private rubricEntry;
    private stageRubric;
    editRubric(id: string, key: RubricTextKey, text: string): void;
    /** Start an override from the built-in text under the next version label. */
    startRubric(id: string): void;
    /** Restore default: the override entry is removed on save (the built-in applies again). */
    restoreRubric(id: string): void;
    discard(): void;
    save(): Promise<void>;
    refreshCredentials(): Promise<void>;
    dispose(): void;
    private project;
    /** The start-up-only settings (restart.ts) whose staged edit differs from what is stored. */
    private restartTouched;
    /** `playwright` is one JSON field; only its `snapshotDir` is a start-up setting (`enabled` is live). */
    private snapshotDirTouched;
    /** Staged fields that differ from what is stored (a pending reset counts only when something is stored). */
    private changedFields;
    private decorate;
    private projectRubrics;
    /** The state of one control from the staged draft, else from the Host section. */
    private fieldState;
    /**
     * What saving would do: the writes of the top-level fields, and for each root object (`evidence`, `provider`,
     * `keyedSources`) the one write that carries every staged field of it, built on the raw user layer. The effective
     * evidence settings the draft would produce are then checked with the server's own validators.
     */
    private analyze;
    /**
     * The Host ops of a top-level field. A container the schema does not declare volatile as a whole (`playwright`: its keys are)
     * is written key by key; every other field is one `set` or one `unset`.
     */
    private topOps;
    private opsOf;
    private credentialPlan;
    private writeCredential;
    /** The credentials ref / environment variable name each key is read from, from the saved settings (else the default). */
    private credentialRefs;
    /** The `sources.confidence.<id>` fields that hold a value now or in the draft: the card shows these ids with their values. */
    private dynamicFields;
    private spec;
    private resolvedRoot;
    private sectionValue;
    private baseValue;
    private userLayer;
    private storedTop;
    private stored;
    private publish;
}
