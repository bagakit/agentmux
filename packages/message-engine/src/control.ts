/** The host maps immutable application keys to the identities used by delivery.
 * A physical attempt cannot change the logical producer, id or scope. */
export type KeyParts = {
  scope: string
  producer: string
  id: string
  target: string
  attemptId?: string
}

export interface KeyCodec<K> {
  parts(key: K): KeyParts
  withAttempt(original: K, attemptId: string): K
}

export type WaitRef<K> = { key: K; waitGeneration: number }
export type Retry<K> = { attemptId: string; previousKey: K; previousGateId: string; previousWaitGeneration: number }

/** Host-specific diagnostics and transport preparation are opaque to the engine. */
export type Control<K, Waiting = unknown, Handoff = unknown> = {
  ref: WaitRef<K>
  at: number
  state: 'enabled' | 'stopped-before-dispatch' | 'dispatch-authorized'
  waiting?: Waiting
  gateId?: string
  handoff?: Handoff
  deliveryKey?: K
  retry?: Retry<K>
}

function sameProducer(a: KeyParts, b: KeyParts): boolean {
  return a.producer === b.producer && a.scope === b.scope && a.id === b.id
}

export function sameInputKey<K>(keys: KeyCodec<K>, a: K | undefined, b: K): boolean {
  if (a === undefined) return false
  const left = keys.parts(a), right = keys.parts(b)
  return sameProducer(left, right) && left.target === right.target && left.attemptId === right.attemptId
}

export function sameWait<K>(keys: KeyCodec<K>, a: WaitRef<K>, b: WaitRef<K>): boolean {
  return a.waitGeneration === b.waitGeneration && sameInputKey(keys, a.key, b.key)
}

export function deliveryKey<K>(keys: KeyCodec<K>, control: Pick<Control<K>, 'ref' | 'deliveryKey' | 'retry'>): K {
  return control.deliveryKey ?? (control.retry ? keys.withAttempt(control.ref.key, control.retry.attemptId) : control.ref.key)
}

/** A changed binding also requires the host to verify authority and continuity of the target. */
export function isDeliveryBinding<K>(keys: KeyCodec<K>, original: K, delivery: K): boolean {
  const a = keys.parts(original), b = keys.parts(delivery)
  return a.attemptId === undefined && sameProducer(a, b) &&
    (b.attemptId === undefined ? a.target !== b.target : b.attemptId.length > 0 && b.attemptId !== a.id)
}

/** Common structural boundary for the journal, claim reader and live writer. */
export function belongsTo<K>(keys: KeyCodec<K>, original: K, delivery: K): boolean {
  return keys.parts(original).attemptId === undefined &&
    (sameInputKey(keys, original, delivery) || isDeliveryBinding(keys, original, delivery))
}

export function sameRetry<K>(keys: KeyCodec<K>, a: Retry<K> | undefined, b: Retry<K> | undefined): boolean {
  return a === b || !!a && !!b && a.attemptId === b.attemptId && a.previousWaitGeneration === b.previousWaitGeneration &&
    a.previousGateId === b.previousGateId && sameInputKey(keys, a.previousKey, b.previousKey)
}

export function followsGate<K>(keys: KeyCodec<K>, current: Control<K>, retry: Retry<K>): boolean {
  const physical = keys.parts(keys.withAttempt(current.ref.key, retry.attemptId))
  const original = keys.parts(current.ref.key)
  return current.state === 'dispatch-authorized' && !!current.gateId && current.gateId === retry.previousGateId &&
    current.ref.waitGeneration === retry.previousWaitGeneration && sameInputKey(keys, deliveryKey(keys, current), retry.previousKey) &&
    belongsTo(keys, current.ref.key, retry.previousKey) && retry.attemptId !== keys.parts(retry.previousKey).attemptId &&
    sameProducer(original, physical) && physical.target === original.target && physical.attemptId === retry.attemptId &&
    retry.attemptId.length > 0 && retry.attemptId !== original.id
}

/** Validate one adjacent journal step on append or replay. A legal link alone grants no write authority. */
export function canAppend<K>(keys: KeyCodec<K>, current: Control<K>, next: Control<K>): boolean {
  const { key, waitGeneration } = next.ref
  if (!sameInputKey(keys, key, current.ref.key) || keys.parts(key).attemptId !== undefined ||
      !Number.isSafeInteger(waitGeneration) || waitGeneration < 1 || !Number.isFinite(next.at) || next.at < 0) return false
  if (next.state === 'dispatch-authorized') {
    if (!next.gateId || next.waiting !== undefined || next.deliveryKey !== undefined &&
        (!isDeliveryBinding(keys, key, next.deliveryKey) || keys.parts(next.deliveryKey).attemptId !== next.retry?.attemptId)) return false
  } else if (next.gateId !== undefined || next.deliveryKey !== undefined || next.handoff !== undefined ||
      next.state !== 'enabled' && (next.state !== 'stopped-before-dispatch' || next.waiting !== undefined)) return false
  if (waitGeneration === current.ref.waitGeneration) {
    return current.state === 'enabled' && sameRetry(keys, next.retry, current.retry) &&
      (next.state !== 'enabled' || next.waiting !== undefined)
  }
  if (waitGeneration !== current.ref.waitGeneration + 1 || next.state !== 'enabled' || next.waiting !== undefined) return false
  return current.state === 'stopped-before-dispatch' ? sameRetry(keys, next.retry, current.retry) :
    !!next.retry && followsGate(keys, current, next.retry)
}

export type StopOutcome = 'stopped-before-dispatch' | 'observation-stopped' | 'already-settled' | 'stale-generation'
export type Command<K, Waiting = unknown, Handoff = unknown> = { ref: WaitRef<K>; at: number } & (
  | { kind: 'wait'; waiting: Waiting }
  | { kind: 'stop'; settled: boolean; claimed: boolean }
  | { kind: 'resume'; mode: 'author-reenable' | 'recipient-continue' }
  | { kind: 'dispatch'; gateId: string; deliveryKey?: K; handoff?: Handoff }
  | { kind: 'retry'; attemptId: string; proof: { outcome: 'not-applied'; key: K; gateId: string } }
)

export type Decision<K, W, H> =
  | { kind: 'append'; control: Control<K, W, H> }
  | { kind: 'unchanged' }
  | { kind: 'rejected'; reason: 'stale' | 'stopped' | 'dispatched' | 'invalid' }
  | { kind: 'stop'; outcome: StopOutcome; control?: Control<K, W, H> }

/** Pure compare-and-set proposal. Run under the journal owner's serialization boundary.
 * Persist the proposal and any stop receipt atomically before exposing an effect. */
export function decide<K, W, H>(keys: KeyCodec<K>, current: Control<K, W, H>, command: Command<K, W, H>): Decision<K, W, H> {
  const { ref, at } = command
  const matches = sameWait(keys, current.ref, ref)
  const base = { ref, at, ...(current.retry ? { retry: current.retry } : {}) }
  if (command.kind === 'stop') {
    if (!matches) return { kind: 'stop', outcome: 'stale-generation' }
    if (command.settled) return { kind: 'stop', outcome: 'already-settled' }
    if (current.state === 'dispatch-authorized' || command.claimed) return { kind: 'stop', outcome: 'observation-stopped' }
    if (current.state === 'stopped-before-dispatch') return { kind: 'stop', outcome: 'stopped-before-dispatch' }
    const control = { ...base, state: 'stopped-before-dispatch' as const }
    return canAppend(keys, current, control) ? { kind: 'stop', outcome: control.state, control } : { kind: 'rejected', reason: 'invalid' }
  }
  if (!matches) return { kind: 'rejected', reason: 'stale' }
  let control: Control<K, W, H>
  switch (command.kind) {
    case 'wait':
      control = { ...base, state: 'enabled', waiting: command.waiting }
      break
    case 'dispatch':
      control = { ...base, state: 'dispatch-authorized', gateId: command.gateId,
        ...(command.deliveryKey !== undefined ? { deliveryKey: command.deliveryKey } : {}),
        ...(command.handoff !== undefined ? { handoff: command.handoff } : {}) }
      break
    case 'resume':
      if (current.state === 'enabled') return { kind: 'unchanged' }
      if (current.state === 'dispatch-authorized') return { kind: 'rejected', reason: 'dispatched' }
      if (command.mode !== 'author-reenable') return { kind: 'rejected', reason: 'stopped' }
      control = { ...base, state: 'enabled', ref: { key: ref.key, waitGeneration: ref.waitGeneration + 1 } }
      break
    case 'retry':
      if (command.proof.outcome !== 'not-applied' || current.state !== 'dispatch-authorized') return { kind: 'rejected', reason: 'invalid' }
      control = { ref: { key: ref.key, waitGeneration: ref.waitGeneration + 1 }, state: 'enabled', at,
        retry: { attemptId: command.attemptId, previousKey: command.proof.key,
          previousGateId: command.proof.gateId, previousWaitGeneration: ref.waitGeneration } }
      break
    default: return { kind: 'rejected', reason: 'invalid' }
  }
  return canAppend(keys, current, control) ? { kind: 'append', control } : { kind: 'rejected', reason: 'invalid' }
}
