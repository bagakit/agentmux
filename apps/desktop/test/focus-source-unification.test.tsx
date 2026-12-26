// @vitest-environment happy-dom
import { act, createElement, useCallback } from 'react'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
// Native terminal/PTY painting is the only product leaf replaced in this scene.
vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: ({ session }: { session: { id: string; control: { run: { runId: string } } } }) => createElement('div', { 'data-fixture-original-terminal': session.id, 'data-native-run': session.control.run.runId }) }))
import { holdSourceOpening } from '../../../packages/core/test/helpers/settled-conversation-opening'
import { createSpaceSessionsFixture } from '../../../packages/core/test/helpers/space-session-fixture'
import { MeshSpaceConnections } from '../src/main/mesh-space-connections'
import { AgentMuxControlServer, AgentMuxError, connectAgentMuxRpc } from '@agentmux/core'
import { CONVERSATION_MAX_WINDOW_RECORDS } from '@agentmux/core/conversation'
import { decodeHostedValue } from '../../../packages/core/src/hosted-value'
import { privateEnvironment } from './helpers/workface-control-fixture'
import type { AgentMuxAgentSessionStore } from '../../../packages/core/src/agent-session-store'
import type { AgentMuxStoredAgentSession, AgentTimelineSnapshot } from '@agentmux/core'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { WorkspaceWorkbench } from '../src/renderer/src/components/WorkspaceWorkbench'
import { executionFocusPresentation, mainFocusPresentation } from '../src/renderer/src/lib/focus-tab-projection'
import { workbenchSelectionCatalog } from '../src/renderer/src/lib/desktop-focus-navigation'
import { workbenchProjectionSlotId, workbenchRegionProjectionSlotId, type WorkbenchProjectionSelection } from '../src/renderer/src/lib/workbench-projection'
import type { WorkbenchViewTargets } from '../src/renderer/src/lib/workbench-presentation'
import { api } from '../src/renderer/src/lib/api'
import { agentBookmarks } from '../src/renderer/src/lib/agent-bookmarks'
import { restoreAgentFocus } from '../src/renderer/src/lib/agent-focus'
import { agentInformationPreview } from '../src/renderer/src/lib/agent-information-preview'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { createWorkspaceLayout, splitWorkbenchRegion } from '@agentmux/layout'
import { SOURCE_AGENT_LOCATIONS_UNSUPPORTED, spaceMountKey } from '../src/shared/space-mount'
import { originalSourceGroupProjectionId, originalSourceInputOwnerKey, originalSourceRegionProjectionId, originalSourceTabProjectionId, originalSourceWorkspaceId } from '../src/renderer/src/lib/original-space-navigation'
import { mountedRegionKey, mountedSpaceInput } from '../src/renderer/src/lib/space-mount-view'
import * as mountedSessions from '../src/renderer/src/lib/space-mount-sessions'
import { inspectConversationConsumers } from '../src/renderer/src/lib/conversation-consumer-observation'
import { createAgentDirectorySelector, filterAgentDirectory } from '../src/renderer/src/lib/agent-directory'
import { focusContextIdentityKey } from '../src/renderer/src/lib/focus-context-identity'
import * as sourceModel from '../src/renderer/src/lib/focus-source-model'
import { DEFAULT_CONFIG } from '../src/main/config-store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { spaceMountTransport } from './helpers/space-mount-fixture'
import { sourceMoteDiagnosticsCli } from './helpers/mote-diagnostics-cli'

const dom = composerDOM({ agentInformation: true }), cleanup: Array<() => unknown | Promise<unknown>> = []
const sourceProjectionObservation = vi.hoisted(() => ({ value: undefined as ReturnType<typeof import('../src/renderer/src/lib/use-focus-sources').useFocusSources> | undefined }))
// Observe the original Hook result; facts, readers and routing remain unchanged.
vi.mock('../src/renderer/src/lib/use-focus-sources', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/renderer/src/lib/use-focus-sources')>()
  return { ...actual, useFocusSources(...args: Parameters<typeof actual.useFocusSources>) {
    const result = actual.useFocusSources(...args); sourceProjectionObservation.value = result; return result
  } }
})
afterEach(async () => { await dom.render(null); for (const dispose of cleanup.splice(0).reverse()) await dispose() })
const foreignRecap = '原远端自己的非空分析结论，沿原 Provider 和有界阅读载体消费。'
const SID = 'same-original-sid', localName = '原本机任务：核对分析结果', localRecap = '原本机已经核对的业务结论，不能借给另一个 Runtime。'
const timeline = (sid: string, text: string): AgentTimelineSnapshot => ({ agentSessionId: sid, revision: 1, items: [{ id: 'original-answer', agentSessionId: sid, kind: 'assistant_message', title: 'Original answer', source: 'native-hook', status: 'complete', content: text, createdAt: 1, updatedAt: 1 }] })

/** App's single window owner plus the exact Focus projection destination. */
function MainFocusFixture({ navigate, regionOnly = false }: { navigate: (id: string) => void; regionOnly?: boolean }) {
  const state = useAppStore(), catalog = workbenchSelectionCatalog(state)
  const select = useCallback((reference: WorkbenchProjectionSelection) => { const current = useAppStore.getState(); current.selectMainRegion(reference, current.workbenchSpaceSelection) }, [])
  const presentation = mainFocusPresentation(state.workbenchSpaceSelection, state.tabs, catalog, select, regionOnly ? 'region' : 'tab')
  const projection = presentation.projection, reference = projection?.selection[0]
  const focusVisible = state.mainSurface === 'agents' && state.focusView === 'list'
  const viewTargets: WorkbenchViewTargets = reference && projection ? { [reference.tabId]: [{
    hostId: (projection.entity.kind === 'region' ? workbenchRegionProjectionSlotId : workbenchProjectionSlotId)(`${projection.presentationId}-slot`, reference),
    active: focusVisible, visible: focusVisible, surface: 'focus', retainedRegionId: reference.regionId, projection, reference,
    onSelectRegion: regionId => select({ ...reference, regionId })
  }] } : {}
  return <>
    <GlobalFocusSurface workspaceOpen={Boolean(state.workbenchSpaceSelection)} onSelectContext={navigate} onSelectLocation={select}
      presentation={presentation} regionOnly={regionOnly} viewTargets={viewTargets} />
    {[...new Set(Object.values(state.tabs).map(tab => tab.workspaceId))].map(workspaceId => <WorkspaceWorkbench key={workspaceId}
      workspaceId={workspaceId} visible={state.mainSurface === 'workbench' && state.activeWorkspaceId === workspaceId} viewTargets={viewTargets} />)}
  </>
}

/** Real original Core/Space and scoped Unix→Main→IPC→Preload→Renderer.
 * Native process state is the existing source fixture leaf. No unified hook,
 * Context, lane, card, filter, menu or preview implementation is mocked. */
async function fixture(options: { focusView?: 'list' | 'map'; pairedOnly?: boolean; foreign?: boolean; unavailable?: boolean; nativeUnavailable?: boolean; metadataUnknown?: boolean; sourceOnly?: boolean; legacyNoAdmission?: boolean; multiple?: boolean; missing?: boolean; unconfirmed?: boolean; staleRun?: boolean; unobservedRun?: boolean; largeHistory?: boolean; historyImage?: boolean; originalSkills?: boolean; unmountedKind?: 'folder' | 'topic' | 'mote'; occurrence?: 'none' | 'two'; separateLocalRuntime?: boolean } = {}) {
  // Happy DOM has no layout. This source scene shows all its cards. Deliver
  // actual intersections at the browser boundary, after the placement commits.
  const originalObserver = window.IntersectionObserver
  window.IntersectionObserver = class extends originalObserver {
    constructor(private readonly notify: IntersectionObserverCallback, options?: IntersectionObserverInit) { super(notify, options) }
    override observe(target: Element) {
      super.observe(target)
      if (target.hasAttribute('data-focus-card-body')) queueMicrotask(() => {
        this.notify([{ target, isIntersecting: true, time: window.performance.now(), rootBounds: new DOMRect(0, 0, 800, 600) } as IntersectionObserverEntry], this)
      })
    }
  }
  cleanup.push(() => { window.IntersectionObserver = originalObserver })
  const privateCleanup: Array<() => unknown | Promise<unknown>> = []
  const placementPath = options.originalSkills ? await mkdtemp(join(tmpdir(), 'amx-composer-skills-')) : '/b/project'
  if (options.originalSkills) privateCleanup.push(() => rm(placementPath, { recursive: true, force: true }))
  const original = await createSpaceSessionsFixture(privateCleanup, placementPath)
  const privateRoots = new Set([original.b.root, original.d.root])
  // A cancelled public Reader can finish its final physical IO just after its
  // logical release. Retry removal only for this scene's known private roots.
  cleanup.push(...privateCleanup.map(dispose => async () => {
    try { await dispose() } catch (cause) {
      const error = cause as NodeJS.ErrnoException
      if (error.code !== 'ENOTEMPTY' || !error.path || !privateRoots.has(error.path)) throw cause
      await rm(error.path, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    }
  }))
  const physicalReads: Promise<unknown>[] = []
  for (const source of [original.b, original.d]) {
    // Disposal instrumentation observes physical work below the cancellable public reader.
    const history = source.core as unknown as { readSessionHistoryPage(...args: unknown[]): Promise<unknown> }
    const read = history.readSessionHistoryPage.bind(source.core)
    vi.spyOn(history, 'readSessionHistoryPage').mockImplementation((...args) => { const pending = read(...args); physicalReads.push(pending); return pending })
  }
  // A cancelled logical Reader can settle before its physical Provider file read.
  // Drain exactly those owned reads before the fixture removes its private roots.
  cleanup.push(async () => { await Promise.allSettled(physicalReads) })

  const owner = options.foreign ? original.d : original.b, creationId = 'original-source-creation', now = Date.now()
  const executionWorkspacePath = options.originalSkills ? options.foreign ? join(owner.root, 'skills-workspace') : placementPath : options.foreign ? '/runtime-d/home' : '/b/project'
  if (options.originalSkills) {
    const provider = owner.core.providers.get('codex'), skillRoot = 'private-composer-skills-' + owner.owner.runtimeId
    owner.core.providers.replace({ ...provider, catalog: { ...provider.catalog, composer: { commands: provider.catalog.composer?.commands ?? [], skillRoots: [skillRoot] } } })
    await mkdir(join(executionWorkspacePath, skillRoot, 'original-skill'), { recursive: true })
    await writeFile(join(executionWorkspacePath, skillRoot, 'original-skill', 'SKILL.md'), '---\nname: Original workspace skill\ndescription: Exact original owner\n---\nOriginal skill body\n')
  }
  const before = await owner.put(SID)
  const transcriptPath = join(owner.root, 'original-native.jsonl')
  const originalInput = '原远端自己的输入，不是同 SID 本机输入。'
    + (options.historyImage ? ' @' + join(owner.root, '.agentmux', 'pasted', 'private-icon.png') : '')
    + (options.largeHistory ? '这是原始长正文。'.repeat(12000) + '原始长正文末尾' : '')
  const originalParts = [{ type: 'input_text', text: originalInput }, ...(options.historyImage ? [{ type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+i8egAAAAASUVORK5CYII=' }] : [])]
  await writeFile(transcriptPath, [{ type: 'session_meta', payload: { id: 'original-native-history', cwd: executionWorkspacePath } }, { type: 'response_item', timestamp: new Date(now - 2000).toISOString(), payload: { type: 'message', id: 'original-native-prompt', role: 'user', content: originalParts } }, { type: 'response_item', timestamp: new Date(now - 1000).toISOString(), payload: { type: 'message', id: 'original-native-response', role: 'assistant', content: [{ type: 'output_text', text: foreignRecap }] } }].map(value => JSON.stringify(value)).join('\n')+'\n')
  const session: AgentMuxStoredAgentSession = { ...before, updatedAt: now, workspacePath: executionWorkspacePath,
    creation: { createOperationId: creationId, initialPrompt: 'unknown' }, nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'original-native-history', transcriptPath }, semanticStatus: { state: 'working', source: 'native-hook', observedAt: now, stateEnteredAt: now } }
  await (owner.core as unknown as { registry: { put(value: AgentMuxStoredAgentSession, expected: AgentMuxStoredAgentSession['run']): Promise<void> } }).registry.put(session, before.run)
  const admitted = await original.admit(options.foreign ? 'D-in-B' : 'local', owner.owner.runtimeId, SID, creationId, undefined, executionWorkspacePath)
  let readMode: 'missing' | 'pending' | 'observed' = options.missing ? 'missing' : 'observed'
  let checkGate: Promise<void> | undefined, releaseCheck: (() => void) | undefined
  const store = Reflect.get(owner.core, 'store') as AgentMuxAgentSessionStore, originalRead = store.readMetadata.bind(store)
  // Both Core.readAgentSession and its authoritative opening cut consume this
  // original persistence leaf. No Core Session/summary protocol is mocked.
  const missingRead = options.missing ? vi.spyOn(store, 'readMetadata').mockImplementation(async id => {
    if (id !== SID) return originalRead(id)
    if (readMode === 'missing') return null
    if (readMode === 'pending') await checkGate
    return originalRead(id)
  }) : undefined
  // The controlled native leaf never leaves an unresolvable read in cleanup.
  cleanup.push(() => releaseCheck?.())
  const beginOriginalCheck = () => { readMode = 'pending'; checkGate = new Promise<void>(resolve => { releaseCheck = resolve }) }
  const finishOriginalCheck = () => { readMode = 'observed'; releaseCheck?.() }

  const config = structuredClone(DEFAULT_CONFIG)
  config.hosts = [{ id: 'local', kind: 'local', label: 'Original local owner' }, { id: 'source-route', kind: 'ssh', label: 'Original source route', hostname: 'source.invalid' }]
  config.workspaces = [{ id: 'original-b-project', kind: 'folder', hostId: 'local', path: placementPath, name: 'Ordinary analysis project' }]
  const localOwner = options.unmountedKind || options.separateLocalRuntime ? original.d : original.b
  if (options.unmountedKind) await localOwner.put(SID)
  const main = spaceMountTransport(cleanup, [
    { id: 'local', carrier: { forwardRpc: localOwner.rpc.call.bind(localOwner.rpc), subscribeRpc: localOwner.rpc.subscribe.bind(localOwner.rpc) } },
    { id: 'source-route', carrier: { forwardRpc: original.b.rpc.call.bind(original.b.rpc), subscribeRpc: original.b.rpc.subscribe.bind(original.b.rpc) } },
    { id: 'original-d-route', carrier: { forwardRpc: original.d.rpc.call.bind(original.d.rpc), subscribeRpc: original.d.rpc.subscribe.bind(original.d.rpc) } }
  ], config)
  const usePairedDevice = () => {
    const runtimeId = original.b.owner.runtimeId
    const offline = async () => { throw new AgentMuxError('Original SSH unavailable', 'CONTROL_TIMEOUT') }
    const route = main.routes.get('source-route')!
    Object.assign(route, { config: { ...config.hosts[1], runtimeId }, client: { forwardRpc: offline, subscribeRpc: offline } })
    const meshSpace = new MeshSpaceConnections(async () => { throw Error('No group') }, async () =>
      connectAgentMuxRpc({ endpoint: { transport: 'unix', path: original.b.server.path } }))
    cleanup.push(() => meshSpace.dispose())
    Object.assign(main.runtime, { meshSpace, savedDeviceRoutes: async (id: string) =>
      id === runtimeId ? [{ url: 'https://bound.invalid/', offer: { serverId: 'original' } }] : [] })
  }
  if (options.pairedOnly) usePairedDevice()
  // Preload sends cancellation without blocking the UI. Let Main finish releasing
  // each original conversation view before dismantling its private RPC carrier.
  const opened = vi.spyOn(main.runtime, 'openMountedSpaceMember')
  cleanup.push(async () => {
    const surfaces = await Promise.allSettled(opened.mock.results.map(result => result.value))
    await Promise.all(surfaces.map(result => result.status === 'fulfilled' ? result.value.dispose() : undefined))
  })
  const sourceDocument = (await original.b.spatial.read())!
  const originalTab = sourceDocument.graph.tabs.find(tab => tab.tabId === admitted.address.tabId)!
  const originalRegion = sourceDocument.graph.regions.find(region => region.regionId === admitted.address.regionId)!
  // The durable member can retain a previous Run while its original Session's
  // conversation remains readable. This is not permission to reuse that Run.
  const retainedMember = options.unobservedRun ? { ...originalRegion, runId: null } : options.staleRun ? { ...originalRegion, runId: 'source-retained-prior-run' } : originalRegion
  const { creationOperationId: _creation, ...retainedRegion } = originalRegion
  const secondRegion = options.multiple ? { ...retainedRegion, regionId: 'another-original-position' }
    : { regionId: 'original-browser-position', tabId: originalTab.tabId, kind: 'browser' as const, agentSessionId: null, runId: null, execution: null }
  const unconfirmedRegion = { ...retainedRegion, regionId: 'unknown-original-position', execution: null, runId: null }
  const otherUnconfirmedRegion = { ...unconfirmedRegion, regionId: 'another-unknown-position' }
  // Seed the complete original owner's business graph and private split together;
  // Source business apply intentionally does not carry another client's layout.
  const originalLayout = sourceDocument.graph.tabLayouts[originalTab.tabId]!
  await original.b.spatial.commit({ expectedRevision: sourceDocument.revision, graph: { ...sourceDocument.graph,
    ...(options.occurrence === 'none' ? { layouts: {} } : options.occurrence === 'two' ? {
      layouts: { ...sourceDocument.graph.layouts, 'other-original-display': createWorkspaceLayout('other-original-group', [originalTab.tabId]) }
    } : {}),
    spaces: sourceDocument.graph.spaces.map(space => space.spaceId === original.reference.spaceId && options.unmountedKind && options.unmountedKind !== 'folder'
      ? { ...space, kind: options.unmountedKind, name: options.unmountedKind === 'mote' ? 'Original Mote' : 'Original Topic', topicId: 'original-content' } : space),
    tabs: sourceDocument.graph.tabs.map(tab => tab.tabId === originalTab.tabId ? { ...tab, regionIds: [...tab.regionIds, secondRegion.regionId, ...(options.unconfirmed ? [unconfirmedRegion.regionId, otherUnconfirmedRegion.regionId] : [])] } : tab),
    regions: [...sourceDocument.graph.regions.map(region => region.regionId === originalRegion.regionId ? retainedMember : region), secondRegion, ...(options.unconfirmed ? [unconfirmedRegion, otherUnconfirmedRegion] : [])],
    tabLayouts: { ...sourceDocument.graph.tabLayouts, [originalTab.tabId]: options.unconfirmed
      ? splitWorkbenchRegion(splitWorkbenchRegion(splitWorkbenchRegion(originalLayout, originalLayout.activeRegionId, 'right', secondRegion.regionId), secondRegion.regionId, 'right', unconfirmedRegion.regionId), unconfirmedRegion.regionId, 'right', otherUnconfirmedRegion.regionId)
      : splitWorkbenchRegion(originalLayout, originalLayout.activeRegionId, 'right', secondRegion.regionId) } } })
  const nameTarget = { reference: original.reference, regionId: admitted.address.regionId, runtimeId: owner.owner.runtimeId, agentSessionId: SID, expectedAdmission: { kind: 'creation' as const, operationId: creationId } }
  if (!options.missing && !options.unconfirmed) await main.api.call('memberNameChange', { hostId: 'source-route', reference: original.reference, name: { object: 'agent', target: nameTarget, change: { kind: 'rename', operationId: 'source-name-operation', name: options.foreign ? '真正远端的独立任务' : localName, expectedNameRevision: 0, source: 'manual' } } })
  if (options.legacyNoAdmission) {
    const before = (await original.b.spatial.read())!, legacyRegionId = 'original-legacy-region'
    const { creationOperationId: _pin, ...legacy } = before.graph.regions.find(region => region.regionId === admitted.address.regionId)!
    const remap = (node: import('@agentmux/layout').WorkbenchViewLayout['root']): import('@agentmux/layout').WorkbenchViewLayout['root'] => node.type === 'leaf'
      ? { ...node, regionId: node.regionId === admitted.address.regionId ? legacyRegionId : node.regionId }
      : { ...node, first: remap(node.first), second: remap(node.second) }
    const layout = before.graph.tabLayouts[originalTab.tabId]!
    await original.b.spatial.commit({ expectedRevision: before.revision, allowEntityRemoval: true, graph: { ...before.graph,
      tabs: before.graph.tabs.map(tab => tab.tabId === originalTab.tabId ? { ...tab, regionIds: tab.regionIds.map(id => id === admitted.address.regionId ? legacyRegionId : id) } : tab),
      regions: [...before.graph.regions.filter(region => region.regionId !== admitted.address.regionId), { ...legacy, regionId: legacyRegionId }],
      tabLayouts: { ...before.graph.tabLayouts, [originalTab.tabId]: { ...layout, root: remap(layout.root), activeRegionId: legacyRegionId } } } })
  }
  vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (method, input, signal) => {
    if (method === 'resources') {
      // The real original owner answers this witness; workspaces are this scene's
      // already registered resource, not a guessed Host-name/runtime mapping.
      const witnessOwner = (input as { hostId: string }).hostId === 'local' ? localOwner : original.b
      const witnessed = await witnessOwner.rpc.call('runtime.owner.identity', {})
      return { hostId: (input as { hostId: string }).hostId, runtimeId: witnessed.owner.runtimeId, workspaces: [] } as never
    }
    return await main.api.call(method, input as never, signal) as never
  })
  vi.spyOn(api.spaceMounts, 'watch').mockImplementation(main.api.watch)
  const sessionListeners = new Map<Parameters<typeof api.spaceMounts.sessions>[1], string>()
  const membershipComplete = new Map<string, number>()
  const sessionsRead = vi.spyOn(api.spaceMounts, 'sessions').mockImplementation(async (target, listener, signal) => {
    const key = spaceMountKey(target.reference)
    sessionListeners.set(listener, key); signal?.addEventListener('abort', () => sessionListeners.delete(listener), { once: true })
    if (options.metadataUnknown) {
      // The metadata observation edge is unavailable. Do not start its separate
      // optional Native observer while proving independent name/history IO.
      const snapshot = await main.api.call('snapshot', target, signal)
      const opening = { reference: snapshot.reference, source: snapshot.source, revision: snapshot.revision }
      listener({ type: 'observation', observation: { ...opening, type: 'member', member: {
        hostId: 'D-in-B', runtimeId: owner.owner.runtimeId, agentSessionId: SID },
        state: { status: 'unknown', issue: { code: 'ORIGINAL_METADATA_UNCONFIRMED', message: 'Original metadata is unconfirmed.' } } } })
      return { initial: opening, dispose() {} }
    }
    return await main.api.sessions(target, event => {
      if (event.type === 'observation' && event.observation.type === 'membership-complete') membershipComplete.set(key, event.observation.revision)
      listener(event)
    }, signal)
  })
  vi.spyOn(api.spaceMounts, 'reading').mockImplementation(main.api.reading)
  const member = vi.spyOn(api.spaceMounts, 'member').mockImplementation(async (input, listener, signal) => { const surface = await main.api.member(input, listener, signal); cleanup.push(() => surface.dispose()); return surface })
  if (options.unavailable) vi.spyOn(owner.core, 'readAgentSession').mockRejectedValue(Error('Exact original Session observation unavailable'))
  if (options.nativeUnavailable) vi.spyOn(owner.core, 'runtimeSubject').mockRejectedValue(Error('The original Native observation is unavailable')).mockClear()
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: '/b/project' })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([])
  const local = { ...composerSession(SID), workspacePath: '/b/project', label: 'Local fallback should not override real name', status: { state: 'working' as const, source: 'native-hook' as const, observedAt: now }, semanticStatus: { state: 'working' as const, source: 'native-hook' as const, observedAt: now, stateEnteredAt: now } }
  const tab = createWorkbenchTab('ordinary-tab', { regionId: 'ordinary-region', workspaceId: 'original-b-project', kind: 'agent', phase: 'attached', sessionId: SID })
  useAppStore.setState({ config, sessions: options.sourceOnly ? [] : [local], agentNames: { [SID]: localName }, timelines: { [SID]: timeline(SID, localRecap) }, tabs: { [tab.id]: tab }, layouts: { 'original-b-project': createWorkspaceLayout('ordinary-group', [tab.id]) },
    mainSurface: 'agents', focusView: options.focusView ?? 'list', loading: false, mountedSpaceInputs: {}, mountedSpaceObservations: {}, mountedSpaceSessions: {}, agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } }, scratchTopicSnapshots: {}, agentComposerDrafts: { [SID]: 'Keep this original local draft' } })
  const target = { hostId: 'source-route', reference: original.reference, zoneId: admitted.address.zoneId!, workspaceId: admitted.address.workspaceId! }
  const remote = { ...local, id: 'remote-original-context', hostId: target.hostId, workspacePath: session.workspacePath,
    control: { ...local.control, hostId: target.hostId, run: session.run } }
  if (options.unmountedKind) {
    useAppStore.setState(state => ({ sessions: [...state.sessions, remote], agentNames: { ...state.agentNames, [remote.id]: 'Existing remote result' },
      timelines: { ...state.timelines, [remote.id]: timeline(SID, foreignRecap) } }))
  } else useAppStore.getState().mountSpace(target, false)
  const navigate = vi.fn()
  await dom.render(<MainFocusFixture navigate={navigate} />)
  const settle = async (count: number) => { await vi.waitFor(async () => { await act(async () => {}); expect(useAppStore.getState().mountedSpaceObservations[spaceMountKey(target.reference)]?.snapshot).toBeDefined(); const members = Object.keys(useAppStore.getState().mountedSpaceSessions[spaceMountKey(target.reference)]?.members ?? {}); if (options.unconfirmed) expect(members.length).toBeGreaterThan(0); else expect(members).toHaveLength(1); expect(cards()).toHaveLength(count) }, { timeout: 10000 }) }
  return { ...original, owner, session, admitted, main, config, usePairedDevice, target, key: spaceMountKey(target.reference), member, navigate, settle, local, remote, sessionsRead, membershipComplete, missingRead, beginOriginalCheck, finishOriginalCheck,
    emitMetadataError: () => { for (const [listener, key] of sessionListeners) if (key === spaceMountKey(target.reference)) listener({ type: 'error', error: { code: 'ORIGINAL_METADATA_READER_UNAVAILABLE', message: 'The original metadata stream is unavailable; the independent member remains healthy.' } }) },
    emitUnknownMetadata: () => {
      const state = useAppStore.getState(), key = spaceMountKey(target.reference), snapshot = state.mountedSpaceObservations[key]!.snapshot!
      const original = Object.values(state.mountedSpaceSessions[key]!.members)[0]!
      for (const [listener, source] of sessionListeners) if (source === key) listener({ type: 'observation', observation: {
        type: 'member', reference: snapshot.reference, source: snapshot.source, revision: snapshot.revision, member: original.member,
        ...(original.occurrences ? { occurrences: original.occurrences } : {}),
        state: { status: 'unknown', issue: { code: 'ORIGINAL_METADATA_UNCONFIRMED', message: 'Exact original member metadata is unconfirmed.' } }
      } })
    } }
}
const cards = () => [...dom.container.querySelectorAll<HTMLButtonElement>('.focus-context[data-session-id]')]
const cardWith = (name: string) => { const card = cards().find(node => node.textContent?.includes(name)); expect(card, `Card carrying original task ${name}`).toBeDefined(); return card! }
async function query(text: string) {
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
  expect(input).not.toBeNull()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })) })
}
async function openFilters() {
  const trigger = dom.container.querySelector<HTMLButtonElement>('[aria-label="Focus filters"]')!
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' })))
  await vi.waitFor(() => expect(document.querySelector('.focus-filter-menu')).not.toBeNull())
}
async function chooseFilter(kind: 'project' | 'state' | 'type', text: string) {
  if (!document.querySelector('.focus-filter-menu')) await openFilters()
  let option: HTMLElement | undefined
  await vi.waitFor(async () => { await act(async () => {}); option = [...document.querySelectorAll<HTMLElement>(`.focus-filter-menu [data-focus-${kind}]`)].find(node => node.querySelector('.focus-filter-menu__name')?.textContent === text || node.getAttribute(`data-focus-${kind}`) === text); expect(option, `Actual ${kind} filter ${text}: ${document.querySelector('.focus-filter-menu')?.textContent}`).toBeDefined() })
  await act(async () => option!.click())
}

it.each(['mote', 'topic', 'folder', 'paired-only folder'] as const)('reads a saved %s affiliation and opens the exact unmounted original through Focus', async kind => {
  const f = await fixture(kind === 'paired-only folder' ? { unmountedKind: 'folder', pairedOnly: true } : { unmountedKind: kind })
  const title = kind === 'mote' ? 'Original Mote' : kind === 'topic' ? 'Original Topic' : 'B project'
  await vi.waitFor(() => {
    const card = cardWith('Existing remote result')
    expect(card.closest('.focus-project-lanes__row')?.textContent).toContain(title)
    expect(card.dataset.sessionId).toBe(f.remote.id)
    expect(cardWith(localName).dataset.sessionId).toBe(SID)
  })
  const before = useAppStore.getState(), control = before.sessions.find(value => value.id === f.remote.id)!.control
  expect(before.mountedSpaceInputs).toEqual({})
  expect(sourceProjectionObservation.value?.aliases.get(JSON.stringify([f.target.hostId, f.remote.id]))?.identity).toEqual({
    runtimeId: f.owner.owner.runtimeId, agentSessionId: SID
  })
  await act(async () => cardWith('Existing remote result').click())
  await vi.waitFor(() => expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({
    spaceId: f.target.reference.spaceId, zoneId: f.target.zoneId,
    tabId: originalSourceTabProjectionId(f.target, f.admitted.address.tabId),
    regionId: originalSourceRegionProjectionId(f.target, f.admitted.address.regionId)
  }))
  expect(useAppStore.getState().sessions.find(value => value.id === f.remote.id)!.control).toEqual(control)
  expect(useAppStore.getState().agentComposerDrafts[SID]).toBe('Keep this original local draft')
})

it('labels the exact execution device and distinguishes transport loss from the original Focus task', async () => {
  const f = await fixture({ unmountedKind: 'mote' })
  const selector = '[data-focus-device]'
  const label = () => cardWith('Existing remote result').closest('.focus-context-card')!.querySelector(selector)!
  const connection = async (state: 'connected' | 'disconnected' | 'connecting') => {
    const established = state !== 'connecting'
    await act(async () => useAppStore.setState({ hostTransports: {
      [f.target.hostId]: { state, transport: established ? 'ssh' : null, establishedAt: established ? 1 : null, observedAt: 2, fallback: false },
      unrelated: { state: 'disconnected', transport: 'ssh', establishedAt: 1, observedAt: 2, fallback: false }
    } }))
  }
  await vi.waitFor(() => expect(cardWith('Existing remote result').closest('.focus-project-lanes__row')?.textContent).toContain('Original Mote'))
  const original = cardWith('Existing remote result'), state = original.dataset.state, bucket = original.dataset.bucket
  const control = useAppStore.getState().sessions.find(item => item.id === f.remote.id)!.control
  expect(label().getAttribute('data-focus-device')).toBe(f.target.hostId)
  expect(label().getAttribute('data-connection')).toBe('unconfirmed')
  expect(cardWith(localName).closest('.focus-context-card')!.querySelector(selector)).toBeNull()
  await connection('connected')
  expect(label().getAttribute('data-connection')).toBe('connected')
  await connection('disconnected')
  expect(label().getAttribute('data-connection')).toBe('disconnected')
  expect(label().textContent).toContain('Disconnected')
  expect(original.getAttribute('aria-description')).toMatch(/Execution device: .*Connection disconnected/)
  expect(cardWith('Existing remote result')).toBe(original)
  expect(original.dataset).toMatchObject({ state, bucket })
  expect(original.textContent).toContain(foreignRecap)
  expect(useAppStore.getState().sessions.find(item => item.id === f.remote.id)!.control).toEqual(control)
  expect(useAppStore.getState().agentComposerDrafts[SID]).toBe('Keep this original local draft')
  await connection('connecting')
  expect(label().textContent).toContain('Connecting')
  await act(async () => useAppStore.getState().setFocusTaskLayout('list'))
  expect(cardWith('Existing remote result').className).toContain('focus-context--list')
  expect(label().getAttribute('data-connection')).toBe('connecting')
  await connection('connected')
  expect(label().getAttribute('data-connection')).toBe('connected')
  expect(label().textContent).not.toMatch(/Disconnected|Connecting/)
})

it('keeps a configured Host pin under its original project when only the matching Source card is available', async () => {
  const f = await fixture({ sourceOnly: true, separateLocalRuntime: true })
  await f.settle(1)
  const id = JSON.stringify(['source-agent', f.owner.owner.runtimeId, SID])
  const card = () => cards().find(item => item.dataset.sessionId === id)!
  await vi.waitFor(() => expect(card()?.closest('[data-project-key]')?.getAttribute('data-project-key')).toBeTruthy())
  const frame = card().closest<HTMLElement>('[data-lane-id]')!
  const scope = 'focus:agents:' + frame.dataset.laneId
  const key = JSON.stringify(['host', f.target.hostId, SID])
  await act(async () => useAppStore.setState({ pinnedItems: { [scope]: ['pinned-only:' + key] } }))
  expect(card().closest('[data-focus-agent-pin]')?.getAttribute('data-focus-agent-pin')).toBe(key)
  expect(cards().filter(item => item.dataset.sessionId === id)).toHaveLength(1)
  expect(useAppStore.getState().sessions).toHaveLength(0)
})

it('does not attach a replacement Runtime connection to a retained Source card', async () => {
  const f = await fixture({ sourceOnly: true, separateLocalRuntime: true })
  await f.settle(1)
  const device = () => cardWith(localName).closest('.focus-context-card')!.querySelector('[data-focus-device]')
  await vi.waitFor(() => expect(device()?.getAttribute('data-focus-device')).toBe(f.target.hostId))
  await act(async () => useAppStore.setState(state => ({
    config: { ...state.config!, hosts: state.config!.hosts.map(host => host.id === f.target.hostId && host.kind === 'ssh'
      ? { ...host, runtimeId: f.d.owner.runtimeId } : host) },
    hostTransports: { [f.target.hostId]: { state: 'connected', transport: 'ssh', establishedAt: 1, observedAt: 2, fallback: false } }
  })))
  expect(device()).toBeNull()
})

it('keeps confirmed Mote membership with no layout and exposes the same read in the actual CLI', async () => {
  const f = await fixture({ unmountedKind: 'mote', occurrence: 'none' })
  await vi.waitFor(() => expect(cardWith('Existing remote result').closest('.focus-project-lanes__row')?.textContent).toContain('Original Mote'))
  expect(sourceProjectionObservation.value?.aliases.has(JSON.stringify([f.target.hostId, f.remote.id]))).toBe(false)
  expect(useAppStore.getState().mountedSpaceInputs).toEqual({})
  const directory = await mkdtemp(join(tmpdir(), 'amx-focus-location-cli-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const cli = await sourceMoteDiagnosticsCli(directory)
  const result = await cli.run(['--endpoint', 'unix:' + join(f.b.root, 'rpc.sock'), 'space', 'agent-locations', '--runtime', f.owner.owner.runtimeId, '--session', SID])
  expect(result.code, result.stderr).toBe(0)
  const receipt = JSON.parse(result.stdout)
  expect(receipt).toMatchObject({ operation: 'space.agent-locations', result: { runtimeId: f.owner.owner.runtimeId,
    catalog: { locations: [], spaces: [{ spaceId: f.target.reference.spaceId, kind: 'mote' }],
      regions: [{ regionId: f.admitted.address.regionId, agentSessionId: SID }] } } })
  const wrong = await cli.run(['--endpoint', 'unix:' + join(f.b.root, 'rpc.sock'), 'space', 'agent-locations', '--runtime', f.d.owner.runtimeId, '--session', SID])
  expect(wrong.code).toBe(1)
  const errors = (wrong.stdout + '\n' + wrong.stderr).split('\n').filter(line => line.startsWith('{'))
  expect(errors).toHaveLength(1)
  expect(JSON.parse(errors[0]!)).toMatchObject({ ok: false, error: { code: 'RUNTIME_OWNER_MISMATCH' } })
})

it('keeps both original Group choices and preserves the selected exact occurrence through refresh', async () => {
  const f = await fixture({ unmountedKind: 'mote', occurrence: 'two' })
  await vi.waitFor(() => expect(cardWith('Existing remote result').closest('.focus-project-lanes__row')?.textContent).toContain('Original Mote'))
  const workspaceId = originalSourceWorkspaceId(f.target)
  const originalGroup = originalSourceGroupProjectionId(f.target, JSON.stringify([f.admitted.address.displayWorkspaceId, f.admitted.address.groupId]))
  const groupId = originalSourceGroupProjectionId(f.target, JSON.stringify(['other-original-display', 'other-original-group']))
  const choices = () => Array.from(dom.container.querySelectorAll<HTMLButtonElement>('[aria-label="Choose original workface"] .focus-location-choice'))
  const call = vi.mocked(api.spaceMounts.call)
  await act(async () => cardWith('Existing remote result').click())
  expect(choices()).toHaveLength(2)
  await act(async () => choices().find(button => button.textContent?.includes(`Group ${f.admitted.address.groupId} ·`))!.click())
  await vi.waitFor(() => expect(useAppStore.getState().workbenchSpaceSelection?.groupId).toBe(originalGroup))
  await vi.waitFor(() => expect(useAppStore.getState().mountedSpaceObservations[f.key]?.reading).toBe(false))

  await act(async () => cardWith('Existing remote result').click())
  const chosen = choices().find(button => button.textContent?.includes('other-original-group'))!
  expect(chosen).toBeDefined()
  await act(async () => chosen.click())
  await vi.waitFor(() => expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({
    groupId, workspaceId, regionId: originalSourceRegionProjectionId(f.target, f.admitted.address.regionId)
  }))
  expect(useAppStore.getState().layouts[workspaceId]?.activeGroupId).toBe(groupId)
  expect(call.mock.calls).toContainEqual(expect.arrayContaining(['agentLocations', expect.objectContaining({
    expectedRuntimeId: f.owner.owner.runtimeId, position: expect.objectContaining({ displayWorkspaceId: 'other-original-display', groupId: 'other-original-group' })
  })]))
  expect(useAppStore.getState().layouts[workspaceId]?.groups.map(group => group.id)).toContain(originalGroup)

  const state = (await f.b.spatial.read())!
  await act(async () => { await f.b.spatial.commit({ expectedRevision: state.revision, graph: { ...state.graph,
    spaces: state.graph.spaces.map(space => space.spaceId === f.reference.spaceId ? { ...space, name: 'Latest original Mote name' } : space) } }) })
  await vi.waitFor(() => expect(useAppStore.getState().mountedSpaceObservations[f.key]?.snapshot?.scope.space?.name).toBe('Latest original Mote name'))
  expect(useAppStore.getState().workbenchSpaceSelection?.groupId).toBe(groupId)
  expect(useAppStore.getState().layouts[workspaceId]?.activeGroupId).toBe(groupId)
})

it('explains an unavailable Host lookup and refreshes only the original route while retaining the result', async () => {
  const f = await fixture({ unmountedKind: 'mote' })
  const call = vi.mocked(api.spaceMounts.call)
  await vi.waitFor(() => expect(cardWith('Existing remote result').closest('.focus-project-lanes__row')?.textContent).toContain('Original Mote'))
  const carrier = f.main.routes.get(f.target.hostId)!.client
  const forward = carrier.forwardRpc.bind(carrier)
  const missing = vi.spyOn(carrier, 'forwardRpc').mockImplementation((method, params, context) => method === 'space.agent-locations'
    ? Promise.reject(new AgentMuxError('Method not found.', 'RPC_METHOD_NOT_FOUND')) : forward(method, params, context))
  // List and Map share one reader. Leave Focus and return to observe the original route again.
  await act(async () => useAppStore.setState({ mainSurface: 'workbench' }))
  await act(async () => useAppStore.setState({ mainSurface: 'agents' }))
  await vi.waitFor(() => expect(dom.container.textContent).toContain('The original Host Core does not provide Agent location lookup.'))
  const input = { hostId: f.target.hostId, agentSessionIds: [SID] }
  await expect(f.main.api.call('agentLocations', input)).rejects.toMatchObject({
    code: SOURCE_AGENT_LOCATIONS_UNSUPPORTED, detail: f.target.reference.runtimeId
  })
  missing.mockImplementation((method, params, context) => method === 'runtime.owner.identity'
    ? Promise.reject(new AgentMuxError('Method not found.', 'RPC_METHOD_NOT_FOUND')) : forward(method, params, context))
  await expect(f.main.api.call('agentLocations', input)).rejects.toMatchObject({ code: 'RPC_METHOD_NOT_FOUND' })
  expect(cardWith('Existing remote result').textContent).toContain(foreignRecap)
  expect(cardWith('Existing remote result').closest('.focus-project-lanes__row')?.textContent).toContain('Original Mote')
  expect(useAppStore.getState().mountedSpaceInputs).toEqual({})
  missing.mockRestore()
  expect(dom.container.querySelector('.global-focus-main .focus-source-issue')).toBeNull()
  const refresh = dom.container.querySelector<HTMLButtonElement>('[aria-label="Agent locations"] .focus-source-status__actions button')!
  expect(refresh).toBeDefined()
  const before = call.mock.calls.length
  await act(async () => refresh.click())
  await vi.waitFor(() => expect(dom.container.textContent).not.toContain('The original Host Core does not provide Agent location lookup.'))
  expect(call.mock.calls.slice(before).filter(([method]) => method === 'agentLocations')).toEqual([
    ['agentLocations', { hostId: f.target.hostId, agentSessionIds: [SID] }, expect.any(AbortSignal)]
  ])
  expect(useAppStore.getState().sessions.find(value => value.id === f.remote.id)!.control).toEqual(f.remote.control)
})

it('finds an unmounted original project when Focus opens directly on the Map', async () => {
  const f = await fixture({ unmountedKind: 'mote', focusView: 'map' })
  await vi.waitFor(() => expect(sourceProjectionObservation.value?.aliases.has(JSON.stringify([f.target.hostId, f.remote.id]))).toBe(true))
  await openFilters()
  await vi.waitFor(() => expect([...document.querySelectorAll('.focus-filter-menu [data-focus-project]')]
    .some(option => option.textContent?.includes('Original Mote'))).toBe(true))
  expect(useAppStore.getState().mountedSpaceInputs).toEqual({})
})

it('does not focus a late original location after the user changes Focus view', async () => {
  await fixture({ unmountedKind: 'mote' })
  await vi.waitFor(() => expect(cardWith('Existing remote result').closest('.focus-project-lanes__row')?.textContent).toContain('Original Mote'))
  const call = vi.mocked(api.spaceMounts.call), originalCall = call.getMockImplementation()!
  let release!: () => void
  const completion = new Promise<void>(resolve => { release = resolve })
  let requested = false, returned = false
  call.mockImplementation(async (method, input, signal) => {
    if (method === 'snapshot') { requested = true; await completion }
    const reply = await originalCall(method, input, signal)
    if (method === 'snapshot') returned = true
    return reply
  })
  cleanup.push(() => release())
  const selection = useAppStore.getState().workbenchSpaceSelection
  await act(async () => cardWith('Existing remote result').click())
  await vi.waitFor(() => expect(requested).toBe(true))
  await act(async () => useAppStore.setState({ focusView: 'map' }))
  await act(async () => release())
  await vi.waitFor(() => expect(returned).toBe(true))
  expect(useAppStore.getState().workbenchSpaceSelection).toBe(selection)
  expect(useAppStore.getState().mountedSpaceInputs).toEqual({})
})

it('reopens a lost original reader over the paired device and ignores late host events', async () => {
  const f = await fixture({ unmountedKind: 'folder' })
  const watch = vi.mocked(api.spaceMounts.watch)
  await vi.waitFor(() => expect(watch).toHaveBeenCalledTimes(1))
  await watch.mock.results[0]!.value
  const oldReader = watch.mock.calls[0]![1]
  const primary = f.main.routes.get(f.target.hostId)!.client
  f.usePairedDevice()
  expect(f.main.routes.get(f.target.hostId)!.client).not.toBe(primary)
  const subscriptions = vi.mocked(api.spaceMounts.sessions).mock.calls.length
  await act(async () => oldReader({ type: 'error', error: { code: 'CONTROL_UNAVAILABLE', message: 'lost carrier' } }))
  await vi.waitFor(() => expect(watch).toHaveBeenCalledTimes(2))
  await watch.mock.results[1]!.value
  expect(api.spaceMounts.sessions).toHaveBeenCalledTimes(subscriptions)
  oldReader({ type: 'error', error: { code: 'CONTROL_UNAVAILABLE', message: 'stale reader error' } })
  const before = (await f.b.spatial.read())!
  await act(async () => { await f.b.spatial.commit({ expectedRevision: before.revision, graph: { ...before.graph,
    spaces: before.graph.spaces.map(space => space.spaceId === f.reference.spaceId ? { ...space, name: 'Still original' } : space) } }) })
  await vi.waitFor(() => expect(cardWith('Existing remote result').closest('.focus-project-lanes__row')?.textContent).toContain('Still original'))
  expect(dom.container.textContent).not.toContain('stale reader error')
  expect(watch).toHaveBeenCalledTimes(2)
  expect(useAppStore.getState().mountedSpaceInputs).toEqual({})
})

it('refreshes an unmounted affiliation when its original Space changes while Focus stays open', async () => {
  const f = await fixture({ unmountedKind: 'mote' })
  await vi.waitFor(() => expect(cardWith('Existing remote result').closest('.focus-project-lanes__row')?.textContent).toContain('Original Mote'))
  const read = vi.mocked(api.spaceMounts.call), before = read.mock.calls.filter(([method]) => method === 'agentLocations').length
  const state = (await f.b.spatial.read())!
  await act(async () => { await f.b.spatial.commit({ expectedRevision: state.revision, graph: { ...state.graph,
    spaces: state.graph.spaces.map(space => space.spaceId === f.target.reference.spaceId ? { ...space, name: 'Renamed original Mote' } : space) } }) })
  await vi.waitFor(() => expect(cardWith('Existing remote result').closest('.focus-project-lanes__row')?.textContent).toContain('Renamed original Mote'))
  expect(read.mock.calls.filter(([method]) => method === 'agentLocations').slice(before)).toEqual([
    ['agentLocations', { hostId: f.target.hostId, agentSessionIds: [SID] }, expect.any(AbortSignal)]
  ])
  expect(useAppStore.getState().mountedSpaceInputs).toEqual({})
})

it('one real local task reached by ordinary and saved Source paths retains its Agent name, working state and original recap in one normal lane/card', async () => {
  const f = await fixture()
  await f.settle(1)
  const card = cardWith(localName)
  expect(card.textContent).toContain(localRecap)
  expect(card.dataset.bucket).toBe('working')
  expect(card.closest('.focus-project-lanes')).not.toBeNull()
  expect(dom.container.querySelector('[data-mounted-focus-source]')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Original project Agents"]')).toBeNull()
  const source = await f.main.api.call('snapshot', { hostId: f.target.hostId, reference: f.reference })
  expect(source.scope.tabs.find(tab => tab.tabId === f.admitted.address.tabId)?.name).toBeNull()
  expect(source.scope.regions).toHaveLength(2)
  expect(useAppStore.getState().sessions).toHaveLength(1)
  expect(useAppStore.getState().agentComposerDrafts[SID]).toBe('Keep this original local draft')
})

it('different original Runtimes with the same raw SID remain separate ordinary cards and the foreign name never borrows local recap or control', async () => {
  const f = await fixture({ foreign: true })
  await f.settle(2)
  await vi.waitFor(async () => { await act(async () => {}); const texts = cards().map(node => node.textContent); if (!texts.some(text => text?.includes('真正远端的独立任务'))) throw Error('Original task cards: '+JSON.stringify(texts)) }, { timeout: 10000 })
  const remote = cardWith('真正远端的独立任务'), local = cardWith(localName)
  expect(remote).not.toBe(local)
  expect(remote.dataset.sessionId).not.toBe(SID)
  await vi.waitFor(async () => { await act(async () => {}); expect(cardWith('真正远端的独立任务').textContent).toContain(foreignRecap) })
  const select = createAgentDirectorySelector()
  const mention = filterAgentDirectory(select(useAppStore.getState()), '真正远端的独立任务')
  expect(mention).toHaveLength(1)
  expect(mention[0]).toMatchObject({ runtimeId: f.d.owner.runtimeId, agentSessionId: SID, recap: foreignRecap, reference: null })
  expect(remote.textContent).not.toContain(localRecap)
  expect(local.textContent).toContain(localRecap)
  expect(cardWith('真正远端的独立任务').closest('.focus-project-lanes')).not.toBeNull()
  expect(f.member).toHaveBeenCalledWith(expect.objectContaining({ target: expect.objectContaining({ runtimeId: f.d.owner.runtimeId, agentSessionId: SID, regionId: f.admitted.address.regionId }) }), expect.any(Function), expect.anything())
  expect(dom.container.querySelector('[data-mounted-focus-source]')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Original project Agents"]')).toBeNull()
})

it('Focus selection sends to the mounted original and local Agent independently even with one shared SID', async () => {
  const f = await fixture({ foreign: true })
  await f.settle(2)
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(sourceProjectionObservation.value?.contexts[0]?.access?.observation).toBe('current')
    expect(cardWith('真正远端的独立任务').textContent).toContain(foreignRecap)
  }, { timeout: 10000 })
  const clipboard = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const submit = vi.fn().mockResolvedValue(undefined)
  const before = useAppStore.getState()
  cleanup.push(() => {
    clipboard.mockRestore()
    useAppStore.setState({ sendQueuedAgentSteer: before.sendQueuedAgentSteer })
  })
  await act(async () => useAppStore.setState({ sendQueuedAgentSteer: submit }))
  for (const name of [localName, '真正远端的独立任务']) {
    const choices = [...document.querySelectorAll<HTMLInputElement>('.focus-derive-selection input')]
    const box = choices.find(item => item.getAttribute('aria-label') === 'Select ' + name)
    expect(box, `Select ${name}`).toBeDefined()
    await act(async () => box!.click())
  }
  const click = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click())
  await click('.focus-batch [aria-label="Copy Agent links"]')
  const runtimeId = f.d.owner.runtimeId
  expect(clipboard.mock.calls).toEqual([[`amux://agent/${SID}\n${JSON.stringify({ runtimeId, agentSessionId: SID })}`]])
  await click('.focus-batch__query')
  const editor = document.querySelector<HTMLTextAreaElement>('.focus-workspace-stage textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, 'Two originals')
    editor.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('.focus-workspace-stage .derive-recipient__actions button')
  const state = useAppStore.getState()
  expect(submit).toHaveBeenCalledTimes(2)
  expect(state.agentSteerQueues[SID]).toHaveLength(1)
  expect(state.agentSteerQueues[SID]![0]!.originalMember).toBeUndefined()
  const remote = state.agentSteerQueues[originalSourceInputOwnerKey(runtimeId, SID)]
  expect(remote).toHaveLength(1)
  expect(remote![0]!.originalMember?.target).toMatchObject({ runtimeId, agentSessionId: SID,
    reference: f.target.reference, regionId: f.admitted.address.regionId })
  expect(remote![0]!.text).toBe('Two originals')
  expect(state.agentComposerDrafts).toBe(before.agentComposerDrafts)
})

it('keeps the real foreign Source projection through unrelated file metadata and consumes its next original name', async () => {
  const f = await fixture({ foreign: true }); await f.settle(2)
  await vi.waitFor(async () => {
    await act(async () => {})
    const source = sourceProjectionObservation.value?.contexts.find(row => row.access?.identity.runtimeId === f.d.owner.runtimeId &&
      row.access.identity.agentSessionId === SID)
    expect(source?.access?.observation).toBe('current')
    expect(cardWith('真正远端的独立任务').textContent).toContain(foreignRecap)
  }, { timeout: 10000 })
  const before = sourceProjectionObservation.value
  expect(before).toBeDefined()
  expect(before!.contexts).toHaveLength(1)
  expect(before!.contexts[0]!.access?.rename).toBeDefined()
  for (const state of ['waiting', 'working'] as const) {
    await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: f.local.hostId, event: {
      type: 'agent-status', agentSessionId: SID, state,
      evidence: { source: 'native-hook', observedAt: Date.now(), run: f.local.control.run }
    } }))
    expect(useAppStore.getState().sessions.find(session => session.id === SID)?.status.state).toBe(state)
    expect(sourceProjectionObservation.value === before, 'A local status must leave the foreign Source projection intact').toBe(true)
  }
  for (let index = 0; index < 3; index++) await act(async () => useAppStore.setState(state => ({ tabs: { ...state.tabs,
    unrelated: createWorkbenchTab('unrelated', { kind: 'file', regionId: 'unrelated-region', workspaceId: 'original-b-project', path: `other-${index}.txt` }) } })))
  expect(sourceProjectionObservation.value, 'Unrelated metadata must keep the original facts, readers and routing projection').toBe(before)
  const access = before!.contexts[0]!.access!
  await act(async () => { expect(await access.rename!.save('Original Source updated name', access.nameRevision!)).toMatchObject({ applied: true }) })
  await vi.waitFor(() => expect(cardWith('Original Source updated name').textContent).toContain(foreignRecap))
  expect(sourceProjectionObservation.value).not.toBe(before)
  expect(cardWith(localName).textContent).toContain(localRecap)
  expect(useAppStore.getState().agentComposerDrafts[SID]).toBe('Keep this original local draft')
})

it.each([1, 3])('source candidate scope keeps %i independent Spaces out of an original member update', async spaceCount => {
  const f = await fixture({ foreign: true, sourceOnly: true })
  const otherSpaces: Array<typeof f.target> = []
  for (let index = 0; index < spaceCount; index++) {
    const workspace = { id: `independent-project-${index}`, path: `/independent-project-${index}` }
    const folder = await f.b.spatial.registerFolder({ ...workspace, hostId: 'local', name: workspace.id })
    for (const sid of [index === 0 ? SID : `independent-${index}`, `another-independent-${index}`]) {
      const session = await f.b.put(sid, 1, undefined, workspace.path)
      await f.b.spatial.admitAgentOpen({ request: { schemaVersion: 5, requestId: `creation-${sid}`, operation: 'agent.open',
        content: { kind: 'new-agent', executorId: 'test-executor' }, focus: false,
        destination: { spaceId: folder.spaceId, zoneId: folder.zoneId, newTab: true } },
        agentSessionId: session.agentSessionId, execution: { hostId: 'local', runtimeId: f.b.owner.runtimeId,
          executorRevision: 'original-executor-revision', workspacePath: workspace.path, workspaceId: workspace.id }, regionResource: {} })
    }
    otherSpaces.push({ ...f.target, reference: { ...f.target.reference, spaceId: folder.spaceId }, zoneId: folder.zoneId, workspaceId: workspace.id })
  }
  await act(async () => { for (const target of otherSpaces) useAppStore.getState().mountSpace(target, false) })
  await f.settle(1 + 2 * spaceCount)
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(cardWith('真正远端的独立任务').textContent).toContain(foreignRecap)
    const state = useAppStore.getState()
    for (const source of otherSpaces) {
      const key = spaceMountKey(source.reference)
      const snapshot = state.mountedSpaceObservations[key]?.snapshot
      expect(snapshot).toBeDefined()
      expect(f.membershipComplete.get(key)).toBe(snapshot!.revision)
      const members = Object.values(state.mountedSpaceSessions[key]?.members ?? {})
      expect(members.map(member => member.state.status)).toEqual(['observed', 'observed'])
    }
    expect(sourceProjectionObservation.value!.contexts.filter(row => row.access?.identity.agentSessionId === SID)
      .map(row => row.access?.identity.runtimeId)).toEqual([f.d.owner.runtimeId, f.b.owner.runtimeId])
  })
  // Settle the initial member readers before measuring only the single fixture event.
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(sourceProjectionObservation.value!.contexts.every(row => row.access?.conversationPort && row.access.session)).toBe(true)
  })
  const ordinary = sourceProjectionObservation.value!.contexts.filter(row => row.access?.identity.runtimeId === f.b.owner.runtimeId)
  const workface = useAppStore.getState().workbenchSpaceSelection
  const candidateReads = vi.spyOn(mountedSessions, 'mountedSessionFacts')
  const workspaceReads = vi.spyOn(sourceModel, 'focusSourceWorkspace')
  const calls = [f.sessionsRead, f.member, vi.mocked(api.spaceMounts.reading), vi.mocked(api.spaceMounts.watch), vi.mocked(api.spaceMounts.call)]
  const callsBefore = calls.map(read => read.mock.calls.length)
  const before = useAppStore.getState().mountedSpaceSessions
  // Measure React's synchronous work for this receipt before unrelated asynchronous readers can finish.
  act(() => f.emitUnknownMetadata())
  expect(useAppStore.getState().mountedSpaceSessions[f.key]).not.toBe(before[f.key])
  for (const source of otherSpaces) {
    const key = spaceMountKey(source.reference)
    expect(useAppStore.getState().mountedSpaceSessions[key]).toBe(before[key])
  }
  const card = cardWith('真正远端的独立任务')
  expect(card.parentElement?.querySelector('[data-focus-card-footer]')?.textContent).toContain('Source unconfirmed')
  expect(card.parentElement?.querySelector('[data-focus-card-footer] .focus-context__state')?.getAttribute('title')).toContain('Exact original member metadata is unconfirmed.')
  expect(card.textContent).toContain(foreignRecap)
  const candidateScopes = candidateReads.mock.calls.map(([snapshot]) => snapshot?.reference.spaceId)
  const workspaceScopes = workspaceReads.mock.calls.map(([target]) => target.reference.spaceId)
  expect({ candidateScopes, workspaceScopes }).toEqual({ candidateScopes: [f.reference.spaceId], workspaceScopes: [f.reference.spaceId] })
  expect(sourceProjectionObservation.value!.contexts.filter(row => row.access?.identity.runtimeId === f.b.owner.runtimeId))
    .toStrictEqual(ordinary)
  for (const row of ordinary) expect(sourceProjectionObservation.value!.contexts).toContain(row)
  expect(calls.map(read => read.mock.calls.length)).toEqual(callsBefore)
  expect(useAppStore.getState().workbenchSpaceSelection).toBe(workface)
  expect(f.navigate).not.toHaveBeenCalled()
})

it('source candidate scope keeps one original member across two Spaces and changes routes when its first position leaves', async () => {
  const f = await fixture({ foreign: true, sourceOnly: true })
  await f.settle(1)
  await vi.waitFor(() => expect(cardWith('真正远端的独立任务').textContent).toContain(foreignRecap))
  const id = cards()[0]!.dataset.sessionId
  const workspace = { id: 'original-d-project', path: f.session.workspacePath }
  const folder = await f.d.spatial.registerFolder({ ...workspace, hostId: 'local', name: 'Original execution project' })
  const second = (await f.d.spatial.admitAgentOpen({ request: { schemaVersion: 5, requestId: f.admitted.requestId, operation: 'agent.open',
    content: { kind: 'new-agent', executorId: 'test-executor' }, focus: false,
    destination: { spaceId: folder.spaceId, zoneId: folder.zoneId, newTab: true } },
    agentSessionId: SID, execution: { hostId: 'local', runtimeId: f.d.owner.runtimeId,
      executorRevision: 'original-executor-revision', workspacePath: workspace.path, workspaceId: workspace.id }, regionResource: {} })).record
  const target = { hostId: 'original-d-route', reference: { runtimeId: f.d.owner.runtimeId, spaceId: folder.spaceId }, zoneId: folder.zoneId, workspaceId: workspace.id }
  const reading = vi.mocked(api.spaceMounts.reading)
  reading.mockClear()
  await act(async () => useAppStore.getState().mountSpace(target, false))
  await vi.waitFor(() => {
    expect(sourceProjectionObservation.value?.contexts[0]?.access?.locations.map(location => [location.source.reference, location.regionId]))
      .toEqual([[f.reference, f.admitted.address.regionId], [target.reference, second.address.regionId]])
    expect(sourceProjectionObservation.value?.contexts).toHaveLength(1)
    expect([...new Set(cards().map(card => card.dataset.sessionId))]).toEqual([id])
    expect(cardWith('真正远端的独立任务').dataset.sessionId).toBe(id)
    expect(cardWith('真正远端的独立任务').textContent).toContain(foreignRecap)
  })
  expect(reading).not.toHaveBeenCalled()
  const current = sourceProjectionObservation.value!.contexts[0]!.access!
  await act(async () => { expect(await current.rename!.save('同一任务的原始名称', current.nameRevision!)).toMatchObject({ applied: true }) })
  expect(vi.mocked(api.spaceMounts.call).mock.calls.filter(([method]) => method === 'memberNameChange').at(-1)?.[1]).toMatchObject({
    hostId: f.target.hostId, name: { target: { reference: f.reference, regionId: f.admitted.address.regionId } }
  })
  const before = (await f.b.spatial.read())!
  await act(async () => { await f.b.spatial.commit({ expectedRevision: before.revision, graph: { ...before.graph,
    regions: before.graph.regions.map(region => region.regionId !== f.admitted.address.regionId ? region : {
      tabId: region.tabId, regionId: region.regionId, kind: 'launcher', agentSessionId: null, execution: null, runId: null
    }) } }) })
  await vi.waitFor(() => {
    expect(sourceProjectionObservation.value?.contexts[0]?.access?.locations.map(location => [location.source.reference, location.regionId]))
      .toEqual([[target.reference, second.address.regionId]])
    expect(cards()).toHaveLength(1)
    expect(cardWith('同一任务的原始名称').dataset.sessionId).toBe(id)
    expect(cardWith('同一任务的原始名称').textContent).toContain(foreignRecap)
  })
  expect(reading.mock.calls[0]?.[0]).toMatchObject({ hostId: target.hostId,
    target: { reference: target.reference, regionId: second.address.regionId, runtimeId: f.d.owner.runtimeId, agentSessionId: SID } })
  await act(async () => cardWith('同一任务的原始名称').click())
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: target.reference.spaceId, zoneId: target.zoneId,
    workspaceId: originalSourceWorkspaceId(target), tabId: originalSourceTabProjectionId(target, second.address.tabId),
    regionId: originalSourceRegionProjectionId(target, second.address.regionId) })
})

it('an unavailable exact foreign Session remains an ordinary unknown card and is not classified as confirmed recovery', async () => {
  const f = await fixture({ foreign: true, unavailable: true })
  await f.settle(2)
  const remote = cards().find(node => node.dataset.sessionId !== SID)!
  expect(remote).toBeDefined()
  expect(remote.textContent).not.toContain(localName)
  expect(remote.dataset.bucket).toBe('idle')
  expect(remote.getAttribute('aria-label')).toMatch(/unknown|unconfirmed|unavailable|not arrived/i)
  await chooseFilter('state', 'recovery')
  await act(async () => { await vi.waitFor(() => expect(cards()).toHaveLength(0)) })
  await chooseFilter('state', 'all')
  await chooseFilter('state', 'unknown')
  await act(async () => { await vi.waitFor(() => expect(cards()).toHaveLength(1)) })
  expect(cards()[0]!.dataset.sessionId).not.toBe(SID)
})

it('an independent original name and bounded recap remain visible when Native observation is unavailable', async () => {
  const f = await fixture({ foreign: true, nativeUnavailable: true }); await f.settle(2)
  await vi.waitFor(() => expect(cards().find(card => card.dataset.sessionId !== SID)?.querySelector('strong')?.textContent).toBe('真正远端的独立任务'))
  const remote = cardWith('真正远端的独立任务')
  await vi.waitFor(() => expect(remote.querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap))
  expect(remote.parentElement?.querySelector('[data-focus-card-footer]')?.textContent).toMatch(/unknown|unavailable|unconfirmed/i)
  expect(remote.textContent).not.toContain(localRecap)
})

it('an existing Source-local legacy member keeps its full reader and direct original creation name without inventing a Region admission', async () => {
  const f = await fixture({ sourceOnly: true, legacyNoAdmission: true }); await f.settle(1)
  await vi.waitFor(() => expect(cardWith(localName).querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap))
  expect(f.member).toHaveBeenCalled()
  expect(vi.mocked(api.spaceMounts.reading)).not.toHaveBeenCalled()
  expect(vi.mocked(api.spaceMounts.call).mock.calls.some(([method, input]) => method === 'agentNameInspect' &&
    (input as { name: { agentSessionId: string; createOperationId: string } }).name.agentSessionId === SID)).toBe(true)
  const snapshot = await f.main.api.call('snapshot', { hostId: f.target.hostId, reference: f.reference })
  const legacy = snapshot.scope.regions.find(region => region.regionId === 'original-legacy-region')
  expect(legacy).toMatchObject({ kind: 'agent', agentSessionId: SID })
  expect(legacy).not.toHaveProperty('creationOperationId')
  expect(await f.owner.core.readAgentSession(SID)).toMatchObject({ run: f.session.run, creation: { createOperationId: 'original-source-creation' } })
})

it.each(['connected', 'rejected', 'pending'])('renews the original Run-bound visible recap after an established member connection ends (%s)', async order => {
  const f = await fixture({ sourceOnly: true, legacyNoAdmission: true })
  const members = vi.spyOn(f.main.runtime, 'openMountedSpaceMember')
  const watches = vi.spyOn(f.owner.core, 'observeConversation')
  const access = () => sourceProjectionObservation.value!.contexts.find(row =>
    row.access?.identity.runtimeId === f.owner.owner.runtimeId && row.access.identity.agentSessionId === SID)!.access!
  await f.settle(1)
  await query(localName)
  await vi.waitFor(() => expect(cardWith(localName).querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap))
  const visible = cardWith(localName), recap = () => visible.querySelector('.focus-context__recap')?.textContent
  const original = members.mock.calls.find(([route]) => route.target.regionId === 'original-legacy-region' && 'expectedRun' in route.target)!
  expect(original[0].target).toMatchObject({ agentSessionId: SID, expectedRun: f.session.run })
  expect(original[0].target).not.toHaveProperty('expectedAdmission')
  const old = access(), watch = await watches.mock.results[0]!.value
  expect(watch.closed.aborted).toBe(false)
  const text = visible.querySelector('strong')!.firstChild!
  const selection = window.getSelection()!, range = document.createRange()
  range.selectNodeContents(text)
  selection.removeAllRanges()
  selection.addRange(range)
  const metadata = useAppStore.getState().mountedSpaceSessions[f.key]!
  const pending = holdSourceOpening(), calls = f.member.mock.calls.length
  const issue = 'The original member is not ready yet.'
  if (order !== 'connected') f.member.mockImplementationOnce(async () => {
    if (order === 'pending') await pending.promise
    throw Error(issue)
  })
  try {
    await act(async () => original[2]({ type: 'error', error: {
      code: 'SPACE_OBSERVATION_UNAVAILABLE', message: 'The original connection closed.'
    } }))
    await vi.waitFor(() => expect(watch.closed.aborted).toBe(true))
    if (order !== 'connected') {
      await vi.waitFor(() => expect(f.member).toHaveBeenCalledTimes(calls + 1))
      if (order === 'rejected') await vi.waitFor(() => expect(access().issue).toContain(issue))
      await act(async () => f.emitUnknownMetadata())
      expect(recap()).toContain(foreignRecap)
      expect(f.member).toHaveBeenCalledTimes(calls + 1)
      await act(async () => useAppStore.setState(state => ({
        mountedSpaceSessions: { ...state.mountedSpaceSessions, [f.key]: metadata }
      })))
      if (order === 'pending') expect(f.member).toHaveBeenCalledTimes(calls + 1)
      pending.resolve()
      await vi.waitFor(() => expect(f.member).toHaveBeenCalledTimes(calls + 2))
      expect(f.member.mock.calls.at(-1)![0]).toEqual(f.member.mock.calls[calls]![0])
    }
    await expect(old.conversationPort!.readAgentConversation({ ...old.conversationReference!, limit: 1 })).rejects.toThrow()
    const segment = (name: string) => dom.container.querySelector<HTMLButtonElement>(`[data-focus-search-segment="${name}"]`)!
    await act(async () => segment('locations').click())
    await appendFollowingMessages(f, 2)
    await act(async () => segment('contexts').click())
    await vi.waitFor(() => expect(recap()).toContain('Following message 1'))
    expect(access().conversationPort).not.toBe(old.conversationPort)
    expect(watches.mock.calls.length).toBeGreaterThan(1)
    expect(cardWith(localName)).toBe(visible)
    expect(selection.anchorNode).toBe(text)
    expect(selection.toString()).toBe(localName)
    expect((await f.owner.core.readAgentSession(SID))!.run).toEqual(f.session.run)
  } finally { pending.resolve(); selection.removeAllRanges() }
})

async function observeProjectPriority() {
  const lanes = vi.spyOn(await import('../src/renderer/src/lib/focus-project-lanes'), 'deriveFocusProjectLanes')
  return (card: HTMLElement) => lanes.mock.results.flatMap(result => result.type === 'return' ? result.value : [])
    .filter(lane => lane.contextRefs.some(ref => ref.id === card.dataset.sessionId)).at(-1)?.orderPriority
}

it('a project with only an unobserved Source keeps unknown activity even after reading its recap', async () => {
  const priority = await observeProjectPriority()
  const f = await fixture({ sourceOnly: true, foreign: true, nativeUnavailable: true, metadataUnknown: true })
  await f.settle(1)
  await vi.waitFor(() => expect(cardWith('真正远端的独立任务').textContent).toContain(foreignRecap))
  expect(priority(cardWith('真正远端的独立任务'))).toBe(4)
})

it('a cold unknown member reads its original name and bounded recap without a current Run or Native query', async () => {
  const f = await fixture({ foreign: true, nativeUnavailable: true, metadataUnknown: true }); await f.settle(2)
  await vi.waitFor(() => expect(cards().find(card => card.dataset.sessionId !== SID)?.querySelector('strong')?.textContent).toBe('真正远端的独立任务'))
  await vi.waitFor(() => expect(cardWith('真正远端的独立任务').querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap))
  expect(f.owner.core.runtimeSubject, JSON.stringify({member:f.member.mock.calls.map(call=>call[0]), reading:vi.mocked(api.spaceMounts.reading).mock.calls.map(call=>call[0])})).not.toHaveBeenCalled()
  expect(f.member).not.toHaveBeenCalled()
  expect(vi.mocked(api.spaceMounts.reading).mock.calls[0]![0].target).not.toHaveProperty('expectedRun')
})

it('the same original name and recap survive unavailable metadata and reconnect without a replacement task', async () => {
  const f = await fixture({ foreign: true }); await f.settle(2)
  await vi.waitFor(() => expect(cardWith('真正远端的独立任务').querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap))
  const identity = cardWith('真正远端的独立任务').dataset.sessionId
  await act(async () => f.owner.disconnect())
  await vi.waitFor(() => expect(Object.values(useAppStore.getState().mountedSpaceSessions[f.key]!.members)[0]?.state.status).toMatch(/unknown|unavailable/))
  const retained = cards().find(card => card.dataset.sessionId === identity)!
  expect(retained.querySelector('strong')?.textContent).toBe('真正远端的独立任务')
  expect(retained.querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap)
  expect(retained.parentElement?.querySelector('[data-focus-card-footer]')?.textContent).toMatch(/unknown|unavailable|unconfirmed|ended/i)
  await act(async () => f.owner.reconnect())
  await vi.waitFor(() => expect(Object.values(useAppStore.getState().mountedSpaceSessions[f.key]!.members)[0]?.state.status).toBe('observed'), { timeout: 10000 })
  expect(cardWith('真正远端的独立任务').dataset.sessionId).toBe(identity)
  expect(cardWith('真正远端的独立任务').querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap)
  expect((await f.owner.core.readAgentSession(SID))!.run).toEqual(f.session.run)
})

async function originalNameReady(f: Awaited<ReturnType<typeof fixture>>) {
  await vi.waitFor(async () => {
    await act(async () => {})
    const access = sourceProjectionObservation.value?.contexts.find(row =>
      row.access?.identity.runtimeId === f.d.owner.runtimeId && row.access.identity.agentSessionId === SID)?.access
    expect(access?.rename).toBeDefined()
    expect(access?.session).toBeDefined()
  })
}

it('a late original name read cannot overwrite a newer explicit rename during refresh', async () => {
  const f = await fixture({ foreign: true }); await f.settle(2)
  await vi.waitFor(() => expect(cardWith('真正远端的独立任务').querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap))
  // The transient preview freezes the selected facts at intent. A summary
  // can be ready before the independent name owner offers its rename action.
  await originalNameReady(f)
  const remote = cardWith('真正远端的独立任务')
  await act(async () => remote.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  await vi.waitFor(() => expect(agentInformationPreview.get()?.context.access?.rename).toBeDefined())
  const access = agentInformationPreview.get()!.context.access!, originalCall = vi.mocked(api.spaceMounts.call).getMockImplementation()!
  let release!: () => void, observed = false
  const pending = new Promise<void>(resolve => { release = resolve }); cleanup.push(() => release())
  vi.mocked(api.spaceMounts.call).mockImplementation(async (method, input, signal) => {
    const result = await originalCall(method, input as never, signal)
    if (method === 'memberNameInspect') { observed = true; await pending }
    return result as never
  })
  await act(async () => access.refresh())
  await vi.waitFor(() => expect(observed).toBe(true))
  await act(async () => { expect(await access.rename!.save('原任务的新名称', access.nameRevision!)).toMatchObject({ applied: true }) })
  await vi.waitFor(() => expect(cardWith('原任务的新名称').querySelector('strong')?.textContent).toBe('原任务的新名称'))
  await act(async () => release())
  expect(cardWith('原任务的新名称').querySelector('strong')?.textContent).toBe('原任务的新名称')
  expect(cardWith('原任务的新名称').querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap)
})

it('legacy unknown original member remains identifiable without borrowing the same SID local Session', async () => {
  const f = await fixture({ unconfirmed: true }); await f.settle(3)
  const unknownId = JSON.stringify(['unconfirmed-region', f.reference, 'unknown-original-position'])
  const unknown = cards().find(node => node.dataset.sessionId === unknownId)!
  expect(unknown).toBeDefined()
  expect(unknown.textContent).toContain(`Agent · ${SID}`)
  expect(unknown.textContent).not.toContain(localName)
  expect(unknown.textContent).not.toContain(localRecap)
  expect(unknown.getAttribute('aria-label')).toContain('Position unknown-original-position')
  const otherId = JSON.stringify(['unconfirmed-region', f.reference, 'another-unknown-position'])
  expect(cards().find(node => node.dataset.sessionId === otherId)?.getAttribute('aria-label')).toContain('Position another-unknown-position')
  expect(unknown.getAttribute('aria-label')).toMatch(/unknown|unconfirmed|unavailable|not arrived/i)
  expect(useAppStore.getState().agentComposerDrafts[SID]).toBe('Keep this original local draft')
  expect((await f.b.spatial.read())!.graph.regions.find(region => region.regionId === 'unknown-original-position')).toMatchObject({ agentSessionId: SID, execution: null, runId: null })
})

it('project, type, state and text compose over the one real local task rather than keeping a bypass source list', async () => {
  const f = await fixture(); await f.settle(1)
  await chooseFilter('project', 'Ordinary analysis project')
  await chooseFilter('type', 'project')
  await chooseFilter('state', 'working')
  await query('核对分析')
  await act(async () => { await vi.waitFor(() => expect(cards()).toHaveLength(1)) })
  expect(cardWith(localName).textContent).toContain(localRecap)
  await query('a text that does not match either access route')
  await act(async () => { await vi.waitFor(() => expect(cards()).toHaveLength(0)) })
  expect(dom.container.textContent).not.toContain('Connected Space')
})

it('the ordinary foreign card opens its shared Reader and name menu against its original owner, then navigates the exact source Region', async () => {
  const f = await fixture({ foreign: true }); await f.settle(2)
  await vi.waitFor(async () => { await act(async () => {}); const texts = cards().map(node => node.textContent); if (!texts.some(text => text?.includes('真正远端的独立任务'))) throw Error('Original task cards: '+JSON.stringify(texts)) }, { timeout: 10000 })
  await vi.waitFor(async () => { await act(async () => {}); expect(cardWith('真正远端的独立任务').textContent).toContain(foreignRecap) })
  await originalNameReady(f)
  const remote = cardWith('真正远端的独立任务'), localRead = vi.spyOn(api.sessions, 'historyPage'), localRename = vi.spyOn(api.spatial, 'renameLabel')
  await act(async () => remote.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', buttons: 0 })))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)) }); await vi.waitFor(async () => { await act(async () => {}); expect(document.querySelector('.agent-information-reader')).not.toBeNull() })
  const reading = document.querySelector('.agent-information-reader')!
  expect(reading.textContent).toContain('真正远端的独立任务')
  expect(reading.textContent).not.toContain(localRecap)
  await vi.waitFor(async () => { await act(async () => {}); expect(reading.textContent).toContain('原远端自己的输入，不是同 SID 本机输入。') })
  expect(localRead).not.toHaveBeenCalled()
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await act(async () => remote.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2, clientX: 20, clientY: 20 })))
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull())
  const rename = [...document.querySelectorAll<HTMLElement>('.focus-context-menu [role="menuitem"]')].find(node => node.textContent === 'Rename Agent')
  expect(rename).toBeDefined()
  await act(async () => rename!.click())
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Rename Agent 真正远端的独立任务"]')!
  expect(input).not.toBeNull()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '重命名原远端任务'); input.dispatchEvent(new Event('input', { bubbles: true })) })
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  await vi.waitFor(() => { const writes = vi.mocked(api.spaceMounts.call).mock.calls.filter(([method]) => method === 'memberNameChange'); expect(writes, 'The shared source menu reaches its exact original name writer').toHaveLength(1); expect(writes[0]![1]).toMatchObject({ hostId: f.target.hostId, name: { target: { reference: f.reference, runtimeId: f.d.owner.runtimeId, agentSessionId: SID }, change: { name: '重命名原远端任务' } } }) })
  await vi.waitFor(async () => { await act(async () => {}); const currentName = await f.d.spatial.readDisplayLabel({ kind: 'agent-session', id: SID }); expect(currentName.label?.value, 'The original owner completed the requested name').toBe('重命名原远端任务') })
  await vi.waitFor(async () => { await act(async () => {}); expect(cards().map(node => node.textContent).join('\n')).toContain('重命名原远端任务') })
  expect(localRename).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentNames[SID]).toBe(localName)
  const original = await f.main.api.call('memberNameInspect', { hostId: f.target.hostId, reference: f.reference, name: { object: 'agent', target: { reference: f.reference, regionId: f.admitted.address.regionId, runtimeId: f.d.owner.runtimeId, agentSessionId: SID, expectedAdmission: { kind: 'creation', operationId: 'original-source-creation' } } } })
  expect(original.current.override).toBe('重命名原远端任务')
  await act(async () => cardWith('重命名原远端任务').click())
  const state = useAppStore.getState(), selected = (state.mountedSpaceInputs as Record<string, { view?: unknown }>)[f.key]
  const workspaceId = originalSourceWorkspaceId(f.target), tabId = originalSourceTabProjectionId(f.target, f.admitted.address.tabId), regionId = originalSourceRegionProjectionId(f.target, f.admitted.address.regionId)
  expect(selected?.view).toBeUndefined()
  expect(state.mainSurface).toBe('agents')
  expect(state.workbenchSpaceSelection).toMatchObject({ spaceId: f.target.reference.spaceId, zoneId: f.target.zoneId, workspaceId, tabId, regionId })
  expect(state.layouts[workspaceId]).toBeDefined(); expect(state.tabs[tabId]?.layout.activeRegionId).toBe(regionId)
  expect(f.navigate).not.toHaveBeenCalled()
  expect(state.agentComposerDrafts[SID]).toBe('Keep this original local draft')
})


it('the ordinary source projection preserves the complete mixed Tab, narrows only with regionOnly and opens Space only through the explicit action', async () => {
  const f = await fixture({ foreign: true }); await f.settle(2)
  await vi.waitFor(async () => { await act(async () => {}); expect(cards().map(node => node.textContent).join('\n')).toContain('真正远端的独立任务') })
  await act(async () => cardWith('真正远端的独立任务').click())
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.querySelectorAll('.global-session-workspace [data-source-region]')).toHaveLength(2) })
  expect(useAppStore.getState().mainSurface).toBe('agents')
  const before = useAppStore.getState(), originalInput = before.mountedSpaceInputs
  await dom.render(<MainFocusFixture navigate={f.navigate} regionOnly />)
  expect(dom.container.querySelectorAll('.global-session-workspace [data-source-region]')).toHaveLength(1)
  expect(useAppStore.getState().mountedSpaceInputs).toBe(originalInput)
  await dom.render(<MainFocusFixture navigate={f.navigate} />)
  expect(dom.container.querySelectorAll('.global-session-workspace [data-source-region]')).toHaveLength(2)
  await act(async () => cardWith('真正远端的独立任务').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))
  const view = await vi.waitFor(() => {
    const item = [...document.querySelectorAll<HTMLElement>('.focus-context-menu [role="menuitem"]')].find(node => node.textContent === 'View in Space')
    expect(item).toBeDefined()
    return item!
  })
  await act(async () => view!.click())
  expect(useAppStore.getState().mainSurface).toBe('workbench')
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: f.target.reference.spaceId, zoneId: f.target.zoneId, workspaceId: originalSourceWorkspaceId(f.target) })
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect((await f.b.spatial.read())!.graph.regions).toHaveLength(2)
})

it('dismisses the earlier source chooser when the user selects a different local task', async () => {
  const original = await fixture({ foreign: true, multiple: true })
  await original.settle(2)
  const source = cards().find(card => card.dataset.sessionId !== SID)!
  const local = cards().find(card => card.dataset.sessionId === SID)!
  await act(async () => source.click())
  expect(dom.container.querySelectorAll('.focus-location-choice')).toHaveLength(2)
  await act(async () => local.click())
  expect(original.navigate).toHaveBeenCalledWith(SID, undefined)
  expect(dom.container.querySelector('.focus-location-choices')).toBeNull()
  expect(cards().find(card => card.dataset.sessionId !== SID)).toBe(source)
})

it('replaces the remote chooser when local Focus accepts the Session but still needs a location', async () => {
  const original = await fixture({ foreign: true, multiple: true })
  const other = createWorkbenchTab('second-local-tab', { regionId: 'second-local-region', workspaceId: 'original-b-project', kind: 'agent', phase: 'attached', sessionId: SID })
  await act(async () => useAppStore.setState(state => ({ tabs: { ...state.tabs, [other.id]: other },
    layouts: { ...state.layouts, 'original-b-project': createWorkspaceLayout('ordinary-group', ['ordinary-tab', other.id]) } })))
  const navigate = vi.fn((id: string, reference?: WorkbenchProjectionSelection) =>
    useAppStore.getState().focusExecutionSession(id, reference, { placeRunning: true }))
  function LocalChoices() {
    const state = useAppStore()
    const presentation = executionFocusPresentation(state.agentFocus.execution, state.tabs, workbenchSelectionCatalog(state), reference => navigate(SID, reference))
    return <GlobalFocusSurface workspaceOpen={!!state.agentFocus.execution.sessionId} presentation={presentation} onSelectContext={navigate} />
  }
  await dom.render(<LocalChoices />)
  await original.settle(2)
  await act(async () => cards().find(card => card.dataset.sessionId !== SID)!.click())
  expect(dom.container.querySelectorAll('[aria-label="Choose original workface"] .focus-location-choice')).toHaveLength(2)
  await act(async () => cards().find(card => card.dataset.sessionId === SID)!.click())
  expect(navigate).toHaveReturnedWith(false)
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(SID)
  expect(useAppStore.getState().workbenchSpaceSelection).toBeNull()
  expect(dom.container.querySelector('[aria-label="Choose original workface"]')).toBeNull()
  const retained = useAppStore.getState().agentFocus.execution
  await act(async () => cards().find(card => card.dataset.sessionId !== SID)!.click())
  expect(dom.container.querySelectorAll('[aria-label="Choose original workface"] .focus-location-choice')).toHaveLength(2)
  await act(async () => cards().find(card => card.dataset.sessionId === SID)!.click())
  expect(useAppStore.getState().agentFocus.execution).toBe(retained)
  expect(dom.container.querySelector('[aria-label="Choose original workface"]')).toBeNull()
  const choices = [...dom.container.querySelectorAll<HTMLButtonElement>('[aria-label="Choose Focus location"] .focus-location-choice')]
  expect(choices).toHaveLength(2)
  await act(async () => choices.find(choice => choice.title.includes(other.id))!.click())
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ tabId: other.id, regionId: 'second-local-region' })
})

it('several original positions are one Context and primary selection asks for an exact workface without choosing the first', async () => {
  const f = await fixture({ foreign: true, multiple: true }); await f.settle(2)
  // The extra retained position has no creation admission. Its metadata may be
  // unavailable; the original identity and both positions must still be selectable.
  const sourceCard = cards().find(card => card.dataset.sessionId !== SID)!
  expect(sourceCard).toBeDefined()
  await act(async () => sourceCard.click())
  const choices = dom.container.querySelector('[aria-label="Choose original workface"]')!
  expect(choices).not.toBeNull()
  const buttons = [...choices.querySelectorAll<HTMLButtonElement>('.focus-location-choice')]
  expect(buttons).toHaveLength(2)
  expect(useAppStore.getState().workbenchSpaceSelection).toBeNull()
  expect(dom.container.querySelector('.global-session-workspace [data-focus-tab-id]')).toBeNull()
  const requested = buttons.find(node => node.textContent?.includes('another-original-position'))!
  expect(requested).toBeDefined()
  await act(async () => requested.click())
  const state = useAppStore.getState(), workspaceId = originalSourceWorkspaceId(f.target), tabId = originalSourceTabProjectionId(f.target, f.admitted.address.tabId), regionId = originalSourceRegionProjectionId(f.target, 'another-original-position')
  expect((state.mountedSpaceInputs as Record<string, { view?: unknown }>)[f.key]?.view).toBeUndefined()
  expect(state.mainSurface).toBe('agents')
  expect(state.workbenchSpaceSelection).toMatchObject({ spaceId: f.target.reference.spaceId, zoneId: f.target.zoneId, workspaceId, tabId, regionId })
  expect(state.layouts[workspaceId]).toBeDefined(); expect(state.tabs[tabId]?.layout.activeRegionId).toBe(regionId)
  expect(cards()).toHaveLength(2)
})


it('a foreign task uses the same durable bookmark and execution-history owners while keeping original source identity', async () => {
  const f = await fixture({ foreign: true }); await f.settle(2)
  await vi.waitFor(async () => { await act(async () => {}); expect(cardWith('真正远端的独立任务').textContent).toContain(foreignRecap) })
  cleanup.push(async () => { for (const bookmark of agentBookmarks.get().bookmarks) agentBookmarks.remove(bookmark.key); await agentBookmarks.flush() })
  const remote = cardWith('真正远端的独立任务')
  await act(async () => remote.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  await vi.waitFor(async () => { await act(async () => {}); expect(document.querySelector('.agent-information-reader')).not.toBeNull() })
  const reader = document.querySelector<HTMLElement>('.agent-information-reader')!
  expect(reader.dataset.dragToPin).toBe('true')
  const originalBounds = { x: 24, y: 72, width: 460, height: 600 }
  // The actual Reader's shared promotion handler is also used by title drag.
  let promotion: ReturnType<typeof agentInformationPreview.ensurePinned>
  await act(async () => { promotion = agentInformationPreview.ensurePinned(agentInformationPreview.get()!.token, originalBounds) })
  expect(promotion!).toBeDefined()
  expect(reader.dataset.pinned).toBe('true')
  const bookmark = agentBookmarks.get().bookmarks.find(item => item.key === promotion!.key)!
  expect(bookmark).toMatchObject({ sourceRuntimeId: f.d.owner.runtimeId, agentSessionId: SID, presentationId: remote.dataset.sessionId, label: '真正远端的独立任务', excerpt: foreignRecap, bounds: originalBounds })
  expect(agentInformationPreview.get()!.control).toBeUndefined()
  await act(async () => remote.click())
  const focus = useAppStore.getState().agentFocus.execution
  expect(focus.sessionId).toBe(remote.dataset.sessionId)
  expect(focus.history[0]?.identity?.source).toEqual({ runtimeId: f.d.owner.runtimeId, agentSessionId: SID })
  expect(focus.history[0]?.identity?.project?.id).toBe('original-b-project')
  expect(dom.container.querySelector(`[data-saved-focus-session='${remote.dataset.sessionId}']`)).toBeNull()
  expect(useAppStore.getState().sessions).toHaveLength(1)
  expect(useAppStore.getState().sessions[0]!.id).toBe(SID)
  expect(useAppStore.getState().agentComposerDrafts[SID]).toBe('Keep this original local draft')
  const originalAccess = agentInformationPreview.get()!.context.access!
  await act(async () => {
    useAppStore.setState({ mountedSpaceInputs: {} })
    originalAccess.select()
  })
  expect(useAppStore.getState().mainSurface).toBe('agents')
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: f.target.reference.spaceId, zoneId: f.target.zoneId, workspaceId: originalSourceWorkspaceId(f.target) })
  expect(useAppStore.persist.getOptions().partialize!(useAppStore.getState())).not.toHaveProperty('selectedSpaceMount')
  expect(useAppStore.getState().agentFocus.execution).toBe(focus)
})


it('an original missing Session opens the common parked stage and rechecks the same original into pending then observed without losing work or sending input', async () => {
  const f = await fixture({ foreign: true, missing: true }); await f.settle(2)
  const remote = cards().find(node => node.dataset.sessionId !== SID)!
  await vi.waitFor(() => {
    const facts = Object.values(useAppStore.getState().mountedSpaceSessions[f.key]!.members)
    expect(facts).toHaveLength(1); expect(facts[0]!.state).toMatchObject({ status: 'missing', authority: { runtimeId: f.d.owner.runtimeId } })
  })
  const originalSpatial = await f.b.spatial.read(), originalRun = f.session.run
  const sideEffects = [f.b, f.d].flatMap(owner => (['createAgent', 'resumeAgent', 'restartAgent', 'reopenAgent', 'writeAgent', 'pasteAgent', 'submitAgentPrompt'] as const).map(method => vi.spyOn(owner.core, method)))
  // Supply Native connectivity and attachment data; Core still resolves the original Session.
  Reflect.set(f.d.core, 'connected', true)
  vi.spyOn(Reflect.get(f.d.core, 'kernel'), 'isConnected').mockReturnValue(true)
  const attach = vi.spyOn(f.d.core, 'refreshRunAttachment').mockImplementation(async () => {
    const subject = await f.d.core.runtimeSubject({ kind: 'agent-session', agentSessionId: SID })
    if (subject.kind !== 'agent') throw Error('Expected the original Agent for the terminal attachment')
    return { run: subject.run, replay: [], gap: null, resizeRevision: 0, terminal: { type: 'unknown', reason: 'origin_unknown' } }
  })
  vi.spyOn(f.d.core, 'releaseRunAttachment').mockResolvedValue()
  useAppStore.getState().setViewMode(originalSourceInputOwnerKey(f.d.owner.runtimeId, SID), 'terminal', { focus: false })
  await act(async () => remote.click())
  expect(useAppStore.getState().mainSurface).toBe('agents')
  const region = () => dom.container.querySelector<HTMLElement>(`.global-session-workspace [data-source-region]`)!
  const stage = () => region().querySelector<HTMLElement>('.full-page-loading')!
  // The newly opened Region is also parked while its own source read is unconfirmed.
  await vi.waitFor(() => {
    expect(stage()).not.toBeNull()
    expect(stage().dataset.loadingPhase).toBe('parked')
    expect(stage().textContent).toContain('Original session unavailable')
  })
  expect(stage().getAttribute('aria-busy')).toBe('false')
  expect(region().textContent).not.toMatch(/Restoring your session|Waiting for this session to reconnect/)
  const composerSelector = '[data-agent-composer="true"] [aria-label="Message Agent"]'
  const draft = () => region().querySelector<HTMLElement & { editor?: import('@tiptap/core').Editor }>(composerSelector)!
  await vi.waitFor(() => expect(draft()?.editor, 'Unconfirmed Native observation still uses the common draft editor.').toBeDefined())
  const heldDraft = `原设备未发送的草稿
必须逐字保留，也不自动补发。`
  await act(async () => {
    draft().editor!.commands.setContent({ type: 'doc', content: heldDraft.split('\n').map(line => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })) })
  })
  expect(draft().editor!.getText({ blockSeparator: '\n' })).toBe(heldDraft)
  const before = f.sessionsRead.mock.calls.length
  f.beginOriginalCheck()
  const check = [...region().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Check again'))!
  expect(check).toBeDefined()
  await act(async () => check.click())
  await vi.waitFor(async () => { await act(async () => {}); expect(f.sessionsRead.mock.calls.length).toBeGreaterThan(before); expect(stage().dataset.loadingPhase).toBe('loading') })
  expect(stage().getAttribute('aria-busy')).toBe('true')
  expect(stage().textContent).toContain('Checking the original session')
  expect(draft().editor!.getText({ blockSeparator: '\n' })).toBe(heldDraft)
  expect(useAppStore.getState().sessions).toHaveLength(1)
  await act(async () => f.emitMetadataError())
  expect(stage().dataset.loadingPhase).toBe('parked')
  expect(stage().getAttribute('aria-busy')).toBe('false')
  expect(stage().textContent).toContain('Session connection unconfirmed')
  const failedCheckCount = f.sessionsRead.mock.calls.length
  const retry = [...region().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Check again'))!
  await act(async () => retry.click())
  await vi.waitFor(async () => { await act(async () => {}); expect(f.sessionsRead.mock.calls.length).toBeGreaterThan(failedCheckCount); expect(stage().dataset.loadingPhase).toBe('loading') })
  await act(async () => f.finishOriginalCheck())
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(region().querySelector('[data-fixture-original-terminal]'), region().textContent ?? '').not.toBeNull()
  }, { timeout: 10000 })
  expect(region().querySelector('.full-page-loading')).toBeNull()
  expect(f.member).toHaveBeenCalledWith(expect.objectContaining({ target: expect.objectContaining({ runtimeId: f.d.owner.runtimeId, agentSessionId: SID, expectedRun: originalRun }) }), expect.any(Function), expect.anything())
  const terminal = region().querySelector<HTMLElement>('[data-fixture-original-terminal]')!
  expect(attach).toHaveBeenCalledWith(originalRun, 0, { kind: 'terminal-read' })
  expect(terminal.dataset.nativeRun).toBe(originalRun.runId)
  // Metadata transport is an independent IO leaf. Its failure cannot revoke the
  // already-confirmed member read, terminal or original input workface.
  await act(async () => f.emitMetadataError())
  expect(region().querySelector('[data-fixture-original-terminal]')).toBe(terminal)
  expect(region().querySelector('.full-page-loading')).toBeNull()
  const originalDraftKey = mountedRegionKey(f.target.reference, f.admitted.address.tabId, f.admitted.address.regionId)
  const ownerKey = originalSourceInputOwnerKey(f.d.owner.runtimeId, SID), legacyDraft = 'Legacy Mounted bytes must remain opaque'
  await act(async () => useAppStore.setState(state => { const entries = state.mountedSpaceInputs as Record<string, { drafts: Record<string, string> }>; return { mountedSpaceInputs: { ...entries, [f.key]: { ...entries[f.key], drafts: { ...entries[f.key]!.drafts, [originalDraftKey]: legacyDraft } } } } }))
  const mountedBefore = structuredClone(useAppStore.getState().mountedSpaceInputs), canonicalBefore = structuredClone(useAppStore.getState().agentComposerDrafts)
  expect(mountedSpaceInput(useAppStore.getState().mountedSpaceInputs, f.key)!.drafts[originalDraftKey]).toBe(legacyDraft)
  const composer = region().querySelector<HTMLElement & { editor?: import('@tiptap/core').Editor }>(composerSelector)
  await vi.waitFor(() => {
    const field = region().querySelector<HTMLElement & { editor?: import('@tiptap/core').Editor }>(composerSelector)
    expect(field?.editor, 'The recovered original Session must mount the shared Message Tool').toBeDefined()
    expect(field!.editor!.getText({ blockSeparator: '\n' })).toBe(heldDraft)
  })
  const nextDraft = heldDraft + '\n恢复后继续编辑，仍只写 canonical owner。'
  await act(async () => composer!.editor!.commands.setContent({ type: 'doc', content: nextDraft.split('\n').map(line => ({ type: 'paragraph', ...(line ? { content: [{ type: 'text', text: line }] } : {}) })) }))
  expect(useAppStore.getState().agentComposerDrafts).toEqual({ ...canonicalBefore, [ownerKey]: nextDraft })
  expect(useAppStore.getState().mountedSpaceInputs).toEqual(mountedBefore)
  expect(useAppStore.getState().sessions).toHaveLength(1)
  expect(useAppStore.getState().agentComposerDrafts[SID]).toBe('Keep this original local draft')
  expect((await f.b.spatial.read())!.graph).toEqual(originalSpatial!.graph)
  expect((await f.d.core.readAgentSession(SID))!.run).toEqual(originalRun)
  for (const effect of sideEffects) expect(effect).not.toHaveBeenCalled()
})


async function savedSourceVisit(f: Awaited<ReturnType<typeof fixture>>) {
  await f.settle(2)
  await vi.waitFor(() => expect(cardWith('真正远端的独立任务').querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap))
  const remote = cardWith('真正远端的独立任务'), contextId = remote.dataset.sessionId!
  await act(async () => remote.click())
  const saved = useAppStore.persist.getOptions().partialize!(useAppStore.getState())
  const restored = restoreAgentFocus(JSON.parse(JSON.stringify(saved.agentFocus)))
  expect(restored.execution.history[0]?.identity).toMatchObject({ name: '真正远端的独立任务', source: { runtimeId: f.d.owner.runtimeId, agentSessionId: SID } })
  await dom.render(null)
  return { contextId, restored }
}
function unavailableOriginalSourceReaders() {
  const originalCall = vi.mocked(api.spaceMounts.call).getMockImplementation()!
  vi.mocked(api.spaceMounts.call).mockImplementation((method, input, signal) => {
    if (method === 'memberNameInspect') return Promise.reject(Error('The original name reader is unavailable.'))
    return originalCall(method, input as never, signal)
  })
  vi.mocked(api.spaceMounts.reading).mockRejectedValue(Error('The original conversation reader is unavailable.'))
  vi.mocked(api.spaceMounts.member).mockRejectedValue(Error('The original Native observation is unavailable.'))
}

it('a restored exact Source visit keeps its original name while the original readers are unavailable', async () => {
  const f = await fixture({ foreign: true }), { contextId, restored } = await savedSourceVisit(f)
  const effects = [f.b, f.d].flatMap(source => (['createAgent', 'resumeAgent', 'restartAgent', 'reopenAgent', 'writeAgent', 'pasteAgent', 'submitAgentPrompt'] as const).map(method => vi.spyOn(source.core, method)))
  unavailableOriginalSourceReaders()
  await act(async () => useAppStore.setState({ agentFocus: restored }))
  await dom.render(<MainFocusFixture navigate={f.navigate} />); await f.settle(2)
  await vi.waitFor(() => {
    expect(api.spaceMounts.call).toHaveBeenCalledWith('memberNameInspect', expect.anything(), expect.anything())
    expect(cards().find(card => card.dataset.sessionId === contextId)?.parentElement?.querySelector('[data-focus-card-footer]')?.textContent).toContain('Source unconfirmed')
  })
  const retained = cards().find(card => card.dataset.sessionId === contextId)!
  expect(retained.querySelector('strong')?.textContent, 'The existing persisted exact Runtime/SID visit is a display source even before the original name can be read again.').toBe('真正远端的独立任务')
  expect(retained.textContent).not.toContain(localName)
  expect(retained.textContent).not.toContain(localRecap)
  expect(retained.querySelector('.focus-context__recap')).toBeNull()
  expect(useAppStore.getState().agentFocus).toEqual(restored)
  expect((await f.owner.core.readAgentSession(SID))!.run).toEqual(f.session.run)
  expect(useAppStore.getState().agentComposerDrafts[SID]).toBe('Keep this original local draft')
  for (const effect of effects) expect(effect).not.toHaveBeenCalled()
})

it.each(['another-runtime', null] as const)('a saved same-SID visit with Runtime %s cannot name the current original Source', async runtimeId => {
  const f = await fixture({ foreign: true }), { contextId, restored } = await savedSourceVisit(f)
  const identity = restored.execution.history[0]!.identity!
  restored.execution.history[0] = { ...restored.execution.history[0]!, identity: { ...identity, source: { runtimeId, agentSessionId: SID } } }
  unavailableOriginalSourceReaders()
  await act(async () => useAppStore.setState({ agentFocus: restored }))
  await dom.render(<MainFocusFixture navigate={f.navigate} />); await f.settle(2)
  await vi.waitFor(() => {
    expect(api.spaceMounts.call).toHaveBeenCalledWith('memberNameInspect', expect.anything(), expect.anything())
    expect(cards().find(card => card.dataset.sessionId === contextId)?.parentElement?.querySelector('[data-focus-card-footer]')?.textContent).toContain('Source unconfirmed')
  })
  const remote = cards().find(card => card.dataset.sessionId === contextId)!
  expect(remote.querySelector('strong')?.textContent).toBe(`Agent · ${SID}`)
  expect(remote.textContent).not.toContain('真正远端的独立任务')
  expect(remote.textContent).not.toContain(localName)
  expect(remote.textContent).not.toContain(localRecap)
})

it('a fresh original name reply supersedes the restored visit name', async () => {
  const f = await fixture({ foreign: true }), { contextId, restored } = await savedSourceVisit(f)
  await f.main.api.call('memberNameChange', { hostId: f.target.hostId, reference: f.reference, name: { object: 'agent', target: { reference: f.reference, regionId: f.admitted.address.regionId, runtimeId: f.d.owner.runtimeId, agentSessionId: SID, expectedAdmission: { kind: 'creation', operationId: 'original-source-creation' } }, change: { kind: 'rename', operationId: 'updated-source-name', name: '原端已确认的新名称', expectedNameRevision: 1, source: 'manual' } } })
  await act(async () => useAppStore.setState({ agentFocus: restored }))
  await dom.render(<MainFocusFixture navigate={f.navigate} />); await f.settle(2)
  await vi.waitFor(() => expect(cards().find(card => card.dataset.sessionId === contextId)?.querySelector('strong')?.textContent).toBe('原端已确认的新名称'))
  expect(restored.execution.history[0]!.identity!.name).toBe('真正远端的独立任务')
})

it('an explicit original name clear does not resurrect the restored manual visit name', async () => {
  const f = await fixture({ foreign: true }), { contextId, restored } = await savedSourceVisit(f)
  await f.main.api.call('memberNameChange', { hostId: f.target.hostId, reference: f.reference, name: { object: 'agent', target: { reference: f.reference, regionId: f.admitted.address.regionId, runtimeId: f.d.owner.runtimeId, agentSessionId: SID, expectedAdmission: { kind: 'creation', operationId: 'original-source-creation' } }, change: { kind: 'rename', operationId: 'clear-source-name', name: null, expectedNameRevision: 1, source: 'manual' } } })
  await act(async () => useAppStore.setState({ agentFocus: restored }))
  await dom.render(<MainFocusFixture navigate={f.navigate} />); await f.settle(2)
  await vi.waitFor(() => {
    const access = sourceProjectionObservation.value?.contexts.find(row => row.id === contextId)?.access
    expect(access?.nameRevision).toBe(2)
    const title = cards().find(card => card.dataset.sessionId === contextId)?.querySelector('strong')?.textContent
    expect(access?.session?.label).toBeTruthy()
    expect(title).toBe(access!.session!.label)
    expect(title).not.toBe('真正远端的独立任务')
    expect(title).not.toContain('原远端自己的输入')
  })
  expect(restored.execution.history[0]!.identity!.name).toBe('真正远端的独立任务')
})

it('persistent original Activity keeps later input focus and common mode controls without temporary History behavior', async () => {
  const f = await fixture({ foreign: true, nativeUnavailable: true, metadataUnknown: true, unobservedRun: true })
  await f.settle(2)
  await vi.waitFor(() => expect(cardWith('真正远端的独立任务').querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap), { timeout: 10000 })
  const owner = originalSourceInputOwnerKey(f.d.owner.runtimeId, SID), draft = 'Original persistent Activity draft remains unsent'
  let release!: () => void, acquired = 0
  const pending = new Promise<void>(resolve => { release = resolve })
  cleanup.push(release)
  vi.mocked(api.spaceMounts.reading).mockImplementation(async (...args) => {
    const surface = await f.main.api.reading(...args)
    acquired++
    await pending
    return surface
  })
  await act(async () => {
    useAppStore.getState().setAgentComposerDraft(owner, draft)
    useAppStore.getState().setViewMode(owner, 'activity', { focus: false })
    cardWith('真正远端的独立任务').click()
  })
  const workface = () => dom.container.querySelector<HTMLElement>('.global-session-workspace [aria-label="Original member workface"]')!
  await vi.waitFor(() => expect(acquired).toBeGreaterThan(0), { timeout: 10000 })
  const editor = workface().querySelector<HTMLElement>('[data-agent-composer="true"] [aria-label="Message Agent"]')!
  expect(editor).not.toBeNull()
  await act(async () => editor.focus())
  expect(document.activeElement).toBe(editor)
  await act(async () => release())
  await vi.waitFor(() => expect(workface().querySelector('.activity-feed')?.textContent).toContain(foreignRecap), { timeout: 10000 })
  expect(document.activeElement, 'A delayed original reading acquire must not focus a temporary Return over later input.').toBe(editor)
  const body = workface().querySelector<HTMLElement>('.activity-feed')!
  expect(body.querySelector('[aria-label="Return to Terminal"]')).toBeNull()
  await act(async () => body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(workface().dataset.agentSurfaceMode).toBe('activity')
  const mode = (label: string) => workface().querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  const tools = workface().querySelector<HTMLElement>('.composer-tools')!
  const collapsed = mode('Collapse the composer to one line')
  if (collapsed) await act(async () => collapsed.click())
  if (tools.dataset.mode !== 'collapsed') {
    const grow = mode('Grow the input box for long text')
    expect(grow).not.toBeNull()
    await act(async () => grow.click())
    await act(async () => mode('Collapse the composer to one line').click())
  }
  const focus = useAppStore.getState().agentFocus
  for (const phase of ['collapsed', 'current', 'expanded']) {
    expect(tools.dataset.mode).toBe(phase)
    expect(mode('Show Terminal').disabled).toBe(false)
    await act(async () => mode('Show Terminal').click())
    expect(workface().dataset.agentSurfaceMode).toBe('terminal')
    expect(mode('Show Activity').disabled).toBe(false)
    await act(async () => mode('Show Activity').click())
    expect(workface().dataset.agentSurfaceMode).toBe('activity')
    expect(workface().querySelector('.activity-feed')).toBe(body)
    if (phase === 'collapsed') await act(async () => mode('Show the message tool row').click())
    if (phase === 'current') await act(async () => mode('Grow the input box for long text').click())
  }
  expect(useAppStore.getState().viewModes[owner]).toBe('activity')
  expect(useAppStore.getState().agentFocus).toBe(focus)
  expect(useAppStore.getState().agentComposerDrafts[owner]).toBe(draft)
  expect(useAppStore.getState().agentComposerDrafts[SID]).toBe('Keep this original local draft')
})

it.each([false, true])('the selected original workface reads its real conversation without Native readiness or a current Run, using the shared qualified mode and draft (unobserved Run: %s)', async unobservedRun => {
  const f = await fixture({ foreign: true, nativeUnavailable: true, metadataUnknown: true, staleRun: !unobservedRun, unobservedRun })
  await f.settle(2)
  await vi.waitFor(() => expect(cardWith('真正远端的独立任务').querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap), { timeout: 10000 })
  // The recap and the visible conversation can open in either order on return.
  // Deliver an observation failure to the reader that requested the foreground page.
  let foreground: Parameters<typeof api.spaceMounts.reading> | undefined
  vi.mocked(api.spaceMounts.reading).mockImplementation(async (...args) => {
    const reader = await f.main.api.reading(...args)
    const call = reader.call.bind(reader)
    reader.call = (method, input, signal) => {
      if (method === 'conversationRead' && 'input' in input && !('background' in input.input && input.input.background)) foreground = args
      return call(method, input, signal)
    }
    return reader
  })
  const owner = originalSourceInputOwnerKey(f.d.owner.runtimeId, SID), draft = 'Original Source conversation draft remains unsent'
  const effects = [f.b, f.d].flatMap(source => (['createAgent', 'resumeAgent', 'restartAgent', 'reopenAgent', 'writeAgent', 'pasteAgent', 'submitAgentPrompt'] as const).map(method => vi.spyOn(source.core, method)))
  const spatial = await f.b.spatial.read()
  await act(async () => {
    useAppStore.getState().setAgentComposerDraft(owner, draft)
    useAppStore.getState().setViewMode(owner, 'activity', { focus: false })
    cardWith('真正远端的独立任务').click()
  })
  const workface = () => dom.container.querySelector<HTMLElement>('.global-session-workspace [aria-label="Original member workface"]')!
  await vi.waitFor(() => expect(workface(), dom.container.querySelector('.global-session-workspace')?.textContent).not.toBeNull())
  const reading = () => workface().querySelector<HTMLElement>('.activity-feed')
  await vi.waitFor(() => {
    expect(reading(), 'A real selected original conversation must mount without a Native Session or current Run.').not.toBeNull()
    expect(reading()!.textContent).toContain(foreignRecap)
    expect(reading()!.textContent).toContain('原远端自己的输入，不是同 SID 本机输入。')
  }, { timeout: 10000 })
  const body = reading(), focus = useAppStore.getState().agentFocus
  expect(body!.textContent).not.toContain(localRecap)
  expect(workface().dataset.agentSurfaceMode).toBe('activity')
  expect(vi.mocked(api.spaceMounts.reading).mock.calls.some(([target]) =>
    target.target.runtimeId === f.d.owner.runtimeId && target.target.agentSessionId === SID &&
    target.target.expectedAdmission.operationId === 'original-source-creation' && !('expectedRun' in target.target))).toBe(true)
  const terminal = () => workface().querySelector<HTMLButtonElement>('[aria-label="Show Terminal"]')
  await vi.waitFor(() => expect(terminal()).not.toBeNull())
  await act(async () => terminal()!.click())
  expect(workface().dataset.agentSurfaceMode).toBe('terminal')
  expect(useAppStore.getState().viewModes[owner]).toBe('terminal')
  expect(useAppStore.getState().agentFocus).toBe(focus)
  const conversation = () => workface().querySelector<HTMLButtonElement>('[aria-label="Show Activity"]')
  await vi.waitFor(() => expect(conversation()).not.toBeNull())
  await act(async () => conversation()!.click())
  expect(workface().dataset.agentSurfaceMode).toBe('activity')
  expect(reading()).toBe(body)
  expect(useAppStore.getState().agentFocus).toBe(focus)
  expect(useAppStore.getState().agentComposerDrafts[owner]).toBe(draft)
  expect(useAppStore.getState().agentComposerDrafts[SID]).toBe('Keep this original local draft')
  expect(useAppStore.getState().viewModes[SID]).toBeUndefined()
  expect((await f.b.spatial.read())!.graph).toEqual(spatial!.graph)
  expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
  // A newer Run witness only replaces the Native reader, never this original
  // admitted conversation's React instance or its saved reading preference.
  await act(async () => {
    const current = (await f.b.spatial.read())!
    await f.b.spatial.commit({ expectedRevision: current.revision, graph: { ...current.graph,
      regions: current.graph.regions.map(region => region.regionId === f.admitted.address.regionId ? { ...region, runId: f.session.run.runId } : region) } })
    const snapshot = await f.main.api.call('snapshot', { hostId: f.target.hostId, reference: f.reference })
    useAppStore.getState().observeSpaceMount(f.target, { snapshot, reading: false })
  })
  // Restore this metadata edge to its real Core reader, rather than handing
  // the Renderer a guessed Session. Its observed Run must reach the Native target.
  vi.mocked(api.spaceMounts.sessions).mockImplementation(f.main.api.sessions)
  const refresh = () => [...workface().querySelectorAll<HTMLButtonElement>('button')].find(button =>
    ['Check again', 'Check original status', 'Refresh member observation'].includes(button.textContent ?? ''))
  await vi.waitFor(() => expect(refresh()).toBeDefined())
  await act(async () => refresh()!.click())
  await vi.waitFor(() => expect(f.member.mock.calls.some(([target]) => 'expectedRun' in target.target && target.target.expectedRun.runId === f.session.run.runId)).toBe(true), { timeout: 10000 })
  await vi.waitFor(() => expect(reading()).toBe(body))
  await act(async () => useAppStore.getState().setMainSurface('board'))
  await act(async () => useAppStore.getState().setMainSurface('agents'))
  await vi.waitFor(() => {
    expect(reading()).toBe(body)
    expect(reading()!.textContent).toContain(foreignRecap)
  })
  expect(useAppStore.getState().viewModes[owner]).toBe('activity')
  expect(useAppStore.getState().agentComposerDrafts[owner]).toBe(draft)
  // A later reader observation failure keeps already accepted original records
  // visible and gives an explicit retry, independent of Native recovery.
  await vi.waitFor(() => expect(foreground?.[2]?.aborted).toBe(false))
  const originalReader = foreground!
  expect(originalReader[0].target).toMatchObject({ runtimeId: f.d.owner.runtimeId, agentSessionId: SID })
  await act(async () => originalReader[1]({ type: 'observation-error', error: { code: 'SOURCE_OBSERVATION_UNAVAILABLE', message: 'The original reading connection is temporarily unavailable.' } }))
  expect(reading()).toBe(body)
  expect(reading()!.textContent).toContain(foreignRecap)
  expect(workface().textContent).toContain('The original reading connection is temporarily unavailable.')
  const retry = [...workface().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Retry original reading')!
  await act(async () => retry.click())
  await vi.waitFor(() => expect(workface().textContent).not.toContain('The original reading connection is temporarily unavailable.'))
  expect(reading()).toBe(body)
  for (const effect of effects) expect(effect).not.toHaveBeenCalled()
})

it('the selected original conversation refuses a different admission without borrowing the namesake local records', async () => {
  const f = await fixture({ foreign: true, nativeUnavailable: true, metadataUnknown: true })
  await f.settle(2)
  await vi.waitFor(() => expect(cardWith('真正远端的独立任务').querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap))
  vi.mocked(api.spaceMounts.reading).mockImplementation((input, listener, signal) => f.main.api.reading({ ...input,
    target: { ...input.target, expectedAdmission: { kind: 'creation', operationId: 'another-creation-is-not-this-Agent' } } }, listener, signal))
  const owner = originalSourceInputOwnerKey(f.d.owner.runtimeId, SID)
  await act(async () => {
    useAppStore.getState().setViewMode(owner, 'activity', { focus: false })
    cardWith('真正远端的独立任务').click()
  })
  const workface = () => dom.container.querySelector('.global-session-workspace .mounted-space-agent[data-agent-surface-mode="activity"]')!
  await vi.waitFor(() => expect(workface()?.querySelector('.activity-feed__overlay .conversation-read-issues__source')?.textContent)
    .toContain('The original member creation or association changed.'))
  expect(workface().textContent).not.toContain(localRecap)
  expect(workface().textContent).not.toContain(foreignRecap)
  expect(workface().querySelector<HTMLButtonElement>('.conversation-reading-retry')?.disabled).toBe(false)
  expect(useAppStore.getState().sessions).toHaveLength(1)
  expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
  expect(useAppStore.getState().agentComposerDrafts[SID]).toBe('Keep this original local draft')
})

it('the public runtime-qualified view changes the selected original conversation through the real CLI without borrowing a same-SID local preference', async () => {
  const f = await fixture({ foreign: true, nativeUnavailable: true, metadataUnknown: true })
  await f.settle(2)
  await vi.waitFor(() => expect(cardWith('真正远端的独立任务').querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap))
  await act(async () => cardWith('真正远端的独立任务').click())
  const workface = () => dom.container.querySelector<HTMLElement>('.global-session-workspace [aria-label="Original member workface"]')!
  await vi.waitFor(() => expect(workface()).not.toBeNull())
  const owner = originalSourceInputOwnerKey(f.d.owner.runtimeId, SID), focus = useAppStore.getState().agentFocus
  const draft = 'Keep the original qualified view draft'
  await act(async () => useAppStore.getState().setAgentComposerDraft(owner, draft))
  const directory = await mkdtemp(join(tmpdir(), 'amx-original-view-'))
  const server = new AgentMuxControlServer({ socketPath: join(directory, 'control.sock'),
    execute: request => useAppStore.getState().executeControl(request) })
  await server.start()
  cleanup.push(async () => { await server.stop(); await rm(directory, { recursive: true, force: true }) })
  const cli = process.env.AGENTMUX_ORIGINAL_VIEW_CLI ?? join(process.cwd(), 'packages/core/bin/amux')
  const run = promisify(execFile), env = privateEnvironment({ AGENTMUX_RUNTIME_DIRECTORY: directory, AGENTMUX_STATE_DIRECTORY: join(directory, 'state') })
  const effects = [f.b, f.d].flatMap(source => (['createAgent', 'resumeAgent', 'restartAgent', 'reopenAgent', 'writeAgent', 'pasteAgent', 'submitAgentPrompt'] as const).map(method => vi.spyOn(source.core, method)))
  const change = async (runtime: string | undefined, mode: 'terminal' | 'activity', operation: string) => {
    let output!: Awaited<ReturnType<typeof run>>
    await act(async () => {
      try { output = await run(process.execPath, [cli!, 'agent', 'view', '--session', SID,
        ...(runtime === undefined ? [] : ['--runtime', runtime]), '--mode', mode, '--operation-id', operation], { env, timeout: 15000 }) }
      catch (cause) {
        const failure = cause as { code?: unknown; stdout?: string; stderr?: string }
        // This scene has no confirmed Desktop save owner. Keep the CLI's
        // applied preference and partial/unknown save outcome distinct.
        if (failure.code !== 1 || typeof failure.stdout !== 'string') throw cause
        output = { stdout: failure.stdout, stderr: failure.stderr ?? '' } as typeof output
      }
    })
    const receipt = JSON.parse(String(output.stdout))
    expect(receipt.ok, String(output.stderr)).toBe(true)
    expect(receipt.operation).toBe('agent.view')
    return receipt.result
  }
  const first = await change(f.d.owner.runtimeId, 'activity', 'qualified-original-view')
  expect(first).toMatchObject({ runtimeId: f.d.owner.runtimeId, agentSessionId: SID, storedOverride: 'activity', effectiveMode: 'activity', sessionFacts: 'unconfirmed', changed: true })
  expect(first).toMatchObject({ outcome: 'partial', save: { diskDurability: 'unconfirmed' }, issues: [{ code: 'SPACE_SAVE_UNCONFIRMED' }] })
  await vi.waitFor(() => {
    expect(workface().dataset.agentSurfaceMode).toBe('activity')
    expect(workface().querySelector('.activity-feed')?.textContent).toContain(foreignRecap)
  })
  expect(useAppStore.getState().viewModes[owner]).toBe('activity')
  expect(useAppStore.getState().viewModes[SID]).toBeUndefined()
  const wrong = await change('another-original-runtime', 'terminal', 'wrong-original-view')
  expect(wrong).toMatchObject({ runtimeId: 'another-original-runtime', outcome: 'unknown', changed: false, save: null })
  const ambiguous = await change(undefined, 'terminal', 'ambiguous-original-view')
  expect(ambiguous).toMatchObject({ outcome: 'unknown', changed: false, save: null })
  expect(workface().dataset.agentSurfaceMode).toBe('activity')
  const back = await change(f.d.owner.runtimeId, 'terminal', 'qualified-original-terminal')
  expect(back).toMatchObject({ runtimeId: f.d.owner.runtimeId, storedOverride: 'terminal', effectiveMode: 'terminal', changed: true })
  await vi.waitFor(() => expect(workface().dataset.agentSurfaceMode).toBe('terminal'))
  expect(useAppStore.getState().agentFocus).toBe(focus)
  expect(useAppStore.getState().agentComposerDrafts[owner]).toBe(draft)
  expect(useAppStore.getState().agentComposerDrafts[SID]).toBe('Keep this original local draft')
  for (const effect of effects) expect(effect).not.toHaveBeenCalled()
})

it.each([true, false])('the original Source input tools read and fill the original user history without a Native Session or local same-SID records (foreign: %s)', async foreign => {
  const f = await fixture({ foreign, sourceOnly: !foreign, nativeUnavailable: true, metadataUnknown: true, largeHistory: true })
  const taskName = foreign ? '真正远端的独立任务' : localName
  await f.settle(foreign ? 2 : 1)
  await vi.waitFor(() => expect(cardWith(taskName).querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap))
  const owner = originalSourceInputOwnerKey(f.owner.owner.runtimeId, SID), draft = 'Keep this qualified unsent Source draft.'
  const originalQuery = vi.spyOn(f.owner.core, 'readAgentSessionHistory')
  const unknownInput = { operationId: 'original-input-ack-unknown', text: 'Keep the original unknown input.', status: 'deferred' as const,
    inputIntakeStarted: true as const, awaitingExplicitSend: true as const }
  const effects = [f.b, f.d].flatMap(source => (['createAgent', 'resumeAgent', 'restartAgent', 'reopenAgent', 'writeAgent', 'pasteAgent', 'submitAgentPrompt'] as const).map(method => vi.spyOn(source.core, method)))
  await act(async () => {
    useAppStore.getState().setAgentComposerDraft(owner, draft)
    useAppStore.setState(state => ({ agentSteerQueues: { ...state.agentSteerQueues, [owner]: [unknownInput] } }))
    cardWith(taskName).click()
  })
  const workface = () => dom.container.querySelector<HTMLElement>('.global-session-workspace [aria-label="Original member workface"]')!
  await vi.waitFor(() => { expect(workface()).not.toBeNull(); expect(workface().querySelector('.composer-mailbox')).not.toBeNull() })
  const panel = workface().querySelector<HTMLElement>('.composer-mailbox')!
  await act(async () => {
    for (const type of ['beforetoggle', 'toggle']) {
      const event = new Event(type); Object.defineProperty(event, 'newState', { value: 'open' }); panel.dispatchEvent(event)
    }
    panel.querySelector<HTMLButtonElement>('[id$="-user-tab"]')!.click()
  })
  await vi.waitFor(() => expect(panel.querySelector('[id$="-user"]')?.textContent).toContain('原远端自己的输入，不是同 SID 本机输入。'), { timeout: 10000 })
  const search = panel.querySelector<HTMLInputElement>('.input-history__search input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '原远端自己的输入')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => search.form!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
  await vi.waitFor(() => {
    expect(panel.querySelector('.input-history__sources [role="status"]'), panel.querySelector('[id$="-user"]')?.textContent?.slice(-4000)).toBeNull()
    expect(panel.querySelector('[id$="-user"]')?.getAttribute('aria-busy')).toBe('false')
    expect(panel.querySelector('.input-history__coverage')?.textContent).toContain('Examined')
    expect(panel.querySelector('.input-history__sources [role="status"]')).toBeNull()
    expect(panel.querySelector('[id$="-user"]')?.textContent).toContain('原远端自己的输入，不是同 SID 本机输入。')
  })
  expect(panel.textContent).not.toContain(localRecap)
  const row = [...panel.querySelectorAll<HTMLElement>('[data-record-key]')].find(node => node.textContent?.includes('原远端自己的输入，不是同 SID 本机输入。'))!
  expect(row).toBeDefined()
  await act(async () => row.click())
  const fill = panel.querySelector<HTMLButtonElement>('[aria-label="填入草稿"]')!
  expect(fill).toBeDefined()
  await act(async () => fill.click())
  await vi.waitFor(() => expect(useAppStore.getState().agentComposerDrafts[owner]).toContain('原远端自己的输入，不是同 SID 本机输入。'))
  expect(useAppStore.getState().agentComposerDrafts[owner]).toContain('原始长正文末尾')
  expect(useAppStore.getState().agentComposerDrafts[owner]).toContain(draft)
  expect(useAppStore.getState().agentComposerDrafts[SID]).toBe('Keep this original local draft')
  expect(useAppStore.getState().agentSteerQueues[owner]).toEqual([unknownInput])
  expect((await f.owner.core.readAgentSession(SID))!.run).toEqual(f.session.run)
  for (const effect of effects) expect(effect).not.toHaveBeenCalled()
})

it('the original Source input history rejects a removed admission after the original read awaits', async () => {
  const f = await fixture({ foreign: true, nativeUnavailable: true, metadataUnknown: true })
  await f.settle(2)
  // Keep this API race independent of card-reader cancellation after membership changes.
  await dom.render(null)
  const target = { hostId: f.target.hostId, target: { kind: 'conversation' as const, reference: f.reference,
    regionId: f.admitted.address.regionId, runtimeId: f.d.owner.runtimeId, agentSessionId: SID,
    expectedAdmission: { kind: 'creation' as const, operationId: 'original-source-creation' } } }
  const surface = await f.main.api.reading(target, () => {})
  cleanup.push(() => surface.dispose())
  const owner = originalSourceInputOwnerKey(f.d.owner.runtimeId, SID), draft = 'Keep the original pending read draft.'
  useAppStore.getState().setAgentComposerDraft(owner, draft)
  let captured!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { captured = resolve }), gate = new Promise<void>(resolve => { release = resolve })
  const originalRead = f.d.core.readAgentSessionHistory.bind(f.d.core)
  vi.spyOn(f.d.core, 'readAgentSessionHistory').mockImplementation(async (...args) => {
    const result = await originalRead(...args); captured(); await gate; return result
  })
  const reading = surface.call('history', { input: { source: 'native', kind: 'user-message', query: '', limit: 30, maxBytes: 128 * 1024 } })
    .then(page => ({ page, error: undefined }), error => ({ page: undefined, error }))
  await started
  try {
    const snapshot = await f.main.api.call('snapshot', { hostId: f.target.hostId, reference: f.reference })
    const writer = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.b.server.path } })
    cleanup.push(() => writer.dispose())
    await writer.call('space.apply', { reference: f.reference, expectedRevision: snapshot.revision, changes: {
      tabs: snapshot.scope.tabs.filter(tab => tab.tabId === f.admitted.address.tabId).map(tab => ({ ...tab, regionIds: tab.regionIds.filter(id => id !== target.target.regionId) })),
      remove: { regions: [target.target.regionId] }
    } })
    expect((await f.b.spatial.read())!.graph.regions.some(region => region.regionId === target.target.regionId)).toBe(false)
  } finally { release() }
  const result = await reading
  expect(result.page).toBeUndefined()
  expect(result.error).toMatchObject({ code: 'SPACE_MEMBER_ADMISSION_UNCONFIRMED' })
  expect(useAppStore.getState().agentComposerDrafts[owner]).toBe(draft)
  expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
})

it.each([true, false])('the original Source Skills menu inserts an exact original skill without Native control (foreign: %s)', async foreign => {
  const f = await fixture({ foreign, sourceOnly: true, metadataUnknown: true, nativeUnavailable: true, originalSkills: true })
  await f.settle(1)
  const taskName = foreign ? '真正远端的独立任务' : localName
  await vi.waitFor(() => expect(cardWith(taskName)).toBeDefined())
  const namesake = vi.spyOn(api.ui, 'listAgentSkills').mockResolvedValue([{ name: 'Wrong observer skill', description: 'same SID local', path: '/observer/SKILL.md', source: 'project' }])
  await act(async () => cardWith(taskName).click())
  const workface = () => dom.container.querySelector<HTMLElement>('.global-session-workspace [aria-label="Original member workface"]')!
  await vi.waitFor(() => expect(workface()).not.toBeNull())
  await act(async () => workface().querySelector<HTMLButtonElement>('[aria-label="Show the message tool row"]')?.click())
  await vi.waitFor(() => expect(workface()?.querySelector('[aria-label="Choose a skill"]')).not.toBeNull())
  const button = workface().querySelector<HTMLButtonElement>('[aria-label="Choose a skill"]')!
  await act(async () => button.click())
  const skill = () => [...document.querySelectorAll<HTMLElement>('button[data-choice]')].find(node => node.textContent?.includes('Original workspace skill'))
  await vi.waitFor(() => expect(skill(), document.body.textContent?.slice(-3000)).toBeDefined(), { timeout: 10000 })
  await act(async () => skill()!.click())
  const ownerKey = originalSourceInputOwnerKey(f.owner.owner.runtimeId, SID)
  await vi.waitFor(() => expect(useAppStore.getState().agentComposerDrafts[ownerKey]).toContain('Original workspace skill'))
  expect(namesake).not.toHaveBeenCalled()
  expect((await f.owner.core.readAgentSession(SID))!.run).toEqual(f.session.run)
})

it('the original Source input history is consumable by the actual public member CLI and refuses another Runtime', async () => {
  const f = await fixture({ foreign: true, nativeUnavailable: true, metadataUnknown: true, unobservedRun: true })
  await f.settle(2)
  const directory = await mkdtemp(join(tmpdir(), 'amx-original-input-tools-cli-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const cli = await sourceMoteDiagnosticsCli(directory)
  const input = { target: { kind: 'conversation', reference: f.reference, regionId: f.admitted.address.regionId,
    runtimeId: f.d.owner.runtimeId, agentSessionId: SID, expectedAdmission: { kind: 'creation', operationId: 'original-source-creation' } },
    call: { method: 'runtime.invoke', params: { consumerId: 'original-input-history-cli',
      fence: { runtimeId: f.d.owner.runtimeId, ownerInstanceId: f.d.owner.ownerInstanceId }, invocation: { method: 'readAgentSessionHistory',
        args: [{ hostId: 'local', agentSessionId: SID, source: 'native', kind: 'user-message', query: '原远端自己的输入', limit: 20, maxBytes: 128 * 1024, scanLimit: 200 }] } } } }
  const file = join(directory, 'original-call.json')
  const invoke = () => cli.run(['--endpoint', 'unix:' + f.b.server.path, 'space', 'member', 'call', '--input', file])
  await writeFile(file, JSON.stringify(input))
  const reply = await invoke()
  expect(reply.code, reply.stderr).toBe(0)
  const response = JSON.parse(reply.stdout)
  expect(response.ok).toBe(true)
  expect(response.operation).toBe('space.member.call')
  const page = decodeHostedValue(response.result.value) as { agentSessionId: string; userMessages: Array<{ content: string }> }
  expect(page.agentSessionId).toBe(SID)
  expect(page.userMessages.some(message => message.content.includes('原远端自己的输入，不是同 SID 本机输入。'))).toBe(true)
  expect(page.userMessages.some(message => message.content.includes(localRecap))).toBe(false)
  const wrong = { ...input, target: { ...input.target, runtimeId: f.b.owner.runtimeId },
    call: { ...input.call, params: { ...input.call.params, fence: { runtimeId: f.b.owner.runtimeId, ownerInstanceId: f.b.owner.ownerInstanceId } } } }
  await writeFile(file, JSON.stringify(wrong))
  const failure = await invoke()
  expect(failure.code).toBe(1)
  expect(failure.stderr).toContain('SPACE_MEMBER_TARGET_MISMATCH')
  expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
})

async function openOriginalRecord(runtimeId: string) {
  const list = () => document.querySelector<HTMLSelectElement>('[aria-label="Conversation records Context"]')!
  const open = dom.container.querySelector<HTMLButtonElement>('[aria-label="View conversation records"]')
  expect(open).not.toBeNull()
  await act(async () => open!.click())
  const key = focusContextIdentityKey(sourceModel.focusSourceHostId(runtimeId), sourceModel.focusSourceContextId(runtimeId, SID))
  const index = () => Array.from(list().options).findIndex(option => option.value === key)
  await vi.waitFor(async () => { await act(async () => {}); expect(index()).toBeGreaterThan(0) })
  await act(async () => {
    list().selectedIndex = index()
    list().dispatchEvent(new Event('change', { bubbles: true }))
  })
  // The native user message has no confirmed public excerpt. Locate the
  // original by its source record and check its body only after opening it.
  const input = () => document.querySelector<HTMLButtonElement>(
    '.recent-focus__input-list button[data-record-source="native"][data-record-raw-id="original-native-prompt"]')
  await vi.waitFor(async () => { await act(async () => {}); expect(input()).toBeTruthy() })
  const row = input()!
  expect(row.dataset.conversationItemRef).toBeTruthy()
  expect(row.textContent).not.toContain('原远端自己的输入')
  expect(row.getAttribute('aria-label')).not.toContain('原远端自己的输入')
  return row
}

async function appendFollowingMessages(f: Awaited<ReturnType<typeof fixture>>, count: number) {
  const later = Array.from({ length: count }, (_, i) => JSON.stringify({ type: 'response_item', timestamp: new Date(f.session.updatedAt + i).toISOString(),
    payload: { type: 'message', id: 'following-' + i, role: i % 2 ? 'assistant' : 'user',
      content: [{ type: i % 2 ? 'output_text' : 'input_text', text: 'Following message ' + i }] } }))
  await writeFile(join(f.owner.root, 'original-native.jsonl'), later.join('\n') + '\n', { flag: 'a' })
}

function originalReadingBounds() {
  return vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const height = this.classList.contains('activity-feed') ? 300 : 20
    return { x: 0, y: 0, top: 0, left: 0, right: 600, bottom: height, width: 600, height, toJSON() {} }
  })
}

it.each([false, true])('pauses observation without losing the original reading position (selection %s)', async withSelection => {
  const f = await fixture({ foreign: true, nativeUnavailable: true, metadataUnknown: true, unobservedRun: true })
  await f.settle(2)
  const owner = originalSourceInputOwnerKey(f.d.owner.runtimeId, SID)
  await act(async () => {
    useAppStore.getState().setAgentComposerDraft(owner, 'Unsent input')
    useAppStore.getState().setViewMode(owner, 'terminal', { focus: false })
  })
  const row = await openOriginalRecord(f.d.owner.runtimeId)
  const ref = JSON.parse(row.dataset.conversationItemRef!)
  await act(async () => row.click())
  await appendFollowingMessages(f, 320)
  const feed = () => dom.container.querySelector<HTMLElement>('.global-session-workspace .activity-feed')!
  const selection = window.getSelection()!
  const box = originalReadingBounds()
  const observed = () => inspectConversationConsumers({ hostId: 'local', agentSessionId: SID, records: [ref] })
    .consumers.find(entry => entry.location.regionId === f.admitted.address.regionId)
  const calls: string[] = []
  let reader: AbortSignal | undefined
  const opened: unknown[] = []
  vi.mocked(api.spaceMounts.reading).mockImplementation(async (...args) => {
    const surface = await f.main.api.reading(...args)
    const call = surface.call.bind(surface)
    surface.call = (method, input, signal) => {
      if (method === 'conversationRead' && 'input' in input && 'record' in input.input && input.input.record) {
        reader = args[2]
        if (!input.input.cursor) opened.push(input.input.record)
      }
      if (reader && reader === args[2]) calls.push(method)
      return call(method, input, signal)
    }
    return surface
  })
  try {
    await act(async () => document.querySelector<HTMLButtonElement>('.recent-focus__navigation button')!.click())
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(feed()?.querySelector('[data-message-located]')).toBeTruthy()
      expect(useAppStore.getState().conversationRevealIntent).toBeNull()
    }, { timeout: 6000 })
    const body = feed(), located = body.querySelector<HTMLElement>('[data-message-located]')!
    expect(JSON.parse(located.dataset.conversationItemRef!)).toEqual(ref)
    expect(located.textContent).toContain('原远端自己的输入')
    ;(document.activeElement as HTMLElement)?.blur()
    selection.removeAllRanges()
    if (withSelection) {
      const range = document.createRange()
      range.selectNodeContents(located.querySelector('.log-turn__body')!)
      selection.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
    }
    const text = selection.toString(), origin = selection.anchorNode
    if (withSelection) expect(text).toContain('原远端自己的输入')
    const windowId = observed()?.accepted?.id
    expect(windowId).toBeTruthy()
    for (let turn = 0; turn < 3; turn++) {
      calls.length = 0
      await act(async () => useAppStore.setState({ mainSurface: 'board' }))
      expect(reader?.aborted).toBe(false)
      expect(calls).toEqual(['conversationUnwatch'])
      expect(observed()).toMatchObject({ watch: { bound: false }, inFlight: false, accepted: { id: windowId } })
      await act(async () => useAppStore.setState({ mainSurface: 'agents' }))
      await vi.waitFor(async () => {
        await act(async () => {})
        expect(observed()).toMatchObject({
          watch: { bound: true, windowId }, inFlight: false,
          accepted: { id: windowId, membership: [{ record: ref, present: true }] }
        })
      }, { timeout: 4000 })
      expect(calls).not.toContain('conversationRead')
      expect(feed()).toBe(body)
      expect(located.isConnected).toBe(true)
      expect(selection.toString()).toBe(text)
      expect(selection.anchorNode).toBe(origin)
    }
    const previous = reader!
    await act(async () => useAppStore.setState({ mainSurface: 'board' }))
    const carrier = f.main.routes.get(f.target.hostId)!
    f.main.routes.set(f.target.hostId, { ...carrier, client: { ...carrier.client } })
    await act(async () => useAppStore.setState({ mainSurface: 'agents' }))
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(previous.aborted).toBe(true)
      const view = observed()
      expect(view?.accepted?.id).toBeTruthy()
      expect(view?.accepted?.id).not.toBe(windowId)
      expect(view).toMatchObject({
        watch: { bound: true, windowId: view!.accepted!.id }, inFlight: false,
        accepted: { membership: [{ record: ref, present: true }] }
      })
    }, { timeout: 4000 })
    expect(reader).not.toBe(previous)
    expect(reader?.aborted).toBe(false)
    expect(opened).toEqual([ref, ref])
    expect(feed()).toBe(body)
    expect(selection.toString()).toBe(text)
    expect(selection.anchorNode).toBe(origin)
    await act(async () => { selection.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
    expect(located.isConnected).toBe(true)
    expect(body.textContent).toContain('原远端自己的输入')
    expect(dom.draft(owner)).toBe('Unsent input')
    expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
    await dom.render(null)
    expect(reader?.aborted).toBe(true)
  } finally { box.mockRestore(); selection.removeAllRanges() }
}, 20000)

it('does not pick a position for the original record while several occurrences are possible', async () => {
  const f = await fixture({ foreign: true, multiple: true })
  await f.settle(2)
  const row = await openOriginalRecord(f.d.owner.runtimeId)
  await act(async () => row.click())
  const before = document.querySelector('.recent-focus__message-body')!
  const back = Array.from(before.closest('[role="dialog"]')!.querySelectorAll('button')).find(button => button.textContent === 'Return to Context')!
  await act(async () => back.click())
  expect(document.querySelector('.recent-focus__navigation')?.textContent).toContain('Choose one confirmed original position')
  expect(document.querySelector('.recent-focus__message-body')).toBe(before)
  expect(useAppStore.getState().workbenchSpaceSelection).toBeNull()
  expect(useAppStore.getState().conversationRevealIntent).toBeNull()
  expect(f.navigate).not.toHaveBeenCalled()
})

it('reconnects original reading after the previous reader was released without reusing its closed port', async () => {
  const f = await fixture({ foreign: true, nativeUnavailable: true, metadataUnknown: true, unobservedRun: true })
  await vi.waitFor(async () => { await act(async () => {}); expect(cardWith('真正远端的独立任务').textContent).toContain(foreignRecap) }, { timeout: 10000 })
  const owner = originalSourceInputOwnerKey(f.d.owner.runtimeId, SID)
  const stale: string[] = [], active: string[] = []
  let release!: () => void, held = false, acquisitions = 0, disposed = 0
  let foreground: AbortSignal | undefined
  const releases = vi.spyOn(f.d.core, 'releaseConversationView')
  const observed = () => inspectConversationConsumers({ hostId: 'local', agentSessionId: SID, records: [] })
    .consumers.find(entry => entry.location.regionId === f.admitted.address.regionId)
  const pending = new Promise<void>(resolve => { release = resolve })
  cleanup.push(release)
  vi.mocked(api.spaceMounts.reading).mockImplementation(async (...args) => {
    const surface = await f.main.api.reading(...args)
    if (held) { acquisitions++; await pending }
    const call = surface.call.bind(surface)
    const signal = args[2]
    signal?.addEventListener('abort', () => { disposed++ }, { once: true })
    surface.call = (method, input, signalForRead) => {
      if (method === 'conversationRead' && 'input' in input && 'processDetails' in input.input && input.input.processDetails === 'outline') foreground = signal
      if (signal?.aborted) stale.push(method)
      else if (signal && foreground === signal) active.push(method)
      return call(method, input, signalForRead)
    }
    return surface
  })
  await act(async () => {
    useAppStore.getState().setAgentComposerDraft(owner, 'Unsent work')
    useAppStore.getState().setViewMode(owner, 'activity', { focus: false })
    cardWith('真正远端的独立任务').click()
  })
  const feed = () => dom.container.querySelector<HTMLElement>('.global-session-workspace .activity-feed')
  await vi.waitFor(async () => { await act(async () => {}); expect(feed()?.textContent).toContain(foreignRecap) })
  const body = feed()!
  // The latest page can still contain a selection. Stop observing until the user returns.
  const selection = window.getSelection()!
  const range = document.createRange()
  const selected = [...body.querySelectorAll<HTMLElement>('.log-turn__body')].find(node => node.textContent?.includes(foreignRecap))!
  expect(selected).toBeTruthy()
  range.selectNodeContents(selected)
  await act(async () => { selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event('selectionchange')) })
  expect(selection.toString()).toContain(foreignRecap)
  expect(foreground?.aborted).toBe(false)
  const beforePark = disposed
  const originalView = observed()?.accepted?.id
  expect(originalView).toBeTruthy()
  const released = () => releases.mock.settledResults.filter(result => result.type === 'fulfilled' && result.value.viewId === originalView)
  active.length = 0
  try {
    await act(async () => useAppStore.setState({ mainSurface: 'board' }))
    expect(disposed).toBe(beforePark)
    await act(async () => useAppStore.setState({ mainSurface: 'agents' }))
    await vi.waitFor(async () => { await act(async () => {}); expect(active).toContain('conversationWatch') })
    expect(active).not.toContain('conversationRead')
    expect(feed()).toBe(body)
    expect(selection.anchorNode).toBe(selected)
    expect(selection.toString()).toContain(foreignRecap)
  } finally {
    await act(async () => { selection.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
  }
  const prior = disposed
  expect(released()).toHaveLength(0)
  await act(async () => useAppStore.setState({ mainSurface: 'board' }))
  expect(disposed).toBeGreaterThan(prior)
  await vi.waitFor(() => expect(released()).toHaveLength(1))
  active.length = 0
  held = true
  await act(async () => useAppStore.setState({ mainSurface: 'agents' }))
  await vi.waitFor(async () => { await act(async () => {}); expect(acquisitions).toBeGreaterThan(0) })
  expect(stale).toEqual([])
  expect(feed()).toBe(body)
  expect(body.textContent).toContain(foreignRecap)
  expect(active).toEqual([])
  await act(async () => release())
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(active).toContain('conversationWatch')
    expect(observed()).toMatchObject({ watch: { bound: true, closed: false } })
    expect(observed()?.accepted?.id).not.toBe(originalView)
  })
  expect(stale).toEqual([])
  expect(feed()).toBe(body)
  expect(body.textContent).toContain(foreignRecap)
  expect(dom.draft(owner)).toBe('Unsent work')
  expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
  expect(released()).toHaveLength(1)
})

it('cancels an in-flight original reading when a later key supersedes record navigation', async () => {
  const f = await fixture({ foreign: true, nativeUnavailable: true, metadataUnknown: true, unobservedRun: true })
  await f.settle(2)
  const owner = originalSourceInputOwnerKey(f.d.owner.runtimeId, SID)
  await act(async () => {
    useAppStore.getState().setAgentComposerDraft(owner, 'Unsent input')
    useAppStore.getState().setViewMode(owner, 'terminal', { focus: false })
  })
  const row = await openOriginalRecord(f.d.owner.runtimeId)
  const ref = JSON.parse(row.dataset.conversationItemRef!)
  await act(async () => row.click())
  const message = document.querySelector('.recent-focus__message-body')!
  const before = message.textContent
  // Force an actual remote read even when multiple pages arrive before the click.
  await appendFollowingMessages(f, CONVERSATION_MAX_WINDOW_RECORDS + 1)
  let release!: () => void, delivered!: () => void, readSignal: AbortSignal | undefined
  const pending = new Promise<void>(resolve => { release = resolve })
  const finished = new Promise<void>(resolve => { delivered = resolve })
  cleanup.push(release)
  const seen: unknown[] = []
  vi.mocked(api.spaceMounts.reading).mockImplementation(async (...args) => {
    const surface = await f.main.api.reading(...args)
    const call = surface.call.bind(surface)
    surface.call = (method, input, signal) => {
      const result = call(method, input, signal)
      if (method !== 'conversationRead' || !('input' in input) || !('record' in input.input) || !input.input.record) return result
      seen.push(input.input.record)
      return result.then(async value => {
        readSignal = signal
        await pending
        delivered()
        return value
      })
    }
    return surface
  })
  await act(async () => document.querySelector<HTMLButtonElement>('.recent-focus__navigation button')!.click())
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(readSignal, document.querySelector('.recent-focus__navigation')?.textContent ?? 'Missing original record read').toBeDefined()
  }, { timeout: 10000 })
  expect(seen).toEqual([ref])
  expect(readSignal!.aborted).toBe(false)
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })) })
  expect(readSignal!.aborted).toBe(true)
  await act(async () => { release(); await finished })
  expect(useAppStore.getState().conversationRevealIntent).toBeNull()
  expect(useAppStore.getState().viewModes[owner]).toBe('terminal')
  expect(document.querySelector('.recent-focus__message-body')).toBe(message)
  expect(message.textContent).toBe(before)
  expect(dom.container.querySelector('[data-message-located]')).toBeNull()
  expect(dom.draft(owner)).toBe('Unsent input')
  expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
})

it.each(['cancelled', 'offline'])('keeps the original preview and input when the destination reader is %s', async reason => {
  const f = await fixture({ foreign: true, nativeUnavailable: true, metadataUnknown: true, unobservedRun: true })
  await f.settle(2)
  const owner = originalSourceInputOwnerKey(f.d.owner.runtimeId, SID)
  await act(async () => {
    useAppStore.getState().setAgentComposerDraft(owner, 'Unsent work')
    useAppStore.getState().setViewMode(owner, 'terminal', { focus: false })
  })
  const row = await openOriginalRecord(f.d.owner.runtimeId)
  await act(async () => row.click())
  const body = document.querySelector('.recent-focus__message-body')!
  const text = body.textContent
  let release!: () => void, acquired = 0
  const pending = new Promise<void>(resolve => { release = resolve })
  cleanup.push(release)
  const reads = vi.mocked(api.spaceMounts.reading).mockClear().mockImplementation(async (...args) => {
    if (reason === 'offline') throw Error('Original reader unavailable')
    const surface = await f.main.api.reading(...args)
    acquired++
    await pending
    return surface
  })
  const back = document.querySelector<HTMLButtonElement>('.recent-focus__navigation button')!
  expect(back.textContent).toBe('Return to Context')
  await act(async () => back.click())
  if (reason === 'cancelled') {
    await vi.waitFor(() => expect(acquired).toBeGreaterThan(0))
    expect(useAppStore.getState().conversationRevealIntent?.originalRuntimeId).toBe(f.d.owner.runtimeId)
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })) })
    expect(useAppStore.getState().conversationRevealIntent).toBeNull()
    await act(async () => release())
  } else {
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(document.querySelector('.recent-focus__navigation')?.textContent).toContain('Original reader unavailable')
    })
  }
  expect(useAppStore.getState().conversationRevealIntent).toBeNull()
  expect(useAppStore.getState().viewModes[owner]).toBe('terminal')
  expect(document.querySelector('.recent-focus__message-body')).toBe(body)
  expect(body.textContent).toBe(text)
  expect(new Set(reads.mock.calls.map(([input]) => input.target.regionId))).toEqual(new Set([f.admitted.address.regionId]))
  expect(dom.container.querySelector('[data-message-located]')).toBeNull()
  expect(dom.draft(owner)).toBe('Unsent work')
  expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
})

it.each([false, true])('returns the original Source preview to its exact record without relying on a live Run (other location %s)', async multiple => {
  const f = await fixture({ foreign: true, nativeUnavailable: true, metadataUnknown: true, unobservedRun: true, multiple })
  await f.settle(2)
  const owner = originalSourceInputOwnerKey(f.d.owner.runtimeId, SID)
  await act(async () => {
    useAppStore.getState().setAgentComposerDraft(owner, 'Original unsent work')
    useAppStore.getState().setViewMode(owner, 'terminal', { focus: false })
  })
  if (multiple) {
    const card = cards().find(card => card.dataset.sessionId !== SID)!
    await act(async () => card.click())
    const choices = Array.from(dom.container.querySelectorAll<HTMLButtonElement>('.focus-location-choice'))
    expect(choices).toHaveLength(2)
    await act(async () => choices.find(choice => !choice.textContent?.includes('another-original-position'))!.click())
    expect(useAppStore.getState().workbenchSpaceSelection?.regionId).toBe(originalSourceRegionProjectionId(f.target, f.admitted.address.regionId))
  }
  const input = await openOriginalRecord(f.d.owner.runtimeId)
  const reference = JSON.parse(input.dataset.conversationItemRef!)
  expect(reference).toMatchObject({ agentSessionId: SID, source: { kind: 'native' } })
  await act(async () => input.click())
  const body = document.querySelector('.recent-focus__message-body')
  expect(body?.textContent).toContain('原远端自己的输入')
  const back = Array.from(body!.closest('[role="dialog"]')!.querySelectorAll('button')).find(button => button.textContent === 'Return to Context')!
  const box = originalReadingBounds()
  try {
    await act(async () => back.click())
    expect(f.navigate).not.toHaveBeenCalled()
    await vi.waitFor(async () => {
      await act(async () => {})
      const target = dom.container.querySelector<HTMLElement>('.global-session-workspace [aria-label="Original member workface"] .activity-feed [data-message-located]')
      expect(target, document.querySelector('.recent-focus__navigation')?.textContent ?? 'No matching original record').not.toBeNull()
      expect(JSON.parse(target!.dataset.conversationItemRef!)).toEqual(reference)
      expect(target!.textContent).toContain('原远端自己的输入')
      expect(body!.isConnected).toBe(false)
    })
    expect(useAppStore.getState().conversationRevealIntent).toBeNull()
    expect(useAppStore.getState().viewModes[owner]).toBe('activity')
    expect(dom.draft(owner)).toBe('Original unsent work')
    expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
  } finally { box.mockRestore() }
})

it('the original Source preview reads its own image without touching the same-SID local Session', async () => {
  const f = await fixture({ foreign: true, nativeUnavailable: true, metadataUnknown: true, historyImage: true, unobservedRun: true })
  await f.settle(2)
  const original = vi.spyOn(f.d.core, 'sessionHistoryResource')
  const local = vi.spyOn(api.sessions, 'historyResource').mockRejectedValue(new Error('Unexpected direct resource'))
  const pasted = vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue(null)
  const input = await openOriginalRecord(f.d.owner.runtimeId)
  expect(local).not.toHaveBeenCalled()
  expect(original).not.toHaveBeenCalled()
  await act(async () => input.click())
  const body = () => document.querySelector('.recent-focus__message-body')
  expect(body()?.textContent).toContain('原远端自己的输入')
  expect(local).not.toHaveBeenCalled()
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(body()?.querySelector('img[src^="data:image/png;base64,"]')).not.toBeNull()
  })
  expect(original).toHaveBeenCalledTimes(1)
  expect(original.mock.calls[0]![0]).toBe(SID)
  const access = () => sourceProjectionObservation.value!.contexts.find(row => row.access?.identity.runtimeId === f.d.owner.runtimeId &&
    row.access.identity.agentSessionId === SID)!.access!
  const first = access().conversationPort
  expect(first).toBeDefined()
  const content = body()
  vi.mocked(api.spaceMounts.reading).mockRejectedValueOnce(new Error('Reader disconnected'))
  await act(async () => access().refresh())
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(access().conversationPort).not.toBe(first)
    expect(access().issue).toContain('Reader disconnected')
    expect(original).toHaveBeenCalledTimes(1)
    expect(body()).toBe(content)
    expect(body()?.textContent).toContain('原远端自己的输入')
    expect(body()?.querySelector('img')).toBeNull()
  })
  await act(async () => access().refresh())
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(access().conversationPort).toBeDefined()
    expect(access().conversationPort).not.toBe(first)
    expect(body()).toBe(content)
    expect(body()?.querySelector('img[src^="data:image/png;base64,"]')).not.toBeNull()
  })
  expect(original).toHaveBeenCalledTimes(2)
  expect(local).not.toHaveBeenCalled()
  expect(pasted).not.toHaveBeenCalled()
  expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
})

it('the original Source history resource reads the exact original native image through Main and Preload while Native is unavailable', async () => {
  const f = await fixture({ foreign: true, nativeUnavailable: true, metadataUnknown: true, historyImage: true, unobservedRun: true })
  await f.settle(2)
  const target = { hostId: f.target.hostId, target: { kind: 'conversation' as const, reference: f.reference,
    regionId: f.admitted.address.regionId, runtimeId: f.d.owner.runtimeId, agentSessionId: SID,
    expectedAdmission: { kind: 'creation' as const, operationId: 'original-source-creation' } } }
  const surface = await f.main.api.reading(target, () => {})
  cleanup.push(() => surface.dispose())
  const history = await surface.call('history', { input: { source: 'native', kind: 'user-message', query: '原远端自己的输入', limit: 20, maxBytes: 128 * 1024 } })
  const message = history.userMessages!.find(message => message.source.kind === 'native')!
  expect(message.source.kind).toBe('native')
  if (message.source.kind !== 'native') throw Error('Expected original Provider source')
  const partIndex = message.contentParts.findIndex(part => part.kind === 'resource' && part.resourceType === 'image')
  expect(partIndex).toBeGreaterThanOrEqual(0)
  const part = message.contentParts[partIndex]!
  if (part.kind !== 'resource') throw Error('Expected original image part')
  const request = { source: { providerId: message.source.providerId, nativeSessionId: message.source.nativeSessionId },
    recordId: message.source.recordId, ...(message.turnId ? { turnId: message.turnId } : {}), partIndex, expectedReference: part.reference,
    representation: 'image' as const }
  const result = await surface.call('historyResource', { input: request })
  expect(result.agentSessionId).toBe(SID)
  expect(result.result).toMatchObject({ status: 'read', mimeType: 'image/png' })
  await expect(surface.call('historyResource', { input: { ...request, expectedReference: part.reference + '-not-the-original-resource' } }))
    .rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_RESOURCE_MISMATCH' })
  expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
})

it('reopens only the original member observation after its transport ends, keeping the selected record and draft', async () => {
  const f = await fixture({ foreign: true, nativeUnavailable: true, metadataUnknown: true, unobservedRun: true })
  await f.settle(2)
  const owner = originalSourceInputOwnerKey(f.d.owner.runtimeId, SID)
  await act(async () => {
    useAppStore.getState().setAgentComposerDraft(owner, 'Unsent input')
    useAppStore.getState().setViewMode(owner, 'terminal', { focus: false })
  })
  const row = await openOriginalRecord(f.d.owner.runtimeId)
  const ref = JSON.parse(row.dataset.conversationItemRef!)
  await act(async () => row.click())
  await appendFollowingMessages(f, 320)
  const observed = () => inspectConversationConsumers({ hostId: 'local', agentSessionId: SID, records: [ref] })
    .consumers.find(entry => entry.location.regionId === f.admitted.address.regionId)
  const transport = vi.spyOn(f.main.routes.get(f.target.hostId)!.client, 'subscribeRpc')
  const watches = vi.spyOn(f.d.core, 'observeConversation')
  const pages = vi.spyOn(f.d.core, 'readAgentConversation')
  const bounds = originalReadingBounds(), selection = window.getSelection()!
  try {
    await act(async () => document.querySelector<HTMLButtonElement>('.recent-focus__navigation button')!.click())
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(observed()).toMatchObject({ watch: { bound: true, closed: false }, inFlight: false, accepted: { membership: [{ record: ref, present: true }] } })
      expect(useAppStore.getState().conversationRevealIntent).toBeNull()
    }, { timeout: 6000 })
    const windowId = observed()!.accepted!.id
    const frames = await Promise.allSettled(pages.mock.results.map(result => result.value))
    const view = frames.flatMap(frame => frame.status === 'fulfilled' && frame.value.window.id === windowId ? [frame.value.window.view] : []).find(Boolean)
    expect(view).toBeTruthy()
    const index = transport.mock.calls.findIndex(([method, params]) => {
      if (method !== 'space.member.watch') return false
      const { call } = params as import('@agentmux/core/space-member').SpaceMemberParams['space.member.watch']
      return call.method === 'runtime.conversation-watch' && call.params.reference.view === view
    })
    expect(index).toBeGreaterThanOrEqual(0)
    const original = await transport.mock.results[index]!.value
    const selected = document.querySelector<HTMLElement>('.global-session-workspace [data-message-located]')!
    const range = document.createRange()
    range.selectNodeContents(selected.querySelector('.log-turn__body')!)
    selection.removeAllRanges(); selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    const anchor = selection.anchorNode, text = selection.toString()
    expect(text).toContain('原远端自己的输入')
    const handles = () => Promise.all(watches.mock.calls.flatMap(([input], i) => input.view === view ? [watches.mock.results[i]!.value] : []))
    expect(await handles()).toHaveLength(1)
    await act(async () => original.dispose())
    await vi.waitFor(async () => {
      await act(async () => {})
      expect((await handles()).map(handle => handle.closed.aborted)).toEqual([true, false])
      expect(observed()).toMatchObject({ watch: { bound: true, closed: false, windowId }, inFlight: false, accepted: { id: windowId } })
    }, { timeout: 5000 })
    expect(selected.isConnected).toBe(true)
    expect(selection.anchorNode).toBe(anchor)
    expect(selection.toString()).toBe(text)
    expect(dom.draft(owner)).toBe('Unsent input')
    expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
  } finally { selection.removeAllRanges(); bounds.mockRestore() }
}, 20000)

it('publishes the visible recap and its next update without waiting for the original release receipt', async () => {
  const f = await fixture({ foreign: true })
  const watches = vi.spyOn(f.d.core, 'observeConversation')
  const release = f.d.core.releaseConversationView.bind(f.d.core)
  const held = holdSourceOpening()
  const releases = vi.spyOn(f.d.core, 'releaseConversationView').mockImplementationOnce(async input => {
    const result = await release(input)
    await held.promise
    return result
  })
  const recap = () => cardWith('真正远端的独立任务').querySelector('.focus-context__recap')?.textContent
  try {
    await f.settle(2)
    await vi.waitFor(() => {
      expect(releases).toHaveBeenCalled()
      expect(recap()).toContain(foreignRecap)
    })
    const [ref, notify] = watches.mock.calls[0]!, handle = await watches.mock.results[0]!.value
    await appendFollowingMessages(f, 2)
    await act(async () => notify({ ...ref, kind: 'invalidated', sourceHostId: handle.sourceHostId, source: handle.scope.sources[0]! }))
    await vi.waitFor(() => expect(recap()).toContain('Following message 1'))
    const reading = vi.mocked(api.spaceMounts.reading)
    expect(reading).toHaveBeenCalledOnce()
    await query('no_matching_context')
    await vi.waitFor(() => expect(reading.mock.calls[0]![2]?.aborted).toBe(true))
  } finally { held.resolve() }
  await dom.render(null)
  await vi.waitFor(() => expect(f.d.core['conversationReadState']['views'].size).toBe(0))
  const returned = await Promise.all(releases.mock.results.map(result => result.value))
  expect(new Set(returned.map(result => result.viewId)).size).toBe(returned.length)
  expect(returned.length).toBeGreaterThan(0)
  expect(returned.every(result => result.released)).toBe(true)
})

async function visibleRecapFixture() {
  const f = await fixture({ foreign: true })
  const reading = vi.mocked(api.spaceMounts.reading)
  reading.mockImplementation(async (...args) => {
    const source = await f.main.api.reading(...args)
    vi.spyOn(source, 'call')
    return source
  })
  const transport = vi.spyOn(f.main.routes.get(f.target.hostId)!.client, 'subscribeRpc')
  const observe = f.d.core.observeConversation.bind(f.d.core)
  const watches = vi.spyOn(f.d.core, 'observeConversation')
  const original = () => transport.mock.calls.flatMap(([method, params], index) => {
    if (method !== 'space.member.watch') return []
    const { call } = params as import('@agentmux/core/space-member').SpaceMemberParams['space.member.watch']
    return call.method === 'runtime.conversation-watch' && !call.params.reference.view ? [transport.mock.results[index]!.value] : []
  })
  await f.settle(2)
  const card = () => cardWith('真正远端的独立任务')
  const recap = () => card().querySelector('.focus-context__recap')?.textContent
  await vi.waitFor(() => expect(recap()).toContain(foreignRecap))
  // A first frame can arrive before the observation handshake completes.
  const surface: Awaited<ReturnType<typeof api.spaceMounts.reading>> = await reading.mock.results[0]!.value
  const calls = vi.mocked(surface.call)
  const openings = () => calls.mock.calls.flatMap(([method], i) => method === 'conversationWatch' ? [calls.mock.results[i]!.value] : [])
  expect(openings()).toHaveLength(1)
  await act(async () => { await openings()[0] })
  const identity = card().dataset.sessionId
  expect(original()).toHaveLength(1)
  const reader = await original()[0]!
  const handle: Awaited<ReturnType<typeof f.d.core.observeConversation>> = await watches.mock.results[0]!.value
  expect(handle.closed.aborted).toBe(false)
  const names = () => vi.mocked(api.spaceMounts.call).mock.calls.filter(([method]) => method === 'memberNameInspect').length
  expect(names()).toBe(1)
  return { f, reading, observe, watches, original, card, recap, calls, openings, identity, reader, handle, names }
}

it('backs off repeated short recap observations and cancels recovery with the last visible card', async () => {
  const { f, reading, watches, original, card, recap, calls, openings, reader } = await visibleRecapFixture()
  const close = async (index: number) => {
    const stream = await original()[index]!
    await act(async () => stream.dispose())
    const handle = await watches.mock.results[index]!.value
    await vi.waitFor(() => expect(handle.closed.aborted).toBe(true))
  }
  await act(async () => reader.dispose())
  await vi.waitFor(() => expect(openings()).toHaveLength(2))
  await act(async () => { await openings()[1] })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await close(1)
    const reads = () => calls.mock.calls.filter(([method]) => method === 'conversationRead').length
    const before = reads()
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(openings()).toHaveLength(2)
    expect(reads()).toBe(before)
    expect(card().getAttribute('aria-label')).toContain('Observation:')
    expect(recap()).toContain(foreignRecap)
    await appendFollowingMessages(f, 2)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(openings()).toHaveLength(3)
      expect(recap()).toContain('Following message 1')
      expect(card().getAttribute('aria-label')).not.toContain('Observation:')
    })
    await close(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(openings()).toHaveLength(3)
    await query('no_matching_context')
    expect(cards()).toHaveLength(0)
    await act(async () => { await vi.advanceTimersByTimeAsync(60000) })
    expect(openings()).toHaveLength(3)
    expect(watches).toHaveBeenCalledTimes(3)
    expect(reading).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})

it.each(['reader', 'owner', 'pending', 'failed', 'overlap', 'unavailable', 'identity'])('refreshes the original visible recap without replacing its Context (%s)', async kind => {
  const { f, reading, observe, watches, card, recap, calls, openings, identity, reader, handle, names } = await visibleRecapFixture()
  if (kind === 'overlap') {
    const metadata = useAppStore.getState().mountedSpaceSessions[f.key]!
    const member = Object.values(metadata.members)[0]!
    expect(member.state.status).toBe('observed')
    await act(async () => f.emitUnknownMetadata())
    expect(Object.values(useAppStore.getState().mountedSpaceSessions[f.key]!.members)[0]?.state.status).toBe('unknown')
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    watches.mockImplementationOnce(async (...args) => { await pending; return observe(...args) })
    try {
      await act(async () => reader.dispose())
      await vi.waitFor(() => expect(watches).toHaveBeenCalledTimes(2))
      await act(async () => useAppStore.setState(state => ({
        mountedSpaceSessions: { ...state.mountedSpaceSessions, [f.key]: metadata }
      })))
      expect(names()).toBe(1)
      expect(reading).toHaveBeenCalledOnce()
      await appendFollowingMessages(f, 2)
    } finally { release() }
  } else if (kind === 'pending' || kind === 'unavailable' || kind === 'identity') {
    const [ref, notify] = watches.mock.calls[0]!
    const source = handle.scope.sources.find(s => s.kind === 'native')!
    expect(source).toBeDefined()
    const reference = { agentSessionId: ref.agentSessionId, hostId: ref.hostId, sourceHostId: handle.sourceHostId, source }
    const warning = 'Current native updates are unavailable'
    const status = () => card().getAttribute('aria-label') ?? ''
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const read = f.d.core.readAgentConversation.bind(f.d.core)
    const pages = vi.spyOn(f.d.core, 'readAgentConversation').mockImplementationOnce(async (...args) => { await pending; return read(...args) })
    try {
      await act(async () => notify({ ...reference, kind: 'invalidated' }))
      await vi.waitFor(() => expect(pages).toHaveBeenCalledOnce())
      if (kind === 'pending') {
        await act(async () => notify({ ...reference, kind: 'invalidated' }))
        await query('no_matching_context')
        expect(cards()).toHaveLength(0)
        await act(async () => reader.dispose())
        const request = calls.mock.calls.filter(([method]) => method === 'conversationRead').at(-1)
        expect(request?.[2]?.aborted).toBe(true)
      } else {
        const code = kind === 'identity' ? 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' : 'AGENT_SESSION_HISTORY_OBSERVATION_UNAVAILABLE'
        await act(async () => notify({ ...reference, kind: 'unavailable', code, message: warning }))
        await vi.waitFor(() => expect(status()).toContain(warning))
        await appendFollowingMessages(f, 2)
      }
    } finally { release() }
    if (kind === 'pending') {
      await act(async () => { await Promise.allSettled(pages.mock.results.map(result => result.value)) })
      expect(watches).toHaveBeenCalledOnce()
      expect(pages).toHaveBeenCalledOnce()
      await appendFollowingMessages(f, 2)
      await query('')
    } else {
      await vi.waitFor(() => expect(recap()).toContain('Following message 1'))
      expect(status()).toContain(warning)
      expect(watches).toHaveBeenCalledOnce()
      const { CONVERSATION_NATIVE_OBSERVATION_RESUMED } = await import('@agentmux/core/conversation')
      const before = pages.mock.calls.length
      await act(async () => notify({ ...reference, kind: 'invalidated', code: CONVERSATION_NATIVE_OBSERVATION_RESUMED }))
      await vi.waitFor(() => expect(pages.mock.calls.length).toBeGreaterThan(before))
      if (kind === 'identity') expect(status()).toContain(warning)
      else await vi.waitFor(() => expect(status()).not.toContain(warning))
    }
  } else if (kind === 'failed') {
    watches.mockRejectedValueOnce(new Error('Original recap watch unavailable'))
    await act(async () => reader.dispose())
    await vi.waitFor(() => expect(watches).toHaveBeenCalledTimes(2))
    await expect(watches.mock.results[1]!.value).rejects.toThrow('Original recap watch unavailable')
    await expect(openings()[1]).rejects.toBeDefined()
    expect(recap()).toContain(foreignRecap)
    await query('no_matching_context')
    expect(cards()).toHaveLength(0)
    await appendFollowingMessages(f, 2)
    await query('')
  } else if (kind === 'owner') {
    const status = () => Object.values(useAppStore.getState().mountedSpaceSessions[f.key]!.members)[0]?.state.status
    await act(async () => f.owner.disconnect())
    await vi.waitFor(() => expect(status()).toMatch(/unknown|unavailable/))
    expect(recap()).toContain(foreignRecap)
    await appendFollowingMessages(f, 2)
    await act(async () => f.owner.reconnect())
    await vi.waitFor(() => expect(status()).toBe('observed'), { timeout: 10000 })
  } else {
    await act(async () => reader.dispose())
    await appendFollowingMessages(f, 2)
  }
  const prior = kind === 'failed' ? ['closed', 'failed'] : kind === 'unavailable' || kind === 'identity' ? [] : ['closed']
  const states = async () => (await Promise.allSettled(watches.mock.results.map(result => result.value)))
    .map(handle => handle.status === 'rejected' ? 'failed' : handle.value.closed.aborted ? 'closed' : 'open')
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(recap()).toContain('Following message 1')
    expect(await states()).toEqual([...prior, 'open'])
  }, { timeout: 5000 })
  expect(names()).toBe(1)
  // A new carrier is required after losing the owner or the last visible consumer.
  expect(reading).toHaveBeenCalledTimes(['owner', 'pending', 'failed'].includes(kind) ? 2 : 1)
  expect(card().dataset.sessionId).toBe(identity)
  expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
  await dom.render(null)
  await vi.waitFor(async () => expect(await states()).toEqual([...prior, 'closed']))
})

it.each(['authority', 'pending', 'return', 'filter', 'carrier'])('reopens the original visible recap only on a confirmed recovery or reentry (%s)', async kind => {
  const f = await fixture({ foreign: true })
  const reading = vi.mocked(api.spaceMounts.reading)
  const watches = vi.spyOn(f.d.core, 'observeConversation')
  const pages = vi.spyOn(f.d.core, 'readAgentConversation')
  const names = () => vi.mocked(api.spaceMounts.call).mock.calls.filter(([method]) => method === 'memberNameInspect').length
  const card = () => cardWith('真正远端的独立任务')
  const recap = () => card().querySelector('.focus-context__recap')?.textContent
  const observed = () => Object.values(useAppStore.getState().mountedSpaceSessions[f.key]!.members)[0]?.state.status
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  cleanup.push(release)
  if (kind !== 'carrier') reading.mockImplementationOnce(async (...args) => {
    const reservations = Reflect.get(f.main.runtime, 'hostReconfigurationReservations') as Set<string>
    vi.spyOn(reservations, 'has').mockReturnValueOnce(true)
    try { return await f.main.api.reading(...args) }
    finally { if (kind === 'pending') await pending }
  })
  await f.settle(2)
  await vi.waitFor(() => { expect(observed()).toBe('observed'); expect(card()).toBeDefined() })
  const identity = card().dataset.sessionId
  const metadata = useAppStore.getState().mountedSpaceSessions[f.key]!
  const restore = () => act(async () => useAppStore.setState(state => ({
    mountedSpaceSessions: { ...state.mountedSpaceSessions, [f.key]: { ...metadata } }
  })))
  if (kind === 'carrier') {
    await vi.waitFor(() => expect(recap()).toContain(foreignRecap))
    const [target, receive] = reading.mock.calls[0]!
    expect(target.target.kind).toBe('conversation')
    await act(async () => receive({ type: 'observation-error', error: { code: 'RUNTIME_OWNER_MISMATCH', message: 'Temporary observation' } }))
    await restore()
    expect(reading).toHaveBeenCalledOnce()
    expect(recap()).toContain(foreignRecap)
    for (const index of [0, 1]) {
      const [ref, notify] = watches.mock.calls[index]!
      const handle = await watches.mock.results[index]!.value
      const carrier = f.main.routes.get(target.hostId)!
      f.main.routes.set(target.hostId, { ...carrier, client: { ...carrier.client } })
      await appendFollowingMessages(f, index * 2 + 2)
      await act(async () => notify({ ...ref, kind: 'invalidated', sourceHostId: handle.sourceHostId, source: handle.scope.sources[0]! }))
      await vi.waitFor(async () => {
        await act(async () => {})
        expect(reading).toHaveBeenCalledTimes(index + 2)
        expect(recap()).toContain('Following message ' + (index * 2 + 1))
        expect(handle.closed.aborted).toBe(true)
      }, { timeout: 3000 })
    }
    expect(watches).toHaveBeenCalledTimes(3)
    expect(names()).toBe(1)
  } else {
    const denied = expect(reading.mock.results[0]!.value).rejects.toMatchObject({ code: 'RUNTIME_HOST_RECONFIGURING' })
    if (kind !== 'pending') await denied
    await restore()
    expect(reading).toHaveBeenCalledOnce()
    expect(watches).not.toHaveBeenCalled()
    expect(pages).not.toHaveBeenCalled()
    if (kind !== 'return' && kind !== 'filter') {
      await act(async () => f.emitUnknownMetadata())
      expect(observed()).toBe('unknown')
      expect(reading).toHaveBeenCalledOnce()
      await restore()
      expect(names()).toBe(1)
      if (kind === 'pending') {
        expect(reading).toHaveBeenCalledOnce()
        await act(async () => { release(); await denied })
      }
    } else if (kind === 'filter') {
      await query('no_matching_context')
      expect(cards()).toHaveLength(0)
      await act(async () => f.emitUnknownMetadata())
      await restore()
      expect(reading).toHaveBeenCalledOnce()
      await query('')
    } else {
      await act(async () => useAppStore.setState({ mainSurface: 'board' }))
      expect(reading).toHaveBeenCalledOnce()
      await act(async () => useAppStore.setState({ mainSurface: 'agents' }))
    }
    await vi.waitFor(() => { expect(reading).toHaveBeenCalledTimes(2); expect(recap()).toContain(foreignRecap) })
    expect(watches).toHaveBeenCalledOnce()
    if (kind === 'authority' || kind === 'pending') expect(pages.mock.calls.filter(([input]) => !input.cursor)).toHaveLength(1)
  }
  expect(card().dataset.sessionId).toBe(identity)
  for (const [target] of reading.mock.calls) expect(target).toEqual(reading.mock.calls[0]![0])
  expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
})

it.each(['opening', 'established'])('retires an ended visible recap carrier without retrying a failed handshake (%s)', async phase => {
  const f = await fixture({ foreign: true })
  const reading = vi.mocked(api.spaceMounts.reading)
  const error = { code: 'SPACE_OBSERVATION_UNAVAILABLE', message: 'The original connection closed.' }
  if (phase === 'opening') reading.mockImplementationOnce(async (_input, notify) => {
    notify({ type: 'error', error })
    throw Object.assign(new Error(error.message), error)
  })
  await f.settle(2)
  const card = () => cardWith('真正远端的独立任务')
  const recap = () => card().querySelector('.focus-context__recap')?.textContent
  if (phase === 'opening') {
    await vi.waitFor(() => expect(card().getAttribute('aria-label')).toContain(error.message))
    expect(reading).toHaveBeenCalledOnce()
    await query('no_matching_context')
    await query('')
  } else {
    await vi.waitFor(() => expect(recap()).toContain(foreignRecap))
    await appendFollowingMessages(f, 2)
    const [, receive] = reading.mock.calls[0]!
    await act(async () => receive({ type: 'error', error }))
    await vi.waitFor(() => expect(reading.mock.calls[0]![2]?.aborted).toBe(true))
  }
  await vi.waitFor(() => expect(recap()).toContain(phase === 'opening' ? foreignRecap : 'Following message 1'))
  expect(reading).toHaveBeenCalledTimes(2)
  expect(reading.mock.calls[1]![0]).toEqual(reading.mock.calls[0]![0])
  expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
})

it('opens the original visible recap port only for a real consumer while retaining Session metadata', async () => {
  const f = await fixture({ foreign: true })
  const reading = vi.mocked(api.spaceMounts.reading)
  const watches = vi.spyOn(f.d.core, 'observeConversation')
  const pages = vi.spyOn(f.d.core, 'readAgentConversation')
  await query('no_matching_context')
  await f.settle(0)
  await vi.waitFor(() => expect(f.member).toHaveBeenCalledOnce())
  expect(reading).not.toHaveBeenCalled()
  expect(watches).not.toHaveBeenCalled()
  expect(pages).not.toHaveBeenCalled()
  // The timeline can join the same opening even while the card leaves.
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  reading.mockImplementationOnce(async (...args) => {
    const value = await f.main.api.reading(...args)
    await pending
    return value
  })
  await query('')
  await vi.waitFor(() => expect(reading).toHaveBeenCalledOnce())
  const access = sourceProjectionObservation.value!.contexts.find(row => row.access?.identity.runtimeId === f.d.owner.runtimeId &&
    row.access.identity.agentSessionId === SID)!.access!
  const port = access.conversationPort!, ref = access.conversationReference!
  const other = port.readAgentConversation({ ...ref, limit: 1 })
  try { await query('no_matching_context'); expect(cards()).toHaveLength(0) } finally { release() }
  const page = await other
  expect(pages.mock.calls.map(([input]) => input.limit)).toEqual([1])
  expect(watches).not.toHaveBeenCalled()
  expect(reading).toHaveBeenCalledOnce()
  await expect(port.returnConversationWindow({ ...ref, agentSessionId: 'other-sid', viewId: page.window.id })).rejects.toThrow('another original Agent')
  expect(reading.mock.calls[0]![2]?.aborted).toBe(false)
  await port.returnConversationWindow({ ...ref, viewId: page.window.id })
  expect(f.d.core['conversationReadState']['views'].size).toBe(0)
  await query('')
  await vi.waitFor(() => expect(cardWith('真正远端的独立任务').querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap))
  expect(reading).toHaveBeenCalledTimes(2)
  expect(watches).toHaveBeenCalledOnce()
})

it('keeps the current visible recap while the next original native source is still opening', async () => {
  const f = await fixture({ foreign: true })
  const watches = vi.spyOn(f.d.core, 'observeConversation')
  const pages = vi.spyOn(f.d.core, 'readAgentConversation')
  const recap = () => cardWith('真正远端的独立任务').querySelector('.focus-context__recap')?.textContent
  await f.settle(2)
  await vi.waitFor(() => {
    expect(recap()).toContain(foreignRecap)
    expect(pages.mock.calls.filter(([input]) => !input.cursor).length).toBeGreaterThanOrEqual(2)
    expect(f.d.core['conversationReadState']['views'].size).toBe(0)
  })
  const history = vi.mocked((f.d.core as unknown as { readSessionHistoryPage(...args: unknown[]): Promise<unknown> }).readSessionHistoryPage)
  const read = history.getMockImplementation()!
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  history.mockImplementationOnce(async (...args) => { await pending; return read(...args) })
  const [ref, notify] = watches.mock.calls[0]!, handle = await watches.mock.results[0]!.value
  await appendFollowingMessages(f, 2)
  pages.mockClear()
  try {
    await act(async () => notify({ ...ref, kind: 'invalidated', sourceHostId: handle.sourceHostId, source: handle.scope.sources[0]! }))
    await vi.waitFor(() => expect(pages.mock.calls.some(([input]) => input.cursor)).toBe(true))
    await act(async () => {})
    expect(recap()).toContain(foreignRecap)
  } finally { release() }
  await vi.waitFor(() => expect(recap()).toContain('Following message 1'))
})

it('keeps the original history entry after a failed opening and retries a visible recap when the independent timeline connects', async () => {
  const f = await fixture({ foreign: true })
  const reading = vi.mocked(api.spaceMounts.reading)
  const failure = new Error('Original conversation reader temporarily unavailable')
  reading.mockRejectedValueOnce(failure)
  await f.settle(2)
  const card = () => cardWith('真正远端的独立任务')
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(card().getAttribute('aria-label')).toContain(failure.message)
  })
  const identity = card().dataset.sessionId
  await act(async () => card().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2, clientX: 20, clientY: 20 })))
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')?.textContent).toContain('Conversation history'))
  expect(reading).toHaveBeenCalledOnce()
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  const row = await openOriginalRecord(f.d.owner.runtimeId)
  await act(async () => row.click())
  expect(document.querySelector('.recent-focus__message-body')?.textContent).toContain('原远端自己的输入')
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(card().querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap)
    expect(card().getAttribute('aria-label')).not.toContain(failure.message)
  })
  expect(card().dataset.sessionId).toBe(identity)
  expect(reading).toHaveBeenCalledTimes(2)
  expect(reading.mock.calls[1]![0]).toEqual(reading.mock.calls[0]![0])
})

it.each(['ready', 'pending', 'rejected'])('releases the last visible recap carrier and ignores retired openings (%s)', async kind => {
  const f = await fixture({ foreign: true })
  const reading = vi.mocked(api.spaceMounts.reading)
  const name = '真正远端的独立任务'
  const issue = 'The retired reading did not open'
  const current = () => sourceProjectionObservation.value!.contexts.find(row =>
    row.access?.identity.runtimeId === f.d.owner.runtimeId && row.access.identity.agentSessionId === SID)!
  let resolve!: () => void
  const pending = new Promise<void>(done => { resolve = done })
  cleanup.push(resolve)
  let returned = 0
  const retired = vi.fn()
  reading.mockImplementationOnce(async (...args) => {
    if (kind === 'rejected') { await pending; throw Error(issue) }
    const value = await f.main.api.reading(...args)
    returned++
    if (kind === 'pending') await pending
    return { ...value, dispose: () => { retired(); return value.dispose() } }
  })
  await f.settle(2)
  await vi.waitFor(() => {
    expect(reading).toHaveBeenCalledOnce()
    if (kind !== 'rejected') expect(returned).toBe(1)
    if (kind === 'ready') expect(cardWith(name).querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap)
  })
  const original = current().access!.conversationPort
  try {
    await query('no_matching_context')
    expect(cards()).toHaveLength(0)
    await vi.waitFor(() => expect(reading.mock.calls[0]![2]?.aborted).toBe(true))
  } finally { await act(async () => { resolve(); await reading.mock.results[0]!.value.catch(() => {}) }) }
  if (kind !== 'rejected') await vi.waitFor(() => expect(retired).toHaveBeenCalledOnce())
  expect(current().access?.issue ?? '').not.toContain(issue)
  expect(current().access?.conversationPort).toBe(original)
  await query('')
  await vi.waitFor(() => {
    expect(reading).toHaveBeenCalledTimes(2)
    expect(cardWith(name).querySelector('.focus-context__recap')?.textContent).toContain(foreignRecap)
  })
  expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
})

it.each([['locations', 2], ['locations', 320], ['history', 320]] as const)('pauses only the hidden recap on the %s search segment (%i messages)', async (segment, count) => {
  const f = await fixture({ foreign: true })
  const watches = vi.spyOn(f.d.core, 'observeConversation')
  const reading = vi.mocked(api.spaceMounts.reading)
  reading.mockImplementation(async (...args) => {
    const surface = await f.main.api.reading(...args)
    vi.spyOn(surface, 'call')
    return surface
  })
  await f.settle(2)
  const name = '真正远端的独立任务'
  const card = () => cardWith(name)
  const summary = () => card().querySelector('.focus-context__recap')?.textContent
  await vi.waitFor(() => expect(summary()).toContain(foreignRecap))
  const surface: Awaited<ReturnType<typeof api.spaceMounts.reading>> = await reading.mock.results[0]!.value
  const calls = vi.mocked(surface.call)
  const reads = () => calls.mock.calls.filter(([method]) => method === 'conversationRead').length
  const observations = () => calls.mock.calls.filter(([method]) => method === 'conversationWatch').length
  expect(observations()).toBe(1)
  const first = await watches.mock.results[0]!.value
  const owner = originalSourceInputOwnerKey(f.d.owner.runtimeId, SID)
  await act(async () => {
    useAppStore.getState().setAgentComposerDraft(owner, 'Unsent input')
    useAppStore.getState().setViewMode(owner, 'activity', { focus: false })
    card().click()
  })
  const feed = () => dom.container.querySelector<HTMLElement>('.global-session-workspace .activity-feed')
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(feed()?.textContent).toContain(foreignRecap)
  }, { timeout: 6000 })
  await query(name)
  const select = (tab: string) => act(async () => dom.container.querySelector<HTMLButtonElement>('[data-focus-search-segment="' + tab + '"]')!.click())
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(summary()).toContain(foreignRecap)
  })
  const original = card(), body = feed()!
  const board = original.closest<HTMLElement>('.global-board-columns')!
  expect(board.hidden).toBe(false)
  // Activity also opens observations on the same original. Compare the settled
  // count and use its live feed as the receipt that the new messages arrived.
  const initial = observations()
  expect(first.closed.aborted).toBe(false)
  expect(reads()).toBeGreaterThan(0)
  await select(segment)
  expect(board.hidden).toBe(true)
  expect(card()).toBe(original)
  await vi.waitFor(() => expect(first.closed.aborted).toBe(true))
  const before = reads()
  await appendFollowingMessages(f, count)
  const latest = 'Following message ' + (count - 1)
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(feed()?.textContent).toContain(latest)
  }, { timeout: 6000 })
  expect(reads()).toBe(before)
  expect(observations()).toBe(initial)
  await select('contexts')
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(summary()).toContain(latest)
    expect(observations()).toBe(initial + 1)
  }, { timeout: 6000 })
  expect(board.hidden).toBe(false)
  expect(card().dataset.sessionId).toBe(original.dataset.sessionId)
  expect(feed()).toBe(body)
  expect(dom.draft(owner)).toBe('Unsent input')
  expect((await f.d.core.readAgentSession(SID))!.run).toEqual(f.session.run)
}, 20000)

function activeAgentMembers(f: Awaited<ReturnType<typeof fixture>>, runtimeId: string) {
  return f.member.mock.calls.flatMap(([{ target }, receive, signal]) =>
    'runtimeId' in target && target.runtimeId === runtimeId && !signal?.aborted ? [{ target, receive }] : [])
}

async function mountIndependentFocusSources(f: Awaited<ReturnType<typeof fixture>>, count: number) {
  const others: Array<typeof f.target> = []
  const registry = Reflect.get(f.b.core, 'registry') as import('../../../packages/core/src/agent-session-registry').AgentMuxAgentSessionRegistry
  for (let index = 0; index < count; index++) {
    const id = 'independent-' + index, path = '/' + id, sid = index === 0 ? SID : id
    const folder = await f.b.spatial.registerFolder({ id, path, name: id, hostId: 'local' })
    const session = await f.b.put(sid, 1, undefined, path)
    const requestId = 'creation-' + sid
    await registry.put({ ...session, creation: { createOperationId: requestId, initialPrompt: 'unknown' } }, session.run)
    await f.b.spatial.admitAgentOpen({ request: { schemaVersion: 5, requestId, operation: 'agent.open',
      content: { kind: 'new-agent', executorId: 'test-executor' }, focus: false,
      destination: { spaceId: folder.spaceId, zoneId: folder.zoneId, newTab: true } },
      agentSessionId: sid, execution: { hostId: 'local', runtimeId: f.b.owner.runtimeId,
        executorRevision: 'original-executor-revision', workspacePath: path, workspaceId: id }, regionResource: {} })
    others.push({ ...f.target, reference: { ...f.target.reference, spaceId: folder.spaceId }, zoneId: folder.zoneId, workspaceId: id })
  }
  // Isolate unsolicited Native events from the independent Runtime. Each card still
  // receives its own real Session read, with just one conversation changing.
  const member = f.member.getMockImplementation()!
  f.member.mockImplementation((input, receive, signal) => member(input, event => {
    if (!('runtimeId' in input.target) || input.target.runtimeId !== f.b.owner.runtimeId || event.type !== 'session') receive(event)
  }, signal))
  await act(async () => { for (const target of others) useAppStore.getState().mountSpace(target, false) })
  const current = () => sourceProjectionObservation.value!
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(current().contexts).toHaveLength(count + 1)
    expect(current().contexts.every(row => row.access?.session && row.access.rename)).toBe(true)
  }, { timeout: 10000 })
  return others
}

it.each([4, 40])('updates one visible recap without deriving %i other Source cards again', async count => {
  const f = await fixture({ foreign: true, sourceOnly: true })
  const watches = vi.spyOn(f.d.core, 'observeConversation')
  const label = '真正远端的独立任务'
  await f.settle(1)
  await vi.waitFor(() => expect(cardWith(label).textContent).toContain(foreignRecap))
  await query(label)
  await mountIndependentFocusSources(f, count)
  const current = () => sourceProjectionObservation.value!
  expect(cards()).toHaveLength(1)
  const select = createAgentDirectorySelector()
  const directory = () => select(useAppStore.getState())
  const independent = () => directory().filter(entry => entry.runtimeId === f.b.owner.runtimeId)
  const initialOrder = independent().map(entry => entry.agentSessionId)
  expect(initialOrder).toHaveLength(count)
  expect(filterAgentDirectory(directory(), label)).toMatchObject([{ runtimeId: f.d.owner.runtimeId, agentSessionId: SID, recap: foreignRecap }])
  const card = cardWith(label), before = current()
  const [ref, notify] = watches.mock.calls[0]!, handle = await watches.mock.results[0]!.value
  expect(handle.closed.aborted).toBe(false)
  await appendFollowingMessages(f, 2)
  const keys = vi.spyOn(sourceModel, 'focusSourceReadingKey')
  const deadlines = vi.spyOn(await import('../src/renderer/src/lib/agent-observation'), 'nativeSubagentRefreshDelay')
  const merged = vi.spyOn(sourceModel, 'mergeFocusSourceReadings')
  // Count work on the actual Runtime-qualified keys, including the same SID in a different Runtime.
  const peers = new Set(initialOrder.map(sid => sourceModel.focusSourceKey(f.b.owner.runtimeId, sid)))
  const subject = sourceModel.focusSourceKey(f.d.owner.runtimeId, SID)
  expect(peers.size).toBe(count)
  const writes = vi.spyOn(Map.prototype, 'set')
  const reads = vi.spyOn(Map.prototype, 'get')
  let peerWrites = 0, peerReads = 0
  const latest = 'Following message 1'
  try {
    await act(async () => notify({ ...ref, kind: 'invalidated', sourceHostId: handle.sourceHostId, source: handle.scope.sources[0]! }))
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(cardWith(label).textContent).toContain(latest)
    })
    expect(filterAgentDirectory(directory(), label)).toMatchObject([{ runtimeId: f.d.owner.runtimeId, agentSessionId: SID, recap: latest }])
    peerWrites = writes.mock.calls.filter(([key]) => peers.has(key)).length
    peerReads = reads.mock.calls.filter(([key]) => peers.has(key)).length
    expect(reads.mock.calls.some(([key]) => key === subject)).toBe(true)
  } finally { reads.mockRestore(); writes.mockRestore() }
  expect(cardWith(label)).toBe(card)
  expect(before.contexts.find(row => row.id === card.dataset.sessionId)?.recap?.text).toContain(foreignRecap)
  expect(current().contexts.map(row => row.id)).toEqual(before.contexts.map(row => row.id))
  const costs = {
    peerWrites, peerReads,
    replaced: before.contexts.filter(row => row.id !== card.dataset.sessionId && !current().contexts.includes(row)).map(row => row.id),
    unrelatedKeys: keys.mock.calls.filter(([snapshot]) => snapshot.reference.spaceId !== f.reference.spaceId).length,
    unrelatedTimers: deadlines.mock.calls.filter(([session]) => session.control.run.runId !== f.session.run.runId).length,
    publishedSpaces: [...new Set(merged.mock.calls.flatMap(([, , batch]) => [...batch.keys()].map(snapshot => snapshot.reference.spaceId)))]
  }
  expect(costs).toEqual({ peerWrites: 0, peerReads: 0, replaced: [], unrelatedKeys: 0, unrelatedTimers: 0, publishedSpaces: [f.reference.spaceId] })
  expect(current().readers === before.readers).toBe(true)
  expect(current().identities).toBe(before.identities)
  expect(current().aliases).toBe(before.aliases)
  expect(independent().map(entry => entry.agentSessionId)).toEqual(initialOrder)
  await query(latest)
  expect(cards().map(node => node.dataset.sessionId)).toEqual([card.dataset.sessionId])
  await query(foreignRecap)
  expect(cards()).toHaveLength(0)
  const last = independent().at(-1)!
  const access = current().contexts.find(row => row.id === last.presentationSessionId)!.access!
  const renamed = '000 Renamed original task'
  await act(async () => { expect((await access.rename!.save(renamed, access.nameRevision!)).applied).toBe(true) })
  expect(independent().map(entry => entry.agentSessionId)).toEqual([last.agentSessionId, ...initialOrder.slice(0, -1)])
  await query(renamed)
  expect(cards().map(node => node.dataset.sessionId)).toEqual([last.presentationSessionId])
  // A later urgent receipt cannot drop the preceding update for another member.
  const { startTransition } = await import('react')
  const members = activeAgentMembers(f, f.b.owner.runtimeId)
  expect(members).toHaveLength(count)
  const issue = (index: number) => 'Member unavailable ' + index
  const notifyMember = (index: number) => members[index]!.receive({ type: 'observation-error', error: { code: 'BUSY', message: issue(index) } })
  await act(async () => {
    startTransition(() => notifyMember(0))
    await Promise.resolve()
    const batch = vi.spyOn(Map.prototype, 'set')
    try {
      for (let i = 1; i < members.length; i++) notifyMember(i)
      // Synchronous receipts may carry the earlier batch forward once.
      expect(batch.mock.calls.filter(([key]) => peers.has(key)).length).toBeLessThanOrEqual(count)
    } finally { batch.mockRestore() }
  })
  for (const [index, { target }] of members.entries()) {
    const row = current().contexts.find(row => row.access?.identity.runtimeId === f.b.owner.runtimeId && row.access.identity.agentSessionId === target.agentSessionId)
    expect(row?.access?.issue).toContain(issue(index))
  }
  await query('')
  expect(cards()).toHaveLength(count + 1)
  expect(cardWith(label).dataset.sessionId).toBe(card.dataset.sessionId)
}, 30000)

it.each([4, 40])('keeps an unfiltered visible recap independent of %i offscreen project positions', async count => {
  const f = await fixture({ foreign: true, sourceOnly: true })
  const watches = vi.spyOn(f.d.core, 'observeConversation')
  const label = '真正远端的独立任务'
  await f.settle(1)
  await vi.waitFor(() => expect(cardWith(label).textContent).toContain(foreignRecap))
  const first = cardWith(label), rows = first.closest<HTMLElement>('.focus-project-lanes__rows')!
  // Keep exactly this original Session in the scrollport as other projects arrive.
  const offscreen = (target: Element) => target.hasAttribute('data-focus-card-body')
    && target.getAttribute('data-focus-presentation-session') !== first.dataset.sessionId
  Object.defineProperties(rows, { clientWidth: { value: 800 }, clientHeight: { value: 500 } })
  const observe = window.IntersectionObserver.prototype.observe
  vi.spyOn(window.IntersectionObserver.prototype, 'observe').mockImplementation(function (this: IntersectionObserver, target) {
    if (!offscreen(target)) observe.call(this, target)
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, offscreen(this) ? 5000 : 0, 800, 500)
  })
  const topics = vi.spyOn(await import('../src/renderer/src/lib/scratch-topic-snapshots'), 'scratchTopicsForWorkspace')
  const origins = vi.spyOn(await import('../src/renderer/src/lib/focus-lane-origin'), 'focusLaneOrigins')
  await mountIndependentFocusSources(f, count)
  const card = cardWith(label), before = sourceProjectionObservation.value!
  expect(card.textContent).toContain(foreignRecap)
  const projects = new Set(before.contexts.filter(row => row.access?.identity.runtimeId === f.b.owner.runtimeId).map(row => row.workspaceId))
  const resolved = () => topics.mock.calls.flatMap(([, workspace]) => workspace && projects.has(workspace.id) ? [workspace.id] : [])
  expect(projects.size).toBe(count)
  expect(new Set(resolved())).toEqual(projects)
  expect(origins).toHaveBeenCalled()
  const slots = () => cards().map(node => node.dataset.sessionId)
  const initial = slots()
  expect(initial).toHaveLength(count + 1)
  expect(rows.querySelectorAll('[data-focus-card-body="pending"]')).toHaveLength(count)
  const [ref, notify] = watches.mock.calls[0]!, handle = await watches.mock.results[0]!.value
  expect(handle.closed.aborted).toBe(false)
  await appendFollowingMessages(f, 2)
  rows.scrollTop = 17
  await act(async () => card.focus())
  const selection = window.getSelection()!
  selection.selectAllChildren(card.querySelector('strong')!)
  expect(selection.toString()).toContain(label)
  const iterations = vi.spyOn(before.identities, Symbol.iterator)
  topics.mockClear()
  origins.mockClear()
  await act(async () => notify({ ...ref, kind: 'invalidated', sourceHostId: handle.sourceHostId, source: handle.scope.sources[0]! }))
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(cardWith(label).textContent).toContain('Following message 1')
  })
  expect(sourceProjectionObservation.value!.identities).toBe(before.identities)
  expect(cardWith(label)).toBe(card)
  expect(document.activeElement).toBe(card)
  expect(selection.toString()).toContain(label)
  expect(rows.scrollTop).toBe(17)
  expect(slots()).toEqual(initial)
  expect(rows.querySelectorAll('[data-focus-card-body="pending"]')).toHaveLength(count)
  expect({ joins: iterations.mock.calls.length, peerProjects: resolved().length, origins: origins.mock.calls.length })
    .toEqual({ joins: 0, peerProjects: 0, origins: 0 })
  // The same member can lose and regain its authoritative task status. Its
  // position stays fixed while the original project priority must follow it.
  const priority = await observeProjectPriority()
  const member = () => sourceProjectionObservation.value!.contexts.find(row => row.id === card.dataset.sessionId)!
  const session = member().access!.session!
  const lastActivity = member().lastActivityAt
  expect(lastActivity).toEqual(expect.any(Number))
  const { receive } = activeAgentMembers(f, f.d.owner.runtimeId)[0]!
  expect(card.dataset.bucket).toBe('working')
  await act(async () => receive({ type: 'observation-error', error: { code: 'BUSY', message: 'Original status unavailable' } }))
  expect(cardWith(label).dataset.bucket).toBe('idle')
  // The independent Space member still confirms recent activity. Losing
  // the live status cannot erase that fact or authorize the old Run.
  expect(member().access?.session).toBeUndefined()
  expect(member().lastActivityAt).toBe(lastActivity)
  expect(priority(card)).toBe(2)
  await act(async () => receive({ type: 'session', session }))
  expect(cardWith(label).dataset.bucket).toBe('working')
  expect(priority(card)).toBe(1)
  expect(cardWith(label).textContent).toContain('Following message 1')
}, 30000)
