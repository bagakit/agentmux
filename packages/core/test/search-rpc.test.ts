import { join } from 'node:path'
import { unlink, writeFile } from 'node:fs/promises'
import { parseAgentMuxSearchPage } from '../src/search-codec.js'
import { parseAgentSessionHistoryReadPage } from '../src/session-history-read-codec.js'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import type { AgentMuxRpcSnapshot } from '../src/public-rpc.js'
import type { AgentMuxSpaceCatalog } from '../src/space-control.js'
import type { AgentMuxSearchInput } from '../src/search-contract.js'
import type { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import { moteInputObservationId, type MoteInputObservation } from '../src/mote/input.js'
import { createHistoryQueryFixture } from './helpers/session-history-query.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); vi.restoreAllMocks() })
async function fixture() {
  const f = await createHistoryQueryFixture(cleanups)
  const catalog: AgentMuxSpaceCatalog = {
    spaces: [], zones: [], bindings: [],
    tabs: [{ tabId: 'original-tab', zoneId: null, workspaceId: 'resource-workspace', name: 'Original task', regionIds: ['original-region'] }],
    regions: [{ regionId: 'original-region', tabId: 'original-tab', kind: 'agent', agentSessionId: f.session.agentSessionId, runId: 'original-run', execution: { hostId: 'local', cwd: f.root } }],
    locations: ['group-one', 'group-two'].map(groupId => ({ spaceId: null, zoneId: null, workspaceId: 'resource-workspace', displayWorkspaceId: 'display-workspace', groupId, tabId: 'original-tab', regionId: 'original-region' }))
  }
  const projects: AgentMuxRpcSnapshot['projects'] = Array.from({ length: 1002 }, (_, index) => ({ hostId: 'local', projectId: `original-project-${index}`, name: `Project ${index}`, kind: 'folder', path: `project-root-${index}`, repoPath: null, branch: null, activeAgentSessionIds: [] }))
  const execute = vi.fn(async (request: { operation: string }) => {
    if (request.operation === 'space.ls') return { operation: 'space.ls' as const, catalog }
    if (request.operation === 'list.projects') return { operation: 'list.projects' as const, projects }
    throw new Error('Search cannot operate a Run or fabricate another owner')
  })
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }], execute,
    snapshot: async () => ({ workspaces: [], topics: [], motes: [], unavailable: [] }) })
  await server.start(); cleanups.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(f.root, 'control.sock') } }); cleanups.push(() => rpc.dispose())
  return { ...f, rpc, execute }
}
it('searches the full original catalogs and preserves all exact Agent locations through Unix RPC and compiled CLI', async () => {
  const f = await fixture()
  const page = await f.rpc.call('app.search', { mode: 'metadata', query: 'original-native' })
  expect(page.coverage.unavailable).toEqual([])
  const agent = page.hits.find(hit => hit.kind === 'object' && hit.target.kind === 'agent')
  expect(agent).toMatchObject({ target: { hostId: 'local', sourceHostId: 'local', agentSessionId: f.session.agentSessionId }, locations: [{ reference: { groupId: 'group-one' } }, { reference: { groupId: 'group-two' } }] })
  const project = await f.rpc.call('app.search', { mode: 'metadata', query: 'original-project-1001' })
  expect(project.hits).toContainEqual({ kind: 'object', target: { kind: 'project', hostId: 'local', projectId: 'original-project-1001' }, name: 'Project 1001', locations: [], match: { tier: 3, field: 'identity', label: 'ID' } })
  const cli = await runCompiledObjectCli(['app', 'search', '--mode', 'metadata', '--query', 'original-native'], objectCliEnvironment(f.root))
  expect(cli.code, cli.stderr).toBe(0); expect(JSON.parse(cli.stdout).result.hits).toEqual(page.hits)
  for (const args of [['app', 'search', '--help'], ['app', '--help'], ['app', '--skill']]) {
    const help = await runCompiledObjectCli(args, objectCliEnvironment(f.root)); expect(help.code, help.stderr).toBe(0); expect(help.stdout).toContain('search')
  }
  expect(f.execute.mock.calls.every(([request]) => ['space.ls', 'list.projects'].includes(request.operation))).toBe(true)
  await f.noControls()
})
it('continues real captured text and native Provider records through the public service and compiled CLI with truthful unavailable coverage', async () => {
  const f = await fixture(), original = (await f.store.readMetadata(f.session.agentSessionId))!
  await f.store.compareAndSwap(original, { ...original, hostId: 'original-execution-host' })
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: original.agentSessionId, item: f.captured(10, 'captured needle') })
  const input: AgentMuxSearchInput = { mode: 'history', query: 'needle', hostId: 'local', agentSessionId: original.agentSessionId, source: 'captured', limit: 1, scanLimit: 2 }
  const page = await f.rpc.call('app.search', input)
  expect(page.hits[0]).toMatchObject({ reference: { hostId: 'local', sourceHostId: 'original-execution-host', source: 'captured' }, page: { items: [{ item: { content: 'captured needle' } }] } })
  expect(page.hits[0]).not.toHaveProperty('reference.providerId')
  expect(page.nextCursor).toBeTypeOf('string')
  const cli = await runCompiledObjectCli(['app', 'search', '--mode', 'history', '--query', 'needle', '--host', 'local', '--session', original.agentSessionId,
    '--source', 'captured', '--limit', '1', '--scan-limit', '2', '--cursor', page.nextCursor!], objectCliEnvironment(f.root))
  expect(cli.code, cli.stderr).toBe(0); expect(JSON.parse(cli.stdout).result.coverage.examined).toBe(2)
  await expect(f.rpc.call('app.search', { ...input, query: 'changed', cursor: page.nextCursor! })).rejects.toMatchObject({ code: 'AGENTMUX_SEARCH_SOURCE_CHANGED' })
  const native = await f.rpc.call('app.search', { ...input, source: 'native', scanLimit: 50 })
  expect(native.hits[0]).toMatchObject({ reference: { sourceHostId: 'original-execution-host', source: 'native' }, page: { items: [{ item: { id: 'record-0' } }] } })
  const absent = await f.rpc.call('app.search', { mode: 'history', query: 'needle', hostId: 'missing-host' })
  expect(absent.hits).toEqual([]); expect(absent.coverage).toMatchObject({ complete: false, unavailableCount: 1 })
  await f.noControls()
})
it('keeps identical Session scalars on two original endpoint routes separate', async () => {
  const a = await createHistoryQueryFixture(cleanups), b = await createHistoryQueryFixture(cleanups)
  await a.store.applyTimelineMutation({ type: 'append', agentSessionId: a.session.agentSessionId, item: a.captured(20, 'route A needle') })
  await b.store.applyTimelineMutation({ type: 'append', agentSessionId: b.session.agentSessionId, item: b.captured(20, 'route B needle') })
  const server = new AgentMuxControlServer({ socketPath: join(a.root, 'control.sock'), coreClients: () => [{ hostId: 'route-a', client: a.client }, { hostId: 'route-b', client: b.client }] })
  await server.start(); cleanups.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(a.root, 'control.sock') } }); cleanups.push(() => rpc.dispose())
  const page = await rpc.call('app.search', { mode: 'history', query: 'needle', source: 'captured', scanLimit: 50 })
  expect(page.hits).toHaveLength(2)
  expect(page.hits.map(hit => hit.kind === 'history' ? [hit.reference.hostId, hit.reference.sourceHostId, hit.page.items[0]?.kind === 'item' && 'content' in hit.page.items[0].item ? hit.page.items[0].item.content : null] : null)).toEqual([
    ['route-a', 'local', 'route A needle'], ['route-b', 'local', 'route B needle']])
  expect(page.coverage.complete).toBe(true); await a.noControls(); await b.noControls()
})

it('uses exact source observation through public search and the compiled CLI without unrelated discovery', async () => {
  const f = await fixture()
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId, item: f.captured(20, 'exact source needle') })
  const directory = [vi.spyOn(f.store, 'loadMetadata'), vi.spyOn(f.store, 'loadRetiredAgentSessions'), vi.spyOn(f.store, 'loadReopenCorrelations')]
  for (const read of directory) read.mockRejectedValue(new Error('Unrelated source discovery unavailable'))
  const sources = vi.spyOn(f.client, 'sessionHistorySources')
  const input = { mode: 'history' as const, query: 'needle', hostId: 'local', agentSessionId: f.session.agentSessionId, source: 'captured' as const, scanLimit: 50 }
  const page = await f.rpc.call('app.search', input)
  expect(page.coverage.complete).toBe(true); expect(page.hits[0]).toMatchObject({ reference: { agentSessionId: f.session.agentSessionId }, page: { items: [{ item: { content: 'exact source needle' } }] } })
  const cli = await runCompiledObjectCli(['app', 'search', '--mode', 'history', '--query', 'needle', '--host', 'local', '--session', f.session.agentSessionId, '--source', 'captured', '--scan-limit', '50'], objectCliEnvironment(f.root))
  expect(cli.code, cli.stderr).toBe(0)
  const originalRecords = (hits: typeof page.hits) => hits.map(hit => hit.kind === 'history' ? { reference: hit.reference, items: hit.page.items } : hit)
  expect(originalRecords(JSON.parse(cli.stdout).result.hits)).toEqual(originalRecords(page.hits))
  expect(sources.mock.calls).toHaveLength(2)
  expect(sources.mock.calls.every(([options]) => options?.agentSessionId === f.session.agentSessionId && options.signal instanceof AbortSignal)).toBe(true)
  expect(directory.map(read => read.mock.calls.length)).toEqual([0, 0, 0]); await f.noControls()
})

it('enumerates original user messages across retained sources with the same Unix RPC and CLI continuation', async () => {
  const f = await fixture()
  const { agentSessionId, run } = f.session
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: { ...f.captured(20, 'Assistant text'), kind: 'assistant_message', source: 'native-hook', authorHuman: false } })
  const retirement = { reservationId: 'retirement', ownerId: 'fixture-owner', ownerPid: process.pid, kind: 'stop' as const,
    agentSessionId, operationId: 'stop-original', expectedRun: run, expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'original-daemon', operationKey: 'stop-original', runId: run.runId } }
  await f.store.reserveLifecycle(retirement); await f.store.commitLifecycle(retirement, null)
  expect((await f.client.sessionHistorySources())[0]?.state).toBe('retired')

  const input = { mode: 'history', kind: 'user-message', query: '', limit: 2 } as const
  const messages = (page: ReturnType<typeof parseAgentMuxSearchPage>) => page.hits.flatMap(hit =>
    hit.kind === 'history' ? (hit.page.userMessages ?? []) : [])
  const first = parseAgentMuxSearchPage(await f.rpc.call('app.search', input), input)
  expect(first.scope.kind).toBe('user-message')
  expect(messages(first).map(message => message.content)).toEqual(['same input', 'same input'])
  expect(messages(first).map(message => message.rawId)).toEqual(['captured-3', 'captured-2'])
  expect(messages(first)[0]).toMatchObject({ deliveryStatus: 'complete', sourceRecord: { record: { hostId: 'local', agentSessionId, source: { kind: 'captured', recordId: 'captured-3' } } } })
  expect(first.hits[0]).toMatchObject({ reference: { providerId: f.session.providerId } })
  expect(first.nextCursor).toBeTypeOf('string')
  const cli = await runCompiledObjectCli(['app', 'search', '--mode', 'history', '--kind', 'user-message', '--query', '', '--limit', '2', '--cursor', first.nextCursor!], objectCliEnvironment(f.root))
  expect(cli.code, cli.stderr + cli.stdout).toBe(0)
  const second = parseAgentMuxSearchPage(JSON.parse(cli.stdout).result, input)
  expect(messages(second).map(message => message.rawId)).toEqual(['captured-1', 'captured-0'])
  expect(second.hits[0]).toMatchObject({ reference: { providerId: f.session.providerId } })
  await expect(f.rpc.call('app.search', { ...input, kind: 'text', cursor: first.nextCursor! })).rejects.toMatchObject({ code: 'AGENTMUX_SEARCH_SOURCE_CHANGED' })
  const native = await f.rpc.call('app.search', { ...input, cursor: second.nextCursor! })
  expect(messages(native)).toHaveLength(2)
  expect(messages(native)[0]).toMatchObject({ rawId: 'record-4', author: { kind: 'unknown' },
    sourceRecord: { record: { hostId: 'local', agentSessionId, source: { kind: 'native', nativeSessionId: 'original-native', recordId: 'record-4' } } } })
  expect(messages(native)[0]?.inputSubmission).toBeUndefined()
  const help = await runCompiledObjectCli(['app', 'search', '--help'], objectCliEnvironment(f.root))
  expect(help.stdout).toContain('--kind text|user-message')
  expect(f.execute).not.toHaveBeenCalled()
  await f.noControls()
})

it('reads the exact frozen Mote for returned user messages through Unix RPC and compiled CLI', async () => {
  const f = await fixture(), { agentSessionId, run } = f.session
  expect(await f.client.readAgentMessageQueuePath()).toBe(join(f.root, 'global-messages.ndjson'))
  const queue = Reflect.get(f.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const source = { spaceId: 'original-mote', zoneId: 'original-zone', tabId: 'original-tab', regionId: 'original-region' }
  const save = async (index: number, status: 'confirmed' | 'self' | 'unavailable' | 'absent', attemptId?: string) => {
    const key = { kind: 'prompt' as const, agentSessionId, expectedRun: run, submissionId: `input-${index}` }
    await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: { ...f.captured(index, `source case ${index}`),
      publicContent: 'confirmed', inputRef: { ...key, ...(attemptId ? { attemptId } : {}) } } })
    const origin = { kind: 'prompt' as const, key }, id = moteInputObservationId(origin)
    if (status !== 'absent') {
      const binding: MoteInputObservation['binding'] = status === 'confirmed'
        ? { source, primary: { hostId: 'local', agentSessionId: 'primary' }, moteRevision: 'original', spatialRevision: 1 } : null
      await queue.saveMoteInputObservation({ id, revision: 1, origin, source, binding, sourceStatus: status,
        issue: status === 'unavailable' ? 'Original Mote unavailable.' : null, input: 'terminal-confirmed', notices: {} }, 0)
    }
    return id
  }
  const confirmed = await save(10, 'confirmed')
  await save(11, 'confirmed', 'another-attempt')
  await save(12, 'unavailable')
  await save(13, 'self')
  await save(14, 'absent')
  const initializeIndex = vi.spyOn(queue as unknown as { initializeMoteInputIndex(): void }, 'initializeMoteInputIndex')
  expect(await queue.readMoteInputObservationSnapshot(confirmed)).toMatchObject({ source })
  expect(initializeIndex).not.toHaveBeenCalled()
  initializeIndex.mockRestore()
  const readOriginal = vi.spyOn(queue, 'readMoteInputObservationSnapshot')
  const input = { mode: 'history', kind: 'user-message', query: 'source case 10', hostId: 'local', agentSessionId, source: 'captured' } as const
  const matching = await f.rpc.call('app.search', input)
  expect(matching.hits).toHaveLength(1)
  expect(matching.hits[0]).toMatchObject({ reference: { providerId: f.session.providerId },
    page: { userMessages: [{ content: 'source case 10', recordedAt: 11, moteSource: source }] } })
  expect(matching.coverage.examined).toBeGreaterThan(1)
  expect(readOriginal.mock.calls).toEqual([[confirmed, expect.any(AbortSignal)]])

  const history = await f.rpc.call('agent.history', { hostId: 'local', agentSessionId, source: 'captured', kind: 'user-message', query: 'source case' })
  expect(history.userMessages?.map(message => [message.content, message.recordedAt, message.moteSource])).toEqual([
    ['source case 14', 15, undefined], ['source case 13', 14, source], ['source case 12', 13, undefined],
    ['source case 11', 12, undefined], ['source case 10', 11, source]
  ])
  const cli = await runCompiledObjectCli(['app', 'search', '--mode', 'history', '--kind', 'user-message', '--query', input.query,
    '--host', input.hostId, '--session', agentSessionId, '--source', input.source], objectCliEnvironment(f.root))
  expect(cli.code, cli.stderr).toBe(0)
  expect(JSON.parse(cli.stdout).result.hits).toMatchObject([{ reference: { providerId: f.session.providerId },
    page: { userMessages: [{ content: 'source case 10', recordedAt: 11, moteSource: source }] } }])

  readOriginal.mockRejectedValueOnce(new Error('Original Mote observation temporarily unreadable'))
  const partial = await f.rpc.call('app.search', input)
  expect(partial.hits[0]).toMatchObject({ page: { userMessages: [{ content: 'source case 10', recordedAt: 11 }] } })
  const hit = partial.hits[0]!
  if (hit.kind !== 'history') throw new Error('Expected an original history hit')
  expect(hit.page.userMessages![0]).not.toHaveProperty('moteSource')
  await f.noControls()
})

it('enumerates current and previous native user messages and reopens their exact original source through the CLI', async () => {
  const f = await fixture()
  const { agentSessionId, run, nativeHandle: previousNativeHandle } = f.session
  expect(previousNativeHandle?.kind).toBe('provider')
  if (previousNativeHandle?.kind !== 'provider') throw new Error('The fixture needs its original Provider history.')
  const currentPath = join(f.root, 'current.jsonl')
  const current = { providerId: previousNativeHandle.providerId, nativeSessionId: 'current-native' }
  const previous = { providerId: previousNativeHandle.providerId, nativeSessionId: previousNativeHandle.sessionId }
  const nativeHandle = { kind: 'provider' as const, providerId: current.providerId, sessionId: current.nativeSessionId, transcriptPath: currentPath }
  await writeFile(currentPath, JSON.stringify({ type: 'user', uuid: 'record-4', sessionId: current.nativeSessionId,
    message: { role: 'user', content: 'Current original input' } }) + '\n')
  const confirmedAt = f.session.updatedAt + 2
  await f.store.compareAndSwap(f.session, { ...f.session, updatedAt: confirmedAt, nativeHandle,
    nativeConfirmation: { operationId: 'confirm-new-source', run, previousNativeHandle, nativeHandle,
      observedAt: confirmedAt, candidateObservedAt: confirmedAt - 1 } })

  const search = { mode: 'history', kind: 'user-message', query: '', source: 'native', hostId: 'local', agentSessionId } as const
  const one = { ...search, limit: 1 }
  const searchCli = ['app', 'search', '--mode', 'history', '--kind', 'user-message', '--query', '', '--source', 'native', '--host', 'local', '--session', agentSessionId, '--limit', '1']
  const first = await f.rpc.call('app.search', one)
  expect(first.coverage).toMatchObject({ complete: false, totalSources: 2 })
  expect(first.hits[0]).toMatchObject({ reference: { providerId: current.providerId },
    page: { nativeSource: current, userMessages: [{ rawId: 'record-4', content: 'Current original input' }] } })
  const invalid = structuredClone(first)
  const invalidHit = invalid.hits[0]!
  if (invalidHit.kind !== 'history') throw new Error('Expected a native history hit')
  invalidHit.reference.providerId = 'pi'
  expect(() => parseAgentMuxSearchPage(invalid, one)).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  expect(first.nextCursor).toBeTypeOf('string')
  const continued = await runCompiledObjectCli([...searchCli, '--cursor', first.nextCursor!], objectCliEnvironment(f.root))
  expect(continued.code, continued.stderr).toBe(0)
  const next = parseAgentMuxSearchPage(JSON.parse(continued.stdout).result, one)
  expect(next.hits[0]).toMatchObject({ reference: { providerId: previous.providerId },
    page: { nativeSource: previous, userMessages: [{ rawId: 'record-4', content: 'input 4' }] } })
  const complete = await f.rpc.call('app.search', search)
  expect(complete.hits).toHaveLength(6)
  expect(complete.coverage).toMatchObject({ complete: true, totalSources: 2, completedSources: 2 })
  const text = await f.rpc.call('app.search', { ...search, kind: 'text' })
  expect(text.coverage).toMatchObject({ complete: true, totalSources: 1 })
  expect(text.hits[0]).toMatchObject({ page: { nativeSource: current } })

  const query = { hostId: 'local', agentSessionId, source: 'native', kind: 'user-message', limit: 1 } as const
  const exact = { ...query, nativeSource: previous }
  const page = await f.rpc.call('agent.history', exact)
  expect(page).toMatchObject({ nativeSource: previous, userMessages: [{ rawId: 'record-4', content: 'input 4' }] })
  expect(page.nextCursor).toBeTypeOf('string')
  await expect(f.rpc.call('agent.history', { ...query, cursor: page.nextCursor! })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
  await expect(f.rpc.call('agent.history', { ...exact, nativeSource: current, cursor: page.nextCursor! })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
  await expect(f.rpc.call('agent.history', { ...exact, nativeSource: { ...previous, nativeSessionId: 'unretained-native' } })).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
  await expect(f.rpc.call('agent.history', { ...exact, source: 'captured' })).rejects.toMatchObject({ code: 'INVALID_AGENT_SESSION_HISTORY_OPTIONS' })
  expect(() => parseAgentSessionHistoryReadPage(page, { ...exact, nativeSource: current })).toThrow()
  const cli = await runCompiledObjectCli(['agent', 'history', '--host', 'local', '--session', agentSessionId, '--source', 'native', '--kind', 'user-message',
    '--native-provider', previous.providerId, '--native-session', previous.nativeSessionId, '--limit', '1', '--cursor', page.nextCursor!], objectCliEnvironment(f.root))
  expect(cli.code, cli.stderr).toBe(0)
  expect(JSON.parse(cli.stdout).result).toMatchObject({ nativeSource: previous, userMessages: [{ rawId: 'record-3' }] })

  await unlink(currentPath)
  const partial = await f.rpc.call('app.search', search)
  expect(partial.hits).toHaveLength(5)
  expect(partial.coverage).toMatchObject({ complete: false, completedSources: 1,
    unavailable: [{ source: 'native', hostId: 'local', agentSessionId, nativeSource: current }] })
  expect(f.execute).not.toHaveBeenCalled()
  await f.noControls()
})

it('defaults history search to case-insensitive and honors explicit caseSensitive / --case-sensitive with cursor binding', async () => {
  const f = await fixture(), agentSessionId = f.session.agentSessionId
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: f.captured(10, 'Deploy AlphaService now') })
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: f.captured(11, 'check alphaservice status') })

  // Default (caseSensitive omitted/false): matches both cases
  const insensitive = await f.rpc.call('app.search', { mode: 'history', query: 'ALPHASERVICE', hostId: 'local', agentSessionId, source: 'captured', limit: 1, scanLimit: 10 })
  expect(insensitive.hits).toHaveLength(1)
  expect(insensitive.nextCursor).toBeTypeOf('string')
  const insensitiveAll = await f.rpc.call('app.search', { mode: 'history', query: 'ALPHASERVICE', hostId: 'local', agentSessionId, source: 'captured', limit: 10, scanLimit: 10 })
  expect(insensitiveAll.hits).toHaveLength(2)

  // Explicit caseSensitive: true matches only exact casing, and rejects cursor minted without caseSensitive
  await expect(f.rpc.call('app.search', { mode: 'history', query: 'ALPHASERVICE', caseSensitive: true, hostId: 'local', agentSessionId, source: 'captured', limit: 1, scanLimit: 10, cursor: insensitive.nextCursor! })).rejects.toMatchObject({ code: 'AGENTMUX_SEARCH_SOURCE_CHANGED' })
  const sensitiveMiss = await f.rpc.call('app.search', { mode: 'history', query: 'ALPHASERVICE', caseSensitive: true, hostId: 'local', agentSessionId, source: 'captured', scanLimit: 10 })
  expect(sensitiveMiss.hits).toHaveLength(0)
  const sensitiveHit = await f.rpc.call('app.search', { mode: 'history', query: 'AlphaService', caseSensitive: true, hostId: 'local', agentSessionId, source: 'captured', scanLimit: 10 })
  expect(sensitiveHit.hits).toHaveLength(1)
  expect(sensitiveHit.scope.caseSensitive).toBe(true)

  // Compiled CLI exercises --case-sensitive for both app search and agent history, and exposes it in --help
  const cliInsensitive = await runCompiledObjectCli(['app', 'search', '--mode', 'history', '--query', 'ALPHASERVICE', '--host', 'local', '--session', agentSessionId, '--source', 'captured', '--scan-limit', '10'], objectCliEnvironment(f.root))
  expect(cliInsensitive.code, cliInsensitive.stderr).toBe(0)
  expect(JSON.parse(cliInsensitive.stdout).result.hits).toHaveLength(2)
  const cliSensitive = await runCompiledObjectCli(['app', 'search', '--mode', 'history', '--query', 'AlphaService', '--case-sensitive', '--host', 'local', '--session', agentSessionId, '--source', 'captured', '--scan-limit', '10'], objectCliEnvironment(f.root))
  expect(cliSensitive.code, cliSensitive.stderr).toBe(0)
  expect(JSON.parse(cliSensitive.stdout).result.hits).toHaveLength(1)
  const histSensitive = await runCompiledObjectCli(['agent', 'history', '--host', 'local', '--session', agentSessionId, '--source', 'captured', '--kind', 'text', '--query', 'AlphaService', '--case-sensitive', '--scan-limit', '10'], objectCliEnvironment(f.root))
  expect(histSensitive.code, histSensitive.stderr).toBe(0)
  expect(JSON.parse(histSensitive.stdout).result.items).toHaveLength(1)
  const help = await runCompiledObjectCli(['app', 'search', '--help'], objectCliEnvironment(f.root))
  expect(help.code, help.stderr).toBe(0)
  expect(help.stdout).toContain('--case-sensitive')
  await f.noControls()
})
