import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { createRequire } from 'node:module'
// @vitest-environment happy-dom
import { act, createElement, Fragment, useLayoutEffect, useState } from 'react'
import { expect, it, vi } from 'vitest'
vi.mock('react-resizable-panels', () => createRequire(import.meta.url)('../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.cjs.js'))
import { createClientUiRoot } from './helpers/client-ui-render'
import { presentKnowledgeSurface } from '../src/renderer/src/lib/knowledge-surface-navigation'
import { StableWorkbenchView, WorkbenchSurfaceHost } from '../src/renderer/src/components/StableWorkbenchView'
import { useWorkbenchDocument, useWorkbenchWindowDocument, useWorkbenchWindowChrome, useWorkbenchWindowTitle, WorkbenchDocumentContext } from '../src/renderer/src/lib/workbench-document'
import { isWorkbenchSurfaceDetached, placeWorkbenchWindow, registerWorkbenchDocument, registerWorkbenchHost, subscribeWorkbenchSurfaceDocument, useWorkbenchSurfaceDetached } from '../src/renderer/src/lib/workbench-window-registry'

it('notifies only document consumers of the surface that physically moved', async () => {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  const child = frame.contentDocument!, target = { kind: 'surface', surface: 'survey' } as const
  const original = document.createElement('section')
  const survey = vi.fn(), recall = vi.fn()
  const unsubscribeSurvey = subscribeWorkbenchSurfaceDocument('survey', survey)
  const unsubscribeRecall = subscribeWorkbenchSurfaceDocument('recall', recall)
  const unregister = registerWorkbenchHost({
    target, host: original, async place(placement) {
      const destination = placement?.destination ?? document.body
      // happy-dom lacks cross-document adoption for previously adopted nodes.
      Object.defineProperty(original, 'ownerDocument', { configurable: true, value: destination.ownerDocument })
    }
  })
  try {
    for (let i = 0; i < 1000; i++) {
      const release = registerWorkbenchHost({ target: { kind: 'tab', tabId: String(i), groupId: 'group', displayWorkspaceId: 'space' },
        host: document.createElement('div'), async place() {} })
      release()
    }
    expect(survey).not.toHaveBeenCalled()
    expect(recall).not.toHaveBeenCalled()
    const placement = { destination: child.body, window: { windowId: 'survey', documentGeneration: 'original' } }
    await placeWorkbenchWindow(target, placement)
    expect(survey).toHaveBeenCalledTimes(1)
    await placeWorkbenchWindow(target, placement)
    expect(survey).toHaveBeenCalledTimes(1)
    await placeWorkbenchWindow(target, null)
    expect(survey).toHaveBeenCalledTimes(2)
    expect(recall).not.toHaveBeenCalled()
  } finally {
    unregister(); unsubscribeSurvey(); unsubscribeRecall(); frame.remove()
  }
})

it('rebinds a nested original workface document when its parent Tab crosses native documents', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div'), frame = document.createElement('iframe')
  document.body.append(container, frame)
  const child = frame.contentDocument!, destination = child.createElement('div'); child.body.append(destination)
  const mainScope = { windowId: 'original-main', documentGeneration: 'main-document' }, childScope = { windowId: 'original-child', documentGeneration: 'child-document' }
  const releaseMain = registerWorkbenchDocument(document, mainScope), releaseChild = registerWorkbenchDocument(child, childScope)
  const reference = { displayWorkspaceId: 'original-workspace', groupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' }
  const target = { kind: 'tab' as const, displayWorkspaceId: reference.displayWorkspaceId, groupId: reference.groupId, tabId: reference.tabId }
  const seen: Array<{ document: Document; scope: typeof mainScope | null; identity: object }> = []
  const committed: typeof seen = []
  function OriginalContent() {
    const owner = useWorkbenchDocument(), scope = useWorkbenchWindowDocument(), [identity] = useState({})
    const chrome = useWorkbenchWindowChrome()
    useWorkbenchWindowTitle(chrome?.target.kind === 'tab' ? 'Original unsent work' : null)
    seen.push({ document: owner, scope, identity })
    useLayoutEffect(() => { committed.push({ document: owner, scope, identity }) }, [owner, scope, identity])
    return createElement('input', { defaultValue: 'Original unsent content' })
  }
  const root = createClientUiRoot(container)
  const frames: FrameRequestCallback[] = []
  const holdFrame = vi.spyOn(child.defaultView!, 'requestAnimationFrame').mockImplementation(callback => { frames.push(callback); return frames.length })
  try {
    await act(async () => root.render(<Fragment>
      <div id="original-tab-home" />
      <StableWorkbenchView homeId="original-tab-home" targetId={null} primaryTabId={reference.tabId} reference={reference} active visible retainedRegionId={reference.regionId}>
        <div id="original-region-home" />
        <StableWorkbenchView kind="region" nativeRegionId={reference.regionId} homeId="original-region-home" targetId={null} reference={reference} active visible retainedRegionId={reference.regionId}>
          <OriginalContent />
        </StableWorkbenchView>
      </StableWorkbenchView>
    </Fragment>))
    const original = container.querySelector('input')!, identity = seen.at(-1)!.identity
    expect(original).not.toBeNull(); expect(seen.at(-1)!.scope).toEqual(mainScope)
    let moving!: Promise<void>, acknowledged: typeof seen[number] | undefined
    await act(() => { moving = placeWorkbenchWindow(target, { destination, window: childScope }); void moving.then(() => { acknowledged = committed.at(-1) }) })
    await act(async () => {})
    expect(acknowledged, 'actual document context commits before placement ACK, even without a paint frame').toEqual({ document: child, scope: childScope, identity })
    expect(frames, 'placement confirmation does not require a target-document paint frame').toHaveLength(0)
    await moving
    expect(child.querySelector('input')).toBe(original)
    expect(original.value).toBe('Original unsent content')
    expect(seen.at(-1)!.identity).toBe(identity)
    expect(seen.at(-1)!.document === child).toBe(true)
    expect(seen.at(-1)!.scope).toEqual(childScope)
    expect(child.title).toBe('Original unsent work · AgentMux')
    expect(child.querySelectorAll('button[data-workbench-window-return]')).toHaveLength(1)
    expect(container.querySelector('[data-workbench-window-grip]')).toBeNull()
  } finally {
    holdFrame.mockRestore()
    await act(async () => root.unmount())
    releaseChild(); releaseMain(); container.remove(); frame.remove(); vi.unstubAllGlobals()
  }
})

it.each(['survey', 'recall'] as const)('keeps the complete %s surface and its original Region in their committed document', async surface => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div'), frame = document.createElement('iframe')
  document.body.append(container, frame)
  const child = frame.contentDocument!, destination = child.createElement('div')
  // happy-dom 20 adopts only the root and makes its ownerDocument immutable.
  // Match browser subtree adoption for this round trip; Electron covers native transfer.
  const adoption = [document, child].map(doc => vi.spyOn(doc, 'adoptNode').mockImplementation(node => {
    node.parentNode?.removeChild(node)
    const adopt = (current: Node) => {
      Object.defineProperty(current, 'ownerDocument', { configurable: true, value: doc })
      current.childNodes.forEach(adopt)
    }
    adopt(node)
    return node
  }))
  destination.id = 'native-surface-window'
  child.body.append(destination)
  const focus = vi.spyOn(api.ui.workbenchWindows, 'call').mockResolvedValue({ windows: [], recordedOperation: null })
  const selectInMain = vi.fn()
  const target = { kind: 'surface' as const, surface }
  const identity = { windowId: 'native-surface', documentGeneration: 'original-document' }
  const release = registerWorkbenchDocument(child, identity)
  const root = createClientUiRoot(container)
  function Editor() {
    const scope = useWorkbenchWindowDocument()
    return <textarea aria-label="Editor" data-window={scope?.windowId} defaultValue="original draft" />
  }
  function Surface() {
    const detached = useWorkbenchSurfaceDetached(surface)
    const [page, setPage] = useState(1)
    return <>
      <div id="surface-home" />
      <WorkbenchSurfaceHost surface={surface} homeId="surface-home" visible>
        <button onClick={() => setPage(page + 1)}>Page {page}</button>
        <div id={'page-slot-' + page} />
        {page === 2 ? <div id="fresh-region-slot" /> : null}
      </WorkbenchSurfaceHost>
      <div id="original-region-home" />
      <StableWorkbenchView kind="region" homeId="original-region-home" targetId={'page-slot-' + page}
        surface={surface} active visible retainedRegionId={null}><Editor /></StableWorkbenchView>
      {page === 2 ? <StableWorkbenchView kind="region" homeId="new-region-home" targetId="fresh-region-slot"
        surface={surface} active visible retainedRegionId={null}><span>Next page</span></StableWorkbenchView> : null}
      <output>{detached ? 'Detached' : 'Main'}</output>
    </>
  }
  try {
    await act(async () => root.render(<Surface />))
    const editor = container.querySelector('textarea')!
    editor.value = 'unsaved content'
    let placed!: Promise<void>
    await act(() => { placed = placeWorkbenchWindow(target, { destination, window: identity }) })
    await placed
    expect(await presentKnowledgeSurface(surface, selectInMain, { inputPolicy: 'target', sourceDocument: child })).toBe(true)
    expect(await presentKnowledgeSurface(surface, selectInMain, { inputPolicy: 'preserve', sourceDocument: document })).toBe(true)
    expect(focus).not.toHaveBeenCalled()
    expect(await presentKnowledgeSurface(surface, selectInMain, { inputPolicy: 'target', sourceDocument: document })).toBe(false)
    expect(focus).toHaveBeenCalledWith('app.window.focus', { ...identity, operationId: expect.any(String) })
    expect(selectInMain).not.toHaveBeenCalled()
    expect(isWorkbenchSurfaceDetached(surface)).toBe(true)
    expect(container.querySelector('output')?.textContent).toBe('Detached')
    expect(child.querySelector('#page-slot-1 textarea') === editor).toBe(true)
    expect(editor.dataset.window).toBe(identity.windowId)
    await act(() => child.querySelector('button')!.click())
    expect(child.querySelector('#fresh-region-slot span')?.textContent, 'a new Region reaches its detached surface').toBe('Next page')
    expect(child.querySelector('#page-slot-2 textarea') === editor).toBe(true)
    expect(editor.value).toBe('unsaved content')
    await act(() => { placed = placeWorkbenchWindow(target, null) })
    await placed
    expect(isWorkbenchSurfaceDetached(surface)).toBe(false)
    expect(await presentKnowledgeSurface(surface, selectInMain)).toBe(true)
    expect(selectInMain).toHaveBeenCalledWith(surface)
    expect(container.querySelector('#surface-home #page-slot-2 textarea') === editor).toBe(true)
    expect(editor.value).toBe('unsaved content')
  } finally {
    await act(async () => root.unmount())
    focus.mockRestore(); adoption.forEach(spy => spy.mockRestore())
    release(); container.remove(); frame.remove(); vi.unstubAllGlobals()
  }
})

it('confirms the exact returned original host after commit without a Main paint frame', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div'), destination = document.createElement('div')
  document.body.append(container, destination)
  const reference = { displayWorkspaceId: 'return-workspace', groupId: 'return-group', tabId: 'return-tab', regionId: 'return-region' }
  const target = { kind: 'tab' as const, displayWorkspaceId: reference.displayWorkspaceId, groupId: reference.groupId, tabId: reference.tabId }
  const scope = { windowId: 'return-window', documentGeneration: 'return-document' }
  const root = createClientUiRoot(container)
  let frame: { mockRestore(): void } | undefined
  try {
    await act(async () => root.render(<>
      <div id="return-home" />
      <StableWorkbenchView homeId="return-home" targetId={null} primaryTabId={reference.tabId} reference={reference} active visible retainedRegionId={null}>
        <input defaultValue="Original unsent return draft" />
      </StableWorkbenchView>
    </>))
    const original = container.querySelector('input')!, host = original.closest('.retained-workbench-view')!
    let moving!: Promise<void>
    await act(() => { moving = placeWorkbenchWindow(target, { destination, window: scope }) })
    await act(async () => { await moving })
    expect(destination.querySelector('input')).toBe(original)
    const frames: FrameRequestCallback[] = []
    frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.push(callback); return frames.length })
    let confirmed = false, returning!: Promise<void>
    await act(() => { returning = placeWorkbenchWindow(target, null); void returning.then(() => { confirmed = true }) })
    await act(async () => {})
    expect(container.querySelector('#return-home .retained-workbench-view')).toBe(host)
    expect(container.querySelector('input')).toBe(original)
    expect(original.value).toBe('Original unsent return draft')
    expect(confirmed, 'the exact original return settles after DOM placement without waiting for paint').toBe(true)
    expect(frames).toHaveLength(0)
    await returning
  } finally {
    frame?.mockRestore(); await act(async () => root.unmount())
    container.remove(); destination.remove(); vi.unstubAllGlobals()
  }
})

import { createWorkspaceLayout, splitWorkbenchRegion } from '@agentmux/layout'
import { WorkspaceWorkbench } from '../src/renderer/src/components/WorkspaceWorkbench'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { workbenchProjectionSlotId } from '../src/renderer/src/lib/workbench-projection'
import { workbenchBrowserWindowTarget, WorkbenchPresentationContext, type WorkbenchViewTarget } from '../src/renderer/src/lib/workbench-presentation'
import type { BrowserPresentationGeometry, BrowserPresentationOccurrence } from '../src/shared/contracts'
import type { WorkbenchWindowDocument } from '../src/shared/workbench-windows'

it.each(['tab', 'region', 'tab-sibling'] as const)('actual WorkspaceWorkbench makes a background Browser usable in its exact %s child document without changing Main selection', async kind => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const before = useAppStore.getState(), config = await api.config.get()
  const workspace = { id: 'window-workspace', hostId: 'local', path: fixturePath('window-workspace'), name: 'Window', kind: 'folder' as const }
  const page = await api.browser.create('window-background-page', 'https://example.invalid/window', workspace.id)
  const surface = { ...page, kind: 'browser' as const, browserId: page.id, regionId: 'window-browser-region', workspaceId: workspace.id }
  const tab = createWorkbenchTab('window-browser-tab', surface)
  if (kind === 'tab-sibling') {
    const sibling = { kind: 'launcher' as const, regionId: 'window-browser-launcher-sibling', workspaceId: workspace.id }
    tab.regions[sibling.regionId] = sibling
    tab.layout = { ...splitWorkbenchRegion(tab.layout, surface.regionId, 'right', sibling.regionId), activeRegionId: sibling.regionId }
  }
  const launcher = createWorkbenchTab('window-background-launcher', { kind: 'launcher', regionId: 'window-launcher-region', workspaceId: workspace.id })
  const layout = createWorkspaceLayout('window-original-group', [tab.id, launcher.id]); layout.groups[0]!.activeTabId = launcher.id
  const reference = { displayWorkspaceId: workspace.id, groupId: layout.groups[0]!.id, tabId: tab.id, regionId: tab.layout.activeRegionId }
  const target: WorkbenchViewTarget = { hostId: workbenchProjectionSlotId('workbench-tab-slot', reference), active: false, visible: false, surface: 'space', reference }
  const held = new Map<string, { occurrence: BrowserPresentationOccurrence; geometry: BrowserPresentationGeometry; window?: WorkbenchWindowDocument }>()
  let lease = 0
  const register = vi.spyOn(api.browser, 'registerPresentation').mockImplementation(async request => { const leaseId = 'window-lease-' + ++lease; held.set(leaseId, request); return { leaseId } })
  const update = vi.spyOn(api.browser, 'updatePresentation').mockImplementation(async (id, geometry) => { held.set(id, { ...held.get(id)!, geometry }) })
  const remove = vi.spyOn(api.browser, 'removePresentation').mockImplementation(async id => { held.delete(id) })
  const activate = vi.spyOn(api.browser, 'activatePresentation').mockResolvedValue({ outcome: 'selected' })
  const arm = vi.spyOn(api.browser, 'armPresentationCapture').mockResolvedValue({ captureId: 'window-capture', browserId: page.id })
  const ack = vi.spyOn(api.browser, 'ackPresentationCapture').mockResolvedValue(undefined)
  const events = vi.spyOn(api.browser, 'onPresentationEvent').mockImplementation(() => () => {})
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 60, 640, 320))
  const mediaDescriptor = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: vi.fn().mockRejectedValue(new Error('Capture is unavailable in this bounded consumer')) } })
  const container = document.createElement('div'), frame = document.createElement('iframe'); document.body.append(container, frame)
  const child = frame.contentDocument!, destination = child.createElement('div'); child.body.append(destination)
  const mainScope = { windowId: 'background-main', documentGeneration: 'background-main-document' }, childScope = { windowId: 'background-child', documentGeneration: 'background-child-document' }
  const releaseMain = registerWorkbenchDocument(document, mainScope), releaseChild = registerWorkbenchDocument(child, childScope)
  useAppStore.setState({ ...before, config: { ...config, workspaces: [workspace] }, loading: false, sessions: [], activeWorkspaceId: workspace.id, mainSurface: 'workbench', tabs: { [tab.id]: tab, [launcher.id]: launcher }, layouts: { [workspace.id]: layout }, toolsOpen: false, projectRailOpen: false, warmTerminals: {}, prewarmTerminal: vi.fn(), detectExecutors: vi.fn().mockResolvedValue(undefined), workbenchNavigationInputPolicy: null, workbenchSpaceSelection: null }, true)
  const root = createClientUiRoot(container)
  try {
    await act(async () => root.render(createElement(WorkspaceWorkbench, { workspaceId: workspace.id, viewTargets: { [tab.id]: [target] } })))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(register, 'Hidden Browser stages wait for a real consumption before preparing a native page').not.toHaveBeenCalled()
    expect(activate).not.toHaveBeenCalled()
    const originalStage = container.querySelector('[data-native-browser-stage]')!
    expect(originalStage).not.toBeNull()
    let moving!: Promise<void>
    await act(() => { moving = placeWorkbenchWindow(kind !== 'region' ? { kind: 'tab', displayWorkspaceId: reference.displayWorkspaceId, groupId: reference.groupId, tabId: reference.tabId } : { kind, ...reference, regionId: surface.regionId }, { destination, window: childScope }) })
    await act(async () => { await moving })
    await vi.waitFor(async () => { await act(async () => {}); const current = [...held.values()]; expect(current.some(value => value.window?.windowId === childScope.windowId && value.geometry.visible && value.geometry.bounds.width > 0)).toBe(true); expect(activate).toHaveBeenCalled() })
    expect(child.querySelector('[data-native-browser-stage]')).toBe(originalStage)
    const selected = held.get(activate.mock.calls.at(-1)![0])!
    expect(selected.window).toEqual(childScope)
    expect(selected.occurrence.location).toEqual({ ...reference, regionId: surface.regionId })
    expect([...held.values()].filter(value => value.window?.windowId === mainScope.windowId).every(value => !value.geometry.visible)).toBe(true)
    expect(useAppStore.getState().tabs[tab.id]).toBe(tab)
    expect(useAppStore.getState().layouts[workspace.id]).toBe(layout)
    expect(layout.groups[0]!.activeTabId).toBe(launcher.id)
  } finally {
    await act(async () => root.unmount()); releaseChild(); releaseMain(); container.remove(); frame.remove(); useAppStore.setState(before, true)
    if (mediaDescriptor) Object.defineProperty(navigator, 'mediaDevices', mediaDescriptor)
    else delete (navigator as unknown as Record<string, unknown>).mediaDevices
    for (const spy of [register, update, remove, activate, arm, ack, events, rect]) spy.mockRestore()
    vi.unstubAllGlobals()
  }
})

it('resolves one original Browser Tab occurrence without mistaking another Group, projection or Region for it', () => {
  const reference = { displayWorkspaceId: 'display', groupId: 'selected-group', tabId: 'original-tab', regionId: 'selected-agent-sibling' }
  const owner = { active: true, retainedRegionId: null, reference, surface: 'space' as const }
  const exact: WorkbenchViewTarget = { hostId: 'original-browser-slot', active: true, visible: false, reference, surface: 'space' }
  const otherGroup = { ...exact, hostId: 'other-group-slot', reference: { ...reference, groupId: 'other-group' } }
  const wrongRegion: WorkbenchViewTarget = { ...exact, hostId: 'other-region-slot', projection: { entity: { kind: 'region', regionId: reference.regionId }, displayWorkspaceId: reference.displayWorkspaceId, presentationId: 'region-projection', selection: [reference], catalog: {} as never, onSelect: () => {} } }
  expect(workbenchBrowserWindowTarget([otherGroup, exact], owner, 'original-browser-region')).toBe(exact)
  expect(workbenchBrowserWindowTarget([otherGroup], owner, 'original-browser-region')).toBeUndefined()
  expect(workbenchBrowserWindowTarget([exact, { ...exact, hostId: 'ambiguous-slot' }], owner, 'original-browser-region')).toBeUndefined()
  expect(workbenchBrowserWindowTarget([wrongRegion], { ...owner, projection: wrongRegion.projection }, 'original-browser-region')).toBeUndefined()
  const mismatchedRegion = { ...wrongRegion, projection: { ...wrongRegion.projection!, entity: { kind: 'region' as const, regionId: 'original-browser-region' } } }
  expect(workbenchBrowserWindowTarget([mismatchedRegion], { ...owner, projection: mismatchedRegion.projection }, 'original-browser-region')).toBeUndefined()
  expect(workbenchBrowserWindowTarget([{ ...exact, surface: 'survey' }], owner, 'original-browser-region')).toBeUndefined()
  expect(workbenchBrowserWindowTarget([wrongRegion], owner, 'original-browser-region')).toBeUndefined()
  expect(workbenchBrowserWindowTarget([{ ...exact, projection: { ...wrongRegion.projection!, entity: { kind: 'tab', tabId: reference.tabId } } }], owner, 'original-browser-region')).toBeUndefined()
})

import { initializeLauncherState } from '../src/renderer/src/lib/launcher-state'
import { BrowserPane } from '../src/renderer/src/components/BrowserPane'
import type { WorkbenchBrowserPresentation } from '../src/renderer/src/components/BrowserPresentationStage'

it('an accurately registered Main document keeps inactive Launcher workfaces paused and resumes only its selected original', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // The shipping store restores its Launcher fragment through the Desktop root.
  const read = vi.spyOn(api.ui, 'readWorkbenchState').mockResolvedValue(JSON.stringify({ state: {}, version: 1, desktopFragments: { launcher: null } }))
  try { await initializeLauncherState() } finally { read.mockRestore() }
  const before = useAppStore.getState(), config = await api.config.get()
  const workspace = { id: 'main-cost-workspace', hostId: 'local', path: fixturePath('main-window-cost'), name: 'Main', kind: 'folder' as const }
  const first = createWorkbenchTab('selected-launcher', { kind: 'launcher', regionId: 'selected-launcher-region', workspaceId: workspace.id })
  const hidden = createWorkbenchTab('hidden-launcher', { kind: 'launcher', regionId: 'hidden-launcher-region', workspaceId: workspace.id })
  const layout = createWorkspaceLayout('main-cost-group', [first.id, hidden.id]); layout.groups[0]!.activeTabId = first.id
  const warm = vi.fn(), release = registerWorkbenchDocument(document, { windowId: 'accurate-main', documentGeneration: 'accurate-main-document' })
  useAppStore.setState({ ...before, config: { ...config, workspaces: [workspace] }, sessions: [], tabs: { [first.id]: first, [hidden.id]: hidden }, layouts: { [workspace.id]: layout }, activeWorkspaceId: workspace.id, mainSurface: 'workbench', workbenchSpaceSelection: null, workbenchNavigationInputPolicy: null, prewarmTerminal: warm, warmTerminals: {}, detectExecutors: vi.fn().mockResolvedValue(undefined) }, true)
  const container = document.createElement('div'); document.body.append(container); const root = createClientUiRoot(container)
  try {
    await act(async () => root.render(createElement(WorkspaceWorkbench, { workspaceId: workspace.id })))
    const launcher = (regionId: string) => container.querySelector(`[data-workbench-region-id="${regionId}"] .launch-surface`)
    const original = launcher(first.layout.activeRegionId)
    expect(original).not.toBeNull()
    expect(launcher(hidden.layout.activeRegionId)).toBeNull()
    expect(container.querySelectorAll('.launch-surface')).toHaveLength(1)
    expect(warm.mock.calls).toEqual([[workspace.id, 'region:selected-launcher-region']])
    warm.mockClear()
    await act(async () => root.render(createElement(WorkspaceWorkbench, { workspaceId: workspace.id, visible: false })))
    expect(warm).not.toHaveBeenCalled()
    await act(async () => root.render(createElement(WorkspaceWorkbench, { workspaceId: workspace.id, visible: true })))
    expect(warm.mock.calls).toEqual([[workspace.id, 'region:selected-launcher-region']])
    expect(launcher(first.layout.activeRegionId)).toBe(original)

    const secondLayout = { ...layout, groups: layout.groups.map(group => ({ ...group, activeTabId: hidden.id })) }
    warm.mockClear()
    await act(async () => { useAppStore.setState({ layouts: { [workspace.id]: secondLayout } }) })
    const second = launcher(hidden.layout.activeRegionId)
    expect(second).not.toBeNull()
    expect(launcher(first.layout.activeRegionId)).toBe(original)
    expect(container.querySelectorAll('.launch-surface')).toHaveLength(2)
    expect(warm.mock.calls).toEqual([[workspace.id, 'region:hidden-launcher-region']])

    warm.mockClear()
    await act(async () => { useAppStore.setState({ layouts: { [workspace.id]: layout } }) })
    expect(launcher(first.layout.activeRegionId)).toBe(original)
    expect(launcher(hidden.layout.activeRegionId)).toBe(second)
    expect(warm.mock.calls).toEqual([[workspace.id, 'region:selected-launcher-region']])
    expect(useAppStore.getState().tabs[hidden.id]).toBe(hidden)
    expect(useAppStore.getState().tabs[first.id]).toBe(first)
    expect(useAppStore.getState().layouts[workspace.id]).toBe(layout)
  } finally {
    await act(async () => root.unmount()); release(); container.remove(); useAppStore.setState(before, true); vi.unstubAllGlobals()
  }
})

it('actual child BrowserPane selects its frozen Group occurrence while Main selects a different Group of the same Tab', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const before = useAppStore.getState(), config = await api.config.get()
  const workspace = { id: 'child-selection-workspace', hostId: 'local', path: fixturePath('child-selection'), name: 'Selection', kind: 'folder' as const }
  const page = await api.browser.create('child-selection-page', 'https://example.invalid/selection', workspace.id)
  const browser = { ...page, kind: 'browser' as const, browserId: page.id, regionId: 'selection-browser', workspaceId: workspace.id }
  const tab = createWorkbenchTab('selection-tab', browser)
  const reference = { displayWorkspaceId: workspace.id, groupId: 'frozen-child-group', tabId: tab.id, regionId: browser.regionId }
  const make = (groupId: string): WorkbenchBrowserPresentation => {
    const location = { ...reference, groupId }, hostId = 'stage-' + groupId
    return { occurrence: { presentationId: hostId, location }, stageHostId: hostId, visible: true, active: true, yieldToFocusRing: false, target: { hostId, reference: location, surface: 'space', visible: true, active: true } }
  }
  const other = make('main-selected-group'), exact = make(reference.groupId)
  const held = new Map<string, Parameters<typeof api.browser.registerPresentation>[0]>()
  const register = vi.spyOn(api.browser, 'registerPresentation').mockImplementation(async request => { const leaseId = request.occurrence.presentationId + '-lease'; held.set(leaseId, request); return { leaseId } })
  const update = vi.spyOn(api.browser, 'updatePresentation').mockResolvedValue(undefined), remove = vi.spyOn(api.browser, 'removePresentation').mockResolvedValue(undefined)
  const activate = vi.spyOn(api.browser, 'activatePresentation').mockResolvedValue({ outcome: 'selected' })
  const arm = vi.spyOn(api.browser, 'armPresentationCapture').mockResolvedValue({ captureId: 'selection-capture', browserId: page.id }), ack = vi.spyOn(api.browser, 'ackPresentationCapture').mockResolvedValue(undefined), events = vi.spyOn(api.browser, 'onPresentationEvent').mockImplementation(() => () => {})
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 320))
  const mediaDescriptor = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices'); Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: vi.fn().mockRejectedValue(new Error('Capture unavailable')) } })
  const frame = document.createElement('iframe'); document.body.append(frame)
  const child = frame.contentDocument!, container = child.createElement('div'); child.body.append(container)
  const scope = { windowId: 'selection-child', documentGeneration: 'selection-child-document' }, release = registerWorkbenchDocument(child, scope)
  const layout = createWorkspaceLayout(other.occurrence.location.groupId, [tab.id])
  useAppStore.setState({ ...before, config: { ...config, workspaces: [workspace] }, mainSurface: 'workbench', tabs: { [tab.id]: tab }, layouts: { [workspace.id]: layout }, toolsOpen: false }, true)
  const root = createClientUiRoot(container)
  try {
    await act(async () => root.render(createElement(WorkbenchDocumentContext.Provider, { value: { document: child, window: scope } },
      createElement(WorkbenchPresentationContext.Provider, { value: { active: true, retainedRegionId: browser.regionId, reference, surface: 'space' } },
        createElement(BrowserPane, { tab: browser, visible: true, presentations: [other, exact], presentationTargetId: exact.target.hostId })))))
    await vi.waitFor(async () => { await act(async () => {}); expect(activate.mock.calls).toEqual([[exact.occurrence.presentationId + '-lease', { kind: 'select', focus: 'preserve' }]]) })
    expect(held.get(activate.mock.calls[0]![0])!.window).toEqual(scope)
    expect(held.get(activate.mock.calls[0]![0])!.occurrence.location).toEqual(reference)
    expect(useAppStore.getState().layouts[workspace.id]).toBe(layout)
  } finally {
    await act(async () => root.unmount()); release(); frame.remove(); useAppStore.setState(before, true)
    if (mediaDescriptor) Object.defineProperty(navigator, 'mediaDevices', mediaDescriptor); else delete (navigator as unknown as Record<string, unknown>).mediaDevices
    for (const spy of [register, update, remove, activate, arm, ack, events, rect]) spy.mockRestore(); vi.unstubAllGlobals()
  }
})
