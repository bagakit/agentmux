# @agentmux/browser

The Browser host owns native pages, refs, programs, operation receipts and evidence. Desktop and the standalone CDP host use this same kernel. Core provides the public protocol without depending on this package, Electron or an engine installer.

## Start a standalone host

Use Node.js 24+ and an existing Chromium executable. The package exposes `amux-browser` as its [command](package.json). From a source checkout, build the package and invoke the same entry with explicit absolute paths.

```sh
pnpm --filter @agentmux/browser build
node packages/browser/dist/bin.js \
  --directory /absolute/browser-state \
  --executable /absolute/path/to/chromium \
  --socket /absolute/browser-state/control.sock
```

Wait for `ready: true` on stdout. No browser is downloaded. The local Unix service runs independently of Desktop and grants no Region, Workspace or Agent access.

## Inspect and open a target

In another shell, point the Core CLI at the socket printed by the service. Inspect its advertised methods before creating a target. Use a fresh operation ID for a new request and retain it for recovery.

```sh
endpoint=unix:/absolute/browser-state/control.sock
amux --endpoint "$endpoint" system endpoint --inspect
amux --endpoint "$endpoint" browser create --url https://example.org/ --operation-id original-create
amux --endpoint "$endpoint" browser targets
```

Use the returned Browser id with the existing run, history, inspect, follow and stop methods. `browser close --browser ID --navigation NAV --operation-id ID` closes only an original target owned by this host. A page's beforeunload request is kept for the person; a program cannot approve it through raw CDP. Ordinary alert, confirm and prompt answers use the same native dialog owner in both hosts.

When the original journal cannot be read, `browser.history` returns the operations confirmed for the requested Browser and a `warning` about the missing history. Reading history again retries the same journal and includes recovered operations once storage is available.

## Stop and reconnect

Stopping a program leaves the page and its input available. Stopping the Node service disconnects its transport and leaves the engine alive. Restarting with the same directory reconnects the original engine endpoint and target ids without replaying programs. If an engine started before its endpoint was retained, discovery reobserves only that original directory's native endpoint file. A target id that was never confirmed remains unavailable; URLs and titles do not claim it.

Keep each lifecycle operation id. A lost acknowledgement or an unconfirmed durable receipt is unknown, even when a current native close fact is visible. Inspect the original operation instead of repeating it. Damaged registry bytes are retained for repair. File upload and download capabilities require an actual Workspace owner; the standalone host does not advertise them or accept raw host-file assignment.

## Embed the kernel

Library hosts can compose `StandaloneBrowserHost` or `serveStandaloneBrowser`. Importing either starts no engine. Platform-specific input, file access, visible feedback and native connections remain host ports; the shared kernel does not create an Agent Runtime.

Each page program has one observation owner. It publishes snapshots in order, resolves issued refs and keeps the last bounded projection for comparison. Capture reads the original host transport. Projection and comparison are pure functions. A wait publishes its matching observation once, including a usable match inside the node budget. Misses leave published refs intact. An unreadable ref ledger is retried on the original storage. The host warns when only local refs are available and preserves the unreadable file.

The input owner resolves each target and checks the current dispatch authority after asynchronous preparation. Both hosts use the same step receipts for waiting, replay targets, evidence retention and completion. A failed history write or activity update leaves the acknowledged result in place. Platform owners still decide control, native transport, protected task parameters and cleanup.

Use `snapshot({changes:true})` or `snapshotText({changes:true})` to reduce repeated output. Capture still reads the page. Only refs returned by the newest observation are current. In a program, `snapshot.after(click(ref))` awaits the action and requests one comparison. Both calls go through their ordinary host checks and produce separate steps. See the [program guide](../core/guides/actions/browser-run.md) for failure handling.

To check a build on an offline form, set `AGENTMUX_BROWSER_EXECUTABLE` to a local Chromium executable and run `node packages/browser/scripts/verify-page-observation.mjs` from the workspace root. The probe uses a disposable profile and reports returned nodes, rendered bytes and command counts.

Network-idle waits track CDP requests by request and session identity. Redirect hops share one active request until its final completion or failure.
