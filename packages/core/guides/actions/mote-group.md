# Mote group

<!-- amux:content -->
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
