import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { DeviceAuthority } from '../src/device-authority.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { AgentMuxError } from '../src/errors.js'
import type { AgentMuxAgentSessionStore } from '../src/agent-session-store.js'
import { cleanups, fixture } from './helpers/prepared-resume-fixture.js'

function barrier<Value = void>() {
  let resolve!: (value: Value) => void
  const promise = new Promise<Value>(accept => { resolve = accept })
  return { promise, resolve }
}

async function authorizedRecovery(delivery: 'positional-argv' | 'post-launch-only', recheckMaxAttempts = 0) {
  const sample = await fixture(delivery)
  const { client, previous, request, root } = sample
  const devices = await DeviceAuthority.open(join(root, 'devices.json'))
  const publicKey = Buffer.alloc(32, 42).toString('base64')
  const device = await devices.authorizeKey(publicKey)
  const principal = { kind: 'device' as const, id: `${devices.hostId}:${device.deviceId}` }
  const assertCurrent = vi.fn(() => devices.assertCurrentKey(device, publicKey))
  const observation = new AbortController()
  const wire = { agentSessionId: previous.agentSessionId, expectedRun: previous.run, operationId: request.operationId,
    trigger: 'input' as const, args: request.args!, policy: { recheckMaxAttempts, recheckIntervalMs: 400 },
    input: { submissionId: 'original-question', prompt: 'One original question', authorHuman: true } }
  let sourceDevice = devices.operationSource(principal)!
  const intent = { ...wire, input: { ...wire.input, sourceDevice } }
  const fence = { runtimeId: 'continuity-runtime', ownerInstanceId: 'continuity-owner' }
  const hosted = new AgentMuxHostedRuntimeService(client, null, () => ({ ...fence, protocolVersion: 2,
    processId: process.pid, ctxmux: client.runtimeIdentity(), availability: 'connected' }))
  cleanups.push(async () => { await hosted.dispose(); devices.close(); await devices.flush() })
  const invocation = { consumerId: 'original-reader', fence, invocation: { method: 'ensureAgentContinuity', args: [wire] } }
  const invoke = () => hosted.call('runtime.invoke', invocation, { principal, signal: observation.signal, assertCurrent, sourceDevice })
  const resume = (original = request) => hosted.call('runtime.invoke', { ...invocation, invocation: { method: 'resumeAgent', args: [original] } },
    { principal, signal: observation.signal, assertCurrent, sourceDevice })
  const rename = async () => {
    await devices.hello(device.deviceId, 'Renamed device')
    sourceDevice = devices.operationSource(principal)!
    expect(sourceDevice).toEqual({ ...intent.input.sourceDevice, name: 'Renamed device' })
  }
  const resumeFromAnotherDevice = async () => {
    const key = Buffer.alloc(32, 43).toString('base64')
    const other = await devices.authorizeKey(key)
    await devices.hello(other.deviceId, sourceDevice.name)
    const otherPrincipal = { kind: 'device' as const, id: `${devices.hostId}:${other.deviceId}` }
    return hosted.call('runtime.invoke', { ...invocation, invocation: { method: 'resumeAgent', args: [request] } },
      { principal: otherPrincipal, sourceDevice: devices.operationSource(otherPrincipal)!, assertCurrent: () => devices.assertCurrentKey(other, key) })
  }
  const user = { kind: 'user' as const, id: 'local-user' }
  const localSource = devices.operationSource(user)!
  const local = () => hosted.call('runtime.invoke', invocation, { principal: user, sourceDevice: localSource })
  const revoke = () => devices.revoke(device.deviceId)
  const read = async () => (await sample.store.readMetadata(previous.agentSessionId))?.continuityOperations?.[intent.operationId]
  const afterPreparation = (change: () => Promise<unknown> | void) => {
    const store: AgentMuxAgentSessionStore = sample.store
    const prepare = store.prepareResume.bind(store)
    vi.spyOn(store, 'prepareResume').mockImplementationOnce(async (...args) => {
      const saved = await prepare(...args)
      await change()
      return saved
    })
  }
  return { ...sample, observation, intent, invoke, resume, rename, resumeFromAnotherDevice, revoke, assertCurrent, read, afterPreparation, local, localSource }
}

it('rejects a revoked Hosted recovery input before taking ownership and keeps independent manual recovery', async () => {
  const sample = await authorizedRecovery('positional-argv')
  await sample.revoke()
  await expect(sample.invoke()).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(sample.start).not.toHaveBeenCalled()
  expect(await sample.read()).toBeUndefined()
  const { agentSessionId, expectedRun, args } = sample.intent
  const restored = await sample.client.ensureAgentContinuity({ agentSessionId, expectedRun, args,
    operationId: 'independent-manual', trigger: 'manual' })
  expect(restored).toMatchObject({ kind: 'resumed', session: { nativeHandle: sample.previous.nativeHandle } })
  sample.noReplacement()
})

it('cancels an unresolved author read before admission without retaining a late Start', async () => {
  const sample = await authorizedRecovery('positional-argv')
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  sample.assertCurrent.mockImplementationOnce(() => delayed)
  const operation = sample.invoke()
  try {
    await vi.waitFor(() => expect(sample.assertCurrent).toHaveBeenCalledOnce())
    const cancelled = new AgentMuxError('Device reader closed before admission', 'CONTROL_CANCELLED')
    sample.observation.abort(cancelled)
    await expect(operation).rejects.toMatchObject({ code: cancelled.code })
  } finally { release() }
  expect(await sample.read()).toBeUndefined()
  expect(sample.start).not.toHaveBeenCalled()
})

it.each(['reader-closed', 'revoked', 'cold'])('rechecks an admitted Hosted input after a failed Run observation with its author %s', async mode => {
  const sample = await authorizedRecovery('positional-argv', 2)
  vi.spyOn(sample.inner.kernel, 'status').mockRejectedValueOnce(new AgentMuxError('First status unavailable', 'CONTROL_UNAVAILABLE'))
  await expect(sample.invoke()).resolves.toMatchObject({ value: { kind: 'pending', reason: 'runtime-unverified', nextActionAt: expect.any(Number) } })
  expect(sample.start).not.toHaveBeenCalled()
  const checks = sample.assertCurrent.mock.calls.length
  if (mode === 'revoked') await sample.revoke()
  if (mode === 'reader-closed') {
    sample.observation.abort()
    sample.inner.recovery.restore([await sample.store.readMetadata(sample.previous.agentSessionId)])
  }
  if (mode === 'cold') await sample.client.dispose()
  const owner = mode === 'cold' ? await sample.reader() : sample
  const read = async () => (await owner.store.readMetadata(sample.previous.agentSessionId))?.continuityOperations?.[sample.request.operationId]
  await vi.waitFor(async () => {
    const current = await read()
    expect(current?.kind === 'resumed' || !!current?.errorCode).toBe(true)
  }, { timeout: 5000 })
  const operation = await read()
  expect(operation?.launchInput).toMatchObject({ input: sample.intent.input, authorCheck: 'current' })
  if (mode === 'reader-closed') {
    expect(operation?.launchInput?.state).toBe('launch-carried')
    expect(sample.assertCurrent.mock.calls.length).toBeGreaterThan(checks)
    sample.noReplacement()
  } else {
    expect(operation).toMatchObject({ kind: 'pending', reason: 'input-before-start',
      errorCode: mode === 'cold' ? 'AGENT_INPUT_AUTHORIZATION_REQUIRED' : 'CONTROL_PERMISSION_DENIED' })
    expect(operation?.nextActionAt).toBeUndefined()
    expect(sample.start).not.toHaveBeenCalled()
    expect(owner.start).not.toHaveBeenCalled()
    expect(owner.inputCount()).toBe(0)
    if (mode === 'cold') {
      expect(sample.assertCurrent).toHaveBeenCalledTimes(checks)
      expect(operation?.error).toMatch(/rejoin/i)
      await owner.client.ensureAgentContinuity(sample.intent, { assertCurrent: sample.assertCurrent })
      sample.noReplacement()
    } else expect(sample.assertCurrent.mock.calls.length).toBeGreaterThan(checks)
  }
})

it.each(['direct', 'before-admission', 'after-admission', 'during-recheck', 'during-last-recheck'] as const)(
  'keeps the scheduled recovery when a different request loses authority at %s', async stage => {
  const overlapping = stage === 'during-recheck' || stage === 'during-last-recheck'
  const sample = await authorizedRecovery('positional-argv', stage === 'during-last-recheck' ? 1 : 2)
  const other = stage === 'direct' ? undefined : await sample.reader()
  const { agentSessionId, operationId } = sample.intent
  const supervisor = sample.inner.recovery.continuitySupervisor
  const timer: { at(id: string, operation: string, deadline: number, execute: () => void): void } = supervisor
  const schedule = timer.at.bind(timer)
  let due = barrier<() => void>()
  vi.spyOn(timer, 'at').mockImplementation((id, operation, deadline, execute) =>
    schedule(id, operation, deadline, () => due.resolve(execute)))
  const runRecheck = async () => {
    const execute = await due.promise
    due = barrier<() => void>()
    execute()
    await supervisor.serialize(agentSessionId, async () => {})
  }
  vi.spyOn(sample.inner.kernel, 'status').mockRejectedValueOnce(new AgentMuxError('First status unavailable', 'CONTROL_UNAVAILABLE'))
  await expect(sample.local()).resolves.toMatchObject({ value: { kind: 'pending', reason: 'runtime-unverified' } })
  const waiting = await sample.read()
  expect(waiting).toMatchObject({ operationId, nextActionAt: expect.any(Number), launchInput: { authorCheck: 'local' } })
  const direct = { ...sample.request, operationId: 'revoked-request' }
  if (!other) {
    sample.afterPreparation(sample.revoke)
    await expect(sample.resume(direct)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  } else {
    const verify = sample.assertCurrent.getMockImplementation()!
    let checks = 0
    if (stage === 'after-admission' || overlapping) {
      const store: AgentMuxAgentSessionStore = other.store
      const prepare = store.prepareResume.bind(store)
      vi.spyOn(store, 'prepareResume').mockImplementationOnce(async (...args) => {
        const saved = await prepare(...args)
        if (overlapping) await runRecheck()
        await sample.revoke()
        return saved
      })
    }
    const result = await other.client.ensureAgentContinuity({ ...sample.intent, operationId: direct.operationId,
      input: { ...sample.intent.input, submissionId: 'other-input', prompt: direct.prompt } }, { assertCurrent: async () => {
        if (stage === 'before-admission' && ++checks === 2) await sample.revoke()
        await verify()
      } })
    expect(result).toMatchObject({ kind: 'pending', reason: 'input-before-start' })
    expect(other.start).not.toHaveBeenCalled()
  }
  const held = await sample.store.readMetadata(agentSessionId)
  const revoked = held?.continuityOperations?.[direct.operationId]
  expect(revoked).toMatchObject({ kind: 'pending', reason: 'input-before-start', errorCode: 'CONTROL_PERMISSION_DENIED',
    launchInput: { state: 'prepared', input: { prompt: direct.prompt } } })
  expect(sample.start).not.toHaveBeenCalled()
  if (overlapping) {
    expect(held?.continuityOperations?.[operationId]).toMatchObject({ operationId, kind: 'pending', reason: 'input-before-start',
      errorCode: 'AGENT_SESSION_BUSY', rechecks: 1, launchInput: waiting?.launchInput })
  } else expect(held?.continuity).toEqual(waiting)
  if (stage === 'during-last-recheck') {
    expect(held?.continuityOperations?.[operationId]?.nextActionAt).toBeUndefined()
    expect(timer.at).toHaveBeenCalledTimes(1)
    await expect(sample.local()).resolves.toMatchObject({ value: { kind: 'resumed' } })
  } else {
    expect(held?.continuity).toMatchObject({ operationId, nextActionAt: expect.any(Number) })
    await runRecheck()
  }
  const restored = await sample.client.readAgentSession(agentSessionId)
  expect(restored?.continuity, restored?.continuity?.reason).toMatchObject({ operationId, kind: 'resumed', newRun: restored?.run,
    launchInput: { state: 'launch-carried', input: { prompt: sample.intent.input.prompt, sourceDevice: sample.localSource } } })
  expect(restored?.continuity?.errorCode).toBeUndefined()
  expect(restored?.continuityOperations?.[direct.operationId]).toEqual(revoked)
  sample.noReplacement()
})

it.each([
  ['CONTROL_PERMISSION_DENIED', 'positional-argv'],
  ['CONTROL_UNAVAILABLE', 'positional-argv'],
  ['CONTROL_UNAVAILABLE', 'post-launch-only']
] as const)('retains a prepared direct request interrupted before Start by %s for %s', async (code, delivery) => {
  const sample = await authorizedRecovery(delivery)
  const { request, previous } = sample
  sample.afterPreparation(async () => {
    if (code === 'CONTROL_PERMISSION_DENIED') await sample.revoke()
    else sample.assertCurrent.mockRejectedValueOnce(new AgentMuxError('Authority temporarily unavailable', code))
  })
  await expect(sample.resume()).rejects.toMatchObject({ code })
  expect(sample.start).not.toHaveBeenCalled()
  expect(await sample.correlation()).toBeUndefined()
  const second = await sample.reader()
  const session = await second.client.readAgentSession(previous.agentSessionId)
  const held = session?.continuityOperations?.[request.operationId]
  expect(held).toMatchObject({ kind: 'pending', reason: 'input-before-start', errorCode: code, previousRun: previous.run,
    nativeTarget: previous.nativeHandle, requestDigest: expect.any(String), evidence: { kind: 'run-ended' },
    launchInput: { state: 'prepared', authorCheck: 'current', launchPlan: { argsDigest: expect.any(String) },
      input: { prompt: request.prompt, agentMuxNote: request.agentMuxNote,
      sourceDevice: sample.intent.input.sourceDevice } } })
  expect(held?.newRun).toBeUndefined()
  expect(held?.launchInput?.key).toBeUndefined()
  expect(held?.launchInput?.receipt).toBeUndefined()
  expect(held?.nextActionAt).toBeUndefined()
  await expect(second.client.ensureAgentContinuity({ agentSessionId: previous.agentSessionId, expectedRun: previous.run,
    operationId: request.operationId, trigger: 'manual' })).resolves.toMatchObject({ kind: 'pending', continuity: held })
  await expect(second.client.resumeAgent(request)).rejects.toMatchObject({ code })
  await expect(second.client.resumeAgent({ ...request, prompt: 'Changed' })).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  expect(second.start).not.toHaveBeenCalled()
  expect(second.inputCount()).toBe(0)
  if (code === 'CONTROL_PERMISSION_DENIED') {
    const manual = await second.client.ensureAgentContinuity({ agentSessionId: previous.agentSessionId, expectedRun: previous.run,
      operationId: 'independent-manual', trigger: 'manual', args: request.args! })
    expect(manual).toMatchObject({ kind: 'resumed', session: { nativeHandle: previous.nativeHandle } })
    expect(await sample.read()).toEqual(held)
  } else {
    await sample.rename()
    await expect(sample.resumeFromAnotherDevice()).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
    await expect(sample.resume()).resolves.toMatchObject({ value: { continuity: { kind: 'resumed',
      launchInput: { state: delivery === 'positional-argv' ? 'launch-carried' : 'terminal-confirmed',
        launchPlan: held!.launchInput!.launchPlan, input: held!.launchInput!.input } } } })
    expect((await sample.read())?.errorCode).toBeUndefined()
    await sample.resume()
  }
  sample.noReplacement(delivery === 'post-launch-only' ? 1 : 0)
})

it('keeps a direct post-launch Run without writing after revocation', async () => {
  const sample = await authorizedRecovery('post-launch-only')
  sample.start.mockImplementationOnce(async (...args: unknown[]) => {
    const run = await sample.nativeStart(...args)
    await sample.revoke()
    return run
  })
  await sample.resume()
  expect((await sample.read())?.launchInput).toMatchObject({ state: 'prepared', authorCheck: 'current',
    input: { sourceDevice: sample.intent.input.sourceDevice } })
  await sample.client.resumeAgent(sample.request)
  sample.noReplacement()
})

it('rejoins a direct post-launch input after device rename and preserves its original display name', async () => {
  const sample = await authorizedRecovery('post-launch-only')
  sample.start.mockImplementationOnce(async (...args: unknown[]) => {
    await sample.nativeStart(...args)
    throw new AgentMuxError('Original Start reply lost', 'CONTROL_UNAVAILABLE')
  })
  await expect(sample.resume()).rejects.toMatchObject({ code: 'AGENT_RESUME_UNCONFIRMED' })
  const recovered = await sample.client.resumeAgent(sample.request)
  expect(recovered.continuity?.launchInput?.state).toBe('prepared')
  expect(recovered.continuity?.errorCode).toBe('AGENT_INPUT_AUTHORIZATION_REQUIRED')
  await sample.rename()
  await expect(sample.resumeFromAnotherDevice()).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  await expect(sample.resume({ ...sample.request, prompt: 'Changed' })).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  sample.noReplacement()
  sample.assertCurrent.mockClear()
  await expect(sample.resume()).resolves.toMatchObject({ value: { run: recovered.run, continuity: { kind: 'resumed',
    launchInput: { state: 'terminal-confirmed', input: { sourceDevice: sample.intent.input.sourceDevice },
      message: { sourceDevice: sample.intent.input.sourceDevice } } } } })
  expect(sample.assertCurrent).toHaveBeenCalled()
  expect((await sample.read())?.errorCode).toBeUndefined()
  await sample.resume()
  sample.noReplacement(1)
})

it('keeps a confirmed post-launch receipt when an unauthorized observer finishes last', async () => {
  const sample = await authorizedRecovery('post-launch-only')
  sample.start.mockImplementationOnce(async (...args: unknown[]) => {
    await sample.nativeStart(...args)
    throw new AgentMuxError('Original Start reply lost', 'CONTROL_UNAVAILABLE')
  })
  await expect(sample.invoke()).resolves.toMatchObject({ value: { kind: 'pending', reason: 'operation-unconfirmed' } })
  const observer = await sample.reader()
  const store: AgentMuxAgentSessionStore = observer.store
  const save = store.compareAndSwapMetadata.bind(store)
  const recorded = barrier(), release = barrier()
  const { agentSessionId, operationId } = sample.intent
  vi.spyOn(store, 'compareAndSwapMetadata').mockImplementation(async (...args) => {
    await save(...args)
    if (args[1]?.continuityOperations?.[operationId]?.errorCode === 'AGENT_INPUT_AUTHORIZATION_REQUIRED') {
      recorded.resolve()
      await release.promise
    }
  })
  const reading = observer.client.ensureAgentContinuity(sample.intent)
  try {
    await Promise.race([recorded.promise, reading.then(() => { throw new Error('Observer did not record missing authority') })])
    const pending = await sample.read()
    expect(pending).toMatchObject({ kind: 'resumed', errorCode: 'AGENT_INPUT_AUTHORIZATION_REQUIRED',
      error: expect.stringMatching(/rejoin/i), launchInput: { state: 'prepared' } })
    sample.noReplacement()
    await expect(sample.invoke()).resolves.toMatchObject({ value: { kind: 'resumed', run: pending!.newRun,
      continuity: { launchInput: { state: 'terminal-confirmed', key: pending!.launchInput!.key } } } })
    const confirmed = await sample.read()
    expect(confirmed?.errorCode).toBeUndefined()
    expect(confirmed?.error).toBeUndefined()
    expect((await sample.client.inspectAgentPromptSubmission(confirmed!.launchInput!.key!))?.admission?.acknowledged).toBe(true)
    release.resolve()
    const late = await reading
    expect(late.continuity?.errorCode).toBeUndefined()
    expect(late.continuity?.error).toBeUndefined()
    expect(late.continuity).toEqual(confirmed)
    expect(late).toMatchObject({ kind: 'resumed', session: { run: confirmed!.newRun, continuity: confirmed } })
    const saved = await store.readMetadata(agentSessionId)
    expect(saved?.continuityOperations?.[operationId]).toEqual(late.continuity)
    expect(saved?.continuity).toEqual(late.continuity)
    const replay = await observer.client.ensureAgentContinuity(sample.intent)
    expect(replay.continuity?.launchInput).toEqual(confirmed?.launchInput)
    expect(replay.continuity?.errorCode).toBeUndefined()
    expect(replay.continuity?.error).toBeUndefined()
    sample.noReplacement(1)
  } finally {
    release.resolve()
    await reading.catch(() => {})
  }
})

it.each(['local', 'device'])('reports a legacy %s direct input with unknown authority while reattaching its healthy Run', async source => {
  const sample = await authorizedRecovery('post-launch-only')
  let runId: string | undefined
  sample.start.mockImplementationOnce(async (...args: unknown[]) => {
    runId = (await sample.nativeStart(...args)).runId
    throw new AgentMuxError('Original Start reply lost', 'CONTROL_UNAVAILABLE')
  })
  const attempt = source === 'device' ? sample.resume() : sample.client.resumeAgent(sample.request)
  await expect(attempt).rejects.toMatchObject({ code: 'AGENT_RESUME_UNCONFIRMED' })
  await sample.client.dispose()
  const database = new DatabaseSync(join(sample.root, 'sessions.sqlite'))
  try {
    const changed = database.prepare(`UPDATE reservations SET json=json_remove(json,
      '$.preparedSession.continuity.launchInput.authorCheck', ?) WHERE id=?`).run(
      `$.preparedSession.continuityOperations."${sample.request.operationId}".launchInput.authorCheck`, sample.previous.agentSessionId)
    expect(changed.changes).toBe(1)
  } finally { database.close() }
  const second = await sample.reader()
  const resumed = await second.client.resumeAgent(sample.request)
  expect(resumed).toMatchObject({ run: { runId }, nativeHandle: sample.previous.nativeHandle,
    continuity: { kind: 'resumed', newRun: { runId }, errorCode: 'AGENT_INPUT_AUTHORIZATION_REQUIRED',
      error: expect.stringMatching(/inspect.*submit/i), launchInput: { state: 'prepared', input: { prompt: sample.request.prompt } } } })
  const launch = resumed.continuity!.launchInput!
  expect(launch.authorCheck).toBeUndefined()
  expect(launch.input.sourceDevice).toEqual(source === 'device' ? sample.intent.input.sourceDevice : undefined)
  expect(await second.client.inspectAgentPromptSubmission(launch.key!)).toBeNull()
  const repeated = await second.client.resumeAgent(sample.request)
  expect(repeated.continuity).toEqual(resumed.continuity)
  expect((await second.store.readMetadata(sample.previous.agentSessionId))?.continuity).toEqual(resumed.continuity)
  sample.noReplacement()
  await sample.write(resumed, second)
})

it('rechecks the original device after preparing the exact launch and retains its input on revocation', async () => {
  const sample = await authorizedRecovery('positional-argv')
  sample.afterPreparation(sample.revoke)
  const response = await sample.invoke()
  expect(sample.start).not.toHaveBeenCalled()
  expect(response).toMatchObject({ value: { kind: 'pending', reason: 'input-before-start' } })
  expect(await sample.read()).toMatchObject({ errorCode: 'CONTROL_PERMISSION_DENIED',
    launchInput: { state: 'prepared', input: sample.intent.input } })
  expect(await sample.correlation()).toBeUndefined()
  const second = await sample.reader()
  await second.client.ensureAgentContinuity(sample.intent)
  expect(second.start).not.toHaveBeenCalled()
  expect((await second.client.readAgentSession(sample.intent.agentSessionId))?.run).toEqual(sample.previous.run)
})

it('a delayed recovery observation cannot turn a missing operation into trusted local intake', async () => {
  const sample = await authorizedRecovery('positional-argv')
  sample.afterPreparation(sample.revoke)
  await sample.invoke()
  const stored = (await sample.store.readMetadata(sample.intent.agentSessionId))!
  const operation = { ...stored.continuity!, nextActionAt: Date.now() }
  expect(operation.launchInput?.authorCheck).toBe('current')
  const observed = { ...stored, continuity: operation, continuityOperations: { [operation.operationId]: operation } }
  await sample.store.compareAndSwapMetadata(stored, { ...observed, continuityOperations: {} })
  const failures: string[] = []
  const unsubscribe = sample.client.onEvent(event => {
    if (event.type === 'agent-error' && event.agentSessionId === sample.intent.agentSessionId) failures.push(event.code)
  })
  try {
    sample.inner.recovery.restore([observed])
    await vi.waitFor(() => expect(failures).toContain('AGENT_CONTINUITY_OBSERVATION_UNCONFIRMED'))
    expect(sample.start).not.toHaveBeenCalled()
    expect(await sample.read()).toBeUndefined()
  } finally { unsubscribe() }
})

it.each(['positional-argv', 'post-launch-only'] as const)('reader closure after admission preserves authorized %s delivery', async delivery => {
  const sample = await authorizedRecovery(delivery)
  sample.afterPreparation(() => sample.observation.abort())
  await sample.invoke()
  expect(await sample.read()).toMatchObject({ kind: 'resumed', launchInput: { input: sample.intent.input,
    state: delivery === 'positional-argv' ? 'launch-carried' : 'terminal-confirmed' } })
  sample.noReplacement(delivery === 'positional-argv' ? 0 : 1)
})

it('keeps the acknowledged Run but cannot send post-launch under revoked or missing authority', async () => {
  const sample = await authorizedRecovery('post-launch-only')
  sample.start.mockImplementationOnce(async (...args: unknown[]) => {
    const run = await sample.nativeStart(...args)
    await sample.revoke()
    return run
  })
  await sample.invoke()
  sample.noReplacement()
  const operation = await sample.read()
  expect(operation).toMatchObject({ kind: 'resumed', launchInput: { state: 'prepared', input: sample.intent.input } })
  expect(await sample.client.inspectAgentPromptSubmission(operation!.launchInput!.key!)).toBeNull()
  const session = (await sample.client.readAgentSession(sample.intent.agentSessionId))!
  await sample.client.ensureAgentContinuity(sample.intent)
  sample.noReplacement()
  await sample.write(session)
})

it('rechecks device authority between the durable post-launch claim and the actual terminal input', async () => {
  const sample = await authorizedRecovery('post-launch-only')
  const accepted = sample.inner.recordAcceptedInput.bind(sample.inner)
  const claim = vi.spyOn(sample.inner, 'recordAcceptedInput').mockImplementationOnce(async (...args) => {
    await accepted(...args)
    await sample.revoke()
  })
  await sample.invoke()
  expect(claim).toHaveBeenCalledOnce()
  sample.noReplacement()
  const operation = await sample.read()
  expect(operation).toMatchObject({ kind: 'resumed', launchInput: { state: 'unknown', input: sample.intent.input } })
  const claimRecord = await sample.client.inspectAgentPromptSubmission(operation!.launchInput!.key!)
  expect(claimRecord?.admission?.acknowledged).not.toBe(true)
  expect(claimRecord?.admission?.inputKey).toEqual(operation!.launchInput!.key)
  await sample.client.ensureAgentContinuity(sample.intent)
  sample.noReplacement()
})

it.each(['positional-argv', 'post-launch-only'] as const)('preserves trusted local %s recovery with device attribution across a cold read', async delivery => {
  const sample = await authorizedRecovery(delivery)
  const sourceDevice = sample.localSource
  const request = { ...sample.intent, input: { ...sample.intent.input, sourceDevice } }
  sample.start.mockImplementationOnce(async (...args: unknown[]) => {
    await sample.nativeStart(...args)
    throw new AgentMuxError('Local Start reply lost', 'CONTROL_UNAVAILABLE')
  })
  await expect(sample.local()).resolves.toMatchObject({ value: { kind: 'pending', reason: 'operation-unconfirmed' } })
  await sample.client.dispose()
  const second = await sample.reader()
  const restored = await second.client.ensureAgentContinuity(request)
  expect(restored).toMatchObject({ kind: 'resumed', continuity: { launchInput: { input: request.input, authorCheck: 'local',
    message: { sourceDevice }, state: delivery === 'positional-argv' ? 'launch-carried' : 'terminal-confirmed' } } })
  sample.noReplacement(delivery === 'positional-argv' ? 0 : 1)
})

it('rejoins an unattempted launch only with fresh authority for its frozen input', async () => {
  const sample = await authorizedRecovery('positional-argv')
  sample.afterPreparation(() => {
    sample.assertCurrent.mockRejectedValueOnce(new AgentMuxError('Authority temporarily unavailable', 'CONTROL_UNAVAILABLE'))
  })
  await expect(sample.invoke()).resolves.toMatchObject({ value: { kind: 'pending', reason: 'input-before-start' } })
  expect(sample.start).not.toHaveBeenCalled()
  const { input, ...request } = sample.intent
  await sample.client.ensureAgentContinuity({ ...request, trigger: 'manual' }, { assertCurrent: sample.assertCurrent })
  await expect(sample.local()).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  await expect(sample.client.ensureAgentContinuity({ ...request, input: { ...input, prompt: 'Another question' } },
    { assertCurrent: sample.assertCurrent })).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  expect(sample.start).not.toHaveBeenCalled()
  await sample.rename()
  await sample.invoke()
  expect(await sample.read()).toMatchObject({ kind: 'resumed', launchInput: { state: 'launch-carried', input,
    message: { sourceDevice: input.sourceDevice } } })
  await sample.invoke()
  sample.noReplacement()
})

it.each(['positional-argv', 'post-launch-only'] as const)('cold %s reconciliation only observes the original Start without a live author', async delivery => {
  const sample = await authorizedRecovery(delivery)
  sample.start.mockImplementationOnce(async (...args: unknown[]) => {
    await sample.nativeStart(...args)
    throw new AgentMuxError('Original Start reply lost', 'CONTROL_UNAVAILABLE')
  })
  await expect(sample.invoke()).resolves.toMatchObject({ value: { kind: 'pending', reason: 'operation-unconfirmed' } })
  await sample.client.dispose()
  const second = await sample.reader()
  const observed = await second.client.ensureAgentContinuity(sample.intent)
  expect(observed).toMatchObject({ kind: 'resumed', continuity: { launchInput: {
    state: delivery === 'positional-argv' ? 'launch-carried' : 'prepared' } } })
  sample.noReplacement()
  if (delivery === 'post-launch-only') expect(observed.continuity?.errorCode).toBe('AGENT_INPUT_AUTHORIZATION_REQUIRED')
  const authorized = await second.client.ensureAgentContinuity(sample.intent, { assertCurrent: sample.assertCurrent })
  expect(authorized.continuity?.launchInput?.state).toBe(delivery === 'positional-argv' ? 'launch-carried' : 'terminal-confirmed')
  expect(authorized.continuity?.errorCode).toBeUndefined()
  sample.noReplacement(delivery === 'positional-argv' ? 0 : 1)
})
