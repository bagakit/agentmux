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

const dom = composerDOM(), sid = 'retained-composer-agent'
const closes: Array<() => unknown | Promise<unknown>> = []
const originalBody = 'An already observed terminal input outside the latest process window.'
const capturedBody = 'An original input accepted after the captured query cut.'
const panel = () => dom.container.querySelector<HTMLElement>('.composer-mailbox')!
const list = () => panel().querySelector<HTMLElement>('.input-history')!
const editor = () => dom.editor() as HTMLElement & { editor: import('@tiptap/core').Editor }
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close() })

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
