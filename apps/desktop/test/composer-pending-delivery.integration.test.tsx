// @vitest-environment happy-dom
import { act } from 'react'
import { fileUploadRevision } from '@agentmux/core/files'
import { encodeSelectedImageReference, expandComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import { beforeEach, expect, it, vi } from 'vitest'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { WorkbenchDocumentContext } from '../src/renderer/src/lib/workbench-document'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { messageDeliveryDiagnostics } from '../src/renderer/src/lib/message-delivery-diagnostics'
import { startDeliveryAttempt } from '@agentmux/client-ui/delivery-diagnostics'
import type { AgentInputSubmissionReceipt } from '@agentmux/core'
const dom = composerDOM()
const queued = (operationId: string, runId = 'run-agent-1') => ({operationId, runId, text:'Original '+operationId, status:'queued' as const})
const strip = () => document.querySelector<HTMLElement>('.composer-pending:not([hidden])')
const selectedCard = () => [...strip()!.querySelectorAll<HTMLElement>('.composer-pending__card')].find(card => card.dataset.operationId === strip()!.dataset.operationId)!
const fullText = '[aria-label="全文 · 在 Outbox 查看这条待发消息"]'
const copiedIcon = '[data-semantic-icon="status.copied"]'
const pendingStatus = () => selectedCard().querySelector('.composer-pending__state')!.getAttribute('aria-label')
async function pendingClick(selector: string) {
  await act(async () => selectedCard().querySelector<HTMLButtonElement>(selector)!.click())
}
const editor = () => dom.container.querySelector('[role="textbox"]')!
async function mount(visible = true) { await dom.render(<AgentSessionComposer sessionId="agent-1" visible={visible} />) }
beforeEach(() => {
  vi.spyOn(api.continuousProgress,'list').mockResolvedValue({ loops: [] })
  useAppStore.setState({agentSteerInFlight:{},agentSteerInFlightPhase:{},timelines:{},noticeReadReceipts:{}})
  Object.defineProperty(HTMLElement.prototype,'scrollIntoView',{configurable:true,value(){}})
  const originalClick = HTMLButtonElement.prototype.click
  vi.spyOn(HTMLButtonElement.prototype, 'click').mockImplementation(function (this: HTMLButtonElement) {
    originalClick.call(this)
    if (this.getAttribute('popovertargetaction') === 'hide') (document.getElementById(this.getAttribute('popovertarget') ?? '') as HTMLElement | null)?.hidePopover()
  })
  const nativeOpen = new WeakSet<HTMLElement>(), originalMatches = HTMLElement.prototype.matches
  vi.spyOn(HTMLElement.prototype, 'matches').mockImplementation(function (this: HTMLElement, selector) { return selector === ':popover-open' ? nativeOpen.has(this) : originalMatches.call(this, selector) })
  Object.defineProperty(HTMLElement.prototype,'showPopover',{configurable:true,value(){ nativeOpen.add(this);const event=new Event('toggle');Object.defineProperty(event,'newState',{value:'open'});this.dispatchEvent(event) }})
  Object.defineProperty(HTMLElement.prototype,'hidePopover',{configurable:true,value(){ nativeOpen.delete(this);const event=new Event('toggle');Object.defineProperty(event,'newState',{value:'closed'});this.dispatchEvent(event) }})
})
it('retained pending appears outside the original input; empty, confirmed and hidden queues have no slot',async()=>{
  await mount();const original=editor();expect(strip()).toBeNull()
  await act(async()=>useAppStore.setState({agentSteerQueues:{'agent-1':[queued('a')]}}))
  expect(strip()).not.toBeNull();expect(strip()!.closest('.composer')).toBeNull();expect(pendingStatus()).toContain('排队中');expect(editor()).toBe(original);expect(dom.draft()).toBe('Keep my draft')
  await mount(false);expect(strip()).toBeNull();await mount();expect(strip()).not.toBeNull()
  await act(async()=>useAppStore.setState({timelines:{'agent-1':{agentSessionId:'agent-1',revision:1,items:[{id:'prompt:a',agentSessionId:'agent-1',kind:'user_message',title:'User message',status:'complete',source:'user',content:'Original a',createdAt:1,updatedAt:1}]}}}))
  expect(strip()).toBeNull();expect(editor()).toBe(original)
})
it('direct icon sends the same first actually deliverable operation, never an older Run or the current draft',async()=>{
  const send=vi.spyOn(useAppStore.getState(),'sendQueuedAgentSteer').mockResolvedValue('submitted')
  useAppStore.setState({agentSteerQueues:{'agent-1':[queued('old','old-run'),queued('next'),queued('tail')]}})
  await mount();expect(strip()!.dataset.operationId).toBe('next');expect(strip()!.textContent).toContain('Original next');await pendingClick('[aria-label="发送这条待发消息"]')
  expect(send).toHaveBeenCalledTimes(1);expect(send).toHaveBeenLastCalledWith('agent-1','next');expect(dom.draft()).toBe('Keep my draft')
})
it('compacts the original queue row and explains a confirmed capacity failure on its status icon', async () => {
  const seed = startDeliveryAttempt({ hostId: 'local', agentSessionId: 'agent-1', operationId: 'original-capacity' })
  const failed = Object.assign(new Error('Original journal write failed.'), { code: 'MESSAGE_QUEUE_UNAVAILABLE', storageCapacity: 'disk-full' })
  const log = await messageDeliveryDiagnostics.failed(seed, failed, 'core-submit', null)
  useAppStore.setState({ agentSteerQueues: { 'agent-1': [{ ...queued('original-capacity'), status: 'deferred',
    promptCondition: { expectedRun: { runId: 'run-agent-1' }, afterSubmissionId: null }, error: failed.message, errorCode: failed.code, logId: log.record.logId }] } })
  await mount()
  const status = selectedCard().querySelector<HTMLButtonElement>('.composer-pending__disclosure')!
  expect(status.textContent).toBe('')
  expect(status.title).toContain('目标 Host 磁盘空间不足')
  expect(status.title).toContain('待核实')
  const more = selectedCard().querySelector<HTMLButtonElement>(fullText)!
  expect(more.textContent).toBe('1/1')
  expect(more.querySelector('svg')).not.toBeNull()
  await pendingClick('.composer-pending__disclosure')
  expect(selectedCard().querySelector('.composer-pending__details')!.textContent).toContain('目标 Host 磁盘空间不足')
  expect(dom.draft()).toBe('Keep my draft')
})

it('keeps diagnostic reading keys inside the original pending item in a detached document', async () => {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  try {
    const detached = frame.contentDocument!
    const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockResolvedValue('submitted')
    useAppStore.setState({ agentSteerQueues: { 'agent-1': [
      { ...queued('first'), status: 'deferred', error: 'Original diagnostic' }, queued('second')
    ] } })
    await dom.render(<WorkbenchDocumentContext.Provider value={{ document: detached, window: null }}>
      <AgentSessionComposer sessionId="agent-1" />
    </WorkbenchDocumentContext.Provider>)
    const queue = detached.querySelector<HTMLElement>('.composer-pending:not([hidden])')!
    const first = queue.querySelector<HTMLElement>('[data-operation-id="first"]')!
    const second = queue.querySelector<HTMLElement>('[data-operation-id="second"]')!
    const disclosure = first.querySelector<HTMLButtonElement>('.composer-pending__disclosure')!
    expect(disclosure.ownerDocument).toBe(detached)
    await act(async () => disclosure.click())
    const detail = first.querySelector<HTMLElement>('.composer-pending__details')!
    expect(detail.textContent).toContain('Original diagnostic')
    detail.tabIndex = 0
    await act(async () => detail.focus())
    const key = (target: HTMLElement, key: string) => act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    })
    for (const readingKey of ['ArrowDown', 'ArrowUp', 'Home', 'End']) await key(detail, readingKey)
    expect(queue.dataset.operationId).toBe('first')
    expect(detached.activeElement).toBe(detail)
    await key(detail, 'Escape')
    expect(detached.activeElement).toBe(disclosure)
    expect(first.querySelector('.composer-pending__details')).toBeNull()
    await act(async () => first.focus())
    await key(first, 'ArrowDown')
    expect(queue.dataset.operationId).toBe('second')
    expect(detached.activeElement).toBe(second)
    expect(send).not.toHaveBeenCalled()
    expect(dom.draft()).toBe('Keep my draft')
  } finally {
    await dom.render(null)
    frame.remove()
  }
})

function oldDispatch() {
  const key = { kind: 'prompt' as const, agentSessionId: 'agent-1', expectedRun: { runId: 'old-run' }, submissionId: 'old-dispatch' }
  const ref = { key, waitGeneration: 1 }
  const inputReceipt: AgentInputSubmissionReceipt = { key, ref, persistence: 'confirmed', status: 'unknown', observation: 'closed',
    admission: null, control: { ref, state: 'dispatch-authorized', at: 1, gateId: 'old-gate' } }
  return { ...queued(key.submissionId, 'old-run'), text: 'Original line\n'.repeat(80) + 'Original end',
    inputReceipt, inputIntakeStarted: true as const, directInputControl: { ...composerSession().control, run: key.expectedRun },
    directInputBinding: { expectedRun: key.expectedRun, admissionIntent: { kind: 'manual-actor' as const } } }
}

it('explains the old delivery and checks only its original receipt without resending', async () => {
  const entry = oldDispatch()
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(entry.inputReceipt)
  const submit = vi.spyOn(api.sessions, 'submitPrompt'), rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting')
  useAppStore.setState({ agentSteerQueues: { 'agent-1': [entry] } })
  await mount()
  const status = selectedCard().querySelector<HTMLButtonElement>('.composer-pending__disclosure')!
  expect(status.title).toContain('终端已切换')
  await pendingClick('.composer-pending__disclosure')
  const detail = selectedCard().querySelector<HTMLElement>('.composer-pending__details')!
  expect(detail.textContent).toContain('还不能确认 Agent 是否收到这条消息')
  expect(detail.textContent).toContain('后续消息单独确认')
  expect(detail.textContent).toContain('不会重发')
  const check = '[aria-label="核对原投递"]'
  expect(selectedCard().querySelector(check)?.textContent).toContain('核对原投递')
  expect(inspect).not.toHaveBeenCalled()
  await pendingClick(check)
  await vi.waitFor(() => expect(inspect).toHaveBeenCalledExactlyOnceWith(entry.directInputControl, entry.inputReceipt.key, true))
  expect(submit).not.toHaveBeenCalled()
  expect(rejoin).not.toHaveBeenCalled()
  expect(editor().getAttribute('contenteditable')).toBe('true')
  expect(dom.draft()).toBe('Keep my draft')
})

it('copies the diagnostic before a long original, with separate clipboard feedback and no need to open technical details', async () => {
  const entry = oldDispatch()
  const write = vi.spyOn(api.ui, 'writeClipboardText').mockRejectedValueOnce(Error('Clipboard unavailable')).mockResolvedValue()
  const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockResolvedValue('unconfirmed')
  useAppStore.setState({ agentSteerQueues: { 'agent-1': [entry] } })
  await mount()
  await pendingClick('[aria-label="查看原消息"]')
  const detail = selectedCard().querySelector<HTMLElement>('.composer-pending__details')!
  const body = detail.querySelector('.queued-message-body')!
  const summary = '[aria-label="复制诊断摘要"]'
  const copy = detail.querySelector<HTMLButtonElement>(summary)!
  expect(copy.closest('details')).toBeNull()
  expect(copy.textContent).toContain('复制诊断摘要')
  expect(detail.querySelector('details')?.open).toBe(false)
  expect(body.textContent).toContain('Original end')
  expect(copy.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(write).not.toHaveBeenCalled()
  await pendingClick(summary)
  expect(detail.querySelector('[data-copy-state="failed"]')?.textContent).toContain('复制失败')
  expect(strip()!.querySelectorAll(summary)).toHaveLength(1)
  expect(strip()!.querySelector('.composer-feedback')).toBeNull()
  await pendingClick(summary)
  expect(detail.querySelector('[data-copy-state="copied"]')?.textContent).toContain('已复制')
  const diagnostic = write.mock.calls[1]![0]
  expect(diagnostic).toContain(JSON.stringify(entry.inputReceipt.key))
  expect(diagnostic).toContain('status=unknown')
  expect(diagnostic).not.toContain('Original line')
  expect(write).toHaveBeenNthCalledWith(1, diagnostic)
  const original = '[aria-label="复制这条待发消息"]'
  expect(detail.querySelector(original)?.textContent).toContain('复制原文')
  await pendingClick(original)
  expect(write).toHaveBeenNthCalledWith(3, entry.text)
  expect(send).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentSteerQueues['agent-1']).toEqual([entry])
  expect(dom.draft()).toBe('Keep my draft')
})

it('actual later in-flight entry wins the summary, and preparation is not sending; original Outbox actions keep its lock',async()=>{
  useAppStore.setState({agentSteerQueues:{'agent-1':[queued('head'),queued('explicit')]},agentSteerInFlight:{'agent-1':'explicit'},agentSteerInFlightPhase:{'agent-1':'preparing'}})
  await mount();expect(strip()!.dataset.operationId).toBe('explicit');expect(pendingStatus()).toContain('准备发送');expect(pendingStatus()).not.toContain('发送中');expect(selectedCard().querySelector<HTMLButtonElement>('.composer-pending__send')!.disabled).toBe(true)
  await pendingClick(fullText);const panel=dom.container.querySelector('.composer-mailbox')!
  expect(panel.querySelector('[id$="-user-tab"]')!.getAttribute('aria-selected')).toBe('true')
  expect(panel.querySelector('[data-record-key="queue:explicit"]')).not.toBeNull()
  const original = panel.querySelector('[data-record-key="queue:explicit"]')!
  for (const label of ['Move up', 'Move down', '归档这条待发消息']) expect(original.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.disabled).toBe(true)
  expect(original.querySelector('summary')?.textContent).toBe('准备发送')
  expect(editor().textContent).toBe('Keep my draft')
  await act(async () => useAppStore.setState({ agentSteerInFlightPhase: { 'agent-1': 'submitting' } }))
  expect(strip()).toBeNull()
  const submitting = panel.querySelector('[data-record-key="queue:explicit"] details')!
  await act(async () => { submitting.setAttribute('open', ''); submitting.dispatchEvent(new Event('toggle')) })
  expect(submitting.textContent).toContain('等待投递确认')
  await dom.click('[aria-label="Close mailbox"]')
  expect(pendingStatus()).toContain('发送中')
})
it('pending interaction and changed Run explain waiting while the existing Outbox keeps full text and actions',async()=>{
  useAppStore.setState({sessions:[{...composerSession(),pendingInteraction:{id:'request',kind:'permission',title:'Permission',body:'Confirm',options:[]} as never}],agentSteerQueues:{'agent-1':[{...queued('a'),promptCondition:null}]}})
  await mount();expect(pendingStatus()).toContain('请求结束后发送');expect(pendingStatus()).not.toContain('先回答')
  await pendingClick('.composer-pending__disclosure')
  expect(selectedCard().querySelector('.composer-pending__details')?.textContent).toContain('原文保留')
  await act(async()=>useAppStore.setState({sessions:[composerSession()],agentSteerQueues:{'agent-1':[queued('old','old-run')]}}))
  expect(pendingStatus()).toContain('原 Run 不可投递')
  expect(selectedCard().querySelector('.composer-pending__state')?.getAttribute('aria-description')).toContain('不会投递到其他 Run')
})
it('unknown delivery is retained and never gets a fabricated successful state',async()=>{
  useAppStore.setState({agentSteerQueues:{'agent-1':[{...queued('unknown'),status:'deferred',promptCondition:{kind:'test'} as never,error:'Original outcome unknown'}]}})
  await mount();expect(pendingStatus()).toContain('发送结果待核实');await pendingClick(fullText)
  const detail = dom.container.querySelector('[data-record-key="queue:unknown"]')!
  const status = [...detail.querySelectorAll('summary')].find(item => item.textContent === '发送结果待核实')!
  await act(async () => { status.parentElement!.setAttribute('open', ''); status.parentElement!.dispatchEvent(new Event('toggle')) })
  expect(detail.textContent).toContain('Original outcome unknown')
  expect(detail.textContent).not.toContain('原输入已确认')
  expect(detail.textContent).toContain('Original unknown')
})
it('a confirmed captured record explains submission separately from CLI acceptance or reply',async()=>{
  useAppStore.setState({timelines:{'agent-1':{agentSessionId:'agent-1',revision:1,items:[{id:'sent',agentSessionId:'agent-1',kind:'user_message',title:'User message',status:'complete',source:'user',content:'Recorded original',createdAt:1,updatedAt:1}]}}})
  await mount();const panel=dom.container.querySelector('.composer-mailbox')!;await act(async()=>{const e=new Event('toggle');Object.defineProperty(e,'newState',{value:'open'});panel.dispatchEvent(e)})
  await dom.click('[id$="-user-tab"]');await dom.click('[data-record-key="timeline:sent"].composer-mailbox__row');await dom.click('[aria-label="Message details"]')
  expect(panel.textContent).toContain('Submission confirmed · CLI acceptance and reply are separate')
})
it('read-only and changed Session surfaces retain their own queue and draft without borrowing an active operation',async()=>{
  useAppStore.setState({sessions:[composerSession(),composerSession('agent-2')],agentComposerDrafts:{'agent-1':'Keep my draft','agent-2':'Other draft'},agentSteerQueues:{'agent-1':[queued('first')],'agent-2':[queued('second','run-agent-2')]},agentSteerInFlight:{'agent-2':'second'},agentSteerInFlightPhase:{'agent-2':'preparing'}})
  await dom.render(<AgentSessionComposer sessionId="agent-1" readOnly />)
  expect(strip()!.dataset.operationId).toBe('first');expect(pendingStatus()).toContain('排队中');expect(strip()!.querySelector<HTMLButtonElement>('.composer-pending__send')!.disabled).toBe(true)
  expect(strip()!.querySelector<HTMLButtonElement>('.composer-pending__send')!.title).toContain('只读');expect(dom.draft()).toBe('Keep my draft')
  await dom.render(<AgentSessionComposer sessionId="agent-2" />)
  expect(strip()!.dataset.operationId).toBe('second');expect(pendingStatus()).toContain('准备发送');expect(editor().textContent).toBe('Other draft');expect(dom.draft()).toBe('Keep my draft')
})

it.each([['AGENT_EXECUTION_NOT_REQUESTED','待手动发送'],['AGENT_TURN_END_UNCONFIRMED','等待当轮确认'],['AGENT_PROMPT_SUBMISSION_BUSY','等待前条提交']])('the original deferred reason %s explains the wait without disabling healthy draft input',async(code,label)=>{
  useAppStore.setState({agentSteerQueues:{'agent-1':[{...queued('wait'),status:'deferred',promptCondition:null,errorCode:code,error:'Original recorded reason',
    ...(code === 'AGENT_EXECUTION_NOT_REQUESTED' ? { awaitingExplicitSend: true as const } : {})}]}})
  await mount();expect(pendingStatus()).toContain(label);expect(editor().getAttribute('contenteditable')).toBe('true');expect(dom.draft()).toBe('Keep my draft')
})

it('100 distinct cards are discoverable and middle/tail hover, copy, send and More retain their original identity', async () => {
  const entries = Array.from({ length: 100 }, (_, index) => ({ ...queued('message-' + index), text: 'Unique body ' + index + '\nFull original line ' + index }))
  const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockResolvedValue('submitted')
  const clipboard = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue()
  useAppStore.setState({ agentSteerQueues: { 'agent-1': entries } })
  await mount()
  const originalEditor = editor(), cards = [...strip()!.querySelectorAll<HTMLElement>('.composer-pending__card')]
  expect(cards).toHaveLength(100)
  expect(new Set(cards.map(card => card.dataset.operationId)).size).toBe(100)
  for (const index of [0, 49, 99]) {
    await act(async () => cards[index]!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true })))
    expect(strip()!.dataset.operationId).toBe(entries[index]!.operationId)
    expect(selectedCard().getAttribute('aria-label')).toBe(`待发 ${index + 1}: ${entries[index]!.text}`)
    await pendingClick('[aria-label="复制这条待发消息"]')
    expect(clipboard).toHaveBeenLastCalledWith(entries[index]!.text)
  }
  expect(send).not.toHaveBeenCalled()
  expect(editor()).toBe(originalEditor); expect(dom.draft()).toBe('Keep my draft')
  await pendingClick('[aria-label="发送这条待发消息"]')
  expect(send).toHaveBeenCalledTimes(1); expect(send).toHaveBeenLastCalledWith('agent-1', 'message-99')
  expect(useAppStore.getState().agentSteerQueues['agent-1']).toEqual(entries)
  await pendingClick(fullText)
  expect(dom.container.querySelector('[data-record-key="queue:message-99"]')).not.toBeNull()
  expect(dom.draft()).toBe('Keep my draft')
})

it('keyboard reaches a long queue tail and returns from its original mailbox without submitting', async () => {
  const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockResolvedValue('submitted')
  useAppStore.setState({ agentSteerQueues: { 'agent-1': Array.from({ length: 25 }, (_, index) => queued('key-' + index)) } })
  await mount()
  await act(async () => { selectedCard().focus(); selectedCard().dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
  expect(strip()!.dataset.operationId).toBe('key-24')
  expect(document.activeElement).toBe(selectedCard()); expect(send).not.toHaveBeenCalled()
  await pendingClick(fullText)
  expect(strip()).toBeNull()
  expect(dom.container.querySelector('[data-record-key="queue:key-24"]')).not.toBeNull()
  await dom.click('[aria-label="Close mailbox"]')
  expect(strip()!.querySelectorAll('.composer-pending__card')).toHaveLength(25)
  expect(send).not.toHaveBeenCalled(); expect(dom.draft()).toBe('Keep my draft')
})

it('moves from the focused pending card despite hover and opens that original full text', async () => {
  const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockResolvedValue('submitted')
  const entries = [queued('keyboard-first'), queued('keyboard-middle'), queued('keyboard-last')]
  useAppStore.setState({ agentSteerQueues: { 'agent-1': entries } })
  await mount()
  const originalEditor = editor()
  const [first, middle, last] = [...strip()!.querySelectorAll<HTMLElement>('.composer-pending__card')]
  const hover = (card: HTMLElement) => act(async () => card.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })))
  const press = (key: string) => act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
  await act(async () => first!.focus())
  await hover(first!)
  for (const expected of [middle, last]) {
    await press('ArrowDown')
    expect(document.activeElement).toBe(expected)
    expect(selectedCard()).toBe(expected)
  }
  await hover(first!)
  expect(selectedCard()).toBe(first)
  await press('ArrowUp')
  expect(document.activeElement).toBe(middle)
  expect(selectedCard()).toBe(middle)
  const full = middle!.querySelector<HTMLButtonElement>(fullText)!
  expect(full.querySelector('svg')).not.toBeNull()
  expect(full.textContent).toContain('2/3')
  await act(async () => full.click())
  const original = dom.container.querySelector('[data-record-key="queue:keyboard-middle"]')!
  expect(original.textContent).toContain(entries[1]!.text)
  expect(useAppStore.getState().agentSteerQueues['agent-1']).toEqual(entries)
  expect(editor()).toBe(originalEditor)
  expect(dom.draft()).toBe('Keep my draft')
  expect(send).not.toHaveBeenCalled()
})

async function setEditText(text: string) {
  const textarea = strip()!.querySelector<HTMLTextAreaElement>('textarea')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, text); textarea.dispatchEvent(new Event('input', { bubbles: true })) })
  return textarea
}
it('editing a nonhead never-admitted card saves through the original queue owner without sending or changing the composer draft', async () => {
  const entries = [{ ...queued('edit-head'), promptCondition: null, enqueuedAt: 10 }, { ...queued('edit-tail'), promptCondition: null, enqueuedAt: 20 }]
  const save = vi.spyOn(useAppStore.getState(), 'editQueuedAgentSteer')
  const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockResolvedValue('submitted')
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue()
  useAppStore.setState({ agentSteerQueues: { 'agent-1': entries } }); await mount()
  await act(async () => strip()!.querySelector('[data-queue-index="1"]')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true })))
  await pendingClick('[aria-label="编辑这条待发消息"]')
  const textarea = await setEditText('Edited tail\nFull second line')
  await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })))
  expect(strip()!.dataset.operationId).toBe('edit-tail')
  await act(async () => strip()!.querySelector<HTMLButtonElement>('[aria-label="保存待发消息"]')!.click())
  expect(save).toHaveBeenLastCalledWith('agent-1', 'edit-tail', entries[1]!.text, 'Edited tail\nFull second line')
  expect(useAppStore.getState().agentSteerQueues['agent-1']).toEqual([entries[0], { ...entries[1], text: 'Edited tail\nFull second line' }])
  expect(strip()!.querySelector('textarea')).toBeNull()
  const edited = strip()!.querySelector('[data-operation-id="edit-tail"]')!
  expect(edited.getAttribute('aria-label')).toContain('Edited tail\nFull second line')
  expect(send).not.toHaveBeenCalled();expect(submit).not.toHaveBeenCalled();expect(dom.draft()).toBe('Keep my draft')
})
it('a rejected compare-and-swap keeps the local edit draft and original delivery record; IME Escape does not dismiss', async () => {
  const original = { ...queued('edit-race'), promptCondition: null, enqueuedAt: 20 }
  const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockResolvedValue('submitted')
  useAppStore.setState({ agentSteerQueues: { 'agent-1': [original] } });await mount();await pendingClick('[aria-label="编辑这条待发消息"]')
  const textarea = await setEditText('My unsaved draft')
  await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })))
  expect(strip()!.querySelector('textarea')).toBe(textarea)
  await act(async () => useAppStore.setState({ agentSteerQueues: { 'agent-1': [{ ...original, text: 'Independent edit' }] } }))
  await act(async () => strip()!.querySelector<HTMLButtonElement>('[aria-label="保存待发消息"]')!.click())
  expect(textarea.value).toBe('My unsaved draft');expect(strip()!.querySelector('[role="alert"]')).not.toBeNull()
  expect(useAppStore.getState().agentSteerQueues['agent-1']![0]!.text).toBe('Independent edit')
  const receipt = { expectedRun: { runId: original.runId }, afterSubmissionId: null }
  await act(async () => useAppStore.setState({ agentSteerQueues: { 'agent-1': [{ ...original, promptCondition: receipt, status: 'deferred', error: 'Original delivery unknown' }] } }))
  expect(strip()!.querySelector<HTMLButtonElement>('[aria-label="保存待发消息"]')!.disabled).toBe(true)
  expect(textarea.value).toBe('My unsaved draft');expect(useAppStore.getState().agentSteerQueues['agent-1']![0]!.promptCondition).toEqual(receipt)
  expect(send).not.toHaveBeenCalled();expect(dom.draft()).toBe('Keep my draft')
})

it('opening and closing the original Mailbox retains the floating edit draft while suppressing its projection', async () => {
  useAppStore.setState({ agentSteerQueues: { 'agent-1': [{ ...queued('preview-edit'), promptCondition: null }] } });await mount();await pendingClick('[aria-label="编辑这条待发消息"]')
  const textarea = await setEditText('Unsaved local edit survives Mailbox')
  const panel = dom.container.querySelector('.composer-mailbox')!
  await act(async () => (panel as HTMLElement).showPopover())
  expect(strip()).toBeNull();expect(document.querySelector('.composer-pending[hidden] textarea')).toBe(textarea)
  await dom.click('[aria-label="Close mailbox"]')
  expect(strip()!.querySelector('textarea')).toBe(textarea);expect(textarea.value).toBe('Unsaved local edit survives Mailbox');expect(dom.draft()).toBe('Keep my draft')
})

it('returns focus to the same image editor after Mail closes and after a delayed save fails', async () => {
  const source = ['', 'fixture', '.agentmux', 'pasted', 'pending.png'].join('/')
  const upload = { hostId: 'local', agentSessionId: 'agent-1', expectedRun: { runId: 'run-agent-1' },
    operationId: 'pending-upload', name: 'image', mimeType: 'image/png', byteLength: 3, revision: fileUploadRevision(new Uint8Array([1, 2, 3])) }
  const input = expandComposerInput('Keep ' + encodeSelectedImageReference('@' + source, upload))
  const original = { ...queued('image-edit'), ...input, promptCondition: null }
  vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue({ dataUrl: 'data:image/png;base64,AQID' })
  let reject!: (error: Error) => void
  const delayed = new Promise<void>((_, failure) => { reject = failure })
  const edit = vi.spyOn(useAppStore.getState(), 'editQueuedAgentSteer').mockImplementationOnce(() => delayed)
  useAppStore.setState({ agentSteerQueues: { 'agent-1': [original] } })
  await mount()
  await pendingClick('[aria-label="编辑这条待发消息"]')
  const field = () => strip()?.querySelector<HTMLElement>('[role="textbox"][aria-label="编辑待发消息"]')
  const editor = field()!
  expect(editor.querySelector('.composer-image__preview')).not.toBeNull()
  const rich = (editor as HTMLElement & { editor: import('@tiptap/core').Editor }).editor
  await act(async () => { rich.commands.insertContentAt(1, 'Updated ') })
  const panel = dom.container.querySelector<HTMLElement>('.composer-mailbox')!
  await act(async () => { panel.showPopover(); dom.editor().focus() })
  expect(strip()).toBeNull()
  await dom.click('[aria-label="Close mailbox"]')
  expect(field()).toBe(editor)
  expect(document.activeElement).toBe(editor)
  const save = strip()!.querySelector<HTMLButtonElement>('[aria-label="保存待发消息"]')!
  await act(async () => { save.focus(); save.click() })
  expect(edit).toHaveBeenCalledWith('agent-1', original.operationId, input.text, 'Updated ' + input.text,
    { expected: input.inputImages, next: [expect.objectContaining({ upload, start: 'Updated Keep '.length })] })
  expect(rich.isEditable).toBe(false)
  await act(async () => reject(new Error('Original message changed')))
  expect(field()).toBe(editor)
  expect(rich.isEditable).toBe(true)
  expect(document.activeElement).toBe(editor)
  expect(editor.getAttribute('aria-description')).toContain('Original message changed')
  expect(editor.textContent).toContain('Updated Keep')
  expect(useAppStore.getState().agentSteerQueues['agent-1']![0]).toBe(original)
  expect(dom.draft()).toBe('Keep my draft')
})

it.each(['saved', 'saved elsewhere', 'failed elsewhere'])('returns focus only for a save still owned by the pending card (%s)', async outcome => {
  let finish!: () => void
  const delayed = new Promise<void>((resolve, reject) => {
    finish = () => outcome === 'failed elsewhere' ? reject(new Error('Original changed')) : resolve()
  })
  vi.spyOn(useAppStore.getState(), 'editQueuedAgentSteer').mockImplementationOnce(() => delayed)
  useAppStore.setState({ agentSteerQueues: { 'agent-1': [{ ...queued('save-focus'), promptCondition: null }] } })
  await mount()
  const card = selectedCard()
  await pendingClick('[aria-label="编辑这条待发消息"]')
  const field = await setEditText('Pending edit')
  const save = card.querySelector<HTMLButtonElement>('[aria-label="保存待发消息"]')!
  await act(async () => { save.focus(); save.click() })
  expect(save.disabled).toBe(true)
  // A disabled button loses focus in Chromium. It cannot own the pending save.
  expect(document.activeElement).not.toBe(save)
  expect(card.contains(document.activeElement)).toBe(true)
  if (outcome !== 'saved') await act(async () => { dom.editor().focus() })
  await act(async () => finish())
  expect(field.isConnected).toBe(outcome === 'failed elsewhere')
  expect(document.activeElement).toBe(outcome === 'saved' ? card : dom.editor())
  expect(dom.draft()).toBe('Keep my draft')
})

it('compact rows keep original actions and open just one full reader without a native full-text tooltip', async () => {
  useAppStore.setState({agentSteerQueues:{'agent-1':[queued('head'),queued('tail')]}})
  await mount()
  for (const card of strip()!.querySelectorAll('.composer-pending__card')) {
    const actions = [...card.querySelectorAll<HTMLButtonElement>('.composer-pending__actions button')].map(button => button.getAttribute('aria-label'))
    expect(actions).toEqual(card === selectedCard()
      ? ['归档这条待发消息', '发送这条待发消息', '复制这条待发消息', '全文 · 在 Outbox 查看这条待发消息']
      : ['发送这条待发消息', '复制这条待发消息', '全文 · 在 Outbox 查看这条待发消息'])
    expect(card.querySelector('.composer-pending__preview')!.hasAttribute('title')).toBe(false)
    expect(card.querySelector('.composer-pending__state')!.getAttribute('aria-label')).toBe('排队中')
    expect(card.querySelector('[role="status"]')).toBeNull()
  }
  await act(async () => strip()!.querySelector('[data-queue-index="1"]')!.dispatchEvent(new PointerEvent('pointermove',{bubbles:true})))
  expect(strip()!.querySelectorAll('[role="status"]')).toHaveLength(1)
  await pendingClick(fullText)
  const tail = dom.container.querySelector('[data-record-key="queue:tail"]')!
  expect(tail.querySelectorAll('.log-turn__body')).toHaveLength(1)
  expect(tail.querySelector('.log-turn__body')?.textContent).toBe('Original tail')
})

it('copy shows a visible check only after the real clipboard owner accepts the original full body', async () => {
  const write = vi.spyOn(api.ui,'writeClipboardText').mockResolvedValue()
  useAppStore.setState({agentSteerQueues:{'agent-1':[queued('copy')]}})
  await mount(); await pendingClick('[aria-label="复制这条待发消息"]')
  const button = selectedCard().querySelector('.composer-pending__copy')!
  expect(write).toHaveBeenCalledExactlyOnceWith('Original copy')
  expect(button.getAttribute('data-copy-state')).toBe('copied')
  expect(button.querySelector(copiedIcon)).not.toBeNull()
  expect(strip()!.querySelector('[role="status"]')!.textContent).toBe('已复制待发消息')
  expect(dom.draft()).toBe('Keep my draft')
})

it('a real clipboard rejection remains failed through the original feedback owner and never shows a success check', async () => {
  vi.spyOn(api.ui,'writeClipboardText').mockRejectedValue(new Error('Clipboard unavailable'))
  useAppStore.setState({agentSteerQueues:{'agent-1':[queued('copy-failed')]}})
  await mount(); await pendingClick('[aria-label="复制这条待发消息"]')
  const button = selectedCard().querySelector('.composer-pending__copy')!
  expect(button.getAttribute('data-copy-state')).toBe('failed')
  expect(button.querySelector(copiedIcon)).toBeNull()
  expect(strip()!.querySelector('[role="status"]')!.textContent).not.toContain('已复制')
  await pendingClick(fullText)
  await dom.click('[id$="-system-tab"]')
  await dom.click('[data-record-key^="notice:tool:"]')
  expect(dom.container.textContent).toContain('Clipboard unavailable')
  expect(dom.draft()).toBe('Keep my draft')
})

it('a late clipboard result cannot mark a changed original body or supersede the latest copy operation', async () => {
  let release!: () => void
  const write = vi.spyOn(api.ui,'writeClipboardText').mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve })).mockResolvedValue()
  const original = queued('copy-late')
  useAppStore.setState({agentSteerQueues:{'agent-1':[original,queued('copy-next')]}})
  await mount(); await pendingClick('[aria-label="复制这条待发消息"]')
  await act(async () => useAppStore.setState({agentSteerQueues:{'agent-1':[{...original,text:'Changed original body'},queued('copy-next')]}}))
  await act(async () => { release() })
  expect(selectedCard().querySelector('.composer-pending__copy')!.getAttribute('data-copy-state')).toBe('idle')
  expect(strip()!.querySelector('[role="status"]')!.textContent).toBe('')
  expect(write).toHaveBeenLastCalledWith('Original copy-late')
  await act(async () => strip()!.querySelector('[data-queue-index="1"]')!.dispatchEvent(new PointerEvent('pointermove',{bubbles:true})))
  await pendingClick('[aria-label="复制这条待发消息"]')
  expect(selectedCard().querySelector('.composer-pending__copy')!.getAttribute('data-copy-state')).toBe('copied')
  expect(write).toHaveBeenLastCalledWith('Original copy-next')
  expect(dom.draft()).toBe('Keep my draft')
})

it('opens an editable failed original for reading and changes only its queued text after explicit Edit and Save', async () => {
  const entry = { ...queued('editable-failure'), text: 'First line\n  Original 第二行', status: 'failed' as const,
    promptCondition: null, awaitingExplicitSend: true as const, error: 'Session restoration failed before intake' }
  const save = vi.spyOn(useAppStore.getState(), 'editQueuedAgentSteer')
  const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockResolvedValue('submitted')
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue()
  useAppStore.setState({ agentSteerQueues: { 'agent-1': [entry] } })
  await mount()
  await pendingClick('[aria-label="查看原消息"]')
  expect(selectedCard().querySelector('.queued-message-body')?.textContent).toContain(entry.text)
  expect(selectedCard().querySelector('textarea')).toBeNull()
  await pendingClick('[aria-label="编辑这条待发消息"]')
  expect(selectedCard().querySelector('textarea')?.value).toBe(entry.text)
  const revised = 'Revised first line\n  保留缩进'
  await setEditText(revised)
  expect(save).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentSteerQueues['agent-1']).toEqual([entry])
  await pendingClick('[aria-label="保存待发消息"]')
  expect(save).toHaveBeenCalledTimes(1)
  expect(save).toHaveBeenCalledWith('agent-1', entry.operationId, entry.text, revised)
  expect(useAppStore.getState().agentSteerQueues['agent-1']).toEqual([{ ...entry, text: revised }])
  expect(selectedCard().querySelector('textarea')).toBeNull()
  expect(dom.draft()).toBe('Keep my draft')
  expect(send).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
})

it('opens a frozen failed original from its preview and inserts a separate draft without sending or changing the original', async () => {
  const entry = { ...queued('retained', 'old-run'), text: 'First line\n\n  Indented original 文本', status: 'failed' as const,
    inputIntakeStarted: true as const, awaitingExplicitSend: true as const, error: 'Original unavailable' }
  const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockResolvedValue('submitted')
  useAppStore.setState({agentSteerQueues:{'agent-1':[entry]}})
  await mount()
  expect(selectedCard().querySelector('.queued-message-body')).toBeNull()
  await pendingClick('.composer-pending__preview')
  const detail = selectedCard().querySelector<HTMLElement>('.composer-pending__details')!
  expect(detail?.querySelector('.queued-message-body')?.textContent).toContain(entry.text)
  expect(detail.querySelector<HTMLButtonElement>('[aria-label="编辑这条待发消息"]')?.disabled).toBe(true)
  expect(detail.querySelector('details')?.open).toBe(false)
  await pendingClick('[aria-label="填入草稿"]')
  await vi.waitFor(() => expect(dom.draft()).toContain('Indented original 文本'))
  expect(dom.draft()).toContain('Keep my draft')
  expect(useAppStore.getState().agentSteerQueues['agent-1']).toEqual([entry])
  expect(send).not.toHaveBeenCalled()
})

it.each(['local', 'remote'])('preserves the %s image boundary through the pending card to Mail', async hostId => {
  const imagePath = ['', 'fixture', '.agentmux', 'pasted', 'mail-image.png'].join('/')
  const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a2QAAAAASUVORK5CYII='
  const read = vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue({ dataUrl })
  const entry = { operationId: 'mail-image', text: '图示\n@' + imagePath, status: 'failed' as const,
    directInputControl: { ...composerSession().control, hostId }, error: 'Interrupted', awaitingExplicitSend: true as const }
  useAppStore.setState({ agentSteerQueues: { 'agent-1': [entry] } })
  await mount()
  expect(read).not.toHaveBeenCalled()
  await pendingClick(fullText)
  const record = dom.container.querySelector('[data-record-key="queue:mail-image"]')
  expect(record?.textContent).toContain('图示')
  if (hostId === 'local') {
    expect(read).toHaveBeenCalledExactlyOnceWith(imagePath)
    expect(record?.querySelector('img')).not.toBeNull()
  } else expect(read).not.toHaveBeenCalled()
})
