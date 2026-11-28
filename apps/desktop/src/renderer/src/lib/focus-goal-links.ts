import { demandRelationKey, projectDemandRelations, type GoalRelationRole, type GoalRelation, type DemandRelations } from '@agentmux/demand/relations'
import { delegationWorkerHostId } from '@agentmux/demand/delegations'
import type { GoalPlanStateNode } from '@agentmux/demand/goal-plan'
import type { SessionSnapshot } from '../../../shared/contracts'
import type { DemandRecord } from './global-demand-board'

export type FocusGoalTicket = Pick<GoalPlanStateNode, 'id' | 'state' | 'unknown'> & { title: string }
export type FocusGoalTicketReading = Pick<DemandRecord, 'plan' | 'planState' | 'address'> & {
  items: readonly FocusGoalTicket[]
  incomplete: boolean
}
export type FocusGoalLink = Pick<GoalRelation, 'goalId' | 'title' | 'status'> & {
  confirmed: boolean
  confirmedRoles: readonly GoalRelationRole[]
  unconfirmedRoles: readonly GoalRelationRole[]
  ticketReading?: FocusGoalTicketReading
}
export type FocusGoalLinks = { items: readonly FocusGoalLink[]; confirmedCount: number; ticketCount: number; ticketsIncomplete: boolean }
export const focusGoalCardKey = (hostId: string, presentationId: string) => JSON.stringify([hostId, presentationId])
const EMPTY_ROLES: readonly GoalRelationRole[] = []
type IndexedRelation = GoalRelation & Pick<FocusGoalLink, 'ticketReading'>
type RelationRows = ReadonlyMap<string, readonly IndexedRelation[]>

function merge(confirmed: readonly IndexedRelation[] = [], unconfirmed: readonly IndexedRelation[] = []): FocusGoalLinks {
  const goals = new Map<string, FocusGoalLink>()
  let ticketCount = 0, ticketsIncomplete = false
  for (const { roles, ...goal } of confirmed) {
    goals.set(goal.goalId, { ...goal, confirmed: true, confirmedRoles: roles, unconfirmedRoles: EMPTY_ROLES })
    ticketCount += goal.ticketReading?.items.length ?? 0
    if (goal.ticketReading?.incomplete) ticketsIncomplete = true
  }
  for (const { roles, ...goal } of unconfirmed) {
    const held = goals.get(goal.goalId)
    goals.set(goal.goalId, held ? { ...held, unconfirmedRoles: roles } : { ...goal, confirmed: false, confirmedRoles: EMPTY_ROLES, unconfirmedRoles: roles })
  }
  return { items: [...goals.values()], confirmedCount: confirmed.length, ticketCount, ticketsIncomplete }
}

/** Join the owner's current-attempt references once for each changed Goal. A saved assignment
 * can establish a relation while the owner is unable to confirm that Ticket's current state. */
function qualifyTickets(goal: DemandRecord, qualified: DemandRelations['qualified']): RelationRows {
  const { plan, address, planStateIssue } = goal
  if (goal.status === 'done' || goal.status === 'cancelled' || !plan?.nodes.length && !planStateIssue) return qualified
  const planState = !planStateIssue && goal.planState?.revision === plan?.revision ? goal.planState : undefined
  const states = new Map(planState?.nodes.map(node => [node.id, node]))
  const attempts = new Map(goal.delegations?.map(attempt => [attempt.operationId, attempt]))
  const byAgent = new Map<string, FocusGoalTicket[]>()
  let incomplete = !planState
  for (const node of plan?.nodes ?? []) {
    const state = states.get(node.id)
    if (node.cancelled || state?.state === 'done' || state?.state === 'cancelled') continue
    const attempt = state?.attempt && attempts.get(state.attempt.delegationOperationId)
    const missing = !state || Boolean(state.attempt && (!attempt || attempt.planNodeId !== node.id))
    if (missing) incomplete = true
    const executor = attempt?.planNodeId === node.id
      ? { hostId: delegationWorkerHostId(attempt), agentSessionId: attempt.workerAgentSessionId }
      : node.executor
    if (!executor) continue
    const key = demandRelationKey(executor.hostId, executor.agentSessionId)
    const tickets = byAgent.get(key) ?? []
    if (state && !missing) tickets.push({ id: node.id, title: node.title, state: state.state, unknown: state.unknown })
    byAgent.set(key, tickets)
  }
  const original = { goalId: goal.id, title: goal.title, status: goal.status, roles: EMPTY_ROLES }
  const reading = { ...(plan ? { plan } : {}), ...(planState ? { planState } : {}), ...(address ? { address } : {}), incomplete }
  return new Map([...new Set([...qualified.keys(), ...byAgent.keys()])].map(key => [
    key, [{ ...(qualified.get(key)?.[0] ?? original), ticketReading: { ...reading, items: byAgent.get(key) ?? [] } }]
  ]))
}

type Index = { groups: Map<string, Map<string, IndexedRelation>>; rows: Map<string, readonly IndexedRelation[]> }
function replace(index: Index, goalId: string, before: RelationRows | undefined, after: RelationRows | undefined, affected: Set<string>) {
  for (const key of new Set([...before?.keys() ?? [], ...after?.keys() ?? []])) {
    const group = index.groups.get(key) ?? new Map<string, IndexedRelation>(), next = after?.get(key)?.[0]
    if (next) group.set(goalId, next); else group.delete(goalId)
    if (group.size) { index.groups.set(key, group); index.rows.set(key, [...group.values()]) }
    else { index.groups.delete(key); index.rows.delete(key) }
    affected.add(key)
  }
}

/** Disposable derived indexes over original immutable facts. No reads, observation or persisted state.
 * Control Host/canonical SID select relations; presentation aliases only select the consuming card. */
export function createFocusGoalLinksSelector() {
  let previousGoals: Readonly<Record<string, DemandRecord>> | undefined, previousSessions: readonly SessionSnapshot[] | undefined
  let subjects: readonly string[] = []
  const contributions = new Map<string, { goal: DemandRecord; qualified: RelationRows; unqualified: RelationRows }>()
  const qualified: Index = { groups: new Map(), rows: new Map() }, unqualified: Index = { groups: new Map(), rows: new Map() }
  let identities = new Map<string, { hostId: string; agentSessionId: string }>()
  let qualifiedCards = new Map<string, Set<string>>(), unqualifiedCards = new Map<string, Set<string>>()
  let result: ReadonlyMap<string, FocusGoalLinks> = new Map()
  return (input: { demands: Readonly<Record<string, DemandRecord>>; sessions: readonly SessionSnapshot[] }, active = true) => {
    if (!active) { previousSessions = undefined; return result }
    const affectedQualified = new Set<string>(), affectedBare = new Set<string>()
    if (input.demands !== previousGoals) {
      // The original record snapshot names no changed IDs: compare object identities once,
      // then project only changed Goals and replace only their affected original subjects.
      for (const id of new Set([...contributions.keys(), ...Object.keys(input.demands)])) {
        const old = contributions.get(id), goal = input.demands[id]
        if (old?.goal === goal) continue
        const value = goal ? projectDemandRelations([goal]) : undefined
        const exact = goal && value ? qualifyTickets(goal, value.qualified) : undefined
        replace(qualified, id, old?.qualified, exact, affectedQualified)
        replace(unqualified, id, old?.unqualified, value?.unqualified, affectedBare)
        if (goal && value && exact) contributions.set(id, { goal, qualified: exact, unqualified: value.unqualified }); else contributions.delete(id)
      }
      previousGoals = input.demands
    }
    let identityChanged = false
    if (input.sessions !== previousSessions) {
      const agents = input.sessions.filter(session => session.kind === 'agent')
      const next = agents.map(session => JSON.stringify([session.hostId, session.id, session.control.hostId, session.control.agentSessionId]))
      identityChanged = next.length !== subjects.length || next.some((value, index) => value !== subjects[index])
      if (identityChanged) {
        identities = new Map(agents.map(session => [focusGoalCardKey(session.hostId, session.id), session.control]))
        qualifiedCards = new Map(); unqualifiedCards = new Map()
        for (const [id, subject] of identities) {
          const key = demandRelationKey(subject.hostId, subject.agentSessionId), exact = qualifiedCards.get(key) ?? new Set<string>(), bare = unqualifiedCards.get(subject.agentSessionId) ?? new Set<string>()
          exact.add(id); bare.add(id); qualifiedCards.set(key, exact); unqualifiedCards.set(subject.agentSessionId, bare)
        }
        subjects = next
      }
      previousSessions = input.sessions
    }
    const affected = identityChanged ? new Set(identities.keys()) : new Set([...affectedQualified].flatMap(key => [...qualifiedCards.get(key) ?? []])
      .concat([...affectedBare].flatMap(key => [...unqualifiedCards.get(key) ?? []])))
    if (!identityChanged && !affected.size) return result
    const next = identityChanged ? new Map<string, FocusGoalLinks>() : new Map(result)
    for (const id of affected) {
      const subject = identities.get(id)!, exact = qualified.rows.get(demandRelationKey(subject.hostId, subject.agentSessionId)), bare = unqualified.rows.get(subject.agentSessionId)
      if (exact?.length || bare?.length) next.set(id, merge(exact, bare)); else next.delete(id)
    }
    result = next; return result
  }
}
