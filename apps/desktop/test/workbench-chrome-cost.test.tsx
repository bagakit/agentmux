// @vitest-environment happy-dom
import { createRequire } from 'node:module'
import { act, Profiler } from 'react'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { parseRendererPerformanceSnapshot, type AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { parseAgentMuxCliInvocation } from '../../../packages/core/src/agentmux-cli-commands'
import { rpcControlRequest } from '../../../packages/core/src/rpc-business-codec'
import { App } from '../src/renderer/src/App'
import { BrowserRegionContent } from '../src/renderer/src/components/BrowserRegionContent'
import { WorkspaceWorkbench } from '../src/renderer/src/components/WorkspaceWorkbench'
import { WorkbenchRegionOwners } from '../src/renderer/src/components/WorkbenchRegionOwners'
import * as tabActions from '../src/renderer/src/lib/workbench-tab-actions'
import * as tabHandoff from '../src/renderer/src/lib/tab-control-handoff'
import { MoteWorkfaceContext } from '../src/renderer/src/lib/mote-workface'
import { awaitOriginalWorkbenchHost, originalWorkbenchHost, subscribeWorkbenchWindows } from '../src/renderer/src/lib/workbench-window-registry'
import { rendererPerformance } from '../src/renderer/src/lib/renderer-performance'
import { api } from '../src/renderer/src/lib/api'
import { createSpatialSessionSelector, spatialCatalog } from '../src/renderer/src/lib/space-agent-control'
import { replaceSessionPresentation, sessionPresentationById } from '../src/renderer/src/lib/session-presentation'
import { createWorkbenchTab, type BrowserWorkbenchSurface } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../src/renderer/src/store'
import type { SessionSnapshot } from '../src/shared/contracts'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { installNativePopover, moteTopic } from './fixtures/mote-workface'

const surfaceLoad = vi.hoisted(() => {
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true)
  const fixture = {
    evaluated: [] as string[], requests: [] as string[], held: '', failed: '', release: undefined as (() => void) | undefined,
    load<T>(surface: string, load: () => Promise<T>): Promise<T> {
      fixture.requests.push(surface)
      if (surface === fixture.failed) return Promise.reject(new Error('Private surface module unavailable'))
      if (surface === fixture.held) return new Promise((resolve, reject) => {
        fixture.release = () => { void load().then(resolve, reject) }
      })
      return load()
    }
  }
  vi.stubGlobal('__agentmuxSurfaceLoad', fixture)
  return fixture
})
vi.mock('react-resizable-panels', () => createRequire(import.meta.url)('../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.cjs.js'))
// Only the native drawing leaf is isolated. App, Pane/Tab ownership, SessionPane
// and the global chrome's Store subscription are the actual product code.
vi.mock('../src/renderer/src/components/TerminalView', () => ({
  TerminalView: ({ session }: { session: SessionSnapshot }) => <div data-test-terminal={session.control.run.runId} />
}))

const dom = composerDOM()
const chromeSelector = '.top-row-leading-chrome'
const slots = () => [...dom.container.querySelectorAll<HTMLElement>('.workspace-workbench-slot')]
const region = (id: string) => dom.container.querySelector<HTMLElement>(`[data-workbench-region-id="${id}"]`)!
const terminal = (id: string) => dom.container.querySelector<HTMLElement>(`[data-test-terminal="run-${id}"]`)!
let checks = 0
let layoutCalls: string[]
let spatialRows: string[], directories: AgentMuxSpaceCatalog[]
let restorePopover: () => void

beforeEach(() => {
  window.localStorage.clear()
  surfaceLoad.requests.length = 0
  surfaceLoad.held = surfaceLoad.failed = ''
  surfaceLoad.release = undefined
  restorePopover = installNativePopover()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('__agentmuxCountWorkbenchChromeRead', () => { checks++ })
  layoutCalls = []
  vi.stubGlobal('__agentmuxCountWorkbenchLayout', (workspaceId: string) => { layoutCalls.push(workspaceId) })
  spatialRows = []; directories = []
  vi.stubGlobal('__agentmuxSpatialRow', (id: string) => spatialRows.push(id))
  vi.stubGlobal('__agentmuxSpatialDirectory', (catalog: AgentMuxSpaceCatalog) => directories.push(catalog))
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
})
afterEach(() => {
  restorePopover()
  window.localStorage.clear()
})
afterAll(() => vi.unstubAllGlobals())

function scene(count: number) {
  const base = composerConfig.workspaces[0]!
  const workspaces = Array.from({ length: count }, (_, index) => ({
    ...base, id: 'workspace-' + index, name: 'Workspace ' + index, path: base.path + '/workbench-' + index,
    branch: 'branch-' + index
  }))
  const active = workspaces[0]!, next = workspaces.at(-1)!
  // Six live presentation Sessions at the larger size, including the Workspace
  // hidden at startup and opened below.
  const sessions = [...workspaces.slice(0, Math.min(5, count - 1)), next]
    .map(workspace => ({ ...composerSession(workspace.id), workspacePath: workspace.path }))
  const tabs = Object.fromEntries(workspaces.map(workspace => {
    const tab = createWorkbenchTab('tab-' + workspace.id, { kind: 'agent', phase: 'attached',
      workspaceId: workspace.id, regionId: 'region-' + workspace.id, sessionId: workspace.id })
    return [tab.id, tab]
  }))
  const layouts = Object.fromEntries(workspaces.map(workspace => [
    workspace.id, createWorkspaceLayout('group-' + workspace.id, ['tab-' + workspace.id])
  ]))
  const extra = createWorkbenchTab('split-neighbor', { kind: 'agent', phase: 'attached',
    workspaceId: active.id, regionId: 'split-neighbor-region', sessionId: 'retained-neighbor' })
  tabs[extra.id] = extra
  const first = layouts[active.id]!, second = createWorkspaceLayout('split-group', [extra.id])
  layouts[active.id] = { ...first, root: { type: 'split', direction: 'horizontal', ratio: 0.5,
    first: first.root, second: second.root }, groups: [...first.groups, ...second.groups] }
  const drafts = { [active.id]: 'Original unsent draft' }
  useAppStore.setState({
    config: { ...composerConfig, workspaces }, loading: false, initialize: async () => () => {},
    mainSurface: 'workbench', focusView: 'list', activeWorkspaceId: active.id, workbenchSpaceSelection: null,
    projectRailOpen: false, toolsOpen: false, sessions, tabs, layouts, timelines: {},
    viewModes: Object.fromEntries(sessions.map(session => [session.id, 'terminal' as const])),
    agentComposerDrafts: drafts, prewarmTerminal: async () => {},
    scratchTopicSnapshots: {}
  })
  return { active, next, sessions, tabs, layouts, drafts }
}

it.each([4, 88])('builds only the open Tab menu among %i mounted Workspaces and moves its original Region', async count => {
  const { active, next, drafts, sessions } = scene(count)
  const move = vi.fn(useAppStore.getState().moveSessionViewToWorkspace)
  useAppStore.setState({ moveSessionViewToWorkspace: move })
  const moves = vi.spyOn(tabActions, 'moveSessionViewMenu')
  const copies = vi.spyOn(tabHandoff, 'copyableAgentSessionIdForTab')
  const layouts = vi.spyOn(tabActions, 'workbenchRegionLayoutMenuEntries')
  const counts = () => [copies.mock.calls.length, layouts.mock.calls.length, moves.mock.calls.length,
    moves.mock.results.reduce((sum, result) => sum + (result.type === 'return' ? result.value.targets.length : 0), 0)]
  await dom.render(<App />)
  expect(slots()).toHaveLength(count)
  expect(dom.container.querySelectorAll('button.workbench-tab')).toHaveLength(count + 1)
  const trigger = dom.container.querySelector<HTMLButtonElement>(`button[data-workbench-tab-id="tab-${active.id}"]`)!
  const item = (label: string) => [...document.querySelectorAll<HTMLElement>('.tab-context-menu [role="menuitem"]')]
    .find(element => element.textContent === label)!
  const open = async () => {
    await act(async () => { trigger.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    expect(item('Copy Agent Link')).toBeDefined()
    expect(item('Close Others').hasAttribute('data-disabled')).toBe(true)
    const sub = item('Move to Workspace')
    await act(async () => sub.focus())
    await dom.press('ArrowRight', {}, sub)
    expect(item(active.name)).toBeUndefined()
    expect(moves.mock.calls.length).toBeGreaterThan(0)
    expect(copies.mock.calls.length).toBeGreaterThan(0)
    expect(layouts.mock.calls.length).toBeGreaterThan(0)
    expect(new Set(moves.mock.calls.map(([input]) => input.surface.regionId))).toEqual(new Set(['region-' + active.id]))
    expect(new Set(copies.mock.calls.map(([tab]) => tab.id))).toEqual(new Set(['tab-' + active.id]))
  }
  expect(counts(), 'closed Tab actions and destinations').toEqual([0, 0, 0, 0])
  await open()
  expect(item(next.name)).toBeDefined()
  const opened = counts()
  await act(async () => useAppStore.setState(state => ({
    dirtyDocuments: { ...state.dirtyDocuments, 'unrelated-file': true },
    agentNames: { ...state.agentNames, [next.id]: 'Another Agent' }
  })))
  expect(counts(), 'unrelated edits while open').toEqual(opened)
  await dom.press('Escape', {}, item(next.name))
  expect(item('Move to Workspace')).toBeUndefined()
  moves.mockClear(); copies.mockClear(); layouts.mockClear()
  await act(async () => useAppStore.setState(({ config }) => ({ config: { ...config!,
    workspaces: config!.workspaces.map(row => row.id === next.id ? { ...row, name: 'Current destination' } : row)
  } })))
  expect(counts(), 'closed after editing the Workspace list').toEqual([0, 0, 0, 0])
  await open()
  expect(item(next.name)).toBeUndefined()
  const current = item('Current destination')
  await act(async () => current.focus())
  await dom.press('Enter', {}, current)
  expect(move).toHaveBeenCalledExactlyOnceWith('region-' + active.id, next.id)
  expect(useAppStore.getState().activeWorkspaceId).toBe(next.id)
  expect(useAppStore.getState().sessions).toBe(sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
})

it('loads only the actual requested surface and confirms it through its original public reader', async () => {
  const original = scene(4)
  // Focus observes these fixture Sessions, which the Web Preview's own directory does not contain.
  useAppStore.setState({ timelines: Object.fromEntries(original.sessions.map(({ id, control }) => [id, {
    agentSessionId: control.agentSessionId, sourceHostId: control.hostId, revision: 1, items: []
  }])) })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, top: 0, left: 0, right: 600, bottom: 400, width: 600, height: 400, toJSON: () => ({})
  })
  await dom.render(<App />)
  const originalRegion = region('region-' + original.active.id)
  const originalTerminal = terminal(original.active.id)
  expect(originalTerminal).not.toBeNull()
  expect(surfaceLoad.evaluated).toEqual([])
  expect(surfaceLoad.requests).toEqual([])

  const inspect = await parseAgentMuxCliInvocation(['app', 'inspect'])
  const focus = await parseAgentMuxCliInvocation(['app', 'focus', '--surface', 'goals'])
  expect(inspect.command.method).toBe('app.inspect')
  expect(focus.command.method).toBe('app.focus')
  const control = () => useAppStore.getState()
  const inspectPresentation = () => control().executeControl(rpcControlRequest('app.inspect', inspect.params))
  surfaceLoad.held = 'Goals'
  const navigate = rpcControlRequest('app.focus', focus.params)
  let opening!: ReturnType<ReturnType<typeof control>['executeControl']>
  await act(async () => { opening = control().executeControl(navigate) })
  expect(surfaceLoad.requests).toEqual(['Goals'])
  expect(surfaceLoad.evaluated).toEqual([])
  expect(dom.container.querySelector('[data-loading-phase="loading"]')).not.toBeNull()
  expect(await inspectPresentation()).toMatchObject({ observation: { desktop: { presentation: { state: 'pending' } } } })
  await act(async () => { surfaceLoad.release!(); await vi.dynamicImportSettled() })
  expect(dom.container.querySelector('[data-desktop-goals-view]')).not.toBeNull()
  let firstReceipt!: Awaited<typeof opening>
  await act(async () => { firstReceipt = await opening })
  expect(firstReceipt.operation).toBe('focus')
  if (firstReceipt.operation === 'focus' && firstReceipt.presentation.state !== 'main-visible') {
    expect(firstReceipt).toMatchObject({ partial: true, presentation: { state: 'pending' } })
  }
  expect(await inspectPresentation()).toMatchObject({ observation: { desktop: { presentation: { state: 'main-visible' } } } })
  await act(async () => {
    expect(await control().executeControl(rpcControlRequest('app.focus', focus.params)))
      .toMatchObject({ presentation: { state: 'main-visible' } })
  })

  const retained: Array<{ selector: string; node: Element }> = []
  for (const [surface, name, selector] of [
    ['agents', 'Focus', '[data-desktop-focus-view="list"]'],
    ['recall', 'Recall', '[data-knowledge-surface="recall"]'],
    ['survey', 'Survey', '[data-knowledge-surface="survey"]']
  ] as const) {
    await act(async () => control().setMainSurface(surface))
    await act(async () => vi.dynamicImportSettled())
    const node = dom.container.querySelector(selector)
    expect(node).not.toBeNull()
    retained.push({ selector, node: node! })
    expect(surfaceLoad.evaluated.at(-1)).toBe(name)
    expect(await inspectPresentation()).toMatchObject({ observation: { desktop: { presentation: { state: 'main-visible' } } } })
  }
  await act(async () => control().setMainSurface('workbench'))
  expect(surfaceLoad.evaluated).toEqual(['Goals', 'Focus', 'Recall', 'Survey'])
  expect(surfaceLoad.requests).toEqual(surfaceLoad.evaluated)
  for (const { selector, node } of retained) expect(dom.container.querySelector(selector)).toBe(node)
  expect(region('region-' + original.active.id)).toBe(originalRegion)
  expect(terminal(original.active.id)).toBe(originalTerminal)
  expect(control().sessions).toBe(original.sessions)
  expect(control().agentComposerDrafts).toBe(original.drafts)
})

it('isolates late and failed module loads and returns to the original workface', async () => {
  const original = scene(4)
  await dom.render(<App />)
  const originalTerminal = terminal(original.active.id)
  expect(originalTerminal).not.toBeNull()
  surfaceLoad.held = 'Survey'
  await act(async () => useAppStore.getState().setMainSurface('survey'))
  expect(dom.container.querySelector('[data-loading-phase="loading"]')).not.toBeNull()
  await act(async () => useAppStore.getState().setMainSurface('workbench'))
  await act(async () => { surfaceLoad.release!(); await vi.dynamicImportSettled() })
  expect(dom.container.querySelector('[data-knowledge-surface="survey"]')).toBeNull()
  surfaceLoad.failed = 'Goals'
  await act(async () => useAppStore.getState().setMainSurface('board'))
  expect(dom.container.querySelector('[data-loading-phase="failed"]')?.textContent).toContain('Could not open Goals')
  const back = [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Return to Space')
  expect(back).toBeDefined()
  await act(async () => back!.click())
  expect(useAppStore.getState().mainSurface).toBe('workbench')
  expect(terminal(original.active.id)).toBe(originalTerminal)
  expect(useAppStore.getState().agentComposerDrafts).toBe(original.drafts)
  expect(surfaceLoad.requests).toEqual(['Survey', 'Goals'])
})

it('mounts saved Launcher editors on first display and retains the original draft and editor', async () => {
  const original = scene(4), workspaceId = original.next.id
  const launchers = Array.from({ length: 32 }, (_, index) => createWorkbenchTab(`saved-launcher-${index}`, {
    kind: 'launcher', regionId: `saved-launcher-region-${index}`, workspaceId
  }))
  const originalLauncher = launchers[0]!, regionId = originalLauncher.layout.activeRegionId
  const draft = 'Keep the original launcher prompt'
  const prewarm = vi.fn(async () => {})
  const expectedDrafts = { ...original.drafts, [regionId]: draft }
  useAppStore.setState({ tabs: { ...original.tabs, ...Object.fromEntries(launchers.map(launcher => [launcher.id, launcher])) },
    layouts: { ...original.layouts, [workspaceId]: createWorkspaceLayout('saved-launcher-group', launchers.map(launcher => launcher.id)) },
    agentComposerDrafts: expectedDrafts, prewarmTerminal: prewarm })

  await dom.render(<App />)
  const originalTerminal = terminal(original.active.id)
  expect(region(regionId)).toBeNull()
  expect(originalTerminal).not.toBeNull()
  const editors = () => dom.container.querySelectorAll('.launch-surface')
  expect(editors()).toHaveLength(0)
  expect(prewarm).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts).toBe(expectedDrafts)

  await act(async () => useAppStore.getState().selectWorkspace(workspaceId))
  const originalRegion = region(regionId)
  const editor = originalRegion.querySelector('[aria-label="Agent prompt"]')
  expect(editor?.textContent).toBe(draft)
  expect(editors()).toHaveLength(1)
  await act(async () => useAppStore.getState().selectWorkspace(original.active.id))
  expect(terminal(original.active.id)).toBe(originalTerminal)
  await act(async () => useAppStore.getState().selectWorkspace(workspaceId))
  expect(region(regionId)).toBe(originalRegion)
  expect(originalRegion.querySelector('[aria-label="Agent prompt"]')).toBe(editor)
  expect(editors()).toHaveLength(1)
  expect(useAppStore.getState().agentComposerDrafts).toBe(expectedDrafts)
})

it('carries a previously displayed launcher into a new hidden Tab without replacing its editor', async () => {
  const { active, drafts } = scene(2)
  const regionId = 'saved-editor', workspaceId = active.id
  const place = (id: string) => ({
    tabs: { [id]: createWorkbenchTab(id, { kind: 'launcher', regionId, workspaceId }) },
    layouts: { [workspaceId]: createWorkspaceLayout('launcher-group', [id]) }
  })
  useAppStore.setState({ ...place('source'), agentComposerDrafts: { ...drafts, [regionId]: 'original input' } })
  const view = (visible: boolean) => <WorkbenchRegionOwners>
    <WorkspaceWorkbench workspaceId={workspaceId} visible={visible} />
  </WorkbenchRegionOwners>
  await dom.render(view(true))
  const editor = () => region(regionId)?.querySelector('[aria-label="Agent prompt"]')
  const original = editor()
  expect(original?.textContent).toBe('original input')
  await dom.render(view(false))
  await act(async () => useAppStore.setState(place('destination')))
  expect(editor()).toBe(original)
  await dom.render(view(true))
  expect(editor()).toBe(original)
})

function coldBrowser(id: string, workspaceId: string): BrowserWorkbenchSurface {
  return {
    id, browserId: id, regionId: 'region-' + id, kind: 'browser', workspaceId, mode: 'normal',
    navigationId: '', nativeOwnerDeferred: true, profileId: 'original-profile', viewport: 'responsive',
    url: 'https://fixture.invalid/' + id, title: 'Original ' + id, loading: false,
    canGoBack: false, canGoForward: false, error: null, driving: false, appLinkPrompt: null
  }
}

it.each([1, 64])('keeps %i restored pages addressable without building their portal trees', async count => {
  const { active, drafts } = scene(2)
  const pages = Array.from({ length: count }, (_, i) => coldBrowser('saved-' + i, active.id))
  const tabs = Object.fromEntries(pages.map(page => [page.id, createWorkbenchTab(page.id, page)]))
  const groupId = 'saved-group'
  const layout = createWorkspaceLayout(groupId, Object.keys(tabs))
  useAppStore.setState({ tabs, layouts: { [active.id]: layout } })
  const registrations = vi.spyOn(HTMLElement.prototype, 'addEventListener')
  const portalListeners = () => registrations.mock.contexts.filter(node =>
    node instanceof HTMLElement && node.matches('.retained-workbench-view, .retained-workbench-region')).length
  const restore = vi.spyOn(api.browser, 'restore')
  await dom.render(<WorkspaceWorkbench workspaceId={active.id} visible={false} />)
  const page = pages.at(-1)!
  const target = { kind: 'region' as const, displayWorkspaceId: active.id, groupId, tabId: page.id, regionId: page.regionId }
  expect(useAppStore.getState().tabs).toBe(tabs)
  expect(useAppStore.getState().layouts[active.id]).toBe(layout)
  expect(portalListeners()).toBe(0)
  expect(dom.container.querySelectorAll('[data-workbench-region-id]')).toHaveLength(0)
  expect(originalWorkbenchHost(target)).toBeNull()

  // An independent window can request an original Region before Space ever selected it.
  const request = awaitOriginalWorkbenchHost(target)
  const cancelled = new AbortController()
  const interrupted = awaitOriginalWorkbenchHost(target, cancelled.signal)
  cancelled.abort()
  await expect(interrupted).rejects.toThrow('observation ended')
  const changed = vi.fn()
  const unsubscribe = subscribeWorkbenchWindows(changed)
  try {
    await dom.render(<WorkspaceWorkbench workspaceId={active.id} visible={false} windowTargets={[{ windowId: 'window', target }]} />)
    expect(changed).not.toHaveBeenCalled()
  } finally { unsubscribe() }
  const entry = originalWorkbenchHost(target)
  expect(entry).not.toBeNull()
  expect(await request).toBe(entry)
  const first = region(page.regionId)
  expect(entry!.host.contains(first)).toBe(true)
  await dom.render(<WorkspaceWorkbench workspaceId={active.id} visible={false} />)
  expect(region(page.regionId)).toBe(first)
  expect(portalListeners()).toBeGreaterThan(0)
  expect(dom.container.querySelectorAll('[data-workbench-region-id]')).toHaveLength(1)
  expect(surfaceLoad.requests).not.toContain('Browser')
  expect(restore).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
})

it('loads only the original cold Browser being displayed and keeps its native owner on return', async () => {
  const original = scene(4)
  const first = original.next
  const parkedWorkspace = Object.keys(original.layouts).find(id => id !== original.active.id && id !== first.id)!
  const browser = coldBrowser('cold-browser', first.id)
  const otherBrowser = coldBrowser('parked-browser', parkedWorkspace)
  const tabs = { ...original.tabs, 'cold-browser-tab': createWorkbenchTab('cold-browser-tab', browser),
    'parked-browser-tab': createWorkbenchTab('parked-browser-tab', otherBrowser) }
  useAppStore.setState({ tabs, layouts: { ...original.layouts,
    [first.id]: createWorkspaceLayout('browser-group', ['cold-browser-tab']),
    [parkedWorkspace]: createWorkspaceLayout('parked-browser-group', ['parked-browser-tab']) } })
  const { nativeOwnerDeferred: _, ...page } = browser
  const restore = vi.spyOn(api.browser, 'restore').mockResolvedValue({ ...page, navigationId: 'real-navigation' })
  const preview = vi.spyOn(api.browser, 'getRecoveryPreview').mockResolvedValue({ status: 'missing' })
  try {
    surfaceLoad.held = 'Browser'
    await dom.render(<App />)
    expect(region(browser.regionId)).toBeNull()
    expect(surfaceLoad.requests).not.toContain('Browser')
    expect(restore).not.toHaveBeenCalled()
    await act(async () => useAppStore.getState().selectWorkspace(first.id))
    expect(region(browser.regionId).querySelector('[data-browser-module-pending]')).not.toBeNull()
    expect(restore).not.toHaveBeenCalled()
    await act(async () => { surfaceLoad.release!(); await vi.dynamicImportSettled() })
    expect(region(browser.regionId).querySelector('[data-browser-surface="cold-browser"]')).not.toBeNull()
    expect(restore).toHaveBeenCalledExactlyOnceWith(browser.id, {
      workspaceId: first.id, profileId: browser.profileId, mode: browser.mode, viewport: browser.viewport
    })
    expect(region(otherBrowser.regionId)).toBeNull()
    await act(async () => useAppStore.getState().selectWorkspace(original.active.id))
    await act(async () => useAppStore.getState().selectWorkspace(first.id))
    expect(region(browser.regionId).querySelector('[data-browser-surface="cold-browser"]')).not.toBeNull()
    expect(restore).toHaveBeenCalledTimes(1)
    expect(surfaceLoad.requests.filter(item => item === 'Browser')).toEqual(['Browser'])
    expect(useAppStore.getState().agentComposerDrafts).toBe(original.drafts)
  } finally {
    restore.mockRestore()
    preview.mockRestore()
  }
})

it('puts Browser module failure and recovery in the actual secondary occurrence', async () => {
  const original = scene(4)
  const tab = coldBrowser('secondary-browser', original.active.id)
  const stageHostId = 'secondary-browser-stage'
  const location = { displayWorkspaceId: original.next.id, groupId: 'secondary-group', tabId: 'secondary-tab', regionId: tab.regionId }
  const presentation = {
    stageHostId, visible: true, active: true, yieldToFocusRing: false,
    occurrence: { presentationId: stageHostId, location },
    target: { hostId: stageHostId, visible: true, active: true, surface: 'space' as const, reference: location }
  }
  surfaceLoad.failed = 'Browser'
  await dom.render(<><div id={stageHostId} /><BrowserRegionContent tab={tab} visible={false} presentations={[presentation]} /></>)
  const host = dom.container.querySelector('#' + stageHostId)!
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not open browser controls')
  expect(surfaceLoad.requests).toEqual(['Browser'])
  surfaceLoad.failed = ''
  surfaceLoad.held = 'Browser'
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click())
  expect(host.querySelector('[role="status"]')?.textContent).toContain('Opening browser controls')
  expect(surfaceLoad.requests).toEqual(['Browser', 'Browser'])
})

it('keeps documentation dismissal and original opener independent of body loading', async () => {
  const original = scene(4)
  const before = parseRendererPerformanceSnapshot(rendererPerformance.snapshot()).surfaceModules!.documentation
  surfaceLoad.held = 'Documentation'
  await dom.render(<App />)
  expect(surfaceLoad.evaluated).not.toContain('Documentation')
  const opener = dom.container.querySelector<HTMLButtonElement>('[data-documentation-open]')!
  expect(opener).not.toBeNull()
  const close = () => document.querySelector<HTMLButtonElement>('button[aria-label="Close documentation"]')
  const dialog = () => close()?.closest('[role="dialog"]')
  await act(async () => { opener.focus(); opener.click() })
  expect(dialog()?.textContent).toContain('Opening documentation')
  const firstRelease = surfaceLoad.release!
  await act(async () => close()!.click())
  await act(async () => { firstRelease(); await vi.dynamicImportSettled() })
  expect(close()).toBeNull()
  await vi.waitFor(() => expect(document.activeElement).toBe(opener))
  expect(useAppStore.getState().agentComposerDrafts).toBe(original.drafts)

  surfaceLoad.failed = 'Documentation'
  await act(async () => { opener.focus(); opener.click() })
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain('Could not open documentation')
  await act(async () => close()!.click())
  surfaceLoad.held = surfaceLoad.failed = ''
  await act(async () => { opener.focus(); opener.click(); await vi.dynamicImportSettled() })
  expect(document.querySelector('[data-documentation-search]')).not.toBeNull()
  const snapshot = rendererPerformance.snapshot()
  const after = parseRendererPerformanceSnapshot(snapshot).surfaceModules!.documentation
  expect(after.requested - before.requested).toBe(3)
  expect(after.abandoned - before.abandoned).toBe(1)
  expect(after.failed.count - before.failed.count).toBe(1)
  expect(after.loaded.count - before.loaded.count).toBe(1)
  expect(after.loaded.totalMs).toBeGreaterThanOrEqual(before.loaded.totalMs)
  const { surfaceModules: _, ...priorObservation } = snapshot
  expect(parseRendererPerformanceSnapshot(priorObservation)).not.toHaveProperty('surfaceModules')
})

it('keeps Cluster metadata discoverable while the requested Settings pane is prepared', async () => {
  const original = scene(4)
  const read = () => parseRendererPerformanceSnapshot(rendererPerformance.snapshot()).surfaceModules!
  const before = read()
  await dom.render(<App />)
  expect(read()['settings-node']).toEqual(before['settings-node'])
  expect(dom.container.querySelector('[data-cluster-page="node"]')).toBeNull()
  const request = await parseAgentMuxCliInvocation(['app', 'focus', '--settings-section', 'network-node'])
  expect(request.command.method).toBe('app.focus')
  await act(async () => {
    void useAppStore.getState().executeControl(rpcControlRequest('app.focus', request.params))
  })
  await act(async () => vi.dynamicImportSettled())
  expect(dom.container.querySelector('[data-cluster-page="node"]')).not.toBeNull()
  const after = read()
  expect(after['settings-node'].loaded.count - before['settings-node'].loaded.count).toBe(1)
  expect(after['settings-devices']).toEqual(before['settings-devices'])
  expect(after['settings-mesh']).toEqual(before['settings-mesh'])
  expect(after['settings-quick']).toEqual(before['settings-quick'])
  expect(useAppStore.getState().agentComposerDrafts).toBe(original.drafts)
})

it('keeps later Settings focus when a cold Quick detail becomes ready', async () => {
  scene(4)
  await dom.render(<App />)
  const settings = dom.container.querySelector<HTMLButtonElement>('[data-settings-section="overview"]')!
  expect(settings).not.toBeNull()
  await act(async () => settings.click())
  const search = dom.container.querySelector<HTMLInputElement>('[aria-label="Search settings"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Share a device')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const result = dom.container.querySelector<HTMLButtonElement>('[data-settings-search-result="remote-execution:mesh-share"]')!
  expect(result).not.toBeNull()
  surfaceLoad.held = 'Quick'
  await act(async () => { result.focus(); result.click() })
  expect(dom.container.querySelector('[data-settings-editor-state="loading"]')).not.toBeNull()
  const later = dom.container.querySelector<HTMLButtonElement>('[aria-label="Settings section"]')!
  expect(later).not.toBe(document.activeElement)
  await act(async () => later.focus())
  expect(document.activeElement).toBe(later)
  await act(async () => { surfaceLoad.release!(); await vi.dynamicImportSettled() })
  expect(dom.container.querySelector('[data-quick-view="mesh-share"]')).not.toBeNull()
  expect(document.activeElement).toBe(later)
})

it.each([4, 88])('limits App spatial directory comparisons to the changed presentation among %i Workspaces', async count => {
  const original = scene(count), watched = original.sessions.at(-1)!, unrelated = composerSession('outside-directory')
  surfaceLoad.held = 'Survey'
  useAppStore.setState({ mainSurface: 'survey', sessions: [...original.sessions, unrelated] })
  await dom.render(<App />)
  const current = () => directories.at(-1)?.regions.find(region => region.regionId === 'region-' + watched.id)
  expect(current()).toMatchObject({ agentSessionId: watched.id, runId: watched.control.run.runId })
  const replace = async (id: string, update: (row: typeof watched) => SessionSnapshot) => {
    const { sessions } = useAppStore.getState(), row = sessionPresentationById(sessions).get(id)
    if (row?.kind !== 'agent') throw Error('Expected the original Agent presentation')
    await act(async () => useAppStore.setState({ sessions: replaceSessionPresentation(sessions, row, update(row)) }))
  }
  const initial = directories.length
  spatialRows = []
  for (let i = 0; i < 8; i++) await act(async () => useAppStore.setState({ agentNames: { unrelated: 'Name ' + i } }))
  expect.soft(spatialRows, 'Unrelated Store writes').toHaveLength(0)
  spatialRows = []
  await replace(unrelated.id, row => ({ ...row, workspacePath: row.workspacePath + '/elsewhere' }))
  expect.soft(spatialRows, 'Unprojected replacement').toHaveLength(0)
  spatialRows = []
  for (let i = 0; i < 8; i++) await replace(watched.id, row => ({ ...row, updatedAt: row.updatedAt + 1, latestOutputBytes: i + 1 }))
  expect.soft(spatialRows, 'Eight clock/output replacements').toHaveLength(8)
  expect(new Set(spatialRows)).toEqual(new Set([watched.id]))
  expect(directories).toHaveLength(initial)
  spatialRows = []
  const batch = useAppStore.getState().sessions.slice().reverse().map(row => ({ ...row }))
  await act(async () => useAppStore.setState({ sessions: batch }))
  expect(new Set(spatialRows)).toEqual(new Set([...Object.keys(original.layouts), 'retained-neighbor']))
  expect(directories).toHaveLength(initial)
  const groups = [{ groupId: 'current-projects', name: 'Current projects', projectIds: [original.active.id] }]
  await act(async () => useAppStore.setState({ projectGroups: groups }))
  expect(directories.at(-1)?.projectGroups).toEqual(groups)
  await replace(watched.id, row => ({ ...row, control: { ...row.control, run: { runId: 'next-run' } } }))
  expect(current()?.runId).toBe('next-run')
  await replace(watched.id, row => ({ ...row, hostId: 'next-host', control: { ...row.control, hostId: 'next-host' } }))
  expect(current()?.execution?.hostId).toBe('next-host')
  await replace(watched.id, row => ({ ...row, workspacePath: row.workspacePath + '/current' }))
  expect(current()?.execution?.cwd).toBe(watched.workspacePath + '/current')
  await act(async () => useAppStore.setState({ mainSurface: 'workbench' }))
  const hidden = directories.length
  spatialRows = []
  await act(async () => useAppStore.setState({ projectGroups: [] }))
  await replace(watched.id, row => ({ ...row, control: { ...row.control, agentSessionId: 'revealed-agent' } }))
  expect(spatialRows).toHaveLength(0)
  expect(directories).toHaveLength(hidden)
  await act(async () => useAppStore.setState({ mainSurface: 'survey' }))
  expect(current()?.agentSessionId).toBe('revealed-agent')
  expect(directories.at(-1)?.projectGroups).toEqual([])
  expect(useAppStore.getState().agentComposerDrafts).toBe(original.drafts)
})

it('keeps interleaved spatial directory snapshots, duplicate presentations and exact Runtime bindings distinct', () => {
  const original = scene(4), row = original.sessions[0]!
  const state = useAppStore.getState(), select = createSpatialSessionSelector(state.tabs)
  const first = select(state)
  const duplicate = { ...row, workspacePath: row.workspacePath + '/shadow' }
  const duplicateRows = [duplicate, ...state.sessions]
  expect(select({ sessions: duplicateRows })).toBe(first)
  expect(select({ sessions: replaceSessionPresentation(duplicateRows, duplicate, row) })).toBe(first)
  const catalog = spatialCatalog(state, []), id = 'region-' + row.id
  const originalSpatialGraph = { ...catalog, layouts: state.layouts, resources: {},
    tabLayouts: Object.fromEntries(Object.values(state.tabs).map(tab => [tab.id, tab.layout])),
    regions: catalog.regions.map(region => region.regionId === id
      ? { ...region, execution: { ...region.execution!, runtimeId: 'original-runtime' } } : region) }
  const runtime = (sessions: SessionSnapshot[]) => spatialCatalog({ ...state, sessions, originalSpatialGraph }, [])
    .regions.find(region => region.regionId === id)?.execution?.runtimeId
  const moved = replaceSessionPresentation(duplicateRows, row, { ...row, control: { ...row.control, hostId: 'other-control-host' } })
  const second = select({ sessions: moved })
  expect(second).not.toBe(first)
  expect(runtime(duplicateRows)).toBe('original-runtime')
  expect(runtime(moved)).toBeUndefined()
  expect(select(state)).toBe(first)
  expect(select({ sessions: moved })).toBe(second)
  expect(select({ sessions: [] })).not.toBe(second)
  const empty = createSpatialSessionSelector({})
  expect(empty(state)).toBe(empty({ sessions: [] }))
})

it.each([4, 88])('only observes global window controls in the current owner among %i mounted Workspaces', async count => {
  const original = scene(count)
  await dom.render(<App />)
  const retained = slots()
  expect(retained).toHaveLength(count)
  expect(retained.map(slot => slot.querySelectorAll('.pane-tabbar--chrome-owner').length)).toEqual(Array(count).fill(1))
  const firstSlot = retained.find(slot => slot.dataset.workspaceId === original.active.id)!
  const nextSlot = retained.find(slot => slot.dataset.workspaceId === original.next.id)!
  expect(firstSlot.dataset.visible).toBe('true')
  expect(nextSlot.dataset.visible).toBe('false')
  const originalRegion = region('region-' + original.active.id)
  const originalPane = originalRegion.querySelector('.agent-surface')
  const originalTerminal = terminal(original.active.id)
  const nextTerminal = terminal(original.next.id)
  const originalSplit = firstSlot.querySelector('.pane-split')
  expect(originalPane).not.toBeNull()
  expect(originalTerminal).not.toBeNull()
  expect(nextTerminal).not.toBeNull()
  expect(originalSplit).not.toBeNull()
  expect(dom.container.querySelectorAll('[data-test-terminal]')).toHaveLength(original.sessions.length)
  expect(checks).toBeGreaterThan(0)

  const chromeCount = retained.reduce((sum, slot) => sum + slot.querySelectorAll(chromeSelector).length, 0)
  checks = 0
  for (let index = 0; index < 8; index++) await act(async () => {
    useAppStore.setState({ agentNames: { unrelated: 'Other agent ' + index } })
  })
  expect.soft(chromeCount, 'Mounted leading chrome instances').toBe(1)
  expect.soft(checks, 'The actual chrome selector runs once per unrelated Store write').toBe(8)
  expect(firstSlot.querySelector('.breadcrumbs')?.textContent).toBe('branch-0')

  await act(async () => useAppStore.getState().selectWorkspace(original.next.id))
  expect(firstSlot.dataset.visible).toBe('false')
  expect(firstSlot.querySelector(chromeSelector)).toBeNull()
  expect(nextSlot.dataset.visible).toBe('true')
  expect(nextSlot.querySelector('.breadcrumbs')?.textContent).toBe(original.next.branch)
  expect(terminal(original.next.id)).toBe(nextTerminal)
  await act(async () => useAppStore.getState().selectWorkspace(original.active.id))
  expect(firstSlot.querySelector('.breadcrumbs')?.textContent).toBe('branch-0')
  const toggle = firstSlot.querySelector<HTMLButtonElement>('[data-project-rail-toggle]')!
  expect(toggle).not.toBeNull()
  await act(async () => toggle.click())
  expect(useAppStore.getState().projectRailOpen).toBe(true)
  expect(region('region-' + original.active.id)).toBe(originalRegion)
  expect(originalRegion.querySelector('.agent-surface')).toBe(originalPane)
  expect(terminal(original.active.id)).toBe(originalTerminal)
  expect(firstSlot.querySelector('.pane-split')).toBe(originalSplit)
  expect(useAppStore.getState().sessions).toBe(original.sessions)
  expect(useAppStore.getState().tabs).toBe(original.tabs)
  expect(useAppStore.getState().layouts).toBe(original.layouts)
  expect(useAppStore.getState().agentComposerDrafts).toBe(original.drafts)
})

it('only observes window controls in the original workface of a Mote conversation', async () => {
  const { active } = scene(4)
  const topic = moteTopic('launcher:chrome-cost', 'Original Mote', true)
  const scope = { workspace: active, topic, rootPath: topic.directoryPath, floating: false,
    selectTab() {}, selectReference: () => false }
  const render = (presentation: 'conversation' | 'workface') => dom.render(
    <MoteWorkfaceContext.Provider value={{ ...scope, presentation }}>
      <WorkspaceWorkbench workspaceId={active.id} visible />
    </MoteWorkfaceContext.Provider>
  )
  await render('workface')
  const header = dom.container.querySelector<HTMLElement>('.pane-tabbar--chrome-owner')!
  const originalTerminal = terminal(active.id)
  expect(header.hidden).toBe(false)
  expect(header.querySelector(chromeSelector)).not.toBeNull()
  expect(originalTerminal).not.toBeNull()
  const trigger = header.querySelector<HTMLButtonElement>('button.workbench-tab')!
  await act(async () => { trigger.dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true })) })
  const menu = document.querySelector('.tab-context-menu')!
  expect(menu).not.toBeNull()
  expect(document.body.style.pointerEvents).toBe('none')
  await render('conversation')
  expect(header.hidden).toBe(true)
  expect.soft(menu.isConnected).toBe(false)
  expect.soft(document.body.style.pointerEvents).not.toBe('none')
  expect.soft(header.querySelector(chromeSelector)).toBeNull()
  checks = 0
  await act(async () => useAppStore.setState({ agentNames: { unrelated: 'Other Agent' } }))
  expect(checks).toBe(0)
  expect(terminal(active.id)).toBe(originalTerminal)
  await render('workface')
  expect(header.hidden).toBe(false)
  expect(header.querySelector('button.workbench-tab')).toBe(trigger)
  expect(trigger.dataset.state).toBe('closed')
  expect(header.querySelector('[data-project-rail-toggle]')).not.toBeNull()
  expect(terminal(active.id)).toBe(originalTerminal)
})

it.each([4, 88])('projects layout only after relevant facts change among %i mounted Workspaces', async count => {
  const { active, sessions, drafts } = scene(count)
  await dom.render(<App />)
  const retained = slots()
  expect(retained).toHaveLength(count)
  expect(new Set(layoutCalls)).toEqual(new Set(retained.map(slot => slot.dataset.workspaceId)))
  const originalRegion = region('region-' + active.id)
  const originalTerminal = terminal(active.id)
  expect(originalRegion).not.toBeNull()
  expect(originalTerminal).not.toBeNull()
  const originalLayout = useAppStore.getState().layouts[active.id]
  expect(originalLayout?.groups.map(group => group.id)).toEqual(['group-' + active.id, 'split-group'])

  layoutCalls = []
  await act(async () => useAppStore.setState({ selectedDemandId: 'other-goal' }))
  await act(async () => useAppStore.setState(state => ({ spatialRequests: {
    ...state.spatialRequests, 'other-request': { requestId: 'other-request', inputDigest: 'original-operation',
      operation: 'space.mv', tabId: 'other-tab', regionId: 'other-region',
      agentSessionId: 'other-session', createAgent: false, target: { zoneId: 'other-zone' } }
  } })))
  await act(async () => useAppStore.setState({ mainSurface: 'board' }))
  await act(async () => useAppStore.setState({ mainSurface: 'workbench' }))
  expect(layoutCalls.length, 'Unrelated navigation facts must not derive any Workbench layout').toBe(0)

  const choice = { displayWorkspaceId: active.id, groupId: 'split-group', tabId: 'split-neighbor', regionId: 'split-neighbor-region' }
  await act(async () => {
    expect(useAppStore.getState().selectMainRegion(choice)).toBe(true)
  })
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({
    workspaceId: active.id, groupId: choice.groupId, tabId: choice.tabId, regionId: choice.regionId
  })
  expect(new Set(layoutCalls), 'The actual selection reaches only the matching object projector').toEqual(new Set([active.id]))
  expect(useAppStore.getState().layouts[active.id]).toBe(originalLayout)

  layoutCalls = []
  const added = createWorkbenchTab('new-original-tab', { kind: 'agent', phase: 'attached',
    workspaceId: active.id, regionId: 'new-original-region', sessionId: 'new-original-agent' })
  await act(async () => useAppStore.setState(state => {
    const layout = state.layouts[active.id]!
    return { tabs: { ...state.tabs, [added.id]: added }, layouts: { ...state.layouts, [active.id]: {
      ...layout, groups: layout.groups.map(group => group.id === choice.groupId ? { ...group, tabOrder: [...group.tabOrder, added.id] } : group)
    } } }
  }))
  expect(layoutCalls).toContain(active.id)
  expect(dom.container.querySelector(`button[data-workbench-tab-id="${added.id}"]`)).not.toBeNull()
  expect(region('region-' + active.id)).toBe(originalRegion)
  expect(terminal(active.id)).toBe(originalTerminal)
  expect(useAppStore.getState().sessions).toBe(sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
})

it('commits all original Tab actions together on the first menu frame', async () => {
  const { active } = scene(4)
  useAppStore.setState({ agentNames: { [active.id]: 'Original Agent' } })
  const frames: string[][] = []
  const readyAtOpen: boolean[] = []
  const copies = vi.spyOn(tabHandoff, 'copyableAgentSessionIdForTab')
  const layouts = vi.spyOn(tabActions, 'workbenchRegionLayoutMenuEntries')
  await dom.render(<Profiler id="tab" onRender={() => {
    if (document.querySelector('button.workbench-tab[data-state="open"]')) {
      readyAtOpen.push(copies.mock.calls.some(([tab]) => tab.id === 'tab-' + active.id))
    }
    const menu = document.querySelector('.tab-context-menu')
    if (menu) frames.push([...menu.querySelectorAll('[role="menuitem"]:not([data-disabled])')].map(row => row.textContent!))
  }}><App /></Profiler>)
  const trigger = dom.container.querySelector<HTMLButtonElement>(`button[data-workbench-tab-id="tab-${active.id}"]`)!
  await act(async () => { trigger.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
  expect(frames[0]).toEqual(expect.arrayContaining(['Rename tab and agent', 'Copy Agent Link', 'Link to Workspace / Group', 'Move to Workspace']))
  expect(layouts.mock.calls[0]?.[0].regionCount).toBe(1)
  expect(readyAtOpen[0], 'original Tab actions must be ready when the trigger first opens').toBe(true)
})

it('returns keyboard dismissal to the original Tab without moving its strip or stealing rename focus', async () => {
  const { active } = scene(4)
  useAppStore.setState({ agentNames: { [active.id]: 'Original Agent' } })
  await dom.render(<WorkspaceWorkbench workspaceId={active.id} visible />)
  const trigger = dom.container.querySelector<HTMLButtonElement>(`button[data-workbench-tab-id="tab-${active.id}"]`)!
  const strip = trigger.closest<HTMLElement>('.pane-tabbar__tabs')!
  strip.scrollLeft = 64
  const open = async () => {
    await act(async () => trigger.focus())
    await dom.press('F10', { shiftKey: true }, trigger)
    const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Rename tab and agent')!
    expect(rename).toBeDefined()
    await act(async () => rename.focus())
    return rename
  }
  const first = await open()
  const focus = vi.spyOn(trigger, 'focus')
  await dom.press('Escape', {}, first)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(document.activeElement).toBe(trigger)
  expect(focus).toHaveBeenCalledWith({ preventScroll: true })
  expect(strip.scrollLeft).toBe(64)
  const dismissed = await open()
  const neighbor = dom.container.querySelector<HTMLButtonElement>('button[data-workbench-tab-id="split-neighbor"]')!
  focus.mockClear()
  act(() => { dismissed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  await act(async () => { neighbor.focus(); await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(document.activeElement).toBe(neighbor)
  expect(focus).not.toHaveBeenCalled()
  const second = await open()
  focus.mockClear()
  await dom.press('Enter', {}, second)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  const editor = trigger.querySelector('input')!
  expect(editor.value).toBe('Original Agent')
  expect(document.activeElement).toBe(editor)
  expect(focus).not.toHaveBeenCalled()
  expect(strip.scrollLeft).toBe(64)
})

async function showTabName(trigger: HTMLButtonElement) {
  const dragHelp = trigger.getAttribute('aria-describedby')
  expect(dragHelp).toBeTruthy()
  await act(async () => {
    trigger.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 340))
  })
  const tooltip = document.querySelector<HTMLElement>('.workbench-tab-name-tooltip')!
  expect(tooltip).not.toBeNull()
  expect(trigger.getAttribute('aria-describedby')).toBe(dragHelp + ' ' + tooltip.id)
  return tooltip
}

it.each(['owner', 'projection'] as const)('hides the actual %s Tab tooltip and restores the original rename editor after menu selection', async ownership => {
  const { active, drafts } = scene(4)
  useAppStore.setState({ agentNames: { [active.id]: 'Original Agent' } })
  const render = (visible: boolean) => dom.render(<WorkspaceWorkbench workspaceId={active.id} viewOwnership={ownership} visible={visible} />)
  await render(true)
  const selector = `button[data-workbench-tab-id="tab-${active.id}"]`
  const trigger = dom.container.querySelector<HTMLButtonElement>(selector)!
  const tooltip = await showTabName(trigger)
  expect(tooltip.textContent).toContain('Original Agent')
  await render(false)
  expect(tooltip.isConnected).toBe(false)
  expect(dom.container.querySelector(selector)).toBe(trigger)
  await render(true)
  await act(async () => { trigger.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
  const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Rename tab and agent')!
  expect(rename).toBeDefined()
  await act(async () => rename.click())
  const input = trigger.querySelector<HTMLInputElement>('input')!
  expect(input.value).toBe('Original Agent')
  expect(document.activeElement).toBe(input)
  await dom.press('Escape', {}, input)
  expect(trigger.querySelector('input')).toBeNull()
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
})

it('withdraws the original Tab tooltip when Focus takes over its content', async () => {
  const { active, drafts } = scene(4), id = active.id
  await dom.render(<App />)
  const trigger = dom.container.querySelector<HTMLButtonElement>(`button[data-workbench-tab-id="tab-${id}"]`)!
  const original = terminal(id)
  expect(original).not.toBeNull()
  const tooltip = await showTabName(trigger)
  await act(async () => {
    useAppStore.getState().focusRegion(id, 'tab-' + id, 'region-' + id, 'pointer', 'group-' + id)
    useAppStore.getState().setMainSurface('agents')
  })
  await act(async () => { await vi.dynamicImportSettled() })
  expect(dom.container.querySelector('.focused-tab-workspace')?.contains(original)).toBe(true)
  expect(trigger.isConnected).toBe(true)
  expect(tooltip.isConnected).toBe(false)
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
})

it('cancels a pending touch menu when the workbench leaves, even across an immediate return', async () => {
  const { active: { id }, drafts } = scene(4)
  const render = (visible: boolean) => dom.render(<WorkspaceWorkbench workspaceId={id} visible={visible} />)
  await render(true)
  const selector = `button[data-workbench-tab-id="tab-${id}"]`
  const trigger = dom.container.querySelector<HTMLButtonElement>(selector)!
  const control = useAppStore.getState().sessions.find(session => session.id === id)!.control
  const press = () => act(() => {
    trigger.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true, cancelable: true, isPrimary: false }))
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    press()
    await render(false)
    await render(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(dom.container.querySelector(selector)).toBe(trigger)
    expect(useAppStore.getState().sessions.find(session => session.id === id)!.control).toBe(control)
    expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
    expect(trigger.dataset.state).toBe('closed')
    expect(document.querySelector('.tab-context-menu')).toBeNull()
    expect(document.body.style.pointerEvents).not.toBe('none')

    // The same gesture on the active original must still open the real menu.
    press()
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(document.querySelector('.tab-context-menu')).not.toBeNull()
  } finally { vi.useRealTimers() }
})

it('dismisses the keyboard Tab menu when Focus takes over the same terminal', async () => {
  const { active: { id }, drafts, sessions } = scene(4)
  await dom.render(<App />)
  const selector = `button[data-workbench-tab-id="tab-${id}"]`
  const trigger = dom.container.querySelector<HTMLButtonElement>(selector)!
  const original = terminal(id)
  expect(original).not.toBeNull()
  await act(async () => trigger.focus())
  await dom.press('F10', { shiftKey: true }, trigger)
  const menu = document.querySelector('.tab-context-menu')!
  expect(menu).not.toBeNull()
  expect(document.body.style.pointerEvents).toBe('none')
  const focus = vi.spyOn(trigger, 'focus')
  await act(async () => {
    useAppStore.getState().focusRegion(id, 'tab-' + id, 'region-' + id, 'pointer', 'group-' + id)
    useAppStore.getState().setMainSurface('agents')
  })
  await act(async () => { await vi.dynamicImportSettled() })
  expect(dom.container.querySelector('.focused-tab-workspace')?.contains(original)).toBe(true)
  expect(trigger.isConnected).toBe(true)
  expect.soft(menu.isConnected).toBe(false)
  expect.soft(document.body.style.pointerEvents).not.toBe('none')
  const target = region('region-' + id)
  expect(target.contains(original)).toBe(true)
  await act(async () => target.focus())
  expect.soft(document.activeElement === target).toBe(true)
  expect(focus).not.toHaveBeenCalled()
  await act(async () => useAppStore.getState().setMainSurface('workbench'))
  expect(trigger.dataset.state).toBe('closed')
  expect(dom.container.querySelector(selector)).toBe(trigger)
  expect(terminal(id)).toBe(original)
  expect(useAppStore.getState().sessions.find(session => session.id === id)?.control).toEqual(sessions[0]!.control)
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
})

it('keeps the next keyboard opening when the previous Tab menu closes late', async () => {
  const { active: { id } } = scene(4)
  await dom.render(<App />)
  const trigger = dom.container.querySelector<HTMLButtonElement>(`button[data-workbench-tab-id="tab-${id}"]`)!
  await act(async () => trigger.focus())
  await dom.press('F10', { shiftKey: true }, trigger)
  const first = document.querySelector('.tab-context-menu')!
  expect(first).not.toBeNull()
  // Commit each navigation before Radix runs the first menu's deferred close autofocus.
  act(() => useAppStore.getState().setMainSurface('agents'))
  expect(first.isConnected).toBe(false)
  act(() => useAppStore.getState().setMainSurface('workbench'))
  act(() => {
    trigger.focus()
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  const second = document.querySelector<HTMLElement>('.tab-context-menu')!
  expect(second).not.toBeNull()
  expect(second.contains(document.activeElement)).toBe(true)
  await dom.press('Escape', {}, second)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(document.activeElement === trigger).toBe(true)
})
