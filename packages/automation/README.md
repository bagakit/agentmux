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
}, request)
```

An empty page with unavailable coverage leaves the source unknown. Copy
`nextCursor` into the same query to continue. A row describes a rule and its
last observed occurrence. The next eligible time cannot guarantee delivery.
Use `automationRuleKey(ref)` for comparisons and keep the original typed
`ref` and opaque `basis` for operations. The execution destination can differ
from the Host that owns the rule.

## Responsibilities

- Core checks the original local user's authority on its Unix connection.
  The Host reads original rules, rechecks authority and revisions, and
  commits the outcome with the original mutation. The API and CLI guide
  ships with Core under `amux automation --skill`.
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
