import { createHash } from 'node:crypto'
import { activityReadingProps } from './helpers/activity-reading-props'
// @vitest-environment happy-dom
import { act } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { commitCapturedMutation } from '../../../packages/core/src/captured-history'
import { rebuildCapturedOrder } from '../../../packages/core/src/captured-history-order'
import { join } from 'node:path'
import { AgentMuxClient, AgentMuxFileAgentSessionStore } from '@agentmux/core'
import { projectSessionUserMessages } from '@agentmux/core/session-user-messages'
import type { AgentSessionHistoryObservation, AgentSessionHistoryPage, AgentTimelineItem } from '@agentmux/core'

import { StaticActivityView as ActivityView } from './helpers/conversation-static-fixture'
import { ActivityView as ReaderActivityView } from '../src/renderer/src/components/ActivityView'
import { parseTraceDisclosureKey } from '@agentmux/client-ui/components/ConversationMessage'
import { api } from '../src/renderer/src/lib/api'
import { inspectConversationConsumers } from '../src/renderer/src/lib/conversation-consumer-observation'

let host: HTMLDivElement
let root: Root
const clients: AgentMuxClient[] = []
const roots: string[] = []
const physicalReads: Array<Promise<readonly unknown[]>> = []
const controls: { name: string; spy: ReturnType<typeof vi.spyOn> }[] = []
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  try {
    await act(async () => root.unmount()); host.remove()
    expect(controls.length).toBeGreaterThan(0)
    expect(controls.map(({ name, spy }) => [name, spy.mock.calls.length])).toEqual(controls.map(({ name }) => [name, 0]))
    console.log('SHARED_READING_ACTUAL_KERNEL_CONTROLS', JSON.stringify(controls.map(({ name, spy }) => [name, spy.mock.calls.length])))
  } finally {
    controls.splice(0).forEach(({ spy }) => spy.mockRestore())
    vi.restoreAllMocks(); vi.unstubAllGlobals()
    for (const client of clients.splice(0)) await client.dispose()
    await Promise.allSettled(physicalReads.splice(0))
    for (const path of roots.splice(0)) await rm(path, { recursive: true })
  }
})

async function fixture(initialInput = true) {
  const workspacePath = await mkdtemp(join(tmpdir(), 'shared-reading-public-'))
  roots.push(workspacePath)
  const transcriptPath = join(workspacePath, 'native.jsonl')
  const storePath = join(workspacePath, 'sessions.json')
  const control = { kind: 'agent' as const, hostId: 'local', agentSessionId: 'shared-reading-recipient', run: { runId: 'private-fixture-without-pid' } }
  const nativeSessionId = 'shared-reading-native'
  const rawId = 'native:input:tool-result:opaque'
  async function writeInput(text: string): Promise<void> {
    await writeFile(transcriptPath, JSON.stringify({ sessionId: nativeSessionId, uuid: rawId, type: 'user',
      timestamp: new Date(3_000).toISOString(), message: { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'opaque:call:0', content: 'Private native tool result' },
        { type: 'text', text }
      ] } }) + '\n')
  }
  if (initialInput) await writeInput('Native tail initial')
  else await writeFile(transcriptPath, '')
  const store = new AgentMuxFileAgentSessionStore(storePath)
  const load = store.load.bind(store)
  vi.spyOn(store, 'load').mockImplementation(() => { const read = load(); physicalReads.push(read); return read })
  await store.compareAndSwap(null, { kind: 'agent', agentSessionId: control.agentSessionId, providerId: 'claude', executorId: 'claude',
    hostId: control.hostId, workspacePath, run: control.run, retiredRuns: [], createdAt: 1, updatedAt: 1,
    hookBindingId: 'private-shared-reading', hookToken: 'private-token',
    nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: nativeSessionId, transcriptPath } })
  const persisted = await readFile(storePath)
  const client = new AgentMuxClient({ store }); clients.push(client)
  const kernel = Reflect.get(client, 'kernel')
  const methods = new Set<string>()
  for (let current = kernel; current && current !== Object.prototype; current = Object.getPrototypeOf(current)) {
    for (const name of Object.getOwnPropertyNames(current)) {
      if (name !== 'constructor' && typeof kernel[name] === 'function') methods.add(name)
    }
  }
  expect(methods.size).toBeGreaterThan(0)
  for (const name of [...methods].sort()) controls.push({ name, spy: vi.spyOn(kernel, name).mockImplementation(() => { throw new Error('No Run control: ' + name) }) })
  async function page(unchangedStore = true): Promise<AgentSessionHistoryPage> {
    const result = await client.sessionHistoryPage(control.agentSessionId)
    expect(result.items.map(item => [item.id, item.kind])).toEqual([[rawId, 'user-message']])
    expect(result.items[0]!.contentParts.map(part => part.kind)).toEqual(['tool-result', 'text'])
    if (unchangedStore) expect(await readFile(storePath)).toEqual(persisted)
    return result
  }
  return { control, client, store, rawId, workspacePath, writeInput, page }
}

async function settledHistory(): Promise<void> {
  for (let i = 0; i < 80 && host.querySelectorAll('.activity-feed [data-native-record-id]').length !== 1; i += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  }
  expect(host.querySelectorAll('.activity-feed [data-native-record-id]')).toHaveLength(1)
}

describe('shared native presentation preserves the existing reading owner', () => {
  it('an explicitly read public native user trace keeps its raw record and canonical disclosure identity when its source refreshes', async () => {
    const f = await fixture(); const pages: AgentSessionHistoryPage[] = []; const pending: Promise<AgentSessionHistoryPage>[] = []
    const history = vi.spyOn(api.sessions, 'historyPage').mockImplementation(async control => {
      expect(control).toEqual(f.control); const read = f.page(); pending.push(read); const result = await read; pages.push(result); return result
    })
    const acceptedPage = await api.sessions.historyPage(f.control)
    await act(async () => root.render(<ActivityView items={[]} nativeHistoryPage={acceptedPage} {...activityReadingProps({ control: f.control, label: "Recipient", visible: true, workspaceRoot: f.workspacePath, openWorkspaceFile: vi.fn(), openHttpLink: vi.fn() })} />))
    await act(async () => { await Promise.all(pending) })
    await settledHistory()
    expect(pages.map(page => page.items.map(item => item.id))).toEqual([[f.rawId]])
    const row = host.querySelector<HTMLElement>('.activity-feed [data-native-record-id]')!
    expect(row.dataset.nativeRecordId).toBe(f.rawId)
    expect(row.querySelector('.log-turn')?.getAttribute('data-speaker-role')).toBe('human')
    const trace = row.querySelector<HTMLButtonElement>('button.conversation-tool-trace__row')!
    expect(trace).not.toBeNull(); expect(trace.getAttribute('aria-expanded')).toBe('false')
    await act(async () => trace.click())
    console.log('SHARED_READING_USER_TRACE_IDENTITY', JSON.stringify({ rawId: f.rawId, traceId: trace.dataset.traceId, expanded: trace.getAttribute('aria-expanded') }))
    expect(trace.getAttribute('aria-expanded')).toBe('true')
    expect(parseTraceDisclosureKey(trace.dataset.traceId!)).toEqual([projectSessionUserMessages({ agentSessionId: f.control.agentSessionId, historyPage: pages[0]! })[0]!.id, JSON.stringify(['tool-result', 'opaque:call:0', 0])])
    expect(host.querySelector('[data-message-tool-control="jump-to-latest"]'), 'an opened current window is already current').toBeNull()
    await f.writeInput('Native tail refreshed')
    const refreshed = await f.page(); pages.push(refreshed)
    await act(async () => root.render(<ActivityView items={[]} {...activityReadingProps({ control: f.control, label: "Recipient", visible: true, workspaceRoot: f.workspacePath, openWorkspaceFile: vi.fn(), openHttpLink: vi.fn() })} nativeHistoryPage={refreshed} />))
    expect(history).toHaveBeenCalledTimes(1)
    await act(async () => { await Promise.all(pending) })
    await settledHistory()
    expect(host.querySelector<HTMLButtonElement>('button.conversation-tool-trace__row')).toBe(trace)
    expect(trace.getAttribute('aria-expanded')).toBe('true'); expect(host.textContent).toContain('Native tail refreshed')
    expect(pages.map(page => page.items.map(item => item.id))).toEqual([[f.rawId], [f.rawId]])
  })

  it('a public native tail growing at the same ID follows the real feed and respects an upward reading gesture', async () => {
    const f = await fixture(false)
    const item: AgentTimelineItem = { id: 'captured-timeline-before-native', agentSessionId: f.control.agentSessionId,
      kind: 'assistant_message', source: 'native-hook', status: 'complete', createdAt: 1000, updatedAt: 1000,
      title: 'Assistant', content: 'Earlier timeline turn' }
    await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.control.agentSessionId, item })
    // The public Claude read provides the native records. A controlled source cut models a
    // provider that can publish a new revision at the same ID without rewriting a committed cut.
    const source = { providerId: 'claude', nativeSessionId: 'shared-reading-native' }
    const { hostId, agentSessionId } = f.control
    const observers = new Set<(observation: AgentSessionHistoryObservation) => void>()
    const revisions: AgentSessionHistoryPage[] = []
    const native = f.client as unknown as {
      nativeHistoryChangesPage: typeof f.client['nativeHistoryChangesPage']
      watchSessionHistory: typeof f.client['watchSessionHistory']
    }
    vi.spyOn(native, 'watchSessionHistory').mockImplementation(async (_session, listener) => {
      observers.add(listener)
      return { source, dispose: () => { observers.delete(listener) } }
    })
    vi.spyOn(native, 'nativeHistoryChangesPage').mockImplementation(async (_session, options) => {
      const end = Number(options.through?.cursor ?? revisions.length)
      const start = Number(options.checkpoint?.cursor ?? end)
      return { hostId, agentSessionId, source, items: revisions.slice(start, end).flatMap(page => page.items),
        checkpoint: { agentSessionId, source, cursor: String(end) }, more: false }
    })
    const publish = async (body: string) => {
      await f.writeInput(body)
      const page = await f.page(false)
      await act(async () => {
        revisions.push(page)
        for (const notify of observers) notify({ agentSessionId, source, kind: 'invalidated' })
      })
      return projectSessionUserMessages({ agentSessionId, historyPage: page })
    }
    vi.spyOn(api.conversation, 'readAgentConversation').mockImplementation(f.client.readAgentConversation.bind(f.client))
    vi.spyOn(api.conversation, 'readConversationChanges').mockImplementation(f.client.readConversationChanges.bind(f.client))
    vi.spyOn(api.conversation, 'observeConversation').mockImplementation(f.client.observeConversation.bind(f.client))
    vi.spyOn(api.conversation, 'releaseConversationView').mockImplementation(f.client.releaseConversationView.bind(f.client))
    const rawHistory = vi.spyOn(api.sessions, 'historyPage')
    const waitForReading = async (check: () => void) => vi.waitFor(async () => {
      await act(async () => {})
      check()
    }, { timeout: 8000 })
    await act(async () => root.render(<ReaderActivityView {...activityReadingProps({ control: f.control })} displayState="done" />))
    await waitForReading(() => {
      expect(host.querySelector('[data-captured-reply-observation] [aria-expanded]')).not.toBeNull()
      expect(inspectConversationConsumers(f.control).consumers[0]?.watch.bound).toBe(true)
    })
    await act(async () => host.querySelector<HTMLButtonElement>('[data-captured-reply-observation] [aria-expanded]')!.click())
    const feed = host.querySelector<HTMLDivElement>('.activity-feed')!
    let height = 1000; let top = 600; const clientHeight = 400
    Object.defineProperties(feed, {
      scrollHeight: { configurable: true, get: () => height },
      clientHeight: { configurable: true, get: () => clientHeight },
      scrollTop: { configurable: true, get: () => top, set: value => { top = Math.max(0, Math.min(Number(value), height - clientHeight)) } }
    })
    feed.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, bottom: clientHeight, left: 0, right: 800, width: 800, height: clientHeight, toJSON() {} })
    const tail = feed.querySelector<HTMLElement>('[data-conversation-reading-tail]')!
    tail.getBoundingClientRect = () => ({ x: 0, y: height - top, top: height - top, bottom: height - top, left: 0, right: 800, width: 800, height: 0, toJSON() {} })
    await act(async () => feed.dispatchEvent(new Event('scroll')))
    height = 1200
    const messages = await publish('Native tail initial')
    await waitForReading(() => expect(host.textContent).toContain('Native tail initial'))
    expect(feed.scrollTop).toBe(800)
    expect(messages.map(message => message.rawId)).toEqual([f.rawId])
    expect([...host.querySelectorAll('.log-turn__body p')].map(body => body.textContent)).toEqual(['Earlier timeline turn', 'Native tail initial'])
    const id = messages[0]!.id
    const longerText = 'Native tail initial with more actual producer text'
    height = 1600
    const grown = await publish(longerText)
    await waitForReading(() => expect(host.textContent).toContain(longerText))
    expect(grown.map(message => [message.id, message.rawId])).toEqual([[id, f.rawId]])
    expect(grown[0]!.content.length).toBeGreaterThan(messages[0]!.content.length)
    console.log('SHARED_READING_NATIVE_TAIL_GROWTH', JSON.stringify({ actualBodies: [...host.querySelectorAll('.log-turn__body p')].map(body => body.textContent), sameNativeId: id, scrollTop: feed.scrollTop, scrollHeight: feed.scrollHeight, clientHeight: feed.clientHeight }))
    expect([...host.querySelectorAll('.log-turn__body p')].map(body => body.textContent)).toEqual(['Earlier timeline turn', longerText])
    expect(feed.scrollTop).toBe(1200)
    feed.scrollTop = 100
    await act(async () => feed.dispatchEvent(new Event('scroll')))
    expect(host.querySelector('.activity-feed__jump')).not.toBeNull()
    height = 2000
    const detachedText = longerText + ' while reading earlier'
    const detached = await publish(detachedText)
    await waitForReading(() => expect(host.textContent).toContain(detachedText))
    expect(detached.map(message => message.id)).toEqual([id])
    expect(feed.scrollTop).toBe(100)
    expect(host.querySelector('.activity-feed__jump')).not.toBeNull()
    expect(rawHistory).not.toHaveBeenCalled()
  })
  for (const collision of [false, true]) {
    it(`the actual Continue action includes its selected public native input without ${collision ? 'rawId source collision' : 'a missing timeline cutoff'}`, async () => {
      const f = await fixture(); const page = await f.page()
      const messages = projectSessionUserMessages({ agentSessionId: f.control.agentSessionId, historyPage: page })
      expect(messages.map(message => [message.rawId, message.author.kind])).toEqual([[f.rawId, 'unknown']])
      const timeline: AgentTimelineItem[] = [
        { id: collision ? f.rawId : 'before-native', agentSessionId: f.control.agentSessionId,
          kind: collision ? 'user_message' : 'assistant_message', source: collision ? 'user' : 'native-hook', status: 'complete',
          createdAt: 1000, updatedAt: 1000, title: 'Earlier', content: collision ? 'Earlier captured input' : 'Earlier agent answer' },
        { id: 'future-after-native', agentSessionId: f.control.agentSessionId, kind: 'assistant_message', source: 'native-hook',
          status: 'complete', createdAt: 5000, updatedAt: 5000, title: 'Future', content: 'Do not leak this future answer' }
      ]
      const onContinue = vi.fn<(prompt: string) => void>()
      const errors: string[] = []
      const capture = (event: ErrorEvent): void => { errors.push(String(event.error?.message ?? event.message)); event.preventDefault() }
      window.addEventListener('error', capture)
      try {
        await act(async () => root.render(<ActivityView sessionId={f.control.agentSessionId} items={timeline} nativeHistoryPage={page}
          capability="complete-events" displayState="done" onContinue={onContinue} />))
        for(const disclosure of host.querySelectorAll<HTMLButtonElement>('[data-captured-reply-observation] [aria-expanded=false]'))await act(async()=>disclosure.click())
        const turns = [...host.querySelectorAll<HTMLElement>('.log-turn')]
        expect(turns.map(turn => turn.querySelector('.log-turn__body p')?.textContent)).toEqual([
          collision ? 'Earlier captured input' : 'Earlier agent answer', 'Native tail initial', 'Do not leak this future answer'
        ])
        const selected = host.querySelector<HTMLElement>('[data-native-record-id] .log-turn')!
        expect(selected.dataset.speakerRole).toBe('human')
        const button = selected.querySelector<HTMLButtonElement>('.log-turn__continue')!
        expect(button.textContent).toBe('Continue from here')
        await act(async () => button.click())
        console.log('SHARED_READING_CONTINUE_NATIVE_ACTUAL', JSON.stringify({ collision, nativeStableId: messages[0]!.id,
          nativeRawId: f.rawId, timelineIds: timeline.map(item => item.id), prompts: onContinue.mock.calls, errors }))
        expect(onContinue).toHaveBeenCalledExactlyOnceWith(
          `Continue this conversation from the selected point.\n\nInput: Tool result\nPrivate native tool result\n${messages[0]!.content}`
        )
        expect(errors).toEqual([])
        expect(onContinue.mock.calls[0]![0]).not.toContain('Do not leak this future answer')
        expect(onContinue.mock.calls[0]![0]).not.toContain('User:')
      } finally {
        window.removeEventListener('error', capture)
      }
    })
  }

})


it('the original Desktop window pages retained captured records beyond the recent limit through public Core, including an oversized UTF8 record', async () => {
  const f = await fixture(), sid = f.control.agentSessionId
  const original: AgentTimelineItem[] = Array.from({ length: 720 }, (_, index) => ({ id: `captured-original:${index}`, agentSessionId: sid,
    kind: 'user_message', source: 'user', status: 'complete', title: 'Original captured input', authorHuman: true, publicContent: 'confirmed',
    content: index === 1 ? `Complete original 中🙂\n${'原文中🙂\n'.repeat(8000)}END original payload` : `Complete original ${index}`,
    createdAt: index + 1, updatedAt: index + 1 }))
  // Keep the original oversized input and both boundaries on the store API.
  // Seed ordinary intervening history in one transaction before mounting any reader.
  const append = (item: AgentTimelineItem) => f.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item })
  await append(original[0]!)
  await append(original[1]!)
  const db = new DatabaseSync(f.store.path)
  try {
    db.exec('BEGIN IMMEDIATE')
    for (const item of original.slice(2, -1)) commitCapturedMutation(db, { type: 'append', agentSessionId: sid, item })
    db.exec('COMMIT')
    rebuildCapturedOrder(db, sid)
  } finally { db.close() }
  expect((await append(original.at(-1)!)).stream.sequence).toBe(original.length)
  const snapshot = await f.client.sessionTimeline(sid), native = await f.page(false)
  expect(snapshot.items.length).toBeLessThan(original.length)
  const reads=vi.spyOn(f.client,'readAgentConversation')
  vi.spyOn(api.conversation,'readAgentConversation').mockImplementation(f.client.readAgentConversation.bind(f.client))
  vi.spyOn(api.conversation,'readConversationChanges').mockImplementation(f.client.readConversationChanges.bind(f.client))
  vi.spyOn(api.conversation,'observeConversation').mockImplementation(f.client.observeConversation.bind(f.client))
  vi.spyOn(api.conversation,'releaseConversationView').mockImplementation(f.client.releaseConversationView.bind(f.client))
  const rawReads=[vi.spyOn(api.sessions,'historyPage'),vi.spyOn(api.sessions,'readHistory'),vi.spyOn(api.sessions,'timeline')]
  await act(async () => root.render(<ReaderActivityView {...activityReadingProps({ control: f.control })} />))
  const ready = () => {
    const consumer = inspectConversationConsumers(f.control).consumers[0]
    return Boolean(host.querySelector('.log-turn[data-message-id^="captured:captured-original:"]') && consumer && !consumer.loading && !consumer.inFlight)
  }
  for(let turn=0;turn<200&&!ready();turn++)
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,10))})
  for (let turn = 0; turn < 12 && !host.querySelector('.log-turn[data-message-id="captured:captured-original:0"]'); turn++) {
    const earlier = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Earlier')
    expect(earlier, JSON.stringify({ text: host.textContent?.slice(0, 2000), rows: host.querySelectorAll('.log-turn[data-message-id]').length,
      consumer: inspectConversationConsumers(f.control).consumers })).toBeDefined()
    expect(earlier!.disabled).toBe(false)
    const before = inspectConversationConsumers(f.control).consumers[0]!.accepted!
    await act(async () => { earlier!.click(); await new Promise(resolve => setTimeout(resolve, 20)) })
    await vi.waitFor(async () => {
      await act(async () => { await Promise.resolve() })
      const consumer = inspectConversationConsumers(f.control).consumers[0]
      expect(consumer?.loading).toBe(false); expect(consumer?.inFlight).toBe(false)
      expect(consumer?.accepted).toBeTruthy()
      expect([consumer!.accepted!.id, consumer!.accepted!.revision]).not.toEqual([before.id, before.revision])
    }, { timeout: 8000 })
  }
  const rows = [...host.querySelectorAll<HTMLElement>('.log-turn[data-message-id^="captured:captured-original:"]')]
  expect(rows.map(row => row.dataset.messageId?.slice('captured:'.length))).toEqual(original.map(item => item.id))
  const large = host.querySelector<HTMLElement>('.log-turn[data-message-id="captured:captured-original:1"]')!
  const originalBody = large.querySelector<HTMLDetailsElement>('.message-disclosure')!
  await act(async () => { originalBody.open = true; originalBody.dispatchEvent(new Event('toggle')) })
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue()
  await act(async () => large.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click())
  expect(createHash('sha256').update(copy.mock.calls.at(-1)?.[0] ?? '').digest('hex')).toBe(createHash('sha256').update(original[1]!.content!).digest('hex'))
  expect(reads.mock.calls.length).toBeGreaterThan(7)
  expect(reads.mock.calls.every(([input]) => input.agentSessionId===sid && input.hostId===f.control.hostId && input.limit===100)).toBe(true)
  expect(reads.mock.calls.some(([input])=>!!input.cursor)).toBe(true)
  expect(rawReads.map(spy=>spy.mock.calls.length)).toEqual([0,0,0])
  expect((await f.store.readMetadata(sid))!.run.runId).toBe(f.control.run.runId)
}, 60000)
