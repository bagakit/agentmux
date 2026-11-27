// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentInputSubmissionReceipt } from '@agentmux/core'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { api } from '../src/renderer/src/lib/api'
import { isAgentInputIntakeWaiting, useAppStore } from '../src/renderer/src/store'
import type { SessionSnapshot } from '../src/shared/contracts'

const initial = useAppStore.getState()
const sessionId = 'test-intake-original-session'
const originalRun = 'test-intake-ended-run'
const newRun = 'test-intake-restored-run'
const originalBody = 'Full original body\n第二行'
const originalNote = 'Preserve the original note'

function agent(runId: string): Extract<SessionSnapshot, { kind: 'agent' }> {
  return {
    id: sessionId, kind: 'agent', providerId: 'synthetic-f1-f2', executorId: 'synthetic-f1-f2', hostId: 'local',
    workspacePath: fixturePath('private-input-intake'), label: 'Original workface', createdAt: 1, updatedAt: 1,
    agentSessionUpdatedAt: 1, promptSubmissionPredecessor: runId === newRun ? 'restored-predecessor' : null,
    processState: 'running', status: { state: 'working', source: 'native-hook', observedAt: 1 }, latestOutputBytes: 0,
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'respond', providerResume: true,
      replyCorrelation: 'none', promptExecution: { immediate: 'native-steer' } },
    control: { kind: 'agent', hostId: 'local', agentSessionId: sessionId, run: { runId } }
  }
}

const selected = () => useAppStore.getState().agentSteerQueues[sessionId]!.find(item => item.operationId === 'selected')!
const send = () => useAppStore.getState().sendQueuedAgentSteer(sessionId, 'selected')

beforeEach(async () => {
  const dispose = await useAppStore.getState().initialize()
  dispose()
  useAppStore.setState(initial, true)
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue()
  vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue()
})

afterEach(async () => {
  const entry = useAppStore.getState().agentSteerQueues[sessionId]?.[0]
  if (entry && isAgentInputIntakeWaiting(sessionId, entry)) await useAppStore.getState().cancelAgentSteerPreparation(sessionId, 'selected')
  useAppStore.setState(initial, true)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function seedOriginalIntake() {
  const session = agent(originalRun)
  useAppStore.setState({ sessions: [session], agentSteerQueues: {}, runtimeEndpointWarnings: [] })
  expect(useAppStore.getState().enqueueAgentSteer(sessionId, originalBody, undefined, 'selected', 'manual', originalNote,
    { execution: 'immediate' })).toBe(true)
  return session
}

function unsavedIntake(transactionOutcome: 'not_committed' | 'unknown' = 'not_committed') {
  return Object.assign(new Error('The original input save needs writable storage.'), {
    code: 'AGENT_INPUT_INTAKE_RETRYABLE', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 },
    storageFailure: { stage: 'append', sqlitePrimaryCode: 13, sqliteExtendedCode: 13, systemErrno: 28, transactionOutcome }
  })
}

function inputWaiting(submissionId = 'selected'): AgentInputSubmissionReceipt {
  const key = { kind: 'prompt' as const, agentSessionId: sessionId, expectedRun: { runId: originalRun }, submissionId }
  const ref = { key, waitGeneration: 1 }
  return { key, ref, status: 'waiting', persistence: 'confirmed', admission: null, observation: 'owned',
    control: { ref, state: 'enabled', at: 1234 } }
}

it('reaches its first save without a separate receipt read and continues the same original intake through repeated pressure', async () => {
  vi.useFakeTimers()
  const session = seedOriginalIntake()
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockRejectedValue(new Error('The independent receipt reader is unavailable.'))
  const submit = vi.mocked(api.sessions.submitPrompt)
  submit.mockRejectedValueOnce(unsavedIntake()).mockRejectedValueOnce(unsavedIntake()).mockResolvedValueOnce(inputWaiting())

  expect(await send()).toBe('unconfirmed')
  expect(isAgentInputIntakeWaiting(sessionId, selected())).toBe(true)
  expect(selected()).toMatchObject({ operationId: 'selected', errorCode: 'AGENT_INPUT_INTAKE_RETRYABLE', status: 'deferred' })
  expect(selected().inputIntakeStarted).toBeUndefined()
  const logId = selected().logId
  expect(logId).toBeTruthy()
  await vi.advanceTimersByTimeAsync(1_100)
  expect(submit).toHaveBeenCalledTimes(2)
  expect(selected().logId).toBe(logId)

  await vi.advanceTimersByTimeAsync(2_100)
  expect(submit).toHaveBeenCalledTimes(3)
  expect(submit.mock.calls[0]?.slice(0, 4)).toEqual([session.control, originalBody, 'selected', selected().directInputBinding])
  const [first, ...retries] = submit.mock.calls
  const continued = [...first!]
  continued[4] = { ...first![4], resumeOriginalSave: true }
  expect(retries).toEqual([continued, continued])
  expect(inspect).not.toHaveBeenCalled()
  expect(selected().inputReceipt).toEqual(inputWaiting())
  expect(isAgentInputIntakeWaiting(sessionId, selected())).toBe(false)
  await vi.advanceTimersByTimeAsync(20_000)
  expect(submit).toHaveBeenCalledTimes(3)
})

it('shares the earliest storage deadline across a burst of exact Session sends', async () => {
  vi.useFakeTimers()
  const timers = vi.spyOn(globalThis, 'setTimeout')
  const sessions = Array.from({ length: 32 }, (_, index) => {
    const target = agent(originalRun), id = sessionId + '-' + index
    return { ...target, id, control: { ...target.control, agentSessionId: id } }
  })
  useAppStore.setState({ sessions, agentSteerQueues: {}, runtimeEndpointWarnings: [] })
  const submit = vi.mocked(api.sessions.submitPrompt), attempts = new Map<string, number>()
  submit.mockImplementation(async (control, _text, operationId) => {
    if (control.kind !== 'agent') throw new Error('Unexpected original target')
    const id = control.agentSessionId, count = (attempts.get(id) ?? 0) + 1
    attempts.set(id, count)
    if (count < 3) throw unsavedIntake()
    const key = { ...inputWaiting(operationId).key, agentSessionId: id }, ref = { key, waitGeneration: 1 }
    return { ...inputWaiting(operationId), key, ref, control: { ref, state: 'enabled', at: 1234 } }
  })
  try {
    for (const target of sessions) expect(useAppStore.getState().enqueueAgentSteer(target.id, originalBody, undefined, 'selected',
      'manual', undefined, { execution: 'immediate' })).toBe(true)
    await Promise.all(sessions.map(target => useAppStore.getState().sendQueuedAgentSteer(target.id, 'selected')))
    expect(timers.mock.calls.filter(([, delay]) => delay === 1000)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(submit).toHaveBeenCalledTimes(sessions.length)
    await useAppStore.getState().cancelAgentSteerPreparation(sessions[0]!.id, 'selected')
    await vi.advanceTimersByTimeAsync(1)
    expect([...attempts.values()]).toEqual([1, ...Array<number>(31).fill(2)])
    expect(timers.mock.calls.filter(([, delay]) => delay === 2000)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2_001)
    expect([...attempts.values()]).toEqual([1, ...Array<number>(31).fill(3)])
  } finally {
    await Promise.all(sessions.map(target => useAppStore.getState().cancelAgentSteerPreparation(target.id, 'selected').catch(() => {})))
  }
})

it('keeps original custody across Host observation loss and never sends to a replacement Run', async () => {
  vi.useFakeTimers()
  seedOriginalIntake()
  const submit = vi.mocked(api.sessions.submitPrompt)
  submit.mockRejectedValueOnce(unsavedIntake())
  expect(await send()).toBe('unconfirmed')
  useAppStore.setState({ runtimeEndpointWarnings: [{ hostId: 'local', step: 'original-connection', code: 'CONTROL_UNAVAILABLE',
    message: 'Original Host unavailable', recovery: 'Restore the original Host', availability: 'unverified' }] })

  await vi.advanceTimersByTimeAsync(5_000)
  expect(submit).toHaveBeenCalledOnce()
  expect(isAgentInputIntakeWaiting(sessionId, selected())).toBe(true)
  useAppStore.setState({ sessions: [agent(newRun)], runtimeEndpointWarnings: [] })
  await vi.advanceTimersByTimeAsync(2_000)
  expect(isAgentInputIntakeWaiting(sessionId, selected())).toBe(false)
  expect(selected()).toMatchObject({ operationId: 'selected', runId: originalRun, text: originalBody, awaitingExplicitSend: true })
  expect(submit).toHaveBeenCalledOnce()
})

it('resumes the held original when its observation returns', async () => {
  vi.useFakeTimers()
  seedOriginalIntake()
  const submit = vi.mocked(api.sessions.submitPrompt)
  submit.mockRejectedValueOnce(unsavedIntake()).mockResolvedValueOnce(inputWaiting())
  expect(await send()).toBe('unconfirmed')
  useAppStore.setState({ sessions: [] })
  await vi.advanceTimersByTimeAsync(2_000)
  expect(submit).toHaveBeenCalledOnce()
  expect(selected().awaitingExplicitSend).toBeUndefined()

  useAppStore.setState({ sessions: [{ ...agent(originalRun), processState: 'interrupted' }] })
  await vi.advanceTimersByTimeAsync(2_000)
  expect(submit).toHaveBeenCalledOnce()
  expect(isAgentInputIntakeWaiting(sessionId, selected())).toBe(true)

  useAppStore.setState({ sessions: [agent(originalRun)] })
  await vi.advanceTimersByTimeAsync(2_000)
  expect(submit).toHaveBeenCalledTimes(2)
  expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]!.map((value, index) =>
    index === 4 ? { ...submit.mock.calls[0]![4], resumeOriginalSave: true } : value))
  expect(selected().inputReceipt).toEqual(inputWaiting())
})

it('an explicit Send can continue the same original before the next scheduled wake', async () => {
  vi.useFakeTimers()
  seedOriginalIntake()
  const submit = vi.mocked(api.sessions.submitPrompt)
  submit.mockRejectedValueOnce(unsavedIntake()).mockResolvedValueOnce(inputWaiting())

  expect(await send()).toBe('unconfirmed')
  expect(await send()).toBe('unconfirmed')
  expect(submit).toHaveBeenCalledTimes(2)
  expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]!.map((value, index) =>
    index === 4 ? { ...submit.mock.calls[0]![4], resumeOriginalSave: true } : value))
  expect(selected().inputReceipt).toEqual(inputWaiting())
  await vi.advanceTimersByTimeAsync(20_000)
  expect(submit).toHaveBeenCalledTimes(2)
})

it('stops only the waiting original and lets an already selected message continue', async () => {
  vi.useFakeTimers()
  const session = seedOriginalIntake()
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
  const submit = vi.mocked(api.sessions.submitPrompt)
  submit.mockRejectedValueOnce(unsavedIntake()).mockResolvedValueOnce(inputWaiting('following'))
  expect(await send()).toBe('unconfirmed')
  const retained = { runId: originalRun, directInputControl: session.control,
    directInputBinding: { expectedRun: session.control.run, admissionIntent: { kind: 'manual-actor' as const } },
    status: 'deferred' as const, awaitingExplicitSend: true as const, promptCondition: null, origin: 'manual' as const }
  useAppStore.setState({ agentSteerQueues: { [sessionId]: [selected(),
    { ...retained, operationId: 'following', text: 'An explicitly selected recovered input' },
    { ...retained, operationId: 'unselected', text: 'An unselected recovered input' }] } })
  expect(await useAppStore.getState().sendQueuedAgentSteer(sessionId, 'following')).toBe('unconfirmed')
  expect(submit).toHaveBeenCalledOnce()
  expect(inspect).not.toHaveBeenCalled()

  const list = () => useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'list-storage-wait',
    operation: 'message.pending.ls', agentSessionId: sessionId })
  const stop = () => useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'stop-storage-wait',
    operation: 'message.pending.stop', agentSessionId: sessionId, pendingId: 'selected' })
  await expect(list()).resolves.toMatchObject({ messages: [{ pendingId: 'selected', storageWait: 'waiting', delivery: 'not-submitted', editable: false },
    { pendingId: 'following', editable: false }, { pendingId: 'unselected', editable: true }] })
  await expect(stop()).resolves.toMatchObject({ changed: true, message: { pendingId: 'selected', storageWait: 'stopped', delivery: 'not-submitted' } })
  await expect(stop()).resolves.toMatchObject({ changed: false, message: { pendingId: 'selected', storageWait: 'stopped' } })
  await vi.advanceTimersByTimeAsync(20_000)
  expect(selected()).toMatchObject({ text: originalBody, awaitingExplicitSend: true, inputIntakeStopped: true, errorCode: 'AGENT_INPUT_INTAKE_RETRYABLE' })
  expect(isAgentInputIntakeWaiting(sessionId, selected())).toBe(false)
  expect(inspect).toHaveBeenCalledExactlyOnceWith(session.control, inputWaiting('following').key)
  expect(submit.mock.calls.map(call => call[2])).toEqual(['selected', 'following'])
})

it('does not report a stopped first-save wait while its retry can still commit', async () => {
  vi.useFakeTimers()
  seedOriginalIntake()
  let resolveRetry!: (receipt: AgentInputSubmissionReceipt) => void
  const submit = vi.mocked(api.sessions.submitPrompt).mockRejectedValueOnce(unsavedIntake()).mockImplementationOnce(() =>
    new Promise(resolve => { resolveRetry = resolve }))
  expect(await send()).toBe('unconfirmed')
  await vi.advanceTimersByTimeAsync(1_100)
  try {
    expect(useAppStore.getState().agentSteerInFlight[sessionId]).toBe('selected')
    await expect(send()).resolves.toBe('unconfirmed')
    expect(submit).toHaveBeenCalledTimes(2)
    expect(selected().awaitingExplicitSend).toBeUndefined()
    const stop = useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'stop-inflight',
      operation: 'message.pending.stop', agentSessionId: sessionId, pendingId: 'selected' })
    await expect(stop).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
    expect(selected().inputIntakeStopped).toBeUndefined()
  } finally {
    resolveRetry(inputWaiting())
    await vi.advanceTimersByTimeAsync(0)
  }
  expect(selected().inputReceipt).toEqual(inputWaiting())
})

it('restores the unsaved original without restoring this producer’s send authority', async () => {
  vi.useFakeTimers()
  const session = seedOriginalIntake()
  const submit = vi.mocked(api.sessions.submitPrompt)
  submit.mockRejectedValueOnce(unsavedIntake()).mockResolvedValueOnce(inputWaiting())
  expect(await send()).toBe('unconfirmed')
  const recorded = structuredClone(selected())
  expect(recorded.awaitingExplicitSend).toBeUndefined()
  expect(await useAppStore.getState().cancelAgentSteerPreparation(sessionId, 'selected')).toBe(true)

  useAppStore.setState(initial, true)
  const persistence = useAppStore.persist.getOptions().storage!
  vi.spyOn(persistence, 'getItem').mockResolvedValue({ state: { agentSteerQueues: { [sessionId]: [recorded] } }, version: 1 })
  await useAppStore.persist.rehydrate()
  const dispose = await useAppStore.getState().initialize()
  dispose()
  useAppStore.setState({ sessions: [session] })
  expect(selected()).toMatchObject({ operationId: 'selected', text: originalBody, awaitingExplicitSend: true })
  expect(isAgentInputIntakeWaiting(sessionId, selected())).toBe(false)
  await useAppStore.getState().flushAgentSteerQueue(sessionId)
  await vi.advanceTimersByTimeAsync(20_000)
  expect(submit).toHaveBeenCalledOnce()

  expect(await send()).toBe('unconfirmed')
  expect(submit).toHaveBeenCalledTimes(2)
  expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0])
  expect(selected().inputReceipt).toEqual(inputWaiting())
})

it('keeps unknown settlement on the original receipt lookup path', async () => {
  vi.useFakeTimers()
  seedOriginalIntake()
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(inputWaiting())
  const submit = vi.mocked(api.sessions.submitPrompt).mockRejectedValueOnce(unsavedIntake('unknown'))
  await expect(send()).rejects.toThrow('The original input save needs writable storage.')
  expect(isAgentInputIntakeWaiting(sessionId, selected())).toBe(false)
  expect(selected()).toMatchObject({ awaitingExplicitSend: true, inputIntakeStarted: true })
  await vi.advanceTimersByTimeAsync(30_000)
  expect(submit).toHaveBeenCalledOnce()

  expect(await send()).toBe('unconfirmed')
  expect(inspect).toHaveBeenCalledOnce()
  expect(submit).toHaveBeenCalledOnce()
})
