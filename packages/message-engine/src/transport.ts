import { deliveryKey, belongsTo, sameInputKey, sameWait, type Control, type KeyCodec, type WaitRef } from './control.js'
import type { DispatchLink } from './journal.js'

/** Transport evidence is bound to both the logical dispatch and the physical writer. */
export type Claim<K> = { inputKey?: K; inputDispatch?: DispatchLink<K> }

export function matchesClaim<K>(keys: KeyCodec<K>, ref: WaitRef<K>, gateId: string, key: K, claim: Claim<K> | undefined): boolean {
  const link = claim?.inputDispatch
  return belongsTo(keys, ref.key, key) && !!gateId && !!link && link.gateId === gateId && sameWait(keys, link.ref, ref) &&
    sameInputKey(keys, deliveryKey(keys, link), key) && sameInputKey(keys, claim.inputKey, key)
}

export interface ClaimAdapter<K, Record> {
  /** null means confirmed absence. Throw for failed reads. */
  inspect(key: K): Promise<Record | null>
  claim(record: Record): Claim<K> | undefined
  whollyRefused(record: Record): boolean
}

/** Check under the host's claim lease and journal transaction. A new physical
 * identity must exclude the original claim or prove an exact whole refusal. */
export async function canClaim<K, Record>(keys: KeyCodec<K>, control: Control<K>, key: K, adapter: ClaimAdapter<K, Record>): Promise<boolean> {
  if (control.state === 'stopped-before-dispatch' || keys.parts(key).attemptId !== control.retry?.attemptId ||
      !belongsTo(keys, control.ref.key, key) ||
      control.state === 'dispatch-authorized' && !sameInputKey(keys, key, deliveryKey(keys, control))) return false
  if (await adapter.inspect(key) !== null) return false
  const { retry } = control
  if (!retry) return sameInputKey(keys, key, control.ref.key) || await adapter.inspect(control.ref.key) === null
  const prior = await adapter.inspect(retry.previousKey)
  if (prior === null || !matchesClaim(keys, { key: control.ref.key, waitGeneration: retry.previousWaitGeneration },
    retry.previousGateId, retry.previousKey, adapter.claim(prior))) return false
  const refused = adapter.whollyRefused(prior)
  if (typeof refused !== 'boolean') throw new TypeError('Whole refusal of the previous claim is unknown')
  return refused
}

export type Authorize<K, Plan> = (plan: Plan) => Promise<DispatchLink<K> | null>
export interface TransportAdapter<K, Plan, Result> {
  /** Hold the host lease and await any authorization before settling submit.
   * A new claim requires the returned exact link. */
  submit(authorize: Authorize<K, Plan>): Promise<Result>
  /** Resolve only after durable authorization. null denotes a lost gate. */
  authorize: Authorize<K, Plan>
}

/** One live submission. The transport owns the claim, writer and ACK protocol.
 * Never infer a refusal from a thrown error or a lost acknowledgement. */
export class TransportAttempt<K> {
  private phase: 'idle' | 'preparing' | 'authorizing' | 'declined' | 'authorized' = 'idle'
  constructor(private readonly keys: KeyCodec<K>, private readonly ref: WaitRef<K>, private readonly key: K, private readonly retainedGate?: string) {}

  get authorized(): boolean { return this.phase === 'authorized' }
  get declined(): boolean { return this.phase === 'declined' }

  async run<Plan, Result>(adapter: TransportAdapter<K, Plan, Result>): Promise<Result> {
    if (this.phase !== 'idle') throw new Error('Transport attempt already started')
    if (!belongsTo(this.keys, this.ref.key, this.key)) throw new Error('Transport target does not match the original producer')
    this.phase = 'preparing'
    let closed = false, pending = false
    const authorize: Authorize<K, Plan> = async plan => {
      if (closed || this.phase !== 'preparing') throw new Error('Transport authorization is no longer available')
      this.phase = 'authorizing'
      pending = true
      try {
        const link = await adapter.authorize(plan)
        if (closed) throw new Error('Transport authorization arrived after submission closed')
        if (link === null) { this.phase = 'declined'; return null }
        if (!link || typeof link.gateId !== 'string' || !link.gateId || !sameWait(this.keys, link.ref, this.ref) ||
            !sameInputKey(this.keys, deliveryKey(this.keys, link), this.key) ||
            this.retainedGate !== undefined && this.retainedGate !== link.gateId) {
          throw new Error('Transport authorization does not match the active attempt')
        }
        this.phase = 'authorized'
        return link
      } finally { pending = false }
    }
    try {
      const result = await adapter.submit(plan => {
        const request = authorize(plan)
        // An adapter can abandon the promise when its lease fails. Observe a
        // late rejection here, but return the original rejection to its owner.
        void request.catch(() => {})
        return request
      })
      if (pending) throw new Error('Transport submission finished before authorization settled')
      return result
    } finally { closed = true }
  }
}
