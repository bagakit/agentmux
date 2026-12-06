import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { jsonl, nativeHistoryFixture } from './fixtures/native-history-session.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'
import { fixtureEpoch } from './helpers/fixture-values.js'
import { NativeJsonlHistoryReader } from '../src/native-jsonl-history-reader.js'
import { normalizeSessionHistoryPage } from '../src/session-history.js'
import { readSessionHistoryTextResource } from '../src/session-history-content.js'
import { sessionHistoryTextForReading } from '../src/session-user-messages.js'
import { projectConversationRecords, consumeConversationWindowPage, parseConversationUnit } from '../src/conversation.js'
import { parseConversationReadPage } from '../src/conversation-changes.js'
import { readCodexSavedSessionHistoryRecord } from '../src/providers/codex-history-reader.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { AgentMuxError } from '../src/errors.js'
import { connectHostedAgentMux } from '../src/hosted-client.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import type { AgentSessionHistoryItem, AgentSessionHistoryCollaboration } from '../src/types.js'

const source = { providerId: 'codex', nativeSessionId: 'original-native-thread' }
const at = fixtureEpoch(2, 3, 4)
const sender = '/root/independent_review', recipient = '/root'
const body = 'Sender: misleading-display-author\n\nThe original collaboration report.'
const envelope = (type = 'MESSAGE', from = sender, to = recipient) => `Message Type: ${type}\nTask name: ${to}\nSender: ${from}\nPayload:\n`
const opaque = { type: 'encrypted_content', encrypted_content: 'original-opaque-payload' }
const report = (id = 'original-agent-message', attribution: Record<string, unknown> = {}) => ({
  type: 'response_item', timestamp: new Date(at).toISOString(), payload: { type: 'agent_message', id,
    author: sender, recipient, content: [{ type: 'input_text', text: body }],
    internal_chat_message_metadata_passthrough: { turn_id: 'original-native-turn' }, ...attribution }
})
const closes: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); vi.restoreAllMocks() })
async function fixture(rows: unknown[] = [report()], historyMode = 'paginated') {
  const f = await nativeHistoryFixture('codex', root => jsonl([
    { type: 'session_meta', payload: { id: source.nativeSessionId, cwd: root, history_mode: historyMode } }, ...rows
  ]), { nativeSessionId: source.nativeSessionId })
  closes.push(f.close)
  return { ...f, ref: { hostId: 'local', agentSessionId: f.session.agentSessionId } }
}
function expected(id = 'original-agent-message'): AgentSessionHistoryItem {
  return { id, kind: 'activity', title: 'agent_message', turnId: 'original-native-turn', startedAt: at,
    collaboration: { kind: 'message', source, sender, recipient },
    contentParts: [{ kind: 'text', text: body, contentEligibility: 'public' }] }
}
const wrappedReport = (id = 'original-agent-message') => report(id, { content: [
  { type: 'input_text', text: envelope() + body }, opaque
] })
const wrappedExpected = (id = 'original-agent-message'): AgentSessionHistoryItem => ({ ...expected(id), contentParts: [
  { kind: 'text', text: envelope() + body, readingRange: { start: envelope().length, end: (envelope() + body).length }, contentEligibility: 'public' },
  { kind: 'text', text: JSON.stringify(opaque), readingRange: { start: 0, end: 0 }, contentEligibility: 'unconfirmed' }
] })
function readText(item: AgentSessionHistoryItem): string[] {
  return item.contentParts.flatMap(part => part.kind === 'text' ? [sessionHistoryTextForReading(part)] : [])
}
function units(page: Parameters<typeof consumeConversationWindowPage>[0]) {
  const value = consumeConversationWindowPage(page)
  expect(value.kind).toBe('complete')
  if (value.kind !== 'complete') throw Error('The bounded fixture must form complete original units')
  return value.snapshot.units
}

// Redacted Codex 0.179 legacy rollout. Keep the recorded carrier, provenance,
// native framing and escaping. Derive the clocks from the test timeline.
// Actor and record IDs are replaced and the report is shortened.
const notification = JSON.parse(await readFile(new URL('./fixtures/codex-subagent-notification.json', import.meta.url), 'utf8'))
const notificationAt = at + 1_000
notification.timestamp = new Date(notificationAt).toISOString()
notification.payload.internal_chat_message_metadata_passthrough.create_time = (notificationAt * 1_000 + 243) / 1_000_000
const originalWire: string = notification.payload.content[0].text
const originalBody = '**结果**\n- 已修复大文本延迟读取后丢失附件引用的问题。'
const originalSender = '00000000-0000-4000-8000-000000000001'
const notificationAttribution = { kind: 'message', source, sender: originalSender }

it('reads the recorded tool notification as a native report without inventing user input or a turn outcome', async () => {
  const f = await fixture([notification], 'legacy')
  const page = await f.client.sessionHistoryPage(f.ref.agentSessionId)
  expect(page.items).toHaveLength(1)
  const item = page.items[0]!
  expect(item).toMatchObject({ id: 'msg_original_notification', kind: 'activity', turnId: 'original-native-turn',
    startedAt: notificationAt, collaboration: notificationAttribution,
    contentParts: [{ kind: 'text', text: originalWire, contentEligibility: 'private' }] })
  expect(item).not.toHaveProperty('turnOutcome')
  expect(readText(item)).toEqual([originalBody])
  const exact = await readCodexSavedSessionHistoryRecord({ source, recordId: item.id, turnId: item.turnId!,
    transcriptPath: f.path, workspacePath: f.root, command: 'unused', args: [], env: {}, signal: new AbortController().signal })
  expect(exact).toEqual(item)
  const accepted = units(await settledConversationOpening(input => f.client.readAgentConversation(input), f.ref))
  expect(accepted).toHaveLength(1)
  expect(accepted[0]!.event).toMatchObject({ role: 'message', author: { kind: 'unknown' } })
  expect(accepted[0]!.records[0]!.original.item).toEqual(item)
  const query = { ...f.ref, source: 'native' as const }
  expect((await f.client.readAgentSessionHistory({ ...query, kind: 'user-message' })).userMessages).toEqual([])
  expect((await f.client.readAgentSessionHistory({ ...query, kind: 'text', query: originalBody })).items).toHaveLength(1)
  expect((await f.client.readAgentSessionHistory({ ...query, kind: 'text', query: 'subagent_notification' })).items).toEqual([])
  expect(await readFile(f.path)).toEqual(f.before.native)
  expect(await f.store.readMetadata(f.ref.agentSessionId)).toEqual(f.session)
  expect(f.controls.every(control => !control.mock.calls.length)).toBe(true)
})

it('reads one recent notification without scanning unrelated earlier history', async () => {
  const open = NativeJsonlHistoryReader.open
  const budget = { bytesRead: 0, startedAt: Date.now() }
  vi.spyOn(NativeJsonlHistoryReader, 'open').mockImplementation(context => open(context, budget))
  const reads: number[] = []
  for (const count of [100, 1000]) {
    const earlier = Array.from({ length: count }, (_, i) => report('earlier-' + i,
      { content: [{ type: 'input_text', text: 'unrelated '.repeat(180) }] }))
    const f = await fixture([...earlier, notification], 'legacy')
    budget.bytesRead = 0
    budget.startedAt = Date.now()
    const page = await f.client.sessionHistoryPage(f.ref.agentSessionId, { limit: 1 })
    expect(page.items).toHaveLength(1)
    expect(readText(page.items[0]!)).toEqual([originalBody])
    expect(budget.bytesRead).toBeGreaterThan(0)
    expect(budget.bytesRead).toBeLessThan(f.before.native.length)
    reads.push(budget.bytesRead)
  }
  expect(reads[1]).toBeLessThanOrEqual(reads[0]! + 1024)
})

it('keeps pasted, mixed and conflicting lookalikes as original speech without granting collaboration identity', async () => {
  const rows = Array.from({ length: 6 }, (_, i) => {
    const row = structuredClone(notification)
    row.payload.id = 'input-' + i
    const meta = row.payload.internal_chat_message_metadata_passthrough
    if (i === 0) delete row.payload.internal_chat_message_metadata_passthrough
    if (i === 1) row.metadata.client_authored = true
    if (i === 2) meta.content_item_kinds = ['user_input']
    if (i === 3) meta.content_item_metadata[0].provenance.namespace = 'other'
    if (i === 4) row.payload.content.push({ type: 'input_text', text: 'another part' })
    if (i === 5) row.payload.role = 'assistant'
    return row
  })
  const f = await fixture(rows, 'legacy')
  const page = await f.client.sessionHistoryPage(f.ref.agentSessionId)
  expect(page.items).toHaveLength(rows.length)
  for (const [index, item] of page.items.entries()) {
    expect(item.kind).toBe(index === 5 ? 'assistant-message' : 'user-message')
    expect(item).not.toHaveProperty('collaboration')
    expect(readText(item)).toEqual(index === 4 ? [originalWire, 'another part'] : [originalWire])
  }
})

it('decodes deferred notification text for reading and literal search without rewriting original copy', async () => {
  const row = structuredClone(notification)
  const ending = 'quoted "你好"\nC:\\source\t💬 </subagent_notification>'
  const body = 'prefix'.repeat(360_000) + ending
  const wire = originalWire.replace(JSON.stringify(originalBody), JSON.stringify(body))
  row.payload.content[0].text = wire
  const f = await fixture([row], 'legacy')
  const [item] = (await f.client.sessionHistoryPage(f.ref.agentSessionId)).items
  expect(item!.collaboration).toEqual(notificationAttribution)
  const part = item!.contentParts[0]!
  if (part.kind !== 'resource') throw Error('Expected a deferred notification')
  const original = await readSessionHistoryTextResource(part, 0, { source, recordId: item!.id, turnId: item!.turnId! },
    request => f.client.sessionHistoryResource(f.ref.agentSessionId, request))
  if (original.kind !== 'text') throw Error('Expected original text')
  expect(original.text).toBe(wire)
  expect(sessionHistoryTextForReading(original)).toBe(body)
  const matches = await f.client.readAgentSessionHistory({ ...f.ref, source: 'native', kind: 'text', query: ending })
  expect(matches.items).toHaveLength(1)
}, 30_000)

it('retains an unknown tool notification as an unattributed report without losing the original', async () => {
  const row = structuredClone(notification)
  const wire = originalWire.replace('"completed"', '"future"')
  row.payload.content[0].text = wire
  const f = await fixture([row], 'legacy')
  const [item] = (await f.client.sessionHistoryPage(f.ref.agentSessionId)).items
  expect(item!.collaboration).toEqual({ kind: 'message', source })
  expect(item!.conversationDiagnostic).toBeDefined()
  expect(readText(item!)).toEqual([wire])
})

it('preserves native message identity, participants, turn and original parts through SDK and exact reads', async () => {
  const f = await fixture([report('first'), report('second', { content: [
    { type: 'input_text', text: body }, { type: 'encrypted_content', encrypted_content: 'original-opaque-payload' }
  ] })])
  const page = await f.client.sessionHistoryPage(f.session.agentSessionId)
  expect(page.items[0]).toEqual(expected('first'))
  expect(page.items[1]).toMatchObject({ ...expected('second'), contentParts: [expected().contentParts[0],
    { kind: 'text', text: JSON.stringify(opaque), readingRange: { start: 0, end: 0 }, contentEligibility: 'unconfirmed' }] })
  const exact = await readCodexSavedSessionHistoryRecord({ source, recordId: 'first', turnId: 'original-native-turn',
    transcriptPath: f.path, workspacePath: f.root, command: 'unused', args: [], env: {}, signal: new AbortController().signal })
  expect(exact).toEqual(page.items[0])
  const reading = projectConversationRecords({ agentSessionId: f.ref.agentSessionId, executionHostId: f.ref.hostId, historyPage: page })
  expect(reading.map(record => [record.rawId, record.role, record.author])).toEqual([
    ['first', 'message', { kind: 'unknown' }], ['second', 'message', { kind: 'unknown' }]
  ])
  expect(await f.bytes()).toEqual(f.before)
  expect(f.controls.every(control => !control.mock.calls.length)).toBe(true)
})

it('projects only the exact leading collaboration envelope while preserving same-part, later-part and opaque originals', async () => {
  const f = await fixture([
    wrappedReport('same-part'),
    report('later-part', { content: [{ type: 'input_text', text: envelope('FINAL_ANSWER') }, { type: 'input_text', text: body }] }),
    report('opaque', { content: [{ type: 'input_text', text: envelope('NEW_TASK') }, opaque] })
  ])
  const page = await f.client.sessionHistoryPage(f.ref.agentSessionId)
  expect(page.items.map(readText)).toEqual([[body, ''], ['', body], ['', '']])
  expect(page.items[0]).toEqual(wrappedExpected('same-part'))
  expect(page.items[1]!.contentParts).toEqual([
    { kind: 'text', text: envelope('FINAL_ANSWER'), readingRange: { start: envelope('FINAL_ANSWER').length, end: envelope('FINAL_ANSWER').length }, contentEligibility: 'public' },
    { kind: 'text', text: body, contentEligibility: 'public' }
  ])
  expect(page.items[2]!.contentParts).toEqual([
    { kind: 'text', text: envelope('NEW_TASK'), readingRange: { start: envelope('NEW_TASK').length, end: envelope('NEW_TASK').length }, contentEligibility: 'public' },
    wrappedExpected().contentParts[1]
  ])
  expect(await f.bytes()).toEqual(f.before)
})

it('keeps mismatched participants, unknown wrappers and unknown content readable without deriving actor facts from text', async () => {
  const unknown = { type: 'future_content', text: 'Original unknown content' }
  const malformedOpaque = { type: 'encrypted_content', encrypted_content: { unknown: 'shape' } }
  const extendedOpaque = { ...opaque, note: 'Original unrecognized metadata' }
  const texts = [envelope('MESSAGE', '/root/another'), envelope('MESSAGE', sender, '/root/another'), envelope('FUTURE'), 'Leading body\n' + envelope()]
    .map(text => text + body)
  const f = await fixture([
    ...texts.map((text, index) => report(`unknown-${index}`, { content: [{ type: 'input_text', text }] })),
    report('unknown-content', { content: [unknown, malformedOpaque, extendedOpaque, { type: 'input_text', text: envelope() + body }] }),
    { type: 'response_item', payload: { type: 'message', id: 'ordinary-message', role: 'assistant', content: [{ type: 'output_text', text: envelope() + body }, opaque] } }
  ])
  const page = await f.client.sessionHistoryPage(f.ref.agentSessionId)
  expect(page.items.map(readText)).toEqual([
    ...texts.map(text => [text]), [JSON.stringify(unknown), JSON.stringify(malformedOpaque), JSON.stringify(extendedOpaque), envelope() + body],
    [envelope() + body, JSON.stringify(opaque)]
  ])
  expect(page.items.slice(0, 5).map(item => item.collaboration)).toEqual(Array.from({ length: 5 }, () => ({ kind: 'message', source, sender, recipient })))
  expect(page.items[5]).not.toHaveProperty('collaboration')
  expect(await f.bytes()).toEqual(f.before)
})

it('retains complete large native text and opaque resources with their reading ranges', async () => {
  const largeBody = 'Original readable report.\n'.repeat(100_000)
  const largeOpaque = { type: 'encrypted_content', encrypted_content: 'opaque-payload-'.repeat(160_000) }
  const f = await fixture([report('large', { content: [{ type: 'input_text', text: envelope() + largeBody }, largeOpaque] })])
  const page = await f.client.sessionHistoryPage(f.ref.agentSessionId)
  expect(page.items).toHaveLength(1)
  expect(page.items[0]!.contentParts.map(part => part.kind)).toEqual(['resource', 'resource'])
  const originals = await Promise.all(page.items[0]!.contentParts.map((part, index) => {
    if (part.kind !== 'resource') throw Error('Large original content must use its bounded source resource')
    return readSessionHistoryTextResource(part, index, { source, recordId: 'large', turnId: 'original-native-turn' },
      request => f.client.sessionHistoryResource(f.ref.agentSessionId, request))
  }))
  expect(originals).toEqual([
    { kind: 'text', text: envelope() + largeBody, readingRange: { start: envelope().length, end: (envelope() + largeBody).length }, contentEligibility: 'public' },
    { kind: 'text', text: JSON.stringify(largeOpaque), readingRange: { start: 0, end: 0 }, contentEligibility: 'unconfirmed' }
  ])
  expect(readText({ ...page.items[0]!, contentParts: originals })).toEqual([largeBody, ''])
  expect(await f.bytes()).toEqual(f.before)
}, 30_000)

it('preserves malformed optional native attribution as original readable content without guessing authors', async () => {
  const bad = { author: { unexpected: 'native actor shape' }, recipient: null }
  const f = await fixture([report('malformed', bad), report('absent', { author: undefined, recipient: undefined })])
  const page = await f.client.sessionHistoryPage(f.ref.agentSessionId)
  expect(page.items[0]).toMatchObject({ id: 'malformed', collaboration: { kind: 'message', source },
    conversationDiagnostic: { code: 'NATIVE_COLLABORATION_ATTRIBUTION_UNCONFIRMED' },
    contentParts: [expected().contentParts[0], { kind: 'text', text: JSON.stringify(bad), contentEligibility: 'unconfirmed' }] })
  expect(page.items[0]!.collaboration).not.toHaveProperty('sender')
  expect(page.items[0]!.collaboration).not.toHaveProperty('recipient')
  expect(page.items[1]).toMatchObject({ collaboration: { kind: 'message', source }, contentParts: expected().contentParts })
  expect(page.items[1]).not.toHaveProperty('conversationDiagnostic')
  const accepted = units(await settledConversationOpening(input => f.client.readAgentConversation(input), f.ref))
  expect(accepted.map(unit => [unit.event.role, unit.event.author])).toEqual([
    ['message', { kind: 'unknown' }], ['message', { kind: 'unknown' }]
  ])
  expect(await readFile(f.path)).toEqual(f.before.native)
})

it('normalizes only exact source-scoped actor facts and keeps optional metadata failures readable', () => {
  const original: AgentSessionHistoryItem = { id: 'typed-native-message', kind: 'activity', contentParts: expected().contentParts }
  for (const attribution of [
    { kind: 'message', source: { ...source, nativeSessionId: 'foreign-thread' }, sender, recipient },
    { kind: 'message', source, sender: { forged: 'actor' }, recipient: '' },
    { kind: 'message', source: { ...source, authority: true }, sender, recipient }
  ]) {
    const normalized = normalizeSessionHistoryPage(source, { source, items: [{ ...original, collaboration: attribution }], nextCursor: null }, 1)
    expect(normalized.items[0]).toEqual({ ...original, collaboration: { kind: 'message', source },
      conversationDiagnostic: { code: 'NATIVE_COLLABORATION_ATTRIBUTION_UNCONFIRMED', message: expect.any(String), original: attribution } })
    expect(normalizeSessionHistoryPage(source, normalized, 1)).toEqual(normalized)
  }
  const exact: AgentSessionHistoryCollaboration = { kind: 'message', source, sender, recipient }
  expect(normalizeSessionHistoryPage(source, { source, items: [{ ...original, collaboration: exact }], nextCursor: null }, 1).items[0])
    .toEqual({ ...original, collaboration: exact })
})

it.each(['codex', 'claude'] as const)('keeps unassociated Stop copies and exact contributions distinct for %s protocol', async providerId => {
  const f = providerId === 'codex' ? await fixture([{ type: 'response_item', payload: { type: 'message', id: 'native-reply', role: 'assistant',
    phase: 'final_answer', content: [{ type: 'output_text', text: body }] } }]) : await (async () => {
    const original = await nativeHistoryFixture('claude', jsonl([{ type: 'assistant', sessionId: 'native-main', uuid: 'native-reply',
      message: { role: 'assistant', content: [{ type: 'text', text: body }] } }]))
    closes.push(original.close)
    return { ...original, ref: { hostId: 'local', agentSessionId: original.session.agentSessionId } }
  })()
  for (const [id, eventName] of [['stop-copy', 'Stop'], ['child-copy', 'SubagentStop']] as const) await f.store.applyTimelineMutation({
    type: 'append', agentSessionId: f.ref.agentSessionId, item: { id, kind: 'assistant_message', status: 'complete', source: 'native-hook',
      title: 'Original response snapshot', agentSessionId: f.ref.agentSessionId, content: body, eventName, createdAt: at, updatedAt: at }
  })
  const before = units(await settledConversationOpening(input => f.client.readAgentConversation(input), f.ref))
  expect(before).toHaveLength(3)
  expect(before.filter(unit => unit.event.role === 'observation')).toHaveLength(2)
  expect(before.flatMap(unit => unit.event.relations).filter(relation => relation.kind === 'same-event')).toEqual([])
  const nativeSource = (await f.client.sessionHistoryPage(f.ref.agentSessionId)).source
  const original = (await f.client.sessionTimeline(f.ref.agentSessionId)).items.find(item => item.id === 'stop-copy')!
  await f.store.applyTimelineMutation({ type: 'upsert', agentSessionId: f.ref.agentSessionId, item: { ...original,
    conversation: { sameEvent: { ...f.ref, source: { kind: 'native', ...nativeSource, recordId: 'native-reply' } } } } })
  const after = units(await settledConversationOpening(input => f.client.readAgentConversation(input), f.ref))
  expect(after).toHaveLength(2)
  const sameEvent = after.find(unit => unit.records.length === 2)!
  expect(sameEvent.event.content.filter(slot => slot.placement === 'body')).toHaveLength(1)
  expect(sameEvent.records.map(record => record.original.item.id).sort()).toEqual(['native-reply', 'stop-copy'])
  expect(after.find(unit => unit.records[0]!.original.item.id === 'child-copy')!.event.role).toBe('observation')
  expect(f.controls.every(control => !control.mock.calls.length)).toBe(true)
})

it('carries collaboration through real RPC, Hosted SDK, compiled CLI and source changes without operating a Run', async () => {
  const f = await fixture([wrappedReport()])
  f.controls[5]!.mockRejectedValue(new AgentMuxError('The original fixture Run has no current Runtime observation.', 'CTXMUX_DISCONNECTED'))
  vi.spyOn(f.client, 'connect').mockRejectedValue(new AgentMuxError('The private fixture has no Runtime; original history remains readable.', 'CTXMUX_DISCONNECTED'))
  vi.spyOn(f.client, 'statusAgent').mockRejectedValue(new AgentMuxError('The private fixture has no current Runtime observation.', 'CTXMUX_DISCONNECTED'))
  vi.spyOn(f.client, 'runtimeDiagnostics').mockRejectedValue(new AgentMuxError('The private fixture has no Runtime diagnostics.', 'CTXMUX_DISCONNECTED'))
  const hostedOwner = new AgentMuxHostedRuntimeService(f.client, f.storePath, () => ({ runtimeId: 'original-runtime', ownerInstanceId: 'original-owner',
    protocolVersion: 2, processId: process.pid, availability: 'connected', ctxmux: null }))
  closes.push(() => hostedOwner.dispose())
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), hostedRuntime: () => hostedOwner,
    coreClients: () => [{ hostId: 'local', client: f.client }], http: { host: '127.0.0.1', port: 0, token: 'private-collaboration-read' } })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'http', url: `http://127.0.0.1:${server.httpAddress!.port}/`, token: 'private-collaboration-read' } })
  closes.push(() => rpc.dispose())
  const hosted = await connectHostedAgentMux({ rpc }); closes.push(() => hosted.dispose())
  expect((await hosted.sessionHistoryPage(f.ref.agentSessionId)).items).toEqual([wrappedExpected()])
  const page = await settledConversationOpening(input => rpc.call('agent.conversation.inspect', input), f.ref)
  const accepted = units(page)
  expect(accepted[0]!.records[0]!.original.item).toEqual(wrappedExpected())
  expect(accepted[0]!.event).toMatchObject({ role: 'message', author: { kind: 'unknown' } })
  const forged = structuredClone(accepted[0]!)
  const raw = forged.records[0]!.original.item as AgentSessionHistoryItem
  raw.collaboration = { kind: 'message', source: { ...source, nativeSessionId: 'another-source' }, sender, recipient }
  expect(() => parseConversationUnit(forged, f.ref, page.scope)).toThrow()
  const env = objectCliEnvironment(f.root)
  const cli = async (command: string[], cursor?: string) => {
    const result = await runCompiledObjectCli(['agent', ...command, '--host', f.ref.hostId, '--session', f.ref.agentSessionId,
      ...(cursor ? ['--cursor', cursor] : [])], env)
    expect(result.code, result.stderr).toBe(0)
    const read = JSON.parse(result.stdout)
    expect(read.ok).toBe(true)
    return read.result
  }
  const history = await cli(['history', '--source', 'native'])
  const inspected = await settledConversationOpening(async input =>
    parseConversationReadPage(await cli(['conversation', 'inspect'], input.cursor), input), f.ref)
  const [unit] = units(inspected)
  for (const item of [history.items[0].item, unit!.records[0]!.original.item]) {
    expect(item).toEqual(wrappedExpected())
    expect(readText(item)).toEqual([body, ''])
  }
  expect(unit!.event).toMatchObject({ role: 'message', author: { kind: 'unknown' } })
  const context = await runCompiledObjectCli(['agent', 'context', '--host', f.ref.hostId, '--session', f.ref.agentSessionId], env)
  expect(context.code, context.stderr).toBe(0)
  expect(JSON.parse(context.stdout).result.native.items).toEqual([wrappedExpected()])
  const checkpoint = await runCompiledObjectCli(['agent', 'conversation', 'checkpoint', '--host', f.ref.hostId, '--session', f.ref.agentSessionId], env)
  expect(checkpoint.code, checkpoint.stderr).toBe(0)
  const observed: unknown[] = [], watch = await hosted.observeConversation(f.ref, event => observed.push(event))
  await appendFile(f.path, jsonl([wrappedReport('appended-native-message'), notification]))
  await vi.waitFor(() => expect(observed).toContainEqual(expect.objectContaining({ kind: 'invalidated', source: { kind: 'native', ...source } })))
  watch.dispose()
  const changed = await runCompiledObjectCli(['agent', 'conversation', 'changes', '--input', '-'], env,
    JSON.stringify({ ...f.ref, checkpoint: JSON.parse(checkpoint.stdout).result.checkpoint }))
  expect(changed.code, changed.stderr).toBe(0)
  const delta = JSON.parse(changed.stdout).result
  expect(delta.items).toHaveLength(2)
  const appended: AgentSessionHistoryItem[] = delta.items.map((entry: typeof delta.items[number]) => {
    expect(entry.item.event).toMatchObject({ role: 'message', author: { kind: 'unknown' } })
    return entry.item.records[0].original.item
  })
  expect(appended).toContainEqual(wrappedExpected('appended-native-message'))
  const observedReport = appended.find(item => item.id === notification.payload.id)!
  expect(observedReport.collaboration).toEqual(notificationAttribution)
  expect(readText(observedReport)).toEqual([originalBody])
  expect(f.controls.slice(0, 5).map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0])
  for (const [runId] of f.controls[5]!.mock.calls) expect(runId).toBe(f.session.run.runId)
  expect(await f.store.readMetadata(f.ref.agentSessionId)).toEqual(f.session)
}, 30_000)
