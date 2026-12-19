import { allowsAgentDerivedExecutor, evaluateAgentDeriveInputs, type AgentDerivedAction, type AgentDeriveInput } from '@agentmux/core/agent-derived-actions'
import { matchesMaterialResult, validStoredInput, type QuerySummary, type StoredInput } from './focus-query-rounds'
import type { ExistingAgentTarget } from './session-presentation'

/** Only references are part of this local draft. The original conversation owns every reply. */
export type MaterialDraft = {
  action: AgentDerivedAction
  instructions: Record<string, string>
  inputs: StoredInput[]
  include: boolean
  target: ExistingAgentTarget | null
}

export function validMaterialDraft(draft: MaterialDraft) {
  const { action, instructions, inputs, target } = draft
  return action?.base === 'new-agent' && typeof action.id === 'string' && typeof action.label === 'string' &&
    typeof action.instruction === 'string' && (action.allowedExecutorIds === undefined || Array.isArray(action.allowedExecutorIds)) &&
    instructions && typeof instructions === 'object' && Object.values(instructions).every(value => typeof value === 'string') &&
    typeof draft.include === 'boolean' && Array.isArray(inputs) && inputs.every(validStoredInput) &&
    (!target || typeof target.hostId === 'string' && typeof target.sessionId === 'string' && typeof target.presentationSessionId === 'string')
}

/** The reviewed packet stays fixed. Neither the original nor the current execution limits may be bypassed. */
export function reviewMaterialAction(action: AgentDerivedAction, live: AgentDerivedAction | undefined, items: readonly AgentDeriveInput[]) {
  const allowedExecutorIds = action.allowedExecutorIds && live
    ? action.allowedExecutorIds.filter(id => allowsAgentDerivedExecutor(live, id)) : live?.allowedExecutorIds
  const reviewed = evaluateAgentDeriveInputs(action, items)
  const active = live && reviewed.eligible ? evaluateAgentDeriveInputs(live, items) : reviewed
  const issue = !live ? 'This action is no longer available. Choose another action.'
    : active.eligible ? undefined : active.reason ?? 'Review the selected inputs.'
  return { issue, allowedExecutorIds, inputConditions: action.inputConditions }
}

/** A record can be the confirmed result of more than one step. Never infer a parent by order. */
export function materialParents(input: StoredInput, history: readonly QuerySummary[]) {
  return input.kind === 'excerpt' ? history.filter(step => matchesMaterialResult(step.recipient, input)) : []
}
