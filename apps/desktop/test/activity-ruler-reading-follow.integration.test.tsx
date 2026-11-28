import { processNativeRecordIds } from './helpers/conversation-process-members'
import { fixtureYear as _hygiene_fixtureYear } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, Profiler, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { appendFile, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxClient, AgentMuxFileAgentSessionStore, type AgentSessionHistoryPage, type AgentMuxStoredAgentSession, type AgentTimelineItem } from '@agentmux/core'
import { consumeConversationWindowPage } from '@agentmux/core/conversation'
import { createClientUiRoot } from './helpers/client-ui-render'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { inspectConversationConsumers } from '../src/renderer/src/lib/conversation-consumer-observation'
import { projectConversationRecords } from '@agentmux/client-ui/conversation-records'
import { activityReadingProps } from './helpers/activity-reading-props'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { conversationRulerRecords, conversationRulerWindow } from '../src/renderer/src/lib/conversation-ruler'
import { describeSpan } from '../src/renderer/src/lib/activity-ruler'

const sid = 'ruler-managed-a', native = 'ruler-native'
const processIds = ['ruler-1', 'ruler-2', 'ruler-3', 'ruler-4']
const initial = useAppStore.getState()
const start = Date.UTC(_hygiene_fixtureYear - 1, 0, 1, 0)
let container: HTMLDivElement, root: Root, home: string, client: AgentMuxClient, store: AgentMuxFileAgentSessionStore, session: AgentMuxStoredAgentSession, page: AgentSessionHistoryPage
let controls: ReturnType<typeof vi.spyOn>[]
let acceptedReadCount: number | undefined
const closes: Array<() => unknown | Promise<unknown>> = []
const readCount = () => vi.mocked(api.conversation.readAgentConversation).mock.calls.length + vi.mocked(api.conversation.readConversationChanges).mock.calls.length
class VisibleObserver {
 static instances: VisibleObserver[] = []
 targets = new Set<Element>()
 constructor(readonly callback: IntersectionObserverCallback, readonly options?: IntersectionObserverInit) { VisibleObserver.instances.push(this) }
 observe(element: Element) { this.targets.add(element) }
 unobserve(element: Element) { this.targets.delete(element) }
 disconnect() { this.targets.clear() }
 show(elements: Element[]) {
  expect(elements.length).toBeGreaterThan(0)
  for (const element of elements) expect(this.targets.has(element)).toBe(true)
  this.callback([...this.targets].map(target => ({ target, isIntersecting: elements.includes(target) }) as IntersectionObserverEntry), this as unknown as IntersectionObserver)
 }
 hideAll() {
  expect(this.targets.size).toBeGreaterThan(0)
  this.callback([...this.targets].map(target => ({ target, isIntersecting: false }) as IntersectionObserverEntry), this as unknown as IntersectionObserver)
 }
}
class MeasuringObserver {
 static instances: MeasuringObserver[] = []
 targets = new Map<Element, ResizeObserverOptions | undefined>()
 constructor(readonly callback: ResizeObserverCallback) { MeasuringObserver.instances.push(this) }
 observe(element: Element, options?: ResizeObserverOptions) { this.targets.set(element, options) }
 unobserve(element: Element) { this.targets.delete(element) }
 disconnect() { this.targets.clear() }
 measure(element: Element, width = 332, borderHeight = 14) {
  const size = { inlineSize: width, blockSize: borderHeight }
  this.callback([{ target: element, borderBoxSize: [size], contentRect: new DOMRect(0, 0, width, 14) }] as ResizeObserverEntry[], this as unknown as ResizeObserver)
 }
}
function record(n: number) {
 const user = n % 6 === 0
 return { uuid: `ruler-${n}`, type: user ? 'user' : 'assistant', sessionId: native,
  timestamp: new Date(start + n * 6 * 3_600_000).toISOString(), message: { role: user ? 'user' : 'assistant',
   content: user ? `User ${n}` : n < 5 ? [{ type: 'thinking', thinking: `Process ${n}` }] : [{ type: 'text', text: `Reply ${n}` }] } }
}
async function flush() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
function originalRef(page: AgentSessionHistoryPage, recordId: string) {
 return { hostId: 'local', agentSessionId: page.agentSessionId, source: { kind: 'native' as const, ...page.source, recordId } }
}
async function render(node: ReactNode, expected = page, sourceChanged = false, measureHeader = true) {
 if (!sourceChanged) expect(readCount()).toBe(acceptedReadCount ?? 0)
 await act(async () => root.render(node)); await flush()
 if (node !== null) await vi.waitFor(async () => {
  await flush()
  const consumer = inspectConversationConsumers({ hostId: 'local', agentSessionId: expected.agentSessionId,
   records: expected.items.map(item => originalRef(expected, item.id)) }).consumers[0]
  expect(consumer?.accepted?.membership.map(({ record, present }) => [record, present])).toEqual(expected.items.map(item =>
   [originalRef(expected, item.id), processIds.includes(item.id) ? null : true]))
  expect(consumer?.loading).toBe(false); expect(consumer?.inFlight).toBe(false); expect(consumer?.watch.binding).toBe(false)
  expect(consumer?.error).toBeNull(); expect(consumer?.sourceError).toBeNull(); expect(consumer?.observationError).toBeNull()
  expect(consumer?.dirty).toBe(false)
 }, { timeout: 3000 })
 const header = container.querySelector('.activity-ruler')
 if (measureHeader && header && !header.closest('details:not([open])')) {
  const measure = MeasuringObserver.instances.findLast(observer => observer.targets.has(header))
  if (measure) await act(async () => measure.measure(header, 332, 64))
 }
 const track = container.querySelector('.activity-ruler__track')
 if (track) {
  const measure = MeasuringObserver.instances.findLast(observer => observer.targets.has(track))
  if (measure) await act(async () => measure.measure(track))
 }
 acceptedReadCount = readCount()
}
function view(p = page, moteConversation = false) {
 return <ActivityView {...activityReadingProps({ control: { hostId: 'local', agentSessionId: p.agentSessionId },
  describeSpeaker: speaker => ({ name: speaker.role === 'agent' ? 'Execution agent' : 'Original user' }) })} moteConversation={moteConversation} />
}
function rulerRecords(agentSessionId: string, original: AgentSessionHistoryPage, items: readonly AgentTimelineItem[]) {
 // These expected references use the original FileStore's explicit Host. The
 // test never reconstructs or decodes an opaque accepted record identity.
 return conversationRulerRecords(agentSessionId, original, items, projectConversationRecords({ agentSessionId,
  historyPage: { ...original, sourceHostId: 'local' }, timeline: { agentSessionId, sourceHostId: 'local', revision: 0, items: [...items] } }))
}
function admittedParentRulerRecords(original = page, items: readonly AgentTimelineItem[] = []) {
 return rulerRecords(original.agentSessionId, original, items).filter(record => !processIds.includes(record.record.id))
}

function observer(): VisibleObserver {
 const feed = container.querySelector('.activity-feed')!
 const result = [...VisibleObserver.instances].reverse().find(item => item.options?.root === feed && item.targets.size > 0)
 expect(result).toBeDefined(); return result!
}
async function positionReadingViewport(position: 'history' | 'tail') {
 const feed = container.querySelector<HTMLDivElement>('.activity-feed')!
 const tail = feed.querySelector<HTMLElement>('[data-conversation-reading-tail]')!
 const clientHeight = 600, scrollHeight = 2400
 Object.defineProperties(feed, { clientHeight: { configurable: true, value: clientHeight }, scrollHeight: { configurable: true, value: scrollHeight } })
 vi.spyOn(tail, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, scrollHeight - feed.scrollTop, 0, 0))
 const scroll = async (top: number) => act(async () => {
  feed.scrollTop = top
  feed.dispatchEvent(new Event('scroll'))
 })
 await scroll(scrollHeight - clientHeight)
 if (position === 'history') await scroll(clientHeight)
}
function spanText() { return container.querySelector('.activity-ruler__span-range')?.textContent?.replace('→', '') }
function expectedSpan(items: ReturnType<typeof conversationRulerRecords>, visible = new Set<string>()) {
 const span = describeSpan(conversationRulerWindow(items, '24h', visible).scale)!
 return span.from + span.to
}
beforeEach(async () => {
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
 vi.stubGlobal('ResizeObserver', MeasuringObserver); MeasuringObserver.instances = []
 vi.stubGlobal('IntersectionObserver', VisibleObserver); VisibleObserver.instances = []
 Element.prototype.scrollIntoView = vi.fn()
 useAppStore.setState({ sessions: [], timelines: {}, agentNames: {} })
 home = await mkdtemp(join(tmpdir(), 'amx-ruler-follow-')); await mkdir(join(home, 'workspace'))
 const transcript = join(home, 'conversation.jsonl')
 await writeFile(transcript, Array.from({ length: 22 }, (_, n) => JSON.stringify(n === 21 ? { ...record(n), timestamp: undefined } : record(n))).join('\n') + '\n')
 store = new AgentMuxFileAgentSessionStore(join(home, 'sessions.json'))
 session = { kind: 'agent', agentSessionId: sid, providerId: 'claude', executorId: 'claude', hostId: 'local', workspacePath: join(home, 'workspace'), run: { runId: 'ruler-retained-run-a' }, retiredRuns: [], hookBindingId: 'ruler-private-hook', hookToken: 'ruler-private-token', createdAt: 1, updatedAt: 1, nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: native, transcriptPath: transcript } }
 await store.compareAndSwap(null, session); client = new AgentMuxClient({ store }); page = await client.sessionHistoryPage(sid, { limit: 30 })
 expect(page.items).toHaveLength(22)
 controls = ['connect', 'start', 'input', 'resize', 'stop', 'attach', 'status'].map(key => vi.spyOn(Reflect.get(client, 'kernel'), key).mockImplementation(() => { throw new Error('Unexpected Runtime control') }))
 await desktopConversationReadBridge({ root: home, client }, closes)
 acceptedReadCount = undefined
 container = document.createElement('div'); document.body.append(container); root = createClientUiRoot(container)
})
afterEach(async () => {
 window.getSelection()?.removeAllRanges(); await act(async () => root.unmount()); container.remove()
 try {
  expect(controls.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0, 0])
  if (acceptedReadCount !== undefined) expect(readCount()).toBe(acceptedReadCount)
 } finally {
  for (const close of closes.splice(0).reverse()) await close()
  await client.dispose(); await rm(home, { recursive: true })
  useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
 }
})
it('moves the finite overview to visible older records and keeps recent relative to latest loaded facts', async () => {
 const records = rulerRecords(sid, page, [])
 const latest = conversationRulerWindow(records, '6h')
 const old = conversationRulerWindow(records, '6h', new Set([records[0]!.id]))
 expect(old.items[0]!.record.id).toBe('ruler-0')
 expect(old.items.at(-1)!.record.id).toBe('ruler-1')
 expect(latest.items[0]!.record.id).toBe('ruler-19')
 const twelveHours = conversationRulerWindow([...records].reverse(), '12h', new Set([records[8]!.id]))
 // A time-domain filter preserves the supplied durable source order.
 expect(twelveHours.items.map(record => record.record.id)).toEqual(['ruler-10', 'ruler-9', 'ruler-8'])
 expect(conversationRulerWindow(records, '24h', new Set([records[0]!.id])).items).toHaveLength(5)
 expect(old.recentFraction).toBeGreaterThan(1)
 expect(latest.recentFraction).toBeCloseTo(5 / 6)
 expect(conversationRulerWindow(records, 'all', new Set([records[0]!.id])).items).toHaveLength(21)
 await writeFile(join(home, 'conversation.jsonl'), Array.from({ length: 21 }, (_, n) => JSON.stringify({ ...record(n), timestamp: new Date(start + n * 4 * 3_600_000).toISOString() })).join('\n') + '\n')
 const extended = await client.sessionHistoryPage(sid, { limit: 30 })
 const wide = rulerRecords(sid, extended, [])
 expect(wide.at(-1)!.recordedAt! - wide[0]!.recordedAt!).toBe(80 * 3_600_000)
 expect(conversationRulerWindow(wide, '24h', new Set([wide[0]!.id])).items.map(record => record.record.id)).toEqual(Array.from({ length: 7 }, (_, n) => `ruler-${n}`))
 expect(conversationRulerWindow(wide, '24h').items.map(record => record.record.id)).toEqual(Array.from({ length: 7 }, (_, n) => `ruler-${14 + n}`))
})
it('does not invent time when only an untimed record is visible or all times are absent', () => {
 const records = rulerRecords(sid, page, [])
 const result = conversationRulerWindow(records, '6h', new Set([records.at(-1)!.id]))
 expect(result.items.map(item => item.id)).toEqual(conversationRulerWindow(records, '6h').items.map(item => item.id))
 expect(result.untimed).toHaveLength(1)
 const unknown = records.map(({ recordedAt: _recordedAt, ...record }) => record)
 const ordinal = conversationRulerWindow(unknown, '12h', new Set([unknown[0]!.id]))
 expect(ordinal.scale.axis).toBe('ordinal'); expect(ordinal.items).toHaveLength(22); expect(ordinal.scale.readoutOf(0)).not.toHaveProperty('at')
})
it('uses current managed identity for both native and captured ruler references without changing source targets', async () => {
 const reservation = { kind: 'stop' as const, reservationId: 'retire-ruler-a', ownerId: 'ruler-fixture', ownerPid: process.pid, agentSessionId: sid, operationId: 'retire-ruler', expiresAt: Date.now() + 60000, expectedRun: session.run, stopOperation: { daemonInstance: 'no-runtime', operationKey: 'retire-ruler', runId: session.run.runId } }
 await store.reserveLifecycle(reservation); await store.commitLifecycle(reservation, null)
 const other = { ...session, agentSessionId: 'ruler-managed-b', run: { runId: 'ruler-retained-run-b' }, hookBindingId: 'ruler-private-hook-b', hookToken: 'ruler-private-token-b' }
 await store.compareAndSwap(null, other)
 const next = await client.sessionHistoryPage(other.agentSessionId, { limit: 30 })
 const observed: AgentTimelineItem = { id: 'same-observed-id', agentSessionId: sid, kind: 'user_message', source: 'user', content: 'Original captured input', title: 'Input', status: 'complete', createdAt: start, updatedAt: start }
 const before = rulerRecords(sid, page, [observed]), after = rulerRecords(other.agentSessionId, next, [{ ...observed, agentSessionId: other.agentSessionId }])
 expect(before).toHaveLength(after.length)
 expect(before.every((record, index) => record.id !== after[index]!.id)).toBe(true)
 expect(before[0]!.target).toEqual(after[0]!.target)
 await render(view()); const slider = container.querySelector('[role="slider"]')!
 await act(async () => slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))); await flush()
 expect(container.querySelector('[data-selected]')).not.toBeNull()
 await render(view(next), next); expect(container.querySelector('[data-selected]')).toBeNull()
})
it('consumes actual shell visibility while retaining original body DOM, Range and zero reading demand', async () => {
 await render(view()); await positionReadingViewport('history')
 const original = container.querySelector<HTMLElement>('[data-native-record-id="ruler-5"]')!
 expect(original).not.toBeNull(); const body = original.querySelector('.log-turn__body') ?? original
 const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT); let text: Text | null = null
 while (walker.nextNode()) if (walker.currentNode.textContent?.includes('Reply 5')) { text = walker.currentNode as Text; break }
 expect(text).not.toBeNull(); const range = document.createRange(); range.setStart(text!, 0); range.setEnd(text!, 5); window.getSelection()!.addRange(range)
 await act(async () => observer().show([original])); await flush()
 const records = admittedParentRulerRecords()
 expect(spanText()).toBe(expectedSpan(records, new Set([records.find(record => record.record.id === 'ruler-5')!.id])))
 expect(container.querySelector('[data-native-record-id="ruler-5"]')).toBe(original)
 expect(text!.isConnected).toBe(true); expect(window.getSelection()!.toString()).toBe('Reply')
 expect(container.querySelector('.activity-ruler__band')).not.toBeNull()
 expect(container.querySelector('[aria-label="History window: 24h"]')?.getAttribute('title')).toContain('reading position')
 await act(async () => observer().show([container.querySelector<HTMLElement>('[data-native-record-id="ruler-20"]')!])); await flush()
 expect(spanText()).toBe(expectedSpan(records))
 expect(original.isConnected).toBe(true); expect(window.getSelection()!.toString()).toBe('Reply')
})
it('keeps a timed original in view when the entire latest interval is offscreen at the tail', async () => {
 await render(view()); await positionReadingViewport('tail')
 const old = container.querySelector<HTMLElement>('[data-native-record-id="ruler-5"]')!
 const latest = container.querySelector<HTMLElement>('[data-native-record-id="ruler-20"]')!
 await render(view())
 const records = admittedParentRulerRecords()
 const latestSpan = expectedSpan(records)
 await act(async () => observer().show([old])); await flush()
 expect(spanText()).not.toBe(latestSpan)
 expect(spanText()).toBe(expectedSpan(records, new Set([records.find(r => r.record.id === 'ruler-5')!.id])))
 expect(container.querySelector('.activity-ruler__band')).not.toBeNull()
 expect(container.querySelector('.activity-ruler__in-view')).not.toBeNull()
 await act(async () => observer().show([latest])); await flush()
 expect(spanText()).toBe(latestSpan)
 expect(old.isConnected && latest.isConnected).toBe(true)
})
it('shows the current time range at the loaded tail even when an older message fits onscreen', async () => {
 await render(view()); await positionReadingViewport('tail')
 const old = container.querySelector<HTMLElement>('[data-native-record-id="ruler-0"]')!
 const latest = container.querySelector<HTMLElement>('[data-native-record-id="ruler-20"]')!
 await render(view())
 await act(async () => observer().show([old, latest])); await flush()
 expect(spanText()).toBe(expectedSpan(rulerRecords(sid, page, [])))
 expect(old.isConnected && latest.isConnected).toBe(true)
})
it('defaults to 24h and selects all six real menu windows without replacing the original message', async () => {
 await render(view())
 const user = container.querySelector<HTMLElement>('[data-native-record-id="ruler-0"]')!
 const body = user.querySelector('.log-turn__body') ?? user
 const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
 let text: Text | null = null
 while (walker.nextNode()) if (walker.currentNode.textContent?.includes('User 0')) { text = walker.currentNode as Text; break }
 expect(text).not.toBeNull()
 const range = document.createRange(); range.setStart(text!, 0); range.setEnd(text!, 4); window.getSelection()!.addRange(range)
 const trigger = () => container.querySelector<HTMLButtonElement>('[aria-label^="History window:"]')!
 expect(trigger().getAttribute('aria-label')).toBe('History window: 24h')
 const records = rulerRecords(sid, page, [])
 for (const preset of ['6h', '12h', '24h', '3d', '7d', 'all'] as const) {
  await act(async () => trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))); await flush()
  const options = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  expect(options.map(item => item.textContent)).toEqual(['6h reading window', '12h reading window', '24h reading window', '3d reading window', '7d reading window', 'All · bounded reading'])
  const target = options.find(item => item.textContent === (preset === 'all' ? 'All · bounded reading' : preset + ' reading window'))!
  expect(target).toBeDefined(); await act(async () => target.click()); await flush()
  expect(trigger().getAttribute('aria-label')).toBe('History window: ' + (preset === 'all' ? 'All' : preset))
  const span = describeSpan(conversationRulerWindow(records, preset).scale)!
  expect(spanText()).toBe(span.from + span.to)
  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(container.querySelector('[data-native-record-id="ruler-0"]')).toBe(user)
  expect(text!.isConnected).toBe(true); expect(window.getSelection()!.toString()).toBe('User')
 }
})

it('maps an admitted Workflow to its original steps when folded and observes the opened original', async () => {
 await render(view()); await positionReadingViewport('history')
 const group = container.querySelector<HTMLElement>('[data-conversation-process-group]')!
 const history = vi.mocked(api.conversation.readAgentConversation).mock
 const accepted = inspectConversationConsumers({ hostId: 'local', agentSessionId: sid }).consumers[0]?.accepted
 const pages: AgentConversationReadPage[] = await Promise.all([...history.results, ...vi.mocked(api.conversation.readConversationChanges).mock.results].map(result => result.value))
 const issued = pages.filter(page => page.window.id === accepted?.id && page.window.revision === accepted?.revision)
  .flatMap(page => page.items).findLast(entry => entry.kind === 'group' && entry.group.id === group.dataset.conversationProcessGroup)
 expect(issued?.kind).toBe('group')
 if (issued?.kind !== 'group') throw new Error('The accepted parent did not issue its original group')
 expect(issued.group.count).toBe(processIds.length)
 if (group.hidden) {
  await act(async () => container.querySelector<HTMLButtonElement>('.conversation-detail-summary button')!.click())
  await flush()
 }
 const head = group.querySelector<HTMLButtonElement>('.wf-head')!
 expect(head.getAttribute('aria-expanded')).toBe('false')
 expect(processNativeRecordIds(group)).toEqual([])
 expect(observer().targets.has(head)).toBe(false)
 expect(readCount()).toBe(acceptedReadCount)
 const openAt = history.calls.length
 await act(async () => head.click())
 await vi.waitFor(async () => {
  await flush()
  expect(processNativeRecordIds(group)).toEqual(processIds)
 }, { timeout: 3000 })
 const child = await history.results[openAt]!.value
 expect(history.calls.slice(openAt).map(([input]) => input)).toEqual([expect.objectContaining({
  hostId: 'local', agentSessionId: sid, processDetails: 'deferred', cursor: issued.group.read
 })])
 expect(child.window.group).toEqual({ id: issued.group.id, revision: issued.group.revision, count: processIds.length, offset: 0 })
 const assembled = consumeConversationWindowPage(child)
 expect(assembled.kind).toBe('complete')
 if (assembled.kind !== 'complete') throw new Error('The original child page did not finish')
 expect(assembled.snapshot.units.flatMap(unit => unit.records.map(record => record.reference))).toEqual(
  [...processIds].reverse().map(id => originalRef(page, id)))
 expect(group.querySelector('[data-native-step-id]')).toBeNull()
 acceptedReadCount = readCount()
 await act(async () => head.click()); await flush()
 expect(head.getAttribute('aria-expanded')).toBe('false')
 await act(async () => observer().show([head])); await flush()
 const records = rulerRecords(sid, page, []); const visible = new Set(records.filter(record => processIds.includes(record.record.id)).map(record => record.id))
 expect(spanText()).toBe(expectedSpan(records, visible))
 expect(container.querySelector('.activity-ruler__band')).not.toBeNull()
 await act(async () => head.click()); await flush(); expect(head.getAttribute('aria-expanded')).toBe('true')
 const deferred = group.querySelector<HTMLElement>('[data-deferred-process-id="ruler-4"]')!
 expect(deferred).not.toBeNull()
 const reveal = deferred.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!
 expect(reveal).not.toBeNull()
 await act(async () => reveal.click())
 // The exact detail read completes after the original shell opens.
 const step = await vi.waitFor(async () => {
  await flush()
  const record = group.querySelector<HTMLElement>('[data-native-step-id="ruler-4"]')
  expect(record).not.toBeNull()
  return record!
 }, { timeout: 3000 })
 acceptedReadCount = readCount()
 const detail = await history.results.at(-1)!.value
 const opened = assembled.snapshot.units.flatMap(unit => unit.records).find(record => record.reference?.source.recordId === 'ruler-4')!
 expect(detail.window.anchor).toEqual({ record: originalRef(page, 'ruler-4'), revision: opened.revision, frontier: child.window.checkpoint })
 const reasoning = step.querySelector<HTMLDetailsElement>('details[data-trace-kind="reasoning"]')!
 expect(reasoning).not.toBeNull()
 await act(async () => { reasoning.open = true; reasoning.dispatchEvent(new Event('toggle')) })
 expect(step.textContent).toContain('Process 4')
 await act(async () => observer().show([deferred])); await flush()
 expect(group.isConnected).toBe(true); expect(head.isConnected).toBe(true)
 expect(spanText()).toBe(expectedSpan(records, new Set([records.find(record => record.record.id === 'ruler-4')!.id])))
})

it('follows an original captured Message Tool shell without changing either source body or requesting pages', async () => {
 await store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: { id: 'captured-old-input', agentSessionId: sid, kind: 'user_message', source: 'user', sourceChannel: 'message-tool', title: 'Accepted input', status: 'complete', content: 'Original Message Tool input', createdAt: start - 3_600_000, updatedAt: start - 3_600_000 } })
 const timeline = await client.sessionTimeline(sid)
 expect(timeline.items).toHaveLength(1)
 await render(view()); await positionReadingViewport('history')
 const shell = [...container.querySelectorAll<HTMLElement>('[data-segment-key]')].find(node => node.textContent?.includes('Original Message Tool input'))!
 expect(shell).toBeDefined()
 const nativeBody = container.querySelector('[data-native-record-id="ruler-20"]')!
 await act(async () => observer().show([shell])); await flush()
 const records = admittedParentRulerRecords(page, timeline.items)
 const captured = records.find(record => record.target.kind === 'observed')!
 expect(spanText()).toBe(expectedSpan(records, new Set([captured.id])))
 expect(container.querySelector('.activity-ruler__band')).not.toBeNull()
 expect(shell.isConnected).toBe(true); expect(nativeBody.isConnected).toBe(true)
 expect(shell.textContent).toContain('Original Message Tool input')
})

it('keeps all-old final avatars historical and omits a cutoff outside the displayed time domain', async () => {
 await render(view()); await positionReadingViewport('history')
 const earlier = container.querySelector<HTMLElement>('[data-native-record-id="ruler-5"]')!
 await act(async () => observer().show([earlier])); await flush()
 const marks = [...container.querySelectorAll<HTMLElement>('.conversation-axis__mark')]
 expect(marks.length).toBeGreaterThan(1)
 expect(marks.every(mark => mark.dataset.era === 'history')).toBe(true)
 expect(container.querySelector('.conversation-ruler__cutoff')).toBeNull()
})

it('keeps a known single older record historical and untimed ordinal records unclassified', async () => {
 await writeFile(join(home, 'conversation.jsonl'), Array.from({ length: 21 }, (_, n) => JSON.stringify({ ...record(n), timestamp: new Date(start + n * 48 * 3_600_000).toISOString() })).join('\n') + '\n')
 const extended = await client.sessionHistoryPage(sid, { limit: 30 })
 await render(view(extended), extended); await positionReadingViewport('history')
 const old = container.querySelector<HTMLElement>('[data-native-record-id="ruler-0"]')!
 await act(async () => observer().show([old])); await flush()
 // Direct public window projection supplies the same zero-span, known-time domain as the actual renderer.
 const records = rulerRecords(sid, extended, [])
 const single = conversationRulerWindow(records, '6h', new Set([records[0]!.id]))
 expect(single.items).toHaveLength(1); expect(single.scale.axis).toBe('ordinal'); expect(single.recentFraction).toBe(Infinity)
 expect(container.querySelector('.conversation-ruler__cutoff')).toBeNull()
 expect(container.querySelector('.conversation-axis__mark')?.getAttribute('data-era')).toBe('history')
 await render(null)
 await writeFile(join(home, 'conversation.jsonl'), [record(0), { ...record(6), timestamp: new Date(start).toISOString() }, { ...record(20), timestamp: new Date(start + 80 * 3_600_000).toISOString() }].map(record => JSON.stringify(record)).join('\n') + '\n')
 const tied = await client.sessionHistoryPage(sid, { limit: 30 }); expect(tied.items).toHaveLength(3)
 await render(view(tied), tied); await positionReadingViewport('history')
 await act(async () => observer().show([container.querySelector<HTMLElement>('[data-native-record-id="ruler-0"]')!])); await flush()
 expect(container.querySelector('[role="slider"]')?.getAttribute('data-axis')).toBe('ordinal')
 const tiedMarks = [...container.querySelectorAll<HTMLElement>('.conversation-axis__mark')]
 expect(tiedMarks).toHaveLength(2); expect(tiedMarks.every(mark => mark.dataset.era === 'history')).toBe(true)
 await render(null)
 await writeFile(join(home, 'conversation.jsonl'), JSON.stringify({ ...record(0), timestamp: undefined }) + '\n')
 const unknown = await client.sessionHistoryPage(sid, { limit: 30 }); expect(unknown.items).toHaveLength(1)
 await render(view(unknown), unknown); expect(container.querySelector('.conversation-axis__mark')).not.toBeNull()
 expect(container.querySelector('.conversation-axis__mark')?.hasAttribute('data-era')).toBe(false)
 expect(container.querySelector('.conversation-ruler__cutoff')).toBeNull()
 expect(container.querySelector('.conversation-ruler__recent')).toBeNull()
})


it('keeps the original visible reading band during sticky-header measurement handoff', async () => {
 const geometry = vi.spyOn(Element.prototype, 'getBoundingClientRect')
 await render(view()); await positionReadingViewport('history')
 const original = container.querySelector<HTMLElement>('[data-native-record-id="ruler-5"]')!
 await act(async () => observer().show([original])); await flush()
 const before = spanText(), band = container.querySelector('.activity-ruler__band')
 const records = admittedParentRulerRecords()
 expect(band).not.toBeNull(); expect(before).toBe(expectedSpan(records, new Set([records.find(record => record.record.id === 'ruler-5')!.id])))
 const header = container.querySelector<HTMLElement>('.activity-ruler')!
 const feed = header.closest<HTMLElement>('.activity-feed')!
 const first = observer()
 expect(first.options?.rootMargin).toBe('-64px 0px 0px 0px')
 const measure = MeasuringObserver.instances.find(instance => instance.targets.has(header))!
 expect(measure).toBeDefined()
 expect(measure.targets.get(header)).toEqual({ box: 'border-box' })
 await act(async () => measure.measure(header, 332, 79.5)); await flush()
 // No replacement IO callback has arrived yet: an empty transfer placeholder is not viewport truth.
 expect(spanText()).toBe(before)
 expect(container.querySelector('.activity-ruler__band')).toBe(band)
 expect(container.querySelector('[data-native-record-id="ruler-5"]')).toBe(original)
 const resized = observer()
 expect(resized).not.toBe(first)
 expect(resized.options?.rootMargin).toBe('-80px 0px 0px 0px')
 expect(feed.style.getPropertyValue('--activity-ruler-height')).toBe('80px')
 await act(async () => measure.measure(header, 360, 80)); await flush()
 expect(observer()).toBe(resized)
 expect(geometry.mock.contexts).not.toContain(header)
 await act(async () => resized.show([container.querySelector<HTMLElement>('[data-native-record-id="ruler-20"]')!])); await flush()
 expect(spanText()).toBe(expectedSpan(rulerRecords(sid, page, [])))
})

it('observes the conversation while its reading tools are folded', async () => {
 const geometry = vi.spyOn(Element.prototype, 'getBoundingClientRect')
 await render(view(page, true)); await positionReadingViewport('history')
 const header = container.querySelector<HTMLElement>('.activity-ruler')!
 expect(header.closest('details:not([open])')).not.toBeNull()
 const original = container.querySelector<HTMLElement>('[data-native-record-id="ruler-5"]')!
 const visible = observer()
 expect(visible.options?.rootMargin).toBe('-0px 0px 0px 0px')
 await act(async () => visible.show([original])); await flush()
 expect(container.querySelector('.activity-ruler__band')).not.toBeNull()
 expect(geometry.mock.contexts).not.toContain(header)
})

it('retains visible records, body node and Range while a new native reply arrives', async () => {
 await render(view()); await positionReadingViewport('history')
 const original = container.querySelector<HTMLElement>('[data-native-record-id="ruler-5"]')!
 await act(async () => observer().show([original])); await flush()
 const before = spanText(), band = container.querySelector('.activity-ruler__band')
 expect(band).not.toBeNull()
 const action = original.querySelector<HTMLButtonElement>('button[aria-label="Copy message"]')!
 expect(action).not.toBeNull()
 await act(async () => action.focus())
 expect(document.activeElement).toBe(action)
 const walker = document.createTreeWalker(original, NodeFilter.SHOW_TEXT); let text: Text | null = null
 while (walker.nextNode()) if (walker.currentNode.textContent?.includes('Reply 5')) { text = walker.currentNode as Text; break }
 expect(text).not.toBeNull(); const range = document.createRange(); range.setStart(text!, 0); range.setEnd(text!, 5); window.getSelection()!.addRange(range)
 await appendFile(join(home, 'conversation.jsonl'), JSON.stringify(record(22)) + '\n')
 const updated = await client.sessionHistoryPage(sid, { limit: 30 }); expect(updated.items).toHaveLength(23)
 await render(view(updated), updated, true, false)
 expect(spanText()).toBe(before); expect(container.querySelector('.activity-ruler__band')).toBe(band)
 expect(observer().options?.rootMargin).toBe('-64px 0px 0px 0px')
 expect(original.closest<HTMLElement>('.activity-feed')?.style.getPropertyValue('--activity-ruler-height')).toBe('64px')
 expect(container.querySelector('[data-native-record-id="ruler-5"]')).toBe(original)
 expect(text!.isConnected).toBe(true); expect(window.getSelection()!.toString()).toBe('Reply')
 expect(document.activeElement).toBe(action)
 await act(async () => observer().show([container.querySelector<HTMLElement>('[data-native-record-id="ruler-22"]')!])); await flush()
 expect(spanText()).toBe(expectedSpan(rulerRecords(sid, updated, [])))
})

it('does not rerender the parent for an unchanged shell membership or ruler-only child mutation', async () => {
 const commits = vi.fn(); await render(<Profiler id="activity" onRender={commits}>{view()}</Profiler>)
 const user = container.querySelector<HTMLElement>('[data-native-record-id="ruler-0"]')!
 await act(async () => observer().show([user])); await flush(); const before = commits.mock.calls.length
 await act(async () => observer().show([user])); await flush()
 expect(commits.mock.calls.length).toBe(before)
 const ornament = document.createElement('span'); container.querySelector('.activity-ruler')!.append(ornament); await flush()
 expect(commits.mock.calls.length).toBe(before)
 ornament.remove(); await flush(); expect(commits.mock.calls.length).toBe(before)
})

it('discards retired viewport callbacks while honestly clearing a truly empty current viewport', async () => {
 await render(view()); await positionReadingViewport('history')
 const oldObserver = observer(), oldUser = container.querySelector<HTMLElement>('[data-native-record-id="ruler-5"]')!
 await act(async () => oldObserver.show([oldUser])); await flush()
 const reservation = { kind: 'stop' as const, reservationId: 'retire-ruler-visible-a', ownerId: 'ruler-fixture', ownerPid: process.pid,
  agentSessionId: sid, operationId: 'retire-ruler-visible', expiresAt: Date.now() + 60000, expectedRun: session.run,
  stopOperation: { daemonInstance: 'no-runtime', operationKey: 'retire-ruler-visible', runId: session.run.runId } }
 await store.reserveLifecycle(reservation); await store.commitLifecycle(reservation, null)
 const other = { ...session, agentSessionId: 'ruler-managed-other', run: { runId: 'ruler-retained-run-other' }, hookBindingId: 'ruler-hook-other', hookToken: 'ruler-token-other' }
 await store.compareAndSwap(null, other)
 const next = await client.sessionHistoryPage(other.agentSessionId, { limit: 30 }); await render(view(next), next)
 await positionReadingViewport('history')
 const currentObserver = observer(), currentUser = container.querySelector<HTMLElement>('[data-native-record-id="ruler-5"]')!
 await act(async () => currentObserver.show([currentUser])); await flush()
 const before = spanText(), band = container.querySelector('.activity-ruler__band'); expect(band).not.toBeNull()
 await act(async () => oldObserver.callback([{ target: oldUser, isIntersecting: true }] as unknown as IntersectionObserverEntry[], oldObserver as unknown as IntersectionObserver)); await flush()
 expect(spanText()).toBe(before); expect(container.querySelector('.activity-ruler__band')).toBe(band)
 await act(async () => currentObserver.hideAll()); await flush()
 expect(container.querySelector('.activity-ruler__band')).toBeNull()
 expect(spanText()).toBe(expectedSpan(rulerRecords(next.agentSessionId, next, [])))
})
