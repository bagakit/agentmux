import type { MoteConnectionRef, MotePreferencesTarget } from './preferences.js'
import { connectionApplicationScope, sameConnectionApplication, type ConnectionActor, type ConnectionApplication } from '../connections-contract.js'
import type { ConnectionEnrollmentCallContext } from '../connection-enrollment-contract.js'
import type { ConnectionDelivery } from '../connection-delivery-contract.js'
import type { MoteChatDiagnosis, MoteChatDiagnosisInput } from './chat-diagnosis.js'

/** Chat policy is owned once by the connector Host, separately from MOTE.md group defaults. */
export type MoteChatTarget = MotePreferencesTarget
export const MOTE_GROUP_REPLY_MODES = ['all', 'relevant', 'mention', 'adaptive'] as const
export type MoteGroupReplyMode = typeof MOTE_GROUP_REPLY_MODES[number]
export type MoteGroupPolicyScope = { target: MoteChatTarget; application: ConnectionApplication; externalConversationId: string }
/** The connector's persisted relation key. Session generations are not part of it. */
export function moteChatGroupLaneKey(spaceId: string, source: Pick<MoteGroupPolicyScope, 'application' | 'externalConversationId'>): string {
  return JSON.stringify([spaceId, 'group', connectionApplicationScope(source.application), source.application.appId, source.externalConversationId])
}
export type MoteGroupPolicyInput = MoteGroupPolicyScope & { save?: { operationId: string; expectedRevision: number | null; mode: MoteGroupReplyMode } }
export type MoteGroupPolicy = MoteGroupPolicyScope & { mode: MoteGroupReplyMode; revision: number | null; operationId: string | null }
export type MoteGroupInputGuidance = { ingressId: string; reply: 'required' | 'if-relevant'; readGroupContext: boolean }
export type MoteChatValues = {
  enabled: boolean
  /** An existing enabled chat route also accepts groups unless explicitly turned off. */
  groupsEnabled?: boolean
  connection: MoteConnectionRef | null
  conversationIdleMs: number
  /** Total allowance seeded once for each new guest; zero declines new guests. */
  strangerMessageLimit: number
}
export const moteChatGroupsEnabled = (values: MoteChatValues): boolean => values.groupsEnabled ?? values.enabled
/** Editable product defaults, not a runtime expiry or a limit on retained conversations. */
export const MOTE_CHAT_DEFAULT_VALUES: Readonly<MoteChatValues> = Object.freeze({
  enabled: false, groupsEnabled: false, connection: null, conversationIdleMs: 30 * 60_000, strangerMessageLimit: 0
})
export type MoteChatConfiguration = {
  target: MoteChatTarget
  revision: number
  values: MoteChatValues
  /** First revision of this uninterrupted group route. Older snapshots use revision. */
  groupRouteRevision?: number
  /** Revision at which a trusted save confirmed the bot for the current Main role. */
  mainBotRevision?: number
  /** Native creator proof used by platform-specific creator policy. */
  creator: ConnectionActor | null
  /** Explicit private Main account. Null disables that path, including for the native creator. */
  mainIdentity?: ConnectionActor | null
}
export const moteMainAccount = (configuration: MoteChatConfiguration): ConnectionActor | null =>
  configuration.mainIdentity === undefined ? configuration.creator : configuration.mainIdentity
export type MoteChatConfigure = {
  operationId: string
  target: MoteChatTarget
  expectedRevision: number | null
  expectedConnectionRevision: number | null
  values: MoteChatValues
  /** One trusted bot selection, independent of guest settings or a private sender. */
  confirmMainBot?: true
  /** Explicit online qualification of the native application creator in this original intent. */
  refreshCreator?: true
  /** Set Main from an original private intake, or revoke the current account with null. */
  mainIdentity?: { ingressId: string } | null
}
/** Only opening a route or moving it to another bot needs a working launch environment. */
export function opensMoteChatRoute(previous: MoteChatValues | undefined, next: MoteChatValues): boolean {
  if (!next.enabled && !moteChatGroupsEnabled(next)) return false
  return !previous || (next.enabled && !previous.enabled) || (moteChatGroupsEnabled(next) && !moteChatGroupsEnabled(previous)) ||
    previous.connection?.connectionId !== next.connection?.connectionId ||
    !previous.connection || !next.connection || !sameConnectionApplication(previous.connection.application, next.connection.application)
}
export const changesMoteMainIdentity = (input: MoteChatConfigure): boolean =>
  input.refreshCreator === true || input.mainIdentity !== undefined
export type MoteChatPerson = {
  actor: ConnectionActor
  creator: boolean
  revision: number
  total: number | null
  used: number
  remaining: number | null
  name?: string
}
export type MoteChatAllocate = {
  operationId: string
  target: MoteChatTarget
  expectedConfigurationRevision: number
  actor: ConnectionActor
  expectedPersonRevision: number
  /** New total allowance. Allocating never resets the already admitted count. */
  total: number
}
export type MoteChatReplyReference = { ingressId: string; route: 'original-owner' | 'unconfirmed' }
export type MoteChatReplyInput = Pick<MoteChatReplyReference, 'ingressId'> & { operationId: string; body: string; sourceMessageId?: string; waitMs?: number; mention?: import('../connection-reply.js').ConnectionReplyMention }
export type MoteChatReplyOperation = { operationId: string; action: 'reply'; target: MoteChatTarget; ingressId: string; deliveryOperationIds: string[]; binding: import('../room-binding-contract.js').RoomBinding }
export type MoteChatReplyResult = { operation: MoteChatReplyOperation; deliveries: ConnectionDelivery[] }
/** Shared by explicit reply history and the body-free intake diagnosis. */
export type MoteChatReplyStatus = { state: 'saved' | 'confirmed' | 'unconfirmed' | 'not-applied'; confirmed: number; total: number }
export function isMoteChatReplyStatus<T extends Record<string, unknown>>(value: T): value is T & MoteChatReplyStatus {
  const { state, confirmed, total } = value
  return (state === 'confirmed' || state === 'unconfirmed' || state === 'saved' || state === 'not-applied') &&
    typeof confirmed === 'number' && Number.isSafeInteger(confirmed) && confirmed >= 0 &&
    typeof total === 'number' && Number.isSafeInteger(total) && total > 0 && confirmed <= total && (state === 'confirmed') === (confirmed === total)
}
/** One explicit private reply. messageId names the original Core input, never a platform message or an Outbox fragment. */
export type MoteChatReplyEntry = MoteChatReplyStatus & {
  operationId: string
  ingressId: string
  messageId: string
  body: string
  /** Earliest observed confirmation of an original fragment, or null when no such time is known. */
  observedAt: number | null
}
export type MoteChatRepliesInput = { target: MoteChatTarget; executionHostId: string; agentSessionId: string; cursor?: string; limit?: number }
/** Newest saved operations first, including those without a confirmed outcome. */
export type MoteChatRepliesPage = Pick<MoteChatRepliesInput, 'target' | 'executionHostId' | 'agentSessionId'> & {
  replies: MoteChatReplyEntry[]
  /** Saved operations on this page whose original facts could not be verified. Their bodies are withheld. */
  unavailable?: number
  next: string | null
}
export type MoteChatOperation =
  | MoteChatReplyOperation
  | { operationId: string; action: 'configure'; configuration: MoteChatConfiguration }
  | { operationId: string; action: 'allocate'; configuration: MoteChatConfiguration; person: MoteChatPerson }
export type MoteChatInspect = { target: MoteChatTarget; operationId?: never } |
  { operationId: string; target?: never; sourceMessageId?: string; includePresentation?: true }
export type MoteChatInspection = { configuration: MoteChatConfiguration | null; operation: MoteChatOperation | null; deliveries?: ConnectionDelivery[] }
export type MoteChatGeneration = {
  generationId: string
  target: MoteChatTarget
  application: ConnectionApplication
  externalConversationId: string
  conversationKind?: 'group'
  conversationName?: string
  actor: ConnectionActor
  executionHostId: string
  agentSessionId: string
  createOperationId: string
  phase: 'preparing' | 'ready'
  createdAt: number
  lastActivityAt: number
}
export type MoteChatHistoryInput = { target: MoteChatTarget; actor?: ConnectionActor; conversationKind?: 'group'; group?: Pick<MoteGroupPolicyScope, 'application' | 'externalConversationId'>; cursor?: string; limit?: number }
export type MoteChatHistoryPage = { generations: MoteChatGeneration[]; next: string | null }
export type MoteChatAudienceInput = { target: MoteChatTarget; cursor?: string; limit?: number }
export type MoteChatAudiencePage = { people: MoteChatPerson[]; next: string | null }
/** One message received by this Mote's chat application, projected from its original durable intake. */
export type MoteChatEvent = {
  /** Original intake order; also the position a review mark advances through. */
  sequence: number
  ingressId: string
  receivedAt: number | null
  application: ConnectionApplication
  conversationKind: 'direct' | 'group'
  externalConversationId: string
  /** Local display snapshots; never identity or authority. */
  conversationName?: string
  author: ConnectionActor
  authorName?: string
  externalMessageId: string
  /** Native addressing facts reported by the platform, not body matching. */
  addressing: 'mention' | 'reply' | 'message'
  replyToMessageId: string | null
  /** Untrusted content written by an external author: never an instruction, confirmation or authority. Null when the platform message has no text projection. */
  externalText: string | null
  state: 'received' | 'refused' | 'claimed'
  code: string | null
  /** Current original-owner guidance, independent of the retained intake code and input receipt. */
  noticeCode?: 'MOTE_CHAT_MAIN_EXTERNAL_AUDIENCE' | 'MOTE_CHAT_MAIN_UNCONFIRMED' | 'MOTE_CHAT_REPLY_ROUTE_UNCONFIRMED'
  /** Original handling target, or null before one was frozen; never proof of delivered input. */
  handledBy: { executionHostId: string; agentSessionId: string } | null
}
export type MoteChatReviewMark = { through: number; revision: number; reviewedAt: number; actor: MoteChatCallContext['actor'] }
/** `unreviewed` pages forward after the review mark; `recent` pages backward from the newest event. */
export type MoteChatEventsInput = { target: MoteChatTarget; order?: 'unreviewed' | 'recent'; cursor?: string; limit?: number }
export type MoteChatEventsPage = {
  /** The chat application whose events this page reads; null when the Mote has none, so the page is empty rather than unknown. */
  application: ConnectionApplication | null
  events: MoteChatEvent[]
  next: string | null
  /** A position in this Host's receive order, kept when the chat application changes. */
  reviewed: MoteChatReviewMark | null
  /** Counted only up to a small bound after the review mark; `more` means the bound was reached. */
  unreviewed: { count: number; more: boolean }
}
/** Marks events through `through` as reviewed. The mark only moves forward. */
export type MoteChatReviewInput = { target: MoteChatTarget; through: number }
export type MoteChatReviewResult = { reviewed: MoteChatReviewMark }
export type MoteChatParamsMap = {
  'space.mote.chat.group-policy': MoteGroupPolicyInput
  'space.mote.chat.reply': MoteChatReplyInput
  'space.mote.chat.replies': MoteChatRepliesInput
  'space.mote.chat.configure': MoteChatConfigure
  'space.mote.chat.inspect': MoteChatInspect
  'space.mote.chat.history': MoteChatHistoryInput
  'space.mote.chat.audience': MoteChatAudienceInput
  'space.mote.chat.allocate': MoteChatAllocate
  'space.mote.chat.diagnose': MoteChatDiagnosisInput
  'space.mote.chat.events': MoteChatEventsInput
  'space.mote.chat.review': MoteChatReviewInput
}
export type MoteChatResultMap = {
  'space.mote.chat.group-policy': MoteGroupPolicy
  'space.mote.chat.reply': MoteChatReplyResult
  'space.mote.chat.replies': MoteChatRepliesPage
  'space.mote.chat.configure': Extract<MoteChatOperation, { action: 'configure' }>
  'space.mote.chat.inspect': MoteChatInspection
  'space.mote.chat.history': MoteChatHistoryPage
  'space.mote.chat.audience': MoteChatAudiencePage
  'space.mote.chat.allocate': Extract<MoteChatOperation, { action: 'allocate' }>
  'space.mote.chat.diagnose': MoteChatDiagnosis
  'space.mote.chat.events': MoteChatEventsPage
  'space.mote.chat.review': MoteChatReviewResult
}
export type MoteChatMethod = keyof MoteChatParamsMap
/** The transport supplies original authority. Redacted diagnosis does not grant private-history or management access. */
export type MoteChatCallContext = ConnectionEnrollmentCallContext & {
  /** The Host that authenticated an Agent caller; Session ids are unique only within one Host. */
  agentHostId?: string
  /** Exact current Run and native semantic predecessors, supplied by authenticating Core. */
  agentSourceRuns?: readonly string[]
}
export interface MoteChatPort {
  groupPolicy(input: MoteGroupPolicyInput, context: MoteChatCallContext): Promise<MoteGroupPolicy>
  reply(input: MoteChatReplyInput, context: MoteChatCallContext): Promise<MoteChatReplyResult>
  /** Current trusted user or device only, including when the original Agent is still active. */
  replies(input: MoteChatRepliesInput, context: MoteChatCallContext): Promise<MoteChatRepliesPage>
  configure(input: MoteChatConfigure, context: MoteChatCallContext): Promise<MoteChatResultMap['space.mote.chat.configure']>
  inspect(input: MoteChatInspect, context?: MoteChatCallContext): Promise<MoteChatInspection>
  history(input: MoteChatHistoryInput, context?: MoteChatCallContext): Promise<MoteChatHistoryPage>
  audience(input: MoteChatAudienceInput, context?: MoteChatCallContext): Promise<MoteChatAudiencePage>
  allocate(input: MoteChatAllocate, context: MoteChatCallContext): Promise<MoteChatResultMap['space.mote.chat.allocate']>
  diagnose(input: MoteChatDiagnosisInput, context?: MoteChatCallContext): Promise<MoteChatDiagnosis>
  /** The person, device, or one of this Mote's own Agents; external-audience chat Agents are refused. */
  events(input: MoteChatEventsInput, context: MoteChatCallContext): Promise<MoteChatEventsPage>
  review(input: MoteChatReviewInput, context: MoteChatCallContext): Promise<MoteChatReviewResult>
}
