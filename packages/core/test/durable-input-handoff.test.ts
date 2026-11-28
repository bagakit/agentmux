import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { connectHostedAgentMux } from '../src/hosted-client.js'
import { withAgentInputClaimLease, type AgentInputClaimLease } from '../src/agent-input-claim-lease.js'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import type { AgentInputSubmissionReceipt } from '../src/agent-input-wait.js'
import { parseAgentInputSubmissionReceipt } from '../src/agent-input-receipt-codec.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { messageJournalIo } from './helpers/message-journal-io.js'

const noSpace = vi.hoisted(() => ({ file: '', failures: 0, blocked: false }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, async open(...args: Parameters<typeof fs.open>) {
    const handle = await fs.open(...args)
    if (args[0] !== noSpace.file) return handle
    return new Proxy(handle, { get(target, key) {
      if (key === 'sync') return async () => {
        if (noSpace.file === args[0]) {
          if (!noSpace.blocked) noSpace.file = ''
          noSpace.failures++
          throw Object.assign(new Error('Private journal sync has no space'), { code: 'ENOSPC' })
        }
        await target.sync()
      }
      const value = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    } })
  } }
})

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { const errors: unknown[] = []; for (const close of cleanup.splice(0).reverse()) try { await close() } catch (error) { errors.push(error) }; vi.restoreAllMocks(); vi.unstubAllEnvs(); if (errors.length) throw new AggregateError(errors) })
afterEach(() => { noSpace.file = ''; noSpace.failures = 0; noSpace.blocked = false })
async function settled(client: unknown) {
  const core = client as { inputWaitingRecipients: Map<string, { pending: Promise<void> }> }
  for (;;) { const entries = [...core.inputWaitingRecipients.values()]; if (!entries.length) return; await Promise.all(entries.map(value => value.pending)) }
}
async function fixture(render = false) {
  const f = await rpcOwnerFixture(['recipient', 'independent']); cleanup.push(f.close)
  const queue = Reflect.get(f.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const provider = Reflect.get(f.client, 'providers').get('codex')
  const plan = render ? { kind: 'render-then-submit' as const, payload: 'Original carrier\n原文', renderedText: 'Original carrier\n原文', submit: '\r' }
    : { kind: 'single-phase' as const, data: 'Original carrier\n原文\r' }
  const planner = vi.spyOn(provider, 'planPromptInput').mockReturnValue(plan)
  const input = { agentSessionId: 'recipient', expectedRun: { runId: 'run-recipient' }, operationId: 'original-handoff', prompt: 'Original carrier\n原文',
    authorHuman: true, execution: 'immediate' as const, admissionIntent: { kind: 'manual-actor' as const } }
  const key = { kind: 'prompt' as const, agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, submissionId: input.operationId }
  const owner = { runtimeId: 'handoff-runtime', ownerInstanceId: 'handoff-owner', protocolVersion: 2 as const, processId: process.pid,
    ctxmux: f.client.runtimeIdentity(), availability: 'connected' as const }
  const service = new AgentMuxHostedRuntimeService(f.client, f.store.path, () => owner); cleanup.push(() => service.dispose())
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'handoff.sock'), coreClients: f.coreClients, hostedRuntime: () => service })
  await server.start(); cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanup.push(() => rpc.dispose())
  const hosted = await connectHostedAgentMux({ rpc }); cleanup.push(() => hosted.dispose())
  return { ...f, queue, plan, planner, input, key, rpc, hosted, server }
}

it('recovers first input storage through the hosted SDK used by Desktop and Mobile', async () => {
  const f = await fixture()
  await f.queue.readJournal()
  const probe = await messageJournalIo()
  cleanup.push(() => probe.close())
  probe.target(join(await realpath(dirname(f.queue.path)), basename(f.queue.path)))
  probe.fault('journal-open')
  await expect(f.hosted.submitAgentPrompt(f.input)).resolves.toMatchObject({ key: f.key, persistence: 'confirmed' })
  expect(probe.stats().failures).toBe(1)
  await settled(f.client)
  await expect(f.hosted.inspectAgentInput({ key: f.key })).resolves.toMatchObject({
    key: f.key, ref: { waitGeneration: 1 }, status: 'terminal-confirmed'
  })
  expect(f.inner.kernel.input).toHaveBeenCalledTimes(1)
})

it('keeps a visible human input out of background capture until its original journal is confirmed', async () => {
  const f = await fixture(), capture = vi.spyOn(f.queue, 'readConversationInput')
  await f.queue.readJournal()
  const save = f.queue.savePromptInput.bind(f.queue)
  vi.spyOn(f.queue, 'savePromptInput').mockImplementationOnce(async (...args) => {
    noSpace.file = f.queue.path; noSpace.blocked = true
    return await save(...args)
  })
  const observed = await f.hosted.submitAgentPrompt(f.input)
  expect(observed).toMatchObject({ persistence: 'observed', key: f.key, status: 'waiting' })
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
  expect(capture).not.toHaveBeenCalled()
  noSpace.file = ''; noSpace.blocked = false
  await vi.waitFor(async () => expect((await f.hosted.inspectAgentInput({ key: f.key }))?.status).toBe('terminal-confirmed'), { timeout: 5000 })
  await vi.waitFor(() => expect(capture).toHaveBeenCalledWith(f.key, expect.any(AbortSignal)), { timeout: 5000 })
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
})

it('keeps a controlled message on its hosted owner after the first durable acknowledgement is unavailable', async () => {
  const f = await fixture()
  await f.queue.readJournal()
  const operationId = 'hosted-original-message', messageId = 'hosted-message'
  const envelope = { schema: 'agentmux.a2a.v1' as const, operationId, messageId, createdAt: Date.now(),
    sender: { kind: 'human' as const, principal: 'local-cli' as const }, recipient: { kind: 'agent-session' as const, agentSessionId: 'recipient' },
    senderSessionId: null, senderRunId: null, recipientSessionId: 'recipient', recipientRunId: f.input.expectedRun.runId,
    threadId: messageId, correlationId: messageId, replyTo: null, workspaceId: null, body: 'Original hosted message' }
  const append = f.queue.append.bind(f.queue)
  vi.spyOn(f.queue, 'append').mockImplementationOnce(async (...args) => {
    noSpace.file = f.queue.path; noSpace.blocked = true
    return await append(...args)
  })
  const result = await f.hosted.submitAgentMessage({ agentSessionId: 'recipient', envelope, execution: 'immediate',
    admissionIntent: { kind: 'manual-actor', expectedRun: f.input.expectedRun } })
  expect(result).toMatchObject({ key: { kind: 'message', messageId }, originalControlOperationId: operationId,
    persistence: 'observed', observation: 'owned', ref: { waitGeneration: 1 } })
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
  await f.hosted.dispose()
  noSpace.file = ''; noSpace.blocked = false
  await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledTimes(1), { interval: 20, timeout: 3_000 })
  expect((await f.rpc.call('agent.input.inspect', { kind: 'message-control', originalControlOperationId: operationId })).input)
    .toMatchObject({ key: { kind: 'message', messageId }, persistence: 'confirmed', status: 'terminal-confirmed' })
  expect((await f.queue.readJournal()).filter(record => record.kind === 'message')).toHaveLength(1)
})

it.each(['sdk', 'hosted', 'cli'] as const)('continues an original frozen PTY gate once through %s without selecting another Provider carrier', async route => {
  const f = await fixture(route === 'hosted')
  const gate = f.queue.authorizeInputDispatch.bind(f.queue)
  vi.spyOn(f.queue, 'authorizeInputDispatch').mockImplementationOnce(async (...args) => { await gate(...args); throw Error('Original gate durable; claim callback never entered') })
  await f.client.submitAgentPrompt(f.input); await settled(f.client)
  const before = (await f.client.inspectAgentInput({ key: f.key }))!
  expect(before).toMatchObject({ status: 'unknown', admission: null, continuation: 'continue-handoff', control: { state: 'dispatch-authorized', handoff: { version: 1, carrier: { kind: 'pty', plan: f.plan } } } })
  expect(parseAgentInputSubmissionReceipt(before)).toEqual(before)
  expect(() => parseAgentInputSubmissionReceipt({ ...before, persistence: 'observed' })).toThrow()
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
  f.planner.mockImplementation(() => { throw Error('A newer Provider must not reselect this original carrier') })
  if (route === 'sdk') await f.client.rejoinAgentInputWaiting({ ref: before.ref })
  else if (route === 'hosted') await f.hosted.rejoinAgentInputWaiting({ ref: before.ref })
  else {
    const params = JSON.stringify({ key: f.key })
    const read = await runCompiledObjectCli(['--endpoint', 'unix:' + f.server.path, 'agent', 'input', 'inspect', '--input', '-'], objectCliEnvironment(f.root), params)
    expect(read.code, read.stdout + read.stderr).toBe(0)
    const original = JSON.parse(read.stdout).result.input
    expect(original).toMatchObject({ continuation: 'continue-handoff', ref: before.ref })
    const cli = await runCompiledObjectCli(['--endpoint', 'unix:' + f.server.path, 'agent', 'input', 'rejoin', '--input', '-'], objectCliEnvironment(f.root), JSON.stringify({ ref: original.ref }))
    expect(cli.code, cli.stdout + cli.stderr).toBe(0)
  }
  await settled(f.client)
  const after = (await f.client.inspectAgentInput({ key: f.key }))!
  expect(after).toMatchObject({ key: before.key, ref: before.ref, status: 'terminal-confirmed', control: before.control })
  expect(after.continuation).toBeUndefined()
  expect((await f.rpc.call('agent.input.inspect', { key: f.key })).input).toEqual(after)
  const calls = (f.inner.kernel.input as ReturnType<typeof vi.fn>).mock.calls
  expect(calls.map(call => call[1].data)).toEqual(f.plan.kind === 'single-phase' ? [f.plan.data] : [f.plan.payload, f.plan.submit])
  await f.client.rejoinAgentInputWaiting({ ref: before.ref }); await settled(f.client)
  expect(f.inner.kernel.input).toHaveBeenCalledTimes(calls.length)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
}, 25_000)

it('reports the committed frozen handoff throughout a journal sync failure and continues it once when storage returns', async () => {
  const f = await fixture()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const gate = f.queue.authorizeInputDispatch.bind(f.queue)
  const firstIntake = Promise.withResolvers<void>()
  vi.spyOn(f.queue, 'authorizeInputDispatch').mockImplementationOnce(async (...args) => {
    // The initial receipt also performs a durability confirmation. Wait for it
    // so the injected error belongs exactly to the frozen gate's sync.
    await firstIntake.promise
    noSpace.file = f.queue.path
    return gate(...args)
  })
  try {
    await f.client.submitAgentPrompt(f.input)
    firstIntake.resolve()
    await settled(f.client)
    expect(noSpace.failures).toBe(1)
    expect(f.inner.kernel.input).not.toHaveBeenCalled()
    noSpace.file = f.queue.path
    const observed = (await f.rpc.call('agent.input.inspect', { key: f.key })).input!
    expect(noSpace.failures).toBe(2)
    expect(observed).toMatchObject({ key: f.key, status: 'unknown', persistence: 'observed', admission: null,
      control: { state: 'dispatch-authorized', handoff: { carrier: { kind: 'pty', plan: f.plan } } } })
    expect(observed.continuation).toBeUndefined()
    f.planner.mockImplementation(() => { throw Error('The original carrier cannot be planned again') })
    await vi.advanceTimersByTimeAsync(150)
    await settled(f.client)
    const confirmed = (await f.rpc.call('agent.input.inspect', { key: f.key })).input!
    expect(confirmed).toMatchObject({ ref: observed.ref, control: observed.control, status: 'terminal-confirmed', persistence: 'confirmed' })
    await f.rpc.call('agent.input.rejoin', { ref: confirmed.ref })
    await settled(f.client)
    expect(f.inner.kernel.input).toHaveBeenCalledTimes(1)
  } finally { firstIntake.resolve(); vi.useRealTimers() }
})

it('only a live exact private claim lease may mint a resumable gate; legacy or forged origins stay unknown', async () => {
  const owner = await rpcOwnerFixture(['recipient']); cleanup.push(owner.close)
  const input = { agentSessionId: 'recipient', expectedRun: { runId: 'run-recipient' }, operationId: 'private-lease-input', prompt: 'Retained private input', authorHuman: true, execution: 'immediate' as const, admissionIntent: { kind: 'manual-actor' as const } }
  const f = { ...owner, queue: Reflect.get(owner.client, 'messageQueue') as DurableAgentMuxMessageQueue, input,
    key: { kind: 'prompt' as const, agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, submissionId: input.operationId },
    plan: { kind: 'single-phase' as const, data: input.prompt + '\r' } }
  Reflect.set(f.client, 'connected', false)
  const saved = await f.client.submitAgentPrompt(f.input) as AgentInputSubmissionReceipt
  await settled(f.client)
  const carrier = { kind: 'pty' as const, plan: f.plan }
  const snapshot = await f.queue.inspectInput({ key: f.key })
  for (const lease of [{}, JSON.parse('{}')]) await expect(f.queue.authorizeInputDispatch(saved.ref, undefined, undefined, { lease: lease as AgentInputClaimLease, carrier })).rejects.toMatchObject({ code: 'AGENT_INPUT_CLAIM_LEASE_INVALID' })
  await withAgentInputClaimLease(new AgentMuxMemoryAgentSessionStore(), f.queue.queueId, f.key, async lease => {
    await expect(f.queue.authorizeInputDispatch(saved.ref, undefined, undefined, { lease, carrier })).rejects.toMatchObject({ code: 'AGENT_INPUT_CLAIM_LEASE_INVALID' })
  })
  let expired!: AgentInputClaimLease
  await withAgentInputClaimLease(f.store, f.queue.queueId, f.key, async lease => {
    expired = lease
    const wrong = new DurableAgentMuxMessageQueue(join(f.root, 'other.ndjson'))
    await expect(wrong.authorizeInputDispatch(saved.ref, undefined, undefined, { lease, carrier })).rejects.toMatchObject({ code: 'AGENT_INPUT_CLAIM_LEASE_INVALID' })
    await expect(f.queue.authorizeInputDispatch({ ...saved.ref, key: { ...f.key, submissionId: 'other-input' } }, undefined, undefined, { lease, carrier })).rejects.toMatchObject({ code: 'AGENT_INPUT_CLAIM_LEASE_INVALID' })
  })
  await expect(f.queue.authorizeInputDispatch(saved.ref, undefined, undefined, { lease: expired, carrier })).rejects.toMatchObject({ code: 'AGENT_INPUT_CLAIM_LEASE_INVALID' })
  expect(await f.queue.inspectInput({ key: f.key })).toEqual(snapshot)
  await f.queue.authorizeInputDispatch(saved.ref)
  Reflect.set(f.client, 'connected', true)
  const legacy = await f.client.rejoinAgentInputWaiting({ ref: saved.ref })
  expect(legacy, JSON.stringify(legacy)).toMatchObject({ status: 'unknown', admission: null })
  expect(legacy.continuation).toBeUndefined()
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

it('an original writer holding the shared Session lock cannot be stolen by a concurrent gate rejoin', async () => {
  const f = await fixture()
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve }), held = new Promise<void>(resolve => { release = resolve })
  const gate = f.queue.authorizeInputDispatch.bind(f.queue)
  vi.spyOn(f.queue, 'authorizeInputDispatch').mockImplementationOnce(async (...args) => { const link = await gate(...args); enter(); await held; return link })
  await f.client.submitAgentPrompt(f.input)
  await entered
  const before = (await f.client.inspectAgentInput({ key: f.key }))!
  const second = new (f.client.constructor as typeof import('../src/client.js').AgentMuxClient)({ store: f.store })
  cleanup.push(() => second.dispose())
  const inner = second as any
  await inner.registry.load('local'); inner.connected = true
  inner.kernel.isConnected = () => true; inner.kernel.identity = f.inner.kernel.identity; inner.kernel.status = f.inner.kernel.status; inner.kernel.input = f.inner.kernel.input
  vi.spyOn(inner.providers.get('codex'), 'planPromptInput').mockImplementation(() => { throw Error('Original carrier is frozen') })
  try {
    await second.rejoinAgentInputWaiting({ ref: before.ref }); await settled(second)
    expect(await second.inspectAgentInput({ key: f.key })).toMatchObject({ status: 'unknown', admission: null, control: before.control })
    expect(f.inner.kernel.input, 'a live original claim writer has not released its dispatch owner').not.toHaveBeenCalled()
  } finally { release() }
  await settled(f.client)
  expect(await f.client.inspectAgentInput({ key: f.key })).toMatchObject({ status: 'terminal-confirmed' })
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
})
