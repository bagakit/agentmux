import type { DesktopContinuityOperation, SessionRecoveryResult, SessionSnapshot } from '../../../shared/contracts'

/** A display-only join; an older attempt cannot explain the current Run. */
export function currentRunRecoveryOperation(session: {
  id?: string
  control?: { run: { runId: string } }
  continuity?: DesktopContinuityOperation | undefined
}): DesktopContinuityOperation | undefined {
  const operation = session.continuity
  return operation?.agentSessionId === session.id && operation?.newRun && operation.newRun.runId === session.control?.run.runId
    ? operation : undefined
}

/** An explicit request remains reachable; Core still decides the exact Runtime/fence qualification. */
export function currentUnconfirmedResumeOperation(session: SessionSnapshot): DesktopContinuityOperation | undefined {
  if (session.kind !== 'agent') return
  const operation = session.continuity
  return operation && !operation.action && operation.agentSessionId === session.control.agentSessionId &&
    operation.previousRun.runId === session.control.run.runId && ['pending', 'starting'].includes(operation.kind) &&
    operation.reason === 'operation-unconfirmed' ? operation : undefined
}

/** A current Core operation supplies copy only; it never changes recovery eligibility. */
export function agentContinuityPresentation(session: Extract<SessionSnapshot, { kind: 'agent' }>): {
  kind: 'restoring' | 'unconfirmed' | 'pending'
  title: string
  detail: string
} | null {
  const operation = session.continuity
  const decision = operation?.agentSessionId === session.id &&
    (operation.newRun ?? operation.previousRun).runId === session.control.run.runId ? operation : undefined
  if (decision?.kind === 'starting') return {
    kind: 'restoring', title: 'Restoring your session',
    detail: 'Core is restoring the original Session. Your saved conversation and draft are kept.'
  }
  // A running process does not finish a matching Core restore, but an old operation
  // must not put a healthy newer Run back into a retained-session stage.
  if (session.processState === 'running') return null
  if (session.runUnobserved || decision?.reason === 'runtime-unverified' ||
    decision?.reason === 'provider-unverified' || decision?.reason === 'operation-unconfirmed') return {
    kind: 'unconfirmed', title: 'Session state unconfirmed',
    detail: session.status.detail ?? (decision ? agentContinuityDetail(decision) : 'The saved Session is retained. Its process state is not yet confirmed.')
  }
  if (decision?.kind === 'pending') return {
    kind: 'pending', title: 'Waiting to restore', detail: agentContinuityDetail(decision)
  }
  return null
}

/** Presents a Core decision; never grants or denies recovery. */
export function agentContinuityDetail(decision?: DesktopContinuityOperation): string {
  if (!decision) return 'The original Session is kept. Core will check its exact Run before restoring; you can send your next request or use Resume.'
  switch (decision.reason) {
    case 'runtime-unverified': return 'The original Run is unverified. Keep this Session and check the original Host again.'
    case 'lifecycle-unverified': return 'Core could not confirm the original recovery preparation. Your Session is kept while Core rechecks.'
    case 'active-manual': return 'Automatic recovery of interrupted work is disabled. Use Resume or send your next request.'
    case 'active-delay': return 'Interrupted work is waiting for the configured recovery delay. You can restore it now.'
    case 'idle-window-expired': return 'The confirmed idle window has expired. Your next request or Resume restores this Session.'
    case 'idle-unknown': return 'Idle time is unknown. Your next request or Resume restores this Session.'
    case 'not-active': return 'No interrupted work or recent idle completion is confirmed. Use Resume or send your next request.'
    case 'resume-disabled': return 'Automatic resume after an ended Run is disabled. Use Resume or send your next request.'
    case 'provider-unverified': return 'The Provider recovery check is unconfirmed. The original Session is kept; check it again or restore manually.'
    case 'start-capacity': return 'Automatic recovery is queued for a start slot. Resume is available from this Session.'
    case 'operation-unconfirmed': return [decision.errorCode, decision.error].filter(Boolean).join(': ') ||
      'The original recovery result is unconfirmed. Check the same Session again; no new start or unknown input is replayed.'
    default: return decision.error ?? 'The original Session is kept. Use Resume or send your next request.'
  }
}

/** The reply belongs to one recovery call. The displayed Session may already
 * have another Run, error or view. Include no original prompt in the log. */
export function queuedRecoveryError(operationId: string, previousRunId: string,
  result: SessionRecoveryResult | undefined, original?: DesktopContinuityOperation) {
  const notApplied = original?.launchInput?.state === 'not-applied'
  const projected = result && 'session' in result ? result.session : undefined
  const reason = result && 'reason' in result ? result.reason : original?.reason
  const state = reason === 'session-run-changed' ? '原会话已切换到新的 Run。'
    : reason === 'lifecycle-busy' ? '原会话正在处理另一项恢复操作。'
    : result?.kind === 'retired' ? '原会话已结束并移出当前工作区。'
    : result?.kind === 'pending' ? '原会话的恢复尚未完成。'
    : reason === 'native-handle-unavailable' ? '尚未确认可用于续接的原生会话标识。'
    : reason === 'native-conversation-absent' ? '未找到可续接的原生会话。'
    : reason === 'start-not-applied' ? '运行环境拒绝了这次会话启动。'
    : reason === 'provider-resume-unsupported' ? '当前提供方不支持恢复原会话。'
    : reason === 'provider-unavailable' ? '原主机上的会话提供方暂不可用。'
    : result?.kind === 'unavailable' ? '原会话暂时无法恢复。'
    : projected ? '会话已返回，尚未确认原消息的投递结果。'
    : '未取得这次会话恢复的结果。'
  const message = state + (notApplied ? 'Core 已确认原消息未发送。可移至草稿，核对后再发送。'
    : '原消息已保留。请核对原投递记录，避免重复发送。')
  const detail = JSON.stringify({
    kind: result?.kind ?? 'unobserved', reason, operationId, previousRunId,
    currentRunId: result?.kind === 'conflict' ? result.currentRun?.runId : projected?.control.run.runId,
    processState: projected?.processState, evidence: result && 'evidence' in result ? result.evidence.kind : original?.evidence.kind,
    launchInputState: original?.launchInput?.state, errorCode: original?.errorCode
  })
  return Object.assign(new Error(message), { code: notApplied ? 'AGENT_PROMPT_CONDITION_CHANGED' : 'AGENT_PROMPT_INPUT_UNCONFIRMED', detail })
}
