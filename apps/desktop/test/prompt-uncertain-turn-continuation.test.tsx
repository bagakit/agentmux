// @vitest-environment happy-dom
import { act } from 'react'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
import { AgentMuxError } from '../../../packages/core/src/errors'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { deferred } from './helpers/deferred'

let dispose: (() => void) | undefined
beforeAll(async () => { dispose = await useAppStore.getState().initialize() })
afterAll(() => dispose?.())
const dom = composerDOM()
const session = composerSession(), sid = session.id, run = session.control.run
const queue = () => useAppStore.getState().agentSteerQueues[sid] ?? []
function status(state: 'working' | 'done', observedAt: number, runId = run.runId) {
  useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: {
    type: 'agent-status', agentSessionId: sid, state,
    evidence: { source: 'native-hook', observedAt, run: { runId } }
  } })
}
beforeEach(() => {
  vi.spyOn(api.sessions, 'refresh').mockResolvedValue(composerSession())
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  useAppStore.setState({ agentSteerInFlight: {}, agentSteerInFlightPhase: {}, timelines: {} })
})

it('the existing Send grants only its exact refused head, without a second confirmation or a tail grant', async () => {
  const refusal = new AgentMuxError('Turn completion unavailable', 'AGENT_TURN_END_UNCONFIRMED', undefined,
    { disposition: 'not_applied', confirmedInputBytes: 0 })
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValueOnce(refusal).mockResolvedValue(undefined)
  const state = useAppStore.getState()
  state.enqueueAgentSteer(sid, 'first')
  state.enqueueAgentSteer(sid, 'second')
  const [head, tail] = queue()
  await state.flushAgentSteerQueue(sid)
  const condition = { expectedRun: run, afterSubmissionId: null }
  expect(queue()).toEqual([expect.objectContaining({ operationId: head!.operationId, text: 'first', status: 'deferred',
    promptCondition: condition, awaitingExplicitSend: true, errorCode: refusal.code }), tail])
  expect(submit).toHaveBeenCalledTimes(1)
  status('working', 2)
  await dom.render(<AgentSessionComposer sessionId={sid} />)
  const card = document.querySelector(`.composer-pending__card[data-operation-id="${head!.operationId}"]`)!
  const button = card.querySelector<HTMLButtonElement>('.composer-pending__send')!
  expect(button.disabled).toBe(false)
  await act(async () => {
    button.click()
    await vi.waitFor(() => expect(queue()).toEqual([tail]))
  })
  expect(submit.mock.calls.map(call => call.slice(0, 6))).toEqual([
    [session.control, 'first', head!.operationId, condition, {}, false],
    [session.control, 'first', head!.operationId, condition, { allowUncertainTurn: true }, false]
  ])
  expect(dom.draft()).toBe('Keep my draft')
})

it('waits for a fresh native completion on the original Run to submit an unattempted queued input once', async () => {
  const working = { ...session, status: { state: 'working' as const, source: 'native-hook' as const, observedAt: 1 } }
  useAppStore.setState({ sessions: [working] })
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue(undefined)
  const state = useAppStore.getState()
  state.enqueueAgentSteer(sid, 'kept message')
  await state.flushAgentSteerQueue(sid)
  const original = queue()[0]!
  expect(original.promptCondition).toBeNull()
  const wake = vi.spyOn(useAppStore.getState(), 'flushAgentSteerQueue')
  status('working', 2)
  status('working', 3)
  status('done', 4, 'retired-run')
  expect(wake).not.toHaveBeenCalled()
  expect(api.sessions.refresh).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
  status('done', 5)
  expect(wake).toHaveBeenCalledExactlyOnceWith(sid)
  await vi.waitFor(() => expect(queue()).toEqual([]))
  state.enqueueAgentSteer(sid, 'next turn')
  const next = queue()[0]!
  status('done', 5)
  expect(wake).toHaveBeenCalledTimes(1)
  expect(queue()).toEqual([next])
  expect(submit).toHaveBeenCalledTimes(1)
  expect(submit.mock.calls[0]!.slice(0, 6)).toEqual([session.control, original.text, original.operationId,
    { expectedRun: run, afterSubmissionId: null }, {}, false])
})

it('a late completion cannot replay a prepared input or derive authority from diagnostic text', async () => {
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValueOnce(new Error('Diagnostic: code=AGENT_TURN_END_UNCONFIRMED'))
  const state = useAppStore.getState()
  state.enqueueAgentSteer(sid, 'unconfirmed')
  await state.flushAgentSteerQueue(sid)
  const original = structuredClone(queue()[0]!)
  expect(original.errorCode).toBeUndefined()
  expect(original.awaitingExplicitSend).toBe(true)
  status('done', 2)
  await state.flushAgentSteerQueue(sid)
  const successor = { ...session, control: { ...session.control, run: { runId: 'successor' } } }
  useAppStore.setState({ sessions: [successor] })
  status('done', 3, 'successor')
  await state.flushAgentSteerQueue(sid)
  expect(queue()).toEqual([original])
  await expect(state.sendQueuedAgentSteer(sid, original.operationId)).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
  expect(submit).toHaveBeenCalledTimes(1)
  expect(queue()).toEqual([{ ...original, errorCode: 'STALE_AGENT_SESSION', error: expect.any(String), logId: expect.any(String) }])
  expect(queue()[0]!.logId).not.toBe(original.logId)
  expect(dom.draft()).toBe('Keep my draft')
})

// The public refresh and persistence calls are the two pre-dispatch awaits.
// Hold exactly one and let the real Store and event reducer advance independently.
async function pauseOrdinaryDelivery(boundary: 'refresh' | 'checkpoint') {
  const gate = deferred<void>()
  let waiting = false
  if (boundary === 'refresh') {
    vi.mocked(api.sessions.refresh).mockImplementationOnce(async () => { waiting = true; await gate.promise; return session })
  } else {
    vi.spyOn(api.ui, 'requestStorageFlush').mockImplementation(async () => {
      if (queue()[0]?.promptCondition) { waiting = true; await gate.promise }
    })
  }
  const state = useAppStore.getState()
  state.enqueueAgentSteer(sid, 'original')
  const original = queue()[0]!
  const draining = state.flushAgentSteerQueue(sid)
  await vi.waitFor(() => expect(waiting).toBe(true))
  return { original, resume: () => { gate.resolve(); return draining } }
}

it.each(['body', 'epoch', 'pause', 'execution', 'run'] as const)('a late refresh cannot freeze a superseded queue selection (%s)', async change => {
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  const { original, resume } = await pauseOrdinaryDelivery('refresh')
  const patch = { body: { text: 'replacement' }, epoch: { inputEpoch: 'later-epoch' }, pause: { awaitingExplicitSend: true },
    execution: { execution: 'immediate' }, run: {} } as const
  const replacement = { ...original, ...patch[change] }
  const live = change === 'run' ? { ...session, control: { ...session.control, run: { runId: 'another-run' } } } : session
  useAppStore.setState({ sessions: [live], agentSteerQueues: { [sid]: [replacement] } })
  await resume()
  expect(submit).not.toHaveBeenCalled()
  expect(queue()).toEqual([replacement])
})

it.each(['success', 'failure'] as const)('an old %s cannot settle a matching body from a new input epoch', async outcome => {
  const reply = deferred<void>()
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async () => {
    await reply.promise
    if (outcome === 'failure') throw new AgentMuxError('Old caller', 'AGENT_TURN_END_UNCONFIRMED')
  })
  const state = useAppStore.getState()
  state.enqueueAgentSteer(sid, 'same body')
  const draining = state.flushAgentSteerQueue(sid)
  await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
  const original = queue()[0]!
  const replacement = { ...original, inputEpoch: 'later-epoch', promptCondition: { ...original.promptCondition!, inputEpoch: 'later-epoch' } }
  useAppStore.setState({ agentSteerQueues: { [sid]: [replacement] } })
  reply.resolve()
  await draining
  expect(queue()).toEqual([replacement])
  expect(submit).toHaveBeenCalledOnce()
})

function onSubmitting(update: () => void) {
  return useAppStore.subscribe((current, previous) => {
    if (current.agentSteerInFlightPhase[sid] === 'submitting' &&
        previous.agentSteerInFlightPhase[sid] !== 'submitting') update()
  })
}

function openPermission() {
  useAppStore.setState({ sessions: [{ ...session,
    status: { state: 'waiting', source: 'native-hook', observedAt: 2 },
    pendingInteraction: { kind: 'permission', id: 'question', agentSessionId: sid, title: 'Allow command?',
      options: [{ id: 'allow', label: 'Allow', kind: 'allow-once' }],
      evidence: { source: 'native-hook', observedAt: 2, run, hookReceiptId: 'question' } }
  }] })
}

function clearPermission(state: 'working' | 'done') {
  vi.mocked(api.sessions.refresh).mockResolvedValue({ ...session, promptSubmissionPredecessor: 'after-answer' })
  useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: { type: 'agent-session', session: {
    kind: 'agent', agentSessionId: sid, providerId: session.providerId, executorId: session.executorId, hostId: session.hostId,
    workspacePath: session.workspacePath, run, retiredRuns: [], createdAt: 1, updatedAt: 3,
    semanticStatus: { state, source: 'native-hook', observedAt: 3 }
  } } })
}

// Selecting an idle condition is not admission. Both asynchronous boundaries
// must leave the original eligible for a fresh, ordinary wake if the Agent got busy.
it.each(['refresh', 'checkpoint'] as const)('an interaction opening during %s keeps the original eligible for its next wake', async boundary => {
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue(undefined)
  const { original, resume } = await pauseOrdinaryDelivery(boundary)
  openPermission()
  await resume()
  expect(submit).not.toHaveBeenCalled()
  expect(queue()).toEqual([original])
  clearPermission('done')
  await vi.waitFor(() => expect(queue()).toEqual([]))
  expect(submit).toHaveBeenCalledOnce()
  expect(submit.mock.calls[0]!.slice(0, 6)).toEqual([session.control, original.text, original.operationId,
    { expectedRun: run, afterSubmissionId: 'after-answer' }, {}, false])
})

it.each(['refresh', 'submitting'] as const)('an explicit Send paused during %s resumes once when the permission closes', async boundary => {
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue(undefined)
  const state = useAppStore.getState()
  state.enqueueAgentSteer(sid, 'selected')
  const original = queue()[0]!
  if (boundary === 'refresh') vi.mocked(api.sessions.refresh).mockImplementationOnce(async () => { openPermission(); return session })
  const unsubscribe = boundary === 'submitting' ? onSubmitting(openPermission) : undefined
  try { await expect(state.sendQueuedAgentSteer(sid, original.operationId)).resolves.toBe('unconfirmed') }
  finally { unsubscribe?.() }
  expect(submit).not.toHaveBeenCalled()
  expect(queue()).toEqual([{ ...original, execution: 'default' }])
  // No done signal. Only the original explicit choice can run while the Agent works.
  clearPermission('working')
  await vi.waitFor(() => expect(queue()).toEqual([]))
  expect(submit).toHaveBeenCalledOnce()
  expect(submit.mock.calls[0]!.slice(0, 6)).toEqual([session.control, original.text, original.operationId,
    { expectedRun: run, afterSubmissionId: 'after-answer' }, { allowUncertainTurn: true }, false])
})

it.each(['refresh', 'checkpoint'] as const)('an idle observation before %s cannot steer a now working Run', async boundary => {
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue(undefined)
  const { original, resume } = await pauseOrdinaryDelivery(boundary)
  status('working', 2)
  await resume()
  expect(submit).not.toHaveBeenCalled()
  expect(queue()).toEqual([original])
  status('done', 3)
  await vi.waitFor(() => expect(queue()).toEqual([]))
  expect(submit).toHaveBeenCalledOnce()
  expect(submit.mock.calls[0]!.slice(0, 6)).toEqual([session.control, original.text, original.operationId,
    { expectedRun: run, afterSubmissionId: null }, {}, false])
})

it.each([
  ['checkpoint', 'pause'], ['checkpoint', 'execution'],
  ['submitting', 'pause'], ['submitting', 'execution']
] as const)('%s cannot dispatch through a new %s or consume that choice', async (boundary, change) => {
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue(undefined)
  const { original, resume } = await pauseOrdinaryDelivery('checkpoint')
  const patch = change === 'pause' ? { awaitingExplicitSend: true as const } : { execution: 'immediate' as const }
  const replace = () => useAppStore.setState({ agentSteerQueues: { [sid]: [{ ...queue()[0]!, ...patch }] } })
  if (boundary === 'checkpoint') replace()
  const unsubscribe = boundary === 'submitting' ? onSubmitting(replace) : undefined
  try { await resume() } finally { unsubscribe?.() }
  expect(submit).not.toHaveBeenCalled()
  expect(queue()).toEqual([{ ...original, ...patch }])
  if (change === 'execution') {
    const capable = { ...session, capabilities: { ...session.capabilities, promptExecution: { immediate: 'terminal-submit' as const } } }
    useAppStore.setState({ sessions: [capable] })
    vi.mocked(api.sessions.refresh).mockResolvedValue({ ...capable, promptSubmissionPredecessor: 'next' })
    await useAppStore.getState().flushAgentSteerQueue(sid)
    expect(submit).toHaveBeenCalledOnce()
    expect(submit.mock.calls[0]!.slice(0, 6)).toEqual([session.control, original.text, original.operationId,
      { expectedRun: run, afterSubmissionId: 'next' }, { allowUncertainTurn: true, execution: 'immediate' }, false])
    expect(queue()).toEqual([])
  } else {
    status('done', 2)
    await useAppStore.getState().flushAgentSteerQueue(sid)
    expect(submit).not.toHaveBeenCalled()
    expect(queue()).toEqual([{ ...original, ...patch }])
  }
})

it.each(['missing', 'duplicate'] as const)('a %s Session at checkpoint leaves the ordinary input wakeable when unique', async change => {
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue(undefined)
  const { original, resume } = await pauseOrdinaryDelivery('checkpoint')
  useAppStore.setState({ sessions: change === 'missing' ? [] : [session, { ...session }] })
  await resume()
  expect(submit).not.toHaveBeenCalled()
  expect(queue()).toEqual([original])
  useAppStore.setState({ sessions: [session] })
  vi.mocked(api.sessions.refresh).mockResolvedValue({ ...session, promptSubmissionPredecessor: 'reconnected' })
  status('done', 2)
  await vi.waitFor(() => expect(queue()).toEqual([]))
  expect(submit).toHaveBeenCalledOnce()
  expect(submit.mock.calls[0]!.slice(0, 6)).toEqual([session.control, original.text, original.operationId,
    { expectedRun: run, afterSubmissionId: 'reconnected' }, {}, false])
})
