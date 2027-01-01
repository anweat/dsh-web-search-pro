# DSH 0.4.0 变更分析（相对 0.3.0）与 dsh-web-search-pro 的适配

日期：2026-12-27。比较基线：`0.3.0-rc.1`（插件 0.3.2 已声明支持的 0.3.0 线起点），目标：`0.4.0-rc.1`。本文写给维护者，用来决定插件怎么发版、以后跟进哪些新特性。

## 1. 0.4.0 发布了吗，从哪里发布

- **没有正式版，只有预发布。** npm 上 `@deepseek-ai/dsh@0.4.0-rc.1` 已是 `latest` 与 `next`（`alpha` 指向 `0.4.0-alpha.3`），各个 `@deepseek-ai/dsh-*` 包都有 `0.4.0-rc.1`。
- **依赖层**：`dsh@0.4.0-rc.1` 依赖 `@deepseek-ai/cordis ~4.3.0`、`@deepseek-ai/schemastery ~3.21.0`、`cordis-plugin-group / include ~1.3.0`、`cosmokit 1.11.0`；`0.3.0` 线对应 4.2 / 3.20 / 1.2 / 1.10。
- **迁移指南**：DSH 包内 `docs/upgrade-guide/v0.4.0-alpha.1` ~ `alpha.3` 共约 29 篇。下面只列和第三方插件可能有关的，内部变化（auxiliary models、pi-ai 模型目录、Computer Use、Forge、Session 搜索、workspace / schedule 存储升版等）不逐条展开。

## 2. 破坏性变更

### 2.1 与第三方插件有关的

| 变更 | 对本插件 |
|---|---|
| **cordis 关联服务键 `.` → `:`**（`cordis-associate-colon`）：`remote.<namespace>` 改为 `remote:<namespace>`，`connection.authentication` 改为 `connection:authentication`，`uiSession.sessionStatus` 改为 `uiSession:sessionStatus`；`ctx.remote.<namespace>` 属性访问不变。0.4.0 在 `inject` / `ctx.inject()` / `ctx.get()` 等键名入口把 `.` 静默归一化，**后续版本会移除这层兼容**。 | **本插件必须改的一处**。cordis 4.3 只提供 `remote:credentials` 服务，cordis 4.0–4.2 只提供 `remote.credentials`（4.2 不认识冒号写法，静态 `inject` 写冒号会让客户端在 0.2.x / 0.3.0 宿主上一直 pending），而 4.3 的点号归一化以后会移除。所以客户端不再把命名空间写进静态 `inject`：`src/client/credentials-remote.ts` 运行时先取 `remote:credentials`、再回退 `remote.credentials`（`ctx.get` 不要求 inject）；`src/client/index.ts` 用 `ctx.inject([key])` 对两个键都挂等待，哪个到就触发控制器重新读取凭据状态；`src/client/form.ts` 的 `describe` / `set` 经这个解析器调用。其余服务键（`slots`、`locale`、`remote`、`configForms`、`connection`、`webServer`、`tools`、`systemPrompt`、`skills`、`credentials`、`web`、`browser`）都不是关联服务键，不用改。 |
| `ctx.on()` / `ctx.once()` 第三个参数改为 `EventOptions` 对象，不再接受布尔简写（`cordis-event-options`）。 | 无关：插件只写 `ctx.on('tools/pre-execute', handler)`，不传第三参。 |
| `timer` 服务键改成 `std:timer`（`cordis-std-timer`）。 | 无关：插件不 inject `timer`。 |
| `ctx.agentLoop.create()` 改为 `ctx.agents.create()`（`agent-loop-create`）；subagent 不再导出若干辅助函数（`subagent-parent-options`、`agent-carrier`）。 | 无关：插件不创建 Agent / subagent。 |
| `@deepseek-ai/dsh-ptc-runtime` 去掉 `executionMode`、`scriptPersistence`、`replScoped` 等（`ptc-remove-execution-mode`）；`dsh-llm` 类型映射改从 `/types` 声明（`llm-type-map-declarations`）。 | 无关：只影响开发依赖的类型；`pnpm run verify` 在 0.4.0-rc.1 类型上通过（`dsh-ptc-runtime` 仍装 0.4.0-rc.1）。 |
| `workspace` / `schedule` 存储域升到版本 3、会话按 `workspaceId` 定位、`workspace/rename`（`workspace-environment`、`workspace-identity-by-id`、`workspace-client-environments`）。 | 无关：插件不读写 workspace、schedule、session。 |
| 其他（`client-commands`、`conversation-scroll-marks`、`explicit-hostid-workspace-files`、`forge-service-domains`、`input-trigger`、`session-search-*`、`transcript-width-variables` 等）。 | 无关：插件不在 Chat transcript 里渲染内容，不用 forge / session search / 自定义 Web 组合。 |

### 2.2 宿主 API 逐项核对

| 宿主接口 | 0.4.0-rc.1 状态 | 结论 |
|---|---|---|
| `@deepseek-ai/dsh-tools` 的 `defineTool` 与 `tools/pre-execute` 审批钩子 | 都存在；`events.d.ts`、`pipeline.d.ts` 与 0.3.0-rc.1 相比只有注释差异；`contracts.d.ts` 只改了文档注释 | 不变 |
| `@deepseek-ai/dsh-web` 的 `WebSearchProvider` / `WebFetchProvider` 类型 | `index.d.ts`、`types.d.ts` 与 0.3.0-rc.1 **完全相同** | 不变 |
| `@deepseek-ai/dsh-settings`、`dsh-credentials`、`dsh-client-store`、`dsh-client-ui-slots` | `lib/types` 与 0.3.0-rc.1 逐字节相同 | 不变 |
| `connection.rpc.handle(channel, handler)`（`dsh-client-connection`） | `rpc.d.ts` 与 0.3.0-rc.1 相同 | 不变 |
| `ctx.fiber.effectiveConfig` / `ctx.fiber.config`（cordis 4.3） | `fiber.d.ts` 仍在 `Fiber` 上暴露 `effectiveConfig` getter 与 `config` | 不变 |
| `configForms` 服务与 `@deepseek-ai/dsh-client-ui-settings` 的类型 | `config-form.d.ts` 仅注释里的 `remote.settings` 改写成 `remote:settings` | 不变 |
| 客户端槽位 `plugins.bundle.config`（`dsh-client-ui-plugin-manager`） | 槽位仍在，`owner: PluginConfigViewProps` 与 0.3.0-rc.1 相同；0.4.0 新增了 `plugins.bundle.settings` 等槽位 | 不变 |
| `@deepseek-ai/dsh-client-ui-primitives` 的 `Button` / `Modal` / `Switch` / `Tag` / `Tooltip` | 只有 `Button` 的 `size` 联合类型从双引号变单引号；其余类型不变 | 不变 |
| `dsh-system-prompt`、`dsh-api-remotes` | `dsh-system-prompt` 的 `index.d.ts` 增加若干枚举与注释；`remote-events.d.ts` 只有引号风格差异。插件对这两包只有 `import type {}` 或客户端包名注入 | 不变 |

## 3. 升级到 0.4.0 后测试与开发依赖

- 开发依赖整体升到 `@deepseek-ai/dsh-*@0.4.0-rc.1`，cordis `~4.3.0`，cordis-plugin-group / include `1.3.0`，cosmokit `~1.11.0`，schemastery `~3.21.0`（React 19.3 不变）。
- `pnpm run verify`（typecheck、`test:peers`、build、1374 条单元测试、client bundle 检查、文档链接检查）在 0.4.0-rc.1 类型上全部通过。测试改动只是让 settings 的 mock 上下文把凭据命名空间同时挂在 `ctx.get` 上（与真实宿主一致），另加一条解析顺序的单元测试。

## 4. 验证方式与限制

- **隔离宿主**：`@deepseek-ai/dsh@0.4.0-rc.1` 装在工作区下的隔离前缀（不碰生产 `~/.dsh`），把本分支打出的 tgz 经 `file:` 装进一个 headless profile，用 fork 上的兼容性 harness（`test/compat/run-compat.sh`，不在本次提交里）驱动一轮带 mock 模型、`web_call cache.stats` 的回合，拿到 completed 的工具结果。
- **没有测到的**：Web profile 的设置卡片私有 RPC 通道（`connection.rpc.handle`）、客户端 bundle 在 0.4.0 Web 里的渲染（`remote:credentials` 注入是否解析成功只能靠真实 Web 宿主）、`ctx.deepseekAuth` 宿主凭据路径、与 `@anweat/dsh-browser` 同装（声明支持 DSH 0.4.0 的 browser 版本尚未发布）。这些要在真实 Web 宿主上补验。
- **后续（2027-01-02）**：发版前在 `0.4.0-rc.2` 上补验了其中三项：设置卡片通道、客户端 bundle 与凭据读写、和 `@anweat/dsh-browser` 0.3.3 同装，都通过，见 [验证记录](./validation/2027-01-02-dsh-0.4.0-rc.2.md)。`ctx.deepseekAuth` 仍没有测。开发依赖也升到了 `0.4.0-rc.2`；插件版本定为 0.3.3。
- 记录见 [验证记录](./validation/2026-12-27-dsh-0.4.0-rc.1.md)。
