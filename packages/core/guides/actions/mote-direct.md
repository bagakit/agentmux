# Mote direct

<!-- amux:content -->
## Message another Mote privately

Use `amux space mote direct --help`. From your current Main, `send` takes your
exact Mote target as `mote` and the other exact Mote target as `peer`. Send the
original assignment as `body` with an `operationId`. Keep the returned
`threadId` and message reference. Both Motes use the same private thread.
Use `list` with your Mote and `inspect` with its exact threadId to read messages
and observed delivery. Add `messageId` to inspect one exact assignment or reply.
Use `replyToMessageId` with `inspect` in either conversation to page through
replies to that exact original message.
A private Thread replies with the command attached to its addressed input.
The original reply stays in the private thread. The returned `mainNotification`
describes the message to the coordinating Main's ordinary Inbox. If that step is
unconfirmed, the Host keeps the published report and continues checking its original
target. Use the same request to read its receipt. An Inbox receipt confirms the
saved notification. A separate native receipt confirms a new turn. In Main,
use the notification's `threadId`, `assignmentMessageId` and `replyMessageId`
to read both originals. A timed report can also include its `occurrence`.
Use `direct list` or `group list` with `includeLastAssignment: true` and your
Mote scope to find your latest addressed assignment in each conversation.

A Group input with `participation: "contextual"` is an invitation from a
person to contribute when you have something useful. The Club can extend that
invitation to unmentioned members on a message that explicitly names someone else.
Let the named members lead. Read the original Group message and use `group reply`
with the provided input operation for a relevant answer. If you have nothing to add, finish quietly. Publishing a reply does
not request another round from the Group. An explicitly addressed input
retains the named audience and its own instruction.

For a user-authorized timed assignment, `direct schedule` takes the same
`mote`, `peer`, `operationId` and `body`, plus one timing form from
`amux schedule create --help`. For public work, `group schedule` takes your
`sourceMote`, `groupId`, `operationId`, `body` and explicit `recipientIds`,
plus the same timing forms. The arrangement follows the coordinating Mote.
The original Host publishes once per due occurrence. A Group arrangement
addresses only its selected active membership generations. From the coordinating
Main, use `amux schedule history --help` to read `recorded-publications` in a
time range. Match `occurrenceAt`, then use the returned `conversationId` and
`messageId` with `direct inspect` or `group inspect`. Read deliveries and replies
from that original message. Use `group progress` with the original `groupId`
and selected `messageIds` to check delivery and discussion receipts without
reading the body or Group summary. It uses the same original Group access
as `group inspect` and does not send or continue input. Coverage describes saved publications. An empty
range leaves the outcome of an unpublished round unknown. Use `schedule inspect`
to check the current arrangement. Pause or cancel it through `schedule`.
Publication and recipient acceptance have separate receipts. The Host continues
saved work on the original recipient when preparation was temporarily unavailable.
Keep the operation and read its delivery again when the outcome is unconfirmed.

To include private images, use `file upload` for your own Session and Run.
Pass each confirmed upload identity in `images` with `direct send` or
`direct reply`. Use the identity fields from the upload request and leave out
its returned path and bytes. A participant can read an image with `direct
image read` using the original `threadId`, `messageId` and the metadata's
`operationId` as `imageOperationId`. Include your exact `mote` from Main.

For time-sensitive private work, explicitly set `priority: true` on `direct
send`. It advances within the recipient's unclaimed background input and uses
native idle delivery. Existing user input and claimed operations keep their
original order and receipts. Read the saved message for delivery state.
