# BacklinkGuard

文档构建通过了。你刚刚弄坏了哪些外部链接？

BacklinkGuard 用同一份外部引用清单，对比文档站变更前后的静态构建产物。报告会区分新增失效、历史失效、已修复、仍然有效和待核实的引用。检查范围仅限你提供的来源。

本项目通过 git tag 分发，不发布到 npm。

## 跑一次演示

需要 Node.js 22 或更高版本。项目的自动化检查使用 Node.js 24。

```bash
git clone https://github.com/fa233333/backlink-guard.git
cd backlink-guard
npm ci
npm run build
npm run demo
```

演示会离线检查 `examples/demo` 中的 7 条引用，涉及 6 个不同目标。修复前有 3 条新增失效，修复后为 0。下面的截图使用示例数据。

## 检查两个版本

在仓库根目录运行下面的命令，生成 `report/report.json` 和 `report/report.md`。

```bash
node dist/cli.js check --config examples/demo/config.json --base examples/demo/base --head examples/demo/head --out report --fail-on new
```

这里的 `--fail-on new` 会让示例在发现新增失效时以退出码 1 结束。把 `--head` 改成 `examples/demo/head-fixed` 可验证修复结果，退出码为 0。配置或输入错误的退出码为 2。

检查自己的站点时，请用同一份可信的外部引用清单对比两个构建目录。配置文件中的相对路径以配置文件所在目录为准，命令行路径以当前目录为准。参见[配置和 JSONL 示例](docs/format.md)。

![BacklinkGuard 演示报告](docs/demo-report.png)

未提供 `--fail-on` 或 `--max-unknown-ratio` 时，检查只写报告并以 0 退出。`--fail-on` 可取 `new`、`new-unknown`、`unknown`、`empty`，也可以写成 `new,new-unknown` 这样的组合。`--max-unknown-ratio` 接受 0 到 1 的小数，未知引用比例大于该值时失败。`backlink-guard --version` 打印软件包版本。

## GitHub Action

`fail-on` 为空时只报告。可选的严格配置是 `fail-on: new,new-unknown`。`max-unknown-ratio` 默认关闭。Action 会设置 `new-failures`、`unknown` 和 `report-path`。

## 采集 GitHub 议题、拉取请求和评论

采集需要联网，日常的 `check` 命令只读取本地文件。将 `owner/name` 替换为目标仓库。

```bash
node dist/cli.js collect --repo owner/name --out threads.jsonl --limit 100 --state collect-state.json
```

达到上限但尚未采集完成时，命令以退出码 2 结束。保留两个文件，调大 `--limit` 后重新运行。上限包含已保存的记录。完成后的断点会复用已有快照。重新采集时，请给输出文件和断点文件分别指定新路径，以免覆盖旧数据。

## 限制

- 不爬全网，不修改其他仓库。
- 跨站跳转保持待核实。
- 报告只覆盖配置里提供的来源。

## 许可证

MIT，见 `LICENSE`。
