import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DeliveryAttempt, DeliveryAttemptLookup } from '@agentmux/core/delivery-attempt'
import { ClientDeliveryDiagnostics } from '@agentmux/client-ui/delivery-diagnostics'
import { MobileConversationSurface, type MobileConversationSurfaceProps } from '../src/conversation/MobileConversationSurface'
import { createLocalDrafts } from '../src/conversation/local-drafts'
import { createBrowserPlatform } from '../src/platform/browser'
import { DeviceWorkfaceRecordChangedError, DeviceWorkfaceStore, emptyDeviceWorkface, getDeviceWorkface, parseDraftRecord } from '../src/recovery/device-workface'
import { acceptedPrompt, button, click, deferred, editor, evidence, fixture, mount, mounted, paste, plainEnter, session } from './conversation-fixture'

const connected = { state: 'connected' as const, message: '已连接原 Host' }
const draftKey = JSON.stringify(['draft', 'session-original'])
const body = 'Original mobile message\nKeep the original operation, condition and execution.'
const remoteRecords = new Map<string, DeliveryAttempt>()
function refusal(message: string, code = 'AGENT_PROMPT_PREPARATION_FAILED') {
  return Object.assign(new Error(message), { code, detail: 'original source preparation stage',
    controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }, cause: new Error('original image witness unavailable') })
}
function storedAttempt() {
  return getDeviceWorkface().snapshot().record.conversation.attempts.find(([key]) => key === draftKey)![1]
}
function log(logId: string) { return new ClientDeliveryDiagnostics().get(logId)! }
function inspect(logId: string): DeliveryAttemptLookup {
  const record = remoteRecords.get(logId)
  return { logId, availability: record ? 'found' : 'not-found', record: record ? structuredClone(record) : null,
    persistence: record ? 'confirmed' : null, issue: null }
}
function consumer() {
  const f = fixture(), clipboard = vi.fn().mockResolvedValue(undefined)
  let runtimeId = 'original-runtime'
  const report = vi.fn(async (method: string, params: { hostId: string; record: DeliveryAttempt }) => {
    expect(method).toBe('message.delivery.report')
    expect(params.hostId).toBe('local')
    const previous = remoteRecords.get(params.record.logId)
    if (previous) expect(params.record).toEqual(previous)
    remoteRecords.set(params.record.logId, structuredClone(params.record))
    return inspect(params.record.logId)
  })
  Object.assign(f.client, { runtimeOwnerIdentity: () => ({ runtimeId }), forwardRpc: report })
  const options: MobileConversationSurfaceProps = { client: f.client, agentSessionId: 'session-original', connection: connected,
    platform: createBrowserPlatform({ clipboard: { writeText: clipboard } }) }
  return { ...f, options, clipboard, report, replaceRuntime: (value: string) => { runtimeId = value } }
}
async function settled(check: () => void) { await act(async () => { await vi.waitFor(check) }) }
async function replaceDraft(element: HTMLElement, text: string) {
  await act(async () => {
    const node = editor(element); node.focus()
    const range = document.createRange(); range.selectNodeContents(node)
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range)
  })
  await paste(element, text)
  expect(editor(element).textContent).toBe(text)
}
beforeEach(async () => { localStorage.clear(); remoteRecords.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()) })
afterEach(async () => {
  for (const item of mounted.splice(0)) { await act(async () => item.root.unmount()); item.element.remove() }
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('leaves retry available when the device record changes while saving a retry', async () => {
  const f = consumer()
  f.submit.mockRejectedValueOnce(refusal('original refusal'))
  const view = await mount(<MobileConversationSurface {...f.options} />)
  await paste(view.element, body)
  await plainEnter(view.element)
  await settled(() => expect(storedAttempt().logId).toBeDefined())
  const save = vi.spyOn(getDeviceWorkface(), 'editConversation')
    .mockRejectedValueOnce(new DeviceWorkfaceRecordChangedError('记录已被替换。'))
  await click(button(view.element, '重试发送'))
  expect(save).toHaveBeenCalled()
  expect(f.submit).toHaveBeenCalledOnce()
  expect(button(view.element, '重试发送').disabled).toBe(false)
  expect(view.element.textContent).not.toContain('正在核对并继续发送')
  expect(storedAttempt().operationId).toBe(f.submit.mock.calls[0]![0].operationId)
})

it('does not repeat Enter after a peer confirms the same operation between a lost ACK and retry', async () => {
  const f = consumer()
  f.submit.mockRejectedValueOnce(Object.assign(new Error('lost ACK'), { code: 'TRANSPORT_LOST',
    controlFailure: { disposition: 'unknown', confirmedInputBytes: 9 } }))
  const view = await mount(<MobileConversationSurface {...f.options} />)
  await paste(view.element, body)
  await plainEnter(view.element)
  await settled(() => expect(storedAttempt().logId).toBeDefined())
  const other = createLocalDrafts()
  other.attempts.get(draftKey)!.phase = 'confirmed'
  expect(await other.savePrompt('durable')).toBe(true)
  await click(button(view.element, '重试发送'))
  expect(f.submit).toHaveBeenCalledOnce()
  expect(storedAttempt()).toMatchObject({ operationId: f.submit.mock.calls[0]![0].operationId, phase: 'confirmed' })
  expect(view.element.textContent).not.toContain('重试发送')
  await click(button(view.element, '已发过，查看发送选项'))
  expect(button(view.element, '作为新消息发送').disabled).toBe(false)
  expect(f.submit).toHaveBeenCalledOnce()
})

it.each(['digest', 'quota', 'listener'] as const)('releases the fresh Mobile sending phase and retries the exact original request under %s diagnostic failure', async fault => {
  const f = consumer(); f.submit.mockRejectedValueOnce(refusal('resource-bound original mobile refusal')).mockResolvedValue(undefined)
  let actualJournal: ClientDeliveryDiagnostics | undefined
  const failed = ClientDeliveryDiagnostics.prototype.failed
  vi.spyOn(ClientDeliveryDiagnostics.prototype, 'failed').mockImplementation(function (this: ClientDeliveryDiagnostics, ...args) {
    actualJournal = this
    return failed.apply(this, args)
  })
  const nativeCrypto = globalThis.crypto
  let releaseDigest: (() => void) | undefined
  if (fault === 'digest') {
    const digest = new Promise<ArrayBuffer>(resolve => { releaseDigest = () => resolve(new ArrayBuffer(32)) })
    vi.stubGlobal('crypto', { getRandomValues: nativeCrypto.getRandomValues.bind(nativeCrypto), randomUUID: nativeCrypto.randomUUID.bind(nativeCrypto), subtle: { digest: () => digest } })
  } else if (fault === 'quota') {
    const setItem = localStorage.setItem.bind(localStorage)
    vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.startsWith('agentmux.delivery-attempt.')) throw Object.assign(new Error('private diagnostic storage denied'), { code: 'EACCES' })
      setItem(key, value)
    })
  } else {
    const subscribe = ClientDeliveryDiagnostics.prototype.subscribe
    vi.spyOn(ClientDeliveryDiagnostics.prototype, 'subscribe').mockImplementation(function (this: ClientDeliveryDiagnostics, listener) {
      const removeFailure = subscribe.call(this, () => { throw new Error('private mounted diagnostic listener refusal') })
      const removeConsumer = subscribe.call(this, listener)
      return () => { removeFailure(); removeConsumer() }
    })
  }
  try {
    const view = await mount(<MobileConversationSurface {...f.options} />)
    await paste(view.element, body); await plainEnter(view.element)
    await settled(() => {
      expect(storedAttempt().logId).toBeDefined()
      expect(storedAttempt().phase).toBe('rejected')
    })
    const first = structuredClone(storedAttempt()), firstRecord = actualJournal!.get(first.logId!)!.record
    expect(firstRecord.error).toMatchObject({ message: 'resource-bound original mobile refusal', cause: { message: 'original image witness unavailable' } })
    expect(button(view.element, 'Send').disabled).toBe(false)
    expect(button(view.element, '重试发送')).toBeDefined()
    if (fault === 'quota') expect(view.element.textContent).toContain('EACCES')
    expect(f.submit).toHaveBeenCalledOnce()
    await click(button(view.element, '重试发送'))
    await settled(() => expect(storedAttempt().phase).toBe('confirmed'))
    expect(f.submit).toHaveBeenCalledTimes(2)
    expect(f.submit.mock.calls[1]).toEqual(f.submit.mock.calls[0])
    expect(storedAttempt()).toMatchObject({ operationId: first.operationId, runId: first.runId, request: first.request })
    expect(actualJournal!.get(first.logId!)!.record).toEqual(firstRecord)
  } finally { releaseDigest?.() }
})

it.each(['preparation', 'lost-ack'] as const)('continues the same %s request through two explicit failures and one success, retaining two old queryable logs', async kind => {
  const f = consumer()
  const firstError = kind === 'preparation' ? refusal('first precise preparation refusal')
    : Object.assign(new Error('first ACK disappeared after possible input'), { code: 'TRANSPORT_LOST',
      controlFailure: { disposition: 'unknown', confirmedInputBytes: 9 }, cause: new Error('actual reply channel closed') })
  f.submit.mockRejectedValueOnce(firstError).mockRejectedValueOnce(refusal('second actual call refused')).mockResolvedValue(undefined)
  const view = await mount(<MobileConversationSurface {...f.options} />)
  await paste(view.element, body)
  await plainEnter(view.element)
  await settled(() => expect(storedAttempt().logId).toBeDefined())
  const firstAttempt = structuredClone(storedAttempt()), firstId = firstAttempt.logId!, firstRecord = log(firstId).record
  expect(firstAttempt.phase).toBe(kind === 'preparation' ? 'rejected' : 'unknown')
  expect(firstAttempt.request).toBeDefined()
  expect(view.element.textContent).toContain(firstError.message)
  expect(view.element.textContent).toContain(firstId)
  const diagnosis = view.element.querySelector<HTMLDetailsElement>('.mobile-send-status__diagnosis')!
  expect(diagnosis.open).toBe(false)
  expect(diagnosis.querySelector('summary')?.textContent).toBe('发送详情')
  expect(diagnosis.textContent).toContain(firstAttempt.operationId)
  expect(diagnosis.textContent).toContain(firstAttempt.runId)
  expect(diagnosis.textContent).toContain(firstError.message)
  expect(diagnosis.textContent).toContain(firstId)
  const summary = view.element.querySelector('.mobile-send-status__summary')!
  expect(summary.textContent).not.toContain(firstError.message)
  expect(summary.textContent).toContain('草稿已保留')
  expect(button(view.element, '重试发送').closest('details')).toBeNull()
  expect(button(view.element, 'Send').disabled).toBe(false)
  await click(button(view.element, '重试发送'))
  await settled(() => expect(storedAttempt().logId).not.toBe(firstId))
  const secondAttempt = structuredClone(storedAttempt()), secondId = secondAttempt.logId!, secondRecord = log(secondId).record
  expect(secondId).not.toBe(firstId)
  expect(secondAttempt).toMatchObject({ operationId: firstAttempt.operationId, runId: firstAttempt.runId,
    request: firstAttempt.request, draft: body, inputRequested: true, phase: firstAttempt.phase })
  expect(secondRecord.error).toMatchObject({ message: 'second actual call refused', detail: 'original source preparation stage',
    code: 'AGENT_PROMPT_PREPARATION_FAILED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 },
    cause: { message: 'original image witness unavailable' } })
  if (kind === 'lost-ack') expect(log(firstId).record.error.controlFailure).toEqual({ disposition: 'unknown', confirmedInputBytes: 9 })
  await click(button(view.element, '刷新'))
  const observationOrigin = { boundary: 'consumer-core', kind: 'runtime-connection' } as const
  await act(async () => { f.emit({ type: 'connection-state', state: 'lost', evidence, observationOrigin }); f.emit({ type: 'connection-state', state: 'restored', evidence, observationOrigin }) })
  expect(f.submit).toHaveBeenCalledTimes(2)
  await settled(() => expect(inspect(firstId).availability).toBe('found'))
  expect(inspect(firstId).record).toEqual(firstRecord)
  expect(inspect(secondId).record).toEqual(secondRecord)
  await plainEnter(view.element)
  await settled(() => expect(storedAttempt().phase).toBe('confirmed'))
  expect(f.submit).toHaveBeenCalledTimes(3)
  const request = f.submit.mock.calls[0]![0]
  expect(request).toMatchObject({ agentSessionId: 'session-original', operationId: firstAttempt.operationId,
    expectedRun: { runId: 'run-original' }, afterSubmissionId: null, prompt: body, authorHuman: true })
  expect(f.submit.mock.calls.map(call => call[0])).toEqual([request, request, request])
  expect(storedAttempt().operationId).toBe(firstAttempt.operationId)
  expect(editor(view.element).textContent).toBe('')
  expect(log(firstId).record).toEqual(firstRecord)
  expect(log(secondId).record).toEqual(secondRecord)
  expect(inspect(firstId).record).toEqual(firstRecord)
  expect(inspect(secondId).record).toEqual(secondRecord)
})

it('copies the exact logid only after the actual clipboard callback confirms success', async () => {
  const f = consumer(); f.submit.mockRejectedValueOnce(refusal('copyable original failure'))
  f.clipboard.mockRejectedValueOnce(new Error('real clipboard permission refused')).mockResolvedValue(undefined)
  const view = await mount(<MobileConversationSurface {...f.options} />)
  await paste(view.element, body); await plainEnter(view.element)
  await settled(() => expect(storedAttempt().logId).toBeDefined())
  const logId = storedAttempt().logId!
  await click(button(view.element, '复制 logid'))
  expect(button(view.element, '复制失败，重试')).toBeDefined()
  expect(view.element.querySelector('.delivery-log')?.textContent).not.toContain('已复制 logid')
  await click(button(view.element, '复制失败，重试'))
  expect(button(view.element, '已复制 logid')).toBeDefined()
  expect(f.clipboard.mock.calls).toEqual([[logId], [logId]])
  expect(f.submit).toHaveBeenCalledOnce()
  expect([...editor(view.element).querySelectorAll('p')].map(node => node.textContent)).toEqual(body.split('\n'))
})

it('keeps body and diagnostic copy separate and ignores late errors from the previous delivery', async () => {
  const f = consumer(), pendingBody = deferred<void>(), pendingLog = deferred<void>()
  f.submit.mockRejectedValueOnce(refusal('First delivery failure')).mockRejectedValueOnce(refusal('Second delivery failure'))
  f.clipboard.mockReturnValueOnce(pendingBody.promise).mockResolvedValueOnce(undefined).mockReturnValueOnce(pendingLog.promise)
  const view = await mount(<MobileConversationSurface {...f.options} />)
  await paste(view.element, body)
  await plainEnter(view.element)
  await settled(() => expect(storedAttempt().logId).toBeDefined())
  const first = structuredClone(storedAttempt())
  const details = view.element.querySelector<HTMLElement>('.mobile-send-status__diagnosis')!
  await act(async () => {
    for (const panel of [details, ...details.querySelectorAll('details')]) panel.setAttribute('open', '')
  })
  await click(button(details, '复制正文'))
  await click(button(details, '复制发送诊断'))
  expect(button(details, '复制正文').textContent).toBe('正在复制…')
  expect(button(details, '复制发送诊断').textContent).toBe('已复制')
  const summary = f.clipboard.mock.calls[1]![0]
  expect(summary).toContain(first.operationId)
  expect(summary).toContain(first.runId)
  expect(summary).toContain(first.logId)
  expect(summary).toContain('First delivery failure')
  expect(summary).not.toContain(body)
  await click(button(details, '复制 logid'))
  expect(f.clipboard.mock.calls).toEqual([[body], [summary], [first.logId]])
  expect(f.submit).toHaveBeenCalledOnce()
  await click(button(view.element, '重试发送'))
  await settled(() => expect(storedAttempt().logId).not.toBe(first.logId))
  await act(async () => {
    pendingBody.reject(new Error('stale message clipboard error'))
    pendingLog.reject(new Error('stale receipt clipboard error'))
  })
  expect(view.element.textContent).not.toContain('clipboard error')
  expect(view.element.textContent).toContain('Second delivery failure')
  expect(button(view.element, '复制发送诊断').textContent).toBe('复制诊断')
  expect(f.submit).toHaveBeenCalledTimes(2)
  expect(f.submit.mock.calls[1]).toEqual(f.submit.mock.calls[0])
  expect(storedAttempt().draft).toBe(body)
})

it.each(['run', 'runtime'] as const)('keeps every retry visible but refuses a changed %s without reassigning the original request', async target => {
  const f = consumer(); f.submit.mockRejectedValueOnce(refusal('retain original target'))
  const view = await mount(<MobileConversationSurface {...f.options} />)
  await paste(view.element, body); await plainEnter(view.element)
  await settled(() => expect(storedAttempt().logId).toBeDefined())
  const original = structuredClone(storedAttempt())
  if (target === 'run') { const changed = session(); changed.run = { runId: 'other-current-run' }; f.sessions.set('session-original', changed) }
  else f.replaceRuntime('another-runtime')
  await click(button(view.element, '重试发送'))
  await settled(() => expect(storedAttempt().logId).not.toBe(original.logId))
  const later = structuredClone(storedAttempt()), laterRecord = log(later.logId!).record
  expect(later).toMatchObject({ operationId: original.operationId, runId: original.runId, request: original.request, draft: body })
  expect(laterRecord.stage).toBe('retry-validation')
  expect(laterRecord.error.code).toBe(target === 'run' ? 'AGENT_PROMPT_INPUT_UNCONFIRMED' : 'STALE_AGENT_SESSION')
  expect(f.submit).toHaveBeenCalledOnce()
  expect(button(view.element, '重试发送')).toBeDefined()
  expect([...editor(view.element).querySelectorAll('p')].map(node => node.textContent)).toEqual(body.split('\n'))
  expect(log(original.logId!).record.operationId).toBe(original.operationId)
})

it('has one actual in-flight request, keeps a distinct edited draft, and never automatically replays after navigation', async () => {
  const f = consumer(), pending = deferred<void>()
  f.submit.mockRejectedValueOnce(refusal('original first failure')).mockImplementationOnce(() => pending.promise)
  const view = await mount(<MobileConversationSurface {...f.options} />)
  await paste(view.element, body); await plainEnter(view.element)
  await settled(() => expect(storedAttempt().logId).toBeDefined())
  const original = structuredClone(storedAttempt()), retry = button(view.element, '重试发送')
  await act(async () => { retry.click(); retry.click() })
  expect(f.submit).toHaveBeenCalledTimes(2)
  expect(storedAttempt().phase).toBe('sending')
  expect(button(view.element, 'Send').disabled).toBe(true)
  await view.render(<MobileConversationSurface {...f.options} agentSessionId="other" />)
  await paste(view.element, 'Distinct neighboring draft')
  expect(button(view.element, 'Send').disabled).toBe(false)
  await act(async () => pending.resolve())
  expect(editor(view.element).textContent).toBe('Distinct neighboring draft')
  expect(storedAttempt().phase).toBe('confirmed')
  const drafts = new Map(getDeviceWorkface().snapshot().record.conversation.drafts)
  expect(drafts.get(JSON.stringify(['draft', 'other']))).toBe('Distinct neighboring draft')
  expect(drafts.get(draftKey)).toBe('')
  await view.render(<MobileConversationSurface {...f.options} />)
  expect(editor(view.element).textContent).toBe('')
  expect(f.submit).toHaveBeenCalledTimes(2)
  expect(f.submit.mock.calls[1]![0]).toEqual(f.submit.mock.calls[0]![0])
  expect(log(original.logId!).record.operationId).toBe(original.operationId)
})

it('preserves a later equal draft in the original Session after switching away during a retry', async () => {
  const f = consumer(), pending = deferred<void>()
  f.submit.mockRejectedValueOnce(refusal('keep this operation')).mockImplementationOnce(() => pending.promise)
  const view = await mount(<MobileConversationSurface {...f.options} />)
  const first = 'Original draft'
  await paste(view.element, first); await plainEnter(view.element)
  await settled(() => expect(storedAttempt().logId).toBeDefined())
  await click(button(view.element, '重试发送'))
  await view.render(<MobileConversationSurface {...f.options} agentSessionId="other" />)
  await paste(view.element, 'Other draft')
  await view.render(<MobileConversationSurface {...f.options} />)
  await replaceDraft(view.element, 'A later edit')
  await replaceDraft(view.element, first)
  await act(async () => pending.resolve())
  expect(storedAttempt().phase).toBe('confirmed')
  expect(editor(view.element).textContent).toBe(first)
  expect(new Map(getDeviceWorkface().snapshot().record.conversation.drafts).get(draftKey)).toBe(first)
  expect(f.submit).toHaveBeenCalledTimes(2)
  expect(f.submit.mock.calls[1]).toEqual(f.submit.mock.calls[0])
})

it.each(['known', 'unknown'] as const)('retains offline failure with %s diagnostic owner until an explicit retry', async owner => {
  const f = consumer(), offline = { state: 'disconnected' as const, message: 'Original Host connection lost' }
  if (owner === 'unknown') Object.assign(f.client, { runtimeOwnerIdentity: undefined })
  const view = await mount(<MobileConversationSurface {...f.options} connection={offline} />)
  await paste(view.element, body); await click(button(view.element, 'Send'))
  await settled(() => expect(storedAttempt().logId).toBeDefined())
  const original = structuredClone(storedAttempt()), record = log(original.logId!).record
  expect(record.stage).toBe('client-validation')
  expect(view.element.querySelector('.mobile-send-status__summary')?.textContent).toContain('连接未就绪 · 草稿已保留')
  expect(record.conditionAvailable).toBe(false)
  expect(original.inputRequested).toBe(false)
  expect(original.explicit).toBe(true)
  if (owner === 'unknown') {
    expect(view.element.textContent).toContain('原诊断 Host 未核实，暂不能远端查询')
    expect(log(original.logId!).owner).toBeNull()
    expect(f.report).not.toHaveBeenCalled()
  }
  expect(f.submit).not.toHaveBeenCalled()
  expect(button(view.element, 'Send').disabled).toBe(false)
  await view.render(<MobileConversationSurface {...f.options} />)
  expect(f.submit).not.toHaveBeenCalled()
  expect(log(original.logId!).record).toEqual(record)
  await click(button(view.element, '重试发送'))
  await settled(() => expect(storedAttempt().phase).toBe('confirmed'))
  expect(f.submit).toHaveBeenCalledOnce()
  expect(f.submit.mock.calls[0]![0].operationId).toBe(original.operationId)
  expect(f.submit.mock.calls[0]![0].prompt).toBe(body)
  expect(log(original.logId!).record).toEqual(record)
})

it('reopens the actual device record with the original request/runtime/inputRequested facts and no automatic retry', async () => {
  const f = consumer(); f.submit.mockRejectedValueOnce(refusal('durable original failed request'))
  const view = await mount(<MobileConversationSurface {...f.options} />)
  await paste(view.element, body); await plainEnter(view.element)
  await settled(() => expect(storedAttempt().logId).toBeDefined())
  const saved = structuredClone(storedAttempt()), originalBytes = localStorage.getItem('agentmux-mobile-workface-v1')
  expect(saved).toMatchObject({ explicit: false, inputRequested: true, originalRuntimeId: 'original-runtime',
    request: { runtimeId: 'original-runtime', condition: { expectedRun: { runId: 'run-original' }, afterSubmissionId: null }, explicit: false } })
  const first = mounted.pop()!
  await act(async () => first.root.unmount()); first.element.remove()
  const reopened = new DeviceWorkfaceStore(() => localStorage).snapshot()
  expect(reopened.issue).toBeNull()
  expect(reopened.record.conversation.attempts.find(([key]) => key === draftKey)?.[1]).toEqual(saved)
  const restored = await mount(<MobileConversationSurface {...f.options} />)
  expect(f.submit).toHaveBeenCalledOnce()
  expect(storedAttempt()).toEqual(saved)
  expect(localStorage.getItem('agentmux-mobile-workface-v1')).toBe(originalBytes)
  expect(button(restored.element, '重试发送')).toBeDefined()
  const malformed = structuredClone(reopened.record.conversation)
  Object.assign(malformed.attempts[0]![1], { inputRequested: 'true' })
  expect(() => parseDraftRecord(malformed)).toThrow()
  const malformedChoice = structuredClone(reopened.record.conversation)
  Object.assign(malformedChoice.attempts[0]![1], { explicit: 'false' })
  expect(() => parseDraftRecord(malformedChoice)).toThrow()
})

it('keeps a legacy unknown retry reachable but never fabricates its missing original condition', async () => {
  getDeviceWorkface().updateConversation({ version: 1, drafts: [[draftKey, body]], responses: [],
    attempts: [[draftKey, { operationId: 'legacy-original-operation', runId: 'run-original', draft: body, phase: 'unknown' }]] })
  const f = consumer(), view = await mount(<MobileConversationSurface {...f.options} />)
  expect(button(view.element, '重试发送')).toBeDefined()
  await click(button(view.element, '重试发送'))
  await settled(() => expect(storedAttempt().logId).toBeDefined())
  expect(f.submit).not.toHaveBeenCalled()
  expect(storedAttempt()).toMatchObject({ operationId: 'legacy-original-operation', runId: 'run-original', draft: body, phase: 'unknown' })
  expect(storedAttempt()).not.toHaveProperty('request')
  expect(storedAttempt()).not.toHaveProperty('inputRequested')
  expect(log(storedAttempt().logId!).record).toMatchObject({ operationId: 'legacy-original-operation',
    conditionAvailable: false, error: { code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' } })
  expect(button(view.element, '重试发送')).toBeDefined()
})


it('sends a distinct explicit draft while retaining the original unknown input for exact retry and cold reading', async () => {
  const f = consumer()
  f.submit.mockRejectedValueOnce(Object.assign(new Error('original ACK unavailable'), { code: 'TRANSPORT_LOST',
    controlFailure: { disposition: 'unknown', confirmedInputBytes: 9 } })).mockImplementation(acceptedPrompt)
  const view = await mount(<MobileConversationSurface {...f.options} />)
  await paste(view.element, body); await plainEnter(view.element)
  await settled(() => expect(storedAttempt().phase).toBe('unknown'))
  const original = structuredClone(storedAttempt()), firstRecord = log(original.logId!).record
  await replaceDraft(view.element, 'Distinct current Session draft')
  await click(button(view.element, 'Send'))
  await settled(() => expect(storedAttempt().phase).toBe('confirmed'))
  expect(f.submit).toHaveBeenCalledTimes(2)
  expect(f.submit.mock.calls[1]![0]).toMatchObject({ prompt: 'Distinct current Session draft',
    expectedRun: original.request!.condition.expectedRun, authorHuman: true })
  expect(f.submit.mock.calls[1]![0].operationId).not.toBe(original.operationId)
  const retainedKey = JSON.stringify(['retained-prompt', 'session-original', original.operationId])
  const saved = () => getDeviceWorkface().snapshot().record.conversation.attempts.find(([key]) => key === retainedKey)![1]
  expect(saved()).toEqual(original)
  expect(log(original.logId!).record).toEqual(firstRecord)
  const beforeRemount = mounted.pop()!
  await act(async () => beforeRemount.root.unmount()); beforeRemount.element.remove()
  const cold = new DeviceWorkfaceStore(() => localStorage).snapshot()
  expect(cold.record.conversation.attempts.find(([key]) => key === retainedKey)![1]).toEqual(original)
  const restored = await mount(<MobileConversationSurface {...f.options} />)
  expect(f.submit).toHaveBeenCalledTimes(2)
  await paste(restored.element, 'Keep this neighboring draft')
  const history = restored.element.querySelector<HTMLElement>('[data-retained="true"]')!
  expect(history.textContent).toContain(original.operationId)
  await click(button(history, '复制正文'))
  expect(f.clipboard).toHaveBeenLastCalledWith(original.draft)
  await click(button(history, '重试这条消息'))
  await settled(() => expect(saved().phase).toBe('confirmed'))
  expect(f.submit).toHaveBeenCalledTimes(3)
  expect(f.submit.mock.calls[2]).toEqual(f.submit.mock.calls[0])
  expect(editor(restored.element).textContent).toBe('Keep this neighboring draft')
  expect(storedAttempt().operationId).toBe(f.submit.mock.calls[1]![0].operationId)
})

it('retains a legacy unknown with no original condition without blocking a distinct current message', async () => {
  const original = { operationId: 'legacy-original-operation', runId: 'run-original', draft: body, phase: 'unknown' as const }
  getDeviceWorkface().updateConversation({ version: 1, drafts: [[draftKey, 'A new explicit message']], responses: [], attempts: [[draftKey, original]] })
  const f = consumer(), view = await mount(<MobileConversationSurface {...f.options} />)
  await click(button(view.element, 'Send'))
  await settled(() => expect(storedAttempt().phase).toBe('confirmed'))
  expect(f.submit).toHaveBeenCalledOnce()
  expect(f.submit.mock.calls[0]![0].prompt).toBe('A new explicit message')
  const key = JSON.stringify(['retained-prompt', 'session-original', original.operationId])
  expect(getDeviceWorkface().snapshot().record.conversation.attempts.find(([id]) => id === key)![1]).toEqual(original)
  await click(button(view.element.querySelector<HTMLElement>('[data-retained="true"]')!, '重试这条消息'))
  expect(f.submit).toHaveBeenCalledOnce()
  expect(getDeviceWorkface().snapshot().record.conversation.attempts.find(([id]) => id === key)![1]).not.toHaveProperty('request')
})

it('never gives an unresolved identical input a new identity after a neighboring message became active', async () => {
  const f = consumer()
  f.submit.mockRejectedValueOnce(Object.assign(new Error('original partial ACK unknown'), { code: 'TRANSPORT_LOST',
    controlFailure: { disposition: 'unknown', confirmedInputBytes: 9 } })).mockImplementation(acceptedPrompt)
  const view = await mount(<MobileConversationSurface {...f.options} />)
  await paste(view.element, body); await plainEnter(view.element)
  await settled(() => expect(storedAttempt().phase).toBe('unknown'))
  const originalInput = structuredClone(f.submit.mock.calls[0]![0])
  await replaceDraft(view.element, 'Independent neighbor'); await click(button(view.element, 'Send'))
  await settled(() => expect(storedAttempt().phase).toBe('confirmed'))
  await paste(view.element, body); await click(button(view.element, 'Send'))
  expect(f.submit).toHaveBeenCalledTimes(3)
  expect(f.submit.mock.calls[2]![0]).toEqual(originalInput)
  expect(storedAttempt().operationId).toBe(f.submit.mock.calls[1]![0].operationId)
})

it('still lets Core reject the independent message without settling or replaying the original unknown', async () => {
  const f = consumer()
  f.submit.mockRejectedValueOnce(Object.assign(new Error('original ACK unknown'), { code: 'TRANSPORT_LOST',
    controlFailure: { disposition: 'unknown', confirmedInputBytes: 9 } }))
    .mockRejectedValueOnce(Object.assign(new Error('current Core permission refused'), { code: 'CONTROL_FORBIDDEN' }))
  const view = await mount(<MobileConversationSurface {...f.options} />)
  await paste(view.element, body); await click(button(view.element, 'Send'))
  await settled(() => expect(storedAttempt().phase).toBe('unknown'))
  const original = structuredClone(storedAttempt())
  await replaceDraft(view.element, 'New message still needs current Core permission'); await click(button(view.element, 'Send'))
  await settled(() => expect(storedAttempt().phase).toBe('rejected'))
  expect(f.submit).toHaveBeenCalledTimes(2)
  expect(storedAttempt().operationId).not.toBe(original.operationId)
  expect(getDeviceWorkface().snapshot().record.conversation.attempts.find(([key]) => key === JSON.stringify(['retained-prompt', 'session-original', original.operationId]))![1]).toEqual(original)
  expect(editor(view.element).textContent).toBe('New message still needs current Core permission')
})

it('reopens an offline plain Enter intent and binds its first condition without upgrading the original execution choice', async () => {
  const f = consumer(), offline = { state: 'disconnected' as const, message: 'Original Host connection lost' }
  const view = await mount(<MobileConversationSurface {...f.options} connection={offline} />)
  await paste(view.element, body)
  await act(async () => editor(view.element).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  await settled(() => expect(storedAttempt().logId).toBeDefined())
  const original = structuredClone(storedAttempt())
  expect(original).toMatchObject({ explicit: false, inputRequested: false, draft: body, phase: 'rejected' })
  expect(original).not.toHaveProperty('request')
  expect(f.submit).not.toHaveBeenCalled()
  const first = mounted.pop()!
  await act(async () => first.root.unmount()); first.element.remove()
  expect(new DeviceWorkfaceStore(() => localStorage).snapshot().record.conversation.attempts.find(([key]) => key === draftKey)?.[1]).toEqual(original)
  const restored = await mount(<MobileConversationSurface {...f.options} />)
  expect(f.submit).not.toHaveBeenCalled()
  await click(button(restored.element, '重试发送'))
  await settled(() => expect(storedAttempt().phase).toBe('confirmed'))
  expect(f.submit).toHaveBeenCalledOnce()
  const request = f.submit.mock.calls[0]![0]
  expect(request).toMatchObject({ operationId: original.operationId, prompt: body, expectedRun: { runId: 'run-original' }, afterSubmissionId: null })
  expect(request).not.toHaveProperty('allowUncertainTurn')
  expect(request.execution).toBe('default')
  expect(storedAttempt().request).toMatchObject({ execution: 'default', explicit: false })
  expect(log(original.logId!).record.operationId).toBe(original.operationId)
})

it.each(['default', 'immediate'] as const)('binds a proven never-requested %s intent to the current Run only after a new explicit Send in the original Runtime/Host/Session', async execution => {
  const f = consumer(), view = await mount(<MobileConversationSurface {...f.options} />)
  await paste(view.element, body)
  await view.render(<MobileConversationSurface {...f.options} connection={{ state: 'disconnected', message: 'original connection lost before input' }} />)
  if (execution === 'default') await act(async () => editor(view.element).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  else await click(button(view.element, 'Send'))
  await settled(() => expect(storedAttempt().inputRequested).toBe(false))
  const original = structuredClone(storedAttempt())
  expect(original).toMatchObject({ runId: 'run-original', originalHostId: 'host-original', originalRuntimeId: 'original-runtime' })
  expect(original.request).toBeUndefined(); expect(f.submit).not.toHaveBeenCalled()
  const current = session(); current.run = { runId: 'replacement-original-run' }
  f.sessions.set(current.agentSessionId, current)
  await view.render(<MobileConversationSurface {...f.options} />)
  await act(async () => f.emit({ type: 'agent-session', session: current }))
  expect(f.submit).not.toHaveBeenCalled()
  expect(storedAttempt()).toEqual(original)
  await click(button(view.element, 'Send'))
  await settled(() => expect(storedAttempt().phase).toBe('confirmed'))
  expect(f.submit).toHaveBeenCalledExactlyOnceWith({ agentSessionId: current.agentSessionId, operationId: original.operationId,
    prompt: body, authorHuman: true, expectedRun: current.run, execution,
    ...(execution === 'immediate' ? { admissionIntent: { kind: 'manual-actor' } } : { afterSubmissionId: null }) })
  if (execution === 'immediate') {
    expect(storedAttempt().manualInput).toMatchObject({ expectedRun: current.run })
    expect(storedAttempt().request).toBeUndefined()
  } else expect(storedAttempt().request).toMatchObject({ condition: { expectedRun: current.run }, execution, explicit: false })
})

it.each(['host', 'missing-host', 'runtime'] as const)('refuses never-requested Run rebinding when original %s cannot be confirmed', async reason => {
  const key = JSON.stringify(['draft', 'session-original'])
  getDeviceWorkface().updateConversation({ version: 1, drafts: [[key, body]], responses: [], attempts: [[key, {
    operationId: 'original-never-requested', runId: 'run-original', draft: body, phase: 'rejected', inputRequested: false,
    originalRuntimeId: 'original-runtime', ...(reason === 'missing-host' ? {} : { originalHostId: 'host-original' }), explicit: true
  }]] })
  const f = consumer(), current = session(); current.run = { runId: 'replacement-run' }
  if (reason === 'host') current.hostId = 'another-host'
  if (reason === 'runtime') f.replaceRuntime('another-runtime')
  f.sessions.set(current.agentSessionId, current)
  const view = await mount(<MobileConversationSurface {...f.options} />)
  await click(button(view.element, 'Send'))
  await settled(() => expect(storedAttempt().logId).toBeDefined())
  expect(f.submit).not.toHaveBeenCalled()
  expect(storedAttempt()).toMatchObject({ operationId: 'original-never-requested', runId: 'run-original', draft: body, inputRequested: false })
  expect(storedAttempt().request).toBeUndefined()
})


it('refuses a never-dispatched legacy intent whose original explicit choice is unknown', async () => {
  getDeviceWorkface().updateConversation({ version: 1, drafts: [[draftKey, body]], responses: [],
    attempts: [[draftKey, { operationId: 'legacy-unrequested-operation', runId: 'run-original', draft: body,
      phase: 'rejected', inputRequested: false, originalRuntimeId: 'original-runtime' }]] })
  const f = consumer(), view = await mount(<MobileConversationSurface {...f.options} />)
  await click(button(view.element, '重试发送'))
  await settled(() => expect(storedAttempt().logId).toBeDefined())
  expect(f.submit).not.toHaveBeenCalled()
  expect(storedAttempt()).not.toHaveProperty('request')
  expect(storedAttempt()).not.toHaveProperty('explicit')
  expect(log(storedAttempt().logId!).record).toMatchObject({ operationId: 'legacy-unrequested-operation',
    stage: 'retry-validation', error: { code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' } })
  expect(view.element.textContent).toContain('无法确认这条消息最初选择的执行方式')
})


it('keeps explicit Mobile manual intent independent of a declared Native capability', async () => {
 const f = consumer()
 const catalog=f.client.catalog();f.client.catalog=()=>catalog.map(provider=>({...provider,capabilities:{...provider.capabilities,promptExecution:{immediate:'interrupt-before-input' as const}}}))
 expect(f.client.catalog().find(p => p.id === 'codex')!.capabilities.promptExecution).toEqual({immediate: 'interrupt-before-input'})
 const view = await mount(<MobileConversationSurface {...f.options} />)
 await paste(view.element, body)
 await click(button(view.element, 'Send'))
 await settled(() => expect(f.submit).toHaveBeenCalledOnce())
 expect(f.submit.mock.calls[0]![0]).toMatchObject({prompt: body,execution: 'immediate',admissionIntent: {kind: 'manual-actor'}})
})
