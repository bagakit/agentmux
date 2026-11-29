import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import type { AppConfig, SessionSnapshot } from '../src/shared/contracts'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { folderSpaceIconTarget, topicSpaceIconTarget, spaceObjectIdentityKey } from '../src/renderer/src/lib/space-object-appearance'
import { projectWorkspaces } from '../src/renderer/src/lib/workspace-projects'
import { desktopWorkbenchFromSpatial } from '../src/renderer/src/lib/desktop-spatial-state'
import { DEFAULT_MOTE_FACE } from '../src/shared/mote-avatars'
import { configOwnerFixture, deferred } from './helpers/config-owner-fixture'
import { historySourcesReader, providerCatalogReader } from './helpers/startup-observation-api-fixture'

const storageName = 'agentmux-workbench-v1'
const workspace = { id: 'folder', hostId: 'local', path: _hygiene_fixturePath("work/project"), repoPath: _hygiene_fixturePath("work/project"), name: 'Project', kind: 'folder' as const }
const scratch = { id: '__scratch__', hostId: 'local', path: _hygiene_fixturePath("topics"), name: 'Topics', kind: 'folder' as const }
const config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Local' }], executors: {},
  workspaces: [workspace, scratch], appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
const session: SessionSnapshot = { id: 'active', kind: 'agent', providerId: 'codex', executorId: 'probe', hostId: 'local',
  workspacePath: workspace.path, label: 'Live Agent', createdAt: 1, updatedAt: 1, agentSessionUpdatedAt: 1, processState: 'running',
  status: { state: 'working', source: 'native-hook', observedAt: 1 }, latestOutputBytes: 0,
  capabilities: { terminal: true, timeline: 'complete-events', permission: 'respond', providerResume: true, replyCorrelation: 'none' },
  control: { kind: 'agent', hostId: 'local', agentSessionId: 'active', run: { runId: 'run' } } }
const topic = { id: 'view:notes', directoryPath: 'topic--view--notes', title: 'Notes', collaborators: [], summary: '', topicPath: 'topic--view--notes/topic.md' }
const folder = folderSpaceIconTarget({ hostId: workspace.hostId, repoPath: workspace.path, name: workspace.name })
const topicTarget = topicSpaceIconTarget(scratch, topic)
const moteTarget = topicSpaceIconTarget(scratch, { ...topic, id: 'view:assistant', directoryPath: 'topic--view--assistant', title: 'Researcher',
  soul: { path: 'topic--view--assistant/SOUL.md', content: 'Research', version: 'one' } })
let store: typeof import('../src/renderer/src/store').useAppStore
let prepareRendererUpdate: typeof import('../src/renderer/src/store').prepareRendererUpdate
let api: typeof import('../src/renderer/src/lib/api').api
let backing: Map<string, string>
let dispose: (() => void) | undefined

beforeEach(async () => {
  vi.resetModules()
  const values = new Map<string, string>()
  backing = values
  const storage = { getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => values.set(name, value), removeItem: (name: string) => values.delete(name) }
  vi.stubGlobal('window', { localStorage: storage, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  const renderer = await import('../src/renderer/src/store')
  store = renderer.useAppStore
  prepareRendererUpdate = renderer.prepareRendererUpdate
  api = (await import('../src/renderer/src/lib/api')).api
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
  vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader())
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [session], timelines: {}, recoveryCandidates: [] })
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue()
})
afterEach(() => { dispose?.(); dispose = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function initialize() { dispose = await store.getState().initialize(); expect(store.getState().loading).toBe(false) }
async function attachConfig(appearance: AppConfig['appearance'] = { ...config.appearance, spaceObjectIcons: {} }) {
  const fixture = await configOwnerFixture({ ...config, appearance })
  vi.spyOn(api.config, 'get').mockImplementation(async () => fixture.owner.current)
  vi.spyOn(api.config, 'save').mockImplementation((after, before) => fixture.owner.edit(before, after))
  return fixture
}
function saved() {
  const raw = backing.get(storageName)
  expect(raw).toBeTypeOf('string')
  return JSON.parse(raw!) as { state: { spaceObjectIcons?: unknown; pinnedItems: Record<string, string[]>; restoredWorkbench?: unknown } }
}

it('uses one durable directory identity across rename, classification and Project worktrees with host/root isolation', () => {
  expect(topicSpaceIconTarget(scratch, { ...topic, title: 'Renamed' }).key).toBe(topicTarget.key)
  expect(topicSpaceIconTarget(scratch, { ...topic, directoryPath: `${scratch.path}/${topic.directoryPath}` }).key).toBe(topicTarget.key)
  expect(topicSpaceIconTarget(scratch, { ...topic, soul: { path: 'SOUL.md', content: 'Mote', version: '1' } }).key).toBe(topicTarget.key)
  expect(topicSpaceIconTarget({ ...scratch, path: _hygiene_fixturePath("other-topics") }, topic).key).not.toBe(topicTarget.key)
  expect(topicSpaceIconTarget({ ...scratch, hostId: 'remote' }, topic).key).not.toBe(topicTarget.key)
  expect(spaceObjectIdentityKey('remote', workspace.path)).not.toBe(folder.key)
  const projects = projectWorkspaces([workspace, { ...workspace, id: 'tree', kind: 'worktree', path: _hygiene_fixturePath("trees/feature"), branch: 'feature' }])
  expect(projects).toHaveLength(1)
  expect(folderSpaceIconTarget(projects[0]!).key).toBe(folder.key)
})

it('saves three choices through the original configuration and restores the original workface', async () => {
  const fixture = await attachConfig()
  await initialize()
  const tab = createWorkbenchTab('original-tab', { regionId: 'original-region', kind: 'agent', phase: 'attached', workspaceId: workspace.id, sessionId: session.id })
  store.setState({ tabs: { [tab.id]: tab }, layouts: { [workspace.id]: createWorkspaceLayout('original-group', [tab.id]) } })
  store.getState().togglePinnedItem(folder.key, 'feature')
  await store.getState().setSpaceObjectIcon(folder.key, 'code')
  await store.getState().setSpaceObjectIcon(topicTarget.key, 'book')
  const face = { ...DEFAULT_MOTE_FACE, nose: 'bridge' as const, marking: 'freckles' as const, accessory: 'glasses' as const }
  await store.getState().setSpaceObjectIcon(moteTarget.key, face)
  const expected = { [folder.key]: 'code', [topicTarget.key]: 'book', [moteTarget.key]: face }
  expect((await fixture.disk()).appearance.spaceObjectIcons, 'confirmed avatar choices must reach the original configuration').toEqual(expected)
  await prepareRendererUpdate()
  expect(saved().state.spaceObjectIcons).toBeUndefined()
  expect(saved().state.pinnedItems).toEqual({ [folder.key]: ['feature'] })
  expect(saved().state.restoredWorkbench).toBeUndefined()
  expect(Object.keys(desktopWorkbenchFromSpatial((await api.spatial.read())!.graph).tabs)).toEqual(['original-tab'])
  dispose?.(); dispose = undefined
  store.setState({ spaceObjectIcons: {} })
  await store.persist.rehydrate()
  await initialize()
  expect(store.getState().spaceObjectIcons).toEqual(expected)
  expect(store.getState().pinnedItems).toEqual({ [folder.key]: ['feature'] })
  expect(store.getState().tabs[tab.id]).toMatchObject(tab)
  expect(store.getState().sessions).toContainEqual(expect.objectContaining({ id: session.id, control: session.control }))
  await store.getState().setSpaceObjectIcon(topicTarget.key, null)
  expect((await fixture.disk()).appearance.spaceObjectIcons).toEqual({ [folder.key]: 'code', [moteTarget.key]: face })
})

it('restores each metadata record independently and retains the original work surface', async () => {
  const fixture = await attachConfig(config.appearance)
  const tab = createWorkbenchTab('retained', { regionId: 'retained-region', kind: 'agent', phase: 'attached', workspaceId: workspace.id, sessionId: session.id })
  const records = { [folder.key]: 'code', [topicTarget.key]: 'unrecognized', [moteTarget.key]: 'brain', broken: 'book' }
  backing.set(storageName, JSON.stringify({ version: 1, state: {
    spaceObjectIcons: records,
    pinnedItems: { [folder.key]: ['main'] }, restoredWorkbench: { tabs: { [tab.id]: tab }, layouts: { [workspace.id]: createWorkspaceLayout('retained-group', [tab.id]) } }
  } }))
  await initialize()
  await vi.waitFor(() => expect(store.getState().config?.appearance.spaceObjectIcons).toEqual(records))
  expect((await fixture.disk()).appearance.spaceObjectIcons).toEqual(records)
  expect(store.getState().spaceObjectIcons).toEqual({ [folder.key]: 'code', [moteTarget.key]: 'brain' })
  expect(store.getState().pinnedItems).toEqual({ [folder.key]: ['main'] })
  expect(Object.keys(store.getState().tabs)).toEqual(['retained'])
})

it('keeps pins, layout and unsent input while an earlier configuration receipt is delayed', async () => {
  const fixture = await attachConfig()
  backing.set(storageName, JSON.stringify({ version: 1, state: { pinnedItems: { [folder.key]: ['docs'] } } }))
  await initialize()
  expect(store.getState().pinnedItems).toEqual({ [folder.key]: ['docs'] })
  const committed = deferred<void>()
  const release = deferred<void>()
  vi.mocked(api.config.save).mockImplementationOnce(async (after, before) => {
    const receipt = await fixture.owner.edit(before, after)
    committed.resolve()
    await release.promise
    return receipt
  })
  const draft = 'Unsent input'
  const edited = draft + ' during save'
  store.getState().setAgentComposerDraft(session.id, draft)
  const first = store.getState().setSpaceObjectIcon(folder.key, 'code')
  const layout = createWorkspaceLayout('another-group')
  try {
    await Promise.race([committed.promise, first])
    expect(store.getState().spaceObjectIcons).toEqual({})
    expect(store.getState().agentComposerDrafts[session.id]).toBe(draft)
    store.getState().setAgentComposerDraft(session.id, edited)
    store.getState().togglePinnedItem(folder.key, 'main')
    store.setState({ layouts: { ...store.getState().layouts, [workspace.id]: layout } })
    await store.getState().setSpaceObjectIcon(topicTarget.key, 'book')
    await prepareRendererUpdate()
  } finally {
    release.resolve()
    await first
  }
  expect(store.getState().agentComposerDrafts[session.id]).toBe(edited)
  expect(saved().state).toMatchObject({ agentComposerDrafts: { [session.id]: edited } })
  expect(saved().state.pinnedItems).toEqual({ [folder.key]: ['docs', 'main'] })
  expect(saved().state.restoredWorkbench).toBeUndefined()
  expect(desktopWorkbenchFromSpatial((await api.spatial.read())!.graph).layouts[workspace.id]).toEqual(layout)
  expect(store.getState().spaceObjectIcons).toEqual({ [folder.key]: 'code', [topicTarget.key]: 'book' })
  expect((await fixture.disk()).appearance.spaceObjectIcons).toEqual(store.getState().spaceObjectIcons)
})

it('does not replace the avatar projection or ask its owner during unrelated Session events', async () => {
  const fixture = await attachConfig()
  await initialize()
  await store.getState().setSpaceObjectIcon(topicTarget.key, 'book')
  const durable = await fixture.bytes()
  const metadata = store.getState().spaceObjectIcons
  vi.mocked(api.config.get).mockClear()
  vi.mocked(api.config.save).mockClear()
  for (let index = 0; index < 100; index += 1) {
    store.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'agent-status', agentSessionId: session.id,
      state: 'working', evidence: { source: 'native-hook', observedAt: index + 2, run: { runId: 'run' } } } })
  }
  expect(store.getState().sessions[0]?.status.observedAt).toBe(101)
  expect(store.getState().spaceObjectIcons).toBe(metadata)
  expect(api.config.get).not.toHaveBeenCalled()
  expect(api.config.save).not.toHaveBeenCalled()
  expect(await fixture.bytes()).toBe(durable)
})
