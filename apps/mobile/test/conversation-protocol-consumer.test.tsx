import { readDeviceWorkface } from './read-device-workface'
// @vitest-environment node
import './device-locks'
import { act } from 'react'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, mkdir, writeFile, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Window } from 'happy-dom'
import type { AgentMuxInteractionRequest, AgentMuxInteractionResponse, AgentMuxInteractionOperationReceipt, AgentProvider, AgentProviderSessionHistoryObservation, AgentSessionHistoryPage, AgentTimelineItem } from '@agentmux/core'
import { requestRelativeConversationView } from '@agentmux/core/conversation'
import { AgentMuxError } from '../../../packages/core/src/errors'
import { loadAgentSessions } from '../../../packages/core/src/agent-session-store'
import { AgentMuxHostedRuntimeService } from '../../../packages/core/src/hosted-runtime-service'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { connectHostedAgentMux } from '../../../packages/core/src/hosted-client'
import { AgentTerminalScreen } from '../../../packages/core/src/agent-terminal-screen'
import * as nativeProcess from '../../../packages/core/src/agent-native-process'
import type { DurableAgentMuxMessageQueue } from '../../../packages/core/src/agent-global-message-queue'
import { interactionOperationHook, OPERATION_SESSION_ID, OPERATION_RUN_ID } from '../../../packages/core/test/fixtures/interaction-operation-hook'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner'
import type { AgentMuxClient } from '../../../packages/core/src/client'
import type { AgentMuxAcpBinding } from '../../../packages/core/src/acp-adapter'
import { connectedClient, permission, completeNativeRequest, AGENT_SESSION_ID as sid, RUN_ID } from '../../../packages/core/test/fixtures/interaction-client'
import { hostedTestOwner } from '../../../packages/core/test/helpers/hosted-runtime-port'
import { createLocalDrafts } from '../src/conversation/local-drafts'
import { questionReplyKey } from '@agentmux/client-ui/conversation-question-reply'
import { createBrowserPlatform } from '../src/platform/browser'
import { getDeviceWorkface, emptyDeviceWorkface, DEVICE_WORKFACE_KEY } from '../src/recovery/device-workface'
import { button, click, deferred, editor, mount, mounted, paste, waitForElement } from './conversation-fixture'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { fixtureEpoch as _historyTailFixtureEpoch } from '../../../test/fixture-values.mjs'

// Preserve Node's real HTTP/streams/AbortSignal primitives while mounting the original UI.
const browser = new Window({ url: 'http://mobile.test/' })
for (const name of ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Text', 'HTMLInputElement',
  'HTMLTextAreaElement', 'HTMLButtonElement', 'HTMLDivElement', 'HTMLImageElement', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent',
  'FocusEvent', 'PointerEvent', 'NodeFilter', 'MutationObserver', 'ResizeObserver', 'DOMRect', 'Range', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  vi.stubGlobal(name, name === 'window' ? browser : (browser as unknown as Record<string, unknown>)[name])
}
// The shared menu binds its document-aware layout effect at module evaluation.
const { MobileConversationHeaderFixture: MobileConversationSurface } = await import('./conversation-header-fixture')
afterAll(() => { browser.close(); vi.unstubAllGlobals() })

const closes: Array<() => Promise<void>> = []
const source = { providerId: 'codex', nativeSessionId: 'mobile-original-native' }
const question = { id: 'exact-async-record', turnId: 'exact-async-turn', kind: 'assistant-message' as const,
  contentParts: [{ kind: 'text' as const, text: 'Original asynchronous question' }],
  questionRequest: { delivery: 'async' as const, questions: [{ id: 'exact-async-question', prompt: 'Keep this original work?', options: [{ id: 'keep', label: 'Keep original' }], acceptsText: true }] } }
const page = (): AgentSessionHistoryPage => ({ agentSessionId: sid, source, items: [question], nextCursor: 'original-older-window' })
const saved = () => readDeviceWorkface().conversation
beforeEach(async () => { localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()) })
afterEach(async () => {
  for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
  for (const close of closes.splice(0).reverse()) await close()
  vi.restoreAllMocks(); vi.unstubAllEnvs()
})
async function unmount(element: HTMLElement) {
  const index = mounted.findIndex(view => view.element === element), view = mounted.splice(index, 1)[0]!
  await act(async () => view.root.unmount()); element.remove()
}

async function authenticatedConsumer(core: AgentMuxClient, root: string, agentSessionId: string, runtimeId = 'original-runtime') {
  const hosted = new AgentMuxHostedRuntimeService(core, null, () => ({ ...hostedTestOwner(core), runtimeId, ownerInstanceId: runtimeId + '-owner' }))
  closes.push(() => hosted.dispose())
  const authenticated: string[] = [], device = { hostId: 'local', deviceId: 'approved-mobile-device', name: 'Controlled Mobile' }
  const server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'),
    coreClients: () => [{ hostId: 'local', client: core }], hostedRuntime: () => hosted,
    operationSource: context => context.principal?.id === device.deviceId ? device : undefined,
    http: { host: '127.0.0.1', port: 0, authorize(request) {
      if (request.headers.get('authorization') !== 'Bearer private-mobile-token') return null
      authenticated.push(device.deviceId)
      return { principal: { kind: 'device', id: device.deviceId }, assertCurrent() {
        expect(request.headers.get('authorization')).toBe('Bearer private-mobile-token')
      } }
    } } })
  await server.start(); closes.push(() => server.stop())
  const url = `http://127.0.0.1:${server.httpAddress!.port}/`
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'http', url, token: 'private-mobile-token' } })
  closes.push(() => rpc.dispose())
  const client = await connectHostedAgentMux({ rpc }); closes.push(() => client.dispose())
  const openTerminal = vi.fn()
  const surface = (onStatusChange?: Parameters<typeof MobileConversationSurface>[0]['onStatusChange']) => <MobileConversationSurface onStatusChange={onStatusChange} client={client} agentSessionId={agentSessionId} connection={{ state: 'connected', message: 'Authenticated original Host' }} platform={createBrowserPlatform()} onShowTerminal={openTerminal} />
  return { client, rpc, url, authenticated, device, openTerminal, surface }
}

/** Actual authenticated HTTP/JSON-RPC, Hosted codec/service and original Core owners.
 * Provider history/input/target witnesses, screen reads and ctxmux transport are controlled leaves.
 * Receipt-loss cases drop the consumer callback after actual original Core acceptance.
 * This is neither vendor Native qualification nor a physical mobile-device assertion. */
async function authenticatedFixture(request?: AgentMuxInteractionRequest, retainedResponse?: AgentMuxInteractionResponse) {
  const root = await mkdtemp(join(tmpdir(), 'mobile-conversation-protocol-'))
  closes.push(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', join(root, 'runtime'))
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(root, 'state'))
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'messages.ndjson'))
  const providerId = request ? 'claude' : 'codex', fixtureSource = { ...source, providerId }
  const h = await connectedClient(request, providerId, source.nativeSessionId)
  const queue = (h.client as unknown as { messageQueue: DurableAgentMuxMessageQueue }).messageQueue
  const journalReads = new Set<Promise<unknown>>()
  const messageChanges = queue.messageChanges.bind(queue)
  vi.spyOn(queue, 'messageChanges').mockImplementation((...args) => {
    const pending = messageChanges(...args)
    journalReads.add(pending)
    const settled = () => { journalReads.delete(pending) }
    void pending.then(settled, settled)
    return pending
  })
  closes.push(async () => {
    await h.client.dispose()
    // Disposing subscriptions stops future reads; their original opening I/O may still settle.
    while (journalReads.size) await Promise.allSettled([...journalReads])
  })
  const stored = (await loadAgentSessions(h.store))[0]!
  const retainedInput = request && retainedResponse ? { agentSessionId: sid, expectedRun: { runId: RUN_ID },
    operationId: 'retained-original-' + request.id, expectedRequest: stored.pendingInteraction!.request, response: retainedResponse } : undefined
  if (retainedInput) {
    // A historical Core response receipt is a controlled stored fact, not a new
    // native-hook reply channel or proof of vendor adoption. Current replies remain manual.
    const current = stored
    await h.store.compareAndSwapMetadata(current, { ...current, pendingInteraction: { ...current.pendingInteraction!,
      response: { value: retainedInput.response, responseDigest: createHash('sha256').update(JSON.stringify(retainedInput.response)).digest('base64url'),
        operationId: retainedInput.operationId, inputByteRange: { startByte: 0, endByte: 1 }, acknowledged: true } },
      interactionOperations: { [retainedInput.operationId]: { operationId: retainedInput.operationId, agentSessionId: sid,
        run: retainedInput.expectedRun, expectedRequest: retainedInput.expectedRequest, response: retainedInput.response,
        delivery: 'bytes-accepted', nativeAdoption: 'unknown', inputByteRange: { startByte: 0, endByte: 1 } } } })
    await h.state.registry.load('local')
  }
  vi.spyOn(h.client, 'connect').mockResolvedValue()
  h.state.kernel.list = async () => [await (h.state.kernel.status as (id: string) => Promise<unknown>)(RUN_ID)]
  h.state.kernel.observeOutput = async () => ({ run: await (h.state.kernel.status as (id: string) => Promise<unknown>)(RUN_ID),
    gap: null, terminal: { type: 'not-requested' }, resizeRevision: 0, replay: [], close: async () => {} })
  const screen = new AgentTerminalScreen(80, 24)
  closes.push(async () => screen.dispose())
  vi.spyOn((h.client as unknown as { screenEvidence: import('../../../packages/core/src/screen-evidence').AgentScreenEvidenceStore }).screenEvidence,
    'wait').mockImplementation(async (_session, _byte, _after, predicate) => { predicate(screen); return 1 })
  // No native terminal renderer runs in this fixture. The Provider leaf contributes
  // a single-phase plan; Core keeps all original input ordering and byte receipts.
  const provider = h.client.providers.get(providerId)
  provider.planPromptInput = prompt => ({ kind: 'single-phase', data: prompt + '\r' })
  vi.spyOn(provider, 'discoverNativeSession').mockResolvedValue({ handle: { kind: 'provider', providerId, sessionId: source.nativeSessionId }, assertCurrent: async () => {} })
  let recent = { ...page(), source: fixtureSource }, older = { ...recent, nextCursor: null }
  const observers = new Set<(event: AgentProviderSessionHistoryObservation) => void>()
  let cut = 0
  vi.spyOn(provider, 'readSessionHistoryPage').mockImplementation(async context => structuredClone({ ...(context.cursor ? older : recent), changesCursor: 'fixture-native-cut-' + cut }))
  vi.spyOn(provider, 'observeSessionHistory').mockImplementation(async context => {
    observers.add(context.onChange)
    return { source: context.source, dispose() { observers.delete(context.onChange) } }
  })
  vi.spyOn(provider, 'readConversationChanges').mockImplementation(async context => ({ source: recent.source,
    items: context.tail ? [] : structuredClone(recent.items), cursor: 'fixture-native-cut-' + cut, more: false }))
  vi.spyOn(provider, 'readSessionHistoryRecord').mockImplementation(async context => {
    const record = [...recent.items, ...older.items].find(item => item.id === context.recordId)
    if (!record) throw new Error('Original native fixture record is unavailable')
    return structuredClone(record)
  })
  // The original Provider catalog owns async reply routing. A history record
  // does not supply a live editor target or an automatic input capability.
  const submitOriginal = h.client.submitAgentPrompt.bind(h.client)
  const submit = vi.spyOn(h.client, 'submitAgentPrompt'), reply = vi.spyOn(h.client, 'replySessionQuestion')
  const respond = vi.spyOn(h.client, 'respondAgentInteraction'), inspect = vi.spyOn(h.client, 'inspectAgentInteractionOperation')
  const transport = await authenticatedConsumer(h.client, root, sid)
  const recordProof = async (name: string, evidence: unknown) => {
    if (!process.env.AGENTMUX_MOBILE_PROTOCOL_EVIDENCE) return
    const target = join(process.env.AGENTMUX_MOBILE_PROTOCOL_EVIDENCE, name + '.json')
    await mkdir(process.env.AGENTMUX_MOBILE_PROTOCOL_EVIDENCE, { recursive: true }); await writeFile(target, JSON.stringify(evidence, null, 2) + '\n')
  }
  return { ...h, ...transport, core: h.client, submit, submitOriginal, reply, respond, inspect, recordProof, retainedInput,
    setRecent(value: AgentSessionHistoryPage) { recent = value; cut++ }, setOlder(value: AgentSessionHistoryPage) { older = value },
    invalidate() { for (const observe of observers) observe({ kind: 'invalidated', source }) } }
}

it('authenticated Mobile keeps compact sends beside distinct native records and preserves their expanded authors, failures, selection and original reads', async () => {
  const f = await authenticatedFixture(), sharedBody = 'Repeated original input'
  const nativePage: AgentSessionHistoryPage = { agentSessionId: sid, source, nextCursor: 'original-unread-page', items: [
    { id: 'input-duplicated', kind: 'user-message', contentParts: [{ kind: 'text', text: sharedBody }] },
    { id: 'native-answer', kind: 'assistant-message', contentParts: [{ kind: 'text', text: 'Native original answer' }] }
  ] }
  f.setRecent(nativePage)
  const items: AgentTimelineItem[] = [
    { id: 'input-duplicated', agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete', createdAt: _historyTailFixtureEpoch(0, 0, 1), updatedAt: _historyTailFixtureEpoch(0, 0, 1),
      title: 'Submitted input', content: sharedBody, authorHuman: true, sourceChannel: 'message-tool', sourceDevice: f.device, publicContent: 'confirmed' },
    { id: 'input-failed', agentSessionId: sid, kind: 'user_message', source: 'user', status: 'failed', createdAt: _historyTailFixtureEpoch(0, 0, 2), updatedAt: _historyTailFixtureEpoch(0, 0, 2),
      title: 'Failed input', content: 'Original failed input', authorHuman: true },
    { id: 'input-unconfirmed', agentSessionId: sid, kind: 'user_message', source: 'user', status: 'streaming', createdAt: _historyTailFixtureEpoch(0, 0, 3), updatedAt: _historyTailFixtureEpoch(0, 0, 3),
      title: 'Unconfirmed input', content: 'Original unconfirmed input' },
    { id: 'reply-captured', agentSessionId: sid, kind: 'assistant_message', source: 'native-hook', status: 'complete', createdAt: _historyTailFixtureEpoch(0, 0, 4), updatedAt: _historyTailFixtureEpoch(0, 0, 4),
      title: 'Observed reply', content: 'Captured original reply', authorAgentSessionId: 'exact-peer-author' }
  ]
  for (const item of items) await f.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item })
  const reads = vi.mocked(f.core.providers.get('codex').readSessionHistoryPage!)
  const windows = vi.spyOn(f.client, 'readAgentConversation')
  const changes = vi.spyOn(f.client, 'readConversationChanges')
  const view = await mount(f.surface())
  const readOptions = () => reads.mock.calls.map(([context]) => ({ limit: context.limit, cursor: context.cursor }))
  await vi.waitFor(() => expect(view.element.textContent).toContain('Captured original reply'))
  const record = (id: string) => view.element.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!
  for (const [id, status] of [['input-duplicated', 'complete'], ['input-failed', 'failed'], ['input-unconfirmed', 'streaming']] as const) {
    const row = record('captured:' + id)
    expect(row, id).not.toBeNull()
    expect(row.querySelector('.log-turn__body')).not.toBeNull()
    await click(row.querySelector<HTMLButtonElement>('[aria-label="Message details"]')!)
    const detail = row.querySelector('.conversation-input-details__body')!
    expect(detail.textContent).toContain(id)
    expect(detail.textContent).toContain(status)
  }
  for (const id of ['captured:input-duplicated', 'captured:input-failed', 'captured:input-unconfirmed', 'reply-captured']) {
    expect(record(id), id).not.toBeNull()
    expect(record(id).closest('details:not([open]), [hidden], [inert]'), `${id} is readable without opening another conversation`).toBeNull()
  }
  expect(view.element.querySelector('.mobile-conversation__captured')).toBeNull()
  expect(view.element.querySelectorAll('.conversation-native-thread')).toHaveLength(1)
  expect(view.element.querySelectorAll('[data-native-record-id="input-duplicated"]')).toHaveLength(1)
  expect(record('captured:input-duplicated').querySelector('.log-turn__body')!.textContent).toBe(sharedBody)
  expect(record('captured:input-duplicated').dataset.speakerRole).toBe('human')
  expect(record('captured:input-duplicated').textContent).toContain('消息工具')
  expect(record('captured:input-duplicated').textContent).toContain(f.device.name)
  expect(record('captured:input-failed').dataset.status).toBe('failed')
  expect(record('captured:input-failed').textContent).toContain('Failed')
  expect(record('captured:input-unconfirmed').dataset.status).toBe('unverified')
  expect(record('captured:input-unconfirmed').textContent).toContain('Unverified')
  expect(record('reply-captured').dataset.speakerRole).toBe('agent')
  await click(record('reply-captured').querySelector<HTMLButtonElement>('[aria-label="Message details"]')!)
  expect(record('reply-captured').querySelector('.log-turn__sender-id')!.textContent).toContain('exact-peer-author')
  expect(record('reply-captured').dataset.messageSourceKey).toBe(JSON.stringify([sid, 'captured', 'reply-captured']))
  expect(readOptions()).toEqual([{ limit: 100, cursor: undefined }])
  const native = view.element.querySelector('[data-native-record-id="native-answer"] .log-turn__body')!, text = native.querySelector('p')!.firstChild!
  const range = document.createRange(); range.setStart(text, 0); range.setEnd(text, 6); window.getSelection()!.addRange(range)
  const reply = record('reply-captured'), body = reply.querySelector('.log-turn__body')!
  await vi.waitFor(() => expect(f.core.providers.get('codex').observeSessionHistory).toHaveBeenCalledTimes(1))
  await act(async () => {
    await f.core['persistAndPublishTimeline']({ type: 'update', agentSessionId: sid, itemId: 'reply-captured',
      updatedAt: _historyTailFixtureEpoch(0, 0, 5), content: 'Captured reply grows in place' },
      { source: 'native-hook', observedAt: items[3]!.updatedAt, run: { runId: RUN_ID } }, 'local')
  })
  await vi.waitFor(() => expect(body.textContent).toBe('Captured reply grows in place'))
  expect(record('reply-captured')).toBe(reply); expect(reply.querySelector('.log-turn__body')).toBe(body)
  expect(view.element.querySelector('[data-native-record-id="native-answer"] .log-turn__body')).toBe(native)
  expect(window.getSelection()!.getRangeAt(0)).toBe(range); expect(range.toString()).toBe('Native')
  expect(readOptions()).toEqual([{ limit: 100, cursor: undefined }])
  expect(changes.mock.calls.length).toBeGreaterThan(0)
  expect(new Set(changes.mock.calls.map(([input]) => JSON.stringify([input.hostId, input.agentSessionId])))).toEqual(new Set([JSON.stringify(['local', sid])]))
  // A cancelled HTTP read can already have committed in Core. Its successor must
  // reconcile the stale cut on the exact view before that response counts as recovered.
  const results = await Promise.allSettled(changes.mock.results.map(result => result.value))
  const changedPages: import('@agentmux/core/conversation').AgentConversationReadPage[] = []
  for (const [index, result] of results.entries()) {
    if (result.status === 'fulfilled') changedPages.push(result.value)
    else if (result.reason.code === 'AGENT_CONVERSATION_VIEW_EXPIRED') {
      const original = changes.mock.calls[index]![0]
      const replay = windows.mock.calls.findIndex(([input], i) =>
        windows.mock.invocationCallOrder[i]! > changes.mock.invocationCallOrder[index]! &&
        input.agentSessionId === sid && input.hostId === 'local' && input.view &&
        requestRelativeConversationView(input.view) === original.view)
      expect(replay, 'Recover the expired cut through its original view').toBeGreaterThanOrEqual(0)
      const page = await windows.mock.results[replay]!.value
      expect(page.window.complete).toBe(true)
      const base = [await windows.mock.results[0]!.value, ...changedPages].find(({ window }) =>
        window.view && requestRelativeConversationView(window.view) === original.view)
      expect(base, 'The expired request must use a previously delivered frame').toBeDefined()
      expect(page.window.id).toBe(base!.window.id)
      expect(page.window.revision).toBeGreaterThan(base!.window.revision)
      changedPages.push(page)
    } else expect(result.reason).toMatchObject({ code: 'CONTROL_CANCELLED' })
  }
  expect(changedPages.flatMap(page => page.items).filter(entry => entry.kind === 'item').flatMap(entry => entry.item.records)
    .filter(record => record.original.kind === 'captured' && record.original.item.id === 'reply-captured')
    .map(record => record.original.item.content)).toContain('Captured reply grows in place')
  expect(button(view.element, '更早消息')).toBeDefined()
  expect(f.writes).toHaveLength(0); expect(f.submit).not.toHaveBeenCalled(); expect(f.reply).not.toHaveBeenCalled()
  await f.recordProof('visible-captured-reading', { passed: true, boundary: 'Authenticated HTTP/Hosted/Core/FileStore → actual MobileConversationSurface; controlled Provider history',
    page: nativePage, timeline: await f.core.sessionTimeline(sid), session: f.client.agentSession(sid), reads: reads.mock.calls.map(call => ({ limit: call[0].limit, cursor: call[0].cursor })),
    sameBodyNativeAndCapturedRetained: true, originalRange: range.toString(), runtimeWrites: f.writes.length })
}, 15000)

it('quotes the selected message into the original mobile draft from the message menu', async () => {
  const f = await authenticatedFixture()
  const text = 'A passage worth keeping'
  f.setRecent({ agentSessionId: sid, source, nextCursor: null, items: [
    { id: 'passage-for-draft', kind: 'assistant-message', contentParts: [{ kind: 'text', text }] }
  ] })
  const view = await mount(f.surface())
  await paste(view.element, 'Existing draft')
  const more = await vi.waitFor(() => {
    const card = [...view.element.querySelectorAll<HTMLElement>('[data-message-id]')].find(element =>
      element.querySelector('.log-turn__body')?.textContent === text)
    const menuButton = card?.querySelector<HTMLButtonElement>('[aria-label="更多消息操作"]')
    expect(card).toBeDefined()
    expect(menuButton).not.toBeNull()
    return menuButton!
  })
  await click(more)
  const menu = await waitForElement<HTMLElement>(document.body, '[role="menu"][aria-label="消息操作"]')
  const quote = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === '引用到草稿')
  expect(quote).toBeDefined()
  await click(quote!)
  await vi.waitFor(() => {
    const draft = editor(view.element).textContent
    expect(draft).toContain('Existing draft')
    expect(draft).toContain('passage-for-draft')
    expect(draft).toContain(text)
  })
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.writes).toHaveLength(0)
})

it('authenticated Mobile keeps captured original speech readable when the native reader is unavailable, without a false empty conversation or input', async () => {
  const f = await authenticatedFixture()
  const item: AgentTimelineItem = { id: 'retained-hook-reply', agentSessionId: sid, kind: 'assistant_message', source: 'native-hook',
    status: 'complete', createdAt: _historyTailFixtureEpoch(0, 0, 1), updatedAt: _historyTailFixtureEpoch(0, 0, 1), title: 'Observed original reply', content: 'Original captured reply remains readable' }
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item })
  const provider = f.core.providers.get('codex')
  const unavailable = Object.assign(new Error('Original native reader unavailable'), { code: 'AGENT_SESSION_HISTORY_OBSERVATION_UNSUPPORTED' })
  vi.mocked(provider.readSessionHistoryPage!).mockRejectedValue(unavailable)
  vi.mocked(provider.readConversationChanges!).mockRejectedValue(unavailable)
  const reads = vi.spyOn(f.client, 'readAgentConversation')
  const changes = vi.spyOn(f.client, 'readConversationChanges')
  const view = await mount(f.surface())
  const toggle = await waitForElement<HTMLButtonElement>(view.element, '[data-captured-reply-observation="retained-hook-reply"] .conversation-reply-observation__toggle')
  const frames = await Promise.allSettled([...reads.mock.results, ...changes.mock.results].map(call => call.value))
  expect(frames.some(frame => frame.status === 'fulfilled' && frame.value.sourceHostId === 'local' && frame.value.agentSessionId === sid &&
    frame.value.items.some(entry => entry.kind === 'item' && entry.item.records.some(record =>
      record.original.kind === 'captured' && record.original.item.id === item.id && record.original.item.content === item.content)))).toBe(true)
  expect(view.element.textContent).toContain(item.content)
  await click(toggle)
  const reply = view.element.querySelector<HTMLElement>('[data-message-id="retained-hook-reply"]')!
  expect(reply.closest('details:not([open]), [hidden], [inert]')).toBeNull()
  expect(view.element.querySelector('[data-native-record-id]')).toBeNull()
  await vi.waitFor(() => expect(view.element.textContent).toMatch(/Current: (unsupported|unavailable)/))
  expect(view.element.textContent).not.toContain('暂无已确认的对话内容')
  expect(reply.dataset.status).toBe('complete')
  expect(f.writes).toHaveLength(0); expect(f.submit).not.toHaveBeenCalled(); expect(f.reply).not.toHaveBeenCalled()
}, 15000)

it('authenticated Hosted preserves ordinary input and the original terminal route without granting an automatic async reply', async () => {
  const f = await authenticatedFixture(), view = await mount(f.surface())
  const readOriginal = vi.mocked(f.core.providers.get('codex').readSessionHistoryRecord!)
  // The fixture Run has a controlled PID. Let the real Provider qualify it and
  // discover that this process group has no native transcript or queue to address.
  const birth = vi.spyOn(nativeProcess, 'nativeProcessBirth').mockImplementation(async pid => `fixture-process:${pid}`)
  const files = vi.spyOn(nativeProcess, 'nativeProcessFiles').mockResolvedValue([])
  const submitted = deferred<Awaited<ReturnType<typeof f.core.submitAgentPrompt>>>()
  f.submit.mockImplementation((...args) => {
    const pending = f.submitOriginal(...args)
    void pending.then(submitted.resolve, submitted.reject)
    return pending
  })
  await vi.waitFor(() => expect(view.element.textContent).toContain('Original asynchronous question'))
  expect(f.client.forwardRpc).toBeUndefined()
  await click(button(view.element, 'Keep original'))
  expect([...view.element.querySelectorAll('button')].some(item => item.textContent === 'Submit reply')).toBe(false)
  await click(view.element.querySelector<HTMLButtonElement>('.mobile-message-tools__trigger')!)
  await click(button(document.body, '查看 Terminal'))
  expect(f.openTerminal).toHaveBeenCalledOnce(); expect(f.reply).not.toHaveBeenCalled(); expect(f.writes).toEqual([])
  const originalReply = { agentSessionId: sid, source, recordId: question.id, turnId: question.turnId,
    expectedRun: { runId: RUN_ID }, afterSubmissionId: null, operationId: 'unsupported-original-question',
    authorHuman: true as const, answers: [{ questionId: 'exact-async-question', answer: 'Keep original' }] }
  await expect(f.client.replySessionQuestion(originalReply)).rejects.toMatchObject({ code: 'AGENT_NATIVE_INPUT_UNAVAILABLE' })
  expect(readOriginal).toHaveBeenCalledWith(expect.objectContaining({ source, recordId: question.id, turnId: question.turnId }))
  const pid = birth.mock.calls[0]![0]
  expect(files).toHaveBeenCalledWith(pid, expect.any(AbortSignal), 'run-group')
  expect(f.reply).toHaveBeenCalledOnce(); expect(f.writes).toEqual([])
  expect((await f.core.sessionTimeline(sid)).items.some(item => item.kind === 'user_message')).toBe(false)
  await paste(view.element, 'Ordinary original mobile message')
  await act(async () => { editor(view.element).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', isComposing: true, keyCode: 229 })) })
  expect(f.submit).not.toHaveBeenCalled()
  await click(button(view.element, 'Send'))
  // The click first awaits metadata and device saves. Observe this exact Core
  // invocation completing before checking its bytes, without changing its result.
  await act(async () => { await submitted.promise })
  await vi.waitFor(() => expect(f.writes.join(''), view.element.textContent!).toContain('Ordinary original mobile message'))
  await vi.waitFor(() => expect(saved().attempts[0][1].phase).toBe('confirmed'))
  expect(f.submit.mock.calls[0]![0]).toMatchObject({ authorHuman: true, sourceDevice: f.device })
  const before = f.writes.length
  await expect(f.client.replySessionQuestion({ ...originalReply,
    operationId: 'forged-agent-author', authorAgentSessionId: 'unrelated-agent' } as never)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(f.reply).toHaveBeenCalledOnce()
  await expect(f.client.submitAgentPrompt({ agentSessionId: sid, expectedRun: { runId: RUN_ID }, operationId: 'forged-device',
    prompt: 'forged authority', sourceDevice: { ...f.device, deviceId: 'forged' }, authorHuman: true,
    admissionIntent: { kind: 'manual-actor', expectedRun: { runId: RUN_ID } } })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  await expect(f.rpc.call('runtime.owner.identity', { principal: { kind: 'user', id: 'forged' } } as never)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  const denied = await fetch(f.url, { method: 'POST', headers: { Authorization: 'Bearer refused' }, body: '{}' })
  expect(denied.status).toBe(401)
  expect(f.writes).toHaveLength(before); expect(f.authenticated.length).toBeGreaterThan(4)
  await f.recordProof('authenticated-mobile-consumer', { passed: true, transport: 'authenticated HTTP JSON-RPC → Hosted SDK/service → original Core → mounted Mobile',
    ordinaryOperation: f.submit.mock.calls[0]![0].operationId, refusedQuestionOperation: originalReply.operationId,
    exactNativeSource: source, authenticatedDevice: f.device, inputWrites: f.writes.length,
    controlledLeaves: ['Provider history, observation and original ordinary-input plan', 'kernel identity and empty process file list', 'screen read', 'ctxmux process transport'], claims: ['no physical-device or vendor Native qualification', 'the original async reply has no addressable native input channel; terminal navigation dispatches no input'] })
}, 15000)

it('authenticated Mobile manual input remains independent of question capability observation', async () => {
  const f = await authenticatedFixture()
  f.client.catalog = () => { throw new Error('Original catalog observation unavailable') }
  const view = await mount(f.surface())
  await vi.waitFor(() => expect(view.element.textContent).toContain('异步问题能力观察未确认'))
  await paste(view.element, 'Manual input on the authenticated original owner')
  await click(button(view.element, 'Send'))
  await vi.waitFor(() => expect(f.writes.join('')).toContain('Manual input on the authenticated original owner'))
  await vi.waitFor(() => expect(saved().attempts[0][1].phase).toBe('confirmed'))
  await vi.waitFor(() => expect(editor(view.element).textContent).toBe(''))
  expect(f.submit).toHaveBeenCalledOnce()
  expect(f.submit.mock.calls[0]![0]).toMatchObject({ agentSessionId: sid, expectedRun: { runId: RUN_ID },
    authorHuman: true, sourceDevice: f.device, admissionIntent: { kind: 'manual-actor' }, execution: 'immediate' })
  expect(saved().attempts[0][1].operationId).toBe(f.submit.mock.calls[0]![0].operationId)
  expect(view.element.textContent).toContain('异步问题能力观察未确认')
  expect(f.reply).not.toHaveBeenCalled()
}, 15000)

it('an unaddressable synchronous question opens its original terminal without answering or saving an operation', async () => {
  const request: AgentMuxInteractionRequest = { kind: 'question', id: 'manual-original-request', agentSessionId: sid,
    nativeToolCallId: 'manual-native-question', evidence: { source: 'native-hook', observedAt: _historyTailFixtureEpoch(0, 0, 1), hookReceiptId: 'manual-original-hook', run: { runId: RUN_ID } },
    questions: [{ id: 'manual-question', prompt: 'Answer in the original Session', options: [{ id: 'keep', label: 'Keep original work' }] }] }
  const f = await authenticatedFixture(request), view = await mount(f.surface())
  await vi.waitFor(() => expect(view.element.querySelector('[data-request-id="manual-original-request"]')).not.toBeNull())
  await click(view.element.querySelector<HTMLButtonElement>('.mobile-message-tools__trigger')!)
  await click(button(document.body, '查看 Terminal'))
  expect(f.openTerminal).toHaveBeenCalledOnce()
  expect(f.respond).not.toHaveBeenCalled(); expect(f.reply).not.toHaveBeenCalled(); expect(f.writes).toEqual([])
  expect(saved().responses).toEqual([])
}, 15000)

it('reads the original permission description through Hosted without adding a response', async () => {
  const toolDescription = 'Check the package contents before deployment'
  const toolInput = JSON.stringify({ command: 'npm pack --dry-run', description: toolDescription })
  const original = permission('described-native-request')
  const f = await authenticatedFixture({ ...original, toolName: 'Bash', toolInput, toolDescription, toolInputShape: 'command-and-description',
    permissionHook: { receiptId: original.id } })
  const view = await mount(f.surface())
  await vi.waitFor(() => expect(view.element.querySelector('.agent-interaction__tool-description')?.textContent).toContain(toolDescription))
  const source = view.element.querySelector('.agent-interaction__tool-description .agent-interaction__tool')
  expect(source?.textContent).toBe('Bash · 来自工具请求')
  // Without the original callback, the terminal details keep the complete native parameters.
  expect(view.element.querySelector('.agent-interaction__native-details pre')?.textContent).toBe(toolInput)
  expect(f.client.agentSession(sid).pendingInteraction?.request).toMatchObject({ toolInputShape: 'command-and-description' })
  expect(f.respond).not.toHaveBeenCalled()
  expect(f.writes).toHaveLength(0)
}, 15000)

it.each(['question', 'permission'] as const)('retains a historical synchronous %s operation through remount and queries its Core receipt after native completion without input', async kind => {
  const request: AgentMuxInteractionRequest = kind === 'permission' ? permission('exact-sync-permission') : {
    kind: 'question', id: 'exact-sync-question', agentSessionId: sid, nativeToolCallId: 'sync-native-call',
    evidence: { source: 'native-hook', observedAt: _historyTailFixtureEpoch(0, 0, 1), hookReceiptId: 'sync-hook', run: { runId: RUN_ID } },
    questions: [{ id: 'sync-question', prompt: 'Choose this original request', options: [{ id: 'keep', label: 'Keep sync original' }] }] }
  const response: AgentMuxInteractionResponse = kind === 'permission'
    ? { kind: 'permission', requestId: request.id, decision: { outcome: 'selected', optionId: 'reject-once' } }
    : { kind: 'question', requestId: request.id, outcome: 'answered', answers: [{ questionId: 'sync-question', optionId: 'keep' }] }
  const f = await authenticatedFixture(request, response), local = createLocalDrafts()
  local.responses.set(JSON.stringify([sid, RUN_ID, request.id]), { phase: 'unknown', message: 'The original receipt is unconfirmed on this device.',
    original: { input: f.retainedInput!, hostId: f.client.agentSession(sid).hostId, runtimeId: f.client.runtimeOwnerIdentity()!.runtimeId } })
  await local.save()
  const view = await mount(f.surface())
  await vi.waitFor(() => expect(view.element.querySelector('[data-request-id]')).not.toBeNull())
  await vi.waitFor(() => {
    expect(saved().responses).toHaveLength(1)
    expect(saved().responses[0][1].phase).toBe('unknown')
  })
  expect(f.respond).not.toHaveBeenCalled(); const frozen = saved().responses[0][1].original
  expect(frozen.input).toMatchObject({ expectedRequest: request, operationId: expect.any(String), expectedRun: { runId: RUN_ID } })
  const inlineStatus = view.element.querySelector('[data-original-response]')!
  expect(inlineStatus.closest('[data-request-id]')).not.toBeNull()
  expect(view.element.querySelectorAll('[data-original-response]')).toHaveLength(1)
  expect(view.element.textContent).not.toContain('Check original response')
  await paste(view.element, 'New unsent draft remains')
  await unmount(view.element)
  const restored = await mount(f.surface())
  await vi.waitFor(() => expect(restored.element.querySelector('[data-original-response]')).not.toBeNull())
  expect(restored.element.querySelectorAll('[data-original-response]')).toHaveLength(1)
  expect(restored.element.querySelector('[data-original-response]')!.closest('[data-request-id]')).not.toBeNull()
  expect(editor(restored.element).textContent).toContain('New unsent draft remains')
  expect(f.respond).not.toHaveBeenCalled()
  if (kind === 'permission') await completeNativeRequest(f.core)
  else await (f.core as unknown as { acceptHookEvent(envelope: unknown, signal: AbortSignal): Promise<void> }).acceptHookEvent({
    receiptId: 'controlled-sync-completion', agentSessionId: sid, providerId: 'claude', runId: RUN_ID,
    payload: { session_id: source.nativeSessionId, hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_use_id: request.nativeToolCallId }
  }, new AbortController().signal)
  await vi.waitFor(() => expect(restored.element.querySelector('[data-request-id]')).toBeNull())
  expect(restored.element.querySelectorAll('[data-original-response]')).toHaveLength(1)
  await click(button(restored.element, '查询答复结果'))
  await vi.waitFor(() => expect(saved().responses[0][1].phase, restored.element.textContent!).toBe('confirmed'))
  await vi.waitFor(() => expect(restored.element.textContent).toContain('这个请求已完成'))
  expect(f.inspect).toHaveBeenCalledWith({ agentSessionId: sid, operationId: frozen.input.operationId })
  expect(f.writes).toHaveLength(0); expect(f.respond).not.toHaveBeenCalled()
  expect(saved().responses[0][1].original).toEqual(frozen)
  await f.recordProof('original-sync-' + kind, { passed: true, requestId: request.id, operationId: frozen.input.operationId,
    retainedAfterCompletion: true, originalWrites: f.writes.length, readonlyInspect: true, draftRetained: true,
    faultInjection: 'Historical original Core receipt and unknown device observation seeded before the actual Hosted read',
    qualification: 'No fresh response dispatch or vendor Native acceptance; current native-hook questions remain manual' })
}, 15000)

it('keeps original older-window text and selection while another entry records an exact same-source answer; foreign answers cannot bind it', async () => {
  const f = await authenticatedFixture(), local = createLocalDrafts()
  const legacy = { phase: 'unknown' as const, hostId: f.client.agentSession(sid).hostId, runtimeId: f.client.runtimeOwnerIdentity()!.runtimeId,
    diagnostic: { code: 'ORIGINAL_UNKNOWN', message: 'The original answer operation is still unconfirmed.' },
    input: { source, recordId: question.id, turnId: question.turnId, expectedRun: { runId: RUN_ID }, afterSubmissionId: null,
      operationId: 'retained-original-answer', answers: [{ questionId: 'exact-async-question', answer: 'Keep original' }] } }
  local.questions.set(questionReplyKey(sid, legacy.input), legacy); await local.save()
  const view = await mount(f.surface())
  await vi.waitFor(() => expect(view.element.textContent).toContain('Original asynchronous question'))
  await vi.waitFor(() => expect(button(view.element, '更早消息').disabled).toBe(false))
  await click(button(view.element, '更早消息'))
  await vi.waitFor(() => expect(view.element.textContent).toContain('阅读范围与来源'))
  const row = view.element.querySelector<HTMLElement>('[data-native-record-id="exact-async-record"]')!
  const originalText = row.querySelector('.conversation-message__body') ?? row.querySelector('p')!
  const selection = window.getSelection()!, range = document.createRange(); range.selectNodeContents(originalText); selection.removeAllRanges(); selection.addRange(range)
  const beforeSelection = selection.toString(), beforeNode = originalText
  const answer = { id: 'other-entry-answer', kind: 'user-message' as const, contentParts: [{ kind: 'text' as const, text: 'Original answer from another entry' }],
    questionAnswers: [{ questionId: 'exact-async-question', answer: 'Keep original' }] }
  f.setRecent({ ...page(), source: { ...source, nativeSessionId: 'foreign-native' }, items: [answer] })
  await act(async () => f.invalidate())
  await vi.waitFor(() => expect(view.element.textContent).toContain('Native history source'))
  expect(view.element.querySelector('[data-question-state="answered"]')).toBeNull()
  f.setRecent({ ...page(), items: [answer] })
  await act(async () => f.invalidate())
  await vi.waitFor(() => expect(view.element.querySelector('[data-question-state="answered"]')).not.toBeNull())
  expect(view.element.querySelector('[data-native-record-id="exact-async-record"]')).toBe(row)
  expect(row.contains(beforeNode)).toBe(true); expect(selection.toString()).toBe(beforeSelection)
  expect(saved().questions[0][1]).toEqual(legacy)
  expect(view.element.textContent).toContain(legacy.diagnostic.message)
  expect(f.reply).not.toHaveBeenCalled(); expect(f.writes).toEqual([])
}, 15000)


async function mobileHook(requestId: string) {
  const h = await interactionOperationHook(requestId)
  const provider = h.client.providers.get('codex'), source = { providerId: 'codex', nativeSessionId: 'original-native' }
  vi.spyOn(provider, 'readSessionHistoryPage').mockResolvedValue({ source, items: [], nextCursor: null })
  vi.spyOn(provider, 'observeSessionHistory').mockImplementation(async context => ({ source: context.source, dispose() {} }))
  return h
}

it('the authenticated Mobile card reaches an open original Hook and adopts its exact receipt independent of JSON property order', async () => {
  const h = await mobileHook('mobile-open-hook'); closes.push(h.close)
  vi.spyOn(h.client, 'connect').mockResolvedValue()
  const respond = vi.spyOn(h.client, 'respondAgentInteraction'), inspect = vi.spyOn(h.client, 'inspectAgentInteractionOperation')
  const transport = await authenticatedConsumer(h.client, h.root, OPERATION_SESSION_ID)
  // Reorder the actual decoded Host result at the consumer leaf; no receipt is fabricated.
  const originalRespond = transport.client.respondAgentInteraction.bind(transport.client)
  const hostedRespond = vi.spyOn(transport.client, 'respondAgentInteraction').mockImplementation(async input => {
    const receipt = await originalRespond(input)
    const reverse = (value: unknown): unknown => Array.isArray(value) ? value.map(reverse)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reverse(item)])) : value
    return reverse(receipt) as typeof receipt
  })
  const view = await mount(transport.surface())
  await vi.waitFor(() => expect(view.element.querySelector('[data-request-id="mobile-open-hook"]')).not.toBeNull())
  await paste(view.element, 'Original newer draft remains editable')
  await click(button(view.element, h.request.options.find(option => option.id === 'reject-once')!.label))
  await vi.waitFor(() => expect(hostedRespond).toHaveBeenCalledOnce())
  await act(async () => { await hostedRespond.mock.results[0]!.value })
  await vi.waitFor(() => expect(saved().responses[0]?.[1].phase, view.element.textContent!).toBe('confirmed'))
  expect(respond).toHaveBeenCalledOnce()
  const input = respond.mock.calls[0]![0]
  expect(input).toMatchObject({ agentSessionId: OPERATION_SESSION_ID, expectedRun: { runId: OPERATION_RUN_ID },
    operationId: expect.any(String), expectedRequest: h.request, response: h.input.response })
  expect(await h.callback).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny' } } })
  expect(await h.client.inspectAgentInteractionOperation(input)).toMatchObject({ operationId: input.operationId, delivery: 'hook-written', nativeAdoption: 'unknown' })
  await click(button(view.element, '查询答复结果'))
  expect(inspect.mock.calls.some(([value]) => value.operationId === input.operationId)).toBe(true)
  const { authorHuman: _authenticatedHuman, ...producerInput } = input
  expect(saved().responses[0][1].original.input).toEqual(producerInput)
  expect(editor(view.element).textContent).toContain('Original newer draft remains editable')
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
  expect(transport.authenticated.length).toBeGreaterThan(0)
}, 15000)

it('an authenticated Mobile response lost after the real Hook write survives remount and only inspects its original operation', async () => {
  const h = await mobileHook('mobile-lost-hook'); closes.push(h.close)
  vi.spyOn(h.client, 'connect').mockResolvedValue()
  const respond = vi.spyOn(h.client, 'respondAgentInteraction'), inspect = vi.spyOn(h.client, 'inspectAgentInteractionOperation')
  const transport = await authenticatedConsumer(h.client, h.root, OPERATION_SESSION_ID)
  const original = transport.client.respondAgentInteraction.bind(transport.client)
  const hostedRespond = vi.spyOn(transport.client, 'respondAgentInteraction').mockImplementation(async input => { await original(input); throw new Error('Original HTTP response lost') })
  const view = await mount(transport.surface())
  await vi.waitFor(() => expect(view.element.querySelector('[data-request-id="mobile-lost-hook"]')).not.toBeNull())
  // Only the directory lookup is unavailable. Both the exact Session read and
  // the original response/receipt still cross the authenticated Hosted service.
  vi.spyOn(transport.client, 'agentSession').mockImplementation(() => { throw Error('Directory reader lost') })
  const exact = vi.spyOn(transport.client, 'readAgentSession')
  await click(button(view.element, h.request.options.find(option => option.id === 'reject-once')!.label))
  await vi.waitFor(() => expect(hostedRespond).toHaveBeenCalledOnce())
  expect(exact).toHaveBeenCalledWith(OPERATION_SESSION_ID)
  await act(async () => { await expect(hostedRespond.mock.results[0]!.value).rejects.toThrow('Original HTTP response lost') })
  await vi.waitFor(() => expect(saved().responses[0]?.[1].phase).toBe('unknown'))
  expect(await h.callback).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } })
  const frozen = structuredClone(saved().responses[0][1].original)
  await paste(view.element, 'Draft edited after the unknown response')
  await unmount(view.element)
  const restored = await mount(transport.surface())
  await vi.waitFor(() => expect(restored.element.querySelector('[data-original-response]')).not.toBeNull())
  expect(saved().responses[0][1].phase).toBe('unknown')
  expect(respond).toHaveBeenCalledOnce()
  const originalInspect = transport.client.inspectAgentInteractionOperation.bind(transport.client)
  const query = vi.spyOn(transport.client, 'inspectAgentInteractionOperation')
  const foreignReceipts: Array<(receipt: AgentMuxInteractionOperationReceipt) => AgentMuxInteractionOperationReceipt> = [
    receipt => ({ ...receipt, agentSessionId: 'another-session' }),
    receipt => ({ ...receipt, operationId: 'another-operation' }),
    receipt => ({ ...receipt, run: { runId: 'another-run' } }),
    receipt => ({ ...receipt, expectedRequest: { ...receipt.expectedRequest, title: 'Another request content' } as typeof receipt.expectedRequest }),
    receipt => ({ ...receipt, response: { kind: 'permission', requestId: 'mobile-lost-hook', decision: { outcome: 'selected', optionId: 'allow-once' } } })
  ]
  for (const alter of foreignReceipts) {
    query.mockImplementationOnce(async input => { const receipt = await originalInspect(input); expect(receipt).not.toBeNull(); return alter(receipt!) })
    const queriesBefore = query.mock.calls.length
    await click(button(restored.element, '查询答复结果'))
    await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(queriesBefore + 1))
    await act(async () => { await query.mock.results.at(-1)!.value })
    await vi.waitFor(() => expect(restored.element.textContent).toContain('没有查到答复结果'))
    expect(saved().responses[0][1].phase).toBe('unknown')
    expect(saved().responses[0][1].original).toEqual(frozen)
  }
  await click(button(restored.element, '查询答复结果'))
  await vi.waitFor(() => expect(saved().responses[0][1].phase).toBe('confirmed'))
  expect(inspect.mock.calls.some(([value]) => value.agentSessionId === OPERATION_SESSION_ID && value.operationId === frozen.input.operationId)).toBe(true)
  expect(saved().responses[0][1].original).toEqual(frozen)
  expect(editor(restored.element).textContent).toContain('Draft edited after the unknown response')
  expect(respond).toHaveBeenCalledOnce(); expect(h.inner.kernel.input).not.toHaveBeenCalled()
}, 15000)

async function acpConsumerFixture(kind: 'permission' | 'question' = 'permission') {
  const h = await rpcOwnerFixture([OPERATION_SESSION_ID]); closes.push(h.close)
  vi.spyOn(h.client, 'connect').mockResolvedValue()
  // Unrelated activity probes cannot consume the deliberate dispatch-await race.
  vi.spyOn(h.client, 'statusAgent').mockRejectedValue(new Error('Controlled ACP activity observation unavailable'))
  // No built-in Provider advertises ACP. This controlled Provider declaration and
  // last adapter callback exercise the real Core bridge, not a vendor capability.
  const provider = h.client.providers.get('codex')
  h.client.providers.replace({ ...provider, catalog: { ...provider.catalog, acpStrategy: { kind: 'adapter' } } })
  let receive: Parameters<AgentMuxAcpBinding['onEvent']>[0] | undefined
  const decisions: Array<{ requestId: string; decision: unknown }> = []
  const binding: AgentMuxAcpBinding = { adapterId: 'mobile-controlled-adapter', sessionId: 'mobile-original-acp',
    onEvent(listener) { receive = listener; return () => { receive = undefined } },
    async respondPermission(requestId, decision, signal) { signal.throwIfAborted(); decisions.push({ requestId, decision }) },
    async respondQuestion(requestId, decision, signal) { signal.throwIfAborted(); decisions.push({ requestId, decision }) }, async close() {} }
  await h.client.bindAcp(OPERATION_SESSION_ID, binding)
  receive!(kind === 'question' ? { type: 'question', requestId: 'mobile-acp-question',
    questions: [{ id: 'weekday', prompt: 'Choose a weekday', options: [{ id: 'tue', label: 'Tuesday' }, { id: 'wed', label: 'Wednesday' }] }] }
    : { type: 'permission', requestId: 'mobile-acp-request', title: 'Original ACP permission',
    options: [{ id: 'allow', label: 'Allow original ACP', kind: 'allow-once' }, { id: 'deny', label: 'Deny original ACP', kind: 'reject-once' }] })
  const request = await vi.waitFor(() => {
    const observed = h.client.agentSession(OPERATION_SESSION_ID).pendingInteraction?.request
    expect(observed?.evidence).toMatchObject({ source: 'acp', acpAdapterId: binding.adapterId, acpSessionId: binding.sessionId })
    return observed!
  })
  return { ...h, binding, decisions, request }
}

it.each(['AGENT_INTERACTION_UNSUPPORTED', 'INVALID_AGENT_INTERACTION_RESPONSE', 'UNKNOWN_AGENT_INTERACTION', 'CONTROL_PERMISSION_DENIED'])(
  'retains the reserved answer after an adapter records the decision then fails with %s', async code => {
    const h = await acpConsumerFixture('question')
    const accept = h.binding.respondQuestion!.bind(h.binding)
    vi.spyOn(h.binding, 'respondQuestion').mockImplementation(async (...args) => {
      await accept(...args)
      throw new AgentMuxError('Adapter lost the settlement', code, 'not_applied', { disposition: 'not_applied', confirmedInputBytes: 0 })
    })
    const transport = await authenticatedConsumer(h.client, h.root, OPERATION_SESSION_ID)
    const view = await mount(transport.surface())
    await vi.waitFor(() => expect(view.element.querySelector(`[data-request-id="${h.request.id}"]`)).not.toBeNull())
    await click(button(view.element, 'Tuesday'))
    await vi.waitFor(() => expect(saved().responses[0]?.[1].phase).toBe('unknown'))
    const original = saved().responses[0][1].original.input
    expect(await h.client.inspectAgentInteractionOperation(original)).toMatchObject({ delivery: 'unknown', response: original.response })
    expect(button(view.element, 'Wednesday').disabled).toBe(true)
    await click(button(view.element, '查询答复结果'))
    expect(view.element.textContent).not.toContain('继续发送原答复')
    expect(h.decisions).toHaveLength(1)
  })

it('resumes a saved synchronous question only on explicit confirmation of the same Core operation after reopening', async () => {
  const h = await acpConsumerFixture('question')
  // Interrupt between the real durable reservation and the original adapter claim.
  // The resumed call uses the unmodified Core dispatch and ACP callback.
  vi.spyOn(h.client as unknown as { dispatchAgentInteraction(): Promise<void> }, 'dispatchAgentInteraction')
    .mockRejectedValueOnce(new Error('Controlled interruption before adapter dispatch'))
  const transport = await authenticatedConsumer(h.client, h.root, OPERATION_SESSION_ID)
  const respond = vi.spyOn(transport.client, 'respondAgentInteraction')
  const view = await mount(transport.surface())
  await vi.waitFor(() => expect(view.element.querySelector(`[data-request-id="${h.request.id}"]`)).not.toBeNull())
  await click(button(view.element, 'Tuesday'))
  await vi.waitFor(() => expect(saved().responses[0]?.[1].phase).toBe('unknown'))
  const frozen = saved().responses[0][1].original
  expect(frozen.input).toEqual(respond.mock.calls[0]![0])
  expect(await h.client.inspectAgentInteractionOperation(frozen.input)).toMatchObject({ delivery: 'saved' })
  expect(view.element.textContent).not.toContain('继续发送原答复')
  expect(view.element.textContent).not.toContain('可选择同一选项重试')
  expect(view.element.querySelector('.agent-interaction__error')).toBeNull()
  await paste(view.element, 'Separate unsent draft')
  await unmount(view.element)
  const restored = await mount(transport.surface())
  await vi.waitFor(() => expect(restored.element.querySelector('[data-original-response]')).not.toBeNull())
  expect(restored.element.textContent).not.toContain('继续发送原答复')
  expect(button(restored.element, 'Wednesday').disabled).toBe(true)
  expect(restored.element.querySelector('[data-original-response] pre')?.textContent).toBe('Tuesday')
  const inspect = vi.spyOn(transport.client, 'inspectAgentInteractionOperation')
  await click(button(restored.element, '查询答复结果'))
  await vi.waitFor(() => expect(restored.element.textContent).toContain('继续发送原答复'))
  expect(respond).toHaveBeenCalledOnce()
  expect(h.decisions).toEqual([])
  await click(button(restored.element, '继续发送原答复'))
  await vi.waitFor(() => expect(saved().responses[0]?.[1].phase).toBe('confirmed'))
  expect(inspect.mock.calls).toEqual(Array(2).fill([{ agentSessionId: OPERATION_SESSION_ID, operationId: frozen.input.operationId }]))
  expect(respond.mock.calls).toEqual([[frozen.input], [frozen.input]])
  expect(h.decisions).toEqual([{ requestId: 'mobile-acp-question', decision: {
    outcome: 'answered', answers: [{ questionId: 'weekday', optionId: 'tue' }] } }])
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
  expect(saved().responses).toHaveLength(1)
  expect(saved().responses[0][1].original).toEqual(frozen)
  expect(editor(restored.element).textContent).toContain('Separate unsent draft')
  expect(restored.element.textContent).not.toContain('继续发送原答复')
}, 15000)

it('the authenticated Mobile card consumes the original Core ACP responder without PTY input or invented native adoption', async () => {
  const h = await acpConsumerFixture(), { binding, decisions } = h
  const respond = vi.spyOn(h.client, 'respondAgentInteraction')
  const transport = await authenticatedConsumer(h.client, h.root, OPERATION_SESSION_ID), view = await mount(transport.surface())
  await vi.waitFor(() => expect(view.element.querySelector(`[data-request-id="${h.request.id}"]`)).not.toBeNull())
  const displayed = structuredClone((await h.store.readMetadata(OPERATION_SESSION_ID))!.pendingInteraction!.request)
  await click(button(view.element, 'Deny original ACP'))
  await vi.waitFor(() => expect(respond).toHaveBeenCalledOnce())
  expect(respond.mock.calls[0]![0].expectedRequest).toEqual(displayed)
  await vi.waitFor(() => expect(saved().responses[0]?.[1].phase, view.element.textContent!).toBe('confirmed'))
  expect(decisions).toEqual([{ requestId: 'mobile-acp-request', decision: { outcome: 'selected', optionId: 'deny' } }])
  expect(respond).toHaveBeenCalledOnce()
  const input = respond.mock.calls[0]![0]
  expect(input.expectedRequest.evidence).toMatchObject({ source: 'acp', acpAdapterId: binding.adapterId, acpSessionId: binding.sessionId })
  expect(await h.client.inspectAgentInteractionOperation(input)).toMatchObject({ operationId: input.operationId, delivery: 'acp-acknowledged', nativeAdoption: 'unknown' })
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
}, 15000)

it('the main Mobile conversation reads an exact native image through the authenticated Hosted resource owner', async () => {
  const f = await authenticatedFixture()
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0K8AAAAASUVORK5CYII='
  const record = { id: 'main-native-image', turnId: 'main-image-turn', kind: 'assistant-message' as const,
    contentParts: [{ kind: 'resource' as const, resourceType: 'image' as const, reference: image, label: 'Original native image' }] }
  f.setRecent({ ...page(), items: [record] })
  const lookup = vi.spyOn(f.core.providers.get('codex'), 'readSessionHistoryRecord').mockResolvedValue(record)
  const read = vi.spyOn(f.core, 'sessionHistoryResource'), view = await mount(f.surface())
  await vi.waitFor(() => expect(view.element.querySelector('[data-native-record-id="main-native-image"] .conversation-progressive-body__placeholder button')).not.toBeNull())
  await click(view.element.querySelector<HTMLButtonElement>('[data-native-record-id="main-native-image"] .conversation-progressive-body__placeholder button')!)
  await vi.waitFor(() => expect(view.element.querySelector<HTMLImageElement>('.conversation-native-thread img')?.src).toBe(image))
  expect(read).toHaveBeenCalledWith(sid, expect.objectContaining({ source, recordId: record.id, turnId: record.turnId, partIndex: 0, expectedReference: image }))
  expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ source, recordId: record.id, turnId: record.turnId }))
  await paste(view.element, 'Resource reads do not replace the draft')
  expect(editor(view.element).textContent).toContain('Resource reads do not replace the draft')
  expect(f.submit).not.toHaveBeenCalled(); expect(f.reply).not.toHaveBeenCalled(); expect(f.writes).toEqual([])
}, 15000)


it.each(['adapter', 'native-session', 'run', 'request'] as const)('the authenticated Mobile ACP response retains the original decision when its %s changes before delivery', async changed => {
  const h = await acpConsumerFixture()
  const transport = await authenticatedConsumer(h.client, h.root, OPERATION_SESSION_ID), view = await mount(transport.surface())
  await vi.waitFor(() => expect(view.element.querySelector(`[data-request-id="${h.request.id}"]`)).not.toBeNull())
  await paste(view.element, 'New draft after the original request')
  const respond = h.client.respondAgentInteraction.bind(h.client)
  vi.spyOn(h.client, 'respondAgentInteraction').mockImplementationOnce(async (input, context) => {
    const before = (await h.store.readMetadata(OPERATION_SESSION_ID))!
    await h.store.compareAndSwapMetadata(before, { ...before,
      ...(changed === 'adapter' || changed === 'native-session' ? { nativeHandle: { kind: 'acp',
        adapterId: changed === 'adapter' ? 'replacement-adapter' : h.binding.adapterId,
        sessionId: changed === 'native-session' ? 'replacement-session' : h.binding.sessionId } } : {}),
      ...(changed === 'run' ? { run: { runId: 'replacement-run' }, pendingInteraction: { request: { ...before.pendingInteraction!.request,
        evidence: { ...before.pendingInteraction!.request.evidence, run: { runId: 'replacement-run' } } } } } : {}),
      ...(changed === 'request' ? { pendingInteraction: { request: { ...before.pendingInteraction!.request, title: 'Replacement request content' } as typeof before.pendingInteraction.request } } : {}) })
    await h.inner.registry.load('local')
    return await respond(input, context)
  })
  const reply = vi.spyOn(transport.client, 'respondAgentInteraction')
  await click(button(view.element, 'Deny original ACP'))
  await vi.waitFor(() => expect(reply).toHaveBeenCalledOnce())
  await act(async () => { await expect(reply.mock.results[0]!.value).rejects.toBeDefined() })
  if (changed === 'request') await expect(reply.mock.results[0]!.value).rejects.toMatchObject({
    code: 'UNKNOWN_AGENT_INTERACTION', detail: 'interaction_unclaimed', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } })
  const phase = changed === 'request' ? 'rejected' : 'unknown'
  await vi.waitFor(() => expect(saved().responses[0]?.[1].phase).toBe(phase))
  expect(view.element.textContent).toMatch(/STALE_AGENT_SESSION|AGENT_INTERACTION_UNCONFIRMED|UNKNOWN_AGENT_INTERACTION|AGENT_INTERACTION_RESPONSE_CONFLICT/)
  expect(h.decisions).toEqual([])
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
  expect(saved().responses[0][1].original.input.expectedRequest.id).toBe(h.request.id)
  expect(editor(view.element).textContent).toContain('New draft after the original request')
}, 15000)


it('keeps two authenticated Host owners with the same Session Run and request IDs independent across a delayed original receipt', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(_historyTailFixtureEpoch(0, 0, 1))
  const first = await mobileHook('mobile-shared-request'); closes.push(first.close)
  const second = await mobileHook('mobile-shared-request'); closes.push(second.close)
  clock.mockRestore()
  expect(first.request).toEqual(second.request)
  vi.spyOn(first.client, 'connect').mockResolvedValue(); vi.spyOn(second.client, 'connect').mockResolvedValue()
  const a = await authenticatedConsumer(first.client, first.root, OPERATION_SESSION_ID)
  const b = await authenticatedConsumer(second.client, second.root, OPERATION_SESSION_ID, 'other-runtime')
  const original = a.client.respondAgentInteraction.bind(a.client), release = deferred<void>()
  const respondA = vi.spyOn(a.client, 'respondAgentInteraction').mockImplementation(async input => { const receipt = await original(input); await release.promise; return receipt })
  const respondB = vi.spyOn(second.client, 'respondAgentInteraction')
  const surface = (client: typeof a.client) => <MobileConversationSurface client={client} agentSessionId={OPERATION_SESSION_ID}
    connection={{ state: 'connected', message: 'Authenticated selected owner' }} platform={createBrowserPlatform()} />
  const view = await mount(surface(a.client)), label = first.request.options.find(option => option.id === 'reject-once')!.label
  try {
    await vi.waitFor(() => expect(view.element.querySelector('[data-request-id="mobile-shared-request"]')).not.toBeNull())
    await click(button(view.element, label))
    expect(await first.callback).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } })
    const frozen = structuredClone(saved().responses[0][1].original)
    await view.render(surface(b.client))
    await vi.waitFor(() => expect(button(view.element, label).disabled).toBe(false))
    await paste(view.element, 'New draft on the selected owner')
    await act(async () => release.resolve())
    await act(async () => { await respondA.mock.results[0]!.value })
    expect(view.element.querySelector('[data-request-id] [data-original-response]')).toBeNull()
    expect(button(view.element, label).disabled).toBe(false)
    await click(button(view.element, label))
    await vi.waitFor(() => expect(respondB).toHaveBeenCalledOnce())
    expect(await second.callback).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } })
    await vi.waitFor(() => expect(saved().responses).toHaveLength(2))
    expect(saved().responses.find(([, attempt]: [string, { original: typeof frozen }]) => attempt.original.runtimeId === frozen.runtimeId)[1].original).toEqual(frozen)
    const other = respondB.mock.calls[0]![0]
    expect(other.operationId).not.toBe(frozen.input.operationId)
    expect(editor(view.element).textContent).toContain('New draft on the selected owner')
    await view.render(surface(a.client))
    await vi.waitFor(() => expect(view.element.querySelector('[data-original-response]')?.getAttribute('data-original-response')).toBe(frozen.input.operationId))
    await click(button(view.element, '查询答复结果'))
    expect(await first.client.inspectAgentInteractionOperation(frozen.input)).toMatchObject({ operationId: frozen.input.operationId, delivery: 'hook-written' })
    expect(first.inner.kernel.input).not.toHaveBeenCalled(); expect(second.inner.kernel.input).not.toHaveBeenCalled()
  } finally { release.resolve() }
}, 15000)


it('authenticated Mobile pages the original captured stream beyond the recent window with complete fragmented UTF8 and no native source', async () => {
  const f = await authenticatedFixture()
  const provider = f.core.providers.get('codex') as AgentProvider & Required<Pick<AgentProvider, 'readSessionHistoryPage'>>
  vi.spyOn(provider, 'readSessionHistoryPage').mockRejectedValue(new Error('Original native source unavailable'))
  vi.spyOn(provider, 'readConversationChanges').mockRejectedValue(new Error('Original native source unavailable'))
  const items: AgentTimelineItem[] = Array.from({ length: 720 }, (_, index) => ({ id: `retained-mobile:${index}`, agentSessionId: sid,
    kind: 'user_message', source: 'user', status: 'complete', authorHuman: true, publicContent: 'confirmed', title: 'Original retained input',
    content: index === 1 ? `Complete 原文中🙂\n${'原文中🙂\n'.repeat(8000)}END retained` : `Complete retained ${index}`, createdAt: index + 1, updatedAt: index + 1 }))
  for (const item of items) await f.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item })
  const raw = vi.spyOn(f.store, 'readCapturedHistory')
  const onStatusChange = vi.fn()
  const read = f.client.readAgentConversation.bind(f.client)
  const reads = vi.spyOn(f.client, 'readAgentConversation')
  const view = await mount(f.surface(onStatusChange))
  await vi.waitFor(() => expect(reads).toHaveBeenCalled())
  expect(await reads.mock.results[0]!.value).toMatchObject({ sourceHostId: 'local', agentSessionId: sid })
  const latest = await waitForElement(view.element, '[data-message-id="captured:retained-mobile:719"] .log-turn__body')
  expect(latest.textContent).toBe('Complete retained 719')
  await paste(view.element, 'Original retained draft')
  await vi.waitFor(() => expect(view.element.textContent).toContain('Original native source unavailable'))
  const feed = view.element.querySelector<HTMLElement>('.mobile-conversation__reading')!
  const retained = '[data-message-id^="captured:retained-mobile:"]'
  const initialRows = feed.querySelectorAll(retained).length
  // Keep the original demand near the edge until two full captured pages supply its reserve.
  Object.defineProperties(feed, {
    clientHeight: { configurable: true, value: 400 },
    scrollHeight: { configurable: true, get: () => feed.querySelectorAll(retained).length * 40 },
    scrollTop: { configurable: true, get: () => feed.querySelectorAll(retained).length >= initialRows + 200 ? 2000 : 0, set() {} }
  })
  const failedSourceReads = vi.mocked(provider.readSessionHistoryPage).mock.calls.length
  await act(async () => { feed.dispatchEvent(new browser.WheelEvent('wheel', { deltaY: -100, bubbles: true }) as unknown as Event) })
  await vi.waitFor(() => expect(feed.querySelectorAll(retained).length, 'One gesture must admit both healthy captured pages').toBe(initialRows + 200), { timeout: 5000 })
  expect(vi.mocked(provider.readSessionHistoryPage).mock.calls.length, 'Advancing captured history must retain the native failure for explicit Retry').toBe(failedSourceReads)
  const originalIds = [...view.element.querySelectorAll<HTMLElement>('[data-message-id^="captured:retained-mobile:"]')].map(node => node.dataset.messageId?.slice(9))
  let foreignSource = true
  reads.mockImplementation(async (...args) => {
    const result = await read(...args)
    return foreignSource ? { ...result, sourceHostId: 'foreign-source' } : result
  })
  await vi.waitFor(() => expect(button(view.element, '更早消息').disabled).toBe(false))
  await click(button(view.element, '更早消息'))
  await vi.waitFor(() => expect(onStatusChange.mock.calls.at(-1)?.[0].readingIssue).toContain('Conversation data changed scope, version or shape.'))
  expect([...view.element.querySelectorAll<HTMLElement>('[data-message-id^="captured:retained-mobile:"]')].map(node => node.dataset.messageId?.slice(9))).toEqual(originalIds)
  expect(editor(view.element).textContent).toContain('Original retained draft')
  foreignSource = false
  for (let attempt = 0; attempt < 12 && !view.element.querySelector('[data-message-id="captured:retained-mobile:0"]'); attempt++) {
    const earlier = button(view.element, '更早消息')
    expect(earlier).toBeDefined(); await click(earlier!)
    await vi.waitFor(() => expect([...view.element.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '更早消息')?.disabled).not.toBe(true), { timeout: 8000 })
  }
  expect([...view.element.querySelectorAll<HTMLElement>('[data-message-id^="captured:retained-mobile:"]')].map(node => node.dataset.messageId?.slice(9))).toEqual(items.map(item => item.id))
  const large = view.element.querySelector<HTMLElement>('[data-message-id="captured:retained-mobile:1"]')!
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  await click(large.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!)
  expect(createHash('sha256').update(copy.mock.calls.at(-1)?.[0] ?? '').digest('hex')).toBe(createHash('sha256').update(items[1]!.content!).digest('hex'))
  expect(raw.mock.calls.length).toBeGreaterThan(7)
  expect(new Set(raw.mock.calls.map(([agentSessionId]) => agentSessionId))).toEqual(new Set([sid]))
  expect(new Set(raw.mock.calls.map(([, options]) => options?.limit))).toEqual(new Set([1, 100]))
  expect(f.authenticated.length).toBeGreaterThan(0); expect(f.writes).toHaveLength(0); expect(f.submit).not.toHaveBeenCalled(); expect(f.reply).not.toHaveBeenCalled()
  expect(editor(view.element).textContent).toContain('Original retained draft')
  expect(view.element.textContent).toContain('Original native source unavailable')
}, 20000)

it.each(['blurred', 'focused'] as const)('authenticated Mobile explicitly refreshes captured history with the original disclosure %s', async focus => {
  const f = await authenticatedFixture()
  const provider = f.core.providers.get('codex')
  vi.mocked(provider.readSessionHistoryPage!).mockRejectedValue(new Error('Native history is still unavailable'))
  vi.mocked(provider.readConversationChanges!).mockRejectedValue(new Error('Native history is still unavailable'))
  const append = (id: string, time: number, content: string) => f.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: {
    id, agentSessionId: sid, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Captured reply',
    content, createdAt: time, updatedAt: time
  } })
  await append('before-explicit-refresh', 1, 'Original captured Mobile history')
  const status = vi.fn<NonNullable<Parameters<typeof MobileConversationSurface>[0]['onStatusChange']>>()
  const view = await mount(f.surface(status))
  await vi.waitFor(() => expect(view.element.textContent).toContain('Original captured Mobile history'))
  const first = view.element.querySelector<HTMLButtonElement>('[data-captured-reply-observation="before-explicit-refresh"] button[aria-expanded]')!
  await paste(view.element, 'Keep this original Mobile draft')
  await act(async () => first.focus())
  await click(first)
  await vi.waitFor(() => expect(first.getAttribute('aria-expanded')).toBe('true'))
  await click(first)
  expect(first.getAttribute('aria-expanded')).toBe('false')
  if (focus === 'blurred') await act(async () => first.blur())
  await append('after-explicit-refresh', 2, 'New captured Mobile history')
  expect(view.element.textContent).not.toContain('New captured Mobile history')

  const reads = vi.spyOn(f.client, 'readAgentConversation')
  await act(async () => { await status.mock.lastCall![0].refresh() })
  const [initial, ...continuations] = reads.mock.calls.map(([input]) => input)
  expect(initial).toMatchObject({ hostId: 'local', agentSessionId: sid })
  expect(initial?.cursor).toBeUndefined()
  const firstPage = await reads.mock.results[0]!.value
  const opening = firstPage.coverage.flatMap(row => row.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')?.continuation
  expect(continuations.map(input => [input.hostId, input.agentSessionId, input.cursor])).toEqual(opening ? [['local', sid, opening]] : [])
  const summary = () => view.element.querySelector<HTMLButtonElement>('[data-conversation-reply-snapshot-summary]')
  await vi.waitFor(() => expect(summary()?.getAttribute('aria-expanded')).toBe(focus === 'focused' ? 'true' : 'false'))
  expect(summary()?.textContent).toContain('2 条')
  expect(first.getAttribute('aria-expanded')).toBe('false')
  if (focus === 'focused') {
    expect(document.activeElement).toBe(first)
    expect(first.closest('[hidden],[inert]')).toBeNull()
  } else {
    await click(summary()!)
  }
  for (const [id, content] of [['before-explicit-refresh', 'Original captured Mobile history'], ['after-explicit-refresh', 'New captured Mobile history']]) {
    const row = view.element.querySelector<HTMLElement>(`[data-captured-reply-observation="${id}"]`)!
    expect(row.closest('[hidden],[inert]')).toBeNull()
    await click(row.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!)
    await vi.waitFor(() => expect(row.querySelector('.log-turn__body')?.textContent).toBe(content))
  }
  expect(status.mock.lastCall![0].readingIssue).toContain('Native history is still unavailable')
  expect(editor(view.element).textContent).toContain('Keep this original Mobile draft')
  expect(f.writes).toHaveLength(0)
})

it('authenticated Mobile reads confirmed source labels from the original Core event without extra reads or Runtime actions',async()=>{
  const f=await authenticatedFixture()
  const item:AgentTimelineItem={id:'confirmed-hook-source',agentSessionId:sid,kind:'assistant_message',source:'native-hook',status:'complete',title:'Recorded observation',content:'Original observed contribution',createdAt:_historyTailFixtureEpoch(0, 0, 1),updatedAt:_historyTailFixtureEpoch(0, 0, 1),
    conversation:{sameEvent:{hostId:'local',agentSessionId:sid,source:{kind:'native',...source,recordId:question.id}}}}
  await f.store.applyTimelineMutation({type:'append',agentSessionId:sid,item})
  const history=vi.mocked(f.core.providers.get('codex').readSessionHistoryPage!), pageRead=vi.spyOn(f.client,'readAgentConversation')
  const view=await mount(f.surface())
  await vi.waitFor(()=>expect(view.element.querySelectorAll('[data-conversation-event-id]')).toHaveLength(1))
  expect(view.element.querySelectorAll('.log-turn__meta [data-conversation-source]')).toHaveLength(0)
  await vi.waitFor(() => expect(history).toHaveBeenCalled())
  expect(pageRead).toHaveBeenCalled()
  const counts=[history.mock.calls.length,pageRead.mock.calls.length]
  await click(view.element.querySelector<HTMLButtonElement>('.conversation-input-details__toggle')!)
  await vi.waitFor(()=>expect(view.element.querySelectorAll('.conversation-input-details__body [data-conversation-source]')).toHaveLength(2))
  expect(view.element.querySelectorAll('[data-conversation-event-id]')).toHaveLength(1)
  expect([...view.element.querySelectorAll<HTMLElement>('.conversation-input-details__body [data-conversation-source]')].map(n=>n.dataset.conversationSource).sort()).toEqual(['native','native-hook'])
  expect(view.element.textContent).toContain('原生对话');expect(view.element.textContent).not.toContain('Authenticated Terminal')
  expect([history.mock.calls.length,pageRead.mock.calls.length]).toEqual(counts)
  expect(view.element.querySelector('[aria-label="会话提问"]')).not.toBeNull()
  expect(f.writes).toHaveLength(0);expect(f.submit).not.toHaveBeenCalled();expect(f.reply).not.toHaveBeenCalled()
})

it('authenticated Mobile preserves detached reading when layout restoration lands near the tail', async () => {
  const sizes: Array<{ targets: Set<Element>; callback: ResizeObserverCallback }> = []
  const visibility: Array<{ targets: Set<Element>; callback: IntersectionObserverCallback; options?: IntersectionObserverInit }> = []
  const originalResize = browser.ResizeObserver, originalIntersection = browser.IntersectionObserver
  class Sizes {
    targets = new Set<Element>()
    constructor(readonly callback: ResizeObserverCallback) { sizes.push(this) }
    observe(node: Element) { this.targets.add(node) }
    unobserve(node: Element) { this.targets.delete(node) }
    disconnect() { this.targets.clear() }
  }
  class Visibility {
    targets = new Set<Element>()
    constructor(readonly callback: IntersectionObserverCallback, readonly options?: IntersectionObserverInit) { visibility.push(this) }
    observe(node: Element) { this.targets.add(node) }
    unobserve(node: Element) { this.targets.delete(node) }
    disconnect() { this.targets.clear() }
  }
  Object.assign(browser, { ResizeObserver: Sizes, IntersectionObserver: Visibility })
  closes.push(async () => { Object.assign(browser, { ResizeObserver: originalResize, IntersectionObserver: originalIntersection }) })
  const f = await authenticatedFixture()
  const anchor = { id: 'reading-anchor', kind: 'assistant-message' as const, contentParts: [{ kind: 'text' as const, text: 'Original mobile anchor remains readable.' }] }
  f.setRecent({ ...page(), items: [anchor], nextCursor: null })
  const view = await mount(f.surface())
  await vi.waitFor(() => expect(view.element.querySelector('[data-native-record-id="reading-anchor"]')).not.toBeNull())
  const feed = view.element.querySelector<HTMLElement>('.mobile-conversation__reading')!
  const original = view.element.querySelector<HTMLElement>('[data-native-record-id="reading-anchor"]')!
  let top = 600, height = 1000, anchorPosition = 100
  Object.defineProperties(feed, {
    clientHeight: { configurable: true, get: () => 400 }, scrollHeight: { configurable: true, get: () => height },
    scrollTop: { configurable: true, get: () => top, set: value => { top = Math.max(0, Math.min(value, height - 400)) } }
  })
  feed.getBoundingClientRect = () => new DOMRect(0, 0, 390, 400)
  original.getBoundingClientRect = () => new DOMRect(0, anchorPosition - top, 390, 80)
  const scroll = async (value: number) => { await act(async () => { feed.scrollTop = value; feed.dispatchEvent(new Event('scroll', { bubbles: true })) }) }
  await scroll(600); await scroll(100)
  expect(view.element.querySelector('.mobile-reading-latest')).not.toBeNull()
  const visible = visibility.find(value => value.options?.root === feed && value.options.rootMargin === '600px 0px')!
  expect(visible.targets.has(original)).toBe(true)
  await act(async () => visible.callback([{ target: original, isIntersecting: true }] as IntersectionObserverEntry[], {} as IntersectionObserver))
  const offset = original.getBoundingClientRect().top
  // A late layout change above the reader and a shorter tail put the restored
  // original anchor near the end. Geometry does not grant a new follow intent.
  anchorPosition += 120; height = 620
  const resized = sizes.find(value => value.targets.has(feed))!
  await act(async () => resized.callback([], {} as ResizeObserver))
  expect(feed.scrollTop).toBe(220); expect(original.getBoundingClientRect().top).toBe(offset)
  await scroll(220)
  expect(view.element.querySelector('.mobile-reading-latest'), 'The loaded tail is already in view').toBeNull()
  height = 1100
  const later: AgentTimelineItem = { id: 'later-tail', agentSessionId: sid, kind: 'assistant_message', source: 'native-hook',
    status: 'complete', title: 'Later original reply', content: 'A later original reply must not pull the reader away.',
    createdAt: _historyTailFixtureEpoch(0, 0, 2), updatedAt: _historyTailFixtureEpoch(0, 0, 2) }
  await act(async () => Reflect.get(f.core, 'persistAndPublishTimeline').call(f.core,
    { type: 'append', agentSessionId: sid, item: later }, { source: 'agentmux', observedAt: later.updatedAt }, 'local'))
  await vi.waitFor(() => expect(view.element.textContent).toContain('A later original reply must not pull the reader away.'))
  await act(async () => resized.callback([], {} as ResizeObserver))
  expect(feed.scrollTop).toBe(220); expect(original.getBoundingClientRect().top).toBe(offset)
  expect(view.element.querySelector('[data-native-record-id="reading-anchor"]')).toBe(original)
  expect(view.element.querySelector('.mobile-reading-latest')).not.toBeNull()
  expect(f.authenticated.length).toBeGreaterThan(0); expect(f.writes).toHaveLength(0); expect(f.submit).not.toHaveBeenCalled()
}, 15000)

it('keeps detached Mobile reading when the browser clamps a shorter viewport before reporting resize', async () => {
  const f = await authenticatedFixture()
  const view = await mount(f.surface())
  await vi.waitFor(() => expect(view.element.querySelector('[data-native-record-id]')).not.toBeNull())
  const feed = view.element.querySelector<HTMLElement>('.mobile-conversation__reading')!
  let height = 1100, top = 700
  Object.defineProperties(feed, {
    clientHeight: { configurable: true, get: () => 400 },
    scrollHeight: { configurable: true, get: () => height },
    scrollTop: { configurable: true, get: () => top, set: value => { top = Math.max(0, Math.min(value, height - 400)) } }
  })
  const scroll = async (value: number) => {
    await act(async () => { feed.scrollTop = value; feed.dispatchEvent(new Event('scroll', { bubbles: true })) })
  }
  await scroll(700)
  await scroll(400)
  expect(view.element.querySelector('.mobile-reading-latest')).not.toBeNull()

  height = 600
  await scroll(400)
  expect(feed.scrollTop).toBe(200)
  expect(view.element.querySelector('.mobile-reading-latest'), 'The clamped tail is already in view').toBeNull()

  height = 1100
  await scroll(200)
  expect(feed.scrollTop).toBe(200)
  const latest = view.element.querySelector<HTMLButtonElement>('.mobile-reading-latest')!
  expect(latest, 'The reader can return to the latest when there is content beyond the viewport').not.toBeNull()
  await click(latest)
  expect(feed.scrollTop).toBe(700)
  expect(view.element.querySelector('.mobile-reading-latest')).toBeNull()
})

it('authenticated Mobile admits new neighbors around a selected captured version and holds only its replacement body', async () => {
  const f = await authenticatedFixture()
  const original: AgentTimelineItem = { id: 'mobile-selected-captured', agentSessionId: sid, kind: 'assistant_message',
    source: 'native-hook', status: 'complete', title: 'Original captured answer', content: 'Original mobile captured words stay selected.',
    createdAt: _historyTailFixtureEpoch(0, 0, 1), updatedAt: _historyTailFixtureEpoch(0, 0, 1) }
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: original })
  const frames: import('@agentmux/core/conversation').ConversationChangesPage[] = [], readChanges = f.core.readConversationChanges.bind(f.core)
  vi.spyOn(f.core, 'readConversationChanges').mockImplementation(async (...args) => {
    const page = await readChanges(...args); if (page.window.complete) frames.push(page); return page
  })
  const view = await mount(f.surface()), bodyNode = () => view.element.querySelector<HTMLElement>('[data-message-id="mobile-selected-captured"] .log-turn__body')
  const disclosure = () => view.element.querySelector<HTMLButtonElement>('[data-captured-reply-observation="mobile-selected-captured"] .conversation-reply-observation__toggle')
  await vi.waitFor(() => expect(disclosure(), view.element.textContent ?? '').not.toBeNull())
  await click(disclosure()!)
  await vi.waitFor(() => { expect(bodyNode()?.textContent).toBe(original.content); expect(frames.length).toBeGreaterThan(0) })
  await paste(view.element, 'Unsent original mobile draft')
  const body = bodyNode()!, text = body.querySelector('p')!.firstChild!, range = document.createRange(), selection = window.getSelection()!
  range.selectNodeContents(text); selection.removeAllRanges(); selection.addRange(range)
  closes.push(async () => { selection.removeAllRanges() })
  const publish = async (item: AgentTimelineItem) => Reflect.get(f.core, 'persistAndPublishTimeline').call(f.core,
    { type: 'upsert', agentSessionId: sid, item }, { source: 'agentmux', observedAt: item.updatedAt }, 'local')
  await act(async () => publish({ ...original, id: 'mobile-captured-neighbor', content: 'A new independent mobile neighbor.',
    createdAt: _historyTailFixtureEpoch(0, 0, 2), updatedAt: _historyTailFixtureEpoch(0, 0, 2) }))
  const summary = () => view.element.querySelector<HTMLButtonElement>('[data-conversation-reply-snapshot-summary]')
  await vi.waitFor(() => expect(summary()?.textContent).toContain('2 条'))
  expect(summary()?.getAttribute('aria-expanded')).toBe('true')
  expect(body.closest('[hidden],[inert]')).toBeNull()
  expect(bodyNode()).toBe(body); expect(text.isConnected).toBe(true)
  expect(selection.getRangeAt(0)).toBe(range); expect(range.toString()).toBe(original.content)
  const neighbor = view.element.querySelector<HTMLElement>('[data-captured-reply-observation="mobile-captured-neighbor"]')!
  expect(neighbor.closest('[hidden],[inert]')).toBeNull()
  await click(neighbor.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!)
  await vi.waitFor(() => expect(neighbor.querySelector('.log-turn__body')?.textContent).toBe('A new independent mobile neighbor.'))
  const changed = { ...original, content: 'A later body for the same mobile captured record.', updatedAt: _historyTailFixtureEpoch(0, 0, 3) }
  await act(async () => publish(changed))
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(frames.some(frame => frame.items.some(entry => entry.kind === 'item' && entry.item.records.some(record =>
      record.original.kind === 'captured' && record.original.item.id === original.id && record.original.item.content === changed.content))),
    'The authenticated Core frame must contain the replacement before DOM protection is asserted').toBe(true)
  })
  expect(bodyNode()).toBe(body); expect(body.textContent, 'The selected original version stays readable').toBe(original.content)
  expect(view.element.textContent).not.toContain(changed.content); expect(text.isConnected).toBe(true)
  expect(selection.getRangeAt(0)).toBe(range); expect(range.toString()).toBe(original.content)
  await act(async () => { selection.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
  await vi.waitFor(() => expect(bodyNode()?.textContent, 'Clearing the original Range admits the pending replacement').toBe(changed.content))
  expect(view.element.querySelectorAll('[data-message-id="mobile-selected-captured"]')).toHaveLength(1)
  expect(disclosure()?.getAttribute('aria-expanded')).toBe('true')
  expect(view.element.textContent).toContain('A new independent mobile neighbor.')
  expect(editor(view.element).textContent).toBe('Unsent original mobile draft')
  expect(f.client.agentSession(sid).run.runId).toBe(RUN_ID)
  expect(f.authenticated.length).toBeGreaterThan(0); expect(new Set(f.authenticated)).toEqual(new Set([f.device.deviceId]))
  expect(f.writes).toHaveLength(0); expect(f.submit).not.toHaveBeenCalled(); expect(f.reply).not.toHaveBeenCalled(); expect(f.openTerminal).not.toHaveBeenCalled()
})

it('authenticated Mobile shows submission activity only for the original exact source read and settles its canonical card', async () => {
  const body = 'Original shared submission stays distinct from equal native content.'
  const row = (id: string) => ({ type: 'user', uuid: id, sessionId: 'native-main', message: { role: 'user', content: body } })
  const native = await nativeHistoryFixture('claude', jsonl([row('original-unrelated')])); closes.push(native.close)
  // Only Runtime connection/identity is controlled. Native records, Core
  // membership, authenticated HTTP/Hosted and the Mobile consumer stay real.
  const inner = native.client as unknown as { connected: boolean; registry: { load(host: string): Promise<void> }; kernel: Record<string, any> }
  await inner.registry.load('local'); inner.connected = true
  inner.kernel.isConnected = () => true
  inner.kernel.identity = () => ({ daemonInstanceId: 'private-mobile-runtime', protocolVersion: 1, buildIdentity: 'fixture' })
  vi.spyOn(native.client, 'connect').mockResolvedValue()
  vi.spyOn(inner.kernel, 'list').mockResolvedValue([])
  const f = await authenticatedConsumer(native.client, native.root, native.session.agentSessionId)
  const target = { hostId: 'local', agentSessionId: native.session.agentSessionId, source: { kind: 'native' as const, providerId: 'claude', nativeSessionId: 'native-main', recordId: 'canonical-input' } }
  let submitted!: AgentTimelineItem
  for (const [id, exact] of [['known-submission', true], ['unrelated-submission', false]] as const) {
    const item: AgentTimelineItem = { id, agentSessionId: native.session.agentSessionId, kind: 'user_message', source: 'user', status: 'complete', authorHuman: true, title: 'Original submission', content: body,
      createdAt: _historyTailFixtureEpoch(0, 0, 1), updatedAt: _historyTailFixtureEpoch(0, 0, 1), ...(exact ? { conversation: { sameEvent: target } } : {}) }
    if (exact) submitted = item
    await native.store.applyTimelineMutation({ type: 'append', agentSessionId: native.session.agentSessionId, item })
  }
  const view = await mount(f.surface()), submission = (id = 'known-submission') => view.element.querySelector<HTMLElement>(`[data-message-id="captured:${id}"]`)!
  await vi.waitFor(() => { expect(submission()).not.toBeNull(); expect(view.element.querySelector('[data-native-record-id="original-unrelated"]')).not.toBeNull() })
  expect(submission().querySelector('.log-turn__body')?.textContent).toBe(body)
  await click(submission().querySelector<HTMLButtonElement>('[aria-label="Message details"]')!)
  expect(submission().querySelector('.conversation-input-details__body')?.textContent).toContain('known-submission')
  // The first cards can be readable while the original source catches up.
  await vi.waitFor(() => expect(submission().querySelector('[data-icon-animation]')).toBeNull())
  let release!: () => void, once = true
  const real = native.client.readConversationChanges.bind(native.client); closes.push(async () => release?.())
  vi.spyOn(native.client, 'readConversationChanges').mockImplementation(async (input, options) => {
    const result = await real(input, options)
    if (once && result.items.some(unit => unit.kind === 'item' && unit.item.records.some(record => record.original.item.id === 'canonical-input'))) {
      once = false; await new Promise<void>(resolve => { release = resolve })
    }
    return result
  })
  await appendFile(native.path, jsonl([row('canonical-input')]))
  await Reflect.get(native.client, 'persistAndPublishTimeline').call(native.client, { type: 'upsert', agentSessionId: native.session.agentSessionId, item: { ...submitted, updatedAt: _historyTailFixtureEpoch(0, 0, 2) } })
  await vi.waitFor(() => expect(typeof release).toBe('function'))
  await vi.waitFor(() => expect(submission().querySelector('[data-icon-animation="spin"]')).not.toBeNull())
  expect(submission('unrelated-submission').querySelector('[data-icon-animation]')).toBeNull()
  expect(view.element.querySelector('[data-native-record-id="canonical-input"]')).toBeNull()
  await act(async () => release())
  await vi.waitFor(() => expect(view.element.querySelector('[data-native-record-id="canonical-input"]'), view.element.textContent ?? '').not.toBeNull())
  expect(submission()).toBeNull(); expect(submission('unrelated-submission')).not.toBeNull()
  const nativeCard = view.element.querySelector<HTMLElement>('[data-native-record-id="canonical-input"]')!
  expect(nativeCard.querySelector('.log-turn__body')?.textContent).toBe(body)
  await click(nativeCard.querySelector<HTMLButtonElement>('[aria-label="Message details"]')!)
  const accepted = nativeCard.querySelector<HTMLElement>('[data-submission-record]')!, acceptedDetail = accepted.querySelector<HTMLDetailsElement>('details')!
  expect(view.element.querySelectorAll('[data-original-contribution]')).toHaveLength(0)
  expect(acceptedDetail.open).toBe(false); expect(accepted.querySelector('summary')?.textContent).toContain('对话已收录')
  expect(accepted.getAttribute('data-native-readable')).toBe('true')
  expect(accepted.querySelector('summary')?.textContent).toContain('对话记录'); expect(accepted.querySelector('summary time')).not.toBeNull()
  expect(accepted.querySelector('.log-turn__body')).toBeNull()
  await act(async () => { acceptedDetail.open = true; acceptedDetail.dispatchEvent(new Event('toggle')) })
  expect(accepted.querySelector('.log-turn__body')?.textContent).toBe(body)
  expect(accepted.querySelector('[aria-label="Copy message"]')).not.toBeNull(); expect(accepted.querySelector('[aria-label="Message details"]')).not.toBeNull()
  expect([...accepted.querySelectorAll('summary')].some(summary => summary.textContent === '原始记录 JSON')).toBe(true)
  expect(view.element.querySelector('[data-native-record-id="canonical-input"] [data-icon-animation]')).toBeNull()
  expect(native.controls.slice(0, 5).map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0]); expect(f.openTerminal).not.toHaveBeenCalled()
})

it('authenticated Mobile changes only the original native model and resolves a lost HTTP reply through the original Core receipt', async () => {
  const f = await authenticatedFixture()
  f.state.kernel.creationRuntimeIdentity = () => ({ runtimeId: 'model-native-runtime', instanceId: 'model-native-instance', protocolVersion: 1, buildIdentity: 'fixture' })
  let model = 'model-small'
  const configuration = () => ({ revision: 'revision-' + model, options: [{ id: 'engine', name: 'Engine', type: 'select' as const,
    category: 'model', currentValue: model, choices: [{ value: 'model-small', name: 'Small model' }, { value: 'model-large', name: 'Large model' }] }] })
  const provider = f.core.providers.get(source.providerId)
  provider.observeConfiguration = async () => ({ dispose() {} })
  const read = vi.fn(async () => configuration())
  provider.readConfiguration = read
  const write = vi.fn<NonNullable<AgentProvider['setConfiguration']>>(async (_context, nativeId, input) => {
    expect(nativeId).toBe(source.nativeSessionId)
    expect(input).toMatchObject({ expectedRevision: 'revision-model-small', configId: 'engine', value: 'model-large' })
    model = String(input.value)
    return configuration()
  })
  provider.setConfiguration = write
  const client = await connectHostedAgentMux({ rpc: f.rpc, sessions: 'summary',
    forwardRpc: async (method, params, context) => {
      const result = await f.rpc.call(method, params, { ...(context?.signal ? { signal: context.signal } : {}),
        ...(context?.runtimeFence ? { runtimeFence: context.runtimeFence } : {}) })
      if (method === 'agent.configuration.set') throw new Error('回执在原操作完成后丢失。')
      return result
    } })
  closes.push(() => client.dispose())
  const view = await mount(<MobileConversationSurface client={client} agentSessionId={sid} connection={{ state: 'connected', message: '原 Mac' }} platform={createBrowserPlatform()} />)
  const trigger = await waitForElement(view.element, '.mobile-model-picker')
  expect(read).not.toHaveBeenCalled()
  await click(trigger)
  const menu = await waitForElement(document, '.mobile-model-menu')
  await waitForElement(menu, '[data-choice]:not(:disabled)')
  await click(button(menu, 'Large model'))
  await vi.waitFor(() => expect(menu.textContent).toContain('回执在原操作完成后丢失'))
  const intent = getDeviceWorkface().modelIntent('original-runtime', sid)!
  expect(intent.request.target).toMatchObject({ runtimeId: 'model-native-runtime', agentSessionId: sid, expectedRun: { runId: RUN_ID } })
  const receipt = await f.core.inspectAgentConfiguration({ hostId: 'local', agentSessionId: sid, operationId: intent.request.operationId })
  expect(receipt).toMatchObject({ kind: 'operation', operation: { actor: { kind: 'device', id: f.device.deviceId }, outcome: 'applied', value: 'model-large' } })
  await click(button(menu, '核对原回执'))
  await vi.waitFor(() => expect(menu.textContent).toContain('原切换请求已生效'))
  expect(getDeviceWorkface().modelIntent('original-runtime', sid)).toBeUndefined()
  expect(write).toHaveBeenCalledOnce()
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.writes).toEqual([])
}, 20000)
