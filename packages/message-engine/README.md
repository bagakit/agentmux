# @agentmux/message-engine

A TypeScript delivery state machine for recoverable queues. The ESM runtime has no package dependencies. It supplies deterministic control decisions, receipt ordering, a transactional journal, a per-recipient scheduler and a single-use transport attempt.

The host owns intake, durable storage, permissions, clocks, identifiers, leases and physical effects. A lost acknowledgment is an unknown outcome. Reconcile it through the original writer. Exactly-once effects require the writer's own idempotency protocol.

## Model an application key

The engine never reads fields of an application key. Keep the original body and original key together. A delivery can select another target with independent continuity evidence. A retry preserves the logical producer and allocates a fresh physical attempt.

```ts
import { decide, type Control, type KeyCodec } from '@agentmux/message-engine'

type Order = { shop: string; order: number; destination: string; delivery?: string }
const keys: KeyCodec<Order> = {
  parts: k => ({
    scope: k.shop, producer: 'sales', id: String(k.order), target: k.destination,
    ...(k.delivery === undefined ? {} : { attemptId: k.delivery })
  }),
  withAttempt: (key, delivery) => ({ ...key, delivery })
}

const current: Control<Order> = {
  state: 'enabled', at: 1,
  ref: { key: { shop: 'shop', order: 42, destination: 'depot' }, waitGeneration: 1 }
}
const proposal = decide(keys, current, {
  kind: 'dispatch', ref: current.ref, at: 2, gateId: 'gate-1'
})
```

A proposal has no effect until committed under serialization. Keep snapshots, keys and commands immutable. Map keys deterministically. Include every part of the logical owner in scope, producer and id. The original has no attempt id. The codec must preserve the original target when creating an attempt. Never recycle operation, gate, cancellation or attempt identifiers.

## Public API

| Entry | Responsibility |
| --- | --- |
| `decide`, `canAppend` | Propose a command against the latest validated state. Verify adjacent journal steps on append and replay. |
| `sameInputKey`, `sameWait`, `belongsTo`, `isDeliveryBinding`, `deliveryKey` | Compare full identities and generations, check structural ownership, resolve the physical key. |
| `DeliveryJournal<K,W,H,E>` | Run wait, stop, resume, dispatch and retry against an existing intake. The host supplies key K, waiting diagnostic W, handoff H and optionally a richer entry E. |
| `RecipientScheduler<J>` | Serialize each recipient, preserve barriers, coalesce wakes, consume active rejoin requests and expose `waitForIdle()` for live work. |
| `TransportAttempt<K>`, `matchesClaim`, `canClaim` | Check producer, scope, logical identity, target, attempt, generation and gate. Authorize a submission at most once. |
| `orderReceipts` | Compare host-projected evidence. Map outcomes to waiting, stopped, delivered, not-applied or unknown. Use an opaque outcome label to distinguish incompatible terminal results. |
| `@agentmux/message-engine/conformance` | Exercise disposable storage, scheduler and transport fixtures with portable assertions. |

## Persistence

A `PersistenceAdapter` provides `now`, `newId` and `transaction`. Serialize conflicting transactions, invoke each callback exactly once and reject failed or ambiguous commits. Inside the callback, return validated detached snapshots. Run local checks under the lock. Do remote preparation before entering the transaction.

| Operation | Storage contract |
| --- | --- |
| `read` | Resolve the exact original key. Reject a collision with another producer. |
| `occupied` | Return a boolean for the writer's full uniqueness domain, including intake, pending retries and historical attempts. With the optional second argument, exclude only a pending reservation of this exact original and generation at this key. |
| `appendControl` | Reserve the physical slot in the transaction that issues a retry. Keep it across stop and update its generation on resume. At dispatch, atomically replace the reservation with the actual binding. Preserve historical bindings. |
| `readStop`, `appendStop` | Address the exact original, generation and cancellation id. Commit the receipt with the control change. A duplicate resolves to its original outcome. |

A retry can remain enabled without a gate across a restart. During that interval, a new intake must not take its attempt id. The reservation grants no write permission. If the target changes, check the new slot without an exemption. When upgrading an adapter, reconstruct pending reservations from the latest durable controls and reconcile any existing collisions before allowing a write. Run `verifyPersistence` after the migration. Type checking alone cannot tell whether an adapter honors the optional argument.

Do not infer global uniqueness from logical key equality. For example, two producers may be distinct but share one writer's operation namespace. An unavailable store must throw. After a lost commit acknowledgment reopen the same store and inspect the original record before taking further action.

## Writer contract

```ts
import { DeliveryJournal, TransportAttempt, type KeyCodec, type PersistenceAdapter, type WaitRef } from '@agentmux/message-engine'

async function send<K>(
  keys: KeyCodec<K>, store: PersistenceAdapter<K, string, string>, ref: WaitRef<K>,
  carrier: {
    prepareUnderLease(): Promise<string>
    checkTargetAndClaim(plan: string): Promise<void>
    claimAndWriteOnce(gateId: string, plan: string): Promise<void>
  }
) {
  const journal = new DeliveryJournal(keys, store)
  // First delivery only. The host holds the writer lease through durable claim.
  return new TransportAttempt(keys, ref, ref.key).run<string, void>({
    authorize: async plan => {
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
    }
  })
}
```

An adapter calling `authorize` must await it under the writer lease before settling `submit`. Returning while authorization is pending fails the attempt. A late grant or refusal cannot change the closed attempt. The transaction may still have committed. Reconcile it by the original reference before continuing.

Continue a prepared, unclaimed handoff with `dispatch(ref, { gateId, key, confirm })`. Pass the retained gate to the transport attempt as well. Confirm the exact saved carrier, current authorization, target, writer lease and claim absence. Continuation cannot replace the gate or plan. A claimed effect requires reconciliation by its owner. Only a proven whole refusal of the exact previous attempt permits `retry`. A partial, unreadable or unknown effect cannot justify replay. Only literal `true` confirms a whole refusal for `retry`. A malformed occupancy or refusal result in the claim path throws so the host can reconcile and retry the check. Only `null` from transport authorization means a confirmed decline. Missing authorization remains unknown. A recipient can continue an enabled wait. Reopening a stopped wait requires author authority.

## Scheduling and observations

The adapter indexes stable, live job objects by recipient. Mark a job requested before scheduling. A blocked storage retry fences later jobs. Priority moves only within an unprotected segment. A parked target can stay unrequested without blocking peers. A second schedule joins the running drain. Equal sequence numbers use the initial enumeration order, then the order of registration.

When both classes are runnable before the earliest fence, at most eight consecutive priority advances precede an ordinary turn. A priority rejoin counts again. An ordinary advance, a fence or a priority advance without competition resets this count.

Each class runs in rounds. Its first selection closes that round. Waiting peers keep their turn in sequence order. New requests and reentries join the next round, including a wake received during `advance`. Rebuilding a snapshot preserves the round of waiting members. Stable objects retain their original tie order even across a failed read.

When the earliest protected input or retained handoff becomes runnable, the scheduler closes admission to its prefix in both classes. Jobs already waiting ahead of it can each take a turn. A reentry cannot extend that prefix. With ordinary A, protected F and ordinary B already waiting, a rejoining A yields the order A, F, B, A. Every selection still checks the earliest fence. A fence that remains protected and requested continues to guard its tail.

A blocked storage location always stops later work. Earlier jobs can still advance. If the adapter parks a failed attempt on storage, the first recheck of that same object retains its barrier even against newly arrived priority work. The host must check whether the original handoff committed. Releasing a barrier never confirms a write.

These are selection opportunities within a live drain. They require callbacks to settle, notifications to converge and the same fence to remain runnable. A blocked store, an endlessly reasserted handoff or a non-returning adapter can still delay the tail. There is no wall-clock deadline. A process restart needs a fresh authoritative enumeration and reconstruction of barriers from durable records.

- Use `schedule(recipient)` to read the current list. Repeated calls during a drain coalesce into one reconciliation when the current batch empties or reaches a barrier.
- Use `schedule(recipient, job)` for each change that must affect the **next** selection. This includes insertion, removal, reordering, changes to a barrier and wakes of sleeping jobs. Mark a removed job cancelled before notifying. The scheduler rechecks the active job after it finishes. A changed object unknown to a basic adapter requires a snapshot to establish membership.
- For a fully tracked host provide `incremental.has(recipient, job)`, a synchronous check against the exact live object. Start empty or seed existing work once with `schedule(recipient)`. Notify all changes, including cancellations while idle. A targeted wake then updates only the affected jobs, even across idle periods. A blocked queue retains the barrier and pending work. Return a boolean. An exception or unknown membership fails that drain and requires a fresh snapshot on the next wake. Only explicit absence removes a live candidate from consideration.

The host can notify changes synchronously during a read. Report actual changes only. A callback running within a drain must never await its own pending promise or `waitForIdle()`. A terminal read failure releases selection ownership before calling `report`, so the host can explicitly schedule recovery after repairing its index. The failed caller still receives the original error. `waitForIdle()` waits for live recovery work and pending reports before propagating an observed failure. It does not fire timers or retry a broken adapter automatically.

A host migrating from bare wakes must send the changed object for changes to order or membership during a drain. A bare wake alone cannot reveal an inserted barrier before the batch boundary. Keep authorization and effect checks in the writer.

```ts
const scheduler = new RecipientScheduler({
  ...adapter,
  incremental: { has: (recipient, job) => live.get(recipient)?.has(job) === true }
})
// After registering a job in the live set, request it and notify the scheduler.
job.requested = true
await scheduler.schedule(recipient, job)
```

The scheduler keeps a balanced sequence index per class and one for fences. Each subtree records its oldest waiting turn. A prefix lookup follows one search path, so earlier work can rejoin without moving older jobs behind a barrier. With constant-time host checks, one targeted update or selection costs O(log n) for n eligible jobs. Scheduling a whole batch costs O(n log n) plus the initial list read. A targeted wake does not enumerate unrelated sleepers in tracked mode. The source tests count membership visits, host probes and [index rank reads](test/round-index.node-test.mjs) separately from delivery work.

A tracked host must check the recipient and the exact object in an authoritative index with bounded work per query. A key match alone can accept a replaced object. An array search inside `incremental.has` can visit every sleeper even with zero calls to `jobs()`. The engine cannot infer either property from a boolean or independently reconstruct ownership. Use basic mode when complete change notifications or indexed checks are unavailable. That mode may need snapshots on independent wakes and new admissions.

Use `requestRejoin(job)` during an active observation. When the probe fails, check `hasRejoin(job)` before retiring the observer or parking a timer. Preserve the request for one fresh pass. Cancel on explicit stop, revoked authority or replacement. Use `clearRejoin` when changing generations. The scheduler never persists credentials or transfers requests to replacement jobs. A failure handler must park, cancel or release its job. An accepted rejoin survives a failed membership read or a parked storage timer. A wake for another recipient cannot release this recipient's barrier. If a timer can expire entirely inside `failed` before the scheduler sees the block, keep the job's `backgroundOrder` set to `protected` through its first storage recheck. Restore its normal order afterwards. The scheduler cannot infer a storage interruption from an arbitrary exception. Diagnostic failures do not drop joined work. A failed diagnostic sink rejects the drain after eligible work completes. Parked timers are outside `waitForIdle()`.

Order receipts only for validated snapshots of one original. Different explicit journal instances conflict. Sequence numbers order control updates only. For `same-attempt`, reconcile the writer evidence and observer lifetime separately. A process-local observer change can occur at an unchanged durable position. Wall time cannot establish causal order.

## Adapter conformance

Import the checks from `@agentmux/message-engine/conformance`. Each returns a promise and throws on a failed invariant. Use **disposable fixtures only**. The suite writes controls, forces rollback, races writers and simulates a lost authorization.

- `verifyPersistence({ keys, ref, waiting, sameWaiting, open })` needs a fresh enabled intake. Each open returns independent access to the same store. The check covers rollback of both records, read-after-commit, duplicate stop after reopen, stale generation, competing gates, racing retries, exclusive pending reservations and recovery of a retry binding.
- `verifyScheduler(adapter, recipient)` needs two live requested jobs in order. Fail and release the first, allow the second to succeed and record diagnostics. The check injects another failure after the wake joins and verifies the final reconciliation. Tracked adapters require the third argument below.
- `verifyTransport({ keys, ref, key, open })` needs a fresh adapter and physical write counter per case. The check samples writes before and after authorization and after submission. Use a simulated sink. Return an additional `settle(): Promise<void>` alongside `adapter` and `writes` when the sink can defer work. It must finish queued writes before resolving. The suite cannot see effects outside the measured sink or after the fixture reports completion.

### Checking a tracked scheduler

Pass a `SchedulerIndexProbe<J>` from the conformance entry point. Include at least one unrequested live member on the tested recipient. Put a storage barrier after the two requested jobs if the host supports one. Keep the foreign job live on another recipient. Replace an old object with the second job under the same application key. Both negative controls must still look runnable so that cancellation cannot mask an incorrect membership check. Use a disposable index and a simulated writer.

```ts
await verifyScheduler(adapter, recipient, {
  otherRecipient, foreign, replaced,
  visits: () => membershipVisits,
  maxVisitsPerLookup: 1
})
```

Increment the cumulative counter at each actual index access or record examined inside `has`, including a miss. Count a scan of 100 rows as 100 visits. A hit must record work. A wrong recipient can be rejected before touching the index. The default limit is one visit. Set a fixed larger budget if the adapter uses multiple indexes. The suite checks all live members, including sleeping jobs, and both negative cases, then sends targeted wakes and checks that neither nonmember was consumed. It measures every lookup during the drain as well.

Run the same fixture with increasing numbers of unrelated sleepers, keeping the wake count and budget fixed. Check completed work and `jobs()` enumeration separately. Repeat behind a storage barrier and on release. Include a deliberately scanning adapter and check that it fails. The host supplies the business key, workload and instrumentation. A passing sample cannot detect an unreported scan or prove worst-case behavior. Production scheduling performs no diagnostic scan or budget check.

The [SQLite scheduler](test/external-adapter.node-test.mjs) compares indexed access with a forced scan of the same table and invalidates real statements during recovery. It counts candidate rows, excluding initial seeding. These counts do not measure B-tree pages or elapsed time. The [file-backed journal](test/external-journal.node-test.mjs) closes SQLite after each transaction, loses acknowledgments after commit and checks the actual number of deliveries. The [process test](test/external-crash.node-test.mjs) kills an isolated child immediately before and after both commits. The [storage test](test/external-disk.node-test.mjs) limits SQLite pages, enables read-only queries and holds a competing write lock on a temporary database. After reopening, both fixtures verify the original identity, payload and actual delivery count on an append-only sink without duplicate suppression.

These source fixtures use the public API. They exercise SQLite transaction recovery on a local filesystem. They cannot establish power-loss durability or atomicity for a separate remote writer. Repeat the same faults against the actual adapter and writer, including an uncertain remote acknowledgment. Measure effects independently of the adapter's return value.

In the source checkout, see [executable fixtures](test/adapters.node-test.mjs) and the [independent TypeScript consumer](test/standalone.node-test.mjs). The tarball contains compiled modules, declarations and this README. Run fixture scripts from the source tree.

## Development and release status

The SQLite fixtures use `node:sqlite` and its user-defined functions. Use Node.js 24 for development. Run `npm install`, `npm test` and `npm run typecheck`. The package tests pack clean sources, extract and run a strict TypeScript consumer, and separately exercise offline installation over a previously built source tree. The workspace additionally attests its local build when the verifier is present.

The pre-release API now requires a key codec, explicit storage occupancy and exact continuation evidence. Applications map their domain outcomes at the boundary. The package is private and marked `UNLICENSED`. Before a public release, confirm rights and the distribution license, package name and publishing access. Define supported runtimes, API migration rules and a standalone release process. No publication is configured here.
