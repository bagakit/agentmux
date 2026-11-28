// @vitest-environment happy-dom
import { act, useEffect, useLayoutEffect } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import type { SessionSnapshot } from '../src/shared/contracts'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { addWorkbenchRegion, createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { documentKey } from '../src/renderer/src/lib/workbench-tabs'
import { formatRegionAddress } from '../src/renderer/src/lib/agent-address'
import { workbenchSessionStageHostId, type WorkbenchViewTarget } from '../src/renderer/src/lib/workbench-presentation'
import { openAgentHistory, openAgentMoreMenu, openAgentSessionDetails } from './helpers/agent-history-menu'
import { waitForAgentCardReading } from './helpers/agent-card-conversation-fixture'
import { conversationPagePortFixture } from './helpers/conversation-page-port-fixture'

const paint = vi.hoisted(() => ({ mounts: {} as Record<string, number>, refresh: vi.fn(async () => {}) }))
const panels = vi.hoisted(() => ({ handles: [] as Array<{ getLayout(): number[] }> }))
vi.mock('react-resizable-panels', async () => {
  const { createRequire } = await import('node:module')
  const { forwardRef, useCallback } = await import('react')
  const actual: typeof import('react-resizable-panels') = createRequire(import.meta.url)('../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.cjs.js')
  return { ...actual, PanelGroup: forwardRef<import('react-resizable-panels').ImperativePanelGroupHandle, import('react-resizable-panels').PanelGroupProps>((props, ref) => {
    const capture = useCallback((handle: import('react-resizable-panels').ImperativePanelGroupHandle | null) => {
      if (handle && !panels.handles.includes(handle)) panels.handles.push(handle)
      if (typeof ref === 'function') ref(handle); else if (ref) ref.current = handle
    }, [ref])
    return <actual.PanelGroup {...props} ref={capture} />
  }) }
})
// Isolate PTY paint only. SessionPane, Header, History, menus and Store are production owners.
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: ({ session, onObservationRefresh }: {
  session: SessionSnapshot; onObservationRefresh?: (refresh: (() => Promise<void>) | null) => void
}) => {
  useEffect(() => { paint.mounts[session.id] = (paint.mounts[session.id] ?? 0) + 1 }, [session.id])
  useLayoutEffect(() => { onObservationRefresh?.(paint.refresh); return () => onObservationRefresh?.(null) }, [onObservationRefresh])
  return <div data-terminal-paint={session.id}><textarea aria-label={`Fixture PTY ${session.id}`} /></div>
} }))
import { FocusWorkbenchFixture, absoluteFocusFixtureInputs } from './fixtures/focus-workbench'
import { executionFocusSessionId } from '../src/renderer/src/lib/agent-focus'
import { SessionPane } from '../src/renderer/src/components/SessionPane'

const initial = useAppStore.getState(), workspaceId = 'workspace-demo', tabId = 'header-single', regionId = 'header-agent'
const name = 'Layout coordinator · recovery audit'
let root: Root, container: HTMLDivElement, sessionIds: string[]

// Same existing App projection seam: one Workbench owner survives surface/Focus changes.
// No new App seam is added by this slice. Both sides load their actual Global/Workbench callers.
function Workface({ showGlobal = true, level = 'tab' }: { showGlobal?: boolean; level?: 'tab' | 'region' }) { return <><div id="legacy-focus-target-header" /><FocusWorkbenchFixture workspaceId={workspaceId} showGlobal={showGlobal} level={level} /></> }
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  paint.mounts = {}; paint.refresh.mockClear(); panels.handles = []
  let sessions = (await api.sessions.snapshot()).sessions.filter(s => s.kind === 'agent').slice(0, 2)
    .map(session => ({ ...session, processState: 'running' as const }))
  expect(sessions).toHaveLength(2); sessionIds = sessions.map(s => s.id)
  const input = absoluteFocusFixtureInputs(await api.config.get(), sessions); sessions = input.sessions
  const tab = createWorkbenchTab(tabId, { regionId, kind: 'agent', phase: 'attached', workspaceId, sessionId: sessionIds[0]! })
  const neighbor = createWorkbenchTab('header-neighbor', { regionId: 'neighbor-agent', kind: 'agent', phase: 'attached', workspaceId, sessionId: sessionIds[1]! })
  useAppStore.setState({ ...initial, config: input.config, sessions, tabs: { [tabId]: tab, [neighbor.id]: neighbor },
    layouts: { [workspaceId]: createWorkspaceLayout('header-group', [tabId, neighbor.id]) }, activeWorkspaceId: workspaceId, mainSurface: 'agents',
    agentNames: { [sessionIds[0]!]: name, [sessionIds[1]!]: 'Neighbor reviewer' }, agentComposerDrafts: { [sessionIds[0]!]: 'Keep the draft', [sessionIds[1]!]: 'Neighbor draft' },
    viewModes: Object.fromEntries(sessionIds.map(id => [id, 'terminal'])) }, true)
  useAppStore.getState().focusExecutionSession(sessionIds[0]!)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); document.body.replaceChildren()
  useAppStore.setState(initial, true); vi.unstubAllGlobals(); vi.restoreAllMocks()
})
async function mount() { await act(async () => root.render(<Workface />)) }
function toolbar() { const bar = container.querySelector<HTMLElement>('.focus-toolbar'); expect(bar).not.toBeNull(); return bar! }
function region(id = regionId) { const node = container.querySelector<HTMLElement>(`[data-workbench-region-id="${id}"]`); expect(node).not.toBeNull(); return node! }
function localHeaderName(scope: ParentNode = region()) {
  const text = scope.querySelector<HTMLElement>('.agent-region-header__name')
  expect(text, 'original local Header identity is nonempty').not.toBeNull()
  return text!.textContent
}
function item(menu: HTMLElement, text: string) {
  const found = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(x => (x.getAttribute('aria-label') ?? x.textContent?.trim()) === text)
  expect(found, `actual ${text}`).toBeDefined(); return found!
}

it('keeps the original single-Agent name and controls in its Region just like a split', async () => {
  await mount()
  expect(toolbar().querySelector('.focus-toolbar__identity strong')!.textContent).toBe(name)
  expect(toolbar().querySelectorAll('.agent-region-header')).toHaveLength(0)
  expect(region().querySelectorAll('.agent-region-header')).toHaveLength(1)
  expect(region().querySelectorAll('.agent-region-header__name')).toHaveLength(1)
  expect(region().querySelector('.agent-region-header__name')!.textContent).toBe(name)
  expect(region().querySelector('.agent-region-header')!.getAttribute('aria-label')).toContain(sessionIds[0]!)
  expect(region().querySelectorAll('[aria-label="Close split"]')).toHaveLength(0)
})

it('runs History/return and observation refresh through the same SessionPane, preserving its paint and exact Region address', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const control = useAppStore.getState().sessions[0]!.control
  expect(control.kind).toBe('agent')
  if (control.kind !== 'agent') throw Error('The Region fixture must hold an Agent control')
  const source = { providerId: 'codex', nativeSessionId: 'original-header-native-source' } as const
  const fixture = await conversationPagePortFixture(control, source, async id => ({ agentSessionId: id, source, nextCursor: null,
    items: [{ id: 'original-header-record', kind: 'assistant-message', contentParts: [{ kind: 'text', text: 'Original Region conversation' }] }] }))
  onTestFinished(fixture.close)
  const history = vi.mocked(api.conversation.readAgentConversation)
  const regionReads = () => history.mock.calls.map(([request]) => request).filter(request => request.processDetails === 'outline')
  await mount(); const originalPaint = region().querySelector('[data-terminal-paint]')
  expect(originalPaint).not.toBeNull()
  expect(regionReads()).toEqual([])
  await openAgentHistory(region())
  await waitForAgentCardReading(() => expect(region().querySelector('.activity-feed [data-native-record-id="original-header-record"]')?.textContent).toContain('Original Region conversation'))
  expect(region().querySelector('[aria-label="Return to Terminal"]')).not.toBeNull()
  expect(regionReads()).toEqual([expect.objectContaining({ hostId: control.hostId, agentSessionId: control.agentSessionId, limit: 100 })])
  const back = region().querySelector<HTMLButtonElement>('[aria-label="Return to Terminal"]'); expect(back?.textContent?.trim()).toBe('Return')
  await act(async () => back!.click())
  expect(region().querySelector('[aria-label="Return to Terminal"]')).toBeNull()
  expect(region().querySelector('[data-terminal-paint]')).toBe(originalPaint)
  const details = await openAgentSessionDetails(region())
  await act(async () => item(details, 'Refresh observation').click()); expect(paint.refresh).toHaveBeenCalledTimes(1)
  const again = await openAgentMoreMenu(region())
  expect(again.dataset.ownerRegionId).toBe(regionId); expect(again.dataset.agentSessionId).toBe(sessionIds[0])
  await act(async () => item(again, 'Copy Region Link').click())
  expect(copy).toHaveBeenCalledExactlyOnceWith(formatRegionAddress(regionId))
  expect(useAppStore.getState().agentComposerDrafts[sessionIds[0]!]).toBe('Keep the draft')
  expect(paint.mounts).toEqual({ [sessionIds[0]!]: 1, [sessionIds[1]!]: 1 })
})

it('keeps multi-Agent headers/real Panels and the exact original Region menu while its neighbor is active', async () => {
  const before = useAppStore.getState(), tab = addWorkbenchRegion(before.tabs[tabId]!, regionId, 'right', {
    regionId: 'split-neighbor', kind: 'agent', phase: 'attached', workspaceId, sessionId: sessionIds[1]!
  })
  useAppStore.setState({ tabs: { ...before.tabs, [tabId]: tab } })
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  await mount()
  expect(toolbar().querySelectorAll('.agent-region-header')).toHaveLength(0)
  const target = container.querySelector('.focused-tab-workspace')!; expect(target.querySelectorAll('[data-panel]')).toHaveLength(2)
  expect(panels.handles).toHaveLength(1); expect(panels.handles[0]!.getLayout()).toEqual([50, 50])
  expect(target.querySelectorAll('.agent-region-header')).toHaveLength(2)
  const menu = await openAgentMoreMenu(region())
  expect(menu.dataset.ownerRegionId).toBe(regionId)
  expect(menu.dataset.agentSessionId).toBe(sessionIds[0])
  await act(async () => useAppStore.getState().focusRegion(workspaceId, tabId, 'split-neighbor', 'pointer'))
  await act(async () => item(menu, 'Copy Region Link').click())
  expect(copy).toHaveBeenCalledExactlyOnceWith(formatRegionAddress(regionId))
  expect(useAppStore.getState().tabs[tabId]!.layout.activeRegionId).toBe('split-neighbor')
  expect(useAppStore.getState().agentComposerDrafts[sessionIds[1]!]).toBe('Neighbor draft')
  expect(target.querySelectorAll('[aria-label="Close split"]')).toHaveLength(2)
})

it('retains the original single owner across History, Space, Focus rename and projection close without adding Tab close', async () => {
  const stop = vi.spyOn(api.sessions, 'stop'), close = vi.spyOn(useAppStore.getState(), 'closeRegion')
  await mount(); const before = useAppStore.getState(), originalPaint = region().querySelector('[data-terminal-paint]')
  await openAgentHistory(region())
  const identity = toolbar().querySelector<HTMLButtonElement>('.focus-toolbar__identity')!
  await act(async () => { identity.focus(); identity.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true })) })
  const focusMenu = document.querySelector<HTMLElement>('[role="menu"]')!; expect(focusMenu).not.toBeNull()
  expect([...focusMenu.querySelectorAll('[role="menuitem"]')].map(x => x.textContent?.trim())).toEqual(['Rename Tab', 'Stop Agent'])
  expect(toolbar().querySelectorAll('button[aria-label="Close Focus workspace"]')).toHaveLength(1)
  await act(async () => item(focusMenu, 'Rename Tab').click())
  const rename = toolbar().querySelector<HTMLInputElement>('[aria-label="Rename Tab"]')!; expect(document.activeElement).toBe(rename)
  await act(async () => rename.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(useAppStore.getState().agentNames[sessionIds[0]!]).toBe(name)
  expect(document.activeElement).toBe(toolbar().querySelector('.focus-toolbar__identity'))
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  await act(async () => toolbar().querySelector<HTMLButtonElement>('[aria-label="View in Space"]')!.click())
  expect(localHeaderName()).toBe(name)
  expect(region().querySelector('[aria-label="Return to Terminal"]')).not.toBeNull()
  expect(region().querySelector('[data-terminal-paint]')).toBe(originalPaint)
  await act(async () => useAppStore.getState().setMainSurface('agents'))
  expect(toolbar().querySelectorAll('.agent-region-header')).toHaveLength(0)
  expect(region().querySelector('[aria-label="Return to Terminal"]')).not.toBeNull()
  await act(async () => toolbar().querySelector<HTMLButtonElement>('[aria-label="Close Focus workspace"]')!.click())
  expect(document.activeElement).toBe(container.querySelector('[aria-label="Search contexts"]'))
  expect(executionFocusSessionId(useAppStore.getState().agentFocus)).toBe(executionFocusSessionId(before.agentFocus))
  expect(container.querySelector('.focused-tab-workspace')).toBeNull()
  expect(localHeaderName()).toBe(name)
  expect(useAppStore.getState().tabs).toEqual(before.tabs); expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(close).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled()
  expect(paint.mounts).toEqual({ [sessionIds[0]!]: 1, [sessionIds[1]!]: 1 })
})

it('returns a retained but currently unconfirmed durable owner to its original local Header', async () => {
  await mount(); const originalPaint = region().querySelector('[data-terminal-paint]'), before = useAppStore.getState()
  await act(async () => useAppStore.setState({ layouts: {} }))
  const notice = container.querySelector('.focus-location-recovery')!
  expect(notice.textContent).toContain('The selected object has no confirmed Region occurrence')
  expect(notice.textContent).toContain('The original Session and work surfaces are retained')
  expect(toolbar().querySelectorAll('.agent-region-header')).toHaveLength(0)
  expect(localHeaderName()).toBe(name)
  expect(region().querySelector('[data-terminal-paint]')).toBe(originalPaint)
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().sessions).toBe(before.sessions)
})

it('keeps a read-only SessionPane Header local even if a presentation target exists', async () => {
  await act(async () => root.render(<><div id="focus-workspace-slot-header" /><SessionPane sessionId={sessionIds[0]!} surfaceKind="agent"
    visible interactiveResize={false} readOnly headerPortalTargetId="focus-workspace-slot-header" linkOrigin={{ workspaceId, tabGroupId: 'header-group', tabId, regionId }} /></>))
  expect(container.querySelector('#focus-workspace-slot-header')!.childElementCount).toBe(0)
  const header = container.querySelector('.agent-surface .agent-region-header'); expect(header).not.toBeNull()
  expect(header!.closest('.agent-surface')?.getAttribute('data-agent-header-placement')).toBe('local')
  expect(header!.querySelector('strong')!.textContent).toBe(name); expect(header!.textContent).toContain('Read-only')
  expect(container.querySelectorAll('.composer')).toHaveLength(0)
})

it('keeps mixed file/Agent controls local and the original dirty-close cancellation bound to the precise file Region', async () => {
  const state = useAppStore.getState(), mixed = addWorkbenchRegion(state.tabs[tabId]!, regionId, 'right', {
    regionId: 'dirty-file', kind: 'file', workspaceId, path: 'notes.md'
  })
  useAppStore.setState({ tabs: { ...state.tabs, [tabId]: mixed }, dirtyDocuments: { [documentKey(workspaceId, 'notes.md')]: true } })
  await mount()
  expect(toolbar().querySelectorAll('.agent-region-header')).toHaveLength(0)
  expect(localHeaderName()).toBe(name)
  const before = useAppStore.getState(), file = region('dirty-file')
  await act(async () => file.querySelector<HTMLButtonElement>('[aria-label="Close split"]')!.click())
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]'); expect(dialog).not.toBeNull(); expect(dialog!.textContent).toContain('Discard unsaved changes?')
  const cancel = [...dialog!.querySelectorAll<HTMLButtonElement>('button')].find(x => x.textContent?.trim() === 'Cancel'); expect(cancel).toBeDefined()
  await act(async () => cancel!.click())
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(region('dirty-file').querySelector('[aria-label="Close split"]')).not.toBeNull()
})

it('does no further slot lookup or History I/O for unrelated observation timestamp or DOM output after attachment', async () => {
  const lookup = vi.spyOn(document, 'getElementById'), history = vi.spyOn(api.sessions, 'historyPage')
  const headerLookups = () => lookup.mock.calls.filter(([id]) => id === 'focus-workspace-slot-header').length
  await mount(); const host = region().querySelector('.agent-region-header-host'), beforeLookups = headerLookups()
  expect(host).not.toBeNull(); expect(beforeLookups).toBe(0)
  expect(history.mock.calls).toEqual([[useAppStore.getState().sessions[0]!.control, { limit: 30 }]])
  const initialReads = history.mock.calls.length
  const before = useAppStore.getState(), originalPaint = region().querySelector('[data-terminal-paint]')
  await act(async () => {
    useAppStore.setState({ sessions: before.sessions.map(session => session.id === sessionIds[1] ? {
      ...session, status: { ...session.status, observedAt: session.status.observedAt + 1 }
    } : session) })
    container.append(document.createElement('span')); await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(headerLookups()).toBe(beforeLookups); expect(history.mock.calls.slice(initialReads)).toEqual([])
  expect(region().querySelector('.agent-region-header-host')).toBe(host); expect(region().querySelector('[data-terminal-paint]')).toBe(originalPaint)
})

it('keeps the local Header until a delayed controlled Focus slot arrives, then moves the same host and paint once', async () => {
  await act(async () => root.render(<SessionPane sessionId={sessionIds[0]!} surfaceKind="agent" visible
    headerPortalTargetId="delayed-focus-header" linkOrigin={{workspaceId,tabId,regionId}} />))
  const header = container.querySelector('.agent-region-header'), paintNode = container.querySelector('[data-terminal-paint]')
  expect(header).not.toBeNull(); expect(header!.querySelector('strong')!.textContent).toBe(name)
  const surface = header!.closest('.agent-surface')!
  const trigger = header!.querySelector<HTMLButtonElement>('.agent-region-header__more')!
  expect(surface.getAttribute('data-agent-header-placement')).toBe('local')
  await act(async () => trigger.focus())
  const slot=document.createElement('div');slot.id='delayed-focus-header'
  await act(async () => { container.append(slot); await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(slot.querySelector('.agent-region-header')).toBe(header)
  expect(document.activeElement).toBe(trigger)
  expect(surface.getAttribute('data-agent-header-placement')).toBe('external')
  expect(container.querySelector('.agent-region-header-home')!.children).toHaveLength(0)
  expect(container.querySelector('[data-terminal-paint]')).toBe(paintNode)
  expect(paint.mounts).toEqual({ [sessionIds[0]!]: 1 })
})

it('keeps Header insets scoped to each mounted presentation of the same Session', async () => {
  const target: WorkbenchViewTarget = { hostId: 'activity-projection', active: true, visible: true, headerPortalTargetId: 'activity-header',
    reference: { displayWorkspaceId: workspaceId, groupId: 'header-group', tabId, regionId } }
  await act(async () => root.render(<>
    <div id={workbenchSessionStageHostId(target, regionId)} />
    <div id={target.headerPortalTargetId} />
    <SessionPane sessionId={sessionIds[0]!} surfaceKind="agent" visible interactiveResize={false}
      linkOrigin={{ workspaceId, tabId, regionId }} presentations={[target]} renderPresentationFrame={content => content} />
  </>))
  const primary = container.querySelector('.agent-surface:not([data-session-presentation])')!
  const secondary = container.querySelector('[data-session-presentation].agent-surface')!
  const moved = container.querySelector('#activity-header .agent-region-header')!
  expect(primary.querySelector('.agent-region-header')).not.toBeNull()
  expect(moved).not.toBeNull()
  expect(secondary.querySelector('.agent-region-header')).toBeNull()
  expect(primary.getAttribute('data-agent-header-placement')).toBe('local')
  expect(secondary.getAttribute('data-agent-header-placement')).toBe('external')
})

it('keeps a durable Region identity and original connecting surface when its Session is unobserved', async () => {
  const draft = 'Keep the original draft.\nIt stays readable while connecting.'
  useAppStore.setState(state => ({ agentComposerDrafts: { ...state.agentComposerDrafts, [sessionIds[0]!]: draft } }))
  const before = useAppStore.getState()
  useAppStore.setState({ sessions: before.sessions.filter(session => session.id !== sessionIds[0]) })
  await mount()
  expect(toolbar().querySelectorAll('.agent-region-header')).toHaveLength(0)
  expect(region().querySelector('.agent-region-header__name')!.textContent).toBe(name)
  expect(region().querySelector('.agent-region-header')!.getAttribute('data-agent-session-id')).toBe(sessionIds[0])
  const surface = region().querySelector('[data-agent-surface-mode="connecting"]')!
  expect(surface).not.toBeNull()
  expect(surface.getAttribute('data-agent-header-placement')).toBe('local')
  const body = surface.querySelector(':scope > .agent-body')!
  expect(body).not.toBeNull()
  expect(body.querySelector(':scope > .session-connecting[role="status"] > .full-page-loading__stage')).not.toBeNull()
  const composer = surface.querySelector(':scope > .agent-input-stack--connecting')!
  const editor = composer.querySelector('.tiptap')!
  expect(editor.getAttribute('contenteditable')).toBe('false')
  for (const line of draft.split('\n')) expect(editor.textContent).toContain(line)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().sessions.map(session => session.id)).toEqual([sessionIds[1]])
})


it('keeps exact local identity when the same split changes between complete Tab and Region-only presentation', async () => {
  const before = useAppStore.getState(), tab = addWorkbenchRegion(before.tabs[tabId]!, regionId, 'right', {
    regionId: 'split-neighbor', kind: 'agent', phase: 'attached', workspaceId, sessionId: sessionIds[1]!
  })
  useAppStore.setState({ tabs: { ...before.tabs, [tabId]: tab } })
  await mount()
  const originalHeader = region().querySelector('.agent-region-header'), originalPaint = region().querySelector('[data-terminal-paint]')
  expect(originalHeader).not.toBeNull();expect(localHeaderName()).toBe(name)
  const originalTabs = useAppStore.getState().tabs, originalDrafts = useAppStore.getState().agentComposerDrafts, originalMounts = { ...paint.mounts }
  expect(originalMounts[sessionIds[0]!]).toBeGreaterThan(0); expect(originalMounts[sessionIds[1]!]).toBeGreaterThan(0)
  await act(async () => root.render(<Workface level="region" />))
  expect(toolbar().querySelectorAll('.agent-region-header')).toHaveLength(0)
  expect(region().querySelector('.agent-region-header')).toBe(originalHeader)
  expect(region().querySelector('[data-terminal-paint]')).toBe(originalPaint)
  expect(container.querySelector('#legacy-focus-target-header')!.childElementCount).toBe(0)
  await act(async () => root.render(<Workface />))
  expect(localHeaderName()).toBe(name);expect(region().querySelector('.agent-region-header')).toBe(originalHeader)
  expect(useAppStore.getState().tabs).toBe(originalTabs);expect(useAppStore.getState().agentComposerDrafts).toBe(originalDrafts)
  expect(paint.mounts).toEqual(originalMounts)
})
