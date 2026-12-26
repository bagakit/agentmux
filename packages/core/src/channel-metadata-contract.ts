import type { ChannelActorProfile, ChannelActorProfileObservation, ChannelProfileReason } from './channel-profile.js'
import type { ConnectionActor, ConnectionApplication } from './connections-contract.js'
import type { ConnectionEnrollmentCallContext } from './connection-enrollment-contract.js'

export type ChannelMetadataSubject = { kind: 'actor'; actor: ConnectionActor } | { kind: 'conversation'; externalConversationId: string }
export type ChannelConversationProfileObservation = {
  application: ConnectionApplication; externalConversationId: string
  state: 'observed' | 'unknown' | 'unavailable'; profile: ChannelActorProfile | null
  checkedAt: number; freshness: 'current' | 'stale' | 'unknown'; reason?: ChannelProfileReason
}
export type ChannelMetadataEntry = { subject: ChannelMetadataSubject; observation: ChannelActorProfileObservation | ChannelConversationProfileObservation; cacheRevision: string | null }
// Only the exact management read can request these local facts. They are never grants or message fields.
export type ChannelProfileOrigin = { kind: 'incoming-message' | 'incoming-action' | 'member-list' | 'on-demand' | 'refresh'; at: number; externalConversationId?: string }
export type ChannelProfileTrace = {
  first?: ChannelProfileOrigin
  latest: ChannelProfileOrigin
  name?: ChannelProfileOrigin
  avatar?: ChannelProfileOrigin
}
type ChannelMetadataTarget = { connectionId: string; subject: ChannelMetadataSubject }
export type ChannelMetadataGetInput = ChannelMetadataTarget & { includeSource?: true }
export type ChannelMetadataInput = ChannelMetadataTarget & { expectedConnectionRevision: number }
export type ChannelMetadataRefreshInput = ChannelMetadataInput & { mode?: 'on-demand' }
// Retained evidence on this connection, independent of grants and the success of a profile read.
export type ChannelMemberActivity = 'message' | 'action' | 'lookup' | 'unknown'
export type ChannelMetadataListInput = { connectionId: string; includeActivity?: true } & { kind: ChannelMetadataSubject['kind']; limit?: number; cursor?: string }
export type ChannelMetadataClearInput = ChannelMetadataInput & { expectedCacheRevision: string | null }
export type ChannelMetadataResult = { connectionId: string; connectionRevision: number; application: ConnectionApplication; entry: ChannelMetadataEntry }
export type ChannelMetadataGetResult = ChannelMetadataResult & { source?: ChannelProfileTrace | null }
export type ChannelMetadataListResult = Omit<ChannelMetadataResult, 'entry'> & { entries: (ChannelMetadataEntry & { activity?: ChannelMemberActivity })[]; next: string | null }
export type ChannelMetadataChange = { connectionId: string; application: ConnectionApplication; subject: ChannelMetadataSubject }
export interface ChannelMetadataPort {
  /** Host-local change hints for its authenticated person/device; snapshots remain the exact get/list owner. */
  watch(changed: (change: ChannelMetadataChange) => void, ended: (error?: unknown) => void, context?: ConnectionEnrollmentCallContext): Promise<{ dispose(): void }>
  get(input: ChannelMetadataGetInput, context?: ConnectionEnrollmentCallContext): Promise<ChannelMetadataGetResult>
  list(input: ChannelMetadataListInput, context?: ConnectionEnrollmentCallContext): Promise<ChannelMetadataListResult>
  refresh(input: ChannelMetadataRefreshInput, context?: ConnectionEnrollmentCallContext): Promise<ChannelMetadataResult>
  clear(input: ChannelMetadataClearInput, context?: ConnectionEnrollmentCallContext): Promise<ChannelMetadataResult & { cleared: boolean }>
}
export type ChannelMetadataParamsMap = {
  'connection.metadata.watch': Record<string, never>
  'connection.metadata.get': ChannelMetadataGetInput
  'connection.metadata.ls': ChannelMetadataListInput
  'connection.metadata.refresh': ChannelMetadataRefreshInput
  'connection.metadata.clear': ChannelMetadataClearInput
}
export type ChannelMetadataResultMap = {
  'connection.metadata.watch': Record<string, never>
  'connection.metadata.get': ChannelMetadataGetResult
  'connection.metadata.ls': ChannelMetadataListResult
  'connection.metadata.refresh': ChannelMetadataResult
  'connection.metadata.clear': ChannelMetadataResult & { cleared: boolean }
}
export type ChannelMetadataMethod = keyof ChannelMetadataParamsMap
