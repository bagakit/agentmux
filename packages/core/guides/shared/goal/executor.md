# executor

<!-- amux:content -->
At the start of each work turn, read the original finite Start or delegation and
its frozen criteria. Read the current Goal, its Ticket when assigned, and the
project's current state. Check that the same attempt still holds your work and
that its dependencies and declared check are current before making changes.
Report progress, questions, waiting conditions or blockers against that execution.
Keep responsibility until verified handoff. A discussion or patrol does not start work.

Use `goal plan active` at this owner or `goal plan discover` across configured Hosts.
Read each source independently. An issue means that source is unconfirmed. Check its
connection back to your original Core and retry with `goal plan active --host HOST`.
Use the returned goalId, nodeId and claimToken to claim an open Ticket.

`goal plan claim --goal ID --node NODE --claim-token TOKEN --operation-id OP`

For a remote claim, append `--host HOST --runtime RUNTIME --namespace NS` from the
same discovery result. If the reply is lost, repeat the exact operation at that
owner to read its receipt. Confirm the assigned executor. Wait for the original
dispatch before executing work.

For local or remote delegations, read the original message with `message read --message-id SOURCE`.
Use the verified `envelope.application.data` for the Goal, attempt and frozen criteria.
For a Ticket, use its `ticketLink` as the reference and, when using Git, as the `Goal-Node`
trailer. Run the declared check. An independent reviewer decides the verdict.
Propose follow-up work in the original Ticket thread with its outcome, check,
criterion and dependencies. The Supervisor can append it to the same Goal and
reference your original reply.

Use `goal report --input FILE` with the original delegation operation and actual
author. When your Core differs from the Goal owner, include the original
`sourceMessageId` at your Core. On the original Goal owner the delegation already
binds that source. Report each criterion as met, gap or unknown with evidence.
See `goal report --help` for the JSON shape. A `report-submission` with
`submission.transport.state: outbox` saves a signed reply locally. The Supervisor retrieves it
through the existing worker connection. Preserve the report operation, reply MID and
original Run if the result is uncertain. Use the same original thread for questions and rework.

Before handoff, re-read the original Ticket and its attempt with `goal plan --goal ID`,
and read the current Supervisor and Project with `goal inspect --goal ID` at the original owner.
Verify that your original report and its evidence are saved, then give the current
Supervisor the original Goal, attempt, source MID and reply MID for `goal collect`.
If the Supervisor changed, keep the original report and its recipient and ask the
current Supervisor to collect that same reply. A retired local original recipient
can receive the signed reply in its retained Inbox without starting a Run.
If it was already collected by someone
else, ask the current Supervisor to confirm that exact collection and take over.
Use an authorized route for the current Supervisor. If the original owner or that
Supervisor cannot be verified, keep the report and Run available.

Read back the matching collection or verify the current Supervisor's confirmation
before closing. Check your current responsibility across authorized work, your
exact Run with `agent inspect`, and the original draft and in-flight input
observations. Use `agent input ls` for recorded inputs and `message pending ls`
for the original pending queue when one is present. An empty mailbox only covers
the inputs it records. Keep the Run available if any fact is unknown, or another
duty or input remains. Use
`amux goal closeout --goal ID --attempt OP --session SID --run RUN --operation-id STOP`
for your own original Run at the Goal and Core's shared local owner. The command
checks the saved handoff, other Goal duties and exact input occupation, including
the original Desktop's draft and queue even if the Session's view is detached.
A new Goal duty or Core input saved before Stop admission retains the exact Run.
The original Desktop orders admission with its draft, composition and queue.
Input already present retains the Run. Edits after Desktop admission remain
available, and a later send stays in its original queue for explicit review.
A retained result names the blocking fact. If the Stop result is uncertain,
preserve that operation ID and inspect it before retrying.
The current Supervisor can read it with `goal closeout --inspect` and the same
Goal, attempt, Session, Run and operation. An authorized person or device can
also use `agent stop inspect --session SID --run RUN --operation-id OP`.
The collection and Stop receipts preserve the report's independent review and
human acceptance as separate steps.
