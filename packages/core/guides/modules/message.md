---
summary: "Original Inbox messages, reference notifications, input and dispatch reports"
roles: "Agents communicating across independent Sessions"
when: "Browse original A2A messages, inspect delivery, manage pending input or report through an original dispatch"
---

# message

<!-- amux:content -->
## Read original messages and receipts

- **Get an original body.** From a reference notification, run `amux message read --message-id MID`.
  In a batch, select the MIDs needed for your task and read them one at a time. Reuse a body you
  already read for the same MID. Read `result.message.envelope.body`. Managed Agents can read
  messages they sent or received at their original Host. Trusted users and devices select the
  exact Host. Use `--operation-id OP` to look up the original intake by operation.
- **Finish a batch while you are working.** After acting on ordinary Inbox references, promptly
  confirm just the MIDs you no longer need a reminder for. Do this before yielding the turn.
  If you handled A and C but still need B, make one call:
  `amux message inbox handled --message-id A --message-id C`.
  This leaves B and later arrivals pending. The CLI supplies your current Run and operation ID.
  Skip MIDs with `notification.handledAt` or a submitted automatic notice (`mode: idle`).
  A submitted manual notice (`mode: steer`) can overlap a pending automatic reminder.
  Include that MID in your batch if you have handled it.
  Leave previews, partial reads and unresolved items alone. Never clear the Inbox by default.
- **Check the receipt.** Inspect `result.items`. An `in-flight` or `submitted` notice may still arrive.
  Reuse what you already processed. Reading, replying and `message inbox ack` leave reminder eligibility
  unchanged. After a lost response, use `amux message inbox handled inspect --operation-id OP` with the
  original operation ID. Select up to 100 MIDs per call. Use `message inbox handled --help` for JSON input.
- **Check whether a recipient fetched it.** `MESSAGE_PARTICIPANT_MISMATCH` means the original
  message reader refused this caller. If you already have access to the recipient's conversation,
  search that exact Host and Session for the MID:
  `amux agent history --host HOST --session SID --source native --kind text --query MID`.
  Pass `nextCursor` as `--cursor` on the same query as needed. A successful body read result for
  that MID in the recipient's history shows retrieval. A reference, Inbox entry or attempted read
  alone is insufficient. Without a matching result, report retrieval as unknown. Task acceptance
  and completion have separate evidence.
- **Find a message or reply.** `message ls --direction incoming|outgoing` gives bounded previews.
  Find direct replies to an outgoing MID with `message ls --direction incoming --reply-to MID`.
  Keep the same Host, participant, direction and reply selector with `nextBeforeSequence`.
  Read a reply's full body by its own MID.

For Channel context, read the exact MID and field from the reminder. Use `message read --help`
for bounded field reads and keep the original continuation. The original author may be external.
Use [connection](connection.md "amux:ref args code") to find the bound identity for any authorized reaction. A connector's
waiting or delivered marker describes transport. Report your result through the original channel.

[A2A communication contract](../shared/messaging/contract.md "amux:include")

## Inspect delivery and notification

Use `message events --message-id MID --latest` for a bounded window of original changes from
either participant. For a broadcast, select its original operation. Keep the original scope,
incarnation and `throughSequence` while paging. Use `message events --help` for the cursor direction.

On `message read`, `--notification-id ID` selects that exact notification for the MID and recipient.
An unassociated ID leaves the original body readable. `preparedAt` and `resultRecordedAt` are
journal times, with null for missing history. `submitted` confirms notification submission.
`delivery.at` on a queued message is the queue time. Original execution and notice mode are separate.

An authorized participant at the original Host or a trusted user/device may notify existing MIDs
for one recipient Session. The new notice freezes its current Run once. After an unknown reply,
read `message notify inspect --host HOST --operation-id OP` for the original notice and input
receipt. A missing notice leaves the outcome unknown. Retain the request and operation ID.
Use `message delivery inspect` for a recorded diagnostic attempt with its original log ID.

`inputOrigin` on a message read describes recorded direct input membership on the original Run.
On a notification inspection it describes that notice's prompt-key membership. Null means
membership could not be confirmed. Input membership, dispatch, model adoption and task acceptance
are separate facts. Use `message inbox check` for explicit batch consumption and acknowledge the
exact generation and reader Run after processing. Read the original message or Dispatch before
replying. A Dispatch report uses the actual source, reply and kind. `worker_done` awaits collection.

## Preserve the original input cut

For each new action, freeze the target's `inputEpoch` on `agent send` (`--input-epoch`, or
`recipientInputEpoch` in JSON) or `message notify` (`--input-epoch`, or `inputEpoch` in JSON).
Broadcast JSON uses `recipientInputEpochs` by exact recipient SID. A never-restored target has
no epoch. After storage recovery, an absent or older epoch keeps the original message in Inbox
without automatic notification. After an unknown reply, reconcile the original MID or receipt
with the frozen epoch, IDs and content. A fresh epoch belongs to a new authorized action.

`agent send --to-tab` resolves multiple Regions of one Session to that recipient. Different
Sessions produce `MESSAGE_TARGET_NOT_UNIQUE` and the candidates. `agent broadcast` freezes a
deduplicated set of exact SIDs, with a stable MID, operation and outcome per recipient. After an
unknown broadcast, use `agent broadcast inspect` with its original operation.

## Manage pending input

Pending edit, send, stop, archive and restore require a trusted user or device. `message pending
stop` ends the item's active wait. Read `storageWait` for first-save backoff, `preparationWait.state`
for preparation, or the original `inputWait` stop receipt after Core accepts input. Repeating the
same Stop returns `changed:false` while its stopped facts remain. A missing item, absent backoff
or active submission refuses the stop. Written input and the active Run remain in place.

If a native question or permission is pending, an undelivered item with `disposition: unconfirmed`
and `message.delivery: not-submitted` stays queued until the request ends. Answer the request on its
original card or terminal. `message.delivery: unconfirmed` means the outcome is unknown.
On `AGENT_PROMPT_CONDITION_CHANGED` this attempt wrote nothing. Check `message pending ls` and the
original conversation for prior delivery. `message pending archive --expected-text` keeps the
original record and its delivery facts. Desktop Move to draft adds the text to that Session's draft.
If replacing an archived item, send the edited message as a new action with new identities.
