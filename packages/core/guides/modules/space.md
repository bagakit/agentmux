---
summary: "Durable spatial identities, display layout and exact navigation"
roles: "Agents opening, arranging or navigating workfaces"
when: "Inspect a visible layout or move an exact presentation"
---

# space

<!-- amux:content -->
## Public Mote addresses

A copied `amux://mote/LINK_ID?runtime=RUNTIME` names an opaque durable address at
its original spatial Core. It contains neither a directory nor an original event key.
Read it without registration or navigation:

```sh
amux space link resolve --url 'amux://mote/LINK_ID?runtime=RUNTIME'
```

Use the already authorized original endpoint. The Runtime pin must match; another local
Mote with the same name or ID is not a substitute. A missing or unavailable relation keeps
the exact URI for repair. A link grants no permission, trust or connection. Its linkId is
not a spaceId; search and ordinary Space selectors cannot reinterpret it.

Explicit publication uses `space link ensure --runtime RUNTIME --space SPACE
--operation-id OP [--thread EVENT]`. Keep this exact target and operation after an unknown
write. Only a confirmed durable publication supplies a copyable URL. Concurrent publication
of the same complete target converges its original address; it does not rename, relocate or
replace the Space, event, layout, draft or Session. Opening and resolve never publish.
SDK callers use the same typed `space.link.ensure` and `space.link.resolve` methods.

`app focus --mote 'amux://mote/LINK_ID?runtime=RUNTIME'` resolves at that original
Core before navigating, preserving input by default. Query-free saved Mote/thread URIs
remain literal original Space/event inputs; they are not rewritten or guessed as tokens.

## Read-only presentation cost

`space ls` / `space inspect` omit presentation by default and retain original topology.
Use `space ls --directory` to list the original Spaces, Zones and bindings before choosing a workface. This read omits Tabs, Regions and their display locations.
`--presentation-status` maps to JSON `presentation: "status"`: original names, object
appearance and current status, without timeline, history, recap or conversation-derived
result classification. Use it for ordinary directories and needs-you observations.
`--presentation` still maps to `presentation: true` for full original recap and Focus
ordering. These flags are mutually exclusive. JSON `false` also omits enrichment;
unknown selector strings are rejected. Reading or cancelling either form changes no
Session, Run, input authority, saved reference or draft. Cancellation ends this reader;
a lower-level read already running without cancellation support may finish independently.

`space agent-locations --runtime RUNTIME --session SID` reads the original Core’s
bindings and display occurrences for an already existing Session. Select its original
Source endpoint. A bound Space may have no current display occurrence. Retain all exact
positions and use `space inspect` with the chosen original address before opening it.

## Saved Survey pages and research

Survey references are client preferences over the original Browser/Region or Zone, not
another kind of entity. `space survey-list` reads the exact saved members and organization;
`space ls --presentation` supplies current original locations. Use leaf help before changing
the complete member arrays and their paired expected values.

Open beside an exact Region and explicitly save only the new page:

```sh
amux browser open --url URL --right-of REGION --survey --operation-id OPEN_ID
```

Without `--profile`, Main keeps the persistent default environment. `--private` retains its
own temporary website session. The returned `region` confirms Browser/Tab/Region; `survey`
separately reports registration and saving. This neither collects the project nor creates
a research, and does not change current selection. After partial/unknown registration,
inspect `space survey-list` and repair only that reference; never reopen the Browser.

Select an already-saved page or research through the original App navigator:

```sh
amux app focus --surface survey --browser BROWSER --region REGION
amux app focus --surface survey --zone ZONE
```

For an exact occurrence, additionally supply the complete `--display-workspace`, `--group`,
`--tab`, `--region` tuple from discovery. Selection never collects an unsaved item, changes
its environment or grants input. Actual Survey choice, presentation and saving are separate
facts; an unavailable retained item may remain selected with pending/partial presentation.
An accurate selected member or a research's single confirmed Profile selects its existing
Survey environment view so the saved row remains visible; this never rebinds a page.
Mixed or unknown Profile facts do not manufacture a default environment.
`space focus` navigates Space; switching back to Survey does not select that item there.

Read `browser capture --help` and the capture section of `amux --help --full browser run` for clean PNG
export from this same Browser. `app capture --help` instead captures a presented App Region
with its original workface chrome. These are different pixel scopes.

SDK: `connectBrowserSdk().call('browser.open', {...,survey:true})` uses the same creation.
Use `connectAgentMuxRpc().call('app.focus', {target:{kind:'survey',selection:
{kind:'page',regionId,browserId}},inputPolicy:'preserve'})` for selection; whole research uses
`selection:{kind:'zone',zoneId}`. Optional `target.reference` is the complete four-tuple.
Discover `system.endpoint` methods first: Desktop does not expose standalone
`browser.create`/`browser.close`. Capture the returned Browser ID, never one inferred from a URL.

Core owns durable Space/Zone/Tab/Region identities, topology and bindings; the client
owns presentation, navigation and input focus. Inspect exact locations and display
Workspace/Group occurrences before changing a layout. A presentation move leaves execution
Host, cwd, Session and Run intact. Keep original operation receipts and all location candidates.
space inspect --operation-id reads the original creation even after its Agent is closed: retired
reports its original Session/Run and retirement fact, not a missing creation or a live Agent.
Inspection never creates or reopens. A newly authorized takeover after retirement needs a new
operation ID; keep the previous receipt. Unknown results always keep their original operation.
For a split Source creation, the same exact-operation read includes
`report.execution.diagnostics`: a safe projection of the Source's own admission and
original journal. An authenticated managed Agent can read this metadata without full
binding permission. `state: matched` confirms identity, not helper health or Agent readiness.
Helper Start receipts, Native instance and byte cursors stay separate from the current
connection, capability qualification, the last recorded creation failure's role, stage and
code, and current invalid frame provenance. A missing failure remains unknown.
`execution.placement: unconfirmed`
with a matched intent means the original Coordinator journal is readable while the original
Source placement is unconfirmed. This read can return those journal facts while the Agent
Host is unreachable, and it neither reserves a Region nor starts work. The frozen prompt,
notes, environment, grant and raw Native bytes stay private.
If `request.observationIssue` is present, the lookup was unconfirmed. Retain the original
operation when retrying the read.
Use `--source-host HOST` to select the already authorized original Source and verify its
Runtime. For one tool operation, an approved user or device can use
`agent execution inspect --host local --binding ID --generation ID --request-json JSON`
at this same Source, the original Resource Runtime, with the exact verified operation key.
Full binding and raw terminal reads use their original user/device boundary.

A Project is a repository or directory resource, not a Space. A Zone may hold a Git worktree,
a plain directory or a Topic/Mote workface. One Session may have several display positions;
use IDs verbatim and never infer identity from a name, cwd or the first display position.

For an Agent created from an existing Browser, browser agent-workspace prepare supplies
the execution Workspace through the original Browser/Host owners. Read [browser](browser.md "amux:ref args")
for its preparation and ready receipt; it creates no Zone, Agent or Run. Choose a display
destination here separately, without replacing that execution resource with a view location.

For a shared business Space, keep its original {runtimeId,spaceId} and select an
already authorized RPC endpoint to that authority. Host labels, a current local route,
and an identical Space ID on another Runtime are not replacements.

For an already configured Folder on the selected authority, explicitly register its
original Space/Zone before mounting it. Read that Host's original Workspace metadata
and freeze {hostId,workspacePath,projectRootPath}; a later resource change rejects this
registration rather than substituting another directory. Labels are not resource identity.

<!-- amux:generated command:space.folder.register -->

For an unregistered directory, first observe that exact Source Runtime and absolute path.
The original Files owner verifies a real directory and returns its physical witness,
current original registrations or a typed unavailable/refusal issue. Inspection is read-only;
a path string or a Node-published root is not an execution or sharing grant.

<!-- amux:generated command:space.folder.inspect -->

An explicit register may use the full {runtimeId,directory,workspaceId?} request, retaining
the exact returned directory and witness. Only the transport-approved original user/device
may admit a new root. The Source rechecks the physical directory at admission, reuses
existing configured or graph IDs, and refuses ambiguous candidates until one original
Workspace is explicitly selected. Newly allocated IDs come only from that Source.
The same spatial owner retains Core-only resource facts; Host snapshot, Files and the
ordinary Folder sidebar read those facts without writing Desktop configuration.
Directory admission changes neither Node sharing nor another Core's execution rights.

The configured registration path above remains unchanged. Both forms return the original
reference, Zone, resource and durability. If a reply is unknown, keep the complete original
request. For directory admission inspect the same Source path with the frozen
expectedResource; for a configured resource read space ls and match its exact original
Folder, Zone and binding. A current match is an object observation, not the lost write ACK.
Never automatically repeat registration, mint a replacement identity or substitute current
configuration. Existing conflicting entities, names, layout, drafts and Runs remain intact.

New work in that Space returns to the original authority. Without an explicit Agent
target, that authority uses its own Agent. For a directly configured Agent Core, read
settings executors discover --host HOST on the Space authority and retain its Runtime
identity. agent open --executor EXECUTOR --agent-host HOST --agent-runtime RUNTIME
with the original --space/--zone and --new-tab selects only the Agent location. HOST
belongs to the answering Space Core's namespace, not the observing client's namespace.
The project remains in its original Zone; the remote Agent starts in its own home and
uses the original execution binding for project tools. Both placements are frozen
independently. This explicit target is for new work, not moving an existing Session,
changing a frozen creation or granting access to a different Core. Source/Agent trust
and transport permissions still apply. An unknown result retains the same operation;
inspect it before an explicit continuation and never send its first input again.

Before a new shared launch, read the selected Source's actual owner contracts once.
ordinaryLaunch names the source-zone-background contract: an existing Source-owned Zone,
background focus, and a new Tab or its original Region. It does not advertise the legacy
focused creator. This metadata never gates an original request's inspect/continue or a healthy Agent.
An unavailable/old owner leaves this new shared operation unconfirmed; it does not
mean that its CLI is missing or its existing Run died.

<!-- amux:generated command:agent.open.describe -->

For a direct target, settings executors discover --host HOST --executor EXECUTOR
--refresh false reads only that selected Executor without checking an executable. The
route.executors JSON selector uses the same executorId and original target owner.
The selected target's Executor inventory may include its Provider's safe launchOptions
and actual creationContract. For a new background Agent in an existing Zone, pass its
configRevision as --executor-revision REV. A changed configuration requires a fresh
choice and a new operation. Keep the original revision on retries.
Missing declarations stay unconfirmed. Executable availability
does not establish native routing qualification. For new work, agent open accepts
--launch-options FILE|- (option/choice IDs), --agentmux-note TEXT and --cols/--rows.
Core preserves the caller's prompt and note independently from Source business context;
only its final outbound owner composes platform context. The immutable request and
adopted-route parent/child bind these exact contributions. After an unknown result retain
the original operation and full input; changed choices, notes or dimensions need a new intent.

## Associate an independent original Coordinator

When only A can reach B, keep A's original execution Coordinator and creation C.
B does not need a reverse Host or an A Session copy. Read B's agent.open.describe
once for this new operation and require externalAssociation:1. Retain the exact B
Runtime/Workspace/directory from its original Zone and the original A continuation.

`agent execution binding --input FILE|-` accepts `{bindingId,view:"association"}`
on A's original authenticated endpoint. Only this explicit view adds association:
its confirmed state contains the original reference and journal-frozen agentRuntimeId,
resourceRuntimeId and resourceWorkspacePath. Missing frozen facts are unconfirmed;
current Host names, routes or service identity do not fill them. Ordinary binding,
inspect, continue and rejoin keep their original behavior and permission boundary.

Use `inspectCoordinatorAgentReference(aRpc, reference, expectedResource)` from
`@agentmux/core/agent-open-reference` with
`reference={kind:"coordinator-agent",runtimeId:A,binding:{bindingId,agentSessionId,createOperationId:C}}`
and `expectedResource={runtimeId:B,workspaceId,workspacePath}`. This finite reader
checks A's actual owner, original journal and original Session creation/tool binding.
It does not open general Host observations, create, send input, qualify a Provider
or claim the Run is currently connected. Unconfirmed results retain the original
reference. This contract covers A's Agent and Coordinator on that same Core.

Then use `agent open --association FILE|- --space SPACE --zone ZONE --new-tab
--operation-id L` on B, or the same public agent.open with
`content={kind:"agent-session",reference,expectedResource}` and `focus:false`.
The file contains `{reference,expectedResource}`. An exact empty Tab/Region destination
can replace --new-tab. B atomically validates its current original resource and slot,
records L and returns association plus its business address. Only that acknowledged
write reports confirmed save durability; a later inspect or unchanged reentry reports
the current retained membership without reconstructing its original write ACK. The report's agent is
null: opened confirms only that reference's membership, never A creation or input.
The Region contains only an association locator; it cannot select B's same-named SID.
Source metadata retains the original A Runtime/SID with unavailable observation
where no original A carrier exists. B member controls refuse that external target.
An unreadable association emits a separate watch event with type:association,
association:{regionId,operationId:L}, and state:{status:unavailable,issue}. It has no
invented member, Runtime or SID. The original Region/L and healthy neighbors remain;
an already observed same-L selector stays unavailable rather than being removed.
Source association uses B's original authenticated Space writer, including a valid
B managed caller. That permission never authorizes reading or controlling A.

Read an unknown L with `space inspect --operation-id L`. An explicit same-L reentry
keeps the same reference/resource/address and does not recreate C or resend input.
Changing them requires a separate explicit association intent. Source association
never grants Start, managed-Agent, PMO or native human approval authority. Use A's
separately authenticated original SDK for its controls and original continuation.

For a new creation carrying Source-generated context, the original Coordinator
requires the actual selected target handler's complete ordinary launch contract
before either helper Start. Its matching Runtime/Executor receipt stays in that
same original journal. A missing receipt keeps that new C unconfirmed; explicit
same-C continuation may obtain it after the target is updated. An existing original
Session or confirmed receipt does not lose qualification when that metadata field
later disappears. It is not Provider/Native qualification or a grant of input.

<!-- amux:generated command:space.snapshot -->
<!-- amux:generated command:space.watch -->
<!-- amux:generated command:space.apply -->

Snapshot prints one complete decoded business projection and exits. Watch first returns
that same scoped snapshot with any explicit resnapshot gap, then ordered entity deltas.
The SDK equivalents are readSpaceSnapshot and observeSpace over the original public
subscription port. Their begin/part/complete transport reuses the existing framed carrier;
cumulative Space size is not a single RPC-frame or whole-observation value limit.
A revision is this source graph's CAS revision, so unrelated writes may advance it.
A cursor is not a retained event-history promise: reconnect starts an explicit snapshot.

<!-- amux:generated command:space.sessions.watch -->

Session state uses this separate related reader. The SDK observeSpaceSessionStates
returns the original Space opening, then source-qualified member summaries, exact
missing/unavailable observations, membership removal and original process events.
The Space Core selects only its members; each Session Core answers for its exact
Runtime and SID. A source-local Host alias never means the observer's local machine.
This stream does not preload terminal output or history, grant input, or change
private window layout. Metadata missing does not remove a business member. Retain
the last confirmed view when disconnected, then reopen the same Space reference;
this read never retries creation or its first input.

Member observations may include source-owned `occurrences`, one for each exact Region.
Each retains its original creation operation reference, confirmed project/Agent Runtime
and either the adopted execution chain, confirmed same Runtime or unconfirmed relation.
Match that Region before presenting a path. The route used by the viewing client to
reach this Space is a separate access fact; do not append it to the execution chain.
Several Regions can reference the same Session through different original chains.
Their paths stay separate; ambiguous metadata authority does not remove those members.
Old or unreadable admissions remain unconfirmed, never inferred from current Host
configuration, labels or the available Agent choices. These path facts grant no input.

Read settings hosts ls on the Space authority for its configured Agent choices,
then use that same authority's settings executors discover for the selected Host.
Configuration labels and saved Runtime pins are separate from live executor facts.
An optional choices read must not delay opening the original project or using its
default Agent. An unavailable catalogue never substitutes the observing client's Hosts.

The shared scope contains only Space/Zone/Tab/Region membership, original Session/Run
references and Zone–Space bindings. Host references retain that source Runtime's namespace;
do not use its local string as this client's local machine. Session references do not
prove a Run is currently healthy or grant input permission. Window groups, ratios,
selection, focus, opaque client resources and unsent drafts remain with their original
owners and are neither overwritten nor uploaded by this business projection.

Apply accepts exact business upserts, an optional complete binding list for this one
Space, and explicit removal IDs at --revision. It merges into the original source graph;
a filtered snapshot is not a replacement graph. Unrelated Spaces and existing window
records are retained. Name changes and creation associations keep their existing mutation
owners; opening/creating Agents still uses the original agent.open authority. Keep both
edits on conflict, and after an unknown write read the same source without automatically
repeating it. Unavailable observations retain the last confirmed Space and original
identities; cancelling a reader does not stop a Session, Run or execution helper.

space mv refuses a Region whose Tab has several display occurrences
(SPACE_MOVE_MULTIPLE_OCCURRENCES_UNSUPPORTED) and keeps every reference and the healthy Agent;
remove a display binding separately. space unbind of the last display reference never closes
or deletes the entity; an explicit Close is separate. space swap exchanges two Regions of the
same Tab across all its presentations and keeps Session, Run, cwd, documents, drafts, split
ratios and the logical active Region. Cross-Tab, closing or ambiguous targets are refused
before anything changes, and swapping a Region with itself returns unchanged. space focus
--expect-session keeps that condition in the receipt as navigation.expectedAgentSessionId.
Add --expect-host HOST with --expect-session to check the original Agent Host as well; the
receipt preserves navigation.expectedAgentHostId. These conditions grant no Agent access.
Presentation operations do not take input by default; if the original input loses
eligibility, the receipt is partial with that input issue and keeps the applied result.
Only save.diskDurability: confirmed is a durable save.

Close uses the connected Desktop's original Main owner, independently of raw spatial graph
editing. First read exact display Workspace, Group, Tab and Region IDs from space ls.
`space close prepare --input FILE|-` accepts an exact target and caller-owned operation ID:
`{"operationId":"original-close","target":{"kind":"tab-occurrence","displayWorkspaceId":"WORKSPACE","groupId":"GROUP","tabId":"TAB"},"keepAgentSessions":false}`.
For one Region, use `kind:"region"` plus its `regionId`; it never expands to a whole Tab.
To close a saved local Tab with no placement, inspect its original Tab and Workspace, then
use `{"kind":"unplaced-tab","workspaceId":"WORKSPACE","tabId":"TAB"}` as the target.
The owner checks that the Tab has no real placement when preparing and applying this plan.
Preparation durably freezes references, draft witnesses and the exact proposed resources,
without stopping anything or copying document bodies. `keepAgentSessions:true` sends no
new Agent Stop; it does not cancel or refute an earlier Stop. Raw terminals and Browser
resources retain their own original close semantics. Managed Agents may prepare and read
their own Host-scoped plans but cannot approve discard, Stop or Browser close.

`space close inspect --operation-id ID` returns the original plan, preparedBy and separately
approvedBy, every real child result and independent client-projection/spatial save facts.
Apply with `space close apply --input FILE|-` using the original `operationId`,
`expectedPlanDigest` and complete `decisions`. Each original dirty document needs its exact
`{"action":"discard","document":...,"expectedDraft":...}`; each Stop needs
`{"action":"stop","control":...}`; a Browser needs `{"action":"close-browser","browserId":...}`.
An explicitly unconfirmed Agent binding can instead close only its exact View with
`{"action":"close-view-only","regionId":...,"expectedWitness":...}`. Copy these complete
objects from the frozen plan; the SDK `spaceCloseDecisions(plan)` returns this finite set.
Only a transport-approved person/device may apply it. Agent text is not an approval.
Every child rechecks its original Run and last View before effect; dirty witnesses are
checked again in the final client state transaction after external waits. New input,
pending save/composition, changed bindings and unknown Stop results retain the affected
Regions. Independent confirmed content can close, yielding a partial result.

Keep the original operation after partial/unknown, including a disk-confirmation failure.
Inspect never reapplies children or guesses a historical ACK from current Run status.
`space close ls [--input FILE|-]` discovers original IDs after reopening: `{}` reads a
bounded page; optionally supply `limit` (1–100) and the exact returned `nextCursor`.
This is an explicit cold live-page read of thin original journal members, not a snapshot;
new members behind the cursor require a new scan. Its cursor fixes the original owner
and authenticated actor scope. Empty actor-filtered pages can still have a next cursor;
source failures are partial/unconfirmed, never a confirmed empty namespace. These reads
do not query Native, start recovery or replay any operation. A readable cold record
preserves obtained child ACKs but does not certify its previous writer's disk-sync ACK.

For a new Agent, `amux agent open --executor ID --execution-workspace AGENT_WORKSPACE
--tool-workspace RESOURCE_WORKSPACE --zone ZONE --new-tab` keeps the Agent Run location
separate from the project/tool resource and display destination. Both Workspace references must
be explicit; this mode requires a transport-authenticated user/device without a managed Agent
caller. It cannot be combined with native resume, fork or new Zone resources. Spatial receipts
retain the original Session toolExecution binding alongside its Agent Host/cwd; moving its
presentation or inspecting it never changes either execution identity.

Read the client-owned Agent list order with amux space agent-order --display-workspace WORKSPACE.
With --input FILE|- provide {order:[{hostId,agentSessionId}],expectedOrder?:[...]} to change that
exact Workspace preference. Confirmed derivation trees stay adjacent, parent before descendants;
moving any member orders its whole tree. An empty order restores automatic order: startup order
with observed A2A peers nearby. Saved manual groups retain precedence; new groups follow them.
effectiveOrder includes confirmed retained members; the GUI's + Closed checkbox only filters
presentation. Relationship observation gaps remain issues, never permission to stop an Agent.
This changes no placement, focus or Run. Applied order and confirmed storage durability are
separate receipts. After a partial/unknown save, read that exact scope before another write.

Survey is Know's browsing and research entry. It retains whole research Zone references
and exact page references {regionId,browserId} through one client preference owner.
Read the connected client's Survey list with amux space survey-list. Global
space ls --presentation includes the same organization, whole Zone items and exact
pages, even inside collapsed groups. Manual groups organize Zone references only; they are not
spatial Tab Groups. With --input FILE|- provide {organization:{ungrouped:[ZONE],
groups:[{groupId,name,collapsed,zoneIds:[ZONE]}]},expected:originalStoredOrganization}.
Use exact saved Zone and list-group IDs, each item once. Create, rename, collapse,
dissolve and reorder by replacing that organization at its exact expected value.
Organization writes preserve membership; omitted members return to ungrouped.
Manual pins are a separate presentation preference in the same owner. Read
pinnedReferences, then use --input with {pin:{reference:{kind:"zone",zoneId:ZONE},
pinned:true,expectedPinned:false}}, or {kind:"page",regionId:REGION,browserId:BROWSER}
for an exact page. Unpin with pinned:false and its current expectedPinned. Ordinary
system links never imply a pin. Pinning keeps membership, original organization,
resources and inputs; unpinning returns to that original organization. Known saved
items can be unpinned even while their source is unavailable. Partial reads retain
unread neighboring preference records; inspect the original list and repair only
the exact preference after an unknown save, without reopening or moving content.
Read collectedZoneIds from the same list. Explicit collection/restoration uses
{collection:{zoneIds:[ZONE],expectedZoneIds:originalCollectedZoneIds}}. These IDs
are a set; organization still owns order. New members require a confirmed exact
Zone; an unavailable saved member can remain. Both changes can share one atomic
input. Never infer original membership from all Browser/Tab topology. Content,
selection, layout, cwd and Runs stay unchanged. Applied preferences and disk confirmation
are separate. After a partial or unknown save, read this same list before changing it.
A missing client owner is unavailable, never an empty confirmed list.

Survey presentation also reports profileView as {kind:"default"},
{kind:"profile",profileId}, or null when the original view is unconfirmed.
An unconfirmed view does not assert a default login environment. This is the connected client's browsing view and next
page choice, not the Profile bound to every visible Browser or a grant of input
permission. Read each actual page's Main-confirmed Profile. Changing the view does
not rebind, reload or copy live pages; mixed whole research keeps its original scope.

Read pageReferences from that same list in their saved order. To change only precise page membership or order use
{collection:{pageReferences:[{regionId,browserId}],expectedPageReferences:originalPageReferences}}.
Page arrays are ordered: reordering the same members is a change, and expectedPageReferences must
match the complete original order. A stale order is refused without replacing later preferences.
Zone membership uses its matching expected set; omitted scopes stay unchanged.
Pages and Zone membership can share one input. New page references must match the original
Region's actual Browser; unavailable saved references may remain. Current Tab/Zone and
placement come from Core, not saved display coordinates. A replacement Browser in the
same Region does not inherit the original reference, and missing placement never expands
its scope to the entire Zone. Closing a Survey reference leaves the page and task intact.
Opening a page with an explicit Profile admits only that confirmed page; default/private/Capsule task
pages, discovery and cold restoration do not auto-admit pages. Survey's explicitly created
default pages still belong through their own creation intent. Read and repair the original
reference after an unknown save; do not reopen the Browser or overwrite unobserved members.

A Host's home workface opens from its exact homeDirectory, read with settings hosts home
--host HOST; [settings](settings.md "amux:ref") owns that read. Retain the returned Host/path and never
expand a remote ~ with local environment facts. Opening an existing home reuses its durable
Folder/Zone/Tab work and does not change any Session cwd or create an Agent.

[spatial](../shared/spatial.md "amux:include")

## Save a Category or ordinary Topic avatar

`space object avatar read --input FILE|-` reads an exact original target and its current
appearance revision. Category targets are `{kind:"category",categoryId,objectKey}`;
ordinary Topic targets are `{kind:"topic",workspaceId,topicId,objectKey}`. Use the IDs and
content key from the original Topic/Category owner. `topic category ls` returns
`categoryId` and `spaceId`: use `spaceId` as the Category `objectKey`. For an ordinary
Topic, run `topic inspect --topic ID`; require its actual `contentKind:"topic"`,
`workspaceId` and `contentIdentity`, then construct:
`{kind:"topic",workspaceId:topic.workspaceId,topicId:topic.topicId,objectKey:topic.contentIdentity}`.
The optional identity fields can be unavailable; keep the target unknown in that case.
Do not decode `zoneId` or derive a key from `directoryPath`, a title or the caller's cwd.
For example, feed `{target:{kind:"topic",workspaceId:"RETURNED_WORKSPACE_ID",topicId:"RETURNED_TOPIC_ID",objectKey:"RETURNED_CONTENT_IDENTITY"}}`
to `space object avatar read --input -`, replacing all values from that same inspection.
Reading never uploads, publishes or repairs a missing directory.

For a semantic icon or reset, use `space object avatar save --input FILE|-` with
`{target,beforeRevision,choice:"book"}` or `choice:null`. These are ordinary configuration
CAS edits, including for an authenticated Agent. They have no asset operation or historical
ACK. Inspect the same current value after an unknown save; do not infer that the old write
was acknowledged. Confirmed remote object identities can use icon/reset even where this
Desktop cannot write their image files.

A PNG crop is one complete publication: `{target,operationId,beforeRevision,
choice:{kind:"png",dataUrl:"data:image/png;base64,..."}}`. It uses the existing local object
image directory and the original configuration owner. Supply the exact bounded static
256×256 PNG; the service validates its bytes, and does not render an image on your behalf.
The trusted transport fixes the original actor; actor/principal fields are not input.
Keep the complete original request. Read `{target,operationId}` to inspect that publication.
`readerIdentity` identifies this trusted query; `operation.actor` identifies the original
publisher. A saved asset ACK must bind that reader to the original actor and the hash of
the complete original request, including its target, baseline, operation and PNG. Another actor’s matching payload or operation is historical evidence, not this
caller’s submission confirmation. A direct internal Mote history read without trusted
context has no reader identity; old actorless history never acquires the present reader.
`publication-unknown` and unconfirmed durability remain unknown even when current values
look equal. Do not repeat it with a new operation ID. A later separately chosen appearance
needs an explicit fresh intent and the currently inspected baseline; retain the old request.
Old Mote publication records without an actor remain readable with unavailable attribution;
reading cannot attribute or resume them as the present caller. These avatar operations do
not create, replace, stop or change the execution directory of any Agent.

## Interact with one mounted member

Use `connectSpaceMember(rpc, target)` from `@agentmux/core/space-member-client` for an original Hosted full Session and its existing terminal/input machinery. The target contains the original Space reference, Region, execution Runtime, Session and expected Run. Add `expectedAdmission:{kind:'creation',operationId:C}` or `{kind:'association',operationId:L}` when the operation must retain its original admission. The Source validates that locator before either local or foreign control; another C with the same Region/SID/Run is not interchangeable. Omitted pins keep the existing caller contract. A matching external L still returns `SPACE_MEMBER_EXTERNAL_COORDINATOR`; use the separately authenticated original Coordinator rather than a reverse Source transport. Its membership and frozen route remain at the source Core; the execution Core separately authorizes the current viewer. The client never imports that Session into another Core’s local namespace.

`space member call --input FILE|-` and `space member watch --input FILE|-` expose the same finite protocol. The JSON envelope is `{target, call:{method,params}}`; inner parameters retain the existing Hosted owner fence, consumer, exact Session/Run and original input operation. Calls allow exact metadata, terminal attachment/replay/resize, raw Agent input, prompt submission, original input/interaction inspection, and explicit `rejoinAgentInputWaiting({ref})`. Rejoin accepts exactly one original prompt waiting reference: `ref.key` must match the selected SID and expected Run, and `waitGeneration` is validated by the existing input owner. Do not supply a caller, scope, extra authority or a second argument; do not reconstruct a waiting generation or mint another input OP. Rejoin acknowledgement is not input completion; inspect the original canonical receipt. This does not add automatic retries or Session recovery. Watch allows only the selected Session events or terminal/replay stream. No inventory, new Agent, stop/recovery, history, A2A or native human approval is included. Use the original execution device’s human entry for a pending native permission or question; an intermediate transport account cannot answer as that person.

A failed observer keeps the original Space, Agent and pending input. A changed member or Run refuses only that exact action. Composer submissions retain their original submission ID and exact input key for receipt inspection. Raw write/paste has a Native acknowledgement but no caller-owned business operation ID; an unknown raw acknowledgement is not automatically resent or presented as an inspectable operation. The client does not change either input’s target. Closing a mounted reader releases its observation, never its Run.

## Names at their original Source and execution owners

<!-- amux:generated command:space.member.name.inspect -->
<!-- amux:generated command:space.member.name.change -->

A qualified name target reuses the original member identity and requires
expectedAdmission:{kind:creation|association,operationId:C|L}. Names require no
expectedRun. The Source resolves its exact occurrence: object:tab writes its own
original Tab, while object:agent reaches the actual execution Core's local label
owner through the frozen execution route and the current viewer's finite name
grant. A membership reference, creator certificate or Terminal grant is not a
name grant. Same SID at another Runtime, Region or C/L is another target.

Inspect returns the current override/source/nameRevision and optionally one exact
original operation record. Its diskAcknowledgement is always not-observed: a read
of an applied record cannot acknowledge the original disk write. Change accepts
one rename with operationId/name/expectedNameRevision/source(manual|launch|derived),
or explicit confirm with the original operationId. Rename uses the original label
CAS, priority and audit owner. Confirm only flushes that original document; it
never replays a name or replaces a later manual edit. Preserve unknown results
and their original input. The two names have independent operations and ACKs.

For example, the original Source CLI input is:

```json
{"target":{"reference":{"runtimeId":"B","spaceId":"Space"},"regionId":"Region","runtimeId":"D","agentSessionId":"SID","expectedAdmission":{"kind":"creation","operationId":"C"}},"object":"agent","change":{"kind":"rename","operationId":"name-OP","name":"Agent name","expectedNameRevision":0,"source":"launch"}}
```

Use `amux space member name change --input request.json`; use the same target and
object with operationId for inspect. The public SDK createNameControlClient uses
the same strict DTO and original public transport, without retry or caller fields.
Replies contain only the exact label and operation, never the whole spatial graph.

For an external association L, the Source may name its original Tab. The Agent is
still owned by its independent Coordinator: use that separately authenticated
original witness and local name API with its real creation C, not L. The Source
never creates a reverse transport or borrows a same-SID local Agent. Old receiving
client agent.rename overrides stay in their original files and are not migrated
or presented as execution-owner confirmation. These saves concern AgentMux display
names; Provider native-name synchronization is separate and is not claimed here.
