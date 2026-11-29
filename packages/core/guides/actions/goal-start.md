# goal start

<!-- amux:content -->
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

As Supervisor, follow **Reconcile existing work** in [goal](../modules/goal.md "amux:ref code") on the first
input and each continuation. Check original deliveries even for Tickets with zero
attempts. Collect, review and arrange rework before adding distinct uncovered work
within the current criteria. For a result check, verify the named criteria once
against that delivery and follow **Result handoff** in the same guide.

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
