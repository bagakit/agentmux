import { fixtureEpoch as _followupFixtureEpoch } from '../../../test/fixture-values.mjs'
import { appendFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { nativeHistoryFixture, jsonl } from './fixtures/native-history-session.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { connectHostedAgentMux } from '../src/hosted-client.js'
import { CONVERSATION_MAX_WINDOW_RECORDS, consumeConversationWindowPage, requestRelativeConversationView,
  type ConversationTimelineReadInput, type ConversationWindowAssembly, type ConversationWindowSnapshot } from '../src/conversation.js'
import type { AgentTimelineItem } from '../src/types.js'
import { conversationReaderCli } from './helpers/conversation-reader-cli.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'
const closes: Array<() => unknown | Promise<unknown>> = []
const samples: unknown[] = []
type Probe = { nativeBytes: number; navigationCalls: number; locatorRecords: number; revisionCalls: number; wireMeasurements: number; bodyMeasurements: number; assemblyMeasurements: number }
const probe = (): Probe => ({ nativeBytes: 0, navigationCalls: 0, locatorRecords: 0, revisionCalls: 0, wireMeasurements: 0, bodyMeasurements: 0, assemblyMeasurements: 0 })
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close()
  vi.restoreAllMocks(); Reflect.deleteProperty(globalThis, '__amuxConversationCost')
  if (process.env.AGENTMUX_READING_COST_SAMPLES) await writeFile(process.env.AGENTMUX_READING_COST_SAMPLES, JSON.stringify(samples, null, 2) + '\n')
})
const native = (id: string, body = id) => ({ type: 'user', uuid: id, sessionId: 'native-main', message: { role: 'user', content: body } })
const captured = (sid: string, id: string): AgentTimelineItem => ({ id, agentSessionId: sid, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: id, content: id, createdAt: _followupFixtureEpoch(0, 0, 1), updatedAt: _followupFixtureEpoch(0, 0, 1) })
async function localReader(f: Awaited<ReturnType<typeof nativeHistoryFixture>>) {
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  return { rpc, ref: { hostId: 'local', agentSessionId: f.session.agentSessionId } }
}
async function fixture(total: number, unrelated: number, sourcePages = 8) {
  const half = total / 2, f = await nativeHistoryFixture('claude', jsonl(Array.from({ length: half }, (_, i) => native('native-' + i))))
  closes.push(f.close)
  for (let index = 0; index < half; index++) await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId, item: captured(f.session.agentSessionId, 'captured-' + index) })
  for (let index = 0; index < unrelated; index++) await f.store.compareAndSwap(null, { ...f.session, agentSessionId: 'unrelated-session-' + index,
    run: { runId: 'unrelated-run-' + index }, nativeHandle: { ...f.session.nativeHandle!, sessionId: 'unrelated-native-' + index } as typeof f.session.nativeHandle })
  const { rpc, ref } = await localReader(f)
  const read = (input: ConversationTimelineReadInput) => rpc.call('agent.conversation.inspect', input)
  const options = { ...ref, limit: 100, maxBytes: 4 * 1024 * 1024 }
  let snapshot: ConversationWindowSnapshot | undefined, cursor: string | undefined
  for (let sourcePage = 0; sourcePage < sourcePages; sourcePage++) {
    let assembly: ConversationWindowAssembly | undefined
    for (let fragment = 0; fragment < 200; fragment++) {
      const page = cursor ? await read({ ...options, cursor }) : await settledConversationOpening(read, options)
      const result = consumeConversationWindowPage(page, assembly)
      if (result.kind === 'complete') { snapshot = result.snapshot; break }
      assembly = result.pending; expect(page.nextCursor).toBeTruthy(); cursor = page.nextCursor!
    }
    expect(snapshot).toBeTruthy()
    if (!snapshot!.window.navigation.older) break
    cursor = snapshot!.window.navigation.older
  }
  expect(snapshot!.units.flatMap(unit => unit.records)).toHaveLength(Math.min(total, sourcePages * 200))
  return { ...f, rpc, ref, snapshot: snapshot! }
}

it('opens the same latest page in bounded work and replays it without rereading or measuring original bodies', async () => {
  const pageSize = 20, latest = Array.from({ length: pageSize }, (_, index) => native(`latest-${index}`, 'Original body 中🙂. '.repeat(72)))
  const coldByteCounts: number[] = []
  for (const total of [100, 1000]) {
    const prefix = Array.from({ length: total - pageSize }, (_, index) => native(`earlier-${index}`, 'Earlier body. '.repeat(110)))
    const f = await nativeHistoryFixture('claude', jsonl([...prefix, ...latest])); closes.push(f.close)
    const { rpc, ref } = await localReader(f), input = { ...ref, limit: pageSize, maxBytes: 256 * 1024 }
    const cold = probe(); Reflect.set(globalThis, '__amuxConversationCost', cold)
    const coldStart = performance.now()
    const first = await rpc.call('agent.conversation.inspect', input)
    const page = first.window.itemCount ? first : await settledConversationOpening(request => request.cursor
      ? rpc.call('agent.conversation.inspect', request) : Promise.resolve(first), input)
    const coldMs = performance.now() - coldStart
    expect(page.window.complete).toBe(true)
    expect(page.items.map(entry => entry.kind === 'item' && entry.item.records[0]?.original.item.id)).toEqual(latest.map(item => item.uuid).reverse())
    const accepted = consumeConversationWindowPage(page)
    if (accepted.kind !== 'complete') throw Error('The original latest page did not complete')
    coldByteCounts.push(cold.nativeBytes)
    const repeats = []
    for (let attempt = 0; attempt < 5; attempt++) {
      const warm = probe(); Reflect.set(globalThis, '__amuxConversationCost', warm)
      const warmStart = performance.now()
      const replay = await rpc.call('agent.conversation.inspect', { ...input, cursor: page.window.replay })
      repeats.push({ ...warm, elapsedMs: performance.now() - warmStart })
      expect(replay).toEqual(page)
    }
    samples.push({ phase: 'cold-and-replay', total, cold: { ...cold, elapsedMs: coldMs }, warm: repeats })
    expect(cold.nativeBytes).toBeGreaterThan(0)
    expect(cold.nativeBytes).toBeLessThan(256 * 1024)
    expect(cold.revisionCalls).toBeLessThanOrEqual(8 * pageSize)
    // Replays still validate the complete wire DTO at the transport boundaries.
    for (const warm of repeats) {
      expect(warm).toMatchObject({ nativeBytes: 0, navigationCalls: 0, wireMeasurements: 0, bodyMeasurements: 0 })
      expect(warm.revisionCalls).toBeLessThanOrEqual(4 * pageSize)
    }

    let snapshot = accepted.snapshot
    for (let index = 0; index < 3; index++) {
      await appendFile(f.path, jsonl([native(`later-${index}`)]))
      const delta = await rpc.call('agent.conversation.changes', { ...input, view: requestRelativeConversationView(snapshot.window.view!), checkpoint: snapshot.window.checkpoint })
      const updated = consumeConversationWindowPage(delta, undefined, snapshot)
      if (updated.kind !== 'complete') throw Error('The appended original did not complete')
      snapshot = updated.snapshot
    }
    await expect(rpc.call('agent.conversation.inspect', { ...input, cursor: page.window.replay })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
    const original = accepted.snapshot.units[0]!.records[0]!
    const reopened = await rpc.call('agent.conversation.inspect', { ...input, record: original.reference! })
    expect(reopened.items).toContainEqual(expect.objectContaining({ kind: 'item', item: expect.objectContaining({ records: expect.arrayContaining([
      expect.objectContaining({ reference: original.reference, revision: original.revision, original: original.original })
    ]) }) }))
  }
  expect(coldByteCounts[1]).toBe(coldByteCounts[0])
})

it.each([[16, 0], [16, 32], [104, 32], [CONVERSATION_MAX_WINDOW_RECORDS, 32]] as const)('a %i-record public window with %i unrelated Sessions reuses the accepted body and reads a later append', async (total, unrelated) => {
  const f = await fixture(total, unrelated), cost = probe()
  Reflect.set(globalThis, '__amuxConversationCost', cost)
  const input = { ...f.ref, view: requestRelativeConversationView(f.snapshot.window.view!), checkpoint: f.snapshot.window.checkpoint,
    limit: 100, maxBytes: 64 * 1024 }
  expect(input.view).not.toBe(f.snapshot.window.view)
  const receipts: number[] = []
  let replay: string | undefined
  for (let n = 0; n < 2; n++) {
    const receipt = await f.rpc.call('agent.conversation.changes', input)
    expect(receipt.update, 'An unchanged read must not re-send the original bodies').toBe('unchanged')
    expect(receipt.items).toEqual([])
    expect(receipt.window.view).toBe(f.snapshot.window.view)
    expect(receipt.window.checkpoint).toEqual(f.snapshot.window.checkpoint)
    const result = consumeConversationWindowPage(receipt, undefined, f.snapshot)
    expect(result.kind === 'complete' && result.snapshot).toBe(f.snapshot)
    receipts.push(Buffer.byteLength(JSON.stringify(receipt)))
    replay = receipt.window.replay
  }
  expect(cost.revisionCalls, 'An unchanged read must not rebuild original event revisions').toBe(0)
  expect(cost.navigationCalls, 'An unchanged read must preserve accepted navigation without deriving it again').toBe(0)
  expect(cost.wireMeasurements, 'An unchanged read must measure zero original wire entries').toBe(0)
  expect(cost.bodyMeasurements, 'An unchanged read must measure zero original body sizes').toBe(0)
  const unchangedWork = { ...cost }
  const map = Array.prototype.map
  vi.spyOn(Array.prototype, 'map').mockImplementation(function (this: unknown[], callback: any, context?: unknown) {
    const result = map.call(this, callback, context) as any[], value = result[0]
    if (value && typeof value === 'object' && typeof value.id === 'string' && 'reference' in value && 'revision' in value && 'order' in value &&
      (value.source === 'native' || value.source === 'captured') && !('original' in value)) cost.locatorRecords += result.length
    return result
  })
  // Count actual Provider reads; Core may retain an exact native source without
  // traversing the public convenience methods for an unqualified current source.
  const provider = f.client.providers.get('claude')
  const pageRead = vi.spyOn(provider, 'readSessionHistoryPage'), changes = vi.spyOn(provider, 'readConversationChanges'), capturedRead = vi.spyOn(f.store, 'readCapturedHistory'), targets = vi.spyOn(f.store, 'readHistorySource'), all = vi.spyOn(f.store, 'load')
  await appendFile(f.path, jsonl([native('related-native-delta', 'Original delta body '.repeat(6000))]))
  const started = performance.now()
  let assembly: ConversationWindowAssembly | undefined, cursor: string | undefined, accepted: ConversationWindowSnapshot | undefined
  let bytes = 0, pages = 0, reused = 0, originalEntries = 0
  for (let fragment = 0; fragment < 200; fragment++) {
    const page = await f.rpc.call('agent.conversation.changes', { ...input, ...(cursor ? { cursor } : {}) })
    expect(page.update, 'The next read of the same cut must discover a newly appended original and retain the exact base').toEqual({
      kind: 'relative', base: { id: f.snapshot.window.id, revision: f.snapshot.window.revision }
    })
    for (const entry of page.items) {
      if (entry.kind === 'base') reused += entry.count
      else originalEntries++
    }
    bytes += Buffer.byteLength(JSON.stringify(page)); pages++
    const result = consumeConversationWindowPage(page, assembly, f.snapshot)
    if (result.kind === 'complete') { accepted = result.snapshot; break }
    assembly = result.pending; expect(page.nextCursor).toBeTruthy(); cursor = page.nextCursor!
  }
  const elapsedMs = performance.now() - started
  expect(accepted).toBeTruthy()
  expect(pages).toBeGreaterThan(1)
  expect(pages).toBeLessThanOrEqual(5)
  expect(bytes).toBeLessThan(235 * 1024)
  expect(reused).toBe(Math.min(total, CONVERSATION_MAX_WINDOW_RECORDS - 1))
  expect(originalEntries).toBeLessThanOrEqual(4)
  samples.push({ total, unrelated, unchangedReceiptBytes: receipts, unchangedWork, retainedAfter: accepted!.units.flatMap(unit => unit.records).length, wirePages: pages, wireBytes: bytes, reused, originalEntries, elapsedMs,
    ...cost, sourceCalls: { nativePage: pageRead.mock.calls.length, nativeChanges: changes.mock.calls.length, captured: capturedRead.mock.calls.length }, metadataTargets: [...new Set(targets.mock.calls.map(call => call[0]))], enumerations: all.mock.calls.length })
  const originalRecords = new Map(f.snapshot.units.flatMap(unit => unit.records).map(record => [record.id, record]))
  const afterRecords = accepted!.units.flatMap(unit => unit.records)
  expect(afterRecords).toHaveLength(Math.min(total + 1, CONVERSATION_MAX_WINDOW_RECORDS))
  const delta = afterRecords.find(record => record.original.item.id === 'related-native-delta')!
  expect(delta).toBeTruthy()
  expect(delta.original.kind === 'native' && delta.original.item.contentParts).toEqual([{ kind: 'text', text: 'Original delta body '.repeat(6000), contentEligibility: 'unconfirmed' }])
  for (const record of afterRecords) if (record !== delta) expect(record).toEqual(originalRecords.get(record.id))
  const originalUnits = new Map(f.snapshot.units.map(unit => [unit.event.id, unit]))
  expect(accepted!.units.filter(unit => unit === originalUnits.get(unit.event.id))).toHaveLength(reused)
  expect(accepted!.window.id).toBe(f.snapshot.window.id); expect(accepted!.scope).toEqual(f.snapshot.scope)
  expect(pageRead).not.toHaveBeenCalled(); expect(changes).toHaveBeenCalledTimes(1); expect(capturedRead).toHaveBeenCalledTimes(1)
  expect(targets.mock.calls.every(call => call[0] === f.session.agentSessionId)).toBe(true); expect(all).not.toHaveBeenCalled()
  expect(cost.navigationCalls, 'An immutable Snapshot needs one adjacency derivation across all wire fragments').toBe(1)
  expect(cost.locatorRecords, 'Discarded Batch locator copies are not consumed by the public frame').toBe(0)
  expect(cost.revisionCalls, 'An append must not compute event revisions for unchanged originals').toBeLessThanOrEqual(8)
  expect(cost.bodyMeasurements, 'Only the appended row and its new semantic unit need original body sizes').toBe(2)
  expect(cost.assemblyMeasurements, 'The consumer must measure only the new complete unit').toBe(1)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  const replayed = await f.rpc.call('agent.conversation.changes', { ...input, cursor: replay })
  expect(replayed).toMatchObject({ update: 'unchanged', items: [], checkpoint: input.checkpoint,
    window: { view: f.snapshot.window.view, revision: f.snapshot.window.revision, replay } })
  expect(() => consumeConversationWindowPage(replayed)).toThrow()
  expect(() => consumeConversationWindowPage(replayed, undefined, accepted)).toThrow()
  await expect(f.rpc.call('agent.conversation.changes', { ...input, view: f.snapshot.window.view!, cursor: replay })).rejects.toThrow()
  await expect(f.rpc.call('agent.conversation.changes', { ...input, agentSessionId: 'other-session', cursor: replay })).rejects.toThrow()
})

it('uses a signed relative older cursor and can reopen the same accepted result in complete mode', async () => {
  const f = await fixture(224, 0, 1)
  const older = f.snapshot.window.navigation.older
  expect(older).toBeTruthy()
  const input = { ...f.ref, cursor: requestRelativeConversationView(older!), preserveCurrent: true, limit: 100, maxBytes: 32 * 1024 }
  const first = await f.rpc.call('agent.conversation.inspect', input)
  expect(first.update).toEqual({ kind: 'relative', base: { id: f.snapshot.window.id, revision: f.snapshot.window.revision } })
  expect(first.items.some(entry => entry.kind === 'base')).toBe(true)
  expect(() => consumeConversationWindowPage(first)).toThrow()
  const replay = await f.rpc.call('agent.conversation.inspect', { ...input, cursor: first.window.replay, maxBytes: 24 * 1024 })
  expect(replay.update).toEqual(first.update)
  expect(replay.window.revision).toBe(first.window.revision)
  let page = first, assembled = consumeConversationWindowPage(page, undefined, f.snapshot)
  for (let step = 0; step < 20 && assembled.kind === 'pending'; step++) {
    expect(page.nextCursor).toBeTruthy()
    page = await f.rpc.call('agent.conversation.inspect', { ...input, cursor: page.nextCursor! })
    assembled = consumeConversationWindowPage(page, assembled.pending, f.snapshot)
  }
  if (assembled.kind !== 'complete') throw Error('Relative older frame did not complete')
  const accepted = assembled.snapshot
  expect(accepted.units).toHaveLength(224)
  const before = new Set(f.snapshot.units)
  expect(accepted.units.filter(unit => before.has(unit))).toHaveLength(200)
  expect(accepted.window.checkpoint).toEqual(f.snapshot.window.checkpoint)
  const open = { ...f.ref, view: accepted.window.view!, limit: 100, maxBytes: 1024 * 1024 }
  let full = await f.rpc.call('agent.conversation.inspect', open)
  expect(full.update).toBeUndefined()
  let recovered = consumeConversationWindowPage(full)
  for (let step = 0; step < 20 && recovered.kind === 'pending'; step++) {
    full = await f.rpc.call('agent.conversation.inspect', { ...f.ref, limit: 100, maxBytes: 1024 * 1024, cursor: full.nextCursor! })
    expect(full.update).toBeUndefined()
    recovered = consumeConversationWindowPage(full, recovered.pending)
  }
  if (recovered.kind !== 'complete') throw Error('Full recovery frame did not complete')
  expect(recovered.snapshot.units).toEqual(accepted.units)
  expect(recovered.snapshot.window.revision).toBe(accepted.window.revision)
})

it('delivers source coverage changes with only retained base ranges', async () => {
  const f = await fixture(16, 0)
  const original = f.snapshot
  const changed = async (base: ConversationWindowSnapshot) => {
    const page = await f.rpc.call('agent.conversation.changes', {
      ...f.ref, view: requestRelativeConversationView(base.window.view!), checkpoint: base.window.checkpoint, limit: 100
    })
    expect(page.update).toMatchObject({ kind: 'relative', base: { id: base.window.id, revision: base.window.revision } })
    expect(page.items).toEqual([{ kind: 'base', from: 0, count: 16 }])
    const result = consumeConversationWindowPage(page, undefined, base)
    if (result.kind !== 'complete') throw Error('The original coverage change did not complete')
    expect(result.snapshot.units.every((unit, index) => unit === original.units[index])).toBe(true)
    expect(result.snapshot.window.checkpoint).toEqual(base.window.checkpoint)
    return result.snapshot
  }
  await rename(f.path, f.path + '.retained')
  let missing: ConversationWindowSnapshot
  try { missing = await changed(original) }
  finally { await rename(f.path + '.retained', f.path) }
  expect(missing.coverage.find(source => source.source.kind === 'native')).toMatchObject({ current: 'unavailable' })
  const restored = await changed(missing)
  expect(restored.coverage.find(source => source.source.kind === 'native')).toMatchObject({ current: 'complete-through-cut', gaps: [] })
})

it('keeps a captured-only original readable across a Hosted connection and a later real captured append', async () => {
  const f = await nativeHistoryFixture('claude', ''); closes.push(f.close)
  const session = await f.store.readMetadata(f.session.agentSessionId)
  await f.store.compareAndSwap(session!, { ...session!, nativeHandle: undefined })
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const append = (id: string) => f.store.applyTimelineMutation({ type: 'append', agentSessionId: ref.agentSessionId, item: captured(ref.agentSessionId, id) })
  await append('original-captured')
  const owner = new AgentMuxHostedRuntimeService(f.client, f.storePath, () => ({ runtimeId: 'captured-runtime', ownerInstanceId: 'captured-owner',
    protocolVersion: 2, processId: process.pid, availability: 'connected', ctxmux: null }))
  closes.push(() => owner.dispose())
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), hostedRuntime: () => owner,
    http: { host: '127.0.0.1', port: 0, token: 'captured-test-token' }, coreClients: () => [{ hostId: 'local', client: f.client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'http', url: `http://127.0.0.1:${server.httpAddress!.port}/`, token: 'captured-test-token' } })
  closes.push(() => rpc.dispose())
  const hosted = await connectHostedAgentMux({ rpc, connectOnDemand: true, expectedRuntimeId: 'captured-runtime' })
  closes.push(() => hosted.dispose())
  const original = consumeConversationWindowPage(await hosted.readAgentConversation(ref))
  if (original.kind !== 'complete') throw Error('The one captured original did not fit')
  const base = original.snapshot, view = base.window.view!
  expect(base.coverage).toContainEqual(expect.objectContaining({ source: expect.objectContaining({ kind: 'native-unavailable' }), current: 'unavailable' }))
  const input = { ...ref, checkpoint: base.window.checkpoint, view: requestRelativeConversationView(view) }
  const receipt = await hosted.readConversationChanges(input)
  expect(receipt).toMatchObject({ update: 'unchanged', items: [], coverage: base.coverage, window: { view } })
  expect(consumeConversationWindowPage(receipt, undefined, base)).toEqual({ kind: 'complete', snapshot: base })
  await append('later-captured')
  const changed = await hosted.readConversationChanges(input)
  expect(changed.update).toMatchObject({ kind: 'relative' })
  const snapshot = consumeConversationWindowPage(changed, undefined, base)
  expect(snapshot.kind === 'complete' && snapshot.snapshot.units.flatMap(unit => unit.records.map(record => record.original.item.id))).toEqual(['later-captured', 'original-captured'])
  const legacy = await hosted.readConversationChanges({ ...ref, view: changed.window.view!, checkpoint: changed.checkpoint })
  expect(legacy.update).toBeUndefined()
  expect(legacy.items).toHaveLength(2)
  await f.store.applyTimelineMutation({ type: 'update', agentSessionId: ref.agentSessionId, itemId: 'original-captured',
    updatedAt: _followupFixtureEpoch(0, 0, 2), content: 'Original captured identity at its later revision' })
  const revised = await hosted.readConversationChanges({ ...ref, view: requestRelativeConversationView(legacy.window.view!), checkpoint: legacy.checkpoint })
  expect(revised.update).toMatchObject({ kind: 'relative' })
  expect(revised.items).toContainEqual(expect.objectContaining({ kind: 'item', item: expect.objectContaining({ records: [
    expect.objectContaining({ original: expect.objectContaining({ item: expect.objectContaining({ id: 'original-captured', content: 'Original captured identity at its later revision' }) }) })
  ] }) }))

  const cut = revised.checkpoint
  const fixedInput = { ...ref, checkpoint: cut, through: cut }
  await expect(hosted.readConversationChanges({ ...fixedInput, view: requestRelativeConversationView(revised.window.view!) })).rejects.toThrow()
  const cli = await conversationReaderCli(f.root); closes.push(cli.close)
  const output = await cli.run(['agent', 'conversation', 'changes', '--input', '-'], JSON.stringify(fixedInput))
  expect(output.code, output.stderr || output.stdout).toBe(0)
  expect(JSON.parse(output.stdout).result).toMatchObject({ checkpoint: cut, items: [], more: false })
  expect(JSON.parse(output.stdout).result.update).toBeUndefined()
  const opening = await cli.run(['agent', 'conversation', 'inspect', '--input', '-'], JSON.stringify(ref))
  expect(opening.code, opening.stderr || opening.stdout).toBe(0)
  const cliBase = consumeConversationWindowPage(JSON.parse(opening.stdout).result)
  if (cliBase.kind !== 'complete') throw Error('Compiled CLI original window did not complete')
  await append('compiled-cli-append')
  const relative = await cli.run(['agent', 'conversation', 'changes', '--input', '-'], JSON.stringify({
    ...ref, view: requestRelativeConversationView(cliBase.snapshot.window.view!), checkpoint: cliBase.snapshot.window.checkpoint
  }))
  expect(relative.code, relative.stderr || relative.stdout).toBe(0)
  const response = JSON.parse(relative.stdout).result
  expect(response.update).toMatchObject({ kind: 'relative' })
  expect(response.items).toContainEqual({ kind: 'base', from: 0, count: 2 })
  const fromCli = consumeConversationWindowPage(response, undefined, cliBase.snapshot)
  expect(fromCli.kind === 'complete' && fromCli.snapshot.units.flatMap(unit => unit.records).map(record => record.original.item.id))
    .toContain('compiled-cli-append')
})
