import { afterEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { nativeHistoryFixture, jsonl } from './fixtures/native-history-session'
import { createPublicationConversationPort } from '../../connectors/src/core-conversation-port'
import { forwardConversationPage, readRoutedConversation } from '../src/conversation-reader'
import { parseRoutedConversationPage, parseConversationReadPageForWindow, consumeConversationWindowPage,
  type AgentConversationReadPage, type ConversationTimelineReadInput } from '../src/conversation-changes'
import * as stream from '../src/conversation-stream'
import { AgentMuxRpcService } from '../src/public-rpc-service'
import { AgentMuxControlServer } from '../src/public-rpc-server'
import { connectAgentMuxRpc } from '../src/public-rpc-client'
import { settledConversationOpening } from './helpers/settled-conversation-opening'

const closes: Array<() => Promise<unknown>> = []
afterEach(async () => { try { for (const close of closes.splice(0).reverse()) await close() } finally { vi.restoreAllMocks() } })
async function fixture(body = 'Original routed contribution') {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'original-record', sessionId: 'native-main', message: { role: 'user', content: body } }]))
  closes.push(f.close)
  return { ...f, input: { hostId: 'local', agentSessionId: f.session.agentSessionId } }
}

function routedEncodings(hostId: string) {
  const stringify = vi.spyOn(JSON, 'stringify')
  return () => {
    const count = stringify.mock.calls.filter(([value]) => value?.hostId === hostId && value.window && Array.isArray(value.items)).length
    stringify.mockClear()
    expect(count).toBeGreaterThan(0)
    expect(count, 'One budget measurement and one route validation are sufficient for a fitting page').toBeLessThanOrEqual(2)
  }
}

function expectOriginalContribution(page: AgentConversationReadPage) {
  expect(page.items).toMatchObject([{ kind: 'item', item: { records: [
    { original: { kind: 'native', item: { id: 'original-record' } } }
  ] } }])
}

it('the original Client and publication port retain complete items through inspect and changes routes', async () => {
  const f = await fixture(), signal = new AbortController().signal
  const reference = { ...f.input, hostId: 'selected-route' }
  const port = createPublicationConversationPort(() => [{ hostId: reference.hostId, client: f.client }])
  const digest = vi.spyOn(stream, 'conversationRevision')
  let sourcePage: AgentConversationReadPage | undefined
  const inspect = f.client.readAgentConversation.bind(f.client), changes = f.client.readConversationChanges.bind(f.client)
  vi.spyOn(f.client, 'readAgentConversation').mockImplementation(async (...args) => {
    sourcePage = await inspect(...args); digest.mockClear(); return sourcePage
  })
  vi.spyOn(f.client, 'readConversationChanges').mockImplementation(async (...args) => {
    const page = await changes(...args); sourcePage = page; digest.mockClear(); return page
  })
  const checkpoint = await port.checkpoint({ ...reference, nativePosition: 'beginning' }, signal)
  const checkEncodings = routedEncodings(reference.hostId)
  const checkRoute = (page: AgentConversationReadPage) => {
    checkEncodings()
    expect(page).toMatchObject({ hostId: 'selected-route', sourceHostId: 'local', window: { checkpoint: { hostId: 'selected-route', frontier: { hostId: 'local' } } } })
    expect(page.items, 'Route envelopes must not copy original immutable content').toBe(sourcePage!.items)
    expect(consumeConversationWindowPage(page).kind).toBe('complete')
    expect(digest, 'The real publication consumer must not rehash the original Reader response').not.toHaveBeenCalled()
    expect(Object.isFrozen(page.items)).toBe(true)
    return page
  }
  // The first inspect may only carry an opening receipt. Check every envelope, including its continuation.
  const opened = await settledConversationOpening(async input => checkRoute(await port.inspect(input, signal)), reference)
  expectOriginalContribution(opened)
  expectOriginalContribution(checkRoute(await port.changes({ ...reference, checkpoint: checkpoint.checkpoint }, signal)))
  expect(f.controls.every(control => control.mock.calls.length === 0)).toBe(true)
})

it('the original Reader keeps public local and source aliases without a redundant Client copy', async () => {
  const f = await fixture()
  await f.store.compareAndSwap(f.session, { ...f.session, hostId: 'original-source' })
  for (const hostId of ['local', 'original-source']) {
    const input = { ...f.input, hostId }, page = await f.client.readAgentConversation(input)
    expect(page).toMatchObject({ hostId, sourceHostId: 'original-source', window: { checkpoint: { hostId, frontier: { hostId: 'original-source' } } } })
    const checkpoint = await f.client.conversationCheckpoint({ ...input, nativePosition: 'beginning' })
    const changes = await f.client.readConversationChanges({ ...input, checkpoint: checkpoint.checkpoint })
    expect(changes).toMatchObject({ hostId, sourceHostId: 'original-source', checkpoint: { hostId }, window: { checkpoint: { hostId } } })
    const digest = vi.spyOn(stream, 'conversationRevision')
    expect(parseConversationReadPageForWindow(page, input)).toBe(page)
    expect(digest).not.toHaveBeenCalled(); digest.mockRestore()
  }
})

it('the public RPC service retains validated inspect and changes items without rehashing', async () => {
  const f = await fixture(), reference = { ...f.input, hostId: 'selected-route' }
  const service = new AgentMuxRpcService({ coreClients: () => [{ hostId: reference.hostId, client: f.client }] })
  closes.push(() => service.dispose())
  const checkpoint = (await f.client.conversationCheckpoint({ ...f.input, nativePosition: 'beginning' })).checkpoint
  const digest = vi.spyOn(stream, 'conversationRevision')
  let original: AgentConversationReadPage | undefined
  const inspect = f.client.readAgentConversation.bind(f.client), changes = f.client.readConversationChanges.bind(f.client)
  vi.spyOn(f.client, 'readAgentConversation').mockImplementation(async (...args) => {
    original = await inspect(...args); digest.mockClear(); return original
  })
  vi.spyOn(f.client, 'readConversationChanges').mockImplementation(async (...args) => {
    const page = await changes(...args); original = page; digest.mockClear(); return page
  })
  const checkEncodings = routedEncodings(reference.hostId)
  const checkRoute = (page: AgentConversationReadPage) => {
    checkEncodings()
    expect(page).toMatchObject({ hostId: reference.hostId, sourceHostId: 'local', window: { complete: true } })
    expect(digest, 'The public service must reuse the original validated content').not.toHaveBeenCalled()
    expect(page.items).toBe(original!.items)
    expect(consumeConversationWindowPage(page).kind).toBe('complete')
    return page
  }
  const opened = await settledConversationOpening(async input => checkRoute(await service.call('agent.conversation.inspect', input)), reference)
  expectOriginalContribution(opened)
  const changesInput = { ...reference, checkpoint: { ...checkpoint, hostId: reference.hostId } }
  expectOriginalContribution(checkRoute(await service.call('agent.conversation.changes', changesInput)))
})

it('route reuse keeps source, scope, shape and raw accessor validation at the original parser boundary', async () => {
  const f = await fixture(), original = await settledConversationOpening(request => f.client.readAgentConversation(request), f.input)
  expectOriginalContribution(original)
  const input = { ...f.input, hostId: 'selected-route' }, routed = forwardConversationPage(original, input)
  const sourceChanged = { ...routed, sourceHostId: 'foreign-source', window: { ...routed.window,
    checkpoint: { ...routed.window.checkpoint, sourceHostId: 'foreign-source', frontier: { ...routed.window.checkpoint.frontier, hostId: 'foreign-source' } } } }
  expect(() => parseRoutedConversationPage(original, sourceChanged, input), 'A changed envelope cannot borrow the original source content proof').toThrow()
  const scopeChanged = { ...routed, scope: { sources: [] }, coverage: [], window: { ...routed.window,
    checkpoint: { ...routed.window.checkpoint, frontier: { ...routed.window.checkpoint.frontier, scope: { sources: [] }, cuts: [] } } } }
  expect(() => parseRoutedConversationPage(original, scopeChanged, input), 'An empty accepted scope cannot borrow the original native contribution').toThrow()
  const accessor = { ...routed }, getter = vi.fn(() => routed.items)
  Object.defineProperty(accessor, 'items', { enumerable: true, get: getter })
  expect(() => parseRoutedConversationPage(original, accessor, input)).toThrow()
  expect(getter).not.toHaveBeenCalled()
  expect(() => parseRoutedConversationPage(original, routed, { ...input, processDetails: 'deferred' })).toThrow()
  expect(() => parseRoutedConversationPage(original, routed, { ...input, checkpoint: routed.window.checkpoint })).toThrow()
  const raw = structuredClone(original), digest = vi.spyOn(stream, 'conversationRevision')
  const accepted = parseRoutedConversationPage(raw, forwardConversationPage(raw, input), input)
  expect(accepted.items).not.toBe(raw.items); expect(digest).toHaveBeenCalled()
})

it('route expansion reduces the original source budget before accepting its envelope', async () => {
  const f = await fixture('Original larger routed contribution '.repeat(1100))
  const input: ConversationTimelineReadInput = { ...f.input, hostId: 'selected-route', limit: 1, maxBytes: 16_384 }
  const budgets: number[] = [], pages: AgentConversationReadPage[] = []
  const page = await settledConversationOpening(query => {
    // Count budget retries within the request that delivers the fragment.
    budgets.length = 0; pages.length = 0
    return readRoutedConversation(query, async request => {
      budgets.push(request.maxBytes!)
      const source = await f.client.readAgentConversation(request)
      pages.push(source); return source
    }, view => f.client.releaseConversationView({ ...f.input, view }))
  }, input)
  expect(budgets.length, 'The fixture must exercise real route-envelope expansion').toBeGreaterThan(1)
  expect(budgets[1]).toBeLessThan(budgets[0]!)
  expect(page.items).toBe(pages.at(-1)!.items)
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(input.maxBytes!)
  expect(page.items[0]?.kind).toBe('fragment')
  expect(parseConversationReadPageForWindow(page, input)).toBe(page)
})

it('replays a scoped group location in its exact new child and releases only unreturned group views', async () => {
  const f = await fixture(), recordId = 'original-tool'
  // A legal route and a large step header exercise both outcomes of a real budget replay.
  const input = { ...f.input, hostId: 'selected-route-'.repeat(160) }
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: input.agentSessionId, item: {
    id: recordId, agentSessionId: input.agentSessionId, kind: 'tool_call', status: 'complete', source: 'native-hook',
    title: 'Read the original tool. '.repeat(300), toolName: 'read', toolOutput: 'Original tool output', createdAt: 100, updatedAt: 100
  } })
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'r.sock'), coreClients: () => [{ hostId: input.hostId, client: f.client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  const inspect = (request: ConversationTimelineReadInput) => rpc.call('agent.conversation.inspect', request)
  const root = await settledConversationOpening(inspect, { ...input, processDetails: 'outline' })
  const group = root.items.find(item => item.kind === 'group')
  if (group?.kind !== 'group') throw Error('The original parent must expose a group')
  const open = { ...input, cursor: group.group.read, processDetails: 'deferred' as const, limit: 1 }
  const target = { ...f.input, source: { kind: 'captured' as const, recordId } }
  const locate = { ...input, view: root.window.view!, record: target, processDetails: open.processDetails, limit: 1 }
  const sourceRead = f.client.readAgentConversation.bind(f.client)
  const sources: { input: ConversationTimelineReadInput; page: AgentConversationReadPage }[] = []
  vi.spyOn(f.client, 'readAgentConversation').mockImplementation(async (request, options) => {
    const page = await sourceRead(request, options)
    sources.push({ input: request, page }); return page
  })
  const release = vi.spyOn(f.client, 'releaseConversationView')
  const kept = await inspect(open)
  const routedSize = Buffer.byteLength(JSON.stringify(kept))
  const smallBudget = 8 * 1024
  expect(routedSize - smallBudget).toBeGreaterThan(1000)

  for (const call of [inspect, (request: ConversationTimelineReadInput) =>
    createPublicationConversationPort(() => [{ hostId: input.hostId, client: f.client }]).inspect(request, new AbortController().signal)]) {
    for (const request of [open, locate]) {
      sources.length = 0; release.mockClear()
      await expect(call({ ...request, maxBytes: smallBudget })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_BUDGET' })
      expect(sources.length, 'The source returned a real new child before route budget refusal').toBeGreaterThanOrEqual(1)
      const unreturned = sources[0]!.page.window
      expect(unreturned.id).not.toBe(kept.window.id)
      expect(release).toHaveBeenCalledTimes(1)
      await expect(sourceRead({ ...f.input, cursor: unreturned.replay, processDetails: 'deferred', limit: 1 })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
    }
  }

  sources.length = 0; release.mockClear()
  const located = await inspect({ ...locate, maxBytes: routedSize - 256 })
  expect(sources.length, 'A successful location must replay its original source result at a smaller budget').toBeGreaterThan(1)
  expect(sources[1]!.input).toMatchObject({ cursor: sources[0]!.page.window.replay })
  expect(sources[1]!.input.view).toBeUndefined(); expect(sources[1]!.input.record).toBeUndefined()
  expect(sources.map(({ page }) => page.window.id)).toEqual(sources.map(() => located.window.id))
  expect(located.window.group).toMatchObject({ id: group.group.id, revision: group.group.revision, offset: 0 })
  let page = located, assembled = consumeConversationWindowPage(page)
  while (assembled.kind === 'pending') {
    page = await inspect({ ...open, cursor: page.nextCursor!, maxBytes: located.budgetBytes })
    expect(page.window.id).toBe(located.window.id)
    assembled = consumeConversationWindowPage(page, assembled.pending)
  }
  expect(assembled.snapshot.units.flatMap(unit => unit.records.map(record => record.reference))).toEqual([target])

  await expect(inspect({ ...open, cursor: kept.window.replay, maxBytes: smallBudget })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_BUDGET' })
  await expect(inspect({ ...open, agentSessionId: 'another-session' })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
  expect(release).not.toHaveBeenCalled()
  expect((await inspect({ ...input, view: root.window.view!, processDetails: 'outline' })).window.id).toBe(root.window.id)
  expect((await inspect({ ...open, cursor: kept.window.replay })).window.id).toBe(kept.window.id)
})

it('an empty original page retains its exact request envelope and no invented content', async () => {
  const f = await nativeHistoryFixture('claude', '')
  closes.push(f.close)
  const input = { hostId: 'local', agentSessionId: f.session.agentSessionId }, page = await f.client.readAgentConversation(input)
  expect(page.items).toEqual([]); expect(page.window.itemCount).toBe(0)
  expect(parseConversationReadPageForWindow(page, input)).toBe(page)
  expect(() => parseConversationReadPageForWindow(page, { ...input, agentSessionId: 'other-session' })).toThrow()
})
