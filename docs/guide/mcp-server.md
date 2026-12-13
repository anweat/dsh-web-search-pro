# MCP 服务器（dsh-web-mcp）

独立入口：把本插件的动作分发器包成一个 **Node stdio MCP 服务器**，任何支持 stdio 的 MCP 客户端都能用（Claude Code、Codex、Antigravity、dsh 0.3.0 的连接器等）。它不经 dsh 宿主运行，dsh 插件入口（`src/index.ts`）不受影响。源码检出里的 DSH 包是开发依赖（当前 `0.3.0-rc.1`），运行时只 import `@deepseek-ai/dsh-credentials` 和 `@deepseek-ai/dsh-tools`。

## 运行

```bash
pnpm install
node bin/dsh-web-mcp.mjs        # 或 pnpm run mcp
```

在源码检出里，`bin/dsh-web-mcp.mjs` 直接用 `node --experimental-transform-types` 运行 `src/mcp/main.ts`（Node ≥ 22.19）；没有 `src/` 的发布包则用 `lib/mcp/main.js`。stdout 只用于 MCP 协议，日志写 stderr。

下文用 `<repo>` 表示检出目录的绝对路径。

## 接入客户端

四种客户端的配置都是同一件事：用 `node` 启动 `<repo>/bin/dsh-web-mcp.mjs`，按需加环境变量（见[环境变量](#环境变量)）。写操作怎么审批见[写操作的审批](#写操作的审批)，每种客户端下面写了推荐的 `DSH_WEB_APPROVAL`。

### Claude Code

```bash
claude mcp add --scope user dsh-web \
  -e DSH_WEB_APPROVAL=client \
  -- node <repo>/bin/dsh-web-mcp.mjs
```

Claude Code 对每个工具单独授权，所以可以用 `client`：在权限设置里放行四个只读工具（`mcp__dsh-web__web_search`、`web_fetch`、`web_index`、`web_call`），`web_admin` 与 `browser_call` 保持每次询问。不设 `DSH_WEB_APPROVAL` 时是 `auto`：客户端支持 elicitation 就弹确认，不支持就拒绝写操作。

### Codex

`~/.codex/config.toml`：

```toml
[mcp_servers.dsh-web]
command = "node"
args = ["<repo>/bin/dsh-web-mcp.mjs"]
# 需要时加 env = { DSH_WEB_HOME = "…" }
```

推荐保持 `auto`（不设 `DSH_WEB_APPROVAL`）：Codex 0.177 声明支持 elicitation，写操作会弹确认。

或 `codex mcp add dsh-web -- node <repo>/bin/dsh-web-mcp.mjs`。临时试用、不改配置文件时可以用命令行覆盖：

```bash
codex exec -c 'mcp_servers.dsh_web.command="node"' \
  -c 'mcp_servers.dsh_web.args=["<repo>/bin/dsh-web-mcp.mjs"]' "…"
```

### Antigravity（Gemini）

命令行：

```bash
agy mcp add dsh-web node <repo>/bin/dsh-web-mcp.mjs
```

或在编辑器里打开 MCP 服务器管理页的原始配置（`mcp_config.json`）加一项：

```json
{
  "mcpServers": {
    "dsh-web": {
      "command": "node",
      "args": ["<repo>/bin/dsh-web-mcp.mjs"],
      "env": {}
    }
  }
}
```

推荐保持 `auto`。客户端不支持 elicitation 时写操作被拒绝；只想读就设 `DSH_WEB_APPROVAL=readonly`（`web_admin` 不出现）。

### dsh 0.3.0 连接器

dsh 0.3.0 通过 `@deepseek-ai/dsh-mcp-client` 连接 MCP 服务器，工具以 `mcp__<serverName>__<tool>` 出现。可以在 Settings 的连接器（MCP）页面添加 stdio 服务器，也可以写一份 Cordis patch（`$DSH_HOME/cordis.patch.yml` 或单个 profile 的 `$DSH_HOME/profiles/<name>/cordis.patch.yml`，不要覆盖已有内容）：

```yaml
- insert:
    - id: dsh-web-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: dsh_web
        transport: stdio
        command: node
        args: ['<repo>/bin/dsh-web-mcp.mjs']
        env:
          DSH_WEB_APPROVAL: readonly
```

注意三点：

- dsh 0.3.0 的 MCP 客户端**不支持 elicitation**，所以 `auto` 下写操作一律被拒绝。推荐 `readonly`；dsh 自己的工具审批规则对每次 `mcp__dsh_web__web_admin` 都询问时，才改用 `client`。
- dsh 启动 stdio 子进程前会删掉父环境里所有 `DSH_*` 变量和名字像密钥的变量（`*KEY*`、`*TOKEN*` 等），只保留 `config.env` 里显式写的。所以 `DSH_WEB_*` 要写在 `config.env` 里；密钥照常从 dsh 凭据存储里读（见[密钥](#密钥)），不需要也不应该写进 YAML。
- 已经装了 web-search-pro 插件的 dsh 不需要再接这个服务器：两者功能重叠，数据目录也分开（`store.db` 不共享）。

## 工具

| 工具 | 内容 | 读 / 写 |
|---|---|---|
| `web_search` | `search.run`：带 `task` 时返回证据包，不带时返回普通结果列表；`platform` 搜单个平台 | 只读 |
| `web_fetch` | `read.fetch` | 只读 |
| `web_index` | 动作目录（不执行动作），并说明哪些动作走 `web_call`、哪些走 `web_admin` | 只读 |
| `web_call` | 只放行只读动作：search.\*、read.\*、history.list/replay/expand/export、sources.status/deps、rules.list/export、cache.stats、platforms.list/guide/try、config.inspect/export | 只读 |
| `web_admin` | 其余动作：sources.install、rules 写入、history.delete、cache.clear、platforms 写入、config 写入 | 写 |
| `browser_index` / `browser_call` | 同进程 dsh-browser 的两个工具（加载成功时才有） | 读 / 写 |

dsh 里按动作审批的钩子在这里没有；改为按工具名拆分读写，再由[写操作的审批](#写操作的审批)决定 `web_admin` 怎样执行。动作的参数 schema 从 dsh 的简写（字段上写 `required: true`）转成标准 JSON Schema。

## 数据目录

- 默认 `~/.dsh-web/`，可用 `DSH_WEB_HOME` 覆盖。早期版本的默认目录 `~/.claude-web/` 继续可用：`~/.dsh-web/` 不存在而 `~/.claude-web/` 存在时，直接用旧目录，不迁移。想改用新名字时，把旧目录整个改名为 `~/.dsh-web/` 即可。
- 数据库在 `<home>/web/store.db`（overlay 在同目录），浏览器数据在 `<home>/browser/`。
- 进程内把 `DSH_HOME` 设为该目录，插件里任何默认路径都不会落到 `~/.dsh`。数据目录或配置里的路径若指向 `~/.dsh`（或启动时继承的 `DSH_HOME`）下，服务器拒绝启动。
- 可选配置文件 `<home>/config.json`：`{ "search": { ...web-search-pro 配置键 }, "browser": { ...dsh-browser 配置键 } }`。`search.dbPath` 会被忽略。

## 环境变量

所有设置都以 `DSH_WEB_` 开头。早期版本用的 `CLAUDE_WEB_` 前缀继续作为别名（例如 `CLAUDE_WEB_HOME`），已有的注册不用改；两个都设时 `DSH_WEB_` 优先。

| 变量 | 作用 |
|---|---|
| `DSH_WEB_HOME` | 数据目录（见上） |
| `DSH_WEB_APPROVAL` | 写操作的审批方式：`auto`（默认）、`elicit`、`client`、`readonly`，见下节 |
| `DSH_WEB_BROWSER` | `off` 不加载浏览器 |
| `DSH_WEB_BROWSER_MODULE` | dsh-browser standalone 入口的本地路径（见[与 dsh 版的差别](#与-dsh-版的差别)） |
| `DSH_WEB_BROWSER_ASK` | `allow` / `deny`：浏览器里 dsh 会弹审批的动作是否放行；不设时随 `DSH_WEB_APPROVAL`（只有 `client` 放行） |
| `DSH_WEB_BROWSER_POLICY_ASK` | `allow` 才放行放宽浏览器限制的动作（policy 类），默认拒绝 |
| `DSH_WEB_DSH_CREDENTIALS` | `off` 不读 dsh 凭据存储 |

## 写操作的审批

dsh 里每个改状态的动作都经宿主的审批。MCP 客户端不一定有按工具授权的提示，所以服务器自己决定，由 `DSH_WEB_APPROVAL` 选择：

| 模式 | `web_admin`（写动作） | 浏览器里 dsh 会审批的动作 |
|---|---|---|
| `auto`（默认） | 客户端声明支持 MCP elicitation 时，每次调用前弹一个确认表单（动作名和参数），用户同意才执行；客户端不支持时拒绝（`POLICY_DENIED`，提示如何开启） | 拒绝 |
| `elicit` | 同上，但明确要求 elicitation | 拒绝 |
| `client` | 直接执行：客户端自己的按工具授权就是审批（Claude Code 这类） | 放行（以客户端对 `browser_call` 的授权为准） |
| `readonly` | 不提供 `web_admin` | 拒绝 |

为什么这样选：没有任何审批提示的客户端，默认只能读；要让写操作不经服务器确认就执行，必须显式设 `client`，也就是由用户确认自己的客户端会逐次询问。只读工具（`web_search`、`web_fetch`、`web_index`、`web_call`）在任何模式下都不需要审批；`web_call` 碰到写动作会拒绝并指向 `web_admin`。

浏览器的 standalone 入口不能逐次询问，只能整体放行或拒绝，所以除 `client` 外一律拒绝需审批的浏览器动作；页面读取、快照这类不需审批的动作照常可用。浏览器动作的逐次 elicitation 需要 dsh-browser 的 standalone 入口提供回调，属于后续工作。

## 密钥

变量名与插件原来一致，例如 `DEEPSEEK_API_KEY`、`EXA_API_KEY`、`JINA_API_KEY`、`GITHUB_TOKEN`、`BOCHA_SEARCH_API_KEY`、`TAVILY_API_KEY`、`BRAVE_API_KEY`、`SERPER_API_KEY`、`TWITTER_AUTH_TOKEN` / `TWITTER_CT0`。每个变量按下面的顺序找，先找到的生效：

1. 进程环境变量（MCP 客户端配置里的 `env`；dsh 连接器会删掉父环境里像密钥的变量，只留 `config.env` 里写的）。
2. dsh 已存的凭据：`$DSH_HOME/.credentials.yaml`（`DSH_HOME` 没设时是 `~/.dsh`）里 `refs:` 下的同名条目，然后是 `$DSH_HOME/.env`。

第 2 步的规则：

- 启动时只读一次，只读插件用得到的那些变量名，以及配置里 `*ApiKeyEnv`、`keyedSources.*.apiKeyEnv` 改过的名字。文件里的其他条目（大模型提供方的 key、OAuth 记录）不读进来。
- 值只放在进程内存里，经只读的 `credentials` 服务交给插件。不写文件，不放进 `process.env`（浏览器等子进程不会继承），不进日志。
- 日志只写一行「DeepSeek key: environment / dsh credentials / none」，以及从 dsh 拿到的其他变量名。文件读不到或格式不对时静默降级为匿名来源，只记录原因，不引用文件内容。
- `DSH_WEB_DSH_CREDENTIALS=off`（旧名 `CLAUDE_WEB_DSH_CREDENTIALS`）关掉这一步。
- 这是「不碰 dsh 目录」的唯一例外：只读这两个文件。数据目录仍然不准放在 dsh 目录里。

配置文件里的密钥字面量（`exaApiKey`、`keyedSources.*.apiKey` 等）会被丢弃，日志里只写字段名。

## 与 dsh 版的差别

- `seam` 来源（dsh 宿主自带的 DeepSeek 搜索）不存在，始终在 `sources.disabled` 里；DeepSeek API 来源（`deepseek`，用 `DEEPSEEK_API_KEY`，环境变量或 dsh 凭据）照常可用。
- 不注册 ctx.web provider，不提供设置卡片和 RPC。
- 浏览器可选，加载顺序：`DSH_WEB_BROWSER=off` 不加载；`DSH_WEB_BROWSER_MODULE` 指向 dsh-browser `feat/mcp-server` 分支的 `src/standalone.ts`（或构建后的 `lib/standalone.js`）；否则尝试包导出 `@anweat/dsh-browser/standalone`。加载失败时和 dsh 一样降级：read.snapshot、登录平台、页面渲染不可用，其余照常。
  - 已发布的 `@anweat/dsh-browser`（到 0.3.0 为止）都**没有** `standalone` 导出：它只在 dsh-browser 的 `feat/mcp-server` 分支上（`src/standalone.ts`，基于 0.2.3，叠在登录系列草稿 PR #51–#55 之上）。所以目前要用浏览器，必须设 `DSH_WEB_BROWSER_MODULE`（或旧名 `CLAUDE_WEB_BROWSER_MODULE`）指向那个分支的检出；不设时浏览器降级，其余工具照常。standalone 入口进入 dsh-browser 的发布版之后，去掉这个变量即可改用包导出。
- 浏览器动作中 dsh 会弹审批的那些（页面交互、上传、下载等）：见[写操作的审批](#写操作的审批)。
- 走 TUN 代理（fake-IP 198.18.0.0/15）时需要在 `config.json` 里设 `"search": { "allowProxyFakeIp": true }`，与 dsh 相同。

## 测试

- `pnpm test` 包含 `test/mcp-shell.test.ts`（工具注册、schema 转换、读写拆分、ctx 垫片降级、路径与密钥）、`test/mcp-generic.test.ts`（`DSH_WEB_*` 与旧名别名、数据目录回落、四种审批模式，含经 MCP 协议的 elicitation 往返）和 `test/mcp-dsh-credentials.test.ts`。
- `pnpm run test:mcp-smoke`：真实起 stdio 服务，用匿名来源（Wikipedia、DuckDuckGo）跑 `web_search`，需联网。
