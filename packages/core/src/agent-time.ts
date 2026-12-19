import { isAgentActivityStatusSource } from './agent-status-freshness.js'
import type { AgentDisplayState, AgentMuxAgentSession, AgentMuxEvidenceSource, AgentTimelineItem, AgentTimelineSnapshot } from './types.js'

type TaskState = {
  source: AgentMuxEvidenceSource
  state: AgentDisplayState
  stateEnteredAt?: number | undefined
  nativeTurnId?: string | undefined
  observedAt?: number | undefined
  aggregateActivityAt?: number | undefined
}
type Timeline = Pick<AgentTimelineSnapshot, 'agentSessionId' | 'sourceHostId' | 'items'>
type Target = Pick<AgentMuxAgentSession, 'hostId' | 'agentSessionId' | 'taskHistoryRunId'>

const taskStates: ReadonlySet<AgentDisplayState> = new Set(['working', 'waiting', 'blocked', 'done', 'error'])

type FutureTime = (at: number) => void

/** A cached reader can expire when an otherwise valid observation becomes current. */
export function isKnownAgentTime(at: number | null | undefined, now: number, onFuture?: FutureTime): at is number {
  if (at == null || !Number.isSafeInteger(at) || at <= 0) return false
  if (at > now) onFuture?.(at)
  return at <= now
}

export function agentTaskStateTime(activity: TaskState | undefined, now = Date.now(), onFuture?: FutureTime): number | undefined {
  if (!activity || !isAgentActivityStatusSource(activity.source)) return undefined
  const entry = taskStates.has(activity.state) && isKnownAgentTime(activity.stateEnteredAt, now, onFuture) ? activity.stateEnteredAt : 0
  const progress = activity.state === 'working' && activity.source === 'native-transcript' &&
    typeof activity.nativeTurnId === 'string' && activity.nativeTurnId.trim() &&
    isKnownAgentTime(activity.observedAt, now, onFuture) ? activity.observedAt : 0
  const aggregate = isKnownAgentTime(activity.aggregateActivityAt, now, onFuture) ? activity.aggregateActivityAt : 0
  return Math.max(entry, progress, aggregate) || undefined
}

/** Only a native task entering done is a delivery. A later aggregate covers activity across tasks. */
export function agentTaskCompletionTime(activity: TaskState | undefined, now = Date.now(), onFuture?: FutureTime): number | undefined {
  return activity?.state === 'done' && isAgentActivityStatusSource(activity.source) &&
    isKnownAgentTime(activity.stateEnteredAt, now, onFuture) ? activity.stateEnteredAt : undefined
}

const taskTimelineEvidence = {
  assistant_message: 'event',
  user_message: 'event',
  permission: 'event',
  tool_call: 'event',
  lifecycle: 'state',
  system_message: 'none'
} satisfies Record<AgentTimelineItem['kind'], 'event' | 'state' | 'none'>

function nativeTaskTime(item: AgentTimelineItem, now: number, onFuture?: FutureTime): number | undefined {
  if (!isAgentActivityStatusSource(item.source)) return undefined
  const evidence = taskTimelineEvidence[item.kind]
  if (evidence === 'event') return item.createdAt
  if (evidence === 'state' && item.activityState && 'state' in item.activityState) {
    return agentTaskStateTime({ source: item.source, ...item.activityState }, now, onFuture)
  }
  return undefined
}

/** Preserve original human action and reason about its submission independently of activity. */
function confirmedHumanInput(item: AgentTimelineItem): boolean {
  if (item.kind !== 'user_message' || item.authorHuman !== true || item.authorAgentSessionId || item.authorExternal) return false
  if (item.source !== 'user' && !isAgentActivityStatusSource(item.source)) return false
  if (item.status === 'complete') return true
  const delivery = item.inputSubmission?.status
  return item.status === 'recorded' && (delivery === 'admitted' || delivery === 'terminal-confirmed' || delivery === 'launch-carried')
}

/** One bounded projection from the original owner's accepted records. */
export function projectAgentTimelineTimes(target: Target, timeline: Timeline | undefined, activity?: TaskState, now = Date.now(), onFutureActivity?: FutureTime) {
  let lastActivityAt = agentTaskStateTime(activity, now, onFutureActivity) ?? 0
  let lastCompletedAt = agentTaskCompletionTime(activity, now) ?? 0
  let lastHumanInputAt = 0
  if (timeline?.agentSessionId === target.agentSessionId && (timeline.sourceHostId === undefined || timeline.sourceHostId === target.hostId)) {
    for (const item of timeline.items) {
      if (item.agentSessionId !== target.agentSessionId) continue
      if (item.kind === 'lifecycle' && target.taskHistoryRunId !== undefined &&
          item.activityState?.run.runId !== target.taskHistoryRunId) continue
      const taskAt = nativeTaskTime(item, now, onFutureActivity)
      if (isKnownAgentTime(taskAt, now, onFutureActivity)) lastActivityAt = Math.max(lastActivityAt, taskAt)
      if (item.kind === 'lifecycle' && item.activityState && 'state' in item.activityState && item.activityState.state === 'done') {
        lastCompletedAt = Math.max(lastCompletedAt, agentTaskCompletionTime({ source: item.source, ...item.activityState }, now) ?? 0)
      }
      if (isKnownAgentTime(item.createdAt, now) && confirmedHumanInput(item)) lastHumanInputAt = Math.max(lastHumanInputAt, item.createdAt)
    }
  }
  return { lastActivityAt: lastActivityAt || null, lastHumanInputAt: lastHumanInputAt || undefined,
    ...(lastCompletedAt ? { lastCompletedAt } : {}) }
}
