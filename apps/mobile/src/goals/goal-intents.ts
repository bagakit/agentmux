import { useSyncExternalStore } from 'react'
import type { AgentMuxRpcGoal } from '@agentmux/core'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { GoalPlanOwner } from '@agentmux/demand/goal-plan'
import { getDeviceWorkface, sameGoalIntentScope, type GoalAnswerIntent, type GoalIntentScope, type GoalIntent, type DeviceWorkfaceStore } from '../recovery/device-workface'

export function goalOwnerParams(address: GoalPlanOwner | undefined) {
  return address ? { expectedOwner: { runtimeId: address.runtimeId, namespace: address.namespace } } : {}
}

export function matchesGoalOwner(goal: AgentMuxRpcGoal, expected: GoalPlanOwner | undefined) {
  return !expected || goal.address?.runtimeId === expected.runtimeId && goal.address.namespace === expected.namespace
}

export function savedAnswerOwner(intents: readonly GoalAnswerIntent[]): GoalPlanOwner | undefined {
  const first = intents[0]
  if (!first?.namespace || intents.some(item => item.namespace !== first.namespace || item.runtimeId !== first.runtimeId)) return
  return { runtimeId: first.runtimeId, namespace: first.namespace }
}

export function answerBelongsToGoal(intent: GoalAnswerIntent, goal: AgentMuxRpcGoal, instance: string | undefined) {
  return intent.goalId === goal.id && (goal.address
    ? intent.runtimeId === goal.address.runtimeId && intent.namespace === goal.address.namespace
    : intent.namespace === undefined && !!intent.ownerInstanceId && intent.ownerInstanceId === instance)
}

export function goalIntentScope(client: AgentMuxHostedClient | null, owner: DeviceWorkfaceStore): GoalIntentScope {
  const runtime = client?.runtimeOwnerIdentity()
  if (!runtime) throw new Error('还没确认当前连接的 Mac，目标和讨论仍可阅读。')
  return { runtimeId: runtime.runtimeId, deviceHostId: owner.snapshotIdentity().host?.hostId ?? null }
}
export function assertGoalIntentScope(client: AgentMuxHostedClient | null, owner: DeviceWorkfaceStore, intent: GoalIntent): void {
  if (!sameGoalIntentScope(goalIntentScope(client, owner), intent)) throw new Error('这个请求来自另一台 Mac，不能在当前 Mac 上发送。')
}
export function useGoalIntents(client: AgentMuxHostedClient | null) {
  const owner = getDeviceWorkface()
  useSyncExternalStore(owner.subscribeGoalIntents, owner.goalIntentRevision)
  const snapshot = owner.snapshot()
  let scope: GoalIntentScope | null = null, issue = snapshot.issue
  try { scope = goalIntentScope(client, owner) } catch (error) { issue ??= error instanceof Error ? error.message : String(error) }
  return { owner, scope, issue, intents: (snapshot.record.goalIntents ?? []).filter(intent => scope && sameGoalIntentScope(scope, intent)) }
}
