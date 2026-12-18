import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentInputSubmissionReceipt } from '@agentmux/core'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { createBrowserPlatform } from '../src/platform/browser'
import { emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { MobileConversationHeaderFixture as MobileConversationSurface } from './conversation-header-fixture'
import { acceptedPrompt, button, click, deferred, editor, fixture, mount, mounted } from './conversation-fixture'

const agentSessionId = 'session-original', operationId = 'original-prompt', body = 'Keep this original input'
const draftKey = JSON.stringify(['draft', agentSessionId]), expectedRun = { runId: 'run-original' }
const key = { kind: 'prompt' as const, agentSessionId, expectedRun, submissionId: operationId }
const ref = { key, waitGeneration: 1 }
const attempt = () => getDeviceWorkface().snapshot().record.conversation.attempts.find(([slot]) => slot === draftKey)![1]
function waiting(waitGeneration = 1, owned = false): AgentInputSubmissionReceipt {
  const ref = { key, waitGeneration }
  return { key, ref, admission: null, persistence: 'confirmed', status: 'waiting',
    control: { ref, state: 'enabled', at: fixtureEpoch(0, 0, waitGeneration) },
    ...(owned ? { observation: 'owned' } : { observation: 'rejoin-needed', continuation: 'rejoin-wait' }) }
}
const stopped: AgentInputSubmissionReceipt = { key, ref, admission: null, persistence: 'confirmed', status: 'stopped',
  observation: 'closed', control: { ref, state: 'stopped-before-dispatch', at: fixtureEpoch(0, 0, 2) } }

async function openInput(initial: AgentInputSubmissionReceipt | 'unbound' | 'unsent') {
  localStorage.clear()
  const source = fixture(), receipt = typeof initial === 'string' ? null : initial
  await getDeviceWorkface().replaceBackup({ ...emptyDeviceWorkface(), conversation: {
    version: 1, drafts: [[draftKey, body]], responses: [], attempts: [[draftKey, {
      operationId, draft: body, runId: expectedRun.runId, originalHostId: 'host-original', originalRuntimeId: 'original-runtime',
      explicit: true, phase: initial === 'unbound' ? 'rejected' : 'unknown', inputRequested: Boolean(receipt),
      ...(initial === 'unbound' ? {} : { manualInput: { agentSessionId, expectedRun, runtimeId: 'original-runtime' } })
    }]]
  } })
  source.inspectInput.mockResolvedValue(receipt)
  const { element } = await mount(<MobileConversationSurface client={source.client} agentSessionId={agentSessionId}
    connection={{ state: 'connected', message: '原连接' }} platform={createBrowserPlatform()} />)
  source.inspectInput.mockClear()
  return { source, element }
}
async function details(element: HTMLElement) {
  const panel = element.querySelector<HTMLDetailsElement>('.mobile-delivery-details')!
  await act(async () => { panel.open = true; panel.dispatchEvent(new Event('toggle')) })
  return panel
}
afterEach(async () => {
  for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
})

it('keeps the next dispatched retry bound when a cancelled first inspection returns late', async () => {
  const { source, element } = await openInput('unbound')
  const old = deferred<null>(), reply = deferred<AgentInputSubmissionReceipt>()
  source.inspectInput.mockReturnValueOnce(old.promise)
  await click(button(element, '重试发送'))
  expect(source.inspectInput).toHaveBeenCalledExactlyOnceWith({ key })
  await click(button(element, '取消未发起的重试'))
  source.submit.mockReturnValueOnce(reply.promise)
  await click(button(element, '重试发送'))
  expect(source.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ operationId, expectedRun, prompt: body }))
  await act(async () => old.resolve(null))
  expect(attempt()).toMatchObject({ operationId, inputRequested: true, manualInput: { agentSessionId, expectedRun } })
  await act(async () => reply.resolve((await acceptedPrompt(source.submit.mock.calls[0]![0]))!))
  expect(attempt().phase).toBe('confirmed')
  expect(source.submit).toHaveBeenCalledOnce()
})

it('honors the first restore tap when the same stopped receipt replaces the wait carrying a stop ACK', async () => {
  const { source, element } = await openInput(waiting()), panel = await details(element)
  source.stopInput.mockImplementation(async input => ({ ...input, outcome: 'stopped-before-dispatch', at: stopped.control.at }))
  source.inspectInput.mockResolvedValueOnce(null).mockResolvedValue(stopped)
  await click(button(panel, '停止等待'))
  expect(source.inspectInput).toHaveBeenCalledExactlyOnceWith({ key })
  const restore = button(panel, '恢复原投递')
  source.rejoinInput.mockResolvedValue(waiting(2))
  await act(async () => { source.emit({ type: 'agent-input', receipt: stopped }); restore.click() })
  expect(source.inspectInput.mock.calls).toEqual([[{ key }], [{ key }]])
  expect(source.rejoinInput).toHaveBeenCalledExactlyOnceWith({ ref })
  expect(source.submit).not.toHaveBeenCalled()
  expect(editor(element).textContent).toBe(body)
})

it.each(['inspection', 'wake'])('preserves a new restore tap while the old %s is pending', async pending => {
  const { source, element } = await openInput(waiting()), panel = await details(element)
  const old = deferred<AgentInputSubmissionReceipt>()
  if (pending === 'inspection') source.inspectInput.mockReturnValueOnce(old.promise)
  else source.rejoinInput.mockReturnValueOnce(old.promise)
  await click(button(panel, '继续确认'))
  expect(source.inspectInput).toHaveBeenCalledExactlyOnceWith({ key })
  const previous = pending === 'wake' ? [[{ ref, scope: 'wake-only' }]] : []
  expect(source.rejoinInput.mock.calls).toEqual(previous)
  source.inspectInput.mockResolvedValue(stopped)
  source.rejoinInput.mockResolvedValue(waiting(2))
  await act(async () => source.emit({ type: 'agent-input', receipt: stopped }))
  await click(button(panel, '恢复原投递'))
  expect(source.rejoinInput.mock.calls).toEqual([...previous, [{ ref }]])
  await act(async () => old.resolve(waiting()))
  expect(source.rejoinInput).toHaveBeenCalledTimes(previous.length + 1)
  expect(panel.dataset.kind).toBe('saved-waiting')
  expect(source.submit).not.toHaveBeenCalled()
})

it('wakes an owned unclaimed wait without an explicit waiting reason', async () => {
  const { source, element } = await openInput(waiting(1, true))
  source.rejoinInput.mockResolvedValue(waiting(1, true))
  await click(button(await details(element), '继续确认'))
  expect(source.inspectInput).toHaveBeenCalledExactlyOnceWith({ key })
  expect(source.rejoinInput).toHaveBeenCalledExactlyOnceWith({ ref, scope: 'wake-only' })
  expect(source.submit).not.toHaveBeenCalled()
})

it('requires a new selection when a retry without a receipt discovers a successor', async () => {
  const { source, element } = await openInput('unsent'), next = waiting(2)
  source.inspectInput.mockResolvedValue(next)
  source.rejoinInput.mockResolvedValue(next)
  await click(button(element, '重试发送'))
  expect(source.inspectInput).toHaveBeenCalledExactlyOnceWith({ key })
  expect(source.rejoinInput).not.toHaveBeenCalled()
  await click(button(await details(element), '继续确认'))
  expect(source.rejoinInput).toHaveBeenCalledExactlyOnceWith({ ref: next.ref, scope: 'wake-only' })
  expect(source.submit).not.toHaveBeenCalled()
})

it('checks an observed native admission until persistence is confirmed without replay', async () => {
  const gateId = 'original-gate', plan = { kind: 'native-rpc', operation: 'start-or-steer', protocolId: 'original-protocol',
    sourceId: 'original-source', actorId: 'original-actor', threadId: 'original-thread' } as const
  const admitted: AgentInputSubmissionReceipt = { key, ref, persistence: 'observed', status: 'admitted', observation: 'closed',
    control: { ref, gateId, state: 'dispatch-authorized', at: fixtureEpoch(0, 0, 1) },
    admission: { agentSessionId, run: expectedRun, admission: { operationId, submissionId: operationId, inputKey: key,
      inputDispatch: { ref, gateId }, transport: 'native', acknowledged: true, native: { plan, outcome: 'admitted', turnId: 'original-turn' },
      intent: { run: expectedRun, ownerInstanceId: 'original-owner', prompt: body, execution: 'immediate', plan,
        admissionIntent: { kind: 'manual-actor', expectedRun } } } } }
  const { source, element } = await openInput(admitted)
  source.inspectInput.mockResolvedValue({ ...admitted, persistence: 'confirmed' })
  await click(button(await details(element), '核对原输入'))
  expect(source.inspectInput).toHaveBeenCalledExactlyOnceWith({ key })
  expect(attempt().phase).toBe('confirmed')
  expect(source.submit).not.toHaveBeenCalled()
  expect(source.rejoinInput).not.toHaveBeenCalled()
})
