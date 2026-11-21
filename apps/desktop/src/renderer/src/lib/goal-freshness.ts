import { useEffect, useMemo, useState } from 'react'
import { goalConclusion } from '@agentmux/demand/goals'
import type { GoalFreshnessPreferences } from '@agentmux/host/goals-preferences'
import type { DemandRecord } from './global-demand-board'

const day = 86_400_000
const maxTimer = 2_147_483_647

export const GOAL_FRESHNESS_LABELS = { fresh: 'Fresh', aging: 'Aging', stale: 'Stale', history: 'In history' } as const

type GoalFreshnessStage = keyof typeof GOAL_FRESHNESS_LABELS
type GoalFreshnessThreshold = { stage: Exclude<GoalFreshnessStage, 'fresh'>; at: number }

export type GoalFreshness = {
  stage: GoalFreshnessStage
  basis: { kind: 'created' | 'last-saved' | 'closed' | 'ended'; at: number }
  threshold: GoalFreshnessThreshold & { reached: boolean }
  /** Display the Goal's lifetime. The retention basis may be an older referenced closure. */
  lifetime?: { createdAt: number; endedAt?: number }
}

export function goalFreshness(goal: Pick<DemandRecord, 'createdAt' | 'updatedAt' | 'status' | 'alignment' | 'grounding' | 'closures' | 'cancelledAt' | 'plan' | 'planState'>, policy: GoalFreshnessPreferences, now: number): GoalFreshness {
  const conclusion = goalConclusion(goal)
  const closure = conclusion.kind === 'closed' ? conclusion.closure : undefined
  const tickets = goal.planState?.total ?? goal.plan?.nodes.filter(node => !node.cancelled).length ?? 1
  const extraDays = Math.ceil(policy.daysPerDoubling * Math.log2(Math.max(1, tickets)))
  if (conclusion.closed) {
    const endedAt = closure?.recordedAt ?? ('endedAt' in conclusion ? conclusion.endedAt : undefined)
    const basis: GoalFreshness['basis'] = closure ? { kind: 'closed', at: closure.originalAt ?? closure.recordedAt }
      : endedAt !== undefined ? { kind: 'ended', at: endedAt } : { kind: 'last-saved', at: goal.updatedAt }
    const at = basis.at + (policy.historyDays + extraDays) * day, reached = now >= at
    return { stage: reached ? 'history' : 'fresh', basis, threshold: { stage: 'history', at, reached },
      lifetime: { createdAt: goal.createdAt, ...(endedAt !== undefined && endedAt >= goal.createdAt ? { endedAt } : {}) } }
  }
  const agingAt = goal.createdAt + (policy.agingDays + extraDays) * day
  const staleAt = goal.createdAt + (policy.staleDays + extraDays) * day
  const stage = now >= staleAt ? 'stale' : now >= agingAt ? 'aging' : 'fresh'
  const threshold: GoalFreshness['threshold'] = stage === 'fresh' ? { stage: 'aging', at: agingAt, reached: false }
    : { stage: 'stale', at: staleAt, reached: stage === 'stale' }
  return { stage, basis: { kind: 'created', at: goal.createdAt }, threshold }
}

/** One timer for the next actual transition, independent of terminal output. */
export function useGoalFreshness(goals: readonly DemandRecord[], policy: GoalFreshnessPreferences) {
  const [revision, setRevision] = useState(0)
  const { facts, nextAt } = useMemo(() => {
    const now = Date.now()
    let nextAt = Infinity
    const facts = new Map(goals.map(goal => {
      const fact = goalFreshness(goal, policy, now)
      if (!fact.threshold.reached) nextAt = Math.min(nextAt, fact.threshold.at)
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
