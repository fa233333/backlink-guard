# Config and report format

## Config

`site` is the documentation root URL. It must be an `http` or `https` URL without credentials. `sources` contains `markdown` roots or `jsonl` files, and each source `id` must be unique. Markdown roots include `.md` and `.markdown` files and skip `node_modules` and `.git`. `redirects` names the optional redirect file inside each build directory. The path must stay inside that directory.

## JSONL

Each line is `{"id","url","kind","body"}`.

## Report

`report.json` contains `schemaVersion`, `coverage`, `summary`, `findings`, `warnings`, and `policy`. Coverage locations are relative to the config directory. Query strings are removed from reported targets.

`coverage.scope` records what this run actually checked. `site` is the configured origin and pathname. `configuredSources` is the number of config sources. `activeSources` is the number of those sources that contributed at least one checked reference. `baseFiles` and `headFiles` count distinct indexed HTML file paths in each build. `extracted`, `checked`, `outOfScope`, and `duplicates` are counted by reference. `checked` equals `summary.references`. `unknownRatio` is `summary.unknown / summary.references`, or `null` when no references were checked. `validToUnknown`, `brokenToUnknown`, and `baseUnknown` are also counted by reference.

Each `coverage.sources[]` item keeps `id`, `type`, `location`, `references`, and `skipped`, and adds `checked`, `outOfScope`, and `duplicates`. Per source, `references` equals `checked + outOfScope + duplicates`. Globally, `extracted` equals `checked + outOfScope + duplicates`. Counts stay attached to the config source that produced each reference, even when a JSONL record rewrites `sourceId`.

`summary.sources` is unchanged. It dedupes by extracted `sourceId`. JSONL records are counted separately because each record rewrites `sourceId`. Markdown and the terminal summary show configured sources and sources with checked references instead of this field.

`coverage.snapshot`, `coverage.truncated`, and `coverage.failures` are unchanged. They do not represent collection completeness.

`policy.failOn` lists the active fail policies in the order `new`, `new-unknown`, `unknown`, `empty`. `policy.maxUnknownRatio` is the configured threshold or `null`. `policy.failures` lists one English reason for each triggered condition, or an empty list when none fired.

`--fail-on` accepts those four values and comma-separated combinations. An omitted flag or an empty Action input reports only. `--max-unknown-ratio` is off by default. The threshold fails only when the unknown ratio is greater than the given value. A ratio equal to the threshold passes. When no references were checked, the ratio is `null` and the threshold does not fire; use `--fail-on empty` for that case.

Exit codes:

- `0` when the check completes and no blocking rule fires
- `1` when `--fail-on` or `--max-unknown-ratio` triggers
- `2` when config, input, `fail-on`, `max-unknown-ratio`, or collection fails
