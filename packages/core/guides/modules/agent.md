---
summary: "Agent Sessions, original inputs, conversation and lifecycle"
roles: "All Agents; execution and coordination"
when: "Inspect, open, communicate with or recover an Agent"
---

# agent

<!-- amux:content -->
Use `amux agent recovery activity --host local` to check the recovery queues
and the calling Session’s own retained events without starting a Run.

## Find the right Session

Use `amux agent ls` to discover the full Session ID and `routeHostId`. On the same
endpoint, `amux agent inspect --host ROUTE_HOST_ID --session SID` reads just that
route. Without a known route use `amux agent inspect --session SID` to check for
duplicates across Hosts. After the first exact match, this read-only inspection
waits up to 500 ms more for remote duplicate checks. A confirmed duplicate still
fails. A Host in `unavailable` is unresolved. Check that exact route explicitly
before relying on uniqueness. No write uses this observation deadline.
Keep the current Run and original receipts. Core owns the durable
Session, Provider semantics, input permission and recovery. ctxmux owns Run,
process and bytes. Executor and display Region are separate identities. A failed
observation never authorizes stopping a healthy Run.

- **Working with a peer?** Read [message](message.md "amux:ref code") for `message ls/read`,
  proof of retrieval, sending and replying between Sessions. Each remote direction
  requires its own receiving approval. A signed Outbox save alone cannot confirm delivery.
- **Opening a Session?** Use `amux agent open --help` for launch modes,
  `amux --help --full agent open` for the workflow and [space](space.md "amux:ref code")
  for placement and focus. Use `amux agent native --help` to find or continue saved
  Provider conversations. Reading and cancellation operate no Session or Run.
- **Checking an existing Session?** `amux agent refresh --session ID` rereads it.
  Refresh neither promises a native identity nor reopens a retired Session.

For a complete participant set, page agent ls to nextCursor=null. Narrow by the actual
Executor/Provider before reading status. Use semantic=active for current work; running alone
does not mean active. status, semantic, readiness and unavailable facts remain distinct.
lastActivity is the original typed event: waiting, completion and idle times do not mean a
recent working time. since is metadata updatedAt; activity-since selects original activity.
No task category is inferred from names, and one registered role is not a multi-Agent group.

Read status.observation.semantic for the whole Agent and its confirmed child work.
status.observation.mainSession describes the original native main session independently;
subagentSessions retains native child IDs, turn/source ordering, states and original
observation times. These native children do not create AgentMux Sessions. A main idle
observation does not complete a task or permit idle-only input while child work remains.
After an owner restart, mainSessionActivity retains the original main observation;
currentActivity remains separately qualified for live input decisions.

## Read conversation and history

Use `amux --help --full agent conversation inspect` for history selectors and cursor rules.
Start with `amux agent conversation inspect --limit 3 --host HOST --session SID` for
a small recent window. Background readers must use JSON with `background:true` on
every page. Preserve the original source, cursor and representation. For incomplete
fragments keep the record and cursor. Once complete, omit the record and use the
older or newer navigation cursor.

For folded processes use `--process-details deferred`. Speech and interactions
stay complete. Read a full process with its frozen versioned anchor via
`inspect --input`, omitting `processDetails`. A plain record lookup finds the
current original and surrounding history. Deferral reduces payload. Source reads
depend on the Provider. Stopping a watch parks its window. Use
`agent conversation release` when finished or let Core dispose it.

For a person-named original record, use `amux agent conversation landmark ls` with the exact
Host and Session. `amux agent conversation landmark apply --input FILE|-` accepts create,
rename or remove with the original operation ID and expected metadata revision. Reading an
operation shows the observed record. Confirm durability through that same authorized
operation. Reading points never send input or change the original Run.

Original turnOutcome records completed, failed or interrupted independently of metrics and current
activity; deferred headers retain it. Failed outcomes preserve the Provider diagnosis and exact
original turn. Optional publicMessage is a safe sharing summary, not permission to publish or retry.

Use `agent history --host HOST --session SID --source native --kind model-usage --limit 80`
for a recent sample without conversation bodies. Each identified response contributes once.
Rates estimate output per active second between native usage updates, including first-token
latency and excluding paired tool intervals. The completed turn uses full elapsed time.
Missing timing means no speed. A truncated sample cannot establish lifetime totals.

Use `agent history --host HOST --session SID --source native --kind turn-timing --timing-details --limit 30`
for recent response timings in chronological order. Engine, generation, first output, connection
and tool clocks can overlap. Use --timing-retries to include observed response retries and
the subset attributed to request timeouts. Omitted observations are unknown. Never label the remaining time as network.

agent history --source captured or native reads full retained sources. Use history --kind
user-message for input records, retaining human, Agent, external, platform and
unknown authorship. For replies, inspect original assistant records and continue a
nonterminal cursor when a bounded page has no matching reply; reasoning, tools and platform
notices are not answers. Read leaf help for the exact Host, source, cursor and authorization
contract. Discovery never grants access to another Agent's private messages or working surface.

agent conversation checkpoint cuts current native and captured positions by default.
Use --native-position beginning only when the consuming owner explicitly needs the original
native source start. It returns a Provider-owned beginning cursor without reading or skipping
the first item; captured sources still use their current independent cut. An unavailable native
source stays unavailable. Reading a beginning checkpoint grants no earlier-history sharing,
input retry, new source selection or permission; retain the original audience boundary.

A closed role/source range uses agent conversation changes with its original checkpoint
and optional through checkpoint. through is a fixed upper source frontier, not a timestamp.
Keep checkpoint, through and cursor unchanged until a complete frame; then consume the
returned checkpoint and continue while more is true. Both native and captured sources,
including original input-journal membership, stay bounded. Never replace a missing role
boundary with whole-Session content or infer a range from display times.

## Inspect input or respond to a Provider request

Read `agent input epoch --host HOST` before freezing a new prompt-bearing creation.
For new input on an existing Session, use its observed epoch. Only a confirmed null
epoch means this owner has never restored a storage cut and `inputEpoch` can be
omitted. Keep the original epoch, operation and binding on retries. A missing or
old epoch after recovery leaves delivery unknown. Inspect the original key.

An authorized unmanaged caller can use `agent input submit` with its original prompt
key. Browser context alone proves neither human authorship nor Host capture. Managed
Agents use `agent send` to preserve attribution. A directed session-conversation
request retains controlled waiting. A selected native request never switches to
terminal after an unknown result.

For startup waits, agent input inspect exposes control.waiting.initialization on the
original saved input: reason, source, scope, original Provider/Run and observedAt.
A prerequisite reports native configuration or account requirements; request means
an actual native protocol request. Unknown inspection never becomes permission to
answer a setup screen. Authentication, onboarding, directory trust, permission, hook
trust and upgrade are distinct reasons only when their native evidence exists.
Use the original terminal for required confirmation, then inspect or rejoin that same
input. No check automatically approves a request or resends an unknown delivery.

For a current activity read on one exact original input, agent input inspect --input accepts
{key,activity:true}. It additionally returns activity and sourceNow without preparing,
admitting, replaying or stopping input. Ordinary inspect adds no Provider activity read.
The public SDK equivalent is readAgentInputActivity(key). Native Hook or Provider facts
qualify this read; a display status, heartbeat or bytes do not establish dialogue expiry.
Unconfirmed activity preserves the original input, Session and available capabilities.
Read the Mote module for the separate original Main role and rollover owner.

Trusted first-party human inputs saved by Core also appear in the original captured
conversation while waiting. The same inputRef and record survive rejoin and dispatch;
recorded means its public content is saved. inputSubmission retains the original
waiting/stopped/terminal-confirmed/admitted/not-applied/unknown receipt and observation.
Terminal confirmation proves ordered input bytes; Native admission is not Agent completion.
Use agent input ls/inspect for the original control and agent conversation inspect/changes
for its read projection. Generated context remains separate from the public user body.
The captured frontier's inputJournal and the record's inputOrigin preserve original
journal membership across recovery; a later capture or status change never moves an
older input past an audience's sharing cut. Missing old cut proof stays unconfirmed.

For bounded input membership/control change discovery, use agent input changes --input
with the exact Host and recipient. Its first read returns only a checkpoint; later reads
resume with after or cursor, including offline cancellation and rejoin. Persist the
position only after consuming its page. Keys coalesce changes: inspect each original
input for current facts, never reconstruct historical waiting or native adoption.
Positions are source-bound, not permission tokens; managed Agents read only themselves.

Only a transport-approved person or device can answer native questions and permissions.
A managed Agent cannot answer on their behalf. Text or JSON cannot grant approval.
Use `agent question reply` only with `asyncQuestionReply=native-input`.
Submission confirms queue admission. See `amux agent native --help` to locate the recorded answer.

For a synchronous permission, `agent interaction respond` answers the exact typed
request with a stable operation ID. Read its durable receipt with
`agent interaction inspect`. A person may link an answer to the confirmed local
one-time Start on this Session and Run with `goalApproval:{goalId,dispatchOperationId}`.
Goal inspection shows the authenticated author and selected Start. Provider
causality remains unknown.

If the linked answer was saved before channel submission, only the same authenticated
author can explicitly submit that identical operation, request, decision and selection.
The original channel must still be pending and claim the delivery atomically.
Inspect after a lost reply. Unknown delivery never authorizes another dispatch.

## Handle an interrupted creation or Run

Interrupt, stop, restart, resume and reopen have distinct effects. Read
`amux --help agent ACTION` before acting.

`agent stop --session SID --run RUN --operation-id OP` freezes that exact original
Session/Run. It uses the discriminated `agent-run` target; an older owner rejects it
before Stop, and a newer owner refuses a replaced Run without selecting its successor.
Without `--run`, the original current-Run Stop intent remains available. Interrupt and
Resume do not accept the exact-Stop target. After unknown, read `agent stop inspect
--session SID --run RUN --operation-id OP`; inspection never continues Stop by itself.

For an uncertain creation, use
`amux agent creation inspect --host HOST --operation-id ORIGINAL_CID [--session EXACT_SID]`.
The optional SID must match. A prepared creation may show its retained Run before
committing or publishing the Session. Missing launch or Runtime evidence stays
unknown. Inspection sends no Start or input. Only a transport-approved person or
device can take these actions. Managed Agent callers are refused.

- **Release a storage wait.** After freeing space use
  `agent creation continue` with the same Host, CID and optional SID. It releases
  only this active backoff. `woken` confirms scheduling alone. `not-waiting` grants
  no future wake. `unknown` cannot recreate a missing or aborted owner. Inspection
  and repeated `agent open` never wake that wait.
- **Resolve an unknown Start.** Use
  `amux agent creation resolve --host HOST --create-operation-id ORIGINAL_CID --operation-id CONTROL_ID [--session EXACT_SID]`.
  Keep that distinct control ID after a lost reply. Explicit same-operation
  continuation can finish the original Native fence after owner loss. A retained
  witness commits the same SID/Run with automatic initial input held. A closed
  no-Run result fences future Start on that key. It retains the seed, input and
  receipt with earlier effects unknown.

Neither action authorizes a replacement or replay of uncertain input. Preserve
the creation receipt and independent new input to healthy Runs. Private launch
credentials stay private.

Repeating an unknown original Start operation only observes it; it never sends that Start or input again.
A new explicit `agent resume --session SID --operation-id NEW_ID` without text may resolve a fully
frozen unknown Start on its exact original Runtime, retaining the same Session/native conversation.
Inspect the safe `resolution` relation: pending names the same manual operation to retry; retained
names the actual original Run; retired records the old key fence and `continuedBy` successor.
Retirement does not mean the old Start had no effects. After handoff, the manual ID identifies the
successor Start: an unknown successor needs another explicit manual intent, not replay of that ID.
This path sends no old input or automatic reminder. A prepared resume freezes its complete
request privately; its execution environment never appears in the public Session, inspect
output or CLI receipts. Missing legacy dispatch provenance stays unknown;
obtain its original source or an exact retained Run. Inspect/startup never authorizes retirement.

## Create a background Agent on a mounted Space

From your original local managed Session, copy the full projected Region ID and
its source.runtimeId from the same entry in app inspect → workbench.sourceTabProjections.
The original Zone must have a directory on that Runtime. Its owner selects the
Executor configuration and must already trust your Core for creation. A device
connection or message approval alone cannot authorize creation.

    amux agent spawn mounted --region REGION --runtime RUNTIME --executor ID --operation-id OP --prompt TASK
    amux agent spawn mounted inspect --region REGION --runtime RUNTIME --operation-id OP

Omit --prompt for a child without an initial task. The Region selects the execution
directory. The new Session runs in the background without a new Tab or a focus change.
Keep the original creator, Runtime, operation ID and complete request. Operation IDs
are scoped to the creator Session and receiving Runtime. After a lost response use
inspect on that Runtime from the same creator. Inspect never launches or sends input.
Read state, agentSessionId, original runId and initialPrompt separately. The target's
createOperationId identifies its original creation. Unknown delivery does not authorize
a second creation or prompt. A confirmed prompt does not establish task completion.

## Trace a creation

Read `amux agent spawn --help` for direct links in either direction. Inspect the
original creation operation before any retry.

Run `amux agent creation path --host HOST --runtime RUNTIME --session CHILD` on the
execution Host. Get its Runtime ID from `amux runtime owner identity`. A managed
Agent can trace its own ancestry on this Runtime. At a page boundary it receives
`scope` and can increase `--limit` to 100 from its own Session. A person or authorized device can trace
ancestors on that Runtime, optionally stopping at `--ancestor SID`. Edges run from
ancestor to child and survive retirement. On `end: more`, continue with the Session
in `next` and the same filters. Check adjoining endpoints before adding page distances.
`ancestor` confirms the requested endpoint, `root` confirms no earlier parent,
`scope` stops at a Runtime or authorization boundary and `unknown` leaves evidence
incomplete. This read returns no conversation text and grants no authority.

## Derive and Take over

Derive uses one or more source Agents as context for a task performed by one
recipient. A normal message to an existing Session leaves responsibility with
the original owner. A single-source Take over has its own handoff receipt.
Only an authenticated user or device can submit that operation. The original
Session stays open unless explicitly selected for closure.

For an existing recipient, verify the exact Host, Session, Runtime and Run with
the original owner. A name, a mention or a directory match grants no permission.
Use `agent takeover deliver --input FILE|-`. Keep the complete original JSON.
This example uses two distinct Sessions on the same confirmed Runtime.

```json
{
  "operationId": "handoff-1",
  "source": {
    "hostId": "local", "expectedRuntimeId": "runtime-1",
    "agentSessionId": "source-session", "expectedRun": { "runId": "source-run" },
    "organization": null
  },
  "recipient": {
    "hostId": "local", "expectedRuntimeId": "runtime-1",
    "agentSessionId": "recipient-session", "expectedRun": { "runId": "recipient-run" }
  }
}
```

Replace the example identities with the original observations. Choose a delivery
ID of up to 128 ASCII letters, digits, underscores or hyphens, starting with a
letter or digit. Include `recipient.inputEpoch` when present. Use the source
locator from `agent open --takeover-source`, including the original organization
when known. Retain `source.expectedRun` when observed. Request a Stop only with
that exact Run and a distinct `source.closeOperationId`. Omit the close operation
ID to leave the source running.

Request an authorized Automation transfer with a distinct
`source.automationOperationId`. Both Sessions must share the same local owner
and the same authorized execution directory. Confirm delivery before either
action. When both are selected, transfer must confirm before Stop.

Run `agent takeover deliver inspect --input FILE|-` with that identical JSON
for a read-only check. Read `handoff`, `issues`, `automationTransfer` and
`sourceStop` separately. Only `handoff: "confirmed"` establishes delivery.
A confirmed receipt includes the original `inputKey` and an `inputStatus` of
`admitted` or `terminal-confirmed`. The status alone cannot prove handoff.
An unconfirmed receipt may lack `inputStatus`. While it is `waiting`, keep checking. Verify task completion separately.
For `unconfirmed` or `not-found`, preserve the request and check the original
owner. Never mint a second operation for an unknown outcome. To explicitly continue,
repeat the same delivery request. The recipient keeps its own Session, parent
and Mote roles. This operation has no creation record in `agent takeover ls`.

A managed Agent can find incoming and outgoing handoffs for its own exact
Runtime and Session. Other subjects require a person or device. Run `agent takeover deliver ls --input FILE|-` at the original
ingress Core. For example, read the handoffs sent by Session S on Runtime R.

```json
{"expectedRuntimeId":"INGRESS","direction":"outgoing","subject":{"runtimeId":"R","agentSessionId":"S"},"limit":20}
```

Use `incoming` with the receiving Session to look from the other end. Keep the
owner, direction and subject fixed when passing `nextCursor` as `cursor`.
Each page reads 50 records by default, up to 100. Both directions return the
same operation and original input key. Check each `handoff` separately. A
recorded route alone cannot prove delivery, transfer, Stop or completion.
`coverage.unindexed` warns that some older records on this Core lack endpoint
references. Use the full request with `deliver inspect` for those operations.
A native-only source can have a null Session ID. This read never resends work.

For a new Agent taking over at a chosen destination, read `amux --help --full agent open`
and [space](space.md "amux:ref args"). Core qualifies the source and supplies its context.
Keep the exact operation for inspection. `agent takeover ls` reads selected-owner
creation relations. A managed Agent can read its own incoming and outgoing relations with its exact
execution Runtime and Session. Consult the original user or device for private
source evidence or diagnostics according to their existing authorization.

To advance the selected source actions after late confirmation, read
`amux --help agent takeover advance`. Use `agent takeover advance --input FILE|-`
with `{expectedRuntimeId,request}` and the unchanged original `agent open` input.
The original admission Core checks the creation Run again before any transfer
or Stop. Desktop does this automatically for its retained requests.
Use `space inspect --operation-id ID` for read-only observation.

To cancel remaining steps of a Takeover submitted through `agent open`,
read `amux --help agent takeover cancel` and submit
its complete original request with a distinct cancellation operation. The input is
`{expectedRuntimeId,operationId,request}`; expectedRuntimeId names the original spatial
admission Core, not the source Agent's execution Core. After a missing reply, use
`agent takeover cancel inspect --input FILE|-` with that same complete input. Inspection
never redrives cancellation, creation or input. cancelled confirms the original intent
is fenced; created preserves its exact new Session/Run and holds only remaining original
steps. Stop an already-created Run only through its separately authorized exact Stop.
Unconfirmed effects stay unknown; the read does not acknowledge a lost disk-write ACK.
Explicitly continuing the same cancellation may use its retained control ID after checking;
new work after confirmed cancellation needs a fresh explicitly chosen Takeover intent.

## Session setup and Provider capabilities

For creation from an existing Browser, see [browser](browser.md "amux:ref code") and
`amux --help browser agent-workspace prepare`. A ready receipt supplies an
execution Workspace. Choose display placement separately. Preparation creates no Agent.

Use agent provider ls --host HOST [--provider ID] for the original Host’s pure Provider
declarations, including launch choices and addressable posture modes. It never probes
executables, installs hooks or starts Native. An empty catalog is confirmed empty; a failed
source is unavailable, and runtimeId=null means the semantic owner identity is unknown.
Declarations do not prove current permissions or readiness.

Use agent provider probe --host HOST --runtime RUNTIME --executor ID --config-revision REVISION
--workspace ABSOLUTE_PATH to check ACP support on the saved Executor. Discover its current target
with settings executors discover first. Only an approved person or device can run
this probe. It reports the handshake and session service
separately, including authentication-required. It starts a disposable process without submitting
a prompt or creating a session. Existing Runs keep their own capabilities and state.

Use agent posture inspect --host HOST --session SID --run RUN for the exact original
Provider target/controlDigest. Set one declared intent with agent posture set --input FILE|-
using that target, operationId, controlId, modeId and expectedControlDigest. Only the original
transport-approved person/device can set; managed Agents cannot grant themselves modes.
Applied proves the intent's byte ACK, never the current native mode. For lost/unknown results,
read agent posture inspect --host HOST --session SID --operation-id OP; keep that ID and do
not reinput. Inspection remains a read even when the original Run is gone. A new owner
can read the retained ACK but reports diskDurability=unconfirmed: readable bytes do not prove
the previous producer received its directory-sync acknowledgement.

Native replies may include `followUpPrompts` in `agent history --source native` and
`agent conversation inspect`. Read the original item and source before using a suggestion
as editable text. `agent provider ls` declares which Providers can read such suggestions.

## Inspect or change the model

For the original native model, plan and quota windows, use agent information inspect
--host HOST --session SID --run RUN. Each snapshot names its native source and original
observation time. Ordinary agent inspect/status consume the retained Session projection;
they do not poll account endpoints. A source gap keeps the last sample with unconfirmed
fields. Quota windows and context usage are independent; missing information is unknown
or explicitly unsupported, never an inferred subscription or balance.
Information inspection refreshes account information independently of configuration;
its configuration field is the retained projection, not another model-directory query.
When an original managed thread supports native Goals, the same information inspection
reports `snapshot.nativeGoal` with its own observation time, objective, native status and
token budget and usage. A confirmed empty thread Goal reports `goal: null`. A field issue
marks the latest Goal read unavailable and any retained Goal as a previous sample.
AgentMux Goal actions and evidence continue to use the separate `goal` module.

For session configuration, agent configuration inspect returns the original Provider's
native options and revision. The unique select option with category=model defines runtime
model choices; startup defaults and display labels do not. Set using agent configuration
set --input FILE|- with that original target, expectedRevision and a new operationId.
Session events and agent inspect expose nativeConfiguration from the same Core owner.
When the original producer supports native configuration observation, TUI changes update
that projection without polling accounts or reloading the model directory. Otherwise
continuous observation is explicitly unsupported; configuration inspect remains an
independent read. An observation gap keeps the original sample time and choices while
marking current configuration unconfirmed. A confirmed model absent from the catalog is
still current; it does not become an invented selectable option.
A confirmed next-turn model is the configured choice for following turns, not proof that
an already-running response used it. Inspect the original configuration operation after
an unknown result; do not replay it or restart the Session. Unsupported Providers expose
their limitation without changing defaults or sending a model command through user input.
An old revision or a refusal before native mutation is not an unknown outcome. A later
current model does not acknowledge an earlier unknown operation. A native applied receipt
remains the result of that original operation even if the current model changes again.

## Check progress or pause automatic input

Use `amux --help agent progress ACTION` for the current JSON and examples. Goal-bound
progress stays with the Goal owner. For ordinary progress use `agent progress list`
on the exact target and copy the entire selected loop into `expectedLoop`.

- An Agent can pause or stop an authorized loop. Only an authenticated person or
  device can create, update, resume or check it. Freeze the original input epoch
  when creating a loop. Use `taskSource` for the original Feature when applicable.
- Update changes only interval and prompt. It preserves the next check and any
  claimed or unconfirmed input. Resume checks eligibility immediately. Check
  requires an active loop. Inspect the returned decision and outcome to learn
  whether another turn started.
- After an uncertain change, read the target and operation ID with `agent progress list`.
  A current list cannot confirm a disk save. To confirm an uncertain update,
  explicitly retry only the unchanged request with the original operation ID and
  `expectedLoop`. Never automatically replay a superseded operation.

`agent automation pause` gives observed human input priority for the exact Session, Run
and Host owner. A competing automatic input that has yet to reach Core may yield; the
arrangement stays enabled. A competing standing Mote heartbeat may defer that occurrence.
The command grants no input authority. After an unconfirmed response, read
`agent automation inspect` with the same owner, Session, Run and operation. Use the
arrangement's own controls to pause, resume or stop automation.

## Review proposed learning

Read `amux --help agent learning` for preparation, proposal and inspection.
Only the trusted App can approve the exact candidate and Mote/Topic destination.
Text claiming consent and saved drafts confer no approval. After a lost reply
inspect the original operation. A person or device can explicitly use
`agent learning continue --input FILE|-` within its frozen scope. Distinguish
delivery, saved knowledge and subsequent use.

As proposer, read the person's original messages for their language and decision.
Check the operation revision before saving. Explain the failure, evidence and
specific edit. The reviewer opens Pass on experience on the source Agent in Desktop.
For example, “The backup restored the file but lost the last edit. I drafted a
check for that edit in the restored copy. Adding it still needs your review.”
As learner, compare the approved lesson with the closest entry and leave a match intact.

## Manage cross-Host execution

Read `amux --help --full agent execution` for preparation, continuation and recovery.
These actions require a transport-authenticated user or device. Keep the existing
Agent and resource Host pair. Reversing them needs a new binding and separate resource
authorization. Retain the full request and IDs after an unknown reply.

- `amux agent execution admit` durably freezes the complete creation intent before
  placement, without preparation, Start or input. `create` combines admission and
  advancement. Use `binding` at the original Coordinator to inspect the reference.
  Its association view may reveal launch coordinates and the Source digest. Keep
  prompts and Source contributions private. Missing facts remain unknown.
- `amux agent execution watch` returns initial and latest snapshots. Slow reads
  coalesce. Cancellation ends only that reader.
- `amux agent execution rejoin` normally reconnects retained readers. If the original
  diagnostic requests `recover-project`, only the original project Coordinator
  can use `recoverProject:true` to start a successor project helper after checking
  the original binding, helper loss and frontend frame boundary. For
  `reconnect-provider`, renew the connection in the existing Provider session.
  Neither case authorizes replaying an uncertain operation.
- `amux agent execution inspect` reads metadata at the exact Host with the original
  binding, stream generation and JSON request ID. Numeric `0` and string `"0"`
  are different IDs. It returns no request or response bytes and searches no other Hosts.

## Check the workface and saved records

For a new Agent with separate project tools, `--tool-workspace` requires an explicit
`--execution-workspace` and a transport-authenticated user or device without a
managed Agent caller. Native resume, fork and new Zone creation exclude that mode.
The execution binding persists when the view changes.

agent view switches an exact SID's presentation between terminal and activity without focus.
Add --runtime EXECUTION_RUNTIME for a Source-qualified view or when different Runtimes share
that SID. An ambiguous bare SID stays unknown; a view preference never grants input authority.
A read reports the stored override separately from the effective mode. If the Source has no
override and this reader cannot confirm the original Session facts, the effective mode is null.

### Measure or delete a Session record

Use `amux agent history usage --host ID --session ID` on an exact `agent ls` entry,
including retired ones. Keep the cursor, epoch and sequence range. Each page measures
only its captured JSON body bytes and records, excluding other Core data, Provider
originals, ctxmux and physical database pages. The read imports no native history,
operates no Run and sends no input. It cannot establish reclaimable space.

A local user can move eligible completed tool details from a closed record to
immutable cold segments. This operation is unavailable to managed Agents. First
inspect the exact local record. Use its retirement time and revision with
`amux agent history record tier --host local --session ID --retired-at MS --retirement-revision REV --tier cold`.
Continue with `--after-sequence N` only when the result supplies a non-null
`nextSequence`. A pass can skip records that would save no space. Reusable database
pages do not measure disk space returned to the operating system. New databases
support bounded incremental reclamation. Older databases may keep all free pages
for future writes while the separate file uses additional space. Keep the cold
directory next to the database. Use the same record and `--tier inline` without a
cursor for every affected record before switching to an older reader. If a record
has reopened, keep the compatible Core and the running Session. After it closes
naturally, inspect it again and use its new retirement time and revision. Confirm
that the old reader can read the returned history before switching. Complete
recovery snapshots contain the frames they need.

Only the original transport-approved person or device may explicitly delete a
retired AgentMux record. Inspect it with `amux agent history record inspect` before
`agent history record delete`. Keep the exact Host, Session, retirement timestamp
and revision. If the serving Core lacks this capability, leave it running.
After a lost reply inspect the original operation. Absence cannot confirm deletion.
A user may explicitly retry the same operation and witness. Use `--continue` only
for confirmed `pending` on that same operation.

Deletion makes Session-bound records unreadable and prevents continuation.
Core terminal identity and known creation correlations remain. This logical
cleanup frees no guaranteed disk space and leaves shared journal originals,
Provider originals, ctxmux Runtime and independent client drafts and queues intact.

## Exact local display-name ownership

<!-- amux:generated command:agent.name.inspect -->
<!-- amux:generated command:agent.name.change -->

These finite APIs address the actual local label owner with exact runtimeId
and agentSessionId. Inspect reads its saved label without requiring a current
Session, creation observation, Run, Native connection or history. Change and
explicit write confirmation also require createOperationId; the local Core
verifies that original creation and the current actor. Read never initializes
a document or grants write/control authority. A confirmed local Session with an
absent name file may explicitly create its label in the same original spatial store; parse
or I/O uncertainty is not absence and never overwrites original bytes.

Change uses the same rename/confirm union as Source member naming. For example:

```json
{"runtimeId":"A","agentSessionId":"SID","createOperationId":"C","change":{"kind":"rename","operationId":"Agent-name-OP","name":"Original Agent","expectedNameRevision":0,"source":"manual"}}
```

Use `amux agent name change --input request.json`. Inspect accepts
`{runtimeId,agentSessionId,operationId?}`. It returns current override/source/revision
and the original record with diskAcknowledgement:not-observed, without asserting
Session existence or creation. Only the actual
rename or explicit confirm returns a producer durability ACK. Keep partial or
unknown operations; do not mint or automatically replay a replacement. A Source
association L is not this local creation C or a grant to the Agent.

The older `agent rename` retains its receiving-client display-override semantics
and original records. It is not silently redirected to another Core. Local label
saves do not claim Provider-native title synchronization or Agent health.

## Promote work into a Mote

Use `amux --help --full agent open` for the shared Takeover workflow, including existing
Mote discovery and the initial Main of a prepared Mote. Read [space](space.md "amux:ref args code") for
exact navigation. To start a project-linked Handson Thread from a Mote, read
`space mote dialogue handson open --help`.

## Continue an accepted Agent promotion

This section covers records already accepted by the original `agent promote`
operation. Current Takeover receipt inspection uses the original `agent.open`
operation described in `amux --help --full agent open`.

`agent promote inspect --input FILE|-` retains the original accepted record for
`{"target":{"hostId":"HOST","agentSessionId":"SID"},"operationId":"ORIGINAL"}`.
Omit operationId only to discover that Agent's one original record. This response
contains a retained `promotion` or null. Use the recorded Mote address for exact Space lookup.
A mismatched operation is refused rather than substituted. A managed Agent may
inspect only its own retained operation.

Only the original person/device may explicitly continue an accepted operation
with `agent promote apply --input FILE|-` and its complete original
`{target,source,title,operationId}`. Preserve every original field after unknown;
no destination, new operation, migration or second admission is created. The
frozen record retains its original Mote home, exact Session/Run/occurrence and
Main assignment promise. New admissions are closed. Disabling `promotion.enabled`
does not block an already accepted operation's inspection or explicit continuation.

Partial results identify the incomplete files, spatial association, Main settings
or completion acknowledgement. Original Agent work, source positions and unsent
drafts remain available. A readable completion marker is confirmed by its original
owner's durability check. Once complete, the original marker proves that historical
operation; later membership or authored Main edits do not restart it or overwrite
those edits. Saved personality files do not prove that an existing Session read them.
