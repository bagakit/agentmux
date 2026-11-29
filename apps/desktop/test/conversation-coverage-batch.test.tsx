import { DatabaseSync } from 'node:sqlite'
import { commitCapturedMutation, readCapturedHistoryOpening, readCapturedProcessHistory } from '../../../packages/core/src/captured-history'
import { rebuildCapturedOrder } from '../../../packages/core/src/captured-history-order'
import { holdSourceOpening, type HistoryPageProvider } from '../../../packages/core/test/helpers/settled-conversation-opening'
import { jsonl, nativeHistoryFixture, seedUnrelatedHistory } from '../../../packages/core/test/fixtures/native-history-session'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { fixtureEpoch as _followupFixtureEpoch } from "../../../test/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError, type AgentSessionHistoryPage, type AgentTimelineItem } from '@agentmux/core'
import { consumeConversationWindowPage, requestRelativeConversationView, type ConversationWindowAssembly, type ConversationWindowSnapshot } from '@agentmux/core/conversation'
import { conversationPagePortFixture } from './helpers/conversation-page-port-fixture'
import { createClientUiRoot } from './helpers/client-ui-render'
import { activityReadingProps, ReadingRulerResizeObserver } from './helpers/activity-reading-props'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import { useSessionConversationWindow } from '../src/renderer/src/lib/session-conversation-window'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { inspectConversationConsumers } from '../src/renderer/src/lib/conversation-consumer-observation'
import { useConversationReadAhead } from '@agentmux/client-ui/use-conversation-read-ahead'

const closes: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  window.getSelection()?.removeAllRanges()
  const failures: unknown[] = []
  for (const close of closes.splice(0).reverse()) {
    try { await close() } catch (error) { failures.push(error) }
  }
  vi.restoreAllMocks(); vi.unstubAllGlobals()
  if (failures.length) throw new AggregateError(failures, 'Private coverage batch cleanup failed')
})
const HOUR = 3_600_000
const pause = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
const wait = (assertion: () => void) => vi.waitFor(async () => { await pause(); assertion() }, { timeout: 10000, interval: 20 })

async function fixture(options: { total?: number; timed?: boolean; step?: number; pageSize?: number; bodySize?: number; initialShort?: number;
  process?: boolean; processTurnSize?: number; processDuration?: number; messageIndices?: readonly number[];
  userIndex?: number; renderMessageActions?: () => null } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  const total = options.total ?? 1000, reference = { hostId: 'local', agentSessionId: 'original-coverage-batch' }
  const source = { providerId: 'claude', nativeSessionId: 'original-native' }
  const items: AgentSessionHistoryPage['items'] = Array.from({ length: total }, (_, index) => {
    const startedAt = 1 + index * (options.step ?? 1000)
    const kind = index === options.userIndex ? 'user-message' : options.process && !options.messageIndices?.includes(index) ? 'activity' : 'assistant-message'
    return { id: `original-${index}`, kind,
      ...(options.timed === false ? {} : { startedAt, ...(options.processDuration === undefined ? {} : { completedAt: startedAt + options.processDuration }) }),
      ...(options.processTurnSize === undefined ? {} : { turnId: `turn-${Math.floor(index / options.processTurnSize)}` }),
      contentParts: [{ kind: 'text', text: `Original body ${index}.` + 'x'.repeat(options.bodySize ?? 0) }] }
  })
  const calls: Array<{ cursor?: string; limit: number }> = []
  const gates: Array<() => void> = []
  let holdAt = -1, blocked = false
  const f = await conversationPagePortFixture(reference, source, async (_id, input = {}) => {
    const at = calls.length, limit = input.limit ?? 100
    calls.push({ ...(input.cursor ? { cursor: input.cursor } : {}), limit })
    if (at === holdAt) { blocked = true; await new Promise<void>(resolve => gates.push(resolve)) }
    const end = input.cursor ? Number(input.cursor.slice('original-page:'.length)) : total
    const size = Math.min(limit - (!input.cursor ? options.initialShort ?? 0 : 0), options.pageSize ?? limit)
    const start = Math.max(0, end - size)
    return { agentSessionId: reference.agentSessionId, source, items: items.slice(start, end), nextCursor: start ? `original-page:${start}` : null }
  })
  closes.push(f.close)
  closes.push(() => { for (const release of gates.splice(0)) release() })
  closes.push(() => expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0]))
  const transport = vi.mocked(api.conversation.readAgentConversation).getMockImplementation()!
  const packets: Array<{ complete: boolean; fragmented: boolean; entries: number; limit: number | undefined }> = []
  let wireBytes: number | undefined, openingView: string | undefined
  vi.mocked(api.conversation.readAgentConversation).mockImplementation(async (input, readOptions) => {
    const view = openingView; openingView = undefined
    const packet = await transport({ ...input, ...(wireBytes ? { maxBytes: wireBytes } : {}), ...(view ? { view } : {}) }, readOptions)
    packets.push({ complete: packet.window.complete, fragmented: packet.items.some(item => item.kind === 'fragment'), entries: packet.items.length, limit: input.limit })
    return packet
  })
  const host = document.createElement('div'); document.body.append(host)
  const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  let current!: ReturnType<typeof useSessionConversationWindow>
  const reading = { reference, identity: 'original-run', enabled: true }
  function Consumer({ duration, active }: { duration: number; active: boolean }) {
    current = useSessionConversationWindow({ ...reading, enabled: active }, () => true, duration)
    return <div>{current.page?.items.map(item => <p key={item.id} data-original={item.id}>{item.contentParts.flatMap(part => part.kind === 'text' ? [part.text] : [])}</p>)}</div>
  }
  const render = (duration = 24 * HOUR, active = true) => act(async () => root.render(<Consumer duration={duration} active={active} />))
  const activity = (visible = true) => act(async () => root.render(<ActivityView {...activityReadingProps({ control: { ...reference, run: { runId: 'original-run' } }, visible, ...(options.renderMessageActions ? { renderMessageActions: options.renderMessageActions } : {}) })} />))
  const appendCaptured = async (id: string) => {
    const item: AgentTimelineItem = { id, agentSessionId: reference.agentSessionId, kind: 'assistant_message', source: 'native-hook',
      status: 'complete', title: 'Original captured record', content: id, createdAt: _followupFixtureEpoch(0, 0, 1), updatedAt: _followupFixtureEpoch(0, 0, 1) }
    await Reflect.get(f.client, 'persistAndPublishTimeline').call(f.client, { type: 'append', agentSessionId: reference.agentSessionId, item }, { source: 'agentmux', observedAt: _followupFixtureEpoch(0, 0, 1) }, 'local')
  }
  return { ...f, reference, source, calls, packets, host, render, activity, appendCaptured, current: () => current,
    block: (at: number) => { holdAt = at; blocked = false }, blocked: () => blocked,
    release: () => { for (const release of gates.splice(0)) release() },
    fragment: (bytes: number) => { wireBytes = bytes }, replay: (view: string) => { openingView = view } }
}

async function seedCaptured(f: Awaited<ReturnType<typeof fixture>>, count: number,
  item: (index: number) => Omit<AgentTimelineItem, 'id' | 'agentSessionId' | 'createdAt' | 'updatedAt'>) {
  const { agentSessionId } = f.reference
  await f.store.readCapturedHistory(agentSessionId, { limit: 1 })
  const db = new DatabaseSync(f.store.path)
  try {
    db.exec('BEGIN IMMEDIATE')
    for (let index = 0; index < count; index++) {
      commitCapturedMutation(db, { type: 'append', agentSessionId, item: {
        ...item(index), id: `captured-${index}`, agentSessionId, createdAt: index + 1, updatedAt: index + 1
      } })
    }
    db.exec('COMMIT')
    rebuildCapturedOrder(db, agentSessionId)
  } finally { db.close() }
}

it('actual Activity stops its initial batch at three source pages and changes or repaint cannot refill it', async () => {
  const f = await fixture(), store = useAppStore.getState()
  useAppStore.setState({ agentComposerDrafts: { [f.reference.agentSessionId]: 'Unsent original draft' } })
  closes.push(() => useAppStore.setState(store, true))
  await f.activity()
  await wait(() => expect(f.host.querySelectorAll('[data-native-record-id]')).toHaveLength(300))
  await wait(() => expect(f.host.querySelector('.activity-feed__reading-action')?.getAttribute('aria-busy')).toBeNull())
  expect(f.calls).toHaveLength(3); expect(f.calls.map(call => call.limit)).toEqual([100, 100, 100])
  const row = f.host.querySelector('[data-native-record-id="original-999"]')!, text = row.querySelector('.log-turn__body p')!.firstChild!
  const range = document.createRange(); range.setStart(text, 0); range.setEnd(text, 8); window.getSelection()!.addRange(range)
  const button = f.host.querySelector<HTMLButtonElement>('.activity-feed__reading-action')!
  await wait(() => expect(button.disabled).toBe(false))
  button.focus(); expect(document.activeElement).toBe(button)
  await act(async () => f.appendCaptured('Independent source progress'))
  await wait(() => expect(f.host.textContent).toContain('Independent source progress'))
  await f.activity(); await act(async () => window.dispatchEvent(new Event('resize'))); await pause()
  expect(f.calls).toHaveLength(3); expect(f.host.querySelector('[data-native-record-id="original-999"]')).toBe(row)
  expect(window.getSelection()!.getRangeAt(0)).toBe(range); expect(range.toString()).toBe('Original')
  expect(document.activeElement).toBe(button); expect(useAppStore.getState().agentComposerDrafts[f.reference.agentSessionId]).toBe('Unsent original draft')
  window.getSelection()!.removeAllRanges()
  await act(async () => button.click())
  await wait(() => expect(f.host.querySelectorAll('[data-native-record-id]')).toHaveLength(400))
  expect(f.calls).toHaveLength(4); expect(f.calls.filter(call => !call.cursor)).toHaveLength(1)
})

it.each(['source', 'receipt'] as const)('a real lower-edge gesture replaces an Earlier read waiting on its %s', { timeout: 45_000 }, async waitingOn => {
  const f = await fixture({ total: 1800, step: HOUR })
  const previousDrafts = useAppStore.getState().agentComposerDrafts
  useAppStore.setState({ agentComposerDrafts: { ...previousDrafts, [f.reference.agentSessionId]: 'Keep the original draft' } })
  closes.push(() => useAppStore.setState({ agentComposerDrafts: previousDrafts }))
  const state = () => inspectConversationConsumers(f.reference).consumers[0]
  const visibleIds = () => [...f.host.querySelectorAll<HTMLElement>('[data-native-record-id]')].map(row => row.dataset.nativeRecordId!)
  const earlier = () => [...f.host.querySelectorAll('button')].find(button => !button.disabled && button.textContent?.trim() === 'Earlier')
  await f.activity()
  await wait(() => { expect(visibleIds()).toHaveLength(100); expect(state()?.watch.bound).toBe(true) })
  for (let index = 0; index < 12; index++) {
    const revision = state()?.accepted?.revision
    await wait(() => expect(earlier()).toBeDefined())
    await act(async () => { earlier()!.click() })
    await wait(() => {
      expect(state()!.accepted!.revision).toBeGreaterThan(revision!)
      expect(state()?.inFlight).toBe(false)
    })
  }
  const before = state()!.accepted!, newestBefore = Number(visibleIds().at(-1)?.split('-').at(-1))
  expect(newestBefore).toBeLessThan(1799)
  const transport = vi.mocked(api.conversation.readAgentConversation), read = transport.getMockImplementation()!
  // A full historical window has one independent, same-source latest preparation.
  // Neither gesture may open another position or adopt that prepared window.
  const openings = () => transport.mock.calls.flatMap(([input], index) => input.cursor || input.view ? [] : [{ input, index }])
  const started = openings()
  expect(started).toHaveLength(2)
  expect(started).toMatchObject([
    { index: 0, input: { ...f.reference, retainLatest: true } },
    { input: { ...f.reference, background: true, retainLatest: true, nativeSource: f.source } }
  ])
  expect(started[0]!.input.background).not.toBe(true)
  const initial = await transport.mock.results[0]!.value
  const prepared = await transport.mock.results[started[1]!.index]!.value
  expect(initial.window.id).toBe(before.id)
  expect(prepared.window.id).toBeTruthy()
  expect(prepared.window.id).not.toBe(before.id)
  expect(prepared.sourceHostId).toBe(before.sourceHostId)
  expect(prepared.scope.sources).toContainEqual({ kind: 'native', ...f.source })
  const prior = transport.mock.calls.findLastIndex(([input]) => !input.background)
  const { window: previous } = await transport.mock.results[prior]!.value
  expect(previous).toMatchObject({ id: before.id, revision: before.revision })
  const next = (previous.navigation.available ?? previous.navigation).newer
  expect(next).toBeTruthy()
  const delayed = Promise.withResolvers<void>()
  let earlierSignal: AbortSignal | undefined, receiptHeld = false
  if (waitingOn === 'source') f.block(f.calls.length)
  transport.mockImplementation(async (input, options) => {
    if (!earlierSignal && input.cursor && !input.background) {
      earlierSignal = options?.signal
      if (waitingOn === 'receipt') {
        const page = await read(input, options)
        receiptHeld = true
        await delayed.promise
        return page
      }
    }
    return read(input, options)
  })
  try {
    await act(async () => { earlier()!.click() })
    await wait(() => expect(waitingOn === 'source' ? f.blocked() : receiptHeld).toBe(true))
    const feed = foldedReadingGeometry(f.host)
    Object.defineProperties(feed, { scrollTop: { configurable: true, writable: true, value: 200 },
      scrollHeight: { configurable: true, value: 400 } })
    const gesture = transport.mock.calls.length
    await act(async () => feed.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 30 })))
    await wait(() => {
      expect(earlierSignal?.aborted).toBe(true)
      expect(state()?.accepted?.id).toBe(before.id)
      expect(Number(visibleIds().at(-1)?.split('-').at(-1))).toBeGreaterThan(newestBefore)
    })
    const after = visibleIds(), revision = state()!.accepted!.revision
    expect(transport.mock.calls.slice(gesture).find(([input]) => !input.background)?.[0])
      .toMatchObject({ ...f.reference, cursor: requestRelativeConversationView(next!) })
    expect(revision).toBeGreaterThan(before.revision)
    await act(async () => { f.release(); delayed.resolve() }); await pause()
    expect(state()?.accepted?.revision).toBe(revision)
    expect(visibleIds()).toEqual(after)
    expect(useAppStore.getState().agentComposerDrafts[f.reference.agentSessionId]).toBe('Keep the original draft')
    expect(openings()).toEqual(started)
    expect(f.calls.filter(call => !call.cursor)).toHaveLength(2)
  } finally { f.release(); delayed.resolve() }
})

it('range expansion starts only one three-page supplement and shrinking cancels unsent pages', async () => {
  const f = await fixture()
  await f.render(1); await wait(() => { expect(f.current().page?.items).toHaveLength(100); expect(f.current().loading).toBe(false) })
  f.block(1); await f.render(Infinity); await wait(() => expect(f.blocked()).toBe(true))
  const original = f.host.querySelector('[data-original="original-999"]')!
  await f.render(HOUR); await act(async () => f.release())
  await wait(() => { expect(f.current().page?.items).toHaveLength(200); expect(f.current().loading).toBe(false) })
  expect(f.calls).toHaveLength(2)
  await f.render(Infinity)
  await wait(() => { expect(f.current().page?.items).toHaveLength(500); expect(f.current().loading).toBe(false) })
  await f.render(Infinity); await pause()
  expect(f.calls).toHaveLength(5); expect(f.host.querySelector('[data-original="original-999"]')).toBe(original)
  expect(f.calls.filter(call => !call.cursor)).toHaveLength(1); expect(f.current().historyBoundary).toBeNull()
})

it('automatic coverage never evicts the newest records; a full window ends the batch without an error', async () => {
  // ~110 KiB bodies: three 100-record pages exceed the 32 MiB window, so an unpreserved
  // older read would slide the window and drop the newest records the reader is watching.
  const f = await fixture({ total: 1000, bodySize: 110 * 1024 })
  await f.render(Infinity)
  await wait(() => { expect(f.current().loading).toBe(false); expect(f.calls.length).toBeGreaterThanOrEqual(2) })
  await pause()
  const ids = f.current().page!.items.map(item => item.id)
  expect(ids).toContain('original-999')
  expect(f.current().hasNewer).toBe(false); expect(f.current().historical).toBe(false)
  expect(f.current().error).toBeNull(); expect(f.current().automaticReadError).toBeNull()
  // The batch ended at the budget: the reader can still go further back explicitly.
  expect(f.current().hasMore).toBe(true)
})

it('wire fragments do not spend semantic pages and untimed originals remain honest and explicitly continuable', async () => {
  const f = await fixture({ total: 8, timed: false, pageSize: 1, bodySize: 80000 })
  f.fragment(64 * 1024)
  await f.render(Infinity)
  await wait(() => { expect(f.current().page?.items).toHaveLength(3); expect(f.current().loading).toBe(false) })
  expect(f.calls).toHaveLength(3); expect(f.packets.length).toBeGreaterThan(3); expect(f.packets.some(packet => packet.fragmented)).toBe(true)
  expect(f.current().page!.items.every(item => item.startedAt === undefined)).toBe(true); expect(f.current().hasMore).toBe(true)
  await act(async () => f.current().readEarlier())
  await wait(() => { expect(f.current().page?.items).toHaveLength(4); expect(f.current().loading).toBe(false) })
  expect(f.calls).toHaveLength(4)
})

it('a failed automatic page retains its prefix and original Retry without restarting background demand', async () => {
  const f = await fixture(), read = f.client.readAgentConversation.bind(f.client)
  const requests: Array<Parameters<typeof read>[0]> = []
  let reject = true
  vi.spyOn(f.client, 'readAgentConversation').mockImplementation((input, options) => {
    requests.push(input)
    if (reject && input.cursor && input.preserveCurrent) throw new AgentMuxError('The original automatic transport page failed', 'CONTROL_UNAVAILABLE')
    return read(input, options)
  })
  const pageRequests = () => requests.filter(input => !input.view)
  await f.activity()
  const retry = () => f.host.querySelector<HTMLButtonElement>('.activity-feed__reading-action[data-read-error="true"]')
  await wait(() => { expect(retry()?.textContent).toBe('Retry loading earlier'); expect(retry()?.disabled).toBe(false) })
  expect(f.host.querySelector('button[aria-label="Earlier read details"]')).not.toBeNull()
  expect(pageRequests()).toHaveLength(2); expect(f.host.querySelectorAll('[data-native-record-id]')).toHaveLength(100)
  const row = f.host.querySelector('[data-native-record-id="original-999"]')!
  await f.activity(); await pause(); expect(pageRequests()).toHaveLength(2)
  reject = false
  await wait(() => expect(retry()?.disabled, 'The original operation must settle before its existing Retry can be clicked').toBe(false))
  await act(async () => retry()!.click())
  await wait(() => {
    const sample = inspectConversationConsumers({ ...f.reference, records: [] }).consumers[0]
    expect(f.host.querySelectorAll('[data-native-record-id]'), JSON.stringify({ calls: f.calls, requests: requests.map(input => ({ cursor: Boolean(input.cursor), limit: input.limit })),
      held: sample?.held, loading: sample?.loading, error: sample?.error, accepted: sample?.accepted?.recordCount, pending: sample?.pending?.recordCount })).toHaveLength(200)
    expect(retry()).toBeNull()
  })
  await pause()
  expect(pageRequests()[2]!.cursor).toBeTruthy()
  expect(f.calls[1]!.cursor, 'Retry reads the original physical source page even when a newer frame signs its navigation token').toBe('original-page:900')
  expect(pageRequests()).toHaveLength(f.packets.length + 1)
  expect(f.packets.filter(packet => packet.complete)).toHaveLength(2)
  expect(f.calls).toHaveLength(2)
  expect(f.host.querySelector('[data-native-record-id="original-999"]')).toBe(row)
})

it('hidden abandons automatic demand without refilling it on retained-window resume', async () => {
  const f = await fixture(); f.block(1); await f.render(Infinity)
  await wait(() => expect(f.blocked()).toBe(true))
  const displayed = f.current().page
  await f.render(Infinity, false); await act(async () => f.release())
  await pause(); expect(f.current().page).toBe(displayed); expect(f.calls).toHaveLength(2)
  await f.render(Infinity); await wait(() => expect(f.current().loading).toBe(false)); await pause()
  expect(f.calls).toHaveLength(2)
})

it.each([false, true])('cold captured readiness during Earlier preserves its original view and physical pages (captured body=%s)', async hasBody => {
  const f = await fixture({ total: 230 })
  if (hasBody) await f.appendCaptured('Saved before Activity opened')
  const capture = f.store[readCapturedHistoryOpening].bind(f.store), releaseCapture = holdSourceOpening()
  closes.push(releaseCapture.resolve)
  vi.spyOn(f.store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => {
    const first = await capture(...args)
    await releaseCapture.promise
    return first
  })
  const observe = vi.mocked(api.conversation.observeConversation), original = observe.getMockImplementation()!
  const readiness = holdSourceOpening()
  observe.mockImplementation((input, receive, options) => original(input, observation => {
    receive(observation)
    if (observation.code === 'AGENT_CONVERSATION_SOURCE_OPENING_READY') readiness.resolve()
  }, options))
  f.block(1)
  await f.activity()
  await wait(() => expect(f.blocked()).toBe(true))
  const sample = () => inspectConversationConsumers(f.reference).consumers[0]!
  const first = sample().accepted!
  expect(first.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual(['native'])
  expect(f.calls.map(call => call.cursor)).toEqual([undefined, 'original-page:130'])
  const originalRow = f.host.querySelector('[data-native-record-id="original-229"]')!
  const range = document.createRange()
  range.selectNodeContents(originalRow.querySelector('.log-turn__body p')!)
  window.getSelection()!.addRange(range)
  await act(async () => { releaseCapture.resolve(); await readiness.promise })
  await act(async () => f.release())
  await wait(() => {
    expect(f.calls.filter(call => !call.cursor), 'Earlier keeps its single native head while the captured opening joins').toHaveLength(1)
    expect(sample().accepted?.checkpoint.frontier.cuts.map(cut => cut.kind).sort()).toEqual(['captured', 'native'])
    expect(f.host.querySelectorAll('[data-native-record-id]')).toHaveLength(230)
  })
  expect(f.host.textContent?.includes('Saved before Activity opened')).toBe(hasBody)
  expect(f.calls.map(call => call.cursor)).toEqual([undefined, 'original-page:130', 'original-page:30'])
  expect(sample().accepted?.id).toBe(first.id)
  expect(sample().watch.invalidations).toBe(0)
  expect(sample().error).toBeNull()
  expect(f.host.querySelector('[data-native-record-id="original-229"]')).toBe(originalRow)
  expect(window.getSelection()!.getRangeAt(0)).toBe(range)
})

function foldedReadingGeometry(host: HTMLElement) {
  const feed = host.querySelector<HTMLElement>('.activity-feed')!
  Object.defineProperties(feed, { clientHeight: { configurable: true, value: 200 }, scrollHeight: { configurable: true, value: 200 } })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = this === feed ? 0 : this.matches('.activity-feed__reading') ? 20 : 80
    const height = this === feed ? 200 : 24
    return { x: 0, y: top, top, left: 0, bottom: top + height, right: 600, width: 600, height, toJSON() {} }
  })
  return feed
}

function controlledPaint() {
  let sequence = 0
  const pending = new Map<number, FrameRequestCallback>()
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { pending.set(++sequence, callback); return sequence })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(frame => { pending.delete(frame) })
  return (afterFrame?: () => void) => act(async () => {
    const paint = [...pending.values()]; pending.clear()
    for (const callback of paint) callback(performance.now())
    afterFrame?.()
  })
}

it('resumes unspent coverage when an unchanged catch-up starts and settles within one React commit', async () => {
  const f = await fixture({ total: 230 }), paint = controlledPaint()
  await f.render(Infinity)
  await wait(() => {
    const sample = f.current().inspect()
    expect(sample.snapshot?.window.checkpoint.frontier.cuts).toHaveLength(2)
    expect(sample).toMatchObject({ dirty: false, inFlight: false, watch: { bound: true } })
  })
  expect(f.calls).toEqual([{ limit: 100 }])
  await paint()
  const snapshot = f.current().snapshot!
  const [, notify] = vi.mocked(api.conversation.observeConversation).mock.calls.filter(([input]) => input.view).at(-1)!
  const changes = vi.mocked(api.conversation.readConversationChanges)
  const original = changes.getMockImplementation()!, complete = holdSourceOpening()
  changes.mockImplementationOnce(async (...args) => {
    const receipt = await original(...args)
    expect(receipt.update).toBe('unchanged')
    complete.resolve()
    return receipt
  })
  await act(async () => {
    notify({ ...f.reference, sourceHostId: snapshot.sourceHostId, source: snapshot.scope.sources.find(s => s.kind === 'native')!, kind: 'invalidated' })
    await paint()
    await complete.promise
  })
  expect(f.current().snapshot).toBe(snapshot)
  expect(f.calls).toHaveLength(1)
  await paint(); await paint()
  await wait(() => expect(f.calls.map(call => call.cursor)).toEqual([undefined, 'original-page:130']))
})

async function openBeforeRangeCoverage(f: Awaited<ReturnType<typeof fixture>>, recordCount = 100) {
  const paint = controlledPaint()
  await f.activity()
  await wait(() => {
    const reader = inspectConversationConsumers(f.reference).consumers[0]
    expect(reader).toMatchObject({ accepted: { recordCount }, watch: { bound: true }, inFlight: false, dirty: false })
    expect(reader?.accepted?.checkpoint.frontier.cuts.map(cut => cut.kind).sort()).toEqual(['captured', 'native'])
    expect(f.calls).toEqual([{ limit: 100 }])
  })
  return paint
}

it.each(['native', 'captured'] as const)('a short opening keeps its visible tail and reaches the %s user beyond the time coverage batch', async source => {
  const f = await fixture({ total: 550, process: true, processTurnSize: 45, step: HOUR,
    ...(source === 'native' ? { userIndex: 125 } : {}), messageIndices: [549] })
  if (source === 'captured') await seedCaptured(f, 550, index => index === 125
    ? { kind: 'user_message', source: 'user', authorHuman: true, title: 'Original input', content: 'Original body 125.', status: 'complete' }
    : { kind: 'tool_call', source: 'native-hook', toolName: 'original-tool', title: 'Captured process', status: 'complete' })
  const paint = await openBeforeRangeCoverage(f, source === 'captured' ? 200 : 100)
  foldedReadingGeometry(f.host)
  const tail = f.host.querySelector('[data-native-record-id="original-549"]')!
  expect(tail).not.toBeNull()
  expect(f.host.textContent).not.toContain('Original body 125.')
  for (const pages of [2, 3, 4, 5]) {
    await paint(); await paint()
    await wait(() => {
      expect(f.calls).toHaveLength(pages)
      expect(inspectConversationConsumers(f.reference).consumers[0]?.inFlight).toBe(false)
    })
  }
  await wait(() => expect(f.host.textContent).toContain('Original body 125.'))
  expect(f.host.querySelector('[data-native-record-id="original-549"]')).toBe(tail)
  expect(f.host.querySelector('.activity-feed__history-divider')).toBeNull()
  await paint(); await paint()
  expect(f.calls.map(call => call.cursor)).toEqual([undefined, 'original-page:450', 'original-page:350', 'original-page:250', 'original-page:150'])
})

it('a short opening stops its original demand when small pages contain only folded process records', async () => {
  const f = await fixture({ total: 251, pageSize: 4, process: true, processTurnSize: 12, timed: false })
  const paint = controlledPaint()
  await f.activity()
  await wait(() => expect(inspectConversationConsumers(f.reference).consumers[0]).toMatchObject({
    accepted: { recordCount: 4 }, watch: { bound: true }, inFlight: false, dirty: false
  }))
  foldedReadingGeometry(f.host)
  const earlier = f.host.querySelector<HTMLButtonElement>('.activity-feed__reading-action')!
  for (let pages = 2; pages <= 12; pages++) {
    await paint(); await paint()
    await wait(() => {
      expect(f.calls).toHaveLength(pages)
      expect(inspectConversationConsumers(f.reference).consumers[0]?.inFlight).toBe(false)
    })
  }
  await paint(); await paint(); await pause()
  expect(f.calls).toHaveLength(12)
  expect(earlier.disabled).toBe(false)
  expect(f.host.querySelector('.activity-feed__history-divider')).toBeNull()
})

it.each([
  { case: 'without original times', timed: false, step: 1000 },
  { case: 'whose known span already covers the range', timed: true, step: HOUR }
])('a folded native process $case stays explicitly continuable', async ({ timed, step }) => {
  const f = await fixture({ total: 250, process: true, processTurnSize: 40, timed, step })
  const paint = await openBeforeRangeCoverage(f)
  expect(f.host.querySelector('[data-conversation-process-members]')).not.toBeNull()
  await paint(); await paint()
  expect(f.calls).toEqual([{ limit: 100 }])
  const earlier = f.host.querySelector<HTMLButtonElement>('.activity-feed__reading-action')
  expect(earlier?.disabled).toBe(false)
  await act(async () => earlier!.click())
  await wait(() => expect(f.calls[1]).toEqual({ cursor: 'original-page:150', limit: 100 }))
})

it('a folded native process can extend the original history window without a time ruler', async () => {
  const f = await fixture({ total: 550, process: true, processTurnSize: 50, timed: false })
  const paint = await openBeforeRangeCoverage(f)
  await paint(); await paint()
  const accepted = () => inspectConversationConsumers(f.reference).consumers[0]?.accepted
  const originalId = accepted()?.id
  const groups = () => [...f.host.querySelectorAll<HTMLElement>('[data-conversation-process-group]')]
  const initialGroups = groups().map(group => group.dataset.conversationProcessGroup)
  expect(initialGroups).toHaveLength(2)
  expect(f.host.querySelector('[data-has-ruler]')).toBeNull()
  const trigger = f.host.querySelector<HTMLButtonElement>('[aria-label="History window: 24h"]')
  expect(trigger).not.toBeNull()
  await act(async () => {
    trigger!.focus()
    trigger!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  })
  const all = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    .find(option => option.textContent === 'All · bounded reading')
  expect(all).toBeDefined()
  await act(async () => all!.click())
  expect(f.host.querySelector('[aria-label="History window: All"]')).not.toBeNull()
  for (const recordCount of [200, 300, 400]) {
    await paint(); await paint()
    await wait(() => expect(accepted()).toMatchObject({ id: originalId, recordCount }))
  }
  await paint(); await paint()
  expect(f.calls).toEqual([{ limit: 100 }, ...[450, 350, 250].map(cursor => ({ cursor: `original-page:${cursor}`, limit: 100 }))])
  expect(vi.mocked(api.conversation.readAgentConversation).mock.calls.some(([input]) =>
    input.processDetails === 'deferred' || input.record !== undefined)).toBe(false)
  expect(groups().map(group => group.dataset.conversationProcessGroup).slice(-2)).toEqual(initialGroups)
  expect(groups().map(group => group.dataset.conversationProcessMembers)).toEqual(Array(8).fill('[]'))
  expect(f.host.querySelector('[data-has-ruler]')).toBeNull()
})

it('the real time ruler still owns one history window menu for ordinary messages', async () => {
  const f = await fixture({ total: 150, step: HOUR })
  const paint = await openBeforeRangeCoverage(f)
  await paint(); await paint()
  const newest = f.host.querySelector('[data-native-record-id="original-149"]')
  expect(newest).not.toBeNull()
  const triggers = f.host.querySelectorAll<HTMLButtonElement>('[aria-label="History window: 24h"]')
  expect(triggers).toHaveLength(1)
  expect(triggers[0]!.closest('[data-has-ruler]')).not.toBeNull()
  await act(async () => triggers[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  const shorter = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    .find(option => option.textContent === '6h reading window')
  expect(shorter).toBeDefined()
  await act(async () => shorter!.click())
  await paint(); await paint()
  expect(f.host.querySelector('[aria-label="History window: 6h"]')).not.toBeNull()
  expect(f.host.querySelector('[data-native-record-id="original-149"]')).toBe(newest)
  expect(f.calls).toEqual([{ limit: 100 }])
})

it.each(['earlier', 'newer'] as const)('a real %s gesture has priority before optional ruler coverage', async direction => {
  const f = await fixture({ total: 150 }), paint = controlledPaint()
  const inspect = vi.mocked(api.conversation.readAgentConversation)
  const sample = () => inspectConversationConsumers(f.reference).consumers[0]
  await f.activity()
  await wait(() => {
    expect(f.host.querySelector('[data-native-record-id="original-149"]')?.textContent ?? '').toContain('Original body 149')
    expect(sample()).toMatchObject({ dirty: false, inFlight: false, watch: { bound: true } })
  })
  expect(f.calls, 'A readable original first frame does not start optional work before paint').toHaveLength(1)
  await paint()
  expect(inspect.mock.calls.some(([input]) => input.preserveCurrent), 'The paint opportunity precedes the optional request').toBe(false)
  const feed = foldedReadingGeometry(f.host)
  await act(async () => feed.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: direction === 'earlier' ? -40 : 40 })))
  if (direction === 'earlier') {
    await wait(() => expect(f.host.querySelector('[data-native-record-id="original-0"]')).not.toBeNull())
    expect(inspect.mock.calls.find(([input]) => input.cursor)?.[0].preserveCurrent).toBe(true)
  }
  await paint(); await paint()
  expect(f.calls).toHaveLength(direction === 'earlier' ? 2 : 1)
  expect(inspect.mock.calls.filter(([input]) => input.preserveCurrent), 'The real action cancels unsent optional coverage').toHaveLength(direction === 'earlier' ? 1 : 0)
})

it.each(['after deferral', 'before deferral arrives', 'during physical I/O'] as const)('Earlier on a saturated Provider keeps the original page when clicked %s', async timing => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  const f = await nativeHistoryFixture('claude', jsonl(Array.from({ length: 150 }, (_, index) => ({
    type: 'assistant', sessionId: 'native-main', uuid: 'original-' + index,
    timestamp: new Date(_followupFixtureEpoch(0, 0, 1) + index * 1000).toISOString(),
    message: { role: 'assistant', content: 'Original body ' + index }
  }))))
  closes.push(f.close)
  const unrelated = await seedUnrelatedHistory(f)
  const reference = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const transport = await desktopConversationReadBridge(f, closes)
  const host = document.createElement('div'); document.body.append(host)
  const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  const physical = timing === 'during physical I/O'
  const releaseReaders = holdSourceOpening(), deliver = holdSourceOpening()
  const background: Promise<unknown>[] = []
  closes.push(async () => { deliver.resolve(); releaseReaders.resolve(); await Promise.allSettled(background) })
  const provider = f.client.providers.get('claude') as HistoryPageProvider, readPage = provider.readSessionHistoryPage.bind(provider)
  let occupied = 0, completed = 0, deferrals = 0
  const reads = vi.spyOn(provider, 'readSessionHistoryPage').mockImplementation(async input => {
    if (input.agentSessionId === unrelated) { occupied++; await releaseReaders.promise; completed++ }
    else if (input.cursor && physical) await deliver.promise
    return readPage(input)
  })
  const originalReads = () => reads.mock.calls.filter(([input]) => input.agentSessionId === reference.agentSessionId)
  const inspect = vi.mocked(api.conversation.readAgentConversation)
  inspect.mockImplementation(async (input, options) => {
    try { return await transport.readAgentConversation(input, options) }
    catch (error) {
      if ((error as { code?: string }).code === 'AGENT_CONVERSATION_BACKGROUND_DEFERRED') {
        deferrals++
        if (timing === 'before deferral arrives') await deliver.promise
      }
      throw error
    }
  })
  const paint = controlledPaint(), sample = () => inspectConversationConsumers(reference).consumers[0]
  await act(async () => root.render(<ActivityView {...activityReadingProps({ control: { ...reference, run: f.session.run } })} />))
  await wait(() => expect(sample()).toMatchObject({ accepted: { recordCount: 100 }, watch: { bound: true }, inFlight: false, dirty: false }))
  const accepted = sample()!.accepted!, latest = host.querySelector('[data-native-record-id="original-149"]')
  expect(latest).not.toBeNull()
  const before = inspect.mock.calls.length
  for (let i = 0; i < (physical ? 3 : 4); i++) {
    const read = f.client.sessionHistoryPage(unrelated, { limit: 1 })
    void read.catch(() => {})
    background.push(read)
  }
  await wait(() => expect(occupied).toBe(background.length))
  await paint(); await paint()
  await vi.waitFor(() => expect(physical ? originalReads().length : deferrals).toBe(physical ? 2 : 1), { timeout: 3000 })
  if (timing === 'after deferral') {
    await wait(() => expect(sample()?.inFlight).toBe(false))
    // Another two paint cycles would spend the remaining coverage budget on this same unissued page.
    await paint(); await paint()
    expect(deferrals).toBe(1)
  }
  expect(sample()?.accepted).toEqual(accepted)
  expect(inspect.mock.calls.slice(before).map(([input]) => input)).toEqual([
    expect.objectContaining({ background: true, preserveCurrent: true, cursor: expect.any(String) })])
  expect(originalReads()).toHaveLength(physical ? 2 : 1)
  const feed = foldedReadingGeometry(host)
  await act(async () => feed.querySelector<HTMLButtonElement>('.activity-feed__reading-action')!.click())
  if (timing !== 'after deferral') {
    expect(sample()?.directionalReadPending).toBe(true)
    expect(inspect.mock.calls.slice(before)).toHaveLength(1)
    expect(inspect.mock.calls[before]![1]?.signal?.aborted).toBe(false)
  }
  await act(async () => deliver.resolve())
  await vi.waitFor(() => expect(inspect.mock.calls.slice(before)).toHaveLength(physical ? 1 : 2), { timeout: 3000 })
  await wait(() => expect(sample()).toMatchObject({ accepted: { id: accepted.id, recordCount: 150 }, inFlight: false }))
  const requests = inspect.mock.calls.slice(before).map(([input]) => input)
  expect(requests.map(input => input.background)).toEqual(physical ? [true] : [true, undefined])
  expect(requests.at(-1)!.cursor).toBe(requests[0]!.cursor)
  expect(originalReads().map(([input]) => input.cursor)).toEqual([undefined, expect.any(String)])
  expect(host.querySelector('[data-native-record-id="original-0"]')).not.toBeNull()
  expect(host.querySelector('[data-native-record-id="original-149"]')).toBe(latest)
  expect(completed).toBe(0)
  releaseReaders.resolve()
  await Promise.all(background)
  expect(completed).toBe(background.length)
  expect(f.controls.flatMap(control => control.mock.calls)).toEqual([])
})

it.each(['after React commits', 'before React commits'] as const)('an Earlier gesture that adopted an optional full-window failure %s continues through its original cursor', async timing => {
  const f = await fixture({ total: 150 })
  const paint = timing === 'before React commits' ? controlledPaint() : null
  const read = f.client.readAgentConversation.bind(f.client), requests: Parameters<typeof read>[0][] = []
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  closes.push(release)
  vi.spyOn(f.client, 'readAgentConversation').mockImplementation(async (input, options) => {
    requests.push(input)
    if (input.preserveCurrent) {
      await held
      throw new AgentMuxError('The original retained head exceeds the optional budget', 'AGENT_CONVERSATION_WINDOW_FULL')
    }
    return read(input, options)
  })
  await f.activity()
  const reading = () => inspectConversationConsumers(f.reference).consumers[0]
  await wait(() => expect(reading()?.accepted?.recordCount).toBe(100))
  const original = f.host.querySelector('[data-native-record-id="original-149"]')!
  const feed = foldedReadingGeometry(f.host)
  const upward = () => feed.querySelector<HTMLButtonElement>('.activity-feed__reading-action')!.click()
  if (paint) {
    await wait(() => expect(reading()).toMatchObject({ dirty: false, inFlight: false, watch: { bound: true } }))
    await paint()
    await paint(() => {
      expect(reading(), 'The original Reader issues coverage before React commits its busy state').toMatchObject({ loading: false, inFlight: true })
      upward()
      expect(reading()?.directionalReadPending).toBe(true)
    })
  } else {
    await wait(() => expect(requests.filter(input => input.preserveCurrent)).toHaveLength(1))
    await act(async () => upward())
  }
  await wait(() => expect(requests.filter(input => input.preserveCurrent)).toHaveLength(1))
  expect(reading()?.directionalReadPending).toBe(true)
  expect(requests.filter(input => input.cursor)).toHaveLength(1)
  await act(async () => release())
  await wait(() => {
    expect(f.host.querySelector('[data-native-record-id="original-0"]'), 'The original Earlier page reached the viewport after the optional budget refusal').not.toBeNull()
    expect(reading()?.directionalReadPending).toBe(false)
  })
  const continuation = requests.filter(input => input.cursor)
  expect(continuation).toHaveLength(2)
  expect(continuation[0]!.background).toBe(true)
  expect(continuation[1]!.background).toBeUndefined()
  expect(continuation[1]).toMatchObject({ cursor: continuation[0]!.cursor })
  expect(continuation[1]!.preserveCurrent).toBeUndefined()
  expect(f.host.querySelector('[data-native-record-id="original-149"]')).toBe(original)
})

it.each(['coverage', 'user direction'] as const)('live invalidation respects who owns a completed Earlier reply held during %s', async owner => {
  const f = await fixture({ total: 230 })
  const read = vi.mocked(api.conversation.readAgentConversation), original = read.getMockImplementation()!
  const sample = () => inspectConversationConsumers(f.reference).consumers[0]!
  let hold!: () => void, completedCoverage = 0, signal: AbortSignal | undefined
  const held = new Promise<void>(resolve => { hold = resolve })
  let releaseEpoch!: () => void, reopening = false, openingCursor: string | undefined
  const epoch = new Promise<void>(resolve => { releaseEpoch = resolve })
  closes.push(hold, releaseEpoch)
  const readCaptured = f.store.readCapturedHistory.bind(f.store)
  vi.spyOn(f.store, 'readCapturedHistory').mockImplementation(async (...args) => {
    if (reopening) await epoch
    return readCaptured(...args)
  })
  read.mockImplementation(async (...args) => {
    const reopenedHead = !!args[0].nativeSource && !args[0].cursor && !args[0].view
    if (reopenedHead) reopening = true
    const page = await original(...args)
    if (reopenedHead) {
      openingCursor = page.coverage.find(row => row.source.kind === 'captured')?.gaps.find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')?.continuation
      releaseEpoch()
    }
    if (args[0].preserveCurrent && page.window.complete) {
      completedCoverage++
      if (completedCoverage === 1) { signal = args[1]?.signal; await held }
    }
    return page
  })
  const paint = await openBeforeRangeCoverage(f)
  await paint(); await paint()
  await wait(() => {
    expect(completedCoverage).toBe(1)
    expect(sample()).toMatchObject({ accepted: { recordCount: 100 }, watch: { bound: true } })
  })
  expect(signal?.aborted).toBe(false)
  const accepted = sample().accepted!, heldCalls = read.mock.calls.length
  if (owner === 'user direction') {
    const feed = foldedReadingGeometry(f.host)
    await act(async () => feed.querySelector<HTMLButtonElement>('.activity-feed__reading-action')!.click())
    expect(sample().directionalReadPending).toBe(true)
    expect(read.mock.calls).toHaveLength(heldCalls)
  }
  await act(async () => f.appendCaptured('Original independent append'))
  if (owner === 'user direction') {
    await wait(() => expect(sample().dirty).toBe(true))
    expect(signal?.aborted, 'A true source invalidation cannot supersede the adopted user direction').toBe(false)
    expect(read.mock.calls).toHaveLength(heldCalls)
    await act(async () => hold())
    await wait(() => { expect(f.host.textContent).toContain('Original independent append'); expect(sample().inFlight).toBe(false) })
    expect(sample().accepted?.id).toBe(accepted.id)
    expect(f.host.querySelector('[data-native-record-id="original-0"]')).not.toBeNull()
    expect(completedCoverage, 'The adopted page and its automatic continuation both preserve the read window').toBe(2)
    expect(f.calls.map(({ cursor }) => cursor)).toEqual([undefined, 'original-page:130', 'original-page:30'])
  } else {
    await wait(() => expect(f.host.textContent).toContain('Original independent append'))
    expect(signal?.aborted).toBe(true)
    expect(openingCursor).toBeTruthy()
    expect(read.mock.calls.some(([input]) => input.cursor === openingCursor)).toBe(true)
    expect(sample().error).toBeNull()
    expect(sample().accepted?.id).not.toBe(accepted.id)
    await act(async () => hold())
  }
})

function captureOriginalWindow() {
  const read = vi.mocked(api.conversation.readAgentConversation), original = read.getMockImplementation()!
  const changes = vi.mocked(api.conversation.readConversationChanges), originalChanges = changes.getMockImplementation()!
  let displayed: Awaited<ReturnType<typeof original>> | undefined
  read.mockImplementation(async (...args) => {
    const page = await original(...args)
    if (page.window.complete) displayed = page
    return page
  })
  changes.mockImplementation(async (...args) => {
    const page = await originalChanges(...args)
    if (page.window.complete) displayed = page
    return page
  })
  return { read, originalChanges, displayed: () => displayed }
}

it('recovers the original view after an undisplayed revision and continues the upward demand', async () => {
  const f = await fixture({ total: 320, timed: false })
  const { read, originalChanges, displayed } = captureOriginalWindow()
  const sample = () => inspectConversationConsumers(f.reference).consumers[0]!
  await f.activity()
  await wait(() => {
    expect(sample()).toMatchObject({ accepted: { recordCount: 100 }, loading: false, dirty: false, watch: { bound: true } })
    expect(displayed()?.window.id).toBe(sample().accepted?.id)
    expect(displayed()?.window.revision).toBe(sample().accepted?.revision)
  })
  const accepted = displayed()!, originalTail = f.host.querySelector('[data-native-record-id="original-319"]')!
  const originalView = accepted.window.view!
  const nativeStart = f.calls.length
  expect(originalView).toBeTruthy()
  expect(originalTail).not.toBeNull()
  const selectedBody = originalTail.querySelector('.log-turn__body')!
  const range = document.createRange(), selection = window.getSelection()!
  range.selectNodeContents(selectedBody); selection.addRange(range)

  // Core commits a same-view update whose final receipt never reaches this consumer.
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.reference.agentSessionId, item: {
    id: 'undisplayed-captured', agentSessionId: f.reference.agentSessionId, kind: 'user_message', source: 'user',
    status: 'complete', title: 'Original input', content: 'Original input at the advanced cut', createdAt: 1, updatedAt: 1
  } })
  const update = { ...f.reference, view: originalView, checkpoint: accepted.window.checkpoint, limit: 100,
    maxBytes: 4 * 1024 * 1024, ...(accepted.processDetails ? { processDetails: accepted.processDetails } : {}) }
  let advanced = await originalChanges(update)
  while (!advanced.window.complete) advanced = await originalChanges({ ...update, cursor: advanced.nextCursor! })
  expect(advanced.window.id).toBe(accepted.window.id)
  expect(advanced.window.revision).toBeGreaterThan(accepted.window.revision)
  expect(sample().accepted?.revision).toBe(accepted.window.revision)

  const transportStart = read.mock.calls.length
  const feed = foldedReadingGeometry(f.host)
  await act(async () => feed.querySelector<HTMLButtonElement>('.activity-feed__reading-action')!.click())
  await wait(() => {
    expect(sample()).toMatchObject({ accepted: { id: accepted.window.id }, loading: false, error: null })
    expect(f.host.querySelector('[data-native-record-id="original-0"]')?.textContent ?? '').toContain('Original body 0.')
  })
  const reads = read.mock.calls.slice(transportStart).map(([query]) => query)
  expect(reads[0]?.cursor).toBeTruthy()
  expect(reads.filter(query => query.view && !query.cursor).map(query => query.view)).toEqual([originalView])
  expect(reads.every(query => query.view || query.cursor)).toBe(true)
  expect(f.host.querySelector('[data-native-record-id="original-319"]')).toBe(originalTail)
  expect(selection.getRangeAt(0)).toBe(range)
  expect(selection.toString()).toContain('Original body 319.')
  expect(f.calls.slice(nativeStart).map(({ cursor }) => cursor)).toEqual(['original-page:220', 'original-page:120', 'original-page:20'])
})

it('uses the original source when the latest button recovers a released reading window', async () => {
  const f = await fixture({ total: 320, timed: false })
  const { read, displayed } = captureOriginalWindow()
  const sample = () => inspectConversationConsumers(f.reference).consumers[0]!
  await f.activity()
  await wait(() => {
    expect(sample()).toMatchObject({ accepted: { recordCount: 100 }, loading: false, dirty: false, watch: { bound: true } })
    expect(displayed()?.window.id).toBe(sample().accepted?.id)
  })
  const accepted = displayed()!, previous = f.host.querySelector('[data-native-record-id="original-319"]')
  expect(previous?.textContent).toContain('Original body 319.')
  await api.conversation.releaseConversationView({ ...f.reference, view: accepted.window.view! })
  const feed = foldedReadingGeometry(f.host)
  await act(async () => feed.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -40 })))
  await wait(() => expect(sample()).toMatchObject({ error: { code: 'AGENT_CONVERSATION_VIEW_EXPIRED' }, loading: false }))
  expect(f.host.querySelector('[data-native-record-id="original-319"]')).toBe(previous)
  const start = read.mock.calls.length
  const disclosure = f.host.querySelector<HTMLButtonElement>('.activity-feed__reading-service .service-disclosure__trigger')
  if (disclosure) await act(async () => disclosure.click())
  const current = [...f.host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '读取当前记录')
  expect(current).toBeDefined()
  expect(current!.disabled).toBe(false)
  await act(async () => current!.click())
  await wait(() => {
    expect(sample().accepted?.id).toBeTruthy()
    expect(sample().accepted?.id).not.toBe(accepted.window.id)
    expect(sample()).toMatchObject({ error: null, loading: false })
    expect(f.host.querySelector('[data-native-record-id="original-319"]')?.textContent).toContain('Original body 319.')
  })
  expect(read.mock.calls[start]?.[0].nativeSource).toEqual(f.source)
})

it.each([false, true])('an upward wheel fills a short opening with original earlier messages (selection %s)', async selected => {
  const f = await fixture({ total: 12, pageSize: 3, step: 48 * HOUR })
  await f.activity()
  const consumer = () => inspectConversationConsumers(f.reference).consumers[0]
  const rows = () => [...f.host.querySelectorAll<HTMLElement>('[data-native-record-id]')]
  await wait(() => { expect(rows()).toHaveLength(3); expect(consumer()?.loading).toBe(false) })
  const feed = f.host.querySelector<HTMLElement>('.activity-feed')!
  const tail = feed.querySelector<HTMLElement>('[data-conversation-reading-tail]')!
  const original = rows()[0]!, text = original.querySelector('.log-turn__body p')!.firstChild!
  const range = document.createRange()
  if (selected) { range.selectNodeContents(text); window.getSelection()!.addRange(range) }

  // happy-dom has no layout. Measure the mounted originals in DOM order, including any
  // explicit flow height below the content, and clamp the scroll as a browser would.
  const header = 42, rowHeight = 80, height = 700
  const end = () => header + rowHeight * rows().length
  const extent = () => {
    let pixels = end()
    for (let next = tail.nextElementSibling; next instanceof HTMLElement; next = next.nextElementSibling)
      pixels += Number.parseFloat(next.style.height) || 0
    return Math.max(height, pixels)
  }
  let top = 0
  Object.defineProperties(feed, {
    clientHeight: { configurable: true, value: height }, scrollHeight: { configurable: true, get: extent },
    scrollTop: { configurable: true, get: () => top, set(value: number) {
      const next = Math.max(0, Math.min(value, extent() - height))
      if (top !== next) { top = next; queueMicrotask(() => feed.dispatchEvent(new Event('scroll'))) }
    } }
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === feed) return new DOMRect(0, 0, 900, height)
    if (this === tail || (tail.compareDocumentPosition(this) & Node.DOCUMENT_POSITION_FOLLOWING) && this.parentElement === feed)
      return new DOMRect(0, end() - top, 900, Number.parseFloat(this.style.height) || 0)
    if (this.matches('.activity-feed__reading')) return new DOMRect(0, -top, 900, header)
    const row = this.closest<HTMLElement>('[data-native-record-id]') ?? this.querySelector<HTMLElement>('[data-native-record-id]')
    const index = row ? rows().indexOf(row) : -1
    return new DOMRect(0, index < 0 ? -3000 : header + index * rowHeight - top, 900, index < 0 ? 0 : rowHeight)
  })
  expect(end()).toBeLessThan(height / 2)
  await act(async () => feed.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -120 })))
  await wait(() => { expect(consumer()?.accepted?.recordCount).toBe(12); expect(consumer()?.loading).toBe(false) })
  expect(rows().map(row => row.dataset.nativeRecordId)).toEqual(Array.from({ length: 12 }, (_, n) => 'original-' + n))
  expect(f.calls).toHaveLength(4)
  expect(end()).toBeGreaterThan(height)
  expect(tail.getBoundingClientRect().top).toBeGreaterThanOrEqual(height)
  expect(rows()[9]).toBe(original)
  if (selected) {
    expect(window.getSelection()!.getRangeAt(0)).toBe(range)
    expect(range.toString()).toBe('Original body 9.')
    expect(original.getBoundingClientRect().bottom).toBeGreaterThan(0)
    expect(original.getBoundingClientRect().top).toBeLessThan(height)
  }
})

// The first historical position starts a separate current preparation. Resolve
// its real source pages before counting the gesture's requests. Tests may hold
// just the last receipt so the original position still owns the return cursor.
async function openFoldedHistory(f: Awaited<ReturnType<typeof fixture>>, holdPreparation = false) {
  const state = () => inspectConversationConsumers(f.reference).consumers[0]!
  const original = (n: number) => f.host.querySelector<HTMLElement>(`[data-native-record-id="original-${n}"]`)
  await f.activity()
  await wait(() => { expect(f.calls).toHaveLength(3); expect(state().loading).toBe(false) })
  const feed = foldedReadingGeometry(f.host)
  const earlier = async () => {
    const control = () => feed.querySelector('.activity-feed__earlier-label')?.closest('button')
    await wait(() => {
      expect(state()).toMatchObject({ loading: false, inFlight: false, dirty: false, watch: { bound: true } })
      expect(state().accepted?.checkpoint.frontier.cuts).toHaveLength(2)
      expect(control()?.disabled).toBe(false)
      expect(control()?.getAttribute('aria-busy')).toBeNull()
    })
    await act(async () => control()!.click())
  }
  await earlier()
  await wait(() => { expect(state().accepted?.recordCount).toBe(1200); expect(state().loading).toBe(false) })
  expect(original(1295)?.textContent).toContain('Original body 1295.')
  const transport = vi.mocked(api.conversation.readAgentConversation), read = transport.getMockImplementation()!
  const delivery = Promise.withResolvers<void>()
  let prepared: Awaited<ReturnType<typeof read>> | undefined, retained: string | undefined
  closes.push(() => delivery.resolve())
  transport.mockImplementation(async (input, options) => {
    const page = await read(input, options)
    if (page.window.navigation.latest) retained = page.window.navigation.latest
    if (input.background && input.retainLatest && input.nativeSource && page.window.complete &&
        page.window.checkpoint.frontier.cuts.length === 2) {
      prepared = page
      if (holdPreparation) await delivery.promise
    }
    return page
  })
  await earlier()
  await wait(() => { expect(original(25)).not.toBeNull(); expect(original(1295)).toBeNull(); expect(state().loading).toBe(false) })
  const history = state().accepted!
  await wait(() => expect(prepared?.window.complete).toBe(true))
  expect(prepared).toMatchObject({ ...f.reference, sourceHostId: history.sourceHostId })
  expect(prepared!.scope).toEqual(history.scope)
  expect(prepared!.window.id).not.toBe(history.id)
  expect(retained).toBeTruthy()
  return { feed, history, transport, preparedId: prepared!.window.id, retained, deliver: delivery.resolve }
}

it.each(['none', 'retained selection', 'evicted selection', 'evicted focus'] as const)(
  'sliding history shows newer originals while protecting %s', async protection => {
    const f = await fixture({ total: 1300, process: true, messageIndices: [25, 99, 450, 598, 647, 1295] })
    const state = () => inspectConversationConsumers(f.reference).consumers[0]!
    const message = (n: number) => f.host.querySelector<HTMLElement>(`[data-native-record-id="original-${n}"]`)
    const { feed, history: before, transport: inspect } = await openFoldedHistory(f)
    const wheel = (deltaY: number) => act(async () => feed.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY })))
    const retained = message(647)!
    const discarded = message(25)!
    const requests = inspect.mock.calls.length
    const tail = feed.querySelector<HTMLElement>('[data-conversation-reading-tail]')!
    const tailRect = tail.getBoundingClientRect()
    const head = feed.querySelector<HTMLElement>('.activity-feed__reading')!
    const headRect = head.getBoundingClientRect()
    vi.spyOn(head, 'getBoundingClientRect').mockImplementation(() =>
      ({ ...headRect, top: headRect.top - feed.scrollTop, bottom: headRect.bottom - feed.scrollTop }))
    let tailTop = 380
    vi.spyOn(tail, 'getBoundingClientRect').mockImplementation(() => ({ ...tailRect, top: tailTop }))
    Object.defineProperty(feed, 'scrollHeight', { configurable: true, value: 580 })
    feed.scrollTop = 200
    await wheel(1)
    await wait(() => {
      expect(inspect.mock.calls[requests]?.[0].preserveCurrent).toBe(true)
      expect(state().loading).toBe(false)
      expect(state().error?.code).toBe('AGENT_CONVERSATION_WINDOW_FULL')
    })
    expect(state().accepted?.revision).toBe(before.revision)
    expect(message(25)).toBe(discarded)
    await f.activity(); await pause()
    expect(inspect.mock.calls).toHaveLength(requests + 1)
    tailTop = 200
    feed.scrollTop = 0
    await wheel(1)
    expect(inspect.mock.calls).toHaveLength(requests + 1)
    const range = document.createRange()
    const control = discarded.querySelector<HTMLElement>('summary, button')
    if (protection.endsWith('selection')) {
      range.selectNodeContents((protection === 'retained selection' ? retained : discarded).querySelector('.log-turn__body p')!)
      window.getSelection()!.addRange(range)
      await act(async () => document.dispatchEvent(new Event('selectionchange')))
    } else if (protection === 'evicted focus') {
      expect(control).not.toBeNull()
      control!.focus()
      expect(document.activeElement).toBe(control)
    }
    const completed = f.packets.filter(packet => packet.complete).length
    Object.defineProperty(feed, 'scrollHeight', { configurable: true, value: 500 })
    feed.scrollTop = 300
    await wheel(1)
    if (protection.startsWith('evicted')) {
      await wait(() => { expect(state().held).toBe(true); expect(state().pending?.revision).toBeGreaterThan(before.revision) })
      expect(state().accepted?.revision).toBe(before.revision)
      expect(message(25)).toBe(discarded)
      if (protection === 'evicted selection') {
        expect(window.getSelection()!.getRangeAt(0)).toBe(range)
        await act(async () => { window.getSelection()!.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
      } else {
        expect(document.activeElement).toBe(control)
        await act(async () => control!.blur())
      }
      await wait(() => { expect(state().held).toBe(false); expect(message(25)).toBeNull() })
    }
    await wait(() => { expect(state().loading).toBe(false); expect(state().held).toBe(false) })
    expect(f.packets.filter(packet => packet.complete)).toHaveLength(completed + 1)
    expect(inspect.mock.calls.slice(requests + 1).some(([input]) => input.preserveCurrent)).toBe(false)
    if (state().historical) {
      const newer = feed.querySelector<HTMLButtonElement>('button[title="Continue reading newer conversation records"]')
      expect(newer).not.toBeNull()
      await act(async () => newer!.click())
    }
    await wait(() => {
      expect(state().historical).toBe(false)
      expect(state().held).toBe(false)
      expect(message(1295)?.textContent).toContain('Original body 1295.')
    })
    expect(state().accepted?.id).toBe(before.id)
    expect(message(647)).toBe(retained)
    if (protection === 'retained selection') {
      expect(window.getSelection()!.getRangeAt(0)).toBe(range)
      expect(range.toString()).toBe('Original body 647.')
    }
  })

it.each(['downward wheel', 'first downward wheel at the edge', 'latest button', 'latest button before preparation completes'] as const)('returns to the retained current originals through the %s while history IO is stalled', async action => {
  const f = await fixture({ total: 1300, process: true, messageIndices: [25, 120, 600, 1195, 1295] })
  const button = action === 'latest button' || action === 'latest button before preparation completes'
  const state = () => inspectConversationConsumers(f.reference).consumers[0]!
  const original = (n: number) => f.host.querySelector<HTMLElement>(`[data-native-record-id="original-${n}"]`)
  const previous = useAppStore.getState().agentComposerDrafts
  useAppStore.setState({ agentComposerDrafts: { ...previous, [f.reference.agentSessionId]: 'Original unsent draft' } })
  closes.push(() => useAppStore.setState({ agentComposerDrafts: previous }))
  const { feed, history, transport, preparedId, retained, deliver } =
    await openFoldedHistory(f, action === 'latest button before preparation completes')
  const viewId = action === 'latest button' ? preparedId : history.id
  const physicalReads = f.calls.length
  const beforeReturn = transport.mock.calls.length
  f.block(physicalReads)
  if (button) {
    const current = f.host.querySelector<HTMLButtonElement>('[data-conversation-current-entry]')!
    await act(async () => current.click())
  } else {
    const tail = feed.querySelector<HTMLElement>('[data-conversation-reading-tail]')!
    const tailRect = tail.getBoundingClientRect()
    const head = feed.querySelector<HTMLElement>('.activity-feed__reading')!
    const headRect = head.getBoundingClientRect()
    vi.spyOn(head, 'getBoundingClientRect').mockImplementation(() =>
      ({ ...headRect, top: headRect.top - feed.scrollTop, bottom: headRect.bottom - feed.scrollTop }))
    let tailTop = 370
    vi.spyOn(tail, 'getBoundingClientRect').mockImplementation(() => ({ ...tailRect, top: tailTop }))
    Object.defineProperty(feed, 'scrollHeight', { configurable: true, value: 500 })
    const wheel = (deltaY = 1) => act(async () => feed.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY })))
    feed.scrollTop = 200
    if (action === 'first downward wheel at the edge') {
      const inspect = vi.mocked(api.conversation.readAgentConversation)
      const start = inspect.mock.calls.length, revision = state().accepted!.revision
      await wheel(350)
      await wait(() => {
        expect(inspect.mock.calls[start]?.[0]).toBeDefined()
        expect(inspect.mock.calls[start]?.[0].preserveCurrent).toBeUndefined()
        expect(state().accepted?.revision).toBeGreaterThan(revision)
      })
    } else {
      await wheel()
      await wait(() => expect(state().error?.code).toBe('AGENT_CONVERSATION_WINDOW_FULL'))
      expect(original(25)).not.toBeNull()
    }
    // The history is folded: both markers remain visible after reaching
    // its actual nonzero lower scroll limit.
    tailTop = 160
    Object.defineProperty(feed, 'scrollHeight', { configurable: true, value: 238 })
    for (let edge = 0; edge < 3 && state().historical; edge++) {
      feed.scrollTop = 38
      await wheel()
      await wait(() => { expect(f.blocked()).toBe(false); expect(state().loading).toBe(false) })
    }
  }
  await wait(() => {
    expect(f.blocked(), 'Returning to retained originals must not start a physical history page').toBe(false)
    expect(original(1295)?.textContent).toContain('Original body 1295.')
    expect(state().historical).toBe(false)
  })
  if (button) {
    deliver()
    await pause()
    expect(transport.mock.calls.slice(beforeReturn).map(([input]) => input.cursor)).toEqual(action === 'latest button' ? [] : [retained])
    expect(state().accepted?.scope).toEqual(history.scope)
  }
  expect(f.calls).toHaveLength(physicalReads)
  expect(state().accepted?.id).toBe(viewId)
  expect(useAppStore.getState().agentComposerDrafts[f.reference.agentSessionId]).toBe('Original unsent draft')
  f.release()
  await act(async () => f.appendCaptured('Next original after returning to the retained page'))
  await wait(() => expect(f.host.textContent).toContain('Next original after returning to the retained page'))
  if (button) expect(state().accepted?.id).toBe(viewId)
})

it('a light upward gesture stops when folding adds no readable space and explicit Earlier still reaches the original boundary', async () => {
  const f = await fixture({ total: 1000, process: true, processDuration: 48 * HOUR })
  await f.activity()
  const reading = () => inspectConversationConsumers({ ...f.reference, records: [] }).consumers[0]
  await wait(() => { expect(f.calls).toHaveLength(3); expect(reading()?.loading).toBe(false) })
  const feed = foldedReadingGeometry(f.host)
  const wheel = () => feed.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -8 }))
  await act(async () => wheel())
  await wait(() => { expect(f.calls).toHaveLength(4); expect(reading()?.loading).toBe(false) })
  await f.activity(); await pause()
  expect(f.calls).toHaveLength(4)
  await act(async () => f.host.querySelector<HTMLButtonElement>('.activity-feed__reading-action')!.click())
  await wait(() => expect(reading()).toMatchObject({ accepted: { recordCount: 1000 }, loading: false }))
  expect(f.calls.map(call => call.cursor)).toEqual([undefined, ...Array.from({ length: 9 }, (_, index) => `original-page:${900 - index * 100}`)])
  expect(reading()?.accepted?.coverage.find(source => source.source.kind === 'native')?.readExtent.through).toBe('source-page-end')
  expect(f.host.querySelector('button[title="Read earlier conversation and process records in the original sequence"]')).toBeNull()
})

it.each(['wheel', 'Earlier'] as const)('a %s demand fills three actual screens even when each source page folds to a short strip', async action => {
  const f = await fixture({ total: 1600, process: true })
  await f.activity(); await wait(() => { expect(f.calls).toHaveLength(3); expect(inspectConversationConsumers({ ...f.reference, records: [] }).consumers[0]?.loading).toBe(false) })
  const feed = foldedReadingGeometry(f.host)
  const boundary = f.host.querySelector<HTMLElement>('.activity-feed__reading')!
  // Model the completed layout: one hundred process originals add only a 128px
  // readable strip. The actual Electron proof separately measures real DOM layout.
  const start = f.calls.length
  vi.spyOn(boundary, 'getBoundingClientRect').mockImplementation(() => {
    const bottom = 20 - (f.calls.length - start) * 128
    return { top: bottom - 20, bottom, left: 0, right: 600, width: 600, height: 20, x: 0, y: bottom - 20, toJSON() {} }
  })
  await act(async () => action === 'wheel'
    ? feed.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -40 }))
    : f.host.querySelector<HTMLButtonElement>('.activity-feed__reading-action')!.click())
  await wait(() => { expect(f.calls).toHaveLength(start + 5); expect(inspectConversationConsumers({ ...f.reference, records: [] }).consumers[0]?.loading).toBe(false) })
  expect(-boundary.getBoundingClientRect().bottom).toBeGreaterThanOrEqual(3 * feed.clientHeight)
  expect(f.calls.slice(start).map(call => call.limit)).toEqual([100, 100, 100, 100, 100])
  await f.activity(); await pause(); expect(f.calls).toHaveLength(start + 5)
})

it('a full window preserves the visible messages on light scrolling and can explicitly read older captured records', async () => {
  const f = await fixture({ total: 0 })
  await seedCaptured(f, 1500, index => ({ kind: 'user_message', source: 'user', authorHuman: true,
    title: 'Original input', content: `Captured original input ${index}`, status: 'complete' }))
  await f.activity()
  const sample = () => inspectConversationConsumers({ ...f.reference, records: [] }).consumers[0]!
  const button = () => f.host.querySelector<HTMLButtonElement>('button[title="Read earlier conversation and process records in the original sequence"]')
  for (let page = 0; page < 11; page++) {
    await wait(() => {
      expect(sample().accepted?.recordCount).toBe((page + 1) * 100)
      expect(sample().loading).toBe(false)
      expect(button()?.disabled).toBe(false)
    })
    await act(async () => button()!.click())
  }
  await wait(() => { expect(sample().accepted?.recordCount).toBe(1200); expect(sample().loading).toBe(false) })
  const original = sample().accepted!
  const feed = f.host.querySelector<HTMLElement>('.activity-feed')!
  const anchor = f.host.querySelector<HTMLElement>('[data-segment-key]')!
  expect(anchor.textContent).toContain('Captured original input 300')
  const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 600, width: 600, height, x: 0, y: top, toJSON() {} })
  Object.defineProperties(feed, { clientHeight: { configurable: true, value: 200 }, scrollHeight: { configurable: true, value: 5000 } })
  feed.scrollTop = 40
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === feed) return rect(0, 200)
    if (this === anchor) return rect(50, 30)
    if (this.matches('.activity-feed__reading')) return rect(-feed.scrollTop, 20)
    return rect(600, 30)
  })
  const requests = vi.mocked(api.conversation.readAgentConversation).mock.calls
  const before = requests.length
  await act(async () => anchor.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -4 })))
  await wait(() => {
    expect(requests[before]?.[0].preserveCurrent).toBe(true)
    expect(sample().loading).toBe(false)
  })
  expect(sample().error?.code).toBe('AGENT_CONVERSATION_WINDOW_FULL')
  expect(sample().accepted).toMatchObject({ id: original.id, revision: original.revision })
  expect(f.host.textContent).toContain('Captured original input 1499')
  expect(f.host.textContent).not.toContain('Captured original input 0')
  for (const [page, id] of [200, 100, 0].entries()) {
    await act(async () => button()!.click())
    await wait(() => {
      expect(f.host.textContent).toContain(`Captured original input ${id}`)
      expect(sample().loading).toBe(false)
    })
    if (page < 2) expect(f.host.textContent).not.toContain('Captured original input 0')
  }
  expect(anchor.isConnected).toBe(true); expect(anchor.getBoundingClientRect().top).toBe(50)
  expect([...f.host.querySelectorAll('.activity-feed__reading-action')].map(node => node.textContent)).not.toContain('Earlier')
  expect(f.host.textContent).toContain('Newer')
}, 60000)

it('opposite intent and hiding cancel the remaining read-ahead pages without replaying the batch', async () => {
  const f = await fixture({ total: 1000, process: true })
  const paint = await openBeforeRangeCoverage(f)
  for (const count of [200, 300]) {
    await paint(); await paint()
    await wait(() => expect(inspectConversationConsumers(f.reference).consumers[0]).toMatchObject({ accepted: { recordCount: count }, loading: false }))
  }
  expect(f.calls).toHaveLength(3)
  const feed = foldedReadingGeometry(f.host)
  f.block(3)
  await act(async () => feed.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -40 })))
  await wait(() => expect(f.blocked()).toBe(true))
  await act(async () => feed.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 40 })))
  await act(async () => f.release()); await wait(() => expect(inspectConversationConsumers({ ...f.reference, records: [] }).consumers[0]?.loading).toBe(false)); await pause()
  expect(f.calls).toHaveLength(4)
  f.block(4)
  await act(async () => feed.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -40 })))
  await wait(() => expect(f.blocked()).toBe(true))
  await f.activity(false); await act(async () => f.release()); await pause(); await f.activity(); await pause()
  expect(f.calls).toHaveLength(5)
})

async function readAheadProbe(pages: number, rowHeight = 10) {
  const f = await fixture({ total: pages + 1, pageSize: 1 })
  const frames: ConversationWindowSnapshot[] = []
  for (let page = 0; page <= pages; page++) {
    const previous = frames.at(-1), cursor = previous?.window.navigation.older
    if (previous) expect(cursor).toBeTruthy()
    const packet = await api.conversation.readAgentConversation({ ...f.reference, limit: 100, maxBytes: 4 * 1024 * 1024, ...(cursor ? { cursor } : {}) })
    const result = consumeConversationWindowPage(packet)
    if (result.kind !== 'complete') throw Error('Expected a complete original one-record page')
    if (previous) {
      expect(result.snapshot.window.id).toBe(previous.window.id)
      expect(result.snapshot.window.revision).toBeGreaterThan(previous.window.revision)
    }
    frames.push(result.snapshot)
  }
  const host = document.createElement('div'); f.host.append(host)
  const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()) })
  let requested = 0, demand!: ReturnType<typeof useConversationReadAhead>
  const read = vi.fn<() => Promise<ConversationWindowSnapshot | null> | null>(async () => frames[++requested] ?? null)
  function Probe({ frame, active }: { frame: ConversationWindowSnapshot; active: boolean }) {
    demand = useConversationReadAhead({ identity: f.reference.agentSessionId, active,
      frame, canRead: () => true, readableReserve: () => ({ distance: 0, target: Infinity, extent: 400 + requested * rowHeight }), read })
    return null
  }
  const repaint = (page: number, active = true) => act(async () => root.render(<Probe frame={frames[page]!} active={active} />))
  await repaint(0)
  return { read, repaint, request: () => act(async () => demand.request('earlier')) }
}

it('keeps a direction requested between the Core receipt and its presentation', async () => {
  const probe = await readAheadProbe(3)
  probe.read.mockReturnValueOnce(null)
  await probe.request()
  expect(probe.read).toHaveBeenCalledTimes(1)
  await probe.repaint(0)
  expect(probe.read).toHaveBeenCalledTimes(2)
  await probe.repaint(1)
  expect(probe.read).toHaveBeenCalledTimes(3)
})

it('growing layout still spends a finite demand and needs a fresh gesture to continue', async () => {
  const probe = await readAheadProbe(14)
  expect(probe.read).not.toHaveBeenCalled()
  await probe.request()
  for (let n = 0; n < 30; n++) await probe.repaint(Math.min(n + 1, 12))
  expect(probe.read).toHaveBeenCalledTimes(12)
  await probe.request()
  expect(probe.read).toHaveBeenCalledTimes(13)
})

it('an unchanged folded extent does not continue a demand through another page', async () => {
  const probe = await readAheadProbe(2, 0)
  await probe.request()
  await probe.repaint(1)
  expect(probe.read).toHaveBeenCalledTimes(1)
  await probe.request()
  expect(probe.read).toHaveBeenCalledTimes(2)
})

it('a retained hook discards hidden demand before a new frame arrives and does not resume it on visibility alone', async () => {
  const probe = await readAheadProbe(2)
  await probe.request()
  expect(probe.read).toHaveBeenCalledTimes(1)
  await probe.repaint(0, false)
  await probe.repaint(1, false)
  await probe.repaint(1)
  expect(probe.read).toHaveBeenCalledTimes(1)
  await probe.request()
  expect(probe.read).toHaveBeenCalledTimes(2)
})

async function seedRetained(f: Awaited<ReturnType<typeof fixture>>, captured: number) {
  await seedCaptured(f, captured, () => ({ kind: 'assistant_message', source: 'native-hook',
    status: 'complete', title: 'Original captured answer', content: 'Original captured contribution' }))
  async function readFrame(cursor?: string): Promise<ConversationWindowSnapshot> {
    let assembly: ConversationWindowAssembly | undefined
    for (;;) {
      const packet = await api.conversation.readAgentConversation({ ...f.reference, processDetails: 'outline', inputProjection: 'committed',
        limit: 100, maxBytes: 4 * 1024 * 1024, ...(cursor ? { cursor } : { retainLatest: true }) })
      const result = consumeConversationWindowPage(packet, assembly)
      if (result.kind === 'complete') return result.snapshot
      assembly = result.pending; cursor = packet.nextCursor!
    }
  }
  let snapshot = await readFrame()
  const originalView = snapshot.window.id
  const opening = snapshot.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')
  if (opening) {
    expect(opening.continuation).toBeTruthy()
    snapshot = await readFrame(opening.continuation!)
    expect(snapshot.window.id).toBe(originalView)
  }
  for (let page = 1; page < 6; page++) {
    expect(snapshot.window.navigation.older).toBeTruthy()
    snapshot = await readFrame(snapshot.window.navigation.older!)
    expect(snapshot.window.id).toBe(originalView)
  }
  return snapshot
}

it.each([2, 1])('a real two-source retained window with %i slots protects both original source limits without closing Earlier', { timeout: 60000 }, async remaining => {
  const f = await fixture({ total: 601, initialShort: remaining })
  const seeded = await seedRetained(f, 601)
  expect(seeded.units.reduce((count, unit) => count + unit.records.length, 0)).toBe(1200 - remaining)
  expect(seeded.scope.sources.filter(source => source.kind === 'native' || source.kind === 'captured')).toHaveLength(2)
  const sourceRead = vi.spyOn(f.store, readCapturedProcessHistory)
  const capturedEarlierLimits = () => sourceRead.mock.calls.flatMap(([_id, input]) =>
    input && (input.beforeFirstSequence !== undefined || input.order?.before.length) ? [input.limit] : [])
  const before = f.calls.length, firstPacket = f.packets.length
  const completed = f.packets.filter(packet => packet.complete).length
  const read = f.client.readAgentConversation.bind(f.client)
  const retries: Array<Parameters<typeof read>[0]> = []
  const relativePages: Awaited<ReturnType<typeof read>>[] = []
  let interrupted = false
  if (remaining === 2) vi.spyOn(f.client, 'readAgentConversation').mockImplementation(async (input, options) => {
    if (input.cursor && f.packets.filter(packet => packet.complete).length > completed) {
      retries.push(input)
      if (!interrupted) {
        interrupted = true
        throw new AgentMuxError('The exact remaining-capacity transport page failed', 'CONTROL_UNAVAILABLE')
      }
    }
    const page = await read(input, options)
    if (typeof page.update === 'object') relativePages.push(page)
    return page
  })
  f.replay(seeded.window.view!)
  await f.render(Infinity)
  if (remaining === 2) {
    await wait(() => { expect(f.current().automaticReadError?.message).toContain('remaining-capacity transport'); expect(f.current().loading).toBe(false) })
    expect(retries).toHaveLength(1); expect(retries[0]!.limit, 'Each of two original sources receives only one of the two remaining slots').toBe(1)
    await act(async () => f.current().retry())
  }
  await wait(() => { expect(f.current().snapshot?.units.reduce((count, unit) => count + unit.records.length, 0)).toBe(remaining === 2 ? 1200 : 1199); expect(f.current().loading).toBe(false) })
  await pause()
  expect(f.current().hasMore).toBe(true); expect(f.current().error).toBeNull()
  if (remaining === 2) {
    expect(retries[1]!.cursor).toBe(retries[0]!.cursor); expect(retries[1]!.limit).toBe(1)
    expect(f.calls.slice(before)).toEqual([{ cursor: 'original-page:3', limit: 1 }])
    const newPackets = f.packets.slice(firstPacket), openingEnd = newPackets.findIndex(packet => packet.complete)
    const supplemental = newPackets.slice(openingEnd + 1)
    expect(supplemental.map(packet => [packet.limit, packet.complete])).toEqual([[1, false], [100, true]])
    const update = { kind: 'relative', base: { id: seeded.window.id, revision: seeded.window.revision } }
    expect(relativePages.map(page => page.update)).toEqual([update, update])
    const entries = relativePages.flatMap(page => page.items)
    expect(entries.filter(entry => entry.kind === 'base')).toEqual([
      { kind: 'base', from: 0, count: 598 }, { kind: 'base', from: 598, count: 600 }
    ])
    expect(entries.flatMap(entry => entry.kind === 'item' ? entry.item.records.map(record => record.original.item.id) : []).sort())
      .toEqual(['captured-0', 'original-2'])
    expect(entries).toHaveLength(4)
    expect(capturedEarlierLimits()).toEqual([1])
  } else {
    expect(f.calls).toHaveLength(before); expect(capturedEarlierLimits()).toHaveLength(0)
    await act(async () => f.current().readEarlier())
    await wait(() => { expect(f.calls).toHaveLength(before + 1); expect(f.current().loading).toBe(false) })
    expect(f.calls.at(-1)!.limit).toBe(100)
  }
})


it('actual Activity keeps ruler visibility local and measures only observed rows for a reading anchor', async () => {
  const view = vi.fn(() => null)
  const f = await fixture({ total: 100, renderMessageActions: view })
  vi.stubGlobal('ResizeObserver', ReadingRulerResizeObserver)
  const observers: Array<{ callback: IntersectionObserverCallback; nodes: Set<Element> }> = []
  vi.stubGlobal('IntersectionObserver', class {
    nodes = new Set<Element>()
    constructor(callback: IntersectionObserverCallback) { observers.push({ callback, nodes: this.nodes }) }
    observe(node: Element) { this.nodes.add(node) }
    unobserve(node: Element) { this.nodes.delete(node) }
    disconnect() { this.nodes.clear() }
  })
  await f.activity()
  await wait(() => expect(f.host.querySelectorAll('[data-native-record-id]')).toHaveLength(100))
  await wait(() => expect(inspectConversationConsumers({ ...f.reference, records: [] }).consumers[0]?.loading).toBe(false))
  const feed = f.host.querySelector<HTMLElement>('.activity-feed')!
  const rows = [...f.host.querySelectorAll<HTMLElement>('[data-native-record-id]')]
  const visible = rows.slice(-3)
  const observer = [...observers].reverse().find(candidate => candidate.nodes.has(visible[0]!))!
  expect(observer).toBeTruthy()
  expect(view).toHaveBeenCalled()
  const before = view.mock.calls.length
  await act(async () => observer.callback(visible.map(target => ({ target, isIntersecting: true, intersectionRatio: 1,
    boundingClientRect: target.getBoundingClientRect(), intersectionRect: target.getBoundingClientRect(), rootBounds: null, time: 0 })), {} as IntersectionObserver))
  expect(view.mock.calls.length, 'Ruler visibility must not render the conversation again').toBe(before)
  const measured = new Set<string>()
  const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 500, width: 500, height, x: 0, y: top, toJSON() {} })
  vi.spyOn(feed, 'getBoundingClientRect').mockReturnValue(rect(0, 200))
  Object.defineProperties(feed, { clientHeight: { configurable: true, value: 200 }, scrollHeight: { configurable: true, value: 4000 } })
  rows.forEach((node, index) => vi.spyOn(node, 'getBoundingClientRect').mockImplementation(() => {
    measured.add(node.dataset.nativeRecordId!)
    return rect((index - 97) * 50 + 10, 50)
  }))
  feed.scrollTop = 2000
  await act(async () => feed.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -1 })))
  expect(measured.has('original-97'), 'The actual wheel path must capture its first visible record').toBe(true)
  expect([...measured].every(id => visible.some(node => node.dataset.nativeRecordId === id)), 'Anchor capture must not measure the invisible historical prefix').toBe(true)
  expect(f.calls).toHaveLength(1)
})
