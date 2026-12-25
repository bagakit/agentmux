import { fixtureEpoch as _liveTailFixtureEpoch } from "../../../test/fixture-values.mjs"
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentInputSubmissionReceipt, AgentInputWaitStopReceipt, AgentTimelineItem } from '@agentmux/core'
import { MobileConversationHeaderFixture as MobileConversationSurface } from './conversation-header-fixture'
import { createBrowserPlatform } from '../src/platform/browser'
import { DeviceWorkfaceStore, emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { acceptedPrompt, button, click, deferred, editor, evidence, fixture, mount, mounted, paste, plainEnter } from './conversation-fixture'

const draftKey = JSON.stringify(['draft', 'session-original'])
const body = 'A distinct explicit input for the original terminal'
const restored = { type: 'connection-state', state: 'restored', evidence,
  observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' } } as const
const props = (f: ReturnType<typeof fixture>) => ({ client: f.client, agentSessionId: 'session-original',
  connection: { state: 'connected' as const, message: 'Private original connection' }, platform: createBrowserPlatform({ clipboard: { writeText: vi.fn(async () => {}) } }) })
const attempt = () => getDeviceWorkface().snapshot().record.conversation.attempts.find(([key]) => key === draftKey)![1]
async function receiptFor(input: Parameters<typeof acceptedPrompt>[0]) {
  const receipt = await acceptedPrompt(input)
  if (!receipt) throw new Error('The actual explicit producer must send manual-actor')
  return receipt
}
function waiting(receipt: AgentInputSubmissionReceipt): AgentInputSubmissionReceipt {
  return { ...receipt, admission: null, status: 'waiting', observation: 'rejoin-needed', control: { ref: receipt.ref, state: 'enabled', at: _liveTailFixtureEpoch(0, 0, 1),
    waiting: { phase: 'input-environment', reason: 'original-input-unconfirmed', wake: 'explicit-rejoin', failure: { name: 'AgentMuxError', message: 'Original input observation pending' } } } }
}
async function settled(check: () => void) { await act(async () => { await vi.waitFor(check) }) }
function checkDraftButton(element: HTMLElement) {
  const action = button(element, '核对原消息的发送结果')
  expect(action.textContent).toBe('核对结果')
  expect(action.disabled).toBe(false)
  expect(element.querySelector('button[aria-label="Send options"]')).toBeNull()
  return action
}
async function setDeliveryDisclosure(root: ParentNode, open: boolean) {
  const details = root.querySelector<HTMLDetailsElement>('.mobile-delivery-details')
  expect(details).not.toBeNull()
  await act(async () => {
    details!.open = open
    details!.dispatchEvent(new Event('toggle', { bubbles: true }))
  })
  return details!
}
beforeEach(async () => { localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()) })
afterEach(async () => { for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }; vi.restoreAllMocks() })

it('keeps a Mote input reference unconfirmed for the original manual send and checks only the original input', async () => {
  const f = fixture()
  f.submit.mockImplementation(async input => ({ moteObservationId: 'original-mote-observation', inputKey: {
    kind: 'prompt', agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, submissionId: input.operationId
  } }))
  const v = await mount(<MobileConversationSurface {...props(f)} />)
  await paste(v.element, body); await click(button(v.element, 'Send'))
  await settled(() => expect(v.element.textContent).toContain('发送结果待核实'))
  const original = structuredClone(attempt())
  expect(original.phase).toBe('unknown')
  expect(original.inputRequested).toBe(true)
  expect(original.draft).toBe(body)
  expect(editor(v.element).textContent).toBe(body)
  expect(f.submit).toHaveBeenCalledOnce()

  await setDeliveryDisclosure(v.element, true)
  const inspectCount = f.inspectInput.mock.calls.length
  await click(button(v.element, '核对原输入'))
  await settled(() => expect(attempt().logId).toBeDefined())
  await settled(() => expect(v.element.querySelector('.mobile-delivery-details__state')?.textContent).toContain('核对未果，待确认'))
  expect(f.inspectInput.mock.calls.slice(inspectCount)).toEqual([[{ key: { kind: 'prompt', agentSessionId: 'session-original',
    expectedRun: { runId: 'run-original' }, submissionId: original.operationId } }]])
  expect(f.submit).toHaveBeenCalledOnce()
  expect(f.rejoinInput).not.toHaveBeenCalled()
  expect(attempt()).toMatchObject({ operationId: original.operationId, phase: 'unknown', draft: body })
  expect(editor(v.element).textContent).toBe(body)

  const receipt = await receiptFor(f.submit.mock.calls[0]![0])
  await act(async () => f.emit({ type: 'agent-input', receipt }))
  await settled(() => expect(attempt().phase).toBe('confirmed'))
  expect(f.submit).toHaveBeenCalledOnce()
})

it.each(['session-resume-needed', 'native-session-starting'] as const)('offers recovery only for the original saved input needing a resume (%s)', async reason => {
  const f = fixture(), open = vi.fn(), recover = vi.fn()
  f.client.ensureAgentContinuity = recover
  f.submit.mockImplementation(async input => {
    const receipt = waiting(await receiptFor(input))
    return { ...receipt, observation: 'owned', control: { ...receipt.control, waiting: { phase: 'session', reason, wake: 'session-restored' } } }
  })
  const v = await mount(<MobileConversationSurface {...props(f)} onShowConversationActions={open} />)
  await paste(v.element, body)
  await click(button(v.element, 'Send'))
  await settled(() => expect(button(v.element, '继续确认原投递').textContent).toBe('继续确认'))
  const original = attempt().operationId
  const details = await setDeliveryDisclosure(v.element, true)
  if (reason === 'session-resume-needed') {
    await click(button(details, '查看恢复选项'))
    expect(open).toHaveBeenCalledOnce()
  } else expect(details.textContent).not.toContain('查看恢复选项')
  expect(recover).not.toHaveBeenCalled()
  await paste(v.element, '另一条消息')
  expect(button(v.element, 'Send').disabled).toBe(false)
  expect(attempt().operationId).toBe(original)
  expect(f.submit).toHaveBeenCalledOnce()
})

it('keeps the exact terminal receipt in the empty editor until a new edit or a different visit', async () => {
  const f = fixture(), view = await mount(<MobileConversationSurface {...props(f)} />)
  const hint = () => editor(view.element).getAttribute('data-placeholder')
  await paste(view.element, body); await click(button(view.element, 'Send'))
  await settled(() => expect(attempt().phase).toBe('confirmed'))
  expect(hint()).toBe('上条已写入终端')
  expect(editor(view.element).textContent).toBe('')
  await paste(view.element, '下一条')
  expect(hint()).toBe('发消息')
  await click(button(view.element, 'Send'))
  await settled(() => expect(f.submit).toHaveBeenCalledTimes(2))
  expect(hint()).toBe('上条已写入终端')
  await view.render(<MobileConversationSurface {...props(f)} visible={false} />)
  await view.render(<MobileConversationSurface {...props(f)} />)
  expect(hint()).toBe('发消息')
  expect(f.submit).toHaveBeenCalledTimes(2)
})

it('expires only the current receipt hint when a historical page never shows the sent input', async () => {
  const f = fixture(), view = await mount(<MobileConversationSurface {...props(f)} />)
  const hint = () => editor(view.element).getAttribute('data-placeholder')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await paste(view.element, body); await click(button(view.element, 'Send'))
    expect(hint()).toBe('上条已写入终端')
    await act(async () => vi.advanceTimersByTimeAsync(3500))
    await paste(view.element, '第二条'); await click(button(view.element, 'Send'))
    await act(async () => vi.advanceTimersByTimeAsync(1600))
    expect(hint()).toBe('上条已写入终端')
    await act(async () => vi.advanceTimersByTimeAsync(3500))
    expect(hint()).toBe('发消息')
    expect(attempt().phase).toBe('confirmed')
    expect(f.submit).toHaveBeenCalledTimes(2)
  } finally { vi.useRealTimers() }
})

it('sends a new manual input without catalog or predecessor gates and keeps first-save waiting distinct from terminal confirmation', async () => {
  const f = fixture()
  const catalog = f.client.catalog
  f.client.catalog = () => { throw Error('Catalog observation is unavailable') }
  f.sessions.get('session-original')!.promptCompletionAdmission = { operationId: 'older-opaque', startByte: 0, endByte: 1 }
  let current: AgentInputSubmissionReceipt | undefined
  f.submit.mockImplementation(async input => current = waiting(await receiptFor(input)))
  const v = await mount(<MobileConversationSurface {...props(f)} />)
  expect(v.element.textContent).toContain('异步问题能力观察未确认')
  await paste(v.element, body); await click(button(v.element, 'Send'))
  await settled(() => expect(f.submit).toHaveBeenCalledOnce())
  await settled(() => expect(attempt().phase).toBe('unknown'))
  expect(f.submit.mock.calls[0]![0]).toMatchObject({ prompt: body, authorHuman: true, execution: 'immediate', admissionIntent: { kind: 'manual-actor' }, expectedRun: { runId: 'run-original' } })
  expect(f.submit.mock.calls[0]![0]).not.toHaveProperty('afterSubmissionId')
  expect(attempt().manualInput).toMatchObject({ agentSessionId: 'session-original', expectedRun: { runId: 'run-original' }, runtimeId: 'original-runtime' })
  expect(attempt()).not.toHaveProperty('request')
  expect(editor(v.element).textContent).toBe(body)
  expect(v.element.querySelector('[data-kind="saved-waiting"]')).not.toBeNull()
  expect(v.element.querySelector('[data-kind="terminal-confirmed"]')).toBeNull()
  const terminal = await receiptFor(f.submit.mock.calls[0]![0])
  await act(async () => f.emit({ type: 'agent-input', receipt: terminal }))
  await settled(() => expect(attempt().phase).toBe('confirmed'))
  expect(editor(v.element).textContent).toBe('')
  expect(v.element.querySelector('.message-delivery-failure')).toBeNull()
  expect(v.element.querySelector('.mobile-send-status')).toBeNull()
  await click(v.element.querySelector<HTMLButtonElement>('.mobile-message-tools__trigger')!)
  await setDeliveryDisclosure(document.body, true)
  const terminalFeedback = document.body.querySelector('[data-kind="terminal-confirmed"]')!
  expect(terminalFeedback.textContent).toContain('Agent 是否接收、何时处理仍待确认')
  expect(terminalFeedback.textContent).toContain('可查看原对话或终端，避免重复发送。')
  await click(button(document.body, '关闭通信记录'))
  await act(async () => f.emit({ type: 'agent-input', receipt: current! }))
  expect(attempt().phase).toBe('confirmed')
  expect(v.element.querySelector('.message-delivery-failure')).toBeNull()
  expect(v.element.textContent).toContain('异步问题能力观察未确认')
  const disclosure = button(v.element, '重新核对问题能力').closest('details')!
  expect(disclosure.open).toBe(false)
  expect(disclosure.querySelector('summary')?.textContent).toContain('异步答题待核对')
  await act(async () => disclosure.querySelector('summary')!.click())
  expect(disclosure.open).toBe(true)
  expect(button(v.element, '复制问题能力诊断').closest('details')).toBe(disclosure)
  f.client.catalog = catalog
  await click(button(v.element, '重新核对问题能力'))
  expect(v.element.textContent).not.toContain('异步问题能力观察未确认')
  expect(f.submit).toHaveBeenCalledOnce()
})

it('does not turn a late first-save ACK or captured timeline into terminal adoption and retains a neighboring draft', async () => {
  const f = fixture(), reply = deferred<AgentInputSubmissionReceipt>()
  f.submit.mockImplementation(() => reply.promise)
  const v = await mount(<MobileConversationSurface {...props(f)} />)
  await paste(v.element, body); await click(button(v.element, 'Send'))
  await settled(() => expect(f.submit).toHaveBeenCalledOnce())
  const terminal = await receiptFor(f.submit.mock.calls[0]![0]), saved = waiting(terminal)
  await act(async () => f.emit({ type: 'agent-input', receipt: saved }))
  await paste(v.element, ' Neighbor draft')
  const neighbor = editor(v.element).textContent
  const item: AgentTimelineItem = { id: `prompt:${terminal.key.kind === 'prompt' ? terminal.key.submissionId : ''}`,
    agentSessionId: 'session-original', kind: 'user_message', content: body, status: 'complete', title: 'Captured input', source: 'agentmux', createdAt: _liveTailFixtureEpoch(0, 0, 1), updatedAt: _liveTailFixtureEpoch(0, 0, 1) }
  f.setTimeline({ agentSessionId: item.agentSessionId, revision: 2, items: [item] })
  await act(async () => f.emit({ type: 'agent-timeline', agentSessionId: item.agentSessionId, revision: 2, evidence, sourceHostId: 'host-original',
    mutation: { type: 'append', agentSessionId: item.agentSessionId, item },
    stream: { epoch: 'original-mobile-stream', sequence: 1, revision: 2, origin: 'beginning', gaps: [] },
    position: { id: item.id, firstSequence: 1, sequence: 1, revision: 'captured-input' } }))
  expect(attempt().phase).toBe('unknown')
  await act(async () => f.emit({ type: 'agent-input', receipt: terminal }))
  await act(async () => reply.resolve(saved))
  await settled(() => expect(attempt().phase).toBe('confirmed'))
  expect(editor(v.element).textContent).toBe(neighbor)
  expect(attempt().draft).toBe(body)
})

it.each(['Enter', 'Send'] as const)('guards the restored %s draft across a second reload and releases a new edit', async action => {
  const f = fixture(), view = await mount(<MobileConversationSurface {...props(f)} />)
  f.submit.mockRejectedValueOnce(Object.assign(new Error('Lost return path'), { code: 'CONTROL_UNAVAILABLE' }))
  await paste(view.element, body)
  if (action === 'Enter') await plainEnter(view.element)
  else await click(button(view.element, 'Send'))
  await settled(() => expect(attempt()).toMatchObject({ phase: 'unknown', inputRequested: true }))
  const input = f.submit.mock.calls[0]![0]
  await view.render(null)
  if (action === 'Enter') {
    expect(input.execution).toBe('default')
    const at = _liveTailFixtureEpoch(0, 0, 1)
    f.setTimeline({ agentSessionId: input.agentSessionId, revision: 2, items: [{
      id: `prompt:${input.operationId}`, agentSessionId: input.agentSessionId, kind: 'user_message', content: body,
      status: 'complete', title: 'Original input', source: 'agentmux', createdAt: at, updatedAt: at
    }] })
  } else {
    f.client.runtimeOwnerIdentity = () => null
    f.inspectInput.mockResolvedValue(await receiptFor(input))
  }
  await view.render(<MobileConversationSurface {...props(f)} />)
  await settled(() => expect(attempt()).toMatchObject({ operationId: input.operationId, phase: 'confirmed' }))
  await view.render(null)
  await view.render(<MobileConversationSurface {...props(f)} />)
  expect(editor(view.element).textContent).toBe(body)
  await plainEnter(view.element)
  expect(button(view.element, '按普通方式另发').disabled).toBe(false)
  await click(button(view.element, '已发过，查看发送选项'))
  expect(button(view.element, '作为新消息发送').disabled).toBe(false)
  expect(f.submit).toHaveBeenCalledOnce()

  await view.render(<MobileConversationSurface {...props(f)} agentSessionId="other" />)
  expect(view.element.textContent).not.toContain('作为新消息发送')
  await view.render(<MobileConversationSurface {...props(f)} />)
  expect(view.element.textContent).not.toContain('作为新消息发送')
  await click(button(view.element, '已发过，查看发送选项'))
  await paste(view.element, ' new edit')
  expect(view.element.textContent).not.toContain('作为新消息发送')
  await act(async () => {
    const node = editor(view.element), range = document.createRange()
    node.focus()
    range.selectNodeContents(node)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
  })
  await paste(view.element, body)
  expect(editor(view.element).textContent).toBe(body)
  await click(button(view.element, 'Send'))
  await settled(() => expect(f.submit).toHaveBeenCalledTimes(2))
  expect(f.submit.mock.calls[1]![0].operationId).not.toBe(input.operationId)
})

it('cold-reads the original manual key without replay and explicitly rejoins its exact generation', async () => {
  const f = fixture()
  let saved: AgentInputSubmissionReceipt | undefined
  f.submit.mockImplementation(async input => saved = waiting(await receiptFor(input)))
  const v = await mount(<MobileConversationSurface {...props(f)} />)
  await paste(v.element, body); await click(button(v.element, 'Send'))
  await settled(() => expect(attempt().phase).toBe('unknown'))
  const original = structuredClone(attempt())
  const first = mounted.pop()!; await act(async () => first.root.unmount()); first.element.remove()
  expect(new DeviceWorkfaceStore(() => localStorage).snapshot().record.conversation.attempts[0]![1]).toEqual(original)
  f.inspectInput.mockResolvedValue(saved!)
  f.rejoinInput.mockImplementation(async ({ ref }) => ({ ...saved!, ref: { ...ref, waitGeneration: 2 }, control: { ...saved!.control, ref: { ...ref, waitGeneration: 2 } } }))
  const cold = await mount(<MobileConversationSurface {...props(f)} />)
  await settled(() => expect(f.inspectInput).toHaveBeenCalledWith({ key: saved!.key }))
  expect(f.submit).toHaveBeenCalledOnce()
  await setDeliveryDisclosure(cold.element, true)
  await click(button(cold.element, '继续确认'))
  await settled(() => expect(f.rejoinInput).toHaveBeenCalledExactlyOnceWith({ ref: saved!.ref, scope: 'wake-only' }))
  expect(f.submit).toHaveBeenCalledOnce()
  expect(attempt().operationId).toBe(original.operationId)
  expect(attempt().draft).toBe(body)
})

it.each(['stopped', 'new-generation', 'missing'] as const)('never retargets a retry after a %s refresh', async change => {
  const f = fixture()
  let saved: AgentInputSubmissionReceipt
  f.submit.mockImplementation(async input => saved = waiting(await receiptFor(input)))
  const v = await mount(<MobileConversationSurface {...props(f)} />)
  await paste(v.element, body); await click(button(v.element, 'Send'))
  await settled(() => expect(attempt().phase).toBe('unknown'))
  const ref = { ...saved!.ref, waitGeneration: saved!.ref.waitGeneration + 1 }
  f.inspectInput.mockResolvedValue(change === 'missing' ? null : change === 'new-generation'
    ? { ...saved!, ref, control: { ...saved!.control, ref } }
    : { ...saved!, status: 'stopped', observation: 'closed', control: { state: 'stopped-before-dispatch', ref: saved!.ref, at: 2 } })
  await setDeliveryDisclosure(v.element, true)
  await click(button(v.element, '继续确认'))
  await settled(() => expect(f.inspectInput).toHaveBeenCalledWith({ key: saved!.key }))
  expect(f.submit).toHaveBeenCalledOnce()
  expect(f.rejoinInput).not.toHaveBeenCalled()
  expect(attempt().draft).toBe(body)
  if (change === 'stopped') expect(v.element.querySelector('[data-kind="stopped"]')).not.toBeNull()
  if (change === 'new-generation') {
    await click(button(v.element, '继续确认'))
    await settled(() => expect(f.rejoinInput).toHaveBeenCalledExactlyOnceWith({ ref, scope: 'wake-only' }))
  }
})

it('rejoins a verified handoff under its original key after the Session changes Runs', async () => {
  const f = fixture()
  let handoff: AgentInputSubmissionReceipt
  f.submit.mockImplementation(async input => {
    const receipt = await receiptFor(input)
    handoff = { ...receipt, status: 'unknown', admission: null, observation: 'closed', continuation: 'continue-handoff' }
    return handoff
  })
  const v = await mount(<MobileConversationSurface {...props(f)} />)
  await paste(v.element, body); await click(button(v.element, 'Send'))
  await settled(() => expect(attempt().phase).toBe('unknown'))
  expect(v.element.textContent).toContain('可继续原投递')
  const previous = f.sessions.get('session-original')!
  f.sessions.set(previous.agentSessionId, { ...previous, run: { runId: 'resumed-run' } })
  f.inspectInput.mockResolvedValue(handoff!)
  f.rejoinInput.mockResolvedValue(handoff!)
  await setDeliveryDisclosure(v.element, true)
  await click(button(v.element, '继续原投递'))
  await settled(() => expect(f.rejoinInput).toHaveBeenCalledExactlyOnceWith({ ref: handoff!.ref, scope: 'wake-only' }))
  expect(f.submit).toHaveBeenCalledOnce()
  expect(attempt().draft).toBe(body)
})

it('does not offer a second send when a confirmed input cannot be inspected after reopening', async () => {
  const f = fixture(), view = await mount(<MobileConversationSurface {...props(f)} />)
  await paste(view.element, body)
  await click(button(view.element, 'Send'))
  await settled(() => expect(attempt().phase).toBe('confirmed'))
  const first = mounted.pop()!
  await act(async () => first.root.unmount())
  first.element.remove()
  f.inspectInput.mockRejectedValue(Object.assign(new Error('Read unavailable'), { code: 'CONTROL_UNAVAILABLE' }))
  const cold = await mount(<MobileConversationSurface {...props(f)} />)
  await settled(() => expect(attempt().logId).toBeDefined())
  const status = cold.element.querySelector('.mobile-send-status')!
  expect(status.textContent).toContain('已送达')
  expect(status.textContent).not.toMatch(/重试发送|尚未发送|草稿已保留/)
  expect(attempt().phase).toBe('confirmed')
  expect(f.submit).toHaveBeenCalledOnce()
})

it('keeps a late confirmation that arrives while retry is reading the original session', async () => {
  const f = fixture(), resume = deferred<void>()
  f.submit.mockRejectedValueOnce(Object.assign(new Error('Opening failed'), {
    code: 'AGENT_PROMPT_PREPARATION_FAILED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }
  }))
  f.inspectInput.mockResolvedValue(null)
  const view = await mount(<MobileConversationSurface {...props(f)} />)
  await paste(view.element, body)
  await click(button(view.element, 'Send'))
  await settled(() => expect(attempt().logId).toBeDefined())
  const receipt = await receiptFor(f.submit.mock.calls[0]![0])
  const read = vi.mocked(f.client.readAgentSession).mockClear().mockImplementationOnce(async id => {
    await resume.promise
    return f.sessions.get(id)!
  })
  await click(button(view.element, '重试发送'))
  await settled(() => expect(read).toHaveBeenCalled())
  await act(async () => f.emit({ type: 'agent-input', receipt }))
  await settled(() => expect(attempt().phase).toBe('confirmed'))
  await act(async () => resume.resolve())
  expect(attempt().phase).toBe('confirmed')
  expect(f.submit).toHaveBeenCalledOnce()
})

it.each(['remount', 'new draft', 'new draft and lost ACK'] as const)('protects a manual retry awaiting its ACK across %s', async mode => {
  const f = fixture(), pending = deferred<AgentInputSubmissionReceipt>()
  f.submit.mockRejectedValueOnce(Object.assign(new Error('Could not open relay'), {
    code: 'AGENT_PROMPT_PREPARATION_FAILED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }
  })).mockImplementationOnce(() => pending.promise)
  f.inspectInput.mockResolvedValue(null)
  const view = await mount(<MobileConversationSurface {...props(f)} />)
  await paste(view.element, body)
  await click(button(view.element, 'Send'))
  await settled(() => expect(attempt().logId).toBeDefined())
  const operationId = attempt().operationId
  await click(button(view.element, '重试发送'))
  await settled(() => expect(f.submit).toHaveBeenCalledTimes(2))
  expect(f.submit.mock.calls[1]![0].operationId).toBe(operationId)
  const saved = new DeviceWorkfaceStore(() => localStorage).snapshot().record.conversation.attempts[0]![1]
  expect(saved).toMatchObject({ operationId, phase: 'unknown', inputRequested: true, draft: body })
  const receipt = await receiptFor(f.submit.mock.calls[1]![0])
  if (mode === 'remount') {
    const first = mounted.pop()!
    await act(async () => first.root.unmount())
    first.element.remove()
    // A cold editor has no prior pause to deduplicate. Checking the receipt
    // must stay read-only even when this owner could accept an automation pause.
    f.client.runtimeOwnerIdentity = () => ({ runtimeId: 'original-runtime', ownerInstanceId: 'original-owner',
      protocolVersion: 2, processId: 1, ctxmux: null, availability: 'connected' })
    const forward = vi.fn().mockImplementation(async (method, params) => method === 'message.delivery.report'
      ? { logId: params.record.logId, availability: 'found', record: params.record, persistence: 'confirmed', issue: null }
      : { receipt: { status: 'confirmed' } })
    f.client.forwardRpc = forward
    const cold = await mount(<MobileConversationSurface {...props(f)} />)
    const reads = f.inspectInput.mock.calls.length
    await click(checkDraftButton(cold.element))
    await settled(() => expect(f.inspectInput.mock.calls.slice(reads)).toEqual([[{ key: receipt.key }]]))
    expect(forward.mock.calls.map(([method]) => method)).not.toContain('agent.automation.pause')
    expect(f.rejoinInput).not.toHaveBeenCalled()
    expect(f.submit).toHaveBeenCalledTimes(2)
    await act(async () => pending.resolve(receipt))
    expect(attempt().phase).toBe('unknown')
    await act(async () => f.emit({ type: 'agent-input', receipt }))
    await settled(() => expect(attempt().phase).toBe('confirmed'))
  } else {
    await paste(view.element, '下一条独立消息')
    await click(button(view.element, 'Send'))
    await settled(() => expect(f.submit).toHaveBeenCalledTimes(3))
    const retained = () => getDeviceWorkface().snapshot().record.conversation.attempts.find(([, item]) => item.operationId === operationId)?.[1]
    expect(retained()?.phase).toBe('unknown')
    if (mode === 'new draft and lost ACK') {
      const oldLog = retained()?.logId
      await act(async () => pending.reject(Object.assign(new Error('Reply lost'), { code: 'CONTROL_UNAVAILABLE' })))
      await settled(() => expect(retained()?.logId).not.toBe(oldLog))
      expect(retained()?.phase).toBe('unknown')
      const reads = f.inspectInput.mock.calls.length
      await paste(view.element, body)
      await click(checkDraftButton(view.element))
      await settled(() => expect(f.inspectInput.mock.calls.length).toBeGreaterThan(reads))
      expect(f.inspectInput).toHaveBeenLastCalledWith({ key: receipt.key })
      expect(f.submit).toHaveBeenCalledTimes(3)
      await act(async () => f.emit({ type: 'agent-input', receipt }))
    } else await act(async () => pending.resolve(receipt))
    await settled(() => expect(retained()?.phase).toBe('confirmed'))
    expect(attempt().operationId).not.toBe(operationId)
  }
})

it('keeps an unwritten manual input retryable across a failed receipt check, but never replays a lost ACK', async () => {
  const f = fixture()
  const unavailable = () => Object.assign(new Error('Relay disconnected'), { code: 'CONTROL_UNAVAILABLE' })
  f.submit.mockRejectedValueOnce(Object.assign(new Error('Handshake failed before dispatch'), {
    code: 'AGENT_PROMPT_PREPARATION_FAILED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }
  })).mockRejectedValueOnce(unavailable())
  const view = await mount(<MobileConversationSurface {...props(f)} />)
  await paste(view.element, body)
  await click(button(view.element, 'Send'))
  await settled(() => expect(attempt().logId).toBeDefined())
  const first = structuredClone(attempt())
  expect(first.phase).toBe('rejected')
  expect(view.element.querySelector('.mobile-send-status__summary')?.textContent).toContain('发送准备失败 · 草稿已保留')
  f.inspectInput.mockRejectedValueOnce(unavailable()).mockResolvedValue(null)
  await click(button(view.element, '重试发送'))
  await settled(() => expect(attempt().logId).not.toBe(first.logId))
  expect(f.submit).toHaveBeenCalledOnce()
  expect(attempt().phase).toBe('rejected')
  expect(editor(view.element).textContent).toBe(body)
  await click(button(view.element, 'Send'))
  await settled(() => expect(attempt().phase).toBe('unknown'))
  expect(f.submit).toHaveBeenCalledTimes(2)
  expect(f.submit.mock.calls[1]![0]).toMatchObject({
    agentSessionId: 'session-original', expectedRun: { runId: 'run-original' }, prompt: body, operationId: first.operationId
  })
  await act(async () => f.emit(restored))
  const checks = f.inspectInput.mock.calls.length
  await click(checkDraftButton(view.element))
  await settled(() => expect(f.inspectInput.mock.calls.length).toBeGreaterThan(checks))
  expect(f.inspectInput).toHaveBeenLastCalledWith({ key: { kind: 'prompt', agentSessionId: 'session-original',
    expectedRun: { runId: 'run-original' }, submissionId: first.operationId } })
  expect(f.submit).toHaveBeenCalledTimes(2)
  expect(f.rejoinInput).not.toHaveBeenCalled()
  expect(attempt()).toMatchObject({ phase: 'unknown', operationId: first.operationId, draft: body })
  await paste(view.element, '（已修改）')
  expect(button(view.element, 'Send').disabled).toBe(false)
})

it('retries the original unsaved manual operation after the same Session replaces its Run', async () => {
  const f = fixture()
  f.submit.mockRejectedValueOnce(Object.assign(new Error('Original input preparation refused before writing'), {
    code: 'AGENT_PROMPT_PREPARATION_FAILED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }
  }))
  f.submit.mockImplementation(receiptFor)
  const previous = f.sessions.get('session-original')!
  const first = await mount(<MobileConversationSurface {...props(f)} />)
  await paste(first.element, body); await click(button(first.element, 'Send'))
  await settled(() => expect(attempt().logId).toBeDefined())
  const original = structuredClone(attempt())
  const unmount = mounted.pop()!; await act(async () => unmount.root.unmount()); unmount.element.remove()
  f.sessions.set(previous.agentSessionId, { ...previous, run: { runId: 'resumed-run' } })
  const reopened = await mount(<MobileConversationSurface {...props(f)} />)
  await settled(() => expect(button(reopened.element, '重试发送')).toBeDefined())
  await click(button(reopened.element, '重试发送'))
  await settled(() => expect(attempt().phase).toBe('confirmed'))
  expect(f.inspectInput).toHaveBeenLastCalledWith({
    key: { kind: 'prompt', agentSessionId: previous.agentSessionId, expectedRun: previous.run, submissionId: original.operationId }
  })
  expect(f.submit).toHaveBeenCalledTimes(2)
  expect(f.submit.mock.calls[1]![0]).toMatchObject({
    agentSessionId: previous.agentSessionId, expectedRun: previous.run, operationId: original.operationId, prompt: body
  })
  expect(f.rejoinInput).not.toHaveBeenCalled()
})

it('preserves a lost stop ACK identity across cold read and honors its confirmed stop even if follow-up inspect fails', async () => {
  const f = fixture()
  let saved: AgentInputSubmissionReceipt | undefined
  f.submit.mockImplementation(async input => saved = waiting(await receiptFor(input)))
  f.stopInput.mockRejectedValueOnce(Object.assign(new Error('Stop ACK lost'), { controlFailure: { disposition: 'unknown', confirmedInputBytes: 0 } }))
  const v = await mount(<MobileConversationSurface {...props(f)} />)
  await paste(v.element, body); await click(button(v.element, 'Send'))
  await settled(() => expect(attempt().phase).toBe('unknown'))
  await setDeliveryDisclosure(v.element, true)
  await click(button(v.element, '停止等待'))
  await settled(() => expect(attempt().logId).toBeDefined())
  const originalStop = structuredClone(attempt().manualInput!.stopIntent!)
  expect(f.stopInput).toHaveBeenCalledExactlyOnceWith(originalStop)
  const first = mounted.pop()!; await act(async () => first.root.unmount()); first.element.remove()
  f.inspectInput.mockResolvedValue(saved!)
  const cold = await mount(<MobileConversationSurface {...props(f)} />)
  await settled(() => expect(f.inspectInput).toHaveBeenCalled())
  f.stopInput.mockImplementation(async input => ({ ...input, outcome: 'stopped-before-dispatch', at: _liveTailFixtureEpoch(0, 0, 2) }))
  f.inspectInput.mockRejectedValueOnce(Object.assign(new Error('Observation unavailable after stop ACK'), { controlFailure: { disposition: 'unknown', confirmedInputBytes: 0 } }))
  await setDeliveryDisclosure(cold.element, true)
  await click(button(cold.element, '重试停止等待'))
  await settled(() => expect(attempt().manualInput!.stopReceipt?.outcome).toBe('stopped-before-dispatch'))
  expect(f.stopInput.mock.calls).toEqual([[originalStop], [originalStop]])
  expect(cold.element.querySelector('[data-kind="stopped"]')).not.toBeNull()
  expect(f.submit).toHaveBeenCalledOnce()
  expect(attempt().draft).toBe(body)
})

async function openWaitingMessage() {
  const source = fixture()
  let saved: AgentInputSubmissionReceipt
  source.submit.mockImplementation(async input => saved = waiting(await receiptFor(input)))
  const view = await mount(<MobileConversationSurface {...props(source)} />)
  await paste(view.element, body)
  await click(button(view.element, 'Send'))
  await settled(() => expect(attempt().phase).toBe('unknown'))
  const panel = await setDeliveryDisclosure(view.element, true)
  return { source, view, panel, saved: saved! }
}

function stopped(receipt: AgentInputSubmissionReceipt): AgentInputSubmissionReceipt {
  return { ...receipt, status: 'stopped', observation: 'closed',
    control: { state: 'stopped-before-dispatch', ref: receipt.ref, at: _liveTailFixtureEpoch(0, 0, 2) } }
}

function nextWait(receipt: AgentInputSubmissionReceipt) {
  const ref = { ...receipt.ref, waitGeneration: receipt.ref.waitGeneration + 1 }
  return { ...receipt, ref, control: { ...receipt.control, ref } }
}

it('resumes the exact stopped wait on the first explicit tap after the stop acknowledgement outlives its follow-up read', async () => {
  const { source, view, panel, saved } = await openWaitingMessage()
  source.stopInput.mockImplementation(async input => ({ ...input, outcome: 'stopped-before-dispatch', at: _liveTailFixtureEpoch(0, 0, 2) }))
  source.inspectInput.mockRejectedValueOnce(new Error('Disconnected after the stop receipt'))
  await click(button(panel, '停止等待'))
  await settled(() => expect(attempt().logId).toBeDefined())
  expect(panel.textContent).toContain('已停止等待')
  expect(attempt().manualInput?.stopReceipt?.ref).toEqual(saved.ref)
  expect(source.rejoinInput).not.toHaveBeenCalled()

  source.inspectInput.mockResolvedValue(stopped(saved))
  source.rejoinInput.mockResolvedValue(nextWait(saved))
  const reads = source.inspectInput.mock.calls.length
  await click(button(panel, '恢复原投递'))
  expect(source.inspectInput.mock.calls.slice(reads)).toEqual([[{ key: saved.key }]])
  expect(source.rejoinInput).toHaveBeenCalledExactlyOnceWith({ ref: saved.ref })
  expect(panel.dataset.kind).toBe('saved-waiting')
  expect(editor(view.element).textContent).toBe(body)
  expect(source.submit).toHaveBeenCalledOnce()
  expect(source.stopInput).toHaveBeenCalledOnce()
})

it.each(['Enter', 'Send'])('keeps the stopped wait closed when %s submits the same draft after a missing stop read', async action => {
  const { source, view, panel, saved } = await openWaitingMessage()
  source.stopInput.mockImplementation(async input => ({ ...input, outcome: 'stopped-before-dispatch', at: _liveTailFixtureEpoch(0, 0, 2) }))
  source.inspectInput.mockResolvedValueOnce(null).mockResolvedValue(stopped(saved))
  source.rejoinInput.mockResolvedValue(nextWait(saved))
  await click(button(panel, '停止等待'))
  expect(panel.dataset.kind).toBe('stopped')
  if (action === 'Enter') await plainEnter(view.element)
  else await click(button(view.element, 'Send'))
  expect(source.rejoinInput).not.toHaveBeenCalled()
  expect(source.submit).toHaveBeenCalledOnce()
  expect(editor(view.element).textContent).toBe(body)
  await click(button(panel, '恢复原投递'))
  expect(source.rejoinInput).toHaveBeenCalledExactlyOnceWith({ ref: saved.ref })
})

it.each(['停止等待', '继续确认'])('does not retarget the rendered %s action when a successor arrives before React commits it', async action => {
  const { source, view, panel, saved } = await openWaitingMessage()
  const successor = nextWait(saved), { ref } = successor
  const previous = button(panel, action)
  source.inspectInput.mockResolvedValue(successor)
  source.rejoinInput.mockResolvedValue(successor)
  source.stopInput.mockImplementation(async input => ({ ...input, outcome: 'stopped-before-dispatch', at: _liveTailFixtureEpoch(0, 0, 3) }))
  await act(async () => {
    source.emit({ type: 'agent-input', receipt: successor })
    previous.click()
  })
  expect(source.stopInput).not.toHaveBeenCalled()
  expect(source.rejoinInput).not.toHaveBeenCalled()
  await click(button(panel, action))
  if (action === '停止等待') expect(source.stopInput).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ref }))
  else expect(source.rejoinInput).toHaveBeenCalledExactlyOnceWith({ ref, scope: 'wake-only' })
  expect(source.submit).toHaveBeenCalledOnce()
  expect(editor(view.element).textContent).toBe(body)
})

it.each(['停止等待', '继续确认', '恢复原投递'])('ignores a held %s gesture across a committed generation change and accepts a fresh tap', async action => {
  const { source, view, panel, saved } = await openWaitingMessage()
  const resume = action === '恢复原投递', next = nextWait(saved)
  if (resume) await act(async () => source.emit({ type: 'agent-input', receipt: stopped(saved) }))
  const successor = resume ? stopped(next) : next
  source.inspectInput.mockResolvedValue(successor)
  source.rejoinInput.mockResolvedValue(resume ? nextWait(next) : next)
  source.stopInput.mockImplementation(async input => ({ ...input, outcome: 'stopped-before-dispatch', at: _liveTailFixtureEpoch(0, 0, 3) }))
  const pointer = (target: Element, type: string) => act(async () => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'touch', pointerId: 1, isPrimary: true, detail: 1 }))
  })
  const previous = button(panel, action)
  await pointer(previous, 'pointerdown')
  await act(async () => source.emit({ type: 'agent-input', receipt: successor }))
  await pointer(previous, 'pointerup')
  await pointer(previous, 'click')
  expect(source.stopInput).not.toHaveBeenCalled()
  expect(source.rejoinInput).not.toHaveBeenCalled()
  const current = button(view.element, action)
  for (const event of ['pointerdown', 'pointerup', 'click']) await pointer(current, event)
  if (action === '停止等待') expect(source.stopInput).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ref: next.ref }))
  else expect(source.rejoinInput).toHaveBeenCalledExactlyOnceWith(resume ? { ref: next.ref } : { ref: next.ref, scope: 'wake-only' })
  expect(source.submit).toHaveBeenCalledOnce()
})

it('binds a late stop ACK to the retained original after a different message takes the draft slot', async () => {
  const { source, view, panel, saved } = await openWaitingMessage()
  const operationId = attempt().operationId, reply = deferred<AgentInputWaitStopReceipt>()
  source.stopInput.mockReturnValueOnce(reply.promise)
  await click(button(panel, '停止等待'))
  expect(source.stopInput).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ref: saved.ref }))
  const stop = source.stopInput.mock.calls[0]![0]
  await paste(view.element, ' New message')
  const later = editor(view.element).textContent
  await click(button(view.element, 'Send'))
  expect(source.submit).toHaveBeenCalledTimes(2)
  expect(attempt().operationId).not.toBe(operationId)
  const retained = () => getDeviceWorkface().snapshot().record.conversation.attempts.find(([, item]) => item.operationId === operationId)?.[1]
  expect(retained()?.manualInput?.stopIntent).toEqual(stop)
  const ack = { ...stop, outcome: 'stopped-before-dispatch' as const, at: _liveTailFixtureEpoch(0, 0, 2) }
  await act(async () => reply.resolve(ack))
  expect(retained()?.manualInput?.stopReceipt).toEqual(ack)
  expect(view.element.querySelector('[data-retained="true"] .mobile-delivery-details')?.getAttribute('data-kind')).toBe('stopped')
  expect(attempt().manualInput?.stopReceipt).toBeUndefined()
  expect(editor(view.element).textContent).toBe(later)
  expect(source.rejoinInput).not.toHaveBeenCalled()
})

it('keeps an old exact request on its original condition rather than upgrading its retry to manual', async () => {
  const request = { condition: { expectedRun: { runId: 'run-original' }, afterSubmissionId: 'original-predecessor' }, execution: 'immediate' as const,
    explicit: true, runtimeId: 'original-runtime' }
  await getDeviceWorkface().updateConversation({ version: 1, drafts: [[draftKey, body]], responses: [], attempts: [[draftKey, {
    operationId: 'original-exact', runId: 'run-original', draft: body, phase: 'unknown', request, inputRequested: true,
    originalRuntimeId: 'original-runtime', originalHostId: 'host-original', explicit: true }]] })
  const f = fixture(), v = await mount(<MobileConversationSurface {...props(f)} />)
  await click(button(v.element, '重试发送'))
  await settled(() => expect(attempt().phase).toBe('confirmed'))
  expect(f.submit).toHaveBeenCalledExactlyOnceWith({ agentSessionId: 'session-original', operationId: 'original-exact', prompt: body, authorHuman: true,
    ...request.condition, execution: 'immediate', allowUncertainTurn: true })
  expect(f.inspectInput).not.toHaveBeenCalled(); expect(f.rejoinInput).not.toHaveBeenCalled()
  expect(attempt()).not.toHaveProperty('manualInput')
})


it('uses the typed whole-operation nonapplication receipt for an explicit new intent while preserving the refused identity', async () => {
  const f = fixture()
  f.submit.mockImplementationOnce(async input => {
    const receipt = await receiptFor(input), claim = receipt.admission!.admission!
    if(claim.transport!=='pty')throw Error('Private original terminal claim required')
    claim.acknowledged = false; claim.notApplied = true
    return { ...receipt, status: 'not-applied' }
  })
  const view = await mount(<MobileConversationSurface {...props(f)} />)
  await paste(view.element, body); await click(button(view.element, 'Send'))
  await settled(() => expect(attempt().phase).toBe('rejected'))
  const original = structuredClone(attempt())
  await setDeliveryDisclosure(view.element, true)
  await click(button(view.element, '重新发送'))
  await settled(() => expect(attempt().phase).toBe('confirmed'))
  expect(f.submit).toHaveBeenCalledTimes(2)
  expect(f.submit.mock.calls[1]![0].operationId).not.toBe(original.operationId)
  expect(f.submit.mock.calls[1]![0].prompt).toBe(body)
  expect(getDeviceWorkface().snapshot().record.conversation.attempts.find(([key]) => key === JSON.stringify(['refused-prompt', 'session-original', original.operationId]))![1])
    .toMatchObject({ operationId: original.operationId, draft: body, phase: 'rejected' })
})

it('retains one PTY claim as phase evidence arrives and rejects a contradictory byte range without granting a new send', async () => {
  const f = fixture()
  let terminal: AgentInputSubmissionReceipt | undefined
  f.submit.mockImplementation(async input => {
    terminal = await receiptFor(input)
    terminal.admission!.admission!.intent!.plan = { kind: 'render-then-submit', payload: body, renderedText: body, submit: '\r' }
    return { ...terminal, status: 'unknown' }
  })
  const view = await mount(<MobileConversationSurface {...props(f)} />)
  await paste(view.element, body); await click(button(view.element, 'Send'))
  await settled(() => expect(attempt().phase).toBe('unknown'))
  const updated = structuredClone(terminal!)
  updated.admission!.terminalPromptSubmission = { run: updated.key.expectedRun, submissionId: attempt().operationId,
    promptDigest: 'original-payload-digest', outputCursorBytes: 0,
    payload: { operationId: 'original-payload', inputByteRange: { startByte: 0, endByte: 12 }, acknowledged: true },
    submit: { operationId: 'original-submit', inputByteRange: { startByte: 12, endByte: 13 }, acknowledged: true } }
  await act(async () => f.emit({ type: 'agent-input', receipt: updated }))
  expect(attempt().phase).toBe('confirmed')
  const conflict = structuredClone(updated)
  conflict.admission!.terminalPromptSubmission!.submit.inputByteRange.endByte++
  await act(async () => f.emit({ type: 'agent-input', receipt: conflict }))
  await settled(() => expect(attempt().logId).toBeDefined())
  expect(attempt().phase).toBe('confirmed')
  expect(view.element.querySelector('[data-kind="terminal-confirmed"]')).not.toBeNull()
  expect(f.submit).toHaveBeenCalledOnce()
})


it('inspects and stops the captured original input after the current Run changes without rerouting its key', async () => {
 const f=fixture();let receipt:AgentInputSubmissionReceipt|undefined
 f.submit.mockImplementation(async input=>receipt=waiting(await receiptFor(input)))
 const view=await mount(<MobileConversationSurface {...props(f)} />)
 await paste(view.element,body);await click(button(view.element,'Send'))
 await settled(()=>expect(attempt().phase).toBe('unknown'))
 const original=structuredClone(attempt()),current=f.sessions.get('session-original')!
 f.sessions.set('session-original',{...current,run:{runId:'replacement-run'}})
 f.inspectInput.mockResolvedValue(receipt!)
 f.stopInput.mockImplementation(async input=>({...input,outcome:'stopped-before-dispatch',at:_liveTailFixtureEpoch(0, 0, 2)}))
 await setDeliveryDisclosure(view.element, true)
 await click(button(view.element,'停止等待'))
 await settled(()=>expect(attempt().manualInput!.stopReceipt).toBeDefined())
 expect(f.stopInput).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ref:receipt!.ref}))
 expect(f.inspectInput).toHaveBeenCalledWith({key:receipt!.key})
 expect(attempt().manualInput!.expectedRun).toEqual(original.manualInput!.expectedRun)
 expect(f.submit).toHaveBeenCalledOnce()
})


it('keeps exact input observation and stop available when current Runtime metadata is absent', async () => {
 const f=fixture();let receipt:AgentInputSubmissionReceipt|undefined
 f.submit.mockImplementation(async input=>receipt=waiting(await receiptFor(input)))
 const view=await mount(<MobileConversationSurface {...props(f)} />)
 await paste(view.element,body);await click(button(view.element,'Send'))
 await settled(()=>expect(attempt().phase).toBe('unknown'))
 f.client.runtimeOwnerIdentity=()=>null
 f.inspectInput.mockResolvedValue(receipt!)
 await act(async()=>f.emit(restored))
 expect(f.inspectInput).toHaveBeenCalledWith({key:receipt!.key})
 f.stopInput.mockImplementation(async input=>({...input,outcome:'stopped-before-dispatch',at:_liveTailFixtureEpoch(0, 0, 2)}))
 await setDeliveryDisclosure(view.element, true)
 await click(button(view.element,'停止等待'))
 await settled(()=>expect(attempt().manualInput!.stopReceipt).toBeDefined())
 expect(f.stopInput).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ref:receipt!.ref}))
 expect(f.submit).toHaveBeenCalledOnce()
})


it('rejects a foreign first input receipt and settles only an observation of the frozen original key', async () => {
  const f = fixture()
  let original: AgentInputSubmissionReceipt | undefined
  f.submit.mockImplementation(async input => {
    original = await receiptFor(input)
    if (original.key.kind !== 'prompt') throw new Error('Expected the original prompt key')
    return { ...original, key: { ...original.key, submissionId: 'foreign-input' } }
  })
  const view = await mount(<MobileConversationSurface {...props(f)} />)
  await paste(view.element, body); await click(button(view.element, 'Send'))
  await settled(() => expect(attempt().phase).toBe('unknown'))
  expect(attempt().inputReceipt).toBeUndefined()
  expect(attempt().draft).toBe(body)
  expect(editor(view.element).textContent).toBe(body)
  await setDeliveryDisclosure(view.element, true)
  const details = view.element.querySelector<HTMLDetailsElement>('.message-delivery-failure__details')!
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle', { bubbles: true })) })
  expect(details.textContent).toContain('返回的是另一条消息的确认')
  f.inspectInput.mockResolvedValue(original!)
  await act(async () => f.emit(restored))
  await settled(() => expect(attempt().phase).toBe('confirmed'))
  expect(f.inspectInput).toHaveBeenCalledWith({ key: original!.key })
  expect(f.submit).toHaveBeenCalledOnce()
})

it('discards a reconnect observation after the selected Host client changes without replaying the retained input', async () => {
  const first = fixture(), second = fixture(), observed = deferred<AgentInputSubmissionReceipt>()
  let original: AgentInputSubmissionReceipt | undefined
  first.submit.mockImplementation(async input => {
    original = await receiptFor(input)
    return waiting(original)
  })
  second.client.runtimeOwnerIdentity = () => ({ runtimeId: 'different-runtime', ownerInstanceId: 'different-owner',
    protocolVersion: 2, processId: 2, ctxmux: null, availability: 'connected' })
  second.sessions.get('session-original')!.hostId = 'different-host'
  const view = await mount(<MobileConversationSurface {...props(first)} />)
  await paste(view.element, body); await click(button(view.element, 'Send'))
  await settled(() => expect(attempt().phase).toBe('unknown'))
  first.inspectInput.mockImplementation(() => observed.promise)
  await act(async () => first.emit(restored))
  await settled(() => expect(first.inspectInput).toHaveBeenCalledWith({ key: original!.key }))
  await view.render(<MobileConversationSurface {...props(second)} />)
  await paste(view.element, ' New selected-owner draft')
  const edited = editor(view.element).textContent
  await act(async () => observed.resolve(original!))
  expect(attempt().phase).toBe('unknown')
  expect(attempt().operationId).toBe(first.submit.mock.calls[0]![0].operationId)
  expect(editor(view.element).textContent).toBe(edited)
  expect(first.submit).toHaveBeenCalledOnce()
  expect(second.submit).not.toHaveBeenCalled()
  expect(second.inspectInput).not.toHaveBeenCalled()
})

it.each(['conversation', 'mailbox'])('copies the original diagnostic directly from the mobile %s without retrying delivery', async surface => {
  const f = fixture()
  let saved: AgentInputSubmissionReceipt | undefined
  f.submit.mockImplementation(async input => saved = waiting(await receiptFor(input)))
  const writeText = vi.fn(async (_text: string) => {}).mockRejectedValueOnce(new Error('clipboard temporarily unavailable'))
  const platform = createBrowserPlatform({ clipboard: { writeText } })
  const view = await mount(<MobileConversationSurface {...props(f)} platform={platform} />)
  await paste(view.element, body); await click(button(view.element, 'Send'))
  await settled(() => expect(attempt().phase).toBe('unknown'))
  const original = structuredClone(attempt())
  if (surface === 'mailbox') await click(view.element.querySelector<HTMLButtonElement>('.mobile-message-tools__trigger')!)
  const root = surface === 'mailbox' ? document.body.querySelector('.mobile-message-tools__attempt')! : view.element
  const panel = await setDeliveryDisclosure(root, true)
  const summary = button(panel, '复制诊断摘要')
  expect(summary.closest('details')?.open).toBe(true)
  await click(summary)
  expect(panel.textContent).toContain('复制失败')
  await click(summary)
  expect(panel.textContent).toContain('诊断摘要已复制')
  expect(document.body.textContent).not.toContain('clipboard temporarily unavailable')
  expect(writeText).toHaveBeenCalledTimes(2)
  expect(writeText.mock.calls[1]).toEqual(writeText.mock.calls[0])
  expect(writeText.mock.calls[1]![0]).toContain(original.operationId)
  expect(writeText.mock.calls[1]![0]).not.toContain(body)
  const technical = panel.querySelector<HTMLDetailsElement>('details')!
  expect(technical.open).toBe(false)
  await act(async () => { technical.open = true; technical.dispatchEvent(new Event('toggle')) })
  await click(button(technical, '复制完整资料'))
  expect(JSON.parse(writeText.mock.calls[2]![0]).inputReceipt.ref).toEqual(saved!.ref)
  expect(f.submit).toHaveBeenCalledOnce()
  expect(f.stopInput).not.toHaveBeenCalled()
  expect(f.rejoinInput).not.toHaveBeenCalled()
  expect(attempt()).toEqual(original)
})

it('collapses and re-opens an unconfirmed manual receipt without deleting the attempt, resetting the draft, or re-sending across refresh, navigation and remount', async () => {
  const f = fixture()
  let saved: AgentInputSubmissionReceipt | undefined
  f.submit.mockImplementation(async input => saved = waiting(await receiptFor(input)))
  const view = await mount(<MobileConversationSurface {...props(f)} />)
  await paste(view.element, body); await click(button(view.element, 'Send'))
  await settled(() => expect(attempt().phase).toBe('unknown'))
  const original = structuredClone(attempt())
  const row = view.element.querySelector('.mobile-delivery-details > summary')!
  expect(row.firstElementChild?.textContent).toBe(body)
  expect(row.textContent?.match(/已保存 · 等待确认/g)).toHaveLength(1)
  expect(view.element.querySelector('.message-delivery-failure')).toBeNull()
  await setDeliveryDisclosure(view.element, true)
  expect(view.element.querySelector('.message-delivery-failure[data-kind="saved-waiting"]')).not.toBeNull()
  await setDeliveryDisclosure(view.element, false)
  expect(view.element.querySelector('.message-delivery-failure')).toBeNull()
  expect(view.element.querySelector('details.mobile-delivery-details:not([open])')).not.toBeNull()
  expect(f.rejoinInput).not.toHaveBeenCalled()
  expect(f.stopInput).not.toHaveBeenCalled()
  expect(attempt()).toEqual(original)
  expect(editor(view.element).textContent).toBe(body)
  expect(f.submit).toHaveBeenCalledOnce()
  await click(view.element.querySelector<HTMLButtonElement>('.mobile-message-tools__trigger')!)
  expect(document.body.querySelector('.mobile-message-tools__attempt')?.getAttribute('data-operation-id')).toBe(original.operationId)
  const mailbox = document.body.querySelector('.mobile-message-tools__attempt')!
  expect(mailbox.querySelector('summary')?.firstElementChild?.textContent).toBe(body)
  await setDeliveryDisclosure(mailbox, true)
  expect(mailbox.querySelector('.message-delivery-failure[data-kind="saved-waiting"]')).not.toBeNull()
  await click(button(document.body, '关闭通信记录'))
  await view.render(<MobileConversationSurface {...props(f)} agentSessionId="other" />)
  await view.render(<MobileConversationSurface {...props(f)} agentSessionId="session-original" />)
  expect(view.element.querySelector('.message-delivery-failure')).toBeNull()
  expect(view.element.querySelector('.mobile-send-status')?.getAttribute('data-original-operation')).toBe(original.operationId)
  const first = mounted.pop()!; await act(async () => first.root.unmount()); first.element.remove()
  f.inspectInput.mockResolvedValue(saved!)
  const cold = await mount(<MobileConversationSurface {...props(f)} />)
  await settled(() => expect(f.inspectInput).toHaveBeenCalledWith({ key: saved!.key }))
  expect(cold.element.querySelector('.message-delivery-failure')).toBeNull()
  expect(cold.element.querySelector('.mobile-send-status')?.getAttribute('data-original-operation')).toBe(original.operationId)
  await setDeliveryDisclosure(cold.element, true)
  expect(cold.element.querySelector('.message-delivery-failure[data-kind="saved-waiting"]')).not.toBeNull()
  expect(attempt().operationId).toBe(original.operationId)
  expect(editor(cold.element).textContent).toBe(body)
  expect(f.submit).toHaveBeenCalledOnce()
})
