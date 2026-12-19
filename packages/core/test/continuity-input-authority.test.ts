import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { DeviceAuthority } from '../src/device-authority.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { AgentMuxError } from '../src/errors.js'
import type { AgentMuxAgentSessionStore } from '../src/agent-session-store.js'
import { cleanups, fixture } from './helpers/prepared-resume-fixture.js'

async function authorizedRecovery(delivery: 'positional-argv' | 'post-launch-only') {
  const sample = await fixture(delivery)
  const { client, previous, request, root } = sample
  const devices = await DeviceAuthority.open(join(root, 'devices.json'))
  const publicKey = Buffer.alloc(32, 42).toString('base64')
  const device = await devices.authorizeKey(publicKey)
  const principal = { kind: 'device' as const, id: `${devices.hostId}:${device.deviceId}` }
  const assertCurrent = vi.fn(() => devices.assertCurrentKey(device, publicKey))
  const observation = new AbortController()
  const wire = { agentSessionId: previous.agentSessionId, expectedRun: previous.run, operationId: request.operationId,
    trigger: 'input' as const, args: request.args!, policy: { recheckMaxAttempts: 0 },
    input: { submissionId: 'original-question', prompt: 'One original question', authorHuman: true } }
  const sourceDevice = devices.operationSource(principal)!
  const intent = { ...wire, input: { ...wire.input, sourceDevice } }
  const fence = { runtimeId: 'continuity-runtime', ownerInstanceId: 'continuity-owner' }
  const hosted = new AgentMuxHostedRuntimeService(client, null, () => ({ ...fence, protocolVersion: 2,
    processId: process.pid, ctxmux: client.runtimeIdentity(), availability: 'connected' }))
  cleanups.push(async () => { await hosted.dispose(); devices.close(); await devices.flush() })
  const invocation = { consumerId: 'original-reader', fence, invocation: { method: 'ensureAgentContinuity', args: [wire] } }
  const invoke = () => hosted.call('runtime.invoke', invocation, { principal, signal: observation.signal, assertCurrent, sourceDevice })
  const resume = () => hosted.call('runtime.invoke', { ...invocation, invocation: { method: 'resumeAgent', args: [request] } },
    { principal, signal: observation.signal, assertCurrent, sourceDevice })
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
  return { ...sample, observation, intent, invoke, resume, revoke, assertCurrent, read, afterPreparation, local, localSource }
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

it.each(['positional-argv', 'post-launch-only'] as const)('Hosted direct recovery honors current authority for %s', async delivery => {
  const sample = await authorizedRecovery(delivery)
  if (delivery === 'positional-argv') {
    sample.afterPreparation(sample.revoke)
    await expect(sample.resume()).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    expect(sample.start).not.toHaveBeenCalled()
    return
  }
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
  await sample.invoke()
  expect(await sample.read()).toMatchObject({ kind: 'resumed', launchInput: { state: 'launch-carried', input } })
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
  const authorized = await second.client.ensureAgentContinuity(sample.intent, { assertCurrent: sample.assertCurrent })
  expect(authorized.continuity?.launchInput?.state).toBe(delivery === 'positional-argv' ? 'launch-carried' : 'terminal-confirmed')
  sample.noReplacement(delivery === 'positional-argv' ? 0 : 1)
})
