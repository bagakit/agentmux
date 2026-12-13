import { deliveryKey, followsGate, sameInputKey, sameRetry, sameWait, type Control, type KeyCodec, type WaitRef } from './control.js'

export type ReceiptFacts<K> = {
  key: K
  ref: WaitRef<K>
  control: Control<K>
  controlPosition?: { queueId: string; incarnation: string; sequence: number }
  persistence: 'confirmed' | 'observed'
  status: 'waiting' | 'stopped' | 'delivered' | 'not-applied' | 'unknown'
  /** Distinguish mutually exclusive delivery outcomes without interpreting their protocols. */
  outcome?: string
  claimed: boolean
  effectObserved: boolean
}

function isSettled(status: ReceiptFacts<unknown>['status']): boolean {
  return status === 'delivered' || status === 'not-applied'
}

/** Compare validated snapshots. The host must reconcile transport evidence for
 * 'same-attempt'. A confirmation of durability cannot erase a known gate or claim. */
export function orderReceipts<K>(keys: KeyCodec<K>, prior: ReceiptFacts<K>, next: ReceiptFacts<K>): 'stale' | 'retain' | 'advance' | 'conflict' | 'same-attempt' {
  const a = prior.control, b = next.control
  const before = a.ref.waitGeneration, after = b.ref.waitGeneration
  if (!sameInputKey(keys, prior.key, next.key) || !sameInputKey(keys, prior.key, a.ref.key) || !sameInputKey(keys, next.key, b.ref.key) ||
      !sameWait(keys, prior.ref, a.ref) || !sameWait(keys, next.ref, b.ref)) return 'conflict'
  const left = prior.controlPosition, right = next.controlPosition
  if (left && right && (left.queueId !== right.queueId || left.incarnation !== right.incarnation)) return 'conflict'
  if (before > after) return 'stale'
  if (before < after) {
    // Readers may miss whole generations. Match the exact predecessor when present.
    const retry = b.retry
    if (a.state === 'dispatch-authorized' && next.persistence === 'confirmed' && retry &&
        (prior.status === 'not-applied' || prior.status === 'unknown' && !prior.effectObserved) &&
        retry.previousWaitGeneration < after && (retry.previousWaitGeneration > before || followsGate(keys, a, retry))) return 'advance'
    return prior.claimed || a.state === 'dispatch-authorized' || isSettled(prior.status) ? 'conflict' : 'advance'
  }
  if (!sameRetry(keys, a.retry, b.retry) || a.state === 'dispatch-authorized' && b.state === 'dispatch-authorized' &&
      (a.gateId !== b.gateId || !sameInputKey(keys, deliveryKey(keys, a), deliveryKey(keys, b))) ||
      isSettled(prior.status) && isSettled(next.status) && (prior.status !== next.status || prior.outcome !== next.outcome)) return 'conflict'
  if (a.state === 'dispatch-authorized' && b.state !== a.state ||
      a.state === 'stopped-before-dispatch' && b.state !== a.state ||
      prior.claimed && !next.claimed || isSettled(prior.status) && prior.status !== next.status) return 'retain'
  // Journal positions order control updates only. A later admission read may
  // observe a real effect even when it started from an older waiting snapshot.
  if (a.state === 'enabled' && b.state === 'enabled' && !next.claimed &&
      !next.effectObserved && left && right &&
      left.sequence > right.sequence) return 'stale'
  // An initial submit reply can arrive after a recorded waiting reason. No
  // command clears that reason while remaining enabled in the same generation.
  if (a.state === 'enabled' && b.state === 'enabled' && a.waiting !== undefined && b.waiting === undefined &&
      prior.persistence === 'confirmed' && prior.status === 'waiting' && !next.claimed &&
      !next.effectObserved) return 'stale'
  return 'same-attempt'
}
