import type { ConnectionMemberAccess, ConnectionEffectiveGrant, ConnectionEffectiveGrants } from './connection-application-access-contract.js'
import type { NativeConversationCheckpoint } from './session-history-changes.js'
import type { ConversationCheckpoint } from './conversation-changes.js'
import type { ConnectionApplication, ConnectionGrant } from './connections-contract.js'
import type { AgentSessionHistorySource } from './types.js'
import { dequal } from 'dequal'

export type RoomBindingAuthority = { kind: 'user' | 'device' | 'agent'; id: string }
export type RoomBindingScope = {
  input: 'mentions-and-replies' | 'all-messages'
  /** Immutable prior scopes and dedicated private-chat origins remain readable. */
  publication: 'future-native-user-facing' | 'future-shared-conversation'
}
export type RoomBindingTarget = { executionHostId: string; agentSessionId: string; regionAnchor?: { regionId: string } }
/** Explicit source selection for future input, independent of publication/read scope. Never freezes a per-message turn. */
export type RoomBindingInputTarget = Omit<Extract<import('./agent-prompt-condition.js').AgentDirectedPromptTarget, { kind: 'native-conversation' }>, 'expectedTurnId'>
/** An immutable authorized audience snapshot. A Region is navigation, never an execution route. */
export type RoomBinding = Omit<RoomBindingTarget, 'regionAnchor'> & {
  /** The original intake owner admits input only. This relationship grants no publication or API identity. */
  inputOnly?: true
  /** Confirmed by the original target owner at this revision, never caller-supplied. */
  executionRuntimeId?: string
  /** Optional original presentation; background conversations do not require a Region. */
  regionAnchor?: RoomBindingTarget['regionAnchor']
  bindingId: string
  revision: number
  state: 'active' | 'paused' | 'detached'
  connectionId: string
  application: ConnectionApplication
  externalConversationId: string
  scope: RoomBindingScope
  inputTarget?: RoomBindingInputTarget
  /** Only original native sources are eligible in this scope. No captured or wall-clock substitute. */
  sourceCheckpoints: NativeConversationCheckpoint[]
  /** Frozen original source cuts accepted by this Binding revision, never discovery authorization. */
  sourceFrontier?: ConversationCheckpoint
  /** Dedicated creation owner authorized this new conversation from its native beginning.
   * Mutually exclusive with frozen cuts; ordinary group bind/relink cannot request it. */
  publicationOrigin?: { createOperationId: string }
  /** This owner's direct original publication boundary, unchanged by input-trigger edits. */
  publicationBoundary?: { revision: number }
  authorizedBy: RoomBindingAuthority
}
export function roomPublicationReference(binding: Pick<RoomBinding, 'bindingId' | 'revision' | 'publicationBoundary'>) {
  return { bindingId: binding.bindingId, revision: binding.publicationBoundary?.revision ?? binding.revision }
}
/** Exact immutable publication subjects; input triggers and navigation are independent. */
export function sameRoomPublication(left: Omit<RoomBinding, 'state' | 'authorizedBy' | 'regionAnchor'>, right: Omit<RoomBinding, 'state' | 'authorizedBy' | 'regionAnchor'>): boolean {
  return dequal(roomPublicationReference(left), roomPublicationReference(right)) &&
    left.connectionId === right.connectionId && dequal(left.application, right.application) &&
    left.externalConversationId === right.externalConversationId && left.executionHostId === right.executionHostId &&
    left.executionRuntimeId === right.executionRuntimeId && left.inputOnly === right.inputOnly && left.agentSessionId === right.agentSessionId &&
    left.scope.publication === right.scope.publication && dequal(left.inputTarget, right.inputTarget) &&
    dequal(left.sourceCheckpoints, right.sourceCheckpoints) && dequal(left.sourceFrontier, right.sourceFrontier) &&
    dequal(left.publicationOrigin, right.publicationOrigin)
}
/** Resolve the owner's direct original row; references never form a historical chain. */
export function readRoomPublicationBinding(owner: Pick<RoomBindingReadPort, 'readExact'>, binding: RoomBinding): RoomBinding | null {
  if (binding.inputOnly) return null
  const ref = roomPublicationReference(binding), original = owner.readExact(ref.bindingId, ref.revision)
  return original && !original.publicationBoundary && sameRoomPublication(original, binding) ? original : null
}
/** Original recorded request shape, not permission to dispatch a new group request. */
export type RoomBindingRecordedBindInput = RoomBindingTarget & {
  operationId: string; bindingId: string; connectionId: string; expectedConnectionRevision: number
  externalConversationId: string; scope: RoomBindingScope; expectedSource: AgentSessionHistorySource
  inputTarget?: RoomBindingInputTarget
}
/** Ordinary groups share one complete public conversation across every audience. */
export type RoomBindingBindInput = Omit<RoomBindingRecordedBindInput, 'scope'> & {
  scope: { input: RoomBindingScope['input']; publication: 'future-shared-conversation' }
}
export type RoomBindingRecordedRelinkInput = RoomBindingRecordedBindInput & { expectedRevision: number; retainPublication?: true }
/** An active unchanged full publication relationship retains its cut; changed or paused relationships take a new cut. */
export type RoomBindingRelinkInput = RoomBindingBindInput & Pick<RoomBindingRecordedRelinkInput, 'expectedRevision' | 'retainPublication'>
export type RoomBindingNoticeEvent = 'connected' | 'disconnected' | 'paused' | 'resumed' | 'updated'
export type RoomBindingNotice = { event: RoomBindingNoticeEvent; deliveryOperationId: string }
export type RoomBindingPauseInput = { operationId: string; bindingId: string; expectedRevision: number }
export type RoomBindingGrantInput = {
  operationId: string; bindingId: string; expectedBindingRevision: number
  grantId: string; expectedRevision: number | null
  /** Creating a new local override after restoring inheritance must name the observed interval. */
  expectedInheritanceId?: string
  actor: ConnectionGrant['actor']; capabilities: ConnectionGrant['capabilities']; state: ConnectionGrant['state']
}
export type RoomBindingInheritInput = {
  operationId: string; bindingId: string; expectedBindingRevision: number; actor: ConnectionGrant['actor']
  expectedGrant: { grantId: string; revision: number }
  /** Compare a displayed preview atomically. An explicit unconditional follow has no preview. */
  expectedApplication?: { connectionRevision: number; grant: { grantId: string; revision: number } | null }
}
export type RoomBindingAction = 'bind' | 'pause' | 'resume' | 'detach' | 'relink' | 'grant' | 'inherit'
export type RoomBindingOperation =
  | { operationId: string; action: RoomBindingAction; state: 'preparing' }
  | { operationId: string; action: RoomBindingAction; state: 'refused'; code: string }
  | { operationId: string; action: RoomBindingAction; state: 'applied'; binding: RoomBinding; grant?: ConnectionGrant; inherited?: { actor: ConnectionGrant['actor']; grants: Array<{ grantId: string; revision: number }> }; reused?: boolean; notices?: RoomBindingNotice[] }
export type RoomBindingInspectInput = { bindingId: string; revision?: number; operationId?: never } | { operationId: string; bindingId?: never; revision?: never }
export type RoomBindingMappingDifference = 'connection' | 'audience' | 'target' | 'scope' | 'source' | 'input-target'
/** Current indexed observations, not a replacement for the immutable refusal or permission to retry. */
export type RoomBindingMappingConflict = {
  status: 'checked'
  /** At most the original binding ID, Session mapping and application/audience mapping, deduplicated. */
  current: Array<{
    binding: Pick<RoomBinding, 'bindingId' | 'revision' | 'state' | 'connectionId' | 'application' | 'externalConversationId' | 'executionHostId' | 'agentSessionId'>
    /** A different binding can occupy the exact requested relink mapping without field differences. */
    differences: RoomBindingMappingDifference[]
  }>
}
export type RoomBindingPage = { bindings: RoomBinding[]; bindingsUnconfirmed?: true }
export type RoomBindingInspection = { observationUnconfirmed?: true; binding: RoomBinding | null; current: RoomBinding | null; operation: RoomBindingOperation | null; grants: ConnectionGrant[]; access?: ConnectionMemberAccess[]; accessIssue?: 'application-unconfirmed'; mappingConflict?: RoomBindingMappingConflict;
  /** Its grantees’ replies reach the Agent, but nothing the Agent says is published through it. */
  inputOnly?: true }
export type RoomBindingListInput = { connectionId?: string; executionHostId?: string; agentSessionId?: string }
export type RoomBindingCallContext = { actor: RoomBindingAuthority; assertCurrent?(): void | Promise<void> }
export interface RoomBindingsPort {
  bind(input: RoomBindingBindInput, context: RoomBindingCallContext): Promise<RoomBindingOperation>
  inspect(input: RoomBindingInspectInput, projection?: 'binding'): Promise<RoomBindingInspection>
  list(input: RoomBindingListInput): Promise<RoomBindingPage>
  pause(input: RoomBindingPauseInput, context: RoomBindingCallContext): Promise<RoomBindingOperation>
  resume(input: RoomBindingPauseInput, context: RoomBindingCallContext): Promise<RoomBindingOperation>
  detach(input: RoomBindingPauseInput, context: RoomBindingCallContext): Promise<RoomBindingOperation>
  relink(input: RoomBindingRelinkInput, context: RoomBindingCallContext): Promise<RoomBindingOperation>
  inherit(input: RoomBindingInheritInput, context: RoomBindingCallContext): Promise<RoomBindingOperation>
  grant(input: RoomBindingGrantInput, context: RoomBindingCallContext): Promise<RoomBindingOperation>
}
export type RoomPublicationAuthority = {
  binding: RoomBinding | null
  authorized: boolean
  reason?: 'missing' | 'binding-revised' | 'paused' | 'connection-disabled' | 'publication-not-granted' | 'service-disabled' | 'input-only'
}
/** Synchronous reads can join the original connector database transaction. They never query a Region occupant. */
export interface RoomBindingReadPort {
  effectiveGrant(bindingId: string, revision: number, actor: ConnectionGrant['actor']): ConnectionEffectiveGrant | null
  effectiveGrants(bindingId: string, revision: number): ConnectionEffectiveGrants
  readOperation?(operationId: string): RoomBindingOperation | null
  grants?(bindingId: string, revision: number): ConnectionGrant[]
  readExact(bindingId: string, revision: number): RoomBinding | null
  readCurrent(bindingId: string): RoomBinding | null
  /** The original unique native application/group owner, independent of its receiver alias. */
  findActiveAudience(input: { application: ConnectionApplication; externalConversationId: string }): RoomBinding | null
  listActive(input?: RoomBindingListInput): RoomBinding[]
  publicationAuthority(bindingId: string, revision: number): RoomPublicationAuthority
  readGrant(grantId: string, revision?: number): ConnectionGrant | null
  findGrant(input: { connectionId: string; externalConversationId: string; actor: ConnectionGrant['actor'] }): ConnectionGrant | null
}

export type RoomBindingParamsMap = {
  'connection.bind': RoomBindingBindInput
  'connection.binding.inspect': RoomBindingInspectInput
  'connection.binding.ls': RoomBindingListInput
  'connection.binding.pause': RoomBindingPauseInput
  'connection.binding.resume': RoomBindingPauseInput
  'connection.binding.detach': RoomBindingPauseInput
  'connection.binding.relink': RoomBindingRelinkInput
  'connection.binding.member.inherit': RoomBindingInheritInput
  'connection.grant': RoomBindingGrantInput
}
export type RoomBindingResultMap = {
  'connection.bind': RoomBindingOperation
  'connection.binding.inspect': RoomBindingInspection
  'connection.binding.ls': RoomBindingPage
  'connection.binding.pause': RoomBindingOperation
  'connection.binding.resume': RoomBindingOperation
  'connection.binding.detach': RoomBindingOperation
  'connection.binding.relink': RoomBindingOperation
  'connection.binding.member.inherit': RoomBindingOperation
  'connection.grant': RoomBindingOperation
}
export type RoomBindingMethod = keyof RoomBindingParamsMap
