// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentInputSubmissionReceipt } from '@agentmux/core'
import { SurveyDeriveReceipt } from '../src/renderer/src/components/SurveyDeriveWorkspace'
import { handoffAgentTask } from '../src/renderer/src/lib/agent-task-handoff'
import { api } from '../src/renderer/src/lib/api'
import { readPmoTeamsTopicFloatingState, requestPmoTeamsTopicFloatingClose } from '../src/renderer/src/lib/pmo-teams-topic-floating'
import type { SurveyDeriveSubmission } from '../src/renderer/src/lib/survey-derive'
import { consumeInputReceipt, useAppStore, type AppState } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
const dom = composerDOM()
const transport = (runtimeId: string) => ({ runtimeId, state: 'connected', transport: 'ssh', fallback: false, establishedAt: 1, observedAt: 2 } as const)
const session = composerSession('original')
const original = { ...session, id: 'presentation', hostId: 'route', control: { ...session.control, hostId: 'route' } }
const target = { hostId: original.hostId, sessionId: session.id, presentationSessionId: original.id, runtimeId: 'original-runtime' }
const prompt = 'Compare these two sources.'
const status = () => dom.container.querySelector('[data-delivery]')?.getAttribute('data-delivery')
const open = () => [...dom.container.querySelectorAll('button')].find(button => button.textContent?.includes('Open original conversation'))!
const render = (submission: SurveyDeriveSubmission) => dom.render(<SurveyDeriveReceipt submission={submission} onPage={vi.fn()} remove={vi.fn()} />)
afterEach(() => requestPmoTeamsTopicFloatingClose({ restoreFocus: false }))

async function submit() {
  const send = vi.fn<AppState['sendQueuedAgentSteer']>().mockResolvedValue('unconfirmed')
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
  const inspectReply = vi.spyOn(api.sessions, 'inspectSubmission').mockResolvedValue(null)
  useAppStore.setState({ sessions: [session, original], hostTransports: { route: transport(target.runtimeId) }, sendQueuedAgentSteer: send })
  const result = handoffAgentTask(target, { prompt }, vi.fn(), [])
  expect(result.state).toBe('queued')
  const delivery = result.delivery!
  const { operationId } = delivery
  expect(send).toHaveBeenCalledExactlyOnceWith(original.id, operationId)
  const submission = { target, delivery, agentName: 'Reader', prompt, label: 'Compare', question: '', citations: false, sources: [] }
  await render(submission)
  expect(status()).toBe('queued')
  return { send, inspect, inspectReply, submission, operationId }
}

function receipt(submissionId: string, body = prompt): AgentInputSubmissionReceipt {
  const key = { kind: 'prompt' as const, agentSessionId: session.id, expectedRun: original.control.run, submissionId }
  const ref = { key, waitGeneration: 1 }, gateId = 'original-gate', data = body + '\r'
  return {
    key, ref, persistence: 'confirmed', status: 'terminal-confirmed', observation: 'closed',
    control: { ref, state: 'dispatch-authorized', gateId, at: 1 },
    admission: { agentSessionId: session.id, run: key.expectedRun, admission: {
      inputKey: key, inputDispatch: { ref, gateId }, submissionId, operationId: 'original-terminal-write',
      transport: 'pty', startByte: 0, endByte: Buffer.byteLength(data), acknowledged: true,
      intent: { run: key.expectedRun, ownerInstanceId: 'original-owner', prompt: body, execution: 'immediate',
        admissionIntent: { kind: 'session-conversation', expectedRun: key.expectedRun }, plan: { kind: 'single-phase', data },
        message: { userContent: body, authorHuman: true } }
    } }
  }
}
const observe = async (input: AgentInputSubmissionReceipt, hostId = original.hostId) =>
  act(async () => consumeInputReceipt(original.id, input, { hostId }))

it('uses typed original input receipts and opens the exact conversation without resending', async () => {
  const { operationId, inspect, inspectReply, send } = await submit()
  const ack = receipt(operationId)
  await observe(ack, 'other-host')
  await observe(receipt('other-operation'))
  expect(status()).toBe('queued')
  expect(inspectReply).not.toHaveBeenCalled()
  await observe(ack)
  expect(status()).toBe('submitted')
  expect(inspectReply).toHaveBeenCalledWith(original.control, ack.key)
  await observe({ ...ack, nativeAdoption: { state: 'observed', recordId: 'original-input' } })
  expect(status()).toBe('accepted')
  await act(async () => open().click())
  expect(readPmoTeamsTopicFloatingState()?.agentTarget).toEqual({ hostId: target.hostId, agentSessionId: target.sessionId })
  expect(inspect).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledOnce()
})

it('keeps a verified input and the same reply reader when the archived queue row disappears', async () => {
  const { operationId, inspect, send } = await submit()
  await observe({ ...receipt(operationId), nativeAdoption: { state: 'observed', recordId: 'confirmed-input' } })
  expect(status()).toBe('accepted')
  const reader = dom.container.querySelector('.survey-derive-check')
  expect(reader).not.toBeNull()
  const queues = useAppStore.getState().agentSteerQueues
  await act(async () => useAppStore.setState({ agentSteerQueues: {} }))
  expect(status()).toBe('accepted')
  expect(dom.container.querySelector('.survey-derive-check')).toBe(reader)
  expect(inspect).not.toHaveBeenCalled()
  const changed = queues[original.id]!.map(entry => ({ ...entry, text: 'Another input' }))
  await act(async () => useAppStore.setState({ agentSteerQueues: { [original.id]: changed } }))
  expect(status()).toBe('unconfirmed')
  expect(dom.container.querySelector('.survey-derive-check')).toBeNull()
  expect(send).toHaveBeenCalledOnce()
})

it('rejects an edited queued input with the same operation even after reopening the receipt', async () => {
  const { submission, operationId, inspectReply } = await submit()
  await act(async () => useAppStore.getState().editQueuedAgentSteer(original.id, operationId, prompt, 'Edited body'))
  await dom.render(null)
  await observe(receipt(operationId, 'Edited body'))
  await render(submission)
  expect(status()).toBe('unconfirmed')
  expect(open().disabled).toBe(false)
  expect(inspectReply).not.toHaveBeenCalled()
})

it('never transfers the original task to a replacement runtime or an unbound operation', async () => {
  const { submission, inspect, inspectReply } = await submit()
  await act(async () => useAppStore.setState({ hostTransports: { route: transport('replacement') } }))
  expect(open().disabled).toBe(true)
  await act(async () => useAppStore.setState({ hostTransports: { route: transport(target.runtimeId) } }))
  await render({ ...submission, delivery: undefined })
  expect(status()).toBe('unconfirmed')
  expect(open().disabled).toBe(false)
  expect(inspect).not.toHaveBeenCalled()
  expect(inspectReply).not.toHaveBeenCalled()
})

it.each(['original', 'edited', 'missing', 'other operation'])('checks the original Run after archive cleanup with %s evidence', async mode => {
  const { operationId, inspect, inspectReply, send } = await submit()
  const ack = receipt(mode === 'other operation' ? 'unrelated' : operationId, mode === 'edited' ? 'Edited body' : prompt)
  inspect.mockResolvedValue(mode === 'missing' ? null : ack)
  const next = { ...original, control: { ...original.control, run: { runId: 'later-run' } } }
  await act(async () => useAppStore.setState({ sessions: [session, next], agentSteerQueues: {} }))
  expect(inspect).toHaveBeenCalledExactlyOnceWith(next.control, receipt(operationId).key)
  expect(status()).toBe(mode === 'original' ? 'submitted' : 'unconfirmed')
  expect(inspectReply).toHaveBeenCalledTimes(mode === 'original' ? 1 : 0)
  expect(send).toHaveBeenCalledOnce()
})

it('keeps the original conversation available while its input waits or stops before dispatch', async () => {
  const { operationId, inspectReply } = await submit()
  const { key, ref } = receipt(operationId)
  const waiting: AgentInputSubmissionReceipt = { key, ref, persistence: 'confirmed', observation: 'owned',
    status: 'waiting', admission: null, control: { ref, state: 'enabled', at: 1,
      waiting: { phase: 'runtime', reason: 'runtime-unavailable', wake: 'runtime-restored' } } }
  await observe(waiting)
  expect(status()).toBe('waiting')
  await observe({ ...waiting, observation: 'closed', status: 'stopped', control: { ref, state: 'stopped-before-dispatch', at: 2 } })
  expect(status()).toBe('retained')
  expect(open().disabled).toBe(false)
  expect(inspectReply).not.toHaveBeenCalled()
})

it('does not borrow another operation’s admission, even with identical original text', async () => {
  const { operationId, inspect, inspectReply } = await submit()
  const ack = receipt(operationId)
  ack.admission!.admission!.inputKey = receipt('another').key
  inspect.mockResolvedValue(ack)
  await act(async () => useAppStore.setState({ agentSteerQueues: {} }))
  expect(status()).toBe('unconfirmed')
  expect(inspectReply).not.toHaveBeenCalled()
})

it('ignores late checks for a removed receipt and unrelated Store updates', async () => {
  const { operationId, submission, inspect, inspectReply } = await submit()
  const late = Promise.withResolvers<AgentInputSubmissionReceipt>()
  inspect.mockReturnValueOnce(late.promise)
  await act(async () => useAppStore.setState({ agentSteerQueues: {} }))
  for (let i = 0; i < 30; i++) await act(async () => useAppStore.setState({ agentNames: { other: 'another-' + i } }))
  expect(inspect).toHaveBeenCalledOnce()
  await render({ ...submission, delivery: undefined })
  await act(async () => late.resolve(receipt(operationId)))
  expect(status()).toBe('unconfirmed')
  expect(inspectReply).not.toHaveBeenCalled()
})

it('keeps the ordinary composer callback and Focus delivery identity independent', () => {
  const send = vi.fn<AppState['sendQueuedAgentSteer']>().mockResolvedValue('unconfirmed')
  useAppStore.setState({ sessions: [session], sendQueuedAgentSteer: send })
  const ordinary = vi.fn(), focus = vi.fn()
  expect(useAppStore.getState().send(session.id, 'Ordinary input', undefined, 'manual', undefined, { onAdmitted: ordinary })).toBe(true)
  expect(ordinary).toHaveBeenCalledExactlyOnceWith(expect.any(String))
  expect(useAppStore.getState().send(session.id, 'Focus question', undefined, 'manual', undefined,
    { onAdmitted: focus, taskDelivery: 'focus' })).toBe(true)
  expect(focus).toHaveBeenCalledExactlyOnceWith(expect.any(String), session.id, session.control.run.runId)
})
