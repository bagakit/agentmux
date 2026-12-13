import { decide, deliveryKey, sameInputKey, sameWait, type Control, type Decision, type InputKey, type StopOutcome, type WaitRef } from './control.js'

export type StopReceipt = { ref: WaitRef; cancelOperationId: string; outcome: StopOutcome; at: number }
type Read<T> = T | Promise<T>
type Entry<W, H> = { control: Control<W, H> }

/** Only valid inside the adapter's transaction. Reads return validated, detached snapshots. */
export interface JournalTransaction<W, H, E extends Entry<W, H> = Entry<W, H>> {
  read(key: InputKey): Read<E | undefined>
  readStop(ref: WaitRef, cancelOperationId: string): Read<StopReceipt | undefined>
  appendControl(control: Control<W, H>): Read<void>
  appendStop(receipt: StopReceipt): Read<void>
}

/** Serialize conflicting writers, roll back errors and resolve only after durable commit.
 * Never replay the callback on an ambiguous result. */
export interface PersistenceAdapter<W, H, E extends Entry<W, H> = Entry<W, H>> {
  transaction<T>(body: (tx: JournalTransaction<W, H, E>) => Promise<T>): Promise<T>
  now(): number
  newId(): string
}

export type DispatchLink = { ref: WaitRef; gateId: string; deliveryKey?: InputKey }
type Rejected = Extract<Decision<never, never>, { kind: 'rejected' }>
type Failure = Rejected | { kind: 'missing' }
type Updated = { kind: 'updated'; ref: WaitRef }

/** Persists control commands against an existing intake. No body, clock, database
 * or auth mechanism is assumed. Hooks run under the lock and must stay local. */
export class DeliveryJournal<W, H, E extends Entry<W, H> = Entry<W, H>> {
  constructor(private readonly store: PersistenceAdapter<W, H, E>) {}

  wait(ref: WaitRef, waiting: W, equals: (a: W | undefined, b: W) => boolean,
    accept?: (entry: E) => boolean): Promise<boolean> {
    return this.store.transaction(async tx => {
      const entry = await tx.read(ref.key)
      if (!entry || !sameWait(entry.control.ref, ref) || entry.control.state !== 'enabled' || (accept && !accept(entry))) return false
      if (equals(entry.control.waiting, waiting)) return true
      const change = decide(entry.control, { kind: 'wait', ref, waiting, at: this.store.now() })
      if (change.kind !== 'append') return false
      await tx.appendControl(change.control)
      return true
    })
  }

  stop(ref: WaitRef, cancelOperationId: string, facts: { settled: boolean; claimed: boolean }):
    Promise<Failure | { kind: 'conflict' } | { kind: 'receipt'; receipt: StopReceipt }> {
    return this.store.transaction(async tx => {
      const prior = await tx.readStop(ref, cancelOperationId)
      if (prior) return prior.cancelOperationId === cancelOperationId && sameWait(prior.ref, ref)
        ? { kind: 'receipt', receipt: prior } : { kind: 'conflict' }
      const entry = await tx.read(ref.key)
      if (!entry) return { kind: 'missing' }
      if (!sameInputKey(entry.control.ref.key, ref.key)) return { kind: 'conflict' }
      const at = this.store.now()
      const change = decide(entry.control, { kind: 'stop', ref, at, settled: facts.settled, claimed: facts.claimed })
      if (change.kind !== 'stop') return { kind: 'rejected', reason: 'invalid' }
      if (change.control) await tx.appendControl(change.control)
      const receipt = { ref, cancelOperationId, outcome: change.outcome, at }
      await tx.appendStop(receipt)
      return { kind: 'receipt', receipt }
    })
  }

  resume(ref: WaitRef, mode: 'author-reenable' | 'recipient-continue'): Promise<Failure | Updated | { kind: 'unchanged'; ref: WaitRef }> {
    return this.store.transaction(async tx => {
      const entry = await tx.read(ref.key)
      if (!entry) return { kind: 'missing' }
      const change = decide(entry.control, { kind: 'resume', mode, ref, at: this.store.now() })
      if (change.kind === 'unchanged') return { kind: 'unchanged', ref: entry.control.ref }
      if (change.kind === 'rejected') return change
      if (change.kind !== 'append') return { kind: 'rejected', reason: 'invalid' }
      await tx.appendControl(change.control)
      return { kind: 'updated', ref: change.control.ref }
    })
  }

  retry(ref: WaitRef, confirmNotApplied: (key: InputKey, gateId: string) => Promise<boolean>):
    Promise<Failure | Updated | { kind: 'unconfirmed' }> {
    return this.store.transaction(async tx => {
      const entry = await tx.read(ref.key)
      if (!entry) return { kind: 'missing' }
      const { control } = entry
      if (!sameWait(control.ref, ref) || control.state !== 'dispatch-authorized' || !control.gateId) return { kind: 'rejected', reason: 'stale' }
      const key = deliveryKey(control), gateId = control.gateId
      if (!await confirmNotApplied(key, gateId)) return { kind: 'unconfirmed' }
      const change = decide(control, { kind: 'retry', ref, at: this.store.now(), attemptId: this.store.newId(),
        proof: { key, gateId, outcome: 'not-applied' } })
      if (change.kind !== 'append') return { kind: 'rejected', reason: 'invalid' }
      await tx.appendControl(change.control)
      return { kind: 'updated', ref: change.control.ref }
    })
  }

  /** prepare must check the live lease, target, claim absence and any retained carrier.
   * A continuation can only return the original link, never append a second gate. */
  dispatch(ref: WaitRef, options: {
    continueGate?: boolean
    prepare(entry: E, continuing: boolean): Promise<{ deliveryKey?: InputKey; handoff?: H }>
  }): Promise<Failure | { kind: 'authorized'; link: DispatchLink }> {
    return this.store.transaction(async tx => {
      const entry = await tx.read(ref.key)
      if (!entry) return { kind: 'missing' }
      const { control } = entry
      if (!sameWait(control.ref, ref)) return { kind: 'rejected', reason: 'stale' }
      const continuing = control.state === 'dispatch-authorized' && options.continueGate === true &&
        control.handoff !== undefined && !!control.gateId
      if (!continuing && control.state !== 'enabled') return { kind: 'rejected', reason: control.state === 'dispatch-authorized' ? 'dispatched' : 'stopped' }
      if (options.continueGate && !continuing) return { kind: 'rejected', reason: 'stale' }
      const plan = await options.prepare(entry, continuing)
      const binding = continuing ? control.deliveryKey : plan.deliveryKey
      const physical = binding ?? (control.retry ? deliveryKey(control) : undefined)
      const target = physical ? { deliveryKey: physical } : {}
      if (continuing) return { kind: 'authorized', link: { ref, gateId: control.gateId!, ...target } }
      const gateId = this.store.newId()
      const change = decide(control, { kind: 'dispatch', ref, gateId, at: this.store.now(), ...target,
        ...(plan.handoff !== undefined ? { handoff: plan.handoff } : {}) })
      if (change.kind !== 'append') return { kind: 'rejected', reason: 'invalid' }
      await tx.appendControl(change.control)
      return { kind: 'authorized', link: { ref, gateId, ...target } }
    })
  }
}
