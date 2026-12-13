import { belongsTo, decide, deliveryKey, sameInputKey, sameWait, type Control, type Decision, type KeyCodec, type StopOutcome, type WaitRef } from './control.js'

export type StopReceipt<K> = { ref: WaitRef<K>; cancelOperationId: string; outcome: StopOutcome; at: number }
type Read<T> = T | Promise<T>
type Entry<K, W, H> = { control: Control<K, W, H> }

/** Only valid inside the adapter's transaction. Reads return validated, detached snapshots. */
export interface JournalTransaction<K, W, H, E extends Entry<K, W, H> = Entry<K, W, H>> {
  read(key: K): Read<E | undefined>
  /** True for any original or physical writer occupying this storage slot.
   * appendControl reserves a retry slot when issuing the successor. Exclude
   * only that pending reservation when the exact owner claims it at dispatch. */
  occupied(key: K, pending?: WaitRef<K>): Read<boolean>
  readStop(ref: WaitRef<K>, cancelOperationId: string): Read<StopReceipt<K> | undefined>
  appendControl(control: Control<K, W, H>): Read<void>
  appendStop(receipt: StopReceipt<K>): Read<void>
}

/** Serialize conflicting writers, roll back errors and resolve only after durable commit.
 * Never replay the callback on an ambiguous result. */
export interface PersistenceAdapter<K, W, H, E extends Entry<K, W, H> = Entry<K, W, H>> {
  transaction<T>(body: (tx: JournalTransaction<K, W, H, E>) => Promise<T>): Promise<T>
  now(): number
  newId(): string
}

export type DispatchLink<K> = { ref: WaitRef<K>; gateId: string; deliveryKey?: K }
type Rejected = Extract<Decision<never, never, never>, { kind: 'rejected' }>
type Failure = Rejected | { kind: 'missing' }
type Updated<K> = { kind: 'updated'; ref: WaitRef<K> }

/** Persists control commands against an existing intake. No body, clock, database
 * or auth mechanism is assumed. Hooks run under the lock and must stay local. */
export class DeliveryJournal<K, W, H, E extends Entry<K, W, H> = Entry<K, W, H>> {
  constructor(private readonly keys: KeyCodec<K>, private readonly store: PersistenceAdapter<K, W, H, E>) {}

  wait(ref: WaitRef<K>, waiting: W, equals: (a: W | undefined, b: W) => boolean,
    accept?: (entry: E) => boolean): Promise<boolean> {
    return this.store.transaction(async tx => {
      const entry = await tx.read(ref.key)
      if (!entry || !sameWait(this.keys, entry.control.ref, ref) || entry.control.state !== 'enabled' || (accept && !accept(entry))) return false
      if (equals(entry.control.waiting, waiting)) return true
      const change = decide(this.keys, entry.control, { kind: 'wait', ref, waiting, at: this.store.now() })
      if (change.kind !== 'append') return false
      await tx.appendControl(change.control)
      return true
    })
  }

  stop(ref: WaitRef<K>, cancelOperationId: string, facts: { settled: boolean; claimed: boolean }):
    Promise<Failure | { kind: 'conflict' } | { kind: 'receipt'; receipt: StopReceipt<K> }> {
    return this.store.transaction(async tx => {
      const prior = await tx.readStop(ref, cancelOperationId)
      if (prior) return prior.cancelOperationId === cancelOperationId && sameWait(this.keys, prior.ref, ref)
        ? { kind: 'receipt', receipt: prior } : { kind: 'conflict' }
      const entry = await tx.read(ref.key)
      if (!entry) return { kind: 'missing' }
      if (!sameInputKey(this.keys, entry.control.ref.key, ref.key)) return { kind: 'conflict' }
      const at = this.store.now()
      const change = decide(this.keys, entry.control, { kind: 'stop', ref, at, settled: facts.settled, claimed: facts.claimed })
      if (change.kind !== 'stop') return { kind: 'rejected', reason: 'invalid' }
      if (change.control) await tx.appendControl(change.control)
      const receipt = { ref, cancelOperationId, outcome: change.outcome, at }
      await tx.appendStop(receipt)
      return { kind: 'receipt', receipt }
    })
  }

  resume(ref: WaitRef<K>, mode: 'author-reenable' | 'recipient-continue'): Promise<Failure | Updated<K> | { kind: 'unchanged'; ref: WaitRef<K> }> {
    return this.store.transaction(async tx => {
      const entry = await tx.read(ref.key)
      if (!entry) return { kind: 'missing' }
      const change = decide(this.keys, entry.control, { kind: 'resume', mode, ref, at: this.store.now() })
      if (change.kind === 'unchanged') return { kind: 'unchanged', ref: entry.control.ref }
      if (change.kind === 'rejected') return change
      if (change.kind !== 'append') return { kind: 'rejected', reason: 'invalid' }
      await tx.appendControl(change.control)
      return { kind: 'updated', ref: change.control.ref }
    })
  }

  retry(ref: WaitRef<K>, confirmNotApplied: (key: K, gateId: string) => Promise<boolean>):
    Promise<Failure | Updated<K> | { kind: 'unconfirmed' }> {
    return this.store.transaction(async tx => {
      const entry = await tx.read(ref.key)
      if (!entry) return { kind: 'missing' }
      const { control } = entry
      if (!sameWait(this.keys, control.ref, ref) || control.state !== 'dispatch-authorized' || !control.gateId) return { kind: 'rejected', reason: 'stale' }
      const key = deliveryKey(this.keys, control), gateId = control.gateId
      if (await confirmNotApplied(key, gateId) !== true) return { kind: 'unconfirmed' }
      const change = decide(this.keys, control, { kind: 'retry', ref, at: this.store.now(), attemptId: this.store.newId(),
        proof: { key, gateId, outcome: 'not-applied' } })
      if (change.kind !== 'append') return { kind: 'rejected', reason: 'invalid' }
      const taken = await tx.occupied(deliveryKey(this.keys, change.control))
      if (typeof taken !== 'boolean') throw new TypeError('Physical slot occupancy is unknown')
      if (taken) return { kind: 'rejected', reason: 'invalid' }
      await tx.appendControl(change.control)
      return { kind: 'updated', ref: change.control.ref }
    })
  }

  /** Continuing a durable handoff requires the caller’s expected gate and
   * target, and a fresh affirmative check of the retained opaque carrier. */
  dispatch(ref: WaitRef<K>, options: {
    prepare(entry: E): Promise<{ deliveryKey?: K; handoff?: H }>
  } | {
    gateId: string
    key: K
    confirm(entry: E): Promise<boolean>
  }): Promise<Failure | { kind: 'occupied' } | { kind: 'authorized'; link: DispatchLink<K> }> {
    return this.store.transaction(async tx => {
      const entry = await tx.read(ref.key)
      if (!entry) return { kind: 'missing' }
      const { control } = entry
      if (!sameWait(this.keys, control.ref, ref)) return { kind: 'rejected', reason: 'stale' }
      if ('gateId' in options) {
        if (control.state !== 'dispatch-authorized' || control.handoff === undefined || !control.gateId ||
            control.gateId !== options.gateId || !sameInputKey(this.keys, deliveryKey(this.keys, control), options.key) ||
            !belongsTo(this.keys, ref.key, options.key) || await options.confirm(entry) !== true) {
          return { kind: 'rejected', reason: 'stale' }
        }
        const target = control.deliveryKey !== undefined || control.retry ? { deliveryKey: deliveryKey(this.keys, control) } : {}
        return { kind: 'authorized', link: { ref, gateId: control.gateId, ...target } }
      }
      if (control.state !== 'enabled') return { kind: 'rejected', reason: control.state === 'dispatch-authorized' ? 'dispatched' : 'stopped' }
      const plan = await options.prepare(entry)
      const physical = plan.deliveryKey ?? (control.retry ? deliveryKey(this.keys, control) : undefined)
      const target = physical !== undefined ? { deliveryKey: physical } : {}
      const gateId = this.store.newId()
      const change = decide(this.keys, control, { kind: 'dispatch', ref, gateId, at: this.store.now(), ...target,
        ...(plan.handoff !== undefined ? { handoff: plan.handoff } : {}) })
      if (change.kind !== 'append') return { kind: 'rejected', reason: 'invalid' }
      if (physical !== undefined) {
        const pending = control.retry && sameInputKey(this.keys, physical, deliveryKey(this.keys, control))
        const occupied = await tx.occupied(physical, pending ? ref : undefined)
        if (typeof occupied !== 'boolean') throw new TypeError('Physical slot occupancy is unknown')
        if (occupied) return { kind: 'occupied' }
      }
      await tx.appendControl(change.control)
      return { kind: 'authorized', link: { ref, gateId, ...target } }
    })
  }
}
