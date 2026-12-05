import { isDeepStrictEqual } from 'node:util'
import type { Demand } from './demand-types.js'
import { goalWorkEnded, type DemandAlignmentConfirmer } from './goals.js'
import { goalClosureBasis } from './goal-grounding.js'
import { goalDecisionNoticeContext, pendingGoalDecision, type GoalDecisionAction, type GoalDecisionRequest } from './goal-decision.js'
import { demandPatrolByRequest, demandPatrolScope, type DemandPatrol, type DemandPatrolTarget } from './goal-patrol.js'
import { goalSupervisorHostWitnesses, goalSupervisorRuntimeWitnesses } from './relations.js'

type Asker = GoalDecisionRequest['askedBy']

/** Host authenticates the caller. Verify its saved role again inside the Goal write lock. */
function currentSupervisor(goal: Demand, by: Asker): boolean {
  const supervisor = goal.supervisorSessionId
  if (!supervisor) return false
  if (typeof supervisor !== 'string') return supervisor.execution.agentSessionId === by.agentSessionId &&
    supervisor.execution.runtimeId === by.runtimeId
  if (supervisor !== by.agentSessionId) return false
  const runtimes = goalSupervisorRuntimeWitnesses(goal, supervisor)
  if (runtimes.size) return runtimes.size === 1 && runtimes.has(by.runtimeId)
  const hosts = goalSupervisorHostWitnesses(goal)
  return hosts.every(host => host === by.hostId)
}

function originalDecision(goal: Demand, operationId: string) {
  return goal.decisionRequests?.find(d => d.id === operationId || d.resolution && d.resolution.kind !== 'stale' &&
    d.resolution.operationId === operationId)
}

function sameOperation(original: GoalDecisionRequest, op: string, action: GoalDecisionAction, author: DemandAlignmentConfirmer, by?: Asker) {
  const { id, askedAt: _at, resolution, askedBy, ...question } = original
  if (action.kind === 'ask') return op === id && isDeepStrictEqual(by, askedBy) && isDeepStrictEqual(action, { kind: 'ask', ...question })
  if (id !== action.decisionId || !resolution || resolution.kind === 'stale' || resolution.operationId !== op) return false
  if (action.kind === 'withdraw') return resolution.kind === 'withdraw' && isDeepStrictEqual(by, askedBy)
  return resolution.kind === 'answer' && resolution.optionId === action.optionId && isDeepStrictEqual(author, resolution.by)
}

/** One transaction owns the original question, terminal choice and its delivery intent. */
export function applyGoalDecision(goals: readonly Demand[], goal: Demand, operationId: string, action: GoalDecisionAction,
  author: DemandAlignmentConfirmer, expectedUpdatedAt: number, reject: (message: string) => never): Demand | { unchanged: Demand } {
  const by = author.kind === 'agent' ? { agentSessionId: author.id, hostId: author.hostId, runtimeId: author.runtimeId } : undefined
  const original = originalDecision(goal, operationId)
  if (original) {
    if (!sameOperation(original, operationId, action, author, by)) reject('This decision operation belongs to another action, author or choice.')
    return { unchanged: goal }
  }
  if (goals.some(other => other !== goal && originalDecision(other, operationId) || demandPatrolByRequest(other.patrols, operationId)))
    reject('This operation already identifies a Goal decision or patrol.')
  if (goal.updatedAt !== expectedUpdatedAt || goalWorkEnded(goal.status))
    reject('The Goal changed or ended. Inspect the current work before deciding.')
  const current = pendingGoalDecision(goal)
  const now = Math.max(Date.now(), goal.updatedAt + 1)
  if (action.kind === 'ask') {
    if (!by || !currentSupervisor(goal, by)) return reject('Only the current Goal Supervisor can ask for a decision.')
    if (current) reject('Resolve or withdraw the current question before asking another.')
    if (action.basis !== goalClosureBasis(goal)) reject('The Goal decision basis changed. Read the current Goal before asking.')
    const { kind: _kind, ...question } = action
    const requests = goal.decisionRequests ??= []
    requests.push({ id: operationId, ...question, askedAt: now, askedBy: by })
  } else {
    if (!current || current.id !== action.decisionId || current.basis !== goalClosureBasis(goal) || !currentSupervisor(goal, current.askedBy))
      return reject('The original question is no longer pending for this Goal and Supervisor.')
    if (action.kind === 'withdraw') {
      if (!isDeepStrictEqual(current.askedBy, by)) reject('Only the Supervisor who asked this question can withdraw it.')
      current.resolution = { kind: 'withdraw', operationId, at: now }
    } else {
      if (author.kind !== 'user' && author.kind !== 'device') return reject('Only a person or device can answer this question.')
      if (!current.options.some(option => option.id === action.optionId)) reject('Select one of the original choices.')
      current.resolution = { kind: 'answer', operationId, optionId: action.optionId, at: now, by: author }
      const notices = goal.patrols ??= []
      notices.push({ purpose: 'decision', operationId, expectedScope: demandPatrolScope(goal, 'decision'),
        supervisorAgentSessionId: current.askedBy.agentSessionId, recipientHostId: current.askedBy.hostId,
        context: goalDecisionNoticeContext(goal.id, current.id, action.optionId, operationId), requestedBy: author, requestedAt: now,
        executions: [], attempts: [] })
    }
  }
  goal.updatedAt = now
  return goal
}

/** Persist the first transition away from the original work, even if a later edit reverses it. */
export function invalidateGoalDecision(goal: Demand, prior: Demand | undefined): void {
  const request = goal.decisionRequests?.at(-1)
  if (!request) return
  const resolution = request.resolution
  if (resolution && (resolution.kind !== 'answer' || resolution.supersededAt !== undefined)) return
  if (!goalWorkEnded(goal.status) && isDeepStrictEqual(goal.supervisorSessionId, prior?.supervisorSessionId) &&
      request.basis === goalClosureBasis(goal) && currentSupervisor(goal, request.askedBy)) return
  if (resolution) resolution.supersededAt = Math.max(resolution.at, goal.updatedAt)
  else request.resolution = { kind: 'stale', at: Math.max(request.askedAt, goal.updatedAt) }
}

export function decisionNoticeTarget(goal: Demand, patrol: DemandPatrol, target: DemandPatrolTarget): boolean {
  const question = goal.decisionRequests?.at(-1)
  return question?.resolution?.kind === 'answer' && question.resolution.operationId === patrol.operationId &&
    question.resolution.supersededAt === undefined && question.askedBy.agentSessionId === target.agentSessionId &&
    question.askedBy.hostId === target.hostId && question.askedBy.runtimeId === target.runtimeId
}
