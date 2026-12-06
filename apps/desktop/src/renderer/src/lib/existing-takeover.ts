import { mintObjectId } from '@agentmux/core/object-id'
import { parseAgentTakeoverDelivery, parseAgentTakeoverDeliveryResult, takeoverConversationProgress, type AgentTakeoverDeliveryResult, type AgentTakeoverDelivery } from '@agentmux/core/agent-takeover'
import { checkpointAgentOperations, useAppStore } from '../store'
import { api } from './api'
import { agentOperationKey, type AgentOperationFeedback } from './agent-operation'
import { beginAgentOperation, updateAgentOperation } from './agent-operation-feedback'
import { originalTakeoverSource, ownsTakeoverSource, takeoverOperationSubject, type TakeoverSource } from './session-takeover'
import { selectedAgentSession, type ExistingAgentTarget } from './session-presentation'

type Operation = Extract<AgentOperationFeedback, { kind: 'takeover' }>

/** Freeze the execution observed at selection. A later replacement is never implicitly approved. */
export function existingTakeoverRecipient(target: ExistingAgentTarget): AgentTakeoverDelivery['recipient'] {
  const state = useAppStore.getState()
  const session = selectedAgentSession(state.sessions, target)
  if (!session) throw new Error('The selected Agent changed. Choose the recipient again.')
  const runtime = state.hostTransports?.[target.hostId]?.runtimeId
  return { hostId: target.hostId, agentSessionId: target.sessionId, expectedRun: { ...session.control.run },
    ...(runtime ? { expectedRuntimeId: runtime } : {}), ...(session.inputEpoch ? { inputEpoch: session.inputEpoch } : {}) }
}

export async function prepareExistingTakeover(source: TakeoverSource, recipient: AgentTakeoverDelivery['recipient'],
  current: () => boolean): Promise<Operation> {
  const original = await originalTakeoverSource(source)
  if (!current() || source.kind !== 'saved' && !ownsTakeoverSource(source)) {
    throw new Error('The original source changed. Reopen the action to review the original Agent.')
  }
  const operationId = mintObjectId()
  const existingDelivery = parseAgentTakeoverDelivery({ operationId, recipient, source: { ...original,
    ...(source.handoff?.['close-original'] ? { closeOperationId: mintObjectId() } : {}),
    ...(source.handoff?.['transfer-automation'] ? { automationOperationId: mintObjectId() } : {}) } })
  const operation: Operation = { kind: 'takeover', operationId, startedAt: Date.now(), phase: 'pending',
    subject: takeoverOperationSubject(source), takeoverSource: { ...source, existingDelivery } }
  beginAgentOperation(operation)
  return operation
}

async function describeDelivery(result: AgentTakeoverDeliveryResult, checkHistory: boolean) {
  if (result.handoff === 'not-found') return 'No delivery was found. Check the original request before continuing.'
  if (result.handoff !== 'confirmed' || !result.inputKey) return result.inputStatus === 'waiting'
    ? 'Saved. Waiting for the receiving Agent to accept the handoff.' : 'Handoff not yet confirmed.'
  const { hostId, agentSessionId, expectedRun: run } = result.recipient
  // Check the exact saved input. Only an explicit check needs native history.
  const input = await api.sessions.inspectInput({ kind: 'agent', hostId, agentSessionId, run }, result.inputKey,
    checkHistory ? true : undefined).catch(() => null)
  switch (takeoverConversationProgress(result, input)) {
    case 'queued-for-idle': return 'Queued until the Agent is idle. No conversation entry confirmed yet.'
    case 'observed': return 'The handoff reached the receiving conversation.'
    default: return result.inputStatus === 'terminal-confirmed'
      ? 'Delivered to the terminal. Conversation entry is unconfirmed.'
      : 'Handoff accepted. Conversation entry is unconfirmed.'
  }
}

/** Retain the entire intent before delivery. Inspect never submits input or advances source actions. */
export async function runExistingTakeover(operation: Operation, mode: 'deliver' | 'inspect') {
  const request = operation.takeoverSource.existingDelivery
  if (!request || request.operationId !== operation.operationId) throw new Error('The original handoff request is unavailable.')
  const key = agentOperationKey(operation)
  if (mode === 'deliver') updateAgentOperation(operation, { phase: 'pending', message: undefined })
  const held = useAppStore.getState().agentOperations[key]
  try {
    if (mode === 'deliver') await checkpointAgentOperations()
    const result = parseAgentTakeoverDeliveryResult(mode === 'inspect'
      ? await api.sessions.takeoverDeliverInspect(request) : await api.sessions.takeoverDeliver(request), request)
    const complete = result.handoff === 'confirmed' && (!request.source.closeOperationId || !!result.sourceStop) &&
      (!request.source.automationOperationId || !!result.automationTransfer)
    const delivery = await describeDelivery(result, mode === 'inspect')
    const detail = [
      request.source.automationOperationId && (result.automationTransfer
        ? result.automationTransfer.arrangementIds.length ? 'Automation transferred.' : 'No Automation to transfer.'
        : 'Automation transfer unconfirmed.'),
      request.source.closeOperationId && (result.sourceStop ? 'Original Run closed.' : 'Original Run closure unconfirmed.'),
      ...result.issues].filter(Boolean).join(' ')
    const message = [delivery, detail].filter(Boolean).join(' ')
    if (held === useAppStore.getState().agentOperations[key]) {
      updateAgentOperation(operation, { phase: complete ? 'succeeded' : result.handoff === 'confirmed' ? 'partial' : 'unconfirmed', message })
    }
    return { complete, message, delivery, detail }
  } catch (cause) {
    if (held === useAppStore.getState().agentOperations[key]) {
      updateAgentOperation(operation, { phase: 'unconfirmed', message: cause instanceof Error ? cause.message : String(cause) })
    }
    throw cause
  }
}
