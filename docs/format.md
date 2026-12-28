# Config and report format

## Config

`site` is the documentation root URL. `sources` contains `markdown` roots or `jsonl` files. `redirects` names the optional redirect file inside each build directory.

## JSONL

Each line is `{"id","url","kind","body"}`.

## Report

`report.json` contains `schemaVersion`, `coverage`, `summary`, `findings`, and `warnings`. Coverage locations are relative to the config directory. Query strings are removed from reported targets.

Exit codes:

- `0` when the check completes and no blocking rule fires
- `1` when `--fail-on new` finds a new failure
- `2` when config, input, `fail-on`, or collection fails
