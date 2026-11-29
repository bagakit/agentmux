// @vitest-environment happy-dom
import { act, createElement, Profiler } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { createWorkspaceLayout } from '@agentmux/layout'
import { parseAgentMuxControlRequest, parseAgentMuxControlReceipt, type AgentMuxControlResult, type AgentMuxDesktopFocusResult } from '@agentmux/core'
import { composerDOM, composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { installCollaborationCanvasGeometry } from './helpers/collaboration-canvas-dom'
import { installCollaborationLayoutLoopback, settleCollaborationCanvas } from './helpers/collaboration-layout-loopback'
import { historySourcesReader } from './helpers/startup-observation-api-fixture'
vi.mock('react-resizable-panels', () => createRequire(import.meta.url)('../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.cjs.js'))
vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: ({ sessionId }: { sessionId: string }) => <textarea aria-label="Original draft" value={useAppStore(state => state.agentComposerDrafts[sessionId] ?? '')} readOnly /> }))
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
import { App } from '../src/renderer/src/App'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { api } from '../src/renderer/src/lib/api'
import * as appStore from '../src/renderer/src/store'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { workbenchNavigationCatalog, workbenchSessionCatalog } from '../src/renderer/src/lib/workbench-navigation-catalog'
import { resolveWorkbenchOccurrenceSelection } from '../src/renderer/src/lib/desktop-focus-navigation'
import { createCollaborationSessionSelector } from '../src/renderer/src/lib/collaboration-map-presentation'
import { replaceSessionPresentation } from '../src/renderer/src/lib/session-presentation'
import { reduceAgentMembershipSnapshot } from '../src/renderer/src/lib/session-state'
import { readFocusAgentPresentation } from '../src/renderer/src/lib/desktop-presentation'
import { rendererPerformance } from '../src/renderer/src/lib/renderer-performance'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { fixturePath } from '../../../test/fixture-values.mjs'
import * as spatial from '../src/renderer/src/lib/space-agent-control'
const dom = composerDOM({ agentInformation: true }), initial = useAppStore.getState(), workspace = composerConfig.workspaces[0]!
const working = (id: string) => ({ ...composerSession(id), status: { state: 'working' as const, source: 'native-hook' as const, observedAt: Date.now() } })
beforeEach(() => {
 installCollaborationCanvasGeometry(); installCollaborationLayoutLoopback()
 vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
 vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900)
 vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500)
 vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
  if (this.dataset.focusCardKey) {
   const index = [...this.parentElement!.children].indexOf(this), rows = this.closest<HTMLElement>('.focus-project-lanes__rows')
   return new DOMRect(index % 3 * 250, Math.floor(index / 3) * 110 - (rows?.scrollTop ?? 0), 250, 94)
  }
  return new DOMRect(0, 0, 900, 500)
 })
 vi.spyOn(HTMLElement.prototype, 'scrollBy').mockImplementation(function (this: HTMLElement, input: number | ScrollToOptions, y?: number) { this.scrollTop += typeof input === 'number' ? y ?? 0 : input.top ?? 0; this.scrollLeft += typeof input === 'number' ? input : input.left ?? 0 })
 const tab = createWorkbenchTab('original-tab', { kind: 'agent', phase: 'attached', regionId: 'original-region', workspaceId: workspace.id, sessionId: 'original' })
 useAppStore.setState({ ...initial, loading: false, initialize: async () => () => {}, config: composerConfig, sessions: [working('original'), working('target')],
  agentNames: { original: 'Original task', target: 'Target task' }, tabs: { [tab.id]: tab }, layouts: { [workspace.id]: createWorkspaceLayout('original-group', [tab.id]) }, activeWorkspaceId: workspace.id,
  workbenchSpaceSelection: null, mainSurface: 'agents', focusView: 'list', focusAgentReveal: null, toolsOpen: false, projectRailOpen: false,
  agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } }, timelines: {}, agentComposerDrafts: { original: 'Original unsent draft' } }, true)
 vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader())
 vi.spyOn(api.sessions, 'messageEvents').mockImplementation(async (subject, options) => ({ ...subject, participantSessionId: subject.agentSessionId, latest: options?.latest ?? false, beforeSequence: null, afterSequence: options?.afterSequence ?? 0, throughSequence: 0, incarnation: 'focus-nav-journal', messageId: null, broadcastOperationId: null, events: [], nextAfterSequence: null, nextBeforeSequence: null }))
 vi.spyOn(api.sessions, 'spawns').mockImplementation(async (subject, options) => ({ ...subject, participantSessionId: subject.agentSessionId, direction: options.direction, creatorRuntimeId: null, records: [], nextCursor: null, coverage: { scope: 'selected-owner', history: 'recorded-creations' } }))
 vi.spyOn(api.sessions, 'onEvent').mockReturnValue(() => {})
 vi.spyOn(api.sessions, 'readMessage').mockRejectedValue(Error('No body read authorized'))
 vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
})
const card = (id: string) => document.querySelector<HTMLElement>(`.global-focus-surface .focus-context[data-session-id="${id}"]`)
async function query(value: string) {
 const input = document.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
 await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) })
}
it('records Focus card and Space Tab clicks against the same original workface without claiming terminal readiness', async () => {
 useAppStore.setState({ viewModes: { original: 'terminal' } })
 await dom.render(createElement(App))
 const visibleCard = card('original')!
 expect(visibleCard).toBeTruthy()
 const project = vi.spyOn(spatial, 'spatialCatalog')
 let focusPublications = 0
 const unsubscribe = useAppStore.subscribe((state, previous) => {
  if (state.agentFocus !== previous.agentFocus) focusPublications++
 })
 let firstClickPublications: number
 try {
  await act(async () => visibleCard.click())
  firstClickPublications = focusPublications
  expect(project).not.toHaveBeenCalled()
  const selectedCard = card('original')!
  expect(selectedCard.getAttribute('aria-pressed')).toBe('true')
  await act(async () => selectedCard.click())
 } finally { unsubscribe() }
 expect(firstClickPublications).toBe(2)
 expect(focusPublications - firstClickPublications).toBe(0)
 const focus = rendererPerformance.snapshot().tabSwitches.at(-1)!
 expect(focus).toMatchObject({ source: 'focus-card-click', mode: 'terminal',
  target: { displayWorkspaceId: workspace.id, groupId: 'original-group', tabId: 'original-tab', regionId: 'original-region', presentationId: 'focus-workbench' },
  actionResult: 'returned', selectedSource: 'selection-owner', selectedMs: expect.any(Number),
  placedMs: expect.any(Number), terminalVisibleMs: null, terminalMs: null, frameMs: null, inputReadyMs: null, eventAtMonoMs: null })
 expect(useAppStore.getState().agentComposerDrafts.original).toBe('Original unsent draft')
 const space = document.querySelector<HTMLButtonElement>('.surface-navigation button[aria-label^="Space:"]')!
 expect(space).toBeTruthy()
 await act(async () => space.click())
 const tab = document.querySelector<HTMLButtonElement>('button[data-workbench-tab-id="original-tab"]:not([hidden] *)')!
 expect(tab).toBeTruthy()
 await act(async () => tab.click())
 const record = rendererPerformance.snapshot().tabSwitches.at(-1)!
 expect(record).toMatchObject({ source: 'tab-click', mode: 'terminal',
  target: { ...focus.target, presentationId: 'space' }, terminalMs: null, inputReadyMs: null })
 expect(useAppStore.getState().agentComposerDrafts.original).toBe('Original unsent draft')
})
it.each([
 { count: 1, conflict: 'none' }, { count: 256, conflict: 'none' },
 { count: 2, conflict: 'region' }, { count: 256, conflict: 'region' },
 { count: 2, conflict: 'tab' }, { count: 256, conflict: 'tab' }
])('reuses the live directory on first Focus card selection with $count unrelated Tabs (conflict: $conflict)', ({ count, conflict }) => {
 let regionReads = 0
 const unrelated = Array.from({ length: count }, (_, index) => {
  const key = `unrelated-tab-${index}`
  const tabId = conflict === 'tab' && index === 1 ? 'unrelated-tab-0' : key
  const regionId = conflict === 'region' && index === 1 ? 'unrelated-region-0' : `unrelated-region-${index}`
  const tab = createWorkbenchTab(tabId, { kind: 'agent', phase: 'attached', regionId, workspaceId: workspace.id, sessionId: 'target' })
  return [key, { ...tab, get regions() { regionReads++; return tab.regions } }] as const
 })
 const tabs = { ...Object.fromEntries(unrelated), ...useAppStore.getState().tabs }
 useAppStore.setState({ tabs, layouts: { [workspace.id]: createWorkspaceLayout('original-group', Object.keys(tabs)) } })
 const state = useAppStore.getState()
 const structural = workbenchNavigationCatalog(state)
 const live = workbenchSessionCatalog(state, null)
 expect(live.regions).toHaveLength(count + 1)
 expect(live.regions.at(-1)?.runId).toBe(state.sessions[0]!.control.run.runId)
 expect(structural.regions.at(-1)).toMatchObject({ regionId: 'original-region', runId: null })
 expect(regionReads).toBeGreaterThanOrEqual(count)
 const counts = { live: 0, tabs: 0, regions: 0, locations: 0 }
 const countRows = <T,>(rows: T[], table: keyof typeof counts) => new Proxy(rows, { get(target, key, receiver) {
  if (typeof key === 'string' && /^\d+$/.test(key)) counts[table]++
  return Reflect.get(target, key, receiver)
 } })
 live.regions = countRows(live.regions, 'live')
 live.locations = countRows(live.locations, 'live')
 structural.tabs = countRows(structural.tabs, 'tabs')
 structural.regions = countRows(structural.regions, 'regions')
 structural.locations = countRows(structural.locations, 'locations')
 // A duplicate Tab identity leaves one layout key without an occurrence.
 const locations = conflict === 'tab' ? count : count + 1
 expect([...live.regions, ...live.locations, ...structural.tabs, ...structural.regions, ...structural.locations]).toHaveLength(3 * (count + 1) + 2 * locations)
 expect(counts).toEqual({ live: count + 1 + locations, tabs: count + 1, regions: count + 1, locations })
 counts.live = counts.tabs = counts.regions = counts.locations = 0
 regionReads = 0
 const project = vi.spyOn(spatial, 'spatialCatalog')
 expect(state.focusExecutionSession('original', undefined, { placeRunning: true })).toBe(true)
 expect(regionReads).toBe(0)
 expect(counts).toEqual({ live: 0, tabs: 0, regions: 0, locations: 0 })
 expect(project).not.toHaveBeenCalled()
 const selected = useAppStore.getState()
 expect(selected.workbenchSpaceSelection).toMatchObject({ groupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' })
 expect(selected.sessions).toBe(state.sessions)
 expect(selected.agentComposerDrafts.original).toBe('Original unsent draft')
 // Measure the selection up to publication. Space also persists the layout after notifying subscribers.
 let readsAtPublication: number | undefined
 const unsubscribe = useAppStore.subscribe(() => { readsAtPublication = regionReads })
 try { selected.activateTab(workspace.id, 'original-group', 'original-tab', 'local') }
 finally { unsubscribe() }
 expect(readsAtPublication).toBe(0)
 expect(counts).toEqual({ live: 0, tabs: 0, regions: 0, locations: 0 })
 expect(project).not.toHaveBeenCalled()
 const activated = useAppStore.getState()
 expect(activated.mainSurface).toBe('workbench')
 expect(activated.workbenchSpaceSelection).toEqual(selected.workbenchSpaceSelection)
})
it('keeps every structural occurrence and the original Core target errors on Tab selection', () => {
 const sibling = createWorkbenchTab('sibling-tab',
  { kind: 'agent', phase: 'attached', regionId: 'sibling-region', workspaceId: workspace.id, sessionId: 'target' })
 const state = { ...useAppStore.getState(), tabs: { [sibling.id]: sibling, ...useAppStore.getState().tabs },
  layouts: { [workspace.id]: createWorkspaceLayout('original-group', ['sibling-tab', 'original-tab']),
   second: createWorkspaceLayout('second-group', ['original-tab']) } }
 const directory = workbenchNavigationCatalog(state)
 const address = { workspaceId: 'second', groupId: 'second-group', tabId: 'original-tab', regionId: 'original-region' }
 const select = (patch: Partial<typeof address>) => resolveWorkbenchOccurrenceSelection(state, directory, { ...address, ...patch }, 'navigation')
 expect(select({})).toMatchObject(address)
 const first = { workspaceId: workspace.id, groupId: 'original-group' }
 expect(select(first)).toMatchObject({ ...address, ...first })
 expect(() => select({ groupId: 'original-group' })).toThrow(expect.objectContaining({ code: 'SPACE_LOCATION_UNKNOWN' }))
 expect(() => select({ tabId: 'absent' })).toThrow(expect.objectContaining({ code: 'SPACE_TARGET_UNKNOWN' }))
 expect(() => select({ regionId: 'absent' })).toThrow(expect.objectContaining({ code: 'SPACE_TARGET_UNKNOWN' }))
 expect(() => select({ regionId: 'sibling-region' })).toThrow(expect.objectContaining({ code: 'SPACE_PARENT_MISMATCH' }))
 const duplicate = createWorkbenchTab('sibling-tab',
  { kind: 'agent', phase: 'attached', regionId: 'original-region', workspaceId: workspace.id, sessionId: 'target' })
 const conflict = { ...state, tabs: { ...state.tabs, [sibling.id]: duplicate } }
 expect(() => resolveWorkbenchOccurrenceSelection(conflict, workbenchNavigationCatalog(conflict), address, 'navigation'))
  .toThrow(expect.objectContaining({ code: 'SPACE_PARENT_MISMATCH' }))
})
it('checks current Session and placement facts before reusing a Focus card directory', () => {
 const state = useAppStore.getState()
 const live = workbenchSessionCatalog(state, null)
 const row = working('original')
 const current = { ...row, control: { ...row.control, agentSessionId: 'canonical-original', run: { ...row.control.run, runId: 'current-run' } } }
 useAppStore.setState({ sessions: [current], reportError: vi.fn() })
 expect(state.focusExecutionSession('original')).toBe(true)
 const selected = useAppStore.getState()
 const next = workbenchSessionCatalog(selected, null)
 expect(next).not.toBe(live)
 expect(next.regions[0]).toMatchObject({ agentSessionId: 'canonical-original', runId: 'current-run' })
 const choice = selected.workbenchSpaceSelection
 expect(choice?.tabId).toBe('original-tab')
 useAppStore.setState({ agentFocus: state.agentFocus, layouts: { ...state.layouts,
  second: createWorkspaceLayout('second-group', ['original-tab']) } })
 expect(state.focusExecutionSession('original', undefined, { placeRunning: true })).toBe(false)
 const ambiguous = useAppStore.getState()
 expect(ambiguous.reportError).toHaveBeenCalled()
 expect(ambiguous.workbenchSpaceSelection).toBe(choice)
 expect(ambiguous.tabs).toBe(state.tabs)
 expect(ambiguous.sessions[0]).toBe(current)
})
it('projects only the chosen Tab when Focus already has an exact occurrence', () => {
 const unrelated = Array.from({ length: 40 }, (_, index) => createWorkbenchTab(`unrelated-tab-${index}`,
  { kind: 'agent', phase: 'attached', regionId: `unrelated-region-${index}`, workspaceId: workspace.id, sessionId: 'target' }))
 const tabs = { ...useAppStore.getState().tabs, ...Object.fromEntries(unrelated.map(tab => [tab.id, tab])) }
 useAppStore.setState({ tabs, layouts: { [workspace.id]: createWorkspaceLayout('original-group', Object.keys(tabs)) } })
 const reference = { displayWorkspaceId: workspace.id, groupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' }
 const project = vi.spyOn(spatial, 'spatialCatalog')
 expect(useAppStore.getState().focusExecutionSession('original', reference)).toBe(true)
 expect(project).toHaveNthReturnedWith(1, expect.objectContaining({ regions: [expect.objectContaining({ regionId: 'original-region' })] }))
 expect(useAppStore.getState().agentFocus.execution.reference).toEqual(reference)
 expect(useAppStore.getState().agentComposerDrafts.original).toBe('Original unsent draft')
})
it('reveals the exact Host through the actual App without a Region and never substitutes another Host', async () => {
 const original = useAppStore.getState(), remote = { ...working('other-host'), control: { ...working('target').control, hostId: 'remote' } }
 useAppStore.setState({ sessions: [working('original'), remote, working('target')] })
 await dom.render(createElement(App))
 await act(async () => useAppStore.getState().revealFocusAgent({ hostId: 'local', agentSessionId: 'target' }))
 expect(card('target')?.getAttribute('aria-pressed')).toBe('true')
 expect(card('other-host')?.getAttribute('aria-pressed')).toBe('false')
 expect(readFocusAgentPresentation(useAppStore.getState().focusAgentReveal)).toMatchObject({ hostId: 'local', agentSessionId: 'target', presentationSessionId: 'target', state: 'visible' })
 expect(useAppStore.getState().tabs).toBe(original.tabs); expect(useAppStore.getState().agentComposerDrafts).toBe(original.agentComposerDrafts)
 expect(api.sessions.readMessage).not.toHaveBeenCalled()
})
it('temporarily reveals a filtered and lazy target while preserving the original filters and view reading', async () => {
 await dom.render(createElement(App)); await query('Original task')
 expect(card('target')).toBeNull()
 await act(async () => useAppStore.getState().revealFocusAgent({ hostId: 'local', agentSessionId: 'target' }))
 expect(card('target')?.getAttribute('aria-pressed')).toBe('true')
 expect(document.querySelector('[aria-label="Focus Agent reveal"]')?.textContent).toContain('outside current filters')
 expect(document.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')?.value).toBe('Original task')
 const request = useAppStore.getState().focusAgentReveal
 expect(request?.pending).toBe(false)
 await act(async () => useAppStore.getState().setFocusView('map'))
 await act(async () => useAppStore.getState().setFocusView('list'))
 expect(useAppStore.getState().focusAgentReveal).toBe(request)
 expect(readFocusAgentPresentation(request)).toMatchObject({ hostId: 'local', agentSessionId: 'target', state: 'visible' })
 expect(card('target')?.getAttribute('aria-pressed')).toBe('true')
 expect(useAppStore.getState().agentComposerDrafts.original).toBe('Original unsent draft')
 await act(async () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'End reveal')!.click())
 expect(card('target')).toBeNull(); expect(document.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')?.value).toBe('Original task')
})
it('routes View in Focus through the actual Map and App and preserves ordinary view selections', async () => {
 await dom.render(createElement(App))
 const original = useAppStore.getState()
 await act(async () => useAppStore.getState().openCollaborationMap({ kind: 'focus', subject: { hostId: 'local', agentSessionId: 'original' }, name: 'Original task' }))
 const graph = () => document.querySelector<HTMLElement>('.collaboration-map:not([hidden])')
 const target = () => graph()?.querySelector<HTMLButtonElement>('.focus-context[data-session-id="target"]')
 const reading = () => document.querySelector('.focus-map-reading:not([hidden]) [aria-label="Collaboration details"]:not([hidden]) .collaboration-agent-reading')
 await settleCollaborationCanvas(() => expect(target()).toBeTruthy())
 const map = graph()!
 expect(reading()?.querySelector('h3')?.textContent).toBe('Original task')
 expect(target()!.closest('[hidden], [inert]')).toBeNull()
 await act(async () => target()!.click())
 expect(reading()?.querySelector('h3')?.textContent).toBe('Target task')
 const button = [...reading()!.querySelectorAll('button')].find(button => button.textContent?.startsWith('View in Focus'))!
 expect(button).toBeTruthy(); expect(button.querySelector('[data-semantic-icon]')?.getAttribute('data-semantic-icon')).toBe('navigation.focus')
 expect(button.closest('[hidden], [inert]')).toBeNull()
 await act(async () => button.click())
 expect(useAppStore.getState()).toMatchObject({ mainSurface: 'agents', focusView: 'list' })
 expect(map.hidden).toBe(true)
 const selected = document.querySelector('.global-board-columns button.focus-context[data-session-id="target"]')
 expect(selected?.getAttribute('aria-pressed')).toBe('true')
 expect(selected?.closest('[hidden], [inert]')).toBeNull()
 expect(readFocusAgentPresentation(useAppStore.getState().focusAgentReveal)).toMatchObject({
  hostId: 'local', agentSessionId: 'target', presentationSessionId: 'target', state: 'visible'
 })
 const back = document.querySelector<HTMLButtonElement>('.focus-view-switch button[aria-label="Map"]')!
 expect(back.closest('[hidden], [inert]')).toBeNull()
 await act(async () => back.click())
 expect(graph()).toBe(map)
 expect(reading()?.querySelector('h3')?.textContent).toBe('Target task')
 expect(useAppStore.getState().workbenchSpaceSelection).toBe(original.workbenchSpaceSelection)
 expect(useAppStore.getState().tabs).toBe(original.tabs)
 expect(useAppStore.getState().agentComposerDrafts.original).toBe('Original unsent draft')
 expect(api.sessions.readMessage).not.toHaveBeenCalled()
})
async function focusAgent(hostId: string, agentSessionId: string) {
 let pending!: Promise<AgentMuxControlResult>
 await act(async () => {
  pending = useAppStore.getState().executeControl(parseAgentMuxControlRequest({ schemaVersion: 5, requestId: crypto.randomUUID(),
   operation: 'focus', target: { kind: 'focus-agent', hostId, agentSessionId }, inputPolicy: 'preserve' }))
  await Promise.resolve()
 })
 let result!: AgentMuxDesktopFocusResult
 await act(async () => { result = await pending as AgentMuxDesktopFocusResult })
 const { operation, ...body } = result
 expect(parseAgentMuxControlReceipt({ schemaVersion: 5, requestId: 'navigation-observed', operation, ok: true, result: body })).toMatchObject({ result: body })
 return result
}
it('mounts and scrolls a real offscreen lazy card before the public receipt confirms it', async () => {
 const sessions = Array.from({ length: 72 }, (_, index) => working(`task-${String(index).padStart(2, '0')}`))
 useAppStore.setState({ sessions, agentNames: Object.fromEntries(sessions.map(session => [session.id, session.id])) })
 await dom.render(createElement(App))
 const target = document.querySelector<HTMLElement>('[data-focus-agent-session="task-71"]')!
 expect(target).toBeTruthy(); expect(target.dataset.focusCardBody).toBe('pending')
 const completions: ReturnType<typeof readFocusAgentPresentation>[] = []
 const stop = useAppStore.subscribe((state, previous) => {
  if (previous.focusAgentReveal?.pending && state.focusAgentReveal?.pending === false) completions.push(readFocusAgentPresentation(state.focusAgentReveal))
 })
 const result = await focusAgent('local', 'task-71')
 stop()
 expect(completions).toEqual([{ hostId: 'local', agentSessionId: 'task-71', presentationSessionId: 'task-71', state: 'visible' }])
 expect(result.navigation.state).toBe('applied')
 expect(result.focus.agent).toMatchObject({ hostId: 'local', agentSessionId: 'task-71', presentationSessionId: 'task-71', state: 'visible' })
 expect(target.dataset.focusCardBody).toBe('mounted')
 expect(target.closest<HTMLElement>('.focus-project-lanes__rows')!.scrollTop).toBeGreaterThan(0)
 const inspected = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'navigation-inspect', operation: 'inspect.client' })
 expect(inspected).toMatchObject({ operation: 'inspect.client', observation: { desktop: { focus: { agent: result.focus.agent } } } })
})
it('keeps unknown and ambiguous identities unconfirmed without replacing original work or guessing an alias', async () => {
 const target = working('target'), alias = { ...target, id: 'alias' }
 useAppStore.setState({ sessions: [working('original'), target, alias] })
 await dom.render(createElement(App))
 const original = useAppStore.getState()
 for (const id of ['missing', 'target']) {
  const result = await focusAgent('local', id)
  expect(result.navigation.state).toBe('unconfirmed')
  expect(result.focus.agent).toMatchObject({ agentSessionId: id, presentationSessionId: null, state: 'unconfirmed' })
  expect(useAppStore.getState().focusAgentReveal?.pending).toBe(false)
  expect(useAppStore.getState().sessions).toBe(original.sessions); expect(useAppStore.getState().tabs).toBe(original.tabs)
 }
 await act(async () => useAppStore.getState().revealFocusAgent({ hostId: 'local', agentSessionId: 'target' }, 'alias'))
 expect(card('alias')?.getAttribute('aria-pressed')).toBe('true')
 expect(readFocusAgentPresentation(useAppStore.getState().focusAgentReveal)).toMatchObject({ presentationSessionId: 'alias', state: 'visible' })
})
it('reveals a retained original descriptor without inventing a live Session or execution history', async () => {
 vi.mocked(api.sessions.historySources).mockImplementation(historySourcesReader([{ hostId: 'remote', agentSessionId: 'retained', state: 'retired' }]))
 await dom.render(createElement(App))
 const original = useAppStore.getState()
 const result = await focusAgent('remote', 'retained')
 expect(result.navigation.state).toBe('applied')
 expect(result.focus.agent).toMatchObject({ hostId: 'remote', agentSessionId: 'retained', state: 'visible' })
 expect(card('retained')?.getAttribute('aria-label')).toContain('Retired')
 expect(useAppStore.getState().sessions).toBe(original.sessions)
 expect(useAppStore.getState().agentFocus.execution).toBe(original.agentFocus.execution)
 expect(api.sessions.readMessage).not.toHaveBeenCalled()
})
it('reports a retained card clipped by its original Focus workface as hidden', async () => {
 vi.mocked(api.sessions.historySources).mockImplementation(historySourcesReader([{ hostId: 'remote', agentSessionId: 'retained', state: 'retired' }]))
 await dom.render(createElement(App)); await focusAgent('remote', 'retained')
 const main = document.querySelector<HTMLElement>('.global-focus-main')!
 main.style.overflowY = 'hidden'
 vi.spyOn(main, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 900, 120))
 const slot = document.querySelector<HTMLElement>('[data-focus-agent-session="retained"]')!
 vi.spyOn(slot, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 180, 250, 94))
 expect(readFocusAgentPresentation(useAppStore.getState().focusAgentReveal)).toMatchObject({ presentationSessionId: 'retained', state: 'hidden' })
 expect(useAppStore.getState().sessions.some(session => session.id === 'retained')).toBe(false)
})
it.each([1, 256])('checks only the replaced map Session among %i unrelated Agents', count => {
 const changed = working('changed')
 let reads = 0
 const sessions = new Proxy([...Array.from({ length: count }, (_, index) => working('peer-' + index)), changed], {
  get(target, key, receiver) {
   if (typeof key === 'string' && /^\d+$/.test(key)) reads++
   return Reflect.get(target, key, receiver)
  }
 })
 const select = createCollaborationSessionSelector()
 expect(select(sessions)).toBe(sessions)
 const output = { ...changed, latestOutputBytes: 1 }
 const next = replaceSessionPresentation(sessions, changed, output)
 expect(reads).toBeGreaterThan(count)
 reads = 0
 expect(select(next)).toBe(sessions)
 expect(reads).toBe(1)
 const current = replaceSessionPresentation(next, output, { ...output, latestOutputBytes: 2, processState: 'exited' })
 expect(select(current)).toBe(current)
 const last = current[count]!
 const renamed = replaceSessionPresentation(current, last, { ...last, label: 'Retained Agent renamed' })
 expect(select(renamed)).toBe(renamed)
})
it('retains original map metadata across cloned byte cursors without borrowing another Host or Run', () => {
 const local = working('original')
 const peer = { ...working('remote-alias'), hostId: 'remote', control: { ...local.control, hostId: 'remote' } }
 const state = { ...useAppStore.getState(), sessions: [local, peer] }
 const changed = structuredClone([local, peer])
 changed[0]!.latestOutputBytes = 19
 changed[1]!.latestOutputBytes = 37
 const next = reduceAgentMembershipSnapshot(state, { sessions: changed, recoveryCandidates: [] })
 expect(next.sessions).toEqual(changed)
 expect(next.sessions[0]!.control).toBe(local.control)
 expect(next.sessions[1]!.control).toBe(peer.control)
 const select = createCollaborationSessionSelector()
 expect(select(state.sessions)).toBe(state.sessions)
 expect(select(next.sessions)).toBe(state.sessions)
 const replacement = structuredClone(changed)
 replacement[0]!.latestOutputBytes++
 replacement[1]!.latestOutputBytes = 1
 replacement[1] = { ...replacement[1]!, control: { ...peer.control, run: { runId: 'new-remote-run' } } }
 const current = reduceAgentMembershipSnapshot(next, { sessions: replacement, recoveryCandidates: [] })
 expect(current.sessions).toEqual(replacement)
 expect(current.sessions[0]!.control).toBe(local.control)
 expect(select(current.sessions)).toBe(current.sessions)
})
it('keeps a hidden Focus reader stable when unrelated Session snapshots change', async () => {
 const render = vi.fn()
 const target = { ...working('target'), label: 'Target task' }
 const terminal = { kind: 'terminal' as const, id: 'raw', providerId: null, hostId: 'local', workspacePath: workspace.path,
  label: 'Terminal', createdAt: 1, updatedAt: 1, latestOutputBytes: 0, processState: 'running' as const,
  status: { state: 'running' as const, source: 'run-process' as const, observedAt: 1 },
  control: { kind: 'terminal' as const, hostId: 'local', runId: 'raw', run: { runId: 'raw' } } }
 const terminalRecovery = { kind: 'pending' as const, operationId: 'raw-recovery' }
 // No saved Regions to resume. Resync the live membership through the original Store.
 useAppStore.setState({ tabs: {}, layouts: {}, sessions: [working('original'), target, { ...terminal, terminalRecovery }], agentNames: { original: 'Original task' } })
 const reads = vi.spyOn(api.sessions, 'snapshot')
 vi.spyOn(api.sessions, 'nameMetadata').mockResolvedValue({ sessionNameMetadata: [] })
 const binding = vi.spyOn(api.sessions, 'syncRuntimeBindings').mockResolvedValue([])
 await dom.render(<Profiler id="original-focus" onRender={render}><GlobalFocusSurface /></Profiler>)
 await query('Target task')
 expect(card('original')).toBeNull()
 await act(async () => useAppStore.getState().revealFocusAgent({ hostId: 'local', agentSessionId: 'target' }))
 await act(async () => useAppStore.getState().setFocusView('map'))
 const mapCard = () => document.querySelector('.collaboration-map[data-desktop-focus-view="map"] .focus-context[data-session-id="target"]')
 await settleCollaborationCanvas(() => expect(mapCard()?.textContent).toContain('Target task'))
 render.mockClear()
 const publish = async (sessions: typeof initial.sessions) => {
  const expected = binding.mock.calls.length + 1
  reads.mockResolvedValueOnce({ sessions: structuredClone(sessions), recoveryCandidates: [] })
  await act(async () => {
   useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'connection-state', state: 'restored',
    observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' }, evidence: { source: 'run-process', observedAt: expected } } })
   await vi.waitFor(() => expect(binding).toHaveBeenCalledTimes(expected))
  })
  expect(reads).toHaveBeenLastCalledWith('local')
  expect(useAppStore.getState().sessions[2]).toMatchObject({ id: terminal.id, terminalRecovery })
 }
 const original = useAppStore.getState().sessions[0]!
 expect(original.id).toBe('original')
 const output = { ...original, latestOutputBytes: original.latestOutputBytes + 1 }
 await publish([output, target, terminal])
 expect(useAppStore.getState().sessions[0]!.latestOutputBytes).toBe(output.latestOutputBytes)
 expect(render).not.toHaveBeenCalled()
 const advanced = { ...terminal, latestOutputBytes: 29 }
 await publish([output, target, advanced])
 expect(useAppStore.getState().sessions[2]!.latestOutputBytes).toBe(29)
 expect(render).not.toHaveBeenCalled()
 expect(useAppStore.getState().focusAgentReveal).toMatchObject({ agentSessionId: 'target', pending: false })
 const exited = { ...advanced, latestOutputBytes: 30, processState: 'exited' as const }
 await publish([output, target, exited])
 expect(useAppStore.getState().sessions[2]).toEqual({ ...exited, terminalRecovery })
 await publish([output, { ...target, latestOutputBytes: 1, label: 'Target task renamed' }, exited])
 expect(useAppStore.getState().sessions.find(session => session.id === target.id)?.label).toBe('Target task renamed')
 await settleCollaborationCanvas(() => expect(mapCard()?.textContent).toContain('Target task renamed'))
})
it('reveals a Mote card without selecting it as an execution task or navigating Space', async () => {
 vi.spyOn(appStore, 'agentRegionExecution').mockImplementation(reference =>
  reference.tabId === 'original-tab' && reference.regionId === 'original-region' && reference.agentSessionId === 'original'
    ? { hostId: 'local', cwd: workspace.path } : null)
 const directory = fixturePath('scratch'), path = `${directory}/topic--launcher--leader`
 const permission = (id: string) => ({ kind: 'permission' as const, id: `permission-${id}`, agentSessionId: id,
  title: `Read ${id} source?`, options: [{ id: 'once', label: 'Allow once', kind: 'allow-once' as const }],
  evidence: { source: 'native-hook' as const, observedAt: Date.now(), run: working(id).control.run, hookReceiptId: `request-${id}` } })
 const mote = { ...working('mote-agent'), workspacePath: path, pendingInteraction: permission('mote-agent') }
 const topic = { id: PMO_TEAMS_TOPIC_ID, title: 'Mote', summary: '', collaborators: [], directoryPath: path, topicPath: `${path}/topic.md`,
  soul: { path: `${path}/SOUL.md`, content: '# Mote', version: 'mote-identity' } }
 useAppStore.setState({ config: { ...composerConfig, workspaces: [...composerConfig.workspaces, { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', path: directory, kind: 'folder' }] },
  agentNames: { original: 'Original task', 'mote-agent': 'Mote discussion' },
  agentFocus: { execution: { sessionId: 'original', history: [], reference: { displayWorkspaceId: workspace.id, groupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' } }, pmo: { sessionId: null } },
  sessions: [{ ...working('original'), pendingInteraction: permission('original') }, mote], scratchTopicSnapshots: { [SCRATCH_WORKSPACE_ID]: { scope: JSON.stringify(['local', directory]), revision: 1, topics: [topic], error: null, reading: false } } })
 expect(useAppStore.getState().focusExecutionSession('original', { displayWorkspaceId: workspace.id, groupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' })).toBe(true)
 await dom.render(createElement(App))
 const original = useAppStore.getState()
 const result = await focusAgent('local', mote.id)
 expect(result.navigation.state).toBe('applied')
 expect(result.focus.agent).toMatchObject({ agentSessionId: mote.id, state: 'visible' })
 expect(useAppStore.getState().agentFocus.execution).toBe(original.agentFocus.execution)
 expect(useAppStore.getState().agentFocus.pmo.sessionId).toBe(mote.id)
 expect(useAppStore.getState().workbenchSpaceSelection).toBe(original.workbenchSpaceSelection)
 const review = document.querySelector<HTMLButtonElement>('.focus-toolbar__review')!
 expect(review.getAttribute('aria-label')).toBe('Review request for Agent Original task')
 expect(document.querySelector('[aria-label="Review request for Agent Mote discussion"]')).toBeNull()
 await act(async () => review.click())
 expect(document.querySelector('.attention-request-panel')?.textContent).toContain('Read original source?')
 expect(document.querySelector('.attention-request-panel')?.textContent).not.toContain('Read mote-agent source?')
})
