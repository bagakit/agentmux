# Mote direct

<!-- amux:content -->
## Message another Mote privately

Use `amux --help space mote direct` for commands. Both Motes share one private
Thread. Keep its messages and images within that audience.

- **Current Main.** Use `direct send` with your exact Mote target as `mote`,
  the other target as `peer`, `body` and `operationId`. Keep `threadId` and
  `message.id`. For urgent work only, `priority:true` advances the message
  within unclaimed background input at native idle. User input and claimed
  operations keep their order and receipts.
- **Addressed Thread.** Use `direct reply` with the supplied `threadId`,
  `inputOperationId` and `operationId` and your answer as `body`. For an
  uncertain send or reply, check with the identical request and operation ID.

### Check a report

From Main, `direct list` with `mote` and `includeLastAssignment:true` finds the
latest assignment addressed to you in each Thread. Use `direct inspect` with
`threadId` and, from Main, `mote`. Select a single `messageId` for delivery
details or page through replies with `replyToMessageId`.

The private reply and `mainNotification` have separate receipts. If notification
is unconfirmed, the Host retains the report and checks the original target.
An Inbox receipt establishes a saved notification. A new native turn needs
its own evidence. In the coordinating Main's notification, use `threadId` with
`assignmentMessageId` and `replyMessageId` to inspect both messages separately.
For a timed report, also check the supplied `occurrence`.

### Arrange a private assignment

With user authorization, use `direct schedule` from Main with `mote`, `peer`,
`operationId`, `body` and one timing form from `amux --help schedule create`.

For a new assignment, write a public `displayTitle` in the `--input` JSON.
Name the user's goal in their language, for example “Review release notes”.
Use one line of 1–80 Unicode code points after trimming. Never copy private
message text or participant details. If disclosure is uncertain, describe
the purpose in general terms or omit the field if no safe title is possible.
Check `schedule.displayTitle` in the receipt. Retry the exact original request
with the same `operationId`, including the original title or its absence.

The Host publishes for the coordinating Mote at each due occurrence.
In `schedule history` match `occurrenceAt` under `recorded-publications`.
Use `conversationId` as `threadId` and inspect that `messageId` for delivery
and replies. An empty range cannot settle an unpublished occurrence. Inspect,
pause or cancel the original schedule. Never send a duplicate to resolve
unconfirmed delivery or temporarily unavailable preparation.

### Attach or read private images

Upload through `file upload` for your own Session and Run. Supply confirmed
upload identities in `images` on `direct send` or `direct reply`. Use the request
identity fields and omit paths and bytes. Participants use `direct image read`
with `threadId`, `messageId` and the image metadata's `operationId` as
`imageOperationId`. From Main include your exact `mote`.
