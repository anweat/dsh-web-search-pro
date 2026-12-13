# 插件市场索引

这里放一份 DSH 插件市场索引（`index.json`，格式 1），列出 anweat 发布的两个插件：

| 插件 | npm 包 | 说明 |
| --- | --- | --- |
| Web Search Pro | `dsh-web-search-pro` | 多来源搜索、证据包、抓取 |
| DSH Browser | `@anweat/dsh-browser` | 浏览器运行时 |

两个插件都从 npm 取：生成器列出每个发布过、声明了 `dsh.bundle`、没有被弃用的版本，每个版本带上它的 `engines.dsh`（没有时取各 dsh peer 范围的交集）。宿主按 `engines.dsh` 判断哪个版本能装。

## 在 DSH 里使用

DSH 0.3.0 起，插件市场在实验性插件里：

1. `插件 → 实验性插件 → 自定义插件索引`（`@deepseek-ai/dsh-experimental-plugin-market-bundle`），打开详情页里的开关。
2. 插件页多出“发现”标签，点“添加索引源”，填：

   ```text
   git+https://github.com/anweat/dsh-web-search-pro.git?path=market%2Findex.json
   ```

   这是 Git 来源：宿主从仓库的默认分支读 `market/index.json`（GitHub 仓库走 `raw.githubusercontent.com`），不需要 GitHub Pages。要固定到某个分支或 tag，加 `&ref=<名字>`，名字里的 `/` 写成 `%2F`。

3. 列表里出现两个插件，点“安装”，确认后从 npm 安装；装完点“立即启用”。每个版本带 `engines.dsh`，宿主据此判断兼容性。

## 重新生成

`index.json` 由上游 deepseek-harness 的参考生成器 `apps/plugin-market-generator` 生成。它没有发布到 npm，`build.mjs` 从本地的 deepseek-harness 检出里按 tag 导出它的源码（`git archive`，不改动检出），把它的两个 workspace 依赖换成 npm 上同版本的包，然后运行：

```sh
node market/build.mjs --dsh ~/codeproject/dsh-dev/platform/deepseek-harness --tag dsh-v0.3.0-rc.1
```

- 来源清单是 `plugins.txt`，一行一个 npm 包。
- 生成器只下载和读取包，不安装、不运行插件代码；依赖安装时禁用脚本。
- 脚本会去掉 `GITHUB_TOKEN`，所以不访问 GitHub API，索引里没有星标数。
- 只写 `market/index.json`（图标过大时还有 `market/icons/`）；缓存放在临时目录，运行完删除。

发布新版本到 npm 之后重新生成一次，再提交。`index.json` 里的显示名称、简介和图标来自包里的 `locale/en.json`（`meta.title`、`meta.description`）和 `package.json` 的 `icon`；dsh-web-search-pro 从 0.3.1 起带这些字段，之前的版本显示包名。`@anweat/dsh-browser` 到 0.3.1 还没有这两样（包里没有 `locale/*.json` 的 `meta`，`package.json` 没有 `icon`），索引里显示包名和生成的默认图标；它发布带这些字段的版本后，重新生成一次即可。

## 放在哪里

现在的方案：索引放在本仓库 master 的 `market/index.json`，用上面的 Git 来源添加。不用开 GitHub Pages，也不用新建仓库；和插件代码一起评审、一起改。

以后可以换成：

- `https://raw.githubusercontent.com/anweat/dsh-web-search-pro/master/market/index.json`：同一份文件的 HTTPS 地址，给只接受 HTTPS 索引的宿主或工具用。
- gh-pages 分支或 GitHub Pages：需要一个稳定的网页地址时再开。
- 单独的索引仓库（例如 `anweat/dsh-plugins`）：插件更多、或者 dsh-browser 想独立维护索引时再建。换过去时把 `plugins.txt` 和 `build.mjs` 一起搬走，这里留一句指向新地址。
