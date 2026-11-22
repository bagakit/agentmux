import type { RecoveryActivityEvent, RecoveryActivityLane, RecoveryActivitySnapshot } from '@agentmux/core/agent-session-recovery'
import { readableSettingsDuration } from './settings-duration'

export type QueueEvent = Extract<RecoveryActivityEvent, { kind: 'queue' }>
export type ReceiptEvent = Extract<RecoveryActivityEvent, { kind: 'receipt' }>
export type ActivityFilter = { from: number; to: number; group?: string }
export type RecoveryTrace = { key: string; agentSessionId: string; operationId: string; events: RecoveryActivityEvent[]; receipt?: ReceiptEvent }
export type RecoveryState = { label: string; follows: string; tone: 'clear' | 'waiting' | 'unknown' | 'quiet'; severity: number }

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
export const clockTime = (at: number) => clock.format(at)

export const elapsed = (ms: number) => ms > 0 && ms < 1000 ? `${ms} ms` : readableSettingsDuration(Math.max(ms, 0))

export function groupLabel(key: string): string {
  const preparation = key.startsWith('start:')
  try {
    const [dependency, , provider, executor] = JSON.parse(preparation ? key.slice(6) : key) as string[]
    if (dependency === 'executor') return `${preparation ? 'Preparation' : 'Executor'} · ${executor ?? provider}`
    if (dependency === 'runtime') return preparation ? 'Runtime preparation' : 'Runtime'
    if (dependency === 'store') return 'Session store'
    if (dependency === 'provider') return 'Provider'
  } catch { /* Group IDs may be opaque to older clients. */ }
  return 'Recovery dependency'
}

const actionLabels: Record<ReceiptEvent['action'], string> = {
  start: 'Start', frontend: 'frontend reconnection', initialization: 'Provider initialization', operation: 'operation'
}

function finishedReceipt(receipt: ReceiptEvent): string | undefined {
  if (receipt.phase !== 'settled') return
  if (receipt.supervisionReason === 'frontend-normal-exit') return 'Frontend finished'
  if (receipt.supervisionReason === 'frontend-backend-ended') return 'Original Run ended'
  if (receipt.supervisionReason === 'normal-exit') return 'Run finished'
}

function unconfirmedOperation(receipt: ReceiptEvent): boolean {
  return receipt.status === 'starting' || receipt.reason === 'operation-unconfirmed' ||
    receipt.supervisionReason === 'original-operation-unconfirmed'
}

export function recoveryStage(event: RecoveryActivityEvent): string {
  if (event.kind === 'continuation') return event.phase === 'unknown'
    ? 'Earlier Run continuation unconfirmed' : `Earlier Run continuation ${event.phase.replace('-', ' ')}`
  if (event.kind === 'receipt') {
    const finished = finishedReceipt(event)
    if (finished) return unconfirmedOperation(event) ? `${finished} · receipt unconfirmed` : finished
    if (event.phase === 'cancelled') return 'Automatic recovery cancelled'
    if (event.phase === 'retry-wait') return 'Retry scheduled'
    if (event.phase === 'paused') return 'Automatic recovery paused'
    if (unconfirmedOperation(event)) return `Result unconfirmed · ${actionLabels[event.action]}`
    if (event.continuation === 'accepted') return 'Continuation accepted'
    if (event.status === 'resumed') return event.contextConfirmed ? 'Original context confirmed' : 'Recovery Run admitted'
    if (event.status === 'reattachable') return 'Original Run available'
    return 'Original operation updated'
  }
  if (event.stage === 'removed') return 'Left queue'
  const lane = event.lane === 'observation' ? 'Check' : 'Start slot'
  if (event.stage === 'queued') return `${lane} queued`
  if (event.stage === 'began') return `${lane} acquired`
  if (event.requeued) return event.outcome === 'deferred' ? 'Local prerequisite still busy' : 'Dependency check will repeat'
  return `${lane} released`
}

const reasonLabels: Record<string, string> = {
  'runtime-unverified': 'Waiting for the original Runtime to confirm its Run.',
  'lifecycle-unverified': 'Waiting for the Session store to confirm the original operation.',
  'provider-unverified': 'Waiting for the Provider to confirm the original conversation.',
  'start-capacity': 'Waiting for a recovery Start slot.',
  'confirmed-nonzero-exit': 'The previous recovery Run exited with a nonzero code.',
  'recent-activity': 'The Session has recent confirmed activity.',
  'supervised-retry': 'Core retried the original recovery operation.',
  'normal-exit': 'The Run exited normally.',
  'frontend-normal-exit': 'The frontend exited normally.',
  'frontend-backend-ended': 'The original backend stopped.',
  'explicit-control': 'The original recovery intent changed through its control action.',
  'exit-outcome-unverified': 'The Run ended and Core could not confirm the exit outcome.',
  'context-unconfirmed': 'Core could not confirm the original conversation on this Run.',
  'provider-unavailable': 'The original Provider is unavailable.',
  'provider-resume-unsupported': 'The original Provider cannot resume this conversation.',
  'native-handle-unavailable': 'The original conversation identity is unavailable.',
  'native-conversation-absent': 'The Provider reported the original conversation absent.',
  'original-run-reattached': 'The original Run was available for reconnection.',
  'lifecycle-busy': 'Another lifecycle operation holds this Session.',
  'start-not-applied': 'The Runtime confirmed that the Start did not apply.',
  'start-pending': 'Core is waiting for the original Start receipt.',
  'runtime-start-refused': 'The original Runtime confirmed that the previous Start did not apply.',
  'retry-budget-exhausted': 'The configured recovery attempts were used.',
  'original-target-changed': 'The original native target changed.',
  'current-run-changed': 'The Session now points to a different Run.',
  'idle-window-expired': 'The last confirmed activity is outside the automatic window.',
  'idle-unknown': 'The original activity time could not be confirmed.',
  'active-manual': 'The saved policy leaves this Session on demand.',
  'active-delay': 'The saved policy schedules a later recovery check.',
  'not-active': 'There is no qualifying recent activity.',
  'resume-disabled': 'The saved policy leaves recovery after exit on demand.',
  'operation-unconfirmed': 'The result of the original operation is unknown.',
  'original-operation-unconfirmed': 'The result of the original operation is unknown.',
  'frontend-reconnected': 'The frontend reconnected to the original Run.'
}

export function recoveryReason(reason: string): string | undefined { return reasonLabels[reason] }

function state(label: string, follows: string, tone: RecoveryState['tone'], severity: number): RecoveryState {
  return { label, follows, tone, severity }
}

export function recoveryState(trace: RecoveryTrace, observedAt: number): RecoveryState {
  const { receipt } = trace
  const next = receipt?.nextActionAt !== undefined && receipt.nextActionAt > observedAt
    ? `Eligible to check again at ${clockTime(receipt.nextActionAt)}. Available capacity determines when it runs.` : undefined
  const awaitingReceipt = receipt && unconfirmedOperation(receipt)
  const action = receipt ? actionLabels[receipt.action] : 'operation'
  const reason = receipt?.supervisionReason ?? receipt?.reason
  if (receipt?.phase === 'cancelled' || receipt?.reason === 'intent-cancelled') {
    return state('Cancelled', awaitingReceipt
      ? `The earlier ${action} is unconfirmed. No further automatic attempt is scheduled.`
      : 'The original Session is retained. No further automatic attempt is scheduled.', awaitingReceipt ? 'unknown' : 'quiet', awaitingReceipt ? 5 : 2)
  }
  const finished = receipt && finishedReceipt(receipt)
  if (finished) {
    const prior = awaitingReceipt ? `The earlier ${action} remains unconfirmed. ` : ''
    return state(finished, prior + 'No retry is scheduled for this operation. Open the original Session to see available actions.',
      awaitingReceipt ? 'unknown' : 'quiet', awaitingReceipt ? 5 : 2)
  }
  if (receipt && awaitingReceipt) {
    const follows = receipt.phase === 'paused'
      ? `Automatic checks are paused. Open the original Session to inspect the unresolved ${action}.`
      : next ?? `Core checks the original ${action} receipt before another attempt can qualify.`
    return state('Result unconfirmed', follows, 'unknown', 5)
  }
  if (receipt?.phase === 'observing' && receipt.hasError && receipt.supervisionReason &&
      ['runtime-unverified', 'lifecycle-unverified', 'provider-unverified'].includes(receipt.supervisionReason) &&
      (receipt.newRunId || receipt.status === 'reattachable')) {
    const prior = receipt.process === 'running' ? 'The last observed Run state was running. ' : ''
    return state('Run verification pending', prior + (next ?? recoveryReason(receipt.supervisionReason) ?? 'Open the original Session to inspect the observation.'), 'unknown', 5)
  }
  const queues = new Map<string, QueueEvent>()
  for (const event of trace.events) if (event.kind === 'queue') queues.set(`${event.lane}:${event.dependency}`, event)
  const pending = [...queues.values()].sort((a, b) => b.sequence - a.sequence).find(event => (event.stage === 'began' || event.stage === 'queued' || event.requeued) &&
    (!receipt || event.sequence > receipt.sequence || receipt.phase === 'retry-wait' || receipt.status === 'pending'))
  if (pending) {
    if (pending.stage === 'began') return pending.lane === 'start'
      ? state('Start slot held', 'Core checks the original operation and waits for its Run receipt.', 'waiting', 4)
      : state('Checking original Session', 'Core checks the original authority before deciding whether recovery can advance.', 'waiting', 4)
    return state(pending.lane === 'start' ? 'Waiting for a Start slot' : 'Queued for a check',
      next ?? (pending.outcome === 'deferred' ? 'A local prerequisite is busy. Core will check again.'
        : `Core will check when ${groupLabel(pending.dependency)} and the shared budget allow.`), 'waiting', 4)
  }
  if (receipt?.phase === 'retry-wait') {
    return state('Waiting to retry', next ?? 'The retry is eligible. Core will recheck the original target and capacity.', 'waiting', 4)
  }
  if (receipt?.phase === 'paused') {
    return state('Automatic recovery paused', recoveryReason(reason ?? receipt.reason) ?? 'Open the original Session to inspect its receipt and available recovery action.', receipt.hasError ? 'unknown' : 'quiet', 3)
  }
  if (receipt?.status === 'reattachable' && !receipt.hasError) return state('Original Run available', 'The original Run can reconnect using the same Session.', 'clear', 0)
  if (receipt?.status === 'resumed') {
    if (receipt.continuation === 'unknown') return state('Continuation unconfirmed', 'The original input receipt remains available for review. Unknown input is not resent.', 'unknown', 5)
    if (receipt.contextConfirmed) return state('Original conversation restored',
      receipt.continuation === 'accepted' ? 'The original continuation has an accepted input receipt.' : 'You can return to the original Session.', 'clear', 0)
    if (!receipt.hasError) return state('Recovery Run admitted', 'Core is waiting for evidence from the original conversation.', 'waiting', 4)
  }
  if (receipt?.status === 'pending') {
    const manual = ['active-manual', 'not-active', 'idle-unknown', 'idle-window-expired', 'resume-disabled'].includes(receipt.reason)
    return state(manual ? 'On demand' : 'Recovery waiting', next ?? recoveryReason(receipt.reason) ?? 'Inspect the original Session for the remaining condition.', manual ? 'quiet' : 'waiting', manual ? 2 : 4)
  }
  if (receipt?.status === 'retired') return state('Session retired', 'The original retirement is recorded.', 'quiet', 1)
  if (receipt) return state('Recovery unavailable', recoveryReason(receipt.reason) ?? 'Open the original Session to inspect the failure and available recovery actions.', 'unknown', 5)
  return state('No result observed', 'The queue event is recorded. Check the original Session for its operation receipt.', 'unknown', 5)
}

export function recoveryTraces(events: readonly RecoveryActivityEvent[]): RecoveryTrace[] {
  const traces = new Map<string, RecoveryTrace>()
  for (const event of events) {
    if (!event.agentSessionId || !event.operationId) continue
    const key = JSON.stringify([event.agentSessionId, event.operationId])
    let trace = traces.get(key)
    if (!trace) {
      trace = { key, agentSessionId: event.agentSessionId, operationId: event.operationId, events: [] }
      traces.set(key, trace)
    }
    trace.events.push(event)
    if (event.kind === 'receipt') trace.receipt = event
  }
  return [...traces.values()]
}

export function eventColumn(at: number, from: number, to: number, columns: number): number {
  return Math.min(columns - 1, Math.max(0, Math.floor((at - from) / Math.max(1, to - from) * columns)))
}

export function dependencyWaits(snapshot: RecoveryActivitySnapshot, columns: number) {
  const groups = new Map<string, { key: string; cells: { waitedMs: number; samples: number }[] }>()
  let maxWait = 0
  for (const event of snapshot.events) {
    if (event.kind !== 'queue' || event.waitedMs === undefined) continue
    let group = groups.get(event.dependency)
    if (!group) {
      group = { key: event.dependency, cells: Array.from({ length: columns }, () => ({ waitedMs: 0, samples: 0 })) }
      groups.set(event.dependency, group)
    }
    const cell = group.cells[eventColumn(event.at, snapshot.coveredFrom, snapshot.observedAt, columns)]!
    cell.waitedMs = Math.max(cell.waitedMs, event.waitedMs)
    cell.samples++
    maxWait = Math.max(maxWait, event.waitedMs)
  }
  return { rows: [...groups.values()].sort((a, b) => Math.max(...b.cells.map(c => c.waitedMs)) - Math.max(...a.cells.map(c => c.waitedMs))), maxWait }
}

export function queueSteps(snapshot: RecoveryActivitySnapshot, lane: RecoveryActivityLane, field: 'waiting' | 'inFlight') {
  const points = snapshot.events.flatMap(event => event.kind === 'queue' && event.lane === lane ? [[event.at, event.sample[field]] as const] : [])
  return [...points, [snapshot.observedAt, snapshot.queues[lane][field]] as const]
}
