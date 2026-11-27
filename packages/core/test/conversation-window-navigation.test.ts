import { afterEach, expect, it, vi } from 'vitest'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxClient } from '../src/client'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store'
import { nativeHistoryFixture, jsonl } from './fixtures/native-history-session'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc'
import { consumeConversationWindowPage, projectConversationWindow, requestRelativeConversationView, type ConversationTimelineReadInput, type ConversationWindowAssembly, type ConversationWindowSnapshot, type AgentConversationReadPage } from '../src/conversation'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'

const closes: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close() })
const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ type: 'user', uuid: 'original-' + i, sessionId: 'native-main',
  timestamp: new Date(i % 2 ? _historyFixtureEpoch(0, 1, 0) : _historyFixtureEpoch(0, 5, 0)).toISOString(), message: { role: 'user', content: 'Original body ' + i } }))
async function complete(read: (input: ConversationTimelineReadInput) => Promise<AgentConversationReadPage>, input: ConversationTimelineReadInput, base?: ConversationWindowSnapshot) {
  let pending: ConversationWindowAssembly | undefined, cursor = input.cursor
  for (let i = 0; i < 200; i++) {
    const page = await read({ ...input, ...(cursor ? { cursor } : {}) }), result = consumeConversationWindowPage(page, pending, base)
    if (result.kind === 'complete') {
      const late = result.snapshot.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')
      if (!late?.continuation) return result.snapshot
      cursor = late.continuation; pending = undefined
      continue
    }
    pending = result.pending; cursor = page.nextCursor!; expect(cursor).toBeTruthy()
  }
  throw new Error('The original frame did not finish within its bounded wire pages')
}
it.each(['native', 'captured'] as const)('a backward clock on a new %s original leaves previously accepted messages in place', async source => {
  const native = (id: string, seconds: number) => ({ type: 'assistant', uuid: id, sessionId: 'native-main',
    timestamp: new Date(_historyFixtureEpoch(0, seconds)).toISOString(), message: { role: 'assistant', content: id } })
  const fixture = await nativeHistoryFixture('claude', jsonl([native('original-native', source === 'native' ? 10 : 5)])); closes.push(fixture.close)
  const ref = { hostId: 'local', agentSessionId: fixture.session.agentSessionId }
  const capture = (id: string, seconds: number) => fixture.store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId, item: {
    id, agentSessionId: ref.agentSessionId, kind: 'user_message', source: 'user', title: id, content: id, status: 'complete',
    createdAt: _historyFixtureEpoch(0, seconds), updatedAt: _historyFixtureEpoch(0, seconds),
  } })
  await capture('original-captured', source === 'captured' ? 10 : 5)
  const server = new AgentMuxControlServer({ socketPath: join(fixture.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: fixture.client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  const before = await complete(input => rpc.call('agent.conversation.inspect', input), { ...ref, limit: 10 })
  const expected = source === 'native' ? ['original-captured', 'original-native'] : ['original-native', 'original-captured']
  expect(projectConversationWindow(before).records.map(record => record.rawId)).toEqual(expected)
  if (source === 'native') await appendFile(fixture.path, jsonl([native('new-original', 1)]))
  else await capture('new-original', 1)
  const result = await rpc.call('agent.conversation.changes', { ...ref, checkpoint: before.window.checkpoint,
    view: requestRelativeConversationView(before.window.view!), limit: 10 })
  const consumed = consumeConversationWindowPage(result, undefined, before)
  expect(consumed.kind).toBe('complete')
  if (consumed.kind !== 'complete') return
  expect(projectConversationWindow(consumed.snapshot).records.map(record => record.rawId)).toEqual([...expected, 'new-original'])
})
it('retains earlier navigation through changes and recovers evicted newer pages in original source order', async () => {
  const f = await nativeHistoryFixture('claude', jsonl(rows(1400))); closes.push(f.close)
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }, read = (input: ConversationTimelineReadInput) => f.client.readAgentConversation(input)
  let snapshot = await complete(read, { ...ref, limit: 100, maxBytes: 4 * 1024 * 1024 })
  const changed = await complete(input => f.client.readConversationChanges({ ...input, checkpoint: snapshot.window.checkpoint, view: snapshot.window.view! }), { ...ref, limit: 100, maxBytes: 4 * 1024 * 1024 })
  expect(changed.window.navigation.older).toBeTruthy()
  snapshot = changed
  for (let i = 0; i < 12; i++) snapshot = await complete(read, { ...ref, cursor: snapshot.window.navigation.older!, limit: 100, maxBytes: 4 * 1024 * 1024 })
  expect(snapshot.units).toHaveLength(1200)
  const newer = snapshot.window.navigation.newer!
  expect(newer).toBeTruthy()
  await expect(read({ ...ref, cursor: newer, limit: 100, preserveCurrent: true })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_WINDOW_FULL' })
  const retained = await complete(read, { ...ref, view: snapshot.window.view!, limit: 100, maxBytes: 4 * 1024 * 1024 })
  expect(retained.window).toMatchObject({ id: snapshot.window.id, revision: snapshot.window.revision,
    checkpoint: snapshot.window.checkpoint, navigation: snapshot.window.navigation })
  expect(retained.units).toEqual(snapshot.units)
  snapshot = await complete(read, { ...ref, cursor: newer, limit: 100, maxBytes: 4 * 1024 * 1024 })
  const originals = projectConversationWindow(snapshot).historyPage!.items
  expect(originals.map(item => item.id)).toEqual(Array.from({ length: 1200 }, (_, i) => 'original-' + (i + 200)))
  expect(snapshot.window.navigation.older).toBeTruthy()
  expect(snapshot.window.navigation.newer).toBeNull()
  const record = snapshot.units.at(-1)!.records[0]!, anchor = { record: record.reference!, revision: record.revision, frontier: snapshot.window.checkpoint }
  const exact = await complete(read, { ...ref, anchor, limit: 100 })
  expect(exact.window.anchor).toEqual(anchor)
  await expect(f.client.readConversationChanges({ ...ref, checkpoint: exact.window.checkpoint, view: exact.window.view! })).rejects.toThrow(/exact original version/)
  expect((await complete(read, { ...ref, view: exact.window.view!, limit: 100 })).window.anchor).toEqual(anchor)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})
it.each(['newer pages', 'latest action'] as const)('returns to the retained latest through %s with the original sources stalled', async action => {
  const f = await nativeHistoryFixture('claude', jsonl(rows(1700))); closes.push(f.close)
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  const read = (query: ConversationTimelineReadInput) => rpc.call('agent.conversation.inspect', query)
  const input = { ...ref, limit: 100, maxBytes: 4 * 1024 * 1024 }
  const originals = (frame: ConversationWindowSnapshot) => projectConversationWindow(frame).records.map(row => row.rawId)
  const earlier = (frame: ConversationWindowSnapshot) => complete(read, { ...input, cursor: frame.window.navigation.older! })
  const changes = (frame: ConversationWindowSnapshot) => complete(query => rpc.call('agent.conversation.changes', {
    ...query, checkpoint: frame.window.checkpoint, view: frame.window.view!
  }), input)
  const append = async (index: number) => appendFile(f.path, jsonl([{ ...rows(1)[0], uuid: 'original-' + index }]))
  let current = await complete(read, { ...input, retainLatest: true })
  await append(1700)
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId, item: {
    id: 'latest-captured-original', agentSessionId: ref.agentSessionId, kind: 'assistant_message', source: 'native-hook',
    title: 'Captured reply', content: 'Original captured live reply', status: 'complete',
    createdAt: _historyFixtureEpoch(0, 0, 1), updatedAt: _historyFixtureEpoch(0, 0, 1)
  } })
  current = await changes(current)
  expect(originals(current).at(-1)).toBe('original-1700')
  expect(originals(current)).toContain('latest-captured-original')
  for (let i = 0; i < 10; i++) current = await earlier(current)
  expect(current.window.navigation.newer).toBeNull()
  let historical = current
  for (let i = 0; i < 4; i++) historical = await earlier(historical)
  expect(originals(historical)).not.toContain('original-1700')
  expect(historical.window.navigation.latest).toBeTruthy()
  const source = f.client as unknown as { readSessionHistoryPage: AgentMuxClient['sessionHistoryPage'] }
  const native = source.readSessionHistoryPage.bind(source)
  const capture = f.store.readCapturedHistory.bind(f.store)
  const blocked = Promise.withResolvers<void>()
  closes.push(async () => blocked.resolve())
  const attempted = Promise.withResolvers<void>()
  const beforeSource = async () => { attempted.resolve(); await blocked.promise }
  const nativeRead = vi.spyOn(source, 'readSessionHistoryPage').mockImplementation(async (...args) => { await beforeSource(); return native(...args) })
  const capturedRead = vi.spyOn(f.store, 'readCapturedHistory').mockImplementation(async (...args) => { await beforeSource(); return capture(...args) })
  const restore = (cursor: string) => Promise.race([
    complete(read, { ...input, cursor }),
    attempted.promise.then(() => { throw Error('Returning to retained originals attempted physical history IO') })
  ])
  try {
    if (action === 'latest action') {
      const cursor = historical.window.navigation.latest!
      await expect(read({ ...input, cursor, preserveCurrent: true })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_INVALID_CURSOR' })
      // Its exact original latest intent survives a concurrently accepted adjacent page.
      await restore(historical.window.navigation.newer!)
      historical = await restore(cursor)
      expect(historical.units).toEqual(current.units)
    } else {
      for (let i = 0; historical.window.navigation.newer && i < 8; i++)
        historical = await restore(historical.window.navigation.newer)
    }
    expect(originals(historical).at(-1)).toBe('original-1700')
    expect(originals(historical)).toContain('latest-captured-original')
    expect(historical.window.navigation.newer).toBeNull()
    expect(historical.window.id).toBe(current.window.id)
    expect(historical.window.checkpoint).toEqual(current.window.checkpoint)
    expect(nativeRead).not.toHaveBeenCalled()
    expect(capturedRead).not.toHaveBeenCalled()
  } finally { blocked.resolve(); nativeRead.mockRestore(); capturedRead.mockRestore() }
  await append(1701)
  expect(originals(await changes(historical)).slice(-2)).toEqual(['original-1700', 'original-1701'])
  expect(f.controls.every(control => control.mock.calls.length === 0)).toBe(true)
}, 20000)
it.each(['native', 'captured'] as const)('recovers the original %s contribution when only the other source of its mixed page remains', async missing => {
  const originals = missing === 'native' ? rows(2400) : rows(1).map(item => ({ ...item, timestamp: new Date(0).toISOString() }))
  const f = await nativeHistoryFixture('claude', jsonl(originals)); closes.push(f.close)
  // Both sources go through their actual original owners. Memory persistence
  // keeps this adjacency case independent of thousands of individual disk writes.
  const store = new AgentMuxMemoryAgentSessionStore(); await store.compareAndSwap(null, f.session)
  const client = f.createClient(() => new AgentMuxClient({ store })); closes.push(() => client.dispose())
  const capturedCount = missing === 'captured' ? 2400 : 1
  for (let index = 0; index < capturedCount; index++) await store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId,
    item: { id: 'captured-' + index, agentSessionId: f.session.agentSessionId, kind: 'user_message', source: 'user', status: 'complete',
      title: 'Original input', content: 'Original captured body ' + index, createdAt: index + 1, updatedAt: index + 1 } })
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }, read = (input: ConversationTimelineReadInput) => client.readAgentConversation(input)
  const input = { ...ref, limit: 100, maxBytes: 4 * 1024 * 1024 }
  let first = await complete(read, input)
  for (let index = 0; index < 2; index++) first = await complete(read, { ...input, cursor: first.window.navigation.older! })
  const originalHead = first.units.flatMap(unit => unit.records)
  const sourceIds = (snapshot: typeof first, kind: typeof missing) => snapshot.units.flatMap(unit => unit.records)
    .filter(record => record.original.kind === kind).map(record => record.id)
  const initialMissing = sourceIds(first, missing), survivor = sourceIds(first, missing === 'native' ? 'captured' : 'native')
  expect(initialMissing).toHaveLength(300); expect(survivor).toHaveLength(1)
  let snapshot = first
  for (let index = 0; index < 21; index++) {
    expect(snapshot.window.navigation.older).toBeTruthy()
    snapshot = await complete(read, { ...input, cursor: snapshot.window.navigation.older! })
    expect(snapshot.units.flatMap(unit => unit.records).length).toBeLessThanOrEqual(1200)
    const values = sourceIds(snapshot, missing).map(id => Number(JSON.parse(id).at(-1).split('-').at(-1))).sort((a, b) => a - b)
    expect(values).toEqual(Array.from({ length: values.length }, (_, offset) => values[0]! + offset))
  }
  const current = new Set(snapshot.units.flatMap(unit => unit.records).map(record => record.id))
  expect(initialMissing.every(id => !current.has(id))).toBe(true)
  expect(survivor.every(id => current.has(id))).toBe(true)
  expect(snapshot.window.navigation.older).toBeNull()
  expect(snapshot.window.navigation.newer, 'The surviving source cannot conceal the evicted source of its original page').toBeTruthy()
  const nativeRead = vi.spyOn(client as unknown as { readSessionHistoryPage: AgentMuxClient['sessionHistoryPage'] }, 'readSessionHistoryPage')
  for (let index = 0; snapshot.window.navigation.newer && index < 24; index++) {
    snapshot = await complete(read, { ...input, cursor: snapshot.window.navigation.newer })
    const values = sourceIds(snapshot, missing).map(id => Number(JSON.parse(id).at(-1).split('-').at(-1))).sort((a, b) => a - b)
    expect(values.length).toBeGreaterThan(0)
    expect(values).toEqual(Array.from({ length: values.length }, (_, offset) => values[0]! + offset))
  }
  const returned = new Map(snapshot.units.flatMap(unit => unit.records).map(record => [record.id, record]))
  for (const record of originalHead) expect(returned.get(record.id)).toEqual(record)
  expect(snapshot.window.navigation.newer).toBeNull()
  expect(snapshot.window.navigation.older).toBeTruthy()
  const projected = projectConversationWindow(snapshot)
  const sequence = missing === 'native' ? projected.historyPage!.items.map(item => Number(item.id.slice('original-'.length)))
    : projected.captured.items.map(item => Number(item.id.slice('captured-'.length)))
  expect(sequence).toEqual([...sequence].sort((a, b) => a - b))
  const calls = nativeRead.mock.calls.length
  const retained = await complete(read, { ...input, view: snapshot.window.view! })
  expect(retained.units).toEqual(snapshot.units); expect(nativeRead).toHaveBeenCalledTimes(calls)
  expect(retained.window.navigation.newer).toBeNull()
}, 60000)
it('explicit previous source uses the original retained native binding through history, changes and exact watch', async () => {
  const f = await nativeHistoryFixture('claude', jsonl(rows(3))); closes.push(f.close)
  const currentPath = join(f.root, 'current.jsonl')
  await writeFile(currentPath, jsonl([{ type: 'user', uuid: 'current-source-item', sessionId: 'native-current', message: { role: 'user', content: 'Current body' } }]))
  const nativeHandle = { kind: 'provider' as const, providerId: 'claude', sessionId: 'native-current', transcriptPath: currentPath }
  const updated = { ...f.session, updatedAt: _historyFixtureEpoch(0, 0, 3), nativeHandle, nativeConfirmation: { operationId: 'explicit-original-source-confirmation', run: f.session.run, previousNativeHandle: f.session.nativeHandle!, nativeHandle, observedAt: _historyFixtureEpoch(0, 0, 3), candidateObservedAt: _historyFixtureEpoch(0, 0, 2) } }
  await f.store.compareAndSwap(f.session, updated)
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const snapshot = await complete(input => f.client.readAgentConversation(input), { ...ref, nativeSource: { providerId: 'claude', nativeSessionId: 'native-main' }, limit: 100 })
  expect(projectConversationWindow(snapshot).historyPage!.items.map(item => item.id)).toEqual(['original-0', 'original-1', 'original-2'])
  const watch = await f.client.observeConversation({ ...ref, view: snapshot.window.view! }, () => {})
  const page = await f.client.readConversationChanges({ ...ref, checkpoint: snapshot.window.checkpoint, view: snapshot.window.view! })
  expect(page.scope).toEqual(snapshot.scope); expect(watch.scope).toEqual(snapshot.scope)
  watch.dispose()
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it.each(['native', 'captured'] as const)('recovers the healthy contribution of a visited mixed page while its %s source fails', async unavailable => {
  const base = _historyFixtureEpoch(0, 0, 0), count = 800
  const f = await nativeHistoryFixture('claude', jsonl(rows(count).map((item, index) => ({
    ...item, timestamp: new Date(base + index * 1000 + 100).toISOString()
  }))))
  closes.push(f.close)
  const store = new AgentMuxMemoryAgentSessionStore(); await store.compareAndSwap(null, f.session)
  const client = f.createClient(() => new AgentMuxClient({ store })); closes.push(() => client.dispose())
  for (let index = 0; index < count; index++) await store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId,
    item: { id: 'captured-' + index, agentSessionId: f.session.agentSessionId, kind: 'user_message', source: 'user', status: 'complete',
      title: 'Original input', content: 'Captured original ' + index, createdAt: base + index * 1000, updatedAt: base + index * 1000 } })
  const input = { hostId: 'local', agentSessionId: f.session.agentSessionId, limit: 100, maxBytes: 4 * 1024 * 1024 }
  const read = (request: ConversationTimelineReadInput) => client.readAgentConversation(request)
  let snapshot = await complete(read, input)
  const records = (frame: typeof snapshot) => frame.units.flatMap(unit => unit.records)
  const head = records(snapshot)
  const visited = new Map(head.map(record => [record.id, record]))
  for (let page = 0; snapshot.window.navigation.older && page < 10; page++) {
    snapshot = await complete(read, { ...input, cursor: snapshot.window.navigation.older })
    for (const record of records(snapshot)) visited.set(record.id, record)
  }
  const before = snapshot, originalIds = new Set(records(before).map(record => record.id))
  expect(before.window.navigation.older).toBeNull()
  expect(before.window.navigation.newer).toBeTruthy()
  expect(head.some(record => record.original.kind === 'native' && !originalIds.has(record.id))).toBe(true)
  expect(head.some(record => record.original.kind === 'captured' && !originalIds.has(record.id))).toBe(true)
  const observeSource = () => unavailable === 'captured' ? vi.spyOn(store, 'readCapturedHistory') :
    vi.spyOn(client as unknown as { readSessionHistoryPage: AgentMuxClient['sessionHistoryPage'] }, 'readSessionHistoryPage')
  const source = observeSource()
  source.mockRejectedValue(Object.assign(new Error('The original visited source could not be read'), { code: 'CONTROL_UNAVAILABLE' }))
  let originalRequest
  try {
    if (unavailable === 'captured') {
      const native = client as unknown as { readSessionHistoryPage: AgentMuxClient['sessionHistoryPage'] }
      const original = native.readSessionHistoryPage.bind(client)
      const changed = vi.spyOn(native, 'readSessionHistoryPage').mockImplementation(async (...args) => {
        const page = await original(...args)
        const middle = Math.floor(page.items.length / 2)
        return { ...page, items: page.items.map((item, index) => index !== middle ? item :
          { ...item, contentParts: [{ kind: 'text', text: 'An altered original interior version' }] }) }
      })
      try {
        const refusal = await complete(read, { ...input, cursor: before.window.navigation.newer! }).then(() => null, error => error)
        expect(refusal).toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED', message: expect.stringContaining('accepted record boundaries') })
        expect(changed).toHaveBeenCalled()
        expect((await complete(read, { ...input, view: before.window.view! })).units).toEqual(before.units)
      } finally { changed.mockRestore() }
      source.mockClear()
    }
    snapshot = await complete(read, { ...input, cursor: before.window.navigation.newer! })
    expect(source).toHaveBeenCalled()
    originalRequest = source.mock.calls.at(-1)
    expect(snapshot.window).toMatchObject({ id: before.window.id, checkpoint: before.window.checkpoint })
    expect(snapshot.coverage).toEqual(expect.arrayContaining([expect.objectContaining({
      source: expect.objectContaining({ kind: unavailable }), current: 'unavailable'
    })]))
    const gained = records(snapshot).filter(record => !originalIds.has(record.id))
    expect(gained.length).toBeGreaterThan(0)
    expect(gained.every(record => record.original.kind !== unavailable)).toBe(true)
    for (const record of gained) expect(record).toEqual(visited.get(record.id))
    expect(snapshot.window.navigation.newer, 'The failed original page must remain reachable').toBeTruthy()
  } finally { source.mockRestore() }
  const retry = observeSource(), prior = new Set(records(snapshot).map(record => record.id))
  try {
    snapshot = await complete(read, { ...input, cursor: snapshot.window.navigation.newer! })
    expect(retry.mock.calls.at(-1)).toEqual(originalRequest)
    const recovered = records(snapshot).filter(record => !prior.has(record.id) && record.original.kind === unavailable)
    expect(recovered.length).toBeGreaterThan(0)
    for (const record of recovered) expect(record).toEqual(visited.get(record.id))
  } finally { retry.mockRestore() }
  for (let page = 0; snapshot.window.navigation.newer && page < 8; page++) {
    snapshot = await complete(read, { ...input, cursor: snapshot.window.navigation.newer })
  }
  expect(snapshot.window.navigation.newer).toBeNull()
  const returned = new Map(records(snapshot).map(record => [record.id, record]))
  for (const record of head) expect(returned.get(record.id)).toEqual(record)
  expect(f.controls.flatMap(control => control.mock.calls)).toEqual([])
}, 60000)

it.each([
  ['native', 'newer'], ['captured', 'newer'], ['native', 'older'], ['captured', 'older'], ['native', 'unvisited'], ['captured', 'unvisited'],
] as const)('a failed %s history page allows every healthy %s original to be read', async (failed, direction) => {
  const partial = direction === 'unvisited', count = partial ? 1000 : 800, capturedCount = count + Number(failed === 'captured'), nativeCount = count + Number(failed === 'native')
  const f = await nativeHistoryFixture('claude', jsonl(rows(nativeCount).map((item, index) => ({
    ...item, timestamp: new Date(index * 1000 + 100).toISOString(),
  }))))
  closes.push(f.close)
  const store = new AgentMuxMemoryAgentSessionStore()
  await store.compareAndSwap(null, f.session)
  const client = f.createClient(() => new AgentMuxClient({ store }))
  closes.push(() => client.dispose())
  const input = { hostId: 'local', agentSessionId: f.session.agentSessionId, limit: 100, maxBytes: 4 * 1024 * 1024 }
  for (let i = 0; i < capturedCount; i++) await store.applyTimelineMutation({ type: 'append', agentSessionId: input.agentSessionId,
    item: { id: 'captured-' + i, agentSessionId: input.agentSessionId, kind: 'user_message', source: 'user', status: 'complete',
      title: 'Captured input', content: 'Captured original ' + i, createdAt: i * 1000, updatedAt: i * 1000 } })
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  const read = (request: ConversationTimelineReadInput) => rpc.call('agent.conversation.inspect', request)
  let frame = await complete(read, input)
  const advance = async (side: 'older' | 'newer', availableOnly = false) => {
    const navigation = availableOnly ? frame.window.navigation.available : frame.window.navigation
    expect(navigation?.[side]).toBeTruthy()
    frame = await complete(read, { ...input, cursor: requestRelativeConversationView(navigation![side]!) }, frame)
  }
  const healthy = () => frame.units.flatMap(unit => unit.records).filter(record => record.original.kind !== failed)
  const originals = new Map(healthy().map(row => [row.id, row]))
  for (let page = 0; page < (partial ? 7 : 12) && frame.window.navigation.older; page++) {
    await advance('older')
    for (const row of healthy()) originals.set(row.id, row)
  }
  expect(Boolean(frame.window.navigation.older)).toBe(partial)
  expect(originals.size).toBe(partial ? 800 : count)
  if (direction !== 'newer') {
    for (let page = 0; page < 12 && frame.window.navigation.newer; page++) await advance('newer')
    expect(frame.window.navigation.newer).toBeNull()
  }
  const start = frame.window, missing = new Set(originals.keys())
  for (const row of healthy()) missing.delete(row.id)
  expect(missing.size).toBeGreaterThanOrEqual(199)
  const reader = failed === 'captured' ? vi.spyOn(store, 'readCapturedHistory') :
    vi.spyOn(client as unknown as { readSessionHistoryPage: AgentMuxClient['sessionHistoryPage'] }, 'readSessionHistoryPage')
  reader.mockRejectedValue(Object.assign(Error('The original page is unavailable'), { code: 'CONTROL_UNAVAILABLE' }))
  try {
    const seen = new Set(healthy().map(row => row.reference!.source.recordId))
    for (let page = 0; page < 8 && seen.size < count; page++) {
      await advance(direction === 'newer' ? 'newer' : 'older', page > 0)
      expect(frame.window).toMatchObject({ id: start.id, checkpoint: start.checkpoint })
      const coverage = frame.coverage.find(source => source.source.kind === failed)
      expect(coverage?.current).toBe('unavailable')
      expect(coverage?.gaps[0]?.continuation).toBeTruthy()
      for (const row of healthy()) {
        seen.add(row.reference!.source.recordId)
        if (missing.delete(row.id)) expect(row).toEqual(originals.get(row.id))
      }
    }
    expect(reader, 'Reading the healthy adjacent pages cannot retry a known source failure').toHaveBeenCalledTimes(1)
    await advance(direction === 'newer' ? 'newer' : 'older')
    expect(reader, 'Explicit retry must reach the same original failed page').toHaveBeenCalledTimes(2)
    const positions = reader.mock.calls.map(([session, options]) => {
      const { signal: _signal, ...position } = options ?? {}
      return { session, position }
    })
    expect(positions[1]).toEqual(positions[0])
    expect(missing.size).toBe(0)
    expect(seen.size).toBe(count)
  } finally { reader.mockRestore() }
  if (partial) {
    for (let page = 0; page < 15 && frame.window.navigation.older; page++) await advance('older')
    expect(frame.window.navigation.older).toBeNull()
    for (let page = 0; page < 15 && frame.window.navigation.newer; page++) await advance('newer')
    expect(frame.window.navigation.newer).toBeNull()
    for (let page = 0; page < 15 && frame.window.navigation.older; page++) await advance('older')
    expect(frame.window.navigation.older).toBeNull()
    const retained = new Set(frame.units.flatMap(unit => unit.records.map(row => row.reference!.source.recordId)))
    for (let i = 0; i < 100; i++) {
      expect(retained.has('original-' + i)).toBe(true)
      expect(retained.has('captured-' + i)).toBe(true)
    }
  }
}, 60000)

it.each(['native', 'captured'] as const)('retries the exact evicted live span when its %s source fails', async unavailable => {
  const base = _historyFixtureEpoch(0, 0, 0), count = 800, liveCount = 6
  const native = rows(count + liveCount).map((item, index) => ({ ...item, timestamp: new Date(base + index * 1000 + 100).toISOString() }))
  const f = await nativeHistoryFixture('claude', jsonl(native.slice(0, count))); closes.push(f.close)
  const store = new AgentMuxMemoryAgentSessionStore(); await store.compareAndSwap(null, f.session)
  const client = f.createClient(() => new AgentMuxClient({ store })); closes.push(() => client.dispose())
  const controls = ['start', 'input', 'resize', 'stop', 'attach', 'status'].map(name => vi.spyOn(Reflect.get(client, 'kernel'), name))
  const addCaptured = async (from: number, to: number) => {
    for (let index = from; index < to; index++) await store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId,
      item: { id: 'captured-' + index, agentSessionId: f.session.agentSessionId, kind: 'user_message', source: 'user', status: 'complete',
        title: 'Original input', content: 'Captured original ' + index, createdAt: base + index * 1000, updatedAt: base + index * 1000 } })
  }
  await addCaptured(0, count)
  const input = { hostId: 'local', agentSessionId: f.session.agentSessionId, limit: 100, maxBytes: 4 * 1024 * 1024 }
  const read = (request: ConversationTimelineReadInput) => client.readAgentConversation(request)
  const records = (snapshot: Awaited<ReturnType<typeof complete>>) => snapshot.units.flatMap(unit => unit.records)
  let snapshot = await complete(read, input)
  const openingCheckpoint = snapshot.window.checkpoint
  const opening = new Set(records(snapshot).map(record => record.id))
  for (let offset = count; offset < count + liveCount; offset += liveCount / 2) {
    await appendFile(f.path, jsonl(native.slice(offset, offset + liveCount / 2)))
    await addCaptured(offset, offset + liveCount / 2)
    const { checkpoint, view } = snapshot.window
    snapshot = await complete(request => client.readConversationChanges({ ...request, checkpoint, view: view! }), input)
  }
  const live = snapshot.window, originals = records(snapshot).filter(record => !opening.has(record.id))
  expect(originals.filter(record => record.original.kind === 'native')).toHaveLength(liveCount)
  expect(originals.filter(record => record.original.kind === 'captured')).toHaveLength(liveCount)
  for (let page = 0; snapshot.window.navigation.older && page < 10; page++) {
    snapshot = await complete(read, { ...input, cursor: snapshot.window.navigation.older })
  }
  expect(snapshot.window.navigation.older).toBeNull()
  expect(originals.every(original => records(snapshot).every(record => record.id !== original.id))).toBe(true)
  const nativeLower = openingCheckpoint.frontier.cuts.find(cut => cut.kind === 'native')!.checkpoint
  const nativeUpper = live.checkpoint.frontier.cuts.find(cut => cut.kind === 'native')!.checkpoint
  const capturedLower = openingCheckpoint.frontier.cuts.find(cut => cut.kind === 'captured')!
  const capturedUpper = live.checkpoint.frontier.cuts.find(cut => cut.kind === 'captured')!
  expect(nativeLower).not.toEqual(nativeUpper)
  expect(capturedUpper.sequence).toBe(capturedLower.sequence + liveCount)
  type NativeRead = Parameters<AgentMuxClient['readSessionHistoryChanges']>[1] & { through?: typeof nativeUpper }
  type CapturedRead = Parameters<typeof store.readCapturedHistory>[1]
  const originalNativeRead = (options: NativeRead) => options.checkpoint?.cursor === nativeLower.cursor && options.through?.cursor === nativeUpper.cursor
  const capturedIds = new Set(originals.filter(record => record.original.kind === 'captured').map(record => record.original.item.id))
  const originalCapturedRead = (options: CapturedRead) => options?.epoch === capturedUpper.epoch && options.throughSequence === capturedUpper.sequence &&
    (options.beforeFirstSequence !== undefined && options.beforeFirstSequence > capturedLower.sequence + 1 && options.beforeFirstSequence <= capturedUpper.sequence + 1 ||
      options.afterSequence !== undefined && options.afterSequence >= capturedLower.sequence && options.afterSequence < capturedUpper.sequence ||
      options.recordId !== undefined && capturedIds.has(options.recordId))
  const nativePort = client as unknown as { nativeHistoryChangesPage: (id: string, options: NativeRead, source?: typeof nativeUpper.source) => ReturnType<AgentMuxClient['readSessionHistoryChanges']> }
  const readNative = nativePort.nativeHistoryChangesPage.bind(client), readCaptured = store.readCapturedHistory.bind(store)
  const nativeRead = vi.spyOn(nativePort, 'nativeHistoryChangesPage'), capturedRead = vi.spyOn(store, 'readCapturedHistory')
  const problem = Object.assign(new Error('The original live span source could not be read'), { code: 'CONTROL_UNAVAILABLE' })
  let alteredOriginal = false
  if (unavailable === 'native') nativeRead.mockImplementation((id, options, source) => originalNativeRead(options) ? Promise.reject(problem) : readNative(id, options, source))
  else {
    capturedRead.mockImplementation((id, options) => originalCapturedRead(options) ? Promise.reject(problem) : readCaptured(id, options))
    const middle = native[count + 1]!, originalBytes = await readFile(f.path, 'utf8')
    const substituted = middle.message.content.replace('Original', 'Altered!')
    const alteredBytes = originalBytes.replace(JSON.stringify(middle.message.content), JSON.stringify(substituted))
    expect(alteredBytes).not.toBe(originalBytes)
    expect(Buffer.byteLength(alteredBytes)).toBe(Buffer.byteLength(originalBytes))
    nativeRead.mockImplementation(async (id, options, source) => {
      if (!originalNativeRead(options)) return readNative(id, options, source)
      await writeFile(f.path, alteredBytes)
      try {
        const page = await readNative(id, options, source)
        alteredOriginal = page.items.some(item => item.id === middle.uuid &&
          item.contentParts.some(part => part.kind === 'text' && part.text === substituted))
        return page
      } finally { await writeFile(f.path, originalBytes) }
    })
  }
  const exactReads = () => unavailable === 'native' ? nativeRead.mock.calls.filter(([, options]) => originalNativeRead(options)).map(([id, options]) =>
    ({ id, checkpoint: options.checkpoint, through: options.through })) : capturedRead.mock.calls.filter(([, options]) => originalCapturedRead(options)).map(([id, options]) =>
    ({ id, epoch: options?.epoch, before: options?.beforeFirstSequence, after: options?.afterSequence, through: options?.throughSequence, recordId: options?.recordId }))
  const returned = () => records(snapshot).filter(record => originals.some(original => original.id === record.id))
  let before = snapshot
  let rejectedAlteration = false
  try {
    for (let page = 0; snapshot.window.navigation.newer && !exactReads().length && page < 10; page++) {
      before = snapshot
      try { snapshot = await complete(read, { ...input, cursor: before.window.navigation.newer! }) }
      catch (error) {
        if (unavailable === 'native' || !exactReads().length) throw error
        expect(error).toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
        rejectedAlteration = true
        snapshot = await complete(read, { ...input, view: before.window.view! })
      }
    }
    if (unavailable === 'captured') {
      expect(alteredOriginal).toBe(true)
      expect(returned()).toEqual([])
      expect(records(snapshot)).toEqual(records(before))
      if (!rejectedAlteration) expect(snapshot.coverage).toEqual(expect.arrayContaining([expect.objectContaining({
        source: expect.objectContaining({ kind: 'native' }), gaps: expect.arrayContaining([expect.objectContaining({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })])
      })]))
      nativeRead.mockImplementation(readNative); nativeRead.mockClear(); capturedRead.mockClear()
      snapshot = await complete(read, { ...input, cursor: snapshot.window.navigation.newer! })
    }
    const firstFailedRequest = exactReads()[0]
    expect(firstFailedRequest).toBeDefined()
    expect(snapshot.window).toMatchObject({ id: live.id, checkpoint: live.checkpoint, navigation: { newer: expect.any(String) } })
    expect(snapshot.coverage).toEqual(expect.arrayContaining([expect.objectContaining({ source: expect.objectContaining({ kind: unavailable }), current: 'unavailable' })]))
    expect(returned()).toEqual(originals.filter(record => record.original.kind !== unavailable))
    const old = new Map(records(before).map(record => [record.id, record]))
    const stillDisplayed = records(snapshot).filter(record => old.has(record.id))
    expect(stillDisplayed.length).toBeGreaterThan(0)
    for (const record of stillDisplayed) expect(record).toEqual(old.get(record.id))
    if (unavailable === 'native') nativeRead.mockImplementation(readNative)
    else capturedRead.mockImplementation(readCaptured)
    nativeRead.mockClear(); capturedRead.mockClear()
    snapshot = await complete(read, { ...input, cursor: snapshot.window.navigation.newer! })
    expect(exactReads()[0]).toEqual(firstFailedRequest)
    expect(snapshot.window).toMatchObject({ id: live.id, checkpoint: live.checkpoint, navigation: { newer: null } })
    expect(returned()).toEqual(originals)
  } finally { nativeRead.mockRestore(); capturedRead.mockRestore() }
  expect(await store.readMetadata(input.agentSessionId)).toMatchObject({ run: f.session.run, nativeHandle: f.session.nativeHandle })
  expect(controls.flatMap(control => control.mock.calls)).toEqual([])
}, 60000)

it('parks exact accepted views without reads, pins watched views and releases only their temporary resource', async () => {
  const f = await nativeHistoryFixture('claude', jsonl(rows(3))); closes.push(f.close)
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }, read = (input: ConversationTimelineReadInput) => f.client.readAgentConversation(input)
  const snapshot = await complete(read, { ...ref, limit: 100 })
  const watch = await f.client.observeConversation({ ...ref, view: snapshot.window.view! }, () => {})
  const nativeRead = vi.spyOn(f.client, 'sessionHistoryPage')
  const capturedRead = vi.spyOn(f.client, 'readAgentSessionHistory')
  watch.dispose()
  expect(nativeRead).not.toHaveBeenCalled(); expect(capturedRead).not.toHaveBeenCalled()
  await appendFile(f.path, jsonl([{ type: 'user', uuid: 'after-park', sessionId: 'native-main', message: { role: 'user', content: 'Later, outside original frame' } }]))
  const resume = complete(read, { ...ref, view: snapshot.window.view! })
  await expect(resume).resolves.toMatchObject({ window: { id: snapshot.window.id } })
  const resumed = await resume
  expect(resumed.window.id).toBe(snapshot.window.id)
  expect(resumed.units).toEqual(snapshot.units)
  expect(nativeRead).not.toHaveBeenCalled(); expect(capturedRead).not.toHaveBeenCalled()
  const active = await f.client.observeConversation({ ...ref, view: resumed.window.view! }, () => {})
  for (let index = 0; index < 18; index++) await complete(read, { ...ref, limit: 1 })
  const keep = complete(read, { ...ref, view: resumed.window.view! })
  await expect(keep).resolves.toMatchObject({ window: { id: snapshot.window.id } })
  const kept = await keep
  expect(kept.window.id).toBe(snapshot.window.id)
  active.dispose()
  expect((await f.client.releaseConversationView({ ...ref, view: kept.window.view! })).released).toBe(true)
  await expect(read({ ...ref, view: kept.window.view! })).rejects.toThrow(/expired/)
  expect((await f.client.releaseConversationView({ ...ref, view: kept.window.view! })).released).toBe(false)
  const parked = await complete(read, { ...ref, limit: 1 })
  for (let index = 0; index < 17; index++) await complete(read, { ...ref, limit: 1 })
  expect((await complete(read, { ...ref, view: parked.window.view! })).window.id).toBe(parked.window.id)
  expect(projectConversationWindow(parked).historyPage!.items[0]!.id).toBe('after-park')
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})
it('replays the original first page after append instead of substituting the current native head', async () => {
  const f = await nativeHistoryFixture('claude', jsonl(rows(1300))); closes.push(f.close)
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }, read = (input: ConversationTimelineReadInput) => f.client.readAgentConversation(input)
  let snapshot = await complete(read, { ...ref, limit: 100, maxBytes: 4 * 1024 * 1024 })
  const originalLast = projectConversationWindow(snapshot).historyPage!.items.at(-1)!
  for (let index = 0; index < 12; index++) snapshot = await complete(read, { ...ref, cursor: snapshot.window.navigation.older!, limit: 100, maxBytes: 4 * 1024 * 1024 })
  expect(snapshot.window.navigation.newer).toBeTruthy()
  await appendFile(f.path, jsonl([{ type: 'user', uuid: 'concurrent-new-head', sessionId: 'native-main', message: { role: 'user', content: 'Outside the original frozen page' } }]))
  snapshot = await complete(read, { ...ref, cursor: snapshot.window.navigation.newer!, maxBytes: 4 * 1024 * 1024 })
  const page = projectConversationWindow(snapshot).historyPage!
  expect(page.items.at(-1)).toEqual(originalLast)
  expect(page.items.some(item => item.id === 'concurrent-new-head')).toBe(false)
})

it('accounts for both immutable head and live versions when a Provider cannot replay its original head', async () => {
  const body = 'x'.repeat(700 * 1024), data = { type: 'assistant', uuid: 'unrepeatable-head', sessionId: 'native-main', message: { role: 'assistant', content: body } }
  const f = await nativeHistoryFixture('claude', jsonl([data])); closes.push(f.close)
  const store = new AgentMuxMemoryAgentSessionStore(); await store.compareAndSwap(null, f.session)
  const client = f.createClient(() => new AgentMuxClient({ store })); closes.push(() => client.dispose())
  const capturedBody = 'original captured body '.padEnd(120 * 1024, 'c')
  for (let index = 0; index < 262; index++) await store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId,
    item: { id: 'retained-' + index, agentSessionId: f.session.agentSessionId, kind: 'user_message', source: 'user', status: 'complete', title: 'Original input', content: capturedBody, createdAt: index, updatedAt: index } })
  const reader = client as unknown as { readSessionHistoryPage: AgentMuxClient['sessionHistoryPage'] }
  const originalPage = reader.readSessionHistoryPage.bind(client)
  // Omit only the optional replay capability. Native originals and their exact
  // changes cut still come from the real physical Provider read.
  const physicalRead = vi.spyOn(reader, 'readSessionHistoryPage').mockImplementation(async (...args) => { const { replayCursor: _replay, ...page } = await originalPage(...args); return page })
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }, read = (input: ConversationTimelineReadInput) => client.readAgentConversation(input)
  let snapshot = await complete(read, { ...ref, limit: 100, maxBytes: 4 * 1024 * 1024 })
  while (snapshot.window.navigation.older) snapshot = await complete(read, { ...ref, cursor: snapshot.window.navigation.older, limit: 100, maxBytes: 4 * 1024 * 1024 })
  expect(snapshot.units, JSON.stringify(snapshot.coverage)).toHaveLength(263)
  expect(physicalRead).toHaveBeenCalled()
  const originalHead = snapshot.units.flatMap(unit => unit.records).find(record => record.original.kind === 'native')!
  await appendFile(f.path, jsonl([{ ...data, message: { ...data.message, content: 'y'.repeat(body.length) } }]))
  const changed = await complete(input => client.readConversationChanges({ ...input, view: snapshot.window.view!, checkpoint: snapshot.window.checkpoint }), { ...ref, limit: 100, maxBytes: 4 * 1024 * 1024 })
  const retainedBytes = changed.units.flatMap(unit => unit.records).reduce((sum, record) => sum + Buffer.byteLength(JSON.stringify(record)), 0) + Buffer.byteLength(JSON.stringify(originalHead))
  expect(retainedBytes).toBeLessThanOrEqual(32 * 1024 * 1024)
  expect(changed.units.length).toBeLessThan(snapshot.units.length)
  expect(changed.window.outside.older).not.toBeNull()
  expect(projectConversationWindow(changed).historyPage!.items[0]!.contentParts).toEqual([{ kind: 'text', text: 'y'.repeat(body.length), contentEligibility: 'public' }])
  expect(originalHead.original.kind === 'native' && originalHead.original.item.contentParts).toEqual([{ kind: 'text', text: body, contentEligibility: 'public' }])
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
}, 30000)

it.runIf(process.env.AGENTMUX_UNIFIED_COMPILED === '1')('the compiled public SDK and CLI preserve previous-source selection, parked views and both history directions', async () => {
  const f = await nativeHistoryFixture('claude', jsonl(rows(1300))); closes.push(f.close)
  const compiled = await import('../dist/index.js')
  const client = f.createClient(() => new compiled.AgentMuxClient({ store: new compiled.AgentMuxFileAgentSessionStore(f.storePath) })); closes.push(() => client.dispose())
  const controls = ['start', 'input', 'resize', 'stop', 'attach', 'status'].map(name => vi.spyOn(Reflect.get(client, 'kernel'), name))
  const server = new compiled.AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await (await import('../dist/public-rpc-client.js')).connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }, read = (input: ConversationTimelineReadInput) => rpc.call('agent.conversation.inspect', input)
  let snapshot = await complete(read, { ...ref, limit: 100, maxBytes: 4 * 1024 * 1024 })
  for (let index = 0; index < 12; index++) snapshot = await complete(read, { ...ref, cursor: snapshot.window.navigation.older!, limit: 100, maxBytes: 4 * 1024 * 1024 })
  expect(snapshot.window.navigation.newer).toBeTruthy()
  const env = objectCliEnvironment(f.root)
  const cliRead = async (input: ConversationTimelineReadInput) => {
    const result = await runCompiledObjectCli(['agent', 'conversation', 'inspect', '--input', '-'], env, JSON.stringify(input))
    expect(result.code, result.stderr).toBe(0)
    return JSON.parse(result.stdout).result as AgentConversationReadPage
  }
  snapshot = await complete(cliRead, { ...ref, cursor: snapshot.window.navigation.newer!, limit: 100, maxBytes: 4 * 1024 * 1024 })
  expect(projectConversationWindow(snapshot).historyPage!.items.map(item => item.id)).toEqual(Array.from({ length: 1200 }, (_, index) => 'original-' + (index + 100)))
  expect(snapshot.window.navigation.older).toBeTruthy(); expect(snapshot.window.navigation.newer).toBeNull()
  const sourceRead = vi.spyOn(client, 'sessionHistoryPage')
  const parked = await complete(cliRead, { ...ref, view: snapshot.window.view!, limit: 100, maxBytes: 4 * 1024 * 1024 })
  // The frame replay token describes this request's wire slice. Identity,
  // revision, cut, outside boundaries and navigation remain the accepted facts.
  const { replay: _originalReplay, ...acceptedWindow } = snapshot.window
  const { replay: _parkedReplay, ...parkedWindow } = parked.window
  expect(parkedWindow).toEqual(acceptedWindow); expect(parked.units).toEqual(snapshot.units); expect(sourceRead).not.toHaveBeenCalled()
  const original = parked.units.at(-1)!.records[0]!
  const anchor = { record: original.reference!, revision: original.revision, frontier: parked.window.checkpoint }
  const exact = await complete(cliRead, { ...ref, anchor, limit: 100 })
  expect(exact.window.anchor).toEqual(anchor); expect(exact.window.navigation).toEqual({ older: null, newer: null })
  expect(exact.units.flatMap(unit => unit.records).map(record => record.original)).toEqual([original.original])
  const currentPath = join(f.root, 'current.jsonl'), nativeHandle = { kind: 'provider' as const, providerId: 'claude', sessionId: 'native-current', transcriptPath: currentPath }
  await writeFile(currentPath, jsonl([{ type: 'user', uuid: 'other-original', sessionId: 'native-current', message: { role: 'user', content: 'Separate native source' } }]))
  await f.store.compareAndSwap(f.session, { ...f.session, updatedAt: _historyFixtureEpoch(0, 0, 3), nativeHandle, nativeConfirmation: { operationId: 'exact-previous-source', run: f.session.run, previousNativeHandle: f.session.nativeHandle!, nativeHandle, observedAt: _historyFixtureEpoch(0, 0, 3), candidateObservedAt: _historyFixtureEpoch(0, 0, 2) } })
  const previous = await cliRead({ ...ref, nativeSource: { providerId: 'claude', nativeSessionId: 'native-main' }, limit: 1 })
  expect(previous.scope.sources).toContainEqual({ kind: 'native', providerId: 'claude', nativeSessionId: 'native-main' })
  expect(previous.items[0]!.kind === 'item' && previous.items[0]!.item.records[0]!.original.item.id).toBe('original-1299')
  const released = await runCompiledObjectCli(['agent', 'conversation', 'release', '--host', 'local', '--session', ref.agentSessionId, '--view', snapshot.window.view!], env)
  expect(released.code, released.stderr).toBe(0); expect(JSON.parse(released.stdout).result).toMatchObject({ released: true, viewId: snapshot.window.id })
  expect(controls.every(control => control.mock.calls.length === 0)).toBe(true)
}, 45000)
