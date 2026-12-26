import { agentInteractionAwaitsAnswer } from '@agentmux/core/agent-interaction-state'
import { turnWorking } from './activity-working-state.js'
import { isNeedsYouState } from './attention-vocabulary.js'
import type { AgentDisplayState, AgentMuxInteractionRequest, AgentMuxRunState, AgentStatus } from '@agentmux/core'
import { isAgentActivityStatusSource, type AgentObservation } from '@agentmux/core/agent-status'
import type { AgentMuxAgentRecoveryPresentation } from '@agentmux/core/control'
import type { AgentMuxContinuityOperation } from '@agentmux/core/agent-session-recovery'

export type AgentPresentationFacts = {
  kind: 'agent' | 'terminal'; processState: AgentMuxRunState
  status: Pick<AgentStatus, 'state' | 'detail'> & { exitReason?: string }
  runUnobserved?: boolean; pendingInteraction?: AgentMuxInteractionRequest | undefined; currentActivity?: unknown
}
export type AgentPresentationBucket = 'attention' | 'working' | 'results' | 'idle'
/** A request remains visible through activity and connection changes. Answerability is checked separately. */
export function needsYou(session: Pick<AgentPresentationFacts, 'status' | 'pendingInteraction'>): boolean {
  return agentInteractionAwaitsAnswer(session.pendingInteraction) || isNeedsYouState(session.status.state)
}

/** Presentation consumes typed Core facts. It never qualifies input or controls a Run. */
export function agentPresentationBucket(session: AgentPresentationFacts, observation: AgentObservation | undefined,
  hasCurrentResult: boolean): AgentPresentationBucket {
  const state = session.status.state
  if (needsYou(session) || state === 'error') return 'attention'
  if (session.runUnobserved || session.processState !== 'running') return 'idle'
  if (observation?.semantic === 'active' || turnWorking(state) && (state === 'starting' || session.kind !== 'agent')) return 'working'
  if (hasCurrentResult && state === 'done' && !session.currentActivity) return 'results'
  return 'idle'
}
const statusLabels = {
  en: {
    error: 'Failed', pending: 'Request pending', blocked: 'Blocked', waiting: 'Needs reply', idle: 'Idle',
    unknown: 'Status unknown', shell: 'Shell open', disconnected: 'Disconnected', exited: 'Exited', stopped: 'Stopped',
    starting: 'Starting', working: 'Working', unobserved: 'Run not observed', interrupted: 'Interrupted',
    stale: 'Activity signal expired', unconfirmed: 'Activity not confirmed', unsupported: 'Activity not reported'
  },
  zh: {
    error: '失败', pending: '请求待处理', blocked: '遇到阻碍', waiting: '需要回复', idle: '空闲',
    unknown: '状态未知', shell: '终端已打开', disconnected: '连接已断开', exited: '已退出', stopped: '已停止',
    starting: '正在启动', working: '工作中', unobserved: '未观测到运行状态', interrupted: '已中断',
    stale: '活动信号已过期', unconfirmed: '活动待确认', unsupported: '未报告活动'
  }
}
export function agentStatusLabel(session: Pick<AgentPresentationFacts, 'kind' | 'status' | 'pendingInteraction'>,
  language: keyof typeof statusLabels = 'en'): string {
  const state = session.status.state, label = statusLabels[language]
  return state === 'error' ? label.error : agentInteractionAwaitsAnswer(session.pendingInteraction) ? label.pending
    : state === 'blocked' ? label.blocked : state === 'waiting' ? label.waiting
      : state === 'done' ? label.idle : state === 'running' ? session.kind === 'agent' ? label.unknown : label.shell
        : state === 'disconnected' ? label.disconnected : state === 'exited' ? session.kind === 'terminal' && session.status.exitReason !== 'user-stopped' ? label.exited : label.stopped
          : state === 'starting' ? label.starting : label.working
}
/** Explanatory copy only; a historical work signal cannot prove current activity. */
export function activityObservationPresentation(observation: AgentObservation, observationAvailable = true,
  sourceConflict?: 'ambiguous' | 'changed'): { label: string; detail: string } | null {
  if (!observation.reason) return null
  const last = observation.lastKnownActivity
  const confirmed = last ? `Last confirmed ${last.state} · ${new Date(last.observedAt).toLocaleString()}` : 'Last confirmed activity unavailable'
  const [label, explanation] = sourceConflict === 'ambiguous'
    ? ['Multiple conversations', 'Choose a conversation to track activity']
    : sourceConflict === 'changed'
      ? ['Conversation changed', 'Check the current conversation to track activity']
      : observation.reason === 'activity-stale'
        ? [statusLabels.en.stale, 'The last work signal is out of date; current work is unknown']
        : [statusLabels.en.unconfirmed, 'No current work signal has been received']
  return { label, detail: `${explanation} · ${confirmed} · ${observationAvailable
      ? `Run ${observation.process} · Prompt readiness ${observation.readiness}` : `Last observed Run ${observation.process} · Current input availability unconfirmed`}` }
}
export function agentPresentationState(session: AgentPresentationFacts, observation: AgentObservation | undefined,
  hasCurrentResult: boolean, language: keyof typeof statusLabels = 'en'): { bucket: AgentPresentationBucket; state: AgentDisplayState; stateLabel: string } {
  const bucket = agentPresentationBucket(session, observation, hasCurrentResult), activity = observation?.semantic
  const label = statusLabels[language]
  const stateLabel = session.runUnobserved && bucket === 'idle' ? label.unobserved
    : session.processState === 'interrupted' && bucket === 'idle' ? label.interrupted
      : session.processState === 'running' && bucket === 'idle' && observation?.semantic === 'unknown'
        ? observation.reason === 'activity-stale' ? label.stale : label.unconfirmed
        : session.processState === 'running' && bucket === 'idle' && activity === 'unsupported' ? label.unsupported
          : session.processState === 'running' && bucket === 'idle' && activity === 'idle' ? label.idle
            : bucket === 'working' && activity === 'active' ? label.working : agentStatusLabel(session, language)
  const state = bucket === 'working' && activity === 'active' ? 'working'
    : session.status.state === 'working' && activity !== 'active' || bucket === 'idle' && activity === 'idle' && session.currentActivity ? 'running' : session.status.state
  return { bucket, state, stateLabel }
}


/** Task facts can outlive a Run. A prior Working signal cannot describe an ended or unobserved process. */
export function focusTaskPresentation(session: AgentPresentationFacts & {
  semanticStatus?: Pick<AgentStatus, 'state' | 'source' | 'idleEvidenceConsumed'> | undefined
  retainedTaskIdle?: true | undefined
}, observation: AgentObservation | undefined, hasCurrentResult: boolean): ReturnType<typeof agentPresentationState> {
  const state = agentPresentationState(session, observation, hasCurrentResult)
  if (session.kind !== 'agent' || session.processState === 'running' && !session.runUnobserved) return state
  const semantic = session.semanticStatus
  const idle = !session.currentActivity && (session.retainedTaskIdle || semantic?.state === 'done' &&
    isAgentActivityStatusSource(semantic.source) && !semantic.idleEvidenceConsumed)
  if (state.bucket === 'attention' && (!idle || needsYou(session))) return state
  if (idle) return hasCurrentResult ? { bucket: 'results', state: 'done', stateLabel: 'Result' } : { bucket: 'idle', state: 'done', stateLabel: 'Idle' }
  if (session.status.exitReason === 'user-stopped') return state
  return { bucket: 'idle', state: session.status.state === 'exited' ? 'exited' : 'disconnected',
    stateLabel: session.runUnobserved ? 'Run not observed' : 'Activity not confirmed' }
}

/** Recovery badges reflect the exact read-only Core decision. */
export function focusRecoveryState(sessionId: string, runId: string, process: AgentMuxRunState, runUnobserved: boolean,
  operation: Pick<AgentMuxContinuityOperation, 'agentSessionId' | 'previousRun' | 'newRun' | 'kind' | 'reason'> | undefined
): AgentMuxAgentRecoveryPresentation | undefined {
  const exact = operation?.agentSessionId === sessionId && (operation.newRun ?? operation.previousRun).runId === runId ? operation : undefined
  if (exact?.kind === 'starting') return 'restoring'
  if (runUnobserved) return 'unconfirmed'
  if (process === 'running') return
  if (exact?.kind === 'pending') {
    if (exact.reason === 'intent-cancelled') return
    if (exact.reason === 'runtime-unverified' || exact.reason === 'provider-unverified' ||
        exact.reason === 'operation-unconfirmed' || exact.reason === 'lifecycle-unverified') return 'unconfirmed'
    return 'pending'
  }
  if (exact?.kind === 'unavailable' || exact?.kind === 'conflict') return 'failed'
  if (process === 'interrupted') return 'unconfirmed'
}

export const focusRecoveryLabel: Record<AgentMuxAgentRecoveryPresentation, string> = {
  pending: 'Pending resume', restoring: 'Restoring', failed: 'Recovery failed', unconfirmed: 'Recovery unconfirmed'
}
