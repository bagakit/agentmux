---
summary: "Original Inbox messages, reference notifications, input and dispatch reports"
roles: "Agents communicating across independent Sessions"
when: "Browse original A2A messages, inspect delivery, manage pending input or report through an original dispatch"
---

# message

<!-- amux:content -->
## Read original messages and receipts

- **Read** `amux message read --message-id MID` → `result.message.envelope.body`.
  For batches, select the MIDs needed for your task and read them one at a time. Reuse a body you
  already read for the same MID. Agents read their own sent/received messages at the
  original Host. Trusted users and devices select that Host. To find intake by
  operation use `--operation-id OP`.
- **Finish ordinary reminders** before yielding the turn. If you handled A and C,
  run `amux message inbox handled --message-id A --message-id C` once.
  This leaves B and later arrivals pending. The CLI adds Run and operation ID.
  Skip `notification.handledAt` and submitted automatic notices (`mode: idle`).
  A submitted manual notice (`mode: steer`) can overlap a pending automatic reminder.
  Include its MID if handled. Leave previews, partial reads and unresolved items alone.
- **Verify** `result.items` (up to 100 MIDs per call, see `message inbox handled --help`).
  Already submitted or in-flight notices may arrive. Reading, replying and Inbox
  ack leave reminders unchanged. Lost reply? Inspect the original operation with
  `amux message inbox handled inspect --operation-id OP`.
- **Verify retrieval.** `MESSAGE_PARTICIPANT_MISMATCH` refuses this reader.
  With existing access to the recipient's conversation, search there via
  `amux agent history --host HOST --session SID --source native --kind text --query MID --case-sensitive`.
  Continue with `--cursor` and the same query. Require a successful body read for
  that MID. A reference or attempt leaves retrieval unknown. Acceptance and completion
  need separate evidence.
- **Find replies.** `message ls --direction incoming|outgoing` previews messages.
  For direct replies use `message ls --direction incoming --reply-to MID`. Keep Host,
  participant, direction and selector with `nextBeforeSequence`. Read each reply by MID.

For Channel context read the reminder's exact MID and field. Keep the continuation
(`message read --help`). Authors may be external. Check [connection](connection.md "amux:ref args code")
for the bound identity before authorized reactions. Connector markers track transport.
Report through the original channel.

[A2A communication contract](../shared/messaging/contract.md "amux:include")

## Inspect delivery and notification

- Page `message events --message-id MID --latest` for either participant's recent
  changes. Select broadcasts by original operation. Keep scope, incarnation and
  `throughSequence`. Pass `nextBeforeSequence` as `--before-sequence` for older events.
  When available, `senderRunId` and `recipientRunId` identify the original sending
  and targeted Runs. They do not identify a later notification or prove receipt.
- `message read --notification-id ID` selects a notice for the MID and recipient.
  A mismatch leaves the body readable. Journal times `preparedAt` and
  `resultRecordedAt` may be null. `submitted` confirms notice submission only.
  Queued `delivery.at` records queue time. Notice mode is separate from execution.
- Authenticated Agent participants on the original Host and trusted users or devices
  can notify one recipient about saved MIDs. The notice pins its current Run.
  On uncertainty keep the request and read `message notify inspect --host HOST
  --operation-id OP` for notice and input receipt. Absence leaves delivery unknown.
  Use `message delivery inspect` with the log ID for one diagnostic attempt.
- `inputOrigin` tracks membership of direct input on a message's original Run or
  prompt-key membership on a notice. Null is unknown. Membership proves neither
  dispatch, adoption nor acceptance. After processing a `message inbox check` batch,
  acknowledge its exact generation and reader Run. Read the original before replying.
  Report actual Dispatch source, reply and kind. `worker_done` awaits collection.

## Preserve the original input cut

Freeze the target's `inputEpoch` per new action. Use `--input-epoch` on send or notify,
JSON `recipientInputEpoch` for send, `inputEpoch` for notify and `recipientInputEpochs`
by SID for broadcast. Never-restored targets have no epoch. After recovery an old
or missing epoch retains Inbox storage without automatic notification. Reconcile
uncertain receipts with the frozen epoch, IDs and body. Only new authorized actions
take a fresh epoch.

`agent send --to-tab` accepts multiple Regions of one Session. Several Sessions
return `MESSAGE_TARGET_NOT_UNIQUE` and candidates. Broadcast freezes unique SIDs,
MIDs, operations and outcomes per recipient. Reconcile via `agent broadcast inspect`
with the original operation.

## Manage pending input

Only trusted users or devices edit, send, stop, archive or restore pending items.
`message pending stop` ends an active wait and preserves written input and the Run.
Check first-save `storageWait`, `preparationWait.state` or the accepted `inputWait`
stop receipt. Repeat Stop returns `changed:false` while retained. Missing item,
absent backoff or active submission refuses Stop.

During a native question or permission request, `disposition: unconfirmed` with
`message.delivery: not-submitted` stays queued. Answer on the original card or
terminal. `message.delivery: unconfirmed` leaves outcome unknown.
`AGENT_PROMPT_CONDITION_CHANGED` means this attempt wrote nothing. Check
`message pending ls` and the original conversation for earlier delivery.
`message pending archive --expected-text` preserves the record and delivery facts.
Desktop Move to draft adds text to the Session draft. Send replacements as new actions.
