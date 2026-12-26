// @vitest-environment happy-dom
import { act, createElement, useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import type { AgentMuxRpcResult } from '@agentmux/core'
import { composerDOM, composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { installCollaborationCanvasGeometry } from './helpers/collaboration-canvas-dom'
import { installCollaborationLayoutLoopback, settleCollaborationCanvas } from './helpers/collaboration-layout-loopback'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { executionFocusPresentation, mainFocusPresentation } from '../src/renderer/src/lib/focus-tab-projection'
import { spatialCatalog } from '../src/renderer/src/lib/space-agent-control'
import { focusMapPreset } from '../src/shared/focus-map-preferences'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'

const executionBindings = vi.hoisted(() => new Map<string, { hostId: string }>())
vi.mock('../src/renderer/src/store', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/renderer/src/store')>()
  return { ...actual, agentRegionExecution: (ref: Parameters<typeof actual.agentRegionExecution>[0]) =>
    executionBindings.size ? executionBindings.get(JSON.stringify([ref.tabId, ref.regionId])) ?? null : actual.agentRegionExecution(ref) }
})
const activeSession = (id: string) => ({ ...composerSession(id), status: { state: 'working' as const, source: 'native-hook' as const, observedAt: Date.now() } })
const dom = composerDOM({ agentInformation: true }), workspace = composerConfig.workspaces[0]!, session = activeSession('graph-agent'), peer = activeSession('graph-peer'), isolated = activeSession('graph-isolated')
const ref = { displayWorkspaceId: workspace.id, groupId: 'graph-group', tabId: 'graph-tab', regionId: 'graph-region' }
const peerRef = { ...ref, tabId: 'graph-peer-tab', regionId: 'graph-peer-region' }
const envelope = { messageId: 'graph-message', senderSessionId: session.control.agentSessionId, recipientSessionId: peer.control.agentSessionId, threadId: 'graph-thread', replyTo: null }
function Fixture() {
  const state = useAppStore()
  const catalog = spatialCatalog(state, [])
  const presentation = state.workbenchSpaceSelection ? mainFocusPresentation(state.workbenchSpaceSelection, state.tabs, catalog, () => {})
    : executionFocusPresentation(state.agentFocus.execution, state.tabs, catalog, () => {})
  const [expanded, setExpanded] = useState(false)
  return <GlobalFocusSurface mapExpanded={expanded} onMapExpandedChange={setExpanded} visible={state.mainSurface === 'agents'} presentation={presentation} onSelectContext={open} />
}
const open = vi.fn()
const reading = () => document.querySelector<HTMLElement>('.focus-map-reading')!
const graph = () => document.querySelector<HTMLElement>('.collaboration-map')!
const displayedTab = () => document.querySelector<HTMLElement>('.global-session-workspace [data-focus-tab-id]')?.dataset.focusTabId
const mapCard = (id: string) => graph().querySelector<HTMLButtonElement>(`.focus-context[data-session-id="${id}"]`)
const readingButton = (text: string) => [...reading().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes(text))
async function click(label: string) { const button = document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!; expect(button).toBeTruthy(); await act(async () => button.click()) }
beforeEach(() => {
  installCollaborationCanvasGeometry()
  installCollaborationLayoutLoopback()
  const queryCards = HTMLElement.prototype.querySelectorAll
  vi.spyOn(HTMLElement.prototype, 'querySelectorAll').mockImplementation(function (this: HTMLElement, selector: string) {
    if (!selector.startsWith('[data-focus-card-key="\\[')) return queryCards.call(this, selector)
    // Happy DOM cannot parse escaped punctuation in a CSS string value.
    const key = selector.slice('[data-focus-card-key="'.length, -2).replace(/\\(.)/g, '$1')
    return Array.from(queryCards.call(this, '[data-focus-card-key]')).filter(item => item.getAttribute('data-focus-card-key') === key) as unknown as NodeListOf<Element>
  })
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
  const tab = createWorkbenchTab(ref.tabId, { regionId: ref.regionId, kind: 'agent', phase: 'attached', workspaceId: workspace.id, sessionId: session.id })
  const peerTab = createWorkbenchTab('graph-peer-tab', { regionId: 'graph-peer-region', kind: 'agent', phase: 'attached', workspaceId: workspace.id, sessionId: peer.id })
  executionBindings.clear(); executionBindings.set(JSON.stringify([ref.tabId, ref.regionId]), { hostId: session.control.hostId }); executionBindings.set(JSON.stringify([peerTab.id, 'graph-peer-region']), { hostId: peer.control.hostId })
  useAppStore.setState({ config: composerConfig, sessions: [session, peer, isolated], tabs: { [tab.id]: tab, [peerTab.id]: peerTab }, layouts: { [workspace.id]: createWorkspaceLayout(ref.groupId, [tab.id, peerTab.id]) }, activeWorkspaceId: workspace.id, mainSurface: 'agents', focusView: 'list', collaborationMapTarget: null, agentNames: { [session.id]: 'Graph task', [peer.id]: 'Peer task', [isolated.id]: 'Isolated task' },
    timelines: {}, agentComposerDrafts: { [session.id]: 'Original graph draft' }, agentFocus: { execution: { sessionId: session.id, history: [], reference: ref }, pmo: { sessionId: null } } })
  open.mockReset().mockImplementation((id: string, reference: typeof ref) => useAppStore.getState().focusExecutionSession(id, reference))
  vi.spyOn(api.sessions, 'messageEvents').mockImplementation(async (reference, options): Promise<AgentMuxRpcResult<'message.events'>> => ({ ...reference, participantSessionId: reference.agentSessionId, afterSequence: options?.afterSequence ?? 0,
    latest: options?.latest ?? false, beforeSequence: options?.beforeSequence ?? null, throughSequence: 7, incarnation: 'graph-journal', messageId: options?.messageId ?? null, broadcastOperationId: null,
    events: reference.agentSessionId === isolated.id ? [] : [{ sequence: 7, kind: 'message', at: fixtureEpoch(1), messages: [envelope] }], nextAfterSequence: null, nextBeforeSequence: null }))
  vi.spyOn(api.sessions, 'spawns').mockImplementation(async (reference, options) => ({ ...reference, participantSessionId: reference.agentSessionId, direction: options.direction, creatorRuntimeId: null, records: [], nextCursor: null, coverage: { scope: 'selected-owner', history: 'recorded-creations' } }))
  vi.spyOn(api.sessions, 'onEvent').mockReturnValue(() => {})
  vi.spyOn(api.sessions, 'readMessage').mockRejectedValue(Error('Deliberate original body unavailable'))
  vi.spyOn(api.sessions, 'dispatch').mockRejectedValue(Error('No body demand'))
})
it('locates the exact Focus Agent in the shared map and keeps the complete world and original draft', async () => {
  await dom.render(createElement(Fixture))
  const before = useAppStore.getState(), workface = document.querySelector('.global-focus-layout')
  expect(vi.mocked(api.sessions.messageEvents).mock.calls.every(([subject]) => subject.agentSessionId === session.id)).toBe(true)
  await click('Locate Agent in map')
  await settleCollaborationCanvas(() => {
    expect(document.querySelector('[aria-label="Map sources"]')?.getAttribute('title')).toContain('Connections: 1 loaded')
    expect(graph()?.querySelector('.focus-context[data-session-id="graph-peer"]')).not.toBeNull()
    expect(graph()?.querySelector('.focus-context[data-session-id="graph-isolated"]')).not.toBeNull()
  })
  expect(useAppStore.getState()).toMatchObject({ mainSurface: 'agents', focusView: 'map', collaborationMapTarget: { kind: 'focus', subject: { hostId: session.control.hostId, agentSessionId: session.control.agentSessionId } } })
  expect(api.sessions.messageEvents).toHaveBeenCalledWith({ hostId: session.control.hostId, agentSessionId: session.control.agentSessionId }, { latest: true, limit: 50 })
  expect(document.querySelector('[aria-label="Map sources"]')?.getAttribute('title')).toContain('3 Agents')
  await settleCollaborationCanvas(() => expect(graph().querySelector('.focus-context[data-session-id="graph-agent"]')).not.toBeNull())
  expect(graph().querySelector('.focus-context[data-session-id="graph-peer"]')).not.toBeNull()
  expect(api.sessions.readMessage).not.toHaveBeenCalled(); expect(api.sessions.dispatch).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentFocus).toBe(before.agentFocus)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(document.querySelector('.global-focus-layout')).toBe(workface)
  const transform = graph().querySelector<HTMLElement>('.react-flow__viewport')!.style.transform
  expect(displayedTab()).toBe(ref.tabId)
  await act(async () => mapCard(peer.id)!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith(peer.id, peerRef)
  expect(displayedTab()).toBe(peerRef.tabId)
  expect(useAppStore.getState()).toMatchObject({ focusView: 'map', agentFocus: { execution: { sessionId: peer.id, reference: peerRef } },
    workbenchSpaceSelection: { tabId: peerRef.tabId, regionId: peerRef.regionId } })
  expect(reading().querySelector('.focus-map-reading__bar')?.textContent).toContain('Peer task')
  expect(reading().querySelector('h3')?.textContent).toBe('Peer task')
  expect(reading().querySelector('.collaboration-relation')?.textContent).toContain('Incoming')
  expect(graph().querySelector<HTMLElement>('.react-flow__viewport')!.style.transform).toBe(transform)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(graph().hidden).toBe(false)
  open.mockClear()
  await act(async () => readingButton('Open workface')!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith(peer.id, peerRef)
  expect(graph().hidden).toBe(true)
  expect(useAppStore.getState()).toMatchObject({ focusView: 'list', mainSurface: 'agents' })
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Original graph draft')
})

async function restoredPeer(kind: 'agent' | 'terminal') {
  const alias = { ...peer, id: 'restored-peer' }
  const tab = createWorkbenchTab(peerRef.tabId, { kind, phase: 'attached', regionId: peerRef.regionId, workspaceId: workspace.id, sessionId: alias.id })
  useAppStore.setState(state => ({ sessions: [session, alias], tabs: { ...state.tabs, [tab.id]: tab }, agentNames: { ...state.agentNames, [alias.id]: 'Restored peer' } }))
  executionBindings.clear()
  const original = desktopSpatialGraph(useAppStore.getState(), [])
  vi.spyOn(api.spatial, 'read').mockResolvedValue({ schemaVersion: 1, revision: 1, graph: original })
  await initializeSpatialControlFixture()
  return alias
}

it.each(['agent', 'terminal'] as const)('selects the original %s occurrence by presentation alias and verified control', async kind => {
  const alias = await restoredPeer(kind)
  await dom.render(createElement(Fixture))
  await click('Locate Agent in map')
  await settleCollaborationCanvas(() => expect(mapCard(alias.id)).toBeTruthy())
  const drafts = useAppStore.getState().agentComposerDrafts
  await act(async () => mapCard(alias.id)!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith(alias.id, peerRef)
  expect(displayedTab()).toBe(peerRef.tabId)
  expect(useAppStore.getState()).toMatchObject({ focusView: 'map', agentFocus: { execution: { sessionId: alias.id, reference: peerRef } },
    workbenchSpaceSelection: { tabId: peerRef.tabId, regionId: peerRef.regionId } })
  await act(async () => useAppStore.getState().locateSpaceInCollaborationMap())
  expect(useAppStore.getState().collaborationMapTarget).toMatchObject({ kind: 'focus', subject: { hostId: alias.hostId, agentSessionId: peer.control.agentSessionId } })
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
})

it('keeps the current workface when a Terminal belongs to a different Run', async () => {
  const alias = await restoredPeer('terminal')
  const replacement = { ...alias, control: { ...alias.control, run: { runId: 'replacement-run' } } }
  useAppStore.setState({ sessions: [session, replacement] })
  await dom.render(createElement(Fixture))
  await click('Locate Agent in map')
  await settleCollaborationCanvas(() => expect(mapCard(alias.id)).toBeTruthy())
  await act(async () => mapCard(alias.id)!.click())
  expect(open).not.toHaveBeenCalled()
  expect(displayedTab()).toBe(ref.tabId)
  expect(reading().querySelector('[aria-label="Original workface locations"]')).toBeTruthy()
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(session.id)
})

it('selects a compact mark before its card exists and reads only that Agent without clearing the filter', async () => {
  const levels = focusMapPreset(2).map(level => ({ ...level, form: 'point' as const, information: 'identity' as const }))
  const others = Array.from({ length: 60 }, (_, index) => activeSession('unrelated-' + index))
  useAppStore.setState({ sessions: [session, peer, ...others],
    config: { ...composerConfig, focus: { recentActivityHours: 48, mapMotion: 'off', map: { boundary: 'bezier', levels } } } })
  await dom.render(createElement(Fixture))
  const search = document.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'task')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('Map')
  const point = () => graph()?.querySelector<HTMLButtonElement>('button[aria-label^="Peer task · Active · "]')
  await settleCollaborationCanvas(() => expect(point()).toBeTruthy())
  expect(point()!.hasAttribute('data-session-id')).toBe(false)
  expect(mapCard(peer.id)).toBeNull()
  const before = useAppStore.getState().agentComposerDrafts
  const reads = vi.mocked(api.sessions.messageEvents)
  reads.mockClear()
  await act(async () => point()!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith(peer.id, peerRef)
  expect(displayedTab()).toBe(peerRef.tabId)
  expect(search.value).toBe('task')
  expect(reading().querySelector('h3')?.textContent).toBe('Peer task')
  expect(reads.mock.calls.map(([subject]) => subject.agentSessionId)).toEqual([peer.id])
  expect(api.sessions.readMessage).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts).toBe(before)
  expect(useAppStore.getState().focusView).toBe('map')
})

it('keeps expanded activation, hover and locate in the map without replaying them on restore', async () => {
  useAppStore.setState({ config: { ...composerConfig, focus: { recentActivityHours: 48, mapMotion: 'off' } } })
  await dom.render(createElement(Fixture))
  await click('Locate Agent in map')
  await settleCollaborationCanvas(() => expect(mapCard(peer.id)).toBeTruthy())
  const before = useAppStore.getState()
  await dom.hover('.collaboration-map .focus-context[data-session-id="graph-peer"]')
  expect(open).not.toHaveBeenCalled()
  await click('Expand map')
  await act(async () => mapCard(peer.id)!.click())
  expect(reading().querySelector('h3')?.textContent).toBe('Peer task')
  await click('Restore Focus workspace')
  await act(async () => readingButton('Locate')!.click())
  await settleCollaborationCanvas(() => expect(mapCard(peer.id)).toBeTruthy())
  expect(open).not.toHaveBeenCalled()
  expect(displayedTab()).toBe(ref.tabId)
  expect(useAppStore.getState().agentFocus).toBe(before.agentFocus)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  await act(async () => mapCard(peer.id)!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith(peer.id, peerRef)
})

it('rechecks each workface choice without redirecting a stale click or leaving the map', async () => {
  const other = { ...peerRef, tabId: 'another-tab', regionId: 'another-region' }
  const tab = createWorkbenchTab(other.tabId, { regionId: other.regionId, kind: 'agent', phase: 'attached', workspaceId: workspace.id, sessionId: peer.id })
  const binding = JSON.stringify([other.tabId, other.regionId])
  executionBindings.set(binding, { hostId: peer.control.hostId })
  useAppStore.setState(state => ({ tabs: { ...state.tabs, [tab.id]: tab },
    layouts: { [workspace.id]: createWorkspaceLayout(ref.groupId, [ref.tabId, peerRef.tabId, tab.id]) } }))
  await dom.render(createElement(Fixture))
  await click('Locate Agent in map')
  await settleCollaborationCanvas(() => expect(mapCard(peer.id)).toBeTruthy())
  await act(async () => mapCard(peer.id)!.click())
  expect(displayedTab()).toBe(ref.tabId)
  expect(open).not.toHaveBeenCalled()
  expect(reading().querySelector('[aria-label="Original workface locations"]')?.textContent).toContain('Choose a workface')
  expect(readingButton(peerRef.regionId)).toBeTruthy()
  executionBindings.set(binding, { hostId: 'different-host' })
  await act(async () => readingButton(other.regionId)!.click())
  expect(readingButton(other.regionId)).toBeUndefined()
  expect(open).not.toHaveBeenCalled()
  await act(async () => readingButton(peerRef.regionId)!.click())
  expect(open).toHaveBeenCalledExactlyOnceWith(peer.id, peerRef)
  expect(displayedTab()).toBe(peerRef.tabId)
  expect(reading().querySelector('[aria-label="Original workface locations"]')).toBeNull()
  expect(useAppStore.getState().focusView).toBe('map')
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Original graph draft')
})

async function inspectTaskFilters() {
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[aria-label="Focus filters"]')!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }))
  })
}

it('keeps live Focus facet counts when the task search moves into Map', async () => {
  await dom.render(createElement(Fixture))
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Search contexts"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Graph task')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const counts = () => ['[data-focus-state="working"]', '[data-focus-type="project"]', '[data-focus-project]:not([data-focus-project="all"])'].map(selector =>
    document.querySelector(`${selector} .focus-filter-menu__count`)?.textContent)
  await inspectTaskFilters()
  expect(counts()).toEqual(['1', '1', '1'])
  await act(async () => {
    document.querySelector('.focus-filter-menu')!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }))
  })
  await click('Map')
  await inspectTaskFilters()
  expect(counts()).toEqual(['1', '1', '1'])
})

it('expires the Map interaction filter after its inclusive boundary without another edit', async () => {
  await dom.render(createElement(Fixture))
  await click('Map')
  await settleCollaborationCanvas(() => { expect(graph()).toBeTruthy() })
  await inspectTaskFilters()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    const visit = { sessionId: peer.id, focusedAt: Date.now() - 15 * 60_000 + 10,
      identity: { kind: 'agent' as const, hostId: peer.control.hostId, providerId: peer.providerId, workspacePath: peer.workspacePath, name: 'Peer task' } }
    await act(async () => useAppStore.setState(({ agentFocus }) => ({
      agentFocus: { ...agentFocus, execution: { ...agentFocus.execution, history: [visit] } },
    })))
    const slider = document.querySelector<HTMLInputElement>('.focus-interaction-filter input[type="range"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '0')
      slider.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const count = () => document.querySelector('[data-focus-state="working"] .focus-filter-menu__count')?.textContent
    expect(slider.getAttribute('aria-valuetext')).toContain('15')
    await act(async () => { vi.advanceTimersByTime(10) })
    expect(count()).toBe('1')
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(count()).toBe('0')
  } finally { vi.useRealTimers() }
})

it('switches Cards, List and Map in one addressing control and restores the same workface', async () => {
  await dom.render(createElement(Fixture))
  const group = document.querySelector('[aria-label="Focus view"]')!
  expect([...group.querySelectorAll('button')].map(item => item.getAttribute('aria-label'))).toEqual(['List', 'Cards', 'Map'])
  const workspace = document.querySelector<HTMLElement>('.global-session-workspace')!
  expect(workspace.hidden).toBe(false)
  const state = useAppStore.getState()
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Search contexts"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Graph task')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('List')
  expect(group.querySelector('[aria-label="List"]')?.getAttribute('aria-pressed')).toBe('true')
  await click('Map')
  await settleCollaborationCanvas(() => {
    expect(graph()?.dataset.desktopFocusView).toBe('map')
    expect(graph().hidden).toBe(false)
  })
  expect(document.querySelector('.global-session-workspace')).toBe(workspace)
  const divider = document.querySelector<HTMLElement>('[aria-label="Resize Focus workspace"]')!
  expect(workspace.hidden).toBe(false)
  expect(divider.hidden).toBe(false)
  await click('Expand map')
  expect(workspace.hidden).toBe(true)
  expect(divider.hidden).toBe(true)
  await click('Restore Focus workspace')
  expect(workspace.hidden).toBe(false)
  expect(document.querySelector('.global-session-workspace')).toBe(workspace)
  expect(graph().querySelector('input[aria-label="Find Agent in map"]')).toBeNull()
  expect(search.value).toBe('Graph task')
  await click('Cards')
  expect(graph().hidden).toBe(true)
  expect(workspace.hidden).toBe(false)
  expect(search.value).toBe('Graph task')
  expect(useAppStore.getState().agentFocus).toBe(state.agentFocus)
  expect(useAppStore.getState().agentComposerDrafts).toBe(state.agentComposerDrafts)
  expect(open).not.toHaveBeenCalled()
})

function forkSource(child: typeof session, parent: typeof session) {
  return {
    hostId: child.control.hostId, agentSessionId: child.control.agentSessionId, state: 'active',
    history: { providerId: child.providerId, executorId: child.executorId, workspacePath: child.workspacePath, createdAt: child.createdAt,
      creation: { createOperationId: `${child.id}-fork`, initialPrompt: 'not-requested' },
      forkedFrom: { agentSessionId: parent.control.agentSessionId, expectedRun: parent.control.run,
        expectedNativeHandle: { kind: 'provider', providerId: parent.providerId, sessionId: `${parent.id}-native` } } }
  } as const
}

it('keeps Focus List names and status in a foldable creation tree without level labels', async () => {
  const independent = activeSession('graph-independent')
  useAppStore.setState(state => ({ sessions: [...state.sessions, independent], agentNames: {
    ...state.agentNames, [independent.id]: 'Independent task'
  } }))
  vi.mocked(api.sessions.historySources).mockResolvedValue({ warnings: [], sources: [forkSource(peer, session), forkSource(isolated, peer)] })
  await dom.render(createElement(Fixture))
  await click('List')

  const row = (id: string) => document.querySelector<HTMLButtonElement>(`.focus-context--list[data-session-id="${id}"]`)
  const slot = (id: string) => row(id)?.closest('[data-focus-presentation-session]')
  function expectTask(id: string, name: string, depth?: string) {
    const task = row(id)
    expect(task).toBeTruthy()
    expect(task?.querySelector('.focus-task-list__title')?.textContent).toBe(name)
    expect(task?.querySelector('.focus-task-list__line')?.textContent).not.toMatch(/L\d+/)
    expect(task?.querySelector('.focus-task-list__mark [data-focus-state-icon="working"]')).not.toBeNull()
    expect(slot(id)?.getAttribute('data-focus-creation-depth')).toBe(depth ?? null)
  }

  await settleCollaborationCanvas(() => expect(row(isolated.id)?.getAttribute('aria-description') ?? '').toContain('Forked from Peer task'))
  expectTask(session.id, 'Graph task')
  expectTask(peer.id, 'Peer task', '1')
  expectTask(isolated.id, 'Isolated task', '2')
  expectTask(independent.id, 'Independent task')
  expect(slot(peer.id)?.querySelector('.focus-creation-path')?.getAttribute('aria-label')).toBe('Direct derivation')
  expect(slot(session.id)?.nextElementSibling).toBe(slot(peer.id))
  expect(slot(peer.id)?.nextElementSibling).toBe(slot(isolated.id))

  await click('Collapse child tasks of Graph task')
  expectTask(session.id, 'Graph task')
  expectTask(independent.id, 'Independent task')
  expect(row(peer.id)).toBeNull()
  expect(row(isolated.id)).toBeNull()
  await click('Expand child tasks of Graph task')
  expectTask(peer.id, 'Peer task', '1')
  expectTask(isolated.id, 'Isolated task', '2')

  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.filter(item => item.id !== session.id) })))
  expect(row(session.id)).toBeNull()
  expectTask(peer.id, 'Peer task')
  expectTask(isolated.id, 'Isolated task', '1')
  expectTask(independent.id, 'Independent task')
  await click('Collapse child tasks of Peer task')
  expect(row(isolated.id)).toBeNull()
  expectTask(peer.id, 'Peer task')
  await click('Expand child tasks of Peer task')
  expectTask(isolated.id, 'Isolated task', '1')
})

it.each(['parent state', 'child state', 'parent removal'] as const)('keeps an active child rename in its displayed List group across a %s change', async changed => {
  const idle = { ...session, status: { state: 'done', source: 'native-hook', observedAt: Date.now() } } as const
  if (changed !== 'parent state') useAppStore.setState({ sessions: [idle, peer, isolated] })
  vi.mocked(api.sessions.historySources).mockResolvedValue({ warnings: [], sources: [forkSource(peer, session), forkSource(isolated, session)] })
  await dom.render(createElement(Fixture))
  await click('List')
  const row = (id: string) => document.querySelector<HTMLElement>(`.focus-context[data-session-id="${id}"]`)!
  const group = (id: string) => row(id).closest<HTMLElement>('.global-agents-group')!
  const editor = () => row(peer.id).querySelector<HTMLInputElement>('input')
  await settleCollaborationCanvas(() => expect(row(peer.id).closest('[data-focus-creation-depth]')?.getAttribute('data-focus-creation-depth')).toBe('1'))
  const original = group(peer.id)
  expect(original.dataset.bucket).toBe(changed === 'parent state' ? 'working' : 'idle')
  await act(async () => { row(peer.id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })) })
  const rename = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(button => button.textContent?.trim() === 'Rename Agent')
  await settleCollaborationCanvas(() => expect(rename()).toBeTruthy())
  await act(async () => rename()!.click())
  const input = editor()!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Draft for peer')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.focus()
    input.setSelectionRange(2, 9)
  })
  const failed = { ...peer, status: { state: 'error', source: 'native-hook', observedAt: Date.now() } } as const
  await act(async () => useAppStore.setState({ sessions: changed === 'parent removal' ? [peer, isolated] : [idle, changed === 'child state' ? failed : peer, isolated] }))
  expect(editor()).toBe(input)
  expect(group(peer.id)).toBe(original)
  expect(document.activeElement).toBe(input)
  expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(['Draft for peer', 2, 9])
  if (changed === 'parent removal') expect(group(isolated.id).dataset.bucket).toBe('working')
  else {
    expect(group(session.id).dataset.bucket).toBe('idle')
    expect(group(isolated.id)).toBe(group(session.id))
  }
  expect(row(peer.id).dataset.bucket).toBe(changed === 'child state' ? 'attention' : 'working')
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  await act(async () => row(isolated.id).focus())
  const expected = changed === 'child state' ? 'attention' : changed === 'parent removal' ? 'working' : 'idle'
  await settleCollaborationCanvas(() => expect(group(peer.id).dataset.bucket).toBe(expected))
  expect(editor()).toBeNull()
})

it('shows the shared Fork parent as a Map derivation edge', async () => {
  vi.mocked(api.sessions.historySources).mockResolvedValue({ warnings: [], sources: [forkSource(peer, session)] })
  await dom.render(createElement(Fixture))
  await settleCollaborationCanvas(() => expect(document.querySelector('[data-session-id="graph-peer"]')?.getAttribute('aria-description')).toContain('Forked from Graph task'))
  await click('List')
  await click('Map')
  await settleCollaborationCanvas(() => {
    expect(document.querySelector('[aria-label="Map sources"]')?.getAttribute('title')).toContain('Connections: 2 loaded')
    expect(graph()?.querySelector<HTMLButtonElement>('.focus-context[data-session-id="graph-peer"]')).not.toBeNull()
  })
  await act(async () => graph().querySelector<HTMLButtonElement>('.focus-context[data-session-id="graph-peer"]')!.click())
  expect(reading().querySelector('.collaboration-relation[data-kind="derivation"]')?.getAttribute('aria-label')).toBe('Graph task → Peer task · Derivation')
})
it('offers explicit source reading, keeps failure local and leaves healthy relations visible', async () => {
  await dom.render(createElement(Fixture)); await click('Locate Agent in map')
  await act(async () => vi.waitFor(() => expect(reading().querySelector('.collaboration-relation')).not.toBeNull()))
  await act(async () => reading().querySelector<HTMLButtonElement>('.collaboration-relation')!.click())
  expect(reading().textContent).toContain('graph-message'); expect(api.sessions.readMessage).not.toHaveBeenCalled()
  await act(async () => [...reading().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Read original message')!.click())
  await act(async () => vi.waitFor(() => expect(reading().textContent).toContain('Deliberate original body unavailable')))
  expect(api.sessions.readMessage).toHaveBeenCalledExactlyOnceWith({ hostId: session.control.hostId, agentSessionId: session.control.agentSessionId }, 'graph-message')
  await settleCollaborationCanvas(() => expect(graph().querySelector('.focus-context[data-session-id="graph-agent"]')).not.toBeNull())
  await act(async () => useAppStore.getState().setFocusView('list'))
  expect(graph().hidden).toBe(true)
  const count = vi.mocked(api.sessions.messageEvents).mock.calls.length
  await act(async () => useAppStore.setState({ agentNames: { unrelated: 'Other work' } }))
  expect(api.sessions.messageEvents).toHaveBeenCalledTimes(count)
})

it('relation controls filter the actual canvas and inspector without changing input or Session state', async () => {
  await dom.render(createElement(Fixture)); await click('Locate Agent in map')
  const sourceButton = () => document.querySelector('[aria-label="Map sources"]')!
  const inspector = () => reading().querySelector<HTMLElement>('[aria-label="Agent relations"]')!
  const relationButton = () => inspector().querySelector('.collaboration-relation[data-kind="communication"]')
  const canvasEdges = () => graph().querySelectorAll('.collaboration-connections .collaboration-edge-group--communication')
  await settleCollaborationCanvas(() => {
    expect(sourceButton().getAttribute('title')).toContain('Connections: 1 loaded')
    expect(relationButton()).not.toBeNull()
    expect(canvasEdges()).not.toHaveLength(0)
    // Establish the complete initial viewport before counting reads caused by filtering.
    const observed = new Set(vi.mocked(api.sessions.messageEvents).mock.calls.map(([subject]) => subject.agentSessionId))
    expect(observed).toEqual(new Set([session.id, peer.id, isolated.id]))
  })
  const original = useAppStore.getState().agentComposerDrafts
  const reads = vi.mocked(api.sessions.messageEvents).mock.calls.length
  const heading = reading().querySelector('.collaboration-inspector__heading h3')
  const viewport = graph().querySelector<HTMLElement>('.react-flow__viewport')!
  const transform = viewport.style.transform
  await act(async () => document.querySelector('.focus-toolbar [aria-label="Filter map relations"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  expect(document.querySelector('.collaboration-filter-menu [data-kind="path"]')).toBeNull()
  expect(reading().querySelector('[aria-label="Relation legend"]')?.textContent).not.toContain('Relation path')
  const toggle = document.querySelector<HTMLElement>('.collaboration-filter-menu [data-kind="communication"]')!
  await act(async () => toggle.click())
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  await settleCollaborationCanvas(() => expect(canvasEdges()).toHaveLength(0))
  expect(sourceButton().getAttribute('title')).toContain('Connections: 1 loaded · 0 visible')
  expect(inspector().textContent).toContain('1 loaded · 0 visible')
  expect(inspector().textContent).not.toContain('No recorded relations')
  expect(relationButton()).toBeNull()
  await click('Map sources')
  expect(reading().querySelector('.collaboration-inspector')?.textContent).toContain('Connections: 1 loaded · 0 visible')
  const back = [...reading().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Back to selection')!
  await act(async () => back.click())
  const clear = [...inspector().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Clear relation filters')!
  await act(async () => clear.click())
  await settleCollaborationCanvas(() => expect(canvasEdges()).not.toHaveLength(0))
  expect(relationButton()).not.toBeNull()
  expect(reading().querySelector('.collaboration-inspector__heading h3')).toBe(heading)
  expect(viewport.style.transform).toBe(transform)
  expect(vi.mocked(api.sessions.messageEvents).mock.calls).toHaveLength(reads)
  expect(useAppStore.getState().agentComposerDrafts).toBe(original); expect(open).not.toHaveBeenCalled()
})

it('keeps an unconfirmed workface readable without navigating a same-SID location at another Host', async () => {
  executionBindings.set(JSON.stringify(['graph-peer-tab', 'graph-peer-region']), { hostId: 'other-host' })
  await dom.render(createElement(Fixture)); await click('Locate Agent in map')
  await settleCollaborationCanvas(() => expect(graph()?.querySelector('.focus-context[data-session-id="graph-peer"]')).not.toBeNull())
  await act(async () => graph().querySelector<HTMLButtonElement>('.focus-context[data-session-id="graph-peer"]')!.click())
  expect(open).not.toHaveBeenCalled()
  expect(displayedTab()).toBe(ref.tabId)
  expect(reading().querySelector('h3')?.textContent).toBe('Peer task')
  expect(reading().textContent).toContain('Original workface location is unconfirmed')
  expect(readingButton('Refresh locations')).toBeTruthy()
  await act(async () => [...reading().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.startsWith('Open workface'))!.click())
  expect(open).not.toHaveBeenCalled(); expect(reading().textContent).toContain('Original workface location is unconfirmed')
  expect(graph().querySelector('.focus-context[data-session-id="graph-peer"]')).not.toBeNull()
})

it('opens Map without a selected Agent and returns to the same map through Focus view controls', async () => {
  useAppStore.setState({ agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } })
  await dom.render(createElement(Fixture))
  const viewButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.focus-view-switch button')].find(button => button.getAttribute('aria-label') === label && !button.closest('[hidden]'))!
  expect(viewButton('Map')).toBeTruthy()
  await act(async () => viewButton('Map').click())
  await settleCollaborationCanvas(() => expect(graph().querySelector('.collaboration-agent')).not.toBeNull())
  const map = graph(), target = useAppStore.getState().collaborationMapTarget
  const draft = useAppStore.getState().agentComposerDrafts
  await act(async () => viewButton('List').click())
  expect(map.hidden).toBe(true)
  const reads = vi.mocked(api.sessions.messageEvents).mock.calls.length
  await act(async () => useAppStore.setState({ agentNames: { ...useAppStore.getState().agentNames, unrelated: 'Other task' } }))
  expect(api.sessions.messageEvents).toHaveBeenCalledTimes(reads)
  await act(async () => viewButton('Map').click())
  expect(graph()).toBe(map); expect(map.hidden).toBe(false)
  expect(useAppStore.getState().collaborationMapTarget).toBe(target)
  expect(useAppStore.getState().agentComposerDrafts).toBe(draft)
  expect(api.sessions.readMessage).not.toHaveBeenCalled(); expect(open).not.toHaveBeenCalled()
})

it('uses keyboard search to explicitly locate an Agent and discloses sources without losing the selection', async () => {
  await dom.render(createElement(Fixture)); await click('Locate Agent in map')
  await settleCollaborationCanvas(() => expect(graph().querySelector('.collaboration-agent')).not.toBeNull())
  const input = document.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
  const inspector = reading().querySelector<HTMLElement>('.collaboration-inspector')!
  expect(document.querySelector('.global-focus-layout')?.nextElementSibling).toBe(reading())
  expect(reading().querySelector('[aria-label="Map legend"]')).not.toBeNull()
  expect(graph().querySelector('[aria-label="Map legend"]')).toBeNull()
  expect(document.querySelector<HTMLElement>('.focus-addressing-history')?.hidden).toBe(true)
  await click('Collapse map details')
  expect(inspector.hidden).toBe(true)
  await click('Expand map details')
  expect(inspector.hidden).toBe(false)
  expect(reading().querySelector('.collaboration-inspector')).toBe(inspector)
  await click('Close map details')
  const query = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const key = async (value: string) => act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true })))
  const choices = () => document.querySelector<HTMLElement>('[role="listbox"][aria-label="Matching Agents"]')
  const options = () => [...choices()!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  const highlighted = () => {
    const selected = options().filter(option => option.getAttribute('aria-selected') === 'true')
    expect(selected).toHaveLength(1)
    expect(input.getAttribute('aria-activedescendant')).toBe(selected[0]!.id)
    return selected[0]!
  }
  await act(async () => input.focus())
  await query('task')
  expect(input.getAttribute('aria-expanded')).toBe('true')
  expect(choices()?.id).toBe(input.getAttribute('aria-controls'))
  const candidates = options()
  expect(candidates).toHaveLength(3)
  const target = candidates.find(option => option.textContent?.includes('Peer task'))!
  expect(target.textContent).toContain(peer.control.hostId + ' · ' + peer.control.agentSessionId)
  const viewport = graph().querySelector<HTMLElement>('.react-flow__viewport')!
  const transform = viewport.style.transform
  const reads = vi.mocked(api.sessions.messageEvents).mock.calls.length
  const spawns = vi.mocked(api.sessions.spawns).mock.calls.length
  await key('ArrowDown')
  expect(highlighted()).toBe(candidates[0])
  await key('ArrowUp')
  expect(highlighted()).toBe(candidates.at(-1))
  await key('Escape')
  expect(choices()).toBeNull()
  expect(input.getAttribute('aria-expanded')).toBe('false')
  expect(input.hasAttribute('aria-activedescendant')).toBe(false)
  expect(input.value).toBe('task')
  expect(document.activeElement).toBe(input)
  for (let index = 0; index <= candidates.indexOf(target); index++) await key('ArrowDown')
  expect(highlighted().textContent).toBe(target.textContent)
  expect(inspector.hidden).toBe(true)
  expect(viewport.style.transform).toBe(transform)
  expect(api.sessions.messageEvents).toHaveBeenCalledTimes(reads)
  expect(api.sessions.spawns).toHaveBeenCalledTimes(spawns)
  await key('Enter')
  expect(choices()).toBeNull()
  await settleCollaborationCanvas(() => {
    expect(inspector.hidden).toBe(false)
    expect(inspector.querySelector('h3')?.textContent).toBe('Peer task')
  })
  expect(input.value).toBe('task')
  const relation = reading().querySelector<HTMLButtonElement>('.collaboration-relation')!
  expect(relation.textContent).toContain('Graph task'); expect(relation.textContent).toContain('Incoming')
  expect(relation.textContent).not.toContain('Peer task')
  await click('Map sources')
  expect(reading().querySelector('.collaboration-inspector h3')!.textContent).toBe('Sources')
  expect(reading().querySelector('.collaboration-sources')).not.toBeNull()
  await click('Map sources')
  expect(reading().querySelector('.collaboration-inspector h3')!.textContent).toBe('Peer task')
  await key('ArrowDown')
  const isolatedOption = options().find(option => option.textContent?.includes('Isolated task'))!
  await act(async () => isolatedOption.click())
  await settleCollaborationCanvas(() => expect(inspector.querySelector('h3')?.textContent).toBe('Isolated task'))
  expect(choices()).toBeNull()
  expect(input.value).toBe('task')
  await query('Peer')
  await key('Enter')
  await settleCollaborationCanvas(() => expect(inspector.querySelector('h3')?.textContent).toBe('Peer task'))
  expect(input.value).toBe('Peer')
  await key('Escape'); expect(input.value).toBe('')
  expect(api.sessions.readMessage).not.toHaveBeenCalled(); expect(api.sessions.dispatch).not.toHaveBeenCalled(); expect(open).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Original graph draft')
})

it.each(['keyboard', 'pointer', 'sole match'] as const)('does not locate a replacement or search history after the Map highlight disappears (%s)', async mode => {
  const history = vi.spyOn(api.search, 'query').mockResolvedValue({
    mode: 'history', query: 'needle', scope: {}, hits: [], nextCursor: null, budgetBytes: 1024,
    coverage: { complete: true, examined: 0, totalSources: 0, completedSources: 0, remainingSources: 0, unavailableCount: 0, unavailable: [] }
  })
  const names = { [session.id]: 'Graph task', [peer.id]: 'Needle peer', [isolated.id]: mode === 'sole match' ? 'Spare' : 'Needle spare' }
  useAppStore.setState({ agentNames: names })
  await dom.render(createElement(Fixture))
  await click('Locate Agent in map')
  await settleCollaborationCanvas(() => expect(reading().querySelector('h3')?.textContent).toBe(names[session.id]))
  const input = document.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
  const active = () => document.getElementById(input.getAttribute('aria-activedescendant') ?? '')
  const press = (key: string, options?: KeyboardEventInit) => act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }))
  })
  const query = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const option = () => document.querySelector('[aria-label="Matching Agents"] [role="option"]')
  await act(async () => input.focus())
  await query('needle')
  if (mode === 'keyboard') await press('ArrowDown')
  if (mode === 'pointer') await act(async () => option()!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true })))
  expect(active()?.textContent).toContain('Needle')
  const renamed = { [session.id]: mode === 'pointer' ? 'Graph task' : 'Needle graph', [peer.id]: 'Peer', [isolated.id]: 'Spare' }
  await act(async () => useAppStore.setState({ agentNames: renamed }))
  if (mode === 'pointer') expect(option()).toBeNull()
  else expect(option()?.textContent).toContain('Needle graph')
  expect(input.hasAttribute('aria-activedescendant')).toBe(false)
  await press('Enter')
  expect(history).not.toHaveBeenCalled()
  expect(input.getAttribute('aria-expanded')).toBe('true')
  expect(document.activeElement).toBe(input)
  await act(async () => useAppStore.setState({ agentNames: names }))
  await press('Enter')
  expect(history).not.toHaveBeenCalled()
  expect(input.getAttribute('aria-expanded')).toBe('true')
  expect(reading().querySelector('h3')?.textContent).toBe(names[session.id])
  expect(open).not.toHaveBeenCalled()
  if (mode === 'keyboard') {
    await press('ArrowDown')
    const chosen = active()!.querySelector('span')!.textContent
    await press('Enter')
    await settleCollaborationCanvas(() => expect(reading().querySelector('h3')?.textContent).toBe(chosen))
    expect(history).not.toHaveBeenCalled()
  } else if (mode === 'sole match') {
    await press('Enter', { metaKey: true })
    expect(history).toHaveBeenCalledTimes(1)
    expect(history.mock.calls[0]![0]).toMatchObject({ mode: 'history', query: 'needle' })
  } else {
    await query('graph-')
    expect(active()).toBeNull()
    await press('Enter')
    expect(history).toHaveBeenCalledTimes(1)
    expect(history.mock.calls[0]![0]).toMatchObject({ mode: 'history', query: 'graph-' })
  }
})

it('keeps a bounded candidate window and reaches the last Map match without opening a reader', async () => {
  const levels = focusMapPreset(2).map(level => ({ ...level, form: 'point' as const, information: 'identity' as const }))
  const agents = Array.from({ length: 80 }, (_, index) => activeSession('candidate-' + index))
  useAppStore.setState(state => ({ sessions: [...state.sessions, ...agents],
    agentNames: { ...state.agentNames, ...Object.fromEntries(agents.map(agent => [agent.id, agent.id])) },
    config: { ...composerConfig, focus: { recentActivityHours: 48, mapMotion: 'off', map: { boundary: 'bezier', levels } } } }))
  await dom.render(createElement(Fixture))
  await click('Map')
  const input = document.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'candidate-')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await settleCollaborationCanvas(() => expect(graph()?.querySelector('.collaboration-agent')).toBeTruthy())
  const options = () => [...document.querySelectorAll('[aria-label="Matching Agents"] [role="option"]')]
  // The canvas geometry fixture assigns its full 900px height to the popup too.
  const maximumRows = Math.ceil(900 / 48) + 3 + 1 // viewport, overscan and one pinned cursor
  expect(options().length).toBeGreaterThan(0)
  expect(options().length).toBeLessThanOrEqual(maximumRows)
  expect(options().some(item => item.getAttribute('aria-posinset') === '80')).toBe(false)
  const reads = vi.mocked(api.sessions.messageEvents).mock.calls.length
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })))
  const active = document.getElementById(input.getAttribute('aria-activedescendant')!)
  expect(active?.getAttribute('aria-selected')).toBe('true')
  expect(active?.getAttribute('aria-posinset')).toBe('80')
  expect(active?.getAttribute('aria-setsize')).toBe('80')
  expect(options().length).toBeLessThanOrEqual(maximumRows)
  expect(api.sessions.messageEvents).toHaveBeenCalledTimes(reads)
  expect(api.sessions.readMessage).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  await act(async () => input.blur())
  expect(options()).toHaveLength(0)
  expect(input.value).toBe('candidate-')
})

it('bridges the filtered creation path across Cards, List and Map without promoting an indirect child', async () => {
  useAppStore.setState(state => ({ agentNames: { ...state.agentNames,
    [session.id]: 'Signal origin', [peer.id]: 'Middle task', [isolated.id]: 'Signal review' } }))
  vi.mocked(api.sessions.historySources).mockResolvedValue({ warnings: [], sources: [forkSource(peer, session), forkSource(isolated, peer)] })
  await dom.render(createElement(Fixture))
  const slot = (id: string) => document.querySelector<HTMLElement>(`[data-focus-presentation-session="${id}"]`)
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Search contexts"]')!
  async function filter(value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value)
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  await click('Cards')
  await settleCollaborationCanvas(() => expect(slot(peer.id)?.dataset.focusCreationRelated).toBe('true'))
  expect(slot(isolated.id)?.dataset.focusCreationRelated).toBeUndefined()
  await filter('Signal')
  await settleCollaborationCanvas(() => expect(slot(isolated.id)?.dataset.focusCreationRelated).toBe('true'))
  expect(slot(peer.id)).toBeNull()
  expect(slot(session.id)?.querySelector('[data-focus-creation-port="outgoing"]')?.getAttribute('aria-label')).toBe('1 child Agent')
  expect(slot(isolated.id)?.querySelector('[data-focus-creation-port="incoming"]')?.getAttribute('aria-label')).toContain('Forked from Middle task')
  await click('List')
  const mark = () => slot(isolated.id)?.querySelector<HTMLElement>('.focus-creation-path')
  await settleCollaborationCanvas(() => expect(mark()?.textContent).toBe('2 跳'))
  expect(slot(isolated.id)?.dataset.focusCreationDepth).toBe('1')
  await click('Collapse child tasks of Signal origin')
  expect(slot(isolated.id)).toBeNull()
  await click('Expand child tasks of Signal origin')
  expect(mark()?.textContent).toBe('2 跳')
  await click('Map')
  const path = () => graph().querySelector<SVGGElement>('[role="button"][aria-label*="2 跳"]')
  await settleCollaborationCanvas(() => expect(path()?.getAttribute('aria-label') ?? '').toContain('Relation path · 2 跳: Signal origin → Signal review'))
  await act(async () => path()!.focus())
  await settleCollaborationCanvas(() => expect(document.getElementById(path()!.getAttribute('aria-describedby')!)?.textContent).toContain('Signal origin → Middle task → Signal review'))
  await act(async () => path()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(reading().querySelector('.collaboration-creation-path')?.textContent).toBe('2 跳 · Signal origin → Middle task → Signal review')
  await filter('')
  await settleCollaborationCanvas(() => expect(path()).toBeNull())
  expect(reading().querySelector('[aria-label="Relation legend"]')?.textContent).not.toContain('Relation path')
  expect(reading().textContent).toContain('The selected relation is outside the current map')
  await click('List')
  expect(slot(peer.id)?.dataset.focusCreationDepth).toBe('1')
  expect(slot(isolated.id)?.dataset.focusCreationDepth).toBe('2')
  expect(mark()?.textContent).not.toContain('跳')
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Original graph draft')
  expect(open).not.toHaveBeenCalled()
})

it('filters a mixed path independently and restores the original selection without refetching', async () => {
  const middle = { hostId: peer.control.hostId, agentSessionId: peer.control.agentSessionId, state: 'active' as const,
    history: { providerId: peer.providerId, executorId: peer.executorId, workspacePath: peer.workspacePath, createdAt: peer.createdAt,
      creation: { createOperationId: 'middle-created', initialPrompt: 'not-requested' as const,
        createdBy: { owner: { kind: 'local' as const }, agentSessionId: session.control.agentSessionId, run: session.control.run } } } }
  vi.mocked(api.sessions.historySources).mockResolvedValue({ warnings: [], sources: [middle, forkSource(isolated, peer)] })
  const levels = focusMapPreset(2).map(level => ({ ...level, form: 'card' as const, information: 'summary' as const }))
  useAppStore.setState(state => ({
    config: { ...composerConfig, focus: { recentActivityHours: 48, mapMotion: 'off', map: { boundary: 'bezier', levels } } },
    agentNames: { ...state.agentNames, [session.id]: 'Signal origin', [peer.id]: 'Middle task', [isolated.id]: 'Signal review' }
  }))
  await dom.render(createElement(Fixture))
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Search contexts"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Signal')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('Map')
  const path = () => graph().querySelector<SVGGElement>('[role="button"][aria-label*="2 跳"]')
  const legend = () => reading().querySelector('[aria-label="Relation legend"]')!
  await settleCollaborationCanvas(() => expect(path()?.getAttribute('aria-label') ?? '').toContain('Relation path · 2 跳: Signal origin → Signal review'))
  expect(legend().textContent).toContain('Relation path')
  await act(async () => path()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const heading = reading().querySelector('h3')!
  expect(heading.textContent).toContain('Relation path')
  expect(heading.querySelector('[data-kind="path"]')).not.toBeNull()
  const summary = reading().querySelector<HTMLElement>('summary.collaboration-creation-path')!
  expect(summary.textContent).toBe('2 跳 · Signal origin → Middle task → Signal review')
  expect(reading().querySelector('[aria-label="Path steps"]')).toBeNull()
  await act(async () => summary.click())
  await settleCollaborationCanvas(() => expect(reading().querySelector('[aria-label="Path steps"]')).not.toBeNull())
  const steps = [...reading().querySelectorAll('[aria-label="Path steps"] li')]
  expect(steps.map(step => step.textContent)).toEqual(['Signal origin → Middle task · Creation', 'Middle task → Signal review · Derivation (fork)'])
  expect(reading().querySelector('.collaboration-evidence article')).toBeNull()
  // Projected ancestry can paint before the first viewport asks for the two visible records.
  await settleCollaborationCanvas(() => {
    const sources = document.querySelector('[aria-label="Map sources"]')?.getAttribute('title') ?? ''
    expect(sources).toContain('2 participants observed')
    expect(sources).not.toContain('Reading…')
    const observed = new Set(vi.mocked(api.sessions.messageEvents).mock.calls.map(([subject]) => subject.agentSessionId))
    expect(observed).toEqual(new Set([session.id, isolated.id]))
  })
  const camera = graph().querySelector<HTMLElement>('.react-flow__viewport')!
  const transform = camera.style.transform
  const reads = vi.mocked(api.sessions.messageEvents).mock.calls.length
  const spawns = vi.mocked(api.sessions.spawns).mock.calls.length
  await act(async () => document.querySelector('.focus-toolbar [aria-label="Filter map relations"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  const toggle = (kind: string) => document.querySelector<HTMLElement>(`.collaboration-filter-menu [role="menuitemcheckbox"][data-kind="${kind}"]`)!
  expect(toggle('path')?.getAttribute('aria-checked')).toBe('true')
  await act(async () => toggle('derivation').click())
  expect(path()).not.toBeNull()
  await act(async () => toggle('path').click())
  await settleCollaborationCanvas(() => expect(path()).toBeNull())
  expect(toggle('path')?.getAttribute('aria-checked'), 'Hidden paths must be available to show again').toBe('false')
  expect(legend().textContent).toContain('Relation path')
  expect(reading().textContent).toContain('Hidden on the map by relation filters')
  await act(async () => toggle('path').click())
  await settleCollaborationCanvas(() => expect(path()).not.toBeNull())
  expect(path()!.getAttribute('aria-pressed')).toBe('true')
  expect(heading).toBe(reading().querySelector('h3'))
  expect(reading().textContent).not.toContain('Hidden on the map by relation filters')
  expect(camera.style.transform).toBe(transform)
  expect(api.sessions.messageEvents).toHaveBeenCalledTimes(reads)
  expect(api.sessions.spawns).toHaveBeenCalledTimes(spawns)
  expect(api.sessions.readMessage).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})

it('keeps both direct derivations when the Map still includes a retired middle Agent', async () => {
  useAppStore.setState(state => ({ sessions: state.sessions.filter(item => item.id !== peer.id) }))
  vi.mocked(api.sessions.historySources).mockResolvedValue({ warnings: [], sources: [
    { ...forkSource(peer, session), state: 'retired' }, forkSource(isolated, peer)
  ] })
  await dom.render(createElement(Fixture))
  await click('Map')
  await settleCollaborationCanvas(() => {
    const edges = [...graph().querySelectorAll('.collaboration-edge-group--derivation')].map(edge => edge.getAttribute('aria-label'))
    expect(edges).toEqual(expect.arrayContaining([
      expect.stringContaining('Graph task → Peer task'), expect.stringContaining('Peer task → Isolated task')
    ]))
    expect(edges).toHaveLength(2)
  })
})
