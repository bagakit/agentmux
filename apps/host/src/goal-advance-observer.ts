import { createHash } from 'node:crypto'
import { decideContinuousProgress } from '@agentmux/core'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { currentGoalConfirmationNotice, goalAdvancement, type Demand, type DemandPatrolAttempt, type DemandPatrolTarget, type DemandStore } from '@agentmux/demand'
import { goalSupervisorRuntimeWitnesses } from '@agentmux/demand/relations'
import type { GoalAgentControl, GoalRuntimePort } from './goal-runtime.js'
import type { GoalReportInbox } from './goal-report-inbox.js'
import { goalAdvanceActionContext, goalAdvanceAttemptedReminders, goalAdvanceIsCurrent, goalAdvanceReminderAttempted, sameGoalAdvanceReport } from '@agentmux/demand/goal-patrol'
import { goalSupervisorHost } from './goal-supervisor-identity.js'

const key = (a: string, b: string) => JSON.stringify([a, b])
const advanceGraceMs = 30_000
type AdvanceScope = NonNullable<ReturnType<typeof goalAdvancement>>
type AdvanceCheck = { scope: AdvanceScope; releaseReports: Map<string, () => void>; key: string; idle?: { key: string; dueAt: number }; timer?: ReturnType<typeof setTimeout>;
  controller: AbortController; running?: true; again?: true; retryMs?: number }
export type GoalAdvancePort = {
  managed(goal: Demand): Promise<boolean>
  links(goal: Demand, nodeId: string): Promise<{ goal: string; ticket: string }>
  inputClear(target: DemandPatrolTarget, signal: AbortSignal): Promise<boolean>
  runtimeId(hostId: string): Promise<string>
  inputEpoch(hostId: string): Promise<string | undefined>
  reportInbox?: GoalReportInbox
}
const advanceSteps: Record<AdvanceScope['first']['kind'], { title: string; instruction: string }> = {
  'review-scope': { title: 'Review existing work', instruction: renderAmuxProtocol('goal-task', 'review-scope') },
  assign: { title: 'Assign Ticket', instruction: 'Check for existing delivery, then name an executor or open claim on this ready Ticket.' },
  dispatch: { title: 'Dispatch Ticket', instruction: 'Check for existing delivery, then dispatch this ready Ticket to its recorded executor.' },
  rework: { title: 'Coordinate rework', instruction: 'Read the original review and coordinate rework in this Ticket’s thread.' },
  collect: { title: 'Collect report', instruction: 'Read the original report and collect its exact reply with amux goal collect.' },
  review: { title: 'Review delivery', instruction: 'Check for an existing reviewer receipt, then arrange independent review of the exact collected delivery if needed.' },
}

export type GoalAdvanceQualification = { idleKey: string; signal: AbortSignal; target: string; reportAttempt?: string }

/** Finds a confirmed idle interval from the original Goal and exact Core events. The patrol owner submits and retains the original input. */
export class GoalAdvanceObserver {
  private readonly advances = new Map<string, AdvanceCheck>()
  private readonly advanceTargets = new Map<string, Set<string>>()

  constructor(private readonly demands: DemandStore,
    private readonly runtime: Pick<GoalRuntimePort, 'resolveGoalAgent' | 'observeContinuousProgress'>,
    private readonly port: GoalAdvancePort,
    private readonly submit: (goalId: string, operationId: string, qualification: GoalAdvanceQualification) => Promise<void>,
    private readonly inspectInput: (attempt: DemandPatrolAttempt) => Promise<boolean>) {}

  dispose(): void {
    for (const id of this.advances.keys()) this.removeAdvance(id)
  }

  inputOccupied(control: GoalAgentControl): void {
    for (const goalId of this.advanceTargets.get(key(control.hostId, control.agentSessionId)) ?? []) {
      const candidate = this.advances.get(goalId)!
      delete candidate.idle
      this.scheduleAdvance(goalId, candidate, advanceGraceMs)
    }
  }

  observe(host: string, sessionId: string | null, connectionChanged: boolean): void {
    if (sessionId) for (const goalId of this.advanceTargets.get(key(host, sessionId)) ?? []) this.checkAdvance(goalId)
    if (connectionChanged)
      for (const [goalId, candidate] of this.advances) if (candidate.scope.hostId === host) this.checkAdvance(goalId)
  }

  private removeAdvance(goalId: string, cancel = true): void {
    const previous = this.advances.get(goalId)
    if (!previous) return
    for (const release of previous.releaseReports.values()) release()
    clearTimeout(previous.timer)
    if (cancel) previous.controller.abort()
    this.advances.delete(goalId)
    const targets = this.advanceTargets.get(previous.key)!
    targets.delete(goalId)
    if (!targets.size) this.advanceTargets.delete(previous.key)
  }

  index(goalId: string, goal: Demand | null): void {
    const scope = goal && goalAdvancement(goal)
    const previous = this.advances.get(goalId)
    if (!goal || !scope) { this.removeAdvance(goalId); return }
    const target = { hostId: scope.hostId, agentSessionId: scope.supervisorSessionId }
    const attempted = goalAdvanceAttemptedReminders(goal.patrols)
    const pending = scope.actions.filter(action =>
      !goalAdvanceReminderAttempted(attempted, scope.scope, goalAdvanceActionContext(scope, action), target))
    if (!pending.length) {
      // An attempt can still be entering Core while its Goal record is published.
      this.removeAdvance(goalId, previous?.scope.scope !== scope.scope)
      return
    }
    let candidate = previous
    if (candidate?.scope.scope !== scope.scope) {
      this.removeAdvance(goalId)
      const targetKey = key(scope.hostId, scope.supervisorSessionId), ids = this.advanceTargets.get(targetKey) ?? new Set()
      ids.add(goalId)
      this.advanceTargets.set(targetKey, ids)
      candidate = { scope, releaseReports: new Map(), key: targetKey, controller: new AbortController() }
      this.advances.set(goalId, candidate)
    }
    if (this.port.reportInbox) {
      const collections = new Set(pending.filter(action => action.kind === 'collect').map(action => action.attempt))
      const replies = new Set((goal.delegations ?? []).flatMap(item =>
        item.report && collections.has(item.operationId) ? [item.report.replyMessageId] : []))
      for (const [id, release] of candidate.releaseReports) if (!replies.has(id)) {
        release()
        candidate.releaseReports.delete(id)
      }
      for (const id of replies) if (!candidate.releaseReports.has(id))
        candidate.releaseReports.set(id, this.port.reportInbox.watch(scope.hostId, id, () => this.checkAdvance(goalId)))
    }
    if (candidate !== previous) this.checkAdvance(goalId)
  }

  private scheduleAdvance(goalId: string, candidate: AdvanceCheck, delay: number): void {
    if (candidate.controller.signal.aborted) return
    clearTimeout(candidate.timer)
    candidate.timer = setTimeout(() => this.checkAdvance(goalId), delay)
    candidate.timer.unref?.()
  }

  private checkAdvance(goalId: string): void {
    const candidate = this.advances.get(goalId)
    if (!candidate) return
    if (candidate.running) { candidate.again = true; return }
    candidate.running = true
    void this.prepareAdvance(goalId, candidate).catch(error => {
      if (candidate.controller.signal.aborted) return
      delete candidate.idle
      if (candidate.retryMs === undefined) console.warn('The original Supervisor reminder is waiting for a confirmed input window.',
        { goalId, supervisorSessionId: candidate.scope.supervisorSessionId, issue: error instanceof Error ? error.message : String(error) })
      candidate.retryMs = Math.min((candidate.retryMs ?? 1000) * 2, 60_000)
      this.scheduleAdvance(goalId, candidate, candidate.retryMs)
    }).finally(() => {
      delete candidate.running
      if (candidate.again) { delete candidate.again; this.checkAdvance(goalId) }
    })
  }

  private async prepareAdvance(goalId: string, candidate: AdvanceCheck): Promise<void> {
    const signal = candidate.controller.signal, port = this.port
    const goal = await this.demands.get(goalId)
    if (!goal || await port.managed(goal) || signal.aborted) return
    const scope = goalAdvancement(goal)
    if (!scope || scope.scope !== candidate.scope.scope) return
    if (scope.author.kind !== 'agent') {
      const confirmation = currentGoalConfirmationNotice(goal)?.attempts.at(-1)
      if (!confirmation?.attemptedAt || !await this.inspectInput(confirmation)) return
    }
    const hostId = await goalSupervisorHost(goal, this.runtime)
    if (hostId !== scope.hostId) throw new Error('The original Goal Supervisor Host is unconfirmed.')
    const runtimeId = await port.runtimeId(hostId)
    const witnesses = goalSupervisorRuntimeWitnesses(goal, scope.supervisorSessionId)
    if (witnesses.size > 1 || witnesses.size === 1 && !witnesses.has(runtimeId) ||
        scope.author.kind === 'agent' && runtimeId !== scope.author.runtimeId)
      throw new Error('The original Goal Supervisor Runtime is unconfirmed.')
    const { status: { session } } = await this.runtime.resolveGoalAgent(scope.supervisorSessionId, hostId)
    const target = { hostId, runtimeId, agentSessionId: scope.supervisorSessionId, runId: session.run.runId,
      providerId: session.providerId, workspacePath: session.workspacePath }
    const observationId = advanceOperation(scope.scope)
    const now = Date.now()
    const observation = await this.runtime.observeContinuousProgress(target, observationId, now, signal)
    const decision = decideContinuousProgress(observation)
    if (observation.session.run.runId !== target.runId || decision.kind !== 'send') {
      delete candidate.idle
      clearTimeout(candidate.timer)
      return
    }
    if (!await port.inputClear(target, signal)) {
      delete candidate.idle
      this.scheduleAdvance(goalId, candidate, advanceGraceMs)
      return
    }
    signal.throwIfAborted()
    delete candidate.retryMs
    const idleKey = JSON.stringify([target.runId, decision.completionId, observation.inputByte])
    if (candidate.idle?.key !== idleKey) candidate.idle = { key: idleKey, dueAt: now + advanceGraceMs }
    const remaining = candidate.idle.dueAt - Date.now()
    if (remaining > 0) { this.scheduleAdvance(goalId, candidate, remaining); return }
    const contextFor = (action: AdvanceScope['first']) => goalAdvanceActionContext(scope, action)
    const operationFor = (context: string) => advanceOperation(JSON.stringify([scope.scope, context]))
    const retained = goal.patrols?.filter(item => item.purpose === 'advance' && goalAdvanceIsCurrent(scope, item, target)) ?? []
    const priorFor = (context: string) => retained.find(patrol =>
      patrol.expectedScope === scope.scope && patrol.context === context || sameGoalAdvanceReport(patrol.context, context))
    const attempted = goalAdvanceAttemptedReminders(goal.patrols)
    const candidates = [scope.first, ...scope.actions.filter(action => action !== scope.first)]
    let action: AdvanceScope['first'] | undefined
    let failedReportRead: { cause: unknown } | undefined
    for (const item of candidates) {
      const context = contextFor(item)
      if (goalAdvanceReminderAttempted(attempted, scope.scope, context, target)) continue
      const original = priorFor(context)
      if (original && original.attempts[0]?.target.runId !== target.runId) continue
      if (item.kind === 'collect' && item.attempt) {
        try {
          if (await port.reportInbox?.covers(goal, item.attempt, hostId, observation.session, signal, original?.operationId ?? operationFor(context))) continue
        } catch (cause) {
          signal.throwIfAborted()
          failedReportRead ??= { cause }
          continue
        }
      }
      action = item
      break
    }
    if (!action) {
      if (failedReportRead) throw failedReportRead.cause
      return
    }
    const context = contextFor(action)
    const original = priorFor(context)
    const operationId = original?.operationId ?? operationFor(context)
    const reportAttempt = action.kind === 'collect' ? action.attempt ?? undefined : undefined
    const qualification = { idleKey, signal, target: candidate.key, ...(reportAttempt ? { reportAttempt } : {}) }
    if (original) {
      await this.submit(goalId, operationId, qualification)
      if (this.advances.get(goalId) === candidate) this.scheduleAdvance(goalId, candidate, advanceGraceMs)
      return
    }
    const epoch = await port.inputEpoch(hostId)
    const links = await port.links(goal, action.nodeId)
    const step = advanceSteps[action.kind]
    const title = goal.plan?.nodes.find(node => node.id === action.nodeId)?.title ?? goal.title
    const note = renderAmuxProtocol('goal-task', 'advance', { ...links, operation: operationId,
      headline: step.title + ' · ' + title.replace(/\s+/gu, ' ').trim(),
      alignment: String(scope.alignmentRevision), plan: String(scope.planRevision),
      basis: action.kind === 'review-scope' ? String(action.basis) : action.attempt ? 'Original attempt ' + action.attempt + (typeof action.basis === 'string' ? ', delivery ' + action.basis : '')
        : 'The original plan records this Ticket as ready.',
      step: step.instruction })
    signal.throwIfAborted()
    const prepared = await this.demands.preparePatrol(goalId, { purpose: 'advance', recipientHostId: hostId, operationId, expectedScope: scope.scope,
      supervisorAgentSessionId: scope.supervisorSessionId, executions: [],
      context,
      requestedBy: { kind: scope.author.kind, id: scope.author.id },
      attempt: { operationId, actionOperationId: operationId, intentId: operationId, target, agentMuxNote: note,
        ...(epoch === undefined ? {} : { inputEpoch: epoch }) } })
    const exact = prepared.demand.patrols?.find(item => item.purpose === 'advance' && item.expectedScope === scope.scope && item.context === context)
    if (exact?.attempts[0]?.target.runId === target.runId) await this.submit(goalId, exact.operationId, qualification)
    if (this.advances.get(goalId) === candidate) this.scheduleAdvance(goalId, candidate, advanceGraceMs)
  }
}

function advanceOperation(scope: string): string {
  return 'goal-advance-' + createHash('sha256').update(scope).digest('hex')
}
