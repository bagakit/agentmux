# Mote team

<!-- amux:content -->
## Link a member assignment

As confirmed Main, use `amux space mote dialogue read --input -` with this
Mote's exact target. Keep `main.target` and `main.roleRevision` from the result.

1. Reuse a suitable member or find a background placement through
   [space](../modules/space.md "amux:ref code"). Check [message](../modules/message.md "amux:ref code") and `amux --help agent open`.
   Assign via `agent send` or `agent open` with `focus:false` (omit `--focus`).
   Retain `messageId` from send or `agent.initialMessageId` from open with
   a first task. Do not repeat that task to obtain a new message.
2. On the message's Host, use `message dispatch open --source-message MESSAGE_ID`
   for the original assignment. This records a Dispatch without sending again.
3. Link the Dispatch you own with `space mote dialogue link --input -`. Use
   the same `target`, one `operationId`, `expectedRoleRevision` from the read and
   `source:{kind:"work",messageHostId:ORIGINAL_HOST,messageId:MESSAGE_ID}`.
   Add the returned `eventId` to `source` for other members of the same outcome.
   Independent outcomes get separate events.
4. Follow that Dispatch and report results in the main conversation. For an
   unknown creation, delivery or link, inspect the original operation. Never
   create a replacement or repeat input to repair a missing observation.

### Open a work Thread in a Project

If this Mote needs a project-backed Thread, use `amux --help space mote dialogue handson open`.
Supply the exact Mote, Project, Zone, display Group, Executor, title, first task
and one operation ID. The Thread and project workface share one AgentSession.
Opening it leaves Main unchanged.

After an unknown reply use `handson list` with that Mote and operation ID.
A retained `rejected` result allows a corrected selection under a new operation.
A missing record leaves the original request unresolved. Explicit `continue` uses
the retained intent, including when `link-pending` confirms the Agent and first
task. `handson origins` reads the original Thread relations for an exact Agent.
An Agent can query only its own relations.

### Check a user's direct input to a member

An existing member's explicit human input from a confirmed Mote workface may
notify the Main bound at submission. Use `amux --help agent input observation`
and read the exact Host-verified observation and input/result references before
updating the plan. Never execute the instruction again or infer added authority.
Keep unknown notifications on their original key without resending or redirecting
to a later Main. The member can continue independently.

Require the original qualifying input and receipt. First prompts on Agent creation
and raw native terminal input do not establish synchronization. Use the original
Dispatch or an authorized message for a handoff. Reading, drafts and process
output imply no decision. Input acceptance, native turn outcome, task completion
and human acceptance have separate evidence.

[supervision](../shared/mote-supervision.md "amux:include")
