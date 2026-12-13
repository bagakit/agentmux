import { afterEach, expect, it, vi } from 'vitest'
import { copyFile, mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import { parseMessageFieldPage } from '../src/agent-message-field.js'
import type { AgentMuxMessageFieldRead } from '../src/agent-message-query.js'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function fixture(body: string) {
  const root = await mkdtemp(join(tmpdir(), 'message-field-'))
  roots.push(root)
  const file = join(root, 'messages.sqlite')
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', file)
  const open = () => new AgentMuxClient({ store: new AgentMuxFileAgentSessionStore(join(root, 'sessions.json')) })
  const queue = new DurableAgentMuxMessageQueue(file)
  const append = (id: string, text: string, operationId = 'op-' + id) => queue.append({
    messageId: id, operationId, createdAt: 1,
    sender: { kind: 'agent-session', agentSessionId: 'author' },
    recipient: { kind: 'agent-session', agentSessionId: 'reader' },
    threadId: 'thread', correlationId: id, replyTo: null, workspaceId: null,
    senderSessionId: 'author', senderRunId: 'rs', recipientSessionId: 'reader', recipientRunId: 'rr', body: text
  }, { deliveryMode: 'reference' })
  await queue.readByMessageId('one')
  await copyFile(file, file + '.before')
  await append('one', body)
  return { open, append, client: open(), file }
}

it.each([32, 256])('encodes a %i KiB original once and only converts delivered fragment bytes to base64', async kib => {
  const body = '原💬\n'.repeat(kib * 128)
  const { client, append } = await fixture(body)
  const expected = Buffer.from(JSON.stringify(body)), maxBytes = 8192
  const encoded: Buffer[] = []
  let cursor: string | null = null, loads = 0, serializations = 0, inputBytes = 0, largest = 0, cursors = 0
  const parse = JSON.parse, stringify = JSON.stringify, toString = Buffer.prototype.toString
  const read = async (input: AgentMuxMessageFieldRead) => {
    const load = vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
      if (typeof text === 'string' && Buffer.byteLength(text) >= expected.length) loads++
      return parse(text, reviver)
    })
    const serialize = vi.spyOn(JSON, 'stringify').mockImplementation((value, replacer, space) => {
      if (value === body) serializations++
      return stringify(value, replacer, space)
    })
    const base64 = vi.spyOn(Buffer.prototype, 'toString').mockImplementation(function (this: Buffer, encoding, start, end) {
      if (encoding === 'base64url') cursors++
      if (encoding === 'base64') {
        const length = Number(end ?? this.length) - Number(start ?? 0)
        inputBytes += length
        largest = Math.max(largest, length)
      }
      return toString.call(this, encoding, start, end)
    })
    try { return await client.readMessage(input) }
    finally { base64.mockRestore(); serialize.mockRestore(); load.mockRestore() }
  }
  do {
    const input: AgentMuxMessageFieldRead = { ...(encoded.length % 2 ? { operationId: 'op-one' } : { messageId: 'one' }),
      field: 'body', maxBytes, ...(cursor ? { cursor } : {}) }
    const page = parseMessageFieldPage(await read(input), input)
    expect(page.envelope.sender).toMatchObject({ agentSessionId: 'author' })
    if (page.entry.kind !== 'fragment') throw Error('expected fragments')
    encoded.push(Buffer.from(page.entry.dataBase64, 'base64'))
    cursor = page.nextCursor
    if (encoded.length === 1) {
      if (page.envelope.sender.kind === 'agent-session') Reflect.set(page.envelope.sender, 'agentSessionId', 'mutated')
      await append('unrelated', 'small')
      const parallel = await read({ messageId: 'one', field: 'body', maxBytes })
      expect(parallel?.nextCursor).toEqual(cursor)
    }
  } while (cursor)
  expect(encoded.length).toBeGreaterThan(2)
  expect(Buffer.concat(encoded).equals(expected)).toBe(true)
  expect({ loads, serializations, inputBytes }).toEqual({ loads: 1, serializations: 1, inputBytes: expected.length + encoded[0]!.length })
  expect(largest).toBeLessThan(maxBytes)
  expect(cursors).toBeLessThanOrEqual(encoded.length)
})

it('rechecks the caller on warm reads and resumes the same cursor after reopening without a cache', async () => {
  const { open, client, append } = await fixture('a'.repeat(32 * 1024))
  const input = { field: 'body' as const, messageId: 'one', maxBytes: 4096 }
  const first = (await client.readMessage(input))!
  expect(first.nextCursor).toBeTruthy()
  const next = { ...input, cursor: first.nextCursor! }
  const denied = vi.spyOn(client, 'authorizeRetainedAgentCaller').mockRejectedValue(new Error('revoked'))
  await expect(client.readMessage({ ...next, caller: { agentSessionId: 'reader', capability: 'expired' } })).rejects.toThrow('revoked')
  expect(denied).toHaveBeenCalledOnce()
  const request = { ...next, caller: { agentSessionId: 'reader', capability: 'original' } }
  const pending = client.readMessage(request)
  request.caller.agentSessionId = 'another'
  request.caller.capability = 'replacement'
  await expect(pending).rejects.toThrow('revoked')
  expect(denied).toHaveBeenLastCalledWith('original', 'reader')
  await append('other', 'a'.repeat(32 * 1024))
  await expect(client.readMessage({ ...next, messageId: 'other' })).rejects.toMatchObject({ code: 'INVALID_MESSAGE_FIELD_CURSOR' })
  await expect(client.readMessage({ ...next, field: 'channelQuote' })).rejects.toMatchObject({ code: 'INVALID_MESSAGE_FIELD_CURSOR' })
  const page = await client.readMessage(next)
  expect(page?.entry.kind).toBe('fragment')
  expect(await open().readMessage(next)).toEqual(page)
  const foreign = await fixture('a'.repeat(32 * 1024))
  await expect(foreign.client.readMessage(next)).rejects.toMatchObject({ code: 'INVALID_MESSAGE_FIELD_CURSOR' })
})

it('drops a warm continuation after restoring a fork of the same journal incarnation', async () => {
  const { client, append, file } = await fixture('a'.repeat(12_000))
  const input = { field: 'body' as const, messageId: 'one', maxBytes: 4096 }
  const first = (await client.readMessage(input))!
  expect(first.nextCursor).toBeTruthy()
  await rename(file + '.before', file)
  await append('one', 'b'.repeat(12_000))
  await expect(client.readMessage({ ...input, cursor: first.nextCursor! })).rejects.toMatchObject({ code: 'INVALID_MESSAGE_FIELD_CURSOR' })
})

it('reopens evicted continuations and releases completed windows', async () => {
  const body = 'b'.repeat(16_000)
  const { client, append } = await fixture(body)
  const input = { field: 'body' as const, messageId: 'one', maxBytes: 4096 }
  const first = (await client.readMessage(input))!
  const next = { ...input, cursor: first.nextCursor!, maxBytes: 48_000 }
  for (let i = 0; i < 8; i++) {
    const messageId = 'extra-' + i
    await append(messageId, body)
    expect((await client.readMessage({ ...input, messageId }))?.nextCursor).toBeTruthy()
  }
  const stringify = JSON.stringify
  let loads = 0
  const calls = vi.spyOn(JSON, 'stringify').mockImplementation((value, replacer, space) => {
    if (value === body) loads++
    return stringify(value, replacer, space)
  })
  try {
    const end = await client.readMessage(next)
    expect(end?.nextCursor).toBeNull()
    expect(loads).toBe(1)
    expect(await client.readMessage(next)).toEqual(end)
    expect(loads).toBe(2)
  } finally { calls.mockRestore() }
})

it('keeps a legal long operation id readable when a plaintext selector would overflow the cursor', async () => {
  const { client, append } = await fixture('small')
  const id = 'x'.repeat(100_000)
  await append('short-mid', 'c'.repeat(600_000), 'op-' + id)
  const input = { operationId: 'op-' + id, field: 'body' as const, maxBytes: 512_000 }
  const first = parseMessageFieldPage(await client.readMessage(input), input)
  expect(first.nextCursor).toBeTruthy()
  const next = { ...input, cursor: first.nextCursor! }
  expect(parseMessageFieldPage(await client.readMessage(next), next).entry.kind).toBe('fragment')
})
