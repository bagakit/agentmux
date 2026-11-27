import { afterEach, expect, it } from 'vitest'
import { consumeConversationWindowPage, parseConversationReadPage, requestRelativeConversationView, type ConversationWindowSnapshot, type ConversationOutlineRow } from '../src/conversation.js'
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
