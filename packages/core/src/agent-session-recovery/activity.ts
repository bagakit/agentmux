import type { RecoveryQueueEvent, RecoveryQueueSample } from '@agentmux/resurge'
import { AgentMuxError } from '../errors.js'
import type { AgentMuxStoredAgentSession } from '../types.js'
import type { AgentMuxContinuityOperation, AgentMuxContinuitySupervision } from './continuity-contract.js'

const EVENT_LIMIT = 1024
export type RecoveryActivityLane = 'observation' | 'start'
export type RecoveryActivityQuery = { hostId: string; since?: number }
type QueueEvent = Omit<RecoveryQueueEvent, 'subject'> & { kind: 'queue'; lane: RecoveryActivityLane; agentSessionId?: string; operationId?: string }
type ReceiptEvent = Readonly<{
  kind: 'receipt'; at: number; agentSessionId: string; operationId: string; attemptOperationId: string
  previousRunId: string; newRunId?: string; status: AgentMuxContinuityOperation['kind']; reason: string
  action: 'start' | 'frontend' | 'initialization' | 'operation'; supervisionReason?: string
  phase?: AgentMuxContinuitySupervision['phase']; attemptCount?: number; attemptLimit?: number
  nextActionAt?: number; process?: NonNullable<AgentMuxContinuitySupervision['process']>['state']
  contextConfirmed: boolean; continuation?: NonNullable<AgentMuxContinuityOperation['recoveryDelivery']>['phase']; errorCode?: string; hasError: boolean
}>
type ContinuationPhase = NonNullable<ReceiptEvent['continuation']>
type HistoricalContinuation = Readonly<{
  kind: 'continuation'; at: number; agentSessionId: string; operationId: string
  attemptOperationId: string; runId: string; phase: ContinuationPhase
}>
type RecoveryActivityEntry = QueueEvent | ReceiptEvent | HistoricalContinuation
export type RecoveryActivityEvent = Readonly<RecoveryActivityEntry & { sequence: number }>
export type RecoveryActivitySnapshot = {
  hostId: string; startedAt: number; coveredFrom: number; observedAt: number; truncated: boolean
  queues: Record<RecoveryActivityLane, RecoveryQueueSample>
  events: readonly RecoveryActivityEvent[]
}

/** Bounded observation, independent of scheduling and of the durable operation journal. */
export class RecoveryActivity {
  private readonly startedAt = Date.now()
  private readonly ring: RecoveryActivityEvent[] = []
  private readonly lastReceipts = new Map<string, string>()
  private sequence = 0

  private record(entry: RecoveryActivityEntry): void {
    const sequence = ++this.sequence
    this.ring[(sequence - 1) % EVENT_LIMIT] = Object.freeze({ ...entry, sequence })
  }

  queue(lane: RecoveryActivityLane, { subject, ...event }: RecoveryQueueEvent): void {
    this.record({ kind: 'queue', lane, ...event, sample: Object.freeze(event.sample), ...(subject ? { agentSessionId: subject.key, operationId: subject.operation } : {}) })
  }

  receipt(session: AgentMuxStoredAgentSession, changedId = session.continuity?.operationId): void {
    if (session.hostId !== 'local' || !changedId) return
    const pointed = session.continuity
    const changed = session.continuityOperations?.[changedId] ?? (pointed?.operationId === changedId ? pointed : undefined)
    if (!changed || changed.agentSessionId !== session.agentSessionId) return
    const operationId = changed.intentOperationId ?? changed.operationId
    const root = changed.intentOperationId ? session.continuityOperations?.[operationId] : changed
    if (root?.trigger !== 'startup' || root.agentSessionId !== session.agentSessionId) return
    const supervision = root.supervision
    const active = supervision && supervision.activeAttemptOperationId !== operationId
      ? session.continuityOperations?.[supervision.activeAttemptOperationId] : root
    if (!active || active.agentSessionId !== session.agentSessionId) return
    if (changed.operationId !== active.operationId) {
      const delivery = changed.recoveryDelivery
      if (delivery?.continuation.selected && delivery.observedAt >= this.startedAt &&
          delivery.context.agentSessionId === session.agentSessionId && delivery.context.newRun.runId === changed.newRun?.runId) {
        this.recordLatest({ kind: 'continuation', agentSessionId: session.agentSessionId, operationId,
          attemptOperationId: changed.operationId, runId: delivery.context.newRun.runId, phase: delivery.phase })
      }
      if (changed.operationId !== root.operationId) return
    }
    const sourceObservedAt = Math.max(active.observedAt, supervision?.observedAt ?? 0, active.recoveryDelivery?.observedAt ?? 0)
    if (sourceObservedAt < this.startedAt) return
    const nextActionAt = supervision?.phase === 'retry-wait'
      ? supervision.nextAttemptAt : supervision?.observationError ? root.nextActionAt : active.nextActionAt
    const activeRun = active.newRun ?? (active.frontendReconnect || active.initializationRecovery || active.kind === 'reattachable' ? active.previousRun : undefined)
    const entry: Omit<ReceiptEvent, 'at'> = {
      kind: 'receipt', agentSessionId: session.agentSessionId, operationId, attemptOperationId: active.operationId,
      previousRunId: root.previousRun.runId, ...(active.newRun ? { newRunId: active.newRun.runId } : {}),
      status: active.kind, reason: active.reason,
      action: active.frontendReconnect ? 'frontend' : active.initializationRecovery ? 'initialization'
        : active.newRun || active.kind === 'starting' || active.errorCode === 'AGENT_RESUME_UNCONFIRMED' ? 'start' : 'operation',
      ...(supervision ? { phase: supervision.phase, supervisionReason: supervision.reason, attemptCount: supervision.attemptCount, attemptLimit: supervision.attemptLimit } : {}),
      ...(supervision?.process && supervision.process.run.runId === activeRun?.runId ? { process: supervision.process.state } : {}),
      ...(nextActionAt === undefined ? {} : { nextActionAt }),
      ...(active.recoveryDelivery?.continuation.selected ? { continuation: active.recoveryDelivery.phase } : {}),
      ...(supervision?.observationError?.code || active.errorCode ? { errorCode: supervision?.observationError?.code ?? active.errorCode! } : {}),
      contextConfirmed: Boolean(active.newRun && supervision?.phase === 'settled' && supervision.reason === 'context-observed' &&
        supervision.contextEvidence?.run.runId === active.newRun.runId),
      hasError: Boolean(active.error || active.errorCode || supervision?.observationError)
    }
    this.recordLatest(entry)
  }

  private recordLatest(entry: Omit<ReceiptEvent, 'at'> | Omit<HistoricalContinuation, 'at'>): void {
    const fingerprint = JSON.stringify(entry)
    const key = JSON.stringify(entry.kind === 'receipt' ? [entry.agentSessionId, entry.operationId]
      : [entry.agentSessionId, entry.operationId, entry.attemptOperationId])
    if (this.lastReceipts.get(key) === fingerprint) return
    if (!this.lastReceipts.has(key) && this.lastReceipts.size === EVENT_LIMIT) {
      this.lastReceipts.delete(this.lastReceipts.keys().next().value!)
    }
    this.lastReceipts.set(key, fingerprint)
    this.record({ ...entry, at: Date.now() })
  }

  snapshot(since: number | undefined, queues: RecoveryActivitySnapshot['queues']): RecoveryActivitySnapshot {
    const observedAt = Date.now()
    const events = this.ring.length < EVENT_LIMIT ? this.ring : [
      ...this.ring.slice(this.sequence % EVENT_LIMIT), ...this.ring.slice(0, this.sequence % EVENT_LIMIT)
    ]
    const retainedFrom = this.sequence > EVENT_LIMIT ? events[0]!.at : this.startedAt
    const coveredFrom = Math.max(since ?? 0, this.startedAt, retainedFrom)
    return { hostId: 'local', startedAt: this.startedAt, coveredFrom, observedAt,
      truncated: this.sequence > EVENT_LIMIT && (since === undefined || since <= retainedFrom),
      queues, events: events.filter(event => event.at >= coveredFrom) }
  }
}

export function parseRecoveryActivityQuery(value: unknown): RecoveryActivityQuery {
  const entry = object(value, ['hostId', 'since'])
  if (!label(entry.hostId) || entry.since !== undefined && !integer(entry.since)) invalid()
  return { hostId: entry.hostId, ...(entry.since === undefined ? {} : { since: entry.since }) }
}

function invalid(): never {
  throw new AgentMuxError('Invalid recovery activity observation.', 'INVALID_CONTROL_REQUEST')
}

function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) invalid()
  return value as Record<string, unknown>
}

function label(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 && !/[\u0000-\u001f\u007f]/u.test(value)
}

function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function sample(value: unknown): void {
  const p = object(value, ['waiting', 'inFlight', 'capacity', 'nextCheckAt'])
  if (!integer(p.waiting) || !integer(p.inFlight) || !integer(p.capacity) || p.capacity === 0 || p.inFlight > p.capacity ||
      p.nextCheckAt !== null && !integer(p.nextCheckAt)) invalid()
}

const continuationPhases: readonly ContinuationPhase[] = ['waiting', 'dispatching', 'unknown', 'accepted', 'not-applied', 'superseded']

export function parseRecoveryActivitySnapshot(value: unknown, hostId: string): RecoveryActivitySnapshot {
  const p = object(value, ['hostId', 'startedAt', 'coveredFrom', 'observedAt', 'truncated', 'queues', 'events'])
  if (p.hostId !== hostId || !integer(p.startedAt) || !integer(p.coveredFrom) || p.coveredFrom < p.startedAt ||
      !integer(p.observedAt) || typeof p.truncated !== 'boolean' || !Array.isArray(p.events) || p.events.length > EVENT_LIMIT) invalid()
  const queues = object(p.queues, ['observation', 'start'])
  sample(queues.observation); sample(queues.start)
  let sequence = 0
  for (const raw of p.events) {
    const head = raw && typeof raw === 'object' ? raw as { kind?: unknown } : {}
    const common = ['kind', 'sequence', 'at', 'agentSessionId', 'operationId']
    const e = head.kind === 'queue'
      ? object(raw, [...common, 'lane', 'stage', 'dependency', 'waitedMs', 'sample', 'outcome', 'requeued'])
      : head.kind === 'continuation' ? object(raw, [...common, 'attemptOperationId', 'runId', 'phase'])
      : object(raw, [...common, 'attemptOperationId', 'previousRunId', 'newRunId', 'status', 'reason', 'action', 'supervisionReason', 'phase',
        'attemptCount', 'attemptLimit', 'nextActionAt', 'process', 'contextConfirmed', 'continuation', 'errorCode', 'hasError'])
    if (!integer(e.sequence) || e.sequence <= sequence || !integer(e.at) || e.at < p.coveredFrom) invalid()
    sequence = e.sequence
    if (e.kind === 'queue') {
      if (!['observation', 'start'].includes(e.lane as string) || !['queued', 'began', 'released', 'removed'].includes(e.stage as string) ||
          !label(e.dependency) || (e.agentSessionId !== undefined || e.operationId !== undefined) && (!label(e.agentSessionId) || !label(e.operationId)) ||
          e.waitedMs !== undefined && !integer(e.waitedMs) || e.requeued !== undefined && typeof e.requeued !== 'boolean' ||
          e.outcome !== undefined && !['waiting', 'deferred', 'finished', 'progress', 'stalled'].includes(e.outcome as string)) invalid()
      sample(e.sample)
    } else if (e.kind === 'continuation') {
      if (![e.agentSessionId, e.operationId, e.attemptOperationId, e.runId].every(label) || !continuationPhases.includes(e.phase as ContinuationPhase)) invalid()
    } else if (e.kind !== 'receipt' ||
      ![e.agentSessionId, e.operationId, e.attemptOperationId, e.previousRunId, e.reason].every(label) ||
      !['pending', 'starting', 'resumed', 'reattachable', 'unavailable', 'conflict', 'retired'].includes(e.status as string) ||
      !['start', 'frontend', 'initialization', 'operation'].includes(e.action as string) ||
      [e.newRunId, e.errorCode, e.supervisionReason].some(v => v !== undefined && !label(v)) ||
      [e.attemptCount, e.attemptLimit, e.nextActionAt].some(v => v !== undefined && !integer(v)) ||
      e.phase !== undefined && !['observing', 'retry-wait', 'paused', 'settled', 'cancelled'].includes(e.phase as string) ||
      e.process !== undefined && !['running', 'exited', 'interrupted', 'unknown'].includes(e.process as string) ||
      e.continuation !== undefined && !continuationPhases.includes(e.continuation as ContinuationPhase) ||
      typeof e.hasError !== 'boolean' || typeof e.contextConfirmed !== 'boolean') invalid()
  }
  return value as RecoveryActivitySnapshot
}
