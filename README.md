# BacklinkGuard

[中文说明](README.zh.md)

Your docs build passed. Which links did you just break?

BacklinkGuard checks one list of external references against two static documentation builds. It reports references that were valid in the baseline and broken in the candidate. It only covers sources you provide. It does not know about private bookmarks or the rest of the web.

## Run the demo

Use Node.js 22 or newer. CI runs on Node.js 24.

```bash
git clone https://github.com/fa233333/backlink-guard.git
cd backlink-guard
npm ci
npm run build
npm run demo
```

To run the published CLI:

```bash
npx --yes github:fa233333/backlink-guard#v0.1.4 check --config examples/demo/config.json --base examples/demo/base --head examples/demo/head --out report
```

The demo compares the offline fixture in `examples/demo`. The numbers below are example data computed by the checker: 7 references, 6 unique targets, and 3 new failures before the compatibility fixes.

![BacklinkGuard demo report showing 3 new failures across 2 targets](docs/demo-report.png)

To write the same report yourself:

```bash
node dist/cli.js check --config examples/demo/config.json --base examples/demo/base --head examples/demo/head --out report --fail-on new
```

`--fail-on new` exits 1 when the demo finds new failures. That is expected. Relative paths in the config file are resolved from the config file directory. Command-line paths are resolved from the current working directory.

## Compare two documentation builds

1. Check out the baseline commit and build its static site into one directory.
2. Check out the candidate commit and build the same site into another directory.
3. Keep one trusted snapshot of external Markdown and JSONL sources. Do not take that snapshot from an untrusted pull request.
4. Run the check against those two build directories.

Start with the [example config and JSONL record](docs/format.md) or adapt the [read-only pull request template](examples/pr-check.yml). Replace the template's build commands and output folders with the ones your site uses.

## GitHub Action

```yaml
permissions:
  contents: read

steps:
  - uses: actions/checkout@v7
  - uses: fa233333/backlink-guard@v0.1.4
    with:
      base: ../base-site
      head: ../head-site
      config: backlink-guard.json
      fail-on: new
```

The Action installs its own dependencies, writes `backlink-guard-report/`, and sets `new-failures` and `report-path`. `fail-on` accepts `new` or an empty value. Collection stays a separate command and is not part of a pull request check.

## Collect GitHub issues, pull requests, and comments

```bash
node dist/cli.js collect --repo owner/name --out threads.jsonl --limit 100 --state collect-state.json
```

The collector reads public issues, pull requests, and ordinary comments. It paginates, stops at `--limit`, retries rate limits, and resumes from `--state`. A token is read only from `GITHUB_TOKEN`. An incomplete collection exits 2.

Keep the JSONL output and state file together, using different paths. To resume after hitting the limit, rerun the command with the same repository, the same files, and a larger `--limit`. The limit counts records already written. Without an existing state file, a fresh run replaces the output after validating the first page.

Each checkpoint records the repository, issue page, record count, and completion status. Older checkpoints still work when the JSONL records match the repository. If collection stops during a page, a retry reads that page again and skips IDs already saved. A completed checkpoint reuses the existing snapshot. Choose new output and state paths to collect a fresh snapshot.

Rate-limited requests get up to two retries. The collector uses GitHub's `Retry-After` or primary limit reset time when available. Otherwise, it waits one minute and then two minutes. Ordinary permission errors fail immediately.

## What it checks

- Markdown links, reference links, autolinks, HTML `href`s, and bare URLs, excluding code.
- JSONL records for issues, pull requests, comments, and tutorials.
- HTML `id` and legacy `a[name]` anchors.
- Optional `redirects.json` rules, followed for at most 8 hops. These rules are not verified on the live site.

## Compared with other checkers

[lychee](https://github.com/lycheeverse/lychee) checks links in files and sites, including optional fragments. [xrefcheck](https://github.com/serokell/xrefcheck) checks local and external references in a repository. BacklinkGuard overlaps with both on broken links and anchors. Its narrower job is to compare the same external reference list against two builds and report only references that changed from valid to broken.

## Limits

- No live crawl and no automatic edits to other repositories.
- Cross-site redirects stay unverified.

See `docs/architecture.md`, `docs/format.md`, and `docs/limits.md`.

## License

MIT. See `LICENSE`.
