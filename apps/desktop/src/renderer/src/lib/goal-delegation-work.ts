import { demandAgentReferenceKey } from '@agentmux/demand/relations'
import { currentGoalConfirmationNotice } from '@agentmux/demand/goal-patrol'
import { useEffect } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { GoalDelegationResult } from '@agentmux/core/goal-delegation'
import { api } from './api'
import { useAppStore } from '../store'
import type { DemandRecord } from './global-demand-board'
import { createGoalDelegationEvents } from './goal-delegation-events'
import { updateCurrentDemandIndex } from './goal-current-work'

const observe = createGoalDelegationEvents({ sessions: listener => api.sessions.onEvent(listener), demands: listener => api.demands.onChanged(listener) })
const flights = new Map<string, { request: number; reread: boolean; promise: Promise<void> }>()
let requestSequence = 0
export function beginGoalDelegationRead(): number { return ++requestSequence }

export function applyGoalDelegationResult(result: GoalDelegationResult, request = beginGoalDelegationRead()): void {
  useAppStore.setState(state => {
    const original = state.demands[result.goalId]
    if (!original) return state
    const retainedCut = original.delegationReadCut
    if (result.goalUpdatedAt < Math.max(original.updatedAt, retainedCut?.goalUpdatedAt ?? 0) ||
      result.goalUpdatedAt === retainedCut?.goalUpdatedAt && request < retainedCut.request) return state
    const { delegationObservationIssue, planState: _previousDerivation, planStateIssue: _previousStateIssue, ...retained } = original
    const demands = { ...state.demands, [result.goalId]: { ...retained, ...(result.goalState ? result.goalState : {}), updatedAt: Math.max(original.updatedAt, result.goalUpdatedAt), delegations: result.delegations,
      delegationReadCut: { goalUpdatedAt: result.goalUpdatedAt, request },
      ...(result.observations ? { delegationObservations: result.observations } : {}),
      ...(result.observations === undefined && delegationObservationIssue ? { delegationObservationIssue } : {}),
      ...(result.dispatches ? { dispatches: result.dispatches } : {}),
      ...(result.progressUpdates ? { progressUpdates: result.progressUpdates } : {}),
      ...(result.plan ? { plan: result.plan, ...(result.planState ? { planState: result.planState } : {}) } : {}), ...(result.planStateIssue ? { planStateIssue: result.planStateIssue } : {}), ...(result.patrols ? { patrols: result.patrols } : {}), ...(result.patrolObservations ? { patrolObservations: result.patrolObservations } : {}), ...(result.responsibility ? { responsibility: result.responsibility } : {}),
      ...(result.startObservations ? { startObservations: result.startObservations } : {}), ...(result.grounding ? { grounding: result.grounding } : {}) } }
    updateCurrentDemandIndex(state.demands, demands, [result.goalId])
    return { demands }
  })
}

/** Shared reads coalesce visible consumers; a change during a read requests one fresh cut. */
export function refreshGoalDelegations(goalId: string): Promise<void> {
  const current = flights.get(goalId)
  if (current) { current.reread = true; return current.promise }
  const flight = { request: 0, reread: false, promise: Promise.resolve() }
  flight.promise = Promise.resolve().then(async () => {
    do {
      flight.reread = false
      const request = beginGoalDelegationRead()
      flight.request = request
      try { applyGoalDelegationResult(await api.demands.delegation('goal.delegations', { goalId }), request) }
      catch (error) {
        useAppStore.setState(state => {
          const original = state.demands[goalId]
          if (original?.delegationReadCut && request < original.delegationReadCut.request) return state
          return original ? { demands: { ...state.demands, [goalId]: { ...original, delegationObservationIssue: presentError(error),
            delegationReadCut: { goalUpdatedAt: Math.max(original.updatedAt, original.delegationReadCut?.goalUpdatedAt ?? 0), request } } } } : state
        })
      }
    } while (flight.reread)
  }).finally(() => { if (flights.get(goalId) === flight) flights.delete(goalId) })
  flights.set(goalId, flight)
  return flight.promise
}

export function useGoalDelegationObservation(goal: DemandRecord, active = true): void {
  const references = JSON.stringify([(goal.delegations ?? []).map(item => [item.hostId, item.operationId,
    item.sourceMessageId, item.workerRunId, item.report?.replyMessageId, item.collection?.operationId]),
    (goal.dispatches ?? []).filter(start => start.execution === 'finite').map(start => ['target' in start ? demandAgentReferenceKey(start.target) : start.hostId, start.operationId, start.runId])])
  useEffect(() => {
    if (!active || !goal.delegations?.length && !goal.dispatches?.some(start => start.execution === 'finite')) return
    const changed = () => { void refreshGoalDelegations(goal.id) }
    const release = observe(goal.id, goal.delegations ?? [], changed, goal.dispatches ?? [])
    changed()
    return release
  }, [active, goal.id, references])
}

/** App-lifetime domain consumer. Closing a detail or Region does not stop responsibility reads. */
export function initializeGoalResponsibilityObservation(invalidated?: (goalIds: readonly string[]) => void): () => void {
  let active = true
  const factReads = new Map<string, { reread: boolean; promise: Promise<void> }>()
  const refresh = (id: string) => {
    const current = factReads.get(id)
    if (current) { current.reread = true; return }
    const flight = { reread: false, promise: Promise.resolve() }
    flight.promise = Promise.resolve().then(async () => {
      do {
        flight.reread = false
        const state = useAppStore.getState()
        const full = state.mainSurface === 'board' && state.selectedDemandId === id
        try { await state.refreshDemand(id, full ? undefined : 'latest') }
        catch (error) { if (active && (error as { code?: string })?.code !== 'GOAL_OWNER_NOT_FOUND') useAppStore.getState().reportError(error) }
      } while (active && flight.reread)
    }).finally(() => { if (factReads.get(id) === flight) factReads.delete(id) })
    factReads.set(id, flight)
  }
  const changed = (goalIds: readonly string[], snapshot: boolean) => {
    const ids = [...new Set(snapshot ? [...goalIds, ...Object.keys(useAppStore.getState().demands)] : goalIds)]
    invalidated?.(ids)
    for (const id of ids) refresh(id)
  }
  const releaseChanges = api.demands.onChanged(changed)
  const releaseIssue = api.demands.onObservationIssue(message => { if (message) useAppStore.getState().reportError(message) })
  changed(Object.keys(useAppStore.getState().demands), false)
  return () => { active = false; releaseChanges(); releaseIssue() }
}

/** Startup supplies its actual original ids once; subsequent invalidations already name affected Goals. */
export function refreshKnownGoalResponsibilities(goalIds: readonly string[], show?: { request: number; previous: DemandRecord['responsibility'] }): void {
  const goals = useAppStore.getState().demands
  for (const id of goalIds) {
    const goal = goals[id]
    if (goal && goal.status !== 'done' && goal.status !== 'cancelled' &&
      (goal.delegations?.length || goal.dispatches?.some(item => item.execution === 'finite') || currentGoalConfirmationNotice(goal))) {
      // Detail reads run independently of demand.show. Only a new full response
      // applied to this Goal version can cover the same notification.
      const pending = flights.get(id)
      if (show && pending && pending.request > show.request) {
        void pending.promise.then(() => refreshKnownGoalResponsibilities([id], show))
        continue
      }
      const cut = goal.delegationReadCut
      if (show && cut && cut.request > show.request && cut.goalUpdatedAt === goal.updatedAt &&
        goal.responsibility && goal.responsibility !== show.previous) continue
      void refreshGoalDelegations(id)
    }
  }
}
