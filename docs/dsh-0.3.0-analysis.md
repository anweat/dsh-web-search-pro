# DSH 0.3.0 变更分析（相对 0.2.2）与 dsh-web-search-pro 的适配

日期：2026-12-13。比较基线：`dsh-v0.2.2-rc.5`（anweat 本机桌面端的版本），目标：`dsh-v0.3.0-rc.1`。本文写给 anweat，用来决定插件怎么发版、以后跟进哪些新特性。

## 1. 0.3.0 发布了吗，从哪里发布

- **没有正式版，只有预发布。** GitHub `deepseek-ai/deepseek-harness` 上有两个 Pre-release：`dsh-v0.3.0-alpha.1`（2026-12-11）和 `dsh-v0.3.0-rc.1`（2026-12-12，标题 `v0.3.0-rc.1`）。中间还有四个 `dsh-v0.2.3-alpha.1` ~ `alpha.4`（2026-11-22 ~ 12-05），它们没有出 0.2.3 正式版，后来直接改名进了 0.3.0 系列。
- **npm**：`@deepseek-ai/dsh` 和各个 `@deepseek-ai/dsh-*` 包的 `0.3.0-rc.1` 发布在 dist-tag `next` 上，`alpha` 是 `0.3.0-alpha.1`，`latest` 仍是 `0.2.2-rc.5`。同一批里 cordis 发布了 `4.2.0`（`latest`），schemastery 发布了 `3.20.0`，cosmokit 发布了 `1.10.0`，cordis-plugin-group / include 发布了 `1.2.0`，都是 2026-12-12。
- **发布说明**：GitHub Release `dsh-v0.3.0-rc.1` 正文里有中英文的“汇总自 v0.2.2-rc.5 以来的变更”。逐项的迁移步骤在源码仓库 `docs/upgrade-guide/v0.2.3-alpha.*/` 与 `v0.3.0-alpha.1/` 下，共 78 篇升级指南（本机检出在 `~/codeproject/dsh-dev/platform/deepseek-harness`，已 `git fetch` 到 `dsh-v0.3.0-rc.1`；本地 `master` 没有动）。

## 2. 破坏性变更

按任务要求的五类整理：插件 API、清单格式、权限、加载方式、配置。每条后面写“对本插件”的结论。只列和第三方插件可能有关的条目；Computer Use、Forge、Session 内部、pi-ai 模型目录这类内部变化只在第 2.6 节汇总。

### 2.1 运行环境

| 变更 | 对本插件 |
|---|---|
| Node 最低版本改为 `^24.22.3 \|\| >=26.13.1`（`node-24-22-3`）。打包的 Desktop 自带 24.22.3。 | 插件跑在宿主的 Node 里，所以没有直接影响。本插件的 `engines.node` 还是 `^22.19 \|\| >=24`，没改，因为它同时支持 0.2.x 宿主。注意：**本机 Node 是 24.21.0，跑不了 npm 版 0.3.0 CLI**；这次验证在隔离目录里另放了 Node 24.24.0。 |
| cordis 升到 4.2（发布说明里写的是“上游 4.0.0-rc.12”，npm 版本号是 4.2.0）。`ctx.emit()` 改为跑完全部监听器再抛 `AggregateError`（`cordis-emit-error-isolation`）；dispatch 期间注销的监听器不再执行（`cordis-listener-removal-snapshot`）；服务访问报错改了说法。 | **影响 peer**：0.2.4 的 cordis peer 是 `~4.0.4 \|\| ~4.1.0`，会挡住 4.2.0。插件不调用 `ctx.emit()`，也不依赖监听器的错误传播。`fiber.effectiveConfig` 在 4.2 上仍在，`src/fiber-config.ts` 不用改。 |
| 前端 React 18.3 → 19.3（`react-19-client-runtime`），类型改为 `@types/react` 19.3。 | 插件的客户端 bundle 一直把 `react`、`react/jsx-runtime`、`react-dom` 当 external，没有自带 React，也没用 React 19 删掉的 API（已逐项 grep）。开发依赖已按指南升到 19.3；`tsc` 通过；构建出的 `lib/client.js` 与 0.2.4 逐字节相同。在 0.3.0 Web 上没有 React 报错或警告。 |
| TypeScript：DSH 自己用 6.x 构建，也支持 7。 | 插件仍用 TypeScript 5.9，`tsc` 能读 0.3.0 的声明文件。暂时不用升。 |

### 2.2 插件 API

| 变更 | 对本插件 |
|---|---|
| **工具系统改为“根注册表”**（`tool-registry-roots`）：`setExecutor()` 改为 `setRoot()`；删除 `register(tool, { when })`、`resolve()`、`executable()`、`definitions()`、`schemas()`、`createRunCodeTool()`、PTC 的 `/run-code`；工具提示词改用 `ToolDefinition.guidance`；按 Agent 提供工具改用 `AgentToolRegistry`；`ctx.tools.execute()` 只接受调用批，并且只认根注册表的条目。在 PTC 根下，模型只能直接调 `run_code`。 | 插件只用 `ctx.tools.register(defineTool(...))`，这个接口还在，所以**不受影响**。PTC 根下，`web_index` / `web_call` 会以程序绑定的形式出现，模型通过 `run_code` 调用（0.3.0 的 headless 默认用 native 根，PTC 根是禁用的）。用旧 `schemas()` 的只是验证探针，不是插件。 |
| 审批：`serviceAsk` 的拒绝改为 `approvalDenial(reason, code)`，结果带结构化错误名和错误码（`APPROVAL_UNAVAILABLE` / `APPROVAL_REJECTED` / `APPROVAL_CANCELLED`）；工具失败也统一返回结构化错误名和错误码，部分旧错误码改了名（发布说明“问题修复”一节）。 | 插件的 `tools/pre-execute` 照常返回 `ask` / `deny`，行为不变。只有钉住宿主源码字符串的单元测试要改（已改）。插件自己不按错误码分支。 |
| `INVALID_TOOL_ARGUMENTS` 取代部分 `MALFORMED_RESPONSE`，默认会重试（`invalid-tool-arguments-code`）。 | 无关：插件不处理 LLM 的错误码。 |
| `agent-loop` 不再提供工厂方法和声明式 `agents` 配置，统一走 `ctx.agents`（`agent-creation-registry`、`declarative-agent-config`）。 | 无关：插件不创建 Agent。 |
| Session 拆成多个包：`dsh-session` 不再是插件，改为 `dsh-session-store`、`dsh-session-data`；`Session.create` 等被删除；会话状态迁到 `dsh-client-ui-session-status`，读它的插件要在 inject 里声明（`session-*` 系列指南）。 | 无关：插件不读写 Session。 |
| `@deepseek-ai/dsh-web` 的类型改为从 `@deepseek-ai/dsh-error` 引 `HarnessError`；`WebSearchProvider` / `WebFetchProvider` 接口没有变化。DeepSeek 的模型、搜索和抓取统一通过 `ctx.deepseekAuth` 取授权（0.3.0 把内置 Web 提供方也迁了过去。更正：这个服务在 0.2.2 线上没有，0.2.2-rc.5 的包里找不到 `dsh-deepseek-auth`，它从 `0.2.3-alpha.1` 起才有，见 0.3.1 的更新记录）。 | Provider 接口不变，`registerProvider` 照常可用。新增开发依赖 `@deepseek-ai/dsh-error`，因为它是 `dsh-tools` / `dsh-web` 0.3.0 的新 peer，没装的话单元测试会报 `ERR_MODULE_NOT_FOUND`。插件的 DeepSeek Search / Fetch 仍用自己解析的 API Key，没有改用 `ctx.deepseekAuth`（见第 4 节建议 1）。 |
| 设置卡片的 RPC 通道：宿主 `HostConnectionService` 改为在 `owner.get('webServer')` 上注册带 `auth: 'required'` 的路由，鉴权统一走新的 `webserver/authorize` 事件和 `connection.authentication`。 | 插件的派生上下文写法（`connectionCtx.extend({ webServer })`）照常可用：0.3.0 Web 上 `status` / `overlay` 都返回 200。宿主现在用 `get()` 读取，所以这个写法在 0.3.0 上其实已经不是必需的，但为了 0.2.2 线要保留。 |

### 2.3 清单格式（package.json 的 `dsh` 字段、peer、bundle patch）

| 变更 | 对本插件 |
|---|---|
| 兼容性判断规则没变（`plugin-compatibility.ts` 与 0.2.2-rc.5 相同）：有 `engines.dsh` 就只看它，否则看所有 `@deepseek-ai/dsh-*` peer，并且预发布版本参与比较。 | **这是本插件必须改的唯一一处**：0.2.4 的 peer 最高到 `<0.2.3-0`，0.3.0-rc.1 宿主会判定为不兼容。0.3.0 版每个受管 peer 加了第四段 `>=0.3.0-rc.1 <0.3.1-0`。 |
| `dsh.client.inject`、`dsh.client.platform`、`dsh.bundle.patch` 的写法没有变化。 | 不用改。0.3.0 能正常读到插件的 bundle patch 和客户端入口（`__DSH_BOOT__.entries` 里有 `dsh-web-search-pro`）。 |
| `ui-slots`、`ui-primitives`、`ui-dockkit` 改为 `immediately: true` 的动态插件包，推荐写成 `<包名>/client`；在 Node 里，包根是空的 Host 入口（`client-packages-dynamic-plugins`）。 | 插件的客户端 bundle 从包根 import 这几个包。浏览器里 `require('<包名>')` 与 `require('<包名>/client')` 拿到的是同一份导出，宿主有测试守着这一点，所以现在能用。建议以后改成 `/client` 写法（第 4 节建议 6）。 |

### 2.4 权限与鉴权

| 变更 | 对本插件 |
|---|---|
| 工具请求的沙箱权限低于当前权限时，沿用当前权限；请求更高权限仍要审批。 | 无关。 |
| Web 远程连接（二维码、登录链接、设备配对），以及给插件用的标准化连接鉴权 API（`webserver/authorize`，路由上写 `auth: 'anonymous' \| 'required'`）。 | 插件的私有 HTTP 通道仍通过 `connection.rpc.handle()` 注册，鉴权由宿主负责。远程设备访问 Web 时，卡片走的是同一套鉴权。没有测远程设备。 |
| 会话日志不再随模型请求发往未经明确允许的第三方网关。 | 无关。 |

### 2.5 加载方式与配置

| 变更 | 对本插件 |
|---|---|
| 同名插件行的包选择（`bundle-row-package-selection`）：bundle 插入的行，如果 bundle 在 `dependencies` 里声明了这个包，就加载 bundle 自己那一份；声明在 `peerDependencies` / `devDependencies` 里的不变。 | 插件的 bundle 只插入自己这一行（`web-search-pro`），`@anweat/dsh-browser` 是 peer，所以行为不变。和 dsh-browser 同装时，两者仍然都要作为 profile 的直接依赖。 |
| 原来只有后端能读的 Cordis 插件配置，现在前端也能读，`volatile` 配置还会实时同步到前端。 | 现在没有用到。卡片读实时状态仍走 RPC（第 4 节建议 2）。 |
| 设置窗口不再提供插件管理入口，插件页提供设置和启停入口。 | 设置卡片现在显示在“插件 → 详情页”里，位置在 README 下面，渲染、保存和恢复默认都正常。README 里写的入口“设置 → 插件 → 插件配置”在 0.3.0 上已经不对了，下一个版本要改文案（第 4 节建议 7）。 |
| 包级“样式隔离 / 脚本隔离”（`__unstable_enable_client_isolation: style \| scriptandstyle`，实验性）；Factory / list / hoc 的输出外面多包了一层 DOM 元素，直接子元素选择器会受影响（`factory-content-roots`、`list-item-roots`、`hoc-slot-children-outlet`）。 | 卡片的样式写在它自己的类上，不依赖宿主 DOM 的层级，默认（不隔离）下显示正常。没有测开启隔离时的效果。 |
| 设置页能保存被 home patch 覆盖的配置项。 | 卡片保存走宿主的 `mutate`，在 0.3.0 上验证过，patch 写回正确。 |

### 2.6 和本插件无关的破坏性变更（只列名字）

Office 工具改名为 `document_*`；`apply_patch` 默认开启；移除 Python PTC，Node PTC 改为持久 REPL，bootstrap 协议升到 6；`exec-host` 改名、SSH 执行主机配置调整；工作树改用 `enter_worktree` / `exit_worktree`，删除 `working_directory` 参数；`list_agents` 的结构化结果改为从 `agents` 字段读取；Forge / 代码审阅扩展接口；目录选择器插槽；`models` 和 `desktopFiles` 改走 Remote 命名空间；会话面板角标插槽被删除；`dsh-client-ui-rewind` 被删除；pi-ai 1.9 模型目录；Desktop 更新渠道；SQLite 会话存储改为按事件存行；`workspace-changes` 超时默认改为 3 秒；`time-context` 加上 system-reminder 外框。

## 3. 本插件做了哪些改动（0.3.0）

1. **peer**：每个 `@deepseek-ai/dsh-*` 增加第四段 `>=0.3.0-rc.1 <0.3.1-0`；cordis 改为 `~4.0.4 || ~4.1.0 || ~4.2.0`；`@anweat/dsh-browser` 改为 `^0.2.0 || ^0.3.0`，这样无论 dsh-browser 的适配版叫 0.2.x 还是 0.3.x 都能装。
2. **开发依赖**：DSH 包统一到 `0.3.0-rc.1`，新增 `@deepseek-ai/dsh-error`；cordis `~4.2.0`、cordis-plugin-group / include `1.2.0`、cosmokit `~1.10.0`、schemastery `~3.20.0`；React 与它的类型升到 19.3。`pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 改为 `@deepseek-ai/*`，因为这批包是 2026-12-12 发布的，还没过 pnpm 的发布冷却期。
3. **测试**：`test/config-actions.test.ts` 里钉住宿主审批代码的测试，改为同时接受 0.3.0 的 `approvalDenial(...)` 写法，并加了一条“`unavailable` 绝不放行”的断言。`test/compat/check-peer-ranges.js` 的基线加 `0.3.0-rc.1`，拒绝列表加 `0.2.3-alpha.4`、`0.3.0-alpha.1`、`0.3.1-rc.1`、`0.4.0-rc.1`，cordis 改为放行 4.2.x、拒绝 4.3.0；自校验加了六条四段范围的用例。
4. **运行时代码没有改**：`src/` 没有改动，构建出的 `lib/` 与 0.2.4 逐字节相同。
5. **文档**：README（中英文）的兼容表和安装命令、`docs/guide/compatibility.md`、`docs/guide/install.md`、各指南页头的“适用版本”、CHANGELOG 的 0.3.0 小节与历史表，以及本文和验证记录。

### 建议的版本号：`0.3.0`

运行时没有变化，按 semver 发 `0.2.5` 也说得过去。建议用 `0.3.0`，理由如下：

- 0.2.0 起插件的次版本一直跟着 DSH 的宿主线走（0.2.0 对应 DSH 0.2.0）；新增 DSH 0.3.0 线支持是用户最关心的变化，用户看到 0.3.0 就知道它支持 DSH 0.3.0。
- 开发基线整体换代（cordis 4.2、React 19），以后修 bug 都基于这套依赖。
- 0.3.0 正式版出来时，可以再发一个 `0.3.x`，把 peer 收紧到正式版，或者原样沿用。

### dsh-web MCP（Claude 侧的便宜检索）会不会受影响

**当前不受影响。** MCP 从独立的 worktree `~/codeproject/dsh-dev/worktrees/dsh-web-search-pro-mcp`（分支 `feat/mcp-server`，基于 0.2.4 再加 27 个提交）运行，用的是那个 worktree 自己的 `node_modules`（DSH 包是 `0.2.1-rc.3`），并且不在 DSH 宿主里跑。本次改动只在当前 worktree，不会改到它。

以后把 `feat/mcp-server` 合并或 rebase 到新的 master 上时要注意三点：

1. 需要重新 `pnpm install`。运行时会真正 import 的 DSH 包只有 `@deepseek-ai/dsh-credentials`（用 `credentialRef`）和 `@deepseek-ai/dsh-tools`（用 `defineTool`），这两个在 0.3.0-rc.1 里都还在，`tsc` 也通过了。
2. `dsh-tools` 0.3.0 多了 peer `@deepseek-ai/dsh-error`，已经加进开发依赖。
3. `dsh-credentials` 0.3.0 没有声明 `engines`，所以本机 Node 24.21 不会被拒绝；其他 0.3.0 包如果声明了 Node ≥24.22.3，pnpm 只会给警告。

**后续（2026-12-13）：** `feat/mcp-server` 已合并进 master（合并而不是 rebase，冲突只有 `CHANGELOG.md` 和 `pnpm-lock.yaml`），DSH 包统一为 `0.3.0-rc.1`，`pnpm verify` 与 stdio 实测通过；同时改成对任何 MCP 客户端通用（`DSH_WEB_*` 命名、写操作默认要经 elicitation 确认），见 [MCP 服务器](guide/mcp-server.md)。注意 dsh 0.3.0 的 MCP 客户端不支持 elicitation，经 dsh 连接器接入时写操作默认被拒绝。浏览器入口仍依赖 dsh-browser 未发布的 `feat/mcp-server` 分支。

MCP 读 DSH 凭据存储的方式（读 `~/.dsh` 的凭据文件）没有受 0.3.0 影响：0.3.0 的 `dsh-home-paths` 仍用 `DSH_HOME`，凭据文件格式也没有出现在破坏性变更里。不过这一点没有实测。

## 4. 值得插件跟进的新特性（建议，都没有实现）

按价值从高到低排列：

1. **DeepSeek Search / Fetch 改用 `ctx.deepseekAuth`（可选、优先）。** 宿主现在用一个服务统一管理 DeepSeek 的授权，API Key 和“DeepSeek 账号登录”两种都支持，计费方式可以跟随会话的模型路由。插件现在只认 API Key（环境变量、凭据引用或设置字段），所以只用账号登录的用户用不上插件的“常用” DeepSeek 来源。建议：宿主有 `deepseekAuth` 时，先用它拿请求头（`accepts: ['api-key', 'account']`，按 DeepSeek Search API 实际接受的种类填），拿不到再回落到插件自己的 Key；在 `sources.status` 里写明凭据来源。这个服务 0.2.2-rc.3 就有了，所以 0.2.2 线也能用。
2. **用“前端可读的插件配置 + volatile 实时同步”简化设置卡片。** 现在卡片读配置走 RPC。0.3.0 起前端可以直接读到配置，`volatile` 字段改了会实时推送。可以把 RPC 收窄为只做“实时就绪状态 / 试运行 / 覆盖层”这些必须在后端算的东西；0.2.x 宿主上保留现在的路径。
3. **Git 仓库作为插件来源（插件市场）。** anweat 决定只发 GitHub、不发 npm。0.3.0 的插件市场支持用户添加索引源，索引里的版本可以写 `source: { type: "git", url, commit, path }`。本仓库提交了构建好的 `lib/`，原则上可以直接从 Git 安装；但 `package.json` 有 `prepare: pnpm run build`，从 Git 安装时包管理器可能会装开发依赖并重新构建，耗时多，也可能失败，这一点没有验证过，可能需要在 Git 来源里去掉 `prepare`，或者另做一个只含发布文件的分支或标签。建议在 GitHub Pages 上发一个 `index.json`（可以用 DSH 仓库里的 `plugin-market-generator` 生成），把 dsh-web-search-pro 和 dsh-browser 都列进去，并给每个版本写上 `engines.dsh`，让市场卡片自动只推荐兼容的版本。注意：没有 npm 包时，README 里 `dsh plugin add dsh-web-search-pro@x` 这种写法装不到新版本，需要改成 Git 写法或市场安装说明。这件事要先等 anweat 确认发布方式。
4. **声明 `engines.dsh`。** 宿主有 `engines.dsh` 时只看它，不再逐个检查 peer。可以用一行 `"engines": { "dsh": ">=0.2.0-rc.2 <0.2.1-0 || ... || >=0.3.0-rc.1 <0.3.1-0" }` 表达支持范围，市场索引也读这个字段。peer 仍要保留，因为 npm/pnpm 解析依赖要用。收益是兼容声明集中在一处；要和 dsh-browser 同步做。
5. **耗时操作显示进度。** 0.3.0 的插件开发指引新增一条：用户在等待或持续关注耗时操作时，界面要显示进度条。插件里 `sources.install`（安装 CLI 依赖）、证据模式的多轮检索，以及卡片里的“试运行”都可能耗时好几秒。可以先在卡片的试运行和安装上加进度显示。
6. **客户端 import 改为 `<包名>/client` 写法。** `@deepseek-ai/dsh-client-ui-primitives`、`-ui-slots` 推荐写成 `/client`，包根写法虽然有兼容承诺，但宿主说这些导出会“逐步缩减”。改动很小：tsdown 的 externals 和 `check-client-bundle.mjs` 的模块表要同步改；改完要在 0.2.x 宿主上确认 `/client` 也在模块表里。
7. **文案跟上 0.3.0 的界面。** 设置卡片现在在“插件 → 详情页”里，不在“设置 → 插件”下，README 和 `docs/guide/settings-panel.md` 里的入口说明要改；还可以考虑加一张 0.3.0 界面的截图。
8. **观察即可，暂时不用做**：插件可以在会话里被 `@` 引用（宿主自动支持）；`dsh-upgrade-plugin` 技能能引导用户修复升级后无法加载的插件，peer 设对了就能受益；连接器（MCP / CLI）管理可以从 Claude Code 导入 MCP 服务器，dsh-web MCP 理论上能被导入 DSH，但它和插件本身功能重叠，不建议；包样式隔离是实验性的，等转正后再测卡片在 `style` 隔离下的表现。

## 5. 验证结论

详见 [验证记录](validation/2026-12-13-dsh-0.3.0-rc.1.md)。

- 0.3.0-rc.1（隔离 `DSH_HOME`，npm 版 CLI，Node 24.24.0）：安装闸门、组合、工具注册、`web_index`、`config.inspect`、`sources.status`、`search.run`（本地夹具）、`cache.stats` 和审批闸门都通过；Web 上的设置卡片渲染、RPC 200、保存与恢复、控制台无错误也都通过。
- 0.2.2-rc.5（同样隔离）：同一个 tgz 在 headless 上的六步都通过。
- 没有做：Electron 版 Desktop 0.3.0、带模型的会话、和 dsh-browser 同装、0.3.0 正式版。
