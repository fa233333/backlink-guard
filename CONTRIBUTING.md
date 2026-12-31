# Contributing

Run `npm ci`, `npm run build`, `npm test`, and `npm run demo` before sending a change.

Do not hard-code demo results. The checker must compute them from the fixture.

Do not add network calls to the offline demo.

## Release

After a change is merged, a maintainer tags the merge commit. Documentation on `main` temporarily points to the unreleased version, so tag and publish the release promptly. Do not move existing tags. Keep `package.json` private; this project is distributed via git tags, not npm.
