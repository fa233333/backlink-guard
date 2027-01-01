# BacklinkGuard

**合并文档改动前，找出哪些外部链接会失效。**

[![持续集成](https://github.com/fa233333/backlink-guard/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/fa233333/backlink-guard/actions/workflows/check.yml) · [English](README.md) · [离线演示](#跑一次演示) · [接入 GitHub Actions](#在合并前检查) · [最新版本](https://github.com/fa233333/backlink-guard/releases/latest)

你改了一个小标题，文档构建顺利通过。之前有人在 GitHub Issue 中贴了 `/setup/#linux`，读者今天点进去，还能跳到那一节吗？

BacklinkGuard 从 Markdown 教程、Issue、PR 和评论中提取链接，用同一份清单检查改动前后的两份静态站点。报告会列出失效的页面或锚点、引用它们的文件和行号，并区分这次改动引入的问题与历史断链。

## 一次文档迁移会影响多少条引用

[离线示例](examples/demo)收录了 7 条引用，指向 6 个不同目标。一次页面迁移和一次标题改名，让其中 **3 条引用失效**。

| 引用来源 | 失效原因 | 在文档站中修复 |
| --- | --- | --- |
| [社区教程第 3、5 行](examples/demo/guide/README.md#L3-L5) | 安装页换了地址，两处链接都指向旧页面 | [把 `/install/` 重定向到 `/start/install/`](examples/demo/head-fixed/redirects.json) |
| [示例 Issue #42](examples/demo/threads.jsonl) | 设置页还在，原来的 `#linux` 锚点消失了 | [保留 `#linux` 和 `#linux-setup` 两个锚点](examples/demo/head-fixed/setup/index.html) |

修复后，**新增失效从 3 条降到 0 条**。教程和 Issue 中的这三处引用都保留了原来的网址。`/legacy/` 在改动前就已经失效，报告会标明这条历史断链，`--fail-on new` 允许检查通过。

<details>
<summary>展开示例报告，查看引用位置和跳转路径</summary>

![两条引用指向已移动的页面，另一条引用指向缺失的锚点](docs/demo-report.png)

</details>

还可以查看 [fides 文档迁移的本地复现记录](docs/replay-fides.md)。从该项目重定向 PR 中选取的 6 个旧网址，在迁移后全部失效，补上重定向后全部恢复。

本项目通过 git tag 分发，不发布到 npm。

## 跑一次演示

需要 Node.js 22 或更高版本。安装依赖后，演示可以离线运行。

```bash
git clone https://github.com/fa233333/backlink-guard.git
cd backlink-guard
npm ci
npm run build
npm run demo
```

在仓库根目录执行以下命令，生成供阅读的 `report/report.md` 和供脚本处理的 `report/report.json`。

```bash
node dist/cli.js check --config examples/demo/config.json --base examples/demo/base --head examples/demo/head --out report --fail-on new
```

这个示例故意保留了断链，所以退出码为 `1`。把 `--head` 改成 `examples/demo/head-fixed` 再运行，退出码就会变为 `0`。配置或输入有误时，退出码为 `2`。

未提供 `--fail-on` 或 `--max-unknown-ratio` 时，检查只写报告并以 0 退出。`--fail-on` 可取 `new`、`new-unknown`、`unknown`、`empty`，也可以写成 `new,new-unknown` 这样的组合。`--max-unknown-ratio` 接受 0 到 1 的小数，未知引用比例大于该值时失败。`backlink-guard --version` 打印软件包版本。

## 在合并前检查

1. 把基准版本和待合并版本的文档分别构建到两个目录。
2. 准备一份可信的外部引用清单。两次检查使用同一份清单，避免让外部提交者在 PR 中改写它。
3. 参考[示例配置](examples/demo/config.json)，将 `site` 改为带路径前缀的文档站地址，让 `sources` 指向 Markdown 目录或 [JSONL 文件](examples/demo/threads.jsonl)。配置里的相对路径从配置文件所在目录算起，命令行路径从当前工作目录算起。
4. 参照[只读工作流模板](examples/pr-check.yml)接入 GitHub Actions。设置 `fail-on: new` 后，新增断链会让检查失败。留空时只生成报告。

Action 将报告写入 `backlink-guard-report/`，通过 `new-failures`、`unknown` 和 `report-path` 输出新增失效数量、待核实数量和报告路径。设置 `fail-on: new,new-unknown` 还会在原本有效的链接变为待核实时让检查失败。

## 采集 GitHub 引用

把 `owner/name` 换成目标仓库。采集 Issue、PR 和普通评论时需要联网，可以通过 `GITHUB_TOKEN` 提供令牌。

```bash
node dist/cli.js collect --repo owner/name --out threads.jsonl --limit 100 --state collect-state.json
```

达到上限但尚未采集完成时，命令以退出码 2 结束。保留两个文件，调大 `--limit` 后重新运行。上限包含已保存的记录。完成后的断点会复用已有快照。重新采集时，请给输出文件和断点文件分别指定新路径，以免覆盖旧数据。将配置中的 JSONL 来源指向 `threads.jsonl`，后续检查就能离线复用这份清单。

省略 `--state` 时，采集完成或达到指定上限后才会替换输出文件。请求失败时会保留原快照。并行采集请使用不同的输出和断点文件。

## 限制

- 检查范围限于所提供来源中指向文档站的绝对链接。检查器会跳过代码示例，识别 HTML 的 `id` 和 `a[name]` 锚点。
- 最多跟踪 8 次跳转。
- 支持浏览器的 `#top` 回退，并单独检查 `#linux:~:text=Linux` 中的 `linux` 锚点。离线检查不验证文本高亮；没有可用回退锚点时，结果保持待核实。
- 不爬全网，不修改其他仓库。
- 跨站跳转保持待核实。

[配置与报告格式](docs/format.md) · [工作原理](docs/architecture.md) · [已知限制](docs/limits.md) · [贡献指南](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
