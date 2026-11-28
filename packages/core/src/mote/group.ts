import { deriveObjectId } from '../object-id.js'
import { parseSpaceAuthorityRef, type SpaceAuthorityRef } from '../space-reference.js'
import type { MoteGroupMemberPin } from './group-member-origin.js'
import type { MoteGroupRemoteActorProof, MoteGroupThreadDiscussionClaim, MoteGroupThreadDiscussionPlan } from './group-thread-call.js'
import type { HostRouteExecutionAuthorization } from '../host-route.js'
import { AgentMuxError } from '../errors.js'
import { rpcRecord } from '../rpc-data.js'
import { parseFileListParams, parseFileListResult, parseFileReadParams, parseFileReadResult,
  type FileListResult, type FileReadResult, type FileUploadIdentity } from '../public-rpc-files.js'
import { parseMotePreferencesTarget, sameMotePreferencesTarget, type MotePreferencesTarget } from './preferences.js'
import { parseAgentScheduleTiming, type AgentScheduleTiming } from '../agent-schedule.js'
import { scheduleMatchesCreation, validateScheduleRpcResult, type ScheduleResultMap } from '../public-rpc-schedules.js'
import type { MoteScheduleContext, MoteScheduledRecipient } from './scheduled-work.js'
import { parsePrivateImageUploads } from './private-images.js'
import { formatAmuxObjectLink } from '../sharing.js'
import { isAgentDeliveryState, type AgentDeliveryState } from '../agent-message.js'
import type { AgentMuxRpcParams, AgentMuxRpcResult } from '../public-rpc.js'
export { MOTE_GROUP_DISCUSSION_SCHEMA } from './group-discussion.js'

/** Maximum message length in UTF-16 code units, shared with Group composers. */
export const MOTE_GROUP_MAX_BODY_LENGTH = 64 * 1024
export const MOTE_GROUP_PROGRESS_LIMIT = 12
export const MOTE_GROUP_DISCUSSIONS_PER_MESSAGE = 3

export type MoteGroupDelivery = {
  moteId: string
  operationId: string
  status: 'pending' | 'accepted' | 'failed' | 'unknown'
  /** An unmentioned member was invited to contribute under the Club's saved policy. */
  participation?: 'contextual'
  issue?: string
  /** The original Core offered to rejoin a wait or continue its retained handoff. */
  continuation?: 'rejoin-wait' | 'continue-handoff'
  /** Exact native turn evidence, independent of public replies. */
  turn?: 'working' | 'idle' | 'completed' | 'failed' | 'interrupted'
  /** The original Core receipt confirms this delivered input was adopted in a native turn. */
  read?: true
}
export type MoteGroupDiscussion = {
  messageId: string
  sourceMessageId: string
  senderMoteId: string
  recipientMoteId: string
  state: AgentDeliveryState | 'notified' | 'unconfirmed'
}
export type MoteGroupDiscussionProgress = MoteGroupDiscussion & {
  sequence: number
  /** Whether the original discussion owner can still supply a more conclusive observation. */
  canAdvance: boolean
}
export type LinkedMoteGroupMember = { reference: SpaceAuthorityRef; routeId: string }
export const linkedMoteGroupMemberId = (reference: SpaceAuthorityRef): string =>
  deriveObjectId('mote-group-member', JSON.stringify([reference.runtimeId, reference.spaceId]))
type MoteGroupMemberFields = {
  moteId: string
  name: string
  invitation?: MoteGroupDelivery
  role: 'member' | 'admin'
  state: 'active' | 'left' | 'removed'
}
export type MoteGroupLocalThread = { hostId: string; agentSessionId: string }
export type MoteGroupRemoteThread = { runtimeId: string; agentSessionId: string }
export type MoteGroupLocalMember = MoteGroupMemberFields & {
  target: MotePreferencesTarget
  reference?: never
  thread: MoteGroupLocalThread | null
}
export type MoteGroupRemoteMember = MoteGroupMemberFields & {
  reference: SpaceAuthorityRef
  target?: never
  thread: MoteGroupRemoteThread | null
}
export type MoteGroupMember = MoteGroupLocalMember | MoteGroupRemoteMember
export type MoteGroupMessage = {
  id: string
  sequence: number
  groupId: string
  createdAt: number
  body: string
  author: { kind: 'human'; id: string } | { kind: 'mote'; moteId: string; name: string } | { kind: 'system' }
  event?: { kind: 'announcement-updated' }
  participation?: 'contextual'
  replyToMessageId?: string
  deliveries: MoteGroupDelivery[]
  privateImages?: FileUploadIdentity[]
  privatePriority?: true
}
export type MoteGroupSettings = {
  revision: number
  avatarMoteIds: string[]
  announcement: { body: string; updatedAt: number; operationId: string } | null
  topic: MotePreferencesTarget | null
  considerOtherMentions?: boolean
}
export type MoteGroupSummary = MoteGroupSettings & {
  id: string
  name: string
  members: MoteGroupMember[]
  lastMessage: MoteGroupMessage | null
  lastAssignment?: { messageId: string; createdAt: number } | null
}
type Page = { beforeSequence?: number; limit?: number }
type GroupEdit = { groupId: string; operationId: string; expectedRevision: number }
type GroupFile = { groupId: string; inputOperationId?: string }
type GroupMainSource = { sourceMote?: MotePreferencesTarget }
type GroupReceiptProjection = { receiptProjection?: 'stored' }
type GroupMessageProgress = Pick<MoteGroupMessage, 'id' | 'deliveries'>
const groupEdits = ['groupId', 'operationId', 'expectedRevision'] as const
const groupFiles = ['groupId', 'inputOperationId'] as const
export type MoteGroupParamsMap = {
  'space.mote.group.directory': Page
  'space.mote.group.list': Page & GroupMainSource & GroupReceiptProjection & { moteId?: string; includeLastAssignment?: true }
  'space.mote.group.create': { operationId: string; name: string; members: MotePreferencesTarget[];
    avatarMoteIds?: string[]; announcement?: string; topic?: MotePreferencesTarget; adminMoteIds?: string[] } & GroupMainSource
  'space.mote.group.update': GroupEdit & { avatarMoteIds?: string[]; announcement?: string | null;
    topic?: MotePreferencesTarget | null; adminMoteIds?: string[]; considerOtherMentions?: boolean }
  'space.mote.group.members.add': GroupEdit & { members: (MotePreferencesTarget | LinkedMoteGroupMember)[] }
  'space.mote.group.members.remove': GroupEdit & { memberIds: string[] }
  'space.mote.group.members.leave': GroupEdit
  'space.mote.group.file.list': GroupFile & { path?: string; limit?: number }
  'space.mote.group.file.read': GroupFile & { path: string; maxBytes?: number }
  'space.mote.group.inspect': Page & GroupMainSource & GroupReceiptProjection & { groupId: string; messageId?: string;
    replyToMessageId?: string; includeDiscussionProgress?: true }
  'space.mote.group.progress': GroupMainSource & { groupId: string; messageIds: string[] }
  'space.mote.group.send': { groupId: string; operationId: string; body: string; recipientIds: string[]; replyToMessageId?: string;
    memberMoteId?: string; participation?: 'contextual' } & GroupMainSource & GroupReceiptProjection
  'space.mote.group.discuss': { groupId: string; messageId: string; recipientMoteId: string; operationId: string; body: string }
  'space.mote.group.schedule': { groupId: string; operationId: string; body: string; recipientIds: string[]; sourceMote: MotePreferencesTarget } & AgentScheduleTiming & { checkIn?: never }
  'space.mote.group.retry': { groupId: string; messageId: string; memberId: string }
  'space.mote.group.reply': { groupId: string; operationId: string; inputOperationId: string; body: string }
}
export type MoteGroupResultMap = {
  'space.mote.group.directory': { groups: { id: string; name: string; url: string }[]; nextBeforeSequence: number | null }
  'space.mote.group.list': { groups: MoteGroupSummary[]; nextBeforeSequence: number | null }
  'space.mote.group.create': { group: MoteGroupSummary }
  'space.mote.group.update': { group: MoteGroupSummary }
  'space.mote.group.members.add': { group: MoteGroupSummary }
  'space.mote.group.members.remove': { group: MoteGroupSummary }
  'space.mote.group.members.leave': { group: MoteGroupSummary }
  'space.mote.group.file.list': FileListResult
  'space.mote.group.file.read': FileReadResult
  'space.mote.group.inspect': { group: MoteGroupSummary; messages: MoteGroupMessage[]; nextBeforeSequence: number | null; viewerId: string;
    discussions?: MoteGroupDiscussion[]; discussionProgress?: MoteGroupDiscussionProgress[] }
  'space.mote.group.progress': { groupId: string; messages: GroupMessageProgress[]; discussionProgress?: MoteGroupDiscussionProgress[] }
  'space.mote.group.send': { message: MoteGroupMessage }
  'space.mote.group.discuss': { discussion: MoteGroupDiscussion }
  'space.mote.group.schedule': ScheduleResultMap['schedule.create']
  'space.mote.group.retry': { delivery: MoteGroupDelivery }
  'space.mote.group.reply': { message: MoteGroupMessage }
}
export type MoteGroupMethod = keyof MoteGroupParamsMap
export const MOTE_GROUP_METHODS = {
  'space.mote.group.directory': 'short',
  'space.mote.group.list': 'short', 'space.mote.group.create': 'long', 'space.mote.group.inspect': 'short',
  'space.mote.group.progress': 'short',
  'space.mote.group.send': 'long', 'space.mote.group.discuss': 'long', 'space.mote.group.retry': 'long', 'space.mote.group.reply': 'short',
  'space.mote.group.schedule': 'long',
  'space.mote.group.update': 'long', 'space.mote.group.members.add': 'long', 'space.mote.group.members.remove': 'short',
  'space.mote.group.members.leave': 'short', 'space.mote.group.file.list': 'long', 'space.mote.group.file.read': 'short'
} as const satisfies Record<MoteGroupMethod, 'short' | 'long'>
export const isMoteGroupMethod = (method: unknown): method is MoteGroupMethod =>
  typeof method === 'string' && Object.hasOwn(MOTE_GROUP_METHODS, method)
export type MoteGroupAgentActor = { kind: 'agent'; agentSessionId: string; runId: string; sourceRuns: readonly string[] } & (
  { hostId: string; remote?: never } | { remote: MoteGroupRemoteActorProof; hostId?: never })

export type MoteGroupCallContext = Partial<MoteScheduleContext> & {
  actor: { kind: 'human'; id: string } | MoteGroupAgentActor
  assertCurrent(): Promise<void>
  authorizeLinkedMember?(member: MoteGroupMemberPin, routeId: string): Promise<HostRouteExecutionAuthorization>
  sendPeer?(input: AgentMuxRpcParams<'agent.send'>, verifyMembership: () => Promise<void>,
    recipientAuthority?: import('../host-route.js').HostRouteIdentity): Promise<AgentMuxRpcResult<'agent.send'>>
  scheduledRecipients?: readonly MoteScheduledRecipient[]
  scheduledOccurrence?: import('./scheduled-work.js').MoteWorkOccurrence & {
    previous?: import('./scheduled-work.js').MoteWorkPublication
  }
  privateImages?: FileUploadIdentity[]
  privatePriority?: true
}
export interface MoteGroupPort {
  call<M extends MoteGroupMethod>(method: M, input: MoteGroupParamsMap[M], context: MoteGroupCallContext): Promise<MoteGroupResultMap[M]>
  claimLinkedDiscussion?(input: MoteGroupThreadDiscussionClaim, context: MoteGroupCallContext): Promise<MoteGroupThreadDiscussionPlan>
}

type Code = 'INVALID_CONTROL_REQUEST' | 'CONTROL_PROTOCOL_ERROR'
const invalid = (code: Code): never => {
  throw new AgentMuxError('The original Group, member, message or operation is invalid.', code)
}
function string(value: unknown, code: Code, max = 512, lines = false): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || (lines ? /\0/u : /[\0\r\n]/u).test(value)) return invalid(code)
  return value
}
function number(value: unknown, code: Code, minimum: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > max) return invalid(code)
  return value
}
function list<T>(value: unknown, code: Code, maximum: number, parse: (entry: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > maximum) return invalid(code)
  return value.map(parse)
}
function unique(values: readonly string[], code: Code): void {
  if (new Set(values).size !== values.length) invalid(code)
}
function target(value: unknown, code: Code): MotePreferencesTarget {
  return parseMotePreferencesTarget(value, code)
}
const requestCode = 'INVALID_CONTROL_REQUEST' as const
function field(name: string, expected: string, validate: () => unknown): void {
  try { validate() }
  catch (error) {
    if (!(error instanceof AgentMuxError) || error.code !== requestCode) throw error
    throw new AgentMuxError(`Invalid Group field "${name}". ${expected}`, requestCode)
  }
}

function page(p: Record<string, unknown>): void {
  if (p.limit !== undefined) field('limit', 'Use an integer from 1 to 100.', () => number(p.limit, requestCode, 1, 100))
  if (p.beforeSequence !== undefined) field('beforeSequence', 'Use the original positive page cursor.', () => number(p.beforeSequence, requestCode, 1))
}
const requestFields = {
  'space.mote.group.directory': ['beforeSequence', 'limit'],
  'space.mote.group.list': ['moteId', 'beforeSequence', 'limit', 'sourceMote', 'includeLastAssignment', 'receiptProjection'],
  'space.mote.group.create': ['operationId', 'name', 'members', 'avatarMoteIds', 'announcement', 'topic', 'adminMoteIds', 'sourceMote'],
  'space.mote.group.update': [...groupEdits, 'avatarMoteIds', 'announcement', 'topic', 'adminMoteIds', 'considerOtherMentions'],
  'space.mote.group.members.add': [...groupEdits, 'members'],
  'space.mote.group.members.remove': [...groupEdits, 'memberIds'],
  'space.mote.group.members.leave': groupEdits,
  'space.mote.group.file.list': [...groupFiles, 'path', 'limit'],
  'space.mote.group.file.read': [...groupFiles, 'path', 'maxBytes'],
  'space.mote.group.inspect': ['groupId', 'beforeSequence', 'limit', 'sourceMote', 'messageId', 'replyToMessageId', 'receiptProjection',
    'includeDiscussionProgress'],
  'space.mote.group.progress': ['groupId', 'messageIds', 'sourceMote'],
  'space.mote.group.send': ['groupId', 'operationId', 'body', 'recipientIds', 'replyToMessageId', 'sourceMote', 'memberMoteId', 'participation', 'receiptProjection'],
  'space.mote.group.discuss': ['groupId', 'messageId', 'recipientMoteId', 'operationId', 'body'],
  'space.mote.group.schedule': ['groupId', 'operationId', 'body', 'recipientIds', 'sourceMote', 'calendar', 'afterMs', 'everyMs'],
  'space.mote.group.retry': ['groupId', 'messageId', 'memberId'],
  'space.mote.group.reply': ['groupId', 'operationId', 'inputOperationId', 'body']
} as const
function nonemptyUnique<T>(entries: T[], identity: (value: T) => string, code: Code): void {
  if (!entries.length) invalid(code)
  unique(entries.map(identity), code)
}
function editableSettings(p: Record<string, unknown>, nullable: boolean) {
  const ids = (name: 'avatarMoteIds' | 'adminMoteIds', max: number) => {
    if (p[name] !== undefined) field(name, `Use up to ${max} distinct Mote IDs.`,
      () => unique(list(p[name], requestCode, max, entry => string(entry, requestCode)), requestCode))
  }
  ids('avatarMoteIds', 4)
  ids('adminMoteIds', 32)
  if (p.announcement !== undefined && (!nullable || p.announcement !== null)) field('announcement',
    'Use nonempty announcement text.', () => string(p.announcement, requestCode, MOTE_GROUP_MAX_BODY_LENGTH, true))
  if (p.topic !== undefined && (!nullable || p.topic !== null)) field('topic',
    'Use the original Topic with spaceId, zoneId and expectedResource.', () => target(p.topic, requestCode))
}
function filePath(value: unknown, code: Code, root: boolean): string {
  const path = string(value, code, 8192)
  if (root && path === '.') return path
  if (/[\\]/u.test(path) || /^[A-Za-z]:/u.test(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..')) return invalid(code)
  return path
}

export function parseMoteGroupParams<M extends MoteGroupMethod>(method: M, value: unknown): MoteGroupParamsMap[M] {
  const code = requestCode, p = rpcRecord(value, requestFields[method], code)
  const id = (name: string) => field(name, 'Use a nonempty original ID.', () => string(p[name], code))
  if (p.sourceMote !== undefined) field('sourceMote', 'Use your exact current Mote target with spaceId, zoneId and expectedResource.',
    () => target(p.sourceMote, code))
  if (p.receiptProjection !== undefined) field('receiptProjection', 'Use stored to read retained receipts without a live refresh.',
    () => { if (p.receiptProjection !== 'stored') invalid(code) })
  const numeric = (name: string, max = Number.MAX_SAFE_INTEGER) => field(name, `Use a positive integer up to ${max}.`, () => number(p[name], code, 1, max))
  const members = () => field('members', 'Use 1 to 32 distinct Mote targets with spaceId, zoneId and expectedResource.',
    () => nonemptyUnique(list(p.members, code, 32, entry => target(entry, code)), member => member.spaceId, code))
  const invitees = () => field('members', 'Choose original local Motes or linked Motes with {reference:{runtimeId,spaceId},routeId}.', () => {
    const values = list(p.members, code, 32, input => {
      if (!Object.hasOwn(rpcRecord(input), 'reference')) return target(input, code)
      const linked = rpcRecord(input, ['reference', 'routeId'], code)
      return { reference: parseSpaceAuthorityRef(linked.reference, code), routeId: string(linked.routeId, code) }
    })
    return nonemptyUnique(values, member => 'reference' in member ? linkedMoteGroupMemberId(member.reference) : member.spaceId, code)
  })
  const ids = (name: 'memberIds' | 'recipientIds', required: boolean) => field(name, 'Use distinct Mote IDs.',
    () => {
      const values = list(p[name], code, 32, entry => string(entry, code))
      if (required && !values.length) return invalid(code)
      unique(values, code)
    })
  if (method === 'space.mote.group.directory') {
    page(p)
  } else if (method === 'space.mote.group.list') {
    page(p)
    if (p.moteId !== undefined) id('moteId')
    if (p.includeLastAssignment !== undefined) field('includeLastAssignment', 'Use true with a Mote scope to include the latest original assignment.',
      () => { if (p.includeLastAssignment !== true || (p.moteId === undefined && p.sourceMote === undefined)) invalid(code) })
  } else if (method === 'space.mote.group.create') {
    id('operationId')
    field('name', 'Use a nonempty name up to 120 characters.', () => string(p.name, code, 120))
    members()
    editableSettings(p, false)
  } else {
    id('groupId')
    if (method === 'space.mote.group.inspect') {
      if (p.includeDiscussionProgress !== undefined) field('includeDiscussionProgress', 'Use true to include original discussion order and observation scope.',
        () => { if (p.includeDiscussionProgress !== true) invalid(code) })
      if (p.replyToMessageId !== undefined) id('replyToMessageId')
      if (p.messageId === undefined) page(p)
      else {
        id('messageId')
        if (p.limit !== undefined || p.beforeSequence !== undefined || p.replyToMessageId !== undefined)
          throw new AgentMuxError('Choose either one original messageId or a page of messages.', code)
      }
    } else if (method === 'space.mote.group.progress') {
      field('messageIds', `Use 1 to ${MOTE_GROUP_PROGRESS_LIMIT} distinct original message IDs from this Group.`,
        () => nonemptyUnique(list(p.messageIds, code, MOTE_GROUP_PROGRESS_LIMIT, entry => string(entry, code)), entry => entry, code))
    } else if (method === 'space.mote.group.retry') {
      id('messageId')
      id('memberId')
    } else if (method === 'space.mote.group.file.list' || method === 'space.mote.group.file.read') {
      if (p.inputOperationId !== undefined) id('inputOperationId')
      const root = method === 'space.mote.group.file.list'
      if (!root || p.path !== undefined) field('path', root
        ? 'Use "." for the Topic root, or a relative path such as "notes/drafts".'
        : 'Use a Topic-relative file path such as "notes/draft.md".', () => filePath(p.path, code, root))
      if (root && p.limit !== undefined) numeric('limit', 20000)
      if (!root && p.maxBytes !== undefined) numeric('maxBytes', 512 * 1024)
    } else if (method === 'space.mote.group.update' || method === 'space.mote.group.members.add' ||
        method === 'space.mote.group.members.remove' || method === 'space.mote.group.members.leave') {
      id('operationId')
      field('expectedRevision', 'Use group.revision from Group inspect.', () => number(p.expectedRevision, code, 1))
      if (method === 'space.mote.group.update') {
        if (Object.keys(p).every(name => (groupEdits as readonly string[]).includes(name)))
          throw new AgentMuxError('Group update requires avatarMoteIds, announcement, topic, adminMoteIds or considerOtherMentions.', code)
        editableSettings(p, true)
        if (p.considerOtherMentions !== undefined) field('considerOtherMentions', 'Use true or false.',
          () => { if (typeof p.considerOtherMentions !== 'boolean') invalid(code) })
      }
      if (method === 'space.mote.group.members.add') invitees()
      if (method === 'space.mote.group.members.remove') ids('memberIds', true)
    } else {
      id('operationId')
      field('body', `Use nonempty reply or message text up to ${MOTE_GROUP_MAX_BODY_LENGTH} UTF-16 code units.`, () => string(p.body, code, MOTE_GROUP_MAX_BODY_LENGTH, true))
      if (method === 'space.mote.group.reply') id('inputOperationId')
      else if (method === 'space.mote.group.discuss') {
        id('messageId')
        id('recipientMoteId')
      }
      else if (method === 'space.mote.group.schedule') {
        ids('recipientIds', true)
        const source = target(p.sourceMote, code)
        if ((p.recipientIds as string[]).includes(source.spaceId)) return invalid(code)
        parseAgentScheduleTiming({ calendar: p.calendar, afterMs: p.afterMs, everyMs: p.everyMs }, code)
      } else {
        ids('recipientIds', false)
        if (p.participation !== undefined) field('participation', 'A person uses contextual with an empty recipientIds list.',
          () => { if (p.participation !== 'contextual' || (p.recipientIds as string[]).length || p.sourceMote !== undefined || p.memberMoteId !== undefined) invalid(code) })
        if (p.replyToMessageId !== undefined) id('replyToMessageId')
        if (p.memberMoteId !== undefined) {
          id('memberMoteId')
          if (p.sourceMote !== undefined) throw new AgentMuxError('Use either your Main target or your original Group Thread membership.', code)
        }
      }
    }
  }
  return p as MoteGroupParamsMap[M]
}

export function parseMoteGroupDelivery(value: unknown): MoteGroupDelivery {
  const code = 'CONTROL_PROTOCOL_ERROR', p = rpcRecord(value, ['moteId', 'operationId', 'status', 'issue', 'continuation', 'turn', 'read', 'participation'], code)
  string(p.moteId, code); string(p.operationId, code)
  if (!['pending', 'accepted', 'failed', 'unknown'].includes(String(p.status))) return invalid(code)
  if (p.participation !== undefined && p.participation !== 'contextual') return invalid(code)
  if (p.issue !== undefined) string(p.issue, code, 4096, true)
  if (p.continuation !== undefined && !(p.status === 'pending' && p.continuation === 'rejoin-wait' ||
      p.status === 'unknown' && p.continuation === 'continue-handoff')) return invalid(code)
  if (p.turn !== undefined && (p.status !== 'accepted' || !['working', 'idle', 'completed', 'failed', 'interrupted'].includes(String(p.turn)))) return invalid(code)
  if (p.read !== undefined && (p.status !== 'accepted' || p.read !== true)) return invalid(code)
  return p as MoteGroupDelivery
}
export function parseMoteGroupMessage(value: unknown, scope?: 'group' | 'direct'): MoteGroupMessage {
  const code = 'CONTROL_PROTOCOL_ERROR', p = rpcRecord(value, ['id', 'sequence', 'groupId', 'createdAt', 'body', 'author', 'event', 'replyToMessageId', 'deliveries', 'participation',
    ...(scope === 'direct' ? ['privateImages', 'privatePriority'] : [])], code)
  string(p.id, code); string(p.groupId, code); string(p.body, code, MOTE_GROUP_MAX_BODY_LENGTH, true)
  number(p.sequence, code, 1); number(p.createdAt, code, 0)
  if (p.replyToMessageId !== undefined) string(p.replyToMessageId, code)
  if (p.privateImages !== undefined) parsePrivateImageUploads(p.privateImages, code)
  if (p.privatePriority !== undefined && p.privatePriority !== true) return invalid(code)
  const author = rpcRecord(p.author, undefined, code)
  if (p.participation !== undefined && (p.participation !== 'contextual' || author.kind !== 'human' || scope === 'direct')) return invalid(code)
  const deliveries = list(p.deliveries, code, p.participation === 'contextual' ? Number.MAX_SAFE_INTEGER : 32, parseMoteGroupDelivery)
  if (author.kind === 'human') {
    rpcRecord(author, ['kind', 'id'], code); string(author.id, code)
  } else if (author.kind === 'mote') {
    rpcRecord(author, ['kind', 'moteId', 'name'], code); string(author.moteId, code); string(author.name, code, 512, true)
  } else if (author.kind === 'system') {
    rpcRecord(author, ['kind'], code)
    const event = rpcRecord(p.event, ['kind'], code)
    if (event.kind !== 'announcement-updated' || p.replyToMessageId !== undefined || deliveries.length) return invalid(code)
  } else return invalid(code)
  if ((scope === 'direct' || author.kind !== 'human' || p.participation !== undefined || !deliveries.some(delivery => !delivery.participation)) &&
      deliveries.some(delivery => delivery.participation)) return invalid(code)
  if (author.kind !== 'system' && p.event !== undefined) return invalid(code)
  unique(deliveries.map(delivery => delivery.moteId), code)
  unique(deliveries.map(delivery => delivery.operationId), code)
  return p as MoteGroupMessage
}
function member(value: unknown): MoteGroupMember {
  const code = 'CONTROL_PROTOCOL_ERROR', p = rpcRecord(value, ['moteId', 'name', 'target', 'reference', 'thread', 'role', 'state', 'invitation'], code)
  string(p.name, code, 512, true)
  const reference = p.reference === undefined ? undefined : parseSpaceAuthorityRef(p.reference, code)
  if (reference && p.target !== undefined) return invalid(code)
  const original = reference ? undefined : target(p.target, code)
  if (p.moteId !== (reference ? linkedMoteGroupMemberId(reference) : original?.spaceId) || !['member', 'admin'].includes(String(p.role)) ||
      !['active', 'left', 'removed'].includes(String(p.state))) return invalid(code)
  if (p.invitation !== undefined && parseMoteGroupDelivery(p.invitation).moteId !== p.moteId) return invalid(code)
  if (p.thread !== null) {
    const thread = rpcRecord(p.thread, reference ? ['runtimeId', 'agentSessionId'] : ['hostId', 'agentSessionId'], code)
    if (reference ? thread.runtimeId !== reference.runtimeId : thread.hostId !== original?.expectedResource.hostId) return invalid(code)
    string(thread.agentSessionId, code)
  }
  return p as MoteGroupMember
}
export function parseMoteGroupSummary(value: unknown, scope?: 'group' | 'direct'): MoteGroupSummary {
  const code = 'CONTROL_PROTOCOL_ERROR', p = rpcRecord(value, ['id', 'name', 'members', 'lastMessage', 'revision', 'avatarMoteIds', 'announcement', 'topic', 'lastAssignment', 'considerOtherMentions'], code)
  string(p.id, code); string(p.name, code, 120)
  number(p.revision, code, 1)
  const members = list(p.members, code, Number.MAX_SAFE_INTEGER, member)
  const avatarMoteIds = list(p.avatarMoteIds, code, 4, entry => string(entry, code))
  unique(avatarMoteIds, code)
  if (avatarMoteIds.some(id => !members.some(entry => entry.moteId === id && entry.state === 'active'))) return invalid(code)
  if (p.announcement !== null) {
    const announcement = rpcRecord(p.announcement, ['body', 'updatedAt', 'operationId'], code)
    string(announcement.body, code, MOTE_GROUP_MAX_BODY_LENGTH, true); number(announcement.updatedAt, code, 0); string(announcement.operationId, code)
  }
  if (p.topic !== null) target(p.topic, code)
  if (p.considerOtherMentions !== undefined && (scope === 'direct' || typeof p.considerOtherMentions !== 'boolean')) return invalid(code)
  if (p.lastAssignment !== undefined && p.lastAssignment !== null) {
    const assignment = rpcRecord(p.lastAssignment, ['messageId', 'createdAt'], code)
    string(assignment.messageId, code); number(assignment.createdAt, code, 0)
  }
  if (!members.length || p.lastMessage !== null && parseMoteGroupMessage(p.lastMessage, scope).groupId !== p.id) return invalid(code)
  unique(members.map(entry => entry.moteId), code)
  return p as MoteGroupSummary
}
export function parseMoteGroupResult<M extends MoteGroupMethod>(method: M, value: unknown, input: MoteGroupParamsMap[M]): MoteGroupResultMap[M] {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const discussion = (entry: unknown, progress = false) => {
    const p = rpcRecord(entry, ['messageId', 'sourceMessageId', 'senderMoteId', 'recipientMoteId', 'state',
      ...(progress ? ['sequence', 'canAdvance'] : [])], code)
    for (const key of ['messageId', 'sourceMessageId', 'senderMoteId', 'recipientMoteId']) string(p[key], code)
    if (p.senderMoteId === p.recipientMoteId || p.state !== 'unconfirmed' && p.state !== 'notified' && !isAgentDeliveryState(p.state)) return invalid(code)
    if (progress) {
      number(p.sequence, code, 1)
      if (typeof p.canAdvance !== 'boolean') return invalid(code)
    }
    return p as MoteGroupDiscussion & { sequence?: number }
  }
  const discussions = (entries: unknown, ids: ReadonlySet<string>, stored: boolean, ordered: boolean) => {
    const parsed = list(entries, code, 100, entry => discussion(entry, ordered))
    if (parsed.some(entry => !ids.has(entry.sourceMessageId) || stored && entry.state !== 'unconfirmed' && entry.state !== 'queued')) return invalid(code)
    unique(parsed.map(entry => entry.messageId), code)
    if (ordered && new Set(parsed.map(entry => entry.sequence)).size !== parsed.length) return invalid(code)
  }
  if (method === 'space.mote.group.schedule') {
    const result = validateScheduleRpcResult('schedule.create', value), { schedule } = result
    const { sourceMote, groupId, body, recipientIds, ...timing } = input as MoteGroupParamsMap['space.mote.group.schedule']
    const { moteWork: work, hostId, agentSessionId, providerId, workspacePath } = schedule
    if (work?.kind !== 'group' || !sameMotePreferencesTarget(work.mote, sourceMote) || work.groupId !== groupId ||
      work.recipients.length !== recipientIds.length || !work.recipients.every((member, index) => member.moteId === recipientIds[index]) ||
      !scheduleMatchesCreation(schedule, { ...timing, prompt: body, target: { hostId, agentSessionId, providerId, workspacePath },
        ...(schedule.inputEpoch ? { inputEpoch: schedule.inputEpoch } : {}) })) return invalid(code)
    return result as MoteGroupResultMap[M]
  } else if (method === 'space.mote.group.directory') {
    const p = rpcRecord(value, ['groups', 'nextBeforeSequence'], code), query = input as Page
    const ids = list(p.groups, code, query.limit ?? 100, entry => {
      const group = rpcRecord(entry, ['id', 'name', 'url'], code)
      const id = string(group.id, code)
      string(group.name, code, 120)
      if (group.url !== formatAmuxObjectLink({ kind: 'mote-group', groupId: id })) return invalid(code)
      return id
    })
    unique(ids, code)
    if (p.nextBeforeSequence !== null) number(p.nextBeforeSequence, code, 1, (query.beforeSequence ?? Number.MAX_SAFE_INTEGER) - 1)
  } else if (method === 'space.mote.group.list') {
    const p = rpcRecord(value, ['groups', 'nextBeforeSequence'], code), query = input as MoteGroupParamsMap['space.mote.group.list']
    const groups = list(p.groups, code, query.limit ?? 100, parseMoteGroupSummary)
    unique(groups.map(group => group.id), code)
    const memberId = query.sourceMote?.spaceId ?? query.moteId
    if (memberId && groups.some(group => !group.members.some(entry => entry.moteId === memberId && entry.state === 'active'))) return invalid(code)
    if (groups.some(group => (group.lastAssignment !== undefined) !== (query.includeLastAssignment === true))) return invalid(code)
    if (p.nextBeforeSequence !== null) number(p.nextBeforeSequence, code, 1, query.beforeSequence === undefined ? Number.MAX_SAFE_INTEGER : query.beforeSequence - 1)
  } else if (method === 'space.mote.group.create') {
    const p = rpcRecord(value, ['group'], code), request = input as MoteGroupParamsMap['space.mote.group.create'], group = parseMoteGroupSummary(p.group)
    if (group.name !== request.name || request.members.some(target =>
      !group.members.some(original => !original.reference && sameMotePreferencesTarget(original.target, target)))) return invalid(code)
    if (request.sourceMote && !group.members.some(original => !original.reference && sameMotePreferencesTarget(original.target, request.sourceMote!))) return invalid(code)
  } else if (method === 'space.mote.group.update' || method === 'space.mote.group.members.add' ||
      method === 'space.mote.group.members.remove' || method === 'space.mote.group.members.leave') {
    const p = rpcRecord(value, ['group'], code), request = input as GroupEdit, group = parseMoteGroupSummary(p.group)
    if (group.id !== request.groupId || group.revision <= request.expectedRevision) return invalid(code)
    if (method === 'space.mote.group.update') {
      const requested = (input as MoteGroupParamsMap['space.mote.group.update']).considerOtherMentions
      if (requested !== undefined && group.considerOtherMentions !== requested) return invalid(code)
    }
    if (method === 'space.mote.group.members.add') {
      const requested = (input as MoteGroupParamsMap['space.mote.group.members.add']).members
      if (requested.some(item => !group.members.some(original => original.state === 'active' &&
        ('reference' in item ? original.moteId === linkedMoteGroupMemberId(item.reference)
          : !original.reference && sameMotePreferencesTarget(original.target, item))))) return invalid(code)
    }
  } else if (method === 'space.mote.group.file.list' || method === 'space.mote.group.file.read') {
    const observed = rpcRecord(value, ['resource', 'result'], code)
    // The Group Host verified the exact current Topic. Reuse the Files wire codec
    // to bind any returned document or entries to the original within-Topic path.
    const resource = observed.resource === null ? null : rpcRecord(observed.resource, undefined, code)
    const request = input as GroupFile & { path?: string; limit?: number; maxBytes?: number }
    const expectedResource = resource ? { hostId: resource.hostId, workspaceId: resource.workspaceId, workspacePath: resource.workspacePath }
      : { hostId: 'local', workspaceId: 'unavailable', workspacePath: '/' }
    const params = { zoneId: resource?.zoneId ?? 'unavailable', path: request.path ?? '.', expectedResource }
    if (method === 'space.mote.group.file.list') {
      parseFileListResult(value, parseFileListParams({ ...params, mode: 'directory', ...(request.limit === undefined ? {} : { limit: request.limit }) }))
    } else parseFileReadResult(value, parseFileReadParams({ ...params, ...(request.maxBytes === undefined ? {} : { maxBytes: request.maxBytes }) }))
  } else if (method === 'space.mote.group.inspect') {
    const query = input as MoteGroupParamsMap['space.mote.group.inspect']
    const discussionField = query.includeDiscussionProgress ? 'discussionProgress' : 'discussions'
    const p = rpcRecord(value, ['group', 'messages', 'nextBeforeSequence', 'viewerId', discussionField], code)
    string(p.viewerId, code)
    const group = parseMoteGroupSummary(p.group), messages = list(p.messages, code, query.limit ?? 100, parseMoteGroupMessage)
    if (group.id !== query.groupId || (query.sourceMote && p.viewerId !== query.sourceMote.spaceId) || messages.some((entry, index) => entry.groupId !== group.id ||
      (query.beforeSequence !== undefined && entry.sequence >= query.beforeSequence) ||
      (query.replyToMessageId !== undefined && entry.replyToMessageId !== query.replyToMessageId) ||
      (index > 0 && entry.sequence <= messages[index - 1]!.sequence))) return invalid(code)
    if (p.nextBeforeSequence !== null && (!messages.length || p.nextBeforeSequence !== messages[0]!.sequence)) return invalid(code)
    if (query.messageId && (messages.length !== 1 || messages[0]?.id !== query.messageId || p.nextBeforeSequence !== null)) return invalid(code)
    if (p[discussionField] !== undefined) {
      discussions(p[discussionField], new Set(messages.map(message => message.id)), query.receiptProjection === 'stored', Boolean(query.includeDiscussionProgress))
    }
  } else if (method === 'space.mote.group.progress') {
    const p = rpcRecord(value, ['groupId', 'messages', 'discussionProgress'], code)
    const request = input as MoteGroupParamsMap['space.mote.group.progress']
    const messages = list(p.messages, code, request.messageIds.length, value => {
      const selected = rpcRecord(value, ['id', 'deliveries'], code)
      const deliveries = list(selected.deliveries, code, Number.MAX_SAFE_INTEGER, parseMoteGroupDelivery)
      unique(deliveries.map(delivery => delivery.moteId), code)
      unique(deliveries.map(delivery => delivery.operationId), code)
      return selected
    })
    if (p.groupId !== request.groupId || messages.length !== request.messageIds.length ||
        messages.some((message, index) => message.id !== request.messageIds[index])) return invalid(code)
    if (p.discussionProgress !== undefined) discussions(p.discussionProgress, new Set(request.messageIds), false, true)
  } else if (method === 'space.mote.group.discuss') {
    const p = discussion(rpcRecord(value, ['discussion'], code).discussion)
    const request = input as MoteGroupParamsMap['space.mote.group.discuss']
    if (p.sourceMessageId !== request.messageId || p.recipientMoteId !== request.recipientMoteId) return invalid(code)
  } else if (method === 'space.mote.group.retry') {
    const p = rpcRecord(value, ['delivery'], code), request = input as MoteGroupParamsMap['space.mote.group.retry']
    if (parseMoteGroupDelivery(p.delivery).moteId !== request.memberId) return invalid(code)
  } else {
    const p = rpcRecord(value, ['message'], code), message = parseMoteGroupMessage(p.message)
    const request = input as MoteGroupParamsMap['space.mote.group.send'] | MoteGroupParamsMap['space.mote.group.reply']
    if (message.groupId !== request.groupId || message.body !== request.body) return invalid(code)
    if ('recipientIds' in request) {
      const moteId = request.sourceMote?.spaceId ?? request.memberMoteId
      const authored = moteId ? message.author.kind === 'mote' && message.author.moteId === moteId : message.author.kind === 'human'
      const addressed = message.deliveries.filter(delivery => !delivery.participation)
      if (!authored || message.replyToMessageId !== request.replyToMessageId || message.participation !== request.participation ||
          (!request.participation && (addressed.length !== request.recipientIds.length ||
          addressed.some((entry, index) => entry.moteId !== request.recipientIds[index])))) return invalid(code)
    } else if (message.author.kind !== 'mote' || !message.replyToMessageId || message.deliveries.length) return invalid(code)
  }
  return structuredClone(value) as MoteGroupResultMap[M]
}
