import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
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
import { useState } from 'react';
import { fill, rowLabels } from "./field-rows.js";
import { formatTime } from "./overlay-ops.js";
import { styles as css } from "./styles.js";
import { Badge, Btn, Dialog, Fold, Group, Row, SubHead, UnitInput } from "./ui-kit.js";
const POINT_KEYS = ['find', 'paths', 'login', 'traffic'];
const POINT_LABEL = { find: 'platDirFind', paths: 'platDirPaths', login: 'platDirLogin', traffic: 'platDirTraffic' };
const LOGIN_LABEL = { ready: 'platLoginReady', needs_login: 'platLoginNeeds', unverified: 'platLoginUnverified', unbound: 'platLoginUnbound' };
const LOGIN_TONE = { ready: 'success', needs_login: 'danger', unverified: 'neutral', unbound: 'outline' };
/** A guide section longer than this folds (the text is kept whole in the fold). */
const FOLD_CHARS = 280;
const FOLD_LINES = 6;
const missingText = (card, row) => row.missing.map(key => card.t(POINT_LABEL[key])).join(card.t('lang') === 'zh' ? '、' : ', ');
// ── the pieces ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Text that keeps the author's line breaks. */
function Plain({ text }) {
    return _jsx("p", { className: "wsp-plain", children: text });
}
/** A guide section: short text is shown, a long one sits in a fold whose title says how long it is. */
function Section({ card, title, text }) {
    if (!text)
        return _jsxs("div", { className: "wsp-plat-section", "data-wsp-section": true, children: [_jsx("strong", { children: title }), _jsx("span", { className: css.muted, children: card.t('platSectionEmpty') })] });
    const long = text.length > FOLD_CHARS || text.split('\n').length > FOLD_LINES;
    return _jsx("div", { className: "wsp-plat-section", "data-wsp-section": true, children: long
            ? _jsx(Fold, { id: 'section-' + title, title: title, hint: text.slice(0, 40).replace(/\s+/g, ' ') + '…', children: _jsx(Plain, { text: text }) })
            : _jsxs(_Fragment, { children: [_jsx("strong", { children: title }), _jsx(Plain, { text: text })] }) });
}
export function rateParts(card, rate) {
    return [
        rate.concurrency !== undefined ? fill(card.t('platRateConcurrency'), { n: rate.concurrency }) : '',
        rate.minGapMs !== undefined ? fill(card.t('platRateGap'), { n: rate.minGapMs }) : '',
        rate.perMinute !== undefined ? fill(card.t('platRatePerMinute'), { n: rate.perMinute }) : '',
    ].filter(Boolean);
}
/** Everything a platform holds, opened: read-only except for the three buttons that start an edit. */
export function PlatformBody({ card, detail, busy, onDirection, onRate, onRevert, onRemove }) {
    const { t } = card;
    const parts = rateParts(card, detail.rate);
    const rules = Object.entries({ [t('platCheckUrl')]: detail.loginRules.checkUrl, [t('platLoggedIn')]: detail.loginRules.loggedInMarker, [t('platLoggedOut')]: detail.loginRules.loggedOutMarker }).filter(([, value]) => value);
    const limit = detail.rateLimit;
    return _jsxs("div", { className: "wsp-plat-body", "data-wsp-platform-detail": detail.id, children: [_jsxs("p", { className: css.rowHint, children: [t('platDomains'), ": ", _jsx("code", { children: detail.domains.join(', ') }), " \u00B7 ", t('platAuth'), ": ", detail.authProfile ? _jsx("code", { children: detail.authProfile }) : t('platAuthNone'), detail.loginUrl ? _jsxs(_Fragment, { children: [" \u00B7 ", t('platLoginPage'), ": ", _jsx("code", { children: detail.loginUrl })] }) : null] }), _jsx(SubHead, { children: t('platDirectionTitle') }), detail.awaitingDirection ? _jsx("p", { className: "wsp-bad-soft", role: "status", "data-wsp-awaiting": true, children: t('platDirectionAwaiting') }) : null, _jsx("div", { className: "wsp-plat-points", "data-wsp-direction": true, children: POINT_KEYS.map(key => _jsxs("div", { "data-wsp-point": key, children: [_jsx("strong", { children: t(POINT_LABEL[key]) }), detail.direction[key] ? _jsx(Plain, { text: detail.direction[key] }) : _jsx("span", { className: css.muted, children: t('platDirNotSet') })] }, key)) }), _jsx("div", { className: css.actions, children: _jsx(Btn, { disabled: busy, onClick: onDirection, data: "platform-direction", children: t('edit') }) }), _jsx(SubHead, { children: t('platRateTitle') }), _jsx("p", { className: css.rowHint, "data-wsp-rate": true, children: parts.length ? parts.join(' · ') : t('platRateNone') }), _jsx("div", { className: css.actions, children: _jsx(Btn, { disabled: busy, onClick: onRate, data: "platform-rate", children: t('edit') }) }), _jsx(SubHead, { children: t('platGuideTitle') }), _jsx("p", { className: css.rowHint, children: t('platGuideNote') }), detail.sections.map(section => _jsx(Section, { card: card, title: section.title, text: section.text }, section.id)), _jsx(SubHead, { children: t('platEntriesTitle') }), detail.entries.length === 0 ? _jsx("p", { className: css.rowHint, children: t('platEntriesNone') }) : _jsx("div", { className: css.list, "data-wsp-entries": true, children: detail.entries.map(entry => _jsxs("div", { className: "wsp-plat-entry", "data-wsp-entry": entry.name, children: [_jsxs("div", { children: [_jsx("strong", { children: _jsx("code", { children: entry.name }) }), " ", _jsx(Badge, { tone: "outline", children: entry.kind })] }), _jsx("div", { className: "wsp-plat-wrap", children: _jsx("code", { children: entry.url }) }), _jsx("div", { className: css.muted, children: _jsx("code", { children: [entry.kind === 'html' ? 'item=' + entry.item : 'items=' + entry.items, 'title=' + entry.title, 'link=' + entry.link, entry.text ? 'text=' + entry.text : ''].filter(Boolean).join(' · ') }) })] }, entry.name)) }), _jsx(SubHead, { children: t('platLoginRulesTitle') }), rules.length === 0 ? _jsx("p", { className: css.rowHint, children: t('platLoginRulesNone') }) : _jsx("div", { className: "wsp-plat-section wsp-plat-rules", "data-wsp-login-rules": true, children: rules.map(([label, value]) => _jsxs("div", { children: [_jsxs("span", { className: css.muted, children: [label, ":"] }), " ", _jsx("code", { children: value })] }, label)) }), _jsx(SubHead, { children: t('platRateLimitTitle') }), _jsx("p", { className: css.rowHint, "data-wsp-rate-limit": true, children: limit ? fill(t('platRateLimitText'), { at: formatTime(limit.at), status: limit.status ? ' HTTP ' + limit.status : '', seconds: Math.round(limit.backoffMs / 1000), until: formatTime(limit.until) }) + (limit.detail ? ' · ' + limit.detail : '') : t('platRateLimitNone') }), _jsx(SubHead, { children: t('platHistoryTitle') }), _jsx("div", { className: css.list, "data-wsp-history": true, children: detail.history.map((entry, index) => _jsxs("div", { className: "wsp-plat-version", "data-wsp-version": entry.version, children: [_jsxs("div", { className: css.itemMain, children: [_jsxs("div", { className: css.itemTitle, children: [_jsx("span", { className: "wsp-order-no", children: entry.version }), _jsx("strong", { children: fill(t('platVersion'), { n: entry.version }) }), index === 0 ? _jsx(Badge, { tone: "info", children: t('platCurrent') }) : null] }), _jsxs("div", { className: css.itemMeta, children: [formatTime(entry.at), " \u00B7 ", entry.note ? _jsx("code", { children: entry.note }) : t('platNoNote')] })] }), index === 0 ? null : _jsx("div", { className: css.itemActions, children: _jsx(Btn, { disabled: busy, onClick: () => onRevert(entry.version), data: "platform-revert", children: t('platRevert') }) })] }, entry.version)) }), _jsx("div", { className: css.actions, children: _jsx(Btn, { danger: true, disabled: busy, onClick: onRemove, data: "platform-remove", children: t('platRemove') }) })] });
}
// ── the dialogs ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The four direction points as four text boxes; every one is required (the plugin refuses an empty one, the dialog also says so). */
export function DirectionBody({ card, values, disabled, onChange }) {
    const { t } = card;
    return _jsxs(_Fragment, { children: [_jsx("p", { className: css.rowHint, children: t('platDirDialogNote') }), POINT_KEYS.map(key => _jsx(Row, { id: 'wsp-direction-' + key, label: t(POINT_LABEL[key]), labels: rowLabels(t), wide: true, hint: t('platDirRequired'), children: _jsx("textarea", { id: 'wsp-direction-' + key, className: `${css.input} ${css.textarea}`, rows: 3, maxLength: 2000, spellCheck: false, value: values[key], disabled: disabled, "aria-required": true, onChange: event => onChange(key, event.currentTarget.value) }) }, key))] });
}
const RATE_FIELDS = [
    { key: 'concurrency', label: 'platRateConcurrencyLabel', hint: 'platRateConcurrencyHint' },
    { key: 'minGapMs', label: 'platRateGapLabel', hint: 'platRateGapHint' },
    { key: 'perMinute', label: 'platRatePerMinuteLabel', hint: 'platRatePerMinuteHint' },
];
export const rateTextOf = (rate) => ({ concurrency: String(rate.concurrency ?? ''), minGapMs: String(rate.minGapMs ?? ''), perMinute: String(rate.perMinute ?? '') });
/** What the dialog sends: an empty box is `null` (not set), a number is a number, anything else goes as typed so the plugin's own check words the refusal. */
export function ratePayload(text) {
    const one = (value) => { const trimmed = value.trim(); return trimmed === '' ? null : /^-?\d+$/.test(trimmed) ? Number(trimmed) : trimmed; };
    return { concurrency: one(text.concurrency), minGapMs: one(text.minGapMs), perMinute: one(text.perMinute) };
}
export function RateBody({ card, values, disabled, onChange }) {
    const { t } = card;
    return _jsxs(_Fragment, { children: [_jsx("p", { className: css.rowHint, children: t('platRateDialogNote') }), RATE_FIELDS.map(field => _jsx(Row, { id: 'wsp-rate-' + field.key, label: t(field.label), hint: t(field.hint), labels: rowLabels(t), children: field.key === 'concurrency' || field.key === 'perMinute'
                    ? _jsx(UnitInput, { id: 'wsp-rate-' + field.key, value: values[field.key], unit: t('unitCount'), placeholder: t('platUnset'), disabled: disabled, onChange: text => onChange(field.key, text) })
                    : _jsx(UnitInput, { id: 'wsp-rate-' + field.key, value: values[field.key], unit: t('unitMs'), placeholder: t('platUnset'), disabled: disabled, onChange: text => onChange(field.key, text) }) }, field.key))] });
}
function Failure({ message, card }) {
    return message ? _jsx("p", { className: `${css.rowHint} wsp-bad`, role: "alert", "data-wsp-platform-error": true, children: fill(card.t('platWriteFailed'), { why: message }) }) : null;
}
/** A dialog that edits through `platforms.<endpoint>`: it closes on success and shows the plugin's refusal in place otherwise. */
function EditDialog({ card, title, endpoint, payload, valid, onClose, confirm, danger, children }) {
    const { t } = card;
    const [message, setMessage] = useState();
    const [saving, setSaving] = useState(false);
    const save = async () => {
        setSaving(true);
        setMessage(undefined);
        const result = await card.writePlatform(endpoint, payload);
        setSaving(false);
        if (result.ok)
            onClose();
        else
            setMessage(result.message);
    };
    return _jsxs(Dialog, { open: true, title: title, closeLabel: t('close'), onClose: onClose, footer: _jsxs(_Fragment, { children: [_jsx(Btn, { onClick: onClose, data: "platform-cancel", children: t('platCancel') }), _jsx(Btn, { primary: !danger, danger: danger, disabled: saving || !valid, onClick: () => { void save(); }, data: "platform-save", children: saving ? t('platSaving') : confirm ?? t('platSave') })] }), children: [children, _jsx(Failure, { card: card, message: message })] });
}
export function DirectionDialog({ card, detail, onClose }) {
    const [values, setValues] = useState({ ...detail.direction });
    return _jsx(EditDialog, { card: card, title: fill(card.t('platDirDialogTitle'), { id: detail.id }), endpoint: "platforms.setDirection", payload: { id: detail.id, ...values }, valid: POINT_KEYS.every(key => values[key].trim() !== ''), onClose: onClose, children: _jsx(DirectionBody, { card: card, values: values, disabled: false, onChange: (key, text) => setValues(current => ({ ...current, [key]: text })) }) });
}
export function RateDialog({ card, detail, onClose }) {
    const [values, setValues] = useState(rateTextOf(detail.rate));
    return _jsx(EditDialog, { card: card, title: fill(card.t('platRateDialogTitle'), { id: detail.id }), endpoint: "platforms.setRate", payload: { id: detail.id, ...ratePayload(values) }, valid: true, onClose: onClose, children: _jsx(RateBody, { card: card, values: values, disabled: false, onChange: (key, text) => setValues(current => ({ ...current, [key]: text })) }) });
}
/** The question before a revert or a remove: what will happen, and the one button that does it. */
export function ConfirmBody({ text }) {
    return _jsx("p", { className: "wsp-plain", "data-wsp-confirm": true, children: text });
}
export function ConfirmDialog({ card, title, text, confirm, danger, endpoint, payload, onClose }) {
    return _jsx(EditDialog, { card: card, title: title, endpoint: endpoint, payload: payload, valid: true, onClose: onClose, confirm: confirm, danger: danger, children: _jsx(ConfirmBody, { text: text }) });
}
function PlatformItem({ card, row, detail, busy }) {
    const { t } = card;
    const [asking, setAsking] = useState();
    const close = () => setAsking(undefined);
    return _jsxs("details", { className: "wsp-plat", "data-wsp-platform": row.id, onToggle: event => { if (event.currentTarget.open)
            card.loadPlatform(row.id); }, children: [_jsx("summary", { className: "wsp-plat-head", children: _jsxs("span", { className: css.itemMain, children: [_jsxs("span", { className: css.itemTitle, children: [_jsx("strong", { children: row.name }), _jsx("code", { children: row.id }), _jsx(Badge, { tone: LOGIN_TONE[row.loginState], children: t(LOGIN_LABEL[row.loginState]) }), _jsx(Badge, { tone: row.rateDecided ? 'success' : 'outline', children: t(row.rateDecided ? 'platRateDecided' : 'platRateUndecided') }), _jsx(Badge, { tone: "neutral", children: fill(t('platEntriesCount'), { n: row.entryCount }) }), row.awaitingDirection ? _jsx(Badge, { tone: "warning", children: fill(t('platAwaiting'), { missing: missingText(card, row) }) }) : null] }), _jsx("span", { className: css.itemMeta, children: row.summary })] }) }), detail
                ? _jsx(PlatformBody, { card: card, detail: detail, busy: busy, onDirection: () => setAsking({ kind: 'direction' }), onRate: () => setAsking({ kind: 'rate' }), onRevert: version => setAsking({ kind: 'revert', version }), onRemove: () => setAsking({ kind: 'remove' }) })
                : _jsx("p", { className: css.empty, children: t('platLoading') }), detail && asking?.kind === 'direction' ? _jsx(DirectionDialog, { card: card, detail: detail, onClose: close }) : null, detail && asking?.kind === 'rate' ? _jsx(RateDialog, { card: card, detail: detail, onClose: close }) : null, asking?.kind === 'revert'
                ? _jsx(ConfirmDialog, { card: card, title: fill(t('platRevertTitle'), { n: asking.version }), text: fill(t('platRevertText'), { id: row.id, n: asking.version }), confirm: t('platRevertConfirm'), endpoint: "platforms.revert", payload: { id: row.id, version: asking.version }, onClose: close }) : null, asking?.kind === 'remove'
                ? _jsx(ConfirmDialog, { card: card, title: fill(t('platRemoveTitle'), { id: row.id }), text: t('platRemoveText'), confirm: t('platRemoveConfirm'), danger: true, endpoint: "platforms.remove", payload: { id: row.id }, onClose: close }) : null] });
}
export function PlatformsGroup({ card }) {
    const { t } = card;
    const state = card.useWebSearchPro(snapshot => snapshot.server.platforms);
    const list = state.list;
    const waiting = (list ?? []).filter(row => row.awaitingDirection).length;
    return _jsxs(Group, { id: "platforms", title: t('groupPlatforms'), summary: t('groupPlatformsSub'), badges: list?.length ? _jsxs(_Fragment, { children: [waiting ? _jsx(Badge, { tone: "warning", children: fill(t('platAwaitingCount'), { n: waiting }) }) : null, _jsx(Badge, { tone: "info", children: fill(t('platCount'), { n: list.length }) })] }) : null, children: [_jsx("p", { className: css.rowHint, children: t('platNote') }), state.failed && !list ? _jsx("p", { className: css.notice, role: "status", "data-wsp-platforms-unavailable": true, children: t('platUnavailable') }) : null, state.error && !state.failed ? _jsx("p", { className: `${css.rowHint} wsp-bad`, role: "alert", "data-wsp-platforms-error": true, children: fill(t('platWriteFailed'), { why: state.error }) }) : null, _jsx("div", { className: css.list, "data-wsp-platform-list": true, children: list === undefined ? _jsx("p", { className: css.empty, children: state.loading ? t('platLoading') : t('platUnavailable') })
                    : list.length === 0 ? _jsx("p", { className: css.empty, "data-wsp-platforms-empty": true, children: t('platEmpty') })
                        : list.map(row => _jsx(PlatformItem, { card: card, row: row, detail: state.details[row.id], busy: state.busy }, row.id)) }), _jsx("div", { className: css.actions, children: _jsx(Btn, { disabled: state.loading, onClick: card.refreshPlatforms, data: "platforms-refresh", children: state.loading ? t('platRefreshing') : t('platRefresh') }) })] });
}
//# sourceMappingURL=group-platforms.js.map