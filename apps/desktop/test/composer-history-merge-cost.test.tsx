// @vitest-environment happy-dom
import { act } from 'react'
import { useAgentInputHistory, type InputHistoryRead } from '@agentmux/client-ui/use-agent-input-history'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentSessionHistoryReadPage, AgentSessionUserMessage, AgentTimelineItem, AgentTimelineSnapshot } from '@agentmux/core'
import { AgentMuxClient } from '../../../packages/core/src/client'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { deferred } from './helpers/deferred'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { promptCarrierWaiting } from './helpers/prompt-carrier-receipt'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useAppStore, type AgentSteerQueueEntry } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { WorkbenchPresentationContext } from '../src/renderer/src/lib/workbench-presentation'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'
import * as inputProjection from '@agentmux/core/session-user-messages'
import { conversationRevision } from '@agentmux/core/conversation'
import * as conversationProbe from '@agentmux/core/conversation'
import { applyAgentTimelineMutation } from '@agentmux/core/timeline'
import type { AgentTimelineMutation } from '@agentmux/core'
import { appendFileSync } from 'node:fs'
import { useSessionTimelineObservation } from '../src/renderer/src/lib/use-session-timeline-observation'
import { compactCapturedTimeline } from '../src/renderer/src/lib/captured-timeline-presentation'
import * as capturedInput from '../src/renderer/src/lib/session-captured-inputs'
import { createMailboxMessagesSelector } from '../src/renderer/src/lib/session-mailbox-messages'


const dom = composerDOM()
const sid = 'history-cost-agent'
const tagged = 'Original history cost record '
const draft = 'Original unfinished draft'
const source = { providerId: 'claude', nativeSessionId: 'history-cost-native' }
const panel = () => dom.container.querySelector<HTMLElement>('.composer-mailbox')!
const editor = () => dom.container.querySelector<HTMLElement>('[role="textbox"]')! as HTMLElement & { editor: import('@tiptap/core').Editor }

function captured(index: number, sessionId = sid): AgentTimelineItem {
  return { id: `cost-input-${index}`, agentSessionId: sessionId, kind: 'user_message', source: 'user',
    authorHuman: true, status: 'complete', title: 'Prompt', content: `${tagged}${index}`, createdAt: index + 1, updatedAt: index + 1 }
}
function timeline(sessionId = sid): AgentTimelineSnapshot {
  return { agentSessionId: sessionId, revision: 1, items: [captured(_historyFixtureEpoch(0, 0, 0), sessionId), captured(_historyFixtureEpoch(0, 0, 1), sessionId)] }
}
function originalStream(items: AgentTimelineItem[]): AgentTimelineSnapshot {
  return { agentSessionId: sid, sourceHostId: 'local', revision: items.length, items,
    stream: { epoch: 'original-captured-inputs', sequence: items.length, revision: items.length, origin: 'beginning', gaps: [],
      positions: items.map((item, index) => ({ id: item.id, firstSequence: index + 1, sequence: index + 1, revision: conversationRevision(item) })) } }
}
async function commitInput(mutation: AgentTimelineMutation, postimage?: AgentTimelineItem) {
  const previous = useAppStore.getState().timelines[sid]!
  const id = mutation.type === 'update' ? mutation.itemId : mutation.item.id
  const sequence = previous.stream!.sequence + 1, revision = previous.revision + 1
  const position = { id, firstSequence: previous.stream!.positions.find(item => item.id === id)?.firstSequence ?? sequence,
    sequence, revision: conversationRevision(postimage ?? applyAgentTimelineMutation(previous.items, mutation).find(item => item.id === id)!) }
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: {
    type: 'agent-timeline', agentSessionId: sid, sourceHostId: 'local', revision, mutation, position,
    stream: { epoch: previous.stream!.epoch, sequence, revision, origin: 'beginning', gaps: [] },
    evidence: { source: 'user', observedAt: sequence, run: { runId: `run-${sid}` } }
  } }))
  await settle()
  expect(useAppStore.getState().timelines[sid]!.revision).toBe(revision)
}
function page(reference: { hostId: string; agentSessionId: string }, kind: 'captured' | 'native', messages: AgentSessionUserMessage[] = []): AgentSessionHistoryReadPage {
  return { ...reference, source: kind, kind: 'user-message', revision: 'a'.repeat(64),
    availability: messages.length ? 'available' : 'empty', order: 'newest-first', items: [], userMessages: messages,
    budgetBytes: 128 * 1024, scan: { examined: messages.length, complete: true }, nextCursor: null,
    ...(kind === 'native' ? { nativeSource: source } : {}) }
}
function queryMessage(id: string, content: string, sessionId = sid): AgentSessionUserMessage {
  return { id: `captured:${id}`, rawId: id, agentSessionId: sessionId, source: { kind: 'captured', submissionId: id },
    author: { kind: 'human' }, publicContent: 'unknown', content, contentParts: [{ kind: 'text', text: content }], deliveryStatus: 'complete' }
}
async function settle() {
  await act(async () => { for (let index = 0; index < 4; index++) await Promise.resolve() })
}
async function wait(check: () => void) {
  await vi.waitFor(async () => { await settle(); check() })
}
async function render(revision: number, visible = false, sessionId = sid, disabled = false) {
  await dom.render(<div data-parent-revision={revision}><AgentSessionComposer sessionId={sessionId} visible={visible} disabled={disabled} /></div>)
  await settle()
}
function OriginalReader() {
  useSessionTimelineObservation(sid, { hostId: 'local', agentSessionId: sid }, true)
  return null
}
async function renderReading(visible: boolean) {
  await dom.render(<><OriginalReader /><AgentSessionComposer sessionId={sid} visible={visible} /></>)
  await settle()
}
async function openInputs() {
  for (const type of ['beforetoggle', 'toggle']) {
    const event = new Event(type)
    Object.defineProperty(event, 'newState', { value: 'open' })
    await act(async () => panel().dispatchEvent(event))
  }
  expect(panel().dataset.state).toBe('open')
  await dom.click('[role="tab"][id$="-user-tab"]')
  await settle()
}
async function search(value: string) {
  const input = panel().querySelector<HTMLInputElement>('.input-history input')!
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setValue.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await act(async () => panel().querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await settle()
}

beforeEach(() => {
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  vi.spyOn(api.conversation, 'readAgentConversation')
  vi.spyOn(api.sessions, 'readHistory').mockImplementation(async (reference, input) => page(reference, input.source))
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
  useAppStore.setState({ sessions: [composerSession(sid, 'claude'), composerSession('history-neighbor', 'claude')],
    timelines: { [sid]: timeline() }, agentComposerHistory: {}, agentComposerHistoryNavigation: {},
    agentComposerDrafts: { [sid]: draft, 'history-neighbor': 'Neighbor unfinished draft' }, agentSteerQueues: {} })
})

const arrow = async (key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  await act(async () => { editor().dispatchEvent(event) })
  return event
}

it.each(['focus', 'space'] as const)('defers %s input readers through focus, typing and surface switches until real recall or search', async surface => {
  const read = vi.mocked(api.sessions.readHistory)
  useAppStore.setState({ timelines: {} })
  read.mockImplementation(async (ref, input) => page(ref, input.source,
    input.source === 'captured' ? [queryMessage('latest', tagged + '1')] : []))
  const views = vi.mocked(api.conversation.readAgentConversation)
  const input = (surface: 'focus' | 'space') => <WorkbenchPresentationContext.Provider value={{ active: true, retainedRegionId: null, surface }}>
    <AgentSessionComposer sessionId={sid} />
  </WorkbenchPresentationContext.Provider>
  for (const current of [surface, surface === 'space' ? 'focus' : 'space', surface] as const) {
    await dom.render(input(current))
    await act(async () => { editor().focus(); editor().editor.commands.insertContent('!') })
    await arrow('ArrowUp', { isComposing: true })
    await arrow('ArrowDown')
    await act(async () => { editor().blur() })
  }
  expect(dom.draft(sid)?.match(/!/g)).toHaveLength(3)
  expect(read.mock.calls.map(([, query]) => query.source)).toEqual([])
  expect(views).not.toHaveBeenCalled()
  const saved = dom.draft(sid)
  await act(async () => { editor().focus(); editor().editor.commands.setTextSelection(1) })
  await arrow('ArrowUp')
  await wait(() => expect(dom.editorText()).toBe(tagged + '1'))
  expect(read.mock.calls.map(([ref, query]) => [ref.hostId, ref.agentSessionId, query.source])).toEqual([
    ['local', sid, 'captured'], ['local', sid, 'native']
  ])
  expect(views).toHaveBeenCalled()
  await arrow('ArrowDown')
  expect(dom.draft(sid)).toBe(saved)
  await openInputs()
  await search('original')
  expect(read.mock.calls.filter(([, query]) => query.query === 'original').map(([, query]) => query.source)).toEqual(['captured', 'native'])
  expect(dom.draft(sid)).toBe(saved)
})

function deferredHistory() {
  let release!: () => void
  const pending = new Promise<void>(done => { release = done })
  const reads = vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    await pending
    return page(reference, input.source, input.source === 'captured' ? [{ ...queryMessage('older', 'Earlier input'), recordedAt: 0 }] : [])
  })
  useAppStore.setState({ timelines: {} })
  return { reads, finish: () => act(async () => { release(); await Promise.all(reads.mock.results.map(result => result.value)) }) }
}

it('leaves a soft-wrapped second line to the editor after reflow without a selection transaction', async () => {
  const { reads, finish } = deferredHistory()
  const value = 'One paragraph '.repeat(25)
  useAppStore.setState({ agentComposerDrafts: { [sid]: value } })
  await render(0, true)
  await act(async () => { editor().focus(); editor().editor.commands.setTextSelection(90) })
  // happy-dom has no layout. Feed the real ProseMirror boundary check its two line rectangles.
  let narrow = false
  const first = new DOMRect(0, 0, 300, 20), second = new DOMRect(0, 20, 240, 20)
  vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
    if (!narrow) return [first] as unknown as DOMRectList
    return (this.endOffset - this.startOffset > 1 ? [first, second] : [this.startOffset > 60 ? second : first]) as unknown as DOMRectList
  })
  const selection = editor().editor.state.selection
  expect((await arrow('ArrowUp')).defaultPrevented).toBe(true)
  expect(reads).toHaveBeenCalledTimes(2)
  narrow = true
  expect(editor().editor.state.selection).toBe(selection)
  expect((await arrow('ArrowUp')).defaultPrevented).toBe(false)
  await finish()
  expect(dom.draft(sid)).toBe(value)
  expect(reads).toHaveBeenCalledTimes(2)
  await act(async () => { editor().editor.commands.setTextSelection(10) })
  expect((await arrow('ArrowUp')).defaultPrevented).toBe(true)
  expect(dom.editorText()).toBe('Earlier input')
})

it('recalls current captured entries immediately and queries only beyond their original boundary', async () => {
  const { reads, finish } = deferredHistory()
  useAppStore.setState({ timelines: { [sid]: timeline() } })
  await render(0, true)
  await act(async () => { editor().focus() })
  expect((await arrow('ArrowUp')).defaultPrevented).toBe(true)
  expect(dom.editorText()).toBe(tagged + '1')
  await arrow('ArrowUp')
  expect(dom.editorText()).toBe(tagged + '0')
  expect(reads).not.toHaveBeenCalled()
  await arrow('ArrowUp')
  expect(reads).toHaveBeenCalledTimes(2)
  await finish()
  expect(dom.editorText()).toBe('Earlier input')
  for (const expected of [tagged + '0', tagged + '1', draft]) {
    await arrow('ArrowDown')
    expect(dom.editorText()).toBe(expected)
  }
})

it.each(['closed', 'search'] as const)('continues keyboard recall across original pages with the mailbox %s', async mode => {
  const history = Array.from({ length: 33 }, (_, index) => ({
    ...queryMessage(`item-${index}`, `Original item ${index}`), recordedAt: 100 - index
  }))
  const reads = vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    if (input.source !== 'captured') return page(reference, input.source)
    if (input.query) return page(reference, input.source, [queryMessage('match', 'Mercury match')])
    if (input.cursor === 'last') return page(reference, input.source, history.slice(32))
    const messages = input.cursor === 'middle' ? history.slice(30, 32) : history.slice(0, 30)
    return { ...page(reference, input.source, messages), scan: { examined: messages.length, complete: false },
      nextCursor: input.cursor ? 'last' : 'middle' }
  })
  useAppStore.setState({ timelines: {} })
  await render(0, true)
  if (mode === 'search') {
    await openInputs()
    await search('Mercury')
    reads.mockClear()
  }
  await act(async () => { editor().focus() })
  for (const [index, record] of history.entries()) {
    await arrow('ArrowUp')
    await settle()
    expect(dom.editorText()).toBe(record.content)
    expect(reads).toHaveBeenCalledTimes(index < 30 ? 2 : index < 32 ? 3 : 4)
  }
  await arrow('ArrowUp')
  expect(dom.editorText()).toBe(history.at(-1)!.content)
  expect(reads.mock.calls.map(([, input]) => [input.source, input.query, input.cursor])).toEqual([
    ['captured', '', undefined], ['native', '', undefined], ['captured', '', 'middle'], ['captured', '', 'last']
  ])
  for (const text of [...history.slice(0, -1).reverse().map(record => record.content), draft]) {
    await arrow('ArrowDown')
    expect(dom.editorText()).toBe(text)
  }
  expect(dom.draft(sid)).toBe(draft)
  if (mode === 'search') {
    expect(panel().textContent).toContain('Mercury match')
    expect(panel().textContent).not.toContain('Original item')
  }
})

type HistorySource = 'captured' | 'native'
function recallPage(reference: { hostId: string; agentSessionId: string }, kind: HistorySource, positions: number[], cursor?: string) {
  const messages = positions.map((position): AgentSessionUserMessage => {
    const rawId = `original-${position}`, content = `Input ${position}`
    const recordedAt = _historyFixtureEpoch(0, position)
    return kind === 'captured' ? { ...queryMessage(rawId, content), recordedAt }
      : { id: `native:${rawId}`, rawId, agentSessionId: sid, author: { kind: 'unknown' }, recordedAt,
        content, contentParts: [{ kind: 'text', text: content }], source: { kind, ...source, recordId: rawId } }
  })
  const result = page(reference, kind, messages)
  return cursor ? { ...result, scan: { examined: 200, complete: false }, nextCursor: cursor } : result
}

async function prepareRecall(searching: boolean) {
  useAppStore.setState({ timelines: {} })
  await render(0, true)
  if (searching) {
    await openInputs()
    await search('Mercury')
    vi.mocked(api.sessions.readHistory).mockClear()
  }
  await act(async () => { editor().focus() })
}

it.each((['captured', 'native'] as const).flatMap(delayed => [false, true].map(hasItem => ({ delayed, hasItem }))))(
  'reopens the cancelled $delayed head while the other source has a cursor, cached item=$hasItem', async ({ delayed, hasItem }) => {
  const pending = deferred<void>()
  const searching = delayed === 'native'
  let armed = false, attempts = 0
  const reads = vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    if (!armed) return page(reference, input.source, input.query && input.source === 'captured' ? [queryMessage('match', 'Mercury match')] : [])
    if (input.source !== delayed) return recallPage(reference, input.source, Boolean(input.cursor) !== hasItem ? [1] : [], input.cursor ? undefined : 'earlier')
    if (++attempts === 1) {
      await pending.promise
      return recallPage(reference, input.source, [9])
    }
    return recallPage(reference, input.source, [2])
  })
  await prepareRecall(searching)
  armed = true
  await arrow('ArrowUp')
  const first = reads.mock.calls.find(([, input]) => input.source === delayed)!
  await arrow('ArrowDown')
  expect(first[2]?.signal?.aborted).toBe(true)
  await arrow('ArrowUp')
  await act(async () => pending.resolve())
  expect(dom.editorText()).toBe('Input 2')
  await arrow('ArrowUp')
  expect(dom.editorText()).toBe('Input 1')
  expect(reads.mock.calls.filter(([, input]) => !input.cursor).map(([, input]) => input.source)).toEqual(['captured', 'native', delayed])
  expect(reads.mock.calls.every(([, input]) => input.query === '')).toBe(true)
  await arrow('ArrowDown')
  await arrow('ArrowDown')
  expect(dom.editorText()).toBe(draft)
  if (searching) expect(panel().textContent).toContain('Mercury match')
})

it.each(['captured', 'native'] as const)('merges interleaved pages before crossing the %s boundary and restores the frozen draft', async leading => {
  const searching = leading === 'native'
  const reads = vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    if (input.query) return page(reference, input.source, input.source === 'captured' ? [queryMessage('match', 'Mercury match')] : [])
    if (input.source === leading) return input.cursor ? recallPage(reference, input.source, [3, 2])
      : recallPage(reference, input.source, [5, 4], 'middle')
    return input.cursor ? recallPage(reference, input.source, [0]) : recallPage(reference, input.source, [6, 1], 'last')
  })
  await prepareRecall(searching)
  for (const position of [6, 5, 4, 3, 2, 1, 0]) {
    await arrow('ArrowUp')
    expect(dom.editorText()).toBe(`Input ${position}`)
    expect(reads).toHaveBeenCalledTimes(position >= 4 ? 2 : position === 0 ? 4 : 3)
    expect(dom.draft(sid)).toBe(draft)
  }
  expect(reads.mock.calls.map(([, input]) => [input.query, input.cursor])).toEqual([
    ['', undefined], ['', undefined], ['', 'middle'], ['', 'last']
  ])
  for (const text of ['Input 1', 'Input 2', 'Input 3', 'Input 4', 'Input 5', 'Input 6', draft]) {
    await arrow('ArrowDown')
    expect(dom.editorText()).toBe(text)
  }
  if (searching) {
    expect(panel().textContent).toContain('Mercury match')
    expect(panel().textContent).not.toContain('Input 3')
  }
})

it.each(['captured', 'native'] as const)('renews only the expired %s cursor and skips the refreshed head already passed', async expired => {
  let heads = 0, armed = false
  const reads = vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    if (!armed) return page(reference, input.source, input.query && input.source === 'captured' ? [queryMessage('match', 'Mercury match')] : [])
    if (input.source !== expired) return page(reference, input.source)
    if (input.cursor === 'expired') throw Object.assign(new Error('Original read is no longer retained'), { code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
    if (input.cursor === 'fresh') return recallPage(reference, input.source, [1])
    return ++heads === 1 ? recallPage(reference, input.source, [2], 'expired') : recallPage(reference, input.source, [3, 2], 'fresh')
  })
  await prepareRecall(expired === 'native')
  armed = true
  await arrow('ArrowUp')
  expect(dom.editorText()).toBe('Input 2')
  await arrow('ArrowUp')
  expect(dom.editorText()).toBe('Input 1')
  expect(reads.mock.calls.map(([, input]) => [input.source, input.query, input.cursor])).toEqual([
    ['captured', '', undefined], ['native', '', undefined], [expired, '', 'expired'], [expired, '', undefined], [expired, '', 'fresh']
  ])
  await arrow('ArrowDown')
  expect(dom.editorText()).toBe('Input 2')
  await arrow('ArrowDown')
  expect(dom.editorText()).toBe(draft)
  if (expired === 'native') expect(panel().textContent).toContain('Mercury match')
})

it('recovers keyboard recall when a new Core reader lacks the original query window', async () => {
  const fixture = await nativeHistoryFixture('claude', jsonl(['Older', 'Latest'].map(content => ({
    type: 'user', uuid: content, sessionId: 'native-main', message: { role: 'user', content }
  }))), { agentSessionId: sid })
  const replacement = fixture.createClient(() => new AgentMuxClient({ store: fixture.store }))
  onTestFinished(async () => {
    try { await replacement.dispose() }
    finally { await fixture.close() }
  })
  let reader = fixture.client
  const reads = vi.mocked(api.sessions.readHistory).mockImplementation((ref, input, options) =>
    reader.readAgentSessionHistory({ ...ref, ...input, limit: 1 }, options))
  let settled = 0
  async function recall(expected: string) {
    await arrow('ArrowUp')
    while (settled < reads.mock.results.length) {
      const batch = reads.mock.results.slice(settled)
      settled += batch.length
      await act(async () => { await Promise.allSettled(batch.map(result => result.value)) })
    }
    expect(dom.editorText()).toBe(expected)
  }
  await prepareRecall(false)
  await recall('Latest')
  reader = replacement
  await recall('Older')
  const native = reads.mock.calls.flatMap(([, input], i) => input.source === 'native' ? [reads.mock.results[i]!.value] : [])
  expect(native).toHaveLength(4)
  await expect(native[1]).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
  expect((await native[2]).nextCursor).not.toBe((await native[0]).nextCursor)
  expect(reads).toHaveBeenCalledTimes(5)
  await arrow('ArrowDown')
  expect(dom.editorText()).toBe('Latest')
  await arrow('ArrowDown')
  expect(dom.editorText()).toBe(draft)
  expect(fixture.controls.every(call => !call.mock.calls.length)).toBe(true)
})

it.each(['closed', 'search'] as const)('keeps a replacement native source out of the original browse after its cursor expires with mailbox %s', async mode => {
  let heads = 0, armed = false
  const reads = vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    if (!armed || input.source === 'captured') return page(reference, input.source)
    if (input.cursor) throw Object.assign(new Error('Original read expired'), { code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
    if (++heads === 1) return recallPage(reference, input.source, [2], 'expired')
    const nativeSource = { ...source, nativeSessionId: 'replacement' }
    const replacement = recallPage(reference, input.source, [1])
    return { ...replacement, nativeSource, userMessages: replacement.userMessages!.map(message => ({
      ...message, id: 'native:replacement', source: { kind: 'native' as const, ...nativeSource, recordId: message.rawId }
    })) }
  })
  await prepareRecall(mode === 'search')
  armed = true
  await arrow('ArrowUp')
  await arrow('ArrowUp')
  expect(reads).toHaveBeenCalledTimes(4)
  expect(dom.editorText()).toBe('Input 2')
  await arrow('ArrowUp')
  expect(heads).toBe(3)
  expect(reads).toHaveBeenCalledTimes(5)
  expect(dom.editorText()).toBe('Input 2')
  await arrow('ArrowDown')
  expect(dom.editorText()).toBe(draft)
})

it('reaches the first original input past empty scans on one key and stops on that page', async () => {
  const reads = vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    if (input.source !== 'native') return page(reference, input.source)
    const offset = Number(input.cursor ?? 0)
    return recallPage(reference, input.source, offset === 6 ? [1] : [], String(offset + 1))
  })
  await prepareRecall(false)
  const cursors = () => reads.mock.calls.filter(([, input]) => input.source === 'native').map(([, input]) => input.cursor)
  await arrow('ArrowUp')
  expect(cursors()).toEqual([undefined, '1', '2', '3', '4', '5', '6'])
  expect(dom.editorText()).toBe('Input 1')
  await arrow('ArrowDown')
  expect(dom.editorText()).toBe(draft)
})

it('yields on a repeated cursor and lets the next key resume with the original source', async () => {
  let attempts = 0
  vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    if (input.source === 'native') return page(reference, input.source)
    if (input.cursor && ++attempts === 2) return recallPage(reference, input.source, [1])
    return recallPage(reference, input.source, [], 'same')
  })
  await prepareRecall(false)
  await arrow('ArrowUp')
  expect(attempts).toBe(1)
  expect(dom.editorText()).toBe(draft)
  await arrow('ArrowUp')
  expect(dom.editorText()).toBe('Input 1')
  await arrow('ArrowDown')
  expect(dom.editorText()).toBe(draft)
})

it('retries a missing middle page before consuming the other source’s older tail', async () => {
  let attempts = 0
  vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    if (input.source === 'captured') return recallPage(reference, input.source, [4, 1])
    if (!input.cursor) return recallPage(reference, input.source, [3], 'middle')
    if (++attempts === 1) throw Object.assign(new Error('Read interrupted'), { code: 'CONTROL_UNAVAILABLE' })
    return recallPage(reference, input.source, [2])
  })
  await prepareRecall(false)
  for (const position of [4, 3, 3, 2, 1]) {
    await arrow('ArrowUp')
    expect(dom.editorText()).toBe('Input ' + position)
  }
  expect(attempts).toBe(2)
  expect(dom.draft(sid)).toBe(draft)
})

it.each([
  { source: 'native', failures: 1, searching: false },
  { source: 'captured', failures: 2, searching: true }
])('keeps the $source cut when its expired cursor and renewed head both fail', async ({ source, failures, searching }) => {
  let armed = false, heads = 0
  const reads = vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    if (!armed) return page(reference, input.source, input.query && input.source === 'captured' ? [queryMessage('match', 'Mercury match')] : [])
    if (input.source !== source) return recallPage(reference, input.source, [4, 1])
    if (input.cursor) throw Object.assign(new Error('Read expired'), { code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
    if (++heads === 1) return recallPage(reference, input.source, [3], 'expired')
    if (heads <= failures + 1) throw Object.assign(new Error('Read interrupted'), { code: 'CONTROL_UNAVAILABLE' })
    return recallPage(reference, input.source, [3, 2])
  })
  await prepareRecall(searching)
  armed = true
  for (const position of [4, 3, ...Array(failures).fill(3), 2, 1]) {
    await arrow('ArrowUp')
    expect(dom.editorText()).toBe('Input ' + position)
    expect(dom.draft(sid)).toBe(draft)
  }
  expect(reads.mock.calls.map(([, input]) => [input.source, input.cursor])).toEqual([
    ['captured', undefined], ['native', undefined], [source, 'expired'], ...Array(failures + 1).fill([source, undefined])
  ])
  for (const text of ['Input 2', 'Input 3', 'Input 4', draft]) {
    await arrow('ArrowDown')
    expect(dom.editorText()).toBe(text)
  }
  if (searching) expect(panel().textContent).toContain('Mercury match')
})

it('retries a temporary continuation failure on the exact cursor without restarting the original read', async () => {
  let attempts = 0
  const reads = vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    if (input.source === 'captured') return page(reference, input.source)
    if (!input.cursor) return recallPage(reference, input.source, [2], 'earlier')
    if (++attempts === 1) throw Object.assign(new Error('Original read is no longer retained'), { code: 'CONTROL_UNAVAILABLE' })
    return recallPage(reference, input.source, [1])
  })
  await prepareRecall(false)
  await arrow('ArrowUp')
  await arrow('ArrowUp')
  expect(dom.editorText()).toBe('Input 2')
  expect(attempts).toBe(1)
  await arrow('ArrowUp')
  expect(dom.editorText()).toBe('Input 1')
  expect(reads.mock.calls.map(([, input]) => input.cursor)).toEqual([undefined, undefined, 'earlier', 'earlier'])
  expect(dom.draft(sid)).toBe(draft)
})

it('cancels a renewing head on an edit without admitting its late page or restarting the other source', async () => {
  const release = deferred<void>()
  let heads = 0
  const reads = vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    if (input.source === 'native') return page(reference, input.source)
    if (input.cursor) throw Object.assign(new Error('Original read expired'), { code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
    if (++heads === 1) return recallPage(reference, input.source, [2], 'expired')
    await release.promise
    return recallPage(reference, input.source, [2, 1])
  })
  await prepareRecall(false)
  await arrow('ArrowUp')
  await arrow('ArrowUp')
  expect(reads.mock.calls.map(([, input]) => [input.source, input.cursor])).toEqual([
    ['captured', undefined], ['native', undefined], ['captured', 'expired'], ['captured', undefined]
  ])
  await act(async () => { editor().editor.commands.insertContent('!') })
  const authored = dom.draft(sid)
  expect(authored).toContain('!')
  expect(reads.mock.calls.at(-1)![2]?.signal?.aborted).toBe(true)
  await act(async () => release.resolve())
  expect(dom.editorText()).toBe(authored)
  expect(dom.draft(sid)).toBe(authored)
})

it.each(['accept', 'edit', 'blur', 'down'] as const)('continues keyboard recall past empty scans and handles %s during the older read', async action => {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const reads = vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => {
    if (input.source !== 'captured') return page(reference, input.source)
    if (input.cursor === 'earlier') {
      await pending
      return page(reference, input.source, [queryMessage('earlier', 'Earlier input')])
    }
    return { ...page(reference, input.source), scan: { examined: 200, complete: false },
      nextCursor: input.cursor ? 'earlier' : 'empty' }
  })
  useAppStore.setState({ timelines: {} })
  await render(0, true)
  await act(async () => { editor().focus() })
  await arrow('ArrowUp')
  await arrow('ArrowUp', { repeat: true })
  expect(reads.mock.calls.map(([, input]) => input.cursor)).toEqual([undefined, undefined, 'empty', 'earlier'])
  expect(dom.editorText()).toBe(draft)
  if (action === 'edit') await act(async () => { editor().editor.commands.insertContent('!') })
  if (action === 'blur') await act(async () => { editor().blur() })
  if (action === 'down') await arrow('ArrowDown')
  const saved = dom.draft(sid)
  expect(reads.mock.calls.at(-1)![2]?.signal?.aborted).toBe(action !== 'accept')
  await act(async () => release())
  await settle()
  expect(dom.editorText()).toBe(action === 'accept' ? 'Earlier input' : saved)
  expect(dom.draft(sid)).toBe(saved)
})

it('recalls unfiltered original inputs after a closed search with no matches', async () => {
  useAppStore.setState({ timelines: {} })
  const reads = vi.mocked(api.sessions.readHistory).mockImplementation(async (ref, input) => page(ref, input.source,
    input.source === 'captured' && !input.query ? [queryMessage('latest', 'Latest input')] : []))
  await render(0, true)
  await openInputs()
  await search('nomatch')
  const event = new Event('toggle')
  Object.defineProperty(event, 'newState', { value: 'closed' })
  reads.mockClear()
  await act(async () => { panel().dispatchEvent(event); editor().focus() })
  expect(reads).not.toHaveBeenCalled()
  await arrow('ArrowUp')
  expect(reads.mock.calls.map(([, input]) => input.query)).toEqual(['', ''])
  expect(dom.editorText()).toBe('Latest input')
})

it.each(['open', 'closed'])('keeps a matching %s search independent of an unfiltered recall and its return to the draft', async mode => {
  useAppStore.setState({ timelines: {} })
  let latest = 'Initial input'
  const reads = vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => page(reference, input.source,
    input.source === 'captured' ? [input.query ? queryMessage('matched', 'Mercury match') : queryMessage('latest', latest)] : []))
  await render(0, true)
  await openInputs()
  await search('Mercury')
  expect(panel().textContent).toContain('Mercury match')
  const heads = vi.mocked(api.conversation.readAgentConversation)
  heads.mockClear()
  reads.mockClear()
  if (mode === 'closed') {
    const close = new Event('toggle')
    Object.defineProperty(close, 'newState', { value: 'closed' })
    await act(async () => panel().dispatchEvent(close))
    await settle()
    expect(reads).not.toHaveBeenCalled()
    expect(heads).not.toHaveBeenCalled()
  }
  latest = 'New unfiltered input'
  await act(async () => { editor().focus(); editor().editor.commands.setTextSelection(1) })
  await arrow('ArrowUp')
  await wait(() => expect(dom.editorText()).toBe(latest))
  expect(reads.mock.calls.map(([, request]) => [request.source, request.query])).toEqual([['captured', ''], ['native', '']])
  if (mode === 'open') expect(heads).not.toHaveBeenCalled()
  expect(dom.draft(sid)).toBe(draft)
  await arrow('ArrowDown')
  expect(dom.editorText()).toBe(draft)
  if (mode === 'closed') await openInputs()
  expect(panel().querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe('Mercury')
  expect(panel().textContent).toContain('Mercury match')
  expect(panel().textContent).not.toContain(latest)
})

it('drops a closed mailbox query and its results when the original Host changes', async () => {
  useAppStore.setState({ timelines: {} })
  const reads = vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => page(reference, input.source,
    reference.hostId === 'local' && input.query && input.source === 'captured' ? [queryMessage('old', 'Mercury match')] : []))
  await render(0, true)
  await openInputs()
  await search('Mercury')
  expect(panel().textContent).toContain('Mercury match')
  const close = new Event('toggle')
  Object.defineProperty(close, 'newState', { value: 'closed' })
  await act(async () => panel().dispatchEvent(close))
  reads.mockClear()
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === sid && session.kind === 'agent'
    ? { ...session, hostId: 'other-host', control: { ...session.control, hostId: 'other-host' } } : session) })))
  await settle()
  expect(reads).not.toHaveBeenCalled()
  await openInputs()
  expect(panel().querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe('')
  expect(panel().textContent).not.toContain('Mercury match')
  expect(reads.mock.calls.map(([reference, request]) => [reference.hostId, request.query])).toEqual([['other-host', ''], ['other-host', '']])
  expect(dom.draft(sid)).toBe(draft)
})

it('cancels both unfiltered sources on Down without discarding a filtered page or accepting late results', async () => {
  useAppStore.setState({ timelines: {} })
  vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => page(reference, input.source,
    input.query && input.source === 'captured' ? [queryMessage('matched', 'Mercury match')] : []))
  await render(0, true)
  await openInputs()
  await search('Mercury')
  let release!: () => void
  const reading = new Promise<void>(resolve => { release = resolve })
  const signals: AbortSignal[] = []
  vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input, options) => {
    if (options?.signal) signals.push(options.signal)
    await reading
    return page(reference, input.source, input.source === 'captured' ? [queryMessage('late', 'Late reply')] : [])
  })
  await act(async () => editor().focus())
  await arrow('ArrowUp')
  await arrow('ArrowUp', { repeat: true })
  expect(signals).toHaveLength(2)
  expect(signals.every(signal => !signal.aborted)).toBe(true)
  await arrow('ArrowDown')
  expect(signals.every(signal => signal.aborted)).toBe(true)
  await act(async () => release())
  await settle()
  expect(panel().textContent).toContain('Mercury match')
  expect(panel().textContent).not.toContain('Late reply')
  expect(dom.editorText()).toBe(draft)
  expect(dom.draft(sid)).toBe(draft)
})

it('retries an empty first read, coalesces pending arrows and reads the current result once', async () => {
  useAppStore.setState({ timelines: {} })
  await render(0, true)
  await act(async () => { editor().focus() })
  await arrow('ArrowUp')
  expect(dom.draft(sid)).toBe(draft)
  expect(api.sessions.readHistory).toHaveBeenCalledTimes(2)
  const { reads, finish } = deferredHistory()
  expect((await arrow('ArrowUp')).defaultPrevented).toBe(false)
  await arrow('ArrowUp')
  expect(reads).toHaveBeenCalledTimes(4)
  expect(dom.draft(sid)).toBe(draft)
  await finish()
  expect(dom.editorText()).toBe('Earlier input')
  await arrow('ArrowDown')
  expect(dom.draft(sid)).toBe(draft)
})

it.each(['repeat', 'reentry', 'retry', 'open reader'])('keeps the empty source boundary within the current browse: %s', async scenario => {
  useAppStore.setState({ timelines: {} })
  useAppStore.getState().recordAgentComposerHistory(sid, 'Local saved')
  const read = vi.mocked(api.sessions.readHistory)
  if (scenario === 'retry') read.mockRejectedValueOnce(new Error('Original input source unavailable'))
  await render(0, true)
  if (scenario === 'open reader') await openInputs()
  await act(async () => { editor().focus() })
  await arrow('ArrowUp')
  expect(dom.editorText()).toBe('Local saved')
  await arrow('ArrowUp')
  expect(read).toHaveBeenCalledTimes(2)
  if (scenario === 'repeat' || scenario === 'open reader') {
    for (let i = 0; i < 3; i++) await arrow('ArrowUp', { repeat: true })
    expect(read).toHaveBeenCalledTimes(2)
  } else {
    if (scenario === 'reentry') {
      await arrow('ArrowDown')
      expect(dom.draft(sid)).toBe(draft)
      await arrow('ArrowUp')
    }
    read.mockImplementation(async (ref, input) => page(ref, input.source,
      input.source === 'captured' ? [queryMessage('added', 'Newly available input')] : []))
    await arrow('ArrowUp')
    expect(read).toHaveBeenCalledTimes(4)
    expect(dom.editorText()).toBe('Newly available input')
    await arrow('ArrowDown')
  }
  expect(dom.editorText()).toBe('Local saved')
  await arrow('ArrowDown')
  expect(dom.draft(sid)).toBe(draft)
})

it('recalls local entries immediately, extends once past the oldest, and restores the typed draft and its undo', async () => {
  const { reads, finish } = deferredHistory()
  useAppStore.getState().recordAgentComposerHistory(sid, 'Local oldest')
  useAppStore.getState().recordAgentComposerHistory(sid, 'Local newest')
  await render(0, true)
  await act(async () => { editor().focus(); editor().editor.commands.insertContent('!') })
  const typed = dom.draft(sid)
  await arrow('ArrowUp')
  expect(dom.editorText()).toBe('Local newest')
  await arrow('ArrowUp')
  expect(dom.editorText()).toBe('Local oldest')
  await arrow('ArrowUp')
  expect(reads).toHaveBeenCalledTimes(2)
  expect(dom.editorText()).toBe('Local oldest')
  await finish()
  expect(dom.editorText()).toBe('Earlier input')
  for (const text of ['Local oldest', 'Local newest', typed]) {
    await arrow('ArrowDown')
    expect(dom.editorText()).toBe(text)
  }
  await act(async () => { expect(editor().editor.commands.undo()).toBe(true) })
  expect(dom.draft(sid)).toBe(draft)
  expect(reads).toHaveBeenCalledTimes(2)
})

it.each(['edit', 'selection', 'caret', 'external restore', 'composition', 'down', 'blur', 'hidden', 'read-only', 'host', 'session'] as const)(
  'keeps late arrow results out of both drafts after %s', async boundary => {
    const { reads, finish } = deferredHistory()
    await render(0, true)
    await act(async () => { editor().focus() })
    const up = await arrow('ArrowUp')
    expect(reads).toHaveBeenCalledTimes(2)
    if (boundary === 'selection') await act(async () => { editor().editor.commands.setTextSelection({ from: 3, to: 9 }) })
    if (boundary === 'caret') await act(async () => { editor().editor.commands.setTextSelection(4) })
    if (boundary === 'external restore') await act(async () => {
      useAppStore.getState().setAgentComposerDraft(sid, 'temporary')
      useAppStore.getState().setAgentComposerDraft(sid, draft)
    })
    if (boundary === 'edit') await act(async () => { editor().editor.commands.insertContent('!') })
    if (boundary === 'composition') await act(async () => { editor().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
    if (boundary === 'down') await arrow('ArrowDown')
    if (boundary === 'blur') await act(async () => { editor().blur() })
    if (boundary === 'hidden') await render(1, false)
    if (boundary === 'read-only') await dom.render(<AgentSessionComposer sessionId={sid} readOnly />)
    if (boundary === 'host') await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session =>
      session.id === sid && session.kind === 'agent' ? { ...session, hostId: 'different-host', control: { ...session.control, hostId: 'different-host' } } : session) })))
    if (boundary === 'session') await render(1, true, 'history-neighbor')
    const aborted = reads.mock.calls.map(([, , options]) => options?.signal?.aborted)
    const saved = dom.draft(sid)
    await finish()
    if (boundary === 'selection') expect(editor().editor.state.selection).toMatchObject({ from: 3, to: 9 })
    if (boundary === 'caret') expect(editor().editor.state.selection).toMatchObject({ from: 4, to: 4 })
    expect(dom.draft(sid)).toBe(saved)
    expect(dom.draft('history-neighbor')).toBe('Neighbor unfinished draft')
    expect(useAppStore.getState().agentComposerHistoryNavigation).toEqual({})
    expect(aborted).toEqual([true, true])
    expect(up.defaultPrevented).toBe(true)
  })

it('defers original history merging through hidden parent, draft, status and captured input updates', async () => {
  const originalSort = Array.prototype.sort
  let historySorts = 0
  vi.spyOn(Array.prototype, 'sort').mockImplementation(function (this: unknown[], compare) {
    // Count real user-message arrays only. Mailbox display rows and unrelated library sorts are excluded.
    if (this.some(item => item && typeof item === 'object' && 'agentSessionId' in item && item.agentSessionId === sid &&
      'source' in item && typeof item.source === 'object' && item.source !== null && 'kind' in item.source && item.source.kind === 'captured' &&
      'content' in item && typeof item.content === 'string' && item.content.startsWith(tagged))) historySorts++
    return originalSort.call(this, compare)
  })
  await render(0)
  expect(historySorts, 'The hidden Composer does not merge original history').toBe(0)
  const initial = historySorts
  await render(1)
  expect(historySorts, 'Unchanged parent render must reuse the original merged history').toBe(initial)
  await act(async () => useAppStore.getState().setAgentComposerDraft(sid, 'Later unfinished draft'))
  await settle()
  expect(historySorts, 'Draft editing does not change original history facts').toBe(initial)
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === sid
    ? { ...session, updatedAt: session.updatedAt + 1, status: { ...session.status, detail: 'Current original status detail' } } : session) })))
  await settle()
  expect(historySorts, 'Status-only renders do not change original input history').toBe(initial)
  expect(api.sessions.readHistory).not.toHaveBeenCalled()
  expect(api.conversation.readAgentConversation).not.toHaveBeenCalled()
  expect(dom.draft(sid)).toBe('Later unfinished draft')

  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, [sid]: {
    ...state.timelines[sid]!, revision: 2, items: [...state.timelines[sid]!.items, captured(_historyFixtureEpoch(0, 0, 2))]
  } } })))
  await settle()
  expect(historySorts, 'A captured input does not start hidden history work').toBe(0)
  await render(2)
  expect(historySorts).toBe(0)
  await render(3, true)
  await openInputs()
  expect(historySorts, 'The nonempty original history is merged when the reader is shown').toBeGreaterThan(0)
  expect(panel().textContent).toContain(`${tagged}2`)
  const controls = ['send', 'enqueueAgentSteer', 'interrupt', 'respondInteraction'].map(name => vi.spyOn(useAppStore.getState(), name as 'send'))
  await act(async () => { editor().focus(); editor().editor.commands.setTextSelection(1) })
  await settle()
  await act(async () => editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })))
  expect(dom.editorText()).toBe(`${tagged}2`)
  await act(async () => editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  expect(dom.draft(sid)).toBe('Later unfinished draft')
  for (const control of controls) expect(control).not.toHaveBeenCalled()
})

it('keeps captured records readable without a current control and never grants the disabled Composer input', async () => {
  useAppStore.setState({ sessions: [] })
  await render(0, true, sid, true)
  await openInputs()
  expect(panel().textContent).toContain(`${tagged}0`)
  expect(panel().textContent).toContain(`${tagged}1`)
  expect(api.sessions.readHistory).not.toHaveBeenCalled()
  expect(editor().getAttribute('contenteditable')).toBe('false')
  expect(dom.draft(sid)).toBe(draft)
})

it('preserves the selected captured record, Range and scroll when its Composer leaves and returns', async () => {
  useAppStore.setState({ timelines: { [sid]: originalStream([captured(0), captured(1)]) } })
  await renderReading(true)
  const mailbox = panel(), originalEditor = editor()
  let nativeOpen = false
  const matches = mailbox.matches.bind(mailbox)
  vi.spyOn(mailbox, 'matches').mockImplementation(selector => selector === ':popover-open' ? nativeOpen : matches(selector))
  Object.defineProperties(mailbox, {
    showPopover: { configurable: true, value: vi.fn(() => { nativeOpen = true }) },
    hidePopover: { configurable: true, value: vi.fn(() => { nativeOpen = false }) }
  })
  nativeOpen = true
  await openInputs()
  await dom.click('[data-record-key="timeline:cost-input-0"]')
  const detail = mailbox.querySelector<HTMLElement>('.log-turn__body')!
  const viewport = mailbox.querySelector<HTMLElement>('.composer-mailbox__content')!
  expect(detail.textContent).toContain(`${tagged}0`)
  const range = document.createRange()
  range.selectNodeContents(detail)
  const selection = document.getSelection()!
  selection.removeAllRanges(); selection.addRange(range)
  viewport.scrollTop = 31
  const outside = document.createElement('button')
  document.body.append(outside); outside.focus()
  try {
    await renderReading(false)
    expect(nativeOpen).toBe(false)
    await commitInput({ type: 'append', agentSessionId: sid, item: captured(2) })
    expect(mailbox.querySelector('.log-turn__body')).toBe(detail)
    expect(selection.getRangeAt(0)).toBe(range)
    expect(viewport.scrollTop).toBe(31)
    await renderReading(true)
    expect(nativeOpen).toBe(true)
    expect(panel()).toBe(mailbox)
    expect(mailbox.querySelector('.log-turn__body')).toBe(detail)
    expect(selection.getRangeAt(0)).toBe(range)
    expect(range.startContainer).toBe(detail)
    expect(viewport.scrollTop).toBe(31)
    expect(document.activeElement).toBe(outside)
    expect(editor()).toBe(originalEditor)
    expect(dom.draft(sid)).toBe(draft)
    await dom.click('[aria-label="Back to Inputs"]')
    expect(mailbox.textContent).toContain(`${tagged}2`)
  } finally {
    selection.removeAllRanges()
    outside.remove()
  }
})

it('reuses the original queue projection across hidden output and refreshes original pending cards when their facts change', async () => {
  const session = composerSession(sid, 'claude')
  const archivedCount = 1400, activeCount = 8
  const activeIds = Array.from({ length: activeCount }, (_, index) => `pending-${index}`)
  const editableId = activeIds[0]!, controlledId = activeIds.at(-1)!
  const queue: AgentSteerQueueEntry[] = [
    ...Array.from({ length: archivedCount }, (_, index): AgentSteerQueueEntry => ({
      operationId: `archived-${index}`, text: 'Original archived record', status: 'failed', archived: true, promptCondition: null
    })),
    ...activeIds.map((operationId): AgentSteerQueueEntry => ({ operationId, text: `Original ${operationId}`,
      status: 'queued', runId: session.control.run.runId, awaitingExplicitSend: true, promptCondition: null,
      ...(operationId === controlledId ? { directInputBinding: { expectedRun: session.control.run,
        admissionIntent: { kind: 'manual-actor' } }, directInputControl: session.control } : {})
    }))
  ]
  const originalMap = vi.spyOn(queue, 'map')
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  useAppStore.setState({ sessions: [session], timelines: { [sid]: originalStream([captured(0)]) }, agentSteerQueues: { [sid]: queue } })
  await render(0, true)
  const card = (operationId: string) => document.querySelector<HTMLElement>(`.composer-pending__card[data-operation-id="${operationId}"]`)
  const projectedIds = () => [...document.querySelectorAll<HTMLElement>('.composer-pending__card')].map(row => row.dataset.operationId)
  const label = (operationId: string) => card(operationId)?.querySelector('.composer-pending__state')?.getAttribute('aria-label')
  expect(projectedIds()).toEqual(activeIds)
  expect(label(editableId)).toBe('待手动发送')
  expect(originalMap).toHaveBeenCalled()
  const originalEditor = editor()
  await render(1, false)
  originalMap.mockClear()
  for (let index = 1; index <= 10; index++) {
    await commitInput({ type: 'append', agentSessionId: sid, item: { ...captured(index),
      id: `queue-audit-output-${index}`, kind: 'assistant_message', source: 'native-hook' } })
  }
  expect(useAppStore.getState().timelines[sid]?.items).toHaveLength(11)
  expect(useAppStore.getState().agentSteerQueues[sid]).toBe(queue)
  const sample = { queueEntries: queue.length, publications: 10,
    projections: originalMap.mock.calls.length, mappedEntries: queue.length * originalMap.mock.calls.length }
  if (process.env.AGENTMUX_CAPTURED_INPUT_SAMPLE) appendFileSync(process.env.AGENTMUX_CAPTURED_INPUT_SAMPLE, JSON.stringify(sample) + '\n')
  expect(sample.projections, JSON.stringify(sample)).toBe(0)
  await act(async () => useAppStore.getState().editQueuedAgentSteer(sid, editableId, `Original ${editableId}`, 'Edited original input'))
  const waiting = promptCarrierWaiting(sid, session.control.run.runId, controlledId)
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: session.control.hostId, event: {
    type: 'agent-input', receipt: waiting
  } }))
  expect(useAppStore.getState().agentSteerQueues[sid]?.find(entry => entry.operationId === controlledId)?.inputReceipt).toEqual(waiting)
  await render(2, true)
  expect(card(editableId)?.textContent).toContain('Edited original input')
  expect(label(controlledId)).toBe('已保存 · 等待确认，投递详情')
  await act(async () => useAppStore.setState({ agentSteerInFlight: { [sid]: editableId }, agentSteerInFlightPhase: { [sid]: 'submitting' } }))
  expect(label(editableId)).toBe('发送中')
  await act(async () => useAppStore.setState({ agentSteerInFlight: {}, agentSteerInFlightPhase: {} }))
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: session.control.hostId, event: {
    type: 'process-state', agentSessionId: sid, run: session.control.run, state: 'exited', pid: null,
    evidence: { source: 'run-process', observedAt: 100 }
  } }))
  expect(label(editableId)).toBe('原 Run 不可投递，投递详情')
  expect(label(controlledId)).toBe('已保存 · 等待确认，投递详情')
  expect(projectedIds()).toEqual(activeIds)
  expect(editor()).toBe(originalEditor)
  expect(dom.draft(sid)).toBe(draft)
  expect(useAppStore.getState().sessions[0]?.control).toBe(session.control)
  expect(submit).not.toHaveBeenCalled()
})

it('keeps query snapshots separate from the original live seed and reads current captured facts again after clearing the query', async () => {
  vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => page(reference, input.source,
    input.query && input.source === 'captured' ? [queryMessage('query-only', 'Exact searched record')] : []))
  await render(0, true)
  await openInputs()
  expect(panel().textContent).toContain(`${tagged}1`)
  await search('Exact searched')
  await wait(() => expect(panel().textContent).toContain('Exact searched record'))
  expect(panel().textContent).not.toContain(`${tagged}0`)
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, [sid]: {
    ...state.timelines[sid]!, revision: 2, items: [...state.timelines[sid]!.items, captured(_historyFixtureEpoch(0, 0, 2))]
  } } })))
  await settle()
  expect(panel().textContent).not.toContain(`${tagged}2`)
  await search('')
  await wait(() => expect(panel().textContent).toContain(`${tagged}2`))
  expect(dom.draft(sid)).toBe(draft)
})

it('rejects a late query from an old Host reader and an old Session without changing either draft', async () => {
  const pending: Array<{ hostId: string; sessionId: string; resolve(page: AgentSessionHistoryReadPage): void }> = []
  vi.mocked(api.sessions.readHistory).mockImplementation((reference, input) => {
    if (input.query === 'waiting') return new Promise(resolve => pending.push({ hostId: reference.hostId, sessionId: reference.agentSessionId, resolve }))
    return Promise.resolve(page(reference, input.source))
  })
  await render(0, true)
  await openInputs()
  await search('waiting')
  await wait(() => expect(pending).toHaveLength(2))
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === sid && session.kind === 'agent'
    ? { ...session, hostId: 'other-host', control: { ...session.control, hostId: 'other-host' } } : session) })))
  await settle()
  await act(async () => { for (const read of pending.splice(0)) read.resolve(page({ hostId: read.hostId, agentSessionId: read.sessionId }, 'captured', [queryMessage('old-host', 'Old Host result')])) })
  await settle()
  expect(panel().textContent).not.toContain('Old Host result')
  await search('waiting')
  await wait(() => expect(pending).toHaveLength(2))
  await render(1, true, 'history-neighbor')
  await settle()
  await act(async () => { for (const read of pending.splice(0)) read.resolve(page({ hostId: read.hostId, agentSessionId: read.sessionId }, 'captured', [queryMessage('old-session', 'Old Session result')])) })
  await settle()
  expect(panel().textContent).not.toContain('Old Session result')
  expect(dom.draft(sid)).toBe(draft)
  expect(dom.draft('history-neighbor')).toBe('Neighbor unfinished draft')
})

it.each(['hidden', 'composer', 'mailbox', 'compact'].flatMap(surface => [2, 64, 200].map(count => ({ surface, count }))))(
  'keeps $count original inputs stable through process-only publications in the mounted $surface', async ({ count, surface }) => {
  const stream = originalStream(Array.from({ length: count }, (_, index) => captured(index)))
  const compact = surface === 'compact'
  const reading = compact ? compactCapturedTimeline(stream, '') : stream
  // Count real accesses on the original records. A selector invocation with a compact
  // timeline is not itself a scan. Retention in the reducer still reads each kind once.
  let inSelector = false, kindReads = 0, selectorReads = 0
  for (const item of reading.items) {
    const kind = item.kind
    Object.defineProperty(item, 'kind', { get() { kindReads++; if (inSelector) selectorReads++; return kind } })
  }
  useAppStore.setState({ timelines: { [sid]: reading } })
  if (compact) vi.mocked(api.sessions.readHistory).mockImplementation(async (ref, input) => page(ref, input.source,
    input.source === 'captured' ? [queryMessage('latest', tagged + (count - 1))] : []))
  const project = vi.spyOn(inputProjection, 'projectSessionUserMessages')
  const createSelector = capturedInput.createCapturedInputSelector
  const timelineReads = vi.fn<(items: number) => void>()
  vi.spyOn(capturedInput, 'createCapturedInputSelector').mockImplementation(() => {
    const selectCaptured = createSelector()
    return (...args) => {
      if (args[0] === sid && args[1]?.items.length) timelineReads(args[1].items.length)
      inSelector = true
      try { return selectCaptured(...args) } finally { inSelector = false }
    }
  })
  const originalSort = Array.prototype.sort
  let sorts = 0
  vi.spyOn(Array.prototype, 'sort').mockImplementation(function (this: unknown[], compare) {
    if (this.some(item => item && typeof item === 'object' && 'agentSessionId' in item && item.agentSessionId === sid &&
      'content' in item && typeof item.content === 'string' && item.content.startsWith(tagged))) sorts++
    return originalSort.call(this, compare)
  })
  if (compact) await render(0, true)
  else await renderReading(true)
  if (surface === 'mailbox') await openInputs()
  const originalEditor = editor(), text = originalEditor.querySelector('p')!.firstChild!
  const range = document.createRange(); range.setStart(text, 1); range.setEnd(text, 5)
  document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range)
  if (surface === 'hidden') await renderReading(false)
  expect(timelineReads).toHaveBeenCalled()
  if (!compact) {
    expect(project).toHaveBeenCalled()
    expect(selectorReads).toBeGreaterThanOrEqual(count)
  }
  kindReads = selectorReads = 0
  const queryReads = vi.mocked(api.sessions.readHistory).mock.calls.length
  project.mockClear(); timelineReads.mockClear(); sorts = 0
  const started = performance.now()
  const updates = surface === 'hidden' ? 20 : 4
  for (let index = 0; index < updates; index++) {
    const item: AgentTimelineItem = { id: 'current-process', agentSessionId: sid, kind: 'assistant_message',
      source: 'native-hook', status: 'streaming', title: 'Current process', content: `Process observation ${index}`,
      createdAt: 1, updatedAt: index + 2 }
    await commitInput({ type: 'upsert', agentSessionId: sid, item }, item)
  }
  const sample = { surface, inputs: count, updates, kindReads, selectorReads, projections: project.mock.calls.length,
    materializedInputs: project.mock.results.reduce((sum, result) => sum + (result.type === 'return' ? result.value.length : 0), 0), sorts,
    timelineReads: timelineReads.mock.calls.length, itemsOffered: timelineReads.mock.calls.reduce((sum, [items]) => sum + items, 0),
    elapsedMs: performance.now() - started, queryReads: vi.mocked(api.sessions.readHistory).mock.calls.length - queryReads }
  if (process.env.AGENTMUX_CAPTURED_INPUT_SAMPLE) appendFileSync(process.env.AGENTMUX_CAPTURED_INPUT_SAMPLE, JSON.stringify(sample) + '\n')
  expect(sample.timelineReads, JSON.stringify(sample)).toBe(0)
  expect(sample.selectorReads).toBe(0)
  expect(sample.kindReads, JSON.stringify(sample)).toBeLessThanOrEqual(updates * count)
  expect(sample.projections, 'Process-only output must not materialize unchanged inputs in either original consumer').toBe(0)
  expect(sample.materializedInputs).toBe(0)
  expect(sample.sorts, 'Process-only output must not repeat the original input merge').toBe(0)
  expect(sample.queryReads).toBe(0)
  if (surface === 'hidden') await renderReading(true)
  expect(editor()).toBe(originalEditor)
  expect(dom.draft(sid)).toBe(draft)
  expect([range.startContainer, range.startOffset, range.endContainer, range.endOffset]).toEqual([text, 1, text, 5])
  expect(document.getSelection()!.toString()).toBe('rigi')
  expect(useAppStore.getState().sessions.find(item => item.id === sid)?.control.run.runId).toBe(`run-${sid}`)
  if (surface !== 'mailbox') await openInputs()
  await wait(() => expect(panel().textContent).toContain(`${tagged}${count - 1}`))
  await act(async () => { editor().focus(); editor().editor.commands.setTextSelection(1) })
  await arrow('ArrowUp')
  expect(dom.editorText()).toBe(tagged + (count - 1))
  await arrow('ArrowDown')
  expect(dom.draft(sid)).toBe(draft)
})

it.each(['both', 'query', 'live', 'late', 'late after clipping', 'newer query', 'window', 'search'] as const)(
  'uses only confirmed same-source captured corrections in the mounted list and recall: %s', async mode => {
    const sameId = 'Independent native input'
    const older = { ...captured(1), content: 'Older original input' }
    const user = { ...captured(2), content: 'Before correction' }
    const corrected = { ...user, content: 'Corrected original input', updatedAt: 4 }
    const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: user.id, sessionId: 'native-main',
      timestamp: new Date(1).toISOString(), message: { role: 'user', content: sameId } }]), { agentSessionId: sid })
    const closes: Array<() => unknown | Promise<unknown>> = [() => f.close()]
    onTestFinished(async () => { for (const close of closes.reverse()) await close() })
    await desktopConversationReadBridge(f, closes)
    if (mode !== 'both' && mode !== 'live') vi.mocked(api.conversation.readAgentConversation)
      .mockRejectedValue(new Error('Independent conversation reading unavailable'))
    const session = composerSession(sid, 'claude')
    session.control.run = f.session.run
    for (const item of [older, user]) await f.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item })
    const original = await f.client.sessionTimeline(sid)
    useAppStore.setState({ sessions: [session], timelines: { [sid]: original } })
    const upsert = async (item: AgentTimelineItem) => {
      const commit = await f.store.applyTimelineMutation({ type: 'upsert', agentSessionId: sid, item })
      await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: {
        ...commit, type: 'agent-timeline', sourceHostId: 'local', evidence: { source: 'user', observedAt: item.updatedAt, run: f.session.run }
      } }))
      expect(useAppStore.getState().timelines[sid]!.revision).toBe(commit.revision)
    }
    if (mode === 'newer query') await f.store.applyTimelineMutation({ type: 'upsert', agentSessionId: sid, item: corrected })
    const queries = vi.mocked(api.sessions.readHistory)
    const firstRead = Promise.withResolvers<AgentSessionHistoryReadPage>(), deliver = Promise.withResolvers<void>()
    queries.mockImplementation(async (ref, input, options) => {
      const result = mode === 'live' ? page(ref, input.source) : await f.client.readAgentSessionHistory({ ...ref, ...input }, options)
      if (input.source === 'captured') {
        firstRead.resolve(result)
        if (mode.startsWith('late')) await deliver.promise
      }
      return result
    })
    await renderReading(true)
    await openInputs()
    await act(async () => {
      const read = await firstRead.promise
      if (mode !== 'live') expect(read.userMessages?.map(message => message.content))
        .toContain(mode === 'newer query' ? corrected.content : user.content)
      await Promise.allSettled(vi.mocked(api.conversation.readAgentConversation).mock.results.map(result => result.value))
      if (!mode.startsWith('late')) await Promise.all(queries.mock.results.map(result => result.value))
    })
    const list = () => panel().querySelector('.input-history')!.textContent!
    if (mode === 'newer query') {
      expect(list()).toContain(corrected.content)
      expect(list()).not.toContain(user.content)
    } else {
      expect(list()).toContain(user.content)
      if (mode === 'search') {
        await search('Before')
        await act(async () => { await Promise.all(queries.mock.results.map(result => result.value)) })
        expect(list()).toContain(user.content)
        expect(list()).not.toContain(older.content)
      }
      if (mode === 'window') {
        // An otherwise valid reading simply clips the old input. No replacement fact.
        await act(async () => useAppStore.setState({ timelines: { [sid]: { ...original,
          items: original.items.slice(1), stream: { ...original.stream!, positions: original.stream!.positions.slice(1) } } } }))
        expect(list()).toContain(older.content)
      } else {
        if (mode !== 'search') {
          await upsert(corrected)
          expect(list()).toContain(corrected.content)
        }
        await upsert({ id: user.id, agentSessionId: sid, source: 'native-hook', kind: 'assistant_message',
          content: 'Assistant replacement', updatedAt: 5, createdAt: user.createdAt, status: 'complete', title: 'Result' })
        if (mode === 'late') {
          deliver.resolve()
          await act(async () => { await Promise.all(queries.mock.results.map(result => result.value)) })
        }
        expect(list()).not.toContain(user.content)
        expect(list()).not.toContain(corrected.content)
        if (mode !== 'search') {
          const current = useAppStore.getState().timelines[sid]!
          await act(async () => useAppStore.setState({ timelines: { [sid]: { ...current, items: [current.items[0]!],
            stream: { ...current.stream!, positions: [current.stream!.positions[0]!] } } } }))
          if (mode === 'late after clipping') {
            deliver.resolve()
            await act(async () => { await Promise.all(queries.mock.results.map(result => result.value)) })
          }
          expect(list()).not.toContain(user.content)
          expect(list()).not.toContain(corrected.content)
        }
        if (mode === 'search') {
          expect(list()).not.toContain(older.content)
          expect(dom.draft(sid)).toBe(draft)
          return
        }
        expect(list()).toContain(older.content)
      }
    }
    if (mode !== 'live') expect(list()).toContain(sameId)
    expect(queries).toHaveBeenCalledTimes(2)
    await act(async () => { editor().focus(); editor().editor.commands.setTextSelection(1) })
    await arrow('ArrowUp')
    expect(dom.editorText()).toBe(mode === 'window' ? user.content : mode === 'newer query' ? corrected.content : older.content)
    await arrow('ArrowDown')
    expect(dom.draft(sid)).toBe(draft)
    expect(f.controls.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  })

it.each(['repeat', 'extend', 'reorder', 'query only', 'restore'] as const)(
  'keeps a superseded live input withdrawn until a newer version appears: %s', async mode => {
    const user = captured(3), older = captured(2)
    const timeline = originalStream([older, user])
    const messages = inputProjection.projectSessionUserMessages({ agentSessionId: sid, timeline })
    const first = Promise.withResolvers<void>()
    const read = vi.fn<InputHistoryRead>(async options => {
      const captured = options.source === 'captured'
      if (captured) await first.promise
      return { ...page({ hostId: 'local', agentSessionId: sid }, options.source, captured ? messages : []),
        sourceHostId: 'local', ...(captured ? { capturedStream: timeline.stream! } : {}) }
    })
    const frame = { sourceHostId: 'local', epoch: timeline.stream!.epoch, agentSessionId: sid }
    let history!: ReturnType<typeof useAgentInputHistory>
    function Reader({ sequence }: { sequence: number }) {
      const restored = mode === 'restore' && sequence > 3
      const shown = sequence > 3 && mode === 'extend' ? [captured(1), older, user]
        : sequence > 3 && mode === 'reorder' ? [user, older] : timeline.items
      const stale = inputProjection.projectSessionUserMessages({ agentSessionId: sid, timeline: originalStream(shown) })
      const items = sequence === 3 ? [{ ...user, kind: 'assistant_message' as const }] : restored ? timeline.items : []
      history = useAgentInputHistory({ scope: sid, enabled: true, read, readings: [
        ...(mode === 'query only' ? [] : [{ messages: stale, captured: { ...frame, sequence: 2, items: shown } }]),
        { messages: restored ? messages : [], captured: { ...frame, sequence, items } }
      ] })
      return <output>{history.messages.map(message => message.content).join('|')}</output>
    }
    await dom.render(<Reader sequence={2} />)
    if (mode !== 'query only') expect(dom.container.textContent).toContain(user.content!)
    for (const sequence of [3, 4, 5]) {
      await dom.render(<Reader sequence={sequence} />)
      expect(dom.container.textContent!.includes(user.content!)).toBe(mode === 'restore' && sequence > 3)
    }
    first.resolve()
    await act(async () => { await Promise.all(read.mock.results.map(result => result.value)) })
    expect(dom.container.textContent).toContain(older.content!)
    expect(dom.container.textContent!.includes(user.content!)).toBe(mode === 'restore')
    if (mode === 'extend') expect(dom.container.textContent).toContain(captured(1).content!)
    if (mode === 'repeat') {
      await act(async () => history.search(''))
      expect(read).toHaveBeenCalledTimes(4)
      expect(dom.container.textContent).toBe(older.content)
    }
  })

it.each(['restored original', 'other epoch first'] as const)(
  'orders delayed captured facts by original source and cut: %s', async mode => {
    const user = captured(3), timeline = originalStream([captured(2), user])
    const messages = inputProjection.projectSessionUserMessages({ agentSessionId: sid, timeline })
    const deliver = Promise.withResolvers<void>()
    const read = vi.fn<InputHistoryRead>(async options => {
      if (options.source === 'captured' && mode === 'other epoch first') await deliver.promise
      return { ...page({ hostId: 'local', agentSessionId: sid }, options.source, options.source === 'captured' ? messages : []),
        sourceHostId: 'local', ...(options.source === 'captured' ? { capturedStream: timeline.stream! } : {}) }
    })
    function Reader({ sequence, foreign }: { sequence: number; foreign?: boolean }) {
      const restored = mode === 'restored original' && sequence === 4
      const frame = { sourceHostId: 'local', epoch: foreign ? 'foreign' : timeline.stream!.epoch, agentSessionId: sid, sequence,
        items: sequence === 3 ? [{ ...user, kind: 'assistant_message' as const }] : restored ? timeline.items : [] }
      const history = useAgentInputHistory({ scope: sid, enabled: true, read, readings: [{ messages: restored ? messages : [], captured: frame }] })
      return <output>{history.messages.map(message => message.content).join('|')}</output>
    }
    await dom.render(<Reader sequence={2} />)
    if (mode === 'restored original') {
      await wait(() => expect(dom.container.textContent).toContain(user.content!))
      await dom.render(<Reader sequence={4} />)
      expect(dom.container.textContent).toContain(user.content!)
    } else await dom.render(<Reader sequence={3} foreign />)
    await dom.render(<Reader sequence={3} />)
    await dom.render(<Reader sequence={5} />)
    deliver.resolve()
    await act(async () => { await Promise.all(read.mock.results.map(result => result.value)) })
    expect(dom.container.textContent).toContain(captured(2).content!)
    expect(dom.container.textContent!.includes(user.content!)).toBe(mode === 'restored original')
  })

it.each(['host', 'epoch', 'older', 'unknown'] as const)(
  'does not withdraw a captured query on a non-comparable replacement: %s', async difference => {
    const input = captured(3)
    const message = { ...queryMessage(input.id, input.content!), sourceRecord: {
      record: { hostId: 'local', agentSessionId: sid, source: { kind: 'captured' as const, recordId: input.id } },
      revision: conversationRevision(input) } }
    const stream = originalStream([{ ...input, kind: 'assistant_message', content: 'Other record' }])
    if (difference === 'host') stream.sourceHostId = 'other-host'
    if (difference === 'epoch') stream.stream!.epoch = 'other-epoch'
    stream.stream!.sequence = difference === 'older' ? 1 : 3
    useAppStore.setState({ timelines: { [sid]: stream } })
    vi.mocked(api.sessions.readHistory).mockImplementation(async (ref, options) => ({
      ...page(ref, options.source, options.source === 'captured' ? [message] : []), sourceHostId: 'local',
      ...(options.source === 'captured' && difference !== 'unknown' ? { capturedStream: {
        epoch: 'original-captured-inputs', sequence: 2, revision: 2, origin: 'beginning' as const, gaps: [] } } : {})
    }))
    await renderReading(true)
    await openInputs()
    expect(panel().textContent).toContain(input.content!)
    await act(async () => { editor().focus(); editor().editor.commands.setTextSelection(1) })
    await arrow('ArrowUp')
    expect(dom.editorText()).toBe(input.content)
  })

it('drops original bodies on compaction and recalls the full source without using an excerpt', async () => {
  const { reads, finish } = deferredHistory()
  const input = { ...captured(0), content: 'Display only '.repeat(90) }
  useAppStore.setState({ timelines: { [sid]: originalStream([input]) } })
  await render(0, true)
  await commitInput({ type: 'append', agentSessionId: sid, item: {
    id: 'activity', agentSessionId: sid, kind: 'assistant_message', source: 'native-hook',
    status: 'complete', title: 'Process', createdAt: 2, updatedAt: 2
  } })
  const current = useAppStore.getState().timelines[sid]!
  expect(current.bodyAvailable).toBe(false)
  expect(current.items[0]!.content).toBeUndefined()
  expect(current.items[0]!.displayExcerpt).toContain('Display only')
  expect(reads).not.toHaveBeenCalled()
  await act(async () => { editor().focus(); editor().editor.commands.setTextSelection(1) })
  await arrow('ArrowUp')
  expect(reads).toHaveBeenCalledTimes(2)
  expect(dom.draft(sid)).toBe(draft)
  await finish()
  expect(dom.editorText()).toBe('Earlier input')
  await arrow('ArrowDown')
  expect(dom.draft(sid)).toBe(draft)
})

it('reuses original inputs on parent renders after process deltas, then reads a replacement at the same revision', async () => {
  const stream = originalStream([captured(0), captured(1)])
  useAppStore.setState({ timelines: { [sid]: stream } })
  await renderReading(true)
  await openInputs()
  await commitInput({ type: 'append', agentSessionId: sid, item: {
    id: 'output', agentSessionId: sid, kind: 'assistant_message', source: 'native-hook',
    status: 'complete', title: 'Process', createdAt: 3, updatedAt: 3
  } })
  const current = useAppStore.getState().timelines[sid]!
  const filter = vi.spyOn(current.items, 'filter')
  await renderReading(true)
  expect(filter).not.toHaveBeenCalled()
  filter.mockRestore()
  const replacement = originalStream([captured(0), captured(1), { ...captured(2), content: 'Replacement source input' }])
  replacement.stream!.epoch = 'new-source-epoch'
  expect(replacement.revision).toBe(current.revision)
  await act(async () => useAppStore.setState({ timelines: { [sid]: replacement } }))
  expect(panel().textContent).toContain('Replacement source input')
  expect(dom.draft(sid)).toBe(draft)
})

it('keeps input and activity windows independent and drops a user replaced by a process under the same ID', async () => {
  const inputs = Array.from({ length: 200 }, (_, i) => captured(i))
  const process = Array.from({ length: 200 }, (_, i): AgentTimelineItem => ({
    id: `process-${i}`, agentSessionId: sid, kind: 'assistant_message', source: 'native-hook',
    status: 'complete', title: 'Process', createdAt: 201 + i, updatedAt: 201 + i
  }))
  useAppStore.setState({ timelines: { [sid]: originalStream([...inputs, ...process]) } })
  await renderReading(true)
  await openInputs()
  const project = vi.spyOn(inputProjection, 'projectSessionUserMessages')
  await commitInput({ type: 'append', agentSessionId: sid, item: { ...process[0]!, id: 'another-process' } })
  await commitInput({ type: 'append', agentSessionId: sid, item: { ...process[0]!, kind: 'lifecycle', id: 'working',
    activityState: { run: { runId: `run-${sid}` }, state: 'working' } } })
  expect(project).not.toHaveBeenCalled()
  const current = () => useAppStore.getState().timelines[sid]!.items
  expect(current().includes(inputs[0]!)).toBe(true)
  expect(current().includes(process[0]!)).toBe(false)
  await commitInput({ type: 'append', agentSessionId: sid, item: captured(200) })
  expect(current().includes(inputs[0]!)).toBe(false)
  expect(panel().textContent).toContain(tagged + '200')
  await commitInput({ type: 'upsert', agentSessionId: sid, item: { ...process[1]!, id: captured(200).id, updatedAt: 402 } })
  expect(panel().textContent).not.toContain(tagged + '200')
  await act(async () => { editor().focus(); editor().editor.commands.setTextSelection(1) })
  await arrow('ArrowUp')
  expect(dom.editorText()).toBe(tagged + '199')
  await arrow('ArrowDown')
  expect(dom.draft(sid)).toBe(draft)
})

it('refreshes original input records when an in-place revision appends or corrects an existing captured input', async () => {
  const own = timeline()
  own.sourceHostId = 'local'
  own.stream = { epoch: 'original-input-stream', sequence: 2, revision: 1, origin: 'beginning', gaps: [],
    positions: own.items.map((item, index) => ({ id: item.id, firstSequence: index + 1, sequence: index + 1, revision: conversationRevision(item) })) }
  useAppStore.setState({ timelines: { [sid]: own } })
  await render(0, true)
  const originalEditor = editor()
  await render(1, false)
  const appended = captured(2)
  own.items.push(appended); own.revision++
  own.stream.revision = own.revision
  own.stream.positions.push({ id: appended.id, firstSequence: 3, sequence: 3, revision: conversationRevision(appended) })
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines } })))
  await settle()
  await render(2, true)
  await openInputs()
  expect(panel().textContent).toContain(`${tagged}2`)
  appended.content = 'Corrected original input'
  own.revision++; own.stream.revision = own.revision
  own.stream.positions.at(-1)!.revision = conversationRevision(appended)
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines } })))
  await settle()
  expect(panel().textContent).toContain('Corrected original input')
  expect(panel().textContent).not.toContain(`${tagged}2`)
  expect(editor()).toBe(originalEditor)
  expect(dom.draft(sid)).toBe(draft)
  expect(api.sessions.readHistory).toHaveBeenCalled()
})

it('keeps exact author, context and correction facts through original Core mutations and source changes', async () => {
  useAppStore.setState({ timelines: { [sid]: originalStream([captured(0), captured(1)]) } })
  const project = vi.spyOn(inputProjection, 'projectSessionUserMessages')
  await renderReading(true)
  const originalEditor = editor()
  await openInputs()
  expect(panel().textContent).toContain(`${tagged}1`)
  const retained = useAppStore.getState().timelines[sid]!.items[0]!
  const context = { kind: 'browser' as const, version: 1 as const, capturedAt: 3,
    browser: { hostId: 'local', browserId: 'original-browser', navigationId: 'original-navigation' },
    page: { url: 'https://example.test/original', title: 'Original input context' } }
  await commitInput({ type: 'upsert', agentSessionId: sid, item: {
    ...captured(1), content: 'Corrected captured body', status: 'failed', inputContext: context,
    inputContextSource: 'caller-declared', updatedAt: 3
  } })
  expect(useAppStore.getState().timelines[sid]!.items[0]).toBe(retained)
  expect(panel().textContent).toContain('Corrected captured body')
  const corrected = project.mock.results.flatMap(result => result.type === 'return' ? result.value : [])
    .filter(message => message.rawId === 'cost-input-1').at(-1)!
  expect(corrected).toMatchObject({ author: { kind: 'human' }, deliveryStatus: 'failed', inputContext: context, inputContextSource: 'caller-declared' })
  await commitInput({ type: 'upsert', agentSessionId: sid, item: {
    ...useAppStore.getState().timelines[sid]!.items[1]!, authorAgentSessionId: 'original-peer', updatedAt: 4
  } })
  expect(panel().textContent).not.toContain('Corrected captured body')
  await commitInput({ type: 'update', agentSessionId: sid, itemId: 'cost-input-0', content: 'Updated original human input', updatedAt: 5 })
  expect(panel().textContent).toContain('Updated original human input')
  await commitInput({ type: 'append', agentSessionId: sid, item: { ...captured(2), content: 'New exact human input', createdAt: 6, updatedAt: 6 } })
  expect(panel().textContent).toContain('New exact human input')
  project.mockClear()
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, [sid]: {
    ...state.timelines[sid]!, sourceHostId: 'original-source-host', revision: state.timelines[sid]!.revision + 1,
    stream: { ...state.timelines[sid]!.stream!, epoch: 'replacement-source-epoch' }
  } } })))
  await settle()
  expect(project.mock.calls.length, 'A source replacement re-reads original captured facts').toBeGreaterThan(0)
  expect(panel().textContent).toContain('New exact human input')
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, [sid]: {
    agentSessionId: sid, revision: state.timelines[sid]!.revision + 1, items: []
  } } })))
  await settle()
  expect(panel().textContent).not.toContain('New exact human input')
  expect(panel().textContent).not.toContain('Updated original human input')
  expect(editor()).toBe(originalEditor)
  expect(dom.draft(sid)).toBe(draft)
  expect(useAppStore.getState().sessions.find(item => item.id === sid)?.control.run.runId).toBe(`run-${sid}`)
})

it('releases cleared captured facts without retaining their original timeline or process records in either selector', async () => {
  const { setFlagsFromString } = await import('node:v8')
  const { runInNewContext } = await import('node:vm')
  const { setImmediate: nextJob } = await import('node:timers/promises')
  setFlagsFromString('--expose_gc')
  const collect: () => void = runInNewContext('gc')
  const selectCaptured = capturedInput.createCapturedInputSelector(), selectMailbox = createMailboxMessagesSelector()
  const install = () => {
    const input = captured(0), processRecord: AgentTimelineItem = { ...captured(1), kind: 'assistant_message' }
    const original = originalStream([input, processRecord])
    expect(selectCaptured(sid, original)).toHaveLength(1)
    expect(selectMailbox(sid, original, [])).toHaveLength(1)
    return { input: new WeakRef(input), process: new WeakRef(processRecord), timeline: new WeakRef(original) }
  }
  const original = install()
  for (let index = 0; index < 4; index++) { await nextJob(); collect(); await nextJob() }
  expect(original.input.deref(), 'The current input remains owned until its facts change').toBeDefined()
  expect(original.process.deref()).toBeUndefined()
  expect(original.timeline.deref()).toBeUndefined()
  const empty: AgentTimelineSnapshot = { agentSessionId: sid, revision: 2, items: [] }
  expect(selectCaptured(sid, empty)).toEqual([])
  expect(selectMailbox(sid, empty, [])).toEqual([])
  for (let index = 0; index < 4; index++) { await nextJob(); collect(); await nextJob() }
  expect(original.input.deref()).toBeUndefined()
  // Keep both selector owners alive after collection; retiring them cannot satisfy the assertions.
  expect(selectCaptured(sid, empty)).toEqual([])
  expect(selectMailbox(sid, empty, [])).toEqual([])
  if (process.env.AGENTMUX_CAPTURED_INPUT_SAMPLE) appendFileSync(process.env.AGENTMUX_CAPTURED_INPUT_SAMPLE,
    JSON.stringify({ memoClear: true, originalInputAlive: Boolean(original.input.deref()), originalProcessAlive: Boolean(original.process.deref()),
      originalTimelineAlive: Boolean(original.timeline.deref()) }) + '\n')
})

it('bounds replaced captured records across repeated sources and releases them when the original consumers retire', async () => {
  const { setFlagsFromString } = await import('node:v8')
  const { runInNewContext } = await import('node:vm')
  const { setImmediate: nextJob } = await import('node:timers/promises')
  setFlagsFromString('--expose_gc')
  const collect: () => void = runInNewContext('gc')
  const install = (index: number) => {
    const input = { ...captured(index), content: `Original generation ${index} `.repeat(1000) }
    useAppStore.setState({ timelines: { [sid]: originalStream([input]) } })
    return new WeakRef(input)
  }
  const retired: WeakRef<AgentTimelineItem>[] = []
  for (let index = 0; index < 12; index++) { act(() => { retired.push(install(index)) }); await render(index, false) }
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, [sid]: {
    agentSessionId: sid, revision: 2, items: []
  } } })))
  await settle()
  await render(12, false); await render(13, false)
  for (let index = 0; index < 4; index++) { await nextJob(); collect(); await nextJob() }
  const retainedBeforeRetirement = retired.map((reference, index) => reference.deref() ? index : null).filter(index => index !== null)
  expect(retainedBeforeRetirement.length, 'Historical sources must not accumulate across twelve accepted generations').toBeLessThanOrEqual(1)
  await dom.render(<div>Original reader retired</div>)
  for (let index = 0; index < 4; index++) { await nextJob(); collect(); await nextJob() }
  const aliveAfterRetirement = retired.map(reference => Boolean(reference.deref()))
  if (process.env.AGENTMUX_CAPTURED_INPUT_SAMPLE) appendFileSync(process.env.AGENTMUX_CAPTURED_INPUT_SAMPLE,
    JSON.stringify({ generations: 12, retainedBeforeRetirement, aliveAfterRetirement }) + '\n')
  expect(aliveAfterRetirement).toEqual(Array.from({ length: 12 }, () => false))
  expect(dom.draft(sid)).toBe(draft)
  expect(api.sessions.readHistory).not.toHaveBeenCalled()
})

it('keeps original native query inputs and draft navigation while captured process facts change', async () => {
  const native: AgentSessionUserMessage = { id: 'native:original-record', rawId: 'original-record', agentSessionId: sid,
    source: { kind: 'native', providerId: 'claude', nativeSessionId: source.nativeSessionId, recordId: 'original-record' },
    author: { kind: 'unknown' }, publicContent: 'unknown', content: 'Original native query input',
    contentParts: [{ kind: 'text', text: 'Original native query input' }], recordedAt: _historyFixtureEpoch(0, 0, 10) }
  vi.mocked(api.sessions.readHistory).mockImplementation(async (reference, input) => page(reference, input.source,
    input.source === 'native' ? [native] : []))
  await render(0, true)
  await openInputs()
  await wait(() => expect(panel().textContent).toContain(native.content))
  await act(async () => { editor().focus(); editor().editor.commands.setTextSelection(1) })
  await settle()
  await act(async () => editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })))
  expect(dom.editorText()).toBe(native.content)
  await act(async () => editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  expect(dom.draft(sid)).toBe(draft)
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, [sid]: {
    ...state.timelines[sid]!, revision: 2, items: [...state.timelines[sid]!.items, {
      id: 'native-neighbor-process', agentSessionId: sid, kind: 'assistant_message', source: 'native-hook', status: 'complete',
      title: 'Current process', content: 'Current process output', createdAt: 3, updatedAt: 3
    }]
  } } })))
  await settle()
  expect(panel().textContent).toContain(native.content)
  expect(dom.draft(sid)).toBe(draft)
})

it.each([
  { count: 2, updates: 3, pending: false },
  { count: 20, updates: 3, pending: false },
  { count: 20, updates: 6, pending: true }
])('keeps the mounted input groups across actual process-only watch frames: $count inputs, $updates updates, pending=$pending',
  async ({ count, updates, pending }) => {
    const f = await nativeHistoryFixture('claude', '', { agentSessionId: sid })
    const closes: Array<() => unknown | Promise<unknown>> = [() => f.close()]
    onTestFinished(async () => { for (const close of closes.reverse()) await close() })
    await desktopConversationReadBridge(f, closes)
    const session = composerSession(sid, 'claude')
    session.control.run = f.session.run
    for (let i = 0; i < count; i++) await f.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: captured(i) })
    useAppStore.setState({ sessions: [session], timelines: { [sid]: await f.client.sessionTimeline(sid) } })
    closes.push(f.client.onEvent(event => {
      if (event.type === 'agent-timeline') useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event })
    }))
    const queries = vi.mocked(api.sessions.readHistory), deliver = Promise.withResolvers<void>()
    queries.mockImplementation(async (reference, input, options) => {
      const result = await f.client.readAgentSessionHistory({ ...reference, ...input }, options)
      if (pending && input.source === 'captured') await deliver.promise
      return result
    })
    const frames = vi.spyOn(conversationProbe, 'projectConversationWindow')
    const groups = vi.spyOn(conversationProbe, 'projectSessionInputs')
    const changes = vi.mocked(api.conversation.readConversationChanges)
    const awaitFrame = async (sequence: number) => vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
      const frame = frames.mock.lastCall?.[0]
      expect(frame?.window.checkpoint.frontier.cuts.some(cut => cut.kind === 'captured' && cut.sequence === sequence)).toBe(true)
      expect(useAppStore.getState().timelines[sid]!.stream!.sequence).toBe(sequence)
    }, { timeout: 5000, interval: 5 })
    const publish = async (item: AgentTimelineItem) => act(async () => {
      await Reflect.get(f.client, 'persistAndPublishTimeline').call(f.client,
        { type: 'upsert', agentSessionId: sid, item }, { source: 'native-hook', observedAt: item.updatedAt, run: f.session.run }, 'local')
    })
    await renderReading(true)
    await openInputs()
    await awaitFrame(count)
    await act(async () => { await Promise.all(queries.mock.results.filter((_, i) =>
      !pending || queries.mock.calls[i]![1].source === 'native').map(result => result.value)) })
    const inputs = frames.mock.results.at(-1)!.value.inputs
    expect(inputs).toHaveLength(count)
    expect(groups.mock.calls.length).toBeGreaterThan(0)
    expect(panel().textContent).toContain(tagged + (count - 1))
    groups.mockClear()
    const start = changes.mock.calls.length, initial = frames.mock.calls.length
    for (let i = 0; i < updates; i++) {
      await publish({ id: 'output-' + (i % 3), agentSessionId: sid, kind: 'assistant_message', source: 'native-hook',
        status: 'streaming', title: 'Process', createdAt: 100 + i % 3, updatedAt: 110 + i, content: 'Process ' + i })
      await awaitFrame(count + i + 1)
    }
    // The transport can acknowledge the same cut more than once. Count admitted
    // projections and original RPC reads separately.
    const admitted = frames.mock.results.slice(initial)
    const sample = { count, updates, pending, frames: admitted.length, reads: changes.mock.calls.length - start,
      queries: queries.mock.calls.length, reused: admitted.filter(frame => frame.value.inputs === inputs).length,
      groups: groups.mock.calls.length, contributions: groups.mock.calls.reduce((n, [input]) => n + input.messages.length, 0) }
    if (process.env.AGENTMUX_CAPTURED_INPUT_SAMPLE) appendFileSync(process.env.AGENTMUX_CAPTURED_INPUT_SAMPLE, JSON.stringify(sample) + '\n')
    expect(sample.reads).toBeGreaterThanOrEqual(updates)
    expect(sample).toMatchObject({ frames: updates, queries: 2, reused: updates, groups: 0, contributions: 0 })
    const latest = captured(count - 1)
    await publish({ ...latest, content: 'Corrected during active reading', updatedAt: 150 })
    await awaitFrame(count + updates + 1)
    expect(panel().textContent).toContain('Corrected during active reading')
    await publish({ ...latest, kind: 'assistant_message', source: 'native-hook', content: 'Reclassified', updatedAt: 151 })
    await awaitFrame(count + updates + 2)
    deliver.resolve()
    await act(async () => { await Promise.all(queries.mock.results.map(result => result.value)) })
    expect(panel().textContent).not.toContain('Corrected during active reading')
    expect(panel().textContent).not.toContain(latest.content!)
    expect(panel().textContent).toContain(tagged + (count - 2))
    expect(dom.draft(sid)).toBe(draft)
    const window = frames.mock.lastCall![0].window
    const tokens = frames.mock.calls.filter(([frame]) => frame.window.id === window.id)
      .map(([frame]) => frame.window.view ?? frame.window.replay)
    await renderReading(false)
    const hidden = frames.mock.calls.length
    groups.mockClear()
    await publish({ ...latest, id: 'hidden', kind: 'assistant_message', source: 'native-hook', updatedAt: 152 })
    expect(useAppStore.getState().timelines[sid]!.stream!.sequence).toBe(count + updates + 3)
    expect(frames.mock.calls.length).toBe(hidden)
    expect(groups).not.toHaveBeenCalled()
    await dom.render(<></>)
    await wait(() => expect(vi.mocked(api.conversation.releaseConversationView).mock.calls
      .some(([input]) => input.agentSessionId === sid && tokens.includes(input.view))).toBe(true))
    expect(queries).toHaveBeenCalledTimes(2)
    expect(f.controls.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  })
