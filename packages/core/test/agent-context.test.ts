import { fixtureClock, fixtureDay, fixturePath } from './helpers/fixture-values.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { appendFile, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxFileAgentSessionStore, sessionHistoryMetadata } from '../src/agent-session-store.js'
import { normalizeSessionHistoryMetadata, type AgentSessionHistoryMetadata } from '../src/index.js'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'
import type { CtxmuxRunAdapter } from '../src/ctxmux-run-adapter.js'
import type { AgentContextPage, AgentContextParams } from '../src/agent-context.js'
import { AgentMuxError } from '../src/errors.js'
import { nativeHistoryFixture, jsonl } from './fixtures/native-history-session.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'

const close: Array<() => Promise<void>> = []
const roots: string[] = []
afterEach(async () => {
  const failures: unknown[] = []
  for (const cleanup of close.splice(0).reverse()) { try { await cleanup() } catch (error) { failures.push(error) } }
  vi.restoreAllMocks()
  const removed = []
  for (const root of roots.splice(0)) {
    try { await stat(root); failures.push(new Error('Private Context root remains: ' + root)) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') removed.push(root); else failures.push(error) }
  }
  if (process.env.AGENTMUX_CONTEXT_FACTS) await appendFile(process.env.AGENTMUX_CONTEXT_FACTS, JSON.stringify({
    test: expect.getState().currentTestName, removedRoots: removed, cleanupErrors: failures.map(String) }) + '\n')
  if (failures.length) throw new AggregateError(failures, 'Context private resource cleanup failed')
})
const fullText = 'Original complete context 中\n'.repeat(4000) + 'END-OF-LONG-ENTRY'
async function endpoint(provider: 'claude' | 'pi' = 'claude') {
  const f = await nativeHistoryFixture(provider, root => jsonl(provider === 'claude'
    ? [0, 1, 2].map(i => ({ sessionId: 'native-main', uuid: `native-${i}`, type: 'user', timestamp: `${fixtureDay(1)}T00:0${i}:00Z`, message: { role: 'user', content: i === 2 ? fullText : `Native ${i}` } }))
    : [{ type: 'session', version: 3, id: 'native-main', cwd: root, timestamp: fixtureDay(1) + "T" + fixtureClock(0, 0, 0) + "Z" },
      ...[0, 1, 2].map(i => ({ type: 'message', id: `native-${i}`, parentId: i === 0 ? null : `native-${i - 1}`, timestamp: `${fixtureDay(1)}T00:0${i}:00Z`, message: { role: 'user', content: i === 2 ? fullText : `Native ${i}` } }))]))
  close.push(f.close); roots.push(f.root)
  for (let i = 0; i < 3; i++) await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId, item: {
    id: `captured-${i}`, agentSessionId: f.session.agentSessionId, kind: 'user_message', status: 'complete', source: 'user',
    createdAt: i, updatedAt: i, title: 'Saved original input', content: i === 2 ? fullText : `Captured ${i}`, authorHuman: true } })
  const connect = vi.spyOn(f.client, 'connect')
  const socketPath = join(f.root, 'public.sock'), server = new AgentMuxControlServer({ socketPath, coreClients: () => [{ hostId: 'local', client: f.client }] })
  close.push(() => server.stop()); await server.start()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } }); close.push(() => rpc.dispose())
  return { ...f, socketPath, rpc, connect, input: { hostId: 'local', agentSessionId: f.session.agentSessionId, limit: 1 } }
}
it('reads only the requested durable Session when a recipient opens the original context', async () => {
  const f = await endpoint()
  const list = vi.spyOn(f.client, 'readAgentSessions')
  const exact = vi.spyOn(f.client, 'readAgentSession')
  const page = await f.rpc.call('agent.context', f.input)
  expect(page.session?.agentSessionId).toBe(f.input.agentSessionId)
  expect(exact).toHaveBeenCalledWith(f.input.agentSessionId)
  expect(list).not.toHaveBeenCalled()
  exact.mockResolvedValueOnce({ ...page.session!, hostId: 'another-host' })
  const changed = await f.rpc.call('agent.context', f.input)
  expect(changed.session).toBeNull()
  expect(changed.captured?.items[0]?.content).toBe(fullText)
})

it.each(['claude', 'pi'] as const)('unites every available %s source through the real durable owner and public client without truncating entries', async provider => {
  const f = await endpoint(provider), before = await readFile(f.storePath)
  const first = await f.rpc.call('agent.context', f.input)
  expect(first).toMatchObject({ hostId: 'local', agentSessionId: f.session.agentSessionId,
    descriptor: { state: 'active', history: { nativeHandle: f.session.nativeHandle } }, session: { run: f.session.run } })
  expect(first.captured).not.toBeNull(); expect(first.native).not.toBeNull()
  expect(first.captured!.items[0]!.content).toBe(fullText)
  expect(first.native!.items[0]!.contentParts).toEqual([{ kind: 'text', text: fullText, contentEligibility: 'unconfirmed' }])
  expect(first.unavailable.map(issue => issue.source)).toEqual(expect.arrayContaining(['status', 'runtime']))
  const captured = first.captured!.items.map(item => item.id), native = first.native!.items.map(item => item.id)
  let cursor = first.nextCursor
  for (let pages = 0; cursor !== null; pages++) {
    expect(pages).toBeLessThan(5)
    const page = await f.rpc.call('agent.context', { ...f.input, cursor })
    captured.push(...page.captured!.items.map(item => item.id)); native.push(...(page.native?.items ?? []).map(item => item.id)); cursor = page.nextCursor
  }
  expect(captured.sort()).toEqual(['captured-0', 'captured-1', 'captured-2'])
  expect(native.sort()).toEqual(['native-0', 'native-1', 'native-2'])
  expect(await readFile(f.storePath)).toEqual(before)
  expect(f.connect).not.toHaveBeenCalled(); for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})
it('preserves captured work and full unavailable diagnostics when the native owner fails', async () => {
  const f = await endpoint(), before = await readFile(f.storePath), diagnostic = 'Original native file unavailable '.repeat(2000)
  vi.spyOn(f.client, 'sessionHistoryPage').mockRejectedValue(Object.assign(new Error(diagnostic), { code: 'PRIVATE_NATIVE_UNAVAILABLE' }))
  const page = await f.rpc.call('agent.context', { ...f.input, limit: 30 })
  expect(page.captured!.items.map(item => item.id)).toEqual(['captured-0', 'captured-1', 'captured-2'])
  expect(page.native).toBeNull(); expect(page.unavailable.find(issue => issue.source === 'native')!.message).toBe(diagnostic)
  expect(await readFile(f.storePath)).toEqual(before); for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})
it('retains the original context source while exposing a different observed native identity', async () => {
  const f = await endpoint(), observedNativeHandle = { kind: 'provider' as const, providerId: 'claude', sessionId: 'observed-other' }
  // Context retains diagnostics supplied by its original owner. This borrowed
  // metadata tests that read contract without introducing a new Store binding.
  const originalSources = await f.client.sessionHistorySources()
  const sources = originalSources.map(source => ({ ...source, history: { ...source.history!, observedNativeHandle } }))
  const borrowed = new Proxy(f.client, { get(target, property) {
    if (property === 'sessionHistorySources') return async () => sources
    const value = Reflect.get(target, property, target)
    return typeof value === 'function' ? value.bind(target) : value
  } })
  const service = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'local', client: borrowed }] })
  const outcome = await service.call('agent.context', f.input).then(page => ({ page }), error => ({ error }))
  expect(outcome).not.toHaveProperty('error')
  if ('error' in outcome) throw outcome.error
  const page = outcome.page
  expect(page.descriptor.history).toMatchObject({ nativeHandle: f.session.nativeHandle, observedNativeHandle })
  expect(page.session?.nativeHandle).toEqual(f.session.nativeHandle)
  expect(page.native?.source.nativeSessionId).toBe(f.session.nativeHandle!.sessionId)
  expect(() => parseRpcNativeResult('agent.context', page, f.input)).not.toThrow()
  expect(() => parseRpcNativeResult('agent.context', { ...page, descriptor: { ...page.descriptor,
    history: { ...page.descriptor.history, observedNativeHandle: { ...observedNativeHandle, providerId: 'another-provider' } } } }, f.input))
    .toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
  expect(f.connect).not.toHaveBeenCalled()
})
it('keeps already admitted readable sources when their final metadata observation is unavailable', async () => {
  const f = await endpoint(), sources = await f.client.sessionHistorySources(), metadata = vi.fn().mockResolvedValueOnce(sources).mockRejectedValueOnce(new Error('Final durable metadata read unavailable'))
  const borrowed = new Proxy(f.client, { get(target, property) {
    if (property === 'sessionHistorySources') return metadata
    const value = Reflect.get(target, property, target)
    return typeof value === 'function' ? value.bind(target) : value
  } })
  const service = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'local', client: borrowed }] })
  const page = await service.call('agent.context', f.input)
  expect(page.captured!.items[0]!.content).toBe(fullText); expect(page.native!.items[0]!.contentParts).toEqual([{ kind: 'text', text: fullText, contentEligibility: 'unconfirmed' }])
  expect(page.unavailable).toEqual(expect.arrayContaining([expect.objectContaining({ source: 'session', message: 'Final durable metadata read unavailable' })]))
  expect(() => parseRpcNativeResult('agent.context', page, f.input)).not.toThrow()
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})
it('reads retained original sources through fresh durable instances after retirement', async () => {
  const f = await endpoint()
  const reservation = { kind: 'stop' as const, reservationId: 'context-retire', ownerId: 'context-owner', ownerPid: process.pid,
    agentSessionId: f.session.agentSessionId, expectedRun: f.session.run, operationId: 'context-retire-operation', expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'private-unconnected', operationKey: 'context-stop', runId: f.session.run.runId } }
  await f.store.reserveLifecycle(reservation); await f.store.commitLifecycle(reservation, null)
  const client = new AgentMuxClient({ store: new AgentMuxFileAgentSessionStore(f.storePath) }); close.push(() => client.dispose())
  const service = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'local', client }] })
  const page = await service.call('agent.context', { ...f.input, limit: 30 })
  expect(page.descriptor.state).toBe('retired'); expect(page.session).toBeNull(); expect(page.status).toBeNull()
  expect(page.captured!.items).toHaveLength(3); expect(page.native!.items).toHaveLength(3)
  expect(() => parseRpcNativeResult('agent.context', page, { ...f.input, limit: 30 })).not.toThrow()
})
it('binds cursor to exact Host, Session and native locator, and validates strict source payloads', async () => {
  const f = await endpoint(), page = await f.rpc.call('agent.context', f.input), cursor = page.nextCursor!
  await expect(f.rpc.call('agent.context', { ...f.input, hostId: 'another-host', cursor })).rejects.toMatchObject({ code: 'UNKNOWN_HOST' })
  await expect(f.rpc.call('agent.context', { ...f.input, agentSessionId: 'private', cursor })).rejects.toMatchObject({ code: 'UNKNOWN_AGENT_SESSION' })
  const decode = (change: Record<string, unknown>) => Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(cursor, 'base64url').toString()), ...change })).toString('base64url')
  const wrongCursor = await f.rpc.call('agent.context', { ...f.input, cursor: decode({ agentSessionId: 'wrong-original' }) }).then(() => null, error => error)
  expect(wrongCursor).toMatchObject({ code: 'AGENT_CONTEXT_SOURCE_CHANGED' })
  await expect(f.rpc.call('agent.context', { ...f.input, source: 'native' } as any)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  await expect(f.rpc.call('agent.context', { ...f.input, limit: 0 })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  for (const bad of [{ ...page, hostId: 'wrong-host' }, { ...page, descriptor: { ...page.descriptor, agentSessionId: 'wrong-original' } },
    { ...page, session: { ...page.session, nativeHandle: { ...page.session!.nativeHandle, sessionId: 'another-fork' } } },
    { ...page, session: { ...page.session, workspacePath: fixturePath("different-original-source") } },
    { ...page, sourceHostId: 'another-owner' },
    { ...page, native: { ...page.native, source: { providerId: 'claude', nativeSessionId: 'fork' } } },
    { ...page, native: { ...page.native, items: [{ ...page.native!.items[0], untrustedExtra: true }] } },
    { ...page, unavailable: [{ source: 'native', code: 'UNKNOWN', message: 'unavailable', recovery: 'retry', healthy: false }] }]) {
    expect(() => parseRpcNativeResult('agent.context', bad, f.input)).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  }
  const fresh = await f.rpc.call('agent.context', f.input)
  await f.store.compareAndSwap(f.session, { ...f.session, nativeHandle: { ...f.session.nativeHandle!, sessionId: 'different-native' }, updatedAt: 2 })
  await expect(f.rpc.call('agent.context', { ...f.input, cursor: fresh.nextCursor! })).rejects.toMatchObject({ code: 'AGENT_CONTEXT_SOURCE_CHANGED' })
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})
it('keeps the original captured window readable while the healthy owner appends and updates work', async () => {
  const f = await endpoint(), first = await f.rpc.call('agent.context', f.input)
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId, item: {
    id: 'new-after-context', agentSessionId: f.session.agentSessionId, kind: 'user_message', status: 'complete', source: 'user', createdAt: 10, updatedAt: 10, title: 'New work', content: 'New original work continues' } })
  await f.store.applyTimelineMutation({ type: 'update', agentSessionId: f.session.agentSessionId, itemId: 'captured-1', updatedAt: 11, content: 'Original work completed during read', status: 'complete' })
  const second = await f.rpc.call('agent.context', { ...f.input, cursor: first.nextCursor! })
  expect(second.captured!.items.map(item => [item.id, item.content])).toEqual([['captured-1', 'Original work completed during read']])
  expect(second.captured!.revision).toBeGreaterThan(first.captured!.revision)
  const third = await f.rpc.call('agent.context', { ...f.input, cursor: second.nextCursor! })
  expect(third.captured!.items.map(item => item.id)).toEqual(['captured-0']); expect(third.nextCursor).toBeNull()
  expect((await f.rpc.call('agent.context', { ...f.input, limit: 30 })).captured!.items.map(item => item.id)).toEqual(['captured-0', 'captured-1', 'captured-2', 'new-after-context'])
  for (const control of f.controls) expect(control).not.toHaveBeenCalled(); expect(f.connect).not.toHaveBeenCalled()
})
it.each(['anchor-removed', 'reordered'] as const)('refuses a %s captured source window through the actual durable store', async change => {
  const f = await endpoint(), first = await f.rpc.call('agent.context', f.input), timeline = await f.client.sessionTimeline(f.session.agentSessionId)
  // Inject a missing or reordered head into this fixture's current SQLite window. Keep the original versions intact.
  const stream = timeline.stream!
  expect(stream.positions.map(row => row.id)).toEqual(['captured-0', 'captured-1', 'captured-2'])
  const [firstHead, secondHead, anchor] = stream.positions
  const db = new DatabaseSync(f.storePath)
  try {
    if (change === 'anchor-removed') {
      const removed = db.prepare('DELETE FROM captured_record_heads WHERE session_id=? AND epoch=? AND record_id=?')
        .run(timeline.agentSessionId, stream.epoch, anchor!.id)
      expect(removed.changes).toBe(1)
    } else {
      // Use a free position while swapping the two unique original slots.
      const move = db.prepare('UPDATE captured_record_heads SET first_sequence=? WHERE session_id=? AND epoch=? AND record_id=?')
      db.exec('BEGIN')
      expect(move.run(-1, timeline.agentSessionId, stream.epoch, firstHead!.id).changes).toBe(1)
      expect(move.run(firstHead!.firstSequence, timeline.agentSessionId, stream.epoch, secondHead!.id).changes).toBe(1)
      expect(move.run(secondHead!.firstSequence, timeline.agentSessionId, stream.epoch, firstHead!.id).changes).toBe(1)
      db.exec('COMMIT')
    }
  } finally { db.close() }
  const items = change === 'anchor-removed' ? timeline.items.slice(0, -1) : [timeline.items[1]!, timeline.items[0]!, timeline.items[2]!]
  const unavailable = await f.rpc.call('agent.context', { ...f.input, cursor: first.nextCursor! }).then(() => null, error => error)
  expect(unavailable).toMatchObject({ code: 'AGENT_CONTEXT_SOURCE_CHANGED' })
  expect((await f.rpc.call('agent.context', { ...f.input, limit: 30 })).captured!.items.map(item => item.id)).toEqual(items.map(item => item.id))
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})
it('routes an exact configured remote Host through its original forwardRpc namespace', async () => {
  const f = await endpoint(), remote = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'local', client: f.client }] })
  const forward = vi.fn((method: any, params: any, context: any) => remote.call(method, params, context))
  const service = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'configured-remote', client: Object.assign(Object.create(f.client), { forwardRpc: forward }) }] })
  const input = { ...f.input, hostId: 'configured-remote' }, page = await service.call('agent.context', input)
  expect(forward.mock.calls[0]![1]).toMatchObject({ hostId: 'local', agentSessionId: f.session.agentSessionId })
  expect(page.hostId).toBe('configured-remote'); expect(page.sourceHostId).toBe('local'); expect(page.descriptor.hostId).toBe('local'); expect(page.session!.hostId).toBe('local')
  expect(() => parseRpcNativeResult('agent.context', page, input)).not.toThrow()
  const next = await service.call('agent.context', { ...input, cursor: page.nextCursor! })
  expect(next.captured!.items[0]!.id).toBe('captured-1'); expect(next.native!.items[0]!.id).toBe('native-1')
  const aliases = new AgentMuxRpcService({ coreClients: () => ['configured-remote', 'different-route'].map(hostId => ({ hostId, client: Object.assign(Object.create(f.client), { forwardRpc: forward }) })) })
  const wrongRoute = await aliases.call('agent.context', { ...input, hostId: 'different-route', cursor: page.nextCursor! }).then(() => null, error => error)
  expect(wrongRoute).toMatchObject({ code: 'AGENT_CONTEXT_SOURCE_CHANGED' })
})
it('actual compiled CLI consumes the same full public owner and meaningful failures', async () => {
  const f = await endpoint(), cli = process.env.AGENTMUX_TEST_OBJECT_CLI ?? join(import.meta.dirname, '../bin/amux')
  const invoke = async (args: string[]) => promisify(execFile)(process.execPath, [cli, '--endpoint', `unix:${f.socketPath}`, 'agent', 'context', ...args], {
    env: objectCliEnvironment(f.root), timeout: 15_000, maxBuffer: 4 * 1024 * 1024 })
  const target = ['--host', 'local', '--session', f.session.agentSessionId]
  const args = [...target, '--limit', '1']
  const initial = JSON.parse((await invoke(args)).stdout)
  expect(initial).toMatchObject({ ok: true, operation: 'agent.context', result: { hostId: 'local', agentSessionId: f.session.agentSessionId } })
  expect(initial.result.captured.items[0].content).toBe(fullText)
  expect(initial.result.native.items[0].contentParts[0].text).toBe(fullText)
  const cursor = ['--cursor', initial.result.nextCursor]
  const oversized = await invoke([...target, '--limit', '101', ...cursor]).then(() => null, error => error)
  expect(oversized.code).toBe(1)
  expect(JSON.parse(oversized.stderr).error).toMatchObject({ code: 'INVALID_CONTROL_REQUEST',
    message: 'Context limit (--limit) must be an integer from 1 to 100 entries per source (default 30). Continue with nextCursor on the same Host and Session.' })
  const second = JSON.parse((await invoke([...args, ...cursor])).stdout)
  expect(second.result).toMatchObject({ hostId: 'local', agentSessionId: f.session.agentSessionId, session: { run: f.session.run } })
  expect(second.result.captured.items[0].id).toBe('captured-1'); expect(second.result.native.items[0].id).toBe('native-1')
  await rm(f.path)
  const partial = JSON.parse((await invoke(args)).stdout)
  expect(partial.result.captured.items[0].content).toBe(fullText)
  expect(partial.result.unavailable).toEqual(expect.arrayContaining([expect.objectContaining({ source: 'native' })]))
  const failure = await invoke(['--host', 'wrong', '--session', f.session.agentSessionId]).then(() => null, error => error)
  expect(failure.code).toBe(1); expect(JSON.parse(failure.stderr).error.code).toBe('UNKNOWN_HOST')
  const sourceChoice = await invoke([...args, '--source', 'native']).then(() => null, error => error)
  expect(sourceChoice.code).toBe(1); expect(JSON.parse(sourceChoice.stderr).error.code).toBe('INVALID_CLI_ARGUMENT')
  for (const control of f.controls) expect(control).not.toHaveBeenCalled(); expect(f.connect).not.toHaveBeenCalled()
})
it('preserves original sourceDevice and sourceChannel through durable context, public Unix and actual CLI', async () => {
  const f = await endpoint(), sourceDevice = { hostId: 'original-writing-host', deviceId: 'original-device-id', name: 'Original device' }, sourceChannel = 'cli' as const
  const original = { id: 'captured-attributed', agentSessionId: f.session.agentSessionId, kind: 'user_message' as const, status: 'complete' as const,
    source: 'user' as const, createdAt: 10, updatedAt: 10, title: 'Original attributed input', content: 'Full attributed original work', authorHuman: true,
    sourceDevice, sourceChannel }
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId, item: original })
  const durable = new AgentMuxFileAgentSessionStore(f.storePath)
  expect((await durable.loadTimeline(f.session.agentSessionId)).items.at(-1)).toEqual(original)
  const observed = await f.rpc.call('agent.context', { ...f.input, limit: 30 }).then(page => ({ page }), error => ({ error }))
  expect(observed).not.toHaveProperty('error')
  if ('error' in observed) throw observed.error
  const page = observed.page
  expect(page.captured!.items.find(item => item.id === original.id)).toEqual(original)
  const cli = process.env.AGENTMUX_TEST_OBJECT_CLI ?? join(import.meta.dirname, '../bin/amux')
  const output = await promisify(execFile)(process.execPath, [cli, '--endpoint', `unix:${f.socketPath}`, 'agent', 'context', '--host', 'local', '--session', f.session.agentSessionId], {
    env: objectCliEnvironment(f.root), timeout: 15_000, maxBuffer: 4 * 1024 * 1024 })
  expect(JSON.parse(output.stdout).result.captured.items.find((item: { id: string }) => item.id === original.id)).toEqual(original)
  for (const attribution of [
    { sourceDevice: { ...sourceDevice, deviceId: 42 }, sourceChannel },
    { sourceDevice: { ...sourceDevice, privateToken: 'not-public-metadata' }, sourceChannel },
    { sourceDevice, sourceChannel: 42 },
    { sourceDevice, sourceChannel: 'unknown-channel' }
  ]) {
    const bad = { ...page, captured: { ...page.captured!, items: [{ ...original, ...attribution }] } }
    expect(() => parseRpcNativeResult('agent.context', bad, { ...f.input, limit: 30 })).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  }
  for (const control of f.controls) expect(control).not.toHaveBeenCalled(); expect(f.connect).not.toHaveBeenCalled()
})


async function metadataEndpoint(provider: 'claude' | 'pi', retired = false) {
  const f = await endpoint(provider)
  const stored = { ...f.session,
    creation: { createOperationId: 'original-create', initialPrompt: 'not-requested' as const, agentMuxContext: 'confirmed' as const,
      createdRun: { runId: 'original-birth-run' }, createdBy: { agentSessionId: 'creator-ancestor', run: { runId: 'creator-run' }, owner: { kind: 'local' as const } },
      intentDigest: 'a'.repeat(64) },
    forkedFrom: { agentSessionId: 'fork-ancestor', expectedRun: { runId: 'ancestor-run' },
      expectedNativeHandle: { kind: 'provider' as const, providerId: provider, sessionId: 'ancestor-native' } },
    toolExecution: { bindingId: 'original-tools', resourceHostId: 'tool-host', resourceRuntimeId: 'tool-runtime', workspacePath: join(f.root, 'tools') } }
  await f.store.compareAndSwap(f.session, stored)
  const persisted = await f.client.readAgentSession(stored.agentSessionId)
  expect(persisted).not.toBeNull()
  if (!persisted) throw new Error('Original stored metadata is unavailable')
  expect(persisted.creation).toEqual(stored.creation)
  expect(persisted.forkedFrom).toEqual(stored.forkedFrom)
  expect(persisted.toolExecution).toEqual(stored.toolExecution)
  const expected = sessionHistoryMetadata(stored)
  expect(expected.creation).toEqual(stored.creation)
  expect(expected.forkedFrom).toEqual(stored.forkedFrom)
  expect(expected.toolExecution).toEqual(stored.toolExecution)
  const publicMetadata: AgentSessionHistoryMetadata = normalizeSessionHistoryMetadata(expected as unknown)
  expect(publicMetadata).toEqual(expected)
  if (!retired) return { ...f, expected }
  const reservation = { kind: 'stop' as const, reservationId: 'metadata-retire', ownerId: 'metadata-owner', ownerPid: process.pid,
    agentSessionId: stored.agentSessionId, expectedRun: stored.run, operationId: 'metadata-retire-operation', expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'private-unconnected', operationKey: 'metadata-stop', runId: stored.run.runId } }
  await f.store.reserveLifecycle(reservation); await f.store.commitLifecycle(reservation, null)
  const client = new AgentMuxClient({ store: new AgentMuxFileAgentSessionStore(f.storePath) }); close.push(() => client.dispose())
  const connect = vi.spyOn(client, 'connect'), kernel = (client as unknown as { kernel: CtxmuxRunAdapter }).kernel
  const controls = [...f.controls, ...['start', 'input', 'resize', 'stop', 'attach', 'status'].map(name => vi.spyOn(kernel, name as 'start'))]
  const socketPath = join(f.root, 'retired.sock'), server = new AgentMuxControlServer({ socketPath, coreClients: () => [{ hostId: 'local', client }] })
  close.push(() => server.stop()); await server.start()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } }); close.push(() => rpc.dispose())
  return { ...f, expected, rpc, socketPath, connect, controls }
}

it.each(['claude', 'pi'] as const)('history metadata: %s active and retired original fields survive FileStore, Unix and compiled CLI', async provider => {
  for (const retired of [false, true]) {
    const f = await metadataEndpoint(provider, retired), before = await f.bytes()
    const input = { ...f.input, limit: 30 }
    const observed = await f.rpc.call('agent.context', input).then(page => ({ page }), error => ({ error }))
    expect(observed).not.toHaveProperty('error')
    if ('error' in observed) throw observed.error
    const page = observed.page
    expect(page.descriptor.history).toEqual(f.expected)
    expect(page.descriptor.state).toBe(retired ? 'retired' : 'active')
    expect(page.captured!.items.at(-1)!.content).toBe(fullText)
    expect(page.native, JSON.stringify(page.unavailable)).not.toBeNull()
    expect(page.native!.items.at(-1)!.contentParts).toEqual([{ kind: 'text', text: fullText, contentEligibility: 'unconfirmed' }])
    expect(JSON.stringify(page.descriptor.history)).not.toContain('private-token')
    expect(page.descriptor.history).not.toHaveProperty('hookBindingId')
    expect(page.descriptor.history!.creation!.createdRun).not.toEqual(f.session.run)
    expect(page.descriptor.history!.forkedFrom!.agentSessionId).not.toBe(f.session.agentSessionId)
    const cli = process.env.AGENTMUX_TEST_OBJECT_CLI ?? join(import.meta.dirname, '../bin/amux')
    const output = await promisify(execFile)(process.execPath, [cli, '--endpoint', `unix:${f.socketPath}`, 'agent', 'context', '--host', 'local', '--session', f.session.agentSessionId], {
      env: objectCliEnvironment(f.root), timeout: 15_000, maxBuffer: 4 * 1024 * 1024 })
    const response = JSON.parse(output.stdout)
    expect(response.ok).toBe(true); expect(response.result.descriptor.history).toEqual(f.expected)
    expect(response.result.captured.items.at(-1).content).toBe(fullText)
    expect(response.result.native.items.at(-1).contentParts).toEqual([{ kind: 'text', text: fullText, contentEligibility: 'unconfirmed' }])
    expect(await f.bytes()).toEqual(before)
    for (const control of f.controls) expect(control).not.toHaveBeenCalled(); expect(f.connect).not.toHaveBeenCalled()
  }
})

it.each(['creation', 'forkedFrom', 'toolExecution'] as const)('history metadata: rejects malformed %s and unknown metadata through the original decoder', async field => {
  const f = await metadataEndpoint('claude', true), input = { ...f.input, limit: 30 }
  const page = await f.rpc.call('agent.context', input)
  const value = f.expected[field]!
  const malformed: unknown[] = [null, false, 1, [], { ...value, extra: 'not-public' }]
  if (field === 'creation') malformed.push(
    { ...value, initialPrompt: ['confirmed'] }, { ...value, agentMuxContext: ['confirmed'] },
    { ...value, failure: { step: ['session-commit'], code: 'original', message: 'Not a literal step' } },
    { ...value, createdRun: { runId: 1 } }, { ...value, createdBy: { agentSessionId: 'ancestor', run: { runId: 'original' }, owner: { kind: 'unknown' } } },
    { ...value, createdRun: { runId: 'original', secret: 'not-public' } })
  if (field === 'forkedFrom') malformed.push({ ...value, expectedRun: { runId: 1 } },
    { ...value, expectedNativeHandle: { kind: 'provider', providerId: 'claude', sessionId: false } },
    { ...value, expectedNativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'ancestor', secret: 'not-public' } })
  if (field === 'toolExecution') malformed.push({ ...value, resourceRuntimeId: [] }, { ...value, bindingId: '' }, { ...value, workspacePath: { path: f.root } })
  expect(malformed.length).toBeGreaterThan(5)
  for (const metadata of malformed) expect(() => parseRpcNativeResult('agent.context', { ...page, descriptor: { ...page.descriptor,
    history: { ...page.descriptor.history, [field]: metadata } } }, input)).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  for (const history of [{ ...f.expected, hookToken: 'not-public' }, { ...f.expected, nativeHandle: { ...f.expected.nativeHandle, providerId: 'foreign' } },
    { ...f.expected, previousNativeHandle: { kind: 'acp', adapterId: 'not-provider', sessionId: 'wrong-source' } }]) {
    expect(() => parseRpcNativeResult('agent.context', { ...page, descriptor: { ...page.descriptor, history } }, input))
      .toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  }
})

async function contextCli(f: Awaited<ReturnType<typeof endpoint>>, input: AgentContextParams): Promise<AgentContextPage> {
  const cli = process.env.AGENTMUX_TEST_OBJECT_CLI ?? join(import.meta.dirname, '../bin/amux')
  const output = await promisify(execFile)(process.execPath, [cli, '--endpoint', `unix:${f.socketPath}`, 'agent', 'context',
    '--host', input.hostId, '--session', input.agentSessionId, '--limit', String(input.limit ?? 30),
    ...(input.cursor === undefined ? [] : ['--cursor', input.cursor])], {
    env: objectCliEnvironment(f.root), timeout: 15_000, maxBuffer: 4 * 1024 * 1024 })
  const response = JSON.parse(output.stdout)
  expect(response).toMatchObject({ ok: true, operation: 'agent.context' })
  return response.result
}

/** Occupy the real Client's four read slots; released reads use the original Provider and native file. */
async function holdNativeReads(f: Awaited<ReturnType<typeof endpoint>>) {
  const provider = f.client.providers.get(f.session.providerId), read = provider.readSessionHistoryPage!
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const reader = vi.fn<NonNullable<typeof provider.readSessionHistoryPage>>(async context => { await held; return read(context) })
  f.client.providers.replace({ ...provider, readSessionHistoryPage: reader })
  const pending = Promise.allSettled(Array.from({ length: 4 }, () => f.client.sessionHistoryPage(f.session.agentSessionId, { limit: 1 })))
  const finish = async () => {
    release()
    const results = await pending
    f.client.providers.replace(provider)
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length) throw new AggregateError(failures, 'Private original native reads did not settle')
    return results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
  }
  close.push(async () => { await finish() })
  await vi.waitFor(() => expect(reader).toHaveBeenCalledTimes(4))
  return { reader, finish }
}

it.each(['claude', 'pi'] as const)('continuation: %s real Client BUSY preserves both source positions through Unix and compiled CLI', async provider => {
  const f = await endpoint(provider), before = await f.bytes()
  const timeline = vi.spyOn(f.client, 'sessionTimeline'), native = vi.spyOn(f.client, 'sessionHistoryPage')
  const first = await f.rpc.call('agent.context', f.input)
  expect(first.captured!.items.map(item => item.id)).toEqual(['captured-2'])
  expect(first.captured!.items[0]!.content).toBe(fullText)
  expect(first.native!.items[0]!.contentParts).toEqual([{ kind: 'text', text: fullText, contentEligibility: 'unconfirmed' }])
  const held = await holdNativeReads(f), callsBefore = native.mock.calls.length
  const unavailable = await contextCli(f, { ...f.input, limit: 30, cursor: first.nextCursor! })
  expect(native).toHaveBeenCalledTimes(callsBefore + 1); expect(held.reader).toHaveBeenCalledTimes(4)
  expect(unavailable.native).toBeNull()
  expect(unavailable.unavailable).toContainEqual(expect.objectContaining({ source: 'native', code: 'AGENT_SESSION_HISTORY_BUSY' }))
  expect(unavailable.captured!.items.map(item => item.id)).toEqual(['captured-0', 'captured-1'])
  expect(unavailable.nextCursor).not.toBeNull()
  const original = JSON.parse(Buffer.from(first.nextCursor!, 'base64url').toString()), next = JSON.parse(Buffer.from(unavailable.nextCursor!, 'base64url').toString())
  expect(next).toMatchObject({ nativeCursor: original.nativeCursor, nativeDone: false, capturedOffset: 3, capturedDone: true })
  expect(original.nativeCursor).toBeTypeOf('string')
  const settled = await held.finish()
  expect(settled).toHaveLength(4)
  for (const page of settled) expect(page.items[0]!.contentParts).toEqual([{ kind: 'text', text: fullText, contentEligibility: 'unconfirmed' }])
  const resumed = await contextCli(f, { ...f.input, limit: 30, cursor: unavailable.nextCursor! })
  expect(timeline).toHaveBeenCalledTimes(3) // Keep the original capturedDone metadata observation.
  expect(resumed.captured!.items).toEqual([])
  expect(resumed.native!.items.map(item => item.id)).toEqual(['native-0', 'native-1'])
  expect([first, unavailable, resumed].flatMap(page => page.captured?.items.map(item => item.id) ?? []).sort()).toEqual(['captured-0', 'captured-1', 'captured-2'])
  expect([first, unavailable, resumed].flatMap(page => page.native?.items.map(item => item.id) ?? []).sort()).toEqual(['native-0', 'native-1', 'native-2'])
  expect(resumed.nextCursor).toBeNull()
  expect(await f.bytes()).toEqual(before)
  for (const control of f.controls) expect(control).not.toHaveBeenCalled(); expect(f.connect).not.toHaveBeenCalled()
})

it('continuation: captured unavailability keeps its original window after native completion', async () => {
  const f = await endpoint('pi'), before = await f.bytes(), first = await f.rpc.call('agent.context', f.input)
  const timeline = vi.spyOn(f.store, 'loadTimeline').mockRejectedValueOnce(new AgentMuxError('Private captured read is temporarily unavailable.', 'AGENT_SESSION_STORE_READ_UNCONFIRMED'))
  const native = vi.spyOn(f.client, 'sessionHistoryPage')
  const unavailable = await f.rpc.call('agent.context', { ...f.input, limit: 30, cursor: first.nextCursor! })
  expect(timeline).toHaveBeenCalledOnce(); expect(native).toHaveBeenCalledOnce()
  expect(unavailable.captured).toBeNull()
  expect(unavailable.unavailable).toContainEqual(expect.objectContaining({ source: 'captured', code: 'AGENT_SESSION_STORE_READ_UNCONFIRMED' }))
  expect(unavailable.native!.items.map(item => item.id)).toEqual(['native-0', 'native-1'])
  expect(unavailable.nextCursor).not.toBeNull()
  const original = JSON.parse(Buffer.from(first.nextCursor!, 'base64url').toString()), next = JSON.parse(Buffer.from(unavailable.nextCursor!, 'base64url').toString())
  expect(next).toMatchObject({ capturedAnchorId: original.capturedAnchorId, capturedIdsHash: original.capturedIdsHash,
    capturedCount: 3, capturedOffset: 1, capturedDone: false, nativeDone: true })
  const resumed = await contextCli(f, { ...f.input, limit: 30, cursor: unavailable.nextCursor! })
  expect(timeline).toHaveBeenCalledTimes(2); expect(native).toHaveBeenCalledOnce()
  expect(resumed.captured!.items.map(item => item.id)).toEqual(['captured-0', 'captured-1'])
  expect(resumed.native).toBeNull(); expect(resumed.nextCursor).toBeNull()
  expect([first, unavailable, resumed].flatMap(page => page.captured?.items.map(item => item.id) ?? []).sort()).toEqual(['captured-0', 'captured-1', 'captured-2'])
  expect(await f.bytes()).toEqual(before)
  for (const control of f.controls) expect(control).not.toHaveBeenCalled(); expect(f.connect).not.toHaveBeenCalled()
})

it('continuation: first-page unavailability stays unread until explicit continuation reaches actual completion', async () => {
  const f = await endpoint(), before = await f.bytes(), held = await holdNativeReads(f)
  const timeline = vi.spyOn(f.store, 'loadTimeline').mockRejectedValueOnce(new AgentMuxError('Private captured read is temporarily unavailable.', 'AGENT_SESSION_STORE_READ_UNCONFIRMED'))
  const native = vi.spyOn(f.client, 'sessionHistoryPage')
  const unavailable = await contextCli(f, { ...f.input, limit: 30 })
  expect(timeline).toHaveBeenCalledOnce(); expect(native).toHaveBeenCalledOnce(); expect(held.reader).toHaveBeenCalledTimes(4)
  expect(unavailable.captured).toBeNull(); expect(unavailable.native).toBeNull(); expect(unavailable.nextCursor).not.toBeNull()
  expect(unavailable.unavailable).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: 'captured', code: 'AGENT_SESSION_STORE_READ_UNCONFIRMED' }),
    expect.objectContaining({ source: 'native', code: 'AGENT_SESSION_HISTORY_BUSY' })]))
  expect(JSON.parse(Buffer.from(unavailable.nextCursor!, 'base64url').toString())).toMatchObject({ capturedCount: null, capturedOffset: 0,
    capturedAnchorId: null, capturedIdsHash: null, capturedDone: false, nativeCursor: null, nativeDone: false })
  await held.finish()
  const resumed = await f.rpc.call('agent.context', { ...f.input, limit: 30, cursor: unavailable.nextCursor! })
  expect(resumed.captured!.items.map(item => item.id)).toEqual(['captured-0', 'captured-1', 'captured-2'])
  expect(resumed.native!.items.map(item => item.id)).toEqual(['native-0', 'native-1', 'native-2'])
  expect(resumed.captured!.items.at(-1)!.content).toBe(fullText)
  expect(resumed.native!.items.at(-1)!.contentParts).toEqual([{ kind: 'text', text: fullText, contentEligibility: 'unconfirmed' }])
  expect(resumed.nextCursor).toBeNull(); expect(native).toHaveBeenCalledTimes(2); expect(timeline).toHaveBeenCalledTimes(2)
  expect(await f.bytes()).toEqual(before)
  for (const control of f.controls) expect(control).not.toHaveBeenCalled(); expect(f.connect).not.toHaveBeenCalled()
})
