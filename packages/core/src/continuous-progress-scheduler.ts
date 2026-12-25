import { dequal } from 'dequal'
import { AutomationClock } from '@agentmux/cadence'
import type { MotePreferencesTarget } from './mote/preferences.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { optionalInputEpoch } from './agent-prompt-condition.js'
export * from './continuous-progress-definition.js'
import type { ContinuousProgressDefinition, ContinuousProgressGuidanceAdoption } from './continuous-progress-definition.js'
import type { ContinuousProgressInputReference } from './continuous-progress-input.js'
import { mintObjectId } from './object-id.js'
import { AgentMuxError } from './errors.js'
import type { AgentPromptCondition } from './agent-prompt-condition.js'
import { normalizeScheduleDisplayTitle, parseAgentScheduleTiming, type AgentScheduleCalendar, type AgentScheduleCheckInPolicy, type AgentScheduleCheckInState, type AgentScheduleTiming } from './agent-schedule.js'

/** Canonical receipt digest for the complete original progress request. */
export function continuousProgressRequestDigest(input: unknown): string {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, v]) => [key, canonical(v)])) : value
  return Array.from(sha256(new TextEncoder().encode(JSON.stringify(canonical(input)))), byte => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * A directory-backed space ID embeds its private absolute path. Use this
 * opaque equality key in Automation inventory and Mote scopes only.
 * It is not authority to read the Home or to resolve a resource.
 */
export function automationHomeRef(spaceId: string): string {
  return 'home-' + continuousProgressRequestDigest(['automation.home.v1', spaceId])
}

export type ContinuousProgressTarget = {
  hostId: string
  agentSessionId: string
  providerId: string
  workspacePath: string
}

/** The original owner confirmed this execution address currently represents the Agent. */
export type AutomationAgentScope = { agentId: string; target: ContinuousProgressTarget }

export function sameContinuousProgressTarget(left: ContinuousProgressTarget, right: ContinuousProgressTarget): boolean {
  return left.hostId === right.hostId && left.agentSessionId === right.agentSessionId &&
    left.providerId === right.providerId && left.workspacePath === right.workspacePath
}

export type ContinuousProgressCreation = {
  target: ContinuousProgressTarget
  intervalMs: number
  prompt: string
  taskSource?: Exclude<ContinuousProgressTaskSource, { kind: 'goal' }>
  operationId: string
  inputEpoch?: string
}

/** Confirmation for the original target only. It conveys no live execution or control authority. */
export type ProgressCreationReceipt = { target: ContinuousProgressTarget; operationId: string; requestDigest: string }

export function isOriginalProgressCreation(loop: ContinuousProgressLoop, target: ContinuousProgressTarget, operationId?: string): boolean {
  return operationId !== undefined && loop.creationOperationId === operationId && !isAgentSchedule(loop) &&
    loop.taskSource?.kind !== 'goal' && sameContinuousProgressTarget(loop.originalAutomationTarget ?? loop, target)
}

export function progressCreationMatches(loop: ContinuousProgressLoop | ProgressCreationReceipt, request: ContinuousProgressCreation): boolean {
  if ('requestDigest' in loop) return loop.operationId === request.operationId && sameContinuousProgressTarget(loop.target, request.target) &&
    loop.requestDigest === continuousProgressRequestDigest(request)
  if (!isOriginalProgressCreation(loop, request.target, request.operationId) || !dequal(loop.taskSource, request.taskSource)) return false
  // A saved update changes the live settings. Only the original digest can confirm the pre-edit values.
  if ((!loop.lastMutation || !loop.creationRequestDigest) && (loop.prompt !== request.prompt || loop.intervalMs !== request.intervalMs)) return false
  // After transfer the execution epoch belongs to the recipient. The digest still binds the original request.
  if (!loop.originalAutomationTarget && loop.inputEpoch !== request.inputEpoch) return false
  return loop.creationRequestDigest === undefined ? !loop.originalAutomationTarget
    : loop.creationRequestDigest === continuousProgressRequestDigest(request)
}

export function matchesAutomationTarget(loop: ContinuousProgressLoop, target: ContinuousProgressTarget, scope?: AutomationAgentScope): boolean {
  if (loop.targetAgentId === undefined) return sameContinuousProgressTarget(loop, target)
  return scope?.agentId === loop.targetAgentId && sameContinuousProgressTarget(scope.target, target) &&
    loop.hostId === target.hostId && loop.workspacePath === target.workspacePath
}

/** Host-selected read-only source locator; Core does not interpret its business lifecycle. */
export type ContinuousProgressGoalSource = { kind: 'goal'; goalId: string; alignmentRevision: number; workRound?: number }
export type ContinuousProgressTaskSource = { kind?: 'feature'; root: string; ownerId: string; readerPath: string } | ContinuousProgressGoalSource

/** Facts recorded by the original arrangement owner, never inferred from its explanation. */
const pauseReasons = ['manual', 'source-disabled', 'source-changed', 'goal-wait', 'execution-ended', 'preparation', 'input-unconfirmed', 'persistence-unconfirmed', 'timing-unrepresentable'] as const
export type ContinuousProgressPauseReason = typeof pauseReasons[number]
export type ContinuousProgressPause = {
  reason: ContinuousProgressPauseReason
  /** Missing on older, already-paused records whose original transition is unknown. */
  episodeId?: string
  pausedAt?: number
}
export function validateContinuousProgressPause(value: unknown): asserts value is ContinuousProgressPause {
  const p = value as ContinuousProgressPause | null
  if (!p || typeof p !== 'object' || Array.isArray(p) ||
    Object.keys(p).some(key => !['reason', 'episodeId', 'pausedAt'].includes(key)) ||
    !pauseReasons.includes(p.reason) ||
    (p.episodeId === undefined) !== (p.pausedAt === undefined) ||
    p.episodeId !== undefined && (typeof p.episodeId !== 'string' || !p.episodeId.trim() || /[\0\r\n]/u.test(p.episodeId)) ||
    p.pausedAt !== undefined && (!Number.isSafeInteger(p.pausedAt) || p.pausedAt < 0 || p.episodeId === undefined)) {
    throw new AgentMuxError('Original arrangement pause facts are invalid.', 'CONTROL_PROTOCOL_ERROR')
  }
}

export type ScheduleCreator = Pick<ContinuousProgressTarget, 'hostId' | 'agentSessionId'>

export type ScheduleOccurrenceOverride = { originalAt: number; at: number | null }
export type ScheduleOccurrenceOverrides = {
  anchorAt: number
  entries: readonly ScheduleOccurrenceOverride[]
}

export type ContinuousProgressLoop = ContinuousProgressTarget & {
  /** Stable Agent associated with this arrangement. Target fields describe execution or historic input attribution. */
  targetAgentId?: string
  /** Original selector for creation and pre-Thread input history, once an Agent transfer changes execution. */
  originalAutomationTarget?: ContinuousProgressTarget
  /** Frozen by the original arrangement request; automatic ticks never refresh it. */
  inputEpoch?: string
  /** Original platform reading context captured by the Host before freezing this managed arrangement. */
  managedScheduleNote?: string
  managedSource?: import('./automatic-input-source.js').AutomaticInputSource
  subscription?: import('./agent-schedule-plugin.js').SavedScheduleSubscription
  moteWork?: import('./mote/scheduled-work.js').MoteScheduledWork
  lastMotePublication?: import('./mote/scheduled-work.js').MoteWorkPublication
  /** Standalone Thread in the exact original execution Space. */
  threadSpace?: import('./mote/preferences.js').MotePreferencesTarget
  threadMigration?: import('./public-rpc-schedules.js').ScheduleThreadMigration
  threadPromptRevisions?: readonly import('./public-rpc-schedules.js').ScheduleThreadPromptRevision[]
  taskSource?: ContinuousProgressTaskSource
  /** Additional user instruction for future Goal occurrences. */
  goalInstruction?: string
  loopId: string
  calendar?: AgentScheduleCalendar
  occurrenceOverrides?: ScheduleOccurrenceOverrides
  afterMs?: number
  everyMs?: number
  checkIn?: AgentScheduleCheckInPolicy
  checkInState?: AgentScheduleCheckInState
  revision?: number
  creationOperationId?: string
  /** Immutable original schedule request, independent of later interval or guidance changes. */
  creationRequestDigest?: string
  /** Original authenticated author of a saved schedule, independent of its executor. */
  createdByAgent?: ScheduleCreator
  /** Original action processing is separate from any Native input receipt. */
  lastMutation?: { operationId: string; action: 'pause' | 'resume' | 'cancel' | 'stop' | 'check'; expectedRevision: number; requestDigest?: string; phase?: 'prepared' | 'settled' } | { operationId: string; action: 'update'; expectedRevision: number; requestDigest: string }
  /** Initial input is saved in this same loop before the original input queue may send. */
  initialDelivery?: { operationId: string; prompt: string; goalResultCheck?: string; goalRecoveryCheck?: string; condition: AgentPromptCondition; state: 'prepared' | 'unknown' | 'confirmed'; startedAt: number }
  futureIntentId?: string
  currentDefinition?: ContinuousProgressDefinition
  guidanceAdoptions?: ContinuousProgressGuidanceAdoption[]
  /** Last prepared original input; later checks and definition changes do not redirect it. */
  lastInputRef?: ContinuousProgressInputReference
  lastOccurrenceAt?: number
  intervalMs: number
  prompt: string
  displayTitle?: string
  nextCheckAt: number
  status: 'active' | 'paused' | 'stopped'
  /** Absent means the original pause cause/onset is unknown; reads never backfill it. */
  pause?: ContinuousProgressPause
  pendingCompletion?: {
    id: string
    operationId: string
    threadInput?: ContinuousProgressInputReference['inputKey'] | null
    condition?: AgentPromptCondition
    inputByte?: number
    goalResultCheck?: string
    goalRecoveryCheck?: string
    /** First-claim content, kept with the operation through unknown delivery and cold resume. */
    prompt?: string
    agentMuxNote?: string
    futureIntent?: { intentId: string; occurrenceAt: number }
    restoredFrom?: string
  }
  /** Opaque delivery basis of the last confirmed Goal evidence request in this authorization. */
  lastGoalResultCheck?: string
  lastGoalRecoveryCheck?: string
  lastCompletionId?: string
  /** Last claimed tick; durability may be unconfirmed. Read-only checks create no claim. */
  lastTickId?: string
  lastOutcome?: 'sent' | 'skipped' | 'unknown'
  /** Last recorded check; later identical busy observations need not rewrite it. */
  lastTickAt?: number
  lastDecision?: string
}

/** The original scheduler and the read model use the same frozen delivery predicate. */
export function hasHeldLoopInput(loop: Readonly<ContinuousProgressLoop>): boolean {
  return loop.lastOutcome === 'unknown' && loop.pendingCompletion?.condition !== undefined &&
    (loop.pendingCompletion.restoredFrom !== undefined || loop.taskSource?.kind === 'goal' && loop.initialDelivery?.state === 'confirmed')
}

export function heldGoalInput(loop: Readonly<ContinuousProgressLoop>): string | undefined {
  if (loop.taskSource?.kind === 'goal' && loop.status === 'paused' && loop.pause?.reason === 'input-unconfirmed' &&
      loop.initialDelivery?.state === 'confirmed' && hasHeldLoopInput(loop)) return loop.pendingCompletion?.operationId
}

/** Compact Goal projection. The exact Loop record remains on its original scheduler. */
export function goalLoopSummary(loop: ContinuousProgressLoop) {
  if (loop.taskSource?.kind !== 'goal' || loop.status === 'stopped' || loop.revision === undefined) return
  const state = loop.status === 'active' ? 'running' : loop.pause?.reason === 'manual' ? 'paused' : 'waiting'
  return { loopId: loop.loopId, revision: loop.revision, state,
    ...(loop.status === 'paused' && loop.pause ? { pauseReason: loop.pause.reason } : {}),
    ...(heldGoalInput(loop) !== undefined ? { canCheckDelivery: true as const } : {}) } as const
}
export type GoalLoopSummary = NonNullable<ReturnType<typeof goalLoopSummary>>

export function readGoalLoopSummary(value: unknown): GoalLoopSummary | undefined {
  const loop = value as GoalLoopSummary | undefined
  if (!loop || typeof loop.loopId !== 'string' || !loop.loopId.length || !Number.isSafeInteger(loop.revision) ||
      loop.revision < 1 || !['running', 'paused', 'waiting'].includes(loop.state)) return
  const reason = loop.pauseReason
  const valid = reason && pauseReasons.includes(reason) && (reason === 'manual' ? loop.state === 'paused' : loop.state === 'waiting')
  return { loopId: loop.loopId, revision: loop.revision, state: loop.state,
    ...(valid ? { pauseReason: reason } : {}),
    ...(valid && reason === 'input-unconfirmed' && loop.canCheckDelivery === true ? { canCheckDelivery: true } : {}) }
}

/** Distinguish saved future messages from completion-driven Goal/interval loops. */
export function isAgentSchedule(loop: Pick<ContinuousProgressLoop, 'calendar' | 'afterMs' | 'everyMs'>): boolean {
  return loop.calendar !== undefined || loop.afterMs !== undefined || loop.everyMs !== undefined
}

export type AutomationNameKind = 'once' | 'calendar' | 'loop' | 'progress' | 'heartbeat' | 'check-in' | 'goal' | 'group' | 'direct'

/** Existing Agent-created calendar rules use their original civil time instead of a number. */
export function usesAutomationCalendarCaption(loop: Readonly<ContinuousProgressLoop>): loop is Readonly<ContinuousProgressLoop> & {
  calendar: AgentScheduleCalendar; createdByAgent: ScheduleCreator; checkIn?: never; displayTitle?: never; subscription?: never
} {
  return !!loop.createdByAgent && !!loop.calendar && !loop.checkIn && loop.displayTitle === undefined && !loop.subscription
}

/** Stable rule family for public naming, independent of delivery state or message text. */
export function automationNameKind(loop: Readonly<ContinuousProgressLoop>): AutomationNameKind {
  if (loop.taskSource?.kind === 'goal') return 'goal'
  if (loop.managedSource) return 'heartbeat'
  if (loop.checkIn) return 'check-in'
  if (loop.moteWork?.kind === 'group' || loop.moteWork?.kind === 'direct') return loop.moteWork.kind
  if (loop.afterMs !== undefined || loop.calendar?.kind === 'once') return 'once'
  if (loop.calendar) return 'calendar'
  return loop.everyMs !== undefined ? 'loop' : 'progress'
}

export type ContinuousProgressSchedulerOptions = {
  now?: () => number
  id?: () => string
}

type ScheduleOrder = Map<string, number>
type SchedulePosition = readonly [id: string, ordinal: number]

export type ContinuousProgressScheduleScope = {
  creationOperationId?: string
  target?: Pick<ContinuousProgressTarget, 'hostId' | 'agentSessionId'>
  targetAgentId?: string
  directory?: Pick<ContinuousProgressTarget, 'hostId' | 'workspacePath'>
  mote?: { target: MotePreferencesTarget; managedSourceId?: string; directoryPaths?: readonly string[] }
}

function firstScheduleAfter(entries: readonly SchedulePosition[], ordinal: number): number {
  let left = 0, right = entries.length
  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (entries[middle]![1] <= ordinal) left = middle + 1
    else right = middle
  }
  return left
}

/** Provider-neutral durable loop clock. Hosts persist returned loop records and perform observations. */
export class ContinuousProgressScheduler {
  private readonly now: () => number
  private readonly id: () => string
  private readonly clock: AutomationClock
  private readonly moteLoops = new Map<string, ScheduleOrder>()
  private loops = new Map<string, ContinuousProgressLoop>()
  private readonly scheduledLoops = new Set<string>()
  private readonly directoryLoops = new Map<string, ScheduleOrder>()
  private readonly sourceLoops = new Map<string, ScheduleOrder>()
  private readonly targetLoops = new Map<string, ScheduleOrder>()
  private readonly agentLoops = new Map<string, ScheduleOrder>()
  private readonly creationLoops = new Map<string, ScheduleOrder>()
  private readonly unnamedLoops = new Map<string, ScheduleOrder>()
  private readonly nameIndexes = new Map<string, number>()
  private readonly pendingNameGroups = new Set<string>()
  private order: ScheduleOrder = new Map()
  private readonly orderedIndexes = new WeakMap<ScheduleOrder, SchedulePosition[]>()

  constructor(options: ContinuousProgressSchedulerOptions = {}) {
    this.now = options.now ?? Date.now
    this.id = options.id ?? mintObjectId
    this.clock = new AutomationClock(this.id)
    this.orderedIndexes.set(this.order, [])
  }

  restore(records: readonly ContinuousProgressLoop[]): void {
    this.loops = new Map(records.map((record) => [record.loopId, structuredClone(record)]))
    this.moteLoops.clear()
    this.directoryLoops.clear()
    this.targetLoops.clear()
    this.agentLoops.clear()
    this.creationLoops.clear()
    this.sourceLoops.clear()
    this.scheduledLoops.clear()
    this.unnamedLoops.clear()
    this.nameIndexes.clear()
    this.pendingNameGroups.clear()
    this.order = new Map()
    this.orderedIndexes.set(this.order, [])
    for (const loop of this.loops.values()) {
      const ordinal = this.order.size
      this.addPosition(this.order, loop.loopId, ordinal)
      this.indexLoop(loop, ordinal)
    }
  }

  list(target?: Readonly<Partial<ContinuousProgressTarget>>): ContinuousProgressLoop[] {
    // The ordinal preserves the original Map order when replace moves an older
    // loop to a target which already owns newer records. Only IDs are indexed.
    let records: ContinuousProgressLoop[]
    if (target?.hostId !== undefined && target.agentSessionId !== undefined)
      records = this.indexedRecords(this.targetLoops.get(this.targetKey({ hostId: target.hostId, agentSessionId: target.agentSessionId })))
    else if (target?.hostId !== undefined && target.workspacePath !== undefined)
      records = this.indexedRecords(this.directoryLoops.get(this.directoryKey({ hostId: target.hostId, workspacePath: target.workspacePath })))
    else records = [...this.loops.values()]
    const selected = target ? records.filter(loop =>
      (['hostId', 'agentSessionId', 'providerId', 'workspacePath'] as const).every(key => target[key] === undefined || loop[key] === target[key])) : records
    return selected.map(loop => structuredClone(loop))
  }

  listAutomationTarget(target: ContinuousProgressTarget, scope?: AutomationAgentScope): ContinuousProgressLoop[] {
    const records: ContinuousProgressLoop[] = []
    for (const { record } of this.scheduleCandidates({ target, ...(scope ? { targetAgentId: scope.agentId } : {}) }, -1, this.lastSavedOrdinal())) {
      if (matchesAutomationTarget(record, target, scope)) records.push(structuredClone(record))
    }
    return records
  }

  /** Original IDs only; a source observation never clones unrelated prompt bodies. */
  listManaged(sourceId: string): ContinuousProgressLoop[] {
    return this.indexedRecords(this.sourceLoops.get(sourceId)).map(loop => structuredClone(loop))
  }

  listMoteSchedules(target: MotePreferencesTarget): ContinuousProgressLoop[] {
    return this.indexedRecords(this.moteLoops.get(this.moteKey(target))).map(loop => structuredClone(loop))
  }

  private ordered(index: ScheduleOrder | undefined): readonly SchedulePosition[] {
    if (!index) return []
    let entries = this.orderedIndexes.get(index)
    if (!entries) {
      entries = [...index].sort((a, b) => a[1] - b[1])
      this.orderedIndexes.set(index, entries)
    }
    return entries
  }

  private indexedRecords(index?: ScheduleOrder): ContinuousProgressLoop[] {
    return this.ordered(index).map(([id]) => this.loops.get(id)!)
  }

  lastSavedOrdinal(): number { return this.order.size - 1 }

  savedLoopIdAt(ordinal: number): string | undefined { return this.ordered(this.order)[ordinal]?.[0] }

  /** One-based position in saved order for rules using a numbered default.
   * Display overrides belong to the reader and leave the original position occupied. */
  automationNameIndex(loopId: string): number | undefined {
    if (this.pendingNameGroups.size) {
      const loop = this.loops.get(loopId)
      const group = loop && this.nameGroup(loop)
      if (group && this.pendingNameGroups.delete(group)) {
        let position = 0
        for (const [id] of this.ordered(this.unnamedLoops.get(group))) this.nameIndexes.set(id, ++position)
      }
    }
    return this.nameIndexes.get(loopId)
  }

  /** Only identity positions are indexed. Callers copy a record after it qualifies for the page. */
  *scheduleCandidates(scope: ContinuousProgressScheduleScope, after: number, through: number):
    Iterable<{ ordinal: number; record: Readonly<ContinuousProgressLoop> }> {
    const mote = scope.mote
    const indexes = scope.creationOperationId !== undefined ? [this.creationLoops.get(scope.creationOperationId)] : mote ? [
      this.moteLoops.get(this.moteKey(mote.target)),
      ...(mote.managedSourceId ? [this.sourceLoops.get(mote.managedSourceId)] : []),
      ...(mote.directoryPaths ?? []).map(workspacePath =>
        this.directoryLoops.get(this.directoryKey({ hostId: mote.target.expectedResource.hostId, workspacePath }))),
    ] : scope.target ? [
      this.targetLoops.get(this.targetKey(scope.target)),
      ...(scope.targetAgentId ? [this.agentLoops.get(scope.targetAgentId)] : [])
    ]
      : scope.directory ? [this.directoryLoops.get(this.directoryKey(scope.directory))]
      : scope.targetAgentId ? [this.agentLoops.get(scope.targetAgentId)]
      : [this.order]
    const cursors = indexes.map(index => {
      const entries = this.ordered(index)
      return { entries, position: firstScheduleAfter(entries, after) }
    })
    let last = after
    while (true) {
      let next: SchedulePosition | undefined
      for (const cursor of cursors) {
        while ((cursor.entries[cursor.position]?.[1] ?? Infinity) <= last) cursor.position++
        const candidate = cursor.entries[cursor.position]
        if (candidate && (!next || candidate[1] < next[1])) next = candidate
      }
      if (!next || next[1] > through) return
      const [id, ordinal] = next
      last = ordinal
      const record = this.loops.get(id)!
      // An exact Session query includes its Agent only on the same execution Host.
      // The inventory can ask for that Agent across all execution Hosts.
      if (scope.target && record.hostId !== scope.target.hostId) continue
      yield { ordinal, record }
    }
  }

  findCreation(operationId: string): ContinuousProgressLoop | undefined {
    const first = this.ordered(this.creationLoops.get(operationId))[0]
    return first && this.get(first[0])
  }

  private moteKey({ spaceId, zoneId, expectedResource }: MotePreferencesTarget): string {
    const { hostId, workspaceId, workspacePath } = expectedResource
    return JSON.stringify([spaceId, zoneId, hostId, workspaceId, workspacePath])
  }

  get(loopId: string): ContinuousProgressLoop | undefined {
    const loop = this.loops.get(loopId)
    return loop ? structuredClone(loop) : undefined
  }

  replace(loopId: string, loop: ContinuousProgressLoop): void {
    if (!this.loops.has(loopId) || loop.loopId !== loopId) throw new Error(`Unknown loop: ${loopId}`)
    this.setLoop(structuredClone(loop))
  }

  private targetKey(target: Pick<ContinuousProgressTarget, 'hostId' | 'agentSessionId'>): string {
    return JSON.stringify([target.hostId, target.agentSessionId])
  }

  private directoryKey(target: Pick<ContinuousProgressTarget, 'hostId' | 'workspacePath'>): string {
    return JSON.stringify([target.hostId, target.workspacePath])
  }

  private addPosition(index: ScheduleOrder, id: string, ordinal: number): void {
    index.set(id, ordinal)
    const sorted = this.orderedIndexes.get(index)
    if (!sorted) return
    if ((sorted.at(-1)?.[1] ?? -1) < ordinal) sorted.push([id, ordinal])
    else this.orderedIndexes.delete(index)
  }

  private addIndex(indexes: Map<string, ScheduleOrder>, key: string, id: string, ordinal: number): void {
    const index = indexes.get(key) ?? new Map<string, number>()
    if (index.has(id)) return
    this.addPosition(index, id, ordinal)
    indexes.set(key, index)
  }

  private removeIndex(indexes: Map<string, ScheduleOrder>, key: string, id: string): void {
    const index = indexes.get(key)!
    index.delete(id)
    if (!index.size) indexes.delete(key)
    this.orderedIndexes.delete(index)
  }

  private nameGroup(loop: ContinuousProgressLoop): string | undefined {
    if (loop.displayTitle !== undefined || loop.subscription || usesAutomationCalendarCaption(loop)) return undefined
    const owner = loop.targetAgentId ? 'agent:' + loop.targetAgentId
      : loop.moteWork ? 'mote:' + this.moteKey(loop.moteWork.mote)
      : 'session:' + this.targetKey(loop)
    return automationNameKind(loop) + ':' + owner
  }

  private indexLoop(loop: ContinuousProgressLoop, ordinal: number, previous?: ContinuousProgressLoop): void {
    if (loop.status === 'stopped') this.scheduledLoops.delete(loop.loopId)
    else this.scheduledLoops.add(loop.loopId)
    this.addIndex(this.targetLoops, this.targetKey(loop), loop.loopId, ordinal)
    if (loop.creationOperationId) this.addIndex(this.creationLoops, loop.creationOperationId, loop.loopId, ordinal)
    if (loop.targetAgentId) this.addIndex(this.agentLoops, loop.targetAgentId, loop.loopId, ordinal)
    this.addIndex(this.directoryLoops, this.directoryKey(loop), loop.loopId, ordinal)
    if (loop.moteWork) this.addIndex(this.moteLoops, this.moteKey(loop.moteWork.mote), loop.loopId, ordinal)
    if (loop.managedSource) this.addIndex(this.sourceLoops, loop.managedSource.sourceId, loop.loopId, ordinal)

    const group = this.nameGroup(loop), former = previous && this.nameGroup(previous)
    if (group === former) return
    // A handoff can move many rules at once. Rebuild each affected group only
    // when next read, after all moves and any intervening appends.
    if (former !== undefined) {
      this.removeIndex(this.unnamedLoops, former, loop.loopId)
      this.nameIndexes.delete(loop.loopId)
      if (this.unnamedLoops.has(former)) this.pendingNameGroups.add(former)
      else this.pendingNameGroups.delete(former)
    }
    if (group !== undefined) {
      this.addIndex(this.unnamedLoops, group, loop.loopId, ordinal)
      // Ordinary creates and restores arrive in saved order.
      if (previous) this.pendingNameGroups.add(group)
      else if (!this.pendingNameGroups.has(group)) this.nameIndexes.set(loop.loopId, this.unnamedLoops.get(group)!.size)
    }
  }

  private setLoop(loop: ContinuousProgressLoop): void {
    const previous = this.loops.get(loop.loopId)
    if (!previous) {
      // Independent producers can pass their earlier checks before another creation is inserted.
      if (loop.creationOperationId && this.creationLoops.has(loop.creationOperationId))
        throw new AgentMuxError('This operation already identifies another arrangement.', isAgentSchedule(loop) ? 'SCHEDULE_OPERATION_CONFLICT' : 'CONTROL_REQUEST_CONFLICT')
      this.addPosition(this.order, loop.loopId, this.order.size)
    } else {
      const oldKey = this.targetKey(previous)
      if (previous.creationOperationId && previous.creationOperationId !== loop.creationOperationId)
        this.removeIndex(this.creationLoops, previous.creationOperationId, loop.loopId)
      if (oldKey !== this.targetKey(loop)) this.removeIndex(this.targetLoops, oldKey, loop.loopId)
      if (previous.targetAgentId && previous.targetAgentId !== loop.targetAgentId)
        this.removeIndex(this.agentLoops, previous.targetAgentId, loop.loopId)
      const oldDirectory = this.directoryKey(previous)
      if (oldDirectory !== this.directoryKey(loop)) this.removeIndex(this.directoryLoops, oldDirectory, loop.loopId)
      const oldMote = previous.moteWork && this.moteKey(previous.moteWork.mote)
      if (oldMote && (!loop.moteWork || oldMote !== this.moteKey(loop.moteWork.mote))) this.removeIndex(this.moteLoops, oldMote, loop.loopId)
      if (previous.managedSource && previous.managedSource.sourceId !== loop.managedSource?.sourceId)
        this.removeIndex(this.sourceLoops, previous.managedSource.sourceId, loop.loopId)
    }
    this.loops.set(loop.loopId, loop)
    this.indexLoop(loop, this.order.get(loop.loopId)!, previous)
  }

  create(input: ContinuousProgressTarget & { intervalMs: number; prompt: string; taskSource?: ContinuousProgressTaskSource; operationId?: string; inputEpoch?:string; initialDelivery?: ContinuousProgressLoop['initialDelivery']; creationRequestDigest?: string; goalInstruction?: string; targetAgentId?: string }): ContinuousProgressLoop {
    if (!input.hostId || !input.agentSessionId || !input.providerId || !input.workspacePath || !input.prompt.trim()) throw new Error('Continuous progress needs an exact target and a nonempty prompt.')
    if (!Number.isFinite(input.intervalMs) || input.intervalMs <= 0) throw new Error('Loop interval must be positive.')
    const goalId = input.taskSource?.kind === 'goal' ? input.taskSource.goalId : undefined
    const owned = input.targetAgentId
      ? this.listAutomationTarget(input, { agentId: input.targetAgentId, target: input })
      : this.list({ hostId: input.hostId, agentSessionId: input.agentSessionId })
    if (owned.some(loop => !isAgentSchedule(loop) && loop.status !== 'stopped'
      && (loop.taskSource?.kind === 'goal' ? loop.taskSource.goalId : undefined) === goalId)) {
      throw new Error(`A loop already exists for Agent ${input.agentSessionId}.`)
    }
    const now = this.now()
    const loop: ContinuousProgressLoop = { ...optionalInputEpoch(input.inputEpoch),loopId: this.id(), hostId: input.hostId, agentSessionId: input.agentSessionId, providerId: input.providerId, workspacePath: input.workspacePath, intervalMs: input.intervalMs, prompt: input.prompt, nextCheckAt: now + input.intervalMs, status: input.initialDelivery ? 'paused' : 'active', ...(input.taskSource ? { taskSource: { ...input.taskSource } } : {}), ...(input.operationId ? { creationOperationId: input.operationId, revision: 1 } : {}), ...(input.initialDelivery ? { initialDelivery: structuredClone(input.initialDelivery) } : {}) }
    if (input.goalInstruction !== undefined) loop.goalInstruction = input.goalInstruction
    if (input.creationRequestDigest !== undefined) loop.creationRequestDigest = input.creationRequestDigest
    if (input.targetAgentId !== undefined) loop.targetAgentId = input.targetAgentId
    this.setLoop(loop)
    return { ...loop }
  }

  requestCheck(loopId: string): ContinuousProgressLoop { return this.update(loopId, { nextCheckAt: this.now() }) }

  createSchedule(input: ContinuousProgressTarget & AgentScheduleTiming & { prompt: string; displayTitle?: string; nextDue: number; operationId: string; creationRequestDigest?: string; createdByAgent?: ScheduleCreator; inputEpoch?:string; managedScheduleNote?: string; managedSource?: import('./automatic-input-source.js').AutomaticInputSource; moteWork?: ContinuousProgressLoop['moteWork']; threadSpace?: ContinuousProgressLoop['threadSpace']; subscription?: ContinuousProgressLoop['subscription']; targetAgentId?: string }): ContinuousProgressLoop {
    const displayTitle = normalizeScheduleDisplayTitle(input.displayTitle)
    if (input.displayTitle !== undefined && (!displayTitle || input.subscription))
      throw new AgentMuxError('Choose a single-line public schedule title of 1–80 characters for a direct schedule.', 'INVALID_CONTROL_REQUEST')
    const internal = input.moteWork?.kind === 'internal'
    if (!input.hostId || (internal ? input.agentSessionId !== '' || input.providerId !== '' : !input.agentSessionId || !input.providerId) ||
        !input.workspacePath || !input.prompt.trim() || (!Number.isSafeInteger(input.nextDue) || input.nextDue < 0))
      throw new Error('An exact schedule target, message and next occurrence are required.')
    const timing = parseAgentScheduleTiming({ calendar: input.calendar, afterMs: input.afterMs, everyMs: input.everyMs, checkIn: input.checkIn })
    const loopId = this.id()
    const loop: ContinuousProgressLoop = { ...optionalInputEpoch(input.inputEpoch),loopId, hostId: input.hostId, agentSessionId: input.agentSessionId, providerId: input.providerId, workspacePath: input.workspacePath,
      ...(input.targetAgentId ? { targetAgentId: input.targetAgentId } : {}),
      ...timing, ...(displayTitle && { displayTitle }),
      ...(input.managedScheduleNote ? { managedScheduleNote: input.managedScheduleNote } : {}), ...(input.managedSource ? { managedSource: { ...input.managedSource } } : {}), revision: 1, creationOperationId: input.operationId, ...(input.creationRequestDigest ? { creationRequestDigest: input.creationRequestDigest } : {}),
      ...(input.createdByAgent ? { createdByAgent: { ...input.createdByAgent } } : {}),
      ...(input.subscription ? { subscription: structuredClone(input.subscription) } : {}),
      ...(input.moteWork ? { moteWork: structuredClone(input.moteWork) } : input.threadSpace
        ? { threadSpace: structuredClone(input.threadSpace) } : { futureIntentId: `${loopId}-1` }), intervalMs: 1000, prompt: input.prompt, nextCheckAt: input.nextDue, status: 'active' }
    this.setLoop(loop)
    return structuredClone(loop)
  }

  pause(loopId: string): ContinuousProgressLoop {
    const loop = this.require(loopId)
    if (isAgentSchedule(loop) && loop.status === 'stopped') throw new AgentMuxError('An ended arrangement cannot pause or resume. Save a new arrangement explicitly.', 'SCHEDULE_CANCELLED')
    return this.update(loopId, { status: 'paused' })
  }
  resume(loopId: string): ContinuousProgressLoop {
    const loop = this.require(loopId)
    if (isAgentSchedule(loop) && loop.status === 'stopped') throw new AgentMuxError('An ended arrangement cannot pause or resume. Save a new arrangement explicitly.', 'SCHEDULE_CANCELLED')
    return this.update(loopId, { status: 'active', nextCheckAt: isAgentSchedule(loop) ? loop.nextCheckAt : this.now() + loop.intervalMs })
  }
  stop(loopId: string): ContinuousProgressLoop { return this.update(loopId, { status: 'stopped' }) }

  due(now = this.now(), onlyLoopId?: string, eligible?: (loopId: string) => boolean,
      inspectPaused?: (loop: Readonly<ContinuousProgressLoop>) => boolean): ContinuousProgressLoop[] {
    const exact = onlyLoopId === undefined ? undefined : this.loops.get(onlyLoopId)
    const selected = onlyLoopId === undefined ? Array.from(this.scheduledLoops, id => this.loops.get(id)!) : exact ? [exact] : []
    return this.clock.due(selected, now, loop => eligible?.(loop.loopId) ?? true, inspectPaused)
      .map(loop => structuredClone(loop))
  }

  /** On restart, recover at most one current due tick per loop; missed periods are never replayed. */
  recover(now = this.now()): Array<{ loop: ContinuousProgressLoop; tickId: string }> {
    return [...this.loops.keys()].flatMap((loopId) => {
      const claim = this.claimTick(loopId, now)
      return claim ? [claim] : []
    })
  }

  claimTick(loopId: string, now = this.now()): { loop: ContinuousProgressLoop; tickId: string } | null {
    const loop = this.require(loopId)
    const claim = this.clock.claim(loop, now, isAgentSchedule(loop) ? loop.nextCheckAt : now + loop.intervalMs)
    if (!claim) return null
    const updated = { ...loop, ...claim }
    // A fresh claim has no delivery outcome yet. Only reconciliation of an
    // existing pending operation can inherit its previously unknown result.
    if (!updated.pendingCompletion || updated.lastOutcome !== 'unknown') delete updated.lastOutcome
    this.setLoop(updated)
    return { loop: { ...updated }, tickId: claim.lastTickId }
  }

  private require(loopId: string): ContinuousProgressLoop {
    const loop = this.loops.get(loopId)
    if (!loop) throw new Error(`Unknown loop: ${loopId}`)
    return loop
  }
  private update(loopId: string, patch: Partial<ContinuousProgressLoop>): ContinuousProgressLoop {
    const updated = { ...this.require(loopId), ...patch }
    this.setLoop(updated)
    return { ...updated }
  }
}

/** Validate Host-owned Goal loop facts at the public receipt boundary; no Goal lifecycle is interpreted here. */
export function parseGoalContinuationLoop(value: unknown): ContinuousProgressLoop {
  const loop = value as ContinuousProgressLoop | null
  const validId = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && !/[\0\r\n]/u.test(v)
  if (!loop || typeof loop !== 'object' || Array.isArray(loop) || (Object.hasOwn(loop, 'calendar') || Object.hasOwn(loop, 'afterMs') || Object.hasOwn(loop, 'everyMs')) ||
      ![loop.loopId, loop.hostId, loop.agentSessionId, loop.providerId, loop.workspacePath, loop.creationOperationId].every(validId) ||
      !Number.isSafeInteger(loop.revision) || loop.revision! < 1 || !Number.isFinite(loop.intervalMs) || loop.intervalMs <= 0 ||
      !Number.isFinite(loop.nextCheckAt) || typeof loop.prompt !== 'string' || !loop.prompt.trim() || !['active', 'paused', 'stopped'].includes(loop.status) ||
      loop.taskSource?.kind !== 'goal' || !validId(loop.taskSource.goalId) || !Number.isSafeInteger(loop.taskSource.alignmentRevision) || loop.taskSource.alignmentRevision < 1 ||
      loop.taskSource.workRound !== undefined && (!Number.isSafeInteger(loop.taskSource.workRound) || loop.taskSource.workRound < 0) ||
      !loop.initialDelivery || loop.initialDelivery.operationId !== loop.creationOperationId || typeof loop.initialDelivery.prompt !== 'string' || !loop.initialDelivery.prompt.trim() ||
      !Number.isFinite(loop.initialDelivery.startedAt) || !['prepared', 'unknown', 'confirmed'].includes(loop.initialDelivery.state) ||
      !validId(loop.initialDelivery.condition?.expectedRun?.runId) || !Object.hasOwn(loop.initialDelivery.condition, 'afterSubmissionId') ||
      !(loop.initialDelivery.condition.afterSubmissionId === null || validId(loop.initialDelivery.condition.afterSubmissionId))) throw new Error('Goal continuation identity or original initial receipt is unconfirmed.')
  if (loop.pendingCompletion && (!validId(loop.pendingCompletion.id) || !validId(loop.pendingCompletion.operationId) ||
      typeof loop.pendingCompletion.prompt !== 'string' || !validId(loop.pendingCompletion.condition?.expectedRun?.runId) ||
      !Object.hasOwn(loop.pendingCompletion.condition, 'afterSubmissionId') || !(loop.pendingCompletion.condition.afterSubmissionId === null || validId(loop.pendingCompletion.condition.afterSubmissionId)) ||
      loop.pendingCompletion.restoredFrom !== undefined && (!validId(loop.pendingCompletion.restoredFrom) ||
        loop.pendingCompletion.restoredFrom !== loop.initialDelivery.condition.expectedRun.runId ||
        loop.pendingCompletion.restoredFrom === loop.pendingCompletion.condition.expectedRun.runId))) throw new Error('Original continuation transaction is unconfirmed.')
  for (const digest of [loop.initialDelivery.goalResultCheck, loop.pendingCompletion?.goalResultCheck, loop.lastGoalResultCheck,
    loop.initialDelivery.goalRecoveryCheck, loop.pendingCompletion?.goalRecoveryCheck, loop.lastGoalRecoveryCheck]) {
    if (digest !== undefined && (typeof digest !== 'string' || !/^[0-9a-f]{64}$/u.test(digest))) throw new Error('Original Goal result check reference is invalid.')
  }
  if (loop.goalInstruction !== undefined && typeof loop.goalInstruction !== 'string') throw new Error('Original Goal Loop instruction is invalid.')
  if (loop.lastMutation && (!validId(loop.lastMutation.operationId) || !['pause', 'resume', 'stop', 'check', 'update'].includes(loop.lastMutation.action) || !Number.isSafeInteger(loop.lastMutation.expectedRevision))) throw new Error('Original continuation mutation is unconfirmed.')
  optionalInputEpoch(loop.inputEpoch)
  if (loop.pause !== undefined) validateContinuousProgressPause(loop.pause)
  return structuredClone(loop)
}
