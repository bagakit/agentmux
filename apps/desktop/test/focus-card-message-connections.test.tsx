// @vitest-environment happy-dom
import { act, useContext, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentMuxMessageEvent, AgentMuxMessageEventReference, AgentTimelineItem } from '@agentmux/core'
import { projectConversationRecords } from '@agentmux/client-ui/conversation-records'
import { createWorkspaceLayout } from '@agentmux/layout'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { FocusRelations, FocusRelationScope, FocusTrackDemand } from '../src/renderer/src/components/FocusCardRelations'
import { focusAgentCreations, focusCreationDirectory } from '../src/renderer/src/lib/focus-agent-creations'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context'
import { FocusTimelineConnections } from '../src/renderer/src/components/FocusTimelineConnections'
import { createFocusTimeFormatters } from '../src/renderer/src/lib/focus-timeline-ruler'
import { FocusTimelineFind, FocusTimelineMatchContext, type FocusThreadEntry } from '../src/renderer/src/components/FocusTimelineFind'
import { FocusTimelineMailProvider, useMailSource } from '../src/renderer/src/components/FocusTimelineMail'
import { CollaborationBoundsIndex } from '../src/renderer/src/lib/collaboration-spatial-index'
import { timePosition } from '../src/renderer/src/lib/timeline-scale'
import { api } from '../src/renderer/src/lib/api'
import { workbenchSelectionCatalog } from '../src/renderer/src/lib/desktop-focus-navigation'
import { mainFocusPresentation } from '../src/renderer/src/lib/focus-tab-projection'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'

const dom = composerDOM(), workspace = composerConfig.workspaces[0]!
const original = { ...composerSession('focus-original'), label: 'Release Agent' }
const peer = { ...composerSession('focus-peer'), label: 'Review Agent' }
const other = { ...peer, id: 'elsewhere', hostId: 'elsewhere', label: 'Separate Host', control: { ...peer.control, hostId: 'elsewhere' } }
const tab = createWorkbenchTab('focus-original-tab', { kind: 'agent', phase: 'attached', regionId: 'focus-original-region', workspaceId: workspace.id, sessionId: original.id })
const choice = { spaceId: null, zoneId: null, topicId: null, workspaceId: workspace.id, groupId: 'focus-message-group', tabId: tab.id, regionId: 'focus-original-region' }
type RuntimeListener = Parameters<typeof api.sessions.onEvent>[0]
const listeners = new Set<RuntimeListener>()
const now = Date.now()

function message(messageId: string, senderSessionId: string, recipientSessionId: string): AgentMuxMessageEventReference {
  return { messageId, senderSessionId, recipientSessionId, threadId: 'original-thread', replyTo: null }
}

function event(sequence: number, ref: AgentMuxMessageEventReference, kind: AgentMuxMessageEvent['kind'] = 'message'): AgentMuxMessageEvent {
  return { sequence, kind, at: now, messages: [ref] }
}

const outgoing = message('first-outgoing', original.id, peer.id)
const incoming = message('first-incoming', peer.id, original.id)
const readPage = (events: AgentMuxMessageEvent[], throughSequence: number): Awaited<ReturnType<typeof api.sessions.messageEvents>> => ({
  hostId: 'local', participantSessionId: original.id, incarnation: 'focus-journal', events, throughSequence,
  afterSequence: 0, latest: true, beforeSequence: null, messageId: null, broadcastOperationId: null, nextAfterSequence: null, nextBeforeSequence: null
})

async function renderFocus() {
  const state = useAppStore.getState()
  const presentation = mainFocusPresentation(choice, state.tabs, workbenchSelectionCatalog(state), () => {})
  expect(presentation.projection?.selection[0]?.regionId).toBe(choice.regionId)
  await dom.render(<GlobalFocusSurface presentation={presentation} workspaceOpen={false} />)
}

function notify(hostId: string, senderSessionId: string, recipientSessionId: string, sequence: number) {
  for (const listener of listeners) listener({ type: 'core', hostId, event: { type: 'agent-message-changed',
    messageId: 'notify', sequence, messageSequence: sequence, live: true, recordKind: 'message', senderSessionId, recipientSessionId } })
}

beforeEach(async () => {
  listeners.clear()
  const config = { ...composerConfig, hosts: [...composerConfig.hosts, { id: 'elsewhere', kind: 'ssh' as const, hostname: 'example.invalid', label: 'Elsewhere' }] }
  useAppStore.setState({ config, sessions: [original, peer, other], tabs: { [tab.id]: tab },
    layouts: { [workspace.id]: createWorkspaceLayout(choice.groupId, [tab.id]) }, mainSurface: 'agents',
    focusView: 'list', focusTaskLayout: 'cards', scratchTopicSnapshots: {}, spaceZoneBindings: {},
    agentFocus: { execution: { sessionId: original.id, history: [] }, pmo: { sessionId: null } }, agentComposerDrafts: { [original.id]: 'Original draft' } })
  vi.spyOn(api.spatial, 'read').mockResolvedValue({ schemaVersion: 1, revision: 1, graph: desktopSpatialGraph(useAppStore.getState(), []) })
  await initializeSpatialControlFixture()
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
  vi.spyOn(api.sessions, 'onEvent').mockImplementation(listener => { listeners.add(listener); return () => listeners.delete(listener) })
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: workspace.path })
  // Layout and SVG direction are checked by the actual Electron card-relations scene.
  // This DOM fixture keeps layout outside its visible bounds, and checks transport demand.
  const query = Element.prototype.querySelectorAll
  vi.spyOn(Element.prototype, 'querySelectorAll').mockImplementation(function (this: Element, selectors) {
    if (selectors.startsWith('[data-focus-card-key="\\[')) return query.call(this, '[data-no-layout-fixture]')
    return query.call(this, selectors)
  })
})

describe('Focus message relationships', () => {
  it('reads exact metadata for a Runtime-qualified message and keeps the original draft', async () => {
    const localRuntime = 'original-local-runtime'
    const owner = vi.spyOn(api.sessions, 'executionCoordinatorTarget').mockResolvedValue({ hostId: 'local', runtimeId: localRuntime })
    const qualifiedOutgoing = { ...outgoing, senderRuntimeId: localRuntime, recipientRuntimeId: localRuntime }
    const read = vi.spyOn(api.sessions, 'messageEvents').mockResolvedValue(readPage([
      event(1, qualifiedOutgoing), event(2, qualifiedOutgoing, 'delivery')
    ], 2))
    const spawns = vi.spyOn(api.sessions, 'spawns'), body = vi.spyOn(api.sessions, 'readMessage')
    await renderFocus()
    await vi.waitFor(() => expect(owner).toHaveBeenCalledTimes(1))
    expect(read.mock.calls).toEqual([[{ hostId: 'local', agentSessionId: original.id }, { latest: true, limit: 50 }]])
    expect(spawns).not.toHaveBeenCalled()
    expect(body).not.toHaveBeenCalled()
    expect(useAppStore.getState().agentComposerDrafts[original.id]).toBe('Original draft')
  })

  it('reads only the visible selected participant when unrelated cards and notifications grow', async () => {
    const read = vi.spyOn(api.sessions, 'messageEvents').mockResolvedValue(readPage([event(1, outgoing)], 501))
    await renderFocus()
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    await act(async () => {
      useAppStore.setState(state => ({ sessions: [...state.sessions, ...Array.from({ length: 100 }, (_, index) => composerSession('unrelated-' + index))] }))
      for (let index = 0; index < 100; index++) notify('local', 'unrelated-' + index, 'some-other-unrelated-agent', index + 502)
      notify('elsewhere', original.id, peer.id, 602)
    })
    expect(read).toHaveBeenCalledTimes(1)
    read.mockResolvedValue(readPage([event(1, outgoing), event(602, incoming)], 602))
    await act(async () => notify('local', peer.id, original.id, 602))
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => { useAppStore.setState({ mainSurface: 'survey' }) })
    await act(async () => notify('local', original.id, peer.id, 603))
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('keeps the workface when the original message read is unconfirmed and retries the same participant', async () => {
    const read = vi.spyOn(api.sessions, 'messageEvents')
      .mockResolvedValueOnce({ ...readPage([], 3), hostId: 'elsewhere' })
      .mockResolvedValueOnce(readPage([], 4))
    const startup = useAppStore.getState()
    await renderFocus()
    const notice = dom.container.querySelector<HTMLElement>('.focus-message-connection-notice')
    expect(notice?.getAttribute('role')).toBe('status')
    expect(notice?.textContent).toContain('Message links could not refresh')
    await dom.click('.focus-message-connection-notice button')
    expect(read.mock.calls).toEqual([
      [{ hostId: 'local', agentSessionId: original.id }, { latest: true, limit: 50 }],
      [{ hostId: 'local', agentSessionId: original.id }, { latest: true, limit: 50 }]
    ])
    expect(dom.container.querySelector('.focus-message-connection-notice')).toBeNull()
    expect(useAppStore.getState().tabs).toBe(startup.tabs)
    expect(useAppStore.getState().agentComposerDrafts).toBe(startup.agentComposerDrafts)
  })
})

afterEach(() => { vi.unstubAllGlobals() })
function readJournal(page: ReturnType<typeof readPage>) {
  return vi.spyOn(api.sessions, 'messageEvents').mockImplementation(async ({ agentSessionId }) =>
    agentSessionId === original.id ? page : { ...readPage([], 0), participantSessionId: agentSessionId })
}

it.for(['cards', 'list'] as const)('links the same participant on %s and the timeline without replay or scrub reads', async (layout, { task }) => {
  const { reads: watched } = timelineGeometry()
  const at = Date.now()
  const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: at, stateEnteredAt: at - 60 * 60_000 }
  const from = JSON.stringify(['local', original.id]), to = JSON.stringify(['local', peer.id])
  useAppStore.setState({ focusTaskLayout: layout, focusTimelineWindow: { hours: 4, anchor: at },
    sessions: [original, peer].map(session => ({ ...session, status, semanticStatus: status })) })
  vi.mocked(api.sessions.historySources).mockResolvedValue({ warnings: [], sources: [{
    hostId: peer.hostId, agentSessionId: peer.id, state: 'active', history: {
      providerId: peer.providerId, executorId: peer.executorId, workspacePath: peer.workspacePath, createdAt: at - 45 * 60_000,
      creation: { createOperationId: 'create-peer', initialPrompt: 'confirmed',
        derivation: { kind: 'custom', operationId: 'derive-peer', agentSessionId: original.id, owner: { kind: 'local' }, run: original.control.run } }
    }
  }] })
  const read = readJournal(readPage([
    { ...event(1, outgoing), at: at - 30 * 60_000 }, { ...event(2, incoming), at: at - 30 * 60_000 + 20 }
  ], 2))
  await renderFocus()
  const line = (kind: string) => dom.container.querySelector<SVGPathElement>(`.recent-focus__connections [data-timeline-relation="${kind}"]`)
  await vi.waitFor(() => expect(line('communication')).not.toBeNull())
  const message = line('communication')!
  expect(message.dataset.timelineFrom).toBe(from)
  expect(message.dataset.timelineTo).toBe(to)
  expect(message.getAttribute('marker-end')).toContain('communication')
  expect(message.getAttribute('marker-start')).toBe(message.getAttribute('marker-end'))
  expect(message.getAttribute('stroke-dasharray')).toBeTruthy()
  expect(message.parentElement?.getAttribute('aria-description')).toContain('Loaded message window')
  expect(message.parentElement?.getAttribute('tabindex')).toBe('0')
  const derived = line('derivation')!
  expect(derived.dataset.timelineFrom).toBe(from)
  expect(derived.dataset.timelineTo).toBe(to)
  expect(derived.getAttribute('marker-end')).toContain('derivation')
  expect(derived.hasAttribute('marker-start')).toBe(false)
  expect(derived.getAttribute('d')).not.toBe(message.getAttribute('d'))
  expect([...watched.keys()].sort()).toEqual([original.id, peer.id].sort())
  watched.clear()
  const layer = dom.container.querySelector<SVGSVGElement>('.recent-focus__connections')!
  const geometry = vi.spyOn(layer, 'getBoundingClientRect')
  const source = dom.container.querySelector<HTMLElement>(`[data-focus-timeline-id="${original.id}"] .recent-focus__working`)!
  await act(async () => {
    source.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    for (let i = 0; i < 100; ++i) source.dispatchEvent(new PointerEvent('pointermove', { clientX: i, bubbles: true }))
  })
  expect(layer.querySelectorAll('.focus-creation-edge[data-preview]')).toHaveLength(2)
  expect(layer.querySelectorAll('.focus-creation-underlay[data-preview]')).toHaveLength(2)
  expect(dom.container.querySelectorAll('.recent-focus__working[data-link-preview]')).toHaveLength(2)
  expect(layer.querySelector('.focus-creation-pulse')).toBeNull()
  expect(dom.container.querySelector('.focus-creation-connections [data-preview]')).toBeNull()
  const lane = dom.container.querySelector('.recent-focus__lane')!
  await act(async () => {
    lane.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    for (let i = 0; i < 100; ++i) lane.dispatchEvent(new PointerEvent('pointermove', { clientX: 220 + i, bubbles: true }))
    dom.container.querySelector('.recent-focus__viewport')!.dispatchEvent(new Event('scroll'))
  })
  expect(layer.hasAttribute('data-preview')).toBe(false)
  expect(dom.container.querySelector('[data-link-preview]')).toBeNull()
  expect(geometry).not.toHaveBeenCalled()
  expect(watched.size).toBe(0)
  const updates = 12
  for (let i = 1; i <= updates; i++) await act(async () => {
    useAppStore.setState(state => ({ sessions: state.sessions.map(item => item.id === original.id
      ? { ...item, updatedAt: at + i, status: { ...item.status, observedAt: at + i } } : item) }))
  })
  expect(useAppStore.getState().sessions[0]!.status.observedAt).toBe(at + updates)
  expect(line('communication')).toBe(message)
  expect(line('derivation')).toBe(derived)
  Object.assign(task.meta, { benchmark: { [layout]: { updates, layoutReads: geometry.mock.calls.length } } })
  expect(geometry, 'unrelated clock updates must not force a timeline layout').not.toHaveBeenCalled()
  // A project can disappear in a second commit with no change of range.
  // Keep the next animation frame pending while the structure changes.
  const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
  try {
    await dom.click('.recent-focus__project-heading')
    await vi.waitFor(() => expect(line('communication')).toBeNull())
    await dom.click('.recent-focus__project-heading')
    await vi.waitFor(() => expect(line('communication')).not.toBeNull())
  } finally { frame.mockRestore() }
  expect(geometry).toHaveBeenCalled()
  expect(read.mock.calls.map(([subject]) => subject.agentSessionId)).toEqual([original.id, peer.id, peer.id])
  expect(read.mock.calls.every(([, options]) => options?.latest && options.limit === 50)).toBe(true)
})

// happy-dom supplies no layout. The product still owns the work observations,
// selected relationship graph, grouped messages and the shared arrow renderer.
function timelineGeometry(crossing = false) {
  if (!crossing) vi.stubGlobal('IntersectionObserver', class extends IntersectionObserver {
    constructor(private readonly handler: IntersectionObserverCallback, options?: IntersectionObserverInit) { super(handler, options) }
    override observe(target: Element) {
      if (!target.matches('.recent-focus__track-content')) return
      const id = target.parentElement?.dataset.focusTimelineId
      queueMicrotask(() => this.handler([{ target, isIntersecting: id === original.id || id === peer.id } as IntersectionObserverEntry], this))
    }
  })
  const rect = HTMLElement.prototype.getBoundingClientRect
  const reads = new Map<string, number>()
  let bottom = 160
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('.recent-focus__time-scale')) return new DOMRect(148, 0, 500, 24)
    if (this.matches('.recent-focus__viewport')) return new DOMRect(0, 0, 660, bottom)
    if (this.matches('.recent-focus__track-content')) return new DOMRect(0, 64, 660, 38)
    if (!this.matches('.recent-focus__track, .recent-focus__working, [data-direct-message-id]')) return rect.call(this)
    const id = this.closest<HTMLElement>('[data-focus-timeline-id]')!.dataset.focusTimelineId!
    reads.set(id, (reads.get(id) ?? 0) + 1)
    const top = id === original.id ? 26 : crossing && id === peer.id ? 102 : 64
    if (this.matches('.recent-focus__track')) return new DOMRect(0, top, 660, 38)
    if (this.dataset.directMessageId) return new DOMRect(148 + Number(this.dataset.displayFraction) * 500 - 10, top, 20, 24)
    const left = parseFloat(this.style.left) || 0
    return new DOMRect(148 + left * 5, top + 4, (parseFloat(this.style.width) || 100) * 5, 30)
  })
  return { reads, setBottom: (height: number) => { bottom = height } }
}

const relationLine = (kind: string) =>
  dom.container.querySelector<SVGPathElement>(`.recent-focus__connections [data-timeline-relation="${kind}"]`)

it('dates two work clips from a single original message and the direct, run-qualified creation only', async () => {
  const { reads } = timelineGeometry()
  const at = Date.now(), createdAt = at - 75 * 60_000, sent = at - 50 * 60_000
  const working = (session: typeof original, start: number) => {
    const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: at, stateEnteredAt: start }
    return { ...session, status, semanticStatus: status }
  }
  useAppStore.setState({ focusTaskLayout: 'list', focusTimelineWindow: { hours: 4, anchor: at },
    sessions: [working(original, at - 90 * 60_000), working(peer, createdAt + 240000), other] })
  vi.mocked(api.sessions.historySources).mockResolvedValue({ warnings: [], sources: [{
    hostId: peer.hostId, agentSessionId: peer.id, state: 'active', history: {
      providerId: peer.providerId, executorId: peer.executorId, workspacePath: peer.workspacePath, createdAt,
      creation: { createOperationId: 'original-create', initialPrompt: 'confirmed',
        derivation: { kind: 'custom', operationId: 'derive-peer', agentSessionId: original.id, owner: { kind: 'local' }, run: original.control.run } }
    }
  }] })
  const recorded = { ...event(1, outgoing), at: sent }
  const receipt = { ...event(2, outgoing, 'delivery'), state: 'delivered' as const, at: sent + 6000 }
  const read = readJournal(readPage([recorded, receipt], 2))
  const body = vi.spyOn(api.sessions, 'readMessage')
  await renderFocus()
  await vi.waitFor(() => expect(relationLine('communication')?.dataset.timelineAt).toBe(String(sent)))
  expect(relationLine('derivation')?.dataset.timelineToAt).toBe(String(createdAt + 240000))
  expect(relationLine('communication')?.dataset.timelineToAt).toBe(String(sent + 6000))
  const points = routePoints(relationLine('derivation')!)
  expect(points.at(-1)!.x).toBeGreaterThan(points[0]!.x)
  expect(relationLine('derivation')?.dataset.timelineAt).toBe(String(createdAt))
  expect(relationLine('communication')!.getAttribute('d')).not.toBe(relationLine('derivation')!.getAttribute('d'))
  expect(relationLine('communication')!.getAttribute('marker-end')).toContain('communication')
  expect(relationLine('communication')!.getAttribute('stroke-dasharray')).toBeTruthy()
  const snapshot = read.mock.calls.length
  const lane = dom.container.querySelector('.recent-focus__lane')!
  reads.clear()
  await act(async () => {
    lane.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    for (let i = 0; i < 100; i++) lane.dispatchEvent(new PointerEvent('pointermove', { clientX: i + 250, bubbles: true }))
  })
  expect(reads.size).toBe(0)
  expect(read).toHaveBeenCalledTimes(snapshot)
  expect(body).not.toHaveBeenCalled()
  // Two directions, one pair of working clips, one counted arrow.
  read.mockResolvedValue(readPage([recorded, receipt, { ...event(3, incoming), at: sent + 8000 }], 3))
  await act(async () => notify('local', peer.id, original.id, 3))
  await vi.waitFor(() => expect(relationLine('communication')?.getAttribute('marker-start')).toContain('communication'))
  expect(relationLine('communication')!.dataset.timelineCount).toBe('2')
  expect(relationLine('derivation')!.dataset.timelineAt).toBe(String(createdAt))
})

it('moves both ends with the ruler in the same frame as each zoom without rereading the journal', async () => {
  const { reads } = timelineGeometry()
  const at = Date.now(), sent = at - 20 * 60_000, delivered = sent + 5 * 60_000
  const working = (session: typeof original) => {
    const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: at, stateEnteredAt: at - 90 * 60_000 }
    return { ...session, status, semanticStatus: status }
  }
  useAppStore.setState({ focusTaskLayout: 'list', focusTimelineWindow: { hours: 4, anchor: at },
    sessions: [working(original), working(peer), other] })
  const read = readJournal(readPage([
    { ...event(1, outgoing), at: sent },
    { ...event(2, outgoing, 'delivery'), state: 'delivered', at: delivered }
  ], 2))
  await renderFocus()
  await vi.waitFor(() => expect(relationLine('communication')?.dataset.timelineToAt).toBe(String(delivered)))
  const axis = dom.container.querySelector<HTMLElement>('.recent-focus')!
  for (const [direction, hours] of [['in', 2], ['in', 1], ['out', 2], ['out', 4]] as const) {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    reads.clear()
    act(() => axis.querySelector<HTMLButtonElement>(`[aria-label="Zoom ${direction} Focus timeline"]`)!.click())
    const start = Number(axis.dataset.windowStart), end = Number(axis.dataset.windowEnd)
    expect(end - start).toBe(hours * 3_600_000)
    const points = routePoints(relationLine('communication')!)
    const x = (instant: number) => 148 + 500 * (instant - start) / (end - start)
    expect(points[0]!.x).toBeCloseTo(x(sent))
    expect(points.at(-1)!.x).toBeCloseTo(x(delivered))
    expect(reads.size).toBe(0)
  }
  expect(read).toHaveBeenCalledTimes(2)
})

it('uses half-open work intervals and the current endpoint, omitting the arrow on uncertainty', async () => {
  const { reads, setBottom } = timelineGeometry()
  const edge = { from: 'a', to: 'b', creator: 'A', child: 'B', kind: 'derivation' as const,
    origin: { at: 80, parentRunId: 'new' } }
  const scope = { edges: [edge], cards: true, notice: null, setTracks() {} }
  const range = { start: 0, end: 120, anchor: 90, compression: 3 }
  const render = async (options: { group?: boolean; overlap?: boolean; wrongRun?: boolean; offscreen?: boolean; unknown?: boolean; unmount?: boolean; shift?: boolean } = {}) =>
    dom.render(<FocusRelations.Provider value={scope}>
      <div className="recent-focus__viewport">
        <div className="recent-focus__time-scale" />
        <div className="recent-focus__tracks">
          <FocusTimelineConnections range={options.offscreen ? { start: 81, end: 120 } : options.shift ? { ...range, start: 12 } : range} />
          <div className="recent-focus__track" data-focus-timeline-key="a" data-focus-timeline-id={original.id}>
            <div className="recent-focus__track-content"><div className="recent-focus__lane">{!options.unmount && <div className="recent-focus__work-row">
              <button className="recent-focus__working" data-working-entered-at={10} data-working-through={options.overlap ? 81 : 80} data-run-id="old" data-work-end="state-change" />
              <button className="recent-focus__working" data-working-entered-at={80} data-working-through={100} data-run-id={options.wrongRun ? 'wrong' : 'new'} data-work-end="run-ended" />
            </div>}</div></div>
          </div>
          <div className="recent-focus__track" data-focus-timeline-key="b" data-focus-timeline-id={peer.id}>
            <button className="recent-focus__working" data-working-entered-at={70} data-working-through={80} data-run-id="child" data-work-end={options.unknown ? 'unknown' : 'current'} />
            {options.group && <button className="recent-focus__message--group" data-message-at={78} data-message-through={81} />}
          </div>
          {Array.from({ length: 80 }, (_, i) => <div key={i} className="recent-focus__track" data-focus-timeline-id={'other' + i} data-focus-timeline-key={'other' + i} />)}
        </div>
      </div>
    </FocusRelations.Provider>)
  const path = () => relationLine('derivation')!
  const anchored = async (visible: boolean) => {
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
    if (visible) expect(path().hasAttribute('data-timeline-at')).toBe(true)
    else expect(path()).toBeNull()
  }
  await render()
  await anchored(true)
  const x = 148 + 5 * timePosition(80, range)
  const clockX = () => Number(path().getAttribute('d')!.split(' ')[1])
  expect(clockX()).toBeCloseTo(x)
  // The SVG is transparent to input. Simulate only its missing hit-test API,
  // then use the real delegated pointer listener and shared relation preview.
  const layer = dom.container.querySelector<SVGSVGElement>('.recent-focus__connections')!
  const lane = dom.container.querySelector<HTMLElement>('.recent-focus__lane')!
  const hit = layer.querySelector<SVGPathElement>('.focus-creation-hit')!
  const point = vi.fn(({ x: localX, y }: DOMPoint) => Math.abs(localX - (x - 14)) < .5 && y === 62)
  Object.defineProperty(layer, 'createSVGPoint', { value: () => new DOMPoint() })
  Object.defineProperty(hit, 'isPointInStroke', { value: point })
  const geometry = vi.spyOn(layer, 'getBoundingClientRect')
  const move = () => {
    const event = new PointerEvent('pointermove', { bubbles: true })
    Object.defineProperties(event, { offsetX: { value: x - 14 - 148 }, offsetY: { value: 36 } })
    lane.dispatchEvent(event)
  }
  await act(async () => {
    lane.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    move()
  })
  expect(path().parentElement!.hasAttribute('data-preview')).toBe(true)
  expect([...dom.container.querySelectorAll<HTMLElement>('[data-link-preview]')].map(c => c.dataset.runId)).toEqual(['new', 'child'])
  point.mockClear()
  await act(async () => {
    const button = lane.querySelector('button')!
    button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    button.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
  })
  expect(path().parentElement!.hasAttribute('data-preview')).toBe(false)
  expect(dom.container.querySelector('[data-link-preview]')).toBeNull()
  expect(point).not.toHaveBeenCalled()
  expect(geometry).not.toHaveBeenCalled()
  const scan = vi.spyOn(dom.container.querySelector('[data-focus-timeline-key="a"]')!, 'getElementsByClassName')
  await render({ shift: true })
  await anchored(true)
  expect(clockX()).toBeCloseTo(148 + 5 * timePosition(80, { ...range, start: 12 }))
  expect(scan).not.toHaveBeenCalled()
  await render({ group: true })
  await anchored(true)
  for (const reason of ['overlap', 'wrongRun', 'unknown', 'offscreen', 'unmount'] as const) {
    await render({ [reason]: true })
    await anchored(false)
    await render()
    await anchored(true)
    expect(clockX()).toBeCloseTo(x)
  }
  expect(scan).toHaveBeenCalledWith('recent-focus__working')
  setBottom(60)
  const port = dom.container.querySelector<HTMLElement>('.recent-focus__viewport')!
  await act(async () => { port.scrollTop = 70; port.dispatchEvent(new Event('scroll')) })
  await anchored(false)
  expect([...reads.keys()].sort()).toEqual([original.id, peer.id].sort())
})

function routePoints(line: SVGPathElement) {
  const numbers = line.getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number)
  return numbers.flatMap((x, i) => i % 2 ? [] : [{ x, y: numbers[i + 1]! }])
}

const timelineEndpoint = (key: string, id: string, style?: { left: string; width: string }, marker?: number, cut?: number) =>
  <div className="recent-focus__track" data-focus-timeline-key={key} data-focus-timeline-id={id}>
    <div className="recent-focus__lane"><button key={cut} className="recent-focus__working" style={style} data-working-entered-at={10}
      data-working-through={95} data-run-id={key} data-work-end="state-change" />
      {marker !== undefined && <button className="recent-focus__message" data-direct-message-id="other" data-display-fraction={marker} />}
      {marker === .5 && [.436, .564].map(x => <button key={x} className="recent-focus__message" data-display-fraction={x} />)}
    </div>
  </div>

it.each(['outside', 'inside', 'crossing'])('separates overlapping delayed messages without shifting either event (marker %s)', async position => {
  const crossing = position === 'crossing'
  const { reads } = timelineGeometry(crossing)
  const messages = [20, 25, 30].map((at, i) => ({ at, key: 'event-' + at, messageId: 'message-' + at,
    from: i === 1 ? 'b' : 'a', senderSessionId: i === 1 ? peer.id : original.id,
    recipientSessionId: i === 1 ? original.id : peer.id, arrival: { kind: 'delivered' as const, at: 100 - at } }))
  const edge = { kind: 'communication' as const, sender: 'A', recipient: 'B', sent: 2, received: 1,
    from: 'a', to: 'b', coverage: 'original messages',
    messages: position === 'inside' ? [messages[0]!, { ...messages[0]!, key: 'copy', messageId: 'second' }, ...messages.slice(1)] : messages }
  const scope = { edges: [edge], cards: true, notice: null, setTracks() {} }
  // Both tips of the longest line touch rounded corners.
  const face = { left: '20%', width: '60%' }
  await dom.render(<FocusRelations.Provider value={scope}>
    <div className="recent-focus__viewport">
      <div className="recent-focus__time-scale" />
      <div className="recent-focus__tracks">
        <FocusTimelineConnections range={{ start: 0, end: 100 }} />
        {timelineEndpoint('a', original.id, face)}
        {crossing && <div className="recent-focus__track" data-focus-timeline-id="middle">
          <div className="recent-focus__track-content"><div className="recent-focus__lane">
            <button className="recent-focus__message" data-direct-message-id="middle" data-display-fraction={.5} />
          </div></div>
        </div>}
        {timelineEndpoint('b', peer.id, face, position === 'outside' ? .9 : .5)}
      </div>
    </div>
  </FocusRelations.Provider>)
  const lines = [...dom.container.querySelectorAll<SVGPathElement>('[data-timeline-message-id]')]
  expect(lines.map(line => line.dataset.timelineMessageId)).toEqual(messages.map(message => message.messageId))
  expect([...reads.entries()]).toEqual([[original.id, 2], [peer.id, 2]])
  const markerBox = (id: string) => dom.container.querySelector<HTMLElement>(`[data-direct-message-id="${id}"]`)!.getBoundingClientRect()
  const runs = lines.map((line, i) => {
    const points = routePoints(line), message = messages[i]!
    expect(points[0]!.x).toBeCloseTo(148 + message.at * 5)
    expect(points.at(-1)!.x).toBeCloseTo(148 + message.arrival.at * 5)
    expect(Math.sign(points.at(-1)!.y - points.at(-2)!.y)).toBe(i === 1 ? -1 : 1)
    expect(line.getAttribute('marker-end')).toContain('communication')
    if (position !== 'outside') {
      // Measure the actual painted horizontal section across the whole
      // avatar. Both the line and its 3px underlay must clear the button.
      const marker = markerBox(crossing && i === 1 ? 'middle' : 'other')
      const run = points.find((a, j) => a.x < marker.left && points[j + 1]?.y === a.y && points[j + 1]!.x > marker.right)!
      expect(run.y + 1.5).toBeLessThanOrEqual(marker.top)
      expect(run.y).toBeGreaterThan(marker.top - 4)
    }
    return [points[1]!, points.at(-2)!] as const
  })
  if (position === 'inside') {
    const count = dom.container.querySelector('.recent-focus__connection-count')!
    expect(count.textContent).toBe('2')
    const x = Number(count.getAttribute('transform')!.match(/translate\(([^ ]+)/)![1])
    expect(Math.abs(x - 398)).toBeGreaterThanOrEqual(32 + 10 + 7)
    expect(x).toBeGreaterThan(270)
    expect(x).toBeLessThan(526)
  }
  if (position !== 'outside') return
  // Opposite diagonals can look separated at the shoulders but meet
  // halfway along the dashed stroke. Inspect the shared span itself.
  for (const x of [330, 398, 470]) {
    const heights = runs.map(([a, b]) => a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x)).sort((a, b) => a - b)
    expect(heights[0]).toBeGreaterThan(60)
    expect(heights[2]).toBeLessThan(68)
    expect(heights[1]! - heights[0]!).toBeGreaterThanOrEqual(2)
    expect(heights[2]! - heights[1]!).toBeGreaterThanOrEqual(2)
  }
})

it.each([4, 80])('skips layout for %i out-of-window correspondents and restores newly visible messages on zoom', async count => {
  const { reads } = timelineGeometry()
  const edges = Array.from({ length: count + 1 }, (_, i) => ({
    kind: 'communication' as const, from: 'a', to: 'b' + i, sender: 'A', recipient: 'B' + i, sent: 1, received: 0,
    coverage: 'original messages', messages: [{ at: i === 0 ? 50 : i === 1 ? 75 : 20,
      from: 'a', key: 'event-' + i, messageId: 'message-' + i, senderSessionId: original.id, recipientSessionId: 'b' + i }]
  }))
  const scope = { edges, cards: true, notice: null, setTracks() {} }
  const show = async (end: number) => {
    reads.clear()
    await dom.render(<FocusRelations.Provider value={scope}>
      <div className="recent-focus__viewport">
        <div className="recent-focus__time-scale" />
        <div className="recent-focus__tracks">
          <FocusTimelineConnections range={{ start: 40, end }} />
          {timelineEndpoint('a', original.id)}
          {edges.map(({ to }) => <div key={to}>{timelineEndpoint(to, to)}</div>)}
        </div>
      </div>
    </FocusRelations.Provider>)
    return [...dom.container.querySelectorAll<SVGPathElement>('[data-timeline-message-id]')].map(line => line.dataset.timelineMessageId)
  }
  expect(await show(60)).toEqual(['message-0'])
  expect([...reads.entries()]).toEqual([[original.id, 2], ['b0', 2]])
  expect(await show(80)).toEqual(['message-0', 'message-1'])
  expect([...reads.entries()]).toEqual([['b1', 2]])
})

it('keeps the relationship index when zoom only adds an overview and parked controls', async () => {
  const { reads } = timelineGeometry()
  let resize: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(node: Element) {
      if (node.matches('.recent-focus__time-scale')) resize = () => this.callback([], this as unknown as ResizeObserver)
    }
    disconnect() {}
  })
  const messages = [{ at: 45, from: 'a', key: 'sent', messageId: 'letter', senderSessionId: original.id, recipientSessionId: peer.id }]
  const scope = { edges: [{ kind: 'communication' as const, from: 'a', to: 'b', sender: 'A', recipient: 'B',
    sent: 1, received: 0, coverage: 'original messages', messages }], cards: true, notice: null, setTracks() {} }
  const show = async (count: number, key = 'b') => {
    await dom.render(<FocusRelations.Provider value={scope}>
      <div className="recent-focus__viewport">
        <div className="recent-focus__time-scale" />
        <div className="recent-focus__tracks">
          <FocusTimelineConnections range={{ start: 0, end: 100 + count }} />
          <section className="recent-focus__project">
            <div className="recent-focus__project-tracks">
              {timelineEndpoint('a', original.id)}
              {timelineEndpoint(key, peer.id, undefined, undefined, count)}
              <div className="recent-focus__track" data-focus-timeline-key="other">
                {count > 0 && <svg className="timeline-band" />}
                <div className="recent-focus__lane">
                  {Array.from({ length: count }, (_, i) => <button key={i} className="recent-focus__working" />)}
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </FocusRelations.Provider>)
    return dom.container.querySelector<SVGPathElement>('[data-timeline-message-id="letter"]')
  }
  expect(await show(0)).not.toBeNull()
  const tracks = dom.container.querySelector<HTMLElement>('.recent-focus__tracks')!
  const scan = vi.spyOn(tracks, 'getElementsByClassName')
  reads.clear()
  const oldClip = tracks.querySelectorAll('.recent-focus__working')[1]
  const next = await show(120)
  expect(next).not.toBeNull()
  expect(tracks.querySelectorAll('.recent-focus__working')[1]).not.toBe(oldClip)
  expect(routePoints(next!).at(-1)!.x).toBeCloseTo(148 + 500 * 45 / 220)
  expect(reads.size).toBe(0)
  expect(await show(0)).not.toBeNull()
  expect(scan).not.toHaveBeenCalledWith('recent-focus__track')
  const ruler = dom.container.querySelector<HTMLElement>('.recent-focus__time-scale')!
  vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue(new DOMRect(178, 0, 470, 24))
  await act(async () => {
    resize()
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  })
  expect(routePoints(relationLine('communication')!)[0]!.x).toBeCloseTo(178 + 470 * .45)
  expect(reads.size).toBe(2)
  expect(await show(5, 'replacement')).toBeNull()
  expect(await show(5)).not.toBeNull()
})

it('skips empty journal gaps before layout and seeks into the original sorted messages on zoom', async () => {
  const { reads } = timelineGeometry()
  let timestamps = 0
  const messages = Array.from({ length: 4096 }, (_, i) => ({
    get at() { timestamps++; return i < 4094 ? 20 : 75 },
    from: 'a', key: 'event-' + i, messageId: 'letter-' + i, senderSessionId: original.id, recipientSessionId: peer.id
  }))
  const scope = { edges: [{ kind: 'communication' as const, from: 'a', to: 'b', sender: 'A', recipient: 'B',
    sent: messages.length, received: 0, coverage: 'original messages', messages }], cards: true, notice: null, setTracks() {} }
  const show = async (start: number, end: number, mounted = true) => {
    timestamps = 0
    reads.clear()
    await dom.render(<FocusRelations.Provider value={scope}>
      <div className="recent-focus__viewport">
        <div className="recent-focus__time-scale" />
        <div className="recent-focus__tracks">
          <FocusTimelineConnections range={{ start, end }} />
          {timelineEndpoint('a', original.id)}
          {mounted && timelineEndpoint('b', peer.id)}
        </div>
      </div>
    </FocusRelations.Provider>)
    return dom.container.querySelector<SVGPathElement>('[data-timeline-message-id]')
  }
  expect((await show(65, 80))?.dataset.timelineMessageId).toBe('letter-4094')
  const layer = dom.container.querySelector<SVGSVGElement>('.recent-focus__connections')!
  const port = dom.container.querySelector<HTMLElement>('.recent-focus__viewport')!
  const ruler = dom.container.querySelector<HTMLElement>('.recent-focus__time-scale')!
  const layout = [layer, port, ruler].map(node => vi.spyOn(node, 'getBoundingClientRect'))
  for (const [start, end, mounted] of [[40, 60, true], [80, 90, true], [65, 80, false]] as const) {
    expect(await show(start, end, mounted)).toBeNull()
    expect(reads.size).toBe(0)
    for (const measure of layout) expect(measure).not.toHaveBeenCalled()
    expect(timestamps).toBeLessThan(40)
  }
  // Include every record exactly on either boundary, retaining the first original.
  for (const [start, end] of [[60, 75], [75, 90]] as const) {
    const path = await show(start, end)
    expect(path?.dataset.timelineMessageId).toBe('letter-4094')
    expect(path?.dataset.timelineCount).toBe('2')
    expect(timestamps).toBeLessThan(40)
    for (const measure of layout) expect(measure).toHaveBeenCalledTimes(1)
  }
})

it.each([false, true])('routes across a third lane without reading its clips or moving the arrow in time (up=%s)', async up => {
  const { reads } = timelineGeometry(true)
  const edge = { kind: 'communication' as const, sender: 'Sender', recipient: 'Recipient', sent: 1, received: 0,
    from: up ? 'b' : 'a', to: up ? 'a' : 'b', coverage: 'one event', messages: [{ at: 50, key: 'm', messageId: 'm',
      senderSessionId: up ? peer.id : original.id, recipientSessionId: up ? original.id : peer.id, from: up ? 'b' : 'a' }] }
  const scope = { edges: [edge], cards: true, notice: null, setTracks() {} }
  const range = { start: 0, end: 100 }
  const render = async (start: number, end: number, marker?: number, edgeMarker?: number, caption?: number) => {
    await dom.render(<FocusRelations.Provider value={scope}>
      <div className="recent-focus__viewport">
        <div className="recent-focus__time-scale" />
        <div className="recent-focus__tracks">
          <FocusTimelineConnections range={range} />
          {timelineEndpoint('a', original.id)}
          <div className="recent-focus__track" data-focus-timeline-id="middle">
            <div className="recent-focus__track-content"><div className="recent-focus__lane">
              <button className="recent-focus__working" data-working-entered-at={start} data-working-through={end}>Review</button>
              {caption !== undefined && <span className="recent-focus__shared-caption" style={{ left: caption + '%', width: '10%' }}>Build</span>}
              {marker !== undefined && <button className="recent-focus__message" data-display-fraction={marker} />}
            </div></div>
          </div>
          {timelineEndpoint('b', peer.id, undefined, edgeMarker)}
        </div>
      </div>
    </FocusRelations.Provider>)
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  }
  const indexed = vi.spyOn(CollaborationBoundsIndex.prototype, 'add')
  const points = () => routePoints(relationLine('communication')!)
  const clock = 148 + 500 / 2
  // Aligned endpoints across an empty column need no detour. Moving
  // the middle clip onto that column must restore obstacle avoidance.
  await render(5, 20)
  expect(points().map(p => p.x)).toEqual([clock, clock])
  await render(5, 20, undefined, undefined, 25)
  expect(points().map(p => p.x)).toEqual([clock, clock])
  await render(5, 20, undefined, undefined, 45)
  expect(points().some(p => p.x !== clock)).toBe(true)
  await render(5, 20, undefined, undefined, 25)
  expect(points().map(p => p.x)).toEqual([clock, clock])
  const lowerTip = () => (up ? points()[0] : points().at(-1))!
  const face = lowerTip().y
  await render(5, 20, undefined, .5)
  expect(lowerTip()).toEqual({ x: clock, y: 102 })
  // Repositioning the same avatar uncovers the edge without changing the clock.
  await render(5, 20, undefined, .6)
  expect(lowerTip()).toEqual({ x: clock, y: face })
  await render(37, 83)
  expect(relationLine('communication')?.dataset.timelineAt).toBe('50')
  const curve = points()
  expect([curve[0]!.x, curve.at(-1)!.x]).toEqual([clock, clock])
  expect(Math.sign(curve.at(-1)!.y - curve.at(-2)!.y)).toBe(up ? -1 : 1)
  // The gap to the left is nearer. A marker inside it narrows that gap.
  expect(Math.min(...curve.map(p => p.x))).toBeLessThan(148 + 37 * 5)
  await render(37, 83, .36)
  expect(Math.min(...points().map(p => p.x))).toBeLessThan(148 + 36 * 5 - 10)
  await render(10, 57)
  expect(Math.max(...points().map(p => p.x))).toBeGreaterThan(148 + 57 * 5)
  await render(0, 100)
  const seam = Math.max(...points().map(p => p.x))
  expect(seam).toBeGreaterThan(clock)
  expect(seam - clock).toBeLessThan(30)
  expect(relationLine('communication')!.parentElement!.getAttribute('clip-path')).toContain('url(')
  const svg = dom.container.querySelector<SVGSVGElement>('.recent-focus__connections')!
  const content = dom.container.querySelector<HTMLElement>('.recent-focus__track-content')!
  const hit = svg.querySelector<SVGPathElement>('.focus-creation-hit')!
  Object.defineProperty(svg, 'createSVGPoint', { value: () => new DOMPoint() })
  Object.defineProperty(hit, 'isPointInStroke', { value: (point: DOMPoint) => point.x === seam })
  expect(indexed).not.toHaveBeenCalled()
  const geometry = vi.spyOn(svg, 'getBoundingClientRect')
  await act(async () => {
    content.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
  })
  const moveTo = (y: number) => act(async () => {
    const move = new PointerEvent('pointermove', { bubbles: true })
    Object.defineProperties(move, { offsetX: { value: seam }, offsetY: { value: y - 64 } })
    content.dispatchEvent(move)
  })
  await moveTo(84)
  expect(svg.hasAttribute('data-preview')).toBe(false)
  await moveTo(65)
  expect(indexed).toHaveBeenCalledTimes(1)
  indexed.mockRestore()
  expect(svg.hasAttribute('data-preview')).toBe(true)
  expect([...dom.container.querySelectorAll<HTMLElement>('[data-link-preview]')].map(c => c.dataset.runId)).toEqual(['a', 'b'])
  expect(geometry).not.toHaveBeenCalled()
  expect([...reads.keys()].sort()).toEqual([original.id, peer.id].sort())
})

it.each(['left', 'right'])('separates opposite messages in the %s gap and inspects the stroke under the pointer', async side => {
  const { reads } = timelineGeometry(true)
  const left = side === 'left'
  const messages = [50, 53].map((at, index) => ({ key: 'event-' + at, messageId: 'message-' + at, at, from: index ? 'b' : 'a',
    senderSessionId: index ? peer.id : original.id, recipientSessionId: index ? original.id : peer.id }))
  const edge = { kind: 'communication' as const, sender: 'A', recipient: 'B', sent: 1, received: 1,
    from: 'a', to: 'b', coverage: 'original messages', messages }
  const scope = { edges: [edge], cards: true, notice: null, setTracks() {} }
  await dom.render(<FocusRelations.Provider value={scope}>
    <div className="recent-focus__viewport">
      <div className="recent-focus__time-scale" />
      <div className="recent-focus__tracks">
        <FocusTimelineConnections range={{ start: 0, end: 100 }} />
        {timelineEndpoint('a', original.id)}
        <div className="recent-focus__track" data-focus-timeline-id="middle">
          <div className="recent-focus__lane"><button className="recent-focus__working"
            data-working-entered-at={left ? 40 : 10} data-working-through={left ? 90 : 60} /></div>
        </div>
        {timelineEndpoint('b', peer.id)}
      </div>
    </div>
  </FocusRelations.Provider>)
  const svg = dom.container.querySelector<SVGSVGElement>('.recent-focus__connections')!
  const links = Array.from(svg.querySelectorAll<SVGPathElement>('[data-timeline-message-id]'))
  expect(links.map(line => line.dataset.timelineMessageId)).toEqual(['message-50', 'message-53'])
  const routes = links.map((line, i) => {
    const points = routePoints(line)
    const x = 148 + messages[i]!.at * 5
    expect([points[0]!.x, points.at(-1)!.x]).toEqual([x, x])
    expect(Math.sign(points.at(-1)!.y - points.at(-2)!.y)).toBe(i ? -1 : 1)
    const stem = (left ? Math.min : Math.max)(...points.map(p => p.x))
    if (left) expect(stem).toBeLessThan(148 + 40 * 5)
    else expect(stem).toBeGreaterThan(148 + 60 * 5)
    return { stem, seam: i ? points.at(-2)!.y : points[1]!.y }
  })
  // Keep time order on the verticals. The outer arc starts closer to
  // the clip, so the inner run turns before reaching the outer stem.
  expect(routes[1]!.stem - routes[0]!.stem).toBeGreaterThanOrEqual(10)
  expect((routes[1]!.seam - routes[0]!.seam) * (left ? 1 : -1)).toBeGreaterThanOrEqual(2)
  expect([...reads.entries()]).toEqual([[original.id, 2], [peer.id, 2]])

  // Both transparent 10px strokes cover both horizontal runs here.
  const hoverX = left ? 370 : 430
  const lane = dom.container.querySelector<HTMLElement>('.recent-focus__lane')!
  const geometry = vi.spyOn(svg, 'getBoundingClientRect')
  Object.defineProperty(svg, 'createSVGPoint', { value: () => new DOMPoint() })
  for (const selector of ['.focus-creation-hit', '.focus-creation-underlay']) {
    const radius = selector === '.focus-creation-hit' ? 5 : 1.5
    svg.querySelectorAll(selector).forEach((path, i) => Object.defineProperty(path, 'isPointInStroke', {
      value: (p: DOMPoint) => Math.abs(p.y - routes[i]!.seam) <= radius
    }))
  }
  for (const [index, { seam }] of routes.entries()) {
    await act(async () => {
      lane.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
      const move = new PointerEvent('pointermove', { bubbles: true })
      Object.defineProperties(move, { offsetX: { value: hoverX - 148 }, offsetY: { value: seam - 26 } })
      lane.dispatchEvent(move)
    })
    expect(links.map(line => line.parentElement!.hasAttribute('data-preview'))).toEqual([index === 0, index === 1])
  }
  expect(geometry).not.toHaveBeenCalled()
})

it('links distinct journal messages in both directions without drawing unresolved messages on the rail', async () => {
  timelineGeometry()
  const at = Date.now()
  const working = (session: typeof original) => {
    const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: at, stateEnteredAt: at - 150 * 60_000 }
    return { ...session, status, semanticStatus: status }
  }
  useAppStore.setState({ focusTaskLayout: 'cards', focusTimelineWindow: { hours: 4, anchor: at },
    sessions: [working(original), working(peer), other] })
  const again = message('second-outgoing', original.id, peer.id)
  const near = message('dense-incoming', peer.id, original.id)
  const nearer = message('dense-incoming-two', peer.id, original.id)
  const missing = message('no-original', peer.id, original.id)
  const events = [
    { ...event(1, outgoing), at: at - 120 * 60_000 },
    { ...event(2, outgoing, 'delivery'), at: at - 110 * 60_000 },
    { ...event(3, incoming), at: at - 95 * 60_000 },
    { ...event(4, again), at: at - 70 * 60_000 },
    { ...event(5, near), at: at - 40 * 60_000 },
    { ...event(6, nearer), at: at - 40 * 60_000 + 2000 },
    { ...event(7, missing, 'delivery'), at: at - 20 * 60_000 }
  ]
  const read = readJournal(readPage(events, 7))
  const body = vi.spyOn(api.sessions, 'readMessage')
  await renderFocus()
  const links = () => Array.from(dom.container.querySelectorAll<SVGPathElement>('[data-timeline-relation="communication"]'))
  await vi.waitFor(() => expect(links()).toHaveLength(4))
  const from = JSON.stringify(['local', original.id]), to = JSON.stringify(['local', peer.id])
  expect(links().map(line => [line.dataset.timelineMessageId, line.dataset.timelineAt, line.dataset.timelineFrom, line.dataset.timelineTo])).toEqual([
    [outgoing.messageId, String(events[0]!.at), from, to],
    [incoming.messageId, String(events[2]!.at), to, from],
    [again.messageId, String(events[3]!.at), from, to],
    [near.messageId, String(events[4]!.at), to, from]
  ])
  expect(links()[3]!.dataset.timelineCount).toBe('2')
  for (const line of links()) expect(line.hasAttribute('marker-start')).toBe(false)
  expect(dom.container.querySelector('.recent-focus__connections [data-timeline-relation]:not([data-timeline-at])')).toBeNull()
  expect(read).toHaveBeenCalledTimes(2)
  expect(body).not.toHaveBeenCalled()
})

it('follows only the inspected interval, keeping a question distinct from an exact message or a creation', async () => {
  const { reads } = timelineGeometry()
  const from = JSON.stringify(['local', original.id]), to = JSON.stringify(['local', peer.id])
  const messages = [15, 35, 80].map(at => ({ key: String(at), messageId: String(at), at, from,
    senderSessionId: original.id, recipientSessionId: peer.id }))
  const scope = { edges: [
    { kind: 'communication' as const, sender: 'A', recipient: 'B', sent: 3, received: 0, from, to, coverage: 'loaded', messages },
    { kind: 'creation' as const, from, to, creator: 'A', child: 'B', origin: { at: 20, parentRunId: 'source' } }
  ], cards: true, notice: null, setTracks() {} }
  const current = projectConversationRecords({ agentSessionId: original.id, executionHostId: 'local',
    timeline: { agentSessionId: original.id, revision: 1, items: [{ agentSessionId: original.id, id: 'question',
      kind: 'user_message', authorHuman: true, status: 'complete', source: 'user', createdAt: 25, updatedAt: 25,
      title: 'Question', content: 'Which checks ran?' }] } })[0]!
  const match = { current, matches: new Set([current]), read() {}, origin: { scope: 'original', runtimeId: undefined,
    presentationReference: { hostId: 'local', agentSessionId: original.id } } }
  const range = { start: 0, end: 100 }
  const show = (find = false, query = true) => dom.render(<FocusRelations.Provider value={scope}>
    <FocusTimelineMatchContext.Provider value={find ? match : null}>
      <div className="recent-focus__viewport">
        <div className="recent-focus__time-scale" />
        <div className="recent-focus__tracks">
          <FocusTimelineConnections range={range} />
          <div className="recent-focus__track" data-focus-timeline-key={from} data-focus-timeline-id={original.id}>
            <button className="recent-focus__working" data-working-entered-at={0} data-working-through={50} data-run-id="source" data-work-end="state-change"><span>Clip</span></button>
            <button className="recent-focus__working" data-working-entered-at={50} data-working-through={100} data-run-id="source" data-work-end="current" />
            <button className="recent-focus__message" data-message-at={25} data-message-through={25} data-message-author="human"
              data-message-query={query || undefined} data-message-id={current.id} data-timeline-match={find ? 'current' : undefined}
              data-message-run="source" data-record-count="1" data-record-kind="user-message" />
            <button className="recent-focus__message" data-message-at={25} data-message-through={25} data-message-author="human"
              data-message-query="true" data-message-run="another" data-record-count="1" data-record-kind="user-message" />
            <button className="recent-focus__message" data-message-at={25} data-message-through={25} data-message-author="human"
              data-message-run="source" data-record-count="1" data-record-kind="user-message" />
          </div>
          <div className="recent-focus__track" data-focus-timeline-key={to} data-focus-timeline-id={peer.id}>
            <button className="recent-focus__working" data-working-entered-at={0} data-working-through={100} data-run-id="receiver" data-work-end="current" />
          </div>
        </div>
      </div>
    </FocusTimelineMatchContext.Provider>
  </FocusRelations.Provider>)
  await show()
  const port = dom.container.querySelector<HTMLElement>('.recent-focus__tracks')!
  const [early, late] = port.querySelectorAll<HTMLButtonElement>('[data-run-id="source"]')
  const [prompt, unrelated, noQueryCue] = port.querySelectorAll<HTMLButtonElement>('.recent-focus__message')
  const lines = () => [...port.querySelectorAll<SVGPathElement>('.focus-creation-edge[data-preview] [data-timeline-at]')]
    .map(line => line.dataset.timelineMessageId ?? line.dataset.timelineRelation)
  const hover = (node: Element, pointerType = 'mouse') => act(async () => {
    node.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType }))
  })
  reads.clear()
  await hover(early!.firstElementChild!)
  expect(lines()).toEqual(['15', '35', 'creation'])
  expect(late!.hasAttribute('data-link-preview')).toBe(false)
  await hover(prompt!)
  expect(lines()).toEqual(['15', '35'])
  expect(port.querySelector('.focus-creation-pulse')).toBeNull()
  await hover(unrelated!)
  expect(lines()).toEqual([])
  await hover(noQueryCue!)
  expect(lines()).toEqual([])
  await hover(early!, 'touch')
  expect(lines()).toEqual([])
  await act(async () => { late!.focus() })
  expect(lines()).toEqual(['80'])
  await act(async () => { prompt!.focus() })
  expect(lines()).toEqual(['15', '35'])
  await act(async () => { prompt!.blur() })
  expect(lines()).toEqual([])
  expect(reads.size).toBe(0)
  await show(true)
  expect(lines()).toEqual(['15', '35'])
  await hover(late!)
  expect(lines()).toEqual(['15', '35'])
  await act(async () => { port.dispatchEvent(new PointerEvent('pointerleave')) })
  await show(false)
  expect(lines()).toEqual([])
  await show(true, false)
  expect(lines()).toEqual([])
  expect(port.querySelector('[data-link-preview]')).toBeNull()
})

it('uses a unique original recipient marker at its own timestamp, rejecting an ambiguous or earlier receipt', async () => {
  timelineGeometry()
  const evidence = { at: 50, from: 'a', key: 'journal-event', messageId: 'direct', senderSessionId: original.id, recipientSessionId: peer.id }
  const edge = { kind: 'communication' as const, sender: 'A', recipient: 'B', sent: 1, received: 0,
    from: 'a', to: 'b', coverage: 'one event', messages: [evidence] }
  const scope = { edges: [edge], cards: true, notice: null, setTracks() {} }
  const range = { start: 0, end: 100 }
  const render = async (variant = 'exact') => {
    const when = variant === 'retimed' ? 51 : variant === 'earlier' ? 49 : 50
    const marker = <button className={variant === 'group' ? 'recent-focus__message recent-focus__message--group' : 'recent-focus__message'}
      data-message-at={when} data-message-through={when} data-display-fraction={variant === 'corner' ? .48025 : when / 100}
      data-direct-message-id={variant === 'other' ? 'other' : 'direct'} data-direct-sender={variant === 'sender' ? 'elsewhere' : original.id}
      data-direct-recipient={variant === 'recipient' ? 'elsewhere' : peer.id} data-direct-run="recipient-run" />
    await dom.render(<FocusRelations.Provider value={scope}>
      <div className="recent-focus__viewport">
        <div className="recent-focus__time-scale" />
        <div className="recent-focus__tracks">
          <FocusTimelineConnections range={range} />
          <div className="recent-focus__track" data-focus-timeline-key="a" data-focus-timeline-id={original.id}>
            <button className="recent-focus__working" data-working-entered-at={0} data-working-through={100} data-run-id="origin" data-work-end="current" />
          </div>
          <div className="recent-focus__track" data-focus-timeline-key="b" data-focus-timeline-id={peer.id}>
            {marker}{variant === 'duplicate' && marker}
          </div>
        </div>
      </div>
    </FocusRelations.Provider>)
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  }
  const link = () => relationLine('communication')!
  await render()
  expect(link().dataset.timelineMessageId).toBe('direct')
  const tip = link().getAttribute('d')!.split(' ').slice(-2).map(Number)
  const button = dom.container.querySelector<HTMLElement>('[data-direct-message-id]')!
  const marker = button.getBoundingClientRect()
  expect(tip[0]).toBe(marker.left + marker.width / 2)
  expect(tip[1]).toBeGreaterThanOrEqual(marker.top)
  expect(tip[1]).toBeLessThan(marker.bottom)
  await act(async () => { button.focus() })
  expect(link().parentElement!.hasAttribute('data-preview')).toBe(true)
  expect(button.dataset.linkPreview).toBe('communication')
  expect(dom.container.querySelector<HTMLElement>('[data-run-id="origin"]')!.dataset.linkPreview).toBe('communication')
  const paint = vi.spyOn(button.style, 'setProperty')
  await render('corner')
  expect(link().parentElement!.hasAttribute('data-preview')).toBe(true)
  expect(paint).not.toHaveBeenCalled()
  await act(async () => { button.blur() })
  expect(button.hasAttribute('data-link-preview')).toBe(false)
  expect(button.style.getPropertyValue('--focus-link-color')).toBe('')
  const cornerTip = link().getAttribute('d')!.split(' ').slice(-2).map(Number)
  expect(cornerTip[0]).toBe(tip[0])
  expect(cornerTip[1]).toBeGreaterThan(marker.top + 4.8)
  expect(cornerTip[1]).toBeLessThan(marker.top + 7)
  await render('retimed')
  expect(link().dataset.timelineToAt).toBe('51')
  expect(routePoints(link()).at(-1)!.x).toBeCloseTo(tip[0]! + 5)
  for (const variant of ['other', 'sender', 'recipient', 'earlier', 'duplicate', 'group']) {
    await render(variant)
    expect(link(), variant).toBeNull()
    await render()
    expect(link().dataset.timelineMessageId).toBe('direct')
  }
})

it('resolves close messages on zoom and previews only the focused event of a repeated pair', async () => {
  timelineGeometry()
  const messages = [50, 51].map(at => ({ key: 'event-' + at, messageId: 'message-' + at, at, from: 'a',
    senderSessionId: original.id, recipientSessionId: peer.id }))
  const edge = { kind: 'communication' as const, sender: 'A', recipient: 'B', sent: 2, received: 0,
    from: 'a', to: 'b', coverage: 'original messages', messages }
  const scope = { edges: [edge], cards: true, notice: null, setTracks() {} }
  const show = async (start: number, end: number) => {
    await dom.render(<FocusRelations.Provider value={scope}>
      <div className="recent-focus__viewport">
        <div className="recent-focus__time-scale" />
        <div className="recent-focus__tracks">
          <FocusTimelineConnections range={{ start, end }} />
          {[original, peer].map((session, i) =>
            <div key={session.id} className="recent-focus__track" data-focus-timeline-key={i ? 'b' : 'a'} data-focus-timeline-id={session.id}>
              <button className="recent-focus__working" data-working-entered-at={0} data-working-through={100} data-run-id={session.id} data-work-end="current" />
            </div>)}
        </div>
      </div>
    </FocusRelations.Provider>)
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  }
  await show(0, 100)
  expect(relationLine('communication')!.dataset.timelineCount).toBe('2')
  expect(dom.container.querySelector('.recent-focus__connection-count')?.textContent).toBe('2')
  const queries = vi.spyOn(dom.container.querySelector('[data-focus-timeline-key="a"]')!, 'getElementsByClassName')
  await show(40, 60)
  const links = () => Array.from(dom.container.querySelectorAll<SVGPathElement>('[data-timeline-message-id]'))
  expect(links().map(line => line.dataset.timelineMessageId)).toEqual(['message-50', 'message-51'])
  // At 25px apart two inward turns would share the space between the tips.
  expect(Math.max(...routePoints(links()[0]!).map(p => p.x))).toBeCloseTo(398)
  expect(Math.min(...routePoints(links()[1]!).map(p => p.x))).toBeCloseTo(423)
  expect(queries.mock.calls.filter(([name]) => name === 'recent-focus__working')).toHaveLength(0)
  await show(30, 70)
  expect(queries.mock.calls.filter(([name]) => name === 'recent-focus__working')).toHaveLength(0)
  // Supply only the SVG geometry missing in happy-dom. The real keyboard
  // handler, keyed preview and endpoint highlights all remain connected.
  const second = links()[1]!
  Object.defineProperties(second, {
    getTotalLength: { value: () => 30 },
    getPointAtLength: { value: (offset: number) => new DOMPoint(425, 49 + offset) }
  })
  const group = second.parentElement!
  await act(async () => { group.dispatchEvent(new FocusEvent('focusin', { bubbles: true })) })
  expect(links().map(line => line.parentElement!.hasAttribute('data-preview'))).toEqual([false, true])
  expect(group.querySelector('.focus-creation-pulse')?.getAttribute('d')).toBe(second.getAttribute('d'))
  expect(dom.container.querySelectorAll('[data-link-preview]')).toHaveLength(2)
  await act(async () => { group.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
  expect(dom.container.querySelectorAll('[data-link-preview]')).toHaveLength(0)
  await show(0, 100)
  expect(links()).toHaveLength(1)
  expect(relationLine('communication')!.parentElement!.getAttribute('aria-label')).toContain('2 observed messages')
})

it('refreshes receipt provenance and bundle members when the route and counts stay fixed', async () => {
  timelineGeometry()
  const messages = [50, 51, 51.5].map(at => ({ at, key: String(at), messageId: String(at), from: 'a',
    senderSessionId: original.id, recipientSessionId: peer.id, arrival: { at, kind: 'delivered' as const } }))
  const edge = { kind: 'communication' as const, sender: 'A', recipient: 'B', sent: 3, received: 0,
    from: 'a', to: 'b', coverage: 'original messages', messages }
  const scope = { edges: [edge], cards: true, notice: null, setTracks() {} }
  const range = { start: 0, end: 100 }
  const inspect = async (confirmed: boolean, missing: number) => {
    const inputs = messages.flatMap(({ messageId, senderSessionId, recipientSessionId, at }) =>
      at === missing || confirmed && at === 50 ? [{ messageId, senderSessionId, recipientSessionId,
        recipientRunId: 'b', at: at === missing ? 96 : at }] : [])
    await dom.render(<FocusRelations.Provider value={scope}>
      <div className="recent-focus__viewport">
        <div className="recent-focus__time-scale" />
        <div className="recent-focus__tracks">
          <FocusTimelineConnections range={range} formatEventTime={String} />
          {timelineEndpoint('a', original.id)}
          <div className="recent-focus__track" data-focus-timeline-key="b" data-focus-timeline-id={peer.id} data-direct-inputs={JSON.stringify(inputs)}>
            <button className="recent-focus__working" data-working-entered-at={10} data-working-through={95} data-run-id="b" data-work-end="state-change" />
          </div>
        </div>
      </div>
    </FocusRelations.Provider>)
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
    const line = relationLine('communication')!
    expect(line.dataset.timelineCount).toBe('2')
    Object.defineProperties(line, {
      getTotalLength: { configurable: true, value: () => 30 },
      getPointAtLength: { configurable: true, value: (offset: number) => new DOMPoint(398, 49 + offset) }
    })
    await act(async () => { line.parentElement!.dispatchEvent(new FocusEvent('focusin', { bubbles: true })) })
    const detail = document.querySelector('[role="tooltip"]')?.textContent
    await act(async () => { line.parentElement!.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
    return detail
  }
  expect(await inspect(false, 51.5)).toContain('A · 50 → Delivered 50')
  expect(await inspect(true, 51.5)).toContain('A · 50 → Input 50')
  expect(await inspect(true, 51)).toContain('A · 51.5 → Delivered 51.5')
})

it('keeps the original Runs distinct from receipt and queued facts in a repeated pair', async () => {
  timelineGeometry()
  const at = Date.now()
  const working = (session: typeof original, minutes: number) => {
    const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: at, stateEnteredAt: at - minutes * 60_000 }
    return { ...session, status, semanticStatus: status }
  }
  useAppStore.setState({ focusTaskLayout: 'list', focusTimelineWindow: { hours: 4, anchor: at },
    sessions: [working(original, 120), working(peer, 40), other] })
  const ref = { ...outgoing, senderRunId: original.control.run.runId, recipientRunId: peer.control.run.runId }
  const sent = at - 80 * 60_000, submitted = at - 32 * 60_000
  const queued = { ...ref, messageId: 'queued' }
  const events = [
    { ...event(1, ref), at: sent },
    { ...event(2, queued), at: sent + 1000 },
    { ...event(3, queued, 'delivery'), at: submitted, state: 'queued' },
    { ...event(4, ref, 'a2a-notification-result'), at: submitted, state: 'submitted', notificationId: 'original-notification' },
    { ...event(5, { ...ref, messageId: 'previous', senderRunId: 'old' }), at: at - 20 * 60_000 },
    { ...event(6, { ...ref, messageId: 'replacement', recipientRunId: 'new' }), at: at - 10 * 60_000 }
  ]
  readJournal(readPage(events, 6))
  await renderFocus()
  const lines = () => Array.from(dom.container.querySelectorAll<SVGPathElement>('[data-timeline-relation="communication"]'))
  await vi.waitFor(() => expect(lines()).toHaveLength(1))
  expect(lines()[0]!.dataset).toMatchObject({ timelineAt: String(sent), timelineToAt: String(submitted), timelineMessageId: ref.messageId })
  expect(lines()[0]!.parentElement!.getAttribute('aria-label')).toContain('1 observed message')
})

it.each(['search', 'question'])('keeps the %s match separate from a keyboard preview and a recorded thread', async mode => {
  timelineGeometry()
  const from = JSON.stringify(['local', original.id]), to = JSON.stringify(['local', peer.id])
  const messages = [30, 65].map((at, i) => ({ from, at, key: 'event-' + at, messageId: 'message-' + at,
    senderSessionId: original.id, recipientSessionId: peer.id,
    trace: { id: 'alpha', threadId: 'alpha', subject: { hostId: 'local', agentSessionId: original.id },
      incarnation: 'source', sequence: i + 1, replyTo: null } }))
  const scope = { edges: [{ kind: 'communication' as const, from, to, sender: 'Build', recipient: 'Review',
    sent: 2, received: 0, messages, coverage: 'Loaded message window' }], cards: true, notice: null, setTracks() {} }
  const records = projectConversationRecords({ agentSessionId: peer.id, executionHostId: 'local',
    timeline: { agentSessionId: peer.id, revision: 1, items: [{
      id: 'receipt', agentSessionId: peer.id, authorAgentSessionId: original.id, publicContent: 'confirmed',
      kind: 'user_message', source: 'user', status: 'complete', createdAt: 30, updatedAt: 30,
      title: 'Request', content: 'Inspect the build', inputRef: { kind: 'message', messageId: messages[0]!.messageId,
        agentSessionId: peer.id, expectedRun: { runId: to } }
    }] } })
  const question = projectConversationRecords({ agentSessionId: peer.id, executionHostId: 'local',
    timeline: { agentSessionId: peer.id, revision: 1, items: [{ id: 'request', agentSessionId: peer.id, authorHuman: true,
      publicContent: 'confirmed', kind: 'user_message', source: 'user', status: 'complete', createdAt: 10, updatedAt: 10,
      title: 'Request', content: 'Check the release' }] } })[0]!
  const match = { ...(mode === 'question' && { question }), current: records[0], matches: new Set(records), read() {}, origin: { scope: 'original', runtimeId: undefined,
    presentationReference: { hostId: 'local', agentSessionId: peer.id } } }
  function Rows() {
    useMailSource(from, 'local', original.id, [])
    useMailSource(to, 'local', peer.id, records)
    return <>{timelineEndpoint(from, original.id)}{timelineEndpoint(to, peer.id)}</>
  }
  const exit = vi.fn(), show = vi.fn()
  const found = {
    trail: mode === 'question' ? 'segment' as const : undefined, runtimeId: undefined,
    anchor: undefined, scope: 'original', source: undefined, index: 1, scrollTop: 0, trigger: dom.container,
    hits: [question, ...records].map(record => ({ id: record.id, at: record.recordedAt!, revision: undefined }))
  }
  function Timeline() {
    const [thread, setThread] = useState<FocusThreadEntry>()
    return <section className="recent-focus">
      <FocusTimelineMailProvider now={100}>
        <FocusRelations.Provider value={scope}><FocusTimelineMatchContext.Provider value={{ ...match, setThread }}>
          <div className="recent-focus__viewport">
            <div className="recent-focus__time-scale" />
            <div className="recent-focus__tracks">
              <FocusTimelineConnections range={{ start: 0, end: 100 }} />
              <Rows />
            </div>
          </div>
        </FocusTimelineMatchContext.Provider></FocusRelations.Provider>
      </FocusTimelineMailProvider>
      <FocusTimelineFind found={found} show={show} exit={exit} thread={thread} match={match}
        time={createFocusTimeFormatters('UTC')} describe={() => ({ name: 'Build' })} viewport={{ current: null }} visible />
    </section>
  }
  await dom.render(<Timeline />)
  const inspected = () => dom.container.querySelector<SVGPathElement>('.focus-creation-edge[data-preview] [data-timeline-message-id]')?.dataset.timelineMessageId
  expect(inspected()).toBe('message-30')
  const enter = dom.container.querySelector<HTMLButtonElement>('[aria-label="Follow message thread"]')
  if (mode === 'question') {
    await act(async () => enter!.click())
    const dock = () => dom.container.querySelector<HTMLElement>('[aria-label="Trace thread"]')
    expect(dock()?.textContent).toContain('1 / 2')
    await act(async () => dock()!.querySelector<HTMLButtonElement>('[aria-label="Next message in thread"]')!.click())
    expect(dock()?.textContent).toContain('2 / 2')
    await act(async () => { dock()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(dock()).toBeNull()
    expect(document.activeElement).toBe(enter)
    expect(show).toHaveBeenLastCalledWith(1)
    const press = (key: string) => act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    })
    await press('Home')
    expect(show).toHaveBeenLastCalledWith(0)
    await press('Escape')
    expect(exit).toHaveBeenCalledTimes(1)
    expect(inspected()).toBe('message-30')
  } else expect(enter).toBeNull()
  const second = dom.container.querySelector<SVGPathElement>('[data-timeline-message-id="message-65"]')!
  Object.defineProperties(second, {
    getTotalLength: { value: () => 28 },
    getPointAtLength: { value: (x: number) => new DOMPoint(473, 58 + x) }
  })
  const target = second.parentElement!
  await act(async () => { target.focus() })
  expect(inspected()).toBe('message-65')
  await act(async () => { target.blur() })
  expect(inspected()).toBe('message-30')
  await act(async () => {
    target.focus()
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(target.getAttribute('aria-pressed')).toBe('true')
  expect(inspected()).toBe('message-65')
})

it('traces original thread members through a reversed bundle, a different thread, split, hidden tracks and Escape', async () => {
  timelineGeometry()
  const make = (key: string, at: number, thread: string, from: string, sequence: number) => ({
    from, at, key, messageId: key, senderSessionId: from === 'a' ? original.id : peer.id,
    recipientSessionId: from === 'a' ? peer.id : original.id,
    trace: { id: thread, threadId: thread, subject: { hostId: 'local', agentSessionId: original.id },
      incarnation: 'source', sequence, replyTo: null }
  })
  const messages = [make('first', 50, 'alpha', 'a', 1), make('separate', 50.5, 'beta', 'b', 2), make('answer', 51, 'alpha', 'b', 3)]
  const receipts = [messages[2]!, messages[0]!]
  const scope = { edges: [{ kind: 'communication' as const, from: 'a', to: 'b', sender: 'Build', recipient: 'Review',
    sent: 1, received: 2, messages, coverage: 'Loaded message window' }], cards: true, notice: null, setTracks() {} }
  const frame = vi.fn()
  const show = async (start: number, end: number, hidden = false, late = false) => {
    await dom.render(<FocusRelations.Provider value={scope}>
      <section className="recent-focus"><div className="recent-focus__viewport">
        <div className="recent-focus__time-scale" />
        <div className="recent-focus__tracks">
          <FocusTimelineConnections range={{ start, end }} onFrame={frame} />
          {[original, peer].map((s, i) => {
            const receipt = receipts[i]!
            return <div key={s.id} hidden={hidden && (late || i === 1)}
              data-direct-inputs={late && i === 0 ? JSON.stringify([{ messageId: 'separate', senderSessionId: peer.id,
                recipientSessionId: original.id, recipientRunId: original.id, at: 85 }]) : undefined}
              className="recent-focus__track" data-focus-timeline-key={i ? 'b' : 'a'} data-focus-timeline-id={s.id}>
              <button className="recent-focus__working" data-working-entered-at={0} data-working-through={100} data-run-id={s.id} data-work-end="current" />
              {receipt.at >= start && receipt.at <= end && <button className="recent-focus__message" data-message-at={receipt.at}
                data-message-through={receipt.at} data-display-fraction={(receipt.at - start) / (end - start)}
                data-direct-message-id={receipt.messageId} data-direct-sender={receipt.senderSessionId}
                data-direct-recipient={receipt.recipientSessionId} data-direct-run={s.id} />}
            </div>
          })}
        </div>
      </div></section>
    </FocusRelations.Provider>)
  }
  const key = async (target: Element, key: string) => act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
  const panel = () => dom.container.querySelector<HTMLElement>('[aria-label="Trace thread"]')!
  const pinned = () => dom.container.querySelector<SVGPathElement>('[aria-pressed="true"] [data-timeline-message-id]')
  const expectBundle = (ids: string[]) => {
    expect(relationLine('communication')?.dataset.timelineCount).toBe('3')
    expect(dom.container.querySelectorAll('.recent-focus__working[data-link-preview]')).toHaveLength(2)
    expect([...dom.container.querySelectorAll<HTMLElement>('[data-direct-message-id][data-link-preview]')]
      .map(node => node.dataset.directMessageId)).toEqual(ids)
  }
  const body = vi.spyOn(api.sessions, 'readMessage')
  await show(0, 100)
  expect(relationLine('communication')?.dataset.timelineCount).toBe('3')
  await key(relationLine('communication')!.parentElement!, 'Enter')
  expectBundle(['first'])
  expect(panel().textContent).toContain('1 / 2')
  expect(panel().ownerDocument.activeElement).toBe(panel())
  await key(panel(), 'ArrowRight')
  expect(panel().textContent).toContain('2 / 2')
  expect(pinned()?.dataset).toMatchObject({ timelineMessageId: 'answer', timelineFrom: 'b', timelineTo: 'a' })
  expectBundle(['answer'])
  expect(pinned()!.hasAttribute('marker-start')).toBe(false)
  const anchor = pinned()!.parentElement!
  const path = pinned()!
  Object.defineProperties(path, {
    getTotalLength: { value: () => 28 },
    getPointAtLength: { value: (x: number) => new DOMPoint(400, 58 + x) }
  })
  await key(panel(), 'Escape')
  expect(dom.container.ownerDocument.activeElement).toBe(anchor)
  expect(relationLine('communication')!.dataset.timelineMessageId).toBe('first')
  expectBundle(['answer', 'first'])
  await key(anchor, 'Enter')
  await key(panel(), 'ArrowRight')
  await show(49, 53)
  expect(pinned()?.dataset.timelineMessageId).toBe('answer')
  expect(pinned()?.hasAttribute('data-timeline-count')).toBe(false)
  await show(49, 53, true)
  expect(pinned()).toBeNull()
  expect(panel().textContent).toContain('Endpoints not in view')
  await show(0, 100)
  expect(pinned()?.dataset.timelineMessageId).toBe('answer')
  const threads = panel().querySelector('select')!
  await act(async () => { threads.selectedIndex = 1; threads.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(pinned()?.dataset.timelineMessageId).toBe('separate')
  expectBundle([])
  expect(panel().textContent).toContain('1 / 1')
  await show(61, 100, false, true)
  expect(pinned()).toBeNull()
  const zoom = panel().querySelector<HTMLButtonElement>('[aria-label="Zoom to message"]')!
  await act(async () => zoom.click())
  expect(frame).toHaveBeenCalledWith(50.5, 85)
  frame.mockClear()
  await show(61, 100, true, true)
  await act(async () => zoom.click())
  expect(frame).toHaveBeenCalledWith(50.5, 85)
  await key(panel(), 'Escape')
  expect(panel()).toBeNull()
  expect(body).not.toHaveBeenCalled()
})

it('reads each loaded direct input in the trace and fetches only the explicitly opened original', async () => {
  timelineGeometry()
  const at = Date.now(), start = at - 60 * 60_000
  const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: at, stateEnteredAt: start - 60_000 }
  const first = { ...outgoing, messageId: 'Fg24QwfXd001', senderRunId: original.control.run.runId, recipientRunId: peer.control.run.runId }
  const second = { ...first, messageId: 'Fg24QwfXd002' }
  const reply = { ...incoming, messageId: 'Fg24QwfXd003', replyTo: first.messageId,
    senderRunId: peer.control.run.runId, recipientRunId: original.control.run.runId }
  const input = (messageId: string, createdAt: number, content: string): AgentTimelineItem => ({
    id: 'prompt:' + messageId, agentSessionId: peer.id, authorAgentSessionId: original.id, publicContent: 'confirmed',
    kind: 'user_message', source: 'user', status: 'complete', createdAt, updatedAt: createdAt, title: 'Request', content,
    inputRef: { kind: 'message', messageId, agentSessionId: peer.id, expectedRun: peer.control.run }
  })
  const items = [input(first.messageId, start + 500, 'Check **signing** with [this log](https://example.invalid)'),
    input(second.messageId, start + 1_201_000, 'Check the installed version')]
  useAppStore.setState({ focusTaskLayout: 'list', focusTimelineWindow: { hours: 4, anchor: at },
    sessions: [original, peer].map(session => ({ ...session, status, semanticStatus: status })),
    timelines: { [peer.id]: { agentSessionId: peer.id, sourceHostId: peer.hostId, revision: 1, items } } })
  const answer = { ...event(3, reply), at: start + 2_400_000 }
  const journal = readJournal(readPage([{ ...event(1, first), at: start }, { ...event(2, second), at: start + 1_200_000 }, answer], 3))
  const body = vi.spyOn(api.sessions, 'readMessage')
  await renderFocus()
  await vi.waitFor(() => expect(relationLine('communication')?.dataset.timelineToAt).toBe(String(items[0]!.createdAt)))
  const reads = journal.mock.calls.length
  const secondInput = dom.container.querySelector<HTMLElement>(`[data-direct-message-id="${second.messageId}"]`)!
  const selectedLines = () => [...dom.container.querySelectorAll<SVGPathElement>('.focus-creation-edge[data-preview] [data-timeline-message-id]')]
    .map(line => line.dataset.timelineMessageId)
  await act(async () => { secondInput.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })) })
  expect(selectedLines()).toEqual([second.messageId])
  expect(secondInput.dataset.linkPreview).toBe('communication')
  expect(dom.container.querySelectorAll('.recent-focus__working[data-link-preview]')).toHaveLength(2)
  expect(dom.container.querySelector('[aria-label="Trace thread"]')).toBeNull()
  await act(async () => { relationLine('communication')!.parentElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  await act(async () => { secondInput.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })) })
  expect(selectedLines()).toEqual([first.messageId])
  expect(secondInput.hasAttribute('data-link-preview')).toBe(false)
  const panel = dom.container.querySelector<HTMLElement>('[aria-label="Trace thread"]')!
  const excerpt = () => panel.querySelector('.focus-trace__excerpt')
  expect(excerpt()?.textContent).toBe('Check signing with this log')
  expect(excerpt()?.querySelector('strong')?.textContent).toBe('signing')
  expect(excerpt()?.querySelector('a, img')).toBeNull()
  await dom.press('ArrowRight', {}, panel)
  expect(excerpt()?.textContent).toBe('Check the installed version')
  const receipt = panel.querySelector('.focus-trace__time time')
  expect(receipt?.parentElement?.textContent).toContain('Input')
  expect(receipt?.getAttribute('datetime')).toBe(new Date(items[1]!.createdAt).toISOString())
  expect(panel.querySelector('.focus-trace__time')?.getAttribute('title')).toContain('Sent ')
  await dom.click('[aria-label="Zoom in Focus timeline"]')
  expect(excerpt()?.textContent).toBe('Check the installed version')
  await dom.press('ArrowRight', {}, panel)
  expect(panel.textContent).toContain('3 / 3')
  expect(panel.textContent).toContain('No excerpt available')
  expect(excerpt()).toBeNull()
  expect(panel.textContent).toContain('In reply to #1')
  expect(journal).toHaveBeenCalledTimes(reads)
  expect(body).not.toHaveBeenCalled()

  journal.mockResolvedValueOnce({ ...readPage([answer], 3), messageId: reply.messageId })
  body.mockResolvedValueOnce({ hostId: original.hostId, message: {
    inputOrigin: null, sequence: 3, delivery: { state: 'delivered', at: answer.at },
    envelope: { ...reply, schema: 'agentmux.a2a.v1', operationId: 'review', correlationId: first.messageId,
      workspaceId: null, sender: { kind: 'agent-session', agentSessionId: peer.id },
      recipient: { kind: 'agent-session', agentSessionId: original.id }, createdAt: answer.at, body: 'Verified the running build' }
  } })
  await dom.click('[aria-label="Trace thread"] [aria-label="Read original message"]')
  expect(body).toHaveBeenCalledExactlyOnceWith({ hostId: original.hostId, agentSessionId: original.id }, reply.messageId)
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Verified the running build')
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close original message"]')!.click())
  expect(excerpt()?.textContent).toBe('Verified the running build')
  await dom.press('ArrowLeft', {}, panel)
  expect(excerpt()?.textContent).toBe('Check the installed version')
  expect(body).toHaveBeenCalledTimes(1)
  expect(dom.draft(original.id)).toBe('Original draft')
})

it('frames a delayed input on the first jump from an empty project without keeping a visible recipient row', async () => {
  timelineGeometry()
  const at = Date.now(), sent = at - 90 * 60_000, received = at - 30 * 60_000
  const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: at, stateEnteredAt: at - 2 * 3_600_000 }
  const ref = { ...outgoing, messageId: 'Fg24QwfXd001', recipientRunId: peer.control.run.runId }
  useAppStore.setState({ focusTaskLayout: 'list', focusTimelineWindow: { hours: 4, anchor: at },
    sessions: [original, peer].map(session => ({ ...session, status, semanticStatus: status })),
    timelines: { [peer.id]: { agentSessionId: peer.id, revision: 1, items: [{
      id: 'prompt:' + ref.messageId, agentSessionId: peer.id, authorAgentSessionId: original.id, publicContent: 'confirmed',
      kind: 'user_message', source: 'user', status: 'complete', createdAt: received, updatedAt: received, title: 'Request', content: 'Review',
      inputRef: { kind: 'message', messageId: ref.messageId, agentSessionId: peer.id, expectedRun: peer.control.run }
    }] } } })
  const read = readJournal(readPage([{ ...event(1, ref), at: sent }], 1))
  await renderFocus()
  await vi.waitFor(() => expect(relationLine('communication')?.dataset.timelineToAt).toBe(String(received)))
  const axis = dom.container.querySelector<HTMLElement>('.recent-focus')!
  await act(async () => { relationLine('communication')!.parentElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  const click = (name: string) => act(async () => axis.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!.click())
  await click('Previous focus window')
  expect(axis.querySelector('.recent-focus__track')).toBeNull()
  await click('Zoom to message')
  expect(Number(axis.dataset.windowStart)).toBeLessThanOrEqual(sent)
  expect(Number(axis.dataset.windowEnd)).toBeGreaterThanOrEqual(received)
  expect(relationLine('communication')?.dataset.timelineToAt).toBe(String(received))
  // The recipient leaves demand in the empty project and rejoins on return.
  expect(read.mock.calls.map(([subject]) => subject.agentSessionId)).toEqual([original.id, peer.id, peer.id])
})

it('returns to an archived recipient after both ends leave the viewport without subscribing to the retired Session', async () => {
  const { setBottom } = timelineGeometry(true)
  const current = agentContextForSession(original, undefined, undefined, workspace, null)
  const creation = focusAgentCreations(focusCreationDirectory([]), [current])
  const keys = [original, peer].map(s => JSON.stringify([s.hostId, s.id]))
  const frame = vi.fn()
  const ref = { ...outgoing, messageId: 'Fg24QwfXd001' }
  const read = readJournal(readPage([{ ...event(1, ref), at: 40 }], 1))
  const body = vi.spyOn(api.sessions, 'readMessage')
  let expose!: (visible: boolean) => void
  function Tracks() {
    const report = useContext(FocusTrackDemand)!
    expose = visible => report(new Map(visible ? [original, peer].map((s, i) => [keys[i]!, {
      hostId: s.hostId, id: s.id, name: s.label, historical: i === 1
    }]) : []))
    return <section className="recent-focus"><div className="recent-focus__viewport">
      <div className="recent-focus__time-scale" />
      <div className="recent-focus__tracks">
        <FocusTimelineConnections range={{ start: 0, end: 100 }} onFrame={frame} />
        {[original, peer].map((s, i) => <div key={s.id} className="recent-focus__track"
          data-focus-timeline-key={keys[i]} data-focus-timeline-id={s.id}
          data-direct-inputs={i ? JSON.stringify([{ messageId: ref.messageId, senderSessionId: original.id,
            recipientSessionId: peer.id, recipientRunId: peer.id, at: 67 }]) : undefined}>
          <button className="recent-focus__working" data-working-entered-at={0} data-working-through={100} data-run-id={s.id} data-work-end="current" />
        </div>)}
      </div>
    </div></section>
  }
  await dom.render(<FocusRelationScope creation={creation} timeline cards={false} runtimeByHost={new Map()} contexts={[current]}>
    <Tracks />
  </FocusRelationScope>)
  await act(async () => expose(true))
  await vi.waitFor(() => expect(relationLine('communication')?.dataset.timelineToAt).toBe('67'))
  await act(async () => { relationLine('communication')!.parentElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  setBottom(65)
  await act(async () => expose(false))
  expect(relationLine('communication')).toBeNull()
  await dom.click('[aria-label="Zoom to message"]')
  expect(frame).toHaveBeenCalledWith(40, 67)
  expect(dom.container.querySelector('.recent-focus__viewport')!.scrollTop).toBeGreaterThan(0)
  expect(read.mock.calls.map(([subject]) => subject.agentSessionId)).toEqual([original.id])
  expect(body).not.toHaveBeenCalled()
})

it('shows the other two visible participants without selecting either, reads each once and keeps card scope private', async () => {
  const { reads } = timelineGeometry(true)
  const rows = new Set<Element>()
  let notifyRows!: IntersectionObserverCallback
  vi.stubGlobal('IntersectionObserver', class extends IntersectionObserver {
    constructor(private readonly handler: IntersectionObserverCallback, options?: IntersectionObserverInit) { super(handler, options) }
    override observe(node: Element) {
      if (node.matches('.recent-focus__track-content')) {
        rows.add(node)
        notifyRows = this.handler
      }
    }
    override unobserve(node: Element) { rows.delete(node) }
  })
  try {
    const middle = { ...composerSession('middle'), label: 'Builder' }
    const far = { ...composerSession('far'), label: 'Below fold' }
    const at = Date.now(), sent = at - 15 * 60_000
    const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: at, stateEnteredAt: at - 60 * 60_000 }
    useAppStore.setState({ sessions: [original, middle, peer, far].map(s => ({ ...s, status, semanticStatus: status })),
      focusTaskLayout: 'cards', focusTimelineWindow: { hours: 4, anchor: at } })
    vi.mocked(api.sessions.historySources).mockResolvedValue({ warnings: [], sources: [{
      hostId: peer.hostId, agentSessionId: peer.id, state: 'active', history: {
        providerId: peer.providerId, executorId: peer.executorId, workspacePath: peer.workspacePath, createdAt: sent - 120_000,
        creation: { createOperationId: 'create-review', initialPrompt: 'confirmed',
          derivation: { kind: 'custom', operationId: 'derive-review', agentSessionId: middle.id, owner: { kind: 'local' }, run: middle.control.run } }
      }
    }, {
      hostId: far.hostId, agentSessionId: far.id, state: 'active', history: {
        providerId: far.providerId, executorId: far.executorId, workspacePath: far.workspacePath, createdAt: sent - 90_000,
        creation: { createOperationId: 'create-far', initialPrompt: 'confirmed',
          derivation: { kind: 'custom', operationId: 'derive-far', agentSessionId: middle.id, owner: { kind: 'local' }, run: middle.control.run } }
      }
    }] })
    const ref = message('b-to-c', middle.id, peer.id)
    let release!: () => void
    const delay = new Promise<void>(resolve => { release = resolve })
    const journal = vi.spyOn(api.sessions, 'messageEvents').mockImplementation(async ({ agentSessionId }) => {
      if (agentSessionId === original.id) await delay
      return { ...readPage([middle.id, peer.id].includes(agentSessionId) ? [{ ...event(1, ref), at: sent }] : [], 1),
        participantSessionId: agentSessionId }
    })
    const body = vi.spyOn(api.sessions, 'readMessage')
    await renderFocus()
    const expose = async (include: boolean) => act(async () => {
      notifyRows([...rows].map(target => ({
        target, intersectionRect: new DOMRect(0, 0, 660, 38),
        isIntersecting: include && target.parentElement?.dataset.focusTimelineId !== far.id
      } as IntersectionObserverEntry)), {} as IntersectionObserver)
    })
    expect(rows.size).toBe(4)
    await expose(true)
    await act(async () => release())
    await vi.waitFor(() => expect(relationLine('communication')?.dataset.timelineMessageId).toBe(ref.messageId))
    const check = () => {
      const from = JSON.stringify(['local', middle.id]), to = JSON.stringify(['local', peer.id])
      expect(relationLine('communication')!.dataset).toMatchObject({ timelineFrom: from, timelineTo: to })
      expect(relationLine('derivation')!.dataset).toMatchObject({ timelineFrom: from, timelineTo: to })
      expect(dom.container.querySelectorAll('[data-timeline-message-id]')).toHaveLength(1)
      expect(relationLine('communication')!.dataset.timelineCount).toBeUndefined()
      expect(dom.container.querySelector('.focus-creation-connections .focus-creation-edge')).toBeNull()
    }
    check()
    await expose(true)
    reads.clear()
    await dom.click('[aria-label="Zoom in Focus timeline"]')
    check()
    expect(reads.has(far.id)).toBe(false)
    expect(reads.size).toBe(0)
    expect(journal.mock.calls.map(([s]) => s.agentSessionId).sort()).toEqual([original.id, middle.id, peer.id].sort())
    expect(body).not.toHaveBeenCalled()
    await expose(false)
    await vi.waitFor(() => expect(relationLine('communication')).toBeNull())
    await act(async () => notify('local', middle.id, peer.id, 2))
    expect(journal).toHaveBeenCalledTimes(3)
  } finally { vi.unstubAllGlobals() }
})
