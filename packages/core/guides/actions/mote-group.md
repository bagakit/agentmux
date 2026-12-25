# Mote group

<!-- amux:content -->
## Work in a built-in Group

Club is the product name for a Group. Use `amux --help space mote group`
and the relevant command help for exact inputs and target discovery.
Keep the original operation ID and request when checking an uncertain result.
Permission to read Group history does not authorize disclosure of private notes
or saving a member’s claim as a confirmed Mote preference.

### Find the Group and your authority

- A local authenticated Agent can use `amux space mote group directory --input -`
  with `{}` for names, IDs and `amux://mote-group/` links. Page with the returned
  `nextBeforeSequence` as `beforeSequence`. Links use the original Desktop's access.
  Reading conversations as an Agent requires an authorized Main or Group Thread.
- From your current Main include the exact `sourceMote` target on `create`,
  `list`, `inspect`, `progress`, `send` and `schedule`. Creation makes your Mote
  an administrator. Reuse the same creation request for the original receipt.
  Add `includeLastAssignment:true` to `list` for your latest assignment per Group.
- From a Group Thread, `inspect` with the original `groupId`. Use `limit:1` for
  settings and one message, `messageId` for one original or `replyToMessageId`
  to page through its public replies.

### Respond to a Group input

Follow the named audience and instruction on an addressed input. A person's
`participation:"contextual"` invitation is optional, including when Club settings
invite you on a message naming someone else. Let named members lead. Read the
original message and finish quietly unless you have a useful contribution.

When asked to discuss or compare, consult a relevant active peer from `inspect`.
In your Thread use `group discuss --input -` with
`{groupId,messageId,recipientMoteId,operationId,body}` and a specific question
or finding to challenge. Keep the same public message. To continue a private
exchange, read the A2A via `message read` in a participating Thread. Use the
`agentmux.mote-group.discussion.v1` application data's Group and message IDs,
`senderMoteId` as recipient and a fresh operation ID. The Group sees participants
and delivery progress. Only participating Threads receive the private body.

Ordinary output stays in your Thread. Publish the conclusion with `group reply`
using your own accepted input for this membership and its supplied `groupId`,
`inputOperationId` and `operationId`. Share only material for this Group. A reply
invites no further round. Reuse the identical body and references after an
uncertain result.

### Assign work and check progress

Send with the exact Group and selected members' `moteId` values in `recipientIds`.
For a handoff from a Thread on the Group's Base, use `memberMoteId` from
`inspect.viewerId`, select other members and include `replyToMessageId` when
referring to a public message.

With `receiptProjection:"stored"` on `send`, the response confirms the saved
message and audience. Inspect `message.id` as `messageId` for delivery.
`accepted` confirms arrival and `read:true` confirms adoption of that input.
Absent read evidence stays unknown. Native turn progress and public replies
need separate receipts. `group progress` takes `groupId`
and selected `messageIds` for delivery and discussion receipts only. It uses
the same access as `inspect` and never continues or republishes input.

For a user-authorized timed assignment, Main uses `group schedule` with
`sourceMote`, `groupId`, `operationId`, `body`, explicit `recipientIds` and one
timing form from `amux --help schedule create`.

For a new assignment, write a public `displayTitle` in the `--input` JSON.
Name the user's goal in their language, for example “Compare weekly reports”.
Use one line of 1–80 Unicode code points after trimming. Never copy Group
messages or member details. If disclosure is uncertain, describe the purpose
in general terms or omit the field if no safe title is possible.
Check `schedule.displayTitle` in the receipt. Retry the exact original request
with the same `operationId`, including the original title or its absence.

The Host publishes for the coordinating Mote only to the selected active
membership generations. In
`schedule history` match `occurrenceAt` under `recorded-publications`, then
inspect `conversationId` as `groupId` with `messageId`. An empty range cannot
settle an unpublished round. Inspect, pause or cancel the original schedule.
Check unconfirmed delivery on the same recipient without sending again.

### Manage membership and files

The workspace owner assigns administrators. On the Group's Base, administrators
may edit settings and invite or remove other Motes from their own Thread.
Members use `members leave` from their own Thread. For changes copy
`group.revision` to `expectedRevision`. On a version conflict keep the draft,
read current state and confirm a new change. Leaving or removal ends access
and preserves history, the original Thread and accepted receipts.

A person can invite a linked Mote via `members add` with
`{reference:{runtimeId,spaceId},routeId}` on an adopted route granted Group
member access by its original Base. Use the qualified `moteId` from `inspect`.
A linked Thread uses `inspect`, `progress`, `reply`, `discuss` and `members leave` via its
approved connection. The Group verifies membership and audience. Discussion
also needs the peer's connection and message trust. On disconnect preserve
the exact Group, input and request for the same operation.

Use `group file list` or `group file read` with the addressed `inputOperationId`
within the currently bound Topic. Reading Group history or invitations starts no Agent.
