import { afterEach, expect, it, vi } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { consumeConversationWindowPage, projectConversationStream, projectConversationTimeline, conversationRecordId,
  type ConversationWindowAssembly, type ConversationStreamInput } from '../src/conversation.js'
import type { AgentConversationReadPage } from '../src/conversation-changes.js'
import type { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'
import * as sourceAdapter from '../src/conversation-timeline.js'
import { nativeHistoryFixture, jsonl } from './fixtures/native-history-session.js'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'

const sid = 'stream-session', hostId = 'original-host'
const source = { providerId: 'claude', nativeSessionId: 'original-native' }
const target = { hostId, agentSessionId: sid, source: { kind: 'native' as const, ...source, recordId: 'native-input' } }
function originals(related = false) {
  return projectConversationTimeline({ agentSessionId: sid, executionHostId: hostId,
    historyPage: { agentSessionId: sid, source, nextCursor: null, items: [
      { id: 'native-input', kind: 'user-message', contentParts: [{ kind: 'text', text: 'Repeatable input' }] }
    ] }, timeline: { agentSessionId: sid, revision: 1, items: [
      { id: 'submitted-input', agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete', title: 'Input',
        content: 'Repeatable input', authorHuman: true, createdAt: fixtureEpoch(0, 0, 1), updatedAt: fixtureEpoch(0, 0, 1),
        ...(related ? { conversation: { sameEvent: target } } : {}) }
    ] } })
}
function accepted(value = originals()): ConversationStreamInput {
  return { agentSessionId: sid, reference: value.reference, records: value.records, scope: value.scope,
    coverage: value.coverage, nativeSource: source }
}
const closes: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); vi.restoreAllMocks() })

it('retains accepted source objects and writer versions without serializing the original body again', () => {
  const input = accepted()
  const originals = input.records.map(record => record.original.item)
  for (const item of originals) Object.defineProperty(item, 'toJSON', { value() { throw Error('Original writer version must be reused') } })
  const result = projectConversationStream(input)
  expect(result.events).toHaveLength(2)
  expect(result.records).toEqual(input.records)
  result.records.forEach((record, index) => {
    expect(record).toBe(input.records[index]); expect(record.original.item).toBe(originals[index])
    expect(record.revision).toBe(input.records[index]!.revision)
    expect(record.order).toBe(input.records[index]!.order)
  })
  expect(result.events.map(event => [event.reference?.source.kind, event.author.kind])).toEqual([['captured', 'human'], ['native', 'unknown']])
})

it.each([1, 48])('appends a reply without re-encoding %i unchanged native invocation memberships', count => {
  const timeline = projectConversationTimeline({ agentSessionId: sid, executionHostId: hostId,
    historyPage: { agentSessionId: sid, source, nextCursor: null, items: Array.from({ length: count }, (_, i) => ({
      id: 'step-' + i, kind: 'activity', contentParts: [{ kind: 'tool-result', callId: 'call-' + i, output: 'result' }],
      conversation: { nativeInvocationScope: { source, subject: 'main', scope: { kind: 'session' } } }
    })) } })
  const input = accepted(timeline)
  const retained = new Map(timeline.events.map((event, i) => [event.id, { event, records: [timeline.records[i]!] }]))
  expect(timeline.events.flatMap(event => event.relations)).toHaveLength(count)
  const tail = originals().records.find(record => record.original.kind === 'native')!
  const next = { ...input, records: [...input.records, tail] }
  const encode = vi.spyOn(JSON, 'stringify')
  const appended = projectConversationStream(next, retained)
  const repeated = encode.mock.calls.filter(([value]) => (Array.isArray(value) ? value[0] : value)?.kind === 'invocation-member').length
  encode.mockRestore()
  expect(appended).toEqual(projectConversationStream(next))
  expect(appended.events.filter(event => retained.get(event.id)?.event === event)).toHaveLength(count)
  expect(repeated).toBe(0)
})

it('coalesces only an exact late relation while retaining both original contributions', () => {
  const first = projectConversationStream(accepted()), next = projectConversationStream(accepted(originals(true)))
  expect(first.events).toHaveLength(2); expect(next.events).toHaveLength(1)
  expect(next.records).toHaveLength(2)
  expect(next.events[0]!.id).toBe(conversationRecordId(target))
  expect(next.events[0]!.author).toEqual({ kind: 'human' })
  expect(next.events[0]!.content.map(part => part.placement)).toEqual(['body', 'detail'])
  const submitted = first.records.find(record => record.original.kind === 'captured')!
  expect(next.events[0]!.coalesces).toEqual([{ fromEventIds: [submitted.id],
    relation: { kind: 'same-event', from: submitted.reference, to: target } }])
  expect(next.events[0]!.revision).not.toBe(first.events[0]!.revision)
  expect(next.order.crossSource).toBe('partial')
})

it('recomputes an event version when a notice gains a confirmed origin without replacing its original', () => {
  const key = { kind: 'prompt' as const, agentSessionId: sid, expectedRun: { runId: 'original-run' }, submissionId: 'notification' }
  const input = accepted(projectConversationTimeline({ agentSessionId: sid, executionHostId: hostId, historyPage: {
    agentSessionId: sid, source, nextCursor: null, items: [{ id: 'native-input', kind: 'user-message', turnId: 'original-turn',
      contentParts: [{ kind: 'text', text: 'Original notification' }], conversation: {
        adoptedInput: { key, purpose: 'a2a-notification' }, nativeInput: { source, semanticItemId: 'native-input',
          turnId: 'original-turn', clientCorrelation: 'amux-input-v1.notification' }
      } }]
  } }))
  const original = input.records[0]!, before = projectConversationStream(input).events[0]!
  const retained = new Map([[before.id, { event: before, records: [original] }]])
  expect(projectConversationStream(input, retained).events[0]).toBe(before)
  const origin = { hostId, agentSessionId: sid, source: { kind: 'captured' as const, recordId: 'captured-origin' } }
  const next = projectConversationStream({ ...input, noticeOrigins: new Map([[original.id, origin]]) }, retained)
  expect(next.records[0]).toBe(original)
  expect(next.events[0]!.revision).not.toBe(before.revision)
  expect(next.events[0]!.relations).toContainEqual({ kind: 'same-event', from: origin, to: original.reference })
})

it('lets a newly confirmed relationship take precedence over the retained event order', () => {
  const firstNative = { id: 'native-first', kind: 'user-message' as const, startedAt: fixtureEpoch(0, 0, 300), contentParts: [{ kind: 'text' as const, text: 'First original' }] }
  const secondNative = { ...firstNative, id: 'native-second', startedAt: fixtureEpoch(0, 0, 400) }
  const captured = { id: 'captured-after', agentSessionId: sid, kind: 'user_message' as const, source: 'user' as const,
    status: 'complete' as const, title: 'Captured original', content: 'Captured original', createdAt: fixtureEpoch(0, 0, 200), updatedAt: fixtureEpoch(0, 0, 200) }
  const projection = (items: readonly typeof captured[]) => accepted(projectConversationTimeline({ agentSessionId: sid, executionHostId: hostId,
    historyPage: { agentSessionId: sid, source, nextCursor: null, items: [firstNative, secondNative] },
    timeline: { agentSessionId: sid, revision: 1, items } }))
  const retained = projectConversationStream(projection([captured]))
  expect(retained.events.map(event => event.reference?.source.recordId)).toEqual(['captured-after', 'native-first', 'native-second'])
  const adopted = { ...captured, id: 'captured-adoption', conversation: { sameEvent: { ...target, source: { ...target.source, recordId: firstNative.id } } } }
  const between = { ...captured, id: 'captured-between' }
  const next = projectConversationStream({ ...projection([adopted, between, captured]), previousEventOrder: retained.events.map(event => event.id) })
  expect(next.events.map(event => event.reference?.source.recordId)).toEqual(['native-first', 'captured-between', 'captured-after', 'native-second'])
  expect(next.records).toHaveLength(5)
  expect(next.events[0]!.recordIds).toHaveLength(2)
})

it('keeps a foreign Host contribution independent and exposes the original namespace conflict', () => {
  const input = accepted(originals(true)), captured = input.records.find(record => record.original.kind === 'captured')!
  const foreign = { ...captured, reference: { ...captured.reference!, hostId: 'another-host' } }
  const native = input.records.find(record => record.original.kind === 'native')!
  const result = projectConversationStream({ ...input, records: [native, foreign] })
  expect(result.reference).toBeNull()
  expect(result.events).toHaveLength(2)
  expect(result.records.find(record => record.reference?.hostId === 'another-host')).toBe(foreign)
  expect(result.events.flatMap(event => event.diagnostics ?? []).map(diagnostic => diagnostic.code)).toContain('CONVERSATION_SOURCE_HOST_CONFLICT')
  expect(result.events.map(event => event.coalesces)).toEqual([undefined, undefined])
})

it('reads and advances a real Core conversation without converting accepted records back into source pages', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'original-input', sessionId: 'native-main',
    message: { role: 'user', content: 'Original native input' } }]))
  closes.push(f.close)
  const adapter = vi.spyOn(sourceAdapter, 'projectConversationTimeline')
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const first = await f.client.readAgentConversation(ref)
  expect(first.items.length).toBeGreaterThan(0)
  const next = await f.client.readConversationChanges({ ...ref, checkpoint: first.window.checkpoint, view: first.window.view! })
  expect(next.window.id).toBe(first.window.id)
  expect(next.items).toEqual(first.items)
  expect(adapter).not.toHaveBeenCalled()
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('late saved input projection retains journal order, raw capture positions and the accepted native turn across SDK and Unix reads', async () => {
  const f = await nativeHistoryFixture('claude', ''); closes.push(f.close)
  const agentSessionId = f.session.agentSessionId, ref = { hostId: 'local', agentSessionId }
  const queue = Reflect.get(f.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const text = 'Separate originals with the same body'
  const save = (submissionId: string) => queue.savePromptInput({
    key: { kind: 'prompt', agentSessionId, expectedRun: f.session.run, submissionId },
    admissionIntent: { kind: 'manual-actor', expectedRun: f.session.run }, execution: 'immediate',
    environment: { providerId: 'claude', executorId: 'claude' }, source: { kind: 'prompt', authorHuman: true, prompt: text },
  })
  const first = await save('first'), second = await save('second')
  expect(second!.sequence).toBeGreaterThan(first!.sequence)
  const recent = second!.recordedAt + fixtureEpoch(20)
  const native = (id: string, at: number, type: 'user' | 'assistant') => ({ type, uuid: id, sessionId: 'native-main',
    timestamp: new Date(at).toISOString(), message: { role: type, content: text } })
  await writeFile(f.path, jsonl([native('native-user', recent, 'user'), native('native-reply', recent + 3, 'assistant')]))
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: { id: 'hook', agentSessionId, kind: 'assistant_message',
    source: 'native-hook', status: 'complete', title: 'Hook observation', content: text, createdAt: recent + 1, updatedAt: recent + 1 } })
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: { id: 'legacy-input', agentSessionId, kind: 'user_message',
    source: 'user', status: 'complete', title: 'Earlier capture without journal membership', content: text,
    createdAt: recent + 2, updatedAt: recent + 2 } })

  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  const oldestFirst = (page: AgentConversationReadPage) => {
    expect(page.window.complete).toBe(true)
    return page.items.flatMap(entry => entry.kind === 'item' ? [entry.item.event.reference!.source.recordId] : []).reverse()
  }
  const committed = { ...ref, inputProjection: 'committed' as const }
  const before = await settledConversationOpening(request => rpc.call('agent.conversation.inspect', request), committed)
  const originalTurn = ['native-user', 'hook', 'legacy-input', 'native-reply']
  expect(oldestFirst(before)).toEqual(originalTurn)
  const recovered = await settledConversationOpening(request => f.client.readAgentConversation(request), ref)
  const expected = ['prompt:first', 'prompt:second', ...originalTurn]
  expect(oldestFirst(recovered)).toEqual(expected)
  const changed = await rpc.call('agent.conversation.changes', { ...committed, view: before.window.view!, checkpoint: before.window.checkpoint })
  expect(changed.window.id).toBe(before.window.id)
  expect(oldestFirst(changed)).toEqual(expected)
  const raw = await f.store.readCapturedHistory(agentSessionId)
  expect(raw.records.map(row => [row.item?.id, row.firstSequence])).toEqual([['prompt:second', 4], ['prompt:first', 3], ['legacy-input', 2], ['hook', 1]])
  expect(changed.window.checkpoint.frontier.cuts.find(cut => cut.kind === 'captured')).toMatchObject({ sequence: 4 })
  const records = changed.items.flatMap(entry => entry.kind === 'item' ? entry.item.records : [])
  const saved = records.find(row => row.reference?.source.recordId === 'prompt:first')!
  expect(saved.original).toMatchObject({ kind: 'captured', item: { content: text, inputOrigin: { sequence: first!.sequence } } })
  const exact = await rpc.call('agent.conversation.inspect', { ...ref, record: saved.reference! })
  expect(exact.items).toContainEqual(expect.objectContaining({ item: expect.objectContaining({ records: [saved] }) }))
  const search = await rpc.call('app.search', { ...ref, mode: 'history', kind: 'user-message', query: text, source: 'captured' })
  const matches = search.hits.flatMap(hit => hit.kind === 'history' ? hit.page.userMessages ?? [] : [])
  expect(matches.map(message => message.rawId)).toEqual(['prompt:second', 'prompt:first', 'legacy-input'])
  expect(matches[2]!.author).toEqual({ kind: 'unknown' })
  expect(matches[2]!.inputRef).toBeUndefined()

  let cursor: string | undefined, pending: ConversationWindowAssembly | undefined, lastIds: string[] = []
  for (let i = 0; i < 50; i++) {
    const page = await rpc.call('agent.conversation.inspect', { ...ref, limit: 1, ...(cursor ? { cursor } : {}) })
    const result = consumeConversationWindowPage(page, pending)
    if (result.kind === 'pending') { pending = result.pending; cursor = page.nextCursor!; continue }
    pending = undefined
    lastIds = result.snapshot.units.map(unit => unit.event.reference!.source.recordId).reverse()
    cursor = result.snapshot.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')?.continuation
      ?? result.snapshot.window.navigation.older ?? undefined
    if (!cursor) break
  }
  expect(cursor).toBeUndefined()
  expect(lastIds).toEqual(expected)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('late saved input projection keeps separate journal incarnations and stable captured-only overlap under backward clocks', () => {
  const capture = (id: string, at: number) => ({ id, agentSessionId: sid, kind: 'user_message' as const, source: 'user' as const,
    status: 'complete' as const, title: id, content: 'same', createdAt: at, updatedAt: at })
  const journal = (id: string, at: number, incarnation: string, sequence: number) => ({ ...capture(id, at),
    authorHuman: true, publicContent: 'confirmed' as const,
    inputRef: { kind: 'prompt' as const, agentSessionId: sid, expectedRun: { runId: 'original-run' }, submissionId: id },
    inputOrigin: { queueId: 'original-queue', incarnation, sequence },
    inputSubmission: { status: 'waiting' as const, observation: 'owned' as const } })
  const projection = (items: ReturnType<typeof capture>[]) => projectConversationTimeline({
    agentSessionId: sid, executionHostId: hostId, timeline: { agentSessionId: sid, revision: items.length, items } })
  const ids = (timeline: ReturnType<typeof projection>) => timeline.events.map(event => event.reference!.source.recordId)
  const observation = capture('observation', 20), first = journal('first-born', 30, 'a', 6)
  const second = journal('second-born', 10, 'a', 7), independent = journal('independent', 15, 'b', 1)
  const before = projection([observation, first])
  expect(ids(before)).toEqual(['observation', 'first-born'])
  const after = projection([observation, second, independent, first])
  expect(ids(after)).toEqual(['first-born', 'second-born', 'independent', 'observation'])
  expect(after.records.map(record => record.original.item.id)).toEqual(['observation', 'second-born', 'independent', 'first-born'])
  expect(after.order.crossSource).toBe('partial')
  const stable = projectConversationStream({ ...after, previousEventOrder: before.events.map(event => event.id) })
  expect(ids(stable)).toEqual(['independent', 'observation', 'first-born', 'second-born'])
})
