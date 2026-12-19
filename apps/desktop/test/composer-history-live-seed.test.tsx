// @vitest-environment happy-dom
import { act } from 'react'
import { appendFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { jsonl, nativeHistoryFixture } from '../../../packages/core/test/fixtures/native-history-session'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { sourceComposerInputReading, sourceConversationPort } from '../src/renderer/src/lib/focus-source-conversation'
import type { SpaceMountReadingSurface, SpaceMountReadingMethods } from '../src/shared/space-mount'
import { originalSourceInputOwnerKey } from '../src/renderer/src/lib/original-space-navigation'

const dom = composerDOM(), sid = 'retained-composer-agent'
const closes: Array<() => unknown | Promise<unknown>> = []
const originalBody = 'An already observed terminal input outside the latest process window.'
const capturedBody = 'An original input accepted after the captured query cut.'
const panel = () => dom.container.querySelector<HTMLElement>('.composer-mailbox')!
const list = () => panel().querySelector<HTMLElement>('.input-history')!
const editor = () => dom.editor() as HTMLElement & { editor: import('@tiptap/core').Editor }
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close() })

it('keeps an original member’s Agent alias out of Inputs and keyboard recall without hiding another native input', async () => {
  const body = 'Incoming Agent message', neighbor = 'Independent user input'
  const fixture = await nativeHistoryFixture('claude', jsonl([neighbor, body].map((content, index) => ({
    type: 'user', uuid: `native-${index}`, sessionId: 'native-main', message: { role: 'user', content }
  }))), { agentSessionId: sid })
  closes.push(fixture.close)
  await fixture.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: {
    id: 'incoming', agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete',
    title: 'Original input', authorAgentSessionId: 'peer', content: 'Original captured envelope', createdAt: 1, updatedAt: 1,
    conversation: { sameEvent: { hostId: 'local', agentSessionId: sid,
      source: { kind: 'native', providerId: 'claude', nativeSessionId: 'native-main', recordId: 'native-1' } } }
  } })
  await desktopConversationReadBridge(fixture, closes)
  const target = { hostId: 'carrier', target: { runtimeId: 'member', regionId: 'original-region',
    reference: { runtimeId: 'space-owner', spaceId: 'project' }, agentSessionId: sid, expectedRun: fixture.session.run } }
  const owner = originalSourceInputOwnerKey(target.target.runtimeId, sid)
  const initial = { id: owner, hostId: 'member-display-route' }
  const call = vi.fn(async (method: string, request: SpaceMountReadingMethods['history']['input']) => {
    if (method === 'inputMailbox') return fixture.client.readAgentInputMailbox({ agentSessionId: sid })
    if (method !== 'history') throw Error('Unexpected member operation')
    const page = await fixture.client.readAgentSessionHistory({ ...request.input, hostId: 'local', agentSessionId: sid })
    return { ...page, hostId: initial.hostId }
  })
  const surface = { initial, call, dispose: vi.fn() } as unknown as SpaceMountReadingSurface
  const port = sourceConversationPort(surface, sid, new Map(), new AbortController().signal)
  const inputReading = sourceComposerInputReading(surface, port, sid, owner)
  inputReading.conversation.port = api.conversation
  const local = composerSession(sid, 'claude')
  const session = { ...local, ...initial, control: { ...local.control, hostId: initial.hostId, run: fixture.session.run } }
  const localRead = vi.spyOn(api.sessions, 'readHistory')
  useAppStore.setState({ sessions: [local], timelines: {}, agentComposerHistory: {}, agentComposerHistoryNavigation: {},
    agentComposerDrafts: { [sid]: 'Local namesake draft', [owner]: 'Original member draft' } })
  await dom.render(<AgentSessionComposer sessionId={owner} source={{ target, session, inputReading }} />)
  const event = new Event('toggle')
  Object.defineProperty(event, 'newState', { value: 'open' })
  await act(async () => panel().dispatchEvent(event))
  await dom.click('[role="tab"][id$="-user-tab"]')
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve() })
    expect(list().textContent).toContain(neighbor)
    expect(list().textContent).toContain('Available history checked for this read.')
    expect(list().textContent).not.toContain(body)
  })
  expect(call.mock.calls.filter(([method]) => method === 'history')).toHaveLength(2)
  expect(localRead).not.toHaveBeenCalled()
  await act(async () => { editor().focus() })
  await dom.press('ArrowUp')
  expect(dom.editorText()).toBe(neighbor)
  await dom.press('ArrowUp')
  expect(dom.editorText()).toBe(neighbor)
  await dom.press('ArrowDown')
  expect(dom.editorText()).toBe('Original member draft')
  const input = list().querySelector<HTMLInputElement>('input[type="search"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, body)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { list().querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve() })
    expect(list().textContent).toContain('Available history checked for this read.')
    expect(list().textContent).not.toContain(neighbor)
    expect(list().querySelectorAll('[data-record-key]')).toHaveLength(0)
  })
  const originals = await Promise.all(call.mock.results.slice(-2).map(result => result.value))
  expect(originals.flatMap(page => 'userMessages' in page ? page.userMessages ?? [] : []).map(message => message.content)).toEqual([body])
  expect(dom.draft(sid)).toBe('Local namesake draft')
  expect(fixture.controls.every(control => !control.mock.calls.length)).toBe(true)
  await dom.render(<div />)
})

it('retains both original sources from the live window when the native query sees only 200 newer process records', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'retained-user', sessionId: 'native-main',
    timestamp: new Date(fixtureEpoch(0, 1)).toISOString(), message: { role: 'user', content: originalBody } }]), { agentSessionId: sid })
  closes.push(() => f.close())
  const bridge = await desktopConversationReadBridge(f, closes)
  const session = composerSession(sid, 'claude')
  session.control.run = f.session.run
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue([])
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
  useAppStore.setState({ sessions: [session], timelines: {}, agentComposerHistory: {}, agentComposerHistoryNavigation: {},
    agentComposerDrafts: { [sid]: 'unfinished original draft' } })

  // Order the three independent reads at known cuts of the same real sources.
  // Only the original conversation view covers both inputs at its cut.
  const captured = Promise.withResolvers<void>(), native = Promise.withResolvers<void>()
  vi.mocked(api.conversation.readAgentConversation).mockImplementationOnce(async (...args) => {
    await captured.promise
    await f.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: { id: 'captured-user', agentSessionId: sid,
      kind: 'user_message', source: 'user', authorHuman: true, status: 'complete', title: 'Prompt', content: capturedBody,
      createdAt: fixtureEpoch(0, 0, 1), updatedAt: fixtureEpoch(0, 0, 1) } })
    const reading = await bridge.readAgentConversation(...args)
    await appendFile(f.path, jsonl(Array.from({ length: 201 }, (_, index) => ({ type: 'assistant',
      uuid: `process-${index}`, sessionId: 'native-main', message: { role: 'assistant', content: `Process ${index}` } }))))
    native.resolve()
    return reading
  })
  const query = vi.spyOn(api.sessions, 'readHistory').mockImplementation(async (reference, input, options) => {
    if (input.source === 'native') await native.promise
    const page = await f.client.readAgentSessionHistory({ ...reference, ...input }, options)
    if (input.source === 'captured') captured.resolve()
    return page
  })
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
  await dom.render(<AgentSessionComposer sessionId={sid} />)
  expect(query).not.toHaveBeenCalled()
  expect(api.conversation.readAgentConversation).not.toHaveBeenCalled()
  for (const type of ['beforetoggle', 'toggle']) {
    const event = new Event(type)
    Object.defineProperty(event, 'newState', { value: 'open' })
    await act(async () => panel().dispatchEvent(event))
  }
  await dom.click('[role="tab"][id$="-user-tab"]')
  // The query can finish before readConversationChanges fills the other source of the live window.
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve() })
    expect(list().textContent).toContain('Examined 200 history records.')
    const rows = [...list().querySelectorAll('[data-record-key]')]
    expect(rows.map(row => row.querySelector('.composer-mailbox__preview')?.textContent).sort())
      .toEqual([originalBody, capturedBody].sort())
  }, { timeout: 8000, interval: 1 })
  expect(query).toHaveBeenCalledTimes(2)
  const pages = await Promise.all(query.mock.results.map(result => result.value))
  expect(pages.map(page => [page.source, page.userMessages, page.scan])).toEqual([
    ['captured', [], { examined: 0, complete: true }], ['native', [], { examined: 200, complete: false }]
  ])
  const observations = vi.mocked(api.conversation.observeConversation).mock.calls.map(([ref]) => ref)
  expect(observations.filter(ref => !ref.view)).toHaveLength(1)
  expect(observations.every(ref => ref.hostId === 'local' && ref.agentSessionId === sid)).toBe(true)
  expect(list().textContent).toContain(originalBody)
  expect(list().textContent).toContain(capturedBody)
  expect(list().querySelectorAll('[data-record-key]')).toHaveLength(2)
  expect(list().textContent).toContain('继续查找原生记录')
  expect(list().textContent).not.toContain('Available history checked for this read.')
  await act(async () => { editor().focus(); editor().editor.commands.setTextSelection(1) })
  await dom.press('ArrowUp')
  expect(dom.editorText()).toBe(originalBody)
  await dom.press('ArrowDown')
  expect(dom.draft(sid)).toBe('unfinished original draft')
  expect(send).not.toHaveBeenCalled()
  expect(f.controls.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})
