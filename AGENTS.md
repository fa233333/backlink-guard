# AGENTS.md

## Project

BacklinkGuard ([fa233333/backlink-guard](https://github.com/fa233333/backlink-guard), MIT license) is an offline GitHub Action and CLI. It checks whether external references to a documentation site still resolve between a baseline build (`base`) and a candidate build (`head`). It reports references that were valid before and are broken now (`new-failure`).

It only covers the sources the user provides: Markdown directories and JSONL files. It does not discover the rest of the web, and it never edits other websites or repositories.

Read `README.md`, `CONTRIBUTING.md`, `docs/architecture.md`, `docs/format.md`, `docs/limits.md`, and `docs/handoff.md` as well.

## Hard rules

- Never rename the Marketplace action name `BacklinkGuard Link Checker` in `action.yml`.
- Don't move or rewrite existing tags.
- Keep default behavior backward compatible. Without a failure policy, the check only reports and exits 0; `--fail-on new` fails only on new failures. Make stricter behavior opt-in. Existing configs must keep working.
- Keep checks offline (no network calls). This includes the CLI `check` command, the GitHub Action, and the demo. The separate `collect` command is the only part that uses the network.
- Keep report `schemaVersion` 1, add-only. New fields may be added; do not remove or rename existing fields.
- Never print secrets. Do not put tokens, config contents, query strings, or local absolute paths into reports, errors, logs, or commits.
- Work through PRs, not direct pushes to main. Create a branch, open a pull request, and leave merging and tagging to the maintainer.

## Setup, build, test, and demo

Node.js >= 22 is required; CI tests Node 22 and 24, and the Action uses Node 24.

```bash
npm ci && npm run build && npm test && npm run demo
```

Always build before testing. `test/cli.test.ts` spawns the compiled `dist/cli.js` and `dist/action.js`, and `scripts/demo.mjs` also runs `dist/`. Other tests import directly from `src/`. If you skip the build after changing the CLI or Action, those tests run stale code or fail because `dist/` is missing.

| Command | Purpose |
| --- | --- |
| `npm run build` | `tsc -p tsconfig.json`; emits JavaScript and declarations to `dist/` (`prepare` does the same) |
| `npm test` | Vitest run of `test/**/*.test.ts` |
| `npx vitest run test/edges.test.ts` | Run a single test file |
| `npm run demo` | Run `scripts/demo.mjs`, which compares `examples/demo/base` with both `head` and `head-fixed`, writes `report/broken` and `report/fixed`, and asserts expected counts |
| `npm run check -- ...` | Run `node dist/cli.js check` |

Run the CLI directly:

```bash
node dist/cli.js check --config examples/demo/config.json --base examples/demo/base --head examples/demo/head --out report --fail-on new
```

This command is expected to exit 1, because the demo contains new failures.

Run the built Action locally:

```bash
env INPUT_BASE=examples/demo/base INPUT_HEAD=examples/demo/head-fixed INPUT_CONFIG=examples/demo/config.json "INPUT_FAIL-ON=new" node dist/action.js
```

`dist/`, `node_modules/`, `report/`, and `backlink-guard-report/` are gitignored. Do not commit them.

## Architecture and module map

1. Load the config and resolve source paths relative to the config directory. Command-line paths are relative to the current working directory.
2. Extract references from Markdown snapshots and JSONL bodies.
3. Build a route and anchor index for each build directory.
4. Resolve each reference in both builds, following redirect rules and HTML redirect stubs.
5. Classify each target and write JSON and Markdown reports.

| File | Responsibility |
| --- | --- |
| `src/cli.ts` | CLI entry point (`backlink-guard`): parses `check` and `collect`, prints summaries, redacts `GITHUB_TOKEN` from errors, and sets exit codes |
| `src/action.ts` | GitHub Action entry point: reads `INPUT_*` environment variables, runs the same check, writes `backlink-guard-report/`, appends Markdown to `GITHUB_STEP_SUMMARY`, and writes Action outputs |
| `src/config.ts` | Loads and validates the JSON config: `site`, `sources` (`markdown` or `jsonl`, unique ids), and optional `redirects` |
| `src/check.ts` | `runCheck`: filters to absolute links inside the configured site, deduplicates, groups by target, classifies verdicts, and suggests replacements; also contains shared failure-policy parsing for the CLI and Action |
| `src/markdown.ts` | Extracts Markdown links, reference links, HTML `href`s, and bare URLs, skipping code; reads Markdown directory trees |
| `src/jsonl.ts` | Reads JSONL records (`id`, `url`, `kind`, `body`) and extracts links from `body`; sets `sourceId` to `<source id>:<record id>` |
| `src/html-index.ts` | Indexes static HTML with parse5: routes, `id` and legacy `a[name]` anchors, titles, and meta-refresh redirect stubs; follows in-tree symlinks and detects cycles |
| `src/resolve.ts` | Loads redirect rules (default `redirects.json`) and resolves a URL, following at most 8 redirects |
| `src/paths.ts` | Path confinement, decoding, and site-prefix normalization |
| `src/report.ts` | Renders `report.json`, `report.md`, and the terminal summary; strips query strings and escapes Markdown |
| `src/collect.ts` | Separate read-only GitHub collector for public issues, pull requests, and ordinary comments, with pagination, rate-limit retries, and resume state; tests inject `fetchImpl` and `sleep` |
| `src/types.ts` | Shared data types, the report type, and `GuardError` (exit code 2) |

Each page resolution is `valid`, `missing-page`, `missing-anchor`, or `unknown`. Verdicts are `new-failure`, `historical`, `fixed`, `compatible`, and `unknown`. If either side is unknown, the verdict is `unknown`. Summary counts are per reference, not per unique target, except `uniqueTargets` and `newFailureTargets`.

Exit codes: `0` when the check completes and no blocking rule fires, `1` when a failure policy fires, `2` when config, input, failure-policy parsing, or collection fails. Write the report and the Action summary before returning 1.

### Other files

- `action.yml`: composite Action. It installs dependencies and builds the checker, then runs `dist/action.js`. A new Action input must be declared here and mapped under the check step's `env`, otherwise `src/action.ts` cannot read it. Keep parsing logic shared between the CLI and the Action.
- `examples/pr-check.yml`: read-only pull request workflow template. It builds both versions itself with `git worktree`. The Action only checks already-built directories.
- `examples/demo/`: offline fixture with `base`, `head`, `head-fixed`, Markdown, and JSONL sources.
- `scripts/demo.mjs`: offline demo.
- `docs/`: format, known limits, architecture, handoff notes, and the local fides replay (`docs/replay-fides.md`). The fides replay is not a record of external adoption.
- `README.zh.md`: shorter Chinese README. Update it when user-facing behavior described there changes.

## CI

`.github/workflows/check.yml` runs on every push and pull request, on `ubuntu-latest` with a Node 22/24 matrix and `contents: read`. It runs `npm ci`, `npm run build`, `npm run version:check`, `npm test`, and `npm run demo`, then runs the local Action (`uses: ./`) against `examples/demo/head-fixed` with `fail-on: new`. There is no separate lint or formatter configuration.

`.github/dependabot.yml` opens weekly update pull requests for npm and GitHub Actions.

## Release process

The project is distributed through git tags, not npm. Users install it with `uses: fa233333/backlink-guard@vX.Y.Z` or `npx --yes github:fa233333/backlink-guard#vX.Y.Z`. Keep `"private": true` in `package.json` to prevent accidental npm publishing.

1. Land user-facing changes through a pull request. Update the version references in `README.md`, `examples/pr-check.yml`, and `docs/handoff.md`.
2. If `scripts/version.mjs` exists in your checkout (added for v0.1.5), use `npm run version:sync -- <x.y.z>` to update every tracked location and `npm run version:check` to verify them. Use `npm run version:check -- --tag v<x.y.z>` to also check a tag. Do not rewrite historical version mentions.
3. After the pull request is merged and CI passes, a maintainer creates a new tag on the merge commit and publishes the GitHub Release for that tag. Do this promptly, because between merging and tagging the docs on `main` point to the upcoming version.
4. Verify that the [Marketplace listing](https://github.com/marketplace/actions/backlinkguard-link-checker) shows the new release.

Never create, move, or push release tags unless the maintainer explicitly asks.

## Code style

- TypeScript ES modules targeting ES2022, with `NodeNext`. Set `strict`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes`. Handle possibly undefined indexed values explicitly.
- Import Node built-ins as `node:*` (for example `import fs from "node:fs"`). Local relative imports use the `.js` extension even when importing `.ts` source, for example `import { loadConfig } from "./config.js"`. Use `import type` for type-only imports.
- Use two-space indentation, double quotes, and semicolons. Prefer `const`, plain functions, `interface` and string-union types, and Kebab-case file names such as `html-index.ts`. There is no fixed line-length rule; avoid unrelated reformatting.
- Write code comments, identifiers, and most messages in English. Comments are sparse and explain non-obvious behavior.
- Throw `GuardError` for invalid config or input. Return `unknown` with a reason when a reference cannot be verified.
- Keep output deterministic by sorting results. Escape text placed in Markdown reports with the existing escaping logic in `src/report.ts`.
- Preserve path-confinement checks for symlinks and redirect files. Treat the external reference snapshot as trusted input that must not come from an untrusted pull request.
- Keep workflows and the Action read-only (`contents: read`). Do not add write permissions.
- Build output must compute results from the fixture. Do not hard-code demo results.
- Update the relevant docs (`README.md`, `docs/format.md`, `docs/limits.md`, `docs/handoff.md`) in the same pull request when behavior or formats change.

## Tests

- Use Vitest with `describe`, `it`, and `expect`. Name tests as English sentences describing the behavior.
- `test/check.test.ts`: main behavior, extraction, reporting, and collector tests, plus the report snapshot in `test/__snapshots__/check.test.ts.snap`.
- `test/edges.test.ts`: boundary and regression cases for redirects, symlinks, config, and collection.
- `test/cli.test.ts`: runs the compiled CLI and Action with `spawnSync` and checks exit codes.
- Use `examples/demo` for shared scenarios and `fs.mkdtempSync(path.join(os.tmpdir(), "blg-"))` for isolated cases. Pass a fixed `now` to `runCheck` for deterministic snapshots.
- Add a regression test for each bug fix. For behavior added to both the CLI and the Action, test both entry points.
- Mock collector requests by injecting `fetchImpl` and `sleep`. Ordinary tests must not depend on external network services.
- Review snapshot diffs manually before accepting updates, and make sure existing verdicts did not change unintentionally.
