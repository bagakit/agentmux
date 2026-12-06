import { formatGoalAddress, type AmuxGoalAddress } from '@agentmux/core/sharing'
import { goalScopeReview, goalResultScope, currentGoalGrounding, goalClosureBasis } from '@agentmux/demand/goal-grounding'
import { currentGoalWorkStatus } from '@agentmux/demand/responsibility'
import { goalPlanState, projectGoalPlan, type GoalPlanOwner } from '@agentmux/demand/goal-plan'
import { latestGoalDecisionFacts } from '@agentmux/demand/goals'
import type { Demand } from '@agentmux/demand/types'
import type { AgentMuxDemand } from '@agentmux/core/control'
import { goalCloseoutHandoff } from '@agentmux/demand/discussion'

/** Every plan this owner returns carries its derivation of the node states. */
export function hostGoalPlan(goal: Pick<Demand, 'id' | 'plan' | 'delegations' | 'alignment'>, owner?: Pick<AmuxGoalAddress, 'runtimeId' | 'namespace'>): Pick<AgentMuxDemand, 'plan' | 'planState'> {
  const { plan } = goal
  return plan ? { plan, planState: goalPlanState(hostPlanProjection(goal, plan, owner)) } : {}
}

function hostPlanProjection(goal: Pick<Demand, 'id' | 'delegations' | 'alignment'>, plan: NonNullable<Demand['plan']>, owner?: Pick<AmuxGoalAddress, 'runtimeId' | 'namespace'>) {
  return projectGoalPlan(plan, goal.delegations ?? [], goal.alignment?.criteria ?? [],
    owner ? { ...owner, goalId: goal.id } : undefined, goal.alignment?.revision)
}

export function hostGoalResult(goal: Demand, owner?: Pick<AmuxGoalAddress, 'runtimeId' | 'namespace'>): Pick<AgentMuxDemand, 'status' | 'plan' | 'planState' | 'grounding' | 'resultScope'> {
  const { plan } = goal
  const projection = plan ? hostPlanProjection(goal, plan, owner) : undefined
  const grounding = currentGoalGrounding(goal, projection)
  const resultScope = goalResultScope(goal, grounding)
  const planState = projection && goalPlanState(projection)
  const scope = projection && goalScopeReview(goal, projection)
  if (planState && scope) planState.scopeReview = { submissionId: scope.submissionId, workRound: scope.workRound, nodeIds: [...scope.nodeIds] }
  return { status: currentGoalWorkStatus(goal, planState), ...(plan && planState ? { plan, planState } : {}), ...(grounding ? { grounding } : {}), ...(resultScope ? { resultScope } : {}) }
}

/** Project the original durable record; no Renderer selection or cached board facts. */
export function projectHostGoal(goal: Demand, address?: AmuxGoalAddress, includeResultHistory = false, activity?: 'latest'): AgentMuxDemand {
  const result = hostGoalResult(goal, address)
  const { decisionRequests, patrols } = activity === 'latest' ? latestGoalDecisionFacts(goal) : goal
  const history = includeResultHistory ? (goal.acceptedResults ?? []).filter(item => item.submissionId !== result.grounding?.submissionId) : []
  const stored = goal.grounding
  const closeoutHandoff = goalCloseoutHandoff(goal)
  if (includeResultHistory && stored?.acceptedAt != null && stored.submissionId !== result.grounding?.submissionId &&
      !history.some(item => item.submissionId === stored.submissionId)) history.push(stored)
  return { id: goal.id, ...(address === undefined ? {} : { address }), title: goal.title, description: goal.description, priority: goal.priority,
    projectId: goal.projectId, projectName: goal.projectName, executorId: goal.executorId, assigneeSessionIds: [...goal.assigneeSessionIds],
    supervisorSessionId: goal.supervisorSessionId, participations: [...goal.participations],
    ...(goal.creationOrigin ? { creationOrigin: goal.creationOrigin } : {}),
    ...(goal.discussionOperationId ? { discussionOperationId: goal.discussionOperationId } : {}), tags: [...goal.tags],
    plannedStartAt: goal.plannedStartAt, targetAt: goal.targetAt, parentDemandId: goal.parentDemandId, phaseIndex: goal.phaseIndex ?? null,
    ...(decisionRequests ? { decisionRequests } : {}),
    ...(activity === 'latest' ? { activityScope: activity, decisions: goal.decisions.slice(-1), activities: goal.activities.slice(-1) } :
      { decisions: goal.decisions, activityLog: goal.activities.map(item => `${item.kind}: ${item.message}`), activities: goal.activities }),
    ...(goal.delegations ? { delegations: goal.delegations } : {}), ...(goal.dispatches ? { dispatches: goal.dispatches } : {}),
    ...(goal.progressUpdates ? { progressUpdates: goal.progressUpdates } : {}), ...(patrols ? { patrols } : {}), ...result,
    ...(history.length ? { acceptedResults: history } : {}),
    ...(goal.closures ? { closures: goal.closures } : {}), workRound: goal.workRound ?? 0, closureBasis: goalClosureBasis(goal, result.grounding ?? null),
    ...(closeoutHandoff ? { closeoutHandoff } : {}),
    ...(goal.cancelledAt === undefined ? {} : { cancelledAt: goal.cancelledAt }),
    sessionIds: [...goal.sessionIds], ...(goal.contentRefs ? { contentRefs: goal.contentRefs } : {}),
    createdAt: goal.createdAt, updatedAt: goal.updatedAt, source: 'default-topic',
    ...(goal.alignment ? { alignment: goal.alignment } : {}) }
}

/** Original board facts; private Host launch context is not a client-owned fact. */
export function hostGoalRecord(goal: AgentMuxDemand): Demand & Pick<AgentMuxDemand, 'planState' | 'planStateIssue' | 'resultScope' | 'goalLoop' | 'address' | 'addressIssue' | 'approvalObservations' | 'approvalObservationIssue' | 'activityScope' | 'closureBasis' | 'closeoutHandoff'> {
  if (!goal.activities || !goal.decisions || !goal.tags || goal.executorId === undefined || goal.plannedStartAt === undefined ||
      goal.targetAt === undefined || goal.parentDemandId === undefined)
    throw new Error('The original Host did not return the complete Goal record. Its retained view remains available.')
  const { source: _source, activityLog: _log, ...record } = goal
  return { ...record, activities: goal.activities, decisions: goal.decisions, tags: goal.tags, executorId: goal.executorId,
    plannedStartAt: goal.plannedStartAt, targetAt: goal.targetAt, parentDemandId: goal.parentDemandId }
}

/** Canonical public Goal names are decoded explicitly at the client transport boundary. */
export function publicGoalRecord(goal: import('@agentmux/core').AgentMuxRpcGoal): ReturnType<typeof hostGoalRecord> {
  const { parentGoalId, ...record } = goal
  return hostGoalRecord({ ...record, ...(parentGoalId === undefined ? {} : { parentDemandId: parentGoalId }) })
}

export function hostGoalAddress(goal: Pick<Demand, 'id' | 'creationOrigin'>, owner: GoalPlanOwner): AmuxGoalAddress {
  return formatGoalAddress(goal.id, owner.runtimeId, owner.namespace,
    goal.creationOrigin?.inputRuntimeId === owner.runtimeId ? goal.creationOrigin.operationId : undefined)
}
