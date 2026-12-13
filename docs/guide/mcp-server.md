# MCP 服务器（dsh-web-mcp）

独立入口：把本插件的动作分发器包成一个 **Node stdio MCP 服务器**，供 Claude Code 等 MCP 客户端使用。它不经 dsh 宿主运行，dsh 插件入口（`src/index.ts`）不受影响。源码检出里的 DSH 包是开发依赖（当前 `0.3.0-rc.1`），运行时只 import `@deepseek-ai/dsh-credentials` 和 `@deepseek-ai/dsh-tools`。

## 运行

```bash
pnpm install
node bin/dsh-web-mcp.mjs        # 或 pnpm run mcp
```

在源码检出里，`bin/dsh-web-mcp.mjs` 直接用 `node --experimental-transform-types` 运行 `src/mcp/main.ts`（Node ≥ 22.19）；没有 `src/` 的发布包则用 `lib/mcp/main.js`。stdout 只用于 MCP 协议，日志写 stderr。

## 工具

| 工具 | 内容 | 读 / 写 |
|---|---|---|
| `web_search` | `search.run`：带 `task` 时返回证据包，不带时返回普通结果列表；`platform` 搜单个平台 | 只读 |
| `web_fetch` | `read.fetch` | 只读 |
| `web_index` | 动作目录（不执行动作），并说明哪些动作走 `web_call`、哪些走 `web_admin` | 只读 |
| `web_call` | 只放行只读动作：search.\*、read.\*、history.list/replay/expand/export、sources.status/deps、rules.list/export、cache.stats、platforms.list/guide/try、config.inspect/export | 只读 |
| `web_admin` | 其余动作：sources.install、rules 写入、history.delete、cache.clear、platforms 写入、config 写入 | 写 |
| `browser_index` / `browser_call` | 同进程 dsh-browser 的两个工具（加载成功时才有） | 读 / 写 |

dsh 里按动作审批的钩子在这里没有；改为按工具名拆分读写，由客户端的权限规则来管（例如在 Claude Code 里放行四个只读工具，`web_admin` 和 `browser_call` 每次询问）。动作的参数 schema 从 dsh 的简写（字段上写 `required: true`）转成标准 JSON Schema。

## 数据目录

- 默认 `~/.claude-web/`，可用 `CLAUDE_WEB_HOME` 覆盖。数据库在 `<home>/web/store.db`（overlay 在同目录），浏览器数据在 `<home>/browser/`。
- 进程内把 `DSH_HOME` 设为该目录，插件里任何默认路径都不会落到 `~/.dsh`。`CLAUDE_WEB_HOME` 或配置里的路径若指向 `~/.dsh`（或启动时继承的 `DSH_HOME`）下，服务器拒绝启动。
- 可选配置文件 `<home>/config.json`：`{ "search": { ...web-search-pro 配置键 }, "browser": { ...dsh-browser 配置键 } }`。`search.dbPath` 会被忽略。

## 密钥

变量名与插件原来一致，例如 `DEEPSEEK_API_KEY`、`EXA_API_KEY`、`JINA_API_KEY`、`GITHUB_TOKEN`、`BOCHA_SEARCH_API_KEY`、`TAVILY_API_KEY`、`BRAVE_API_KEY`、`SERPER_API_KEY`、`TWITTER_AUTH_TOKEN` / `TWITTER_CT0`。每个变量按下面的顺序找，先找到的生效：

1. 进程环境变量（MCP 客户端配置里的 `env`）。
2. dsh 已存的凭据：`$DSH_HOME/.credentials.yaml`（`DSH_HOME` 没设时是 `~/.dsh`）里 `refs:` 下的同名条目，然后是 `$DSH_HOME/.env`。

第 2 步的规则：

- 启动时只读一次，只读插件用得到的那些变量名，以及配置里 `*ApiKeyEnv`、`keyedSources.*.apiKeyEnv` 改过的名字。文件里的其他条目（大模型提供方的 key、OAuth 记录）不读进来。
- 值只放在进程内存里，经只读的 `credentials` 服务交给插件。不写文件，不放进 `process.env`（浏览器等子进程不会继承），不进日志。
- 日志只写一行「DeepSeek key: environment / dsh credentials / none」，以及从 dsh 拿到的其他变量名。文件读不到或格式不对时静默降级为匿名来源，只记录原因，不引用文件内容。
- `CLAUDE_WEB_DSH_CREDENTIALS=off` 关掉这一步。
- 这是「不碰 dsh 目录」的唯一例外：只读这两个文件。数据目录仍然不准放在 dsh 目录里。

配置文件里的密钥字面量（`exaApiKey`、`keyedSources.*.apiKey` 等）会被丢弃，日志里只写字段名。

## 与 dsh 版的差别

- `seam` 来源（dsh 宿主自带的 DeepSeek 搜索）不存在，始终在 `sources.disabled` 里；DeepSeek API 来源（`deepseek`，用 `DEEPSEEK_API_KEY`，环境变量或 dsh 凭据）照常可用。
- 不注册 ctx.web provider，不提供设置卡片和 RPC。
- 浏览器可选，加载顺序：`CLAUDE_WEB_BROWSER=off` 不加载；`CLAUDE_WEB_BROWSER_MODULE` 指向 dsh-browser `feat/mcp-server` 分支的 `src/standalone.ts`（或构建后的 `lib/standalone.js`）；否则尝试包导出 `@anweat/dsh-browser/standalone`。加载失败时和 dsh 一样降级：read.snapshot、登录平台、页面渲染不可用，其余照常。
  - 已发布的 `@anweat/dsh-browser`（到 0.3.0 为止）都**没有** `standalone` 导出：它只在 dsh-browser 的 `feat/mcp-server` 分支上（`src/standalone.ts`，基于 0.2.3，叠在登录系列草稿 PR #51–#55 之上）。所以目前要用浏览器，必须设 `CLAUDE_WEB_BROWSER_MODULE` 指向那个分支的检出；不设时浏览器降级，其余工具照常。standalone 入口进入 dsh-browser 的发布版之后，去掉这个变量即可改用包导出。
- 浏览器动作中 dsh 会弹审批的那些（页面交互、上传、下载等）：默认以客户端对 `browser_call` 的授权为准；放宽浏览器限制（policy 类）默认拒绝，`CLAUDE_WEB_BROWSER_POLICY_ASK=allow` 才放行；`CLAUDE_WEB_BROWSER_ASK=deny` 拒绝所有需审批的动作。
- 走 TUN 代理（fake-IP 198.18.0.0/15）时需要在 `config.json` 里设 `"search": { "allowProxyFakeIp": true }`，与 dsh 相同。

## 测试

- `pnpm test` 包含 `test/mcp-shell.test.ts`（工具注册、schema 转换、读写拆分、ctx 垫片降级、路径与密钥）。
- `pnpm run test:mcp-smoke`：真实起 stdio 服务，用匿名来源（Wikipedia、DuckDuckGo）跑 `web_search`，需联网。
