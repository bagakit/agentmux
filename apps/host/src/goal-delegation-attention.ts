import { createHash } from 'node:crypto'
import { agentPromptCondition, decideFutureProgress, type AgentMuxClientEvent } from '@agentmux/core'
import { getAmuxProtocolTemplate, renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { goalAdvancementAuthority, type Demand, type DemandStore, type DemandStoreChanges, type DemandStoreSnapshot } from '@agentmux/demand'
import { delegationWorkerHostId, type DemandDelegation, type DemandDelegationAttention } from '@agentmux/demand/delegations'
import { goalPlanAttemptState, isClosedGoalPlanAttempt } from '@agentmux/demand/goal-plan'
import type { GoalReportInbox } from './goal-report-inbox.js'
import type { GoalDelegationOwner } from './goal-delegation-owner.js'
import { hostGoalPlan } from './goal-projection.js'
import type { GoalRuntimePort } from './goal-runtime.js'

export type GoalAttentionObservation = { state: 'prepared' | 'confirmed' | 'unknown'; reason: string }
type Runtime = Pick<GoalRuntimePort, 'agentCreation' | 'observeCoreEvents' | 'observeOriginalRun' |
  'saveGoalAttention' | 'inspectGoalAttention' | 'observeContinuousProgress' | 'submitPrompt' | 'observeInputOccupation'>
type Reference = {
  goalId: string
  operationId: string
  epoch: string
  releases: Array<() => void>
  notice?: { messageId: string; stop(): void }
}

function register(index: Map<string, Set<Reference>>, id: string, ref: Reference) {
  const refs = index.get(id) ?? new Set<Reference>()
  refs.add(ref)
  index.set(id, refs)
  ref.releases.push(() => { refs.delete(ref); if (!refs.size) index.delete(id) })
}
const key = (hostId: string, id: string) => JSON.stringify([hostId, id])
const describe = (error: unknown) => error instanceof Error ? error.message : String(error)

function pendingAttention(goal: Demand | null | undefined, operationId?: string): Map<string, DemandDelegation> {
  if (!goal || goal.status === 'done' || goal.status === 'cancelled') return new Map()
  const pending = (goal.delegations ?? []).filter(delegation => !delegation.collection && (operationId === undefined || delegation.operationId === operationId))
  const { planState } = pending.some(delegation => delegation.planNodeId) ? hostGoalPlan(goal) : {}
  const planOwnsReports = pending.some(item => item.planNodeId && item.report && !item.attention) && Boolean(goalAdvancementAuthority(goal))
  const nodes = new Map(planState?.nodes.map(node => [node.id, node]))
  const result = new Map<string, DemandDelegation>()
  for (const delegation of pending) {
    if (planOwnsReports && delegation.planNodeId && delegation.report?.delivery && !delegation.attention) continue
    const node = delegation.planNodeId ? nodes.get(delegation.planNodeId) : undefined
    const state = goalPlanAttemptState(node, delegation.operationId)
    if (!isClosedGoalPlanAttempt(state) && state !== 'changes') result.set(delegation.operationId, delegation)
  }
  return result
}

/** Original business references + exact Runtime events, with no timer, queue or new Agent. */
export class GoalDelegationAttentionOwner {
  private readonly workers = new Map<string, Set<Reference>>()
  private readonly supervisors = new Map<string, Set<Reference>>()
  private readonly sources = new Map<string, Set<Reference>>()
  private readonly hosts = new Map<string, Set<Reference>>()
  private readonly flights = new Map<string, Promise<void>>()
  private readonly scopes = new Map<string, { controller: AbortController; supervisor: string; runId: string | undefined }>()
  private readonly dirty = new Map<string, Reference>()
  private readonly issues = new Map<string, string>()
  private readonly controller = new AbortController()
  private disposers: Array<() => void> = []
  private startupIssue: string | undefined
  private revision = -1
  private readonly indexed = new Map<string, Map<string, Reference>>()
  constructor(private readonly demands: DemandStore, private readonly runtime: Runtime,
    private readonly owner: GoalDelegationOwner, private readonly changed: (goalIds: string[]) => void,
    private readonly reportInbox?: GoalReportInbox) {}

  async start(): Promise<void> {
    this.disposers.push(this.demands.subscribe((snapshot, _ids, changes) => { this.startupIssue = undefined; this.index(snapshot, changes) }))
    this.disposers.push(this.runtime.observeCoreEvents(['process-state', 'agent-session', 'dispatch-changed', 'connection-state'],
      (hostId, event) => this.event(hostId, event), undefined, hostId => this.recheckHost(hostId)))
    this.disposers.push(this.runtime.observeInputOccupation(control => {
      for (const ref of this.supervisors.get(key(control.hostId, control.agentSessionId)) ?? []) {
        const scope = this.scopes.get(key(ref.goalId, ref.operationId))
        if (scope?.runId === control.run.runId)
          scope.controller.abort(new Error('The original Supervisor input became occupied before reminder admission. Its draft and Agent are retained.'))
      }
    }))
    try { this.index(await this.demands.snapshot()) }
    catch (error) { if (this.revision < 0) this.startupIssue = 'Observing original Goal responsibilities failed: ' + describe(error); return }
  }
  dispose(): void {
    this.controller.abort()
    for (const dispose of this.disposers.splice(0)) dispose()
    for (const operations of this.indexed.values()) for (const ref of operations.values()) ref.notice?.stop()
  }
  private index(snapshot: DemandStoreSnapshot, changes?: DemandStoreChanges): void {
    if (snapshot.revision <= this.revision) return
    // A revision gap includes writes from another Store. This event's complete
    // snapshot is the original shared-file resync, without an extra read.
    const complete = this.revision < 0 || !changes || snapshot.revision !== this.revision + 1
    const records = new Map<string, Demand | null>(complete ? snapshot.demands.map(goal => [goal.id, goal]) : changes)
    if (complete) for (const id of this.indexed.keys()) if (!records.has(id)) records.set(id, null)
    this.revision = snapshot.revision
    for (const [goalId, goal] of records) {
      const operations = this.indexed.get(goalId) ?? new Map<string, Reference>()
      const current = pendingAttention(goal)
      for (const [operationId, registered] of operations) {
        const scope = this.scopes.get(key(goalId, operationId)), delegation = current.get(operationId)
        if (!delegation) {
          for (const release of registered.releases) release()
          operations.delete(operationId)
        }
        if (registered.notice && (!delegation || delegation.attention?.attemptedAt !== undefined)) {
          registered.notice.stop()
          delete registered.notice
        }
        if (scope && (!delegation || goal?.supervisorSessionId !== scope.supervisor))
          scope.controller.abort(new Error('The original report no longer needs a collection reminder from this Supervisor.'))
      }
      if (!goal || current.size === 0) { this.indexed.delete(goalId); continue }
      this.indexed.set(goalId, operations)
      // Reconcile each original responsibility independently. Adding another worker
      // must not trigger Runtime reads or rebuild subscriptions for its peers.
      for (const [operationId, delegation] of current) {
        // Task, report and reminder bodies are frozen. Track their receipts, not their text.
        const { report, attention } = delegation
        const epoch = JSON.stringify([goal.supervisorSessionId, delegation.hostId, delegation.sourceMessageId,
          delegationWorkerHostId(delegation), delegation.workerRunId, delegation.linkedAt, delegation.runtimeIdentity,
          report?.replyMessageId, report?.submittedAt, report?.delivery?.hash, attention?.operationId, attention?.attemptedAt])
        const previous = operations.get(operationId)
        if (previous?.epoch === epoch) continue
        const ref: Reference = previous ?? { goalId, operationId, epoch, releases: [] }
        for (const release of ref.releases) release()
        ref.releases.length = 0
        ref.epoch = epoch
        operations.set(operationId, ref)
        const workerHost = delegationWorkerHostId(delegation)
        register(this.workers, key(workerHost, delegation.workerRunId), ref)
        if (typeof goal.supervisorSessionId === 'string') register(this.supervisors, key(delegation.hostId, goal.supervisorSessionId), ref)
        register(this.sources, key(delegation.hostId, delegation.sourceMessageId), ref)
        register(this.hosts, delegation.hostId, ref)
        if (workerHost !== delegation.hostId) register(this.hosts, workerHost, ref)
        if (delegation.linkedAt) queueMicrotask(() => {
          if (!this.controller.signal.aborted && operations.get(operationId) === ref && ref.epoch === epoch) void this.check(ref)
        })
      }
    }
  }
  private watchReport(ref: Reference, hostId: string, messageId?: string): void {
    if (!this.reportInbox || !messageId || ref.notice?.messageId === messageId || this.controller.signal.aborted ||
        this.indexed.get(ref.goalId)?.get(ref.operationId) !== ref) return
    ref.notice?.stop()
    ref.notice = { messageId, stop: this.reportInbox.watch(hostId, messageId, () => { void this.check(ref) }) }
  }
  private recheckHost(hostId: string): void {
    for (const ref of this.hosts.get(hostId) ?? []) void this.check(ref)
  }
  private event(hostId: string, event: AgentMuxClientEvent): void {
    if (event.type === 'connection-state') return this.recheckHost(hostId)
    const refs = event.type === 'process-state' ? this.workers.get(key(hostId, event.run.runId))
      : event.type === 'agent-session' ? this.supervisors.get(key(hostId, event.session.agentSessionId))
      : event.type === 'dispatch-changed' ? this.sources.get(key(hostId, event.sourceMessageId))
      : undefined
    for (const ref of refs ?? []) {
      const scope = this.scopes.get(key(ref.goalId, ref.operationId))
      if (event.type === 'agent-session' && scope?.runId && event.session.run.runId !== scope.runId)
        scope.controller.abort(new Error('The original Supervisor reminder Run changed before admission.'))
      void this.check(ref)
    }
  }
  private check(ref: Reference): Promise<void> {
    const id = key(ref.goalId, ref.operationId), previous = this.flights.get(id)
    if (previous) { this.dirty.set(id, ref); return previous }
    const flight = this.run(ref).catch(error => this.issue(ref, describe(error))).finally(() => {
      this.flights.delete(id); this.scopes.delete(id)
      const dirty = this.dirty.get(id); this.dirty.delete(id)
      if (dirty && !this.controller.signal.aborted) queueMicrotask(() => { void this.check(dirty) })
    })
    this.flights.set(id, flight); return flight
  }
  private issue(ref: Reference, reason: string): void {
    const id = key(ref.goalId, ref.operationId)
    if (this.issues.get(id) !== reason) { this.issues.set(id, reason); this.changed([ref.goalId]) }
  }
  private clearIssue(ref: Reference): void {
    if (this.issues.delete(key(ref.goalId, ref.operationId))) this.changed([ref.goalId])
  }
  private async run(ref: Reference): Promise<void> {
    this.controller.signal.throwIfAborted()
    const goal = await this.demands.get(ref.goalId)
    const delegation = pendingAttention(goal, ref.operationId).get(ref.operationId)
    if (!goal || !delegation?.linkedAt || !goal.supervisorSessionId) return
    if (typeof goal.supervisorSessionId !== 'string') { this.issue(ref, 'This Source-qualified Supervisor has no approved automatic reminder contract. The original request and Agent remain retained.'); return }
    const scope = { controller: new AbortController(), supervisor: goal.supervisorSessionId, runId: delegation.attention?.supervisorRunId }
    this.scopes.set(key(ref.goalId, ref.operationId), scope)
    const signal = AbortSignal.any([this.controller.signal, scope.controller.signal])
    let attention = delegation.attention
    if (attention && attention.supervisorAgentSessionId !== goal.supervisorSessionId) {
      this.issue(ref, 'The saved reminder belongs to the original Supervisor. Review its responsibility before explicit continuation; it was not rerouted.'); return
    }
    if (attention?.attemptedAt !== undefined) return // Reconnect/late events only inspect the original input.
    if (!attention) {
      const principal = { kind: 'user' as const, id: 'local-user:' + (process.getuid?.() ?? 'current') }
      const observation = await this.owner.observeDelegation(goal.id, delegation, { principal, signal })
      const ended = observation?.workerRun?.state === 'exited' || observation?.workerRun?.state === 'interrupted'
      if (!ended && !delegation.report && !observation?.recoverableReport) return
      const supervisor = await this.runtime.agentCreation(delegation.hostId, goal.supervisorSessionId)
      if (supervisor.kind === 'retired-agent') throw new Error('The original Supervisor is closed. Its Goal responsibility and reminder are retained; explicitly recover that Session to continue.')
      if (supervisor.kind !== 'agent') throw new Error('The original Supervisor creation is unconfirmed. Its reminder remains retained.')
      const replyId = delegation.report?.replyMessageId ?? observation?.recoverableReport?.replyMessageId
      this.watchReport(ref, delegation.hostId, replyId)
      const digest = createHash('sha256').update(JSON.stringify([goal.id, delegation.operationId, delegation.sourceMessageId])).digest('hex')
      if (await this.reportInbox?.covers(goal, delegation.operationId, delegation.hostId, supervisor, signal, 'goal-attention-' + digest, replyId)) {
        this.clearIssue(ref)
        return
      }
      const agentMuxNote = replyId
        ? renderAmuxProtocol('goal-task', 'delegation-report-attention', {
          replyMessageId: replyId, goalId: goal.id, operationId: delegation.operationId,
        })
        : renderAmuxProtocol('goal-task', 'delegation-attention', {
          observation: getAmuxProtocolTemplate('goal-task', observation?.workerRun?.state === 'interrupted'
            ? 'delegation-worker-interrupted' : 'delegation-worker-ended'), goalId: goal.id,
          operationId: delegation.operationId, sourceMessageId: delegation.sourceMessageId, workerRunId: delegation.workerRunId,
        })
      await this.demands.prepareDelegationAttention(goal.id, delegation.operationId, {
        operationId: 'goal-attention-' + digest, intentId: 'goal-attention-' + digest,
        hostId: delegation.hostId, supervisorAgentSessionId: supervisor.agentSessionId, supervisorRunId: supervisor.run.runId,
        occurrenceAt: delegation.preparedAt, agentMuxNote })
      attention = (await this.demands.inspectDelegation(goal.id, delegation.operationId))!.attention!
    }
    this.watchReport(ref, delegation.hostId, delegation.report?.replyMessageId)
    signal.throwIfAborted(); scope.runId = attention.supervisorRunId
    await this.runtime.saveGoalAttention(attention)
    signal.throwIfAborted()
    const supervisor = await this.runtime.agentCreation(attention.hostId, attention.supervisorAgentSessionId)
    if (supervisor.kind === 'retired-agent') throw new Error('The original Supervisor is closed. Its Goal responsibility and reminder are retained; explicitly recover that Session to continue.')
    const observation = await this.runtime.observeContinuousProgress({ hostId: attention.hostId,
      agentSessionId: attention.supervisorAgentSessionId, providerId: supervisor.providerId, workspacePath: supervisor.workspacePath,
      futureIntentId: attention.intentId }, attention.operationId, Date.now(), signal)
    if (observation.session.run.runId !== attention.supervisorRunId) throw new Error('The original Supervisor reminder Run changed; its input and responsibility are retained.')
    const occurrence = { intentId: attention.intentId, occurrenceAt: attention.occurrenceAt }
    const decision = decideFutureProgress(observation, occurrence)
    if (decision.kind !== 'send') { this.issue(ref, 'The original Supervisor reminder is prepared: ' + decision.reason + '. Manual input and the Agent remain available.'); return }
    const before = await this.demands.get(goal.id), current = pendingAttention(before, delegation.operationId).get(delegation.operationId)
    if (!current?.attention || current.attention.attemptedAt !== undefined ||
      before?.supervisorSessionId !== attention.supervisorAgentSessionId) return
    const reportTarget = this.reportInbox?.target(before, delegation.operationId, attention.hostId, observation.session, attention.operationId, ref.notice?.messageId)
    if (reportTarget && this.reportInbox) {
      const result = await this.reportInbox.submit(attention.hostId, { target: reportTarget, condition: agentPromptCondition(observation.session),
        intent: { ...occurrence, inputByte: observation.inputByte! } }, signal)
      if (result !== 'independent') {
        if (result === 'attempted') await this.demands.markDelegationAttentionAttempt(goal.id, delegation.operationId, attention.operationId)
        this.clearIssue(ref)
        this.changed([goal.id])
        return
      }
    }
    this.clearIssue(ref)
    const admission = await this.demands.markDelegationAttentionAttempt(goal.id, delegation.operationId, attention.operationId)
    if (admission.replayed) return
    const attempted = await this.demands.get(goal.id), exact = pendingAttention(attempted, delegation.operationId).get(delegation.operationId)
    if (!attempted || exact?.attention?.operationId !== attention.operationId ||
      attempted.supervisorSessionId !== attention.supervisorAgentSessionId) return
    const stillCurrent = () => !signal.aborted && !scope.controller.signal.aborted
    await this.runtime.submitPrompt({ kind: 'agent', hostId: attention.hostId, agentSessionId: attention.supervisorAgentSessionId,
      run: { runId: attention.supervisorRunId } }, '', attention.operationId, agentPromptCondition(observation.session),
      { futureIntent: occurrence, inputByte: observation.inputByte!, isCurrent: stillCurrent, signal },
      undefined, undefined, attention.agentMuxNote, 'api')
    this.changed([goal.id])
  }
  async observe(goalId: string, delegation: DemandDelegation): Promise<GoalAttentionObservation | undefined> {
    if (this.startupIssue) throw new Error(this.startupIssue)
    const attention: DemandDelegationAttention | undefined = delegation.attention
    const issue = this.issues.get(key(goalId, delegation.operationId))
    if (!attention) {
      // Main exposes this exact observation failure as unknown for the original
      // delegation; it does not manufacture a reminder identity or gate the Agent.
      if (issue) throw new Error(issue)
      return undefined
    }
    if (attention.attemptedAt === undefined) return { state: 'prepared', reason: issue ?? 'The original Supervisor reminder is prepared and waiting for eligible input.' }
    try {
      const receipt = await this.runtime.inspectGoalAttention(attention)
      if (receipt?.agentSessionId === attention.supervisorAgentSessionId && receipt.run.runId === attention.supervisorRunId &&
        receipt.admission?.submissionId === attention.operationId && receipt.admission.acknowledged &&
        receipt.admission.intent?.message?.systemContext === attention.agentMuxNote &&
        !receipt.admission.intent.message.authorHuman && !receipt.admission.intent.message.authorAgentSessionId)
        return { state: 'confirmed', reason: 'The original Supervisor received the AgentMux reminder. Collection and human acceptance remain separate.' }
      return { state: 'unknown', reason: issue ?? 'The original reminder submission is unconfirmed. Inspect its saved Core input identity before an explicit recovery; it is never automatically resent.' }
    } catch (error) { return { state: 'unknown', reason: describe(error) } }
  }
}
