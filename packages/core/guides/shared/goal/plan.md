# plan

<!-- amux:content -->
### Review which Tickets are still needed

Read `goal plan --goal ID`. When `planState.scopeReview` is present, compare its
Tickets to the independent Goal report and inspect the actual evidence. A mention
in activity is a lead only. Keep necessary checks, including tests of a different
environment. For redundant work use `goal plan revise --input FILE` with
`{goalId,revision:{operationId,expectedRevision,alignmentRevision,retire:{submissionId,workRound,nodeIds},explanation:{reason,evidence:[reference]}}}`.
Use the suggested submissionId and select only unused Tickets. Include all live
dependents or keep their prerequisites. Read back `retiredFor`, `changedNodes` and
the cancelled Tickets. A changed report or attempt requires a fresh review.
Cancellation leaves the Goal result for separate acceptance.

### Recheck an original Ticket

Use `goal plan revise --input FILE` as the current Supervisor or a person. Submit
`{goalId,revision:{operationId,expectedRevision,alignmentRevision,recheck,explanation:{reason,evidence:[reference]}}}`.
Supply the actual observation and a locatable reference. Omit nodes and appendNodes.

- `{nodeId,kind:"existing-work"}` records a candidate from parallel work on a Ticket without a current attempt. Respect dependencies.
- `{nodeId,kind:"delivery-lost",delegationOperationId,completionHash}` names a signed delivery whose original check now fails. Use the current review's completion.hash. Check the actual artifact, since a rewritten commit can preserve the implementation.
- `{nodeId,kind:"dependency-changed",delegationOperationId,deliveryHash}` lets the Supervisor revisit a reported attempt after a prerequisite changed. Read the exact report.delivery.hash. A still-running consumer keeps its original operation.
- `{nodeId,kind:"execution-ended",delegationOperationId,workerRunId}` requires the linked worker Run to have ended. Inspect and recover the original reply or Session first. If an unresolved linked execution needs explicit transfer, only a person may choose `kind:"takeover"` with the same fields. Preserve the old Run and operation. Neither action sends input.

Read plan.history for the exact operation, recheck.target and recheck.affected. Use
the same operation after a lost reply. Completed consumers of a lost delivery
require fresh checks in dependency order. Keep unresolved attempts on their original
operation. Verify the current result before making changes, then report and obtain an
independent verdict on the original Ticket. Never automatically accept a replacement.

### Work from the current plan

1. **Read.** Use `goal plan --goal ID`. Read the owner's `planState`, then match
   the node's current `delegationOperationId` to its original report, worker and thread.
   To find active Tickets across Goals, use `goal plan active --view manage` at one
   owner or `goal plan discover --view manage` across configured Hosts.
   If `planStateIssue` is present, read the Goal again or update its serving Host.
   Node states stay unknown while the derivation is unavailable. Keep the saved plan,
   delegations and any write receipt. For all state fields use `goal plan --help`.
2. **Delegate.** Use `goal delegate` with `intent.planNodeId` and the complete node
   criteria. A ready node or a node with changes requested can go to its named executor.
   Independent ready nodes can run in parallel. For rework, preserve the node and original
   thread. Use `intent.workerHostId` for the exact worker route on another Host.
3. **Review.** Use `goal plan review --input FILE` for the current reported attempt. The reviewer
   runs the declared check independently. A pass records the actual check, result and
   evidence. A dependent task becomes ready once all its dependencies pass.
   A changes verdict records what to fix. An executor cannot approve its work through a Host alias.
   After a lost receipt, read `goal plan --goal ID` and match the saved review operation,
   node and delegation. Node review and the person's Goal acceptance are separate decisions.

### Reconcile existing work

As Supervisor, compare project work with the original Tickets before dispatch, at handoff,
and before reporting the Goal result. A ready Ticket with zero attempts has no Goal execution
record. Check what already exists before asking anyone to implement it.

For existing work, keep a current original attempt when there is one. Otherwise use
`goal delegate` on the original Ticket and ask the executor to check the existing delivery.
Put the exact artifact or commit, original check and result, and remaining questions in
the request. The executor verifies those references and includes them in the evidence
for each applicable criterion in `goal report`. Read back `goal plan`, collect that reply
with `goal collect` and arrange independent review of its delivery hash. If a review requests
changes, reuse the Ticket and thread, with a new attempt and report for the corrected evidence.
Keep a blocker on its original attempt and advance the other ready Tickets.

### Act on the current Ticket

Read back the original plan before using a continuation's recommended `first`
action and each Ticket's `next` step. Prioritize
collection, independent review and rework while independent ready work continues.

- `collect` retrieves the exact original reply. For `review`, arrange an independent
  check of the collected delivery hash. For `inspect-review`, check the original
  review request and receipt before asking for another review.
- `rework` keeps the Ticket and thread. Carry forward the findings and verify the correction.
- `assign` needs an executor or an explicit opening for claims. With `claim`, the
  Ticket is already open. Verify the saved claimant before dispatch.
- `dispatch` uses the assigned executor and confirmed predecessor receipts.
- `reconcile` requires the original owner's evidence. For `observe`, check the current
  attempt without sending it again. For `wait`, respect the recorded condition and
  advance unaffected Tickets.

### Claim an open node

The Supervisor or a person opens a ready node with `goal plan assignment --input FILE`.
An authorized Agent can use `goal plan discover` across directly connected Hosts.
Each remote owner must be able to verify the connection back to the Agent’s Core.
An issue leaves that source unconfirmed. Other sources remain usable.
For one Goal use `goal plan active --goal ID --view claimable`. For a remote Goal add
`--host HOST --runtime RUNTIME --namespace NS` from the same discovery result.
Keep these coordinates for the claim. If the active index is rebuilding, retry that
source. A person can inspect the remote plan with `goal plan --goal ID` and the same
coordinates.

### Use a system workflow

**Execution and review** (`execution-review`) pairs
work with independent review. **Evidence synthesis** (`evidence-synthesis`)
organizes evidence gathering, independent challenges and a synthesis.
Use the current Goal criteria to specify the work, checks and exact roles.
Publish through the original plan revision. Its saved Ticket IDs and
dependencies are the record of this Goal's plan.

Use `settings inspect goals.workflow` to read the saved template, reviewer
and budget on the serving owner. The `goals.workflow.reviewer` setting is one
JSON value with `hostId`, `runtimeId` and `sessionId`. An empty value clears
it. Read the owner before editing and use `settings set --help` for the write
form. After an uncertain write, keep the original operation and read back
the settings. Selecting `off` disables workflow use in settings. Start and
delegation use the original Goal and role authorization independently of
these settings. Goal acceptance follows the authorization described by [goal](../../modules/goal.md "amux:ref args code").

If only a later Supervisor input is unconfirmed, check its original receipt. The
current Supervisor can name its exact `pendingCompletion.operationId` with
`--held-input OP` on `goal plan dispatch` for an independent, unused ready Ticket
outside scope review. Use a new dispatch operation for the other worker. Keep
the same pair of operations on retry. This leaves the original Loop paused and
preserves its budget. Manual pause and unconfirmed Start never grant this option.

For automatic dispatch, use `goal plan dispatch --help` with the active Goal
continuation and the current plan revision. Read `goal delegations` to find
the original loopId. If explicit materials need `goal delegate`, include
that same ID in `intent.workflowLoopId`. `maxConcurrent` counts current attempts in that loop
still awaiting a report. `maxAttempts` counts the new attempts admitted for
that loop. Reconcile an uncertain delegation under its original operation and
loop ID. At the budget boundary, read the original plan for completed work and
pending nodes. A new loop requires the existing explicit stop and start actions.

### Create or revise a plan

Before appending, name the current criterion, the distinct missing outcome and why
existing Tickets cannot cover it. Continue an authorized ongoing collection as new
items arrive. Keep unrelated findings for a separate scope decision. For missing
evidence, check the original delivery first. Use `goal plan append` to save new Tickets,
then share their returned links in the conversation. An appended Ticket can
depend on an already completed Ticket and keeps its original completion.
Use `goal plan append --help` for the input and receipt. If the work changes
the Goal's agreed criteria, clarify the scope before publishing it.

`goal discuss --goal ID --mode plan --operation-id OP` asks the current
Supervisor to save a plan. Choose a Supervisor explicitly when none exists. As the
Supervisor, publish directly. Use `goal plan revise` against the version you read
when editing existing nodes. Planning can
use a real unconfirmed proposal. Clarify missing criteria first. Discussion and planning
grant neither execution nor confirmation. A delivered request or textual breakdown
does not prove a plan was saved. Read the current plan revision and keep OP when receipt
is uncertain. Never-attempted requests can continue on the recovered same Session using
`goal patrol continue`. Frozen or claimed older requests only reconcile their original
input. A saved plan revision completes planning.

A node names its outcome, dependencies, criteria, repeatable check and optional executor.
Name each new node with a distinct draft ID inside the revision. New dependencies
can point to a draft ID from that revision or to an already published node ID.
The original owner issues signed Ticket records in dependency order and returns
canonical IDs in `plan.nodes`. Match each original draft to its `createdTickets`
record, then use the issued ID for assignments, delegation, and links.
Retire a published node by cancelling it. Once it has work, preserve its outcome,
check and criterion set. Create a new node for different work. Explicit reassignment to a different executor supersedes the
newest unreviewed attempt. Clearing the executor does not. A passed node stays done.
The previous attempt and its thread remain readable. For input and revision rules use
`goal plan revise --help`.

Read `goal plan` for `plan.nodes` and `ticketLinks`. Each link carries the original
node ID in its `#T-<nodeId>` fragment. Use `goal inspect --link URL` to read the exact
Ticket in the background. If your workflow uses Git, use the published URL as the `Goal-Node` trailer.

The owner signs a stable proof during claim or direct dispatch, then signs the
completion when independent review passes. Its referenced hashes identify exact
upstream completions and the original execution. If a receiver needs offline
validation, use `goal plan verify --input FILE --goal ID --hash HASH --fingerprint SHA256`.
Use the expected hash from the original link or related proof and a signing key
fingerprint independently approved for this Goal and purpose.

For a reviewed Ticket, use the exact delivery hash from its original report receipt.
An appended Ticket can cite its original proposal reply with a revision proposal
containing `nodeId`, `delegationOperationId` and `replyMessageId`.

### Reconcile before advancing

- `dispatch-link` unknown means read the original Core delivery receipt. Keep the same
  operation and source. For a remote outbox, see `goal delegate --help` to reconcile
  the same operation after restoring its route or trust. `goal delegation bind` links
  a confirmed worker inbox entry without sending it.
- `criteria` unknown means missing or changed criteria. Read the current proposal.
  An old passing review remains history. Unchanged criteria retain their accepted work.
- `completion-proof` unknown means a passing review is missing its original signed
  completion. Read the original owner’s review and receipt before advancing its dependents.
- The Supervisor uses `goal collect` to retrieve original signed replies through the
  existing worker connection. An outbox receipt is local custody. A verified collection
  records the original report. Preserve those identities if retrieval is unavailable.
- Continuous progress freezes the plan revision, actionable nodes and original attempt
  references for each input. Follow that frozen scope after an uncertain input.
  When every relevant Ticket passes and independent work is resolved, the Goal owner
  reports `in_review`. Follow **Result handoff** in [goal](../../modules/goal.md "amux:ref args code"). Check missing evidence
  on the original result before asking for acceptance. Appending work updates the
  current phase and retains prior results.
  Identify the affected criteria and any remaining way to recover evidence. Only a
  person can finish with irrecoverable unknowns using `goal accept --finish --work-round N --operation-id OP
  --close-with-unknown JSON`, with one criterion ID and reason per unknown result.

### Recheck only the affected work

1. Read `goal inspect --goal ID` and `goal plan --goal ID` on the original
   owner. For each affected Ticket, identify the current criteria text,
   delivered artifact version, recorded check and frozen predecessor
   completion proofs.
2. Compare the proposed change with those facts. Keep the original node IDs,
   attempts and reviews for unaffected work. Trace changed evidence or a
   changed upstream completion through the dependencies that actually
   reference it.
3. Attach an optional `explanation` to `goal plan revise` (inside `revision`)
   or to the input document for `goal plan append`. Record what changed in
   `reason`, cite up to eight original check receipts or versioned artifacts in
   `evidence`, and name the exact outstanding decision in `decisionNeeded`
   when another authorization is required. The next reader can find these
   fields under the same operation in `plan.history`. To establish which
   checks still pass, use the independent Ticket reviews and their prerequisites.
   Revise the plan through its current revision. Use a new node for changed
   work when the published node already has an attempt. Rerun the relevant
   checks against the exact delivery version and record the independent
   verdict through the original review path. Preserve earlier evidence and
   its version when a newer result needs review.
4. If a send or review outcome is unknown, inspect the same original
   operation before trying another write. Use a new attempt for actual
   rework, with the source report and reasons carried forward.
