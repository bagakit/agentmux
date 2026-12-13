import { createHash } from 'node:crypto'
import { MESSAGE_FIELD_CURSOR_LIMIT } from './agent-message-field.js'
import { AgentMuxError } from './errors.js'
import type { AgentMuxMessageEnvelope } from './agent-message-envelope.js'
import type { AgentMuxMessageFieldRead, AgentMuxMessageFieldPage } from './agent-message-query.js'

type Header = AgentMuxMessageFieldPage['envelope']
type Original = { queueId: string; incarnation: string; sequence: number }
type Field = { header: string; bytes: Buffer; sha256: string; identity: string }
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')

function encode(envelope: AgentMuxMessageEnvelope, field: AgentMuxMessageFieldRead['field']): Field {
  const { body, channelQuote, channelProfile: _profile, ...rest } = envelope
  const header = JSON.stringify(rest)
  const bytes = Buffer.from(JSON.stringify(field === 'body' ? body : channelQuote ?? null))
  return { header, bytes, sha256: digest(bytes), identity: digest(header) }
}

/** Only a continuation hint. The queue must locate the immutable row and
 * reauthorize each read, including a hit. No public page aliases the cache.
 * Bound abandoned reads per queue and release completed ones. */
export class MessageFieldWindow {
  private readonly entries = new Map<string, Field>()
  private retained = 0

  get(key: string): Field | undefined { return this.entries.get(key) }

  clear(): void {
    this.entries.clear()
    this.retained = 0
  }

  private remove(key: string): void {
    const old = this.entries.get(key)
    if (!old) return
    this.entries.delete(key)
    this.retained -= old.bytes.length + 2 * (old.header.length + key.length)
  }

  read(key: string | undefined, value: Field | AgentMuxMessageEnvelope, input: AgentMuxMessageFieldRead, original: Original): AgentMuxMessageFieldPage {
    const field = 'bytes' in value ? value : encode(value, input.field)
    const page = project(field, input, original)
    if (key !== undefined) {
      this.remove(key)
      if (page.nextCursor !== null) {
        const size = field.bytes.length + 2 * (field.header.length + key.length)
        const limit = 64 * 1024 * 1024
        if (size <= limit) {
          while (this.entries.size >= 8 || this.retained + size > limit) this.remove(this.entries.keys().next().value!)
          this.entries.set(key, field)
          this.retained += size
        }
      }
    }
    return page
  }
}

function project(field: Field, input: AgentMuxMessageFieldRead, original: Original): AgentMuxMessageFieldPage {
  const { bytes, identity, sha256 } = field
  const envelope: Header = JSON.parse(field.header)
  const { queueId, incarnation, sequence } = original
  const full = { queueId, incarnation, identity, messageId: envelope.messageId, operationId: envelope.operationId, sequence, field: input.field, sha256 }
  // The envelope digest already binds both selectors. Omit the redundant
  // plaintext only if it can make a later continuation unreadable. Keep
  // accepting a pre-existing full cursor near the size boundary.
  const source = Math.ceil(Buffer.byteLength(JSON.stringify({ ...full, offset: bytes.length })) * 4 / 3) > MESSAGE_FIELD_CURSOR_LIMIT
    ? { queueId, incarnation, identity, sequence, field: input.field, sha256 } : full
  let offset = 0
  if (input.cursor) {
    try {
      const cursor = JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8'))
      const { offset: saved, ...scope } = cursor
      const expected = Object.hasOwn(scope, 'messageId') ? full : source
      if (JSON.stringify(scope) !== JSON.stringify(expected) || !Number.isSafeInteger(saved) || saved < 1 || saved >= bytes.length) throw Error('changed cursor')
      offset = saved
    } catch { throw new AgentMuxError('Keep this original MID, field, Host and continuation together. The retained message is unchanged.', 'INVALID_MESSAGE_FIELD_CURSOR') }
  }
  const base = { field: input.field, sequence, envelope, budgetBytes: input.maxBytes ?? 16 * 1024 }
  const budget = base.budgetBytes - 1024
  if (!offset && bytes.length <= budget) {
    const entry = { kind: 'item' as const, item: JSON.parse(bytes.toString('utf8')) }
    const page = { ...base, entry, nextCursor: null }
    if (Buffer.byteLength(JSON.stringify(page)) <= budget) return page
  }
  // Base64 uses exactly four JSON-safe ASCII bytes per three input bytes.
  // Test the final page separately: dropping the cursor makes it cheaper.
  const entry = { kind: 'fragment' as const, itemId: JSON.stringify([envelope.messageId, input.field]),
    encoding: 'json-utf8-base64' as const, sha256, offsetBytes: offset, totalBytes: bytes.length, dataBase64: '' }
  const remaining = bytes.length - offset
  const fixed = Buffer.byteLength(JSON.stringify({ ...base, entry, nextCursor: null }))
  // The fixed overhead includes the four bytes of null. A cursor uses two
  // quotes plus its unescaped base64url characters instead.
  const capacity = (extra: number) => Math.floor((budget - fixed - extra) / 4) * 3
  const next = (length: number) => Buffer.from(JSON.stringify({ ...source, offset: offset + length })).toString('base64url')
  let length = remaining, nextCursor: string | null = null
  if (remaining > capacity(0)) {
    // Only the decimal width of the end offset can change the cursor cost.
    const prefixBytes = Buffer.byteLength(JSON.stringify({ ...source, offset: 0 })) - 1
    let low = 0, high = Math.min(remaining - 1, capacity(0))
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      const cursorBytes = Math.ceil((prefixBytes + String(offset + middle).length) * 4 / 3)
      if (middle <= capacity(cursorBytes - 2)) low = middle
      else high = middle - 1
    }
    if (!low) throw new AgentMuxError('The original field identity cannot fit this read budget. Increase maxBytes; the original message remains readable.', 'MESSAGE_FIELD_READ_BUDGET')
    length = low
    nextCursor = next(length)
  }
  entry.dataBase64 = bytes.toString('base64', offset, offset + length)
  return { ...base, entry, nextCursor }
}
