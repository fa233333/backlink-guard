# BacklinkGuard handoff

Status: public at https://github.com/fa233333/backlink-guard. MIT license. Current tag is v0.1.5.

## Done

- Offline checker for two static builds and a fixed external reference list
- CLI, JSON and Markdown reports, GitHub Action entry
- Read-only GitHub collector with simulated tests and a live smoke collection
- Comment collection follows GitHub pagination and can resume an unfinished page
- Demo fixture with the required before-and-after counts
- Dependabot alerts and weekly update PRs
- README first screen, demo screenshot, MIT license, and v0.1.0 release
- Local replay of the public fides documentation move, recorded in `docs/replay-fides.md`
- Redirect targets that include the site path prefix, and HTML redirect stubs
- Invalid encoding in redirect paths and anchors is reported as `unknown` without stopping other checks
- Snapshot preservation on collection failures, source URL redaction, and locks for overlapping collectors
- Combined failure policies and report scope with version consistency checks for v0.1.5
- Browser `#top` and element fallbacks for text fragments, with unverified text matching kept `unknown`
- CI verifies Node.js 22 and 24, including the local Action and version consistency

## Not done

- No external user or adoption evidence
- The fides replay was not reviewed by that project's maintainers

## Commands

```bash
npm ci
npm run build
npm test
npm run demo
```
