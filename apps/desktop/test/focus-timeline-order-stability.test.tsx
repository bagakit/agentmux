import { focusContextIdentityKey } from '../src/renderer/src/lib/focus-context-identity'
import { fixtureIso as _hygiene_fixtureIso, fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentMuxClient, AgentMuxFileAgentSessionStore, type AgentMuxStoredAgentSession } from '@agentmux/core'
import * as Conversation from '@agentmux/client-ui/conversation-records'
import * as conversationView from '@agentmux/client-ui/use-conversation-view'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { recordList, recordTotal, scanRecords, scrollRecords } from './helpers/focus-conversation-list'
import { RecentFocusTimeline } from '../src/renderer/src/components/RecentFocusTimeline'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { EMPTY_AGENT_FOCUS, type AgentFocusHistoryEntry } from '../src/renderer/src/lib/agent-focus'
import type { FocusContext } from '../src/renderer/src/lib/focus-context'
import type { FocusProjectLane } from '../src/renderer/src/lib/focus-project-lanes'
import { createFocusTimelineOrder, extendFocusTimelineOrder, focusTimelineOrderCandidates } from '../src/renderer/src/lib/focus-history-timeline'

const NOW = Date.parse(_hygiene_fixtureIso(23889600000, "second")), HOUR = 3_600_000
const baseline = useAppStore.getState(), roots: Root[] = [], nodes: HTMLElement[] = [], cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  for (const node of nodes.splice(0)) node.remove()
  for (const cleanup of cleanups.splice(0)) await cleanup()
  useAppStore.setState(baseline, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
  document.getElementById('agentmux-window-overlay-host')?.remove()
})
const key = (project: string, id?: string) => id === undefined ? JSON.stringify(['private', project]) : JSON.stringify([JSON.stringify(['private', project]), 'private', id])
function entry(id: string, hours: number, project = 'alpha', name = id): AgentFocusHistoryEntry {
  return { sessionId: id, focusedAt: NOW - hours * HOUR, identity: { name, kind: 'agent', providerId: 'claude', hostId: 'private', workspacePath: _hygiene_fixturePath("private/history"), project: { id: project, name: project === 'alpha' ? 'Alpha' : 'Beta' } } }
}
const visits = () => [entry('a', 7.5, 'alpha', 'Zeta'), entry('d', 5.5, 'beta', 'Solo'), entry('b', 3.5, 'alpha', 'Alpha'), entry('d', 1.5, 'beta', 'Solo'), entry('a', .8, 'alpha', 'Zeta'), entry('c', .4, 'alpha', 'Alpha')]
function context(id: string, name: string, activityAt: number | null): FocusContext {
  return { id, name, lastActivityAt: activityAt, detail: 'Existing task observation', recap: null, detailIsRecap: false, state: 'running', stateLabel: 'Idle', processState: 'running', bucket: 'idle', kind: 'agent', providerId: 'claude', hostId: 'private', topicId: null, workspaceId: id === 'd' ? 'beta' : 'alpha', workspaceName: id === 'd' ? 'Beta' : 'Alpha', workspacePath: _hygiene_fixturePath("private/history"), liveAgent: true, actionable: false, runId: `observed-${id}`, workingEnteredAt: null, workspace: undefined }
}
function lanes(contexts: readonly FocusContext[]): FocusProjectLane[] {
  return ['alpha', 'beta'].map(id => ({ id, workspaceId: id, projectId: id, hostId: 'private',  projectWorkspaceId: id, name: id === 'alpha' ? 'Alpha' : 'Beta', path: _hygiene_fixturePath("private/history"), labels: [id === 'alpha' ? 'Alpha' : 'Beta'], topicId: null, recovery: null, summary: null, activeAgentRefs: ([]).map(id => ({ hostId: 'private', id })), contextRefs: (contexts.filter(c => c.workspaceId === id).map(c => c.id)).map(id => ({ hostId: 'private', id })) }))
}

/** Real private FileStore/Provider Reader; only the existing desktop transport is isolated.
 * Display Contexts are typed fixture observations, not proof of real healthy Runs. */
async function fixture(initialEntries = visits(), initialContexts: readonly FocusContext[] = []) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.spyOn(Date, 'now').mockReturnValue(NOW)
  const directory = await mkdtemp(join(tmpdir(), 'focus-order-')), transcript = join(directory, 'native.jsonl')
  await writeFile(transcript, Array.from({ length: 130 }, (_, i) => JSON.stringify({ sessionId: 'native-order', uuid: `record-${i}`, type: 'user', message: { role: 'user', content: `Original native task ${i}` }, timestamp: new Date(NOW - HOUR).toISOString() })).join('\n') + '\n')
  const store = new AgentMuxFileAgentSessionStore(join(directory, 'sessions.json'))
  const session: AgentMuxStoredAgentSession = { kind: 'agent', agentSessionId: 'archive-order', providerId: 'claude', executorId: 'private', hostId: 'local', workspacePath: directory, run: { runId: 'never-started' }, retiredRuns: [], hookBindingId: 'private', hookToken: 'private', createdAt: 1, updatedAt: 1, nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'native-order', transcriptPath: transcript } }
  await store.compareAndSwap(null, session)
  await store.applyTimelineMutation({ type: 'append', agentSessionId: session.agentSessionId, item: { id: 'captured', agentSessionId: session.agentSessionId, kind: 'user_message', source: 'user', status: 'complete', createdAt: NOW - HOUR, updatedAt: NOW - HOUR, title: 'Input', content: 'Original captured task' } })
  const reservation = { kind: 'stop' as const, reservationId: 'retire', ownerId: 'private', ownerPid: process.pid, agentSessionId: session.agentSessionId, expectedRun: session.run, operationId: 'retire', expiresAt: NOW + 60_000, stopOperation: { daemonInstance: 'no-runtime', operationKey: 'not-a-stop', runId: session.run.runId } }
  await store.reserveLifecycle(reservation); await store.commitLifecycle(reservation, null)
  const client = new AgentMuxClient({ store }), pending = new Set<Promise<unknown>>()
  const read = <T,>(promise: Promise<T>) => { pending.add(promise); void promise.then(() => pending.delete(promise), () => pending.delete(promise)); return promise }
  const closes: Array<() => unknown | Promise<unknown>> = []
  cleanups.push(async () => {
    try {
      for (const close of closes.reverse()) await close()
      await Promise.allSettled([...pending]); expect(pending.size).toBe(0)
    } finally {
      await client.dispose(); await rm(directory, { recursive: true, force: true })
    }
  })
  const control = vi.spyOn(client, 'connect').mockRejectedValue(new Error('No Runtime permitted'))
  // The original Core owns local records. Desktop addresses that same source through its Host route.
  const hostId = 'private'
  const catalog = vi.spyOn(api.sessions, 'historySources').mockImplementation(async () => ({
    sources: (await read(client.sessionHistorySources())).map(source => ({ ...source, hostId })), warnings: []
  }))
  vi.spyOn(api.conversation, 'readAgentConversation')
  vi.spyOn(api.conversation, 'readConversationChanges')
  vi.spyOn(api.conversation, 'observeConversation')
  const page = () => vi.mocked(api.conversation.readAgentConversation).mock.calls
  const projector = vi.spyOn(Conversation, 'describeConversationWindow')
  const oldPage = vi.spyOn(api.sessions, 'historyPage'), timeline = vi.spyOn(api.sessions, 'timeline')
  useAppStore.setState({ config: null, sessions: [], timelines: {}, tabs: {}, layouts: {}, focusTimelineRuler: { mode: 'daily', timeZone: 'UTC', intervalMinutes: 120, phaseMinutes: 1380 }, agentFocus: EMPTY_AGENT_FOCUS, agentComposerDrafts: { original: 'Keep my draft' } })
  const node = document.createElement('div'); document.body.append(node); nodes.push(node)
  const root = createRoot(node); roots.push(root)
  const onSelect = vi.fn()
  const render = async (entries: readonly AgentFocusHistoryEntry[], contexts: readonly FocusContext[] = []) => act(async () => root.render(createElement(RecentFocusTimeline, { entries, contexts, lanes: lanes(contexts), currentSessionId: null, onSelect })))
  await render(initialEntries, initialContexts)
  const scale = node.querySelector<HTMLElement>('.recent-focus__time-scale')!; expect(scale).not.toBeNull()
  vi.spyOn(scale, 'getBoundingClientRect').mockReturnValue(new DOMRect(112, 28, 400, 18))
  const projectOrder = () => [...node.querySelectorAll<HTMLElement>('[data-timeline-project]')].filter(p => !p.hidden).map(p => p.dataset.timelineProject)
  const trackOrder = (project = 'alpha') => [...node.querySelectorAll<HTMLElement>(`[data-timeline-project='${key(project)}'] [data-focus-timeline-id]`)].map(p => p.dataset.focusTimelineId)
  const bounds = () => {
    const timeline = node.querySelector<HTMLElement>('[aria-label="Recent Focus"]')!
    return { start: Number(timeline.dataset.windowStart), end: Number(timeline.dataset.windowEnd) }
  }
  const wheel = async (deltaX: number, shift = false) => {
    const before = bounds()
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: shift ? 0 : deltaX, deltaY: shift ? deltaX : 0, deltaMode: 0 })
    for (const modifier of ['shiftKey', 'ctrlKey', 'metaKey']) Object.defineProperty(event, modifier, { value: modifier === 'shiftKey' && shift })
    await act(async () => scale.dispatchEvent(event))
    expect(event.defaultPrevented).toBe(true)
    const after = bounds()
    expect(Math.sign(after.start - before.start)).toBe(Math.sign(deltaX))
    expect(after.end - after.start).toBe(before.end - before.start)
  }
  const click = async (label: string) => act(async () => { const button = node.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!; expect(button).not.toBeNull(); button.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, cancelable: true })); button.click() })
  const wait = async (check: () => void) => {
    for (let i = 0; i < 150; i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
      try { check(); return } catch (error) { if (i === 149) throw error }
    }
  }
  const counts = () => ({
    catalog: catalog.mock.calls.length, pages: page().length,
    changes: vi.mocked(api.conversation.readConversationChanges).mock.calls.length,
    projections: projector.mock.calls.length, watches: vi.mocked(api.conversation.observeConversation).mock.calls.length
  })
  const reader = () => document.querySelector('[role="dialog"][aria-label="Message"]')
  const sourceKey = focusContextIdentityKey(hostId, session.agentSessionId)
  const showSources = async () => {
    await click('View conversation records')
    await wait(() => {
      const select = reader()!.querySelector<HTMLSelectElement>('[aria-label="Conversation records Context"]')!
      expect([...select.options].find(option => option.value === sourceKey)?.textContent).toContain('Archived')
    })
  }
  const choose = async () => {
    await act(async () => { await desktopConversationReadBridge({ root: directory, client }, closes, () => [{ hostId, client }]) })
    await showSources()
    await act(async () => {
      const select = reader()!.querySelector<HTMLSelectElement>('[aria-label="Conversation records Context"]')!
      select.value = sourceKey
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }
  const inputs = () => [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Available conversation records"] [data-input-message-id]')]
  const unchanged = () => {
    expect(onSelect).not.toHaveBeenCalled(); expect(control).not.toHaveBeenCalled()
    expect(oldPage).not.toHaveBeenCalled(); expect(timeline).not.toHaveBeenCalled()
    expect(useAppStore.getState().agentComposerDrafts).toEqual({ original: 'Keep my draft' })
    expect(useAppStore.getState().agentFocus).toEqual(EMPTY_AGENT_FOCUS)
  }
  return { node, root, render, projectOrder, trackOrder, bounds, wheel, click, wait, counts, showSources, choose, inputs, page, unchanged }
}

it('seeds activity from actual Context task facts, never historical visits, and keeps unknown projects name/key ordered', () => {
  const entries = [entry('a', 0, 'alpha', 'Zeta'), entry('d', 20, 'beta', 'Solo')]
  const contexts = [context('a', 'Zeta', NOW - 20_000), context('d', 'Solo', NOW - 100)]
  const candidates = focusTimelineOrderCandidates(contexts, lanes(contexts), entries)
  expect(candidates.map(p => [p.key, p.activityAt])).toEqual([[key('alpha'), NOW - 20_000], [key('beta'), NOW - 100]])
  expect([...createFocusTimelineOrder(candidates).projects.keys()]).toEqual([key('beta'), key('alpha')])
  const unknownActivity = focusTimelineOrderCandidates([], [], entries)
  expect(unknownActivity.map(p => p.activityAt)).toEqual([null, null])
  expect([...createFocusTimelineOrder(unknownActivity).projects.keys()]).toEqual([key('alpha'), key('beta')])
})
it('extends only new keys, keeps old name/activity ranks and bounds ranks by current retained candidates', () => {
  const contexts = [context('a', 'Zeta', NOW - 20_000), context('d', 'Solo', NOW - 100)]
  const original = createFocusTimelineOrder(focusTimelineOrderCandidates(contexts, lanes(contexts), visits()))
  const changed = [context('a', 'AAA renamed', NOW), context('d', 'ZZZ renamed', null)]
  const candidates = focusTimelineOrderCandidates(changed, lanes(changed), visits())
  const sortFields = vi.fn()
  const same = extendFocusTimelineOrder(original, candidates.map(project => ({ ...project,
    get activityAt() { sortFields(); return project.activityAt } })))
  expect(same).toBe(original); expect([...same.projects.keys()]).toEqual([key('beta'), key('alpha')])
  expect(sortFields, 'retained ranks do not read sort fields').not.toHaveBeenCalled()
  const replacement = [...visits().filter(visit => visit.sessionId !== 'b'), entry('replacement', .5)]
  const replaced = extendFocusTimelineOrder(same, focusTimelineOrderCandidates(changed, lanes(changed), replacement))
  expect(replaced.tracks.has(key('alpha', 'b'))).toBe(false)
  expect(replaced.tracks.get(key('alpha', 'c'))).toBe(original.tracks.get(key('alpha', 'c')))
  expect([...replaced.tracks.keys()].at(-1)).toBe(key('alpha', 'replacement'))
  const added = extendFocusTimelineOrder(same, focusTimelineOrderCandidates(changed, lanes(changed), [...visits(), entry('new', .1, 'gamma', 'A newly observed')]))
  expect([...added.projects.keys()]).toEqual([key('beta'), key('alpha'), key('gamma')])
  const removed = extendFocusTimelineOrder(added, focusTimelineOrderCandidates([], [], [entry('new', .1, 'gamma', 'A newly observed')]))
  expect([...removed.projects.keys()]).toEqual([key('gamma')]); expect([...removed.tracks.keys()]).toEqual([key('gamma', 'new')])
})
it('keeps the same nonempty project population ordered while real horizontal pan changes its first visible segment', async () => {
  const h = await fixture(), before = h.projectOrder(); expect(before).toEqual([key('alpha'), key('beta')])
  const counts = h.counts(); await h.wheel(-100)
  expect(h.projectOrder()).toEqual(before); expect(h.counts()).toEqual(counts); h.unchanged()
})
it('name-orders three actual Agent tracks and preserves two distinct same-name IDs through pan', async () => {
  const h = await fixture(), before = h.trackOrder(); expect(before).toEqual(['b', 'c', 'a'])
  await h.wheel(-100); expect(h.trackOrder()).toEqual(before); h.unchanged()
})
it('keeps established ranks during new activity/name observations and appends new tracks until a genuine re-entry', async () => {
  const originalContexts = [context('a', 'Zeta', NOW - 20_000), context('b', 'Alpha', null), context('c', 'Alpha', null), context('d', 'Solo', NOW - 100)]
  const h = await fixture(visits(), originalContexts)
  expect(h.projectOrder()).toEqual([key('beta'), key('alpha')]); expect(h.trackOrder()).toEqual(['b', 'c', 'a'])
  const changed = [context('a', 'AAA renamed', NOW), context('b', 'ZZZ renamed', null), context('c', 'Alpha', null), context('d', 'Solo', null), context('new', 'A new context', NOW)]
  await h.render(visits(), changed)
  expect(h.projectOrder()).toEqual([key('beta'), key('alpha')]); expect(h.trackOrder()).toEqual(['b', 'c', 'a', 'new'])
  await act(async () => h.root.unmount()); roots.splice(roots.indexOf(h.root), 1)
  const next = await fixture(visits(), changed)
  expect(next.projectOrder()).toEqual([key('alpha'), key('beta')]); expect(next.trackOrder()).toEqual(['new', 'a', 'c', 'b']); next.unchanged()
})
it('restores a temporarily invisible historical project to its original rank without empty rows', async () => {
  const h = await fixture(), original = h.projectOrder(); expect(original).toEqual([key('alpha'), key('beta')])
  await h.click('Next focus window'); expect(h.projectOrder()).toEqual([])
  await h.click('Previous focus window'); expect(h.projectOrder()).toEqual(original); h.unchanged()
})
it('does not acquire a timeline track merely by discovering retained metadata', async () => {
  const h = await fixture([]); await h.showSources()
  expect(h.projectOrder()).toEqual([]); expect(h.inputs()).toEqual([])
  expect(h.counts()).toEqual({ catalog: 1, pages: 0, changes: 0, projections: 0, watches: 0 }); h.unchanged()
})
it('keeps an archived conversation, body Range and scrolling across two hundred pan/zoom updates', async () => {
  const original = conversationView.useConversationView
  let inspect: ReturnType<typeof original>['inspect'] | undefined
  vi.spyOn(conversationView, 'useConversationView').mockImplementation((...args) => {
    const view = original(...args)
    if (args[2] && args[1]?.hostId === 'private' && args[1].agentSessionId === 'archive-order') inspect = view.inspect
    return view
  })
  const h = await fixture([...visits(), entry('archive-order', 1.2, 'alpha', 'Archived input')])
  await h.choose()
  // Finish the accepted view's observation catch-up before measuring any viewport work.
  const settled = () => h.wait(() => {
    const frame = inspect?.()
    expect(frame).toMatchObject({ loading: false, inFlight: false, dirty: false, error: null, observationError: null,
      snapshot: { hostId: 'private', sourceHostId: 'local', agentSessionId: 'archive-order' },
      watch: { binding: false, bound: true, closed: false } })
    expect(frame!.watch.windowId).toBe(frame!.snapshot!.window.id)
  })
  await settled()
  if (inspect!().snapshot!.window.navigation.older) {
    const earlier = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"][aria-label="Message"] button')]
      .find(button => button.textContent === 'Read earlier records')
    expect(earlier?.disabled).toBe(false)
    await act(async () => earlier!.click())
  }
  await h.wait(() => expect(recordTotal()).toBe(131))
  await settled()
  const readRecords = () => scanRecords(({ dataset }) => ({
    id: dataset.inputMessageId, source: dataset.recordSource, rawId: dataset.recordRawId
  }))
  const beforeScan = h.counts(), records = await readRecords()
  expect(h.counts()).toEqual(beforeScan)
  expect(new Set(records.map(item => item.id).filter(Boolean)).size).toBe(131)
  expect(records.filter(item => item.source === 'native').map(item => item.rawId)).toEqual(Array.from({ length: 130 }, (_, i) => `record-${i}`))
  expect(records.filter(item => item.source === 'captured').map(item => item.rawId)).toEqual(['captured'])
  expect(h.page().map(([request]) => [request.hostId, request.agentSessionId, request.limit, Boolean(request.cursor)])).toEqual([
    ['private', 'archive-order', 100, false], ['private', 'archive-order', 100, true]
  ])
  const last = await scrollRecords(records.findIndex(item => item.rawId === 'record-129'))
  expect(last.dataset.recordRawId).toBe('record-129')
  await act(async () => last.click())
  await settled()
  const body = document.querySelector<HTMLElement>('[data-input-preview-id]')!; expect(body.textContent).toContain('Original native task 129')
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT); let text: Node | null
  while ((text = walker.nextNode()) && !text.textContent?.includes('Original native task')) {}
  expect(text).not.toBeNull(); const range = document.createRange(); range.selectNodeContents(text!)
  const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
  const selected = selection.toString(); expect(selected.length).toBeGreaterThan(0)
  const viewport = h.node.querySelector<HTMLElement>('.recent-focus__viewport')!; viewport.scrollTop = 17; viewport.scrollLeft = 9
  const counts = h.counts(), ids = h.inputs().map(i => i.dataset.inputMessageId), before = h.projectOrder()
  const list = recordList(), listTop = list.scrollTop
  expect(listTop).toBeGreaterThan(0)
  expect(counts).toMatchObject({ catalog: 1, pages: 2 })
  expect(counts.projections).toBeGreaterThan(0); expect(counts.watches).toBeGreaterThan(0)
  const size = h.node.querySelector<HTMLSelectElement>('[aria-label="Focus window size"]')!
  for (let i = 0; i < 100; i++) {
    await h.wheel(i % 2 ? -10 : 10, i % 3 === 0)
    if (i % 10 === 9) await h.click('Return to current focus window')
    else {
      const previous = size.value
      await h.click(i % 2 === Math.floor(i / 10) % 2 ? 'Zoom out Focus timeline' : 'Zoom in Focus timeline')
      expect(size.value).not.toBe(previous)
      const { start, end } = h.bounds()
      expect(end - start).toBe(Number(size.value) * HOUR)
    }
    expect(h.counts()).toEqual(counts)
  }
  await act(async () => useAppStore.setState({ timelines: { unrelated: { agentSessionId: 'unrelated', revision: 1, items: [{ id: 'bytes', agentSessionId: 'unrelated', kind: 'tool_call', source: 'native-hook', status: 'complete', createdAt: NOW, updatedAt: NOW, title: 'Unrelated output' }] } } }))
  await settled()
  expect(h.projectOrder()).toEqual(before); expect(h.counts()).toEqual(counts); expect(h.inputs().map(i => i.dataset.inputMessageId)).toEqual(ids)
  expect(document.querySelector('[data-input-preview-id]')).toBe(body)
  expect(selection.getRangeAt(0)).toBe(range); expect(selection.toString()).toBe(selected)
  expect([viewport.scrollTop, viewport.scrollLeft]).toEqual([17, 9])
  expect(recordList()).toBe(list); expect(list.scrollTop).toBe(listTop)
  expect(await readRecords()).toEqual(records)
  expect(h.counts()).toEqual(counts); h.unchanged()
})
