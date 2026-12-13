# @agentmux/message-engine

Delivery control for recoverable queues. This ESM package has no runtime dependencies. Use the pure decisions alone or connect your own persistence, scheduling and transport adapters. Each scheduler and transport attempt owns its own live state. Treat journal snapshots, commands and returned records as immutable. Scheduled jobs are mutable and process-local.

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

## Adapters

| API | Engine responsibility | Host responsibility |
| --- | --- | --- |
| `DeliveryJournal<W, H, E>` | Compare the saved generation and apply wait, stop, resume, dispatch or retry in one transaction. Return the original receipt on a duplicate stop. | Implement `PersistenceAdapter` with atomic commit, rollback, a clock and unique IDs. Supply a validated intake, typed diagnostics `W`, handoff `H` and optionally a richer entry `E`. |
| `RecipientScheduler<J>` | Serialize work per recipient, coalesce wakes, order priority jobs within barriers and revisit an active rejoin. | Implement `SchedulerAdapter` over a live recipient index. Start timers, signal cancellation and decide which failures warrant a new observation. |
| `TransportAttempt` | Give one submission a single opportunity to authorize the exact dispatch. Verify any retained gate and close the callback when submission ends. | Implement `TransportAdapter` for the selected carrier. Hold the writer lease through the durable claim, validate the plan, perform I/O and reconcile the actual ACK. |
| `canClaim`, `matchesClaim` | Match the physical key, original producer, generation and gate before accepting a predecessor. | Supply a `ClaimAdapter` with authoritative absence or refusal evidence. An unreadable claim must throw. |

The scheduler reads only jobs returned for the selected recipient. Mark a job requested before scheduling. A blocked storage retry fences later jobs until released. A parked target observation can remain unrequested without blocking its peers. A host failure handler should park, cancel or release the failed job. A second call to `schedule` during a drain joins its promise. Set `rejoinRequested` to repeat the active job once after a stale observation.

### Typical writer

```ts
import { DeliveryJournal, TransportAttempt, type WaitRef, type PersistenceAdapter } from '@agentmux/message-engine'

async function firstDelivery(
  store: PersistenceAdapter<string, string>,
  ref: WaitRef,
  carrier: {
    prepareUnderLease(): Promise<string>
    checkTargetAndClaim(plan: string): Promise<void>
    claimAndWriteOnce(gateId: string, plan: string): Promise<void>
  }
) {
  // The caller holds the original writer lease for this first delivery.
  const journal = new DeliveryJournal(store)
  const attempt = new TransportAttempt(ref, ref.key)
  return attempt.run({
    authorize: async (plan: string) => {
      const result = await journal.dispatch(ref, {
        prepare: async () => {
          await carrier.checkTargetAndClaim(plan)
          return { handoff: plan }
        }
      })
      return result.kind === 'authorized' ? result.link : null
    },
    submit: async authorize => {
      const plan = await carrier.prepareUnderLease()
      const link = await authorize(plan)
      if (link) await carrier.claimAndWriteOnce(link.gateId, plan)
      return link
    }
  })
}
```

The store invokes the transaction callback once, resolves after durable commit and rejects if durability is uncertain. Keep the transaction local. Do remote preparation outside it. A failed commit acknowledgement may follow a successful append. Reopen the journal before deciding what to do. A prepared handoff without a claim can continue only with the exact saved carrier and gate after a fresh lease and target check. An existing claim must be reconciled through its original owner.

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

A pure decision returns a proposal. The adapters provide the effect boundaries. Exactly-once physical delivery depends on the underlying writer and its idempotency protocol. The engine has no built-in database, clock, timers, credentials or transport driver.

## Development

Use Node.js 22 or newer and npm. Run `npm install`, `npm test`, and `npm run typecheck` in this directory. Tests exercise the adapters with fault injection, build a detached copy and install its tarball in an offline TypeScript consumer. The workspace build additionally records artifact identity when run in the AgentMux repository.

This package is private and unlicensed. Public distribution requires a license decision and a separate release review.
