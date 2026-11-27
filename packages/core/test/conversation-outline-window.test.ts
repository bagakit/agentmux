import { afterEach, expect, it } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { mintObjectId } from '../src/object-id.js'
import { forwardConversationInput, forwardConversationPage, readRoutedConversation } from '../src/conversation-reader.js'
import { consumeConversationWindowPage, parseConversationReadPage, requestRelativeConversationView, type ConversationWindowSnapshot, type ConversationOutlineRow, type ConversationTimelineReadInput } from '../src/conversation.js'
import { nativeHistoryFixture } from './fixtures/native-history-session.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'

const close: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const cleanup of close.splice(0).reverse()) await cleanup() })

it('freezes the exact group range across parent changes and release, rejects cross-session and mixed-tier reuse', async () => {
  const f = await nativeHistoryFixture('claude', '')
  close.push(f.close)
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const write = (id: string, time: number, kind: 'tool_call' | 'assistant_message' = 'tool_call', source: 'native-hook' | 'agentmux' = 'agentmux') =>
    f.store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId, item: { id, agentSessionId: ref.agentSessionId,
      kind, source, status: 'complete', title: id, createdAt: time, updatedAt: time,
      ...(kind === 'tool_call' ? { toolInput: 'exact body ' + id } : { content: 'visible' }) } })
  await write('barrier', 1, 'assistant_message')
  await write('one', 2)
  await write('peer', 3, 'assistant_message', 'native-hook')
  await write('two', 4)
  await write('three', 5)
  const request = { ...ref, processDetails: 'outline' as const, limit: 20 }
  const first = await settledConversationOpening(input => f.client.readAgentConversation(input), request)
  function assemble(page: typeof first, base?: ConversationWindowSnapshot) {
    const result = consumeConversationWindowPage(page, undefined, base)
    if (result.kind !== 'complete') throw new Error('Expected complete bounded page')
    return result.snapshot
  }
  const root = assemble(first), groupRow = (row: ConversationOutlineRow): row is Extract<ConversationOutlineRow, { kind:'group' }> => row.kind === 'group'
  const group = root.outline!.find(groupRow)!.group
  expect(root.units.flatMap(unit => unit.records.map(record => record.reference!.source.recordId))).toEqual(['peer', 'barrier'])
  expect(group).toMatchObject({ count: 3, sources: ['captured'], startedAt: 2, updatedAt: 5, peers: [{ eventId: root.units[0]!.event.id, after: 1 }] })
  const childRead = (cursor: string) => f.client.readAgentConversation({ ...ref, cursor, processDetails: 'deferred', limit: 1 })
  const child = assemble(await childRead(group.read))
  expect(child.units.flatMap(unit => unit.records.map(record => record.reference!.source.recordId))).toEqual(['three'])
  expect(child.window.id).not.toBe(root.window.id)
  await expect(f.client.readAgentConversation({ ...ref, cursor: group.read })).rejects.toThrow()
  await expect(f.client.releaseConversationView({ ...ref, view: group.read })).rejects.toThrow()
  await expect(f.client.readAgentConversation({ ...ref, cursor: group.read, processDetails: 'deferred', agentSessionId: 'another-session' })).rejects.toThrow()
  const malformed = structuredClone(first), unsuitable = malformed.items.find(entry => entry.kind === 'group')!
  if (unsuitable.kind !== 'group') throw new Error('Expected typed process group')
  unsuitable.group.recordCount = 2400
  expect(() => parseConversationReadPage(malformed, request)).toThrow()
  await write('four', 6)
  const changes = await f.client.readConversationChanges({ ...request, checkpoint: root.window.checkpoint, view: requestRelativeConversationView(root.window.view!) })
  expect(changes.items.some(entry => entry.kind === 'base')).toBe(true)
  const next = assemble(changes, root), updated = next.outline!.find(groupRow)!.group
  expect(updated.id).toBe(group.id)
  expect(updated.count).toBe(4)
  expect(updated.revision).not.toBe(group.revision)
  await expect(f.client.readAgentConversation({ ...ref, view: child.window.view!, cursor: updated.read, processDetails: 'deferred', limit: 1 }))
    .rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_INVALID_CURSOR' })
  expect(assemble(await childRead(group.read)).units[0]!.records[0]!.reference!.source.recordId).toBe('three')
  expect(assemble(await childRead(updated.read)).units[0]!.records[0]!.reference!.source.recordId).toBe('four')
  // Select a version from a displaced parent revision, even after a later step arrived.
  const record = { ...ref, source: { kind: 'captured' as const, recordId: 'two' } }
  const lookup = { ...ref, record, view: root.window.view!, processDetails: 'deferred' as const, limit: 1 }
  const locatedPage = await f.client.readAgentConversation(lookup)
  const located = assemble(parseConversationReadPage(structuredClone(locatedPage), lookup))
  expect(located.window.group).toEqual({ id: group.id, revision: group.revision, offset: 1, count: 3 })
  expect(located.window.checkpoint).toEqual(root.window.checkpoint)
  expect(located.coverage).toEqual(root.coverage)
  expect(located.units[0]!.records[0]!.reference).toEqual(record)
  expect(located.units[0]!.records[0]!.original.kind).toBe('deferred')
  const wrong = structuredClone(first)
  const misplaced = wrong.items.find(entry => entry.kind === 'group')
  if (misplaced?.kind !== 'group') throw Error('Expected real peer placement')
  misplaced.group.peers = [{ eventId: root.units[1]!.event.id, after: 1 }]
  expect(() => assemble(parseConversationReadPage(wrong, request))).toThrow()
  await expect(f.client.readAgentConversation({ ...lookup, record: { ...record, source: { ...record.source, recordId: 'four' } } }))
    .rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_RECORD_UNAVAILABLE' })
  await f.client.releaseConversationView({ ...ref, view: located.window.view! })
  expect(assemble(await f.client.readAgentConversation({ ...request, view: next.window.view! })).window).toMatchObject({ id: next.window.id, revision: next.window.revision })
  await f.client.releaseConversationView({ ...ref, view: next.window.view! })
  await expect(childRead(group.read)).rejects.toThrow()
  let cursor = child.window.navigation.older
  const older: string[] = []
  while (cursor && older.length < 4) {
    const slice = assemble(await childRead(cursor))
    expect(slice.window.id).toBe(child.window.id)
    expect(slice.window.checkpoint).toEqual(child.window.checkpoint)
    older.push(...slice.units.flatMap(unit => unit.records.map(record => record.reference!.source.recordId)))
    cursor = slice.window.navigation.older
  }
  expect(older).toEqual(['two','one'])
  expect(cursor).toBeNull()
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})


it('replays every visible peer and unrelated message at the default route budget, then opens the exact fragmented group', async () => {
  const f = await nativeHistoryFixture('claude', '', { agentSessionId: mintObjectId() }); close.push(f.close)
  const store = new AgentMuxMemoryAgentSessionStore()
  await store.compareAndSwap(null, f.session)
  const client = f.createClient(() => new AgentMuxClient({ store })); close.push(() => client.dispose())
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const request = { ...ref, processDetails: 'outline' as const, limit: 100 }
  const write = async (index: number, kind: 'message' | 'step' | 'peer') => {
    const id = mintObjectId()
    await store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId, item: { agentSessionId: ref.agentSessionId, id,
      kind: kind === 'step' ? 'tool_call' : 'assistant_message', status: 'complete', title: 'Original', source: kind === 'peer' ? 'native-hook' : 'agentmux',
      createdAt: index, updatedAt: index, content: 'Original note' } })
    return id
  }
  const message = await write(1, 'message'), step = await write(2, 'step')
  let page = await settledConversationOpening(input => client.readAgentConversation(input), request)
  let received = consumeConversationWindowPage(page)
  if (received.kind !== 'complete') throw Error('The original opening must include the process and the independent message')
  let snapshot = received.snapshot
  for (let batch = 0; batch < 9; batch++) {
    for (let i = 0; i < 100; i++) await write(3 + batch * 100 + i, 'peer')
    const change = { ...request, maxBytes: 4 * 1024 * 1024, view: requestRelativeConversationView(snapshot.window.view!), checkpoint: snapshot.window.checkpoint }
    page = await client.readConversationChanges(change)
    received = consumeConversationWindowPage(page, undefined, snapshot)
    while (received.kind === 'pending') {
      page = await client.readConversationChanges({ ...change, cursor: page.nextCursor! })
      received = consumeConversationWindowPage(page, received.pending, snapshot)
    }
    snapshot = received.snapshot
  }
  const scoped = { ...request, hostId: 'original-host-route' }
  const route = (input: ConversationTimelineReadInput) => {
    const origin = forwardConversationInput(input)
    return readRoutedConversation(input, (maxBytes, replay) => client.readAgentConversation({ ...origin.input, maxBytes, ...(replay ? { cursor: replay } : {}) }), origin.sourceHostId)
  }
  const first = await route({ ...scoped, view: forwardConversationPage(page, scoped).window.view! })
  page = first
  let fragments = 0, rejectedForeign = false
  const check = (value: typeof page) => {
    expect(Buffer.byteLength(JSON.stringify(value))).toBeLessThanOrEqual(65536)
    fragments += value.items.filter(entry => entry.kind === 'fragment' && entry.groupRead).length
  }
  check(page); received = consumeConversationWindowPage(page)
  while (received.kind === 'pending') {
    page = await route({ ...scoped, cursor: page.nextCursor! })
    const pending = received.pending, altered = structuredClone(page)
    const continuation = altered.items.find(entry => entry.kind === 'fragment' && entry.groupRead && entry.itemId === pending.fragment?.itemId)
    if (continuation?.kind === 'fragment') {
      continuation.groupRead = first.window.replay
      expect(() => consumeConversationWindowPage(altered, pending)).toThrow()
      rejectedForeign = true
    }
    check(page); received = consumeConversationWindowPage(page, pending)
  }
  expect(fragments).toBeGreaterThan(1)
  expect(rejectedForeign).toBe(true)
  expect(received.snapshot.window.itemCount).toBe(902)
  expect(received.snapshot.units.at(-1)!.records[0]!.reference!.source.recordId).toBe(message)
  const entry = received.snapshot.outline!.find(row => row.kind === 'group')
  if (entry?.kind !== 'group') throw Error('Missing frozen group after fragmented route replay')
  expect(entry.group.peers).toHaveLength(900)
  const child = consumeConversationWindowPage(await route({ ...scoped, cursor: entry.group.read, processDetails: 'deferred', limit: 1 }))
  expect(child.kind === 'complete' && child.snapshot.units[0]!.records[0]!.reference!.source.recordId).toBe(step)
}, 60_000)
