---
summary: "Goal plans, workflows, execution responsibility, reports and PMO patrol"
roles: "Executors, managers and people confirming or accepting work"
when: "Discuss, execute, supervise, inspect or report on a Goal"
---

# goal

<!-- amux:content -->
Start with `goal inspect --goal ID` for the original Goal, its current criteria and result.
Use `goal plan --goal ID` for dependencies and current delivery attempts, or
`goal delegations --goal ID` for original assignments, reports and execution responsibility.
Read the chosen command's `--help` for exact inputs.

## Plan and review

[plan](../shared/goal/plan.md "amux:include")

## Execution and management

[contract](../shared/goal/contract.md "amux:include")

## Open or share the original Goal

Copy `goal.address.goalUrl` or `planUrl` from `goal inspect`. Bound Goals have a
short link. The reading owner checks the original creation binding when opened.
If `addressIssue` is present, recheck the original source before sharing.

<!-- amux:generated command:goal.focus -->

Use `goal focus --link LINK` for a shared address. When scripting against an exact
owner, pass its `--runtime` and `--namespace` together. `--section plan` opens the
plan. Check both navigation and `presentation.goal`.

## Assign or start work

Use `goal create --help` and `goal update --help` for creation, confirmation
provenance and relationship edits. Assignment alone does not send input.

The current Supervisor uses `goal confirm --goal ID --revision N` to record
its own confirmation and continue work already authorized. Read `goal inspect`
for the current revision and saved confirmer.

A person can use `goal confirm --goal ID --revision N --continue-with JSON --operation-id OP`
to confirm the displayed version and ask its original Supervisor to continue.
`JSON` is `{hostId,agentSessionId}`. Read `goal inspect` for the saved confirmation
and `goal delegations` for its notification receipt. Keep the original operation after an
unknown response. A continuation notice asks the Supervisor to read that exact Goal, confirm
its current version and role, and advance its current plan.
Related, assignee and Supervisor fields accept a Session string or a qualified member:

```json
{"kind":"space-member","source":{"runtimeId":"SOURCE","spaceId":"SPACE","regionId":"REGION","admission":{"kind":"creation","operationId":"ADMISSION"}},"execution":{"runtimeId":"EXECUTION","agentSessionId":"SESSION"}}
```

For an independent association, use its original `admission.kind: "association"`
and operation. Read the member and admission through the original `space inspect`
or snapshot. Use the full reference in `--relation-access`, with
`{reference:REFERENCE,access:{source:{hostId:HOST}}}` per newly added relation.
The Source carrier may include its configured `via:{routeId,adoptedRoute}`.
Access is for this call. Saving an unchanged relation does not recheck it remotely.
Saving a new relation verifies the original Source admission, independent of Run liveness
or Coordinator availability.

To enable a Goal Loop use `goal start --goal ID --session SID --alignment-revision REV --operation-id OP`
with the confirmed Goal and its current Supervisor. Use `--continue-ms MS` and
`--instruction TEXT` to override the Host defaults. Read `goal inspect --goal ID` for
the Loop ID, revision, timing and current reason. For future checks change the same
Loop with `goal continuation-action --goal ID --loop LOOP --revision REV --action update`
and `--interval-ms MS` or `--instruction TEXT`. An empty instruction clears the extra
text. Use the same action command to pause, resume, request an immediate check
with `check`, or stop the original Loop. Edits keep any already prepared input.
The original scheduler resumes a known unsubmitted input when the previous turn ends and
the original authorization is still current. Repeating the same continuation Start only reads
the saved state or receipt and preserves pauses. Keep the original operation when delivery is unknown.

For a finite task use `goal start --agent-ref JSON --access JSON` with the original
assigned reference and current Source carrier. An independent association also needs
its authenticated Coordinator carrier. Start saves the original request before using
Core controlled input. `requested` has the Goal version, member and body, without
a prepared Run or input. `rejected` records an exact version or assignee refusal.
After reading that refusal, prepare a new operation only for an explicit new task.

If the result is uncertain, keep OP and read
`goal inspect --goal ID --dispatch-operation OP [--access JSON]`. Check sends nothing.
For a saved original request, explicitly continue with
`goal start --goal ID --agent-ref JSON --access JSON --operation-id OP --resume-original`.
Use the same original content and Source with current access. Core reuses the original
waiting input when present. A plain repeated Start only checks already submitted input.
A missing read does not establish that input was never sent.

When checking an existing original input, `access.coordinator` may stand alone,
for example `{"coordinator":{"hostId":"COORDINATOR"}}`. It reads the original Core
input even when the Source is unreadable. Denied or mismatched access stays with that
reader. Start, resume and relation saves still need their Source access.
Read these states from the serving owner. A recognized command does not establish that a
remote owner supports it or that an input acknowledgement proves Run health.

## Hand off verification and closeout

In Desktop select **Hand off to Mote** from the original Goal. A person or authenticated device can also use `goal discuss --goal ID --mode closeout --basis BASIS --operation-id OP` with the current `closureBasis` from `goal inspect`. Live Goals retain their round, Supervisor and earlier attempts. A historical unverified Done starts a new verification round. Read `closeoutHandoff` for the original operation, recipient and confirmed or unconfirmed input. Reuse the same operation and basis after a missing receipt. An explicit check can continue at the original Session's current binding when Core proves the earlier binding cannot submit and has no input record.

As the named Mote Agent, inspect the original Goal and plan. Reproduce checks for existing work and write back evidence. For useful unfinished work, resume the original Goal, coordinate with its Supervisor, and use the ordinary Ticket and independent review flow. If a material decision remains after verification, save the checks and the required decision on the original Goal and surface the current report for review. When the result passes, run `goal accept --goal ID --revision REV --submission RESULT --finish --work-round ROUND --operation-id FINISH --handoff OP`. Read the exact saved closure and its author. The scope applies to one original Goal and a verified, gap-free result. It ends when the work is concluded, superseded or moved outside that scope. The original handoff remains history.

To assign a Supervisor and request work in one operation, choose the Agent in Desktop and select **Assign and inspect** for existing executions or **Assign and advance** before execution. The CLI uses `goal patrol --goal ID --operation-id OP --expect-supervisor JSON --assign-at-updated-at N` with the observed Goal's `updatedAt` and the exact `{hostId,agentSessionId,runId}`. The owner saves assignment and request together. Read `goal delegations --goal ID` with the original operation; a coalesced request is listed under the original patrol's `requestOperationIds`. The saved request can wait for the original Agent, and delivery does not prove inspection or progress.

## Close a Goal without accepting its result

A person or authenticated device can use `goal close --goal ID --basis TOKEN --reason TEXT --operation-id OP`.
Read `goal inspect --goal ID` for the current `closureBasis` token. Close ends the Goal’s follow-up,
retaining its report, evidence, acceptance state and Sessions. Choose an original closure
activity on the same Goal with `--activity ID` if its date should determine history retention.
Read the original operation in `goal inspect` under `closures` after a missing reply. An
exact retry returns the original decision even after reopening and never closes it again.
Use `goal accept` for exact result acceptance and `--finish` to accept and finish together.

## Cite file evidence

For an openable Grounding or delegation report citation, read the exact file with
`file read --zone ZONE --path result.log --host HOST --workspace WORKSPACE --workspace-path ROOT`.
Use `{kind:"file",resource:RESOURCE,revision:REVISION,location:{line:LINE,column:COLUMN}}`.
Copy the complete returned `resource` and document or binary revision.
`location` is optional and `revision:null` records an unspecified revision.
A plain citation string remains readable without an inferred Host, Workspace or file revision.
When adding to existing Grounding, keep its alignment revision and other checks, and use
`goal update --expected-updated-at` with the original read. A later file revision is current
content. Keep the cited revision and other evidence when a read fails.

## Read activity or run an inspection

Use `goal ls --latest-activity` for a board-style list that carries the latest activity
and decision per Goal. Read the original record with `goal inspect` for full detail.

[activity](../shared/goal/activity.md "amux:include")

`goal patrol all --operation-id ID` opens an inspection discussion in the original primary
PMO Mote. Check an uncertain result with `space inspect --operation-id ID`. An open
discussion or delivered input does not establish inspection completion.

[patrol](../shared/goal/patrol.md "amux:include")
