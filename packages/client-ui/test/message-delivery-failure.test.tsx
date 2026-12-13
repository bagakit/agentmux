// @vitest-environment happy-dom
import { fixtureEpoch as _reshape_fixtureEpoch } from "../../../test/fixture-values.mjs"
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MessageDeliveryFailure } from '../src/components/MessageDeliveryFailure.js'
import { messageDeliveryDiagnosticExport, messageDeliveryDiagnosticReport, presentMessageDeliveryFailure } from '../src/lib/message-delivery-presentation.js'
import type { ClientDeliveryLog } from '../src/lib/delivery-diagnostics.js'
import type { AgentInputSubmissionReceipt, AgentInputWaitStopReceipt } from '@agentmux/core'

const logId = 'delivery-6156f51c-b81f-42cd-959a-1c43b99742be'
const original = 'Original input preparation timed out. {"preclaimObservation":{"phase":"current-pane"}}'
const failure = () => Object.assign(new Error(original), { code: 'AGENT_PROMPT_PREPARATION_FAILED',
  detail: '{"complete":"unaltered nested detail"}', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } })
function savedInput(): AgentInputSubmissionReceipt {
  const key = { kind: 'prompt' as const, agentSessionId: 'original-session', expectedRun: { runId: 'original-run' }, submissionId: 'original-operation' }
  const ref = { key, waitGeneration: 1 }
  return { key, ref, persistence: 'confirmed', admission: null, status: 'waiting', observation: 'rejoin-needed',
    control: { ref, state: 'enabled', at: _reshape_fixtureEpoch(0, 0, 2), waiting: { phase: 'observer', reason: 'observer-stopped', wake: 'explicit-rejoin',
      failure: { name: 'AbortError', message: 'This operation was aborted' }, observation: { phase: 'native-peer' } } } }
}
const log = (): ClientDeliveryLog => ({ owner: 'original-owner', localSaved: true, localIssue: null, notificationIssue: null, remote: null, reportIssue: null,
  record: { logId, source: 'client', hostId: 'original-host', agentSessionId: 'original-session', expectedRunId: 'original-run',
    operationId: 'original-operation', afterSubmissionId: 'previous-submission', conditionAvailable: true, promptDigest: null,
    execution: 'immediate', startedAt: _reshape_fixtureEpoch(0, 0, 1), failedAt: _reshape_fixtureEpoch(0, 0, 2), stage: 'core-submit', error: {
      name: 'AgentMuxError', message: original, code: 'AGENT_PROMPT_PREPARATION_FAILED', detail: '{"original":"detail"}',
      controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }
    } } })
let container: HTMLDivElement, root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })
const render = async (node: ReactNode) => { await act(async () => root.render(node)) }
async function reveal(selector: string) {
  const details = container.querySelector<HTMLDetailsElement>(selector)!
  if (!details.open) await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
}
async function click(label = '复制诊断摘要') {
  if (label === '复制完整资料') {
    await reveal('.message-delivery-failure__details')
    if (!container.querySelector('[data-embedded]')) await reveal('.message-delivery-failure__original')
  }
  const button = [...container.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === label || button.textContent === label)
  expect(button).toBeDefined(); await act(async () => button!.click())
}

it('shows concise preparation cause and state while preserving the original error and all stable diagnostic identities', async () => {
  const copy = vi.fn<(text: string) => Promise<boolean>>(async () => true), error = failure(), diagnostic = log()
  await render(<MessageDeliveryFailure error={error} logId={logId} log={diagnostic} copyText={copy} />)
  expect(container.querySelector('.message-delivery-failure__heading')!.textContent).toBe('本次准备未完成')
  expect(container.querySelector('[role="alert"]')!.textContent).toContain('尚未写入输入')
  expect(container.querySelector('.message-delivery-failure__state')!.textContent).not.toContain('preclaimObservation')
  expect(container.querySelector('details')!.open).toBe(false)
  expect(container.querySelector('summary')!.textContent).toBe('技术详情')
  await click('复制完整资料')
  const report = copy.mock.calls[0]![0]
  expect(JSON.parse(report).error).toMatchObject({ message: original, detail: error.detail, stack: error.stack })
  for (const value of [logId, 'original-host', 'original-session', 'original-run', 'original-operation', 'previous-submission']) expect(report).toContain(value)
  expect(container.querySelector('[data-copy-state]')!.textContent).toBe('完整资料已复制')
  expect(container.querySelector('[aria-label="完整诊断原文"]')!.textContent).toBe(report)
})

it('the compact host presentation shows the next action and folds technical explanations without clipping original diagnostics or changing retry and copy receipts', async () => {
  const copy = vi.fn<(text: string) => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const retry = vi.fn(), error = failure(), diagnostic = log()
  await render(<MessageDeliveryFailure compact error={error} logId={logId} log={diagnostic} copyText={copy} onRetry={retry} />)
  expect(container.querySelector('section')?.dataset.compact).toBe('true')
  expect(container.querySelector('details')!.open).toBe(false)
  expect(container.querySelector('.message-delivery-failure__state')!.closest('details')).not.toBeNull()
  expect(container.querySelector('summary')!.textContent).toBe('详情')
  await click(); expect(container.querySelector('[data-copy-state]')!.getAttribute('data-copy-state')).toBe('failed')
  await click(); expect(container.querySelector('[data-copy-state]')!.getAttribute('data-copy-state')).toBe('copied')
  const report = copy.mock.calls[1]![0]
  expect(report).toBe(messageDeliveryDiagnosticReport({ error, logId, log: diagnostic }))
  await reveal('.message-delivery-failure__details')
  expect(container.querySelector('[aria-label="诊断摘要"]')!.textContent).toBe(report)
  for (const value of [logId, 'original-host', 'original-session', 'original-run', 'original-operation', 'previous-submission']) expect(report).toContain(value)
  expect(retry).not.toHaveBeenCalled()
  await click('重试'); expect(retry).toHaveBeenCalledTimes(1)
})

it('only describes compaction from typed facts and this-call no-input evidence; original unknown takes precedence', () => {
  expect(presentMessageDeliveryFailure({ error: failure(), preparationReason: 'context-compaction' })).toMatchObject({ kind: 'waiting', title: '正在整理上下文' })
  expect(presentMessageDeliveryFailure({ error: failure(), preparationReason: 'native-busy' })).toMatchObject({ kind: 'waiting', title: 'Agent 暂时忙碌' })
  expect(presentMessageDeliveryFailure({ error: failure(), preparationReason: 'context-compaction', inputUnconfirmed: true })).toMatchObject({ kind: 'unknown', title: '发送结果待核实' })
  const unknown = Object.assign(failure(), { controlFailure: { disposition: 'unknown', confirmedInputBytes: 0 } })
  expect(presentMessageDeliveryFailure({ error: unknown, preparationReason: 'context-compaction' }).state).not.toContain('尚未写入')
  expect(presentMessageDeliveryFailure({ error: 'Compacting context · esc to interrupt' }).title).not.toBe('正在整理上下文')
})

it('keeps old generic failures honest and does not clip complete copy even beyond the usual diagnostic budget', async () => {
  const raw = 'Legacy error {"detail":"' + '原始事实'.repeat(18000) + '"}\nfinal-marker', copy = vi.fn<(text: string) => Promise<boolean>>(async () => true)
  await render(<MessageDeliveryFailure error={raw} copyText={copy} />)
  expect(container.querySelector('[role="alert"]')!.textContent).not.toContain('尚未写入')
  expect(container.querySelector('.message-delivery-failure__next')!.textContent).toContain('输入结果未知')
  await click('复制完整资料')
  expect(JSON.parse(copy.mock.calls[0]![0]).error).toBe(raw)
  expect(JSON.parse(messageDeliveryDiagnosticExport({ error: raw })).error).toContain('final-marker')
})

it('shows confirmed recovery failure without opening technical details or suggesting a retry', async () => {
  const message = '原生续接标识尚未确认。\nlogid: original-log'
  const error = Object.assign(new Error(message), { code: 'AGENT_NATIVE_IDENTITY_UNCONFIRMED',
    controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } })
  await render(<MessageDeliveryFailure compact context="tool" error={error} copyText={async () => true} onRetry={vi.fn()} />)
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('消息未送出 · 尚未确认原会话的续接标识')
  expect(container.querySelector('details')?.open).toBe(false)
  await reveal('.message-delivery-failure__details')
  expect(container.querySelector('[aria-label="诊断摘要"]')?.textContent).toContain('original-log')
  expect([...container.querySelectorAll('button')].some(button => button.textContent === '重试')).toBe(false)
  expect(presentMessageDeliveryFailure({ error, inputUnconfirmed: true })).toMatchObject({ kind: 'unknown' })
})

it('separates a known condition refusal from the original unknown delivery without recommending the frozen retry', () => {
  const error = Object.assign(new Error('Original condition changed.'), { code: 'AGENT_PROMPT_CONDITION_CHANGED',
    controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } })
  const result = presentMessageDeliveryFailure({ error, inputUnconfirmed: true })
  expect(result).toMatchObject({ kind: 'condition-changed', title: '发送条件已变化' })
  expect(result.state).toContain('本次尝试未写入')
  expect(result.state).toContain('此前的投递结果仍需核对')
  expect(result.action).toContain('避免重复发送')
  expect(result.action).not.toContain('重试')
  expect(presentMessageDeliveryFailure({ error: Object.assign(error, { code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' }),
    inputUnconfirmed: true }).kind).toBe('unknown')
})

it('does not expose the unchanged-condition retry callback while copy and original details remain available', async () => {
  const retry = vi.fn(), copy = vi.fn(async () => true)
  await render(<MessageDeliveryFailure error={Object.assign(new Error('Original condition changed'), {
    code: 'AGENT_PROMPT_CONDITION_CHANGED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }
  })} inputUnconfirmed onRetry={retry} copyText={copy} />)
  expect(container.querySelector('[data-kind="condition-changed"]')).not.toBeNull()
  expect([...container.querySelectorAll('button')].some(button => button.textContent === '重试此操作')).toBe(false)
  await click()
  expect(copy).toHaveBeenCalledTimes(1)
  expect(retry).not.toHaveBeenCalled()
})

it.each(['false', 'reject'] as const)('reports actual clipboard %s and allows copying again without replaying Input', async outcome => {
  const copy = vi.fn<(text: string) => Promise<boolean>>()
  if (outcome === 'false') copy.mockResolvedValueOnce(false); else copy.mockRejectedValueOnce(new Error('OS clipboard refused'))
  copy.mockResolvedValueOnce(true)
  const retry = vi.fn()
  await render(<MessageDeliveryFailure error={failure()} copyText={copy} onRetry={retry} />)
  await click(); expect(container.querySelector('[data-copy-state]')!.textContent).toContain('复制失败')
  await click(); expect(container.querySelector('[data-copy-state]')!.textContent).toBe('诊断摘要已复制')
  expect(copy.mock.calls[0]![0]).toBe(copy.mock.calls[1]![0]); expect(retry).not.toHaveBeenCalled()
})

it('keeps named copy actions ahead of the diagnostic text and reports a failure in place', async () => {
  let finishCopy!: (copied: boolean) => void
  const copy = vi.fn<(text: string) => Promise<boolean>>()
    .mockImplementationOnce(() => new Promise(resolve => { finishCopy = resolve })).mockResolvedValueOnce(true)
  const retry = vi.fn(), error = failure(), inputReceipt = savedInput()
  await render(<MessageDeliveryFailure embedded error={error} inputReceipt={inputReceipt} copyText={copy} onRetry={retry}
    originalRecord={<p data-original-receipt>Original receipt</p>} />)
  const technical = container.querySelector<HTMLDetailsElement>('.message-delivery-failure__details')!
  await act(async () => { technical.open = true; technical.dispatchEvent(new Event('toggle')) })
  const originalReceipt = technical.querySelector('[data-original-receipt]')!
  const full = technical.querySelector<HTMLButtonElement>('[aria-label="复制完整资料"]')!
  const report = technical.querySelector('[aria-label="诊断摘要"]')!
  expect(originalReceipt.compareDocumentPosition(full) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(full.compareDocumentPosition(report) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  full.focus()
  await click('复制完整资料')
  expect(document.activeElement).toBe(full)
  expect(full.getAttribute('aria-disabled')).toBe('true')
  await click('复制完整资料')
  expect(copy).toHaveBeenCalledTimes(1)

  await act(async () => finishCopy(false))
  expect(full.textContent).toBe('复制完整资料')
  expect(document.activeElement).toBe(full)
  expect([...technical.querySelectorAll('[role="status"]')].map(status => status.textContent)).toEqual(['复制失败。请再点“复制完整资料”，或展开原文手动复制。'])
  await click('复制完整资料')
  expect(technical.querySelector('[data-copy-state]')?.textContent).toBe('完整资料已复制')
  expect(copy.mock.calls[0]![0]).toBe(copy.mock.calls[1]![0])
  expect(JSON.parse(copy.mock.calls[1]![0]).inputReceipt).toEqual(inputReceipt)
  expect(retry).not.toHaveBeenCalled()
})

it('keeps the pending summary copy independent while the original technical report opens and closes', async () => {
  let finish!: (copied: boolean) => void
  const copy = vi.fn<(text: string) => Promise<boolean>>(() => new Promise(resolve => { finish = resolve }))
  const inputReceipt = savedInput()
  await render(<MessageDeliveryFailure embedded pendingMessage={<p>Original body</p>} error={null}
    inputReceipt={inputReceipt} copyText={copy} />)
  const summary = container.querySelector<HTMLButtonElement>('[aria-label="复制诊断摘要"]')!
  const details = container.querySelector<HTMLDetailsElement>('.message-delivery-failure__details')!
  summary.focus()
  await click()
  for (const open of [true, false]) {
    await act(async () => { details.open = open; details.dispatchEvent(new Event('toggle')) })
    expect(container.querySelectorAll('[aria-label="复制诊断摘要"]')).toHaveLength(1)
    expect(summary.getAttribute('aria-disabled')).toBe('true')
    await click()
  }
  expect(copy).toHaveBeenCalledExactlyOnceWith(messageDeliveryDiagnosticReport({ error: null, inputReceipt }))
  await act(async () => finish(true))
  expect(document.activeElement).toBe(summary)
  expect(container.querySelector('[data-copy-state="copied"]')?.textContent).toContain('诊断摘要已复制')
})

it('reads full diagnostic facts only on demand and reuses them through clipboard feedback', async () => {
  const readOriginal = vi.fn(() => 'original native details')
  const error = Object.defineProperty(failure(), 'nativeFact', { get: readOriginal })
  const copy = vi.fn<(text: string) => Promise<boolean>>().mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  await render(<MessageDeliveryFailure embedded error={error} copyText={copy} />)
  expect(readOriginal).not.toHaveBeenCalled()
  await reveal('.message-delivery-failure__details')
  await click()
  expect(readOriginal).not.toHaveBeenCalled()
  await click('复制完整资料')
  await click('复制完整资料')
  await reveal('.message-delivery-failure__original')
  expect(readOriginal).toHaveBeenCalledTimes(1)
  expect(container.querySelector('[aria-label="完整诊断原文"]')?.textContent).toBe(copy.mock.calls[2]![0])
  expect(JSON.parse(copy.mock.calls[2]![0]).error.nativeFact).toBe('original native details')
})

it('cannot let an old delayed clipboard completion acknowledge a different report', async () => {
  let release!: (copied: boolean) => void
  const copy = vi.fn(() => new Promise<boolean>(resolve => { release = resolve }))
  await render(<MessageDeliveryFailure error={failure()} logId={logId} copyText={copy} />)
  await click(); expect(container.querySelector('[aria-label="复制诊断摘要"]')!.getAttribute('aria-disabled')).toBe('true')
  await render(<MessageDeliveryFailure error="A different original error" copyText={copy} />)
  await act(async () => release(true))
  expect(container.querySelector('[data-copy-state]')!.getAttribute('data-copy-state')).toBe('idle')
})

it('uses the saved Core receipt after observation ends, retaining the full receipt and original error in copy', async () => {
  const inputReceipt = savedInput(), error = new DOMException('This operation was aborted', 'AbortError')
  const copy = vi.fn(async (_text: string) => true), retry = vi.fn()
  await render(<MessageDeliveryFailure compact error={error} inputReceipt={inputReceipt} copyText={copy} onRetry={retry} />)
  expect(container.querySelector('section')!.dataset.kind).toBe('saved-waiting')
  expect(container.querySelector('.message-delivery-failure__heading')!.textContent).toBe('已保存 · 等待确认')
  expect(container.querySelector('[role="alert"]')).toBeNull()
  expect(container.querySelector('.message-delivery-failure__next')!.textContent).toContain('继续确认原环境')
  await click('复制完整资料')
  const report = copy.mock.calls[0]![0]
  expect(report).toContain('This operation was aborted')
  expect(JSON.parse(report).inputReceipt).toEqual(inputReceipt)
  expect(report).not.toContain('输入结果未知')
  expect(retry).not.toHaveBeenCalled()
  await click('继续确认'); expect(retry).toHaveBeenCalledOnce()
})

it('does not infer waiting or a non-dispatch result from an AbortError or a phase without a Core receipt', () => {
  const error = { name: 'AbortError', message: 'This operation was aborted', waitingObservation: { phase: 'native-peer' } }
  expect(presentMessageDeliveryFailure({ error }).kind).toBe('unknown')
})

it.each(['prior-unknown', 'partial', 'dispatch', 'admission', 'unknown-receipt'] as const)(
  'keeps %s evidence ahead of a waiting projection', evidence => {
    const inputReceipt = savedInput()
    if (evidence === 'dispatch') inputReceipt.control.state = 'dispatch-authorized'
    if (evidence === 'admission') inputReceipt.admission = { agentSessionId: inputReceipt.key.agentSessionId, run: inputReceipt.key.expectedRun }
    if (evidence === 'unknown-receipt') inputReceipt.status = 'unknown'
    const result = presentMessageDeliveryFailure({ inputReceipt, inputUnconfirmed: evidence === 'prior-unknown',
      error: evidence === 'partial' ? { controlFailure: { disposition: 'not_applied', confirmedInputBytes: 1 } } : new Error('observation ended') })
    expect(result.kind).toBe('unknown')
    expect(result.action).toContain('避免重复发送')
  })

it('keeps an exact stop receipt ahead of a stale waiting projection, without borrowing another key or generation', () => {
  const inputReceipt = savedInput()
  const inputStopReceipt: AgentInputWaitStopReceipt = { ref: structuredClone(inputReceipt.ref), cancelOperationId: 'original-stop', outcome: 'stopped-before-dispatch', at: _reshape_fixtureEpoch(0, 0, 3) }
  expect(presentMessageDeliveryFailure({ error: 'inspect failed', inputReceipt, inputStopReceipt }).kind).toBe('stopped')
  const report = messageDeliveryDiagnosticExport({ error: 'inspect failed', inputReceipt, inputStopReceipt })
  expect(JSON.parse(report).inputStopReceipt).toEqual(inputStopReceipt)
  for (const ref of [
    { ...inputReceipt.ref, waitGeneration: 2 },
    { ...inputReceipt.ref, key: { ...inputReceipt.key, agentSessionId: 'other-session' } },
    { ...inputReceipt.ref, key: { ...inputReceipt.key, expectedRun: { runId: 'other-run' } } },
    { ...inputReceipt.ref, key: { kind: 'prompt' as const, agentSessionId: 'original-session', expectedRun: { runId: 'original-run' }, submissionId: 'other-input' } },
    { ...inputReceipt.ref, key: { kind: 'message' as const, agentSessionId: 'original-session', expectedRun: { runId: 'original-run' }, messageId: 'original-operation' } }
  ]) expect(presentMessageDeliveryFailure({ error: 'inspect failed', inputReceipt, inputStopReceipt: { ...inputStopReceipt, ref } }).kind).toBe('saved-waiting')
})

it.each(['admitted', 'not-applied'] as const)('reports the original %s receipt and offers no replay callback', async status => {
  const inputReceipt = { ...savedInput(), status }, retry = vi.fn()
  const diagnostic = log()
  diagnostic.record.error.controlFailure = { disposition: 'unknown', confirmedInputBytes: 1 }
  await render(<MessageDeliveryFailure error="Old observation ended" errorCode="AGENT_PROMPT_CONDITION_CHANGED" log={diagnostic}
    inputUnconfirmed inputReceipt={inputReceipt} onRetry={retry} copyText={async () => true} />)
  expect(container.querySelector('section')!.dataset.kind).toBe(status)
  if (status === 'not-applied') {
    expect(container.querySelector('.message-delivery-failure__state')!.textContent).toContain('原消息已保留')
    expect(container.querySelector('.message-delivery-failure__state')!.textContent).not.toContain('Native 明确拒绝')
  }
  expect([...container.querySelectorAll('button')].some(button => button.textContent?.includes('重试'))).toBe(false)
  expect(retry).not.toHaveBeenCalled()
})


it('copies a compact source-labelled snapshot with exact input and machine reason, without stacks or duplicated waiting payloads', () => {
  const inputReceipt = savedInput()
  inputReceipt.control.waiting = { phase: 'native-environment', reason: 'original-environment-unconfirmed', wake: 'explicit-rejoin',
    mechanism: 'unconfirmed', observation: { phase: 'native-peer', failure: { name: 'AgentMuxError', code: 'AGENT_NATIVE_INPUT_UNCONFIRMED',
      message: 'Original channel is unconfirmed', detail: '{"phase":"native-peer","reason":"original-connection-absent"}', stack: 'STACK_MUST_STAY_IN_FULL' } } }
  const error = inputReceipt.control.waiting.observation!.failure!
  const report = messageDeliveryDiagnosticReport({ error, inputReceipt, logId })
  expect(report).toContain(JSON.stringify(inputReceipt.ref.key))
  expect(report.split('original-operation')).toHaveLength(2)
  expect(report).toContain('等待代次: 1')
  for (const value of ['status=waiting', 'control=enabled', 'persistence=confirmed', 'observation=rejoin-needed', 'native-peer（观察位置）',
    'reason=original-environment-unconfirmed', 'mechanism=unconfirmed', 'original-connection-absent', 'error.detail（收到的原因字段）', logId]) expect(report).toContain(value)
  expect(report).not.toContain('STACK_MUST_STAY_IN_FULL')
  expect(report).not.toContain('waitingObservation')
  expect(report).toContain('不代签此前未输入')
})

it('exports each received source once, references only the identical waiting error, and retains distinct equal errors and upstream truncation', () => {
  const inputReceipt = savedInput(), original = inputReceipt.control.waiting!
  if (original.phase !== 'observer') throw new Error('Fixture must use the actual observer receipt')
  const error = original.failure, diagnostic = log()
  const snapshot = JSON.parse(messageDeliveryDiagnosticExport({ error, inputReceipt, log: diagnostic }))
  expect(snapshot.error).toEqual({ sourceRef: 'inputReceipt.control.waiting.failure' })
  expect(snapshot.inputReceipt).toEqual(inputReceipt)
  expect(snapshot.log).toEqual(diagnostic)
  expect(messageDeliveryDiagnosticExport({ error, inputReceipt }).split('This operation was aborted')).toHaveLength(2)
  const other = { ...error, truncated: true, detail: 'Received bounded detail' }
  const distinct = JSON.parse(messageDeliveryDiagnosticExport({ error: other, inputReceipt }))
  expect(distinct.error).toEqual(other)
  expect(distinct.inputReceipt.control.waiting.failure).toEqual(error)
  expect(distinct.error).not.toHaveProperty('sourceRef')
  expect(distinct.scope).toContain('上游 truncated')
})

it('keeps received non-enumerable error fields, repeated shared objects, exact cause and cycles in full export', () => {
  const shared = { machine: 'unchanged' }, cause = new Error('Inner cause')
  const error = Object.assign(new Error('Original failure', { cause }), { detail: 'Received detail', left: shared, right: shared })
  Object.assign(cause, { parent: error })
  const exported = JSON.parse(messageDeliveryDiagnosticExport({ error }))
  expect(exported.error).toMatchObject({ message: error.message, stack: error.stack, detail: error.detail, left: shared, right: shared,
    cause: { message: cause.message, stack: cause.stack, parent: '[circular reference]' } })
})

it('invalidates a delayed copy when only full source changes, even while the summary is unchanged', async () => {
  let release!: (copied: boolean) => void
  const copy = vi.fn(() => new Promise<boolean>(resolve => { release = resolve }))
  const first = Object.assign(new Error('Same visible cause'), { stack: 'first-source-stack' })
  const second = Object.assign(new Error('Same visible cause'), { stack: 'second-source-stack' })
  expect(messageDeliveryDiagnosticReport({ error: first })).toBe(messageDeliveryDiagnosticReport({ error: second }))
  await render(<MessageDeliveryFailure error={first} copyText={copy} />)
  await click('复制完整资料')
  await render(<MessageDeliveryFailure error={second} copyText={copy} />)
  await act(async () => release(true))
  expect(container.querySelector('[data-copy-state]')!.getAttribute('data-copy-state')).toBe('idle')
  expect(container.querySelector('[data-copy-kind="full"]')).toBeNull()
  expect(container.textContent).not.toContain('完整资料已复制')
})

it('keeps the two Clipboard actions separate and rejects stale results from the other action', async () => {
  let release!: (copied: boolean) => void
  const copy = vi.fn<(text: string) => Promise<boolean>>().mockImplementationOnce(() => new Promise(resolve => { release = resolve })).mockResolvedValueOnce(true)
  await render(<MessageDeliveryFailure error={failure()} copyText={copy} />)
  await click()
  await click('复制完整资料')
  await act(async () => release(false))
  expect(container.querySelector('[data-copy-state]')!.getAttribute('data-copy-kind')).toBe('full')
  expect(container.querySelector('.message-delivery-failure__details [data-copy-kind="full"]')!.textContent).toBe('完整资料已复制')
  expect(container.querySelector('[aria-label="复制诊断摘要"]')!.textContent).toBe('复制诊断摘要')
  expect(copy.mock.calls[0]![0]).not.toContain('"stack"')
  expect(JSON.parse(copy.mock.calls[1]![0]).error.stack).toBeDefined()
})

it.each(['summary', 'full'] as const)('does not report a non-Boolean Clipboard response as %s success', async kind => {
  await render(<MessageDeliveryFailure error={failure()} copyText={async () => undefined as unknown as boolean} />)
  await click(kind === 'summary' ? '复制诊断摘要' : '复制完整资料')
  expect(container.querySelector('[data-copy-state]')!.getAttribute('data-copy-state')).toBe('failed')
})


it('exports DOMException name and message even when the platform stores them on its prototype', () => {
  const error = new DOMException('Original native observation stopped', 'AbortError')
  expect(JSON.parse(messageDeliveryDiagnosticExport({ error })).error).toMatchObject({ name: 'AbortError', message: 'Original native observation stopped' })
})

it('keeps partial and unknown evidence explicit in the brief, without calling the original input unsent', () => {
  const inputReceipt = savedInput()
  inputReceipt.control.state = 'dispatch-authorized'
  const report = messageDeliveryDiagnosticReport({ error: { name: 'Original', message: 'attempt stopped', controlFailure: { disposition: 'unknown', confirmedInputBytes: 12 } }, inputReceipt, inputUnconfirmed: true })
  expect(report).toContain('发送结果待核实')
  expect(report).toContain('control=dispatch-authorized')
  expect(report).toContain('"confirmedInputBytes":12')
  expect(report).not.toContain('尚未写入输入')
  expect(report).not.toContain('未被接纳')
})


it('keeps a distinct original Core failure beside a transport error without mistaking observation position for cause', () => {
  const inputReceipt = savedInput()
  inputReceipt.control.waiting = { phase: 'native-environment', reason: 'original-environment-unconfirmed', wake: 'explicit-rejoin',
    observation: { phase: 'native-peer', failure: { name: 'AgentMuxError', message: 'Original native channel unavailable',
      code: 'AGENT_NATIVE_INPUT_UNCONFIRMED', detail: '{"reason":"original-connection-absent"}' } } }
  const report = messageDeliveryDiagnosticReport({ error: new DOMException('Short observer ended', 'AbortError'), inputReceipt })
  expect(report).toContain('Short observer ended')
  expect(report).toContain('inputReceipt.control.waiting.observation.failure.detail（收到的原因字段）: {"reason":"original-connection-absent"}')
  expect(report).not.toContain('尚未写入输入')
})


it('presents terminal byte confirmation as information, without Native admission, task completion or a replay action', async () => {
  const inputReceipt = { ...savedInput(), status: 'terminal-confirmed' as const }, retry = vi.fn()
  await render(<MessageDeliveryFailure compact error="Old reader ended" inputReceipt={inputReceipt} onRetry={retry} copyText={async () => true} />)
  const surface = container.querySelector('section')!
  expect(surface.dataset.kind).toBe('terminal-confirmed')
  expect(surface.textContent).toContain('已写入终端')
  expect(surface.textContent).toContain('Agent 是否接收、何时处理仍待确认')
  expect(surface.textContent).not.toContain('任务已完成')
  expect(surface.querySelector('[role="alert"]')).toBeNull()
  expect([...surface.querySelectorAll('button')].some(button => button.textContent?.includes('重试'))).toBe(false)
  expect(retry).not.toHaveBeenCalled()
})


it('explains Core-owned first delivery after Session recovery without asking for another confirmation', async () => {
  const inputReceipt = savedInput()
  inputReceipt.observation = 'owned'
  inputReceipt.control.waiting = { phase: 'session', reason: 'session-resume-needed', wake: 'session-restored' }
  await render(<MessageDeliveryFailure compact error={null} inputReceipt={inputReceipt} copyText={vi.fn()} />)
  expect(container.querySelector('section')!.dataset.kind).toBe('saved-waiting')
  expect(container.querySelector('.message-delivery-failure__heading')!.textContent).toBe('已保存 · 等待恢复')
  expect(container.textContent).toContain('原对话恢复后会自动继续首次投递')
  expect(container.querySelector('.message-delivery-failure__next')!.textContent).toBe('无需重复发送。若不再需要，可停止等待。')
})


it('says an input waiting for its Agent to start continues on its own, not after a recovery', async () => {
  const inputReceipt = savedInput()
  inputReceipt.observation = 'owned'
  inputReceipt.control.waiting = { phase: 'session', reason: 'native-session-starting', wake: 'session-restored' }
  await render(<MessageDeliveryFailure compact error={null} inputReceipt={inputReceipt} copyText={vi.fn()} />)
  expect(container.querySelector('.message-delivery-failure__heading')!.textContent).toBe('已保存 · 等待启动')
  expect(container.textContent).toContain('Agent 完成启动后自动继续首次投递')
  expect(container.textContent).not.toContain('语义恢复')
})

it('keeps unowned recovery waiting explicit when the original author must rejoin', () => {
  const inputReceipt = savedInput()
  inputReceipt.control.waiting = { phase: 'session', reason: 'session-resume-needed', wake: 'session-restored' }
  const result = presentMessageDeliveryFailure({ error: null, inputReceipt })
  expect(result.title).toBe('已保存 · 等待确认')
  expect(result.state).toContain('当前等待尚未接回')
  expect(result.action).toContain('继续确认原环境')
})

it('reports storage capacity and the confirmed zero-byte result without inferring transaction settlement', () => {
  const error = Object.assign(new Error('Storage blocked the first save.'), {
    code: 'AGENT_INPUT_INTAKE_RETRYABLE', storageCapacity: 'disk-full',
    controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }
  })
  expect(presentMessageDeliveryFailure({ error })).toMatchObject({
    kind: 'not-applied', title: '目标 Host 磁盘空间不足', state: '目标 Host 磁盘空间不足。本次尝试未写入输入。'
  })
  expect(presentMessageDeliveryFailure({ error, inputUnconfirmed: true })).toMatchObject({
    kind: 'unknown', title: '发送结果待核实'
  })
})

it('shows exact native adoption above an unresolved transport receipt while the original diagnostic stays available', async () => {
  const inputReceipt = { ...savedInput(), status: 'unknown' as const }
  const renderReceipt = (nativeAdmitted?: boolean) => render(<MessageDeliveryFailure error={null} nativeAdmitted={nativeAdmitted}
    inputReceipt={inputReceipt} copyText={async () => true} />)
  await renderReceipt(true)
  expect(container.querySelector('[data-kind]')?.getAttribute('data-kind')).toBe('native-admitted')
  expect(container.querySelector('.message-delivery-failure__heading')?.textContent).toBe('原对话已接收')
  expect(container.querySelector('.message-delivery-failure__state')?.textContent).toContain('原传输回执仍待核实')
  await renderReceipt()
  expect(container.querySelector('.message-delivery-failure__heading')?.textContent).toBe('发送结果待核实')
  inputReceipt.nativeAdoption = { state: 'observed', recordId: 'native-original', refresh: 'unavailable' }
  await renderReceipt()
  expect(container.querySelector('.message-delivery-failure__heading')?.textContent).toBe('上次已确认接收')
  expect(inputReceipt.status).toBe('unknown')
})

it.each([['terminal-confirmed', '终端已确认写入'], ['launch-carried', '随恢复启动提交'], ['stopped', '原等待已停止']] as const)(
  'preserves the independent %s receipt under its exact native adoption', (status, transport) => {
    const receipt = { ...savedInput(), status }
    const outcome = presentMessageDeliveryFailure({ error: null, inputReceipt: receipt, nativeAdmitted: true })
    expect(outcome.title).toBe('原对话已接收')
    expect(outcome.state).toContain(transport)
    expect(presentMessageDeliveryFailure({ error: null, inputReceipt: receipt }).kind).toBe(status)
    const retained = presentMessageDeliveryFailure({ error: null, inputReceipt: { ...receipt,
      nativeAdoption: { state: 'observed', recordId: 'retained-native-record', refresh: 'unavailable' } } })
    expect(retained.title).toBe('上次已确认接收')
    expect(retained.state).toContain(transport)
  })

it('shows the original unavailable image in delivery details only before dispatch', async () => {
  const inputReceipt = savedInput()
  inputReceipt.control.waiting = { phase: 'input-environment', reason: 'original-input-unconfirmed', wake: 'explicit-rejoin',
    failure: { name: 'AgentMuxError', message: 'Upload unavailable', code: 'AGENT_PROMPT_IMAGE_UNAVAILABLE', detail: '2',
      controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } } }
  await render(<MessageDeliveryFailure compact inputReceipt={inputReceipt} error={null} copyText={async () => true} />)
  expect(container.textContent).toContain('第 2 张图片不可用')
  expect(presentMessageDeliveryFailure({ error: null, inputSubmission: { status: 'waiting', observation: 'rejoin-needed', unavailableImage: 2 } }).title).toBe('第 2 张图片不可用')
  inputReceipt.control.state = 'dispatch-authorized'
  expect(presentMessageDeliveryFailure({ error: null, inputReceipt }).kind).toBe('unknown')
})

it('reports a saved input with no waiting reason without inventing an environment failure', async () => {
  const inputReceipt = savedInput()
  inputReceipt.observation = 'owned'
  delete inputReceipt.control.waiting
  await render(<MessageDeliveryFailure compact error={null} inputReceipt={inputReceipt} copyText={vi.fn()} />)
  const report = messageDeliveryDiagnosticReport({ error: null, inputReceipt })
  for (const text of [container.textContent!, report]) {
    expect(text).toContain('正在等待投递回执')
    expect(text).not.toContain('输入环境尚未确认')
    expect(text).not.toContain('完整原因保留在详情中')
  }
  expect(report).toContain('observation=owned')
})

it('distinguishes a recoverable observation gap from an explicit rejoin', () => {
  const inputReceipt = savedInput()
  inputReceipt.observation = 'owned'
  inputReceipt.control.waiting = { phase: 'service', reason: 'observation-failed', wake: 'session-restored',
    failure: { name: 'Error', code: 'CTXMUX_UNAVAILABLE', message: 'Runtime disconnected' } }
  expect(presentMessageDeliveryFailure({ error: null, inputReceipt }).state).toContain('连接或会话恢复后')
  inputReceipt.control.waiting.wake = 'explicit-rejoin'
  inputReceipt.observation = 'rejoin-needed'
  expect(presentMessageDeliveryFailure({ error: null, inputReceipt }).state).not.toContain('连接或会话恢复后')
})

it('retains the failing session recovery stage and elapsed time in the copyable report', () => {
  const trace = log()
  trace.record = { ...trace.record, stage: 'session-recovery', failedAt: trace.record.startedAt + 36244 }
  const report = messageDeliveryDiagnosticReport({ log: trace, error: trace.record.error })
  expect(report).toContain('"stage":"session-recovery"')
  expect(report).toContain('"durationMs":36244')
})

it('distinguishes a confirmed recovery refusal from a missing ordinary input receipt', () => {
  const refusal = { error: null, errorCode: 'AGENT_PROMPT_CONDITION_CHANGED',
    unappliedRecovery: { submissionId: 'frozen-original', lifecycleOperationId: 'original-recovery' } }
  expect(presentMessageDeliveryFailure(refusal)).toMatchObject({
    kind: 'condition-changed', state: expect.stringContaining('这条消息没有发出'), action: expect.stringContaining('移至草稿')
  })
  const report = messageDeliveryDiagnosticReport(refusal)
  expect(report).toContain('frozen-original')
  expect(report).toContain('launchInput.state=not-applied')
  expect(report).not.toContain('未知')
  expect(messageDeliveryDiagnosticReport({ ...refusal, inputReceipt: savedInput() })).not.toContain('launchInput.state')
  expect(messageDeliveryDiagnosticReport({ error: null, errorCode: refusal.errorCode })).toContain('未收到 Core 输入回执')
})

it('offers the same summary and inline feedback before technical details in every density', async () => {
  for (const props of [{ embedded: true }, { compact: true }, {}]) {
    const copy = vi.fn<(text: string) => Promise<boolean>>().mockRejectedValueOnce(new Error('OS clipboard unavailable')).mockResolvedValueOnce(true)
    const error = new Error('Failed while opening attachment')
    await render(<MessageDeliveryFailure {...props} context="tool" error={error} copyText={copy} />)
    const button = container.querySelector<HTMLButtonElement>('[aria-label="复制诊断摘要"]')!
    expect(button.closest('details')).toBeNull()
    expect(button.textContent).toContain('复制诊断摘要')
    expect(container.querySelectorAll('[aria-label="复制诊断摘要"]')).toHaveLength(1)
    expect(container.querySelector('details')!.open).toBe(false)
    const full = container.querySelector('[aria-label="复制完整资料"]')!
    expect(full.closest('details')).toBe(container.querySelector('details'))
    expect(full.compareDocumentPosition(container.querySelector('pre[aria-label="诊断摘要"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await click()
    expect(container.querySelector('[data-copy-state="failed"]')?.closest('details')).toBeNull()
    await click()
    expect(container.querySelector('[data-copy-state="copied"]')?.textContent).toContain('诊断摘要已复制')
    expect(copy.mock.calls[0]).toEqual(copy.mock.calls[1])
    expect(container.querySelector('details')!.open).toBe(false)
  }
})

it('does not infer a zero-byte refusal from a changed condition code alone', () => {
  const condition = { code: 'AGENT_PROMPT_CONDITION_CHANGED', message: 'changed' }
  for (const controlFailure of [undefined, { disposition: 'unknown', confirmedInputBytes: 2 }]) {
    const result = presentMessageDeliveryFailure({ error: { ...condition, controlFailure } })
    expect(result.state).not.toContain('未写入')
    expect(result.action).not.toContain('作为新消息发送')
  }
})

it('keeps an exact stopped receipt ahead of a stale error, without confusing a stop with cancellation', () => {
  const inputReceipt = { ...savedInput(), status: 'stopped' as const }
  const error = { code: 'AGENT_PROMPT_CONDITION_CHANGED', controlFailure: { disposition: 'unknown', confirmedInputBytes: 1 } }
  expect(presentMessageDeliveryFailure({ error, inputReceipt })).toMatchObject({ kind: 'stopped' })
  expect(presentMessageDeliveryFailure({ error, inputSubmission: { status: 'stopped', observation: 'closed' } })).toMatchObject({ kind: 'stopped' })
})

it('keeps a clipboard or draft problem distinct from an unknown send result', () => {
  const error = { code: 'STALE_AGENT_SESSION', message: 'stale', controlFailure: { disposition: 'unknown', confirmedInputBytes: 0 } }
  const outcome = presentMessageDeliveryFailure({ error, context: 'tool', operation: 'move-to-draft' })
  expect(outcome.title).toContain('移至草稿')
  expect(outcome.state).toContain('原对话')
  expect(outcome.action).toContain('草稿')
  expect(outcome.action).not.toContain('发送')
  expect(presentMessageDeliveryFailure({ error, context: 'tool', operation: 'copy' }).title).toContain('复制')
})

it('directs read-only history back to the conversation and never offers a replay after native adoption', async () => {
  const inputReceipt = savedInput(), retry = vi.fn()
  await render(<MessageDeliveryFailure embedded error={null} inputReceipt={inputReceipt} copyText={vi.fn()} />)
  const next = container.querySelector('.message-delivery-failure__next')!
  expect(next.textContent).toContain('回到原对话')
  expect(next.textContent).not.toContain('停止等待')
  await render(<MessageDeliveryFailure embedded nativeAdmitted error={null} inputReceipt={inputReceipt} onRetry={retry} copyText={vi.fn()} />)
  expect(container.querySelector('section')?.dataset.kind).toBe('native-admitted')
  expect(container.querySelector('.message-delivery-failure__actions')?.textContent).toBe('复制诊断摘要')
  expect(retry).not.toHaveBeenCalled()
})
