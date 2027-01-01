# 兼容范围与 peer 范围

> 适用版本：dsh-web-search-pro 0.3.3 · [返回 README](../../README.md) · [文档索引](../README.md)

## 当前版本一览

| 项 | 范围 |
|---|---|
| dsh-web-search-pro | `0.3.3` |
| DSH 宿主（`engines.dsh`，与 dsh peer 同一范围） | `>=0.2.0-rc.2 <0.2.1-0 \|\| >=0.2.1-rc.2 <0.2.2-0 \|\| >=0.2.2-rc.1 <0.2.3-0 \|\| >=0.3.0-rc.1 <0.3.1-0 \|\| >=0.4.0-rc.1 <0.4.1-0`；实测 `0.2.0-rc.2`、`0.2.1-rc.3`、`0.2.1-rc.4`、`0.2.1-rc.5`、`0.2.2-rc.1`、`0.2.2-rc.5`、`0.3.0-rc.1`、`0.3.0-rc.5`、`0.4.0-rc.1`、`0.4.0-rc.2` |
| cordis（peer） | `~4.0.4 \|\| ~4.1.0 \|\| ~4.2.0 \|\| ~4.3.0`（0.2.0 线宿主带 4.0.4、0.2.1 线带 4.0.5、0.2.2 线带 4.1.x、0.3.0 线带 4.2.x、0.4.0 线带 4.3.x） |
| 可选配套 `@anweat/dsh-browser` | `^0.2.0 \|\| ^0.3.0`：0.2.0 线宿主上用 `0.2.0` / `0.2.1` / `0.2.2`，0.2.1 线宿主上必须是 `0.2.2` 起，0.2.2 线宿主上请用 `0.2.3` 或更新，0.3.0 线宿主上要用声明支持 DSH 0.3.0 的版本，0.4.0 线宿主上必须是 `0.3.3` 起（旧版的 peer 会被安装闸门拒绝） |
| 仍在 DSH 0.1.x 宿主或 dsh-browser 0.1.x 的用户 | 固定使用 `dsh-web-search-pro@0.1.15`（不再更新） |

**`engines.dsh`（0.3.1 起）**：`package.json` 的 `engines.dsh` 集中声明支持的 DSH 范围，写法与每个 `@deepseek-ai/dsh-*` peer 逐字相同。DSH 0.2.1-rc.2 起的宿主组装时只看 `engines.dsh`（有它就不再逐个检查 peer，预发布版本参与比较）；0.2.0-rc.2 宿主不认识它，仍看 peer；npm / pnpm 解析依赖只看 peer，所以 peer 保留。插件市场索引（[market/README.md](../../market/README.md)）也从这个字段读出每个版本的兼容范围。`pnpm run test:peers` 检查 `engines.dsh` 存在、与所有受管 peer 一致、放行全部基线并拒绝全部拒绝列表。`@anweat/dsh-browser` 用同一写法。

各版本的兼容范围变迁见 [CHANGELOG 的“兼容与发布通道（历史）”](../../CHANGELOG.md#兼容与发布通道历史)。

## 支持范围

**支持范围**：DSH `>=0.2.0-rc.2 <0.2.1-0 || >=0.2.1-rc.2 <0.2.2-0 || >=0.2.2-rc.1 <0.2.3-0 || >=0.3.0-rc.1 <0.3.1-0 || >=0.4.0-rc.1 <0.4.1-0`，已在真实宿主上验证 `0.2.0-rc.2`、`0.2.1-rc.3`、`0.2.1-rc.4`、`0.2.1-rc.5`、`0.2.2-rc.1`、`0.2.2-rc.5`、`0.3.0-rc.1`、`0.3.0-rc.5`、`0.4.0-rc.1`、`0.4.0-rc.2`；`0.2.0-rc.1`、`0.2.1-alpha.x`、`0.2.1-rc.1`、`0.2.2-alpha.x`、`0.2.3-alpha.x`、`0.3.0-alpha.x`、`0.3.1`、`0.4.0-alpha.x`、`0.4.1` 及以上都被拒绝。可选配套浏览器插件 `@anweat/dsh-browser ^0.2.0 || ^0.3.0`（0.3.0 线宿主上要用 `0.3.0` 起，0.4.0 线宿主上必须是 `0.3.3` 起）：0.2.0 线宿主上用 Browser `0.2.0` / `0.2.1` / `0.2.2`，0.2.1 线宿主上必须是 `0.2.2` 起（旧的 0.2.0 / 0.2.1 的 peer 只含 `<0.2.1-0`，会被 0.2.1 线宿主的安装闸门拒绝，并且**整次安装作废**，插件也不会装上）。

## 不再支持的旧线

**不再支持 DSH 0.1.x 宿主线，也不再支持旧的 dsh-browser 0.1.x 线；仍在这两条线上的用户请停留在 dsh-web-search-pro 0.1.15。**

- DSH 0.1.x 宿主：peer 范围不再包含它，`dsh plugin add` 会因 peer 不满足而拒绝，或在组装期点名报 `incompatible`。本插件已去掉为旧宿主保留的兼容分支。
- 旧 dsh-browser 0.1.x：浏览器是可选依赖，本插件仍会**识别**它但不会驱动它。服务对象没有版本字段，所以以形状判定：不带任何 0.2 才有的方法（`observe` / `listTargets` / `sessionState`）即视为旧线。检测到旧线时：
  - `read.snapshot`、`read.fetch mode=playwright`、浏览器平台与 OpenCLI 平台返回 `CAPABILITY_UNAVAILABLE`：`dsh-browser 0.1.x is not supported by web-search-pro 0.2+; upgrade to @anweat/dsh-browser ^0.2.0`；
  - `read.fetch mode=auto` 不再尝试浏览器渲染，静默跳过（全部后端失败时，错误说明里会写明原因）；
  - `sources.status` 显示 `browser: legacy (unsupported)`；系统提示不加浏览器那一行；旧服务上的 `automationMode` 不参与写操作审批（按没有 Browser 处理，`standard` 下询问）；
  - 其他一切（网页搜索、证据管线、非浏览器平台、缓存、历史）照常工作。

## peer 范围的写法

**peer 范围的写法**与 `@anweat/dsh-browser 0.2.x` 完全一致：每个 `@deepseek-ai/dsh-*` peer 都是五段并联的范围 `>=0.2.0-rc.2 <0.2.1-0 || >=0.2.1-rc.2 <0.2.2-0 || >=0.2.2-rc.1 <0.2.3-0 || >=0.3.0-rc.1 <0.3.1-0 || >=0.4.0-rc.1 <0.4.1-0`，cordis 为 `~4.0.4 || ~4.1.0 || ~4.2.0 || ~4.3.0`。

- 宿主的组装期校验用的是 `semver.satisfies(host, range, { includePrerelease: true })`；真正决定装机成败的是 npm/pnpm 的**默认** semver：预发布版本只有在某个比较符自带同号（同 major.minor.patch）预发布时才被判为满足。五段各自的下界（`>=0.2.0-rc.2`、`>=0.2.1-rc.2`、`>=0.2.2-rc.1`、`>=0.3.0-rc.1`、`>=0.4.0-rc.1`）自带同号预发布，是**承重**的，必须保留；写成 `>=0.2.0-rc.2 <0.2.2-0` 这类跨线的单段范围会过宿主校验、却让 `dsh plugin add` 报 ERESOLVE。与 `@anweat/dsh-browser` 必须声明同一套策略，否则两者互为 peer 时会出现 ERESOLVE。
- 段与段之间留了缝：`0.2.1-alpha.1` ~ `0.2.1-rc.1`、`0.2.2-alpha.x`、`0.2.3-alpha.x`（0.3.0 的前身）、`0.3.0-alpha.x`、`0.4.0-alpha.x`、`0.3.1-rc.x` 没有验证过，两种解析模式都拒绝。上界是 `<0.2.3-0` 而不是 `<0.2.3`：后者放行 `0.2.3-alpha.1` 这类 0.2.3 的预发布。收口后，若 0.2.3 真出现破坏，会在**组装期**直接报 `is incompatible with dsh 0.2.3` 并点名，而不是拖到用户机器上变成运行期怪错（`0.1.5 → 0.1.7` 曾一次性打断所有按 `0.1.5-alpha.1` 构建的插件）。
- cordis：0.2.0-rc.2 宿主依赖 `~4.0.4`，0.2.1-rc.x 依赖 `~4.0.5`，0.2.2-rc.1 依赖 `~4.1.0`，0.3.0-rc.1 依赖 `~4.2.0`，0.4.0-rc.1 依赖 `~4.3.0`。干净安装时前两条线都解析到 4.0.5（有锁文件的 rc.2 宿主可能是 4.0.4），0.2.2-rc.1 是 4.1.0，0.3.0-rc.1 是 4.2.0，0.4.0-rc.1 是 4.3.0。peer 写 `~4.0.4 || ~4.1.0 || ~4.2.0 || ~4.3.0` 容纳这五个，挡住 4.4.0 起。schemastery 的 peer `^3.18.5` 不变：0.2.0 / 0.2.1 线宿主解析到 3.18.5，0.2.2-rc.1 解析到 3.19.0，0.3.0-rc.1 解析到 3.20.0，0.4.0-rc.1 解析到 3.21.0，都在范围内。
- **cordis 4.1 改了 `Fiber.config` 的含义**：4.0.x 上它是解析后的配置，4.1 上是原始输入（没写配置时为 `undefined`、表达式不求值），解析后的对象改放 `fiber.effectiveConfig`。插件读 `ctx.fiber.effectiveConfig ?? ctx.fiber.config`（`src/fiber-config.ts`），两条线都正确；不要再直接读 `ctx.fiber.config`。
- **设置卡片的私有通道（0.2.2 线）**：宿主 0.2.2-rc.1 的 `connection.rpc.handle()` 对外部插件抛错（根因：宿主 `dsh-client-connection` 的 `register()` 读 `owner.webServer`，而 cordis 4.1 按服务**定义处**（Connection 插件，它没有声明 `webServer`）检查 `inject`；cordis 4.0.x 不检查）。插件现在经派生上下文 `ctx.extend({ webServer: ctx.get('webServer') })` 调 `connection.rpc.handle`：`rpc` getter 捕获的 `owner` 就是这个派生上下文，`owner.webServer` 作为自有属性可读，不触发检查（`src/rpc.ts`）。只用公开的 Context API，**不依赖宿主的私有方法**；三条宿主线（0.2.0-rc.2、0.2.1-rc.5、0.2.2-rc.1）用同一写法，已在三个真实宿主上验证。做法来自 [anweat/dsh-browser#49](https://github.com/anweat/dsh-browser/issues/49)（@shuaigekda）。挂载失败时插件在控制台打一行警告（通道没挂上，卡片的实时状态 / agent 修改面板 / CLI 试运行不可用），其余功能不受影响。
- **0.3.0 线**：插件运行时代码没有改动。宿主改动里与插件相关的几处都已核对：工具注册仍是 `ctx.tools.register(defineTool(...))`（0.3.0 删的是 `register(tool, { when })`、`schemas()` 等），`tools/pre-execute` 的 `ask` 拒绝改为带结构化错误码（`APPROVAL_UNAVAILABLE` 等）、行为不变，`fiber.effectiveConfig` 在 cordis 4.2 上仍在，设置卡片通道在 0.3.0 里改为 `owner.get('webServer')` 读取、插件的派生上下文写法照常可用，客户端模块表改为 React 19、插件的 React 一直是 external，因此不受影响。0.3.0 宿主（与 DSH 自身）要求 Node `^24.22.3 || >=26.13.1`。详见 [DSH 0.3.0 变更分析](../dsh-0.3.0-analysis.md) 与 [验证记录](../validation/2026-12-13-dsh-0.3.0-rc.1.md)。
- **0.4.0 线**：宿主改为 cordis 4.3（`~4.3.0`）与 schemastery 3.21（`~3.21.0`）。唯一需要改的插件代码是**关联服务键**：cordis 4.3 起 `remote.<namespace>` 这类子服务改名为 `remote:<namespace>`（`connection.authentication` → `connection:authentication`、`uiSession.sessionStatus` → `uiSession:sessionStatus` 同理）；`ctx.remote.<namespace>` 属性访问不变。0.4.0 暂时在 `inject` / `ctx.get` 等键名入口把 `.` 静默归一化成 `:`，所以旧写法还能跑，但官方说后续版本会移除这层兼容；而 cordis 4.2（0.2.x / 0.3.0 线）又只认点号写法。所以客户端不再把凭据命名空间写进静态 `inject`：`src/client/credentials-remote.ts` 运行时先解析 `remote:credentials`、再回退 `remote.credentials`，`src/client/index.ts` 用 `ctx.inject([key])` 对两个键都挂等待（4.2 上冒号那个只是静默 pending），命名空间出现后重新读取凭据状态。其余 0.4.0 变更与本插件无关（`ctx.on` 的布尔 `prepend` 简写——插件不传；`timer` 服务改名 `std:timer`——插件不用；`ctx.agentLoop.create()` 改 `ctx.agents.create()`——插件不创建 Agent；workspace / schedule 存储升版——插件不读写）。宿主 API 逐项核对：`dsh-web` 类型与 0.3.0 完全相同，`dsh-settings` / `dsh-credentials` / `dsh-client-store` / `dsh-client-ui-slots` 的 d.ts 无变化，`dsh-tools` 的差异只在注释，`connection.rpc.handle(channel, handler)` 签名不变，`fiber.effectiveConfig` 在 cordis 4.3 仍在，客户端槽位 `plugins.bundle.config` 的 owner 类型与 UI 原语 props 不变。详见 [DSH 0.4.0 变更分析](../dsh-0.4.0-analysis.md) 与验证记录 [0.4.0-rc.1](../validation/2026-12-27-dsh-0.4.0-rc.1.md)、[0.4.0-rc.2](../validation/2027-01-02-dsh-0.4.0-rc.2.md)（后者含 Web 设置卡片、凭据读写和与 `@anweat/dsh-browser` 0.3.3 同装）。
- 范围只表示「测过哪些」，不等于承诺不破坏；真正的防线是每换一个 DSH 版本重跑一遍这套验证。`pnpm run test:peers`（已并入 `pnpm verify`）用两种解析模式逐个断言受管 peer：`0.2.0-rc.2`、`0.2.1-rc.2` ~ `rc.5`、`0.2.2-rc.1`、`0.3.0-rc.1`、`0.4.0-rc.1`、`0.4.0-rc.2` 必须通过，`0.1.7-rc.2`、`0.2.0-rc.1`、`0.2.1-alpha.5`、`0.2.1-rc.1`、`0.2.2-alpha.1`、`0.2.3-alpha.4`、`0.2.3-rc.1`、`0.3.0-alpha.1`、`0.3.1-rc.1`、`0.4.0-alpha.1`、`0.4.0-alpha.3`、`0.4.1-alpha.2`、`0.4.1-rc.1` 必须被拒绝，cordis `4.0.4` / `4.0.5` / `4.1.x` / `4.2.x` / `4.3.x` 通过、`4.4.0` 拒绝；并自带 `--selftest` 已知行为自校验（含五段范围的缝）。0.3.3 起开发依赖固定在 `0.4.0-rc.2`（cordis `~4.3.0`、schemastery `~3.21.0`、cosmokit `~1.11.0`、cordis-plugin-group / include `1.3.0`、React 19.3，单元测试跑在这一套类型上；0.3.0 ~ 0.3.2 是 `0.3.0-rc.1`，0.2.4 及以前是 `0.2.1-rc.3`）；其他宿主靠真实宿主验证，不靠第二套 devDependencies。只提 dsh 包而不提 schemastery 会让声明文件生成报 `TS2742`（同一个包的两个版本并存）。
