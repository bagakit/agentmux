---
summary: "Original Inbox messages, reference notifications, input and dispatch reports"
roles: "Agents communicating across independent Sessions"
when: "Browse original A2A messages, inspect delivery, manage pending input or report through an original dispatch"
---

# message

<!-- amux:content -->
[A2A communication contract](../shared/messaging/contract.md "amux:include")

## Preserve the original input cut

For each new `agent send`, freeze the target Session's `inputEpoch` as
`--input-epoch` (`recipientInputEpoch` in JSON). A broadcast JSON request freezes
`recipientInputEpochs` by exact recipient SID. New `message notify` actions freeze
`--input-epoch` (`inputEpoch` in JSON) before their first possible input effect.
Retain the same epoch, IDs and content after an unknown reply; never read a new epoch
to refresh an old request. A never-restored target has no epoch. After storage
recovery, an absent or older message epoch keeps its original Inbox body and identity
without automatically notifying the Agent. Read the original MID or receipt; compose
an independent new action only when authorized. Native submission and business
acceptance remain separate facts.

## Read original messages and receipts

Core owns authenticated messages, ordered delivery, inbox generations and original
dispatch threads. Use message ls --direction incoming|outgoing for bounded original metadata
and body previews; message read --message-id ID retrieves one original body, without
creating a delivery batch or advancing ack. Keep nextBeforeSequence with the same Host,
participant and direction. To look up replies to your original outgoing message, use
`message ls --direction incoming --reply-to MID`. Keep that same MID with the page cursor.
This reads direct replies from the original peer and thread that have reached this Host.
Read a returned reply's full body by its own MID.
message read --operation-id retains original intake lookup.
Its derived inputOrigin is the exact direct input's original queue position, or null when
membership cannot be confirmed. It uses only frozen original Run facts, never the current Run;
reference-only Inbox messages have no direct input position. A notification's separate prompt-key
position belongs to message notify inspect. Missing membership does not remove
an authorized original body read or prove input dispatch, native adoption or task completion.
Add --notification-id ID to read that exact notification's metadata for the original MID
and recipient. An unassociated result keeps the original body and never substitutes the
latest notice. Notification mode is separate from the original message execution choice.
preparedAt and resultRecordedAt are original journal preparation and outcome-recording
times; null means that historical time was not recorded. submitted confirms notification
submission, never model adoption. queued delivery.at is not an Inbox-arrival timestamp.
message events reads the same original message/delivery/notification/dispatch changes from either side,
without opening bodies or consuming. Narrow by an original MID or broadcast operation when needed.
Use --latest for a bounded recent window. Preserve its exact scope, journal incarnation and
throughSequence when paging older with --before-sequence nextBeforeSequence; forward reads use
--after-sequence and nextAfterSequence. For new changes start after the prior throughSequence.
Returned events always keep original ascending order; another journal cannot inherit the old cursor.
Authenticated Agent participants and trusted users/devices may explicitly use message notify
for original MIDs in one durable recipient Session. The new notification freezes that Session's current Run once; historical envelope Runs
stay unchanged. After an unknown reply use message notify inspect --host ID --operation-id ID:
it reads the original notification and its own input receipt without preparing or sending.
The read also returns inputOrigin for exact recorded input membership (queueId, incarnation and
sequence), or null when that claim has no recorded membership. This is not the notification's
preparation position or proof of input dispatch, native adoption or task acceptance.
A null notification only means this read did not find the original notice, never permission to replay unknown input.
Managed Agents notify and inspect only references in which they are original participants,
at their authenticated Host; every selected MID must satisfy this same boundary.
These observations are not model adoption, task acceptance or business completion.
A Channel input may carry a short original request directly and refer to its longer retained
context, or refer to a long original body. Follow the exact MID and field named by the platform
reminder; use message read --help for the available bounded field reads and retain their
continuation unchanged. Do not fetch unrelated history or assume a reference contains the body.
Original external attribution remains external; a retained MID does not turn its author into an
Agent. Reading is not acknowledgement, task acceptance or proof that the original quote was
injected. For a reaction, discover this Session’s original bound identity through connection
--skill and choose any processing or result expression yourself within the task’s authorization.
A connector’s waiting or delivered marker is a transport fact, not your completion report.

Pending message edit, send, stop, archive and restore require a transport-authenticated user or
device; a managed Agent cannot operate a person's pending message. message pending stop ends
only this item's original wait. For a first-save backoff, inspect storageWait (waiting or
stopped). A preparation backoff uses preparationWait.state, and an accepted Core input uses
its inputWait stop receipt. Stop does not recall written input or stop the Agent. Repeating
the same Stop returns changed:false while its stopped facts remain available. With no active
backoff, a missing item or an item already being submitted, that stop is refused and the
message, Session and terminal are kept. While the Agent has a pending question or permission
request, pending send of a never-delivered item writes nothing and does not answer that request:
disposition is unconfirmed with message.delivery not-submitted, the item stays queued and is sent
after the request ends, so do not resend it. Only message.delivery unconfirmed means the outcome
is unknown. To answer the request now, return to its original card or terminal.
On AGENT_PROMPT_CONDITION_CHANGED this call wrote nothing, but that does not prove the original
message was never delivered. Check message pending ls and the original conversation first. To
leave Pending, message pending archive --expected-text keeps the original record; archiving
never recalls input. Then write a new message with ordinary agent send and new operation and
message identities; never reuse the old ones. Desktop Move to draft appends the text to the same
Session's draft and archives the item.

agent send --to-tab treats several Regions of one Session as one recipient; several different
Sessions return MESSAGE_TARGET_NOT_UNIQUE with their candidates, and no message is sent.

Use message inbox check only for explicit batch consumption, and read the exact original message or
dispatch before replying. Keep operationId, messageId, source message, thread and reply
identities. Pending drafts, queued input, delivery and business reports are different states.

Discover exact Session IDs before agent broadcast; one frozen explicit recipient set is sent
once per target through the same Inbox owner. Duplicates do not repeat sends; each target has its
own stable MID/operation and independent saved, not-applied or unconfirmed outcome. After unknown,
use agent broadcast inspect with the original operation instead of rerunning discovery or changing
IDs. Broadcast does not grant steer, cross-owner authority or task ownership.

Use agent send for a new authorized cross-Session Inbox message; message read/delivery inspect and
dispatch inspect/read reconcile the original exchange. Pending edit/send/stop/archive/restore
operate one retained pending item, not a new message. Inbox acknowledgement records reading
of its exact generation and reader Run; it does not report work or complete a Goal. Dispatch
report uses the actual source/reply and kind; worker_done is a report pending collection.
Unknown/partial input remains original and cannot be blindly resent with fresh identities.
