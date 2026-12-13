# 自有平台

> 适用版本：dsh-web-search-pro 0.2.4 之后 · [返回 README](../../README.md) · [文档索引](../README.md)

自有平台是你自己能用、要登录的站点：公司系统、自建服务、订阅的数据库。公网域名也算，和网络位置无关。它和普通的登录搜索不同在三点：

1. **限速按环境定**：不是一律不限，也不是统一的默认值，由你和 agent 商量后定下来，由本插件执行；
2. **登录可能有特殊规则**：比如 SSO 跳到另一个域名，或者要看某个页面才知道还登着没有；
3. **有指定的路径**：搜索入口不一定是一个 `?q=` 模板，可能是一个接口。

所以每个自有平台有一份**说明文件**，由 agent 来写：探索站点之前先问你方向和要点，之后边用边补充。它和 `customPlatforms`（settings.yaml 里的单个 URL 模板）互不相干，后者保持不变。

## 需要什么

- dsh-browser 里有一份 **AuthProfile（登录文件）**，`allowedDomains` 覆盖这个平台的所有域名。哪些站点能带登录，始终由你的登录文件决定，agent 不能扩大范围。需要 dsh-browser 提供 `authProfileView`（较新的版本）；没有的话，不绑定登录文件的平台仍可建，带 `authProfile` 的会报错并说明 dsh-browser 太旧。
- 保存登录文件：`node scripts/save-login.mjs --url <登录页> --domains <域名1,域名2> <登录文件路径>`。只保存这些域名的 cookie 和存储，合并规则同 [平台登录态](./platform-login.md#搜索页平台authprofile-与-browserbindings)。登录失效时，搜索结果的第一行会给出这条命令（绝对路径）。

## 用法

动作都在 `platforms` 组里。读的不审批，写的和 `rules.upsert` 一样按 `automationMode` 审批。

| 动作 | 作用 |
|---|---|
| `platforms.list` | 每个平台一行：名字、一句话简介、登录状态、限速是否已定、入口。`web_index` 里也显示 |
| `platforms.guide {id}` | 说明全文（方向要点、路径、搜索方法、登录规则、限速、注意事项、待确认）、入口、限速、登录规则、最近一次限流、版本历史 |
| `platforms.try {id, entry?, query}` | 试跑一个入口：解析到几条，加第一条的标题和链接，别的都不返回；遵守限速 |
| `platforms.create {id, name, summary, domains, authProfile?, loginUrl?}` | 新建。`authProfile` 给了，`domains` 必须都在那份登录文件的 `allowedDomains` 里；`id` 不能和内置来源或 `customPlatforms` 的键重名 |
| `platforms.update {id, name?, summary?, domains?, authProfile?, loginUrl?}` | 改基本信息；`authProfile` / `loginUrl` 传空串清除 |
| `platforms.direction {id, find, paths, login, traffic}` | 记下**用户**对四个问题的回答：找什么、哪些空间或路径重要、登录有什么讲究、环境能承受多大访问量（各不超过 2000 字；用户说不清楚就写“用户：不清楚”，但要先问过）。写成“方向要点”一节的四行，再次调用即替换 |
| `platforms.note {id, section, text, mode}` | 写一节：`paths` 路径、`search` 搜索方法、`login` 登录规则、`rate` 限速、`notes` 注意事项、`open` 待确认；`replace` 替换，`append` 追加。每节最多 8000 字，全文 32000 |
| `platforms.entry {id, name, ...}` | 写或替换一个入口，`remove: true` 删除，见下 |
| `platforms.rate {id, concurrency?, minGapMs?, perMinute?}` | 设限速，只改传入的字段 |
| `platforms.login {id, checkUrl?, loggedInMarker?, loggedOutMarker?}` | 登录规则 |
| `platforms.revert {id, version}` / `platforms.remove {id}` | 回退到某一版（存成新版本）/ 删除 |

每次写入存一个新版本（保留最近 50 版），当前版本是最新的一版。运行时的信息（最近一次限流、最近一次登录结果）单独存，不进版本。

### 入口

- `html`：`url` 是带 `{query}` 的模板，`item` / `title` / `link`（可选 `text`）是页面里的 CSS 选择器。
- `json`：`url` 是接口，`items` 是结果数组的点路径（`$` 表示根），`title` / `link`（可选 `text`）是单个结果里的点路径。按 GET 经 `browser.render` 带登录文件读，把页面文本当 JSON 解析；回复不是 JSON 时报错并给出开头的内容。
- 入口和 `checkUrl` 的网址必须在平台的 `domains` 上。

### 用起来

- `search.run {platform: <id>, entry?}`：只有一个入口时可以省略 `entry`。和别的平台一样可以加 `task` 得到证据包。自有平台的结果不走缓存。
- `read.fetch`：网址在平台域名上、平台有 `authProfile` 时，只经 dsh-browser 的 `render` 带登录文件读（不交给 Jina、不做无登录请求，私有地址也一样），按平台的限速排队；其余网址照旧。没有 `authProfile` 的平台读法不变，但仍按它的限速排队。

## 先问方向，再探索

四个方向要点没有全部由用户回答并记录的平台处于“等待方向要点（缺 …）”：`read.fetch` / `read.snapshot` 读它域名下的网址、`platforms.try`、`search.run platform=<id>` 都在发出任何请求之前被拒绝，错误码 `PLATFORM_NEEDS_DIRECTION`，要求 agent 先问你四个问题（找什么；哪些空间或路径重要；登录有什么讲究；环境能承受多大访问量）并结束这一轮。你答复后，agent 用 `platforms.direction` 记下；只说了“找什么”的第一条消息不够。`platforms.note` 不能写 `direction` 节。访问量的回答不会自动设置限速：要用 `platforms.rate` 另行定下，没定就是一次一个请求。`platforms.list` / `platforms.guide` / `web_index` 会标出缺哪几点。

读到平台自己的登录页（网址是 `loginUrl`，或路径像 `/login`、`/signin`、`/sso`）时，页面是登录页不算登录文件失效：照常返回并附一句说明，不上报“需要登录”。`read.snapshot` 读平台域名下的网址时和 `read.fetch` 一样：带平台的登录文件、`pacedBy: 'caller'`、按平台限速排队（`read.snapshot` 本来就没有 `authProfile` 参数，所以不存在冲突）。

## 限速

由本插件执行，dsh-browser 的 `siteTurn` 只管 OpenCLI 的 profile。

- 没定策略时：一次一个请求，不设间隔。`minGapMs` 从上一个请求**完成**起算（同时也不早于它开始后的间隔），所以站点那边看到的间隔不会小于设定值。
- 带登录文件的平台，每次 dsh-browser 调用都带 `pacedBy: 'caller'`：浏览器不再自己重试 429 / 5xx、也不做按主机的延迟，速率只由这里管（旧版浏览器忽略这个选项）。
- 定了以后：`concurrency`（同时几个）、`minGapMs`（两次请求开始之间的最小间隔）、`perMinute`（任意 60 秒里最多开始几个）。
- 遇到 HTTP 429 / 503 或明显的限流页面（判断依据：搜索页的状态、`render` 回报的 `status`、错误信息里的 HTTP 状态、短页面里的限流提示）：第一次回应就退避，30 秒起每次加倍，最多 5 分钟；期间新的请求立刻失败，不去访问站点。结果里会写明“和用户商量后用 `platforms.rate` 定下来”，事件记在 `platforms.guide` 里。不会自动改说明文件。

## 登录

判断“需要登录”：落到了登录页、HTTP 401 / 403、跳到 `loginUrl`，或 `login.checkUrl` 显示 `loggedOutMarker` / 缺少 `loggedInMarker`。检查页只在搜索或读取看起来不对时才打开（没有结果、像登录墙的页面）。

- 结果以 `auth:<AuthProfile>` 为名报给 dsh-browser（`reportLoginOutcome`），设置卡片里的登录状态能看到。
- 需要登录时，第一行是建议：`建议登录：<名称> — 登录文件已失效。登录页 <地址>；重新保存登录文件：<命令>`。命令来自 dsh-browser 的 `loginHelp`，换成了本包脚本的绝对路径。
- `sources.status` 多一行：`自有平台: wiki 可用 · jira 需要登录（登录文件已失效）`。

## 和 agent 一起接入

技能文件 `references/platforms.md` 写明了流程：先问你方向要点（找什么、哪些空间和路径重要、登录有什么讲究、这个环境能承受多大访问量），记进“方向要点”，再探索；边探索边记路径和搜索方法；写入口并用 `platforms.try` 试跑；拿不准的写进“待确认”再来问你；限速要和你谈过之后才定；以后每次用到都会补充和修正。

## 在设置卡片里

设置卡片有一个“自有平台”分组（在“agent 修改”前面）。它通过插件的私有通道读写，所以宿主要给插件开通道；没有时分组会说读不到。

- **列表**：每个平台一行，显示名称和 id、简介、登录状态灯（可用 / 需要登录 / 未验证 / 未绑定登录文件，和 `sources.status` 同一套说法）、限速是否已定、入口数。四个方向要点没记全的，标出“等待方向要点：缺 …”。还没有平台时，分组说明“agent 会在你要求接入网站时创建”，并指向本页。
- **展开一行**：方向要点四项、说明文件各节（只读，保留换行，长的折叠）、入口、登录规则、最近一次限流，以及版本历史（版本、时间、备注）。
- **你能改的**：
  - **方向要点**：四项都要填，保存后记为新版本，备注 `card: direction`。
  - **限速**：同时请求数、最小间隔、每分钟上限；留空 = 未定，三项都留空就回到“一次一个请求、不设间隔”。备注 `card: rate …`。
  - **回退到此版**：确认后存成新版本（备注 `card: reverted to version N`），历史不删。
  - **删除平台**：确认后删除说明文件、入口、历史和运行状态；登录文件不动。
- **说明文件的其他节和入口在卡片上只读**，由 agent 写。
- 卡片上的写入是你自己点的，不经过 agent 的审批（`automationMode`）；但检查和 agent 动作完全一样（四项非空、限速范围、版本存在），不合格的会在弹窗里原样给出原因。agent 之后读 `platforms.guide` 的历史，能看到哪些版本是你从卡片改的。
