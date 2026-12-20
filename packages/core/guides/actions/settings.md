# settings

<!-- amux:content -->
These commands act with the current Unix user's configuration authority. Agent identity
does not establish human approval. CONTROL_UNAVAILABLE means this host owner could not
be reached; do not read or write an alternative configuration. Settings inspect is partial:
it exposes the supported subset, not the entire client configuration. Saving configuration
does not launch an Agent or certify Agent health. No Runtime is started or connected for help.

Agent availability checks continue behind the restored workspace. A pending or failed
check does not disable an existing healthy Agent or certify that an Agent is available.
Use `amux settings executors refresh <executor-id> --host <host-id>` for the exact configured
Executor and Host to check again.

Use settings inspect notes or settings inspect goals to discover reading and starting-view
preferences, including their legal values and defaults. For example, settings set notes.fontSize 16
adjusts note body text; settings set goals.defaultView board applies to newly opened Goals views.
Views already open keep their starting view. settings set goals.showFinished true opens the
first page of older finished goals in History by default. settings inspect goals.freshness
shows the saved aging, stale and history thresholds in days. To change them together, use
`settings set goals.freshness '{"agingDays":7,"staleDays":30,"historyDays":30,"daysPerDoubling":2}'`.
Set daysPerDoubling to 0 for fixed thresholds. These preferences do not edit note files or
change Goal lifecycle.

settings inspect notes also reports the managed notes.directory. To move Note bodies and
their Notebook catalog together, use settings set notes.directory <DIRECTORY> --operation-id ID.
Keep that original ID. After an unknown or failed acknowledgement, inspect notebook inspect
--operation-id ID, then explicitly retry the same directory and ID to finish its original move.
Existing Note identities and original copies remain retained until the move is acknowledged.

When one value cannot be read this time, settings inspect still returns every other entry and
lists that key under issues with its code and reason. An issue means the value is unknown, not
absent or default; do not set it from the issue alone. Inspect the exact key to read it again;
asking for it by name reports its own failure.

Resource input uses --input <file|->. Input is bounded UTF-8 JSON, read from a file or stdin (-). Create takes a field
object; the ID occurs only in the positional argument. Update takes {"changes": {...},
"expected": {...}} with nonempty changes and optional expected fields. Delete optionally
takes {"expected": {...}} using the complete inspected editable value. Arrays and objects
replace that entire field. The service owns legal fields, defaults, identities, references,
CAS and persistence. IDs and input paths are literal data, with no shell expansion.

Creation-source trust is configured explicitly by a transport-approved user. Read
settings hosts trusted-sources --host <id> to obtain that Host authority and its public
key fingerprint. After verifying both source and target, settings hosts trust-source --host <id>
--input <file|-> accepts exactly {"sourceRuntimeId":string,"publicKey":string,
"targetRuntimeId":string,"targetKeyFingerprint":string}. The target identity must still
match the reviewed values when it accepts approval. Managed Agents and devices cannot
approve source trust. Opening a remote Agent never silently trusts a key or copies the
caller capability to the target Host.

Message-source trust uses the same Runtime identity with a separate `agent-message`
approval: `settings hosts message-trusted-sources --host <id>` reads its authority
and message pins; `settings hosts trust-message-source --host <id> --input <file|->`
accepts the same four exact identity fields. Creation approval never enables messages.
Only the authenticated person can approve either purpose. Approve each message
direction explicitly when replies are needed; a network return route is unnecessary
because the original sender can synchronize the worker's signed outbox. These reads
do not prove delivery, Agent adoption or completion.

Use one literal executable name or path in command. Leave paths with spaces unquoted.
Put each launch argument in args, preserving empty strings. Never supply a shell command line.

settings executors ls lists global saved templates. Saving a template does not register it.
Use settings executors discover --host <id> and check routeHostId and runtimeId. For the
same ID, the Host prefers registered, then configured, then provider-default. A failed query
leaves the inventory unknown.

settings executors register <id> --host <id> --input <file|-> saves a complete config.
Use absolute paths or PATH command names on that Host. To replace a registration, pass
its configRevision from discover as expectedRevision. Registration never installs or launches software.

Both configurations accept rotation. See `amux --help settings executors register` for fields
and strategies. Template updates replace rotation in full when supplied. Remove it with
`{"changes":{"rotation":null}}`. For a Host registration, omit rotation from the replacement
config to use the base command alone. Pausing every profile blocks new Sessions on that Executor.
Existing Sessions keep their profile. Automatic fallback requires a confirmed missing executable
before launch. Never resend input or switch profiles after an uncertain launch.

Registration and discovery expose the base command and public profile IDs and labels.
Keep secrets out of these fields. Neither response includes args, env or profile overrides.
In the optional rotation summary from discover, nextId estimates the first choice,
profiles[].active counts starting and retained Sessions, and last.attempted records choices.
Missing counts are unknown. A selection alone cannot confirm launch success.

Executor refresh checks only the saved template's base command on the exact Host.
`available` means a regular executable was found. `missing` applies only to this lookup.
The software may be installed and an override may still work. `check-failed` retains
cause.code/message. Refresh never starts, stops or resumes an Agent, saves configuration
or establishes Agent health. For a supported Provider with rotation, discover leaves
availability `unknown` even with --refresh true. Core checks the selected profile at launch.
An explicit `agent provider probe` runs the ACP check with the Host's base command, args
and env without selecting a profile.

For managed Hooks, `settings providers hooks-list` groups enabled profiles by their
effective native configuration. If one Executor has several destinations, select one
scope and its revision for `settings providers hooks-update`. An Executor-only update
never writes to multiple destinations. Use the original Run to confirm native loading.

Use settings hosts test --input <file|-> for an unsaved connection draft.
Repair an already-bound SSH route with settings hosts update <id> --input <file|->, carrying complete expected and candidate Host records. This confirms the same Runtime and preserves Sessions and Runs. An unknown reply requires settings hosts ls readback; never replay Run operations.
Use settings hosts inspect --host <id> for one exact route's passive Runtime observation.
It returns the original configuration snapshot (null without a Host configuration owner),
separate semantic owner, Native identity, diagnostics and retained Run/attachment/output
facts. Source failures remain explicit; an unavailable source is not an empty inventory
or proof of a dead Agent. readAt is this service's read completion; resources.observedAt
remains the original producer sample time. Native build/protocol and bundled artifact
are not the serving Core version. Observation never starts Native, resumes a Session,
attaches a reader or grants source trust. Cancel ends only this read; keep original work.

Host upgrade-check is a read-only maintenance probe, including for an incompatible
ordinary handshake. It identifies the original headless Core, exact candidate and whether
healthy Runs can be retained. upgrade requires the complete checked expected value and
an explicit operationId in its JSON input. It only updates a saved exact Host; it never
fetches npm latest or replaces an unqualified Native Runtime. An unknown result requires
upgrade-inspect with the same operationId; neither inspect nor reconnect replays upgrade.
When the serving Native is older than the candidate and keeps its Runtime ID in its state,
reason is native-replacement: nativeReplacement lists the running Runs that end and the
state size, and expected pins them. Upgrading with that expected stops the exact Native,
keeps a copy of its state, and starts the candidate Native on the same state; Sessions,
history and the Runtime ID are kept, and ended Runs continue through Session recovery. A
Run that started after the check refuses the upgrade before anything stops; check again.
Updates require an exact Linux x64 headless owner with verified leases and an explicit
supported launch environment. Additional launch configuration is refused before stopping
the owner; it is not copied into deployment receipts, and the refused upgrade leaves existing
Runs available.
Exit 0 means the Host diagnostic returned facts, including unsupported/check-failed; it
does not prove the connection is healthy.

`amux settings workspaces register --input <file|->` accepts {hostId,path,name?,expectedHost?}.
Supply the full saved Host record as expectedHost to require the original connection configuration.
This registers an existing directory without running Git or creating a worktree. It returns
Workspace identity. Discover the actual Project again with app snapshot.
Paths are preserved including trailing spaces; no shell expansion or trimming occurs.
The owner interprets the optional name and reports changed=false for an unchanged registration.

Use `amux settings workspaces migrate --input <file|->` on the original local Desktop.
Preview with {"step":"preview","source":{"id":"old","runtimeId":"original"},"target":{"id":"new","runtimeId":"current"}}.
Inspect all returned items. Send the same pair with step "apply" and the exact returned planId
to recheck and back up the original workface before registering verified existing directories.
The receipt includes backupPath and per-directory outcomes. Preview again after uncertainty.
No files, sessions, credentials or device grants are transferred.

Browser-link forget accepts a literal scheme or --input carrying exactly {"scheme": string}.
Use amux settings browser-links forget --input <file|-> for the JSON carrier.
An empty scheme and option-looking scheme are literal values; use JSON for a stored key
that argv cannot represent, such as NUL. Forget removes the current choice, not a choice
captured by an earlier list. An absent choice is unchanged and the next link asks again.
Forgetting a remembered choice never expands browser access. There is no choice setter
or bypass of a person's application-link choice. It does not establish human approval.

Theme resources use settings themes ls / inspect / create / update / delete. The catalog includes
readonly built-ins and issues for unsupported saved records; those records are retained. ls also returns
iconCatalog: groups with labels/descriptions, semantic icons with exact id, label, description, groupId
and defaultGlyph, and the available glyph IDs. This read-only metadata comes from the same client catalog
as Appearance settings. Use an exact semantic ID as a theme icons key and a discovered glyph ID for
{kind: "glyph", glyph: ID}, or embed validated path data. Theme drawings never change control meaning,
permissions or accessible labels. Choose an available ID using settings set appearance.themeId ID. A theme value is the complete versioned data
without its envelope ID. Create/update also accept the complete exported document when its ID matches the exact target; no ID rename is inferred. Editing a built-in requires a custom. copy. Custom update requires
{changes, expected: completeOriginalValue}; custom delete requires {expected: originalValue},
including the original raw JSON for an unsupported record. Deleting the active custom theme
returns atomically to the default and preserves application brightness and explicit Terminal colors.
settings themes inspect ID --output FILE creates an atomic new UTF-8 JSON theme file, including its exact ID,
both variants and embedded icon assets. Existing files or symlinks are not replaced. inspect also returns
the owner-authored document alongside its usual value metadata; Core does not interpret visual fields.
That exported file can be used directly by create with the same custom ID; an existing ID requires explicit
update with {changes: document, expected: originalValueOrDocument}, or a separate ID authored in the file.

