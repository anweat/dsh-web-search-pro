# Own platforms: sites the user logs in to

An **own platform** is a site the user can use and that needs a login: a company system, a self-hosted service, a subscribed database. It may be on the public internet or inside a network; that does not matter. Three things set it apart from a normal logged-in search: (1) its **rate** is a strategy fitted to its environment, not a default; (2) it may have **special login rules** (SSO on another domain, a page that shows whether you are still logged in); (3) it has **specified paths**, and the search entry is often not a plain `?q=` URL.

Each platform has a **guide** that you write, step by step: sections `direction` (方向要点), `paths` (路径), `search` (搜索方法), `login` (登录规则), `rate` (限速), `notes` (注意事项), `open` (待确认), plus named search **entries** and the rate and login rules. Every write stores a new version (`platforms.revert` goes back).

## Using a platform that exists

`platforms.list` (also shown in `web_index`) gives one line each. Then read the guide before anything else:

```json call
{"action":"platforms.guide","args":{"id":"wiki"}}
```

- Search with an entry: `search.run` with `platform:"wiki"` and `entry` (omit `entry` when there is exactly one). It is an ordinary platform search: list mode, or evidence mode with `task`.
- Read pages with `read.fetch`; build URLs from the paths in the guide. A URL on the platform's domains is read by the browser with the platform's login file and under its rate. Other URLs are unchanged.
- The platform never searches faster than its rate. A `限流` answer backs it off (30 s, doubling, at most 5 min) and is shown in the guide. **Do not raise the rate yourself**: talk to the user and use `platforms.rate`.
- A page that is itself a login page (the platform's `loginUrl`, or a path like `/login`, `/sso`) is returned as it is with a short note: a login wall there does not mean the login file expired.
- **Login**: a result that begins with `建议登录：` means the login file no longer works. Give the user that line (page and save command) as it is; they log in again. Do not try to log in yourself.
- When you find a new path, or an entry stops working, **update the guide** (`platforms.note`, `platforms.entry`). Put questions you could not settle in `open`.

## Adding a platform: the flow

1. **Ask the four questions first. This is enforced.** Until the user's answers to all four are recorded, the platform is *awaiting direction* (`等待方向要点：缺 …`): `read.fetch` / `read.snapshot` of its domains, `platforms.try` and `search.run platform=<id>` are refused before any request (error `PLATFORM_NEEDS_DIRECTION`). Ask the user, then **end the turn and wait**:
   1. what to find there;
   2. which spaces or paths matter;
   3. anything special about logging in;
   4. how much traffic the environment tolerates.

   A first message that only says what to find does not answer the other three. Never answer for the user, and never fill a point with an assumption. If the user says they do not know a point, write "用户：不清楚", but only after asking. Ask which login file (AuthProfile in dsh-browser) covers the site; its allowed domains decide where a login may be sent, and you cannot widen them.
2. `platforms.create` may come before or after you ask. Only when the user has answered all four (in this or an earlier message), record their answers and go on.

```json call
{"action":"platforms.create","args":{"id":"wiki","name":"Company wiki","summary":"Internal design docs and project spaces","domains":["wiki.corp"],"authProfile":"corp","loginUrl":"https://sso.corp/login"}}
```

```json call
{"action":"platforms.direction","args":{"id":"wiki","find":"Design docs about deployment and release","paths":"Spaces ENG and OPS","login":"SSO; one login lasts a day","traffic":"No more than 30 requests a minute"}}
```

`platforms.direction` writes the 方向要点 section. It does not set the rate: discuss the traffic answer with the user and set it with `platforms.rate` before heavy exploration (unset = one request at a time).

3. **Explore with `read.fetch`.** Note what you learn as you go: `paths` (what lives where, URL patterns) and `search` (how searching works: a search page, an API, filters).
4. **Write entries and test them.** `html`: a URL template with `{query}` and CSS selectors for a result row, its title and its link. `json`: an interface URL and dot paths (`items` is the array, `$` is the root; `title` and `link` are inside one item). Entry URLs must be on the platform's domains.

```json call
{"action":"platforms.entry","args":{"id":"wiki","name":"pages","kind":"html","url":"https://wiki.corp/search?q={query}","item":".search-result","title":".search-result h3","link":".search-result a"}}
```

```json call
{"action":"platforms.entry","args":{"id":"wiki","name":"api","kind":"json","url":"https://wiki.corp/api/search?q={query}","items":"data.items","title":"title","link":"url"}}
```

```json call
{"action":"platforms.try","args":{"id":"wiki","entry":"pages","query":"onboarding"}}
```

`platforms.try` returns the row count and the first row's title and link only. 0 rows with a login problem is reported as `建议登录`, not as "no results".

5. **Open questions** (a path you are unsure of, a login quirk, a possible limit) go into `open`; ask the user, then move the answer to its section and clear the question.
6. **Rate: only after talking to the user.** Unset means one request at a time with no gap. Ask what the environment tolerates, then set it and record why in `rate`.

```json call
{"action":"platforms.rate","args":{"id":"wiki","concurrency":2,"minGapMs":500,"perMinute":60}}
```

7. **Login rules (optional).** If a page differs between logged in and out, give `platforms.login` a `checkUrl` on the platform's domains and a marker text. It is opened only when a search or read looks wrong (no rows, a login-wall page).
8. **Every later use: refine.** Fix a broken entry, add the path you just found, shorten what became stale. Sections hold up to 8000 characters (the guide 32000): keep facts that help the next use, not a log.

## Limits and errors

- `platforms.create` / `update` refuse a domain the login file does not cover, and an id that is a built-in source or a `customPlatforms` key.
- `search.run platform=<id>` without a usable `entry` fails with the entry names; a platform with no entry yet is explored with `read.fetch`.
- A `json` entry needs the page to show raw JSON as text; if the reply is HTML, the error says what it began with.
- Writes ask the user like `rules.upsert` (unless the automation mode allows them). Results of own platforms are never replayed from the cache.
