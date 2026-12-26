# Desktop and remote Core updates

This document describes the current source mechanisms that update the Desktop application and a remote Core: how a candidate's route is chosen, what each route keeps running, and which owner confirms each outcome. It is not an installation receipt. Route selection lives in [update-local.mjs](../../apps/desktop/scripts/update-local.mjs) and [update-policy.ts](../../apps/desktop/src/shared/update-policy.ts). Product constraints belong to the [interaction SSOT](../design/agentmux-desktop-interaction.md).

The commands, their order, signing setup steps, resource discipline and failure continuation belong to the [macOS packaging guide](../guides/macos-packaging.md); this page names scripts only as mechanism owners and does not add another installer or acceptance gate.

## Build and route selection

Renderer value imports use Core's portable public subpaths. Capsule settings and Toolkit results consume the unchanged object-link formatter through `@agentmux/core/sharing`; the Core root entry also exports Node Runtime owners and is not a browser entry. [The component bundle check](../../apps/desktop/scripts/verify-capsule-browser-imports.mjs) compiles both actual consumers for the browser and reintroduces each root import to verify that this dependency regression fails.

[installedUpdateRoute](../../apps/desktop/scripts/local-update-route.mjs) compares the installed release with the candidate. The general updater then checks the serving image in `selectAfterBuild`. A route identifies the next operation. Authorization and continuity still need separate evidence.

| Observation | Decision |
| --- | --- |
| Installed release file absent | Select application installation. A read or parse error is not evidence of absence. |
| Both ctxmux fingerprints present and different | The general updater selects the full installer to qualify the actual pair. Explicit frontend staging cannot proceed. |
| A ctxmux fingerprint missing | Route to Runtime review. The general updater can pass a review record to the installer for validation. |
| Matching ctxmux, incompatible shell | Select application installation. |
| Matching ctxmux and shell | The general updater checks the serving image. A confirmed difference selects application installation. An unknown result reports `runtime_update_unconfirmed` and leaves the Renderer route available. |

An explicit frontend update repeats the release comparison before staging. For application installation, the packager signs and qualifies the output of the same Desktop build that supplied the fingerprints. It captures source identity before compilation and checks the commit, tree and clean status again before publication.

LaunchServices starts the installed GUI in the macOS login environment, independently of the installer's shell and staging directories. The private smoke test supplies its own scoped environment. CLI, SDK and semantic Host launches retain their original execution modes.

Release compatibility describes the actual candidate payload selected by the packaging owner. Main, Host, preload, mobile, runtime dependencies, resources, the prepared Electron artifact and branding belong to the application identity; Renderer resources have their own release identity. Copying and fingerprinting consume the same package facts. A normal successful build prepares the original Electron artifact and finishes mobile copying before publishing its release; missing or mismatched candidate artifacts reject that release without changing the installed application or its Runs. Source commit/tree fields report provenance and do not turn a Renderer-only change into an application update.

The private LaunchServices check in `package-macos.mjs` shares one 300-second deadline across launch, the ready receipt, Runtime ownership and normal exit. Each step spends the remaining time. Main connects the configured local semantic Host before publishing ready. Activation of the relaunched installed GUI uses the same hang guard to allow for workbench restoration.

The deadline bounds a hang. Verification still requires the exact product, version, packaged executable and Runtime owner. A timeout rejects this candidate without diagnosing a user Agent. Forced termination or unconfirmed cleanup cannot pass. Keep the scoped diagnostic profile when Runtime cleanup is unknown.

The App and standalone runtime Core reuse the dependency graph owner in `scripts/package-dependencies.mjs`, including physical peer contexts. The App's Core graph includes installed dependencies and the Linux x64 native optionals selected by the lockfile for portable extraction. Main roots keep their own installed dependency scope. The planner resolves roots and sibling slots before copying, preserves shared peer objects, and rejects a candidate whose graph cannot be represented correctly. Host-native execution evidence does not qualify another target's native dependencies.

### Host startup

The [Desktop payload](../../apps/desktop/scripts/runtime-application-payload.mjs) and [portable Host](../../apps/host/scripts/portable-host.mjs) keep the same executable, argument list and entry path. [Rollup](../../apps/desktop/electron.vite.config.ts) emits the Desktop program at its final URL, `host-program.mjs`. Lazy consumers can import live bindings from this file long after startup. Only the separate process launcher `agentmux-host.js` is replaced during packaging. The [Host file plan](../../apps/host/scripts/host-startup.mjs) copies the single-file portable program beside its launcher and compresses the selected Core sources for each distribution. All three files participate in the delivered artifact identity. The standalone Core, CLI and developer checkout retain their original files.

The [entry loader](../../apps/host/scripts/host-startup-loader.mjs) verifies the selected Core location and compressed file digest. Node resolves each module normally. A temporary load hook supplies source only for matching ESM URLs, retaining module identity and relative resource paths. CommonJS, JSON and native modules keep their normal loaders. If acceleration is unavailable, Node loads the original files. The hook is removed when the program import settles. A program failure propagates without a second launch.

The [payload verification](../../apps/desktop/scripts/verify-update-payload-identity.mjs) uses the build graph to identify lazy consumers that import the Host. Load each one from the copied application in an isolated process. A normal startup alone misses broken imports in deferred modules.

For cold starts compare the same build with an isolated Store and Runtime. Record synchronous file opens, CPU time, first endpoint publication and the original owner reply. Distinguish direct Core files from nested dependencies. A process ID alone cannot confirm readiness.

### Standalone Linux distribution

To build the self-contained Linux x64 archive, build Core first. Then run `node scripts/linux-release/build.mjs --out DIR` from `packages/core`. The [release builder](../../packages/core/scripts/linux-release/build.mjs) produces a tarball and its SHA-256 file. Hand off the exact distribution paths in the CLI result's `artifacts` field. The CLI uses the [shared retention policy](../guides/macos-packaging.md#产物的自动收尾). Calling `buildLinuxRelease()` directly only writes the requested output. The [Core install guide](../../packages/core/README.md#免装-node-的-linux-x64-发布包) covers target requirements and startup.

## Package artifact lifetimes

[The installer](../../apps/desktop/scripts/package-macos.mjs) creates an exclusive stage and records its object identity. On copy/signature/pre-cutover failure it reclaims that object only while the original signed source still matches its package, executable and signature seals. Cleanup observations do not qualify installation. Explicitly adopted stages and candidates retained after cutover or rollback remain available for continuation; diagnostics preserve the original operation result.

[The repository packaging publisher](../../scripts/package-artifact-publisher.mjs) owns completed archive generations consumed by the Mac DMG entry and Linux CLI entry; reusable Linux build calls keep their caller-supplied output boundary. It returns a structured publication/cleanup result; each entry owns its output format, including the Linux CLI's single JSON document. It publishes an immutable generation before retention and checks the original receipt and payload identity again after occupancy observation. Mounted DMG and open-file observations concern only deletion candidates; an observation hang ends as unknown, retaining the archive. These observations never terminate an App, Agent or Runtime. Artifact receipts do not authorize deletion of user data, worktrees or old application bundles. Retention and operational steps live only in the [packaging guide](../guides/macos-packaging.md#产物的自动收尾).

## Signing identity

[preflightMacosSigning](../../apps/desktop/scripts/macos-signing.mjs) qualifies a known App delivery before compilation. Automatic updates need the built fingerprints to choose a route, so they qualify signing when an App is selected, before assembling the candidate. Certificate setup and local trust are documented in the [packaging guide](../guides/macos-packaging.md#签名身份).

A missing or mismatched identity rejects the candidate cheaply and keeps the installed App and healthy Runs. The signing module owns exact configuration parsing and signed-output checks. Authorization continuity, the first identity transition and actual OS confirmation belong to the [screenshot capture contract](../design/behavior/capture-and-recording.md#资源权限与验收); signing Source alone is not an OS authorization receipt. Branding includes `NSScreenCaptureUsageDescription`, and packaged identity verification checks the actual plist.

## UI-only installation and rollback

UI-only intent is an explicit route that installs the application while keeping the existing compatible Runtime; on the packaging script it is valid only together with installation. It never declares Native upgraded and never replaces the daemon. [installApplication](../../apps/desktop/scripts/package-macos.mjs) compares the actual runtime trees and qualifies the existing listener. Without an outgoing workbench observation, an active candidate GUI still leaves complete workbench recovery `unknown`.

Frontend rollback, from the rollback mode of [update-renderer.mjs](../../apps/desktop/scripts/update-renderer.mjs) or **View > Revert frontend update** ([application-menu.ts](../../apps/desktop/src/main/application-menu.ts)), returns to the preceding compatible frontend. Rollback changes code, not user edits or Session facts; reapplying the current release preserves the rollback pointer.

## Owners and activation

Main owns `renderer-updates/` beneath Electron userData. Immutable release directories contain a manifest binding host/runtime identity and every resource hash. The release id includes compatibility identity, so equal UI bytes built for different hosts cannot collide. No symlinks, extra files or incomplete bundles are accepted.

[The frontend updater](../../apps/desktop/scripts/update-renderer.mjs) distinguishes an existing selection from a new request.

- If `active.json` already selects the candidate, `frontend_already_active=true` reports that selection. This path obtains no new ready receipt from the running GUI.
- For a new request the publisher atomically replaces `active.json`. Main serializes activation and rollback, validates the complete release, obtains the current renderer's checkpoint and loads the candidate. After initialization, Main requires a nonce-bound ready receipt to record success in `status.json`. The CLI waits for a fresh matching result.

A failed checkpoint leaves the current page loaded. Failed candidate startup restores the previous compatible page. Cold startup also validates and recovers staged candidates. Finishing one request cannot overwrite the next.

The original Main loader owns two bounded document sources: the committed App document and its one in-flight load. Main navigation facts promote only a source named by that loader. An update keeps the serving document callable before the next navigation commits; the candidate preload may call before its ready receipt. Native load settlement releases only that attempt's pending source. A ready timeout alone does not revoke an in-flight navigation or the document already serving, including during rollback.

The App IPC registration owner admits the original live main frame against those sources before auditing or invoking any ordinary App handler. It never grants a new source from the frame's current URL. Capsule document IPC keeps its separate Browser/document admission and cleanup; Workbench child portals retain the original root preload path.

### Checkpoint scope

The frontend uses the existing workbench persistence owner for composer drafts, dirty buffers and layout. Clean file content is re-read from disk. Core Sessions, PTY bytes, attachments, timelines and process state are never copied into this checkpoint. Electron file-origin storage continuity is verified in an isolated native profile.

## Restart boundary

### Artifact identity

Source releases and the installer fingerprint the actual ctxmux artifact directory for the current `platform-arch`. Adding or changing another platform's artifact does not request a Native upgrade on this host. Changes to the current artifact, including its manifest, binaries or SDK archive, still change the Native fingerprint; an absent artifact remains an error rather than a guessed match. Main and Core changes still require full application installation and semantic Host reload even when this fingerprint is unchanged.

### Toolkit reader preflight

When installing a different application bundle, [the installer](../../apps/desktop/scripts/package-macos.mjs) runs [the reader check](../../apps/desktop/scripts/package-toolkit-readers.mjs) on the verified stage before requesting quit. The CLI and the forwarding Host use the same packaged Core client. A private Unix owner supplies a nonempty input window in the original and negotiated forms. Both `toolkit.inspect` and the first snapshot from `toolkit.watch` must preserve each window exactly. The check releases its subscriptions, client and temporary endpoint. It never queries a live user's Toolkit or starts a Runtime.

The installer publishes the complete signed directory, checks the same Core client file at the installed path and then launches the candidate. This order also applies to a retained stage. Renderer-only updates and repairing the same installed Runtime do not replace the Core reader. Package readiness does not identify already running, offline or independently installed readers. See the [wire constraints](../specs/public-capabilities.md#帧回压与观察成本) and [installation receipts](../guides/macos-packaging.md#哪个副本能安装).

### Running application and Runtime continuity

The installer compares the actual installed and candidate host artifacts before requesting quit. For an existing workbench, an unchanged Native fingerprint does not replace the public SDK's positive confirmation of the serving Runtime and original Runs. A graceful-quit timeout stops installation; it never escalates to force-killing the user's application or Runs. The confirmed semantic Host and its bound Node descendants belong to that namespace, rather than the GUI quit barrier. The installer signals only the Host after normal GUI exit and waits for its original workers to close themselves; unknown modes, changed identities and other GUI workers remain protected. Activation, preserved workbench, Session/Run/PID continuity and Native upgrade are separate outcomes; an unavailable observation cannot stand in for confirmation.

The installation helper observes the original semantic Host through the shipped public owner identity and fenced bootstrap contract. Bootstrap allocates no semantic consumer or subscription; the helper closes only its RPC client. Real subscription owners still release their own consumers. Observation and connection-disposal failures remain explicit, while an unowned cleanup call must not obscure a successful observation.

[observeApplicationProcesses](../../apps/desktop/scripts/package-process-scope.mjs) returns current `serving` PIDs and an `admissions` history retained for the installer operation. An admission remains after that exact process exits; iterating all `admissions` as if they were live prevents a completed quit from settling. Current membership and UID/PID/birth bindings determine liveness; retained history preserves the original ownership evidence. A shared executable alone does not make a semantic Host or external Node client part of the GUI.

The installer retains auxiliary Desktop presentation and startup-check observations verbatim; their field evolution does not authorize or block installation. Loaded identity, storage, original topology, independent focus and healthy Run bindings keep their strict validation and continuity checks. Restart expectations follow the existing [private Browser contract](../design/behavior/browser-workface.md#匿名-browser): only the outgoing private URL is projected to an empty page. Incoming observations stay unmodified and strictly checked, so a retained private URL cannot pass as a valid restart.

Connection credentials stay with the executing Host's own store across an application update; their storage, permissions and the explicit conversion of older values are defined only in [Host credential storage](../../apps/host/credential-storage.md). An application update does not itself convert or certify stored credentials.

### Native handoff

The [ordinary launch check](../../apps/desktop/src/main/startup-native-alignment.ts) runs once in the installed macOS primary instance after window creation. The installer marks its own reopens, including rollback, to prevent nested handoffs. The bundled [upgrade worker](../../apps/desktop/scripts/package-runtime-upgrade.mjs) checks the loaded package stamp against the canonical App and inspects the serving image before extracting an SDK or listing Runs.

- A live listener requires a verified same-protocol switch for automatic handoff. A format mismatch establishes only that this live switch is unsupported. It says nothing about the need to stop or the readability of the stopped state.
- Only confirmed listener absence permits the stopped-store comparison. A matching schema follows normal Core startup. A newer installed schema can trigger [local cold conversion](../guides/macos-packaging.md#修复已安装-app-的本机-runtime). The maintenance worker records startup origin and review digest before dispatch. Inspect the original operation if its outcome is missing or uncertain.

A full installation can change the protocol because it coordinates Core and the SDK with the daemon. The installer binds each public declaration to its executable and manifest. A one-line declaration establishes only a matching protocol and handoff format. For a directional declaration the target must accept the actual source protocol and writer. Its first line lets the original daemon check that it can send its state. The second line declares the new writer, accepted sources and persistent schema. Cold replacement checks the actual stopped store against that schema. Online replacement checks the target declaration again before sending the signal. See [Runtime continuity](../design/behavior/session-recovery.md#更新时的-runtime-与工作面保全).

The installer and ordinary launch exclusively claim the outgoing instance and artifact immediately before the final owner check. The claim stays beside the original owner receipt until an unsent request or verified takeover releases it. If confirmation is lost, observing the old image cannot authorize another signal or rollback. A different outgoing instance or artifact has its own key. The claim never decides whether a healthy service can be used. [Settings](../../apps/desktop/src/renderer/src/components/settings/SettingsRuntimeVersions.tsx) reads the current image separately from this launch’s outcome. Refreshing it cannot initiate a switch.

Installer process-mode and code-identity observations run in the original Node/Electron runtime through `package-native-observation.mjs` and Core's shipped Koffi dependency. The original installer still owns process admission, inherited image descriptors, architecture and signature checks, child completion and resource cleanup; these reads require no development-tool interpreter on the target.

完整安装与 `--ui-only`／`--runtime-reviewed` 等入口选择、产物路径与安装位置以 [macOS 打包《入口、产物与安装位置》](../guides/macos-packaging.md#入口产物与安装位置) 为准。Changed runtime trees require a nonempty review artifact; the artifact does not prove continuity by itself—the installer also uses the public same-Runtime planned-exec path and confirms the handoff before starting the new GUI. UI-only intent defers that Native transaction and retains the compatible service. Neither route may treat missing startup provenance as proof that healthy Runs must be replaced.

Core and the installer use [ctxmuxOwnerReceiptPath](../../packages/core/src/runtime-paths.ts) to address product provenance by the exact public Runtime ID, daemon instance and artifact manifest digest. A late writer records only that tuple; same-process exec into another artifact has a distinct receipt. [The installer](../../apps/desktop/scripts/package-runtime-upgrade.mjs) reads the preflight tuple as a diagnostic and publishes the candidate tuple only after the original process, state and Runs confirm handoff. An absent or stale receipt does not override verified current kernel, manifest and public protocol facts. Existing legacy receipt files are retained without being read as a fallback.

A changed binary alone does not authorize killing the daemon. If neither Session retention nor semantic resume is possible, explain the loss and obtain the user's explicit confirmation before any destructive restart. The ordinary updater has no force flag that bypasses this boundary. Task acceptance and visual review follow [AGENTS](../../AGENTS.md); packaging reuses their evidence and does not add unrelated regression or review work as an installation prerequisite.

The [remote Core maintenance consumer](../../packages/core/src/remote-core-upgrade.ts) first binds the current Core and Native process images, source manifests, namespaces and held state leases through [OS inspection](../../packages/core/src/remote-core-upgrade-programs.ts). The original producer's public RPC and Native Hello then establish the current identities. A second inspection confirms the same physical objects and reads only the receipt address derived from those identities and that manifest. Missing or mismatched product provenance is reported in the maintenance check; verified current authority continues to protect the exact update and original Runs.

A remote Native cold replacement is available through the same reviewed maintenance operation when the serving Native fails the candidate Core's Runtime contract and the candidate requires a newer protocol generation. The [remote maintenance contract](../design/behavior/session-recovery.md#联邦-runtime-与远端恢复边界) governs review and the effects on running work.

1. **Bind the reviewed target.** The serving Native must persist its runtime ID. Read all Runs through its own SDK as for Core-only maintenance. Pin the running set, Native instance and process birth identity. A newly running process outside the review requires another check.
2. **Stop and preserve.** Stop the original Core, signal the exact Native and confirm its exit. Copy the full Native state directory into the operation's own location, preserving the database, WAL, shared memory, replay files, ownership and modes. An unconfirmed exit or copy cannot authorize starting the candidate.
3. **Activate and reconcile.** The candidate Core activates its Native on the original state directory and socket. Mark the release current only after confirming the same runtime ID, a new daemon instance, every original Session/Run binding, interrupted or exited status for previously running Runs and no regression in retained durable history.

On confirmed replacement failure before the candidate starts, the original Core can restart with its original release and arguments on unchanged state. Inspect uncertain outcomes read-only without replaying replacement. Once the candidate can write new store objects, returning to the old Native requires the preserved copy.

A first install from the App reuses the same maintenance owner and programs. A read-only probe over SSH establishes Linux x64, a sufficient glibc, no installed Core under the target prefix and no owner on the target socket. Execution pushes the portable Core artifact and a pinned Linux Node, stages the release with the same staging program, names it current, writes the start script and, when the user chose it, a user-level systemd unit, then starts the Core and reads its public owner identity. That identity, the service command and the socket are written back to the saved Host; the ordinary connection flow then confirms it. For both install and upgrade, staging uses the selected Node to import the candidate and load the platform primitives required for safe workspace writes. A rejected candidate is neither published nor used to stop the existing service. An uncertain result is inspected read-only and never replayed; behavior and review rules are owned by the [Remote management contract](../design/behavior/remote-management.md#诊断维护与授权入口).
