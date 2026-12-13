/** Destructive tests for disposable fixtures only. No test runner or database dependency. */
import { decide, deliveryKey, sameInputKey, sameWait, type Control, type KeyCodec, type WaitRef } from './control.js'
import { DeliveryJournal, type PersistenceAdapter } from './journal.js'
import { RecipientScheduler, type ScheduledJob, type SchedulerAdapter } from './scheduler.js'
import { TransportAttempt, type TransportAdapter } from './transport.js'

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error('Delivery adapter contract: ' + message)
}

/** Seed one fresh enabled input. Each open must provide independent access to
 * the same committed store, without reusing an engine instance or re-seeding. */
export async function verifyPersistence<K, W, H, E extends { control: Control<K, W, H> }>(fixture: {
  keys: KeyCodec<K>
  ref: WaitRef<K>
  waiting: W
  sameWaiting(a: W | undefined, b: W): boolean
  open(): PersistenceAdapter<K, W, H, E> | Promise<PersistenceAdapter<K, W, H, E>>
}): Promise<void> {
  const { keys, ref, waiting, sameWaiting } = fixture
  const first = await fixture.open(), operation = first.newId()
  let attempted = false, rejected = false, calls = 0
  try {
    await first.transaction(async tx => {
      calls++
      const entry = await tx.read(ref.key)
      check(entry && sameWait(keys, entry.control.ref, ref) && entry.control.state === 'enabled', 'fresh intake')
      check((await tx.occupied(ref.key)) === true, 'intake must reserve the physical slot')
      const at = first.now()
      const proposal = decide(keys, entry.control, { kind: 'stop', ref, at, settled: false, claimed: false })
      check(proposal.kind === 'stop' && proposal.control, 'stop proposal')
      await tx.appendControl(proposal.control)
      await tx.appendStop({ ref, at, cancelOperationId: operation, outcome: proposal.outcome })
      attempted = true
      throw new Error('Deliberate rollback')
    })
  } catch (error) {
    if (!attempted) throw error
    rejected = true
  }
  check(attempted && rejected && calls === 1, 'reject transaction without replay')
  const second = await fixture.open()
  await second.transaction(async tx => {
    check((await tx.read(ref.key))?.control.state === 'enabled' && !await tx.readStop(ref, operation), 'atomic rollback')
  })
  const a = new DeliveryJournal(keys, first), b = new DeliveryJournal(keys, second)
  check(await a.wait(ref, waiting, sameWaiting), 'persist waiting diagnostic')
  await second.transaction(async tx => check(sameWaiting((await tx.read(ref.key))?.control.waiting, waiting), 'read committed diagnostic'))
  const stopped = await a.stop(ref, operation, { settled: false, claimed: false })
  check(stopped.kind === 'receipt' && stopped.receipt.outcome === 'stopped-before-dispatch', 'durable stop')
  const reopened = new DeliveryJournal(keys, await fixture.open())
  const duplicate = await reopened.stop(ref, operation, { settled: true, claimed: true })
  check(duplicate.kind === 'receipt' && duplicate.receipt.at === stopped.receipt.at &&
    duplicate.receipt.outcome === stopped.receipt.outcome && sameWait(keys, duplicate.receipt.ref, ref), 'duplicate stop after reopen')
  const next = await b.resume(ref, 'author-reenable')
  check(next.kind === 'updated' && next.ref.waitGeneration === ref.waitGeneration + 1, 'resume exactly once')
  check(!await a.wait(ref, waiting, sameWaiting), 'reject stale generation')
  const plan = { prepare: async () => ({}) }
  const gates = await Promise.all([a.dispatch(next.ref, plan), b.dispatch(next.ref, plan)])
  const winner = gates.find(gate => gate.kind === 'authorized')
  check(winner && gates.filter(gate => gate.kind === 'rejected' && gate.reason === 'dispatched').length === 1, 'exclusive gate')
  let proofs = 0
  const confirm = async (key: K, gate: string) => {
    proofs++
    return sameInputKey(keys, key, ref.key) && gate === winner.link.gateId
  }
  const retries = await Promise.all([reopened.retry(next.ref, confirm), a.retry(next.ref, confirm)])
  const retry = retries.find(result => result.kind === 'updated')
  check(retry && proofs === 1 && retries.some(result => result.kind === 'rejected' && result.reason === 'stale'),
    'one successor for the exact predecessor')
  await (await fixture.open()).transaction(async tx => {
    const saved = await tx.read(ref.key)
    check(saved && saved.control.state === 'enabled' && sameWait(keys, saved.control.ref, retry.ref), 'pending retry after reopen')
    const pending = deliveryKey(keys, saved.control)
    check((await tx.occupied(pending)) === true && (await tx.occupied(pending, next.ref)) === true &&
      (await tx.occupied(pending, retry.ref)) === false, 'exclusive pending retry reservation')
  })
  const dispatch = await b.dispatch(retry.ref, plan)
  check(dispatch.kind === 'authorized' && dispatch.link.gateId !== winner.link.gateId, 'fresh gate')
  const target = deliveryKey(keys, dispatch.link)
  check(keys.parts(target).attemptId !== undefined, 'fresh physical key')
  await (await fixture.open()).transaction(async tx => {
    const saved = await tx.read(ref.key)
    check(saved && sameWait(keys, saved.control.ref, retry.ref) && saved.control.gateId === dispatch.link.gateId &&
      sameInputKey(keys, deliveryKey(keys, saved.control), target) && (await tx.occupied(target)) === true &&
      (await tx.occupied(target, retry.ref)) === true, 'atomic gate and binding after reopen')
  })
}

/** Tracked adapters supply two runnable negative controls. The replaced
 * object has the second job's business key but is no longer registered.
 * Count actual index probes or records examined, including misses. */
export type SchedulerIndexProbe<J extends ScheduledJob> = {
  otherRecipient: string
  foreign: J
  replaced: J
  visits(): number
  maxVisitsPerLookup?: number
}

function checkedIndex<J extends ScheduledJob>(
  host: SchedulerAdapter<J>, recipient: string, live: ReadonlySet<J>, probe?: SchedulerIndexProbe<J>
): SchedulerAdapter<J>['incremental'] {
  const index = host.incremental
  if (!index) {
    check(!probe, 'index probe requires a tracked adapter')
    return
  }
  check(probe, 'tracked adapter requires an index probe')
  const { otherRecipient, foreign, replaced, maxVisitsPerLookup: limit = 1 } = probe
  check(otherRecipient !== recipient && foreign !== replaced && new Set(host.jobs(otherRecipient)).has(foreign),
    'live foreign job on another recipient')
  for (const job of [foreign, replaced]) {
    check(!live.has(job) && job.requested && !job.active && !host.blocked(job) && !host.cancelled(job),
      'negative controls must be distinct, runnable nonmembers')
  }
  check(Number.isSafeInteger(limit) && limit > 0, 'finite positive lookup budget')
  const has = (id: string, job: J) => {
    const before = probe.visits()
    const member = index.has(id, job)
    const after = probe.visits()
    // A foreign recipient can be rejected before consulting the index.
    check(Number.isSafeInteger(before) && before >= 0 && Number.isSafeInteger(after) &&
      after - before >= (member ? 1 : 0) && after - before <= limit, 'member visits outside the lookup budget')
    return member
  }
  let dormant = false
  for (const job of live) {
    check(has(recipient, job) === true, 'index must recognize every live member')
    if (!job.requested) dormant = true
  }
  check(dormant, 'include an unrequested live member in the index probe')
  check(has(otherRecipient, foreign) === true, 'other recipient must recognize its own member')
  check(has(recipient, foreign) === false, 'reject foreign member')
  check(has(recipient, replaced) === false, 'reject replaced object')
  return { has }
}

/** Supply two requested jobs in order. The first must fail and be released by
 * failed(), the second must succeed. Tracked hosts must include at least
 * one unrequested live member and provide an index probe. */
export async function verifyScheduler<J extends ScheduledJob>(
  host: SchedulerAdapter<J>, recipient: string, probe?: SchedulerIndexProbe<NoInfer<J>>
): Promise<void> {
  const live = new Set<J>(), requested: J[] = []
  for (const job of host.jobs(recipient)) {
    if (host.cancelled(job)) continue
    live.add(job)
    if (job.requested) requested.push(job)
  }
  const [first, second] = requested
  check(first && second && first !== second && requested.length === 2, 'two requested jobs')
  const seen: J[] = [], failures: J[] = []
  let reported = 0, reconciled = false, joined: Promise<void> | undefined
  const index = checkedIndex(host, recipient, live, probe)
  const scheduler = new RecipientScheduler<J>({
    ...(index ? { incremental: index } : {}),
    jobs: id => { if (joined) reconciled = true; return host.jobs(id) },
    blocked: j => host.blocked(j), cancelled: j => host.cancelled(j),
    advance: async j => { seen.push(j); await host.advance(j) },
    failed: async (j, error) => {
      await host.failed(j, error)
      failures.push(j)
      joined = scheduler.schedule(recipient)
      throw new Error('Deliberate diagnostic failure')
    },
    report: (id, error) => { reported++; return host.report(id, error) }
  })
  if (index && probe) {
    for (const job of [probe.foreign, probe.replaced]) {
      await scheduler.schedule(recipient, job)
      check(!seen.length && job.requested && !job.active, 'nonmember consumed by a targeted wake')
    }
  }
  const pending = scheduler.schedule(recipient)
  await pending
  await scheduler.waitForIdle()
  check(failures.length === 1 && failures[0] === first, 'only the first job must fail and finish failure handling')
  check(joined === pending && reconciled && reported === 1 && seen.length === 2 && seen[0] === first && seen[1] === second &&
    !first.active && !second.active && !second.requested, 'joined wake after diagnostic failure')
}

/** Use a fresh disposable writer for every case. Count physical submissions,
 * not protocol frames. Refusal and unknown authorization must not reach it. */
export async function verifyTransport<K, Plan, Result>(fixture: {
  keys: KeyCodec<K>
  ref: WaitRef<K>
  key: K
  /** Supply settle when a writer can queue work beyond submit's return. */
  open(): { adapter: TransportAdapter<K, Plan, Result>; writes(): number; settle?(): Promise<void> }
}): Promise<void> {
  for (const mode of ['declined', 'unknown', 'authorized'] as const) {
    const sink = fixture.open()
    const { adapter } = sink
    const attempt = new TransportAttempt(fixture.keys, fixture.ref, fixture.key)
    let calls = 0, early = false
    try {
      await attempt.run<Plan, Result>({
        submit: authorize => adapter.submit(authorize),
        authorize: async plan => {
          calls++
          early = sink.writes() !== 0
          if (mode === 'declined') return null
          if (mode === 'unknown') throw new Error('Deliberate lost authorization')
          const link = await adapter.authorize(plan)
          if (sink.writes() !== 0) early = true
          return link
        }
      })
    } catch (error) {
      if (mode === 'authorized') throw error
    } finally {
      await sink.settle?.()
    }
    check(!early && calls === 1 && attempt.authorized === (mode === 'authorized') &&
      sink.writes() === (mode === 'authorized' ? 1 : 0), 'writer under ' + mode + ' authorization')
  }
}
