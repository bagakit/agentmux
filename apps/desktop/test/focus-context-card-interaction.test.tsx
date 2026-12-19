import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { acknowledgedNameProjection } from '../src/renderer/src/lib/name-authority'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'
import { act, createElement, useMemo } from 'react'
import type { Root } from 'react-dom/client'
import { createAgentInformationRoot as createRoot } from './helpers/agent-information-root'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { agentContextForSession, createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { sourceConversationPort } from '../src/renderer/src/lib/focus-source-conversation'
import { focusSourceContextId, focusSourceHostId } from '../src/renderer/src/lib/focus-source-model'
import { formatSessionAddress } from '../src/renderer/src/lib/agent-address'
import { agentInformationPreview } from '../src/renderer/src/lib/agent-information-preview'
import { agentBookmarks } from '../src/renderer/src/lib/agent-bookmarks'
import { sessionPresentationById } from '../src/renderer/src/lib/session-presentation'
vi.mock('../src/renderer/src/components/AgentAvatar', async importOriginal => ({
  ...await importOriginal<typeof import('../src/renderer/src/components/AgentAvatar')>(),
  AgentAvatar: () => createElement('span')
}))
import { FocusContextRow } from '../src/renderer/src/components/FocusContextRow'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'

const initial = useAppStore.getState(), first = 'card-first', second = 'card-second'
let root: Root, container: HTMLDivElement, destination: HTMLInputElement, select: ReturnType<typeof vi.fn>
let privateSpatialRoot: string
const response = '完整回复：核对 src/scroll-anchor.ts，保留原草稿与选区。'
function Rows() {
  const project = useMemo(createFocusProjectionSelector, [])
  const contexts = useAppStore(project).contexts
  return createElement('div', {}, contexts.map(context => createElement(FocusContextRow, { key: context.id, context, selected: false, onSelect: select })))
}
const card = (id = second) => container.querySelector<HTMLButtonElement>(`button[data-session-id="${id}"]`)!
const preview = () => document.querySelector<HTMLElement>('.focus-context-hover')
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
async function pointer(node: Element, type: 'pointerover' | 'pointerout', relatedTarget: Element | null = null) {
  await act(async () => node.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse', buttons: 0, relatedTarget })))
}
async function menu(id = second, keyboard: boolean | 'shift-f10' = false) {
  await act(async () => {
    if (keyboard) { card(id).focus(); card(id).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true,
      ...(keyboard === 'shift-f10' ? { key: 'F10', code: 'F10', shiftKey: true, keyCode: 121 } : { key: 'ContextMenu' }) })) }
    else card(id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 100, clientY: 40 }))
  })
  expect(document.querySelector('.focus-context-menu')?.getAttribute('data-agent-session-id')).toBe(id)
}
async function choose(label: string) {
  const item = menuEntry(label)
  expect(item).toBeTruthy(); await act(async () => item!.click())
  await advance(1)
}
function menuEntry(label: string) {
  return [...document.querySelectorAll<HTMLElement>('.focus-context-menu [role="menuitem"]')].find(node => (node.getAttribute('aria-label') ?? node.textContent) === label)
}
async function value(text: string) {
  const input = container.querySelector<HTMLInputElement>('.focus-context__rename')!
  expect(input).toBeTruthy()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })) })
  return input
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const config = await api.config.get(), snapshot = await api.sessions.snapshot(), base = snapshot.sessions.find(session => session.kind === 'agent')!
  const workspace = { ...config.workspaces[0]!, hostId: 'local', path: _hygiene_fixturePath("private/card-interaction"), name: 'Readability project' }
  const sessions = [first, second].map(id => ({ ...base, id, workspacePath: workspace.path, hostId: 'local',
    status: { state: 'working' as const, source: 'native-hook' as const, observedAt: 1 }, control: { ...base.control, agentSessionId: id } }))
  useAppStore.setState({ ...initial, config: { ...config, workspaces: [workspace] }, sessions,
    agentNames: { [first]: 'Same visible Agent', [second]: 'Same visible Agent' }, tabs: {}, layouts: {}, scratchTopicSnapshots: {},
    timelines: Object.fromEntries([first, second].map(id => [id, { agentSessionId: id, revision: 1, items: [
      { id: id + '-prompt', agentSessionId: id, kind: 'user_message', title: 'Prompt', status: 'complete', source: 'native-hook', content: 'Derived task for ' + id, createdAt: 1, updatedAt: 1 },
      { id: id + '-reply', agentSessionId: id, kind: 'assistant_message', title: 'Reply', status: 'complete', source: 'native-hook', content: response, createdAt: 2, updatedAt: 2 }
    ] }])), agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } }, agentComposerDrafts: { [second]: 'Original unsent draft' } }, true)
  // The original rename cases must reach the real durable label owner and ACK.
  privateSpatialRoot = await mkdtemp(join(tmpdir(), 'focus-card-labels-'))
  const owner = new AgentMuxSpatialStateStore(join(privateSpatialRoot, 'spatial.json'))
  await owner.commit({ expectedRevision: 0, graph: { spaces: [], zones: [], bindings: [], layouts: {}, tabs: [], regions: [], tabLayouts: {}, resources: {} } })
  vi.spyOn(api.spatial, 'nameHistory').mockImplementation(input => owner.queryNameChanges(input))
  vi.spyOn(api.spatial, 'read').mockImplementation(() => owner.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(input => owner.commit(input))
  vi.spyOn(api.spatial, 'renameLabel').mockImplementation(input => owner.mutateDisplayLabel(input, {
    actor: { kind: 'device', id: 'private-card-test', verified: true }, source: 'desktop-ui',
    entryPoint: 'spatial:renameLabel', transport: 'electron-ipc', location: { windowId: 'private-card-test' }
  }))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(values => owner.retainDisplayLabels(values))
  vi.spyOn(api.spatial, 'confirmNameCommit').mockImplementation(operationId => owner.confirmNameCommit(operationId))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => owner.subscribe(listener))
  await owner.retainDisplayLabels([first, second].map(id => ({ target: { kind: 'agent-session' as const, id }, value: 'Same visible Agent' })))
  await initializeSpatialControlFixture()
  useAppStore.setState(acknowledgedNameProjection((await owner.readForLayout())!, 0)!)
  container = document.createElement('div'); destination = document.createElement('input'); document.body.append(container, destination)
  select = vi.fn(() => destination.focus()); root = createRoot(container)
  await act(async () => root.render(createElement(Rows)))
  vi.useFakeTimers()
})
afterEach(async () => {
  await act(async () => root.unmount()); await advance(1); vi.useRealTimers()
  await useAppStore.getState().retryWorkbenchSave()
  container.remove(); destination.remove(); document.getElementById('agentmux-window-overlay-host')?.remove()
  useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
  await rm(privateSpatialRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 })
})

it('bounds preview preference reads and invoker notifications as unrelated cards grow', async () => {
  await act(async () => root.render(null))
  const config = useAppStore.getState().config!
  const drafts = useAppStore.getState().agentComposerDrafts
  const trigger = vi.fn(() => 'quick' as const)
  await act(async () => useAppStore.setState({ config: { ...config, focus: { recentActivityHours: 48, get previewTrigger() { return trigger() } } } }))
  const contexts = createFocusProjectionSelector()(useAppStore.getState()).contexts
  const one = contexts.find(item => item.id === first)!, two = contexts.find(item => item.id === second)!
  const groupReads = vi.spyOn(agentInformationPreview, 'getAll')
  const subscribe = agentInformationPreview.subscribeOpen
  const notified = vi.fn()
  vi.spyOn(agentInformationPreview, 'subscribeOpen').mockImplementation((token, listener) =>
    subscribe(token, () => { notified(token); listener() }))
  async function exercise(extra: number) {
    const rows = [one, one, two, ...Array.from({ length: extra }, (_, i) => ({ ...two, id: 'other-' + i }))]
    trigger.mockClear()
    await act(async () => root.render(<>{rows.map((context, i) =>
      <FocusContextRow key={i} context={context} compact selected={false} onSelect={select} />)}</>))
    const buttons = container.querySelectorAll<HTMLButtonElement>('button[data-session-id]')
    expect(buttons).toHaveLength(3 + extra)
    expect(trigger).toHaveBeenCalled()
    trigger.mockClear(); groupReads.mockClear(); notified.mockClear()
    await act(async () => useAppStore.setState({ agentComposerDrafts: { ...drafts, [first]: 'Editing' } }))
    const preferenceReads = trigger.mock.calls.length
    const changes: object[] = []
    for (const index of [0, 1, 2]) {
      await act(async () => buttons[index]!.focus())
      const request = agentInformationPreview.get()!
      expect(request.anchor).toBe(buttons[index])
      expect(request.control?.agentSessionId).toBe(rows[index]!.id)
      expect(container.querySelectorAll('button[aria-describedby]')).toHaveLength(1)
      expect(buttons[index]!.getAttribute('aria-describedby')).toBe(preview()!.id)
      changes.push(request.token)
    }
    await act(async () => agentInformationPreview.dismiss(changes[2]!))
    expect(preview()).toBeNull()
    expect(container.querySelector('button[aria-describedby]')).toBeNull()
    expect(useAppStore.getState().agentComposerDrafts[second]).toBe('Original unsent draft')
    const work = { preferenceReads, groupReads: groupReads.mock.calls.length,
      notifications: notified.mock.calls.map(([token]) => changes.indexOf(token)) }
    await act(async () => root.render(null))
    await act(async () => useAppStore.setState({ agentComposerDrafts: drafts }))
    return work
  }
  const small = await exercise(0), large = await exercise(96)
  expect(small.groupReads).toBeGreaterThan(0)
  expect(large).toEqual(small)
  expect(small).toMatchObject({ preferenceReads: 0, notifications: [0, 0, 1, 1, 2, 2] })
  expect(select).not.toHaveBeenCalled()
})

it('opens the original Session without rescanning indexed neighbors and qualifies duplicate IDs by Host and Run', async () => {
  const state = useAppStore.getState()
  const context = createFocusProjectionSelector()(state).contexts.find(item => item.id === second)!
  const original = state.sessions.find(item => item.id === second && item.kind === 'agent')!
  await act(async () => root.render(<FocusContextRow context={context} compact selected={false} onSelect={select} />))
  const show = agentInformationPreview.show, reads = vi.fn(), openingReads: number[] = []
  vi.spyOn(agentInformationPreview, 'show').mockImplementation(request => {
    reads.mockClear()
    const result = show(request)
    openingReads.push(reads.mock.calls.length)
    return result
  })
  for (const extra of [1, 96]) {
    reads.mockClear()
    const sessions = [...Array.from({ length: extra }, (_, i) => ({
      ...original, get id() { reads(); return 'neighbor-' + i }
    })), original]
    expect(sessionPresentationById(sessions).get(second)).toBe(original)
    expect(reads.mock.calls.length).toBeGreaterThanOrEqual(extra)
    await act(async () => useAppStore.setState({ sessions }))
    await act(async () => card().focus())
    expect(agentInformationPreview.get()?.session).toBe(original)
    await act(async () => destination.focus()); await advance(160)
    expect(preview()).toBeNull()
  }
  expect(openingReads).toEqual([0, 0])
  const otherHost = { ...original, hostId: 'another-host' }
  const otherRun = structuredClone(original)
  otherRun.control.run.runId = 'another-run'
  await act(async () => useAppStore.setState({ sessions: [otherHost, otherRun, original, otherHost] }))
  await act(async () => card().focus())
  expect(agentInformationPreview.get()?.session).toBe(original)
  expect(preview()?.textContent).toContain(response)
})

it.each(['agentSessionId', 'hostId'] as const)('preserves the original control without navigating by a shared ID with another control.%s', async field => {
  const state = useAppStore.getState()
  const context = createFocusProjectionSelector()(state).contexts.find(item => item.id === second)!
  const original = state.sessions.filter(item => item.kind === 'agent').find(item => item.id === second)!
  expect(context.control).toEqual(original.control)
  const other = { ...original, control: { ...original.control, [field]: 'other-owner' } }
  const read = vi.spyOn(api.conversation, 'readAgentConversation')
  // Keep the invoker's original projection while the Store replaces the display slot.
  const navigate = vi.spyOn(useAppStore.getState(), 'selectSession')
  await act(async () => root.render(<FocusContextRow context={context} compact selected={false} onSelect={select}
    onOpenWorkface={id => useAppStore.getState().selectSession(id)} />))
  await act(async () => useAppStore.setState({ sessions: [other] }))
  await act(async () => card().focus())
  const held = agentInformationPreview.get()!
  expect(held.session).toBeUndefined()
  expect(held.control).toBeUndefined()
  expect(preview()?.textContent).toContain(response)
  expect(preview()?.querySelector('.agent-information-reader__service[role="status"]')).toBeTruthy()
  expect(read).not.toHaveBeenCalled()
  const open = () => preview()!.querySelector<HTMLButtonElement>('.agent-information-reader__open')!.click()
  await act(async () => open())
  expect(navigate).not.toHaveBeenCalled()
  await act(async () => { agentInformationPreview.dismiss(held.token); destination.focus() })
  // Selection can create a surface from the first row while the pane resolves the last.
  const sessions = field === 'hostId' ? [original, other] : [other, original]
  await act(async () => useAppStore.setState({ sessions }))
  await act(async () => card().focus())
  expect(agentInformationPreview.get()?.session).toBe(original)
  expect(read.mock.calls.map(([subject]) => [subject.hostId, subject.agentSessionId])).toEqual([[original.control.hostId, original.control.agentSessionId]])
  const reader = preview()!
  await act(async () => open())
  const heldState = useAppStore.getState()
  expect(heldState.agentFocus.execution.sessionId).toBeNull()
  expect(heldState.tabs).toBe(state.tabs)
  expect(heldState.workbenchSpaceSelection).toBe(state.workbenchSpaceSelection)
  expect(heldState.sessionLocationRequest).toBeNull()
  expect(navigate).not.toHaveBeenCalled()
  expect(preview()).toBe(reader)
  expect(reader.textContent).toContain(response)
  expect(reader.querySelector('.agent-information-details [role="status"]')?.textContent).toContain('Try Open Agent again')
  expect(reader.querySelector('.agent-locations')).toBeNull()
  expect(heldState.agentComposerDrafts[second]).toBe('Original unsent draft')
  await act(async () => useAppStore.setState({ sessions: [original, { ...original }] }))
  await act(async () => open())
  expect(navigate).not.toHaveBeenCalled()
  expect(preview()).toBe(reader)
  expect(reader.querySelector('.agent-locations')).toBeNull()
  await act(async () => useAppStore.setState({ sessions: [original] }))
  expect(preview()).toBe(reader)
  expect(reader.querySelector('.agent-locations')).not.toBeNull()
  await act(async () => open())
  expect(navigate).toHaveReturnedWith(true)
  const opened = useAppStore.getState()
  expect(opened.agentFocus.execution.sessionId).toBe(second)
  const target = opened.workbenchSpaceSelection!
  expect(opened.tabs[target.tabId!]!.regions[target.regionId!]).toMatchObject({ sessionId: second })
  expect(opened.agentComposerDrafts[second]).toBe('Original unsent draft')
  expect(preview()).toBeNull()
})

async function appendReply(id: string, content: string) {
  await act(async () => useAppStore.setState(state => {
    const timeline = state.timelines[id]!, previous = timeline.items.at(-1)!
    const revision = timeline.revision + 1, createdAt = previous.createdAt + 1
    const reply = { ...previous, id: `${id}-reply-${revision}`, content, createdAt, updatedAt: createdAt }
    return { timelines: { ...state.timelines, [id]: { ...timeline, revision, items: [...timeline.items, reply] } } }
  }))
}

it.each([second, first])('keeps the original temporary reading and selection after a later reply on %s', async subject => {
  const read = vi.spyOn(api.conversation, 'readAgentConversation')
  const pressSpace = () => act(async () => {
    card().dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }))
  })
  await act(async () => card().focus())
  await pressSpace()
  const panel = preview()!, reading = panel.querySelector<HTMLElement>('.agent-information-reader__reading')!
  const recap = panel.querySelector('.focus-context-hover__recap')!, range = document.createRange()
  const paragraph = recap.querySelector('p')!
  expect(document.activeElement).toBe(reading)
  reading.scrollTop = 43
  const selection = document.getSelection()!
  range.selectNodeContents(recap)
  selection.removeAllRanges()
  selection.addRange(range)
  const selected = selection.toString()
  expect(selected).toContain(response)
  const later = 'New delivery from the updated card'
  await appendReply(subject, later)
  expect(card(subject).querySelector('.focus-context__recap')?.textContent).toContain(later)
  expect(panel.isConnected).toBe(true)
  expect(preview()).toBe(panel)
  expect(panel.querySelector('.focus-context-hover__recap')).toBe(recap)
  expect(recap.querySelector('p')).toBe(paragraph)
  expect(recap.textContent).toContain(response)
  expect(recap.textContent).not.toContain(later)
  expect(selection.toString()).toBe(selected)
  expect(panel.textContent?.includes('Card content changed · Reading kept')).toBe(subject === second)
  expect(document.activeElement).toBe(reading)
  expect(reading.scrollTop).toBe(43)
  expect(read).toHaveBeenCalledTimes(1)
  expect(select).not.toHaveBeenCalled()
  selection.removeAllRanges()
  await act(async () => reading.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(preview()).toBeNull()
  expect(document.activeElement).toBe(card())
  await pressSpace()
  expect(preview()?.querySelector('.focus-context-hover__recap')?.textContent).toContain(subject === second ? later : response)
  expect(preview()?.textContent).not.toContain('Card content changed')
})

it.each(['cards', 'list'] as const)('keeps the active %s reading until release when the task changes groups', async layout => {
  const status = { state: 'working', source: 'native-hook', observedAt: Date.now(), stateEnteredAt: Date.now() } as const
  const agent = useAppStore.getState().sessions.filter(item => item.kind === 'agent').find(item => item.id === second)!
  const working = { ...agent, processState: 'running' as const, status, semanticStatus: status }
  await act(async () => {
    useAppStore.setState({ mainSurface: 'agents', focusTaskLayout: layout, sessions: [working] })
    root.render(<GlobalFocusSurface visible workspaceOpen={false} onSelectContext={select} />)
  })
  const trigger = card(), group = trigger.closest<HTMLElement>('.global-agents-group')!
  expect(group.dataset.bucket).toBe('working')
  await act(async () => trigger.focus())
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })))
  const panel = preview()!, reading = panel.querySelector<HTMLElement>('.agent-information-reader__reading')!
  expect(document.activeElement).toBe(reading)
  const selection = document.getSelection()!, range = document.createRange()
  range.selectNodeContents(reading.querySelector('.focus-context-hover__recap p')!)
  selection.removeAllRanges()
  selection.addRange(range)
  const permission = layout === 'cards'
  const next = { ...status, state: permission ? 'waiting' as const : 'done' as const }
  const bucket = permission ? 'attention' : 'results'
  if (!permission) await appendReply(second, 'New result')
  await act(async () => useAppStore.setState({ sessions: [{
    ...working, status: next, semanticStatus: next,
    ...(permission && { pendingInteraction: {
      id: 'permission', kind: 'permission' as const, agentSessionId: second, title: 'Confirm edit', toolName: 'edit',
      options: [{ id: 'once', kind: 'allow-once' as const, label: 'Allow once' }],
      evidence: { source: next.source, observedAt: next.observedAt, run: agent.control.run }
    } })
  }] }))
  expect(card().dataset.bucket).toBe(bucket)
  expect({ trigger: trigger.isConnected, reader: panel.isConnected }).toEqual({ trigger: true, reader: true })
  expect(trigger.closest('.global-agents-group')).toBe(group)
  expect(document.activeElement).toBe(reading)
  expect(selection.toString()).toContain(response)
  if (permission) {
    expect(panel.querySelector('.agent-information-reader__service')?.textContent).toContain('Confirm edit')
    selection.removeAllRanges()
    await act(async () => reading.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(preview()).toBeNull()
    expect(document.activeElement).toBe(trigger)
    await act(async () => destination.focus())
  } else {
    expect(panel.textContent).toContain('Card content changed')
    await act(async () => reading.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true })))
    try {
      expect(card().closest<HTMLElement>('.global-agents-group')?.dataset.bucket).toBe(bucket)
      expect(preview()).toBe(panel)
      expect(selection.toString()).toContain(response)
      expect(panel.textContent).toContain('Show latest')
    } finally {
      selection.removeAllRanges()
      await act(async () => panel.querySelector<HTMLButtonElement>('.agent-information-reader__close')?.click())
    }
  }
  expect(card().closest<HTMLElement>('.global-agents-group')?.dataset.bucket).toBe(bucket)
  expect(select).not.toHaveBeenCalled()
})

it('cancels a pending peek on new content and still dismisses after pointer departure', async () => {
  const read = vi.spyOn(api.conversation, 'readAgentConversation')
  await pointer(card(), 'pointerover')
  await appendReply(second, 'Before opening')
  await advance(200)
  expect(preview()).toBeNull()
  expect(read).not.toHaveBeenCalled()
  await pointer(card(), 'pointerout', destination)
  await pointer(card(), 'pointerover')
  await advance(200)
  const panel = preview()!
  expect(panel.textContent).toContain('Before opening')
  await pointer(card(), 'pointerout', destination)
  await appendReply(second, 'After leaving')
  expect(panel.isConnected).toBe(true)
  await advance(200)
  expect(preview()).toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
})

it.each([true, false])('keeps the chosen reply through pin and unpin while scrolled (show latest %s)', async showLatest => {
  await act(async () => card().focus())
  const panel = preview()!, reading = panel.querySelector<HTMLElement>('.agent-information-reader__reading')!
  reading.scrollTop = 43
  await appendReply(second, 'Ready for review')
  await act(async () => panel.querySelector<HTMLButtonElement>('.agent-information-reader__pin')!.click())
  try {
    expect(agentBookmarks.get().bookmarks.map(item => item.agentSessionId)).toEqual([second])
    expect(preview()).toBe(panel)
    expect(panel.querySelector('.agent-information-reader__reading')).toBe(reading)
    expect(reading.scrollTop).toBe(43)
    expect(reading.textContent).toContain(response)
    expect(reading.textContent).not.toContain('Ready for review')
    if (showLatest) await act(async () => panel.querySelector<HTMLButtonElement>('.agent-information-reader__update button')!.click())
    const chosen = showLatest ? 'Ready for review' : response
    expect(reading.textContent).toContain(chosen)
    expect(panel.textContent).not.toContain('Card content changed')
    const paragraph = reading.querySelector('.focus-context-hover__recap p')
    await act(async () => panel.querySelector<HTMLButtonElement>('.agent-information-reader__pin')!.click())
    expect(agentBookmarks.get().bookmarks).toHaveLength(0)
    expect(preview()).toBe(panel)
    expect(panel.querySelector('.agent-information-reader__reading')).toBe(reading)
    expect(reading.textContent).toContain(chosen)
    expect(reading.querySelector('.focus-context-hover__recap p')).toBe(paragraph)
    expect(panel.textContent?.includes('Card content changed')).toBe(!showLatest)
    expect(select).not.toHaveBeenCalled()
    await act(async () => panel.querySelector<HTMLButtonElement>('.agent-information-reader__open')!.click())
    expect(select).toHaveBeenCalledExactlyOnceWith(second)
    expect(preview()).toBeNull()
  } finally {
    await act(async () => panel.querySelector<HTMLButtonElement>('.agent-information-reader__close')?.click())
  }
})

it.each(['Run', 'native source'] as const)('keeps the original text without reading or opening a replacement %s', async field => {
  const read = vi.spyOn(api.conversation, 'readAgentConversation')
  await act(async () => card().focus())
  const panel = preview()!, original = agentInformationPreview.get()!
  const sessions = useAppStore.getState().sessions
  const replacement = structuredClone(sessions)
  const next = replacement.filter(item => item.kind === 'agent').find(item => item.id === second)!
  if (field === 'Run') next.control.run.runId = 'replacement-run'
  else next.nativeHandle = { kind: 'provider', providerId: next.providerId, sessionId: 'replacement-source' }
  await act(async () => useAppStore.setState({ sessions: replacement }))
  await appendReply(second, 'Replacement content')
  expect(panel.isConnected).toBe(true)
  expect(panel.querySelector('.agent-information-reader__service[role="status"]')?.textContent).toContain('Run or source has changed')
  expect(panel.textContent).toContain(response)
  expect(panel.textContent).not.toContain('Replacement content')
  expect(panel.textContent).not.toContain('Card content changed')
  expect(agentInformationPreview.get()?.control).toBe(original.control)
  expect(read).toHaveBeenCalledTimes(1)
  const open = () => act(async () => panel.querySelector<HTMLButtonElement>('.agent-information-reader__open')!.click())
  await open()
  expect(select).not.toHaveBeenCalled()
  expect(preview()).toBe(panel)
  await act(async () => useAppStore.setState({ sessions }))
  expect(panel.querySelector('.agent-information-reader__service[role="status"]')).toBeNull()
  await open()
  expect(select).toHaveBeenCalledExactlyOnceWith(second)
  expect(preview()).toBeNull()
})

it('shows a pending Source request and its clearance while retaining the original temporary reading', async () => {
  const state = useAppStore.getState()
  const session = state.sessions.filter(item => item.kind === 'agent').find(item => item.id === second)!
  const identity = { runtimeId: 'source-runtime', agentSessionId: session.control.agentSessionId }
  const id = focusSourceContextId(identity.runtimeId, identity.agentSessionId)
  const read = vi.spyOn(api.conversation, 'readAgentConversation')
  const call = vi.fn().mockRejectedValue(new Error('Original input reading unavailable'))
  const access = { identity, locations: [], open: vi.fn(), select: vi.fn(), refresh: vi.fn(), observation: 'current' as const, isCurrent: () => true,
    conversationReference: { hostId: 'local', agentSessionId: identity.agentSessionId },
    conversationPort: sourceConversationPort({ call }, identity.agentSessionId, new Map(), new AbortController().signal) }
  const render = (current: typeof session, timeline = state.timelines[second]) => {
    const { control: _control, ...context } = agentContextForSession(current, timeline, undefined, undefined, null)
    return act(async () => root.render(<FocusContextRow context={{ ...context, id, hostId: focusSourceHostId(identity.runtimeId),
      access: { ...access, session: current } }} selected={false} onSelect={select} />))
  }
  const status = { state: 'working', source: 'native-hook', observedAt: Date.now(), stateEnteredAt: Date.now() } as const
  const working = { ...session, status, semanticStatus: status }
  await render(working)
  expect(call).not.toHaveBeenCalled()
  const trigger = container.querySelector<HTMLButtonElement>('button.focus-context')!
  await act(async () => trigger.focus())
  const panel = preview()!, paragraph = panel.querySelector('.focus-context-hover__recap p')!
  const label = () => panel.querySelector('.agent-information-reader__status')?.getAttribute('aria-label')
  expect(label()).toContain('Working')
  expect(call.mock.calls.map(([method]) => method)).toEqual(['conversationRead'])
  const selection = document.getSelection()!, range = document.createRange()
  range.selectNodeContents(paragraph)
  selection.removeAllRanges()
  selection.addRange(range)
  expect(selection.toString()).toContain(response)
  const waiting = { ...status, state: 'waiting' as const }
  const title = 'Confirm original Source edit'
  await render({ ...working, status: waiting, semanticStatus: waiting, pendingInteraction: {
    id: 'source-request', kind: 'permission', agentSessionId: identity.agentSessionId, title, toolName: 'edit',
    options: [{ id: 'once', kind: 'allow-once', label: 'Allow once' }, { id: 'deny', kind: 'reject-once', label: 'Deny' }],
    evidence: { source: waiting.source, observedAt: waiting.observedAt, run: session.control.run }
  } })
  expect(trigger.textContent).toContain(title)
  expect(label()).toContain('Request pending')
  expect(panel.querySelector('.agent-information-reader__service')?.textContent ?? '').toContain(title)
  expect(panel.textContent).not.toContain('Card content changed')
  await render(working)
  expect(label()).toContain('Working')
  expect(panel.textContent).not.toContain(title)
  const latest = 'Updated Source reply'
  const timeline = state.timelines[second]!
  await render(working, { ...timeline, revision: timeline.revision + 1,
    items: [...timeline.items, { ...timeline.items.at(-1)!, id: 'source-reply', content: latest, createdAt: 3, updatedAt: 3 }] })
  expect(trigger.textContent).toContain(latest)
  expect(panel.textContent).toContain('Card content changed · Reading kept')
  expect(panel.querySelector('.focus-context-hover__recap')?.textContent).not.toContain(latest)
  expect(preview()).toBe(panel)
  expect(panel.querySelector('.focus-context-hover__recap p')).toBe(paragraph)
  expect(selection.toString()).toContain(response)
  expect(call.mock.calls.map(([method]) => method)).toEqual(['conversationRead'])
  expect(read).not.toHaveBeenCalled()
  expect(access.open).not.toHaveBeenCalled()
  expect(access.select).not.toHaveBeenCalled()
  selection.removeAllRanges()
})

it('keeps the original Source reading through observation loss without adopting a different Run or Runtime', async () => {
  const state = useAppStore.getState()
  const { control, ...context } = createFocusProjectionSelector()(state).contexts.find(item => item.id === second)!
  const session = state.sessions.find(item => item.id === second)!
  const access = { identity: { runtimeId: 'source-runtime', agentSessionId: control!.agentSessionId }, locations: [],
    open: vi.fn(), select: vi.fn(), refresh: vi.fn(), session, observation: 'current' as const, isCurrent: () => true }
  const render = (current: typeof context) => act(async () => root.render(<FocusContextRow context={current} selected={false} onSelect={select} />))
  await render({ ...context, access })
  await act(async () => card().focus())
  const panel = preview()!
  const notice = () => panel.querySelector('.agent-information-reader__service[role="status"]')?.textContent
  expect(notice()).toBeUndefined()
  const { session: retainedSession, ...route } = access
  await render({ ...context, runId: '', access: { ...route, retainedSession, observation: 'unavailable', isCurrent: () => false } })
  expect(notice()).toContain('observation is currently unavailable')
  expect(agentInformationPreview.get()?.context.access?.session).toBeUndefined()
  expect(agentInformationPreview.get()?.context.access?.retainedSession).toBe(session)
  const replacement = structuredClone(session)
  replacement.control.run.runId = 'other-source-run'
  await render({ ...context, runId: replacement.control.run.runId, access: { ...access, session: replacement },
    recap: { ...context.recap!, reading: { text: 'Other Source content', truncated: false } } })
  expect(notice()).toContain('Run or source has changed')
  expect(panel.textContent).not.toContain('Card content changed')
  expect(agentInformationPreview.get()?.context.access?.session).toBeUndefined()
  expect(panel.textContent).toContain(response)
  expect(panel.textContent).not.toContain('Other Source content')
  await render({ ...context, access })
  expect(preview()).toBe(panel)
  expect(notice()).toBeUndefined()
  expect(agentInformationPreview.get()?.context.access?.session).toBe(session)
  await render({ ...context, access: { ...access, identity: { ...access.identity, runtimeId: 'another-runtime' } } })
  expect(preview()).toBeNull()
  expect(access.open).not.toHaveBeenCalled()
  expect(access.select).not.toHaveBeenCalled()
})

it.each(['host', 'control'] as const)('dismisses the temporary reading when its card is reused for a different %s', async field => {
  const context = createFocusProjectionSelector()(useAppStore.getState()).contexts.find(item => item.id === second)!
  const render = (current: typeof context) => act(async () => root.render(<FocusContextRow context={current} selected={false} onSelect={select} />))
  await render(context)
  const anchor = card()
  await act(async () => anchor.focus())
  expect(preview()?.textContent).toContain(response)
  await render(field === 'host' ? { ...context, hostId: 'other-host' }
    : { ...context, control: { ...context.control!, agentSessionId: 'other-owner' } })
  expect(card()).toBe(anchor)
  expect(preview()).toBeNull()
  expect(anchor.hasAttribute('aria-describedby')).toBe(false)
  expect(select).not.toHaveBeenCalled()
})

it('cancels pending intent on preference changes and preserves the original pinned reading through another preview', async () => {
  const config = useAppStore.getState().config!
  const setTrigger = (previewTrigger: 'keyboard' | 'deliberate') => act(async () =>
    useAppStore.setState({ config: { ...config, focus: { recentActivityHours: 48, previewTrigger } } }))
  await pointer(card(first), 'pointerover')
  await setTrigger('keyboard')
  await advance(650); expect(preview()).toBeNull()
  await act(async () => card(first).focus()); expect(preview()).toBeNull()
  await act(async () => card(first).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  const held = preview()!, reading = held.querySelector<HTMLElement>('.agent-information-reader__reading')!
  expect(document.activeElement).toBe(reading)
  reading.scrollTop = 43
  const token = agentInformationPreview.get()!.token
  let promotion: ReturnType<typeof agentInformationPreview.ensurePinned>
  await act(async () => { promotion = agentInformationPreview.ensurePinned(token, { x: 20, y: 20, width: 460, height: 600 }) })
  expect(promotion!.created).toBe(true)
  expect(agentBookmarks.get().bookmarks.map(item => item.agentSessionId)).toEqual([first])
  await setTrigger('deliberate')
  await pointer(card(), 'pointerover')
  await advance(599); expect(document.querySelectorAll('.focus-context-hover')).toHaveLength(1)
  await advance(1); expect(document.querySelectorAll('.focus-context-hover')).toHaveLength(2)
  expect(card(first).getAttribute('aria-describedby')).toBe(held.id)
  expect(card().getAttribute('aria-describedby')).toBe(agentInformationPreview.get()!.id)
  expect(held.querySelector('.agent-information-reader__reading')).toBe(reading)
  expect(reading.scrollTop).toBe(43)
  await setTrigger('keyboard')
  expect(preview()).toBe(held); expect(card().hasAttribute('aria-describedby')).toBe(false)
  await act(async () => promotion!.cancel())
  expect(agentBookmarks.get().bookmarks).toHaveLength(0)
  expect(agentInformationPreview.get()?.pinned).toBe(false)
  await act(async () => agentInformationPreview.dismiss(token))
  expect(preview()).toBeNull(); expect(card(first).hasAttribute('aria-describedby')).toBe(false)
  expect(select).not.toHaveBeenCalled()
})

it('reveals held facts and scoped inputs after intent, allows reading transfer and inner scrolling without moving input', async () => {
  const read = vi.spyOn(api.conversation, 'readAgentConversation')
  const historyPage = vi.spyOn(api.sessions, 'historyPage')
  const timeline = vi.spyOn(api.sessions, 'timeline')
  const projectAppearance = vi.spyOn(api.workspaces, 'appearance')
  const workspaceId = useAppStore.getState().config!.workspaces[0]!.id
  destination.focus(); await pointer(card(), 'pointerover'); await advance(179); expect(preview()).toBeNull()
  expect(read).not.toHaveBeenCalled()
  expect(historyPage).not.toHaveBeenCalled()
  expect(timeline).not.toHaveBeenCalled()
  expect(projectAppearance).not.toHaveBeenCalled()
  await advance(1); expect(preview()?.textContent).toContain(response); expect(preview()?.querySelector('.focus-context-hover__recap small')?.getAttribute('title')).toContain('Last reply observation')
  expect(preview()?.querySelector('.agent-information-reader__heading > small')?.getAttribute('title')).toContain(_hygiene_fixturePath("private/card-interaction")); expect(preview()?.querySelector('.agent-information-reader__facts')?.getAttribute('aria-label')).toContain('source')
  expect(document.activeElement).toBe(destination)
  const panel = preview()!; await pointer(card(), 'pointerout', panel); await pointer(panel, 'pointerover', card()); await advance(170)
  await act(async () => panel.dispatchEvent(new Event('scroll', { bubbles: false }))); expect(preview()).toBe(panel)
  const text = panel.querySelector('.focus-context-hover__recap p')!.firstChild!, range = document.createRange(); range.selectNodeContents(text)
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range); expect(window.getSelection()!.toString()).toContain(response)
  await pointer(panel, 'pointerout', destination); await advance(160); expect(preview()).toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0]![0]).toMatchObject({ hostId: 'local', agentSessionId: second })
  expect(timeline).not.toHaveBeenCalled()
  expect(projectAppearance).toHaveBeenCalledExactlyOnceWith(workspaceId)
  expect(select).not.toHaveBeenCalled()
})
it('Escape, external scroll, source changes and unmount cancel stale intents without claiming focus', async () => {
  destination.focus(); await pointer(card(), 'pointerover')
  await act(async () => destination.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  await advance(200); expect(preview()).toBeNull(); expect(document.activeElement).toBe(destination)
  await pointer(card(), 'pointerover'); await act(async () => { const changed = await useAppStore.getState().renameAgent(second, 'New current task'); expect(changed, JSON.stringify(useAppStore.getState().nameEditFailure)).toBe(true) })
  await advance(200); expect(preview()).toBeNull()
  await pointer(card(), 'pointerover'); await advance(180); expect(preview()).toBeTruthy()
  await act(async () => container.dispatchEvent(new Event('scroll'))); expect(preview()).toBeNull()
  await pointer(card(), 'pointerover'); await act(async () => root.render(null)); await advance(200); expect(preview()).toBeNull()
})
it('uses one keyboard-readable preview and the same exact-SID menu without selecting a same-name neighbor', async () => {
  await act(async () => card(first).focus()); expect(agentInformationPreview.get()?.control?.agentSessionId).toBe(first)
  await act(async () => card(second).focus()); expect(document.querySelectorAll('.focus-context-hover')).toHaveLength(1)
  expect(agentInformationPreview.get()?.control?.agentSessionId).toBe(second)
  const before = useAppStore.getState(), copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  await menu(second, 'shift-f10'); expect(preview()).toBeNull()
  for (const action of ['Rename Agent', 'Copy Agent Link', 'Stop Agent']) expect(menuEntry(action), action).toBeTruthy()
  const identity = document.querySelector('.focus-context-menu .agent-region-menu__summary strong')!
  expect(identity.textContent).toBe(useAppStore.getState().agentNames[second])
  expect(identity.getAttribute('title')).toBe(identity.textContent)
  expect(card(second).getAttribute('aria-pressed')).toBe('false'); expect(select).not.toHaveBeenCalled()
  await choose('Copy Agent Link'); expect(copy).toHaveBeenCalledExactlyOnceWith(formatSessionAddress(second))
  expect(useAppStore.getState().agentFocus).toBe(before.agentFocus); expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})
it.each([0, 180])('selects the card without reopening its reader on pointer focus after %i ms of hover', async delay => {
  const read = vi.spyOn(api.conversation, 'readAgentConversation')
  const button = card()
  destination.focus()
  await pointer(button, 'pointerover')
  await advance(delay)
  expect(Boolean(preview())).toBe(delay > 0)
  expect(read).toHaveBeenCalledTimes(delay ? 1 : 0)
  // happy-dom does not perform the browser's default focus action after mousedown.
  const down = { bubbles: true, cancelable: true, pointerType: 'mouse', buttons: 1 }
  await act(async () => { button.dispatchEvent(new PointerEvent('pointerdown', down)) })
  expect(preview()).toBeNull()
  await act(async () => {
    if (button.dispatchEvent(new MouseEvent('mousedown', down))) button.focus()
  })
  expect(document.activeElement).toBe(button)
  const reopened = Boolean(preview())
  await act(async () => {
    button.dispatchEvent(new PointerEvent('pointerup', { ...down, buttons: 0 }))
    button.dispatchEvent(new MouseEvent('mouseup', { ...down, buttons: 0 }))
    button.click()
  })
  await advance(200)
  expect(select).toHaveBeenCalledExactlyOnceWith(second, { start: expect.any(Number), eventTimestamp: null })
  expect(document.activeElement).toBe(destination)
  expect(reopened).toBe(false)
  expect(preview()).toBeNull()
  expect(read).toHaveBeenCalledTimes(delay ? 1 : 0)
  await act(async () => button.focus())
  expect(agentInformationPreview.get()?.control?.agentSessionId).toBe(second)
})
it.each(['pointercancel', 'pointerup', 'pointerout', 'mouseup'])('keeps the next keyboard preview after a press ends with %s without focusing', async end => {
  const button = card()
  destination.focus()
  await act(async () => {
    if (end === 'mouseup') {
      button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, buttons: 1 }))
      button.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    } else {
      button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', buttons: 1 }))
      button.dispatchEvent(new PointerEvent(end, { bubbles: true, pointerType: 'mouse' }))
    }
    button.focus()
  })
  expect(agentInformationPreview.get()?.control?.agentSessionId).toBe(second)
  expect(select).not.toHaveBeenCalled()
})
it('keeps exact card navigation after dismissing its action menu', async () => {
  await menu(second, true)
  await act(async () => document.querySelector('.focus-context-menu')!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' })))
  await advance(1)
  expect(document.querySelector('.focus-context-menu')).toBeNull()
  await act(async () => card(second).click())
  expect(select).toHaveBeenCalledExactlyOnceWith(second, { start: expect.any(Number), eventTimestamp: null }); expect(document.activeElement).toBe(destination)
})
it('keeps a newly opened keyboard menu when an older menu finishes restoring focus', async () => {
  vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  await menu(second, true)
  const copy = menuEntry('Copy Agent Link')
  expect(copy).toBeTruthy()
  await act(async () => copy!.click())
  await menu(second, 'shift-f10')
  await advance(1)
  const current = document.querySelector<HTMLElement>('.focus-context-menu')!
  expect(current?.dataset.agentSessionId).toBe(second)
  expect(current.contains(document.activeElement)).toBe(true)
  expect(select).not.toHaveBeenCalled()
})
it('Escape returns to the exact menu trigger without opening another preview', async () => {
  await menu(second, true)
  await act(async () => document.querySelector('.focus-context-menu')!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' })))
  await advance(1)
  expect(document.querySelector('.focus-context-menu')).toBeNull(); expect(document.activeElement).toBe(card())
  expect(preview()).toBeNull()
  await act(async () => destination.focus()); await pointer(card(), 'pointerover'); await advance(180)
  expect(preview()).toBeTruthy()
})
it('renames only the exact Agent, cancels safely, and clearing restores the existing derived name', async () => {
  const original = card(), status = original.parentElement!.querySelector('[data-focus-card-footer] .focus-context__state')!.textContent
  const recap = original.querySelector('.focus-context__recap')!.textContent
  expect(recap).toContain(response)
  const before = useAppStore.getState()
  await menu(); await choose('Rename Agent'); const input = await value('Discard this')
  const editing = container.querySelector<HTMLElement>('.focus-context--renaming')!
  const line = editing.querySelector('.focus-context__identity .focus-context__rename-line')!
  expect(line, 'The original card title hosts the editor').toBeTruthy()
  expect(line.querySelector('input')).toBe(document.activeElement)
  expect(line.querySelector('button[aria-label="Save name"]')).not.toBeNull()
  expect(line.querySelector('button[aria-label="Cancel rename"]')).not.toBeNull()
  expect(editing.querySelector('.focus-context__identity .focus-context__avatar')).not.toBeNull()
  expect(editing.parentElement?.querySelector('[data-focus-card-footer] .focus-context__state')?.textContent).toBe(status)
  expect(editing.querySelector('.focus-context__recap')?.textContent).toBe(recap)
  expect(editing.closest('button')).toBeNull()
  expect(editing.querySelector('button button, button input')).toBeNull()
  expect(document.activeElement).toBe(input); expect(input.closest('button')).toBeNull()
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  expect(useAppStore.getState().agentNames).toBe(before.agentNames); expect(document.activeElement).toBe(card())
  await menu(); await choose('Rename Agent'); const next = await value('Current renamed Agent')
  await act(async () => next.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })))
  await act(async () => { await vi.waitFor(() => expect(useAppStore.getState().agentNames[second]).toBe('Current renamed Agent')) })
  expect(useAppStore.getState().agentNames[second]).toBe('Current renamed Agent'); expect(useAppStore.getState().agentNames[first]).toBe(before.agentNames[first])
  expect(document.activeElement).toBe(card()); expect(select).not.toHaveBeenCalled()
  await vi.waitFor(async () => {
    await act(async () => { await Promise.all(vi.mocked(api.spatial.nameHistory).mock.results.map(result => result.value)) })
    expect(card().querySelector('.focus-context__former')?.textContent).toBe('Same visible Agent')
  })
  expect(card(first).querySelector('.focus-context__former')).toBeNull()
  await menu(); await choose('Rename Agent'); const clear = await value('   ')
  expect(container.querySelector('.focus-context--renaming .focus-context__former')).toBeNull()
  await act(async () => clear.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })))
  await act(async () => { await vi.waitFor(() => expect(useAppStore.getState().agentNames[second]).toBeUndefined()) })
  expect(useAppStore.getState().agentNames[second]).toBeUndefined(); expect(card().querySelector('strong')!.textContent).toBe('Derived task for ' + second)
  await vi.waitFor(async () => {
    await act(async () => { await Promise.all(vi.mocked(api.spatial.nameHistory).mock.results.map(result => result.value)) })
    expect(card().querySelector('.focus-context__former')?.textContent).toBe('Current renamed Agent')
  })
  expect(useAppStore.getState().agentFocus).toBe(before.agentFocus); expect(useAppStore.getState().sessions).toBe(before.sessions)
})
it('preserves IME editing and the unsent name when focus moves to a later input', async () => {
  await menu(); await choose('Rename Agent'); const input = await value('中文名称')
  for (const key of ['Enter', 'Escape']) await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key, isComposing: true })))
  expect(container.querySelector('.focus-context__rename')).toBe(input); expect(useAppStore.getState().agentNames[second]).toBe('Same visible Agent')
  await act(async () => destination.focus()); await advance(1)
  expect(input.value).toBe('中文名称'); expect(container.querySelector('.focus-context__rename')).toBe(input)
  expect(useAppStore.getState().agentNames[second]).toBe('Same visible Agent'); expect(api.spatial.renameLabel).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(destination)
})

const subject = { kind: 'agent-session', id: second }, labelKey = JSON.stringify([subject.kind, second])
function edit(revision: number, before: string, actual: string, status: 'applied' | 'failed' = 'applied') {
  const id = 'op-' + revision
  return { id, operationId: id, target: subject, ownerRevision: revision, before, requested: actual, actual, status,
    context: { actor: { kind: 'agent' as const, id: second, verified: true }, source: 'test', entryPoint: 'name', transport: null, location: {} },
    startedAt: revision, settledAt: revision, reason: null }
}
async function observeName(nameRevision: number, value: string) {
  await act(async () => useAppStore.setState(state => ({
    agentNames: { ...state.agentNames, [second]: value },
    nameLabels: { ...state.nameLabels, [labelKey]: { target: subject, value, operationId: 'op-' + nameRevision, source: 'derived', nameRevision } }
  })))
}
it('shares exact former names with the keyboard reader through pagination, reversions and duplicate cards', async () => {
  const history = vi.mocked(api.spatial.nameHistory)
  expect(history).not.toHaveBeenCalled()
  history.mockResolvedValueOnce({ records: [edit(2, 'A', 'B'), edit(3, 'B', 'A'), edit(4, 'A', 'C'),
    edit(5, 'Do not display', 'Never applied', 'failed')], nextCursor: 'op-5' })
    .mockResolvedValueOnce({ records: [{ ...edit(6, 'Other Agent', 'B'), target: { ...subject, id: first } },
      edit(7, 'C', 'B'), edit(8, 'B', 'A'), edit(9, 'Future', 'D')], nextCursor: null })
  await observeName(8, 'A')
  const hint = () => card().querySelector('.focus-context__former')
  expect(hint()?.textContent).toBe('B')
  expect(card().querySelector('strong')?.textContent).toBe('A')
  expect(card().querySelector('.focus-context__recap')?.textContent).toContain(response)
  expect(history.mock.calls.map(([query]) => [query?.target, query?.afterId])).toEqual([[subject, undefined], [subject, 'op-5']])
  await act(async () => card().focus())
  const details = preview()!.querySelector<HTMLDetailsElement>('details.agent-former-names')!
  expect(details.querySelector('summary')!.textContent).toContain('B+1')
  await act(async () => details.querySelector('summary')!.click())
  expect(details.open).toBe(true)
  expect([...details.querySelectorAll('bdi')].map(node => node.textContent)).toEqual(['B', 'C'])
  await act(async () => useAppStore.setState(state => ({ nameLabels: structuredClone(state.nameLabels) })))
  expect(history).toHaveBeenCalledTimes(2)
  expect(select).not.toHaveBeenCalled()
})
it('drops late former names on a new revision and retries a failed read from the same card preview', async () => {
  let release!: (result: Awaited<ReturnType<typeof api.spatial.nameHistory>>) => void
  const history = vi.mocked(api.spatial.nameHistory)
    .mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    .mockRejectedValueOnce(new Error('history unavailable'))
    .mockResolvedValueOnce({ records: [edit(3, 'Earlier', 'Now')], nextCursor: null })
  await observeName(2, 'Earlier')
  await observeName(3, 'Now')
  expect(card().querySelector('.focus-context__former')).toBeNull()
  expect(card().querySelector('strong')?.textContent).toBe('Now')
  await pointer(card(), 'pointerover'); await advance(180)
  const retry = preview()!.querySelector<HTMLButtonElement>('.agent-former-names button')!
  expect(retry.textContent).toBe('Retry')
  await act(async () => retry.click())
  expect(card().querySelector('.focus-context__former')?.textContent).toBe('Earlier')
  expect(preview()?.querySelector('.agent-former-names bdi')?.textContent).toBe('Earlier')
  await act(async () => release({ records: [edit(2, 'Stale', 'Earlier')], nextCursor: null }))
  expect(card().querySelector('.focus-context__former')?.textContent).toBe('Earlier')
  expect(history).toHaveBeenCalledTimes(3)
})

it('reads former names once for two visible occurrences and never lends local history to the same SID on another source', async () => {
  const history = vi.mocked(api.spatial.nameHistory).mockResolvedValue({ records: [edit(2, 'Local only', 'Agent')], nextCursor: null })
  await act(async () => root.render(null))
  await observeName(2, 'Agent')
  const context = createFocusProjectionSelector()(useAppStore.getState()).contexts.find(item => item.id === second)!
  const foreign = { ...context, access: { identity: { runtimeId: 'other', agentSessionId: second }, locations: [], select, open: select, refresh: select } }
  const props = { context, selected: false, onSelect: select }
  await act(async () => root.render(<><FocusContextRow {...props} context={foreign} /><FocusContextRow {...props} visible={false} /></>))
  expect(container.querySelectorAll('.focus-context__former')).toHaveLength(0)
  expect(history).not.toHaveBeenCalled()
  await act(async () => root.render(<><FocusContextRow {...props} context={foreign} /><FocusContextRow {...props} /><FocusContextRow {...props} /></>))
  expect(container.querySelectorAll('.focus-context__former')).toHaveLength(2)
  expect(history).toHaveBeenCalledTimes(1)
})
