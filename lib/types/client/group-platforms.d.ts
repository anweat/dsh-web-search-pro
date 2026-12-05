/**
 * "Own platforms" (自有平台): the sites the user logs in to that an agent connected (a company system, a self-hosted service, a
 * subscribed database). One row per platform with its login light, whether its rate is decided, its entry count and, while the user's
 * four direction points are not all recorded, which are missing. A row opens to the direction points, the guide sections, the entries,
 * the login rules, the last rate-limit event and the version history. The user edits the direction points and the rate (two dialogs),
 * goes back to an older version, or removes the platform (both after a confirmation); everything else is the agent's and read-only.
 * The card talks to the plugin over the private RPC channel (`platforms.*`, see rpc-types.ts); a write is checked by the plugin like the
 * agent action and stored as a version noted `card: ...`.
 * @module web-search-pro/client/group-platforms
 */
import type { DirectionPointKey, PlatformDetail, PlatformRate } from '../rpc-types.ts';
import { type Card } from './field-rows.tsx';
import type { PlatformEndpoint } from './form.ts';
export declare function rateParts(card: Card, rate: PlatformRate): string[];
/** Everything a platform holds, opened: read-only except for the three buttons that start an edit. */
export declare function PlatformBody({ card, detail, busy, onDirection, onRate, onRevert, onRemove }: {
    card: Card;
    detail: PlatformDetail;
    busy: boolean;
    onDirection: () => void;
    onRate: () => void;
    onRevert: (version: number) => void;
    onRemove: () => void;
}): import("react").JSX.Element;
/** The four direction points as four text boxes; every one is required (the plugin refuses an empty one, the dialog also says so). */
export declare function DirectionBody({ card, values, disabled, onChange }: {
    card: Card;
    values: Record<DirectionPointKey, string>;
    disabled: boolean;
    onChange: (key: DirectionPointKey, text: string) => void;
}): import("react").JSX.Element;
export type RateText = Record<'concurrency' | 'minGapMs' | 'perMinute', string>;
export declare const rateTextOf: (rate: PlatformRate) => RateText;
/** What the dialog sends: an empty box is `null` (not set), a number is a number, anything else goes as typed so the plugin's own check words the refusal. */
export declare function ratePayload(text: RateText): Record<string, number | string | null>;
export declare function RateBody({ card, values, disabled, onChange }: {
    card: Card;
    values: RateText;
    disabled: boolean;
    onChange: (key: keyof RateText, text: string) => void;
}): import("react").JSX.Element;
export declare function DirectionDialog({ card, detail, onClose }: {
    card: Card;
    detail: PlatformDetail;
    onClose: () => void;
}): import("react").JSX.Element;
export declare function RateDialog({ card, detail, onClose }: {
    card: Card;
    detail: PlatformDetail;
    onClose: () => void;
}): import("react").JSX.Element;
/** The question before a revert or a remove: what will happen, and the one button that does it. */
export declare function ConfirmBody({ text }: {
    text: string;
}): import("react").JSX.Element;
export declare function ConfirmDialog({ card, title, text, confirm, danger, endpoint, payload, onClose }: {
    card: Card;
    title: string;
    text: string;
    confirm: string;
    danger?: boolean;
    endpoint: PlatformEndpoint;
    payload: Record<string, unknown>;
    onClose: () => void;
}): import("react").JSX.Element;
export declare function PlatformsGroup({ card }: {
    card: Card;
}): import("react").JSX.Element;
