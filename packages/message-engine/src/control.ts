/** Stable producer identity. Only a physical delivery may carry an attempt ID. */
export type InputKey = {
  agentSessionId: string
  expectedRun: { runId: string }
  attemptId?: string
} & ({ kind: 'prompt'; submissionId: string } | { kind: 'message'; messageId: string })

export type WaitRef = { key: InputKey; waitGeneration: number }
export type Retry = { attemptId: string; previousKey: InputKey; previousGateId: string; previousWaitGeneration: number }

/** Host-specific diagnostics and transport preparation are opaque to the engine. */
export type Control<Waiting = unknown, Handoff = unknown> = {
  ref: WaitRef
  at: number
  state: 'enabled' | 'stopped-before-dispatch' | 'dispatch-authorized'
  waiting?: Waiting
  gateId?: string
  handoff?: Handoff
  deliveryKey?: InputKey
  retry?: Retry
}

const logicalId = (key: InputKey) => key.kind === 'prompt' ? key.submissionId : key.messageId

function sameProducer(a: InputKey, b: InputKey): boolean {
  return a.kind === b.kind && a.agentSessionId === b.agentSessionId && logicalId(a) === logicalId(b)
}

export function sameInputKey(a: InputKey | undefined, b: InputKey): boolean {
  return !!a && sameProducer(a, b) && a.expectedRun.runId === b.expectedRun.runId && a.attemptId === b.attemptId
}

export function sameWait(a: WaitRef, b: WaitRef): boolean {
  return a.waitGeneration === b.waitGeneration && sameInputKey(a.key, b.key)
}

export function deliveryKey(control: Pick<Control, 'ref' | 'deliveryKey' | 'retry'>): InputKey {
  return control.deliveryKey ?? (control.retry ? { ...control.ref.key, attemptId: control.retry.attemptId } : control.ref.key)
}

/** A changed binding also requires the host to verify authority and continuity of the target. */
export function isDeliveryBinding(original: InputKey, delivery: InputKey): boolean {
  return original.attemptId === undefined && sameProducer(original, delivery) &&
    (delivery.attemptId === undefined ? original.expectedRun.runId !== delivery.expectedRun.runId :
      delivery.attemptId.length > 0 && delivery.attemptId !== logicalId(original))
}

export function sameRetry(a: Retry | undefined, b: Retry | undefined): boolean {
  return a === b || !!a && !!b && a.attemptId === b.attemptId && a.previousWaitGeneration === b.previousWaitGeneration &&
    a.previousGateId === b.previousGateId && sameInputKey(a.previousKey, b.previousKey)
}

export function followsGate(current: Control, retry: Retry): boolean {
  return current.state === 'dispatch-authorized' && !!current.gateId && current.gateId === retry.previousGateId &&
    current.ref.waitGeneration === retry.previousWaitGeneration && sameInputKey(deliveryKey(current), retry.previousKey) &&
    retry.attemptId !== retry.previousKey.attemptId && isDeliveryBinding(current.ref.key, { ...current.ref.key, attemptId: retry.attemptId })
}

/** Validate one adjacent journal step on append or replay. A legal link alone grants no write authority. */
export function canAppend(current: Control, next: Control): boolean {
  const { key, waitGeneration } = next.ref
  if (!sameInputKey(key, current.ref.key) || key.attemptId !== undefined ||
      !Number.isSafeInteger(waitGeneration) || waitGeneration < 1 || !Number.isFinite(next.at) || next.at < 0) return false
  if (next.state === 'dispatch-authorized') {
    if (!next.gateId || next.waiting !== undefined || next.deliveryKey &&
        (!isDeliveryBinding(key, next.deliveryKey) || next.deliveryKey.attemptId !== next.retry?.attemptId)) return false
  } else if (next.gateId !== undefined || next.deliveryKey !== undefined || next.handoff !== undefined ||
      next.state !== 'enabled' && (next.state !== 'stopped-before-dispatch' || next.waiting !== undefined)) return false
  if (waitGeneration === current.ref.waitGeneration) {
    return current.state === 'enabled' && sameRetry(next.retry, current.retry) &&
      (next.state !== 'enabled' || next.waiting !== undefined)
  }
  if (waitGeneration !== current.ref.waitGeneration + 1 || next.state !== 'enabled' || next.waiting !== undefined) return false
  return current.state === 'stopped-before-dispatch' ? sameRetry(next.retry, current.retry) :
    !!next.retry && followsGate(current, next.retry)
}

export type StopOutcome = 'stopped-before-dispatch' | 'observation-stopped' | 'already-settled' | 'stale-generation'
export type Command<Waiting = unknown, Handoff = unknown> = { ref: WaitRef; at: number } & (
  | { kind: 'wait'; waiting: Waiting }
  | { kind: 'stop'; settled: boolean; claimed: boolean }
  | { kind: 'resume'; mode: 'author-reenable' | 'recipient-continue' }
  | { kind: 'dispatch'; gateId: string; deliveryKey?: InputKey; handoff?: Handoff }
  | { kind: 'retry'; attemptId: string; proof: { outcome: 'not-applied'; key: InputKey; gateId: string } }
)

export type Decision<W, H> =
  | { kind: 'append'; control: Control<W, H> }
  | { kind: 'unchanged' }
  | { kind: 'rejected'; reason: 'stale' | 'stopped' | 'dispatched' | 'invalid' }
  | { kind: 'stop'; outcome: StopOutcome; control?: Control<W, H> }

/** Pure compare-and-set proposal. Run under the journal owner's serialization boundary.
 * Persist the proposal and any stop receipt atomically before exposing an effect. */
export function decide<W, H>(current: Control<W, H>, command: Command<W, H>): Decision<W, H> {
  const { ref, at } = command
  const matches = sameWait(current.ref, ref)
  const base = { ref, at, ...(current.retry ? { retry: current.retry } : {}) }
  if (command.kind === 'stop') {
    if (!matches) return { kind: 'stop', outcome: 'stale-generation' }
    if (command.settled) return { kind: 'stop', outcome: 'already-settled' }
    if (current.state === 'dispatch-authorized' || command.claimed) return { kind: 'stop', outcome: 'observation-stopped' }
    if (current.state === 'stopped-before-dispatch') return { kind: 'stop', outcome: 'stopped-before-dispatch' }
    const control = { ...base, state: 'stopped-before-dispatch' as const }
    return canAppend(current, control) ? { kind: 'stop', outcome: control.state, control } : { kind: 'rejected', reason: 'invalid' }
  }
  if (!matches) return { kind: 'rejected', reason: 'stale' }
  let control: Control<W, H>
  switch (command.kind) {
    case 'wait':
      control = { ...base, state: 'enabled', waiting: command.waiting }
      break
    case 'dispatch':
      control = { ...base, state: 'dispatch-authorized', gateId: command.gateId,
        ...(command.deliveryKey ? { deliveryKey: command.deliveryKey } : {}),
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
  return canAppend(current, control) ? { kind: 'append', control } : { kind: 'rejected', reason: 'invalid' }
}
