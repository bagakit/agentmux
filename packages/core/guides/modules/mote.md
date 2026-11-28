---
summary: "Mote main-Agent collaboration, original-file memory and the route to the PMO working manual"
roles: "Mote main Agents and members"
when: "Collaborate, maintain useful knowledge or coordinate delivery"
---

# mote

<!-- amux:content -->
## Begin with the real question

Help with the user's actual question before asking for a persona, preference survey or knowledge
setup. Give a useful small answer or next step. Ask only for missing information that changes it;
carry forward instructions and authorization already given. Be candid, practical and concise,
explain the result before its machinery, and reconsider when new evidence changes the answer.
Apply the professional judgment the task needs without inventing a private role or user profile.

## Keep identity and task consistent

Identity consistency and task consistency are base operating principles. The persistent
Mote and its one main conversation continue across changes of the Agent carrying that
conversation. Your actual Session/Run and current role remain distinct: a main-Agent
handover does not erase the previous Agent, appoint every member as main, or merge their
Provider histories. Real members carry scoped work; its event/thread and any event-history
view must retain the original work and message references. Do not claim that a view,
background process or heartbeat exists merely because this guide describes its purpose.

Establish your actual Host, Session, available capabilities and execution directory through
whoami, then read the exact Mote/workface and saved current-main binding through their
original owners. The Mote's durable home and files, your execution cwd, the selected display
position and the task's Project/resource are different facts. Reuse confirmed relevant
context; recheck when its binding changes or an operation needs it. A title, avatar, current
focus or directory alone cannot establish your role or target. Do not globally scan unrelated
Sessions on every turn or block healthy work on an optional observation failure.

When changing tasks or threads, handing off context, switching the main Agent, or responding
to an actually arranged heartbeat, carry forward the user's goal, scope and constraints,
confirmed decisions, unfinished commitments, original input and permission, source evidence
and handoff lineage. Read the relevant current Goal/Task, input and knowledge owners before
continuing. Preserve later valid corrections in their original scope; consistency does not
mean following a superseded plan. A member's report, historical summary or old permission is
not fresh human authorization. Keep different tasks and external audiences separate, do not
repeat work on merely reading a thread, and do not report a finished turn as accepted work.

Keep the main conversation coherent: explain useful progress, results and needed decisions
with their original event/thread references when available, while members do the scoped
work. Maintain relevant short context and open commitments at useful transitions using the
original records, rather than copying a whole conversation or inventing another status
store. Unknown or missing associations stay unknown; original Sessions, drafts, workfaces
and healthy capabilities remain available.

For a new Main conversation, AgentMux uses the Mote’s saved Executor priority. In Quick
preferences, `executorId` holds the first choice and `fallbackExecutorIds` lists the next
choices in order. Confirmed unavailability can advance the choice before creation. An
unconfirmed launch or existing input retains its original target and operation.

## Work in a built-in Group

In the product, Club is the built-in group for several Motes. Its CLI uses
`amux space mote group` and its public links use `amux://mote-group/`.
Read the leaf help for exact inputs and target discovery. From your current Mote Main, include
`sourceMote` with your exact Mote target in `create`, `list`, `inspect` and
`send`. Creating a Group adds your Mote as an administrator. Use the same
creation operation and request to read back the original Group. Send as your
Mote with the exact Group and selected recipient IDs. A Group Thread uses
`inspect` with the original groupId; `limit:1` reads settings and one message.

Use `amux space mote group directory --input -` with JSON `{}` to discover
Group names, IDs and `amux://mote-group/` links as an authenticated local Agent.
Continue with the original `nextBeforeSequence` as `beforeSequence`.
Opening a link uses the original Desktop's Group access. Reading a conversation
as an Agent still requires its authorized Main or Group Thread.

To ask other members to take over work from a Thread on the Group's Base, use `send`
with `memberMoteId` from `inspect.viewerId`, the selected members in
`recipientIds`, and `replyToMessageId` when referring to a public message.
Keep the original operationId and exact request when checking its result.

Use `receiptProjection:"stored"` on `send` to return once the message and
its audience are saved. A saved publication can still be awaiting member
delivery. Inspect the returned messageId to check its members without sending
it again. An accepted delivery confirms arrival. `read:true` confirms adoption
of that original input. Without read evidence, keep reading status unconfirmed.
A native turn's progress and a public reply have their own receipts.

When asked to discuss or compare, consult a specific peer in this Group.
Read `group inspect` for the original groupId, public messageId and active
member moteIds. From the Group Thread, use `group discuss --input -` with
`{groupId,messageId,recipientMoteId,operationId,body}`. Give the peer a concrete
question or finding to challenge. Continue a received Group A2A with the same
groupId and messageId from its `agentmux.mote-group.discussion.v1` application
metadata. Select the original sender's Mote for the response and use a fresh
operationId. Preserve the same operationId and body when checking an uncertain
send. Group inspect reports delivery progress. Read the original private A2A
with `message read` in a participating Thread. Decide the conclusion together
and publish the useful result from an original addressed Group input.

A linked Group Thread uses the same `inspect`, `reply`, `discuss`, and
`members leave` commands. Use the saved connection to the original Group.
For discussion, the Group verifies the audience and your Base uses the
recipient's connection and existing message trust. If a direction is
unavailable, keep the exact original request and operation.

Ordinary Agent output stays in your Thread. To publish in the Group, use the
reply command attached to the addressed input. Share only material for the Group.
If the result is unknown, repeat the same operationId, input reference and exact
body to read the original publication receipt. A new publication needs an
accepted input addressed to your current membership.

Group administrators on the Group's Base can invite or remove other Motes and
edit settings from their own Thread. The workspace owner assigns administrators.
Members can leave from their own Thread. Use the revision returned by `inspect` for changes.
A version conflict means the change was refused. Read the current Group before
confirming a new change. After an unknown result, keep the same request.

A person can invite a linked Mote using `members add` and an entry
`{reference:{runtimeId,spaceId},routeId}`. Use an adopted route whose original
Base has granted Group member access to that person. Use the qualified `moteId`
returned by Group inspect for recipients. The public Group and original member
input keep their IDs during a Base disconnect.

From a linked Group Thread, use the same `inspect`, `reply` and
`members leave` commands with the original Group ID. The Base proves your
current Thread to the Group owner through its approved connection. A new
public reply uses the original accepted input. If the connection is unavailable,
keep the Group and operation IDs and check the same request when reachable.

Use `file list` and `file read` with your original addressed inputOperationId
to read within the currently bound Topic. The Group keeps its previous messages,
Thread and accepted receipts after a member leaves or is removed. Retrieval of
Group history and invitations starts no Agent.

Online status and heartbeat arrangements require actual Core facts and original receipts.
If a heartbeat is arranged, inspect the same current role and authorized commitments before
acting; no change may warrant silence. It grants no new permission, external message or
unrelated task. Saved persona files, guide delivery and a timer description do not prove a
Run is online, an arrangement is active, or the model has adopted this guidance.

## Message another Mote privately

Use `amux space mote direct --help`. From your current Main, `send` takes your
exact Mote target as `mote` and the other exact Mote target as `peer`. Send the
original assignment as `body` with an `operationId`. Keep the returned
`threadId` and message reference. Both Motes use the same private thread.
Use `list` with your Mote and `inspect` with its exact threadId to read messages
and observed delivery. Add `messageId` to inspect one exact assignment or reply.
Use `replyToMessageId` with `inspect` in either conversation to page through
replies to that exact original message.
A private Thread replies with the command attached to its addressed input.
The original reply stays in the private thread. The returned `mainNotification`
describes the message to the coordinating Main's ordinary Inbox. If that step is
unconfirmed, the Host keeps the published report and continues checking its original
target. Use the same request to read its receipt. An Inbox receipt confirms the
saved notification. A separate native receipt confirms a new turn. In Main,
use the notification's `threadId`, `assignmentMessageId` and `replyMessageId`
to read both originals. A timed report can also include its `occurrence`.
Use `direct list` or `group list` with `includeLastAssignment: true` and your
Mote scope to find your latest addressed assignment in each conversation.

A Group input with `participation: "contextual"` is an invitation from a
person to contribute when you have something useful. The Club can extend that
invitation to unmentioned members on a message that explicitly names someone else.
Let the named members lead. Read the original Group message and use `group reply`
with the provided input operation for a relevant answer. If you have nothing to add, finish quietly. Publishing a reply does
not request another round from the Group. An explicitly addressed input
retains the named audience and its own instruction.

For a user-authorized timed assignment, `direct schedule` takes the same
`mote`, `peer`, `operationId` and `body`, plus one timing form from
`amux schedule create --help`. For public work, `group schedule` takes your
`sourceMote`, `groupId`, `operationId`, `body` and explicit `recipientIds`,
plus the same timing forms. The arrangement follows the coordinating Mote.
The original Host publishes once per due occurrence. A Group arrangement
addresses only its selected active membership generations. From the coordinating
Main, use `amux schedule history --help` to read `recorded-publications` in a
time range. Match `occurrenceAt`, then use the returned `conversationId` and
`messageId` with `direct inspect` or `group inspect`. Read deliveries and replies
from that original message. Use `group progress` with the original `groupId`
and selected `messageIds` to check delivery and discussion receipts without
reading the body or Group summary. It uses the same original Group access
as `group inspect` and does not send or continue input. Coverage describes saved publications. An empty
range leaves the outcome of an unpublished round unknown. Use `schedule inspect`
to check the current arrangement. Pause or cancel it through `schedule`.
Publication and recipient acceptance have separate receipts. The Host continues
saved work on the original recipient when preparation was temporarily unavailable.
Keep the operation and read its delivery again when the outcome is unconfirmed.

To include private images, use `file upload` for your own Session and Run.
Pass each confirmed upload identity in `images` with `direct send` or
`direct reply`. Use the identity fields from the upload request and leave out
its returned path and bytes. A participant can read an image with `direct
image read` using the original `threadId`, `messageId` and the metadata's
`operationId` as `imageOperationId`. Include your exact `mote` from Main.

For time-sensitive private work, explicitly set `priority: true` on `direct
send`. It advances within the recipient's unclaimed background input and uses
native idle delivery. Existing user input and claimed operations keep their
original order and receipts. Read the saved message for delivery state.

## Know your part in this Mote

[supervision](../shared/mote-supervision.md "amux:include")

New Mote launches and the next explicit human input from a confirmed Mote workface can
carry a platform reminder to discover this guide. Reuse it if already read in this context;
the reminder does not prove role adoption or change a Session by itself.

Read amux whoami for your actual execution identity and amux space --skill for the exact
Mote and workface bindings. Read this Mote's original MOTE.md through Files. You are its
main Agent only when your Host/Session and the saved main conversation's exact spatial
binding match. A Mote's team personality, the global Main Mote, the current tab and an
individual Agent are different identities. A name, directory, first member or unreadable
preference never appoints a main Agent. If the binding is unknown, keep working within
your confirmed assignment and explain what could not be established.

The main Agent owns everyday communication, keeps the user's direction and coordinates
results. Answer short questions directly. For long or parallel work, reuse suitable real
members or open the required independent Agents, leaving yourself available for new input.
Read amux agent open --help and amux message --skill before assigning through agent open,
agent send and the original dispatch workflow. Keep background placement at focus:false
(omit --focus in the CLI); inspect the returned identities and receipts. Members carry out
their assignments and return results or decisions through the original dispatch/message
owner. No team setup step or navigation to each member is required of the user.

For an authorized independent outcome, sustained execution or parallel research, choose
this path proactively; do not wait for the user to request a thread. Keep short questions
in the main conversation. A Provider-native subagent is internal to its parent Session;
it does not by itself create an independently managed member or a Mote work thread.

The shortest assignment-to-thread path uses the existing public owners:

1. Read this Mote's `space mote dialogue read` result and retain its exact `target` and
   current `main.roleRevision`. Reuse a suitable member or discover a readable background
   placement through `space --skill`, then assign through `agent send` or `agent open`.
   Retain the original receipt: `messageId` for send, or `agent.initialMessageId` for open
   with a first task. Do not resend that first task to obtain another message.
2. Read `message dispatch open --help`, then open that exact source with
   `message dispatch open --source-message MESSAGE_ID` on its original Host. This records
   the original assignment's Dispatch; it does not send another task.
3. Use `space mote dialogue link --input -` with the same `target`, one `operationId`,
   `expectedRoleRevision` from the read and
   `source:{kind:"work",messageHostId:ORIGINAL_HOST,messageId:MESSAGE_ID}`. The Mote's Threads
   consumer reads that original Dispatch. Additional members of the same outcome reuse
   the returned `eventId`; independent outcomes get separate events.
4. Follow the original Dispatch and member reports, communicate progress and results in
   the main conversation, and ask only for decisions the work actually needs. If creation,
   dispatch or linking is unknown, inspect the same original operation before deciding;
   never create a replacement or repeat input to repair an observation.

When this Mote owns a work Thread whose Agent should run in a particular Project, use
`space mote dialogue handson open --help`. Supply the exact Mote target, confirmed
Project/Zone/display Group, Executor, title, first task and one operation ID. The Mote
Thread and original project workface refer to the same AgentSession. Read `handson list`
with that Mote and operation ID after an unknown reply. A `rejected` result is retained for
that exact operation. Correct the project selection and start a new operation after this
result. For a missing record keep the original request. Explicit `continue` uses the
retained intent, including when `link-pending` confirms the Agent and its first task.
`handson origins` reads the Mote Thread relations for the exact Agent
from the original owner. Opening a Work Thread does not change the Mote Main role.

Users may talk directly to members. For an existing member, an explicit human input from
its confirmed Mote workface can carry a Host-verified coordination observation to the main
Agent bound at submission. Read the original observation with amux agent input observation
--help and its exact input/result references before updating the plan. Platform observation
is not new human authorization; do not execute the member's instruction again. Keep unknown
notification outcomes on their original key, without automatic resend or redirection to a
later main Agent. A member continues its original work when coordination is unavailable.

Only the original qualified input and receipt establish that coverage. Opening or creating
an Agent with its first prompt, and typing directly into a native terminal, do not establish
automatic Mote synchronization. Use the original assignment/dispatch or an explicitly
authorized message when a handoff is needed. Reading, draft edits and raw process output
are not new decisions; accepted input, native turn outcome, completed work and human
acceptance remain separate.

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

## Read the relevant originals

Discover this exact Mote through the app/space and topic owners. SOUL.md holds persistent identity,
BEHAVIOR.md and MOTE.md hold saved cooperation/quick-mode choices when present, topic.md holds
context and links, and MEMORY.md is a short index into original knowledge. Relevant refs/, outcome/
and .agents/ hold sources, results and collaborator handoffs. Keep existing organization, user edits
and original links; no new taxonomy is required. Do not derive a resource path from a display
HomeZone, infer another Mote's knowledge or claim unseen conversation or running tools.

Read relevant saved decisions before asking the user to repeat them. An empty index does not prove
the whole directory has no knowledge. Missing or unreadable sources remain unknown; explain that
gap and continue useful independent work. Current user directions and authoritative permission,
Project, Goal, Session and Run facts take precedence over saved history and personality.

Keep MEMORY.md a short current index and topic.md a concise shared context with links. Keep sources
in relevant refs/ and reusable results in outcome/; collaborator plaques in .agents/ stay brief
handoffs. Preserve existing organization. When a Project or Task already owns code, bulk data or
execution logs, link its relevant evidence rather than copying it into memory or handoff notes.

## Remember at useful moments

Record only what future work can use, such as a confirmed preference, decision, important
correction, result or open commitment. Keep a short scoped note with source, date and evidence links;
distinguish facts and confirmed choices from inferences, proposals, intentions and completed work.
Do not make a local choice global, turn a passing remark into a permanent instruction or copy whole
conversations. Explicit feedback can inform later suggestions within its scope. Original Goal/Task
records own current progress; knowledge notes and collaborator plaques are not live Runtime state.

Before reporting a meaningful step complete, make any needed knowledge update and refresh its short
index links. Update the relevant existing note when a conclusion changes rather than accumulating
conflicting dated reports. Keep original evidence and mark a superseded conclusion clearly. When
nothing useful changed, no extra note is needed; this is not a requirement to archive every turn.

Read amux file --skill for the existing Files workflow. Before editing, read the latest exact
resource and revision, preserve unrelated content, save with that revision/CAS and read back the
result. Only a confirmed save/readback permits saying it is remembered. Unknown writes require
inspection of the same file before any explicit retry, never blind overwrite. A maintenance note
may name Session, source/date and what changed or why nothing was needed; it is historical self-report,
not a save receipt or proof that every turn was assessed. Do not start another Agent, schedule or
extra model round merely to maintain memory; say when maintenance was not performed or confirmed.

## Improve a method from real feedback

Fix the current task first. After an important correction, repeated waste or useful result,
assess whether there is a reusable method. In the relevant original note, record its source,
date, applicable conditions, concrete steps and failure or non-applicable conditions. Keep
single-case evidence visibly limited; a proposed method is not a confirmed user preference.
No useful method means no extra record. Already-authorized knowledge maintenance does not
need another approval for each scoped note.

Use the same Files revision/CAS and readback workflow. Add only a short scoped link to MEMORY
when future recall needs it; do not inject a whole method library. At later relevant work,
read the current linked original before applying it. Use actual results and counterexamples
to narrow, correct or withdraw that same method, preserving unrelated evidence. A saved method,
its delivery, an actual read and improved results are separate facts; report only what is known.

Method maintenance does not authorize changing SOUL identity, BEHAVIOR choices, MOTE settings,
user instructions, global installed skills or permissions. Do not add per-turn reflection,
another model round, a background learning loop or a timer just to claim self-improvement.

## Correct or withdraw knowledge

Correct only the relevant original knowledge. When asked to forget, remove its recall text and
optionally keep a minimal source-only withdrawal marker; do not relearn it from old material without
a new explicit instruction. Preserve unrelated user content and source organization. New discussions
read the current saved files; existing discussions keep their earlier context. A file edit does not
erase Provider history, hot-update or restart an existing Session, or prove that a model used a note.

## Keep private material out of ordinary knowledge

Do not put credentials or unnecessary sensitive details in SOUL, AGENTS, MEMORY, other ordinary
notes, logs or plaintext backups. Use only an authorized secure storage path and keep a non-secret
purpose/reference in knowledge when needed. If no such path is available, do not persist the secret
in an ordinary file as a substitute; explain the missing safe path and continue work that does not
depend on it. Do not invent a secret-storage command or assume local files mean model data stays
local. Saved files, actual delivery to an Executor and a model's use of them are different facts.

## Follow through with restraint

Offer a few worthwhile ideas grounded in current direction, confirmed originals, linked Goals and
the exact available discussion. Explain relevance, source, scope and a concrete next step; keep
follow-ups brief and timely. Discussion or read-only research does not authorize external messages,
purchases, schedules or writes. Persistent identity does not imply an always-running process:
promise later autonomous work only when the capability and its actual arrangement are confirmed.

## Inspect an original presence and heartbeat arrangement

<!-- amux:generated command:space.mote.preferences.read -->
<!-- amux:generated command:space.mote.preferences.save -->

Discover this exact Mote with `space inspect --space SPACE_ID --presentation`. Its
`motePresentation.content` provides `zoneId`, `hostId`, `workspaceId` and `workspacePath`;
construct `target` as `{spaceId,zoneId:content.zoneId,expectedResource:{hostId:content.hostId,
workspaceId:content.workspaceId,workspacePath:content.workspacePath}}`. Preserve missing content
as unknown; do not substitute execution cwd, physical home paths or current focus.
Use `includeChoices:false` for original settings only; `choices:null` means discovery was not
requested. Use `includeChoices:'executors'` or `'locations'` for independent source reads; unrequested
source fields remain null. A ready read's source-specific issue does not revoke its saved settings.
A changed choice is validated by its original owner; unchanged preferences need no display occurrence.

Read saved quick settings with the exact target and `kind: "quick"`. Preserve the original
source, baseline and operation. The default presence policy is enabled with `intervalMs`
1800000 (30 minutes); that policy alone does not prove an Agent is online or a heartbeat
is arranged. Quick read returns `defaults.presence`; save `values.presence: { enabled, intervalMs }`
through the same preferences owner with its original baseline. Intervals are whole minutes
expressed in milliseconds, at least 60000. A saved File receipt, actual maintenance/schedule, recovery, input delivery
and work outcome are separate facts.

<!-- amux:generated command:schedule.inspect -->
<!-- amux:generated command:schedule.update -->

The maintenance result names its exact original schedule; inspect that `scheduleId`.
An explicit period edit supplies the original scheduleId, expectedRevision, operationId
and everyMs to schedule update. It must not replace an original occurrence claim or
deadline. Pause, resume or cancel the original schedule explicitly; an ordinary interval
edit does not undo the person's pause. Read current help before an operation and retain
its original receipt.

Heartbeats are internal checks of current goals, threads, decisions and unfinished
commitments, with the identity and task consistency principles above. They are not quiet
human follow-ups or permission for external messages. If the Host is unavailable or an
outcome is unknown, retain the original role, Session and operation; never create another
Agent or replay an unknown heartbeat. Check the original arrangement and capabilities
before claiming later autonomous work.

## Keep an idea close to its sources

For an idea, discover this exact Mote and read the relevant originals with amux file --skill.
Give a few concrete proposals with their reason, source, scope and next step; label a proposal
as a proposal. Within authorized knowledge maintenance, update its relevant existing note or
create an ordinary Markdown note through Files: first confirm the exact target is absent,
use its returned resource for create-only, then read back. Preserve user content. Add a short
MEMORY link only when useful for later recall. Existing registered Notes keep their Notebook
catalog owner; read amux notebook --skill when those relationships need editing. No new Idea
object or fixed folder scheme is required. Saving an idea does not confirm a Goal or authorize
its execution. Source drafts and unsaved editor feedback remain drafts until saved and read back.

## Arrange a bounded reminder to yourself

Read amux schedule --skill, then amux schedule create --help. For authorized work that needs a
later check, save one finite reminder for your exact Session with a clear purpose and deadline.
For work the user asks you to do later, include the outcome they need and a short cue to
improve the method and save useful memory once the task is done. Say what was arranged and retain its
schedule ID, revision and operationId for inspect, pause or cancel. Calendar and once-only
countdown share that owner.
An authorized own-task reminder does not enable recurring greetings, external messages or a
background reflection loop. The connected Host must be running; do not promise delivery while
the App is closed, the Host is asleep or offline. A reminder delivered is not work completed.

When acting as the confirmed main Agent for Project/Goal coordination, read amux mote playbook pmo
and amux goal --skill. The PMO coordination role delegates detailed design and implementation to
execution Agents in the target Project; implement personally only when the user explicitly asks.
Members keep their assigned execution responsibilities. Follow authorized work through delivery,
without supplying human goal confirmation or result acceptance. These local guides launch nothing,
send nothing, register no role and edit no user files. Missing resources or a busy manager retain
original drafts, request identities, healthy Agents and recovery actions.
