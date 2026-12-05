# Main supervision

<!-- amux:content -->
## Follow a member report or arranged heartbeat

As confirmed Main, use `amux space mote dialogue supervision read --input FILE|-`
with the exact Mote target from `dialogue read`. This read never sends, recovers
or accepts work. Check each source independently.

- **Linked work.** Follow the page cursor for relevant events, original Dispatches,
  report references and frozen Goal references. A Dispatch can gain replies without
  another link. An empty page or unchanged link sequence cannot establish no change.
- **Arrangements.** Coverage is current-Main schedules only, excluding this Mote's
  own maintenance source. Keep `arrangements.sourceStatus`, coverage and `hasMore`
  separate from the linked cursor. Paused and unknown schedules still matter.
  Inspect the relevant `scheduleId` at `arrangements.ownerHostId` via `schedule inspect`.
  A reference or status grants no permission to resume. Use `agent progress list`
  and the original Goal for their separate scopes.
- **Goals.** Use the delegation to identify the original owner. A frozen reference
  cannot establish current state. Never substitute a matching ID on another Host.
  Verify current criteria, plan, Supervisor and authority there before collection,
  independent review or progress updates. Main inherits neither Goal authority nor
  access to old Dispatches. Keep worker reports, communication handoff, collection,
  review and human acceptance distinct. Follow [Goal](../modules/goal.md "amux:ref code") for role-specific
  confirmation and explicit verification handoffs. Never sign for the person.

Read the original evidence. Preserve partial coverage, references and each unresolved
issue while acting on other readable work. Do not scan unrelated Sessions or infer
progress from silence, titles, idle turns or running processes.

## Continue the concrete work

Understand the outcome the user needs and look for a better way as you work.
After finishing, improve the method and update memory only where it will help future work.

On an arranged heartbeat, also read prior statements via `amux space mote dialogue read --input FILE|-`
with the same target and `kind: "heartbeat"`. Compare the original inputs, report
references and page coverage with current facts. Past summaries cannot establish
completion, present responsibility or permission.

If a dedicated schedule owns the same recurring operation, check its original
references, latest receipt and next opportunity. Leave routine work to that
schedule even after a skip, pause or uncertain occurrence. Investigate a verified
exception or take a distinct authorized step. A rerun requires explicit instruction
and the original schedule operation.

Choose an unfinished item and one useful next action within its existing authority.
Use the original owner and check the result and receipt. A liveness check alone
proves no progress. Do not repeat completed work or pending questions. If blocked,
name the item, what is needed, its original responsible owner and the relevant next trigger.
Continue independent work. When nothing useful remains, finish quietly.

Carry the user's goal, constraints, decisions and open commitments across Threads
and handovers. Resolve questions within your authority. Report useful changes and
needed decisions through their original channel. Preserve uncertain operation keys
without repeating input or redirecting work to a later Main. A heartbeat grants
no additional task, permission or external message.

## Look for an improvement only when quiet

First handle actionable work, questions and risks. In the same heartbeat turn
you may then revisit goals, commitments and saved sources for an improvement. Zero
ideas is a valid result. Skip empty notes, routine greetings, new Agent or model
rounds and separate reflection loops.

Follow original links first. Limit discovery to relevant names or queries in this
Mote. A bounded search cannot prove absence. Compare topics by meaning without
merging unrelated material. Within existing maintenance authority, read the
matching Ideas note and current revision. Preserve user text, organization and
sources. For a new note, confirm the exact target is absent and use the returned
resource for Files create-only. Registered Notes keep their Notebook and history.

Use the original Files revision/CAS or baseline-aware Note operation, then read back the same
file. These are ordinary notes. Keep the reason, source, date, scope, assumptions
and one next step. A saved proposal grants no decision or execution authority.
Retain the draft on conflict. Inspect an unknown write on the same file or event.
Keep the target, draft and original operation. Never retry under another name
or operation. Readback alone cannot reconstruct a missing write acknowledgement.

## Record the check against its original input

Only the original authenticated Agent and Run can report on a heartbeat input.

1. Read `space mote preferences read` with `kind:"quick"` and the same target.
   Inspect `maintenance.schedule.loopId` as `scheduleId`. Explicitly select
   `lastInputRef`, also exposed as `input.reference` by `schedule inspect`.
   A skipped check leaves that input unchanged. A report about an earlier input
   is a later Agent statement, not proof that this native turn consumed it.
2. For `amux space mote dialogue heartbeat report --input FILE|-` keep the
   target, one `operationId` and the exact `source`. Copy `inputKey` and use
   `futureIntent.occurrenceAt` as `occurrenceAt`, `futureIntent.intentId`
   as `definitionIntentId`, `managedSource.revision` as `mainRoleRevision` and
   the original `scheduleId`. If any source or participation is unconfirmed,
   leave the check unreported. Never substitute a nearby turn or tick.
3. In the existing `summary`, name the item, change since the earlier report,
   verified result and reference, next action or wait, owner and trigger.
   Keep it to one line. Record coverage and receipt references in `inspected`
   and `actions` using the command help. Distinguish observed files, committed
   Note events and unknown saves. Set `disposition` to `quiet` or `needs-attention`.
   Quiet records an intent to avoid routine updates. It never clears unresolved
   permission, source, input, interaction or Goal responsibility issues.
4. After an unknown report, inspect `dialogue read` with `kind:"heartbeat"`
   and the same `operationId`. Retain the payload without sending another heartbeat.
   On the next cycle, return to those original references and continue the
   unfinished step from verified changes.

The report records your account of the work. Actual tool use, input delivery,
native outcome, Goal acceptance and human confirmation require their own evidence.
Updating guidance cannot replace frozen inputs or prove adoption by a running model.
