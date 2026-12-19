import { StatementSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { spatialCatalog, nameTargetKey, AGENTMUX_DISPLAY_LABEL_RESOURCE, type AgentMuxSpatialGraph } from '../../../packages/core/src/spatial-graph.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { resumeAfterDelivery } from './helpers/resumed-task-time.js'
import { parseSpaceControlSuccessReceipt } from '../../../packages/core/src/space-control-parser.js'
import { createHostSpatialPresentation } from '../src/spatial-presentation.js'
import { configuredAgentFallbackLabel } from '../src/presentation-configuration.js'
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })

function directoryGraph(root: string): AgentMuxSpatialGraph {
  return { spaces: [{ spaceId: 'original-space', kind: 'folder', name: 'Original Workspace', hostId: 'local', directoryPath: root, projectId: 'original-project' }],
    zones: [{ zoneId: 'original-zone', workspaceId: 'work', kind: 'directory', hostId: 'local', directoryPath: root, branch: null }], bindings: [{ zoneId: 'original-zone', spaceId: 'original-space' }],
    tabs: [{ tabId: 'selected-tab', workspaceId: 'work', zoneId: 'original-zone', name: 'Original Tab', regionIds: ['selected-region', 'selected-copy'] },
      { tabId: 'unrelated-tab', workspaceId: 'work', zoneId: 'original-zone', name: 'Other Tab', regionIds: ['unrelated-region'] }],
    regions: ['selected-region', 'selected-copy', 'unrelated-region'].map(regionId => ({ regionId, tabId: regionId.startsWith('selected') ? 'selected-tab' : 'unrelated-tab', kind: 'agent',
      agentSessionId: regionId.startsWith('selected') ? 'selected-agent' : 'unrelated-agent', runId: 'retained-run', execution: { hostId: 'local', cwd: root } })), layouts: {}, tabLayouts: {}, resources: {} }
}

it.each([1, 8])('the complete status directory checks each of %i local Runs once without rereading inventory rows', async count => {
  const ids = ['selected-agent', ...Array.from({ length: count - 1 }, (_, i) => 'unplaced-' + i)]
  const f = await rpcOwnerFixture(ids); cleanup.push(f.close)
  const graph = directoryGraph(f.root)
  const inventory = vi.spyOn(f.store, 'loadMetadata'), lookup = vi.spyOn(f.client, 'readAgentSession')
  const status = vi.spyOn(f.client, 'statusAgent'), history = vi.spyOn(f.client, 'sessionTimeline')
  const get = StatementSync.prototype.get, rows: string[] = []
  vi.spyOn(StatementSync.prototype, 'get').mockImplementation(function(this: StatementSync, ...args: Parameters<StatementSync['get']>) {
    const row = get.apply(this, args)
    if (typeof row?.json === 'string' && row.json.includes('"agentSessionId"')) rows.push(JSON.parse(row.json).agentSessionId)
    return row
  })
  const result = await createHostSpatialPresentation({ clients: f.coreClients })({
    graph, catalog: spatialCatalog(graph), target: {}, presentation: 'status' }, {})
  expect(result.agentPresentation?.filter(row => !row.presenceUnknown).map(row => row.agentSessionId).sort()).toEqual(ids)
  expect(result.agentPresentation?.filter(row => row.presenceUnknown).map(row => row.agentSessionId)).toEqual(['unrelated-agent'])
  expect(inventory).toHaveBeenCalledTimes(1)
  expect(status.mock.calls.map(([id]) => id).sort()).toEqual(ids)
  expect(history).not.toHaveBeenCalled()
  expect(rows.sort()).toEqual(ids)
  expect(lookup.mock.calls).toEqual([['unrelated-agent']])
})

it('a local inventory cannot confirm a namesake remote, and a failed inventory keeps both exact placed lookups', async () => {
  const local = await rpcOwnerFixture(['selected-agent', 'unplaced-agent']); cleanup.push(local.close)
  const remote = await rpcOwnerFixture(['selected-agent']); cleanup.push(remote.close)
  const graph = directoryGraph(local.root)
  graph.regions[1]!.execution = { hostId: 'remote', cwd: remote.root }
  const present = createHostSpatialPresentation({ clients: () => [...local.coreClients(), { hostId: 'remote', client: remote.client }] })
  const read = () => present({ graph, catalog: spatialCatalog(graph), target: {}, presentation: 'status' }, {})
  const localLookup = vi.spyOn(local.client, 'readAgentSession'), remoteLookup = vi.spyOn(remote.client, 'readAgentSession')
  const inventory = vi.spyOn(local.client, 'readAgentSessions')
  const remoteInventory = vi.spyOn(remote.client, 'readAgentSessions')
  const original = await read()
  expect(original.agentPresentation?.filter(row => row.agentSessionId === 'selected-agent' && !row.presenceUnknown)
    .map(row => row.hostId).sort()).toEqual(['local', 'remote'])
  expect(localLookup.mock.calls).toEqual([['unrelated-agent']])
  expect(remoteLookup.mock.calls).toEqual([['selected-agent']])
  localLookup.mockClear(); remoteLookup.mockClear()
  inventory.mockRejectedValueOnce(new Error('Local inventory unavailable'))
  const partial = await read()
  expect(partial.agentPresentation?.filter(row => !row.presenceUnknown).map(row => row.hostId).sort()).toEqual(['local', 'remote'])
  expect(localLookup.mock.calls.map(([id]) => id).sort()).toEqual(['selected-agent', 'unrelated-agent'])
  expect(remoteLookup.mock.calls).toEqual([['selected-agent']])
  expect((await read()).agentPresentation?.find(row => row.agentSessionId === 'unplaced-agent')?.presenceUnknown).toBe(false)
  expect(remoteInventory).not.toHaveBeenCalled()
})

it('scopes remote task times, Results and recap to the same original Core Host', async () => {
  const agentSessionId = 'selected-agent', target = { tabId: 'selected-tab' }
  const owner = await rpcOwnerFixture([agentSessionId]); cleanup.push(owner.close)
  const graph = directoryGraph(owner.root)
  for (const region of graph.regions) region.execution = { hostId: 'remote', cwd: owner.root }
  const present = createHostSpatialPresentation({ clients: () => [{ hostId: 'remote', client: owner.client }] })
  const status = await owner.client.statusAgent(agentSessionId)
  const session = { ...status.session, semanticStatus: { state: 'done' as const, source: 'native-hook' as const, observedAt: 5, stateEnteredAt: 4 },
    retainedTaskActivityAt: 6, retainedTaskCompletedAt: 4 }
  const observation = vi.spyOn(owner.client, 'statusAgent').mockResolvedValue({ ...status, session })
  await owner.store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
    agentSessionId, id: 'reply', kind: 'assistant_message', source: 'native-hook', title: 'Response',
    status: 'complete', content: 'Original remote answer', createdAt: 8, updatedAt: 9
  } })
  const read = async (presentation: true | 'status' = true) => (await present({
    graph, catalog: spatialCatalog(graph, target), target, presentation
  }, {})).agentPresentation![0]!
  const timeline = vi.spyOn(owner.client, 'sessionTimeline')
  expect(await read('status')).toMatchObject({ hostId: 'remote', lastActivityAt: 6, recap: null })
  expect(timeline).not.toHaveBeenCalled()
  expect(await read()).toMatchObject({ hostId: 'remote', lastActivityAt: 8, group: 'results', recap: { text: 'Original remote answer' } })
  const other = { ...await owner.client.sessionTimeline(agentSessionId), sourceHostId: 'another-host' }
  timeline.mockResolvedValueOnce(other)
  expect(await read()).toMatchObject({ lastActivityAt: 6, recap: null, group: 'idle' })
  const { run } = session, nativeHandle = { kind: 'provider' as const, providerId: session.providerId, sessionId: 'native' }
  for (const state of ['changed', 'ambiguous', 'unknown'] as const) {
    const nativeSourceObservation = { state, run, observedAt: 10, candidates: [nativeHandle], reason: 'Original observation' }
    observation.mockResolvedValue({ ...status, session: { ...session, nativeHandle, nativeSourceObservation } })
    const current = await read()
    expect(current.lastActivityAt).toBe(state === 'unknown' ? 8 : null)
    expect(current.group).toBe(state === 'unknown' ? 'results' : 'idle')
    if (state === 'ambiguous') {
      observation.mockResolvedValue({ ...status, session: { ...session, nativeHandle, nativeSourceObservation,
        nativeBinding: { source: 'user-selected', run, observedAt: 11 } } })
      expect(await read()).toMatchObject({ lastActivityAt: 8, group: 'results' })
    }
  }
})

it.each(['ambiguous', 'unknown'] as const)('qualifies a captured delivery after resume from an %s source', async source => {
  const agentSessionId = 'selected-agent', target = { tabId: 'selected-tab' }
  const owner = await rpcOwnerFixture([agentSessionId], undefined, () => ({
    nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'original-native' }
  }))
  cleanup.push(owner.close)
  const { completed, timeline } = await resumeAfterDelivery(owner.client, agentSessionId, source)
  const graph = directoryGraph(owner.root)
  const present = createHostSpatialPresentation({ clients: owner.coreClients })
  const read = async (presentation: true | 'status') => (await present({
    graph, catalog: spatialCatalog(graph, target), target, presentation
  }, {})).agentPresentation![0]!
  const history = vi.spyOn(owner.client, 'sessionTimeline')
  const expected = source === 'ambiguous' ? null : completed
  expect((await read('status')).lastActivityAt).toBe(expected)
  expect(history).not.toHaveBeenCalled()
  expect((await read(true)).lastActivityAt).toBe(expected)
  expect(history).toHaveBeenCalledTimes(1)
  expect((await owner.client.sessionTimeline(agentSessionId)).items).toEqual(timeline.items)
})

it('keeps the inventory identity unconfirmed across a Run replacement until the next complete read', async () => {
  const f = await rpcOwnerFixture(['selected-agent']); cleanup.push(f.close)
  const graph = directoryGraph(f.root)
  const read = () => createHostSpatialPresentation({ clients: f.coreClients })({
    graph, catalog: spatialCatalog(graph), target: {}, presentation: 'status' }, {})
  const inventory = f.client.readAgentSessions.bind(f.client)
  const original = (await f.store.readMetadata('selected-agent'))!
  vi.spyOn(f.client, 'readAgentSessions').mockImplementationOnce(async () => {
    const sessions = await inventory()
    await f.store.compareAndSwap(original, { ...original, run: { runId: 'replacement-run' },
      retiredRuns: [...original.retiredRuns, original.run], updatedAt: original.updatedAt + 1 })
    return sessions
  })
  const selected = async () => (await read()).agentPresentation?.find(row => row.agentSessionId === 'selected-agent')
  expect(await selected()).toMatchObject({ presenceUnknown: true, providerId: original.providerId,
    detail: expect.stringContaining('Session changed') })
  expect(await selected()).toMatchObject({ presenceUnknown: false, providerId: original.providerId })
  expect(f.inner.kernel.status).toHaveBeenCalledWith('replacement-run')
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('the original scoped directory reads each selected Session once and no unrelated history', async () => {
  const f = await rpcOwnerFixture(['selected-agent', 'unrelated-agent', 'unplaced-agent']); cleanup.push(f.close)
  const configurationPath = join(f.root, 'config.json')
  await writeFile(configurationPath, JSON.stringify({ workspaces: [{ id: 'work', hostId: 'local', name: 'Original Workspace', path: f.root, kind: 'folder' }], executors: { codex: { providerId: 'codex', label: 'Original Codex' } }, appearance: {} }))
  const graph = directoryGraph(f.root)
  const inventory = vi.spyOn(f.client, 'readAgentSessions'), lookup = vi.spyOn(f.client, 'readAgentSession')
  const read = vi.spyOn(f.client, 'sessionTimeline')
  const original = await createHostSpatialPresentation({ configurationPath, clients: f.coreClients })({ graph, catalog: spatialCatalog(graph, { tabId: 'selected-tab' }), target: { tabId: 'selected-tab' } }, {})
  expect(original.agentPresentation).toMatchObject([{ agentSessionId: 'selected-agent', name: 'Original Codex · Original Workspace', providerId: 'codex', presenceUnknown: false }])
  expect(read.mock.calls.map(call => call[0])).toEqual(['selected-agent'])
  expect(inventory).not.toHaveBeenCalled()
  expect(lookup.mock.calls).toEqual([['selected-agent']])
  read.mockClear(); lookup.mockClear()
  const complete = await createHostSpatialPresentation({ configurationPath, clients: f.coreClients })({ graph, catalog: spatialCatalog(graph), target: {} }, {})
  expect(complete.agentPresentation?.map(row => row.agentSessionId).sort()).toEqual(['selected-agent', 'unplaced-agent', 'unrelated-agent'])
  expect(read.mock.calls.map(call => call[0]).sort()).toEqual(['selected-agent', 'unplaced-agent', 'unrelated-agent'])
  expect(inventory).toHaveBeenCalledTimes(1)
  expect(lookup).not.toHaveBeenCalled()
  const remoteGraph = { ...graph, regions: graph.regions.map(region => ({ ...region, execution: { hostId: 'unavailable-remote', cwd: f.root } })) }
  read.mockClear()
  const remote = await createHostSpatialPresentation({ configurationPath, clients: f.coreClients })({ graph: remoteGraph, catalog: spatialCatalog(remoteGraph, { tabId: 'selected-tab' }), target: { tabId: 'selected-tab' } }, {})
  expect(remote.agentPresentation).toMatchObject([{ agentSessionId: 'selected-agent', providerId: '', presenceUnknown: true }])
  expect(read).not.toHaveBeenCalled()
  const collision = { ...graph, regions: [...graph.regions, { ...graph.regions[0]!, regionId: 'remote-copy', execution: { hostId: 'remote', cwd: f.root } }],
    tabs: [{ ...graph.tabs[0]!, regionIds: [...graph.tabs[0]!.regionIds, 'remote-copy'] }, ...graph.tabs.slice(1)] }
  const scoped = spatialCatalog(collision, { tabId: 'selected-tab' })
  const shared = await createHostSpatialPresentation({ configurationPath, clients: () => [...f.coreClients(), { hostId: 'remote', client: f.client }] })({
    graph: collision, catalog: scoped, target: { tabId: 'selected-tab' } }, {})
  const receipt = parseSpaceControlSuccessReceipt({ schemaVersion: 5, ok: true, operation: 'space.ls', requestId: 'shared-session',
    result: { catalog: { ...scoped, ...shared } } })
  expect(receipt.result).toMatchObject({ catalog: { agentPresentation: expect.arrayContaining([
    expect.objectContaining({ hostId: 'local', agentSessionId: 'selected-agent', presenceUnknown: false }),
    expect.objectContaining({ hostId: 'remote', agentSessionId: 'selected-agent', presenceUnknown: false })]) } })
  expect(shared.agentPresentation).toHaveLength(2)
  expect(read.mock.calls.map(call => call[0])).toEqual(['selected-agent', 'selected-agent'])
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it.each(['', '   '])('a blank confirmed project name (%j) keeps the configured Workspace label', confirmedProjectName => {
  expect(configuredAgentFallbackLabel({
    workspaces: [{ id: 'source-workspace', hostId: 'local', name: 'Configured Source resource', path: '/b/source', kind: 'folder' }],
    executors: { codex: { providerId: 'codex', label: 'Original Codex' } }
  }, { executorId: 'codex', providerId: 'codex', hostId: 'local', workspacePath: '/b/source' }, confirmedProjectName))
    .toBe('Original Codex · Configured Source resource')
})

it('a foreign locator keeps the unique Source project name and manual name without changing its real cwd', async () => {
  const f = await rpcOwnerFixture(['foreign-agent']); cleanup.push(f.close)
  const configurationPath = join(f.root, 'config.json'), leaf = 'a'.repeat(64), locator = '/remote/state/agent-workspaces/' + leaf
  await writeFile(configurationPath, JSON.stringify({ workspaces: [{ id: 'source-workspace', hostId: 'local', name: 'Configured Source resource', path: '/b/source', kind: 'folder' }], executors: { codex: { providerId: 'codex', label: 'Original Codex' } }, appearance: {} }))
  const readSession = f.client.readAgentSession.bind(f.client), statusAgent = f.client.statusAgent.bind(f.client)
  vi.spyOn(f.client, 'readAgentSession').mockImplementation(async agentSessionId => {
    const session = await readSession(agentSessionId)
    return session ? { ...session, workspacePath: locator } : session
  })
  vi.spyOn(f.client, 'statusAgent').mockImplementation(async agentSessionId => {
    const status = await statusAgent(agentSessionId)
    return { ...status, session: { ...status.session, workspacePath: locator } }
  })
  const graph: AgentMuxSpatialGraph = {
    spaces: [{ spaceId: 'source-topic', kind: 'topic', name: 'Original Source Project', hostId: 'local', directoryPath: '/b/source-topic', projectId: null, topicId: 'source-topic' }],
    zones: [{ zoneId: 'source-zone', workspaceId: 'source-workspace', kind: 'home', hostId: 'local', directoryPath: '/b/source-topic', branch: null }],
    bindings: [{ zoneId: 'source-zone', spaceId: 'source-topic' }],
    tabs: [{ tabId: 'source-tab', workspaceId: 'source-workspace', zoneId: 'source-zone', name: 'Source Tab', regionIds: ['foreign-region'] }],
    regions: [{ regionId: 'foreign-region', tabId: 'source-tab', kind: 'agent', agentSessionId: 'foreign-agent', runId: 'run-foreign-agent', execution: { hostId: 'D-in-B', runtimeId: 'runtime-d', cwd: locator } }],
    layouts: {}, tabLayouts: {}, resources: { 'zone:source-zone': { spaceId: 'source-topic', workspaceId: 'source-workspace', topicId: 'source-topic', contentKind: 'topic' } }
  }
  const present = () => createHostSpatialPresentation({ configurationPath, clients: () => [{ hostId: 'D-in-B', client: f.client }] as never })({ graph, catalog: spatialCatalog(graph), target: {} }, {})
  const original = await present()
  expect(original.agentPresentation).toMatchObject([{ agentSessionId: 'foreign-agent', name: 'Original Codex · Original Source Project', project: 'Original Source Project', projectGroup: { name: 'Original Source Project' } }])
  expect(original.agentPresentation?.[0]?.name).not.toContain(leaf)
  expect(graph.regions[0]!.execution).toMatchObject({ cwd: locator })
  const target = { kind: 'agent-session', id: 'foreign-agent' } as const
  graph.resources[AGENTMUX_DISPLAY_LABEL_RESOURCE] = { schemaVersion: 1, history: 'complete', records: [], labels: {
    [nameTargetKey(target)]: { target, value: 'Manually named Source Agent', source: 'manual', nameRevision: 1, operationId: 'manual-source-name' }
  } }
  const renamed = await present()
  expect(renamed.agentPresentation).toMatchObject([{ agentSessionId: 'foreign-agent', name: 'Manually named Source Agent', project: 'Original Source Project', projectGroup: { name: 'Original Source Project' } }])
  expect(graph.regions[0]!.execution).toMatchObject({ cwd: locator })
})
