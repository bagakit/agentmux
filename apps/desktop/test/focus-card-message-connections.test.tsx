// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentMuxMessageEvent, AgentMuxMessageEventReference } from '@agentmux/core'
import { createWorkspaceLayout } from '@agentmux/layout'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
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
  await dom.click('.recent-focus__project-heading')
  await vi.waitFor(() => expect(line('communication')).toBeNull())
  await dom.click('.recent-focus__project-heading')
  await vi.waitFor(() => expect(line('communication')).not.toBeNull())
  expect(read.mock.calls).toEqual([[{ hostId: 'local', agentSessionId: original.id }, { latest: true, limit: 50 }]])
})
