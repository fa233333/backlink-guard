# BacklinkGuard

文档构建通过了。你刚刚弄坏了哪些外部链接？

BacklinkGuard 用同一份外部引用清单，分别检查文档站变更前后的构建产物。它只报告从有效变为失效的引用，并且只对已收录的来源负责。

本项目通过 git tag 分发，不发布到 npm。

## 跑一次演示

```bash
git clone https://github.com/fa233333/backlink-guard.git
cd backlink-guard
npm ci
npm run build
npm run demo
```

演示使用 `examples/demo` 里的离线夹具。下面这张图里的数字由检查器算出，属于示例数据。

![BacklinkGuard 演示报告](docs/demo-report.png)

未提供 `--fail-on` 或 `--max-unknown-ratio` 时，检查只写报告并以 0 退出。`--fail-on` 可取 `new`、`new-unknown`、`unknown`、`empty`，也可以写成 `new,new-unknown` 这样的组合。`--max-unknown-ratio` 接受 0 到 1 的小数，未知引用比例大于该值时失败。`backlink-guard --version` 打印软件包版本。

## GitHub Action

`fail-on` 为空时只报告。可选的严格配置是 `fail-on: new,new-unknown`。`max-unknown-ratio` 默认关闭。Action 会设置 `new-failures`、`unknown` 和 `report-path`。

## 限制

- 不爬全网，不修改其他仓库。
- 跨站跳转保持待核实。
- 报告只覆盖配置里提供的来源。

## 许可证

MIT，见 `LICENSE`。
