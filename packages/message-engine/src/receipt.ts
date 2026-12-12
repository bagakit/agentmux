import { deliveryKey, followsGate, sameInputKey, sameRetry, sameWait, type Control, type InputKey, type WaitRef } from './control.js'

export type ReceiptFacts = {
  key: InputKey
  ref: WaitRef
  control: Control
  controlPosition?: { queueId: string; incarnation: string; sequence: number }
  persistence: 'confirmed' | 'observed'
  status: 'waiting' | 'stopped' | 'terminal-confirmed' | 'admitted' | 'launch-carried' | 'not-applied' | 'unknown'
  admission: unknown | null
  nativeAdoption?: { state: string }
}

export function isSettled(status: ReceiptFacts['status']): boolean {
  return status === 'admitted' || status === 'terminal-confirmed' || status === 'launch-carried' || status === 'not-applied'
}

/** Compare validated snapshots. The host must reconcile transport evidence for
 * 'same-attempt'. A confirmation of durability cannot erase a known gate or claim. */
export function orderReceipts(prior: ReceiptFacts, next: ReceiptFacts): 'stale' | 'retain' | 'advance' | 'conflict' | 'same-attempt' {
  const a = prior.control, b = next.control
  const before = a.ref.waitGeneration, after = b.ref.waitGeneration
  if (!sameInputKey(prior.key, next.key) || !sameInputKey(prior.key, a.ref.key) || !sameInputKey(next.key, b.ref.key) ||
      !sameWait(prior.ref, a.ref) || !sameWait(next.ref, b.ref)) return 'conflict'
  if (before > after) return 'stale'
  if (before < after) {
    // Readers may miss whole generations. Match the exact predecessor when present.
    const retry = b.retry
    if (a.state === 'dispatch-authorized' && next.persistence === 'confirmed' && retry &&
        (prior.status === 'not-applied' || prior.status === 'unknown' && prior.nativeAdoption?.state !== 'observed') &&
        retry.previousWaitGeneration < after && (retry.previousWaitGeneration > before || followsGate(a, retry))) return 'advance'
    return prior.admission || a.state === 'dispatch-authorized' || isSettled(prior.status) ? 'conflict' : 'advance'
  }
  if (!sameRetry(a.retry, b.retry) || a.state === 'dispatch-authorized' && b.state === 'dispatch-authorized' &&
      (a.gateId !== b.gateId || !sameInputKey(deliveryKey(a), deliveryKey(b))) ||
      isSettled(prior.status) && isSettled(next.status) && prior.status !== next.status) return 'conflict'
  if (a.state === 'dispatch-authorized' && b.state !== a.state ||
      a.state === 'stopped-before-dispatch' && b.state !== a.state ||
      prior.admission && !next.admission || isSettled(prior.status) && prior.status !== next.status) return 'retain'
  // Journal positions order control updates only. A later admission read may
  // observe a real effect even when it started from an older waiting snapshot.
  const left = prior.controlPosition, right = next.controlPosition
  if (a.state === 'enabled' && b.state === 'enabled' && next.admission === null &&
      next.nativeAdoption?.state !== 'observed' && left && right &&
      left.queueId === right.queueId && left.incarnation === right.incarnation &&
      left.sequence > right.sequence) return 'stale'
  // An initial submit reply can arrive after a recorded waiting reason. No
  // command clears that reason while remaining enabled in the same generation.
  if (a.state === 'enabled' && b.state === 'enabled' && a.waiting !== undefined && b.waiting === undefined &&
      prior.persistence === 'confirmed' && prior.status === 'waiting' && next.admission === null &&
      next.nativeAdoption?.state !== 'observed') return 'stale'
  return 'same-attempt'
}
