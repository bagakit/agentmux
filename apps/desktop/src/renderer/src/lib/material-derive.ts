import { mintObjectId } from '@agentmux/core/object-id'
import { AGENT_MATERIAL_PRESETS, evaluateAgentDeriveInputs, prepareAgentDeriveInputs,
  type AgentDerivedAction, type AgentDeriveInput } from '@agentmux/core/agent-derived-actions'
import { conversationRevision } from '@agentmux/core/conversation'
import { parseFocusTaskReference } from '@agentmux/core/focus-control'
import { getAmuxProtocolTemplate, renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { deriveRuntimeId, matchesDeriveRuntime } from './derive-source-identity'
import { handoffAgentTask } from './agent-task-handoff'
import { type ExistingAgentTarget, selectedAgentSession } from './session-presentation'
import { type Answer, originalAccess, readMaterialReplies } from './focus-replies'
import { snapshotFocusAgent, type SelectedFocusAgent } from './focus-selection'
import type { FocusContext } from './focus-context'
import type { QuerySummary, StoredInput } from './focus-query-rounds'
import { useAppStore } from '../store'

export type MaterialInput = AgentDeriveInput & { origin: StoredInput; text?: string }
function inputSource(agent: SelectedFocusAgent) {
  const runtimeId = agent.source?.runtimeId ?? agent.runtimeId ?? deriveRuntimeId(useAppStore.getState(), agent.hostId)
  return { hostId: agent.hostId, agentSessionId: agent.sid!, ...(runtimeId ? { runtimeId } : {}) }
}
export function excerpt(agent: SelectedFocusAgent, answer: Answer, resultId?: string): MaterialInput {
  const { location, text } = answer
  // The source already identifies the execution owner. A second Host route cannot create another version.
  return { id: JSON.stringify(location.record.source), kind: 'excerpt', revision: conversationRevision(text), text,
    source: inputSource(agent),
    origin: { kind: 'excerpt', agent, location, ...(resultId ? { resultId } : {}) } }
}

export function agentFor(target: ExistingAgentTarget): SelectedFocusAgent {
  const state = useAppStore.getState(), session = selectedAgentSession(state.sessions, target)
  if (!session || !matchesDeriveRuntime(state, target)) throw new Error('Agent unavailable. Check the original conversation.')
  return { hostId: target.hostId, contextId: target.presentationSessionId, sid: target.sessionId,
    runtimeId: deriveRuntimeId(state, target.hostId), name: state.agentNames[target.presentationSessionId] ?? session.label }
}

export function referenceInput(agent: SelectedFocusAgent): MaterialInput {
  const source = inputSource(agent)
  return { id: 'conversation', source, kind: 'reference', revision: 'conversation', origin: { agent, kind: 'reference' } }
}

export function materialActions(actions?: readonly AgentDerivedAction[]): AgentDerivedAction[] {
  return [
    ...AGENT_MATERIAL_PRESETS.map(action => ({ ...action, instruction: getAmuxProtocolTemplate('focus-task', action.id) })),
    ...(actions ?? []).filter(a => a.base === 'new-agent').map(a => ({ ...a, id: 'custom:' + a.id }))
  ]
}

export async function resolveInput(origin: StoredInput, sources: readonly FocusContext[], signal: AbortSignal) {
  if (origin.kind === 'reference') return referenceInput(origin.agent)
  const [answer] = await readMaterialReplies(origin.agent, sources, signal, origin.location)
  if (!answer) throw new Error('Could not verify the original reply from ' + origin.agent.name + '. Check the version or remove this input.')
  return excerpt(origin.agent, answer, origin.resultId)
}

// All packet construction happens after confirmation. No traversal of ancestors or implicit conversation reads.
export async function sendMaterials(items: readonly MaterialInput[], sources: readonly FocusContext[], action: AgentDerivedAction,
  instruction: string, question: string | undefined, target: ExistingAgentTarget, signal: AbortSignal): Promise<QuerySummary> {
  const prepared = prepareAgentDeriveInputs(items)
  const before = useAppStore.getState()
  if (!matchesDeriveRuntime(before, target)) throw new Error('The target changed. Choose it again.')
  const recipientRuntime = target.runtimeId ?? deriveRuntimeId(before, target.hostId)
  const pending = [...prepared.items]
  async function check() {
    while (pending.length) {
      signal.throwIfAborted()
      const item = pending.shift()!
      if (item.kind === 'excerpt' && (await resolveInput(item.origin, sources, signal)).text !== item.text)
        throw new Error('The reply changed. Review your inputs again.')
    }
  }
  await Promise.all(Array.from({ length: Math.min(pending.length, 3) }, check))
  signal.throwIfAborted()
  const state = useAppStore.getState()
  if (recipientRuntime && recipientRuntime !== deriveRuntimeId(state, target.hostId))
    throw new Error('The selected Agent changed. Choose it again.')
  for (const item of prepared.items) {
    if (item.origin.agent.source) continue
    const runtimeId = deriveRuntimeId(state, item.source.hostId)
    if (item.source.runtimeId && runtimeId !== item.source.runtimeId) throw new Error('The original Host changed. Check your inputs.')
    if (runtimeId && !item.source.runtimeId) item.source.runtimeId = runtimeId
  }
  const confirmed = prepareAgentDeriveInputs(prepared.items)
  if (confirmed.itemCount !== prepared.itemCount || confirmed.sourceCount !== prepared.sourceCount)
    throw new Error('Some inputs now identify the same source. Review your selection before sending.')
  const current = materialActions(state.config?.agentDerivedActions?.actions).find(a => a.id === action.id)
  if (!current || conversationRevision(current) !== conversationRevision(action)) throw new Error('Action changed. Review its conditions again.')
  const eligibility = evaluateAgentDeriveInputs(current, prepared.items)
  if (!eligibility.eligible || !instruction.trim()) throw new Error(eligibility.reason ?? 'Enter instructions.')
  const agent = agentFor(target)
  const inputs: StoredInput[] = confirmed.items.map(({ origin }) => ({ ...origin, agent: snapshotFocusAgent(origin.agent) }))
  const references = inputs.flatMap(input => {
    const { agent } = input
    if (agent.source && !originalAccess(agent, sources)) throw new Error('The original source is no longer available.')
    if (input.kind === 'excerpt') return []
    agentFor({ hostId: agent.hostId, sessionId: agent.sid!, presentationSessionId: agent.contextId })
    return [{ hostId: agent.hostId, contextId: agent.contextId }]
  })
  const citations = !!current.inputConditions?.citations
  const replies = prepared.items.map(({ origin, text }, i) => ({ number: i + 1, author: origin.agent.name,
    ...(origin.kind === 'reference' ? { reference: { hostId: origin.agent.hostId, contextId: origin.agent.contextId } } : { text }) }))
  const material = JSON.stringify({ question, replies })
  const prompt = renderAmuxProtocol('focus-task', references.length ? 'referenced-material' : 'reply-material', {
    instruction: citations ? instruction + '\n' + getAmuxProtocolTemplate('focus-task', 'material-citations') : instruction, material })
  const task = references.length ? { prompt, focusTask: parseFocusTaskReference({
    scope: { kind: 'selection' }, selection: { kind: 'members', references }
  }) } : { prompt }
  const delivery = handoffAgentTask(target, task, issue => state.reportError(new Error(issue.detail + ' ' + issue.reason)),
    confirmed.sources, current.allowedExecutorIds)
  if (delivery.state !== 'queued') throw new Error(delivery.detail ?? 'Check the target conversation before retrying.')
  const operationId = delivery.delivery?.operationId
  const runId = operationId && useAppStore.getState().agentSteerQueues[target.presentationSessionId]
    ?.find(row => row.operationId === operationId)?.directInputBinding?.expectedRun.runId
  return { id: operationId ?? mintObjectId(), actionId: action.id, label: action.label, createdAt: Date.now(), citations, inputs,
    recipient: { agent, receipt: runId ? 'Queued' : 'Check conversation', ...(runId && operationId ? { input: { operationId, runId } } : {}) } }
}
