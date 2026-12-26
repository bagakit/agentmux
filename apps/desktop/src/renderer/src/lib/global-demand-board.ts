import type { DemandAgentReference } from '@agentmux/demand/relations'
import type { DemandContentReference } from '@agentmux/demand'
import type { SessionSnapshot } from '../../../shared/contracts'
import type { AgentMuxDemand, AgentMuxDemandDecision } from '@agentmux/core/control'
import type { DemandActivity, DemandDecision } from '@agentmux/demand'
import { goalConclusion, type DemandAlignment, type DemandGrounding, type GoalClosure } from '@agentmux/demand/goals'

export const DEMAND_STATUS_IDS = ['backlog', 'todo', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled'] as const
export type DemandStatus = (typeof DEMAND_STATUS_IDS)[number]
export const DEMAND_STATUS_LABELS: Record<DemandStatus, string> = {
  backlog: 'Backlog', todo: 'Todo', in_progress: 'In progress', in_review: 'In review', blocked: 'Blocked', done: 'Done', cancelled: 'Cancelled'
}
export const DEMAND_PRIORITY_IDS = ['low', 'normal', 'high', 'urgent'] as const
export type DemandPriority = (typeof DEMAND_PRIORITY_IDS)[number]
export const DEMAND_ARRANGEMENT_IDS = ['columns', 'grid', 'balanced'] as const
export type DemandArrangement = (typeof DEMAND_ARRANGEMENT_IDS)[number]

export type DemandRecord = {
  id: string
  address?: import('@agentmux/core/sharing').AmuxGoalAddress
  addressIssue?: string
  title: string
  description: string
  status: DemandStatus
  priority: DemandPriority
  projectId: string | null
  projectName: string | null
  assigneeSessionIds?: DemandAgentReference[]
  supervisorSessionId?: DemandAgentReference | null
  participations?: import('@agentmux/demand').DemandParticipation[]
  creationOrigin?: import('@agentmux/demand').DemandCreationOrigin
  tags?: string[]
  plannedStartAt?: number | null
  targetAt?: number | null
  parentDemandId?: string | null
  phaseIndex?: number | null
  activityScope?: 'latest'
  activityLog?: string[]
  sessionIds: DemandAgentReference[]
  contentRefs?: DemandContentReference[]
  createdAt: number
  updatedAt: number
  source: 'default-topic' | 'session'
  decisionLog?: AgentMuxDemandDecision[]
  delegations?: import('@agentmux/demand').DemandDelegation[]
  /** Last original-owner observation; transient reading facts, never persisted Goal state. */
  delegationObservations?: NonNullable<import('@agentmux/core/goal-delegation').GoalDelegationResult['observations']>
  delegationObservationIssue?: string
  delegationReadCut?: { goalUpdatedAt: number; request: number; responsibilityRequest?: number }
  dispatches?: import('@agentmux/demand').DemandDispatch[]
  approvalObservations?: AgentMuxDemand['approvalObservations']
  approvalObservationIssue?: string
  startObservations?: import('@agentmux/demand').GoalStartObservation[]
  progressUpdates?: import('@agentmux/demand').DemandProgress[]
  patrols?: import('@agentmux/demand').DemandPatrol[]
  plan?: import('@agentmux/demand/goal-plan').GoalPlan
  /** The Goal owner's derivation of `plan` and `delegations`, from the same read; absent when the owner returned none. */
  planState?: import('@agentmux/demand/goal-plan').GoalPlanState
  /** Transient reading issue; the original plan and operations remain available. */
  planStateIssue?: string
  resultScope?: AgentMuxDemand['resultScope']
  goalLoop?: AgentMuxDemand['goalLoop']
  patrolObservations?: import('@agentmux/core/goal-patrol').GoalPatrolObservation[]
  responsibility?: import('@agentmux/core/goal-responsibility').GoalResponsibilityObservation
  activities?: DemandActivity[]
  decisionRequests?: import('@agentmux/demand/goals').GoalDecisionRequest[]
  decisions?: DemandDecision[]
  alignment?: DemandAlignment
  closures?: GoalClosure[]
  workRound?: number
  cancelledAt?: number
  closureBasis?: string
  closeoutHandoff?: import('@agentmux/demand/goals').GoalCloseoutHandoff
  grounding?: DemandGrounding
  acceptedResults?: DemandGrounding[]
}

export type DemandProjection = DemandRecord & {
  sessions: SessionSnapshot[]
  workspacePath: string | null
}

export function projectDemands(
  _config: unknown,
  sessions: readonly SessionSnapshot[],
  persisted: Readonly<Record<string, DemandRecord>>
): DemandProjection[] {
  const records = Object.values(persisted)
  const sessionById = new Map(sessions.map((session) => [session.id, session]))
  return [...records]
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .map((demand) => ({
      ...demand,
      sessions: demand.sessionIds.flatMap((sessionId) => {
        const session = typeof sessionId === 'string' ? sessionById.get(sessionId) : undefined
        return session ? [session] : []
      }),
      workspacePath: demand.sessionIds
        .map((sessionId) => typeof sessionId === 'string' ? sessionById.get(sessionId)?.workspacePath ?? null : null)
        .find((path): path is string => Boolean(path)) ?? null
    }))
}

export type GoalBoardColumn = { id: DemandStatus | 'needs-closeout'; label: string; goals: DemandProjection[] }

/** An open handoff remains closeout work while its new work round is in progress. */
export function goalNeedsCloseout(goal: Pick<DemandRecord, 'status' | 'alignment' | 'grounding' | 'closures' | 'closeoutHandoff'>): boolean {
  return goal.status === 'done' ? !goalConclusion(goal).closed : goal.status === 'in_progress' && goal.closeoutHandoff !== undefined
}

export function goalBoardColumns(demands: readonly DemandProjection[], filter: DemandStatus | 'all'): GoalBoardColumn[] {
  const byStatus = new Map<DemandStatus, DemandProjection[]>()
  const closeout: DemandProjection[] = []
  for (const demand of demands) {
    if (filter !== 'all' && demand.status !== filter) continue
    if (goalNeedsCloseout(demand)) {
      closeout.push(demand)
      continue
    }
    const group = byStatus.get(demand.status)
    if (group) group.push(demand)
    else byStatus.set(demand.status, [demand])
  }
  const statuses = filter === 'all' ? DEMAND_STATUS_IDS : [filter]
  const columns: GoalBoardColumn[] = statuses.map(status => ({
    id: status, label: status === 'done' ? 'Finished' : DEMAND_STATUS_LABELS[status], goals: byStatus.get(status) ?? []
  }))
  if (closeout.length) {
    const finished = columns.findIndex(column => column.id === 'done')
    columns.splice(finished === -1 ? columns.length : finished, 0, { id: 'needs-closeout', label: 'Needs closeout', goals: closeout })
  }
  return columns
}
