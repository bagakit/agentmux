# Mote team

<!-- amux:content -->
[supervision](../shared/mote-supervision.md "amux:include")

## Link a member assignment

The shortest assignment-to-thread path uses the existing public owners:

1. Read this Mote's `space mote dialogue read` result and retain its exact `target` and
   current `main.roleRevision`. Reuse a suitable member or discover a readable background
   placement through [space](../modules/space.md "amux:ref args code"), then assign through `agent send` or `agent open`.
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
