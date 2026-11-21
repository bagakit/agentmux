import { useEffect, useMemo, useState } from 'react'
import { isCurrentGroundingAccepted } from '@agentmux/demand/goals'
import type { GoalFreshnessPreferences } from '@agentmux/host/goals-preferences'
import type { DemandRecord } from './global-demand-board'

const day = 86_400_000
const maxTimer = 2_147_483_647

export type GoalFreshness = {
  stage: 'fresh' | 'aging' | 'stale' | 'history'
  finished: boolean
  nextAt: number
}

export const GOAL_FRESHNESS_LABELS = { fresh: 'Fresh', aging: 'Aging', stale: 'Stale', history: 'In history' } as const

export function goalFreshness(goal: Pick<DemandRecord, 'createdAt' | 'updatedAt' | 'status' | 'alignment' | 'grounding' | 'plan' | 'planState'>, policy: GoalFreshnessPreferences, now: number): GoalFreshness {
  const finished = goal.status === 'cancelled' || (goal.status === 'done' && isCurrentGroundingAccepted(goal.alignment, goal.grounding))
  const start = finished ? goal.updatedAt : goal.createdAt
  const tickets = goal.planState?.total ?? goal.plan?.nodes.filter(node => !node.cancelled).length ?? 1
  const extraDays = Math.ceil(policy.daysPerDoubling * Math.log2(Math.max(1, tickets)))
  const agingAt = start + (policy.agingDays + extraDays) * day
  const staleAt = start + (policy.staleDays + extraDays) * day
  const historyAt = finished ? start + (policy.historyDays + extraDays) * day : Infinity
  const stage = now >= historyAt ? 'history' : now >= staleAt ? 'stale' : now >= agingAt ? 'aging' : 'fresh'
  let nextAt = Infinity
  if (stage !== 'history') {
    nextAt = Math.min(historyAt, stage === 'fresh' ? agingAt : stage === 'aging' ? staleAt : Infinity)
  }
  return { stage, finished, nextAt }
}

/** One timer for the next actual transition, independent of terminal output. */
export function useGoalFreshness(goals: readonly DemandRecord[], policy: GoalFreshnessPreferences) {
  const [revision, setRevision] = useState(0)
  const { facts, nextAt } = useMemo(() => {
    const now = Date.now()
    let nextAt = Infinity
    const facts = new Map(goals.map(goal => {
      const fact = goalFreshness(goal, policy, now)
      nextAt = Math.min(nextAt, fact.nextAt)
      return [goal.id, fact] as const
    }))
    return { facts, nextAt }
  }, [goals, policy, revision])
  useEffect(() => {
    const refresh = () => setRevision(value => value + 1)
    const timer = Number.isFinite(nextAt) ? window.setTimeout(refresh, Math.min(maxTimer, Math.max(1, nextAt - Date.now()))) : undefined
    window.addEventListener('focus', refresh)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [nextAt, revision])
  return facts
}
