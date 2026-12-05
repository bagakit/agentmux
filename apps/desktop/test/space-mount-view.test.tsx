// @vitest-environment happy-dom
import { act } from 'react'
import type { Editor } from '@tiptap/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { WorkspaceWorkbench } from '../src/renderer/src/components/WorkspaceWorkbench'
import { HostOriginalSpaces } from '../src/renderer/src/components/settings/HostOriginalSpaces'
import * as storeModule from '../src/renderer/src/store'
import { acceptsMountedSnapshot, initialMountedSpaceView, mountedRegionKey, mountedSpaceInput, mountedSpaceTarget } from '../src/renderer/src/lib/space-mount-view'
import { createWorkspaceLayout, setWorkbenchRegionSplitRatio } from '@agentmux/layout'
import { dispatchWorkbenchCommand } from '../src/renderer/src/lib/workbench-shortcuts'
import { restorePersistedWorkbench } from '../src/renderer/src/lib/workbench-persistence'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { spaceMountKey, type SpaceMountRecord } from '../src/shared/space-mount'
import { originalSourceLauncherExecution, originalSourceRegionProjectionId, originalSourceTabProjectionId, originalSourceWorkspaceId } from '../src/renderer/src/lib/original-space-navigation'
import { mountedAgentOpenInput, mountedAgentOpenKey, mountedOperationKey, type MountedAgentOpenInput } from '../src/renderer/src/lib/space-mount-launch'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { composerDOM } from './helpers/composer-dom-fixture'
import { spaceMountFixture } from './helpers/space-mount-fixture'

const dom = composerDOM(), cleanup: Array<() => unknown | Promise<unknown>> = []
beforeEach(() => { useLauncherState.setState({ sections: {}, drafts: {}, executors: {}, moteTopicId: null, persistenceIssue: null }) })
function SourceWorkbench({ mountKey, visible }: { mountKey: string; visible: boolean }) {
  const target = useAppStore(state => mountedSpaceTarget(state.mountedSpaceInputs, mountKey))
  return target ? <WorkspaceWorkbench workspaceId={originalSourceWorkspaceId(target)} visible={visible} /> : null
}
function observationState(inputs: unknown, target?: SpaceMountRecord) {
  return { config: null, activeWorkspaceId: target ? originalSourceWorkspaceId(target) : null, mountedSpaceInputs: inputs, mountedSpaceObservations: {},
    workbenchSpaceSelection: target ? { spaceId: target.reference.spaceId, zoneId: target.zoneId, workspaceId: originalSourceWorkspaceId(target), topicId: null, tabId: null, groupId: null, regionId: null } : null }
}
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
async function mountedFixture() {
  const fixture = await spaceMountFixture(cleanup), b = fixture.cores[1]!
  vi.spyOn(api.spaceMounts, 'call').mockImplementation(fixture.api.call)
  vi.spyOn(api.spaceMounts, 'watch').mockImplementation(fixture.api.watch)
  const resources = await api.spaceMounts.call('resources', { hostId: b.id }), project = resources.workspaces[0]!
  const registered = await api.spaceMounts.call('register', { hostId: b.id, registration: { runtimeId: resources.runtimeId,
    workspaceId: project.workspaceId, expectedResource: { hostId: project.hostId, workspacePath: project.path, projectRootPath: project.repoPath ?? project.path } } })
  const target: SpaceMountRecord = { hostId: b.id, reference: registered.reference, zoneId: registered.zoneId, workspaceId: registered.workspaceId }
  const tabId = 'same-tab', regionId = 'same-region'
  await fixture.api.call('apply', { hostId: target.hostId, reference: target.reference, edit: { reference: target.reference, expectedRevision: registered.revision, changes: {
    tabs: [{ tabId, zoneId: target.zoneId, workspaceId: target.workspaceId, name: 'Original B tab', regionIds: [regionId] }],
    regions: [{ regionId, tabId, kind: 'launcher', agentSessionId: null, runId: null, execution: { hostId: 'local', cwd: project.path, runtimeId: b.identity.runtimeId } }]
  } } })
  return { ...fixture, b, target, key: spaceMountKey(target.reference), tabId, regionId }
}

it('the original Window Store and view consume a registered B Space through real Main without importing its graph into A', async () => {
  const f = await mountedFixture(), before = useAppStore.getState(), tabs = before.tabs, layouts = before.layouts
  useAppStore.getState().mountSpace(f.target)
  await dom.render(<SourceWorkbench mountKey={f.key} visible />)
  await act(async () => { await vi.waitFor(() => expect(dom.container.textContent).toContain('Original B tab')) })
  expect(dom.container.textContent).toContain(f.b.identity.runtimeId)
  const originalRegion = dom.container.querySelector('[data-source-region]')!
  expect(originalRegion.getAttribute('data-source-region')).toBe(mountedRegionKey(f.target.reference, f.tabId, f.regionId))
  expect(originalRegion.querySelector('[aria-label="Original member workface"]')).toBeNull()
  expect(mountedTaskField().editor, 'The original Launcher remains editable without an attached Agent').toBeDefined()
  await setMountedTaskDraft('Keep B task without starting an Agent')
  const state = useAppStore.getState()
  expect(state.agentComposerDrafts[originalSourceRegionProjectionId(f.target, f.regionId)]).toBe('Keep B task without starting an Agent')
  expect(state.tabs[originalSourceTabProjectionId(f.target, f.tabId)]).toBeDefined()
  expect(state.layouts[originalSourceWorkspaceId(f.target)]).toBeDefined()
  for (const [id, tab] of Object.entries(tabs)) expect(state.tabs[id]).toBe(tab)
  for (const [id, layout] of Object.entries(layouts)) expect(state.layouts[id]).toBe(layout)
  expect(await f.cores[0]!.store.read()).toBeNull()
  expect((await f.b.store.read())!.graph.regions[0]!.execution?.runtimeId).toBe(f.b.identity.runtimeId)
  const frozenInputs = state.mountedSpaceInputs
  const snapshot = await f.api.call('snapshot', { hostId: f.target.hostId, reference: f.target.reference }), zone = snapshot.scope.zones[0]!
  await act(async () => {
    await f.api.call('apply', { hostId: f.target.hostId, reference: f.target.reference, edit: { reference: f.target.reference, expectedRevision: snapshot.revision,
      changes: { zones: [{ ...zone, branch: 'Original B updated' }] } } })
    await vi.waitFor(() => expect(useAppStore.getState().mountedSpaceObservations[f.key]?.snapshot?.revision).toBeGreaterThan(snapshot.revision))
  })
  expect(useAppStore.getState().mountedSpaceInputs).toBe(frozenInputs)
  for (const [id, tab] of Object.entries(tabs)) expect(useAppStore.getState().tabs[id]).toBe(tab)
})

it('source observations preserve ordinary private focus, ratios and drafts through membership additions', async () => {
  const f = await mountedFixture(), base = await f.api.call('snapshot', { hostId: f.target.hostId, reference: f.target.reference })
  const snapshot = { ...base, scope: { ...base.scope,
    tabs: base.scope.tabs.map(tab => ({ ...tab, regionIds: [...tab.regionIds, 'retained-region'] })),
    regions: [...base.scope.regions, { ...base.scope.regions[0]!, regionId: 'retained-region' }] } }
  useAppStore.getState().mountSpace(f.target)
  const view = initialMountedSpaceView(snapshot), original = view.tabLayouts[f.tabId]!
  view.tabLayouts[f.tabId] = setWorkbenchRegionSplitRatio(original, '', .32)
  useAppStore.getState().editSpaceMountView(f.key, view)
  const draftRegionId = originalSourceRegionProjectionId(f.target, f.regionId)
  useAppStore.setState(state => ({ agentComposerDrafts: { ...state.agentComposerDrafts, [draftRegionId]: 'Retain the original B draft' } }))
  useAppStore.getState().observeSpaceMount(f.target, { snapshot, reading: false })
  const workspaceId = originalSourceWorkspaceId(f.target), tabId = originalSourceTabProjectionId(f.target, f.tabId)
  expect(useAppStore.getState().tabs[tabId]?.layout.root).toMatchObject({ type: 'split', ratio: .32 })
  expect(mountedSpaceInput(useAppStore.getState().mountedSpaceInputs, f.key)!.view).toBeUndefined()
  const next = { ...snapshot, revision: snapshot.revision + 1, scope: { ...snapshot.scope,
    tabs: snapshot.scope.tabs.map(tab => ({ ...tab, regionIds: [...tab.regionIds, 'new-B-region'] })),
    regions: [...snapshot.scope.regions, { ...snapshot.scope.regions[0]!, regionId: 'new-B-region' }] } }
  useAppStore.getState().observeSpaceMount(f.target, { snapshot: next, reading: false })
  const current = useAppStore.getState()
  expect(current.tabs[tabId]?.layout.root).toMatchObject({ type: 'split', ratio: .32 })
  expect(current.tabs[tabId]?.regions[originalSourceRegionProjectionId(f.target, 'new-B-region')]).toBeDefined()
  expect(mountedSpaceInput(current.mountedSpaceInputs, f.key)!.view).toBeUndefined()
  expect(current.agentComposerDrafts[draftRegionId]).toBe('Retain the original B draft')
  expect(mountedSpaceInput(current.mountedSpaceInputs, f.key)!.drafts).toEqual({})
  const partialize = useAppStore.persist.getOptions().partialize!(current)
  expect(partialize.restoredWorkbench?.layouts[workspaceId]).toBeDefined()
  expect(partialize).not.toHaveProperty('selectedSpaceMount')
})

it('hidden Window readers cancel only their source lease and keep the private input and last confirmed source', async () => {
  const f = await mountedFixture()
  useAppStore.getState().mountSpace(f.target)
  await dom.render(<SourceWorkbench mountKey={f.key} visible />)
  await act(async () => { await vi.waitFor(() => expect(dom.container.textContent).toContain('Original B tab')) })
  const before = useAppStore.getState().mountedSpaceObservations[f.key]!.snapshot!, inputs = useAppStore.getState().mountedSpaceInputs
  await dom.render(<SourceWorkbench mountKey={f.key} visible={false} />)
  await vi.waitFor(() => expect(f.renderer.listenerCount('spaceMounts:event')).toBe(0))
  await f.api.call('apply', { hostId: f.target.hostId, reference: f.target.reference, edit: { reference: f.target.reference, expectedRevision: before.revision,
    changes: { zones: [{ ...before.scope.zones[0]!, branch: 'After hidden' }] } } })
  expect(useAppStore.getState().mountedSpaceObservations[f.key]!.snapshot).toBe(before)
  expect(useAppStore.getState().mountedSpaceInputs).toBe(inputs)
  expect(await f.cores[0]!.store.read()).toBeNull()
})

it('same raw IDs remain source qualified and malformed or other Runtime private input stays opaque', async () => {
  const f = await mountedFixture(), snapshot = await f.api.call('snapshot', { hostId: f.target.hostId, reference: f.target.reference })
  const other = { unknownFutureInput: ['retain', { exact: 'bytes' }] }, inputs = { [f.key]: { target: f.target, drafts: { [mountedRegionKey(f.target.reference, f.tabId, f.regionId)]: 'exact B input' } }, foreign: other }
  useAppStore.setState({ mountedSpaceInputs: inputs })
  expect((useAppStore.getState().mountedSpaceInputs as Record<string, unknown>).foreign).toBe(other)
  expect(acceptsMountedSnapshot(f.target, { ...snapshot, source: { ...snapshot.source, runtimeId: 'A-runtime' } })).toBe(false)
  expect(() => useAppStore.getState().observeSpaceMount(f.target, { snapshot: { ...snapshot, reference: { ...snapshot.reference, runtimeId: 'A-runtime' } }, reading: false })).toThrow('another original source')
  expect(mountedRegionKey(f.target.reference, f.tabId, f.regionId)).not.toBe(mountedRegionKey({ ...f.target.reference, runtimeId: 'A-runtime' }, f.tabId, f.regionId))
})

it('the actual Host entry freezes the answering Core project and registers B before opening its exact Space', async () => {
  const f = await spaceMountFixture(cleanup), b = f.cores[1]!, onClose = vi.fn(), localTabs = useAppStore.getState().tabs
  vi.spyOn(api.spaceMounts, 'call').mockImplementation(f.api.call)
  // Native user-document acknowledgement is the only additional leaf here; the process proof exercises its file owner.
  const checkpoint = vi.spyOn(storeModule, 'checkpointMountedSpaceInputs').mockImplementation(async () => {
    const values = Object.values(useAppStore.getState().mountedSpaceInputs as Record<string, unknown>)
    expect(values).toContainEqual(expect.objectContaining({ kind: 'folder-registration', submitted: true,
      registration: expect.objectContaining({ runtimeId: b.identity.runtimeId, workspaceId: b.workspace.id, expectedResource: { hostId: 'local', workspacePath: b.workspace.path, projectRootPath: b.workspace.path } }) }))
  })
  await dom.render(<HostOriginalSpaces host={{ id: b.id, kind: 'ssh', label: 'B original Core', hostname: 'private.invalid' }} active onClose={onClose} />)
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain(b.workspace.name) })
  const open = Array.from(dom.container.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === 'Open original Space')!
  await act(async () => { open.click(); await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce()) })
  expect(checkpoint).toHaveBeenCalledOnce()
  const graph = (await b.store.read())!.graph, key = spaceMountKey({ runtimeId: b.identity.runtimeId, spaceId: graph.spaces[0]!.spaceId })
  const target = { hostId: b.id, reference: { runtimeId: b.identity.runtimeId, spaceId: graph.spaces[0]!.spaceId }, workspaceId: b.workspace.id, zoneId: graph.zones[0]!.zoneId }
  expect(useAppStore.getState().activeWorkspaceId).toBe(originalSourceWorkspaceId(target))
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: graph.spaces[0]!.spaceId, zoneId: graph.zones[0]!.zoneId, workspaceId: originalSourceWorkspaceId(target) })
  expect(mountedSpaceInput(useAppStore.getState().mountedSpaceInputs, key)!.target).toEqual(target)
  for (const [id, tab] of Object.entries(localTabs)) expect(useAppStore.getState().tabs[id]).toBe(tab)
  expect(await f.cores[0]!.store.read()).toBeNull()
})

it('late registration confirmation saves its original reference without replacing later navigation', async () => {
  const f = await spaceMountFixture(cleanup), b = f.cores[1]!, close = vi.fn()
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve }), call = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (method, input, signal) => {
    const reply = await f.api.call(method, input, signal)
    if (method === 'register') await pending
    return reply
  })
  vi.spyOn(storeModule, 'checkpointMountedSpaceInputs').mockResolvedValue(undefined)
  const host = { id: b.id, kind: 'ssh' as const, label: 'Original B', hostname: 'private.invalid' }
  await dom.render(<HostOriginalSpaces host={host} active onClose={close} />)
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain(b.workspace.name) })
  const button = Array.from(dom.container.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent === 'Open original Space')!
  await act(async () => { button.click(); await vi.waitFor(() => expect(call.mock.calls.some(([method]) => method === 'register')).toBe(true)) })
  await dom.render(<HostOriginalSpaces host={host} active={false} onClose={close} />)
  const later = 'later-source-selection'
  useAppStore.setState({ activeWorkspaceId: later, workbenchSpaceSelection: null, mainSurface: 'agents' })
  await act(async () => { finish(); await pending; await vi.waitFor(async () => expect(await b.store.read()).not.toBeNull()) })
  await vi.waitFor(async () => { await act(async () => {}); expect(Object.values(useAppStore.getState().mountedSpaceInputs as Record<string, unknown>).some(value => Boolean(value && typeof value === 'object' && 'target' in value))).toBe(true) })
  expect(useAppStore.getState().activeWorkspaceId).toBe(later)
  expect(useAppStore.getState().mainSurface).toBe('agents')
  expect(close).not.toHaveBeenCalled()
  expect(await f.cores[0]!.store.read()).toBeNull()
})

it('an unknown original registration is inspected without replay and a current exact Space can be opened independently of the lost write receipt', async () => {
  const f = await spaceMountFixture(cleanup), b = f.cores[1]!, calls: string[] = []
  vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (method, input, signal) => {
    calls.push(method)
    const reply = await f.api.call(method, input, signal)
    if (method === 'register') throw new Error('Original response lost after source save')
    return reply
  })
  vi.spyOn(storeModule, 'checkpointMountedSpaceInputs').mockResolvedValue(undefined)
  await dom.render(<HostOriginalSpaces host={{ id: b.id, kind: 'ssh', label: 'Original B', hostname: 'private.invalid' }} active />)
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain(b.workspace.name) })
  const click = async (text: string) => { const button = Array.from(dom.container.querySelectorAll<HTMLButtonElement>('button')).find(item => item.textContent === text)!; expect(button).toBeTruthy(); await act(async () => button.click()) }
  await click('Open original Space')
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('Original response lost after source save') })
  const retained = Object.values(useAppStore.getState().mountedSpaceInputs as Record<string, unknown>).find(value => Boolean(value && typeof value === 'object' && 'registration' in value)) as { hostId: string; registration: import('@agentmux/core/space-folder').FolderSpaceRegistration }
  expect(await f.api.call('inspectRegistration', { hostId: retained.hostId, registration: retained.registration })).not.toBeNull()
  await click('Inspect original registration')
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('does not confirm the original write response') })
  await click('Open found original Space')
  expect(calls.filter(method => method === 'register')).toHaveLength(1)
  expect(calls).toContain('inspectRegistration')
  const graph = (await b.store.read())!.graph
  const foundTarget = { hostId: retained.hostId, reference: { runtimeId: retained.registration.runtimeId, spaceId: graph.spaces[0]!.spaceId }, workspaceId: retained.registration.workspaceId, zoneId: graph.zones[0]!.zoneId }
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: graph.spaces[0]!.spaceId, zoneId: graph.zones[0]!.zoneId, workspaceId: originalSourceWorkspaceId(foundTarget) })
  expect(Object.values(useAppStore.getState().mountedSpaceInputs as Record<string, unknown>)).toContainEqual(expect.objectContaining({ submitted: true, kind: 'folder-registration' }))
})

it('an unavailable source keeps its last confirmed ordinary positions and editable unsent Launcher input without inventing a Session', async () => {
  const f = await mountedFixture(), sessions = useAppStore.getState().sessions
  useAppStore.getState().mountSpace(f.target)
  await dom.render(<SourceWorkbench mountKey={f.key} visible />)
  await act(async () => { await vi.waitFor(() => expect(dom.container.textContent).toContain('Original B tab')) })
  await setMountedTaskDraft('Unsent B original draft')
  const held = mountedSpaceInput(useAppStore.getState().mountedSpaceInputs, f.key)!
  expect(held.view).toBeUndefined()
  const projectionRegionId = originalSourceRegionProjectionId(f.target, f.regionId)
  expect(useAppStore.getState().agentComposerDrafts[projectionRegionId]).toBe('Unsent B original draft')
  const confirmed = useAppStore.getState(), tabs = confirmed.tabs, layouts = confirmed.layouts
  await dom.render(null)
  vi.mocked(api.spaceMounts.watch).mockRejectedValue(new Error('Original source is unavailable'))
  useAppStore.setState({ mountedSpaceObservations: {} })
  await dom.render(<SourceWorkbench mountKey={f.key} visible />)
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('Original source is unavailable') })
  expect(dom.container.textContent).toContain('Original B tab')
  expect(mountedTaskDraft()).toBe('Unsent B original draft')
  expect(useAppStore.getState().tabs).toBe(tabs)
  expect(useAppStore.getState().layouts).toBe(layouts)
  expect(useAppStore.getState().agentComposerDrafts[projectionRegionId]).toBe('Unsent B original draft')
  expect(useAppStore.getState().sessions).toBe(sessions)
  expect(dom.container.querySelector('[data-original-source-space]')?.getAttribute('data-source-runtime')).toBe(f.b.identity.runtimeId)
  expect(dom.container.textContent).not.toContain('Original Agent')
})

it('source absence keeps the last confirmed ordinary members and private input, independently of the current missing observation', async () => {
  const f = await mountedFixture()
  useAppStore.getState().mountSpace(f.target)
  await dom.render(<SourceWorkbench mountKey={f.key} visible />)
  await act(async () => { await vi.waitFor(() => expect(dom.container.textContent).toContain('Original B tab')) })
  await setMountedTaskDraft('Retain this Launcher draft while B is absent')
  const confirmed = useAppStore.getState(), tabs = confirmed.tabs, layouts = confirmed.layouts, inputs = confirmed.mountedSpaceInputs
  const before = (await f.b.store.read())!, graph = structuredClone(before.graph)
  graph.spaces = []; graph.zones = []; graph.tabs = []; graph.regions = []; graph.bindings = []
  await act(async () => {
    await f.b.store.commit({ expectedRevision: before.revision, graph, allowEntityRemoval: true })
    await vi.waitFor(() => expect(useAppStore.getState().mountedSpaceObservations[f.key]?.snapshot?.scope.space).toBeNull())
  })
  expect(dom.container.textContent).toContain('Original B tab')
  expect(mountedTaskDraft()).toBe('Retain this Launcher draft while B is absent')
  const current = useAppStore.getState()
  expect(current.tabs).toBe(tabs)
  expect(current.layouts).toBe(layouts)
  expect(current.mountedSpaceInputs).toBe(inputs)
  expect(current.tabs[originalSourceTabProjectionId(f.target, f.tabId)]?.source).toMatchObject({ reference: f.target.reference, tabId: f.tabId })
  expect(current.mountedSpaceObservations[f.key]!.lastPresentSnapshot!.scope.regions[0]!.regionId).toBe(f.regionId)
})

it('the real Source plus opens independent drafts which survive a Desktop document writer restart', async () => {
  const f = await mountedFixture()
  useAppStore.getState().mountSpace(f.target)
  await dom.render(<SourceWorkbench mountKey={f.key} visible />)
  await vi.waitFor(() => expect(dom.container.textContent).toContain('Original B tab'))
  const create = async () => {
    const plus = dom.container.querySelector<HTMLButtonElement>('button.pane-action[aria-label="New Tab"]')
    expect(plus?.disabled).toBe(false)
    const before = useAppStore.getState().workbenchSpaceSelection
    await act(async () => plus!.click())
    const selected = useAppStore.getState().workbenchSpaceSelection!
    expect(selected.tabId).not.toBe(before?.tabId)
    expect(selected.regionId).not.toBe(before?.regionId)
    expect(selected.groupId).toBe(before?.groupId)
    return selected
  }
  const first = await create()
  await act(async () => useAppStore.getState().setAgentComposerDraft(first.regionId!, 'Saved first task'))
  const second = await create()
  await act(async () => useAppStore.getState().setAgentComposerDraft(second.regionId!, 'Independent second task'))
  const state = useAppStore.getState(), saved = useAppStore.persist.getOptions().partialize!(state)
  const { mkdtemp, rm } = await import('node:fs/promises'), { tmpdir } = await import('node:os')
  const { resolve, join } = await import('node:path'), { execFileSync } = await import('node:child_process')
  const dir = await mkdtemp(join(tmpdir(), 'amux-source-launchers-'))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  const loader = resolve('packages/core/scripts/helpers/core-source-loader.mjs')
  const worker = `
    import { WorkbenchUserStateStore } from './apps/desktop/src/main/workbench-user-state.ts'
    import { readFileSync } from 'node:fs'
    const store = new WorkbenchUserStateStore(process.argv[1])
    if (process.argv[2] === 'write') process.stdout.write((await store.write(readFileSync(0,'utf8'))).diskDurability)
    else process.stdout.write(await store.read())
    await store.flushDiagnostics()`
  const restart = (mode: string, input = '') => execFileSync(process.execPath, ['--import', loader, '--input-type=module', '--eval', worker,
    '--', join(dir, 'workbench-user-state.json'), mode], { input, encoding: 'utf8' })
  expect(restart('write', JSON.stringify({ version: 1, state: saved }))).toBe('confirmed')
  const recovered = JSON.parse(restart('read')).state
  const restored = restorePersistedWorkbench({ config: state.config!, sessions: [], persisted: recovered.restoredWorkbench, createTabGroupId: () => 'empty' })
  expect(restored.repairs).toEqual([])
  await act(async () => {
    useAppStore.setState({ tabs: restored.tabs, layouts: restored.layouts, mountedSpaceInputs: recovered.mountedSpaceInputs,
      agentComposerDrafts: recovered.agentComposerDrafts })
    useAppStore.getState().observeSpaceMount(f.target, { snapshot: state.mountedSpaceObservations[f.key]!.snapshot!, reading: false })
  })
  const reopened = useAppStore.getState()
  expect(reopened.layouts[second.workspaceId]!.groups.find(group => group.id === second.groupId)).toMatchObject({
    activeTabId: second.tabId, tabOrder: expect.arrayContaining([first.tabId, second.tabId]) })
  expect(reopened.agentComposerDrafts[first.regionId!]).toBe('Saved first task')
  expect(reopened.agentComposerDrafts[second.regionId!]).toBe('Independent second task')
  expect(originalSourceLauncherExecution(reopened, second.tabId!, second.regionId!)?.target).toEqual(f.target)
})

it('the actual window shortcut owner selects only the qualified ordinary Source view and never falls back to the parked A Launcher', async () => {
  const f = await mountedFixture(), snapshot = await f.api.call('snapshot', { hostId: f.target.hostId, reference: f.target.reference })
  const localTab = createWorkbenchTab('local-tab', { kind: 'launcher', regionId: 'local-region', workspaceId: 'workspace' })
  const layouts = { workspace: createWorkspaceLayout('local-group', ['local-tab']) }, tabs = { [localTab.id]: localTab }
  useAppStore.setState({ tabs, layouts, activeWorkspaceId: 'workspace' })
  useAppStore.getState().mountSpace(f.target)
  useAppStore.getState().observeSpaceMount(f.target, { snapshot, reading: false })
  const open = vi.spyOn(useAppStore.getState(), 'openLauncher'), openSource = vi.spyOn(useAppStore.getState(), 'openOriginalSpaceLauncher')
  const workspaceId = originalSourceWorkspaceId(f.target)
  expect(dispatchWorkbenchCommand({ kind: 'new-tab' }, useAppStore.getState())).toBe(true)
  expect(open).not.toHaveBeenCalled()
  expect(openSource).toHaveBeenCalledWith(workspaceId, expect.any(String))
  const first = useAppStore.getState().workbenchSpaceSelection!
  useAppStore.getState().setAgentComposerDraft(first.regionId!, 'Unsent before creating another tab')
  expect(dispatchWorkbenchCommand({ kind: 'new-tab' }, useAppStore.getState())).toBe(true)
  const second = useAppStore.getState().workbenchSpaceSelection!
  expect(second).toMatchObject({ workspaceId, groupId: first.groupId, sourceRuntimeId: f.target.reference.runtimeId })
  expect(second.tabId).not.toBe(first.tabId)
  expect(second.regionId).not.toBe(first.regionId)
  useAppStore.getState().observeSpaceMount(f.target, { snapshot, reading: false })
  const refreshed = useAppStore.getState()
  for (const slot of [first, second]) {
    expect(refreshed.layouts[workspaceId]!.groups[0]!.tabOrder).toContain(slot.tabId)
    expect(originalSourceLauncherExecution(refreshed, slot.tabId!, slot.regionId!)?.target).toEqual(f.target)
  }
  expect(refreshed.agentComposerDrafts[first.regionId!]).toBe('Unsent before creating another tab')
  expect(refreshed.agentComposerDrafts[second.regionId!]).toBeUndefined()
  expect(dispatchWorkbenchCommand({ kind: 'select-tab', ordinal: 1 }, useAppStore.getState())).toBe(true)
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ workspaceId,
    tabId: originalSourceTabProjectionId(f.target, f.tabId), regionId: originalSourceRegionProjectionId(f.target, f.regionId) })
  const current = useAppStore.getState()
  expect(current.tabs['local-tab']).toBe(localTab)
  expect(current.layouts.workspace).toBe(layouts.workspace)
  expect(current.tabs[originalSourceTabProjectionId(f.target, f.tabId)]?.source).toMatchObject({ reference: f.target.reference, tabId: f.tabId })
})

it('an unreadable private layout cannot take away a healthy original source read or overwrite that private input', async () => {
  const f = await mountedFixture(), malformed = { target: f.target, drafts: { retained: 'Original input' }, view: { originalBytes: ['do', 'not', 'rewrite'] } }
  useAppStore.setState({ mountedSpaceInputs: { [f.key]: malformed }, mountedSpaceObservations: {} })
  useAppStore.getState().openOriginalSpaceLocation({ target: f.target })
  await dom.render(<SourceWorkbench mountKey={f.key} visible />)
  await act(async () => { await vi.waitFor(() => expect(useAppStore.getState().mountedSpaceObservations[f.key]?.snapshot?.scope.regions[0]?.regionId).toBe(f.regionId)) })
  expect(dom.container.textContent).toContain('unreadable')
  expect(dom.container.textContent).toContain(f.b.identity.runtimeId)
  expect(dom.container.querySelector('textarea')).toBeNull()
  expect((useAppStore.getState().mountedSpaceInputs as Record<string, unknown>)[f.key]).toBe(malformed)
  expect(await f.cores[0]!.store.read()).toBeNull()
})

it('the real two-Core original Session metadata reaches the registered Main and Window without borrowing A same-SID state', async () => {
  const { createSpaceSessionsFixture } = await import('../../../packages/core/test/helpers/space-session-fixture')
  const { spaceMountTransport } = await import('./helpers/space-mount-fixture')
  const source = await createSpaceSessionsFixture(cleanup), sid = 'shared-member'
  await source.d.put(sid); await source.admit('D-in-B', 'runtime-d', sid, 'original-source-member-operation')
  const carrier = { forwardRpc: source.b.rpc.call.bind(source.b.rpc), subscribeRpc: source.b.rpc.subscribe.bind(source.b.rpc) }
  const f = spaceMountTransport(cleanup, [{ id: 'saved-b', carrier }])
  vi.spyOn(api.spaceMounts, 'watch').mockImplementation(f.api.watch)
  vi.spyOn(api.spaceMounts, 'sessions').mockImplementation(f.api.sessions)
  const snapshot = await f.api.call('snapshot', { hostId: 'saved-b', reference: source.reference }), zone = snapshot.scope.zones[0]!
  const target: SpaceMountRecord = { hostId: 'saved-b', reference: source.reference, zoneId: zone.zoneId, workspaceId: zone.workspaceId }
  const sessions = [{ ...useAppStore.getState().sessions[0]!, id: sid, label: 'A local same SID remains original' }]
  useAppStore.setState({ sessions }); useAppStore.getState().mountSpace(target)
  const key = spaceMountKey(target.reference)
  await dom.render(<SourceWorkbench mountKey={key} visible />)
  await act(async () => { await vi.waitFor(() => expect(dom.container.querySelector('.mounted-session-metadata span')?.textContent).toContain('codex')) })
  expect(dom.container.textContent).not.toContain('Original Session observed')
  expect(dom.container.textContent).not.toContain('this window owns only its reader and draft')
  expect(dom.container.querySelector('.mounted-session-metadata strong')).toBeNull()
  expect(dom.container.querySelector('.mounted-session-metadata summary')?.textContent).toBe('Session observation')
  expect(dom.container.querySelector('.mounted-session-metadata details')?.textContent).toContain('runtime-d-run-' + sid)
  const observed = () => Object.values(useAppStore.getState().mountedSpaceSessions[key]!.members).find(fact => fact.member.runtimeId === 'runtime-d')!
  expect(observed().state).toMatchObject({ status: 'observed', authority: { runtimeId: 'runtime-d' }, session: { agentSessionId: sid, updatedAt: 1 } })
  const inputs = useAppStore.getState().mountedSpaceInputs, partialize = useAppStore.persist.getOptions().partialize!, persisted = partialize(useAppStore.getState())
  await act(async () => { await source.d.put(sid, 2); await vi.waitFor(() => expect(observed().state).toMatchObject({ status: 'observed', session: { updatedAt: 2 } })) })
  expect(useAppStore.getState().sessions).toBe(sessions)
  expect(useAppStore.getState().mountedSpaceInputs).toBe(inputs)
  expect(partialize(useAppStore.getState())).toBe(persisted)
  await dom.render(<SourceWorkbench mountKey={key} visible={false} />)
  await vi.waitFor(() => expect(f.renderer.listenerCount('spaceMounts:sessionsEvent')).toBe(0))
  expect((await source.d.core.readAgentSession(sid))!.run.runId).toBe('runtime-d-run-' + sid)
})

it('a failed metadata reader cannot remove a healthy original business member or fall back to A Session state', async () => {
  const { createSpaceSessionsFixture } = await import('../../../packages/core/test/helpers/space-session-fixture')
  const { spaceMountTransport } = await import('./helpers/space-mount-fixture')
  const source = await createSpaceSessionsFixture(cleanup), sid = 'retained-original-member'
  await source.d.put(sid); await source.admit('D-in-B', 'runtime-d', sid, 'retained-original-member-operation')
  const f = spaceMountTransport(cleanup, [{ id: 'saved-b', carrier: { forwardRpc: source.b.rpc.call.bind(source.b.rpc), subscribeRpc: source.b.rpc.subscribe.bind(source.b.rpc) } }])
  vi.spyOn(api.spaceMounts, 'call').mockImplementation(f.api.call)
  vi.spyOn(api.spaceMounts, 'watch').mockImplementation(f.api.watch)
  vi.spyOn(api.spaceMounts, 'sessions').mockRejectedValue(new Error('Original scoped metadata source unavailable'))
  const snapshot = await f.api.call('snapshot', { hostId: 'saved-b', reference: source.reference }), zone = snapshot.scope.zones[0]!
  const target = { hostId: 'saved-b', reference: source.reference, zoneId: zone.zoneId, workspaceId: zone.workspaceId }, key = spaceMountKey(target.reference)
  const originalSessions = useAppStore.getState().sessions
  useAppStore.getState().mountSpace(target)
  await dom.render(<SourceWorkbench mountKey={key} visible />)
  await act(async () => { await vi.waitFor(() => expect(dom.container.querySelector('[data-source-region]')).not.toBeNull()) })
  expect(dom.container.textContent).toContain(sid)
  expect(dom.container.textContent).toContain('Original scoped metadata source unavailable')
  const stage = dom.container.querySelector<HTMLElement>('[data-source-region] .full-page-loading')!
  await vi.waitFor(() => expect(stage.dataset.loadingPhase).toBe('parked'))
  expect(stage.textContent).toContain('Agent creation unconfirmed')
  expect(stage.textContent).toContain('retained-original-member-operation')
  expect(stage.dataset.loadingPhase).toBe('parked')
  expect(stage.getAttribute('aria-busy')).toBe('false')
  expect(useAppStore.getState().sessions).toBe(originalSessions)
  expect((await source.d.core.readAgentSession(sid))!.run.runId).toBe('runtime-d-run-' + sid)
})

type SourceDraftElement = HTMLElement & { editor?: Editor }
function mountedTaskField(): SourceDraftElement {
  const field = dom.container.querySelector<SourceDraftElement>('[aria-label="Original Space task draft"]')
  expect(field).not.toBeNull()
  return field!
}
function mountedTaskDraft(): string {
  const field = mountedTaskField()
  if (field instanceof HTMLTextAreaElement) return field.value
  expect(field.editor, 'The ordinary Source Launcher must use its real rich editor').toBeDefined()
  return field.editor!.getText({ blockSeparator: '\n' })
}
async function setMountedTaskDraft(text: string) {
  const field = mountedTaskField()
  await act(async () => {
    if (field instanceof HTMLTextAreaElement) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
      return
    }
    expect(field.editor, 'The ordinary Source Launcher must use its real rich editor').toBeDefined()
    field.editor!.commands.setContent({ type: 'doc', content: text.split('\n').map(line => ({ type: 'paragraph', ...(line ? { content: [{ type: 'text', text: line }] } : {}) })) })
  })
}
async function chooseSourceExecutor(executorId: string, label: string) {
  const selector = `[data-executor-id="${executorId}"]`
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.querySelector(selector)?.textContent, dom.container.textContent ?? '').toContain(label) }, { timeout: 10000 })
  await act(async () => dom.container.querySelector<HTMLButtonElement>(selector)!.click())
}
function originalLaunchButton(): HTMLButtonElement {
  const button = dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')
  expect(button, 'The ordinary Source Launcher owns the Launch action').not.toBeNull()
  return button!
}

it.each(['unknown', 'check-failed'] as const)('mounted new work uses the original project and exact target inventory while optional Host choices are pending (%s)', async availability => {
  const f = await mountedFixture(), snapshot = await f.api.call('snapshot', { hostId: f.target.hostId, reference: f.target.reference })
  const sourceTabs = useAppStore.getState().tabs
  useAppStore.getState().mountSpace(f.target)
  const inventory = { routeHostId: 'local', runtimeId: f.b.identity.runtimeId, executors: [{ executorId: 'only-b', label: 'B original configuration', providerId: 'codex', command: '/original/B/codex', source: 'registered' as const, configRevision: 'B-revision', creationContract: { ordinaryLaunch: 1 }, availability, ...(availability === 'check-failed' ? { cause: { code: 'OBSERVATION_UNAVAILABLE', message: 'Original executable observation did not complete' } } : {}) }] }
  const calls: Array<{ method: string; input: unknown }> = []
  // Discovery and creation are external leaves in this focused UI test; the joined
  // Native proof uses the real original Host creator with this same fixed port.
  vi.mocked(api.spaceMounts.call).mockImplementation(async (method, input, signal) => {
    calls.push({ method, input })
    if (method === 'hostChoices') return await new Promise<never>(() => {})
    if (method === 'describe') return { contracts: { ordinaryLaunch: true, externalAssociation: true } } as never
    if (method === 'executors') return inventory as never
    if (method === 'open') { const original = input as import('../src/shared/space-mount').SpaceMountMethods['open']['input']; return { operationId: original.request.operationId, outcome: 'unknown', from: null, to: null, agent: null, resource: null, save: { layoutApplied: false, clientStateWritten: false, storageFlushRequested: false, diskDurability: 'unconfirmed', reason: null }, issues: [] } as never }
    return await f.api.call(method, input, signal)
  })
  vi.spyOn(storeModule, 'checkpointMountedSpaceInputs').mockImplementation(async () => {
    const input = Object.values(useAppStore.getState().mountedSpaceInputs as Record<string, unknown>).find(value => !!value && typeof value === 'object' && 'kind' in value && value.kind === 'agent-open')
    expect(input).toMatchObject({ submitted: true, target: f.target, request: { destination: { spaceId: f.target.reference.spaceId, zoneId: snapshot.scope.zones[0]!.zoneId, newTab: true }, focus: false } })
    expect(calls.some(call => call.method === 'open')).toBe(false)
  })
  await dom.render(<SourceWorkbench mountKey={f.key} visible />)
  await chooseSourceExecutor('only-b', 'B original configuration')
  await setMountedTaskDraft('Submit this exact private B task')
  const start = originalLaunchButton()
  expect(start.disabled).toBe(false)
  await act(async () => { start.click(); await vi.waitFor(() => expect(calls.filter(call => call.method === 'open')).toHaveLength(1)) })
  expect(calls.find(call => call.method === 'executors')?.input).toEqual({ hostId: f.target.hostId, expectedRuntimeId: f.target.reference.runtimeId, agentHostId: 'local' })
  expect(calls.find(call => call.method === 'open')?.input).toMatchObject({ hostId: f.target.hostId, reference: f.target.reference,
    request: { content: { executorId: 'only-b', agentTarget: { hostId: 'local', runtimeId: f.b.identity.runtimeId }, prompt: 'Submit this exact private B task' }, destination: { spaceId: f.target.reference.spaceId, zoneId: f.target.zoneId, newTab: true } } })
  const current = useAppStore.getState()
  for (const [id, tab] of Object.entries(sourceTabs)) expect(current.tabs[id]).toBe(tab)
  expect(current.tabs[originalSourceTabProjectionId(f.target, f.tabId)]?.source).toMatchObject({ reference: f.target.reference, tabId: f.tabId })
  expect(await f.cores[0]!.store.read()).toBeNull()
})

it('unknown mounted creation retains its original request and later draft; remount checks without replay', async () => {
  const f = await mountedFixture(), inventory = { routeHostId: 'local', runtimeId: f.b.identity.runtimeId, executors: [{ executorId: 'b-executor', label: 'Original executor', providerId: 'codex', command: '/B/codex', source: 'registered' as const, configRevision: 'v1', creationContract: { ordinaryLaunch: 1 }, availability: 'available' as const, executable: '/B/codex' }] }
  const opened: unknown[] = [], inspected: unknown[] = []
  vi.mocked(api.spaceMounts.call).mockImplementation(async (method, input, signal) => {
    if (method === 'describe') return { contracts: { ordinaryLaunch: true, externalAssociation: true } } as never
    if (method === 'executors') { const hostId = (input as import('../src/shared/space-mount').SpaceMountMethods['executors']['input']).agentHostId; return { ...inventory, routeHostId: hostId, runtimeId: hostId === 'local' ? f.b.identity.runtimeId : f.b.id + '-remote-runtime' } as never }
    if (method === 'open') { opened.push(input); throw Error('Original reply was not received') }
    if (method === 'inspect') { inspected.push(input); return await f.api.call('inspect', input as import('../src/shared/space-mount').SpaceMountMethods['inspect']['input'], signal) }
    return await f.api.call(method, input, signal)
  })
  vi.spyOn(storeModule, 'checkpointMountedSpaceInputs').mockResolvedValue(undefined)
  useAppStore.getState().mountSpace(f.target)
  await dom.render(<SourceWorkbench mountKey={f.key} visible />)
  await chooseSourceExecutor('b-executor', 'Original executor')
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[aria-label="Agent location"]')!.click())
  const arrangement = await vi.waitFor(() => { const value = document.querySelector<HTMLElement>('[data-source-arrangement]'); expect(value).not.toBeNull(); return value! })
  const chooser = arrangement.querySelector<HTMLButtonElement>('[aria-label="Agent runs on"]')!
  await vi.waitFor(() => expect(chooser.disabled).toBe(false))
  await act(async () => chooser.click())
  const remoteHost = JSON.stringify(['host', f.b.id + '-original-remote'])
  const device = await vi.waitFor(() => {
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"][aria-label="Agent runs on"] [role="option"]')).find(item => item.dataset.value === remoteHost)
    expect(option, 'The original project device inventory must offer its exact remote Agent').toBeDefined(); return option!
  })
  await act(async () => device.click())
  await act(async () => Array.from(arrangement.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === 'Apply')!.click())
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.querySelector('[aria-label="Agent location"]')?.textContent, document.body.textContent ?? '').toContain(f.b.id + '-original-remote') })
  await chooseSourceExecutor('b-executor', 'Original executor')
  await setMountedTaskDraft('Original frozen task')
  const start = originalLaunchButton()
  await act(async () => { start.click(); await vi.waitFor(() => expect(dom.container.textContent).toContain('Launch not confirmed')) })
  expect(dom.container.textContent).toContain('Original reply was not received')
  await setMountedTaskDraft('Later unsent task must stay')
  const original = (opened[0] as import('../src/shared/space-mount').SpaceMountMethods['open']['input']).request
  await dom.render(<SourceWorkbench mountKey={f.key} visible={false} />)
  await dom.render(<SourceWorkbench mountKey={f.key} visible />)
  expect(dom.container.textContent).toContain('Launch not confirmed')
  expect(dom.container.textContent).toContain('Original reply was not received')
  const inspect = Array.from(dom.container.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === 'Check original status')!
  await act(async () => { inspect.click(); await vi.waitFor(() => expect(inspected).toHaveLength(1)) })
  expect(inspected[0]).toEqual({ hostId: f.target.hostId, reference: f.target.reference, requestId: original.operationId })
  expect(opened).toHaveLength(1)
  expect(original.content).toMatchObject({ prompt: 'Original frozen task', agentTarget: { hostId: f.b.id + '-original-remote', runtimeId: f.b.id + '-remote-runtime' } })
  expect(mountedTaskDraft()).toBe('Later unsent task must stay')
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: f.target.reference.spaceId, zoneId: f.target.zoneId, workspaceId: originalSourceWorkspaceId(f.target) })
})

it('an empty original Folder can prepare new work privately without manufacturing a source Tab or Region', async () => {
  const f = await spaceMountFixture(cleanup), b = f.cores[1]!
  vi.spyOn(api.spaceMounts, 'watch').mockImplementation(f.api.watch)
  vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (method, input, signal) => {
    if (method === 'executors') return { routeHostId: 'local', runtimeId: b.identity.runtimeId, executors: [] } as never
    return await f.api.call(method, input, signal)
  })
  const resources = await f.api.call('resources', { hostId: b.id }), project = resources.workspaces[0]!
  const receipt = await f.api.call('register', { hostId: b.id, registration: { runtimeId: b.identity.runtimeId, workspaceId: project.workspaceId, expectedResource: { hostId: project.hostId, workspacePath: project.path, projectRootPath: project.repoPath ?? project.path } } })
  const target = { hostId: b.id, reference: receipt.reference, zoneId: receipt.zoneId, workspaceId: receipt.workspaceId }, key = spaceMountKey(target.reference), before = (await b.store.read())!
  useAppStore.getState().mountSpace(target)
  await dom.render(<SourceWorkbench mountKey={key} visible />)
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('No original member is selected') })
  const action = Array.from(dom.container.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === 'New work')!
  await act(async () => action.click())
  const field = mountedTaskField()
  expect(field.editor, 'New work opens the ordinary rich Source editor').toBeDefined()
  await setMountedTaskDraft('Unsent private task on the original empty project')
  expect(useAppStore.persist.getOptions().partialize!(useAppStore.getState()).mountedSpaceInputs).toBe(useAppStore.getState().mountedSpaceInputs)
  expect((await b.store.read())!.graph).toEqual(before.graph)
  expect((await b.store.read())!.graph.tabs).toHaveLength(0)
  expect((await b.store.read())!.graph.regions).toHaveLength(0)
  await act(async () => action.click())
  await act(async () => action.click())
  expect(mountedTaskDraft()).toBe('Unsent private task on the original empty project')
  expect(await f.cores[0]!.store.read()).toBeNull()
})

it('a failed native checkpoint retains the exact unsent mounted task and only a later explicit click sends that original request', async () => {
  const f = await mountedFixture(), opened: unknown[] = []
  vi.mocked(api.spaceMounts.call).mockImplementation(async (method, input, signal) => {
    if (method === 'describe') return { contracts: { ordinaryLaunch: true, externalAssociation: true } } as never
    if (method === 'executors') return { routeHostId: 'local', runtimeId: f.b.identity.runtimeId, executors: [{ executorId: 'exact', label: 'Exact source executor', providerId: 'codex', command: '/B/codex', source: 'registered', configRevision: 'v1', creationContract: { ordinaryLaunch: 1 }, availability: 'available', executable: '/B/codex' }] } as never
    if (method === 'open') { opened.push(input); const original = input as import('../src/shared/space-mount').SpaceMountMethods['open']['input']; return { operationId: original.request.operationId, outcome: 'unknown', issues: [] } as never }
    return await f.api.call(method, input, signal)
  })
  const checkpoint = vi.spyOn(storeModule, 'checkpointMountedSpaceInputs').mockRejectedValue(Error('Private user-document writer unavailable'))
  useAppStore.getState().mountSpace(f.target)
  await dom.render(<SourceWorkbench mountKey={f.key} visible />)
  await chooseSourceExecutor('exact', 'Exact source executor')
  await setMountedTaskDraft('Keep this task and original operation')
  const start = originalLaunchButton()
  await act(async () => start.click())
  expect(opened).toHaveLength(0)
  expect(dom.container.querySelector('.source-launch-feedback__status')?.textContent).toContain('Original task not sent')
  const saved = Object.values(useAppStore.getState().mountedSpaceInputs as Record<string, unknown>).find(value => !!value && typeof value === 'object' && 'kind' in value && value.kind === 'agent-open') as import('../src/renderer/src/lib/space-mount-launch').MountedAgentOpenInput
  expect(saved.submitted).toBe(false)
  await dom.render(<SourceWorkbench mountKey={f.key} visible={false} />)
  await dom.render(<SourceWorkbench mountKey={f.key} visible />)
  expect(opened).toHaveLength(0)
  checkpoint.mockResolvedValue(undefined)
  const send = Array.from(dom.container.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === 'Send original task')!
  await act(async () => send.click())
  expect(opened).toEqual([{ hostId: f.target.hostId, reference: f.target.reference, request: saved.request }])
  expect(mountedTaskDraft()).toBe('Keep this task and original operation')
  const current = mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, mountedOperationKey(f.target, saved.request.operationId))
  expect(current).toMatchObject({ submitted: true, receipt: { operationId: saved.request.operationId, outcome: 'unknown' } })
  const status = dom.container.querySelector('[aria-label="Original launch status"]')!
  expect(status.querySelector('.source-launch-feedback__status')!.textContent).toContain('Launch not confirmed')
  expect(status.querySelector('details')!.textContent).toContain('Private user-document writer unavailable')
  const prior = useAppStore.getState()
  const escape = Array.from(status.querySelectorAll('button')).find(button => button.textContent === 'New tab')
  expect(escape).toBeDefined()
  await act(async () => escape!.click())
  const after = useAppStore.getState()
  expect(after.workbenchSpaceSelection?.tabId).not.toBe(prior.workbenchSpaceSelection?.tabId)
  expect(after.workbenchSpaceSelection?.workspaceId).toEqual(originalSourceWorkspaceId(f.target))
  expect(after.mountedSpaceInputs).toBe(prior.mountedSpaceInputs)
  expect(after.agentComposerDrafts[originalSourceRegionProjectionId(f.target, f.regionId)]).toBe('Keep this task and original operation')
  expect(opened).toHaveLength(1)
})

it('a foreign original project defaults to its own B-realm Agent device instead of the source Core or A local', async () => {
  const f = await spaceMountFixture(cleanup), b = f.cores[1]!, { writeFile } = await import('node:fs/promises')
  const project = { id: 'original-c-project', hostId: 'C-in-B', name: 'C original project', path: '/original/C/project' }
  await writeFile(b.configurationPath, JSON.stringify({ workspaces: [project], hosts: [{ id: 'local', kind: 'local', label: 'B original Node' }, { id: 'C-in-B', kind: 'ssh', label: 'C project device', hostname: 'private-c.invalid', runtimeId: 'original-C-runtime' }] }))
  const registered = await f.api.call('register', { hostId: b.id, registration: { runtimeId: b.identity.runtimeId, workspaceId: project.id, expectedResource: { hostId: project.hostId, workspacePath: project.path, projectRootPath: project.path } } })
  const target = { hostId: b.id, reference: registered.reference, zoneId: registered.zoneId, workspaceId: registered.workspaceId }, key = spaceMountKey(target.reference), requested: string[] = []
  vi.spyOn(api.spaceMounts, 'watch').mockImplementation(f.api.watch)
  vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (method, input, signal) => {
    if (method === 'executors') { const hostId = (input as import('../src/shared/space-mount').SpaceMountMethods['executors']['input']).agentHostId; requested.push(hostId); return { routeHostId: hostId, runtimeId: 'original-C-runtime', executors: [] } as never }
    return await f.api.call(method, input, signal)
  })
  useAppStore.getState().mountSpace(target)
  await dom.render(<SourceWorkbench mountKey={key} visible />)
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('No original member is selected') })
  await act(async () => Array.from(dom.container.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === 'New work')!.click())
  await vi.waitFor(async () => { await act(async () => {}); expect(requested).toEqual(['C-in-B']) })
  expect(dom.container.querySelector('[aria-label="Agent location"]')?.textContent).toContain('C-in-B')
  expect(dom.container.textContent).toContain('C original project')
  expect(dom.container.textContent).toContain(project.path)
  expect(await f.cores[0]!.store.read()).toBeNull()
})

it('the real inspect.client and strict observation schema report the original Source display and selection without private text or a second graph identity', async () => {
  const f = await mountedFixture(), { desktopWorkbenchObservationSchema } = await import('../src/shared/client-observation')
  useAppStore.getState().mountSpace(f.target)
  await dom.render(<SourceWorkbench mountKey={f.key} visible />)
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.textContent).toContain('Original B tab') })
  await setMountedTaskDraft('PRIVATE_TEXT_MUST_NOT_ENTER_THE_DISPLAY_OBSERVATION')
  const root = dom.container.querySelector<HTMLElement>('[data-original-source-space]')!, field = mountedTaskField()
  const rect = { x: 0, y: 0, width: 800, height: 600, left: 0, top: 0, right: 800, bottom: 600, toJSON: () => ({}) }
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(rect)
  vi.spyOn(field, 'getBoundingClientRect').mockReturnValue(rect)
  field.focus()
  const result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'observe-source-display', operation: 'inspect.client' })
  expect(result.operation).toBe('inspect.client')
  if (result.operation !== 'inspect.client') throw Error('Expected the original client observation owner')
  const value = desktopWorkbenchObservationSchema.parse(result.observation)
  expect(value.mountedSpace).toMatchObject({ target: { hostId: f.target.hostId, reference: f.target.reference },
    selection: { tabId: f.tabId, regionId: f.regionId }, presentation: 'visible', input: { kind: 'content-editable', connected: true, visible: true, inert: false } })
  expect(value.desktop.selection.space).toMatchObject({ spaceId: f.target.reference.spaceId, zoneId: f.target.zoneId, workspaceId: originalSourceWorkspaceId(f.target) })
  expect(Object.hasOwn(useAppStore.getState(), 'selectedSpaceMount')).toBe(false)
  expect(JSON.stringify(value.mountedSpace)).not.toContain('PRIVATE_TEXT_MUST_NOT_ENTER_THE_DISPLAY_OBSERVATION')
  const { mountedSpace, ...legacy } = value
  expect(desktopWorkbenchObservationSchema.parse(legacy).mountedSpace).toBeUndefined()
  await dom.render(<SourceWorkbench mountKey={f.key} visible={false} />)
  const hidden = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'observe-hidden-source', operation: 'inspect.client' })
  if (hidden.operation !== 'inspect.client') throw Error('Expected original observation')
  expect(desktopWorkbenchObservationSchema.parse(hidden.observation).mountedSpace).toMatchObject({ target: { reference: f.target.reference }, presentation: 'hidden' })
})

it('mounted display observation keeps source identity unknown instead of borrowing A or adopting a malformed other-source alias', async () => {
  const { observeMountedSpaceWindow } = await import('../src/renderer/src/lib/mounted-space-observation'), { desktopWorkbenchObservationSchema } = await import('../src/shared/client-observation')
  const f = await mountedFixture(), entries = { [f.key]: { target: { ...f.target, reference: { ...f.target.reference, runtimeId: 'another-original-Core' } }, drafts: {} } }
  const value = observeMountedSpaceWindow(observationState(entries, f.target))
  expect(value).toEqual({ target: null, selection: null, presentation: 'unknown', input: { kind: 'unknown' } })
  const future = { [f.key]: { target: { ...f.target, privateFutureTarget: 'retain privately', reference: { ...f.target.reference, privateFutureReference: 'do not expose' } }, drafts: {} } }
  const readable = observeMountedSpaceWindow(observationState(future, f.target))
  expect(readable?.target).toEqual({ hostId: f.target.hostId, reference: f.target.reference })
  expect(JSON.stringify(readable)).not.toContain('do not expose')
  expect(observeMountedSpaceWindow(observationState(entries))).toBeNull()
  expect(observeMountedSpaceWindow(observationState(entries))).toBeNull()
  const original = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'read-original-observation-shape', operation: 'inspect.client' })
  if (original.operation !== 'inspect.client') throw Error('Expected original observation')
  expect(() => desktopWorkbenchObservationSchema.parse({ ...original.observation, mountedSpace: { ...value, prompt: 'must not enter the observation' } })).toThrow()
})

it.each(['source','slot'] as const)('a pending original open cannot swallow an explicit Start after changing the exact %s', async change => {
  const { NewTabSurface } = await import('../src/renderer/src/components/NewTabSurface')
  const f = await mountedFixture(), firstSnapshot = await f.api.call('snapshot', { hostId: f.target.hostId, reference: f.target.reference })
  const resources = await f.api.call('resources', { hostId: 'local' }), resource = resources.workspaces[0]!
  const registered = await f.api.call('register', { hostId: 'local', registration: { runtimeId: resources.runtimeId, workspaceId: resource.workspaceId,
    expectedResource: { hostId: resource.hostId, workspacePath: resource.path, projectRootPath: resource.repoPath ?? resource.path } } })
  const other: SpaceMountRecord = { hostId: 'local', reference: registered.reference, zoneId: registered.zoneId, workspaceId: registered.workspaceId }
  const otherSnapshot = await f.api.call('snapshot', { hostId: 'local', reference: other.reference })
  const firstSlot = { kind: 'region' as const, tabId: f.tabId, regionId: f.regionId }, secondTarget = change === 'source' ? other : f.target
  const secondSlot = change === 'source' ? firstSlot : { kind: 'region' as const, tabId: 'second-original-launcher', regionId: 'second-original-region' }
  const secondSnapshot = change === 'source' ? otherSnapshot : firstSnapshot, secondProject = secondSnapshot.scope.zones[0]!
  expect(secondProject.directoryPath).toBeTypeOf('string')
  await f.api.call('apply', { hostId: secondTarget.hostId, reference: secondTarget.reference, edit: { reference: secondTarget.reference, expectedRevision: secondSnapshot.revision, changes: {
    tabs: [{ tabId: secondSlot.tabId, zoneId: secondTarget.zoneId, workspaceId: secondTarget.workspaceId, name: 'Second original Launcher', regionIds: [secondSlot.regionId] }],
    regions: [{ regionId: secondSlot.regionId, tabId: secondSlot.tabId, kind: 'launcher', agentSessionId: null, runId: null,
      execution: { hostId: 'local', cwd: secondProject.directoryPath!, runtimeId: secondTarget.reference.runtimeId } }]
  } } })
  useAppStore.getState().mountSpace(f.target); useAppStore.getState().mountSpace(other, false)
  const requests: Array<import('../src/shared/space-mount').SpaceMountMethods['open']['input']> = []
  let failOriginal: (reason: Error) => void = () => {}
  const inspected: unknown[] = []
  vi.mocked(api.spaceMounts.call).mockImplementation(async (method, input, signal) => {
    if (method === 'describe') return { contracts: { ordinaryLaunch: true, externalAssociation: true } } as never
    if (method === 'executors') {
      const p = input as import('../src/shared/space-mount').SpaceMountMethods['executors']['input']
      return { routeHostId: p.agentHostId, runtimeId: p.hostId === 'local' ? resources.runtimeId : f.b.identity.runtimeId,
        executors: [{ executorId: 'exact-only', label: 'Exact source configuration', providerId: 'codex', command: '/private/exact-cli', source: 'registered', configRevision: 'exact-source-revision', creationContract: { ordinaryLaunch: 1 }, availability: 'unknown' }] } as never
    }
    if (method === 'open') {
      const p = input as import('../src/shared/space-mount').SpaceMountMethods['open']['input']; requests.push(p)
      if (requests.length === 1) return await new Promise<never>((_, reject) => { failOriginal = reject })
      return { operationId: p.request.operationId, outcome: 'unknown', from: null, to: null, agent: null, resource: null,
        save: { layoutApplied: false, clientStateWritten: false, storageFlushRequested: false, diskDurability: 'unconfirmed', reason: null }, issues: [] } as never
    }
    if (method === 'inspect') inspected.push(input)
    return await f.api.call(method, input, signal)
  })
  vi.spyOn(storeModule, 'checkpointMountedSpaceInputs').mockResolvedValue()
  async function prepare(target: SpaceMountRecord, slot: typeof firstSlot) {
    const snapshot = await f.api.call('snapshot', { hostId: target.hostId, reference: target.reference })
    useAppStore.getState().observeSpaceMount(target, { snapshot, reading: false })
    useAppStore.getState().openOriginalSpaceLocation({ target, occurrence: { tabId: slot.tabId, regionId: slot.regionId } })
    const tabId = originalSourceTabProjectionId(target, slot.tabId), regionId = originalSourceRegionProjectionId(target, slot.regionId)
    const selection = useAppStore.getState().workbenchSpaceSelection
    expect(selection).toMatchObject({ workspaceId: originalSourceWorkspaceId(target), tabId, regionId })
    useAppStore.setState(state => ({ agentComposerDrafts: { ...state.agentComposerDrafts, [regionId]: 'Second exact task' } }))
    useLauncherState.setState({ sections: {}, executors: {}, drafts: {}, moteTopicId: null, persistenceIssue: null })
    await dom.render(<NewTabSurface tabGroupId={selection!.groupId!} tabId={tabId} regionId={regionId} visible />)
    await chooseSourceExecutor('exact-only', 'Exact source configuration')
    return { kind: 'region' as const, tabId, regionId }
  }
  async function start() {
    const button = originalLaunchButton(); expect(button.disabled, dom.container.textContent ?? '').toBe(false)
    await act(async () => button.click())
  }
  await prepare(f.target, firstSlot); await start(); await vi.waitFor(() => expect(requests).toHaveLength(1))
  const first = requests[0]!, firstKey = mountedOperationKey(f.target, first.request.operationId!)
  expect(first.request.content).toMatchObject({ prompt: 'Second exact task' })
  await prepare(secondTarget, secondSlot); await start(); await vi.waitFor(() => expect(requests).toHaveLength(2))
  expect(mountedOperationKey(secondTarget, requests[1]!.request.operationId!)).not.toBe(firstKey)
  expect(requests[1]).toMatchObject({ hostId: secondTarget.hostId, reference: secondTarget.reference, request: { destination: { spaceId: secondTarget.reference.spaceId, zoneId: secondTarget.zoneId } } })
  expect(requests[1]!.request.operationId).not.toBe(first.request.operationId)
  await act(async () => failOriginal(Error('First original open reply lost')))
  await vi.waitFor(() => expect(mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, firstKey)?.issue).toContain('First original open reply lost'))
  expect(mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, firstKey)?.request).toBe(first.request)
  await prepare(f.target, firstSlot)
  const check = Array.from(dom.container.querySelectorAll<HTMLButtonElement>('button')).find(x => x.textContent === 'Check original status')!
  await act(async () => check.click()); await vi.waitFor(() => expect(inspected).toHaveLength(1))
  expect(inspected[0]).toEqual({ hostId: f.target.hostId, reference: f.target.reference, requestId: first.request.operationId }); expect(requests).toHaveLength(2)
})

it('the real Window Store keeps healthy members and private workface when a future association has no execution identity', async () => {
  const f = await mountedFixture(), source = await f.api.call('snapshot', { hostId: f.target.hostId, reference: f.target.reference })
  // Controlled incoming DTOs exercise the existing Store entry. This does not
  // claim this Main's Core produces the future association observation.
  const snapshot = { ...source, scope: { ...source.scope, regions: source.scope.regions.map(region => ({ ...region,
    kind: 'agent' as const, agentSessionId: 'original-healthy-SID', runId: 'original-healthy-Run',
    execution: { hostId: 'local', cwd: '/original/project', runtimeId: f.target.reference.runtimeId } })) } }
  const localTab = createWorkbenchTab('original-local-tab', { kind: 'launcher', regionId: 'original-local-region', workspaceId: 'workspace' })
  const tabs = { [localTab.id]: localTab }, layouts = { workspace: createWorkspaceLayout('original-local-group', [localTab.id]) }
  useAppStore.setState({ tabs, layouts, activeWorkspaceId: 'workspace' })
  useAppStore.getState().mountSpace(f.target)
  useAppStore.getState().observeSpaceMount(f.target, { snapshot, reading: false })
  useAppStore.getState().setAgentComposerDraft(JSON.stringify([f.target.reference.runtimeId, 'original-healthy-SID']), 'Keep the original unsent draft')
  const slot = { kind: 'region' as const, tabId: f.tabId, regionId: f.regionId }, requestKey = mountedAgentOpenKey(f.target, slot)
  const pending: MountedAgentOpenInput = { kind: 'agent-open', target: f.target, slot, submitted: true, request: {
    operationId: 'original-pending-OP', content: { kind: 'new-agent', executorId: 'codex' },
    destination: { spaceId: f.target.reference.spaceId, zoneId: f.target.zoneId, newTab: true }, focus: false } }
  useAppStore.getState().retainSpaceMountAgentOpen(requestKey, () => pending)
  const opaque = { future: ['keep', 'original bytes'] }
  useAppStore.setState(state => ({ mountedSpaceInputs: { ...state.mountedSpaceInputs as Record<string, unknown>, 'opaque-neighbor': opaque } }))
  const opening = { reference: f.target.reference, source: snapshot.source, revision: snapshot.revision }
  const healthy = JSON.parse(JSON.stringify({ ...opening, type: 'member',
    member: { hostId: 'local', runtimeId: f.target.reference.runtimeId, agentSessionId: 'original-healthy-SID' },
    state: { status: 'observed', authority: snapshot.source, session: { agentSessionId: 'original-healthy-SID', hostId: 'local',
      providerId: 'codex', executorId: 'codex', workspacePath: '/original/project', run: { runId: 'original-healthy-Run' },
      createdAt: 1, updatedAt: 1 } } }))
  useAppStore.getState().observeSpaceMountSessions(f.target, { observation: healthy })
  const before = useAppStore.getState(), metadata = before.mountedSpaceSessions[f.key]!
  expect(Object.keys(metadata.members)).toHaveLength(1)
  expect(Object.keys(metadata.lastConfirmed)).toHaveLength(1)
  expect(Object.values(metadata.members)[0]?.state.status).toBe('observed')
  for (const code of ['SPACE_SESSION_REFERENCE_UNAVAILABLE', 'SPACE_SESSION_REFERENCE_UNCONFIRMED']) {
    // Same no-SID shape as the independent public watch in the Core association
    // test: association locator and issue only, never a fabricated member.
    const association = JSON.parse(JSON.stringify({ ...opening, type: 'association',
      association: { regionId: 'original-associated-region', operationId: 'original-association-L' },
      state: { status: 'unavailable', issue: { code, message: 'Original association observation unavailable; keep its L.' } } }))
    expect(association).not.toHaveProperty('member')
    expect(association).not.toHaveProperty('runtimeId')
    expect(association).not.toHaveProperty('agentSessionId')
    expect(() => useAppStore.getState().observeSpaceMountSessions(f.target, { observation: association })).not.toThrow()
    const after = useAppStore.getState(), current = after.mountedSpaceSessions[f.key]!
    expect(current.members).toBe(metadata.members); expect(current.lastConfirmed).toBe(metadata.lastConfirmed)
    expect(after.mountedSpaceObservations).toBe(before.mountedSpaceObservations)
    expect(after.mountedSpaceObservations[f.key]!.snapshot).toBe(snapshot)
    expect(after.mountedSpaceInputs).toBe(before.mountedSpaceInputs)
    expect(mountedAgentOpenInput(after.mountedSpaceInputs, requestKey)).toBe(pending)
    expect((after.mountedSpaceInputs as Record<string, unknown>)['opaque-neighbor']).toBe(opaque)
    expect(mountedSpaceInput(after.mountedSpaceInputs, f.key)!.view).toBeUndefined()
    expect(after.agentComposerDrafts[JSON.stringify([f.target.reference.runtimeId, 'original-healthy-SID'])]).toBe('Keep the original unsent draft')
    expect(after.tabs['original-local-tab']).toBe(localTab)
    expect(after.layouts.workspace).toBe(layouts.workspace)
    expect(after.tabs[originalSourceTabProjectionId(f.target, f.tabId)]?.source).toMatchObject({ reference: f.target.reference, tabId: f.tabId })
    expect(after.sessions).toBe(before.sessions); expect(Object.hasOwn(after,'selectedSpaceMount')).toBe(false)
  }
})
