import { createFocusClipSelector } from '../src/renderer/src/lib/focus-context'
import { compactCapturedTimeline } from '../src/renderer/src/lib/captured-timeline-presentation'
import { createFocusTimeFormatters } from '../src/renderer/src/lib/focus-timeline-ruler'
import { focusClipCues, focusMessageCues } from '../src/renderer/src/lib/focus-work-clips'
import { focusRecordSummary } from '../src/renderer/src/lib/focus-record-summary'
import { focusMessageContext, sameFocusTrack } from '../src/renderer/src/lib/focus-message-context'
import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
import { fixtureIso as _hygiene_fixtureIso } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { focusContextIdentityKey } from '../src/renderer/src/lib/focus-context-identity'
import { recordTotal, scanRecords, scrollRecords } from './helpers/focus-conversation-list'
import { act, type ComponentProps, type ReactNode } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import { appendFile, writeFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { readStyleSheet } from './helpers/styles.js'
import { DatabaseSync } from 'node:sqlite'
import type { AgentSessionHistoryPage, AgentTimelineItem, AgentTimelineSnapshot } from '@agentmux/core'
import type { AppConfig, SessionSnapshot } from '../src/shared/contracts'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import type { AgentMuxClientEventPublisher } from '../../../packages/core/src/client-event-publisher'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { commitCapturedMutation } from '../../../packages/core/src/captured-history'
import { rebuildCapturedOrder } from '../../../packages/core/src/captured-history-order'
import { useAppStore } from '../src/renderer/src/store'
import type { RuntimeEvent } from '../src/shared/contracts'
import { publishRecordDeletion } from './helpers/focus-record-deletion'
import { api } from '../src/renderer/src/lib/api'
import { projectConversationRecords } from '@agentmux/client-ui/conversation-records'
import * as conversationRecords from '@agentmux/client-ui/conversation-records'
import * as messageGeometry from '../src/renderer/src/lib/focus-message-markers'
import { StaticConversationView as ConversationView } from './helpers/conversation-static-fixture'
import { localDateTime } from '../src/renderer/src/lib/focus-time-window'
// The actual Global/Store/Timeline/shared Hook and public Core/FileStore/Claude
// reader are mounted. Only the unrelated PTY observation leaf is isolated.
vi.mock('../src/renderer/src/components/SessionObservationRegions', () => ({ SessionObservationRegions: () => <output data-private-terminal-leaf /> }))
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'

const ID = 'private-agent', NOW = Date.parse(_hygiene_fixtureIso(24148800000, "second")), HOUR = 3_600_000, DRAFT = 'Original unsubmitted draft'
const initial = useAppStore.getState()
let fixture: Awaited<ReturnType<typeof nativeHistoryFixture>>, host: HTMLDivElement, root: Root
const extraFixtures: Awaited<ReturnType<typeof nativeHistoryFixture>>[] = []
const bridgeCloses: Array<() => unknown | Promise<unknown>> = []
let pages: AgentSessionHistoryPage[], reads: MockInstance<typeof api.conversation.readAgentConversation>, controls: { mock: { calls: unknown[][] } }[]
function native(id: string, role: 'user' | 'assistant', text: unknown, at: number | null = NOW - HOUR / 2) {
  return { sessionId: 'native-main', uuid: id, type: role, message: { role, content: text }, ...(at === null ? {} : { timestamp: new Date(at).toISOString() }) }
}
const original = [native('u', 'user', 'Repeated original speech'), native('a', 'assistant', [{ type: 'thinking', thinking: 'Original recorded reasoning' }, { type: 'text', text: 'Repeated original speech' }]), native('thinking', 'assistant', [{ type: 'thinking', thinking: 'Reasoning without plain text' }])]
function captured(id: string, kind: 'user_message' | 'assistant_message', more: Partial<AgentTimelineItem> = {}): AgentTimelineItem {
  const at = more.createdAt ?? NOW - HOUR / 2
  return { id, agentSessionId: ID, kind, source: 'native-hook', status: 'complete', createdAt: at, updatedAt: at, title: 'Recorded speech', content: 'Repeated original speech', ...more }
}
const overlay = () => { const node = document.getElementById('agentmux-window-overlay-host'); expect(node).not.toBeNull(); return node! }
const markers = () => [...host.querySelectorAll<HTMLButtonElement>('.recent-focus__message')]
const rawIds = () => markers().flatMap(node => JSON.parse(node.dataset.messageRawIds!) as string[])
const recordIds = () => markers().flatMap(node => JSON.parse(node.dataset.messageIds!) as string[])
const recordCount = () => markers().reduce((count, node) => count + Number(node.dataset.recordCount), 0)
async function render(extra?: ReactNode, onSelectContext?: NonNullable<ComponentProps<typeof GlobalFocusSurface>>['onSelectContext'], scope: 'all' | 'current' = 'all') {
  await act(async () => root.render(<><GlobalFocusSurface onSelectContext={onSelectContext} />{extra}</>))
  // This fixture's original reader has no confirmed placement in the rail project.
  const showAll = host.querySelector<HTMLButtonElement>('[aria-label="Show all timeline projects"]')
  if (scope === 'all' && showAll) await act(async () => showAll.click())
}
// Core receipts arrive between assertions. Keep React's update scope open
// while the real transport progresses, then observe the committed frame.
async function wait(check: () => void) {
  const deadline = performance.now() + 3000
  for (;;) {
    try { check(); return } catch (error) {
      if (performance.now() >= deadline) throw error
    }
    await act(async () => new Promise<void>(resolve => setTimeout(resolve, 10)))
  }
}
async function click(selector: string) { const node = host.querySelector<HTMLElement>(selector) ?? overlay().querySelector<HTMLElement>(selector); expect(node, selector).not.toBeNull(); await act(async () => node!.click()) }
async function plotRecord(id: string) {
  const marker = markers().find(node => (JSON.parse(node.dataset.messageRawIds!) as string[]).includes(id)); expect(marker).toBeDefined()
  await act(async () => marker!.click())
  if (Number(marker!.dataset.recordCount) > 1) { const item = overlay().querySelector<HTMLElement>(`[data-record-raw-id="${id}"]`); expect(item).not.toBeNull(); await act(async () => item!.click()) }
}
async function textButton(text: string) { const node = [...overlay().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === text); expect(node, text).toBeDefined(); await act(async () => node!.click()) }
async function enabledButton(text: string) {
  const find = () => [...overlay().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === text)
  await wait(() => expect(find()?.disabled, text).toBe(false))
  return find()!
}
async function records() { await click('[aria-label="View conversation records"]'); await wait(() => expect(overlay().querySelector('[aria-label="Available conversation records"]')).not.toBeNull()) }
async function seedCaptured(items: AgentTimelineItem[]) {
  return act(async () => {
    for (const item of items) {
      const commit=await fixture.store.applyTimelineMutation({ type: 'append', agentSessionId: ID, item })
      ;(fixture.client as unknown as { publisher: AgentMuxClientEventPublisher }).publisher.publishTimeline(commit, {source:'native-hook',observedAt:item.updatedAt}, 'local')
    }
    const timeline = await fixture.client.sessionTimeline(ID)
    useAppStore.setState({ timelines: { [ID]: timeline } })
    return timeline
  })
}
// The original ruler observes this actual mounted scale element; this fixture
// supplies layout in HappyDOM, where border boxes otherwise report zero.
function measuredTimeline(initialWidth: number) {
  let width = initialWidth
  type Measurement = { callback: ResizeObserverCallback; value: ResizeObserver; targets: Set<Element> }
  const observers = new Set<Measurement>()
  const deliver = (entry: Measurement) => entry.callback([...entry.targets].map(target => {
    const box = target.getBoundingClientRect()
    const size = { inlineSize: box.width, blockSize: box.height }
    return { target, contentRect: box, borderBoxSize: [size], contentBoxSize: [size], devicePixelContentBoxSize: [size] }
  }), entry.value)
  const originalBounds = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('recent-focus__time-scale') ? new DOMRect(0, 0, width, 18) : originalBounds.call(this)
  })
  vi.stubGlobal('ResizeObserver', class {
    private entry: Measurement
    constructor(callback: ResizeObserverCallback) { this.entry = { callback, value: this, targets: new Set() }; observers.add(this.entry) }
    observe(target: Element) {
      this.entry.targets.add(target)
      queueMicrotask(() => { if (observers.has(this.entry)) deliver(this.entry) })
    }
    unobserve(target: Element) { this.entry.targets.delete(target) }
    disconnect() { observers.delete(this.entry) }
  })
  return async (next: number) => { width = next; await act(async () => { for (const observer of [...observers]) deliver(observer) }) }
}

function healthy() { expect(useAppStore.getState().agentComposerDrafts[ID]).toBe(DRAFT); expect(useAppStore.getState().sessions[0]!.control).toEqual({ kind: 'agent', hostId: 'local', agentSessionId: ID, run: { runId: 'unchanged-private-run' } }) }
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); localStorage.clear()
  fixture = await nativeHistoryFixture('claude', jsonl(original))
  pages = []
  const config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private' }], executors: { claude: { label: 'Claude', providerId: 'claude', command: 'claude', args: [], env: {}, injectAgentMuxGuide: true } }, workspaces: [{ id: 'project', name: 'Private project', hostId: 'local', path: fixture.root, kind: 'folder' }], appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
  const session: SessionSnapshot = { id: ID, kind: 'agent', providerId: 'claude', executorId: 'claude', hostId: 'local', workspacePath: fixture.root, label: 'Original Agent', createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: _tailFixtureEpoch(0, 0, 1), agentSessionUpdatedAt: _tailFixtureEpoch(0, 0, 1), promptSubmissionPredecessor: null, processState: 'running', latestOutputBytes: 0, status: { state: 'running', source: 'run-process', observedAt: NOW }, capabilities: { terminal: true, timeline: 'streaming', permission: 'observe', providerResume: true, replyCorrelation: 'none' }, control: { kind: 'agent', hostId: 'local', agentSessionId: ID, run: fixture.session.run } }
  useAppStore.setState({ config, sessions: [session], timelines: {}, agentNames: {}, tabs: {}, layouts: {}, recoveryCandidates: [], workspaceFileRevisions: {}, scratchTopicSnapshots: {}, spaceObjectIcons: {}, activeWorkspaceId: 'project', mainSurface: 'agents', agentComposerDrafts: { [ID]: DRAFT }, agentFocus: { execution: { sessionId: ID, history: [] }, pmo: { sessionId: null } }, error: null })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([])
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: fixture.root })
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'directory', icon: null })
  const readNative = fixture.client['readSessionHistoryPage']
  const descriptor = Object.getOwnPropertyDescriptor(fixture.client, 'readSessionHistoryPage')
  fixture.client['readSessionHistoryPage'] = async (...args) => {
    expect(args[0]).toBe(ID)
    if (args[2]) expect(args[2]).toEqual({ providerId: 'claude', nativeSessionId: 'native-main' })
    const page = await readNative.call(fixture.client, ...args); pages.push(page); return page
  }
  bridgeCloses.push(() => {
    if (descriptor) Object.defineProperty(fixture.client, 'readSessionHistoryPage', descriptor)
    else Reflect.deleteProperty(fixture.client, 'readSessionHistoryPage')
  })
  await desktopConversationReadBridge(fixture, bridgeCloses, ()=>[{hostId:'local',client:fixture.client},...extraFixtures.map(other=>({hostId:'other',client:other.client}))])
  reads=vi.spyOn(api.conversation,'readAgentConversation')
  controls = ['submitPrompt', 'write', 'resume', 'recover', 'stop'].map(name => vi.spyOn(api.sessions, name as 'stop'))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  const failures: unknown[] = []
  try { await act(async () => root.unmount()) } catch (error) { failures.push(error) }
  host.remove(); window.getSelection()?.removeAllRanges()
  const actions: Array<() => unknown | Promise<unknown>> = [
    // The native reader releases its lease asynchronously on unmount.
    // Keep the real transport alive until those receipts have arrived.
    () => Promise.all(vi.mocked(api.conversation.releaseConversationView).mock.results.map(call => call.value)),
    () => expect(fixture.controls.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0]),
    () => expect(controls.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0]),
    ...bridgeCloses.splice(0).reverse(), () => fixture.close(),
    // Keep every Host routable while awaiting its release.
    ...extraFixtures.flatMap(extra => [
      () => expect(extra.controls.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0]), () => extra.close()]),
    () => useAppStore.setState(initial, true), () => vi.restoreAllMocks(), () => vi.unstubAllGlobals(),
    () => vi.useRealTimers(), () => localStorage.clear(), () => document.getElementById('agentmux-window-overlay-host')?.remove()
  ]
  for (const action of actions) {
    try { await action() } catch (error) { failures.push(error) }
  }
  extraFixtures.length = 0
  if (failures.length) throw new AggregateError(failures, 'Original Focus fixture cleanup failed')
})

it('routes the original native preview through the latest Context and selection callback', async () => {
  const originalSelect = vi.fn(), currentSelect = vi.fn()
  await render(undefined, originalSelect, 'current')
  // This producer has no confirmed Region placement. Read its original native
  // records through the existing All projects control rather than borrowing the rail's project.
  await click('[aria-label="Show all timeline projects"]')
  await wait(() => expect(rawIds()).toContain('u'))
  await render(undefined, currentSelect)
  await act(async () => useAppStore.setState(state => ({ agentNames: { ...state.agentNames, [ID]: 'Current recipient name' } })))
  await plotRecord('u')
  expect(currentSelect).toHaveBeenCalledWith(ID, undefined)
  expect(originalSelect).not.toHaveBeenCalled()
  expect(overlay().querySelector('.recent-focus__message-body')?.textContent).toContain('Repeated original speech')
  expect(host.querySelector(`[data-focus-timeline-id="${ID}"]`)?.textContent).toContain('Current recipient name')
  healthy()
})

it('keeps the expanded reader independent of anchor geometry across search, resize and zoom', async () => {
  await writeFile(fixture.path, jsonl([original[0]!]))
  await render()
  await wait(() => expect(rawIds()).toContain('u'))
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="View conversation records"]')!
  const bounds = vi.spyOn(trigger, 'getBoundingClientRect')
  const preview = () => overlay().querySelector<HTMLElement>('.recent-focus__message-preview')!
  const escape = () => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  trigger.focus()
  await records()
  const reader = preview()
  expect(document.activeElement).toBe(reader)
  const search = reader.querySelector<HTMLInputElement>('[aria-label="Search loaded records"]')!
  search.focus()
  await searchRecords('Repeated')
  await act(async () => { window.dispatchEvent(new Event('resize')) })
  await click('[aria-label="Zoom out Focus timeline"]')
  expect(preview()).toBe(reader)
  expect(document.activeElement).toBe(search)
  expect(search.value).toBe('Repeated')
  expect(bounds).not.toHaveBeenCalled()
  await escape()
  expect(preview()).toBeNull()
  expect(document.activeElement).toBe(trigger)
  await plotRecord('u')
  await wait(() => expect(preview().style.visibility).toBe('visible'))
  expect(preview().hasAttribute('data-expanded-reader')).toBe(false)
  await records()
  expect(preview().hasAttribute('data-expanded-reader')).toBe(true)
  expect(bounds).not.toHaveBeenCalled()
  healthy()
})

it.each(['workbench', 'map'] as const)('parks the interactive Timeline Portal and releases document input on %s', async destination => {
  const reader = destination === 'map'
  if (!reader) await writeFile(fixture.path, jsonl([original[0]!]))
  await render()
  await wait(() => expect(rawIds()).toContain('u'))
  if (reader) await records()
  else await plotRecord('u')
  const preview = () => overlay().querySelector<HTMLElement>('.recent-focus__message-preview')
  const node = preview()!
  await wait(() => expect(node.style.visibility).toBe('visible'))
  expect(node.hasAttribute('data-expanded-reader')).toBe(reader)
  const outside = document.createElement('button')
  document.body.append(outside)
  try {
    await act(async () => useAppStore.setState(reader ? { focusView: 'map' } : { mainSurface: 'workbench' }))
    expect(node.hidden).toBe(true)
    expect(node.dataset.state).toBe('closed')
    expect(node.style.visibility).not.toBe('visible')
    expect(node.contains(document.activeElement)).toBe(false)
    outside.focus()
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    await act(async () => outside.dispatchEvent(escape))
    expect(escape.defaultPrevented).toBe(false)
    await act(async () => outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    await act(async () => useAppStore.setState({ mainSurface: 'agents', focusView: 'list' }))
    expect(preview()).toBe(node)
    expect(node.hidden).toBe(false)
    expect(node.dataset.state).toBe('open')
    await wait(() => expect(node.style.visibility).toBe('visible'))
    expect(document.activeElement).toBe(outside)
    await act(async () => node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(preview()).toBeNull()
    healthy()
  } finally { outside.remove() }
})

it('neighboring inputs and replies use the actual ruler width, keep original order and read each record with truthful seconds', async () => {
  const resize = measuredTimeline(864)
  await writeFile(fixture.path, '')
  await seedCaptured([
    captured('near-reply', 'assistant_message', { authorAgentSessionId: ID, createdAt: NOW - 10_000, content: 'Repeated original speech' }),
    captured('near-input', 'user_message', { createdAt: NOW - 20_000, authorAgentSessionId: 'other-agent', content: 'Repeated original speech' }),
    captured('far-input', 'user_message', { createdAt: NOW - HOUR, authorHuman: true })
  ])
  await render(); await wait(() => expect(recordCount()).toBe(3))
  expect(markers()).toHaveLength(3)
  expect(new Set(rawIds())).toEqual(new Set(['near-reply','near-input','far-input']))
  const near=markers().filter(node=>node.dataset.messageRawId!=='far-input')
  expect(near.map(node=>Number(node.dataset.messageAt)).sort()).toEqual([NOW-20_000,NOW-10_000])
  expect(near.every(node=>node.getAttribute('aria-label')!.includes(':40')||node.getAttribute('aria-label')!.includes(':50'))).toBe(true)
  for(const id of ['near-reply','near-input']){await plotRecord(id);expect(overlay().querySelector('.recent-focus__message-body')!.textContent).toContain('Repeated original speech')}
  const body = overlay().querySelector<HTMLElement>('.recent-focus__message-body')!, text = body.querySelector('p')!.firstChild!, range = document.createRange()
  range.setStart(text, 0); range.setEnd(text, 8); const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); body.scrollTop = 7
  const before = reads.mock.calls.length
  await resize(36_000); expect(markers()).toHaveLength(3)
  await resize(120); expect(recordCount()).toBe(3)
  const zoom = host.querySelector<HTMLSelectElement>('[aria-label="Focus window size"]')!
  await act(async () => { zoom.value = '0.5'; zoom.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(recordCount()).toBe(2); expect(markers()).toHaveLength(2)
  await resize(5000); expect(markers()).toHaveLength(2)
  await resize(0); expect(markers()).toHaveLength(2)
  await click('[aria-label="Previous focus window"]'); expect(markers()).toHaveLength(0)
  expect(overlay().querySelector('.recent-focus__message-body')).toBe(body); expect(selection.toString()).toBe('Repeated'); expect(body.scrollTop).toBe(7)
  expect(reads.mock.calls.length).toBe(before); healthy(); selection.removeAllRanges()
})

it('bounded glyph geometry keeps a free neighbor and repeated native/captured raw IDs stay original', async () => {
  measuredTimeline(864)
  await writeFile(fixture.path, jsonl([native('duplicate', 'user', 'Repeated original speech', NOW - 483_333), native('native-other', 'assistant', 'Repeated original speech', NOW - 200_000)]))
  await seedCaptured([
    captured('duplicate', 'user_message', { createdAt: NOW - 183_333, authorAgentSessionId: 'other-agent' }),
    captured('reply', 'assistant_message', { authorAgentSessionId: ID, createdAt: NOW - 183_333 })
  ])
  await render(); await wait(() => expect(recordCount()).toBe(4))
  expect(markers()).toHaveLength(2)
  expect(markers().map(node=>Number(node.dataset.recordCount))).toEqual([1,3])
  expect(new Set(recordIds()).size).toBe(4)
  await records()
  const list = [...overlay().querySelectorAll<HTMLElement>('[data-conversation-record-id]')]
  expect(list.map(node => node.dataset.recordSource)).toEqual(['native', 'native', 'captured', 'captured'])
  expect(list.map(node => node.dataset.recordRawId)).toEqual(['duplicate', 'native-other', 'duplicate', 'reply'])
  for (const item of list) { await act(async () => item.click()); expect(overlay().querySelector('.recent-focus__message-body')!.textContent).toContain('Repeated original speech') }
  healthy()
})

it('zero width keeps exact-time records reachable and unrelated output does not rerun pixel grouping or read sources', async () => {
  const resize = measuredTimeline(0), geometry = vi.spyOn(messageGeometry, 'focusMessageMarkers')
  await writeFile(fixture.path, '')
  await seedCaptured([captured('zero-input', 'user_message', { createdAt: NOW - 20_000, authorAgentSessionId: 'other-agent' }), captured('zero-reply', 'assistant_message', { authorAgentSessionId: ID, createdAt: NOW - 10_000 })])
  await render(); await wait(() => expect(recordCount()).toBe(2))
  expect(markers()).toHaveLength(2); expect(geometry.mock.calls.length).toBeGreaterThan(0)
  await records(); expect([...overlay().querySelectorAll<HTMLElement>('[data-conversation-record-id]')].map(node => node.dataset.recordRawId)).toEqual(['zero-input', 'zero-reply'])
  const before = { groups: geometry.mock.calls.length, reads: reads.mock.calls.length }
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, unrelated: { agentSessionId: 'unrelated', revision: 1, items: [captured('unrelated', 'assistant_message', { agentSessionId: 'unrelated' })] } } })))
  expect(geometry.mock.calls.length).toBe(before.groups); expect(reads.mock.calls.length).toBe(before.reads)
  await resize(864); expect(markers()).toHaveLength(2)
  const at = Number(markers()[0]!.dataset.messageAt), through = Number(markers()[0]!.dataset.messageThrough)
  await act(async () => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')) })
  const hidden = reads.mock.calls.length
  await act(async () => useAppStore.setState(state => ({ agentNames: { ...state.agentNames, unrelated: 'Unrelated hidden update' } })))
  expect(reads.mock.calls.length).toBe(hidden); expect(Number(markers()[0]!.dataset.messageAt)).toBe(at); expect(Number(markers()[0]!.dataset.messageThrough)).toBe(through)
  if (process.env.AGENTMUX_COLLISION_PREFLIGHT_FACTS) await appendFile(process.env.AGENTMUX_COLLISION_PREFLIGHT_FACTS, JSON.stringify({ groupingCalls: before.groups, unrelatedGroupingDelta: 0, unrelatedReadDelta: 0, hiddenReadDelta: 0, groupStart: at, groupEnd: through }) + '\n')
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }); healthy()
})

it.each([false, true])('keeps peer excerpts in their recorded Run in both directions (compact %s)', compact => {
  const items = ['old', 'question', 'peer', 'unknown'].map((id, i) => captured(id, 'user_message', {
    ...(id === 'question' ? { authorHuman: true } : { authorAgentSessionId: 'colleague' }),
    ...(id !== 'unknown' && { source: 'user' as const, publicContent: 'confirmed' as const, inputRef: {
      ...(id === 'question' ? { kind: 'prompt' as const, submissionId: id } : { kind: 'message' as const, messageId: id }),
      agentSessionId: ID,
      expectedRun: { runId: id === 'old' ? 'previous' : 'current' } } }),
    content: id, createdAt: NOW - (4 - i) * 1000
  }))
  const full = { agentSessionId: ID, revision: 1, items }
  const snapshot = compact ? compactCapturedTimeline(full, '') : full
  const records = createFocusClipSelector()(snapshot).messages
  const groups = items.map(({ id, createdAt }) => ({ records: [records.find(item => item.rawId === id)!],
    startAt: createdAt, endAt: createdAt, anchorFraction: 0, fraction: 0 }))
  const cues = focusMessageCues(focusClipCues(records, ID))
  const nearby = (i: number) => focusMessageContext(groups, i, cues, speaker => ({ name: speaker.id }),
    createFocusTimeFormatters('UTC')).map(line => line.text)
  expect(nearby(0)).toEqual(['unknown'])
  expect(nearby(1)).toEqual(['peer', 'unknown'])
  expect(nearby(2)).toEqual(['question', 'unknown'])
})

it('limits neighbouring excerpts to a single track, ignores private records and keeps peer speech out of the recap', () => {
  const items = Array.from({ length: 16 }, (_, index) => captured('ask' + index, 'user_message', {
    authorHuman: true, content: 'Visible ' + index, createdAt: NOW - (16 - index) * 1000
  }))
  const peer = captured('peer', 'user_message', { authorAgentSessionId: 'colleague', content: 'Delivered draft' })
  const records = projectConversationRecords({ agentSessionId: ID, executionHostId: 'local',
    timeline: { agentSessionId: ID, revision: 1, items: [...items, peer, { ...peer, id: 'private', contentEligibility: 'private' }] } })
  const byId = focusMessageCues(focusClipCues(records, ID))
  const record = (id: string) => records.find(item => item.rawId === id)!
  const group = (...members: typeof records[number][]) => ({ records: members, startAt: NOW, endAt: NOW, anchorFraction: 0, fraction: 0 })
  const describe = (speaker: NonNullable<typeof records[number]['speaker']>) => ({ name: speaker.id })
  const time = createFocusTimeFormatters('UTC')
  const groups = items.map(item => group(record(item.id)))
  const lines = focusMessageContext(groups, 8, byId, describe, time)
  expect(lines.map(line => line.text)).toEqual([4, 5, 6, 7, 9, 10, 11, 12].map(n => 'Visible ' + n))
  const incoming = record('peer')
  expect(byId.has(incoming.id)).toBe(false)
  const mixed = group(record('ask4'), incoming, record('private'), { ...incoming, sourceHostId: 'another-host' },
    { ...incoming, executionHostId: 'another-runtime' }, { ...incoming, agentSessionId: 'another-session' })
  const inTrack = mixed.records.filter(item => sameFocusTrack(mixed.records[0]!, item))
  expect(inTrack.map(item => focusRecordSummary(item))).toEqual(['Visible 4', 'Delivered draft', undefined])
})

async function searchRecords(value: string) {
  const search = overlay().querySelector<HTMLInputElement>('[aria-label="Search loaded records"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value)
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('timeline search locates only loaded, timed matches and restores the pinned body, reader and original view', async () => {
  const old = NOW - 8 * HOUR, recent = NOW - HOUR / 2
  await writeFile(fixture.path, jsonl([
    native('old', 'assistant', 'Signature before review', old),
    native('missing', 'assistant', 'Signature time unavailable', null),
    native('nearby', 'user', 'Keep this surrounding context', NOW - HOUR),
    native('recent', 'assistant', 'Signature after review', recent),
    native('later', 'assistant', 'Signature in the future', NOW + HOUR)
  ]))
  const select = vi.fn()
  await render(undefined, select)
  await wait(() => expect(rawIds()).toEqual(['nearby', 'recent']))
  const projectHeading = markers()[0]!.closest('.recent-focus__project')!.querySelector<HTMLButtonElement>('.recent-focus__project-heading')!
  await act(async () => projectHeading.click())
  expect(projectHeading.getAttribute('aria-expanded')).toBe('false')
  await records()
  await wait(() => expect(recordTotal()).toBe(5))
  const overlayRoot = overlay().querySelector<HTMLElement>('[role="dialog"]')!
  const locate = () => overlayRoot.querySelector<HTMLButtonElement>('[aria-label="Show on timeline"]')!
  const timeline = host.querySelector<HTMLElement>('.recent-focus')!
  const view = () => [timeline.dataset.windowStart, timeline.dataset.windowEnd, timeline.dataset.compression]
  const originalView = view(), state = useAppStore.getState()
  const timelineReads = vi.spyOn(api.sessions, 'timeline')
  const before = reads.mock.calls.length
  await searchRecords('time unavailable')
  expect(locate().disabled).toBe(true)
  await click('[data-record-raw-id="missing"]')
  const body = overlayRoot.querySelector<HTMLElement>('.recent-focus__message-body')!
  expect(body.textContent).toContain('Signature time unavailable')
  await searchRecords('in the future')
  expect(locate().disabled).toBe(true)
  await searchRecords('signature')
  expect(recordTotal()).toBe(4)
  expect(locate().disabled).toBe(false)
  const key = (key: string) => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
  await click('[aria-label="Show on timeline"]')
  const dock = host.querySelector<HTMLElement>('[aria-label="Timeline search"]')!
  expect(overlayRoot.hidden).toBe(true)
  expect(document.activeElement).toBe(dock)
  expect(projectHeading.getAttribute('aria-expanded')).toBe('true')
  expect(timelineReads).not.toHaveBeenCalled()
  const match = () => host.querySelector<HTMLButtonElement>('[data-timeline-match="current"]')!
  const at = () => Number(host.querySelector<HTMLElement>('[data-match-at]')?.dataset.matchAt)
  expect(dock.textContent).toContain('1 / 2')
  expect(at()).toBe(old)
  expect(match().dataset.messageRawId).toBe('old')
  expect(Number(timeline.dataset.windowStart)).toBeLessThan(old)
  expect(Number(timeline.dataset.windowEnd)).toBeGreaterThan(old)
  await key('ArrowRight')
  expect(dock.textContent).toContain('2 / 2')
  expect(match().dataset.messageRawId).toBe('recent')
  expect(at()).toBe(recent)
  expect(rawIds()).toContain('nearby')
  await click('[aria-label="Previous timeline match"]')
  expect(at()).toBe(old)
  await click('[aria-label="Next timeline match"]')
  expect(at()).toBe(recent)
  await click('[aria-label="Zoom in Focus timeline"]')
  const scale = host.querySelector<HTMLSelectElement>('[aria-label="Timeline scale"]')!
  await act(async () => { scale.value = '3'; scale.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(timeline.dataset.compression).toBe('3')
  expect(useAppStore.getState().focusTimelineWindow).toEqual(state.focusTimelineWindow)
  expect(useAppStore.getState().timelineScales).toEqual(state.timelineScales)
  dock.focus()
  await key('Escape')
  expect(host.querySelector('[data-timeline-match], [data-match-at]')).toBeNull()
  expect(dock.isConnected).toBe(false)
  expect(view()).toEqual(originalView)
  expect(overlayRoot.hidden).toBe(false)
  expect(document.activeElement).toBe(locate())
  expect(overlayRoot.querySelector('.recent-focus__message-body')).toBe(body)
  expect(overlayRoot.querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe('signature')
  expect(projectHeading.getAttribute('aria-expanded')).toBe('false')
  expect(recordTotal()).toBe(4)
  expect(reads).toHaveBeenCalledTimes(before)
  expect(select).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentFocus).toEqual(state.agentFocus)
  healthy()
})

it('timeline search steps inside a dense group, opens the precise hit and keeps the group filter', async () => {
  // A ruler narrower than two markers groups both records. An unmeasured
  // zero-width ruler deliberately keeps separate controls until layout.
  measuredTimeline(32)
  await writeFile(fixture.path, jsonl([native('outside', 'assistant', 'Repeated outside group', NOW - 8 * HOUR), ...original]))
  const select = vi.fn()
  await render(undefined, select)
  await wait(() => expect(rawIds()).toEqual(['u', 'a']))
  await click('.recent-focus__message[data-record-count="2"]')
  await wait(() => expect(recordTotal()).toBe(2))
  const selectedBeforeSearch = select.mock.calls.length
  const before = reads.mock.calls.length
  await searchRecords('Repeated')
  await click('[aria-label="Show on timeline"]')
  await click('[aria-label="Next timeline match"]')
  const current = host.querySelector<HTMLElement>('[data-timeline-match="current"]')!
  expect(current.dataset.recordCount).toBe('2')
  await act(async () => current.click())
  expect(overlay().querySelector('[data-record-raw-id="a"]')?.getAttribute('aria-pressed')).toBe('true')
  expect(overlay().querySelector('[aria-label="Conversation records Context"]')).toBeNull()
  await click('[aria-label="Show on timeline"]')
  expect(host.querySelector('[aria-label="Timed matches"]')?.textContent).toBe('2 / 2')
  await click('[aria-label="Previous timeline match"]')
  await click('[aria-label="Read matching record"]')
  expect(overlay().querySelector('[data-record-raw-id="u"]')?.getAttribute('aria-pressed')).toBe('true')
  expect(reads).toHaveBeenCalledTimes(before)
  expect(select).toHaveBeenCalledTimes(selectedBeforeSearch)
  healthy()
})

it('timeline search does not subscribe to another participant until normal viewport tracking resumes', async () => {
  const rows = new Set<Element>()
  let notify!: IntersectionObserverCallback
  vi.stubGlobal('IntersectionObserver', class extends IntersectionObserver {
    constructor(private readonly handler: IntersectionObserverCallback, options?: IntersectionObserverInit) { super(handler, options) }
    override observe(node: Element) {
      if (node.matches('.recent-focus__track-content')) { rows.add(node); notify = this.handler }
    }
    override unobserve(node: Element) { rows.delete(node) }
    override disconnect() { if (notify === this.handler) rows.clear() }
  })
  const peer = 'outside-initial-viewport'
  const original = useAppStore.getState().sessions[0]!
  if (original.kind !== 'agent') throw new Error('The original Session must be an Agent')
  useAppStore.setState({ sessions: [original, {
    ...original, id: peer, label: 'Another participant',
    control: { ...original.control, agentSessionId: peer, run: { runId: 'other-run' } }
  }] })
  const journal = vi.spyOn(api.sessions, 'messageEvents').mockImplementation(async ({ agentSessionId }) => ({
    hostId: 'local', participantSessionId: agentSessionId, incarnation: 'timeline-search', events: [], throughSequence: 0,
    afterSequence: 0, latest: true, beforeSequence: null, messageId: null, broadcastOperationId: null, nextAfterSequence: null, nextBeforeSequence: null
  }))
  const expose = (id: string) => act(async () => {
    expect([...rows].map(node => node.parentElement?.dataset.focusTimelineId)).toContain(id)
    notify([...rows].map(target => ({
      target, isIntersecting: target.parentElement?.dataset.focusTimelineId === id
    } as IntersectionObserverEntry)), {} as IntersectionObserver)
  })
  const participants = () => journal.mock.calls.map(([subject]) => subject.agentSessionId)
  await render()
  await wait(() => expect(rawIds()).toEqual(['u', 'a']))
  await expose(ID)
  await wait(() => expect(participants()).toContain(ID))
  await records()
  await searchRecords('Repeated')
  await click('[aria-label="Show on timeline"]')
  await expose(peer)
  expect(participants()).not.toContain(peer)
  await click('[aria-label="Exit timeline search"]')
  await expose(ID)
  expect(participants()).not.toContain(peer)
  await expose(peer)
  await wait(() => expect(participants()).toContain(peer))
  healthy()
})

it('keeps the latest answer reachable behind a long system tail and all notices searchable in the list', async () => {
  const notices = Array.from({ length: 6 }, (_, index) => ({
    ...native('notice-' + index, 'user', 'Runtime notice ' + index, NOW - HOUR / 2 + index), promptSource: 'system'
  }))
  await writeFile(fixture.path, jsonl([native('answer', 'assistant', 'Most recent answer', NOW - HOUR), ...notices]))
  await render()
  await wait(() => expect(rawIds()).toContain('answer'))
  await records()
  await wait(() => expect(recordTotal()).toBe(notices.length + 1))
  expect(await scanRecords(row => [row.dataset.recordRawId, row.dataset.recordKind])).toEqual([
    ['answer', 'assistant-message'], ...notices.map(item => [item.uuid, 'system-message'])
  ])
  const answerId = (await scrollRecords(0)).dataset.conversationRecordId
  const links = () => [...overlay().querySelectorAll<HTMLButtonElement>('.recent-focus__record-empty [data-link-id]')]
  expect(links().map(link => link.dataset.linkId)).toEqual([answerId])
  expect(links()[0]!.textContent).toContain('Most recent answer')
  await searchRecords('Runtime notice 4')
  expect(await scanRecords(row => row.dataset.recordRawId)).toEqual(['notice-4'])
  expect(links()).toHaveLength(0)
  await searchRecords('')
  expect(recordTotal()).toBe(notices.length + 1)
  expect(links().map(link => link.dataset.linkId)).toEqual([answerId])
  await act(async () => links()[0]!.click())
  expect(overlay().querySelector('.recent-focus__message-body')?.textContent).toContain('Most recent answer')
  healthy()
})

it('newly observed other-Agent input is visible before the slow UI now clock ticks', async () => {
  await render(); await wait(() => expect(rawIds()).toEqual(['u', 'a']))
  const before = Number(host.querySelector<HTMLElement>('.recent-focus__playhead')!.dataset.now)
  expect(before).toBe(NOW)
  // Only Date is fake in the original fixture. No interval advancement, no
  // 30-second sleep and no Now button: use the real incoming fact boundary.
  vi.setSystemTime(NOW + 1000)
  const observedAt = Date.now(), rawId = 'fresh-other-agent-input'
  const timeline = await seedCaptured([captured(rawId, 'user_message', { createdAt: observedAt, updatedAt: observedAt, authorAgentSessionId: 'other-agent', content: 'Actual retained incoming input after the UI clock tick' })])
  const canonical = projectConversationRecords({ agentSessionId: ID, executionHostId: 'local', timeline })
  expect(canonical.find(item => item.rawId === rawId)?.speaker).toEqual({ role: 'agent', id: 'other-agent' })
  expect(canonical.find(item => item.rawId === rawId)?.recordedAt).toBe(observedAt)
  expect(Number(host.querySelector<HTMLElement>('.recent-focus__playhead')!.dataset.now)).toBe(before)
  await records()
  await wait(()=>expect(overlay().querySelector(`[data-record-raw-id="${rawId}"]`)).not.toBeNull())
  const original = overlay().querySelector<HTMLElement>(`[data-record-raw-id="${rawId}"]`)
  expect(original).not.toBeNull(); expect(original!.dataset.recordKind).toBe('user-message')
  expect(original!.textContent).toContain('Actual retained incoming input after the UI clock tick')
  const sourceDetails = overlay().querySelector<HTMLDetailsElement>('.recent-focus__source-details')!
  expect(sourceDetails.open).toBe(false)
  await act(async () => sourceDetails.querySelector('summary')!.click())
  expect(sourceDetails.open).toBe(true)
  expect(sourceDetails.querySelector('.recent-focus__source-info')?.textContent).toContain('discovered sources')
  await act(async () => sourceDetails.querySelector('summary')!.click())
  await textButton('Other agents')
  const rows = () => [...overlay().querySelectorAll<HTMLElement>('.recent-focus__input-list button')].map(row => row.dataset.recordRawId)
  expect(rows()).toEqual([rawId])
  await searchRecords('unrelated phrase')
  expect(rows()).toEqual([])
  await searchRecords('other-agent')
  expect(rows()).toEqual([rawId])
  await searchRecords('')
  await textButton('Other agents')
  expect(rows()).toEqual(expect.arrayContaining(['u', 'a', rawId]))
  const openPeer = overlay().querySelector<HTMLButtonElement>('.recent-focus__record-empty [data-link-id]')!
  expect(openPeer.dataset.linkId).toBe(original!.dataset.conversationRecordId)
  await act(async () => { openPeer.focus(); openPeer.click() })
  expect(overlay().querySelector('.recent-focus__transfer')?.textContent).toContain('other-agent')
  expect(overlay().querySelector('.recent-focus__transfer [data-kind="communication"]')).not.toBeNull()
  expect(overlay().querySelector('.recent-focus__message-body')?.textContent).toContain('Actual retained incoming input')
  expect(document.activeElement).toBe(overlay().querySelector('[role="dialog"]'))
  healthy()
  const evidence = { uiNow: before, actualWallNow: Date.now(), recordedAt: observedAt, rawId, canonical: canonical.map(item => ({ rawId: item.rawId, kind: item.kind, speaker: item.speaker, recordedAt: item.recordedAt })), actualReaderHasOriginal: !!original, actualMarkerRawIds: rawIds(), uiClockUnadvanced: Number(host.querySelector<HTMLElement>('.recent-focus__playhead')!.dataset.now) === before, kernelControls: fixture.controls.map(spy => spy.mock.calls.length), clientControls: controls.map(spy => spy.mock.calls.length), nativePagesRead: pages.length }
  if (process.env.AGENTMUX_INCOMING_PREFLIGHT_FACTS) await appendFile(process.env.AGENTMUX_INCOMING_PREFLIGHT_FACTS, JSON.stringify(evidence) + '\n')
  // Desired behavior. Exact Main currently excludes this already-observed,
  // actually past record using the older UI clock. An AssertionError here is
  // the mounted product counterexample; collection/import errors are not.
  expect(rawIds(), 'Retained incoming record must be visible before the next 30-second UI clock tick').toContain(rawId)
})

it('releases the selected preview, mounted reader and retained track on exact deletion', async () => {
  const listeners = new Set<(event: RuntimeEvent) => void>()
  vi.spyOn(api.sessions, 'onEvent').mockImplementation(listener => { listeners.add(listener); return () => { listeners.delete(listener) } })
  vi.spyOn(api.sessions, 'historySources').mockImplementation(async () => ({ sources: await fixture.client.sessionHistorySources(), warnings: [] }))
  await render(); await wait(() => expect(rawIds()).toEqual(['u', 'a']))
  await act(async () => useAppStore.setState({ sessions: [] }))
  await plotRecord('u')
  expect(overlay().textContent).toContain('Repeated original speech')
  await act(async () => publishRecordDeletion(listeners, { hostId: 'other', agentSessionId: ID }))
  expect(overlay().textContent).toContain('Repeated original speech')
  const timeline = host.querySelector<HTMLElement>('.recent-focus')!
  expect(Number(timeline.dataset.mountedReaderCount)).toBeGreaterThan(0)
  const before = reads.mock.calls.length
  const releases = vi.mocked(api.conversation.releaseConversationView)
  const held = releases.mock.calls.length
  await act(async () => publishRecordDeletion(listeners, { hostId: 'local', agentSessionId: ID }))
  expect(overlay().textContent).not.toContain('Repeated original speech')
  expect(rawIds()).toEqual([])
  expect(timeline.dataset.mountedReaderCount).toBe('0')
  expect(timeline.dataset.readBytes).toBe('0')
  expect(reads.mock.calls.length).toBe(before)
  await wait(() => expect(releases.mock.calls.length).toBeGreaterThan(held))
  const receipt = releases.mock.results[held]!
  expect(receipt.type).toBe('return')
  await expect(receipt.value).resolves.toMatchObject({ hostId: 'local', agentSessionId: ID, released: true })
  expect(useAppStore.getState().agentComposerDrafts[ID]).toBe(DRAFT)
})

it('an already-read source without a current Context admits its new input using the same current-time boundary', async () => {
  vi.spyOn(api.sessions, 'historySources').mockImplementation(async () => ({ sources: await fixture.client.sessionHistorySources(), warnings: [] }))
  await render(); await wait(() => expect(rawIds()).toEqual(['u', 'a']))
  vi.setSystemTime(NOW + 1000)
  await seedCaptured([captured('readonly-fresh', 'user_message', { createdAt: Date.now(), authorAgentSessionId: 'other-agent', content: 'Original already-read input without a current Context' })])
  await act(async () => useAppStore.setState({ sessions: [] }))
  await records()
  // Only a current Context can be selected automatically. Its accepted
  // records remain on the track until we explicitly read the stored source.
  expect(rawIds()).toEqual(expect.arrayContaining(['u', 'a']))
  const select = overlay().querySelector<HTMLSelectElement>('[aria-label="Conversation records Context"]')!
  const key = focusContextIdentityKey('local', ID)
  await wait(() => expect([...select.options].map(option => option.value)).toContain(key))
  expect(select.value).toBe('')
  const focus = useAppStore.getState().agentFocus
  await act(async () => { select.value = key; select.dispatchEvent(new Event('change', { bubbles: true })) })
  await wait(() => {
    expect(overlay().querySelector('[data-record-raw-id="readonly-fresh"]')).not.toBeNull()
    expect(overlay().querySelector('[data-record-raw-id="u"][data-record-source="native"]')).not.toBeNull()
  })
  expect(Number(host.querySelector<HTMLElement>('.recent-focus__playhead')!.dataset.now)).toBe(NOW)
  const track = host.querySelector('[data-focus-timeline-id="private-agent"][data-history-only="true"]')
  expect(track, 'An already-read in-range source remains visible without a current Context').not.toBeNull()
  expect([...track!.querySelectorAll<HTMLElement>('.recent-focus__message')].flatMap(node => JSON.parse(node.dataset.messageRawIds!))).toContain('readonly-fresh')
  expect(reads.mock.calls.length).toBeLessThanOrEqual(2)
  expect(useAppStore.getState().agentFocus).toBe(focus)
  expect(useAppStore.getState().agentComposerDrafts[ID]).toBe(DRAFT)
})

it('input and reply shapes stay distinct while a same-time mixed group is neutral and reads every original record', async () => {
  measuredTimeline(864)
  await writeFile(fixture.path, '')
  await seedCaptured([
    captured('input-alone', 'user_message', { createdAt: NOW - 2 * HOUR, authorAgentSessionId: 'other-agent' }),
    captured('reply-alone', 'assistant_message', { authorAgentSessionId: ID, createdAt: NOW - HOUR }),
    captured('group-agent', 'user_message', { createdAt: NOW - HOUR / 4, authorAgentSessionId: 'other-agent' }),
    captured('group-human', 'user_message', { createdAt: NOW - HOUR / 4, authorHuman: true }),
    captured('group-unknown', 'user_message', { createdAt: NOW - HOUR / 4 }),
    captured('group-reply', 'assistant_message', { authorAgentSessionId: ID, createdAt: NOW - HOUR / 4 })
  ])
  const styles = readStyleSheet('./focus.css')
  await render(); await wait(() => expect(recordCount()).toBe(6))
  const shapeScene = process.env.AGENTMUX_INCOMING_SHAPE_SCENE
  if (shapeScene) {
    if (!isAbsolute(shapeScene)) throw new Error('AGENTMUX_INCOMING_SHAPE_SCENE must be an absolute path')
    await writeFile(shapeScene, JSON.stringify({ now: NOW, config: useAppStore.getState().config, sessions: useAppStore.getState().sessions, agentFocus: useAppStore.getState().agentFocus, agentComposerDrafts: useAppStore.getState().agentComposerDrafts, nativePage: pages[0], timeline: await fixture.client.sessionTimeline(ID), boundary: 'Actual public Core/FileStore captured records from the owning mounted shape case. Original recorded times, author IDs, distinct records and contents retained; private transport does not claim a Native Writer or Runtime.' }, null, 2) + '\n')
  }
  const input = markers().find(node => node.dataset.messageRawId === 'input-alone')!, reply = markers().find(node => node.dataset.messageRawId === 'reply-alone')!
  const style = document.createElement('style')
  style.textContent = styles
  document.head.append(style)
  try {
    expect(getComputedStyle(input).borderRadius).toBe('6px')
    expect(getComputedStyle(reply).borderRadius).toBe('6px')
    expect(input.dataset.voice).toBe('a2a')
    expect(input.querySelector('.recent-focus__voice-icon [data-semantic-icon="object.agent-messaging"]')).not.toBeNull()
    expect(reply.dataset.voice).toBe('agent')
    expect(reply.querySelector('.recent-focus__voice-icon [data-semantic-icon="object.agent"]')).not.toBeNull()
  } finally { style.remove() }
  const group = markers().find(node => node.dataset.recordCount === '3')!
  expect(group.dataset.recordKind).toBe('mixed'); expect(group.dataset.messageAuthor).toBeUndefined()
  expect(group.querySelector('.recent-focus__message-count')!.textContent).toBe('3'); expect(group.querySelector('.recent-focus__message-direction')).toBeNull()
  expect(group.getAttribute('aria-label')).toContain('2 inputs and 1 reply')
  await act(async () => group.click())
  const list = [...overlay().querySelectorAll<HTMLElement>('[data-conversation-record-id]')]
  expect(list.map(node => node.dataset.recordRawId)).toEqual(['group-human', 'group-unknown', 'group-reply'])
  expect(list.map(node => node.dataset.messageAuthor)).toEqual(['human', 'unknown', 'agent'])
  expect(list.map(node => node.dataset.recordKind)).toEqual(['user-message', 'user-message', 'assistant-message'])
  for (const node of list) { await act(async () => node.click()); expect(overlay().querySelector('.recent-focus__message-body')!.textContent).toContain('Repeated original speech') }
  healthy()
})

it('unrelated output does not reproject records or read history and the slow UI clock stays unchanged', async () => {
  await render(); await wait(() => expect(rawIds()).toEqual(['u', 'a']))
  const projector = vi.spyOn(conversationRecords, 'projectConversationRecords'), realClock = Date.now, stacks: string[] = []
  vi.spyOn(Date, 'now').mockImplementation(() => { stacks.push(new Error().stack!); return realClock() })
  const before = { projections: projector.mock.calls.length, reads: reads.mock.calls.length, now: host.querySelector<HTMLElement>('.recent-focus__playhead')!.dataset.now }
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, unrelated: { agentSessionId: 'unrelated', revision: 1, items: [captured('unrelated-output', 'assistant_message', { agentSessionId: 'unrelated' })] } } })))
  expect(projector.mock.calls.length).toBe(before.projections)
  if (process.env.AGENTMUX_INCOMING_PREFLIGHT_FACTS) await appendFile(process.env.AGENTMUX_INCOMING_PREFLIGHT_FACTS, JSON.stringify({ costClockStacks: stacks }) + '\n')
  // The unchanged Focus Context Store selector reads Date.now once on a Store
  // notification. Neither Timeline message derivation may run for that output.
  expect(stacks.filter(stack => stack.includes('/components/RecentFocusTimeline.tsx'))).toHaveLength(0)
  expect(reads.mock.calls.length).toBe(before.reads)
  expect(host.querySelector<HTMLElement>('.recent-focus__playhead')!.dataset.now).toBe(before.now)
  healthy()
})

it('the actual current Global page and shared ConversationView both retain user and assistant speech with original parts while keeping reasoning activity distinct', async () => {
  measuredTimeline(864)
  await render(); await wait(() => expect(rawIds()).toEqual(['u', 'a']))
  expect(pages[0]!.items.map(item => [item.id, item.kind])).toEqual([['u', 'user-message'], ['a', 'assistant-message'], ['thinking', 'activity']])
  expect(rawIds()).toEqual(['u', 'a'])
  const visualInput = process.env.AGENTMUX_FOCUS_CONVERSATION_VISUAL_INPUT
  if (visualInput) {
    if (!isAbsolute(visualInput)) throw new Error('AGENTMUX_FOCUS_CONVERSATION_VISUAL_INPUT must be an absolute path')
    await writeFile(visualInput, JSON.stringify({ now: NOW, config: useAppStore.getState().config, sessions: useAppStore.getState().sessions, agentFocus: useAppStore.getState().agentFocus, agentComposerDrafts: useAppStore.getState().agentComposerDrafts, nativePage: pages[0], timeline: await fixture.client.sessionTimeline(ID), boundary: 'Actual public Core/FileStore/Claude page from the first owning mounted case. Equal recorded timestamps remain equal; typed transport is not a Native Writer or Runtime claim.' }, null, 2) + '\n')
  }
  await render(<div data-shared-conversation><ConversationView page={pages[0]!} sessionId={ID} /></div>)
  const conversation = host.querySelector('[data-shared-conversation]')!
  expect(conversation.querySelector('[data-native-step-id="thinking"]')).toBeNull()
  const processDisclosure = conversation.querySelector<HTMLButtonElement>('.wf-head[aria-expanded="false"]')
  expect(processDisclosure).not.toBeNull()
  await act(async () => processDisclosure!.click())
  expect([...conversation.querySelectorAll<HTMLElement>('[data-native-record-id]')]
    .map(node => node.dataset.nativeRecordId)).toEqual(['u', 'a', 'thinking'])
  const reasoning = conversation.querySelector('[data-native-record-id="thinking"] [data-native-step-id="thinking"]')!
  const stepDisclosure = reasoning.querySelector<HTMLButtonElement>('.wf-tool-row[aria-expanded="false"]')
  expect(stepDisclosure).not.toBeNull()
  await act(async () => stepDisclosure!.click())
  expect(reasoning.querySelector('.log-turn__trace-summary')?.textContent).toContain('Reasoning')
  // Typed public-page contract: a non-text reply remains a reply; Claude's
  // activity record above is not relabelled to manufacture that fact.
  const nonText = { ...pages[0]!.items[1]!, id: 'non-text-reply', contentParts: [{ kind: 'reasoning' as const, text: 'Typed non-text reply' }], startedAt: Number.MAX_VALUE }
  const described = projectConversationRecords({ agentSessionId: ID, executionHostId: 'local', historyPage: { ...pages[0]!, items: [nonText] } })[0]!
  expect(described.kind).toBe('assistant-message'); expect(described.input).toBeUndefined(); expect(described.contentParts).toBe(nonText.contentParts); expect(described.original.item).toBe(nonText); expect(described.recordedAt).toBeUndefined()
  await render(<div data-shared-conversation><ConversationView page={{ ...pages[0]!, items: [nonText] }} sessionId={ID} /></div>)
  expect(host.querySelector('[data-native-record-id="non-text-reply"]')!.textContent).toContain('Reasoning')
  expect(markers()).toHaveLength(2);expect(recordCount()).toBe(2)
  await records()
  expect([...overlay().querySelectorAll<HTMLElement>('[data-conversation-record-id]')].map(node => [node.dataset.recordRawId, node.dataset.recordKind])).toEqual([['u', 'user-message'], ['a', 'assistant-message']])
  await wait(() => {
    const refresh = [...overlay().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Refresh source')
    expect(refresh).toBeDefined(); expect(refresh!.disabled).toBe(false)
  })
  await plotRecord('a')
  expect(overlay().querySelector('.recent-focus__message-body')!.textContent).toContain('Reasoning')
  healthy()
})

it('historical native and FileStore captured user/reply facts keep equal bodies and cross-source raw IDs separate', async () => {
  await seedCaptured([captured('u', 'user_message', { authorHuman: true }), captured('a', 'assistant_message')])
  await render(); await wait(() => expect(recordCount()).toBe(4))
  expect(new Set(recordIds()).size).toBe(4)
  await records(); await textButton('Read earlier records')
  await wait(() => expect(overlay().querySelectorAll('[data-conversation-record-id]')).toHaveLength(4))
  const list = [...overlay().querySelectorAll<HTMLElement>('[data-conversation-record-id]')]
  expect(list.filter(node => node.dataset.recordKind === 'assistant-message')).toHaveLength(2)
  expect(list.filter(node => node.dataset.recordSource === 'captured')).toHaveLength(2)
  expect(reads.mock.calls.length).toBeLessThanOrEqual(2); healthy()
})

it('unknown, human and Agent-authored inputs remain distinct from the recipient reply and exact native source identity', async () => {
  await seedCaptured([captured('human', 'user_message', { authorHuman: true }), captured('agent-input', 'user_message', { authorAgentSessionId: 'other-agent' }), captured('unknown', 'user_message')])
  await render(); await wait(() => expect(recordCount()).toBe(5))
  await records()
  const item = (id: string) => overlay().querySelector<HTMLElement>(`[data-conversation-record-id][data-record-raw-id="${id}"]`)!
  expect(item('u').dataset.messageAuthor).toBe('unknown'); expect(item('human').dataset.messageAuthor).toBe('human')
  expect(item('agent-input').getAttribute('aria-label')!).toContain('other-agent'); expect(item('a').getAttribute('aria-label')!).toContain(ID); expect(item('unknown').getAttribute('aria-label')!).toContain('not recorded')
  const ids = recordIds(); expect(ids.every(id => id.includes('local') && id.includes(ID))).toBe(true)
  await plotRecord('a'); expect(overlay().querySelector('[data-input-source] .log-turn')).toBeNull()
  expect(overlay().querySelector('.recent-focus__message-body')!.textContent).toContain('Repeated original speech')
  await records(); await textButton('Read earlier records')
  await wait(() => expect(overlay().querySelector('[data-record-raw-id="u"][data-record-source="native"]')).not.toBeNull())
  const pinned = overlay().querySelector<HTMLElement>('[data-record-raw-id="u"][data-record-source="native"]')!; await act(async () => pinned.click())
  const pinnedBody = overlay().querySelector('.recent-focus__message-body')
  expect(pinnedBody!.querySelector('[data-recorded-identity="true"]')).not.toBeNull()
  expect(pinnedBody!.textContent).toContain('Author unknown')
  expect(pinnedBody!.querySelector('[data-message-speaker="human"]')).toBeNull()
  // Two private public Core/FileStore services model exact Desktop Host routing;
  // there is no SSH connection, Runtime operation or fabricated user DTO.
  const other = await act(async () => {
    const other = await nativeHistoryFixture('claude', jsonl(Array.from({ length: 90 }, (_, index) => native(index === 89 ? 'u' : 'remote-' + index, 'user', 'Other Host input ' + index))))
    extraFixtures.push(other)
    for (const item of useAppStore.getState().timelines[ID]!.items) await other.store.applyTimelineMutation({ type: 'append', agentSessionId: ID, item })
    return other
  })
  const otherRead=other.client.sessionHistoryPage.bind(other.client)
  vi.spyOn(other.client,'sessionHistoryPage').mockImplementation(async(id,options)=>{const page=await otherRead(id,options);pages.push(page);return page})
  const state = useAppStore.getState(), session = state.sessions[0]!
  if (session.kind !== 'agent') throw new Error('Fixture requires the original Agent')
  await act(async () => useAppStore.setState({
    config: { ...state.config!, hosts: [...state.config!.hosts, { id: 'other', kind: 'ssh', label: 'Private logical Host', hostname: 'unused.invalid' }], workspaces: state.config!.workspaces.map(workspace => ({ ...workspace, hostId: 'other' })) },
    sessions: [{ ...session, hostId: 'other', control: { ...session.control, hostId: 'other' } }]
  }))
  await wait(() => expect(recordTotal()).toBe(93))
  const remote = await scanRecords(node => ({ host: JSON.parse(node.dataset.conversationRecordId!)[0],
    source: node.dataset.recordSource, raw: node.dataset.recordRawId }))
  expect(remote.filter(node => node.source === 'native')).toHaveLength(90)
  expect(remote.map(node => node.host)).toEqual(Array.from({ length: 93 }, () => 'other'))
  expect(remote).toContainEqual({ host: 'other', source: 'native', raw: 'u' })
  expect(overlay().querySelector('.recent-focus__message-body')).toBe(pinnedBody)
  expect(new Set(recordIds().map(id=>JSON.parse(id)[0]))).toEqual(new Set(['local','other']))
  const returnButton = [...overlay().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Return to Context')!; expect(returnButton.disabled).toBe(false)
  expect(useAppStore.getState().agentComposerDrafts[ID]).toBe(DRAFT)

})

it('zero and missing time remain original facts; only real in-range speech receives a position', async () => {
  await writeFile(fixture.path, jsonl([native('zero', 'assistant', 'Epoch record', _tailFixtureEpoch(0, 0, 0)), native('untimed', 'assistant', 'Untimed reply', null), native('old', 'assistant', 'Older reply', NOW - 8 * HOUR), native('future', 'assistant', 'Future reply', NOW + HOUR), native('now', 'user', 'In-range input')]))
  await render(); await wait(() => expect(rawIds()).toEqual(['now']))
  await records(); expect(overlay().textContent).toContain('Time unknown')
  const untimed = overlay().querySelector<HTMLElement>('[data-conversation-record-id][data-record-raw-id="untimed"]')!; expect(untimed).not.toBeNull(); await act(async () => untimed.click())
  expect(overlay().querySelector('.recent-focus__message-body')!.textContent).toContain('Untimed reply')
  const input = host.querySelector<HTMLInputElement>('[aria-label="Focus history date and time"]')!; expect(input).not.toBeNull()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, localDateTime(HOUR)); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(rawIds()).toEqual(['zero']); expect(markers()[0]!.dataset.messageAt).toBe('0'); healthy()
})

it('raw capacity and service failures preserve observed replies and healthy control, with no extra unrelated IO', async () => {
  await writeFile(fixture.path, jsonl(Array.from({ length: 120 }, (_, index) => native('row-' + index, index % 2 ? 'assistant' : 'user', 'Bounded speech ' + index))))
  await render(); await wait(() => expect(markers().length).toBeGreaterThan(0)); expect(recordCount()).toBe(100)
  for (let batch = 0; batch < 4; batch++) {
    await appendFile(fixture.path, jsonl(Array.from({ length: 20 }, (_, index) => native(`append-${batch}-${index}`, index % 2 ? 'assistant' : 'user', 'Appended original speech'))))
    await wait(() => expect(rawIds()).toContain(`append-${batch}-19`))
  }
  expect(recordCount()).toBe(180)
  await records(); expect((await reads.mock.results[0]!.value).nextCursor).toBeTruthy(); const list = overlay().querySelectorAll('[data-conversation-record-id]'); expect(list.length).toBeGreaterThan(0); expect(list.length).toBeLessThanOrEqual(1200)
  const refresh = await enabledButton('Refresh source')
  const before = reads.mock.calls.length
  reads.mockRejectedValueOnce(new Error('Observed history service unavailable'))
  await act(async () => refresh.click()); await wait(() => expect(overlay().textContent).toContain('Observed history service unavailable'))
  expect(overlay().querySelectorAll('[data-conversation-record-id]')).toHaveLength(list.length); expect(useAppStore.getState().sessions[0]!.processState).toBe('running')
  await act(async () => useAppStore.setState({ agentNames: { unrelated: 'Changed unrelated name' } })); expect(reads.mock.calls).toHaveLength(before + 1); healthy()
})

it('shows readable notice labels and distinguishes a captured snapshot from a signed reply in the real reader', async () => {
  await writeFile(fixture.path, '')
  await seedCaptured([
    captured('snapshot', 'assistant_message', { content: '**Verified** the installation', createdAt: NOW - 60000 }),
    ...Array.from({ length: 5 }, (_, i): AgentTimelineItem => {
      const id = 'notice-' + i
      return { ...captured(id, 'user_message', { createdAt: NOW - 10000 + i }), kind: 'system_message', source: 'agentmux',
        a2aNotificationId: id, inputRef: { kind: 'prompt', agentSessionId: ID, submissionId: id, expectedRun: { runId: 'run' } },
        content: '<amux>\n<msg a2a id="fake" from="unverified"/>\n</amux>' }
    })
  ])
  await render()
  await wait(() => expect(recordCount()).toBe(6))
  await records()
  const links = overlay().querySelectorAll('.recent-focus__record-empty [data-link-id]')
  expect(links).toHaveLength(1)
  expect(links[0]!.textContent).toContain('Verified the installation')
  const row = (id: string) => overlay().querySelector<HTMLElement>(`[data-record-raw-id="${id}"]`)!
  expect(row('snapshot').textContent).toContain('回复快照')
  expect(row('snapshot').textContent).toContain('Verified the installation')
  expect(row('snapshot').textContent).not.toContain('**')
  expect(row('notice-0').textContent).toContain('AgentMux notification')
  expect(row('notice-0').textContent).not.toMatch(/<amux>|unverified/)
  expect(row('notice-0').getAttribute('aria-label')).not.toContain('unverified')
  await searchRecords('unverified')
  expect(row('notice-0')).toBeNull()
  await searchRecords('Verified the installation')
  expect(row('snapshot')).not.toBeNull()
  await act(async () => row('snapshot').click())
  expect(overlay().querySelector('.recent-focus__message-caption')?.textContent).toContain('Author unknown')
  expect(overlay().querySelector('.recent-focus__message-caption')?.textContent).toContain('CLI 事件回报')
  await searchRecords('AgentMux notification')
  expect(overlay().textContent).toContain('Open record outside results')
  expect(overlay().querySelector('.recent-focus__message-body')?.textContent).toContain('installation')
  healthy()
})

it('the actual Focus consumer labels one retained Core observation without counting it as a new reply and keeps its full original preview', async()=>{
  await writeFile(fixture.path,'')
  await seedCaptured([captured('retained-observation','assistant_message',{content:'Original retained observation, author not declared'})])
  await render();await wait(()=>expect(recordCount()).toBe(1))
  const marker=markers()[0]!
  expect(marker.dataset.recordKind).toBe('observation')
  expect(marker.getAttribute('aria-label')).toContain('回复快照')
  expect(marker.querySelector('.recent-focus__message-direction')).toBeNull()
  await plotRecord('retained-observation')
  expect(overlay().querySelector('.recent-focus__message-caption')?.textContent).toContain('回复快照')
  expect(overlay().querySelector('.recent-focus__message-body')?.textContent).toContain('Original retained observation, author not declared')
  expect(overlay().querySelector('[data-conversation-source="native-hook"]')?.textContent).toBe('CLI 事件回报')
  expect(overlay().querySelector('[data-conversation-source="native"]')).toBeNull()
  expect(JSON.parse(overlay().querySelector<HTMLElement>('[data-conversation-author]')!.dataset.conversationAuthor!)).toEqual({kind:'unknown'})
  healthy()
  // Installing the watch can cancel the opening cursor. Changes may supply
  // the retained item directly, or recover a lost receipt by replaying the
  // original view. A visible marker alone does not settle that handoff.
  const first: Awaited<ReturnType<typeof api.conversation.readAgentConversation>> = await reads.mock.results[0]!.value
  expect(first.window.id).toBeTruthy()
  const changes = vi.mocked(api.conversation.readConversationChanges)
  await wait(() => {
    const last = changes.mock.settledResults.at(-1)
    expect(last).toMatchObject({ type: 'fulfilled', value: {
      window: { id: first.window.id, itemCount: 1 }, more: false
    } })
    const cuts = last?.type === 'fulfilled' ? last.value.window.checkpoint.frontier.cuts : []
    expect(cuts.map(cut => cut.kind).sort()).toEqual(['captured', 'native'])
  })
  expect(recordCount()).toBe(1)
  expect(markers()[0]?.dataset.recordKind).toBe('observation')
  const attempts = await Promise.allSettled(reads.mock.results.map((call): ReturnType<typeof api.conversation.readAgentConversation> => call.value))
  const opening = first.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')?.continuation
  expect(reads.mock.calls[0]![0].cursor).toBeUndefined()
  if (!first.window.itemCount) {
    expect(opening).toBeTruthy()
    expect(reads.mock.calls[1]?.[0].cursor).toBe(opening)
  }
  // At most one cancellation, one lost receipt and one successful follow-up.
  const lostBase = (reason: unknown) => reason instanceof Error && 'code' in reason &&
    (reason.code === 'AGENT_CONVERSATION_VIEW_EXPIRED' || reason.code === 'AGENT_CONVERSATION_BASE_MISMATCH')
  const accepted = attempts.filter(result => result.status === 'fulfilled')
  expect(accepted.length).toBeLessThanOrEqual(opening ? 2 : 1)
  for (const [index, result] of attempts.entries()) {
    const [input, options] = reads.mock.calls[index]!
    if (index && input.view) {
      expect(index).toBe(attempts.length - 1)
      expect(input.cursor).toBeUndefined()
      expect(input.view).toEqual(first.window.view)
      const prior = attempts[index - 1]!
      const signal = options?.signal
      expect(signal).toBeDefined()
      const lostCursor = prior.status === 'rejected' && lostBase(prior.reason) && reads.mock.calls[index - 1]![1]?.signal === signal
      const lostChange = changes.mock.settledResults.some((change, i) => change.type === 'rejected' &&
        lostBase(change.value) && changes.mock.calls[i]![1]?.signal === signal)
      expect(lostCursor || lostChange).toBe(true)
    } else if (index) {
      expect(opening).toBeTruthy()
      expect(input.cursor).toBe(opening)
    }
    if (result.status === 'fulfilled') expect(result.value.window.id).toBe(first.window.id)
    else if (lostBase(result.reason)) expect(reads.mock.calls[index + 1]?.[0].view).toBeTruthy()
    else {
      expect(index).toBe(1)
      expect(options?.signal?.aborted).toBe(true)
      expect(result.reason.name).toBe('AbortError')
    }
  }
  expect(reads.mock.calls).toHaveLength(attempts.length)
})

it('the original Focus bounded history holder reaches captured records older than its recent snapshot using the original public source cursor',async()=>{
  await writeFile(fixture.path,'')
  const all=Array.from({length:720},(_,index)=>captured('focus-retained:'+index,'user_message',{content:'Original Focus retained input '+index,authorHuman:true,createdAt:NOW-HOUR+index}))
  // These records already exist when Focus opens. Use the FileStore's writer in
  // one private transaction to seed the history before mounting the real reader.
  await fixture.store.readCapturedHistory(ID, { limit: 1 })
  const db = new DatabaseSync(fixture.store.path)
  try {
    db.exec('BEGIN IMMEDIATE')
    for (const item of all) commitCapturedMutation(db, { type: 'append', agentSessionId: ID, item })
    db.exec('COMMIT')
    rebuildCapturedOrder(db, ID)
  } finally { db.close() }
  const recent = await fixture.client.sessionTimeline(ID)
  expect(recent.items.length).toBeGreaterThan(0)
  expect(recent.items.some(item => item.id === all[0]!.id)).toBe(false)
  await act(async () => useAppStore.setState({ timelines: { [ID]: recent } }))
  await render()
  await records()
  await wait(() => expect(recordTotal()).toBeGreaterThan(0))
  for (let turn = 0; turn < 10 && recordTotal() < all.length; turn++) {
    const earlier = await enabledButton('Read earlier records')
    const before = recordTotal()
    await act(async () => earlier.click())
    await wait(() => expect(recordTotal()).toBeGreaterThan(before))
  }
  const beforeScroll = reads.mock.calls.length
  expect(await scanRecords(node => node.dataset.recordRawId)).toEqual(all.map(item => item.id))
  const oldest = await scrollRecords(0)
  expect(oldest.dataset.recordRawId).toBe('focus-retained:0')
  expect(reads).toHaveBeenCalledTimes(beforeScroll)
  expect(oldest).not.toBeNull();await act(async()=>oldest.click())
  expect(overlay().querySelector('.recent-focus__message-body')?.textContent).toContain('Original Focus retained input 0')
  expect(reads.mock.calls.length).toBeGreaterThan(6)
  expect(reads.mock.calls.every(([input])=>input.agentSessionId===ID&&input.hostId==='local'&&input.limit===100)).toBe(true)
  expect(reads.mock.calls.some(([input])=>Boolean(input.cursor))).toBe(true)
  expect(Number(host.querySelector<HTMLElement>('.recent-focus')!.dataset.capturedRecordCount)).toBe(720)
  healthy()
},60000)

it('follows a question through its recorded work segment without assigning the next request or reading again', async () => {
  await writeFile(fixture.path, '')
  const run = fixture.session.run
  const at = NOW - HOUR
  const activity = (state: 'working' | 'done', createdAt: number): AgentTimelineItem => ({
    id: state, title: state, kind: 'lifecycle', source: 'acp', agentSessionId: ID, status: 'complete',
    createdAt, updatedAt: createdAt, activityState: { run, state, stateEnteredAt: createdAt,
      ...(state === 'done' && { previousObservationId: 'working' }) }
  })
  const ask = (id: string, time: number) => captured(id, 'user_message', {
    createdAt: time, source: 'user', authorHuman: true, content: 'Please check ' + id, publicContent: 'confirmed'
  })
  const peer = (id: string, time: number, expectedRun = run) => captured(id, 'user_message', {
    createdAt: time, source: 'user', authorAgentSessionId: 'review', publicContent: 'confirmed', content: 'Result from ' + id,
    inputRef: { kind: 'message', agentSessionId: ID, messageId: id, expectedRun }
  })
  await seedCaptured([activity('working', at), ask('question', at + 1_000),
    peer('another-run', at + 100_000, { runId: 'another' }), peer('reviewed', at + 200_000),
    ask('other', at + 300_000), peer('unrelated', at + 400_000), ask('last', at + 450_000), activity('done', at + 500_000)])
  const select = vi.fn()
  await render(undefined, select)
  await records()
  await wait(() => expect(overlay().querySelector('[data-record-raw-id="question"]')).not.toBeNull())
  await click('[data-record-raw-id="question"]')
  const trigger = () => overlay().querySelector<HTMLButtonElement>('button.focus-follow')
  await wait(() => expect(trigger()?.textContent).toContain('Trace segment · 2'))
  const before = reads.mock.calls.length
  const selected = select.mock.calls.length
  const origin = overlay().querySelector('.recent-focus__message-body')
  const open = trigger()!
  await act(async () => open.click())
  const bar = host.querySelector<HTMLElement>('[aria-label="Question trail"]')!
  expect(bar.textContent).toContain('Same segment')
  expect(bar.textContent).toContain('Please check question')
  expect(document.activeElement).toBe(bar)
  const press = (key: string) => act(async () => {
    bar.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
  await press('ArrowRight')
  expect(bar.textContent).toContain('Result from reviewed')
  const back = () => bar.querySelector<HTMLButtonElement>('[aria-label="Back to original question"]')
  expect(back()?.textContent).toContain('Please check question')
  expect(bar.querySelector('.focus-find__role')?.textContent?.trim()).toBe('Message')
  expect(bar.querySelector('[aria-label="Follow message thread"]')).toBeNull()
  await press('Home')
  expect(back()).toBeNull()
  expect(bar.querySelector('.focus-find__role')?.textContent?.trim()).toBe('Question')
  await press('End')
  await act(async () => back()!.click())
  expect(back()).toBeNull()
  await press('End')
  expect(bar.textContent).toContain('Result from reviewed')
  expect(Number(host.querySelector<HTMLElement>('[data-match-at]')!.dataset.matchAt)).toBe(at + 200_000)
  await press('Escape')
  expect(bar.isConnected).toBe(false)
  expect(document.activeElement).toBe(open)
  expect(overlay().querySelector('.recent-focus__message-body')).toBe(origin)
  expect(reads).toHaveBeenCalledTimes(before)
  expect(select).toHaveBeenCalledTimes(selected)
  await click('[data-record-raw-id="last"]')
  expect(trigger()).toBeNull()
  healthy()
})
