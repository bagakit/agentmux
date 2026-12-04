import { moteConnectionTarget } from './mote-connection-default'
import { moteEntryDraftKey } from './mote-entry-hold'
import type { MoteWorkfaceScope } from './mote-workface'
import { useLauncherState } from './launcher-state'
import { uniqueSessionPresentation } from './session-presentation'
import { originalMoteRecoveryNotSent, useAppStore, type MoteMainInputSelection } from '../store'
import { describeError } from '@agentmux/client-ui/error-presentation'
import type { MoteDefaultConversation } from '@agentmux/core/mote-preferences'
import { api } from './api'
import { prepareMoteTask, type MoteTaskPacket, type PreparedMoteTask } from './mote-task-packet'

export type TaskAgentTarget = { hostId: string; sessionId: string; presentationSessionId: string }
export type MoteTaskDelivery = { operationId: string; reference: MoteDefaultConversation | TaskAgentTarget }
export type MoteTaskDeliveryIssue = { state: 'retained' | 'unconfirmed'; detail: string; reason: string; code?: string; delivery?: MoteTaskDelivery }
export type MoteTaskHandoff = PreparedMoteTask & ({ state: 'queued' | 'not-queued' | 'superseded'; detail?: string; draftSaved?: boolean; delivery?: MoteTaskDelivery } | MoteTaskDeliveryIssue)

function deliveryIssue(sessionId: string, cause: unknown, delivery?: MoteTaskDelivery): MoteTaskDeliveryIssue {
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

/** This is ordinary Main input; Core's role revision and the existing durable queue own delivery. */
export async function handoffMoteTask(scope: MoteWorkfaceScope, createTask: () => Promise<MoteTaskPacket>,
  current: () => boolean, onRejected: (issue: MoteTaskDeliveryIssue) => void): Promise<MoteTaskHandoff> {
  const target = moteConnectionTarget(scope, useAppStore.getState().spaceZoneBindings)
  if (!target) throw new Error('Could not confirm the selected Mote. This task was not sent; open that Mote to check its setup.')
  const [value, page] = await Promise.all([createTask(), api.moteDialogue.read({ target, kind: 'main' })])
  const task = prepareMoteTask(value)
  if (!current()) return { state: 'superseded', ...task }
  const state = useAppStore.getState(), workspace = state.config?.workspaces.find(item => item.id === scope.workspace.id)
  if (!workspace || workspace.hostId !== scope.workspace.hostId || workspace.path !== scope.workspace.path ||
    JSON.stringify(moteConnectionTarget(scope, state.spaceZoneBindings)) !== JSON.stringify(target)) {
    throw new Error('The selected Mote changed while preparing this task. Nothing was sent; your drafts are kept. Open that Mote to check it.')
  }
  const reference = page.main.status === 'ready' ? page.main.current : null
  const sessions = reference ? state.sessions.filter(item => item.kind === 'agent' &&
    item.control.hostId === reference.hostId && item.control.agentSessionId === reference.sessionId) : []
  if (!reference || !page.main.roleRevision || sessions.length !== 1) {
    const key = moteEntryDraftKey(scope), drafts = useLauncherState.getState(), draft = drafts.drafts[key]
    const occupied = Boolean(draft?.prompt?.trim() || draft?.heldPrompt)
    const retained = !occupied && (task.focusTask ? drafts.setTaskDraft(key, { prompt: task.prompt, focusTask: task.focusTask }) : drafts.setDraft(key, 'prompt', task.prompt)) && !useLauncherState.getState().persistenceIssue
    return { state: 'not-queued', ...task, draftSaved: retained, detail: retained
      ? 'Task saved in this Mote’s draft. Open this Mote to start or recover its conversation.'
      : occupied ? 'Task not sent. This Mote’s existing draft is kept. Open Mote or copy the task below.'
        : 'Task not sent. Its draft save is unconfirmed. Keep the task below and open Mote to continue.' }
  }
  const sessionId = sessions[0]!.id
  const moteMain = { target, expectedRoleRevision: page.main.roleRevision }
  return queueTask(sessionId, reference, task, onRejected, moteMain)
}

export function handoffAgentTask(reference: TaskAgentTarget, task: PreparedMoteTask,
  onRejected: (issue: MoteTaskDeliveryIssue) => void): MoteTaskHandoff {
  const session = uniqueSessionPresentation(useAppStore.getState().sessions, reference.presentationSessionId)
  if (session?.kind !== 'agent' || session.hostId !== reference.hostId || session.control.hostId !== reference.hostId ||
    session.control.agentSessionId !== reference.sessionId) {
    return { ...task, state: 'not-queued', detail: '无法确认原 Agent，任务未发送。请重新选择会话。' }
  }
  return queueTask(session.id, reference, task, onRejected)
}

function queueTask(sessionId: string, reference: MoteTaskDelivery['reference'], task: PreparedMoteTask,
  onRejected: (issue: MoteTaskDeliveryIssue) => void, moteMain?: MoteMainInputSelection): MoteTaskHandoff {
  const state = useAppStore.getState()
  // Re-enter the one unfinished packet for this exact role and selection after
  // the Focus menu remounts. Text alone never identifies a queued task.
  const retained = task.focusTask && state.agentSteerQueues[sessionId]?.find(item => !item.archived && item.text === task.prompt &&
    (moteMain || !item.directInputControl || item.directInputControl.hostId === reference.hostId && item.directInputControl.agentSessionId === reference.sessionId) &&
    JSON.stringify(item.focusTask) === JSON.stringify(task.focusTask) && JSON.stringify(item.moteMain) === JSON.stringify(moteMain))
  if (retained) {
    const delivery = { operationId: retained.operationId, reference }
    return { ...task, ...(retained.error ? deliveryIssue(sessionId, retained.error, delivery) : { state: 'queued', delivery }) }
  }
  let delivery: MoteTaskDelivery | undefined
  const queued = state.send(sessionId, task.prompt, cause => onRejected(deliveryIssue(sessionId, cause, delivery)), 'manual', undefined, { moteMain,
    ...(task.focusTask ? { focusTask: task.focusTask } : {}), onAdmitted: operationId => { delivery = { operationId, reference } } })
  if (!queued) return { state: 'not-queued', ...task, detail: 'This task could not be queued. Your drafts are kept. Check the original conversation before retrying.' }
  return { state: 'queued', ...task, ...(delivery ? { delivery } : {}) }
}
