# Known limits

- Only absolute links to the configured site are checked.
- Redirect files are read only from inside each build directory. URLs starting with `//` use the configured site's protocol and must remain inside the site.
- Anchors come from HTML `id` and `a[name]`. Heading text is not turned into guessed anchors.
- The browser's `#top` fallback is accepted, including case variants. Fragment directives such as `#linux:~:text=Linux` are separated from the element anchor before decoding. Text matching is not verified offline: without an existing fallback anchor, a text fragment is `unknown`.
- Redirect rules and HTML redirect stubs are treated as intended deployment behavior and are not checked online. A chain may follow 8 redirects; a ninth hop is `unknown`.
- Redirect keys can use percent-encoded paths and may include the site prefix. A redirect target may include the site path prefix, such as `/project/docs/guide.html` for a site published under `/project/`. A leading-slash target that omits the prefix is site-relative. A relative `..` target that climbs out of the prefix is `unknown`.
- An HTML redirect stub needs a refresh target and either a title starting with `Redirecting` or a matching canonical link. Relative targets use the first `<base href>` when present. A timed reload without a target is ignored.
- When different redirect keys decode to the same path (for example, `/a` and `/%61`), their target strings must agree. Conflicting targets make that route `unknown` regardless of key order.
- Redirects preserve the original fragment unless the target supplies one. A trailing `#` clears it.
- Cross-site redirects, loops, malformed percent encoding in redirect paths or fragments, unreadable files, and conflicting routes are `unknown`.
- A redirect target with invalid percent encoding does not stop other checks or prevent reports from being written. Its diagnostic does not repeat the malformed target.
- Suggestions are guesses and are never applied. A suggestion must match a single candidate and resolve successfully in the new build. If no path or title matches, a unique anchor can identify a candidate.
- The collector needs network access. Tests use simulated responses.
- Reports cover only the sources listed in the config. They do not measure how many external links exist elsewhere.
- An `unknown` verdict is not confirmation that a reference works. By default unknown results do not fail the check. Use `--fail-on unknown`, `--fail-on new-unknown`, or `--max-unknown-ratio` when those results should fail CI.
- Run one collector per output and checkpoint pair on a local filesystem. A second collector sharing either path exits with code 2. The collector checks for abandoned locks from stopped processes on the same host. Use separate files across hosts or containers. Hard-linked output and checkpoint files are rejected.
