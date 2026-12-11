import type { AgentMuxSpaceMutationReport } from '@agentmux/core/control'
import { takeoverRecipientExited } from '@agentmux/core/agent-takeover'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { useAppStore } from '../store'
import { api } from './api'
import { mintObjectId } from '@agentmux/core/object-id'
import type { TakeoverSource } from './session-takeover'
import type { AgentMuxAgentStopReceipt } from '@agentmux/core'

import { agentOperationKey, agentOperationsForSubject, canDismissTakeoverCardFeedback, isRetainedTakeoverRecord, takeoverCreationNotApplied, takeoverDelivery, withoutCancellationFeedback, type AgentOperationFeedback } from './agent-operation'
import { agentMenuSession, type retainAgentMenuTarget } from './agent-menu-target'
import { originalSessionRestart } from './session-original-recovery'
export { agentOperationKey, restoredAgentOperations } from './agent-operation'
export type { AgentOperationFeedback, AgentOperationKind, AgentOperationPhase, AgentOperationReferences, AgentOperationSubject } from './agent-operation'

/** Retained client intent and last observation, never a second lifecycle authority. */
export function beginAgentOperation(operation: AgentOperationFeedback): AgentOperationFeedback {
  const key = agentOperationKey(operation), held = useAppStore.getState().agentOperations[key]
  if (held) return held
  useAppStore.setState(state => ({ agentOperations: { ...state.agentOperations, [key]: operation } }))
  return operation
}

/** A Club preparation becomes its one frozen Core request in this same original client reference. */
export function retainTakeoverRequest(operation: Extract<AgentOperationFeedback, { kind: 'takeover' }>, source: TakeoverSource) {
  const key = agentOperationKey(operation)
  let retained = operation
  useAppStore.setState(state => {
    const held = state.agentOperations[key]
    if (!held || held.kind !== 'takeover') throw new Error('The original Takeover reference is unavailable. Its request was not replaced.')
    if (held.takeoverSource.coreRequest && JSON.stringify(held.takeoverSource.coreRequest) !== JSON.stringify(source.coreRequest))
      throw new Error('The original Takeover request is already frozen. Keep its exact source, destination and Agent.')
    if (held.takeoverSource.coreRuntimeId && held.takeoverSource.coreRuntimeId !== source.coreRuntimeId)
      throw new Error('The original Takeover belongs to another Runtime. Keep its retained identity.')
    const { cardFeedbackDismissed, ...original } = held
    retained = { ...original, takeoverSource: source,
      ...(cardFeedbackDismissed && held.takeoverSource.coreRequest ? { cardFeedbackDismissed } : {}) }
    return { agentOperations: { ...state.agentOperations, [key]: retained } }
  })
  return retained
}

export function updateAgentOperation(operation: AgentOperationFeedback, patch: Partial<Pick<AgentOperationFeedback, 'phase' | 'message' | 'canContinue' | 'report' | 'creationFailure'>> & { confirmedForkChildId?: string }) {
  const key = agentOperationKey(operation)
  useAppStore.setState(state => {
    const held = state.agentOperations[key]
    const regresses = held && patch.phase && patch.phase !== held.phase &&
      (held.phase === 'cancelled' || held.phase === 'retired' || held.phase === 'succeeded' && !(held.kind !== 'stop' && patch.phase === 'retired'))
    const delivery = held?.kind === 'takeover' && patch.report && takeoverDelivery(held)
    return held && !regresses
      ? { agentOperations: { ...state.agentOperations, [key]: { ...held, ...patch,
        ...(delivery ? { deliveredTo: delivery.key } : {}),
        ...(held.kind === 'takeover' && held.cancellation && held.message ? { message: held.message } : {}) } } } : state
  })
}

export function dismissAgentOperation(operation: AgentOperationFeedback) {
  const key = agentOperationKey(operation)
  useAppStore.setState(state => {
    const held = state.agentOperations[key]
    if (held?.kind === 'takeover' && held.cancellation?.settlingFeedback) {
      const cancellation = withoutCancellationFeedback(held.cancellation)
      return { agentOperations: { ...state.agentOperations, [key]: { ...held, cancellation } } }
    }
    if (held?.phase !== 'succeeded' || isRetainedTakeoverRecord(held) || held.kind === 'takeover' && held.cancellation) return state
    // Keep the confirmed result for this Desktop lifetime so another visible
    // occurrence cannot recreate an unresolved badge from the original intent.
    if (held.kind === 'fork') return held.feedbackDismissed ? state : {
      agentOperations: { ...state.agentOperations, [key]: { ...held, feedbackDismissed: true } }
    }
    const { [key]: _finished, ...agentOperations } = state.agentOperations
    return { agentOperations }
  })
}

/** One read for a visible retained Fork, shared by its card and Region. */
export function checkRetainedFork(operation: AgentOperationFeedback) {
  const key = agentOperationKey(operation)
  const state = useAppStore.getState(), held = state.agentOperations[key]
  if (held?.kind !== 'fork' || held.receiptRead !== 'needed') return
  useAppStore.setState({ agentOperations: { ...state.agentOperations, [key]: { ...held, receiptRead: 'attempted' } } })
  void inspectAgentOperation(held)
}

export function dismissTakeoverCardFeedback(operation: AgentOperationFeedback) {
  const key = agentOperationKey(operation)
  useAppStore.setState(state => {
    const held = state.agentOperations[key]
    if (held?.kind !== 'takeover' || held.cardFeedbackDismissed || !canDismissTakeoverCardFeedback(held)) return state
    return { agentOperations: { ...state.agentOperations, [key]: { ...held, cardFeedbackDismissed: true } } }
  })
}

export function settleAgentCreation(operation: AgentOperationFeedback, report: AgentMuxSpaceMutationReport) {
  const current = useAppStore.getState().agentOperations[agentOperationKey(operation)]
  if (takeoverCreationNotApplied(current) && (report.requestId !== operation.operationId ||
      report.outcome === 'unknown' && !report.agent && !report.to)) return
  if (report.requestId !== operation.operationId) {
    updateAgentOperation(operation, { phase: 'unconfirmed', message: '返回结果不属于原创建请求，请核对原操作。' })
    return
  }
  const closeOperation = report.agent?.takeover?.source.closeOperationId
  const transferOperation = report.agent?.takeover?.source.automationOperationId
  if (closeOperation && !report.sourceStop && current?.report?.sourceStop?.operationId === closeOperation && current.report.requestId === report.requestId)
    report = { ...report, sourceStop: current.report.sourceStop }
  if (transferOperation && !report.automationTransfer && current?.report?.automationTransfer?.operationId === transferOperation && current.report.requestId === report.requestId)
    report = { ...report, automationTransfer: current.report.automationTransfer }
  const opened = report.outcome === 'opened'
  const exited = operation.kind === 'takeover' && takeoverRecipientExited(report.agent?.takeoverRecipient)
  updateAgentOperation(operation, { report, creationFailure: undefined, phase: opened && !exited && (!closeOperation || report.sourceStop) && (!transferOperation || report.automationTransfer) ? 'succeeded'
    : opened || report.outcome === 'partial' ? 'partial' : report.outcome === 'retired' ? 'retired' : 'unconfirmed',
    message: report.issues.map(issue => issue.message).join('\n') ||
      (report.outcome === 'retired' ? '这次创建的 Agent 后已关闭，原工作仍保留。' : undefined) })
}

/** Core can join a pre-existing Stop; keep its canonical identity and each original caller. */
export function acceptAgentStopReceipt(operation: Extract<AgentOperationFeedback, { kind: 'stop' }>, receipt: AgentMuxAgentStopReceipt | import('@agentmux/core').TerminalControlReceipt | undefined): receipt is AgentMuxAgentStopReceipt {
  const control = operation.control
  if (!receipt || !('agentSessionId' in receipt) || receipt.agentSessionId !== control.agentSessionId || receipt.expectedRun.runId !== control.run.runId ||
    receipt.operationId !== operation.operationId && receipt.admission !== 'retained' && receipt.admission !== 'joined') {
    updateAgentOperation(operation, { phase: 'unconfirmed', message: '停止回执尚未确认；原 Session、历史与草稿保留。' })
    return false
  }
  const key = agentOperationKey(operation)
  useAppStore.setState(state => {
    const held = state.agentOperations[key]
    if (!held) return state
    const canonical = { ...held, operationId: receipt.operationId, phase: 'succeeded' as const, message: undefined }
    const canonicalKey = agentOperationKey(canonical), previous = state.agentOperations[canonicalKey]
    const callerOperationIds = [...new Set([...(previous?.callerOperationIds ?? []), ...(held.callerOperationIds ?? []), operation.operationId])]
      .filter(id => id !== receipt.operationId)
    const { [key]: _caller, ...references } = state.agentOperations
    return { agentOperations: { ...references, [canonicalKey]: { ...canonical, callerOperationIds } } }
  })
  return true
}

type RestartOperation = Extract<AgentOperationFeedback, { kind: 'restart' }>
const restartReads = new Map<string, Promise<void>>()
const restartWrites = new Map<string, Promise<void>>()

/** A confirmed restart outlives its confirmation and rereads only its exact original operation. */
function restartSessionInBackground(operation: RestartOperation, mode: 'submit' | 'inspect' | 'continue'): Promise<void> {
  const key = agentOperationKey(operation)
  const reading = mode === 'inspect'
  const flights = reading ? restartReads : restartWrites
  const flight = flights.get(key)
  if (flight) return flight
  const held = useAppStore.getState().agentOperations[key]
  if (mode === 'submit' && held || mode === 'continue' && (held?.kind !== 'restart' || !held.canContinue)) return Promise.resolve()
  const original = beginAgentOperation(operation) as RestartOperation
  if (!reading) updateAgentOperation(original, { phase: 'pending', canContinue: false, message: undefined })
  const current = () => useAppStore.getState().agentOperations[key]
  const started = current()
  function canPublish(terminal: boolean) {
    const latest = current()
    return latest && latest.phase !== 'succeeded' && latest.phase !== 'failed' &&
      (!reading || terminal || (!restartWrites.has(key) && latest === started))
  }
  const request = Promise.resolve().then(async () => {
    try {
      const result = await useAppStore.getState().restartSession(original.control, original.operationId, mode === 'inspect')
      if (!canPublish(result.phase === 'restarted' || result.phase === 'failed')) return
      updateAgentOperation(original, {
        phase: result.phase === 'restarted' ? 'succeeded' : result.phase === 'failed' ? 'failed'
          : (result.phase === 'stopping' || result.phase === 'starting') && !result.canRetry ? 'pending' : 'unconfirmed',
        canContinue: mode === 'inspect' && result.canRetry && result.phase !== 'failed' && result.phase !== 'restarted',
        message: result.detail ?? (result.phase === 'not-found' ? '原工作区暂未找到这次重启。会话与草稿已保留。' : undefined)
      })
    } catch (error) {
      if (canPublish(false)) updateAgentOperation(original, { phase: 'unconfirmed', canContinue: false, message: presentError(error) })
    }
  }).finally(() => flights.delete(key))
  flights.set(key, request)
  return request
}

export function inspectRetainedRestart(session: NonNullable<ReturnType<typeof agentMenuSession>>): boolean {
  const state = useAppStore.getState()
  const control = session.control
  const operations = agentOperationsForSubject(state.agentOperations, control)
  const held = operations.find(operation => operation.kind === 'restart' && operation.control.run.runId === control.run.runId &&
    (operation.phase === 'pending' || operation.phase === 'unconfirmed'))
  if (held?.kind === 'restart') {
    if (!held.canContinue) void restartSessionInBackground(held, 'inspect')
    return true
  }
  try {
    const original = originalSessionRestart(session)
    if (!original || operations.some(operation => operation.kind === 'restart' &&
      operation.operationId === original.operationId && (operation.phase === 'failed' || operation.phase === 'succeeded'))) return false
    void restartSessionInBackground({ kind: 'restart', operationId: original.operationId,
      control: { ...control, run: original.previousRun }, subject: { hostId: control.hostId, agentSessionId: control.agentSessionId },
      phase: 'unconfirmed', startedAt: Date.now() }, 'inspect')
  } catch (error) {
    state.reportError(error, { kind: 'indeterminate', subject: control })
  }
  return true
}

export function submitSessionRestart(target: ReturnType<typeof retainAgentMenuTarget>, operationId: string) {
  // Claim the existing exact request if another presentation submitted while this one was open.
  const session = agentMenuSession(useAppStore.getState().sessions, target)
  if (session && inspectRetainedRestart(session)) return
  const control = target.control
  return restartSessionInBackground({ kind: 'restart', operationId, control,
    subject: { hostId: control.hostId, agentSessionId: control.agentSessionId }, phase: 'pending', startedAt: Date.now() }, 'submit')
}

export function continueSessionRestart(operation: RestartOperation) {
  return restartSessionInBackground(operation, 'continue')
}

/** Check reads the exact original owner; it never sends Stop or creates an Agent. */
export function inspectAgentOperation(operation: AgentOperationFeedback) {
  if (operation.kind !== 'fork') return readAgentOperation(operation)
  const key = agentOperationKey(operation), inFlight = forkReceiptReads.get(key)
  if (inFlight) return inFlight
  const read = readAgentOperation(operation).finally(() => forkReceiptReads.delete(key))
  forkReceiptReads.set(key, read)
  return read
}

const forkReceiptReads = new Map<string, Promise<void>>()

async function readAgentOperation(operation: AgentOperationFeedback) {
  const key = agentOperationKey(operation), started = useAppStore.getState().agentOperations[key]
  if (!started) return
  const stillCurrent = () => useAppStore.getState().agentOperations[key] === started
  try {
    if (operation.kind === 'restart') return await restartSessionInBackground(operation, 'inspect')
    if (operation.kind === 'source-close') {
      const { inspectSourceWorkbenchClose } = await import('./source-workbench-close-background')
      await inspectSourceWorkbenchClose(operation)
      return
    }
    if (operation.kind === 'stop') {
      const inspected = await api.sessions.inspectStop(operation.control, operation.operationId)
      if (!stillCurrent()) return
      const originalNotAdmitted = inspected.phase === 'not-requested' && inspected.operationIdMatched === false && inspected.canRetry
      if ((!originalNotAdmitted && inspected.operationIdMatched !== true) ||
          inspected.agentSessionId !== operation.control.agentSessionId || inspected.expectedRun.runId !== operation.control.run.runId) {
        updateAgentOperation(operation, { phase: 'unconfirmed', canContinue: false, message: '原操作结果尚未确认，保留原 Session 与工作面。' })
        return
      }
      updateAgentOperation(operation, { phase: inspected.phase === 'retired' ? 'succeeded'
        : inspected.phase === 'stopping' && !inspected.failure ? 'pending' : 'unconfirmed',
        canContinue: inspected.canRetry, message: inspected.failure?.message })
      return
    }
    if (operation.kind === 'takeover') {
      if (operation.takeoverSource.existingDelivery) {
        const { runExistingTakeover } = await import('./existing-takeover')
        if (stillCurrent()) await runExistingTakeover(operation, 'inspect')
        return
      }
      if (started.kind === 'takeover' && (started.cancellation || started.takeoverSource.coreRequest)) {
        const { inspectTakeoverCancellation, recoverTakeoverCancellation } = await import('./session-takeover-cancellation')
        if (started.cancellation) {
          await inspectTakeoverCancellation(started)
          return
        }
        if (await recoverTakeoverCancellation(started) || !stillCurrent()) return
      }
      if (operation.takeoverSource.clubPreparation && !operation.takeoverSource.coreRequest) {
        const { inspectTakeoverClub } = await import('./session-takeover')
        const topic = await inspectTakeoverClub(operation.takeoverSource)
        if (stillCurrent()) updateAgentOperation(operation, { phase: topic ? 'partial' : 'unconfirmed',
          message: topic ? '已确认原 Club 及其工作面。可在原 Agent 的 Promotion 继续同次晋升。' : '原 Club 准备尚未确认。可在原 Agent 的 Promotion 继续同次晋升。' })
        return
      }
      const { inspectTakeoverOperation } = await import('./session-takeover')
      const report = await inspectTakeoverOperation(operation.takeoverSource, operation.operationId)
      if (stillCurrent()) settleAgentCreation(operation, report)
      return
    }
    const result = await useAppStore.getState().executeControl({ schemaVersion: 5,
      requestId: `operation-inspect:${mintObjectId()}`, operation: 'space.inspect', target: { requestId: operation.operationId } })
    if (!stillCurrent()) return
    if (result.operation !== 'space.inspect' || result.request && result.request.requestId !== operation.operationId)
      throw new Error('返回结果不属于原创建请求，请核对原操作。')
    const report = result.request?.report
    if (report) {
      settleAgentCreation(operation, report)
      if (report.agent || report.outcome === 'retired' || operation.kind !== 'fork') return
    }
    if (operation.kind === 'fork') {
      // An older request may only have a creation receipt at the Agent's original owner.
      const hostId = operation.subject.hostId
      const observed = useAppStore.getState().agentOperations[key]
      if (observed?.kind !== 'fork' || observed.phase === 'succeeded' || observed.phase === 'retired') return
      const childId = observed.confirmedForkChildId ?? await api.sessions.resolveCreationSessionId(hostId, operation.operationId)
      const child = await api.sessions.creation(hostId, childId)
      if (useAppStore.getState().agentOperations[key] !== observed) return
      const original = child.kind === 'retired-agent' ? child.history : child.kind === 'agent' ? child : undefined
      const sourceId = operation.subject.agentSessionId
      if (sourceId && child.hostId === hostId && child.agentSessionId === childId && childId !== sourceId &&
        original?.forkedFrom?.agentSessionId === sourceId && original.creation?.createOperationId === operation.operationId &&
        original.creation.persistence !== 'unconfirmed' && !original.creation.failure) {
        if (child.kind === 'retired-agent') {
          updateAgentOperation(operation, { phase: 'retired', confirmedForkChildId: childId,
            message: '子 Agent 已创建，后来已关闭。原放置回执仍待核对。' })
          return
        }
        updateAgentOperation(operation, { phase: 'partial', confirmedForkChildId: childId,
          message: '原创建回执已确认。原空间操作结果仍待核对。' })
        return
      }
      if (observed.confirmedForkChildId) return
    }
    if (!report && stillCurrent()) updateAgentOperation(operation, { phase: 'unconfirmed', message: '原操作尚未确认；检查不会重新创建 Agent。' })
  } catch (error) {
    if (stillCurrent() && takeoverCreationNotApplied(started)) {
      useAppStore.getState().reportError(error instanceof Error ? error : new Error(String(error)))
      return
    }
    if (stillCurrent()) updateAgentOperation(operation, {
      ...(started.phase === 'succeeded' || started.phase === 'retired' || started.kind === 'fork' && started.confirmedForkChildId
        ? {} : { phase: 'unconfirmed' as const }), message: presentError(error)
    })
  }
}
