/**
 * The evidence pipeline (dev-plan §4.3): S1 plan -> S2 recall -> S3/S4 merge,
 * fuse, gate -> S5 read and split -> S6 score -> S7 select -> S8 coverage ->
 * EvidencePack. One round, plus (S8) at most one follow-up round for critical
 * gaps while the round, query and time budgets allow.
 *
 * Every side effect is injected (`PipelineDeps`), so the same stages run
 * against live engines and fetchers (service.ts), against test doubles, and
 * offline over frozen snapshots (bench/src/eval-pack.ts calls
 * `runEvidenceStages` directly with the snapshot's candidates and pages).
 *
 * Cancellation: the caller's signal aborts everything and is rethrown. The
 * run's own deadline is different: when it passes, in-flight work is cut, the
 * stages that need no network still run on what exists, and the pack comes
 * back with `partial: true`.
 * @module web-search-pro/pipeline/run
 */

import crypto from 'node:crypto'
import type { SourcePolicy } from '../config-enums.ts'
import type { LoginSuggestion } from '../engine-error.ts'
import { mergeSuggestions, suggestionsOfError } from '../login-profile.ts'
import { mergeCandidates, provenanceOf, type ProviderOutput, type ProviderSource } from './candidates.ts'
import { guaranteeSeats } from './confidence.ts'
import { adaptivePreRankLimit, splitBlocks, preRankBlocks, type SplitOptions } from './blocks.ts'
import { compileQuery, gapQueryText, type CompiledQuery } from './compile.ts'
import { fuseCandidates, type FusionOptions } from './fusion.ts'
import { applyFloor, DEFAULT_MIN_KEEP, gateCandidates } from './gate.ts'
import { PROFILE_PROVIDERS, planSources, type ProviderStatus, type SourcePlan } from './plan.ts'
import { routeIdOf, type ProviderDescriptor } from '../providers/registry.ts'
import { capDiscussionGrades, RuleScorer, type ScoreJob, type ScoreOutcome, type ScoreUsage, type Scorer } from './score.ts'
import { applyVerdicts, evidenceView, MAX_COVERAGE_QUESTIONS, verdictsOf, type CoverageStage, type CoverageVerdict, type JudgedCoverage } from './coverage.ts'
import type { CoverageItem } from './judges/coverage.ts'
import { isPlainTextUrl, stripMarkup } from './markup.ts'
import { computeCoverage, selectEvidence, DEFAULT_SELECT_OPTIONS, type Coverage, type SelectionResult, type SelectOptions } from './select.ts'
import type { Block, BlockGrade, Candidate, CoverageStats, EvidenceItem, EvidencePack, Need, PageBlock, ScoredBlock, TaskSpec } from './types.ts'

// ── dependencies ────────────────────────────────────────────────────────────

/** Per-call provider options of the caller (not of the query): the platform's feed URL and browser auth profile / rule pack. */
export interface CallOptions { url?: string; browser?: { authProfile?: string; rulePack?: string }; login?: { scope?: string[] } }

export interface ProviderCall {
  id: string
  query: string
  count: number
  options?: CompiledQuery['options'] & CallOptions
  signal: AbortSignal
}

export type ProviderOutcome =
  | { state: 'ok'; sources: readonly ProviderSource[]; /** The backend of a platform chain that answered. */ backend?: string; /** The engine's own remarks (a query it had to cut, results it dropped); they reach the pack notes. */ notes?: readonly string[]; /** Login problems met on the way (a profile failed over); shown before the pack. */ loginSuggestions?: readonly LoginSuggestion[] }
  /** `detail` carries the provider's own explanation of an empty answer (e.g. a login hint), when it gave one. */
  | { state: 'empty'; detail?: string; loginSuggestions?: readonly LoginSuggestion[] }
  | { state: 'skipped'; reason: string }
  | { state: 'error'; message: string; /** The login problems the platform met (shown before everything else). */ loginSuggestions?: readonly LoginSuggestion[] }

/** A page as S5 needs it: text, plus ready-made blocks when the caller already split it. */
export interface PageInput {
  url: string
  title?: string
  text: string
  shellPage?: boolean
  source?: string
  blocks?: readonly Block[]
}

export interface PipelineDeps {
  /** Availability of providers (registry probe + cooldown); omitted = all ready. */
  providerStatus?: (ids: readonly string[]) => Promise<ReadonlyMap<string, ProviderStatus>>
  /** S2: run one provider with a compiled query. */
  searchProvider?: (call: ProviderCall) => Promise<ProviderOutcome>
  /**
   * S5: read a page. Throws on failure (the candidate stays navigation-only).
   * `undefined` = no page exists for it (offline snapshots): the candidate does not use up a fetch slot.
   */
  fetchPage: (url: string, signal: AbortSignal) => Promise<PageInput | undefined>
  scorers: {
    /** Decides S6 (defaults to the rule scorer). A failure falls back to the rule scorer. */
    control?: Scorer
    /** Runs in parallel to the decision for later comparison; never changes the pack. */
    shadow?: Scorer
  }
  /** S8 coverage judge (dev-plan M9): asks whether the selected excerpts state the answer for each need the rules claim covered. Omitted = rule coverage only. */
  coverage?: CoverageStage
  configuredEngines: readonly string[]
  /** Registry descriptors of the search providers: S1 prefers providers strong in the task's language (plan.ts). Omitted = the profile tables only. */
  descriptors?: readonly ProviderDescriptor[]
  /** `evidence.autoProviders` (default true). */
  autoProviders?: boolean
  /** The user's source preferences (dev-plan M11a): `sources.priority` / `sources.disabled` (route ids) and `evidence.sourcePolicy`. */
  sources?: { priority?: readonly string[]; disabled?: readonly string[]; policy?: SourcePolicy }
  /** Per-provider query compilation (registry adapters may bring their own); default the core compiler. */
  compiler?: (task: TaskSpec, providerId: string, now: Date) => CompiledQuery
  fusion: Omit<FusionOptions, 'nProviders' | 'now'>
  now?: () => Date
  newId?: () => string
}

export interface PipelineOptions {
  /** The tool's AbortSignal: aborts everything, rethrown. */
  signal?: AbortSignal | undefined
  /** Overall deadline (default: `task.budget.deadlineMs`, else 60 s). */
  deadlineMs?: number
  /** Explicit engine ids (override the profile table). */
  engines?: readonly string[]
  /** Results requested per provider (default 10). */
  perProviderCount?: number
  /** Options added to every call of a provider, by provider id (the platform's `url`, `authProfile`, `rulePack`). */
  providerOptions?: Readonly<Record<string, CallOptions>>
  /** Options added to the calls of every provider (the call's `loginScope`); `providerOptions` of the provider win. */
  commonOptions?: CallOptions
  /** Kept candidates whose pages are read (default `task.budget.fetchTopK`, else 4). */
  fetchTopK?: number
  fetchConcurrency?: number
  /** Per-page character cap handed to the fetcher (default 60,000). */
  maxPageChars?: number
  /** Blocks per need that reach S6. Default: adaptive, 12 up to 24 for pages with more than 80 blocks. */
  blocksPerNeed?: number
  /** Upper bound of (need, block) questions handed to a remote scorer (default 64). */
  maxScoreQuestions?: number
  /** `sources` entries in the pack (default 8). */
  sourcesCount?: number
  select?: Partial<SelectOptions>
  blocks?: SplitOptions
  /** Retrieval rounds per task; 1 = no follow-up round (default 2). */
  maxRounds?: number
  /**
   * Search queries per task over all rounds, round 1 included (default 4). One query = one provider call: the broader
   * fallback retries of a provider (GitHub keyword relaxation) count once together. While a follow-up round is allowed
   * (`maxRounds` > 1), round 1 runs at most `maxQueries - 1` of the planned providers (the last ones in plan order wait
   * for round 2) so that one query is left for it; explicit `engines` are never trimmed.
   */
  maxQueries?: number
  /** The S4 gate keeps at least this many candidates (best-fused, flagged low-confidence) when it would leave fewer (default 3; 0 = no floor). */
  minKeep?: number
  /** Pages the follow-up round reads at most (default 2, never more than `fetchTopK`). */
  refineFetchTopK?: number
  /** A follow-up round needs at least this long before the deadline (default 15 s). */
  refineMinRemainingMs?: number
}

export const DEFAULT_DEADLINE_MS = 60_000
export const DEFAULT_MAX_ROUNDS = 2
export const DEFAULT_MAX_QUERIES = 4
/** Gap needs one follow-up round searches for. */
const MAX_GAP_NEEDS = 3
const REFINE_FETCH_TOP_K = 2
const REFINE_MIN_REMAINING_MS = 15_000
const TRUNCATION_MARKER = /\n*\(Content truncated at \d+ characters\.\)\s*$/

// ── helpers ─────────────────────────────────────────────────────────────────

const rubricStats = (scorer: Scorer): { rubric?: string; rubricOverridden?: boolean } => (scorer.rubricRef ? { rubric: scorer.rubricRef.key, rubricOverridden: scorer.rubricRef.overridden } : {})

/** Provider / protocol / model / calibration of a model scorer (absent for a bare scorer built outside the provider layer). */
const providerStats = (scorer: Scorer): { provider?: string; protocol?: string; model?: string; calibration?: string } => (scorer.provider ? { provider: scorer.provider.id, protocol: scorer.provider.protocol, model: scorer.provider.model, ...scorer.provider.calibration ? { calibration: scorer.provider.calibration } : {} } : {})

/** `provider|protocol|model[|calibration]`: what an evidence row records about the judge behind its grade. */
export const judgeKey = (scorer: Scorer): string | undefined => (scorer.provider ? [scorer.provider.id, scorer.provider.protocol, scorer.provider.model, ...scorer.provider.calibration ? [scorer.provider.calibration] : []].join('|') : undefined)

const usageStats = (u: ScoreUsage | undefined): { estimated?: true } => (u?.estimated ? { estimated: true } : {})
const abortReason = (signal: AbortSignal): unknown => signal.reason ?? new DOMException('This operation was aborted', 'AbortError')

/** Run `worker` over `items` with at most `limit` in flight; results keep input order. */
async function pool<T, R>(items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      out[i] = await worker(items[i]!, i)
    }
  }))
  return out
}

export function verificationOf(task: Pick<TaskSpec, 'constraints'>, compiled: readonly CompiledQuery[]): EvidencePack['verification'] {
  const label = (c: { kind: string; value: string }): string => c.kind + '=' + c.value
  const native = new Map<string, Set<string>>()
  for (const q of compiled) for (const id of q.native) (native.get(id) ?? native.set(id, new Set()).get(id)!).add(q.providerId)
  return {
    native: task.constraints.filter(c => native.has(c.id)).map(c => label(c) + ' (' + [...native.get(c.id)!].join(',') + ')'),
    local: task.constraints.filter(c => !native.has(c.id)).map(label),
  }
}

// ── S2 + orchestration ──────────────────────────────────────────────────────

export interface PipelineResult {
  pack: EvidencePack
  task: TaskSpec
  /** Canonical URLs of the candidates whose pages were read and split into blocks. */
  pagesRead: string[]
  /** Every block that got an S6 grade (the selection pool). */
  scored: ScoredBlock[]
  /** Full text of every selected block (for storage and `history.expand`). */
  evidenceBlocks: { evidenceId: string; url: string; blockId: string; heading?: string; text: string; hash: string; grade: number; scorer: string; rubric?: string; judge?: string }[]
  /** Shadow scorer output for later comparison (Jev mode `shadow`). */
  shadow?: { scorer: string; model: string; rubric?: string; judge?: string; rows: { needId: string; blockId: string; shadow: number; control: number }[] }
  /** Login problems the providers of this run met (never stored with the pack). */
  loginSuggestions?: LoginSuggestion[]
}

/** Every provider the run asked failed (errors, not empty answers). `failedIds` are the providers that did. */
export class AllProvidersFailedError extends Error {
  constructor(message: string, readonly failedIds: readonly string[], readonly loginSuggestions: readonly LoginSuggestion[] = []) {
    super(message)
    this.name = 'AllProvidersFailedError'
  }
}

export async function runPipeline(task: TaskSpec, deps: PipelineDeps, options: PipelineOptions = {}): Promise<PipelineResult> {
  const deadlineMs = options.deadlineMs ?? task.budget.deadlineMs ?? DEFAULT_DEADLINE_MS
  const deadlineAt = Date.now() + deadlineMs
  const deadlineSignal = AbortSignal.timeout(deadlineMs)
  const stage = options.signal ? AbortSignal.any([options.signal, deadlineSignal]) : deadlineSignal
  const checkUser = (): void => { if (options.signal?.aborted) throw abortReason(options.signal) }
  const notes: string[] = []
  const now = deps.now?.() ?? new Date()

  // S1
  const allIds = [...new Set([...options.engines ?? [], ...Object.values(PROFILE_PROVIDERS).flat(), ...deps.configuredEngines, ...deps.sources?.priority ?? [], ...(deps.descriptors ?? []).map(routeIdOf)])]
  const statuses = deps.providerStatus ? await deps.providerStatus(allIds) : undefined
  checkUser()
  const plan = planSources(task, {
    ...options.engines ? { engines: options.engines } : {},
    configured: deps.configuredEngines,
    ...statuses ? { status: (id: string) => statuses.get(id) } : {},
    ...deps.descriptors ? { descriptors: deps.descriptors } : {},
    ...deps.autoProviders !== undefined ? { autoProviders: deps.autoProviders } : {},
    ...deps.sources?.priority?.length ? { priority: deps.sources.priority } : {},
    ...deps.sources?.disabled?.length ? { disabled: deps.sources.disabled } : {},
    ...deps.sources?.policy ? { policy: deps.sources.policy } : {},
    ...deps.compiler ? { compiler: deps.compiler } : {},
    now,
  })
  notes.push(...plan.notes)

  // S2: one provider with one compiled query (and its broader fallbacks while the answer is empty). The provider call
  // counts as ONE query however many fallback variants it needs. `take` meters the queries of a follow-up round.
  const failures: string[] = []
  const suggestions: LoginSuggestion[] = []
  const meet = (list: readonly LoginSuggestion[]): void => { for (const s of mergeSuggestions(suggestions, list)) if (!suggestions.includes(s)) suggestions.push(s) }
  const failedIds = new Set<string>()
  let cut = false
  let queries = 0
  const emptyDetails = new Map<string, string>()
  const searchOne = async (id: string, compiled: CompiledQuery, sink: string[], take: () => boolean): Promise<ProviderOutput | undefined> => {
    const search = deps.searchProvider!
    if (!take()) return undefined
    queries++
    for (const query of [compiled.query, ...compiled.fallbacks ?? []]) {
      let outcome: ProviderOutcome
      try {
        const callOptions = { ...compiled.options, ...options.commonOptions, ...options.providerOptions?.[id] }
        outcome = await search({ id, query, count: options.perProviderCount ?? 10, ...Object.keys(callOptions).length ? { options: callOptions } : {}, signal: stage })
      } catch (error) {
        if (options.signal?.aborted) throw error
        if (deadlineSignal.aborted) { cut = true; return undefined }
        meet(suggestionsOfError(error))
        sink.push(id + ': ' + (error instanceof Error ? error.message : String(error)))
        failedIds.add(id)
        return undefined
      }
      if ('loginSuggestions' in outcome && outcome.loginSuggestions?.length) meet(outcome.loginSuggestions)
      if (outcome.state === 'ok') for (const n of outcome.notes ?? []) if (!notes.includes(n)) notes.push(n)
      if (outcome.state === 'ok' && outcome.sources.length) { emptyDetails.delete(id); return { providerId: id, query, sources: outcome.sources, ...outcome.backend ? { backend: outcome.backend } : {} } }
      if (outcome.state === 'empty' || outcome.state === 'ok') {
        // Keep the provider's reason (login hint, selector hint) so an empty pack says why.
        if (outcome.state === 'empty' && outcome.detail) emptyDetails.set(id, outcome.detail)
        continue // a broader fallback query may still answer
      }
      if (outcome.state === 'error') { sink.push(id + ': ' + outcome.message); failedIds.add(id) }
      else notes.push('provider ' + id + ' skipped: ' + outcome.reason)
      return undefined
    }
    return undefined
  }

  // Round 1 leaves one query for a follow-up round whenever one may run (explicit engines are the caller's choice and stay whole).
  const maxQueries = Math.max(options.maxQueries ?? DEFAULT_MAX_QUERIES, 1)
  const round1Cap = (options.maxRounds ?? DEFAULT_MAX_ROUNDS) > 1 && !options.engines?.length ? Math.max(maxQueries - 1, 1) : Infinity
  const firstRound = plan.providers.slice(0, round1Cap)
  if (firstRound.length < plan.providers.length) notes.push('round 1 limited to ' + firstRound.length + ' provider(s) to keep a query for a second round (' + plan.providers.slice(round1Cap).map(p => p.id).join(',') + ' held back; evidence.maxQueries=' + maxQueries + ')')

  const outputs: ProviderOutput[] = []
  if (firstRound.length && deps.searchProvider) {
    const found = await Promise.all(firstRound.map(({ id, compiled }) => searchOne(id, compiled, failures, () => true)))
    for (const output of found) if (output) outputs.push(output)
    checkUser()
  }
  // Keep plan order regardless of which provider answered first.
  const planned = firstRound.map(p => p.id)
  outputs.sort((a, b) => planned.indexOf(a.providerId) - planned.indexOf(b.providerId))
  if (failures.length) notes.push('provider failures: ' + failures.join('; '))
  for (const [id, detail] of emptyDetails) notes.push('provider ' + id + ' returned no results: ' + detail.slice(0, 300))
  if (!outputs.length && failures.length && !cut && !deadlineSignal.aborted) throw new AllProvidersFailedError('all providers failed: ' + failures.join('; '), [...failedIds], suggestions)
  if (cut) notes.push('deadline reached while searching')

  // S8 follow-up round (dev-plan M4): a query per gap need, compiled per provider, on providers not used yet first.
  const refine = async (request: RefineRequest): Promise<RefineOutcome> => {
    if (!deps.searchProvider) return { state: 'skipped', reason: 'no search provider' }
    const left = request.maxQueries - queries
    if (left <= 0) return { state: 'skipped', reason: 'query budget used up (' + queries + '/' + request.maxQueries + ')' }
    const wanted = options.engines?.length ? options.engines : plan.wanted
    const usable = (id: string): boolean => (statuses ? statuses.get(id)?.state === 'ready' : true)
    const roundOne = new Set(planned)
    const answered = new Set(outputs.map(o => o.providerId))
    const order = [...new Set([
      ...wanted.filter(id => !roundOne.has(id) && usable(id)), // providers the first round did not use
      ...planned.filter(id => answered.has(id) && usable(id)), // then the ones that answered: a new query gets new results
      ...planned.filter(id => !answered.has(id) && usable(id)),
    ])]
    if (!order.length) return { state: 'skipped', reason: 'no usable provider' }
    const tried = new Set(outputs.map(o => o.providerId + '|' + o.query))
    const jobs: { id: string; compiled: CompiledQuery }[] = []
    for (let i = 0; i < left && i < request.needs.length * order.length; i++) {
      const need = request.needs[i % request.needs.length]!
      const id = order[i % order.length]!
      const compiled = (deps.compiler ?? compileQuery)({ ...task, query: gapQueryText(task, need), needs: [need] }, id, now)
      const key = id + '|' + compiled.query
      if (tried.has(key)) continue
      tried.add(key)
      jobs.push({ id, compiled })
    }
    if (!jobs.length) return { state: 'skipped', reason: 'no new query to try' }
    const before = queries
    let budget = left
    const sink: string[] = []
    const found = await Promise.all(jobs.map(job => searchOne(job.id, job.compiled, sink, () => (budget > 0 ? (budget--, true) : false))))
    return {
      state: 'ok',
      outputs: found.filter((o): o is ProviderOutput => o !== undefined),
      providers: [...new Set(jobs.map(j => j.id))],
      queries: queries - before,
      notes: sink.length ? ['round 2 provider failures: ' + sink.join('; ')] : [],
      cut,
    }
  }

  const staged = await runEvidenceStages(task, outputs, deps, options, {
    plan: { ...plan, providers: firstRound }, notes, partial: cut || deadlineSignal.aborted, signal: options.signal, stage, deadline: deadlineAt, now,
    verification: verificationOf(task, firstRound.map(p => p.compiled)), deadlineSignal,
    refine, queryCount: () => queries,
  })
  return suggestions.length ? { ...staged, loginSuggestions: [...suggestions] } : staged
}

// ── S3–S8 ───────────────────────────────────────────────────────────────────

/** What a follow-up search round needs: the gap needs and the request budget of the whole task. */
export interface RefineRequest { needs: readonly Need[]; maxQueries: number }
export type RefineOutcome =
  | { state: 'ok'; outputs: ProviderOutput[]; providers: string[]; queries: number; notes: string[]; cut: boolean }
  | { state: 'skipped'; reason: string }

export interface StageContext {
  plan: Pick<SourcePlan, 'profile' | 'profileInferred'> & { providers: readonly { id: string }[] }
  notes: string[]
  partial: boolean
  signal?: AbortSignal | undefined
  /** Aborts on the caller's signal or the deadline. */
  stage: AbortSignal
  deadlineSignal: AbortSignal
  deadline?: number
  now: Date
  verification: EvidencePack['verification']
  /** S2 of a follow-up round (supplied by `runPipeline`; absent over frozen snapshots, where no second round can run). */
  refine?: (request: RefineRequest) => Promise<RefineOutcome>
  /** Search requests made so far over all rounds (default: the number of provider outputs). */
  queryCount?: () => number
}

type ReadPage = { candidate: Candidate; page: PageInput; blocks: readonly Block[] }

const addUsage = (a: EvidencePack['stats']['jev'], b: NonNullable<EvidencePack['stats']['jev']>): NonNullable<EvidencePack['stats']['jev']> => (a ? { ...b, requests: a.requests + b.requests, questions: a.questions + b.questions, inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens, ...a.estimated || b.estimated ? { estimated: true } : {} } : b)

/** S3–S8 over provider outputs that already exist (live S2, or frozen snapshot results). */
export async function runEvidenceStages(task: TaskSpec, outputs: readonly ProviderOutput[], deps: PipelineDeps, options: PipelineOptions, ctx: StageContext): Promise<PipelineResult> {
  const notes = ctx.notes
  let partial = ctx.partial
  const checkUser = (): void => { if (ctx.signal?.aborted) throw abortReason(ctx.signal) }
  const deadlineAt = ctx.deadline
  const topK = Math.max(options.fetchTopK ?? task.budget.fetchTopK ?? 4, 0)
  const rule = new RuleScorer()
  const control: Scorer = deps.scorers.control ?? rule

  // S3/S4: merge, fuse, gate (recall first: only definite violations and clearly off-topic items are dropped).
  const retrieve = (all: readonly ProviderOutput[]) => {
    const merged = mergeCandidates(all)
    const answered = new Set(all.filter(o => o.sources.length).map(o => o.providerId))
    const fused = fuseCandidates(merged, { ...deps.fusion, nProviders: Math.max(answered.size, 1), now: ctx.now })
    const gated = gateCandidates(task, fused.map(r => r.candidate))
    const floored = applyFloor(gated, options.minKeep ?? DEFAULT_MIN_KEEP)
    // A source with a confidence below 1 weighs a little less in the fusion; its best result still keeps a place among the pages that get read.
    const kept = guaranteeSeats(floored.kept, Math.max(topK, 0), candidate => candidate.contributions)
    return { merged, answered, kept, floor: { added: floored.added, of: gated.length } }
  }
  let allOutputs: readonly ProviderOutput[] = outputs
  let { merged, answered, kept, floor } = retrieve(allOutputs)

  // State shared by the rounds.
  const pages = new Map<string, ReadPage>()
  const seenText = new Set<string>()
  const attempted = new Set<string>()
  const pageBlocks: PageBlock[] = []
  const scoredMap = new Map<string, { pb: PageBlock; grades: Map<string, BlockGrade> }>()
  const scorerByBlock = new Map<string, string>()
  let scorerUsed = 'none'
  let jevUsage: EvidencePack['stats']['jev']
  let shadow: PipelineResult['shadow']

  // S5: read the top-K candidates of `pool` (concurrency 2); failures and shell pages stay navigation-only.
  const readPages = async (pool: readonly Candidate[], limit: number): Promise<ReadPage[]> => {
    const added: ReadPage[] = []
    let slots = 0
    let fetchFailures = 0
    let next = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        if (ctx.stage.aborted || slots >= limit) return
        const i = next++
        if (i >= pool.length) return
        const candidate = pool[i]!
        // A stand-in link (`cli://<id>?q=`, the whole output of a custom CLI) is no page: it stays a navigation-only source, its text is its snippet.
        if (!/^https?:\/\//i.test(candidate.url)) continue
        slots++
        attempted.add(candidate.candidateId)
        let page: PageInput | undefined
        try {
          page = await deps.fetchPage(candidate.url, ctx.stage)
        } catch {
          checkUser()
          if (!ctx.stage.aborted) fetchFailures++
          continue
        }
        if (page === undefined) { slots--; continue }
        const text = page.text.replace(TRUNCATION_MARKER, '')
        if (page.shellPage || !text.trim()) continue
        const hash = crypto.createHash('sha1').update(text).digest('hex')
        if (seenText.has(hash)) continue
        seenText.add(hash)
        const read: ReadPage = { candidate, page, blocks: page.blocks ?? splitBlocks(text, candidate.url, options.blocks) }
        pages.set(candidate.candidateId, read)
        added.push(read)
      }
    }
    if (limit > 0 && pool.length) await Promise.all(Array.from({ length: Math.max(options.fetchConcurrency ?? 2, 1) }, worker))
    checkUser()
    if (ctx.deadlineSignal.aborted && !partial) { partial = true; notes.push('deadline reached while reading pages') }
    if (fetchFailures) notes.push(fetchFailures + ' page(s) could not be read and stay navigation-only')
    return added
  }

  // S5 (blocks) + per-need lexical pre-rank (top N per need) + S6 for `needs` over the blocks of `fresh` pages.
  const scoreRound = async (needs: readonly Need[], fresh: readonly ReadPage[], first: boolean): Promise<void> => {
    const blocks: PageBlock[] = []
    for (const { candidate, page, blocks: split } of fresh) {
      const providers = [...new Set(candidate.contributions.map(c => c.providerId))]
      const low = candidate.gate?.lowConfidence === true
      const origin = provenanceOf(candidate)
      for (const block of split) blocks.push({ candidateId: candidate.candidateId, url: candidate.url, title: candidate.title || page.title || '', ...candidate.publishedAt ? { publishedAt: candidate.publishedAt } : {}, providers, ...low ? { lowConfidence: true as const } : {}, ...Object.keys(origin).length ? { origin } : {}, block })
    }
    pageBlocks.push(...blocks)
    const longestPage = Math.max(0, ...fresh.map(p => p.blocks.length))
    const perNeed = Math.max(options.blocksPerNeed ?? adaptivePreRankLimit(longestPage), 1)
    const ranked = needs.map(need => ({ need, ranked: preRankBlocks(need, task.query, blocks.map(pb => ({ pb, heading: pb.block.heading, text: pb.block.text })), perNeed) }))
    const toJob = (need: Need, rows: { item: { pb: PageBlock } }[]): ScoreJob => ({
      need,
      blocks: rows.map(({ item }) => ({ blockId: item.pb.block.blockId, url: item.pb.url, text: item.pb.block.text, ...item.pb.block.heading ? { heading: item.pb.block.heading } : {} })),
    })
    const fullJobs: ScoreJob[] = ranked.filter(r => r.ranked.length).map(r => toJob(r.need, r.ranked))

    // `none`: no page produced a block, so nothing was scored.
    let used = fullJobs.length ? control.id : 'none'
    let outcome: ScoreOutcome | undefined
    const corpus = pageBlocks.map(pb => ({ url: pb.url, ...pb.block.heading ? { heading: pb.block.heading } : {}, text: pb.block.text }))
    const scoreCtx = { signal: ctx.stage, corpus, ...deadlineAt !== undefined ? { deadline: deadlineAt } : {} }
    if (fullJobs.length) {
      if (control.id !== 'rule' && !ctx.stage.aborted) {
        // The hybrid scorer picks (and caps) the pairs it sends to Jev itself; a plain remote scorer gets the first `maxScoreQuestions`.
        const limited = control.id === 'hybrid' ? fullJobs : limitQuestions(fullJobs, options.maxScoreQuestions ?? 64)
        try {
          outcome = await control.score(task, limited, scoreCtx)
          if (outcome.usage) jevUsage = addUsage(jevUsage, { requests: outcome.usage.requests, questions: outcome.usage.questions + outcome.usage.cacheHits, inputTokens: outcome.usage.inputTokens, outputTokens: outcome.usage.outputTokens, mode: control.id === 'hybrid' ? 'hybrid' : 'control', ...rubricStats(control), ...providerStats(control), ...usageStats(outcome.usage) })
          if (outcome.notes?.length) notes.push(...outcome.notes.map(n => control.id + ': ' + n))
        } catch (error) {
          checkUser()
          notes.push('scorer ' + control.id + ' failed, used the rule scorer: ' + (error instanceof Error ? error.message : String(error)))
          outcome = undefined
        }
      } else if (control.id !== 'rule') notes.push('scorer ' + control.id + ' skipped after the deadline, used the rule scorer')
      if (!outcome) { outcome = await (control.id === 'rule' ? control : rule).score(task, fullJobs, scoreCtx); used = 'rule' }
      capDiscussionGrades(ctx.plan.profile, fullJobs, outcome)
    }
    if (first) scorerUsed = used

    if (ctx.deadlineSignal.aborted && !partial) { partial = true; notes.push('deadline reached while scoring') }

    // Shadow scorer (first round only): scores the same blocks as the rule decision; recorded, never applied.
    if (first && deps.scorers.shadow && fullJobs.length && !ctx.stage.aborted) {
      const shadowScorer = deps.scorers.shadow
      try {
        const reference = used === 'rule' ? outcome! : await rule.score(task, fullJobs, scoreCtx)
        const limited = limitQuestions(fullJobs, options.maxScoreQuestions ?? 64)
        const out = await shadowScorer.score(task, limited, scoreCtx)
        const rows: NonNullable<PipelineResult['shadow']>['rows'] = []
        for (const [needId, byBlock] of out.grades) for (const [blockId, g] of byBlock) rows.push({ needId, blockId, shadow: Number(g.grade.toFixed(3)), control: Number((reference.grades.get(needId)?.get(blockId)?.grade ?? 0).toFixed(3)) })
        shadow = { scorer: shadowScorer.id, model: shadowScorer.model, ...shadowScorer.rubricRef ? { rubric: shadowScorer.rubricRef.key } : {}, ...judgeKey(shadowScorer) ? { judge: judgeKey(shadowScorer)! } : {}, rows }
        if (out.usage) jevUsage = { requests: out.usage.requests, questions: out.usage.questions + out.usage.cacheHits, inputTokens: out.usage.inputTokens, outputTokens: out.usage.outputTokens, mode: 'shadow', ...rubricStats(shadowScorer), ...providerStats(shadowScorer), ...usageStats(out.usage) }
      } catch (error) {
        checkUser()
        notes.push('shadow scorer ' + shadowScorer.id + ' failed: ' + (error instanceof Error ? error.message : String(error)))
      }
    }

    // Scored blocks (blocks Jev did not answer have no grade and are simply not eligible).
    const byId = new Map(pageBlocks.map(pb => [pb.block.blockId + '|' + pb.url, pb]))
    for (const job of fullJobs) {
      const byBlock = outcome?.grades.get(job.need.id)
      for (const b of job.blocks) {
        const g = byBlock?.get(b.blockId)
        if (!g) continue
        const key = b.blockId + '|' + b.url
        const entry = scoredMap.get(key) ?? { pb: byId.get(key)!, grades: new Map<string, BlockGrade>() }
        entry.grades.set(job.need.id, g)
        scoredMap.set(key, entry)
        scorerByBlock.set(key, used)
      }
    }
  }

  // S7 + S8 over everything scored so far.
  const select: Partial<SelectOptions> = { ...task.budget.chars !== undefined ? { charBudget: task.budget.chars } : {}, ...task.budget.maxPerUrl !== undefined ? { maxPerUrl: task.budget.maxPerUrl } : {}, ...options.select }
  const finalize = () => {
    const scored: ScoredBlock[] = [...scoredMap.values()].map(({ pb, grades }) => ({ ...pb, grades }))
    const selection = selectEvidence(task, scored, select)
    const coverage = computeCoverage({ needs: task.needs, selected: selection.selected, scored, coverGrade: select.coverGrade ?? DEFAULT_SELECT_OPTIONS.coverGrade, keptCandidates: kept.length, pagesRead: pages.size })
    return { scored, selection, coverage }
  }

  // S8 coverage judge (dev-plan M9): for the needs the rules claim covered, ask whether the evidence view (the selected
  // excerpts mapped to the need) states the answer. A question is asked once per distinct view; a failure keeps the rule
  // coverage of the needs it did not answer. `shadow` records only, `control` also applies the verdicts.
  const covStage = deps.coverage
  const covQuestion = new Map<string, string>()
  const covProbs = new Map<string, number>()
  const covUsage = { requests: 0, inputTokens: 0, outputTokens: 0, estimated: false }
  /** Verdicts of the latest coverage (the needs the rules claim covered in the final selection). */
  let covVerdicts: CoverageVerdict[] = []
  let covAsked = 0
  const judgeCoverage = async (cov: Coverage, selection: SelectionResult): Promise<JudgedCoverage> => {
    const unchanged: JudgedCoverage = { covered: cov.covered, gaps: cov.gaps, uncertain: [] }
    if (!covStage) return unchanged
    const items: CoverageItem[] = []
    for (const needId of cov.covered.slice(0, MAX_COVERAGE_QUESTIONS)) {
      const evidence = evidenceView(needId, selection.selected)
      const need = task.needs.find(n => n.id === needId)
      if (!evidence || !need) continue
      items.push({ needId, need: need.text, evidence })
    }
    const fresh = items.filter(i => covQuestion.get(i.needId) !== i.need + '\n' + i.evidence)
    for (const i of fresh) covProbs.delete(i.needId)
    if (fresh.length && ctx.stage.aborted) notes.push('coverage judge skipped after the deadline: rule coverage kept')
    else if (fresh.length) {
      try {
        const out = await covStage.judge.judge(task, fresh, { signal: ctx.stage, ...deadlineAt !== undefined ? { deadline: deadlineAt } : {} })
        covUsage.requests += out.usage.requests
        covUsage.inputTokens += out.usage.inputTokens
        covUsage.outputTokens += out.usage.outputTokens
        if (out.usage.estimated) covUsage.estimated = true
        for (const i of fresh) {
          const prob = out.probs.get(i.needId)
          if (prob === undefined) continue
          covProbs.set(i.needId, prob)
          covQuestion.set(i.needId, i.need + '\n' + i.evidence)
        }
        if (out.notes.length) notes.push(...out.notes.map(n => 'coverage judge: ' + n))
      } catch (error) {
        checkUser()
        notes.push('coverage judge failed, rule coverage kept: ' + (error instanceof Error ? error.message : String(error)))
      }
    }
    const verdicts = verdictsOf(new Map(items.filter(i => covProbs.has(i.needId)).map(i => [i.needId, covProbs.get(i.needId)!])), covStage.thresholds)
    covVerdicts = verdicts
    covAsked = items.length
    return covStage.mode === 'control' ? applyVerdicts(task.needs, cov, verdicts) : unchanged
  }

  // Round 1.
  await scoreRound(task.needs, await readPages(kept, topK), true)
  let { scored, selection, coverage } = finalize()
  let uncertain: string[] = []
  const judgeNow = async (): Promise<void> => {
    const judged = await judgeCoverage(coverage, selection)
    coverage = { covered: judged.covered, gaps: judged.gaps }
    uncertain = judged.uncertain
  }
  await judgeNow()

  // Round 2 (S8): a critical need without support, budget left (rounds, queries, time): search once more for exactly
  // those needs, read the best new pages, score only the gap needs on them, and select again over the merged pool.
  let rounds = 1
  let extraEngines: string[] = []
  const targets = coverage.gaps.filter(g => g.critical && g.reason !== 'budget').map(g => task.needs.find(n => n.id === g.needId)!).slice(0, MAX_GAP_NEEDS)
  if (ctx.refine && (options.maxRounds ?? DEFAULT_MAX_ROUNDS) > 1 && targets.length && !ctx.stage.aborted) {
    const remaining = deadlineAt === undefined ? Infinity : deadlineAt - Date.now()
    if (remaining < (options.refineMinRemainingMs ?? REFINE_MIN_REMAINING_MS)) {
      notes.push('second round skipped: ' + Math.max(Math.round(remaining / 1000), 0) + ' s left before the deadline')
    } else {
      const outcome = await ctx.refine({ needs: targets, maxQueries: options.maxQueries ?? DEFAULT_MAX_QUERIES })
      checkUser()
      if (outcome.state === 'skipped') {
        notes.push('second round skipped: ' + outcome.reason)
      } else {
        rounds = 2
        notes.push(...outcome.notes)
        if (outcome.cut) notes.push('deadline reached during the second round search')
        extraEngines = outcome.providers
        const known = new Set(merged.map(c => c.candidateId))
        allOutputs = [...allOutputs, ...outcome.outputs]
        ;({ merged, answered, kept, floor } = retrieve(allOutputs))
        // New candidates first (they came from the gap queries), then unread ones of the first round, each in fused order.
        const pool = kept.filter(c => !attempted.has(c.candidateId)).sort((a, b) => Number(known.has(a.candidateId)) - Number(known.has(b.candidateId)))
        const fresh = await readPages(pool, Math.min(topK, options.refineFetchTopK ?? REFINE_FETCH_TOP_K))
        await scoreRound(targets, fresh, false)
        const before = coverage.covered.length
        ;({ scored, selection, coverage } = finalize())
        await judgeNow()
        const gained = coverage.covered.length - before
        notes.push('second round: ' + outcome.queries + ' search(es) for ' + targets.map(n => n.id).join(',') + ' via ' + outcome.providers.join(',') + ' -> ' + (merged.length - known.size) + ' new candidate(s), ' + fresh.length + ' new page(s) read, ' + (gained > 0 ? gained + ' more need(s) covered' : 'no new need covered'))
      }
    }
  }

  if (floor.added) notes.push('relevance gate left ' + (kept.length - floor.added) + ' of ' + floor.of + ' candidate(s): kept the ' + floor.added + ' best-ranked one(s) as low relevance (floor ' + (options.minKeep ?? DEFAULT_MIN_KEEP) + ')')
  const resultId = deps.newId?.() ?? 'r_' + crypto.randomBytes(5).toString('hex')
  const evidence: EvidenceItem[] = []
  const evidenceBlocks: PipelineResult['evidenceBlocks'] = []
  for (const s of selection.selected) {
    const evidenceId = 'e_' + crypto.createHash('sha1').update(resultId + ':' + s.block.url + ':' + s.block.block.blockId + ':' + s.excerpt).digest('hex').slice(0, 10)
    const heading = s.block.block.heading
    // A Markdown heading may carry inline HTML (`## <a id="x"></a>Title`); the pack shows each part of the path as plain text like the excerpt.
    const shownHeading = heading && !isPlainTextUrl(s.block.url) ? heading.split(' > ').map(stripMarkup).filter(Boolean).join(' > ') : heading
    const scorer = scorerByBlock.get(s.block.block.blockId + '|' + s.block.url) ?? scorerUsed
    evidence.push({
      evidenceId, blockId: s.block.block.blockId, url: s.block.url,
      ...s.block.title ? { title: s.block.title } : {},
      excerpt: s.excerpt,
      ...shownHeading ? { heading: shownHeading } : {},
      ...s.block.publishedAt ? { publishedAt: s.block.publishedAt } : {},
      needIds: s.needIds, grade: Number(s.grade.toFixed(2)), source: s.block.providers.join('+'),
      ...s.block.lowConfidence ? { lowConfidence: true as const } : {},
      ...s.block.origin,
    })
    evidenceBlocks.push({ evidenceId, url: s.block.url, blockId: s.block.block.blockId, ...heading ? { heading } : {}, text: s.block.block.text, hash: s.block.block.hash, grade: Number(s.grade.toFixed(3)), scorer, ...scorer !== 'rule' && scorer !== 'none' && control.rubricRef ? { rubric: control.rubricRef.key } : {}, ...scorer !== 'rule' && scorer !== 'none' && judgeKey(control) ? { judge: judgeKey(control)! } : {} })
  }

  const sourcesCount = options.sourcesCount ?? 8
  // A platform names the backend that served it (`bilibili/bili`); plain engines keep their id.
  const backendOf = new Map(allOutputs.filter(o => o.backend).map(o => [o.providerId, o.backend!] as const))
  const used = [...answered].map(id => (backendOf.has(id) && backendOf.get(id) !== id ? id + '/' + backendOf.get(id) : id))
  const pack: EvidencePack = {
    resultId,
    profile: ctx.plan.profile,
    profileInferred: ctx.plan.profileInferred,
    needs: task.needs.map(n => ({ ...n })),
    evidence,
    coveredNeeds: coverage.covered,
    gaps: coverage.gaps,
    ...uncertain.length ? { uncertainNeeds: uncertain } : {},
    sources: kept.slice(0, sourcesCount).map(c => ({ url: c.url, ...c.title ? { title: c.title } : {}, ...c.snippet ? { snippet: c.snippet } : {}, ...c.publishedAt ? { publishedAt: c.publishedAt } : {}, ...c.signals?.rerankScore !== undefined ? { rerankScore: c.signals.rerankScore } : {}, ...c.signals?.authority !== undefined ? { authority: c.signals.authority } : {}, ...c.gate?.lowConfidence ? { lowConfidence: true as const } : {}, ...provenanceOf(c) })),
    engine: 'pipeline(' + (used.length ? used.join('+') : 'none') + ')',
    enginesTried: [...new Set([...ctx.plan.providers.map(p => p.id), ...extraEngines])],
    partial,
    notes,
    verification: ctx.verification,
    stats: {
      candidates: merged.length, kept: kept.length, ...floor.added ? { lowConfidence: floor.added } : {}, fetched: pages.size, blocksScored: scored.length,
      excerptChars: selection.usedChars, scorer: scorerUsed, ...jevUsage ? { jev: jevUsage } : {},
      ...covStage ? { coverage: coverageStats(covStage, covVerdicts, covAsked, covUsage) } : {},
      rounds, queries: ctx.queryCount?.() ?? allOutputs.length,
    },
  }
  return { pack, task, pagesRead: [...pages.values()].map(p => p.candidate.canonicalUrl), scored, evidenceBlocks, ...shadow ? { shadow } : {} }
}

function coverageStats(stage: CoverageStage, verdicts: readonly CoverageVerdict[], asked: number, usage: { requests: number; inputTokens: number; outputTokens: number; estimated: boolean }): CoverageStats {
  const { judge } = stage
  return {
    mode: stage.mode,
    ...judge.provider ? { provider: judge.provider.id, protocol: judge.provider.protocol, model: judge.provider.model } : { model: judge.model },
    rubric: judge.rubricRef.key,
    thresholds: { ...stage.thresholds },
    asked,
    weak: verdicts.filter(v => v.band === 'weak').length,
    uncertain: verdicts.filter(v => v.band === 'uncertain').length,
    requests: usage.requests, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
    ...usage.estimated ? { estimated: true as const } : {},
    ...asked > verdicts.length ? { unanswered: asked - verdicts.length } : {},
    verdicts: verdicts.map(v => ({ ...v })),
  }
}

/** Cap the number of (need, block) questions for a paid scorer: round-robin over the needs, keeping each need's pre-rank order. */
export function limitQuestions(jobs: readonly ScoreJob[], max: number): ScoreJob[] {
  const total = jobs.reduce((n, j) => n + j.blocks.length, 0)
  if (total <= max) return [...jobs]
  const take = jobs.map(() => 0)
  let left = Math.max(max, 0)
  for (let round = 0; left > 0; round++) {
    let progressed = false
    jobs.forEach((job, i) => { if (left > 0 && round < job.blocks.length) { take[i]!++; left--; progressed = true } })
    if (!progressed) break
  }
  return jobs.map((job, i) => ({ need: job.need, blocks: job.blocks.slice(0, take[i]) })).filter(job => job.blocks.length)
}
