import { isDeepStrictEqual } from 'node:util'
import { AgentMuxError, agentPromptCondition, isUnclaimedNativeInputObservation, type AgentMuxRpcCallContext, type AgentMuxSpatialStateStore } from '@agentmux/core'
import { deriveObjectId } from '@agentmux/core/object-id'
import { optionalInputEpoch } from '@agentmux/core/prompt-condition'
import type { GoalDelegationAuthority } from '@agentmux/core/goal-delegation'
import type { DemandDiscussionInput, DemandStore } from '@agentmux/demand'
import { readGoalDiscussionBinding, resolveGoalDiscussionBinding, type GoalDiscussionBinding } from './goal-discussion-bindings.js'
import type { GoalRuntimePort } from './goal-runtime.js'

type GroundingOwners = { demands: DemandStore; runtime: GoalRuntimePort; spatial?: AgentMuxSpatialStateStore }

function unconfirmed(): never {
  throw new AgentMuxError('The original verification input is unconfirmed. Check this same operation and recipient. The saved request and manual input remain available.', 'GOAL_DISCUSSION_UNCONFIRMED')
}

export function groundingAuthor(context: AgentMuxRpcCallContext, authority?: GoalDelegationAuthority) {
  if (context.caller) {
    if (authority?.actor.kind === 'agent' && authority.actor.id === context.caller.agentSessionId && authority.runId)
      return { kind: 'agent' as const, id: context.caller.agentSessionId, runId: authority.runId }
  } else if (context.principal?.id.trim()) return context.principal
  throw new AgentMuxError('The original person, device or authenticated Agent Run must authorize this verification.', 'CONTROL_PERMISSION_DENIED')
}

export async function deliverGroundingInput(owners: GroundingOwners, goalId: string, input: DemandDiscussionInput, context: AgentMuxRpcCallContext,
  authority: GoalDelegationAuthority | undefined, sendMessage: () => Promise<unknown>) {
  const { runtime, demands, spatial } = owners
  const { hostId, agentSessionId, runId, operationId, grounding, verification } = input
  const grant = grounding?.discussion ?? verification
  if (grant && !isDeepStrictEqual(grant.authorizedBy, groundingAuthor(context, authority)))
    throw new AgentMuxError('Only the original verification author can continue this request.', 'CONTROL_REQUEST_CONFLICT')
  const inspect = () => runtime.inspectGoalAttention({ hostId, supervisorAgentSessionId: agentSessionId, supervisorRunId: runId,
    ...(input.callerAgentSessionId ? { producer: 'message' as const, operationId: deriveObjectId('goal-discussion-message', operationId) } : { operationId }),
    ...(grant ? { expectedRuntimeId: grant.runtimeId } : {}) })
  let prior = await inspect()
  if (prior && !prior.admission?.acknowledged) return unconfirmed()
  if (!prior && (!grounding || grounding.state === 'attempted')) return unconfirmed()
  const address = grounding?.discussion ?? verification?.target
  const binding: GoalDiscussionBinding | null = address
    ? { schema: 'agentmux.goal-discussion-binding.v1', tabId: address.tabId, regionId: address.regionId, recipient: { kind: 'agent', hostId, agentSessionId } }
    : await spatial?.read().then(state => state && readGoalDiscussionBinding(state.graph, goalId)) ?? null
  if (binding?.recipient.kind !== 'agent' || binding.recipient.hostId !== hostId || binding.recipient.agentSessionId !== agentSessionId) return unconfirmed()
  if (prior) return binding
  if (!grounding || !grant) return unconfirmed()
  const observed = await runtime.observeGoalAgent(hostId, agentSessionId)
  if (observed.session.run.runId !== runId || await runtime.readInputEpoch(hostId) !== input.inputEpoch) return unconfirmed()
  const predecessor = grounding.state === 'not-applied' ? agentPromptCondition(observed.session).afterSubmissionId : input.afterSubmissionId
  prior = await inspect()
  if (prior) return prior.admission?.acknowledged ? binding : unconfirmed()
  if (predecessor === operationId) return unconfirmed()
  const state = await spatial?.read()
  if (!state || !verification && !isDeepStrictEqual(readGoalDiscussionBinding(state.graph, goalId), binding)) return unconfirmed()
  resolveGoalDiscussionBinding(state.graph, binding)
  context.signal?.throwIfAborted()
  await context.assertCurrent?.()
  const claim = await demands.transitionGroundingInput(goalId, input, { state: 'attempted', afterSubmissionId: predecessor })
  const attempted = claim.demand.discussionInputs?.find(item => item.operationId === operationId)
  if (claim.replayed || !attempted) return unconfirmed()
  if (input.callerAgentSessionId) {
    if (await runtime.goalHostRuntimeId(hostId) !== grant.runtimeId) return unconfirmed()
    await sendMessage()
  } else {
    const expectedRun = { runId }
    try {
      await runtime.submitPrompt({ kind: 'agent', hostId, agentSessionId, run: expectedRun, expectedRuntimeId: grant.runtimeId },
        input.prompt, operationId, { expectedRun, afterSubmissionId: attempted.afterSubmissionId, ...optionalInputEpoch(input.inputEpoch) },
        undefined, undefined, true, input.agentMuxNote, 'api', undefined, context)
    } catch (error) {
      if (isUnclaimedNativeInputObservation(error) ||
          error instanceof AgentMuxError && ['AGENT_PROMPT_CONDITION_CHANGED', 'AGENT_TURN_END_UNCONFIRMED', 'AGENT_PROMPT_PREPARATION_FAILED'].includes(error.code) &&
          error.controlFailure?.disposition === 'not_applied' && error.controlFailure.confirmedInputBytes === 0)
        await demands.transitionGroundingInput(goalId, attempted, { state: 'not-applied' })
      throw error
    }
  }
  if (!(await inspect())?.admission?.acknowledged) return unconfirmed()
  return binding
}
