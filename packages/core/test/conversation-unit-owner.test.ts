import { afterEach, expect, it, vi } from 'vitest'
import { nativeHistoryFixture, jsonl } from './fixtures/native-history-session.js'
import { consumeConversationWindowPage, conversationWindowSnapshotBytes, parseConversationReadPageForWindow, parseConversationUnitsForPage } from '../src/conversation.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'
import * as stream from '../src/conversation-stream.js'

const closes: Array<() => Promise<unknown>> = []
afterEach(async () => { try { for (const close of closes.splice(0).reverse()) await close() } finally { vi.restoreAllMocks() } })

it('accounts for every UTF-8 JSON occurrence without serializing owned units or outline groups again', async () => {
  const f = await nativeHistoryFixture('claude', '')
  closes.push(f.close)
  const agentSessionId = f.session.agentSessionId
  const input = { hostId: 'local', agentSessionId, processDetails: 'outline' as const }
  for (const kind of ['assistant_message', 'tool_call', 'tool_call'] as const) {
    const time = kind === 'assistant_message' ? 1 : 2
    await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
      id: crypto.randomUUID(), agentSessionId, kind, source: 'agentmux', status: 'complete', title: '工具 🪜', createdAt: time, updatedAt: time,
      ...(kind === 'tool_call' ? { toolInput: 'tool' } : { content: '正文🧪\n"\\'.repeat(300) })
    } })
  }
  const page = await settledConversationOpening(request => f.client.readAgentConversation(request), input)
  const result = consumeConversationWindowPage(page)
  if (result.kind !== 'complete') throw Error('Expected original outline')
  const frame = result.snapshot
  expect(frame.units).toHaveLength(1)
  expect(frame.outline?.map(row => row.kind)).toEqual(['group', 'unit'])
  const expected = Buffer.byteLength(JSON.stringify(frame))
  const encoded = vi.spyOn(TextEncoder.prototype, 'encode')
  expect(conversationWindowSnapshotBytes(frame)).toBe(expected)
  const measured = encoded.mock.calls.reduce((total, [text]) => total + Buffer.byteLength(text!), 0)
  expect(measured).toBe(Buffer.byteLength(JSON.stringify({ ...frame, units: [], outline: [] })))
  encoded.mockRestore()
  const copy = structuredClone(frame)
  expect(conversationWindowSnapshotBytes(copy)).toBe(expected)
  copy.units[0]!.event.id += '🧪'
  expect(conversationWindowSnapshotBytes(copy)).toBe(expected + 8)
})

it('reuses only exact immutable page items and independently validates copied, raw and foreign units', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'original', sessionId: 'native-main', message: { role: 'user', content: 'Original contribution' } }]))
  closes.push(f.close)
  const input = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const page = parseConversationReadPageForWindow(await f.client.readAgentConversation(input), input)
  const consumed = consumeConversationWindowPage(page)
  if (consumed.kind !== 'complete') throw Error('Expected a complete original window')
  const units = consumed.snapshot.units
  expect(units.length).toBeGreaterThan(0)
  const digest = vi.spyOn(stream, 'conversationRevision')
  expect(parseConversationUnitsForPage(units, page)[0]).toBe(units[0])
  expect(digest).not.toHaveBeenCalled()
  for (const [values, context] of [
    [structuredClone(units), page], [units, structuredClone(page)],
    [units, parseConversationReadPageForWindow(structuredClone(page), input)]
  ] as const) {
    digest.mockClear()
    const parsed = parseConversationUnitsForPage(values, context)
    expect(parsed).toEqual(units); expect(parsed[0]).not.toBe(values[0])
    expect(digest, 'Only exact items of this original owned page reuse content validation').toHaveBeenCalled()
  }
  const malformed = structuredClone(units)
  malformed[0]!.event.revision = 'a'.repeat(64)
  expect(() => parseConversationUnitsForPage(malformed, page)).toThrowError(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  const foreign = structuredClone(page); foreign.agentSessionId = 'another-session'
  expect(() => parseConversationUnitsForPage(units, foreign)).toThrowError(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  expect(f.controls.every(control => control.mock.calls.length === 0)).toBe(true)
})
