// @vitest-environment happy-dom
import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { appendFile, writeFile } from 'node:fs/promises'
import { nativeHistoryFixture, jsonl, seedUnrelatedHistory } from '../../../packages/core/test/fixtures/native-history-session'
import { readCapturedHistoryOpening } from '../../../packages/core/src/captured-history'
import { AgentMuxError } from '../../../packages/core/src/errors'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { createClientUiRoot } from './helpers/client-ui-render'
import { activityReadingProps } from './helpers/activity-reading-props'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { inspectConversationConsumers } from '../src/renderer/src/lib/conversation-consumer-observation'
import { useHostedConversation } from '../../mobile/src/conversation/use-hosted-conversation'
import { MobileConversationStatusDetails } from '../../mobile/src/conversation/MobileConversationStatus'
import { useConversationView } from '@agentmux/client-ui/use-conversation-view'
import { consumeConversationWindowPage, type ConversationTimelineReadInput, type ConversationWindowAssembly, type AgentConversationReadPage, type ConversationReadRecord } from '@agentmux/core/conversation'

const closes: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { window.getSelection()?.removeAllRanges(); for (const close of closes.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
function originalId({ original }: ConversationReadRecord) {
  return original.kind === 'deferred' ? original.item.item.id : original.item.id
}
function gate() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
type Fixture = Awaited<ReturnType<typeof nativeHistoryFixture>>
const row = (id: string, content = id) => ({ type: 'user', uuid: id, sessionId: 'native-main', message: { role: 'user', content } })
const pause = async (ms = 80) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
const wait = (assertion: () => void) => vi.waitFor(async () => { await pause(15); assertion() }, { timeout: 7000, interval: 15 })
async function captured(f: Fixture, id: string) {
  // Publish isolated durable source records; never submit to an Agent or Run.
  await Reflect.get(f.client, 'persistAndPublishTimeline').call(f.client, { type: 'append', agentSessionId: f.session.agentSessionId,
    item: { id, agentSessionId: f.session.agentSessionId, kind: 'user_message', source: 'user', status: 'complete', title: 'Original captured input', content: id, createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: _tailFixtureEpoch(0, 0, 1) } },
  { source: 'agentmux', observedAt: _tailFixtureEpoch(0, 0, 1) }, 'local')
}
async function complete(read: (input: ConversationTimelineReadInput) => Promise<AgentConversationReadPage>, input: ConversationTimelineReadInput) {
  let pending: ConversationWindowAssembly | undefined, cursor = input.cursor
  for (let count = 0; count < 50; count++) {
    const page = await read({ ...input, ...(cursor ? { cursor } : {}) }), result = consumeConversationWindowPage(page, pending)
    if (result.kind === 'complete') return result.snapshot
    pending = result.pending; cursor = page.nextCursor!; expect(cursor).toBeTruthy()
  }
  throw Error('The bounded original frame did not complete')
}
type Port = Awaited<ReturnType<typeof desktopConversationReadBridge>>

// Match the frame accepted by this reader. A completed reply may belong to
// another window, or still be pending admission behind a protected selection.
async function releaseParked(port: Port, f: Fixture, accepted: { id: string; revision: number }) {
  const replies = [...vi.mocked(api.conversation.readAgentConversation).mock.settledResults,
    ...vi.mocked(api.conversation.readConversationChanges).mock.settledResults]
  const pages = replies.flatMap(result => result.type === 'fulfilled' ? [result.value] : [])
  const page = pages.find(page => page.agentSessionId === f.session.agentSessionId && page.window.complete &&
    page.window.id === accepted.id && page.window.revision === accepted.revision && page.window.view)
  if (!page?.window.view) throw Error('Expected a committed token for the original displayed window')
  const reference = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const before = await f.store.readMetadata(reference.agentSessionId)
  const result = await port.releaseConversationView({ ...reference, view: page.window.view })
  expect(result).toEqual({ ...reference, sourceHostId: page.sourceHostId, viewId: accepted.id, released: true })
  expect(await f.store.readMetadata(reference.agentSessionId)).toEqual(before)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
}
async function readingAction(host: HTMLElement, label: string) {
  const notice = host.querySelector<HTMLElement>('.activity-feed__reading-service')!
  const trigger = notice.querySelector<HTMLButtonElement>('.service-disclosure__trigger')!
  if (trigger.getAttribute('aria-expanded') !== 'true') await act(async () => trigger.click())
  return [...notice.querySelectorAll<HTMLButtonElement>('.conversation-read-issues button')].find(button => button.textContent === label)
}
function mount() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  const host = document.createElement('div'); document.body.append(host); const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  return { host, root }
}
const sample = (f: Fixture) => inspectConversationConsumers({ hostId: 'local', agentSessionId: f.session.agentSessionId }).consumers[0]!
const code = (error: Error | null) => (error as (Error & { code: string }) | null)?.code

it('actual Activity rebuilds a released current view in its original scope and watches later native and captured records', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([row('initial-native')]))
  closes.push(f.close); await captured(f, 'initial-captured')
  const metadata = await f.store.readMetadata(f.session.agentSessionId), store = useAppStore.getState()
  useAppStore.setState({ agentComposerDrafts: { [f.session.agentSessionId]: 'Original unsent draft' } })
  closes.push(() => useAppStore.setState(store, true))
  const port = await desktopConversationReadBridge(f, closes), reads = vi.mocked(api.conversation.readAgentConversation)
  const { host, root } = mount(), control = { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  const render = (visible = true) => act(async () => root.render(<ActivityView {...activityReadingProps({ control, visible, workspaceRoot: f.root })} />))
  await render()
  await wait(() => { expect(host.textContent).toContain('initial-native'); expect(host.textContent).toContain('initial-captured'); expect(sample(f).dirty).toBe(false); expect(sample(f).loading).toBe(false) })
  const initial = sample(f).accepted!
  await render(false); await pause()
  const hiddenReads = reads.mock.calls.length, hiddenChanges = vi.mocked(api.conversation.readConversationChanges).mock.calls.length
  await releaseParked(port, f, initial)
  await act(async () => { await appendFile(f.path, jsonl([row('new-native')])); await captured(f, 'new-captured') })
  await pause(140)
  expect(reads.mock.calls).toHaveLength(hiddenReads); expect(vi.mocked(api.conversation.readConversationChanges).mock.calls).toHaveLength(hiddenChanges)
  await render()
  await wait(() => { expect(host.textContent, 'An expired current view must reopen its original sources').toContain('new-native'); expect(host.textContent).toContain('new-captured'); expect(sample(f).watch.bound).toBe(true); expect(sample(f).loading).toBe(false) })
  const recovered = sample(f).accepted!
  expect(recovered.id).not.toBe(initial.id); expect(recovered.scope).toEqual(initial.scope); expect(recovered.sourceHostId).toBe(initial.sourceHostId)
  expect(sample(f).error).toBeNull(); expect(sample(f).historical).toBe(false)
  const reopen = reads.mock.calls.slice(hiddenReads).find(([input]) => !input.view && !input.cursor)![0]
  expect(reopen.nativeSource).toEqual({ providerId: 'claude', nativeSessionId: 'native-main' })
  await act(async () => { await appendFile(f.path, jsonl([row('watched-native')])); await captured(f, 'watched-captured') })
  await wait(() => { expect(host.textContent).toContain('watched-native'); expect(host.textContent).toContain('watched-captured') })
  expect(sample(f).accepted!.id).toBe(recovered.id)
  expect(await f.store.readMetadata(f.session.agentSessionId)).toEqual(metadata)
  expect(useAppStore.getState().agentComposerDrafts[f.session.agentSessionId]).toBe('Original unsent draft')
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it.each(['delayed', 'failed'] as const)('reads a reopened head before its %s watch and catches up the original cut once', async outcome => {
  const f = await nativeHistoryFixture('claude', jsonl([row('parked-native')]))
  closes.push(f.close); await captured(f, 'parked-captured')
  const port = await desktopConversationReadBridge(f, closes), { host, root } = mount()
  const control = { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  const render = (visible = true) => act(async () => root.render(<ActivityView {...activityReadingProps({ control, visible, workspaceRoot: f.root })} />))
  const bodies = () => [...host.querySelectorAll('.log-turn__body')].map(node => node.textContent)
  await render()
  await wait(() => {
    expect(bodies()).toEqual(expect.arrayContaining(['parked-captured', 'parked-native']))
    expect(sample(f)).toMatchObject({ loading: false, dirty: false, watch: { bound: true }, accepted: { recordCount: 2 } })
  })
  const original = sample(f).accepted!
  await render(false); await releaseParked(port, f, original)
  await appendFile(f.path, jsonl([row('reopened-native')])); await captured(f, 'reopened-captured')

  // Let the expired view fail normally. Hold the new subscription before it
  // reaches Core, so no live notification can rescue a missing catch-up.
  const watch = vi.mocked(api.conversation.observeConversation), changes = vi.mocked(api.conversation.readConversationChanges)
  const opening = gate(), recovery = gate()
  closes.push(() => { opening.resolve(); recovery.resolve() })
  const start = watch.mock.calls.length
  watch.mockImplementationOnce(port.observeConversation).mockImplementationOnce(async (...args) => {
    await opening.promise
    if (outcome === 'failed') throw new AgentMuxError('The new observation was disconnected.', 'CONTROL_UNAVAILABLE')
    return port.observeConversation(...args)
  })
  if (outcome === 'failed') watch.mockImplementationOnce(async (...args) => {
    await recovery.promise
    return port.observeConversation(...args)
  })
  await render()
  await wait(() => {
    expect(watch.mock.calls.slice(start)).toHaveLength(2)
    expect(sample(f).watch).toMatchObject({ binding: true, bound: false })
  })
  expect(bodies(), 'The accepted new body must not wait for its view observation').toContain('reopened-captured')
  expect(sample(f)).toMatchObject({ loading: false, inFlight: false, held: false, error: null })
  const reopened = sample(f).accepted!, before = changes.mock.calls.length
  expect(reopened.id).not.toBe(original.id)
  expect(reopened.scope).toEqual(original.scope)
  await appendFile(f.path, jsonl([row('gap-native')])); await captured(f, 'gap-captured')
  await act(async () => opening.resolve())
  if (outcome === 'failed') {
    await wait(() => {
      expect(sample(f)).toMatchObject({ observationError: { code: 'CONTROL_UNAVAILABLE' }, watch: { binding: true, bound: false } })
    })
    expect(sample(f).accepted).toEqual(reopened)
    expect(bodies()).toContain('reopened-captured')
    expect(host.querySelector('.activity-feed__reading-service')?.textContent).toContain('The new observation was disconnected.')
    await act(async () => recovery.resolve())
  }
  await wait(() => {
    expect(sample(f)).toMatchObject({ loading: false, dirty: false, observationError: null,
      accepted: { id: reopened.id, recordCount: 6 }, watch: { bound: true, closed: false, windowId: reopened.id } })
  })
  expect(changes.mock.calls[before]?.[0].checkpoint).toEqual(reopened.checkpoint)
  for (const source of ['native', 'captured']) {
    expect(bodies().filter(body => body?.endsWith(source))).toEqual(['parked-', 'reopened-', 'gap-'].map(prefix => prefix + source))
  }
  expect(watch.mock.calls.slice(start)).toHaveLength(outcome === 'failed' ? 3 : 2)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('actual Activity keeps its selected old frame until the rebuilt current head can be committed', async () => {
  const f = await nativeHistoryFixture('claude', jsonl(Array.from({ length: 130 }, (_, index) => row('selected-native-' + index, index === 30 ? 'Original **selected words** remain readable.' : 'Native original ' + index))))
  closes.push(f.close); await captured(f, 'initial-captured')
  const port = await desktopConversationReadBridge(f, closes), { host, root } = mount()
  const control = { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  const render = (visible = true) => act(async () => root.render(<ActivityView {...activityReadingProps({ control, visible, workspaceRoot: f.root })} />))
  await render()
  await wait(() => { expect(host.querySelector('[data-native-record-id="selected-native-30"] strong')).not.toBeNull(); expect(sample(f).dirty).toBe(false); expect(sample(f).loading).toBe(false) })
  const initial = sample(f).accepted!, selected = host.querySelector('[data-native-record-id="selected-native-30"] strong')!
  const range = document.createRange(); range.selectNodeContents(selected); window.getSelection()!.addRange(range)
  const feed = host.querySelector<HTMLElement>('.activity-feed')!
  Object.defineProperties(feed, { clientHeight: { configurable: true, value: 600 }, scrollHeight: { configurable: true, value: 2000 } })
  feed.scrollTop = 1400; await act(async () => feed.dispatchEvent(new Event('scroll')))
  feed.scrollTop = 300; await act(async () => feed.dispatchEvent(new Event('scroll')))
  await wait(() => expect(sample(f).loading).toBe(false))
  await render(false); await pause(); await releaseParked(port, f, initial)
  await act(async () => { await appendFile(f.path, jsonl(Array.from({ length: 105 }, (_, index) => row('new-head-' + index)))); await captured(f, 'new-captured') })
  await render()
  await wait(() => { expect(sample(f).held).toBe(true); expect(sample(f).pending?.id).not.toBe(initial.id); expect(sample(f).loading).toBe(false) })
  expect(sample(f).accepted!.id).toBe(initial.id); expect(selected.isConnected).toBe(true)
  expect(window.getSelection()!.getRangeAt(0)).toBe(range); expect(window.getSelection()!.toString()).toBe('selected words')
  expect(feed.scrollTop).toBe(300)
  expect(host.textContent).not.toContain('new-head-104')
  await act(async () => { window.getSelection()!.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
  await wait(() => { expect(sample(f).held).toBe(false); expect(sample(f).accepted!.id).not.toBe(initial.id); expect(host.textContent).toContain('new-head-104'); expect(host.textContent).toContain('new-captured') })
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('an expired exact historical anchor keeps its original version and never automatically opens a current head', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([row('anchored-original')]))
  closes.push(f.close); await captured(f, 'anchored-captured')
  const port = await desktopConversationReadBridge(f, closes), ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }, { root } = mount()
  let view!: ReturnType<typeof useConversationView>
  function Consumer({ active = true }: { active?: boolean }) { view = useConversationView(api.conversation, ref, active); return <output>{view.snapshot?.window.id}</output> }
  await act(async () => root.render(<Consumer />))
  await wait(() => { expect(view.snapshot).toBeTruthy(); expect(view.inspect().dirty).toBe(false); expect(view.loading).toBe(false) })
  const record = view.snapshot!.units.flatMap(unit => unit.records).find(record => originalId(record) === 'anchored-original')!
  const anchor = { record: record.reference!, revision: record.revision, frontier: view.snapshot!.window.checkpoint }
  await act(async () => { await view.reveal(anchor) })
  await wait(() => { expect(view.historical).toBe(true); expect(view.loading).toBe(false) })
  const accepted = view.snapshot!
  await act(async () => root.render(<Consumer active={false} />)); await pause(); await releaseParked(port, f, accepted.window)
  const before = vi.mocked(api.conversation.readAgentConversation).mock.calls.length
  await appendFile(f.path, jsonl([row('later-current-head')]))
  await act(async () => root.render(<Consumer />))
  await wait(() => { expect(code(view.error)).toBe('AGENT_CONVERSATION_VIEW_EXPIRED'); expect(view.loading).toBe(false) })
  await pause(220)
  expect(vi.mocked(api.conversation.readAgentConversation).mock.calls.slice(before).every(([input]) => Boolean(input.view))).toBe(true)
  expect(view.snapshot!.window.id).toBe(accepted.window.id); expect(view.snapshot!.window.anchor).toEqual(anchor)
  expect(view.snapshot!.units.flatMap(unit => unit.records.map(originalId))).toEqual(['anchored-original'])
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it.each(['service', 'service-retry', 'jump', 'jump-replacement'] as const)('actual Activity keeps an expired older frame until Read current records explicitly opens its original source (%s)', async action => {
  const f = await nativeHistoryFixture('claude', jsonl(Array.from({ length: 1400 }, (_, index) => row('historical-native-' + index))))
  closes.push(f.close); await captured(f, 'historical-captured')
  const metadata = await f.store.readMetadata(f.session.agentSessionId), store = useAppStore.getState()
  useAppStore.setState({ agentComposerDrafts: { [f.session.agentSessionId]: 'Original historical draft' } })
  closes.push(() => useAppStore.setState(store, true))
  let owner = f.client
  const port = await desktopConversationReadBridge(f, closes, () => [{ hostId: 'local', client: owner }]), { host, root } = mount()
  const control = { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  const render = (visible = true) => act(async () => root.render(<ActivityView {...activityReadingProps({ control, visible, workspaceRoot: f.root })} />))
  await render()
  await wait(() => { expect(host.textContent).toContain('historical-native-1399'); expect(sample(f).dirty).toBe(false); expect(sample(f).loading).toBe(false) })
  const feed = host.querySelector<HTMLElement>('.activity-feed')!
  Object.defineProperties(feed, { clientHeight: { configurable: true, value: 600 }, scrollHeight: { configurable: true, value: 5000 } })
  feed.scrollTop = 3000
  await act(async () => feed.dispatchEvent(new Event('scroll')))
  for (let count = 0; count < 13 && !sample(f).historical; count++) {
    const revision = sample(f).accepted!.revision
    const earlier = feed.querySelector<HTMLButtonElement>('.activity-feed__reading-action')!
    expect(earlier.textContent).toBe('Earlier')
    await act(async () => earlier.click())
    // One Earlier demand can fill several complete pages. Each page must
    // advance the original window while the same request is still loading.
    let previous = revision
    while (sample(f).loading) {
      await wait(() => {
        const next = sample(f)
        if (next.loading) expect(next.accepted!.revision).toBeGreaterThan(previous)
      })
      previous = sample(f).accepted!.revision
    }
    expect(previous).toBeGreaterThan(revision)
    expect(sample(f).loading).toBe(false)
  }
  expect(sample(f).historical).toBe(true)
  const accepted = sample(f).accepted!, priorBody = host.querySelector('[data-native-record-id]')!.textContent
  await render(false); await pause(); await releaseParked(port, f, accepted)
  await act(async () => { await appendFile(f.path, jsonl([row('explicit-current-native')])); await captured(f, 'explicit-current-captured') })
  const reads = vi.mocked(api.conversation.readAgentConversation), before = reads.mock.calls.length
  await render()
  await wait(() => { expect(sample(f).error?.code).toBe('AGENT_CONVERSATION_VIEW_EXPIRED'); expect(sample(f).loading).toBe(false) })
  await pause(160)
  expect(reads.mock.calls.slice(before).every(([input]) => Boolean(input.view))).toBe(true)
  expect(sample(f).accepted!.id).toBe(accepted.id); expect(sample(f).historical).toBe(true)
  expect(host.textContent).toContain(priorBody); expect(host.textContent).not.toContain('explicit-current-native')
  const current = await readingAction(host, 'Read current records')
  expect(current, 'An expired historical view needs its real explicit current-record action').toBeDefined(); expect(current!.disabled).toBe(false)
  expect(host.querySelectorAll('.activity-feed__reading-service'), 'One unified reader failure must produce one service notice').toHaveLength(1)
  const selected = host.querySelector('[data-native-record-id]')!, position = feed.scrollTop
  const start = reads.mock.calls.length
  let button = current!
  if (action === 'jump-replacement') {
    const other = await nativeHistoryFixture('claude', jsonl([row('foreign-native')]))
    closes.push(other.close); await captured(other, 'foreign-captured')
    owner = other.client
  }
  if (action === 'jump' || action === 'jump-replacement') {
    button = host.querySelector<HTMLButtonElement>('[data-message-tool-control="jump-to-latest"]')!
    expect(button.disabled).toBe(false)
  }
  if (action === 'service-retry') {
    const range = document.createRange()
    range.selectNodeContents(selected); window.getSelection()!.addRange(range)
    const text = range.toString()
    expect(text).toContain('historical-native-')
    const direct = f.client.readAgentConversation.bind(f.client)
    const failed = vi.spyOn(f.client, 'readAgentConversation').mockImplementation(async (input, options) => {
      if (!input.view && !input.cursor) throw new AgentMuxError('The original source is temporarily unavailable.', 'CONTROL_UNAVAILABLE')
      return direct(input, options)
    })
    await act(async () => button.click())
    await wait(() => { expect(sample(f).error?.code).toBe('CONTROL_UNAVAILABLE'); expect(sample(f).loading).toBe(false) })
    await pause(350)
    expect(failed).toHaveBeenCalledTimes(1)
    failed.mockRestore()
    expect(sample(f).accepted!.id).toBe(accepted.id); expect(feed.scrollTop).toBe(position)
    expect(selected.isConnected).toBe(true); expect(window.getSelection()!.getRangeAt(0)).toBe(range)
    expect(window.getSelection()!.toString()).toBe(text); expect(host.textContent).not.toContain('explicit-current-native')
    await act(async () => { window.getSelection()!.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
    button = (await readingAction(host, 'Retry conversation records'))!
    expect(button.disabled).toBe(false)
  }
  await act(async () => button.click())
  const openings = reads.mock.calls.slice(start).map(([input]) => ({ native: input.nativeSource, cursor: !!input.cursor, view: !!input.view, background: !!input.background }))
  const fresh = { native: { providerId: 'claude', nativeSessionId: 'native-main' }, cursor: false, view: false, background: false }
  expect(openings).toEqual(action === 'service-retry' ? [fresh, fresh] : [fresh])
  if (action === 'jump-replacement') {
    await wait(() => expect(sample(f).loading).toBe(false))
    expect(sample(f).accepted!.scope).toEqual(accepted.scope)
    expect(sample(f).error?.code).toBe('CONTROL_PROTOCOL_ERROR')
    expect(host.textContent).toContain(priorBody); expect(host.textContent).not.toContain('foreign-native')
    expect(host.textContent).not.toContain('foreign-captured')
    owner = f.client
    const retry = await readingAction(host, 'Retry conversation records')
    await act(async () => retry!.click())
  }
  await wait(() => { expect(host.textContent).toContain('explicit-current-native'); expect(host.textContent).toContain('explicit-current-captured'); expect(sample(f).error).toBeNull(); expect(sample(f).watch.bound).toBe(true) })
  const read = reads.mock.calls.slice(before).find(([input]) => !input.view && !input.cursor)![0]
  expect(read.nativeSource).toEqual({ providerId: 'claude', nativeSessionId: 'native-main' })
  expect(sample(f).accepted!.id).not.toBe(accepted.id); expect(sample(f).accepted!.scope).toEqual(accepted.scope)
  expect(await f.store.readMetadata(f.session.agentSessionId)).toEqual(metadata)
  expect(useAppStore.getState().agentComposerDrafts[f.session.agentSessionId]).toBe('Original historical draft')
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
}, 30000)

it.each(['original', 'replacement'] as const)('verifies the %s captured epoch on the opening continuation before returning to latest', async source => {
  const f = await nativeHistoryFixture('claude', jsonl([row('accepted-native')]))
  const other = await nativeHistoryFixture('claude', jsonl([row('foreign-native')]))
  closes.push(f.close, other.close); await captured(f, 'accepted-captured'); await captured(other, 'foreign-captured')
  let owner = f
  await desktopConversationReadBridge(f, closes, () => [{ hostId: 'local', client: owner.client }])
  const { root } = mount(), ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  let view!: ReturnType<typeof useConversationView>
  function Consumer() { view = useConversationView(api.conversation, ref, true); return <output>{view.snapshot?.window.id}</output> }
  await act(async () => root.render(<Consumer />))
  const ids = () => view.snapshot!.units.flatMap(unit => unit.records.map(originalId))
  await wait(() => { expect(ids()).toContain('accepted-captured'); expect(view.loading).toBe(false); expect(view.inspect().dirty).toBe(false) })
  const accepted = view.snapshot!
  if (source === 'replacement') owner = other
  else await appendFile(f.path, jsonl([row('new-original-native')]))
  const original = owner.store[readCapturedHistoryOpening].bind(owner.store)
  const capturedReady = gate()
  closes.push(() => capturedReady.resolve())
  vi.spyOn(owner.store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => { await capturedReady.promise; return original(...args) })
  const reads = vi.mocked(api.conversation.readAgentConversation), before = reads.mock.calls.length
  let request!: Promise<void>
  await act(async () => { request = view.returnToLatest() })
  await wait(() => expect(reads.mock.settledResults[before]?.type).toBe('fulfilled'))
  const opening: AgentConversationReadPage = await reads.mock.results[before]!.value
  const continuation = opening.coverage.flatMap(entry => entry.gaps)
    .find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')?.continuation
  expect(continuation).toBeTruthy()
  expect(view.snapshot).toBe(accepted)
  await act(async () => { capturedReady.resolve(); await request })
  expect(reads.mock.calls[before + 1]?.[0].cursor).toBe(continuation)
  if (source === 'replacement') {
    expect(code(view.error)).toBe('CONTROL_PROTOCOL_ERROR')
    expect(view.snapshot).toBe(accepted)
    await act(async () => { await view.selectSource({ providerId: 'claude', nativeSessionId: 'native-main' }) })
    await wait(() => expect(ids()).toContain('foreign-captured'))
    expect(view.error).toBeNull()
  } else {
    expect(ids()).toContain('new-original-native')
    expect(view.snapshot!.scope).toEqual(accepted.scope)
  }
})

it('allows a previously unbound captured epoch to open without waiting for the native body', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([row('original-native')]))
  closes.push(f.close); await captured(f, 'first-captured')
  await desktopConversationReadBridge(f, closes)
  const { root } = mount(), ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const originalCaptured = f.store[readCapturedHistoryOpening].bind(f.store), originalNative = f.client['readSessionHistoryPage']
  const firstCaptured = gate(), nextNative = gate()
  closes.push(() => { firstCaptured.resolve(); nextNative.resolve(); f.client['readSessionHistoryPage'] = originalNative })
  vi.spyOn(f.store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => { await firstCaptured.promise; return originalCaptured(...args) })
  let view!: ReturnType<typeof useConversationView>
  function Consumer() { view = useConversationView(api.conversation, ref, true); return <output>{view.snapshot?.window.id}</output> }
  await act(async () => root.render(<Consumer />))
  await wait(() => { expect(view.snapshot?.scope.sources).toContainEqual({ kind: 'captured' }); expect(view.loading).toBe(false) })
  const accepted = view.snapshot!
  f.client['readSessionHistoryPage'] = async (...args) => { await nextNative.promise; return originalNative.call(f.client, ...args) }
  await act(async () => { void view.returnToLatest() })
  await wait(() => expect(view.snapshot?.units.flatMap(unit => unit.records.map(originalId))).toContain('first-captured'))
  expect(view.snapshot!.window.id).not.toBe(accepted.window.id)
  expect(view.snapshot!.scope.sources).toContainEqual({ kind: 'captured', epoch: expect.any(String) })
  expect(view.error).toBeNull()
  await act(async () => { nextNative.resolve(); firstCaptured.resolve() })
  await wait(() => expect(view.snapshot?.units.flatMap(unit => unit.records.map(originalId))).toContain('original-native'))
})

it('a rebuilt temporary window cannot replace the original captured epoch and releases its rejected frame', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([row('accepted-native')]))
  const other = await nativeHistoryFixture('claude', jsonl([row('different-native')]))
  closes.push(f.close, other.close); await captured(f, 'accepted-captured'); await captured(other, 'different-captured')
  let owner = f.client
  const port = await desktopConversationReadBridge(f, closes, () => [{ hostId: 'local', client: owner }]), { host, root } = mount()
  const control = { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  const render = (visible = true) => act(async () => root.render(<ActivityView {...activityReadingProps({ control, visible, workspaceRoot: f.root })} />))
  await render()
  await wait(() => { expect(host.textContent).toContain('accepted-native'); expect(sample(f).dirty).toBe(false); expect(sample(f).loading).toBe(false) })
  const initial = sample(f).accepted!
  await render(false); await pause(); await releaseParked(port, f, initial); owner = other.client
  const releases = vi.mocked(api.conversation.releaseConversationView), before = vi.mocked(api.conversation.readAgentConversation).mock.calls.length
  await render()
  await wait(() => { expect(sample(f).error?.code, 'A rebuilt view must reject another original source scope').toBe('CONTROL_PROTOCOL_ERROR'); expect(sample(f).loading).toBe(false); expect(releases.mock.calls.length).toBeGreaterThan(0) })
  const attempts = vi.mocked(api.conversation.readAgentConversation).mock.calls.length
  await pause(220); expect(vi.mocked(api.conversation.readAgentConversation).mock.calls).toHaveLength(attempts)
  expect(vi.mocked(api.conversation.readAgentConversation).mock.calls.slice(before).filter(([input]) => !input.view && !input.cursor)).toHaveLength(1)
  expect(sample(f).accepted!.id).toBe(initial.id); expect(sample(f).accepted!.scope).toEqual(initial.scope)
  expect(host.textContent).toContain('accepted-native'); expect(host.textContent).toContain('accepted-captured')
  expect(host.textContent).not.toContain('different-native'); expect(host.textContent).not.toContain('different-captured')
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0]); expect(other.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('a real rejected native source cut is not treated as temporary-view expiry', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([row('original-native-cut')]))
  closes.push(f.close); await captured(f, 'original-captured-cut')
  await desktopConversationReadBridge(f, closes); const { host, root } = mount()
  const control = { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  const render = (visible = true) => act(async () => root.render(<ActivityView {...activityReadingProps({ control, visible, workspaceRoot: f.root })} />))
  await render()
  await wait(() => { expect(host.textContent).toContain('original-native-cut'); expect(sample(f).dirty).toBe(false); expect(sample(f).loading).toBe(false) })
  const initial = sample(f).accepted!
  await render(false); await pause()
  await writeFile(f.path, jsonl([row('replacement-native')]))
  const before = vi.mocked(api.conversation.readAgentConversation).mock.calls.length
  await render()
  await wait(() => {
    expect(sample(f).accepted?.coverage.find(entry => entry.source.kind === 'native')).toMatchObject({
      current: 'unavailable', gaps: [{ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' }]
    })
    expect(sample(f).error?.code).toBe('AGENT_CONVERSATION_SOURCE_READ_UNAVAILABLE')
    expect(sample(f).loading).toBe(false)
  })
  await pause(220)
  expect(vi.mocked(api.conversation.readAgentConversation).mock.calls.slice(before).every(([input]) => Boolean(input.view))).toBe(true)
  expect(sample(f).accepted!.id).toBe(initial.id); expect(host.textContent).toContain('original-native-cut'); expect(host.textContent).not.toContain('replacement-native')
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it.each(['watch-first', 'read-first'] as const)('a failed expired-current reopen stops until the existing explicit Retry is requested (%s)', async order => {
  const f = await nativeHistoryFixture('claude', jsonl([row('retained-native')]))
  closes.push(f.close); await captured(f, 'retained-captured')
  const port = await desktopConversationReadBridge(f, closes), original = f.client.readAgentConversation.bind(f.client)
  let fail = false, attempts = 0
  vi.spyOn(f.client, 'readAgentConversation').mockImplementation(async (input, options) => {
    if (input.nativeSource && !input.view && !input.cursor) { attempts++; if (fail) throw new AgentMuxError('The isolated original source is temporarily unavailable.', 'CONTROL_UNAVAILABLE') }
    return original(input, options)
  })
  const { host, root } = mount(), control = { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  const render = (visible = true) => act(async () => root.render(<ActivityView {...activityReadingProps({ control, visible, workspaceRoot: f.root })} />))
  await render()
  await wait(() => { expect(host.textContent).toContain('retained-native'); expect(sample(f).dirty).toBe(false); expect(sample(f).loading).toBe(false) })
  const initial = sample(f).accepted!
  await render(false); await pause(); await releaseParked(port, f, initial); fail = true
  await appendFile(f.path, jsonl([row('recovered-native')])); await captured(f, 'recovered-captured')
  // Both errors come from the released Core view. Control only which receipt
  // the mounted consumer sees first, including a late observer rejection.
  const read = vi.mocked(api.conversation.readConversationChanges), watch = vi.mocked(api.conversation.observeConversation)
  const readArrived = gate(), watchArrived = gate()
  const deliverRead = gate(), deliverWatch = gate()
  closes.push(() => { deliverRead.resolve(); deliverWatch.resolve() })
  read.mockImplementationOnce((...args) => port.readConversationChanges(...args).catch(async error => {
    readArrived.resolve(); await deliverRead.promise; throw error
  }))
  watch.mockImplementationOnce((...args) => port.observeConversation(...args).catch(async error => {
    watchArrived.resolve(); await deliverWatch.promise; throw error
  }))
  const changeIndex = read.mock.calls.length, watchIndex = watch.mock.calls.length
  await render()
  await Promise.all([readArrived.promise, watchArrived.promise])
  if (order === 'watch-first') await act(async () => { deliverWatch.resolve() })
  await act(async () => { deliverRead.resolve() })
  await wait(() => { expect(attempts).toBe(1); expect(sample(f).error?.code).toBe('CONTROL_UNAVAILABLE'); expect(sample(f).loading).toBe(false) })
  if (order === 'read-first') await act(async () => { deliverWatch.resolve() })
  for (const result of [read.mock.settledResults[changeIndex], watch.mock.settledResults[watchIndex]])
    expect(result).toMatchObject({ type: 'rejected', value: { code: 'AGENT_CONVERSATION_VIEW_EXPIRED' } })
  await pause(450); expect(attempts).toBe(1); expect(sample(f).accepted!.id).toBe(initial.id)
  expect(host.textContent).toContain('retained-native'); expect(host.textContent).not.toContain('recovered-native')
  const retry = await readingAction(host, 'Retry conversation records')
  expect(retry).toBeDefined(); expect(retry!.disabled).toBe(false)
  fail = false; await act(async () => retry!.click())
  await wait(() => { expect(host.textContent).toContain('recovered-native'); expect(host.textContent).toContain('recovered-captured'); expect(sample(f).error).toBeNull(); expect(sample(f).watch.bound).toBe(true) })
  expect(attempts).toBe(2); expect(sample(f).accepted!.scope).toEqual(initial.scope)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it.each(['native', 'captured'] as const)('a rebuilt view with unavailable %s coverage retains the accepted originals until explicit Retry succeeds', async source => {
  const f = await nativeHistoryFixture('claude', jsonl([row('available-original-native')]))
  closes.push(f.close); await captured(f, 'available-original-captured')
  const port = await desktopConversationReadBridge(f, closes), originalNative = f.client['readSessionHistoryPage'], originalCaptured = f.store[readCapturedHistoryOpening].bind(f.store)
  let fail = false, failedFrames = 0
  f.client['readSessionHistoryPage'] = async (...args) => {
    if (source === 'native' && fail && !args[1].cursor) throw Error('The isolated native head could not be read')
    return originalNative.call(f.client, ...args)
  }
  closes.push(() => { f.client['readSessionHistoryPage'] = originalNative })
  vi.spyOn(f.store, readCapturedHistoryOpening).mockImplementation(async (...args) => {
    const opening = await originalCaptured(...args)
    if (source === 'captured' && fail && 'page' in opening)
      return { stream: opening.page.stream, error: Error('The isolated captured head could not be read') }
    return opening
  })
  const original = f.client.readAgentConversation.bind(f.client)
  vi.spyOn(f.client, 'readAgentConversation').mockImplementation(async (...args) => {
    const page = await original(...args)
    if (page.window.complete && page.coverage.some(coverage => coverage.source.kind === source && coverage.current === 'unavailable')) failedFrames++
    return page
  })
  const { host, root } = mount(), control = { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  const render = (visible = true) => act(async () => root.render(<ActivityView {...activityReadingProps({ control, visible, workspaceRoot: f.root })} />))
  await render()
  await wait(() => { expect(host.textContent).toContain('available-original-native'); expect(host.textContent).toContain('available-original-captured'); expect(sample(f).dirty).toBe(false); expect(sample(f).loading).toBe(false) })
  const initial = sample(f).accepted!
  await render(false); await pause(); await releaseParked(port, f, initial); fail = true
  await act(async () => { await appendFile(f.path, jsonl([row('complete-recovered-native')])); await captured(f, 'complete-recovered-captured') })
  await render()
  await wait(() => { expect(failedFrames).toBeGreaterThan(0); expect(sample(f).loading).toBe(false) })
  await pause(140)
  expect(sample(f).accepted!.id, 'Unavailable source coverage must not replace the previously readable frame').toBe(initial.id)
  expect(host.textContent).toContain('available-original-native'); expect(host.textContent).toContain('available-original-captured')
  expect(sample(f).error?.code).toBe('AGENT_CONVERSATION_SOURCE_READ_UNAVAILABLE')
  const attempts = vi.mocked(api.conversation.readAgentConversation).mock.calls.length
  await pause(180); expect(vi.mocked(api.conversation.readAgentConversation).mock.calls).toHaveLength(attempts)
  const retry = await readingAction(host, 'Retry conversation records')
  expect(retry).toBeDefined(); fail = false; await act(async () => retry!.click())
  await wait(() => { expect(host.textContent).toContain('complete-recovered-native'); expect(host.textContent).toContain('complete-recovered-captured'); expect(sample(f).error).toBeNull(); expect(sample(f).loading).toBe(false) })
  expect(sample(f).accepted!.scope).toEqual(initial.scope)
  expect(host.textContent).toContain('available-original-native'); expect(host.textContent).toContain('available-original-captured')
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('parks the same view across unrelated reading and only releases it when its reader leaves', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([row('parked-native')]))
  closes.push(f.close)
  await captured(f, 'parked-captured')
  const other = await seedUnrelatedHistory(f)
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const original = await f.store.readMetadata(ref.agentSessionId)
  const port = await desktopConversationReadBridge(f, closes)
  const { root, host } = mount()
  const reads = vi.mocked(api.conversation.readAgentConversation), changes = vi.mocked(api.conversation.readConversationChanges)
  const watches = vi.mocked(api.conversation.observeConversation), releases = vi.mocked(api.conversation.releaseConversationView)
  let view!: ReturnType<typeof useConversationView>
  function Reader({ active }: { active: boolean }) {
    view = useConversationView(api.conversation, ref, active)
    return <output>{view.snapshot?.units.flatMap(unit => unit.records.map(originalId)).join(' ')}</output>
  }
  const present = (active: boolean) => act(async () => root.render(<Reader active={active} />))
  const ready = () => wait(() => {
    expect(view.inspect()).toMatchObject({ inFlight: false, dirty: false, watch: { bound: true }, error: null })
    expect(host.textContent).toContain('parked-native')
    expect(host.textContent).toContain('parked-captured')
  })
  await present(true); await ready()
  const initial = view.snapshot!, body = host.textContent
  const opened = reads.mock.calls.length
  for (const count of [1, 32]) {
    const closed = watches.mock.settledResults.at(-1)!
    if (closed.type !== 'fulfilled') throw Error('The original observation did not open')
    const watched = watches.mock.calls.length, changed = changes.mock.calls.length
    await present(false)
    expect(closed.value.closed.aborted).toBe(true)
    const peers = []
    for (let index = 0; index < count; index++) {
      const target = { ...ref, agentSessionId: index % 2 ? ref.agentSessionId : other }
      const peer = await complete(port.readAgentConversation, { ...target, limit: 100 })
      expect(peer.window.view).toBeTruthy()
      expect(peer.window.id).not.toBe(initial.window.id)
      peers.push({ ...target, view: peer.window.view!, id: peer.window.id })
    }
    expect(new Set(peers.map(peer => peer.id)).size).toBe(count)
    expect(changes.mock.calls).toHaveLength(changed)
    expect(watches.mock.calls).toHaveLength(watched)
    await present(true); await ready()
    expect(view.snapshot!.window.id).toBe(initial.window.id)
    expect(view.snapshot!.window.checkpoint).toEqual(initial.window.checkpoint)
    expect(host.textContent).toBe(body)
    expect(reads.mock.calls).toHaveLength(opened)
    expect(watches.mock.calls).toHaveLength(watched + 1)
    expect(changes.mock.calls.length - changed).toBe(2)
    expect(releases).not.toHaveBeenCalled()
    for (const { id, ...input } of peers)
      expect(await port.releaseConversationView(input)).toMatchObject({ agentSessionId: input.agentSessionId, viewId: id, released: true })
  }
  await act(async () => root.render(null))
  await wait(() => expect(releases.mock.settledResults).toHaveLength(1))
  expect(releases.mock.settledResults[0]).toMatchObject({ type: 'fulfilled', value: { ...ref, viewId: initial.window.id, released: true } })
  expect(await port.releaseConversationView({ ...ref, view: initial.window.view! })).toMatchObject({ viewId: initial.window.id, released: false })
  expect(await f.store.readMetadata(ref.agentSessionId)).toEqual(original)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('a transiently disconnected observation resumes the original live view and receives later records', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([row('connected-native')]))
  closes.push(f.close); await captured(f, 'connected-captured')
  await desktopConversationReadBridge(f, closes)
  const { host, root } = mount()
  const control = { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  await act(async () => root.render(<ActivityView {...activityReadingProps({ control, visible: true, workspaceRoot: f.root })} />))
  await wait(() => {
    expect(sample(f)).toMatchObject({ dirty: false, loading: false, watch: { bound: true } })
    expect(host.textContent).toContain('connected-native')
  })
  const initial = sample(f).accepted!, watches = vi.mocked(api.conversation.observeConversation)
  const reads = vi.mocked(api.conversation.readAgentConversation), opened = reads.mock.calls.length
  const connected = watches.mock.settledResults.at(-1)!
  if (connected.type !== 'fulfilled') throw Error('Expected the current view observation')
  const watched = watches.mock.calls.length
  await act(async () => connected.value.dispose())
  await wait(() => {
    expect(watches).toHaveBeenCalledTimes(watched + 1)
    expect(sample(f)).toMatchObject({ loading: false, error: null, accepted: { id: initial.id }, watch: { bound: true } })
  })
  expect(reads.mock.calls.slice(opened)).toHaveLength(1)
  expect(reads.mock.calls[opened]![0].view).toBeTruthy()
  await act(async () => captured(f, 'after-reconnect'))
  await wait(() => expect(host.textContent).toContain('after-reconnect'))
  expect(sample(f).accepted!.id).toBe(initial.id)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

function mountMobileStatus(f: Fixture) {
  const { host, root } = mount(), agentSessionId = f.session.agentSessionId
  const client = { ...api.conversation, readAgentSession: f.client.readAgentSession.bind(f.client),
    readAgentInputEpoch: f.client.readAgentInputEpoch.bind(f.client), readAgentInputMailbox: f.client.readAgentInputMailbox.bind(f.client),
    readAgentSessionHistory: f.client.readAgentSessionHistory.bind(f.client), sessionHistoryResource: f.client.sessionHistoryResource.bind(f.client),
    conversationCheckpoint: f.client.conversationCheckpoint.bind(f.client), dispose: f.client.dispose.bind(f.client) }
  let reading!: ReturnType<typeof useHostedConversation>
  function Consumer({ active = true }: { active?: boolean }) {
    reading = useHostedConversation(client, agentSessionId, active)
    return <MobileConversationStatusDetails status={{ client, agentSessionId, session: reading.session, metadata: reading.metadata,
      readingIssue: reading.notice, agentIssue: null, connection: { state: 'connected', message: '' },
      retryReading: reading.retryReading, refresh: after => reading.refresh(!after, after) }}
      onConnection={() => {}} {...(!active ? { returnToConversation: () => root.render(<Consumer />) } : {})} />
  }
  const show = (active = true) => act(async () => root.render(<Consumer active={active} />))
  return { host, show, get reading() { return reading } }
}

it.each(['before', 'during'] as const)('mobile status discovers a newly confirmed native source with the original observation arriving %s explicit refresh', async order => {
  const f = await nativeHistoryFixture('claude', jsonl([row('original-native')]))
  closes.push(f.close); await captured(f, 'original-captured')
  const port = await desktopConversationReadBridge(f, closes)
  const current = { ...f.session, nativeHandle: { ...f.session.nativeHandle!, sessionId: 'native-second', transcriptPath: f.root + '/second.jsonl' } }
  await writeFile(current.nativeHandle.transcriptPath, jsonl([{ ...row('confirmed-second'), sessionId: 'native-second' }]))
  const observe = vi.mocked(api.conversation.observeConversation)
  const original = gate(), fresh = gate()
  closes.push(() => { original.resolve(); fresh.resolve() })
  if (order === 'before') original.resolve()
  let discoveries = 0, firstReturned = false
  observe.mockImplementation(async (input, callback, options) => {
    if (input.view) return port.observeConversation(input, callback, options)
    const first = ++discoveries === 1
    if (first) await f.store.compareAndSwap(f.session, current)
    const result = await port.observeConversation(input, callback, options)
    await (first ? original : fresh).promise
    if (first) firstReturned = true
    return result
  })
  const status = mountMobileStatus(f)
  const source = (nativeSessionId: string) => ({ kind: 'native', providerId: 'claude', nativeSessionId })
  const records = () => status.reading.frame!.units.flatMap(unit => unit.records.map(originalId))
  await status.show()
  await wait(() => {
    expect(status.reading.notice).toBeTruthy()
    expect(firstReturned).toBe(order === 'before')
    expect(status.reading.reading).toBe(false)
    expect(status.reading.frame?.scope.sources).toContainEqual(source('native-main'))
    expect(records()).toContain('original-native')
  })
  expect(discoveries).toBe(1)
  const reads = vi.mocked(api.conversation.readAgentConversation), start = reads.mock.calls.length
  const refresh = [...status.host.querySelectorAll('button')].find(button => button.textContent === '读取当前记录')
  expect(refresh).toBeDefined()
  await act(async () => refresh!.click())
  await wait(() => expect(discoveries).toBe(2))
  await act(async () => original.resolve())
  await wait(() => expect(firstReturned).toBe(true))
  expect(records()).toContain('original-native')
  expect(records()).not.toContain('confirmed-second')
  await act(async () => fresh.resolve())
  await wait(() => {
    expect(status.reading.frame?.scope.sources).toContainEqual(source('native-second'))
    expect(records()).toContain('confirmed-second')
    expect(status.reading.reading).toBe(false)
    expect(status.reading.notice).toBeNull()
  })
  expect(reads.mock.calls.slice(start).some(([input]) => input.nativeSource?.nativeSessionId === 'native-main')).toBe(false)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it.each(['foreground', 'afterActivation'] as const)('mobile status opens the accepted source instead of retrying a released history cursor (%s)', async route => {
  const f = await nativeHistoryFixture('claude', jsonl(Array.from({ length: 1400 }, (_, index) => row('mobile-native-' + index))))
  const other = await nativeHistoryFixture('claude', jsonl([row('foreign-native')]))
  closes.push(f.close, other.close); await captured(f, 'original-captured'); await captured(other, 'foreign-captured')
  let owner = f.client
  const port = await desktopConversationReadBridge(f, closes, () => [{ hostId: 'local', client: owner }])
  const status = mountMobileStatus(f)
  const { show, host } = status
  await show()
  await wait(() => {
    expect(status.reading.frame?.scope.sources).toContainEqual({ kind: 'captured', epoch: expect.any(String) })
    expect(status.reading.frame?.units.flatMap(unit => unit.records.map(originalId))).toContain('mobile-native-1399')
    expect(status.reading.frame?.window.navigation.older).toBeTruthy()
    expect(status.reading.reading).toBe(false)
  })
  for (let n = 0; n < 15 && !status.reading.olderWindow; n++) await act(async () => { await status.reading.older() })
  expect(status.reading.olderWindow).toBe(true)
  const original = status.reading.frame!
  expect(original.scope.sources).toContainEqual({ kind: 'captured', epoch: expect.any(String) })
  await show(false); await pause(); await releaseParked(port, f, original.window)
  await appendFile(f.path, jsonl([row('mobile-after-expiry')]))
  await show()
  await wait(() => { expect(code(status.reading.readError)).toBe('AGENT_CONVERSATION_VIEW_EXPIRED'); expect(status.reading.reading).toBe(false) })
  if (route === 'afterActivation') await show(false)
  const buttons = () => [...host.querySelectorAll('button')]
  const prefix = route === 'afterActivation' ? '返回并' : ''
  expect(buttons().map(button => button.textContent)).not.toContain(prefix + '重试原读取')
  const current = buttons().find(button => button.textContent === prefix + '读取当前记录')
  expect(current).toBeDefined()
  const reads = vi.mocked(api.conversation.readAgentConversation), start = reads.mock.calls.length
  if (route === 'afterActivation') owner = other.client
  await act(async () => current!.click())
  const fresh = () => reads.mock.calls.slice(start).filter(([input]) => !input.view && !input.cursor)
  await wait(() => { expect(fresh()).toHaveLength(1); expect(status.reading.reading).toBe(false) })
  expect(reads.mock.calls[start]![0].nativeSource).toEqual({ providerId: 'claude', nativeSessionId: 'native-main' })
  expect(reads.mock.calls.slice(start).some(([input]) => input.view === original.window.view)).toBe(false)
  if (route === 'afterActivation') {
    expect(code(status.reading.readError)).toBe('CONTROL_PROTOCOL_ERROR')
    expect(status.reading.frame).toBe(original)
    owner = f.client
    const retry = buttons().find(button => button.textContent === '重试原读取')
    expect(retry).toBeDefined()
    await act(async () => retry!.click())
  }
  await wait(() => expect(status.reading.frame!.units.flatMap(unit => unit.records.map(originalId))).toContain('mobile-after-expiry'))
  expect(status.reading.frame!.scope).toEqual(original.scope)
  expect(status.reading.readError).toBeNull(); expect(status.reading.olderWindow).toBe(false); expect(status.reading.retryReading).toBeNull()
  expect(fresh()).toHaveLength(route === 'afterActivation' ? 2 : 1)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})
