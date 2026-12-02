/**
 * `platforms` group: own platforms (自有平台). A site the user can use and that needs a login (a company system, a self-hosted service, a
 * subscribed database). Each one carries what makes it different from a normal logged-in search: the rate that fits its environment, its
 * login rules and its own paths and search entries, written down by the agent as a guide (after asking the user for direction points).
 * Reads are free; every write stores a new version of the platform and asks like `rules.upsert`.
 * @module web-search-pro/actions/platforms
 */
import { ActionArgError, ActionUnavailableError } from "./types.js";
import { ownRuntimeOf } from "../own/runtime.js";
import { loginStateText, lineOf } from "../own/platforms.js";
import { awaitingDirection, DIRECTION_QUESTIONS, missingText, domainsOf, rateDecided, SECTION_IDS, SECTION_TITLES, uncoveredDomains } from "../own/model.js";
import { searchOwn, withSuggestionLines } from "../own/run.js";
const ID = { type: 'string', required: true, description: 'The platform id (lower case letters, digits, - and _; at most 32).' };
const ENTRY_NODE = { type: 'object', additionalProperties: false, properties: { name: { type: 'string', required: true }, kind: { type: 'string', required: true }, url: { type: 'string', required: true }, item: { type: 'string' }, items: { type: 'string' }, title: { type: 'string', required: true }, link: { type: 'string', required: true }, text: { type: 'string' } } };
const ROW_NODE = { type: 'object', additionalProperties: false, properties: { id: { type: 'string', required: true }, name: { type: 'string', required: true }, summary: { type: 'string', required: true }, login: { type: 'string', required: true }, rateDecided: { type: 'boolean', required: true }, awaitingDirection: { type: 'boolean', required: true }, entries: { type: 'array', required: true, items: { type: 'string' } }, version: { type: 'number', required: true }, line: { type: 'string', required: true } } };
const WRITE_OUTPUT = { type: 'object', additionalProperties: false, properties: { message: { type: 'string', required: true }, id: { type: 'string' }, version: { type: 'number' }, line: { type: 'string' } } };
const runtimeOf = (ctx) => ownRuntimeOf(ctx.store);
function rowOf(ctx, record) {
    const { platform } = record;
    const state = runtimeOf(ctx).platforms.state(platform.id);
    return { id: platform.id, name: platform.name, summary: platform.summary, login: loginStateText(platform, state), rateDecided: rateDecided(platform.rate), awaitingDirection: awaitingDirection(platform), entries: Object.keys(platform.entries), version: record.version, line: lineOf(platform, state) };
}
/** Ids a platform may not take: a built-in or registered source of any kind (aliases included), or a `customPlatforms` key. */
function reservedProblem(ctx, id) {
    if (Object.hasOwn(ctx.dynamic().customPlatforms ?? {}, id))
        return 'the id "' + id + '" is already a customPlatforms key in the settings';
    const adapter = ctx.router.registry?.resolve(id);
    if (adapter && !adapter.descriptor.id.startsWith('own:'))
        return 'the id "' + id + '" is already a source (' + adapter.descriptor.id + ')';
    return undefined;
}
/** A platform may only be bound to a login file that already covers all of its domains: which sites carry a login stays the user's decision. */
function checkAuth(ctx, authProfile, domains) {
    if (!authProfile)
        return;
    const browser = ctx.browser();
    if (typeof browser?.authProfileView !== 'function')
        throw new ActionUnavailableError('This dsh-browser cannot say which domains a login file covers (it has no authProfileView), so a platform cannot be bound to the login file "' + authProfile + '".', 'Update @anweat/dsh-browser (and ask the user to restart the host), then try again.');
    const view = browser.authProfileView(authProfile);
    if (!view)
        throw new ActionArgError('dsh-browser has no AuthProfile "' + authProfile + '"', 'The user declares login files in the dsh-browser settings (authProfiles); ask which one this platform should use.');
    const bad = uncoveredDomains(domains, view.allowedDomains);
    if (bad.length)
        throw new ActionArgError('The login file "' + authProfile + '" is not allowed on ' + bad.join(', ') + ' (it covers: ' + (view.allowedDomains.join(', ') || 'nothing') + ')', 'Which sites may carry a login is the user\'s decision in dsh-browser (allowedDomains); you cannot widen it. Use only the covered domains, or ask the user to change the login file.');
}
function entryView(name, entry) {
    return { name, kind: entry.kind, url: entry.url, ...entry.kind === 'html' ? { item: entry.item } : { items: entry.items }, title: entry.title, link: entry.link, ...entry.text ? { text: entry.text } : {} };
}
const rateText = (platform) => {
    const { concurrency, minGapMs, perMinute } = platform.rate;
    if (!rateDecided(platform.rate))
        return '未定（一次一个请求，不设间隔；遇到限流会自动退避）';
    return [concurrency !== undefined ? '同时 ' + concurrency + ' 个' : '同时 1 个', minGapMs !== undefined ? '最小间隔 ' + minGapMs + ' ms' : undefined, perMinute !== undefined ? '每分钟最多 ' + perMinute + ' 个' : undefined].filter(Boolean).join('，');
};
function renderGuide(value) {
    const v = value;
    const lines = [
        '自有平台 ' + v.id + ' — ' + v.name + '（版本 ' + v.version + '，' + v.updatedAt + '）',
        '简介：' + v.summary,
        '域名：' + v.domains.join(', ') + ' · 登录文件：' + (v.authProfile ?? '未绑定') + (v.loginUrl ? ' · 登录页：' + v.loginUrl : '') + ' · 登录状态：' + v.login,
        '限速：' + v.rate,
        ...v.awaitingDirection ? ['状态：等待方向要点：缺 ' + v.missingDirection + '。先问用户这四个问题（' + DIRECTION_QUESTIONS + '），结束这一轮，用户答复后用 platforms.direction 记下；在此之前不读它、不试跑、不搜索。'] : [],
    ];
    if (v.rateLimit)
        lines.push('最近一次限流：' + v.rateLimit.at + (v.rateLimit.status ? ' HTTP ' + v.rateLimit.status : '') + '，退避 ' + Math.round(v.rateLimit.backoffMs / 1000) + ' 秒（到 ' + v.rateLimit.until + '）。这个平台能承受的访问量要和用户商量，用 platforms.rate 定下来。');
    const rules = Object.entries(v.loginRules);
    lines.push('登录规则：' + (rules.length ? rules.map(([key, text]) => key + '=' + text).join(' · ') : '未设（platforms.login）'));
    lines.push('', '说明文件：');
    for (const section of v.sections)
        lines.push('## ' + section.title + ' (' + section.id + ')', section.text || '（空）');
    lines.push('', '入口：');
    if (!v.entries.length)
        lines.push('（还没有；用 platforms.entry 写，platforms.try 试跑）');
    for (const entry of v.entries)
        lines.push('- ' + entry.name + ' [' + entry.kind + '] ' + entry.url + ' · ' + (entry.kind === 'html' ? 'item=' + entry.item : 'items=' + entry.items) + ' title=' + entry.title + ' link=' + entry.link + (entry.text ? ' text=' + entry.text : ''));
    if (v.missing.length)
        lines.push('', '还没写的节：' + v.missing.join('、') + '。');
    lines.push('', '历史：' + v.history.map(h => 'v' + h.version + (h.note ? ' ' + h.note : '')).join(' ← '));
    return lines.join('\n');
}
const renderWrite = (value) => {
    const v = value;
    return v.message + (v.line ? '\n' + v.line : '');
};
const written = (ctx, message, record) => ({ message, id: record.platform.id, version: record.version, line: lineOf(record.platform, runtimeOf(ctx).platforms.state(record.platform.id)) });
export const PLATFORMS_ACTIONS = [
    {
        name: 'platforms.list',
        group: 'platforms',
        summary: 'List the own platforms (sites the user logs in to: company systems, self-hosted services): one line each with name, what it holds, login state, whether its rate is decided, and its search entries.',
        params: {},
        output: { type: 'object', additionalProperties: false, properties: { platforms: { type: 'array', required: true, items: ROW_NODE } } },
        approval: 'none', mutating: false, concurrencySafe: true,
        timeoutMs: () => 10_000,
        examples: [{ args: {} }],
        async execute(_args, ctx) { return { platforms: runtimeOf(ctx).platforms.list().map(record => rowOf(ctx, record)) }; },
        render(value) {
            const rows = value.platforms;
            return rows.length ? rows.map(row => row.line).join('\n') : 'No own platforms yet. platforms.create adds one; read references/platforms.md of the skill first (ask the user for direction points before exploring a site).';
        },
    },
    {
        name: 'platforms.guide',
        group: 'platforms',
        summary: 'The full guide of one own platform: direction points, paths, how to search, login rules, rate, notes, open questions, the search entries, and the recent rate-limit event. Read it before using or exploring the platform.',
        params: { id: ID },
        output: {
            type: 'object', additionalProperties: false,
            properties: {
                id: { type: 'string', required: true }, name: { type: 'string', required: true }, summary: { type: 'string', required: true }, version: { type: 'number', required: true }, updatedAt: { type: 'string', required: true },
                domains: { type: 'array', required: true, items: { type: 'string' } }, authProfile: { type: 'string' }, loginUrl: { type: 'string' }, login: { type: 'string', required: true },
                rate: { type: 'string', required: true }, rateDecided: { type: 'boolean', required: true }, awaitingDirection: { type: 'boolean', required: true }, missingDirection: { type: 'string', required: true },
                rateStrategy: { type: 'object', additionalProperties: false, properties: { concurrency: { type: 'number' }, minGapMs: { type: 'number' }, perMinute: { type: 'number' } } },
                loginRules: { type: 'object', additionalProperties: false, properties: { checkUrl: { type: 'string' }, loggedInMarker: { type: 'string' }, loggedOutMarker: { type: 'string' } } },
                sections: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { id: { type: 'string', required: true }, title: { type: 'string', required: true }, text: { type: 'string', required: true } } } },
                missing: { type: 'array', required: true, items: { type: 'string' } },
                entries: { type: 'array', required: true, items: ENTRY_NODE },
                rateLimit: { type: 'object', additionalProperties: false, properties: { at: { type: 'string', required: true }, status: { type: 'number' }, backoffMs: { type: 'number', required: true }, until: { type: 'string', required: true }, detail: { type: 'string' } } },
                history: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { version: { type: 'number', required: true }, at: { type: 'string', required: true }, note: { type: 'string' } } } },
            },
        },
        approval: 'none', mutating: false, concurrencySafe: true,
        timeoutMs: () => 10_000,
        examples: [{ args: { id: 'wiki' } }],
        async execute(args, ctx) {
            const runtime = runtimeOf(ctx);
            const record = runtime.platforms.require(args.id);
            const { platform } = record;
            const state = runtime.platforms.state(platform.id);
            const sections = SECTION_IDS.map(id => ({ id, title: SECTION_TITLES[id], text: platform.guide[id] ?? '' }));
            return {
                id: platform.id, name: platform.name, summary: platform.summary, version: record.version, updatedAt: record.updatedAt, domains: platform.domains,
                ...platform.authProfile ? { authProfile: platform.authProfile } : {}, ...platform.loginUrl ? { loginUrl: platform.loginUrl } : {},
                login: loginStateText(platform, state), rate: rateText(platform), rateDecided: rateDecided(platform.rate), awaitingDirection: awaitingDirection(platform), missingDirection: missingText(platform), rateStrategy: platform.rate, loginRules: platform.login,
                sections, missing: sections.filter(section => !section.text).map(section => section.title),
                entries: Object.entries(platform.entries).map(([name, entry]) => entryView(name, entry)),
                ...state.rateLimit ? { rateLimit: state.rateLimit } : {},
                history: runtime.platforms.history(platform.id),
            };
        },
        render: renderGuide,
    },
    {
        name: 'platforms.try',
        group: 'platforms',
        summary: 'Run one search entry of an own platform once; reports the row count and only the first row\'s title and link. For checking an entry you just wrote. Follows the platform\'s rate.',
        params: {
            id: ID,
            entry: { type: 'string', description: 'The entry name; omit when the platform has exactly one.' },
            query: { type: 'string', required: true, description: 'The query to substitute for {query}.' },
        },
        output: { type: 'object', additionalProperties: false, properties: { id: { type: 'string', required: true }, entry: { type: 'string', required: true }, count: { type: 'number', required: true }, first: { type: 'object', additionalProperties: false, properties: { title: { type: 'string' }, url: { type: 'string', required: true } } }, tookMs: { type: 'number', required: true } } },
        approval: 'none', mutating: false, concurrencySafe: true,
        timeoutMs: config => config.timeoutMs + 60_000,
        errors: ['ACTION_FAILED'],
        examples: [{ args: { id: 'wiki', entry: 'pages', query: 'onboarding' } }],
        async execute(args, ctx) {
            const runtime = runtimeOf(ctx);
            const record = runtime.platforms.require(args.id);
            const startedAt = Date.now();
            try {
                const { rows, entry } = await searchOwn({ runtime, browser: ctx.browser() }, record.platform.id, args.entry, args.query, 5, ctx.signal);
                const first = rows[0];
                return { id: record.platform.id, entry, count: rows.length, ...first ? { first: { ...first.title ? { title: first.title } : {}, url: first.url } } : {}, tookMs: Date.now() - startedAt };
            }
            catch (error) {
                throw withSuggestionLines(error);
            }
        },
        render(value) {
            const v = value;
            return v.id + '/' + v.entry + ': ' + v.count + ' row(s)' + (v.first ? '\nfirst: ' + (v.first.title ?? '') + ' — ' + v.first.url : '');
        },
    },
    {
        name: 'platforms.create',
        group: 'platforms',
        summary: 'Add an own platform (a site the user logs in to). Ask the user the four direction questions BEFORE exploring it (what to find, which spaces/paths matter, login quirks, how much traffic), then record their answers with platforms.direction. domains must be covered by the login file (authProfile) the user declared in dsh-browser.',
        notes: 'The id may not be a built-in source or a customPlatforms key. A platform without authProfile is read like a normal site (still under its rate).',
        params: {
            id: ID,
            name: { type: 'string', required: true, description: 'Display name, one line.' },
            summary: { type: 'string', required: true, description: 'One line: what the platform is and what it holds.' },
            domains: { type: 'array', required: true, items: { type: 'string' }, description: 'Host names that belong to the platform, e.g. ["wiki.corp"]; subdomains are included.' },
            authProfile: { type: 'string', description: 'The id of the dsh-browser AuthProfile (login file) to use; it must already allow every domain.' },
            loginUrl: { type: 'string', description: 'Where the user logs in (it may be on another domain, e.g. SSO). Used for the login suggestion.' },
        },
        output: WRITE_OUTPUT,
        approval: 'local-write', mutating: true, concurrencySafe: false,
        timeoutMs: () => 10_000,
        examples: [{ args: { id: 'wiki', name: '公司 Wiki', summary: '内部文档与项目空间', domains: ['wiki.corp'], authProfile: 'corp', loginUrl: 'https://sso.corp/login' } }],
        async execute(args, ctx) {
            const reserved = reservedProblem(ctx, String(args.id).trim());
            if (reserved)
                throw new ActionArgError(reserved, 'Pick another id for the platform.');
            checkAuth(ctx, args.authProfile?.trim() || undefined, domainsOf(args.domains));
            const record = runtimeOf(ctx).platforms.create(args);
            ctx.router.syncPlatforms?.();
            return written(ctx, 'Created own platform ' + record.platform.id + ' (version ' + record.version + '). NEXT: ask the user these four questions now and end this turn: (1) what to find there; (2) which spaces or paths matter; (3) anything special about logging in; (4) how much traffic the environment tolerates. The site is not read (read.fetch, read.snapshot, platforms.try, search.run) until platforms.direction records the user\'s answers to all four. Do not answer them yourself; a first message that only says what to find is not enough. Only when the user has answered all four (in this or an earlier message) record them with platforms.direction id=' + record.platform.id + ' and go on.', record);
        },
        render: renderWrite,
    },
    {
        name: 'platforms.update',
        group: 'platforms',
        summary: 'Change an own platform\'s name, summary, domains, login file or login page (an empty authProfile / loginUrl clears it). A login file must cover every domain.',
        params: {
            id: ID,
            name: { type: 'string' }, summary: { type: 'string' },
            domains: { type: 'array', items: { type: 'string' }, description: 'The whole new list of host names.' },
            authProfile: { type: 'string', description: 'The dsh-browser AuthProfile id; "" clears it.' },
            loginUrl: { type: 'string', description: 'The login page; "" clears it.' },
        },
        output: WRITE_OUTPUT,
        approval: 'local-write', mutating: true, concurrencySafe: false,
        timeoutMs: () => 10_000,
        examples: [{ args: { id: 'wiki', loginUrl: 'https://sso.corp/login' } }],
        async execute(args, ctx) {
            const platforms = runtimeOf(ctx).platforms;
            const current = platforms.require(args.id).platform;
            const { id, ...edit } = args;
            if (!Object.keys(edit).length)
                throw new ActionArgError('give at least one field to change');
            if (edit.authProfile !== undefined || edit.domains !== undefined) {
                const domains = edit.domains !== undefined ? domainsOf(edit.domains) : current.domains;
                checkAuth(ctx, edit.authProfile !== undefined ? edit.authProfile.trim() || undefined : current.authProfile, domains);
            }
            const record = platforms.update(id, edit);
            ctx.router.syncPlatforms?.();
            return written(ctx, 'Updated ' + id + ' (version ' + record.version + ').', record);
        },
        render: renderWrite,
    },
    {
        name: 'platforms.note',
        group: 'platforms',
        summary: 'Write one section of the guide: direction (方向要点, what the user said), paths (路径), search (搜索方法), login (登录规则), rate (限速), notes (注意事项), open (待确认). Replace it or append a paragraph. Keep each to what helps the next use.',
        params: {
            id: ID,
            section: { type: 'string', required: true, enum: [...SECTION_IDS], description: 'paths, search, login, rate, notes or open. direction is refused here: it is written only by platforms.direction.' },
            text: { type: 'string', required: true, description: 'The text (a section holds up to 8000 characters, the guide 32000). Empty with mode=replace clears the section.' },
            mode: { type: 'string', required: true, enum: ['replace', 'append'] },
        },
        output: WRITE_OUTPUT,
        approval: 'local-write', mutating: true, concurrencySafe: false,
        timeoutMs: () => 10_000,
        examples: [{ args: { id: 'wiki', section: 'direction', text: '要找：项目设计文档；重点空间 ENG、OPS；每分钟别超过 30 次。', mode: 'replace' } }],
        async execute(args, ctx) {
            const record = runtimeOf(ctx).platforms.note(args.id, args.section, args.text, args.mode);
            return written(ctx, 'Saved section ' + args.section + ' of ' + record.platform.id + ' (version ' + record.version + ').', record);
        },
        render: renderWrite,
    },
    {
        name: 'platforms.direction',
        group: 'platforms',
        summary: 'Record the USER\'s answers to the four direction questions of an own platform: what to find there, which spaces/paths matter, anything special about logging in, how much traffic the environment tolerates. The platform stays closed (no read, try or search) until all four are recorded. Ask the user first and end the turn; never answer for them.',
        notes: 'Calling it again replaces the answers (a new version). If the user says they do not know a point, write that ("用户：不清楚"), but only after asking.',
        params: {
            id: ID,
            find: { type: 'string', required: true, description: 'The USER\'s answer: what to find on this platform (up to 2000 characters).' },
            paths: { type: 'string', required: true, description: 'The USER\'s answer: which spaces or paths matter.' },
            login: { type: 'string', required: true, description: 'The USER\'s answer: anything special about logging in (SSO, a page that shows the login, how long it lasts).' },
            traffic: { type: 'string', required: true, description: 'The USER\'s answer: how much traffic the environment tolerates.' },
        },
        output: WRITE_OUTPUT,
        approval: 'local-write', mutating: true, concurrencySafe: false,
        timeoutMs: () => 10_000,
        examples: [{ args: { id: 'wiki', find: '部署和发布相关的文档', paths: '空间 ENG 和 OPS', login: '走 SSO，登录一次能保持一天', traffic: '每分钟不超过 30 次' } }],
        async execute(args, ctx) {
            const { id, ...points } = args;
            const record = runtimeOf(ctx).platforms.direction(id, points);
            return written(ctx, 'Recorded the four direction points of ' + id + ' (version ' + record.version + '); the site can be explored now. The traffic answer does not set the rate by itself: discuss it with the user and set it with platforms.rate before heavy exploration. With no rate set the default is one request at a time.', record);
        },
        render: renderWrite,
    },
    {
        name: 'platforms.entry',
        group: 'platforms',
        summary: 'Add or replace a named search entry, or remove one (remove:true). html: the URL template with {query} and CSS selectors item / title / link (text optional). json: the interface URL and dot paths items (the array; $ = the root) and title / link (text) inside one item. URLs must be on the platform domains. Test it with platforms.try.',
        params: {
            id: ID,
            name: { type: 'string', required: true, description: 'The entry name (lower case letters, digits, - and _).' },
            kind: { type: 'string', enum: ['html', 'json'], description: 'html (a rendered search page) or json (an interface). Required unless remove.' },
            url: { type: 'string', description: 'URL template; {query} is replaced with the URL-encoded query.' },
            item: { type: 'string', description: 'html: CSS selector of one result row.' },
            items: { type: 'string', description: 'json: dot path of the result array, e.g. data.items (or $).' },
            title: { type: 'string', description: 'html: selector inside a row; json: dot path inside an item.' },
            link: { type: 'string', description: 'html: selector of the link inside a row; json: dot path of the URL (relative URLs are resolved against the request URL).' },
            text: { type: 'string', description: 'Optional snippet: html selector / json dot path.' },
            remove: { type: 'boolean', description: 'Remove this entry instead.' },
        },
        output: WRITE_OUTPUT,
        approval: 'local-write', mutating: true, concurrencySafe: false,
        timeoutMs: () => 10_000,
        examples: [
            { args: { id: 'wiki', name: 'pages', kind: 'html', url: 'https://wiki.corp/search?q={query}', item: '.result', title: '.result h3', link: '.result a' }, note: 'html entry' },
            { args: { id: 'wiki', name: 'api', kind: 'json', url: 'https://wiki.corp/api/search?q={query}', items: 'data.items', title: 'title', link: 'url' }, note: 'json entry' },
        ],
        async execute(args, ctx) {
            const platforms = runtimeOf(ctx).platforms;
            if (args.remove === true) {
                const record = platforms.removeEntry(args.id, args.name);
                return written(ctx, 'Removed entry ' + args.name + ' of ' + args.id + ' (version ' + record.version + ').', record);
            }
            const { id, name, remove: _remove, ...input } = args;
            const record = platforms.entry(id, name, input);
            return written(ctx, 'Saved entry ' + name + ' of ' + id + ' (version ' + record.version + '). Try it: platforms.try.', record);
        },
        render: renderWrite,
    },
    {
        name: 'platforms.rate',
        group: 'platforms',
        summary: 'Set the request rate of an own platform (wsp enforces it for searches and reads). Unset = one request at a time, no gap. Settle it with the user first: how much traffic the environment tolerates. Only the fields you pass change.',
        params: {
            id: ID,
            concurrency: { type: 'number', description: 'Requests in flight at once (1-16).' },
            minGapMs: { type: 'number', description: 'Least gap between the starts of two requests, in ms (0-3600000).' },
            perMinute: { type: 'number', description: 'Most requests started in any 60 seconds (1-6000).' },
        },
        output: WRITE_OUTPUT,
        approval: 'local-write', mutating: true, concurrencySafe: false,
        timeoutMs: () => 10_000,
        examples: [{ args: { id: 'wiki', concurrency: 2, minGapMs: 500, perMinute: 60 } }],
        async execute(args, ctx) {
            const { id, ...input } = args;
            const record = runtimeOf(ctx).platforms.rate(id, input);
            return written(ctx, 'Rate of ' + id + ': ' + rateText(record.platform) + ' (version ' + record.version + '). Record the reasoning in the guide: platforms.note section=rate.', record);
        },
        render: renderWrite,
    },
    {
        name: 'platforms.login',
        group: 'platforms',
        summary: 'Set the login rules of an own platform: a page on the platform domains that shows whether the login holds (checkUrl) and the text that says logged in or logged out. They are used only when a result looks wrong (no rows, a login-wall page).',
        params: {
            id: ID,
            checkUrl: { type: 'string', description: 'A page on the platform domains that differs between logged in and out.' },
            loggedInMarker: { type: 'string', description: 'Text present on checkUrl when logged in.' },
            loggedOutMarker: { type: 'string', description: 'Text present on checkUrl (or on a page) when logged out.' },
        },
        output: WRITE_OUTPUT,
        approval: 'local-write', mutating: true, concurrencySafe: false,
        timeoutMs: () => 10_000,
        examples: [{ args: { id: 'wiki', checkUrl: 'https://wiki.corp/profile', loggedInMarker: '退出登录', loggedOutMarker: '统一身份认证' } }],
        async execute(args, ctx) {
            const { id, ...input } = args;
            const record = runtimeOf(ctx).platforms.login(id, input);
            return written(ctx, 'Saved the login rules of ' + id + ' (version ' + record.version + ').', record);
        },
        render: renderWrite,
    },
    {
        name: 'platforms.revert',
        group: 'platforms',
        summary: 'Go back to an earlier version of an own platform (platforms.guide lists the versions): stored as a new version that copies the old one.',
        params: { id: ID, version: { type: 'number', required: true, description: 'The version number to copy.' } },
        output: WRITE_OUTPUT,
        approval: 'local-write', mutating: true, concurrencySafe: false,
        timeoutMs: () => 10_000,
        examples: [{ args: { id: 'wiki', version: 3 } }],
        async execute(args, ctx) {
            const record = runtimeOf(ctx).platforms.revert(args.id, args.version);
            ctx.router.syncPlatforms?.();
            return written(ctx, 'Reverted ' + args.id + ' to version ' + args.version + ' (now version ' + record.version + ').', record);
        },
        render: renderWrite,
    },
    {
        name: 'platforms.remove',
        group: 'platforms',
        summary: 'Delete an own platform with its guide, history and run-time state. The login file itself is not touched.',
        params: { id: ID },
        output: { type: 'object', additionalProperties: false, properties: { message: { type: 'string', required: true } } },
        approval: 'local-write', mutating: true, concurrencySafe: false,
        timeoutMs: () => 10_000,
        examples: [{ args: { id: 'wiki' } }],
        async execute(args, ctx) {
            const removed = runtimeOf(ctx).platforms.remove(args.id);
            ctx.router.syncPlatforms?.();
            return { message: removed ? 'Removed own platform ' + args.id : 'No own platform ' + args.id };
        },
        render: value => value.message,
    },
];
//# sourceMappingURL=platforms.js.map