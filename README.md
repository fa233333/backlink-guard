# BacklinkGuard

**Catch broken links to your docs before you merge.**

[![CI](https://github.com/fa233333/backlink-guard/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/fa233333/backlink-guard/actions/workflows/check.yml) · [中文说明](README.zh.md) · [Run the demo](#run-the-demo) · [GitHub Action](#github-action) · [Latest release](https://github.com/fa233333/backlink-guard/releases/latest)

You rename a heading. The docs build passes. An answer in an old GitHub issue still points to `/setup/#linux`. Will readers land on the right section?

BacklinkGuard checks the same links from Markdown guides, issues, pull requests and comments against two static builds. It shows which pages or anchors disappeared, where each link came from, and which failures predate your change. Run the check offline with the CLI or in a pull request with GitHub Actions.

## What a pull request can break

The [offline demo](examples/demo) checks 7 references to 6 destinations. A page move and a renamed heading break **3 links across 2 destinations**. You can fix all three in the docs build.

| Source | What broke | Fix in the candidate build |
| --- | --- | --- |
| [Community guide, lines 3 and 5](examples/demo/guide/README.md#L3-L5) | The install page moved | [Redirect `/install/` to `/start/install/`](examples/demo/head-fixed/redirects.json) |
| [Issue #42](examples/demo/threads.jsonl) | The setup page lost its `#linux` anchor | [Keep the old ID alongside `#linux-setup`](examples/demo/head-fixed/setup/index.html) |

After both fixes, **0 new failures** remain. The report still lists `/legacy/` as a historical failure. Since it was already broken in the baseline, `--fail-on new` lets the check pass.

<details>
<summary>View the example report with source locations and redirect paths</summary>

![Demo report with two links to a missing page and one link to a missing anchor](docs/demo-report.png)

</details>

For a real documentation move, see the [local replay of the fides Jekyll site](docs/replay-fides.md). All six old URLs from its redirect PR failed after the move and resolved after the redirects were added.

This project is distributed via git tags, not npm.

## Run the demo

Use Node.js 22 or newer. Once dependencies are installed, the demo runs offline.

```bash
git clone https://github.com/fa233333/backlink-guard.git
cd backlink-guard
npm ci
npm run build
npm run demo
```

To try the tagged CLI from the repository root, run this command.

```bash
npx --yes github:fa233333/backlink-guard#v0.1.5 check --config examples/demo/config.json --base examples/demo/base --head examples/demo/head --out report
```

Open `report/report.md` for the findings or use `report/report.json` in a script. To make the local CLI fail when a previously valid link breaks, run the same example with `--fail-on new`.

```bash
node dist/cli.js check --config examples/demo/config.json --base examples/demo/base --head examples/demo/head --out report --fail-on new
```

The example exits with code `1`. Change `--head` to `examples/demo/head-fixed` and run it again for exit code `0`. Configuration and input errors exit with code `2`.

Without `--fail-on` or `--max-unknown-ratio`, the check writes a report and exits 0. `--fail-on` accepts `new`, `new-unknown`, `unknown`, and `empty`, including comma-separated combinations such as `new,new-unknown`. `--max-unknown-ratio` is a decimal from 0 to 1 and fails when the unknown reference ratio is greater than that value. `backlink-guard --version` prints the package version.

## Compare two documentation builds

1. Build the baseline and the proposed documentation into separate directories.
2. Save one trusted snapshot of the links people use. Keep this input outside the control of untrusted pull requests.
3. Adapt the [example config](examples/demo/config.json). Set `site` to your published URL, including any path prefix. Point `sources` at a Markdown directory, a [JSONL file](examples/demo/threads.jsonl), or both.
4. Run `check` with the two directories and that config. Paths in the config are relative to its directory. Command-line paths are relative to your working directory.

## GitHub Action

Insert your build steps between checkout and BacklinkGuard. The [full workflow template](examples/pr-check.yml) shows how to build both versions with read-only permissions.

```yaml
permissions:
  contents: read

steps:
  - uses: actions/checkout@v7
  - uses: fa233333/backlink-guard@v0.1.5
    with:
      base: ../base-site
      head: ../head-site
      config: backlink-guard.json
      fail-on: new
```

The Action installs its own dependencies, writes `backlink-guard-report/`, and sets `new-failures`, `unknown`, and `report-path`. An empty `fail-on` reports only. Optional strict config can use `fail-on: new,new-unknown`. `max-unknown-ratio` is off unless you set a decimal from 0 to 1. Collection stays a separate command and is not part of a pull request check.

## Collect GitHub issues, pull requests and comments

Replace `owner/name` with the repository to read. Collection needs network access. You can provide a token through `GITHUB_TOKEN`.

```bash
node dist/cli.js collect --repo owner/name --out threads.jsonl --limit 100 --state collect-state.json
```

An incomplete collection exits with code `2`. Point a JSONL source in your config at `threads.jsonl` to use the snapshot in subsequent checks.

Keep the JSONL output and state file together, using different paths. To resume after hitting the limit, rerun the command with the same repository, the same files, and a larger `--limit`. The limit counts records already written. With a new `--state` path, collection replaces the output after validating the first page and saves progress for retries.

Without `--state`, collection replaces the output only when it finishes or reaches your limit. A failed request leaves the previous snapshot intact. Use separate paths for concurrent runs.

Each checkpoint records the repository, issue page, record count, and completion status. Older checkpoints still work when the JSONL records match the repository. If collection stops during a page, a retry reads that page again and skips IDs already saved. A completed checkpoint reuses the existing snapshot. Choose new output and state paths to collect a fresh snapshot.

Rate-limited requests get up to two retries. The collector uses GitHub's `Retry-After` or primary limit reset time when available. When GitHub reports a secondary limit without timing headers, the collector waits one minute and then two minutes. Ordinary permission errors fail immediately.

## Coverage and limits

- The checker reads absolute links to your configured site from the sources you supply. Markdown links, reference links, autolinks, HTML links and bare URLs are supported. Code examples are skipped.
- It checks HTML `id` and legacy `a[name]` anchors and follows up to eight local redirects. Suggested replacements are for review.
- It recognizes `#top` and checks the element anchor before a text directive such as `#linux:~:text=Linux`. Text matching itself is unverified; without a usable fallback anchor, the result is `unknown`.
- No live crawl and no automatic edits to other repositories.
- Cross-site redirects stay unverified.

[Config and report format](docs/format.md) · [Architecture](docs/architecture.md) · [Known limits](docs/limits.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
