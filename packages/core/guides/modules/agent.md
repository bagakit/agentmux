---
summary: "Agent Sessions, original inputs, conversation and lifecycle"
roles: "All Agents; execution and coordination"
when: "Inspect, open, communicate with or recover an Agent"
---

# agent

<!-- amux:content -->
`agent stop --session SID --run RUN --operation-id OP` freezes that exact original
Session/Run. It uses the discriminated `agent-run` target; an older owner rejects it
before Stop, and a newer owner refuses a replaced Run without selecting its successor.
Without `--run`, the original current-Run Stop intent remains available. Interrupt and
Resume do not accept the exact-Stop target. After unknown, read `agent stop inspect
--session SID --run RUN --operation-id OP`; inspection never continues Stop by itself.

Core owns Session identity, Provider semantics, input permission and recovery; ctxmux
owns Run/process/bytes. Executor, durable Session, current Run and display Region are distinct.
Begin with agent ls/inspect for the exact Session and routeHostId; preserve original identities
and unknown receipts. A failed observation never authorizes stopping a healthy Run.

Read status.observation.semantic for the whole Agent and its confirmed child work.
status.observation.mainSession describes the original native main session independently;
subagentSessions retains native child IDs, turn/source ordering, states and original
observation times. These native children do not create AgentMux Sessions. A main idle
observation does not complete a task or permit idle-only input while child work remains.
After an owner restart, mainSessionActivity retains the original main observation;
currentActivity remains separately qualified for live input decisions.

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

For startup waits, agent input inspect exposes control.waiting.initialization on the
original saved input: reason, source, scope, original Provider/Run and observedAt.
A prerequisite reports native configuration or account requirements; request means
an actual native protocol request. Unknown inspection never becomes permission to
answer a setup screen. Authentication, onboarding, directory trust, permission, hook
trust and upgrade are distinct reasons only when their native evidence exists.
Use the original terminal for required confirmation, then inspect or rejoin that same
input. No check automatically approves a request or resends an unknown delivery.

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
While `inputStatus` is `waiting`, keep checking. Verify task completion separately.
For `unconfirmed` or `not-found`, preserve the request and check the original
owner. Never mint a second operation for an unknown outcome. To explicitly continue,
repeat the same delivery request. The recipient keeps its own Session, parent
and Mote roles. This operation has no creation record in `agent takeover ls`.

To find a handoff without the original request, an authenticated person or
device can run `agent takeover deliver ls --input FILE|-` at the original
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
creation relations. A managed Agent can read its own incoming relations with its exact
execution Runtime and Session. Consult the original user or device for private
source evidence or diagnostics according to their existing authorization.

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

To create from an existing Browser, first read [browser](browser.md "amux:ref args") and browser agent-workspace
prepare --help. Its ready receipt supplies the original execution Workspace; preparation
does not create an Agent. Choose the display target separately through [space](space.md "amux:ref args") and
amux --help --full agent open, retaining the Browser's original source and unknown preparation facts.

Use agent provider ls --host HOST [--provider ID] for the original Host’s pure Provider
declarations, including launch choices and addressable posture modes. It never probes
executables, installs hooks or starts Native. An empty catalog is confirmed empty; a failed
source is unavailable, and runtimeId=null means the semantic owner identity is unknown.
Declarations do not prove current permissions or readiness.

Use agent provider probe --host HOST --runtime RUNTIME --executor ID --config-revision REVISION
--workspace ABSOLUTE_PATH to check ACP support on the saved Executor. Discover its current target
with settings executors discover first. The probe reports the handshake and session service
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

For a complete participant set, page agent ls to nextCursor=null. Narrow by the actual
Executor/Provider before reading status. Use semantic=active for current work; running alone
does not mean active. status, semantic, readiness and unavailable facts remain distinct.
lastActivity is the original typed event: waiting, completion and idle times do not mean a
recent working time. since is metadata updatedAt; activity-since selects original activity.
No task category is inferred from names, and one registered role is not a multi-Agent group.

For original A2A messages or evidence that a recipient fetched a specific MID, start with
[message](message.md "amux:ref code").

Use `amux --help --full agent conversation inspect` for history selectors and cursor rules.
Read only the needed history: agent conversation inspect --limit 3 for a small recent
window, then its original cursor. For folded process reading, add --process-details deferred
and keep that representation on inspect/changes continuations. Deferred records retain exact
original references and revisions; read their full body with the returned versioned anchor
through inspect --input (omit processDetails). Speech and interactions stay complete.
Deferral saves wire and Renderer payload, not initial source IO.
A JSON record lookup through inspect --input locates the current original with its
surrounding history; keep record and cursor across incomplete fragments, then continue a
complete window with its older/newer cursors and no record field. A versioned anchor remains
frozen. Stopping a watch only parks its view: release the exact window with
agent conversation release when finished, or let its Core owner dispose it.

For a person-named original record, use `amux agent conversation landmark ls` with the exact
Host and Session. `amux agent conversation landmark apply --input FILE|-` accepts create,
rename or remove with the original operation ID and expected metadata revision. Reading an
operation shows the observed record. Confirm durability through that same authorized
operation. Reading points never send input or change the original Run.

Original turnOutcome records completed, failed or interrupted independently of metrics and current
activity; deferred headers retain it. Failed outcomes preserve the Provider diagnosis and exact
original turn. Optional publicMessage is a safe sharing summary, not permission to publish or retry.

agent history --source captured or native reads full retained sources. Use history --kind
user-message for input records, retaining human, Agent, external, platform and
unknown authorship. For replies, inspect original assistant records and continue a
nonterminal cursor when a bounded page has no matching reply; reasoning, tools and platform
notices are not answers. Read leaf help for the exact Host, source, cursor and authorization
contract. Discovery never grants access to another Agent's private messages or working surface.

For a remote peer, `agent send --to-session SID --host HOST` selects its exact route;
`agent send --reply-source MID` returns along an original verified message. Each direction
needs its own message-source approval from the receiving person. A signed outbox save does not prove remote delivery.
Read [message](message.md "amux:ref code") for that approval, original thread synchronization over a
one-way connection and unknown receipt recovery.

For ordinary continuous progress, `agent progress --help` exposes exact-target list,
create, action and update. A person or device may update only the original loop's interval
and prompt. The next check and an already claimed or unconfirmed input keep their original
identity and content; Goal-bound progress stays with its Goal owner. The exact target is `{hostId,agentSessionId,providerId,workspacePath}`. List takes `{target}`;
create takes `{target,intervalMs,prompt,operationId,taskSource?}`. Intervals are safe integer
milliseconds, at least 60000. Optional `taskSource:{kind:"feature",root,ownerId,readerPath}`
uses the original Feature. Action takes `{target,loopId,action,expectedLoop,operationId}`
where action is pause/resume/stop/check; update takes
`{target,loopId,expectedLoop,intervalMs,prompt,operationId}`. Copy the full current loop from
list into expectedLoop, keeping original fields; do not synthesize it from this guide.
Each leaf's `--help` contains a complete parser-checked illustrative input.
Use the original expectedLoop and operationId. A list is a current observation, not a disk receipt. If a
save response is unknown, retain the exact request and explicitly retry that same operation
to confirm its save; a changed or superseded operation is not automatically replayed.
Resume restores ordinary progress and immediately checks that Agent; check requires an
active loop. Both evaluate eligibility rather than force a prompt. Read the returned
loop outcome and decision; a completed check does not by itself confirm a new Agent turn.

`agent automation pause` gives observed human input priority for the exact Session, Run
and Host owner. A competing automatic input that has yet to reach Core may yield; the
arrangement stays enabled. A competing standing Mote heartbeat may defer that occurrence.
The command grants no input authority. After an unconfirmed response, read
`agent automation inspect` with the same owner, Session, Run and operation. Use the
arrangement's own controls to pause, resume or stop automation.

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

Load only the journey needed now:
- Review useful work experience: agent learning --help exposes preparation, the designated
  extractor's proposal and original-operation inspection. Only the trusted App can confirm
  exact candidate content and an exact Mote/Topic destination. A saved proposal or ordinary
  text saying the user agreed is not approval. Keep the source and original operation after
  unknown results. A person/device can explicitly continue that same frozen operation via
  agent learning continue --input FILE|-; it grants no new approval or target scope.
  Delivery, saved knowledge and later use remain separate.
  As proposer, read the person's original messages for their language and the
  decision they faced. Inspect the original operation for its current revision
  before saving. On Desktop the reviewer opens Pass on experience on the source
  Agent. A handoff could read: “Restoring the backup brought the file back but
  lost the last edit. The restore checklist only checks that the file opens.
  I suggest adding ‘Check the last edit in the restored copy.’”
  For “what do you mean by candidate?”, a sufficient answer here would be “I
  saved the last-edit check as a draft. Adding it to the checklist still needs
  your review.” As learner, compare the approved lesson with the closest entry
  and leave a match intact.
- Independent Session communication: [message](message.md "amux:ref") for the full shared contract.
- Use `amux agent open --help` for launch modes and `amux --help --full agent open`
  for configured Executor discovery and the opening workflow.
  For a new Agent with separate project tools, use --execution-workspace AGENT_WORKSPACE
  and --tool-workspace RESOURCE_WORKSPACE. This requires a transport-authenticated user/device
  without a managed Agent caller. It cannot be combined with native resume, fork or new Zone
  creation, and none of those can change this binding.
- Typed Provider requests: agent interaction respond answers one exact original typed request
  with a stable operation identity, and agent interaction inspect reads its durable receipt.
  A person can include `goalApproval: {goalId, dispatchOperationId}` to link a permission answer
  to the confirmed local one-time Start for the exact Session and Run. The authenticated author
  and selected Start are saved in the original response. Goal inspection reads the explicit
  link. Provider causality remains unknown.
  If that linked answer was saved before its original channel was attempted, the same
  authenticated author can explicitly submit the identical operation, request, decision and
  selection. The original channel must still be pending and atomically claim the delivery.
  Inspect the operation after an unknown reply. Unknown delivery stays with the original
  operation and never authorizes another dispatch.
  agent question reply queues asynchronous question answers only where the capability
  asyncQuestionReply=native-input is present; submission is queue admission, not adoption.
  Both answers require a transport-approved user or device; a managed Agent cannot answer on a
  person's behalf, and no parameter or JSON field can claim a person's confirmation. Native
  question handling is in amux agent native --help.
  agent view switches an exact SID's presentation between terminal and activity without focus.
  Add --runtime EXECUTION_RUNTIME for a Source-qualified view or when different Runtimes share
  that SID. An ambiguous bare SID stays unknown; a view preference never grants input authority.
  A read reports the stored override separately from the effective mode. If the Source has no
  override and this reader cannot confirm the original Session facts, the effective mode is null.
- After freeing storage, a transport-approved user/device can release only the original active creation's current backoff with `amux agent creation continue --host HOST --operation-id ORIGINAL_CID [--session EXACT_SID]`. Managed Agent callers are refused. Use the original CID, not a new operation; an optional known SID is an extra fence. `woken` confirms scheduling only, not recovered storage, Start or delivered input. `not-waiting` stores no future wake credit; `unknown` does not reconstruct a missing/aborted owner or authorize another create. Inspect stays an observation; neither inspect nor repeating agent open wakes this wait. Keep the original creation result and unknown effects unchanged.
- Recover an unknown original initial creation with `amux agent creation inspect --host HOST --operation-id ORIGINAL_CID [--session EXACT_SID]`. Inspection keeps the exact original identity and never sends Start or input. A prepared creation may expose a complete matching retained Run observation without committing or publishing a Session; missing historical launch/Runtime material stays unknown. For a transport-approved user/device, `amux agent creation resolve --host HOST --create-operation-id ORIGINAL_CID --operation-id CONTROL_ID [--session EXACT_SID]` admits only the original exact-key observation/fence. Keep that distinct CONTROL_ID on an unknown reply. Explicitly repeating it can continue the same idempotent Native fence after owner death; passive inspect cannot. A retained witness commits the same SID/Run with the old automatic initial input held. A closed no-Run creation preserves its seed/input/receipt and historical effects as unknown; it proves only that future original-key Start is fenced. Neither outcome starts a replacement or resends old input. Independent new input to a healthy Run remains available. Private launch credentials are never returned.
- Find direct spawn records in either direction with `amux agent spawn --help`.
  Keep the original creation operation after an unknown receipt. Inspect it before any retry.
- Trace a creation with `amux agent creation path --host local --runtime RUNTIME --session CHILD`.
  Read the original Runtime ID with `amux runtime owner identity`. A managed Agent can
  read only its own direct parent. A person or authorized device can trace retained
  ancestors on that Runtime, optionally stopping at `--ancestor SID`. Each path lists
  original edges from ancestor to child. In A → B → C, closing B leaves two hops
  and B remains the direct parent of C. Each page has up to 32 hops by default
  (`--limit 1` through `--limit 100`). For `end: more`, repeat with the Session in
  `next` and the same filters. Check adjoining endpoints before adding page distances.
  `ancestor` confirms the requested endpoint. `root` confirms no earlier parent.
  `scope` stops at a Runtime or authorization boundary. `unknown` means the evidence
  is incomplete. This read grants no authority and returns no conversation text.
- Saved native conversations or resume: amux agent native --help.
- Original output, input mailbox, history or conversation: use that agent action's --help.
- Authorized unmanaged prompt intake: agent input submit preserves the original prompt key;
  Browser context is declared data. It cannot establish Human authorship or Host capture.
  Managed Agents must use agent send; public prompt intake cannot bypass A2A attribution.
  The directed session-conversation intent uses the original Session capability and
  retains controlled waiting; a selected native request never changes to terminal after unknown.
- Recovery or lifecycle: use the exact action's --help; interrupt, stop, restart, resume and
  reopen differ.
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
Before opening or rearranging a workface, read [space](space.md "amux:ref") for placement and focus.
Readers keep their original source/cursor and release only their reader, not the Agent;
reading, input admission, native adoption and task completion remain separate facts.

Inspect an original tool operation with `amux agent execution inspect --help`. This metadata-only query requires a transport-authenticated user or device and the exact Host, binding, stream generation and JSON-encoded native request ID from the original machine protocol. Numeric `0` and string `"0"` are different identities. It returns no request or response bytes and never searches other Hosts. An unknown outcome is not permission to replay or replace the original request.

Read `amux --help --full agent execution` for the cross-Host workflow and recovery steps.

For cross-Host execution, `amux agent execution create --input FILE|-` consumes one exact authorized Agent/resource binding and the original Agent creation identity. Read its help before forming JSON. The two Host roles may be reversed in a new binding; an existing Session keeps its original pair and each direction needs its own resource authorization. `amux agent execution binding --input FILE|-` reads `{bindingId}` at the original coordinator endpoint. `amux agent execution rejoin --input FILE|-` reconnects only retained helper readers: it does not restart a helper, restore an Agent CLI, or replay a native operation. Keep an unknown creation’s original full input and IDs; inspection does not grant retry permission. These commands require a transport-authenticated user or device.

Use `amux agent execution admit --input FILE|-` when another owner needs the complete frozen intent acknowledged before publishing its placement. It accepts the same complete packet as create, but only authorizes and durably freezes it in the original journal; no endpoint preparation, helper Start, Agent creation or input occurs. Its reply contains only the original binding/Session/create reference. Existing create combines intake and advancement in the same lane. Keep the original packet after a lost ACK; binding's association view can expose safe original launch coordinates and the optional Source request digest, never its private prompt or Source contribution. Missing original facts remain unknown and cannot be rebuilt from current settings.

Use `amux agent execution watch --input FILE|-` with `{bindingId}` for the original Core's initial and latest live snapshots. Slow readers coalesce updates; cancelling the stream closes only that reader. It never starts, continues or rejoins work and requires the same user/device authority as binding inspection.

### Selected Session resource inspection

Use `amux agent history record inspect --host ID --session ID [--operation-id ID]` before an explicit **Delete AgentMux record** action. Only the original transport-approved person/device may use `agent history record delete`; use its exact retirement timestamp/revision and keep the same operation ID. After an unknown reply, inspect first; absence is not a deletion receipt. A user may explicitly retry the same original operation and witness, never mint a replacement. A confirmed `pending` phase may be completed only with explicit `--continue` on that same operation. Core terminal identity and known creation correlations remain, while Session-bound records become unreadable and cannot continue. Shared input journal originals, Provider originals, ctxmux Runtime and independent client drafts/queues have their own owners and are not physically deleted. Indexed Session-row cleanup is logical work, not physical disk reclamation. These calls require a serving Core that supports the capability; unsupported calls do not stop a healthy old Core or grant a fallback deletion path.

Use `amux agent history usage --host ID --session ID [--limit N] [--cursor CURSOR]` for a bounded read of existing captured JSON body bytes. Select the original Host/Session from `agent ls` (including retired entries), then keep its exact cursor/epoch/sequence range. Each page reports logical bytes and records only for that page, with explicit measured coverage. Other Core records, Provider originals, ctxmux Runtime and shared database physical pages remain unmeasured. This is not total Session occupancy, reclaimable space or deletion authority. The reader never imports native history, operates a Run or sends input. Use command help for the current machine fields.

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

A restored storage cut has an original input epoch. Read agent input epoch --host HOST
before freezing a new prompt-bearing creation; Session observations carry the epoch for
new input on that Session. Keep it with the original operation and binding across retries.
A null namespace epoch means this original owner has never restored a cut; omit the
optional inputEpoch field for this result. Never turn an unconfirmed read into null. Missing or old
epochs after recovery retain unknown delivery; inspect the original key instead of resending.
