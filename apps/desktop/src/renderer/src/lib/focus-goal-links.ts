import { goalConclusion, goalWorkEnded, pendingGoalDecision } from '@agentmux/demand/goals'
import { demandRelationKey, projectDemandRelations, type GoalRelationRole, type GoalRelation, type DemandRelations } from '@agentmux/demand/relations'
import { delegationWorkerHostId } from '@agentmux/demand/delegations'
import type { GoalPlanStateNode } from '@agentmux/demand/goal-plan'
import type { SessionSnapshot } from '../../../shared/contracts'
import type { DemandRecord } from './global-demand-board'
import { sessionPresentationReplacementPosition } from './session-presentation'

export type FocusGoalTicket = Pick<GoalPlanStateNode, 'id' | 'state' | 'unknown'> & { title: string }
export type FocusGoalTicketReading = Pick<DemandRecord, 'plan' | 'planState' | 'address'> & {
  items: readonly FocusGoalTicket[]
  incomplete: boolean
}
export type FocusGoalLink = Pick<GoalRelation, 'goalId' | 'title' | 'status'> & {
  conclusion: Pick<ReturnType<typeof goalConclusion>, 'kind' | 'closed'>
  confirmed: boolean
  confirmedRoles: readonly GoalRelationRole[]
  unconfirmedRoles: readonly GoalRelationRole[]
  ticketReading?: FocusGoalTicketReading
  decision?: { id: string; question: string }
}
export type FocusGoalLinks = { items: readonly FocusGoalLink[]; confirmedCount: number; ticketCount: number; ticketsIncomplete: boolean }
export const focusGoalCardKey = (hostId: string, presentationId: string) => JSON.stringify([hostId, presentationId])
const EMPTY_ROLES: readonly GoalRelationRole[] = []
type WorkRelation = GoalRelation & Pick<FocusGoalLink, 'ticketReading' | 'decision'>
type RelationRows = ReadonlyMap<string, readonly WorkRelation[]>
type IndexedRelation = WorkRelation & Pick<FocusGoalLink, 'conclusion'>

function qualifyCurrentWork(goal: DemandRecord, qualified: DemandRelations['qualified']): RelationRows {
  const rows = qualifyTickets(goal, qualified)
  const request = pendingGoalDecision(goal)
  if (!request) return rows
  const key = demandRelationKey(request.askedBy.hostId, request.askedBy.agentSessionId)
  const original = rows.get(key)
  if (!original?.some(row => row.roles.some(role => role.source.kind === 'decision' && role.source.id === request.id))) return rows
  return new Map(rows).set(key, original.map(row => ({ ...row, decision: { id: request.id, question: request.question } })))
}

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
  if (!plan?.nodes.length && !planStateIssue) return qualified
  const ended = goalWorkEnded(goal.status)
  const planState = !planStateIssue && goal.planState?.revision === plan?.revision ? goal.planState : undefined
  const states = new Map(planState?.nodes.map(node => [node.id, node]))
  const attempts = new Map(goal.delegations?.map(attempt => [attempt.operationId, attempt]))
  const byAgent = new Map<string, FocusGoalTicket[]>()
  let incomplete = !planState
  for (const node of plan?.nodes ?? []) {
    const state = states.get(node.id)
    const active = !ended && !node.cancelled && state?.state !== 'done' && state?.state !== 'cancelled'
    const attempt = state?.attempt && attempts.get(state.attempt.delegationOperationId)
    const missing = !state || Boolean(state.attempt && (!attempt || attempt.planNodeId !== node.id))
    if (active && missing) incomplete = true
    const executor = attempt?.planNodeId === node.id
      ? { hostId: delegationWorkerHostId(attempt), agentSessionId: attempt.workerAgentSessionId }
      : node.executor
    if (!executor) continue
    const key = demandRelationKey(executor.hostId, executor.agentSessionId)
    const tickets = byAgent.get(key) ?? []
    if (active && state && !missing) tickets.push({ id: node.id, title: node.title, state: state.state, unknown: state.unknown })
    byAgent.set(key, tickets)
  }
  const original = { goalId: goal.id, title: goal.title, status: goal.status, roles: EMPTY_ROLES }
  const reading = { ...(plan ? { plan } : {}), ...(planState ? { planState } : {}), ...(address ? { address } : {}), incomplete }
  return new Map([...new Set([...qualified.keys(), ...byAgent.keys()])].map(key => [
    key, [{ ...(qualified.get(key)?.[0] ?? original), ...(!ended ? { ticketReading: { ...reading, items: byAgent.get(key) ?? [] } } : {}) }]
  ]))
}

function projectGoal(goal: DemandRecord) {
  const { qualified, unqualified } = projectDemandRelations([goal])
  const { kind, closed } = goalConclusion(goal)
  return { goal, conclusion: { kind, closed }, qualified: qualifyCurrentWork(goal, qualified), unqualified }
}

type Contribution = ReturnType<typeof projectGoal>
type Index = { groups: Map<string, Map<string, IndexedRelation>>; rows: Map<string, readonly IndexedRelation[]> }
function replace(index: Index, scope: 'qualified' | 'unqualified', goalId: string, before: Contribution | undefined, after: Contribution | undefined, affected: Set<string>) {
  for (const key of new Set([...before?.[scope].keys() ?? [], ...after?.[scope].keys() ?? []])) {
    const group = index.groups.get(key) ?? new Map<string, IndexedRelation>(), next = after?.[scope].get(key)?.[0]
    if (next && after) group.set(goalId, { ...next, conclusion: after.conclusion }); else group.delete(goalId)
    if (group.size) { index.groups.set(key, group); index.rows.set(key, [...group.values()]) }
    else { index.groups.delete(key); index.rows.delete(key) }
    affected.add(key)
  }
}

function sameGoalIdentity(before: SessionSnapshot, next: SessionSnapshot): boolean {
  if (before.kind !== 'agent' || next.kind !== 'agent') return before.kind === next.kind
  return before.hostId === next.hostId && before.id === next.id &&
    before.control.hostId === next.control.hostId && before.control.agentSessionId === next.control.agentSessionId
}

function sameGoalRoster(before: readonly SessionSnapshot[], sessions: readonly SessionSnapshot[]): boolean {
  const slot = sessionPresentationReplacementPosition(before, sessions)
  if (slot !== undefined) return sameGoalIdentity(before[slot]!, sessions[slot]!)
  // Skipped updates and bulk snapshots need a full comparison. Terminals never own Goal links.
  const previous = before.filter(row => row.kind === 'agent'), current = sessions.filter(row => row.kind === 'agent')
  return previous.length === current.length && current.every((row, index) => sameGoalIdentity(previous[index]!, row))
}

/** Disposable derived indexes over original immutable facts. No reads, observation or persisted state.
 * Control Host/canonical SID select relations; presentation aliases only select the consuming card. */
export function createFocusGoalLinksSelector() {
  let previousGoals: Readonly<Record<string, DemandRecord>> | undefined
  let previousSessions: WeakRef<readonly SessionSnapshot[]> | undefined
  const contributions = new Map<string, Contribution>()
  const qualified: Index = { groups: new Map(), rows: new Map() }, unqualified: Index = { groups: new Map(), rows: new Map() }
  let identities = new Map<string, { hostId: string; agentSessionId: string }>()
  let qualifiedCards = new Map<string, Set<string>>(), unqualifiedCards = new Map<string, Set<string>>()
  let result: ReadonlyMap<string, FocusGoalLinks> = new Map()
  return (input: { demands: Readonly<Record<string, DemandRecord>>; sessions: readonly SessionSnapshot[] }, active = true) => {
    if (!active) return result
    const affectedQualified = new Set<string>(), affectedBare = new Set<string>()
    if (input.demands !== previousGoals) {
      // The original record snapshot names no changed IDs: compare object identities once,
      // then project only changed Goals and replace only their affected original subjects.
      for (const id of new Set([...contributions.keys(), ...Object.keys(input.demands)])) {
        const old = contributions.get(id), goal = input.demands[id]
        if (old?.goal === goal) continue
        const value = goal ? projectGoal(goal) : undefined
        replace(qualified, 'qualified', id, old, value, affectedQualified)
        replace(unqualified, 'unqualified', id, old, value, affectedBare)
        if (value) contributions.set(id, value); else contributions.delete(id)
      }
      previousGoals = input.demands
    }
    let identityChanged = false
    const before = previousSessions?.deref(), sessions = input.sessions
    if (sessions !== before) {
      identityChanged = !before || !sameGoalRoster(before, sessions)
      if (identityChanged) {
        identities = new Map()
        for (const session of sessions) {
          if (session.kind === 'agent') identities.set(focusGoalCardKey(session.hostId, session.id), session.control)
        }
        qualifiedCards = new Map(); unqualifiedCards = new Map()
        for (const [id, subject] of identities) {
          const key = demandRelationKey(subject.hostId, subject.agentSessionId), exact = qualifiedCards.get(key) ?? new Set<string>(), bare = unqualifiedCards.get(subject.agentSessionId) ?? new Set<string>()
          exact.add(id); bare.add(id); qualifiedCards.set(key, exact); unqualifiedCards.set(subject.agentSessionId, bare)
        }
      }
      previousSessions = new WeakRef(sessions)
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
