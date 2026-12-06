import { fixtureTime as _hygiene_fixtureTime } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, Profiler } from 'react'
import type { Root } from 'react-dom/client'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { mkdtemp, writeFile, readFile, appendFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AgentMuxClient, AgentMuxFileAgentSessionStore, type AgentMuxStoredAgentSession, type AgentProvider } from '@agentmux/core'
import { historyFixtureClient } from '../../../packages/core/test/fixtures/native-history-session'
import { readCapturedHistoryOpening, readCapturedProcessHistory } from '../../../packages/core/src/captured-history'
import type { AgentSessionControl } from '../src/shared/contracts'
import type { AgentNativeSourceFacts } from '../src/shared/agent-native-source'
import { waitForConversation as waitReading } from './helpers/wait-for-conversation'
import { createClientUiRoot } from './helpers/client-ui-render'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import { ConversationView } from '@agentmux/client-ui/components/ConversationView'
import { useConversationView } from '@agentmux/client-ui/use-conversation-view'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { markProgrammaticReadingScroll } from '@agentmux/client-ui/reading-scroll'
import { CONVERSATION_SOURCE_OPENING_READY, originalRelativeConversationView } from '@agentmux/core/conversation'
import { inspectConversationConsumers } from '../src/renderer/src/lib/conversation-consumer-observation'


const sid = 'automatic-current-session', native = 'automatic-native-source'
const control: AgentSessionControl = { kind: 'agent', hostId: 'local', agentSessionId: sid, run: { runId: 'healthy-original-run' } }
const initial = useAppStore.getState()
let container: HTMLDivElement, root: Root, directory: string, transcript: string, client: AgentMuxClient
let disposeHistory: () => Promise<void>
let store: AgentMuxFileAgentSessionStore
let originalStore: Buffer, expectedTranscript: Buffer, stored: AgentMuxStoredAgentSession & { nativeHandle: Extract<AgentMuxStoredAgentSession['nativeHandle'], { kind: 'provider' }> }
let requests: Parameters<AgentMuxClient['readAgentConversation']>[0][], reads: Promise<unknown>[]
let consumerRequests: Parameters<typeof api.conversation.readAgentConversation>[0][]
let observation: Parameters<AgentMuxClient['observeSessionHistory']>[1] | null
let controls: ReturnType<typeof vi.spyOn>[]
let bridgeCloses: Array<() => unknown | Promise<unknown>>
let commits: boolean[]
let extent: number, viewportHeight: number, physicalTop: number
let resizeObservers: { targets: Set<Element>; invoke: () => void }[]
function nativeReader() {
 const provider = client.providers.get('claude')
 function ownsReading(value: AgentProvider): value is AgentProvider & Required<Pick<AgentProvider, 'readSessionHistoryPage' | 'readConversationChanges'>> {
  return typeof value.readSessionHistoryPage === 'function' && typeof value.readConversationChanges === 'function'
 }
 if (!ownsReading(provider)) throw new Error('The fixture needs the original Provider page and changes readers')
 return provider
}
function record(n: number) {
 const role = n % 2 === 0 ? 'user' : 'assistant'
 return { uuid: `original-${n}`, type: role, sessionId: native, timestamp: new Date(_hygiene_fixtureTime(-37225600000) + n * 7200000).toISOString(),
  message: { role, content: role === 'user' ? `Original input ${n}` : [{ type: 'thinking', thinking: `Original thought ${n}` }, { type: 'text', text: `Original reply ${n}` }] } }
}
function Reading({ visible = true, identity = control.run.runId, facts = stored, opened = false, runId = control.run.runId }: { visible?: boolean; identity?: string; facts?: AgentNativeSourceFacts; opened?: boolean; runId?: string }) {
 return <Profiler id="current-reading" onRender={() => commits.push(currentButton() !== null)}><ActivityView sessionId={sid} executionHostId="local" capability="complete-events" displayState="working"
  conversationReading={{ reference: control, identity, enabled: visible, opened, nativeSourceFacts: facts,
   consumer: { runId, visible, activityShown: visible, viewMode: 'activity' } }} /></Profiler>
}
async function flush() { for (let i = 0; i < 8; i++) await act(async () => { await Promise.allSettled([...reads]); await new Promise(resolve => setTimeout(resolve, 15)) }) }
const sample = () => inspectConversationConsumers({ hostId: 'local', agentSessionId: sid }).consumers[0]
async function mountReading(visible = true, identity = control.run.runId, facts: AgentNativeSourceFacts = stored, opened = false) {
 await act(async () => root.render(<Reading visible={visible} identity={identity} facts={facts} opened={opened} />))
}
async function render(visible = true, identity = control.run.runId, facts: AgentNativeSourceFacts = stored, opened = false) {
 const prior = sample()
 await mountReading(visible, identity, facts, opened)
 if (visible && prior?.readingIdentity === identity && prior.accepted) await flush()
 else if (visible) await waitReading(() => {
  expect(ids().length).toBeGreaterThan(0)
  expect(sample()).toMatchObject({ readingIdentity: identity, dirty: false, inFlight: false,
   accepted: expect.any(Object), watch: { bound: true, closed: false } })
 })
}
async function publish(from: number, count = 100, makeRecord = record) {
 await appendFile(transcript, Array.from({ length: count }, (_, n) => JSON.stringify(makeRecord(from + n))).join('\n') + '\n')
 expectedTranscript = await readFile(transcript)
 await act(async () => observation?.({ agentSessionId: sid, source: { providerId: 'claude', nativeSessionId: native }, kind: 'invalidated' })); await flush()
}
async function publishReadable(from: number, count = 100) {
 await publish(from, count)
 await waitReading(() => expect(ids().at(-1)).toBe(`original-${from + count - 1}`))
}
function ids() { return [...container.querySelectorAll<HTMLElement>('[data-native-record-id]')].map(node => node.dataset.nativeRecordId!) }
function viewport() { const node = container.querySelector<HTMLElement>('.activity-feed')!; expect(node).not.toBeNull(); return node }
function installGeometry() {
 const feed = viewport()
 Object.defineProperties(feed, {
  scrollHeight: { configurable: true, get: () => extent },
  clientHeight: { configurable: true, get: () => viewportHeight },
  scrollTop: { configurable: true, get: () => Math.max(0, Math.min(physicalTop, extent - viewportHeight)),
   set: value => { physicalTop = Math.max(0, Math.min(Number(value), extent - viewportHeight)) } }
 })
 return feed
}
function resizeGeometry(height: number, viewport = viewportHeight) {
 extent = height; viewportHeight = viewport
 // A browser layout clamp changes its stored physical offset, independently of host scroll writes.
 physicalTop = Math.max(0, Math.min(physicalTop, extent - viewportHeight))
}
async function followAt(top: number) {
 const feed = installGeometry(); feed.scrollTop = top
 await act(async () => feed.dispatchEvent(new Event('scroll')))
}
async function observeReadingViewportResize() {
 const callbacks = resizeObservers.filter(observer => observer.targets.has(viewport()))
 expect(callbacks.length, 'the actual reading observer must watch this viewport').toBeGreaterThan(0)
 await act(async () => { for (const observer of callbacks) observer.invoke() })
}
async function resizeReadingViewport() { await observeReadingViewportResize(); await flush() }
function tailDistance() { const feed = viewport(); return feed.scrollHeight - feed.clientHeight - feed.scrollTop }
async function restoreCurrentTail() {
 const feed = viewport(); feed.scrollTop = extent - viewportHeight; markProgrammaticReadingScroll(feed)
 await act(async () => feed.dispatchEvent(new Event('scroll')))
}
async function shortenNativeTail() {
 const rows = (await readFile(transcript, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))
 rows.at(-1).message.content = [{ type: 'text', text: 'Shorter actual source reply' }]
 await appendFile(transcript, JSON.stringify(rows.at(-1)) + '\n'); expectedTranscript = await readFile(transcript)
 await act(async () => observation?.({ agentSessionId: sid, source: { providerId: 'claude', nativeSessionId: native }, kind: 'invalidated' })); await flush()
 await waitReading(() => expect(container.textContent).toContain('Shorter actual source reply'))
}

async function collapseLastTraceAtTail() {
 await followAt(900)
 const details = container.querySelector<HTMLDetailsElement>('[data-native-record-id="original-59"] details')!
 expect(details).not.toBeNull()
 await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) }); await flush(); await followAt(900)
 const collapse = container.querySelector<HTMLButtonElement>('[aria-label="收起已展开的过程详情"]')!
 expect(collapse).not.toBeNull(); expect(collapse.getAttribute('aria-disabled')).not.toBe('true')
 await act(async () => collapse.click()); await flush()
 return details
}

function currentButton() { return container.querySelector<HTMLButtonElement>('[data-message-tool-control="jump-to-latest"]') }
function rect(top: number, height: number): DOMRect {
 return { x: 0, y: top, top, bottom: top + height, left: 0, right: 800, width: 800, height, toJSON() {} }
}
beforeEach(async () => {
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
 resizeObservers = []
 vi.stubGlobal('ResizeObserver', class {
  targets = new Set<Element>()
  constructor(callback: ResizeObserverCallback) { resizeObservers.push({ targets: this.targets, invoke: () => callback([], this as unknown as ResizeObserver) }) }
  observe(target: Element) { this.targets.add(target) }
  unobserve(target: Element) { this.targets.delete(target) }
  disconnect() { this.targets.clear() }
 })
 vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
 Element.prototype.scrollIntoView = vi.fn()
 directory = await mkdtemp(join(tmpdir(), 'conversation-latest-auto-')); transcript = join(directory, 'native.jsonl')
 await writeFile(transcript, Array.from({ length: 60 }, (_, n) => JSON.stringify(record(n))).join('\n') + '\n')
 store = new AgentMuxFileAgentSessionStore(join(directory, 'sessions.json'))
 stored = { kind: 'agent', agentSessionId: sid, providerId: 'claude', executorId: 'claude', hostId: 'local', workspacePath: directory, run: control.run,
  retiredRuns: [], hookBindingId: 'private-binding', hookToken: 'private-token', createdAt: 1, updatedAt: 1,
  nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: native, transcriptPath: transcript } }
 await store.compareAndSwap(null, stored); await store.readCapturedHistory(sid)
 originalStore = await readFile(join(directory, 'sessions.json')); expectedTranscript = await readFile(transcript)
 const history = historyFixtureClient(directory, store, () => new AgentMuxClient({ store }))
 client = history.client
 disposeHistory = history.dispose
 const kernel = Reflect.get(client, 'kernel')
 controls = ['connect', 'start', 'input', 'resize', 'stop', 'attach', 'status'].map(name => vi.spyOn(kernel, name).mockImplementation(() => { throw Error('Reading cannot control Runtime ' + name) }))
 bridgeCloses = []; requests = []; consumerRequests = []; reads = []; observation = null; commits = []; extent = 1500; viewportHeight = 600; physicalTop = 0
 const readConversation = client.readAgentConversation.bind(client), readChanges = client.readConversationChanges.bind(client)
 const observeHistory = client.observeSessionHistory.bind(client)
 vi.spyOn(client, 'readAgentConversation').mockImplementation((input, options) => {
  expect(input.agentSessionId).toBe(sid)
  // Exact process-detail reads are not window navigation and have no page limit.
  if (!input.record && !input.anchor) requests.push(input)
  return readConversation(input, options)
 })
 vi.spyOn(client, 'readConversationChanges').mockImplementation((input, options) => {
  expect(input.agentSessionId).toBe(sid)
  return readChanges(input, options)
 })
 vi.spyOn(client, 'observeSessionHistory').mockImplementation((agentSessionId, listener, options) => { observation = listener; return observeHistory(agentSessionId, listener, options) })
 const publicRead = await desktopConversationReadBridge({ root: directory, client }, bridgeCloses)
 // Wait for the complete public transport reply, including Main/preload/Renderer
 // delivery. A completed Core read alone has not committed a consumer frame yet.
 vi.mocked(api.conversation.readAgentConversation).mockImplementation((...args) => {
  if (!args[0].record && !args[0].anchor) consumerRequests.push(args[0])
  const read = publicRead.readAgentConversation(...args); reads.push(read); return read
 })
 vi.mocked(api.conversation.readConversationChanges).mockImplementation((...args) => {
  const read = publicRead.readConversationChanges(...args); reads.push(read); return read
 })
 useAppStore.setState({ sessions: [], timelines: {}, agentComposerDrafts: { [sid]: 'Original unsent draft' } })
 container = document.createElement('div'); document.body.append(container); root = createClientUiRoot(container)
 vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
  const feed = container.querySelector<HTMLElement>('.activity-feed'), top = feed?.scrollTop ?? 0
  if (this.matches('.activity-feed')) return rect(0, viewportHeight)
  if (this.matches('[data-conversation-native-tail], [data-conversation-reading-tail]')) return rect(extent - top, 0)
  if (this.matches('[data-native-record-id]')) return rect([...container.querySelectorAll('[data-native-record-id]')].indexOf(this) * 25 - top, 25)
  return rect(0, 0)
 })
})
afterEach(async () => {
 const failures: unknown[] = []
 const release = async (close: () => unknown) => {
  try { await close() } catch (error) { failures.push(error) }
 }
 await release(() => act(async () => root.unmount()))
 container.remove(); window.getSelection()?.removeAllRanges()
 for (const close of bridgeCloses.reverse()) await release(close)
 await release(disposeHistory)
 await release(async () => {
  expect(controls.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0, 0])
  expect(requests.length).toBeGreaterThan(0); expect(requests.every(input => input.limit !== undefined && input.limit > 0 && input.limit <= 100)).toBe(true)
  expect(consumerRequests.length).toBeGreaterThan(0)
  expect(await readFile(join(directory, 'sessions.json'))).toEqual(originalStore)
  expect(await readFile(transcript)).toEqual(expectedTranscript)
  expect(useAppStore.getState().agentComposerDrafts[sid]).toBe('Original unsent draft')
 })
 await release(() => rm(directory, { recursive: true }))
 useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
 if (failures.length) throw new AggregateError(failures, 'Private reading cleanup failed')
})

it('opens the exact captured original when the reading window contains only its detail gap', async () => {
 const recordId = 'only-deferred-captured-original', marker = 'Only the exact captured original can provide this text.'
 await writeFile(transcript, '')
 expectedTranscript = await readFile(transcript)
 await store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: {
  id: recordId, agentSessionId: sid, kind: 'tool_call', source: 'native-hook', status: 'complete',
  title: 'Exact captured original', toolInput: marker + '\n' + ('x'.repeat(256) + '\n').repeat(382), createdAt: 1, updatedAt: 1
 } })
 const db = new DatabaseSync(store.path)
 try {
  expect(Number(db.prepare('DELETE FROM captured_process_headers WHERE session_id=? AND record_id=?').run(sid, recordId).changes)).toBe(1)
 } finally { db.close() }
 originalStore = await readFile(store.path)
 const read = vi.mocked(api.conversation.readAgentConversation).getMockImplementation()!
 const originalReads: string[] = []
 vi.mocked(api.conversation.readAgentConversation).mockImplementation((input, ...rest) => {
  if (!input.processDetails && input.cursor) originalReads.push(input.cursor)
  return read(input.processDetails === 'outline' ? { ...input, maxBytes: 64 * 1024 } : input, ...rest)
 })
 await mountReading()
 const gap = () => container.querySelector<HTMLElement>('[data-conversation-gap="AGENT_SESSION_HISTORY_BUDGET"]')
 await waitReading(() => expect(gap()).not.toBeNull())
 expect(ids()).toEqual([])
 expect(container.querySelector('[data-conversation-process-group]')).toBeNull()
 const coverage = container.querySelector<HTMLDetailsElement>('[data-conversation-coverage]')!
 await act(async () => { coverage.open = true })
 const original = gap()?.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')
 expect(original, 'A window with only a detail gap still offers the exact original').toBeTruthy()
 expect(container.textContent).not.toContain(marker)
 await act(async () => { original!.focus(); original!.click() })
 const dialog = () => document.querySelector<HTMLElement>('.conversation-detail-popover[aria-label="原文"]')
 await waitReading(() => expect(dialog()?.textContent).toContain(marker))
 expect(originalReads).toHaveLength(1)
 await act(async () => dialog()?.querySelector<HTMLButtonElement>('button[aria-label="关闭原文"]')?.click())
 await waitReading(() => expect(dialog()).toBeNull())
 expect(document.activeElement).toBe(original)
 expect(gap()?.querySelector('button[aria-haspopup="dialog"]')).toBe(original)
})

it('automatically accepts all 60 retained and 100 appended same-source records without requiring Show latest messages', async () => {
 await render(); expect(ids()).toHaveLength(60); expect(ids().at(-1)).toBe('original-59')
 await followAt(900); const before = requests.filter(input => input.limit === 100).length
 await publish(60)
 await waitReading(() => expect(ids().at(-1), 'the latest actual native reply should be readable without clicking Current').toBe('original-159'))
 expect(ids()).toEqual(Array.from({ length: 160 }, (_, n) => `original-${n}`)); expect(currentButton()).toBeNull()
 expect(requests.filter(input => input.limit === 100), 'same-source changes do not reopen a raw latest page').toHaveLength(before)
 const count = requests.length; await render(); await render()
 expect(requests).toHaveLength(count)
})

it.each([true, false])('keeps the empty first source opening until the other source settles (has records: %s)', async hasRecords => {
 if (!hasRecords) { expectedTranscript = Buffer.from(''); await writeFile(transcript, expectedTranscript) }
 const provider = nativeReader(), original = provider.readSessionHistoryPage.bind(provider)
 let release!: () => void
 const held = new Promise<void>(resolve => { release = resolve })
 vi.spyOn(provider, 'readSessionHistoryPage').mockImplementationOnce(async input => { await held; return original(input) })
 try {
  await act(async () => root.render(<ActivityView sessionId={sid} executionHostId="local" capability="complete-events"
   conversationReading={{ reference: control, identity: control.run.runId, enabled: true, nativeSourceFacts: stored }} />))
  await waitReading(() => expect(container.querySelector('[data-conversation-gap="AGENT_CONVERSATION_SOURCE_OPENING"]')).not.toBeNull())
  expect(container.querySelector('.activity-feed__empty-reading')?.getAttribute('data-loading-phase')).toBe('loading')
  expect(container.textContent).not.toContain('No structured activity yet')
  await act(async () => release())
  if (hasRecords) await waitReading(() => expect(ids().at(-1)).toBe('original-59'))
  else await waitReading(() => expect(container.textContent).toContain('No structured activity yet'))
  expect(container.querySelector('.activity-feed__empty-reading')).toBeNull()
 } finally { release() }
})

it('stops retrying a rejected empty opening until the reader explicitly retries its original cursor', async () => {
 const provider = nativeReader(), page = provider.readSessionHistoryPage.bind(provider)
 const native = Promise.withResolvers<void>(), install = Promise.withResolvers<void>()
 vi.spyOn(provider, 'readSessionHistoryPage').mockImplementationOnce(async input => { await native.promise; return page(input) })
 const observe = vi.mocked(api.conversation.observeConversation), originalObserve = observe.getMockImplementation()!
 let deliverReady: (() => void) | undefined
 observe.mockImplementation(async (input, receive, options) => {
  await install.promise
  return originalObserve(input, event => {
   // The explicit Retry must cover the gap even if the ready notice arrives later.
   if (event.code === CONVERSATION_SOURCE_OPENING_READY) deliverReady = () => receive(event)
   else receive(event)
  }, options)
 })
 const read = vi.mocked(client.readAgentConversation), original = read.getMockImplementation()!
 let opening: string | undefined, reject = true
 const attempts: number[] = []
 read.mockImplementation(async (...args) => {
  if (opening && args[0].cursor === opening) {
   attempts.push(performance.now())
   if (reject) throw new Error('Original native opening unavailable')
  }
  const result = await original(...args)
  if (!args[0].cursor) opening = result.coverage.find(row => row.source.kind === 'native')?.gaps
   .find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')?.continuation
  return result
 })
 try {
  await mountReading()
  await waitReading(() => {
   expect(sample()).toMatchObject({ inFlight: false, accepted: { recordCount: 0 }, watch: { binding: true } })
   expect(container.textContent).toContain('Original native opening unavailable')
  })
  const first = sample()!.accepted!
  expect(attempts).toHaveLength(1)
  await client['persistAndPublishTimeline']({ type: 'append', agentSessionId: sid, item: {
   id: 'saved-before-retry', agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete',
   title: 'Saved input', content: 'Saved before opening Retry', createdAt: 3, updatedAt: 3
  } }, { source: 'agentmux', observedAt: 3 }, 'local')
  originalStore = await readFile(store.path)
  // Installation allows one catch-up. The provider is still pending and sends no wake.
  await act(async () => install.resolve())
  await waitReading(() => expect(attempts.length).toBeGreaterThanOrEqual(2))
  await flush()
  expect(sample()?.watch).toMatchObject({ bound: true, windowId: first.id, invalidations: 0 })
  expect(attempts.map(time => Math.round(time - attempts[0]!))).toHaveLength(2)
  expect(sample()).toMatchObject({ dirty: false, inFlight: false, accepted: { id: first.id, recordCount: 0 } })
  reject = false
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Retry reading"]')!.click())
  await waitReading(() => expect(attempts).toHaveLength(3))
  await act(async () => native.resolve())
  await waitReading(() => {
   expect(ids().at(-1)).toBe('original-59')
   expect(container.textContent).toContain('Saved before opening Retry')
   expect(sample()).toMatchObject({ dirty: false, inFlight: false, accepted: { id: first.id, recordCount: 61 } })
  })
  expect(attempts).toHaveLength(3)
  expect(container.textContent).not.toContain('Original native opening unavailable')
 } finally { install.resolve(); native.resolve(); deliverReady?.() }
})

async function openBeforeFirstBinding() {
 const { nativeHandle, ...waiting } = stored
 await store.compareAndSwap(stored, waiting)
 await store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: {
  id: 'saved-prompt', agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete',
  title: 'Original input', content: 'Captured before discovery', createdAt: 1, updatedAt: 1
 } })
 originalStore = await readFile(store.path)
 await mountReading(true, control.run.runId, {})
 await waitReading(() => {
  expect(sample()).toMatchObject({ loading: false, dirty: false, watch: { bound: true } })
  expect(sample()?.accepted?.scope.sources).toContainEqual({ kind: 'native-unavailable', providerId: 'claude' })
  expect(container.textContent).toContain('Captured before discovery')
  expect(container.textContent).toContain('Conversation reading interrupted')
  expect(vi.mocked(client.observeSessionHistory).mock.settledResults.some(result => result.type === 'rejected')).toBe(true)
 })
 const current = (await store.readMetadata(sid))!
 const bound = { ...current, nativeHandle, nativeBinding: { source: 'native-hook' as const, run: control.run, observedAt: 2 }, updatedAt: 2 }
 await store.compareAndSwap(current, bound)
 originalStore = await readFile(store.path)
 return bound
}

it.each([true, false])('completes source opening when the first confirmed binding arrives after discovery (visible: %s)', async visible => {
 const bound = await openBeforeFirstBinding()
 const original = sample()!.accepted!
 const count = consumerRequests.length
 await act(async () => root.render(<Reading visible={visible} runId="other-run" facts={{ ...bound, nativeBinding: { ...bound.nativeBinding, run: { runId: 'other-run' } } }} />))
 await mountReading(visible, control.run.runId, { ...bound, nativeBinding: { ...bound.nativeBinding, run: { runId: 'other-run' } } })
 await flush()
 expect(consumerRequests).toHaveLength(count)
 if (!visible) {
  await mountReading(false, control.run.runId, bound)
  await flush()
  expect(consumerRequests).toHaveLength(count)
 }
 await mountReading(true, control.run.runId, bound)
 await waitReading(() => {
  expect(ids().at(-1)).toBe('original-59')
  expect(container.textContent).toContain('Captured before discovery')
  expect(container.textContent).not.toContain('Conversation reading interrupted')
  expect(container.textContent).not.toContain('Native source changed')
  expect(sample()?.accepted?.scope.sources).toContainEqual(original.scope.sources.find(source => source.kind === 'captured'))
 })
 for (let i = 0; i < 8; i++) await mountReading(true, control.run.runId, { ...bound, nativeBinding: { ...bound.nativeBinding, observedAt: i + 3 } })
 await flush()
 expect(consumerRequests.slice(count).filter(input => !input.view && !input.cursor).map(input => input.nativeSource))
  .toEqual([{ providerId: 'claude', nativeSessionId: native }])
 expect(client.observeSessionHistory).toHaveBeenCalledTimes(1)
 const accepted = sample()!.accepted!, reads = consumerRequests.length
 const changed = { ...bound, nativeHandle: { kind: 'provider' as const, providerId: 'claude' as const, sessionId: 'other-confirmed-source' } }
 await store.compareAndSwap(bound, changed)
 originalStore = await readFile(store.path)
 await mountReading(true, control.run.runId, changed)
 await flush()
 expect(container.textContent).toContain('Native source changed')
 expect(sample()?.accepted?.id).toBe(accepted.id)
 expect(ids().at(-1)).toBe('original-59')
 expect(consumerRequests).toHaveLength(reads)
})

function holdFirstSourcePage() {
 let start!: (signal: AbortSignal) => void, release!: () => void
 const started = new Promise<AbortSignal>(resolve => { start = resolve })
 const pending = new Promise<void>(resolve => { release = resolve })
 const read = vi.mocked(api.conversation.readAgentConversation), original = read.getMockImplementation()!
 read.mockImplementationOnce(async (...args) => {
  const result = await original(...args)
  start(args[1]!.signal!); await pending
  return result
 })
 return { started, release }
}

it.each(['reading', 'held'] as const)('retains the original captured selection when the target changes during source opening (%s)', async phase => {
 const bound = await openBeforeFirstBinding()
 const accepted = sample()!.accepted!
 await followAt(900); await followAt(300)
 const body = [...container.querySelectorAll('p')].find(node => node.textContent === 'Captured before discovery')!
 expect(body).toBeTruthy()
 const range = document.createRange(), selection = window.getSelection()!
 range.selectNodeContents(body); await act(async () => selection.addRange(range))
 const page = holdFirstSourcePage()
 try {
  await store.applyTimelineMutation({ type: 'update', agentSessionId: sid, itemId: 'saved-prompt', content: 'Revised original prompt', updatedAt: 2 })
  originalStore = await readFile(store.path)
  await mountReading(true, control.run.runId, bound)
  const signal = await act(async () => page.started)
  if (phase === 'held') {
   await act(async () => page.release())
   await waitReading(() => expect(sample()).toMatchObject({ held: true, inFlight: false, watch: { windowId: accepted.id } }))
  }
  const changed = { ...bound, nativeHandle: { kind: 'provider' as const, providerId: 'claude' as const, sessionId: 'changed-source' } }
  await store.compareAndSwap(bound, changed)
  originalStore = await readFile(store.path)
  await mountReading(true, control.run.runId, changed)
  await act(async () => page.release())
  await flush()
  expect(signal.aborted).toBe(true)
  expect(ids()).toEqual([])
  expect(sample()?.accepted?.id).toBe(accepted.id)
  expect(container.textContent).toContain('Conversation reading interrupted')
  expect(body.isConnected).toBe(true)
  expect(selection.getRangeAt(0)).toBe(range)
  expect(selection.toString()).toBe('Captured before discovery')
  expect(viewport().scrollTop).toBe(300)
  await act(async () => { selection.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
  await flush()
  expect(sample()).toMatchObject({ held: false, accepted: { id: accepted.id }, watch: { bound: true, windowId: accepted.id } })
  expect(ids()).toEqual([])
  await act(async () => client['persistAndPublishTimeline']({ type: 'append', agentSessionId: sid, item: {
   id: 'after-replacement', agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete',
   title: 'Saved input', content: 'Still reading original captured updates', createdAt: 3, updatedAt: 3
  } }, { source: 'agentmux', observedAt: 3 }, 'local'))
  originalStore = await readFile(store.path)
  await waitReading(() => expect(container.textContent).toContain('Still reading original captured updates'))
  expect(sample()?.accepted?.id).toBe(accepted.id)
  expect(ids()).toEqual([])
  expect(consumerRequests.filter(input => input.nativeSource && !input.cursor).map(input => input.nativeSource?.nativeSessionId)).toEqual([native])
 } finally { page.release() }
})

it('advances the bounded captured tail after source opening without an active selection', async () => {
 const bound = await openBeforeFirstBinding()
 await followAt(900)
 for (let i = 1; i <= 101; i++) await store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: {
  id: 'tail-' + i, agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete',
  title: 'Saved input', content: 'Tail input ' + i, createdAt: i + 1, updatedAt: i + 1
 } })
 originalStore = await readFile(store.path)
 await mountReading(true, control.run.runId, bound)
 await waitReading(() => {
  expect(ids().at(-1)).toBe('original-59')
  expect(container.textContent).toContain('Tail input 101')
  expect(container.textContent).not.toContain('Captured before discovery')
  expect(sample()).toMatchObject({ held: false, inFlight: false, dirty: false, watch: { bound: true } })
 })
 await publishReadable(60, 2)
})

it('resumes source opening only on renewed visibility after the first binding read was cancelled', async () => {
 const bound = await openBeforeFirstBinding()
 const page = holdFirstSourcePage()
 try {
  await mountReading(true, control.run.runId, bound)
  const signal = await act(async () => page.started)
  await mountReading(false, control.run.runId, bound)
  await act(async () => page.release())
  await flush()
  expect(signal.aborted).toBe(true)
  expect(ids()).toEqual([])
  expect(consumerRequests.filter(input => input.nativeSource)).toHaveLength(1)
  await mountReading(true, control.run.runId, bound)
  await waitReading(() => expect(ids().at(-1)).toBe('original-59'))
  expect(container.textContent).not.toContain('Native source changed')
  expect(consumerRequests.filter(input => input.nativeSource && !input.cursor)).toHaveLength(2)
 } finally { page.release() }
})

it('keeps explicit Current authoritative when the late source opening receipt arrives', async () => {
 const bound = await openBeforeFirstBinding()
 const page = holdFirstSourcePage()
 try {
  await mountReading(true, control.run.runId, { ...bound, nativeConfirmation: { operationId: 'current-binding', run: control.run,
   previousNativeHandle: bound.nativeHandle, nativeHandle: bound.nativeHandle, candidateObservedAt: 1, observedAt: 2, basis: 'current-main' } })
  const signal = await act(async () => page.started)
  const current = [...container.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Current source')!
  await act(async () => current.click())
  await waitReading(() => expect(ids().at(-1)).toBe('original-59'))
  const accepted = sample()!.accepted!
  await act(async () => page.release())
  await flush()
  expect(signal.aborted).toBe(true)
  expect(sample()?.accepted?.id).toBe(accepted.id)
  expect(container.textContent).not.toContain('Native source changed')
  expect(consumerRequests.filter(input => input.nativeSource && !input.cursor)).toHaveLength(2)
 } finally { page.release() }
})

it('keeps failed source opening actionable and retries only the confirmed native target', async () => {
 const bound = await openBeforeFirstBinding()
 const accepted = sample()!.accepted!
 const read = vi.mocked(api.conversation.readAgentConversation)
 read.mockRejectedValueOnce(new Error('Confirmed source could not be read'))
 await mountReading(true, control.run.runId, bound)
 await waitReading(() => expect(container.textContent).toContain('Confirmed source could not be read'))
 const count = read.mock.calls.length
 await mountReading(true, control.run.runId, { ...bound, nativeBinding: { ...bound.nativeBinding, observedAt: 3 } })
 await flush()
 expect(sample()?.accepted?.id).toBe(accepted.id)
 expect(read.mock.calls).toHaveLength(count)
 expect(container.textContent).toContain('Confirmed source could not be read')
 await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Retry reading"]')!.click())
 await waitReading(() => expect(ids().at(-1)).toBe('original-59'))
 expect(read.mock.calls[count]?.[0].nativeSource).toEqual({ providerId: 'claude', nativeSessionId: native })
 expect(container.textContent).not.toContain('Native source changed')
})

it('renders the confirmed original page before a slow current-source watch completes', async () => {
 const provider = nativeReader(), originalChanges = provider.readConversationChanges.bind(provider)
 const read = vi.mocked(api.conversation.readAgentConversation), originalRead = read.getMockImplementation()!
 let releaseFirst!: () => void
 const firstHeld = new Promise<void>(resolve => { releaseFirst = resolve })
 let firstPageReady = false
 read.mockImplementation(async (...args) => {
  const page = await originalRead(...args)
  if (!firstPageReady) { firstPageReady = true; await firstHeld }
  return page
 })
 let release!: () => void
 const delayed = new Promise<void>(resolve => { release = resolve })
 let opening = false
 vi.spyOn(provider, 'readConversationChanges').mockImplementation(async context => {
  if (context.tail) { opening = true; await delayed }
  return originalChanges(context)
 })
 try {
  await mountReading()
  await waitReading(() => expect(firstPageReady, 'The original Core first page is independently obtained').toBe(true))
  expect(vi.mocked(api.conversation.observeConversation).mock.calls, 'Discovery must not compete with the held first legal page').toEqual([])
  expect(opening).toBe(false)
  expect(container.querySelector('.activity-feed[data-initial-reading] > .activity-feed__reading-header[data-initial-reading] > .activity-feed__empty-reading')
   ?.getAttribute('data-loading-phase')).toBe('loading')
  await act(async () => releaseFirst())
  await waitReading(() => expect(opening).toBe(true))
  await waitReading(() => expect(ids().at(-1), 'The original readable DOM must precede auxiliary source discovery').toBe('original-59'))
  expect(container.querySelector('.activity-feed[data-initial-reading], .activity-feed__reading-header[data-initial-reading]')).toBeNull()
  const accepted = sample()!.accepted!
  expect(accepted.scope.sources).toContainEqual({ kind: 'native', providerId: 'claude', nativeSessionId: native })
  await waitReading(() => expect(sample()?.loading).toBe(false))
  const last = container.querySelector('[data-native-record-id="original-59"]')!
  await act(async () => release())
  await waitReading(() => expect(sample()?.watch).toMatchObject({ bound: true, windowId: accepted.id }))
  await publishReadable(60, 1)
  expect(last.isConnected).toBe(true)
  expect(sample()?.accepted?.id).toBe(accepted.id)
  expect(consumerRequests.filter(input => !input.cursor && !input.view)).toHaveLength(1)
 } finally {
  releaseFirst(); release()
  await waitReading(() => expect(ids()).toContain('original-59'))
 }
})

it('keeps the accepted frame while an explicit Current discovers its original native source', async () => {
 const facts: AgentNativeSourceFacts = { nativeConfirmation: { operationId: 'original-native-confirmation', run: stored.run,
  previousNativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'previous-source' },
  nativeHandle: stored.nativeHandle, candidateObservedAt: 1, observedAt: 2, basis: 'run-main-candidate' } }
 await render(true, control.run.runId, facts)
 const accepted = sample()!.accepted!, last = container.querySelector('[data-native-record-id="original-59"]')!
 const observe = vi.mocked(api.conversation.observeConversation), originalObserve = observe.getMockImplementation()!
 let release!: () => void, discoveryReady = false
 const held = new Promise<void>(resolve => { release = resolve })
 observe.mockImplementation(async (...args) => {
  const handle = await originalObserve(...args)
  if (!args[0].view) { discoveryReady = true; await held }
  return handle
 })
 const count = consumerRequests.length
 try {
  const current = [...container.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Current source')!
  expect(current).toBeDefined()
  await act(async () => current.click())
  await waitReading(() => expect(discoveryReady, 'Explicit Current with an accepted frame asks the real current source').toBe(true))
  expect(consumerRequests).toHaveLength(count)
  expect(sample()?.accepted?.id).toBe(accepted.id)
  expect(last.isConnected).toBe(true)
  await act(async () => release())
  await waitReading(() => {
   expect(sample()?.accepted?.id).not.toBe(accepted.id)
   expect(ids().at(-1)).toBe('original-59')
  })
  expect(consumerRequests.at(-1)?.nativeSource).toEqual({ providerId: 'claude', nativeSessionId: native })
 } finally { release() }
})

it.each(['watch catch-up', 'original append', 'opening handoff'] as const)('keeps the original automatic Earlier active until %s is resolved', async trigger => {
 const pending = Promise.withResolvers<void>()
 if (trigger === 'opening handoff') {
  const captured = store[readCapturedHistoryOpening].bind(store)
  vi.spyOn(store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => {
   await pending.promise
   return captured(...args)
  })
 }
 const denseRecord = (index: number) => ({ ...record(index), timestamp: new Date(_hygiene_fixtureTime(-37225600000) + index * 60_000).toISOString() })
 await writeFile(transcript, Array.from({ length: 150 }, (_, index) => JSON.stringify(denseRecord(index))).join('\n') + '\n')
 expectedTranscript = await readFile(transcript)
 const observe = vi.mocked(api.conversation.observeConversation), originalObserve = observe.getMockImplementation()!
 let releaseWatch!: () => void, releaseEarlier!: () => void
 const watchHeld = new Promise<void>(resolve => { releaseWatch = resolve })
 const earlierHeld = new Promise<void>(resolve => { releaseEarlier = resolve })
 let watchReady = false, earlierReady = false, earlierSignal: AbortSignal | undefined
 observe.mockImplementation(async (...args) => {
  const handle = await originalObserve(...args)
  if (args[0].view && !watchReady) { watchReady = true; await watchHeld }
  return handle
 })
 const inspect = vi.mocked(api.conversation.readAgentConversation), originalInspect = inspect.getMockImplementation()!
 const changes = vi.mocked(api.conversation.readConversationChanges)
 inspect.mockImplementation(async (...args) => {
  const page = await originalInspect(...args)
  if (args[0].preserveCurrent && !earlierReady) { earlierReady = true; earlierSignal = args[1]?.signal; await earlierHeld }
  return page
 })
 const freshReads = () => consumerRequests.filter(input => !input.cursor && !input.view)
 try {
  await mountReading()
  await waitReading(() => {
   expect(watchReady).toBe(true); expect(earlierReady).toBe(true)
   expect(ids()).toHaveLength(100); expect(ids().at(-1)).toBe('original-149')
  })
  const accepted = sample()!.accepted!
  const last = container.querySelector('[data-native-record-id="original-149"]')!
  expect(earlierSignal?.aborted).toBe(false)
  await act(async () => releaseWatch())
  await waitReading(() => expect(sample()?.watch).toMatchObject({ bound: true, windowId: accepted.id }))
  expect(earlierSignal?.aborted, 'A prepared watch catch-up must not cancel the already issued Earlier read').toBe(false)
  expect(freshReads()).toHaveLength(1)
  expect(changes).not.toHaveBeenCalled()
  expect(sample()?.accepted?.id).toBe(accepted.id)
  expect(last.isConnected).toBe(true)
  if (trigger === 'opening handoff') {
   expect(container.querySelector('[data-conversation-gap="AGENT_CONVERSATION_SOURCE_OPENING"]')).not.toBeNull()
   vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
   try {
    await act(async () => releaseEarlier())
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(changes).toHaveBeenCalledTimes(1)
   } finally { vi.useRealTimers() }
   pending.resolve()
   await waitReading(() => {
    expect(ids()).toHaveLength(150)
    expect(sample()?.accepted?.id).toBe(accepted.id)
    expect(sample()?.accepted?.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual(['captured', 'native'])
   })
   expect(last.isConnected).toBe(true)
  } else if (trigger === 'original append') {
   await publish(150, 1, denseRecord)
   await waitReading(() => expect(ids().at(-1), 'A real native append is readable before the held Earlier reply').toBe('original-150'))
   expect(earlierSignal?.aborted).toBe(true)
   expect(freshReads()).toHaveLength(2)
   const next = sample()?.accepted?.id
   expect(next).not.toBe(accepted.id)
   await act(async () => releaseEarlier())
   await flush()
   expect(sample()?.accepted?.id).toBe(next)
   expect(ids().at(-1)).toBe('original-150')
  } else {
   await act(async () => releaseEarlier())
   await waitReading(() => {
    expect(ids()[0]).toBe('original-0')
    expect(changes).toHaveBeenCalledTimes(1)
    expect(sample()).toMatchObject({ dirty: false, inFlight: false })
   })
   expect(ids()).toHaveLength(150)
   expect(sample()?.accepted?.id).toBe(accepted.id)
   expect(last.isConnected).toBe(true)
   expect(freshReads()).toHaveLength(1)
  }
 } finally { pending.resolve(); releaseWatch(); releaseEarlier() }
})

it('a slow view watch keeps the exact first window readable and permits Earlier while the original source stays connected', async () => {
 await publish(60, 65)
 const observe = vi.mocked(api.conversation.observeConversation)
 const originalObserve = observe.getMockImplementation()!
 let finishOpening!: () => void
 const delayed = new Promise<void>(resolve => { finishOpening = resolve })
 let sourceClosed: AbortSignal | undefined
 let openingReached = false
 observe.mockImplementation(async (...args) => {
  const handle = await originalObserve(...args)
  if (!args[0].view) sourceClosed = handle.closed
  else if (!openingReached) { openingReached = true; await delayed }
  return handle
 })
 try {
  await mountReading()
  await waitReading(() => { expect(openingReached).toBe(true); expect(sourceClosed).toBeDefined(); expect(ids().at(-1)).toBe('original-124') })
  expect(sample()!.watch.binding).toBe(true)
  const accepted = sample()!.accepted!
  expect(accepted.recordCount).toBe(100)
  expect(sourceClosed?.aborted).toBe(false)
  const originalBody = container.querySelector<HTMLElement>('[data-native-record-id="original-25"] .log-turn__body')!
  expect(originalBody).not.toBeNull()
  const earlier = [...container.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Earlier')!
  expect(earlier).toBeDefined()
  expect(earlier.disabled, 'A readable first view may page while its observation is still opening').toBe(false)
  await act(async () => earlier.click())
  await waitReading(() => expect(ids()[0]).toBe('original-0'))
  expect(ids()).toHaveLength(125)
  expect(sample()?.accepted?.id).toBe(accepted.id)
  expect(container.querySelector('[data-native-record-id="original-25"] .log-turn__body')).toBe(originalBody)
  expect(sourceClosed?.aborted, 'Paging in the same view cannot release the original source witness').toBe(false)
  expect(observe.mock.calls.map(([input]) => Boolean(input.view))).toEqual([false, true])

  await publish(125, 1)
  await act(async () => finishOpening())
  await waitReading(() => expect(ids().at(-1)).toBe('original-125'))
  expect(ids()).toEqual(Array.from({ length: 126 }, (_, index) => `original-${index}`))
  expect(sample()?.accepted?.id).toBe(accepted.id)
  expect(sample()?.watch).toMatchObject({ bound: true, binding: false, closed: false })
  expect(sourceClosed?.aborted).toBe(true)
  expect(observe.mock.calls.map(([input]) => Boolean(input.view))).toEqual([false, true])
 } finally { finishOpening() }
})

it('commits a returned Earlier page during view-watch recovery after the first observation fails', async () => {
 await publish(60, 65)
 const observe = vi.mocked(api.conversation.observeConversation), observeOriginal = observe.getMockImplementation()!
 const inspect = vi.mocked(api.conversation.readAgentConversation), inspectOriginal = inspect.getMockImplementation()!
 const firstWatchFailure = Promise.withResolvers<void>(), recovery = Promise.withResolvers<void>()
 let watches = 0, recoveryPending = false, earlierRequested = false
 let earlierPage: Awaited<ReturnType<AgentMuxClient['readAgentConversation']>> | undefined
 observe.mockImplementation(async (...args) => {
  if (!args[0].view) return observeOriginal(...args)
  if (++watches === 1) {
   await firstWatchFailure.promise
   throw Object.assign(new Error('The original view observation is unavailable'), { code: 'CONTROL_UNAVAILABLE' })
  }
  const handle = await observeOriginal(...args)
  recoveryPending = true
  await recovery.promise
  return handle
 })
 inspect.mockImplementation(async (...args) => {
  const page = await inspectOriginal(...args)
  if (earlierRequested && args[0].cursor && page.items.some(entry => entry.kind === 'item' &&
   entry.item.records.some(record => record.reference?.source.recordId === 'original-0'))) earlierPage = page
  return page
 })
 try {
  await mountReading()
  await waitReading(() => {
   expect(sample()?.watch.binding).toBe(true)
   expect(ids().at(-1)).toBe('original-124')
  })
  const accepted = sample()!.accepted!
  const retained = container.querySelector('[data-native-record-id="original-124"]')!
  const earlier = [...container.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Earlier')!
  // Start explicit navigation before the reconnect timer can fetch its own frame.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
   await act(async () => firstWatchFailure.resolve())
   expect(sample()?.observationError?.code).toBe('CONTROL_UNAVAILABLE')
   expect(earlier.disabled).toBe(false)
   earlierRequested = true
   await act(async () => earlier.click())
  } finally { vi.useRealTimers() }
  await waitReading(() => {
   expect(earlierPage).toMatchObject({ agentSessionId: sid, sourceHostId: 'local', window: { id: accepted.id, complete: true } })
   expect(recoveryPending).toBe(true)
   expect(sample()?.watch).toMatchObject({ binding: true, bound: false })
  })
  await waitReading(() => {
   expect(ids()[0], 'The returned Earlier frame is readable while recovery of its watch is pending').toBe('original-0')
  }, 500)
  expect(sample()?.accepted?.id).toBe(accepted.id)
  expect(ids()).toEqual(Array.from({ length: 125 }, (_, index) => `original-${index}`))
  expect(container.querySelector('[data-native-record-id="original-124"]')).toBe(retained)
  await appendFile(transcript, JSON.stringify(record(125)) + '\n')
  expectedTranscript = await readFile(transcript)
  await act(async () => recovery.resolve())
  await waitReading(() => expect(ids().at(-1)).toBe('original-125'))
  expect(ids()).toEqual(Array.from({ length: 126 }, (_, index) => `original-${index}`))
  expect(sample()?.accepted?.id).toBe(accepted.id)
 } finally { firstWatchFailure.resolve(); recovery.resolve() }
})

it('shows the native opening before a blocked saved delta and follows more to an unannounced input', async () => {
 // Commit directly to the original Store, without publishing an invalidation.
 const save = async (id: string, content: string, sequence: number) => {
  await store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: {
   id, agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete',
   title: 'Saved input', content, createdAt: sequence, updatedAt: sequence
  } })
  originalStore = await readFile(store.path)
 }
 await save('initial-input', 'Saved before native opening', 1)
 const provider = nativeReader(), nativePage = provider.readSessionHistoryPage.bind(provider)
 const captured = store[readCapturedProcessHistory].bind(store)
 const opening = Promise.withResolvers<void>(), delta = Promise.withResolvers<void>()
 const pages = vi.spyOn(provider, 'readSessionHistoryPage').mockImplementationOnce(async input => {
  await opening.promise; return nativePage(input)
 })
 const saved = vi.spyOn(store, readCapturedProcessHistory).mockImplementation(async (...args) => {
  if (args[1]?.afterSequence !== undefined) await delta.promise
  return captured(...args)
 })
 const observe = vi.mocked(api.conversation.observeConversation), original = observe.getMockImplementation()!
 // Withhold the opening wake so only the actual more receipt can drive the next read.
 observe.mockImplementation((input, receive, options) => original(input, event => {
  if (!input.view || event.code !== CONVERSATION_SOURCE_OPENING_READY) receive(event)
 }, options))
 const changes = vi.mocked(api.conversation.readConversationChanges)
 try {
  await mountReading()
  await waitReading(() => {
   expect(container.textContent).toContain('Saved before native opening')
   expect(sample()).toMatchObject({ inFlight: true, watch: { bound: true } })
   expect(saved.mock.calls.some(([, query]) => query?.afterSequence !== undefined)).toBe(true)
  })
  const first = sample()!.accepted!, feed = viewport()
  const lower = first.checkpoint.frontier.cuts.find(cut => cut.kind === 'captured')!
  expect(first.checkpoint.frontier.cuts).toEqual([lower])
  expect(ids()).toEqual([])
  expect(changes.mock.calls[0]![0].checkpoint).toEqual(first.checkpoint)
  await save('silent-input', 'Saved while the first delta waited', 2)
  await act(async () => opening.resolve())
  const latest = () => container.querySelector('[data-native-record-id="original-59"]')
  await waitReading(() => expect(latest()?.textContent).toContain('Original reply 59'))
  const retained = latest()!
  const page = await changes.mock.results[0]!.value
  expect(page).toMatchObject({ more: true, window: { id: first.id, complete: true } })
  expect(page.checkpoint.frontier.cuts).toContainEqual(lower)
  expect(container.textContent).toContain('Saved before native opening')
  expect(container.textContent).not.toContain('Saved while the first delta waited')
  await act(async () => delta.resolve())
  await waitReading(() => {
   expect(container.textContent).toContain('Saved while the first delta waited')
   expect(sample()).toMatchObject({ dirty: false, inFlight: false, accepted: { id: first.id, recordCount: 62 }, watch: { invalidations: 0 } })
  })
  expect(changes.mock.calls[1]![0].checkpoint).toEqual(page.checkpoint)
  expect(saved.mock.calls.filter(([, query]) => query?.epoch === lower.epoch && query.afterSequence === lower.sequence)).toHaveLength(2)
  expect(viewport()).toBe(feed)
  expect(latest()).toBe(retained)
  expect(pages).toHaveBeenCalledTimes(1)
 } finally { opening.resolve(); delta.resolve() }
})

it('finishes the active empty-cut probe under repeated same-source notifications', async () => {
 expectedTranscript = Buffer.from('')
 await writeFile(transcript, expectedTranscript)
 const captured = store[readCapturedHistoryOpening].bind(store)
 const ready = Promise.withResolvers<void>(), delta = Promise.withResolvers<void>()
 vi.spyOn(store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => {
  await ready.promise
  return captured(...args)
 })
 const provider = nativeReader(), read = provider.readConversationChanges.bind(provider)
 let probes = 0
 vi.spyOn(provider, 'readConversationChanges').mockImplementation(async input => {
  // Freeze the empty result before the writes. A queued notice must
  // still sample the same cut again after this reply arrives.
  const result = await read(input)
  if (!input.tail) { probes++; await delta.promise }
  return result
 })
 try {
  await mountReading()
  await waitReading(() => expect(probes).toBe(1), 3500)
  const first = sample()!.accepted!
  expect(first.recordCount).toBe(0)
  const changes = vi.mocked(api.conversation.readConversationChanges)
  const pending = changes.mock.calls[0]![1]!.signal!
  for (let i = 0; i < 3; i++) {
   await appendFile(transcript, JSON.stringify(record(61 + i)) + '\n')
   expectedTranscript = await readFile(transcript)
   await act(async () => observation?.({ agentSessionId: sid, source: { providerId: 'claude', nativeSessionId: native }, kind: 'invalidated' }))
   await act(async () => { await new Promise(resolve => setTimeout(resolve, 90)) })
   expect(pending.aborted).toBe(false)
  }
  expect(probes).toBe(1)
  await act(async () => delta.resolve())
  await waitReading(() => expect(ids()).toEqual(['original-61', 'original-62', 'original-63']), 3500)
  expect(sample()?.accepted?.id).toBe(first.id)
  await act(async () => ready.resolve())
  await waitReading(() => expect(sample()).toMatchObject({ dirty: false, inFlight: false, accepted: { id: first.id, recordCount: 3 } }))
 } finally { ready.resolve(); delta.resolve() }
})

it('admits the saved opening while the empty native cut is still being sampled', async () => {
 expectedTranscript = Buffer.from('')
 await writeFile(transcript, expectedTranscript)
 await store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: {
  id: 'saved-first', agentSessionId: sid, kind: 'assistant_message', source: 'native-hook', status: 'complete',
  title: 'Saved reply', content: 'Visible before the native delta', createdAt: 1, updatedAt: 1
 } })
 originalStore = await readFile(store.path)
 const captured = store[readCapturedHistoryOpening].bind(store)
 const ready = Promise.withResolvers<void>(), delta = Promise.withResolvers<void>()
 vi.spyOn(store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => {
  await ready.promise
  return captured(...args)
 })
 const provider = nativeReader(), read = provider.readConversationChanges.bind(provider)
 let sampling = false
 vi.spyOn(provider, 'readConversationChanges').mockImplementation(async input => {
  if (!input.tail) { sampling = true; await delta.promise }
  return read(input)
 })
 try {
  await mountReading()
  await waitReading(() => expect(sampling).toBe(true), 3500)
  const first = sample()!.accepted!
  expect(first.recordCount).toBe(0)
  await act(async () => ready.resolve())
  const saved = () => container.querySelector('[data-captured-reply-observation="saved-first"]')
  await waitReading(() => expect(saved()).not.toBeNull(), 3500)
  await act(async () => delta.resolve())
  await waitReading(() => expect(sample()).toMatchObject({ dirty: false, inFlight: false, accepted: { id: first.id, recordCount: 1 } }))
  expect(saved()).not.toBeNull()
 } finally { ready.resolve(); delta.resolve() }
})

it.each([
 { count: 0, notify: false }, { count: 0, notify: true }, { count: 60, notify: true }
])('shows a first append before the saved opening returns ($count native records, notice: $notify)', async ({ count, notify }) => {
 if (!count) { expectedTranscript = Buffer.from(''); await writeFile(transcript, expectedTranscript) }
 await store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: {
  id: 'late-saved', agentSessionId: sid, kind: 'assistant_message', source: 'native-hook', status: 'complete',
  title: 'Saved reply', content: 'Saved before opening', createdAt: 1, updatedAt: 1
 } })
 originalStore = await readFile(store.path)
 const captured = store[readCapturedHistoryOpening].bind(store)
 const ready = Promise.withResolvers<void>()
 const openings = vi.spyOn(store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => {
  await ready.promise
  return captured(...args)
 })
 const changes = vi.spyOn(nativeReader(), 'readConversationChanges')
 const observe = vi.mocked(api.conversation.observeConversation), original = observe.getMockImplementation()!
 const install = Promise.withResolvers<void>()
 observe.mockImplementation(async (input, receive, options) => {
  if (!input.view) return original(input, receive, options)
  if (!notify) await install.promise
  const handle = await original(input, receive, options)
  if (notify) await install.promise
  return handle
 })
 try {
  await mountReading()
  await waitReading(() => expect(sample()?.watch.binding).toBe(true))
  const first = sample()!.accepted!
  expect(first.recordCount).toBe(count)
  const cut = first.checkpoint.frontier.cuts.find(source => source.kind === 'native')!
  if (notify) {
   await waitReading(() => expect(observation).toBeTruthy())
   await publish(61, 1)
   await waitReading(() => expect(sample()?.watch.invalidations).toBe(1))
  } else {
   await appendFile(transcript, JSON.stringify(record(61)) + '\n')
   expectedTranscript = await readFile(transcript)
   await act(async () => install.resolve())
  }
  const reply = () => container.querySelector('[data-native-record-id="original-61"]')
  await waitReading(() => expect(reply()?.textContent ?? '').toContain('Original reply 61'), 3500)
  const displayed = reply()
  expect(sample()?.watch.invalidations).toBe(notify ? 1 : 0)
  expect(changes.mock.calls.filter(([input]) => !input.tail && input.after === cut.checkpoint.cursor)).toHaveLength(1)
  expect(sample()?.accepted?.id).toBe(first.id)
  await act(async () => { install.resolve(); ready.resolve() })
  await waitReading(() => {
   expect(sample()).toMatchObject({ dirty: false, inFlight: false, accepted: { id: first.id, recordCount: count + 2 } })
   expect(container.querySelectorAll('[data-captured-reply-observation="late-saved"]')).toHaveLength(1)
  })
  expect(reply()).toBe(displayed)
  expect(ids().filter(id => id === 'original-61')).toHaveLength(1)
  expect(openings).toHaveBeenCalledTimes(1)
  expect(consumerRequests.filter(input => !input.view && !input.cursor)).toHaveLength(1)
 } finally { install.resolve(); ready.resolve() }
})

it.each([true, false])('makes first visible content independent of the view watch when captured opens last (native first empty: %s)', async nativeEmpty => {
 if (nativeEmpty) { expectedTranscript = Buffer.from(''); await writeFile(transcript, expectedTranscript) }
 await store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: {
  id: 'captured-opening-reply', agentSessionId: sid, kind: 'assistant_message', source: 'native-hook', status: 'complete',
  title: 'Original reply', content: 'Original captured opening body', createdAt: 1, updatedAt: 1
 } })
 originalStore = await readFile(join(directory, 'sessions.json'))
 const captured = store[readCapturedHistoryOpening].bind(store)
 const heldPage = Promise.withResolvers<void>(), heldWatch = Promise.withResolvers<void>(), refined = Promise.withResolvers<void>()
 vi.spyOn(store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => { await heldPage.promise; return captured(...args) })
 const observe = vi.mocked(api.conversation.observeConversation), original = observe.getMockImplementation()!
 const changes = vi.mocked(api.conversation.readConversationChanges)
 const nativeChanges = vi.spyOn(nativeReader(), 'readConversationChanges')
 const watched: string[] = [], delayed: Array<() => void> = []
 let capturedReady = false, oldWatch: AbortSignal | undefined
 observe.mockImplementation(async (input, receive, options) => {
  if (!input.view) return original(input, receive, options)
  const generation = watched.push(input.view)
  if (generation === 2 && !nativeEmpty) await refined.promise
  const handle = await original(input, nativeEmpty || generation !== 1 ? receive : event => {
   // Only the old subscription delivers its last event late.
   if (event.code === CONVERSATION_SOURCE_OPENING_READY && event.source.kind === 'captured') capturedReady = true
   else if (event.source.kind === 'captured' && event.kind === 'invalidated') { delayed.push(() => receive(event)); return }
   receive(event)
  }, options)
  if (generation === 1) { oldWatch = handle.closed; await heldWatch.promise }
  return handle
 })
 try {
  await mountReading()
  await waitReading(() => expect(sample()?.watch.binding).toBe(true), 1000)
  const first = sample()!.accepted!
  if (nativeEmpty) {
   expect(first.recordCount).toBe(0)
   expect(container.querySelector('[data-conversation-gap="AGENT_CONVERSATION_SOURCE_OPENING"]')).not.toBeNull()
   heldPage.resolve()
   const observation = '[data-captured-reply-observation="captured-opening-reply"]'
   await waitReading(() => expect(container.querySelector(observation)).not.toBeNull())
   await act(async () => container.querySelector<HTMLButtonElement>(observation + ' button[aria-expanded="false"]')!.click())
   expect(container.querySelector(observation)?.textContent).toContain('Original captured opening body')
  } else {
   expect(ids().at(-1)).toBe('original-59')
   expect(sample()?.inFlight).toBe(false)
  }
  expect(sample()?.accepted?.id).toBe(first.id)
  expect(sample()?.watch.bound).toBe(false)
  expect(consumerRequests.filter(input => !input.cursor && !input.view)).toHaveLength(1)
  if (!nativeEmpty) {
   const cuts = first.checkpoint.frontier.cuts
   expect(cuts.map(cut => cut.kind)).toEqual(['native'])
   const nativeCut = cuts.find(cut => cut.kind === 'native')!
   heldPage.resolve()
   await waitReading(() => expect(capturedReady).toBe(true))
   expect(sample()?.watch.bound).toBe(false)
   // Both halves are already ready. This is the opening handoff, not a burst of writes.
   vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
   try {
    await act(async () => heldWatch.resolve())
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(changes.mock.calls.map(([input]) => input.checkpoint)).toEqual([first.checkpoint])
   } finally { vi.useRealTimers() }
   await waitReading(() => {
    expect(watched).toHaveLength(2)
    expect(sample()).toMatchObject({ dirty: false, inFlight: false, watch: { binding: true }, accepted: { id: first.id, recordCount: 61 } })
   })
   const joined = sample()!.accepted!
   expect(joined.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual(['captured', 'native'])
   const starts = () => changes.mock.calls.map(([input]) => input).filter(input => !input.cursor && !input.source)
   expect(starts().map(input => originalRelativeConversationView(input.view) ?? input.view)).toEqual(watched)
   expect(starts().map(input => input.checkpoint)).toEqual([first.checkpoint, joined.checkpoint])
   // The more read completed, but the epoch-qualified observer has not
   // started. Its catch-up must cover an update whose old notice arrives late.
   await act(async () => client['persistAndPublishTimeline']({ type: 'append', agentSessionId: sid, item: {
    id: 'later-input', agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete',
    title: 'Saved input', content: 'Saved during observation handoff', createdAt: 3, updatedAt: 3
   } }, { source: 'agentmux', observedAt: 3 }, 'local'))
   originalStore = await readFile(store.path)
   await waitReading(() => expect(delayed).toHaveLength(1))
   expect(oldWatch?.aborted).toBe(false)
   await act(async () => refined.resolve())
   await waitReading(() => {
    expect(oldWatch?.aborted).toBe(true)
    expect(sample()).toMatchObject({ dirty: false, inFlight: false, accepted: { id: first.id, recordCount: 62 },
     watch: { binding: false, bound: true, windowId: first.id, invalidations: 0 } })
    expect(container.textContent).toContain('Saved during observation handoff')
   })
   expect(starts()[2]?.checkpoint).toEqual(joined.checkpoint)
   for (const next of starts().slice(3)) expect(next.checkpoint).not.toEqual(joined.checkpoint)
   const settled = changes.mock.calls.length
   await act(async () => delayed[0]!())
   await flush()
   expect(changes).toHaveBeenCalledTimes(settled)
   expect(ids()).toEqual(Array.from({ length: 60 }, (_, index) => `original-${index}`))
   expect(container.querySelectorAll('[data-captured-reply-observation="captured-opening-reply"]')).toHaveLength(1)
   expect(consumerRequests.filter(input => !input.cursor && !input.view)).toHaveLength(1)
   expect(nativeChanges.mock.calls.filter(([input]) => !input.tail && input.after === nativeCut.checkpoint.cursor)).toHaveLength(2)
  }
 } finally { heldPage.resolve(); heldWatch.resolve(); refined.resolve() }
})

it.each([false, true])('catches up once from the original two-source cut after a late first view watch (native wake: %s)', async wake => {
 const provider = nativeReader(), nativePage = provider.readSessionHistoryPage.bind(provider)
 const capturedPage = store[readCapturedHistoryOpening].bind(store)
 const nativeChanges = vi.spyOn(provider, 'readConversationChanges')
 // Release both actual source results together so neither needs a second opening.
 const pages = Promise.withResolvers<void>(), watch = Promise.withResolvers<void>(), install = Promise.withResolvers<void>()
 let ready = 0
 const together = async <T,>(result: T) => { if (++ready === 2) pages.resolve(); await pages.promise; return result }
 vi.spyOn(provider, 'readSessionHistoryPage').mockImplementationOnce(async input => together(await nativePage(input)))
 vi.spyOn(store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => together(await capturedPage(...args)))
 const observe = vi.mocked(api.conversation.observeConversation), original = observe.getMockImplementation()!
 const changes = vi.mocked(api.conversation.readConversationChanges)
 let invalidate: (() => void) | undefined
 observe.mockImplementation(async (input, receive, options) => {
  if (wake) await watch.promise
  const handle = await original(input, receive, options)
  if (input.view && wake) {
   const source = handle.scope.sources.find(source => source.kind === 'native')!
   invalidate = () => receive({ hostId: input.hostId, agentSessionId: sid, sourceHostId: handle.sourceHostId, kind: 'invalidated', source })
   await install.promise
  } else if (input.view) await watch.promise
  return handle
 })
 try {
  await mountReading()
  await waitReading(() => { expect(sample()?.watch.binding).toBe(true); expect(ids().at(-1)).toBe('original-59') })
  const first = sample()!.accepted!, cuts = first.checkpoint.frontier.cuts
  expect(cuts.map(cut => cut.kind)).toEqual(['captured', 'native'])
  expect(changes).not.toHaveBeenCalled()
  if (wake) {
   // Neither observer exists yet. Only the original captured cut witnesses this write.
   await client['persistAndPublishTimeline']({ type: 'append', agentSessionId: sid, item: {
    id: 'watch-gap', agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete',
    title: 'Saved input', content: 'Saved between read and observation', createdAt: 3, updatedAt: 3
   } }, { source: 'agentmux', observedAt: 3 }, 'local')
   originalStore = await readFile(store.path)
   await appendFile(transcript, JSON.stringify(record(60)) + '\n')
   expectedTranscript = await readFile(transcript)
  }
  await act(async () => watch.resolve())
  if (wake) {
   await waitReading(() => expect(invalidate).toBeDefined())
   const saved = vi.spyOn(store, readCapturedProcessHistory)
   await act(async () => {
    install.resolve()
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(sample()).toMatchObject({ dirty: true, watch: { bound: true, windowId: first.id, invalidations: 0 } })
    expect(changes).not.toHaveBeenCalled()
    invalidate!()
   })
   await waitReading(() => expect(sample()).toMatchObject({ dirty: false, inFlight: false, watch: { invalidations: 1 } }))
   await flush()
   expect(ids().at(-1)).toBe('original-60')
   expect(container.textContent).toContain('Original input 60')
   const cut = cuts.find(cut => cut.kind === 'captured')!
   const starts = changes.mock.calls.map(([input]) => input).filter(input => !input.cursor)
   expect(starts[0]?.checkpoint).toEqual(first.checkpoint)
   expect(starts.slice(0, 2).map(input => input.source?.kind ?? 'all')).toEqual(['native', 'all'])
   expect(saved.mock.calls.filter(([, query]) => query?.epoch === cut.epoch && query.afterSequence === cut.sequence)).toHaveLength(1)
   expect(container.textContent).toContain('Saved between read and observation')
   expect(sample()?.accepted).toMatchObject({ id: first.id, recordCount: 62 })
   const nativeCut = cuts.find(cut => cut.kind === 'native')!
   expect(nativeChanges.mock.calls.filter(([input]) => !input.tail && input.after === nativeCut.checkpoint.cursor)).toHaveLength(1)
   return
  }
  await waitReading(() => expect(sample()).toMatchObject({ dirty: false, inFlight: false,
   watch: { binding: false, bound: true, windowId: first.id }, accepted: { id: first.id, recordCount: 60 } }))
  await flush()
  const starts = changes.mock.calls.map(([input]) => input).filter(input => !input.cursor && !input.source)
  expect(starts.map(input => input.checkpoint)).toEqual([first.checkpoint])
  expect(observe.mock.calls.filter(([input]) => input.view)).toHaveLength(1)
  expect(consumerRequests.filter(input => !input.cursor && !input.view)).toHaveLength(1)
  expect(nativeChanges.mock.calls.flatMap(([input]) => input.tail ? [] : [input.after])).toEqual([cuts.find(cut => cut.kind === 'native')!.checkpoint.cursor])
 } finally { pages.resolve(); watch.resolve(); install.resolve() }
})

it('resumes just the queued captured source once after accepting a held update', async () => {
 let hold = false, view!: ReturnType<typeof useConversationView>
 function Reader() {
  view = useConversationView(api.conversation, { hostId: 'local', agentSessionId: sid }, true, { beforeCommit: () => !hold })
  const reading = view.reading
  return <ConversationView sessionId={sid} page={reading?.historyPage ?? null} timeline={reading?.captured}
   records={reading?.records ?? []} originalRecords={reading?.originalRecords ?? []} />
 }
 const append = async (id: string, content: string) => {
  await act(async () => client['persistAndPublishTimeline']({ type: 'append', agentSessionId: sid, item: {
   id, agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete',
   title: 'Saved input', content, createdAt: 3, updatedAt: 3
  } }, { source: 'agentmux', observedAt: 3 }, 'local'))
  originalStore = await readFile(store.path)
 }
 await act(async () => root.render(<Reader />))
 await waitReading(() => {
  expect(view.inspect()).toMatchObject({ inFlight: false, dirty: false, watch: { bound: true, binding: false } })
  expect(view.snapshot?.window.checkpoint.frontier.cuts).toHaveLength(2)
 })
 hold = true
 await append('held-input', 'Saved before admission')
 await waitReading(() => expect(view.inspect()).toMatchObject({ held: true, dirty: false, inFlight: false }))
 const pending = view.inspect().pending!, changes = vi.mocked(api.conversation.readConversationChanges)
 const before = changes.mock.calls.length
 await append('queued-input', 'Saved during admission')
 await waitReading(() => expect(view.inspect()).toMatchObject({ held: true, dirty: true, inFlight: false }))
 expect(changes).toHaveBeenCalledTimes(before)
 hold = false
 await act(async () => view.acceptHeld())
 await waitReading(() => expect(view.inspect()).toMatchObject({ held: false, dirty: false, inFlight: false }))
 await flush()
 expect(container.textContent).toContain('Saved before admission')
 expect(container.textContent).toContain('Saved during admission')
 const starts = changes.mock.calls.slice(before).map(([input]) => input).filter(input => !input.cursor)
 expect(starts.map(input => input.source?.kind ?? 'all')).toEqual(['captured'])
 expect(starts[0]?.checkpoint).toEqual(pending.window.checkpoint)
})

function failNativePageWithCapturedCut() {
 const captured = store[readCapturedHistoryOpening].bind(store), ready = Promise.withResolvers<void>()
 vi.spyOn(store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => {
  const page = await captured(...args); ready.resolve(); return page
 })
 return vi.spyOn(nativeReader(), 'readSessionHistoryPage').mockImplementation(async () => {
  await ready.promise; throw new Error('Native page unavailable')
 })
}

it.each([false, true])('keeps the captured catch-up across current-source discovery (native cut recovered: %s)', async recovered => {
 const nativePage = failNativePageWithCapturedCut()
 const observe = vi.mocked(api.conversation.observeConversation), original = observe.getMockImplementation()!
 const discovery = Promise.withResolvers<void>(), replacement = Promise.withResolvers<void>()
 let ready = false, views = 0
 observe.mockImplementation(async (input, receive, options) => {
  if (input.view && ++views === 2) await replacement.promise
  const handle = await original(input, event => {
   receive(event)
   // Deliver the saved change to the bound view before discovery answers.
   if (input.view && event.kind === 'invalidated' && event.source.kind === 'captured') discovery.resolve()
  }, options)
  if (!input.view) { ready = true; await discovery.promise }
  return handle
 })
 try {
  await mountReading()
  await waitReading(() => {
   expect(ready).toBe(true)
   expect(sample()).toMatchObject({ dirty: false, inFlight: false, watch: { bound: true, binding: false } })
   expect(sample()?.accepted?.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual(['captured'])
  })
  const first = sample()!.accepted!, changes = vi.mocked(api.conversation.readConversationChanges)
  expect(first.scope.sources).toContainEqual({ kind: 'native', providerId: 'claude', nativeSessionId: native })
  const before = changes.mock.calls.length
  if (recovered) nativePage.mockRestore()
  await act(async () => client['persistAndPublishTimeline']({ type: 'append', agentSessionId: sid, item: {
   id: 'during-discovery', agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete',
   title: 'Saved input', content: 'Saved while native history was unavailable', createdAt: 3, updatedAt: 3
  } }, { source: 'agentmux', observedAt: 3 }, 'local'))
  originalStore = await readFile(store.path)
  await waitReading(() => expect(consumerRequests.filter(input => input.nativeSource && !input.cursor)).toHaveLength(1))
  if (recovered) {
   await waitReading(() => { expect(views).toBe(2); expect(ids().at(-1)).toBe('original-59') })
   const next = sample()!.accepted!
   expect(next.id).not.toBe(first.id)
   await flush()
   expect(changes).toHaveBeenCalledTimes(before)
   await act(async () => replacement.resolve())
   await waitReading(() => expect(sample()).toMatchObject({ dirty: false, inFlight: false, watch: { bound: true, windowId: next.id } }))
   expect(changes.mock.calls.slice(before).map(([input]) => [input.checkpoint, input.source])).toEqual([[next.checkpoint, undefined]])
  } else {
   await waitReading(() => expect(sample()).toMatchObject({ dirty: false, inFlight: false, accepted: { id: first.id } }))
   expect(changes.mock.calls.slice(before).map(([input]) => input.checkpoint)).toEqual([first.checkpoint])
  }
  await flush()
  expect(changes).toHaveBeenCalledTimes(before + 1)
  expect(container.textContent).toContain('Saved while native history was unavailable')
 } finally { discovery.resolve(); replacement.resolve() }
})

it('keeps the captured catch-up already in flight when native-cut recovery fails', async () => {
 failNativePageWithCapturedCut()
 const observe = vi.mocked(api.conversation.observeConversation), original = observe.getMockImplementation()!
 const changes = vi.mocked(api.conversation.readConversationChanges), read = changes.getMockImplementation()!
 const discovery = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>()
 let pending = false
 observe.mockImplementation(async (...args) => {
  if (!args[0].view) { const handle = await original(...args); await discovery.promise; return handle }
  // The saved write falls after the first cut and before its watch exists.
  await store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: {
   id: 'before-watch', agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete',
   title: 'Saved input', content: 'Saved before the first watch', createdAt: 3, updatedAt: 3
  } })
  originalStore = await readFile(store.path)
  return original(...args)
 })
 changes.mockImplementationOnce(async (...args) => {
  const page = await read(...args)
  pending = true; await reply.promise
  return page
 })
 try {
  await mountReading()
  await waitReading(() => expect(pending).toBe(true))
  const first = sample()!.accepted!
  expect(sample()).toMatchObject({ dirty: false, inFlight: true, watch: { bound: true, invalidations: 0 } })
  expect(first.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual(['captured'])
  expect(container.textContent).not.toContain('Saved before the first watch')
  await act(async () => discovery.resolve())
  await waitReading(() => expect(consumerRequests.filter(input => input.nativeSource && !input.cursor)).toHaveLength(1))
  await waitReading(() => expect(sample()).toMatchObject({ dirty: false, inFlight: false, accepted: { id: first.id } }))
  expect(changes.mock.calls.map(([input]) => input.checkpoint)).toEqual([first.checkpoint, first.checkpoint])
  expect(container.textContent).toContain('Saved before the first watch')
  await act(async () => reply.resolve())
  await flush()
  expect(container.textContent).toContain('Saved before the first watch')
  expect(sample()?.accepted?.id).toBe(first.id)
 } finally { discovery.resolve(); reply.resolve() }
})

it('disposes a late first view watch after the actual reader changes identity', async () => {
 const observe = vi.mocked(api.conversation.observeConversation)
 const originalObserve = observe.getMockImplementation()!
 let finishOpening!: () => void
 const delayed = new Promise<void>(resolve => { finishOpening = resolve })
 let oldOpening: AbortSignal | undefined, oldSource: AbortSignal | undefined
 const lateDisposal = vi.fn()
 observe.mockImplementation(async (...args) => {
  const handle = await originalObserve(...args)
  if (!args[0].view && !oldSource) oldSource = handle.closed
  if (!args[0].view || oldOpening) return handle
  oldOpening = args[2]?.signal
  await delayed
  return { ...handle, dispose: () => { lateDisposal(); handle.dispose() } }
 })
 try {
  await mountReading()
  await waitReading(() => { expect(ids().at(-1)).toBe('original-59'); expect(oldOpening?.aborted).toBe(false) })
  const oldView = sample()!.accepted!.id
  await publish(60, 1)
  await render(true, 'replacement-reading-identity')
  expect(ids().at(-1)).toBe('original-60')
  expect(oldOpening?.aborted).toBe(true)
  expect(oldSource?.aborted).toBe(true)
  const replacement = sample()!.accepted!.id
  expect(replacement).not.toBe(oldView)
  await act(async () => finishOpening()); await flush()
  expect(lateDisposal).toHaveBeenCalledOnce()
  expect(sample()?.readingIdentity).toBe('replacement-reading-identity')
  expect(sample()?.accepted?.id).toBe(replacement)
  expect(sample()?.watch).toMatchObject({ bound: true, binding: false, closed: false, windowId: replacement })
  expect(ids()).toEqual(Array.from({ length: 61 }, (_, index) => `original-${index}`))
 } finally { finishOpening() }
})

it('keeps upward reading and its original expanded body/scroll while accepting a non-destructive append', async () => {
 await render()
 await waitReading(() => expect(container.querySelector('[data-native-record-id="original-1"] .log-turn__body')).not.toBeNull(), 1000)
 const body = container.querySelector<HTMLElement>('[data-native-record-id="original-1"] .log-turn__body')!
 await followAt(900); await followAt(300)
 expect(container.querySelector('[data-native-record-id="original-1"] .log-turn__body')).toBe(body)
 const details = body.querySelector<HTMLDetailsElement>('details')!; await act(async () => { details.open = true })
 const before = ids(), count = requests.filter(input => input.limit === 100).length
 await publishReadable(60)
 expect(ids()).toEqual([...before, ...Array.from({ length: 100 }, (_, n) => `original-${60+n}`)]); expect(body.isConnected).toBe(true); expect(details.open).toBe(true)
 expect(viewport().scrollTop).toBe(300); expect(currentButton()).not.toBeNull()
 expect(requests.filter(input => input.limit === 100)).toHaveLength(count)
 await followAt(900); await flush(); expect(ids().at(-1)).toBe('original-159')
})
it('a non-destructive append keeps the original noncollapsed Range without forcing follow', async () => {
 await render(); await followAt(900)
 const body = container.querySelector<HTMLElement>('[data-native-record-id="original-1"] .log-turn__body p')!
 const range = document.createRange(); range.selectNodeContents(body); const selection = window.getSelection()!; selection.addRange(range)
 expect(selection.toString()).toBe('Original reply 1')
 const count = requests.filter(input => input.limit === 100).length; await publishReadable(60)
 expect(body.isConnected).toBe(true); expect(selection.getRangeAt(0)).toBe(range); expect(selection.toString()).toBe('Original reply 1')
 expect(ids().at(-1)).toBe('original-159'); expect(requests.filter(input => input.limit === 100)).toHaveLength(count)
 await act(async () => { selection.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) }); await flush()
 expect(ids().at(-1), 'clearing this feed selection resumes its retained current-tail intent').toBe('original-159')
 expect(requests.filter(input => input.limit === 100)).toHaveLength(count)
})
it('selection clear in the same event batch as upward scrolling cannot reuse stale follow permission', async () => {
 await render(); await followAt(900)
 const body = container.querySelector<HTMLElement>('[data-native-record-id="original-1"] .log-turn__body p')!
 const range = document.createRange(); range.selectNodeContents(body); const selection = window.getSelection()!; selection.addRange(range)
 await publishReadable(60); const count = requests.filter(input => input.limit === 100).length
 await act(async () => { viewport().scrollTop = 300; viewport().dispatchEvent(new Event('scroll')); selection.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) }); await flush()
 expect(ids().at(-1)).toBe('original-159'); expect(body.isConnected).toBe(true); expect(viewport().scrollTop).toBe(300)
 expect(requests.filter(input => input.limit === 100), 'selection clear must read the current follow intent before effect cleanup').toHaveLength(count)
})
it('resumes the original tail on visible return after hidden native updates without a click', async () => {
 await render(); await followAt(900); await render(false)
 const count = requests.length; await publish(60); expect(requests).toHaveLength(count); expect(ids().at(-1)).toBe('original-59')
 await render(); await waitReading(() => expect(ids().at(-1), 'visible return at the retained current tail should catch up automatically').toBe('original-159'))
 expect(currentButton()).toBeNull()
})

it('starts visible catch-up before a replacement watch is ready', async () => {
 await render(); await followAt(900); await render(false)
 const original = vi.mocked(api.conversation.observeConversation).getMockImplementation()!
 let releaseWatch!: () => void
 const watchHold = new Promise<void>(resolve => { releaseWatch = resolve })
 let watchOpened = false
 vi.mocked(api.conversation.observeConversation).mockImplementation(async (...args) => {
  const handle = await original(...args)
  if (args[0].view) await watchHold
  watchOpened = true
  return handle
 })
 try {
  await publish(60, 2)
  expect(ids().at(-1)).toBe('original-59')
  const prior = sample()?.accepted
  await mountReading()
  await waitReading(() => expect(ids().at(-1)).toBe('original-61'))
  expect(sample()?.accepted?.id).toBe(prior?.id)
  expect(watchOpened).toBe(false)
  expect(currentButton()).toBeNull()
 } finally { releaseWatch() }
})

it.each(['original', 'replacement'] as const)('prepares the latest while reading history through the original public Reader (%s captured epoch)', async epoch => {
 const reference = { hostId: 'local', agentSessionId: sid }
 const read = vi.mocked(api.conversation.readAgentConversation)
 const changes = vi.mocked(api.conversation.readConversationChanges)
 const observe = vi.mocked(api.conversation.observeConversation), originalObserve = observe.getMockImplementation()!
 let onHistoricalChange: Parameters<typeof api.conversation.observeConversation>[1] | undefined
 let view: ReturnType<typeof useConversationView>
 function HistoryConsumer({ active }: { active: boolean }) {
  view = useConversationView(api.conversation, reference, active, { retainLatest: true })
  const reading = view.reading
  return <ConversationView sessionId={sid} page={reading?.historyPage ?? null}
   records={reading?.records ?? []} originalRecords={reading?.originalRecords ?? []} active={active} />
 }
 const present = (active: boolean) => act(async () => root.render(<HistoryConsumer active={active} />))
 await present(true)
 await waitReading(() => {
  expect(view!.inspect()).toMatchObject({ inFlight: false, watch: { bound: true } })
  expect(view!.snapshot!.scope.sources).toContainEqual({ kind: 'captured', epoch: expect.any(String) })
 })
 const initial = view!.snapshot!, item = initial.units.flatMap(unit => unit.records).find(record => record.original.kind === 'native' && record.original.item.id === 'original-1')!
 await act(async () => { await view!.reveal({ record: item.reference!, revision: item.revision, frontier: initial.window.checkpoint }) })
 expect(view!.historical).toBe(true)
 const historical = view!.snapshot
 await present(false)
 const hiddenReads = read.mock.calls.length, hiddenChanges = changes.mock.calls.length
 await publish(60, 2)
 expect(read).toHaveBeenCalledTimes(hiddenReads)
 expect(changes).toHaveBeenCalledTimes(hiddenChanges)
 // A nonempty native head can arrive before the retained captured epoch is verified.
 const owner = epoch === 'original' ? store : new AgentMuxFileAgentSessionStore(join(directory, 'other', 'sessions.json'))
 if (owner !== store) await owner.compareAndSwap(null, stored)
 const opening = owner[readCapturedHistoryOpening].bind(owner), ready = Promise.withResolvers<void>()
 bridgeCloses.push(() => ready.resolve())
 vi.spyOn(store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => { await ready.promise; return opening(...args) })
 observe.mockImplementation(async (input, listener, options) => {
  const handle = await originalObserve(input, listener, options)
  if (input.view) onHistoricalChange = listener
  return handle
 })
 await present(true)
 await waitReading(() => expect(read.mock.calls.slice(hiddenReads).some(([input]) => Boolean(input.nativeSource && input.retainLatest))).toBe(true))
 await waitReading(() => expect(onHistoricalChange).toBeDefined())
 const headIndex = read.mock.calls.findIndex(([input], index) => index >= hiddenReads && Boolean(input.nativeSource && input.retainLatest))
 expect(read.mock.calls[0]![0].background).toBeUndefined()
 expect(read.mock.calls[headIndex]![0].background).toBe(true)
 const head: Awaited<ReturnType<typeof read>> = await read.mock.results[headIndex]!.value
 expect(head.scope.sources.find(source => source.kind === 'native')).toEqual(historical?.scope.sources.find(source => source.kind === 'native'))
 expect(head.window.anchor).toBeUndefined()
 expect(head.window.navigation.newer).toBeNull()
 expect(head.window.view).toBeTypeOf('string')
 expect(head.coverage.map(source => source.current)).not.toContain('unavailable')
 expect(head.window.itemCount).toBeGreaterThan(0)
 const cursor = head.coverage.find(row => row.source.kind === 'captured')?.gaps.find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')?.continuation
 expect(cursor).toBeTypeOf('string')
 ready.resolve()
 await flush()
 expect(read.mock.calls[headIndex + 1]?.[0]).toMatchObject({ cursor, background: true })
 const joined = await read.mock.results[headIndex + 1]!.value
 expect(joined.window.id).toBe(head.window.id)
 expect(view!.snapshot).toBe(historical)
 if (epoch === 'replacement') {
  expect(joined.scope).not.toEqual(historical!.scope)
  expect(api.conversation.releaseConversationView).toHaveBeenCalledWith({ ...reference, view: head.window.view })
  await act(async () => { await view!.returnToLatest() })
  expect(view!.snapshot!.scope).toEqual(historical!.scope)
  expect(container.textContent).toContain('Original reply 61')
  return
 }
 expect(joined.scope).toEqual(historical!.scope)
 const body = container.querySelector<HTMLElement>('[data-native-record-id="original-1"] p')!
 expect(body).not.toBeNull()
 const selection = window.getSelection()!, range = document.createRange()
 range.selectNodeContents(body); selection.addRange(range)
 const beforeAppend = changes.mock.calls.length
 await publish(62, 2)
 const invalidations = view!.inspect().watch.invalidations
 await act(async () => onHistoricalChange?.({ ...reference, sourceHostId: 'local', kind: 'invalidated',
  source: { kind: 'native', providerId: 'claude', nativeSessionId: native } }))
 expect(view!.inspect().watch.invalidations).toBeGreaterThan(invalidations)
 await waitReading(() => expect(changes.mock.calls.length, JSON.stringify({ inFlight: view!.inspect().inFlight,
  historical: view!.historical, held: view!.held, watch: view!.inspect().watch, headRequests: read.mock.calls.filter(([input]) => input.nativeSource).length })).toBeGreaterThan(beforeAppend))
 expect(view!.snapshot).toBe(historical)
 expect(selection.getRangeAt(0)).toBe(range)
 expect(body.isConnected).toBe(true)
 expect(container.textContent).not.toContain('Original reply 63')
 selection.removeAllRanges()
 const readsBeforeReturn = read.mock.calls.length
 await act(async () => { await view!.returnToLatest() })
 expect(container.textContent).toContain('Original reply 61')
 expect(container.textContent).toContain('Original reply 63')
 expect(read).toHaveBeenCalledTimes(readsBeforeReturn)
 expect(view!.historical).toBe(false)
}, 15000)

it('keeps an unchanged accepted frame without remeasuring its positioned tail', async () => {
 await render(); await followAt(300)
 const latest = currentButton()!
 expect(latest).not.toBeNull()
 await act(async () => latest.click()); await flush()
 const accepted = sample()?.accepted
 const tail = container.querySelector<HTMLElement>('[data-conversation-reading-tail]')!
 const row = container.querySelector('[data-native-record-id="original-59"]')
 expect(tail).not.toBeNull(); expect(accepted).toBeTruthy(); expect(row).not.toBeNull()
 await render(false)
 resizeGeometry(1550)
 const original = vi.mocked(api.conversation.readConversationChanges).getMockImplementation()!
 let replay: { id: string; revision: number; update: string | undefined } | undefined
 let release!: () => void
 const held = new Promise<void>(resolve => { release = resolve })
 vi.mocked(api.conversation.readConversationChanges).mockImplementation(async (input, ...rest) => {
  const frame = await original(input, ...rest)
  if (input.view && !input.cursor && !replay) {
   replay = { id: frame.window.id, revision: frame.window.revision, update: typeof frame.update === 'string' ? frame.update : undefined }
   await held
  }
  return frame
 })
 const rectangles = vi.mocked(HTMLElement.prototype.getBoundingClientRect)
 const tailReads = () => rectangles.mock.contexts.filter(node => node === tail).length
 try {
  await mountReading()
  await waitReading(() => expect(replay).toEqual({ id: accepted?.id, revision: accepted?.revision, update: 'unchanged' }), 1000)
  await observeReadingViewportResize()
  expect(viewport().scrollTop).toBe(950)
  expect(container.querySelector('[data-conversation-reading-tail]')).toBe(tail)
  const count = tailReads()
  await act(async () => release())
  await waitReading(() => expect(sample()?.inFlight).toBe(false))
  expect(container.querySelector('[data-native-record-id="original-59"]')).toBe(row)
  expect(container.querySelector('[data-conversation-reading-tail]')).toBe(tail)
  expect(tailReads()).toBe(count)
  resizeGeometry(1600)
  await publishReadable(60, 2)
  expect(sample()?.accepted?.revision).toBeGreaterThan(accepted!.revision)
  expect(viewport().scrollTop).toBe(1000)
 } finally { release() }
})
it('discards an actual delayed changes reply while hidden and resumes once through the retained view', async () => {
 await render(); await followAt(900)
 const original = vi.mocked(api.conversation.readConversationChanges).getMockImplementation()!
 let release!: () => void, held = false
 vi.mocked(api.conversation.readConversationChanges).mockImplementation(async (...args) => {
  const page = await original(...args)
  if (!held) { held = true; await new Promise<void>(resolve => { release = resolve }) }
  return page
 })
 try {
  await publish(60); await waitReading(() => expect(held).toBe(true))
  const changesView = vi.mocked(api.conversation.readConversationChanges).mock.calls.at(-1)?.[0].view
  const retainedView = originalRelativeConversationView(changesView) ?? changesView
  expect(retainedView).toBeTypeOf('string')
  await render(false); await act(async () => release()); await flush()
  expect(ids().at(-1)).toBe('original-59')
  const before = requests.filter(input => !input.view).length
  const changesBeforeReturn = vi.mocked(api.conversation.readConversationChanges).mock.calls.length
  await render(); await waitReading(() => expect(ids().at(-1)).toBe('original-159'))
  const resumed = vi.mocked(api.conversation.readConversationChanges).mock.calls[changesBeforeReturn]?.[0].view
  expect(originalRelativeConversationView(resumed) ?? resumed, 'catch-up names the original accepted public Reader view').toBe(retainedView)
  expect(requests.filter(input => !input.view), 'catch-up continues the accepted view without opening a raw latest page').toHaveLength(before)
  const done = requests.length; await render(); expect(requests).toHaveLength(done)
 } finally { release?.() }
})

it('shows a committed captured update on reveal while the original Native source waits', async () => {
 const appendCaptured = async (id: string, ordinal: number) => {
  const at = Date.parse(record(ordinal).timestamp)
  await store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: {
   id, agentSessionId: sid, kind: 'assistant_message', source: 'native-hook', status: 'complete',
   title: 'Original captured reply', content: 'Captured reply ' + id, createdAt: at, updatedAt: at
  } })
  originalStore = await readFile(join(directory, 'sessions.json'))
 }
 const reply = (id: string) => container.querySelector(`[data-captured-reply-observation="${id}"]`)
 await appendCaptured('accepted-before-hide', 57)
 await render(); await waitReading(() => expect(reply('accepted-before-hide')).not.toBeNull())
 const before = sample()!.accepted!, originalBody = container.querySelector('[data-native-record-id="original-59"]')
 expect(originalBody).not.toBeNull()
 await render(false)
 await appendCaptured('committed-while-hidden', 61)
 await appendFile(transcript, JSON.stringify(record(60)) + '\n')
 expectedTranscript = await readFile(transcript)
 const provider = nativeReader(), read = provider.readConversationChanges.bind(provider)
 const entered = Promise.withResolvers<void>(), unblock = Promise.withResolvers<void>()
 const native = vi.spyOn(provider, 'readConversationChanges').mockImplementationOnce(async input => {
  entered.resolve(); await unblock.promise; return read(input)
 })
 try {
  await mountReading(true)
  await entered.promise
  await waitReading(() => expect(reply('committed-while-hidden')).not.toBeNull(), 3000)
  expect(sample()!.accepted).toMatchObject({ id: before.id, revision: before.revision + 1 })
  expect(ids()).not.toContain('original-60')
  expect(container.querySelector('[data-native-record-id="original-59"]')).toBe(originalBody)
  await act(async () => unblock.resolve())
  await waitReading(() => expect(ids()).toContain('original-60'))
  expect(sample()!.accepted).toMatchObject({ id: before.id, revision: before.revision + 2 })
  expect(container.querySelectorAll('[data-captured-reply-observation="committed-while-hidden"]')).toHaveLength(1)
  expect(native).toHaveBeenCalledTimes(1)
 } finally { unblock.resolve() }
})

it('interrupted at the current tail, only the original Retry reads and an off-tail return scrolls locally', async () => {
 await render(); await followAt(900)
 const original = vi.mocked(api.conversation.readConversationChanges).getMockImplementation()!
 let attempts = 0, fail = true
 vi.mocked(api.conversation.readConversationChanges).mockImplementation((...args) => {
  attempts++
  if (fail) return Promise.reject(new Error('Actual latest read unavailable'))
  return original(...args)
 })
 await publish(60)
 await waitReading(() => expect(container.textContent).toContain('Actual latest read unavailable'))
 expect(ids().at(-1)).toBe('original-59'); expect(attempts).toBe(1)
 expect(sample()).toMatchObject({ historical: false, held: false })
 expect(container.querySelector('[aria-label="Retry reading"]')).not.toBeNull()
 expect(currentButton()).toBeNull()
 expect(container.textContent).not.toContain('读取当前记录')
 const before = consumerRequests.length
 await followAt(300)
 expect(currentButton()?.getAttribute('aria-label')).toBe('滚动到最新')
 await act(async () => currentButton()!.click()); await flush()
 expect(viewport().scrollTop).toBe(900); expect(currentButton()).toBeNull()
 expect(consumerRequests).toHaveLength(before); expect(attempts).toBe(1)
 expect(container.textContent).toContain('Actual latest read unavailable')
 await render(); await render(); expect(attempts).toBe(1)
 const retry = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Retry conversation records')!
 expect(retry).toBeDefined(); fail = false
 await act(async () => retry.click()); await flush()
 await waitReading(() => expect(ids().at(-1)).toBe('original-159'))
 expect(container.textContent).not.toContain('Actual latest read unavailable')
 expect(inspectConversationConsumers({ hostId: 'local', agentSessionId: sid }).consumers[0]?.accepted?.recordCount).toBe(160)
})
it('a replaced original cut at the current tail keeps fresh reading in the failed operation details', async () => {
 await render(); await followAt(900)
 const accepted = sample()!.accepted!, changes = vi.mocked(api.conversation.readConversationChanges)
 changes.mockRejectedValue(Object.assign(new Error('The original cut changed'), { code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' }))
 await publish(60, 2)
 await waitReading(() => expect(sample()?.error?.code).toBe('AGENT_SESSION_HISTORY_SOURCE_CHANGED'))
 const before = consumerRequests.length, attempts = changes.mock.calls.length
 expect(currentButton()).toBeNull()
 const retry = container.querySelector<HTMLButtonElement>('[aria-label="Retry reading"]')!
 await act(async () => retry.click()); await flush()
 expect(consumerRequests).toHaveLength(before); expect(changes.mock.calls.length).toBe(attempts + 1)
 expect(sample()?.accepted?.id).toBe(accepted.id); expect(ids().at(-1)).toBe('original-59')
 const fresh = [...container.querySelectorAll<HTMLButtonElement>('.conversation-read-issues button')].find(button => button.textContent === '读取当前记录')
 expect(fresh).toBeDefined()
 await act(async () => fresh!.click()); await flush()
 await waitReading(() => expect(ids().at(-1)).toBe('original-61'))
 expect(sample()?.accepted?.id).not.toBe(accepted.id)
 expect(consumerRequests.slice(before)).toContainEqual(expect.objectContaining({ hostId: 'local', agentSessionId: sid }))
})

it('new source facts never relabel accepted original-source records or grant another native identity', async () => {
 await render(); await followAt(900); const count = requests.filter(input => input.limit === 100).length
 const newFacts: AgentNativeSourceFacts = { nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'different-native-source' } }
 await render(true, control.run.runId, newFacts); await publishReadable(60)
 expect(ids().at(-1)).toBe('original-159'); expect(requests.filter(input => input.limit === 100)).toHaveLength(count)
 const accepted = inspectConversationConsumers({ hostId: 'local', agentSessionId: sid }).consumers[0]!.accepted!
 expect(accepted.scope.sources.find(item => item.kind === 'native')).toMatchObject({ providerId: 'claude', nativeSessionId: native })
 expect(accepted.scope.sources.some(item => item.kind === 'native' && item.nativeSessionId === 'different-native-source')).toBe(false)
})

it('a late actual changes reply cannot overwrite a newly established reading identity', async () => {
 await render(); await followAt(900)
 const original = vi.mocked(api.conversation.readConversationChanges).getMockImplementation()!
 let release!: () => void, held = false
 vi.mocked(api.conversation.readConversationChanges).mockImplementation(async (...args) => {
  const page = await original(...args)
  if (!held) { held = true; await new Promise<void>(resolve => { release = resolve }) }
  return page
 })
 try {
  await publish(60, 2); await waitReading(() => expect(held).toBe(true))
  await appendFile(transcript, Array.from({ length: 2 }, (_, n) => JSON.stringify(record(62 + n))).join('\n') + '\n')
  expectedTranscript = await readFile(transcript)
  await render(true, 'new-reading-identity')
  await waitReading(() => expect(ids().at(-1)).toBe('original-63'))
  const accepted = ids(), frame = inspectConversationConsumers({ hostId: 'local', agentSessionId: sid }).consumers[0]!.accepted!
  await act(async () => release()); await flush()
  expect(ids()).toEqual(accepted)
  expect(inspectConversationConsumers({ hostId: 'local', agentSessionId: sid }).consumers[0]!.accepted!.id).toBe(frame.id)
  expect(inspectConversationConsumers({ hostId: 'local', agentSessionId: sid }).consumers[0]!.readingIdentity).toBe('new-reading-identity')
 } finally { release?.() }
})

it('an opened current window at the bottom stays quiet, and returning to its loaded tail only scrolls', async () => {
 await render(true, control.run.runId, stored, true); await followAt(900)
 expect(currentButton()).toBeNull()
 await followAt(300)
 const button = currentButton()!; expect(button).not.toBeNull()
 expect(button.textContent?.trim()).toBe('滚动到最新'); expect(button.getAttribute('aria-label')).toBe('滚动到最新')
 const before = requests.length
 await act(async () => button.click()); await flush()
 expect(viewport().scrollTop).toBe(900); expect(requests).toHaveLength(before)
 expect(currentButton()).toBeNull()
})

it.each(['button', 'scroll', 'scroll then read earlier again'] as const)('a return via %s reuses the in-flight Earlier window and respects the last reading position', async action => {
 await writeFile(transcript, Array.from({ length: 150 }, (_, index) => JSON.stringify(record(index))).join('\n') + '\n')
 expectedTranscript = await readFile(transcript)
 const measure = vi.mocked(HTMLElement.prototype.getBoundingClientRect).getMockImplementation()!
 vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
  if (this.matches('.activity-feed, [data-conversation-reading-tail]')) extent = ids().length * 25
  const row = this.matches('.log-turn__body') && this.closest<HTMLElement>('[data-native-record-id]')
  return measure.call(row || this)
 })
 await render(); installGeometry(); await restoreCurrentTail()
 expect(sample()?.directionalReadPending).toBe(false)
 const inspect = vi.mocked(api.conversation.readAgentConversation), original = inspect.getMockImplementation()!
 let release!: () => void, earlierReturned = false
 const delivery = new Promise<void>(resolve => { release = resolve })
 inspect.mockImplementation(async (...args) => {
  const page = await original(...args)
  if (args[0].cursor && !args[0].preserveCurrent && !earlierReturned) { earlierReturned = true; await delivery }
  return page
 })
 try {
  await followAt(600)
  await waitReading(() => expect(earlierReturned).toBe(true))
  expect(sample()?.historical).toBe(false)
  expect(viewport().scrollTop).toBe(600)
  expect(currentButton()).not.toBeNull()
  const originalView = sample()?.accepted?.id
  expect(originalView).toBeTruthy()
  const count = consumerRequests.length
  const lastRow = container.querySelector('[data-native-record-id="original-149"]')
  expect(lastRow).not.toBeNull()
  if (action === 'button') await act(async () => currentButton()!.click())
  else await followAt(extent - viewportHeight)
  expect(currentButton()).toBeNull()
  if (action === 'scroll then read earlier again') await followAt(400)
  await act(async () => release())
  await waitReading(() => expect(sample()?.inFlight).toBe(false))
  expect(consumerRequests.slice(count).filter(input => !input.cursor && !input.view && !input.anchor && !input.record),
   'returning to a loaded tail must not reopen latest').toEqual([])
  expect(sample()?.accepted?.id).toBe(originalView)
  expect(ids()).toHaveLength(150)
  expect(container.querySelector('[data-native-record-id="original-149"]')).toBe(lastRow)
  if (action === 'scroll then read earlier again') {
   expect(viewport().scrollTop).toBeLessThan(extent - viewportHeight - 200)
   expect(currentButton()).not.toBeNull()
   return
  }
  expect(currentButton()).toBeNull()
  await publishReadable(150, 2)
  const body = container.querySelector<HTMLElement>('[data-native-record-id="original-151"] .log-turn__body')!
  expect(body.textContent).toContain('Original reply 151')
  const bounds = viewport().getBoundingClientRect(), visible = body.getBoundingClientRect()
  expect(visible.height).toBeGreaterThan(0)
  expect(visible.bottom).toBeGreaterThan(bounds.top)
  expect(visible.top).toBeLessThan(bounds.bottom)
  expect(currentButton()).toBeNull()
 } finally { release() }
})

it('ordinary same-tail, overlapping and non-overlapping updates never flash a latest control in any commit', async () => {
 await render(); await followAt(900); commits = []
 const updated = record(59); updated.message.content = [{ type: 'text', text: 'The same original reply grows in place.' }]
 await appendFile(transcript, JSON.stringify(updated) + '\n'); expectedTranscript = await readFile(transcript)
 await act(async () => observation?.({ agentSessionId: sid, source: { providerId: 'claude', nativeSessionId: native }, kind: 'invalidated' })); await flush()
 await waitReading(() => expect(container.textContent).toContain('The same original reply grows in place.'))
 await publishReadable(60, 2)
 await publishReadable(62)
 expect(commits.length).toBeGreaterThan(3)
 expect(commits, 'every actual React commit stays free of a false scroll prompt while following').not.toContain(true)
 expect(currentButton()).toBeNull()
})

it('off-tail updates keep the same scroll control and reading position until explicit navigation', async () => {
 await render(); await followAt(900); await followAt(300)
 const button = currentButton(); expect(button).not.toBeNull(); commits = []
 await publishReadable(60, 2); await publishReadable(62, 2)
 expect(currentButton()).toBe(button); expect(viewport().scrollTop).toBe(300)
 expect(commits.length).toBeGreaterThan(0); expect(commits).not.toContain(false)
 const before = requests.length
 await act(async () => button!.click()); await flush()
 expect(requests, 'all current records are already loaded, so return needs no read').toHaveLength(before)
 expect(viewport().scrollTop).toBe(900); expect(currentButton()).toBeNull()
})


it('retaining earlier records does not turn a return to the loaded current tail into a refresh', async () => {
 await writeFile(transcript, Array.from({ length: 150 }, (_, n) => JSON.stringify(record(n))).join('\n') + '\n'); expectedTranscript = await readFile(transcript)
 await render(); installGeometry(); await restoreCurrentTail()
 expect(sample()?.directionalReadPending).toBe(false)
 const earlier = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Earlier')!
 expect(earlier).toBeDefined(); await act(async () => earlier.click())
 await waitReading(() => expect(ids()).toHaveLength(150)); expect(ids().at(-1)).toBe('original-149')
 await followAt(300); const button = currentButton(); expect(button).not.toBeNull()
 const before = requests.length
 await act(async () => button!.click()); await flush()
 expect(requests, 'the retained earlier boundary is navigation history, not a reason to refetch current').toHaveLength(before)
 expect(ids()).toHaveLength(150); expect(viewport().scrollTop).toBe(900); expect(currentButton()).toBeNull()
})


it('hides the affordance when collapsing an expanded trace finishes at the loaded current tail', async () => {
 await render(); const details = await collapseLastTraceAtTail()
 expect(tailDistance()).toBe(0); expect(details.open).toBe(false); expect(currentButton()).toBeNull()
})

it.each([0, 120])('keeps the requested tail through a coalesced viewport expansion unless the reader scrolls up (distance %s)', async up => {
 await render(); await followAt(900); await followAt(300)
 const button = currentButton()!
 resizeGeometry(1500, 560)
 await act(async () => button.click())
 expect(viewport().scrollTop).toBe(940)
 // The control leaves before the browser sends its single scroll event.
 resizeGeometry(1500, 600)
 await followAt(900 - up)
 expect(currentButton() !== null).toBe(up > 0)
 resizeGeometry(1620)
 await publishReadable(60, 2)
 expect(viewport().scrollTop).toBe(up ? 900 - up : 1020)
 expect(currentButton() !== null).toBe(up > 0)
})

it('a plain browser layout clamp preserves detached reading until the user scrolls back to the tail', async () => {
 await render(); await followAt(900); await followAt(600); expect(currentButton()).not.toBeNull()
 const before = requests.length
 resizeGeometry(900); await act(async () => viewport().dispatchEvent(new Event('scroll')))
 expect(tailDistance()).toBe(0); expect(currentButton()).toBeNull()
 expect(viewport().scrollTop).toBe(300); expect(requests).toHaveLength(before)
 resizeGeometry(1500)
 await publishReadable(60, 2)
 expect(viewport().scrollTop).toBe(300); expect(currentButton()).not.toBeNull()
 expect(requests).toHaveLength(before)
 await followAt(900)
 expect(currentButton()).toBeNull()
 resizeGeometry(1700)
 await publishReadable(62, 2)
 expect(viewport().scrollTop).toBe(1100); expect(currentButton()).toBeNull()
 expect(requests).toHaveLength(before)
})

it.each([{ name: 'content shrink', extent: 900, viewport: 600 }, { name: 'viewport growth', extent: 1500, viewport: 1200 }])
 ('hides the affordance after $name clamps an upward reader to the tail during native restoration', async shape => {
 await render(); await followAt(900); await followAt(600); expect(currentButton()).not.toBeNull()
 resizeGeometry(shape.extent, shape.viewport); await shortenNativeTail()
 await act(async () => viewport().dispatchEvent(new Event('scroll')))
 expect(tailDistance()).toBe(0); expect(currentButton()).toBeNull()
})

it('hides the affordance after programmatic restoration reaches the loaded current tail', async () => {
 await render(); await followAt(900); await followAt(300); expect(currentButton()).not.toBeNull()
 const before = requests.length; await restoreCurrentTail()
 expect(tailDistance()).toBe(0); expect(requests).toHaveLength(before); expect(currentButton()).toBeNull()
})

it.each([true, false])('actual ResizeObserver callbacks hide at the tail without page changes and never grant follow after growth (measurable anchor=%s)', async measurable => {
 await render()
 if (!measurable) {
  const rectangles = vi.mocked(HTMLElement.prototype.getBoundingClientRect), original = rectangles.getMockImplementation()!
  rectangles.mockImplementation(function (this: HTMLElement) {
   return this.matches('[data-native-record-id]') ? rect(0, 0) : original.call(this)
  })
 }
 await followAt(900); await followAt(600); expect(currentButton()).not.toBeNull()
 const originalIds = ids(), before = requests.length
 resizeGeometry(900); await resizeReadingViewport()
 expect(viewport().scrollTop).toBe(300); expect(tailDistance()).toBe(0); expect(currentButton()).toBeNull(); expect(requests).toHaveLength(before); expect(ids()).toEqual(originalIds)
 await act(async () => viewport().dispatchEvent(new Event('scroll')))
 resizeGeometry(1500); await resizeReadingViewport()
 expect(viewport().scrollTop).toBe(300); expect(tailDistance()).toBeGreaterThan(64); expect(currentButton()).not.toBeNull()
 expect(requests).toHaveLength(before)
 await publishReadable(60, 2)
 expect(ids().at(-1)).toBe('original-61'); expect(viewport().scrollTop, 'geometry updates do not resume the original detached follow intent').toBe(300)
 expect(currentButton()).not.toBeNull()
})

it('a detached loaded tail accepts the complete append without silently granting follow', async () => {
 await render(); await collapseLastTraceAtTail()
 expect(tailDistance()).toBe(0); expect(currentButton()).toBeNull()
 const before = requests.length
 // The source now occupies additional layout, independently of the fixed source sequence.
 resizeGeometry(2000)
 await publishReadable(60)
 expect(ids()).toEqual(Array.from({ length: 160 }, (_, n) => `original-${n}`))
 expect(viewport().scrollTop).toBe(900); expect(tailDistance()).toBe(500)
 expect(currentButton()).not.toBeNull(); expect(requests).toHaveLength(before)
 await followAt(1400); await flush()
 expect(currentButton()).toBeNull(); expect(requests).toHaveLength(before)
})

it('a real foreign source public read failure retains the displayed revision until the original view can be recovered', async () => {
 await render(); await followAt(900)
 const before = sample()!.accepted!, beforeIds = ids()
 const body = container.querySelector('[data-native-record-id="original-59"]')!
 const changes = vi.mocked(api.conversation.readConversationChanges), originalChanges = changes.getMockImplementation()!
 const read = vi.mocked(api.conversation.readAgentConversation), originalRead = read.getMockImplementation()!
 const release = Promise.withResolvers<void>()
 let foreignSent = false
 let recovery: Awaited<ReturnType<typeof read>> | undefined
 changes.mockImplementation(async (...args) => {
  const page = await originalChanges(...args)
  if (foreignSent || !page.items.length) return page
  foreignSent = true
  return { ...page, sourceHostId: 'foreign-original-host' }
 })
 read.mockImplementation(async (...args) => {
  const page = await originalRead(...args)
  if (foreignSent && args[0].view && !recovery) {
   recovery = page
   await release.promise
  }
  return page
 })
 try {
  await publish(60, 2)
  await waitReading(() => expect(recovery).toMatchObject({ sourceHostId: 'local', window: { id: before.id, itemCount: 62 } }), 1000)
  expect(recovery!.window.revision).toBeGreaterThan(before.revision)
  expect(sample()?.accepted).toMatchObject({ id: before.id, revision: before.revision, recordCount: 60 })
  expect(ids()).toEqual(beforeIds)
  expect(body.isConnected).toBe(true)

  await act(async () => release.resolve())
  await waitReading(() => expect(sample()).toMatchObject({ accepted: { id: before.id, recordCount: 62 }, error: null }))
  expect(ids()).toEqual([...beforeIds, 'original-60', 'original-61'])
  expect(container.querySelector('[data-native-record-id="original-59"]')).toBe(body)
 } finally { release.resolve() }
})

it.each(['same display text', 'duplicate original position'] as const)('a real %s public read failure retains the original frame and explicit Retry without granting range-bound permission', async failure => {
 await render(); await followAt(900)
 const before = inspectConversationConsumers({ hostId: 'local', agentSessionId: sid }).consumers[0]!.accepted!
 const body = container.querySelector('[data-native-record-id="original-59"]')!
 const original = vi.mocked(api.conversation.readConversationChanges).getMockImplementation()!
 const rangeNotice = 'The requested time range exceeds this bounded reading window. Loaded records are kept; scroll earlier to continue.'
 let failing = true, attempts = 0
 vi.mocked(api.conversation.readConversationChanges).mockImplementation(async (...args) => {
  attempts++
  if (failing && failure === 'same display text') throw new Error(rangeNotice)
  const page = await original(...args)
  if (!failing) return page
  expect(page.items.length).toBeGreaterThan(0)
  return { ...page, items: [...page.items, page.items[0]!], window: { ...page.window, itemCount: page.window.itemCount + 1 } }
 })
 await publish(60, 2)
 await waitReading(() => expect(sample()?.error).toBeTruthy())
 const failed = inspectConversationConsumers({ hostId: 'local', agentSessionId: sid }).consumers[0]!
 expect(failed.accepted).toMatchObject({ id: before.id, revision: before.revision, recordCount: 60 })
 expect(ids().at(-1)).toBe('original-59'); expect(body.isConnected).toBe(true)
 if (failure === 'same display text') expect(container.textContent).toContain(rangeNotice)
 await render(); await render(); expect(attempts).toBe(1)
 const retry = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Retry conversation records')!
 expect(retry).toBeDefined(); failing = false
 await act(async () => retry.click())
 await waitReading(() => expect(ids().at(-1)).toBe('original-61'))
 expect(inspectConversationConsumers({ hostId: 'local', agentSessionId: sid }).consumers[0]!.error).toBeNull()
})
