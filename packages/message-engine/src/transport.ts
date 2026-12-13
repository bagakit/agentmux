import { deliveryKey, isDeliveryBinding, sameInputKey, sameWait, type Control, type InputKey, type WaitRef } from './control.js'
import type { DispatchLink } from './journal.js'

/** Transport evidence is bound to both the logical dispatch and the physical writer. */
export type Claim = { inputKey?: InputKey; inputDispatch?: DispatchLink }

export function matchesClaim(ref: WaitRef, gateId: string, key: InputKey, claim: Claim | undefined): boolean {
  const link = claim?.inputDispatch
  return !!gateId && !!link && link.gateId === gateId && sameWait(link.ref, ref) &&
    sameInputKey(deliveryKey(link), key) && sameInputKey(claim.inputKey, key)
}

export interface ClaimAdapter<Record> {
  /** null means confirmed absence. Throw for failed reads. */
  inspect(key: InputKey): Promise<Record | null>
  claim(record: Record): Claim | undefined
  whollyRefused(record: Record): boolean
}

/** Check under the host's claim lease and journal transaction. A new physical
 * identity must exclude the original claim or prove an exact whole refusal. */
export async function canClaim<Record>(control: Control, key: InputKey, adapter: ClaimAdapter<Record>): Promise<boolean> {
  if (control.state === 'stopped-before-dispatch' || key.attemptId !== control.retry?.attemptId ||
      !(sameInputKey(key, control.ref.key) || isDeliveryBinding(control.ref.key, key)) ||
      control.state === 'dispatch-authorized' && !sameInputKey(key, deliveryKey(control))) return false
  if (await adapter.inspect(key) !== null) return false
  const { retry } = control
  if (!retry) return sameInputKey(key, control.ref.key) || await adapter.inspect(control.ref.key) === null
  const prior = await adapter.inspect(retry.previousKey)
  return prior !== null && matchesClaim({ key: control.ref.key, waitGeneration: retry.previousWaitGeneration },
    retry.previousGateId, retry.previousKey, adapter.claim(prior)) && adapter.whollyRefused(prior)
}

export type Authorize<Plan> = (plan: Plan) => Promise<DispatchLink | null>
export interface TransportAdapter<Plan, Result> {
  /** Prepare under the host lease. A new claim requires the returned exact link. */
  submit(authorize: Authorize<Plan>): Promise<Result>
  /** Resolve only after durable authorization. null denotes a lost gate. */
  authorize: Authorize<Plan>
}

/** One live submission. The transport owns the claim, writer and ACK protocol.
 * Never infer a refusal from a thrown error or a lost acknowledgement. */
export class TransportAttempt {
  private phase: 'idle' | 'preparing' | 'authorizing' | 'declined' | 'authorized' = 'idle'
  constructor(private readonly ref: WaitRef, private readonly key: InputKey, private readonly retainedGate?: string) {}

  get authorized(): boolean { return this.phase === 'authorized' }
  get declined(): boolean { return this.phase === 'declined' }

  async run<Plan, Result>(adapter: TransportAdapter<Plan, Result>): Promise<Result> {
    if (this.phase !== 'idle') throw new Error('Transport attempt already started')
    this.phase = 'preparing'
    let closed = false
    try {
      return await adapter.submit(async plan => {
        if (closed || this.phase !== 'preparing') throw new Error('Transport authorization is no longer available')
        this.phase = 'authorizing'
        const link = await adapter.authorize(plan)
        if (!link) { this.phase = 'declined'; return null }
        if (closed || !link.gateId || !sameWait(link.ref, this.ref) || !sameInputKey(deliveryKey(link), this.key) ||
            this.retainedGate !== undefined && this.retainedGate !== link.gateId) {
          throw new Error('Transport authorization does not match the active attempt')
        }
        this.phase = 'authorized'
        return link
      })
    } finally { closed = true }
  }
}
