import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { inputImageMembership, inputImagesMatchNative, type AgentInputResourceOwner } from '../src/agent-input-resource.js'
import { DEFAULT_AGENT_CONTINUITY_POLICY } from '../src/agent-session-recovery/continuity-contract.js'
import { originalInputCanRejoin, originalInputUnavailableImage, projectInputReceipt } from '../src/input-receipt-projection.js'
import { fileUploadRevision } from '../src/public-rpc-files.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import type { AgentMuxStoredAgentSession } from '../src/types.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const dataBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
const bytes = Buffer.from(dataBase64, 'base64')
const prompt = '@file.png hello', bodyRevision = fileUploadRevision(Buffer.from(prompt))
const principal = { principal: { kind: 'user' as const, id: 'reader' } }
const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); vi.restoreAllMocks() })

function resume(previous: AgentMuxStoredAgentSession, runId: string): AgentMuxStoredAgentSession {
  if (previous.nativeHandle?.kind !== 'provider') throw new Error('Fixture requires a provider session')
  const operation = { operationId: 'resume-' + runId, agentSessionId: previous.agentSessionId, trigger: 'input' as const,
    policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY, continuationEnabled: false }, previousRun: previous.run,
    newRun: { runId }, nativeTarget: previous.nativeHandle, admittedAt: 1, observedAt: 1, rechecks: 0, kind: 'resumed' as const,
    reason: 'run-ended', evidence: { kind: 'run-ended' as const, state: 'exited' as const, observedAt: 1 } }
  return { ...previous, run: operation.newRun, retiredRuns: [...previous.retiredRuns, previous.run],
    nativeBinding: { source: 'semantic-resume-target', run: operation.newRun, observedAt: 1 }, continuity: operation,
    continuityOperations: { ...previous.continuityOperations, [operation.operationId]: operation } }
}

// Real Core Store, input journal, public control service and PTY coordinator. Only
// the immutable Host resource and the Runtime writer are deterministic ports.
async function fixture() {
  const agentSessionId = 'recipient'
  const inspect = vi.fn<AgentInputResourceOwner['inspect']>(async identity => ({ ...identity, status: 'uploaded', path: '/fixture/selection.png' }))
  const read = vi.fn<AgentInputResourceOwner['read']>(async identity => ({ ...identity, dataBase64 }))
  const h = await rpcOwnerFixture([agentSessionId], undefined, root => ({
    nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'original-native', transcriptPath: join(root, 'original.jsonl') }
  }), () => ({ inputResources: { inspect, read } }))
  cleanup.push(h.close)
  const original = (await h.store.readMetadata(agentSessionId))!, current = resume(original, 'resumed')
  const install = async (session: AgentMuxStoredAgentSession) => {
    await h.store.compareAndSwap((await h.store.readMetadata(agentSessionId))!, session)
    await h.inner.registry.load('local')
  }
  await install(current)
  vi.spyOn(h.client.providers.get('codex'), 'planPromptInput').mockImplementation(text => ({ kind: 'single-phase', data: text + '\r' }))
  const upload = { hostId: 'local', agentSessionId, expectedRun: original.run, operationId: 'original-upload', name: 'image.png',
    mimeType: 'image/png', byteLength: bytes.length, revision: fileUploadRevision(bytes) }
  const image = { start: 0, end: 9, upload, bodyRevision }
  const input = { agentSessionId, expectedRun: current.run, operationId: 'original-input', prompt, inputImages: [image],
    admissionIntent: { kind: 'manual-actor' as const }, execution: 'immediate' as const, authorHuman: true, sourceChannel: 'message-tool' as const }
  const key = { kind: 'prompt' as const, agentSessionId, expectedRun: input.expectedRun, submissionId: input.operationId }
  const rpc = new AgentMuxRpcService({ coreClients: h.coreClients })
  const resource = () => rpc.call('agent.input.resource', { key, index: 0, revision: upload.revision, maxBytes: bytes.length }, principal)
  const settled = async () => {
    await Reflect.get(h.client, 'inputWaitingRecipients').waitForIdle()
    return (await h.client.inspectAgentInput({ key }))!
  }
  return { ...h, input, image, key, current, install, resource, rpc, settled, inspect, read, writes: h.inner.kernel.input }
}

it('rejoins the saved image failure when the missing resume proof returns, including simultaneous clicks', async () => {
  const h = await fixture()
  const unconfirmed = { ...h.current }
  delete unconfirmed.continuity; delete unconfirmed.continuityOperations
  await h.install(unconfirmed)
  await h.client.submitAgentPrompt(h.input)
  const waiting = await h.settled()
  expect(waiting).toMatchObject({ status: 'waiting', persistence: 'confirmed', admission: null, observation: 'rejoin-needed' })
  expect(originalInputUnavailableImage(waiting)).toBe(1)
  // An initial snapshot can arrive after the event, even in the same clock tick.
  const initial = structuredClone(waiting)
  delete initial.control.waiting
  delete initial.continuation
  initial.observation = 'owned'
  for (const persistence of ['confirmed', 'observed'] as const) {
    const late = { ...initial, persistence }
    const gap = { ...late, status: 'unknown' as const, admissionFailure: { name: 'Error', message: 'Claim unreadable' } }
    for (const snapshot of [late, gap]) {
      const visible = projectInputReceipt(waiting, snapshot)
      expect(originalInputUnavailableImage(visible)).toBe(1)
      expect(originalInputCanRejoin(visible)).toBe(true)
    }
  }
  expect(await h.resource()).toMatchObject({ status: 'unavailable' })
  expect(h.inspect).not.toHaveBeenCalled()
  expect(h.read).not.toHaveBeenCalled()
  expect(h.writes).not.toHaveBeenCalled()

  await h.install(h.current)
  expect(await h.resource()).toMatchObject({ status: 'available', dataBase64 })
  const wake = () => h.rpc.call('agent.input.rejoin', { ref: waiting.ref, scope: 'wake-only' }, principal)
  await Promise.all([wake(), wake()])
  const sent = await h.settled()
  expect(sent).toMatchObject({ status: 'terminal-confirmed', key: h.key, ref: waiting.ref })
  expect(originalInputUnavailableImage(sent)).toBeUndefined()
  await wake(); await h.settled()
  expect(h.inspect).toHaveBeenCalledWith(h.image.upload)
  expect(h.writes).toHaveBeenCalledExactlyOnceWith('resumed', expect.objectContaining({ data: expect.stringContaining('/fixture/selection.png') }))
  expect((await h.client.readAgentInputMailbox({ agentSessionId: 'recipient' })).items).toHaveLength(1)
})

it.each(['available', 'missing', 'stop'] as const)('honours a wake during an in-flight stale probe exactly once (%s)', async outcome => {
  const h = await fixture()
  let release!: () => void, started!: () => void
  const stale = new Promise<void>(resolve => { release = resolve })
  const probing = new Promise<void>(resolve => { started = resolve })
  h.inspect.mockImplementationOnce(async identity => {
    started()
    await stale
    return { ...identity, status: 'missing' }
  })
  if (outcome === 'missing') h.inspect.mockImplementation(async identity => ({ ...identity, status: 'missing' }))
  await h.client.submitAgentPrompt(h.input)
  await probing
  try {
    const { ref } = (await h.client.inspectAgentInput({ key: h.key }))!
    const wake = () => h.rpc.call('agent.input.rejoin', { ref, scope: 'wake-only' }, principal)
    await Promise.all([wake(), wake()])
    if (outcome === 'stop') await h.rpc.call('agent.input.stop', { ref, cancelOperationId: 'stop-active' }, principal)
  } finally { release() }
  const receipt = await h.settled()
  expect(receipt.status).toBe(outcome === 'stop' ? 'stopped' : outcome === 'available' ? 'terminal-confirmed' : 'waiting')
  if (outcome === 'missing') expect(receipt.observation).toBe('rejoin-needed')
  expect(h.inspect).toHaveBeenCalledTimes(outcome === 'stop' ? 1 : 2)
  expect(h.writes).toHaveBeenCalledTimes(outcome === 'available' ? 1 : 0)
})

it('a stale wake cannot undo Stop, while an explicit author restart retains the image', async () => {
  const h = await fixture()
  h.inspect.mockImplementationOnce(async identity => ({ ...identity, status: 'missing' }))
  await h.client.submitAgentPrompt(h.input)
  const { ref } = await h.settled()
  await h.rpc.call('agent.input.stop', { ref, cancelOperationId: 'stop-image' }, principal)
  expect(await h.rpc.call('agent.input.rejoin', { ref, scope: 'wake-only' }, principal)).toMatchObject({ status: 'stopped', ref })
  expect(h.writes).not.toHaveBeenCalled()
  await h.rpc.call('agent.input.rejoin', { ref }, principal)
  expect(await h.settled()).toMatchObject({ status: 'terminal-confirmed', ref: { waitGeneration: ref.waitGeneration + 1 } })
  expect(h.writes).toHaveBeenCalledTimes(1)
})

it('keeps an input saved before restart on its original key while only the delivery moves', async () => {
  const h = await fixture()
  const upload = { ...h.image.upload, expectedRun: h.current.run }
  h.inspect.mockImplementationOnce(async identity => ({ ...identity, status: 'missing' }))
  await h.client.submitAgentPrompt({ ...h.input, inputImages: [{ ...h.image, upload }] })
  const before = await h.settled()
  expect(originalInputUnavailableImage(before)).toBe(1)
  const next = resume((await h.store.readMetadata('recipient'))!, 'second-resume')
  await h.install(next)
  await h.rpc.call('agent.input.rejoin', { ref: before.ref, scope: 'wake-only' }, principal)
  const after = await h.settled()
  expect(after).toMatchObject({ key: h.key, ref: before.ref, status: 'terminal-confirmed',
    control: { deliveryKey: { ...h.key, expectedRun: next.run } } })
  expect(h.inspect).toHaveBeenLastCalledWith(upload)
  expect(h.writes).toHaveBeenCalledExactlyOnceWith(next.run.runId, expect.objectContaining({ data: expect.stringContaining('/fixture/selection.png') }))
  expect(await h.resource()).toMatchObject({ status: 'available', dataBase64 })
})

it('checks the original lineage again when the native source changes during Host I/O', async () => {
  const h = await fixture()
  h.inspect.mockImplementationOnce(async identity => {
    const changed = { ...h.current }
    delete changed.nativeBinding
    await h.install(changed)
    return { ...identity, status: 'uploaded', path: '/fixture/selection.png' }
  })
  await h.client.submitAgentPrompt(h.input)
  expect(await h.settled()).toMatchObject({ admission: null })
  expect(h.inspect).toHaveBeenCalledOnce()
  expect(h.writes).not.toHaveBeenCalled()
})

it('limits old uploads to strict predecessors of the input across multiple resumes', async () => {
  const { image, key, current } = await fixture()
  const later = resume(current, 'later')
  const matches = inputImageMembership(key, later)
  expect(matches(image, prompt)).toBe(true)
  expect(matches({ ...image, upload: { ...image.upload, expectedRun: later.run } }, prompt)).toBe(false)
  expect(matches({ ...image, upload: { ...image.upload, agentSessionId: 'other' } }, prompt)).toBe(false)
  expect(matches(image, prompt + '!')).toBe(false)
  const fork = { ...current.continuity!, operationId: 'fork' }
  expect(inputImageMembership(key, { ...later, continuityOperations: { ...later.continuityOperations, fork } })(image, prompt)).toBe(false)
  const other = { ...current.continuity!, nativeTarget: { ...current.continuity!.nativeTarget!, sessionId: 'foreign' } }
  expect(inputImageMembership(key, { ...later, continuityOperations: { ...later.continuityOperations, [other.operationId]: other } })(image, prompt)).toBe(false)
  expect(inputImagesMatchNative([image], [image.upload], key, 'local', prompt)).toBe(true)
  expect(inputImagesMatchNative([image], [image.upload], key, 'foreign', prompt)).toBe(false)
})

it('freezes the upload and Run before the first SDK await and keeps both across a full disk retry', async () => {
  const h = await fixture(), input = structuredClone(h.input)
  const queue = Reflect.get(h.client, 'messageQueue') as import('../src/agent-global-message-queue.js').DurableAgentMuxMessageQueue
  const first = vi.spyOn(queue, 'savePromptInput').mockImplementationOnce(async () => {
    input.inputImages[0]!.upload.operationId = 'changed-during-retry'
    throw Object.assign(new Error('First append had no space'), { code: 'ENOSPC' })
  })
  const submission = h.client.submitAgentPrompt(input)
  input.inputImages[0]!.upload.expectedRun.runId = 'changed-after-call'
  await submission
  expect((await h.settled()).status).toBe('terminal-confirmed')
  expect(first).toHaveBeenCalledTimes(2)
  expect(first.mock.calls.map(([intent]) => intent.source.kind === 'prompt' && intent.source.inputImages?.[0]?.upload)).toEqual([h.image.upload, h.image.upload])
  expect(h.inspect).toHaveBeenCalledWith(h.image.upload)
  expect(h.writes).toHaveBeenCalledOnce()
  const read = { key: structuredClone(h.key), index: 0, revision: h.image.upload.revision, maxBytes: bytes.length }
  const resource = h.client.readAgentInputResource(read)
  read.key.submissionId = 'different-message'
  expect((await resource).status).toBe('available')
})

it('orders two different recorded waits by their original journal position even if the clock reverses', async () => {
  const h = await fixture()
  const unconfirmed = { ...h.current }
  delete unconfirmed.continuity; delete unconfirmed.continuityOperations
  await h.install(unconfirmed)
  h.inner.connected = false
  await h.client.submitAgentPrompt(h.input)
  const offline = await h.settled()
  expect(offline.control.waiting?.phase).toBe('runtime')
  h.inner.connected = true
  await h.rpc.call('agent.input.rejoin', { ref: offline.ref, scope: 'wake-only' }, principal)
  const missing = await h.settled()
  expect(missing.ref).toEqual(offline.ref)
  expect(missing.controlPosition!.sequence).toBeGreaterThan(offline.controlPosition!.sequence)
  expect(originalInputUnavailableImage(missing)).toBe(1)
  const late = structuredClone(offline)
  late.control.at = missing.control.at + 1
  expect(projectInputReceipt(missing, late)).toEqual(missing)
  expect(projectInputReceipt(late, missing)).toEqual(missing)
  expect(h.writes).not.toHaveBeenCalled()
})

it.each(['fresh', 'stop'] as const)('a manual image rejoin survives a failing observation (%s)', async outcome => {
  const h = await fixture()
  h.inspect.mockImplementationOnce(async identity => ({ ...identity, status: 'missing' }))
  await h.client.submitAgentPrompt(h.input)
  const before = await h.settled(), ref = before.ref
  const click = () => h.rpc.call('agent.input.rejoin', { ref, scope: 'wake-only' }, principal)
  const queue = Reflect.get(h.client, 'messageQueue') as import('../src/agent-global-message-queue.js').DurableAgentMuxMessageQueue
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  h.inspect.mockImplementationOnce(async identity => ({ ...identity, status: 'missing' }))
  vi.spyOn(queue, 'recordInputWaiting').mockImplementationOnce(async () => {
    started.resolve()
    await release.promise
    throw new Error('Failed to record the old observation')
  })
  try {
    await click()
    await started.promise
    expect(originalInputCanRejoin((await h.client.inspectAgentInput({ key: h.key }))!)).toBe(true)
    await Promise.all([click(), click()])
    if (outcome === 'stop') await h.rpc.call('agent.input.stop', { ref, cancelOperationId: 'stop-pending' }, principal)
  } finally { release.resolve() }
  expect(await h.settled()).toMatchObject({ ref, status: outcome === 'stop' ? 'stopped' : 'terminal-confirmed' })
  expect(h.writes).toHaveBeenCalledTimes(outcome === 'stop' ? 0 : 1)
})
