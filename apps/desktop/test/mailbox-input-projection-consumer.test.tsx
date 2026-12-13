// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { ingressFixture } from '../../../packages/connectors/test/fixtures/ingress.js'
import { formatConversationQuote } from '@agentmux/core/conversation-quote'
import { projectConversationReading } from '@agentmux/core/conversation'
import { createNativeInputCorrelation } from '../../../packages/core/src/native-input-correlation.js'
import { SessionMailbox } from '../src/renderer/src/components/SessionMailbox'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import type { ComposerQueuedMessage } from '../src/renderer/src/components/ComposerOutbox'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'

const dom = composerDOM(), closes: Array<() => Promise<unknown>> = []
const system = { scope: 'original-notices', available: true, notices: [], unread: [], acknowledge: vi.fn() }
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close() })
async function open() {
  const panel = dom.container.querySelector<HTMLElement>('.composer-mailbox')!
  const event = new Event('toggle'); Object.defineProperty(event, 'newState', { value: 'open' })
  await act(async () => panel.dispatchEvent(event))
  await dom.click('[role="tab"][id$="-user-tab"]')
}
const wait = (check: () => unknown) => vi.waitFor(async () => {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }); check()
})
async function scene(text = 'Preserve the original input and operation') {
  const f = await ingressFixture(false); closes.push(f.close)
  const operationId = 'original-local-input'
  await f.client.submitAgentPrompt({ agentSessionId: f.session.agentSessionId, expectedRun: f.session.run,
    operationId, prompt: text, admissionIntent: { kind: 'manual-actor' }, execution: 'immediate', authorHuman: true })
  const described = composerSession(f.session.agentSessionId, 'claude')
  const session = { ...described, control: { ...described.control, run: f.session.run } }
  const key = { kind: 'prompt' as const, agentSessionId: session.id, expectedRun: f.session.run, submissionId: operationId }
  const original: ComposerQueuedMessage = { id: operationId, inputOrigin: { hostId: 'local', key }, text,
    inputControlled: true, status: 'deferred', unconfirmed: true, deliverable: true }
  const read = vi.spyOn(api.sessions, 'inputMailbox').mockImplementation((_target, options) =>
    f.client.readAgentInputMailbox({ ...options, agentSessionId: session.id }))
  const submit = vi.spyOn(f.client, 'submitAgentPrompt'), rejoin = vi.spyOn(f.client, 'rejoinAgentInputWaiting')
  return { ...f, session, original, read, submit, rejoin }
}

it('the actual Inputs reader keeps a journaled unknown local operation reachable through its original owner action', async () => {
  const f = await scene(), send = vi.fn(), stop = vi.fn()
  await dom.render(<SessionMailbox control={f.session.control} system={system} queued={[f.original]}
    onSendQueued={send} onCancelQueuedPreparation={stop} />)
  await open()
  await wait(() => expect(dom.container.querySelectorAll('[data-input-mailbox-key]')).toHaveLength(1))
  expect(dom.container.querySelector('[data-operation-id]')).toBeNull()
  await dom.click('[data-input-mailbox-key] [data-record-key]')
  await wait(() => expect(dom.container.querySelector('[data-operation-id]')).not.toBeNull())
  const local = dom.container.querySelector<HTMLElement>('[data-operation-id]')!
  expect(local.dataset.operationId).toBe(f.original.id)
  expect(dom.container.querySelector('.composer-mailbox__detail .log-turn__body')?.textContent).toContain(f.original.text)
  // The original device never received a waiting receipt; the journal cannot grant its controls.
  expect(local.querySelector('[aria-label="停止等待"]')).toBeNull()
  expect(f.original.inputReceipt).toBeUndefined()
  expect(send).not.toHaveBeenCalled(); expect(f.submit).not.toHaveBeenCalled(); expect(f.rejoin).not.toHaveBeenCalled()
  await dom.click('[data-operation-id] [aria-label="Send queued message"]')
  expect(send).toHaveBeenCalledExactlyOnceWith(f.original.id)
  expect(stop).not.toHaveBeenCalled()
  expect(f.read).toHaveBeenCalled()
})

it('checks an uncertain journal input without a local queue or a second delivery on the current Run', async () => {
  const f = await scene(), read = f.read.getMockImplementation()!
  const key = f.original.inputOrigin!.key, hostId = 'original-host'
  const control = { ...f.session.control, hostId }
  const current = { ...control, run: { runId: 'current-run' } }
  f.read.mockImplementation(async (...args) => {
    const page = await read(...args)
    return { ...page, items: page.items.map(entry => entry.kind === 'item' && entry.item.kind === 'controlled' && entry.item.receipt
      ? { ...entry, item: { ...entry.item, receipt: { key: entry.item.intent.key, ref: entry.item.receipt.ref,
        persistence: 'confirmed' as const, status: 'unknown' as const, observation: 'closed' as const, admission: null,
        control: { state: 'dispatch-authorized' as const, at: 1, gateId: 'original-gate', ref: entry.item.receipt.ref } } } } : entry) }
  })
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
  const stop = vi.spyOn(api.sessions, 'stopInputWaiting'), rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting')
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  await dom.render(<SessionMailbox control={current} system={system} queued={[]} />)
  await open()
  const row = '[data-input-mailbox-key] [data-record-key]'
  await wait(() => expect(dom.container.querySelector(row)).not.toBeNull())
  await dom.click(row)
  await dom.click('.message-delivery-disclosure > summary')
  const actions = () => Array.from(dom.container.querySelectorAll<HTMLElement>('[data-input-wait-action]'), el => el.dataset.inputWaitAction)
  expect(actions()).toEqual(['check'])
  expect(inspect).not.toHaveBeenCalled()
  await dom.click('[data-input-wait-action="check"]')
  await wait(() => expect(inspect).toHaveBeenCalledExactlyOnceWith(control, key, true))
  expect(actions()).toEqual(['check'])
  expect(submit).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled(); expect(rejoin).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled(); expect(f.rejoin).not.toHaveBeenCalled()
})

it('a journal from another Host cannot hide the original local action even with the same original input key', async () => {
  const f = await scene()
  await dom.render(<SessionMailbox control={{ ...f.session.control, hostId: 'other-host' }} system={system} queued={[f.original]} />)
  await open()
  await wait(() => expect(dom.container.querySelectorAll('[data-input-mailbox-key]')).toHaveLength(1))
  expect(dom.container.querySelector('[data-operation-id]')?.getAttribute('data-operation-id')).toBe(f.original.id)
  expect(f.read.mock.calls.every(([target]) => target.hostId === 'other-host')).toBe(true)
  await dom.click('[data-input-mailbox-key] [data-record-key]')
  expect(dom.container.querySelector('[data-operation-id]')).toBeNull()
  expect(f.submit).not.toHaveBeenCalled(); expect(f.rejoin).not.toHaveBeenCalled()
})

it('independent archived local inputs with equal bodies stay separately readable beside the journal', async () => {
  const f = await scene()
  const { inputOrigin: _origin, ...entry } = f.original
  const archived: ComposerQueuedMessage[] = ['first-original', 'second-original'].map(id => ({ ...entry, id, archived: true }))
  await dom.render(<SessionMailbox control={f.session.control} system={system} queued={archived} />)
  await open()
  await wait(() => expect(dom.container.querySelectorAll('[data-input-mailbox-key]')).toHaveLength(1))
  expect([...dom.container.querySelectorAll('[data-operation-id]')].map(row => row.getAttribute('data-operation-id')))
    .toEqual(archived.map(entry => entry.id))
  expect(f.submit).not.toHaveBeenCalled(); expect(f.rejoin).not.toHaveBeenCalled()
})

it('the Composer consumes the data projection while preserving its query controls, unknown queue owner and independent draft', async () => {
  const f = await scene(), session = f.session
  useAppStore.setState({ config: composerConfig, sessions: [session], timelines: {}, demands: {},
    agentComposerDrafts: { [session.id]: 'Independent unsent draft' }, agentSteerQueues: { [session.id]: [{
      operationId: f.original.id, text: f.original.text, status: 'deferred', promptCondition: null, inputIntakeStarted: true,
      directInputBinding: { expectedRun: session.control.run, admissionIntent: { kind: 'manual-actor' } }, directInputControl: session.control
    }] } })
  await dom.render(<AgentSessionComposer sessionId={session.id} />)
  await open()
  await wait(() => expect(dom.container.querySelectorAll('[data-input-mailbox-key]')).toHaveLength(1))
  expect(dom.container.querySelector('input[aria-label="查询当前 Agent 输入历史"]')).not.toBeNull()
  expect(dom.container.querySelectorAll('[aria-label="Refresh inputs"]')).toHaveLength(1)
  await dom.click('[data-input-mailbox-key] [data-record-key]')
  await wait(() => expect(dom.container.querySelector('[data-operation-id]')).not.toBeNull())
  expect(dom.container.querySelector('[data-operation-id]')?.getAttribute('data-operation-id')).toBe(f.original.id)
  expect(dom.draft(session.id)).toBe('Independent unsent draft')
  expect(useAppStore.getState().agentSteerQueues[session.id]?.[0]?.inputReceipt).toBeUndefined()
  expect(f.submit).not.toHaveBeenCalled(); expect(f.rejoin).not.toHaveBeenCalled()
})

it('a late journal association preserves the selected local editor until the reader leaves that original input', async () => {
  const f = await scene(), session = f.session
  const read = f.read.getMockImplementation()!
  let recorded = false
  const observers = new Set<Parameters<typeof api.sessions.onEvent>[0]>()
  vi.spyOn(api.sessions, 'onEvent').mockImplementation(listener => { observers.add(listener); return () => { observers.delete(listener) } })
  f.read.mockImplementation(async (...args) => {
    const page = await read(...args)
    return recorded ? page : { ...page, items: [] }
  })
  useAppStore.setState({ config: composerConfig, sessions: [session], timelines: {}, demands: {},
    agentComposerDrafts: { [session.id]: 'Independent unsent draft' }, agentSteerQueues: { [session.id]: [{
      operationId: f.original.id, text: f.original.text, status: 'queued', promptCondition: null,
      directInputBinding: { expectedRun: session.control.run, admissionIntent: { kind: 'manual-actor' } }, directInputControl: session.control
    }] } })
  await dom.render(<AgentSessionComposer sessionId={session.id} />)
  await open()
  await wait(() => expect(f.read).toHaveBeenCalled())
  await dom.click('[data-operation-id] [aria-label="编辑这条待发消息"]')
  const editor = dom.container.querySelector<HTMLTextAreaElement>('[aria-label="编辑待发消息"]')!
  expect(editor).not.toBeNull()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, 'Uncommitted original edit')
    editor.dispatchEvent(new Event('input', { bubbles: true }))
  })
  recorded = true
  await act(async () => useAppStore.setState(state => ({ agentSteerQueues: { ...state.agentSteerQueues,
    [session.id]: state.agentSteerQueues[session.id]!.map(entry => ({ ...entry, inputIntakeStarted: true })) } })))
  const reads = f.read.mock.calls.length
  await act(async () => { for (const observer of observers) observer({ type: 'core', hostId: session.hostId,
    event: { type: 'agent-input-recorded', agentSessionId: session.id } }) })
  await wait(() => expect(f.read.mock.calls.length).toBeGreaterThan(reads))
  expect(dom.container.querySelector('[aria-label="编辑待发消息"]')).toBe(editor)
  expect(editor.value).toBe('Uncommitted original edit')
  expect(editor.closest('[data-queue-editing]')?.getAttribute('data-operation-id')).toBe(f.original.id)
  expect(dom.container.querySelector('[data-input-mailbox-key]')).toBeNull()
  expect(dom.draft(session.id)).toBe('Independent unsent draft')
  await dom.click('[role="tab"][id$="-system-tab"]')
  await dom.click('[role="tab"][id$="-user-tab"]')
  await wait(() => expect(dom.container.querySelectorAll('[data-input-mailbox-key]')).toHaveLength(1))
  expect(dom.container.querySelector('[data-operation-id]')).toBeNull()
  expect(f.submit).not.toHaveBeenCalled(); expect(f.rejoin).not.toHaveBeenCalled()
})

it.each([['unknown', '原传输回执仍待核实'], ['stopped', '原等待已停止'], ['waiting', '原传输回执仍为等待确认']] as const)(
  'shows native adoption over a %s observation in Inputs and Pending without promoting another operation', async (status, detail) => {
  const f = await scene()
  const key = f.original.inputOrigin!.key, source = { providerId: 'codex', nativeSessionId: 'native-reconciliation' }
  const timeline = { agentSessionId: key.agentSessionId, sourceHostId: 'local', revision: 1, items: [] }
  const reading = projectConversationReading({ agentSessionId: key.agentSessionId, routeHostId: 'local', timeline, historyPage: {
    agentSessionId: key.agentSessionId, sourceHostId: 'local', source, nextCursor: null,
    items: [{ id: 'native-original', kind: 'user-message', turnId: 'original-turn', contentParts: [{ kind: 'text', text: f.original.text }],
      conversation: { nativeInput: { source, turnId: 'original-turn', semanticItemId: 'native-input', clientCorrelation: createNativeInputCorrelation(key) },
        adoptedInput: { key } } }] } })
  const read = f.read.getMockImplementation()!
  f.read.mockImplementation(async (...args) => {
    const page = await read(...args)
    return { ...page, items: page.items.map(entry => entry.kind === 'item' && entry.item.kind === 'controlled' && entry.item.receipt
      ? { ...entry, item: { ...entry.item, receipt: { key: entry.item.intent.key, ref: entry.item.receipt.ref, persistence: 'confirmed' as const,
        control: status === 'stopped' ? { ref: entry.item.receipt.ref, at: 1, state: 'stopped-before-dispatch' as const }
          : status === 'waiting' ? { ref: entry.item.receipt.ref, at: 1, state: 'enabled' as const }
          : { ref: entry.item.receipt.ref, at: 1, state: 'dispatch-authorized' as const, gateId: 'original-input-gate' },
        admission: null, status, observation: status === 'waiting' ? 'owned' as const : 'closed' as const } } } : entry) }
  })
  const other = { ...f.original, id: 'unrelated', inputOrigin: { hostId: 'other-host', key } }
  const send = vi.fn(), stop = vi.fn(), archive = vi.fn(async () => {})
  const queued = status === 'waiting' ? [other] : [f.original, other]
  const messages = reading.originalRecords.flatMap(record => record.input ? [record.input] : [])
  const renderMailbox = (withArchive: boolean) => dom.render(<SessionMailbox control={f.session.control} system={system} queued={queued} timeline={timeline}
    onSendQueued={send} onCancelQueuedPreparation={stop} onArchiveQueued={withArchive ? archive : undefined} userMessages={messages}>
    {(mailbox, pending) => <>{mailbox}{pending}</>}
  </SessionMailbox>)
  await renderMailbox(false)
  await open()
  const row = '[data-input-mailbox-key] [data-record-key]'
  await wait(() => expect(dom.container.querySelector('[data-input-mailbox-key] .composer-mailbox__record-status')?.textContent).toContain('原对话已接收'))
  expect(dom.container.querySelector('[data-input-mailbox-key] .composer-mailbox__risk')).toBeNull()
  expect(dom.container.querySelector('.composer__mailbox')?.getAttribute('aria-label')).toContain('Inputs 1 pending')
  await dom.click(row)
  // With no retained action, the journal already owns the only original body.
  const localSelector = '[data-operation-id="' + f.original.id + '"]'
  expect(dom.container.querySelector(localSelector)).toBeNull()
  expect(dom.container.querySelector('.composer-mailbox__detail')?.textContent).toContain(f.original.text)
  await renderMailbox(true)
  const local = dom.container.querySelector(localSelector)
  expect(Boolean(local)).toBe(status !== 'waiting')
  expect(dom.container.querySelector('.composer-mailbox__detail .composer-outbox__send, .composer-mailbox__detail [aria-label="停止等待"]')).toBeNull()
  expect(archive).not.toHaveBeenCalled()
  if (local) {
    expect(local.querySelector('.composer-pending__send, .composer-outbox__send, [aria-label="停止等待"]')).toBeNull()
    const retain = local.querySelector<HTMLButtonElement>('[aria-label="归档这条待发消息"]')!
    expect(retain.disabled).toBe(false)
    await act(async () => retain.click())
    expect(archive).toHaveBeenCalledExactlyOnceWith(f.original.id, f.original.text, true)
  }
  expect(dom.container.querySelector('.composer-mailbox__detail [data-operation-id="unrelated"]')).toBeNull()
  expect(send).not.toHaveBeenCalled()
  expect(stop).not.toHaveBeenCalled()
  await dom.click('.message-delivery-disclosure > summary')
  await wait(() => expect(dom.container.querySelector('.message-delivery-failure__state')?.textContent).toContain(detail))
  expect(dom.container.querySelector('.composer-mailbox__detail [data-input-wait-action="stop"]')).toBeNull()
  expect(f.original.nativeAdmitted).toBeUndefined()
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.rejoin).not.toHaveBeenCalled()
})

it.each(['wire', 'historical'])('uses the author’s comment in the %s mailbox preview and reads the selected quotation on open', async format => {
  const annotation = { sourceSessionId: 'source', messageId: 'source-record', quote: '引用的原句。', note: '看一下这处。' }
  const text = format === 'wire' ? formatConversationQuote(annotation) :
    'Source Agent Session: "source"\nRegarding message "source-record":\n> 引用的原句。\n\n批注： 看一下这处。'
  const f = await scene(text)
  await dom.render(<SessionMailbox control={f.session.control} system={system} queued={[f.original]} />)
  await open()
  const row = '[data-input-mailbox-key] [data-record-key]'
  await wait(() => expect(dom.container.querySelector(row + ' .composer-mailbox__preview')?.textContent).toBe(annotation.note))
  await dom.click(row)
  expect(dom.container.querySelector('.conversation-quote__excerpt')?.textContent).toBe(annotation.quote)
})
