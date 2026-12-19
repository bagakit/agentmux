# Mote main

<!-- amux:content -->
## Find the original conversation

The Mote ID identifies the logical conversation. A new Main role changes who
carries it. Each Session retains its own history. Use [Presence](mote-presence.md "amux:ref code") if you
need to discover the Mote target.

<!-- amux:generated command:space.mote.dialogue.read -->
<!-- amux:generated command:space.mote.dialogue.link -->

Read `main.target`, `main.current` and `main.roleRevision`. Links point to original
records. Read messages and conversation bodies from their original Host and
Session, preserving source, author and order. Missing links leave the old
workface accessible. Keep missing provenance unknown. Never infer it from a
title, cwd, summary or adjacent time. Keep private audiences and conversation
generations separate. A link grants no permission to forward content.

To associate assigned work, follow [Team](mote-team.md "amux:ref code") for the current Main's
original Dispatch, event and operation. A link creates no Agent, role or input.
Inspect an unknown result by the same operation ID without substituting a later Main.

### Read a Main period or current activity

A `period` identifies the Mote and role revision. Multiple links can share
one period. Returning to the same Session creates a new role. Use the writer's
start, end and transition cause separately from link time.

For a bounded period use `agent conversation changes --input` with
`checkpoint:period.range.after` and, when closed, `through:period.range.through`.
Keep the exact range for frame continuations. After a complete frame, follow
`more` forward from the returned checkpoint. Preserve gaps and versioned
anchors for details. Keep whole-session legacy sources and uncertain
attribution explicit. Never cut a reused Session by timestamps.

For supplementary native activity on the original Session and Run, request
`activity:true` with `agent input inspect --input` or use `readAgentInputActivity(key)`.
Ordinary inspection skips this Provider read. Activity alone neither grants nor
expires input permission. Keep the original input and healthy Main on a read failure.

## Person or device only

Setup, Discussion recovery and logical Main input below require a person or
device, including all three inspection methods. Managed Agents can interpret
supplied receipts and use authorized `dialogue read`, `dialogue link` and
`agent send`. Never act as the human author.

### Submit or inspect a question

<!-- amux:generated command:space.mote.dialogue.input.submit -->
<!-- amux:generated command:space.mote.dialogue.input.inspect -->

- **New question to the logical Main.** Submit `{target,thread:{operationId,prompt}}`.
  The Host selects, resumes or binds the recipient before admitting that question.
  Inspect with `{target,operationId,thread:true}`. Only if inspection returns
  `retryRecovery:true` may the person explicitly continue the unchanged submission
  with `retryRecovery:true` beside `target` and `thread`. Core checks the original
  author, role, execution owner, input epoch and claims again. A concurrent manual
  resume can leave a refused launch and an accepted input for the same question.
  Keep the original input key and follow its receipt. After an authorization
  interruption, the same author can continue only the frozen launch or its
  unclaimed post-launch input. A bound first question keeps its original setup.
  Never retry automatically.
- **Exact Session input.** Freeze `{target,expectedRoleRevision,input}` using the
  original role and input operation. The Host verifies that role and records its
  exact Host, Session, Run and key. A UI observation alone cannot qualify the prompt.
  Inspect with `{target,operationId}`, omitting `thread`.

Keep the original route and key across Main changes. A launch-carried receipt
shows the text went into startup. Agent acceptance needs its own evidence.
A missing waiting-input receipt never warrants resending.

### Decide whether a new Query can change Main

For new Main creation, Quick preferences order `executorId` first, then
`fallbackExecutorIds`. Only confirmed unavailability before creation permits
the next choice. Keep uncertain checks, launches and inputs on the original operation.

For an explicit new Query follow the Core decision. Saving settings, reading
history, a heartbeat, an offline Host or unknown Start cannot replace Main.

- Only `{kind:"idle",idleMs:...}` enables idle rotation.
- Changing the saved default Executor can rotate Main on the next new Query
  even within one Provider and with idle rotation disabled. Core returns
  `policy.kind:"executor-change"` with the original `queryInputKey`. Creation
  rechecks its producer and Run. An unknown comparison holds that Query for
  original Session inspection while direct healthy input remains available.
- Preserve a recoverable Session. Independent of idle rotation, Core can
  continue an unclaimed Query after confirming the exact Run ended with no
  available native recovery source. This cannot establish what history was saved.

For `disposition:"rollover-required"` retain the decision, Query and returned
`creationOperationId` for the no-input Main creation and setup. Never redirect
an admitted or pending input.

### Recover Discussion without sending input

<!-- amux:generated command:space.mote.dialogue.recovery.inspect -->
<!-- amux:generated command:space.mote.dialogue.recovery.ensure -->

Only an explicit open of Discussion supplies entry intent. History reads,
hover, hidden mounting, refresh and Threads do not. Keep conversations and
drafts available offline.

1. Freeze `target`, `expectedRoleRevision`, the complete `reference`, `expectedRun`
   and `operationId`. A new explicit open gets a new ID. A remount keeps it.
2. Inspect first. An unresolved operation for the same Session, Run, target and
   complete reference retains its returned ID and frozen source even across role
   generations. A different Mote or producer may conflict. Keep both identities
   without retargeting the view or admitting a replacement Start.
3. Ensure only after confirmed absence. The resource Host qualifies the role and
   the reference Host recovers the Session. A later role switch cannot redirect
   admitted recovery. Preserve pauses, stops, cancellations, retirements and
   unknown operations. An old attachment cannot establish current liveness.

### Finish an existing Main setup

<!-- amux:generated command:space.mote.dialogue.setup.inspect -->
<!-- amux:generated command:space.mote.dialogue.setup.advance -->

Use `space state` to discover pending creation across clients. Freeze the complete
Mote `target` and `creation:{hostId,operationId}` from the original `agent.open`.
That Host owns spatial admission independently of the MOTE resource and Agent
execution Hosts. Inspection is read-only. Explicit advance claims unstarted
source and binding follow-ups. It cannot create, restore or stop an Agent or
accept client File receipts.

Check creation, old-source links, binding and File receipts separately.
A preferences observation carries its read summary. A source observation
identifies the bind key, role, complete reference and file revision. An ordinary
preferences save settles only its matching bind operation, target, baseline,
role and occurrence. After a cross-owner save advance that setup explicitly
to reconcile its writer role or source journal.

Creation sends no Query or takeover task. It can retain `handover:true` and
`deferredInput:{operationId,prompt,sourceChannel?,inputImages?}`. Use letters,
digits, underscore or dash in prompt operation IDs. After confirmed binding,
advance submits these frozen intents through the original logical input owner.
Inspect `handoverInput` and `deferredInput` separately. Only an original record
outcome of `admitted` or `terminal-confirmed` proves sending. Keep unknown
keys through restarts and inspect without replay.

Handover uses one bounded `agent.context` page from the previous Host and Session.
Preserve `sourceHostId`, unavailable sources and `nextCursor`. Use a local live
read only when the original Core instance is confirmed. A route alias alone
cannot establish that. On failure keep the reference, issue and continuation
boundary. The separate Query retains its input path. Revisiting handover
neither fetches another page nor resends that input.
