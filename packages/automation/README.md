# @agentmux/automation

The root ES module defines the shared inventory and batch protocol for AgentMux.
It can validate messages in a client without starting a scheduler or opening a store.

```ts
import { parseAutomationParams, parseAutomationResult } from '@agentmux/automation'

const request = parseAutomationParams('automation.list', {
  scope: { kind: 'agent', id: 'agent-1' }, view: 'upcoming', limit: 20
})
const page = parseAutomationResult('automation.list', {
  asOf: Date.now(), rows: [], coverage: [{ source: 'timing', state: 'unavailable' }]
}, request, 'local')
```

An empty page with unavailable coverage leaves the source unknown. Copy
`nextCursor` into the same query to continue. A row describes a rule and its
last observed occurrence. The next eligible time cannot guarantee delivery.
For a team calendar, include an optional `window` with `from` (inclusive)
and `to` (exclusive) in UTC milliseconds, at most 50 days apart. Keep this
window when following a cursor. The owner projects only schedules on the
returned page. An empty `occurrences` array means no occurrence in range.
A missing array on a schedule means its calendar is unavailable. Check
coverage and remaining pages before interpreting totals. A `next-due`
entry with `forecastBlocked` is not a confirmed future plan. A paused
schedule with `inputUnconfirmed` keeps the original deadline available
for receipt inspection. For direct and group `assignment` rows the target
is the coordinating Mote. Only a matching `publishedAt` confirms publication
to the conversation. It says nothing about member delivery. A compact
`repeat.count` includes its first occurrence. Read `originalAt` for moved
entries. The directory never includes the private instruction.

Use `automationRuleKey(ref)` for comparisons and keep the original typed
`ref` and opaque `basis` for operations. The execution destination can differ
from the Host that owns the rule. Pass the original owner as the fourth
argument to `parseAutomationResult` at each transport boundary. A list,
preview or receipt from another owner cannot settle the request.
Rows with `issue` set to `invalid-time` or `preparation-unconfirmed` need
attention even without a first occurrence. Never infer an execution time
from the issue.

For a calendar window, `view: 'attention'` also includes a schedule paused
for unconfirmed input, even before the first tick. The Host checks that
fact before pagination and projects only the returned page. Consumers
using an older validator may reject an attention page if that flag alone
qualifies a row. Until both ends are updated, page through `view: 'all'`
with the same window and include rows with `inputUnconfirmed` when
filtering locally. Without a window, the existing rule-only query does
not supply this calendar flag.

For an Agent's schedule or continuous progress rule, `agentSessionId` records
the saved address. `currentAgentSessionId`, when present, is the owning Host's
confirmed Session for that Agent on this page. Use it to locate controls and
recheck the original Agent and rule before changing anything. Keep the saved
address for history. A missing binding leaves the current Session unconfirmed.

For a Mote query set `scope.kind` to `mote` and copy `scope.id` from the
original Host's opaque `homeRef`. A client that already knows an authorized
Home can compare `automationHomeRef(home.target.spaceId)` from
`@agentmux/core/continuous-progress-scheduler`. Directory-backed Space IDs
contain private paths. Keep them out of inventory requests and responses.

## Progress checks and public names

Pass `includeCheckPause: true` to `automation.list` to request the recorded
pause cause for a progress or legacy rule. Keep the same projection with the
cursor. In this projection, a paused Goal with an unresolved initial input
can carry `inputUnconfirmed` independently of the schedule window. A saved
`checkPause` explains the pause, even if a later receipt has arrived.
Input or persistence checks, changed sources and ended execution belong in
attention. Reaching the next check time alone says nothing about task success.
Older owners can still list rules without this projection.

Use the original local user and a separate selection per Host. Only rules
advertising `naming` support the following methods. Each takes `{items}` with
1–100 distinct references. Keep `ref`, `basis` and the current `expectedTitle`
on each item. The Host returns the same ordered selection.

- `automation.naming.preview` reads public suggestions. A ready row may need
  a user-supplied purpose. Existing manual, creation and subscription titles
  stay protected. An undoable row provides the current default and the original
  application ID.
- `automation.naming.apply` adds a public `title` and distinct `operationId`
  to each explicitly chosen ready row. An unchanged default stays dynamic.
- `automation.naming.undo` adds the preview's `appliedOperationId` and
  `defaultTitle` plus a fresh `operationId`. Removing an override restores
  dynamic naming. A later manual edit, even to the same text, wins.

Write results are per item. After a lost reply retry the exact item with the
same operation ID. A later conflict requires another review. The read-only
preview recovers the currently reversible items after reopening the workspace.
See the [CLI guide](../core/guides/modules/automation.md) for the public flow.

## Responsibilities

- Core checks the original local user's authority on its Unix connection.
  The Host reads original rules, rechecks authority and revisions, and
  commits the outcome with the original mutation. The API and CLI guide
  ships with Core under `amux automation --skill`.
- Use the current `automation.list` title for display and search. For an
  untitled manual rule the Host uses the public execution Agent name,
  task type and a per-target number, for example `发布助手的LOOP任务-01`.
  Older untitled Agent-created calendar entries use their civil schedule.
  Without a verified name the public timing rule remains readable.
  A partial `agent-names` coverage entry means a name lookup failed and
  search results may be incomplete. Refresh before relying on an empty result.
  Explicit titles and subscriptions take precedence. Defaults preserve the
  original creation payload and do not require a database rewrite.
- For rows with `rename` in `actions`, call `automation.rename` with the
  original `ref`, `basis`, current `title` as `expectedTitle`, a new public
  `title` and a unique `operationId`. Use `normalizeAutomationTitle` for
  single-line names of 1–80 Unicode code points. All dates share the name.
  A saved progress title follows its original loop through a handoff.
  Select the new recipient's rule before editing it again.
  A conflict requires fresh review. Retry an unknown outcome with the same
  input and operation ID. The creation record and the schedule stay intact.
- `automation.batch.preview` describes the effect on each selected item.
  Select at most 100 distinct items on one Host. `pause` affects future
  triggers. `resume-schedule` excludes resumptions that may immediately
  send input. Keep the confirmed subset and each distinct operation ID
  when calling `automation.batch.apply`.
- If a response is lost, inspect the original batch on the same Host with
  `automation.batch.inspect`. Check each item separately. A null receipt
  provides no evidence about submission and never authorizes a retry.

## Host runtime

Import `@agentmux/automation/runtime` only in the runtime owner.
`AutomationRuntime` coordinates a single wake-up and per-target queues from
`@agentmux/cadence`. Cancel pending turns on shutdown and pass the original
abort signal to dispatch. `selectAutomationPage` takes a monotonic source
position and holds one page even for chronological queries.
`AutomationPlans` keeps at most 32 ready selections for up to two minutes.
These previews carry no execution authority. Durable rules, timers' source
state, and committed receipts stay with their original owners.

The runtime rechecks each pending turn immediately before invoking it. A source
can cancel or replace a peer in the same tick. A failed source reports its
error independently of other turns. Host adapters pass validated requests
to the runtime and evaluate current authority at the point of mutation.
Progress and event delivery to the same explicit Agent share a queue.
For Agent-scoped inventory, the scheduler indexes time rules by Agent across
execution Hosts. Event queries still page through subscription grants and
check the rules. They read receipts only for matching rules.

## Verification

Run these from the workspace root with the workspace dependencies available.

| Command | Evidence |
| --- | --- |
| `pnpm --filter @agentmux/automation verify` | Builds Cadence, typechecks source and isolated tests, exercises the protocol and runtime, builds both exports and runs a Node consumer against them. |
| `pnpm --filter @agentmux/automation verify:integration` | Builds dependencies and typechecks the shared CLI, Core and Host integration tests against one set of source contracts. Also checks Desktop production types. Tests the Core authority boundary, original Host, native SQLite recovery, isolated Unix socket, shared UI, Desktop bridge and editors. |
| `node scripts/verify-quality-gates.mjs --run packages/automation:catalog` | Records source visits, rows returned and elapsed time, bound to the module revision and Git commit. |

The package suite injects clocks, cancellation, failure and concurrent
destinations. It tests collisions, mismatched identities, lost authority,
expiry, subset integrity, duplicate operations and cross-page ties. Natural
order stops at the first qualifying lookahead. Chronological order scans once
and retains at most one page plus one candidate. The built consumer reports
seven warmed rounds of reverse-ordered input and preview churn, including
retained heap after collection. The integration fixtures provide their own
targets, temporary stores and servers. They require no user automation.
