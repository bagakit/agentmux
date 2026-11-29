import type { AgentMuxRpcCallContext } from './public-rpc-service.js'
import type { ConnectionApplication } from './connections-contract.js'

export type ConnectionCredentialReference = { credentialRef: string }
/** Transient protected transport input; never part of configuration, activity or diagnosis. */
export type ConnectionCredentialStoreInput = { operationId: string; secret: string }
export type ConnectionCredentialIdentifyInput = { adapterId: string; secret: string }
export type ConnectionCredentialIdentity = { application: ConnectionApplication; name: string | null }
export type ConnectionTokenEnrollment = ConnectionCredentialIdentifyInput & { operationId: string }
export type ConnectionTokenEnrollmentContext = Omit<import('./connection-enrollment-contract.js').ConnectionEnrollmentCallContext, 'actor'> & {
  actor: { kind: 'agent'; hostId: string; id: string } | { kind: 'user' | 'device'; id: string }
}
export type ConnectionCredentialParamsMap = {
  'connection.credential.discover': Record<string, never>
  'connection.credential.enroll': ConnectionTokenEnrollment
  'connection.credential.store': ConnectionCredentialStoreInput
  'connection.credential.identify': ConnectionCredentialIdentifyInput
  'connection.credential.inspect': { operationId: string }
}
/** Adapter-owned descriptor format for original user/device enrollment with a Host identity. */
export type ConnectionHostIdentityFormat = { adapterId: string; format: string }
export type ConnectionCredentialResultMap = {
  'connection.credential.discover': { runtimeFence: import('./hosted-client-contract.js').AgentMuxRuntimeFence; adapters: string[]; hostIdentities?: ConnectionHostIdentityFormat[] }
  'connection.credential.enroll': import('./connections-contract.js').ConnectionOperation
  'connection.credential.store': ConnectionCredentialReference
  'connection.credential.identify': ConnectionCredentialIdentity
  'connection.credential.inspect': { receipt: ConnectionCredentialReference | null }
}
export type ConnectionCredentialMethod = keyof ConnectionCredentialParamsMap
/** The executing Host lends its original private SQLite owner; reads return references alone. */
export interface ConnectionCredentialPort {
  store(input: ConnectionCredentialStoreInput, context: AgentMuxRpcCallContext): Promise<ConnectionCredentialReference>
  inspect(input: { operationId: string }, context: AgentMuxRpcCallContext): Promise<{ receipt: ConnectionCredentialReference | null }>
}
