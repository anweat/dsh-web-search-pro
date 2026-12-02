/**
 * `search` group: the search run (classic list, evidence pack, or one platform) and source recommendation.
 * @module web-search-pro/actions/search
 */
import { PLATFORM_IDS, defaultProviderRegistry } from "../providers/index.js";
import { loadCatalog } from "../catalog/load.js";
import { recommendSources, renderRecommendation } from "../catalog/recommend.js";
import { detectDeps } from "../deps.js";
import { browserState } from "../browser-access.js";
import { renderEvidenceOutput } from "../pipeline/render.js";
import { PROFILES } from "../pipeline/types.js";
import { ActionArgError } from "./types.js";
import { formatSources } from "./format.js";
import { LOGIN_SCOPE_MAX, loginScopeOf, loginScopeProblem, withSuggestionsFirst } from "../login-profile.js";
import { ownRuntimeOf } from "../own/runtime.js";
import { requireDirection } from "../own/model.js";
const EVIDENCE_ITEM_SCHEMA = {
    type: 'object', additionalProperties: false,
    properties: {
        evidenceId: { type: 'string', required: true }, blockId: { type: 'string' }, url: { type: 'string', required: true }, title: { type: 'string' },
        excerpt: { type: 'string', required: true }, heading: { type: 'string' }, publishedAt: { type: 'string' }, lowConfidence: { type: 'boolean' },
        via: { type: 'string' }, confidence: { type: 'number' }, tag: { type: 'string' },
        needIds: { type: 'array', required: true, items: { type: 'string' } }, grade: { type: 'number', required: true }, source: { type: 'string', required: true },
    },
};
/** A login problem met on a platform of this search, with where to fix it (see `loginSuggestions` of the output). */
const LOGIN_SUGGESTION_SCHEMA = {
    type: 'object', additionalProperties: false,
    properties: {
        platform: { type: 'string', required: true }, profile: { type: 'string' }, profileLabel: { type: 'string' }, reason: { type: 'string', required: true },
        loginUrl: { type: 'string' }, registerUrl: { type: 'string' }, canOpenLogin: { type: 'boolean', required: true },
        own: { type: 'boolean' }, name: { type: 'string' }, saveLoginCommand: { type: 'string' },
    },
};
/** Output schema fields added for the evidence pipeline (all optional: the classic output stays valid). */
const EVIDENCE_OUTPUT_PROPERTIES = {
    resultId: { type: 'string' },
    profile: { type: 'string' },
    profileInferred: { type: 'boolean' },
    needs: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { id: { type: 'string', required: true }, text: { type: 'string', required: true }, critical: { type: 'boolean', required: true } } } },
    evidence: { type: 'array', items: EVIDENCE_ITEM_SCHEMA },
    coveredNeeds: { type: 'array', items: { type: 'string' } },
    gaps: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { needId: { type: 'string', required: true }, text: { type: 'string', required: true }, critical: { type: 'boolean', required: true }, reason: { type: 'string', required: true }, bestGrade: { type: 'number' }, band: { type: 'string' } } } },
    uncertainNeeds: { type: 'array', items: { type: 'string' } },
    partial: { type: 'boolean' },
    notes: { type: 'array', items: { type: 'string' } },
    verification: { type: 'object', additionalProperties: false, properties: { native: { type: 'array', required: true, items: { type: 'string' } }, local: { type: 'array', required: true, items: { type: 'string' } } } },
    stats: {
        type: 'object', additionalProperties: false,
        properties: {
            candidates: { type: 'number' }, kept: { type: 'number' }, lowConfidence: { type: 'number' }, fetched: { type: 'number' }, blocksScored: { type: 'number' }, excerptChars: { type: 'number' }, scorer: { type: 'string' }, rounds: { type: 'number' }, queries: { type: 'number' },
            coverage: { type: 'object', additionalProperties: false, properties: {
                    mode: { type: 'string' }, provider: { type: 'string' }, protocol: { type: 'string' }, model: { type: 'string' }, rubric: { type: 'string' },
                    thresholds: { type: 'object', additionalProperties: false, properties: { weak: { type: 'number' }, covered: { type: 'number' } } },
                    asked: { type: 'number' }, weak: { type: 'number' }, uncertain: { type: 'number' }, requests: { type: 'number' }, inputTokens: { type: 'number' }, outputTokens: { type: 'number' }, estimated: { type: 'boolean' }, unanswered: { type: 'number' },
                    verdicts: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { needId: { type: 'string' }, prob: { type: 'number' }, band: { type: 'string' } } } },
                } },
            jev: { type: 'object', additionalProperties: false, properties: { requests: { type: 'number' }, questions: { type: 'number' }, inputTokens: { type: 'number' }, outputTokens: { type: 'number' }, mode: { type: 'string' }, rubric: { type: 'string' }, rubricOverridden: { type: 'boolean' }, provider: { type: 'string' }, protocol: { type: 'string' }, model: { type: 'string' }, calibration: { type: 'string' }, estimated: { type: 'boolean' } } },
        },
    },
};
const RECOMMEND_PROPERTIES = {
    profile: { type: 'string', required: true }, profileInferred: { type: 'boolean' }, language: { type: 'string' },
    picks: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                id: { type: 'string', required: true }, label: { type: 'string', required: true }, kind: { type: 'string' }, costTier: { type: 'string' }, status: { type: 'string', required: true }, executable: { type: 'boolean', required: true },
                use: { type: 'string', required: true }, why: { type: 'string' }, missing: { type: 'array', items: { type: 'string' } }, setup: { type: 'string' }, notFor: { type: 'string' }, verified: { type: 'boolean' }, common: { type: 'boolean' }, backend: { type: 'string' }, sourceFamily: { type: 'string' },
            } } },
    instruction: { type: 'string', required: true },
    notes: { type: 'array', items: { type: 'string' } },
};
const EXA_FIELDS = ['exaType', 'includeDomains', 'excludeDomains', 'startPublishedDate', 'endPublishedDate', 'category'];
const EVIDENCE_FIELDS = ['task', 'profile', 'needs', 'constraints', 'budget'];
/** The text of a `search.run` result without the login suggestions: platform list, evidence pack or classic list. */
function renderRun(value) {
    const v = value;
    if (v.platform !== undefined)
        return 'Platform: ' + v.platform + ' (via ' + (v.backend ?? v.engine) + (v.fromCache ? ', cached' : '') + ')\n\n' + formatSources(v.sources) + (v.fallbackNote ? '\n\n' + v.fallbackNote : '');
    const tried = v.enginesTried ?? [];
    const pack = value;
    if (pack.resultId !== undefined && pack.evidence && pack.needs && pack.coveredNeeds && pack.gaps && pack.verification) {
        return renderEvidenceOutput({ resultId: pack.resultId, profile: pack.profile ?? 'general', needs: pack.needs, evidence: pack.evidence, coveredNeeds: pack.coveredNeeds, gaps: pack.gaps, ...pack.uncertainNeeds ? { uncertainNeeds: pack.uncertainNeeds } : {}, partial: pack.partial === true, notes: pack.notes ?? [], verification: pack.verification, sources: v.sources, engine: v.engine, enginesTried: tried });
    }
    const parts = [];
    if (v.content)
        parts.push(v.content);
    parts.push(formatSources(v.sources));
    // Surface *why* the router fell back, so the model can adapt its query.
    parts.push('Engine: ' + v.engine + (v.fromCache ? ' (cached)' : '') + (v.fallbackNote ? ' (' + v.fallbackNote + ')' : '') + (tried.length > 1 ? '; tried: ' + tried.join(', ') : ''));
    // No blanket "cite the URLs" instruction: it pushes the model to answer from titles without reading. Point at fetching when the results are thin, and give an actionable retry hint when empty.
    const withSnippet = v.sources.filter(s => s.snippet && s.snippet.trim()).length;
    if (!v.sources.length)
        parts.push('No usable results for this query. Retry with a different phrasing, a site: filter, or the "api documentation" / "<host> API" form.');
    else if (withSnippet < v.sources.length)
        parts.push('These are navigation targets — several lack snippets. Fetch the most relevant 1-2 (read.fetch) before answering.');
    return parts.join('\n\n');
}
export const SEARCH_ACTIONS = [
    {
        name: 'search.run',
        group: 'search',
        summary: 'Search the web. With task or profile it returns an evidence pack (only the passages that answer your needs, plus gaps); otherwise a ranked source list. platform searches one platform instead.',
        notes: 'Prefer evidence mode: pass task (one sentence) and optionally profile/needs/constraints. Read gaps before concluding something is absent; coverage is heuristic. Use 1-2 sources (see search.recommend), never all.',
        params: {
            query: { type: 'string', description: 'The search query. Required, except platform=rss with url.' },
            task: { type: 'string', description: 'Evidence mode: your goal in one short sentence (not the chat); switches to an evidence pack.' },
            profile: { type: 'string', description: 'Evidence mode: docs_code, news_fact, academic, experience, compare or general; selects sources (inferred if omitted).' },
            needs: { type: 'string', description: 'Evidence mode: sub-questions separated by ";" (or a JSON array string); default the task.' },
            constraints: { type: 'string', description: 'Evidence mode: JSON array string of {"kind","value","strength"}; kind: must_term, exclude_term, entity, version, time_window, site, exclude_site, language, region, source_type; strength: hard (drop violators) or soft (default).' },
            budget: { type: 'number', description: 'Evidence mode: excerpt characters (default 6000, max 30000). fresh, multi and Exa options are ignored there.' },
            engines: { type: 'string', description: 'Comma-separated source ids, tried in order (see sources.status or search.recommend). Default: configured list.' },
            count: { type: 'number', description: 'Max results (1-20); default from settings (8 for platform).' },
            fresh: { type: 'boolean', description: 'Bypass the cache (classic and platform mode).' },
            multi: { type: 'boolean', description: 'Classic mode: query all listed engines in parallel and merge.' },
            exaType: { type: 'string', description: 'Exa mode: instant, fast, auto, deep-lite, deep, deep-reasoning.' },
            includeDomains: { type: 'string', description: 'Exa only: domain allowlist (comma-separated).' },
            excludeDomains: { type: 'string', description: 'Exa only: domain denylist (comma-separated).' },
            startPublishedDate: { type: 'string', description: 'Exa only: ISO published-date lower bound.' },
            endPublishedDate: { type: 'string', description: 'Exa only: ISO published-date upper bound.' },
            category: { type: 'string', description: 'Exa only: search category.' },
            platform: { type: 'string', description: 'Search one platform instead (' + PLATFORM_IDS.join(', ') + ', or a customPlatforms key). Each platform runs an ordered backend chain (standalone CLIs, OpenCLI, dsh-browser); logins are yours to do, see sources.status. With task/profile the platform is the evidence source; if it is unavailable or runs and fails that is an error (allowFallback=true searches the web engines instead).' },
            allowFallback: { type: 'boolean', description: 'Evidence mode with an explicit platform (or engines that are all platforms): if it is unavailable (no browser, login, CLI or token) or it runs and every one of them fails (login wall, captcha, drift, block, network, timeout), search the profile\'s web engines instead of failing; the pack notes say so. Not for an empty answer (that is an answer), not after a cancel, and only with the time left of the one overall deadline. Without it a failed platform is an error.' },
            url: { type: 'string', description: 'platform=rss only: the feed URL.' },
            entry: { type: 'string', description: 'An own platform (platforms.list) only: the search entry to run; omit when it has exactly one.' },
            authProfile: { type: 'string', description: 'platform only: domain-scoped dsh-browser auth profile.' },
            rulePack: { type: 'string', description: 'platform only: domain-scoped dsh-browser rule pack.' },
            loginScope: { type: 'array', items: { type: 'string' }, description: 'Login platforms only: the dsh-browser login profile ids (see sources.status) this search may use, e.g. ["work"]. Pass it on every call while the user wants that scope; profiles outside it are never used. The user\'s own scope in dsh-browser wins over yours.' },
        },
        output: {
            type: 'object', additionalProperties: false,
            properties: {
                ...EVIDENCE_OUTPUT_PROPERTIES,
                content: { type: 'string' },
                platform: { type: 'string' },
                loginSuggestions: { type: 'array', items: LOGIN_SUGGESTION_SCHEMA },
                sources: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { url: { type: 'string', required: true }, title: { type: 'string' }, snippet: { type: 'string' }, publishedAt: { type: 'string' }, rerankScore: { type: 'number' }, authority: { type: 'number' }, lowConfidence: { type: 'boolean' }, via: { type: 'string' }, confidence: { type: 'number' }, tag: { type: 'string' } } } },
                engine: { type: 'string', required: true },
                backend: { type: 'string' },
                enginesTried: { type: 'array', items: { type: 'string' } },
                fromCache: { type: 'boolean', required: true },
                fallbackNote: { type: 'string' },
            },
        },
        approval: 'none', mutating: false, concurrencySafe: true,
        // The evidence path reads pages and may score remotely: its own deadline (timeoutMs + 30 s, then a partial pack) must come before this ceiling.
        timeoutMs: config => config.timeoutMs + 60_000,
        examples: [
            { args: { query: 'node:sqlite busy timeout', task: 'how to set a busy timeout in node:sqlite', profile: 'docs_code' }, note: 'evidence pack' },
            { args: { query: '量子计算 最新进展', task: '了解量子计算的最新进展', profile: 'news_fact' }, note: 'evidence pack, Chinese' },
            { args: { query: 'rust async runtime', count: 5 }, note: 'plain source list' },
        ],
        async execute(args, ctx) {
            const cfg = ctx.dynamic();
            const registry = ctx.router.registry ?? defaultProviderRegistry;
            const evidenceFields = EVIDENCE_FIELDS.filter(key => args[key] !== undefined);
            if (args.loginScope !== undefined) {
                const problem = loginScopeProblem(args.loginScope);
                if (problem)
                    throw new ActionArgError(problem, 'Pass profile ids as listed by sources.status (at most ' + LOGIN_SCOPE_MAX + '), e.g. ["work"].');
            }
            const loginScope = loginScopeOf(args.loginScope);
            // Evidence mode: task or profile (any evidence field once a platform is named).
            const evidenceMode = Boolean(args.task || args.profile || (args.platform && evidenceFields.length));
            const runEvidence = async (query, extra) => {
                const out = await ctx.evidence().search({
                    query,
                    ...args.task ? { task: args.task } : {},
                    ...args.profile ? { profile: args.profile } : {},
                    ...args.needs ? { needs: args.needs } : {},
                    ...args.constraints ? { constraints: args.constraints } : {},
                    ...args.budget !== undefined ? { budget: args.budget } : {},
                    ...extra.engines ? { engines: extra.engines } : {},
                    ...extra.platform ? { platform: extra.platform } : {},
                    ...args.allowFallback !== undefined ? { allowFallback: args.allowFallback } : {},
                    ...loginScope ? { loginScope } : {},
                    count: Math.min(Math.max(args.count ?? cfg.searchMaxResults, 1), 20),
                    signal: ctx.signal,
                });
                const ignored = [args.fresh !== undefined && 'fresh', args.multi !== undefined && 'multi', EXA_FIELDS.some(key => args[key]) && 'exa options'].filter(Boolean);
                return { ...out, ...ignored.length ? { notes: [...out.notes, 'ignored in evidence mode: ' + ignored.join(', ')] } : {} };
            };
            if (args.allowFallback !== undefined && !evidenceMode)
                throw new ActionArgError('allowFallback only applies in evidence mode', 'Pass task or profile with it: it lets an unavailable platform fall back to the web engines.');
            if (args.platform) {
                // An own platform written a moment ago registers on the router's next sync; bring it up to date before the id is looked up.
                ctx.router.syncPlatforms?.();
                const provider = registry.resolve(args.platform);
                if (provider?.descriptor.kind !== 'platform')
                    throw new ActionArgError('unsupported platform: ' + args.platform, 'See sources.status or search.recommend for platform ids: ' + registry.platformIds().join(', '));
                if (args.engines)
                    throw new ActionArgError('platform cannot be combined with engines', 'platform already names the source; use one of them.');
                // An own platform takes its entry in the request's `url` slot and its login from its own AuthProfile, never from the call.
                const own = provider.descriptor.id.startsWith('own:') ? ownRuntimeOf(ctx.store).platforms.get(args.platform)?.platform : undefined;
                if (own) {
                    requireDirection(own);
                    const names = Object.keys(own.entries);
                    if (args.url !== undefined || args.authProfile !== undefined || args.rulePack !== undefined)
                        throw new ActionArgError(own.id + ' is an own platform: it uses its own login file; url, authProfile and rulePack do not apply', 'Pass entry to choose a search entry.');
                    if (args.entry !== undefined && !names.includes(args.entry))
                        throw new ActionArgError('own platform ' + own.id + ' has no entry "' + args.entry + '" (entries: ' + (names.join(', ') || 'none') + ')', 'platforms.guide ' + own.id + ' shows the entries.');
                    if (args.entry === undefined && names.length !== 1)
                        throw new ActionArgError(names.length ? 'entry is required: ' + own.id + ' has several (' + names.join(', ') + ')' : own.id + ' has no search entry yet', names.length ? 'Pass entry=<name>.' : 'Read platforms.guide ' + own.id + ', explore with read.fetch, write an entry with platforms.entry and check it with platforms.try.');
                }
                else if (args.entry !== undefined)
                    throw new ActionArgError('entry only applies to an own platform (platforms.list)');
                const request = { id: args.platform, ...own ? { url: args.entry ?? Object.keys(own.entries)[0] } : args.url ? { url: args.url } : {}, ...args.authProfile ? { authProfile: args.authProfile } : {}, ...args.rulePack ? { rulePack: args.rulePack } : {} };
                if (evidenceMode) {
                    // The platform is the explicit source set; the pipeline gates, reads the top pages and scores as for any other source.
                    const resolved = ctx.router.resolvePlatform(request, args.query ?? '');
                    const query = resolved.query || args.task || '';
                    if (!query)
                        throw new ActionArgError('query is required', 'Pass query or task.');
                    return runEvidence(query, { platform: { id: resolved.id, ...resolved.url ? { url: resolved.url } : {}, ...resolved.authProfile ? { authProfile: resolved.authProfile } : {}, ...resolved.rulePack ? { rulePack: resolved.rulePack } : {} } });
                }
                const result = await ctx.router.search({ query: args.query ?? '', count: args.count ?? 8, fresh: args.fresh ?? false, multi: false, signal: ctx.signal, platform: request, ...loginScope ? { loginScope } : {} });
                return { platform: args.platform, sources: result.sources, engine: result.engine, ...result.loginSuggestions?.length ? { loginSuggestions: result.loginSuggestions } : {}, ...result.backend ? { backend: result.backend } : {}, ...result.enginesTried ? { enginesTried: result.enginesTried } : {}, fromCache: result.fromCache, ...result.fallbackNote ? { fallbackNote: result.fallbackNote } : {} };
            }
            for (const key of ['url', 'authProfile', 'rulePack', 'entry'])
                if (args[key] !== undefined)
                    throw new ActionArgError(key + ' only applies together with platform');
            if (!args.query)
                throw new ActionArgError('query is required', 'Pass query, or platform=rss with url.');
            // Ids come from the provider registry: aliases and namespaced ids (ddg, builtin:ddg) are accepted, unknown ones list what exists.
            const engines = args.engines ? registry.validate(args.engines.split(',').map((s) => s.trim()).filter(Boolean)) : undefined;
            if (args.task || args.profile)
                return runEvidence(args.query, { ...engines ? { engines } : {} });
            const hasExa = EXA_FIELDS.some(key => args[key]);
            const result = await ctx.router.search({
                query: args.query,
                ...engines ? { engines } : {},
                count: args.count ?? cfg.searchMaxResults,
                fresh: args.fresh ?? false,
                multi: args.multi ?? cfg.parallelEngines,
                signal: ctx.signal,
                ...loginScope ? { loginScope } : {},
                ...hasExa ? { exa: {
                        ...args.exaType ? { type: args.exaType } : {},
                        ...args.includeDomains ? { includeDomains: args.includeDomains.split(',').map((s) => s.trim()).filter(Boolean) } : {},
                        ...args.excludeDomains ? { excludeDomains: args.excludeDomains.split(',').map((s) => s.trim()).filter(Boolean) } : {},
                        ...args.startPublishedDate ? { startPublishedDate: args.startPublishedDate } : {},
                        ...args.endPublishedDate ? { endPublishedDate: args.endPublishedDate } : {},
                        ...args.category ? { category: args.category } : {},
                    } } : {},
            });
            return {
                ...result.content ? { content: result.content } : {},
                ...result.loginSuggestions?.length ? { loginSuggestions: result.loginSuggestions } : {},
                sources: result.sources,
                engine: result.engine,
                enginesTried: result.enginesTried,
                fromCache: result.fromCache,
                ...result.fallbackNote ? { fallbackNote: result.fallbackNote } : {},
            };
        },
        // Login suggestions lead what the model reads, whatever the shape of the result (list, platform, evidence pack).
        render: value => withSuggestionsFirst(renderRun(value), value.loginSuggestions),
    },
    {
        name: 'search.recommend',
        group: 'search',
        summary: 'Recommend at most 3 sources for a task: ready ones first (each with its cost tier: anonymous, free-quota, paid), then free sources to set up, paid ones last, with what is missing. Makes no search requests.',
        notes: 'Use 1-2 of the picks; never fan out to every source. Each pick says how to call it (`use`). A source the user configured stays ready and keeps its rank; settings `sources.priority` / `disabled` apply.',
        params: {
            task: { type: 'string', description: 'Your goal in one sentence.' },
            query: { type: 'string', description: 'The search query, if any.' },
            profile: { type: 'string', description: 'docs_code, news_fact, academic, experience, compare or general (inferred if omitted).' },
            language: { type: 'string', description: 'zh or en (detected from task/query if omitted).' },
            platform: { type: 'string', description: 'A platform or source id you lean towards.' },
        },
        output: { type: 'object', additionalProperties: false, properties: RECOMMEND_PROPERTIES },
        approval: 'none', mutating: false, concurrencySafe: true,
        timeoutMs: () => 20_000,
        examples: [{ args: { task: '查找 Rust 异步运行时的官方文档', profile: 'docs_code' } }],
        async execute(args, ctx) {
            const profile = args.profile?.trim();
            if (profile && !PROFILES.includes(profile))
                throw new ActionArgError('profile must be one of ' + PROFILES.join(', '));
            const language = args.language?.trim().toLowerCase();
            if (language && language !== 'zh' && language !== 'en')
                throw new ActionArgError('language must be zh or en');
            const { router } = ctx;
            const cli = await detectDeps({ config: ctx.dynamic() });
            const availability = new Map(cli.map(value => [value.id, value.available]));
            const catalog = loadCatalog();
            const cfg = ctx.dynamic();
            const providerIds = [...new Set(catalog.entries.flatMap(e => (e.provider ? [e.provider] : [])))];
            const providers = typeof router.providerStatuses === 'function' ? await router.providerStatuses(providerIds) : new Map();
            const envNames = [...new Set(catalog.entries.flatMap(e => e.keyEnv ?? []))];
            const present = new Set();
            if (typeof router.resolveSecret === 'function')
                await Promise.all(envNames.map(async (n) => { if (await router.resolveSecret(n))
                    present.add(n); }));
            else
                for (const n of envNames)
                    if (process.env[n])
                        present.add(n);
            // The CLI credentials as the search resolves them (settings literal / custom ref / DSH credentials), under the names the tools read.
            if (typeof router.cliEnv === 'function')
                for (const n of Object.keys(await router.cliEnv()))
                    present.add(n);
            const routeOf = (id) => router.registry?.routeId(id) ?? id;
            return recommendSources({
                ...args.task?.trim() ? { task: args.task.trim() } : {}, ...args.query?.trim() ? { query: args.query.trim() } : {},
                ...profile ? { profile: profile } : {}, ...language ? { language: language } : {}, ...args.platform?.trim() ? { platform: args.platform.trim() } : {},
            }, { catalog, providers, cli: availability, browser: browserState(ctx.browser()).state === 'ready', hasEnv: n => present.has(n), hasConfig: n => typeof cfg[n] === 'string' ? cfg[n].trim().length > 0 : !!cfg[n], priority: (ctx.dynamic().sources?.priority ?? []).map(routeOf), disabled: (ctx.dynamic().sources?.disabled ?? []).map(routeOf) });
        },
        render: value => renderRecommendation(value),
    },
];
//# sourceMappingURL=search.js.map