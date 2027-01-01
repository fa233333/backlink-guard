# Config and report format

## Config

`site` is the documentation root URL. It must be an `http` or `https` URL without credentials. `sources` contains `markdown` roots or `jsonl` files, and each source `id` must be unique. Markdown roots include `.md` and `.markdown` files and skip `node_modules` and `.git`. `redirects` names the optional redirect file inside each build directory. The path must stay inside that directory.

The [demo configuration](../examples/demo/config.json) reads a Markdown directory and a JSONL file next to the config. Omit either source if you only have one.

```json
{
  "site": "https://docs.example.org/widget/",
  "sources": [
    { "type": "markdown", "id": "community/guide", "root": "./guide" },
    { "type": "jsonl", "id": "discussions", "file": "./threads.jsonl" }
  ],
  "redirects": "redirects.json"
}
```

## JSONL

Each nonblank line holds one JSON object. Use a stable `id` for the source record and its original URL in `url`. The checker extracts links from `body`. All four fields are strings. Supported kinds are `issue`, `pull`, `comment`, `tutorial`, and `jsonl`.

```jsonl
{"id":"acme/widget#42","url":"https://github.com/acme/widget/issues/42","kind":"issue","body":"See [Linux](https://docs.example.org/widget/setup/#linux)."}
```

Both `check` and `collect` validate the snapshot one record at a time. Invalid rows are reported with the file name and physical line number, including blank lines in the count. A final newline is optional.

## Reference locations

Line and column numbers start at 1. Markdown references point to the link in the text, even when its destination is defined elsewhere. If a label has multiple definitions, the first one wins. HTML links point to the opening `<a>` or `<area>` tag. Repeated links at different locations count separately.

## Report

`report.json` contains `schemaVersion`, `coverage`, `summary`, `findings`, and `warnings`. Coverage locations are relative to the config directory. The checker removes credentials and query strings from HTTP and HTTPS targets, redirect URLs, and JSONL source URLs. It preserves fragments for anchor checks. Keep sensitive data out of fragments and record IDs.

When the output directory lies inside a Markdown source, the CLI and Action ignore their previous `report.md` at that destination. Other Markdown files are still checked. Choose a different output directory if a report path overlaps a source document, config, JSONL input, or redirects file. Output files must be regular files without symbolic or hard links.

The GitHub Action writes both report files to `backlink-guard-report/` in the runner workspace. If the Markdown report exceeds GitHub's 1 MiB step summary limit, the summary includes totals and the new failure targets that fit. The files remain complete. To retain them after the job ends, upload that directory as an artifact in a subsequent step that also runs on failure.

Each command-line option can appear once. Repeating an option such as `--out` or `--state` stops the command before it writes files.

Exit codes:

- `0` when the check completes and no blocking rule fires
- `1` when `--fail-on new` finds a new failure
- `2` when config, input, `fail-on`, or collection fails
