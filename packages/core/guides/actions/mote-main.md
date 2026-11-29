# Mote main

<!-- amux:content -->
## Connect the main conversation to original work

Read the original Mote dialogue association before linking work. The stable dialogue key
is the original Mote ID; its current main binding and role revision do not rename or merge
Agent Sessions. Main source segments, work events and event-history entries are references
to original records, not another chat log or task-status store.

<!-- amux:generated command:space.mote.dialogue.read -->
<!-- amux:generated command:space.mote.dialogue.link -->

### Main setup

Setup inspect/advance, Discussion recovery ensure/inspect and main-conversation input
submit/inspect are person/device actions, including their inspect reads; a managed Agent caller
is refused. A managed Agent reads these rules only to understand the receipts it meets, uses
dialogue read/link and agent send itself, and never performs these actions on the person's behalf.

<!-- amux:generated command:space.mote.dialogue.setup.inspect -->
<!-- amux:generated command:space.mote.dialogue.setup.advance -->

Main setup follows one original `agent.open` admission. Freeze its complete Mote `target`
and `creation:{hostId,operationId}`; that Host is the original spatial admission owner,
independent from the MOTE resource Host and the created Agent execution Host. Inspect is
read-only. Explicit human/device advance claims only unstarted original source and CAS
follow-ups. It never creates, restores or stops an Agent, and accepts no client File receipt.
An original admission may retain `deferredInput:{operationId,prompt,sourceChannel?,inputImages?}`
and `handover:true`; creation still sends no user Query or takeover task. After confirmed
binding, advance submits those frozen intents through the same original logical Main input
owner, with distinct `handoverInput` and `deferredInput` inspections. Prompt operation IDs
use the original letters/digits/underscore/dash contract. Keep unknown input keys and inspect
them; never mint another input merely because the page or Host restarted. The canonical
original-record outcome `admitted` or `terminal-confirmed` proves sending; a route alone does not.
For handover, the admission service reads the exact previous Host/Session with the
existing agent.context owner and its normal pagination budget. One typed historical page
preserves sourceHostId, unavailable sources and nextCursor; it is not complete history.
The new Agent gets a local live-read command only when its original Core owner is proven
to be the same instance. A route alias from another endpoint is not a local source identity.
Otherwise keep the original-owner page and its continuation boundary without inventing a
live route. A failed source read retains its exact reference and issue; the separately
frozen Query keeps its original input path. Inspecting or revisiting an existing handover
input never fetches another page or resends that input.

Creation, old-source association and binding have separate results; native File receipts
and observed original writer roles are separate evidence. Preference observations carry
only the actual read summary; source observations carry only their original bind key,
role, complete reference and file revision, without inventing a preferences snapshot. An ordinary
preferences save can settle only the matching original bind operation, target, baseline, role and occurrence.
After a cross-owner save, explicitly advance that original setup to reconcile its writer
role or exact source journal; inspecting alone does not mutate the admission. Read the
original `space.state` graph to discover a pending initial creation across clients.

### Main source periods and current activity

Main source links may include `period`: its identity is the Mote plus exact role revision,
not Host/Session. Repeated sources for one period can share that period ID; returning to the
same Session creates a distinct role. Writer-declared start/end times and transition causes
are independent from source association time. A bounded period reads the original
`agent conversation changes --input` with `checkpoint:period.range.after` and the fixed
`through:period.range.through` when closed. Preserve the exact range on frame continuations;
after a complete frame, `more` continues from its returned checkpoint. This is forward source
reading, not an older-history cursor. Retain coverage gaps and exact versioned anchors for
process details. Whole-session legacy sources and uncertain reused-Session attribution stay
explicit original Session entries; do not infer a role cut or crop messages by timestamps.

The original input's public `agent input inspect --input` can include `activity:true`
for a supplementary current native-activity read; SDK `readAgentInputActivity(key)` uses
the same exact Session/Run. This is read-only and supplies no input permission or expiry
by itself. Ordinary inspection performs no additional Provider activity read. An unknown
source keeps the original input and healthy Main available.

### Rollover and Discussion recovery

Quick preferences govern idle rotation. Only `{kind:'idle',idleMs:...}` enables it.
The Host checks the exact current Main and an explicit new Query. A Main that
can be restored keeps its original Session. When Core confirms the exact Run
ended and it has no native recovery source, the next unclaimed Query can
continue independently of idle rotation. A due result carries
`disposition:'rollover-required'` and the original decision. Keep that Query
and reuse the exact creation operation in the existing Main setup. A read,
heartbeat, offline Host or unknown Start never authorizes a replacement.
Existing pending inputs keep their original routes.

Changing the saved default Executor ID also rotates on the next new logical Main Query,
including another Executor of the same Provider. It is independent of idle keep-current;
saving alone never launches or stops an Agent. The Core decision has
`policy.kind:'executor-change'` and the original `queryInputKey`, not invented idle evidence.
Creation rechecks that exact Query's producer and original Run before using the frozen
decision. Already admitted or pending inputs keep their original route. If the Executor
comparison is unconfirmed, keep that new Query and inspect its original Session; this does
not disable direct input to a healthy Agent or change old input routes.

<!-- amux:generated command:space.mote.dialogue.recovery.ensure -->
<!-- amux:generated command:space.mote.dialogue.recovery.inspect -->

An explicit human/device open of Discussion may restore its exact current Main without
an input. Freeze `target`, `expectedRoleRevision`, the complete `reference`, `expectedRun`
and `operationId`. A new explicit open uses a new operation ID; the same open and its
remount retain that ID. First inspect it; only a confirmed absent receipt may be ensured.
Inspection may discover an original unresolved operation only for the same Session, Run,
Mote target and complete reference. Retain its returned operation ID and frozen source,
including an earlier role generation, instead of starting another operation. An unresolved
operation from another Mote or producer returns a conflict; keep both original identities,
and never retarget this view or admit a replacement Start. A historical completed attachment does
not establish that its Run is still alive. The original MOTE owner qualifies the role on the
resource Host; the reference Host executes original Session continuity. A later role switch cannot redirect
an admitted operation. Paused, stopped, cancelled, retired and unknown operations remain
protected. Reading history, hover, hidden mounting, refresh and Threads grant no entry
intent. Existing conversation records and drafts remain usable while the CLI is offline.

### Person/device prompts to the main conversation

<!-- amux:generated command:space.mote.dialogue.input.submit -->
<!-- amux:generated command:space.mote.dialogue.input.inspect -->

For an authorized human/device prompt addressed to this logical main conversation, freeze
its exact target, expectedRoleRevision and original input operation before submission.
The Host qualifies that original current role and records its exact Host/Session/Run/key;
a fresh UI read alone cannot authorize an unfenced main prompt. Inspect an unknown result
with the same target and operationId. Keep its original route and input owner even when
another Agent later carries the conversation; never resend it to a replacement main.
For a Thread question, inspect with the original target, operationId and thread:true.
If that read returns retryRecovery:true, the person can explicitly continue the unchanged
Thread submission with retryRecovery:true beside target and thread. A launch-carried
receipt confirms the original text went into startup. It does not prove Agent acceptance.
Never resend because the waiting-input receipt is missing.
These human/device intake methods do not let an Agent impersonate a human author:
managed Agents continue through their original agent.send owner and permission boundary.

### Link work and read threads

After authorized work is actually assigned through the original agent.open or agent.send
and its Dispatch is opened, use its exact original message Host and messageId
for an explicit work-source link, with the read current role revision and one operationId.
For additional members of the same work, use that already discovered eventId rather than
inventing an independent event per member. A link does not create an Agent, assign a main
role, resend a task or grant permission. If its result is unknown, read the same operationId
before deciding; do not substitute a later main binding or repeat the work.

Read thread bodies and results through the original Host/Session message and Conversation
owners. Preserve their exact source, author and order. Missing message or event provenance
leaves the old workface independently accessible; a title, cwd, adjacent time or summary
cannot supply the missing association. Keep external private audiences and generations
separate even when they share this Mote. Association metadata is not permission to forward
their content into another conversation.
