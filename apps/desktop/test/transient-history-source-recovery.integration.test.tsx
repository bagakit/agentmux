import { holdSourceOpening } from '../../../packages/core/test/helpers/settled-conversation-opening.js'
// @vitest-environment happy-dom
import { act, useState } from 'react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appendFile } from 'node:fs/promises'
import { readCapturedHistoryOpening } from '../../../packages/core/src/captured-history.js'
import { connectHostedAgentMux } from '../../../packages/core/src/hosted-client.js'
import { AgentMuxHostedRuntimeService } from '../../../packages/core/src/hosted-runtime-service.js'
import { hostedTestOwner } from '../../../packages/core/test/helpers/hosted-runtime-port.js'
import { historyRow, transientHistoryFixture } from '../../../packages/core/test/helpers/transient-history-fixture.js'
import { jsonl } from '../../../packages/core/test/fixtures/native-history-session.js'
import type { AgentProvider } from '../../../packages/core/src/agent-provider.js'
import type { AgentMuxHostedRpcPort, AgentMuxHostedStreamInitial, AgentMuxHostedStreamMethod } from '../../../packages/core/src/hosted-client-contract.js'
import { waitForConversation as waitOriginal } from './helpers/wait-for-conversation'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { activityReadingProps } from './helpers/activity-reading-props'
import { api } from '../src/renderer/src/lib/api'
import { inspectConversationConsumers } from '../src/renderer/src/lib/conversation-consumer-observation'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import type { ConversationRevealRequest } from '../src/renderer/src/lib/mailbox-message-navigation'
import { useConversationView } from '@agentmux/client-ui/use-conversation-view'

vi.setConfig({ testTimeout: 30_000 })
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
})
const natives: Array<Awaited<ReturnType<typeof transientHistoryFixture>>> = []
afterEach(async () => { for (const native of natives.splice(0)) await native.close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function hasNativeHistoryPage(provider: AgentProvider): provider is AgentProvider & Required<Pick<AgentProvider, 'readSessionHistoryPage'>> {
  return typeof provider.readSessionHistoryPage === 'function'
}

function delayDiscovery() {
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  return { release, hold(native: Awaited<ReturnType<typeof transientHistoryFixture>>) {
    const discover = native.discover.getMockImplementation()!
    native.discover.mockImplementationOnce(async (...args) => { await delayed; return discover(...args) })
  } }
}

type RetainedControl = { hostId: string; agentSessionId: string; kind: 'agent'; run: { runId: string } }
async function fixture(options: { currentFirst?: boolean; capturedOnly?: boolean; beforeRender?(native: Awaited<ReturnType<typeof transientHistoryFixture>>): Promise<void> | void;
  render?(control: RetainedControl): ReactNode } = {}) {
  const native = await transientHistoryFixture({ ...(options.capturedOnly ? { capturedOnly: true } : {}) }), core = native.client
  await options.beforeRender?.(native)
  const originalSessions = await native.store.loadMetadata()
  natives.push(native)
  const service = new AgentMuxHostedRuntimeService(core, native.storePath, () => hostedTestOwner(core))
  const rpc = {
    call: async (method: string, params: unknown, context?: { signal?: AbortSignal }) =>
      JSON.parse(JSON.stringify(await service.call(method, JSON.parse(JSON.stringify(params)), context))),
    subscribe: async (method: string, params: unknown, handlers: Parameters<AgentMuxHostedRpcPort['subscribe']>[2]) => {
      const subscription = await service.subscribe(method, JSON.parse(JSON.stringify(params)), event => handlers.onEvent(event),
        handlers.signal ? { signal: handlers.signal } : {})
      try { handlers.onInitial(subscription.initial as AgentMuxHostedStreamInitial<AgentMuxHostedStreamMethod>); await subscription.start?.() }
      catch (error) { await subscription.dispose(); throw error }
      return { dispose: async () => { await subscription.dispose() } }
    }
  } as AgentMuxHostedRpcPort
  const client = await connectHostedAgentMux({ rpc })
  const control = { hostId: 'local', agentSessionId: native.retained.agentSessionId, kind: 'agent' as const, run: native.retained.run }
  const bridgeCloses: Array<() => unknown | Promise<unknown>> = []
  await desktopConversationReadBridge({ root: native.root, client }, bridgeCloses)
  const currentWatch = vi.spyOn(core, 'observeConversation')
  if (options.currentFirst) {
    // Another original source consumer can already hold the current unsaved
    // binding before Activity mounts. Seed that real lease without gating its read.
    const active = await core.observeSessionHistory(native.retained.agentSessionId, () => {})
    bridgeCloses.push(() => active.dispose())
  }
  const provider = core.providers.get('claude')
  if (!hasNativeHistoryPage(provider)) throw new Error('The original built-in Provider must own native history page reading')
  const historyPage = vi.spyOn(provider, 'readSessionHistoryPage')
  const { ActivityView } = await import('../src/renderer/src/components/ActivityView')
  const { createClientUiRoot } = await import('./helpers/client-ui-render')
  const reading = () => inspectConversationConsumers(control).consumers[0]
  const host = document.createElement('div'); document.body.append(host); const root = createClientUiRoot(host)
  await act(async () => root.render(options.render ? options.render(control) : <ActivityView {...activityReadingProps({ control })} displayState="done" />))
  return { ...native, originalSessions, core, client, control, service, host, currentWatch, historyPage, reading,
    close: async () => { await act(async () => root.unmount()); host.remove(); for (const close of bridgeCloses.reverse()) await close(); await client.dispose(); await service.dispose() }
  }
}

it.each(['metadata', 'witness'] as const)('recovers the mounted original reader after a real Core transient-binding %s failure through Hosted and SDK', async kind => {
  const f = await fixture({ currentFirst: true })
  try {
    await waitOriginal(() => expect(f.host.querySelector('[data-native-record-id="original"]')).not.toBeNull())
    await waitOriginal(() => expect(f.reading()).toMatchObject({ dirty: false, inFlight: false, watch: { bound: true, closed: false } }))
    const original = f.host.querySelector('[data-native-record-id="original"]')!
    expect(f.reading()?.accepted?.scope.sources).toContainEqual({ kind: 'native', ...f.source })
    const range = document.createRange(); range.selectNodeContents(original)
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
    const reads = f.historyPage.mock.calls.length, unavailable = f.reading()!.watch.unavailable
    expect(reads).toBeGreaterThan(0)
    expect(f.historyPage.mock.calls.every(([input]) => input.source.providerId === f.source.providerId &&
      input.source.nativeSessionId === f.source.nativeSessionId)).toBe(true)
    await act(async () => { f.fail(kind); f.invalidate() })
    await waitOriginal(() => expect(f.reading()?.observationError).toMatchObject({
      message: expect.stringContaining(kind === 'metadata' ? 'metadata read EIO' : 'witness is busy') }))
    expect(f.reading()?.watch.unavailable).toBe(unavailable + 1)
    expect(f.released).not.toHaveBeenCalled(); expect(f.historyPage).toHaveBeenCalledTimes(reads)
    expect(f.host.querySelector('[data-native-record-id="original"]')).toBe(original)
    expect(f.input).not.toHaveBeenCalled()
    await expect(f.client.writeAgent({ agentSessionId: f.control.agentSessionId, expectedRun: f.control.run, source: 'user', data: 'x' }))
      .resolves.toMatchObject({ appliedByteRange: { startByte: 0, endByte: 1 } })
    expect(f.input).toHaveBeenCalledOnce()
    await f.append()
    await act(async () => { f.invalidate(); await new Promise(resolve => setTimeout(resolve, 100)) })
    await waitOriginal(() => expect(f.host.querySelector('[data-native-record-id="later"]')?.textContent).toContain('later native reply'))
    expect(f.reading()?.observationError).toBeNull()
    expect(f.host.querySelector('[data-native-record-id="original"]')).toBe(original)
    expect(range.startContainer).toBe(original)
    expect(f.observe).toHaveBeenCalledOnce(); expect(f.discover).toHaveBeenCalledOnce()
    expect(f.released).not.toHaveBeenCalled(); expect(f.input).toHaveBeenCalledOnce()
    expect(f.core.agentSession(f.control.agentSessionId).run).toEqual(f.control.run)
    expect(f.core.agentSession(f.control.agentSessionId).nativeHandle?.sessionId).toBe('retained-old')
    expect(await f.store.loadMetadata()).toEqual(f.originalSessions)
  } finally { await f.close() }
})

it('the first mounted current reader hands its original no-view watch to its accepted view with one physical native observation', async () => {
  const f = await fixture({ currentFirst: true })
  try {
    await waitOriginal(() => expect(f.host.querySelector('[data-native-record-id="original"]')).not.toBeNull())
    await waitOriginal(() => expect(f.reading()?.watch).toMatchObject({ binding: false, bound: true, closed: false }))
    expect(f.reading()?.accepted?.scope.sources).toContainEqual({ kind: 'native', ...f.source })
    expect(f.currentWatch.mock.calls).toHaveLength(2)
    expect(f.currentWatch.mock.calls[0]![0]).toEqual({ hostId: 'local', agentSessionId: f.control.agentSessionId, inputProjection: 'committed' })
    expect(f.currentWatch.mock.calls[1]![0]).toMatchObject({ hostId: 'local', agentSessionId: f.control.agentSessionId, view: expect.any(String) })
    expect(f.observe).toHaveBeenCalledOnce(); expect(f.discover).toHaveBeenCalledOnce()
    expect(f.released).not.toHaveBeenCalled(); expect(f.input).not.toHaveBeenCalled()
    expect(f.core.agentSession(f.control.agentSessionId).run).toEqual(f.control.run)
    expect(f.core.agentSession(f.control.agentSessionId).nativeHandle?.sessionId).toBe('retained-old')
    expect(await f.store.loadMetadata()).toEqual(f.originalSessions)
  } finally { await f.close() }
  expect(f.released).toHaveBeenCalledOnce()
})

it('keeps the accepted saved frame live when current discovery finishes on another native source and switches only through explicit Current', async () => {
  const delayed = delayDiscovery()
  const f = await fixture({ beforeRender: delayed.hold })
  try {
    await waitOriginal(() => { expect(f.discover).toHaveBeenCalledOnce(); expect(f.host.querySelector('[data-native-record-id="old"]')).not.toBeNull() })
    const saved = f.host.querySelector('[data-native-record-id="old"]')!
    const accepted = f.reading()!.accepted!
    expect(f.reading()?.accepted?.scope.sources).toContainEqual({ kind: 'native', providerId: 'claude', nativeSessionId: 'retained-old' })
    expect(saved.isConnected).toBe(true)
    expect(f.host.querySelector('[data-native-record-id="original"]')).toBeNull()
    await act(async () => delayed.release())
    await waitOriginal(() => expect(f.reading()?.observationError?.code).toBe('AGENT_SESSION_HISTORY_SOURCE_CHANGED'))
    await waitOriginal(() => expect(f.released).toHaveBeenCalledOnce())
    const watched = f.observe.mock.calls.map(([context]) => context.source.nativeSessionId)
    expect(watched).toEqual(['retained-old', 'native-main'])
    expect(f.discover).toHaveBeenCalledOnce()
    expect(f.reading()?.accepted?.id).toBe(accepted.id)
    const old = f.retained.nativeHandle
    if (old?.kind !== 'provider' || !old.transcriptPath) throw new Error('The fixture requires the original saved transcript')
    await appendFile(old.transcriptPath, jsonl([{ ...historyRow('old-later'), sessionId: old.sessionId }]))
    const [oldWatch] = f.observe.mock.calls[0]!
    await act(async () => oldWatch.onChange({ kind: 'invalidated', source: oldWatch.source }))
    await waitOriginal(() => expect(f.host.querySelector('[data-native-record-id="old-later"]')).not.toBeNull())
    expect(saved.isConnected).toBe(true)
    expect(f.reading()?.accepted?.id).toBe(accepted.id)
    expect(f.reading()?.observationError?.code).toBe('AGENT_SESSION_HISTORY_SOURCE_CHANGED')
    expect(f.released).toHaveBeenCalledOnce()
    const sourceAction = f.host.querySelector<HTMLButtonElement>('button[aria-label="Open current source"]')
    expect(sourceAction).not.toBeNull()
    expect(sourceAction?.disabled).toBe(false)
    await act(async () => sourceAction!.click())
    await waitOriginal(() => expect(f.host.querySelector('[data-native-record-id="original"]')).not.toBeNull())
    await waitOriginal(() => expect(f.reading()?.observationError).toBeNull())
    const original = f.host.querySelector('[data-native-record-id="original"]')!
    expect(f.reading()?.accepted?.scope.sources).toContainEqual({ kind: 'native', ...f.source })
    expect(f.host.querySelector('[data-native-record-id="old"]')).toBeNull()
    expect(f.observe).toHaveBeenCalledTimes(3); expect(f.discover).toHaveBeenCalledTimes(2)
    expect(f.released).toHaveBeenCalledTimes(2)
    const range = document.createRange(); range.selectNodeContents(original)
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
    await f.append()
    await act(async () => { f.invalidate(); await new Promise(resolve => setTimeout(resolve, 100)) })
    await waitOriginal(() => expect(f.host.querySelector('[data-native-record-id="later"]')?.textContent).toContain('later native reply'))
    expect(f.host.querySelector('[data-native-record-id="original"]')).toBe(original)
    expect(range.startContainer).toBe(original)
    await expect(f.client.writeAgent({ agentSessionId: f.control.agentSessionId, expectedRun: f.control.run, source: 'user', data: 'x' }))
      .resolves.toMatchObject({ appliedByteRange: { startByte: 0, endByte: 1 } })
    expect(f.input).toHaveBeenCalledOnce()
    expect(f.core.agentSession(f.control.agentSessionId).run).toEqual(f.control.run)
    expect(f.core.agentSession(f.control.agentSessionId).nativeHandle?.sessionId).toBe('retained-old')
    expect(await f.store.loadMetadata()).toEqual(f.originalSessions)
  } finally { delayed.release(); window.getSelection()?.removeAllRanges(); await f.close() }
})

it.each([false, true])('shows original captured records before native discovery and respects an intervening Earlier action (%s)', async navigate => {
  const delayed = delayDiscovery(), count = navigate ? 102 : 1
  let releaseNewWatch!: () => void, newWatchOpening = false
  const delayedNewWatch = new Promise<void>(resolve => { releaseNewWatch = resolve })
  const f = await fixture({ capturedOnly: true, beforeRender: async native => {
    delayed.hold(native)
    for (let index = 0; index < count; index++) {
      const agentSessionId = native.retained.agentSessionId, content = `Original captured answer ${index}`
      // Attributed replies bracket the page boundary. Unattributed Hook snapshots share a disclosure.
      const reply = index === 0 || index === count - 1
      await native.store.applyTimelineMutation({ type: 'append', agentSessionId, item: { id: `captured-${index}`, agentSessionId,
        ...(reply ? { authorAgentSessionId: agentSessionId } : {}),
        kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Original captured reply', content, createdAt: index + 1, updatedAt: index + 1 } })
    }
  } })
  try {
    const replyBody = (index: number) => f.host.querySelector(`[data-message-id="captured-${index}"] .log-turn__body`)
    await waitOriginal(() => {
      expect(f.discover).toHaveBeenCalledOnce()
      expect(replyBody(count - 1)?.textContent).toContain(`Original captured answer ${count - 1}`)
    })
    expect(replyBody(count - 1)?.closest('[hidden],[inert]')).toBeNull()
    const seed = f.reading()!.accepted!
    expect(seed.scope.sources).toContainEqual({ kind: 'native-unavailable', providerId: f.source.providerId })
    expect(seed.scope.sources.some(source => source.kind === 'native')).toBe(false)
    expect(f.host.querySelector('[data-native-record-id="original"]')).toBeNull()
    if (navigate) {
      const snapshots = f.host.querySelector<HTMLButtonElement>('[data-conversation-reply-snapshot-summary]')!
      expect(snapshots.getAttribute('aria-expanded')).toBe('false')
      expect(replyBody(100)).toBeNull()
      expect(replyBody(0)).toBeNull()
      const earlier = [...f.host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Earlier')
      expect(earlier).toBeDefined()
      await act(async () => earlier!.click())
      await waitOriginal(() => expect(replyBody(0)?.textContent).toContain('Original captured answer 0'))
      expect(replyBody(0)?.closest('[hidden],[inert]')).toBeNull()
      await act(async () => snapshots.click())
      const original = f.host.querySelector<HTMLButtonElement>('[data-captured-reply-observation="captured-100"] button')!
      expect(original.closest('[hidden],[inert]')).toBeNull()
      await act(async () => original.click())
      expect(replyBody(100)?.textContent).toContain('Original captured answer 100')
      expect(replyBody(101)?.textContent).toContain('Original captured answer 101')
    } else {
      const observe = vi.mocked(api.conversation.observeConversation), original = observe.getMockImplementation()!
      observe.mockImplementation(async (...args) => {
        const handle = await original(...args)
        if (args[0].view && handle.scope.sources.some(source => source.kind === 'native' && source.nativeSessionId === f.source.nativeSessionId)) {
          newWatchOpening = true
          await delayedNewWatch
        }
        return handle
      })
    }
    await act(async () => delayed.release())
    if (navigate) {
      await waitOriginal(() => expect(f.reading()?.observationError?.code).toBe('AGENT_SESSION_HISTORY_SOURCE_CHANGED'))
      expect(f.reading()?.accepted?.id).toBe(seed.id)
      expect(f.host.querySelector('[data-native-record-id="original"]')).toBeNull()
    } else {
      await waitOriginal(() => { expect(newWatchOpening).toBe(true); expect(f.host.querySelector('[data-native-record-id="original"]')).not.toBeNull() })
      expect(f.reading()?.loading).toBe(false)
      expect(f.reading()?.watch.binding).toBe(true)
      expect(f.reading()?.accepted?.scope.sources).toContainEqual({ kind: 'native', ...f.source })
      expect(f.host.textContent).toContain('Original captured answer 0')
      expect(f.observe).toHaveBeenCalledOnce()
      expect(f.released).not.toHaveBeenCalled()
      const liveFrame = f.reading()!.accepted!.id
      await f.append()
      await act(async () => f.invalidate())
      await act(async () => releaseNewWatch())
      await waitOriginal(() => expect(f.host.querySelector('[data-native-record-id="later"]')).not.toBeNull())
      expect(f.reading()?.accepted?.id).toBe(liveFrame)
    }
    expect(f.core.agentSession(f.control.agentSessionId).run).toEqual(f.control.run)
    expect(f.core.agentSession(f.control.agentSessionId).nativeHandle).toBeUndefined()
    expect(await f.store.loadMetadata()).toEqual(f.originalSessions)
    expect(f.input).not.toHaveBeenCalled()
  } finally { delayed.release(); releaseNewWatch(); await f.close() }
})

it('a late native discovery cannot replace activated Earlier after it takes over an original captured page', async () => {
  let current!: ReturnType<typeof useConversationView>
  let receipt: ReturnType<typeof current.readDirection> = null
  function MountedReader({ control }: { control: RetainedControl }) {
    current = useConversationView(api.conversation, control, true, { identity: control.run.runId })
    return <>{current.reading?.captured.items.map(item => <p key={item.id}>{item.content}</p>)}
      <button onClick={() => { receipt = current.snapshot ? current.readDirection('older', current.snapshot) : null }}>Earlier</button>
      <button onClick={() => { void current.refresh() }}>Current</button></>
  }
  const delayed = delayDiscovery()
  const f = await fixture({ capturedOnly: true, render: control => <MountedReader control={control} />, beforeRender: async native => {
    delayed.hold(native)
    for (let index = 0; index < 105; index++) {
      const agentSessionId = native.retained.agentSessionId
      await native.store.applyTimelineMutation({ type: 'append', agentSessionId, item: { id: `held-captured-${index}`, agentSessionId,
        kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Captured original', content: `Captured original (${index})`,
        createdAt: index + 1, updatedAt: index + 1 } })
    }
  } })
  const inspect = vi.mocked(api.conversation.readAgentConversation), read = inspect.getMockImplementation()!
  let releaseEarlier!: () => void, earlierSignal: AbortSignal | undefined
  const held = new Promise<void>(resolve => { releaseEarlier = resolve })
  inspect.mockImplementation(async (...args) => {
    const page = await read(...args)
    if (args[0].preserveCurrent && page.window.complete) { earlierSignal = args[1]?.signal; await held }
    return page
  })
  try {
    await waitOriginal(() => {
      expect(f.discover).toHaveBeenCalledOnce()
      expect(current.inspect()).toMatchObject({ dirty: false, inFlight: false, watch: { bound: true } })
      expect(f.host.textContent).toContain('Captured original (104)')
    })
    const opened = current.snapshot!
    expect(opened.scope.sources.some(source => source.kind === 'native')).toBe(false)
    expect(opened.window.navigation.older).toBeTruthy()
    await act(async () => { void current.earlier(100, { preserveCurrent: true, background: true }) })
    await waitOriginal(() => expect(earlierSignal).toBeDefined())
    const issued = inspect.mock.calls.length
    const [earlier, latest] = f.host.querySelectorAll('button')
    await act(async () => earlier!.click())
    expect(receipt).not.toBeNull()
    expect(inspect.mock.calls).toHaveLength(issued)
    await act(async () => delayed.release())
    await waitOriginal(() => expect(current.observationError).toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' }))
    expect(earlierSignal!.aborted).toBe(false)
    expect(current.snapshot).toBe(opened)
    expect(f.historyPage).not.toHaveBeenCalled()
    expect(inspect.mock.calls).toHaveLength(issued)
    await act(async () => releaseEarlier())
    const completed = await receipt!
    expect(completed?.snapshot?.window.id).toBe(opened.window.id)
    expect(completed?.snapshot?.scope).toEqual(opened.scope)
    await waitOriginal(() => expect(f.host.textContent).toContain('Captured original (0)'))
    await act(async () => latest!.click())
    await waitOriginal(() => expect(current.snapshot?.scope.sources).toContainEqual({ kind: 'native', ...f.source }))
    expect(current.snapshot?.window.id).not.toBe(opened.window.id)
    expect(f.historyPage).toHaveBeenCalled()
    expect(f.input).not.toHaveBeenCalled()
    expect(await f.store.loadMetadata()).toEqual(f.originalSessions)
  } finally { delayed.release(); releaseEarlier(); await f.close() }
})

it.each(['captured', 'native'] as const)('Activity keeps the first original selected while the exact %s opening joins it', async held => {
  const discovery = delayDiscovery(), entered = holdSourceOpening(), resume = holdSourceOpening()
  const block = <A extends unknown[], T>(read: (...args: A) => Promise<T>) => async (...args: A) => {
    entered.resolve(); await resume.promise; return await read(...args)
  }
  const f = await fixture({ beforeRender: async native => {
    discovery.hold(native)
    const agentSessionId = native.retained.agentSessionId
    await native.store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
      id: 'captured-original', agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete',
      title: 'Captured original', content: 'Independent captured answer', createdAt: 1, updatedAt: 1 } })
    const provider = native.client.providers.get('claude')
    if (!hasNativeHistoryPage(provider)) throw Error('The built-in provider must supply this original page')
    if (held === 'captured') {
      const read = native.store[readCapturedHistoryOpening].bind(native.store)
      vi.spyOn(native.store, readCapturedHistoryOpening).mockImplementationOnce(block(read))
    } else {
      const read = provider.readSessionHistoryPage!.bind(provider)
      vi.spyOn(provider, 'readSessionHistoryPage').mockImplementationOnce(block(read))
    }
  } })
  try {
    await entered.promise
    const early = held === 'captured' ? 'old native reply remains readable.' : 'Independent captured answer'
    const later = held === 'captured' ? 'Independent captured answer' : 'old native reply remains readable.'
    await waitOriginal(() => expect(f.host.textContent).toContain(early))
    expect(f.host.textContent).not.toContain(later)
    const selected = [...f.host.querySelectorAll('*')].find(element => element.childElementCount === 0 && element.textContent === early)!
    const range = document.createRange(); range.selectNodeContents(selected)
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
    const initial = f.reading()!.accepted!
    await act(async () => resume.resolve())
    await waitOriginal(() => expect(f.host.textContent).toContain(later))
    expect(f.reading()!.accepted!.id).toBe(initial.id)
    expect(selected.isConnected).toBe(true)
    expect(range.startContainer).toBe(selected)
    expect(f.core.agentSession(f.control.agentSessionId).run).toEqual(f.control.run)
  } finally { resume.resolve(); discovery.release(); window.getSelection()?.removeAllRanges(); await f.close() }
})

it.each([false, true])('Activity returns from a historical record to the selected native latest with captured epoch confirmed: %s', async confirmed => {
  const resume = holdSourceOpening(), deliverPreparation = holdSourceOpening()
  const { ActivityView } = await import('../src/renderer/src/components/ActivityView')
  let locate!: (request: ConversationRevealRequest | null) => void
  function Reader({ control }: { control: RetainedControl }) {
    const [request, setRequest] = useState<ConversationRevealRequest | null>(null)
    locate = setRequest
    return <ActivityView {...activityReadingProps({ control })} displayState="done" revealRequest={request} />
  }
  const f = await fixture({ currentFirst: true, render: control => <Reader control={control} />, beforeRender: async native => {
    await appendFile(native.path, jsonl(Array.from({ length: 1201 }, (_, i) => historyRow('preceding-' + i))))
  } })
  try {
    await waitOriginal(() => expect(f.host.querySelector('[data-native-record-id="preceding-1200"]')).not.toBeNull())
    await waitOriginal(() => expect(f.reading()).toMatchObject({ inFlight: false, dirty: false, watch: { bound: true } }))
    expect(f.host.querySelector('[data-native-record-id="original"]')).toBeNull()
    const record = { hostId: 'local', agentSessionId: f.control.agentSessionId, source: { kind: 'native' as const, ...f.source, recordId: 'original' } }
    const inspect = vi.mocked(api.conversation.readAgentConversation), read = inspect.getMockImplementation()!
    let preparationSignal: AbortSignal | undefined
    inspect.mockImplementation(async (...args) => {
      const [input, options] = args
      const page = await read(...args)
      if (input.background && input.retainLatest && !input.cursor && input.nativeSource?.nativeSessionId === f.source.nativeSessionId) {
        // Hold delivery of the real background page after Core opened its sources.
        // The captured opening measured below then belongs to the explicit return.
        preparationSignal = options?.signal
        await deliverPreparation.promise
      }
      return page
    })
    // A native location can be read even when its peer cannot supply a cut.
    // If it did supply a cut, returning must verify that epoch before switching.
    if (!confirmed) vi.spyOn(f.store, 'readCapturedHistory')
      .mockRejectedValueOnce(new Error('Captured history unavailable during native location'))
    await act(async () => locate({ generation: 1, record, signal: new AbortController().signal,
      sourceKey: conversationMessageSourceKey(record.agentSessionId, record.source)!, isCurrent: () => true, present: () => true, complete() {} }))
    await waitOriginal(() => expect(f.host.querySelector('[data-native-record-id="original"]')).not.toBeNull(), 25_000)
    await waitOriginal(() => expect(f.host.querySelector('button[data-message-tool-control="jump-to-latest"]')).not.toBeNull())
    await waitOriginal(() => expect(preparationSignal?.aborted).toBe(false))
    const prior = f.reading()!.accepted!
    const source = prior.scope.sources.find(value => value.kind === 'captured')
    const epoch = source?.kind === 'captured' ? source.epoch : undefined
    expect(Boolean(epoch)).toBe(confirmed)
    const captured = f.store[readCapturedHistoryOpening].bind(f.store)
    const opening = vi.spyOn(f.store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => {
      await resume.promise; return await captured(...args)
    })
    await f.append('actual-latest')
    const latest = f.host.querySelector<HTMLButtonElement>('button[data-message-tool-control="jump-to-latest"]')
    expect(latest).not.toBeNull()
    const beforeReturn = inspect.mock.calls.length
    const preparations = inspect.mock.calls.filter(([input]) => input.background && input.retainLatest && !input.cursor)
    expect(preparations.map(([input]) => input)).toEqual([
      expect.objectContaining({ hostId: 'local', agentSessionId: f.control.agentSessionId, nativeSource: f.source })
    ])
    // Record location focuses the original message. Move focus to the return control
    // before activating it, as a keyboard reader would, so that message may leave.
    await act(async () => { latest!.focus(); latest!.click() })
    await waitOriginal(() => {
      expect(preparationSignal?.aborted).toBe(true)
      expect(opening).toHaveBeenCalledOnce()
    })
    await act(async () => deliverPreparation.resolve())
    const latestRecord = () => f.host.querySelector('[data-native-record-id="actual-latest"]')
    if (confirmed) {
      await waitOriginal(() => expect(inspect.mock.calls.slice(beforeReturn).some(([input]) => input.cursor)).toBe(true))
      expect(f.reading()!.accepted!.id).toBe(prior.id)
      expect(f.host.querySelector('[data-native-record-id="original"]')).not.toBeNull()
      expect(latestRecord()).toBeNull()
      await act(async () => resume.resolve())
    }
    await waitOriginal(() => expect(latestRecord()).not.toBeNull())
    const originalLatestNode = latestRecord()
    const first = f.reading()!.accepted!
    expect(first.id).not.toBe(prior.id)
    expect(first.scope.sources).toContainEqual({ kind: 'native', ...f.source })
    if (confirmed) expect(first.scope.sources).toContainEqual({ kind: 'captured', epoch })
    else expect(first.scope.sources).not.toContainEqual(expect.objectContaining({ kind: 'captured', epoch: expect.any(String) }))
    const explicitOpenings = inspect.mock.calls.slice(beforeReturn).map(([input]) => input)
      .filter(input => !input.background && !input.cursor && !input.view)
    expect(explicitOpenings).toEqual([expect.objectContaining({ hostId: 'local', agentSessionId: f.control.agentSessionId, nativeSource: f.source })])
    await act(async () => resume.resolve())
    await waitOriginal(() => expect(f.reading()!.accepted!.scope.sources).toContainEqual(expect.objectContaining({ kind: 'captured', epoch: expect.any(String) })))
    expect(f.reading()!.accepted!.id).toBe(first.id)
    expect(latestRecord()).toBe(originalLatestNode)
    expect(opening).toHaveBeenCalledOnce()
    expect(f.core.agentSession(f.control.agentSessionId).run).toEqual(f.control.run)
  } finally { deliverPreparation.resolve(); resume.resolve(); await f.close() }
})
