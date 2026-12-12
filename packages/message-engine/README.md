# @agentmux/message-engine

Deterministic delivery decisions for a durable queue. This ESM package has no runtime dependencies. It works with a host-supplied journal, authorization checks and transport. Calls are pure and share no process state. Treat inputs and returned references as immutable.

## Example

```ts
import { decide, type Control } from '@agentmux/message-engine'

const control: Control = {
  state: 'enabled', at: 1,
  ref: {
    key: { kind: 'message', agentSessionId: 'inbox', expectedRun: { runId: 'r' }, messageId: 'm' },
    waitGeneration: 1
  }
}
const step = decide(control, { kind: 'dispatch', ref: control.ref, at: 2, gateId: 'g' })
if (step.kind === 'append') {
  // Commit step.control against the exact snapshot before allowing a writer.
}
```

## Host contract

1. Validate wire data, scope and the original content. Keep the original key and body together. Never recycle a message, attempt, gate or cancellation ID. A new Run requires independent evidence of continuity. A matching delivery binding only establishes structural identity.
2. Check live authority outside shared storage locks. Serialize updates per original key. Inside the transaction read the latest state and compare the full reference. Call `decide` with explicit time and IDs. Commit the returned control and any stop receipt atomically. A duplicate stop must resolve to the receipt for that same input, generation and operation. A stale request never adopts a newer generation.
3. A durable gate identifies a physical attempt. Recheck authority and target at the writer. Use a single writer, a durable claim and transport idempotency. After a crash or lost ACK, reconcile by the same key and gate. An unknown or partial write can be inspected. Only a verified whole refusal can produce a retry proof. The host supplies this proof from the authoritative claim under the original gate.
4. Replay adjacent records through `canAppend`. The host validates stored data and opaque waiting and handoff payloads. Use `orderReceipts` on validated snapshots from the same journal. For `same-attempt`, reconcile transport-specific evidence such as byte ranges and ACKs. Order distinct waiting diagnostics by the journal sequence when available. Clock time cannot establish causal order.

| Command | Allowed effect |
| --- | --- |
| `wait` | Refresh a reason while enabled. |
| `dispatch` | Freeze the gate and optional physical binding once. |
| `stop` | Stop an unclaimed wait or report the existing claim, final outcome or stale generation. |
| `resume` | An author can reopen a stopped wait. A recipient can only continue an enabled wait. |
| `retry` | Advance one generation with a fresh attempt and a matching refusal proof. |

A decision returns a proposal. It cannot confirm a database commit or guarantee exactly-once transport effects. No timers, I/O, message bodies, UI or provider code are required by the engine.

## Development

Use Node.js 22 or newer and npm. Run `npm install`, `npm test`, and `npm run typecheck` in this directory. Tests build a detached copy and install its tarball in an offline TypeScript consumer. The workspace build additionally records artifact identity when run in the AgentMux repository.

This package is private and unlicensed. Public distribution requires a license decision and a separate release review.
