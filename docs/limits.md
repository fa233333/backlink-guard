# Known limits

- Only absolute links to the configured site are checked.
- Redirect files are read only from inside each build directory. Protocol-relative and cross-site redirect targets stay unverified.
- Anchors come from HTML `id` and `a[name]`. Heading text is not turned into guessed anchors.
- Redirect rules and HTML redirect stubs are treated as intended deployment behavior and are not checked online.
- A redirect target may include the site path prefix, such as `/project/docs/guide.html` for a site published under `/project/`.
- Cross-site redirects, loops, unreadable files, and conflicting routes are `unknown`.
- Suggestions are guesses and are never applied. A suggestion is offered only when one candidate page exists and any required anchor is present.
- The collector needs network access. Tests use simulated responses.
