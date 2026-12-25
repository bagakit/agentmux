import type { BatchMutation } from './automation-batches.js'
import type { TimingSource } from './automation-catalog.js'
import { agentContentionTarget, assertScheduleInputEpoch, conversationContentionTarget, createInputPreparations, ManualInputYield } from './automation-conversation.js'
import type { AutomationTarget } from '@agentmux/cadence'
import { isAutomationTime } from '@agentmux/automation'
import { AutomationRuntime } from '@agentmux/automation/runtime'
import { decideAutomationProgress, resolveGoalLoopExecution } from './goal-loop-execution.js'
import { getAmuxProtocolTemplate, renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { formatAmuxTriggerNote } from '@agentmux/core/agent-outbound-message'
import { optionalInputEpoch } from '@agentmux/core/prompt-condition'
import { awaitUntilCancelled } from './await-until-cancelled.js'
import { AutomaticInputNotDispatchedError } from './automatic-input-not-dispatched.js'
import { isDeepStrictEqual } from 'node:util'
import { goalRoleGuidance } from '@agentmux/core/goal-role-guidance'
import { AGENTMUX_AGENT_MESSAGING_ENTRY, AgentMuxError, continuousProgressRequestDigest, ContinuousProgressScheduler, isAgentSchedule, goalLoopSummary, heldGoalInput, hasHeldLoopInput, agentPromptCondition, decideFutureProgress, matchesAutomationTarget, mintObjectId, isOriginalProgressCreation, progressCreationMatches, sameContinuousProgressTarget, type ContinuousProgressLoop, type ContinuousProgressPause, type ContinuousProgressPauseReason, type ContinuousProgressTarget, type ContinuousProgressObservation, type ContinuousProgressTaskSource, type AgentPromptCondition } from '@agentmux/core'
import type { createAutomationAgentOwner } from './automation-owner.js'
import { isPersonalTrajectory, parseScheduleRecord, parseScheduleRpcParams, scheduleMatchesCreation, unconfirmedScheduleHistory, type ScheduleHistoryReading, type ScheduleHistoryPage, type ScheduleHistoryQuery, type ScheduleMethod, type ScheduleParamsMap, type ScheduleResultMap, type AgentMuxRpcCallContext } from '@agentmux/core'
import { pinSchedulePromptTarget, schedulePromptSelection, type SchedulePromptTarget, nextCalendarOccurrence, latestScheduleOccurrence, nextScheduleOccurrence, nextIntervalOccurrence, scheduleIntervalChange, editedScheduleOccurrence, isRegularScheduleOccurrence, scheduleOccurrenceTimeReserved, supportsScheduleOccurrenceOverrides } from '@agentmux/core/schedule-calendar'
import { readContinuousProgressTaskSource, validateContinuousProgressTaskSource, decideGoalProgressSource, goalLoopPrompt, type GoalProgressReader, type GoalProgressRecord, type GoalProgressDecision } from './continuous-progress-task-source.js'
import { reconcileScheduleResult, type ContinuousProgressLoopStore } from './continuous-progress-loop-store.js'
import { AGENT_SCHEDULE_CHECK_IN_GUIDANCE, parseAgentScheduleTiming, type AgentScheduleTiming } from '@agentmux/core/schedule'
import { decideCheckIn, type CheckInObservation } from './agent-schedule-check-in.js'
import type { ContinuousProgressDefinitionReference, ContinuousProgressGuidanceAdoption } from '@agentmux/core'
import { agentPromptInputId, projectContinuousProgressInput, type ContinuousProgressInputReading } from '@agentmux/core'
import { readMigratedScheduleHistory } from './schedule-migration-history.js'
import { scheduledDefinitionOperation } from './scheduled-input-source.js'
import { motePresenceSourceId, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { decodeScheduleListCursor, matchesScheduleList, type MoteScheduleScope, scheduleListPageSize, scheduleRequestDigest, SCHEDULE_LIST_PAGE_BYTES, type ScheduleListWindow, type MoteWorkOccurrence, type MoteWorkPublication, type ScheduleCallContext, type SchedulePromptUpdate, liveScheduleIntents, scheduleDefinitionPrompt, scheduleOccurrenceIntent, scheduleMatchesOccurrenceEdit, type ScheduleOccurrenceEdit } from '@agentmux/core/schedule-rpc'
import type { createMoteScheduleThreads, InternalScheduleThread, WorkspaceScheduleThread } from './mote-schedule-threads.js'
import type { createHostMoteMainReader } from './mote-dialogue.js'
import type { MoteInternalSchedule } from '@agentmux/core/schedule-rpc'
import { createDefaultAgentMuxPluginRegistry, scheduleMatchesSubscription } from '@agentmux/core'
import type { SchedulePlugins } from './schedule-plugins.js'

export type LoopTickOutcome = 'sent' | 'skipped' | 'unknown' | 'not-applied'
export type LoopTickHandler = (loop: ContinuousProgressLoop, operationId: string, isCurrent: () => boolean, signal: AbortSignal, onDispatch?: () => void, authority?: AgentMuxRpcCallContext) => Promise<LoopTickOutcome>
export type LoopObservationProvider = (loop: ContinuousProgressLoop, tickId: string, now: number, signal: AbortSignal) => Promise<ContinuousProgressObservation>
export type GoalProgressOwner = {
  read: GoalProgressReader
  responsibility?(goalId: string): import('@agentmux/core/goal-responsibility').GoalResponsibilityObservation | undefined
  workflowGuidance?(loopId: string): Promise<string>
  subscribe?(listener: (changes: ReadonlyMap<string, GoalProgressRecord | null>, revision: number, goals: readonly GoalProgressRecord[]) => void): () => void
  inspectInitial(loop: ContinuousProgressLoop): Promise<'confirmed' | 'pending' | 'unconfirmed'>
  continueInitial?(loop: ContinuousProgressLoop, context: AgentMuxRpcCallContext): Promise<void>
}
/** In-process producer context for the original managed schedule. Public schedule.create cannot set it. */
type BatchContext = { batch?: BatchMutation }
type ScheduleOwnerContext = ScheduleCallContext & BatchContext & { managedScheduleNote?: string }
type MoteWorkOwner = {
  withRole: ReturnType<typeof createHostMoteMainReader>['withRole']
  dispatch(work: Exclude<NonNullable<ContinuousProgressLoop['moteWork']>, MoteInternalSchedule>, body: string, occurrence: MoteWorkOccurrence & { previous?: MoteWorkPublication }, assertCurrent: () => Promise<void>): Promise<{ conversationId: string; messageId: string }>
  readHistory(work: Exclude<NonNullable<ContinuousProgressLoop['moteWork']>, MoteInternalSchedule>, query: ScheduleHistoryQuery, latest?: MoteWorkPublication): Promise<ScheduleHistoryReading>
  owns(mote: MotePreferencesTarget, caller: NonNullable<AgentMuxRpcCallContext['caller']>): Promise<boolean>
}
export type GoalProgressStart = ContinuousProgressTarget & { goalId: string; alignmentRevision: number; intervalMs: number; operationId: string; prompt: string; inputEpoch?: string; creationRequestDigest?: string; goalInstruction?: string }
export type GoalLoopDefinition = { intervalMs?: number; instruction?: string }

type GoalChecks = Pick<GoalProgressDecision, 'goalResultCheck' | 'goalRecoveryCheck' | 'goalRecoveryMembers'>

function goalChecks(decision: GoalChecks): GoalChecks {
  return { ...(decision.goalResultCheck ? { goalResultCheck: decision.goalResultCheck } : {}),
    ...(decision.goalRecoveryCheck ? { goalRecoveryCheck: decision.goalRecoveryCheck } : {}),
    ...(decision.goalRecoveryMembers ? { goalRecoveryMembers: decision.goalRecoveryMembers } : {}) }
}

function confirmedGoalChecks(delivery?: GoalChecks) {
  return { ...(delivery?.goalResultCheck ? { lastGoalResultCheck: delivery.goalResultCheck } : {}),
    ...(delivery?.goalRecoveryCheck ? { lastGoalRecoveryCheck: delivery.goalRecoveryCheck, lastGoalRecoveryMembers: delivery.goalRecoveryMembers } : {}) }
}

export type FutureProgressInputOwner = {
  saveFutureIntent(loop: ContinuousProgressLoop, active: boolean, context?: AgentMuxRpcCallContext): Promise<void>
  inspectFutureIntent?(loop: ContinuousProgressLoop): Promise<{ active: boolean }>
  inspectInput?(loop: ContinuousProgressLoop): Promise<ContinuousProgressInputReading | undefined>
  supersededInputWasUnclaimed?(loop: ContinuousProgressLoop, signal: AbortSignal): Promise<boolean>
  readHistory?(loop: ContinuousProgressLoop, query: ScheduleHistoryQuery, context?: AgentMuxRpcCallContext): Promise<ScheduleHistoryReading>
  authorizeFutureIntent?(target: ContinuousProgressTarget, context?: AgentMuxRpcCallContext): Promise<void>
  observeCheckIn?(target: ContinuousProgressTarget, now: number, signal: AbortSignal): Promise<CheckInObservation>
}




export type GoalProgressInputOwner = {
  authorizeFutureIntent(target: ContinuousProgressTarget, context?: AgentMuxRpcCallContext): Promise<void>
}
type DefinitionChange = {
  loopId: string; expectedRevision: number; expectedDefinition: ContinuousProgressDefinitionReference
  operationId: string; requestDigest: string; actor: ContinuousProgressGuidanceAdoption['actor']
  guidanceRevision: string; publishedOnly?: true
} & ({ guidance: string; prompt?: never } | { prompt: string; guidance?: never; request: SchedulePromptTarget })
type LoopMutationFence = { prepare(): Promise<void>; assertCurrent(): void }

// These are original execution/scheduler facts. Human-facing explanations and
// later tick observations do not confer or revoke control authority.
const actionBasis = (loop: ContinuousProgressLoop) => ({ loopId: loop.loopId, hostId: loop.hostId, agentSessionId: loop.agentSessionId,
  providerId: loop.providerId, workspacePath: loop.workspacePath, intervalMs: loop.intervalMs, prompt: loop.prompt,
  taskSource: loop.taskSource, creationOperationId: loop.creationOperationId, status: loop.status, pause: loop.pause, revision: loop.revision ?? 0 })

/** A zero-byte refusal remains known after the original input condition changes. */
export function unsubmittedGoalInitial(loop: Readonly<ContinuousProgressLoop> | undefined): boolean {
  return loop?.taskSource?.kind === 'goal' && loop.status === 'paused' && loop.initialDelivery?.state === 'prepared' &&
    (loop.pause?.reason === 'preparation' || loop.pause?.reason === 'source-changed' || loop.pause?.reason === 'goal-wait') &&
    loop.lastOutcome === 'skipped' && !loop.lastTickId && !loop.lastMutation
}

export function waitingGoalInitial(loop: Readonly<ContinuousProgressLoop> | undefined): boolean {
  return unsubmittedGoalInitial(loop) && loop?.pause?.reason === 'preparation'
}

function hasHeldScheduledInput(loop: Readonly<ContinuousProgressLoop>): boolean {
  if (!isAgentSchedule(loop) || loop.pause?.reason !== 'input-unconfirmed' && loop.pause?.reason !== 'persistence-unconfirmed' ||
    loop.lastMutation?.action !== 'update' && loop.lastMutation?.phase === 'prepared') return false
  const input = loop.lastInputRef, pending = loop.pendingCompletion
  return !!input && !!pending?.futureIntent && input.inputKey.agentSessionId === loop.agentSessionId &&
    input.inputKey.submissionId === pending.operationId && input.inputKey.expectedRun.runId === pending.condition?.expectedRun.runId &&
    isDeepStrictEqual(input.futureIntent, pending.futureIntent)
}

/** A maintenance source's answer for one due occurrence. Only a confirmed change pauses; a gap only defers. */
export type MaintenanceSourceDecision = { action: 'continue' } | { action: 'pause'; reason: string; pauseReason?: ContinuousProgressPauseReason } | { action: 'defer'; reason: string }
export function schedulePauseDecision(reason: ContinuousProgressPauseReason): string {
  switch (reason) {
    case 'manual': return 'Explicitly paused.'
    case 'execution-ended': return 'Maintenance paused after the original Agent ended.'
    case 'source-disabled': return 'The original standing maintenance was disabled.'
    default: return 'Automatic maintenance is paused.'
  }
}
/** The first wait after an unconfirmed source, doubling to the limit. Shared by the scheduler and its maintenance owner. */
export const MAINTENANCE_RETRY_MS = 1_000, MAINTENANCE_RETRY_LIMIT_MS = 60_000
/** Background maintenance runs beside due occurrences. Its owner joins only exact in-flight targets; `now` is the scheduler's own clock. */
export type MaintenanceSourceOwner = { maintain(now: number, signal: AbortSignal): Promise<void>; qualify(loop: ContinuousProgressLoop): Promise<MaintenanceSourceDecision> }
function workspaceScheduleThread(loop: ContinuousProgressLoop): WorkspaceScheduleThread | undefined {
  const space = loop.threadSpace
  return space && { kind: 'workspace', space, thread: 'reuse' }
}

function endedScheduleRun(observed: ContinuousProgressObservation): string {
  return `Original Run ${observed.session.run.runId} is ${observed.observation.process}. Resume Session ${observed.session.agentSessionId} to continue its due schedule.`
}

const officialSchedulePlugins = createDefaultAgentMuxPluginRegistry()
const SCHEDULE_CATALOG_REFRESH_MS = 60_000
type ScheduleThreads = Pick<ReturnType<typeof createMoteScheduleThreads>,
  'resource' | 'readInputEpoch' | 'dispatch' | 'reportingInput' | 'readHistory' |
  'inspectOccurrence' | 'reconcileOccurrence' | 'isDispatching' | 'yieldToInput'>
type ActiveDelivery = {
  controller: AbortController
  inputStarted: boolean
  preparation?: ReturnType<ReturnType<typeof createInputPreparations>['begin']>
}
type AutomationIdentity = import('@agentmux/core/agent-takeover').TakeoverAutomationIdentity
type AutomationTransfer = import('@agentmux/core/agent-takeover').TakeoverAutomationReceipt
type PreparedAutomationTransfer = { receipt: AutomationTransfer; candidates: ContinuousProgressLoop[] }
type PendingArrangementWrite = { operationId: string } & (
  { kind: 'thread'; candidate: ContinuousProgressLoop } | { kind: 'transfer' })

/** Host owner: scheduler and durable store stay together; renderer only observes results. */
export class ContinuousProgressLoopManager {
  private schedulePlugins: SchedulePlugins | undefined
  private schedulePluginRefresh: Promise<SchedulePlugins> | undefined
  private schedulePluginsObservedAt = 0
  private maintenanceOwner: MaintenanceSourceOwner | undefined
  private moteWorkOwner: MoteWorkOwner | undefined
  private moteScheduleScope: ((target: MotePreferencesTarget) => Promise<Omit<Extract<MoteScheduleScope, { status: 'confirmed' }>, 'status'>>) | undefined
  setMoteScheduleScope(read: NonNullable<ContinuousProgressLoopManager['moteScheduleScope']>): void { this.moteScheduleScope = read }
  private scheduleMainReader: Pick<ReturnType<typeof createHostMoteMainReader>, 'roles' | 'assertCurrent'> | undefined
  private qualifyMain?: ReturnType<typeof import('./context/index.js').createHostContext>['qualifyMain'] | undefined
  setScheduleMainReader(reader: NonNullable<ContinuousProgressLoopManager['scheduleMainReader']>, qualifyMain?: ContinuousProgressLoopManager['qualifyMain']): void {
    this.scheduleMainReader = reader
    this.qualifyMain = qualifyMain
  }
  private resolveThreadSpace: ((target: ContinuousProgressTarget) => Promise<MotePreferencesTarget>) | undefined
  setOriginalScheduleSpaceReader(resolve: NonNullable<ContinuousProgressLoopManager['resolveThreadSpace']>): void {
    this.resolveThreadSpace = resolve
  }
  private automationAgents: ReturnType<typeof createAutomationAgentOwner> | undefined
  setAutomationAgentOwner(owner: ReturnType<typeof createAutomationAgentOwner>): void { this.automationAgents = owner }
  private readonly automationTransferWrites = new Map<string, PreparedAutomationTransfer>()
  private readonly incomingAutomationTransfers = new Map<string, PreparedAutomationTransfer>()

  private releaseAutomationTransfer(work: PreparedAutomationTransfer): void {
    const { receipt, candidates } = work
    this.automationTransferWrites.delete(receipt.operationId)
    if (this.incomingAutomationTransfers.get(receipt.recipientAgentId) === work) this.incomingAutomationTransfers.delete(receipt.recipientAgentId)
    for (const candidate of candidates) this.unconfirmedArrangementWrites.delete(candidate.loopId)
  }

  private publishAutomationTransfer(work: PreparedAutomationTransfer): AutomationTransfer {
    if (this.automationTransferWrites.get(work.receipt.operationId) !== work) return work.receipt
    for (const candidate of work.candidates) this.scheduler.replace(candidate.loopId, candidate)
    this.releaseAutomationTransfer(work)
    for (const candidate of work.candidates) for (const listener of this.listeners) listener(candidate)
    return work.receipt
  }

  private async observeAutomationTransfer(input: AutomationIdentity, confirmRollback = false): Promise<AutomationTransfer | null> {
    const prepared = this.automationTransferWrites.get(input.operationId)
    const saved = await this.store.readAutomationTransfer(input.operationId)
    for (const receipt of [prepared?.receipt, saved]) {
      if (!receipt) continue
      if (receipt.sourceSessionId !== input.sourceSessionId || receipt.recipientSessionId !== input.recipientSessionId)
        throw new AgentMuxError('This transfer receipt belongs to another original handoff.', 'SCHEDULE_OPERATION_CONFLICT')
    }
    if (prepared && this.automationTransferWrites.get(input.operationId) === prepared) {
      if (saved) {
        if (!isDeepStrictEqual(saved, prepared.receipt))
          throw new AgentMuxError('The saved Automation transfer differs from the original prepared arrangement changes.', 'SCHEDULE_OPERATION_CONFLICT')
        return this.publishAutomationTransfer(prepared)
      }
      if (confirmRollback) this.releaseAutomationTransfer(prepared)
    }
    return saved
  }

  async takeoverAutomation(input: AutomationIdentity, advance?: { assertCurrent(): Promise<void> }): Promise<AutomationTransfer | null> {
    const key = 'automation-transfer:' + input.operationId
    if (!advance) return this.observeAutomationTransfer(input, !this.mutations.has(key))
    return await this.serialize(key, async () => {
      await this.start()
      // The previous attempt finished before this serialized continuation. An
      // absent receipt proves that its atomic arrangement changes rolled back.
      const saved = await this.observeAutomationTransfer(input, true)
      if (saved) return saved
      const resolveAgent = this.automationAgents?.resolve
      if (!resolveAgent) throw new AgentMuxError('The original Automation Agent owner is unavailable.', 'CONTROL_UNAVAILABLE')
      const [source, recipient] = await Promise.all([resolveAgent({ sessionId: input.sourceSessionId }), resolveAgent({ sessionId: input.recipientSessionId })])
      if (source.agentId === recipient.agentId || recipient.retired || recipient.target.agentSessionId !== input.recipientSessionId ||
          source.target.hostId !== recipient.target.hostId)
        throw new AgentMuxError('Automation requires distinct confirmed Agents on the original Host and a current recipient.', 'SCHEDULE_TRANSFER_TARGET_UNAVAILABLE')
      await advance.assertCurrent()
      if (this.incomingAutomationTransfers.has(source.agentId) || this.incomingAutomationTransfers.has(recipient.agentId))
        throw new AgentMuxError('An incoming Automation transfer is unconfirmed. Inspect that handoff before starting another.', 'SCHEDULE_TRANSFER_INPUT_UNCONFIRMED')
      const related = this.scheduler.scheduleCandidates({ target: { hostId: source.target.hostId, agentSessionId: input.sourceSessionId },
        targetAgentId: source.agentId }, -1, this.scheduler.lastSavedOrdinal())
      const owned = Array.from(related, ({ record }) => record).filter(loop =>
        loop.workspacePath === source.target.workspacePath && loop.status !== 'stopped' && !loop.managedSource && !loop.subscription &&
        (!loop.moteWork || loop.threadMigration) && loop.taskSource?.kind !== 'goal' &&
        (loop.targetAgentId ? loop.targetAgentId === source.agentId : loop.agentSessionId === input.sourceSessionId))
      // The directory authorizes execution of an arrangement. An empty
      // selection still needs a durable receipt for this exact handoff.
      if (owned.length && source.target.workspacePath !== recipient.target.workspacePath)
        throw new AgentMuxError('The receiving Agent has a different execution directory. The original Automation stays with its source.', 'SCHEDULE_TRANSFER_TARGET_UNAVAILABLE')
      if (owned.some(loop => loop.checkIn))
        throw new AgentMuxError('An original Check-in uses its Session-specific quiet boundary and cannot be transferred.', 'SCHEDULE_TRANSFER_TARGET_UNAVAILABLE')
      if (owned.some(loop => !loop.threadSpace && !loop.threadMigration && isAgentSchedule(loop)))
        throw new AgentMuxError('A direct schedule still uses its original Session input store. Move its future work to a Thread before transferring.', 'SCHEDULE_TRANSFER_TARGET_UNAVAILABLE')
      const movesProgress = owned.some(loop => !isAgentSchedule(loop))
      if (movesProgress) {
        if (this.mutations.has(this.progressMutationKey(source.target)))
          throw new AgentMuxError('An original progress operation is still in flight. Inspect its outcome before retrying the handoff.', 'SCHEDULE_TRANSFER_INPUT_UNCONFIRMED')
        if (this.scheduler.listAutomationTarget(recipient.target, recipient).some(loop => !isAgentSchedule(loop) && loop.taskSource?.kind !== 'goal' && loop.status !== 'stopped'))
          throw new AgentMuxError('The receiving Agent already has an ordinary continuous-progress loop.', 'SCHEDULE_TRANSFER_TARGET_UNAVAILABLE')
      }
      const receipt: AutomationTransfer = { ...input, sourceAgentId: source.agentId, recipientAgentId: recipient.agentId,
        arrangementIds: owned.map(loop => loop.loopId) }
      const candidates = owned.map(loop => {
        const { inputEpoch, ...record } = loop
        return { ...record, ...recipient.target, targetAgentId: recipient.agentId,
          ...optionalInputEpoch(isAgentSchedule(loop) ? inputEpoch : recipient.inputEpoch),
          originalAutomationTarget: loop.originalAutomationTarget ?? { hostId: loop.hostId, agentSessionId: loop.agentSessionId,
            providerId: loop.providerId, workspacePath: loop.workspacePath },
          revision: (loop.revision ?? 0) + 1 }
      })
      for (const loop of owned) {
        // A batch can still be writing under the saved Session after the Agent
        // has a successor. Its handoff must also wait for that original writer.
        if (!isAgentSchedule(loop) && this.mutations.has(this.progressMutationKey(loop)) ||
            loop.pendingCompletion || loop.lastOutcome === 'unknown' ||
            this.checks.has(loop.loopId) || this.mutations.has(loop.loopId) ||
            loop.creationOperationId && this.mutations.has(this.scheduleCreationKey(loop.creationOperationId)) ||
            this.unconfirmedArrangementWrites.has(loop.loopId) ||
            this.pendingOccurrenceEdits.has(loop.loopId) || loop.lastMutation?.action !== 'update' && loop.lastMutation?.phase === 'prepared')
          throw new AgentMuxError('An original arrangement has an active or unconfirmed operation. Its input and lifetime are retained for reconciliation.', 'SCHEDULE_TRANSFER_INPUT_UNCONFIRMED')
      }
      const work = { receipt, candidates }
      this.automationTransferWrites.set(receipt.operationId, work)
      if (candidates.length) this.incomingAutomationTransfers.set(recipient.agentId, work)
      for (const candidate of candidates) this.unconfirmedArrangementWrites.set(candidate.loopId, { kind: 'transfer', operationId: receipt.operationId })
      try { await this.store.save(work.candidates, [], work.receipt) }
      catch (error) {
        const observed = await this.observeAutomationTransfer(input, true)
        if (!observed) throw error
        return observed
      }
      return this.publishAutomationTransfer(work)
    })
  }
  private moteThreads: ScheduleThreads | undefined
  setMoteScheduleThreads(owner: ScheduleThreads): void { this.moteThreads = owner }
  setMoteWorkOwner(owner: MoteWorkOwner): void { this.moteWorkOwner = owner }
  private readonly maintenanceChecks = new Set<Promise<{ owner: MaintenanceSourceOwner; error: unknown } | null>>()
  private maintenanceController: AbortController | undefined
  /** In memory only: a restarted Host asks every source again. */
  private readonly deferredChecks = new Map<string, { until: number; waitMs: number }>()
  setMaintenanceOwner(owner: MaintenanceSourceOwner): () => void {
    if (this.maintenanceOwner) throw new Error('The original scheduler already has a maintenance source owner.')
    this.maintenanceOwner = owner
    this.maintenanceController = new AbortController()
    return () => { if (this.maintenanceOwner === owner) { this.maintenanceOwner = undefined; this.maintenanceController?.abort() } }
  }
  private readonly scheduler: ContinuousProgressScheduler
  readonly automation = new AutomationRuntime()
  /** A read cannot claim storage, start the engine or reconcile due work. */
  timingSource(): TimingSource | undefined { return this.running ? this.scheduler : undefined }
  private async assertBatchTarget(loop: ContinuousProgressLoop): Promise<void> {
    if (loop.moteWork?.kind === 'internal' && await this.moteScheduleScope?.(loop.moteWork.mote)) return
    if (!loop.targetAgentId || (await this.automationAgents?.readScope(loop, loop.targetAgentId))?.agentId !== loop.targetAgentId)
      throw new AgentMuxError('The original Automation Agent is unconfirmed.', 'AGENT_IDENTITY_UNCONFIRMED')
  }
  private readonly onWake = () => {
    if (!this.running) return
    this.automation.wake(this.onWake)
    void this.check().catch(() => {})
  }
  private readonly checks = new Map<string, Promise<void>>()
  private running = false
  private started: Promise<void> | undefined
  private readonly listeners = new Set<(loop: ContinuousProgressLoop) => void>()
  private readonly initialDeliveries = new Map<string, AbortController>()
  private readonly activations = new Map<string, Set<AbortController>>()
  private readonly activeDeliveries = new Map<string, ActiveDelivery>()
  private readonly inputPreparations = createInputPreparations()
  private readonly adoptingDefinitions = new Set<string>()
  /** This Host will not dispatch either generation while its exact write is unknown. */
  private readonly unconfirmedArrangementWrites = new Map<string, PendingArrangementWrite>()
  private goals: GoalProgressOwner | undefined
  private disposeGoals: (() => void) | undefined
  private readonly mutations = new Map<string, Promise<unknown>>()
  private readonly pendingOccurrenceEdits = new Map<string, ScheduleOccurrenceEdit>()
  private readonly goalLoops = new Map<string, Set<string>>()
  private goalRevision = -1
  constructor(private readonly store: ContinuousProgressLoopStore, private readonly onTick: LoopTickHandler, private readonly now: (() => number) = Date.now, private readonly observe: LoopObservationProvider, private readonly futureInputs?: FutureProgressInputOwner, goals?: GoalProgressOwner,
    private readonly readPlugins: () => Promise<SchedulePlugins> = async () => ({ registry: officialSchedulePlugins, issues: [] })) {
    this.scheduler = new ContinuousProgressScheduler({ now })
    if (goals) this.setGoalOwner(goals)
  }
  setGoalOwner(goals: GoalProgressOwner): () => void {
    if (this.goals) throw new Error('The original scheduler already has a Goal source owner.')
    this.goals = goals
    this.disposeGoals = goals.subscribe?.((changes, revision, snapshot) => {
      if (revision <= this.goalRevision) return
      const complete = this.goalRevision < 0 || revision !== this.goalRevision + 1
      const records = new Map<string, GoalProgressRecord | null>(complete ? snapshot.map(goal => [goal.id, goal]) : changes)
      if (complete) for (const id of this.goalLoops.keys()) if (!records.has(id)) records.set(id, null)
      this.goalRevision = revision
      for (const [goalId, goal] of records) for (const loopId of this.goalLoops.get(goalId) ?? []) {
        const loop = this.require(loopId)
        if (loop.status === 'stopped') continue
        void this.applyGoalSource(loop, this.goalDecision(loop, goal)).catch(() => {})
      }
    })
    return () => {
      if (this.goals !== goals) return
      this.disposeGoals?.()
      this.disposeGoals = undefined
      this.goals = undefined
    }
  }
  /** The same worker may recover or report without a plan edit. Only revisit automatic waits. */
  reconsiderGoalWait(goalId: string): void {
    for (const id of this.goalLoops.get(goalId) ?? []) {
      const loop = this.require(id)
      if (!this.running || loop.status !== 'paused' || loop.pause?.reason !== 'goal-wait' ||
          loop.initialDelivery?.state !== 'confirmed' || loop.pendingCompletion) continue
      void this.goalSource(loop).then(source => {
        if (this.running && isDeepStrictEqual(this.scheduler.get(id), loop)) return this.applyGoalSource(loop, source)
      }).catch(error => console.warn('Checking the original Goal wait failed. Its input remains available.', error))
    }
  }
  private async applyGoalSource(loop: ContinuousProgressLoop, source: GoalProgressDecision | { action: 'defer'; reason: string }): Promise<void> {
    if (loop.status === 'stopped' || source.action === 'defer') return
    if (source.action === 'continue') {
      const reason = loop.pause?.reason
      // The original Goal decides whether its source still authorizes this Loop.
      // Core qualifies the current Run separately when the next tick is claimed.
      if (loop.status !== 'paused' || reason !== 'goal-wait' && reason !== 'input-unconfirmed' && reason !== 'source-changed' ||
          loop.initialDelivery?.state !== 'confirmed' || loop.pendingCompletion || loop.lastOutcome === 'unknown') return
      const { pause: _, ...resumed } = loop
      const nextCheckAt = reason === 'source-changed' ? loop.nextCheckAt : this.now() + loop.intervalMs
      this.scheduler.replace(loop.loopId, { ...resumed, status: 'active', nextCheckAt, lastDecision: source.reason })
      await this.persist(loop.loopId)
    } else if (loop.status === 'active' || source.action === 'stop' || this.initialDeliveries.has(loop.loopId) ||
        loop.pause?.reason === 'goal-wait' && source.pauseReason !== 'goal-wait' ||
        loop.pause?.reason === 'input-unconfirmed' && !loop.pendingCompletion ||
        loop.initialDelivery?.state !== 'confirmed' && loop.pause?.reason === 'preparation') {
      await this.pauseForSource(loop, source)
    } else if ((loop.pause?.reason === 'goal-wait' || loop.pause?.reason === 'source-changed' && !unsubmittedGoalInitial(loop)) && loop.lastDecision !== source.reason) {
      this.patch(loop.loopId, { lastDecision: source.reason })
      await this.persist(loop.loopId)
    }
  }
  start(): Promise<void> {
    if (this.started) return this.started
    const starting = this.startOnce().catch(error => {
      if (this.started === starting) this.started = undefined
      throw error
    })
    this.started = starting
    return starting
  }
  private async startOnce(): Promise<void> {
    await this.store.claimWriter()
    let loops: ContinuousProgressLoop[]
    try { loops = await this.store.load() }
    catch (error) {
      await this.store.releaseWriter()
      throw error
    }
    const recovered: ContinuousProgressLoop[] = []
    loops = loops.map(loop => {
      // Scheduled work revisits its exact publication key. Native claims need their existing reconciliation path.
      if (!(loop.pendingCompletion && loop.status === 'active' && !loop.moteWork && !loop.threadSpace ||
          !isAgentSchedule(loop) && loop.lastMutation?.action !== 'update' && loop.lastMutation?.phase === 'prepared')) return loop
      const settled: ContinuousProgressLoop = { ...loop, status: loop.status === 'stopped' ? loop.status : 'paused',
        pause: this.pauseFacts(loop, 'input-unconfirmed'), lastOutcome: 'unknown' }
      if (isDeepStrictEqual(loop, settled)) return loop
      recovered.push(settled)
      return settled
    })
    // Persist the actual recovery transition once, without rewriting unrelated arrangements.
    try { if (recovered.length) await this.store.save(recovered) }
    catch (error) {
      process.emitWarning('Arrangement recovery is unconfirmed for ' + recovered.map(loop => loop.loopId).join(', ') +
        '. Original input is retained. ' + String(error), { code: 'AUTOMATION_UNCONFIRMED' })
    }
    this.scheduler.restore(loops)
    this.goalLoops.clear()
    for (const loop of loops) this.indexGoalLoop(loop)
    this.running = true
    void Promise.allSettled(loops.filter(loop => loop.status !== 'stopped' && loop.taskSource?.kind === 'goal').map(async loop => {
      const source = await this.goalSource(loop)
      if (this.running && isDeepStrictEqual(this.scheduler.get(loop.loopId), loop)) await this.applyGoalSource(loop, source)
    }))
    this.automation.wake(this.onWake)
  }
  async stop(): Promise<void> {
    this.disposeGoals?.()
    this.disposeGoals = undefined
    const starting = this.started
    if (!starting) return
    try { await starting } catch { return }
    if (!this.running) return
    this.running = false
    for (const { controller } of this.activeDeliveries.values()) controller.abort()
    for (const controller of this.initialDeliveries.values()) controller.abort()
    this.automation.cancel(this.onWake)
    await Promise.allSettled(this.checks.values())
    this.maintenanceController?.abort()
    await Promise.allSettled(this.maintenanceChecks)
    try {
      const unconfirmed = await this.store.flush()
      if (unconfirmed.length) process.emitWarning('Saved arrangement changes remain unconfirmed for ' + unconfirmed.join(', '),
        { code: 'AUTOMATION_UNCONFIRMED' })
    } finally { await this.store.releaseWriter() }
  }
  list(target?: Readonly<Partial<ContinuousProgressTarget>>): ContinuousProgressLoop[] { return this.scheduler.list(target) }
  listManaged(sourceId: string): ContinuousProgressLoop[] { return this.scheduler.listManaged(sourceId) }
  inspectLoop(loopId: string): ContinuousProgressLoop | undefined { return this.scheduler.get(loopId) }
  /** Explicitly replace only an unclaimed future definition. Original inputs and
   * creation identity stay with this same durable loop through every phase. */
  async adoptGuidance(input: DefinitionChange & { guidance: string }, qualify: (loop: ContinuousProgressLoop) => Promise<void>, context?: AgentMuxRpcCallContext): Promise<ContinuousProgressGuidanceAdoption & { loopId: string }> {
    return this.serialize(input.loopId, () => this.adoptDefinition(input, qualify, context))
  }
  private async adoptDefinition(input: DefinitionChange, qualify: (loop: ContinuousProgressLoop) => Promise<void>, context?: AgentMuxRpcCallContext): Promise<ContinuousProgressGuidanceAdoption & { loopId: string }> {
    await this.start()
    if (context?.caller || !context?.principal || !['user', 'device'].includes(context.principal.kind) ||
        context.principal.kind !== input.actor.kind || context.principal.id !== input.actor.id)
      throw new AgentMuxError('Editing a future definition requires an authenticated user or device at its original Host.', 'CONTROL_PERMISSION_DENIED')
    let loop = this.require(input.loopId)
    let adoption = loop.guidanceAdoptions?.find(value => value.operationId === input.operationId)
    if (adoption && (adoption.requestDigest !== input.requestDigest || !isDeepStrictEqual(adoption.actor, input.actor)))
      throw new AgentMuxError('The original guidance operation belongs to another request or actor.', 'SCHEDULE_OPERATION_CONFLICT')
    if (input.publishedOnly && adoption?.publishedAt === undefined)
      throw new AgentMuxError('A new or unpublished guidance adoption needs the complete current File baseline. The original operation is retained.', 'SCHEDULE_REVISION_CONFLICT')
    const definition = (value: ContinuousProgressLoop) => ({ intentId: value.futureIntentId!, operationId: value.currentDefinition?.operationId ?? value.creationOperationId! })
    const save = async (next: ContinuousProgressGuidanceAdoption) => {
      adoption = next
      const current = this.require(loop.loopId), records = current.guidanceAdoptions ?? []
      this.patch(loop.loopId, { guidanceAdoptions: [...records.filter(value => value.operationId !== input.operationId), next] })
      try { await this.persist(loop.loopId) }
      catch (error) {
        adoption = { ...next, state: 'unconfirmed', issue: 'Persisting the original guidance operation is unconfirmed: ' + String(error) }
        this.patch(loop.loopId, { guidanceAdoptions: this.require(loop.loopId).guidanceAdoptions!.map(value => value.operationId === input.operationId ? adoption! : value) })
        throw error
      }
    }
    if (!adoption) {
      await qualify(loop)
      context.signal?.throwIfAborted(); await context.assertCurrent?.()
      loop = this.require(input.loopId)
      if ((input.prompt === undefined ? !loop.managedSource : Boolean(loop.managedSource || loop.subscription || loop.moteWork)) || !loop.futureIntentId || !loop.creationOperationId || input.prompt === undefined && !loop.everyMs || loop.status === 'stopped' || loop.revision !== input.expectedRevision || !isDeepStrictEqual(definition(loop), input.expectedDefinition))
        throw new AgentMuxError('The original future definition or revision changed. Inspect this arrangement before updating it.', 'SCHEDULE_REVISION_CONFLICT')
      if (loop.creationOperationId === input.operationId || loop.lastMutation?.operationId === input.operationId || loop.pendingCompletion?.operationId === input.operationId || loop.lastTickId === input.operationId)
        throw new AgentMuxError('This operation already belongs to another original schedule action or input.', 'SCHEDULE_OPERATION_CONFLICT')
      const unsettled = loop.guidanceAdoptions?.filter(value => value.state !== 'adopted' && value.state !== 'refused') ?? []
      // Validate before superseding another preparation, then recheck after any asynchronous work.
      if (unsettled.length && input.prompt !== undefined) schedulePromptSelection(loop, input.request, this.now())
      for (const previous of unsettled) {
        if (previous.publishedAt !== undefined || !this.futureInputs)
          throw new AgentMuxError('Inspect the original published guidance operation before starting another.', 'SCHEDULE_OPERATION_CONFLICT')
        // A fresh explicit request can replace an unpublished preparation.
        // Confirm that exact old intent inactive before retiring its receipt;
        // an unknown deactivation never becomes permission for a new publish.
        await this.futureInputs.saveFutureIntent({ ...loop, futureIntentId: previous.newDefinition.intentId, currentDefinition: previous.newDefinition }, false, context)
        await qualify(this.require(loop.loopId))
        context.signal?.throwIfAborted(); await context.assertCurrent?.()
        loop = this.require(loop.loopId)
        const original = loop.guidanceAdoptions?.find(value => value.operationId === previous.operationId)
        if (!original || !isDeepStrictEqual(original, previous) || original.publishedAt !== undefined || loop.status === 'stopped' || loop.revision !== input.expectedRevision || !isDeepStrictEqual(definition(loop), input.expectedDefinition))
          throw new AgentMuxError('The original unpublished preparation changed before replacement.', 'SCHEDULE_REVISION_CONFLICT')
        this.patch(loop.loopId, { guidanceAdoptions: loop.guidanceAdoptions!.map(value => value.operationId === previous.operationId ? { ...value, state: 'refused' as const, issue: 'This unpublished adoption was superseded by the new explicit guidance operation ' + input.operationId + '. Its original inactive intent is retained.' } : value) })
        await this.persist(loop.loopId)
        loop = this.require(loop.loopId)
      }
      const preparedAt = this.now()
      const selection = input.prompt === undefined ? undefined : schedulePromptSelection(loop, input.request, preparedAt)
      const intentId = mintObjectId()
      try {
        await save({ operationId: input.operationId, requestDigest: input.requestDigest, actor: input.actor,
          expectedRevision: input.expectedRevision, oldDefinition: definition(loop),
          newDefinition: { intentId, operationId: intentId + '-definition', baseIntentId: loop.currentDefinition?.baseIntentId ?? loop.futureIntentId!, guidanceRevision: input.guidanceRevision },
          ...(input.prompt === undefined ? { guidance: input.guidance } : { prompt: input.prompt, ...(selection ? { selection } : {}) }), preparedAt, state: 'prepared', issue: null })
      } catch (error) {
        // The Host write itself may have committed before losing its receipt.
        // Keep these exact IDs for inspection; do not proceed to Core yet.
        adoption = { ...adoption!, state: 'unconfirmed', issue: 'Preparing the original guidance operation is unconfirmed: ' + String(error) }
        this.patch(loop.loopId, { guidanceAdoptions: (this.require(loop.loopId).guidanceAdoptions ?? []).map(value => value.operationId === input.operationId ? adoption! : value) })
        return { ...adoption, loopId: loop.loopId }
      }
    }
    if (adoption!.state === 'adopted' || adoption!.state === 'refused') {
      // Reading the original terminal receipt is not another persistence or
      // activation request. Routine disk failures cannot revoke this receipt.
      return { ...adoption!, loopId: loop.loopId }
    }
    this.adoptingDefinitions.add(loop.loopId)
    try {
      if (!this.futureInputs) throw new AgentMuxError('The original future-input owner is unavailable.', 'SCHEDULE_INPUT_OWNER_UNAVAILABLE')
      await qualify(this.require(loop.loopId))
      context.signal?.throwIfAborted(); await context.assertCurrent?.()
      // A prior publish may have lost its Host durability receipt. Confirm
      // that same pointer before any later Core activation or settlement.
      if (adoption!.publishedAt !== undefined) await this.persist(loop.loopId)
      const candidate = () => ({ ...this.require(loop.loopId), futureIntentId: adoption!.newDefinition.intentId, currentDefinition: adoption!.newDefinition })
      if (adoption!.publishedAt === undefined) {
        // Core saves a new immutable, inactive definition. Retrying this exact
        // ID reconciles a lost receipt without minting another message.
        await this.futureInputs.saveFutureIntent(candidate(), false, context)
        if (!this.activeDeliveries.get(loop.loopId)?.inputStarted) this.cancelDelivery(loop.loopId)
        await this.checks.get(loop.loopId)
        await qualify(this.require(loop.loopId))
        context.signal?.throwIfAborted(); await context.assertCurrent?.()
        loop = this.require(loop.loopId)
        if (loop.status === 'stopped' || loop.revision !== input.expectedRevision || !isDeepStrictEqual(definition(loop), adoption!.oldDefinition))
          throw new AgentMuxError('The original arrangement changed during guidance preparation. Its current state is retained.', 'SCHEDULE_REVISION_CONFLICT')
        if (loop.pendingCompletion) {
          await save({ ...adoption!, state: 'prepared', issue: 'The original claimed input is retained. Inspect its original operation before adopting this future definition.' })
          return { ...adoption!, loopId: loop.loopId }
        }
        const publishedAt = this.now(), nextCheckAt = input.prompt !== undefined || loop.nextCheckAt > publishedAt
          ? loop.nextCheckAt : nextIntervalOccurrence(loop.nextCheckAt, publishedAt, loop.everyMs!)
        if (nextCheckAt === null || input.prompt === undefined && nextCheckAt <= publishedAt) throw new AgentMuxError('A strictly future occurrence is unconfirmed.', 'SCHEDULE_NO_FUTURE_OCCURRENCE')
        // The preparation may have crossed the selected deadline. Never retarget a retry.
        if (adoption!.prompt !== undefined && adoption!.selection?.scope === 'single') schedulePromptSelection(loop, adoption!.selection, publishedAt)
        adoption = { ...adoption!, state: 'unconfirmed', publishedAt, issue: 'The future definition is published; Core activation is not yet confirmed.' }
        this.patch(loop.loopId, { futureIntentId: adoption.newDefinition.intentId, currentDefinition: adoption.newDefinition,
          revision: input.expectedRevision + 1, nextCheckAt,
          guidanceAdoptions: (loop.guidanceAdoptions ?? []).map(value => value.operationId === input.operationId ? adoption! : value) })
        await this.persist(loop.loopId)
      }
      loop = this.require(loop.loopId)
      if (!isDeepStrictEqual(definition(loop), { intentId: adoption!.newDefinition.intentId, operationId: adoption!.newDefinition.operationId }))
        throw new AgentMuxError('The adopted future definition was superseded or cancelled.', 'SCHEDULE_REVISION_CONFLICT')
      if (loop.status === 'stopped' || loop.revision !== adoption!.expectedRevision + 1) {
        // A later explicit pause/resume/interval action owns today's state.
        // Reconcile its exact Core readback without activating on the old grant.
        const revision = loop.revision, status = loop.status
        if (!this.futureInputs.inspectFutureIntent) throw new AgentMuxError('The original future definition readback is unavailable.', 'SCHEDULE_INPUT_OWNER_UNAVAILABLE')
        const observed = await this.futureInputs.inspectFutureIntent(loop)
        await qualify(this.require(loop.loopId))
        context.signal?.throwIfAborted(); await context.assertCurrent?.()
        const current = this.require(loop.loopId)
        if (current.revision !== revision || current.status !== status || !isDeepStrictEqual(definition(current), definition(loop)) || observed.active !== (status === 'active'))
          throw new AgentMuxError('The later arrangement state and original Core intent are not yet confirmed together. Inspect that original explicit control.', 'SCHEDULE_REVISION_CONFLICT')
        await save({ ...adoption!, state: 'adopted', issue: null })
        return { ...adoption!, loopId: loop.loopId }
      }
      const activating = loop.status === 'active', revision = loop.revision, status = loop.status
      const selected = candidate()
      await this.futureInputs.saveFutureIntent(selected, activating, context)
      try {
        await qualify(this.require(loop.loopId))
        context.signal?.throwIfAborted(); await context.assertCurrent?.()
        const current = this.require(loop.loopId)
        if (current.status !== status || current.revision !== revision || !isDeepStrictEqual(definition(current), definition(selected)))
          throw new AgentMuxError('The original arrangement changed during activation.', 'SCHEDULE_REVISION_CONFLICT')
      } catch (error) {
        // A late Core ACK may never undo a later pause/cancel/role change.
        await this.futureInputs.saveFutureIntent(selected, false, context)
        throw error
      }
      await save({ ...adoption!, state: 'adopted', issue: null })
    } catch (error) {
      try { await save({ ...adoption!, state: 'unconfirmed', issue: String(error) }) }
      catch { /* The original IDs and uncertainty already remain in memory. */ }
    } finally { this.adoptingDefinitions.delete(loop.loopId) }
    return { ...adoption!, loopId: loop.loopId }
  }
  /** Initial Goal input and continuation share this original durable loop, never a second journal. */
  async prepareGoal(input: GoalProgressStart, context?: AgentMuxRpcCallContext): Promise<ContinuousProgressLoop> {
    return this.serialize(`goal-start-operation:${input.operationId}`, () => this.serialize(`goal-start-goal:${input.goalId}`, () => this.serialize(`goal-target:${input.hostId}:${input.agentSessionId}`, () => this.activation(this.targetKey(input), async assertCurrent => {
      await this.start()
      await this.authorizeCaller(input, context)
      const matches = this.list().filter(loop => loop.creationOperationId === input.operationId)
      if (matches.length > 1) throw new AgentMuxError('This original start has ambiguous saved loop facts. Its operations and Agents are retained.', 'CONTROL_REQUEST_CONFLICT')
      const existing = matches[0]
      if (existing) {
        if (existing.taskSource?.kind !== 'goal' || existing.taskSource.goalId !== input.goalId || existing.taskSource.alignmentRevision !== input.alignmentRevision ||
            (input.creationRequestDigest === undefined ? existing.intervalMs !== input.intervalMs || existing.prompt !== input.prompt && existing.initialDelivery?.prompt !== input.prompt
              : existing.creationRequestDigest !== input.creationRequestDigest) ||
            existing.inputEpoch!==input.inputEpoch || ['hostId', 'agentSessionId', 'providerId', 'workspacePath'].some(key => existing[key as keyof ContinuousProgressTarget] !== input[key as keyof ContinuousProgressTarget])) throw new AgentMuxError('The original start operation belongs to different Goal content or target.', 'CONTROL_REQUEST_CONFLICT')
        return existing
      }
      // Reconciliation above belongs to the frozen original operation. Only a new loop
      // consumes today's Supervisor selection; changing it never retargets the old loop.
      const goal = await this.goals?.read(input.goalId)
      if (!goal || goal.id !== input.goalId || !goal.assigneeSessionIds.includes(input.agentSessionId) || goal.supervisorSessionId !== input.agentSessionId) throw new AgentMuxError('Choose and save this exact responsible Session as the Goal Supervisor before starting Continue.', 'INVALID_CONTROL_REQUEST')
      const originalLoops = [...this.goalLoops.get(input.goalId) ?? []]
      for (const id of originalLoops) {
        const loop = this.require(id)
        if (loop.status === 'stopped') continue
        const decision = this.goalDecision(loop, goal)
        if (decision.action === 'stop') await this.applyGoalSource(loop, decision)
      }
      if (originalLoops.some(id => this.require(id).status !== 'stopped')) throw new AgentMuxError('A continuation already exists for this Goal. Inspect and explicitly stop the original loop before starting a new Supervisor.', 'CONTROL_REQUEST_CONFLICT')
      const source: ContinuousProgressTaskSource = { kind: 'goal', goalId: input.goalId, alignmentRevision: input.alignmentRevision, ...(goal.workRound ? { workRound: goal.workRound } : {}) }
      const decision = decideGoalProgressSource(source, goal, undefined, input.hostId, this.goals?.responsibility?.(goal.id))
      if (decision.action !== 'continue') throw new AgentMuxError(decision.reason, 'CONTROL_REQUEST_CONFLICT')
      if (input.prompt !== (goal.description.trim() || goal.title)) throw new AgentMuxError('The Goal content changed before its start was saved. Inspect and explicitly start its current scope.', 'CONTROL_REQUEST_CONFLICT')
      const observation = await this.observe({ ...input, loopId: input.operationId, prompt: input.prompt, nextCheckAt: this.now(), status: 'paused' }, input.operationId, this.now(), new AbortController().signal)
      if (observation.session.agentSessionId !== input.agentSessionId || observation.session.hostId !== input.hostId || observation.session.providerId !== input.providerId || observation.session.workspacePath !== input.workspacePath) throw new AgentMuxError('The exact original Agent target is unconfirmed.', 'STALE_AGENT_SESSION')
      if (observation.inputOccupied) throw new AgentMuxError('Keep your draft and queued messages. Clear them before enabling automatic progress.', 'CONTROL_REQUEST_CONFLICT')
      const {inputEpoch:_currentEpoch,...originalCondition}=agentPromptCondition(observation.session)
      const work = decision.continuation ? input.prompt + '\n\n' + decision.continuation : input.prompt
      const initialDelivery = { operationId: input.operationId, prompt: goalLoopPrompt(source, work, input.goalInstruction),
        ...goalChecks(decision),
        condition: { ...originalCondition, ...optionalInputEpoch(input.inputEpoch) }, state: 'prepared' as const, startedAt: this.now() }
      assertCurrent()
      const loop = this.scheduler.create({ ...input, taskSource: source, initialDelivery })
      this.indexGoalLoop(loop)
      await this.persist(loop.loopId)
      return this.require(loop.loopId)
    }))))
  }
  async listGoals(goalId: string): Promise<ContinuousProgressLoop[]> {
    await this.start()
    return [...this.goalLoops.get(goalId) ?? []].map(id => this.require(id))
  }
  summarizeGoal(goalId: string, workRound: number) {
    for (const id of this.goalLoops.get(goalId) ?? []) {
      const loop = this.require(id)
      if (loop.taskSource?.kind !== 'goal' || (loop.taskSource.workRound ?? 0) !== workRound) continue
      const summary = goalLoopSummary(loop)
      if (summary) return summary
    }
  }
  withGoalStart<T>(operationId: string, action: () => Promise<T>): Promise<T> {
    return this.serialize(`goal-start-dispatch:${operationId}`, action)
  }
  /** A confirmed Goal version refusal occurred before this exact loop could enter Core. */
  async rejectGoalPreparation(loopId: string, operationId: string, reason: string): Promise<void> {
    await this.serialize(loopId, async () => {
      const loop = this.require(loopId)
      if (loop.taskSource?.kind !== 'goal' || loop.creationOperationId !== operationId || loop.initialDelivery?.operationId !== operationId ||
          loop.status !== 'paused' || loop.initialDelivery.state !== 'prepared' || waitingGoalInitial(loop)) return
      this.patch(loopId, { status: 'stopped', lastDecision: reason })
      await this.persist(loopId)
    })
  }
  /** A queue retry joins original Core admission; a lost receipt never reconstructs another message. */
  async initialGoalInput(target: ContinuousProgressTarget, loopId: string, operationId: string, phase: 'begin' | 'confirm'): Promise<ContinuousProgressLoop> {
    return this.serialize(loopId, async () => {
      await this.start()
      const loop = this.require(loopId), initial = loop.initialDelivery
      if (loop.taskSource?.kind !== 'goal' || !initial || initial.operationId !== operationId ||
          ['hostId', 'agentSessionId', 'providerId', 'workspacePath'].some(key => loop[key as keyof ContinuousProgressTarget] !== target[key as keyof ContinuousProgressTarget])) throw new AgentMuxError('The original Goal input target or operation is unconfirmed.', 'CONTROL_REQUEST_CONFLICT')
      if (phase === 'begin' && loop.status === 'stopped') throw new AgentMuxError('This original Goal loop was stopped. Its operation and Agent are retained; no input was sent.', 'CONTROL_REQUEST_CONFLICT')
      if (phase === 'begin' && initial.state === 'prepared' && (loop.lastMutation || loop.pause && !waitingGoalInitial(loop)))
        throw new AgentMuxError('The original Goal input was paused before delivery. Its request and manual input are retained.', 'CONTROL_REQUEST_CONFLICT')
      const source = await this.goalSource(loop)
      if (phase === 'begin' && this.require(loopId).status === 'stopped') throw new AgentMuxError('This original Goal loop was stopped. Its operation and Agent are retained; no input was sent.', 'CONTROL_REQUEST_CONFLICT')
      if (phase === 'begin' && source.action !== 'continue') {
        await this.pauseForSource(loop, source)
        throw new AgentMuxError(source.reason, 'CONTROL_REQUEST_CONFLICT')
      }
      if (initial.state === 'confirmed') return this.require(loopId)
      if (!this.goals) throw new AgentMuxError('The original Goal input receipt owner is unavailable.', 'CONTROL_UNAVAILABLE')
      const receipt = await this.goals.inspectInitial(loop)
      const current = this.require(loopId)
      if (phase === 'begin' && !isDeepStrictEqual(current, loop))
        throw new AgentMuxError('The original Goal loop changed before delivery. Its current pause and input are retained.', 'CONTROL_REQUEST_CONFLICT')
      if (receipt === 'confirmed') {
        const checked = confirmedGoalChecks(initial)
        const decision = await this.goalSource({ ...current, ...checked }), latest = this.require(loopId)
        const stopped = latest.status === 'stopped' || decision.action === 'stop'
        const activate = !stopped && decision.action === 'continue' && !latest.lastMutation &&
          (latest.pause === undefined || latest.pause.reason === 'preparation' || latest.pause.reason === 'input-unconfirmed')
        this.patch(loopId, { ...checked, lastOutcome: 'sent', initialDelivery: { ...initial, state: 'confirmed' }, status: stopped ? 'stopped' : activate ? 'active' : 'paused',
          ...(activate ? { nextCheckAt: this.now() + loop.intervalMs } :
            !stopped && decision.action === 'pause' && decision.pauseReason === 'goal-wait'
              ? { pause: this.pauseFacts(latest, decision.pauseReason) } : {}), lastDecision: decision.reason })
        await this.persist(loopId)
        return this.require(loopId)
      }
      if (phase === 'confirm' || initial.state === 'unknown') {
        this.patch(loopId, { status: current.status === 'stopped' ? 'stopped' : 'paused', lastOutcome: 'unknown', lastDecision: 'Original Goal input delivery is unconfirmed. Inspect this same operation and its original outbox; the Agent and manual input remain available.' })
        await this.persist(loopId)
        throw new AgentMuxError('The original Goal input transaction cannot be confirmed. No new operation was sent.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
      }
      this.patch(loopId, { initialDelivery: { ...initial, state: 'unknown' }, status: 'paused', lastDecision: 'The original Goal input is being submitted; its receipt is not yet confirmed.' })
      await this.persist(loopId)
      return this.require(loopId)
    })
  }
  /** The original input port keeps a Goal's live source guard through Core's native write. */
  async submitGoalInitial(target: Pick<ContinuousProgressTarget, 'hostId' | 'agentSessionId'>, goalId: string, loopId: string, operationId: string,
    prompt: string, condition: AgentPromptCondition,
    send: (isCurrent: () => boolean, signal: AbortSignal) => Promise<void>): Promise<'waiting' | void> {
    return this.serialize(`goal-initial:${loopId}`, async () => {
      await this.start()
      const original = this.require(loopId), initial = original.initialDelivery
      if (original.hostId !== target.hostId || original.agentSessionId !== target.agentSessionId) throw new AgentMuxError('The original Goal input belongs to another Agent.', 'CONTROL_REQUEST_CONFLICT')
      if (original.taskSource?.kind !== 'goal' || original.taskSource.goalId !== goalId ||
          initial?.operationId !== operationId || initial.prompt !== prompt || !isDeepStrictEqual(initial.condition, condition)) throw new AgentMuxError('The original Goal message body or frozen condition changed. Your input is kept.', 'CONTROL_REQUEST_CONFLICT')
      const prepared = await this.initialGoalInput(original, loopId, operationId, 'begin')
      if (prepared.initialDelivery?.state === 'confirmed') return
      const controller = new AbortController()
      this.initialDeliveries.set(loopId, controller)
      const isCurrent = () => {
        const current = this.scheduler.get(loopId)
        return this.running && !controller.signal.aborted && this.initialDeliveries.get(loopId) === controller &&
          isDeepStrictEqual(current, prepared)
      }
      try {
        const source = await this.goalSource(prepared)
        if (source.action !== 'continue') { await this.pauseForSource(prepared, source); throw new AgentMuxError(source.reason, 'CONTROL_REQUEST_CONFLICT') }
        if (!isCurrent()) throw new AgentMuxError('The original Goal input was cancelled. Its message and Agent remain available.', 'CONTROL_REQUEST_CONFLICT')
        try { await send(isCurrent, controller.signal) }
        catch (error) {
          if (initial.state !== 'prepared' || !isCurrent() || !(error instanceof AgentMuxError) || error.code !== 'AGENT_TURN_END_UNCONFIRMED' ||
              error.controlFailure?.disposition !== 'not_applied' || error.controlFailure.confirmedInputBytes !== 0) throw error
          await this.serialize(loopId, async () => {
            if (!isCurrent()) throw error
            this.patch(loopId, { initialDelivery: initial, pause: { reason: 'preparation' }, lastOutcome: 'skipped',
              nextCheckAt: this.now(), lastDecision: 'The original Goal input was not sent. Waiting for the Supervisor’s current turn to end.' })
            try { await this.persist(loopId) }
            catch (failure) {
              if (waitingGoalInitial(this.require(loopId))) this.patch(loopId, { initialDelivery: { ...initial, state: 'unknown' }, lastOutcome: 'unknown' })
              throw failure
            }
          })
          return 'waiting'
        }
        await this.initialGoalInput(prepared, loopId, operationId, 'confirm')
      } finally { if (this.initialDeliveries.get(loopId) === controller) this.initialDeliveries.delete(loopId) }
    })
  }
  async goalAction(goalId: string, loopId: string, action: 'pause' | 'resume' | 'stop' | 'check' | 'update', expectedRevision: number, operationId: string, context?: AgentMuxRpcCallContext, definition?: GoalLoopDefinition): Promise<ContinuousProgressLoop> {
    return this.serialize(loopId, () => this.activation(loopId, async assertActivation => {
      await this.start()
      const loop = this.require(loopId)
      if (loop.taskSource?.kind !== 'goal' || loop.taskSource.goalId !== goalId) throw new AgentMuxError('This loop does not belong to the exact Goal.', 'CONTROL_REQUEST_CONFLICT')
      await this.authorizeCaller(loop, context)
      const retry = loop.lastMutation?.operationId === operationId
      if (action === 'update' && definition) {
        const digest = continuousProgressRequestDigest(definition)
        if (retry && (loop.lastMutation?.action !== 'update' || loop.lastMutation.requestDigest !== digest || loop.lastMutation.expectedRevision !== expectedRevision))
          throw new AgentMuxError('This original Loop edit has different content.', 'CONTROL_REQUEST_CONFLICT')
        if (!retry) {
          if (loop.revision !== expectedRevision || operationId === loop.creationOperationId)
            throw new AgentMuxError('The original Loop or operation changed. Read its current revision before saving.', 'CONTROL_REQUEST_CONFLICT')
          context?.signal?.throwIfAborted(); await context?.assertCurrent?.()
          assertActivation()
          if (this.require(loopId).revision !== expectedRevision || this.require(loopId).status === 'stopped')
            throw new AgentMuxError('The original Loop changed during editing.', 'CONTROL_REQUEST_CONFLICT')
          this.patch(loopId, { revision: expectedRevision + 1, lastMutation: { operationId, action, expectedRevision, requestDigest: digest },
            creationRequestDigest: loop.creationRequestDigest ?? continuousProgressRequestDigest({ alignmentRevision: loop.taskSource.alignmentRevision, intervalMs: loop.intervalMs }),
            ...(definition.instruction === undefined ? {} : { goalInstruction: definition.instruction }),
            ...(definition.intervalMs === undefined ? {} : { intervalMs: definition.intervalMs,
              ...(loop.status === 'active' && !loop.pendingCompletion ? { nextCheckAt: this.now() + definition.intervalMs } : {}) }) })
        }
        await this.persist(loopId)
        return this.require(loopId)
      }
      if (action === 'update') throw new AgentMuxError('Read the original Loop and supply the new interval or instruction.', 'INVALID_CONTROL_REQUEST')
      if (retry) {
        if (loop.lastMutation?.action !== action || loop.lastMutation?.expectedRevision !== expectedRevision) throw new AgentMuxError('This original loop operation has different content.', 'CONTROL_REQUEST_CONFLICT')
        await this.persist(loopId)
        return this.require(loopId)
      }
      if (loop.status === 'stopped' && action !== 'stop') throw new AgentMuxError('This original Goal loop was stopped. Its operation and Agent are retained; inspect it before explicitly starting new work.', 'CONTROL_REQUEST_CONFLICT')
      if (loop.revision !== expectedRevision) throw new AgentMuxError('The original loop revision changed. Inspect before another action.', 'CONTROL_REQUEST_CONFLICT')
      // Looking up an already frozen operation needs neither a fresh destination
      // nor authority to send a new prompt. Never resume to inspect a missing ACK.
      const receiptOnly = action === 'check' && heldGoalInput(loop) !== undefined
      if (receiptOnly) {
        context?.signal?.throwIfAborted(); await context?.assertCurrent?.()
        assertActivation()
        if (!isDeepStrictEqual(this.require(loopId), loop))
          throw new AgentMuxError('The held Goal input changed. Inspect the original operation again.', 'CONTROL_REQUEST_CONFLICT')
      } else if (action === 'resume' || action === 'check') {
        const source = await this.goalSource(loop)
        if (source.action !== 'continue') { await this.pauseForSource(loop, source); throw new AgentMuxError(source.reason, 'CONTROL_REQUEST_CONFLICT') }
        if (action === 'check' && loop.status !== 'active') throw new AgentMuxError('Resume this original loop before checking it.', 'CONTROL_REQUEST_CONFLICT')
        if (loop.status === 'stopped' || loop.initialDelivery?.state !== 'confirmed') throw new AgentMuxError('The original start receipt is unconfirmed or this loop is stopped. Inspect it before another action.', 'CONTROL_REQUEST_CONFLICT')
        const observed = await this.observe(loop, operationId, this.now(), new AbortController().signal)
        const destination = resolveGoalLoopExecution(loop, observed.session)
        if (destination.state !== 'ready') throw new AgentMuxError(destination.reason, 'CONTROL_REQUEST_CONFLICT')
        context?.signal?.throwIfAborted(); await context?.assertCurrent?.()
        assertActivation()
        if (!isDeepStrictEqual(actionBasis(this.require(loopId)), actionBasis(loop)) || this.require(loopId).revision !== loop.revision)
          throw new AgentMuxError('The original Goal loop changed during action preparation. Its current state and manual input are retained.', 'CONTROL_REQUEST_CONFLICT')
      }
      if (this.require(loopId).status === 'stopped' && action !== 'stop') throw new AgentMuxError('This original Goal loop was stopped. Its operation and Agent are retained; inspect it before explicitly starting new work.', 'CONTROL_REQUEST_CONFLICT')
      if (action === 'pause') this.pauseWithReason(loopId, 'manual')
      this.patch(loopId, { revision: expectedRevision + 1, lastMutation: { operationId, action, expectedRevision },
        ...(action === 'pause' ? { lastDecision: 'Explicitly paused.' } : action === 'stop' ? { status: 'stopped' as const }
          : action === 'resume' ? { status: 'active' as const, nextCheckAt: this.now() + loop.intervalMs, lastDecision: 'Resumed.' } : {}) })
      if (action === 'resume') {
        const { pause: _, ...resumed } = this.require(loopId)
        this.scheduler.replace(loopId, resumed)
      }
      if (action === 'pause' || action === 'stop') this.cancelDelivery(loopId)
      // Pure state changes and the operation are one durable write. A retry repeats that same state;
      // a check persists its operation before the original scheduler can cross the input boundary.
      const committed = this.require(loopId)
      await this.persist(loopId)
      if (receiptOnly) {
        const timeout = AbortSignal.timeout(5000)
        await this.reconcileLoopInput(committed, this.now(), context?.signal ? AbortSignal.any([timeout, context.signal]) : timeout)
      } else if (action === 'check') await this.checkNow(loopId, assertActivation)
      return this.require(loopId)
    }))
  }
  private async serialize<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = this.mutations.get(key) ?? Promise.resolve()
    const operation = previous.catch(() => {}).then(action)
    this.mutations.set(key, operation)
    try { return await operation } finally { if (this.mutations.get(key) === operation) this.mutations.delete(key) }
  }
  /** Cancellation also fences asynchronous resume/check preparation, even if
   * the saved loop was already paused and its durable fields need no change. */
  private async activation<T>(loopId: string, action: (assertCurrent: () => void) => Promise<T>): Promise<T> {
    const controller = new AbortController(), pending = this.activations.get(loopId) ?? new Set<AbortController>()
    pending.add(controller); this.activations.set(loopId, pending)
    try { return await action(() => {
      if (controller.signal.aborted) throw new AgentMuxError('The original automatic action was cancelled. Its loop and healthy manual input are retained.', 'CONTROL_REQUEST_CONFLICT')
    }) } finally { pending.delete(controller); if (!pending.size) this.activations.delete(loopId) }
  }
  private targetKey(target: Pick<ContinuousProgressTarget, 'hostId' | 'agentSessionId'>): string { return 'target:' + JSON.stringify([target.hostId, target.agentSessionId]) }
  private progressMutationKey(target: Pick<ContinuousProgressTarget, 'hostId' | 'agentSessionId'>): string {
    return 'progress:' + target.hostId + ':' + target.agentSessionId
  }
  private scheduleCreationKey(operationId: string): string { return 'create:' + operationId }
  private contentionTarget(loop: ContinuousProgressLoop): AutomationTarget {
    const work = loop.moteWork ?? workspaceScheduleThread(loop)
    // A Thread attached to an existing Agent uses that Agent's current Session.
    // Keep its saved Thread identity for dispatch and receipt reconciliation.
    if (loop.targetAgentId && (!work || loop.threadSpace || loop.threadMigration))
      return agentContentionTarget(loop.hostId, loop.targetAgentId)
    if (!work) return ['agent-session', loop.hostId, loop.agentSessionId]
    if (work.kind === 'internal' || work.kind === 'workspace') return conversationContentionTarget(loop.hostId, work, loop.loopId, loop.nextCheckAt)
    if (work.kind === 'group') return ['mote-group', loop.hostId, work.groupId]
    return ['mote-direct', loop.hostId, ...[work.mote.spaceId, work.peer.spaceId].sort()]
  }

  /** Manual input can yield a competing check before its original input owner takes it. */
  cancelTarget(target: Pick<ContinuousProgressTarget, 'hostId' | 'agentSessionId'>, run?: { runId: string }): string[] {
    const heartbeats: string[] = []
    if (target.hostId === 'local' && run) {
      this.moteThreads?.yieldToInput(target.agentSessionId, run)
      this.inputPreparations.yieldToInput(target.agentSessionId, run)
    }
    for (const loop of this.list(target)) {
      if (loop.status !== 'active' || loop.threadSpace || loop.moteWork?.kind === 'internal') continue
      const delivery = this.activeDeliveries.get(loop.loopId)
      if (!delivery || delivery.inputStarted || run && delivery.preparation) continue
      delivery.controller.abort()
      if (loop.managedSource) heartbeats.push(loop.loopId)
    }
    return heartbeats
  }
  private async goalSource(loop: ContinuousProgressLoop): Promise<GoalProgressDecision | { action: 'defer'; reason: string }> {
    if (loop.taskSource?.kind !== 'goal') return { action: 'continue', reason: '' }
    let goal: GoalProgressRecord | null
    try {
      if (!this.goals) throw new Error('The original Goal owner is unavailable.')
      goal = await this.goals.read(loop.taskSource.goalId)
    } catch (error) { return { action: 'defer', reason: 'Reading the original Goal is unconfirmed. This occurrence is skipped; the original arrangement and manual input are kept for the next source check. ' + (error instanceof Error ? error.message : String(error)) } }
    return this.goalDecision(loop, goal)
  }
  private goalDecision(loop: ContinuousProgressLoop & ReturnType<typeof confirmedGoalChecks>, goal: GoalProgressRecord | null | undefined): GoalProgressDecision {
    if (loop.taskSource?.kind !== 'goal') return { action: 'continue', reason: '' }
    const source = decideGoalProgressSource(loop.taskSource, goal, loop.lastGoalResultCheck, loop.hostId,
      this.goals?.responsibility?.(loop.taskSource.goalId), loop.lastGoalRecoveryCheck, loop.lastGoalRecoveryMembers)
    if (source.action === 'stop') return source
    if (goal && !goal.sessionIds.includes(loop.agentSessionId)) return { action: 'pause', reason: 'The exact Session is no longer associated with this Goal. Original input and Agent are retained.' }
    const readingOriginal = loop.initialDelivery?.state === 'confirmed' && loop.pendingCompletion && loop.lastOutcome === 'unknown'
    if ((source.action === 'continue' || source.pauseReason === 'goal-wait') && !readingOriginal &&
        (!goal || goal.supervisorSessionId !== loop.agentSessionId || !goal.assigneeSessionIds.includes(loop.agentSessionId)))
      return { action: 'pause', reason: loop.initialDelivery?.state !== 'confirmed'
        ? 'The original Goal start no longer names its currently assigned Supervisor. The saved request and Agent remain available.'
        : 'The original loop Agent is no longer the current Supervisor. New Goal input is paused. The original input and Agent remain available.' }
    return source
  }
  /**
   * Ask the maintenance source whether this due occurrence may run. A confirmed change pauses the arrangement.
   * An observation gap keeps the arrangement active and the occurrence due; it is asked again after a growing
   * wait, so an unreadable source costs a bounded number of reads instead of one per second.
   */
  private async admitMaintenance(loop: ContinuousProgressLoop, checkAt: number, signal: AbortSignal, isCurrent: () => boolean): Promise<boolean> {
    const owner = this.maintenanceOwner
    const observing = this.maintenanceController ? AbortSignal.any([signal, this.maintenanceController.signal]) : signal
    let decision: MaintenanceSourceDecision
    try { decision = owner ? await awaitUntilCancelled(() => owner.qualify(loop), observing) : { action: 'defer', reason: 'The original configuration owner is unavailable.' } }
    catch (error) { decision = { action: 'defer', reason: error instanceof Error ? error.message : String(error) } }
    if (!isCurrent() || owner !== this.maintenanceOwner) return false
    switch (decision.action) {
      case 'continue': return true
      case 'pause': this.deferredChecks.delete(loop.loopId); await this.pauseForSource(loop, decision); return false
      case 'defer': {
        this.deferCheck(loop.loopId, checkAt)
        const reason = 'This occurrence waits because its maintenance source is unconfirmed; the arrangement stays active and is checked again. ' + decision.reason
        if (this.require(loop.loopId).lastDecision !== reason) { this.patch(loop.loopId, { lastDecision: reason }); await this.persist(loop.loopId) }
        return false
      }
      default: return decision satisfies never
    }
  }
  private async pauseForSource(loop: ContinuousProgressLoop, source: { action: 'continue' | 'pause' | 'stop' | 'defer'; reason: string; pauseReason?: ContinuousProgressPauseReason }): Promise<void> {
    if (source.action === 'defer') {
      this.patch(loop.loopId, { lastDecision: source.reason })
      await this.persist(loop.loopId)
      return
    }
    if (this.require(loop.loopId).status === 'stopped' || source.action === 'stop') this.patch(loop.loopId, { status: 'stopped' })
    else this.pauseWithReason(loop.loopId, source.pauseReason ?? 'source-changed')
    this.patch(loop.loopId, { lastDecision: source.reason })
    this.cancelDelivery(loop.loopId, new Error(source.reason))
    await this.persist(loop.loopId)
  }
  // The reason is a Host-owner argument, never a public caller assertion about its actor.
  private async timelineAccess(agent: Pick<ContinuousProgressTarget, 'hostId' | 'agentSessionId'>, context?: ScheduleOwnerContext) {
    const selected = this.scheduleMainReader?.roles.forAgent(agent)
    const scheduledMain = selected?.targets?.size === 1 ? selected.targets.values().next().value : undefined
    if (!this.qualifyMain || !scheduledMain || !selected || selected.issue || agent.hostId !== 'local')
      throw new AgentMuxError('Choose the current private local Mote Main. Its exact role must be confirmed.', 'CONTROL_PERMISSION_DENIED')
    const assertCurrent = async () => {
      context?.signal?.throwIfAborted()
      await context?.assertCurrent?.()
      if (!selected.isCurrent() || selected.coverageIssue())
        throw new AgentMuxError('The original private Main role changed. Check the same Mote again.', 'MOTE_MAIN_CHANGED')
    }
    const role = await this.qualifyMain(scheduledMain.target, { scheduledMain,
      agent: { hostId: agent.hostId, agentSessionId: agent.agentSessionId }, assertCurrent,
      ...(context?.signal ? { signal: context.signal } : {}) })
    return async () => {
      await role.recheck()
      await assertCurrent()
    }
  }

  async call<M extends ScheduleMethod>(method: M, input: ScheduleParamsMap[M], context?: ScheduleOwnerContext, pauseReason: ContinuousProgressPauseReason = 'manual'): Promise<ScheduleResultMap[M]> {
    const params = parseScheduleRpcParams(method, input)
    if (method === 'schedule.timeline') {
      const query = params as ScheduleParamsMap['schedule.timeline']
      const reporter = context?.scheduleReporter
      const denied = () => new AgentMuxError('Use the authorized person or the original private Main and its exact scheduleId.', 'CONTROL_PERMISSION_DENIED')
      if (!reporter && (context?.caller || !['user', 'device'].includes(context?.principal?.kind ?? ''))) throw denied()
      let recheck = async () => { context?.signal?.throwIfAborted(); await context?.assertCurrent?.() }
      if (reporter) {
        if (!query.scheduleId) throw denied()
        await this.started
        const loop = this.scheduler.get(query.scheduleId)
        if (!loop?.subscription || loop.subscription.definition.source !== 'official' || !isPersonalTrajectory(loop.subscription.definition.reference) ||
            loop.moteWork || loop.threadSpace || loop.hostId !== reporter.hostId || loop.agentSessionId !== reporter.agentSessionId) throw denied()
        recheck = await this.timelineAccess(reporter, context)
      }
      await recheck()
      const page = await this.store.timeline(query)
      await recheck()
      return page as ScheduleResultMap[M]
    }
    if (method === 'schedule.result.read' || method === 'schedule.result.publish') {
      const publish = method === 'schedule.result.publish'
      const request = publish ? params as ScheduleParamsMap['schedule.result.publish'] : undefined
      const reference = request?.reference ?? params as ScheduleParamsMap['schedule.result.read']
      const reporter = context?.scheduleReporter
      const isPerson = !context?.caller && (context?.principal?.kind === 'user' || context?.principal?.kind === 'device')
      if (!reporter && (publish || !isPerson))
        throw new AgentMuxError('The original report requires its authenticated Agent or an authorized reader.', 'CONTROL_PERMISSION_DENIED')
      const starting = this.started
      if (!starting) throw new AgentMuxError('The original Schedule owner is unavailable. Its results remain retained.', 'CONTROL_UNAVAILABLE')
      const signal = context?.signal ?? new AbortController().signal
      const assertCurrent = async () => {
        await context?.assertCurrent?.()
        signal.throwIfAborted()
      }
      await awaitUntilCancelled(() => starting, signal)
      await assertCurrent()
      const loop = this.scheduler.get(reference.scheduleId)
      if (!loop?.subscription) throw new AgentMuxError('The original subscription is unknown at this Host.', 'UNKNOWN_SCHEDULE')
      const internal = loop.moteWork?.kind === 'internal' || loop.threadSpace !== undefined
      if (reporter && (reporter.hostId !== loop.hostId || !internal && reporter.agentSessionId !== loop.agentSessionId))
        throw new AgentMuxError('Only the original Agent can report this input. The original Schedule remains available.', 'CONTROL_PERMISSION_DENIED')
      const structured = request?.result.kind === 'summary' && request.result.observations
      if (structured && (internal || loop.subscription.definition.source !== 'official' || !isPersonalTrajectory(loop.subscription.definition.reference)))
        throw new AgentMuxError('Dated observations require the original direct Personal timeline subscription.', 'CONTROL_PERMISSION_DENIED')
      const saved = await this.store.readResult(reference)
      await assertCurrent()
      if (!request || !reporter) {
        if (reporter && internal) {
          const author = saved?.author ?? await this.moteThreads?.reportingInput(loop.loopId, reference.occurrenceAt, reference.inputOperationId)
          if (author?.agentSessionId !== reporter.agentSessionId)
            throw new AgentMuxError('The report belongs to another original Thread Agent.', 'CONTROL_PERMISSION_DENIED')
          await assertCurrent()
        }
        return { record: saved } as ScheduleResultMap[M]
      }
      const publication = { ...request, definition: loop.subscription.definition.reference, author: reporter }
      if (saved) return { record: reconcileScheduleResult(saved, publication), diskDurability: 'confirmed' } as ScheduleResultMap[M]
      if (internal) {
        const author = await this.moteThreads?.reportingInput(loop.loopId, reference.occurrenceAt, reference.inputOperationId)
        if (author?.agentSessionId !== reporter.agentSessionId || author.runId !== reporter.runId)
          throw new AgentMuxError('This report requires the original admitted Thread input and Run.', 'SCHEDULE_INPUT_SOURCE_UNCONFIRMED')
        const record = await this.store.publishResult({ ...publication, publishedAt: this.now() }, assertCurrent)
        return { record, diskDurability: 'confirmed' } as ScheduleResultMap[M]
      }
      const owner = this.futureInputs
      if (!owner?.readHistory)
        throw new AgentMuxError('The original scheduled input cannot be checked. Keep the same occurrence and result.', 'SCHEDULE_INPUT_SOURCE_UNCONFIRMED')
      const from = reference.occurrenceAt
      const page = await awaitUntilCancelled(() => owner.readHistory!(loop,
        { scheduleId: loop.loopId, from, to: from + 1 }, context), signal)
      const input = page.entries.find(entry => entry.operationId === reference.inputOperationId && entry.occurrenceAt === from)
      if (page.coverage !== 'recorded-inputs' || !input ||
          (input.delivery !== 'native-admitted' && input.delivery !== 'terminal-confirmed') || input.runId !== reporter.runId)
        throw new AgentMuxError('This result does not match a confirmed input of the original reporting Run. Inspect the original occurrence and retry the same report.', 'SCHEDULE_INPUT_SOURCE_UNCONFIRMED')
      const checkPublication = structured ? await this.timelineAccess(reporter, context) : assertCurrent
      const record = await this.store.publishResult({ ...publication, publishedAt: this.now() }, checkPublication)
      return { record, diskDurability: 'confirmed' } as ScheduleResultMap[M]
    }
    if (method === 'schedule.catalog') {
      const { registry, issues } = await this.getSchedulePlugins(true)
      return { definitions: registry.scheduleCatalog(), issues, executionScope: 'connected-host' } as ScheduleResultMap[M]
    }
    if (method === 'schedule.history') return await this.readHistory(params as ScheduleHistoryQuery, context) as ScheduleResultMap[M]
    if (method === 'schedule.create' && (params as ScheduleParamsMap['schedule.create']).checkIn &&
        (context?.caller || !context?.principal || !['user','device'].includes(context.principal.kind))) throw new AgentMuxError('Quiet follow-up requires explicit opt-in from the authenticated user or device. Existing arrangements and manual input remain available.', 'SCHEDULE_CHECK_IN_OPT_IN_REQUIRED')
    if (method === 'schedule.list' || method === 'schedule.inspect') return this.callOwned(method, params, context)
    // Ticks can advance the cursor while a mutation waits in the per-arrangement queue.
    // Keep the request digest independent from this Host-local target.
    const update = method === 'schedule.update' ? params as ScheduleParamsMap['schedule.update'] : undefined
    const prompt = update?.prompt === undefined ? undefined : update
    if (prompt && !this.running) await this.start()
    const target = prompt && pinSchedulePromptTarget(this.require(prompt.scheduleId), prompt)
    const create = params as ScheduleParamsMap['schedule.create']
    const key = method === 'schedule.create' ? create.managedSource ? 'managed:' + create.managedSource.sourceId : create.checkIn && create.target ? 'checkin:' + JSON.stringify([create.target.hostId, create.target.agentSessionId, create.target.providerId, create.target.workspacePath]) : this.scheduleCreationKey(create.operationId) :
      method === 'schedule.subscribe' ? this.scheduleCreationKey((params as ScheduleParamsMap['schedule.subscribe']).operationId) : (params as ScheduleParamsMap['schedule.pause']).scheduleId
    return await this.serialize(key, () => {
      const existing = method === 'schedule.create' || method === 'schedule.subscribe'
        ? this.scheduler.findCreation(create.operationId)?.loopId : key
      const waiting = existing && this.unconfirmedArrangementWrites.get(existing)
      if (waiting && waiting.kind === 'transfer')
        throw new AgentMuxError('The original Automation transfer is unconfirmed. Inspect its handoff before editing.', 'SCHEDULE_OPERATION_CONFLICT')
      const retry = method === 'schedule.migrate' ? (params as ScheduleParamsMap['schedule.migrate']).operationId : prompt?.operationId
      if (waiting && retry !== waiting.operationId)
        throw new AgentMuxError('A Thread arrangement write is unconfirmed. Retry its exact operation first.', 'SCHEDULE_MIGRATION_UNCONFIRMED')
      if (prompt && target) return this.updateSchedulePrompt(prompt, target, context) as Promise<ScheduleResultMap[M]>
      return this.callOwned(method, params, context, pauseReason)
    })
  }
  private assertSubscribableDefinition(entry: NonNullable<ContinuousProgressLoop['subscription']>['definition']): void {
    if (entry.management === 'mote-heartbeat')
      throw new AgentMuxError('Manage automatic care through the original Mote quick preferences. The current Heartbeat and its history are retained.', 'SCHEDULE_MANAGED_SOURCE')
  }

  private async getSchedulePlugins(refresh = false): Promise<SchedulePlugins> {
    if (!refresh && this.schedulePlugins) return this.schedulePlugins
    return this.schedulePluginRefresh ??= this.readPlugins().then(plugins => {
      this.schedulePlugins = plugins
      this.schedulePluginsObservedAt = this.now()
      return plugins
    }).finally(() => { this.schedulePluginRefresh = undefined })
  }

  private async currentSchedulePluginCatalog(): Promise<SchedulePlugins> {
    const plugins = await this.getSchedulePlugins()
    if (this.schedulePluginRefresh) return await this.schedulePluginRefresh
    if (plugins.coverage && (this.now() - this.schedulePluginsObservedAt >= SCHEDULE_CATALOG_REFRESH_MS ||
        await plugins.coverage.configurationChanged())) return await this.getSchedulePlugins(true)
    return plugins
  }

  private async offeredScheduleDefinition(reference: ScheduleParamsMap['schedule.subscribe']['definition']) {
    const official = officialSchedulePlugins.scheduleDefinition(reference)
    if (official) return official
    const plugins = await this.currentSchedulePluginCatalog()
    return plugins.coverage?.configConfirmed === false ? undefined : plugins.registry.scheduleDefinition(reference)
  }

  private async subscriptionSource(loop: ContinuousProgressLoop): Promise<MaintenanceSourceDecision> {
    const definition = loop.subscription!.definition
    if (definition.source === 'official') {
      if (officialSchedulePlugins.scheduleDefinition(definition.reference)) {
        if (isPersonalTrajectory(definition.reference)) {
          try {
            const check = await this.timelineAccess(loop)
            await check()
          } catch {
            return { action: 'defer', reason: 'The private Main or its audience is unconfirmed. Check the original Mote. The schedule and journal are retained.' }
          }
        }
        return { action: 'continue' }
      }
    } else {
      const plugins = await this.currentSchedulePluginCatalog()
      const { coverage } = plugins
      if (coverage?.configConfirmed !== false && plugins.registry.scheduleDefinition(definition.reference))
        return { action: 'continue' }
      const origin = coverage?.sources.get(definition.reference.pluginId)
      if (coverage ? !coverage.configConfirmed || (origin ? coverage.uncertain.has(origin) : coverage.opaqueFailure) : plugins.issues.length > 0)
        return { action: 'defer', reason: 'The original Schedule plugin could not be confirmed. Check its Host catalog. The original occurrence is retained.' }
    }
    return { action: 'pause', reason: 'The original Schedule definition is unavailable. Restore its exact plugin version and resume this subscription.' }
  }

  private async readHistory(query: ScheduleHistoryQuery, context?: AgentMuxRpcCallContext): Promise<ScheduleHistoryPage> {
    if (!context?.caller && (!context?.principal || !['user', 'device'].includes(context.principal.kind)))
      throw new AgentMuxError('Schedule history requires its authorized reader.', 'CONTROL_PERMISSION_DENIED')
    const starting = this.started
    if (!starting) throw new AgentMuxError('The original schedule owner is not ready for observation.', 'CONTROL_UNAVAILABLE')
    const signal = context.signal ?? new AbortController().signal
    await awaitUntilCancelled(() => starting, signal)
    await context.assertCurrent?.()
    signal.throwIfAborted()
    const loop = this.scheduler.get(query.scheduleId)
    if (!loop || !isAgentSchedule(loop)) throw new AgentMuxError('The original schedule is unknown here.', 'UNKNOWN_SCHEDULE')
    const work = loop.moteWork
    if (work) await this.authorizeCaller(loop, context)
    else if (context?.caller) throw new AgentMuxError('Native schedule history requires its authorized user or device.', 'CONTROL_PERMISSION_DENIED')
    const { scheduleId, from, to } = query
    let result: Awaited<ReturnType<NonNullable<FutureProgressInputOwner['readHistory']>>> | undefined
    try {
      const owner = this.moteWorkOwner
      result = await awaitUntilCancelled(async () => {
        if (loop.threadMigration) return await readMigratedScheduleHistory(query, loop.threadMigration.firstThreadOccurrenceAt,
          window => context?.caller ? unconfirmedScheduleHistory(window) : this.futureInputs?.readHistory?.({ ...loop, ...loop.originalAutomationTarget }, window, context),
          window => this.moteThreads?.readHistory(window, signal, loop.lastMotePublication))
        if (loop.threadSpace) return await this.moteThreads?.readHistory(query, signal, loop.lastMotePublication)
        return work
          ? work.kind === 'internal' ? this.moteThreads?.readHistory(query, signal, loop.lastMotePublication) : owner?.readHistory(work, query, loop.lastMotePublication)
          : this.futureInputs?.readHistory?.(loop, query, context)
      }, signal)
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof AgentMuxError && error.code === 'INVALID_CONTROL_REQUEST') throw error
      // An unavailable original record owner only affects this observation.
    }
    await context.assertCurrent?.()
    signal.throwIfAborted()
    return { scheduleId, from, to, executionScope: 'connected-host',
      ...(result ?? unconfirmedScheduleHistory(query)) }
  }

  private async readScheduleList(query: Exclude<ScheduleParamsMap['schedule.list'], { self: true }>,
    caller?: AgentMuxRpcCallContext['caller'], viewer?: ContinuousProgressTarget): Promise<ScheduleResultMap['schedule.list']> {
    const { target, scope: directory, mote, cursor } = query
    const agentScope = target ? await this.automationAgents?.readScope(target) : undefined
    let moteScope: MoteScheduleScope | undefined
    if (mote) {
      const reason = 'The original Mote execution directories are unconfirmed.'
      moteScope = { status: 'unconfirmed', reason }
      try {
        const fact = await this.moteScheduleScope?.(mote)
        if (fact) moteScope = { status: 'confirmed', moteId: fact.moteId, directoryPaths: [...new Set(fact.directoryPaths)].sort() }
      } catch (error) {
        moteScope = { status: 'unconfirmed', reason: error instanceof Error ? error.message : reason }
      }
      if (caller && !await this.moteWorkOwner?.owns(mote, caller))
        throw new AgentMuxError('This caller cannot read the original Mote arrangements.', 'CONTROL_PERMISSION_DENIED')
    }
    const selectedScope = moteScope?.status === 'confirmed' ? moteScope : moteScope?.status
    const position = cursor && decodeScheduleListCursor(cursor)
    const through = position ? position.through : this.scheduler.lastSavedOrdinal()
    const original = this.scheduler.savedLoopIdAt(through)
    const scopeKey = continuousProgressRequestDigest([target, directory, mote, selectedScope, agentScope, viewer, caller?.agentSessionId, original])
    if (cursor && (!position || !original || position.scope !== scopeKey))
      throw new AgentMuxError('The schedule list scope changed. Restart the original query.', 'SCHEDULE_LIST_SCOPE_CHANGED')
    const ordinals = this.scheduler.scheduleCandidates({
      ...(target ? { target } : {}), ...(directory ? { directory } : {}),
      ...(agentScope ? { targetAgentId: agentScope.agentId } : {}),
      ...(mote ? { mote: { target: mote, ...(moteScope?.status === 'confirmed' ? {
        managedSourceId: motePresenceSourceId({ hostId: mote.expectedResource.hostId, moteId: moteScope.moteId }),
        directoryPaths: moteScope.directoryPaths
      } : {}) } } : {})
    }, position ? position.after : -1, through)
    const schedules: ContinuousProgressLoop[] = []
    const limit = scheduleListPageSize(query)
    let after = -1, bytes = 0, nextCursor: string | undefined
    const roles = new Map<string, boolean>()
    for (const { ordinal, record } of ordinals) {
      if (!matchesScheduleList(record, query, moteScope, agentScope)) continue
      if (!mote && caller && record.moteWork) {
        const key = continuousProgressRequestDigest(record.moteWork.mote)
        let owns = roles.get(key)
        if (owns === undefined) {
          owns = await this.moteWorkOwner?.owns(record.moteWork.mote, caller) === true
          roles.set(key, owns)
        }
        if (!owns) continue
      }
      const size = Buffer.byteLength(JSON.stringify(record)) + 1
      if (schedules.length === limit || schedules.length && bytes + size > SCHEDULE_LIST_PAGE_BYTES) {
        nextCursor = `${scopeKey}:${after}:${through}`
        break
      }
      schedules.push(structuredClone(record))
      bytes += size
      after = ordinal
    }
    return { executionScope: 'connected-host', schedules, ...(moteScope ? { moteScope } : {}), ...(agentScope ? { agentScope } : {}),
      ...(nextCursor ? { nextCursor } : {}) }
  }

  private async readOwnSchedules(window: ScheduleListWindow, context?: ScheduleOwnerContext): Promise<ScheduleResultMap['schedule.list']> {
    const target = context?.scheduleViewer
    if (!target) throw new AgentMuxError('Schedule self requires an authenticated Agent Session.', 'CONTROL_PERMISSION_DENIED')
    const reader = this.scheduleMainReader
    const signal = context.signal ?? new AbortController().signal
    const selected = reader?.roles.forAgent(target)
    let issue = selected ? selected.issue : 'The original Mote role reader is unavailable.'
    let mote: MotePreferencesTarget | undefined
    let list: ScheduleResultMap['schedule.list'] | undefined
    if (selected?.targets && selected.targets.size > 1)
      issue = 'This Session is the current Main of multiple Motes. Select an exact Mote.'
    else if (selected?.targets && reader) {
      const main = selected.targets.values().next().value!
      const reading = await awaitUntilCancelled(() => this.readScheduleList({ ...window, mote: main.target }, undefined, target), signal)
      // The role reader already qualified this exact Session. Recheck the same
      // role after reading so a handover cannot carry the old Main's authority.
      try {
        await awaitUntilCancelled(() => reader.assertCurrent(main, signal), signal)
        await context.assertCurrent?.()
        if (selected.isCurrent()) {
          mote = main.target
          list = reading
          issue = selected.coverageIssue()
        } else issue = 'The observed Mote role scope changed while reading. Retry to confirm it.'
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof AgentMuxError) || error.code !== 'MOTE_MAIN_CHANGED') throw error
        issue = 'The original Mote Main changed or could not be reconfirmed. Retry to confirm the current role.'
      }
    }
    if (!list) {
      list = await awaitUntilCancelled(() => this.readScheduleList({ ...window, target }, context.caller, target), signal)
      await context.assertCurrent?.()
    }
    signal.throwIfAborted()
    list.schedules.sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active') || a.nextCheckAt - b.nextCheckAt)
    return { ...list, selfScope: { target, ...(mote ? { mote } : {}), ...(issue ? { issue } : {}) } }
  }

  private async callOwned<M extends ScheduleMethod>(method: M, params: ScheduleParamsMap[M], context?: ScheduleOwnerContext, pauseReason: ContinuousProgressPauseReason = 'manual'): Promise<ScheduleResultMap[M]> {
    await this.start()
    const scope = { executionScope: 'connected-host' as const }
    if (method === 'schedule.list') {
      const query = params as ScheduleParamsMap['schedule.list']
      const { limit, cursor } = query
      const window = { ...(limit === undefined ? {} : { limit }), ...(cursor === undefined ? {} : { cursor }) }
      return await (query.self ? this.readOwnSchedules(window, context) : this.readScheduleList(query, context?.caller)) as ScheduleResultMap[M]
    }
    if (method === 'schedule.inspect') {
      const p = params as ScheduleParamsMap['schedule.inspect']
      const occurrenceEdit = p.operationId ? await this.store.readOccurrenceEdit(p.operationId) : null
      const exact = p.scheduleId ?? occurrenceEdit?.scheduleId
      const selected = exact ? this.scheduler.get(exact) : this.list().find(loop => isAgentSchedule(loop) && (loop.creationOperationId === p.operationId || loop.guidanceAdoptions?.some(value => value.operationId === p.operationId) || loop.threadMigration?.operationId === p.operationId || loop.threadPromptRevisions?.some(receipt => receipt.operationId === p.operationId) || loop.lastMutation?.operationId === p.operationId || loop.pendingCompletion?.operationId === p.operationId || loop.lastTickId === p.operationId || loop.lastInputRef && agentPromptInputId(loop.lastInputRef.inputKey) === p.operationId))
      const schedule = selected && isAgentSchedule(selected) ? selected : null
      if (schedule && (schedule.moteWork || occurrenceEdit)) await this.authorizeCaller(schedule, context)
      let input: ContinuousProgressInputReading | undefined
      // Migration keeps the direct reference for its original operation only.
      // Thread operations have independent input keys in schedule.history.
      if (schedule?.lastInputRef && (!schedule.threadMigration || p.operationId === agentPromptInputId(schedule.lastInputRef.inputKey))) {
        try { input = await awaitUntilCancelled(async () => await this.futureInputs?.inspectInput?.({ ...schedule, ...schedule.originalAutomationTarget }), context?.signal ?? new AbortController().signal) }
        catch { /* This one observation is unknown; the original schedule remains. */ }
        input ??= projectContinuousProgressInput(schedule.lastInputRef, null)
      }
      return { ...scope, schedule, ...(input ? { input } : {}), ...(schedule && occurrenceEdit ? { occurrenceEdit } : {}) } as ScheduleResultMap[M]
    }
    if (method === 'schedule.create' || method === 'schedule.subscribe') {
      const original = params as ScheduleParamsMap['schedule.create'] | ScheduleParamsMap['schedule.subscribe']
      if (original.mote) return await this.createMoteSchedule(original, context) as ScheduleResultMap[M]
      let p: ScheduleParamsMap['schedule.create'] & { target: ContinuousProgressTarget }
      let subscription: ContinuousProgressLoop['subscription']
      let privateMain: (() => Promise<void>) | undefined
      if (method === 'schedule.subscribe') {
        const request = params as ScheduleParamsMap['schedule.subscribe']
        await this.authorizeCaller(request.target!, context)
        const existing = this.scheduler.findCreation(request.operationId)
        if (existing) {
          if (!scheduleMatchesSubscription(existing, request)) throw new AgentMuxError('This operation belongs to another arrangement or definition. Inspect the original operation.', 'SCHEDULE_OPERATION_CONFLICT')
          return { ...scope, schedule: await this.finishScheduleCreation(existing.loopId, context), diskDurability: 'confirmed' } as ScheduleResultMap[M]
        }
        const definition = await this.offeredScheduleDefinition(request.definition)
        if (!definition) throw new AgentMuxError('The chosen Schedule definition version is unavailable. Read the Host catalog again. Existing arrangements and Agents are retained.', 'SCHEDULE_DEFINITION_UNAVAILABLE')
        this.assertSubscribableDefinition(definition.entry)
        if (isPersonalTrajectory(definition.entry.reference)) {
          privateMain = await this.timelineAccess(request.target!, context)
        }
        subscription = { definition: definition.entry, requestDigest: continuousProgressRequestDigest(request) }
        p = { target: request.target!, operationId: request.operationId, ...optionalInputEpoch(request.inputEpoch),
          prompt: definition.prompt, ...(request.timing ?? definition.entry.defaultTiming) }
      } else {
        p = params as typeof p
      }
      if (p.checkIn && (context?.caller || !context?.principal || !['user','device'].includes(context.principal.kind))) throw new AgentMuxError('Quiet follow-up requires explicit opt-in from the authenticated user or device. Existing arrangements and manual input remain available.', 'SCHEDULE_CHECK_IN_OPT_IN_REQUIRED')
      if (p.managedSource && context?.caller) throw new AgentMuxError('Standing maintenance requires the original person/device configuration owner.', 'CONTROL_PERMISSION_DENIED')
      const existing = this.scheduler.findCreation(p.operationId)
      if (method === 'schedule.create' && (!existing?.moteWork || !context?.moteWork)) await this.authorizeCaller(p.target, context)
      if (existing) {
        if (existing.subscription || !scheduleMatchesCreation(existing, p) || !existing.threadMigration && !isDeepStrictEqual(existing.moteWork, context?.moteWork)) throw new AgentMuxError('Schedule operation was reused with conflicting target or content. Inspect the original operation.', 'SCHEDULE_OPERATION_CONFLICT')
        return { ...scope, schedule: await this.finishScheduleCreation(existing.loopId, context), diskDurability: 'confirmed' } as ScheduleResultMap[M]
      }
      if (p.managedSource && this.listManaged(p.managedSource.sourceId).some(loop => loop.status !== 'stopped' && loop.managedSource?.sourceId === p.managedSource!.sourceId)) throw new AgentMuxError('The original managed source already has an arrangement. Inspect that original schedule.', 'SCHEDULE_MANAGED_EXISTS')
      if (!this.futureInputs) throw new AgentMuxError('The connected Host cannot save future-message admission. The Agent and manual input remain available.', 'SCHEDULE_INPUT_OWNER_UNAVAILABLE')
      if (p.checkIn && this.list().some(loop => loop.checkIn && loop.status !== 'stopped' && ['hostId','agentSessionId','providerId','workspacePath'].every(key => loop[key as keyof ContinuousProgressTarget] === p.target[key as keyof ContinuousProgressTarget]))) throw new AgentMuxError('This Agent already has a saved quiet follow-up. Inspect, pause or cancel that original arrangement.', 'SCHEDULE_CHECK_IN_EXISTS')
      const nextDue = p.calendar ? nextCalendarOccurrence(p.calendar, this.now()) : this.now() + (p.afterMs ?? p.everyMs!)
      if (nextDue !== null && !isAutomationTime(nextDue)) throw new AgentMuxError('The requested delay exceeds the safe absolute schedule clock. Choose a representable delay; the Agent and manual input remain available.', 'SCHEDULE_NO_FUTURE_OCCURRENCE')
      if (nextDue === null) throw new AgentMuxError('This one-time civil occurrence is past or falls in a skipped DST gap. Choose a valid future time.', 'SCHEDULE_NO_FUTURE_OCCURRENCE')
      // The personal ledger needs its original Main's grants. A Thread is a different reader.
      const threadSpace = privateMain || p.managedSource || p.checkIn || context?.moteWork || p.target.hostId !== 'local'
        ? undefined : await this.resolveThreadSpace?.(p.target)
      if (threadSpace) await this.moteThreads?.resource({ kind: 'workspace', thread: 'reuse', space: threadSpace })
      const binding = threadSpace ? await this.bindAutomationTarget(p.target) : undefined
      if (threadSpace) {
        if (binding) assertScheduleInputEpoch(p.inputEpoch, binding.inputEpoch)
        await this.authorizeCaller({ ...p.target, ...(binding ? { targetAgentId: binding.agentId } : {}) }, context)
      }
      context?.signal?.throwIfAborted()
      await context?.assertCurrent?.()
      context?.signal?.throwIfAborted()
      await privateMain?.()
      const loop = this.scheduler.createSchedule({ ...p.target, ...(threadSpace ? { threadSpace } : {}), ...(binding ? { targetAgentId: binding.agentId } : {}),
        ...optionalInputEpoch(p.inputEpoch), prompt: p.prompt, ...(p.displayTitle !== undefined && { displayTitle: p.displayTitle }),
        nextDue, operationId: p.operationId, creationRequestDigest: continuousProgressRequestDigest(p),
        ...(context?.scheduleCreator ? { createdByAgent: context.scheduleCreator } : {}), ...(subscription ? { subscription } : {}),
        ...(context?.moteWork ? { moteWork: context.moteWork } : {}),
        ...(p.managedSource && context?.managedScheduleNote ? { managedScheduleNote: context.managedScheduleNote } : {}),
        ...(p.managedSource ? { managedSource: p.managedSource } : {}),
        ...(p.calendar ? { calendar: p.calendar, ...(p.checkIn ? { checkIn: p.checkIn } : {}) } : p.afterMs !== undefined ? { afterMs: p.afterMs } : { everyMs: p.everyMs! }) })
      if (loop.moteWork || loop.threadSpace) return { ...scope, schedule: await this.confirmScheduleSnapshot(loop.loopId), diskDurability: 'confirmed' } as ScheduleResultMap[M]
      this.pauseWithReason(loop.loopId, 'preparation')
      return { ...scope, schedule: await this.finishScheduleCreation(loop.loopId, context), diskDurability: 'confirmed' } as ScheduleResultMap[M]
    }
    if (method === 'schedule.occurrence.edit') {
      const occurrenceEdit = params as ScheduleOccurrenceEdit
      const schedule = await this.serialize('occurrence-operation:' + occurrenceEdit.operationId, () => this.editOccurrence(occurrenceEdit, context))
      return { ...scope, schedule, occurrenceEdit, diskDurability: 'confirmed' } as ScheduleResultMap[M]
    }
    if (method === 'schedule.migrate') {
      const schedule = await this.migrateToThread(params as ScheduleParamsMap['schedule.migrate'], context)
      return { ...scope, schedule, diskDurability: 'confirmed' } as ScheduleResultMap[M]
    }
    if (method === 'schedule.update') {
      const p = params as ScheduleParamsMap['schedule.update']
      const digest = continuousProgressRequestDigest(p)
      const before = this.require(p.scheduleId)
      if (before.managedSource && context?.caller) throw new AgentMuxError('Only the original standing configuration owner can edit this managed arrangement.', 'CONTROL_PERMISSION_DENIED')
      await this.authorizeCaller(before, context)
      const loop = this.require(p.scheduleId)
      if (p.everyMs === undefined || loop.everyMs === undefined || loop.status === 'stopped') throw new AgentMuxError('Only the original retained repeating arrangement can change interval.', 'SCHEDULE_CANCELLED')
      if (loop.threadMigration?.operationId === p.operationId ||
          loop.threadPromptRevisions?.some(change => change.operationId === p.operationId) ||
          loop.guidanceAdoptions?.some(change => change.operationId === p.operationId))
        throw new AgentMuxError('This operation already belongs to an original definition revision.', 'SCHEDULE_OPERATION_CONFLICT')
      if (loop.lastMutation?.operationId === p.operationId) {
        if (loop.lastMutation.action !== 'update' || loop.lastMutation.requestDigest !== digest) throw new AgentMuxError('The interval operation changed content.', 'SCHEDULE_OPERATION_CONFLICT')
      } else {
        if (loop.revision !== p.expectedRevision) throw new AgentMuxError('The original schedule revision changed.', 'SCHEDULE_REVISION_CONFLICT')
        this.patch(loop.loopId, { ...scheduleIntervalChange(loop, p.everyMs, this.now()), revision: p.expectedRevision + 1,
          lastMutation: { operationId: p.operationId, action: 'update', expectedRevision: p.expectedRevision, requestDigest: digest } })
      }
      const schedule = await this.confirmScheduleSnapshot(loop.loopId)
      for (const listener of this.listeners) listener(this.require(loop.loopId))
      return { ...scope, schedule, diskDurability: 'confirmed' } as ScheduleResultMap[M]
    }
    const p = params as ScheduleParamsMap['schedule.pause'], action = method.slice('schedule.'.length) as 'pause' | 'resume' | 'cancel'
    let loop = this.require(p.scheduleId)
    if (loop.managedSource && context?.caller) throw new AgentMuxError('Only the original standing configuration owner can control this managed arrangement.', 'CONTROL_PERMISSION_DENIED')
    if (!isAgentSchedule(loop)) throw new AgentMuxError('This public operation requires a saved schedule.', 'UNKNOWN_SCHEDULE')
    await this.authorizeCaller(loop, context)
    loop = this.require(p.scheduleId)
    if (loop.threadMigration?.operationId === p.operationId ||
        loop.threadPromptRevisions?.some(change => change.operationId === p.operationId) ||
        loop.guidanceAdoptions?.some(change => change.operationId === p.operationId))
      throw new AgentMuxError('This operation already belongs to an original definition revision.', 'SCHEDULE_OPERATION_CONFLICT')
    if (context?.batch) {
      await this.assertBatchTarget(loop)
      await context.assertCurrent?.()
      context.signal?.throwIfAborted()
      loop = this.require(p.scheduleId)
      context.batch.check(loop)
    }
    const original = loop.lastMutation
    if (loop.lastMutation?.operationId === p.operationId) {
      if (loop.lastMutation.action !== action || loop.lastMutation.expectedRevision !== p.expectedRevision) throw new AgentMuxError('Schedule mutation operation conflicts with the original action.', 'SCHEDULE_OPERATION_CONFLICT')
    } else {
      if ((loop.revision ?? 0) !== p.expectedRevision) throw new AgentMuxError('Schedule revision changed. Inspect the original arrangement before editing.', 'SCHEDULE_REVISION_CONFLICT')
    }
    if (loop.status === 'stopped' && action !== 'cancel') throw new AgentMuxError('An ended arrangement cannot pause or resume. Inspect the original arrangement; save a new one explicitly for new work.', 'SCHEDULE_CANCELLED')
    if (original?.operationId === p.operationId && original.action !== 'update' && original.phase === 'settled') {
      const expectedStatus = action === 'resume' ? 'active' : action === 'pause' ? 'paused' : 'stopped'
      if (loop.status !== expectedStatus) throw new AgentMuxError('The original action already finished and the schedule has since changed. Inspect its current state.', 'SCHEDULE_REVISION_CONFLICT')
      return { ...scope, schedule: await this.confirmScheduleSnapshot(loop.loopId), diskDurability: 'confirmed' } as ScheduleResultMap[M]
    }
    const mutation = { operationId: p.operationId, action, expectedRevision: p.expectedRevision } as const
    this.patch(loop.loopId, { revision: p.expectedRevision + 1, lastMutation: { ...mutation, phase: 'prepared' } })
    if (action === 'resume') await this.resume(loop.loopId, context, context?.batch ? loop : undefined)
    else if (action === 'pause') await this.pause(loop.loopId, schedulePauseDecision(pauseReason), context, undefined, pauseReason)
    else await this.stopLoop(loop.loopId, context)
    this.patch(loop.loopId, { lastMutation: { ...mutation, phase: 'settled' } })
    const settled = this.require(loop.loopId)
    try { await this.saveRecords([settled], context?.batch) }
    catch (error) {
      this.patch(loop.loopId, { lastMutation: { ...mutation, phase: 'prepared' } })
      throw error
    }
    return { ...scope, schedule: settled, diskDurability: 'confirmed' } as ScheduleResultMap[M]
  }
  subscribe(listener: (loop: ContinuousProgressLoop) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private async updateSchedulePrompt(request: SchedulePromptUpdate, target: SchedulePromptTarget,
    context?: ScheduleOwnerContext): Promise<ScheduleResultMap['schedule.update']> {
    const principal = context?.principal
    if (context?.caller || !principal || principal.kind !== 'user' && principal.kind !== 'device')
      throw new AgentMuxError('Editing the original schedule prompt requires an authenticated user or device at its Host.', 'CONTROL_PERMISSION_DENIED')
    const actor: ContinuousProgressGuidanceAdoption['actor'] = { kind: principal.kind, id: principal.id }
    const { scheduleId, expectedRevision, operationId, prompt } = request
    const requestDigest = continuousProgressRequestDigest(request)
    const loop = this.require(scheduleId)
    const receipt = (schedule: ContinuousProgressLoop): ScheduleResultMap['schedule.update'] =>
      ({ executionScope: 'connected-host', schedule, diskDurability: 'confirmed' })
    // A confirmed edit is still the same operation after migration, cancellation or expiry.
    const original = loop.threadPromptRevisions?.find(edit => edit.operationId === operationId)
      ?? loop.guidanceAdoptions?.find(edit => edit.operationId === operationId)
    if (original) {
      if (original.requestDigest !== requestDigest || !isDeepStrictEqual(original.actor, actor))
        throw new AgentMuxError('The original schedule prompt operation changed.', 'SCHEDULE_OPERATION_CONFLICT')
      if (!('state' in original) || original.state === 'adopted') {
        context?.signal?.throwIfAborted()
        await context?.assertCurrent?.()
        return receipt(this.require(scheduleId))
      }
      if (loop.threadSpace || loop.moteWork)
        throw new AgentMuxError('The original direct edit was not published before migration.', 'SCHEDULE_OPERATION_CONFLICT')
    }
    if (loop.threadSpace || loop.moteWork?.kind === 'internal')
      return receipt(await this.updateThreadPrompt(request, target, requestDigest, actor, context))

    const qualify = async (current: ContinuousProgressLoop) => {
      if (current.managedSource || current.subscription || current.moteWork || current.threadSpace || !current.futureIntentId || !current.creationOperationId ||
          current.checkIn || !isAgentSchedule(current) || current.status === 'stopped')
        throw new AgentMuxError('Prompt updates require an existing plain direct arrangement.', 'SCHEDULE_PROMPT_UPDATE_UNAVAILABLE')
    }
    await qualify(loop)
    const saved = await this.adoptDefinition({ loopId: scheduleId, expectedRevision,
      expectedDefinition: { intentId: loop.futureIntentId!, operationId: loop.currentDefinition?.operationId ?? loop.creationOperationId! },
      operationId, requestDigest, actor, guidanceRevision: requestDigest, prompt, request: target }, qualify, context)
    if (saved.state !== 'adopted')
      throw new AgentMuxError(saved.issue ?? 'The original prompt update is still preparing. Inspect the same operation.', 'SCHEDULE_PROMPT_UPDATE_UNCONFIRMED')
    return receipt(this.require(scheduleId))
  }
  private async updateThreadPrompt(request: SchedulePromptUpdate, target: SchedulePromptTarget, requestDigest: string,
    actor: { kind: 'user' | 'device'; id: string }, context?: ScheduleOwnerContext): Promise<ContinuousProgressLoop> {
    const { scheduleId, expectedRevision, operationId, prompt } = request
    this.adoptingDefinitions.add(scheduleId)
    try {
      await this.checks.get(scheduleId)
      context?.signal?.throwIfAborted()
      await context?.assertCurrent?.()
      const loop = this.require(scheduleId)
      const writing = this.unconfirmedArrangementWrites.get(scheduleId)
      if (writing?.kind === 'thread') {
        const pending = writing.candidate.threadPromptRevisions?.find(edit => edit.operationId === operationId)
        if (pending?.requestDigest !== requestDigest || !isDeepStrictEqual(pending.actor, actor))
          throw new AgentMuxError('The original Thread edit is unconfirmed. Retry that same request.', 'SCHEDULE_OPERATION_CONFLICT')
        return await this.commitThreadChange(writing.candidate, operationId)
      }
      if (loop.status === 'stopped' || loop.subscription || loop.revision !== expectedRevision)
        throw new AgentMuxError('The original ordinary Thread arrangement or revision changed.', 'SCHEDULE_REVISION_CONFLICT')
      if ([loop.creationOperationId, loop.threadMigration?.operationId, loop.lastMutation?.operationId, loop.pendingCompletion?.operationId].includes(operationId))
        throw new AgentMuxError('The operation is already recorded for this schedule.', 'SCHEDULE_OPERATION_CONFLICT')
      const pending = loop.pendingCompletion
      const recordedAt = this.now()
      const selection = schedulePromptSelection(loop, target, recordedAt)
      return await this.commitThreadChange({ ...loop, revision: expectedRevision + 1,
        threadPromptRevisions: [...(loop.threadPromptRevisions ?? []), { operationId, expectedRevision, requestDigest, actor, prompt, selection, recordedAt }],
        ...(pending && pending.prompt === undefined ? { pendingCompletion: { ...pending, prompt: scheduleDefinitionPrompt(loop) } } : {}) }, operationId)
    } finally { this.adoptingDefinitions.delete(scheduleId) }
  }

  private async migrateToThread(request: ScheduleParamsMap['schedule.migrate'], context?: ScheduleOwnerContext): Promise<ContinuousProgressLoop> {
    const { scheduleId, expectedRevision, operationId, mote, space, prompt } = request
    const threads = this.moteThreads
    const work: InternalScheduleThread = mote ? { kind: 'internal', mote, thread: 'reuse' }
      : { kind: 'workspace', space: space!, thread: 'reuse' }
    const assertAuthority = async () => {
      context?.signal?.throwIfAborted()
      await context?.assertCurrent?.()
      if (context?.caller) {
        if (mote && await this.moteWorkOwner?.owns(mote, context.caller)) return { kind: 'agent' as const, id: context.caller.agentSessionId }
      } else if (context?.principal?.kind === 'user' || context?.principal?.kind === 'device') {
        return { kind: context.principal.kind, id: context.principal.id }
      }
      throw new AgentMuxError('Migration requires the original Mote Main or an authenticated user or device.', 'CONTROL_PERMISSION_DENIED')
    }
    const actor = await assertAuthority()
    const digest = continuousProgressRequestDigest(request)
    const original = this.require(scheduleId)
    const writing = this.unconfirmedArrangementWrites.get(scheduleId)
    const unconfirmed = writing?.kind === 'thread' ? writing : undefined
    const migration = (unconfirmed?.candidate ?? original).threadMigration
    if (migration) {
      if (migration.operationId !== operationId || migration.requestDigest !== digest || !isDeepStrictEqual(migration.actor, actor))
        throw new AgentMuxError('The original arrangement has another migration receipt.', 'SCHEDULE_OPERATION_CONFLICT')
      if (unconfirmed) return await this.commitThreadChange(unconfirmed.candidate, operationId)
      return await this.confirmScheduleSnapshot(scheduleId)
    }
    if (original.moteWork || original.managedSource || original.subscription || original.checkIn || !original.futureIntentId)
      throw new AgentMuxError('The original configuration owns this arrangement. Inspect its exact source.', 'SCHEDULE_MIGRATION_TARGET_UNAVAILABLE')
    if (original.revision !== expectedRevision)
      throw new AgentMuxError('The original schedule revision changed. Read it before migrating.', 'SCHEDULE_REVISION_CONFLICT')
    if (!threads) throw new AgentMuxError('The original Mote Thread owner is unavailable.', 'CONTROL_UNAVAILABLE')
    if (original.creationOperationId === operationId || original.lastMutation?.operationId === operationId ||
        original.guidanceAdoptions?.some(receipt => receipt.operationId === operationId) || original.lastInputRef?.inputKey.submissionId === operationId)
      throw new AgentMuxError('The operation already belongs to the original schedule history.', 'SCHEDULE_OPERATION_CONFLICT')
    this.adoptingDefinitions.add(scheduleId)
    try {
      if (!this.activeDeliveries.get(scheduleId)?.inputStarted) this.cancelDelivery(scheduleId)
      await this.checks.get(scheduleId)
      const resource = await threads.resource(work)
      await assertAuthority()
      const current = this.require(scheduleId)
      if (current.hostId !== (mote ?? space!).expectedResource.hostId || current.workspacePath !== resource.path)
        throw new AgentMuxError('The confirmed Thread destination differs from the original execution resource.', 'SCHEDULE_MIGRATION_TARGET_UNAVAILABLE')
      if (current.revision !== expectedRevision || current.threadMigration)
        throw new AgentMuxError('The original schedule changed during preparation.', 'SCHEDULE_REVISION_CONFLICT')
      if (current.pendingCompletion || current.lastOutcome === 'unknown' || current.lastMutation?.action !== 'update' && current.lastMutation?.phase === 'prepared' ||
          current.guidanceAdoptions?.some(receipt => receipt.publishedAt !== undefined && receipt.state !== 'adopted'))
        throw new AgentMuxError('The original claim or definition is unconfirmed. Reconcile its existing receipt before migration.', 'SCHEDULE_MIGRATION_INPUT_UNCONFIRMED')
      const recordedAt = this.now()
      const originalInputEnd = Math.max(current.lastOccurrenceAt ?? -1, current.lastInputRef?.futureIntent.occurrenceAt ?? -1) + 1
      const firstThreadOccurrenceAt = current.status === 'stopped'
        ? Math.max(current.nextCheckAt, originalInputEnd)
        : Math.min(current.nextCheckAt, Math.max(recordedAt, originalInputEnd))
      if (originalInputEnd > firstThreadOccurrenceAt)
        throw new AgentMuxError('A retained input overlaps this first Thread occurrence. Inspect its original receipt.', 'SCHEDULE_MIGRATION_INPUT_UNCONFIRMED')
      const candidate: ContinuousProgressLoop = { ...current, ...(work.kind === 'internal' ? { moteWork: work } : { threadSpace: work.space }), revision: expectedRevision + 1,
        threadMigration: { operationId, expectedRevision, requestDigest: digest, firstThreadOccurrenceAt,
          recordedAt, actor, ...(prompt === undefined ? {} : { prompt }) } }
      return await this.commitThreadChange(candidate, operationId)
    } finally { this.adoptingDefinitions.delete(scheduleId) }
  }

  private async commitThreadChange(candidate: ContinuousProgressLoop, operationId: string): Promise<ContinuousProgressLoop> {
    const { loopId } = candidate
    parseScheduleRecord(candidate)
    this.unconfirmedArrangementWrites.set(loopId, { kind: 'thread', candidate, operationId })
    try { await this.saveRecords([candidate]) }
    catch (error) {
      this.patch(loopId, { lastDecision: 'Schedule Thread write unconfirmed. Retry original operation ' + operationId + '. ' + String(error) })
      for (const listener of this.listeners) listener(this.require(loopId))
      throw error
    }
    this.scheduler.replace(loopId, candidate)
    this.unconfirmedArrangementWrites.delete(loopId)
    for (const listener of this.listeners) listener(candidate)
    return candidate
  }

  private async createMoteSchedule(request: ScheduleParamsMap['schedule.create'] | ScheduleParamsMap['schedule.subscribe'],
    context?: ScheduleOwnerContext): Promise<ScheduleResultMap['schedule.create']> {
    const route = request.mote!
    const work: MoteInternalSchedule = { kind: 'internal', mote: route.target, thread: route.thread ?? 'reuse' }
    if (!context?.caller && (!context?.principal || !['user', 'device'].includes(context.principal.kind)))
      throw new AgentMuxError('Scheduling for a Mote requires its original authorized person or Main.', 'CONTROL_PERMISSION_DENIED')
    const assertMain = async () => {
      if (context?.caller && !await this.moteWorkOwner?.owns(work.mote, context.caller))
        throw new AgentMuxError('Only the authenticated Main can schedule work for this Mote.', 'CONTROL_PERMISSION_DENIED')
    }
    const existing = this.scheduler.findCreation(request.operationId)
    const scope = { executionScope: 'connected-host' as const, diskDurability: 'confirmed' as const }
    if (existing) {
      const creator = existing.createdByAgent
      const originalCreator = context?.caller && creator?.agentSessionId === context.caller.agentSessionId &&
        isDeepStrictEqual(creator, context.scheduleCreator)
      if (!originalCreator) await assertMain()
      const same = 'definition' in request ? scheduleMatchesSubscription(existing, request) : !existing.subscription && scheduleMatchesCreation(existing, request)
      if (!same) throw new AgentMuxError('The original operation belongs to another arrangement.', 'SCHEDULE_OPERATION_CONFLICT')
      return { ...scope, schedule: await this.confirmScheduleSnapshot(existing.loopId) }
    }
    await assertMain()
    if ('definition' in request && isPersonalTrajectory(request.definition))
      throw new AgentMuxError('Subscribe the current private Main directly. A Thread cannot read its personal context.', 'CONTROL_PERMISSION_DENIED')
    const owner = this.moteThreads
    if (!owner) throw new AgentMuxError('The original Mote Thread owner is unavailable.', 'CONTROL_UNAVAILABLE')
    const resource = await owner.resource(work)
    let prompt: string, timing: AgentScheduleTiming
    let subscription: ContinuousProgressLoop['subscription']
    if ('definition' in request) {
      const definition = await this.offeredScheduleDefinition(request.definition)
      if (!definition) throw new AgentMuxError('The chosen Schedule definition version is unavailable.', 'SCHEDULE_DEFINITION_UNAVAILABLE')
      this.assertSubscribableDefinition(definition.entry)
      prompt = definition.prompt
      timing = request.timing ?? definition.entry.defaultTiming
      subscription = { definition: definition.entry, requestDigest: scheduleRequestDigest(request) }
    } else {
      prompt = request.prompt
      const { calendar, afterMs, everyMs } = request
      timing = parseAgentScheduleTiming({ calendar, afterMs, everyMs })
    }
    const now = this.now()
    const nextDue = timing.calendar ? nextCalendarOccurrence(timing.calendar, now) : now + (timing.afterMs ?? timing.everyMs!)
    if (nextDue === null || !isAutomationTime(nextDue))
      throw new AgentMuxError('Choose a representable future occurrence.', 'SCHEDULE_NO_FUTURE_OCCURRENCE')
    const commit = async () => {
      context?.signal?.throwIfAborted()
      await assertMain()
      assertScheduleInputEpoch(request.inputEpoch, await owner.readInputEpoch())
      await context?.assertCurrent?.()
      context?.signal?.throwIfAborted()
      return this.scheduler.createSchedule({ hostId: work.mote.expectedResource.hostId, workspacePath: resource.path,
        agentSessionId: '', providerId: '', moteWork: work, prompt, nextDue, operationId: request.operationId, ...optionalInputEpoch(request.inputEpoch),
        ...('displayTitle' in request && { displayTitle: request.displayTitle }),
        creationRequestDigest: scheduleRequestDigest(request), ...timing,
        ...(context?.scheduleCreator ? { createdByAgent: context.scheduleCreator } : {}),
        ...(subscription ? { subscription } : {}) })
    }
    const saved = context?.caller ? await this.moteWorkOwner!.withRole(work.mote, commit) : await commit()
    return { ...scope, schedule: await this.confirmScheduleSnapshot(saved.loopId) }
  }

  private async authorizeCaller(target: ContinuousProgressTarget & Pick<ContinuousProgressLoop, 'moteWork' | 'targetAgentId'>, context?: AgentMuxRpcCallContext): Promise<void> {
    if (!context?.caller) return
    if (target.moteWork) {
      if (await this.moteWorkOwner?.owns(target.moteWork.mote, context.caller)) return
      throw new AgentMuxError('Only the coordinating Mote Main can access this assignment arrangement.', 'CONTROL_PERMISSION_DENIED')
    }
    if (!this.futureInputs?.authorizeFutureIntent) throw new AgentMuxError('The original target authorization owner is unavailable; the arrangement and manual Agent input are retained.', 'SCHEDULE_INPUT_OWNER_UNAVAILABLE')
    if (target.targetAgentId === undefined) return await this.futureInputs.authorizeFutureIntent(target, context)
    const current = await this.currentAutomationExecution(target, target.targetAgentId)
    if (context.caller.agentSessionId !== current.target.agentSessionId &&
      (await this.automationAgents?.readIdentity(context.caller.agentSessionId))?.agentId === current.agentId)
      throw new AgentMuxError('A predecessor Session cannot manage the Agent’s current Automation.', 'CONTROL_PERMISSION_DENIED')
    await this.futureInputs.authorizeFutureIntent(current.target, context)
  }
  private async editOccurrence(edit: ScheduleOccurrenceEdit, context?: ScheduleOwnerContext): Promise<ContinuousProgressLoop> {
    const { scheduleId, originalAt, change, expectedRevision, operationId } = edit
    await this.authorizeCaller(this.require(scheduleId), context)
    const original = await this.store.readOccurrenceEdit(operationId)
    context?.signal?.throwIfAborted()
    await context?.assertCurrent?.()
    const loop = this.require(scheduleId)
    if (original) {
      if (!scheduleMatchesOccurrenceEdit(original, edit))
        throw new AgentMuxError('This operation ID already identifies another occurrence change.', 'SCHEDULE_OCCURRENCE_OPERATION_CONFLICT')
      return await this.confirmScheduleSnapshot(scheduleId)
    }
    if ([...this.pendingOccurrenceEdits.values()].some(value => value.operationId === operationId && value.scheduleId !== scheduleId))
      throw new AgentMuxError('This operation ID already identifies another occurrence change.', 'SCHEDULE_OCCURRENCE_OPERATION_CONFLICT')
    const pending = this.pendingOccurrenceEdits.get(scheduleId)
    if (pending) {
      if (scheduleMatchesOccurrenceEdit(pending, edit)) return await this.confirmScheduleSnapshot(scheduleId)
      throw new AgentMuxError('An occurrence change is unconfirmed. Check or retry its original operation.', 'SCHEDULE_OCCURRENCE_PENDING')
    }
    if (loop.revision !== expectedRevision)
      throw new AgentMuxError('The original edit was not applied. Read the current arrangement and submit again.', 'SCHEDULE_REVISION_CONFLICT')
    if (!supportsScheduleOccurrenceOverrides(loop) || loop.status === 'stopped')
      throw new AgentMuxError('Only a retained repeating arrangement with editable timing supports single occurrence changes.', 'SCHEDULE_OCCURRENCE_UNAVAILABLE')

    const entries = loop.occurrenceOverrides?.entries ?? []
    const existing = entries.find(value => value.originalAt === originalAt)
    const effective = existing?.at ?? originalAt
    const now = Math.max(this.now(), loop.lastOccurrenceAt ?? -Infinity)
    if ((!existing && !isRegularScheduleOccurrence(loop, originalAt)) || effective <= now ||
        (loop.pendingCompletion && effective === loop.nextCheckAt))
      throw new AgentMuxError('Choose a future occurrence which has not entered preparation.', 'SCHEDULE_OCCURRENCE_UNAVAILABLE')
    if (change.kind === 'restore' && (!existing || existing.at === originalAt))
      throw new AgentMuxError('This occurrence already follows its original rule.', 'SCHEDULE_OCCURRENCE_UNAVAILABLE')
    if (scheduleOccurrenceTimeReserved(loop, originalAt, originalAt) ||
        change.kind === 'move' && (change.at <= now || isRegularScheduleOccurrence(loop, change.at) ||
          scheduleOccurrenceTimeReserved(loop, originalAt, change.at)))
      throw new AgentMuxError('Choose a future time that is free in this arrangement.', 'SCHEDULE_OCCURRENCE_CONFLICT')
    if (change.kind === 'restore' && originalAt <= now)
      throw new AgentMuxError('The original time has passed. Choose another future time.', 'SCHEDULE_OCCURRENCE_UNAVAILABLE')

    const retained = entries.filter(value => value.originalAt !== originalAt)
    if (change.kind !== 'restore') retained.push({ originalAt, at: change.kind === 'move' ? change.at : null })
    else if (!isRegularScheduleOccurrence(loop, originalAt)) retained.push({ originalAt, at: originalAt })
    const edited: ContinuousProgressLoop = {
      ...loop, revision: expectedRevision + 1,
      occurrenceOverrides: {
        anchorAt: loop.occurrenceOverrides?.anchorAt ?? loop.nextCheckAt,
        entries: retained
      }
    }
    if (!loop.pendingCompletion) {
      const next = editedScheduleOccurrence(edited, Math.max(Math.min(loop.nextCheckAt, now), (loop.lastOccurrenceAt ?? -Infinity) + 1), 1)
      if (next === null) throw new AgentMuxError('The next time could not be calculated. The saved arrangement is retained.', 'SCHEDULE_NO_FUTURE_OCCURRENCE')
      edited.nextCheckAt = next
    }
    parseScheduleRecord(edited)
    this.pendingOccurrenceEdits.set(scheduleId, edit)
    this.scheduler.replace(scheduleId, edited)
    await this.saveRecords([edited])
    for (const listener of this.listeners) listener(this.require(scheduleId))
    return edited
  }

  private async confirmScheduleSnapshot(loopId: string): Promise<ContinuousProgressLoop> {
    const snapshot = this.require(loopId)
    await this.saveRecords([snapshot])
    return snapshot
  }
  private async finishScheduleCreation(loopId: string, context?: ScheduleOwnerContext): Promise<ContinuousProgressLoop> {
    const preparing = () => {
      const loop = this.require(loopId)
      return loop.status === 'paused' && loop.pause?.reason === 'preparation' && !loop.lastMutation && !loop.lastTickId ? loop : undefined
    }
    // A confirmed create only confirms a Host snapshot, even after later explicit controls.
    if (!preparing()) return await this.confirmScheduleSnapshot(loopId)
    // A restarted Host may have retained only the preparation, before Core was called.
    await this.saveLoop(loopId)
    const original = preparing()
    if (!original) return await this.confirmScheduleSnapshot(loopId)
    if (!this.futureInputs) throw new AgentMuxError('Future-message admission durability is unconfirmed. Inspect the original schedule.', 'SCHEDULE_INPUT_OWNER_UNAVAILABLE')
    let activated: ContinuousProgressLoop | undefined
    let confirmed: ContinuousProgressLoop
    try {
      try { await this.saveFutureIntent(original, true, context) }
      finally {
        const explicitlyPaused = () => {
          const loop = this.require(loopId)
          return loop.status === 'paused' && loop.lastMutation ? loop : undefined
        }
        if (explicitlyPaused()) await this.serialize(loopId, async () => {
          const paused = explicitlyPaused()
          if (paused) await this.saveFutureIntent(paused, false, context)
        })
      }
      const prepared = preparing()
      if (prepared) {
        const { lastOutcome: _, lastDecision: __, pause: ___, ...schedule } = prepared
        activated = { ...schedule, status: 'active' }
        this.scheduler.replace(loopId, activated)
      }
      confirmed = await this.confirmScheduleSnapshot(loopId)
    } catch (error) {
      if (preparing() || activated && isDeepStrictEqual(this.require(loopId), activated)) {
        this.scheduler.replace(loopId, { ...original, lastOutcome: 'unknown', lastDecision: 'The original future-message preparation is unconfirmed. Inspect the same operation. ' + String(error) })
        await this.saveLoop(loopId)
        await this.serialize(loopId, async () => {
          const prepared = preparing()
          if (prepared) await this.saveFutureIntent(prepared, false, context)
        })
      }
      throw error
    }
    if (activated) for (const listener of this.listeners) listener(this.require(loopId))
    return confirmed
  }
  private async saveFutureIntent(loop: ContinuousProgressLoop, active: boolean, context?: AgentMuxRpcCallContext): Promise<void> {
    if (loop.moteWork || loop.threadSpace) return
    const current = this.require(loop.loopId), activating = active && current.status !== 'stopped'
    try {
      for (const intent of liveScheduleIntents(current, this.now())) {
        if (activating && this.require(loop.loopId).status === 'stopped') break
        await this.futureInputs?.saveFutureIntent(intent, activating, context)
      }
    } finally {
      const latest = this.require(loop.loopId)
      // Terminal cancellation can supersede an activation while its Core save is still running.
      if (activating && latest.status === 'stopped')
        for (const intent of liveScheduleIntents(latest, this.now())) await this.futureInputs?.saveFutureIntent(intent, false, context)
    }
  }
  async callProgress<M extends import('@agentmux/core').AgentProgressMethod>(method: M, input: import('@agentmux/core').AgentProgressParams[M], context: AgentMuxRpcCallContext & BatchContext): Promise<import('@agentmux/core').AgentProgressResults[M]> {
    const target = input.target
    const canCreate = !context.caller && context.principal && ['user','device'].includes(context.principal.kind)
    const activationAuthority = () => {
      if (!canCreate)
        throw new AgentMuxError('Continuous progress activation requires the original person or device arrangement. Agent message authority does not authorize Host automatic input or task-source scripts; reading, cancellation and normal Agent messages remain available.', 'CONTROL_PERMISSION_DENIED')
    }
    if (method === 'agent.progress.create' || method === 'agent.progress.update' || method === 'agent.progress.action' && 'action' in input && (input.action === 'resume' || input.action === 'check')) activationAuthority()
    const access = async () => {
      await this.start(); await this.authorizeCaller(target, context)
      const creationReceipt = (loop: ContinuousProgressLoop, operationId: string) =>
        canCreate && loop.creationRequestDigest && isOriginalProgressCreation(loop, target, operationId)
          ? { target, operationId, requestDigest: loop.creationRequestDigest } : undefined
      // If only live Agent lookup fails, an authorized original request can still confirm its creation.
      // The failure must never qualify current controls, including after an earlier successful observation.
      let unavailable: { error: unknown } | undefined
      const batchAgentId = context.batch && 'expectedLoop' in input ? input.expectedLoop.targetAgentId : undefined
      const readScope = async (expectedAgentId?: string) => {
        try {
          const current = await this.automationAgents?.readScope(target, batchAgentId)
          if (expectedAgentId && current?.agentId !== expectedAgentId)
            throw new AgentMuxError('This Session no longer represents the Agent whose progress is being changed.', 'AGENT_IDENTITY_UNCONFIRMED')
          return current
        } catch (error) {
          if (!canCreate || !input.operationId || method !== 'agent.progress.list' && method !== 'agent.progress.create') throw error
          const original = this.scheduler.findCreation(input.operationId)
          if (!original || !creationReceipt(original, input.operationId)) throw error
          unavailable = { error }
        }
      }
      const scope = await readScope()
      if (context.batch && (!scope || scope.agentId !== batchAgentId)) throw new AgentMuxError('The original Automation Agent is unconfirmed.', 'AGENT_IDENTITY_UNCONFIRMED')
      const resultScope = scope ? { agentScope: scope } : {}
      const matches = (loop: ContinuousProgressLoop) => !unavailable && !isAgentSchedule(loop) && loop.taskSource?.kind !== 'goal' &&
        matchesAutomationTarget(loop, context.batch && scope ? scope.target : target, scope)
      const assertCurrentScope = async () => {
        context.signal?.throwIfAborted()
        if (scope) await readScope(scope.agentId)
        // Authority can change while Core reads the last identity snapshot.
        await context.assertCurrent?.()
        context.signal?.throwIfAborted()
      }
      if (method === 'agent.progress.list') {
        const { operationId } = input as import('@agentmux/core').AgentProgressParams['agent.progress.list']
        const current = (loop: ContinuousProgressLoop) => matches(loop) ||
          !isAgentSchedule(loop) && loop.taskSource?.kind === 'goal' && loop.status !== 'stopped' && sameContinuousProgressTarget(loop, target)
        if (operationId === undefined) return { loops: this.scheduler.listAutomationTarget(target, scope).filter(current), ...resultScope }
        // An operation ID can name both a creation and a later action on another loop.
        const ids: string[] = []
        const lookup = { creationOperationId: operationId }
        for (const { record } of this.scheduler.scheduleCandidates(lookup, -1, this.scheduler.lastSavedOrdinal())) {
          if (current(record) || creationReceipt(record, operationId)) ids.push(record.loopId)
        }
        const records = await this.store.load(ids, operationId)
        await assertCurrentScope()
        const loops = unavailable ? [] : records.filter(loop => current(loop) && (loop.creationOperationId === operationId || loop.lastMutation?.operationId === operationId))
        const original = records.find(loop => !current(loop) && isOriginalProgressCreation(loop, target, operationId))
        const receipt = original && creationReceipt(original, operationId)
        if (unavailable && !receipt) throw unavailable.error
        return { loops, ...(receipt && !loops.length ? {} : resultScope), ...(receipt ? { creationReceipt: receipt } : {}) }
      }
      await assertCurrentScope()
      if (method === 'agent.progress.update') {
        const update = input as import('@agentmux/core').AgentProgressParams['agent.progress.update']
        const loop = this.require(update.loopId)
        if (this.unconfirmedArrangementWrites.has(loop.loopId)) throw new AgentMuxError('The original Automation transfer is unconfirmed. Inspect its handoff before editing.', 'SCHEDULE_OPERATION_CONFLICT')
        if (!matches(loop)) throw new AgentMuxError('This progress update belongs to another exact loop target.', 'CONTROL_REQUEST_CONFLICT')
        if (loop.creationOperationId === update.operationId) throw new AgentMuxError('This operation identity belongs to the original progress creation.', 'CONTROL_REQUEST_CONFLICT')
        const digest = continuousProgressRequestDigest(update), expectedRevision = update.expectedLoop.revision ?? 0
        if (loop.lastMutation?.operationId === update.operationId && loop.lastMutation.expectedRevision === expectedRevision) {
          if (loop.lastMutation.action !== 'update' || loop.lastMutation.requestDigest !== digest || loop.lastMutation.expectedRevision !== expectedRevision || loop.revision !== expectedRevision + 1) throw new AgentMuxError('The original progress update changed content.', 'CONTROL_REQUEST_CONFLICT')
        } else {
          if (loop.status === 'stopped' || !Number.isSafeInteger(expectedRevision + 1) || !isDeepStrictEqual(actionBasis(loop), actionBasis(update.expectedLoop))) throw new AgentMuxError('The original loop changed. Read its current record before another explicit update.', 'CONTROL_REQUEST_CONFLICT')
          this.patch(loop.loopId, { intervalMs: update.intervalMs, prompt: update.prompt, revision: expectedRevision + 1,
            lastMutation: { operationId: update.operationId, action: 'update', expectedRevision, requestDigest: digest } })
        }
        // Preserve the original loop and any in-flight tick on an unconfirmed save.
        // A matching explicit retry only persists the same current record.
        try { await this.saveLoop(loop.loopId) }
        finally { for (const listener of this.listeners) listener(this.require(loop.loopId)) }
        return { loop: this.require(loop.loopId), diskDurability: 'confirmed' as const, ...resultScope }
      }
      if (method === 'agent.progress.create') return this.activation(this.targetKey(target), async assertCurrent => {
        const p = input as import('@agentmux/core').AgentProgressParams['agent.progress.create']
        const original = this.scheduler.findCreation(p.operationId)
        if (unavailable && !original) throw unavailable.error
        if (original) {
          if (!progressCreationMatches(original, p)) throw new AgentMuxError('The original progress creation belongs to another exact intent.', 'CONTROL_REQUEST_CONFLICT')
          if (!matches(original) || original.originalAutomationTarget || original.lastMutation || this.unconfirmedArrangementWrites.get(original.loopId)?.kind === 'transfer') {
            // A retry confirms creation without publishing a recipient's changes or an unconfirmed handoff.
            const [durable] = await this.store.load([original.loopId])
            await assertCurrentScope()
            if (durable && progressCreationMatches(durable, p)) {
              if (matches(original) && matches(durable)) return { loop: durable, diskDurability: 'confirmed' as const }
              const receipt = creationReceipt(durable, p.operationId)
              if (receipt) return { creationReceipt: receipt, diskDurability: 'confirmed' as const }
            }
            throw new AgentMuxError('The original progress creation is unconfirmed. Inspect the original arrangement.', 'SCHEDULE_OPERATION_CONFLICT')
          }
          await this.persist(original.loopId)
          return { loop: this.require(original.loopId), diskDurability: 'confirmed' as const }
        }
        await this.observe({ ...target, loopId: p.operationId, intervalMs: p.intervalMs, prompt: p.prompt, nextCheckAt: this.now(), status: 'paused' }, p.operationId, this.now(), context.signal ?? new AbortController().signal)
        const loop = await this.create({ ...target, ...optionalInputEpoch(p.inputEpoch), intervalMs: p.intervalMs, prompt: p.prompt,
          operationId: p.operationId, creationRequestDigest: continuousProgressRequestDigest(p), ...(p.taskSource ? { taskSource: p.taskSource } : {}) }, {
          prepare: assertCurrentScope,
          assertCurrent: () => { context.signal?.throwIfAborted(); assertCurrent() }
        })
        return { loop, diskDurability: 'confirmed' as const }
      })
      const pAction = input as import('@agentmux/core').AgentProgressParams['agent.progress.action']
      const loop = this.require(pAction.loopId)
      if (this.unconfirmedArrangementWrites.has(loop.loopId)) throw new AgentMuxError('The original Automation transfer is unconfirmed. Inspect its handoff before editing.', 'SCHEDULE_OPERATION_CONFLICT')
      if (!matches(loop)) throw new AgentMuxError('This progress action belongs to another exact loop target.', 'CONTROL_REQUEST_CONFLICT')
      const p = pAction
      const requestDigest = continuousProgressRequestDigest(p), expectedRevision = p.expectedLoop.revision ?? 0
      if (loop.lastMutation?.operationId === p.operationId && loop.lastMutation.expectedRevision === expectedRevision) {
        if (loop.lastMutation.action !== p.action || loop.lastMutation.requestDigest !== requestDigest || loop.lastMutation.expectedRevision !== expectedRevision)
          throw new AgentMuxError('The original progress action changed target or content.', 'CONTROL_REQUEST_CONFLICT')
        if (loop.lastMutation.phase === 'prepared') {
          // A lost save reply can leave the live action prepared after its settlement committed.
          // A retry reads that exact operation, never writes preparation over it or re-runs a check.
          const [saved] = await this.store.load([loop.loopId])
          await assertCurrentScope()
          if (!saved || !matches(saved) || saved.revision !== loop.revision || saved.lastMutation?.action !== p.action ||
              !isDeepStrictEqual(saved.lastMutation, { ...loop.lastMutation, phase: saved.lastMutation.phase }))
            throw new AgentMuxError('The original progress action is unconfirmed. Inspect the original arrangement.', 'SCHEDULE_OPERATION_CONFLICT')
          if (saved.lastMutation.phase === 'settled' && isDeepStrictEqual(this.require(loop.loopId), loop)) {
            this.scheduler.replace(loop.loopId, saved)
            for (const listener of this.listeners) listener(this.require(loop.loopId))
          }
          return { loop: saved, diskDurability: 'confirmed' as const, ...resultScope }
        }
        return { loop: this.require(loop.loopId), diskDurability: 'confirmed' as const, ...resultScope }
      }
      const mutate = async (assertCurrent: () => void) => {
        if (!Number.isSafeInteger(expectedRevision + 1)) throw new AgentMuxError('The original loop revision is unconfirmed.', 'CONTROL_REQUEST_CONFLICT')
        if (!isDeepStrictEqual(actionBasis(this.require(loop.loopId)), actionBasis(p.expectedLoop))) throw new AgentMuxError('The original loop changed. Read its current record before another explicit action.', 'CONTROL_REQUEST_CONFLICT')
        await assertCurrentScope()
        assertCurrent()
        if (!isDeepStrictEqual(actionBasis(this.require(loop.loopId)), actionBasis(p.expectedLoop))) throw new AgentMuxError('The original loop changed during action preparation. Read its current record before another explicit action.', 'CONTROL_REQUEST_CONFLICT')
        context.batch?.check(this.require(loop.loopId))
        this.patch(loop.loopId, { revision: expectedRevision + 1, lastMutation: { operationId: p.operationId, action: p.action,
          expectedRevision, requestDigest, phase: p.action === 'pause' || p.action === 'stop' ? 'settled' : 'prepared' } })
        // Pure state and operation share one write. A check/resume records its
        // original operation before any check; recovery never re-executes it.
        if (p.action === 'pause') { this.pauseWithReason(loop.loopId, 'manual'); this.patch(loop.loopId, { lastDecision: 'Explicitly paused.' }); this.cancelDelivery(loop.loopId) }
        if (p.action === 'stop') { this.scheduler.stop(loop.loopId); this.cancelDelivery(loop.loopId) }
        const persistAction = async () => {
          try { await this.persist(loop.loopId, context.batch) }
          catch (error) {
            this.patch(loop.loopId, { lastMutation: { operationId: p.operationId, action: p.action, expectedRevision, requestDigest, phase: 'prepared' } })
            throw error
          }
        }
        await persistAction()
        if (p.action === 'pause' || p.action === 'stop') return this.require(loop.loopId)
        if (p.action === 'resume') await this.resume(loop.loopId, context)
        await this.checkNow(loop.loopId, () => { context.signal?.throwIfAborted(); assertCurrent() })
        this.patch(loop.loopId, { lastMutation: { operationId: p.operationId, action: p.action, expectedRevision, requestDigest, phase: 'settled' } })
        await persistAction()
        return this.require(loop.loopId)
      }
      return { loop: await (p.action === 'resume' || p.action === 'check' ? this.activation(loop.loopId, mutate) : mutate(() => {})),
        diskDurability: 'confirmed' as const, ...resultScope }
    }
    const byTarget = () => this.serialize(this.progressMutationKey(target), access)
    const value = await (method === 'agent.progress.list' ? access()
      : method === 'agent.progress.create' ? this.serialize(this.scheduleCreationKey(input.operationId!), byTarget) : byTarget())
    return value as import('@agentmux/core').AgentProgressResults[M]
  }
  async create(input: ContinuousProgressTarget & { intervalMs: number; prompt: string; taskSource?: ContinuousProgressTaskSource; operationId?: string;
    inputEpoch?: string; creationRequestDigest?: string }, fence?: LoopMutationFence): Promise<ContinuousProgressLoop> {
    await this.start()
    if (input.taskSource !== undefined) validateContinuousProgressTaskSource(input.taskSource)
    const binding = input.hostId === 'local' && input.taskSource?.kind !== 'goal' ? await this.bindAutomationTarget(input) : undefined
    // Binding may suspend. Revalidate before creation, never roll back a committed loop on late cancellation.
    await fence?.prepare()
    fence?.assertCurrent()
    if (binding && this.incomingAutomationTransfers.get(binding.agentId)?.candidates.some(loop => !isAgentSchedule(loop)))
      throw new AgentMuxError('The Agent has an incoming progress transfer. Inspect the original handoff before creating another loop.', 'SCHEDULE_TRANSFER_INPUT_UNCONFIRMED')
    const loop = this.scheduler.create({ ...input, ...(binding ? { targetAgentId: binding.agentId } : {}) })
    this.indexGoalLoop(loop)
    await this.persist(loop.loopId)
    return loop
  }
  async pause(loopId: string, reason = 'Explicitly paused.', context?: AgentMuxRpcCallContext, fence?: LoopMutationFence, pauseReason: ContinuousProgressPauseReason = 'manual'): Promise<ContinuousProgressLoop> {
    await this.start()
    await fence?.prepare()
    fence?.assertCurrent()
    const loop = this.require(loopId)
    if (loop.status === 'stopped') {
      if (isAgentSchedule(loop)) throw new AgentMuxError('An ended arrangement cannot pause or resume. Save a new arrangement explicitly.', 'SCHEDULE_CANCELLED')
      if (loop.taskSource?.kind === 'goal') return loop
    }
    this.pauseWithReason(loopId, pauseReason)
    this.patch(loopId, { lastDecision: reason })
    this.cancelDelivery(loopId)
    await this.persist(loopId)
    const paused = this.require(loopId)
    if (isAgentSchedule(paused)) await this.saveFutureIntent(paused, false, context)
    return this.require(loopId)
  }
  /** Defer the next unprepared heartbeat. An occurrence already in admission owns its result. */
  async deferManaged(loopIds: readonly string[], reason: string, fence?: LoopMutationFence): Promise<PromiseSettledResult<string | null>[]> {
    await this.start()
    const prepared = await Promise.allSettled(loopIds.map(async loopId => {
      await fence?.prepare(); fence?.assertCurrent()
      const loop = this.require(loopId)
      if (!loop.managedSource || loop.status !== 'active' || loop.everyMs === undefined) return null
      const delivery = this.activeDeliveries.get(loopId)
      if (delivery?.inputStarted || (!delivery && loop.pendingCompletion)) return null
      const nextCheckAt = Math.max(loop.nextCheckAt, this.now() + loop.everyMs)
      if (nextCheckAt === loop.nextCheckAt) return null
      delivery?.controller.abort()
      this.patch(loopId, { nextCheckAt, lastDecision: reason })
      return loopId
    }))
    const changed = prepared.flatMap(result => result.status === 'fulfilled' && result.value !== null ? [this.require(result.value)] : [])
    if (!changed.length) return prepared
    const [persistence] = await Promise.allSettled([this.saveRecords(changed)])
    return prepared.map(result => {
      if (result.status === 'rejected' || result.value === null) return result
      // The deferral already holds in memory; an unsaved write is reported, never turned into a pause.
      if (persistence!.status === 'rejected') return { status: 'rejected', reason: persistence!.reason }
      for (const listener of this.listeners) listener(this.require(result.value))
      return result
    })
  }
  async resume(loopId: string, context?: AgentMuxRpcCallContext & BatchContext,
    originalPause?: ContinuousProgressLoop): Promise<ContinuousProgressLoop> {
    return this.activation(loopId, async assertCurrent => {
    await this.start(); assertCurrent()
    const before = this.require(loopId)
    if (isAgentSchedule(before) && before.status === 'stopped') throw new AgentMuxError('An ended arrangement cannot pause or resume. Save a new arrangement explicitly.', 'SCHEDULE_CANCELLED')
    if (before.taskSource?.kind === 'goal') {
      if (before.status === 'stopped') return before
      const source = await this.goalSource(before)
      if (source.action !== 'continue' || before.initialDelivery?.state !== 'confirmed') { await this.pauseForSource(before, { ...source, ...(source.action === 'continue' ? { pauseReason: 'preparation' as const } : {}) }); throw new AgentMuxError(source.reason || 'Original Goal input receipt is unconfirmed.', 'CONTROL_REQUEST_CONFLICT') }
    }
    const unconfirmedDefinition = before.guidanceAdoptions?.some(receipt => receipt.state === 'unconfirmed' &&
      receipt.publishedAt !== undefined && receipt.newDefinition.intentId === before.futureIntentId)
    const activating = isAgentSchedule(before) && (before.status !== 'active' || unconfirmedDefinition)
    if (activating) await this.saveFutureIntent(before, true, context)
    try {
      context?.signal?.throwIfAborted()
      await context?.assertCurrent?.()
      context?.signal?.throwIfAborted()
      assertCurrent()
      if (context?.batch && before.nextCheckAt <= this.now())
        throw new AgentMuxError('The schedule is due. Inspect it before explicitly resuming.', 'SCHEDULE_REVISION_CONFLICT')
    } catch (error) {
      if (activating && before.status !== 'active' && isDeepStrictEqual(actionBasis(this.require(loopId)), actionBasis(before))) {
        await this.saveFutureIntent(before, false, context)
        // Discard only our in-memory preparation after a confirmed reversal.
        // A failed reversal or an intervening change still needs reconciliation.
        if (originalPause && isDeepStrictEqual(this.require(loopId), before)) this.scheduler.replace(loopId, originalPause)
      }
      throw error
    }
    if (!isDeepStrictEqual(actionBasis(this.require(loopId)), actionBasis(before)) || this.require(loopId).revision !== before.revision) {
      throw new AgentMuxError('The original arrangement changed during resume. Its current state and manual input are retained.', 'CONTROL_REQUEST_CONFLICT')
    }
    const { lastDecision: _, pause: __, ...loop } = this.scheduler.resume(loopId)
    this.scheduler.replace(loopId, loop)
    await this.persist(loopId)
    return loop
    })
  }
  async stopLoop(loopId: string, context?: AgentMuxRpcCallContext): Promise<ContinuousProgressLoop> {
    await this.start()
    this.scheduler.stop(loopId); this.cancelDelivery(loopId)
    await this.persist(loopId)
    if (isAgentSchedule(this.require(loopId))) await this.saveFutureIntent(this.require(loopId), false, context)
    return this.require(loopId)
  }
  async checkNow(loopId: string, assertCurrent?: () => void): Promise<ContinuousProgressLoop> {
    await this.start()
    // A manual request must reach its own target, not join another target's tick.
    // The existing tick owns its failure; it must not prevent this target's check.
    while (this.checks.has(loopId)) await this.checks.get(loopId)!.catch(() => {})
    assertCurrent?.()
    if (this.require(loopId).status !== 'active') throw new Error('Resume this loop before checking it.')
    if (!isAgentSchedule(this.require(loopId))) this.scheduler.requestCheck(loopId)
    await this.check(undefined, loopId)
    return this.require(loopId)
  }
  pauseTarget(target: Pick<ContinuousProgressTarget, 'hostId' | 'agentSessionId'>, reason: string): Promise<void> {
    const changed = this.list(target).filter(loop => !isAgentSchedule(loop) && loop.status === 'active')
    for (const loop of changed) {
      this.pauseWithReason(loop.loopId, 'manual'); this.patch(loop.loopId, { lastDecision: reason }); this.cancelDelivery(loop.loopId)
    }
    // Cancellation is synchronous. Human input does not wait for a durable loop write.
    return Promise.all(changed.map(loop => this.persist(loop.loopId))).then(() => {})
  }
  private require(loopId: string): ContinuousProgressLoop {
    const loop = this.scheduler.get(loopId)
    if (!loop) throw new Error('Continuous progress loop is unavailable.')
    return loop
  }
  private indexGoalLoop(loop: ContinuousProgressLoop): void {
    if (loop.taskSource?.kind !== 'goal') return
    const ids = this.goalLoops.get(loop.taskSource.goalId) ?? new Set<string>()
    ids.add(loop.loopId); this.goalLoops.set(loop.taskSource.goalId, ids)
  }
  private async persist(loopId: string, batch?: BatchMutation): Promise<void> {
    try { await this.saveLoop(loopId, batch) }
    catch (error) { this.persistenceFailed(loopId, error); throw error }
    for (const listener of this.listeners) listener(this.require(loopId))
  }
  private saveLoop(loopId: string, batch?: BatchMutation): Promise<void> {
    return this.saveRecords([this.require(loopId)], batch)
  }

  private async saveRecords(records: readonly ContinuousProgressLoop[], batch?: BatchMutation): Promise<void> {
    const edits = records.flatMap(record => {
      const pending = this.pendingOccurrenceEdits.get(record.loopId)
      return pending ? [pending] : []
    })
    if (batch) {
      try { await this.store.save(records, edits, undefined, db => batch.confirm(records[0]!, db)) }
      catch (error) {
        // The original transaction may have committed before its reply was lost.
        // Never demote that settlement or repeat its action just to obtain an ACK.
        if (!await batch.committed().catch(() => false)) throw error
      }
    } else if (!edits.length) return this.store.save(records)
    else await this.store.save(records, edits)
    for (const edit of edits) {
      if (this.pendingOccurrenceEdits.get(edit.scheduleId) === edit) this.pendingOccurrenceEdits.delete(edit.scheduleId)
    }
  }
  private deferCheck(loopId: string, now: number): void {
    const waitMs = Math.min((this.deferredChecks.get(loopId)?.waitMs ?? MAINTENANCE_RETRY_MS / 2) * 2, MAINTENANCE_RETRY_LIMIT_MS)
    this.deferredChecks.set(loopId, { until: now + waitMs, waitMs })
  }
  /** No input crossed the boundary. Keep the due work eligible and retry its actual save. */
  private async saveBeforeDispatch(loopId: string, checkAt: number): Promise<void> {
    const saving = this.require(loopId)
    try { await this.saveRecords([saving]) }
    catch (error) {
      const current = this.require(loopId)
      if (current.status === 'active' && isDeepStrictEqual(current, saving)) {
        this.deferCheck(loopId, Math.max(checkAt, this.now()))
        this.patch(loopId, { lastOutcome: 'skipped', lastDecision: 'The original schedule could not save this check before dispatch. It remains due and will be checked again. ' + String(error) })
        for (const listener of this.listeners) listener(this.require(loopId))
      }
      throw error
    }
  }
  private persistenceFailed(loopId: string, error: unknown): void {
    const original = this.require(loopId)
    const safeToWait = original.status === 'active' && (original.moteWork || original.threadSpace || !original.pendingCompletion &&
      (original.managedSource || isAgentSchedule(original) && original.lastOutcome !== 'unknown'))
    const status = safeToWait ? 'active' : original.status === 'stopped' &&
      (original.moteWork || original.threadSpace || original.taskSource?.kind === 'goal' || original.lastMutation?.action === 'stop') ? 'stopped' : 'paused'
    if (status === 'paused' && original.status === 'active') this.pauseWithReason(loopId, 'persistence-unconfirmed')
    this.patch(loopId, { status, lastDecision: `Loop persistence is unconfirmed. Manual input remains available. ${error instanceof Error ? error.message : String(error)}` })
    for (const listener of this.listeners) listener(this.require(loopId))
  }
  async check(now?: number, onlyLoopId?: string): Promise<void> {
    if (!this.running) return
    const checkAt = now ?? this.now()
    if (onlyLoopId !== undefined) return this.runDue(checkAt, now, onlyLoopId)
    const owner = this.maintenanceOwner
    // The maintenance owner isolates its exact targets, so a held target cannot hold the next cadence.
    const signal = this.maintenanceController?.signal
    const maintenance = owner && signal ? Promise.resolve().then(() => owner.maintain(checkAt, signal))
      .then(() => null, (error: unknown) => ({ owner, error })) : undefined
    if (maintenance) {
      this.maintenanceChecks.add(maintenance)
      void maintenance.finally(() => { this.maintenanceChecks.delete(maintenance) })
    }
    const checking = this.runDue(checkAt, now)
    try { await checking } finally {
      // Callers still receive the original maintenance result, while later due checks run.
      // Releasing an owner does not assign its old result to the new owner.
      const failure = await maintenance
      if (failure && failure.owner === this.maintenanceOwner) throw failure.error
    }
  }
  private async runDue(checkAt: number, now: number | undefined, onlyLoopId?: string): Promise<void> {
    const pending = this.scheduler.due(checkAt, onlyLoopId, id => !this.checks.has(id) && (this.deferredChecks.get(id)?.until ?? 0) <= checkAt,
      loop => Boolean(hasHeldLoopInput(loop) || this.goals?.continueInitial && !this.initialDeliveries.has(loop.loopId) && waitingGoalInitial(loop) ||
        this.futureInputs?.inspectInput && this.futureInputs.inspectFutureIntent && hasHeldScheduledInput(loop))).map(selected => {
      const controller = new AbortController()
      const initial = waitingGoalInitial(selected)
      const reconciling = hasHeldLoopInput(selected) || selected.status === 'paused' && !initial
      const target = reconciling ? undefined : this.contentionTarget(selected)
      const delivery: ActiveDelivery = { controller, inputStarted: selected.pendingCompletion !== undefined }
      // The first occurrence save and any subscription or identity lookup can
      // race manual input. Bind only once the Thread knows its receiving Run.
      if (!reconciling && this.moteThreads && (selected.threadSpace || selected.moteWork?.kind === 'internal'))
        delivery.preparation = this.inputPreparations.begin()
      this.activeDeliveries.set(selected.loopId, delivery)
      const run = async () => {
        if (reconciling) {
          if (hasHeldLoopInput(selected)) await this.reconcileLoopInput(selected, checkAt, controller.signal)
          else await this.reconcileScheduledInput(selected, checkAt, controller.signal)
          return
        }
        if (initial) await this.checkWaitingGoalInitial(selected, checkAt, controller.signal)
        else await this.runLoop(selected.loopId, checkAt, now, delivery)
      }
      // Publish the active check before any provider or persistence callback runs.
      const checking = this.automation.dispatch(target, run, controller.signal).finally(() => {
        delivery.preparation?.release()
        if (this.checks.get(selected.loopId) === checking) this.checks.delete(selected.loopId)
        if (this.activeDeliveries.get(selected.loopId) === delivery) this.activeDeliveries.delete(selected.loopId)
      })
      this.checks.set(selected.loopId, checking)
      return checking
    })
    // An exact target owns its failure; unrelated due objects still finish their work.
    const results = await Promise.allSettled(pending)
    const failure = results.find(result => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  }
  private async checkWaitingGoalInitial(loop: ContinuousProgressLoop, checkAt: number, signal: AbortSignal): Promise<void> {
    const unchanged = () => this.running && !signal.aborted && isDeepStrictEqual(this.scheduler.get(loop.loopId), loop)
    const initial = loop.initialDelivery!
    try {
      if (!unchanged()) return
      const source = await this.goalSource(loop)
      if (!unchanged() || source.action === 'defer') return
      if (source.action !== 'continue') { await this.pauseForSource(loop, source); return }
      const observed = await awaitUntilCancelled(() => this.observe(loop, initial.operationId, checkAt, signal), signal)
      if (!unchanged()) return
      const changed = observed.session.run.runId !== initial.condition.expectedRun.runId ? 'Run'
        : observed.session.inputEpoch !== loop.inputEpoch ? 'input epoch'
          : agentPromptCondition(observed.session).afterSubmissionId !== initial.condition.afterSubmissionId ? 'previous submission' : undefined
      if (changed) {
        await this.pauseForSource(loop, { action: 'pause',
          reason: `The Supervisor’s ${changed} changed while waiting. The original Goal input was not sent. Inspect Start ${initial.operationId} in this Goal. To restart automatic work, stop this Loop and authorize a new Start. Manual input remains available.` })
        return
      }
      // An idle observation only avoids a needless attempt. Core still fences the actual write.
      if (!observed.inputOccupied && observed.observation.process === 'running' && observed.observation.semantic === 'idle') {
        await this.goals?.continueInitial?.(loop, { signal, assertCurrent: async () => {
          signal.throwIfAborted()
          const source = await this.goalSource(this.require(loop.loopId))
          signal.throwIfAborted()
          if (source.action !== 'continue') throw new AgentMuxError(source.reason, 'CONTROL_REQUEST_CONFLICT')
        } })
      }
    } finally {
      const current = this.scheduler.get(loop.loopId)
      if (current && waitingGoalInitial(current) && !signal.aborted) this.deferCheck(loop.loopId, Math.max(checkAt, this.now()))
    }
  }
  private async resolveProgressExecution(loop: ContinuousProgressLoop, checkAt: number, delivery: ActiveDelivery): Promise<ContinuousProgressLoop | null> {
    const { loopId } = loop
    const { signal } = delivery.controller
    delivery.preparation = this.inputPreparations.begin(delivery.controller)
    const preparingCurrent = () => this.running && !signal.aborted && isDeepStrictEqual(this.scheduler.get(loopId), loop)
    let current: Awaited<ReturnType<ContinuousProgressLoopManager['currentAutomationExecution']>>
    try {
      current = await this.currentAutomationExecution(loop, loop.targetAgentId)
    } catch (error) {
      if (preparingCurrent()) {
        this.deferCheck(loopId, checkAt)
        const reason = 'This progress check remains due. ' + String(error)
        if (loop.lastDecision !== reason) {
          this.patch(loopId, { lastDecision: reason })
          await this.persist(loopId)
        }
      }
      return null
    }
    if (!preparingCurrent()) return null
    const executionChanged = !sameContinuousProgressTarget(current.target, loop)
    if (executionChanged && this.scheduler.listAutomationTarget(current.target, current).some(record => record.loopId !== loopId &&
        !isAgentSchedule(record) && record.taskSource?.kind !== 'goal' && record.status !== 'stopped')) {
      this.deferCheck(loopId, checkAt)
      return null
    }
    if (loop.targetAgentId && !executionChanged) return loop
    const updated = { ...loop, ...current.target, targetAgentId: current.agentId, revision: (loop.revision ?? 0) + 1,
      ...(executionChanged && !loop.originalAutomationTarget ? { originalAutomationTarget: { hostId: loop.hostId,
        agentSessionId: loop.agentSessionId, providerId: loop.providerId, workspacePath: loop.workspacePath } } : {}) }
    this.scheduler.replace(loopId, updated)
    await this.saveBeforeDispatch(loopId, checkAt)
    return updated
  }

  private async currentAutomationExecution(original: ContinuousProgressTarget, agentId: string | undefined) {
    const current = await this.automationAgents?.resolve(agentId ? { agentId } : { sessionId: original.agentSessionId })
    if (!current || current.retired || current.target.hostId !== original.hostId || current.target.workspacePath !== original.workspacePath)
      throw new AgentMuxError('The Agent’s current authorized execution is unconfirmed.', 'AGENT_IDENTITY_UNCONFIRMED')
    return current
  }

  private async bindAutomationTarget(target: ContinuousProgressTarget) {
    const binding = await this.automationAgents?.resolve({ sessionId: target.agentSessionId })
    if (binding && (binding.retired || !sameContinuousProgressTarget(binding.target, target)))
      throw new AgentMuxError('The current execution for this Agent is unconfirmed. Inspect its current Session before creating Automation.', 'AGENT_IDENTITY_UNCONFIRMED')
    return binding
  }

  private async runLoop(loopId: string, checkAt: number, now: number | undefined, deliveryState: ActiveDelivery): Promise<void> {
    const { controller } = deliveryState
    const original = this.scheduler.get(loopId)
    const loop = original && original.status === 'active' && original.nextCheckAt <= checkAt && !isAgentSchedule(original) &&
        !original.pendingCompletion && !this.unconfirmedArrangementWrites.has(loopId) &&
        (original.targetAgentId || this.automationAgents && original.hostId === 'local' && original.taskSource?.kind !== 'goal')
      ? await this.resolveProgressExecution(original, checkAt, deliveryState) : original
    if (!loop || loop.status !== 'active' || loop.nextCheckAt > checkAt) return
    if (this.adoptingDefinitions.has(loopId) || this.unconfirmedArrangementWrites.has(loopId) || loop.guidanceAdoptions?.some(value => value.publishedAt !== undefined && value.state !== 'adopted')) return
    const preparingCurrent = () => this.running && !controller.signal.aborted && isDeepStrictEqual(this.scheduler.get(loopId), loop)
    if (loop.managedSource && !await this.admitMaintenance(loop, checkAt, controller.signal, preparingCurrent)) return
    if (loop.subscription && !loop.pendingCompletion) {
      const source = await this.subscriptionSource(loop)
      if (!preparingCurrent()) return
      if (source.action !== 'continue') {
        if (source.action === 'pause') await this.pauseForSource(loop, source)
        else {
          this.deferCheck(loopId, checkAt)
          if (loop.lastDecision !== source.reason) {
            this.patch(loopId, { lastDecision: source.reason })
            await this.persist(loopId)
          }
        }
        return
      }
    }
    if (!preparingCurrent()) return
    const refreshLatest = () => {
      const current = this.require(loopId)
      if (current.pendingCompletion) return
      const latest = latestScheduleOccurrence(current, checkAt)
      if (latest !== current.nextCheckAt) this.patch(loopId, { nextCheckAt: latest, lastDecision: 'Missed older occurrences; only the latest due occurrence is eligible.' })
    }
    if (now === undefined) checkAt = Math.max(checkAt, this.now())
    const work = loop.moteWork ?? workspaceScheduleThread(loop)
    refreshLatest()
    if (work) return await this.runMoteWork(this.require(loopId), work, checkAt, deliveryState)
    // A direct schedule observes before creating an input operation. Core
    // still qualifies the actual claim against the exact Run and input fence.
    if (isAgentSchedule(loop) && !loop.pendingCompletion && loop.futureIntentId) {
      const candidate = this.require(loop.loopId)
      let reason: string | undefined
      try {
        const due = scheduleOccurrenceIntent(candidate)
        const observed = await awaitUntilCancelled(() => this.observe(due, mintObjectId(), now ?? Date.now(), controller.signal), controller.signal)
        const occurrence = { intentId: due.futureIntentId!, occurrenceAt: candidate.nextCheckAt }
        const decision = decideFutureProgress(observed, occurrence)
        if (observed.observation.process !== 'running') {
          reason = endedScheduleRun(observed)
        } else if (decision.kind === 'skip') {
          const intent = observed.session.futurePromptIntents?.[occurrence.intentId]
          reason = decision.reason === 'unknown-status'
            ? `Input readiness for running Run ${observed.session.run.runId} is unconfirmed. Inspect Session ${loop.agentSessionId} for its current native activity. The occurrence remains due.`
            : decision.reason === 'completion-consumed'
              ? intent?.active ? 'Core already reserved this occurrence. Inspect its original input history.'
                : 'The original future input definition is inactive or unconfirmed. Inspect this arrangement at its owner.'
              : decision.reason
        }
      } catch (error) {
        reason = `Reading the original Session ${loop.agentSessionId} failed. Recheck it at Host ${loop.hostId}. The occurrence remains due. ${String(error)}`
      }
      if (!this.running || controller.signal.aborted || !isDeepStrictEqual(this.scheduler.get(loop.loopId), candidate)) return
      if (reason !== undefined) {
        if (candidate.lastDecision !== reason || candidate.lastOutcome !== 'skipped' || candidate.nextCheckAt !== loop.nextCheckAt) {
          this.patch(loop.loopId, { lastDecision: reason, lastOutcome: 'skipped', lastTickAt: checkAt })
          await this.saveBeforeDispatch(loop.loopId, checkAt)
          for (const listener of this.listeners) listener(this.require(loop.loopId))
        }
        this.deferredChecks.delete(loop.loopId)
        return
      }
      this.deferredChecks.delete(loop.loopId)
    }
    // An unclaimed read or an earlier exact-target tick may span many intervals.
    if (now === undefined) { checkAt = Math.max(checkAt, this.now()); refreshLatest() }
    const claim = this.scheduler.claimTick(loop.loopId, checkAt)
    if (!claim) return
    // Claim and persist before invoking provider code. A crash or unknown callback result cannot replay a tick.
    if (isAgentSchedule(claim.loop) && !claim.loop.pendingCompletion) {
      await this.saveBeforeDispatch(loop.loopId, checkAt)
    } else try { await this.saveLoop(loopId) } catch (error) {
      const status = claim.loop.managedSource && !claim.loop.pendingCompletion ? this.require(claim.loop.loopId).status : 'paused'
      if (status === 'paused') this.pauseWithReason(claim.loop.loopId, 'persistence-unconfirmed')
      this.patch(claim.loop.loopId, { status, lastDecision: `Automatic claim persistence is unconfirmed. Manual input remains available. ${error instanceof Error ? error.message : String(error)}` })
      for (const listener of this.listeners) listener(this.require(claim.loop.loopId))
      throw error
    }
    const isCurrent = () => { const current = this.scheduler.get(claim.loop.loopId)
      return this.running && !controller.signal.aborted && current?.status === 'active' && current.lastTickId === claim.tickId }
    const goalAuthority = claim.loop.taskSource?.kind === 'goal' ? { assertCurrent: async () => {
      if (!isCurrent()) throw new AgentMuxError('The original Goal input no longer has a current arrangement.', 'CONTROL_REQUEST_CONFLICT')
      const current = this.require(loopId), source = await this.goalSource(current)
      if (!isCurrent()) throw new AgentMuxError('The original Goal input no longer has a current arrangement.', 'CONTROL_REQUEST_CONFLICT')
      if (source.action !== 'continue') {
        await this.pauseForSource(current, source)
        throw new AgentMuxError(source.reason, 'CONTROL_REQUEST_CONFLICT')
      }
    } } : undefined
    let subscriptionDecision: Exclude<MaintenanceSourceDecision, { action: 'continue' }> | undefined
    const subscriptionAuthority = claim.loop.subscription ? { assertCurrent: async () => {
      const source = await this.subscriptionSource(claim.loop)
      if (!isCurrent()) throw new AgentMuxError('The original subscription occurrence changed.', 'CONTROL_REQUEST_CONFLICT')
      if (source.action !== 'continue') {
        subscriptionDecision = source
        throw new AgentMuxError(source.reason, 'SCHEDULE_DEFINITION_UNAVAILABLE')
      }
    } } : undefined
    let pending = claim.loop.pendingCompletion
    let outcome: LoopTickOutcome = pending && claim.loop.lastOutcome === 'unknown' ? 'unknown' : 'skipped'
    let goalContinuation: string | undefined
    let checks: GoalChecks = {}
    let newCheckInClaim = false
    let preparationSaveFailure: { error: unknown } | undefined
    const markDispatched = () => {
      deliveryState.inputStarted = true
      deliveryState.preparation?.release()
    }
    // Until a pending send is saved and handed to the input owner, a failure proves nothing was
    // sent: the tick is skipped and the next one retries. Afterwards the result stays unknown.
    let dispatched = Boolean(pending)
    delivery: { try {
      if (!isCurrent()) break delivery
      if (claim.loop.taskSource?.kind === 'goal') {
        const source = await awaitUntilCancelled(() => this.goalSource(this.require(claim.loop.loopId)), controller.signal)
        if (!isCurrent()) break delivery
        if (source.action !== 'continue') { await this.pauseForSource(claim.loop, source); break delivery }
        goalContinuation = source.continuation
        checks = goalChecks(source)
      }
      if (claim.loop.managedSource && !await this.admitMaintenance(claim.loop, checkAt, controller.signal, isCurrent)) break delivery
      if (pending && claim.loop.lastOutcome === 'unknown') {
        outcome = await this.onTick(claim.loop, pending.operationId, isCurrent, controller.signal, markDispatched)
        if (outcome === 'sent' && isCurrent() && goalAuthority) {
          const current = this.require(loopId), source = await this.goalSource({ ...current, lastOutcome: 'sent' })
          if (isCurrent() && source.action !== 'continue') await this.pauseForSource(current, source)
        }
      } else {
        // Source truth qualifies only a new continuation, never an already-frozen unknown operation.
        if (claim.loop.taskSource && claim.loop.taskSource.kind !== 'goal') {
          const source = await awaitUntilCancelled(() => readContinuousProgressTaskSource(claim.loop.taskSource!, controller.signal), controller.signal)
          if (!isCurrent()) break delivery
          if (source.action === 'pause') this.pauseWithReason(claim.loop.loopId, 'source-changed')
          this.patch(claim.loop.loopId, { lastDecision: source.reason, ...(source.action === 'stop' ? { status: 'stopped' as const, lastOutcome: 'skipped' as const } : source.action === 'pause' ? { status: 'paused' as const, lastOutcome: 'skipped' as const } : {}) })
          if (source.action !== 'continue') { await this.persist(claim.loop.loopId); break delivery }
        }
        const due = scheduleOccurrenceIntent(claim.loop)
        const observation = await awaitUntilCancelled(() => this.observe(due, claim.tickId, now ?? Date.now(), controller.signal), controller.signal)
        deliveryState.preparation?.bind(observation.session.agentSessionId, observation.session.run)
        if (!isCurrent()) break delivery
        if(claim.loop.inputEpoch!==observation.session.inputEpoch){outcome='unknown';this.pauseWithReason(claim.loop.loopId,'preparation');this.patch(claim.loop.loopId,{lastOutcome:'unknown',lastDecision:'This original arrangement belongs to an earlier or unconfirmed input storage cut. Its definition and unknown inputs are retained; create a new explicit arrangement for new work.'});await this.persist(claim.loop.loopId);break delivery}
        if (claim.loop.taskSource?.kind === 'goal') {
          const destination = resolveGoalLoopExecution(claim.loop, observation.session)
          if (destination.state !== 'ready') {
            this.patch(claim.loop.loopId, { lastDecision: destination.reason })
            break delivery
          }
        }
        const futureIntent = isAgentSchedule(due) && due.futureIntentId ? { intentId: due.futureIntentId, occurrenceAt: claim.loop.nextCheckAt } : undefined
        const decision = decideAutomationProgress(claim.loop, observation, futureIntent)
        if (decision.kind === 'skip') this.patch(claim.loop.loopId, { lastDecision: futureIntent && observation.observation.process !== 'running'
          ? endedScheduleRun(observation)
          : decision.reason })
        if (decision.kind === 'send' && observation.inputByte !== null) {
          const restoredFrom = 'restoredFrom' in decision ? decision.restoredFrom : undefined
          const opportunityId = decision.completionId ?? claim.tickId
          if (claim.loop.checkIn && !pending) {
            let human: CheckInObservation
            try { human = this.futureInputs?.observeCheckIn ? await awaitUntilCancelled(() => this.futureInputs!.observeCheckIn!(claim.loop, checkAt, controller.signal), controller.signal) : { known: false, reason: 'The original conversation observation owner is unavailable.' } }
            catch (error) { human = { known: false, reason: 'Current conversation facts are unconfirmed. ' + (error instanceof Error ? error.message : String(error)) } }
            if (!isCurrent()) break delivery
            const eligibility = decideCheckIn(this.require(claim.loop.loopId), human, checkAt)
            this.patch(claim.loop.loopId, { lastDecision: eligibility.reason, ...(!eligibility.send ? { checkInState: eligibility.state } : {}) })
            if (!eligibility.send) break delivery
            this.patch(claim.loop.loopId, { checkInState: eligibility.state })
            newCheckInClaim = true
          }
          // A pending operation is retried only by explicit resume and keeps its identity.
          // If the observed completion changed, the old claim has no authority to send.
          if (!pending) {
            let prompt = claim.loop.taskSource?.kind === 'goal'
              ? goalLoopPrompt(claim.loop.taskSource, goalContinuation ?? claim.loop.prompt, claim.loop.goalInstruction)
              : scheduleDefinitionPrompt(claim.loop)
            let agentMuxNote: string | undefined
            if (!futureIntent) {
              const { loop, tickId } = claim
              const notes = [
                renderAmuxProtocol('schedule-input', 'automation', { automation: loop.loopId }),
                AGENTMUX_AGENT_MESSAGING_ENTRY
              ]
              if (loop.checkIn) notes.push(AGENT_SCHEDULE_CHECK_IN_GUIDANCE)
              if (loop.taskSource?.kind === 'goal') {
                notes.push(goalRoleGuidance({
                  role: 'manager', goalId: loop.taskSource.goalId, agentSessionId: loop.agentSessionId,
                  runId: observation.session.run.runId, source: { kind: 'goal-native-continuation', operationId: tickId }
                }))
                if (goalContinuation && this.goals?.workflowGuidance) {
                  const guidance = await this.goals.workflowGuidance(loop.loopId).catch(() =>
                    getAmuxProtocolTemplate('goal-task', 'workflow-budget-unknown'))
                  if (!isCurrent()) break delivery
                  if (guidance) notes.push(guidance)
                }
              }
              agentMuxNote = formatAmuxTriggerNote('automation', notes.join('\n\n'))
            } else {
              const original = observation.session.futurePromptIntents?.[futureIntent.intentId]
              if (!original || original.operationId !== (due.currentDefinition?.operationId ?? due.creationOperationId) || original.message?.userContent !== prompt) {
                throw new AgentMuxError('The original future-message operation or content is unconfirmed. Inspect the saved arrangement before retrying; manual input remains available.', 'AGENT_FUTURE_INTENT_CHANGED')
              }
              // Each occurrence belongs to the saved message, not the current producer's rules.
              prompt = original.message.userContent
              agentMuxNote = original.message.systemContext
            }
            pending = { ...checks, id: futureIntent ? `${futureIntent.intentId}@${futureIntent.occurrenceAt}` : opportunityId, operationId: claim.tickId,
              condition: (()=>{const {inputEpoch:_current,...condition}=agentPromptCondition(observation.session);return {...condition,...optionalInputEpoch(claim.loop.inputEpoch)}})(), inputByte: observation.inputByte,
              prompt, ...(agentMuxNote === undefined ? {} : { agentMuxNote }), ...(futureIntent ? { futureIntent } : {}),
              ...(restoredFrom === undefined ? {} : { restoredFrom }) }
          }
          if (futureIntent || pending.id === opportunityId && pending.restoredFrom === restoredFrom) {
            const definitionOperationId = pending.futureIntent ? scheduledDefinitionOperation(claim.loop, pending.futureIntent.intentId) : null
            const inputKey = pending.condition ? { kind: 'prompt' as const, agentSessionId: claim.loop.agentSessionId, expectedRun: pending.condition.expectedRun, submissionId: pending.operationId } : undefined
            const previous = this.require(claim.loop.loopId).lastInputRef
            const lastInputRef = pending.futureIntent && definitionOperationId && inputKey ?
              previous && isDeepStrictEqual(previous.inputKey, inputKey) && isDeepStrictEqual(previous.futureIntent, pending.futureIntent) ? previous : {
                inputKey, futureIntent: pending.futureIntent, definitionOperationId, preparedAt: checkAt,
                ...(claim.loop.managedSource ? { managedSource: claim.loop.managedSource } : {}) } : undefined
            this.patch(claim.loop.loopId, { pendingCompletion: pending, ...(lastInputRef ? { lastInputRef } : {}) })
            let discardPreparation: (() => void) | undefined
            if (isAgentSchedule(claim.loop) && !dispatched) {
              const operationId = pending.operationId
              // A concurrent pause or postpone must save its new state without this
              // preparation. The provider has not received it until onTick begins.
              discardPreparation = () => {
                const current = this.require(loopId)
                if (current.pendingCompletion?.operationId !== operationId) return
                const { pendingCompletion: _, lastInputRef: ref, checkInState, ...rest } = current
                const previousRef = isDeepStrictEqual(ref, lastInputRef) ? claim.loop.lastInputRef : ref
                const previousCheckIn = newCheckInClaim ? claim.loop.checkInState : checkInState
                this.scheduler.replace(loopId, { ...rest, ...(previousRef ? { lastInputRef: previousRef } : {}),
                  ...(previousCheckIn ? { checkInState: previousCheckIn } : {}) })
              }
              controller.signal.addEventListener('abort', discardPreparation, { once: true })
              try { await this.saveBeforeDispatch(loopId, checkAt) }
              catch (error) {
                controller.signal.removeEventListener('abort', discardPreparation)
                discardPreparation()
                preparationSaveFailure = { error }
                break delivery
              }
            } else await this.saveLoop(loopId)
            try {
              if (!isCurrent()) break delivery
              this.deferredChecks.delete(loopId)
              dispatched = true
              outcome = await this.onTick(scheduleOccurrenceIntent(this.require(loopId)), pending.operationId, isCurrent, controller.signal, () => {
                markDispatched()
                if (discardPreparation) controller.signal.removeEventListener('abort', discardPreparation)
              }, goalAuthority ?? subscriptionAuthority)
            } finally {
              if (subscriptionDecision && !deliveryState.inputStarted) discardPreparation?.()
              if (discardPreparation) controller.signal.removeEventListener('abort', discardPreparation)
            }
          }
        }
      }
    } catch (error) {
      if (subscriptionDecision && !deliveryState.inputStarted && isCurrent()) {
        if (subscriptionDecision.action === 'pause') this.pauseWithReason(loopId, 'source-changed')
        else this.deferCheck(loopId, Math.max(checkAt, this.now()))
        outcome = 'skipped'
      } else outcome = dispatched && !(error instanceof AutomaticInputNotDispatchedError && claim.loop.lastOutcome !== 'unknown') ? 'unknown' : 'skipped'
      this.patch(claim.loop.loopId, { lastDecision: error instanceof Error ? error.message : String(error) })
    } }
    if (preparationSaveFailure) throw preparationSaveFailure.error
    const current = this.scheduler.get(claim.loop.loopId)
    if (current) {
      const { pendingCompletion: _, ...settled } = current
      if (outcome === 'not-applied' && (current.taskSource?.kind === 'goal' || pending?.restoredFrom !== undefined)) {
        this.scheduler.replace(current.loopId, { ...settled, lastOutcome: 'skipped', lastDecision: 'Core confirmed that the original automatic input was not delivered.' })
      } else if (outcome === 'not-applied' && current.lastInputRef && this.advanceAfterRefusedOccurrence(settled, current.lastInputRef)) {
        this.scheduler.replace(current.loopId, settled)
      } else if (outcome === 'unknown' || outcome === 'not-applied') {
        if (current.status === 'active') this.pauseWithReason(current.loopId, 'input-unconfirmed')
        this.patch(current.loopId, { lastOutcome: 'unknown', ...(outcome === 'not-applied' ? {
          lastDecision: 'Core confirmed this occurrence was not delivered. Its exact input receipt is retained for recovery.',
        } : {}) })
      }
      else {
        if (outcome === 'skipped' && newCheckInClaim) {
          this.clearUnsentFollowUp(settled, checkAt)
          settled.lastDecision = 'This follow-up was not delivered. The original due occurrence remains available.'
        }
        if (outcome === 'sent') {
          Object.assign(settled, confirmedGoalChecks(pending))
          if (current.taskSource && settled.lastDecision) settled.lastDecision += ' Host accepted the request; a new Agent turn is not yet confirmed.'
          else delete settled.lastDecision
          if (isAgentSchedule(current) && pending?.futureIntent) {
            this.completeScheduledOccurrence(settled, pending.futureIntent.occurrenceAt, checkAt)
          }
        }
        this.scheduler.replace(current.loopId, { ...settled, lastOutcome: outcome, ...(outcome === 'sent' && pending && pending.restoredFrom === undefined ? { lastCompletionId: pending.id } : {}) })
      }
    }
    if (isAgentSchedule(claim.loop) && !dispatched && this.require(loopId).status === 'active') {
      await this.saveBeforeDispatch(loopId, checkAt)
      this.deferredChecks.delete(loopId)
      for (const listener of this.listeners) listener(this.require(loopId))
    } else await this.persist(claim.loop.loopId)
  }

  private async runMoteWork(loop: ContinuousProgressLoop, work: NonNullable<ContinuousProgressLoop['moteWork']> | WorkspaceScheduleThread,
    checkAt: number, delivery: ActiveDelivery): Promise<void> {
    const { loopId, nextCheckAt: occurrenceAt } = loop
    const internal = work.kind === 'internal' || work.kind === 'workspace'
    const owner = this.moteWorkOwner
    const threads = this.moteThreads
    if (internal ? !threads : !owner) return
    const operationId = `scheduled/${loopId}/${occurrenceAt}`
    const rechecking = internal && loop.pendingCompletion?.operationId === operationId
    const latest = rechecking ? latestScheduleOccurrence(loop, checkAt) : occurrenceAt
    const assertCurrent = async () => {
      // Core can retain this authority beyond the active check that submitted the wait.
      if (!this.running || delivery.controller.signal.aborted || this.require(loopId).status !== 'active' ||
          this.require(loopId).pendingCompletion?.operationId !== operationId) throw new AgentMuxError(
        'This original Mote occurrence is no longer active.', 'CONTROL_REQUEST_CONFLICT')
    }
    let sourceDecision: Exclude<MaintenanceSourceDecision, { action: 'continue' }> | undefined
    const authorizeNewInput = loop.subscription ? async () => {
      const source = await this.subscriptionSource(loop)
      await assertCurrent()
      if (source.action !== 'continue') {
        sourceDecision = source
        throw new AgentMuxError(source.reason, 'SCHEDULE_DEFINITION_UNAVAILABLE')
      }
    } : undefined
    const prompt = scheduleDefinitionPrompt(loop)
    // Only a successfully saved preparation can be reused by the next check.
    const prepare = async (patch: Partial<ContinuousProgressLoop>) => {
      const prior = this.require(loopId)
      this.patch(loopId, patch)
      const saving = this.require(loopId)
      try { await this.saveRecords([saving]) }
      catch (error) {
        if (isDeepStrictEqual(this.scheduler.get(loopId), saving)) this.scheduler.replace(loopId, prior)
        throw error
      }
    }
    if (!rechecking) await prepare({ pendingCompletion: { id: operationId, operationId, prompt, ...(internal && { threadInput: null }) }, lastTickId: operationId, lastTickAt: checkAt })
    try {
      await assertCurrent()
      let targetAgentId = loop.targetAgentId
      if (!targetAgentId && (loop.threadMigration || loop.threadSpace) && this.automationAgents) {
        const current = await this.automationAgents.resolve({ sessionId: loop.agentSessionId })
        if (current.target.hostId !== loop.hostId || current.target.workspacePath !== loop.workspacePath)
          throw new AgentMuxError('The original schedule execution scope is unconfirmed.', 'AGENT_IDENTITY_UNCONFIRMED')
        targetAgentId = current.agentId
        await assertCurrent()
        await prepare({ targetAgentId })
      }
      const occurrence = { scheduleId: loopId, occurrenceAt, operationId, ...(loop.lastMotePublication ? { previous: loop.lastMotePublication } : {}) }
      let publication: Omit<MoteWorkPublication, 'operationId' | 'occurrenceAt'>
      if (internal) {
        const original = this.require(loopId)
        const result = await threads!.dispatch(work, prompt, {
          ...occurrence, ...optionalInputEpoch(loop.inputEpoch),
          ...(delivery.preparation && { preparation: delivery.preparation }),
          ...(original.pendingCompletion?.threadInput !== undefined && { threadInput: original.pendingCompletion.threadInput }),
          checkpoint: async (threadInput, action) => {
            if (action === 'release') {
              const pending = this.require(loopId).pendingCompletion
              if (pending?.operationId === operationId && isDeepStrictEqual(pending.threadInput, threadInput))
                await prepare({ pendingCompletion: { ...pending, threadInput: null } })
              return
            }
            await assertCurrent()
            await prepare({ pendingCompletion: { ...this.require(loopId).pendingCompletion!, threadInput } })
            await assertCurrent()
          },
          ...(rechecking && { recheck: latest > occurrenceAt ? 'overdue' : 'pending' })
        }, assertCurrent,
          Boolean(loop.subscription), loop.workspacePath, authorizeNewInput, loop.threadMigration || loop.threadSpace ? loop.agentSessionId : undefined,
          targetAgentId, undefined, () => { delivery.inputStarted = true })
        if ('advance' in result) {
          if (!this.running || delivery.controller.signal.aborted || !isDeepStrictEqual(this.scheduler.get(loopId), original)) return
          const { pendingCompletion: _preparation, ...prior } = original
          const unprepared = result.advance === 'unprepared'
          delivery.inputStarted = false
          this.deferredChecks.delete(loopId)
          this.scheduler.replace(loopId, { ...prior, nextCheckAt: latest, lastOutcome: unprepared ? 'skipped' : 'unknown',
            lastDecision: unprepared ? 'Missed unprepared occurrences; only the latest due occurrence is eligible.'
              : 'The retired Run’s delivery remains unconfirmed in history. Checking the latest independent occurrence.' })
          // The latest occurrence can have a different destination and needs its own durable preparation.
          return this.runMoteWork(this.require(loopId), work, checkAt, delivery)
        }
        publication = result
      } else {
        delivery.inputStarted = true
        publication = await owner!.dispatch(work, prompt, occurrence, assertCurrent)
      }
      const { pendingCompletion: _, ...settled } = this.require(loopId)
      const status = settled.status
      this.completeScheduledOccurrence(settled, occurrenceAt, checkAt)
      if (status !== 'active' && settled.status === 'active') settled.status = status
      settled.lastDecision = internal ? 'The original Thread accepted this occurrence.'
        : 'The assignment was saved in its original conversation. Read that message for member delivery.'
      this.scheduler.replace(loopId, { ...settled, lastOutcome: 'sent', lastMotePublication: { ...publication, operationId, occurrenceAt } })
      this.deferredChecks.delete(loopId)
    } catch (error) {
      if (rechecking && delivery.controller.signal.aborted) return
      const current = this.require(loopId)
      const lastDecision = error instanceof Error ? error.message : String(error)
      let sourceHandled = false
      if (sourceDecision && current.status === 'active') {
        if (sourceDecision.action === 'pause') this.pauseWithReason(loopId, 'source-changed')
        else this.deferCheck(loopId, checkAt)
        this.patch(loopId, { lastDecision: sourceDecision.reason })
        sourceHandled = true
      }
      const afterSource = this.require(loopId)
      if (error instanceof ManualInputYield && afterSource.pendingCompletion?.operationId === operationId) {
        this.patch(loopId, { lastOutcome: 'skipped', lastDecision })
        this.deferCheck(loopId, checkAt)
      } else if (!delivery.inputStarted && afterSource.status !== 'active' &&
          afterSource.pendingCompletion?.operationId === operationId) {
        const settled = await this.reconcileCancelledMoteOccurrence(afterSource, work, occurrenceAt, operationId)
        if (settled) this.deferredChecks.delete(loopId)
      } else if (!sourceHandled && internal && error instanceof AutomaticInputNotDispatchedError && afterSource.status === 'active') {
        const { pendingCompletion: _, ...settled } = afterSource
        const { lastOccurrenceAt } = settled
        this.completeScheduledOccurrence(settled, occurrenceAt, checkAt)
        if (lastOccurrenceAt === undefined) delete settled.lastOccurrenceAt
        else settled.lastOccurrenceAt = lastOccurrenceAt
        this.scheduler.replace(loopId, { ...settled, lastOutcome: 'skipped', lastDecision })
        this.deferredChecks.delete(loopId)
      } else if (!sourceHandled) {
        if (afterSource.status === 'active') this.deferCheck(loopId, checkAt)
        if (rechecking && afterSource.lastOutcome === 'unknown' && afterSource.lastDecision === lastDecision) return
        this.patch(loopId, { lastOutcome: 'unknown', lastDecision })
      }
    }
    await this.persist(loopId)
  }

  private async reconcileCancelledMoteOccurrence(loop: ContinuousProgressLoop,
    work: NonNullable<ContinuousProgressLoop['moteWork']> | WorkspaceScheduleThread, occurrenceAt: number, operationId: string): Promise<boolean> {
    const retainUnknown = (lastDecision: string): boolean => {
      const current = this.require(loop.loopId)
      if (current.pendingCompletion?.operationId !== operationId) return false
      this.patch(loop.loopId, { lastOutcome: 'unknown', lastDecision })
      return true
    }
    const settleSkipped = (lastDecision: string): boolean => {
      const current = this.require(loop.loopId)
      if (current.pendingCompletion?.operationId !== operationId) return false
      const { pendingCompletion: _, ...settled } = current
      this.scheduler.replace(loop.loopId, { ...settled, lastOutcome: 'skipped', lastDecision })
      return true
    }
    const threads = this.moteThreads
    if (!threads || (work.kind !== 'internal' && work.kind !== 'workspace') ||
        !loop.pendingCompletion || loop.pendingCompletion.operationId !== operationId)
      return retainUnknown(`The original Mote occurrence ${operationId} remains unconfirmed after cancellation. Its original operation is retained.`)
    let saved: ReturnType<ScheduleThreads['inspectOccurrence']>
    let reconciled: ReturnType<ScheduleThreads['reconcileOccurrence']> extends Promise<infer Result> ? Result : never
    try {
      saved = threads.inspectOccurrence(loop.loopId, occurrenceAt)
      reconciled = await threads.reconcileOccurrence(loop.loopId, occurrenceAt)
    } catch {
      return retainUnknown(`The original Mote occurrence ${operationId} could not be reconciled after cancellation. Its original operation is retained.`)
    }
    const occurrence = reconciled ?? saved
    if (occurrence?.refused) {
      return settleSkipped('Core confirmed that the original Mote occurrence was not applied.')
    }
    if (occurrence?.accepted)
      return retainUnknown(`Core accepted the original Mote occurrence ${operationId}; its original operation is retained for inspection.`)
    if (occurrence?.agentSessionId || loop.pendingCompletion.threadInput)
      return retainUnknown(`The original Mote occurrence ${operationId} has a durable Thread claim, but Core delivery is unconfirmed. Its original operation is retained.`)
    if (threads.isDispatching(work, loop.loopId, occurrenceAt))
      return retainUnknown(`Another Thread owner is still reconciling the original Mote occurrence ${operationId}. Its original operation is retained.`)
    return settleSkipped('The original Mote occurrence was cancelled before Core submission.')
  }

  private completeScheduledOccurrence(loop: ContinuousProgressLoop, occurrenceAt: number, now: number): void {
    const nextDue = nextScheduleOccurrence(loop, occurrenceAt, now)
    loop.lastOccurrenceAt = occurrenceAt
    loop.nextCheckAt = nextDue ?? loop.nextCheckAt
    if (nextDue === null && loop.everyMs !== undefined && loop.status !== 'stopped') {
      loop.pause = this.pauseFacts(loop, 'timing-unrepresentable')
      loop.status = 'paused'
    } else if (nextDue === null) loop.status = 'stopped'
    loop.lastDecision = nextDue === null && loop.everyMs !== undefined
      ? 'Host accepted the original message; the next occurrence is unrepresentable. Inspect the original arrangement.'
      : 'Host accepted the original future message; a new Agent turn is not yet confirmed.'
  }

  private clearUnsentFollowUp(loop: ContinuousProgressLoop, claimAt: number): void {
    if (loop.checkInState?.unanswered?.claimAt !== claimAt) return
    const { unanswered: _, ...state } = loop.checkInState
    loop.checkInState = state
  }

  private advanceAfterRefusedOccurrence(loop: ContinuousProgressLoop, reference: NonNullable<ContinuousProgressLoop['lastInputRef']>): boolean {
    const occurrenceAt = reference.futureIntent.occurrenceAt
    const nextDue = nextScheduleOccurrence(loop, occurrenceAt, occurrenceAt)
    if (nextDue === null) return false
    this.clearUnsentFollowUp(loop, reference.preparedAt)
    loop.nextCheckAt = nextDue
    loop.lastOutcome = 'skipped'
    loop.lastDecision = 'Core confirmed this occurrence was not delivered. The original repeating arrangement can continue.'
    return true
  }

  /** The exact original input can settle even while its Goal or current Run is ineligible. */
  private async reconcileLoopInput(loop: ContinuousProgressLoop, checkAt: number, signal: AbortSignal): Promise<void> {
    const current = () => this.running && !signal.aborted && isDeepStrictEqual(this.scheduler.get(loop.loopId), loop)
    if (!current()) return
    const pending = loop.pendingCompletion!
    const outcome = await this.onTick(loop, pending.operationId, current, signal).catch(() => 'unknown' as const)
    if (!current()) return
    if (outcome !== 'sent' && outcome !== 'not-applied') {
      // An explicit resume can recheck the original receipt. It cannot release an unresolved input.
      if (loop.taskSource?.kind === 'goal' && loop.status === 'active') {
        this.pauseWithReason(loop.loopId, 'input-unconfirmed')
        this.patch(loop.loopId, { lastDecision: `Delivery of original Goal input ${pending.operationId} is unconfirmed. Its receipt will be checked again. Manual input remains available.` })
        await this.persist(loop.loopId)
      }
      this.deferCheck(loop.loopId, checkAt)
      return
    }
    const { pendingCompletion: _, ...rest } = loop
    const settled: ContinuousProgressLoop = { ...rest, lastOutcome: outcome === 'sent' ? 'sent' : 'skipped',
      ...(outcome === 'sent' ? confirmedGoalChecks(pending) : {}),
      ...(outcome === 'sent' && pending.restoredFrom === undefined ? { lastCompletionId: pending.id } : {}) }
    if (loop.pause?.reason === 'input-unconfirmed') settled.lastDecision = outcome === 'sent'
      ? 'The original automatic input was confirmed.' : 'Core confirmed that the original automatic input was not delivered.'
    const goal = loop.taskSource?.kind === 'goal'
    if (!goal && loop.status === 'paused' && loop.pause?.reason === 'input-unconfirmed') {
      delete settled.pause
      settled.status = 'active'
      settled.nextCheckAt = this.now() + loop.intervalMs
    }
    this.scheduler.replace(loop.loopId, settled)
    try { await this.saveRecords([settled]) }
    catch (error) {
      if (isDeepStrictEqual(this.scheduler.get(loop.loopId), settled)) this.scheduler.replace(loop.loopId, loop)
      throw error
    }
    this.deferredChecks.delete(loop.loopId)
    if (goal) {
      const source = await this.goalSource(settled)
      if (isDeepStrictEqual(this.scheduler.get(loop.loopId), settled)) await this.applyGoalSource(settled, source)
    }
    for (const listener of this.listeners) listener(this.require(loop.loopId))
  }

  /** Settle the held occurrence from the original Core record or a committed Run cut. */
  private async reconcileScheduledInput(loop: ContinuousProgressLoop, checkAt: number, signal: AbortSignal): Promise<void> {
    const owner = this.maintenanceOwner
    const current = () => this.running && !signal.aborted && !this.mutations.has(loop.loopId) &&
      isDeepStrictEqual(this.scheduler.get(loop.loopId), loop)
    const defer = () => { if (current()) this.deferCheck(loop.loopId, Math.max(checkAt, this.now())) }
    if (!current()) return
    const pending = loop.pendingCompletion!, reference = loop.lastInputRef!, inputs = this.futureInputs
    if (!inputs?.inspectInput || !inputs.inspectFutureIntent) return
    let reading: ContinuousProgressInputReading | undefined
    let unclaimedAfterRunChange = false
    try {
      reading = await awaitUntilCancelled(() => inputs.inspectInput!(loop), signal)
      if (!current()) return
      if (!reading || !isDeepStrictEqual(reading.reference, reference) ||
          reading.status === 'confirmed' && reading.delivery === 'unconfirmed') { defer(); return }
      if (loop.managedSource && (!owner || (await awaitUntilCancelled(() => owner.qualify(loop), signal)).action !== 'continue' || owner !== this.maintenanceOwner)) { defer(); return }
      const definition = await awaitUntilCancelled(() => inputs.inspectFutureIntent!(scheduleOccurrenceIntent(loop)), signal)
      if (!definition.active) { defer(); return }
      if (reading.status === 'unconfirmed') {
        if (!current() || !inputs.supersededInputWasUnclaimed) { defer(); return }
        unclaimedAfterRunChange = await awaitUntilCancelled(() => inputs.supersededInputWasUnclaimed!(loop, signal), signal)
        if (!unclaimedAfterRunChange) { defer(); return }
      }
    } catch { defer(); return }
    if (!current() || loop.managedSource && owner !== this.maintenanceOwner) return
    const { pendingCompletion: _, pause: __, ...rest } = loop
    const settled: ContinuousProgressLoop = { ...rest, status: 'active' }
    const occurrenceAt = reference.futureIntent.occurrenceAt
    if (unclaimedAfterRunChange) {
      this.clearUnsentFollowUp(settled, reference.preparedAt)
      settled.lastOutcome = 'skipped'
      settled.lastDecision = 'The prior Run never claimed this input. The original occurrence remains due on the recovered Agent.'
    } else if (reading.delivery === 'not-applied') {
      // Core already reserved this occurrence. The next one is distinct;
      // a one-shot arrangement still needs an explicit recovery decision.
      if (!this.advanceAfterRefusedOccurrence(settled, reference)) { defer(); return }
    } else {
      settled.lastOutcome = 'sent'
      settled.lastCompletionId = pending.id
      this.completeScheduledOccurrence(settled, occurrenceAt, Math.max(checkAt, this.now()))
    }
    this.scheduler.replace(loop.loopId, settled)
    try { await this.saveRecords([settled]) }
    catch (error) {
      // A failed settlement keeps the original reference. A later persisted
      // pause or cancellation wins over an older attempted settlement.
      if (isDeepStrictEqual(this.scheduler.get(loop.loopId), settled)) this.scheduler.replace(loop.loopId, loop)
      defer()
      throw error
    }
    this.deferredChecks.delete(loop.loopId)
    for (const listener of this.listeners) listener(this.require(loop.loopId))
  }

  private cancelDelivery(loopId: string, reason?: Error): void {
    this.deferredChecks.delete(loopId)
    for (const controller of this.activations.get(loopId) ?? []) controller.abort(reason)
    this.initialDeliveries.get(loopId)?.abort(reason)
    this.activeDeliveries.get(loopId)?.controller.abort(reason)
  }
  /** Only a real owner transition creates an onset. An old already-paused record has no invented history. */
  private pauseFacts(loop: ContinuousProgressLoop, reason: ContinuousProgressPauseReason): ContinuousProgressPause {
    if (loop.status === 'active') return { reason, episodeId: mintObjectId(), pausedAt: this.now() }
    if (loop.pause) return reason === 'manual' || loop.pause.reason === 'goal-wait' ||
      loop.pause.reason === 'input-unconfirmed' && !loop.pendingCompletion || loop.taskSource?.kind === 'goal' &&
      loop.initialDelivery?.state !== 'confirmed' && loop.pause.reason === 'preparation' ? { ...loop.pause, reason } : loop.pause
    return { reason }
  }
  private pauseWithReason(loopId: string, reason: ContinuousProgressPauseReason): void {
    const loop = this.require(loopId)
    if (loop.status !== 'stopped') this.patch(loopId, { status: 'paused', pause: this.pauseFacts(loop, reason) })
  }
  private patch(loopId: string, patch: Partial<ContinuousProgressLoop>): void {
    const loop = this.scheduler.get(loopId)
    if (loop) {
      const next = { ...loop, ...patch, ...(isAgentSchedule(loop) && loop.status === 'stopped' ? { status: 'stopped' as const } : {}) }
      if (next.status === 'active' && patch.status === 'active') delete next.pause
      this.scheduler.replace(loopId, next)
    }
  }
}
