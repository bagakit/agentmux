import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { writeFile, appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { StatementSync } from 'node:sqlite'
import { decodeCapturedFrame } from '../../../packages/core/src/captured-body'
import { AgentMuxFileAgentSessionStore } from '../../../packages/core/src/agent-session-store'
import { AgentMuxHostedRuntimeService } from '../../../packages/core/src/hosted-runtime-service'
import { connectHostedAgentMux, type AgentMuxHostedClient } from '../../../packages/core/src/hosted'
import type { MobileAgentPresentation } from '../../mobile/src/navigation/mobile-agent-status'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { AgentMuxSpatialStateStore } from '../../../packages/core/src/spatial-state'
import { createWorkbenchViewLayout, createWorkspaceLayout } from '../../../packages/core/src/spatial-layout'
import { parseRpcControlResult, rpcControlRequest } from '../../../packages/core/src/rpc-business-codec'
import { parseAgentMuxControlRequest } from '../../../packages/core/src/control-codec'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner'
import { runSourceObjectCli } from '../../../packages/core/test/helpers/source-object-cli'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc'
import { createHostSpatialPresentation } from '../src/spatial-presentation'
import { ScratchTopics } from '../src/mote-resources'
import { MobileAgentRowContent } from '../../mobile/src/navigation/MobileAgentRow'
import { MobileSpatialNavigation } from '../../mobile/src/navigation/MobileSpatialNavigation'
import { useMobileAttentionCatalog } from '../../mobile/src/navigation/use-mobile-attention-catalog'
import { executeSpatialControl } from '../../desktop/src/renderer/src/lib/space-agent-control'
import { readAgentPresentation } from '../../desktop/src/renderer/src/lib/mobile-presentation'
import { ClientUiProvider } from '@agentmux/client-ui/platform'
import { createBrowserPlatform } from '../../mobile/src/platform/browser'
import { mount, mounted, deferred } from '../../mobile/test/conversation-fixture'
import { normalizeAgentContinuityPolicy } from '../../../packages/core/src/agent-session-recovery/continuity-contract'
import type { AgentMuxSpatialGraph } from '../../../packages/core/src/spatial-graph'
const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }; for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })
const wait = async (assertion: () => void) => vi.waitFor(async () => { await act(async () => {}); assertion() }, { timeout: 15000 })
const facts = async (row: unknown) => { if (process.env.SPATIAL_STATUS_PROOF) await appendFile(join(process.env.SPATIAL_STATUS_PROOF, 'facts.ndjson'), JSON.stringify(row) + '\n') }
async function fixture(extra = 3, throughHosted = false, withMote = false) {
  const ids = ['selected', 'needs-you', ...Array.from({ length: extra }, (_, i) => 'unrelated-' + i)]
  const f = await rpcOwnerFixture(ids); cleanup.push(f.close)
  const original = await f.store.readMetadata('needs-you')
  const observedAt = Date.now()
  await f.store.compareAndSwap(original!, { ...original!, updatedAt: observedAt, semanticStatus: { state: 'blocked', source: 'native-hook', observedAt } })
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: 'selected', item: { id: 'selected-answer', agentSessionId: 'selected', kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Original answer', content: 'ORIGINAL SELECTED ANSWER', createdAt: 1, updatedAt: 1 } })
  const configurationPath = join(f.root, 'configuration.json')
  await writeFile(configurationPath, JSON.stringify({ workspaces: [{ id: 'work', hostId: 'local', path: f.root, name: 'Original project', kind: 'folder' },
    ...(withMote ? [{ id: '__scratch__', hostId: 'local', path: join(f.root, 'scratch'), name: 'Scratch', kind: 'folder' }] : [])], executors: { codex: { providerId: 'codex', label: 'Original Codex' } }, appearance: {} }))
  const graph: AgentMuxSpatialGraph = { spaces: [{ spaceId: 'original-space', kind: 'folder', hostId: 'local', directoryPath: f.root, name: 'Original project', projectId: null }],
    zones: [{ zoneId: 'original-zone', workspaceId: 'work', kind: 'directory', hostId: 'local', directoryPath: f.root, branch: null }],
    tabs: ids.map(id => ({ tabId: 'tab-' + id, zoneId: 'original-zone', workspaceId: 'work', name: id, regionIds: ['region-' + id] })),
    regions: ids.map(id => ({ tabId: 'tab-' + id, regionId: 'region-' + id, kind: 'agent', agentSessionId: id, runId: 'run-' + id, execution: { hostId: 'local', cwd: f.root } })),
    bindings: [{ spaceId: 'original-space', zoneId: 'original-zone' }], resources: {},
    layouts: { work: createWorkspaceLayout('original-group', ids.map(id => 'tab-' + id)) },
    tabLayouts: Object.fromEntries(ids.map(id => ['tab-' + id, createWorkbenchViewLayout('region-' + id)])) }
  if (withMote) graph.spaces.push({ spaceId: 'unrelated-mote', topicId: 'other-topic', kind: 'mote', hostId: 'local', directoryPath: join(f.root, 'scratch', 'other-topic'), name: 'Other Mote', projectId: null })
  const spatial = new AgentMuxSpatialStateStore(join(f.root, 'spatial.json')); await spatial.commit({ expectedRevision: 0, graph })
  const timeline = vi.spyOn(f.client, 'sessionTimeline'), metadata = vi.spyOn(f.client, 'readAgentSession'), status = vi.spyOn(f.client, 'statusAgent')
  let hosted: AgentMuxHostedClient | undefined
  const owner = throughHosted ? new AgentMuxHostedRuntimeService(f.client, f.store.path, () => ({
    runtimeId: 'focus-runtime', ownerInstanceId: 'focus-owner', protocolVersion: 2, processId: process.pid,
    availability: 'connected', ctxmux: f.client.runtimeIdentity() })) : undefined
  if (owner) cleanup.push(() => owner.dispose())
  const presentation = createHostSpatialPresentation({ configurationPath,
    clients: () => hosted ? [{ hostId: 'local', client: hosted }] : f.coreClients() }), contexts: AbortSignal[] = []
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'status.sock'), coreClients: f.coreClients, spatialState: spatial,
    ...(owner ? { hostedRuntime: () => owner } : {}),
    spatialPresentation: (input, context) => { if (context.signal) contexts.push(context.signal); return presentation(input, context) } })
  await server.start(); cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanup.push(() => rpc.dispose())
  if (owner) {
    hosted = await connectHostedAgentMux({ rpc, connectOnDemand: true, forwardRpc: rpc.call.bind(rpc) })
    cleanup.push(() => hosted!.dispose())
  }
  return { f, ids, rpc, server, timeline, metadata, status, contexts, spatial, hosted }
}

it.each([1, 12])('the title RPC for %i unrelated Sessions reads no status, timelines, Mote preferences or per-Session metadata', async count => {
  const h = await fixture(count, false, true)
  const mote = vi.spyOn(ScratchTopics.prototype, 'read').mockResolvedValue(null)
  const target = { target: {}, presentation: 'titles' as const }
  for (const params of [{ ...target, directory: true }, { ...target, target: { tabId: 'tab-selected' } }])
    expect(() => rpcControlRequest('space.ls', params)).toThrow()
  expect(() => rpcControlRequest('space.inspect', { ...target, target: { spaceId: 'original-space' } })).toThrow()
  const inventory = vi.spyOn(h.f.client, 'readAgentSessions')
  const titles = vi.spyOn(h.f.client, 'sessionDirectory')
  await h.f.store.applyTimelineMutation({ type: 'append', agentSessionId: 'needs-you', item: {
    id: 'title-prompt', agentSessionId: 'needs-you', kind: 'user_message', source: 'native-hook', status: 'complete',
    title: 'Question', content: '核对发布结果', createdAt: 1, updatedAt: 1 } })
  const { catalog } = await h.rpc.call('space.ls', target)
  expect(catalog.agentPresentation?.map(row => row.agentSessionId).sort()).toEqual([...h.ids].sort())
  expect(catalog.agentPresentation?.find(row => row.agentSessionId === 'needs-you')).toMatchObject({
    name: 'needs-you', nameSource: 'fallback', hostId: 'local', state: 'unknown', presenceUnknown: true, recap: null })
  expect(catalog.agentPresentation?.every(row => row.stateMark === 'unknown' && row.group === 'unknown')).toBe(true)
  expect(catalog.motePresentation).toBeUndefined()
  expect(mote).not.toHaveBeenCalled()
  expect(catalog.appearance).toBeUndefined()
  expect(catalog.locations).toHaveLength(h.ids.length)
  expect(inventory).not.toHaveBeenCalled()
  expect(titles).not.toHaveBeenCalled()
  expect(h.status, 'A preview never starts a Run check').not.toHaveBeenCalled()
  expect(h.metadata).not.toHaveBeenCalled()
  expect(h.timeline).not.toHaveBeenCalled()
  const invalid = { ...catalog.agentPresentation![0]!, stateMark: 'working' }
  expect(() => parseRpcControlResult('space.ls', { catalog: { ...catalog, agentPresentation: [invalid] } }, target)).toThrow()
  const follow = await h.rpc.call('space.ls', { target: {}, presentation: 'status' })
  expect(follow.catalog.agentPresentation?.find(row => row.agentSessionId === 'needs-you')).toMatchObject({ name: '核对发布结果', group: 'attention', presenceUnknown: false })
  expect(h.status).toHaveBeenCalledTimes(h.ids.length)
  expect(mote).toHaveBeenCalledOnce()
})

it('opens the original named Mobile row over public RPC while an unrelated Run blocks full and status directories', async () => {
  const h = await fixture(1)
  const base = { actor: { kind: 'device' as const, id: 'local-user:test', verified: true }, source: 'test', entryPoint: 'test', transport: 'unix', location: {} }
  await h.spatial.mutateDisplayLabel({ operationId: 'op-focus-name', target: { kind: 'agent-session', id: 'selected' },
    value: '核对交付清单', source: 'manual', expectedNameRevision: 0 }, base)
  const held = deferred<void>(), started = vi.fn()
  const replies = new Map(await Promise.all(h.ids.map(async id => [id, await h.f.client.statusAgent(id)] as const)))
  h.status.mockClear().mockImplementation(async id => {
    if (id === 'unrelated-0') { started(); await held.promise }
    return replies.get(id)!
  })
  const calls: unknown[] = [], open = vi.fn(), published = vi.fn(), attention = vi.fn()
  const client = { forwardRpc(method: 'space.ls', params: { target: {}; presentation: true | 'status' | 'titles' }, options: { signal: AbortSignal }) {
    calls.push(params.presentation)
    return h.rpc.call(method, params, options)
  }, runtimeOwnerIdentity: () => ({ runtimeId: 'focus-runtime' }) } as unknown as AgentMuxHostedClient
  try {
    const view = await mount(<ClientUiProvider platform={createBrowserPlatform()}>
      <MobileSpatialNavigation home="focus" client={client} connected sessions={[]} openSession={open}
        onPresentation={published} onFocusPreview={attention} />
    </ClientUiProvider>)
    const row = () => [...view.element.querySelectorAll<HTMLButtonElement>('.mobile-agent-row__open')].find(node => node.textContent?.includes('核对交付清单'))
    await wait(() => expect(started).toHaveBeenCalledTimes(2))
    expect(calls).toEqual([true, 'titles', 'status'])
    expect(published).not.toHaveBeenCalled()
    expect(attention).not.toHaveBeenCalled()
    const button = row()!
    expect(button?.querySelector('[data-focus-state-icon="unknown"]')).not.toBeNull()
    await act(async () => button.click())
    expect(open).toHaveBeenCalledExactlyOnceWith('selected', expect.objectContaining({ name: '核对交付清单', project: 'Original project' }))
    held.resolve()
    await wait(() => expect(published).toHaveBeenCalledOnce())
    expect(row()).toBe(button)
    expect(row()?.textContent).toContain('ORIGINAL SELECTED ANSWER')
  } finally { held.resolve() }
})

it.each([1, 12])('status RPC and original scoped full reading retain their distinct costs with %s unrelated Sessions', async extra => {
  const h = await fixture(extra)
  expect(rpcControlRequest('space.ls', { target: {}, presentation: 'status' })).toMatchObject({ presentation: 'status' })
  expect(parseAgentMuxControlRequest({ schemaVersion: 5, requestId: 'read-status', operation: 'space.ls', target: {}, presentation: 'status' })).toMatchObject({ presentation: 'status' })
  for (const presentation of ['yes', 'full', {}, 1]) expect(() => rpcControlRequest('space.ls', { target: {}, presentation })).toThrow()
  for (const params of [{ target: {} }, { target: {}, presentation: false }]) {
    expect((await h.rpc.call('space.ls', params)).catalog.agentPresentation).toBeUndefined()
  }
  expect(h.metadata).not.toHaveBeenCalled(); expect(h.status).not.toHaveBeenCalled()
  const oldReceipt = h.rpc.call('space.inspect', { target: { operationId: 'original-unavailable-operation' }, presentation: 'status' })
  await oldReceipt.catch(() => {}) // Its original missing owner may reject; it must never trigger presentation.
  expect(h.metadata).not.toHaveBeenCalled(); expect(h.status).not.toHaveBeenCalled(); expect(h.timeline).not.toHaveBeenCalled()
  expect(() => rpcControlRequest('space.inspect', { target: { operationId: 'original-unavailable-operation' }, presentation: 'unknown' })).toThrow()
  const light = await h.rpc.call('space.ls', { target: {}, presentation: 'status' })
  expect(light.catalog.agentPresentation).toHaveLength(h.ids.length)
  expect(h.timeline, 'Status mode never reads timeline/history/recap').not.toHaveBeenCalled()
  expect(light.catalog.agentPresentation!.every(row => row.recap === null)).toBe(true)
  const full = await h.rpc.call('space.inspect', { target: { tabId: 'tab-selected' }, presentation: true })
  expect(full.catalog.agentPresentation).toMatchObject([{ agentSessionId: 'selected', recap: { text: 'ORIGINAL SELECTED ANSWER' } }])
  expect(h.timeline.mock.calls.map(([id]) => id), 'Unrelated Sessions never enlarge selected content history').toEqual(['selected'])
  await facts({ case: 'status-and-scoped-full', unrelated: extra, statusRows: light.catalog.agentPresentation!.length, statusTimeline: 0, fullTimelineIds: h.timeline.mock.calls.map(([id]) => id) })
})

it.each([[1, false], [12, true]] as const)('root status uses one directory title read for %i other Sessions (Hosted: %s)', async (extra, hosted) => {
  const h = await fixture(extra, hosted), directory = vi.spyOn(h.f.client, 'sessionDirectory')
  for (const agentSessionId of ['selected', 'needs-you', 'unrelated-0']) {
    await h.f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
      id: 'first-question', kind: 'user_message', agentSessionId, status: 'complete', source: 'native-hook', createdAt: 2, updatedAt: 2,
      title: 'Question', content: 'Inspect ' + agentSessionId + '\nPrivate detail', ...(agentSessionId === 'unrelated-0' ? { contentEligibility: 'private' as const } : {}) } })
  }
  await h.spatial.mutateDisplayLabel({ operationId: 'name-selected', target: { kind: 'agent-session', id: 'selected' },
    value: 'Keep this name', source: 'manual', expectedNameRevision: 0 },
  { actor: { kind: 'device', id: 'local-user:test', verified: true }, source: 'test', entryPoint: 'test', transport: 'unix', location: {} })
  const scoped = await h.rpc.call('space.inspect', { target: { tabId: 'tab-needs-you' }, presentation: 'status' })
  expect(scoped.catalog.agentPresentation).toMatchObject([{ agentSessionId: 'needs-you', nameSource: 'fallback' }])
  expect(directory).not.toHaveBeenCalled()
  h.status.mockClear()
  const light = await h.rpc.call('space.ls', { target: {}, presentation: 'status' })
  expect(directory.mock.calls).toEqual([['local']])
  expect(h.status.mock.calls.map(([id]) => id).sort()).toEqual([...h.ids].sort())
  expect(h.timeline).not.toHaveBeenCalled()
  const rows = new Map(light.catalog.agentPresentation!.map(row => [row.agentSessionId, row]))
  expect(rows.get('needs-you')).toMatchObject({ hostId: 'local', name: 'Inspect needs-you', nameSource: 'prompt', group: 'attention', recap: null })
  expect(rows.get('selected')).toMatchObject({ name: 'Keep this name', nameSource: 'manual' })
  expect(rows.get('unrelated-0')).toMatchObject({ name: 'Original Codex · Original project', nameSource: 'fallback' })
  expect(JSON.stringify(light)).not.toContain('Private detail')
  await facts({ case: 'directory title', hosted, extra, titleReads: directory.mock.calls.length, statusReads: h.status.mock.calls.length, timelines: h.timeline.mock.calls.length })
  const full = await h.rpc.call('space.ls', { target: {}, presentation: true })
  expect(full.catalog.agentPresentation?.find(row => row.agentSessionId === 'needs-you')).toMatchObject({ name: 'Inspect needs-you', nameSource: 'prompt' })
  expect(directory).toHaveBeenCalledTimes(1)
})

it('a directory title stays on the inventoried local Session and never supplies membership or crosses Hosts', async () => {
  const h = await fixture(1), state = (await h.spatial.read())!, graph = structuredClone(state.graph)
  graph.regions[0]!.execution = { hostId: 'remote', cwd: h.f.root }
  await h.spatial.commit({ expectedRevision: state.revision, graph })
  const entry = { hostId: 'local', providerId: 'codex', executorId: 'codex', workspacePath: h.f.root, state: 'active' as const, promptTitle: 'Local title' }
  vi.spyOn(h.f.client, 'sessionDirectory').mockResolvedValue([
    { ...entry, agentSessionId: 'selected' }, { ...entry, agentSessionId: 'extra-session' },
    { ...entry, agentSessionId: 'needs-you', hostId: 'another-host' }, { ...entry, agentSessionId: 'unrelated-0', state: 'retired' }
  ])
  const { catalog } = await h.rpc.call('space.ls', { target: {}, presentation: 'status' })
  expect(catalog.agentPresentation).toHaveLength(4)
  expect(catalog.agentPresentation).toEqual(expect.arrayContaining([
    expect.objectContaining({ agentSessionId: 'selected', hostId: 'local', name: 'Local title', nameSource: 'prompt' }),
    expect.objectContaining({ agentSessionId: 'selected', hostId: 'remote', name: 'selected', nameSource: 'fallback' }),
    expect.objectContaining({ agentSessionId: 'needs-you', nameSource: 'fallback' }),
    expect.objectContaining({ agentSessionId: 'unrelated-0', nameSource: 'fallback' })
  ]))
})

it('a stalled or failed directory title read preserves live status and allows a fresh retry without piling up reads', async () => {
  const h = await fixture(0), hold = deferred<Awaited<ReturnType<typeof h.f.client.sessionDirectory>>>()
  const directory = vi.spyOn(h.f.client, 'sessionDirectory').mockReturnValueOnce(hold.promise).mockRejectedValueOnce(new Error('directory offline'))
  const read = async () => (await h.rpc.call('space.ls', { target: {}, presentation: 'status' })).catalog.agentPresentation!.find(row => row.agentSessionId === 'needs-you')
  const live = { hostId: 'local', group: 'attention', presenceUnknown: false, nameSource: 'fallback' }
  try {
    expect(await read()).toMatchObject(live)
    expect(await read()).toMatchObject(live)
    expect(directory).toHaveBeenCalledTimes(1)
  } finally { hold.resolve([]) }
  expect(await read()).toMatchObject({ ...live, detail: expect.stringContaining('directory offline') })
  directory.mockResolvedValueOnce([{ hostId: 'local', agentSessionId: 'needs-you', providerId: 'codex', executorId: 'codex',
    workspacePath: h.f.root, state: 'active', promptTitle: 'Recovered title' }])
  expect(await read()).toMatchObject({ ...live, name: 'Recovered title', nameSource: 'prompt' })
  expect(directory).toHaveBeenCalledTimes(3)
  expect(h.timeline).not.toHaveBeenCalled()
})

it('shows the latest peer request over the full space RPC without promoting its sender to a result', async () => {
  const h = await fixture(0)
  const agentSessionId = 'selected', observedAt = Date.now()
  await h.f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
    id: 'peer-input', agentSessionId, kind: 'user_message', source: 'user', status: 'complete',
    authorAgentSessionId: 'needs-you', publicContent: 'confirmed', title: 'Request', content: 'Check the new delivery',
    createdAt: observedAt, updatedAt: observedAt } })
  const { catalog } = await h.rpc.call('space.inspect', { target: { tabId: 'tab-selected' }, presentation: true })
  const row = catalog.agentPresentation?.find(value => value.agentSessionId === agentSessionId)
  expect(row?.recap).toEqual({ text: 'Check the new delivery', source: 'Last prompt' })
  expect(row?.group).not.toBe('results')
})

it('the scoped public presentation keeps recorded Results and reports pending resume independently', async () => {
  const h = await fixture(12)
  const held = (await h.f.store.readMetadata('selected'))!
  const observedAt = Date.now(), turnAt = observedAt - 1000
  const continuity = {
    operationId: 'selected-startup-pending', agentSessionId: held.agentSessionId,
    kind: 'pending', reason: 'idle-window-expired', trigger: 'startup', previousRun: held.run,
    admittedAt: observedAt, observedAt, rechecks: 0, policy: normalizeAgentContinuityPolicy(),
    evidence: { kind: 'run-ended', state: 'interrupted', observedAt }
  } as const
  await h.f.store.compareAndSwap(held, { ...held, updatedAt: observedAt, continuity,
    semanticStatus: { state: 'done', source: 'native-transcript', stateEnteredAt: turnAt, observedAt: turnAt },
    continuityOperations: { [continuity.operationId]: continuity } })
  h.f.inner.kernel.status.mockImplementation(async (runId: string) => ({
    ...h.f.run(runId), ...(runId === held.run.runId ? { state: { type: 'interrupted', reason: 'daemon_restart' }, pid: null } : {})
  }))
  const target = { tabId: 'tab-selected' }
  const light = await h.rpc.call('space.inspect', { target, presentation: 'status' })
  expect(light.catalog.agentPresentation).toMatchObject([{ agentSessionId: 'selected', stateLabel: 'Idle', recovery: 'pending', recap: null }])
  expect(h.timeline).not.toHaveBeenCalled()
  const full = await h.rpc.call('space.inspect', { target, presentation: true })
  expect(full.catalog.agentPresentation).toMatchObject([{ agentSessionId: 'selected', group: 'results', stateMark: 'results',
    stateLabel: 'Result', recovery: 'pending', recap: { text: 'ORIGINAL SELECTED ANSWER' } }])
  expect(h.timeline.mock.calls.map(([id]) => id)).toEqual(['selected'])
  const row = await mount(<ClientUiProvider platform={createBrowserPlatform()}>
    <MobileAgentRowContent title="Original selected" presentation={full.catalog.agentPresentation![0]} />
  </ClientUiProvider>)
  expect(row.element.querySelector('[data-focus-state-icon="results"]')).not.toBeNull()
  expect(row.element.textContent).toContain('待恢复')
})

it('status Survey composition reaches the original Renderer callback without reviving the cached full Focus history projection', async () => {
  const h = await fixture(1), source = await h.f.client.readAgentSession('selected')
  const timeline = await h.f.client.sessionTimeline('selected'); h.timeline.mockClear()
  const state: any = { config: { workspaces: [{ id: 'work', hostId: 'local', path: h.f.root, name: 'Original project', kind: 'folder' }], executors: {}, appearance: {} },
    sessions: [{ id: 'selected', kind: 'agent', providerId: 'codex', executorId: 'codex', hostId: 'local', workspacePath: h.f.root, label: 'Original selected',
      capabilities: { timeline: 'streaming' }, createdAt: source!.createdAt, updatedAt: source!.updatedAt, agentSessionUpdatedAt: source!.updatedAt,
      latestOutputBytes: 0, processState: 'running', status: { state: 'done', source: 'native-hook', observedAt: 1 }, control: { kind: 'agent', agentSessionId: 'selected', hostId: 'local', run: source!.run } }],
    timelines: { selected: timeline }, agentNames: {}, scratchTopicSnapshots: {}, spaceObjectIcons: {}, tabs: {}, layouts: {}, spaceZoneBindings: {}, spatialRequests: {} }
  const projection = vi.fn(() => readAgentPresentation(state)), survey = { items: [], pages: [], selection: null, profileView: null }
  const service = new AgentMuxRpcService({ spatialState: h.spatial, callOriginalCore: (_host, method, params, context) => h.rpc.call(method, params, context?.signal ? { signal: context.signal } : {}),
    spatialPresentation: async ({ presentation = true }, context) => {
      const result = await executeSpatialControl({ get: () => state, topics: async () => [], agentPresentation: projection, surveyPresentation: () => survey } as never,
        { schemaVersion: 5, requestId: 'original-survey-read', operation: 'space.ls', target: {}, presentation }, context.signal)
      return { survey: result.operation === 'space.ls' ? result.catalog.survey : undefined }
    } })
  cleanup.push(() => service.dispose())
  const light = await service.call('space.ls', { target: {}, presentation: 'status' })
  expect(light.catalog.survey, JSON.stringify(light.presentation)).toEqual(survey)
  expect(projection, 'Status Survey must not recompute cached full conversation recap').not.toHaveBeenCalled()
  expect(h.timeline).not.toHaveBeenCalled()
  await service.call('space.ls', { target: {}, presentation: true })
  expect(projection).toHaveBeenCalledTimes(1); expect(projection.mock.results[0]!.value).toHaveLength(1)
  await facts({ case: 'desktop-survey-cached-projection', statusProjection: 0, fullProjection: projection.mock.calls.length, fullRows: projection.mock.results[0]!.value.length })
})

it('the real Source CLI discovers and transports both original presentation selections and rejects unknown or conflicting choices', async () => {
  const h = await fixture(2), env = objectCliEnvironment(h.f.root)
  if (process.env.SPATIAL_STATUS_CLI_LOADED) env.SPATIAL_STATUS_CLI_LOADED = process.env.SPATIAL_STATUS_CLI_LOADED
  const loader = process.env.SPATIAL_STATUS_CLI_LOADER ? new URL(process.env.SPATIAL_STATUS_CLI_LOADER) : undefined
  const call = (...args: string[]) => runSourceObjectCli(['--endpoint', 'unix:' + h.server.path, ...args], env, '', 30000, loader)
  const skill = await call('space', '--skill'), help = await call('space', 'ls', '--help')
  expect(skill.code, skill.stderr).toBe(0); expect(skill.stdout).toContain('--presentation-status'); expect(help.stdout).toContain('--presentation-status')
  expect(skill.stdout).toContain('--presentation-titles'); expect(help.stdout).toContain('--presentation-titles')
  const titles = await call('space', 'ls', '--presentation-titles')
  expect(titles.code, titles.stderr).toBe(0)
  expect(JSON.parse(titles.stdout).result.catalog.agentPresentation).toHaveLength(h.ids.length)
  expect(h.status).not.toHaveBeenCalled()
  expect((await call('space', 'ls', '--presentation-status', '--presentation-titles')).code).not.toBe(0)
  const light = await call('space', 'ls', '--presentation-status'); expect(light.code, light.stderr).toBe(0)
  expect(JSON.parse(light.stdout).result.catalog.agentPresentation).toHaveLength(h.ids.length)
  expect(h.timeline, 'CLI status also has zero timeline work').not.toHaveBeenCalled()
  const full = await call('space', 'inspect', '--tab', 'tab-selected', '--presentation'); expect(full.code, full.stderr).toBe(0)
  expect(JSON.parse(full.stdout).result.catalog.agentPresentation).toMatchObject([{ recap: { text: 'ORIGINAL SELECTED ANSWER' } }])
  expect((await call('space', 'ls', '--presentation', '--presentation-status')).code).not.toBe(0)
  expect((await call('space', 'ls', '--presentation-status', 'unknown')).code).not.toBe(0)
  await facts({ case: 'source-cli', skill: skill.code, help: help.code, light: light.code, full: full.code, fullTimelineIds: h.timeline.mock.calls.map(([id]) => id) })
})

function Attention({ client, active = true }: { client: any; active?: boolean }) {
  const observation = useMobileAttentionCatalog(client, active, false)
  return <output data-confirmed={!observation.unconfirmed}>{observation.items.map(item => item.agentSessionId).join(',')}</output>
}
it('actual ordinary Mobile directory and hidden needs-you readers stay light while a real wide Focus rail remains full', async () => {
  const h = await fixture(5), calls: any[] = []
  if (process.env.SPATIAL_STATUS_CAPTURE_ENTRY && process.env.SPATIAL_STATUS_PROOF) {
    const input = join(process.env.SPATIAL_STATUS_PROOF, 'capture-input.json'); await writeFile(input, JSON.stringify({ socket: h.server.path }))
    const result = await new Promise<{code:number|null;stdout:string;stderr:string}>(done => {
      const cp = spawn(process.execPath, [process.env.SPATIAL_STATUS_CAPTURE_ENTRY!, '--label', 'status-and-full', '--input', input], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = '', stderr = ''; cp.stdout.on('data', v => stdout += v); cp.stderr.on('data', v => stderr += v); cp.on('exit', code => done({ code, stdout, stderr }))
    })
    await writeFile(join(process.env.SPATIAL_STATUS_PROOF, 'capture.stdout.log'), result.stdout); await writeFile(join(process.env.SPATIAL_STATUS_PROOF, 'capture.stderr.log'), result.stderr)
    expect(result.code, result.stderr).toBe(0); return
  }
  const focusTarget = document.createElement('div'); document.body.append(focusTarget); cleanup.push(() => focusTarget.remove())
  const client: any = { forwardRpc: (method: any, params: any, context: any) => { calls.push({ method, params, signal: context?.signal }); return h.rpc.call(method, params, context?.signal ? { signal: context.signal } : {}) }, onEvent: () => () => {} }
  const render = (focus: boolean) => <ClientUiProvider platform={createBrowserPlatform()}><MobileSpatialNavigation home="space" client={client} connected sessions={[]} focusVisible={focus} focusTarget={focusTarget} openSession={() => {}} /></ClientUiProvider>
  const view = await mount(render(false))
  await wait(() => expect(h.status.mock.calls.length).toBeGreaterThanOrEqual(h.ids.length))
  expect(h.timeline, 'Ordinary Mobile directory must not hydrate any history').not.toHaveBeenCalled()
  expect(calls.some(row => row.method === 'space.ls' && row.params.presentation === 'status')).toBe(true)
  expect(calls.every(row => row.signal instanceof AbortSignal)).toBe(true)
  await view.render(render(true))
  await wait(() => expect(focusTarget.textContent).toContain('ORIGINAL SELECTED ANSWER'))
  expect(calls.filter(row => row.method === 'space.ls').at(-1).params.presentation).toBe(true)
  const fullCount = h.timeline.mock.calls.length
  await view.render(render(false))
  await wait(() => expect(calls.filter(row => row.method === 'space.ls').at(-1).params.presentation).toBe('status'))
  await wait(() => expect(h.contexts.at(-1)?.aborted).toBe(false))
  await view.render(<Attention client={client} />)
  await wait(() => expect(view.element.querySelector('output')?.dataset.confirmed).toBe('true'))
  expect(view.element.textContent).toContain('needs-you')
  expect(h.timeline.mock.calls.length, 'Hidden needs-you must not hydrate history').toBe(fullCount)
  await facts({ case: 'mobile-directory-and-attention', ordinaryTimeline: 0, hiddenAttentionTimeline: 0, focusTimeline: fullCount, selections: calls.filter(row => row.method === 'space.ls').map(row => row.params.presentation), signals: calls.every(row => row.signal instanceof AbortSignal) })
})

it('wide Focus refresh retains the full result, prompt and activity order without reading unrelated tool output', async () => {
  const h = await fixture(1, true), id = 'unrelated-0', now = Date.now()
  const base = { agentSessionId: id, status: 'complete' as const, source: 'native-hook' as const, createdAt: now - 3000, updatedAt: now - 3000 }
  for (const session of ['selected', id]) {
    const original = (await h.f.store.readMetadata(session))!
    await h.f.store.compareAndSwap(original, { ...original, updatedAt: now,
      semanticStatus: { state: 'done', source: 'native-hook', observedAt: now, stateEnteredAt: now - 2000 } })
  }
  await h.f.store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: {
    ...base, id: 'question', kind: 'user_message', title: 'Question', content: 'Inspect the project files' } })
  await h.f.store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: {
    ...base, id: 'previous', kind: 'assistant_message', title: 'Reply', content: 'Previously recorded answer' } })
  const write = (toolOutput: string) => h.f.store.applyTimelineMutation({ type: 'upsert', agentSessionId: id, item: {
    ...base, id: 'inspection', kind: 'tool_call', title: 'Inspection', toolName: 'inspect', createdAt: now - 1000, updatedAt: now, toolOutput } })
  await write('short')

  const all = vi.spyOn(StatementSync.prototype, 'all'), get = vi.spyOn(StatementSync.prototype, 'get')
  const readBytes = (expanded = false) => {
    const rows = [...all.mock.results, ...get.mock.results].flatMap(r => r.type === 'return' ? r.value ?? [] : [])
    all.mockClear(); get.mockClear()
    return rows.reduce((bytes, row) => {
      // Compare actual SQLite body bytes for Focus. A full timeline can hold
      // the same original output in a compressed frame or ordinary text.
      const body = row.item_json instanceof Uint8Array && expanded ? decodeCapturedFrame(row.item_json, row.revision) : row.item_json
      return bytes + (body instanceof Uint8Array ? body.byteLength : Buffer.byteLength(String(body ?? ''))) + Buffer.byteLength(String(row.header_json ?? ''))
    }, 0)
  }
  const focusTarget = document.createElement('div'); document.body.append(focusTarget); cleanup.push(() => focusTarget.remove())
  let observed = deferred<readonly MobileAgentPresentation[]>()
  await mount(<ClientUiProvider platform={createBrowserPlatform()}><MobileSpatialNavigation home="space" wide client={h.hosted!} connected
    focusVisible focusTarget={focusTarget} sessions={[]} openSession={() => {}}
    onPresentation={(_, value, issue) => value ? observed.resolve(value) : observed.reject(new Error(issue ?? 'Missing presentation'))} /></ClientUiProvider>)
  const before = await act(async () => await observed.promise)
  const small = readBytes()
  expect(small).toBeGreaterThan(0)
  const output = 'Long original tool output ' + 'x'.repeat(96 * 1024)
  await write(output)
  readBytes()
  observed = deferred()
  const rows = await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    return await observed.promise
  })
  expect(focusTarget.textContent).toContain('Previously recorded answer')
  const large = readBytes()
  expect(large).toBe(small)
  expect(rows).toEqual(before)
  expect(rows.filter(row => row.agentSessionId !== 'needs-you')).toMatchObject([
    { agentSessionId: id, nameSource: 'prompt', group: 'idle', lastActivityAt: now - 1000, recap: { text: 'Previously recorded answer' } },
    { agentSessionId: 'selected', group: 'results', recap: { text: 'ORIGINAL SELECTED ANSWER' } }
  ])
  expect(focusTarget.textContent).toContain('Inspect the project files')
  expect(focusTarget.querySelector('[data-unread]')?.textContent).toContain('ORIGINAL SELECTED ANSWER')

  // A malformed summary request must not silently turn into a full history read.
  for (const options of [null, { processDetails: 'defer' }, { processDetails: 'deferred', extra: true }]) {
    await expect(Reflect.apply(h.hosted!.sessionTimeline, h.hosted!, [id, options])).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  }
  expect(readBytes()).toBe(0)
  const preview = await h.hosted!.sessionTimeline(id, { processDetails: 'deferred' })
  expect(preview.items.at(-1)).toEqual({ kind: 'captured', item: expect.objectContaining({ id: 'inspection' }), fields: ['toolOutput'] })
  expect(JSON.stringify(preview)).not.toContain('Long original tool output')
  readBytes()
  const original = await h.hosted!.sessionTimeline(id)
  expect(readBytes(true)).toBeGreaterThan(Buffer.byteLength(output))
  expect(original.items.at(-1)?.toolOutput).toBe(output)
  expect(original.stream).toEqual(preview.stream)
  expect(await new AgentMuxFileAgentSessionStore(h.f.store.path).loadTimeline(id)).toMatchObject({ items: original.items, stream: original.stream })
  await facts({ case: 'wide-focus-process', small, large, output: Buffer.byteLength(output) })
})

it('cancelling the real public reader during original metadata starts no later status or timeline enrichment', async () => {
  const h = await fixture(1), hold = deferred<void>(), read = h.f.client.readAgentSession.bind(h.f.client)
  h.metadata.mockImplementationOnce(async id => { await hold.promise; return read(id) })
  const controller = new AbortController(), request = h.rpc.call('space.inspect', { target: { tabId: 'tab-selected' }, presentation: true }, { signal: controller.signal })
  void request.catch(() => {})
  await wait(() => expect(h.metadata).toHaveBeenCalled())
  controller.abort()
  await expect(request).rejects.toBeDefined()
  await wait(() => expect(h.contexts.at(-1)?.aborted).toBe(true))
  hold.resolve(); await new Promise(resolve => setTimeout(resolve, 50))
  expect(h.status, 'Cancelled metadata cannot begin later status work').not.toHaveBeenCalled()
  expect(h.timeline, 'Cancelled metadata cannot begin history work').not.toHaveBeenCalled()
  await facts({ case: 'public-cancelled-metadata', ownerSignalAborted: true, laterStatus: h.status.mock.calls.length, laterTimeline: h.timeline.mock.calls.length, lowerLevelReadKilled: false })
})

it('projects authoritative nameSource for durable labels, prompt extraction and fallback in status and full reads without adding timeline IO in status mode', async () => {
  const h = await fixture(4)
  const [manualId, launchId, derivedId, retainedId, promptId, fallbackId] = h.ids
  const baseContext = { actor: { kind: 'device' as const, id: 'local-user:test', verified: true }, source: 'test', entryPoint: 'test', transport: 'unix', location: {} }
  await h.spatial.mutateDisplayLabel({ operationId: 'op-manual', target: { kind: 'agent-session', id: manualId! }, value: '[Focus] 确认交互', source: 'manual', expectedNameRevision: 0 }, baseContext)
  await h.spatial.mutateDisplayLabel({ operationId: 'op-launch', target: { kind: 'agent-session', id: launchId! }, value: 'Launch 预设名', source: 'launch', expectedNameRevision: 0 }, baseContext)
  await h.spatial.mutateDisplayLabel({ operationId: 'op-derived', target: { kind: 'agent-session', id: derivedId! }, value: '自命名 Skill 优化', source: 'derived', expectedNameRevision: 0 }, baseContext)
  await h.spatial.retainDisplayLabels([{ target: { kind: 'agent-session', id: retainedId! }, value: 'AMUX 历史保留名' }])
  await h.spatial.mutateDisplayLabel({ operationId: 'op-clear', target: { kind: 'agent-session', id: promptId! }, value: null, source: 'manual', expectedNameRevision: 0 }, baseContext)

  await h.f.store.applyTimelineMutation({ type: 'append', agentSessionId: promptId!, item: { id: 'first-user-prompt', agentSessionId: promptId!, kind: 'user_message', source: 'native-hook', status: 'complete', title: 'Prompt', content: 'Please inspect why this unnamed session falls back to prompt text', createdAt: 1, updatedAt: 1 } })
  h.timeline.mockClear()

  const env = objectCliEnvironment(h.f.root)
  const call = (...args: string[]) => runSourceObjectCli(['--endpoint', 'unix:' + h.server.path, ...args], env, '', 30000)
  const statusCli = await call('space', 'inspect', '--space', 'original-space', '--presentation-status')
  expect(statusCli.code, statusCli.stderr).toBe(0)
  const statusById = new Map<string, any>(JSON.parse(statusCli.stdout).result.catalog.agentPresentation.map((row: any) => [row.agentSessionId, row]))
  expect(h.timeline, 'Status read must still skip timeline IO while reporting durable nameSource').not.toHaveBeenCalled()
  expect(statusById.get(manualId!)).toMatchObject({ name: '[Focus] 确认交互', nameSource: 'manual' })
  expect(statusById.get(launchId!)).toMatchObject({ name: 'Launch 预设名', nameSource: 'launch' })
  expect(statusById.get(derivedId!)).toMatchObject({ name: '自命名 Skill 优化', nameSource: 'derived' })
  expect(statusById.get(retainedId!)).toMatchObject({ name: 'AMUX 历史保留名', nameSource: 'retained' })
  expect(statusById.get(promptId!)).toMatchObject({ nameSource: 'fallback' })
  expect(statusById.get(fallbackId!)).toMatchObject({ nameSource: 'fallback' })

  const fullCli = await call('space', 'inspect', '--space', 'original-space', '--presentation')
  expect(fullCli.code, fullCli.stderr).toBe(0)
  const fullById = new Map<string, any>(JSON.parse(fullCli.stdout).result.catalog.agentPresentation.map((row: any) => [row.agentSessionId, row]))
  expect(fullById.get(manualId!)).toMatchObject({ name: '[Focus] 确认交互', nameSource: 'manual' })
  expect(fullById.get(derivedId!)).toMatchObject({ name: '自命名 Skill 优化', nameSource: 'derived' })
  expect(fullById.get(promptId!)).toMatchObject({ nameSource: 'prompt' })
  expect(fullById.get(fallbackId!)).toMatchObject({ nameSource: 'fallback' })
})
