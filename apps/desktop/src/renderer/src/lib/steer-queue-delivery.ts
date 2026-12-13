import { filterSteers } from './agent-steer-index'
import type { AgentInputSubmissionReceipt, AgentPromptCondition, AgentPromptInputBinding, AgentTimelineItem, AgentTimelineSnapshot } from '@agentmux/core'
import type { AgentSessionControl, SessionSnapshot } from '../../../shared/contracts'
import { uniqueSessionPresentation } from './session-presentation'

export function confirmedResumeInputDelivery(receipt?: { state: string }): boolean {
  return receipt?.state === 'launch-carried' || receipt?.state === 'terminal-confirmed' || receipt?.state === 'native-admitted'
}

/** Archive is presentation, not an input outcome. Unknown original operations remain
 * pending; confirmed history or an original intent proven not dispatched does not. */
export function pendingSteerInput(entry: {
  archived?: true
  inputReceipt?: Pick<AgentInputSubmissionReceipt, 'status' | 'control'>
  inputIntakeStarted?: true
  resumeInputReceipt?: { state: string }
  promptCondition?: AgentPromptCondition | null
}): boolean {
  if (!entry.archived) return true
  if (entry.inputReceipt) return entry.inputReceipt.status !== 'admitted' && entry.inputReceipt.status !== 'terminal-confirmed' && entry.inputReceipt.status !== 'launch-carried' && entry.inputReceipt.status !== 'not-applied' &&
    entry.inputReceipt.control.state !== 'stopped-before-dispatch'
  if (confirmedResumeInputDelivery(entry.resumeInputReceipt) || entry.resumeInputReceipt?.state === 'not-applied') return false
  if (entry.inputIntakeStarted) return true
  return entry.promptCondition !== null
}

export function confirmedSteerDelivery(timeline: AgentTimelineSnapshot | undefined, control: AgentSessionControl | undefined, operationId: string): boolean {
  const agentSessionId = control?.agentSessionId
  return agentSessionId !== undefined && timeline?.agentSessionId === agentSessionId &&
    !('bodyAvailable' in timeline && timeline.bodyAvailable === false) && timeline.items.some(item =>
    item.id === `prompt:${operationId}` && isCapturedPromptDelivery(item, agentSessionId))
}

function isCapturedPromptDelivery(item: AgentTimelineItem, agentSessionId: string): boolean {
  return item.agentSessionId === agentSessionId && item.kind === 'user_message' && item.status === 'complete'
}

type QueuedInput = {
  operationId: string; archived?: true; mainThread?: true; directInputBinding?: AgentPromptInputBinding; resumeInputIntent?: unknown;
  goalDispatch?: { goalId: string; operationId: string }; goalPmo?: { creationOperationId?: string }
}

/** Thread inputs and Run-controlled inputs have their own typed receipt owner. */
export function usesCapturedSteerDelivery(entry: Pick<QueuedInput, 'mainThread' | 'directInputBinding'>): boolean {
  return !entry.mainThread && entry.directInputBinding === undefined
}

export function needsCapturedDelivery(entry: QueuedInput): boolean {
  return !entry.archived && usesCapturedSteerDelivery(entry) && entry.resumeInputIntent === undefined &&
    entry.goalDispatch === undefined && entry.goalPmo?.creationOperationId === undefined
}

/** Reconcile legacy exact queue records from their captured timeline contract.
 * Controlled input keeps its typed receipt owner, including across lost replies or restart. */
export function reconcileDeliveredSteers<State extends {
  agentSteerQueues: Record<string, QueuedInput[]>
  timelines: Record<string, AgentTimelineSnapshot>
  sessions: SessionSnapshot[]
}>(state: State, sessionId: string): State {
  const queue = state.agentSteerQueues[sessionId]
  if (!queue?.some(needsCapturedDelivery)) return state
  const timeline = state.timelines[sessionId]
  if (!timeline || 'bodyAvailable' in timeline && timeline.bodyAvailable === false) return state
  const source = uniqueSessionPresentation(state.sessions, sessionId)
  const agentSessionId = source?.kind === 'agent' ? source.control.agentSessionId : undefined
  if (agentSessionId === undefined || timeline.agentSessionId !== agentSessionId) return state
  const delivered = new Set<string>()
  for (const item of timeline.items) if (isCapturedPromptDelivery(item, agentSessionId)) delivered.add(item.id)
  // A controlled input keeps its exact key until its typed receipt; authored timeline
  // arrival can precede the terminal ACK and cannot replace that outcome.
  // Original input confirmation does not confirm the first Goal source write. Keep its
  // exact existing queue reference until the caller reconciles that owner without input.
  const pending = filterSteers(queue, entry => !needsCapturedDelivery(entry) || !delivered.has(`prompt:${entry.operationId}`))
  if (pending.length === queue.length) return state
  const agentSteerQueues = { ...state.agentSteerQueues }
  if (pending.length) agentSteerQueues[sessionId] = pending
  else delete agentSteerQueues[sessionId]
  return { ...state, agentSteerQueues }
}
