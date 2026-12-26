# Releasing @agentmux/timeline

Run from this package directory. The package builds independently of the Desktop renderer. A source checkout includes the development lockfile and scripts. The archive contains ESM, declarations, CSS, the manifest, consumer documentation and the [Apache License, Version 2.0](./LICENSE).

1. Confirm distribution rights for all included files and verify the npm scope owner. Keep `Apache-2.0` in the manifest and root lockfile entry. The installed package must include the complete [official license text](https://www.apache.org/licenses/LICENSE-2.0.txt). Preserve any applicable third-party notices.
2. Check the version, repository visibility and publication target. Use the approved npm identity or trusted publishing workflow for the scope. An anonymous registry miss cannot establish publish permission.
3. Copy the directory into an empty development location, excluding node_modules, dist and old archives. Run the commands below. Check the exact archive listing and record its integrity value. Keep the archive local until release is authorized.
4. Run the Focus and Goal integration checks against the same revision. Inspect a dense row, a narrow viewport, a compressed ruler, a keyboard target and the guide after scrolling. Compare benchmark distributions on the same machine.
5. After publication is approved, publish the reviewed archive with public access. Verify the installed registry version and integrity in a clean project. Use a new version for corrections.

```sh
npm ci
npm run verify
npm run bench
npm pack --json
npm publish ./agentmux-timeline-0.1.0.tgz --access public --dry-run
```

The root entry is platform independent and imports no React. Keep the React peer optional. Avoid importing host state, session data, localization or icons into this package. The dry run checks local packaging only.

See [npm scoped public packages](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages/) and [the license field](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#license).
