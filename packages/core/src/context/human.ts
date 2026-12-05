import { AgentMuxError } from '../errors.js'
import { rpcRecord } from '../rpc-data.js'

/** User-account channels have no bot binding, raw credentials or caller-selected API path. */
export type ContextSource = { adapterId: string; accountId: string; channelId: string }
const kinds = ['text', 'post', 'image', 'file', 'audio', 'video', 'card', 'other'] as const
export type ContextSignal = {
  id: string; kind: typeof kinds[number]; senderId: string; at: number; text: string
  parentId?: string; threadId?: string; mentions?: string[]; resources?: string[]
}
export type UserContextChannel = {
  adapterId: string
  /** Verify the original user credential without accessing a conversation. Return only the platform account ID. */
  account(signal?: AbortSignal): Promise<string>
  /** Build a durable first-page cursor, or reopen the same unfinished window without its page token. No I/O. */
  openWindow?(source: ContextSource, cursor: string | null): string
  /** Check the subscription after authentication, immediately before reading the channel. */
  collect(source: ContextSource, cursor: string | null, assertCurrent: () => Promise<void>, signal?: AbortSignal): Promise<{ events: ContextSignal[]; cursor: string; more: boolean }>
  /** Authenticate the source account first. Await assertCurrent exactly once just before the external write.
   * Rejection prohibits the write. Never retry after admission. Verify the destination, sender and receipt. */
  send(source: ContextSource, input: { operationId: string; text: string }, assertCurrent: () => Promise<void>, signal?: AbortSignal): Promise<{ messageId: string }>
}

export type Code = 'CONTROL_PROTOCOL_ERROR' | 'INVALID_CONTROL_REQUEST'
export const protocol = 'CONTROL_PROTOCOL_ERROR'
export function invalid(code: Code = protocol): never { throw new AgentMuxError('Expected exact User Context identities, bounds and receipt.', code) }
export function id(v: unknown, code: Code = protocol): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 4096 || /[\0-\x1f\x7f]/u.test(v)) invalid(code)
  return v
}
export function integer(v: unknown, code: Code = protocol, min = 0): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) invalid(code)
  return v
}
export function parseContextSource(value: unknown, code: Code = protocol): ContextSource {
  const p = rpcRecord(value, ['adapterId','accountId','channelId'], code)
  return { adapterId: id(p.adapterId, code), accountId: id(p.accountId, code), channelId: id(p.channelId, code) }
}
export const sameSource = (a: ContextSource, b: ContextSource) => a.adapterId === b.adapterId && a.channelId === b.channelId && a.accountId === b.accountId
export function parseContextSignal(value: unknown): ContextSignal {
  const p = rpcRecord(value, ['id','kind','senderId','at','text','parentId','threadId','mentions','resources'], protocol)
  if (!kinds.includes(p.kind as ContextSignal['kind']) || typeof p.text !== 'string' || p.text.length > 65536) invalid()
  id(p.id); id(p.senderId); integer(p.at)
  for (const field of ['parentId','threadId']) if (field in p) id(p[field])
  for (const list of [p.mentions,p.resources]) if (list !== undefined) {
    if (!Array.isArray(list) || list.length > 256) invalid()
    for (const item of list) id(item)
  }
  if (JSON.stringify(p).length > 131072) invalid()
  return p as ContextSignal
}
