import { getAmuxProtocolTemplate, renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { formatGoalConfirmation } from '@agentmux/core/agent-message-render'
import { goalRoleGuidance } from '@agentmux/core/goal-role-guidance'
import { createHash } from 'node:crypto'
import { AgentMuxError, agentPromptCondition, decideContinuousProgress, decideFutureProgress, type AgentMuxClientEvent, type AgentMuxRpcCallContext } from '@agentmux/core'
import { currentGoalGrounding, demandExecutionReferences, demandPatrolScope, completedGoalPlanRequest, type Demand, type DemandPatrol, type DemandPatrolAttempt,
  type DemandPatrolReportInput, type DemandPatrolTarget, type DemandStore, type DemandStoreChanges, type DemandStoreSnapshot } from '@agentmux/demand'
import type { GoalDelegationAuthority, GoalDelegationParamsMap, GoalDelegationResult } from '@agentmux/core/goal-delegation'
import type { GoalPatrolObservation } from '@agentmux/core/goal-patrol'
import type { DemandEvidence } from '@agentmux/demand/goals'
import { demandPatrolByRequest, goalAdvanceAttemptedReminders, goalAdvancement, goalAdvanceIsCurrent, goalAdvanceReminderAttempted, matchesDemandPatrolBinding, pendingDemandPatrol } from '@agentmux/demand/goal-patrol'
import { goalSupervisorHost } from './goal-supervisor-identity.js'
import { GoalAdvanceObserver, type GoalAdvancePort, type GoalAdvanceQualification } from './goal-advance-observer.js'
import type { GoalRuntimePort } from './goal-runtime.js'

type Runtime = Pick<GoalRuntimePort, 'resolveGoalAgent' | 'observeCoreEvents' | 'observeInputOccupation' | 'saveGoalAttention' |
  'disableGoalAttention' | 'inspectGoalAttention' | 'observeContinuousProgress' | 'submitPrompt' | 'observeGoalAgent'> & Partial<Pick<GoalRuntimePort, 'goalHostRuntimeId'>>
const key = (a: string, b: string) => JSON.stringify([a, b])
const describe = (e: unknown) => e instanceof Error ? e.message : String(e)
type PatrolRequestOptions = Pick<GoalDelegationParamsMap['goal.patrol'], 'expectedSupervisor' | 'assignAtUpdatedAt'> & { purpose?: 'plan' }
const isSupervisorNotice = (patrol: DemandPatrol) => patrol.purpose === 'confirmation' || patrol.purpose === 'decision'

function decisionRecipient(goal: Demand, patrol: DemandPatrol) {
  if (patrol.purpose !== 'decision') return
  const question = goal.decisionRequests?.at(-1), answer = question?.resolution, target = patrol.attempts.at(-1)?.target
  if (!question || answer?.kind !== 'answer' || answer.supersededAt !== undefined || answer.operationId !== patrol.operationId ||
      question.askedBy.agentSessionId !== goal.supervisorSessionId || question.askedBy.agentSessionId !== patrol.supervisorAgentSessionId ||
      question.askedBy.hostId !== patrol.recipientHostId || target && target.runtimeId !== question.askedBy.runtimeId)
    throw new AgentMuxError('The decision or its original Supervisor changed. Read the retained answer in the original Goal.', 'CONTROL_REQUEST_CONFLICT')
  return question.askedBy
}

const input = (attempt: DemandPatrolAttempt) => ({ hostId: attempt.target.hostId, supervisorAgentSessionId: attempt.target.agentSessionId,
  supervisorRunId: attempt.target.runId, intentId: attempt.intentId, operationId: attempt.operationId, agentMuxNote: attempt.agentMuxNote,
  ...(attempt.target.runtimeId === undefined ? {} : { expectedRuntimeId: attempt.target.runtimeId }),
  ...(attempt.inputEpoch === undefined ? {} : { inputEpoch: attempt.inputEpoch }) })

/** Original Goal business records + original conditional Core Input; no new queue or periodic loop. */
export class GoalPatrolOwner {
  private readonly flights = new Map<string, Promise<void>>()
  private readonly scopes = new Map<string, AbortController>()
  private readonly dirty = new Set<string>()
  private readonly runs = new Map<string, Set<string>>()
  private readonly sessions = new Map<string, Set<string>>()
  private readonly hosts = new Map<string, Set<string>>()
  private readonly noticeInputs = new Map<string, string>()
  private readonly goals = new Map<string, string>()
  private readonly issues = new Map<string, string>()
  private releases: Array<() => void> = []
  private readonly lifetime = new AbortController()
  private revision = -1
  private readonly indexed = new Map<string, { operations: string[]; remove(): void }>()
  private readonly advancement?: GoalAdvanceObserver
  constructor(private readonly demands: DemandStore, private readonly runtime: Runtime,
    private readonly read: (goalId: string, context: AgentMuxRpcCallContext) => Promise<GoalDelegationResult>,
    private readonly changed: (ids: string[]) => void,
    private readonly workflowPlan?: () => Promise<unknown>,
    private readonly advance?: GoalAdvancePort) {
    if (advance) this.advancement = new GoalAdvanceObserver(demands, runtime, advance,
      (goalId, op, qualification) => this.check(goalId, op, qualification), attempt => this.confirmedInput(attempt))
  }
  async start(): Promise<void> {
    this.releases.push(this.demands.subscribe((snapshot, _ids, changes) => this.index(snapshot, changes)))
    this.releases.push(this.runtime.observeCoreEvents(['agent-session', 'agent-status', 'process-state', 'agent-input', 'connection-state'],
      (host, event) => this.event(host, event), undefined, host => this.event(host)))
    this.releases.push(this.runtime.observeInputOccupation(control => {
      const target = key(control.hostId, control.agentSessionId)
      for (const id of this.sessions.get(target) ?? [])
        this.scopes.get(id)?.abort(new Error('The original PMO input became occupied; its draft is retained.'))
      this.advancement?.inputOccupied(control)
    }))
    try { this.index(await this.demands.snapshot()) } catch (e) { if (this.revision < 0) this.issues.set('startup', describe(e)) }
  }
  dispose(): void {
    this.lifetime.abort()
    this.advancement?.dispose()
    for (const release of this.releases.splice(0)) release()
  }
  private index(snapshot: DemandStoreSnapshot, changes?: DemandStoreChanges): void {
    if (snapshot.revision <= this.revision) return
    this.issues.delete('startup')
    const complete = this.revision < 0 || !changes || snapshot.revision !== this.revision + 1
    const records = new Map<string, Demand | null>(complete ? snapshot.demands.map(goal => [goal.id, goal]) : changes)
    if (complete) for (const id of this.indexed.keys()) if (!records.has(id)) records.set(id, null)
    this.revision = snapshot.revision
    for (const [goalId, goal] of records) {
      this.advancement?.index(goalId, goal)
      const previous = this.indexed.get(goalId)
      previous?.remove(); this.indexed.delete(goalId)
      const active = new Set<string>(), removals: Array<() => void> = []
      const add = (map: Map<string, Set<string>>, name: string, id: string) => {
        const entries = map.get(name) ?? new Set<string>(); entries.add(id); map.set(name, entries)
        removals.push(() => { const current = map.get(name)!; current.delete(id); if (!current.size) map.delete(name) })
      }
      if (goal) for (const patrol of goal.patrols ?? []) {
        const id = key(goal.id, patrol.operationId), attempt = patrol.attempts.at(-1)
        if (patrol.purpose === 'advance') continue
        const host = attempt?.target.hostId ?? patrol.recipientHostId, session = patrol.supervisorAgentSessionId
        if (patrol.report || completedGoalPlanRequest(goal, patrol) || !host || !session || attempt?.supersededAt || goal.status === 'done' || goal.status === 'cancelled' ||
          goal.supervisorSessionId !== session || demandPatrolScope(goal, patrol.purpose) !== patrol.expectedScope) {
          this.scopes.get(id)?.abort(new Error('The frozen inspection scope changed; the request is retained.')); continue
        }
        active.add(id); add(this.sessions, key(host, session), id)
        if (attempt && isSupervisorNotice(patrol)) {
          const original = key(host, attempt.operationId)
          this.noticeInputs.set(original, goalId); removals.push(() => { this.noticeInputs.delete(original) })
          // The original receipt may still arrive. No later status event can grant another send.
          if (attempt.attemptedAt) { this.goals.delete(id); continue }
        }
        add(this.hosts, host, id)
        if (attempt) add(this.runs, key(host, attempt.target.runId), id)
        const epoch = JSON.stringify([patrol.expectedScope, attempt])
        if (this.goals.get(id) !== epoch) { this.goals.set(id, epoch); queueMicrotask(() => { void this.check(goal.id, patrol.operationId) }) }
      }
      for (const id of previous?.operations ?? []) if (!active.has(id)) {
        this.scopes.get(id)?.abort(new Error('The frozen inspection scope changed; the request is retained.'))
        this.goals.delete(id); this.issues.delete(id)
      }
      if (goal) this.indexed.set(goalId, { operations: [...active], remove: () => { for (const remove of removals) remove() } })
    }
  }
  private event(host: string, event?: AgentMuxClientEvent): void {
    if (event?.type === 'agent-input' && event.receipt.ref.key.kind === 'prompt') {
      const goalId = this.noticeInputs.get(key(host, event.receipt.ref.key.submissionId))
      if (goalId) this.changed([goalId])
    }
    const sid = !event ? null : event.type === 'agent-session' ? event.session.agentSessionId : event.type === 'agent-input' ? event.receipt.ref.key.agentSessionId : 'agentSessionId' in event ? event.agentSessionId : null
    const hostChanged = !event || event.type === 'connection-state'
    this.advancement?.observe(host, sid ?? null, hostChanged)
    const refs = sid ? this.sessions.get(key(host, sid)) : event?.type === 'process-state' ? this.runs.get(key(host, event.run.runId)) : hostChanged ? this.hosts.get(host) : undefined
    for (const ref of refs ?? []) if (this.goals.has(ref)) {
      const [goalId, patrolId] = JSON.parse(ref) as [string, string]
      void this.check(goalId, patrolId)
    }
  }

  private async exact(goalId: string, operationId: string) {
    const goal = await this.demands.get(goalId), patrol = demandPatrolByRequest(goal?.patrols, operationId)
    if (!goal || !patrol) throw new AgentMuxError('The original Goal inspection is unavailable. Preserve its operation and original work.', 'CONTROL_UNAVAILABLE')
    return { goal, patrol }
  }
  private attempt(goalId: string, patrolId: string, target: DemandPatrolTarget, context: string, suffix: string, purpose?: DemandPatrol['purpose']): Omit<DemandPatrolAttempt, 'preparedAt'> {
    const operationId = 'goal-patrol-' + createHash('sha256').update(JSON.stringify([goalId, patrolId, suffix])).digest('hex')
    if (purpose === 'decision') {
      const { decisionId } = JSON.parse(context)
      return { operationId, actionOperationId: suffix, intentId: operationId, target,
        agentMuxNote: renderAmuxProtocol('goal-task', 'decision', { goalId: JSON.stringify(goalId),
          decisionId: JSON.stringify(decisionId), operationId: JSON.stringify(patrolId) }) }
    }
    if (purpose === 'confirmation') {
      const { goalUrl, alignmentRevision } = JSON.parse(context)
      return { operationId, actionOperationId: suffix, intentId: operationId, target,
        agentMuxNote: formatGoalConfirmation({ goalUrl, alignmentRevision, operationId: patrolId }) }
    }
    if (purpose === 'plan') {
      const guidance = goalRoleGuidance({ role: 'manager', goalId, agentSessionId: target.agentSessionId, runId: target.runId, source: { kind: 'goal-plan-request', operationId: patrolId } })
      return { operationId, actionOperationId: suffix, intentId: operationId, target, agentMuxNote: JSON.stringify({ schema: 'agentmux.goal-plan-request.v1',
        goalId, requestOperationId: patrolId, inputOperationId: operationId, target, context: JSON.parse(context),
        next: getAmuxProtocolTemplate('goal-task', 'plan') }) + '\n\n' + guidance }
    }
    const frozen = JSON.parse(context) as { alignmentRevision: number | null; executions: unknown[]; alerts: unknown[]; reports: unknown[]; evidence: DemandEvidence[] }
    // The original Goal holds full tasks/results. Carry exact references and an explicit bounded excerpt.
    const excerpt = { alignmentRevision: frozen.alignmentRevision, executionCount: frozen.executions.length,
      executions: frozen.executions.slice(0, 8), alerts: frozen.alerts.slice(0, 8), reports: frozen.reports.slice(0, 8), evidence: frozen.evidence.slice(0, 8),
      excerpted: frozen.executions.length > 8 || frozen.alerts.length > 8 || frozen.reports.length > 8 || frozen.evidence.length > 8 }
    let encoded = JSON.stringify(excerpt)
    if (Buffer.byteLength(encoded, 'utf8') > 24_000) encoded = JSON.stringify({ alignmentRevision: frozen.alignmentRevision,
      executionCount: frozen.executions.length, excerpted: true, reason: 'Full original identities/evidence exceed this input excerpt; read the retained Goal/patrol.' })
    const guidance = goalRoleGuidance({ role: 'manager', goalId, agentSessionId: target.agentSessionId, runId: target.runId, source: { kind: 'goal-patrol', operationId: patrolId } })
    return { operationId, actionOperationId: suffix, intentId: operationId, target, agentMuxNote: JSON.stringify({ schema: 'agentmux.goal-patrol.v1', goalId, patrolOperationId: patrolId,
      inputOperationId: operationId, target, context: JSON.parse(encoded), read: { method: 'goal.delegations', params: { goalId }, patrolOperationId: patrolId },
      next: getAmuxProtocolTemplate('goal-task', 'patrol') }) + '\n\n' + guidance }

  }
  async request(goalId: string, operationId: string, context: AgentMuxRpcCallContext, authority: GoalDelegationAuthority,
    { purpose, expectedSupervisor, assignAtUpdatedAt }: PatrolRequestOptions = {}): Promise<DemandPatrol> {
    const current = await this.demands.get(goalId)
    if (!current) throw new AgentMuxError('The original Goal is unavailable.', 'CONTROL_UNAVAILABLE')
    if (assignAtUpdatedAt !== undefined && (authority.actor.kind === 'agent' || !expectedSupervisor))
      throw new AgentMuxError('This combined assignment requires an authenticated person or device and the exact chosen Supervisor.', 'CONTROL_PERMISSION_DENIED')
    const assigning = assignAtUpdatedAt !== undefined && expectedSupervisor
    const goal = assigning ? { ...current, supervisorSessionId: assigning.agentSessionId } : current
    if (purpose !== 'plan' && authority.actor.kind === 'agent' && authority.actor.id !== goal.supervisorSessionId && !demandExecutionReferences(goal).some(ref => !('target' in ref) && ref.agentSessionId === authority.actor.id))
      throw new AgentMuxError('Only this Goal’s original execution or management authority can request inspection.', 'CONTROL_PERMISSION_DENIED')
    const original = demandPatrolByRequest(goal.patrols, operationId)
    if (original) {
      if (original.purpose !== purpose || expectedSupervisor && !matchesDemandPatrolBinding(original.attempts[0]?.target, expectedSupervisor))
        throw new AgentMuxError('This original operation belongs to another Goal request purpose or Supervisor. Its original input is retained.', 'CONTROL_REQUEST_CONFLICT')
      await this.check(goalId, original.operationId); return original
    }
    if (assigning && (current.updatedAt !== assignAtUpdatedAt || current.status === 'done' || current.status === 'cancelled'))
      throw new AgentMuxError('The Goal changed before saving the assignment. Read the current Goal and choose its next action.', 'CONTROL_REQUEST_CONFLICT')
    if (expectedSupervisor && goal.supervisorSessionId !== expectedSupervisor.agentSessionId)
      throw new AgentMuxError('The chosen Supervisor changed before inspection. Read the original Goal and its current responsibility.', 'CONTROL_REQUEST_CONFLICT')
    if (goal.supervisorSessionId && typeof goal.supervisorSessionId !== 'string') throw new AgentMuxError('This Source-qualified Supervisor has no approved automatic patrol contract. Its original relation and work remain retained.', 'CONTROL_UNAVAILABLE')
    if (purpose === 'plan' && !goal.supervisorSessionId) throw new AgentMuxError('This Goal has no Supervisor. Keep this planning request and choose a Supervisor in the original Goal relationships, then explicitly send it.', 'GOAL_PLAN_SUPERVISOR_REQUIRED')
    let planningHost: string | undefined
    if (purpose === 'plan') { try { planningHost = await goalSupervisorHost(goal, this.runtime) } catch (error) { this.issues.set(key(goalId, operationId), describe(error)) } }
    if (purpose === 'plan' && authority.actor.kind === 'agent' && authority.actor.id === goal.supervisorSessionId && planningHost !== undefined && authority.hostId === planningHost) throw new AgentMuxError('You are this Goal’s Supervisor. Read goal plan and save at the original Goal instead of requesting a plan from yourself.', 'GOAL_PLAN_REQUEST_SELF')
    const expectedScope = demandPatrolScope(goal, purpose)
    const retained = pendingDemandPatrol(goal, purpose, expectedScope)
    if (retained && !assigning) {
      await context.assertCurrent?.()
      const receipt = await this.demands.preparePatrol(goalId, { operationId, expectedScope, coalesceWith: retained.operationId,
        ...(purpose === 'plan' ? { purpose, planRevision: retained.planRevision! } : {}),
        ...(expectedSupervisor ? { expectedSupervisor } : {}),
        supervisorAgentSessionId: retained.supervisorAgentSessionId, executions: retained.executions, context: retained.context, requestedBy: authority.actor })
      const saved = demandPatrolByRequest(receipt.demand.patrols, operationId)!
      await this.check(goalId, saved.operationId); return saved
    }
    // Reading exact original work is the request basis, not an inference from its title/UI.
    const executions = purpose === 'plan' ? [] : demandExecutionReferences(goal)
    const work = executions.length ? await this.read(goalId, context) : undefined
    let target: DemandPatrolTarget | undefined
    if (goal.supervisorSessionId && (purpose !== 'plan' || planningHost !== undefined)) { try {
      // The caller's expected identity qualifies the original route; it does not pick a Host.
      const resolved = await this.runtime.resolveGoalAgent(goal.supervisorSessionId, planningHost), session = resolved.status.session
      target = { hostId: resolved.hostId, agentSessionId: session.agentSessionId, runId: session.run.runId, providerId: session.providerId, workspacePath: session.workspacePath }
    } catch (e) { this.issues.set(key(goalId, operationId), describe(e)) } }
    if (expectedSupervisor && !matchesDemandPatrolBinding(target, expectedSupervisor))
      throw new AgentMuxError('The chosen Supervisor Host or Run changed. Inspect that exact Agent before requesting inspection.', 'CONTROL_REQUEST_CONFLICT')
    const grounding = purpose === 'plan' ? undefined : currentGoalGrounding(goal)
    const frozen = purpose === 'plan' ? JSON.stringify({ goalId, expectedScope, title: goal.title, description: goal.description,
      requestedBy: authority.actor, requester: authority, requestOperationId: operationId, supervisorAgentSessionId: goal.supervisorSessionId,
      alignment: goal.alignment ?? null, planRevision: goal.plan?.revision ?? 0,
      ...(this.workflowPlan ? { workflow: await this.workflowPlan().catch(error => ({ status: 'unknown', reason: describe(error) })) } : {}) }) : JSON.stringify({ goalId, expectedScope, alignmentRevision: goal.alignment?.revision ?? null, executions,
      alerts: work?.responsibility?.executions.filter(row => row.alert).map(row => ({ execution: row.execution, phase: row.phase, alert: row.alert, basis: row.basis })) ?? [],
      reports: (goal.delegations ?? []).filter(d => d.report).map(d => ({ delegationOperationId: d.operationId, sourceMessageId: d.sourceMessageId, reportOperationId: d.report!.operationId, replyMessageId: d.report!.replyMessageId })),
      progressOperations: (goal.progressUpdates ?? []).map(update => update.operationId), groundingSubmissionId: grounding?.submissionId ?? null,
      evidence: [...new Map([...(grounding?.checks ?? []).flatMap(c => c.evidence), ...(goal.progressUpdates ?? []).flatMap(p => p.evidence)].map(evidence => [JSON.stringify(evidence), evidence])).values()] })
    await context.assertCurrent?.()
    const receipt = await this.demands.preparePatrol(goalId, { operationId, expectedScope, ...(purpose === 'plan' ? { purpose, planRevision: goal.plan?.revision ?? 0 } : {}), supervisorAgentSessionId: goal.supervisorSessionId,
      ...(expectedSupervisor ? { expectedSupervisor } : {}), ...(assignAtUpdatedAt === undefined ? {} : { assignAtUpdatedAt }),
      executions, context: frozen, requestedBy: authority.actor,
      ...(target ? { attempt: this.attempt(goalId, operationId, target, frozen, operationId, purpose) } : {}) })
    const saved = demandPatrolByRequest(receipt.demand.patrols, operationId)!
    await this.check(goalId, saved.operationId)
    return saved
  }
  private check(goalId: string, patrolId: string, advancement?: GoalAdvanceQualification): Promise<void> {
    const id = key(goalId, patrolId), previous = this.flights.get(id)
    if (previous) { this.dirty.add(id); return previous }
    if (this.lifetime.signal.aborted) return Promise.resolve()
    const controller = new AbortController(); this.scopes.set(id, controller)
    const inputs = advancement && (this.sessions.get(advancement.target) ?? new Set<string>())
    if (inputs && advancement) { inputs.add(id); this.sessions.set(advancement.target, inputs) }
    const signal = AbortSignal.any([controller.signal, this.lifetime.signal, ...(advancement ? [advancement.signal] : [])])
    const flight = this.admit(goalId, patrolId, signal, advancement?.idleKey, advancement?.reportAttempt).catch(e => { this.issues.set(id, describe(e)); this.changed([goalId]) })
      .finally(() => { if (this.flights.get(id) === flight) { this.flights.delete(id); this.scopes.delete(id) }
        if (inputs && advancement) {
          inputs.delete(id)
          if (!inputs.size && this.sessions.get(advancement.target) === inputs) this.sessions.delete(advancement.target)
        }
        if (this.dirty.delete(id) && !this.lifetime.signal.aborted) queueMicrotask(() => { void this.check(goalId, patrolId) }) })
    this.flights.set(id, flight); return flight
  }
  private async resolveTarget(agentSessionId: string, hostId?: string, runtimeId?: string): Promise<DemandPatrolTarget> {
    const resolved = await this.runtime.resolveGoalAgent(agentSessionId, hostId), session = resolved.status.session
    if (session.agentSessionId !== agentSessionId || hostId !== undefined && resolved.hostId !== hostId ||
        runtimeId !== undefined && await this.runtime.goalHostRuntimeId?.(resolved.hostId) !== runtimeId)
      throw new AgentMuxError('Reconnect the original Supervisor Session and Runtime. The saved request is retained.', 'STALE_AGENT_SESSION')
    return { hostId: resolved.hostId, agentSessionId, runId: session.run.runId, providerId: session.providerId,
      workspacePath: session.workspacePath, ...(runtimeId === undefined ? {} : { runtimeId }) }
  }
  private async admit(goalId: string, patrolId: string, signal: AbortSignal, idleKey?: string, reportAttempt?: string): Promise<void> {
    signal.throwIfAborted()
    const { goal, patrol } = await this.exact(goalId, patrolId), attempt = patrol.attempts.at(-1)
    if (attempt?.attemptedAt || attempt?.supersededAt || patrol.report || completedGoalPlanRequest(goal, patrol)) return
    if (patrol.purpose === 'advance' ? !attempt || !goalAdvanceIsCurrent(goalAdvancement(goal), patrol, attempt.target)
      : demandPatrolScope(goal, patrol.purpose) !== patrol.expectedScope) return
    if (isSupervisorNotice(patrol)) {
      if (goal.status === 'done' || goal.status === 'cancelled') return
      const recipient = decisionRecipient(goal, patrol)
      const host = recipient?.hostId ?? await goalSupervisorHost(goal, this.runtime)
      if (host !== patrol.recipientHostId) throw new AgentMuxError('The saved notice names a different Supervisor Host. The notice is retained.', 'STALE_AGENT_SESSION')
      if (!attempt && patrol.supervisorAgentSessionId) {
        const target = await this.resolveTarget(patrol.supervisorAgentSessionId, host, recipient?.runtimeId)
        signal.throwIfAborted()
        await this.demands.continuePatrol(goalId, patrolId, null, this.attempt(goalId, patrolId, target, patrol.context, patrolId, patrol.purpose))
        return // The stored attempt's exact Run is indexed by the existing Goal subscription.
      }
    }
    if (!attempt) return
    const target = attempt.target
    const advance = patrol.purpose === 'advance' ? this.advance : undefined
    if (patrol.purpose === 'advance' && (!advance || !idleKey || !target.runtimeId || await advance.managed(goal))) return
    const assertAdvancement = advance && (async () => {
      signal.throwIfAborted()
      const current = await this.demands.get(goalId)
      if (!current || !goalAdvanceIsCurrent(goalAdvancement(current), patrol, target) || await advance.managed(current) ||
          await advance.runtimeId(target.hostId) !== target.runtimeId || !await advance.inputClear(target, signal))
        throw new AgentMuxError('The original Goal, Supervisor or input window changed before advancement. Its work and manual inputs are retained.', 'CONTROL_REQUEST_CONFLICT')
    })
    await assertAdvancement?.()
    signal.throwIfAborted(); await this.runtime.saveGoalAttention(input(attempt)); signal.throwIfAborted()
    const observation = await this.runtime.observeContinuousProgress({ ...target, futureIntentId: attempt.intentId }, attempt.operationId, Date.now(), signal)
    if (observation.session.run.runId !== target.runId) throw new AgentMuxError('The saved PMO Run changed. Recover the same Session and explicitly continue this never-attempted request.', 'STALE_AGENT_SESSION')
    const occurrence = { intentId: attempt.intentId, occurrenceAt: attempt.preparedAt }, decision = decideFutureProgress(observation, occurrence)
    if (advance) {
      const currentIdle = decideContinuousProgress(observation)
      if (currentIdle.kind !== 'send' || idleKey !== JSON.stringify([target.runId, currentIdle.completionId, observation.inputByte])) return
      await assertAdvancement?.()
    }
    if (decision.kind !== 'send') {
      const request = patrol.purpose === 'plan' ? 'planning request' : 'continuation notice'
      const reason = decision.reason === 'working' || decision.reason === 'stale-working'
        ? `The Supervisor is working. This saved ${request} waits for an eligible input window.`
        : decision.reason === 'user-input-changed' ? `The Supervisor has unsent input. Its draft is retained while this saved ${request} waits.`
        : decision.reason === 'interaction-pending' ? `The Supervisor has a native question or permission waiting. Open its original conversation; this ${request} is retained.`
        : `The Supervisor’s input readiness is not confirmed. Read its original status; the saved ${request} and healthy capabilities are retained.`
      this.issues.set(key(goalId, patrolId), patrol.purpose === undefined ? decision.reason : reason); this.changed([goalId]); return
    }
    signal.throwIfAborted()
    const reportTarget = reportAttempt && advance?.reportInbox?.target(goal, reportAttempt, target.hostId, observation.session, attempt.operationId)
    if (reportTarget && advance?.reportInbox) {
      const result = await advance.reportInbox.submit(target.hostId, { target: reportTarget, condition: agentPromptCondition(observation.session),
        intent: { ...occurrence, inputByte: observation.inputByte! } }, signal, assertAdvancement)
      if (result !== 'independent') {
        if (result === 'attempted') await this.demands.markPatrolAttempt(goalId, patrolId, attempt.operationId)
        this.issues.delete(key(goalId, patrolId))
        this.changed([goalId])
        return
      }
    }
    const admission = await this.demands.markPatrolAttempt(goalId, patrolId, attempt.operationId)
    if (admission.replayed) return // Another original owner already attempted; this read grants no submit.
    signal.throwIfAborted()
    const submission = [{ kind: 'agent', hostId: target.hostId, agentSessionId: target.agentSessionId, run: { runId: target.runId },
      ...(target.runtimeId === undefined ? {} : { expectedRuntimeId: target.runtimeId }) },
      '', attempt.operationId, agentPromptCondition(observation.session), { futureIntent: occurrence, inputByte: observation.inputByte!, signal,
        isCurrent: () => !signal.aborted }, undefined, undefined, attempt.agentMuxNote, 'api'] as const
    if (assertAdvancement) await this.runtime.submitPrompt(...submission, undefined, { signal, assertCurrent: assertAdvancement })
    else await this.runtime.submitPrompt(...submission)
    this.issues.delete(key(goalId, patrolId)); this.changed([goalId])
  }
  async continue(goalId: string, patrolId: string, operationId: string, expectedRunId: string, context: AgentMuxRpcCallContext, authority: GoalDelegationAuthority): Promise<void> {
    const { goal, patrol } = await this.exact(goalId, patrolId)
    if (patrol.purpose === 'advance') throw new AgentMuxError('Read this original advancement reminder. Continue work through its exact Ticket.', 'CONTROL_REQUEST_CONFLICT')
    const recipient = decisionRecipient(goal, patrol)
    if (!patrol.supervisorAgentSessionId || authority.actor.kind === 'agent' && (authority.actor.id !== patrol.supervisorAgentSessionId ||
        recipient && (authority.hostId !== recipient.hostId || authority.runtimeId !== recipient.runtimeId)))
      throw new AgentMuxError('Continue requires this original PMO or an admitted person/device.', 'CONTROL_PERMISSION_DENIED')
    const originalAction = patrol.attempts.find(item => item.actionOperationId === operationId)
    if (originalAction) {
      if (originalAction.target.runId !== expectedRunId) throw new AgentMuxError('This original continuation action names another Run. Read the saved action without changing its input.', 'CONTROL_REQUEST_CONFLICT')
      await this.check(goalId, patrolId); return
    }
    if (patrol.report || completedGoalPlanRequest(goal, patrol) || goal.supervisorSessionId !== patrol.supervisorAgentSessionId || demandPatrolScope(goal, patrol.purpose) !== patrol.expectedScope)
      throw new AgentMuxError('The original inspection scope changed. Preserve this request and explicitly inspect the current Goal.', 'CONTROL_REQUEST_CONFLICT')
    const id = key(goalId, patrolId)
    this.scopes.get(id)?.abort(new Error('Explicit continuation fences the original pending admission.'))
    await this.flights.get(id)
    const refreshed = await this.exact(goalId, patrolId), previous = refreshed.patrol.attempts.at(-1)
    if (refreshed.patrol.attempts.some(item => item.attemptedAt)) throw new AgentMuxError('The original input may have been attempted. Inspect it or report the real inspection; no input was resent.', 'CONTROL_REQUEST_CONFLICT')
    const originalHost = previous?.target.hostId ?? patrol.recipientHostId ?? (patrol.purpose === 'plan' ? await goalSupervisorHost(goal, this.runtime) : undefined)
    const target = await this.resolveTarget(patrol.supervisorAgentSessionId, originalHost, recipient?.runtimeId)
    await context.assertCurrent?.()
    if (target.runId !== expectedRunId || previous && expectedRunId === previous.target.runId)
      throw new AgentMuxError('Continue requires the explicitly recovered same Session at its exact new Run, or the first confirmed route of its retained request.', 'STALE_AGENT_SESSION')
    if (previous) {
      if (await this.runtime.inspectGoalAttention(input(previous))) throw new AgentMuxError('The old input claim exists. Inspect its original receipt; no new attempt is allowed.', 'CONTROL_REQUEST_CONFLICT')
      await this.runtime.disableGoalAttention(input(previous))
    }
    await this.demands.continuePatrol(goalId, patrolId, previous?.operationId ?? null, this.attempt(goalId, patrolId, target, patrol.context, operationId, patrol.purpose))
    await this.check(goalId, patrolId)
  }
  async report(goalId: string, patrolId: string, report: DemandPatrolReportInput, authority: GoalDelegationAuthority): Promise<void> {
    const { patrol } = await this.exact(goalId, patrolId)
    if (patrol.purpose === 'plan') throw new AgentMuxError('A planning request is completed by saving the plan, not an inspection report. Read goal plan, then use goal plan append or goal plan revise.', 'CONTROL_REQUEST_CONFLICT')
    if (isSupervisorNotice(patrol)) throw new AgentMuxError('Continue the original Goal and report through its normal work path.', 'CONTROL_REQUEST_CONFLICT')
    if (authority.actor.kind !== 'agent' || !authority.runId || authority.actor.id !== patrol.supervisorAgentSessionId)
      throw new AgentMuxError('Only the authenticated original PMO can report an actual inspection, including from its recovered Run.', 'CONTROL_PERMISSION_DENIED')
    const resolved = await this.runtime.resolveGoalAgent(authority.actor.id)
    if (resolved.hostId !== authority.hostId || resolved.status.session.run.runId !== authority.runId) throw new AgentMuxError('The actual reporting PMO Run is unconfirmed.', 'STALE_AGENT_SESSION')
    const originalWork = await this.read(goalId, {})
    for (const update of report.progress) if (update.phase === 'review' && update.execution.kind === 'delegation') {
      const original = originalWork.delegations.find(d => d.operationId === update.execution.operationId)
      const observed = originalWork.observations?.find(o => o.operationId === update.execution.operationId)
      if (original?.report && (!observed?.communication || !observed.communication.replies.some(reply => reply.envelope.messageId === original.report!.replyMessageId)))
        throw new AgentMuxError('The original worker reply is not confirmed at its Core source. Keep its report and inspect it before collection.', 'CONTROL_UNAVAILABLE')
    }
    const bases = new Map(await Promise.all(report.progress.map(async update => {
      if ('target' in update.execution) return [JSON.stringify(update.execution), null] as const
      try { const status = await this.runtime.observeGoalAgent(update.execution.hostId, update.execution.agentSessionId)
        return [JSON.stringify(update.execution), status.session.run.runId === update.execution.runId ? {
          stateEnteredAt: status.session.semanticStatus?.stateEnteredAt ?? null, activityRevision: status.session.semanticStatus?.currentActivityRevision ?? null,
          inputSubmissionId: status.session.promptCompletionAdmission?.submissionId ?? status.session.terminalPromptSubmission?.submissionId ?? null } : null] as const
      } catch { return [JSON.stringify(update.execution), null] as const }
    })))
    await this.demands.recordPatrolReport(goalId, patrolId, report, { agentSessionId: authority.actor.id, runId: authority.runId }, bases)
    this.changed([goalId])
  }
  async observe(goal: Demand): Promise<GoalPatrolObservation[]> {
    const requests = goal.patrols ?? []
    const advanceScope = requests.some(item => item.purpose === 'advance' && !item.attempts[0]?.attemptedAt)
      ? goalAdvancement(goal) : undefined
    const attemptedReminders = goalAdvanceAttemptedReminders(requests)
    return await Promise.all(requests.map(async patrol => {
      const attempt = patrol.attempts.at(-1), reason = this.issues.get(key(goal.id, patrol.operationId)) ?? this.issues.get('startup')
      const planRevision = completedGoalPlanRequest(goal, patrol)
      if (planRevision !== null) return { operationId: patrol.operationId, state: 'planned' as const, planRevision, reason: `Plan revision ${planRevision} is saved in this original Goal.` }
      if (patrol.report) return { operationId: patrol.operationId, state: patrol.report.applied ? 'reported' as const : 'stale' as const, reason: patrol.report.reason }
      if (isSupervisorNotice(patrol) && !attempt?.attemptedAt && (goal.status === 'done' || goal.status === 'cancelled' ||
        demandPatrolScope(goal, patrol.purpose) !== patrol.expectedScope))
        return { operationId: patrol.operationId, state: 'stale' as const, reason: 'The original Goal or Supervisor changed before notification.' }
      if (patrol.purpose === 'advance' && attempt && !attempt.attemptedAt && !goalAdvanceIsCurrent(advanceScope, patrol, attempt.target))
        return { operationId: patrol.operationId, state: 'stale' as const, reason: 'The original Goal work or Supervisor changed before the reminder.' }
      if (patrol.purpose === 'advance' && attempt && !attempt.attemptedAt &&
          goalAdvanceReminderAttempted(attemptedReminders, patrol.expectedScope, patrol.context, attempt.target))
        return { operationId: patrol.operationId, state: 'stale' as const, reason: 'The original reminder for this work has already been attempted.' }
      if (!isSupervisorNotice(patrol) && patrol.purpose !== 'advance' && demandPatrolScope(goal, patrol.purpose) !== patrol.expectedScope) return { operationId: patrol.operationId, state: 'stale' as const, reason: patrol.purpose === 'plan' ? 'The original Supervisor or proposal changed. Keep this request; explicitly ask the current Supervisor with a new operation.' : 'Original inspection scope changed. Read the current Goal and request a new inspection explicitly.' }
      if (patrol.purpose === 'decision' && !attempt && typeof goal.supervisorSessionId !== 'string')
        return { operationId: patrol.operationId, state: 'missing' as const, reason: 'The answer is saved. This Source-qualified Supervisor has no automatic input route. Read the original Goal in that Session.' }
      if (isSupervisorNotice(patrol) && !attempt) return { operationId: patrol.operationId, state: 'prepared' as const, reason: reason ?? 'Saved notice is waiting for the original Supervisor.' }
      if (!attempt) return { operationId: patrol.operationId, state: 'missing' as const, reason: reason ?? (patrol.purpose === 'plan' ? 'The original Supervisor route is unavailable. Reconnect its Host, then explicitly continue this saved planning request. No replacement Agent was created.' : 'Choose the original Goal Supervisor, then request inspection. No replacement Agent was created.') }
      if (!attempt.attemptedAt) {
        try { const current = await this.runtime.observeGoalAgent(attempt.target.hostId, attempt.target.agentSessionId)
          if (current.session.run.runId !== attempt.target.runId) return { operationId: patrol.operationId, state: 'stale' as const,
            reason: patrol.purpose === 'advance' ? 'The original Supervisor Run changed. Continue from the current Ticket; the reminder keeps its original target.'
              : 'The original Supervisor Run changed. Explicitly continue this never-attempted request on its recovered same Session.' }
        } catch (e) { return { operationId: patrol.operationId, state: 'unknown' as const, reason: describe(e) } }
        return { operationId: patrol.operationId, state: 'prepared' as const, reason: reason ?? (patrol.purpose === 'advance' ? 'The saved Goal reminder waits for the original Supervisor’s eligible idle input window.'
          : patrol.purpose === 'plan' ? 'Saved planning request waits for eligible Supervisor input; its draft and native capabilities are retained.' : 'Saved request waits for eligible original PMO input; its draft and native capabilities are retained.') }
      }
      try { const confirmed = await this.confirmedInput(attempt)
        return { operationId: patrol.operationId, state: confirmed ? 'delivered' as const : 'unknown' as const,
          reason: confirmed ? patrol.purpose === 'plan' ? 'Planning input is confirmed. The Supervisor has not yet saved a newer plan.' : patrol.purpose === 'confirmation'
            ? 'The Supervisor received the request to continue.' : patrol.purpose === 'decision'
            ? 'The Supervisor received the decision notice. Execution and acceptance require their own receipts.' : patrol.purpose === 'advance'
              ? 'Original Supervisor reminder input is confirmed. Ticket progress is still determined by its business receipts.'
              : patrol.executions.length ? 'Original PMO input is confirmed. Inspection and Goal writeback are still pending.'
                : 'The Supervisor received the request. Ticket progress follows the original plan and its receipts.'
            : reason ?? 'Original input receipt is unknown. Inspect this operation; it is never automatically resent.' }
      } catch (e) { return { operationId: patrol.operationId, state: 'unknown' as const, reason: describe(e) } }
    }))
  }
  private async confirmedInput(attempt: DemandPatrolAttempt): Promise<boolean> {
    const receipt = await this.runtime.inspectGoalAttention(input(attempt)), admission = receipt?.admission
    return receipt?.agentSessionId === attempt.target.agentSessionId && receipt.run.runId === attempt.target.runId &&
      admission?.submissionId === attempt.operationId && admission.acknowledged === true && admission.intent?.message?.systemContext === attempt.agentMuxNote &&
      admission.inputKey?.kind === 'prompt' && admission.inputKey.agentSessionId === attempt.target.agentSessionId &&
      admission.inputKey.submissionId === attempt.operationId && admission.inputKey.expectedRun.runId === attempt.target.runId
  }
}
