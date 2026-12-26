import type { ConnectionApplication } from './connections-contract.js'
import type { AgentSessionHistoryResourceReadResult } from './types.js'

export type ConnectionApiJson = null | boolean | number | string | ConnectionApiJson[] | { [key: string]: ConnectionApiJson }
export type ConnectionApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
/** Caller-transmitted bytes, never a path on the executing Host. */
export type ConnectionApiFile = { field: string; name: string; contentType: string; base64: string }
export type ConnectionApiRequest = {
  method: ConnectionApiMethod
  /** Canonical relative native API path. Origin and authentication belong to the adapter. */
  path: string
  query?: Record<string, string | number | boolean>
  body?: ConnectionApiJson
  files?: ConnectionApiFile[]
}
export type ConnectionApiDescription = {
  documentationUrl: string
  requestFormats: Array<'json' | 'multipart'>
  responseFormats: Array<'json' | 'empty'>
  messageImageRead?: true
}
export type ConnectionApiSelector = { moteSpaceId?: string; bindingId: string; bindingRevision: number; connectionId: string; connectionRevision: number }
export type ConnectionApiIdentity = ConnectionApiSelector & {
  adapterId: string; application: ConnectionApplication; label: string
  executionHostId: string; agentSessionId: string; executionRuntimeId?: string
  api: ConnectionApiDescription
} & ({ moteSpaceId: string; externalConversationId?: never } | { moteSpaceId?: never; externalConversationId: string })
export type ConnectionApiResponseBody =
  | { format: 'json'; value: ConnectionApiJson }
  | { format: 'empty' }
  | { format: 'unavailable'; reason: 'unsupported-format' | 'too-large' | 'unreadable' }
/** HTTP response is not a claim that the native business operation succeeded. */
export type ConnectionApiResponse = { status: number; body: ConnectionApiResponseBody; redacted: boolean }
export type ConnectionApiOperation = {
  operationId: string; identity: ConnectionApiIdentity
  /** Digest binds the complete original request, including resource bytes. Bodies are not journaled. */
  request: { method: ConnectionApiMethod; path: string; digest: string }
} & ({ state: 'unknown'; code?: string } | { state: 'responded'; response: ConnectionApiResponse })
export type ConnectionApiRequestInput = { operationId: string; identity: ConnectionApiSelector; request: ConnectionApiRequest }
export type ConnectionApiImageInput = {
  identity: ConnectionApiSelector
  messageId: string
  resourceId: string
  threadId?: string
  maxBytes?: number
}
export type ConnectionApiImageBody =
  | (Extract<AgentSessionHistoryResourceReadResult['result'], { status: 'read' }> & { revision: string })
  | { status: 'unavailable'; phase: 'message' | 'resource'; reason: 'mismatch' | 'native-refusal' | 'unconfirmed' | 'too-large' | 'unsupported-format'; httpStatus?: number; nativeCode?: number }
export type ConnectionApiImageResult = Omit<ConnectionApiImageInput, 'maxBytes'> & { image: ConnectionApiImageBody }
export type ConnectionApiCallContext = {
  actor: { kind: 'agent' | 'user' | 'device'; id: string }
  /** Authenticated original Session on the serving semantic Host, never supplied by the caller payload. */
  session?: { hostId: string; agentSessionId: string }
  signal?: AbortSignal
  assertCurrent?(): void | Promise<void>
}
export type ConnectionApiIdentities = {
  identities: ConnectionApiIdentity[]
  /** A source may be incomplete. Only the identities actually returned are confirmed. */
  bindingsUnconfirmed?: true
  mainUnconfirmed?: true
}
export interface ConnectionApiPort {
  meeting?(input: MeetingInput, context: ConnectionApiCallContext): Promise<MeetingResult>
  identities(input: { agentSessionId: string }, context: ConnectionApiCallContext): Promise<ConnectionApiIdentities>
  request(input: ConnectionApiRequestInput, context: ConnectionApiCallContext): Promise<ConnectionApiOperation>
  inspect(input: { operationId: string }, context: ConnectionApiCallContext): Promise<{ operation: ConnectionApiOperation | null }>
  image(input: ConnectionApiImageInput, context: ConnectionApiCallContext): Promise<ConnectionApiImageResult>
}
export type ConnectionApiParamsMap = {
  'connection.api.meeting': MeetingInput
  'connection.api.identities': { agentSessionId: string }
  'connection.api.request': ConnectionApiRequestInput
  'connection.api.inspect': { operationId: string }
  'connection.api.image': ConnectionApiImageInput
}
export type ConnectionApiResultMap = {
  'connection.api.meeting': MeetingResult
  'connection.api.identities': ConnectionApiIdentities
  'connection.api.request': ConnectionApiOperation
  'connection.api.inspect': { operation: ConnectionApiOperation | null }
  'connection.api.image': ConnectionApiImageResult
}
export type ConnectionApiRpcMethod = keyof ConnectionApiParamsMap

export type MeetingInput = { identity: ConnectionApiSelector } & (
  | ({ action: 'join'; operationId: string } & ({ number: string; link?: never } | { link: string; number?: never }))
  | { action: 'accept'; operationId: string }
  | { action: 'events'; joinOperationId: string; cursor?: string }
  | { action: 'leave'; joinOperationId: string; operationId: string }
)
export type MeetingEvent = { kind:'caption' | 'chat'; text:string; author?:string; id?:string }
export type MeetingPage = { entries: MeetingEvent[]; more:boolean; cursor?:string; ended?:true; partial?:true }
export type MeetingResult = Pick<MeetingInput,'identity'|'action'> & { operationId?:string; joinOperationId?:string } & (
  | { status:'accepted'; meetingId:string }
  | { status:'left'|'no-invite'|'unknown' }
  | { status:'refused'; code:number }
  | { status:'page'; page:MeetingPage }
)
