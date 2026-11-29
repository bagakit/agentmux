const { fixtureEpoch: _reshape_fixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act, createElement, useMemo, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Terminal as BrowserTerminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import { AGENTMUX_CONTROL_SCHEMA_VERSION, type AgentMuxTerminalViewObservation } from '@agentmux/core/control'
import type { RuntimeEvent, SessionAttachResult, SessionSnapshot } from '../src/shared/contracts'
import { createWorkspaceLayout } from '@agentmux/layout'
import { rendererPerformance } from '../src/renderer/src/lib/renderer-performance'
import { api } from '../src/renderer/src/lib/api'
import { initializeRunServiceProjection, useAppStore } from '../src/renderer/src/store'
import * as storeModule from '../src/renderer/src/store'
import { goalDiscussionBindingKey } from '@agentmux/host/goal-discussion-bindings'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { editComposerDraft } from '../src/renderer/src/lib/composer-draft-edits'
import { observeTerminalAssociation, useObservedAppStore } from '../src/renderer/src/lib/use-observed-app-store'
import { agentSessionPresentationIndex, replaceSessionPresentation } from '../src/renderer/src/lib/session-presentation'
import { patchSessionTimelines } from '../src/renderer/src/lib/session-timeline-patch'
import * as fileContext from '../src/renderer/src/lib/session-project-file-context'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
const { TerminalView } = await import(process.env.AGENTMUX_TEST_TERMINAL_ENTRY ?? '../src/renderer/src/components/TerminalView') as typeof import('../src/renderer/src/components/TerminalView')
import { observeTerminalInputGeometry, readTerminalInputOverlapTop, readTerminalViewObservation, registerTerminalViewObservation } from '../src/renderer/src/lib/terminal-view-observation'
import { terminalResourceOwnerCounts } from '../src/renderer/src/lib/terminal-resource-owners'

// Native parser, buffers, modes and viewport methods are real; DOM paint/addons and Run boundary are not.
const fixture = vi.hoisted(() => ({ terminals: [] as BrowserTerminal[], receive: null as ((event: RuntimeEvent) => void) | null }))
vi.mock('@xterm/xterm', async () => {
  const { Terminal } = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm')
  return { Terminal: class extends Terminal {
    element: HTMLElement | undefined = undefined
    textarea: HTMLTextAreaElement | undefined = undefined
    constructor(options: ConstructorParameters<typeof Terminal>[0]) { super(options); fixture.terminals.push(this) }
    open(root: HTMLElement) { this.element = document.createElement('div'); this.textarea = document.createElement('textarea'); this.element.append(this.textarea); root.append(this.element) }
    refresh() {}
    focus() {}
    onRender = () => ({ dispose() {} })
    onSelectionChange = () => ({ dispose() {} })
    getSelection() { return '' }
    hasSelection() { return false }
    registerLinkProvider() { return { dispose() {} } }
    attachCustomKeyEventHandler() {}
  } }
})
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { activate() {} dispose() {} fit() {} proposeDimensions() { return { cols: 80, rows: 24 } } } }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { activate() {} dispose() {} onDidChangeResults() { return { dispose() {} } } } }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { activate() {} dispose() {} onContextLoss() { return { dispose() {} } } } }))
vi.mock('../src/renderer/src/lib/terminal-viewport-sync', () => ({ TerminalViewportSynchronizer: class {
  beginReplay() {} endReplay() {} acceptOwnerSize() {} setInteractiveResize() {} setVisible() {} observeViewport() {}
  async startLiveSynchronization() {} dispose() {}
} }))
vi.mock('../src/renderer/src/components/TerminalContextMenu', () => ({ TerminalContextMenu: ({ children }: { children: ReactNode }) => children }))

const originalState = useAppStore.getState()
const session: Extract<SessionSnapshot, { kind: 'agent' }> = {
  agentSessionUpdatedAt: _reshape_fixtureEpoch(0, 0, 1),
  id: 'observed-agent', hostId: 'local', workspacePath: _hygiene_fixturePath("synthetic"), label: 'Observed', createdAt: _reshape_fixtureEpoch(0, 0, 1), updatedAt: _reshape_fixtureEpoch(0, 0, 1),
  kind: 'agent', providerId: 'codex', executorId: 'codex', processState: 'running',
  status: { state: 'running', source: 'run-process', observedAt: _reshape_fixtureEpoch(0, 0, 1) }, latestOutputBytes: 0,
  capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
  control: { kind: 'agent', hostId: 'local', agentSessionId: 'observed-agent', run: { runId: 'observed-run' } }
}
const geometryIdentity = { regionId: 'observed-region', sessionId: session.id, runId: session.control.run.runId }
const origin = { workspaceId: 'workspace', tabGroupId: 'group', tabId: 'tab', regionId: 'observed-region' }
let root: Root
let releases: (() => void)[]
let attach: MockInstance<typeof api.sessions.attach>
let write: MockInstance<typeof api.sessions.write>
let recover: MockInstance<typeof api.sessions.recover>
let resize: MockInstance<typeof api.sessions.resize>

function surfaceState(current: SessionSnapshot = session, regionId = origin.regionId) {
  const tab = createWorkbenchTab(origin.tabId, { regionId, kind: current.kind, phase: 'attached', workspaceId: origin.workspaceId, sessionId: current.id })
  useAppStore.setState({ sessions: [current], tabs: { [tab.id]: tab }, layouts: { workspace: createWorkspaceLayout(origin.tabGroupId, [tab.id]) },
    activeWorkspaceId: origin.workspaceId, config: null, closingWorkbenchViews: {}, regionCaretFocus: null })
}
async function inspect(regionId = origin.regionId) {
  const result = await useAppStore.getState().executeControl({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
    requestId: 'inspect-observed', operation: 'inspect.region', target: { kind: 'region', regionId } })
  expect(result.operation).toBe('inspect.region')
  if (result.operation !== 'inspect.region') throw new Error('Unexpected real Control operation')
  return result.region
}
function replay(data: string): SessionAttachResult {
  return { attachmentId: 'observed-attachment', session, currentSize: { cols: 80, rows: 24 }, gap: null,
    terminal: { type: 'unknown', reason: 'origin_unknown' }, resizeRevision: 0,
    replay: [{ type: 'data', runId: session.control.run.runId, startByte: 0, endByte: data.length, dataBytes: new TextEncoder().encode(data) }] }
}
async function render(current: SessionSnapshot = session, props: { visible?: boolean; readOnly?: boolean; regionId?: string; readingRegionId?: string } = {}) {
  await act(async () => root.render(createElement(TerminalView, { session: current, themeId: 'graphite',
    interactiveResize: false, visible: props.visible ?? true, readOnly: props.readOnly ?? false, autoFocus: false,
    ...(props.readingRegionId ? { readingPlacement: { tabId: origin.tabId, regionId: props.readingRegionId, runtimeId: 'runtime', workbenchSessionId: current.id } } : {}),
    linkOrigin: { ...origin, regionId: props.regionId ?? origin.regionId } })))
}
async function ready(data: string) {
  attach.mockResolvedValue(replay(data))
  await render()
  await act(async () => await vi.waitFor(() => expect(readTerminalViewObservation({ regionId: origin.regionId, sessionId: session.id, runId: session.control.run.runId })?.liveReady).toBe(true)))
  expect(fixture.terminals).toHaveLength(1)
  return fixture.terminals[0]!
}
const lines = Array.from({ length: 600 }, (_, i) => `private-${i}\r\n`).join('')
function observed(runId = session.control.run.runId): AgentMuxTerminalViewObservation {
  return { runId, sampledAt: _reshape_fixtureEpoch(0, 0, 1), visible: true, readOnly: false, liveReady: true, acceptsInput: true,
    viewGrid: { cols: 80, rows: 24 }, buffer: { type: 'normal', baseY: 10, viewportY: 5, length: 34 }, mouseTrackingMode: 'any' }
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  fixture.terminals.length = 0; fixture.receive = null; releases = []
  attach = vi.spyOn(api.sessions, 'attach').mockResolvedValue(replay(lines))
  vi.spyOn(api.sessions, 'detach').mockResolvedValue(undefined)
  vi.spyOn(api.sessions, 'onEvent').mockImplementation(receive => { fixture.receive = receive; return () => { fixture.receive = null } })
  write = vi.spyOn(api.sessions, 'write').mockResolvedValue(undefined)
  resize = vi.spyOn(api.sessions, 'resize').mockResolvedValue({ cols: 80, rows: 24 })
  recover = vi.spyOn(api.sessions, 'recover')
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
  surfaceState()
  useAppStore.setState({ runtimeEndpointWarnings: [] })
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  releases.forEach(release => release())
  useAppStore.setState(originalState, true)
  document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals()
})

const warning = (boundary: 'core-ctxmux' | 'consumer-core', hostId = 'local') => ({ hostId, scope: 'observation' as const,
  step: boundary === 'core-ctxmux' ? 'Core to ctxmux connection' : 'Core control connection', availability: 'unverified' as const,
  observationOrigin: { kind: 'runtime-connection' as const, boundary },
  evidence: { source: 'agentmux' as const, observedAt: _reshape_fixtureEpoch(0, 0, 20) }, code: 'RUNTIME_UNAVAILABLE', message: 'This connection is lost', recovery: 'Refresh original observation' })

it.each([1, 15])('limits retained terminal Store work across %i original views', async count => {
  const observe = vi.fn()
  const create = fileContext.createSessionProjectFileContextSelector
  vi.spyOn(fileContext, 'createSessionProjectFileContextSelector').mockImplementation((...args) => {
    const selector = create(...args)
    const original = selector.observeAssociation
    selector.observeAssociation = (...input) => { observe(args[0]); original(...input) }
    return selector
  })
  const local = warning('core-ctxmux'), foreign = warning('core-ctxmux', 'other-host')
  const reads = vi.fn()
  const warnings = new Proxy([foreign, local], { get(target, key, receiver) {
    if (key === '0' || key === '1') reads(key)
    return Reflect.get(target, key, receiver)
  } })
  const focus = vi.fn(() => 'unrelated')
  useAppStore.setState({ regionCaretFocus: { get regionId() { return focus() }, nonce: 1 } })
  const sessions = Array.from({ length: count }, (_, index) => {
    const id = 'retained-' + index
    return { ...session, id, control: { ...session.control, agentSessionId: id, run: { runId: 'run-' + index } } }
  })
  useAppStore.setState({ sessions, runtimeEndpointWarnings: warnings })
  reads.mockClear()
  attach.mockImplementation(async control => ({ ...replay(''), attachmentId: 'lease-' + control.run.runId,
    session: sessions.find(current => current.control.run.runId === control.run.runId)! }))
  await act(async () => root.render(sessions.map((value, index) => createElement(TerminalView, { key: value.id,
    session: value, themeId: 'graphite', interactiveResize: false, visible: index === 0, autoFocus: false,
    linkOrigin: { ...origin, regionId: value.id } }))))
  await act(async () => await vi.waitFor(() => expect(sessions.every(value => readTerminalViewObservation({
    regionId: value.id, runId: value.control.run.runId, sessionId: value.id })?.liveReady)).toBe(true)))
  expect(fixture.terminals).toHaveLength(count)
  expect(observe).toHaveBeenCalledTimes(count)
  expect(reads.mock.calls).toEqual([['0'], ['1']])
  expect(focus).toHaveBeenCalled()
  observe.mockClear()
  reads.mockClear()
  focus.mockClear()
  await act(async () => {
    for (let index = 1; index <= 32; index++) useAppStore.setState(state => ({
      agentComposerDrafts: editComposerDraft(state.agentComposerDrafts, 'unrelated', String(index))
    }))
  })
  expect(useAppStore.getState().agentComposerDrafts.unrelated).toBe('32')
  expect([reads.mock.calls.length, focus.mock.calls.length, observe.mock.calls.length]).toEqual([0, 0, 0])
  await act(async () => useAppStore.setState({ regionCaretFocus: { regionId: 'elsewhere', nonce: 2 } }))
  expect(reads).not.toHaveBeenCalled()

  // The real Store removes the old observation, then appends its replacement.
  // Moving the unchanged local row must not notify any of the local terminals.
  await act(async () => useAppStore.setState({ regionCaretFocus: { get regionId() { return focus() }, nonce: 3 } }))
  focus.mockClear()
  const replace = (issue: typeof local) => act(async () => useAppStore.getState().applyEvent({
    type: 'core', hostId: issue.hostId, endpointObservation: { step: issue.step, warning: issue },
    event: { type: 'session-observation-state', observation: { state: 'unavailable', hasSnapshot: true }, evidence: issue.evidence }
  }))
  const newer = { ...foreign, message: 'Other Host changed' }
  await replace(newer)
  expect(useAppStore.getState().runtimeEndpointWarnings).toEqual([local, newer])
  expect(focus).not.toHaveBeenCalled()
  await replace({ ...local, message: 'Original Host changed' })
  expect(focus).toHaveBeenCalled()
  expect(document.body.textContent).toContain('Original Host changed')
  expect(document.body.textContent).not.toContain('Other Host changed')

  // The original grid and input owner stay mounted. A new recipient changes only its own file scope.
  const target = sessions.at(-1)!
  await act(async () => useAppStore.setState({ sessions: [...sessions.slice(0, -1),
    { ...target, control: { ...target.control, hostId: 'other-host' } }] }))
  expect(observe.mock.calls).toEqual([[target.id]])
  expect(attach).toHaveBeenCalledTimes(count)
  expect(api.sessions.detach).not.toHaveBeenCalled()
  await act(async () => root.render(null))
  observe.mockClear()
  await act(async () => useAppStore.setState({ sessions }))
  expect(observe).not.toHaveBeenCalled()
  expect(api.sessions.detach).toHaveBeenCalledTimes(count)
})

it('releases Session facts after the last ordinary reader leaves a retained terminal', async () => {
  await ready('')
  await render(session, { visible: false })
  const reads = vi.fn()
  const timeline = { agentSessionId: session.id, revision: 1, items: [] }
  const replace = () => useAppStore.setState({
    timelines: new Proxy({ [session.id]: timeline }, { get(target, key, receiver) {
      if (key === session.id) reads('timeline')
      return Reflect.get(target, key, receiver)
    } }),
    sessionNameMetadata: new Proxy({}, { ownKeys() { reads('names'); return [] } }),
    recoveryCandidates: new Proxy([], { get(target, key, receiver) {
      if (key === Symbol.iterator) reads('recovery')
      return Reflect.get(target, key, receiver)
    } })
  })
  function Reader() {
    const scope = useMemo(() => ({ sessionIds: [session.id], navigation: false }), [])
    return useObservedAppStore('sessionPane', true, scope, state => state.timelines[session.id]?.revision ?? 0)
  }
  const element = document.createElement('div'), ordinary = createRoot(element)
  try {
    await act(async () => ordinary.render([createElement(Reader, { key: 'closing' }), createElement(Reader, { key: 'remaining' })]))
    await act(async () => replace())
    expect(element.textContent).toBe('11')
    await act(async () => ordinary.render([createElement(Reader, { key: 'remaining' })]))
    expect(element.textContent).toBe('1')
    expect(new Set(reads.mock.calls.flat())).toEqual(new Set(['timeline', 'names', 'recovery']))
    timeline.revision++
    await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines } })))
    expect(element.textContent).toBe('2')
  } finally { await act(async () => ordinary.unmount()) }
  reads.mockClear()
  await act(async () => replace())
  expect(reads).not.toHaveBeenCalled()
  const updated = patchSessionTimelines(useAppStore.getState().timelines, { [session.id]: timeline })
  reads.mockClear()
  await act(async () => useAppStore.setState({ timelines: updated }))
  expect(reads).not.toHaveBeenCalled()
  expect(readTerminalViewObservation(geometryIdentity)?.liveReady).toBe(true)
  expect(attach).toHaveBeenCalledOnce()
})

it.each([1, 500])('routes changed Goal recipients past %i unrelated retained Session slots from the first publication', count => {
  const graph = desktopSpatialGraph(useAppStore.getState(), [])
  let current: typeof graph | null = graph
  vi.spyOn(storeModule, 'currentCoreSpatialGraph').mockImplementation(() => current)
  const local = { ...session, id: 'local-presentation' }
  const remote = { ...session, id: 'remote-presentation', hostId: 'remote', control: { ...session.control, hostId: 'remote' } }
  const others = Array.from({ length: count }, (_, i) => {
    const id = `unrelated-${i}`
    return { ...session, id, hostId: id, control: { ...session.control, hostId: id } }
  })
  const second = { ...local, id: 'second-local-presentation' }
  const reads = vi.fn(), visited = vi.fn()
  const tracked = (rows: SessionSnapshot[]) => new Proxy(rows, { get(target, key, receiver) {
    if (typeof key === 'string' && Number(key) >= 3) reads()
    return Reflect.get(target, key, receiver)
  } })
  const sessions = tracked([local, second, remote, ...others])
  useAppStore.setState({ sessions })
  // No selector has run. Count the shared presentation positions once, then one read per registered owner.
  const subscribe = (id: string) => releases.push(observeTerminalAssociation(id, () => visited(id)))
  expect(reads).not.toHaveBeenCalled()
  subscribe(local.id)
  const firstSubscription = reads.mock.calls.length
  for (const row of [second, remote, ...others]) subscribe(row.id)
  expect(visited).toHaveBeenCalledTimes(count + 3)
  const afterMount = reads.mock.calls.length
  const key = goalDiscussionBindingKey('target')
  const binding = (hostId: string, regionId = origin.regionId) => ({ [key]: {
    schema: 'agentmux.goal-discussion-binding.v1', tabId: origin.tabId, regionId,
    recipient: { kind: 'agent', hostId, agentSessionId: session.control.agentSessionId }
  } })
  const publish = (resources: typeof graph.resources | null, ...ids: string[]) => {
    visited.mockClear()
    current = resources && { ...graph, resources }
    useAppStore.setState({ demands: {} })
    expect(visited.mock.calls.flat().sort()).toEqual(ids.sort())
  }
  publish(binding('local'), local.id, second.id)
  const firstDelivery = reads.mock.calls.length - afterMount
  expect(firstDelivery).toBe(0)
  expect(firstSubscription).toBe(count)
  expect(afterMount - firstSubscription).toBe(count)
  publish(binding('local'))
  publish(binding('local', 'another-region'), local.id, second.id)
  publish(binding('remote'), local.id, second.id, remote.id)
  publish({ [key]: { schema: 'agentmux.goal-discussion-binding.v1', tabId: origin.tabId, regionId: origin.regionId } }, remote.id)
  publish(binding('local'), local.id, second.id)
  publish(null, local.id, second.id)
  expect(reads).toHaveBeenCalledTimes(afterMount)

  const moved = { ...remote, hostId: 'local', control: { ...remote.control, hostId: 'local' } }
  const reordered = tracked([moved, second, local, ...others])
  visited.mockClear()
  current = { ...graph, resources: binding('local') }
  useAppStore.setState({ sessions: reordered })
  expect(visited.mock.calls.flat().sort()).toEqual([local.id, second.id, moved.id].sort())
  // The whole replacement compares existing readers and builds the new presentation positions once.
  const afterReplacement = reads.mock.calls.length
  expect(afterReplacement - afterMount).toBe(3 * count)
  publish({}, local.id, second.id, moved.id)
  publish(binding('remote'))
  expect(reads).toHaveBeenCalledTimes(afterReplacement)
  console.log('GOAL_DELIVERY ' + JSON.stringify({ count, firstSubscription, afterMount, firstDelivery,
    replacement: afterReplacement - afterMount, nextDelivery: reads.mock.calls.length - afterReplacement }))

  // Exercise the independent general index only after measuring both notifications.
  const index = agentSessionPresentationIndex(sessions)
  const id = session.control.agentSessionId
  expect(index.get(id)).toEqual([local, second, remote, ...others])
  const replacement = agentSessionPresentationIndex(replaceSessionPresentation(sessions, remote, moved))
  expect(replacement.forAgent('remote', id)).toEqual([])
  expect(replacement.forAgent('local', id)).toEqual([local, second, moved])
  expect(replacement.forAgent('local', id)[2]).toBe(moved)
  expect(index.forAgent('remote', id)[0]).toBe(remote)
})

it.each(['avatar', 'composer'] as const)('Goal delivery skips a lone %s before and after the last interested reader', async kind => {
  const graph = desktopSpatialGraph(useAppStore.getState(), [])
  let current = graph
  vi.spyOn(storeModule, 'currentCoreSpatialGraph').mockImplementation(() => current)
  const reads = vi.fn(), ordinary = vi.fn(), terminal = vi.fn(), pane = vi.fn()
  const sessions = new Proxy([session, { ...session, id: 'unrelated' }], { get(target, key, receiver) {
    if (key === '0' || key === '1') reads(key)
    return Reflect.get(target, key, receiver)
  } })
  useAppStore.setState({ sessions })
  function Ordinary() {
    const scope = useMemo(() => ({ sessionIds: [session.id], navigation: false }), [])
    return useObservedAppStore(kind, false, scope, () => { ordinary(); return null })
  }
  function Pane() {
    const scope = useMemo(() => ({ sessionIds: [session.id], navigation: false, pane: origin }), [])
    return useObservedAppStore('sessionPane', false, scope, () => { pane(); return null })
  }
  const publish = (recipient?: string) => {
    current = { ...graph, resources: recipient ? { [goalDiscussionBindingKey('target')]: {
      schema: 'agentmux.goal-discussion-binding.v1', tabId: origin.tabId, regionId: origin.regionId,
      recipient: { kind: 'agent', hostId: session.hostId, agentSessionId: recipient }
    } } : {} }
    useAppStore.setState({ demands: {} })
  }
  await act(async () => root.render(createElement(Ordinary)))
  expect(ordinary).toHaveBeenCalled()
  ordinary.mockClear()
  publish(session.id)
  expect(ordinary).not.toHaveBeenCalled()
  expect(reads).not.toHaveBeenCalled()
  const stop = observeTerminalAssociation(session.id, terminal)
  expect(terminal).toHaveBeenCalledOnce()
  expect(reads.mock.calls.flat().filter(id => id === '1')).toHaveLength(1)
  const host = document.createElement('div'), paneRoot = createRoot(host)
  try {
    await act(async () => paneRoot.render(createElement(Pane)))
    pane.mockClear()
    publish()
    expect(terminal).toHaveBeenCalledTimes(2)
    expect(pane).toHaveBeenCalledOnce()
    expect(ordinary).not.toHaveBeenCalled()
    expect(reads.mock.calls.flat().filter(id => id === '1')).toHaveLength(1)
  } finally {
    stop()
    await act(async () => paneRoot.unmount())
  }
  const before = reads.mock.calls.length
  publish(session.id)
  expect(reads).toHaveBeenCalledTimes(before)
  expect(ordinary).not.toHaveBeenCalled()
  expect(terminal).toHaveBeenCalledTimes(2)
  expect(pane).toHaveBeenCalledOnce()
})

it('follows a changed Goal recipient through removal and reappearance of the same presentation', () => {
  const graph = desktopSpatialGraph(useAppStore.getState(), [])
  let current = graph
  vi.spyOn(storeModule, 'currentCoreSpatialGraph').mockImplementation(() => current)
  const seen = vi.fn()
  releases.push(observeTerminalAssociation(session.id, seen))
  const next = { ...session, control: { ...session.control, agentSessionId: 'replacement' } }
  const publish = (recipient: string, expected: number, sessions?: SessionSnapshot[]) => {
    current = { ...graph, resources: { [goalDiscussionBindingKey('target')]: {
      schema: 'agentmux.goal-discussion-binding.v1', tabId: origin.tabId, regionId: origin.regionId,
      recipient: { kind: 'agent', hostId: session.hostId, agentSessionId: recipient }
    } } }
    seen.mockClear()
    useAppStore.setState(sessions ? { sessions } : { demands: {} })
    expect(seen).toHaveBeenCalledTimes(expected)
  }
  publish(session.id, 1)
  publish('replacement', 1, replaceSessionPresentation(useAppStore.getState().sessions, session, next))
  publish('unrelated', 1)
  publish(session.id, 0)
  publish('replacement', 1, [])
  publish(session.id, 0)
  publish('unrelated', 1, [session])
  publish('replacement', 0)
  publish(session.id, 1)
})

it('remembers a hidden original Goal association even when removed before React commits', async () => {
  let graph = desktopSpatialGraph(useAppStore.getState(), [])
  vi.spyOn(storeModule, 'currentCoreSpatialGraph').mockImplementation(() => graph)
  const unrelated = Array.from({ length: 500 }, (_, i) => ({ ...session, id: `other-${i}`,
    control: { ...session.control, agentSessionId: `other-${i}` } }))
  let rows = 0
  useAppStore.setState({ sessions: new Proxy([session, ...unrelated], { get(target, key, receiver) {
    if (typeof key === 'string' && Number(key) > 0) rows++
    return Reflect.get(target, key, receiver)
  } }) })
  const readers = vi.spyOn(fileContext, 'createSessionProjectFileContextSelector')
  attach.mockResolvedValue(replay(''))
  await render(session, { visible: false })
  const mountRows = rows
  expect(mountRows).toBe(unrelated.length)
  await act(async () => {
    graph = { ...graph, resources: { [goalDiscussionBindingKey('test-goal')]: {
      schema: 'agentmux.goal-discussion-binding.v1', tabId: origin.tabId, regionId: origin.regionId,
      recipient: { kind: 'agent', hostId: session.hostId, agentSessionId: session.id } } } }
    useAppStore.setState({ demands: {} })
    graph = { ...graph, resources: {} }
    useAppStore.setState({ demands: {} })
  })
  console.log('TERMINAL_GOAL_DELIVERY ' + JSON.stringify({ mountRows, transientDelivery: rows - mountRows }))
  expect(rows).toBe(mountRows)
  expect(readers).toHaveBeenCalledOnce()
  const select = readers.mock.results[0]!.value
  expect(select(useAppStore.getState())).toMatchObject({ kind: 'unconfirmed', issue: 'The Goal association for this PMO Tab is unavailable.' })
  expect(attach).toHaveBeenCalledOnce()
})

it('routes caret changes to the current Region of a non-Agent terminal', async () => {
  const shell: SessionSnapshot = { ...session, kind: 'terminal', providerId: null,
    control: { kind: 'terminal', hostId: session.hostId, runId: session.control.run.runId, run: session.control.run } }
  surfaceState(shell)
  attach.mockResolvedValue({ ...replay(''), session: shell })
  const present = (regionId: string) => render(shell, { regionId, readingRegionId: origin.regionId })
  await present(origin.regionId)
  const terminal = fixture.terminals[0]!
  const focus = vi.spyOn(terminal, 'focus').mockImplementation(() => terminal.textarea!.focus())
  const request = async (regionId: string, nonce: number) => act(async () => useAppStore.setState({ regionCaretFocus: { regionId, nonce } }))
  await request('other-region', 1)
  expect(focus).not.toHaveBeenCalled()
  await request(origin.regionId, 2)
  expect(focus).toHaveBeenCalledOnce()
  expect(useAppStore.getState().regionCaretFocus).toBeNull()
  await present('new-region')
  await request(origin.regionId, 3)
  expect(focus).toHaveBeenCalledOnce()
  await request('new-region', 4)
  expect(focus).toHaveBeenCalledTimes(2)
  expect(attach).toHaveBeenCalledOnce()
})

it('reads current normal+mouse parser and public viewport through actual TerminalView and Store inspect without an input/resize/recovery', async () => {
  const terminal = await ready(lines + '\x1b[?1003h\x1b[?1006h')
  terminal.scrollToLine(300)
  const value = (await inspect()).terminalView
  expect(value).toEqual({ runId: session.control.run.runId, sampledAt: expect.any(Number), visible: true, readOnly: false,
    liveReady: true, acceptsInput: true, viewGrid: { cols: terminal.cols, rows: terminal.rows },
    buffer: { type: 'normal', baseY: terminal.buffer.active.baseY, viewportY: 300, length: terminal.buffer.active.length }, mouseTrackingMode: 'any' })
  expect(value!.buffer.baseY).toBeGreaterThan(300)
  expect(value!.buffer.length).toBeGreaterThan(500)
  const expectedKeys = ['acceptsInput','buffer','liveReady','mouseTrackingMode','readOnly','runId','sampledAt','viewGrid','visible']
  expect(Object.keys(value!).sort()).toEqual(expectedKeys.sort())
  const clock = vi.spyOn(Date, 'now').mockReturnValue(value!.sampledAt + 123)
  expect((await inspect()).terminalView?.sampledAt).toBe(value!.sampledAt + 123); clock.mockRestore()
  expect(write).not.toHaveBeenCalled(); expect(resize).not.toHaveBeenCalled(); expect(recover).not.toHaveBeenCalled()
  expect(attach).toHaveBeenCalledTimes(1)
})

it('consumes both connection origins through mounted TerminalView and explicitly reads storage for the same original Run', async () => {
  const storage = vi.spyOn(api.sessions, 'observeStorage').mockResolvedValue({ status: 'unsupported', run: session.control.run,
    runtime: { hostId: 'local', instanceId: 'native-original', buildIdentity: 'fixture', protocolVersion: 22, processId: 42 },
    observedAt: _reshape_fixtureEpoch(0, 0, 50), message: 'Exact Run storage is not advertised' })
  releases.push(initializeRunServiceProjection())
  const terminal = await ready('synthetic output\r\n')
  const nativeService = { revision: 7, owner: { type: 'serving' as const }, output: { type: 'serving' as const },
    input: { phase: { type: 'open' as const }, unsettledCommands: 0, unsettledRequestBytes: 0, writeBlocked: false,
      completedInputBytes: 0, activeConfirmedBytes: 0, currentSize: { cols: 80, rows: 24 } }, terminalFault: null }
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'run-service',
    run: session.control.run, agentSessionId: session.id, nativeService, evidence: { source: 'run-process', observedAt: _reshape_fixtureEpoch(0, 0, 9), run: session.control.run } } }))
  const originalDrafts = useAppStore.getState().agentComposerDrafts
  const foreign = [warning('core-ctxmux', 'unrelated-host')]
  const focus = vi.fn(() => 'elsewhere')
  await act(async () => useAppStore.setState({ regionCaretFocus: { get regionId() { return focus() }, nonce: 1 } }))
  focus.mockClear()
  await act(async () => useAppStore.setState({ runtimeEndpointWarnings: foreign }))
  expect(focus).not.toHaveBeenCalled()
  const unknown = { ...warning('consumer-core'), observationOrigin: null, code: 'CONTROL_PROTOCOL_ERROR', message: 'Unknown observation source' }
  await act(async () => useAppStore.setState({ runtimeEndpointWarnings: [unknown] }))
  expect(document.body.textContent).toContain(unknown.message)
  await act(async () => useAppStore.setState({ runtimeEndpointWarnings: foreign }))
  expect(document.body.textContent).not.toContain(unknown.message)
  focus.mockClear()
  await act(async () => useAppStore.setState({ runtimeEndpointWarnings: [warning('core-ctxmux'), warning('consumer-core'), warning('core-ctxmux', 'unrelated-host')] }))
  const container = document.body.querySelector('.terminal-view')!
  const connectionRows = () => [...container.querySelectorAll('.terminal-service-window .service-window')]
    .filter(row => row.querySelector('h2')?.textContent?.includes('connection'))
  expect(connectionRows()).toHaveLength(2)
  expect(focus).toHaveBeenCalled()
  expect(container.textContent).toContain('Core to ctxmux connection')
  expect(container.textContent).toContain('Core control connection')
  expect(container.textContent).toContain('last observed running')
  expect(container.textContent).toContain('revision 7')
  expect(container.textContent).toContain('by run-process')
  expect(container.textContent).not.toContain('unrelated-host')
  expect(storage).not.toHaveBeenCalled()
  const check = container.querySelector<HTMLButtonElement>('.terminal-storage-details button')
  expect(check, 'the actual TerminalView must supply its original storageControl').not.toBeNull()
  await act(async () => check!.click())
  expect(storage).toHaveBeenCalledExactlyOnceWith(session.control)
  expect(container.textContent).toContain('Exact Run storage is not advertised')
  const sequence = rendererPerformance.snapshot().inputRequests.user.started + 1
  await act(async () => terminal.input('x', true))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control, 'x', 'user', expect.objectContaining({ source: 'user', sequence }))
  expect(recover).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts).toBe(originalDrafts)
  expect(fixture.terminals).toEqual([terminal])
  await act(async () => useAppStore.setState({ runtimeEndpointWarnings: [warning('core-ctxmux')] }))
  expect(connectionRows()).toHaveLength(1)
  expect(container.textContent).toContain('Core to ctxmux connection')
  expect(storage).toHaveBeenCalledOnce()
  const pressured = { ...nativeService, revision: 8, output: { type: 'backpressured' as const } }
  await act(async () => {
    useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'run-service', run: session.control.run,
      agentSessionId: session.id, nativeService: pressured, evidence: { source: 'run-process', observedAt: _reshape_fixtureEpoch(0, 0, 10), run: session.control.run } } })
    useAppStore.setState({ runtimeEndpointWarnings: [{ ...warning('core-ctxmux'), availability: 'connected',
      code: 'CTXMUX_CONNECTION_OBSERVATION_PENDING', message: 'Native transport returned; Session recovery is pending' }] })
  })
  const nativeRow = [...container.querySelectorAll('.terminal-service-window .service-window')]
    .find(row => row.querySelector('h2')?.textContent?.includes('resource pressure'))
  expect(nativeRow).toBeDefined()
  expect(nativeRow!.getAttribute('data-kind')).toBe('indeterminate')
  expect(nativeRow!.textContent).toContain('last observed running')
  expect(container.textContent).toContain('Session recovery is pending')
  await act(async () => terminal.input('y', true))
  expect(write.mock.calls[1]).toEqual([session.control, 'y', 'user', expect.objectContaining({ source: 'user', sequence: sequence + 1 })])
})

it('reads real alternate+vt200/normal transitions and current hidden/readOnly/pending gates from the same instance', async () => {
  const terminal = await ready(lines + '\x1b[?1049h\x1b[?1000h\x1b[?1006h')
  expect((await inspect()).terminalView).toMatchObject({ buffer: { type: 'alternate', baseY: 0, viewportY: 0 }, mouseTrackingMode: 'vt200' })
  await render(session, { visible: false, readOnly: true })
  expect(api.sessions.onEvent).toHaveBeenCalledExactlyOnceWith(expect.any(Function), session.control)
  expect((await inspect()).terminalView).toMatchObject({ visible: false, readOnly: true, acceptsInput: false, liveReady: true })
  const hiddenData = '\x1b[1;1Hprivate-hidden-live-output'
  const hiddenBytes = new TextEncoder().encode(hiddenData)
  const replayLength = lines.length + '\x1b[?1049h\x1b[?1000h\x1b[?1006h'.length
  await act(async () => {
    fixture.receive!({ type: 'core', hostId: session.hostId, event: { type: 'terminal-output',
      run: { ...session.control.run }, dataBytes: hiddenBytes,
      evidence: { source: 'terminal-output', observedAt: _reshape_fixtureEpoch(0, 0, 2), run: { ...session.control.run },
        outputByteRange: { startByte: replayLength, endByte: replayLength + hiddenBytes.length } } } })
    await vi.waitFor(() => expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toContain('private-hidden-live-output'))
  })
  const pending: typeof session = { ...session, pendingInteraction: { id: 'private-request', kind: 'permission', agentSessionId: session.id,
    title: 'Private synthetic permission', options: [], evidence: { source: 'native-hook', observedAt: _reshape_fixtureEpoch(0, 0, 1) } } }
  surfaceState(pending); await render(pending)
  expect((await inspect()).terminalView).toMatchObject({ visible: true, readOnly: false, acceptsInput: true })
  await act(async () => await new Promise<void>(resolve => terminal.write('\x1b[?1049l\x1b[?1000l', resolve)))
  surfaceState(); await render()
  expect((await inspect()).terminalView).toMatchObject({ buffer: { type: 'normal' }, mouseTrackingMode: 'none', acceptsInput: true })
  expect(fixture.terminals).toHaveLength(1); expect(attach).toHaveBeenCalledTimes(1)
})

it('reports not-live readiness before attach settles and never guesses success', async () => {
  let release!: (result: ReturnType<typeof replay>) => void
  attach.mockReturnValue(new Promise(resolve => { release = resolve }))
  await render()
  expect((await inspect()).terminalView).toMatchObject({ liveReady: false, acceptsInput: true })
  const terminal = fixture.terminals[0]!
  const sequence = rendererPerformance.snapshot().inputRequests.user.started + 1
  await act(async () => terminal.input('x', true))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control, 'x', 'user',
    expect.objectContaining({ observerId: expect.any(String), source: 'user', sequence }))
  await act(async () => release(replay(lines)))
  await act(async () => await vi.waitFor(() => expect(readTerminalViewObservation({ regionId: origin.regionId, sessionId: session.id, runId: session.control.run.runId })?.liveReady).toBe(true)))
  expect((await inspect()).terminalView).toMatchObject({ liveReady: true, acceptsInput: true })
  expect(fixture.terminals).toEqual([terminal])
  expect(write).toHaveBeenCalledOnce()
})

it('the mounted terminal handler forwards native input with a permission present and preserves the same view', async () => {
  const terminal = await ready(lines)
  const pending: typeof session = { ...session, pendingInteraction: { id: 'native-pending', kind: 'permission', agentSessionId: session.id,
    title: 'Private permission', options: [], evidence: { source: 'native-hook', observedAt: _reshape_fixtureEpoch(0, 0, 1), run: session.control.run } } }
  surfaceState(pending); await render(pending)
  const sequence = rendererPerformance.snapshot().inputRequests.user.started + 1
  await act(async () => terminal.input('\u001b'))
  expect(write).toHaveBeenCalledExactlyOnceWith(session.control, '\u001b', 'user',
    expect.objectContaining({ observerId: expect.any(String), source: 'user', sequence }))
  expect(useAppStore.getState().sessions).toEqual([pending])
  expect((await inspect()).terminalView).toMatchObject({ liveReady: true, acceptsInput: true })
  expect(fixture.terminals).toEqual([terminal]); expect(attach).toHaveBeenCalledOnce()
  expect(recover).not.toHaveBeenCalled()
})

it('readdresses only the callback and releases unmounted views without rebuilding or mutating the Run', async () => {
  const readingRegionId = origin.regionId
  await render(session, { readingRegionId })
  await act(async () => await vi.waitFor(() => expect(readTerminalViewObservation(geometryIdentity)?.liveReady).toBe(true)))
  const original = fixture.terminals[0]!
  original.scrollToLine(11)
  surfaceState(session, 'moved-region'); await render(session, { regionId: 'moved-region', readingRegionId })
  expect(readTerminalViewObservation({ regionId: origin.regionId, sessionId: session.id, runId: session.control.run.runId })).toBeUndefined()
  expect((await inspect('moved-region')).terminalView?.runId).toBe(session.control.run.runId)
  expect(original.buffer.active.viewportY).toBe(11)
  expect(api.sessions.detach).not.toHaveBeenCalled()
  expect(fixture.terminals).toHaveLength(1); expect(attach).toHaveBeenCalledTimes(1)
  await act(async () => root.render(null))
  expect((await inspect('moved-region')).terminalView).toBeUndefined()
})

it('requests each original Region reading cut separately on the same Run', async () => {
  const source = { hostId: session.hostId, sessionId: session.id, runId: session.control.run.runId }
  const position = (regionId: string) => ({ seedId: regionId + '-seed', throughByte: 1, resizeRevision: 0 })
  const read = vi.spyOn(api.ui, 'readTerminalRegionReading').mockImplementation(async regionId => ({
    source, ...position(regionId), line: 0, historyRows: 1, rows: 24, cols: 80
  }))
  for (const regionId of ['first-reader', 'second-reader']) {
    surfaceState(session, regionId)
    attach.mockResolvedValue({ ...replay(lines), attachmentId: regionId })
    await render(session, { regionId })
    await act(async () => await vi.waitFor(() => expect(readTerminalViewObservation({ ...geometryIdentity, regionId })?.liveReady).toBe(true)))
    expect(read).toHaveBeenLastCalledWith(regionId)
    expect(attach).toHaveBeenLastCalledWith(session.control, 0, { kind: 'terminal-read', position: position(regionId) })
  }
  expect(attach).toHaveBeenCalledTimes(2)
  expect(api.sessions.detach).toHaveBeenCalledExactlyOnceWith('first-reader')
  expect(readTerminalViewObservation({ ...geometryIdentity, regionId: 'first-reader' })).toBeUndefined()
  expect(recover).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('omits an old Run callback against current Session facts until the actual new view is mounted', async () => {
  await ready(lines)
  const next: typeof session = { ...session, control: { ...session.control, run: { runId: 'new-observed-run' } } }
  surfaceState(next)
  expect((await inspect()).terminalView).toBeUndefined()
  await render(next)
  await act(async () => await vi.waitFor(() => expect(fixture.terminals).toHaveLength(2)))
  expect((await inspect()).terminalView?.runId).toBe(next.control.run.runId)
})

it('keeps only the latest exact callback, preserves it against older cleanup, and isolates getter failures', async () => {
  const identity = { regionId: origin.regionId, sessionId: session.id, runId: session.control.run.runId }
  const old = registerTerminalViewObservation(identity, () => observed())
  const latest = registerTerminalViewObservation(identity, () => ({ ...observed(), sampledAt: _reshape_fixtureEpoch(0, 0, 2) }))
  releases.push(old, latest); old()
  expect((await inspect()).terminalView?.sampledAt).toBe(2)
  expect(readTerminalViewObservation({ ...identity, sessionId: 'foreign-session' })).toBeUndefined()
  expect(readTerminalViewObservation({ ...identity, runId: 'foreign-run' })).toBeUndefined()
  const failing = registerTerminalViewObservation(identity, () => { throw new Error('private view unavailable') }); releases.push(failing)
  expect((await inspect()).terminalView).toBeUndefined()
  expect(useAppStore.getState().sessions[0]?.processState).toBe('running')
  expect(write).not.toHaveBeenCalled(); expect(recover).not.toHaveBeenCalled()
})

it('rechecks canonical Run after a synchronous getter reenters the Store', async () => {
  releases.push(registerTerminalViewObservation({ regionId: origin.regionId, sessionId: session.id, runId: session.control.run.runId }, () => {
    surfaceState({ ...session, control: { ...session.control, run: { runId: 'changed-during-read' } } })
    return observed()
  }))
  expect((await inspect()).terminalView).toBeUndefined()
})

it('omits observations for presentation-only Regions even when a callback is present', async () => {
  const tab = createWorkbenchTab(origin.tabId, { regionId: origin.regionId, kind: 'launcher', workspaceId: origin.workspaceId })
  useAppStore.setState({ tabs: { [tab.id]: tab } })
  const getter = vi.fn(() => observed())
  releases.push(registerTerminalViewObservation({ regionId: origin.regionId, sessionId: session.id, runId: session.control.run.runId }, getter))
  expect(await inspect()).toMatchObject({ kind: 'launcher' })
  expect((await inspect()).terminalView).toBeUndefined(); expect(getter).not.toHaveBeenCalled()
})

it('protects the actual current row after the caret moves left, including a wide continuation cell, without changing control facts', async () => {
  const terminal = await ready('AAAAAAAA界')
  const element = terminal.element!
  const screen = document.createElement('div'); screen.className = 'xterm-screen'; element.append(screen)
  vi.spyOn(screen, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, terminal.cols * 10, terminal.rows * 20))
  const popup = new DOMRect(100, 21, 9, 18), line = terminal.buffer.active.getLine(0)!
  expect(line.getCell(8)!.getWidth()).toBe(2); expect(line.getCell(9)!.getWidth()).toBe(0)
  const before = terminalResourceOwnerCounts(), changed = vi.fn()
  const stop = observeTerminalInputGeometry(geometryIdentity, changed); releases.push(stop)
  expect(terminalResourceOwnerCounts().terminalListeners).toBe(before.terminalListeners + 4)
  changed.mockClear()
  terminal.textarea!.dispatchEvent(new Event('compositionupdate'))
  expect(changed).toHaveBeenCalledOnce()
  changed.mockClear()
  await act(async () => await new Promise<void>(resolve => terminal.write('\x1b[9D', resolve)))
  expect(terminal.buffer.active.cursorX).toBe(1); expect(line.translateToString(true)).toBe('AAAAAAAA界')
  expect(changed).toHaveBeenCalled()
  expect(readTerminalInputOverlapTop(geometryIdentity, popup)).toBe(20)
  expect(readTerminalInputOverlapTop({ ...geometryIdentity, sessionId: 'another-session' }, popup)).toBeUndefined()
  expect(Object.keys((await inspect()).terminalView!).sort()).toEqual(['acceptsInput','buffer','liveReady','mouseTrackingMode','readOnly','runId','sampledAt','viewGrid','visible'].sort())
  await act(async () => await new Promise<void>(resolve => terminal.write('\x1b[2J\x1b[HAAA', resolve)))
  expect(readTerminalInputOverlapTop(geometryIdentity, popup)).toBeUndefined()
  stop(); stop(); expect(terminalResourceOwnerCounts()).toEqual(before)
  changed.mockClear()
  terminal.textarea!.dispatchEvent(new Event('compositionupdate'))
  expect(changed).not.toHaveBeenCalled()
  await render(session, { visible: false })
  expect(readTerminalInputOverlapTop(geometryIdentity, popup)).toBeUndefined()
  expect(write).not.toHaveBeenCalled(); expect(recover).not.toHaveBeenCalled()
})

it('binds a floating consumer before its exact Run registers and rejects replacement Run geometry', () => {
  const identity = { regionId: 'late-geometry-region', sessionId: session.id, runId: session.control.run.runId }, popup = new DOMRect(1, 2, 3, 4)
  const changed = vi.fn(), firstStop = vi.fn(), nextStop = vi.fn()
  let firstEvent: (() => void) | undefined, nextEvent: (() => void) | undefined
  const firstSubscribe = vi.fn((notify: () => void) => { firstEvent = notify; return firstStop })
  const nextSubscribe = vi.fn((notify: () => void) => { nextEvent = notify; return nextStop })
  const floatStop = observeTerminalInputGeometry(identity, changed); releases.push(floatStop)
  expect(readTerminalInputOverlapTop(identity, popup)).toBeUndefined()
  const old = registerTerminalViewObservation(identity, () => observed(), { readOverlapTop: () => 20, subscribe: firstSubscribe }); releases.push(old)
  expect(firstSubscribe).toHaveBeenCalledExactlyOnceWith(expect.any(Function)); expect(readTerminalInputOverlapTop(identity, popup)).toBe(20)
  const nextIdentity = { ...identity, runId: 'next-geometry-run' }
  const latest = registerTerminalViewObservation(nextIdentity, () => observed(nextIdentity.runId), { readOverlapTop: () => 30, subscribe: nextSubscribe }); releases.push(latest)
  expect(firstStop).toHaveBeenCalledTimes(1); expect(nextSubscribe).not.toHaveBeenCalled(); expect(readTerminalInputOverlapTop(identity, popup)).toBeUndefined()
  changed.mockClear(); firstEvent!(); expect(changed).not.toHaveBeenCalled()
  const nextFloatStop = observeTerminalInputGeometry(nextIdentity, changed); releases.push(nextFloatStop)
  expect(nextSubscribe).toHaveBeenCalledExactlyOnceWith(expect.any(Function))
  changed.mockClear(); nextEvent!(); expect(changed).toHaveBeenCalledTimes(1)
  old(); expect(readTerminalInputOverlapTop(nextIdentity, popup)).toBe(30)
  latest(); expect(nextStop).toHaveBeenCalledTimes(1); expect(readTerminalInputOverlapTop(nextIdentity, popup)).toBeUndefined()
  floatStop(); nextFloatStop(); nextFloatStop(); expect(nextStop).toHaveBeenCalledTimes(1)
  expect(write).not.toHaveBeenCalled(); expect(recover).not.toHaveBeenCalled()
})


it('owns the actual textarea geometry and style observer without locating it through a consumer', async () => {
  const terminal = await ready('')
  const textarea = terminal.textarea!
  vi.spyOn(textarea, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 50, 10, 20))
  const popup = new DOMRect(42, 55, 20, 15), changed = vi.fn()
  expect(readTerminalInputOverlapTop(geometryIdentity, popup)).toBe(50)
  const stop = observeTerminalInputGeometry(geometryIdentity, changed); releases.push(stop)
  changed.mockClear()
  await act(async () => { textarea.style.left = '12px'; await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(changed).toHaveBeenCalledTimes(1)
  stop(); changed.mockClear()
  await act(async () => { textarea.style.left = '24px'; await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(changed).not.toHaveBeenCalled()
  await render(session, { visible: false })
  expect(readTerminalInputOverlapTop(geometryIdentity, popup)).toBeUndefined()
  expect(write).not.toHaveBeenCalled(); expect(recover).not.toHaveBeenCalled()
})
