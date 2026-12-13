// @vitest-environment happy-dom
import { fixturePath as _tailFixturePath, fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
import { act, createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { composerDOM } from './helpers/composer-dom-fixture'

const initial = useAppStore.getState()
const dom = composerDOM()
afterEach(() => {
  vi.useRealTimers()
  useAppStore.setState(initial, true)
  vi.restoreAllMocks()
})
const session = {
  id: 'review-agent',
  kind: 'agent',
  hostId: 'local',
  providerId: 'codex',
  executorId: 'codex',
  workspacePath: _tailFixturePath("tmp/review-fixture"),
  label: 'fixture',
  createdAt: _tailFixtureEpoch(0, 0, 1),
  updatedAt: _tailFixtureEpoch(0, 0, 1),
  agentSessionUpdatedAt: _tailFixtureEpoch(0, 0, 1),
  processState: 'running',
  status: { state: 'working', source: 'native-hook', observedAt: _tailFixtureEpoch(0, 0, 1) },
  capabilities: {
    terminal: true,
    timeline: 'complete-events',
    permission: 'respond',
    providerResume: true,
    replyCorrelation: 'none',
  },
  latestOutputBytes: 0,
  promptSubmissionPredecessor: null,
  control: { kind: 'agent', hostId: 'local', agentSessionId: 'review-agent', run: { runId: 'review-run' } },
} as const
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function waiting(operationId: string) {
  const key = {
    kind: 'prompt' as const,
    agentSessionId: session.id,
    expectedRun: session.control.run,
    submissionId: operationId,
  }
  const ref = { key, waitGeneration: 1 }
  return {
    key,
    ref,
    persistence: 'confirmed' as const,
    control: { ref, state: 'enabled' as const, at: _tailFixtureEpoch(0, 0, 1) },
    admission: null,
    status: 'waiting' as const,
    observation: 'owned' as const,
  }
}
it('keeps a later manual Send behind an explicitly selected original receipt read', async () => {
  useAppStore.setState({ sessions: [session], agentSteerQueues: {}, agentSteerInFlight: {}, agentSteerInFlightPhase: {} })
  const original = waiting('first-manual')
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (_control, _text, id) => waiting(id))
  const store = useAppStore.getState()
  expect(store.enqueueAgentSteer(session.id, 'first', undefined, 'first-manual', 'manual', undefined, { execution: 'immediate' })).toBe(true)
  await store.sendQueuedAgentSteer(session.id, 'first-manual')
  const rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting').mockResolvedValue(original)
  const read = deferred<typeof original>()
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockImplementationOnce(() => read.promise)
  const selected = store.sendQueuedAgentSteer(session.id, 'first-manual')
  try {
    await vi.waitFor(() => expect(inspect).toHaveBeenCalledExactlyOnceWith(session.control, original.key))
    expect(store.send(session.id, 'second', undefined, 'manual')).toBe(true)
    expect(submit.mock.calls.map(call => call[1])).toEqual(['first'])
    expect(useAppStore.getState().agentSteerInFlight[session.id]).toBe('first-manual')
  } finally {
    read.resolve(original)
    await selected
  }
  expect(rejoin).toHaveBeenCalledExactlyOnceWith(session.control, original.ref, 'wake-only')
  const intents = useAppStore.getState().agentSteerQueues[session.id]!
  expect(intents.map(item => item.text)).toEqual(['first', 'second'])
  expect(submit.mock.calls.map(call => call[2])).toEqual(intents.map(item => item.operationId))
})
it('retains the original in-flight marker until Core returns its receipt', async () => {
  useAppStore.setState({
    sessions: [session],
    agentSteerQueues: {},
    agentSteerInFlight: {},
    agentSteerInFlightPhase: {},
  } as never)
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
  const pending = deferred<ReturnType<typeof waiting>>()
  vi.spyOn(api.sessions, 'submitPrompt')
    .mockImplementationOnce(() => pending.promise)
    .mockImplementation(async (_c, _t, id) => waiting(id))
  expect(useAppStore.getState().send(session.id, 'first', undefined, 'manual')).toBe(true)
  await vi.waitFor(() => expect(api.sessions.submitPrompt).toHaveBeenCalledTimes(1))
  const first = useAppStore.getState().agentSteerQueues[session.id]![0]!
  expect(useAppStore.getState().agentSteerInFlight[session.id]).toBe(first.operationId)
  expect(useAppStore.getState().send(session.id, 'second', undefined, 'manual')).toBe(true)
  await Promise.resolve()
  await Promise.resolve()
  expect(api.sessions.submitPrompt).toHaveBeenCalledTimes(1)
  expect(useAppStore.getState().agentSteerInFlight[session.id]).toBe(first.operationId)
  pending.resolve(waiting(first.operationId))
  await vi.waitFor(() => expect(api.sessions.submitPrompt).toHaveBeenCalledTimes(2))
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerInFlight[session.id]).toBeUndefined())
})
it('takes two actual Composer steer actions in order without authorizing the queue-only head', async () => {
  useAppStore.setState({
    sessions: [session],
    agentSteerQueues: {},
    agentSteerInFlight: {},
    agentSteerInFlightPhase: {},
    agentComposerDrafts: {},
  } as never)
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  const gate = deferred<void>()
  const inspect = vi.spyOn(api.sessions, 'inspectInput')
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementationOnce(async (_control, _text, id) => {
    await gate.promise
    return waiting(id)
  }).mockImplementation(async (_control, _text, id) => waiting(id))
  expect(useAppStore.getState().enqueueAgentSteer(session.id, 'queue only', undefined, undefined, 'manual')).toBe(true)
  await dom.render(createElement(AgentSessionComposer, { sessionId: session.id }))
  async function steer(text: string) {
    await act(async () => useAppStore.getState().setAgentComposerDraft(session.id, text))
    const input = dom.container.querySelector<HTMLElement>('[contenteditable="true"]')!
    expect(input.textContent).toBe(text)
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }),
      ),
    )
  }
  await steer('first actual steer')
  try {
    await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
    await steer('second actual steer')
    expect(submit.mock.calls.map(call => call[1])).toEqual(['first actual steer'])
  } finally {
    await act(async () => {
      gate.resolve()
      await useAppStore.getState().flushAgentSteerQueue(session.id)
    })
  }
  expect(submit.mock.calls.map(call => call[1])).toEqual(['first actual steer', 'second actual steer'])
  expect(inspect).not.toHaveBeenCalled()
  expect(
    useAppStore.getState().agentSteerQueues[session.id]!.map((item) => [item.text, Boolean(item.inputReceipt)]),
  ).toEqual([
    ['queue only', false],
    ['first actual steer', true],
    ['second actual steer', true],
  ])
  expect(dom.draft(session.id)).toBeUndefined()
})
it('rejoins the original stopped input without minting another submission', async () => {
  useAppStore.setState({
    sessions: [session],
    agentSteerQueues: {},
    agentSteerInFlight: {},
    agentSteerInFlightPhase: {},
  } as never)
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  const wait = waiting('original-key')
  const original = { ...wait, status: 'stopped' as const, observation: 'closed' as const,
    control: { ref: wait.ref, state: 'stopped-before-dispatch' as const, at: wait.control.at } }
  vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(original)
  const rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting').mockResolvedValue(original)
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  expect(
    useAppStore
      .getState()
      .enqueueAgentSteer(session.id, 'original text', undefined, 'original-key', 'manual', undefined, {
        execution: 'immediate',
      }),
  ).toBe(true)
  useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: { type: 'agent-input', receipt: original } })
  expect(await useAppStore.getState().sendQueuedAgentSteer(session.id, 'original-key')).toBe('unconfirmed')
  expect(submit).not.toHaveBeenCalled()
  expect(rejoin).toHaveBeenCalledExactlyOnceWith(session.control, original.ref)
  expect(useAppStore.getState().agentSteerQueues[session.id]![0]!.operationId).toBe('original-key')
})
it('reads an old-Run unknown operation using its frozen control without replay or rebinding', async () => {
  useAppStore.setState({
    sessions: [session],
    agentSteerQueues: {},
    agentSteerInFlight: {},
    agentSteerInFlightPhase: {},
  } as never)
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  expect(
    useAppStore
      .getState()
      .enqueueAgentSteer(session.id, 'original unknown', undefined, 'unknown-key', 'manual', undefined, {
        execution: 'immediate',
      }),
  ).toBe(true)
  const wait = waiting('unknown-key')
  const original = { ...wait, status: 'unknown' as const, observation: 'closed' as const,
    control: { ref: wait.ref, state: 'dispatch-authorized' as const, gateId: 'unknown-input-gate', at: wait.control.at } }
  useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: { type: 'agent-input', receipt: original } })
  useAppStore.setState({
    sessions: [{ ...session, control: { ...session.control, run: { runId: 'later-run' } } }],
    timelines: {
      [session.id]: {
        agentSessionId: session.id,
        items: [{ id: 'prompt:unknown-key', kind: 'user_message', agentSessionId: session.id, status: 'complete' }],
      },
    },
  } as never)
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(original)
  const submit = vi.spyOn(api.sessions, 'submitPrompt'),
    rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting')
  expect(await useAppStore.getState().sendQueuedAgentSteer(session.id, 'unknown-key')).toBe('unconfirmed')
  expect(inspect).toHaveBeenCalledExactlyOnceWith(session.control, original.key, true)
  expect(submit).not.toHaveBeenCalled()
  expect(rejoin).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentSteerQueues[session.id]![0]!).toMatchObject({
    operationId: 'unknown-key',
    runId: 'review-run',
    inputReceipt: original,
  })
})
it('keeps the captured Core input usable after the actual Composer loses its presentation Session', async () => {
  useAppStore.setState({
    sessions: [session],
    agentSteerQueues: {},
    agentSteerInFlight: {},
    agentSteerInFlightPhase: {},
    agentComposerDrafts: { [session.id]: 'retained input' },
  } as never)
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
  const failure = Object.assign(new Error('Original writer unavailable'), {
    code: 'AGENT_PROMPT_PREPARATION_FAILED',
    cause: new Error('Original transport cause'),
  })
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValue(failure)
  const reports = vi.spyOn(api.sessions, 'recordDeliveryFailure').mockImplementation(async (record) => ({
    logId: record.logId,
    availability: 'found',
    record,
    persistence: 'confirmed',
    issue: null,
  }))
  await dom.render(createElement(AgentSessionComposer, { sessionId: session.id }))
  let removed = false
  const unsubscribe = useAppStore.subscribe((state) => {
    if (!removed && state.agentSteerQueues[session.id]?.length) {
      removed = true
      useAppStore.setState({ sessions: [] })
    }
  })
  try {
    const input = dom.container.querySelector<HTMLElement>('[contenteditable="true"]')!
    expect(input.textContent).toBe('retained input')
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }),
      )
      await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues[session.id]?.[0]?.logId).toBeDefined())
      await vi.waitFor(() => expect(useAppStore.getState().agentSteerInFlight[session.id]).toBeUndefined())
    })
  } finally {
    unsubscribe()
  }
  const original = useAppStore.getState().agentSteerQueues[session.id]![0]!
  expect(removed).toBe(true)
  expect(useAppStore.getState().sessions).toEqual([])
  expect(submit).toHaveBeenCalledOnce()
  const [route, text, id, binding, choice, authorHuman, ...context] = submit.mock.calls[0]!
  expect([route, text, id, binding, choice, authorHuman]).toEqual([
    session.control, 'retained input', original.operationId,
    { expectedRun: session.control.run, admissionIntent: { kind: 'manual-actor' } }, { execution: 'immediate' }, true,
  ])
  expect(context.filter(value => value !== undefined)).toEqual([])
  expect(reports).toHaveBeenCalledOnce()
  expect(reports.mock.calls[0]![0]).toMatchObject({
    operationId: original.operationId,
    hostId: 'local',
    stage: 'core-submit',
    error: {
      code: failure.code,
      message: failure.message,
      cause: { message: 'Original transport cause' },
    },
  })
  const unknown = { ...waiting(original.operationId), status: 'unknown' as const }
  inspect.mockResolvedValue(unknown)
  const rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting')
  let result: string | undefined
  await act(async () => {
    result = await useAppStore.getState().sendQueuedAgentSteer(session.id, original.operationId)
  })
  expect(result).toBe('unconfirmed')
  expect(inspect).toHaveBeenLastCalledWith(session.control, unknown.key)
  expect(submit).toHaveBeenCalledOnce()
  expect(rejoin).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentSteerQueues[session.id]![0]).toMatchObject({
    operationId: original.operationId,
    inputReceipt: unknown,
  })
})

function admitted(original: ReturnType<typeof waiting>) {
  return { ...original, status: 'admitted' as const, observation: 'closed' as const,
    control: { ...original.control, state: 'dispatch-authorized' as const, gateId: 'saved-gate' } }
}

function ownedInput() {
  const original = waiting('original-owned')
  const entry = { operationId: original.key.submissionId, text: 'original text', promptCondition: null,
    directInputBinding: { expectedRun: session.control.run, admissionIntent: { kind: 'session-conversation' as const } },
    directInputControl: session.control, runId: session.control.run.runId, status: 'deferred' as const,
    inputIntakeStarted: true as const, inputReceipt: original }
  useAppStore.setState({ sessions: [session], agentSteerQueues: { [session.id]: [entry] },
    agentSteerInFlight: {}, agentSteerInFlightPhase: {} })
  const current = () => useAppStore.getState().agentSteerQueues[session.id]?.[0]
  const publish = (receipt: ReturnType<typeof waiting> | ReturnType<typeof admitted>, hostId: string = session.hostId) =>
    useAppStore.getState().applyEvent({ type: 'core', hostId, event: { type: 'agent-input', receipt } })
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  const rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting').mockResolvedValue(original)
  const inspect = vi.spyOn(api.sessions, 'inspectInput')
  return { original, entry, current, publish, submit, rejoin, inspect }
}

it('offers an explicit wake for the exact owned wait and never reopens a delivered original', async () => {
  const h = ownedInput()
  h.inspect.mockResolvedValueOnce(h.original).mockResolvedValueOnce(admitted(h.original))
  await dom.render(createElement(AgentSessionComposer, { sessionId: session.id }))
  const button = '.composer-pending__send[aria-label="接回原等待"]'
  await act(async () => document.querySelector<HTMLButtonElement>(button)!.click())
  expect(h.rejoin).toHaveBeenCalledExactlyOnceWith(session.control, h.original.ref, 'wake-only')
  await act(async () => document.querySelector<HTMLButtonElement>(button)!.click())
  expect(h.rejoin).toHaveBeenCalledTimes(1)
  expect(h.submit).not.toHaveBeenCalled()
  expect(document.querySelector(button)).toBeNull()
})

it('coalesces a click during the same in-flight save into one wake of that saved original', async () => {
  useAppStore.setState({ sessions: [session], agentSteerQueues: {}, agentSteerInFlight: {}, agentSteerInFlightPhase: {} })
  const store = useAppStore.getState(), original = waiting('during-save')
  const read = deferred<typeof original>()
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(() => read.promise)
  const wake = vi.spyOn(api.sessions, 'rejoinInputWaiting').mockResolvedValue(original)
  store.enqueueAgentSteer(session.id, 'body', undefined, original.key.submissionId, 'manual', undefined, { execution: 'immediate' })
  const send = () => store.sendQueuedAgentSteer(session.id, original.key.submissionId)
  const first = send()
  await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
  const clicks = [send(), send()]
  read.resolve(original)
  await Promise.all([first, ...clicks])
  expect(submit).toHaveBeenCalledOnce()
  expect(wake).toHaveBeenCalledExactlyOnceWith(session.control, original.ref, 'wake-only')
})

it.each(['timer', 'peer'] as const)('repairs a missing accepted receipt via %s without waking or replaying a visible owned wait', async via => {
  const h = ownedInput()
  const read = deferred<ReturnType<typeof admitted>>()
  h.inspect.mockImplementation(() => read.promise)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await dom.render(createElement(AgentSessionComposer, { sessionId: session.id }))
  const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
  const peer = admitted(waiting('another-message'))
  h.publish(peer, 'other-host')
  await tick(500)
  expect(h.inspect).not.toHaveBeenCalled()
  if (via === 'peer') for (let i = 0; i < 10; i++) h.publish(peer)
  await tick(via === 'peer' ? 1_000 : 16_000)
  expect(h.inspect).toHaveBeenCalledExactlyOnceWith(session.control, h.original.key)
  await tick(90_000)
  expect(h.inspect).toHaveBeenCalledTimes(1)
  await act(async () => { read.resolve(admitted(h.original)) })
  expect(h.current()?.inputReceipt?.status).toBe('admitted')
  await act(async () => h.publish(h.original))
  expect(h.current()?.inputReceipt?.status).toBe('admitted')
  await tick(90_000)
  expect(h.inspect).toHaveBeenCalledTimes(1)
  expect(h.submit).not.toHaveBeenCalled()
  expect(h.rejoin).not.toHaveBeenCalled()
})


it('reads through an intermediate unknown claim without rejoining or resubmitting it', async () => {
  const h = ownedInput()
  const done = admitted(h.original)
  h.inspect.mockResolvedValueOnce({ ...done, status: 'unknown' }).mockResolvedValueOnce(done)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await dom.render(createElement(AgentSessionComposer, { sessionId: session.id }))
  const tick = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(15_000) }) }
  await tick()
  expect(h.current()?.inputReceipt?.status).toBe('unknown')
  await tick()
  expect(h.current()?.inputReceipt?.status).toBe('admitted')
  expect(h.inspect).toHaveBeenCalledTimes(2)
  expect(h.rejoin).not.toHaveBeenCalled()
  expect(h.submit).not.toHaveBeenCalled()
})

it('isolates a stalled read from another original and retires the visible reader on unmount', async () => {
  const h = ownedInput(), other = waiting('other-pending')
  const slow = deferred<ReturnType<typeof admitted>>()
  useAppStore.setState({ agentSteerQueues: { [session.id]: [h.entry, { ...h.entry,
    operationId: other.key.submissionId, inputReceipt: other }] } })
  h.inspect.mockImplementationOnce(() => slow.promise).mockResolvedValueOnce(admitted(other))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await dom.render(createElement(AgentSessionComposer, { sessionId: session.id }))
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
  expect(h.inspect).toHaveBeenCalledTimes(2)
  const second = useAppStore.getState().agentSteerQueues[session.id]!.find(item => item.operationId === other.key.submissionId)
  expect(second?.inputReceipt?.status).toBe('admitted')
  await dom.render(null)
  await act(async () => { slow.resolve(admitted(h.original)); await vi.advanceTimersByTimeAsync(120_000) })
  expect(h.current()?.inputReceipt?.status).toBe('waiting')
  expect(h.inspect).toHaveBeenCalledTimes(2)
})
