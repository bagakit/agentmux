---
summary: "Read, edit, plan and advance an original Goal"
roles: "Supervisors, executors, independent reviewers and people"
when: "Work on a Goal or Ticket, or inspect its original result"
---

# goal

<!-- amux:content -->
## Read and edit in the current conversation

| Intent | Command |
| --- | --- |
| Read a copied Goal, plan or Ticket | `amux goal inspect --link URL` |
| Find an existing Goal or read a known ID | `goal ls`, then `goal inspect --goal ID` |
| Edit the goal, criteria or properties | `goal update --goal ID --expected-updated-at MS --input FILE` |
| Add Tickets under the current criteria | `goal plan append` |
| Change existing Tickets | `goal plan revise` |
| Request, answer or withdraw a human choice | `goal decision --goal ID --operation-id OP --input FILE` |
| Show the Goal, plan or Ticket in Desktop | `goal focus --link URL` |

Use the complete link at its original endpoint. Read the returned `goal.id`, `goal.updatedAt`,
`goal.alignment` and `goal.plan`. Keep the same endpoint for writes and readback.
Use the command's `--help` for exact inputs. Only use `goal focus` for a request to
show the target. It changes the main view and preserves eligible conversation input.

After editing, re-read the original Goal. On a version conflict, read the new record
and reconcile the requested edit with it. Keep the original operation after an uncertain
reply. Current values give the current record. Plan history identifies the saved revision
and issued Ticket IDs. Share the returned `goal.address.goalUrl`, `planUrl` or
`ticketLinks` in the conversation. For explicit display, check navigation and `presentation.goal`.

## When a person must choose

Lead with the question, your recommendation and what each choice changes. Keep missing
evidence and routine execution with the responsible Agent. Never infer a request or an
answer from status text, a message or silence.

As the current Supervisor, read `goal inspect --goal ID` and check `goal.decisionRequests`
before asking. For a new trade-off, use `goal decision` with a JSON action
`{kind:"ask",basis,question,context,options:[{id,label,consequence},…],recommendedId}`.
Copy `goal.closureBasis` into `basis`. Give at least two distinct options. Explain why the
choice matters now and recommend one option by ID. The ask operation ID becomes
`decisionId`. Withdraw an obsolete open question with `{kind:"withdraw",decisionId}`.

While a question is pending, collect or review existing reports only. Do not repeat
the question or choose on the person's behalf. Re-read the original before resuming.

Only a person or device can submit `{kind:"answer",decisionId,optionId}`. Give each action
its own operation ID. After an uncertain reply, inspect the original record and reuse
the exact ID and action. A receipt confirms recording only. Check the actual outcome
separately. A choice never accepts a result, stops work or grants execution authority.

## Start with a direction

Use alignment `{"summary":"Keep reading","boundaries":[{"id":"place","is":"stay on the paragraph","isNot":"snap to the newest output"}]}` with goal update.
Either side suffices. Keep stable IDs. The owner exposes these terms as criteria for the
original Ticket and result protocols. Retain examples while exploring. Put only blocking
decisions in openQuestions. Confirming a direction leaves the outcome to be checked.

## Plan and review

Keep decomposition and follow-up work within the original Goal. The current Supervisor or
a person uses `goal plan append` for new Tickets and `goal plan revise` against the current
plan revision for existing nodes. Preserve prior IDs, attempts and checks. Clarify a material
change to the Goal criteria before writing the plan. Planning can use a real unconfirmed proposal.
Append only distinct work a current criterion requires and no Ticket covers. Continue collecting
new items when the Goal explicitly calls for it. Keep other findings separate for a scope decision.

If the current Supervisor needs a separate planning request, use
`goal discuss --goal ID --mode plan --operation-id OP`. As Supervisor, publish directly.
A delivered request or textual breakdown does not prove a plan was saved.
Read `goal plan --goal ID` for the saved plan, state, history and Ticket links.
Use `goal plan --help` for commands and `amux --help --full goal plan` for planning,
workflows and proof verification with `goal plan verify`.

### Reconcile existing work

Read `planState.scopeReview` before assigning more work. Check each candidate
against the current artifact and original criteria. Use an evidenced `retire`
decision for redundant work only. See `goal plan revise --help`.
On a waiting Loop, read `goalLoop.pauseReason`. When `canCheckDelivery` is true,
first inspect the original Loop and revision. Use `goal continuation-action`
with `--action check` to inspect the frozen operation. Keep working on independent
reports and plan decisions without resending that input.

Use `goal plan revise` with an evidenced `recheck` to verify parallel work,
a lost delivery or an ended execution on the same Ticket. Read `amux --help --full goal plan`.
A missing observation leaves the original operation unresolved. Reconcile that operation.

Before dispatch, handoff or result reporting, match existing work to the original Ticket.
For existing work, keep the current attempt or delegate verification on the original Ticket
if it has none. Put the exact artifact or commit, original check and result in the request.
Preserve unrelated completed work.
Collect outstanding reports, arrange independent review and handle rework first. Keep
independent ready work moving. See `amux --help --full goal plan` for each next action.

### Result handoff

Read the original Goal after Ticket review. Compare each current criterion with the
reported checks and evidence. If a report or proof is missing, verify the original
delivery and record new evidence there. For an unresolved check, name the missing fact,
responsible party and condition for resuming. Avoid repeated reminders and duplicate Tickets.
Match `resultScope.submissionId` to the current report. For each criterion in
`resultScope.ticketOnly`, check the whole outcome against the original Goal.
A signed delivery can cover a narrower change. Record any missing check or counterexample.
Request acceptance only for a current, verifiable report. Identify any remaining gaps
and the specific decision they require.

## Execute and supervise

- **Executor** reads the original assignment and frozen criteria. Use `goal plan active`
  for this owner or `goal plan discover` across configured Hosts. Claim at the original
  owner with `goal plan claim`, then wait for dispatch. Record progress or a blocker
  with `goal progress`, and file evidence with `goal report`. Read `goal report --help` for
  report fields and `amux --help --full goal report` for handoff and original Run closeout.
- **Supervisor** uses `goal plan assignment` for a Ticket and `goal assign` or `goal handoff` for
  Goal responsibility. Use `goal delegate` to dispatch a ready Ticket, `goal collect` to collect
  its exact report, and `goal delegations` to read attempts and execution facts.
  In an authorized active Goal Loop use `goal plan dispatch --goal ID --node ID --revision N --loop ID --operation-id ID`
  after checking existing work. Read the original loopId from the continuation dispatch in `goal delegations`.
  A claim or named executor stays bound. Keep the same operation on retry. Advance independent work while a slot is unavailable.
  For finite work or a Goal Loop use `goal start --help`.
- **Independent reviewer** runs the declared check and files `goal plan review` for the exact
  reported attempt. Passing the review unlocks its dependents. Keep the failed attempt and thread
  when arranging rework.
  For a workflow request, match `reviewRequest.expectedOwner` to `sources[].result.owner`
  in `goal plan discover`. Use that source's `hostId` on your own Core with
  `goal plan review-request --host ID --input FILE`. Read with the original `reviewRequest`
  object alone. Add `review` with the verdict, actual check, evidence and note to submit.
  Read again without `review` to reconcile a lost reply. Keep the original operation and
  report any access or evidence gap before deciding.
- **Confirmer or accepter** uses `goal confirm` for the exact proposal version and
  `goal accept` for the current result. The authorized Supervisor may confirm. A person
  accepts the result, except for a fully verified result within an explicit closeout handoff.
  Use `goal close` to end follow-up separately from acceptance.

A Start or delivery receipt records input, while the plan, review and result have separate
receipts. Retain the original Goal, attempt and Session on unknown outcomes. Read
`goal delegations --help` for arguments and `amux --help --full goal delegations` for role,
report, input and recovery details.

A Goal Loop can continue on a new Run of the same Supervisor after Core confirms the
original native conversation recovered. Inspect the Loop with `goal inspect` and use
`goal continuation-action --help` for controls. An uncertain input keeps its original
Run and operation; inspect it with `agent input inspect`.

## Create, discuss or inspect progress

- `goal create --help` explains creating a new Goal with the actual routing and authorization.
- `goal discuss --help` explains dedicated discussion, clarification, result inspection,
  planning and explicit closeout. The existing conversation is sufficient for ordinary edits.
  For `--mode grounding`, a person or device can choose a Mote, an existing Agent or a
  new Agent with `--verification-target`. This choice applies to one check. It preserves
  the dedicated discussion and gives no closeout authority. On uncertain delivery keep
  the original operation ID and target. Do not start another check to recover a reply.
- `goal activity --help` covers history, evidence and an original activity receipt.
- `goal patrol --help` inspects one Goal through its Supervisor. `goal patrol all --help`
  requests an inspection of all Goals in a new background PMO discussion.
