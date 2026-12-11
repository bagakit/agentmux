import type { AgentMuxCreationFailure, AgentMuxSpaceMutationReport } from '@agentmux/core/control'
import type { AgentSessionControl } from '../../../shared/contracts'
import type { TakeoverSource } from './session-takeover'
import type { AgentTakeoverCancellationInput, AgentTakeoverCancellationResult } from '@agentmux/core/agent-takeover'
import type { SpaceCloseApply, SpaceClosePrepare } from '@agentmux/core/space-close'
import type { SourceWorkbenchCloseDestination, SourceWorkbenchCloseMember } from '../../../shared/source-workbench-close'

export type AgentOperationSubject = { hostId: string; agentSessionId?: string | undefined; regionId?: string | undefined }
export type AgentOperationKind = 'stop' | 'restart' | 'source-close' | 'takeover' | 'fork'
export type AgentOperationPhase = 'pending' | 'succeeded' | 'partial' | 'retired' | 'failed' | 'unconfirmed' | 'cancelled'
export type TakeoverCancellation = {
  input: AgentTakeoverCancellationInput
  pending: boolean
  dispatch: 'not-submitted' | 'unconfirmed'
  result?: AgentTakeoverCancellationResult
  issue?: string | undefined
  settlingFeedback?: true
}
type OperationBase = {
  operationId: string; subject: AgentOperationSubject; startedAt: number
  phase: AgentOperationPhase; message?: string | undefined; canContinue?: boolean | undefined
  report?: AgentMuxSpaceMutationReport
  creationFailure?: AgentMuxCreationFailure | undefined
  /** A retained Core Stop may answer with its original id, preserving the callers that joined it. */
  callerOperationIds?: string[]
}
export type AgentOperationFeedback = OperationBase & (
  { kind: 'stop'; control: AgentSessionControl; inputCloseout?: true }
  | { kind: 'restart'; control: AgentSessionControl }
  | { kind: 'source-close'; close: { destination: SourceWorkbenchCloseDestination; member: SourceWorkbenchCloseMember;
    onlyMember?: true; prepared: SpaceClosePrepare; apply: SpaceCloseApply; name: string; sourceName?: string } }
  | { kind: 'takeover'; takeoverSource: TakeoverSource; cancellation?: TakeoverCancellation; cardFeedbackDismissed?: true
    /** Display-only receipt for a previous observation. Never sent to Core to advance source actions. */
    deliveredTo?: string }
  | { kind: 'fork'; admittedReference?: true; receiptRead?: 'needed' | 'attempted'; feedbackDismissed?: true; confirmedForkChildId?: string }
)
export type AgentOperationReferences = Record<string, AgentOperationFeedback>
export function takeoverCreationNotApplied(operation: AgentOperationFeedback | undefined): boolean {
  return operation?.kind === 'takeover' && operation.phase === 'failed' &&
    operation.takeoverSource.coreRequest?.operationId === operation.operationId &&
    operation.creationFailure?.operationId === operation.operationId && operation.creationFailure.disposition === 'not_applied'
}
/** Historical records have only the original read action. Active and custom actions stay in feedback. */
export function isRetainedTakeoverRecord(operation: AgentOperationFeedback): boolean {
  return operation.kind === 'takeover' && operation.phase !== 'pending' && !operation.cancellation &&
    !operation.takeoverSource.coreRequest && !operation.takeoverSource.existingDelivery && !operation.takeoverSource.clubPreparation && !operation.takeoverSource.derived
}
export const agentOperationKey = (operation: Pick<AgentOperationFeedback, 'kind' | 'operationId' | 'subject'>) =>
  JSON.stringify([operation.subject.hostId, operation.subject.agentSessionId ?? operation.subject.regionId, operation.kind, operation.operationId])

export function takeoverDelivery(operation: Extract<AgentOperationFeedback, { kind: 'takeover' }>) {
  const { report, operationId, takeoverSource: { coreRuntimeId, coreRequest } } = operation
  const agent = report?.agent, owner = agent?.takeover?.destination.owner.runtimeId
  const recipient = agent?.takeoverRecipient
  if (report?.requestId !== operationId || coreRequest?.operationId !== operationId || agent?.createOperationId !== operationId ||
      !owner || coreRuntimeId && coreRuntimeId !== owner || !agent.runId || agent.createdRun?.runId !== agent.runId ||
      recipient && recipient.run.runId !== agent.runId) return
  const key = JSON.stringify([operationId, owner, agent.hostId, agent.agentSessionId, agent.runId])
  const confirmed = recipient?.handoff === 'confirmed' && recipient.run.state === 'running'
  if (confirmed || operation.deliveredTo === key) return { key, ready: confirmed && operation.phase === 'partial' }
}

export function canDismissTakeoverCardFeedback(operation: Extract<AgentOperationFeedback, { kind: 'takeover' }>): boolean {
  const result = operation.cancellation?.result
  return result?.outcome === 'created' && result.diskDurability === 'confirmed' ||
    (!operation.cancellation && operation.takeoverSource.clubPreparation?.operationId === operation.operationId &&
      ['partial', 'unconfirmed', 'failed'].includes(operation.phase))
}

export function isDurableTakeoverCancellation(result: AgentTakeoverCancellationResult | undefined): boolean {
  return result?.outcome === 'cancelled' && result.diskDurability === 'confirmed'
}
export function withoutCancellationFeedback(cancellation: TakeoverCancellation): TakeoverCancellation {
  const { settlingFeedback: _transient, ...retained } = cancellation
  return retained
}

const bySubject = new WeakMap<AgentOperationReferences, Map<string, AgentOperationFeedback[]>>()
const retained = new WeakMap<AgentOperationReferences, AgentOperationReferences>()
const subjectKey = (subject: AgentOperationSubject) => JSON.stringify([subject.hostId,
  subject.agentSessionId ? 'agent' : 'region', subject.agentSessionId ?? subject.regionId])
const empty: AgentOperationFeedback[] = []
/** Index changes only with operation references, never with unrelated Session bytes. */
export function agentOperationsForSubject(operations: AgentOperationReferences, subject: AgentOperationSubject) {
  let index = bySubject.get(operations)
  if (!index) {
    index = new Map()
    for (const operation of Object.values(operations)) {
      const keys = [subjectKey(operation.subject)]
      if (operation.subject.agentSessionId && operation.subject.regionId) keys.push(subjectKey({ hostId: operation.subject.hostId, regionId: operation.subject.regionId }))
      for (const key of keys) {
        const list = index.get(key) ?? []
        list.push(operation); index.set(key, list)
      }
    }
    bySubject.set(operations, index)
  }
  return index.get(subjectKey(subject)) ?? empty
}

/** Confirmed completion needs only its finite decoration, not a durable unresolved intent. */
export function persistedAgentOperations(operations: AgentOperationReferences): AgentOperationReferences {
  let projection = retained.get(operations)
  if (!projection) {
    projection = Object.fromEntries(Object.entries(operations)
      .filter(([, operation]) => !(operation.kind === 'fork' && operation.admittedReference) &&
        (operation.phase !== 'succeeded' || isRetainedTakeoverRecord(operation) || operation.kind === 'takeover' && operation.cancellation))
      .map(([key, operation]) => [key, operation.kind === 'takeover' && operation.cancellation?.settlingFeedback
        ? { ...operation, cancellation: withoutCancellationFeedback(operation.cancellation) } : operation]))
    retained.set(operations, projection)
  }
  return projection
}

/** A restored reference proves an earlier intent, not a still-running operation. */
export function restoredAgentOperations(operations: AgentOperationReferences | undefined): AgentOperationReferences {
  return Object.fromEntries(Object.entries(operations ?? {}).map(([key, operation]) => {
    if (operation.kind === 'fork') return [key, { ...operation, receiptRead: 'needed' as const,
      phase: operation.phase === 'pending' ? 'unconfirmed' : operation.phase }]
    if (operation.kind === 'source-close' && (operation.phase === 'failed' || operation.phase === 'partial'))
      return [key, { ...operation, canContinue: false }]
    if (operation.kind === 'takeover' && operation.cancellation) {
      const result = operation.cancellation.result
      return [key, { ...operation, canContinue: false,
        phase: result?.outcome === 'cancelled' ? 'cancelled' : 'unconfirmed',
        cancellation: { ...withoutCancellationFeedback(operation.cancellation), pending: false },
        message: operation.message ?? (result?.outcome === 'cancelled' ? '这次接手已取消，原工作仍保留。' : '原接手和取消请求已保留，请核对取消结果。') }]
    }
    if (takeoverCreationNotApplied(operation)) return [key, operation]
    return [key, { ...operation, phase: 'unconfirmed', canContinue: false, message: operation.message ?? '原操作已保留，需核对当前结果。' }]
  }))
}
