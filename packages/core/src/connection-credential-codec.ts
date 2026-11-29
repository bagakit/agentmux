import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import type { ConnectionCredentialReference, ConnectionCredentialMethod, ConnectionCredentialParamsMap, ConnectionCredentialResultMap } from './connection-credential-contract.js'
import { parseConnectionOperation } from './connection-record-codec.js'
import { parseConnectionApplication } from './room-binding-codec.js'

export const CONNECTION_CREDENTIAL_RPC_METHODS = { 'connection.credential.discover': 'short', 'connection.credential.enroll': 'long', 'connection.credential.store': 'long', 'connection.credential.identify': 'long', 'connection.credential.inspect': 'long' } as const
export const isConnectionCredentialMethod = (value: unknown): value is ConnectionCredentialMethod => typeof value === 'string' && Object.hasOwn(CONNECTION_CREDENTIAL_RPC_METHODS, value)
const fail = (): never => { throw new AgentMuxError('Credential data does not describe the original private operation. Secret values are not returned.', 'INVALID_CONNECTION_CREDENTIAL_DATA') }
const object = (value: unknown, fields: string[]) => {
  const row = rpcRecord(value, fields, 'INVALID_CONNECTION_CREDENTIAL_DATA')
  if (Object.keys(row).length !== fields.length) fail()
  return row
}
export function connectionCredentialIdentity(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value)) fail()
  return value as string
}
function reference(value: unknown): ConnectionCredentialReference { const row = object(value, ['credentialRef']); return { credentialRef: connectionCredentialIdentity(row.credentialRef) } }
export function parseConnectionCredentialParams<M extends ConnectionCredentialMethod>(method: M, value: unknown): ConnectionCredentialParamsMap[M] {
  if (method === 'connection.credential.discover') {
    object(value, [])
    return {} as ConnectionCredentialParamsMap[M]
  }
  if (method !== 'connection.credential.inspect') {
    const field = method === 'connection.credential.store' ? 'operationId' : 'adapterId'
    const row = object(value, method === 'connection.credential.enroll' ? ['operationId', 'adapterId', 'secret'] : [field, 'secret'])
    if (typeof row.secret !== 'string' || !row.secret.length || new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(new TextEncoder().encode(row.secret)) !== row.secret) fail()
    if (method === 'connection.credential.enroll') return { operationId: connectionCredentialIdentity(row.operationId), adapterId: connectionCredentialIdentity(row.adapterId), secret: row.secret } as ConnectionCredentialParamsMap[M]
    return { [field]: connectionCredentialIdentity(row[field]), secret: row.secret } as ConnectionCredentialParamsMap[M]
  }
  const row = object(value, ['operationId']); return { operationId: connectionCredentialIdentity(row.operationId) } as ConnectionCredentialParamsMap[M]
}
export function parseConnectionCredentialResult<M extends ConnectionCredentialMethod>(method: M, value: unknown): ConnectionCredentialResultMap[M] {
  if (method === 'connection.credential.discover') {
    const row = rpcRecord(value, ['runtimeFence', 'adapters', 'hostIdentities'], 'INVALID_CONNECTION_CREDENTIAL_DATA'), fence = object(row.runtimeFence, ['runtimeId', 'ownerInstanceId'])
    if (!Array.isArray(row.adapters) || new Set(row.adapters).size !== row.adapters.length) return fail()
    if (row.hostIdentities !== undefined && !Array.isArray(row.hostIdentities)) return fail()
    const hostIdentities = row.hostIdentities?.map(item => {
      const entry = object(item, ['adapterId', 'format'])
      return { adapterId: connectionCredentialIdentity(entry.adapterId), format: connectionCredentialIdentity(entry.format) }
    })
    if (hostIdentities && new Set(hostIdentities.map(item => item.adapterId)).size !== hostIdentities.length) return fail()
    return { runtimeFence: { runtimeId: connectionCredentialIdentity(fence.runtimeId), ownerInstanceId: connectionCredentialIdentity(fence.ownerInstanceId) },
      adapters: row.adapters.map(connectionCredentialIdentity), ...(hostIdentities ? { hostIdentities } : {}) } as ConnectionCredentialResultMap[M]
  }
  if (method === 'connection.credential.enroll') {
    const saved = parseConnectionOperation(value)
    if (saved.connection.revision !== 1 || !saved.connection.config.enabled) fail()
    return saved as ConnectionCredentialResultMap[M]
  }
  if (method === 'connection.credential.store') return reference(value) as ConnectionCredentialResultMap[M]
  if (method === 'connection.credential.identify') {
    const row = object(value, ['application', 'name'])
    if (row.name !== null && (typeof row.name !== 'string' || !row.name.trim() || /[\u0000-\u001f\u007f]/u.test(row.name))) fail()
    return { application: parseConnectionApplication(row.application), name: row.name } as ConnectionCredentialResultMap[M]
  }
  const row = object(value, ['receipt']); return { receipt: row.receipt === null ? null : reference(row.receipt) } as ConnectionCredentialResultMap[M]
}
