import { dequal } from 'dequal'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { ContinuousProgressLoop } from '../continuous-progress-scheduler.js'
import type { MoteDialogueIdentity } from './dialogue.js'
import { parseContinuousProgressInputReading, type ContinuousProgressInputReading } from '../continuous-progress-input.js'
export * from '../continuous-progress-input.js'
import { parseContinuousProgressDefinitionReference, parseContinuousProgressDefinition, parseContinuousProgressGuidanceAdoption, parseContinuousProgressGuidanceAdoptions, type ContinuousProgressDefinitionReference, type ContinuousProgressDefinition, type ContinuousProgressGuidanceAdoption } from '../continuous-progress-definition.js'
import { sameConnectionApplication } from '../connections-contract.js'
import { parseConnectionApplication } from '../room-binding-codec.js'
import { deriveObjectId } from '../object-id.js'
import { parseScheduleRecord } from '../public-rpc-schedules.js'
import { AgentMuxError } from '../errors.js'
import { rpcRecord } from '../rpc-data.js'
import type { ConnectionApplication } from '../connections-contract.js'
import type { AgentMuxSpaceFact } from '../space-control.js'
import { parseFileReadParams, parseFileReadResult, type FileDocument, type FileReadResource, type FileReadResult,
  type FileResource } from '../public-rpc-files.js'

/** Durable home of the default Mote, independent of its name and appearance. */
export const PMO_TEAMS_TOPIC_ID = 'launcher:leader'
export function isPrimaryMoteSpace(space: Pick<AgentMuxSpaceFact, 'kind' | 'topicId'>): boolean {
  return space.kind === 'mote' && space.topicId === PMO_TEAMS_TOPIC_ID
}

/** Values are serialized only by the original MOTE.md owner. No YAML lives here. */
export type MoteDefaultConversation = { hostId: string; sessionId: string; displayWorkspaceId: string; groupId: string; tabId: string; regionId: string }
export type MoteMainRolloverPolicy = { kind: 'keep-current' } | { kind: 'idle'; idleMs: number }
export type MoteMainTransitionMarker = { operationId: string; intentDigest: string; effectiveAt: number }
export type MotePresencePreferences = { enabled: boolean; intervalMs: number }
export const DEFAULT_MOTE_PRESENCE: Readonly<MotePresencePreferences> = Object.freeze({ enabled: true, intervalMs: 1_800_000 })

/** The stable source that issued this Mote's heartbeats across role revisions. */
export function motePresenceSourceId({ hostId, moteId }: MoteDialogueIdentity): string {
  return 'mote-main:' + bytesToHex(sha256(utf8ToBytes(JSON.stringify({ hostId, moteId }))))
}
export function isMoteHeartbeatSchedule(record: Pick<ContinuousProgressLoop, 'managedSource'>, sourceId: string): boolean {
  return record.managedSource?.sourceId === sourceId
}

/** A typed decimal minute count, as positive whole milliseconds, or null. Only plain decimals are read:
 * an exponent or a hex prefix is not a duration someone typed. The product is rounded so binary floating
 * point cannot reject an ordinary value such as 0.27, which Core then stores as an exact safe integer. */
export function moteMinutesToMs(value: string, options: { wholeMinutes?: boolean } = {}): number | null {
  const text = value.trim()
  if (!(options.wholeMinutes ? /^\d+$/u : /^(?:\d+(?:\.\d*)?|\.\d+)$/u).test(text)) return null
  const ms = Math.round(Number(text) * 60_000)
  return Number.isSafeInteger(ms) && ms > 0 && (!options.wholeMinutes || ms >= 60_000) ? ms : null
}
export type MoteQuickDefaults = { executorId?: string; fallbackExecutorIds?: string[]; conversation?: MoteDefaultConversation; conversationRevision?: string; /** Retained legacy file value; no lifecycle execution effect. */ recovery?: 'startup' | 'on-open'; presence?: MotePresencePreferences; conversationRollover?: MoteMainRolloverPolicy; conversationTransition?: MoteMainTransitionMarker }
/** The original primary choice also represents a saved one-item list. */
export function moteExecutorPriority(defaults: Pick<MoteQuickDefaults, 'executorId' | 'fallbackExecutorIds'>): readonly string[] {
  return defaults.executorId ? [defaults.executorId, ...(defaults.fallbackExecutorIds ?? [])] : []
}
export type MoteGuidanceReading = { availableRevision: string; currentDefinition: ContinuousProgressDefinitionReference | ContinuousProgressDefinition | null; adoptedRevision: string | null; adoptions: ContinuousProgressGuidanceAdoption[] }
export type MoteMaintenanceAdoption = ContinuousProgressGuidanceAdoption & { loopId: string }
export type MoteGuidanceAdoptionAction = { kind: 'adopt-current-guidance'; expectedSchedule: { loopId: string; revision: number }; expectedMain: { roleRevision: string; reference: MoteDefaultConversation }; expectedDefinition: ContinuousProgressDefinitionReference; guidanceRevision: string }
export type MotePresenceReading = { status: 'active' | 'paused' | 'disabled' | 'unbound' | 'unconfirmed'; schedule: import('../continuous-progress-scheduler.js').ContinuousProgressLoop | null; issue: string | null; guidance?: MoteGuidanceReading; input?: ContinuousProgressInputReading }
export type MoteQuickPreferencesWriteContext = (import('../connection-enrollment-contract.js').ConnectionEnrollmentCallContext |
  { actor?: never; signal?: AbortSignal; assertCurrent(): void | Promise<void> }) & {
    /** After all original settings checks, immediately before the Files CAS. */
    beforeWrite?: () => Promise<void>
  }
export interface MoteQuickPreferencesPort {
  read(input: MoteQuickPreferencesReadInput): Promise<MoteQuickPreferencesReadResult>
  save(input: MoteQuickPreferencesSaveParams, context?: MoteQuickPreferencesWriteContext): Promise<MoteQuickPreferencesSaveResult>
}
/** Generation of one changed Main, shared by the writer and its exact original-operation reader. */
export function moteChangedMainRoleRevision(spaceId: string, operationId: string, documentRevision: string | null): string {
  return deriveObjectId('mote-main-role', JSON.stringify([spaceId, operationId, documentRevision]))
}
/** Metadata is authored by the original CAS writer, never by a display or a new read. */
export function effectiveMoteQuickSave(input: MoteQuickPreferencesSaveParams): MoteQuickDefaults {
  const { conversationRevision: _requested, conversationTransition: _marker, recovery: _historical, ...values } = input.values
  const before = input.baseline.defaults
  const same = JSON.stringify(before.conversation ?? null) === JSON.stringify(values.conversation ?? null) ||
    !!before.conversation && !!values.conversation && Object.keys(before.conversation).every(key => before.conversation![key as keyof MoteDefaultConversation] === values.conversation![key as keyof MoteDefaultConversation])
  return { ...values, ...(same && before.conversationTransition ? { conversationTransition: before.conversationTransition } : {}), ...(before.recovery === undefined ? {} : { recovery: before.recovery }), conversationRevision: same ? before.conversationRevision ?? `legacy:${input.baseline.document?.revision ?? 'missing'}` : moteChangedMainRoleRevision(input.target.spaceId, input.operationId, input.baseline.document?.revision ?? null) }
}
export type MotePreferencesTarget = { spaceId: string; zoneId: string; expectedResource: FileResource }
export type MotePreferencesDestination =
  | { kind: 'occurrence'; displayWorkspaceId: string; groupId: string; tabId: string; regionId: string }
  | { kind: 'empty'; displayWorkspaceId: string; groupId: string }
export type MoteQuickChoices = {
  executors: { id: string; name: string; providerId: string }[] | null
  conversations: { reference: MoteDefaultConversation; label: string }[] | null
  destinations: { reference: MotePreferencesDestination; label: string }[] | null
  issues?: { executors?: string; locations?: string }
}
export type MoteQuickBaseline = { resource: FileReadResource; document: FileDocument | null; defaults: MoteQuickDefaults }
export type MoteQuickPreferencesReadInput = { kind: 'quick'; target: MotePreferencesTarget; includeChoices?: boolean | 'executors' | 'locations' }
export type MoteQuickPreferencesReadResult = MoteQuickPreferencesReadInput & {
  status: 'ready' | 'unconfirmed'; source: FileReadResult | null; defaults: MoteQuickDefaults | null
  choices: MoteQuickChoices | null; main: boolean | null; issue: string | null; maintenance?: MotePresenceReading
}
export type MoteQuickPreferencesSaveInput = Omit<MoteQuickPreferencesReadInput, 'includeChoices'> & {
  baseline: MoteQuickBaseline; values: MoteQuickDefaults; destination?: MotePreferencesDestination; action?: MoteGuidanceAdoptionAction
}
export type MoteQuickPreferencesSaveParams = MoteQuickPreferencesSaveInput & { operationId: string }
export type MoteQuickPreferencesSaveResult = MoteQuickPreferencesReadInput & {
  operationId: string; status: 'saved' | 'unchanged' | 'refused-before-write' | 'unconfirmed'
  source: MoteQuickBaseline | null; message: string | null; maintenanceAdoption?: MoteMaintenanceAdoption
}
/** A reference in the original Connection service, never another credential owner. */
export type MoteConnectionRef = { connectionId: string; application: ConnectionApplication }
export type MoteConnectionValues = { connection: MoteConnectionRef | null }
export type MoteConnectionBaseline = { resource: FileReadResource; document: FileDocument | null; values: MoteConnectionValues }
export type MoteConnectionPreferencesReadInput = { kind: 'connection'; target: MotePreferencesTarget }
export type MoteConnectionPreferencesReadResult = MoteConnectionPreferencesReadInput & {
  status: 'ready' | 'unconfirmed'; source: FileReadResult | null; values: MoteConnectionValues | null; issue: string | null
}
export type MoteConnectionPreferencesSaveInput = MoteConnectionPreferencesReadInput & { baseline: MoteConnectionBaseline; values: MoteConnectionValues }
export type MoteConnectionPreferencesSaveParams = MoteConnectionPreferencesSaveInput & { operationId: string }
export type MoteConnectionPreferencesSaveResult = MoteConnectionPreferencesReadInput & {
  operationId: string; status: 'saved' | 'unchanged' | 'refused-before-write' | 'unconfirmed'; source: MoteConnectionBaseline | null; message: string | null
}
/** Borrow the original connection-preference owner without installing a general control handler. */
export interface MoteConnectionPreferencesPort {
  read(input: MoteConnectionPreferencesReadInput): Promise<MoteConnectionPreferencesReadResult>
  save(input: MoteConnectionPreferencesSaveParams, context?: import('../connection-enrollment-contract.js').ConnectionEnrollmentCallContext): Promise<MoteConnectionPreferencesSaveResult>
}
export type MotePreferencesReadInput = MoteQuickPreferencesReadInput | MoteConnectionPreferencesReadInput
export type MotePreferencesReadResult = MoteQuickPreferencesReadResult | MoteConnectionPreferencesReadResult
export type MotePreferencesSaveInput = MoteQuickPreferencesSaveInput | MoteConnectionPreferencesSaveInput
export type MotePreferencesSaveParams = MoteQuickPreferencesSaveParams | MoteConnectionPreferencesSaveParams
export type MotePreferencesSaveResult = MoteQuickPreferencesSaveResult | MoteConnectionPreferencesSaveResult
export type MotePreferencesSaveControlResult = Omit<MoteQuickPreferencesSaveResult, 'operationId'> | Omit<MoteConnectionPreferencesSaveResult, 'operationId'>

type Code = 'INVALID_CONTROL_REQUEST' | 'CONTROL_PROTOCOL_ERROR' | 'INVALID_CLI_ARGUMENT'
const fail = (message: string, code: Code): never => { throw new AgentMuxError(message, code) }
const bytes = (value: string) => new TextEncoder().encode(value).byteLength
function text(value: unknown, code: Code): string {
  if (typeof value !== 'string') return fail('Mote preferences text is invalid.', code)
  return value
}
function id(value: unknown, code: Code, spatial = false): string {
  const result = text(value, code)
  if (!result.trim() || result === 'self' || /[\0\r\n]/u.test(result) || bytes(result) > (spatial ? 16384 : 512)) {
    return fail('Mote preferences require an exact original identity.', code)
  }
  return result
}
function fields(value: unknown, allowed: string[], required: string[], code: Code) {
  const result = rpcRecord(value, allowed, code)
  if (required.some(key => !Object.hasOwn(result, key))) fail('Mote preferences are missing original facts.', code)
  return result
}
const tupleFields = ['hostId', 'sessionId', 'displayWorkspaceId', 'groupId', 'tabId', 'regionId'] as const
export function parseMoteDefaultConversation(value: unknown, code: Code = 'INVALID_CONTROL_REQUEST'): MoteDefaultConversation {
  const c = fields(value, [...tupleFields], [...tupleFields], code)
  return Object.fromEntries(tupleFields.map(key => [key, id(c[key], code, key === 'tabId' || key === 'regionId')])) as MoteDefaultConversation
}
export function sameMoteDefaultConversation(a: MoteDefaultConversation | undefined, b: MoteDefaultConversation | undefined): boolean {
  return a === b || !!a && !!b && tupleFields.every(key => a[key] === b[key])
}
export function sameMoteQuickDefaults(a: MoteQuickDefaults, b: MoteQuickDefaults): boolean {
  return dequal(moteExecutorPriority(a), moteExecutorPriority(b)) && a.recovery === b.recovery && a.conversationRevision === b.conversationRevision &&
    JSON.stringify(a.conversationRollover ?? {kind:'keep-current'}) === JSON.stringify(b.conversationRollover ?? {kind:'keep-current'}) && a.presence?.enabled === b.presence?.enabled && a.presence?.intervalMs === b.presence?.intervalMs && sameMoteDefaultConversation(a.conversation, b.conversation)
}
/** A routing hint only. Raw space and zone identities can embed local resource paths. */
export function contextScopeId({ spaceId, zoneId, expectedResource }: MotePreferencesTarget): string {
  const { hostId, workspaceId, workspacePath } = expectedResource
  return deriveObjectId('context.home', JSON.stringify([hostId, workspaceId, workspacePath, spaceId, zoneId]))
}

export function sameMotePreferencesTarget(a: MotePreferencesTarget, b: MotePreferencesTarget): boolean {
  return a.spaceId === b.spaceId && a.zoneId === b.zoneId && (['hostId', 'workspaceId', 'workspacePath'] as const)
    .every(key => a.expectedResource[key] === b.expectedResource[key])
}
export function parseMoteGuidanceAdoptionAction(value: unknown, code: Code = 'INVALID_CONTROL_REQUEST'): MoteGuidanceAdoptionAction {
  const p = fields(value, ['kind', 'expectedSchedule', 'expectedMain', 'expectedDefinition', 'guidanceRevision'], ['kind', 'expectedSchedule', 'expectedMain', 'expectedDefinition', 'guidanceRevision'], code)
  const schedule = fields(p.expectedSchedule, ['loopId', 'revision'], ['loopId', 'revision'], code)
  const main = fields(p.expectedMain, ['roleRevision', 'reference'], ['roleRevision', 'reference'], code)
  if (p.kind !== 'adopt-current-guidance' || !Number.isSafeInteger(schedule.revision) || Number(schedule.revision) < 1) fail('The original guidance adoption action is invalid.', code)
  return { kind: 'adopt-current-guidance', expectedSchedule: { loopId: id(schedule.loopId, code), revision: Number(schedule.revision) },
    expectedMain: { roleRevision: id(main.roleRevision, code), reference: parseMoteDefaultConversation(main.reference, code) },
    expectedDefinition: parseContinuousProgressDefinitionReference(p.expectedDefinition, code), guidanceRevision: id(p.guidanceRevision, code) }
}
export function parseMoteGuidanceReading(value: unknown, code: Code = 'CONTROL_PROTOCOL_ERROR'): MoteGuidanceReading {
  const p = fields(value, ['availableRevision', 'currentDefinition', 'adoptedRevision', 'adoptions'], ['availableRevision', 'currentDefinition', 'adoptedRevision', 'adoptions'], code)
  const raw = p.currentDefinition === null ? null : rpcRecord(p.currentDefinition, undefined, code)
  const currentDefinition = raw === null ? null : Object.hasOwn(raw, 'baseIntentId') || Object.hasOwn(raw, 'guidanceRevision')
    ? parseContinuousProgressDefinition(raw, code) : parseContinuousProgressDefinitionReference(raw, code)
  return { availableRevision: id(p.availableRevision, code), currentDefinition, adoptedRevision: p.adoptedRevision === null ? null : id(p.adoptedRevision, code),
    adoptions: parseContinuousProgressGuidanceAdoptions(p.adoptions, code) }
}
export function parseMoteMaintenanceAdoption(value: unknown, code: Code = 'CONTROL_PROTOCOL_ERROR'): MoteMaintenanceAdoption {
  const { loopId, ...receipt } = rpcRecord(value, undefined, code)
  const adoption = parseContinuousProgressGuidanceAdoption(receipt, code)
  if (adoption.guidance === undefined) fail('Mote maintenance requires its original guidance adoption.', code)
  return { loopId: id(loopId, code), ...adoption }
}
export function parseMoteConnectionValues(value: unknown, code: Code = 'INVALID_CONTROL_REQUEST'): MoteConnectionValues {
  const p = fields(value, ['connection'], ['connection'], code)
  if (p.connection === null) return { connection: null }
  const ref = fields(p.connection, ['connectionId', 'application'], ['connectionId', 'application'], code)
  const connectionId = text(ref.connectionId, code)
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(connectionId)) fail('The original Connection reference is invalid.', code)
  let application: import('../connections-contract.js').ConnectionApplication
  try { application = parseConnectionApplication(ref.application) } catch { return fail('The original Connection reference is invalid.', code) }
  return { connection: { connectionId, application } }
}
export function sameMoteConnectionValues(a: MoteConnectionValues, b: MoteConnectionValues): boolean {
  return a.connection === b.connection || !!a.connection && !!b.connection && a.connection.connectionId === b.connection.connectionId &&
    sameConnectionApplication(a.connection.application, b.connection.application)
}
export function parseMoteQuickDefaults(value: unknown, code: Code = 'INVALID_CONTROL_REQUEST'): MoteQuickDefaults {
  const p = fields(value, ['executorId', 'fallbackExecutorIds', 'conversation', 'conversationRevision', 'recovery', 'presence', 'conversationRollover', 'conversationTransition'], [], code), result: MoteQuickDefaults = {}
  if (Object.hasOwn(p, 'conversationRollover')) {
    const r = fields(p.conversationRollover, ['kind','idleMs'], ['kind'], code)
    if (r.kind === 'keep-current' && r.idleMs === undefined) result.conversationRollover = {kind:'keep-current'}
    else if (r.kind === 'idle' && Number.isSafeInteger(r.idleMs) && Number(r.idleMs) > 0) result.conversationRollover = {kind:'idle',idleMs:Number(r.idleMs)}
    else fail('Main rollover requires keep-current or idle with a positive finite duration.', code)
  }
  if (Object.hasOwn(p, 'conversationTransition')) {
    const m = fields(p.conversationTransition, ['operationId','intentDigest','effectiveAt'], ['operationId','intentDigest','effectiveAt'], code)
    if (!Number.isSafeInteger(m.effectiveAt) || Number(m.effectiveAt) < 0) fail('The original role transition time is invalid.', code)
    result.conversationTransition = {operationId:id(m.operationId,code),intentDigest:id(m.intentDigest,code),effectiveAt:Number(m.effectiveAt)}
  }
  if (Object.hasOwn(p, 'conversationRevision')) result.conversationRevision = id(p.conversationRevision, code)
  if (Object.hasOwn(p, 'presence')) {
    const value = fields(p.presence, ['enabled','intervalMs'], ['enabled','intervalMs'], code)
    if (typeof value.enabled !== 'boolean' || !Number.isSafeInteger(value.intervalMs) || (value.intervalMs as number) < 60_000 || (value.intervalMs as number) % 60_000 !== 0) fail('Mote heartbeat requires enabled and a whole-minute interval of at least one minute.', code)
    result.presence = { enabled: value.enabled as boolean, intervalMs: value.intervalMs as number }
  }
  if (Object.hasOwn(p, 'executorId')) result.executorId = id(p.executorId, code)
  if (Object.hasOwn(p, 'fallbackExecutorIds')) {
    const fallbacks = list(p.fallbackExecutorIds, value => id(value, code), value => value, code)
    if (!result.executorId || fallbacks.includes(result.executorId)) fail('Mote Executor priority requires a first choice and distinct alternatives.', code)
    if (fallbacks.length) result.fallbackExecutorIds = fallbacks
  }
  if (Object.hasOwn(p, 'conversation')) {
    result.conversation = parseMoteDefaultConversation(p.conversation, code)
  }
  if (Object.hasOwn(p, 'recovery')) {
    if (p.recovery !== 'startup' && p.recovery !== 'on-open') fail('Mote recovery timing is invalid.', code)
    result.recovery = p.recovery as 'startup' | 'on-open'
  }
  return result
}
export function parseMotePreferencesTarget(value: unknown, code: Code = 'INVALID_CONTROL_REQUEST'): MotePreferencesTarget {
  const p = fields(value, ['spaceId', 'zoneId', 'expectedResource'], ['spaceId', 'zoneId', 'expectedResource'], code)
  const target = { spaceId: id(p.spaceId, code, true), zoneId: id(p.zoneId, code, true), expectedResource: p.expectedResource as FileResource }
  parseFileReadParams({ ...target, path: 'MOTE.md' })
  return structuredClone(target)
}
export function parseMotePreferencesDestination(value: unknown, code: Code = 'INVALID_CONTROL_REQUEST'): MotePreferencesDestination {
  const p = fields(value, ['kind', 'displayWorkspaceId', 'groupId', 'tabId', 'regionId'], ['kind', 'displayWorkspaceId', 'groupId'], code)
  const base = { displayWorkspaceId: id(p.displayWorkspaceId, code), groupId: id(p.groupId, code) }
  if (p.kind === 'empty') {
    fields(p, ['kind', 'displayWorkspaceId', 'groupId'], ['kind', 'displayWorkspaceId', 'groupId'], code)
    return { kind: 'empty', ...base }
  }
  if (p.kind !== 'occurrence') fail('Choose an original Mote display or an explicit empty Group.', code)
  return { kind: 'occurrence', ...base, tabId: id(p.tabId, code, true), regionId: id(p.regionId, code, true) }
}
export function parseMoteQuickBaseline(value: unknown, target: MotePreferencesTarget, code: Code = 'INVALID_CONTROL_REQUEST'): MoteQuickBaseline {
  const p = fields(value, ['resource', 'document', 'defaults'], ['resource', 'document', 'defaults'], code)
  const read = parseFileReadResult({ resource: p.resource, result: p.document === null ? { status: 'deleted' } : { status: 'read', document: p.document } }, { ...target, path: 'MOTE.md' })
  if (!read.resource || read.result.status !== 'read' && read.result.status !== 'deleted') fail('The complete original MOTE.md baseline is required.', code)
  return { resource: read.resource!, document: read.result.status === 'read' ? read.result.document : null, defaults: parseMoteQuickDefaults(p.defaults, code) }
}
export function parseMoteConnectionBaseline(value: unknown, target: MotePreferencesTarget, code: Code = 'INVALID_CONTROL_REQUEST'): MoteConnectionBaseline {
  const p = fields(value, ['resource', 'document', 'values'], ['resource', 'document', 'values'], code)
  const read = parseFileReadResult({ resource: p.resource, result: p.document === null ? { status: 'deleted' } : { status: 'read', document: p.document } }, { ...target, path: 'MOTE.md' })
  if (!read.resource || read.result.status !== 'read' && read.result.status !== 'deleted') fail('The complete original MOTE.md baseline is required.', code)
  return { resource: read.resource!, document: read.result.status === 'read' ? read.result.document : null, values: parseMoteConnectionValues(p.values, code) }
}
export function parseMotePreferencesReadInput(value: unknown, code: Code = 'INVALID_CONTROL_REQUEST'): MotePreferencesReadInput {
  const p = fields(value, ['kind', 'target', 'includeChoices'], ['kind', 'target'], code)
  if (p.kind !== 'quick' && p.kind !== 'connection') fail('This Mote preference kind is not available.', code)
  const target = parseMotePreferencesTarget(p.target, code)
  if (p.kind === 'connection') {
    fields(p, ['kind', 'target'], [], code)
    return { kind: 'connection', target }
  }
  if (p.includeChoices !== undefined && typeof p.includeChoices !== 'boolean' && p.includeChoices !== 'executors' && p.includeChoices !== 'locations') fail('Mote choice discovery must select its original source.', code)
  return { kind: 'quick', target, ...(p.includeChoices === undefined ? {} : { includeChoices: p.includeChoices as NonNullable<MoteQuickPreferencesReadInput['includeChoices']> }) }
}
export function parseMotePreferencesSaveInput(value: MoteQuickPreferencesSaveInput, code?: Code): MoteQuickPreferencesSaveInput
export function parseMotePreferencesSaveInput(value: MoteConnectionPreferencesSaveInput, code?: Code): MoteConnectionPreferencesSaveInput
export function parseMotePreferencesSaveInput(value: unknown, code?: Code): MotePreferencesSaveInput
export function parseMotePreferencesSaveInput(value: unknown, code: Code = 'INVALID_CONTROL_REQUEST'): MotePreferencesSaveInput {
  const p = fields(value, ['kind', 'target', 'baseline', 'values', 'destination', 'action'], ['kind', 'target', 'baseline', 'values'], code)
  const base = parseMotePreferencesReadInput({ kind: p.kind, target: p.target }, code)
  if (base.kind === 'connection') {
    fields(p, ['kind', 'target', 'baseline', 'values'], [], code)
    return { ...base, baseline: parseMoteConnectionBaseline(p.baseline, base.target, code), values: parseMoteConnectionValues(p.values, code) }
  }
  const baseline = parseMoteQuickBaseline(p.baseline, base.target, code), values = parseMoteQuickDefaults(p.values, code)
  const destination = p.destination === undefined ? undefined : parseMotePreferencesDestination(p.destination, code)
  if (!destination && !sameMoteDefaultConversation(baseline.defaults.conversation, values.conversation)) fail('Changing the original Main requires its exact legitimate destination.', code)
  const action = p.action === undefined ? undefined : parseMoteGuidanceAdoptionAction(p.action, code)
  if (action && destination) fail('Guidance adoption does not bind or move the original Mote display.', code)
  return { ...base, baseline, values, ...(destination ? { destination } : {}), ...(action ? { action } : {}) }
}
export function parseMotePreferencesSaveParams(value: MoteQuickPreferencesSaveParams, code?: Code): MoteQuickPreferencesSaveParams
export function parseMotePreferencesSaveParams(value: MoteConnectionPreferencesSaveParams, code?: Code): MoteConnectionPreferencesSaveParams
export function parseMotePreferencesSaveParams(value: unknown, code?: Code): MotePreferencesSaveParams
export function parseMotePreferencesSaveParams(value: unknown, code: Code = 'INVALID_CONTROL_REQUEST'): MotePreferencesSaveParams {
  const p = fields(value, ['kind', 'target', 'baseline', 'values', 'destination', 'action', 'operationId'], ['operationId'], code)
  const { operationId, ...input } = p
  return { ...parseMotePreferencesSaveInput(input, code), operationId: id(operationId, code) }
}
function list<T>(value: unknown, parse: (item: unknown) => T, key: (item: T) => string, code: Code): T[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1) fail('Mote discovery choices must be a JSON array.', code)
  const result = Array.from({ length: (value as unknown[]).length }, (_, index) => {
    const entry = Object.getOwnPropertyDescriptor(value, String(index))
    if (!entry?.enumerable || !('value' in entry)) fail('Mote discovery choices must contain only JSON data.', code)
    return parse(entry!.value)
  })
  if (new Set(result.map(key)).size !== result.length) fail('Mote discovery choices contain duplicate original identities.', code)
  return result
}
export function parseMotePreferencesReadResult(value: unknown, input: MoteQuickPreferencesReadInput): MoteQuickPreferencesReadResult
export function parseMotePreferencesReadResult(value: unknown, input: MoteConnectionPreferencesReadInput): MoteConnectionPreferencesReadResult
export function parseMotePreferencesReadResult(value: unknown, input?: MotePreferencesReadInput): MotePreferencesReadResult
export function parseMotePreferencesReadResult(value: unknown, input?: MotePreferencesReadInput): MotePreferencesReadResult {
  if (rpcRecord(value).kind === 'connection') {
    const code = 'CONTROL_PROTOCOL_ERROR', p = fields(value, ['kind', 'target', 'status', 'source', 'values', 'issue'], ['kind', 'target', 'status', 'source', 'values', 'issue'], code)
    const base: MoteConnectionPreferencesReadInput = { kind: 'connection', target: parseMotePreferencesTarget(p.target, code) }
    if (input && (input.kind !== base.kind || !sameMotePreferencesTarget(base.target, input.target))) fail('Mote preference read belongs to another original target.', code)
    const source = p.source === null ? null : parseFileReadResult(p.source, { ...base.target, path: 'MOTE.md' })
    const values = p.values === null ? null : parseMoteConnectionValues(p.values, code)
    if (p.status !== 'ready' && p.status !== 'unconfirmed' || !(p.issue === null || typeof p.issue === 'string') ||
      p.status === 'ready' && (!source?.resource || source.result.status !== 'read' && source.result.status !== 'deleted' || !values || p.issue !== null) ||
      p.status === 'unconfirmed' && !p.issue) fail('Mote connection read lacks its original File facts.', code)
    return { ...base, status: p.status as 'ready' | 'unconfirmed', source, values, issue: p.issue as string | null }
  }
  const code = 'CONTROL_PROTOCOL_ERROR', p = fields(value, ['kind', 'target', 'status', 'source', 'defaults', 'choices', 'main', 'issue', 'maintenance'], ['kind', 'target', 'status', 'source', 'defaults', 'choices', 'main', 'issue'], code)
  const base = parseMotePreferencesReadInput({ kind: p.kind, target: p.target }, code)
  if (base.kind !== 'quick') fail('Mote quick read is invalid.', code)
  if (input && (base.kind !== input.kind || !sameMotePreferencesTarget(base.target, input.target))) fail('Mote preference read belongs to another original target.', code)
  const source = p.source === null ? null : parseFileReadResult(p.source, { ...base.target, path: 'MOTE.md' })
  const defaults = p.defaults === null ? null : parseMoteQuickDefaults(p.defaults, code)
  if (input?.kind === 'quick' && (input.includeChoices === false ? p.choices !== null : p.choices === null)) fail('Mote choice discovery does not match the original read projection.', code)
  const c = p.choices === null ? null : fields(p.choices, ['executors', 'conversations', 'destinations', 'issues'], ['executors', 'conversations', 'destinations'], code)
  const choices: MoteQuickChoices | null = c === null ? null : {
    executors: c.executors === null ? null : list(c.executors, value => { const e = fields(value, ['id', 'name', 'providerId'], ['id', 'name', 'providerId'], code); return { id: id(e.id, code), name: text(e.name, code), providerId: id(e.providerId, code) } }, value => value.id, code),
    conversations: c.conversations === null ? null : list(c.conversations, value => { const e = fields(value, ['reference', 'label'], ['reference', 'label'], code); return { reference: parseMoteQuickDefaults({ conversation: e.reference }, code).conversation!, label: text(e.label, code) } }, value => JSON.stringify(value.reference), code),
    destinations: c.destinations === null ? null : list(c.destinations, value => { const e = fields(value, ['reference', 'label'], ['reference', 'label'], code); return { reference: parseMotePreferencesDestination(e.reference, code), label: text(e.label, code) } }, value => JSON.stringify(value.reference), code)
  }
  if (c?.issues !== undefined && choices) {
    const issues = fields(c.issues, ['executors', 'locations'], [], code)
    choices.issues = {}
    for (const key of ['executors', 'locations'] as const) {
      if (issues[key] === undefined) continue
      const issue = text(issues[key], code)
      if (!issue.trim()) fail('Mote choice discovery requires its original failure reason.', code)
      choices.issues[key] = issue
    }
  }
  if (choices) {
    if ((choices.conversations === null) !== (choices.destinations === null) || choices.executors === null && choices.destinations === null ||
      choices.executors === null && choices.issues?.executors || choices.destinations === null && choices.issues?.locations) fail('Mote candidates require their exact discovery source.', code)
    if (input?.kind === 'quick' && input.includeChoices !== false) {
      const source = input.includeChoices
      if ((source === 'locations') !== (choices.executors === null) || (source === 'executors') !== (choices.destinations === null)) fail('Mote candidates do not match the requested source.', code)
    }
  }
  if (p.status !== 'ready' && p.status !== 'unconfirmed' || !(p.main === null || typeof p.main === 'boolean') || !(p.issue === null || typeof p.issue === 'string')) fail('Mote preference read status is invalid.', code)
  if (p.status === 'ready' && (!source?.resource || !['read', 'deleted'].includes(source.result.status) || defaults === null || p.main === null || p.issue !== null)) fail('Ready Mote preferences require actual original File facts.', code)
  if (p.status === 'unconfirmed' && !p.issue) fail('Unconfirmed Mote preferences require their original reason.', code)
  let maintenance: MotePresenceReading | undefined
  if (p.maintenance !== undefined) {
    const value = fields(p.maintenance, ['status','schedule','issue','guidance','input'], ['status','schedule','issue'], code)
    if (!['active','paused','disabled','unbound','unconfirmed'].includes(value.status as string) || value.issue !== null && typeof value.issue !== 'string') fail('Mote maintenance observation is invalid.', code)
    const schedule = value.schedule === null ? null : parseScheduleRecord(value.schedule)
    if (value.input !== undefined && !schedule?.lastInputRef) fail('Mote input observation requires its original saved schedule reference.', code)
    maintenance = { status: value.status as MotePresenceReading['status'], schedule, issue: value.issue as string | null, ...(value.guidance === undefined ? {} : { guidance: parseMoteGuidanceReading(value.guidance, code) }), ...(value.input === undefined ? {} : { input: parseContinuousProgressInputReading(value.input, schedule!.lastInputRef!) }) }
  }
  return { kind: 'quick', target: base.target, status: p.status as 'ready' | 'unconfirmed', source, defaults, choices, main: p.main as boolean | null, issue: p.issue as string | null, ...(maintenance ? { maintenance } : {}) }
}
export function moteQuickBaseline(read: MotePreferencesReadResult): MoteQuickBaseline | null {
  return read.kind === 'quick' && read.status === 'ready' && read.source?.resource && read.defaults ? {
    resource: read.source.resource, document: read.source.result.status === 'read' ? read.source.result.document : null, defaults: read.defaults
  } : null
}
/** Merge already-qualified reader projections; source selection grants no input or role authority. */
export function mergeMoteQuickChoices(previous: MoteQuickChoices | null | undefined, next: MoteQuickChoices): MoteQuickChoices {
  const issues: NonNullable<MoteQuickChoices['issues']> = {}
  const executorsIssue = next.executors === null ? previous?.issues?.executors : next.issues?.executors
  const locationsIssue = next.destinations === null ? previous?.issues?.locations : next.issues?.locations
  if (executorsIssue) issues.executors = executorsIssue
  if (locationsIssue) issues.locations = locationsIssue
  return { executors: next.executors ?? previous?.executors ?? null, conversations: next.conversations ?? previous?.conversations ?? null,
    destinations: next.destinations ?? previous?.destinations ?? null, ...(Object.keys(issues).length ? { issues } : {}) }
}
export function moteConnectionBaseline(read: MoteConnectionPreferencesReadResult): MoteConnectionBaseline | null {
  return read.status === 'ready' && read.source?.resource && read.values ? {
    resource: read.source.resource, document: read.source.result.status === 'read' ? read.source.result.document : null, values: read.values
  } : null
}
export function parseMotePreferencesSaveResult(value: unknown, params: MoteQuickPreferencesSaveParams): MoteQuickPreferencesSaveResult
export function parseMotePreferencesSaveResult(value: unknown, params: MoteConnectionPreferencesSaveParams): MoteConnectionPreferencesSaveResult
export function parseMotePreferencesSaveResult(value: unknown, params?: MotePreferencesSaveParams): MotePreferencesSaveResult
export function parseMotePreferencesSaveResult(value: unknown, params?: MotePreferencesSaveParams): MotePreferencesSaveResult {
  const code = 'CONTROL_PROTOCOL_ERROR', p = fields(value, ['kind', 'target', 'operationId', 'status', 'source', 'message', 'maintenanceAdoption'], ['kind', 'target', 'operationId', 'status', 'source', 'message'], code)
  const base = parseMotePreferencesReadInput({ kind: p.kind, target: p.target }, code), operationId = id(p.operationId, code)
  if (params && (operationId !== params.operationId || !sameMotePreferencesTarget(base.target, params.target) || base.kind !== params.kind)) fail('Mote save receipt belongs to another original request.', code)
  if (p.status !== 'saved' && p.status !== 'unchanged' && p.status !== 'refused-before-write' && p.status !== 'unconfirmed' || !(p.message === null || typeof p.message === 'string')) fail('Mote save receipt is invalid.', code)
  if (base.kind === 'connection') {
    if (p.maintenanceAdoption !== undefined) fail('Connection preferences cannot adopt Mote guidance.', code)
    const source = p.source === null ? null : parseMoteConnectionBaseline(p.source, base.target, code)
    const confirmed = p.status === 'saved' || p.status === 'unchanged'
    if (confirmed && (!source?.document || params?.kind === 'connection' && !sameMoteConnectionValues(source.values, params.values)) ||
      !confirmed && (!p.message || source !== null)) fail('Mote save status lacks its original writer facts.', code)
    return { ...base, operationId, status: p.status as MoteConnectionPreferencesSaveResult['status'], source, message: p.message as string | null }
  }
  const source = p.source === null ? null : parseMoteQuickBaseline(p.source, base.target, code)
  const confirmed = p.status === 'saved' || p.status === 'unchanged'
  if (confirmed && (!source?.document || params?.kind === 'quick' && !sameMoteQuickDefaults(source.defaults, params.action ? params.baseline.defaults : effectiveMoteQuickSave(params))) || !confirmed && (!p.message || source !== null)) fail('Mote save status lacks its original writer facts.', code)
  const maintenanceAdoption = p.maintenanceAdoption === undefined ? undefined : parseMoteMaintenanceAdoption(p.maintenanceAdoption, code)
  if (maintenanceAdoption && maintenanceAdoption.operationId !== operationId) fail('Guidance adoption names another original operation.', code)
  if (maintenanceAdoption && p.status === 'saved') fail('Guidance adoption cannot report a File write.', code)
  if (params?.kind === 'quick') {
    const action = params.action
    if (action && confirmed && !dequal(source, params.baseline)) fail('Guidance adoption cannot change the original File baseline.', code)
    if (!action && maintenanceAdoption || action && (p.status === 'saved' || confirmed && !maintenanceAdoption)) fail('Guidance adoption requires its separate original receipt and unchanged File.', code)
    if (action && maintenanceAdoption && (maintenanceAdoption.loopId !== action.expectedSchedule.loopId || maintenanceAdoption.expectedRevision !== action.expectedSchedule.revision ||
      maintenanceAdoption.oldDefinition.intentId !== action.expectedDefinition.intentId || maintenanceAdoption.oldDefinition.operationId !== action.expectedDefinition.operationId || maintenanceAdoption.newDefinition.guidanceRevision !== action.guidanceRevision)) fail('Guidance adoption receipt belongs to another original request.', code)
  }
  return { ...base, operationId, status: p.status as MotePreferencesSaveResult['status'], source, message: p.message as string | null, ...(maintenanceAdoption ? { maintenanceAdoption } : {}) }
}
