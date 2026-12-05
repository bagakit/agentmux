import { PmoTeamsTopicEntry } from '../src/renderer/src/components/PmoTeamsTopicEntry'
import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import type { AppConfig, SessionSnapshot } from '../src/shared/contracts'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { api } from '../src/renderer/src/lib/api'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { replaceSessionPresentation } from '../src/renderer/src/lib/session-presentation'
import { topicSpaceIconTarget } from '../src/renderer/src/lib/space-object-appearance'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { usePmoTeamsTopicFloatingState } from '../src/renderer/src/lib/pmo-teams-topic-floating'
import { addWorkbenchRegion, createWorkbenchTab, type WorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../src/renderer/src/store'
import { customAgent, installNativePopover, moteTopics, scratchWorkspace } from './fixtures/mote-workface'

vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
// The production floating window, target selection and Store remain mounted.
// This bounded flow does not qualify its workbench contents or a native Provider.
vi.mock('../src/renderer/src/components/WorkspaceWorkbench', () => ({
  WorkspaceWorkbench: ({ retainedTabId }: { retainedTabId?: string }) => <output data-pmo-workbench-target={retainedTabId} />
}))
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { PmoTeamsTopicFloatingPanel } from '../src/renderer/src/components/PmoTeamsTopicFloatingPanel'

type Agent = Extract<SessionSnapshot, { kind: 'agent' }>
const execution: Agent = {
  id: 'execution', kind: 'agent', providerId: 'codex', executorId: 'codex', hostId: 'local', workspacePath: _hygiene_fixturePath("project"),
  label: 'Keep working', createdAt: 1, updatedAt: 2, agentSessionUpdatedAt: 2, processState: 'running', latestOutputBytes: 0,
  status: { state: 'working', source: 'native-hook', observedAt: 2 },
  capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
  control: { kind: 'agent', hostId: 'local', agentSessionId: 'execution', run: { runId: 'execution-run' } }
}
const config: AppConfig = {
  version: 9, hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }], executors: {},
  workspaces: [
    { id: 'project', hostId: 'local', name: 'Project', path: _hygiene_fixturePath("project"), kind: 'folder' },
    { id: SCRATCH_WORKSPACE_ID, hostId: 'local', name: 'Topics', path: _hygiene_fixturePath("topics"), kind: 'folder' }
  ],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
}
function mote(id: string, pending = false): Agent {
  return {
    ...execution, id, label: id, workspacePath: _hygiene_fixturePath("topics/topic--launcher--leader"),
    status: { state: 'working', source: 'native-hook', observedAt: 3 },
    control: { kind: 'agent', hostId: 'local', agentSessionId: id, run: { runId: `${id}-run` } },
    ...(pending ? { pendingInteraction: {
      kind: 'question' as const, id: `request-${id}`, agentSessionId: id,
      evidence: { source: 'native-hook' as const, observedAt: 3, run: { runId: `${id}-run` }, hookReceiptId: `receipt-${id}` },
      questions: [{ id: 'release', title: 'Release?', prompt: 'Which release?', options: [{ id: 'stable', label: 'Stable' }] }]
    } } : {})
  }
}
function Floating() {
  const [floating, setFloating] = usePmoTeamsTopicFloatingState()
  return <PmoTeamsTopicFloatingPanel floating={floating} setFloating={setFloating} />
}
const baseline = useAppStore.getState()
let root: Root, container: HTMLDivElement
let restorePopover: () => void
beforeEach(() => {
  restorePopover = installNativePopover()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  window.localStorage.clear()
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(moteTopics)
  useAppStore.setState({ config, scratchTopicSnapshots: { [SCRATCH_WORKSPACE_ID]: {
    scope: scratchTopicsScope(scratchWorkspace), revision: 1, topics: moteTopics, error: null, reading: false
  } }, sessions: [execution, mote('mote-one'), mote('mote-two')], tabs: {}, layouts: {}, timelines: {},
    activeWorkspaceId: 'project', mainSurface: 'agents', agentComposerDrafts: { execution: 'My unsent draft' },
    agentFocus: { execution: { sessionId: execution.id, history: [{ sessionId: execution.id, focusedAt: 123 }] }, pmo: { sessionId: null } }
  })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); window.localStorage.clear()
  restorePopover()
  vi.restoreAllMocks(); useAppStore.setState(baseline, true)
})

it('publishes PMO request changes only at the Mote entry without any execution change', async () => {
  await act(async () => root.render(<><PmoTeamsTopicEntry /><GlobalFocusSurface /></>))
  const original = useAppStore.getState()
  const card = container.querySelector('.focus-context[data-session-id="execution"]')
  expect(card).not.toBeNull()
  expect(container.querySelector('[data-mote-attention]')).toBeNull()
  const cases: Array<[string[], string | null]> = [
    [['mote-one'], 'Mote · 1 to review'],
    [['mote-one', 'mote-two'], 'Mote · 2 to review'],
    [['mote-two'], 'Mote · 1 to review'],
    [[], null]
  ]
  for (const [pending, label] of cases) {
    // Typed Core publication fixture; no new output, tab, focus or timeline event.
    await act(async () => useAppStore.setState({ sessions: [execution, mote('mote-one', pending.includes('mote-one')), mote('mote-two', pending.includes('mote-two'))] }))
    expect(container.querySelector('.global-focus-surface [data-mote-attention]')).toBeNull()
    const attention = container.querySelector('[data-mote-attention]')
    if (label) expect(attention?.getAttribute('aria-label')).toContain(label)
    else expect(attention).toBeNull()
    expect(container.querySelector('.focus-context[data-session-id="execution"]')).toBe(card)
    const state = useAppStore.getState()
    expect(state.agentFocus).toBe(original.agentFocus)
    expect(state.tabs).toBe(original.tabs)
    expect(state.agentComposerDrafts).toBe(original.agentComposerDrafts)
  }
})

it.each([2, 128, 512])('keeps the Mote shortcut count independent of %i other Sessions', async count => {
  let reads = 0
  const others = Array.from({ length: count }, (_, index) => {
    const other = mote(`other-${index}`)
    return { ...other, get id() { reads++; return other.id } }
  })
  const background = mote('background'), recipient = mote('recipient')
  const sessions = [execution, background, ...others, recipient]
  useAppStore.setState({ sessions })
  const show = (visible: boolean) => act(async () => root.render(<><PmoTeamsTopicEntry /><GlobalFocusSurface visible={visible} /></>))
  const attention = () => container.querySelector('[data-mote-attention]')
  const publishDraft = async (text: string) => {
    reads = 0
    await act(async () => useAppStore.setState(state => ({ agentComposerDrafts: { ...state.agentComposerDrafts, background: text } })))
    return reads
  }
  await show(true)
  expect(reads).toBeGreaterThanOrEqual(count)
  expect(attention()).toBeNull()
  const absent = await publishDraft('absent')
  let locationReads = 0
  const pending = { ...mote('recipient', true),
    get hostId() { locationReads++; return recipient.hostId },
    get workspacePath() { locationReads++; return recipient.workspacePath } }
  await act(async () => useAppStore.setState({ sessions: replaceSessionPresentation(sessions, recipient, pending) }))
  expect(attention()?.getAttribute('aria-label')).toContain('1 to review')
  expect(locationReads).toBeGreaterThan(0)
  const visible = await publishDraft('visible')
  await show(false)
  locationReads = 0
  const hidden = await publishDraft('hidden')
  const next = replaceSessionPresentation(useAppStore.getState().sessions, background, { ...background, latestOutputBytes: 42 })
  reads = 0
  await act(async () => useAppStore.setState({ sessions: next }))
  const hiddenOutput = reads
  expect({ absent, visible, hidden, hiddenOutput }).toEqual({ absent: 0, visible: 0, hidden: 0, hiddenOutput: 0 })
  expect(locationReads).toBe(0)
  expect(useAppStore.getState().sessions).toBe(next)
  await act(async () => useAppStore.setState({ sessions: replaceSessionPresentation(next, pending, recipient) }))
  await show(true)
  expect(attention()).toBeNull()
  expect(useAppStore.getState().agentComposerDrafts).toMatchObject({ execution: 'My unsent draft', background: 'hidden' })
})

it('shows the indexed Mote title for a repeated presentation ID', async () => {
  const topic = { ...moteTopics[0]!, title: 'Review desk' }
  const pending = mote('recipient', true)
  const other = { ...mote('recipient'), workspacePath: customAgent.workspacePath }
  useAppStore.setState({ sessions: [execution, other, pending], scratchTopicSnapshots: {
    [SCRATCH_WORKSPACE_ID]: { scope: scratchTopicsScope(scratchWorkspace), revision: 1, topics: [topic, ...moteTopics.slice(1)], error: null, reading: false }
  } })
  await act(async () => root.render(<><PmoTeamsTopicEntry /><GlobalFocusSurface /></>))
  expect(container.querySelector('[data-mote-attention]')?.getAttribute('aria-label')).toContain(topic.title)
})

it.each([false, true])('opens the original pending Mote tab and closes back to its Mote entry (split=%s)', async (split) => {
  const selectedMote = mote('mote-one', true), otherMote = mote('mote-two')
  const work = createWorkbenchTab('work-tab', { kind: 'agent', phase: 'attached', workspaceId: 'project', regionId: 'work-region', sessionId: execution.id })
  let target: WorkbenchTab = { ...createWorkbenchTab('pending-mote-tab', { kind: 'agent', phase: 'attached', workspaceId: SCRATCH_WORKSPACE_ID, regionId: 'pending-region', sessionId: selectedMote.id }), topicId: PMO_TEAMS_TOPIC_ID }
  if (split) {
    // The first Region is a decoy: finding any Agent instead of the request owner
    // must also fail, even when its Tab and provider happen to match.
    target = { ...createWorkbenchTab(target.id, { kind: 'agent', phase: 'attached', workspaceId: SCRATCH_WORKSPACE_ID, regionId: 'other-active-region', sessionId: otherMote.id }), topicId: PMO_TEAMS_TOPIC_ID }
    target = addWorkbenchRegion(target, 'other-active-region', 'right', { kind: 'agent', phase: 'attached', workspaceId: SCRATCH_WORKSPACE_ID, regionId: 'pending-region', sessionId: selectedMote.id })
    target = { ...target, layout: { ...target.layout, activeRegionId: 'other-active-region' } }
    expect(Object.keys(target.regions)).toEqual(['other-active-region', 'pending-region'])
  }
  const decoy = { ...createWorkbenchTab('other-mote-tab', { kind: 'agent', phase: 'attached', workspaceId: SCRATCH_WORKSPACE_ID, regionId: 'other-region', sessionId: otherMote.id }), topicId: PMO_TEAMS_TOPIC_ID }
  const tabs = { [work.id]: work, [decoy.id]: decoy, [target.id]: target }
  const layouts = { project: createWorkspaceLayout('work-group', [work.id]), [SCRATCH_WORKSPACE_ID]: createWorkspaceLayout('mote-group', [decoy.id, target.id]) }
  useAppStore.setState({ sessions: [execution, mote('mote-one'), otherMote], tabs, layouts })
  const topic = { ...moteTopics[0]!, title: 'Review desk' }
  useAppStore.setState({ scratchTopicSnapshots: { [SCRATCH_WORKSPACE_ID]: {
    scope: scratchTopicsScope(scratchWorkspace), revision: 2, topics: [topic], error: null, reading: false
  } } })
  vi.spyOn(api.sessions, 'timeline').mockResolvedValue({ agentSessionId: execution.id, revision: 1, items: [] })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([topic])
  const ensure = vi.spyOn(api.scratch, 'ensureMote').mockResolvedValue(topic)
  const open = vi.spyOn(useAppStore.getState(), 'openScratchTopic').mockResolvedValue(true)
  const launch = vi.spyOn(useAppStore.getState(), 'launchAgent')
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  const show = (visible: boolean) => act(async () => root.render(<><PmoTeamsTopicEntry /><GlobalFocusSurface visible={visible} /><Floating /></>))
  await show(false)
  const iconKey = topicSpaceIconTarget(scratchWorkspace, topic)!.key
  await act(async () => useAppStore.setState({ sessions: [execution, selectedMote, otherMote], spaceObjectIcons: { [iconKey]: 'brain' } }))
  await show(true)
  const original = useAppStore.getState()
  const entry = container.querySelector<HTMLButtonElement>('[data-mote-attention]')!
  expect(entry?.getAttribute('aria-label')).toContain('Review desk · 1 to review')
  expect(entry.closest('[data-pmo-teams-topic-launcher]')).not.toBeNull()
  await act(async () => { entry.focus(); entry.click() })
  const dialog = container.querySelector<HTMLElement>('[data-pmo-teams-topic-floating]')!
  expect(dialog.getAttribute('data-state')).toBe('open')
  expect(document.activeElement).toBe(dialog)
  expect(container.querySelector('[data-pmo-workbench-target]')?.getAttribute('data-pmo-workbench-target')).toBe(target.id)
  expect(useAppStore.getState().agentFocus.pmo.sessionId).toBe(selectedMote.id)
  // The floating projection selects the request without moving the original Space selection.
  expect(dialog.dataset.moteTargetRegion).toBe('pending-region')
  expect(dialog.dataset.moteTargetSession).toBe(selectedMote.id)
  expect(useAppStore.getState().tabs[target.id]?.layout.activeRegionId).toBe(target.layout.activeRegionId)
  expect(ensure).toHaveBeenCalledExactlyOnceWith(SCRATCH_WORKSPACE_ID, PMO_TEAMS_TOPIC_ID)
  expect(open).toHaveBeenCalledExactlyOnceWith(PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, { reveal: false, tabId: target.id, reportFailure: false })
  const close = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close Mote"]')!
  expect(close).not.toBeNull()
  await act(async () => { close.focus(); close.click() })
  await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
  expect(dialog.getAttribute('data-state')).toBe('closed')
  expect(document.activeElement).toBe(entry)
  const state = useAppStore.getState()
  expect(state.agentFocus.execution).toBe(original.agentFocus.execution)
  expect(state.tabs[work.id]).toBe(work)
  expect(state.tabs[decoy.id]).toBe(decoy)
  expect(state.tabs[target.id]?.regions).toBe(target.regions)
  expect(state.tabs[target.id]?.layout.root).toBe(target.layout.root)
  expect(state.layouts.project).toBe(layouts.project)
  expect(state.tabs).toBe(tabs); expect(state.layouts).toBe(layouts)
  expect(state.sessions).toEqual([execution, selectedMote, otherMote])
  expect(state.agentComposerDrafts).toBe(original.agentComposerDrafts)
  expect(state.activeWorkspaceId).toBe('project')
  expect(state.mainSurface).toBe('agents')
  expect(launch).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
})

it('changes only the PMO projection with no execution Tab reads at both input sizes', () => {
  for (const count of [14, 112]) {
    const terminals = Array.from({ length: count }, (_, index): Extract<SessionSnapshot, { kind: 'terminal' }> => ({
      id: `terminal-${index}`, kind: 'terminal', providerId: null, hostId: 'local', workspacePath: _hygiene_fixturePath("project"), label: 'Terminal',
      createdAt: 1, updatedAt: 2, processState: 'running', latestOutputBytes: 0,
      status: { state: 'running', source: 'run-process', observedAt: 2 },
      control: { kind: 'terminal', hostId: 'local', runId: `terminal-${index}`, run: { runId: `terminal-${index}` } }
    }))
    const records: Record<string, WorkbenchTab> = Object.fromEntries(terminals.map(terminal => [terminal.id,
      createWorkbenchTab(terminal.id, { kind: 'terminal', phase: 'attached', workspaceId: 'project', regionId: `${terminal.id}-region`, sessionId: terminal.id })
    ]))
    let tabReads = 0
    const tabs = new Proxy(records, { get(target, key, receiver) { if (typeof key === 'string' && key in target) tabReads++; return Reflect.get(target, key, receiver) } })
    const select = createFocusProjectionSelector()
    const input = { config, sessions: [...terminals, mote('mote-one')], tabs, timelines: {}, agentNames: {}, scratchTopicSnapshots: {} }
    const initial = select(input)
    expect(initial.contexts).toEqual([])
    expect(tabReads).toBe(0)
    tabReads = 0
    const pending = select({ ...input, sessions: [...terminals, mote('mote-one', true)] })
    expect(pending.contexts).toBe(initial.contexts)
    expect(pending.laneContexts).toBe(initial.laneContexts)
    expect(tabReads).toBe(0)
    const resolved = select(input)
    expect(resolved.contexts).toBe(initial.contexts)
    expect(resolved.laneContexts).toBe(initial.laneContexts)
    expect(tabReads).toBe(0)
    expect(select({ ...input })).toBe(resolved)
  }
})
