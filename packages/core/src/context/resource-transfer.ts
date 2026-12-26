import { rpcRecord } from '../rpc-data.js'
import { id, integer, invalid, protocol, type Code } from './human.js'
import { checkResource } from './message-content.js'

/** A bound on one encoded RPC's decoded payload, never on the original file. */
export const CONTEXT_RESOURCE_CHUNK_LIMIT = 256 * 1024
export type ResourcePull = { id?: string; offset: number; cancel?: true }
export type ResourceReceipt = { id: string; offset: number; done: boolean; pending?: true; cancelled?: true }

export function checkPull(value: unknown, code: Code) {
  const p = rpcRecord(value, ['id','offset','cancel'], code)
  integer(p.offset, code)
  if ('id' in p) id(p.id, code)
  else if (p.offset !== 0 || 'cancel' in p) invalid(code)
  if ('cancel' in p && p.cancel !== true) invalid(code)
}

export function checkChunk(p: Record<string, unknown>, request: ResourcePull) {
  const t = rpcRecord(p.transfer, ['id','offset','done','pending','cancelled'], protocol)
  id(t.id)
  if (request.id !== undefined && request.id !== t.id || request.offset !== t.offset ||
      typeof t.done !== 'boolean' || p.mimeType !== 'application/octet-stream' ||
      'pending' in t && (t.pending !== true || t.done) ||
      'cancelled' in t && (t.cancelled !== true || !t.done) || t.cancelled !== request.cancel) invalid()
  if (t.done || t.pending) {
    if (p.base64 !== '' || t.done && !t.cancelled && request.offset === 0) invalid()
    return
  }
  checkResource(p.mimeType, p.base64, CONTEXT_RESOURCE_CHUNK_LIMIT)
}
