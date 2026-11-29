// @vitest-environment happy-dom
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import '../../mobile/test/device-locks'
import { act, createRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import type { AgentTimelineItem, AgentSessionUserMessage } from '@agentmux/core'
import type { ComposerInsertionHandle } from '@agentmux/client-ui/composer-insertion'
import { readCapturedHistoryOpening } from '../../../packages/core/src/captured-history'
import { holdSourceOpening, type HistoryPageProvider } from '../../../packages/core/test/helpers/settled-conversation-opening'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { AgentMuxHostedRuntimeService } from '../../../packages/core/src/hosted-runtime-service'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { connectHostedAgentMux } from '../../../packages/core/src/hosted-client'
import { MobileConversationHeaderFixture } from '../../mobile/test/conversation-header-fixture'
import { button, click, editor, paste } from '../../mobile/test/conversation-fixture'
import { createBrowserPlatform } from '../../mobile/src/platform/browser'
import { emptyDeviceWorkface, getDeviceWorkface } from '../../mobile/src/recovery/device-workface'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { createClientUiRoot } from './helpers/client-ui-render'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { useComposerInputHistory } from '../src/renderer/src/lib/use-composer-input-history'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'

const closes: Array<() => unknown | Promise<unknown>> = []
let originalStore: ReturnType<typeof useAppStore.getState>
const prose = 'One request and its two original source records.'
const draft = 'Keep the unsent draft'
const nativeId = 'native:claude:native-main:original-native', capturedId = 'captured:original-captured'
async function wait(check: () => void) {
  const deadline = performance.now() + 6000
  for (;;) {
    try { check(); return }
    catch (error) { if (performance.now() >= deadline) throw error }
    await act(async () => { await new Promise(requestAnimationFrame) })
  }
}
const orders = ['captured', 'native'] as const

function expectOriginals(messages: readonly AgentSessionUserMessage[]) {
  expect(messages.map(message => message.id).sort()).toEqual([capturedId, nativeId])
  for (const message of messages) {
    expect(message.author).toEqual({ kind: message.id === capturedId ? 'human' : 'unknown' })
    expect(message.content).toBe(prose)
    expect(message.sourceRecord?.record.source.recordId).toBe(message.rawId)
  }
}
beforeEach(async () => {
  originalStore = useAppStore.getState()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = vi.fn()
  localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
})
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close()
  useAppStore.setState(originalStore, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
})
function mount() {
  const host = document.createElement('div'); document.body.append(host)
  const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  return { host, root }
}
async function seed(first: typeof orders[number]) {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'original-native', sessionId: 'native-main',
    message: { role: 'user', content: prose } }]))
  closes.push(f.close)
  const unavailable = new Error('No Runtime in this stored-history fixture')
  const connect = vi.spyOn(f.client['kernel'], 'connect').mockRejectedValue(unavailable)
  for (const control of f.controls) control.mockRejectedValue(unavailable)
  const item: AgentTimelineItem = { id: 'original-captured', agentSessionId: f.session.agentSessionId,
    kind: 'user_message', source: 'user', status: 'complete', title: 'Original input', content: prose,
    authorHuman: true, publicContent: 'confirmed', createdAt: fixtureEpoch(0, 0, 1), updatedAt: fixtureEpoch(0, 0, 1),
    conversation: { sameEvent: { hostId: 'local', agentSessionId: f.session.agentSessionId,
      source: { kind: 'native', providerId: 'claude', nativeSessionId: 'native-main', recordId: 'original-native' } } } }
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId, item })
  // Let the production watch finish the opening. Deliver query pages separately
  // so neither query can supply an original missing from the mounted reader.
  const peer = holdSourceOpening(), pages = holdSourceOpening()
  closes.push(peer.resolve, pages.resolve)
  if (first === 'native') {
    const read = f.store[readCapturedHistoryOpening].bind(f.store)
    vi.spyOn(f.store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => { await peer.promise; return read(...args) })
  } else {
    const provider = f.client.providers.get('claude') as HistoryPageProvider
    const read = provider.readSessionHistoryPage.bind(provider)
    vi.spyOn(provider, 'readSessionHistoryPage').mockImplementation(async (...args) => { await peer.promise; return read(...args) })
  }
  const opening = vi.spyOn(f.client, 'readAgentConversation')
  const finishOpening = async () => {
    const frame: Awaited<ReturnType<typeof f.client.readAgentConversation>> = await opening.mock.results[0]!.value
    expect(frame.window.complete).toBe(true)
    expect(frame.window.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual([first])
    expect(frame.coverage.flatMap(source => source.gaps.map(gap => gap.code))).toContain('AGENT_CONVERSATION_SOURCE_OPENING')
    await act(async () => peer.resolve())
  }
  const noControls = () => {
    expect(connect).not.toHaveBeenCalled()
    for (const control of f.controls) expect(control).not.toHaveBeenCalled()
  }
  return { ...f, pages, finishOpening, noControls }
}

it.each(orders)('Composer recalls one input from two originals, %s opens first', async first => {
  const f = await seed(first); await desktopConversationReadBridge(f, closes)
  const session = { ...composerSession(f.session.agentSessionId, 'claude'),
    control: { kind: 'agent' as const, hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run } }
  const timeline = await f.client.sessionTimeline(f.session.agentSessionId)
  useAppStore.setState({ config: composerConfig, sessions: [session], timelines: { [session.id]: timeline }, agentComposerHistory: {}, agentComposerDrafts: { [session.id]: draft } })
  const query = vi.spyOn(api.sessions, 'readHistory').mockImplementation(async (reference, input, options) => {
    const page = await f.client.readAgentSessionHistory({ ...input, ...reference }, options)
    await f.pages.promise
    return page
  })
  let history!: ReturnType<typeof useComposerInputHistory>
  const insertion = createRef<ComposerInsertionHandle>()
  function Consumer() {
    history = useComposerInputHistory({ sessionId: session.id, control: session.control, visible: true, readOnly: false, insertion, timeline })
    return <output>{history.entries.join('|')}</output>
  }
  const { root } = mount(); await act(async () => root.render(<Consumer />))
  expect(query).not.toHaveBeenCalled()
  await act(async () => history.setMailboxOpen(true))
  await wait(() => expect(history.inputs.map(input => input.source.kind)).toEqual([first]))
  await f.finishOpening()
  await wait(() => expect(history.inputs[0]?.records).toHaveLength(2))
  const verify = () => {
    expect(history.inputs).toHaveLength(1)
    const entity = history.inputs[0]!
    expect(entity.source.kind).toBe('native')
    expect(entity.author).toEqual({ kind: 'human' })
    expect(entity.records.map(record => record.original.item.id).sort()).toEqual(['original-captured', 'original-native'])
    expectOriginals(history.sourceMessages)
    expectOriginals(history.history.messages)
    expect(history.entries).toEqual([prose])
    expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe(draft)
  }
  expect(api.conversation.observeConversation).toHaveBeenCalled()
  expect(query).toHaveBeenCalledTimes(2)
  expect(history.history.loading).toBe(true)
  verify()
  await act(async () => f.pages.resolve())
  await wait(() => expect(history.history.complete).toBe(true))
  expect(query).toHaveBeenCalledTimes(2)
  expectOriginals(history.history.pages.flatMap(page => page.messages))
  verify()
  f.noControls()
})

it.each(orders)('Mobile opens both originals inside one input, %s opens first', async first => {
  const f = await seed(first)
  // Runtime activity is an unavailable controlled observation leaf. No Run control is exercised.
  vi.spyOn(f.client, 'connect').mockResolvedValue()
  vi.spyOn(f.client, 'connectRuntime').mockResolvedValue()
  vi.spyOn(f.client, 'statusAgent').mockRejectedValue(new Error('Activity observation unavailable in the isolated reader'))
  const hosted = new AgentMuxHostedRuntimeService(f.client, null, () => ({ runtimeId: 'original-isolated-runtime', ownerInstanceId: 'original-isolated-owner', protocolVersion: 2, processId: process.pid, availability: 'connected', ctxmux: null })); closes.push(() => hosted.dispose())
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'mobile-seeds.sock'), coreClients: () => [{ hostId: 'local', client: f.client }], hostedRuntime: () => hosted })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  const client = await connectHostedAgentMux({ rpc, waitForReady: false }); closes.push(() => client.dispose())
  const read = client.readAgentSessionHistory.bind(client), openTerminal = vi.fn()
  const query = vi.spyOn(client, 'readAgentSessionHistory').mockImplementation(async (...args) => {
    const page = await read(...args)
    await f.pages.promise
    return page
  })
  const { root, host } = mount()
  const sid = f.session.agentSessionId
  await act(async () => root.render(<MobileConversationHeaderFixture client={client} agentSessionId={sid}
    connection={{ state: 'connected', message: 'Original Host connected' }} platform={createBrowserPlatform()} onShowTerminal={openTerminal} />))
  const nativeKey = JSON.stringify([sid, 'native', 'claude', 'native-main', 'original-native'])
  const capturedKey = JSON.stringify([sid, 'captured', 'original-captured'])
  await wait(() => expect(host.querySelectorAll(`[data-message-source-key='${first === 'native' ? nativeKey : capturedKey}']`)).toHaveLength(1))
  await paste(host, draft)
  expect(query).not.toHaveBeenCalled()
  await click(host.querySelector('header .mobile-message-tools__trigger')!)
  const panel = document.querySelector<HTMLElement>('.mobile-message-tools')!
  const rows = () => [...panel.querySelectorAll<HTMLElement>('[data-input-history-id]')]
  await wait(() => expect(rows()).toHaveLength(1))
  const firstId = rows()[0]!.dataset.inputHistoryId
  await f.finishOpening()
  expect(firstId).toBe(first === 'native' ? nativeId : capturedId)
  await wait(() => expect(host.querySelectorAll('[data-native-record-id="original-native"]')).toHaveLength(1))
  await wait(() => expect(rows().map(row => row.dataset.inputHistoryId)).toEqual([nativeId]))
  const primary = rows()[0]!
  const expand = async (details: HTMLDetailsElement) => {
    await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  }
  await expand(primary.querySelector('details')!)
  await wait(() => expect(primary.querySelector('details.input-history__original')).not.toBeNull())
  const related = primary.querySelector<HTMLDetailsElement>('details.input-history__original')!
  await expand(related)
  const verify = () => {
    expect(rows().map(row => row.dataset.inputHistoryId)).toEqual([nativeId])
    expect(rows()[0]).toBe(primary)
    expect(primary.querySelectorAll('[data-message-id]')).toHaveLength(2)
    for (const [id, key] of [[nativeId, nativeKey], [capturedId, capturedKey]]) {
      const body = primary.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!
      expect(body.dataset.messageSourceKey).toBe(key)
      expect(body.dataset.conversationEventId).toBeUndefined()
      expect(body.textContent).toContain(prose)
    }
    expect(editor(host).textContent).toBe(draft)
  }
  expect(query).toHaveBeenCalledTimes(2)
  verify()
  await act(async () => {
    f.pages.resolve()
    const pages = await Promise.all(query.mock.results.map(result => result.value))
    expect(pages.map(page => page.source).sort()).toEqual([...orders])
    expect(pages.every(page => page.scan?.complete)).toBe(true)
    expectOriginals(pages.flatMap(page => page.userMessages!))
  })
  expect(query).toHaveBeenCalledTimes(2)
  verify()
  await click(button(related, '填入草稿'))
  await wait(() => expect(editor(host).textContent).toBe(prose))
  await click(button(panel, '关闭通信记录'))
  await act(async () => {
    editor(host).focus()
    editor(host).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'z',
      ...(navigator.platform.includes('Mac') ? { metaKey: true } : { ctrlKey: true }) }))
  })
  expect(editor(host).textContent).toBe(draft)
  expect(openTerminal).not.toHaveBeenCalled()
  expect(client.agentSession(f.session.agentSessionId).run).toEqual(f.session.run)
  f.noControls()
})
