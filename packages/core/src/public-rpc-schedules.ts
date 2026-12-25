import { parsePromptSelection, type SchedulePromptSelection, parseContinuousProgressDefinition, parseContinuousProgressGuidanceAdoptions } from './continuous-progress-definition.js'
import { parseContinuousProgressOutcome, parseContinuousProgressDelivery, parseContinuousProgressInputReference, parseContinuousProgressInputReading, type ContinuousProgressInputFacts, type ContinuousProgressInputReading } from './continuous-progress-input.js'
export * from './continuous-progress-input.js'
export { liveScheduleIntents, scheduleDefinitionPrompt, scheduleIntentPrompt, scheduleOccurrenceIntent, type SchedulePromptSelection } from './continuous-progress-definition.js'
import { parseAutomaticInputSource, sameAutomaticInputSource, type AutomaticInputSource } from './automatic-input-source.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { AGENTMUX_RPC_MAX_MESSAGE_BYTES } from './public-rpc-frame.js'
import { normalizeScheduleDisplayTitle, parseAgentScheduleCheckIn, parseAgentScheduleTiming, type AgentScheduleTiming } from './agent-schedule.js'
import { optionalInputEpoch, agentPromptInputId, validateAgentPromptCondition, validateAgentPromptInputKey } from './agent-prompt-condition.js'
import { continuousProgressRequestDigest, isAgentSchedule, matchesAutomationTarget, sameContinuousProgressTarget, validateContinuousProgressPause, type AutomationAgentScope, type ContinuousProgressLoop, type ContinuousProgressTarget, type ScheduleCreator } from './continuous-progress-scheduler.js'
import { supportsScheduleOccurrenceOverrides, type SchedulePromptTarget } from './schedule-calendar.js'
import type { AgentMuxRpcCallContext } from './public-rpc-service.js'
import { isMoteScheduleThreadPolicy, moteScheduleInputOperationId, parseMoteScheduledWork, type MoteScheduledWork, type MoteWorkPublication } from './mote/scheduled-work.js'
import { parseScheduleCatalogEntry, parseScheduleDefinitionReference, parseSchedulePluginTiming, parseSavedScheduleSubscription, type RecurringScheduleTiming, type ScheduleCatalogEntry, type ScheduleDefinitionReference } from './agent-schedule-plugin.js'
import { parseScheduleOccurrenceReference, parseScheduleResultPublish, parseScheduleResultRecord, type ScheduleOccurrenceReference, type ScheduleResultActor, type ScheduleResultPublish, type ScheduleResultRecord } from './schedule-result.js'
export type { ScheduleOccurrenceReference, ScheduleBusinessResult, ScheduleResultRecord } from './schedule-result.js'
import { parseTimelineQuery, parseTimelinePage, type TimelineQuery, type TimelinePage } from './schedule-timeline.js'
export { decodeTimelineCursor, timelinePageSize, type TimelineQuery, type TimelinePage, type TimelineEntry } from './schedule-timeline.js'
export { parseScheduleResultRecord, isPersonalTrajectory, type TimelineObservation } from './schedule-result.js'
import { motePresenceSourceId, parseMotePreferencesTarget, sameMotePreferencesTarget, type MotePreferencesTarget } from './mote/preferences.js'
import type { MoteScheduleThreadPolicy } from './mote/scheduled-work.js'
export { moteScheduleInputOperationId } from './mote/scheduled-work.js'
export type { MoteWorkOccurrence, MoteWorkPublication, MoteScheduleThreadPolicy, MoteInternalSchedule } from './mote/scheduled-work.js'

export type ScheduleMutation = { scheduleId: string; expectedRevision: number; operationId: string }
export type SchedulePromptUpdate = ScheduleMutation & SchedulePromptTarget & { prompt: string; everyMs?: never }
export type ScheduleThreadMigration = {
  operationId: string
  expectedRevision: number
  requestDigest: string
  firstThreadOccurrenceAt: number
  recordedAt: number
  actor: { kind: 'user' | 'device' | 'agent'; id: string }
  prompt?: string
}
export type ScheduleThreadPromptRevision = Pick<ScheduleThreadMigration, 'operationId' | 'expectedRevision' | 'requestDigest' | 'recordedAt' | 'actor'> & { prompt: string; selection?: SchedulePromptSelection }
type ScheduleMigrationDestination = { mote: MotePreferencesTarget; space?: never } | { mote?: never; space: MotePreferencesTarget }
export type ScheduleOccurrenceChange =
  | { kind: 'move'; at: number }
  | { kind: 'skip' }
  | { kind: 'restore' }
export type ScheduleOccurrenceEdit = ScheduleMutation & { originalAt: number; change: ScheduleOccurrenceChange }

export function scheduleMatchesOccurrenceEdit(saved: ScheduleOccurrenceEdit | undefined, edit: ScheduleOccurrenceEdit): boolean {
  return saved !== undefined && continuousProgressRequestDigest(saved) === continuousProgressRequestDigest(edit)
}

export type ScheduleScope = Pick<ContinuousProgressTarget, 'hostId' | 'workspacePath'>
export type ScheduleHistoryQuery = { scheduleId: string; from: number; to: number; limit?: number; cursor?: string; bucketStarts?: number[] }
export type ScheduleMoteDestination = { target: MotePreferencesTarget; thread?: MoteScheduleThreadPolicy }
type ScheduleDestination =
  | { target: ContinuousProgressTarget; mote?: never; inputEpoch?: string }
  | { mote: ScheduleMoteDestination; target?: never; inputEpoch?: string }
export type ScheduleSubscribe = ScheduleDestination & {
  definition: ScheduleDefinitionReference
  timing?: RecurringScheduleTiming
  operationId: string
}
export type ScheduleCreate = ScheduleDestination & {
  prompt: string
  /** Explicitly public in the Automation inventory. Omit to keep the generated label. */
  displayTitle?: string
  operationId: string
  managedSource?: AutomaticInputSource
} & AgentScheduleTiming

export function scheduleRequestDigest<T extends { mote?: ScheduleMoteDestination }>(request: T): string {
  return continuousProgressRequestDigest(request.mote ? { ...request, mote: { ...request.mote, thread: request.mote.thread ?? 'reuse' } } : request)
}
function sameScheduleMote(schedule: ContinuousProgressLoop, mote: ScheduleMoteDestination): boolean {
  return schedule.moteWork?.kind === 'internal' && schedule.moteWork.thread === (mote.thread ?? 'reuse') &&
    sameMotePreferencesTarget(schedule.moteWork.mote, mote.target)
}

export function scheduleMatchesCreation(schedule: ContinuousProgressLoop, request: ScheduleParamsMap['schedule.create']): boolean {
  if (schedule.displayTitle !== request.displayTitle) return false
  if (request.mote) return sameScheduleMote(schedule, request.mote) && schedule.inputEpoch === request.inputEpoch && schedule.creationOperationId === request.operationId &&
    schedule.creationRequestDigest === scheduleRequestDigest(request)
  const { target } = request
  const originalTarget = schedule.originalAutomationTarget ?? schedule
  if (schedule.creationOperationId !== request.operationId || schedule.inputEpoch !== request.inputEpoch ||
      originalTarget.hostId !== target.hostId || originalTarget.agentSessionId !== target.agentSessionId ||
      originalTarget.providerId !== target.providerId || originalTarget.workspacePath !== target.workspacePath ||
      !sameAutomaticInputSource(schedule.managedSource, request.managedSource) ||
      schedule.prompt !== request.prompt || schedule.afterMs !== request.afterMs ||
      continuousProgressRequestDigest([schedule.calendar, schedule.checkIn]) !== continuousProgressRequestDigest([request.calendar, request.checkIn])) return false
  const originalRequest = schedule.creationRequestDigest
  if ((schedule.everyMs === undefined) !== (request.everyMs === undefined)) return false
  if (originalRequest === undefined) return schedule.everyMs === undefined || schedule.revision === 1 && schedule.everyMs === request.everyMs
  return originalRequest === continuousProgressRequestDigest(request) && (schedule.revision !== 1 || schedule.everyMs === request.everyMs)
}
export function scheduleMatchesSubscription(schedule: ContinuousProgressLoop, request: ScheduleSubscribe): boolean {
  const { target, definition } = request
  return schedule.creationOperationId === request.operationId && schedule.inputEpoch === request.inputEpoch &&
    (request.mote ? sameScheduleMote(schedule, request.mote) : target !== undefined && schedule.hostId === target.hostId &&
      schedule.agentSessionId === target.agentSessionId && schedule.providerId === target.providerId && schedule.workspacePath === target.workspacePath) &&
    schedule.subscription?.requestDigest === scheduleRequestDigest(request) &&
    continuousProgressRequestDigest(schedule.subscription.definition.reference) === continuousProgressRequestDigest(definition)
}
export const scheduleEventRecapLimit = 800
export const scheduleEventLabelLimit = 80
export type ScheduleHistoryEntry = Pick<ContinuousProgressInputFacts, 'delivery' | 'nativeResult'> & {
  operationId: string
  occurrenceAt: number
  runId: string
  agentSessionId?: string
  threadId?: string
  /** Only a confirmed original outcome is terminal. Delivery alone cannot prove turn completion. */
  execution?: 'executed' | 'failed'
  recap: Readonly<{ text: string; truncated: boolean }> | null
}
export type ScheduleHistoryGroup = {
  delivery: ScheduleHistoryEntry['delivery']
  nativeState: ScheduleHistoryEntry['nativeResult']['state']
  count: number
  originalLabel: string | null
  firstAt: number
  lastAt: number
}
export type ScheduleHistoryBucket = { from: number; to: number; groups: ScheduleHistoryGroup[] }
/** Aggregate one descending page of original receipts using the caller's civil boundaries. */
export function createScheduleHistoryBuckets(starts: readonly number[], to: number) {
  const buckets = new Map<number, ScheduleHistoryBucket>()
  let bucketIndex = starts.length - 1
  return {
    add(at: number, delivery: ScheduleHistoryGroup['delivery'], nativeState: ScheduleHistoryGroup['nativeState'], input?: string) {
      const originalLabel = input?.trimStart().slice(0, scheduleEventLabelLimit).split(/[\r\n\u2028\u2029]/u, 1)[0]?.trimEnd().replace(/[\uD800-\uDBFF]$/u, '') || null
      while (bucketIndex > 0 && at < starts[bucketIndex]!) bucketIndex--
      const from = starts[bucketIndex]!
      const bucket: ScheduleHistoryBucket = buckets.get(from) ?? { from, to: starts[bucketIndex + 1] ?? to, groups: [] }
      const group = bucket.groups.find(group => group.delivery === delivery && group.nativeState === nativeState)
      if (group) {
        group.count++
        group.firstAt = at
        if (group.originalLabel !== originalLabel) group.originalLabel = null
      }
      else bucket.groups.push({ delivery, nativeState, count: 1, originalLabel, firstAt: at, lastAt: at })
      buckets.set(from, bucket)
    },
    finish: () => [...buckets.values()].reverse()
  }
}

export type SchedulePublicationBucket = { from: number; to: number; count: number; firstAt: number; lastAt: number }
export type ScheduleHistoryPage = Pick<ScheduleHistoryQuery, 'scheduleId' | 'from' | 'to'> & {
  executionScope: 'connected-host'
  coverage: 'recorded-inputs' | 'recorded-publications' | 'unconfirmed'
  entries: ScheduleHistoryEntry[]
  publications?: MoteWorkPublication[]
  publicationBuckets?: SchedulePublicationBucket[]
  nextCursor: string | null
  buckets?: ScheduleHistoryBucket[]
}
export type ScheduleHistoryReading = Pick<ScheduleHistoryPage, 'coverage' | 'entries' | 'publications' | 'publicationBuckets' | 'nextCursor' | 'buckets'>
export function unconfirmedScheduleHistory(query: ScheduleHistoryQuery): ScheduleHistoryReading {
  return { coverage: 'unconfirmed', entries: [], nextCursor: null, ...(query.bucketStarts ? { buckets: [] } : {}) }
}
type ExplicitScheduleList =
  | { target?: ContinuousProgressTarget; scope?: never; mote?: never; self?: never }
  | { scope: ScheduleScope; target?: never; mote?: never; self?: never }
  | { mote: MotePreferencesTarget; scope?: never; target?: never; self?: never }
export type ScheduleSelfScope = { target: ContinuousProgressTarget; mote?: MotePreferencesTarget; issue?: string }
export type ScheduleListWindow = { limit?: number; cursor?: string }

const DEFAULT_SCHEDULE_LIST_PAGE = 64
export const MAX_SCHEDULE_LIST_PAGE = 128
export const SCHEDULE_LIST_PAGE_BYTES = AGENTMUX_RPC_MAX_MESSAGE_BYTES / 2
export const scheduleListPageSize = (request: ScheduleListWindow) => request.limit ?? DEFAULT_SCHEDULE_LIST_PAGE

/** Read position only. The Host qualifies the cursor against the re-authorized scope. */
export function decodeScheduleListCursor(cursor: string) {
  const parts = /^([a-f0-9]{64}):([0-9]{1,16}):([0-9]{1,16})$/u.exec(cursor)
  if (!parts) return undefined
  const after = Number(parts[2]), through = Number(parts[3])
  return Number.isSafeInteger(after) && Number.isSafeInteger(through) && after < through
    ? { scope: parts[1]!, after, through } : undefined
}

export type ScheduleParamsMap = {
  'schedule.timeline': TimelineQuery
  'schedule.result.read': ScheduleOccurrenceReference
  'schedule.result.publish': ScheduleResultPublish
  'schedule.catalog': Record<string, never>
  'schedule.subscribe': ScheduleSubscribe
  'schedule.list': ScheduleListWindow & (ExplicitScheduleList | { self: true; target?: never; scope?: never; mote?: never })
  'schedule.inspect': { scheduleId?: string; operationId?: string }
  'schedule.history': ScheduleHistoryQuery
  'schedule.create': ScheduleCreate
  'schedule.occurrence.edit': ScheduleOccurrenceEdit
  'schedule.migrate': ScheduleMutation & ScheduleMigrationDestination & { prompt?: string }
  'schedule.update': SchedulePromptUpdate | ScheduleMutation & { everyMs: number; prompt?: never; scope: 'future' | 'all'; originalAt?: never }
  'schedule.pause': ScheduleMutation
  'schedule.resume': ScheduleMutation
  'schedule.cancel': ScheduleMutation
}
export type ScheduleReceipt = { schedule: ContinuousProgressLoop; diskDurability: 'confirmed'; executionScope: 'connected-host' }
export type MoteScheduleScope =
  | { status: 'confirmed'; moteId: string; directoryPaths: string[] }
  | { status: 'unconfirmed'; reason: string }

export function matchesScheduleList(schedule: ContinuousProgressLoop, query: ExplicitScheduleList, moteScope?: MoteScheduleScope, agentScope?: AutomationAgentScope): boolean {
  if (!isAgentSchedule(schedule)) return false
  if (query.mote) {
    if (schedule.moteWork) return sameMotePreferencesTarget(schedule.moteWork.mote, query.mote)
    const { hostId } = query.mote.expectedResource
    if (moteScope?.status !== 'confirmed') return false
    if (schedule.managedSource) return schedule.managedSource.sourceId === motePresenceSourceId({ hostId, moteId: moteScope.moteId })
    return schedule.hostId === hostId && moteScope.directoryPaths.includes(schedule.workspacePath)
  }
  if (query.target) return schedule.moteWork?.kind !== 'internal' && matchesAutomationTarget(schedule, query.target, agentScope)
  return !query.scope || schedule.moteWork?.kind !== 'internal' &&
    schedule.hostId === query.scope.hostId && schedule.workspacePath === query.scope.workspacePath
}

function parseMoteScheduleScope(value: unknown, code: string): MoteScheduleScope {
  const scope = rpcRecord(value, ['status', 'moteId', 'directoryPaths', 'reason'], code)
  if (scope.status === 'confirmed') {
    const { moteId, directoryPaths } = rpcRecord(value, ['status', 'moteId', 'directoryPaths'], code)
    if (!Array.isArray(directoryPaths) || directoryPaths.length === 0) invalid('Mote schedule directories are unconfirmed.', code)
    string(moteId, code)
    const paths = (directoryPaths as unknown[]).map(path => { string(path, code); return path })
    return { status: 'confirmed', moteId, directoryPaths: paths }
  }
  if (scope.status === 'unconfirmed') {
    const { reason } = rpcRecord(value, ['status', 'reason'], code)
    string(reason, code)
    return { status: 'unconfirmed', reason }
  }
  return invalid('Mote schedule scope is unconfirmed.', code)
}

export type ScheduleResultMap = {
  'schedule.timeline': TimelinePage
  'schedule.result.read': { record: ScheduleResultRecord | null }
  'schedule.result.publish': { record: ScheduleResultRecord; diskDurability: 'confirmed' }
  'schedule.catalog': { definitions: ScheduleCatalogEntry[]; issues: string[]; executionScope: 'connected-host' }
  'schedule.subscribe': ScheduleReceipt
  'schedule.list': { schedules: ContinuousProgressLoop[]; executionScope: 'connected-host'; moteScope?: MoteScheduleScope; selfScope?: ScheduleSelfScope; agentScope?: AutomationAgentScope; nextCursor?: string }
  'schedule.inspect': { schedule: ContinuousProgressLoop | null; executionScope: 'connected-host'; input?: ContinuousProgressInputReading; occurrenceEdit?: ScheduleOccurrenceEdit }
  'schedule.history': ScheduleHistoryPage
  'schedule.create': ScheduleReceipt
  'schedule.occurrence.edit': ScheduleReceipt & { occurrenceEdit: ScheduleOccurrenceEdit }
  'schedule.migrate': ScheduleReceipt
  'schedule.update': ScheduleReceipt
  'schedule.pause': ScheduleReceipt
  'schedule.resume': ScheduleReceipt
  'schedule.cancel': ScheduleReceipt
}
export type ScheduleMethod = keyof ScheduleParamsMap
/** Trusted local dispatch evidence. Wire arguments can never supply the creator or reporter. */
export type ScheduleCallContext = AgentMuxRpcCallContext & { moteWork?: MoteScheduledWork; scheduleCreator?: ScheduleCreator; scheduleReporter?: ScheduleResultActor; scheduleViewer?: ContinuousProgressTarget }
export interface AgentMuxRpcSchedulesOwner {
  call<M extends ScheduleMethod>(method: M, params: ScheduleParamsMap[M], context?: ScheduleCallContext): Promise<ScheduleResultMap[M]>
  takeoverAutomation?(target: import('./agent-takeover.js').TakeoverAutomationIdentity,
    advance?: { assertCurrent(): Promise<void> }): Promise<import('./agent-takeover.js').TakeoverAutomationReceipt | null>
}
export const AGENTMUX_RPC_SCHEDULE_METHODS = {
  'schedule.timeline': 'short',
  'schedule.result.read': 'short', 'schedule.result.publish': 'long',
  'schedule.catalog': 'short', 'schedule.subscribe': 'long',
  'schedule.list': 'short', 'schedule.inspect': 'short', 'schedule.history': 'short', 'schedule.create': 'long',
  'schedule.occurrence.edit': 'long', 'schedule.migrate': 'long', 'schedule.update': 'long', 'schedule.pause': 'long', 'schedule.resume': 'long', 'schedule.cancel': 'long'
} as const satisfies Record<ScheduleMethod, 'short' | 'long'>
export function isScheduleMethod(value: unknown): value is ScheduleMethod {
  return typeof value === 'string' && Object.hasOwn(AGENTMUX_RPC_SCHEDULE_METHODS, value)
}
function invalid(message: string, code: string): never { throw new AgentMuxError(message, code) }
function string(value: unknown, code: string, max = 4096): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) invalid('An exact schedule identity or nonempty message is required.', code)
}
function integer(value: unknown, code: string, min = 0): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < min) invalid('Schedule revision or occurrence is invalid.', code)
}
const historyMaxMs = 48 * 60 * 60 * 1000
const maxSummaryWindowMs = 43 * 24 * 60 * 60 * 1000
const maxBucketCount = 168
const summaryPageSize = 256
export const scheduleHistoryPageSize = (query: ScheduleHistoryQuery): number => query.limit ?? (query.bucketStarts ? summaryPageSize : 25)
function historyWindow(value: Record<string, unknown>, code: string, maxMs: number): Pick<ScheduleHistoryQuery, 'scheduleId' | 'from' | 'to'> {
  string(value.scheduleId, code)
  integer(value.from, code)
  integer(value.to, code)
  if (value.to <= value.from || value.to - value.from > maxMs || value.to > 8_640_000_000_000_000)
    invalid('Choose a nonempty window within the requested schedule history range.', code)
  return { scheduleId: value.scheduleId, from: value.from, to: value.to }
}
function historyCursor(value: unknown, code: string): asserts value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,8192}$/u.test(value)) invalid('Use the original schedule history cursor.', code)
}
function parseScheduleHistoryQuery(value: unknown): ScheduleHistoryQuery {
  const code = 'INVALID_CONTROL_REQUEST', p = rpcRecord(value, ['scheduleId', 'from', 'to', 'limit', 'cursor', 'bucketStarts'], code)
  const window = historyWindow(p, code, p.bucketStarts === undefined ? historyMaxMs : maxSummaryWindowMs)
  let bucketStarts: number[] | undefined
  if (p.bucketStarts !== undefined) {
    if (!Array.isArray(p.bucketStarts) || !p.bucketStarts.length || p.bucketStarts.length > maxBucketCount || p.bucketStarts[0] !== window.from)
      invalid('Use the UTC start of each visible bucket, beginning at the window start.', code)
    bucketStarts = Array.from(p.bucketStarts, (at, i) => {
      integer(at, code)
      if (at >= window.to || i > 0 && at <= (p.bucketStarts as number[])[i - 1]!) invalid('Schedule bucket starts must increase inside the requested window.', code)
      return at
    })
  }
  if (p.limit !== undefined) {
    integer(p.limit, code, 1)
    if (p.limit > (bucketStarts ? summaryPageSize : 100)) invalid('The schedule history page size exceeds its supported limit.', code)
  }
  if (p.cursor !== undefined) historyCursor(p.cursor, code)
  return { ...window, ...(bucketStarts ? { bucketStarts } : {}), ...(p.limit === undefined ? {} : { limit: p.limit }), ...(p.cursor === undefined ? {} : { cursor: p.cursor }) }
}
export function parseScheduleTarget(value: unknown, code = 'INVALID_CONTROL_REQUEST'): ContinuousProgressTarget {
  const p = rpcRecord(value, ['hostId','agentSessionId','providerId','workspacePath'], code)
  for (const key of ['hostId','agentSessionId','providerId','workspacePath']) string(p[key], code)
  return p as ContinuousProgressTarget
}

export function parseAutomationAgentScope(value: unknown, expected?: ContinuousProgressTarget): AutomationAgentScope {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const scope = rpcRecord(value, ['agentId', 'target'], code)
  const target = parseScheduleTarget(scope.target, code)
  if (expected && !sameContinuousProgressTarget(target, expected)) invalid('Automation scope belongs to another requested Agent address.', code)
  string(scope.agentId, code)
  return { agentId: scope.agentId, target }
}
function parseScheduleDestination(p: Record<string, unknown>, code: 'INVALID_CONTROL_REQUEST'): void {
  optionalInputEpoch(p.inputEpoch)
  if (p.mote === undefined) { parseScheduleTarget(p.target); return }
  if (p.target !== undefined || p.managedSource !== undefined || p.checkIn !== undefined)
    invalid('Select the original Mote or a direct Agent target.', code)
  const route = rpcRecord(p.mote, ['target', 'thread'], code)
  parseMotePreferencesTarget(route.target, code)
  if (route.thread !== undefined && !isMoteScheduleThreadPolicy(route.thread))
    invalid('Choose reuse, shared or per-occurrence Thread organization.', code)
}

export function parseScheduleRpcParams<M extends ScheduleMethod>(method: M, value: unknown): ScheduleParamsMap[M] {
  if (method === 'schedule.timeline') return parseTimelineQuery(value) as ScheduleParamsMap[M]
  if (method === 'schedule.history') return parseScheduleHistoryQuery(value) as ScheduleParamsMap[M]
  const code = 'INVALID_CONTROL_REQUEST'
  if (method === 'schedule.result.read') return parseScheduleOccurrenceReference(value, code) as ScheduleParamsMap[M]
  if (method === 'schedule.result.publish') return parseScheduleResultPublish(value, code) as ScheduleParamsMap[M]
  if (method === 'schedule.catalog') return rpcRecord(value, [], code) as ScheduleParamsMap[M]
  if (method === 'schedule.occurrence.edit') return parseOccurrenceEdit(value, code) as ScheduleParamsMap[M]
  if (method === 'schedule.subscribe') {
    const p = rpcRecord(value, ['definition', 'target', 'mote', 'timing', 'operationId', 'inputEpoch'], code)
    parseScheduleDestination(p, code)
    string(p.operationId, code)
    parseScheduleDefinitionReference(p.definition, code)
    if (p.timing !== undefined) parseSchedulePluginTiming(p.timing, code)
    return p as ScheduleParamsMap[M]
  }
  const p = rpcRecord(value, method === 'schedule.list' ? ['target','scope','mote','self','limit','cursor'] : method === 'schedule.inspect' ? ['scheduleId','operationId'] :
    method === 'schedule.create' ? ['inputEpoch','target','mote','calendar','afterMs','everyMs','prompt','displayTitle','operationId','checkIn','managedSource'] : method === 'schedule.migrate' ? ['scheduleId','expectedRevision','operationId','mote','space','prompt']
      : method === 'schedule.update' ? ['scheduleId','expectedRevision','operationId','everyMs','prompt','scope','originalAt'] : ['scheduleId','expectedRevision','operationId'], code)
  if (method === 'schedule.list') {
    if ([p.target, p.scope, p.mote, p.self].filter(value => value !== undefined).length > 1)
      invalid('Choose self, one exact Agent, one execution directory, or one original Mote.', code)
    if (p.self !== undefined && p.self !== true) invalid('Schedule self must be true.', code)
    if (p.limit !== undefined && (typeof p.limit !== 'number' || !Number.isInteger(p.limit) || p.limit < 1 || p.limit > MAX_SCHEDULE_LIST_PAGE))
      invalid(`Schedule list limit must be between 1 and ${MAX_SCHEDULE_LIST_PAGE}.`, code)
    if (p.cursor !== undefined && (typeof p.cursor !== 'string' || !decodeScheduleListCursor(p.cursor)))
      invalid('Schedule continuation is invalid.', code)
    if (p.mote !== undefined) parseMotePreferencesTarget(p.mote, code)
    if (p.target !== undefined) parseScheduleTarget(p.target)
    if (p.scope !== undefined) {
      const scope = rpcRecord(p.scope, ['hostId','workspacePath'], code)
      string(scope.hostId, code); string(scope.workspacePath, code)
    }
  }
  else if (method === 'schedule.inspect') {
    if ((p.scheduleId !== undefined) === (p.operationId !== undefined)) invalid('Inspect requires exactly one schedule ID or original operation ID.', code)
    string(p.scheduleId ?? p.operationId, code)
  } else if (method === 'schedule.create') {
    parseScheduleDestination(p, code)
    if (p.managedSource !== undefined) parseAutomaticInputSource(p.managedSource)
    string(p.prompt, code, 64 * 1024); string(p.operationId, code)
    parseAgentScheduleTiming({ calendar: p.calendar, afterMs: p.afterMs, everyMs: p.everyMs, checkIn: p.checkIn }, code)
    if (p.displayTitle !== undefined) {
      const displayTitle = normalizeScheduleDisplayTitle(p.displayTitle)
      if (!displayTitle) invalid('Choose a single-line public schedule title of 1–80 characters.', code)
      return { ...p, displayTitle } as unknown as ScheduleParamsMap[M]
    }
  } else {
    if (method === 'schedule.migrate') {
      if ((p.mote === undefined) === (p.space === undefined)) invalid('Choose one original Mote or Space target.', code)
      parseMotePreferencesTarget(p.mote ?? p.space, code)
      if (p.prompt !== undefined) string(p.prompt, code, 64 * 1024)
    }
    if (method === 'schedule.update') {
      if (p.scope !== undefined && p.scope !== 'single' && p.scope !== 'future' && p.scope !== 'all')
        invalid('Use schedule scope single, future or all.', code)
      if (p.originalAt !== undefined) {
        occurrenceTime(p.originalAt, code)
        if (p.scope === 'all' || p.everyMs !== undefined) invalid('An original occurrence cannot select the entire rule.', code)
      }
      if (p.everyMs !== undefined && p.scope !== 'future' && p.scope !== 'all')
        invalid('Interval edits require explicit scope future or all. Use schedule occurrence edit to move one time.', code)
      if ((p.everyMs === undefined) === (p.prompt === undefined)) invalid('Update exactly one schedule field: interval or prompt.', code)
      if (p.prompt !== undefined) {
        string(p.prompt, code, 64 * 1024)
        if (typeof p.operationId === 'string' && /[\r\n]/u.test(p.operationId)) invalid('Use a single-line prompt update operation identity.', code)
      } else parseAgentScheduleTiming({ everyMs: p.everyMs })
    }
    string(p.scheduleId, code); string(p.operationId, code); integer(p.expectedRevision, code, 1)
  }
  // Send the safe default on the wire so an older Host cannot interpret it as a series edit.
  if (method === 'schedule.update' && p.prompt !== undefined && p.scope === undefined)
    return { ...p, scope: 'single' } as unknown as ScheduleParamsMap[M]
  return p as ScheduleParamsMap[M]
}
function occurrenceTime(value: unknown, code: string): asserts value is number {
  integer(value, code)
  if (!Number.isFinite(new Date(value).getTime())) invalid('The original occurrence time is not representable.', code)
}
function parseOccurrenceEdit(value: unknown, code: string): ScheduleOccurrenceEdit {
  const p = rpcRecord(value, ['scheduleId','expectedRevision','operationId','originalAt','change'], code)
  string(p.scheduleId, code); string(p.operationId, code); integer(p.expectedRevision, code, 1)
  occurrenceTime(p.originalAt, code)
  const change = rpcRecord(p.change, ['kind','at'], code)
  if (change.kind === 'move') occurrenceTime(change.at, code)
  else if ((change.kind !== 'skip' && change.kind !== 'restore') || change.at !== undefined) invalid('Choose one occurrence change.', code)
  return p as ScheduleOccurrenceEdit
}
export function parseScheduleRecord(value: unknown): ContinuousProgressLoop {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const p = rpcRecord(value, ['inputEpoch','loopId','hostId','agentSessionId','targetAgentId','originalAutomationTarget','providerId','workspacePath','calendar','afterMs','everyMs','occurrenceOverrides','checkIn','checkInState','revision','creationOperationId','creationRequestDigest','createdByAgent','lastMutation','futureIntentId','lastOccurrenceAt','intervalMs','prompt','displayTitle','nextCheckAt','status','pause','pendingCompletion','lastCompletionId','lastTickId','lastOutcome','lastTickAt','lastDecision','taskSource','managedSource','managedScheduleNote','currentDefinition','guidanceAdoptions','lastInputRef','moteWork','lastMotePublication','subscription','threadSpace','threadMigration','threadPromptRevisions'], code)
  if (p.displayTitle !== undefined && (p.displayTitle !== normalizeScheduleDisplayTitle(p.displayTitle) ||
      p.subscription !== undefined || !isAgentSchedule(p as ContinuousProgressLoop))) invalid('Invalid public schedule title.', code)
  optionalInputEpoch(p.inputEpoch)
  if (p.targetAgentId !== undefined) string(p.targetAgentId, code)
  const originalAutomationTarget = p.originalAutomationTarget === undefined ? undefined : parseScheduleTarget(p.originalAutomationTarget, code)
  if (originalAutomationTarget && (!p.targetAgentId || originalAutomationTarget.hostId !== p.hostId || originalAutomationTarget.workspacePath !== p.workspacePath))
    invalid('The Automation transfer must retain its original execution scope.', code)
  const work = p.moteWork === undefined ? undefined : parseMoteScheduledWork(p.moteWork)
  const subscription = p.subscription === undefined ? undefined : parseSavedScheduleSubscription(p.subscription, code)
  if (subscription) {
    parseSchedulePluginTiming({ calendar: p.calendar, everyMs: p.everyMs }, code)
    if (work && work.kind !== 'internal' || p.managedSource !== undefined || p.taskSource !== undefined || p.checkIn !== undefined || p.afterMs !== undefined)
      invalid('A subscription must retain its original recurring Agent schedule.', code)
  }
  const migration = p.threadMigration === undefined ? undefined : rpcRecord(p.threadMigration,
    ['operationId','expectedRevision','requestDigest','firstThreadOccurrenceAt','recordedAt','actor','prompt'], code)
  const threadSpace = p.threadSpace === undefined ? undefined : parseMotePreferencesTarget(p.threadSpace, code)
  if (threadSpace && (work || p.managedSource || p.checkIn ||
      threadSpace.expectedResource.hostId !== p.hostId || threadSpace.expectedResource.workspacePath !== p.workspacePath))
    invalid('The saved Thread belongs to another original resource.', code)
  if (migration) {
    const actor = rpcRecord(migration.actor, ['kind','id'], code)
    string(actor.id, code)
    if (actor.kind !== 'user' && actor.kind !== 'device' && actor.kind !== 'agent' || (!threadSpace && work?.kind !== 'internal') ||
        typeof migration.requestDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(migration.requestDigest) || subscription)
      invalid('The Thread migration lacks its original recorded authority or topology.', code)
    string(migration.operationId, code); string(p.futureIntentId, code)
    integer(migration.expectedRevision, code, 1); integer(migration.firstThreadOccurrenceAt, code); integer(migration.recordedAt, code)
    if (typeof p.revision !== 'number' || p.revision <= migration.expectedRevision ||
        p.lastInputRef !== undefined && parseContinuousProgressInputReference(p.lastInputRef, code).futureIntent.occurrenceAt >= migration.firstThreadOccurrenceAt)
      invalid('Thread migration overlaps the original input history.', code)
    if (migration.prompt !== undefined) string(migration.prompt, code, 64 * 1024)
  }
  if (p.threadPromptRevisions !== undefined) {
    if ((!threadSpace && work?.kind !== 'internal') || subscription || !Array.isArray(p.threadPromptRevisions))
      invalid('Schedule prompt revisions must belong to an ordinary Thread.', code)
    const operations = new Set<string>()
    let previousRevision = 0
    for (const value of p.threadPromptRevisions) {
      const r = rpcRecord(value, ['operationId','expectedRevision','requestDigest','recordedAt','actor','prompt','selection'], code)
      if (r.selection !== undefined) parsePromptSelection(r.selection, code)
      const actor = rpcRecord(r.actor, ['kind','id'], code)
      string(actor.id, code); string(r.operationId, code); string(r.prompt, code, 64 * 1024)
      integer(r.expectedRevision, code, 1); integer(r.recordedAt, code)
      if (actor.kind !== 'user' && actor.kind !== 'device' && actor.kind !== 'agent' ||
          typeof r.requestDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(r.requestDigest) ||
          r.expectedRevision <= previousRevision || typeof p.revision !== 'number' || r.expectedRevision >= p.revision ||
          operations.has(r.operationId))
        invalid('Schedule prompt revisions disagree with their original order or authority.', code)
      operations.add(r.operationId)
      previousRevision = r.expectedRevision
    }
  }
  if (work) {
    if (work.mote.expectedResource.hostId !== p.hostId || !migration && p.futureIntentId !== undefined || p.managedSource !== undefined || p.taskSource !== undefined || p.checkIn !== undefined)
      invalid('A Mote assignment has one logical owner and one work delivery.', code)
  }
  if (p.lastMotePublication !== undefined) {
    const publication = rpcRecord(p.lastMotePublication, ['conversationId', 'messageId', 'operationId', 'occurrenceAt', 'agentSessionId', 'runId'], code)
    for (const field of ['conversationId', 'messageId', 'operationId']) string(publication[field], code)
    integer(publication.occurrenceAt, code)
    if (work?.kind === 'internal' || threadSpace) {
      string(publication.agentSessionId, code); string(publication.runId, code)
      if (publication.messageId !== moteScheduleInputOperationId(String(p.loopId), Number(publication.occurrenceAt))) invalid('The work receipt names a different original input.', code)
    } else if (publication.agentSessionId !== undefined || publication.runId !== undefined)
      invalid('Only the original internal Thread can name its admitted Run.', code)
    if (!p.moteWork && !threadSpace || publication.occurrenceAt !== p.lastOccurrenceAt || publication.operationId !== `scheduled/${p.loopId}/${publication.occurrenceAt}`)
      invalid('The publication belongs to another arrangement or occurrence.', code)
  }
  if (p.managedSource !== undefined) parseAutomaticInputSource(p.managedSource)
  if (p.managedScheduleNote !== undefined) string(p.managedScheduleNote, code, 64 * 1024)
  const definition = p.currentDefinition === undefined ? undefined : parseContinuousProgressDefinition(p.currentDefinition)
  const adoptions = p.guidanceAdoptions === undefined ? undefined : parseContinuousProgressGuidanceAdoptions(p.guidanceAdoptions)
  if (p.lastInputRef !== undefined) {
    const reference = parseContinuousProgressInputReference(p.lastInputRef, code)
    const matches = (item: { intentId: string; operationId: string }) =>
      item.intentId === reference.futureIntent.intentId && item.operationId === reference.definitionOperationId
    const base = (definition?.baseIntentId ?? p.futureIntentId) === reference.futureIntent.intentId &&
      p.creationOperationId === reference.definitionOperationId
    if (reference.inputKey.agentSessionId !== (originalAutomationTarget ?? p).agentSessionId ||
        !sameAutomaticInputSource(reference.managedSource, p.managedSource as AutomaticInputSource | undefined) ||
        !(base || definition && matches(definition) || adoptions?.some(item => matches(item.oldDefinition) || matches(item.newDefinition))))
      invalid('The original input reference belongs to another schedule target, source or definition.', code)
  }
  if (work?.kind === 'internal' && !migration) {
    if (p.agentSessionId !== '' || p.providerId !== '' || p.lastInputRef !== undefined)
      invalid('A Mote Thread arrangement has no pinned Agent target.', code)
    string(p.workspacePath, code)
  } else parseScheduleTarget({ hostId: p.hostId, agentSessionId: p.agentSessionId, providerId: p.providerId, workspacePath: p.workspacePath }, code)
  string(p.loopId, code); string(p.prompt, code, 64 * 1024); integer(p.intervalMs, code, 1); integer(p.nextCheckAt, code)
  if (!['active','paused','stopped'].includes(p.status as string)) invalid('Schedule state is invalid.', code)
  if (p.pause !== undefined) validateContinuousProgressPause(p.pause)
  if (p.calendar !== undefined || p.afterMs !== undefined || p.everyMs !== undefined || p.checkIn !== undefined)
    parseAgentScheduleTiming({ calendar: p.calendar, afterMs: p.afterMs, everyMs: p.everyMs, checkIn: p.checkIn }, code)
  if (p.checkIn !== undefined) parseAgentScheduleCheckIn(p.checkIn, code)
  if (p.checkInState !== undefined) {
    if (p.checkIn === undefined) invalid('Quiet follow-up state requires its saved policy.', code)
    const state = rpcRecord(p.checkInState, ['lastClaimAt','budgetDate','budgetUsed','unanswered'], code)
    for (const key of ['lastClaimAt','budgetUsed']) if (state[key] !== undefined) integer(state[key], code)
    if (state.budgetDate !== undefined && (typeof state.budgetDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(state.budgetDate))) invalid('Quiet follow-up budget day is invalid.', code)
    if ((state.budgetDate === undefined) !== (state.budgetUsed === undefined)) invalid('Quiet follow-up budget is incomplete.', code)
    if (state.unanswered !== undefined) {
      const unanswered = rpcRecord(state.unanswered, ['humanId','humanCreatedAt','claimAt'], code)
      string(unanswered.humanId, code); integer(unanswered.humanCreatedAt, code); integer(unanswered.claimAt, code)
    }
  }
  if (p.createdByAgent !== undefined) {
    const creator = rpcRecord(p.createdByAgent, ['hostId', 'agentSessionId'], code)
    string(creator.hostId, code)
    string(creator.agentSessionId, code)
  }
  if (p.revision !== undefined) integer(p.revision, code, 1)
  if (p.creationRequestDigest !== undefined && (typeof p.creationRequestDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(p.creationRequestDigest))) invalid('Schedule creation receipt is invalid.', code)
  for (const key of ['creationOperationId','futureIntentId','lastCompletionId','lastTickId','lastDecision']) if (p[key] !== undefined) string(p[key], code, 64 * 1024)
  for (const key of ['lastOccurrenceAt','lastTickAt']) if (p[key] !== undefined) integer(p[key], code)
  if (p.lastOutcome !== undefined && !['sent','skipped','unknown'].includes(p.lastOutcome as string)) invalid('Schedule outcome is invalid.', code)
  if (p.lastMutation !== undefined) {
    const m = rpcRecord(p.lastMutation, ['operationId','action','expectedRevision','requestDigest','phase'], code)
    const progress = p.calendar === undefined && p.afterMs === undefined && p.everyMs === undefined && (p.taskSource as { kind?: string } | undefined)?.kind !== 'goal'
    string(m.operationId, code); integer(m.expectedRevision, code, m.action === 'update' || progress ? 0 : 1)
    if (m.action === 'update') {
      if (p.calendar !== undefined || p.afterMs !== undefined || p.taskSource && (p.taskSource as {kind?: string}).kind === 'goal' || m.phase !== undefined || typeof m.requestDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(m.requestDigest)) invalid('Progress update receipt is invalid.', code)
    } else if (progress) {
      if (!['pause','resume','stop','check'].includes(m.action as string) || typeof m.requestDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(m.requestDigest) || !['prepared','settled'].includes(m.phase as string)) invalid('Progress action receipt is invalid.', code)
    } else if (!['pause','resume','cancel'].includes(m.action as string) || m.requestDigest !== undefined || m.phase !== undefined && !['prepared','settled'].includes(m.phase as string)) invalid('Schedule action is invalid.', code)
  }
  if (p.occurrenceOverrides !== undefined) {
    if (!supportsScheduleOccurrenceOverrides(p as unknown as ContinuousProgressLoop)) invalid('Occurrence changes require an editable repeating arrangement.', code)
    const overrides = rpcRecord(p.occurrenceOverrides, ['anchorAt','entries'], code)
    occurrenceTime(overrides.anchorAt, code)
    if (!Array.isArray(overrides.entries)) invalid('Occurrence changes must be a list.', code)
    const reserved = new Set<number>()
    for (const entry of overrides.entries) {
      const edit = rpcRecord(entry, ['originalAt','at'], code)
      occurrenceTime(edit.originalAt, code)
      if (reserved.has(edit.originalAt)) invalid('Two occurrences reserve the same time.', code)
      reserved.add(edit.originalAt)
      if (edit.at === null) continue
      occurrenceTime(edit.at, code)
      if (edit.at === edit.originalAt) continue
      if (reserved.has(edit.at)) invalid('Two occurrences reserve the same time.', code)
      reserved.add(edit.at)
    }
  }
  if (p.pendingCompletion !== undefined) {
    const claim = rpcRecord(p.pendingCompletion, ['id','operationId','threadInput','condition','inputByte','prompt','agentMuxNote','futureIntent','restoredFrom'], code)
    string(claim.id, code); string(claim.operationId, code)
    if (claim.threadInput !== undefined) {
      if ((!threadSpace && work?.kind !== 'internal') ||
          claim.operationId !== `scheduled/${p.loopId}/${p.nextCheckAt}` || claim.id !== claim.operationId ||
          claim.condition !== undefined || claim.futureIntent !== undefined)
        invalid('The Thread preparation must belong to this scheduled occurrence.', code)
      if (claim.threadInput !== null) {
        let key
        try { key = validateAgentPromptInputKey(claim.threadInput) }
        catch { return invalid('Invalid original Thread input.', code) }
        if (key.kind !== 'prompt' || key.attemptId !== undefined ||
            key.submissionId !== moteScheduleInputOperationId(p.loopId, p.nextCheckAt))
          invalid('The original Thread input must belong to this scheduled occurrence.', code)
      }
    }
    if (claim.condition !== undefined) validateAgentPromptCondition(claim.condition)
    if (claim.inputByte !== undefined) integer(claim.inputByte, code)
    for (const key of ['prompt','agentMuxNote']) if (claim[key] !== undefined) string(claim[key], code, 64 * 1024)
    if (claim.futureIntent !== undefined) {
      const occurrence = rpcRecord(claim.futureIntent, ['intentId','occurrenceAt'], code)
      string(occurrence.intentId, code); integer(occurrence.occurrenceAt, code)
    }
    if (claim.restoredFrom !== undefined) {
      string(claim.restoredFrom, code)
      if (p.calendar !== undefined || p.afterMs !== undefined || p.everyMs !== undefined || claim.futureIntent !== undefined ||
          claim.condition === undefined || claim.restoredFrom === validateAgentPromptCondition(claim.condition).expectedRun.runId)
        invalid('The restored-idle claim does not identify an earlier Run of this original arrangement.', code)
    }
  }
  if (p.taskSource !== undefined) {
    parseProgressTaskSource(p.taskSource, code)
  }
  return structuredClone(subscription ? { ...p, subscription } : p) as ContinuousProgressLoop
}
/** Original Feature source shape, shared by public progress arguments and records. */
export function parseProgressTaskSource(value: unknown, code: 'INVALID_CONTROL_REQUEST' | 'CONTROL_PROTOCOL_ERROR' = 'INVALID_CONTROL_REQUEST'): Exclude<import('./continuous-progress-scheduler.js').ContinuousProgressTaskSource, { kind: 'goal' }> {
  const source = rpcRecord(value, ['kind','root','ownerId','readerPath'], code)
  if (source.kind !== undefined && source.kind !== 'feature') invalid('The task source kind is invalid.', code)
  for (const key of ['root','ownerId','readerPath']) string(source[key], code)
  return source as Exclude<import('./continuous-progress-scheduler.js').ContinuousProgressTaskSource, { kind: 'goal' }>
}
export function validateScheduleRpcResult<M extends ScheduleMethod>(method: M, value: unknown, params?: ScheduleParamsMap[M], expectedViewer?: ContinuousProgressTarget): ScheduleResultMap[M] {
  if (method === 'schedule.timeline') return parseTimelinePage(value, params as TimelineQuery | undefined) as ScheduleResultMap[M]
  if (method === 'schedule.history') return parseScheduleHistoryPage(value, params as ScheduleHistoryQuery | undefined) as ScheduleResultMap[M]
  const code = 'CONTROL_PROTOCOL_ERROR'
  if (method === 'schedule.result.read' || method === 'schedule.result.publish') {
    const publish = method === 'schedule.result.publish'
    const p = rpcRecord(value, publish ? ['record', 'diskDurability'] : ['record'], code)
    if (publish && p.diskDurability !== 'confirmed') invalid('Schedule result persistence is unconfirmed.', code)
    if (!publish && p.record === null) return p as ScheduleResultMap[M]
    const record = parseScheduleResultRecord(p.record, code)
    if (params) {
      const request = publish ? params as ScheduleResultPublish : { reference: params as ScheduleOccurrenceReference }
      if (continuousProgressRequestDigest(record.reference) !== continuousProgressRequestDigest(request.reference) ||
          ('result' in request && continuousProgressRequestDigest(record.result) !== continuousProgressRequestDigest(request.result)))
        invalid('Schedule result belongs to another input or occurrence.', code)
    }
    return p as ScheduleResultMap[M]
  }
  if (method === 'schedule.catalog') {
    const catalog = rpcRecord(value, ['definitions', 'issues', 'executionScope'], code)
    if (catalog.executionScope !== 'connected-host' || !Array.isArray(catalog.definitions) || !Array.isArray(catalog.issues))
      invalid('Schedule catalog coverage is unconfirmed.', code)
    const definitions = catalog.definitions.map(entry => parseScheduleCatalogEntry(entry, code))
    catalog.issues.forEach(issue => string(issue, code))
    return { ...catalog, definitions } as ScheduleResultMap[M]
  }
  const p = { ...rpcRecord(value, method === 'schedule.list' ? ['schedules','executionScope','moteScope','selfScope','agentScope','nextCursor'] : method === 'schedule.inspect' ? ['schedule','executionScope','input','occurrenceEdit'] :
    method === 'schedule.occurrence.edit' ? ['schedule','executionScope','diskDurability','occurrenceEdit'] : ['schedule','executionScope','diskDurability'], code) }
  if (p.executionScope !== 'connected-host') invalid('The schedule execution scope is unconfirmed.', code)
  let moteScope: MoteScheduleScope | undefined
  let agentScope: AutomationAgentScope | undefined
  let listScope: ExplicitScheduleList | undefined
  if (method === 'schedule.list') {
    const query = params as ScheduleParamsMap['schedule.list'] | undefined
    if (query?.self || p.selfScope !== undefined) {
      if (query && !query.self) invalid('Schedule list returned an unexpected self scope.', code)
      const self = rpcRecord(p.selfScope, ['target','mote','issue'], code)
      const target = parseScheduleTarget(self.target, code)
      if (expectedViewer && !sameContinuousProgressTarget(target, expectedViewer))
        invalid('Schedule self does not match the authenticated Agent.', code)
      if (self.issue !== undefined) string(self.issue, code)
      listScope = self.mote === undefined ? { target } : { mote: parseMotePreferencesTarget(self.mote, code) }
    } else listScope = query
    if (p.agentScope !== undefined) {
      if ((query || listScope) && !listScope?.target) invalid('Schedule list returned an unexpected Agent scope.', code)
      agentScope = parseAutomationAgentScope(p.agentScope, listScope?.target)
      listScope ??= { target: agentScope.target }
    }
    if (listScope?.mote || p.moteScope !== undefined) {
      if (listScope && !listScope.mote) invalid('Schedule list returned an unexpected Mote scope.', code)
      moteScope = parseMoteScheduleScope(p.moteScope, code)
    }
    if (!Array.isArray(p.schedules) || p.schedules.length > (query ? scheduleListPageSize(query) : MAX_SCHEDULE_LIST_PAGE))
      invalid('Schedule results must be bounded.', code)
    if (p.nextCursor !== undefined) {
      const next = typeof p.nextCursor === 'string' ? decodeScheduleListCursor(p.nextCursor) : undefined
      const prior = query?.cursor && decodeScheduleListCursor(query.cursor)
      if (!next || !p.schedules.length ||
          prior && (next.scope !== prior.scope || next.through !== prior.through || next.after <= prior.after))
        invalid('Schedule continuation did not advance in its original range.', code)
    }
    p.schedules = p.schedules.map(parseScheduleRecord)
  } else if (p.schedule !== null || method !== 'schedule.inspect') p.schedule = parseScheduleRecord(p.schedule)
  if (method === 'schedule.inspect' && p.input !== undefined) {
    const reference = (p.schedule as ContinuousProgressLoop | null)?.lastInputRef
    if (!reference) invalid('Input observation requires its original saved schedule reference.', code)
    parseContinuousProgressInputReading(p.input, reference)
  }
  const occurrenceEdit = p.occurrenceEdit === undefined ? undefined : parseOccurrenceEdit(p.occurrenceEdit, code)
  if (occurrenceEdit && (!p.schedule || (p.schedule as ContinuousProgressLoop).loopId !== occurrenceEdit.scheduleId ||
      ((p.schedule as ContinuousProgressLoop).revision ?? 0) <= occurrenceEdit.expectedRevision))
    invalid('Occurrence change receipt belongs to another arrangement.', code)
  if (method === 'schedule.occurrence.edit' && !occurrenceEdit) invalid('The occurrence change receipt is missing.', code)
  if (method !== 'schedule.list' && method !== 'schedule.inspect' && p.diskDurability !== 'confirmed') invalid('Schedule persistence is unconfirmed.', code)
  const records = method === 'schedule.list' ? p.schedules as ContinuousProgressLoop[] : p.schedule === null ? [] : [p.schedule as ContinuousProgressLoop]
  for (const schedule of records) {
    if (!isAgentSchedule(schedule) || !schedule.revision || !(schedule.futureIntentId || schedule.moteWork || schedule.threadSpace) || !schedule.creationOperationId) invalid('Schedule identity or admission is unconfirmed.', code)
    if (method === 'schedule.list') {
      if (listScope && !matchesScheduleList(schedule, listScope, moteScope, agentScope))
        invalid('Schedule list returned an arrangement outside its original scope.', code)
    } else if (params) {
      if (method === 'schedule.create') {
        const request = params as ScheduleParamsMap['schedule.create']
        if (!scheduleMatchesCreation(schedule, request)) invalid('Schedule receipt belongs to different intent or target.', code)
      } else if (method === 'schedule.subscribe') {
        if (!scheduleMatchesSubscription(schedule, params as ScheduleSubscribe))
          invalid('Subscription receipt belongs to another definition or target.', code)
      } else if (method === 'schedule.inspect') {
        const request = params as ScheduleParamsMap['schedule.inspect']
        if (request.scheduleId ? schedule.loopId !== request.scheduleId : ![schedule.creationOperationId, schedule.lastMutation?.operationId, occurrenceEdit?.operationId, schedule.pendingCompletion?.operationId, schedule.lastTickId, schedule.threadMigration?.operationId, ...(schedule.lastInputRef ? [agentPromptInputId(schedule.lastInputRef.inputKey)] : [])].includes(request.operationId) && !schedule.guidanceAdoptions?.some(receipt => receipt.operationId === request.operationId) &&
            !schedule.threadPromptRevisions?.some(receipt => receipt.operationId === request.operationId)) invalid('Schedule inspection returned another identity.', code)
      } else if (method === 'schedule.occurrence.edit') {
        const edit = params as ScheduleOccurrenceEdit
        if (!scheduleMatchesOccurrenceEdit(occurrenceEdit, edit)) invalid('Occurrence change receipt does not match its original request.', code)
      } else if (method === 'schedule.migrate') {
        const request = params as ScheduleParamsMap['schedule.migrate']
        const matchesTarget = request.mote
          ? schedule.moteWork?.kind === 'internal' && sameMotePreferencesTarget(schedule.moteWork.mote, request.mote)
          : schedule.threadSpace && sameMotePreferencesTarget(schedule.threadSpace, request.space)
        if (schedule.loopId !== request.scheduleId || !matchesTarget || schedule.threadMigration?.operationId !== request.operationId ||
            schedule.threadMigration.expectedRevision !== request.expectedRevision ||
            schedule.threadMigration.requestDigest !== continuousProgressRequestDigest(request))
          invalid('Schedule migration receipt differs from the original request.', code)
      } else {
        const update = method === 'schedule.update' ? params as ScheduleParamsMap['schedule.update'] : undefined
        if (update?.prompt !== undefined) {
          const thread = schedule.threadPromptRevisions?.find(receipt => receipt.operationId === update.operationId)
          const saved = thread ?? schedule.guidanceAdoptions?.find(receipt => receipt.operationId === update.operationId && receipt.state === 'adopted')
          if (schedule.loopId !== update.scheduleId || (schedule.revision ?? 0) <= update.expectedRevision ||
              saved?.prompt !== update.prompt || saved.expectedRevision !== update.expectedRevision ||
              saved.requestDigest !== continuousProgressRequestDigest(parseScheduleRpcParams('schedule.update', update)) ||
              saved.selection?.scope !== (update.scope ?? 'single') ||
              saved.selection.scope === 'single' && update.originalAt !== undefined && saved.selection.originalAt !== update.originalAt)
            invalid('Schedule prompt receipt differs from its original update.', code)
          continue
        }
        const request = params as ScheduleMutation
        if (schedule.loopId !== request.scheduleId || schedule.revision !== request.expectedRevision + 1 || schedule.lastMutation?.operationId !== request.operationId || schedule.lastMutation.action !== method.slice('schedule.'.length)) invalid('Schedule mutation receipt does not match its original request.', code)
        if (method === 'schedule.update') { if (schedule.lastMutation.action !== 'update' || schedule.lastMutation.requestDigest !== continuousProgressRequestDigest(request) || schedule.everyMs !== (request as ScheduleParamsMap['schedule.update']).everyMs) invalid('Schedule interval receipt differs from its original update.', code); continue }
        if ('phase' in schedule.lastMutation && schedule.lastMutation.phase === 'prepared') invalid('Schedule mutation is still preparing.', code)
        const expectedStatus = method === 'schedule.resume' ? 'active' : method === 'schedule.pause' ? 'paused' : 'stopped'
        if (schedule.status !== expectedStatus) invalid('Schedule mutation did not establish its requested state.', code)
      }
    }
  }
  return p as ScheduleResultMap[M]
}

function parseScheduleHistoryPage(value: unknown, request?: ScheduleHistoryQuery): ScheduleHistoryPage {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const p = rpcRecord(value, ['scheduleId', 'from', 'to', 'executionScope', 'coverage', 'entries', 'nextCursor', 'buckets', 'publications', 'publicationBuckets'], code)
  const grouped = p.buckets !== undefined
  const window = historyWindow(p, code, grouped ? maxSummaryWindowMs : historyMaxMs)
  if (p.executionScope !== 'connected-host' || p.coverage !== 'recorded-inputs' && p.coverage !== 'recorded-publications' && p.coverage !== 'unconfirmed' ||
      request && (request.scheduleId !== window.scheduleId || request.from !== window.from || request.to !== window.to) ||
      request && grouped !== !!request.bucketStarts ||
      !Array.isArray(p.entries) || (grouped && p.entries.length !== 0) || p.entries.length > (request ? scheduleHistoryPageSize(request) : 100))
    invalid('The schedule history page does not match its requested scope.', code)
  let publications: MoteWorkPublication[] | undefined
  if (p.coverage === 'recorded-publications' && !grouped) {
    if (!Array.isArray(p.publications) || p.entries.length || p.publications.length > (request ? scheduleHistoryPageSize(request) : summaryPageSize))
      invalid('Expected a bounded page of original Mote publications.', code)
    let before = window.to
    publications = p.publications.map(value => {
      const row = rpcRecord(value, ['operationId', 'occurrenceAt', 'conversationId', 'messageId'], code)
      const { operationId, occurrenceAt, conversationId, messageId } = row
      integer(occurrenceAt, code)
      string(conversationId, code)
      string(messageId, code)
      if (occurrenceAt < window.from || occurrenceAt >= before || operationId !== `scheduled/${window.scheduleId}/${occurrenceAt}`)
        return invalid('A publication does not match the original schedule occurrence.', code)
      before = occurrenceAt
      return { operationId, occurrenceAt, conversationId, messageId }
    })
  } else if (p.publications !== undefined) invalid('Mote publications require publication coverage.', code)
  let publicationBuckets: SchedulePublicationBucket[] | undefined
  if (p.coverage === 'recorded-publications' && grouped) {
    if (!Array.isArray(p.publicationBuckets) || p.publicationBuckets.length > maxBucketCount ||
      !Array.isArray(p.buckets) || p.buckets.length || p.nextCursor !== null)
      invalid('Expected grouped Mote publications without native input history.', code)
    const ends = request?.bucketStarts && new Map(request.bucketStarts.map((at, i, starts) => [at, starts[i + 1] ?? window.to]))
    let previousEnd = window.from
    publicationBuckets = p.publicationBuckets.map(value => {
      const row = rpcRecord(value, ['from', 'to', 'count', 'firstAt', 'lastAt'], code)
      const { from, to, count, firstAt, lastAt } = row
      integer(from, code); integer(to, code); integer(count, code, 1); integer(firstAt, code); integer(lastAt, code)
      if (from < previousEnd || from >= to || to > window.to || firstAt < from || lastAt >= to || firstAt > lastAt ||
          (count === 1) !== (firstAt === lastAt) || ends && ends.get(from) !== to)
        return invalid('A publication bucket does not match the original schedule window.', code)
      previousEnd = to
      return { from, to, count, firstAt, lastAt }
    })
  } else if (p.publicationBuckets !== undefined) invalid('Mote publication buckets require grouped publication coverage.', code)
  if (p.nextCursor !== null) {
    historyCursor(p.nextCursor, code)
    if (p.nextCursor === request?.cursor) invalid('The schedule history cursor did not advance.', code)
  }
  let before = window.to
  const entries = (p.entries as unknown[]).map(entry => {
    const original = rpcRecord(entry, ['operationId', 'occurrenceAt', 'runId', 'recap', 'delivery', 'nativeResult', 'agentSessionId', 'threadId', 'execution'], code)
    string(original.operationId, code)
    integer(original.occurrenceAt, code)
    if (original.occurrenceAt < window.from || original.occurrenceAt >= window.to || original.occurrenceAt > before)
      invalid('A schedule history entry is outside its original time window or order.', code)
    before = original.occurrenceAt
    const runId = original.runId
    string(runId, code)
    if (original.agentSessionId !== undefined || original.threadId !== undefined) {
      string(original.agentSessionId, code); string(original.threadId, code)
    }
    let recap: ScheduleHistoryEntry['recap'] = null
    if (original.recap !== null) {
      const value = rpcRecord(original.recap, ['text', 'truncated'], code)
      const { text, truncated } = value
      if (typeof text !== 'string' || !text.length || text.length > scheduleEventRecapLimit || typeof truncated !== 'boolean')
        invalid('The original schedule event recap is invalid.', code)
      recap = { text, truncated }
    }
    const facts = parseContinuousProgressDelivery(original.delivery, original.nativeResult)
    const state = facts.nativeResult.state
    const execution: ScheduleHistoryEntry['execution'] = state === 'completed' ? 'executed'
      : state === 'failed' || state === 'interrupted' || facts.delivery === 'not-applied' ? 'failed' : undefined
    if (original.execution !== undefined && original.execution !== execution)
      invalid('The execution result conflicts with the original receipt.', code)
    return { operationId: original.operationId, occurrenceAt: original.occurrenceAt, runId, recap,
      ...(original.agentSessionId === undefined ? {} : { agentSessionId: original.agentSessionId as string, threadId: original.threadId as string }),
      ...facts, ...(execution ? { execution } : {}) }
  })
  const buckets = grouped ? parseHistoryBuckets(p.buckets, window, request) : undefined
  return { ...window, executionScope: 'connected-host', coverage: p.coverage, entries, nextCursor: p.nextCursor,
    ...(publications ? { publications } : {}), ...(publicationBuckets ? { publicationBuckets } : {}), ...(buckets ? { buckets } : {}) }
}

function parseHistoryBuckets(value: unknown, window: { from: number; to: number }, request?: ScheduleHistoryQuery): ScheduleHistoryBucket[] {
  const code = 'CONTROL_PROTOCOL_ERROR'
  if (!Array.isArray(value) || value.length > maxBucketCount) invalid('Expected bounded groups of recorded schedule inputs.', code)
  let previousEnd = window.from, total = 0
  const ends = request?.bucketStarts && new Map(request.bucketStarts.map((at, i, starts) => [at, starts[i + 1] ?? window.to]))
  return Array.from(value, item => {
    const bucket = rpcRecord(item, ['from', 'to', 'groups'], code)
    const { from, to } = bucket
    integer(from, code); integer(to, code)
    if (from < previousEnd || to <= from || to > window.to || ends && ends.get(from) !== to ||
        !Array.isArray(bucket.groups) || !bucket.groups.length || bucket.groups.length > summaryPageSize)
      invalid('A history bucket does not match the original requested range.', code)
    previousEnd = to
    const seen = new Set<string>()
    const groups = Array.from(bucket.groups, value => {
      const group = rpcRecord(value, ['delivery', 'nativeState', 'count', 'originalLabel', 'firstAt', 'lastAt'], code)
      const { count, originalLabel, firstAt, lastAt } = group
      if (originalLabel !== null && (typeof originalLabel !== 'string' || !originalLabel.length ||
          originalLabel.length > scheduleEventLabelLimit || /[\r\n\u2028\u2029]/u.test(originalLabel))) invalid('The original schedule event label is invalid.', code)
      integer(count, code, 1); integer(firstAt, code); integer(lastAt, code)
      const { delivery, nativeState } = parseContinuousProgressOutcome(group.delivery, group.nativeState)
      const key = delivery + '/' + nativeState
      total += count
      if (seen.has(key) || firstAt < from || lastAt < firstAt || lastAt >= to || count === 1 && firstAt !== lastAt ||
          total > (request ? scheduleHistoryPageSize(request) : summaryPageSize)) invalid('The history group count or recorded times are invalid.', code)
      seen.add(key)
      return { delivery, nativeState, count, originalLabel, firstAt, lastAt }
    })
    return { from, to, groups }
  })
}
export function isScheduleRpcResult(method: ScheduleMethod, value: unknown): boolean {
  try { validateScheduleRpcResult(method, value); return true } catch { return false }
}
