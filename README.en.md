# dsh-web-search-pro

English | [中文](./README.md)

An enhanced web search plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH): multi-engine search, platform search, a persistent cache and evidence packs, with only two tools resident in the model's context.

> The detailed guides linked below are written in Chinese. This page covers install, first use and the everyday settings in English.

- **Evidence-pack mode**: give `search.run` a one-sentence task and it returns scored excerpts plus the gaps that remain, instead of a result list. It uses far less context.
- **Multi-engine plus platform sources**: web engines (ddg, bing, Exa, Jina ...) and platforms (GitHub, Bilibili, YouTube, Xiaohongshu, Zhihu, Reddit, X, RSS ...) share one probing, cooldown, fallback and history path. DeepSeek Search / Fetch is the "common" source (billed per request).
- **You do the logging in**: platforms that need a login go opencli-first (your everyday Chrome's session). The plugin has no login window and never reads cookies.
- **Two resident tools**: `web_index` (catalog) then `web_call` (execute). 27 actions are disclosed on demand, about 800 characters resident.
- **Persistence**: SQLite plus in-memory LRU cache, query history, re-importable per-site extraction rules.
- **Visual settings**: one settings card for search order, keys, custom CLIs and the scoring model. Changes an agent makes appear as an overlay you can adopt or revert with one click.

## Compatibility

| Item | Range |
|---|---|
| dsh-web-search-pro | `0.3.2` |
| DSH host (`engines.dsh`, the same range as the dsh peers) | `>=0.2.0-rc.2 <0.2.1-0 \|\| >=0.2.1-rc.2 <0.2.2-0 \|\| >=0.2.2-rc.1 <0.2.3-0 \|\| >=0.3.0-rc.1 <0.3.1-0 \|\| >=0.4.0-rc.1 <0.4.1-0`; verified on `0.2.0-rc.2`, `0.2.1-rc.3`, `0.2.1-rc.4`, `0.2.1-rc.5`, `0.2.2-rc.1`, `0.2.2-rc.5`, `0.3.0-rc.1`, `0.4.0-rc.1` |
| cordis (peer) | `~4.0.4 \|\| ~4.1.0 \|\| ~4.2.0 \|\| ~4.3.0` (0.2.2-line hosts ship 4.1.x, 0.3.0-line hosts 4.2.x, 0.4.0-line hosts 4.3.x) |
| Optional companion `@anweat/dsh-browser` | `^0.2.0 \|\| ^0.3.0 \|\| ^0.4.0` (on 0.2.1-line hosts it must be `0.2.2` or later; on 0.2.2-line hosts use `0.2.3` or later; on 0.3.0-line hosts use a release that declares DSH 0.3.0 support; on 0.4.0-line hosts use a release that declares DSH 0.4.0 support) |
| DSH 0.1.x hosts or dsh-browser 0.1.x | Stay on `dsh-web-search-pro@0.1.15`; it is no longer updated |

**Settings card channel on the 0.2.2 line**: the host's `connection.rpc.handle()` throws for external plugins under cordis 4.1 (root cause: the host's `dsh-client-connection` `register()` reads `owner.webServer`, and cordis 4.1 checks `inject` at the service's definition site). The plugin calls `handle` through a derived context that owns `webServer` (`ctx.extend({ webServer: ctx.get('webServer') })`): public Context API only, no private host method, the same code on all three host lines (0.2.0-rc.2, 0.2.1-rc.5, 0.2.2-rc.1). The approach comes from [anweat/dsh-browser#49](https://github.com/anweat/dsh-browser/issues/49) (@shuaigekda). If mounting fails the plugin prints one console warning and keeps running (live status, agent-edits panel and CLI dry-run unavailable). See the [CHANGELOG](./CHANGELOG.md) and the [validation record](docs/validation/2026-11-05-dsh-0.2.2.md) (Chinese).

The compatibility table of earlier versions is in the [CHANGELOG](./CHANGELOG.md#兼容与发布通道历史); how the peer range is written is explained in [Compatibility](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/compatibility.md) (Chinese).

## Installation

**DSH CLI** (restart the profile afterwards):

```bash
# Search only:
dsh plugin --profile web add dsh-web-search-pro@0.3.2
# Plus rendered pages / browser platforms: install the optional browser plugin together (both must be direct dependencies of the profile)
dsh plugin --profile web add @anweat/dsh-browser dsh-web-search-pro@0.3.2
dsh --profile web
```

**DSH Desktop**: Desktop manages its profile itself and the CLI cannot operate it. Open the **Plugins** page, click **Add plugin**, enter the package name (a version may be appended, for example `dsh-web-search-pro@0.3.2`, the same text as after `add` above), then Install. The dialog also lets you pick a **Registry**. Upgrading a non-official plugin means uninstalling and reinstalling it. Mirrors such as npmmirror can lag the official registry by minutes to hours; if a new version cannot be installed, switch the Registry to `https://registry.npmjs.org`.

**Plugin market (DSH 0.3.0 and later, experimental)**: open **Plugins** → **Experimental plugins** → **Custom plugin indexes** and turn on its switch; on the **Discover** tab that appears on the Plugins page, click **Add index source** and enter `git+https://github.com/anweat/dsh-web-search-pro.git?path=market%2Findex.json` (this repository's `market/index.json`; it lists this plugin and `@anweat/dsh-browser`, versions come from npm and each carries `engines.dsh`, which the host uses to judge compatibility). The host reads the file from GitHub (`raw.githubusercontent.com`) and needs access to GitHub. How the index is generated: [market/README.md](./market/README.md) (Chinese).

**Local directory / tarball (development)**: `dsh plugin --profile web add ../dsh-browser ./dsh-web-search-pro`.

More (first-install notes and troubleshooting) in [Install and first use](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/install.md) (Chinese); upgrading is covered in the [CHANGELOG](./CHANGELOG.md#从旧版本升级).

## First use

- **Settings card**: from DSH 0.3.0 under `Plugins -> Installed plugins -> Web Search Pro` (the "Installed" tab once the plugin market is on; the plugin's detail page, below its README); on DSH 0.2.x under `Settings -> Plugins -> Plugin config -> Web Search Pro`. The status summary at the top shows the default engine chain in the order it is actually tried, how many sources have a key, whether DeepSeek is ready (and whether its credential comes from DSH or from the plugin's own key), and pending restarts; on 0.3.0 it also carries a "live" mark, and a progress bar while a dependency installs.
- **Check the backends**: have the model call `web_call` with `sources.status`; the readiness of every source and platform, and why a backend was skipped, are listed there.
- **Sources and keys**: web search and the evidence pipeline work right after install (ddg / bing need no key). Once a DeepSeek credential is ready the default search leads with DeepSeek Search, which is **billed per request**. From DSH 0.3.0 the host's own DeepSeek authorization comes first (`ctx.deepseekAuth`: the API key or a DeepSeek account sign-in, either works), then the plugin's own key (the card's key field, a credentials reference or `DEEPSEEK_API_KEY`); 0.2.x hosts only have the latter, and `sources.status` says which one is used; put `deepseek` under `sources.disabled` to opt out. Exa, Jina, Bocha, GitHub and other keys are entered in the card's "Sources" group (stored in DSH Credentials and never read back).
- **Defaults out of the box:** Jev is off by default (`evidence.jevMode: off`; evidence scoring uses the local rules and no model is called, no model key is needed); Bocha is used only when you configure a key. **Exception:** DeepSeek Search (the common, 常用, source; billed per request) leads the default order as soon as a DeepSeek credential resolves (on DSH 0.3.0 the host's sign-in or key; otherwise the settings key field, DSH credential `DEEPSEEK_API_KEY`, or the process environment); put `deepseek` under `sources.disabled` or write your own `engines` list to opt out.
- **Optional dependencies**: the browser plugin `@anweat/dsh-browser` (`read.snapshot`, `read.fetch mode=playwright`, search-page platforms; an installed Chrome / Edge is used directly, no Chromium download); `npm i -g @jackwener/opencli@2` (1.8 and 2.x are supported, a 3.x is reported incompatible; install one copy only, the browser plugin and this plugin share it) plus its Browser Bridge extension (Xiaohongshu / Zhihu / Reddit / X / Weibo / Tieba / Douyin, using your everyday Chrome's login, see [Platform login](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/platform-login.md)); CLIs such as bili, yt-dlp and gh are detected by `sources.deps`.

## Quick examples

The model calls `web_call({action, args})`. An evidence pack (pass `task` or `profile`):

```json
{"action":"search.run","args":{"query":"node:sqlite busy timeout","task":"how to set a busy timeout in node:sqlite","profile":"docs_code"}}
```

Search one platform (login platforms use the opencli-first backend chain):

```json
{"action":"search.run","args":{"query":"机械键盘 轴体 推荐","task":"了解知乎上对机械键盘轴体的真实经验","profile":"experience","platform":"zhihu"}}
```

Read a page with `read.fetch` (pass `offset` to continue a long page); ask `search.recommend` when you do not know which source to use. More in [Search and evidence](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/search-and-evidence.md) (Chinese).

## Tools and actions

Only two tools are resident: `web_index({group?, action?, query?})`, a progressive-disclosure catalog, and `web_call({action, args})`, which runs an action and returns a uniform envelope. Usage guidance ships in the skill `dsh-web-search-pro`.

| Group | Actions | Purpose |
|---|---|---|
| `search` | `run` `recommend` | Multi-engine / platform search and evidence packs; recommend at most 3 sources for a task |
| `read` | `fetch` `contents` `snapshot` | Readable fetch with continuation; Exa batch contents; browser snapshot |
| `history` | `list` `replay` `expand` `export` `delete` | List, replay, expand evidence blocks, export and delete query history |
| `sources` | `status` `deps` `install` | Backend probing and diagnostics; external dependency check and install |
| `rules` | `list` `upsert` `remove` `import` `export` | Per-site extraction rules |
| `cache` | `clear` `stats` | Cache cleanup and statistics |
| `config` | `inspect` `set_order` `set_confidence` `upsert_cli` `remove_cli` `reset` `export` | Agent overlay: adjust search order, confidence and custom CLIs at runtime |

Full parameters, approval rules, output budgets and the old tool mapping are in [Tools and actions](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/tools-and-actions.md) (Chinese).

## Common settings

Set them under `web-search-pro:` in `$DSH_HOME/settings.yaml`, or use the settings card. Almost all are hot-reloaded.

| Key | Default | Meaning |
|---|---|---|
| `engines` | `[ddg, bing, exa, seam, jina]` | Fallback order of general search |
| `sources.priority` / `sources.disabled` | empty | Source ids to move first / never use (for example `disabled: [deepseek]`) |
| `searchMaxResults` | `8` | Default number of results of a plain search |
| `evidence.jevMode` | `off` | Bocha Jev scoring: `off` \| `shadow` \| `control` \| `hybrid` (paid, not called by default) |
| `evidence.sourcePolicy` | `default` | `anonymous-only` = automatic planning never uses a source that needs a key, account or login |
| `deepseekFetch` | `false` | `true` = `read.fetch` may use the DeepSeek Fetch API (billed per request) |
| `fetchDefaultChars` | `20000` | Default characters returned by `read.fetch` |
| `toolSurface` | `indexed` | `flat` = one tool per action (for comparison and debugging only); **restart required** |
| `registerProvider` | `false` | Route the host's built-in `web_search` / `web_fetch` through this plugin; **restart required** |

Only these need a plugin restart: `toolSurface`, `registerProvider`, `providerId`, `timeoutMs`, `memoryCacheEntries`, `dbPath`, `verbose`, `playwright.snapshotDir`. All keys and defaults are in the [configuration reference](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/config.md) (Chinese).

## Documentation

The detailed guides (Chinese) are under [docs/](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/README.md):

- Usage: [Install and first use](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/install.md) · [Search and evidence](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/search-and-evidence.md) · [Tools and actions](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/tools-and-actions.md) · [History](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/history.md)
- Configuration: [Configuration reference](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/config.md) · [Settings panel](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/settings-panel.md) · [Sources and engines](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/sources.md) · [Built-in web tool routing](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/web-provider.md) · [Jev scoring](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/evidence-scoring.md)
- Platforms and CLIs: [Platform login](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/platform-login.md) · [CLI adapters and custom CLIs](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/cli-adapters.md) · [External dependencies](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/dependencies.md) · [Custom platforms](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/custom-platforms.md) · [Browser scripts and automation tiers](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/browser-scripts.md)
- Versions and development: [Compatibility](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/compatibility.md) · [CHANGELOG](./CHANGELOG.md) · [Development](https://github.com/anweat/dsh-web-search-pro/blob/master/docs/guide/development.md) · [Design and research notes](https://github.com/anweat/dsh-web-search-pro/tree/master/docs/dev) · [Validation records](https://github.com/anweat/dsh-web-search-pro/tree/master/docs/validation)

## License

MIT. The routing control plane borrows the backend probing, ordered selection and failure-cooldown ideas of Agent-Reach; the core logic is this project's own TypeScript.
