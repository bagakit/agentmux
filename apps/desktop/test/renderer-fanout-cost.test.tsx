// @vitest-environment happy-dom
import { act, Profiler, useMemo, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { homedir } from 'node:os'
import { appendFileSync } from 'node:fs'
import { createWorkspaceLayout } from '@agentmux/layout'
import type { AppWindowTarget } from '@agentmux/core/control'
import { PROMPT_REACTION_STARTERS } from '@agentmux/core/prompt-reaction'
import { msUntilSemanticStatusStale } from '@agentmux/core/agent-status'
import { agentTimelineAppendPreview, applyAgentTimelineMutation } from '@agentmux/core/timeline'
import { conversationRevision } from '@agentmux/core/conversation'
import { newNoteDocument, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
import { WorkspaceWorkbench } from '../src/renderer/src/components/WorkspaceWorkbench'
import { WorkbenchRegionOwners } from '../src/renderer/src/components/WorkbenchRegionOwners'
import { WorkbenchCloseRequests } from '../src/renderer/src/hooks/useWorkbenchTabsClose'
import { MoteWorkfaceContext } from '../src/renderer/src/lib/mote-workface'
import { ProjectActivity } from '../src/renderer/src/components/ProjectActivity'
import { ProjectGroupsTree } from '../src/renderer/src/components/ProjectGroupsTree'
import { GlobalSystemNotices } from '../src/renderer/src/components/GlobalSystemNotices'
import { useAgentAttentionNotifications } from '../src/renderer/src/hooks/useAgentAttentionNotifications'
import { useConversationReactions } from '../src/renderer/src/lib/conversation-reactions'
import { createSessionServiceNoticeSelector } from '../src/renderer/src/lib/session-service-notices'
import { nextAgentStatusDecayDelayMs, useAgentStatusDecay } from '../src/renderer/src/lib/agent-status-decay'
import { serviceNoticeFingerprint, type ServiceNoticeItem } from '../src/renderer/src/lib/use-service-notices'
import { replaceSessionPresentation, sessionPresentationById, sessionPresentationChildPaths, sessionPresentationsAtPath } from '../src/renderer/src/lib/session-presentation'
import { useDirectorySessions } from '../src/renderer/src/lib/workbench-session-subscriptions'
import { createWorkbenchTab, documentKey, type WorkbenchTab, type BrowserWorkbenchSurface } from '../src/renderer/src/lib/workbench-tabs'
import * as tabPresentation from '../src/renderer/src/lib/workbench-tab-presentation'
import { SurfaceMemoryBudgetProvider, type SurfaceMemoryBudgetState } from '../src/renderer/src/lib/surface-memory-budget-coordinator'
import type { BrowserControlConfirmation } from '../src/renderer/src/lib/workbench-presentation'
import { originalWorkbenchHost, placeWorkbenchWindow, registerWorkbenchDocument, workbenchWindowPlacement } from '../src/renderer/src/lib/workbench-window-registry'
import { rendererPerformance } from '../src/renderer/src/lib/renderer-performance'
import type { BrowserSnapshot } from '../src/shared/contracts'
import { sessionNameMetadataKey } from '../src/renderer/src/lib/session-name-metadata'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { currentNotificationRows, markShownNotificationsRead, toggleNotificationCenter, toggleNotificationDetails } from './helpers/notification-center'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { spatialCatalog } from '../src/renderer/src/lib/space-agent-control'
import { moteTopics, scratchWorkspace } from './fixtures/mote-workface'

// The retained product chain stays real through SessionPane and Composer. Only
// the native Terminal leaf is unavailable in happy-dom; Native proof owns it.
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => <div data-original-terminal /> }))
vi.mock('../src/renderer/src/components/FileSourceEditor', () => ({
  FileSourceEditor: ({ surface }: { surface: { regionId: string; workspaceId: string; path: string } }) => {
    const content = useAppStore(state => state.documents[documentKey(surface.workspaceId, surface.path)]?.content)
    return <div data-native-editor-substitute={surface.regionId} contentEditable suppressContentEditableWarning>{content}</div>
  }
}))

type Counts = Record<string, number>
const counts = () => ((globalThis as typeof globalThis & { __rendererFanoutCounts?: Counts }).__rendererFanoutCounts ??= {})
const reset = () => { for (const key of Object.keys(counts())) counts()[key] = 0 }
function sample(owner: string, scale: number, extra: Record<string, unknown> = {}) {
  if (process.env.AGENTMUX_RENDERER_SAMPLES) appendFileSync(process.env.AGENTMUX_RENDERER_SAMPLES,
    JSON.stringify({ owner, scale, counts: { ...counts() }, workerPid: process.pid, privateHome: homedir(), ...extra }) + '\n')
}
// The fixture must unmount its React root before the act environment is removed.
afterEach(() => vi.unstubAllGlobals())
const dom = composerDOM()
let commitCount = 0
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = vi.fn()
  commitCount = 0
})
function fixture(count: number) {
  const sessions = Array.from({ length: count }, (_, i) => ({ ...composerSession(`owned-${i}`), label: `Original ${i}` }))
  const tabs = Object.fromEntries(sessions.map((session, i) => {
    const tab = createWorkbenchTab(`tab-${i}`, { kind: 'agent', phase: 'attached', workspaceId: 'workspace', regionId: `region-${i}`, sessionId: session.id })
    return [tab.id, tab]
  }))
  const layout = createWorkspaceLayout('group', Object.keys(tabs))
  useAppStore.setState({ config: { ...composerConfig, composerShortcuts: [...PROMPT_REACTION_STARTERS] }, loading: false,
    sessions: [...sessions, composerSession('unrelated')], tabs, layouts: { workspace: layout }, mainSurface: 'workbench', activeWorkspaceId: 'workspace',
    agentNames: {}, sessionNameMetadata: {}, pendingAgentLaunches: {}, recoveryCandidates: [], viewModes: {}, timelines: {},
    agentComposerDrafts: { 'owned-0': 'Original unsent draft' }, agentSteerQueues: {}, agentSteerInFlight: {},
    noticeReadReceipts: {}, runtimeEndpointWarnings: [], runtimeOwnershipWarnings: [], environmentWarning: undefined,
    displacedAgentSessionIds: [], notificationEvents: [], error: null, errorNoticeContext: null,
    workbenchSaveWarning: null, nameSaveUnconfirmed: null, nameEditFailure: null, desktopNavigationNotice: null })
  return { sessions, tabs, layout }
}
async function status(id: string, state: 'working' | 'waiting' | 'done', at = Date.now()) {
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: {
    type: 'agent-status', agentSessionId: id, state, evidence: { source: 'native-hook', observedAt: at }
  } }))
}

it.each([1, 32, 100])('bounds actual retained Workbench metadata and Pane reaction selector work at %i unrelated surfaces', async count => {
  const original = fixture(count)
  await dom.render(<><WorkbenchCloseRequests /><Profiler id="workbench" onRender={() => { commitCount++ }}><WorkspaceWorkbench workspaceId="workspace" /></Profiler></>)
  expect(document.querySelectorAll('.retained-workbench-view').length).toBeGreaterThanOrEqual(count)
  expect(document.querySelectorAll('[data-original-terminal]').length).toBeGreaterThan(0)
  const before = useAppStore.getState(), originalTerminal = document.querySelector('[data-original-terminal]')
  const editor = document.querySelector('.tiptap')
  reset(); commitCount = 0
  await act(async () => useAppStore.getState().setAgentComposerDraft('unrelated-draft', 'Outside original workface'))
  await status('unrelated', 'working')
  await act(async () => useAppStore.setState(state => ({ agentNames: { ...state.agentNames, unrelated: 'Unrelated name' },
    sessionNameMetadata: { ...state.sessionNameMetadata, [sessionNameMetadataKey('local', 'unrelated')]: {
      hostId: 'local', agentSessionId: 'unrelated', providerId: 'codex', executorId: 'codex',
      workspacePath: composerConfig.workspaces[0]!.path, label: 'Outside metadata', state: 'active' as const
    } } })))
  sample('workbench-and-reactions', count, { commits: commitCount, retainedLayers: document.querySelectorAll('.retained-workbench-view').length })
  expect.soft(counts().workbenchModes ?? 0, 'unrelated workspace Activity projections must not execute').toBe(0)
  expect.soft(counts().tabMetadata ?? 0, 'unrelated heavy metadata selectors must not execute').toBe(0)
  expect.soft(counts().reactionProvider ?? 0, 'unrelated Pane reaction selectors must not execute').toBe(0)
  expect(commitCount, 'selector work and actual React commits are separate gates').toBe(0)
  expect(document.querySelector('[data-original-terminal]')).toBe(originalTerminal)
  expect(document.querySelector('.tiptap')).toBe(editor)
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(useAppStore.getState().agentComposerDrafts['owned-0']).toBe('Original unsent draft')
  await act(async () => useAppStore.setState(state => ({ agentNames: { ...state.agentNames, 'owned-0': 'Related renamed Agent' } })))
  expect(counts().tabMetadata).toBeGreaterThan(0)
  expect(dom.container.textContent).toContain('Related renamed Agent')
  await status('owned-0', 'waiting', Date.now() + 1)
  expect(useAppStore.getState().sessions.find(session => session.id === 'owned-0')?.status.state).toBe('waiting')
  expect(useAppStore.getState().sessions.filter(session => session.id.startsWith('owned-')).map(session => session.control.run.runId)).toEqual(original.sessions.map(session => session.control.run.runId))
  // Stable actions read the current Store when the real retained Tab is used.
  // A changed close request remains a subscribed fact and must reach its dialog.
  const actionTarget = `tab-${count > 1 ? 1 : 0}`
  const targetGroup = original.layout.groups[0]!
  const targetButton = dom.container.querySelector<HTMLButtonElement>(`[data-workbench-tab-id="${actionTarget}"]`)
  expect(targetButton).not.toBeNull()
  await act(async () => targetButton!.click())
  expect(useAppStore.getState().layouts.workspace?.groups.find(group => group.id === targetGroup.id)?.activeTabId).toBe(actionTarget)
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({
    workspaceId: 'workspace', groupId: targetGroup.id, tabId: actionTarget, regionId: original.tabs[actionTarget]!.layout.activeRegionId
  })
  expect(dom.container.querySelector(`[data-workbench-tab-id="${actionTarget}"]`)?.classList.contains('workbench-tab--active')).toBe(true)
  expect(originalTerminal?.isConnected).toBe(true)
  expect(editor?.isConnected).toBe(true)
  await act(async () => useAppStore.getState().requestCloseTab('workspace', targetGroup.id, actionTarget))
  expect(useAppStore.getState().closeTabRequest).toBeNull()
  const confirmation = document.querySelector('.confirmation-dialog')
  expect(confirmation?.textContent).toContain('Stop Agent Session?')
  expect(confirmation?.textContent).toContain('Keep Session & Close')
  const cancel = confirmation?.querySelector<HTMLButtonElement>('.confirmation-dialog__cancel')
  expect(cancel).not.toBeNull()
  await act(async () => cancel!.click())
  expect(document.querySelector('.confirmation-dialog')).toBeNull()
  expect(useAppStore.getState().tabs[actionTarget]).toBe(original.tabs[actionTarget])
  expect(useAppStore.getState().agentComposerDrafts['owned-0']).toBe('Original unsent draft')
  expect(useAppStore.getState().sessions.filter(session => session.id.startsWith('owned-')).map(session => session.control.run.runId)).toEqual(original.sessions.map(session => session.control.run.runId))
})

it.for([1, 32, 100])('keeps peer Tab buttons idle on an active Agent status update among %i Tabs', async (count, { task }) => {
  const { sessions, layout } = fixture(count)
  const [active, ...others] = layout.groups[0]!.tabOrder
  const target = sessions[0]!, at = Date.now()
  const phase = `active-tab-${count}`
  resourceProbe.phase = phase
  try { await dom.render(<WorkspaceWorkbench workspaceId="workspace" visible />) } finally { resourceProbe.phase = '' }
  for (const id of layout.groups[0]!.tabOrder) {
    expect(resourceProbe.counts[phase]?.[`tab:commit:${id}`]).toBeGreaterThan(0)
  }
  const stop = () => dom.container.querySelector<HTMLButtonElement>('.pane-action--stop')
  const button = stop()
  expect(button?.getAttribute('aria-label')).toBe(`Stop Run ${target.label}`)
  expect(dom.container.querySelectorAll('button[data-workbench-tab-id]')).toHaveLength(count)
  await status(target.id, 'working', at)
  const row: Counts = {}
  resourceProbe.counts[phase] = row
  resourceProbe.phase = phase
  reset()
  try { await status(target.id, 'working', at + 1) } finally { resourceProbe.phase = '' }
  expect(useAppStore.getState().sessions[0]?.status).toMatchObject({ state: 'working', observedAt: at + 1 })
  expect(stop()).toBe(button)
  const peers = (stage: string) => others.reduce((sum, id) => sum + (row[`tab:${stage}:${id}`] ?? 0), 0)
  const metrics = { peerRenders: peers('render'), peerCommits: peers('commit'),
    targetCommits: row[`tab:commit:${active}`] ?? 0, tabMetadata: counts().tabMetadata,
    workbenchModes: counts().workbenchModes ?? 0 }
  sample('active-tab-status', count, metrics)
  Object.assign(task.meta, { benchmark: { [`tabs-${count}`]: metrics } })
  expect(metrics).toMatchObject({ peerRenders: 0, peerCommits: 0, workbenchModes: 0 })
  expect(metrics.targetCommits).toBeGreaterThan(0)
  await status(target.id, 'waiting', at + 2)
  expect(useAppStore.getState().sessions[0]?.status.state).toBe('waiting')
  expect(counts().workbenchModes ?? 0).toBe(0)
  await act(async () => useAppStore.setState(state => {
    const current = state.sessions[0]!
    if (current.kind !== 'agent') throw new Error('Expected the original Agent')
    return { sessions: replaceSessionPresentation(state.sessions, current, { ...current, structuredPromptInput: true }) }
  }))
  expect(counts().workbenchModes).toBeGreaterThan(0)
  reset()
  await act(async () => useAppStore.setState({ viewModes: { [target.id]: 'terminal' } }))
  expect(counts().workbenchModes).toBeGreaterThan(0)
  await act(async () => button!.click())
  expect(document.querySelector('.confirmation-dialog__subject')?.textContent).toBe(target.label)
  expect(document.querySelector('[data-session-stop-status]')?.textContent).toContain('running')
  await act(async () => document.querySelector<HTMLButtonElement>('.confirmation-dialog__cancel')!.click())
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: target.hostId, event: {
    type: 'process-state', run: target.control.run, agentSessionId: target.id, state: 'exited', pid: null,
    evidence: { source: 'run-process', observedAt: at + 3 }
  } }))
  expect(stop()).toBeNull()
  expect(useAppStore.getState().agentComposerDrafts[target.id]).toBe('Original unsent draft')
})

function tabDemandProbe() {
  const orders: { workspaceId: string; groupId: string; items: readonly string[] }[] = []
  const ranges: { order: readonly string[]; target: string; scope: string }[] = []
  const requests: (readonly string[])[] = []
  vi.stubGlobal('__workbenchTabDemandProbe', {
    order(workspaceId: string, groupId: string, items: readonly string[]) { orders.push({ workspaceId, groupId, items }) },
    range(order: readonly string[], target: string, scope: string) { ranges.push({ order, target, scope }) },
    request(ids: string[]) { requests.push(ids) }
  })
  return { orders, ranges, requests }
}
const tabButton = (id: string) => {
  const button = dom.container.querySelector<HTMLButtonElement>(`[data-workbench-tab-id="${id}"]`)
  expect(button).not.toBeNull()
  return button!
}
async function tabMenu(id: string) {
  await act(async () => tabButton(id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 80, clientY: 20 })))
  const item = (label: string) => {
    const node = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent?.trim() === label)
    expect(node, label).toBeDefined()
    return node!
  }
  return item
}
async function cancelTabClose() {
  const cancel = document.querySelector<HTMLButtonElement>('.confirmation-dialog__cancel')
  expect(cancel).not.toBeNull()
  await act(async () => cancel!.click())
  expect(document.querySelector('.confirmation-dialog')).toBeNull()
}

it.each([4, 24])('keeps actual Tab demand stable through selection with %i tabs', async count => {
  const original = fixture(count), probe = tabDemandProbe()
  await dom.render(<WorkspaceWorkbench workspaceId="workspace" />)
  expect(dom.container.querySelectorAll('button[data-workbench-tab-id]')).toHaveLength(count)
  expect(probe.orders.length).toBeGreaterThan(0)
  const order = probe.orders.at(-1)!.items
  expect(order).toEqual(original.layout.groups[0]!.tabOrder)
  expect(probe.ranges).toHaveLength(0)
  const before = useAppStore.getState(), terminal = document.querySelector('[data-original-terminal]')
  const editor = document.querySelector('.tiptap'), button = tabButton('tab-1')
  probe.orders.length = 0
  await act(async () => button.click())
  const state = useAppStore.getState()
  expect(state.layouts.workspace!.groups[0]!.activeTabId).toBe('tab-1')
  expect(state.workbenchSpaceSelection).toMatchObject({ workspaceId: 'workspace', groupId: original.layout.groups[0]!.id, tabId: 'tab-1' })
  expect(button.classList.contains('workbench-tab--active')).toBe(true)
  expect(probe.orders.length).toBeGreaterThan(0)
  expect(probe.orders.every(value => value.items === order)).toBe(true)
  expect(probe.ranges).toHaveLength(0)
  expect(state.tabs).toBe(before.tabs)
  expect(state.layouts.workspace!.groups[0]!.tabOrder).toBe(before.layouts.workspace!.groups[0]!.tabOrder)
  expect(state.agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(state.sessions.map(session => session.control.run.runId)).toEqual(before.sessions.map(session => session.control.run.runId))
  expect(document.querySelector('[data-original-terminal]')).toBe(terminal)
  expect(terminal?.isConnected).toBe(true); expect(editor?.isConnected).toBe(true)
  await act(async () => useAppStore.getState().setAgentComposerDraft('unrelated-draft', 'Unrelated original draft'))
  expect(probe.orders.every(value => value.items === order)).toBe(true)
  expect(probe.ranges).toHaveLength(0)
  const menu = await tabMenu('tab-1')
  expect(probe.ranges).toHaveLength(0)
  expect(menu('Close Tabs to the Left').hasAttribute('data-disabled')).toBe(false)
  const title = vi.spyOn(tabPresentation, 'workbenchTabDisplayName')
  await act(async () => menu('Close Tabs to the Left').click())
  expect(probe.ranges).toEqual([{ order: original.layout.groups[0]!.tabOrder, target: 'tab-1', scope: 'left' }])
  expect(probe.requests).toEqual([['tab-0']])
  expect(document.querySelector('.confirmation-dialog')?.textContent).toContain('Stop Agent Session?')
  expect(document.querySelector('.confirmation-dialog__subject')?.textContent).toBe('Original 0')
  // The window title also reads the active tab. The review resolves only the original target.
  expect(title.mock.calls.filter(([tab]) => tab.id !== 'tab-1')
    .map(([tab, sessions]) => [tab.id, sessions.map(row => row.id)])).toEqual([['tab-0', ['owned-0']]])
  await cancelTabClose()
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().agentComposerDrafts['owned-0']).toBe('Original unsent draft')
  expect(useAppStore.getState().sessions.map(session => session.control.run.runId)).toEqual(before.sessions.map(session => session.control.run.runId))
})

it('uses original close ranges when a pinned Tab has a different display order', async () => {
  const original = fixture(4), probe = tabDemandProbe(), groupId = original.layout.groups[0]!.id
  const reference = { hostId: 'local', sessionId: 'owned-3', displayWorkspaceId: 'workspace', groupId, tabId: 'tab-3', regionId: 'region-3' }
  const topic = { ...moteTopics[0]!, quickMode: { status: 'saved' as const, version: 'saved-main', defaults: { conversation: reference } } }
  const topics = [topic, ...moteTopics.slice(1)]
  useAppStore.setState({ config: { ...composerConfig, workspaces: [...composerConfig.workspaces, scratchWorkspace] },
    scratchTopicSnapshots: { [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), revision: 1, topics, error: null, reading: false } } })
  const catalog = spatialCatalog(useAppStore.getState(), topics)
  const zoneId = catalog.tabs.find(tab => tab.tabId === reference.tabId)!.zoneId!
  const { spaceId } = catalog.bindings.find(binding => binding.zoneId === zoneId)!
  const mote = catalog.spaces.find(space => space.kind === 'mote' && space.topicId === topic.id)!
  useAppStore.setState({ spaceZoneBindings: { [zoneId]: { workspaceId: 'workspace', spaceId, relations: { [mote.spaceId]: true } } },
    workbenchSpaceSelection: { workspaceId: 'workspace', spaceId: mote.spaceId, zoneId, topicId: topic.id, groupId, tabId: 'tab-0', regionId: 'region-0' } })
  const prepare = vi.spyOn(useAppStore.getState(), 'prepareWorkbenchClose')
  const apply = vi.spyOn(useAppStore.getState(), 'applyWorkbenchClose')
  const context = { workspace: scratchWorkspace, topic, presentation: 'workface' as const,
    rootPath: '', floating: false, defaultConversation: reference, selectReference: () => false,
    selectTab: (id: string, group: string) => useAppStore.getState().activateTab('workspace', group, id, 'local') }
  const render = (pinned: boolean) => <MoteWorkfaceContext.Provider value={pinned ? context : { ...context, defaultConversation: undefined }}><WorkspaceWorkbench workspaceId="workspace" /></MoteWorkfaceContext.Provider>
  await dom.render(render(true))
  expect(probe.orders.length, dom.container.textContent ?? '').toBeGreaterThan(0)
  const order = probe.orders.at(-1)!.items
  expect(order).toEqual(['tab-3', 'tab-0', 'tab-1', 'tab-2'])
  probe.orders.length = 0
  await act(async () => tabButton('tab-2').click())
  expect(tabButton('tab-2').getAttribute('aria-current')).toBe('page')
  expect(probe.orders.length).toBeGreaterThan(0)
  expect(probe.orders.every(value => value.items === order)).toBe(true)
  expect(probe.ranges).toHaveLength(0)
  for (const [label, scope, ids] of [['Close Tabs to the Left', 'left', ['tab-0', 'tab-1']],
    ['Close Others', 'others', ['tab-0', 'tab-1', 'tab-3']], ['Close Tabs to the Right', 'right', ['tab-3']]] as const) {
    prepare.mockClear()
    const menu = await tabMenu('tab-2')
    expect(probe.ranges).toHaveLength(probe.requests.length)
    await act(async () => menu(label).click())
    expect(probe.ranges.at(-1)).toEqual({ order: original.layout.groups[0]!.tabOrder, target: 'tab-2', scope })
    expect(probe.requests.at(-1)).toEqual(ids)
    if (scope === 'right') {
      // The original close owner protects the pinned conversation, despite its different display order.
      expect(document.querySelector('.confirmation-dialog')).toBeNull()
      expect(prepare).not.toHaveBeenCalled()
      expect(useAppStore.getState().error).toContain('main Agent conversation stays open')
    } else {
      expect(prepare.mock.calls.map(([input]) => [input.target.tabId, input.keepAgentSessions])).toEqual([['tab-0', false], ['tab-0', true]])
      expect(document.querySelector('.confirmation-dialog__subject')?.textContent).toBe('Original 0')
      expect(document.querySelector('.confirmation-dialog__description')?.textContent).toContain('last View of Original 0')
      expect(document.querySelector('.confirmation-dialog')?.textContent).toContain('Keep Session & Close')
      await cancelTabClose()
    }
    expect(apply).not.toHaveBeenCalled()
    expect(useAppStore.getState().tabs).toBe(original.tabs)
    expect(useAppStore.getState().agentComposerDrafts['owned-0']).toBe('Original unsent draft')
  }
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), revision: 2,
    topics: moteTopics, error: null, reading: false } } }))
  await dom.render(render(false))
  expect(probe.orders.at(-1)!.items).toEqual(original.layout.groups[0]!.tabOrder)
  expect(probe.orders.at(-1)!.items).not.toBe(order)
  const first = await tabMenu('tab-0')
  expect(first('Close Tabs to the Left').hasAttribute('data-disabled')).toBe(true)
  await act(async () => first('Close Tabs to the Left').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  const last = await tabMenu('tab-3')
  expect(last('Close Tabs to the Right').hasAttribute('data-disabled')).toBe(true)
  expect(probe.ranges).toHaveLength(3)
  expect(useAppStore.getState().sessions.filter(session => session.id.startsWith('owned-')).map(session => session.control.run.runId)).toEqual(original.sessions.map(session => session.control.run.runId))
})

it('names the dirty Note on the right and preserves its draft when cancelled', async () => {
  const { tabs } = fixture(2)
  const path = 'original.recall.md', key = documentKey('workspace', path)
  const note = newNoteDocument('Original draft', 'original', 'block', 'Unsaved review')
  const file = createWorkbenchTab('tab-1', { kind: 'file', workspaceId: 'workspace', regionId: 'region-1', path })
  const draft = { path, content: serializeNoteDocument(note), revision: 'draft-revision' }
  useAppStore.setState({ tabs: { ...tabs, [file.id]: file }, documents: { [key]: draft }, dirtyDocuments: { [key]: true } })
  const apply = vi.spyOn(useAppStore.getState(), 'applyWorkbenchClose')
  await dom.render(<WorkspaceWorkbench workspaceId="workspace" />)
  const menu = await tabMenu('tab-0')
  await act(async () => menu('Close Tabs to the Right').click())
  expect(document.querySelector('.confirmation-dialog__subject')?.textContent).toBe('Unsaved review')
  await cancelTabClose()
  expect(apply).not.toHaveBeenCalled()
  expect(useAppStore.getState().documents[key]).toBe(draft)
  expect(useAppStore.getState().dirtyDocuments[key]).toBe(true)
})

it.each([true, false])('prepares the next Tab by its own name only after the first Keep receipt confirms (%s)', async confirmed => {
  const { sessions, tabs } = fixture(3)
  const prepare = vi.spyOn(useAppStore.getState(), 'prepareWorkbenchClose')
  // Only the durable apply result is controlled. Both alternatives come from the actual close planner.
  let complete!: (confirmed: boolean) => void
  const apply = vi.spyOn(useAppStore.getState(), 'applyWorkbenchClose').mockImplementationOnce(() =>
    new Promise(resolve => { complete = resolve }))
  const stop = vi.spyOn(api.sessions, 'stop')
  await dom.render(<WorkspaceWorkbench workspaceId="workspace" />)
  const menu = await tabMenu('tab-2')
  await act(async () => menu('Close Tabs to the Left').click())
  expect(document.querySelector('.confirmation-dialog__subject')?.textContent).toBe('Original 0')
  const keep = [...document.querySelectorAll<HTMLButtonElement>('.confirmation-dialog button')].find(button => button.textContent === 'Keep Session & Close')!
  await act(async () => keep.click())
  expect(apply).toHaveBeenCalledTimes(1)
  expect(apply.mock.calls[0]![0]).toBe(await prepare.mock.results[1]!.value)
  expect(apply.mock.calls[0]![0].plan).toMatchObject({ target: { tabId: 'tab-0' }, keepAgentSessions: true })
  expect(document.querySelector('.confirmation-dialog')).toBeNull()
  expect(prepare).toHaveBeenCalledTimes(2)
  await act(async () => {
    useAppStore.setState({ agentNames: { 'owned-1': 'Second original Agent' } })
    complete(confirmed)
  })
  if (confirmed) {
    expect(prepare.mock.calls.map(([input]) => input.target.tabId)).toEqual(['tab-0', 'tab-0', 'tab-1', 'tab-1'])
    expect(document.querySelector('.confirmation-dialog__subject')?.textContent).toBe('Second original Agent')
    await cancelTabClose()
  } else {
    expect(document.querySelector('.confirmation-dialog')).toBeNull()
    expect(prepare).toHaveBeenCalledTimes(2)
  }
  expect(apply).toHaveBeenCalledTimes(1)
  expect(stop).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs).toBe(tabs)
  expect(useAppStore.getState().agentComposerDrafts['owned-0']).toBe('Original unsent draft')
  expect(useAppStore.getState().sessions.slice(0, sessions.length)).toEqual(sessions)
})

function Reactions({ id, enabled }: { id: string; enabled: boolean }) {
  const render = useConversationReactions(id, enabled)
  return <div data-reaction-owner={id}>{render({ kind: 'native', agentSessionId: id, providerId: 'codex', nativeSessionId: `native-${id}`, recordId: 'reply' })}</div>
}
it('keeps reaction provider/config/queue facts live while hidden and after reveal', async () => {
  fixture(1)
  await dom.render(<Reactions id="owned-0" enabled={false} />)
  expect(dom.container.querySelector('.conversation-reactions')).toBeNull()
  const only = { ...PROMPT_REACTION_STARTERS[0]!, providerId: 'traex' }
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, composerShortcuts: [only] },
    sessions: state.sessions.map(session => session.kind === 'agent' && session.id === 'owned-0' ? { ...session, providerId: 'traex' } : session) })))
  await dom.render(<Reactions id="owned-0" enabled />)
  expect(dom.container.querySelectorAll('.conversation-reactions__choice')).toHaveLength(1)
  await act(async () => useAppStore.setState({ agentSteerQueues: { 'owned-0': [{ operationId: 'original-reaction', text: only.body,
    status: 'failed', promptCondition: null, error: 'Original reaction delivery is unknown', reaction: { code: only.keyword,
      replySource: { kind: 'native', agentSessionId: 'owned-0', providerId: 'codex', nativeSessionId: 'native-owned-0', recordId: 'reply' } } }] } }))
  expect(dom.container.textContent).toContain('Original reaction delivery is unknown')
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, composerShortcuts: [] } })))
  expect(dom.container.querySelector('.conversation-reactions')).toBeNull()
})
function Attention() { useAgentAttentionNotifications(); return null }
it.each([1, 32, 100])('avoids attention scans for working and timeline clocks at %i peer Sessions', async count => {
  const reads = countPeerStatusReads(count)
  const badge = vi.spyOn(api.ui, 'setAgentAttentionCount').mockResolvedValue(true)
  const notify = vi.spyOn(api.ui, 'notifyAgentAttention').mockResolvedValue({ status: 'shown', presentation: 'as-requested' })
  await dom.render(<Attention />)
  await status('unrelated', 'working', 2)
  expect(reads()).toBeGreaterThanOrEqual(count)
  const before = reads()
  await status('unrelated', 'working', 3)
  expect(useAppStore.getState().sessions.at(-1)?.status.observedAt).toBe(3)
  await appendTimeline(1, 4)
  await appendTimeline(2, 5)
  sample('attention-clock', count, { peerReads: reads() - before })
  expect(reads() - before).toBe(0)
  expect(notify).not.toHaveBeenCalled()
  expect(badge.mock.calls).toEqual([[0]])
  await status('unrelated', 'waiting', 6)
  expect(notify).toHaveBeenCalledTimes(1)
  expect(badge.mock.calls).toEqual([[0], [1]])
})

it.each([[1, false], [100, false], [100, true]] as const)(
  'reasserts a previous badge after a lost receipt with %i peers (changed in flight: %s)', async (count, inFlight) => {
    const reads = countPeerStatusReads(count)
    const report = vi.spyOn(useAppStore.getState(), 'reportError')
    const notify = vi.spyOn(api.ui, 'notifyAgentAttention').mockResolvedValue({ status: 'shown', presentation: 'as-requested' })
    let rejectWrite!: (error: Error) => void
    const badge = vi.spyOn(api.ui, 'setAgentAttentionCount').mockResolvedValue(true)
      .mockResolvedValueOnce(true).mockImplementationOnce(() => new Promise((_, reject) => { rejectWrite = reject }))
    await dom.render(<Attention />)
    await status('unrelated', 'working', 2)
    await status('unrelated', 'waiting', 3)
    if (inFlight) await status('unrelated', 'working', 4)
    expect(badge.mock.calls).toEqual([[0], [1]])
    await act(async () => rejectWrite(new Error('Lost Dock receipt')))
    expect(report.mock.calls.at(-1)?.[1]).toMatchObject({ kind: 'process-degraded', event: { source: 'desktop-notifications' } })
    if (!inFlight) {
      expect(badge.mock.calls).toEqual([[0], [1]])
      await status('unrelated', 'working', 4)
    }
    expect.soft(badge.mock.calls).toEqual([[0], [1], [0]])
    const before = reads()
    expect(before).toBeGreaterThanOrEqual(count)
    await appendTimeline(1, 5)
    await appendTimeline(2, 6)
    sample('badge-recovery', count, { inFlight, peerReads: reads() - before })
    expect(reads() - before).toBe(0)
    expect(badge.mock.calls).toEqual([[0], [1], [0]])
    expect(notify).toHaveBeenCalledTimes(1)
  })

it('retries a failed badge on a repeated state and preserves per-Run crash reports and pending requests', async () => {
  fixture(1)
  const badge = vi.spyOn(api.ui, 'setAgentAttentionCount').mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue(true)
  const report = vi.spyOn(useAppStore.getState(), 'reportError')
  await dom.render(<Attention />)
  expect(badge.mock.calls).toEqual([[0]])
  await appendTimeline(1, 2)
  expect(badge.mock.calls).toEqual([[0], [0]])
  const session = useAppStore.getState().sessions.at(-1)!
  if (session.kind !== 'agent') throw new Error('Expected the original Agent')
  const replace = async (next: typeof session) => act(async () => useAppStore.setState(({ sessions }) =>
    ({ sessions: replaceSessionPresentation(sessions, sessions.at(-1)!, next) })))
  await replace({ ...session, pendingInteraction: { kind: 'question', id: 'attention-request', agentSessionId: session.id,
    evidence: { source: 'native-hook', observedAt: 3, run: session.control.run },
    questions: [{ id: 'question', title: 'Release', prompt: 'Which release?', options: [], acceptsText: true }] } })
  expect(badge.mock.calls.at(-1)).toEqual([1])
  await replace(session)
  expect(badge.mock.calls.at(-1)).toEqual([0])
  report.mockClear()
  const crash = { ...session, processState: 'exited' as const,
    status: { ...session.status, state: 'exited' as const, exitReason: 'crashed' as const } }
  await replace(crash)
  await replace({ ...crash, updatedAt: 4 })
  expect(report).toHaveBeenCalledTimes(1)
  const control = { ...session.control, run: { runId: 'next-run' } }
  await replace({ ...crash, control })
  expect(report).toHaveBeenCalledTimes(2)
  expect(report.mock.calls.at(-1)?.[1]).toMatchObject({ kind: 'agent-broken', subject: control })
})

it.each([1, 32, 100])('reuses structural visibility but reconciles current attention facts at %i Tabs', async count => {
  const f = fixture(count)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const notify = vi.spyOn(api.ui, 'notifyAgentAttention').mockResolvedValue({ status: 'shown', presentation: 'as-requested' })
  vi.spyOn(api.ui, 'setAgentAttentionCount').mockResolvedValue(true)
  await dom.render(<Attention />)
  await status('unrelated', 'working')
  reset(); notify.mockClear()
  await status('unrelated', 'waiting', Date.now() + 1)
  sample('attention', count, { notifications: notify.mock.calls.length })
  expect(counts().visibility ?? 0).toBe(0)
  expect(notify).toHaveBeenCalledTimes(1)
  // A real active Tab change invalidates the cached structure. The newly visible
  // Session must be suppressed; the old front Session is now off screen.
  const other = createWorkbenchTab('new-tab', { kind: 'agent', phase: 'attached', workspaceId: 'workspace', regionId: 'new-region', sessionId: 'new-visible' })
  await act(async () => useAppStore.setState(state => ({ tabs: { ...state.tabs, [other.id]: other },
    layouts: { workspace: { ...f.layout, groups: f.layout.groups.map(group => ({ ...group, tabOrder: [...group.tabOrder, other.id], activeTabId: other.id })) } },
    sessions: [...state.sessions, { ...composerSession('new-visible'), status: { state: 'working', source: 'native-hook', observedAt: Date.now() } }] })))
  expect(counts().visibility).toBeGreaterThan(0)
  notify.mockClear(); reset()
  await status('new-visible', 'done', Date.now() + 2)
  expect(notify).not.toHaveBeenCalled()
  await status('owned-0', 'done', Date.now() + 3)
  expect(notify).toHaveBeenCalledTimes(1)
  expect(counts().visibility ?? 0).toBe(0)
})

function countPeerStatusReads(count: number, withNotices = false) {
  const { sessions } = fixture(count)
  let reads = 0
  for (const session of sessions) {
    if (withNotices) session.timelineObservation = { code: 'HISTORY_FAULT', message: 'Original history fault', run: session.control.run }
    const original = session.status
    Object.defineProperty(session, 'status', { get() { reads++; return original } })
  }
  return () => reads
}

async function appendTimeline(revision: number, observedAt: number) {
  const agentSessionId = 'unrelated'
  const item = { id: `reply-${revision}`, agentSessionId, kind: 'assistant_message' as const, source: 'native-hook' as const,
    title: 'Reply', status: 'complete' as const, content: 'Original reply', createdAt: observedAt, updatedAt: observedAt }
  const mutation = { type: 'append' as const, agentSessionId, item }
  const [normalized] = applyAgentTimelineMutation([], mutation)
  const event = { type: 'agent-timeline' as const, agentSessionId, sourceHostId: 'local', revision, mutation,
    stream: { epoch: 'notice-timeline', revision, sequence: revision, origin: 'beginning' as const, gaps: [] },
    position: { id: item.id, firstSequence: revision, sequence: revision, revision: conversationRevision(normalized!) },
    evidence: { source: 'native-hook' as const, observedAt, run: { runId: 'run-unrelated' } } }
  const published = revision === 1 ? event : agentTimelineAppendPreview(event)
  expect(published).toBeDefined()
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: published! }))
  const state = useAppStore.getState()
  expect(state.timelines[agentSessionId]?.revision).toBe(revision)
  expect(state.sessions.at(-1)?.updatedAt).toBe(observedAt)
}

async function directoryListenerCost(count: number) {
  const target = fixture(1).sessions[0]!
  const { hostId, workspacePath: path } = target
  let reads = 0, siblingPathReads = 0
  Object.defineProperty(target, 'workspacePath', { get() { reads++; return path } })
  const siblingPath = (index: number) => path + '/sibling-' + index
  const scopes = Array.from({ length: count + 1 }, (_, i) => [{ hostId, get path() {
    if (!i) return path
    siblingPathReads++
    return siblingPath(i)
  } }])
  function Folder({ index }: { index: number }) {
    const sessions = useDirectorySessions(scopes[index]!)
    return <output>{sessions.find(session => session.id === target.id)?.status.state}</output>
  }
  await dom.render(<>{scopes.map((_, index) => <Folder key={index} index={index} />)}</>)
  const rows = () => [...dom.container.querySelectorAll('output')].map(row => row.textContent)
  expect(rows()).toEqual(['running', ...Array(count).fill('')])
  expect(reads).toBeGreaterThan(0)
  expect(siblingPathReads).toBeGreaterThanOrEqual(count)
  reset(); reads = siblingPathReads = 0
  await status(target.id, 'working')
  const cost = { targetPathReads: reads, siblingPathReads }
  sample('directory-listeners', count, cost)
  expect(rows()).toEqual(['working', ...Array(count).fill('')])
  const { sessions } = useAppStore.getState()
  const current = sessions[0]!
  await act(async () => useAppStore.setState({ sessions: replaceSessionPresentation(sessions, current,
    { ...current, workspacePath: siblingPath(count) }) }))
  expect(rows()).toEqual([...Array(count).fill(''), 'working'])
  expect(siblingPathReads).toBeGreaterThan(0)
  await act(async () => useAppStore.setState({ sessions: [] }))
  expect(rows().every(row => !row)).toBe(true)
  await dom.render(null)
  return cost
}

it('routes the actual updated row past mounted sibling directories on the same Host', async ({ task }) => {
  const one = await directoryListenerCost(1)
  const many = await directoryListenerCost(100)
  Object.assign(task.meta, { benchmark: { 'directory-listeners-1': one, 'directory-listeners-100': many } })
  expect(one.targetPathReads).toBeGreaterThan(0)
  expect(many).toEqual(one)
  expect(many.siblingPathReads).toBe(0)
})

it('keeps both Host owners of one SID when a project group member leaves and reenters the directory', async () => {
  const now = Date.now()
  const local = { ...composerSession('same-session'), label: 'Original local', status: { state: 'working' as const,
    source: 'native-hook' as const, observedAt: now } }
  const remote = { ...local, hostId: 'remote', label: 'Original remote',
    control: { ...local.control, hostId: 'remote', run: { runId: 'original-remote-run' } } }
  const projects = [local, remote].map(({ hostId, workspacePath }) => {
    const workspace = { ...composerConfig.workspaces[0]!, hostId, id: 'workspace-' + hostId, path: workspacePath }
    return { hostId, repoPath: workspacePath, id: hostId, name: hostId, preferredWorkspaceId: workspace.id,
      workspaces: [workspace, { ...workspace, id: workspace.id + '-alias' }] }
  })
  const selectSession = vi.fn(), reportError = vi.fn()
  useAppStore.setState({ sessions: [local, remote], tabs: {}, layouts: {}, selectSession, reportError, timelines: {},
    agentFocus: { execution: { sessionId: local.id, history: [] }, pmo: { sessionId: null } },
    agentNames: { [local.id]: 'Single-owner name' },
    projectGroups: [{ groupId: 'paired', name: 'Paired', projectIds: projects.map(project => project.id) }],
    collapsedProjectGroups: { 'project-group:paired': true } })
  await dom.render(<ProjectGroupsTree projects={projects} onOpen={vi.fn()} query="" activeProjectId={null}
    onCreate={vi.fn()} onEdit={vi.fn()} onDissolve={vi.fn()} visible />)
  const trigger = () => dom.container.querySelector<HTMLButtonElement>('.project-group__heading .project-activity')!
  expect(trigger().getAttribute('aria-label')).toContain('2 Working')
  async function replace(path: string) {
    const { sessions } = useAppStore.getState()
    await act(async () => useAppStore.setState({ sessions: replaceSessionPresentation(sessions, sessions[1]!, { ...remote, workspacePath: path }) }))
  }
  await replace(remote.workspacePath + '/outside')
  expect(trigger().getAttribute('aria-label')).toContain('1 Working')
  await replace(remote.workspacePath)
  expect(trigger().getAttribute('aria-label')).toContain('2 Working')
  await act(async () => trigger().dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', buttons: 0 })))
  const cards = () => [...document.querySelectorAll<HTMLButtonElement>('.project-activity-menu .focus-context')]
  function expectAmbiguous() {
    const subjects = cards()
    expect(subjects.map(card => card.dataset.activityPosition)).toEqual([local, remote].map(session => JSON.stringify([session.hostId, session.id])))
    expect.soft(subjects.filter(card => card.classList.contains('is-selected'))).toHaveLength(0)
    expect.soft(subjects[0]!.textContent).toContain(local.label)
    expect.soft(subjects[1]!.textContent).toContain(remote.label)
  }
  expectAmbiguous()
  await replace(remote.workspacePath + '/outside')
  expect(cards()).toHaveLength(1)
  expect(cards()[0]!.classList.contains('is-selected')).toBe(false)
  expect(cards()[0]!.textContent).toContain(local.label)

  // Membership of this menu alone cannot resolve a Store-wide ID collision.
  await act(async () => useAppStore.setState({ sessions: [local] }))
  expect(cards()[0]!.classList.contains('is-selected')).toBe(true)
  expect(cards()[0]!.textContent).toContain('Single-owner name')
  await act(async () => useAppStore.setState({ sessions: [local, remote] }))
  expectAmbiguous()
  for (const card of cards()) await act(async () => card.click())
  expect(selectSession).not.toHaveBeenCalled()
  expect(reportError).toHaveBeenCalledTimes(2)
})

it('keeps a retained activity card bound to its original Agent across SID reuse and a new Run', async () => {
  const original = composerSession('presentation')
  const selectSession = vi.fn().mockReturnValue(true), reportError = vi.fn()
  useAppStore.setState({ sessions: [original], tabs: {}, layouts: {}, selectSession, reportError, timelines: {},
    agentFocus: { execution: { sessionId: original.id, history: [] }, pmo: { sessionId: null } },
    agentNames: { [original.id]: 'Original name' } })
  await dom.render(<ProjectActivity sessions={[original]} />)
  const trigger = dom.container.querySelector<HTMLButtonElement>('.project-activity')!
  await act(async () => trigger.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', buttons: 0 })))
  const card = document.querySelector<HTMLButtonElement>('.project-activity-menu .focus-context')!
  const changed = { ...original, control: { ...original.control, agentSessionId: 'another-agent' } }
  await act(async () => useAppStore.setState({ sessions: [changed] }))
  await act(async () => card.click())
  expect(selectSession).not.toHaveBeenCalled()
  expect(reportError).toHaveBeenCalledTimes(1)
  expect(card.isConnected).toBe(true)
  expect(card.classList.contains('is-selected')).toBe(false)
  expect(card.textContent).not.toContain('Original name')

  const resumed = { ...original, control: { ...original.control, run: { runId: 'new-original-run' } } }
  await act(async () => useAppStore.setState({ sessions: [resumed] }))
  expect(card.classList.contains('is-selected')).toBe(true)
  expect(card.textContent).toContain('Original name')
  await act(async () => card.click())
  expect(selectSession).toHaveBeenCalledWith(original.id)
  expect(reportError).toHaveBeenCalledTimes(1)
})

it.for([1, 100])('projects directory changes from current slots without rereading %i peer directories', async (count, { task }) => {
  const { sessions } = fixture(count)
  const before = useAppStore.getState().sessions
  const target = before.at(-1)!
  const { hostId, workspacePath: path } = target
  let peerReads = 0, scopeReads = 0
  sessions.forEach((peer, i) => {
    const other = path + '/outside-' + i
    Object.defineProperty(peer, 'workspacePath', { get() { peerReads++; return other } })
  })
  const directories = [{ hostId, get path() { scopeReads++; return path } }]
  function Members({ visible = true }) {
    const members = useDirectorySessions(directories, visible)
    return <output>{members.map(session => [session.id, session.status.state].join('/')).join(' ')}</output>
  }
  await dom.render(<Members />)
  const text = () => dom.container.querySelector('output')?.textContent
  expect(text()).toBe('unrelated/running')
  expect(peerReads).toBeGreaterThanOrEqual(count)
  expect(scopeReads).toBeGreaterThan(0)
  reset(); peerReads = scopeReads = 0
  await status(target.id, 'working')
  expect(text()).toBe('unrelated/working')
  expect(sessionPresentationsAtPath(before, hostId, path)[0]).toBe(target)
  expect(target.status.state).toBe('running')
  const current = useAppStore.getState().sessions
  expect(sessionPresentationsAtPath(current, hostId, path)[0]).toBe(current.at(-1))
  const peerPathReads = peerReads
  scopeReads = 0
  await status('owned-0', 'working')
  await act(async () => useAppStore.getState().setAgentComposerDraft('owned-0', 'New unsent draft'))
  const cost = { peerPathReads, scopeReads }
  sample('directory-slots', count, cost)
  Object.assign(task.meta, { benchmark: { [`directory-slots-${count}`]: cost } })
  expect(cost).toEqual({ peerPathReads: 0, scopeReads: 0 })
  expect(text()).toBe('unrelated/working')

  async function move(nextHost: string, nextPath: string) {
    const { sessions } = useAppStore.getState()
    const source = sessions.at(-1)!
    if (source.kind !== 'agent') throw Error('Missing original Agent')
    const next = { ...source, hostId: nextHost, workspacePath: nextPath, control: { ...source.control, hostId: nextHost } }
    await act(async () => useAppStore.setState({ sessions: replaceSessionPresentation(sessions, source, next) }))
  }
  await move('remote', path)
  expect(text()).toBe('')
  await move(hostId, path + '/moved')
  expect(sessionPresentationChildPaths(useAppStore.getState().sessions, hostId, path).has(path + '/moved')).toBe(true)
  expect(text()).toBe('')
  await move(hostId, path)
  expect(sessionPresentationChildPaths(useAppStore.getState().sessions, hostId, path).has(path + '/moved')).toBe(false)
  expect(text()).toBe('unrelated/working')
  await dom.render(<Members visible={false} />)
  await move(hostId, path + '/outside')
  expect(text()).toBe('unrelated/working')
  await dom.render(<Members />)
  expect(text()).toBe('')
})

it.each([1, 500])('retains the original Host index across status and timeline publications with %i foreign aliases', async count => {
  fixture(1)
  const local = composerSession('unrelated')
  let reads = 0
  const peers = Array.from({ length: count }, (_, i) => {
    const hostId = `peer-${i}`
    const control = { ...local.control, hostId }
    return { ...local, hostId, id: `peer-view-${i}`, get control() { reads++; return control } }
  })
  useAppStore.setState({ sessions: [...peers, local] })
  const at = Date.now()
  await status(local.id, 'working', at)
  expect(useAppStore.getState().sessions.at(-1)?.status.state).toBe('working')
  expect(reads).toBeGreaterThanOrEqual(count)
  reads = 0
  await appendTimeline(1, at + 1)
  await appendTimeline(2, at + 2)
  await status(local.id, 'waiting', at + 3)
  expect(reads).toBe(0)
  const current = useAppStore.getState()
  expect(current.sessions.at(-1)?.status.state).toBe('waiting')
  expect(current.sessions[0]).toBe(peers[0])
  expect(current.sessions.at(-1)?.control).toBe(local.control)
  expect(current.timelines[peers[0]!.id]).toBeUndefined()
})

it.each([1, 32, 100])('keeps global notices quiet on committed timeline and preview clocks at %i peer Sessions', async count => {
  const reads = countPeerStatusReads(count)
  await dom.render(<Profiler id="notices" onRender={() => { commitCount++ }}><GlobalSystemNotices /></Profiler>)
  const now = Date.now()
  await status('unrelated', 'working', now)
  expect(reads()).toBeGreaterThanOrEqual(count)
  const before = reads()
  reset(); commitCount = 0
  await appendTimeline(1, now + 1)
  await appendTimeline(2, now + 2)
  sample('notice-clock', count, { commits: commitCount, peerReads: reads() - before })
  expect({ commits: commitCount, peerReads: reads() - before }).toEqual({ commits: 0, peerReads: 0 })
  const bell = dom.container.querySelector('.global-system-notices__trigger')!
  const previous = bell.getAttribute('aria-label')
  const { sessions } = useAppStore.getState(), target = sessions.at(-1)!
  vi.spyOn(Date, 'now').mockReturnValue(now + msUntilSemanticStatusStale(target.status, now) + 1)
  await act(async () => useAppStore.setState({ sessions: replaceSessionPresentation(sessions, target, { ...target }) }))
  expect(bell.getAttribute('aria-label')).not.toBe(previous)
})

// Hooks publish status first. ACP and transcript updates publish the Session first.
async function pairedNoticeStatus(source: 'acp' | 'native-hook' | 'native-transcript', state: 'working' | 'waiting' | 'error',
  observedAt: number, revision: number) {
  const { providerId, executorId, hostId, workspacePath, control: { run, agentSessionId } } = composerSession('unrelated')
  const failure = state === 'error' ? { failure: { code: 'AGENT_MODEL_OVERLOADED' as const, message: 'Original request failed',
    nativeTurnId: 'original-turn', recovery: 'Retry later.' } } : {}
  const status = { type: 'agent-status' as const, agentSessionId, state, ...failure, evidence: { source, observedAt, run } }
  const snapshot = { type: 'agent-session' as const, session: { kind: 'agent' as const, agentSessionId, providerId, executorId,
    hostId, workspacePath, run, retiredRuns: [], createdAt: 1, updatedAt: observedAt,
    semanticStatus: { state, source, observedAt, ...failure, stateEnteredAt: observedAt, currentActivityRevision: revision, evidenceRevision: revision } } }
  for (const event of source === 'native-hook' ? [status, snapshot] : [snapshot, status]) {
    await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId, event }))
  }
}

it.each([1, 32, 100])('keeps unchanged global inbox on fresh status transitions alongside %i peer notices', async count => {
  const reads = countPeerStatusReads(count, true)
  const stringify = JSON.stringify
  const key = stringify(['local', 'owned-0', 'timeline-observation'])
  let signatureChars = 0
  const spy = vi.spyOn(JSON, 'stringify').mockImplementation((value, ...args) => {
    const result = stringify(value, ...args)
    if (value && typeof value === 'object' && Object.hasOwn(value, key)) signatureChars += result.length
    return result
  })
  try {
    await dom.render(<Profiler id="notices" onRender={() => { commitCount++ }}><GlobalSystemNotices /></Profiler>)
    const now = Date.now()
    await status('unrelated', 'working', now)
    const bell = dom.container.querySelector('.global-system-notices__trigger')!
    const label = bell.getAttribute('aria-label')
    const before = reads()
    expect(before).toBeGreaterThanOrEqual(count)
    expect(signatureChars).toBeGreaterThan(0)
    reset(); commitCount = 0; signatureChars = 0
    await status('unrelated', 'waiting', now + 1)
    const measured = { commits: commitCount, peerReads: reads() - before, signatureChars }
    sample('notice-fresh-status', count, measured)
    expect(useAppStore.getState().sessions.at(-1)?.status.state).toBe('waiting')
    expect(bell.getAttribute('aria-label')).toBe(label)
    expect(measured).toEqual({ commits: 0, peerReads: 0, signatureChars: 0 })
    for (const [source, revision] of [['acp', 2], ['native-hook', 4]] as const) {
      await pairedNoticeStatus(source, 'working', now + revision, revision - 1)
      const baseline = reads()
      reset(); commitCount = 0; signatureChars = 0
      await pairedNoticeStatus(source, 'waiting', now + revision + 1, revision)
      const paired = { commits: commitCount, peerReads: reads() - baseline, signatureChars }
      sample('notice-paired-' + source, count, paired)
      expect(useAppStore.getState().sessions.at(-1)).toMatchObject({
        status: { state: 'waiting' }, semanticStatus: { source, state: 'waiting', currentActivityRevision: revision } })
      expect(bell.getAttribute('aria-label')).toBe(label)
      expect(paired).toEqual({ commits: 0, peerReads: 0, signatureChars: 0 })
    }
  } finally { spy.mockRestore() }
})

it.for([1, 100])('checks only the changed notice owner when full working receipts advance beside %i peers', async (count, { task }) => {
  const reads = countPeerStatusReads(count, true)
  const { providerId, executorId, hostId, workspacePath, control: { run, agentSessionId } } = composerSession('unrelated')
  const start = Date.now()
  async function publish(sequence: number, source: 'native-hook' | 'native-transcript') {
    const observedAt = start + sequence
    const session = { kind: 'agent' as const, agentSessionId, providerId, executorId, hostId, workspacePath, run, retiredRuns: [],
      createdAt: 1, updatedAt: observedAt, retainedTaskActivityAt: observedAt, taskHistoryRunId: run.runId,
      nativeBinding: { source: 'native-hook' as const, run, observedAt },
      semanticStatus: { state: 'working' as const, source, observedAt, detail: `Working observation ${sequence}`,
        stateEnteredAt: start, currentActivityRevision: sequence + 1, evidenceRevision: sequence + 1 } }
    await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId, event: { type: 'agent-session', session } }))
    expect(useAppStore.getState().sessions.at(-1)).toMatchObject({ retainedTaskActivityAt: observedAt,
      nativeBinding: { observedAt }, semanticStatus: { source, observedAt }, control: { agentSessionId, run } })
  }
  await publish(0, 'native-hook')
  await dom.render(<Profiler id="notices" onRender={() => { commitCount++ }}><GlobalSystemNotices /></Profiler>)
  const bell = dom.container.querySelector('.global-system-notices__trigger')!
  const label = bell.getAttribute('aria-label')
  const before = reads()
  expect(before).toBeGreaterThanOrEqual(count)
  reset(); commitCount = 0
  await publish(1, 'native-hook')
  await publish(2, 'native-transcript')
  const cost = { commits: commitCount, peerReads: reads() - before }
  sample('notice-working-receipts', count, cost)
  Object.assign(task.meta, { benchmark: { [`notice-working-receipts-${count}`]: cost } })
  expect(cost).toEqual({ commits: 0, peerReads: 0 })
  expect(bell.getAttribute('aria-label')).toBe(label)

  await pairedNoticeStatus('native-transcript', 'error', start + 3, 4)
  await toggleNotificationCenter(dom.container, 'open')
  const key = JSON.stringify([hostId, agentSessionId, 'provider-request'])
  const row = () => currentNotificationRows(dom.container).find(item => item.dataset.noticeId === key)
  expect(row()?.textContent).toContain('Agent request failed')
  await publish(4, 'native-hook')
  expect(row()).toBeUndefined()
})

it('updates the original notice from a paired Session even when its display stays disconnected', async () => {
  fixture(1)
  const now = Date.now(), selectSession = vi.fn()
  useAppStore.setState({ selectSession })
  await pairedNoticeStatus('native-transcript', 'working', now, 1)
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: {
    type: 'connection-state', state: 'lost', observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' },
    evidence: { source: 'agentmux', observedAt: now + 1 } } }))
  const disconnected = useAppStore.getState().sessions.at(-1)!.status
  expect(disconnected.state).toBe('disconnected')
  await dom.render(<GlobalSystemNotices />)
  await toggleNotificationCenter(dom.container, 'open')
  const key = JSON.stringify(['local', 'unrelated', 'provider-request'])
  const row = () => currentNotificationRows(dom.container).find(item => item.dataset.noticeId === key)
  expect(row()).toBeUndefined()
  await pairedNoticeStatus('native-transcript', 'error', now + 2, 2)
  expect(useAppStore.getState().sessions.at(-1)!.status).toBe(disconnected)
  expect(row()?.dataset.unread).toBe('true')
  await act(async () => row()!.querySelector<HTMLButtonElement>('.notification-item__action')!.click())
  expect(selectSession).toHaveBeenCalledWith('unrelated')
  await pairedNoticeStatus('native-transcript', 'working', now + 3, 3)
  await toggleNotificationCenter(dom.container, 'open')
  expect(row()).toBeUndefined()
})

it('expires a silent paired notice on the window clock without another Store event', async () => {
  function Clock() { useAgentStatusDecay(); return null }
  fixture(1)
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    await pairedNoticeStatus('native-hook', 'waiting', Date.now(), 1)
    await dom.render(<><Clock /><GlobalSystemNotices /></>)
    await toggleNotificationCenter(dom.container, 'open')
    const key = JSON.stringify(['local', 'unrelated', 'activity-observation'])
    const row = () => currentNotificationRows(dom.container).find(item => item.dataset.noticeId === key)
    const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms) })
    await advance(1)
    await pairedNoticeStatus('native-hook', 'working', Date.now(), 2)
    const delay = msUntilSemanticStatusStale(useAppStore.getState().sessions.at(-1)!.status, Date.now())
    expect(delay).toBeGreaterThan(1)
    await advance(1)
    await pairedNoticeStatus('native-hook', 'working', Date.now(), 3)
    await advance(delay - 1)
    expect(row()).toBeUndefined()
    await advance(1)
    expect(row()?.textContent).toContain('Activity signal expired')
  } finally { vi.useRealTimers() }
})

it('keeps a read notice until its original cause changes, then opens the correct Session', async () => {
  fixture(1)
  const selectSession = vi.fn()
  useAppStore.setState({ selectSession })
  await dom.render(<GlobalSystemNotices />)
  const now = Date.now()
  const key = JSON.stringify(['local', 'unrelated', 'provider-request'])
  const row = () => currentNotificationRows(dom.container).find(item => item.dataset.noticeId === key)
  const fail = (message: string, observedAt: number) => act(async () => useAppStore.getState().applyEvent({
    type: 'core', hostId: 'local', event: { type: 'agent-status', agentSessionId: 'unrelated', state: 'error',
      evidence: { source: 'native-hook', observedAt },
      failure: { code: 'AGENT_MODEL_OVERLOADED', message, nativeTurnId: 'same-turn', recovery: 'Retry later.' } }
  }))
  await status('unrelated', 'working', now)
  await status('unrelated', 'waiting', now + 1)
  await fail('First failure', now + 2)
  await toggleNotificationCenter(dom.container, 'open')
  expect(row()?.dataset.unread).toBe('true')
  await markShownNotificationsRead(dom.container)
  const receipt = () => useAppStore.getState().noticeReadReceipts['global:sessions']?.[key]
  const read = receipt()
  expect(read).toBeTruthy()
  await fail('First failure', now + 3)
  expect(receipt()).toBe(read)
  expect(row()?.dataset.unread).toBe('false')
  await fail('Changed failure', now + 4)
  expect(receipt()).toBeUndefined()
  expect(row()?.dataset.unread).toBe('true')
  await toggleNotificationDetails(row()!)
  expect(row()?.textContent).toContain('Changed failure')
  await act(async () => row()!.querySelector<HTMLButtonElement>('.notification-item__action')!.click())
  expect(selectSession).toHaveBeenCalledWith('unrelated')
  await status('unrelated', 'working', now + 5)
  await toggleNotificationCenter(dom.container, 'open')
  expect(row()).toBeUndefined()
})

it.each(['status', 'child', 'currentActivity', 'mainSessionActivity', 'semanticStatus'] as const)(
  'refreshes a peer after its %s expires before the presentation clock fires', async source => {
  const peer = fixture(1).sessions[0]!
  const now = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  const working = { state: 'working' as const, source: 'native-hook' as const, observedAt: now }
  if (source === 'status' || source === 'semanticStatus') peer[source] = working
  else if (source === 'child') {
    peer.nativeSessionId = 'parent'
    peer.nativeSubagents = { providerId: peer.providerId, run: peer.control.run, nativeSessionId: 'parent', unconfirmed: false,
      sessions: [{ nativeAgentId: 'child', hookReceiptId: 'start', state: 'working', phase: 'running', observedAt: now }] }
  } else {
    peer[source] = { state: 'active', nativeSessionId: 'parent', nativeTurnId: 'turn', sourceId: 'channel', sequence: 1,
      source: 'native-hook', run: peer.control.run, hookReceiptId: 'start', observedAt: now }
  }
  const expiry = now + msUntilSemanticStatusStale(working, now)
  expect(nextAgentStatusDecayDelayMs([peer], now)).toBe(expiry - now)
  await status('unrelated', 'waiting', now)
  await dom.render(<GlobalSystemNotices />)
  await toggleNotificationCenter(dom.container, 'open')
  const key = JSON.stringify(['local', peer.id, 'activity-observation'])
  const row = () => currentNotificationRows(dom.container).find(item => item.dataset.noticeId === key)
  if (source === 'semanticStatus') expect(row()?.textContent).toContain('Activity not confirmed')
  else expect(row()).toBeUndefined()
  clock.mockReturnValue(expiry)
  await status('unrelated', 'working', expiry)
  expect(row()).toBeDefined()
  expect(row()?.textContent).toContain(source === 'currentActivity' || source === 'mainSessionActivity'
    ? 'Activity not confirmed' : 'Activity signal expired')
})

it.each(['same collection', 'new queue owner'])('expires the latest status after silent transitions with %s', async change => {
  fixture(1)
  const now = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  await status('unrelated', 'waiting', now)
  await dom.render(<Profiler id="notices" onRender={() => { commitCount++ }}><GlobalSystemNotices /></Profiler>)
  await toggleNotificationCenter(dom.container, 'open')
  const key = JSON.stringify(['local', 'unrelated', 'activity-observation'])
  const row = () => currentNotificationRows(dom.container).find(item => item.dataset.noticeId === key)
  commitCount = 0
  await status('unrelated', 'working', now + 1)
  await status('unrelated', 'waiting', now + 2)
  await status('unrelated', 'working', now + 3)
  expect(commitCount).toBe(0)
  const { sessions } = useAppStore.getState()
  const target = sessions.at(-1)!
  expect(target.status.state).toBe('working')
  expect(row()).toBeUndefined()
  if (change === 'new queue owner') await act(async () => useAppStore.setState({ agentSteerQueues: {} }))
  clock.mockReturnValue(now + msUntilSemanticStatusStale(target.status, now))
  await act(async () => useAppStore.setState({ sessions }))
  expect(useAppStore.getState().sessions).toBe(sessions)
  expect(row()?.textContent).toContain('Activity signal expired')
})

it.each([1, 32, 100])('reuses unrelated global Session notice projections and fingerprints at %i Sessions', async count => {
  fixture(count)
  await dom.render(<GlobalSystemNotices />)
  expect(dom.container.querySelector('.global-system-notices')).not.toBeNull()
  reset()
  await status('unrelated', 'working')
  sample('global-notices', count)
  expect(counts().sessionNotices).toBe(1)
  // The changed Session may own new notices; every other original notice keeps
  // its view object and does not hash its complete text again.
  expect(counts().fingerprintHash ?? 0).toBeLessThanOrEqual(2)
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === 'owned-0' ? {
    ...session, timelineObservation: { code: 'ORIGINAL_HISTORY_FAULT', message: 'New original Session history fault', run: session.control.run }
  } : session) })))
  await toggleNotificationCenter(dom.container, 'open')
  const groupId = JSON.stringify(['agents', JSON.stringify(['agent', 'local', 'owned-0', 'run-owned-0'])])
  const group = [...dom.container.querySelectorAll<HTMLElement>('.notification-group')].find(item => item.dataset.groupId === groupId)
  expect(group).toBeDefined()
  const more = group!.querySelector<HTMLButtonElement>('.notification-group__more[aria-expanded="false"]')
  if (more) await act(async () => more.click())
  const notice = currentNotificationRows(dom.container).find(row => row.dataset.noticeId === JSON.stringify(['local', 'owned-0', 'timeline-observation']))
  expect(notice).toBeDefined()
  await toggleNotificationDetails(notice!)
  expect(dom.container.textContent).toContain('New original Session history fault')
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => {
    if (session.kind !== 'agent' || session.id !== 'owned-0') return session
    const { timelineObservation: _resolved, ...retained } = session
    return retained
  }) })))
  expect(dom.container.textContent).not.toContain('New original Session history fault')
  expect(useAppStore.getState().agentComposerDrafts['owned-0']).toBe('Original unsent draft')
})

it('invalidates notice time boundaries and exact read identity without caching a business verdict', () => {
  const now = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  const session = { ...composerSession('clock'), status: { state: 'working' as const, source: 'native-hook' as const, observedAt: now } }
  const select = createSessionServiceNoticeSelector()
  expect(select(session).some(item => item.id === 'activity-observation')).toBe(false)
  const first = select(session)
  expect(select(session)).toBe(first)
  clock.mockReturnValue(now + msUntilSemanticStatusStale(session.status, now) + 1)
  expect(select(session).some(item => item.id === 'activity-observation')).toBe(true)
  const notice: ServiceNoticeItem = { id: 'original', notice: { kind: 'indeterminate', notice: { step: 'Original', mode: 'Original cause', restore: 'Retry original' } } }
  const fingerprint = serviceNoticeFingerprint(notice)
  expect(serviceNoticeFingerprint(notice)).toBe(fingerprint)
  notice.notice.notice.mode = 'Changed cause'
  expect(serviceNoticeFingerprint(notice)).not.toBe(fingerprint)
  const changed = serviceNoticeFingerprint(notice)
  notice.observedAt = now + 1
  expect(serviceNoticeFingerprint(notice)).toBe(changed)
  notice.cause = 'exact-owner-cause'
  const owned = serviceNoticeFingerprint(notice)
  notice.notice.notice.mode = 'New display metadata'
  expect(serviceNoticeFingerprint(notice)).toBe(owned)
})

it.each([1, 32, 100])('shares exact previous/current immutable Session indexes across %i consumers', count => {
  let reads = 0
  const previous = Array.from({ length: count }, (_, i) => new Proxy(composerSession(`before-${i}`), {
    get(target, key, receiver) { if (key === 'id') reads++; return Reflect.get(target, key, receiver) }
  }))
  const current = [...previous, composerSession('new')]
  sessionPresentationById(previous); sessionPresentationById(current)
  reset(); reads = 0
  for (let i = 0; i < count; i++) {
    expect(sessionPresentationById(previous).get('before-0')).toBe(previous[0])
    expect(sessionPresentationById(current).get('new')?.id).toBe('new')
  }
  sample('session-index', count, { idReads: reads })
  expect(reads).toBe(0)
})

type ResourceContextProbe = {
  phase: string
  counts: Record<string, Counts>
  count(kind: string, stage: string, regionId: string): void
}
const resourceProbe: ResourceContextProbe = (globalThis as typeof globalThis & { __rendererResourceContextProbe: ResourceContextProbe }).__rendererResourceContextProbe = {
  phase: '', counts: {},
  count(kind, stage, regionId) {
    if (!this.phase) return
    const row = this.counts[this.phase] ??= {}, key = `${kind}:${stage}:${regionId}`
    row[key] = (row[key] ?? 0) + 1
  }
}
let updateResourceRelease: (value: SurfaceMemoryBudgetState) => void
let updateResourceConfirmation: (value: BrowserControlConfirmation) => void
let originalResourceConfirmation: BrowserControlConfirmation
function ResourceContextWorkbench() {
  const [released, setReleased] = useState<SurfaceMemoryBudgetState>({ monacoRegionIds: new Set(), browserRegionIds: new Set() })
  const [confirmation, setConfirmation] = useState<BrowserControlConfirmation>(() => originalResourceConfirmation)
  updateResourceRelease = setReleased
  updateResourceConfirmation = value => setConfirmation(() => value)
  const child = useMemo(() => <WorkspaceWorkbench workspaceId="workspace" onBrowserControlConfirmation={confirmation} />, [confirmation])
  return <SurfaceMemoryBudgetProvider state={released}>{child}</SurfaceMemoryBudgetProvider>
}
const resourceRegion = (id: string) => dom.container.querySelector<HTMLElement>(`[data-workbench-region-id="${id}"]`)!
const resourceAddress = (id: string) => resourceRegion(id).querySelector<HTMLInputElement>('input[aria-label="Browser address"]')!
const settleResources = async () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
function resourceContextFixture(count: number, peers = 1) {
  const sessions = ['resource-affected', 'resource-unrelated', ...Array.from({ length: peers - 1 }, (_, i) => `resource-peer-${i}`)].map(id => composerSession(id))
  const tabs: Record<string, WorkbenchTab> = Object.fromEntries(sessions.map(session => {
    const tab = createWorkbenchTab(session.id, { kind: 'agent', phase: 'attached', workspaceId: 'workspace', regionId: `region-${session.id}`, sessionId: session.id })
    return [tab.id, tab]
  }))
  const documents: ReturnType<typeof useAppStore.getState>['documents'] = {}
  const fileIds: string[] = [], browserIds: string[] = []
  for (let i = 0; i < count; i++) {
    const id = `resource-other-${i}`, regionId = `region-${id}`
    const tab = createWorkbenchTab(id, i % 2 === 0
      ? { kind: 'file', workspaceId: 'workspace', regionId, path: `original-${i}.ts` }
      : { kind: 'browser', workspaceId: 'workspace', regionId, browserId: `browser-${i}`, id: `browser-${i}`,
        mode: 'normal', navigationId: `navigation-${i}`, profileId: 'original-profile', viewport: 'responsive',
        url: `https://example.test/original-${i}`, title: `Original Browser ${i}`, loading: false,
        canGoBack: false, canGoForward: false, error: null, driving: false, appLinkPrompt: null })
    tabs[id] = tab
    if (i % 2 === 0) {
      fileIds.push(regionId)
      documents[documentKey('workspace', `original-${i}.ts`)] = { path: `original-${i}.ts`, content: `Original unsaved file ${i}`, revision: 'original' }
    } else browserIds.push(regionId)
  }
  useAppStore.setState({ config: composerConfig, loading: false, sessions, tabs,
    layouts: { workspace: createWorkspaceLayout('group', Object.keys(tabs)) }, mainSurface: 'workbench', activeWorkspaceId: 'workspace',
    agentNames: {}, sessionNameMetadata: {}, pendingAgentLaunches: {}, recoveryCandidates: [],
    viewModes: { 'resource-affected': 'terminal', 'resource-unrelated': 'terminal' }, timelines: {}, documents,
    dirtyDocuments: Object.fromEntries(Object.keys(documents).map(key => [key, true])), documentIssues: {},
    agentComposerDrafts: { 'resource-affected': 'Affected original draft', 'resource-unrelated': 'Unrelated original draft' },
    agentSteerQueues: {}, agentSteerInFlight: {}, scratchTopicSnapshots: {}, noticeReadReceipts: {},
    runtimeEndpointWarnings: [], runtimeOwnershipWarnings: [], environmentWarning: undefined,
    displacedAgentSessionIds: [], notificationEvents: [], error: null, errorNoticeContext: null,
    workbenchSaveWarning: null, nameSaveUnconfirmed: null, nameEditFailure: null, desktopNavigationNotice: null })
  return { fileIds, browserIds }
}
function preserveResourceWorkface(original: ReturnType<typeof resourceContextFixture>) {
  const state = useAppStore.getState(), node = resourceRegion('region-resource-unrelated')
  const editor = node.querySelector<HTMLElement>('.tiptap')!
  expect(editor?.textContent).toBe('Unrelated original draft')
  const selection = document.getSelection()!, range = document.createRange()
  range.selectNodeContents(editor); selection.removeAllRanges(); selection.addRange(range)
  const files = original.fileIds.map(id => resourceRegion(id).querySelector<HTMLElement>('[data-native-editor-substitute]')!)
  for (const file of files) { expect(file).not.toBeNull(); file.scrollTop = 43 }
  const browsers = original.browserIds.map(resourceAddress)
  for (const input of browsers) expect(input).not.toBeNull()
  return { state, node, editor, files, browsers, selectionText: selection.toString(), anchor: selection.anchorNode,
    focus: selection.focusNode, anchorOffset: selection.anchorOffset, focusOffset: selection.focusOffset }
}
function unchangedResourceWorkface(original: ReturnType<typeof resourceContextFixture>, saved: ReturnType<typeof preserveResourceWorkface>) {
  const state = useAppStore.getState(), selection = document.getSelection()!
  for (const key of ['tabs', 'layouts', 'sessions', 'documents', 'agentComposerDrafts'] as const) expect(state[key]).toBe(saved.state[key])
  expect(resourceRegion('region-resource-unrelated')).toBe(saved.node)
  expect(saved.node.querySelector('.tiptap')).toBe(saved.editor); expect(saved.editor.textContent).toBe('Unrelated original draft')
  expect(selection.toString()).toBe(saved.selectionText)
  expect(selection.anchorNode).toBe(saved.anchor); expect(selection.focusNode).toBe(saved.focus)
  expect(selection.anchorOffset).toBe(saved.anchorOffset); expect(selection.focusOffset).toBe(saved.focusOffset)
  original.fileIds.forEach((id, i) => {
    expect(resourceRegion(id).querySelector('[data-native-editor-substitute]')).toBe(saved.files[i]); expect(saved.files[i]!.scrollTop).toBe(43)
  })
  original.browserIds.forEach((id, i) => expect(resourceAddress(id)).toBe(saved.browsers[i]))
}
function currentResourceBrowser(): BrowserWorkbenchSurface {
  const value = useAppStore.getState().tabs['resource-other-1']?.regions['region-resource-other-1']
  if (value?.kind !== 'browser') throw new Error('Original Browser Region is required')
  return value
}
function resourceBrowserSnapshot(value: BrowserWorkbenchSurface): BrowserSnapshot {
  return { id: value.id, mode: value.mode, navigationId: value.navigationId, profileId: value.profileId, viewport: value.viewport,
    url: value.url, title: value.title, loading: value.loading, canGoBack: value.canGoBack, canGoForward: value.canGoForward,
    error: value.error, driving: value.driving, appLinkPrompt: value.appLinkPrompt }
}

function resourceContextApi() {
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  const source = (reference: { agentSessionId: string }) => ({ providerId: 'codex', nativeSessionId: `source-${reference.agentSessionId}` })
  vi.spyOn(api.sessions, 'observeHistory').mockImplementation(async reference => ({ source: source(reference), dispose() {} }))
  vi.spyOn(api.sessions, 'historyPage').mockImplementation(async reference => ({ agentSessionId: reference.agentSessionId, source: source(reference), items: [], nextCursor: null }))
  vi.spyOn(api.sessions, 'readHistory').mockImplementation(async (reference, input) => ({ ...reference, source: input.source,
    kind: 'user-message', revision: 'a'.repeat(64), availability: 'empty', order: 'newest-first', items: [], userMessages: [],
    budgetBytes: 128 * 1024, scan: { examined: 0, complete: true }, nextCursor: null }))
  vi.spyOn(api.browser, 'registerPresentation').mockImplementation(async input => ({ leaseId: `original-${input.occurrence.presentationId}` }))
  vi.spyOn(api.browser, 'updatePresentation').mockResolvedValue(undefined)
  vi.spyOn(api.browser, 'removePresentation').mockResolvedValue(undefined)
  vi.spyOn(api.browser, 'cancelElementSelection').mockResolvedValue(undefined)
  const release = vi.spyOn(api.browser, 'release').mockImplementation(async (browserId, navigationId) => ({ browserId, navigationId, status: 'released', reasons: [] }))
  const restore = vi.spyOn(api.browser, 'restore').mockImplementation(async () => resourceBrowserSnapshot(currentResourceBrowser()))
  return { release, restore }
}

it.each([1, 32])('keeps %i retained Panes and Composers quiet across another Browser Region window change', async peers => {
  resourceContextApi()
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 60, 640, 320))
  vi.spyOn(api.browser, 'activatePresentation').mockResolvedValue({ outcome: 'selected' })
  const render = (windowTargets: { windowId: string; target: AppWindowTarget }[] = []) =>
    dom.render(<WorkbenchRegionOwners><WorkspaceWorkbench workspaceId="workspace" windowTargets={windowTargets} /></WorkbenchRegionOwners>)
  const original = resourceContextFixture(2, peers)
  const commits = vi.spyOn(rendererPerformance, 'commit'), checks = vi.spyOn(rendererPerformance, 'check')
  await render()
  await act(async () => { await vi.dynamicImportSettled() })
  const unrelated = useAppStore.getState().sessions.filter(session => session.id !== 'resource-unrelated')
  for (const session of unrelated) await dom.click(`button[data-workbench-tab-id="${session.id}"]`)
  await dom.click('button[data-workbench-tab-id="resource-unrelated"]')
  await act(async () => useAppStore.getState().setViewMode('resource-unrelated', 'activity', { focus: false }))
  await settleResources()
  await vi.waitFor(() => expect(document.querySelector('[data-native-editor-substitute]')).not.toBeNull())
  expect(unrelated).toHaveLength(peers)
  for (const session of unrelated) expect(resourceRegion('region-' + session.id).querySelector('.agent-input-stack')).not.toBeNull()
  expect(commits).toHaveBeenCalledWith('composer', false)
  const regionId = original.browserIds[0]!, address = resourceAddress(regionId)
  expect(address).not.toBeNull()
  const target = { kind: 'region' as const, displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'resource-other-1', regionId }
  // Keep happy-dom's first adoptNode from making the host document non-configurable.
  const host = originalWorkbenchHost(target)!.host
  Object.defineProperty(host, 'ownerDocument', { configurable: true, value: host.ownerDocument })
  const frame = document.createElement('iframe')
  document.body.append(frame)
  const destination = frame.contentDocument!.createElement('div')
  destination.id = 'browser-destination'
  frame.contentDocument!.body.append(destination)
  const identity = { windowId: 'browser-child', documentGeneration: 'browser-document' }
  const move = async (away: boolean, original: AppWindowTarget = target) => {
    let moving!: Promise<void>
    await act(() => { moving = placeWorkbenchWindow(original, away ? { destination, window: identity } : null) })
    await act(async () => moving)
  }
  const stable = { fileIds: original.fileIds, browserIds: [] }
  const saved = preserveResourceWorkface(stable)
  let release: (() => void) | undefined
  const observe = async (phase: string, action: () => Promise<void>) => {
    commits.mockClear(); checks.mockClear()
    resourceProbe.counts[phase] = {}
    resourceProbe.phase = phase
    try { await action(); await settleResources() } finally { resourceProbe.phase = '' }
    const row = resourceProbe.counts[phase]!
    const count = (kind: string) => unrelated.reduce((n, session) => n + (row[`${kind}:render:region-${session.id}`] ?? 0), 0)
    const cost = { wrappers: count('wrapper'), bodies: count('body'), panes: count('session'),
      paneCommits: commits.mock.calls.filter(([kind, visible]) => kind === 'sessionPane' && !visible).length,
      composerCommits: commits.mock.calls.filter(([kind, visible]) => kind === 'composer' && !visible).length,
      selectorChanges: checks.mock.calls.filter(([, visible, changed]) => !visible && changed).length }
    sample('window-presentation', peers, { phase, cost })
    expect.soft(cost, phase).toEqual({ wrappers: 0, bodies: 0, panes: 0, paneCommits: 0, composerCommits: 0, selectorChanges: 0 })
    unchangedResourceWorkface(stable, saved)
  }
  try {
    await observe('document', async () => { await act(() => { release = registerWorkbenchDocument(destination.ownerDocument, identity) }) })
    await observe('target', () => render([{ windowId: identity.windowId, target }]))
    await observe('move', () => move(true))
    expect(destination.contains(address)).toBe(true)
    expect(host.ownerDocument).toBe(destination.ownerDocument)
    expect(workbenchWindowPlacement(target)?.window).toEqual(identity)
    const { kind: _kind, ...location } = target
    const presentationId = destination.querySelector('[data-native-browser-stage]')?.getAttribute('data-browser-presentation-id')
    expect(presentationId).toBeTruthy()
    await vi.waitFor(() => expect(api.browser.registerPresentation).toHaveBeenCalledWith(expect.objectContaining({
      browserId: currentResourceBrowser().id, window: identity, geometry: expect.objectContaining({ visible: true }),
      occurrence: expect.objectContaining({ location, presentationId })
    })))
    await observe('return', () => move(false))
    expect(api.browser.removePresentation).toHaveBeenCalledWith(`original-${presentationId}`)
    expect(host.ownerDocument).toBe(document)
    expect(resourceAddress(regionId)).toBe(address)
    await observe('close', () => render())
    const agent = { displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'resource-affected' }
    const borrowed: AppWindowTarget = peers === 1 ? { kind: 'tab', ...agent } : { kind: 'region', ...agent, regionId: 'region-resource-affected' }
    const agentHost = originalWorkbenchHost(borrowed)!.host
    Object.defineProperty(agentHost, 'ownerDocument', { configurable: true, value: agentHost.ownerDocument })
    const input = agentHost.querySelector('.agent-input-stack')!
    const renderWindows = (browser: boolean) => render([
      { windowId: identity.windowId, target: { ...borrowed } }, ...(browser ? [{ windowId: 'another-browser-window', target }] : [])
    ])
    await renderWindows(false)
    try {
      await move(true, borrowed)
      expect(destination.contains(input)).toBe(true)
      await observe('borrowed-open', () => renderWindows(true))
      await observe('borrowed-close', () => renderWindows(false))
      expect(workbenchWindowPlacement(borrowed)?.window).toEqual(identity)
      expect(destination.contains(input)).toBe(true)
    } finally {
      if (workbenchWindowPlacement(borrowed)) await move(false, borrowed)
    }
    await render()
    expect(resourceRegion('region-resource-affected').querySelector('.agent-input-stack')).toBe(input)
    await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: {
      ...resourceBrowserSnapshot(currentResourceBrowser()), url: 'https://example.test/returned', navigationId: 'returned'
    } }))
    expect(resourceAddress(regionId).value).toBe('https://example.test/returned')
  } finally {
    if (workbenchWindowPlacement(target) && originalWorkbenchHost(target)) await move(false)
    await act(() => { release?.() })
    frame.remove()
  }
})

it('keeps unrelated resource-context bodies quiet while original Workbench facts and controls remain live', async () => {
  const { release, restore } = resourceContextApi()
  for (const count of [1, 12]) {
    resourceProbe.phase = ''; originalResourceConfirmation = vi.fn()
    const original = resourceContextFixture(count)
    await dom.render(<ResourceContextWorkbench key={count} />); await settleResources()
    await act(async () => { await vi.dynamicImportSettled() })
    await vi.waitFor(() => expect(document.querySelectorAll('[data-original-terminal]')).toHaveLength(2))
    const originalTty = resourceRegion('region-resource-unrelated').querySelector('[data-original-terminal]')
    await dom.click('button[data-workbench-tab-id="resource-unrelated"]')
    await act(async () => useAppStore.getState().setViewMode('resource-unrelated', 'activity', { focus: false }))
    await settleResources()
    await vi.waitFor(() => expect(resourceRegion('region-resource-unrelated').querySelector('.tiptap')).not.toBeNull())
    expect(resourceRegion('region-resource-unrelated').querySelector('[data-original-terminal]')).toBe(originalTty)
    await dom.click('button[data-workbench-tab-id="resource-affected"]'); await settleResources()
    await vi.waitFor(() => expect(document.querySelectorAll('[data-native-editor-substitute]')).toHaveLength(original.fileIds.length))
    const target = original.fileIds[0]!, originalFile = resourceRegion(target)
    const unrelated = { fileIds: original.fileIds.slice(1), browserIds: original.browserIds }
    expect(originalFile.querySelector('[data-native-editor-substitute]')).not.toBeNull()
    const saved = preserveResourceWorkface(unrelated)
    for (const phase of ['release', 'restore']) {
      resourceProbe.counts[phase] = {}
      resourceProbe.phase = phase
      try {
        await act(async () => updateResourceRelease({ monacoRegionIds: new Set(phase === 'release' ? [target] : []), browserRegionIds: new Set() }))
      } finally { resourceProbe.phase = '' }
      const row = resourceProbe.counts[phase]!
      expect(row[`file:commit:${target}`]).toBeGreaterThan(0)
      for (const id of ['region-resource-affected', 'region-resource-unrelated', ...unrelated.fileIds, ...unrelated.browserIds]) {
        expect(row[`wrapper:render:${id}`]).toBeGreaterThan(0)
        for (const kind of ['body', 'session', 'file', 'browser']) for (const stage of ['render', 'commit']) {
          expect(row[`${kind}:${stage}:${id}`] ?? 0, `${phase} unrelated ${kind} ${stage} ${id}`).toBe(0)
        }
      }
      unchangedResourceWorkface(unrelated, saved)
      if (phase === 'release') {
        expect(originalFile.textContent).toContain('Editor parked')
        expect(originalFile.querySelector('[data-native-editor-substitute]')).toBeNull()
      } else expect(originalFile.querySelector('[data-native-editor-substitute]')).not.toBeNull()
      sample('resource-context', count, { phase, resourceCounts: row, originalDomDraftRangeAndScrollPreserved: true })
    }
    if (count === 12) {
      await act(async () => useAppStore.getState().updateDocument('resource-other-0', 'Related original file changed', original.fileIds[0]!))
      expect(originalFile.querySelector('[data-native-editor-substitute]')?.textContent).toBe('Related original file changed')
      await dom.click('button[data-workbench-tab-id="resource-other-1"]'); await settleResources()
      expect(useAppStore.getState().layouts.workspace?.groups[0]?.activeTabId).toBe('resource-other-1')
      const originalAddress = resourceAddress(original.browserIds[0]!)
      await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: {
        ...resourceBrowserSnapshot(currentResourceBrowser()), navigationId: 'related-new-navigation', url: 'https://example.test/changed-original'
      } })); await settleResources()
      expect(originalAddress.value).toBe('https://example.test/changed-original')
      const newConfirmation = vi.fn()
      vi.mocked(originalResourceConfirmation).mockClear()
      await act(async () => updateResourceConfirmation(newConfirmation))
      await act(async () => updateResourceRelease({ monacoRegionIds: new Set(), browserRegionIds: new Set([original.browserIds[0]!]) })); await settleResources()
      expect(release).toHaveBeenCalledWith('browser-1', 'related-new-navigation')
      expect(currentResourceBrowser().nativeOwnerReleased).toBe(true)
      await act(async () => updateResourceRelease({ monacoRegionIds: new Set(), browserRegionIds: new Set() })); await settleResources()
      expect(restore).toHaveBeenCalledWith('browser-1', expect.objectContaining({ workspaceId: 'workspace', profileId: 'original-profile' }))
      expect(newConfirmation).toHaveBeenCalledWith(original.browserIds[0]!, true)
      expect(originalResourceConfirmation).not.toHaveBeenCalled()
      expect(resourceRegion('region-resource-unrelated').querySelector('.tiptap')).toBe(saved.editor)
      expect(saved.editor.textContent).toBe('Unrelated original draft')
      sample('resource-context-positive', count, { fileReleaseAndContent: true, browserNavigationReleaseRestoreAndLatestCallback: true })
    }
    await dom.render(null); await settleResources()
  }
})
