---
summary: "Civil-time arrangements, one-shot countdowns and original lifecycle"
roles: "Authorized scheduling operators"
when: "Inspect, create, update, pause, resume or cancel a scheduled task"
---

# schedule

<!-- amux:content -->
The scheduler owns schedule identity, timing, lifecycle and original run references.
Reading this module creates no schedule or periodic Loop.

## Read your own schedule

From an authenticated Agent, run `amux schedule list --self`. The JSON-RPC equivalent
is `schedule.list` with `{"self":true}`. An ordinary Agent gets its Agent-owned arrangements
through the confirmed current Session. When present, `agentScope` carries the Agent ID
and exact current execution address. Use the current Session after a handoff within the
same Agent. An earlier Session does not supply the current Agent scope. The confirmed Mote Main gets the original Mote's calendar, including
subscriptions and official care, through the same schedule owner as Calendar.

Read `selfScope.target` for the exact authenticated Session and `selfScope.mote`
for the selected Mote, when present. The Host uses observed role assignments and
reconfirms the selected role against its original settings without waiting for unrelated
Mote files. With no unique confirmed match, the result covers the Agent queried through its exact current Session.
`selfScope.issue` reports incomplete discovery or multiple matches. A single confirmed
match may still return its Mote calendar with an issue for incomplete discovery.

For a selected Mote, also check `moteScope.status`. Unconfirmed directories leave
explicitly assigned Mote work readable. Treat an empty list with a scope issue as an
incomplete observation and retry the same query.

On each self page, active arrangements come first by `nextCheckAt` (Unix milliseconds).
This is the original scheduler's next check. Read it with `status` and the last delivery when checking an
upcoming input. Use `loopId` as `scheduleId` for `amux schedule inspect --data -`.
Occurrence history has its own read and authority below.

For an explicit scope, pass one selector to `amux schedule list --data -`:

- `{target:{hostId,agentSessionId,providerId,workspacePath}}` for the Agent at its confirmed current Session, including legacy direct arrangements at that exact address
- `{mote: target}` for an original Mote preference address
- `{scope:{hostId,workspacePath}}` for an execution directory

With no selector the command reads visible arrangements on the connected Host.
By default a page includes up to 64 arrangements, including stopped ones. Supply an optional
`limit` from 1 to 128. If the result includes `nextCursor`, send the same selector
and that value as `cursor` in the next JSON request. An Agent continuing `--self`
uses `{self:true,cursor:...}`. Repeat until `nextCursor` is absent. The cursor
traverses saved identities at the start of the reading, while each page reports
their current facts. A scope change rejects continuation. Restart the original
query to read the new scope.
`createdByAgent` records who saved an arrangement, independently of its destination.
The field can be absent on historical or user-authored work. These reads change no
schedule and grant no control authority. The SDK schedule-calendar projection
estimates occurrences in a finite visible window. Original inputs and delivery receipts
come from the scheduler and input owners.

## Edit one planned occurrence

Use `amux schedule occurrence edit --data -` with the current `scheduleId` and
`expectedRevision`, a new `operationId`, and `originalAt` in Unix milliseconds.
For a moved occurrence keep using its original rule time. Set `change` to
`{kind:"move",at}`, `{kind:"skip"}`, or `{kind:"restore"}`. The Host saves the
exception with the original arrangement. Future dates stay computed from its rule.
When confirmation is lost, retain the exact request and inspect its operation ID.
The receipt identifies that original edit even after another edit or a restart.
An exact retry returns it with the current arrangement.

## Discover and subscribe

Use `schedule catalog` to read official and configured external definitions on the connected Host. The
`category` field describes purpose (`general`, `agentmux`, or `scenario`). The `source` field records origin.
Use `schedule subscribe --data FILE|-` with the complete returned definition reference
and a new operationId. For Mote work supply `mote: {target, thread?}`, where target is the
original Mote preference address. The default `reuse` keeps one Thread for this rule.
Choose `shared` to use the same Mote’s Automation Thread with other schedules and hooks.
The shared Session can see earlier inputs in that Thread. Use a dedicated Thread when
prompts need separate histories. Each rule retains its own receipts in `schedule history`.
Choose `per-occurrence` to open a fresh Thread each time. The original Host selects the
Executor when due. The same Mote destination works with schedule create.
For a direct Session supply the complete Agent target. Before either `create` or
`subscribe`, read `agent input epoch --host HOST` on the original execution Host.
For Mote work use the Host of the original Mote resource. Include the returned
`inputEpoch` at the top level unless the value is confirmed null. Keep that value
or absence and the same operation ID on retries, even when the Thread changes.
After storage recovery inspect the original operation. New work requires a separate
arrangement with a new operation ID and the current input epoch.

Optional `timing` overrides the definition's
default with a repeating `{calendar}` or `{everyMs}`. Save holds the definition version and
digest. The schedule already contains its input and original identity. Inspect by the original
operation after an unknown save. Use the saved schedule's original pause, resume and cancel.

A Host operator can add trusted resources to `schedule-plugins.json` beside the Host configuration
file. Each entry is a local inline plugin `{id,version,schedules}` or a remote `{url}`. For example:

```json
[{ "url": "https://github.com/ORG/REPO/releases/latest/download/schedule-plugins.json" }]
```

Publish the remote resource as a UTF-8 JSON array of inline plugins. Each schedule declares
`{id,title,description,defaultTiming,prompt,category?,version?,preview?}`. External definitions without a category
appear under Scenarios. Give each external plugin its own unique ID. The Host loads
`agentmux.builtins` from the `@agentmux/official-schedules` package. The plugin version is the default definition version.
A schedule can declare its own version and advance it independently when its task changes. The manifest contributes descriptions, recurring timing and prompts for the existing
scheduler. The Host accepts explicit HTTPS addresses and HTTPS redirects, with up to 4 MiB per
resource. The release asset can be retrieved without a GitHub credential.

The Host loads configured sources for catalog discovery. Open the Schedule catalog or run
`schedule catalog` to refresh them immediately. Before admitting a new subscription or input,
the Host observes changes in the original configuration and refreshes external source facts
when needed. A failed read reports the affected entry and retains its last confirmed catalog
copy across a Host restart. Remove a resource by removing its entry from the configuration.

A schedule may supply `preview: {calendar?, image?}`. The calendar is rendered from the
effective saved recurring rule or the offered default. An image is an inline
`data:image/png;base64,` resource up to 48 KiB including its prefix and up to 512 × 512 pixels.
Use `calendar: true` with an image to display both, or `calendar: false` for image-only.
The renderer falls back to the rule when the image is absent or invalid. Preview metadata
does not change the definition digest or its authorization.

The bundled entry with
`management: "mote-heartbeat"` leads to the original Mote's quick preferences.
Read [the presence guide](../actions/mote-presence.md "amux:ref code") to inspect them.
This system entry represents that Mote's standing arrangement and can be managed there.
Its controls use the original Mote and schedule receipts.

A subscription retains its complete original definition reference and input. Preparing a new
Thread or handing a scheduled input to Core requires that exact definition. A confirmed
removal stops new work for the original subscription. Already accepted input remains
readable under its original Run, along with its occurrence history. Restore the exact
definition and resume the original schedule to allow future work.

## Save and inspect an arrangement

Create within the user's authorization and original target. A finite own-task check can
support already-authorized work. Recurring greetings, external actions and a background
reflection loop need their own authorization.

Use schedule create --data <FILE|-> with the exact target {hostId,agentSessionId,providerId,
workspacePath}, original prompt and operationId. For every new Agent-created schedule,
provide a meaningful public title in the user's language. Use the requested public name
or write a short action and subject from the public goal, such as “Review release risks”.
Supply it once as `displayTitle` in JSON or `--display-title "Review release risks"`.
Use one line of 1–80 Unicode code points after trimming. Avoid IDs, numbering and generic
labels like “Schedule”. Never derive a title from the private prompt. When the subject
is private, use a neutral action such as “Review pending work”. Respect a request to
omit a title. On retries keep the original title or its absence exactly as submitted.

Choose exactly one timing form:
- calendar: an explicit civil-time once/daily/weekly/monthly/yearly rule with its timezone and policies.
- afterMs: a positive safe integer in milliseconds, for example 90000 for 90 seconds or 300000 for
  five minutes. This is a one-shot countdown, not a recurring interval. It cannot enable checkIn.
- everyMs: a whole number of minutes in milliseconds, at least 60000, for recurring messages.
  The first due time anchors the cadence; older missed occurrences collapse to the latest eligible one.
  An occupied or unready Agent retains its due occurrence; an unknown receipt keeps the original operation.
  It cannot enable checkIn.

Calendar common fields are `{kind,timezone,time,policies:{gap:"skip",fold:"earlier"|"later",monthEnd:"clamp",overdue:"latest"}}`.
Use an IANA timezone and HH:mm clock. `once` requires `date` (YYYY-MM-DD), `daily` has no extra
field, `weekly` requires `weekday` (1 Monday through 7 Sunday), `monthly` requires `day` (1–31),
and `yearly` requires `month` (1–12) and `day` (1–31). Each action's `--help` includes its own
complete input and parser-checked example. `schedule inspect` takes exactly one `{scheduleId}`
or `{operationId}`. Pause/resume/cancel take `{scheduleId,expectedRevision,operationId}`.
Read list/inspect for the current positive revision. The returned `schedule.loopId` is the
`scheduleId` selector, not the original `creationOperationId` or mutation `operationId`. The
`creationRequestDigest` identifies the original create request. The last mutation
reports its operation and phase in `lastMutation`. Use original operation inspection
when the available schedule fields do not confirm settlement.

## Personal timeline

Choose the official `personal-trajectory` entry from the connected Host catalog.
It runs daily by default. Choose timing at creation and pause or resume the original arrangement as needed. Subscribe only on request, with the exact direct
`target` of the current private Main. Use `schedule list --self` there to check
`selfScope.target` and the confirmed `selfScope.mote`. A Mote Thread has its own
audience and cannot use the Main's grants. The arrangement gives no new access.

Each occurrence considers newly available versions in the Home's active
[Context subscriptions](context.md "amux:ref"). This includes older messages
added within an authorized archive range. Newly shared subscriptions start from
their own beginning. The `personal-trajectory` stream belongs to each subscription.
Running a second copy for the same Home shares those positions. Unrelated
review activity does not advance them. Only acknowledge pages after the exact
occurrence's result has been saved durably. A missed acknowledgement can
lead to a repeated page. Reconcile it by original evidence and retry from the
confirmed position. Only the person can share another source or historical range.

An authorized user or device and the original reporting Session can read the
saved result. Revoking a grant or changing the Main leaves existing reports in
place. Recheck grants and the audience before saving. Record only de-identified
activity and minimal references to the evidence. Keep original messages and
personal identifiers out of the result.

- `amux schedule timeline` reads the personal observation journal for an authorized user or device. Use `--data -` with `{"from":"START_DAY","to":"END_DAY","limit":20}` for inclusive journal days. Replace START_DAY and END_DAY with the requested dates in YYYY-MM-DD format. Supply `scheduleId` to select one arrangement. A reporting Agent must specify its own direct subscription and still be the current private Main. Continue with the same filters and `nextCursor` as `cursor`. Refresh from the first page for later backfills.
- The journal groups structured observations, inferences, corrections and withdrawals by original event day. Each entry retains its report's `publishedAt`, occurrence `reference` and zero-based `index`. Pass the reference to `schedule result read` for the original report. Earlier summaries without observations remain in the original schedule history. Later revocation of source access does not delete saved reports or journal entries.
- Only the original reporting Run of the direct official arrangement may include `observations` in a summary. Use 1–32 items, each with a valid `day`, `kind` (observation, inference, correction or withdrawal), third-person `text` (up to 1024 UTF-16 units), and 1–16 `sources` from the summary. Keep raw conversations and identifiers out. Acknowledge covered scan receipts only after confirmation of the original saved report.

## Read occurrences and results

A user or device can use `amux schedule history --data <FILE|->` at the original
schedule Host to read retained input receipts. The authorized Mote Main can also read
occurrences of its own Mote work. Use
`{scheduleId,from,to,limit?,cursor?}` with inclusive from and exclusive to in Unix
milliseconds. Continue with the same window and returned nextCursor. Read `coverage` to interpret a page.

- `recorded-inputs` covers direct Session inputs and internal Mote Thread inputs.
  Each row in `entries` carries its occurrence time, original Run, delivery, native
  outcome and any available input excerpt. Thread rows also carry `agentSessionId` and `threadId`.
- `recorded-publications` covers published Mote assignments. Each row in `publications`
  identifies its `occurrenceAt`, `operationId`, `conversationId` and `messageId`.
- `unconfirmed` marks incomplete observation. Retain any available receipts and retry the original window.

History never starts or redelivers an input.
For a calendar overview supply `bucketStarts` with the ascending UTC start of each visible
period, beginning at `from` (up to 168 starts across 43 days). For recorded inputs, each page counts up to 256
original input records by bucket, delivery and native state. It returns nonempty buckets
with counts, first/last occurrence times and the shared short original input label, if any. Follow the original cursor with the same
boundaries and add the counts across pages. A partial or unconfirmed read cannot certify
a total. Published assignments return `publicationBuckets` in one page with the count
and first and last occurrence of each nonempty period. Read the original period
without `bucketStarts` for individual receipts.

Use `amux schedule result read --data FILE|-` to read the attributed business report for
one occurrence. The request is `{scheduleId,occurrenceAt,inputOperationId}`. For a history
row, use its `operationId` as `inputOperationId`. A null record confirms that no report was
found at that address.

The original reporting Agent can use `amux schedule result publish --data FILE|-` with
`{reference,result}`. The `reference` contains the same three fields. When inspecting the
Agent's current original input, read `input.reference.futureIntent.occurrenceAt` and use
`input.reference.inputKey.attemptId` when present or `submissionId` otherwise. The Host
checks the authenticated Agent and Run against the original accepted input. Use leaf help for
summary, method-candidate and no-candidate formats. Read the same report after an unknown
save. The original Run can retry the identical immutable body and confirm the saved receipt
even if input history is temporarily unavailable. A saved report preserves its
attribution and source references. Native completion, candidate adoption and independent
validation need their own evidence.

## Migrate an original arrangement to its Thread

Use `schedule migrate --data FILE|-` with `scheduleId`, `expectedRevision`, and a new
`operationId`. Choose its confirmed original `mote` or `space` target. Optional
`prompt` revises future content in the same audited transaction. This keeps the
same arrangement and time rule, existing pause or terminal state, exact original
inputs and their native sources. The new Thread first attempts to continue the
original Session. A confirmed unavailable original Session permits a successor in
the saved Thread. An unresolved input or write holds the affected arrangement
at its original operation. Inspect by the same operation ID before retrying.

Use the original authenticated user/device or the confirmed governing Mote Main
for a Mote migration. An ordinary Space migration requires its authenticated
user/device. The original history query continues across the migration boundary,
retaining both journals' separate evidence. New ordinary local Space schedules
from the Host use the confirmed execution Space's persistent Thread.

After migration, `schedule.lastInputRef` still addresses the last direct input.
Only inspecting that exact direct operation returns its `result.input`. For a
pending Thread occurrence, read `pendingCompletion.operationId` and `lastDecision`.
`pendingCompletion.threadInput` holds the original Core input key saved before
submission. Use that exact key for `agent input inspect`, even after a Run or
Session change. Saving the key alone does not confirm delivery. A null value
marks preparation without a reserved key. An absent field or a missing Thread
record cannot prove that a previous attempt was never submitted.
A history row may still be absent. In a Thread row, `operationId` identifies
the input and `runId` names the delivery Run.

If the receipt is missing or the input can still proceed, the scheduler waits.
It can check the latest eligible independent occurrence only after Core confirms
the original dispatch was bound to a Run the same Session has retired, with no
active delivery or resumable handoff. The earlier delivery stays `unconfirmed`
in history until its own receipt resolves. Never replay it.

## Manage future occurrences

Read amux schedule create --help for the complete current schema. The first creation of the original
operation fixes nextCheckAt as its absolute deadline. Repeating the same operationId, restarting the owner
or pausing and resuming keeps that deadline. Pause suspends delivery, not time; resuming an overdue
countdown processes the original occurrence. One confirmed input delivery ends a countdown.
The original Host owns scheduling independently of Desktop windows. Its serving process and
the target Runtime must remain available; sleep or offline delivery is not promised. Closing
Desktop does not transfer that responsibility to a window or confirm delivery. Busy Agents,
user input and permission waits can defer a due occurrence while the arrangement stays active.
An input already handed to Core keeps its original input key and receipt. Use the schedule's
own pause, resume or cancel command to change its lifecycle.

After unconfirmed creation, inspect the original operation. Repeating its unchanged request
can finish a still-preparing creation. A confirmed creation returns the current original
schedule without rewriting the Core input intent. Later explicit pause and cancel operations
remain effective when an earlier create completes or is retried.
An updated interval keeps its original creation identity. For an older revised record whose
creation parameters cannot be confirmed, inspect by the original `operationId`.
An already confirmed pause, resume or cancel can return its current matching arrangement
without rewriting the Core input intent. If the arrangement has since changed, inspect it
before issuing a new control operation.

## Update an arrangement safely

Use `amux schedule update --data - [--scope single|future|all]`. Supply
`{scheduleId,expectedRevision,operationId,prompt}`. Choose scope once, on the command
line or in JSON. The original authenticated user or device can change a plain
direct or ordinary Thread prompt. Inspect the arrangement before editing.
A prompt update replaces the entire body for the selected occurrences. Preserve
the instructions you intend to keep. Editing the message leaves the public Automation
title unchanged. The local user can [rename the whole rule](automation.md "amux:ref code").
For a specific time, include `originalAt` even if it is currently the next slot.

- `single` (default) changes just the next scheduled occurrence. To select another,
  include its `originalAt` in Unix milliseconds. A move keeps its original identity.
  An expired, skipped or claimed target cannot silently redirect to a later slot.
- `future` starts today. With `originalAt`, it starts on that occurrence’s day in
  the schedule timezone (UTC for intervals).
- `all` changes the remaining series, without an occurrence selector.

In `schedule history`, a confirmed completed turn has `execution: "executed"`.
A failed or interrupted turn or confirmed non-delivery has `execution: "failed"`.
When a terminal result is unavailable, inspect delivery and nativeResult on the
same read-only entry. A missing receipt does not establish failure.

Only future work changes. Single edits take precedence over either series edit.
The latest applicable edit at the same priority wins. Inspect `selection` on the
original operation in `threadPromptRevisions` or `guidanceAdoptions`. The creation
body stays in `schedule.prompt`. Check original inputs in `schedule history`.
Retry an unconfirmed save with the same request and operationId. A confirmed
edit stays readable after cancellation or migration without resubmitting work.
A prepared definition may wait for the original claimed input to settle.

Changing `everyMs` instead of `prompt` requires explicit `future` or `all` and
keeps the current deadline, any claimed input and pause state. Use
`schedule occurrence edit` for a single move. Managed work and subscriptions
retain their original configuration authority.

Inspect the current help for supported triggers and complete input. Pause/resume/cancel
change the exact schedule; they do not stop unrelated healthy Agents or accept its results.
Creation/activation, a timer firing, input delivery and completed business work are separate.
lastTickAt is the last recorded check, not necessarily the latest identical busy observation;
lastTickId identifies the last claimed tick, whose durability may be unconfirmed, and is not an
identity for read-only checks.
Paused records may include `pause.reason` and the paired `pause.episodeId`/`pause.pausedAt`.
These are original scheduler facts: `manual` means an explicit pause mutation, not proof
of a human actor. Source changes, disabled settings, preparation, ended execution and
unconfirmed input or persistence have distinct typed reasons. Missing legacy fields
remain unknown; never derive pause onset from lastTickAt or classify it from lastDecision.
Keep a reminder's original schedule, episode and pending input even if the current Main
or a later pause has changed. Inspect that original input before considering recovery;
reading or dismissing a reminder does not resume the schedule or resend unknown input.
Inspect original schedule facts after an unknown result rather than making a duplicate.
Unavailable scheduler observations retain original schedules, Sessions and requests; report
the failed read and the same-owner recovery action. Goal supervision does not itself authorize
installing a recurring patrol, new task ledger or automatic resend.
