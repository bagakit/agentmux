import type { AutomationAdmission } from '@agentmux/automation'
import { decideContinuousProgress, decideFutureProgress, sessionSemanticResumeSourceRuns,
  type AgentMuxRunRef, type ContinuousProgressDecision, type ContinuousProgressLoop, type ContinuousProgressObservation,
  type ContinuousProgressTarget, type FutureProgressDecision } from '@agentmux/core'

type LoopExecutionScope = ContinuousProgressTarget & Pick<ContinuousProgressLoop, 'initialDelivery' | 'inputEpoch' | 'taskSource'>

/** Qualifies only a new occurrence; original unknown input keeps its exact frozen Run. */
export function resolveGoalLoopExecution(loop: Readonly<LoopExecutionScope>,
  session: ContinuousProgressObservation['session']): AutomationAdmission<AgentMuxRunRef> {
  if (loop.agentSessionId !== session.agentSessionId || loop.providerId !== session.providerId || loop.workspacePath !== session.workspacePath)
    return { state: 'revoked', reason: 'The observed Session differs from the original Goal Supervisor.' }
  const initial = loop.initialDelivery
  if (initial?.state !== 'confirmed')
    return { state: 'waiting', reason: 'The original Goal input is unconfirmed. Inspect its original operation.' }
  const initialRunId = initial.condition.expectedRun.runId
  if (loop.inputEpoch !== session.inputEpoch || session.run.runId !== initialRunId &&
      !sessionSemanticResumeSourceRuns(session).includes(initialRunId))
    return { state: 'waiting', reason: 'The current Run has no confirmed continuation of the original Goal Supervisor. Inspect the original Session; manual input remains available.' }
  return { state: 'ready', destination: session.run }
}

export function automationRestoredFrom(loop: Readonly<LoopExecutionScope>, session: ContinuousProgressObservation['session']): string | undefined {
  if (loop.taskSource?.kind === 'goal') {
    const initial = loop.initialDelivery?.condition.expectedRun.runId
    if (initial !== session.run.runId && resolveGoalLoopExecution(loop, session).state === 'ready') return initial
    return
  }
  const predecessor = session.nativePromptPredecessor
  if (loop.inputEpoch === session.inputEpoch && loop.agentSessionId === session.agentSessionId &&
      loop.workspacePath === session.workspacePath && loop.providerId === session.providerId &&
      predecessor?.run.runId === session.run.runId && predecessor.previousRun.runId !== session.run.runId &&
      sessionSemanticResumeSourceRuns(session).includes(predecessor.previousRun.runId)) return predecessor.previousRun.runId
}

type ProgressDecision = FutureProgressDecision | { kind: 'send'; tickId: string; completionId?: never; restoredFrom: string }

/** The Host selects an opportunity. Core requalifies the exact boundary at admission. */
export function decideAutomationProgress(loop: Readonly<ContinuousProgressLoop>, observation: ContinuousProgressObservation,
  future?: NonNullable<ContinuousProgressLoop['pendingCompletion']>['futureIntent']): ProgressDecision {
  if (future) return decideFutureProgress(observation, future)
  const decision: ContinuousProgressDecision = decideContinuousProgress({ ...observation,
    ...(loop.lastCompletionId ? { lastCompletionId: loop.lastCompletionId } : {}) })
  const activity = observation.futureInputActivity
  if (decision.kind === 'skip' && decision.reason === 'unknown-status' && observation.inputByte !== null &&
      observation.observation.process === 'running' && activity?.state === 'idle' &&
      activity.key.agentSessionId === observation.session.agentSessionId && activity.key.expectedRun.runId === observation.session.run.runId &&
      activity.key.kind === 'prompt' && activity.key.submissionId === observation.tickId && activity.key.attemptId === undefined) {
    const restoredFrom = automationRestoredFrom(loop, observation.session)
    if (restoredFrom !== undefined) return { kind: 'send', tickId: observation.tickId, restoredFrom }
  }
  return decision
}
