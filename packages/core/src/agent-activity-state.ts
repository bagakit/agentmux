import type {
  AgentActivityCommit, AgentActivityObservation, AgentMuxRunRef, AgentMuxStoredAgentSession, AgentStatus, AgentTimelineItem
} from './types.js'
import { agentTaskCompletionTime, agentTaskStateTime } from './agent-time.js'
import { startsNewTaskState } from './agent-semantic-state.js'
import { hookTurnPhaseAfter } from './hook-turn-phase.js'

export function taskObservationEvidence(observation: AgentActivityObservation) {
  if (!('state' in observation.activityState)) return
  const { state, stateEnteredAt } = observation.activityState
  return { source: observation.source, state, stateEnteredAt, nativeTurnId: observation.nativeTurnId, observedAt: observation.createdAt }
}

/** Compact accepted facts independently of delivery to the history writer. */
export function priorTaskObservations(observations: Iterable<AgentActivityObservation | undefined>, now = Date.now()) {
  let task: AgentActivityObservation | undefined, completed: AgentActivityObservation | undefined
  let lastTask = 0, lastDone = 0
  for (const observation of observations) {
    if (!observation) continue
    const evidence = taskObservationEvidence(observation)
    const at = agentTaskStateTime(evidence, now) ?? 0
    const done = agentTaskCompletionTime(evidence, now) ?? 0
    if (at > lastTask) { task = observation; lastTask = at }
    if (done > lastDone) { completed = observation; lastDone = done }
  }
  return [...(task && lastTask > lastDone ? [task] : []), ...(completed ? [completed] : [])]
}

/** Only the latest and first uncommitted predecessor participate in retries. */
export function advanceAgentActivityCommit(
  previous: AgentActivityCommit | undefined,
  observation: AgentActivityObservation
): AgentActivityCommit {
  const pending = previous?.pending ?? (previous && !previous.latestCommitted ? previous.latest : undefined)
  return {
    latest: {
      ...observation,
      activityState: {
        ...observation.activityState,
        ...(previous ? { previousObservationId: previous.latest.id } : {})
      }
    },
    latestCommitted: false,
    ...(pending ? { pending } : {}),
    ...(previous ? { priorTasks: priorTaskObservations([previous.latest, previous.pending, ...previous.priorTasks ?? []]) } : {})
  }
}

/** A submission consumes idle evidence. The next task can enter done without an intervening working event. */
export function acceptsAgentActivityState(
  previous: AgentActivityCommit | undefined, run: AgentMuxRunRef, status: AgentStatus, previousStatus: AgentStatus | undefined
): boolean {
  const latest = previous?.latest.activityState
  return !latest || latest.run.runId !== run.runId || !('state' in latest) || latest.state !== status.state ||
    (status.state === 'done' && startsNewTaskState(previousStatus, status))
}

function currentNativePromptAt(session: AgentMuxStoredAgentSession) {
  const prompt = session.latestNativeUserPrompt
  return prompt?.run.runId === session.run.runId && session.nativeHandle?.kind === 'provider' &&
    prompt.nativeSessionId === session.nativeHandle.sessionId ? prompt.observedAt : undefined
}

export function supersededHookCompletion(
  original: AgentMuxStoredAgentSession, current: AgentMuxStoredAgentSession,
  receiptId: string, activityId: string, nativeTurnId: string | undefined
): boolean {
  const admission = current.promptCompletionAdmission
  const before = original.promptCompletionAdmission
  if (original.inputEpoch !== current.inputEpoch ||
      (admission?.submissionId ?? admission?.operationId) !== (before?.submissionId ?? before?.operationId)) return true
  const status = current.semanticStatus
  if (nativeTurnId && (status?.idleEvidenceConsumed && status.nativeTurnId === nativeTurnId ||
      admission?.nativeTurnCut?.previousTurnId === nativeTurnId && status?.nativeTurnId !== nativeTurnId)) return true
  const promptAt = currentNativePromptAt(current)
  const previousStop = original.terminalPromptReadiness
  const readiness = current.terminalPromptReadiness
  const reopened = current.hookReceipt?.id !== original.hookReceipt?.id && hookTurnPhaseAfter(current.hookReceipt?.lifecycleEvent) === 'in-turn' ||
    promptAt !== undefined && promptAt !== currentNativePromptAt(original) ||
    previousStop?.source === 'native-stop' && previousStop.run.runId === current.run.runId && !readiness &&
      status?.source === 'native-hook' && status.state === 'working' && status.evidenceRevision !== original.semanticStatus?.evidenceRevision
  if ((reopened || status?.nativeTurnId !== original.semanticStatus?.nativeTurnId) &&
      (!nativeTurnId || status?.nativeTurnId !== nativeTurnId)) return true
  const consumed = current.terminalPromptSubmission?.readinessEvidence
  const commit = current.activityCommit
  return current.hookReceipt?.id === receiptId ||
    readiness?.source === 'native-stop' && readiness.id === receiptId ||
    consumed?.source === 'native-stop' && consumed.id === receiptId ||
    commit?.latest.activityState.previousObservationId === activityId ||
    !!commit?.priorTasks?.some(item => item.id === activityId && item.source === 'native-hook' &&
      item.activityState.run.runId === current.run.runId && 'state' in item.activityState && item.activityState.state === 'done')
}

export function agentActivityTimelineItem(
  agentSessionId: string, observation: AgentActivityObservation
): AgentTimelineItem {
  const activity = observation.activityState
  return {
    id: observation.id, agentSessionId, kind: 'lifecycle', status: 'complete',
    source: observation.source, createdAt: observation.createdAt, updatedAt: observation.createdAt,
    title: 'state' in activity ? `Agent state: ${activity.state}` : `Run observation: ${activity.boundary}`,
    activityState: structuredClone(activity)
  }
}
