import { allowsAgentDerivedExecutor, type AgentDeriveSource } from '@agentmux/core/agent-derived-actions'
import { isDeriveSource, matchesDeriveRuntime } from './derive-source-identity'
import { moteConnectionTarget } from './mote-connection-default'
import { moteEntryDraftKey } from './mote-entry-hold'
import type { MoteWorkfaceScope } from './mote-workface'
import { useLauncherState } from './launcher-state'
import { agentSessionPresentationIndex, selectedAgentSession, type ExistingAgentTarget } from './session-presentation'
import { originalMoteRecoveryNotSent, replaceMoteComposerDraft, useAppStore, type MoteMainInputSelection } from '../store'
import { describeError } from '@agentmux/client-ui/error-presentation'
import type { MoteDefaultConversation } from '@agentmux/core/mote-preferences'
import { api } from './api'
import { prepareAgentTask, taskMaterial, type AgentTaskPacket, type PreparedAgentTask } from './agent-task-packet'

export type AgentTaskDelivery = { operationId: string; runId?: string; reference: MoteDefaultConversation | ExistingAgentTarget }
export type AgentTaskDeliveryIssue = { state: 'retained' | 'unconfirmed'; detail: string; reason: string; code?: string; delivery?: AgentTaskDelivery }
export type AgentTaskHandoff = PreparedAgentTask & ({ state: 'queued' | 'not-queued' | 'superseded'; detail?: string; draftSaved?: boolean; delivery?: AgentTaskDelivery } | AgentTaskDeliveryIssue)

function deliveryIssue(sessionId: string, cause: unknown, delivery?: AgentTaskDelivery): AgentTaskDeliveryIssue {
  const state = useAppStore.getState()
  const entry = state.agentSteerQueues[sessionId]?.find(item => item.operationId === delivery?.operationId)
  const session = state.sessions.find(item => item.id === sessionId)
  const notSent = entry && session?.kind === 'agent' && originalMoteRecoveryNotSent(session.control, session.continuityOperations, entry)
  const presented = describeError(cause), code = presented.code ?? entry?.errorCode
  const message = presented.message.split('\n')[0]!, suffix = code ? ` [${code}]` : ''
  return { state: notSent ? 'retained' : 'unconfirmed',
    detail: notSent ? 'Task kept in the original conversation. It was not sent.' : 'Delivery needs checking.',
    reason: suffix && message.endsWith(suffix) ? message.slice(0, -suffix.length) : message,
    ...(code ? { code } : {}), ...(delivery ? { delivery } : {}) }
}

function isTaskSource(sources: readonly AgentDeriveSource[], reference: { hostId: string; sessionId: string }) {
  return isDeriveSource(useAppStore.getState(), sources, reference)
}

/** This is ordinary Main input; Core's role revision and the existing durable queue own delivery. */
export async function handoffMoteTask(scope: MoteWorkfaceScope, createTask: (hostId: string) => Promise<AgentTaskPacket>,
  current: () => boolean, onRejected: (issue: AgentTaskDeliveryIssue) => void, sources: readonly AgentDeriveSource[], allowedExecutorIds?: string[]): Promise<AgentTaskHandoff> {
  const target = moteConnectionTarget(scope, useAppStore.getState().spaceZoneBindings)
  if (!target) throw new Error('Could not confirm the selected Mote. This task was not sent; open that Mote to check its setup.')
  const page = await api.moteDialogue.read({ target, kind: 'main' })
  const reference = page.main.status === 'ready' ? page.main.current : null
  const task = prepareAgentTask(await createTask(reference?.hostId ?? target.expectedResource.hostId))
  if (!current()) return { state: 'superseded', ...task }
  const state = useAppStore.getState(), workspace = state.config?.workspaces.find(item => item.id === scope.workspace.id)
  if (!workspace || workspace.hostId !== scope.workspace.hostId || workspace.path !== scope.workspace.path ||
    JSON.stringify(moteConnectionTarget(scope, state.spaceZoneBindings)) !== JSON.stringify(target)) {
    throw new Error('The selected Mote changed while preparing this task. Nothing was sent; your drafts are kept. Open that Mote to check it.')
  }
  if (reference && isTaskSource(sources, reference)) {
    return { ...task, state: 'not-queued', detail: 'This Mote’s Main is a source Agent. Choose another recipient.' }
  }
  const sessions = reference ? agentSessionPresentationIndex(state.sessions).forAgent(reference.hostId, reference.sessionId) : []
  if (!reference || !page.main.roleRevision || sessions.length !== 1) {
    const key = moteEntryDraftKey(scope), drafts = useLauncherState.getState(), draft = drafts.drafts[key]
    const occupied = Boolean(draft?.prompt?.trim() || draft?.heldPrompt)
    const material = taskMaterial(task)
    const retained = !occupied && replaceMoteComposerDraft(key, () => material
      ? drafts.setTaskDraft(key, { prompt: task.prompt, ...material })
      : drafts.setDraft(key, 'prompt', task.prompt)) && !useLauncherState.getState().persistenceIssue
    return { state: 'not-queued', ...task, draftSaved: retained, detail: retained
      ? 'Task saved in this Mote’s draft. Open this Mote to start or recover its conversation.'
      : occupied ? 'Task not sent. This Mote’s existing draft is kept. Open Mote or copy the task below.'
        : 'Task not sent. Its draft save is unconfirmed. Keep the task below and open Mote to continue.' }
  }
  const main = sessions[0]!
  if (allowedExecutorIds && !allowsAgentDerivedExecutor({ allowedExecutorIds }, main.executorId)) {
    return { state: 'not-queued', ...task, detail: 'This action does not allow the selected Mote’s Executor. Choose another recipient.' }
  }
  const sessionId = main.id
  const moteMain = { target, expectedRoleRevision: page.main.roleRevision }
  return queueTask(sessionId, reference, task, onRejected, moteMain)
}

export function handoffAgentTask(reference: ExistingAgentTarget, task: PreparedAgentTask,
  onRejected: (issue: AgentTaskDeliveryIssue) => void, sources: readonly AgentDeriveSource[], allowedExecutorIds?: string[], submission?: 'focus'): AgentTaskHandoff {
  const state = useAppStore.getState()
  const session = selectedAgentSession(state.sessions, reference)
  if (!session || !matchesDeriveRuntime(state, reference) ||
    isTaskSource(sources, reference) ||
    allowedExecutorIds && !allowsAgentDerivedExecutor({ allowedExecutorIds }, session.executorId)) {
    return { ...task, state: 'not-queued', detail: '无法确认原 Agent，任务未发送。请重新选择会话。' }
  }
  return queueTask(session.id, reference, task, onRejected, undefined, submission)
}

function queueTask(sessionId: string, reference: AgentTaskDelivery['reference'], task: PreparedAgentTask,
  onRejected: (issue: AgentTaskDeliveryIssue) => void, moteMain?: MoteMainInputSelection, submission?: 'focus'): AgentTaskHandoff {
  const state = useAppStore.getState()
  // Re-enter the one unfinished packet for this exact role and selection after
  // the menu remounts. Text alone never identifies a queued task.
  const material = taskMaterial(task)
  // Every confirmed Focus review is a new input. Only the queue can retry its operation.
  const retained = !submission && material && state.agentSteerQueues[sessionId]?.find(item => item.taskDelivery !== 'focus' && !item.archived && item.text === task.prompt &&
    (moteMain || !item.directInputControl || item.directInputControl.hostId === reference.hostId && item.directInputControl.agentSessionId === reference.sessionId) &&
    JSON.stringify(taskMaterial(item)) === JSON.stringify(material) && JSON.stringify(item.moteMain) === JSON.stringify(moteMain))
  if (retained) {
    const delivery = { operationId: retained.operationId, reference }
    return { ...task, ...(retained.error ? deliveryIssue(sessionId, retained.error, delivery) : { state: 'queued', delivery }) }
  }
  let delivery: AgentTaskDelivery | undefined
  const queued = state.send(sessionId, task.prompt, cause => onRejected(deliveryIssue(sessionId, cause, delivery)), 'manual', undefined, { moteMain, ...(!moteMain ? { taskDelivery: submission ?? true as const } : {}),
    ...material, onAdmitted: (operationId, _owner, runId) => { delivery = { operationId, reference, ...(runId ? { runId } : {}) } } })
  if (!queued) return { state: 'not-queued', ...task, detail: 'This task could not be queued. Your drafts are kept. Check the original conversation before retrying.' }
  return { state: 'queued', ...task, ...(delivery ? { delivery } : {}) }
}
