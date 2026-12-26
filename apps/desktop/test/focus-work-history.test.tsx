import { fixtureData as _hygiene_fixtureData, fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, createElement, useLayoutEffect, useMemo } from 'react'
import relativeFixture_acceptedPublicInputs from './fixtures/focus-work-history-public-inputs.json'
const acceptedPublicInputs = _hygiene_fixtureData(relativeFixture_acceptedPublicInputs)
import { expect, it, vi } from 'vitest'
import * as WorkHistory from '@agentmux/core/timeline'
import * as conversationView from '@agentmux/client-ui/use-conversation-view'
import { CONVERSATION_MAX_WINDOW_RECORDS, type ConversationObservation } from '@agentmux/core/conversation'
import { recordButtons, recordTotal, scrollRecords } from './helpers/focus-conversation-list'
import { waitForConversation } from './helpers/wait-for-conversation'
import { loadAgentSessions, type AgentTimelineItem } from '@agentmux/core'
import { fixture, NOW, HOUR, BODY } from './fixtures/focus-history-public'
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { useSessionUserMessages } from '../src/renderer/src/lib/session-user-messages'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { deriveFocusProjectLanes } from '../src/renderer/src/lib/focus-project-lanes'
import { removeSessionProjection } from '../src/renderer/src/lib/session-state'
import { RecentFocusTimeline } from '../src/renderer/src/components/RecentFocusTimeline'
import type { SessionSnapshot } from '../src/shared/contracts'

// These are controlled typed observations persisted/read by the actual public
// FileStore/Client bridge. They qualify the UI consumer; T001 independently owns
// accepted native/ACP producer proof, and must pass before final T002 release.
const SID = 'archived-0', RUN = 'not-controlled-archived-0'
function observed(id: string, at: number, state: 'working' | 'done', previous?: string, runId = RUN): AgentTimelineItem {
  return { id, agentSessionId: SID, kind: 'lifecycle', status: 'complete', source: 'acp', title: 'Controlled typed observation', createdAt: at, updatedAt: at,
    activityState: { run: { runId }, state, stateEnteredAt: at, ...(previous ? { previousObservationId: previous } : {}) } }
}
function rounds() {
  return [observed('work-one', NOW - 2 * HOUR, 'working'), observed('done-one', NOW - 1.5 * HOUR, 'done', 'work-one'),
    observed('work-two', NOW - HOUR, 'working', 'done-one'), observed('done-two', NOW - 0.5 * HOUR, 'done', 'work-two')]
}
const NATIVE_BODY = 'Native same Context original'
type Harness = Awaited<ReturnType<typeof fixture>>
async function openReader(h: Harness) {
  const port = await h.openConversationRead()
  const original = conversationView.useConversationView
  let inspect: ReturnType<typeof original>['inspect'] | undefined
  vi.spyOn(conversationView, 'useConversationView').mockImplementation((...args) => {
    const view = original(...args)
    if (args[2] && args[3]?.beforeCommit) inspect = view.inspect
    return view
  })
  const settled = (agentSessionId = SID) => waitForConversation(() => {
    const view = inspect?.()
    expect(view).toMatchObject({ loading: false, inFlight: false, dirty: false, observationError: null,
      snapshot: { hostId: h.reference.hostId, sourceHostId: 'local', agentSessionId },
      watch: { binding: false, bound: true, closed: false } })
    expect(view!.watch.windowId).toBe(view!.snapshot!.window.id)
  })
  return { port, page: vi.mocked(api.conversation.readAgentConversation), changes: vi.mocked(api.conversation.readConversationChanges),
    settled, frame: () => inspect!().snapshot! }
}

// Use the accepted record's identity across the list, grouped markers and original preview.
function originalInput(rawId: 'captured' | 'native-kept') {
  const rows = recordButtons().filter(node => node.dataset.recordRawId === rawId)
  expect(rows).toHaveLength(1)
  const row = rows[0]!, id = row.dataset.conversationRecordId!, ref = JSON.parse(row.dataset.conversationItemRef!)
  const native = rawId === 'native-kept'
  expect(id).toBeTruthy()
  expect(row.dataset.recordSource).toBe(native ? 'native' : 'captured')
  expect(ref).toMatchObject({ hostId: 'local', agentSessionId: SID, source: native
    ? { kind: 'native', providerId: 'claude', nativeSessionId: 'native-' + SID, recordId: rawId }
    : { kind: 'captured', recordId: rawId } })
  const marker = () => {
    const matches = [...document.querySelectorAll<HTMLElement>('[data-message-ids]')].flatMap(node => {
      const ids: string[] = JSON.parse(node.dataset.messageIds!)
      return ids.flatMap((value, index) => value === id ? [{ session: node.closest<HTMLElement>('[data-focus-timeline-id]')!.dataset.focusTimelineId,
        rawId: JSON.parse(node.dataset.messageRawIds!)[index], ref: JSON.parse(node.dataset.conversationItemRefs!)[index] }] : [])
    })
    expect(matches).toEqual([{ session: SID, rawId, ref }])
  }
  return { row, id, marker }
}

async function pinOriginal(rawId: 'captured' | 'native-kept') {
  const { row, id, marker } = originalInput(rawId)
  await act(async () => row.click())
  const body = document.querySelector<HTMLElement>('[data-input-preview-id]')!
  const content = rawId === 'captured' ? BODY : NATIVE_BODY
  expect(body.dataset.recordPreviewId).toBe(id)
  expect(body.textContent).toContain(content)
  const message = body.querySelector<HTMLElement>('.log-turn__body')!
  const range = document.createRange()
  range.selectNodeContents(message)
  const selection = window.getSelection()!
  selection.removeAllRanges(); selection.addRange(range)
  expect(selection.toString()).toBe(content)
  return (visible = true) => {
    expect(document.querySelector('.recent-focus__message-body')).toBe(body)
    expect(body.dataset.recordPreviewId).toBe(id)
    expect(body.textContent).toContain(content)
    expect(selection.rangeCount).toBe(1)
    expect(selection.getRangeAt(0)).toBe(range)
    expect(body.querySelector('.log-turn__body')).toBe(message)
    expect(selection.toString()).toBe(content)
    if (visible) marker()
    else expect([...document.querySelectorAll<HTMLElement>('[data-message-id]')].filter(node => node.dataset.messageId === id)).toHaveLength(1)
  }
}

async function mounted(items = rounds(), native = false, older = 0) {
  const preceding = Array.from({ length: older }, (_, index) => ({ id: 'older-' + index, body: 'Earlier input ' + index, at: NOW - 3 * HOUR + index }))
  const h = await fixture(native ? [...preceding, { id: 'native-kept', body: NATIVE_BODY, at: NOW - HOUR }] : [], 1,
    { native, retire: false, sourceHostId: 'local' })
  const reader = await openReader(h)
  for (const item of items) await h.store.applyTimelineMutation({ type: 'append', agentSessionId: SID, item })
  const raw = await api.sessions.timeline(h.reference)
  expect(raw.items.filter(item => item.activityState)).toEqual(items)
  const stored = (await loadAgentSessions(h.store))[0]!
  const snapshot = { id: stored.agentSessionId, kind: 'agent', providerId: stored.providerId, executorId: stored.executorId,
    hostId: h.reference.hostId, workspacePath: stored.workspacePath, label: 'Original work history', createdAt: 1, updatedAt: NOW,
    processState: 'running', latestOutputBytes: 0, status: { state: 'done', source: 'acp', observedAt: NOW - HOUR / 2 },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'respond', providerResume: true, replyCorrelation: 'none' },
    semanticStatus: { state: 'done', source: 'acp', observedAt: NOW - HOUR / 2, stateEnteredAt: NOW - HOUR / 2 },
    control: { kind: 'agent', hostId: h.reference.hostId, agentSessionId: SID, run: stored.run } } as SessionSnapshot
  useAppStore.setState(state => ({ sessions: [snapshot], config: { ...state.config!, workspaces: [
    { id: 'observed-alpha', name: 'Observed Alpha', hostId: 'private-host', path: stored.workspacePath, kind: 'folder' },
    { id: 'observed-beta', name: 'Observed Beta', hostId: 'private-host', path: _hygiene_fixturePath("different-observed-project"), kind: 'folder' }
  ] }, timelines: { ...state.timelines, [SID]: raw }, agentComposerDrafts: { ...state.agentComposerDrafts, [SID]: 'Original unsent request' } }))
  const selector = createFocusProjectionSelector()
  function Surface() {
    const contexts = useAppStore(state => selector({ sessions: state.sessions, timelines: state.timelines, agentNames: state.agentNames, config: state.config, scratchTopicSnapshots: state.scratchTopicSnapshots }).contexts)
    const config = useAppStore(state => state.config), lanes = useMemo(() => deriveFocusProjectLanes(contexts, config), [contexts, config])
    return createElement(RecentFocusTimeline, { contexts, lanes, entries: [], currentSessionId: null, onSelect: h.onSelect })
  }
  await act(async () => h.root.render(createElement(Surface)))
  await h.wait(() => expect(h.element.querySelectorAll('[data-work-end]'), 'two recorded rounds on mount').toHaveLength(2))
  const bands = () => [...h.element.querySelectorAll<HTMLButtonElement>('[data-work-end]')]
  const close = () => act(async () => useAppStore.setState(state => removeSessionProjection(state, SID)))
  const refresh = async () => {
    const value = await api.sessions.timeline(h.reference)
    await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, [SID]: value } })))
  }
  return { ...h, ...reader, bands, close, refresh, raw, snapshot }
}

it('renders two independent public typed rounds even when the current semantic state is done', async () => {
  const h = await mounted()
  expect(h.bands().map(node => [node.dataset.runId, Number(node.dataset.workingEnteredAt), Number(node.dataset.workingThrough), node.dataset.workEnd])).toEqual([
    [RUN, NOW - 2 * HOUR, NOW - 1.5 * HOUR, 'state-change'], [RUN, NOW - HOUR, NOW - HOUR / 2, 'state-change']])
  expect(h.onSelect).not.toHaveBeenCalled()
  expect(h.element.querySelectorAll('.recent-focus__live')).toHaveLength(1)
})

it('the real removeSessionProjection retains already seen state-only history without opening Input records or controlling a Run', async () => {
  const h = await mounted(), before = h.bands().map(node => node.dataset.workingEnteredAt)
  expect(h.element.querySelector('[aria-label="Conversation records Context"]')).toBeNull()
  await h.close()
  await h.wait(() => expect(h.bands(), 'two recorded rounds after retirement').toHaveLength(2))
  expect(useAppStore.getState().timelines[SID]).toBeUndefined()
  expect(h.bands().map(node => node.dataset.workingEnteredAt)).toEqual(before)
  expect(h.element.querySelectorAll('.recent-focus__live')).toHaveLength(0)
  expect(h.element.querySelector('[data-history-only="true"]')).not.toBeNull()
  expect(useAppStore.getState().agentComposerDrafts[SID]).toBe('Original unsent request')
  await act(async () => h.bands()[0]!.click())
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain(RUN); expect(dialog.textContent).toContain(SID)
  expect(dialog.textContent).toContain('does not restore')
  expect(h.onSelect).not.toHaveBeenCalled(); h.noRuntime()
})

it('work-only admission cannot overwrite the same Context captured input markers or pinned BODY/Range', async () => {
  const h = await mounted()
  await h.selectSource()
  await h.settled()
  const retained = await pinOriginal('captured')
  const next = observed('work-three', NOW - HOUR / 4, 'working', 'done-two')
  await h.store.applyTimelineMutation({ type: 'append', agentSessionId: SID, item: next }); await h.refresh()
  await h.wait(() => expect(h.bands()).toHaveLength(3))
  retained()
})

it('unknown ends and cross-Run observations do not synthesize a band to Now', async () => {
  const h = await mounted()
  const item = observed('unclosed-other-run', NOW - HOUR / 4, 'working', 'missing-predecessor', 'another-run')
  await h.store.applyTimelineMutation({ type: 'append', agentSessionId: SID, item }); await h.refresh()
  await h.wait(() => expect(h.bands()).toHaveLength(3))
  const unknown = h.bands().find(node => node.dataset.runId === 'another-run')!
  expect(unknown.dataset.workEnd).toBe('unknown'); expect(unknown.style.width).toBe('0%')
  expect(unknown.getAttribute('aria-label')).toContain('end not recorded')
})

it('normalization/tool clones, unrelated Session output and 200 viewport operations do not call the work projector or issue history I/O', async () => {
  const h = await mounted(), projector = vi.spyOn(WorkHistory, 'projectAgentWorkHistory'), reads = h.counts()
  for (let index = 0; index < 20; index++) {
    await h.store.applyTimelineMutation({ type: 'append', agentSessionId: SID, item: { id: `tool-${index}`, agentSessionId: SID, kind: 'tool_call', source: 'acp', status: 'complete', createdAt: NOW, updatedAt: NOW, title: 'Actual tool update' } })
    await h.refresh()
  }
  // Public explicit refreshes above are intentional; reset their I/O baseline.
  const counts = () => [...h.counts(), h.page.mock.calls.length, h.changes.mock.calls.length]
  const before = counts()
  for (let index = 0; index < 200; index++) await act(async () => {
    h.element.querySelector<HTMLButtonElement>(`[aria-label="${index % 2 ? 'Next focus window' : 'Previous focus window'}"]`)!.click()
    useAppStore.setState(state => ({ timelines: { ...state.timelines, unrelated: { agentSessionId: 'unrelated', revision: index, items: [] } } }))
  })
  expect(projector).not.toHaveBeenCalled()
  expect(counts()).toEqual(before)
  expect(before[0]).toBe(reads[0])
})

it('actual T001 nativeHTTP/ACP public facts remain visible for a retired state-only source when native input cannot be read', async () => {
  const h = await fixture([], 1, { native: false, retire: false })
  const history = acceptedPublicInputs.history as import('@agentmux/core').AgentTimelineSnapshot
  const descriptor = acceptedPublicInputs.descriptor as import('@agentmux/core').AgentSessionHistoryDescriptor
  expect(acceptedPublicInputs.provenance.runtimeConnected).toBe(false)
  expect(new Set(history.items.filter(item => item.activityState).map(item => item.source))).toEqual(new Set(['native-hook', 'acp', 'run-process']))
  const last = Math.max(...history.items.map(item => item.createdAt))
  vi.spyOn(Date, 'now').mockReturnValue(last + HOUR)
  const agentSessionId = history.agentSessionId
  const run = { runId: 'ordinary-second-run' }
  await h.store.compareAndSwap(null, { kind: 'agent', agentSessionId, hostId: descriptor.hostId,
    providerId: 'claude', executorId: 'private-claude', workspacePath: h.directory,
    run, retiredRuns: [{ runId: 'ordinary-first-run' }], createdAt: history.items[0]!.createdAt, updatedAt: last,
    hookBindingId: 'binding-' + agentSessionId, hookToken: 'private-unavailable' })
  for (const item of history.items) await h.store.applyTimelineMutation({ type: 'append', agentSessionId, item })
  const retirement = { kind: 'stop' as const, reservationId: 'retire-ordinary', ownerId: 'private-owner', ownerPid: process.pid,
    agentSessionId, expectedRun: run, operationId: 'retire-operation', expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'no-runtime', operationKey: 'retire-ordinary', runId: run.runId } }
  await h.store.reserveLifecycle(retirement)
  await h.store.commitLifecycle(retirement, null)
  expect(await h.client.sessionHistorySources()).toContainEqual(expect.objectContaining(descriptor))
  expect((await h.client.sessionTimeline(agentSessionId)).items).toEqual(history.items)
  const reader = await openReader(h)
  await h.render()
  await h.selectSource(history.agentSessionId)
  const expected = WorkHistory.projectAgentWorkHistory(history.items).segments
  expect(expected).toHaveLength(5)
  await h.wait(() => expect(h.element.querySelectorAll('[data-work-end]')).toHaveLength(expected.length))
  expect([...h.element.querySelectorAll<HTMLElement>('[data-work-end]')].map(node => [node.dataset.runId, Number(node.dataset.workingEnteredAt), Number(node.dataset.workingThrough), node.dataset.workEnd])).toEqual(expected.map(item => [item.run.runId, item.startAt, item.endAt, item.end]))
  expect(h.element.querySelectorAll('.recent-focus__live')).toHaveLength(0)
  await reader.settled(agentSessionId)
  expect(reader.frame().coverage).toContainEqual(expect.objectContaining({ source: expect.objectContaining({ kind: 'native-unavailable' }), current: 'unavailable' }))
  expect(document.querySelector('.recent-focus__input-error')?.textContent).toContain('Native conversation could not be read')
  expect(h.calls.timeline).not.toHaveBeenCalled()
  expect(h.calls.page).not.toHaveBeenCalled()
  h.noRuntime()
})

it('a closed typed source still exposes captured input and ignores a hidden late refresh without losing its pinned BODY/Range', async () => {
  const h = await mounted(); await h.close(); await h.selectSource()
  await h.settled()
  const retained = await pinOriginal('captured')
  const before = h.frame()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let late: Awaited<ReturnType<typeof h.page>> | undefined
  h.page.mockImplementationOnce(async request => {
    await h.store.applyTimelineMutation({ type: 'append', agentSessionId: SID,
      item: observed('late-third-round', NOW - HOUR / 4, 'working', 'done-two') })
    late = await h.port.readAgentConversation(request)
    await gate
    return late
  })
  await h.button('Refresh source')
  const counts = () => [...h.counts(), h.page.mock.calls.length, h.changes.mock.calls.length]
  let hidden: number[]
  try {
    await h.wait(() => expect(late).toBeDefined())
    expect(late!.window.id).not.toBe(before.window.id)
    const records = late!.items.flatMap(entry => entry.kind === 'item' ? entry.item.records : [])
    expect(records.map(record => record.reference?.source.recordId)).toContain('late-third-round')
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    hidden = counts()
  } finally {
    await act(async () => { release(); await gate })
  }
  expect(h.frame()).toBe(before)
  expect(h.bands()).toHaveLength(2)
  // Hidden tracks keep their compact buttons, deferring expanded marker details.
  retained(false)
  expect(counts()).toEqual(hidden); h.noRuntime()
})

it('observed old project and Run identity remain on their original track after the current Session moves and changes Run', async () => {
  const h = await mounted()
  const oldName = h.element.querySelector('.recent-focus__project-summary')!.textContent
  const next = observed('new-run-work', NOW - HOUR / 4, 'working', undefined, 'new-run')
  const snapshot = { ...h.snapshot, workspacePath: _hygiene_fixturePath("different-observed-project"), control: { ...h.snapshot.control, run: { runId: 'new-run' } } } as SessionSnapshot
  await act(async () => useAppStore.setState(state => ({ sessions: [snapshot], timelines: { ...state.timelines, [SID]: { ...h.raw, items: [...h.raw.items, next] } } })))
  await h.wait(() => expect(h.bands()).toHaveLength(3))
  expect(h.bands().filter(node => node.dataset.runId === RUN).map(node => node.dataset.workingThrough)).toEqual([String(NOW - 1.5 * HOUR), String(NOW - HOUR / 2)])
  expect(h.bands().find(node => node.dataset.runId === 'new-run')!.dataset.workEnd).toBe('unknown')
  expect(h.element.querySelector('.recent-focus__project-summary')!.textContent).toBe(oldName)
  const groups = [...h.element.querySelectorAll('.recent-focus__project')]
  expect(groups.filter(group => group.textContent?.includes('Observed Alpha')).flatMap(group => [...group.querySelectorAll<HTMLButtonElement>('[data-work-end]')]).map(node => node.dataset.runId)).toEqual([RUN, RUN])
  expect(groups.filter(group => group.textContent?.includes('Observed Beta')).flatMap(group => [...group.querySelectorAll<HTMLButtonElement>('[data-work-end]')]).map(node => node.dataset.runId)).toEqual(['new-run'])
  await h.close(); expect(h.bands()).toHaveLength(3); h.noRuntime()
})

it('bounds typed observations globally at 200 independently of the same holder captured input and byte budget', async () => {
  const h = await mounted(); await h.selectSource(); await h.settled()
  const retained = await pinOriginal('captured')
  const frame = h.frame()
  const section = h.element.querySelector<HTMLElement>('.recent-focus')!
  const bytes = () => Number(section.dataset.readBytes)
  const check = (work: number) => {
    expect(Number(section.dataset.workRecordCount)).toBe(work)
    // The accepted captured frame includes the one user input and all four process headers.
    expect(Number(section.dataset.capturedRecordCount)).toBe(5)
    expect(bytes()).toBeLessThanOrEqual(12 * 1024 * 1024)
    expect(h.frame()).toBe(frame)
    retained()
  }
  const two = { ...h.snapshot, id: 'controlled-second-session', control: { ...h.snapshot.control, agentSessionId: 'controlled-second-session', run: { runId: 'second-run' } } } as SessionSnapshot
  const facts = (sid: string, run: string, length: number) => Array.from({ length }, (_, index) => ({
    ...observed(sid + '-' + index, NOW - HOUR / 4 + index * 1000, index % 2 ? 'done' : 'working', index ? sid + '-' + (index - 1) : undefined, run),
    agentSessionId: sid
  }))
  // Fill the shared budget exactly, then overflow the newer source by a complete pair.
  const first = facts(SID, RUN, 36), second = facts(two.id, 'second-run', 162)
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines,
    [SID]: { ...h.raw, items: [...h.raw.items, ...first] } } })))
  check(40)
  const updateSecond = (length: number) => act(async () => useAppStore.setState(state => ({ sessions: [h.snapshot, two], timelines: { ...state.timelines,
    [two.id]: { agentSessionId: two.id, revision: length, items: second.slice(0, length) } } })))
  await updateSecond(160)
  check(200)
  expect(section.dataset.readingTrimmed).toBeUndefined()
  await updateSecond(162)
  check(162)
  expect(section.dataset.readingTrimmed).toBe('true')
  expect(h.bands().filter(node => node.dataset.runId === 'second-run')).toHaveLength(81)
  // UTF-8 admission and eviction are separate from the count ceiling. Whole work
  // partitions can be dropped, but the selected original frame remains available.
  const content = '观测'.repeat(180_000), large = Array.from({ length: 15 }, (_, index) => ({
    ...observed('large-' + index, NOW - HOUR / 4 + index, 'working', undefined, RUN), content
  }))
  const updateLarge = (length: number) => act(async () => useAppStore.setState(state => ({
    timelines: { ...state.timelines, [SID]: { ...h.raw, items: large.slice(0, length) } }
  })))
  await updateLarge(2)
  check(164)
  expect(bytes()).toBeGreaterThan(2 * 1024 * 1024)
  await updateLarge(15)
  check(0)
  expect(bytes()).toBeGreaterThan(0)
})

it('the actual public native reader and typed history keep both original reader bodies after work-only admission', async () => {
  const h = await mounted(rounds(), true); await h.close(); await h.selectSource(); await h.settled()
  const captured = originalInput('captured')
  const native = originalInput('native-kept')
  expect(captured.id).not.toBe(native.id)
  await act(async () => captured.row.click())
  expect(document.querySelector('[data-input-preview-id]')?.textContent).toContain(BODY)
  const retained = await pinOriginal('native-kept')
  await h.store.applyTimelineMutation({ type: 'append', agentSessionId: SID, item: observed('read-third', NOW - HOUR / 4, 'working', 'done-two') })
  await h.button('Refresh source')
  await waitForConversation(() => expect(h.bands()).toHaveLength(3))
  await h.settled()
  expect(h.bands()[2]!.dataset.workingEnteredAt).toBe(String(NOW - HOUR / 4))
  expect(h.element.querySelector<HTMLElement>('.recent-focus')!.dataset.readSourceCount).toBe('1')
  expect(originalInput('captured').id).toBe(captured.id)
  expect(originalInput('native-kept').id).toBe(native.id)
  captured.marker()
  retained()
  h.noRuntime()
})

it('retained work budget must preserve eight known current Working bands', async () => {
  const h = await fixture([], 9, { native: false, retire: false, sourceHostId: 'local' })
  const reader = await openReader(h)
  const stored = await loadAgentSessions(h.store)
  const current = stored.slice(0, 8)
  const enteredAt = NOW - HOUR / 4
  const typedById: Record<string, AgentTimelineItem> = {}
  for (const value of current) {
    const item = { ...observed(`current-work-${value.agentSessionId}`, enteredAt, 'working', undefined, value.run.runId), agentSessionId: value.agentSessionId }
    typedById[value.agentSessionId] = item
    await h.store.applyTimelineMutation({ type: 'append', agentSessionId: value.agentSessionId, item })
  }
  const snapshots = current.map(value => ({
    id: value.agentSessionId, kind: 'agent', providerId: value.providerId, executorId: value.executorId,
    hostId: h.reference.hostId, workspacePath: value.workspacePath, label: `Current ${value.agentSessionId}`, createdAt: 1, updatedAt: NOW,
    processState: 'running', latestOutputBytes: 0, status: { state: 'working', source: 'acp', observedAt: NOW },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'respond', providerResume: true, replyCorrelation: 'none' },
    semanticStatus: { state: 'working', source: 'acp', observedAt: NOW, stateEnteredAt: enteredAt },
    control: { kind: 'agent', hostId: h.reference.hostId, agentSessionId: value.agentSessionId, run: value.run }
  } as SessionSnapshot))
  const timelines: Record<string, Awaited<ReturnType<typeof api.sessions.timeline>>> = {}
  for (const value of current) timelines[value.agentSessionId] = await api.sessions.timeline({ hostId: h.reference.hostId, agentSessionId: value.agentSessionId })
  useAppStore.setState(state => ({ sessions: snapshots, timelines, config: { ...state.config!, workspaces: [
    { id: 'observed-alpha', name: 'Observed Alpha', hostId: h.reference.hostId, path: current[0]!.workspacePath, kind: 'folder' }
  ] } }))
  const selector = createFocusProjectionSelector()
  function Surface() {
    const contexts = useAppStore(state => selector({ sessions: state.sessions, timelines: state.timelines, agentNames: state.agentNames, config: state.config, scratchTopicSnapshots: state.scratchTopicSnapshots }).contexts)
    const config = useAppStore(state => state.config)
    const lanes = useMemo(() => deriveFocusProjectLanes(contexts, config), [contexts, config])
    return createElement(RecentFocusTimeline, { contexts, lanes, entries: [], currentSessionId: null, onSelect: h.onSelect })
  }
  const ids = new Set(current.map(value => value.agentSessionId))
  const bands = () => [...h.element.querySelectorAll<HTMLButtonElement>('.recent-focus__working')].filter(node => ids.has(node.closest<HTMLElement>('[data-focus-timeline-id]')!.dataset.focusTimelineId!))
  const live = () => [...h.element.querySelectorAll<HTMLButtonElement>('.recent-focus__live')].filter(node => ids.has(node.closest<HTMLElement>('[data-focus-timeline-id]')!.dataset.focusTimelineId!))
  const capture = () => ({
    counts: h.counts(), workRecordCount: Number(h.element.querySelector<HTMLElement>('.recent-focus')!.dataset.workRecordCount),
    trimmed: h.element.querySelector<HTMLElement>('.recent-focus')!.dataset.readingTrimmed ?? null,
    currentBands: bands().map(node => ({ id: node.closest<HTMLElement>('[data-focus-timeline-id]')!.dataset.focusTimelineId, runId: node.dataset.runId, enteredAt: node.dataset.workingEnteredAt, through: node.dataset.workingThrough, end: node.dataset.workEnd })),
    live: live().map(node => ({ id: node.closest<HTMLElement>('[data-focus-timeline-id]')!.dataset.focusTimelineId, runId: node.dataset.runId, title: node.title })),
    contexts: selector({ sessions: useAppStore.getState().sessions, timelines: useAppStore.getState().timelines, agentNames: useAppStore.getState().agentNames, config: useAppStore.getState().config, scratchTopicSnapshots: useAppStore.getState().scratchTopicSnapshots }).contexts.map(context => ({ id: context.id, state: context.state, processState: context.processState, workingEnteredAt: context.workingEnteredAt, runId: context.runId })),
    canonicalWork: current.map(value => ({ id: value.agentSessionId, records: useAppStore.getState().timelines[value.agentSessionId]!.items.filter(item => item.activityState) }))
  })
  await act(async () => h.root.render(createElement(Surface)))
  await h.wait(() => { expect(bands()).toHaveLength(8); expect(live()).toHaveLength(8); expect(capture().workRecordCount).toBe(8) })
  expect(capture().contexts.filter(context => context.state === 'working')).toHaveLength(8)
  const before = capture()

  const extra = stored[8]!
  let previous: string | undefined
  for (let index = 0; index < 200; index++) {
    const id = `extra-${index}`
    const item = { ...observed(id, NOW - 2 * HOUR + index * 1000, index % 2 ? 'done' : 'working', previous, extra.run.runId), agentSessionId: extra.agentSessionId }
    await h.store.applyTimelineMutation({ type: 'append', agentSessionId: extra.agentSessionId, item })
    previous = id
  }
  expect(reader.page).not.toHaveBeenCalled()
  await h.selectSource(extra.agentSessionId)
  await h.wait(() => { expect(capture().workRecordCount).toBe(200); expect(capture().trimmed).toBe('true') })
  await reader.settled(extra.agentSessionId)
  const after = capture()
  const kernel = (h.client as unknown as { kernel: Record<string, (...args: unknown[]) => unknown> }).kernel
  const controls = Object.fromEntries(['start', 'input', 'resize', 'stop', 'attach', 'status'].map(name => [name, vi.mocked(kernel[name]!).mock.calls.length]))
  const result = { before, after, controls, connectCalls: vi.mocked(h.client.connect).mock.calls.length, selectCalls: h.onSelect.mock.calls.length,
    readCalls: { catalogue: h.calls.catalogue.mock.calls, page: h.calls.page.mock.calls, timeline: h.calls.timeline.mock.calls },
    input: { knownCurrentAgents: 8, trustedSource: 'acp', semanticObservedAt: NOW, stateEnteredAt: enteredAt, extraTypedObservations: 200, actualFileStore: true, actualPublicIpcAndCoreReader: true } }
  expect(after.counts[0]).toBe(before.counts[0])
  expect(after.counts.slice(1, 3)).toEqual(before.counts.slice(1, 3))
  expect(reader.page.mock.calls.filter(([request]) => !request.cursor)).toHaveLength(1)
  for (const [request] of reader.page.mock.calls) expect(request).toMatchObject({ hostId: h.reference.hostId, agentSessionId: extra.agentSessionId })
  expect(reader.frame().units.flatMap(unit => unit.records.map(record => record.reference?.source.recordId)).sort())
    .toEqual(Array.from({ length: 200 }, (_, index) => 'extra-' + index).sort())
  expect([...h.element.querySelectorAll<HTMLElement>('[data-work-end]')].filter(node => node.dataset.runId === extra.run.runId)).toHaveLength(100)
  expect(after.currentBands).toEqual(before.currentBands)
  expect(after.live).toHaveLength(8)
  expect(after.contexts.filter(context => context.state === 'working')).toHaveLength(8)
  expect(useAppStore.getState().sessions).toEqual(snapshots)
  for (const value of current) expect(useAppStore.getState().timelines[value.agentSessionId]!.items.filter(item => item.activityState)).toEqual([typedById[value.agentSessionId]])
  expect(Object.values(controls)).toEqual([0, 0, 0, 0, 0, 0])
  expect(result.connectCalls).toBe(0); expect(result.selectCalls).toBe(0)
  expect(after.currentBands).toHaveLength(8)
})

it('current work extension preserves exact Run freshness and missing-start boundaries', async () => {
  const h = await mounted()
  // This tail is actually persisted/read through the original FileStore bridge.
  const enteredAt = NOW - HOUR / 3
  const tail = observed('current-contract-tail', enteredAt, 'working', 'done-two')
  await h.store.applyTimelineMutation({ type: 'append', agentSessionId: SID, item: tail })
  const fresh = { ...h.snapshot, updatedAt: NOW,
    status: { state: 'working', source: 'acp', observedAt: NOW },
    semanticStatus: { state: 'working', source: 'acp', observedAt: NOW, stateEnteredAt: enteredAt }
  } as SessionSnapshot
  const setSnapshot = async (value: SessionSnapshot) => act(async () => useAppStore.setState({ sessions: [value] }))
  await setSnapshot(fresh)
  await h.refresh()
  const point = () => h.bands().find(node => node.dataset.workingEnteredAt === String(enteredAt))!
  const historical = () => h.bands().filter(node => node.dataset.workingEnteredAt !== String(enteredAt))
  const recorded = () => ({
    end: point()?.dataset.workEnd, width: point()?.style.width,
    through: Number(point()?.dataset.workingThrough), run: point()?.dataset.runId,
    live: h.element.querySelectorAll('.recent-focus__live').length,
    canonicalItems: useAppStore.getState().timelines[SID]!.items.filter(item => item.activityState).map(item => item.id),
    reads: h.counts(), originalClosedBands: historical().map(node => ({ start: node.dataset.workingEnteredAt, through: node.dataset.workingThrough, end: node.dataset.workEnd }))
  })
  await h.wait(() => { expect(point()).not.toBeUndefined(); expect(point().dataset.workEnd).toBe('current'); expect(Number(point().dataset.workingThrough)).toBe(NOW); expect(h.element.querySelectorAll('.recent-focus__working')).toHaveLength(3) })
  const baseline = recorded(), reads = h.counts()
  expect(baseline.live).toBe(1)
  expect(baseline.originalClosedBands.map(item => item.end)).toEqual(['state-change', 'state-change'])
  const phases: Array<{ condition: string; observation: ReturnType<typeof recorded> }> = []
  const expectUnknownPoint = async (condition: string) => {
    await h.wait(() => {
      expect(point()).not.toBeUndefined()
      expect(point().dataset.workEnd).toBe('unknown')
      expect(point().style.width).toBe('0%')
      expect(h.element.querySelectorAll('.recent-focus__working:not([data-work-end])')).toHaveLength(0)
      expect(Number(point().dataset.workingThrough)).toBe(enteredAt)
      expect(h.element.querySelectorAll('.recent-focus__live')).toHaveLength(1)
    })
    expect(recorded().originalClosedBands).toEqual(baseline.originalClosedBands)
    expect(recorded().canonicalItems).toEqual(baseline.canonicalItems)
    expect(h.counts()).toEqual(reads)
    phases.push({ condition, observation: recorded() })
  }
  const expectRestored = async () => {
    await setSnapshot(fresh)
    await h.wait(() => { expect(point().dataset.workEnd).toBe('current'); expect(Number(point().dataset.workingThrough)).toBe(NOW); expect(h.element.querySelectorAll('.recent-focus__working')).toHaveLength(3) })
    expect(h.counts()).toEqual(reads)
  }

  // Same Session, different exact current Run: old typed tail stays a point.
  await setSnapshot({ ...fresh, control: { ...fresh.control, run: { runId: 'different-current-run' } } } as SessionSnapshot)
  await expectUnknownPoint('current Run differs from typed tail')
  await expectRestored()

  // State entered 20 min ago; last trusted observation 16 min ago: both times
  // remain chronological, and the public 15-min freshness owner decides stale.
  await setSnapshot({ ...fresh,
    status: { state: 'working', source: 'acp', observedAt: NOW - 16 * 60_000 },
    semanticStatus: { state: 'working', source: 'acp', observedAt: NOW - 16 * 60_000, stateEnteredAt: enteredAt }
  } as SessionSnapshot)
  await expectUnknownPoint('current working observation is stale')
  await expectRestored()

  // Current semantic Working is fresh, but its begin is unrecorded. Do not
  // borrow the known historical tail's begin as current semantic authority.
  await setSnapshot({ ...fresh, semanticStatus: { state: 'working', source: 'acp', observedAt: NOW } } as SessionSnapshot)
  await expectUnknownPoint('current working start is unknown')
  await expectRestored()
  const kernel = (h.client as unknown as { kernel: Record<string, (...args: unknown[]) => unknown> }).kernel
  const controls = Object.fromEntries(['start', 'input', 'resize', 'stop', 'attach', 'status'].map(name => [name, vi.mocked(kernel[name]!).mock.calls.length]))
  const receipt = { executedOriginalMountedFixture: true, baseline, phases, restored: recorded(), controls,
    connectCalls: vi.mocked(h.client.connect).mock.calls.length, selectCalls: h.onSelect.mock.calls.length,
    boundary: 'One fixture, three negative current DTO changes, same literal stored tail and two closed rounds. No new read, Run control, history cache or Core algorithm. Does not qualify Native/PTY or replace original 200-record/Range adjacency.' }
  expect(Object.values(controls)).toEqual([0, 0, 0, 0, 0, 0]); expect(receipt.connectCalls).toBe(0); expect(receipt.selectCalls).toBe(0)
})

it('actual native file growth reaches shared Hook incomplete window and visible Timeline coverage without losing reading', async () => {
  const older = 99
  const h = await mounted(rounds(), true, older)
  const snapshot = h.snapshot
  const control = (() => {
    const value = snapshot.control
    if (value.kind !== 'agent') throw new Error('Actual fixture Agent control required')
    return value
  })()
  const events: ConversationObservation[] = []
  const observe = vi.mocked(api.conversation.observeConversation)
  observe.mockImplementation((input, listener, options) => h.port.observeConversation(input, event => {
    events.push(event)
    listener(event)
  }, options))
  let reading: ReturnType<typeof useSessionUserMessages> | undefined
  function ReadingFacts() {
    const value = useSessionUserMessages(control, { enabled: true })
    useLayoutEffect(() => { reading = value }, [value])
    return null
  }
  const selector = createFocusProjectionSelector()
  function Surface() {
    const contexts = useAppStore(state => selector({ sessions: state.sessions, timelines: state.timelines, agentNames: state.agentNames, config: state.config, scratchTopicSnapshots: state.scratchTopicSnapshots }).contexts)
    const config = useAppStore(state => state.config)
    const lanes = useMemo(() => deriveFocusProjectLanes(contexts, config), [contexts, config])
    return createElement('section', null, createElement(ReadingFacts), createElement(RecentFocusTimeline, { contexts, lanes, entries: [], currentSessionId: SID, onSelect: h.onSelect }))
  }
  await act(async () => h.root.render(createElement(Surface)))
  await h.selectSource()
  await h.settled()
  await waitForConversation(() => {
    expect(reading?.error).toBeNull()
    expect(reading?.observationError).toBeNull()
    expect(reading?.conversation.inspect()).toMatchObject({ loading: false, inFlight: false, dirty: false,
      watch: { binding: false, bound: true, closed: false } })
    expect(reading?.nativeHistoryPage?.items).toHaveLength(older + 1)
    expect(reading?.windowIncomplete).toBe(false)
    expect(recordTotal()).toBe(older + 2)
  })
  const original = reading!.nativeHistoryPage!.items.find(item => item.id === 'native-kept')!
  expect(original).toBeDefined()
  if (!recordButtons().some(row => row.dataset.recordRawId === original.id)) await scrollRecords(recordTotal() - 1)
  const retained = await pinOriginal('native-kept')
  const windows = [reading!.conversation.snapshot!.window.id, h.frame().window.id]
  expect(new Set(windows).size).toBe(2)
  const before = h.counts(), pages = h.page.mock.calls.length, watches = observe.mock.calls.length
  const firstChange = h.changes.mock.calls.length
  events.length = 0
  // Advance past the public window limit. Only older originals should leave
  // the frame, so the selected native record still has the same identity.
  const rows = Array.from({ length: CONVERSATION_MAX_WINDOW_RECORDS - older }, (_, index) => ({
    sessionId: 'native-' + SID, uuid: 'incomplete-burst-' + index, type: 'user',
    message: { role: 'user', content: 'Actual native appended input ' + index }, timestamp: new Date(NOW - HOUR / 4 + index).toISOString()
  }))
  const latest = rows.at(-1)!.uuid
  await appendFile(join(h.directory, SID + '.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  await waitForConversation(() => {
    expect(events.some(event => event.kind === 'invalidated' && event.source.kind === 'native' &&
      event.source.nativeSessionId === 'native-' + SID && event.hostId === h.reference.hostId &&
      event.sourceHostId === 'local' && event.agentSessionId === SID)).toBe(true)
    expect(reading?.windowIncomplete).toBe(true)
    expect(reading?.loading).toBe(false)
    expect(reading?.nativeHistoryPage?.items.some(item => item.id === latest)).toBe(true)
    expect(h.frame().window.outside.older).not.toBeNull()
    expect(h.frame().units.some(unit => unit.records.some(record => record.reference?.source.recordId === latest))).toBe(true)
  })
  await h.settled()
  expect([reading!.conversation.snapshot!.window.id, h.frame().window.id]).toEqual(windows)
  expect(reading!.conversation.snapshot!.window.outside.older).not.toBeNull()
  expect(reading!.nativeContextItems.find(item => item.id === original.id)).toBe(original)
  expect(reading?.windowFrozen).toBe(false)
  expect(reading?.error).toBeNull(); expect(reading?.observationError).toBeNull()
  expect(h.element.querySelector<HTMLElement>('.recent-focus')!.dataset.readingTrimmed).not.toBe('true')
  const coverage = h.element.querySelector<HTMLButtonElement>('[aria-label="Timeline meaning and coverage"]')!
  expect(coverage.textContent).toContain('Partial history')
  expect(coverage.title).toContain('outside this bounded window')
  expect(document.querySelector('.recent-focus__source-details .recent-focus__source-info')?.textContent)
    .toContain('Some latest conversation records are outside this bounded window')
  retained()
  expect(h.element.querySelectorAll('.recent-focus__live')).toHaveLength(1)
  expect(observe).toHaveBeenCalledTimes(watches)
  expect(h.page).toHaveBeenCalledTimes(pages)
  expect(h.counts().slice(0, 3)).toEqual(before.slice(0, 3))
  const changes = h.changes.mock.calls.slice(firstChange)
  expect(changes.length).toBeGreaterThanOrEqual(2)
  for (const [request] of changes) expect(request).toMatchObject(h.reference)
  const kernel = (h.client as unknown as { kernel: Record<string, (...args: unknown[]) => unknown> }).kernel
  for (const name of ['start', 'input', 'resize', 'stop', 'attach', 'status']) expect(vi.mocked(kernel[name]!).mock.calls).toEqual([])
  expect(h.client.connect).not.toHaveBeenCalled(); expect(h.onSelect).not.toHaveBeenCalled()
})
