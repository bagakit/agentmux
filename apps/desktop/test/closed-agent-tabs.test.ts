// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { addTabOccurrence, createWorkspaceLayout, moveTabToNewGroup } from '@agentmux/layout'
import { api } from '../src/renderer/src/lib/api'
import { WORKBENCH_USER_STATE_KEY } from '../src/renderer/src/lib/workbench-user-storage'
import { useAppStore } from '../src/renderer/src/store'
import { addWorkbenchRegion, createWorkbenchTab, documentKey } from '../src/renderer/src/lib/workbench-tabs'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { resolveWorkbenchZone } from '../src/renderer/src/lib/workbench-projection'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { providerCatalogReader, historySourcesReader } from './helpers/startup-observation-api-fixture'
import { connectWorkbenchCloseApiOwner } from './helpers/workbench-close-api-owner'
import { sessionStopReceipt } from './helpers/session-stop-receipt'
import { deferred } from './helpers/deferred'
import type { RuntimeEvent, RuntimeSnapshot } from '../src/shared/contracts'

const initial = useAppStore.getState()
const config = { ...composerConfig, executors: {} }
const closed = composerSession('closed-agent'), healthy = composerSession('healthy-agent')
const originalRegion = { kind: 'agent', regionId: 'closed-region', phase: 'attached', workspaceId: 'workspace', sessionId: closed.id } as const
const originalTab = createWorkbenchTab('closed-tab', originalRegion)
const survivor = addWorkbenchRegion(createWorkbenchTab('survivor-tab', { kind: 'agent', regionId: 'healthy-region', phase: 'attached', workspaceId: 'workspace', sessionId: healthy.id }),
  'healthy-region', 'right', { kind: 'file', regionId: 'file-region', workspaceId: 'workspace', path: 'retained.md' })
let directory: string, owner: AgentMuxSpatialStateStore, dispose: (() => void) | undefined
let snapshot: RuntimeSnapshot

function removed(runId = closed.control.run.runId, hostId = 'local'): RuntimeEvent {
  return { type: 'core', hostId, event: { type: 'run-removed', agentSessionId: closed.id,
    run: { runId }, evidence: { source: 'user', observedAt: Date.now(), run: { runId } } } }
}
function retire() {
  snapshot = { ...snapshot, sessions: snapshot.sessions.filter(session => session.id !== closed.id) }
  useAppStore.getState().applyEvent(removed())
}
beforeEach(async () => {
  useAppStore.setState(initial, true)
  vi.spyOn(useAppStore.persist, 'hasHydrated').mockReturnValue(true)
  vi.spyOn(api.config, 'get').mockResolvedValue(config)
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader())
  directory = await mkdtemp(join(tmpdir(), 'agentmux-closed-tabs-'))
  const user = new WorkbenchUserStateStore(join(directory, 'user.json'))
  vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(() => user.read())
  vi.spyOn(api.ui, 'importWorkbenchState').mockImplementation(value => user.importIfAbsent(value))
  vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(value => user.write(value))
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue()
  owner = new AgentMuxSpatialStateStore(join(directory, 'spatial.json'))
  vi.spyOn(api.spatial, 'read').mockImplementation(() => owner.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(input => owner.commit(input))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => owner.subscribe(listener))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(input => owner.retainDisplayLabels(input))
  const tabs = { [originalTab.id]: originalTab, [survivor.id]: survivor }
  const layouts = { workspace: createWorkspaceLayout('group', Object.keys(tabs)) }
  snapshot = { sessions: [closed, healthy], recoveryCandidates: [] }
  vi.spyOn(api.sessions, 'snapshot').mockImplementation(async () => snapshot)
  vi.spyOn(api.sessions, 'recover').mockImplementation(async control => ({ kind: 'reattachable', session: control.kind === 'agent' && control.agentSessionId === closed.id ? closed : healthy }))
  vi.spyOn(api.sessions, 'stop').mockImplementation(async (control, operationId) =>
    control.kind === 'agent' ? sessionStopReceipt(control, operationId!) : undefined)
  await owner.commit({ expectedRevision: 0, graph: desktopSpatialGraph({ ...initial, config, tabs, layouts, sessions: snapshot.sessions }, []) })
  useAppStore.setState({ loading: true, restoredWorkbench: { tabs, layouts }, activeWorkspaceId: 'workspace',
    agentComposerDrafts: { [closed.id]: 'Closed original draft', [healthy.id]: 'Healthy original draft' } })
  dispose = await useAppStore.getState().initialize()
  await vi.waitFor(() => expect(api.sessions.recover).toHaveBeenCalledTimes(2))
  await useAppStore.getState().retryWorkbenchSave()
  expect(useAppStore.getState().workbenchSaveWarning).toBeNull()
})
afterEach(async () => {
  dispose?.(); dispose = undefined
  vi.restoreAllMocks(); useAppStore.setState(initial, true)
  await rm(directory, { recursive: true, force: true })
})
async function expectClosed(expectedLayout = survivor.layout) {
  await useAppStore.getState().retryWorkbenchSave()
  const saved = (await owner.readForLayout())!
  expect(saved.graph.tabs.map(tab => tab.tabId)).toEqual([survivor.id])
  expect(saved.graph.regions.map(region => region.regionId).sort()).toEqual(['file-region', 'healthy-region'])
  expect(saved.graph.resources).not.toHaveProperty('tab:closed-tab')
  expect(saved.graph.resources).not.toHaveProperty('region:closed-region')
  expect(saved.graph.tabLayouts).not.toHaveProperty(originalTab.id)
  expect(Object.keys(useAppStore.getState().tabs)).toEqual([survivor.id])
  expect(useAppStore.getState().tabs[survivor.id]?.regions).toEqual(survivor.regions)
  expect(useAppStore.getState().tabs[survivor.id]?.layout).toEqual(expectedLayout)
  expect(useAppStore.getState().layouts.workspace?.groups[0]?.tabOrder).toEqual([survivor.id])
  expect(useAppStore.getState().agentComposerDrafts).toEqual({ [closed.id]: 'Closed original draft', [healthy.id]: 'Healthy original draft' })
  expect(useAppStore.getState().sessions.find(session => session.id === healthy.id)?.control).toEqual(healthy.control)
  expect(useAppStore.getState().workbenchSaveWarning).toBeNull()
  const zoneId = saved.graph.tabs.find(tab => tab.tabId === survivor.id)!.zoneId!
  const state = useAppStore.getState()
  const projection = resolveWorkbenchZone(zoneId, { ...saved.graph, locations: [] }, state.layouts, state.tabs,
    'closed-agent-zone', [], () => {})
  // Space navigation composes retained unplaced entities into a separate column.
  // A closed entity must not reappear there when the user returns to this Zone.
  expect(projection?.composition?.groups.map(group => ({ id: group.id, tabs: group.tabOrder }))).toEqual([{ id: 'group', tabs: [survivor.id] }])
}

async function closeOriginalTab(keepAgentSessions: boolean, expectRemoval = true) {
  const closeOwner = await connectWorkbenchCloseApiOwner()
  try {
    const state = useAppStore.getState()
    const approved = await state.prepareWorkbenchClose({
      target: { kind: 'tab-occurrence', displayWorkspaceId: 'workspace', groupId: 'group', tabId: originalTab.id },
      keepAgentSessions
    })
    const applied = await state.closeTab('workspace', 'group', originalTab.id, { keepAgentSessions, approved })
    const { operation } = await api.workbenchClose.call('space.close.inspect', { operationId: approved.operationId })
    // A preview can remove the view, but only the native client confirms a durable save.
    expect(applied).toBe(expectRemoval && !__AGENTMUX_WEB_PREVIEW__)
    if (expectRemoval) {
      expect(operation).toMatchObject({
        outcome: __AGENTMUX_WEB_PREVIEW__ ? 'unknown' : 'applied', diskDurability: 'confirmed',
        clientProjection: { applied: true, removedRegions: ['closed-region'], retainedRegions: [],
          save: { diskDurability: __AGENTMUX_WEB_PREVIEW__ ? 'unconfirmed' : 'confirmed' } },
        spatialContribution: { save: { diskDurability: 'confirmed' } }
      })
    }
    return operation!
  } finally { await closeOwner.dispose() }
}

it('commits exact Core retirement before a spatial save can restore the removed Tab', async () => {
  retire()
  await expectClosed()
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it.each(['new', 'retained', 'joined'] as const)('Stop & Close persists the deletion when run-removed arrives before the %s stop reply', async admission => {
  vi.mocked(api.sessions.stop).mockImplementation(async (control, operationId) => {
    retire()
    await Promise.resolve()
    return control.kind === 'agent' ? { ...sessionStopReceipt(control, admission === 'new' ? operationId! : 'original-stop'), admission } : undefined
  })
  await closeOriginalTab(false)
  await expectClosed()
  expect(api.sessions.stop).toHaveBeenCalledExactlyOnceWith(closed.control, expect.any(String))
})

it.each(['same-id', 'other-id', 'region', 'missing-ack', 'wrong-run'] as const)('does not certify the early Stop deletion with a %s conflict', async conflict => {
  const replacement = { ...closed, id: conflict === 'other-id' ? 'new-display-id' : closed.id,
    control: { ...closed.control, run: { runId: 'replacement-run' } } }
  vi.mocked(api.sessions.stop).mockImplementation(async (control, operationId) => {
    retire()
    if (conflict === 'same-id' || conflict === 'other-id') {
      useAppStore.setState({ sessions: [healthy, replacement] })
    } else if (conflict === 'region') {
      const other = addWorkbenchRegion(survivor, 'healthy-region', 'down', { ...originalRegion, sessionId: healthy.id })
      useAppStore.setState({ tabs: { [survivor.id]: other } })
    }
    if (conflict === 'missing-ack' || control.kind !== 'agent') return
    return conflict === 'wrong-run' ? { ...sessionStopReceipt(replacement.control, 'original-stop'), admission: 'joined' } : sessionStopReceipt(control, operationId!)
  })
  const operation = await closeOriginalTab(false, false)
  expect(operation.outcome).not.toBe('applied')
  expect(operation.clientProjection.applied).toBe(false)
  expect(api.sessions.stop).toHaveBeenCalledExactlyOnceWith(closed.control, expect.any(String))
  if (conflict === 'same-id' || conflict === 'other-id') expect(useAppStore.getState().sessions).toContainEqual(replacement)
  if (conflict === 'region') expect(useAppStore.getState().tabs[survivor.id]?.regions['closed-region']).toMatchObject({ sessionId: healthy.id })
})

it('keeps a successor buffered during reconnect outside the early Stop receipt', async () => {
  const pending = deferred<RuntimeSnapshot>()
  vi.mocked(api.sessions.stop).mockImplementation(async (control, operationId) => {
    retire()
    vi.mocked(api.sessions.snapshot).mockReturnValueOnce(pending.promise)
    useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'connection-state', state: 'restored',
      observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' }, evidence: { source: 'agentmux', observedAt: Date.now() } } })
    useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'agent-session', session: {
      kind: 'agent', hostId: 'local', agentSessionId: closed.control.agentSessionId, providerId: closed.providerId, executorId: closed.executorId,
      workspacePath: closed.workspacePath, run: { runId: 'successor' }, retiredRuns: [closed.control.run], createdAt: closed.createdAt, updatedAt: Date.now()
    } } })
    return control.kind === 'agent' ? sessionStopReceipt(control, operationId!) : undefined
  })
  try {
    const operation = await closeOriginalTab(false, false)
    expect(operation.clientProjection.applied).toBe(false)
  } finally {
    const successor = { ...closed, control: { ...closed.control, run: { runId: 'successor' } }, updatedAt: Date.now() }
    snapshot = { ...snapshot, sessions: [healthy, successor] }
    pending.resolve(snapshot)
  }
  await vi.waitFor(() => expect(useAppStore.getState().sessions.find(s => s.id === closed.id)?.control.run.runId).toBe('successor'))
})

async function openDirtySplit() {
  const key = documentKey('workspace', 'retained.md')
  useAppStore.setState(state => ({
    layouts: { workspace: moveTabToNewGroup(state.layouts.workspace!, originalTab.id, 'group', 'group', 'right', 'other') },
    documents: { ...state.documents, [key]: { path: 'retained.md', content: 'Original unsaved draft', revision: 'draft-file' } },
    dirtyDocuments: { ...state.dirtyDocuments, [key]: true }
  }))
  await useAppStore.getState().retryWorkbenchSave()
  return key
}
async function savedDraft(key: string) {
  const raw = __AGENTMUX_WEB_PREVIEW__ ? localStorage.getItem(WORKBENCH_USER_STATE_KEY) : await api.ui.readWorkbenchState()
  return JSON.parse(raw!).state.documents[key]?.content
}

it.each(['tab-occurrence', 'region', 'file alone'] as const)('keeps the original draft and reports the retained %s when another Group acquires the Tab during save', async kind => {
  const key = await openDirtySplit()
  const closeOwner = await connectWorkbenchCloseApiOwner()
  try {
    const state = useAppStore.getState()
    const placement = { displayWorkspaceId: 'workspace', groupId: 'group', tabId: survivor.id }
    const target = kind === 'region' ? { ...placement, kind, regionId: 'file-region' } : { ...placement, kind: 'tab-occurrence' as const }
    const prepared = await state.prepareWorkbenchClose({ target, keepAgentSessions: true })
    expect(prepared.plan.projection.drafts).toMatchObject([{ document: { path: 'retained.md' } }])
    let added = false
    vi.mocked(api.spatial.commit).mockImplementationOnce(async input => {
      const saved = kind !== 'file alone'
        ? await owner.bind({ kind: 'tab-group', displayWorkspaceId: 'workspace', groupId: 'other', tabId: survivor.id }, false)
        : await owner.commit({ expectedRevision: input.expectedRevision, allowEntityRemoval: true, graph: desktopSpatialGraph({
          ...state, tabs: { ...state.tabs, [survivor.id]: createWorkbenchTab(survivor.id, survivor.regions['file-region']!) },
          layouts: { workspace: addTabOccurrence(state.layouts.workspace!, 'other', survivor.id)! }
        }, []) })
      added = saved.graph.layouts.workspace!.groups.find(group => group.id === 'other')!.tabOrder.includes(survivor.id)
      return owner.commit(input)
    })
    const applied = await state.applyWorkbenchClose(prepared)
    expect(added).toBe(true)
    const saved = (await new AgentMuxSpatialStateStore(owner.path).readForLayout())!.graph
    expect(saved.layouts.workspace!.groups.find(group => group.id === 'other')?.tabOrder).toContain(survivor.id)
    expect(saved.regions.find(region => region.regionId === 'file-region')?.tabId).toBe(survivor.id)
    expect(useAppStore.getState().tabs[survivor.id]?.regions['file-region']?.kind).toBe('file')
    expect(useAppStore.getState().documents[key]?.content).toBe('Original unsaved draft')
    expect(useAppStore.getState().dirtyDocuments[key]).toBe(true)
    expect(await savedDraft(key)).toBe('Original unsaved draft')
    expect(applied).toBe(false)
    const { operation } = await api.workbenchClose.call('space.close.inspect', { operationId: prepared.operationId })
    expect(operation?.clientProjection).toMatchObject({
      applied: false, removedRegions: kind === 'file alone' ? ['healthy-region'] : [],
      retainedRegions: kind === 'tab-occurrence' ? expect.arrayContaining(['file-region', 'healthy-region']) : ['file-region']
    })
    expect(operation?.spatialContribution.save).toMatchObject({ layoutApplied: false, diskDurability: 'confirmed' })
    expect(api.sessions.stop).not.toHaveBeenCalled()
  } finally { await closeOwner.dispose() }
})

it('reports the surviving Tab when a new file replaces every original Region', async () => {
  await openDirtySplit()
  const closeOwner = await connectWorkbenchCloseApiOwner()
  try {
    const state = useAppStore.getState()
    const target = { kind: 'tab-occurrence' as const, displayWorkspaceId: 'workspace', groupId: 'group', tabId: survivor.id }
    const prepared = await state.prepareWorkbenchClose({ target, keepAgentSessions: true })
    const replacement = createWorkbenchTab(survivor.id, {
      kind: 'file', workspaceId: 'workspace', regionId: 'new-file', path: 'replacement.md'
    })
    vi.mocked(api.spatial.commit).mockImplementationOnce(async input => {
      await owner.commitLayout({ expectedRevision: input.expectedRevision, allowEntityRemoval: true,
        graph: desktopSpatialGraph({ ...state, tabs: { ...state.tabs, [survivor.id]: replacement } }, []) })
      return owner.commitLayout(input)
    })
    expect(await state.applyWorkbenchClose(prepared)).toBe(false)
    const { operation } = await api.workbenchClose.call('space.close.inspect', { operationId: prepared.operationId })
    expect(operation?.clientProjection).toMatchObject({
      applied: false, removedRegions: expect.arrayContaining(['healthy-region', 'file-region']), retainedRegions: []
    })
    const saved = (await owner.readForLayout())!.graph
    expect(saved.layouts.workspace!.groups.filter(g => g.tabOrder.includes(survivor.id))).toHaveLength(1)
    expect(useAppStore.getState().tabs[survivor.id]?.regions['new-file']).toMatchObject({ path: 'replacement.md' })
    expect(api.sessions.stop).not.toHaveBeenCalled()
  } finally { await closeOwner.dispose() }
})

it.each(['confirmed', 'newer edit', 'unconfirmed'])('discards only the draft covered by a confirmed close (%s)', async mode => {
  const key = await openDirtySplit()
  const closeOwner = await connectWorkbenchCloseApiOwner()
  try {
    const state = useAppStore.getState()
    const prepared = await state.prepareWorkbenchClose({
      target: { kind: 'tab-occurrence', displayWorkspaceId: 'workspace', groupId: 'group', tabId: survivor.id },
      keepAgentSessions: true
    })
    if (mode === 'newer edit') vi.mocked(api.spatial.commit).mockImplementationOnce(input => {
      useAppStore.setState(s => ({ documents: { ...s.documents, [key]: { ...s.documents[key]!, content: 'Later draft' } } }))
      return owner.commit(input)
    })
    if (mode === 'unconfirmed') vi.mocked(api.spatial.commit).mockRejectedValue(new Error('Spatial save unavailable'))
    await state.applyWorkbenchClose(prepared)
    const { operation } = await api.workbenchClose.call('space.close.inspect', { operationId: prepared.operationId })
    const confirmed = mode !== 'unconfirmed'
    expect(operation?.spatialContribution.save?.diskDurability).toBe(confirmed ? 'confirmed' : 'unconfirmed')
    expect(operation?.clientProjection.save?.clientStateWritten).toBe(true)
    expect((await owner.readForLayout())!.graph.tabs.some(tab => tab.tabId === survivor.id)).toBe(!confirmed)
    const draft = mode === 'confirmed' ? undefined : mode === 'newer edit' ? 'Later draft' : 'Original unsaved draft'
    expect(useAppStore.getState().documents[key]?.content).toBe(draft)
    expect(await savedDraft(key)).toBe(draft)
    expect(api.sessions.stop).not.toHaveBeenCalled()
  } finally { await closeOwner.dispose() }
})

it('checks the latest spatial position when another owner reuses the Region during the save', async () => {
  const entered = deferred<void>(), release = deferred<void>()
  const before = (await owner.readForLayout())!
  const execute = useAppStore.getState().executeWorkbenchClose
  vi.spyOn(useAppStore.getState(), 'executeWorkbenchClose').mockImplementation(request => {
    const result = execute(request)
    if (request.operation === 'workbench.close.commit') entered.resolve()
    return result
  })
  vi.mocked(api.spatial.commit).mockImplementationOnce(async input => { await release.promise; return owner.commit(input) })
  vi.mocked(api.sessions.stop).mockImplementation(async (control, operationId) => {
    retire()
    return control.kind === 'agent' ? sessionStopReceipt(control, operationId!) : undefined
  })
  const closing = closeOriginalTab(false, false)
  try {
    await entered.promise
    const other = addWorkbenchRegion(survivor, 'healthy-region', 'down', { ...originalRegion, sessionId: healthy.id })
    const graph = desktopSpatialGraph({ ...useAppStore.getState(), tabs: { [survivor.id]: other } }, [])
    await owner.commit({ expectedRevision: before.revision, graph, allowEntityRemoval: true })
  } finally { release.resolve() }
  const operation = await closing
  expect(operation.clientProjection.applied).toBe(false)
  expect(operation.clientProjection.save?.layoutApplied).toBe(false)
  expect(operation.spatialContribution.save?.layoutApplied).toBe(false)
  expect((await owner.readForLayout())!.graph.regions.find(region => region.regionId === 'closed-region')?.agentSessionId).toBe(healthy.id)
})

it('buffered retirement during reconnect commits the same spatial deletion', async () => {
  let release!: (value: RuntimeSnapshot) => void
  const pending = new Promise<RuntimeSnapshot>(resolve => { release = resolve })
  vi.mocked(api.sessions.snapshot).mockReturnValueOnce(pending)
  useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'connection-state', state: 'restored', observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' }, evidence: { source: 'agentmux', observedAt: Date.now() } } })
  try {
    retire(); release(snapshot)
    await vi.waitFor(() => expect(useAppStore.getState().sessions.map(session => session.id)).not.toContain(closed.id))
    await expectClosed()
  } finally { release(snapshot) }
})

it('an exact retired recovery result removes the original workface durably', async () => {
  vi.mocked(api.sessions.recover).mockResolvedValueOnce({ kind: 'retired', agentSessionId: closed.id, previousRun: closed.control.run, evidence: { kind: 'user-retired', observedAt: Date.now() } })
  await useAppStore.getState().recoverSession(closed.id)
  await expectClosed()
})

it('a late retired recovery reply cannot persist deletion of the same Session on a newer Run', async () => {
  let release!: (value: Awaited<ReturnType<typeof api.sessions.recover>>) => void
  const pending = new Promise<Awaited<ReturnType<typeof api.sessions.recover>>>(resolve => { release = resolve })
  vi.mocked(api.sessions.recover).mockReturnValueOnce(pending)
  const recovery = useAppStore.getState().recoverSession(closed.id)
  const replacement = { ...closed, control: { ...closed.control, run: { runId: 'replacement-run' } } }
  useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === closed.id ? replacement : session) }))
  release({ kind: 'retired', agentSessionId: closed.id, previousRun: closed.control.run, evidence: { kind: 'user-retired', observedAt: Date.now() } })
  await recovery
  await useAppStore.getState().retryWorkbenchSave()
  expect(Object.keys(useAppStore.getState().tabs)).toEqual([originalTab.id, survivor.id])
  expect(useAppStore.getState().sessions.find(session => session.id === closed.id)?.control).toEqual(replacement.control)
  expect(useAppStore.getState().tabs[originalTab.id]?.regions['closed-region']).toEqual(originalTab.regions['closed-region'])
  expect(useAppStore.getState().agentComposerDrafts[closed.id]).toBe('Closed original draft')
  expect(useAppStore.getState().sessions.find(session => session.id === healthy.id)?.control).toEqual(healthy.control)
  expect((await owner.readForLayout())!.graph.tabs.map(tab => tab.tabId)).toEqual([originalTab.id, survivor.id])
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('retirement removes only its Region from a shared Tab and preserves the surviving original topology', async () => {
  const mixed = addWorkbenchRegion(survivor, 'healthy-region', 'down', { ...originalTab.regions['closed-region']!, regionId: 'closed-shared-region' })
  useAppStore.setState(state => ({ tabs: { ...state.tabs, [survivor.id]: mixed } }))
  await useAppStore.getState().retryWorkbenchSave()
  retire()
  await expectClosed({ activeRegionId: 'healthy-region', root: { type: 'split', direction: 'horizontal', ratio: 2 / 3,
    first: { type: 'leaf', regionId: 'healthy-region' }, second: { type: 'leaf', regionId: 'file-region' } } })
})

it('wrong Run, wrong Host, empty inventory and unknown recovery retain the original workfaces', async () => {
  useAppStore.getState().applyEvent(removed('another-run'))
  useAppStore.getState().applyEvent(removed(closed.control.run.runId, 'another-host'))
  vi.mocked(api.sessions.recover).mockResolvedValueOnce({ kind: 'unavailable', agentSessionId: closed.id, previousRun: closed.control.run, reason: 'unknown-session', evidence: { kind: 'unknown-session' } })
  await useAppStore.getState().recoverSession(closed.id)
  snapshot = { sessions: [], recoveryCandidates: [] }
  useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'connection-state', state: 'restored', observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' }, evidence: { source: 'agentmux', observedAt: Date.now() } } })
  await useAppStore.getState().retryWorkbenchSave()
  expect(Object.keys(useAppStore.getState().tabs)).toEqual([originalTab.id, survivor.id])
  expect((await owner.readForLayout())!.graph.tabs.map(tab => tab.tabId)).toEqual([originalTab.id, survivor.id])
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('Keep Session & Close remains closed through membership refresh and explicit reopening preserves its Run', async () => {
  await closeOriginalTab(true)
  const refreshed = { ...closed, updatedAt: closed.updatedAt + 1 }
  snapshot = { ...snapshot, sessions: [refreshed, healthy] }
  useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'connection-state', state: 'restored', observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' }, evidence: { source: 'agentmux', observedAt: Date.now() } } })
  await vi.waitFor(() => expect(useAppStore.getState().sessions.find(session => session.id === closed.id)?.updatedAt).toBe(refreshed.updatedAt))
  await expectClosed()
  expect(useAppStore.getState().sessions.find(session => session.id === closed.id)?.control).toEqual(closed.control)
  expect(useAppStore.getState().selectSession(closed.id)).toBe(true)
  await useAppStore.getState().retryWorkbenchSave()
  const regions = (await owner.readForLayout())!.graph.regions.filter(region => region.agentSessionId === closed.id)
  expect(regions).toHaveLength(1)
  expect(regions[0]!.runId).toBe(closed.control.run.runId)
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('keeps the attached Agent and unresolved leaf after a rejected Launcher close and the next Store save', async () => {
  const tabId = survivor.id, regionId = 'new-launcher'
  const closeOwner = await connectWorkbenchCloseApiOwner()
  try {
    const write = vi.mocked(api.spatial.commit).mockImplementation(input => owner.commitLayout(input))
    useAppStore.setState(state => ({ tabs: { ...state.tabs, [tabId]: addWorkbenchRegion(state.tabs[tabId]!, 'file-region', 'right',
      { kind: 'launcher', workspaceId: 'workspace', regionId }) } }))
    await useAppStore.getState().retryWorkbenchSave()
    const state = useAppStore.getState(), before = (await owner.readForLayout())!
    expect(before.graph.regions.find(region => region.regionId === regionId)).toMatchObject({ tabId, kind: 'launcher' })
    const target = { kind: 'region' as const, tabId, regionId, displayWorkspaceId: 'workspace', groupId: 'group' }
    const prepared = await state.prepareWorkbenchClose({ target, keepAgentSessions: true })
    const split = addWorkbenchRegion(state.tabs[tabId]!, 'file-region', 'down', {
      kind: 'file', workspaceId: 'workspace', path: 'later.md', regionId: 'unresolved'
    })
    const remote = desktopSpatialGraph({ ...state, tabs: { ...state.tabs, [tabId]: split } }, [], before.graph)
    const missing = remote.regions.find(region => region.regionId === 'unresolved')!
    remote.regions = remote.regions.filter(region => region !== missing)
    const attachment = { tabId, regionId, agentSessionId: closed.control.agentSessionId, runId: closed.control.run.runId,
      execution: { hostId: closed.hostId, cwd: closed.workspacePath } }
    let attached = false
    write.mockImplementationOnce(async input => {
      if (!input.allowEntityRemoval || input.graph.regions.some(region => region.regionId === regionId)) throw Error('Expected the original Launcher removal')
      await owner.commitLayout({ expectedRevision: before.revision, graph: remote })
      const receipt = await owner.attachLauncherAgent({ ...attachment, resource: { workspaceId: 'workspace', phase: 'attached',
        agentPresentation: { hostId: closed.hostId, agentSessionId: closed.control.agentSessionId, sessionId: closed.id } } })
      attached = receipt.outcome === 'attached'
      return owner.commitLayout(input)
    })
    const applied = await state.applyWorkbenchClose(prepared)
    expect(attached).toBe(true)
    expect(applied).toBe(false)
    const { operation } = await api.workbenchClose.call('space.close.inspect', { operationId: prepared.operationId })
    expect(operation).toMatchObject({ outcome: 'partial', clientProjection: { applied: false, retainedRegions: [regionId], removedRegions: [] } })
    // The mounted fallback still shows the old Launcher. Its next capture must not publish it back to Core.
    const separate = { kind: 'file', workspaceId: 'workspace', path: 'other.md', regionId: 'other-file' } as const
    useAppStore.setState(current => ({ tabs: { ...current.tabs, [originalTab.id]: addWorkbenchRegion(
      current.tabs[originalTab.id]!, originalRegion.regionId, 'down', separate) } }))
    await useAppStore.getState().retryWorkbenchSave()
    const saved = (await new AgentMuxSpatialStateStore(owner.path).readForLayout())!
    expect(saved.graph.regions.find(region => region.regionId === regionId)).toMatchObject({ ...attachment, kind: 'agent' })
    expect(saved.graph.tabLayouts[tabId]!.root).toEqual(split.layout.root)
    expect(saved.graph.resources['region:unresolved']).toMatchObject({ path: 'later.md' })
    expect(saved.graph.regions.some(region => region.regionId === 'unresolved')).toBe(false)
    expect(saved.graph.regions.find(region => region.regionId === separate.regionId)).toMatchObject({ tabId: originalTab.id, kind: 'file' })
    expect(api.sessions.stop).not.toHaveBeenCalled()
    // The old leaf cannot overwrite the Agent, but a new local split on this very Tab is still an edit.
    const sibling = { kind: 'file', workspaceId: 'workspace', path: 'sibling.md', regionId: 'sibling-file' } as const
    useAppStore.setState(current => ({ tabs: { ...current.tabs,
      [tabId]: addWorkbenchRegion(current.tabs[tabId]!, 'file-region', 'down', sibling) } }))
    await useAppStore.getState().retryWorkbenchSave()
    const edited = (await new AgentMuxSpatialStateStore(owner.path).readForLayout())!
    expect(edited.graph.regions.find(region => region.regionId === regionId)).toMatchObject({ ...attachment, kind: 'agent' })
    expect(edited.graph.tabs.find(tab => tab.tabId === tabId)?.regionIds).toEqual(
      expect.arrayContaining(['unresolved', regionId, sibling.regionId]))
    // A complete projection must take over from the fallback, including the Agent on the original leaf.
    await owner.commitLayout({ expectedRevision: edited.revision, graph: { ...edited.graph, regions: [...edited.graph.regions, missing] } })
    await useAppStore.getState().retryWorkbenchSave()
    const repaired = useAppStore.getState().tabs[tabId]!
    expect(repaired.regions[regionId]).toMatchObject({ kind: 'agent', sessionId: closed.id })
    expect(repaired.regions.unresolved).toMatchObject({ kind: 'file', path: 'later.md' })
    expect(repaired.regions[sibling.regionId]).toMatchObject(sibling)
  } finally { await closeOwner.dispose() }
})
