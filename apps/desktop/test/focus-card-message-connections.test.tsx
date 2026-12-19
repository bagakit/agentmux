// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentMuxMessageEvent, AgentMuxMessageEventReference } from '@agentmux/core'
import { createWorkspaceLayout } from '@agentmux/layout'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { FocusRelations } from '../src/renderer/src/components/FocusCardRelations'
import { FocusTimelineConnections } from '../src/renderer/src/components/FocusTimelineConnections'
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

it.each(['cards', 'list'] as const)('links the same participant on %s and the timeline without replay or scrub reads', async layout => {
  const watched = new Map<string, number>()
  const rect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const key = this.dataset.focusTimelineKey
    if (!key) return rect.call(this)
    watched.set(key, (watched.get(key) ?? 0) + 1)
    return new DOMRect(0, this.dataset.focusTimelineId === original.id ? 26 : 64, 700, 38)
  })
  const from = JSON.stringify(['local', original.id]), to = JSON.stringify(['local', peer.id])
  useAppStore.setState({ focusTaskLayout: layout })
  vi.mocked(api.sessions.historySources).mockResolvedValue({ warnings: [], sources: [{
    hostId: peer.hostId, agentSessionId: peer.id, state: 'active', history: {
      providerId: peer.providerId, executorId: peer.executorId, workspacePath: peer.workspacePath, createdAt: peer.createdAt,
      creation: { createOperationId: 'create-peer', initialPrompt: 'confirmed',
        derivation: { kind: 'custom', operationId: 'derive-peer', agentSessionId: original.id, owner: { kind: 'local' }, run: original.control.run } }
    }
  }] })
  const read = vi.spyOn(api.sessions, 'messageEvents').mockResolvedValue(readPage([event(1, outgoing), event(2, incoming)], 2))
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
  expect([...watched.keys()].sort()).toEqual([from, to].sort())
  watched.clear()
  const layer = dom.container.querySelector<SVGSVGElement>('.recent-focus__connections')!
  const geometry = vi.spyOn(layer, 'getBoundingClientRect')
  const lane = dom.container.querySelector('.recent-focus__lane')!
  await act(async () => {
    lane.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    for (let i = 0; i < 100; ++i) lane.dispatchEvent(new PointerEvent('pointermove', { clientX: 220 + i, bubbles: true }))
    dom.container.querySelector('.recent-focus__viewport')!.dispatchEvent(new Event('scroll'))
  })
  expect(geometry).not.toHaveBeenCalled()
  expect(watched.size).toBe(0)
  // A project can disappear in a second commit with no change of range.
  // Keep the next animation frame pending while the structure changes.
  const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
  try {
    await dom.click('.recent-focus__project-heading')
    await vi.waitFor(() => expect(line('communication')).toBeNull())
    await dom.click('.recent-focus__project-heading')
    await vi.waitFor(() => expect(line('communication')).not.toBeNull())
  } finally { frame.mockRestore() }
  expect(read.mock.calls).toEqual([[{ hostId: 'local', agentSessionId: original.id }, { latest: true, limit: 50 }]])
})

// happy-dom supplies no layout. The product still owns the work observations,
// selected relationship graph, grouped messages and the shared arrow renderer.
function timelineGeometry(crossing = false) {
  const rect = HTMLElement.prototype.getBoundingClientRect
  const reads = new Map<string, number>()
  let bottom = 160
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('.recent-focus__time-scale')) return new DOMRect(148, 0, 500, 24)
    if (this.matches('.recent-focus__viewport')) return new DOMRect(0, 0, 660, bottom)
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
  const read = vi.spyOn(api.sessions, 'messageEvents').mockResolvedValue(readPage([recorded, receipt], 2))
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
  const read = vi.spyOn(api.sessions, 'messageEvents').mockResolvedValue(readPage([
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
    expect([...reads.entries()]).toEqual([[original.id, 2], [peer.id, 2]])
  }
  expect(read).toHaveBeenCalledTimes(1)
})

it('uses half-open work intervals and the current endpoint, reverting to the rail on uncertainty', async () => {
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
    expect(path().hasAttribute('data-timeline-at')).toBe(visible)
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
    expect(clockX()).toBe(2)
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

const timelineEndpoint = (key: string, id: string) =>
  <div className="recent-focus__track" data-focus-timeline-key={key} data-focus-timeline-id={id}>
    <div className="recent-focus__lane"><button className="recent-focus__working" data-working-entered-at={10}
      data-working-through={95} data-run-id={key} data-work-end="state-change" /></div>
  </div>

it.each([false, true])('routes across a third lane without reading its clips or moving the arrow in time (up=%s)', async up => {
  const { reads } = timelineGeometry(true)
  const edge = { kind: 'communication' as const, sender: 'Sender', recipient: 'Recipient', sent: 1, received: 0,
    from: up ? 'b' : 'a', to: up ? 'a' : 'b', coverage: 'one event', messages: [{ at: 50, key: 'm', messageId: 'm',
      senderSessionId: up ? peer.id : original.id, recipientSessionId: up ? original.id : peer.id, from: up ? 'b' : 'a' }] }
  const scope = { edges: [edge], cards: true, notice: null, setTracks() {} }
  const range = { start: 0, end: 100 }
  const render = async (start: number, end: number, marker?: number) => {
    await dom.render(<FocusRelations.Provider value={scope}>
      <div className="recent-focus__viewport">
        <div className="recent-focus__time-scale" />
        <div className="recent-focus__tracks">
          <FocusTimelineConnections range={range} />
          {timelineEndpoint('a', original.id)}
          <div className="recent-focus__track" data-focus-timeline-id="middle">
            <div className="recent-focus__track-content"><div className="recent-focus__lane">
              <button className="recent-focus__working" data-working-entered-at={start} data-working-through={end}>Review</button>
              {marker !== undefined && <button className="recent-focus__message" data-display-fraction={marker} />}
            </div></div>
          </div>
          {timelineEndpoint('b', peer.id)}
        </div>
      </div>
    </FocusRelations.Provider>)
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  }
  const points = () => routePoints(relationLine('communication')!)
  const clock = 148 + 500 / 2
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
  expect(Math.max(...points().map(p => p.x))).toBeGreaterThan(648)
  const seam = Math.max(...points().map(p => p.x))
  expect(seam).toBeLessThan(656)
  const svg = dom.container.querySelector<SVGSVGElement>('.recent-focus__connections')!
  const content = dom.container.querySelector<HTMLElement>('.recent-focus__track-content')!
  const hit = svg.querySelector<SVGPathElement>('.focus-creation-hit')!
  Object.defineProperty(svg, 'createSVGPoint', { value: () => new DOMPoint() })
  Object.defineProperty(hit, 'isPointInStroke', { value: (point: DOMPoint) => point.x === seam && point.y === 84 })
  const geometry = vi.spyOn(svg, 'getBoundingClientRect')
  await act(async () => {
    content.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    const move = new PointerEvent('pointermove', { bubbles: true })
    Object.defineProperties(move, { offsetX: { value: seam }, offsetY: { value: 84 } })
    content.dispatchEvent(move)
  })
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

it('links distinct journal messages in both directions while keeping only the unresolved balance on the rail', async () => {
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
  const read = vi.spyOn(api.sessions, 'messageEvents').mockResolvedValue(readPage(events, 7))
  const body = vi.spyOn(api.sessions, 'readMessage')
  await renderFocus()
  const links = () => Array.from(dom.container.querySelectorAll<SVGPathElement>('[data-timeline-relation="communication"]'))
  await vi.waitFor(() => expect(links()).toHaveLength(5))
  const from = JSON.stringify(['local', original.id]), to = JSON.stringify(['local', peer.id])
  expect(links().map(line => [line.dataset.timelineMessageId, line.dataset.timelineAt, line.dataset.timelineFrom, line.dataset.timelineTo])).toEqual([
    [outgoing.messageId, String(events[0]!.at), from, to],
    [incoming.messageId, String(events[2]!.at), to, from],
    [again.messageId, String(events[3]!.at), from, to],
    [near.messageId, String(events[4]!.at), to, from],
    [undefined, undefined, to, from]
  ])
  expect(links()[3]!.dataset.timelineCount).toBe('2')
  for (const line of links()) expect(line.hasAttribute('marker-start')).toBe(false)
  const remainder = links().at(-1)!.parentElement!
  expect(remainder.getAttribute('aria-label')).toContain('1 observed message')
  expect(remainder.getAttribute('aria-label')).toContain('Additional messages')
  expect(read).toHaveBeenCalledTimes(1)
  expect(body).not.toHaveBeenCalled()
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
  const marker = dom.container.querySelector<HTMLElement>('[data-direct-message-id]')!.getBoundingClientRect()
  expect(tip[0]).toBe(marker.left + marker.width / 2)
  expect(tip[1]).toBeGreaterThanOrEqual(marker.top)
  expect(tip[1]).toBeLessThan(marker.bottom)
  await render('corner')
  const cornerTip = link().getAttribute('d')!.split(' ').slice(-2).map(Number)
  expect(cornerTip[0]).toBe(tip[0])
  expect(cornerTip[1]).toBeGreaterThan(marker.top + 4.8)
  expect(cornerTip[1]).toBeLessThan(marker.top + 7)
  await render('retimed')
  expect(link().dataset.timelineToAt).toBe('51')
  expect(routePoints(link()).at(-1)!.x).toBeCloseTo(tip[0]! + 5)
  for (const variant of ['other', 'sender', 'recipient', 'earlier', 'duplicate', 'group']) {
    await render(variant)
    expect(link().dataset.timelineAt, variant).toBeUndefined()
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
  vi.spyOn(api.sessions, 'messageEvents').mockResolvedValue(readPage(events, 6))
  await renderFocus()
  const lines = () => Array.from(dom.container.querySelectorAll<SVGPathElement>('[data-timeline-relation="communication"]'))
  await vi.waitFor(() => expect(lines()).toHaveLength(2))
  expect(lines()[0]!.dataset).toMatchObject({ timelineAt: String(sent), timelineToAt: String(submitted), timelineMessageId: ref.messageId })
  expect(lines()[1]!.parentElement!.getAttribute('aria-label')).toContain('3 observed messages')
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
  const scope = { edges: [{ kind: 'communication' as const, from: 'a', to: 'b', sender: 'Build', recipient: 'Review',
    sent: 1, received: 2, messages, coverage: 'Loaded message window' }], cards: true, notice: null, setTracks() {} }
  const frame = vi.fn()
  const show = async (start: number, end: number, hidden = false, late = false) => {
    await dom.render(<FocusRelations.Provider value={scope}>
      <section className="recent-focus"><div className="recent-focus__viewport">
        <div className="recent-focus__time-scale" />
        <div className="recent-focus__tracks">
          <FocusTimelineConnections range={{ start, end }} onFrame={frame} />
          {[original, peer].map((s, i) => <div key={s.id} hidden={hidden && (late || i === 1)}
            data-direct-inputs={late && i === 0 ? JSON.stringify([{ messageId: 'separate', senderSessionId: peer.id,
              recipientSessionId: original.id, recipientRunId: original.id, at: 85 }]) : undefined}
            className="recent-focus__track" data-focus-timeline-key={i ? 'b' : 'a'} data-focus-timeline-id={s.id}>
            <button className="recent-focus__working" data-working-entered-at={0} data-working-through={100} data-run-id={s.id} data-work-end="current" />
          </div>)}
        </div>
      </div></section>
    </FocusRelations.Provider>)
  }
  const key = async (target: Element, key: string) => act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
  const panel = () => dom.container.querySelector<HTMLElement>('[aria-label="Trace thread"]')!
  const pinned = () => dom.container.querySelector<SVGPathElement>('[aria-pressed="true"] [data-timeline-message-id]')
  const body = vi.spyOn(api.sessions, 'readMessage')
  await show(0, 100)
  expect(relationLine('communication')?.dataset.timelineCount).toBe('3')
  await key(relationLine('communication')!.parentElement!, 'Enter')
  expect(panel().textContent).toContain('1 / 2')
  expect(panel().ownerDocument.activeElement).toBe(panel())
  await key(panel(), 'ArrowRight')
  expect(panel().textContent).toContain('2 / 2')
  expect(pinned()?.dataset).toMatchObject({ timelineMessageId: 'answer', timelineFrom: 'b', timelineTo: 'a' })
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
  const read = vi.spyOn(api.sessions, 'messageEvents').mockResolvedValue(readPage([{ ...event(1, ref), at: sent }], 1))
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
  expect(read).toHaveBeenCalledTimes(1)
})
