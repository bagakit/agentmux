import { renderAmuxProtocol } from './amux-protocol.js'
import { guideSharedGoalPatrol } from './generated/agentmux-guides.js'
import { guideText } from './guide-text.js'
export { parseGoalPatrolObservations, type GoalPatrolObservation } from './goal-patrol-observations.js'

export const GLOBAL_GOAL_PATROL_GUIDANCE = /* @__PURE__ */ guideText(guideSharedGoalPatrol)

export function globalGoalPatrolPrompt(totalCount?: number, inventoryIssue?: string): string {
  return renderAmuxProtocol('goal-task', 'global-patrol', {
    guide: GLOBAL_GOAL_PATROL_GUIDANCE,
    scope: JSON.stringify({ schema: 'agentmux.goal-global-patrol-scope.v1', ...(inventoryIssue ? { state: 'unavailable', reason: inventoryIssue }
      : { state: totalCount === undefined ? 'read-original-owner' : 'observed', ...(totalCount === undefined ? {} : { totalCount }) }) })
  })
}
