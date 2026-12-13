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

import { useState, type ReactNode } from 'react'
import type { DirectionPointKey, PlatformDetail, PlatformLoginState, PlatformRate, PlatformRow } from '../rpc-types.ts'
import { fill, rowLabels, type Card } from './field-rows.tsx'
import type { PlatformEndpoint, PlatformWrite } from './form.ts'
import { formatTime } from './overlay-ops.ts'
import { styles as css } from './styles.ts'
import { Badge, Btn, Dialog, Fold, Group, Row, SubHead, UnitInput, type Tone } from './ui-kit.tsx'

const POINT_KEYS: readonly DirectionPointKey[] = ['find', 'paths', 'login', 'traffic']
const POINT_LABEL = { find: 'platDirFind', paths: 'platDirPaths', login: 'platDirLogin', traffic: 'platDirTraffic' } as const
const LOGIN_LABEL = { ready: 'platLoginReady', needs_login: 'platLoginNeeds', unverified: 'platLoginUnverified', unbound: 'platLoginUnbound' } as const
const LOGIN_TONE: Record<PlatformLoginState, Tone> = { ready: 'success', needs_login: 'danger', unverified: 'neutral', unbound: 'outline' }
/** A guide section longer than this folds (the text is kept whole in the fold). */
const FOLD_CHARS = 280
const FOLD_LINES = 6

const missingText = (card: Card, row: Pick<PlatformRow, 'missing'>): string => row.missing.map(key => card.t(POINT_LABEL[key])).join(card.t('lang') === 'zh' ? '、' : ', ')

// ── the pieces ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Text that keeps the author's line breaks. */
function Plain({ text }: { text: string }) {
  return <p className="wsp-plain">{text}</p>
}

/** A guide section: short text is shown, a long one sits in a fold whose title says how long it is. */
function Section({ card, title, text }: { card: Card; title: string; text: string }) {
  if (!text) return <div className="wsp-plat-section" data-wsp-section><strong>{title}</strong><span className={css.muted}>{card.t('platSectionEmpty')}</span></div>
  const long = text.length > FOLD_CHARS || text.split('\n').length > FOLD_LINES
  return <div className="wsp-plat-section" data-wsp-section>
    {long
      ? <Fold id={'section-' + title} title={title} hint={text.slice(0, 40).replace(/\s+/g, ' ') + '…'}><Plain text={text} /></Fold>
      : <><strong>{title}</strong><Plain text={text} /></>}
  </div>
}

export function rateParts(card: Card, rate: PlatformRate): string[] {
  return [
    rate.concurrency !== undefined ? fill(card.t('platRateConcurrency'), { n: rate.concurrency }) : '',
    rate.minGapMs !== undefined ? fill(card.t('platRateGap'), { n: rate.minGapMs }) : '',
    rate.perMinute !== undefined ? fill(card.t('platRatePerMinute'), { n: rate.perMinute }) : '',
  ].filter(Boolean)
}

/** Everything a platform holds, opened: read-only except for the three buttons that start an edit. */
export function PlatformBody({ card, detail, busy, onDirection, onRate, onRevert, onRemove }: {
  card: Card; detail: PlatformDetail; busy: boolean
  onDirection: () => void; onRate: () => void; onRevert: (version: number) => void; onRemove: () => void
}) {
  const { t } = card
  const parts = rateParts(card, detail.rate)
  const rules = Object.entries({ [t('platCheckUrl')]: detail.loginRules.checkUrl, [t('platLoggedIn')]: detail.loginRules.loggedInMarker, [t('platLoggedOut')]: detail.loginRules.loggedOutMarker }).filter(([, value]) => value)
  const limit = detail.rateLimit
  return <div className="wsp-plat-body" data-wsp-platform-detail={detail.id}>
    <p className={css.rowHint}>
      {t('platDomains')}: <code>{detail.domains.join(', ')}</code> · {t('platAuth')}: {detail.authProfile ? <code>{detail.authProfile}</code> : t('platAuthNone')}
      {detail.loginUrl ? <> · {t('platLoginPage')}: <code>{detail.loginUrl}</code></> : null}
    </p>

    <SubHead>{t('platDirectionTitle')}</SubHead>
    {detail.awaitingDirection ? <p className="wsp-bad-soft" role="status" data-wsp-awaiting>{t('platDirectionAwaiting')}</p> : null}
    <div className="wsp-plat-points" data-wsp-direction>
      {POINT_KEYS.map(key => <div key={key} data-wsp-point={key}><strong>{t(POINT_LABEL[key])}</strong>{detail.direction[key] ? <Plain text={detail.direction[key]} /> : <span className={css.muted}>{t('platDirNotSet')}</span>}</div>)}
    </div>
    <div className={css.actions}><Btn disabled={busy} onClick={onDirection} data="platform-direction">{t('edit')}</Btn></div>

    <SubHead>{t('platRateTitle')}</SubHead>
    <p className={css.rowHint} data-wsp-rate>{parts.length ? parts.join(' · ') : t('platRateNone')}</p>
    <div className={css.actions}><Btn disabled={busy} onClick={onRate} data="platform-rate">{t('edit')}</Btn></div>

    <SubHead>{t('platGuideTitle')}</SubHead>
    <p className={css.rowHint}>{t('platGuideNote')}</p>
    {detail.sections.map(section => <Section key={section.id} card={card} title={section.title} text={section.text} />)}

    <SubHead>{t('platEntriesTitle')}</SubHead>
    {detail.entries.length === 0 ? <p className={css.rowHint}>{t('platEntriesNone')}</p> : <div className={css.list} data-wsp-entries>
      {detail.entries.map(entry => <div className="wsp-plat-entry" key={entry.name} data-wsp-entry={entry.name}>
        <div><strong><code>{entry.name}</code></strong> <Badge tone="outline">{entry.kind}</Badge></div>
        <div className="wsp-plat-wrap"><code>{entry.url}</code></div>
        <div className={css.muted}><code>{[entry.kind === 'html' ? 'item=' + entry.item : 'items=' + entry.items, 'title=' + entry.title, 'link=' + entry.link, entry.text ? 'text=' + entry.text : ''].filter(Boolean).join(' · ')}</code></div>
      </div>)}
    </div>}

    <SubHead>{t('platLoginRulesTitle')}</SubHead>
    {rules.length === 0 ? <p className={css.rowHint}>{t('platLoginRulesNone')}</p> : <div className="wsp-plat-section wsp-plat-rules" data-wsp-login-rules>{rules.map(([label, value]) => <div key={label}><span className={css.muted}>{label}:</span> <code>{value}</code></div>)}</div>}

    <SubHead>{t('platRateLimitTitle')}</SubHead>
    <p className={css.rowHint} data-wsp-rate-limit>
      {limit ? fill(t('platRateLimitText'), { at: formatTime(limit.at), status: limit.status ? ' HTTP ' + limit.status : '', seconds: Math.round(limit.backoffMs / 1000), until: formatTime(limit.until) }) + (limit.detail ? ' · ' + limit.detail : '') : t('platRateLimitNone')}
    </p>

    <SubHead>{t('platHistoryTitle')}</SubHead>
    <div className={css.list} data-wsp-history>
      {detail.history.map((entry, index) => <div className="wsp-plat-version" key={entry.version} data-wsp-version={entry.version}>
        <div className={css.itemMain}>
          <div className={css.itemTitle}><span className="wsp-order-no">{entry.version}</span><strong>{fill(t('platVersion'), { n: entry.version })}</strong>{index === 0 ? <Badge tone="info">{t('platCurrent')}</Badge> : null}</div>
          <div className={css.itemMeta}>{formatTime(entry.at)} · {entry.note ? <code>{entry.note}</code> : t('platNoNote')}</div>
        </div>
        {index === 0 ? null : <div className={css.itemActions}><Btn disabled={busy} onClick={() => onRevert(entry.version)} data="platform-revert">{t('platRevert')}</Btn></div>}
      </div>)}
    </div>
    <div className={css.actions}><Btn danger disabled={busy} onClick={onRemove} data="platform-remove">{t('platRemove')}</Btn></div>
  </div>
}

// ── the dialogs ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The four direction points as four text boxes; every one is required (the plugin refuses an empty one, the dialog also says so). */
export function DirectionBody({ card, values, disabled, onChange }: { card: Card; values: Record<DirectionPointKey, string>; disabled: boolean; onChange: (key: DirectionPointKey, text: string) => void }) {
  const { t } = card
  return <>
    <p className={css.rowHint}>{t('platDirDialogNote')}</p>
    {POINT_KEYS.map(key => <Row key={key} id={'wsp-direction-' + key} label={t(POINT_LABEL[key])} labels={rowLabels(t)} wide hint={t('platDirRequired')}>
      <textarea id={'wsp-direction-' + key} className={`${css.input} ${css.textarea}`} rows={3} maxLength={2000} spellCheck={false} value={values[key]} disabled={disabled}
        aria-required onChange={event => onChange(key, event.currentTarget.value)} />
    </Row>)}
  </>
}

export type RateText = Record<'concurrency' | 'minGapMs' | 'perMinute', string>
const RATE_FIELDS = [
  { key: 'concurrency', label: 'platRateConcurrencyLabel', hint: 'platRateConcurrencyHint' },
  { key: 'minGapMs', label: 'platRateGapLabel', hint: 'platRateGapHint' },
  { key: 'perMinute', label: 'platRatePerMinuteLabel', hint: 'platRatePerMinuteHint' },
] as const

export const rateTextOf = (rate: PlatformRate): RateText => ({ concurrency: String(rate.concurrency ?? ''), minGapMs: String(rate.minGapMs ?? ''), perMinute: String(rate.perMinute ?? '') })

/** What the dialog sends: an empty box is `null` (not set), a number is a number, anything else goes as typed so the plugin's own check words the refusal. */
export function ratePayload(text: RateText): Record<string, number | string | null> {
  const one = (value: string): number | string | null => { const trimmed = value.trim(); return trimmed === '' ? null : /^-?\d+$/.test(trimmed) ? Number(trimmed) : trimmed }
  return { concurrency: one(text.concurrency), minGapMs: one(text.minGapMs), perMinute: one(text.perMinute) }
}

export function RateBody({ card, values, disabled, onChange }: { card: Card; values: RateText; disabled: boolean; onChange: (key: keyof RateText, text: string) => void }) {
  const { t } = card
  return <>
    <p className={css.rowHint}>{t('platRateDialogNote')}</p>
    {RATE_FIELDS.map(field => <Row key={field.key} id={'wsp-rate-' + field.key} label={t(field.label)} hint={t(field.hint)} labels={rowLabels(t)}>
      {field.key === 'concurrency' || field.key === 'perMinute'
        ? <UnitInput id={'wsp-rate-' + field.key} value={values[field.key]} unit={t('unitCount')} placeholder={t('platUnset')} disabled={disabled} onChange={text => onChange(field.key, text)} />
        : <UnitInput id={'wsp-rate-' + field.key} value={values[field.key]} unit={t('unitMs')} placeholder={t('platUnset')} disabled={disabled} onChange={text => onChange(field.key, text)} />}
    </Row>)}
  </>
}

function Failure({ message, card }: { message: string | undefined; card: Card }) {
  return message ? <p className={`${css.rowHint} wsp-bad`} role="alert" data-wsp-platform-error>{fill(card.t('platWriteFailed'), { why: message })}</p> : null
}

/** A dialog that edits through `platforms.<endpoint>`: it closes on success and shows the plugin's refusal in place otherwise. */
function EditDialog({ card, title, endpoint, payload, valid, onClose, confirm, danger, children }: { card: Card; title: string; endpoint: PlatformEndpoint; payload: Record<string, unknown>; valid: boolean; onClose: () => void; confirm?: string; danger?: boolean; children: ReactNode }) {
  const { t } = card
  const [message, setMessage] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  const save = async (): Promise<void> => {
    setSaving(true); setMessage(undefined)
    const result: PlatformWrite = await card.writePlatform(endpoint, payload)
    setSaving(false)
    if (result.ok) onClose(); else setMessage(result.message)
  }
  return <Dialog open title={title} closeLabel={t('close')} onClose={onClose}
    footer={<>
      <Btn onClick={onClose} data="platform-cancel">{t('platCancel')}</Btn>
      <Btn primary={!danger} danger={danger} disabled={saving || !valid} onClick={() => { void save() }} data="platform-save">{saving ? t('platSaving') : confirm ?? t('platSave')}</Btn>
    </>}>
    {children}
    <Failure card={card} message={message} />
  </Dialog>
}

export function DirectionDialog({ card, detail, onClose }: { card: Card; detail: PlatformDetail; onClose: () => void }) {
  const [values, setValues] = useState<Record<DirectionPointKey, string>>({ ...detail.direction })
  return <EditDialog card={card} title={fill(card.t('platDirDialogTitle'), { id: detail.id })} endpoint="platforms.setDirection" payload={{ id: detail.id, ...values }}
    valid={POINT_KEYS.every(key => values[key].trim() !== '')} onClose={onClose}>
    <DirectionBody card={card} values={values} disabled={false} onChange={(key, text) => setValues(current => ({ ...current, [key]: text }))} />
  </EditDialog>
}

export function RateDialog({ card, detail, onClose }: { card: Card; detail: PlatformDetail; onClose: () => void }) {
  const [values, setValues] = useState<RateText>(rateTextOf(detail.rate))
  return <EditDialog card={card} title={fill(card.t('platRateDialogTitle'), { id: detail.id })} endpoint="platforms.setRate" payload={{ id: detail.id, ...ratePayload(values) }} valid onClose={onClose}>
    <RateBody card={card} values={values} disabled={false} onChange={(key, text) => setValues(current => ({ ...current, [key]: text }))} />
  </EditDialog>
}

/** The question before a revert or a remove: what will happen, and the one button that does it. */
export function ConfirmBody({ text }: { text: string }) {
  return <p className="wsp-plain" data-wsp-confirm>{text}</p>
}

export function ConfirmDialog({ card, title, text, confirm, danger, endpoint, payload, onClose }: { card: Card; title: string; text: string; confirm: string; danger?: boolean; endpoint: PlatformEndpoint; payload: Record<string, unknown>; onClose: () => void }) {
  return <EditDialog card={card} title={title} endpoint={endpoint} payload={payload} valid onClose={onClose} confirm={confirm} danger={danger}>
    <ConfirmBody text={text} />
  </EditDialog>
}

// ── the list ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

type Asking = { kind: 'direction' } | { kind: 'rate' } | { kind: 'revert'; version: number } | { kind: 'remove' }

function PlatformItem({ card, row, detail, busy }: { card: Card; row: PlatformRow; detail: PlatformDetail | undefined; busy: boolean }) {
  const { t } = card
  const [asking, setAsking] = useState<Asking | undefined>()
  const close = (): void => setAsking(undefined)
  return <details className="wsp-plat" data-wsp-platform={row.id} onToggle={event => { if ((event.currentTarget as HTMLDetailsElement).open) card.loadPlatform(row.id) }}>
    <summary className="wsp-plat-head">
      <span className={css.itemMain}>
        <span className={css.itemTitle}><strong>{row.name}</strong><code>{row.id}</code>
          <Badge tone={LOGIN_TONE[row.loginState]}>{t(LOGIN_LABEL[row.loginState])}</Badge>
          <Badge tone={row.rateDecided ? 'success' : 'outline'}>{t(row.rateDecided ? 'platRateDecided' : 'platRateUndecided')}</Badge>
          <Badge tone="neutral">{fill(t('platEntriesCount'), { n: row.entryCount })}</Badge>
          {row.awaitingDirection ? <Badge tone="warning">{fill(t('platAwaiting'), { missing: missingText(card, row) })}</Badge> : null}
        </span>
        <span className={css.itemMeta}>{row.summary}</span>
      </span>
    </summary>
    {detail
      ? <PlatformBody card={card} detail={detail} busy={busy} onDirection={() => setAsking({ kind: 'direction' })} onRate={() => setAsking({ kind: 'rate' })}
        onRevert={version => setAsking({ kind: 'revert', version })} onRemove={() => setAsking({ kind: 'remove' })} />
      : <p className={css.empty}>{t('platLoading')}</p>}
    {detail && asking?.kind === 'direction' ? <DirectionDialog card={card} detail={detail} onClose={close} /> : null}
    {detail && asking?.kind === 'rate' ? <RateDialog card={card} detail={detail} onClose={close} /> : null}
    {asking?.kind === 'revert'
      ? <ConfirmDialog card={card} title={fill(t('platRevertTitle'), { n: asking.version })} text={fill(t('platRevertText'), { id: row.id, n: asking.version })} confirm={t('platRevertConfirm')}
        endpoint="platforms.revert" payload={{ id: row.id, version: asking.version }} onClose={close} /> : null}
    {asking?.kind === 'remove'
      ? <ConfirmDialog card={card} title={fill(t('platRemoveTitle'), { id: row.id })} text={t('platRemoveText')} confirm={t('platRemoveConfirm')} danger
        endpoint="platforms.remove" payload={{ id: row.id }} onClose={close} /> : null}
  </details>
}

export function PlatformsGroup({ card }: { card: Card }) {
  const { t } = card
  const state = card.useWebSearchPro(snapshot => snapshot.server.platforms)
  const list = state.list
  const waiting = (list ?? []).filter(row => row.awaitingDirection).length
  return <Group id="platforms" title={t('groupPlatforms')} summary={t('groupPlatformsSub')}
    badges={list?.length ? <>{waiting ? <Badge tone="warning">{fill(t('platAwaitingCount'), { n: waiting })}</Badge> : null}<Badge tone="info">{fill(t('platCount'), { n: list.length })}</Badge></> : null}>
    <p className={css.rowHint}>{t('platNote')}</p>
    {state.failed && !list ? <p className={css.notice} role="status" data-wsp-platforms-unavailable>{t('platUnavailable')}</p> : null}
    {state.error && !state.failed ? <p className={`${css.rowHint} wsp-bad`} role="alert" data-wsp-platforms-error>{fill(t('platWriteFailed'), { why: state.error })}</p> : null}
    <div className={css.list} data-wsp-platform-list>
      {list === undefined ? <p className={css.empty}>{state.loading ? t('platLoading') : t('platUnavailable')}</p>
        : list.length === 0 ? <p className={css.empty} data-wsp-platforms-empty>{t('platEmpty')}</p>
          : list.map(row => <PlatformItem key={row.id} card={card} row={row} detail={state.details[row.id]} busy={state.busy} />)}
    </div>
    <div className={css.actions}>
      <Btn disabled={state.loading} onClick={card.refreshPlatforms} data="platforms-refresh">{state.loading ? t('platRefreshing') : t('platRefresh')}</Btn>
    </div>
  </Group>
}
