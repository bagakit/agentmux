// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DurableAgentMuxMessageQueue } from '../../../packages/core/src/agent-global-message-queue'
import { createHostedHistoryFixture } from '../../../packages/core/test/helpers/session-history-query'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import type { AgentSessionHistoryReadPage } from '@agentmux/core'

const dom = composerDOM(), cleanups: (() => Promise<unknown>)[] = []
const sid = 'original-agent'
const panel = () => dom.container.querySelector<HTMLElement>('.composer-mailbox')!
const list = () => panel().querySelector<HTMLElement>('.input-history')!
const editor = () => dom.container.querySelector<HTMLElement>('[role="textbox"]')! as HTMLElement & { editor: import('@tiptap/core').Editor }
const wait = async (check: () => void) => { await vi.waitFor(async () => { await act(async () => { await Promise.resolve() }); check() }) }
const clickText = async (text: string, root: ParentNode = list()) => {
 const button = [...root.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === text || node.getAttribute('aria-label') === text)
 expect(button, text).toBeDefined(); await act(async () => button!.click())
}
async function open() {
 for (const type of ['beforetoggle', 'toggle']) {
  const event = new Event(type); Object.defineProperty(event, 'newState', { value: 'open' })
  await act(async () => panel().dispatchEvent(event))
 }
 expect(panel().dataset.state).toBe('open')
 await dom.click('[role="tab"][id$="-user-tab"]')
}
async function search(query: string) {
 const input = list().querySelector<HTMLInputElement>('input')!
 const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
 await act(async () => { setter.call(input, query); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })) })
 await act(async () => list().querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
}
beforeEach(() => {
 vi.spyOn(api.continuousProgress, 'list').mockResolvedValue([])
 vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
 vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue()
 Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
 useAppStore.setState({ sessions: [composerSession(sid, 'claude')], timelines: {}, agentComposerHistory: {}, agentComposerHistoryNavigation: {}, agentComposerDrafts: { [sid]: 'unfinished original' } })
})
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close() })

it('actual Composer → Unix Hosted SDK → Core Provider reads older native input, fills once with Undo, and leaves original delivery unchanged', async () => {
 const f = await createHostedHistoryFixture('claude', 352); cleanups.push(() => f.dispose())
 vi.spyOn(api.sessions, 'readHistory').mockImplementation((reference, input, context) => f.client.readAgentSessionHistory({ ...input, ...reference }, context))
 const controls = ['send', 'enqueueAgentSteer', 'interrupt', 'respondInteraction'].map(name => vi.spyOn(useAppStore.getState(), name as 'send'))
 const unknown = { operationId: 'unknown-original', runId: 'original-run', text: 'original uncertain body', status: 'deferred' as const, errorCode: 'NO_ACK', logId: 'original-log', inputIntakeStarted: true as const }
 useAppStore.setState({ agentSteerQueues: { [sid]: [unknown] } })
 await dom.render(<AgentSessionComposer sessionId={sid} />); await open()
 await wait(() => expect(list().querySelectorAll('.composer-mailbox__row').length, list().textContent ?? '').toBeGreaterThan(0))
 await wait(() => expect(list().textContent).toContain('原生对话 · 入口未记录'))
 await search('needle')
 await wait(() => expect(list().textContent).toContain('继续查找原生记录'))
 expect(list().textContent).toContain('No matching records in this window')
 expect([...list().querySelectorAll<HTMLElement>('.composer-mailbox__row')].filter(row => !row.dataset.recordKey?.startsWith('queue:'))).toHaveLength(0)
 await clickText('继续查找原生记录')
 await wait(() => expect(list().textContent).toContain('needle older than three hundred records'))
 expect(list().textContent).toContain('Available history checked for this read.')
 const originalRow = [...list().querySelectorAll<HTMLElement>('.composer-mailbox__row')].find(row => row.textContent?.includes('needle older than three hundred records'))!.closest('li')!
 await clickText('复制全文', originalRow); await wait(() => expect(api.ui.writeClipboardText).toHaveBeenCalledWith('needle older than three hundred records'))
 await act(async () => editor().editor.commands.setTextSelection('unfinished'.length + 1))
 await clickText('填入草稿', originalRow); await wait(() => expect(dom.draft(sid)).toBe('unfinished needle older than three hundred records original'))
 await act(async () => { expect(editor().editor.commands.undo()).toBe(true) }); expect(dom.draft(sid)).toBe('unfinished original')
 expect(useAppStore.getState().agentSteerQueues[sid]).toEqual([unknown])
 for (const control of controls) expect(control).not.toHaveBeenCalled()
 await f.noControls()
})

it('the first arrow loads native records on demand and restores the current Agent draft', async () => {
 const f = await createHostedHistoryFixture('pi', 3); cleanups.push(() => f.dispose())
 const read = vi.spyOn(api.sessions, 'readHistory').mockImplementation((reference, input, context) => f.client.readAgentSessionHistory({ ...input, ...reference }, context))
 await dom.render(<AgentSessionComposer sessionId={sid} />)
 await act(async () => editor().focus())
 expect(read).not.toHaveBeenCalled()
 await act(async () => { editor().editor.commands.setTextSelection(1) })
 const key = async (name: string) => { await act(async () => editor().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))) }
 await key('ArrowUp')
 await wait(() => expect(dom.editorText()).toBe('input 2'))
 expect(read.mock.calls.map(([, input]) => input.source)).toEqual(['captured', 'native'])
 await key('ArrowDown'); expect(dom.draft(sid)).toBe('unfinished original')
 await f.noControls()
})

it.each([{ hostId: 'foreign', agentSessionId: sid }, { hostId: 'local', agentSessionId: 'neighbor' }])(
 'a foreign receipt ($hostId, $agentSessionId) is a local reading failure and never disables ordinary Send', async foreign => {
 const read = vi.spyOn(api.sessions, 'readHistory').mockImplementation(async (_, input): Promise<AgentSessionHistoryReadPage> => ({
   ...foreign, source: input.source, kind: 'user-message', revision: 'a'.repeat(64), order: 'newest-first',
   availability: 'empty', budgetBytes: 128 * 1024, items: [], userMessages: [], scan: { examined: 0, complete: true }, nextCursor: null
 }))
 const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(false)
 await dom.render(<AgentSessionComposer sessionId={sid} />); await open()
 await wait(() => expect(list().textContent).toContain('历史结果不属于当前 Agent'))
 expect(read.mock.calls.map(([reference, input]) => [reference.hostId, reference.agentSessionId, input.source]))
   .toEqual([['local', sid, 'captured'], ['local', sid, 'native']])
 expect(dom.draft(sid)).toBe('unfinished original')
 await act(async () => editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true })))
 expect(send).toHaveBeenCalledExactlyOnceWith(sid, 'unfinished original', expect.any(Function), 'manual', undefined,
   expect.objectContaining({ originalSession: expect.objectContaining({ id: sid, hostId: 'local' }) }))
})

it('actual Inbox Agent mail uses the original Hosted journal record for plain copy and caret insertion without leaking into Outbox or changing its receipt', async () => {
 const f = await createHostedHistoryFixture('claude', 2); cleanups.push(() => f.dispose())
 const messageId = 'peer-mail'
 const incoming = { ...f.captured(77, 'Exact original Agent mail'), id: 'incoming-peer', authorHuman: false, authorAgentSessionId: 'original-peer',
   publicContent: 'confirmed' as const, inputRef: { kind: 'message' as const, messageId, agentSessionId: sid, expectedRun: f.session.run } }
 // The captured input alone is not an Inbox message. Only the original A2A journal supplies its MID and delivery.
 const journal = new DurableAgentMuxMessageQueue(f.ownerClient.agentMessageQueuePath())
 await journal.append({ messageId, operationId: 'peer-op', createdAt: incoming.createdAt,
   sender: { kind: 'agent-session', agentSessionId: incoming.authorAgentSessionId }, recipient: { kind: 'agent-session', agentSessionId: sid },
   senderSessionId: incoming.authorAgentSessionId, senderRunId: 'peer-run', recipientSessionId: sid, recipientRunId: f.session.run.runId,
   threadId: 'peer-thread', correlationId: 'peer-correlation', replyTo: null, workspaceId: null, body: incoming.content!, execution: 'default' })
 const before = await journal.readJournal()
 expect(before.length).toBeGreaterThan(0)
 await f.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: incoming })
 vi.spyOn(api.sessions, 'listMessages').mockImplementation(async (reference, options) => ({
   ...await f.client.listMessages({ ...options, participantSessionId: reference.agentSessionId }), hostId: reference.hostId
 }))
 const read = vi.spyOn(api.sessions, 'readMessage').mockImplementation(async (reference, id) => ({
   message: await f.client.readMessage({ messageId: id }), hostId: reference.hostId
 }))
 const originalTimeline = await f.client.sessionTimeline(sid)
 expect(originalTimeline.items.find(item => item.id === incoming.id)?.inputRef).toEqual(incoming.inputRef)
 useAppStore.setState({ timelines: { [sid]: originalTimeline } })
 vi.spyOn(api.sessions, 'readHistory').mockImplementation((reference, input, context) => f.client.readAgentSessionHistory({ ...input, ...reference }, context))
 const controls = ['send', 'enqueueAgentSteer', 'interrupt', 'respondInteraction'].map(name => vi.spyOn(useAppStore.getState(), name as 'send'))
 await dom.render(<AgentSessionComposer sessionId={sid} />); await open()
 await wait(() => expect(list().querySelector('.composer-mailbox__row')).not.toBeNull())
 expect(list().textContent).not.toContain('Exact original Agent mail')
 await dom.click('[role="tab"][id$="-agents-tab"]')
 await dom.click('[role="tab"][id$="-inbox-tab"]')
 await wait(() => expect(panel().textContent).toContain('Exact original Agent mail'))
 const originalRow = [...panel().querySelectorAll<HTMLElement>('.composer-mailbox__row')].find(row => row.textContent?.includes('Exact original Agent mail'))!.closest('li')!
 expect(originalRow.querySelector('.composer-mailbox__row')?.getAttribute('data-record-key')).toBe('a2a:peer-mail')
 await clickText('复制全文', originalRow); await wait(() => expect(api.ui.writeClipboardText).toHaveBeenCalledWith('Exact original Agent mail'))
 await act(async () => editor().editor.commands.setTextSelection('unfinished'.length + 1))
 await clickText('填入草稿', originalRow); await wait(() => expect(dom.draft(sid)).toBe('unfinished Exact original Agent mail original'))
 await act(async () => { expect(editor().editor.commands.undo()).toBe(true) }); expect(dom.draft(sid)).toBe('unfinished original')
 expect(read.mock.calls.map(([reference, id]) => [reference, id])).toEqual([[f.reference, messageId], [f.reference, messageId]])
 await dom.click('[role="tab"][id$="-outbox-tab"]')
 await wait(() => expect(panel().textContent).toContain('No A2A messages sent'))
 expect(panel().textContent).not.toContain(incoming.content)
 expect(await journal.readJournal()).toEqual(before)
 const retained = await f.client.readAgentSessionHistory({ ...f.reference, source: 'captured', kind: 'user-message', query: 'Exact original Agent mail', maxBytes: 128 * 1024 })
 expect(retained.userMessages?.find(message => message.rawId === 'incoming-peer')).toMatchObject({ author: { kind: 'agent', agentSessionId: 'original-peer' }, content: incoming.content, deliveryStatus: 'complete' })
 for (const control of controls) expect(control).not.toHaveBeenCalled()
 await f.noControls()
})
