import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { emptyNotebookState, applyNotebookChange } from '@agentmux/core/notebook-catalog'
import { changeNotebook, useNotebookLibrary } from '../src/renderer/src/lib/notebook-library'
// @vitest-environment happy-dom
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readStyleSheet } from './helpers/styles.js'
import { AgentMuxSpatialStateStore } from '../../../packages/core/src/spatial-state'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { act } from 'react'
import { createPortal } from 'react-dom'
import { GlobalSurveySurface } from '../src/renderer/src/components/GlobalSurveySurface'
import { GlobalRecallSurface } from '../src/renderer/src/components/GlobalRecallSurface'
import { WorkbenchDocumentContext } from '../src/renderer/src/lib/workbench-document'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core'
import type { KnowledgeTopic, TopicKnowledgeWrite, TopicMethod, TopicParams, TopicResult } from '@agentmux/core/control'
import type { BrowserSnapshot } from '../src/shared/contracts'
import { browserProfiles } from '../src/renderer/src/lib/browser-profiles'
import { workspaceFileFormat } from '@agentmux/editor-extensions/catalog'
import type { SurfaceMemoryCollectionInput } from '../src/renderer/src/lib/surface-memory-budget-candidates'


vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
// Use the installed browser PanelGroup, whose child registration effects are absent in its Node build.
vi.mock('react-resizable-panels', async () => {
  const { createRequire } = await import('node:module')
  return createRequire(import.meta.url)('../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.cjs.js')
})
// Native calls are instrumented; the real App, Store, Workbench, Region portal and BrowserPane run.
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: (props: { session: { id: string }; visible?: boolean }) => <div data-terminal-probe={props.session.id} data-visible={props.visible}><textarea defaultValue="Original terminal input" /></div> }))
vi.mock('../src/renderer/src/components/EditorPane', () => ({ EditorPane: (props: { surface: { path: string }; preview?: import('react').ReactNode }) => workspaceFileFormat(props.surface.path).sourcePreview === 'note' && props.preview ? props.preview : <textarea data-file-probe defaultValue="Original file input" /> }))
const observation = vi.hoisted(() => ({
  catalogUnavailable: false,
  titlebars: { survey: 0, recall: 0 },
  survey: [] as Parameters<typeof import('../src/renderer/src/components/GlobalSurveySurface').GlobalSurveySurface>[0][],
  memory: [] as { input: SurfaceMemoryCollectionInput; candidates: { id: string; kind: string; visible: boolean; navigationContextActive: boolean }[] }[],
  stages: [] as { stage: HTMLElement; host: string | null; update: () => void; stopped: boolean }[]
}))
vi.mock('../src/renderer/src/components/KnowledgeSurfaceWindow', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/renderer/src/components/KnowledgeSurfaceWindow')>()
  return { ...actual, KnowledgeSurfaceTitlebar: (props: Parameters<typeof actual.KnowledgeSurfaceTitlebar>[0]) => {
    observation.titlebars[props.surface]++
    return <actual.KnowledgeSurfaceTitlebar {...props} />
  } }
})
vi.mock('../src/renderer/src/components/GlobalSurveySurface', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/renderer/src/components/GlobalSurveySurface')>()
  return { ...actual, GlobalSurveySurface: (props: Parameters<typeof actual.GlobalSurveySurface>[0]) => {
    observation.survey.push(props); return <actual.GlobalSurveySurface {...props} catalog={observation.catalogUnavailable ? { spaces: [], zones: [], bindings: [], tabs: [], regions: [], locations: [] } : props.catalog} />
  } }
})
vi.mock('../src/renderer/src/lib/surface-memory-budget-candidates', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/renderer/src/lib/surface-memory-budget-candidates')>()
  return { ...actual, collectSurfaceMemoryCandidates: (input: SurfaceMemoryCollectionInput) => {
    const candidates = actual.collectSurfaceMemoryCandidates(input)
    observation.memory.push({ input, candidates }); return candidates
  } }
})

vi.mock('@floating-ui/dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@floating-ui/dom')>()
  return { ...actual, autoUpdate: (...args: Parameters<typeof actual.autoUpdate>) => {
    const [reference, backing, update, options] = args
    if (!(reference instanceof HTMLElement) || !reference.dataset.nativeBrowserStage) return actual.autoUpdate(reference, backing, update, options)
    const record = { stage: reference, host: reference.closest('[id^="survey-workbench-slot:"]')?.id ?? reference.closest('.workbench-tab-slot')?.id ?? null, update, stopped: false }
    observation.stages.push(record); update(); return () => { record.stopped = true }
  } }
})
import { WorkspaceWorkbench } from '../src/renderer/src/components/WorkspaceWorkbench'
import { App } from '../src/renderer/src/App'
import { DesktopClientUiProvider } from '../src/renderer/src/components/DesktopClientUiProvider'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { api } from '../src/renderer/src/lib/api'
import { addWorkbenchRegion, createWorkbenchTab, documentKey, workbenchSurfaces } from '../src/renderer/src/lib/workbench-tabs'

import { projectPersistedWorkbench } from '../src/renderer/src/lib/workbench-persistence'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { spatialCatalog } from '../src/renderer/src/lib/space-agent-control'
import { surveyInitialZoneSelection, type SurveyZoneSelection } from '../src/renderer/src/lib/survey-workface'
import { projectWorkbenchProjection, resolveWorkbenchZone, workbenchRegionProjectionSlotId, type WorkbenchProjection } from '../src/renderer/src/lib/workbench-projection'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { directoryIdentity } from '../src/shared/space-addresses'
import { unplacedWorkbenchCloseTarget, useAppStore, restorePersistedUiState } from '../src/renderer/src/store'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'


const dom = composerDOM()
const realInitialize = useAppStore.getState().initialize
const workspace = composerConfig.workspaces[0]!
const scratchWorkspace = { ...workspace, id: SCRATCH_WORKSPACE_ID, path: _hygiene_fixturePath("scratch"), name: 'Topics' }
const session = composerSession('ABCDEFGHIJKLMNOP')
session.control.run.runId = '11111111-1111-4111-8111-111111111111'
const agent = { regionId: 'agent-region', kind: 'agent' as const, phase: 'attached' as const, workspaceId: workspace.id, sessionId: session.id }
const browser: BrowserSnapshot = { mode: 'normal', id: 'browser-a', navigationId: 'navigation-a', profileId: 'default', url: 'https://example.test/a', title: 'Same title', loading: false, canGoBack: true, canGoForward: true, viewport: 'responsive', driving: false, appLinkPrompt: null, error: null }
const pageA = { ...browser, regionId: 'page-a', kind: 'browser' as const, workspaceId: workspace.id, browserId: browser.id }
const pageB = { ...pageA, id: 'browser-b', browserId: 'browser-b', regionId: 'page-b', url: 'https://example.test/b' }
const pageC = { ...pageB, id: 'browser-c', browserId: 'browser-c', regionId: 'page-c' }
const otherWorkspace = { ...workspace, id: 'other-workspace', path: _hygiene_fixturePath("other-project"), name: 'Project' }
const file = { kind: 'file' as const, regionId: 'file-region', workspaceId: workspace.id, path: 'draft.md' }
const mixed = addWorkbenchRegion(addWorkbenchRegion(addWorkbenchRegion(createWorkbenchTab('mixed', agent), agent.regionId, 'right', pageA), pageA.regionId, 'down', pageB), agent.regionId, 'down', file)
mixed.layout = { ...mixed.layout, activeRegionId: agent.regionId }
const referenceA = { workspaceId: workspace.id, tabId: mixed.id, regionId: pageA.regionId }
const referenceB = { ...referenceA, regionId: pageB.regionId }
const key = documentKey(workspace.id, file.path)
let savedStorage: string | null
let savedLauncherStorage: string | null
let css: HTMLStyleElement
let nameOwnerCleanup: (() => Promise<void>) | undefined

beforeEach(() => {
  browserProfiles.reset()
  vi.spyOn(api.browser, 'readProfiles').mockResolvedValue({ revision: 1, sequence: 1, profiles: [{ id: 'default', label: 'Default', createdAt: _tailFixtureEpoch(0, 0, 1), isDefault: true, source: null }], folders: [], views: [] })
  let catalog = emptyNotebookState()
  vi.spyOn(api.notebooks, 'read').mockImplementation(async () => structuredClone(catalog))
  vi.spyOn(api.notebooks, 'apply').mockImplementation(async input => { catalog = applyNotebookChange(catalog, input, { kind: 'user', id: 'actual-ui-user' }, Date.now()); return structuredClone(catalog) })
  vi.spyOn(api.notebooks, 'onChange').mockImplementation(() => () => {})
  useNotebookLibrary.setState({ state: null, issue: null })

  // The API module already loaded its project-native mock transport. Exercise the real native
  // visibility branch in BrowserPane instead of the web-preview placeholder branch.
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
  savedStorage = localStorage.getItem('agentmux-workbench-v1')
  savedLauncherStorage = localStorage.getItem('agentmux-launcher')
  useLauncherState.setState({ drafts: {}, sections: {}, executors: {}, persistenceIssue: null })
  observation.catalogUnavailable = false;
  observation.memory = []; observation.stages = []; observation.survey = []
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const survey = this.closest('.global-survey-surface') !== null
    return new DOMRect(survey ? 200 : 250, 48, 600, 500)
  })
  useAppStore.setState({ loading: false, initialize: vi.fn(async () => () => {}), mainSurface: 'workbench',
    surveySidebarWidth: 220, surveySidebarCollapsed: false, surveyProfileView: { kind: 'default' }, surveyProfileViewReadRecovery: null, surveyPageReferences: [],
    recallZoneSelection: null, recallSidebarWidth: 220, recallSidebarCollapsed: false, notebookRecoveries: [], recallNotebookId: null, recallNoteId: null, surveyCollectedZones: {}, surveyExplorationNames: {}, surveyZoneSelection: null, spaceZoneBindings: {}, spatialRequests: {}, scratchTopicSnapshots: {}, surveyToolsOpen: false, config: { ...composerConfig, workspaces: [...composerConfig.workspaces, scratchWorkspace] }, activeWorkspaceId: workspace.id,
    agentComposerDrafts: { [session.id]: 'Keep my draft' }, sessions: [session], viewModes: { [session.id]: 'terminal' }, tabs: { [mixed.id]: mixed }, layouts: { [workspace.id]: createWorkspaceLayout('original-group', [mixed.id]), [SCRATCH_WORKSPACE_ID]: createWorkspaceLayout('scratch-group') },
    agentFocus: { execution: { sessionId: session.id, history: [{ sessionId: session.id, focusedAt: _tailFixtureEpoch(0, 0, 1) }] }, pmo: { sessionId: null } },
    projectRailOpen: true, toolsOpen: true, workspaceTool: 'agents', demands: {}, browserAnnotationsByBrowserId: {},
    documents: { [key]: { path: file.path, content: 'Unsaved file', revision: 'disk' } }, dirtyDocuments: { [key]: true },
    error: null, lastError: null, errorDismissed: true, displacedAgentSessionIds: [], retainedSpatialFocus: null, regionCaretFocus: null })
  vi.spyOn(api.browser, 'create').mockImplementation(async (id, url = 'about:blank', _workspaceId, _profileId, mode = 'normal') => ({ ...browser, id, url, mode, profileId: mode === 'private' ? null : browser.profileId }))
  vi.spyOn(api.browser, 'navigate').mockImplementation(async (id, url) => {
    useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: { ...browser, id, url, navigationId: `navigation-${id}` } })
  })
  vi.spyOn(api.browser, 'listProfiles').mockResolvedValue([{ id: 'default', label: 'Default', createdAt: _tailFixtureEpoch(0, 0, 1), isDefault: true, source: null }])
  vi.spyOn(api.browser, 'close').mockResolvedValue(undefined)
  vi.spyOn(api.sessions, 'stop').mockResolvedValue(undefined)
  css = document.createElement('style')
  css.textContent = readStyleSheet('./survey.css')
  document.head.append(css)
})
afterEach(async () => {
  await nameOwnerCleanup?.(); nameOwnerCleanup = undefined
  vi.useRealTimers()
  css?.remove(); vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true)
  if (savedLauncherStorage === null) localStorage.removeItem('agentmux-launcher'); else localStorage.setItem('agentmux-launcher', savedLauncherStorage)
  if (savedStorage === null) localStorage.removeItem('agentmux-workbench-v1'); else localStorage.setItem('agentmux-workbench-v1', savedStorage)
})
async function renderApp() { await dom.render(<DesktopClientUiProvider><App /></DesktopClientUiProvider>) }

it.each(['survey', 'recall'] as const)('keeps %s window controls in its rail, including when collapsed or covered by tools', async surface => {
  const frame = document.createElement('iframe')
  dom.container.parentElement!.append(frame)
  const child = frame.contentDocument!
  const identity = { windowId: surface + '-window', documentGeneration: surface + '-document' }
  const onReturn = vi.fn()
  const chrome = { identity, target: { kind: 'surface' as const, surface }, returnLabel: 'Return to main window', onReturn, nativeControls: true }
  const name = surface === 'survey' ? 'Survey' : 'Recall'
  const props = { observeWork: false, catalog: null, projection: null, selection: null }
  const render = (covered = false) => dom.render(createPortal(<DesktopClientUiProvider>
    <WorkbenchDocumentContext.Provider value={{ document: child, window: identity, chrome }}>
      {surface === 'survey' ? <GlobalSurveySurface {...props} controlsCoverPage={covered} /> : <GlobalRecallSurface {...props} />}
    </WorkbenchDocumentContext.Provider></DesktopClientUiProvider>, child.body))
  const mainTitle = document.title
  try {
    await render()
    const rail = child.querySelector<HTMLElement>('.survey-navigation')!
    const row = rail.querySelector<HTMLElement>('.survey-titlebar')!
    expect(row.querySelector('.knowledge-window-title')?.textContent).toBe(name)
    expect(child.title).toBe(name + ' · AgentMux')
    expect(document.title).toBe(mainTitle)
    const toggle = row.querySelector<HTMLButtonElement>(`[aria-label="Hide ${name} items"]`)!
    await act(async () => toggle.click())
    expect(rail.dataset.collapsed).toBe('true')
    const button = row.querySelector<HTMLButtonElement>('button[data-workbench-window-return]')!
    expect(button.getAttribute('aria-label')).toBe(chrome.returnLabel)
    await act(async () => button.click())
    expect(onReturn).toHaveBeenCalledOnce()
    if (surface === 'survey') {
      await act(async () => useAppStore.setState({ surveyToolsOpen: true }))
      await render(true)
      expect(rail.hasAttribute('inert')).toBe(true)
      expect(child.querySelectorAll('button[data-workbench-window-return]')).toHaveLength(1)
      const toolsReturn = child.querySelector<HTMLButtonElement>('.survey-management > header [data-workbench-window-return]')!
      expect(toolsReturn.closest('[hidden], [inert]')).toBeNull()
      await act(async () => toolsReturn.click())
      expect(onReturn).toHaveBeenCalledTimes(2)
    }
  } finally {
    await dom.render(null)
    frame.remove()
  }
})

it.each(['native-child', 'agent-region', 'whole-tab', 'two-regions'] as const)('[survey-native-child] prepares an alias-only %s from pending window descriptors without navigating Survey or Work', async kind => {
  type Target = import('@agentmux/core/control').AppWindowTarget
  type Descriptor = import('@agentmux/core/control').AppWindowDescriptor
  type Request = import('../src/shared/workbench-windows').WorkbenchWindowRequest
  type Response = import('../src/shared/workbench-windows').WorkbenchWindowResponse
  let receiveRequest: ((request: Request) => void) | undefined
  let receiveWindows: ((snapshot: import('../src/shared/workbench-windows').WorkbenchWindowSnapshot) => void) | undefined
  let prepared: ((response: Response) => void) | undefined
  let target: Target | undefined
  const responses: Response[] = []
  const pendingWindowId = 'survey-native-child-window'
  vi.spyOn(api.ui.workbenchWindows, 'onRequest').mockImplementation(listener => {
    receiveRequest = listener; return () => { receiveRequest = undefined }
  })
  vi.spyOn(api.ui.workbenchWindows, 'onChanged').mockImplementation(listener => {
    receiveWindows = listener; return () => { receiveWindows = undefined }
  })
  vi.spyOn(api.ui.workbenchWindows, 'respond').mockImplementation(response => {
    responses.push(response); prepared?.(response)
  })
  const call = vi.spyOn(api.ui.workbenchWindows, 'call').mockImplementation(async (method, input) => {
    if (method !== 'app.window.open' || !('target' in input)) return { windows: [], recordedOperation: null }
    target = input.target
    const descriptor: Descriptor = { windowId: pendingWindowId, documentGeneration: null, target,
      presentation: 'pending', bounds: null, focused: null }
    // Main publishes its retained exact target before requesting prepare. The real App must
    // supply the background host from this observation; no test registers or mounts a host.
    const reply = new Promise<Response>(resolve => { prepared = resolve })
    receiveWindows!({ windows: [descriptor], issue: null })
    receiveRequest!({ requestId: 'survey-native-child-prepare', windowId: pendingWindowId,
      documentGeneration: 'survey-native-child-document', target, action: 'prepare' })
    await reply
    return { windows: [descriptor], recordedOperation: null }
  })
  const state = useAppStore.getState()
  const workTab = createWorkbenchTab('survey-original-work-tab', { kind: 'launcher', regionId: 'survey-original-work-region', workspaceId: SCRATCH_WORKSPACE_ID })
  useAppStore.setState({ config: { ...state.config!, workspaces: [...state.config!.workspaces, otherWorkspace] },
    tabs: { ...state.tabs, [workTab.id]: workTab },
    layouts: { ...state.layouts, [workspace.id]: createWorkspaceLayout('resource-empty', []),
      [SCRATCH_WORKSPACE_ID]: createWorkspaceLayout('survey-original-work-group', [workTab.id]),
      [otherWorkspace.id]: createWorkspaceLayout('alias-only-group', [mixed.id]) } })
  useAppStore.getState().activateTab(SCRATCH_WORKSPACE_ID, 'survey-original-work-group', workTab.id, 'navigation')
  await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageA.regionId)
  expect(receiveRequest).toBeDefined(); expect(receiveWindows).toBeDefined()
  const before = useAppStore.getState()
  expect(before.workbenchSpaceSelection?.tabId).toBe(workTab.id)
  const source = { browserId: pageA.browserId, navigationId: pageA.navigationId,
    location: { displayWorkspaceId: workspace.id, groupId: `zone-unplaced:${originalZoneId()}`, tabId: mixed.id, regionId: pageA.regionId } }
  try {
    await act(async () => {
      if (kind === 'native-child') useAppStore.getState().applyBrowserEvent({ type: 'native-opened',
        browser: { ...browser, id: 'survey-native-child-page', source, navigationId: 'survey-native-child-navigation', url: 'https://child.example.test/original' },
        workspaceId: workspace.id, window: { width: 800, height: 600 } })
      else {
        const { openWorkbenchWindow } = await import('../src/renderer/src/lib/workbench-windows')
        void openWorkbenchWindow({ displayWorkspaceId: otherWorkspace.id, groupId: 'alias-only-group', tabId: mixed.id,
          ...(kind === 'whole-tab' ? { kind: 'tab' as const } : { kind: 'region' as const, regionId: agent.regionId }) }, { focus: false })
      }
    })
    await vi.waitFor(() => expect(responses).toContainEqual(expect.objectContaining({ requestId: 'survey-native-child-prepare', outcome: 'applied', message: null })))
    expect(target).toMatchObject({ kind: kind === 'whole-tab' ? 'tab' : 'region', displayWorkspaceId: otherWorkspace.id, groupId: 'alias-only-group',
      ...(kind === 'native-child' ? { regionId: 'survey-native-child-page' } : kind !== 'whole-tab' ? { tabId: mixed.id, regionId: agent.regionId } : { tabId: mixed.id }) })
    expect(call).toHaveBeenCalledWith('app.window.open', expect.objectContaining({ target, focus: false }))
    if (kind === 'two-regions') {
      // Main permits two different Regions of the same Tab to have independent windows.
      // A later pending target cannot replace the first exact host before its open/place.
      await act(async () => receiveWindows!({ windows: [
        { windowId: pendingWindowId, documentGeneration: null, target: target!, presentation: 'pending', bounds: null, focused: null },
        { windowId: 'survey-second-region-window', documentGeneration: null,
          target: { kind: 'region', displayWorkspaceId: otherWorkspace.id, groupId: 'alias-only-group', tabId: mixed.id, regionId: file.regionId },
          presentation: 'pending', bounds: null, focused: null }
      ], issue: null }))
      const { originalWorkbenchHost } = await import('../src/renderer/src/lib/workbench-window-registry')
      expect(originalWorkbenchHost(target!), 'first original Region host survives another pending Region window').not.toBeNull()
    }
    const after = useAppStore.getState()
    expect(after.mainSurface).toBe('survey')
    expect(after.surveyZoneSelection).toBe(before.surveyZoneSelection)
    expect(after.workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
    expect(after.activeWorkspaceId).toBe(before.activeWorkspaceId)
    expect(after.retainedSpatialFocus).toBe(before.retainedSpatialFocus)
    expect(after.regionCaretFocus).toBe(before.regionCaretFocus)
    expect(after.tabs[mixed.id]).toBe(before.tabs[mixed.id])
    expect(after.tabs[workTab.id]).toBe(before.tabs[workTab.id])
    expect(after.layouts[SCRATCH_WORKSPACE_ID]).toBe(before.layouts[SCRATCH_WORKSPACE_ID])
    expect(after.layouts[otherWorkspace.id]!.groups[0]!.activeTabId).toBe(mixed.id)
    expect(after.sessions).toBe(before.sessions); expect(after.agentFocus).toBe(before.agentFocus)
    expect(after.agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(after.documents).toBe(before.documents); expect(after.dirtyDocuments).toBe(before.dirtyDocuments)
    if (kind === 'native-child') {
      const child = after.tabs[target!.tabId]!
      expect(child.regions['survey-native-child-page']).toMatchObject({ kind: 'browser', browserId: 'survey-native-child-page', source })
    }
    expect(api.browser.create).not.toHaveBeenCalled(); expect(api.browser.navigate).not.toHaveBeenCalled()
    healthy()
    if (kind !== 'native-child') {
      const { placeWorkbenchWindow } = await import('../src/renderer/src/lib/workbench-window-registry')
      const originalTerminal = dom.container.querySelector<HTMLElement>(`[data-terminal-probe="${session.id}"]`)!
      expect(originalTerminal).not.toBeNull()
      const originalInput = originalTerminal.querySelector('textarea')!
      // Exact placement and retained visibility need an independent destination, not a
      // simulated Native document. Real cross-document adoption has separate coverage.
      const destination = document.createElement('div'); destination.id = 'survey-test-window-slot'; document.body.append(destination)
      let moving!: Promise<void>, placed = false
      try {
        await act(() => { moving = placeWorkbenchWindow(target!, { destination,
          window: { windowId: pendingWindowId, documentGeneration: 'survey-native-child-document' } }); void moving.catch(() => {}) })
        await act(async () => { await moving }); placed = true
        await choose(catalog().tabs.find(tab => tab.tabId === workTab.id)!.zoneId!)
        expect(destination.querySelector(`[data-terminal-probe="${session.id}"]`)).toBe(originalTerminal)
        expect(originalTerminal.dataset.visible).toBe('true')
        expect(originalTerminal.querySelector('textarea')).toBe(originalInput)
        expect(originalInput.value).toBe('Original terminal input')
        expect(useAppStore.getState().mainSurface).toBe('survey')
        expect(useAppStore.getState().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
        healthy()
      } finally {
        try {
          await choose(originalZoneId())
          if (placed) {
            let returning!: Promise<void>
            await act(() => { returning = placeWorkbenchWindow(target!, null); void returning.catch(() => {}) })
            await act(async () => { await returning })
          }
        } finally { destination.remove() }
      }
    }
  } finally {
    await act(async () => receiveWindows?.({ windows: [], issue: null }))
  }
})

it('[icon-role] Survey Note identity follows object.note while ordinary files and the original selection stay independent', async () => {
  const { GRAPHITE_THEME, previewTheme } = await import('@agentmux/client-ui/theme')
  const { semanticIconHref } = await import('@agentmux/client-ui/icons')
  const { NOTE_FILE_EXTENSION } = await import('@agentmux/client-ui/note/note-format')
  const textWorkspace = { ...otherWorkspace, id: 'text-role-workspace', path: _hygiene_fixturePath('text-role-project') }
  const noteTab = createWorkbenchTab('note-role-tab', { kind: 'file', regionId: 'note-role-region', workspaceId: otherWorkspace.id, path: `original${NOTE_FILE_EXTENSION}` })
  const textTab = createWorkbenchTab('text-role-tab', { kind: 'file', regionId: 'text-role-region', workspaceId: textWorkspace.id, path: 'original.md' })
  useNotebookLibrary.setState({ state: emptyNotebookState(), issue: null })
  useAppStore.setState(state => ({ config: { ...state.config!, workspaces: [...state.config!.workspaces, otherWorkspace, textWorkspace] },
    tabs: { ...state.tabs, [noteTab.id]: noteTab, [textTab.id]: textTab },
    layouts: { ...state.layouts, [otherWorkspace.id]: createWorkspaceLayout('note-role-group', [noteTab.id]), [textWorkspace.id]: createWorkspaceLayout('text-role-group', [textTab.id]) } }))
  const noteZone = catalog().tabs.find(tab => tab.tabId === noteTab.id)!.zoneId!, textZone = catalog().tabs.find(tab => tab.tabId === textTab.id)!.zoneId!
  expect(noteZone).not.toBe(textZone)
  useAppStore.setState({ surveyCollectedZones: { [noteZone]: true, [textZone]: true } })
  await renderApp(); await enterSurvey(); await choose()
  const row = (zoneId: string) => [...dom.container.querySelectorAll<HTMLElement>('[data-survey-zone-id]')].find(item => item.dataset.surveyZoneId === zoneId)
  const note = row(noteZone)?.querySelector('.survey-item-glyph')!, text = row(textZone)?.querySelector('.survey-item-glyph')!
  expect(note, 'actual pure Note Survey row').not.toBeNull(); expect(text, 'actual ordinary file Survey row').not.toBeNull()
  const href = semanticIconHref('object.note'), symbol = () => document.getElementById(href.slice(1))!
  expect(note.querySelector('use')?.getAttribute('href')).toBe(href)
  expect(text.querySelector('use')?.getAttribute('href')).toBe(semanticIconHref('file.text'))
  expect(note.querySelector('[data-icon-animation]')).toBeNull()
  const original = symbol().innerHTML, ordinary = document.getElementById(semanticIconHref('file.text').slice(1))!.innerHTML
  const before = useAppStore.getState(), custom = structuredClone(GRAPHITE_THEME); custom.id = 'custom.survey-note-identity'; custom.name = 'Survey Note identity'
  custom.icons = { 'action.edit-note': { kind: 'glyph', glyph: 'gem' } }
  await act(async () => { expect(previewTheme(custom).applied).toBe(true) })
  expect(symbol().innerHTML).toBe(original)
  custom.icons = { 'object.note': { kind: 'glyph', glyph: 'gem' } }
  await act(async () => { expect(previewTheme(custom).applied).toBe(true) })
  expect(symbol().innerHTML).not.toBe(original)
  custom.icons = { 'object.note': { kind: 'paths', paths: [{ d: 'M4 4H20V20H4Z' }] } }
  await act(async () => { expect(previewTheme(custom).applied).toBe(true) })
  expect(symbol().querySelector('path')?.getAttribute('d')).toBe('M4 4H20V20H4Z')
  expect(document.getElementById(semanticIconHref('file.text').slice(1))!.innerHTML).toBe(ordinary)
  expect(useAppStore.getState().surveyZoneSelection).toBe(before.surveyZoneSelection)
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
  await act(async () => { expect(previewTheme(GRAPHITE_THEME).applied).toBe(true) })
  expect(symbol().innerHTML).toBe(original); expect(note.querySelector('use')?.getAttribute('href')).toBe(href)
})
/** Name writes require the production durable owner, not the Browser preview transport. */
async function realNameOwner(retainedDirectory?: string) {
  const directory = retainedDirectory ?? await mkdtemp(join(tmpdir(), 'amux-survey-name-'))
  const owner = new AgentMuxSpatialStateStore(join(directory, 'spatial.json'))
  const state = useAppStore.getState()
  if (!retainedDirectory || process.env.SURVEY_LAST_TAB_RESTART_PHASE === 'write' || process.env.SURVEY_ITEM_RESTART_PHASE === 'write') await owner.commit({ expectedRevision: 0, graph: desktopSpatialGraph(state, []) })
  vi.spyOn(api.spatial, 'read').mockImplementation(() => owner.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(input => owner.commit(input))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(values => owner.retainDisplayLabels(values))
  vi.spyOn(api.spatial, 'renameLabel').mockImplementation(input => owner.mutateDisplayLabel(input, {
    actor: { kind: 'device', id: 'survey-test-user', verified: true }, source: 'desktop-ui',
    entryPoint: 'spatial:renameLabel', transport: 'electron-ipc', location: { windowId: 'survey-test' }
  }))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => owner.subscribe(listener))
  vi.spyOn(api.config, 'get').mockResolvedValue(state.config!)
  const snapshot = await api.sessions.snapshot()
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ ...snapshot, sessions: state.sessions, recoveryCandidates: [] })
  useAppStore.setState({ nameLabels: {}, nameAuthorityRevision: 0, nameAcknowledgementRevision: 0,
    restoredWorkbench: { tabs: state.tabs, layouts: state.layouts } })
  const dispose = await realInitialize()
  nameOwnerCleanup = async () => { await useAppStore.getState().retryWorkbenchSave(); dispose(); if (!retainedDirectory) await rm(directory, { recursive: true, force: true }) }
}
function savedNotes() { return Object.values(useLauncherState.getState().drafts).flatMap(draft => draft.noteCreation ? [draft.noteCreation] : []) }
function pendingNoteReference() { const receipt = savedNotes().at(-1)!; expect(receipt.launcher).toBeDefined(); return receipt.launcher! }
function noteTransport(status: 'written' | 'unknown' | 'error' = 'written', waiting?: Promise<void>) {
  const writes = new Map<string, string>()
  vi.spyOn(api.files, 'write').mockImplementation(async (_id, input) => { if (input.expectedRevision === null && writes.has(input.path)) return { status: 'conflict', observedRevision: 'note-written' }; writes.set(input.path, input.content); await waiting; return status === 'written' ? { status, revision: 'note-written' } : { status, code: 'NOTE_WRITE', message: 'Note write not confirmed' } })
  vi.spyOn(api.files, 'read').mockImplementation(async (_id, path) => ({ status: 'read', document: { path, content: writes.get(path)!, revision: 'note-written' } }))
  return writes
}
async function recoverSameNote() { const button = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Recover same note')!; expect(button).toBeDefined(); await act(async () => button.click()) }
async function readyNoteRegion() { await vi.waitFor(async () => { await act(async () => {}); expect(savedNotes().at(-1), JSON.stringify(savedNotes().at(-1))).toMatchObject({ status: 'written', revealed: true }); expect(dom.container.querySelector('.global-survey-surface .note-editor')).not.toBeNull() }); return pendingNoteReference() }
async function fill(field: HTMLInputElement, value: string) {
  expect(field).not.toBeNull()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })) })
}
async function submit(form: HTMLFormElement) {
  expect(form).not.toBeNull(); await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
}
async function enterSurvey() { await dom.click('[aria-label="Survey: browse and explore"]') }
async function openItemOptions() {
  const trigger = dom.container.querySelector<HTMLElement>('[aria-label="Exploration options"]')!
  expect(trigger).not.toBeNull()
  if (document.querySelector('.survey-item-menu')) return trigger
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  expect(document.querySelector('.survey-item-menu')).not.toBeNull()
  return trigger
}
async function openItemSubmenu(label: string) {
  await openItemOptions()
  const item = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
  expect(item).not.toBeNull()
  await act(async () => { item.focus(); item.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
}
function knowledgeTransport() {
  const topics: KnowledgeTopic[] = ['a', 'b'].map(id => ({ topicId: `view:${id}`, hostId: 'local', workspaceId: scratchWorkspace.id, zoneId: `original-topic-zone-${id}`, directoryPath: (_hygiene_fixturePath("topics/") + (id) + ""),
    title: 'Research', summary: '', categorySpaceIds: ['category'], chatIds: [], spatialRevision: 7 }))
  const handler: typeof api.topics.call = async <M extends TopicMethod>(method: M, params: TopicParams<M>) => {
    if (method === 'topic.ls') return { topics, unavailable: [] } as unknown as TopicResult<M>
    if (method === 'topic.inspect') return { topic: topics.find(topic => topic.topicId === (params as { topicId: string }).topicId) ?? null, unavailable: [] } as unknown as TopicResult<M>
    if (method === 'topic.knowledge.write') {
      const { expectedRevision: _base, expectedResource: resource, ...entry } = params as TopicKnowledgeWrite
      return { entry: { ...entry, revision: 'sha256:' + 'a'.repeat(64), updatedAt: _tailFixtureEpoch(0, 0, 1) }, resource, diskDurability: 'confirmed' } as unknown as TopicResult<M>
    }
    throw new Error(`Unexpected Topic call: ${method}`)
  }
  return vi.spyOn(api.topics, 'call').mockImplementation(handler)
}
const captureDialog = () => document.querySelector<HTMLElement>('[role="dialog"] .topic-dialog:not(.topic-knowledge-editor)')!
const knowledgeDialog = () => document.querySelector<HTMLElement>('[role="dialog"] .topic-knowledge-editor')!
async function captureScope(scope: 'research' | 'panel') {
  await openItemOptions()
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === (scope === 'research' ? 'Save research to Topic…' : 'Save current panel to Topic…'))!
  expect(item).toBeDefined(); await act(async () => item.click())
  expect(captureDialog()).not.toBeNull()
}
async function selectValue(field: HTMLSelectElement, value: string) {
  expect(field).not.toBeNull()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('change', { bubbles: true })) })
}
async function dialogButton(dialog: HTMLElement, text: string) {
  const button = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === text)!
  expect(button).toBeDefined(); await act(async () => button.click())
}
const catalog = () => spatialCatalog(useAppStore.getState(), [])
const originalZoneId = () => catalog().tabs.find(tab => tab.tabId === mixed.id)!.zoneId!
async function choose(zoneId = originalZoneId()) {
  if (!useAppStore.getState().surveyCollectedZones[zoneId]) await act(async () => { expect(useAppStore.getState().setSurveyZoneCollected(zoneId, true)).toBe(true) })
  const row = [...dom.container.querySelectorAll<HTMLElement>('[data-survey-zone-id]')].find(row => row.dataset.surveyZoneId === zoneId)
  expect(row).toBeDefined(); await act(async () => (row!.querySelector<HTMLElement>('.survey-item') ?? row!).click())
}
const slot = () => [...dom.container.querySelectorAll<HTMLElement>('.global-survey-surface .workbench-tab-slot[data-workbench-tab-id]')].find(slot => slot.dataset.workbenchTabId === useAppStore.getState().surveyZoneSelection?.active?.tabId)!
const selectedRegion = () => [...slot().querySelectorAll<HTMLElement>('[data-workbench-region-id]')].find(region => region.dataset.workbenchRegionId === useAppStore.getState().surveyZoneSelection?.active?.regionId)!
const address = () => selectedRegion().querySelector<HTMLInputElement>('[aria-label="Browser address"]')!
async function selectRegion(regionId: string) {
  const region = slot().querySelector<HTMLElement>(`[data-workbench-region-id="${regionId}"]`)!
  expect(region).not.toBeNull(); await act(async () => region.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
}
function healthy() {
  const state = useAppStore.getState()
  expect(state.sessions.map(value => value.id)).toEqual([session.id]); expect(state.sessions[0]!.control).toEqual(session.control)
  expect(state.sessions[0]!.control.run.runId).toBe('11111111-1111-4111-8111-111111111111')
  expect(state.agentComposerDrafts[session.id]).toBe('Keep my draft'); expect(state.agentFocus.execution.sessionId).toBe(session.id)
  expect(state.tabs[mixed.id]?.regions[agent.regionId]).toEqual(agent)
  expect(state.documents[key]?.content).toBe('Unsaved file'); expect(api.sessions.stop).not.toHaveBeenCalled()
}
function scope(selection: SurveyZoneSelection): WorkbenchProjection {
  const state=useAppStore.getState()
  return resolveWorkbenchZone(selection.zoneId,catalog(),state.layouts,state.tabs,'survey-workbench',selection.selection,vi.fn())!
}




























































async function browserMenuAction(label: string) {
  const region = dom.container.querySelector<HTMLElement>(`[data-workbench-region-id="${pageA.regionId}"]`)!
  expect(region).not.toBeNull()
  const more = region.querySelector<HTMLElement>('[aria-label="More browser tools"]')!
  expect(more).not.toBeNull()
  await act(async () => { more.focus(); more.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  const action = document.querySelector<HTMLElement>(`.browser-menu [aria-label="${label}"]`)!
  expect(action).not.toBeNull()
  await act(async () => action.click())
}










it.runIf(process.env.SURVEY_RESTART_PHASE === 'write')('writes new Survey browser identities and Topic bindings for a separate restart process', async () => {
  await renderApp(); await enterSurvey()
  const input = dom.container.querySelector<HTMLInputElement>('.browser-start-page__input input')!
  await fill(input, 'https://example.test/restart'); await submit(input.form!)
  await dom.click('.global-survey-surface [title="New tab"]')
  const state = useAppStore.getState(), selected = state.surveyZoneSelection!, target = selected.active!
  expect(state.tabs[target.tabId]!.regions[target.regionId]?.kind).toBe('browser')
  await act(async () => state.splitRegion(SCRATCH_WORKSPACE_ID, target.tabId, target.regionId, 'right'))
  await selectRegion(target.regionId)
  const topics = [{ id: 'restart-topic', title: 'Saved research', summary: '', directoryPath: _hygiene_fixturePath("scratch/topic-restart"), topicPath: _hygiene_fixturePath("scratch/topic-restart/topic.md"), collaborators: [] }]
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(topics)
  const spaceId = directoryIdentity(scratchWorkspace.hostId, topics[0]!.directoryPath)
  const report = await useAppStore.getState().setZoneSpaceRelation(selected.zoneId, spaceId, true)
  expect(report.outcome).toBe('linked')
  const saved = useAppStore.getState(), workbench = projectPersistedWorkbench(saved)
  expect(Object.values(workbench.tabs).filter(tab => tab.space?.zoneId === selected.zoneId)).toHaveLength(2)
  expect(workbench.tabs[target.tabId]!.layout.root.type).toBe('split')
  const ui = { ...useAppStore.persist.getOptions().partialize!(saved), restoredWorkbench: workbench }
  writeFileSync(process.env.SURVEY_RESTART_FILE!, JSON.stringify({ config: saved.config, ui, selected: saved.surveyZoneSelection, layouts: saved.layouts, zoneId: selected.zoneId, spaceId, bindings: saved.spaceZoneBindings, topics }))
  healthy()
})

it.runIf(process.env.SURVEY_RESTART_PHASE === 'read')('restores new Survey browser identities, split layout and Topic binding in a fresh process', async () => {
  const fixture = JSON.parse(readFileSync(process.env.SURVEY_RESTART_FILE!, 'utf8'))
  useAppStore.setState({ loading: true, mainSurface: 'workbench', surveyZoneSelection: null, tabs: {}, layouts: {}, restoredWorkbench: null, sessions: [] })
  localStorage.setItem('agentmux-workbench-v1', JSON.stringify({ version: 1, state: fixture.ui }))
  await useAppStore.persist.rehydrate()
  expect(useAppStore.getState().surveyZoneSelection).toEqual(fixture.selected)
  vi.spyOn(api.config, 'get').mockResolvedValue(fixture.config)
  vi.spyOn(api.providers, 'list').mockResolvedValue({ catalog: [], warnings: [] })
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [session], timelines: {}, recoveryCandidates: [] })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(fixture.topics)
  let dispose!: () => void
  await act(async () => { dispose = await realInitialize() })
  try {
    await renderApp()
    const current = useAppStore.getState(), selected = current.surveyZoneSelection!, reference = selected.active!
    expect(selected).toEqual(fixture.selected)
    expect(current.layouts).toEqual(fixture.layouts)
    expect(current.spaceZoneBindings).toEqual(fixture.bindings)
    expect(current.surveyCollectedZones).toEqual({ [fixture.zoneId]: true })
    expect(current.tabs[reference.tabId]!.layout.root.type).toBe('split')
    expect(current.tabs[reference.tabId]!.regions[reference.regionId]?.kind).toBe('browser')
    expect(api.browser.create).toHaveBeenCalledWith(reference.regionId, 'about:blank', SCRATCH_WORKSPACE_ID, undefined, 'normal')
    expect(catalog().bindings.some(binding => binding.zoneId === fixture.zoneId && binding.spaceId === fixture.spaceId)).toBe(true)
    expect(dom.container.querySelector('.global-survey-surface [data-native-browser-stage]')).not.toBeNull()
    healthy()
  } finally { dispose() }
})





















async function createNotebook(name = 'Research notebook') {
  await dom.click('[aria-label="New notebook"]')
  const input = document.querySelector<HTMLInputElement>('[aria-label="New notebook name"]')!
  expect(input).not.toBeNull()
  await fill(input, name)
  await submit(document.querySelector<HTMLFormElement>('[aria-label="Create notebook"]')!)
  await vi.waitFor(() => expect(useNotebookLibrary.getState().state?.notebooks[useAppStore.getState().recallNotebookId!]?.name).toBe(name))
}

async function startNotebookWithPage() {
  await createNotebook()
  await vi.waitFor(() => expect(useAppStore.getState().recallNotebookId).not.toBeNull())
  await dom.click('.notebook-create-page')
}









async function renameNotebookField(label: string, value: string) {
  const field = dom.container.querySelector<HTMLInputElement>(`.global-survey-surface [aria-label="${label}"]`)!
  await act(async () => field.focus()); await fill(field, value)
  await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
}
async function chooseNotebookSelect(label: string, value: string) {
  const field = dom.container.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!
  expect(field).not.toBeNull(); await act(async () => { field.value = value; field.dispatchEvent(new Event('change', { bubbles: true })) })
}











async function archiveCurrentNotebookPage() {
  const trigger = dom.container.querySelector<HTMLElement>('[aria-label="Page options"]')!
  expect(trigger).not.toBeNull()
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  await vi.waitFor(() => expect([...document.querySelectorAll('[role="menuitem"]')].some(item => item.textContent === 'Archive page')).toBe(true))
  const action = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Archive page')!
  await act(async () => action.click())
}






async function requestDeleteNotebook() {
  await openItemOptions()
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Delete notebook'))!
  expect(item).not.toBeUndefined()
  await act(async () => item.click())
  await vi.waitFor(() => expect(document.querySelector('.confirmation-dialog')).not.toBeNull())
}
async function confirmDeleteNotebook() { await act(async () => document.querySelector<HTMLButtonElement>('.confirmation-dialog [data-confirm-label]')!.click()) }



it('loads one Zone item for multiple mixed original Tabs and reuses the original complete content tree', async () => {
  const second = createWorkbenchTab('second', pageC)
  const foreign = createWorkbenchTab('foreign', { ...pageA, workspaceId: otherWorkspace.id, regionId: 'foreign-page', browserId: 'foreign-browser' })
  useAppStore.setState({ config: { ...composerConfig, workspaces: [workspace, otherWorkspace] }, tabs: { [mixed.id]: mixed, [second.id]: second, [foreign.id]: foreign },
    layouts: { [workspace.id]: createWorkspaceLayout('original-group', [mixed.id, second.id]), [otherWorkspace.id]: createWorkspaceLayout('foreign-group', [foreign.id]) } })
  useAppStore.setState({ surveyCollectedZones: Object.fromEntries(catalog().zones.map(zone => [zone.zoneId, true])) })
  await renderApp()
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.querySelector('[data-file-probe]')).not.toBeNull() })
  const before = useAppStore.getState(), terminal = dom.container.querySelector('[data-terminal-probe]'), fileNode = dom.container.querySelector('[data-file-probe]')
  const stage = dom.container.querySelector(`[data-native-browser-stage="${browser.id}"]`)
  expect(terminal).not.toBeNull(); expect(stage).not.toBeNull(); await enterSurvey()
  expect(dom.container.querySelector('.topbar')).toBeNull()
  expect(dom.container.querySelector('main.main-shell--merged')).not.toBeNull()
  expect([...dom.container.querySelectorAll('[data-survey-zone-id]')].map(row => row.getAttribute('data-survey-zone-id'))).toEqual(catalog().zones.map(zone => zone.zoneId))
  expect(dom.container.querySelectorAll('[data-survey-zone-id]')).toHaveLength(2)
  await choose()
  expect(useAppStore.getState().surveyZoneSelection).toMatchObject({ zoneId: originalZoneId(), active: { tabId: mixed.id, regionId: agent.regionId } })
  expect(slot().querySelector('[data-native-browser-stage]')).toBe(stage); expect(slot().querySelector('[data-terminal-probe]')).toBe(terminal)
  expect(slot().querySelector('[data-file-probe]')).toBe(fileNode)
  expect([...slot().querySelectorAll('[data-workbench-region-id]')].map(region => region.getAttribute('data-workbench-region-id'))).toEqual(['agent-region', 'file-region', 'page-a', 'page-b'])
  expect(dom.container.querySelectorAll(`[data-native-browser-stage="${browser.id}"]`)).toHaveLength(2); expect(stage!.isConnected).toBe(true)
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(api.browser.create).not.toHaveBeenCalled(); healthy()
})

it('keeps original content attached when the same addressed slot is replaced by a multi-Group tree', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X)')
  const second = createWorkbenchTab('second', pageC)
  useAppStore.setState({ tabs: { [mixed.id]: mixed, [second.id]: second }, layouts: { [workspace.id]: createWorkspaceLayout('original-group', [mixed.id, second.id]) } })
  await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageB.regionId)
  const original = slot().querySelector('.retained-workbench-view')!, field = address(), terminal = slot().querySelector('[data-terminal-probe]')!
  await fill(field, 'Retain multi-Group input'); field.setSelectionRange(2, 11)
  const state = useAppStore.getState(), first = { ...state.layouts[workspace.id]!.groups[0]!, tabOrder: [mixed.id], activeTabId: mixed.id }
  const other = { id: 'second-group', tabOrder: [second.id], recentTabIds: [second.id], activeTabId: second.id }
  const a = state.surveyZoneSelection!.active!, b = { ...a, groupId: other.id, tabId: second.id, regionId: pageC.regionId }
  const layout = { ...state.layouts[workspace.id]!, groups: [first, other], root: { type: 'split' as const, direction: 'horizontal' as const, ratio: 0.58,
    first: { type: 'leaf' as const, groupId: first.id }, second: { type: 'leaf' as const, groupId: other.id } } }
  await act(async () => useAppStore.setState({ layouts: { [workspace.id]: layout }, surveyZoneSelection: { zoneId: originalZoneId(), selection: [a, b], active: a } }))
  expect(slot().querySelector('.retained-workbench-view')).toBe(original); expect(original.isConnected).toBe(true)
  expect(slot().querySelector('[data-terminal-probe]')).toBe(terminal); expect(address()).toBe(field)
  expect(field.value).toBe('Retain multi-Group input'); expect([field.selectionStart, field.selectionEnd]).toEqual([2, 11])
  expect(dom.container.querySelectorAll('.global-survey-surface .retained-workbench-view')).toHaveLength(2)
  const bars = [...dom.container.querySelectorAll('.global-survey-surface .pane-tabbar')]
  expect(bars).toHaveLength(2)
  expect(bars[0]!.querySelectorAll('.survey-window-controls-inset')).toHaveLength(1)
  expect(bars[1]!.querySelector('.survey-window-controls-inset')).toBeNull()
  expect(dom.container.querySelector('.global-survey-surface [data-native-browser-stage="browser-c"]')).not.toBeNull()
  await act(async () => useAppStore.setState({ surveyZoneSelection: { zoneId: originalZoneId(), selection: [a, b, { ...b, tabId: 'unknown-tab', regionId: 'unknown-region' }], active: a } }))
  expect(slot().querySelector('.retained-workbench-view')).toBe(original); expect(address()).toBe(field)
  expect(dom.container.querySelector('.survey-panel-status')).toBeNull()
  expect(dom.container.querySelectorAll('.global-survey-surface .retained-workbench-view')).toHaveLength(2)
  expect(useAppStore.getState().layouts[workspace.id]).toBe(layout); expect(api.browser.create).not.toHaveBeenCalled(); healthy()
})

it('leaves parked knowledge lists alone when the main window resizes within a layout', async () => {
  const width = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1400)
  try {
    await renderApp()
    await enterSurvey()
    await act(async () => useAppStore.setState({ mainSurface: 'recall' }))
    const byName = (name: string) => dom.container.querySelector(`[aria-label="Open ${name} in separate window"]`)
    await vi.waitFor(async () => { await act(async () => {}); expect(byName('Recall')).not.toBeNull() })
    await dom.click('[aria-label="Space: show terminal and file workbench"]')
    const survey = byName('Survey'), recall = byName('Recall')
    expect(survey).not.toBeNull()
    expect(recall).not.toBeNull()
    const before = { ...observation.titlebars }
    const parents = observation.survey.length
    for (const next of [1401, 1402, 1403]) {
      width.mockReturnValue(next)
      await act(async () => { window.dispatchEvent(new Event('resize')) })
    }
    expect(observation.survey.length - parents).toBeGreaterThanOrEqual(3)
    expect({ survey: observation.titlebars.survey - before.survey, recall: observation.titlebars.recall - before.recall }).toEqual({ survey: 0, recall: 0 })
    await enterSurvey()
    expect(byName('Survey')).toBe(survey)
    expect(observation.titlebars.survey).toBeGreaterThan(before.survey)
    await act(async () => useAppStore.setState({ mainSurface: 'recall' }))
    expect(byName('Recall')).toBe(recall)
    expect(observation.titlebars.recall).toBeGreaterThan(before.recall)
  } finally { width.mockRestore() }
})

it('keeps the spatial projection stable for status clocks and unreferenced Sessions but updates exact execution facts', async () => {
  const unrelated = composerSession('unreferenced-agent')
  useAppStore.setState({ sessions: [session, unrelated] })
  await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageB.regionId)
  // A cold browser module first mounts the opening state for this exact Region.
  await act(async () => { await vi.dynamicImportSettled() })
  expect(useAppStore.getState().surveyZoneSelection?.active?.regionId).toBe(pageB.regionId)
  const first = observation.survey.at(-1)!, original = slot().querySelector('.retained-workbench-view')!, field = address()
  await fill(field, 'Retain stable directory input'); field.setSelectionRange(3, 12)
  const statusOnly = { ...session, updatedAt: _tailFixtureEpoch(0, 0, 5), latestOutputBytes: 120, status: { ...session.status, observedAt: _tailFixtureEpoch(0, 0, 5) } }
  const unrelatedChanged = { ...unrelated, updatedAt: _tailFixtureEpoch(0, 0, 6), hostId: 'another-host', workspacePath: _hygiene_fixturePath("unrelated"), status: { ...unrelated.status, observedAt: _tailFixtureEpoch(0, 0, 6) } }
  await act(async () => useAppStore.setState({ sessions: [statusOnly, unrelatedChanged] }))
  const after = observation.survey.at(-1)!
  expect(after.catalog).toBe(first.catalog); expect(after.projection).toBe(first.projection); expect(after.viewTargets).toBe(first.viewTargets)
  expect(slot().querySelector('.retained-workbench-view')).toBe(original); expect(address()).toBe(field)
  expect([field.selectionStart, field.selectionEnd]).toEqual([3, 12]); expect(field.value).toBe('Retain stable directory input')
  const changed = { ...statusOnly, hostId: 'changed-host', workspacePath: _hygiene_fixturePath("changed-resource"), control: { ...statusOnly.control, run: { ...statusOnly.control.run, runId: 'changed-run' } } }
  await act(async () => useAppStore.setState({ sessions: [changed, unrelatedChanged] }))
  const related = observation.survey.at(-1)!
  expect(related.catalog).not.toBe(first.catalog)
  expect(related.catalog!.regions.find(region => region.regionId === agent.regionId)).toMatchObject({ runId: 'changed-run', execution: { hostId: 'changed-host', cwd: _hygiene_fixturePath("changed-resource") } })
  await dom.click('[aria-label="Space: show terminal and file workbench"]')
  const hidden = observation.survey.at(-1)!
  await act(async () => useAppStore.setState({ sessions: [{ ...changed, updatedAt: _tailFixtureEpoch(0, 0, 9), workspacePath: _hygiene_fixturePath("hidden-resource") }, unrelatedChanged] }))
  expect(observation.survey.at(-1)!.catalog).toBe(hidden.catalog)
  expect(api.browser.create).not.toHaveBeenCalled(); expect(api.sessions.stop).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs[mixed.id]!.regions[agent.regionId]).toEqual(agent)
})

it('flat list keeps exact original order across projects, worktrees, Scratch and unknown sources without group headers', async () => {
  const branch = { ...workspace, id: 'branch-workspace', kind: 'worktree' as const, path: _hygiene_fixturePath("repo/.worktrees/research"), repoPath: _hygiene_fixturePath("repo"), branch: 'research' }
  const remote = { ...workspace, id: 'remote-workspace', hostId: 'remote' }
  const different = { ...workspace, id: 'different-workspace', path: _hygiene_fixturePath("different") }
  const scratch = { ...workspace, id: SCRATCH_WORKSPACE_ID, path: _hygiene_fixturePath("topics"), name: 'Scratch' }
  const unknown = createWorkbenchTab('unknown-resource-tab', { ...pageC, workspaceId: 'missing-workspace', browserId: 'unknown-browser', regionId: 'unknown-resource-region' })
  unknown.space = { zoneId: 'retained-unknown-zone', spaceId: directoryIdentity('local', _hygiene_fixturePath("missing")) }
  const additional = [branch, remote, different, scratch].map(resource => createWorkbenchTab(`tab-${resource.id}`, { ...pageC, workspaceId: resource.id, browserId: `browser-${resource.id}`, regionId: `region-${resource.id}` }))
  const topics = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'].map(id => ({ id: 'view:' + id, title: 'Same Topic', summary: '', directoryPath: (_hygiene_fixturePath("topics/") + (id) + ""), topicPath: (_hygiene_fixturePath("topics/") + (id) + "/topic.md"), collaborators: [] }))
  const originalZone = originalZoneId(), rootSpace = directoryIdentity(workspace.hostId, workspace.path)
  useAppStore.setState({ config: { ...composerConfig, workspaces: [branch, workspace, remote, different, scratch] },
    tabs: Object.fromEntries([mixed, ...additional, unknown].map(tab => [tab.id, tab])),
    layouts: Object.fromEntries([workspace, branch, remote, different, scratch, { id: 'missing-workspace' }].map(resource => [resource.id, createWorkspaceLayout(`group-${resource.id}`, resource.id === workspace.id ? [mixed.id] : resource.id === 'missing-workspace' ? [unknown.id] : [`tab-${resource.id}`])])),
    spaceZoneBindings: { [originalZone]: { spaceId: rootSpace, workspaceId: workspace.id, relations: Object.fromEntries(topics.map(topic => [directoryIdentity(scratch.hostId, topic.directoryPath), true])) } },
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics, error: null, reading: false } } })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(topics)
  const source = vi.spyOn(useAppStore.getState(), 'selectWorkspace').mockResolvedValue(undefined)
  useAppStore.setState({ surveyCollectedZones: Object.fromEntries(catalog().zones.map(zone => [zone.zoneId, true])) })
  await renderApp(); await enterSurvey(); await choose(originalZone)
  const rows = [...dom.container.querySelectorAll<HTMLElement>('.survey-page-list > [data-survey-zone-id]')]
  expect(rows.map(row => row.dataset.surveyZoneId)).toEqual(catalog().zones.map(zone => zone.zoneId))
  expect(rows).toHaveLength(6)
  expect(dom.container.querySelector('[data-survey-project-id]')).toBeNull()
  const original = useAppStore.getState()
  expect(rows[0]!.textContent).not.toContain('No Topic links')
  expect(rows[0]!.textContent).not.toContain('Human control')
  expect(rows.at(-1)!.dataset.surveyZoneId).toBe('retained-unknown-zone')
  expect(rows.at(-1)!.querySelector('.survey-item strong')!.textContent).toBe('Same title')
  await openItemOptions()
  const sourceAction = document.querySelector<HTMLElement>(`[aria-label="Open resource Workspace: ${workspace.name}, ${workspace.hostId}, ${workspace.path}"]`)!
  expect(sourceAction).not.toBeNull()
  await act(async () => sourceAction.click())
  expect(source).toHaveBeenCalledExactlyOnceWith(workspace.id)
  expect(useAppStore.getState().surveyZoneSelection).toBe(original.surveyZoneSelection); expect(useAppStore.getState().tabs).toBe(original.tabs)
  expect(useAppStore.getState().layouts).toBe(original.layouts); expect(api.browser.create).not.toHaveBeenCalled(); healthy()
})

it('resizes the actual Survey sidebar with pointer and keyboard while preserving its original work surface and saved preference in narrow space', async () => {
  await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageB.regionId)
  const sidebar = dom.container.querySelector<HTMLElement>('[aria-label="Exploration navigation"]')!, handle = sidebar.querySelector<HTMLElement>('[aria-label="Resize Survey items"]')!
  const state = useAppStore.getState(), original = slot().querySelector('.retained-workbench-view')!, field = address()
  await fill(field, 'Original sidebar input'); field.setSelectionRange(2, 9)
  expect(handle.getAttribute('aria-orientation')).toBe('vertical'); expect(sidebar.style.width).toBe('220px')
  await act(async () => handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 220 })))
  await act(async () => { window.dispatchEvent(new MouseEvent('mousemove', { clientX: 260 })); await new Promise(requestAnimationFrame) })
  expect(sidebar.style.width).toBe('260px'); expect(useAppStore.getState().surveySidebarWidth).toBe(220)
  await act(async () => window.dispatchEvent(new MouseEvent('mouseup')))
  expect(useAppStore.getState().surveySidebarWidth).toBe(260)
  for (const [key, width] of [['ArrowRight', 276], ['End', 280], ['Home', 176], ['ArrowLeft', 176]] as const) {
    await act(async () => handle.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
    expect(useAppStore.getState().surveySidebarWidth).toBe(width); expect(handle.getAttribute('aria-valuenow')).toBe(String(width))
  }
  await act(async () => useAppStore.getState().setSurveySidebarWidth(400))
  expect(sidebar.style.width).toBe('280px'); expect(useAppStore.getState().surveySidebarWidth).toBe(400)
  const saved = useAppStore.persist.getOptions().partialize!(useAppStore.getState())
  expect(saved.surveySidebarWidth).toBe(400); expect(restorePersistedUiState(composerConfig, saved).surveySidebarWidth).toBe(400)
  expect(restorePersistedUiState(composerConfig, { ...saved, surveySidebarWidth: Number.NaN }).surveySidebarWidth).toBe(220)
  expect(useAppStore.getState().layouts).toBe(state.layouts); expect(useAppStore.getState().tabs).toBe(state.tabs)
  await dom.click('[aria-label="Space: show terminal and file workbench"]'); await enterSurvey()
  expect(sidebar.style.width).toBe('280px'); expect(useAppStore.getState().surveySidebarWidth).toBe(400)
  expect(slot().querySelector('.retained-workbench-view')).toBe(original); expect(address()).toBe(field); expect(field.value).toBe('Original sidebar input')
  expect([field.selectionStart, field.selectionEnd]).toEqual([2, 9]); expect(useAppStore.getState().layouts).toEqual(state.layouts)
  expect(projectPersistedWorkbench(useAppStore.getState())).toEqual(projectPersistedWorkbench(state))
  expect(useAppStore.getState().surveyZoneSelection).toEqual(state.surveyZoneSelection)
  expect(api.browser.create).not.toHaveBeenCalled(); healthy()
})

it('reopens Survey with a quietly focused original address and explicit history intent', async () => {
  const history = vi.spyOn(api.browser, 'listInputHistory').mockResolvedValue({
    scope: { workspaceId: workspace.id, profileId: browser.profileId! },
    entries: [{ text: 'retained search', submittedAt: _historyFixtureEpoch(0, 0, 1) }]
  })
  await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageB.regionId)
  const field = address(), original = slot().querySelector('.retained-workbench-view')
  await vi.waitFor(() => expect(document.activeElement).toBe(field))
  expect(field.getAttribute('aria-expanded')).toBe('false')
  expect(document.querySelector('[aria-label="Browser input history"]')).toBeNull()
  await dom.click('[aria-label="Space: show terminal and file workbench"]')
  history.mockClear()
  await enterSurvey()
  await vi.waitFor(() => expect(document.activeElement).toBe(field))
  expect(address()).toBe(field)
  expect(slot().querySelector('.retained-workbench-view')).toBe(original)
  expect(field.getAttribute('aria-expanded')).toBe('false')
  expect(history).not.toHaveBeenCalled()
  await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  expect(history).toHaveBeenCalledExactlyOnceWith({ kind: 'browser', browserId: pageB.browserId, profileId: pageB.profileId })
  expect(document.querySelector('[aria-label="Browser input history"]')?.textContent).toContain('retained search')
  await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(document.querySelector('[aria-label="Browser input history"]')).toBeNull()
  expect(document.activeElement).toBe(field)
  expect(api.browser.navigate).not.toHaveBeenCalled()
  healthy()
})

it('controls Tab and Region selection without moving Space focus or the original editor caret', async () => {
  const second = createWorkbenchTab('second', pageC)
  useAppStore.setState({ tabs: { [mixed.id]: mixed, [second.id]: second }, layouts: { [workspace.id]: createWorkspaceLayout('original-group', [mixed.id, second.id]) } })
  await renderApp(); await act(async () => useAppStore.getState().focusRegion(workspace.id, mixed.id, agent.regionId, 'keyboard'))
  const before = useAppStore.getState(), terminal = dom.container.querySelector('[data-terminal-probe]')!
  await enterSurvey(); await choose(); await selectRegion(pageB.regionId)
  const field = address(); await fill(field, 'Unsubmitted address'); field.focus(); field.setSelectionRange(3, 14)
  const originalLayout = useAppStore.getState().layouts
  await act(async () => field.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
  expect(useAppStore.getState().surveyZoneSelection?.active?.regionId).toBe(pageB.regionId)
  expect(useAppStore.getState().regionCaretFocus).toBeNull(); expect(useAppStore.getState().retainedSpatialFocus).toBe(before.retainedSpatialFocus)
  expect(useAppStore.getState().layouts).toBe(originalLayout); expect([field.selectionStart, field.selectionEnd]).toEqual([3, 14])
  await dom.click('.global-survey-surface [data-workbench-tab-id="second"].workbench-tab')
  expect(useAppStore.getState().surveyZoneSelection?.active?.tabId).toBe(second.id)
  expect(useAppStore.getState().layouts).toBe(originalLayout)
  await dom.click('.global-survey-surface [data-workbench-tab-id="mixed"].workbench-tab')
  await selectRegion(pageB.regionId)
  expect(address()).toBe(field); expect(address().value).toBe('Unsubmitted address')
  expect(slot().querySelector('[data-terminal-probe]')).toBe(terminal); healthy()
})

it('creates an original temporary Zone from raw central input and navigates the same Browser in Survey', async () => {
  await realNameOwner(); await renderApp(); await enterSurvey()
  const createPage = vi.spyOn(useAppStore.getState(), 'createSurveyBrowser')
  await fill(dom.container.querySelector<HTMLInputElement>('.browser-start-page__input input')!, '  protocol notes  ')
  await submit(dom.container.querySelector<HTMLFormElement>('.browser-start-page__input')!)
  expect(createPage).toHaveBeenCalledOnce()
  const page = await createPage.mock.results[0]!.value
  const reference = page.reference!
  const selection = useAppStore.getState().surveyZoneSelection
  const browserId = page.createdBrowser!.id
  expect(selection).toEqual({ kind: 'page', regionId: reference.regionId, browserId })
  expect(page.zone.zoneId).not.toBe(originalZoneId())
  expect(useAppStore.getState().surveyCollectedZones).toEqual({})
  expect(useAppStore.getState().surveyPageReferences).toContainEqual({ regionId: reference.regionId, browserId })
  expect(useAppStore.getState().tabs[reference.tabId]!.space?.zoneId).toBe(page.zone.zoneId)
  expect(api.browser.create).toHaveBeenCalledExactlyOnceWith(browserId, '  protocol notes  ', SCRATCH_WORKSPACE_ID, undefined, 'normal')
  expect(useAppStore.getState().layouts[workspace.id]!.groups[0]!.activeTabId).toBe(mixed.id)
  const field = () => dom.container.querySelector<HTMLInputElement>(`.global-survey-surface [data-workbench-region-id="${reference.regionId}"] [aria-label="Browser address"]`)!
  await vi.waitFor(() => expect(field()).not.toBeNull())
  await fill(field(), '  second raw query  '); await submit(field().form!)
  expect(api.browser.navigate).toHaveBeenLastCalledWith(browserId, '  second raw query  ')
  expect(useAppStore.getState().tabs[reference.tabId]!.regions[reference.regionId]).toMatchObject({ url: '  second raw query  ' })
  expect(useAppStore.getState().surveyZoneSelection).toBe(selection); expect(useAppStore.getState().mainSurface).toBe('survey')
  healthy()
})

it('retries an attached Browser after a late reply failure without creating another Zone or Browser', async () => {
  const realCreate = useAppStore.getState().createBrowser, createZone = vi.spyOn(useAppStore.getState(), 'createWorkbenchZone')
  const create = vi.fn(async (...args: Parameters<typeof realCreate>) => { await realCreate(...args); throw new Error('Late attachment receipt failed') })
  useAppStore.setState({ createBrowser: create })
  await renderApp(); await enterSurvey()
  const field = dom.container.querySelector<HTMLInputElement>('.browser-start-page__input input')!
  await fill(field, 'Retain this query'); await submit(field.form!)
  expect(createZone).toHaveBeenCalledTimes(1); expect(api.browser.create).toHaveBeenCalledTimes(1)
  const attachedTabs = useAppStore.getState().tabs
  const attached = Object.values(attachedTabs).find(tab => tab.id !== mixed.id)!
  expect(attached.regions[attached.layout.activeRegionId]?.kind).toBe('browser')
  expect(dom.container.querySelector('.survey-error')?.textContent).toContain('Late attachment receipt failed')
  await dom.click('.survey-error button')
  expect(createZone).toHaveBeenCalledTimes(1); expect(create).toHaveBeenCalledTimes(1); expect(api.browser.create).toHaveBeenCalledTimes(1)
  expect(useAppStore.getState().tabs).toBe(attachedTabs)
  expect(useAppStore.getState().surveyZoneSelection?.active?.tabId).toBe(attached.id); healthy()
})

it('keeps the same failed exact preparation and refuses to reclaim it after another healthy Region appears', async () => {
  vi.mocked(api.browser.create).mockRejectedValueOnce(new Error('Native create failed')).mockRejectedValueOnce(new Error('Retry failed'))
  const createZone = vi.spyOn(useAppStore.getState(), 'createWorkbenchZone')
  await renderApp(); await enterSurvey()
  const field = dom.container.querySelector<HTMLInputElement>('.browser-start-page__input input')!
  await fill(field, 'Keep query'); await submit(field.form!)
  const launcher = Object.values(useAppStore.getState().tabs).find(tab => tab.id !== mixed.id)!
  await submit(field.form!)
  expect(createZone).toHaveBeenCalledTimes(1); expect(api.browser.create).toHaveBeenCalledTimes(2)
  expect(api.browser.create).toHaveBeenNthCalledWith(2, launcher.layout.activeRegionId, 'Keep query', SCRATCH_WORKSPACE_ID, undefined, 'normal')
  await act(async () => useAppStore.getState().splitRegion(SCRATCH_WORKSPACE_ID, launcher.id, launcher.layout.activeRegionId, 'right'))
  const changed = useAppStore.getState().tabs[launcher.id]
  await submit(field.form!)
  expect(createZone).toHaveBeenCalledTimes(1); expect(api.browser.create).toHaveBeenCalledTimes(2)
  expect(useAppStore.getState().tabs[launcher.id]).toBe(changed); expect(Object.keys(useAppStore.getState().tabs)).toHaveLength(2)
  expect(dom.container.querySelector('.survey-error')?.textContent).toContain('content and exact reference are kept'); healthy()
})

it('adds a Tab and splits a Region through the original default Zone controls', async () => {
  const launcher = vi.spyOn(useAppStore.getState(), 'openLauncher')
  await renderApp(); await enterSurvey(); await choose()
  const before = useAppStore.getState(); await dom.click('.global-survey-surface [title="New tab"]')
  const selection = useAppStore.getState().surveyZoneSelection!, reference = selection.active!
  expect(launcher).toHaveBeenLastCalledWith({ workspaceId: workspace.id, displayWorkspaceId: workspace.id, tabGroupId: 'original-group', zoneId: selection.zoneId, reveal: false })
  expect(useAppStore.getState().tabs[reference.tabId]?.space?.zoneId).toBe(selection.zoneId)
  expect(useAppStore.getState().tabs[reference.tabId]?.regions[reference.regionId]?.kind).toBe('browser')
  expect(api.browser.create).toHaveBeenLastCalledWith(reference.regionId, 'about:blank', workspace.id, undefined, undefined)
  const blankInput = selectedRegion().querySelector<HTMLInputElement>('[aria-label="Search or enter a web address"]')!
  expect(blankInput).not.toBeNull(); expect(document.activeElement).toBe(blankInput)
  expect(useAppStore.getState().layouts[workspace.id]!.groups[0]!.activeTabId).toBe(before.layouts[workspace.id]!.groups[0]!.activeTabId)
  expect(slot().querySelector('[aria-label="Split current tab to the right"]')).toBeNull()
  await dom.click('.global-survey-surface [aria-label="Split current tab to the right"]')
  expect(Object.keys(useAppStore.getState().tabs[reference.tabId]!.regions)).toHaveLength(2)
  expect(useAppStore.getState().tabs[reference.tabId]!.layout.root.type).toBe('split')
  expect(useAppStore.getState().surveyZoneSelection?.active?.tabId).toBe(reference.tabId); healthy()
})

it('creates a Tab in the original Zone composition while preserving foreign aliases', async () => {
  const source = useAppStore.getState().layouts[workspace.id]!, foreignLayout = createWorkspaceLayout('display-first', [])
  foreignLayout.groups.push({ id: 'display-second', tabOrder: [mixed.id], activeTabId: mixed.id, recentTabIds: [mixed.id] })
  foreignLayout.root = { type: 'split', direction: 'horizontal', ratio: 0.5, first: { type: 'leaf', groupId: 'display-first' }, second: { type: 'leaf', groupId: 'display-second' } }
  const reference = { displayWorkspaceId: otherWorkspace.id, groupId: 'display-second', tabId: mixed.id, regionId: pageB.regionId }
  useAppStore.setState({ config: { ...composerConfig, workspaces: [workspace, otherWorkspace] },
    layouts: { [workspace.id]: source, [otherWorkspace.id]: foreignLayout }, surveyZoneSelection: { zoneId: originalZoneId(), selection: [reference], active: reference } })
  const launcher = vi.spyOn(useAppStore.getState(), 'openLauncher')
  await renderApp(); await enterSurvey(); await dom.click('.global-survey-surface [title="New tab"]')
  const current = useAppStore.getState(), created = current.surveyZoneSelection!.active!
  expect(launcher).toHaveBeenLastCalledWith({ workspaceId: workspace.id, displayWorkspaceId: workspace.id, tabGroupId: 'original-group', zoneId: originalZoneId(), reveal: false })
  expect(current.tabs[created.tabId]?.workspaceId).toBe(workspace.id)
  expect(current.layouts[workspace.id]!.groups[0]!.tabOrder).toEqual([mixed.id,created.tabId])
  expect(current.layouts[otherWorkspace.id]).toBe(foreignLayout)
  expect(current.activeWorkspaceId).toBe(workspace.id); expect(current.mainSurface).toBe('survey'); healthy()
})

it('keeps unknown member preferences while loading the original Zone and its known members', async () => {
  const valid = surveyInitialZoneSelection(catalog(), originalZoneId(), useAppStore.getState().layouts, useAppStore.getState().tabs, workspace.id).active!
  const unknown = { ...valid, tabId: 'retained-tab', regionId: 'retained-region' }
  const selected = { zoneId: originalZoneId(), selection: [unknown, valid], active: valid }
  useAppStore.setState({ surveyZoneSelection: selected })
  await renderApp(); await enterSurvey()
  expect(useAppStore.getState().surveyZoneSelection).toBe(selected)
  expect(dom.container.querySelector('.survey-panel-status')).toBeNull()
  expect(dom.container.querySelector('.global-survey-surface .retained-workbench-view')).not.toBeNull()
  expect(projectWorkbenchProjection(useAppStore.getState().layouts[workspace.id], useAppStore.getState().tabs, scope(selected)).layout?.groups[0]!.activeTabId).toBe(mixed.id)
  healthy()
})

it('does not multiply Tabs by linked Topics or Regions, and keeps simultaneous original placements honest', async () => {
  const selected = surveyInitialZoneSelection(catalog(), originalZoneId(), useAppStore.getState().layouts, useAppStore.getState().tabs, workspace.id)
  const original = catalog(), projection = scope(selected)
  projection.catalog = { ...original, locations: original.locations.flatMap(location => [location, { ...location, spaceId: 'second-topic' }]) }
  const projected = projectWorkbenchProjection(useAppStore.getState().layouts[workspace.id], useAppStore.getState().tabs, projection)
  expect(projected.layout?.groups[0]!.tabOrder).toEqual([mixed.id]); expect(projected.unsupportedTabIds.size).toBe(0)
  const layout = createWorkspaceLayout('original-group', [mixed.id])
  layout.groups.push({ id: 'other-group', tabOrder: [mixed.id], activeTabId: mixed.id, recentTabIds: [mixed.id] })
  layout.root = { type: 'split', direction: 'horizontal', ratio: 0.5, first: { type: 'leaf', groupId: 'original-group' }, second: { type: 'leaf', groupId: 'other-group' } }
  const ref = { ...selected.active!, groupId: 'other-group' }
  useAppStore.setState({ layouts: { [workspace.id]: layout }, surveyZoneSelection: { ...selected, selection: [selected.active!, ref] } })
  await renderApp(); await enterSurvey()
  const slots = [...dom.container.querySelectorAll<HTMLElement>('.global-survey-surface .workbench-tab-slot')]
  expect(slots).toHaveLength(2); expect(new Set(slots.map(slot => slot.id)).size).toBe(2)
  expect(dom.container.querySelector('.global-survey-surface')!.textContent).toContain('Simultaneous live display is not available')
  expect(dom.container.querySelector('.global-survey-surface .retained-workbench-view')).toBeNull()
  expect(dom.container.querySelectorAll('[data-terminal-probe]')).toHaveLength(1); healthy()
})

it('feeds visibility and memory owners only the selected original tree and hides it through Settings', async () => {
  const foreign = createWorkbenchTab('foreign', { ...pageA, workspaceId: otherWorkspace.id, regionId: 'foreign-page', browserId: 'foreign-browser' })
  useAppStore.setState({ config: { ...composerConfig, workspaces: [workspace, otherWorkspace] }, tabs: { [mixed.id]: mixed, [foreign.id]: foreign },
    layouts: { ...useAppStore.getState().layouts, [otherWorkspace.id]: createWorkspaceLayout('foreign-group', [foreign.id]) } })
  await renderApp(); await enterSurvey(); await choose()
  const latest = observation.memory.at(-1)!
  expect([...latest.input.projectedVisibleTabIds!]).toEqual([mixed.id])
  expect(latest.candidates.map(({ id, visible }) => ({ id, visible }))).toEqual([
    { id: 'page-a', visible: true }, { id: 'page-b', visible: true }, { id: 'file-region', visible: true }, { id: 'foreign-page', visible: false }])
  expect(dom.container.querySelector('[data-terminal-probe="agent-1"]')?.getAttribute('data-visible')).toBe('true')
  await dom.click('[aria-label="Settings"]')
  expect([...observation.memory.at(-1)!.input.projectedVisibleTabIds!]).toEqual([]); healthy()
})

it('restores exact Zone references through storage and original Browser rebuild after restart', async () => {
  await realNameOwner()
  vi.mocked(api.browser.create).mockClear()
  const layout = useAppStore.getState().layouts[workspace.id]!, original = surveyInitialZoneSelection(catalog(), originalZoneId(), useAppStore.getState().layouts, useAppStore.getState().tabs, workspace.id)
  const reference = { ...original.active!, regionId: pageB.regionId }, selection = { ...original, selection: [reference], active: reference }
  const durable = { mainSurface: 'survey', activeWorkspaceId: workspace.id, surveyZoneSelection: selection,
    restoredWorkbench: projectPersistedWorkbench({ tabs: useAppStore.getState().tabs, layouts: { [workspace.id]: layout } }),
    documents: { [key]: { path: file.path, content: 'Unsaved file', revision: 'disk' } }, dirtyDocuments: { [key]: true },
    agentComposerDrafts: { [session.id]: 'Keep my draft' }, agentFocus: useAppStore.getState().agentFocus }
  useAppStore.setState({ loading: true, mainSurface: 'workbench', surveyZoneSelection: null, tabs: {}, layouts: {}, restoredWorkbench: null, sessions: [] })
  localStorage.setItem('agentmux-workbench-v1', JSON.stringify({ version: 1, state: durable })); await useAppStore.persist.rehydrate()
  expect(useAppStore.getState().surveyZoneSelection).toEqual(selection)
  useAppStore.setState({ loading: false }); await renderApp()
  expect(dom.container.querySelector('.workbench-zone-state')).not.toBeNull()
  expect(dom.container.querySelector('.workbench-zone-state-action [data-semantic-icon]')).toBeNull()
  expect(dom.container.querySelector('.survey-panel-status')).toBeNull()
  vi.spyOn(api.config, 'get').mockResolvedValue(composerConfig); vi.spyOn(api.providers, 'list').mockResolvedValue({ catalog: [], warnings: [] })
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [session], timelines: {}, recoveryCandidates: [] })
  vi.mocked(api.browser.create).mockImplementation(async id => id === browser.id ? browser : { ...browser, ...pageB, id })
  let dispose!: () => void
  await act(async () => { dispose = await realInitialize() })
  try {
    expect(useAppStore.getState().surveyZoneSelection).toEqual(selection)
    expect(selectedRegion().querySelector('[data-native-browser-stage]')?.getAttribute('data-native-browser-stage')).toBe(pageB.browserId)
    expect(useAppStore.getState().layouts[workspace.id]).toEqual(layout); expect(api.browser.create).toHaveBeenCalledTimes(2); healthy()
  } finally { dispose() }
})

it('keeps research capture cancellable when Topic discovery is unknown without changing original bindings', async () => {
  const call = vi.spyOn(api.topics, 'call').mockRejectedValue(new Error('Topic discovery failed'))
  const change = vi.spyOn(useAppStore.getState(), 'setZoneSpaceRelation')
  await renderApp(); await enterSurvey(); await choose()
  const owner = useAppStore.getState(), originalBindings = catalog().bindings
  await captureScope('research')
  expect(call).toHaveBeenCalledExactlyOnceWith('topic.ls', {})
  expect(captureDialog().textContent).toContain('Research: Agent')
  expect(captureDialog().textContent).toContain('Topic discovery failed')
  expect([...captureDialog().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Continue')!.disabled).toBe(true)
  expect(change).not.toHaveBeenCalled()
  await dialogButton(captureDialog(), 'Cancel')
  expect(captureDialog()).toBeNull()
  expect(useAppStore.getState().tabs).toBe(owner.tabs); expect(useAppStore.getState().layouts).toBe(owner.layouts)
  expect(useAppStore.getState().surveyZoneSelection).toBe(owner.surveyZoneSelection)
  expect(useAppStore.getState().spaceZoneBindings).toBe(owner.spaceZoneBindings); expect(catalog().bindings).toEqual(originalBindings)
  expect(useAppStore.getState().mainSurface).toBe('survey'); healthy()
})

it('marks Save to Recall as a capture rather than leaving the app, also when only its icon shows', async () => {
  await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageB.regionId)
  const save = document.querySelector<HTMLButtonElement>('[aria-label="Save to Recall"]')
  expect(save, 'A chosen page offers Save to Recall').not.toBeNull()
  expect(save!.querySelector('[data-semantic-icon]')?.getAttribute('data-semantic-icon')).toBe('action.collect-sources')
  const held = useAppStore.getState().surveyZoneSelection
  const create = vi.spyOn(api.files, 'createPublic')
  await dom.click('[aria-label="Hide Survey items"]')
  await dom.click('[aria-label="Save to Recall"]')
  await vi.waitFor(() => expect(document.querySelector('.survey-recall-capture .topic-knowledge-sources p')?.textContent).toBe(pageB.url))
  await dialogButton(document.querySelector('.survey-recall-capture')!, 'Cancel')
  expect(useAppStore.getState().surveyZoneSelection).toBe(held)
  expect(create).not.toHaveBeenCalled()
  healthy()
})

it('keeps the live sidebar width and original work surface when its original save owner reports a host failure', async () => {
  await realNameOwner()
  const dispose = () => {}
  try {
    await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageB.regionId)
    const before = useAppStore.getState(), original = slot().querySelector('.retained-workbench-view')!, selected = before.surveyZoneSelection
    // Settle the prior selection through the original unload writer, then hold its trailing
    // debounce. The completed gesture itself must request a receipt, rather than borrowing a
    // later unrelated write's warning.
    await act(async () => window.dispatchEvent(new Event('pagehide')))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const flush = vi.spyOn(api.ui, 'requestStorageFlush').mockRejectedValue(new Error('Sidebar save is temporarily unavailable.'))
    await dom.click('[aria-label="Resize Survey items"]')
    const handle = dom.container.querySelector('[aria-label="Resize Survey items"]')!
    await act(async () => handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
    await vi.waitFor(() => expect(useAppStore.getState().workbenchSaveWarning).toContain('Sidebar save is temporarily unavailable.'))
    expect(flush).toHaveBeenCalled(); expect(useAppStore.getState().surveySidebarWidth).toBe(236)
    expect(slot().querySelector('.retained-workbench-view')).toBe(original); expect(useAppStore.getState().surveyZoneSelection).toBe(selected)
    expect(useAppStore.getState().layouts).toEqual(before.layouts); expect(useAppStore.getState().tabs).toEqual(before.tabs)
    expect(dom.container.textContent).toContain('Sidebar save is temporarily unavailable.'); expect(api.sessions.stop).not.toHaveBeenCalled()
  } finally { vi.useRealTimers(); dispose() }
})

it('does not let a delayed new item steal a later explicit Zone selection', async () => {
  let finish!: (snapshot: BrowserSnapshot) => void
  vi.mocked(api.browser.create).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await renderApp(); await enterSurvey()
  await dom.click('[aria-label="New webpage"]')
  const nativeId = vi.mocked(api.browser.create).mock.calls[0]![0]
  await choose(); const chosen = useAppStore.getState().surveyZoneSelection
  await act(async () => finish({ ...browser, id: nativeId, url: 'about:blank' }))
  expect(useAppStore.getState().surveyZoneSelection).toBe(chosen)
  expect(Object.values(useAppStore.getState().tabs).flatMap(tab => Object.values(tab.regions)).filter(region => region.kind === 'browser').map(region => region.regionId)).toEqual([pageA.regionId, pageB.regionId, nativeId])
  expect(useAppStore.getState().mainSurface).toBe('survey'); healthy()
})

it.each(['close', 'promote'] as const)('follows the real Region %s result while retaining the original Zone and healthy siblings', async operation => {
  await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageB.regionId)
  const zoneId = useAppStore.getState().surveyZoneSelection!.zoneId
  await act(async () => {
    if (operation === 'close') await useAppStore.getState().closeRegion(workspace.id, mixed.id, pageB.regionId)
    else useAppStore.getState().promoteRegionToTab(workspace.id, mixed.id, pageB.regionId)
  })
  const selected = useAppStore.getState().surveyZoneSelection!
  expect(selected.zoneId).toBe(zoneId); expect(selected.active).not.toBeNull()
  if (operation === 'close') {
    expect(api.browser.close).toHaveBeenCalledExactlyOnceWith(pageB.browserId)
    expect(selected.active?.regionId).not.toBe(pageB.regionId)
    expect(Object.keys(useAppStore.getState().tabs[mixed.id]!.regions)).toEqual(['agent-region', 'page-a', 'file-region'])
  } else {
    expect(selected.active?.tabId).not.toBe(mixed.id); expect(selected.active?.regionId).toBe(pageB.regionId)
    expect(slot().querySelector('[data-native-browser-stage]')?.getAttribute('data-native-browser-stage')).toBe(pageB.browserId)
  }
  expect(dom.container.querySelector('.survey-restore-notice')).toBeNull(); healthy()
})

it('creates a Scratch temporary Zone and a new Tab without inheriting another active Topic', async () => {
  const scratch = { ...workspace, id: SCRATCH_WORKSPACE_ID, name: 'Scratch', path: _hygiene_fixturePath("topics") }
  const existing = createWorkbenchTab('topic-tab', { kind: 'launcher', regionId: 'topic-launcher', workspaceId: scratch.id })
  existing.topicId = 'view:11111111-1111-4111-8111-111111111111'
  const topic = { id: 'view:11111111-1111-4111-8111-111111111111', title: 'Topic', summary: '', directoryPath: _hygiene_fixturePath("topics/.views/11111111-1111-4111-8111-111111111111"), topicPath: _hygiene_fixturePath("topics/.views/11111111-1111-4111-8111-111111111111/topic.md"), collaborators: [] }
  useAppStore.setState({ config: { ...composerConfig, workspaces: [workspace, scratch] }, activeWorkspaceId: scratch.id,
    tabs: { [mixed.id]: mixed, [existing.id]: existing }, layouts: { ...useAppStore.getState().layouts, [scratch.id]: createWorkspaceLayout('scratch-group', [existing.id]) },
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics: [topic], error: null, reading: false } } })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([topic])
  await renderApp(); await enterSurvey(); await dom.click('[aria-label="New webpage"]')
  const selected = useAppStore.getState().surveyZoneSelection!, tab = useAppStore.getState().tabs[selected.active!.tabId]!
  expect(tab.workspaceId).toBe(scratch.id); expect(tab.topicId).toBeUndefined(); expect(tab.space?.zoneId).toBe(selected.zoneId)
  await dom.click('.global-survey-surface [title="New tab"]')
  const next = useAppStore.getState().tabs[useAppStore.getState().surveyZoneSelection!.active!.tabId]!
  expect(next.id).not.toBe(tab.id); expect(next.topicId).toBeUndefined(); expect(next.space?.zoneId).toBe(selected.zoneId)
  expect(useAppStore.getState().tabs[existing.id]).toBe(existing); healthy()
})

it('keeps ordinary manual browsers quiet and retains live Agent and unknown control details', async () => {
  const zoneId = 'regular-browser-zone', id = 'regular-browser-id'
  const manual = { ...browser, id, navigationId: 'regular-navigation', driving: false, activity: { control: 'human' as const, operation: null } }
  const regular = { ...createWorkbenchTab('regular-tab', { ...manual, kind: 'browser' as const, browserId: id, workspaceId: workspace.id, regionId: 'regular-region' }), space: { ...mixed.space!, zoneId } }
  useAppStore.setState(state => ({ tabs: { ...state.tabs, [regular.id]: regular }, layouts: { ...state.layouts, [workspace.id]: createWorkspaceLayout('original-group', [mixed.id, regular.id]) } }))
  await renderApp(); await enterSurvey(); await choose(zoneId)
  const badge = () => dom.container.querySelector<HTMLElement>('[data-survey-zone-id="regular-browser-zone"] .survey-item-activity')!
  expect(badge()).not.toBeNull(); expect(badge().childElementCount).toBe(0)
  const before = useAppStore.getState(), page = slot().querySelector('[data-native-browser-stage]')
  expect(page).not.toBeNull()
  await openItemSubmenu('Item details'); expect(document.querySelector('.survey-item-details-content')!.textContent).toContain('Human control')
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  const operation = { id: 'regular-operation', browserId: id, operator: { id: session.id, name: 'Live operator' }, startedAt: _tailFixtureEpoch(0, 0, 1), phase: 'running' as const, summary: 'Working', url: browser.url, steps: [] }
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: { ...manual, driving: true, activity: { control: 'agent', operation } } }))
  expect(badge().querySelector('svg')).not.toBeNull(); expect(badge().firstElementChild!.getAttribute('aria-label')).toContain('Agent operating'); expect(badge().firstElementChild!.getAttribute('title')).toContain('Live operator')
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: { ...manual, activity: { control: 'human', operation: { ...operation, phase: 'completed', finishedAt: _tailFixtureEpoch(0, 0, 2) } } } }))
  expect(badge().childElementCount).toBe(0)
  // A native observation cannot repair this original owner during the unavailable case.
  vi.spyOn(api.browser, 'restore').mockRejectedValue(new Error('Original native owner unavailable'))
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'unavailable', id, error: 'Native owner unavailable' }))
  expect(badge().firstElementChild!.getAttribute('title')).toContain('Control unknown')
  expect(badge().firstElementChild!.getAttribute('title')).not.toContain('Live operator')
  expect(useAppStore.getState().surveyZoneSelection).toBe(before.surveyZoneSelection)
  // The existing restore service can replace its paint leaf, while the original page stays retained.
  expect(useAppStore.getState().tabs[regular.id]!.regions['regular-region']).toMatchObject({ browserId: id, nativeOwnerUnavailable: true })
  expect(api.browser.create).not.toHaveBeenCalled()
  healthy()
})

it('lists a released or cold page as a quiet parked item and keeps an unavailable owner unknown', async () => {
  const live = { ...browser, id: 'parked-browser', navigationId: 'parked-navigation', activity: { control: 'human' as const, operation: null } }
  const parked = { ...createWorkbenchTab('parked-tab', { ...live, kind: 'browser' as const, browserId: live.id, workspaceId: workspace.id, regionId: 'parked-region' }), space: { ...mixed.space!, zoneId: 'parked-zone' } }
  const cold = { ...createWorkbenchTab('cold-tab', { ...browser, id: 'cold-browser', navigationId: '', nativeOwnerDeferred: true as const, kind: 'browser' as const, browserId: 'cold-browser', workspaceId: workspace.id, regionId: 'cold-region' }), space: { ...mixed.space!, zoneId: 'cold-zone' } }
  useAppStore.setState(state => ({ tabs: { ...state.tabs, [parked.id]: parked, [cold.id]: cold }, layouts: { ...state.layouts, [workspace.id]: createWorkspaceLayout('original-group', [mixed.id, parked.id, cold.id]) } }))
  await renderApp(); await enterSurvey(); await choose()
  for (const zoneId of ['parked-zone', 'cold-zone']) await act(async () => { expect(useAppStore.getState().setSurveyZoneCollected(zoneId, true)).toBe(true) })
  const badge = (zoneId: string) => dom.container.querySelector<HTMLElement>(`[data-survey-zone-id="${zoneId}"] .survey-item-activity`)!
  const details = async (zoneId: string) => {
    const trigger = surveyRow(zoneId).querySelector<HTMLElement>('[data-row-action]')!
    const menu = await rowOptions(zoneId)
    const item = menu.querySelector<HTMLElement>('[aria-label="Item details"]')!
    expect(item).not.toBeNull()
    await act(async () => { item.focus(); item.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
    const text = document.querySelector('.survey-item-details-content')!.textContent
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    await act(async () => menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    await vi.waitFor(() => expect(document.querySelector('.survey-item-menu[role="menu"]')).toBeNull())
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger))
    return text
  }
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'released', id: live.id, navigationId: live.navigationId }))
  for (const zoneId of ['parked-zone', 'cold-zone']) {
    expect(badge(zoneId).childElementCount).toBe(0)
    const text = await details(zoneId)
    expect(text).toContain('Page parked · loads when shown'); expect(text).not.toContain('Control unknown')
  }
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'unavailable', id: live.id, error: 'Native owner unavailable' }))
  expect(badge('parked-zone').firstElementChild!.getAttribute('title')).toContain('Control unknown')
  expect(badge('cold-zone').childElementCount).toBe(0)
  healthy()
})

it('uses the shared avatar roster for actual operators, deduplicates Sessions and preserves overflow and unknown facts', async () => {
  const extra = Array.from({ length: 4 }, (_, index) => ({ ...session, id: `operator-${index}`, executorId: `executor-${index}`, label: `Operator ${index}` }))
  const actors = [session, ...extra]
  let tab = mixed
  for (let index = 0; index < 4; index += 1) {
    const id = `extra-browser-${index}`
    tab = addWorkbenchRegion(tab, pageA.regionId, 'right', { ...browser, id, browserId: id, navigationId: `navigation-${index}`, regionId: id, kind: 'browser', workspaceId: workspace.id })
  }
  useAppStore.setState(state => ({ sessions: actors, tabs: { ...state.tabs, [tab.id]: tab }, config: { ...state.config!, executors: {
    ...state.config!.executors, ...Object.fromEntries(extra.map(actor => [actor.executorId, { ...state.config!.executors[session.executorId]!, id: actor.executorId, avatar: { badge: 'bolt' } }]))
  } } }))
  await renderApp(); await enterSurvey(); await choose()
  const before = useAppStore.getState(), page = slot().querySelector('[data-native-browser-stage]')
  const ids = [browser.id, pageB.browserId, ...extra.map((_, index) => `extra-browser-${index}`)]
  const publish = async (id: string, actor: typeof session, live = true, operationBrowserId = id) => {
    const operation = { id: `operation-${id}`, browserId: operationBrowserId, operator: { id: actor.id, name: actor.label, providerId: actor.providerId }, startedAt: _tailFixtureEpoch(0, 0, 1),
      phase: live ? 'running' as const : 'completed' as const, ...(live ? {} : { finishedAt: _tailFixtureEpoch(0, 0, 2) }), summary: 'Research', url: browser.url, steps: [] }
    await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: { ...browser, id, driving: live, activity: { control: live ? 'agent' : 'human', operation } } }))
  }
  await publish(ids[0]!, session); await publish(ids[1]!, session)
  for (let index = 0; index < extra.length; index += 1) await publish(ids[index + 2]!, extra[index]!)
  const badge = () => dom.container.querySelector<HTMLElement>('[data-survey-zone-id] .survey-item-activity')!
  const roster = () => badge().querySelector<HTMLElement>('.selector-presence')!
  expect(roster()).not.toBeNull(); expect(roster().querySelectorAll('.selector-presence__slot')).toHaveLength(4)
  expect(roster().querySelector('em')!.textContent).toBe('+1')
  expect(roster().getAttribute('aria-label')).toBe(`Agents: ${actors.map(actor => actor.label).join(', ')}`)
  const faces = [...roster().querySelectorAll<HTMLElement>('.agent-avatar')]
  expect(faces.map(face => face.dataset.executorId)).toEqual(actors.slice(0, 4).map(actor => actor.executorId))
  expect(faces[1]!.querySelector('[data-avatar-badge="bolt"]')).not.toBeNull()
  // A different Browser's operation does not establish this page's operator.
  await publish(ids[2]!, extra[0]!, true, 'foreign-browser')
  expect(roster().getAttribute('aria-label')).not.toContain(extra[0]!.label)
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'unavailable', id: ids[3]!, error: 'Unconfirmed owner' }))
  expect(roster().getAttribute('aria-label')).not.toContain(extra[1]!.label)
  expect(badge().firstElementChild!.getAttribute('title')).toContain('Control unknown')
  for (const id of ids) await publish(id, session, false)
  expect(badge().childElementCount).toBe(0)
  expect(useAppStore.getState().surveyZoneSelection).toBe(before.surveyZoneSelection)
  expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(slot().querySelector('[data-native-browser-stage]')).toBe(page)
})

it('keeps Browser control unknown while its native owner is unavailable without retiring the Zone or reusing a completed operator', async () => {
  await renderApp(); await enterSurvey(); await choose()
  const selected = useAppStore.getState().surveyZoneSelection
  const operation = { id: 'op', browserId: browser.id, operator: { id: session.id, name: 'Live operator' }, startedAt: _tailFixtureEpoch(0, 0, 1), phase: 'running' as const, summary: 'Working', url: browser.url, steps: [] }
  const snapshot = { ...browser, driving: true, activity: { control: 'agent' as const, operation } }
  const control = () => dom.container.querySelector<HTMLElement>('[data-survey-zone-id] .survey-item-activity > span')!
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: snapshot }))
  expect(control().title).toContain('Live operator')
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'unavailable', id: browser.id, error: 'Native owner destroyed' }))
  expect(control().title).toContain('Control unknown'); expect(control().title).not.toContain('Live operator')
  expect(useAppStore.getState().surveyZoneSelection).toBe(selected)
  expect(JSON.stringify(projectPersistedWorkbench(useAppStore.getState()))).not.toContain('nativeOwnerUnavailable')
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: { ...snapshot, error: 'Native owner destroyed' } }))
  expect(control().title).toContain('Live operator')
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: { ...snapshot, activity: { control: 'agent', operation: { ...operation, phase: 'completed', finishedAt: _tailFixtureEpoch(0, 0, 2) } } } }))
  expect(control().title).not.toContain('Live operator'); healthy()
})

it('uses the current exact Region slot without painting its parent Tab or sibling Regions and retains unconfirmed references', async () => {
  const before = useAppStore.getState(), reference = { displayWorkspaceId: workspace.id, groupId: 'original-group', tabId: mixed.id, regionId: pageB.regionId }
  const projection: WorkbenchProjection = { entity: { kind: 'region', regionId: pageB.regionId }, presentationId: 'region-surface', displayWorkspaceId: workspace.id, catalog: catalog(), selection: [reference], onSelect: vi.fn() }
  expect(projection.catalog.tabs.find(tab => tab.tabId === mixed.id)!.regionIds).toEqual(['agent-region', 'file-region', 'page-a', 'page-b'])
  await dom.render(<WorkspaceWorkbench workspaceId={workspace.id} viewOwnership="projection" projection={projection} />)
  const regionSlot = dom.container.querySelector<HTMLElement>('.workbench-region-slot')!
  expect(regionSlot).not.toBeNull()
  expect(regionSlot.id).toBe(workbenchRegionProjectionSlotId(`${projection.presentationId}-slot`, reference))
  expect(regionSlot.dataset.workbenchTabId).toBe(mixed.id)
  expect(regionSlot.dataset.workbenchGroupId).toBe('original-group')
  expect(dom.container.querySelector('.pane-group')).toBeNull()
  expect(dom.container.querySelector('[data-workbench-region-id]')).toBeNull()
  expect(projection.selection).toEqual([reference]); expect(projection.onSelect).not.toHaveBeenCalled()
  const held = { ...projection, selection: [{ ...reference, groupId: 'unconfirmed-group' }] }
  await dom.render(<WorkspaceWorkbench workspaceId={workspace.id} viewOwnership="projection" projection={held} />)
  expect(dom.container.querySelector('.workbench-region-slot')).toBeNull()
  expect(dom.container.querySelector('.workspace-workbench')!.textContent).toContain('The selected Tab or Region is still restoring')
  expect(held.selection).toEqual([{ ...reference, groupId: 'unconfirmed-group' }]); expect(held.onSelect).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts); healthy()
})

it('retains explicitly saved research after the last Browser closes without discarding the selected mixed workface', async () => {
  await renderApp(); await enterSurvey(); await choose()
  const before = useAppStore.getState(), selected = before.surveyZoneSelection!, layout = before.layouts[workspace.id]
  expect(before.surveyCollectedZones).toEqual({ [selected.zoneId]: true })
  await act(async () => {
    await useAppStore.getState().closeRegion(workspace.id, mixed.id, pageB.regionId)
    await useAppStore.getState().closeRegion(workspace.id, mixed.id, pageA.regionId)
  })
  const current = useAppStore.getState()
  expect(current.surveyZoneSelection).toEqual(selected)
  expect(current.surveyCollectedZones).toEqual({ [selected.zoneId]: true })
  expect(dom.container.querySelectorAll('[data-survey-zone-id]')).toHaveLength(1)
  expect(dom.container.querySelector('.global-survey-surface')!.textContent).not.toContain('outside the Survey list')
  expect(current.layouts[workspace.id]).toBe(layout)
  expect(Object.keys(current.tabs[mixed.id]!.regions)).toEqual(['agent-region', 'file-region'])
  expect(dom.container.querySelector('.global-survey-surface [data-file-probe]')).not.toBeNull(); healthy()
  expect(useAppStore.getState().surveyCollectedZones).toEqual({ [selected.zoneId]: true })
  expect(dom.container.querySelectorAll('[data-survey-zone-id]')).toHaveLength(1)
})

it('keeps the held exact occurrence when the same retained Item is clicked while its catalog is unconfirmed', async () => {
  await renderApp(); await enterSurvey(); await choose(originalZoneId())
  await selectRegion(pageB.regionId)
  const before = useAppStore.getState(), held = before.surveyZoneSelection!
  expect(held.active).toEqual({ tabId: mixed.id, regionId: pageB.regionId })
  await act(async () => {
    before.setSurveyZoneCollected(held.zoneId, true)
    observation.catalogUnavailable = true
    useAppStore.setState({ config: { ...composerConfig } })
  })
  expect(dom.container.querySelector('[aria-label="Show retained survey item"]')).not.toBeNull()
  await dom.click('[aria-label="Show retained survey item"]')
  const current = useAppStore.getState()
  expect(current.surveyZoneSelection).toBe(held)
  expect(current.surveyZoneSelection?.active).toEqual(held.active)
  expect(current.layouts).toBe(before.layouts); expect(current.tabs).toBe(before.tabs)
  expect(current.surveyCollectedZones).toEqual({ [held.zoneId]: true }); healthy()
})

it('explicitly collapses and restores the sidebar without changing the original Item composition or selection', async () => {
  await renderApp(); await enterSurvey(); await choose()
  const before = useAppStore.getState(), original = slot().querySelector('.retained-workbench-view')!
  expect(before.surveySidebarCollapsed).toBe(false)
  await dom.click('[aria-label="Hide Survey items"]')
  const hidden = dom.container.querySelector<HTMLElement>('[aria-label="Survey items"]')!
  expect(hidden.hidden).toBe(false)
  expect(hidden.inert).toBe(false)
  expect(hidden.querySelector('.survey-item-glyph')).not.toBeNull()
  expect(useAppStore.getState().surveySidebarCollapsed).toBe(true)
  expect(slot().querySelector('.retained-workbench-view')).toBe(original)
  expect(useAppStore.getState().layouts).toEqual(before.layouts); expect(useAppStore.getState().tabs).toEqual(before.tabs)
  expect(useAppStore.getState().surveyZoneSelection).toBe(before.surveyZoneSelection)
  const saved = useAppStore.persist.getOptions().partialize!(useAppStore.getState())
  expect(saved.surveySidebarCollapsed).toBe(true); expect(saved.surveySidebarWidth).toBe(before.surveySidebarWidth)
  await dom.click('[aria-label="Show Survey items"]')
  expect(hidden.hidden).toBe(false); expect(useAppStore.getState().surveySidebarCollapsed).toBe(false)
  expect(slot().querySelector('.retained-workbench-view')).toBe(original); healthy()
})

it('keeps a distinct unnamed exploration instead of concatenating its mixed Tab names', async () => {
  const named = { ...mixed, name: 'Reading notes' }, second = { ...createWorkbenchTab('second', pageC), name: 'Interface draft' }
  useAppStore.setState({ tabs: { [named.id]: named, [second.id]: second }, layouts: { [workspace.id]: createWorkspaceLayout('original-group', [named.id, second.id]) } })
  await renderApp(); await enterSurvey(); await choose()
  const before = useAppStore.getState(), row = dom.container.querySelector<HTMLElement>('.survey-item-row[data-selected="true"]')!
  expect(row.querySelector('.survey-item')).toBeNull()
  expect(row.dataset.headerless).toBe('true')
  expect(row.getAttribute('aria-label')).toBe('Untitled exploration')
  expect(row.querySelectorAll('[data-survey-tab-id]')).toHaveLength(2)
  expect(dom.container.querySelector('.survey-view-controls')).toBeNull()
  expect(row.textContent).not.toContain('2 tabs')
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts); healthy()
})

it.each([false, true])('flat list keeps a confirmed shared name and never borrows one Browser for distinct mixed Tabs (single: %s)', async single => {
  const tab = single ? createWorkbenchTab(mixed.id, pageA) : addWorkbenchRegion(createWorkbenchTab(mixed.id, agent), agent.regionId, 'right', pageA)
  const second = createWorkbenchTab('unnamed-file-tab', file)
  useAppStore.setState({ tabs: single ? { [tab.id]: tab } : { [tab.id]: tab, [second.id]: second },
    layouts: { [workspace.id]: createWorkspaceLayout('original-group', single ? [tab.id] : [tab.id, second.id]) } })
  const before = useAppStore.getState()
  await renderApp(); await enterSurvey(); await choose()
  const row = dom.container.querySelector<HTMLElement>('.survey-item-row[data-selected="true"]')!
  expect(row.querySelector('strong')?.textContent).toBe(single ? browser.title : undefined)
  expect(row.dataset.headerless).toBe(single ? 'false' : 'true')
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(useAppStore.getState().sessions).toBe(before.sessions); expect(useAppStore.getState().documents).toBe(before.documents)
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Keep my draft'); expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('renames an exploration through its real menu without renaming or rebuilding any original Tab', async () => {
  await realNameOwner()
  await renderApp(); await enterSurvey(); await choose()
  const zoneId = originalZoneId(), before = useAppStore.getState()
  const originalView = slot().querySelector('.retained-workbench-view')!
  expect(originalView).not.toBeNull()
  await openItemOptions()
  const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Rename exploration')!
  expect(rename).not.toBeNull(); await act(async () => rename.click())
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Exploration name"]')!
  await fill(input, 'Understanding the workflow'); await submit(input.closest('form')!)
  await vi.waitFor(() => expect(useAppStore.getState().surveyExplorationNames).toEqual({ [zoneId]: 'Understanding the workflow' }))
  await vi.waitFor(() => expect(dom.container.querySelector('.survey-item-row[data-selected="true"] strong')?.textContent).toBe('Understanding the workflow'))
  // The real owner canonicalizes model objects on a watch read; the same mounted view and contents remain.
  expect(useAppStore.getState().tabs).toEqual(before.tabs); expect(useAppStore.getState().layouts).toEqual(before.layouts)
  expect(slot().querySelector('.retained-workbench-view')).toBe(originalView)
  expect(useAppStore.getState().surveyZoneSelection).toBe(before.surveyZoneSelection); healthy()
})

it('restores the exact exploration name through the original UI owner without dropping unknown names', () => {
  const names = { [originalZoneId()]: 'Understanding a workflow', 'retained-unknown-zone': 'Unfinished research' }
  const restored = restorePersistedUiState(composerConfig, { workbenchSpaceSelection: null, surveyExplorationNames: names, surveyCollectedZones: { 'retained-unknown-zone': true } })
  expect(restored.surveyExplorationNames).toEqual(names)
  expect(restored.surveyCollectedZones).toEqual({ 'retained-unknown-zone': true })
})

it('opens the exploration name editor from the collapsed left Organize menu while preserving its original workface', async () => {
  await renderApp(); await enterSurvey(); await choose()
  const before = useAppStore.getState(), original = slot().querySelector('.retained-workbench-view')!
  expect(original).not.toBeNull()
  await dom.click('[aria-label="Hide Survey items"]')
  await openItemOptions()
  const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Rename exploration')!
  expect(rename).not.toBeNull()
  await act(async () => { rename.focus(); rename.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  expect(useAppStore.getState().surveySidebarCollapsed).toBe(false)
  expect(dom.container.querySelector('[aria-label="Survey items"]')!.contains(dom.container.querySelector('[aria-label="Exploration name"]'))).toBe(true)
  expect(useAppStore.getState().surveyZoneSelection).toBe(before.surveyZoneSelection)
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(slot().querySelector('.retained-workbench-view')).toBe(original); healthy()
})

it('opens the sole confirmed occurrence of a never-activated exploration without another panel choice', async () => {
  const original = createWorkbenchTab('original-browser', pageA), untouched = createWorkbenchTab('untouched-browser', pageC)
  const state = useAppStore.getState()
  const created = await state.createWorkbenchZone({ workspaceId: workspace.id, spaceIds: [] })
  untouched.space = { zoneId: created.zone.zoneId, spaceId: directoryIdentity(workspace.hostId, workspace.path) }
  useAppStore.setState({ tabs: { [original.id]: original, [untouched.id]: untouched }, layouts: { [workspace.id]: createWorkspaceLayout('original-group', [original.id, untouched.id]) } })
  const before = useAppStore.getState()
  await renderApp(); await enterSurvey(); await choose(created.zone.zoneId)
  expect(useAppStore.getState().surveyZoneSelection!.active).toEqual({ tabId: untouched.id, regionId: pageC.regionId })
  expect(dom.container.querySelector('.survey-panel-status')).toBeNull()
  expect(dom.container.querySelector('.global-survey-surface [data-workbench-region-id="page-c"]')).not.toBeNull()
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
})

it('uses the shared first-Pane window chrome without replacing the original content or reserving Mac controls on other platforms', async () => {
  const platform = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X)')
  await renderApp(); await enterSurvey(); await choose()
  const surface = dom.container.querySelector<HTMLElement>('.global-survey-surface')!
  expect(surface).not.toBeNull()
  expect(surface.dataset.nativeWindowControls).toBe('true')
  expect(dom.container.querySelector('.topbar')).toBeNull()
  const original = slot().querySelector('.retained-workbench-view')!
  expect(original).not.toBeNull()
  const state = useAppStore.getState(), selection = state.surveyZoneSelection
  const bar = surface.querySelector('.pane-tabbar')!
  expect(bar).not.toBeNull(); expect(bar.querySelectorAll('.survey-window-controls-inset')).toHaveLength(1)
  expect(surface.querySelector('[aria-label="Survey window controls"] [aria-label="Hide Survey items"]')).not.toBeNull()
  await dom.click('[aria-label="Hide Survey items"]')
  expect(surface.style.getPropertyValue('--survey-navigation-width')).toBe('40px')
  expect(bar.querySelectorAll('.survey-window-controls-inset')).toHaveLength(1)
  expect(slot().querySelector('.retained-workbench-view')).toBe(original)
  expect(useAppStore.getState().tabs).toBe(state.tabs); expect(useAppStore.getState().layouts).toBe(state.layouts)
  expect(useAppStore.getState().surveyZoneSelection).toBe(selection)
  platform.mockReturnValue('Mozilla/5.0 (Windows NT 10.0)')
  await dom.click('[aria-label="Show Survey items"]')
  expect(surface.dataset.nativeWindowControls).toBe('false')
  expect(surface.querySelector('.survey-window-controls-inset')).toBeNull()
  expect(slot().querySelector('.retained-workbench-view')).toBe(original); healthy()
})

it('never auto-collects a project Browser or Agent workface when Survey opens', async () => {
  await renderApp()
  const before = useAppStore.getState()
  await enterSurvey()
  expect(dom.container.querySelectorAll('[data-survey-zone-id]')).toHaveLength(0)
  expect(useAppStore.getState().surveyCollectedZones).toEqual({})
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(api.browser.create).not.toHaveBeenCalled(); healthy()
})

it('opens project Browser management locally without creating or collecting Survey content', async () => {
  await renderApp()
  const before = useAppStore.getState()
  await browserMenuAction('Browser tools')
  expect(dom.container.querySelector('[aria-label="Browser management controls"]')).not.toBeNull()
  expect(useAppStore.getState().mainSurface).toBe('workbench')
  expect(useAppStore.getState().surveyCollectedZones).toBe(before.surveyCollectedZones)
  expect(useAppStore.getState().surveyZoneSelection).toBe(before.surveyZoneSelection)
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  await dom.click('[aria-label="Close browser tools"]')
  expect(dom.container.querySelector<HTMLElement>('[aria-label="Browser management controls"]')!.hidden).toBe(true)
  expect(api.browser.create).not.toHaveBeenCalled(); healthy()
})

it('creates independent research from the project page, keeping its original identity and layout selection', async () => {
  await renderApp()
  const before = useAppStore.getState(), source = dom.container.querySelector(`[data-native-browser-stage="${pageA.browserId}"]`)!
  expect(source).not.toBeNull()
  await browserMenuAction('Research in Survey')
  await vi.waitFor(() => expect(useAppStore.getState().mainSurface).toBe('survey'))
  const current = useAppStore.getState(), selected = current.surveyZoneSelection!, target = selected.active!
  expect(selected.zoneId).not.toBe(originalZoneId())
  expect(target.tabId).not.toBe(mixed.id); expect(target.regionId).not.toBe(pageA.regionId)
  expect(current.tabs[target.tabId]!.regions[target.regionId]).toMatchObject({ kind: 'browser', url: pageA.url, workspaceId: workspace.id, browserId: target.regionId })
  expect(api.browser.create).toHaveBeenCalledExactlyOnceWith(target.regionId, pageA.url, workspace.id, undefined, 'normal')
  expect(current.tabs[mixed.id]).toBe(mixed)
  expect(current.layouts[workspace.id]!.groups[0]!.activeTabId).toBe(before.layouts[workspace.id]!.groups[0]!.activeTabId)
  expect(current.surveyCollectedZones).toEqual({ [selected.zoneId]: true })
  expect(current.tabs[mixed.id]!.regions[pageA.regionId]).toMatchObject({ browserId: pageA.browserId, url: pageA.url }); expect(api.browser.close).not.toHaveBeenCalled()
  healthy()
})

it('recovers a project research attachment without minting another research after a late receipt failure', async () => {
  const original = useAppStore.getState().createBrowser
  const create = vi.fn(async (...args: Parameters<typeof original>) => { await original(...args); throw new Error('Late research receipt failed') })
  useAppStore.setState({ createBrowser: create })
  const zone = vi.spyOn(useAppStore.getState(), 'createWorkbenchZone')
  await renderApp(); await browserMenuAction('Research in Survey')
  expect(useAppStore.getState().mainSurface).toBe('workbench')
  expect(dom.container.querySelector('.browser-address-error')?.textContent).toContain('Late research receipt failed')
  await dom.click('.browser-address-error button')
  expect(zone).toHaveBeenCalledTimes(1); expect(api.browser.create).toHaveBeenCalledTimes(1); expect(create).toHaveBeenCalledTimes(1)
  expect(useAppStore.getState().mainSurface).toBe('survey')
  expect(useAppStore.getState().tabs[mixed.id]).toBe(mixed); healthy()
})

it('keeps later navigation when independent project research finishes late', async () => {
  let finish!: (snapshot: BrowserSnapshot) => void
  vi.mocked(api.browser.create).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await renderApp(); await browserMenuAction('Research in Survey')
  await act(async () => useAppStore.getState().setMainSurface('board'))
  const held = useAppStore.getState(), createdTab = Object.values(held.tabs).find(tab => tab.id !== mixed.id)!
  expect(createdTab).toBeDefined()
  await act(async () => finish({ ...browser, id: createdTab.layout.activeRegionId, url: pageA.url }))
  expect(useAppStore.getState().mainSurface).toBe('board')
  expect(useAppStore.getState().surveyZoneSelection).toBe(held.surveyZoneSelection)
  expect(useAppStore.getState().surveyCollectedZones).toEqual({ [createdTab.space!.zoneId]: true })
  healthy()
})

it('starts ordinary browsing with only Scratch and no selected project', async () => {
  useAppStore.setState({ config: { ...composerConfig, workspaces: [scratchWorkspace] }, activeWorkspaceId: null })
  await renderApp(); await enterSurvey()
  const field = dom.container.querySelector<HTMLInputElement>('.browser-start-page__input input')!
  expect(field.disabled).toBe(false)
  expect(dom.container.querySelector('.browser-start-page')!.textContent).not.toContain('Choose a resource workspace')
  await fill(field, 'https://example.test/daily'); await submit(field.form!)
  const state = useAppStore.getState(), reference = state.surveyZoneSelection!.active!
  expect(state.tabs[reference.tabId]!.workspaceId).toBe(SCRATCH_WORKSPACE_ID)
  expect(api.browser.create).toHaveBeenCalledExactlyOnceWith(reference.regionId, 'https://example.test/daily', SCRATCH_WORKSPACE_ID, undefined, 'normal')
  // Survey's resource workspace does not replace the original Work selection.
  expect(state.activeWorkspaceId).toBeNull(); expect(state.tabs[mixed.id]).toBe(mixed)
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('cancels new Topic collection in Survey without creating a destination or moving the original research', async () => {
  const call = knowledgeTransport()
  await renderApp(); await enterSurvey(); await choose()
  const before = useAppStore.getState()
  await captureScope('research')
  await selectValue(captureDialog().querySelector('select')!, '__new_topic__')
  await fill(captureDialog().querySelector('input')!, 'Unsubmitted research')
  await dialogButton(captureDialog(), 'Continue')
  expect(knowledgeDialog().textContent).toContain('Unsubmitted research')
  await dialogButton(knowledgeDialog(), 'Cancel')
  await dialogButton(captureDialog(), 'Cancel')
  expect(call).toHaveBeenCalledExactlyOnceWith('topic.ls', {})
  expect(useAppStore.getState().surveyZoneSelection).toBe(before.surveyZoneSelection)
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(useAppStore.getState().spaceZoneBindings).toBe(before.spaceZoneBindings)
  healthy()
})

it('saves the whole research as a reference to the exact same-name Topic without moving entities or other bindings', async () => {
  const call = knowledgeTransport()
  await renderApp(); await enterSurvey(); await choose()
  const owner = useAppStore.getState(), change = vi.spyOn(owner, 'setZoneSpaceRelation'), zoneId = originalZoneId(), bindings = catalog().bindings
  await captureScope('research')
  expect(call).toHaveBeenCalledExactlyOnceWith('topic.ls', {})
  expect([...captureDialog().querySelectorAll('option')].map(option => option.value)).toEqual(['', '__new_topic__', 'view:a', 'view:b'])
  expect(call.mock.calls.some(([method]) => method === 'topic.knowledge.write')).toBe(false)
  await dialogButton(captureDialog(), 'Cancel')
  expect(change).not.toHaveBeenCalled()
  await captureScope('research'); await selectValue(captureDialog().querySelector('select')!, 'view:b')
  await dialogButton(captureDialog(), 'Continue')
  const editor = knowledgeDialog()
  expect(editor).not.toBeNull(); expect(editor.querySelector('select')!.value).toBe('reference')
  expect(editor.textContent).toContain('Original research')
  await dialogButton(editor, 'Save knowledge')
  expect(call).toHaveBeenLastCalledWith('topic.knowledge.write', expect.objectContaining({ topicId: 'view:b', title: 'Research: Agent',
    form: 'reference', content: '', certainty: 'proposal', expectedRevision: null, sources: [{ kind: 'survey', zoneId }, { kind: 'url', url: pageA.url }, { kind: 'url', url: pageB.url }] }))
  expect(knowledgeDialog()).toBeNull(); expect(captureDialog()).toBeNull(); expect(change).not.toHaveBeenCalled()
  const current = useAppStore.getState()
  expect(current.tabs).toBe(owner.tabs); expect(current.layouts).toBe(owner.layouts)
  expect(current.surveyZoneSelection).toBe(owner.surveyZoneSelection); expect(current.surveyCollectedZones).toBe(owner.surveyCollectedZones)
  expect(current.spaceZoneBindings).toBe(owner.spaceZoneBindings); expect(catalog().bindings).toEqual(bindings)
  expect(current.mainSurface).toBe('survey'); healthy()
})

it('captures the exact selected panel as written knowledge and retains its original source through later selection changes', async () => {
  const call = knowledgeTransport()
  await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageB.regionId)
  const owner = useAppStore.getState(), zoneId = originalZoneId(), selected = owner.surveyZoneSelection!.active!
  const change = vi.spyOn(owner, 'setZoneSpaceRelation')
  await captureScope('panel'); expect(captureDialog().textContent).toContain('Current panel: Agent')
  await selectValue(captureDialog().querySelector('select')!, 'view:a'); await dialogButton(captureDialog(), 'Continue')
  const editor = knowledgeDialog()
  await selectValue(editor.querySelector('select')!, 'derived')
  const content = editor.querySelector('textarea')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(content, 'A conclusion from this panel'); content.dispatchEvent(new Event('input', { bubbles: true })) })
  await act(async () => owner.setSurveyZoneSelection({ ...owner.surveyZoneSelection!, active: { ...selected, regionId: pageA.regionId }, selection: [{ ...selected, regionId: pageA.regionId }] }))
  await dialogButton(editor, 'Save knowledge')
  expect(call).toHaveBeenLastCalledWith('topic.knowledge.write', expect.objectContaining({ topicId: 'view:a', form: 'derived', content: 'A conclusion from this panel',
    sources: [{ kind: 'survey', zoneId, tabId: selected.tabId, regionId: selected.regionId }, { kind: 'url', url: pageB.url }] }))
  expect(change).not.toHaveBeenCalled(); expect(useAppStore.getState().tabs).toBe(owner.tabs)
  expect(useAppStore.getState().layouts).toBe(owner.layouts); expect(useAppStore.getState().spaceZoneBindings).toBe(owner.spaceZoneBindings)
  expect(useAppStore.getState().surveyCollectedZones).toBe(owner.surveyCollectedZones); healthy()
})

it('retains a failed knowledge-save draft and the original research while the content owner is unavailable', async () => {
  const call = knowledgeTransport()
  await renderApp(); await enterSurvey(); await choose()
  const owner = useAppStore.getState(), change = vi.spyOn(owner, 'setZoneSpaceRelation')
  await captureScope('research'); await selectValue(captureDialog().querySelector('select')!, 'view:b'); await dialogButton(captureDialog(), 'Continue')
  const editor = knowledgeDialog(), title = editor.querySelector('input')!
  await fill(title, 'Keep this knowledge draft')
  call.mockRejectedValueOnce(new Error('Save acknowledgement is unavailable'))
  await dialogButton(editor, 'Save knowledge')
  expect(editor.querySelector('input')!.value).toBe('Keep this knowledge draft')
  expect(editor.querySelector('[role="alert"]')!.textContent).toContain('Your draft is kept here.')
  expect(call).toHaveBeenLastCalledWith('topic.knowledge.write', expect.objectContaining({ topicId: 'view:b', title: 'Keep this knowledge draft', sources: [{ kind: 'survey', zoneId: originalZoneId() }, { kind: 'url', url: pageA.url }, { kind: 'url', url: pageB.url }] }))
  expect(change).not.toHaveBeenCalled(); expect(useAppStore.getState().tabs).toBe(owner.tabs); expect(useAppStore.getState().layouts).toBe(owner.layouts)
  expect(useAppStore.getState().surveyZoneSelection).toBe(owner.surveyZoneSelection); healthy()
  await dialogButton(editor, 'Cancel')
  const discard = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Discard draft')!
  expect(discard).toBeDefined()
  await act(async () => discard.click())
  expect(call.mock.calls.filter(([method]) => method === 'topic.knowledge.write')).toHaveLength(1)
})

it('loads the complete original Zone after obsolete display coordinates expire, without requiring a location picker', async () => {
  await renderApp()
  const terminal = dom.container.querySelector('[data-terminal-probe]')!
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.querySelector('[data-file-probe]')).not.toBeNull() })
  const originalFile = dom.container.querySelector('[data-file-probe]')!
  const before = useAppStore.getState()
  const stale = { displayWorkspaceId: 'removed-display', groupId: 'removed-group', tabId: mixed.id, regionId: 'removed-region' }
  await act(async () => { before.setSurveyZoneSelection({ zoneId: originalZoneId(), selection: [stale], active: stale }); before.setMainSurface('survey') })
  await vi.waitFor(() => expect(dom.container.querySelector('.global-survey-surface [data-native-browser-stage]')).not.toBeNull())
  const current = useAppStore.getState()
  expect(current.tabs).toBe(before.tabs); expect(current.layouts).toBe(before.layouts)
  expect(dom.container.querySelector('.global-survey-surface [data-terminal-probe]')).toBe(terminal)
  expect(dom.container.querySelector('.global-survey-surface [data-file-probe]')).toBe(originalFile)
  expect(dom.container.querySelector('.global-survey-surface')!.textContent).not.toContain('Original work surface retained')
  expect(dom.container.querySelector('.survey-panel-status')).toBeNull()
  expect(dom.container.querySelector('.global-survey-surface [data-workbench-zone-id]')?.getAttribute('data-workbench-zone-id')).toBe(originalZoneId())
  healthy()
})

it('uses one whole-Zone unavailable state while preserving its saved reference and other live work', async () => {
  await renderApp()
  const before = useAppStore.getState()
  await act(async () => { before.setSurveyZoneSelection({ zoneId: 'not-available-yet', selection: [], active: null }); before.setMainSurface('survey') })
  expect(dom.container.querySelector('[aria-label="Research unavailable"]')).not.toBeNull()
  expect(dom.container.querySelector('.survey-panel-status')).toBeNull()
  expect(useAppStore.getState().surveyZoneSelection?.zoneId).toBe('not-available-yet')
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
  healthy()
})

it('offers the original Zone controls without an address picker or a Tab-only mode', async () => {
  await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageB.regionId)
  const original=slot().querySelector('.retained-workbench-view'),before=useAppStore.getState()
  expect(original).not.toBeNull(); await openItemOptions()
  expect(document.querySelector('[aria-label="Choose original work surface"]')).toBeNull()
  expect(document.querySelector('[aria-label="View current Survey Tab"]')).toBeNull()
  await act(async()=>document.querySelector('.survey-item-menu')!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})))
  expect(slot().querySelector('.retained-workbench-view')).toBe(original)
  expect(useAppStore.getState().tabs).toBe(before.tabs);expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(useAppStore.getState().surveyZoneSelection).toBe(before.surveyZoneSelection);healthy()
})

it('offers an already-open chooser for the exact ambiguous Survey source without a second disclosure click', async () => {
  await renderApp(); await enterSurvey(); await choose()
  const before = useAppStore.getState(), held = before.surveyZoneSelection
  const create = vi.spyOn(api.files, 'createPublic')
  const row = [...dom.container.querySelectorAll<HTMLElement>('[data-survey-zone-id]')].find(row => row.dataset.surveyZoneId === originalZoneId())!
  await choosePrivateAction(row.querySelector<HTMLElement>('[aria-label^="Options for "]')!, "New Note in Recall")
  // The production parent supplies `open`: a file-level raw-import prohibition would
  // change this already-disclosed exact-location decision for no user benefit.
  await vi.waitFor(() => expect(document.querySelector('[role="menu"] .survey-panel-choice')).not.toBeNull())
  const choices = [...document.querySelectorAll<HTMLElement>('[data-survey-panel-reference]')]
  expect(choices).toHaveLength(2)
  expect(document.querySelector('.survey-recall-capture')).toBeNull(); expect(create).not.toHaveBeenCalled()
  const second = choices.find(item => JSON.parse(item.dataset.surveyPanelReference!).regionId === pageB.regionId)!
  expect(second).toBeDefined()
  await act(async () => second.click())
  await vi.waitFor(() => expect(document.querySelector('.survey-recall-capture')).not.toBeNull())
  expect(document.querySelector('.survey-recall-capture .topic-knowledge-sources p')?.textContent).toBe(pageB.url)
  expect(document.querySelector('[role="menu"] .survey-panel-choice')).toBeNull()
  expect(create).not.toHaveBeenCalled()
  expect(useAppStore.getState().surveyZoneSelection).toBe(held)
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
  healthy()
})

it('ignores stale foreign coordinates while retaining the original page input and every foreign binding', async () => {
  const foreign=createWorkspaceLayout('foreign',[mixed.id])
  useAppStore.setState({config:{...composerConfig,workspaces:[workspace,otherWorkspace]},layouts:{...useAppStore.getState().layouts,[otherWorkspace.id]:foreign}})
  await renderApp();await enterSurvey();await choose();await selectRegion(pageB.regionId)
  const field=address(),original=slot().querySelector('.retained-workbench-view'),before=useAppStore.getState()
  await fill(field,'Keep this address');field.setSelectionRange(1,6)
  await act(async()=>before.setSurveyZoneSelection({zoneId:originalZoneId(),selection:[{displayWorkspaceId:'gone',groupId:'gone',tabId:mixed.id,regionId:pageB.regionId} as never],active:{tabId:mixed.id,regionId:pageB.regionId}}))
  expect(address()).toBe(field);expect(field.value).toBe('Keep this address');expect([field.selectionStart,field.selectionEnd]).toEqual([1,6])
  expect(slot().querySelector('.retained-workbench-view')).toBe(original)
  expect(observation.survey.at(-1)!.projection!.displayWorkspaceId).toBe(workspace.id)
  expect(useAppStore.getState().layouts).toBe(before.layouts);expect(useAppStore.getState().layouts[otherWorkspace.id]).toBe(foreign)
  expect(useAppStore.getState().tabs).toBe(before.tabs);healthy()
})


it('keeps an existing mixed Notebook research Zone available in Survey with every original entity intact', async () => {
  const state = useAppStore.getState(), zoneId = originalZoneId(), originalTab = state.tabs[mixed.id], originalSession = state.sessions[0]
  await api.notebooks.apply({expectedRevision:0,operationId:'mixed-book-existing',change:{kind:'create',notebookId:'original-mixed-book',name:'Mixed research',workface:{zoneId,workspaceId:workspace.id}}})
  await renderApp(); await enterSurvey(); await choose(zoneId)
  expect([...dom.container.querySelectorAll<HTMLElement>('[data-survey-zone-id]')].find(row => row.dataset.surveyZoneId === zoneId)?.querySelector('.survey-item')).toBeDefined()
  expect(useAppStore.getState().tabs[mixed.id]).toBe(originalTab)
  expect(useAppStore.getState().sessions[0]).toBe(originalSession)
  expect(slot().querySelectorAll('[data-workbench-region-id]')).toHaveLength(4)
  expect(api.browser.create).not.toHaveBeenCalled(); healthy()
})


it('keeps a bottom browser action outside the scroll list and collapsed original items selectable', async () => {
  await renderApp(); await enterSurvey(); await choose()
  const nav = dom.container.querySelector<HTMLElement>('.global-survey-surface .survey-navigation')!
  const list = nav.querySelector('.survey-page-list')!, create = nav.querySelector('[aria-label="New webpage"]')!
  expect(list.contains(create)).toBe(false)
  expect(getComputedStyle(nav).transition).toBe('width 180ms ease')
  nav.classList.add('survey-tabs--resizing'); expect(getComputedStyle(nav).transition).toBe('none'); nav.classList.remove('survey-tabs--resizing')
  expect(nav.querySelector('.survey-tabs')!.nextElementSibling?.contains(create)).toBe(true)
  const before = useAppStore.getState(), item = list.querySelector<HTMLButtonElement>('.survey-item')!
  await dom.click('[aria-label="Hide Survey items"]')
  expect(item.closest('[hidden], [inert]')).toBeNull()
  expect(nav.style.width).toBe('40px')
  await act(async () => item.click())
  expect(useAppStore.getState().surveyZoneSelection?.zoneId).toBe(before.surveyZoneSelection?.zoneId)
  expect(useAppStore.getState().tabs).toEqual(before.tabs); healthy()
})

it('creates an Agent launcher in the clicked unselected item through the real Store owner', async () => {
  await realNameOwner()
  await renderApp(); await enterSurvey(); await choose(); await createSurveyResearch()
  const clicked = useAppStore.getState().surveyZoneSelection!.zoneId
  await choose()
  expect(useAppStore.getState().surveyZoneSelection?.zoneId).not.toBe(clicked)
  useLauncherState.getState().setSection(SCRATCH_WORKSPACE_ID, 'agents', 'hidden')
  const owner = vi.spyOn(useAppStore.getState(), 'openLauncher')
  const row = dom.container.querySelector(`[data-survey-zone-id="${clicked}"]`)!
  await choosePrivateAction(row.querySelector<HTMLElement>('[aria-label^="Options for "]')!, "New Agent")
  expect(owner).toHaveBeenCalledOnce()
  expect(owner.mock.calls[0]![0]).toMatchObject({ zoneId: clicked, reveal: false })
  const latest = useAppStore.getState(), ref = latest.surveyZoneSelection!.active!
  expect(latest.surveyZoneSelection!.zoneId).toBe(clicked)
  expect(latest.tabs[ref.tabId]!.space?.zoneId).toBe(clicked)
  expect(latest.tabs[ref.tabId]!.regions[ref.regionId]?.kind).toBe('launcher')
  await vi.waitFor(() => expect(dom.container.querySelector('.global-survey-surface .launch-surface [aria-label="Agent prompt"]')).not.toBeNull())
  healthy()
})

it('saves a note from the clicked unselected item through the real capture and file owners without moving Survey', async () => {
  const notes = { id: '__notes__', name: 'Recall', hostId: 'local', path: _hygiene_fixturePath("notes"), kind: 'folder' as const }
  const source = createWorkbenchTab('other-research', { ...pageC, workspaceId: otherWorkspace.id })
  useAppStore.setState(state => ({ config: { ...state.config!, workspaces: [...state.config!.workspaces, otherWorkspace, notes] },
    tabs: { ...state.tabs, [source.id]: source }, layouts: { ...state.layouts, [otherWorkspace.id]: createWorkspaceLayout('other-group', [source.id]) } }))
  await renderApp(); await enterSurvey()
  await choose(catalog().tabs.find(tab => tab.tabId === source.id)!.zoneId!)
  const clicked = useAppStore.getState().surveyZoneSelection!, browserRef = clicked.active!, originalBrowser = useAppStore.getState().tabs[browserRef.tabId]!.regions[browserRef.regionId]!
  await choose(); const held = useAppStore.getState().surveyZoneSelection
  expect(clicked.zoneId).not.toBe(held!.zoneId)
  expect(originalBrowser).toMatchObject({ kind: 'browser', url: pageC.url })
  vi.spyOn(useAppStore.getState(), 'createWorkbenchZone').mockResolvedValue({ zone: { zoneId: 'notes-capture-zone', workspaceId: notes.id, kind: 'temporary', hostId: 'local', directoryPath: notes.path, name: 'Notes' }, save: { state: 'saved', durable: true }, issues: [] } as never)
  vi.spyOn(api.files, 'readPublic').mockImplementation(async input => ({ resource: { ...input.expectedResource, zoneId: input.zoneId, zonePath: notes.path, path: input.path }, result: { status: 'deleted' } }))
  const write = vi.spyOn(api.files, 'createPublic').mockImplementation(async input => ({ resource: input.expectedResource, result: { status: 'written', revision: 'note-written' } }))
  await rowCreate(clicked.zoneId, 'New Note in Recall')
  await vi.waitFor(() => expect(document.querySelector('.survey-recall-capture')).not.toBeNull())
  const dialog = document.querySelector<HTMLElement>('.survey-recall-capture')!
  await vi.waitFor(() => expect(dialog.querySelector<HTMLSelectElement>('select')!.value).toBe('quick-notes'))
  await dialogButton(dialog, 'Save finding')
  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce())
  await vi.waitFor(() => expect(dialog.textContent).toContain('Open in Recall'))
  expect(write.mock.calls[0]![0].expectedResource.workspaceId).toBe(notes.id)
  const receipt = savedNotes().at(-1)!
  expect(receipt.notebook?.source).toMatchObject({ url: originalBrowser.kind === 'browser' ? originalBrowser.url : '', position: { zoneId: clicked.zoneId, tabId: browserRef.tabId, regionId: browserRef.regionId } })
  expect(useAppStore.getState().surveyZoneSelection).toBe(held)
  expect(useAppStore.getState().tabs[browserRef.tabId]!.regions[browserRef.regionId]).toEqual(originalBrowser)
  healthy()
})

it('shares configurable start-page presentation between the default Survey and its real blank Browser page', async () => {
  await renderApp(); await enterSurvey()
  expect(dom.container.querySelector('.global-survey-surface .browser-start-page__brand h1')?.textContent).toBe('AMUX - Survey')
  expect(dom.container.querySelector('.global-survey-surface .browser-start-page__icon')).toBeNull()
  await dom.click('[aria-label="New webpage"]')
  await vi.waitFor(() => expect(dom.container.querySelector('.global-survey-surface .browser-start-page .browser-start-page__brand h1')?.textContent).toBe('AMUX - Survey'))
  expect(dom.container.querySelector('.global-survey-surface [aria-label="Search or enter a web address"]')).not.toBeNull()
  const original = useAppStore.getState().surveyZoneSelection
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, browser: { ...state.config!.browser, startPage: {
    title: 'Personal research', subtitle: 'Keep useful sources', icon: 'https://images.example.test/icon.png', backgroundImage: 'https://images.example.test/background.jpg', showHistory: false
  } } } })))
  expect(dom.container.querySelector('.global-survey-surface .browser-start-page__brand h1')?.textContent).toBe('Personal research')
  expect(dom.container.querySelector('.global-survey-surface .browser-start-page__icon')?.getAttribute('src')).toBe('https://images.example.test/icon.png')
  expect(dom.container.querySelector('.global-survey-surface .browser-start-page__background')?.getAttribute('src')).toBe('https://images.example.test/background.jpg')
  expect(dom.container.querySelector('.global-survey-surface .browser-start-history')).toBeNull()
  expect(useAppStore.getState().surveyZoneSelection).toBe(original)
  healthy()
})


it('offers the original Browser choice for a multi-Browser note and captures the chosen second source', async () => {
  const write = vi.spyOn(api.files, 'createPublic')
  await renderApp(); await enterSurvey(); await choose()
  expect(useAppStore.getState().surveyZoneSelection!.active!.regionId).toBe(agent.regionId)
  const row = [...dom.container.querySelectorAll<HTMLElement>('[data-survey-zone-id]')].find(item => item.dataset.surveyZoneId === originalZoneId())!
  await choosePrivateAction(row.querySelector<HTMLElement>('[aria-label^="Options for "]')!, "New Note in Recall")
  expect(document.querySelector('.survey-recall-capture')).toBeNull()
  await vi.waitFor(() => expect(document.querySelectorAll('[data-survey-panel-reference]')).toHaveLength(2))
  const second = [...document.querySelectorAll<HTMLElement>('[data-survey-panel-reference]')].find(item => JSON.parse(item.dataset.surveyPanelReference!).regionId === pageB.regionId)!
  const held = useAppStore.getState().surveyZoneSelection
  await act(async () => second.click())
  await vi.waitFor(() => expect(document.querySelector('.survey-recall-capture')).not.toBeNull())
  expect(document.querySelector('.survey-recall-capture')!.textContent).toContain(pageB.url)
  expect(useAppStore.getState().surveyZoneSelection).toBe(held)
  expect(write).not.toHaveBeenCalled(); healthy()
})

it('offers the exact original Group choice for an Agent when the multi-Group active position is unconfirmed', async () => {
  const second = createWorkbenchTab('second', pageC), layout = createWorkspaceLayout('original-group', [mixed.id])
  layout.groups.push({ id: 'second-group', tabOrder: [second.id], recentTabIds: [second.id], activeTabId: second.id })
  layout.root = { type: 'split', direction: 'horizontal', ratio: 0.5, first: { type: 'leaf', groupId: 'original-group' }, second: { type: 'leaf', groupId: 'second-group' } }
  layout.activeGroupId = 'unconfirmed-group'
  useAppStore.setState({ tabs: { [mixed.id]: mixed, [second.id]: second }, layouts: { ...useAppStore.getState().layouts, [workspace.id]: layout } })
  await renderApp(); await enterSurvey(); await choose()
  expect(useAppStore.getState().surveyZoneSelection!.active).toBeNull()
  const owner = vi.spyOn(useAppStore.getState(), 'openLauncher'), held = useAppStore.getState().surveyZoneSelection
  const row = [...dom.container.querySelectorAll<HTMLElement>('[data-survey-zone-id]')].find(item => item.dataset.surveyZoneId === originalZoneId())!
  await choosePrivateAction(row.querySelector<HTMLElement>('[aria-label^="Options for "]')!, "New Agent")
  expect(owner).not.toHaveBeenCalled(); expect(useAppStore.getState().surveyZoneSelection).toBe(held)
  await vi.waitFor(() => expect(document.querySelectorAll('[data-survey-panel-reference]')).toHaveLength(5))
  const choice = [...document.querySelectorAll<HTMLElement>('[data-survey-panel-reference]')].find(item => JSON.parse(item.dataset.surveyPanelReference!).groupId === 'second-group')!
  await act(async () => choice.click())
  expect(owner).toHaveBeenCalledExactlyOnceWith({ workspaceId: workspace.id, displayWorkspaceId: workspace.id, tabGroupId: 'second-group', zoneId: originalZoneId(), reveal: false })
  const ref = useAppStore.getState().surveyZoneSelection!.active!
  expect(useAppStore.getState().layouts[workspace.id]!.groups.find(group => group.id === 'second-group')!.tabOrder).toContain(ref.tabId)
  expect(useAppStore.getState().tabs[ref.tabId]!.regions[ref.regionId]?.kind).toBe('launcher'); healthy()
})

it('uses a confirmed current Browser directly even when its original item has other Browser panels', async () => {
  await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageB.regionId)
  const row = [...dom.container.querySelectorAll<HTMLElement>('[data-survey-zone-id]')].find(item => item.dataset.surveyZoneId === originalZoneId())!
  await choosePrivateAction(row.querySelector<HTMLElement>('[aria-label^="Options for "]')!, "New Note in Recall")
  await vi.waitFor(() => expect(document.querySelector('.survey-recall-capture')).not.toBeNull())
  expect(document.querySelectorAll('[data-survey-panel-reference]')).toHaveLength(0)
  expect(document.querySelector('.survey-recall-capture')!.textContent).toContain(pageB.url); healthy()
})

it('consumes the reported original Browser favicon through the real event reducer and keeps a generic fallback', async () => {
  await renderApp(); await enterSurvey(); await dom.click('[aria-label="New webpage"]')
  const selected = useAppStore.getState().surveyZoneSelection!, ref = selected.active!
  const browser = useAppStore.getState().tabs[ref.tabId]!.regions[ref.regionId]!
  if (browser.kind !== 'browser') throw new Error('Actual Browser creation required')
  const row = [...dom.container.querySelectorAll<HTMLElement>('[data-survey-zone-id]')].find(item => item.dataset.surveyZoneId === selected.zoneId)!
  const data = 'data:image/png;base64,iVBORw0KGgo='
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: { ...browser, faviconDataUrl: data } }))
  expect(row.querySelector('img')?.getAttribute('src')).toBe(data)
  const image = row.querySelector('img')!
  await act(async () => image.dispatchEvent(new Event('error')))
  expect(image.hidden).toBe(true); expect(row.querySelector('.survey-page-favicon svg')).not.toBeNull()
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: { ...browser, faviconDataUrl: undefined, navigationId: 'next-document' } }))
  expect(row.querySelector('img')).toBeNull()
  expect(useAppStore.getState().surveyZoneSelection).toBe(selected); healthy()
})

it('keeps a Survey page icon through release and restore and shows the last-seen icon of a cold page from Main', async () => {
  const seen = 'data:image/png;base64,iVBORw0KGgo=', address = 'https://example.test/seen'
  const read = vi.spyOn(api.browser, 'getLastSeenFavicons').mockResolvedValue({})
  const restore = vi.spyOn(api.browser, 'restore').mockImplementation(async id => ({ ...browser, id, url: address, navigationId: 'restored-document' }))
  await renderApp(); await enterSurvey(); await dom.click('[aria-label="New webpage"]')
  const first = useAppStore.getState().surveyZoneSelection!, ref = first.active!
  const surface = () => useAppStore.getState().tabs[ref.tabId]!.regions[ref.regionId]!
  const created = surface()
  if (created.kind !== 'browser') throw new Error('Actual Browser creation required')
  const page = { ...created, url: address }
  const row = () => [...dom.container.querySelectorAll<HTMLElement>('[data-survey-zone-id]')].find(item => item.dataset.surveyZoneId === first.zoneId)!
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: { ...page, faviconDataUrl: seen } }))
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'released', id: page.id, navigationId: page.navigationId }))
  await vi.waitFor(() => expect(surface()).toMatchObject({ navigationId: 'restored-document', url: address }))
  expect(restore).toHaveBeenCalledExactlyOnceWith(page.browserId, expect.anything())
  expect(surface()).toMatchObject({ faviconDataUrl: seen, faviconRemembered: true })
  expect(row().querySelector('img')?.getAttribute('src'), 'the restored page keeps its icon until its document reports one').toBe(seen)

  await dom.click('[aria-label="New webpage"]')
  expect(useAppStore.getState().surveyZoneSelection?.zoneId).not.toBe(first.zoneId)
  read.mockResolvedValue({ [page.browserId]: { url: address, faviconDataUrl: seen } })
  await act(async () => useAppStore.setState(state => {
    const tab = state.tabs[ref.tabId]!, page = tab.regions[ref.regionId]!
    if (page.kind !== 'browser') return state
    const { faviconDataUrl: _icon, faviconRemembered: _remembered, ...cold } = page
    return { tabs: { ...state.tabs, [tab.id]: { ...tab, regions: { ...tab.regions, [page.regionId]: { ...cold, navigationId: '', nativeOwnerDeferred: true } } } } }
  }))
  await vi.waitFor(() => expect(row().querySelector('img')?.getAttribute('src'), 'a cold page shows the icon Main last saw at its address').toBe(seen))
  expect(read).toHaveBeenCalledWith([page.browserId])
  healthy()
})

async function surveyContext(zoneId: string, gesture: 'pointer' | 'key' | 'shift-f10' = 'pointer') {
  const button = [...dom.container.querySelectorAll<HTMLElement>('[data-survey-zone-id]')].find(row => row.dataset.surveyZoneId === zoneId)?.querySelector<HTMLButtonElement>('.survey-item')
  expect(button).toBeDefined()
  await act(async () => {
    button!.focus()
    if (gesture === 'pointer') expect(button!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 50, clientY: 50 }))).toBe(false)
    else button!.dispatchEvent(new KeyboardEvent('keydown', { key: gesture === 'key' ? 'ContextMenu' : 'F10', shiftKey: gesture === 'shift-f10', bubbles: true, cancelable: true }))
  })
  await vi.waitFor(() => expect(document.querySelector('[data-survey-context-zone-id]')?.getAttribute('data-survey-context-zone-id')).toBe(zoneId))
  return button!
}
async function surveyContextAction(label: string) {
  const menu = document.querySelector('[data-survey-context-zone-id]')!
  const item = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]')].find(item => item.textContent === label)
  expect(item, label).toBeDefined()
  await act(async () => { item!.click(); await new Promise(resolve => setTimeout(resolve, 0)) })
}

it.each(['pointer', 'key', 'shift-f10'] as const)('survey item context menu opens and cancels without navigating (%s)', async gesture => {
  await renderApp(); await enterSurvey(); await choose(); await dom.click('[aria-label="New webpage"]')
  const clicked = useAppStore.getState().surveyZoneSelection!.zoneId
  await choose(); const before = useAppStore.getState()
  await dom.click('[aria-label="Hide Survey items"]')
  const button = await surveyContext(clicked, gesture)
  expect(document.querySelector('[data-survey-context-zone-id]')!.textContent).toContain('New Agent')
  expect(document.querySelector('[data-survey-context-zone-id]')!.textContent).not.toContain('Save current panel')
  expect(document.querySelector('[data-survey-context-zone-id]')!.textContent).not.toContain('Browser tools')
  expect(useAppStore.getState().surveyZoneSelection).toBe(before.surveyZoneSelection)
  await act(async () => document.querySelector('[data-survey-context-zone-id]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await vi.waitFor(() => expect(document.querySelector('[data-survey-context-zone-id]')).toBeNull())
  await vi.waitFor(() => expect(document.activeElement).toBe(button))
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(useAppStore.getState().surveyZoneSelection).toBe(before.surveyZoneSelection); healthy()
})

it('survey item context menu renames the unselected original row and leaves text editing native', async () => {
  const second = createWorkbenchTab('second-research', { ...pageC, workspaceId: otherWorkspace.id })
  useAppStore.setState(state => ({ config: { ...state.config!, workspaces: [...state.config!.workspaces, otherWorkspace] },
    tabs: { ...state.tabs, [second.id]: second }, layouts: { ...state.layouts, [otherWorkspace.id]: createWorkspaceLayout('other-group', [second.id]) } }))
  await realNameOwner(); await renderApp(); await enterSurvey(); await choose()
  const clicked = catalog().tabs.find(tab => tab.tabId === second.id)!.zoneId!
  await act(async () => { expect(useAppStore.getState().setSurveyZoneCollected(clicked, true)).toBe(true) })
  const held = useAppStore.getState().surveyZoneSelection, otherZoneId = held!.zoneId
  expect(clicked).not.toBe(otherZoneId)
  await surveyContext(clicked); await surveyContextAction('Rename exploration')
  await vi.waitFor(() => expect(dom.container.querySelector('[aria-label="Exploration name"]')).not.toBeNull())
  const field = dom.container.querySelector<HTMLInputElement>('[aria-label="Exploration name"]')!
  expect(field.closest<HTMLElement>('[data-survey-zone-id]')!.dataset.surveyZoneId).toBe(clicked)
  expect(document.activeElement).toBe(field)
  expect(field.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))).toBe(true)
  expect(document.querySelector('[data-survey-context-zone-id]')).toBeNull()
  await fill(field, 'Renamed right-clicked item'); await submit(field.closest('form')!)
  await vi.waitFor(() => expect(useAppStore.getState().surveyExplorationNames[clicked]).toBe('Renamed right-clicked item'))
  expect(useAppStore.getState().surveyExplorationNames[otherZoneId]).not.toBe('Renamed right-clicked item')
  expect(useAppStore.getState().surveyZoneSelection).toBe(held); healthy()
})

it('survey item context menu creates an Agent launcher in the unselected original Zone', async () => {
  await renderApp(); await enterSurvey(); await choose(); await dom.click('[aria-label="New webpage"]')
  const clicked = useAppStore.getState().surveyZoneSelection!.zoneId
  await choose(); const owner = vi.spyOn(useAppStore.getState(), 'openLauncher')
  await surveyContext(clicked); await surveyContextAction('New Agent')
  await vi.waitFor(() => expect(owner).toHaveBeenCalledOnce()); expect(owner.mock.calls[0]![0]).toMatchObject({ zoneId: clicked, reveal: false })
  const state = useAppStore.getState(), ref = state.surveyZoneSelection!.active!
  expect(state.surveyZoneSelection?.zoneId).toBe(clicked)
  expect(state.tabs[ref.tabId]!.space?.zoneId).toBe(clicked)
  expect(state.tabs[ref.tabId]!.regions[ref.regionId]?.kind).toBe('launcher'); healthy()
})

it('survey item context menu captures research from the unselected original Zone through the knowledge owner', async () => {
  const call = knowledgeTransport()
  await renderApp(); await enterSurvey(); await choose()
  await dom.click('[aria-label="New webpage"]'); const held = useAppStore.getState().surveyZoneSelection
  await surveyContext(originalZoneId()); await surveyContextAction('Save research to Topic…')
  await vi.waitFor(() => expect(captureDialog()).not.toBeNull())
  await selectValue(captureDialog().querySelector('select')!, 'view:a'); await dialogButton(captureDialog(), 'Continue')
  await dialogButton(knowledgeDialog(), 'Save knowledge')
  expect(call).toHaveBeenLastCalledWith('topic.knowledge.write', expect.objectContaining({ topicId: 'view:a', sources: [{ kind: 'survey', zoneId: originalZoneId() }, { kind: 'url', url: pageA.url }, { kind: 'url', url: pageB.url }] }))
  expect(useAppStore.getState().surveyZoneSelection).toBe(held); healthy()
})

it('survey item context menu creates a Note from its original Browser and removes only its collection', async () => {
  await renderApp(); await enterSurvey(); await choose(); await dom.click('[aria-label="New webpage"]')
  const clicked = useAppStore.getState().surveyZoneSelection!, ref = clicked.active!
  await choose(); const before = useAppStore.getState()
  await surveyContext(clicked.zoneId); await surveyContextAction('New Note in Recall')
  await vi.waitFor(() => expect(document.querySelector('.survey-recall-capture')).not.toBeNull())
  // The creation draft pins the original Browser; cancelling performs no write.
  expect(document.querySelector('.survey-recall-capture')!.textContent).toContain('Save finding')
  await dialogButton(document.querySelector('.survey-recall-capture')!, 'Cancel')
  expect(useAppStore.getState().surveyZoneSelection).toBe(before.surveyZoneSelection)
  await surveyContext(clicked.zoneId); await surveyContextAction('Keep in Survey')
  expect(useAppStore.getState().surveyCollectedZones[clicked.zoneId]).not.toBe(true)
  expect(useAppStore.getState().surveyCollectedZones[originalZoneId()]).toBe(true)
  expect(useAppStore.getState().tabs[ref.tabId]).toBe(before.tabs[ref.tabId])
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts); healthy()
})

it('survey item context menu retargets the original invoker during consecutive right clicks', async () => {
  await renderApp(); await enterSurvey(); await choose(); await dom.click('[aria-label="New webpage"]')
  const clicked = useAppStore.getState().surveyZoneSelection!.zoneId, held = useAppStore.getState().surveyZoneSelection
  await surveyContext(clicked)
  const latest = await surveyContext(originalZoneId())
  await act(async () => document.querySelector('[data-survey-context-zone-id]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await vi.waitFor(() => expect(document.activeElement).toBe(latest))
  expect(useAppStore.getState().surveyZoneSelection).toBe(held); healthy()
})

async function lastTabResearch(retainedDirectory?: string) {
  await renderApp(); await enterSurvey(); await choose()
  const original = useAppStore.getState().surveyZoneSelection!.zoneId
  await dom.click('[aria-label="New webpage"]')
  await vi.waitFor(() => expect(useAppStore.getState().surveyZoneSelection?.zoneId).not.toBe(original))
  const state = useAppStore.getState(), selected = state.surveyZoneSelection!, tab = state.tabs[selected.active!.tabId]!
  expect(tab.space?.zoneId).toBe(selected.zoneId)
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([])
  await realNameOwner(retainedDirectory)
  return { original, zoneId: selected.zoneId, tab }
}
async function closeResearchTab(tabId: string) {
  const button = dom.container.querySelector<HTMLElement>(`.global-survey-surface [data-workbench-tab-id="${tabId}"] .workbench-tab__close`)!
  expect(button).not.toBeNull(); await act(async () => button.click())
}

it('last-tab closure removes its Survey item and selection through the real Tab close consumer', async () => {
  const { original, zoneId, tab } = await lastTabResearch()
  const before = useAppStore.getState(), bindings = before.spaceZoneBindings
  await closeResearchTab(tab.id)
  await vi.waitFor(() => expect(useAppStore.getState().tabs[tab.id]).toBeUndefined())
  const after = useAppStore.getState()
  expect(after.surveyCollectedZones).toEqual({ [original]: true }); expect(after.surveyZoneSelection).toBeNull()
  expect(dom.container.querySelector(`[data-survey-zone-id="${zoneId}"]`)).toBeNull()
  expect(after.tabs[mixed.id]).toBe(before.tabs[mixed.id]); expect(after.spaceZoneBindings).toBe(bindings)
  expect(catalog().zones.some(zone => zone.zoneId === zoneId)).toBe(true)
  // Discrete close flushes the existing UI preference owner without waiting for later editing.
  await vi.waitFor(() => expect(JSON.parse(localStorage.getItem('agentmux-workbench-v1')!).state.surveyCollectedZones).toEqual({ [original]: true }))
  healthy()
})

it('last-tab closure keeps its Survey item until every original Tab closes and keeps another item selection', async () => {
  const { original, zoneId, tab } = await lastTabResearch()
  await dom.click('.global-survey-surface [title="New tab"]')
  const second = useAppStore.getState().surveyZoneSelection!.active!.tabId
  expect(second).not.toBe(tab.id)
  await closeResearchTab(tab.id)
  await vi.waitFor(() => expect(useAppStore.getState().tabs[tab.id]).toBeUndefined())
  expect(useAppStore.getState().surveyCollectedZones[zoneId]).toBe(true)
  await choose(original)
  const held = useAppStore.getState().surveyZoneSelection
  const state = useAppStore.getState(), group = state.layouts[SCRATCH_WORKSPACE_ID].groups.find(group => group.tabOrder.includes(second))!
  await act(async () => { expect(await state.closeTab(SCRATCH_WORKSPACE_ID, group.id, second)).toBe(true) })
  expect(useAppStore.getState().surveyCollectedZones[zoneId]).toBeUndefined()
  expect(useAppStore.getState().surveyZoneSelection).toBe(held); healthy()
})

it('last-tab closure failure preserves its exact Survey item and Browser owner', async () => {
  const { zoneId, tab } = await lastTabResearch(), before = useAppStore.getState()
  vi.mocked(api.browser.close).mockRejectedValueOnce(new Error('Owner unavailable'))
  await closeResearchTab(tab.id)
  await vi.waitFor(() => expect(useAppStore.getState().error).toContain('Owner unavailable'))
  expect(useAppStore.getState().tabs[tab.id]?.regions).toEqual(tab.regions)
  expect(useAppStore.getState().surveyCollectedZones).toBe(before.surveyCollectedZones)
  expect(useAppStore.getState().surveyZoneSelection).toEqual(before.surveyZoneSelection)
  expect(dom.container.querySelector(`[data-survey-zone-id="${zoneId}"]`)).not.toBeNull(); healthy()
})

it('last-tab closure uses latest members when a new Tab appears during Browser shutdown', async () => {
  const { zoneId, tab } = await lastTabResearch()
  let release!: () => void
  vi.mocked(api.browser.close).mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
  await closeResearchTab(tab.id)
  await vi.waitFor(() => expect(release).toBeDefined())
  const late = { ...createWorkbenchTab('late-research-tab', { regionId: 'late-note', kind: 'file' as const, workspaceId: tab.workspaceId, path: 'late.note.json' }), space: tab.space }
  await act(async () => { const current = useAppStore.getState(); useAppStore.setState({ tabs: { ...current.tabs, [late.id]: late } }); release() })
  await vi.waitFor(() => expect(useAppStore.getState().tabs[tab.id]).toBeUndefined())
  expect(useAppStore.getState().tabs[late.id]).toBe(late)
  expect(useAppStore.getState().surveyCollectedZones[zoneId]).toBe(true)
  expect(dom.container.querySelector(`[data-survey-zone-id="${zoneId}"]`)).not.toBeNull(); healthy()
})

it('last-tab closure keeps the item when another member in its resource is unconfirmed', async () => {
  const { zoneId, tab } = await lastTabResearch()
  const unknown = createWorkbenchTab('unknown-member', { regionId: 'unknown-member-region', kind: 'launcher', workspaceId: tab.workspaceId })
  unknown.topicId = 'unavailable-topic'
  await act(async () => { const current = useAppStore.getState(); useAppStore.setState({ tabs: { ...current.tabs, [unknown.id]: unknown } }) })
  expect(catalog().tabs.find(fact => fact.tabId === unknown.id)?.zoneId).toBeNull()
  await closeResearchTab(tab.id)
  await vi.waitFor(() => expect(useAppStore.getState().tabs[tab.id]).toBeUndefined())
  expect(useAppStore.getState().surveyCollectedZones[zoneId]).toBe(true); healthy()
})

it('last-tab closure only detaches one display when the original Tab has another occurrence', async () => {
  const { zoneId, tab } = await lastTabResearch()
  const alias = createWorkspaceLayout('research-alias', [tab.id])
  await act(async () => { const state = useAppStore.getState(); useAppStore.setState({ layouts: { ...state.layouts, [workspace.id]: alias } }) })
  const before = useAppStore.getState()
  await closeResearchTab(tab.id)
  await vi.waitFor(() => expect(useAppStore.getState().layouts[SCRATCH_WORKSPACE_ID].groups.every(group => !group.tabOrder.includes(tab.id))).toBe(true))
  expect(useAppStore.getState().tabs[tab.id]).toBe(before.tabs[tab.id])
  expect(useAppStore.getState().surveyCollectedZones[zoneId]).toBe(true)
  expect(api.browser.close).not.toHaveBeenCalled(); healthy()
})

it('last-tab closure preserves a durable same-Zone member whose Host descriptor is unavailable', async () => {
  const { zoneId, tab } = await lastTabResearch()
  await act(async () => { await useAppStore.getState().retryWorkbenchSave() })
  const saved = (await api.spatial.read())!, graph = structuredClone(saved.graph)
  const original = graph.tabs.find(fact => fact.tabId === tab.id)!
  const absentId = 'unavailable-saved-tab', absentRegion = 'unavailable-saved-region'
  graph.tabs.push({ ...original, tabId: absentId, regionIds: [absentRegion] })
  graph.regions.push({ tabId: absentId, regionId: absentRegion, kind: 'file', agentSessionId: null, runId: null, execution: null })
  graph.tabLayouts[absentId] = { root: { type: 'leaf', regionId: absentRegion }, activeRegionId: absentRegion }
  // Core retains this member identity; Desktop cannot build it without its Host descriptors.
  await act(async () => { await api.spatial.commit({ expectedRevision: saved.revision, graph }) })
  expect(useAppStore.getState().tabs[absentId]).toBeUndefined()
  expect((await api.spatial.read())!.graph.tabs.some(fact => fact.tabId === absentId)).toBe(true)
  await closeResearchTab(tab.id)
  await vi.waitFor(() => expect(useAppStore.getState().tabs[tab.id]).toBeUndefined())
  expect(useAppStore.getState().surveyCollectedZones[zoneId]).toBe(true)
  expect(dom.container.querySelector(`[data-survey-zone-id="${zoneId}"]`)).not.toBeNull(); healthy()
})

it.runIf(process.env.SURVEY_LAST_TAB_RESTART_PHASE === 'write')('last-tab closure writes original workface through durable owners for a fresh process', async () => {
  const { original, zoneId, tab } = await lastTabResearch(process.env.SURVEY_LAST_TAB_RESTART_DIR!)
  const before = useAppStore.getState(), bindings = before.spaceZoneBindings
  await closeResearchTab(tab.id)
  await vi.waitFor(() => expect(useAppStore.getState().surveyCollectedZones).toEqual({ [original]: true }))
  await useAppStore.getState().retryWorkbenchSave()
  const durable = await api.spatial.read()
  expect(durable?.graph.tabs.some(value => value.tabId === tab.id)).toBe(false)
  expect(durable?.graph.tabs.some(value => value.tabId === mixed.id)).toBe(true)
  const current = useAppStore.getState()
  expect(current.spaceZoneBindings).toEqual(bindings); expect(current.tabs[mixed.id]).toEqual(before.tabs[mixed.id]); healthy()
  writeFileSync(process.env.SURVEY_LAST_TAB_RESTART_FILE!, JSON.stringify({ config: current.config, ui: JSON.parse(localStorage.getItem('agentmux-workbench-v1')!).state,
    original, closedZoneId: zoneId, closedTabId: tab.id, workbench: projectPersistedWorkbench(current), bindings, pid: process.pid }))
})

it.runIf(process.env.SURVEY_LAST_TAB_RESTART_PHASE === 'read')('last-tab closure restores the remaining original workface in a fresh process without recreating the closed item', async () => {
  const fixture = JSON.parse(readFileSync(process.env.SURVEY_LAST_TAB_RESTART_FILE!, 'utf8'))
  expect(process.pid).not.toBe(fixture.pid)
  useAppStore.setState({ loading: true, mainSurface: 'workbench', config: fixture.config, tabs: {}, layouts: {}, restoredWorkbench: null, sessions: [session] })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([])
  localStorage.setItem('agentmux-workbench-v1', JSON.stringify({ version: 1, state: fixture.ui }))
  await useAppStore.persist.rehydrate()
  await realNameOwner(process.env.SURVEY_LAST_TAB_RESTART_DIR!)
  await renderApp()
  const current = useAppStore.getState()
  expect(current.surveyCollectedZones).toEqual({ [fixture.original]: true }); expect(current.surveyZoneSelection).toBeNull()
  expect(projectPersistedWorkbench(current)).toEqual(fixture.workbench)
  expect(current.spaceZoneBindings).toEqual(fixture.bindings)
  expect(current.tabs[fixture.closedTabId]).toBeUndefined()
  expect(catalog().zones.some(zone => zone.zoneId === fixture.closedZoneId)).toBe(true)
  expect(dom.container.querySelector(`[data-survey-zone-id="${fixture.closedZoneId}"]`)).toBeNull()
  await choose(fixture.original)
  expect(slot().querySelectorAll('[data-workbench-region-id]')).toHaveLength(4)
  expect(slot().querySelector('[data-terminal-probe]')).not.toBeNull()
  await selectRegion(file.regionId)
  await vi.waitFor(() => expect(slot().querySelector('[data-file-probe]')).not.toBeNull()); healthy()
})


async function choosePrivateAction(trigger: HTMLElement, label: string) {
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === label)
  expect(item, `Actual menu action ${label}`).toBeDefined()
  await act(async () => { item!.focus(); item!.click() })
}

it.each(['saved', 'unknown'] as const)('opens the %s bookmark through the actual Survey projection and file owner without losing its source', async outcome => {
  const path = 'Same title.webloc'
  const write = vi.spyOn(api.files, 'write').mockImplementation(async () => {
    if (outcome === 'unknown') throw new Error('Write receipt unavailable')
    return { status: 'written', revision: 'bookmark-written' }
  })
  const read = vi.spyOn(api.files, 'readBookmark').mockResolvedValue({ url: pageA.url, binary: false })
  await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageA.regionId)
  const originalInput = address()
  await fill(originalInput, 'Unsubmitted original address draft')
  const original = useAppStore.getState(), selection = original.surveyZoneSelection!
  const originalBrowser = original.tabs[mixed.id]!.regions[pageA.regionId]
  await act(async () => selectedRegion().querySelector<HTMLButtonElement>('[aria-label="Save this page as a bookmark"]')!.click())
  const action = [...selectedRegion().querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === (outcome === 'saved' ? 'Open bookmark' : 'Check bookmark'))!
  expect(action).toBeDefined()
  await act(async () => action.click())
  const current = useAppStore.getState(), selected = current.surveyZoneSelection!.active!
  expect(read).toHaveBeenCalledExactlyOnceWith(workspace.id, path)
  expect(write).toHaveBeenCalledTimes(1)
  expect(current.mainSurface).toBe('survey')
  expect(current.surveyZoneSelection!.zoneId).toBe(selection.zoneId)
  expect(selected.tabId).toBe(mixed.id)
  expect(selected.regionId).not.toBe(pageA.regionId)
  expect(current.tabs[mixed.id]!.regions[selected.regionId]).toMatchObject({
    kind: 'browser', url: pageA.url, bookmarkOrigin: { path, binary: false }
  })
  expect(current.tabs[mixed.id]!.regions[pageA.regionId]).toBe(originalBrowser)
  expect(current.workbenchSpaceSelection).toEqual(original.workbenchSpaceSelection)
  expect(originalInput.isConnected).toBe(true)
  expect(originalInput.value).toBe('Unsubmitted original address draft')
  expect(address().value).toBe(pageA.url)
  expect(selectedRegion().querySelector('[aria-label="View bookmark source"]')).not.toBeNull()
  healthy()
})

it('a later Survey selection wins while the actual bookmark file read is pending', async () => {
  vi.spyOn(api.files, 'write').mockResolvedValue({ status: 'written', revision: 'bookmark-written' })
  let finish!: (value: { url: string; binary: boolean }) => void
  const read = vi.spyOn(api.files, 'readBookmark').mockImplementation(() => new Promise(resolve => { finish = resolve }))
  await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageA.regionId)
  await act(async () => selectedRegion().querySelector<HTMLButtonElement>('[aria-label="Save this page as a bookmark"]')!.click())
  const action = [...selectedRegion().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Open bookmark')!
  expect(action).toBeDefined(); await act(async () => action.click())
  expect(read).toHaveBeenCalledTimes(1)
  await selectRegion(file.regionId)
  const later = useAppStore.getState().surveyZoneSelection
  await act(async () => finish({ url: pageA.url, binary: false }))
  expect(useAppStore.getState().surveyZoneSelection).toBe(later)
  expect(selectedRegion().querySelector('[data-file-probe]')).not.toBeNull()
  expect(api.browser.create).not.toHaveBeenCalled()
  healthy()
})

it('private Survey creation consumes the actual menu and original creation owner without changing ordinary work', async () => {
  await renderApp(); await enterSurvey()
  const before = useAppStore.getState()
  const trigger = dom.container.querySelector<HTMLElement>('[aria-label="New browser options"]')!
  expect(trigger).not.toBeNull(); await choosePrivateAction(trigger, 'New private page')
  const created = vi.mocked(api.browser.create).mock.calls
  expect(created).toHaveLength(1)
  const id = created[0]![0]
  expect(created[0]).toEqual([id, 'about:blank', SCRATCH_WORKSPACE_ID, undefined, 'private'])
  const current = useAppStore.getState(), selected = current.surveyZoneSelection!.active!
  expect(current.tabs[selected.tabId]!.regions[selected.regionId]).toMatchObject({ kind: 'browser', mode: 'private', profileId: null, browserId: id })
  expect(current.tabs[mixed.id]).toBe(before.tabs[mixed.id]); healthy()
})

it('private More creates another private page in the exact original Zone and Group while retaining its source', async () => {
  const privatePage = { ...pageA, mode: 'private' as const, profileId: null }
  const privateTab = { ...mixed, regions: { ...mixed.regions, [pageA.regionId]: privatePage } }
  useAppStore.setState({ tabs: { [mixed.id]: privateTab } })
  await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageA.regionId)
  const before = useAppStore.getState(), original = before.surveyZoneSelection!.active!, zoneId = before.surveyZoneSelection!.zoneId
  const trigger = slot().querySelector<HTMLElement>('[aria-label="More browser tools"]')!
  expect(trigger).not.toBeNull(); await choosePrivateAction(trigger, 'New private page')
  expect(api.browser.create).toHaveBeenCalledTimes(1)
  const current = useAppStore.getState(), selected = current.surveyZoneSelection!.active!
  expect(current.mainSurface).toBe('survey'); expect(selected.tabId).not.toBe(original.tabId)
  expect(selected.groupId).toBe(original.groupId); expect(current.surveyZoneSelection!.zoneId).toBe(zoneId)
  expect(current.tabs[selected.tabId]!.space!.zoneId).toBe(zoneId)
  expect(current.tabs[selected.tabId]!.regions[selected.regionId]).toMatchObject({ mode: 'private', profileId: null })
  expect(current.tabs[mixed.id]!.regions[pageA.regionId]).toBe(privatePage); healthy()
})

it('private Research in Survey retains private creation intent and the original URL through the actual host helper', async () => {
  const privatePage = { ...pageA, mode: 'private' as const, profileId: null }
  useAppStore.setState({ tabs: { [mixed.id]: { ...mixed, regions: { ...mixed.regions, [pageA.regionId]: privatePage } } } })
  await renderApp()
  const trigger = dom.container.querySelector<HTMLElement>('[aria-label="More browser tools"]')!
  expect(trigger).not.toBeNull(); await choosePrivateAction(trigger, 'Research in Survey…')
  expect(api.browser.create).toHaveBeenCalledTimes(1)
  const [id, url, owner, profile, mode] = vi.mocked(api.browser.create).mock.calls[0]!
  expect({ url, owner, profile, mode }).toEqual({ url: pageA.url, owner: workspace.id, profile: undefined, mode: 'private' })
  const created = Object.values(useAppStore.getState().tabs).flatMap(tab => Object.values(tab.regions)).find(region => region.kind === 'browser' && region.browserId === id)
  expect(created).toMatchObject({ mode: 'private', profileId: null, url: pageA.url })
  expect(useAppStore.getState().tabs[mixed.id]!.regions[pageA.regionId]).toBe(privatePage); healthy()
})


it('private More retries the same prepared page and mode after a creation failure without allocating another Launcher', async () => {
  await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageA.regionId)
  vi.mocked(api.browser.create).mockRejectedValueOnce(new Error('Native private create is unavailable'))
  const original = useAppStore.getState().surveyZoneSelection
  const trigger = selectedRegion().querySelector<HTMLElement>('[aria-label="More browser tools"]')!
  await choosePrivateAction(trigger, 'New private page')
  expect(api.browser.create).toHaveBeenCalledTimes(1)
  const first = vi.mocked(api.browser.create).mock.calls[0]!, prepared = Object.keys(useAppStore.getState().tabs)
  expect(first[4]).toBe('private'); expect(useAppStore.getState().surveyZoneSelection).toBe(original)
  const retry = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Retry same private page')!
  expect(retry).toBeDefined(); await act(async () => retry.click())
  expect(api.browser.create).toHaveBeenCalledTimes(2)
  expect(vi.mocked(api.browser.create).mock.calls[1]).toEqual(first)
  expect(Object.keys(useAppStore.getState().tabs)).toEqual(prepared)
  expect(useAppStore.getState().surveyZoneSelection!.active!.regionId).toBe(first[0])
  expect(api.browser.close).not.toHaveBeenCalled(); healthy()
})


it('private More never selects a preparation whose original owner disappeared during native creation', async () => {
  await renderApp(); await enterSurvey(); await choose(); await selectRegion(pageA.regionId)
  let finish!: (value: BrowserSnapshot) => void
  vi.mocked(api.browser.create).mockImplementationOnce(() => new Promise(done => { finish = done }))
  const original = useAppStore.getState().surveyZoneSelection
  await choosePrivateAction(selectedRegion().querySelector<HTMLElement>('[aria-label="More browser tools"]')!, 'New private page')
  const [id] = vi.mocked(api.browser.create).mock.calls[0]!
  const prepared = Object.values(useAppStore.getState().tabs).find(tab => tab.regions[id]?.regionId === id)!
  expect(prepared).toBeDefined()
  const occurrences = Object.entries(useAppStore.getState().layouts).flatMap(([displayWorkspaceId, layout]) =>
    layout.groups.filter(group => group.tabOrder.includes(prepared.id)).map(group => ({ displayWorkspaceId, groupId: group.id })))
  expect(occurrences.length).toBeGreaterThan(0)
  await act(async () => { for (const occurrence of occurrences) await useAppStore.getState().closeTab(occurrence.displayWorkspaceId, occurrence.groupId, prepared.id) })
  expect(useAppStore.getState().tabs[prepared.id]).toBeUndefined()
  const afterClose = useAppStore.getState().surveyZoneSelection
  await act(async () => finish({ ...browser, id, url: 'about:blank', mode: 'private', profileId: null }))
  expect(useAppStore.getState().surveyZoneSelection).toBe(afterClose)
  expect(useAppStore.getState().tabs[prepared.id]).toBeUndefined()
  expect(dom.container.querySelector('.browser-address-error')?.textContent).toContain('has not confirmed attachment')
  expect(api.browser.close).toHaveBeenCalledExactlyOnceWith(id)
  healthy()
})

function surveyRow(zoneId: string) {
  const row = [...dom.container.querySelectorAll<HTMLElement>('[data-survey-zone-id]')].find(row => row.dataset.surveyZoneId === zoneId)
  expect(row, 'actual Survey row').toBeDefined(); return row!
}
async function rowCreate(zoneId: string, label: string) {
  await choosePrivateAction(surveyRow(zoneId).querySelector<HTMLElement>('[aria-label^="Options for "]')!, label)
}
// Whole-item cases explicitly create research; New webpage now saves one exact page.
async function createSurveyResearch() {
  let zoneId = ''
  await act(async () => {
    const created = await useAppStore.getState().createSurveyBrowser({ workspaceId: SCRATCH_WORKSPACE_ID, url: 'about:blank', entry: 'research', preparation: null, onPrepared() {} })
    zoneId = created.zone.zoneId
  })
  await choose(zoneId)
}
async function rowOptions(zoneId: string) {
  const trigger = surveyRow(zoneId).querySelector<HTMLElement>('[data-row-action]')!
  expect(trigger, 'actual per-item options').not.toBeNull()
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  await vi.waitFor(() => expect(document.querySelector('.survey-item-menu[role="menu"]'), JSON.stringify({ target: zoneId, trigger: trigger.outerHTML, covered: observation.survey.at(-1)?.controlsCoverPage })).not.toBeNull())
  const menu = document.querySelector<HTMLElement>('.survey-item-menu[role="menu"]')!
  expect(menu).not.toBeNull(); return menu
}
async function rowAction(menu: HTMLElement, label: string) {
  const action = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === label)
  expect(action, label).toBeDefined(); await act(async () => { action!.click(); await new Promise(resolve => setTimeout(resolve, 0)) })
}

it('[survey-item-refinement] locates unknown status on its original Tab while parked neighbours stay quiet', async () => {
  const make = (id: string, name: string) => ({ ...createWorkbenchTab(id, { ...pageB, agent: null, browserId: id, regionId: `${id}-region`, nativeOwnerReleased: true }, name), space: { ...mixed.space!, zoneId: 'refinement-zone' } })
  const parked = make('refinement-parked', 'Reference library'), unavailable = make('refinement-unavailable', 'Reading notes')
  useAppStore.setState(state => ({ tabs: { ...state.tabs, [parked.id]: parked, [unavailable.id]: unavailable }, layouts: { ...state.layouts, [workspace.id]: createWorkspaceLayout('original-group', [mixed.id, parked.id, unavailable.id]) } }))
  await renderApp(); await enterSurvey(); await choose()
  await act(async () => { expect(useAppStore.getState().setSurveyZoneCollected('refinement-zone', true)).toBe(true) })
  const row = () => surveyRow('refinement-zone'), tab = (id: string) => row().querySelector<HTMLElement>(`[data-survey-tab-id="${id}"]`)!
  expect(row().querySelector('.survey-status-label')).toBeNull()
  const before = useAppStore.getState()
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'unavailable', id: unavailable.id, error: 'Native owner unavailable' }))
  expect(tab(unavailable.id).getAttribute('aria-description')).toContain('Page status unconfirmed')
  expect(tab(unavailable.id).textContent).toContain('Unconfirmed')
  expect(row().querySelector('.survey-status-dot'), 'No unexplained state dot remains').toBeNull()
  expect(tab(parked.id).textContent).not.toContain('Unconfirmed')
  expect(tab(parked.id).hasAttribute('aria-description')).toBe(false)
  expect(row().querySelector('.survey-item-activity')!.childElementCount).toBe(0)
  expect(tab(unavailable.id).title).toContain('Reading notes'); expect(tab(unavailable.id).title).not.toContain(`${unavailable.id}-region`)
  expect(row().querySelectorAll('.survey-item-shortcuts > button')).toHaveLength(1)
  const menu = await rowOptions('refinement-zone')
  for (const name of ['New Browser', 'New Note in Recall', 'New Agent', 'New tab…', 'Rename exploration', 'Close in Survey']) expect([...menu.querySelectorAll('[role="menuitem"]')].some(item => item.textContent === name), name).toBe(true)
  const details = menu.querySelector<HTMLElement>('[aria-label="Item details"]')!
  await act(async () => { details.focus(); details.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
  expect(document.querySelector('.survey-item-details-content')!.textContent).toContain(`${unavailable.id}-region: Control unknown`)
  expect(document.querySelector('.survey-item-details-content')!.textContent).toContain('Page parked · loads when shown')
  expect(useAppStore.getState().surveyZoneSelection).toBe(before.surveyZoneSelection)
  expect(useAppStore.getState().tabs[parked.id]).toBe(before.tabs[parked.id]); healthy()
})

it('[survey-item-refinement] exposes the same exact Browser creation from a background item context menu', async () => {
  await renderApp(); await enterSurvey(); await choose(); await createSurveyResearch()
  const current = useAppStore.getState().surveyZoneSelection, original = originalZoneId()
  expect(current!.zoneId).not.toBe(original)
  await surveyContext(original)
  expect(useAppStore.getState().surveyZoneSelection).toBe(current)
  await surveyContextAction('New Browser')
  await vi.waitFor(() => expect(useAppStore.getState().surveyZoneSelection?.zoneId).toBe(original))
  const target = useAppStore.getState().surveyZoneSelection!.active!
  expect(useAppStore.getState().tabs[target.tabId]!.regions[target.regionId]?.kind).toBe('browser')
  healthy()
})

it('[survey-item-actions] shows every original Tab favicon in workface order and selects a nonfirst Tab without changing entities', async () => {
  const second = createWorkbenchTab('survey-source-b', { ...pageB, faviconDataUrl: 'data:image/png;base64,AA==' }, 'Source B')
  const third = createWorkbenchTab('survey-source-c', { ...pageC, faviconDataUrl: 'data:image/png;base64,BB==' }, 'Source C')
  useAppStore.setState(state => ({ tabs: { ...state.tabs, [second.id]: second, [third.id]: third },
    layouts: { ...state.layouts, [workspace.id]: createWorkspaceLayout('original-group', [mixed.id, third.id, second.id]) } }))
  await renderApp(); await enterSurvey(); await choose()
  const row = surveyRow(originalZoneId()), columns = [...row.querySelectorAll<HTMLButtonElement>('[data-survey-tab-id]')]
  expect(columns.map(column => column.dataset.surveyTabId)).toEqual([mixed.id, third.id, second.id])
  const regions = [...columns[0]!.querySelectorAll<HTMLElement>('.survey-tab-preview__region')]
  expect(regions.map(region => region.dataset.regionId).sort()).toEqual(Object.keys(mixed.regions).sort())
  expect(regions.filter(region => region.dataset.regionKind === 'browser')).toHaveLength(2)
  expect(columns[0]!.querySelector('.survey-tab-column__marks .workbench-tab__agent-mark')).not.toBeNull()
  expect(columns[1]!.querySelector('img'), 'third Tab retains its original favicon').not.toBeNull()
  expect(columns[2]!.querySelector('img'), 'second Tab retains its original favicon').not.toBeNull()
  expect(columns[1]!.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,BB==')
  expect(columns[2]!.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,AA==')
  expect(columns[2]!.querySelector('.survey-tab-label > span:first-child')?.textContent).toBe('Source B')
  const before = useAppStore.getState()
  const list = row.closest<HTMLElement>('.survey-page-list')!
  vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 160, 120))
  vi.spyOn(columns[2]!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 240, 80, 64))
  list.scrollTop = 0
  await act(async () => columns[2]!.click())
  await vi.waitFor(() => expect(list.scrollTop).toBe(184))
  expect(useAppStore.getState().surveyZoneSelection!.active).toEqual({ tabId: second.id, regionId: pageB.regionId })
  expect(columns[2]!.getAttribute('aria-current')).toBe('true')
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(api.browser.create).not.toHaveBeenCalled(); healthy()
})

it('[survey-item-actions] creates Browser and general Launcher in the clicked unselected Zone through original owners', async () => {
  await renderApp(); await enterSurvey(); await choose(); await createSurveyResearch()
  const other = useAppStore.getState().surveyZoneSelection!.zoneId, original = originalZoneId()
  const before = useAppStore.getState(), create = vi.mocked(api.browser.create); create.mockClear()
  await rowCreate(original, 'New Browser')
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  const created = useAppStore.getState(), ref = created.surveyZoneSelection!.active!
  expect(created.surveyZoneSelection!.zoneId).toBe(original)
  expect(created.tabs[ref.tabId]!.space?.zoneId).toBe(original)
  expect(created.tabs[ref.tabId]!.regions[ref.regionId]?.kind).toBe('browser')
  expect(created.tabs[mixed.id]).toBe(before.tabs[mixed.id])
  await rowCreate(other, 'New tab…')
  const latest = useAppStore.getState(), launcher = latest.surveyZoneSelection!.active!
  expect(latest.surveyZoneSelection!.zoneId).toBe(other)
  expect(latest.tabs[launcher.tabId]!.space?.zoneId).toBe(other)
  expect(latest.tabs[launcher.tabId]!.regions[launcher.regionId]?.kind).toBe('launcher')
  expect(create).toHaveBeenCalledTimes(1)
  expect(surveyRow(other).querySelectorAll('.survey-item-shortcuts > button')).toHaveLength(1)
  healthy()
})

it('[survey-item-chrome] hides only automatic multi-Tab titles and preserves an explicitly named Untitled', async () => {
  const second = createWorkbenchTab('chrome-browser', { ...pageB, title: 'Reference page' }, 'Reference page')
  useAppStore.setState({ tabs: { [mixed.id]: mixed, [second.id]: second },
    layouts: { [workspace.id]: createWorkspaceLayout('original-group', [mixed.id, second.id]) } })
  await renderApp(); await enterSurvey(); await choose()
  const zoneId = originalZoneId(), before = useAppStore.getState()
  let row = surveyRow(zoneId)
  expect(row.dataset.headerless).toBe('true'); expect(row.querySelector('.survey-item')).toBeNull()
  expect(row.querySelectorAll('[data-survey-tab-id]')).toHaveLength(2)
  expect(row.querySelector('.survey-item-options')).not.toBeNull()
  await act(async () => row.querySelector<HTMLButtonElement>('[data-survey-tab-id]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true })))
  const input = surveyRow(zoneId).querySelector<HTMLInputElement>('[aria-label="Exploration name"]')!
  expect(input).not.toBeNull()
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  row = surveyRow(zoneId)
  expect(row.dataset.headerless).toBe('true')
  await act(async () => useAppStore.setState({ surveyExplorationNames: { [zoneId]: 'Untitled exploration' } }))
  expect(row.dataset.headerless).toBe('false'); expect(row.querySelector('.survey-item strong')?.textContent).toBe('Untitled exploration')
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
  healthy()
})

it('[survey-item-chrome] closes background member Tabs without selecting their item, including the last single Tab', async () => {
  vi.mocked(api.browser.create).mockImplementation(async (id, url = 'about:blank') => ({ ...browser, id, url, agent: null }))
  // Last-member removal consumes the confirmed Core composition, not an uninitialized directory.
  await realNameOwner()
  await renderApp(); await enterSurvey(); await choose(); await createSurveyResearch()
  const zoneId = useAppStore.getState().surveyZoneSelection!.zoneId
  await rowCreate(zoneId, 'New Browser')
  const ids = [...surveyRow(zoneId).querySelectorAll<HTMLElement>('[data-survey-tab-id]')].map(e => e.dataset.surveyTabId!)
  expect(ids).toHaveLength(2)
  await choose(originalZoneId())
  const before = useAppStore.getState(), reference = before.tabs[ids[1]!]!, browserSurface = workbenchSurfaces(reference).find(s => s.kind === 'browser')!
  const column = surveyRow(zoneId).querySelector<HTMLElement>(`[data-survey-tab-id="${ids[1]}"]`)!
  const close = column.parentElement!.querySelector<HTMLButtonElement>('.survey-tab-close')!
  expect(close.closest('button')).toBe(close); expect(close.querySelector('button')).toBeNull()
  await act(async () => close.click())
  expect(api.browser.close).toHaveBeenCalledWith(browserSurface.browserId)
  expect(useAppStore.getState().tabs[ids[1]!]).toBeUndefined()
  expect(useAppStore.getState().tabs[ids[0]!]).toBe(before.tabs[ids[0]!])
  expect(useAppStore.getState().surveyZoneSelection).toEqual(before.surveyZoneSelection)
  await act(async () => surveyRow(zoneId).querySelector<HTMLButtonElement>('.survey-item-tab-close')!.click())
  expect(useAppStore.getState().tabs[ids[0]!]).toBeUndefined()
  expect(useAppStore.getState().surveyCollectedZones[zoneId]).toBeUndefined()
  expect(useAppStore.getState().surveyZoneSelection).toEqual(before.surveyZoneSelection)
  healthy()
})

it('closes a visible unplaced Agent Tab without confirming or stopping its missing Run', async () => {
  const agent = createWorkbenchTab('unplaced-agent-tab', { regionId: 'unplaced-agent-region', workspaceId: workspace.id,
    kind: 'agent', phase: 'attached', sessionId: 'unobserved-agent' }, 'Unplaced original Agent')
  useAppStore.setState(state => ({ tabs: { ...state.tabs, [agent.id]: agent }, agentComposerDrafts: { ...state.agentComposerDrafts, 'unplaced-agent-region': 'Original unplaced draft' } }))
  await realNameOwner(); await renderApp(); await enterSurvey(); await choose()
  expect(catalog().locations.some(location => location.tabId === agent.id)).toBe(false)
  expect(unplacedWorkbenchCloseTarget(useAppStore.getState(), agent.id)).toMatchObject({ tabId: agent.id, workspaceId: workspace.id })
  const column = surveyRow(originalZoneId()).querySelector<HTMLElement>(`[data-survey-tab-id="${agent.id}"]`)!
  expect(column).not.toBeNull()
  const requests = vi.spyOn(api.workbenchClose, 'call')
  // This UI scenario uses the maintained preview transport; the Native CLI suite verifies Main durability.
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true)
  await act(async () => column.parentElement!.querySelector<HTMLButtonElement>('.survey-tab-close')!.click())
  expect(requests).toHaveBeenCalledWith('space.close.prepare', expect.objectContaining({ target: { kind: 'unplaced-tab', workspaceId: workspace.id, tabId: agent.id } }))
  const prepared = await requests.mock.results[0]!.value
  expect(prepared).toMatchObject({ operation: { plan: { projection: { surfaces: [{ bindingAvailability: 'unconfirmed' }] } } } })
  const confirmation = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(node => node.textContent?.includes('Close without confirming the Agent?'))
  await vi.waitFor(() => expect(confirmation(), useAppStore.getState().error ?? undefined).toBeDefined())
  const visual = process.env.AGENTMUX_UNPLACED_CLOSE_VISUAL_DOM
  if (visual) writeFileSync(visual, document.body.innerHTML)
  await dialogButton(confirmation()!, 'Close')
  await vi.waitFor(() => expect(useAppStore.getState().tabs[agent.id]).toBeUndefined())
  await vi.waitFor(async () => expect((await api.spatial.read())?.graph.tabs.some(tab => tab.tabId === agent.id)).toBe(false))
  expect(useAppStore.getState().agentComposerDrafts['unplaced-agent-region']).toBe('Original unplaced draft')
  expect(api.sessions.stop).not.toHaveBeenCalled()
  healthy()
})

it('[survey-delivery-close] closes an alias-only Tab at its real external Workspace, preserving the current Survey item', async () => {
  const source = createWorkbenchTab('alias-close-tab', { ...pageB, browserId: 'alias-close-browser', regionId: 'alias-close-region', agent: null }, 'External original')
  useAppStore.setState(state => ({ config: { ...state.config!, workspaces: [...state.config!.workspaces, otherWorkspace] },
    tabs: { ...state.tabs, [source.id]: source }, layouts: { ...state.layouts, [otherWorkspace.id]: createWorkspaceLayout('alias-close-group', [source.id]) } }))
  await renderApp(); await enterSurvey(); await choose()
  const before = useAppStore.getState(), close = vi.spyOn(before, 'closeTab')
  const column = surveyRow(originalZoneId()).querySelector<HTMLElement>(`[data-survey-tab-id="${source.id}"]`)!
  await act(async () => column.parentElement!.querySelector<HTMLButtonElement>('.survey-tab-close')!.click())
  expect(close).toHaveBeenCalledExactlyOnceWith(otherWorkspace.id, 'alias-close-group', source.id, { keepAgentSessions: false })
  expect(api.browser.close).toHaveBeenCalledExactlyOnceWith('alias-close-browser')
  expect(useAppStore.getState().tabs[source.id]).toBeUndefined()
  expect(useAppStore.getState().surveyZoneSelection?.zoneId).toBe(before.surveyZoneSelection?.zoneId)
  expect(useAppStore.getState().surveyZoneSelection?.active).toEqual(before.surveyZoneSelection?.active)
  expect(document.querySelectorAll('[data-survey-panel-reference]')).toHaveLength(0); healthy()
})

it('[survey-delivery-close] asks for an exact alias when several external placements exist, then removes only that binding', async () => {
  const source = createWorkbenchTab('alias-choice-tab', { ...pageB, browserId: 'alias-choice-browser', regionId: 'alias-choice-region', agent: null }, 'External original')
  const third = { ...otherWorkspace, id: 'third-workspace', name: 'Third' }
  useAppStore.setState(state => ({ config: { ...state.config!, workspaces: [...state.config!.workspaces, otherWorkspace, third] },
    tabs: { ...state.tabs, [source.id]: source }, layouts: { ...state.layouts, [otherWorkspace.id]: createWorkspaceLayout('alias-first', [source.id]), [third.id]: createWorkspaceLayout('alias-chosen', [source.id]) } }))
  await renderApp(); await enterSurvey(); await choose()
  const before = useAppStore.getState(), close = vi.spyOn(before, 'closeTab')
  const column = surveyRow(originalZoneId()).querySelector<HTMLElement>(`[data-survey-tab-id="${source.id}"]`)!
  await act(async () => column.parentElement!.querySelector<HTMLButtonElement>('.survey-tab-close')!.click())
  expect(close).not.toHaveBeenCalled(); expect(api.browser.close).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(document.querySelectorAll('[data-survey-panel-reference]')).toHaveLength(2))
  const choice = [...document.querySelectorAll<HTMLElement>('[data-survey-panel-reference]')].find(item => JSON.parse(item.dataset.surveyPanelReference!).displayWorkspaceId === third.id)!
  await act(async () => choice.click())
  expect(close).toHaveBeenCalledExactlyOnceWith(third.id, 'alias-chosen', source.id, { keepAgentSessions: false })
  expect(useAppStore.getState().tabs[source.id]).toBe(before.tabs[source.id])
  expect(useAppStore.getState().layouts[otherWorkspace.id]).toBe(before.layouts[otherWorkspace.id])
  expect(useAppStore.getState().layouts[third.id]!.groups.flatMap(group => group.tabOrder)).not.toContain(source.id)
  expect(useAppStore.getState().surveyZoneSelection).toEqual(before.surveyZoneSelection)
  expect(api.browser.close).not.toHaveBeenCalled(); healthy()
})

it('[survey-item-chrome] shares the Agent and dirty-content confirmation; Cancel keeps the original Tab and input', async () => {
  const second = createWorkbenchTab('chrome-browser', pageB, 'Reference page')
  useAppStore.setState({ tabs: { [mixed.id]: mixed, [second.id]: second },
    layouts: { [workspace.id]: createWorkspaceLayout('original-group', [mixed.id, second.id]) } })
  await renderApp(); await enterSurvey(); await choose()
  const before = useAppStore.getState()
  const column = surveyRow(originalZoneId()).querySelector<HTMLElement>(`[data-survey-tab-id="${mixed.id}"]`)!
  await act(async () => column.parentElement!.querySelector<HTMLButtonElement>('.survey-tab-close')!.click())
  const confirmation = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(confirmation.textContent).toContain('Stop Agent Session?')
  expect(api.sessions.stop).not.toHaveBeenCalled()
  await dialogButton(confirmation, 'Cancel')
  expect(useAppStore.getState().tabs[mixed.id]).toBe(before.tabs[mixed.id])
  expect(useAppStore.getState().surveyZoneSelection).toEqual(before.surveyZoneSelection)
  expect(useAppStore.getState().dirtyDocuments[key]).toBe(true); healthy()
})

it('[survey-item-chrome] keeps a Browser Tab and selection after an unconfirmed close', async () => {
  const second = createWorkbenchTab('chrome-browser', { ...pageB, browserId: 'chrome-failure-browser', regionId: 'chrome-failure-region', agent: null }, 'Reference page')
  useAppStore.setState({ tabs: { [mixed.id]: mixed, [second.id]: second },
    layouts: { [workspace.id]: createWorkspaceLayout('original-group', [mixed.id, second.id]) } })
  vi.mocked(api.browser.close).mockRejectedValueOnce(new Error('Native close not confirmed'))
  await renderApp(); await enterSurvey(); await choose()
  const before = useAppStore.getState(), column = surveyRow(originalZoneId()).querySelector<HTMLElement>('[data-survey-tab-id="chrome-browser"]')!
  await act(async () => column.parentElement!.querySelector<HTMLButtonElement>('.survey-tab-close')!.click())
  expect(useAppStore.getState().tabs[second.id]).toBe(before.tabs[second.id])
  expect(useAppStore.getState().surveyZoneSelection).toEqual(before.surveyZoneSelection)
  expect(api.browser.close).toHaveBeenCalledTimes(1); healthy()
})

it('[survey-item-chrome] keeps unknown Agent ownership explicit and closes only after human confirmation', async () => {
  const second = createWorkbenchTab('chrome-unknown', { ...pageB, browserId: 'unknown-owner-browser', regionId: 'unknown-owner-region' }, 'Unknown owner page')
  useAppStore.setState({ tabs: { [mixed.id]: mixed, [second.id]: second },
    layouts: { [workspace.id]: createWorkspaceLayout('original-group', [mixed.id, second.id]) } })
  await renderApp(); await enterSurvey(); await choose()
  const before = useAppStore.getState(), column = surveyRow(originalZoneId()).querySelector<HTMLElement>('[data-survey-tab-id="chrome-unknown"]')!
  await act(async () => column.parentElement!.querySelector<HTMLButtonElement>('.survey-tab-close')!.click())
  const confirmation = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(confirmation.textContent).toContain('Close without confirming the Agent?')
  expect(api.browser.close).not.toHaveBeenCalled(); expect(api.sessions.stop).not.toHaveBeenCalled()
  await dialogButton(confirmation, 'Close')
  expect(useAppStore.getState().tabs[second.id]).toBeUndefined()
  expect(useAppStore.getState().surveyZoneSelection).toEqual(before.surveyZoneSelection)
  expect(api.browser.close).toHaveBeenCalledExactlyOnceWith('unknown-owner-browser'); healthy()
})

it('[survey-item-actions] shares row options and right-click actions, closing only the invoked Survey reference', async () => {
  await renderApp(); await enterSurvey(); await choose(); await createSurveyResearch()
  const other = useAppStore.getState().surveyZoneSelection!.zoneId
  await choose(); const before = useAppStore.getState()
  const options = await rowOptions(other), labels = [...options.querySelectorAll('[role^="menuitem"]')].map(item => item.textContent)
  expect(labels).toContain('Rename exploration'); expect(labels).toContain('Close in Survey')
  expect(useAppStore.getState().surveyZoneSelection).toBe(before.surveyZoneSelection)
  await act(async () => options.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await vi.waitFor(() => expect(document.querySelector('.survey-item-menu')).toBeNull())
  await surveyContext(other)
  expect([...document.querySelectorAll('[data-survey-context-zone-id] [role^="menuitem"]')].map(item => item.textContent)).toEqual(labels)
  await surveyContextAction('Close in Survey')
  await vi.waitFor(() => expect(useAppStore.getState().surveyCollectedZones[other]).toBeUndefined())
  expect(useAppStore.getState().surveyZoneSelection).toBe(before.surveyZoneSelection)
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(api.browser.close).not.toHaveBeenCalled(); expect(api.sessions.stop).not.toHaveBeenCalled(); healthy()
  const currentMenu = await rowOptions(originalZoneId())
  await rowAction(currentMenu, 'Close in Survey')
  expect(useAppStore.getState().surveyZoneSelection).toBeNull()
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().sessions).toEqual(before.sessions)
  expect(dom.container.querySelector('.global-survey-surface .browser-start-page')).not.toBeNull()
})

function completeSurveyRuntimeSnapshot() {
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({
    sessions: [session], timelines: { [session.id]: { agentSessionId: session.id, revision: 0, items: [] } }, recoveryCandidates: []
  })
}
it.runIf(process.env.SURVEY_ITEM_RESTART_PHASE === 'write')('[survey-item-restart] saves newly created Tabs and closed Survey references through the original durable owners', async () => {
  await renderApp(); await enterSurvey(); await choose()
  const zoneId = originalZoneId()
  await rowCreate(zoneId, 'New Browser')
  const newReference = useAppStore.getState().surveyZoneSelection!.active!
  await createSurveyResearch()
  const closedZoneId = useAppStore.getState().surveyZoneSelection!.zoneId
  await rowAction(await rowOptions(closedZoneId), 'Close in Survey')
  await choose(zoneId)
  await act(async () => surveyRow(zoneId).querySelector<HTMLButtonElement>('[data-survey-tab-id="' + newReference.tabId + '"]')!.click())
  completeSurveyRuntimeSnapshot()
  await realNameOwner(process.env.SURVEY_ITEM_RESTART_DIR!)
  await useAppStore.getState().retryWorkbenchSave()
  const current = useAppStore.getState(), durable = await api.spatial.read()
  expect(durable!.graph.tabs.some(tab => tab.tabId === newReference.tabId)).toBe(true)
  expect(current.surveyCollectedZones[closedZoneId]).toBeUndefined()
  healthy()
  writeFileSync(process.env.SURVEY_ITEM_RESTART_FILE!, JSON.stringify({
    pid: process.pid, config: current.config, ui: JSON.parse(localStorage.getItem('agentmux-workbench-v1')!).state,
    workbench: projectPersistedWorkbench(current), selected: current.surveyZoneSelection, zoneId, closedZoneId, newReference,
    session: current.sessions[0], draft: current.agentComposerDrafts[session.id]
  }))
})
it.runIf(process.env.SURVEY_ITEM_RESTART_PHASE === 'read')('[survey-item-restart] restores original and newly created workfaces in another process without resurrecting a closed list reference', async () => {
  const saved = JSON.parse(readFileSync(process.env.SURVEY_ITEM_RESTART_FILE!, 'utf8'))
  expect(process.pid).not.toBe(saved.pid)
  useAppStore.setState({ loading: true, config: saved.config, tabs: {}, layouts: {}, restoredWorkbench: null, sessions: [session] })
  localStorage.setItem('agentmux-workbench-v1', JSON.stringify({ version: 1, state: saved.ui }))
  await useAppStore.persist.rehydrate()
  completeSurveyRuntimeSnapshot()
  await realNameOwner(process.env.SURVEY_ITEM_RESTART_DIR!)
  await renderApp()
  const current = useAppStore.getState()
  expect(projectPersistedWorkbench(current)).toEqual(saved.workbench)
  expect(current.surveyZoneSelection).toEqual(saved.selected)
  expect(current.surveyCollectedZones[saved.closedZoneId]).toBeUndefined()
  expect(surveyRow(saved.zoneId).querySelectorAll('[data-survey-tab-id]')).toHaveLength(2)
  expect(current.tabs[saved.newReference.tabId]!.regions[saved.newReference.regionId]?.kind).toBe('browser')
  expect(current.tabs[mixed.id]!.regions[agent.regionId]).toEqual(agent)
  expect(current.sessions[0]!.control.run).toEqual(saved.session.control.run)
  expect(current.agentComposerDrafts[session.id]).toBe(saved.draft)
  expect([...dom.container.querySelectorAll<HTMLElement>('[data-survey-zone-id]')].some(row => row.dataset.surveyZoneId === saved.closedZoneId)).toBe(false)
  healthy()
})

it('[survey-item-actions] keeps concurrent Browser failures recoverable at the original resource after another creation succeeds', async () => {
  await renderApp(); await enterSurvey(); await choose(); await createSurveyResearch()
  const other = useAppStore.getState().surveyZoneSelection!.zoneId
  await choose()
  let release!: (value: BrowserSnapshot) => void, firstId = '', failedId = ''
  let calls = 0
  vi.mocked(api.browser.create).mockImplementation(async (id, url = 'about:blank') => {
    calls += 1
    if (calls === 1) { firstId = id; return new Promise<BrowserSnapshot>(resolve => { release = resolve }) }
    if (calls === 2) { failedId = id; throw new Error('Original owner unavailable') }
    return { ...browser, id, url }
  })
  await rowCreate(originalZoneId(), 'New Browser')
  await vi.waitFor(() => expect(release).toBeDefined())
  await rowCreate(other, 'New Browser')
  await vi.waitFor(() => expect(document.querySelector('[data-survey-browser-recovery="' + failedId + '"]')).not.toBeNull())
  await act(async () => release({ ...browser, id: firstId, url: 'about:blank' }))
  await vi.waitFor(() => expect(Object.values(useAppStore.getState().tabs).flatMap(tab => workbenchSurfaces(tab)).some(surface => surface.kind === 'browser' && surface.browserId === firstId)).toBe(true))
  expect(document.querySelector('[data-survey-browser-recovery="' + failedId + '"]')).not.toBeNull()
  await choose()
  const held = useAppStore.getState().surveyZoneSelection, tabIds = Object.keys(useAppStore.getState().tabs)
  const recovery = document.querySelector('[data-survey-browser-recovery="' + failedId + '"]')!
  await act(async () => recovery.querySelector<HTMLButtonElement>('button')!.click())
  await vi.waitFor(() => expect(document.querySelector('[data-survey-browser-recovery="' + failedId + '"]')).toBeNull())
  expect(api.browser.create).toHaveBeenLastCalledWith(failedId, 'about:blank', SCRATCH_WORKSPACE_ID, undefined, 'normal')
  expect(Object.keys(useAppStore.getState().tabs)).toEqual(tabIds)
  expect(useAppStore.getState().surveyZoneSelection).toBe(held)
  expect(calls).toBe(3)
  healthy()
})
