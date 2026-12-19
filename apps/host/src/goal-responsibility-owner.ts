import { AgentMuxError, currentAgentSemanticStatus, type AgentMuxAgentRuntimeStatus, type AgentMuxClientEvent, type AgentMuxRpcCallContext } from '@agentmux/core'
import { demandExecutionKey, demandExecutionReferences, demandHandoffDestinations, latestDemandProgress, demandResponsibilityScope, sameDemandExecution, type Demand, type DemandStore,
  type DemandProgressInput, type DemandReceipt, type DemandStoreChanges, type DemandStoreSnapshot } from '@agentmux/demand'
import type { GoalDelegationAuthority, GoalDelegationResult } from '@agentmux/core/goal-delegation'
import { currentGoalExecutionStatus, goalResponsibilityBasis, observeGoalExecution, type GoalExecutionFacts, type GoalResponsibilityObservation,
  type GoalSupervisorObservation } from '@agentmux/core/goal-responsibility'
import { goalPlanAttemptState, isClosedGoalPlanAttempt } from '@agentmux/demand/goal-plan'
import type { GoalRuntimePort } from './goal-runtime.js'
import { goalSupervisorHost, isGoalSupervisor } from './goal-supervisor-identity.js'
import { hostGoalPlan } from './goal-projection.js'

export interface GoalResponsibilityRuntime {
  locateGoalAgentHost(agentSessionId: string): string
  observeGoalAgent(hostId: string, agentSessionId: string): Promise<AgentMuxAgentRuntimeStatus>
  observeOriginalRun?: GoalRuntimePort['observeOriginalRun']
  resolveGoalAgent(agentSessionId: string): Promise<{ hostId: string; status: AgentMuxAgentRuntimeStatus }>
  observeCoreEvents(types: readonly AgentMuxClientEvent['type'][], listener: (hostId: string, event: AgentMuxClientEvent) => void): () => void
}
const key = (hostId: string, id: string) => JSON.stringify([hostId, id])
const describe = (value: unknown) => value instanceof Error ? value.message : String(value)
const principal = { kind: 'user' as const, id: 'local-user:' + (process.getuid?.() ?? 'current') }

function register(index: Map<string, Set<string>>, id: string, goalId: string) {
  const goals = index.get(id) ?? new Set<string>()
  if (goals.has(goalId)) return
  goals.add(goalId); index.set(id, goals)
  return () => { goals.delete(goalId); if (!goals.size) index.delete(id) }
}

/** Re-evaluate the same Ticket rule at registration and on the latest durable Goal. */
export function currentResponsibilityWork(goal: Demand) {
  const dispatches = goal.dispatches ?? []
  if (!goal.plan || !goal.delegations?.length) return { delegations: goal.delegations ?? [], dispatches }
  const plan = hostGoalPlan(goal)
  const nodes = new Map(plan.planState?.nodes.map(node => [node.id, node]))
  const delegations = goal.delegations.filter(item => {
    const node = item.planNodeId ? nodes.get(item.planNodeId) : undefined
    return !isClosedGoalPlanAttempt(goalPlanAttemptState(node, item.operationId))
  })
  return { ...plan, delegations, dispatches }
}

/** Related original facts + one idle deadline. No polling, task registry, input or Runtime lifecycle. */
export class GoalResponsibilityOwner {
  private readonly sessions = new Map<string, Set<string>>()
  private readonly managers = new Map<string, Set<string>>()
  private readonly runs = new Map<string, Set<string>>()
  private readonly sources = new Map<string, Set<string>>()
  private readonly hosts = new Map<string, Set<string>>()
  private readonly versions = new Map<string, string>()
  private readonly observations = new Map<string, GoalResponsibilityObservation>()
  private readonly deadlines = new Map<string, number>()
  private readonly flights = new Set<string>()
  private readonly dirty = new Set<string>()
  private disposers: Array<() => void> = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private disposed = false
  private startupIssue: string | undefined
  private revision = -1
  private readonly indexed = new Map<string, { remove(): void; supervisorRun?: string; resumedRuns: Map<string, string>; observedRuns: Map<string, (() => void) | undefined> }>()
  constructor(private readonly demands: DemandStore, private readonly runtime: GoalResponsibilityRuntime,
    private readonly read: (goalId: string, context: AgentMuxRpcCallContext, purpose: 'refresh' | 'handoff') => Promise<Pick<GoalDelegationResult, 'responsibility'>>,
    private readonly changed: (goalIds: string[]) => void) {}

  async start(): Promise<void> {
    this.disposers.push(this.demands.subscribe((snapshot, _ids, changes) => { this.startupIssue = undefined; this.index(snapshot, changes) }))
    this.disposers.push(this.runtime.observeCoreEvents(['agent-status', 'agent-session', 'agent-input', 'process-state', 'run-removed', 'dispatch-changed', 'connection-state'], (host, event) => this.event(host, event)))
    try { this.index(await this.demands.snapshot()) }
    catch (error) { if (this.revision < 0) this.startupIssue = 'Reading original Goal responsibilities failed: ' + describe(error) }
  }
  dispose(): void { this.disposed = true; if (this.timer) clearTimeout(this.timer); for (const release of this.disposers.splice(0)) release() }
  private index(snapshot: DemandStoreSnapshot, changes?: DemandStoreChanges): void {
    if (snapshot.revision <= this.revision) return
    const complete = this.revision < 0 || !changes || snapshot.revision !== this.revision + 1
    const records = new Map<string, Demand | null>(complete ? snapshot.demands.map(goal => [goal.id, goal]) : changes)
    if (complete) for (const id of this.indexed.keys()) if (!records.has(id)) records.set(id, null)
    this.revision = snapshot.revision
    let deadlinesChanged = false
    for (const [goalId, goal] of records) {
      const previous = this.indexed.get(goalId)
      previous?.remove(); this.indexed.delete(goalId)
      if (!goal) { this.versions.delete(goalId); this.observations.delete(goalId); deadlinesChanged = this.deadlines.delete(goalId) || deadlinesChanged; continue }
      const removals: Array<() => void> = []
      const add = (index: Map<string, Set<string>>, id: string) => {
        const release = register(index, id, goalId)
        if (release) removals.push(release)
      }
      const resumedRuns = new Map<string, string>(), observedRuns = new Map<string, (() => void) | undefined>()
      this.indexed.set(goalId, { resumedRuns, observedRuns, remove: () => {
        for (const remove of removals) remove()
        for (const release of observedRuns.values()) release?.()
      } })
      const version = demandResponsibilityScope(goal), changed = this.versions.get(goal.id) !== version
      this.versions.set(goal.id, version)
      const work = goal.status === 'done' || goal.status === 'cancelled' ? undefined : currentResponsibilityWork(goal)
      const refs = work ? demandExecutionReferences(work) : []
      // A Supervisor can still be managing this Goal after its last Ticket closed.
      if (!work || !refs.length && !goal.delegations?.length) { this.observations.delete(goal.id); deadlinesChanged = this.deadlines.delete(goal.id) || deadlinesChanged; continue }
      for (const ref of refs) {
        if ('target' in ref) continue // Full qualified records remain in read(); no immediate Host/SID event alias exists.
        add(this.sessions, key(ref.hostId, ref.agentSessionId)); add(this.runs, key(ref.hostId, ref.runId)); add(this.hosts, ref.hostId)
        if (previous?.resumedRuns.size) {
          const origin = demandExecutionKey(ref), route = previous.resumedRuns.get(origin)
          if (route) resumedRuns.set(origin, route)
        }
      }
      for (const delegation of work.delegations) add(this.sources, key(delegation.hostId, delegation.sourceMessageId))
      if (typeof goal.supervisorSessionId === 'string') add(this.managers, goal.supervisorSessionId)
      this.watchRuns(goalId, undefined, changed ? undefined : previous?.supervisorRun)
      if (changed) queueMicrotask(() => { void this.refresh(goal.id) })
    }
    if (deadlinesChanged) this.schedule()
  }
  private watchRuns(goalId: string, observation?: GoalResponsibilityObservation, previousSupervisor?: string): void {
    const entry = this.indexed.get(goalId)
    if (!entry) return
    const { agentSessionId, hostId, runId } = observation?.supervisor ?? {}
    if (agentSessionId && hostId && runId && this.managers.get(agentSessionId)?.has(goalId))
      entry.supervisorRun = key(hostId, runId)
    else if (previousSupervisor) entry.supervisorRun = previousSupervisor
    for (const row of observation?.executions ?? []) {
      if ('target' in row.execution || !row.resumedRunId && !entry.resumedRuns.size) continue
      const origin = demandExecutionKey(row.execution)
      if (row.phase === 'handed-off') entry.resumedRuns.delete(origin)
      else if (row.resumedRunId) entry.resumedRuns.set(origin, key(row.execution.hostId, row.resumedRunId))
      else if (row.observation) entry.resumedRuns.delete(origin)
    }
    const ids = new Set(entry.resumedRuns.values())
    if (entry.supervisorRun) ids.add(entry.supervisorRun)
    for (const [id, release] of entry.observedRuns) if (!ids.has(id)) { release?.(); entry.observedRuns.delete(id) }
    for (const id of ids) if (!entry.observedRuns.has(id)) entry.observedRuns.set(id, register(this.runs, id, goalId))
  }
  private event(hostId: string, event: AgentMuxClientEvent): void {
    const ids = new Set<string>()
    const add = (values: Iterable<string> | undefined) => { for (const id of values ?? []) ids.add(id) }
    if (event.type === 'agent-status' || event.type === 'agent-session' || event.type === 'agent-input') {
      const sessionId = event.type === 'agent-session' ? event.session.agentSessionId : event.type === 'agent-input' ? event.receipt.ref.key.agentSessionId : event.agentSessionId
      add(this.sessions.get(key(hostId, sessionId))); add(this.managers.get(sessionId))
    } else if (event.type === 'process-state' || event.type === 'run-removed') add(this.runs.get(key(hostId, event.run.runId)))
    else if (event.type === 'dispatch-changed') add(this.sources.get(key(hostId, event.sourceMessageId)))
    else if (event.type === 'connection-state') {
      add(this.hosts.get(hostId))
      for (const [goalId, observation] of this.observations) if (observation.supervisor.hostId === hostId || observation.supervisor.state === 'unknown') ids.add(goalId)
    }
    for (const id of ids) void this.refresh(id)
  }
  private async refresh(goalId: string): Promise<void> {
    if (this.disposed) return
    if (this.flights.has(goalId)) { this.dirty.add(goalId); return }
    this.flights.add(goalId)
    try { await this.read(goalId, { principal }, 'refresh') }
    catch (error) {
      if (this.disposed) return
      const original = this.observations.get(goalId)
      if (original) this.remember(goalId, { ...original, executions: original.executions.map(row => {
        if (row.phase === 'closed') return row
        const { nextCheckAt: _deadline, ...retained } = row
        return { ...retained, phase: 'unknown', alert: 'unknown', reason: 'Reading this original responsibility failed: ' + describe(error) }
      }) })
      this.changed([goalId])
    } finally {
      this.flights.delete(goalId)
      if (this.dirty.delete(goalId) && !this.disposed) queueMicrotask(() => { void this.refresh(goalId) })
    }
  }
  private remember(goalId: string, value: GoalResponsibilityObservation): void {
    const before = this.observations.get(goalId)
    if (this.disposed || before && before.observedAt > value.observedAt || this.versions.get(goalId) !== value.scope) return
    // A read gap keeps the last exact wake-up route, never a claim about liveness.
    this.watchRuns(goalId, value)
    const meaning = (observation: GoalResponsibilityObservation | undefined) => observation && JSON.stringify({
      ...observation, observedAt: undefined, executions: observation.executions.map(row => ({ ...row, observation: row.observation && { ...row.observation, observedAt: undefined } })) })
    this.observations.set(goalId, value)
    let due = Infinity
    for (const row of value.executions) if (row.nextCheckAt !== undefined) due = Math.min(due, row.nextCheckAt)
    const priorDue = this.deadlines.get(goalId)
    if (Number.isFinite(due)) this.deadlines.set(goalId, due); else this.deadlines.delete(goalId)
    if (priorDue !== this.deadlines.get(goalId)) this.schedule()
    if (meaning(before) !== meaning(value)) this.changed([goalId])
  }
  /** Only indexed responsibility observations from the original execution owner. */
  current(goalId: string): GoalResponsibilityObservation | undefined {
    const value = this.observations.get(goalId)
    return value && this.versions.get(goalId) === value.scope ? value : undefined
  }
  private schedule(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined }
    if (this.disposed) return
    let due = Infinity
    for (const deadline of this.deadlines.values()) due = Math.min(due, deadline)
    if (!Number.isFinite(due)) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      const now = Date.now()
      for (const [id, deadline] of this.deadlines) if (deadline <= now) void this.refresh(id)
    }, Math.max(1, due - Date.now()))
    this.timer.unref?.()
  }
  async observe(goal: Demand, work: Pick<GoalDelegationResult, 'delegations' | 'planState' | 'observations' | 'startObservations'>): Promise<GoalResponsibilityObservation> {
    const now = Date.now(), references = demandExecutionReferences({ delegations: work.delegations, dispatches: goal.dispatches ?? [] })
    const starts = new Map((work.startObservations ?? []).map(item => [item.operationId, item]))
    const delegations = new Map(work.delegations.map(item => [item.operationId, item]))
    const observations = new Map((work.observations ?? []).map(item => [item.operationId, item]))
    const planNodes = new Map(work.planState?.nodes.map(node => [node.id, node]))
    const states = new Map<string, Promise<AgentMuxAgentRuntimeStatus>>()
    const status = (host: string, session: string) => {
      const id = key(host, session), prior = states.get(id)
      if (prior) return prior
      const pending = this.runtime.observeGoalAgent(host, session); states.set(id, pending); return pending
    }
    const supervisorReference = goal.supervisorSessionId && typeof goal.supervisorSessionId !== 'string' ? goal.supervisorSessionId : undefined
    let supervisor: GoalSupervisorObservation = { agentSessionId: typeof goal.supervisorSessionId === 'string' ? goal.supervisorSessionId : null, ...(supervisorReference ? { agentReference: supervisorReference } : {}), state: supervisorReference ? 'unknown' : 'missing', reason: supervisorReference ? 'The original Source-qualified Supervisor is retained; its automatic management observation is not available through the legacy Host owner.' : 'Choose a Supervisor for this original Goal.' }
    const supervisorId = typeof goal.supervisorSessionId === 'string' ? goal.supervisorSessionId : undefined
    // Resolve the original Host first. A Supervisor may already have a worker read in this observation.
    const management = supervisorId ? goalSupervisorHost(goal, {
      resolveGoalAgent: async id => ({ hostId: this.runtime.locateGoalAgentHost(id) })
    }).then(async hostId => ({ hostId, status: await status(hostId, supervisorId) })) : null
    const supervisorRead = management ? management.then(value => {
      const observed = value.status
      supervisor = { agentSessionId: supervisorId ?? null, hostId: value.hostId, runId: observed.run.runId,
        state: observed.run.state !== 'running' ? 'ended' : currentAgentSemanticStatus(observed.session.semanticStatus)?.state === 'error' ? 'blocked'
          : observed.observation.semantic === 'unknown' || observed.observation.readiness === 'unknown' || observed.observation.stale && observed.observation.semantic === 'active'
          ? 'unknown' : observed.observation.semantic === 'active' || observed.observation.readiness === 'pending' ? 'busy' : 'available',
        reason: observed.run.state !== 'running' ? 'The original management Run ended. Recover its original Session or explicitly assign responsibility.'
          : currentAgentSemanticStatus(observed.session.semanticStatus)?.state === 'error' ? 'Core reports an original native management error. Keep its Session and inspect or continue its responsibility.'
          : observed.observation.semantic === 'unknown' || observed.observation.stale && observed.observation.semantic === 'active' ? 'Management observation is unknown; its original Session and capabilities are retained.'
          : 'The exact management Session was observed at its original Host.' }
    }).catch(error => { supervisor = { agentSessionId: supervisorId ?? null, state: 'unknown', reason: 'Observing the original management Session failed: ' + describe(error) } }) : Promise.resolve()
    const facts = await Promise.all(references.map(async execution => {
      const fact: GoalExecutionFacts = { execution, inputConfirmed: false }
      if (execution.kind === 'start') {
        const start = starts.get(execution.operationId)
        fact.inputConfirmed = start?.input.state === 'confirmed'
        if (start?.originalRun) fact.originalRun = start.originalRun
        if (start?.unknown ?? start?.input.reason) fact.unknown = (start?.unknown ?? start?.input.reason)!
      } else {
        const saved = delegations.get(execution.operationId)
        const observed = observations.get(execution.operationId)
        fact.inputConfirmed = Boolean(saved?.linkedAt && observed?.communication && observed.communication.source.delivery.state === 'delivered')
        if (observed?.workerRun) fact.originalRun = observed.workerRun
        fact.report = Boolean(saved?.report || observed?.recoverableReport); fact.collected = Boolean(saved?.collection)
        const node = saved?.planNodeId ? planNodes.get(saved.planNodeId) : undefined
        const ticketState = goalPlanAttemptState(node, execution.operationId)
        if (ticketState !== undefined) fact.ticketState = ticketState
        if (observed?.unknown) fact.unknown = observed.unknown
      }
      if (isClosedGoalPlanAttempt(fact.ticketState)) return fact
      if ('target' in execution) fact.unknown = 'Read this original execution using its current Source access. Its last input receipt and Agent remain retained.'
      else try { fact.status = await status(execution.hostId, execution.agentSessionId) }
      catch (error) { fact.unknown = [fact.unknown, describe(error)].filter(Boolean).join(' ') }
      if (this.startupIssue) fact.unknown = [fact.unknown, this.startupIssue].filter(Boolean).join(' ')
      return fact
    }))
    await supervisorRead
    const unresolved = new Map<string, number>()
    const scoped = facts.map(fact => {
      const { execution } = fact
      const runKey = 'target' in execution
        ? JSON.stringify(['runtime', execution.target.execution.runtimeId, execution.target.execution.agentSessionId, execution.runId])
        : JSON.stringify([execution.hostId, execution.agentSessionId, currentGoalExecutionStatus(fact)?.run.runId ?? execution.runId])
      if (fact.inputConfirmed && !fact.collected && !fact.report && !isClosedGoalPlanAttempt(fact.ticketState))
        unresolved.set(runKey, (unresolved.get(runKey) ?? 0) + 1)
      return { fact, runKey }
    })
    const progress = latestDemandProgress(goal), indexed = { progress, handoffs: demandHandoffDestinations(goal, progress) }
    const executions = scoped.map(({ fact, runKey }) => observeGoalExecution(goal, fact, now, (unresolved.get(runKey) ?? 0) > 1, indexed))
    const result = { scope: demandResponsibilityScope(goal), observedAt: now, supervisor, executions }
    // Explicit reads keep every original binding. Only live work drives automatic progress.
    if (!this.disposed) this.remember(goal.id, { ...result, executions: executions.filter(row => row.phase !== 'closed') })
    return result
  }
  async progress(goalId: string, input: DemandProgressInput, _context: AgentMuxRpcCallContext, authority: GoalDelegationAuthority): Promise<DemandReceipt> {
    const goal = await this.demands.get(goalId)
    if (!goal || !demandExecutionReferences(goal).some(ref => sameDemandExecution(ref, input.execution))) throw new AgentMuxError('Progress requires this original Goal execution.', 'CONTROL_REQUEST_CONFLICT')
    const manager = await isGoalSupervisor(goal, authority, this.runtime)
    if (!manager && ('target' in input.execution || authority.actor.id !== input.execution.agentSessionId || authority.hostId !== input.execution.hostId || authority.runId !== input.execution.runId))
      throw new AgentMuxError('Progress requires the authenticated original worker Run or current management authority. Native input remains available.', 'CONTROL_PERMISSION_DENIED')
    let observed: AgentMuxAgentRuntimeStatus | undefined
    const { execution } = input
    if (!('target' in execution)) try {
      const status = await this.runtime.observeGoalAgent(execution.hostId, execution.agentSessionId)
      const facts: GoalExecutionFacts = { execution, status, inputConfirmed: false }
      if (manager && status.run.runId !== execution.runId && this.runtime.observeOriginalRun)
        facts.originalRun = await this.runtime.observeOriginalRun(execution.hostId, execution.runId)
      observed = currentGoalExecutionStatus(facts)
    } catch { /* A blocked/progress declaration remains possible with unknown observation. */ }
    if (input.phase === 'handed-off' && input.handoffExecution) {
      const target = await this.read(goalId, { principal }, 'handoff')
      if (!target.responsibility?.executions.some(row => sameDemandExecution(row.execution, input.handoffExecution!) && row.binding === 'confirmed'))
        throw new AgentMuxError('Handoff requires the actual verified target execution. A proposed next Agent is not a handoff.', 'CONTROL_REQUEST_CONFLICT')
    }
    return this.demands.recordProgress(goalId, input, { author: authority.actor,
      ...(authority.runtimeId ? { runtimeId: authority.runtimeId } : {}),
      reportingRunId: authority.actor.kind === 'agent' ? authority.runId ?? null : null, basis: goalResponsibilityBasis(observed) })
  }
}
