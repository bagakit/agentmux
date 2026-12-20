/// <reference lib="es2024.promise" />
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { defineRun } from '@ctxmux/sdk'
import { AgentMuxClient } from '../src/client.js'
import { promptMessageId } from '../src/agent-message-identity.js'
import { renderHumanMessage } from '../src/agent-message-render.js'
import { AgentProviderRegistry, type AgentProvider } from '../src/agent-provider.js'
import { projectInputReceipt } from '../src/input-receipt-projection.js'
import { AgentMuxError } from '../src/errors.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { parseAgentInputSubmissionReceipt } from '../src/agent-input-receipt-codec.js'
import { continuityExecutorEntries } from '../src/agent-session-recovery/executor.js'
import { DEFAULT_AGENT_CONTINUITY_POLICY, type AgentMuxContinuityOperation } from '../src/agent-session-recovery/continuity-contract.js'
import type { AgentInputJournalEntry, AgentInputSubmissionReceipt } from '../src/agent-input-wait.js'
import type { AgentMuxAgentSession, AgentMuxStoredAgentSession } from '../src/types.js'
import type { AgentMuxMessageEnvelope, AgentMuxMessageIdentity } from '../src/agent-message-envelope.js'
import type { AgentExternalMessageAuthor } from '../src/external-author.js'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import type { AgentMuxClientEventPublisher } from '../src/client-event-publisher.js'
import type { CtxmuxAdapterInputChannel } from '../src/ctxmux-run-adapter.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { messageJournalIo } from './helpers/message-journal-io.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'

const journalPublication = vi.hoisted(() => ({ path: '', fault: undefined as (() => Promise<void>) | undefined }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, async open(...args: Parameters<typeof fs.open>) {
    const handle = await fs.open(...args)
    if (args[0] !== journalPublication.path) return handle
    const sync = handle.sync.bind(handle)
    handle.sync = async () => { await journalPublication.fault?.(); await sync() }
    return handle
  } }
})

vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>()
  return { ...actual, fork: ((path: string | URL, args: readonly string[], options: import('node:child_process').ForkOptions) =>
    actual.fork(String(path).endsWith('/control-endpoint-listener-worker.js')
      ? fileURLToPath(new URL('../src/control-endpoint-listener-worker.ts', import.meta.url)) : path, args, options)) as typeof actual.fork }
})

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  journalPublication.path = ''; journalPublication.fault = undefined
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks(); vi.unstubAllEnvs()
})

/** Actual Core, journal, Store, coordinator and RPC. The Runtime port is controlled;
 * retained continuity operations are authoritative fixture inputs, not a real native resume. */
async function fixture() {
  const h = await rpcOwnerFixture(['sender', 'recipient']); cleanup.push(h.close)
  const nativeHandle = { kind: 'provider' as const, providerId: 'codex', sessionId: 'retained-native' }
  const original = (await h.store.readMetadata('recipient'))!
  await h.store.compareAndSwapMetadata(original, { ...original, nativeHandle })
  await h.inner.registry.load('local')
  let client = h.client, currentRun = original.run.runId, serial = 0
  let lostReply: Error | undefined
  const ended = new Set<string>(), beforeWrites: AgentInputJournalEntry[] = []
  const baseInput = h.inner.kernel.input as (id: string, input: { operationId: string; expectedByte: number; data: string }) => Promise<unknown>
  const queue = Reflect.get(client, 'messageQueue') as DurableAgentMuxMessageQueue
  const key = (id: string) => ({ kind: 'prompt' as const, agentSessionId: 'recipient', expectedRun: original.run, submissionId: id })
  const input = (id: string, authorHuman = true) => ({ agentSessionId: 'recipient', expectedRun: original.run,
    operationId: id, prompt: 'Retained input ' + id + '\n原文', admissionIntent: { kind: 'manual-actor' as const }, execution: 'immediate' as const, authorHuman })
  const wire = (id: string) => renderHumanMessage(promptMessageId(key(id)), input(id).prompt)
  const run = (id: string) => ({ ...h.run(id), state: ended.has(id) ? { type: 'exited' as const, code: 0, signal: null } : { type: 'running' as const } })
  const writes = vi.fn(async (id: string, op: { operationId: string; expectedByte: number; data: string }) => {
    const current = (await h.store.readMetadata('recipient'))!
    const claimKey = current.promptCompletionAdmission?.inputKey
    if (claimKey) {
      const activeQueue = Reflect.get(client, 'messageQueue') as DurableAgentMuxMessageQueue
      const owner = await activeQueue.resolveInputOwnerKey(claimKey)
      const entry = await activeQueue.inspectInput({ key: owner })
      if (entry) beforeWrites.push(structuredClone(entry))
    }
    const reply = await baseInput(id, op)
    if (lostReply) throw lostReply
    return reply
  })
  const installRuntime = async (owner: AgentMuxClient, connected: boolean) => {
    const inner = owner as unknown as typeof h.inner
    await inner.registry.load('local'); inner.connected = connected
    inner.kernel.isConnected = () => true
    inner.kernel.identity = () => ({ daemonInstanceId: 'private-runtime', protocolVersion: 1, buildIdentity: 'controlled' })
    inner.kernel.status = vi.fn(async (id: string) => run(id))
    inner.kernel.input = writes
    inner.kernel.stop = vi.fn(async () => ({ disposition: 'graceful' as const }))
  }
  await installRuntime(client, false)
  const settled = async () => {
    for (;;) {
      const restoring = Reflect.get(client, 'inputWaitingRestore') as Promise<void> | undefined
      if (restoring) await restoring
      const pending = [...(Reflect.get(client, 'inputWaitingRecipients') as Map<string, { pending: Promise<void> }>).values()]
      if (!pending.length && !Reflect.get(client, 'inputWaitingRestore')) return
      await Promise.all(pending.map(entry => entry.pending))
    }
  }
  const publish = (event: Parameters<AgentMuxClientEventPublisher['publish']>[0]) =>
    (Reflect.get(client, 'publisher') as AgentMuxClientEventPublisher).publish(event)
  const wake = async (kind: 'session' | 'connection' = 'session') => {
    Reflect.set(client, 'connected', true)
    publish(kind === 'session' ? { type: 'agent-session', session: client.agentSession('recipient') }
      : { type: 'connection-state', state: 'restored', observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
        evidence: { source: 'run-process', observedAt: 1 } })
    await settled()
  }
  const save = async (id: string, authorHuman = true) => {
    const receipt = await client.submitAgentPrompt(input(id, authorHuman)) as AgentInputSubmissionReceipt
    await settled()
    expect(receipt).toMatchObject({ key: key(id), persistence: 'confirmed' })
    expect((await client.inspectAgentInput({ key: key(id) }))?.status).toBe('waiting')
    expect(writes).not.toHaveBeenCalled()
    return (await queue.inspectInput({ key: key(id) }))!
  }
  const resumeFacts = async (alter?: (next: AgentMuxStoredAgentSession) => AgentMuxStoredAgentSession) => {
    const previous = (await h.store.readMetadata('recipient'))!
    ended.add(currentRun); currentRun = 'resumed-recipient-' + ++serial
    const operation: AgentMuxContinuityOperation = { operationId: 'resume-' + serial, agentSessionId: 'recipient', trigger: 'startup',
      policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY, continuationEnabled: false }, previousRun: previous.run, newRun: { runId: currentRun },
      nativeTarget: nativeHandle, admittedAt: 1, observedAt: 1, rechecks: 0, kind: 'resumed', reason: 'run-ended',
      evidence: { kind: 'run-ended', state: 'exited', observedAt: 1 } }
    const next: AgentMuxStoredAgentSession = { ...previous, run: operation.newRun!, retiredRuns: [...previous.retiredRuns, previous.run],
      nativeBinding: { source: 'semantic-resume-target', run: operation.newRun!, observedAt: 1 },
      continuity: operation, continuityOperations: { ...previous.continuityOperations, [operation.operationId]: operation },
      continuityExecutors: { ...continuityExecutorEntries(previous.continuityExecutors), [operation.operationId]: { providerId: previous.providerId, executorId: previous.executorId, source: 'provider' } } }
    delete next.promptCompletionAdmission
    delete next.terminalPromptSubmission
    delete next.terminalPromptDelivery
    await h.store.compareAndSwap(previous, alter ? alter(next) : next)
    await (Reflect.get(client, 'registry') as typeof h.inner.registry).load('local')
    return (await h.store.readMetadata('recipient'))!
  }
  const reopen = async () => {
    await client.dispose(); client = new AgentMuxClient({ store: h.store }); const reopened = client; cleanup.push(() => reopened.dispose())
    await installRuntime(client, false)
  }
  // The supplemental lifecycle test runs the real resume owner. Executable
  // discovery, Hook ingress and terminal handshake are controlled leaf ports.
  const resume = async () => {
    const inner = client as any
    inner.connected = true
    inner.kernel.start = vi.fn(async (request: { program: string; args: string[]; operationKey: string }) => {
      currentRun = 'resumed-recipient-' + ++serial
      return { ...run(currentRun), pid: 1234, program: request.program, args: request.args, lifecycleOperationId: request.operationKey }
    })
    inner.kernel.creationRuntimeIdentity = () => ({ runtimeId: 'private-runtime', instanceId: 'private-runtime', buildIdentity: 'controlled', protocolVersion: 1 })
    inner.kernel.prepareStart = (request: { program: string; args: string[]; cwd: string; env: Record<string, string> }) => defineRun(request.program, request)
    inner.kernel.startPrepared = async (request: { program: string; args: string[] }, operationKey: string) => inner.kernel.start({ ...request, operationKey })
    inner.kernel.inspectCreation = async () => null
    inner.kernel.list = async () => [run(currentRun)]
    inner.hookServer.isRunning = () => true
    inner.hookServer.createBinding = (_session: string, _provider: string, bindingId: string) => ({ bindingId, endpoint: { url: 'http://127.0.0.1:0', token: 't'.repeat(43) }, bindRun: async () => {}, close: async () => {} })
    inner.ensureManagedHooks = async () => {}
    inner.ensureTerminalHandshakeOrDegrade = async (session: AgentMuxAgentSession) => session
    const providers = Reflect.get(client, 'providers') as AgentProviderRegistry, builtin = providers.get('codex')
    const { discoverNativeSession: _discovery, observeSessionStatus: _status, ...provider } = builtin
    providers.replace(provider)
    vi.spyOn(client as unknown as { probePreparedAgent: typeof client.probeAgent }, 'probePreparedAgent').mockResolvedValue({ providerId: 'codex', executable: 'codex', installed: true, capabilities: builtin.catalog.capabilities })
    ended.add(currentRun)
    return await client.resumeAgent({ agentSessionId: 'recipient', operationId: 'public-resume', prompt: 'Explicit resume task' })
  }
  const server = new AgentMuxControlServer({ socketPath: join(h.root, 'retained-input.sock'), coreClients: () => [{ hostId: 'local', client }] })
  await server.start(); cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanup.push(() => rpc.dispose())
  const read = async (id: string) => (await rpc.call('agent.input.inspect', { key: key(id) })).input!
  return { ...h, get client() { return client }, original, nativeHandle, queue, key, input, wire, save, resumeFacts, resume, reopen, wake, settled, writes, beforeWrites, rpc, read, endpoint: server.path,
    exitRun: () => { ended.add(currentRun) },
    loseReply: (error = new Error('The original Runtime reply was lost after applying its bytes')) => { lostReply = error },
    connect: () => { Reflect.set(client, 'connected', true) } }
}

it.each(['same Run', 'semantic resume', 'semantic conversation', 'unverified target'])('rechecks the original input after its first queue write fails with %s', async target => {
  const h = await fixture(), id = 'write-refused'
  const write = vi.spyOn(h.queue, 'savePromptInput').mockRejectedValueOnce(Object.assign(
    new Error('Original journal write failed'), { code: 'MESSAGE_QUEUE_UNAVAILABLE' }))
  const nativeSend = target === 'semantic conversation' ? vi.fn(async () => ({ outcome: 'admitted' as const, turnId: 'original-native-turn' })) : undefined
  if (nativeSend) {
    const status = (h.inner.kernel.status as (id: string) => Promise<ReturnType<typeof h.run>>).bind(h.inner.kernel)
    h.inner.kernel.status = async (runId: string) => ({ ...await status(runId), pid: 1234 })
    const provider = (Reflect.get(h.client, 'providers') as AgentProviderRegistry).get('codex')
    vi.spyOn(provider as Required<Pick<AgentProvider, 'prepareNativeInput'>>, 'prepareNativeInput').mockImplementation(async (_context, source) => ({
      plan: { kind: 'native-rpc', protocolId: 'private-native-port', actorId: 'original-actor',
        sourceId: JSON.stringify([source.providerId, source.nativeSessionId]), threadId: source.nativeSessionId, operation: 'start-or-steer' },
      assertCurrent: async () => {}, dispose: () => {}, send: nativeSend
    }))
  }
  const { authorHuman: _authorHuman, ...original } = h.input(id)
  const submit = () => h.rpc.call('agent.input.submit', target === 'semantic conversation'
    ? { ...original, admissionIntent: { kind: 'session-conversation' } } : original)
  await expect(submit()).rejects.toMatchObject({ code: 'MESSAGE_QUEUE_UNAVAILABLE' })
  expect(await h.read(id)).toBeUndefined()
  if (target === 'unverified target') {
    const resumed = await h.resumeFacts(({ nativeBinding: _, ...next }) => next)
    await expect(submit()).rejects.toMatchObject({
      code: 'STALE_AGENT_SESSION', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 },
      detail: JSON.stringify({ stage: 'before-save', expectedRunId: h.original.run.runId, currentRunId: resumed.run.runId })
    })
    expect(await h.read(id)).toBeUndefined()
    expect(write).toHaveBeenCalledOnce()
    expect(h.writes).not.toHaveBeenCalled()
    return
  }
  const run = target === 'same Run' ? h.original.run : (await h.resumeFacts(next => nativeSend
    ? { ...next, nativeBinding: { source: 'native-hook', run: next.run, observedAt: next.updatedAt } }
    : next)).run
  await expect(submit()).resolves.toMatchObject({ key: h.key(id), input: { persistence: 'confirmed' } })
  expect(write).toHaveBeenCalledTimes(2)
  await h.wake()
  const outcome = nativeSend ? 'admitted' : 'terminal-confirmed'
  const receipt = await h.read(id)
  expect(receipt, JSON.stringify(receipt?.control.waiting)).toMatchObject({ key: h.key(id), status: outcome, admission: { run } })
  await expect(submit()).resolves.toMatchObject({ key: h.key(id), input: { status: outcome } })
  expect(h.writes.mock.calls.map(([runId]) => runId)).toEqual(nativeSend ? [] : [run.runId, run.runId])
  if (nativeSend) expect(nativeSend).toHaveBeenCalledOnce()
})

it.each(['journal-open', 'full'] as const)('continues the first Unix input submit after SQLite %s without a second send', async fault => {
  const h = await fixture(), id = 'first-save-pressure'
  await h.queue.readJournal()
  h.connect()
  const probe = await messageJournalIo()
  cleanup.push(() => probe.close())
  probe.target(join(await realpath(dirname(h.queue.path)), basename(h.queue.path)))
  probe.fault(fault, 0, 2)
  const { authorHuman: _authorHuman, ...input } = h.input(id)
  const submission = h.rpc.call('agent.input.submit', input)
  await expect(submission).resolves.toMatchObject({ key: h.key(id), input: { persistence: 'confirmed' } })
  expect(probe.stats().failures).toBe(2)
  await h.settled()
  const receipt = await h.read(id)
  expect(receipt).toMatchObject({ key: h.key(id), status: 'terminal-confirmed', ref: { waitGeneration: 1 } })
  expect(h.writes.mock.calls.map(([run, request]) => [run, request.data])).toEqual([
    [h.original.run.runId, '\u001b[200~' + h.wire(id) + '\u001b[201~'],
    [h.original.run.runId, '\r']
  ])
})

it.each(['journal-open', 'full'] as const)('continues the first Unix input across pristine journal bootstrap %s', async fault => {
  const h = await fixture(), id = 'pristine-first-send'
  await expect(lstat(h.queue.path)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(h.queue.path + '.mutex.sqlite')).rejects.toMatchObject({ code: 'ENOENT' })
  h.connect()
  const probe = await messageJournalIo()
  cleanup.push(() => probe.close())
  probe.target(join(await realpath(dirname(h.queue.path)), basename(h.queue.path)))
  probe.fault(fault)
  const { authorHuman: _authorHuman, ...input } = h.input(id)
  await expect(h.rpc.call('agent.input.submit', input)).resolves.toMatchObject({ key: h.key(id), input: { persistence: 'confirmed' } })
  expect(probe.stats().failures).toBe(1)
  await h.settled()
  expect(await h.read(id)).toMatchObject({ key: h.key(id), status: 'terminal-confirmed', ref: { waitGeneration: 1 } })
  expect(h.writes.mock.calls.map(([run, request]) => [run, request.data])).toEqual([
    [h.original.run.runId, '\u001b[200~' + h.wire(id) + '\u001b[201~'], [h.original.run.runId, '\r']
  ])
})

it('continues the original first save through real CLI argument parsing and transport', async () => {
  const h = await fixture(), id = 'first-save-source-cli'
  await h.queue.readJournal()
  h.connect()
  const probe = await messageJournalIo()
  cleanup.push(() => probe.close())
  probe.target(join(await realpath(dirname(h.queue.path)), basename(h.queue.path)))
  probe.fault('journal-open')
  const { authorHuman: _authorHuman, ...input } = h.input(id)
  const response = await runSourceObjectCli(['--endpoint', 'unix:' + h.endpoint, 'agent', 'input', 'submit', '--session', input.agentSessionId,
    '--operation-id', input.operationId, '--input', '-'], objectCliEnvironment(h.root), JSON.stringify(input))
  expect(response.code, response.stderr).toBe(0)
  expect(JSON.parse(response.stdout).result).toMatchObject({ key: h.key(id) })
  expect(probe.stats().failures).toBe(1)
  await h.settled()
  expect(await h.read(id)).toMatchObject({ key: h.key(id), status: 'terminal-confirmed' })
  expect(h.writes).toHaveBeenCalledTimes(2)
})

it('ends an unaccepted intake when its original Unix transport closes', async () => {
  const h = await fixture(), id = 'cancel-first-save'
  await h.queue.readJournal()
  const probe = await messageJournalIo()
  cleanup.push(() => probe.close())
  probe.target(join(await realpath(dirname(h.queue.path)), basename(h.queue.path)))
  probe.fault('journal-open', 0, 20)
  const { authorHuman: _authorHuman, ...input } = h.input(id)
  const submission = h.rpc.call('agent.input.submit', input)
  const cancelled = expect(submission).rejects.toBeDefined()
  await vi.waitFor(() => expect(probe.stats().failures).toBeGreaterThan(0), { interval: 5 })
  await h.rpc.dispose()
  await cancelled
  probe.reset()
  // The original bounded retry would save and dispatch if it outlived its caller.
  await new Promise(resolve => setTimeout(resolve, 300))
  const reopened = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.endpoint } })
  cleanup.push(() => reopened.dispose())
  expect((await reopened.call('agent.input.inspect', { key: h.key(id) })).input).toBeUndefined()
  expect(h.writes).not.toHaveBeenCalled()
})

it('continues the committed original after a failed durability fence and the Unix reader closes', async () => {
  const h = await fixture(), id = 'committed-before-disconnect'
  await h.queue.readJournal()
  h.connect()
  const started = Promise.withResolvers<void>(), fail = Promise.withResolvers<void>()
  let attempts = 0
  journalPublication.path = h.queue.path
  journalPublication.fault = async () => {
    if (++attempts === 1) { started.resolve(); await fail.promise }
    throw Object.assign(new Error('Private fixture journal sync failed after SQLite commit'), { code: 'ENOSPC' })
  }
  const { authorHuman: _authorHuman, ...input } = h.input(id)
  const original = h.rpc.call('agent.input.submit', input)
  const dropped = expect(original).rejects.toBeDefined()
  await started.promise
  const closing = h.rpc.dispose()
  fail.resolve()
  await closing
  await dropped
  await h.settled()
  const reader = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.endpoint } })
  cleanup.push(() => reader.dispose())
  const observed = (await reader.call('agent.input.inspect', { key: h.key(id) })).input
  expect(observed).toMatchObject({ key: h.key(id), persistence: 'observed', observation: 'owned',
    control: { state: 'enabled' }, ref: { waitGeneration: 1 } })
  expect(h.writes).not.toHaveBeenCalled()
  journalPublication.fault = undefined
  await vi.waitFor(() => expect(h.writes).toHaveBeenCalledTimes(2), { interval: 20, timeout: 3_000 })
  expect((await reader.call('agent.input.inspect', { key: h.key(id) })).input).toMatchObject({
    key: h.key(id), persistence: 'confirmed', status: 'terminal-confirmed', ref: observed!.ref
  })
})

it('preserves the original accepted receipt through the public submit reply without another inspection', async () => {
  const h = await fixture(), id = 'accepted-cut'
  vi.spyOn(h.client, 'inspectAgentInput').mockRejectedValue(new AgentMuxError('Unavailable supplementary journal read', 'MESSAGE_QUEUE_UNAVAILABLE'))
  const { authorHuman: _authorHuman, ...input } = h.input(id)
  await expect(h.rpc.call('agent.input.submit', input)).resolves.toMatchObject({
    key: h.key(id), input: { persistence: 'confirmed', ref: { waitGeneration: 1 } }
  })
})

it('keeps the original gate available to Stop while confirming a committed save', async () => {
  const h = await fixture(), id = 'stop-before-durability'
  await h.queue.readJournal()
  h.connect()
  const capacity = () => Object.assign(new Error('Original save durability temporarily unavailable'), { code: 'ENOSPC' })
  journalPublication.path = h.queue.path
  journalPublication.fault = async () => { journalPublication.fault = undefined; throw capacity() }
  const confirm = h.queue.observeInput.bind(h.queue)
  vi.spyOn(h.queue, 'observeInput').mockImplementation(async (selector, requireDurability) => {
    if (requireDurability) throw capacity()
    return await confirm(selector, requireDurability)
  })
  const { authorHuman: _authorHuman, ...input } = h.input(id)
  const result = await h.rpc.call('agent.input.submit', input)
  expect(result.input?.persistence).toBe('observed')
  await h.settled()
  const stopped = await h.rpc.call('agent.input.stop', { ref: result.input!.ref, cancelOperationId: 'stop-pending-fence' })
  expect(stopped).toMatchObject({ outcome: 'stopped-before-dispatch' })
  expect(h.writes).not.toHaveBeenCalled()
})

it('reports the saved journal and the unavailable Admission separately over Unix', async () => {
  const h = await fixture(), id = 'admission-observation-gap'
  await h.save(id)
  vi.spyOn(h.client, 'inspectAgentPromptSubmission').mockRejectedValueOnce(
    new AgentMuxError('Original Session claim is unreadable', 'AGENT_SESSION_STORE_UNAVAILABLE'))
  const observed = await h.read(id)
  expect(observed).toMatchObject({ key: h.key(id), persistence: 'confirmed', status: 'unknown',
    admission: null, admissionFailure: { code: 'AGENT_SESSION_STORE_UNAVAILABLE' } })
  expect(observed.continuation).toBeUndefined()
  const waiting = await h.read(id)
  expect(waiting.status).toBe('waiting')
  expect(projectInputReceipt(observed, waiting)).toEqual(waiting)
  await h.rpc.call('agent.input.stop', { ref: waiting.ref, cancelOperationId: 'stop-after-read-gap' })
  const stopped = await h.read(id)
  expect(stopped.status).toBe('stopped')
  expect(projectInputReceipt(observed, stopped)).toEqual(stopped)
})

it('freezes the original SDK native target before a storage retry', async () => {
  const h = await fixture(), id = 'frozen-native-target'
  const source = { providerId: 'codex', nativeSessionId: h.nativeHandle.sessionId }
  vi.spyOn(h.queue, 'savePromptInput').mockImplementationOnce(async () => {
    source.nativeSessionId = 'different-native-session'
    throw Object.assign(new Error('Readonly-volume pressure before first save'), { code: 'ENOSPC' })
  })
  await h.client.submitAgentPrompt({ ...h.input(id), admissionIntent: { kind: 'native-conversation' as const, source } })
  expect((await h.queue.inspectInput({ key: h.key(id) }))?.intent.admissionIntent).toMatchObject({
    kind: 'native-conversation', source: { nativeSessionId: h.nativeHandle.sessionId }
  })
})

it.each(['Unix routing', 'SDK epoch'] as const)('rechecks the original first Session metadata read at %s under storage pressure', async (origin) => {
  const h = await fixture(), id = 'first-exact-session-read'
  const capacity = Object.assign(new Error('Original Session metadata storage is busy'), { code: 'ENOSPC' })
  const input = h.input(id)
  if (origin === 'Unix routing') {
    const { authorHuman: _authorHuman, ...request } = input
    vi.spyOn(h.client, 'readAgentSession').mockRejectedValueOnce(capacity)
    await expect(h.rpc.call('agent.input.submit', request)).resolves.toMatchObject({ input: { key: h.key(id) } })
  } else {
    const owner = h.client as unknown as { currentStoredAgentSession(id: string): Promise<AgentMuxStoredAgentSession> }
    vi.spyOn(owner, 'currentStoredAgentSession').mockRejectedValueOnce(capacity)
    await expect(h.client.submitAgentPrompt(input)).resolves.toMatchObject({ key: h.key(id) })
  }
  expect((await h.queue.inspectInput({ key: h.key(id) }))?.control.ref).toMatchObject({ waitGeneration: 1 })
  expect(h.writes).not.toHaveBeenCalled()
})

it('reads the original legacy queue without changing it and lets real input intake adopt its original format', async () => {
  const h = await fixture(), id = 'legacy-original'
  const { authorHuman: _authorHuman, ...input } = h.input(id)
  const legacy = JSON.stringify({ kind: 'input-intent', sequence: 1, at: 1, intent: {
    key: h.key(id), admissionIntent: { ...input.admissionIntent, expectedRun: input.expectedRun },
    execution: 'immediate', environment: { providerId: h.original.providerId, executorId: h.original.executorId },
    source: { kind: 'prompt', prompt: input.prompt, authorHuman: true, recoveryAuthorization: 'local-human', sourceChannel: 'cli' }
  } }) + '\n'
  await writeFile(h.queue.path, legacy, { mode: 0o600 })
  await expect(h.read(id)).rejects.toMatchObject({ code: 'MESSAGE_QUEUE_UNAVAILABLE' })
  await expect(readFile(h.queue.path, 'utf8')).resolves.toBe(legacy)
  await expect(lstat(h.queue.path + '.mutex.sqlite')).rejects.toMatchObject({ code: 'ENOENT' })
  h.connect()
  await expect(h.rpc.call('agent.input.submit', input)).resolves.toMatchObject({ key: h.key(id) })
  await h.settled()
  expect(await h.read(id)).toMatchObject({ key: h.key(id), status: 'terminal-confirmed', ref: { waitGeneration: 1 } })
  expect(h.writes).toHaveBeenCalledTimes(2)
})

it.each([
  { source: 'terminal-protocol', reply: '\x1b[1;1R', acknowledged: true },
  { source: 'user', reply: '\x1b[<0;1;1M', acknowledged: true },
  { source: 'terminal-protocol', reply: '\x1b[1;1R', acknowledged: false },
  { source: 'user', reply: '\x1b[<0;1;1M', acknowledged: false }
] as const)('keeps the original native preclaim separate from the $source reply (ACK confirmed: $acknowledged)', async ({ source, reply, acknowledged }) => {
  const h = await fixture(), id = 'native-preclaim-yield'
  h.connect()
  const status = (h.inner.kernel.status as (id: string) => Promise<ReturnType<typeof h.run>>).bind(h.inner.kernel)
  h.inner.kernel.status = async (runId: string) => ({ ...await status(runId), pid: 1234 })
  const openInput = h.inner.kernel.openInput as (runId: string) => Promise<CtxmuxAdapterInputChannel>
  h.inner.kernel.openInput = async (runId: string) => {
    const channel = await openInput(runId)
    return { ...channel, run: { ...channel.run, pid: 1234 } }
  }
  let entered!: () => void, release!: () => void, applied!: () => void, returnAck!: () => void
  const verifying = new Promise<void>(resolve => { entered = resolve })
  const finishVerification = new Promise<void>(resolve => { release = resolve })
  const rawApplied = new Promise<void>(resolve => { applied = resolve })
  const finishReply = new Promise<void>(resolve => { returnAck = resolve })
  const write = h.rawInput.getMockImplementation()!
  h.rawInput.mockImplementationOnce(async (...args) => {
    const ack = await write(...args)
    applied()
    await finishReply
    if (!acknowledged) throw new Error('The original terminal reply ACK was lost')
    return ack
  })
  const assertCurrent = vi.fn(async () => {})
  assertCurrent.mockImplementationOnce(async () => { entered(); await finishVerification })
  const send = vi.fn(async () => ({ outcome: 'admitted' as const, turnId: 'original-native-turn' }))
  const provider = (Reflect.get(h.client, 'providers') as AgentProviderRegistry).get('codex')
  const prepare = vi.spyOn(provider as Required<Pick<AgentProvider, 'prepareNativeInput'>>, 'prepareNativeInput').mockImplementation(async (_context, target) => ({
    plan: { kind: 'native-rpc', protocolId: 'private-native-port', actorId: 'original-actor',
      sourceId: JSON.stringify([target.providerId, target.nativeSessionId]), threadId: target.nativeSessionId, operation: 'start-or-steer' },
    assertCurrent, dispose: async () => {}, send
  }))
  const { authorHuman: _authorHuman, ...original } = h.input(id)
  const input = { ...original, admissionIntent: { kind: 'session-conversation' as const } }
  const first = await h.rpc.call('agent.input.submit', input)
  await verifying
  const lane = Reflect.get(h.client, 'agentInputLanes').get('recipient') as {
    renderObservations: Set<{ controller: AbortController }>
  }
  const observation = [...lane.renderObservations][0]!
  const raw = h.client.writeAgent({ agentSessionId: 'recipient', expectedRun: h.original.run, source, data: reply })
    .then(ack => ({ ack }), error => ({ error }))
  try {
    await vi.waitFor(() => expect(observation.controller.signal.aborted).toBe(true))
    release()
    await rawApplied
    expect(first.input).toMatchObject({ key: h.key(id), persistence: 'confirmed', admission: null })
    expect((await h.read(id)).admission).toBeNull()
    expect(send).not.toHaveBeenCalled()
  } finally { release(); returnAck() }
  if (acknowledged) expect(await raw).toMatchObject({ ack: { appliedByteRange: { startByte: 0, endByte: Buffer.byteLength(reply) } } })
  else expect(await raw).toHaveProperty('error')
  await h.settled()

  const receipt = await h.read(id)
  // A user mouse report needs its exact ACK. A protocol reply has its own
  // independent result and cannot establish or deny native admission.
  if (!acknowledged && source === 'user') {
    expect(receipt).toMatchObject({ key: h.key(id), status: 'waiting', admission: null,
      control: { waiting: { phase: 'input-environment', failure: { code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' } } } })
    expect(send).not.toHaveBeenCalled()
  } else {
    expect(receipt, JSON.stringify(receipt?.control.waiting)).toMatchObject({ key: h.key(id), status: 'admitted',
      admission: { run: h.original.run, admission: { inputKey: h.key(id), native: { outcome: 'admitted' } } } })
    expect(prepare).toHaveBeenCalledTimes(2)
    expect((await h.rpc.call('agent.input.submit', input)).input).toMatchObject({ key: h.key(id), status: 'admitted' })
    expect(send).toHaveBeenCalledExactlyOnceWith(h.wire(id), expect.objectContaining({ clientCorrelation: expect.any(String) }), undefined)
  }
  expect(h.rawInput).toHaveBeenCalledTimes(1)
  expect(h.writes).not.toHaveBeenCalled()
})

it.each(['journal-open', 'full'] as const)('keeps one append receipt through a real immediate agent send CLI after %s', async fault => {
  const h = await fixture(), operationId = 'send-cli-' + fault, messageId = 'message-cli-' + fault
  const body = 'Original CLI envelope under pressure 😀'
  await h.queue.readJournal()
  h.connect()
  const probe = await messageJournalIo()
  cleanup.push(() => probe.close())
  probe.target(join(await realpath(dirname(h.queue.path)), basename(h.queue.path)))
  const originalAppend = DurableAgentMuxMessageQueue.prototype.append
  const append = vi.spyOn(DurableAgentMuxMessageQueue.prototype, 'append').mockImplementationOnce(function (this: DurableAgentMuxMessageQueue, ...args) {
    probe.fault(fault)
    return originalAppend.apply(this, args)
  })
  const response = await runSourceObjectCli(['--endpoint', 'unix:' + h.endpoint, 'agent', 'send', '--to-session', 'recipient',
    '--expect-run', h.original.run.runId, '--operation-id', operationId, '--message-id', messageId, '--execution', 'immediate', '--text', body], objectCliEnvironment(h.root), '')
  expect(response.code, response.stderr).toBe(0)
  const result = JSON.parse(response.stdout).result
  expect(result).toMatchObject({ queueId: h.queue.queueId, receiptId: `${h.queue.queueId}:1:${messageId}`, messageId, sequence: 1,
    envelope: { operationId, body, recipientRunId: h.original.run.runId }, inputReceipt: { persistence: 'confirmed', ref: { waitGeneration: 1 } } })
  expect(append).toHaveBeenCalledTimes(2) // SQLite fault + same original append; RPC does not append to obtain its receipt.
  expect(probe.stats().failures).toBe(1)
  await h.settled()
  const records = await h.queue.readJournal()
  expect(records.filter(record => record.kind === 'message')).toHaveLength(1)
  expect(records.filter(record => record.kind === 'input-intent')).toHaveLength(1)
  expect(h.writes).toHaveBeenCalledTimes(2)
})

it('continues a committed controlled envelope after the Unix agent send reader disconnects', async () => {
  const h = await fixture(), operationId = 'message-owner-disconnect', messageId = 'original-message-after-ack-gap'
  await h.queue.readJournal()
  h.connect()
  const committed = Promise.withResolvers<void>(), fail = Promise.withResolvers<void>()
  const append = h.queue.append.bind(h.queue)
  vi.spyOn(h.queue, 'append').mockImplementationOnce(async (...args) => {
    journalPublication.path = h.queue.path
    let first = true
    journalPublication.fault = async () => {
      if (first) { first = false; committed.resolve(); await fail.promise }
      throw Object.assign(new Error('Original controlled envelope sync is blocked'), { code: 'ENOSPC' })
    }
    return await append(...args)
  })
  const reply = h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, expectedRun: h.original.run,
    execution: 'immediate', text: 'Original controlled envelope body', operationId, messageId })
  const dropped = expect(reply).rejects.toBeDefined()
  await committed.promise
  const closing = h.rpc.dispose()
  fail.resolve()
  await closing
  await dropped
  await h.settled()
  const reader = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.endpoint } })
  cleanup.push(() => reader.dispose())
  const selector = { kind: 'message-control' as const, originalControlOperationId: operationId }
  const observed = (await reader.call('agent.input.inspect', selector)).input
  expect(observed).toMatchObject({ key: { kind: 'message', messageId }, persistence: 'observed', observation: 'owned', ref: { waitGeneration: 1 } })
  expect(h.writes).not.toHaveBeenCalled()
  journalPublication.fault = undefined
  await vi.waitFor(() => expect(h.writes).toHaveBeenCalledTimes(2), { interval: 20, timeout: 3_000 })
  const receipt = (await reader.call('agent.input.inspect', selector)).input
  expect(receipt).toMatchObject({ ref: observed!.ref, persistence: 'confirmed', status: 'terminal-confirmed' })
  expect((await h.queue.readJournal()).filter(record => record.kind === 'message')).toHaveLength(1)
})

it('returns the direct Unix message receipt without a second journal append', async () => {
  const h = await fixture(), operationId = 'single-direct-append', messageId = 'single-direct-message'
  const append = vi.spyOn(DurableAgentMuxMessageQueue.prototype, 'append')
  const response = await h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, expectedRun: h.original.run,
    execution: 'immediate', text: 'Original direct message', operationId, messageId })
  await h.settled()
  expect(response).toMatchObject({ receiptId: `${h.queue.queueId}:1:${messageId}`, envelope: { operationId, messageId } })
  expect(append).toHaveBeenCalledOnce()
})

it('keeps the confirmed original direct message receipt when its supplementary inspection fails', async () => {
  const h = await fixture(), payload = { target: { kind: 'agent-session' as const, agentSessionId: 'recipient', hostId: 'local' },
    expectedRun: h.original.run, execution: 'immediate' as const, text: 'Exact retained message body',
    operationId: 'retained-direct-message', messageId: 'retained-direct-message-id' }
  const original = await h.rpc.call('agent.send', payload)
  vi.spyOn(h.client, 'inspectAgentInput').mockRejectedValue(new AgentMuxError('Supplementary inspection unavailable', 'MESSAGE_QUEUE_UNAVAILABLE'))
  await expect(h.rpc.call('agent.send', payload)).resolves.toMatchObject({
    receiptId: original.receiptId, sequence: original.sequence, envelope: original.envelope,
    inputReceipt: { persistence: 'confirmed', ref: original.inputReceipt?.ref }
  })
  expect((await h.queue.readJournal()).filter(record => record.kind === 'message')).toHaveLength(1)
})

it('returns the exact original selector when direct message receipt durability is unconfirmed', async () => {
  const h = await fixture(), operationId = 'direct-message-unconfirmed', messageId = 'message-unconfirmed-id'
  await h.queue.readJournal()
  const append = h.queue.append.bind(h.queue)
  vi.spyOn(h.queue, 'append').mockImplementationOnce(async (...args) => {
    journalPublication.path = h.queue.path
    journalPublication.fault = async () => { throw Object.assign(new Error('Original message sync is unavailable'), { code: 'ENOSPC' }) }
    return await append(...args)
  })
  const request = h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, expectedRun: h.original.run,
    execution: 'immediate', text: 'Exact message body waiting for its durability fence', operationId, messageId })
  const error = await request.catch(error => error)
  expect(error).toMatchObject({ code: 'AGENT_INPUT_PERSISTENCE_UNCONFIRMED', controlFailure: { disposition: 'unknown', confirmedInputBytes: null } })
  const key = { kind: 'message', agentSessionId: 'recipient', expectedRun: h.original.run, messageId }
  expect(JSON.parse(error.detail)).toMatchObject({ operationId, messageId, key, ref: { key, waitGeneration: 1 }, persistence: 'observed' })
  expect(h.writes).not.toHaveBeenCalled()
})

it.each([[0, false], [32, false], [32, true]] as const)('reads each distinct claim once per dispatch with %i unrelated saved inputs and resume=%s', async (count, resume) => {
  const h = await fixture()
  const saved = await h.save('first-delivery')
  for (let i = 0; i < count; i++) {
    const intent = structuredClone(saved.intent)
    intent.key = { ...h.key('unrelated-' + i), agentSessionId: 'sender', expectedRun: { runId: 'run-sender' } }
    intent.admissionIntent.expectedRun = intent.key.expectedRun
    expect(await h.queue.savePromptInput(intent)).toBeTruthy()
  }
  const resumed = resume ? await h.resumeFacts() : undefined
  const reads = vi.spyOn(h.store, 'readPromptAdmission')
  const gate = h.queue.authorizeInputDispatch.bind(h.queue)
  const checks: string[][] = []
  vi.spyOn(h.queue, 'authorizeInputDispatch').mockImplementation(async (ref, signal, delivery, owner) => {
    if (!delivery) return gate(ref, signal, delivery, owner)
    return gate(ref, signal, { ...delivery, claimsAbsent: async control => {
      const start = reads.mock.calls.length
      const absent = await delivery.claimsAbsent(control)
      checks.push(reads.mock.calls.slice(start).map(([, run]) => run.runId))
      return absent
    } }, owner)
  })
  await h.wake()
  expect(checks).toEqual([[...(resumed ? [resumed.run.runId] : []), h.original.run.runId]])
  expect(h.writes).toHaveBeenCalledTimes(2)
  expect(await h.read('first-delivery')).toMatchObject({ status: 'terminal-confirmed', ref: saved.control.ref })
  await h.reopen()
  expect(await h.client.inspectAgentInput({ key: saved.intent.key })).toMatchObject({ status: 'terminal-confirmed', ref: saved.control.ref })
  expect(h.writes).toHaveBeenCalledTimes(2)
})

it('continues the saved public human message on the same recovered conversation', async () => {
  const h = await fixture()
  const payload = { operationId: 'original-human-message', messageId: 'original-human-mid', execution: 'immediate' as const,
    text: 'Original saved message', target: { kind: 'agent-session' as const, agentSessionId: 'recipient' } }
  const saved = await h.rpc.call('agent.send', payload)
  expect(saved.inputReceipt).toMatchObject({ status: 'waiting', admission: null })
  const resumed = await h.resumeFacts()
  await h.wake()
  const result = await h.rpc.call('agent.input.inspect', { key: saved.inputReceipt!.key })
  expect(result.input).toMatchObject({ status: 'terminal-confirmed', key: saved.inputReceipt!.key,
    control: { deliveryKey: { expectedRun: resumed.run } } })
  expect(h.writes.mock.calls.map(([runId]) => runId)).toEqual([resumed.run.runId, resumed.run.runId])
  expect((await h.rpc.call('agent.send', payload)).messageId).toBe(payload.messageId)
  expect(h.writes).toHaveBeenCalledTimes(2)
})

it.each(['live', 'reopened'])('continues an enabled original wait after real SQLite read IO failure in a %s Core', async owner => {
  const h = await fixture(), id = 'saved-wait-storage-recovery'
  const saved = await h.save(id)
  if (owner === 'reopened') await h.reopen()
  const probe = await messageJournalIo()
  cleanup.push(() => probe.close())
  probe.target(join(await realpath(dirname(h.queue.path)), basename(h.queue.path)))
  // Time the current owner, including native SQLite flushes. A late write
  // count alone cannot tell a lost wake from an outstanding durable gate.
  const active = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const start = performance.now(), elapsed = () => Math.round(performance.now() - start)
  const steps: Array<[string, number]> = []
  const mark = (phase: string) => steps.push([phase, elapsed()])
  const page = active.readRestorablePromptInputs.bind(active)
  const pages = vi.spyOn(active, 'readRestorablePromptInputs').mockImplementation(async (...args) => {
    mark('page ' + (args[0] ?? 0))
    return page(...args)
  })
  const inspect = active.inspectInput.bind(active)
  vi.spyOn(active, 'inspectInput').mockImplementation((...args) => { mark('inspect'); return inspect(...args) })
  const dispatch = active.authorizeInputDispatch.bind(active)
  vi.spyOn(active, 'authorizeInputDispatch').mockImplementation(async (...args) => {
    mark('gate started')
    const link = await dispatch(...args)
    mark(link ? 'gate granted' : 'gate declined')
    return link
  })
  probe.fault('read')
  // No more connection, Session, or send events will be sent after this one.
  await h.wake(owner === 'reopened' ? 'connection' : 'session')
  mark('wake returned')
  expect(probe.stats().failures).toBe(1)
  try {
    await vi.waitFor(() => expect(h.writes).toHaveBeenCalledTimes(2), { timeout: 4_000 })
  } catch (cause) {
    // Freeze the deadline result before draining the in-flight work. The
    // SQLite extension must stay loaded until the last open handle closes.
    const evidence = { owner, elapsedMs: elapsed(), steps: [...steps], writes: h.writes.mock.calls.length,
      sqliteSyncMs: probe.syncMilliseconds(), io: probe.stats() }
    await h.settled()
    const drained = { elapsedMs: elapsed(), writes: h.writes.mock.calls.length }
    throw new Error('Input recovery deadline missed ' + JSON.stringify({ ...evidence, drained }), { cause })
  }
  await h.settled()
  if (owner === 'reopened') expect(pages.mock.calls.slice(0, 2).map(([cut]) => cut)).toEqual([0, 0])
  expect(probe.stats().failures).toBe(1)
  const receipt = await h.read(id)
  expect(receipt).toMatchObject({ key: saved.intent.key, ref: saved.control.ref, status: 'terminal-confirmed' })
  expect(receipt.continuation).toBeUndefined()
  expect(h.writes.mock.calls.map(([run, request]) => [run, request.data])).toEqual([
    [saved.intent.key.expectedRun.runId, '\u001b[200~' + h.wire(id) + '\u001b[201~'],
    [saved.intent.key.expectedRun.runId, '\r']
  ])
})

it('exposes an explicit rejoin of the original wait after exhausting storage rechecks', async () => {
  const h = await fixture(), id = 'saved-wait-still-on-disk'
  const saved = await h.save(id)
  const read = h.queue.inspectInput.bind(h.queue)
  const failing = vi.spyOn(h.queue, 'inspectInput').mockImplementation(async () => {
    throw Object.assign(new Error('The original pressure has not cleared'), { code: 'MESSAGE_QUEUE_UNAVAILABLE' })
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await h.wake()
    expect((await h.read(id)).observation).toBe('owned')
    for (const ms of [150, 600, 2_400, 9_600]) {
      await vi.advanceTimersByTimeAsync(ms)
      await h.settled()
    }
    const checks = failing.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(failing).toHaveBeenCalledTimes(checks)
    expect(h.writes).not.toHaveBeenCalled()
  } finally {
    failing.mockImplementation(read)
    vi.useRealTimers()
  }
  const original = await h.read(id)
  expect(original).toMatchObject({ ref: saved.control.ref, status: 'waiting', observation: 'rejoin-needed', continuation: 'rejoin-wait' })
  await h.rpc.call('agent.input.rejoin', { ref: original.ref })
  await h.settled()
  expect(await h.read(id)).toMatchObject({ key: original.key, status: 'terminal-confirmed' })
  expect(h.writes).toHaveBeenCalledTimes(2)
})

it('continues a saved input after confirmed storage capacity pressure outlives the short retry schedule', async () => {
  const h = await fixture(), id = 'saved-wait-long-capacity'
  const saved = await h.save(id)
  const read = h.queue.inspectInput.bind(h.queue)
  let capacityReturns = false
  vi.spyOn(h.queue, 'inspectInput').mockImplementation(async selector => {
    if (!capacityReturns) throw new AgentMuxError('Storage has not recovered.', 'MESSAGE_QUEUE_UNAVAILABLE',
      undefined, undefined, undefined, undefined, {
        stage: 'read', sqlitePrimaryCode: 13, sqliteExtendedCode: 13, systemErrno: null, transactionOutcome: 'not_started'
      })
    return read(selector)
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await h.wake()
    for (const delay of [150, 600, 2_400, 9_600, 9_600, 9_600, 9_600]) {
      await vi.advanceTimersByTimeAsync(delay)
      await h.settled()
    }
    expect((await h.read(id)).observation).toBe('owned')
    expect(h.writes).not.toHaveBeenCalled()
    capacityReturns = true
    await vi.advanceTimersByTimeAsync(9_600)
    await h.settled()
    expect(await h.read(id)).toMatchObject({ ref: saved.control.ref, status: 'terminal-confirmed' })
    expect(h.writes).toHaveBeenCalledTimes(2)
  } finally { vi.useRealTimers() }
})

it.each(['stopped', 'exhausted'] as const)('resumes another original wait when the first storage recheck is %s', async release => {
  const h = await fixture(), first = await h.save('first-wait'), next = await h.save('next-wait')
  const read = h.queue.inspectInput.bind(h.queue)
  let fails = true
  vi.spyOn(h.queue, 'inspectInput').mockImplementation(async selector => {
    if (fails && 'key' in selector && selector.key.kind === 'prompt' && selector.key.submissionId === 'first-wait') {
      throw Object.assign(new Error('The first original input cannot be read'), { code: 'MESSAGE_QUEUE_UNAVAILABLE' })
    }
    return read(selector)
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await h.wake()
    expect(h.writes).not.toHaveBeenCalled()
    if (release === 'stopped') {
      fails = false
      await h.rpc.call('agent.input.stop', { ref: first.control.ref, cancelOperationId: 'stop-first-wait' })
    } else {
      for (const delay of [150, 600, 2_400, 9_600]) {
        await vi.advanceTimersByTimeAsync(delay)
        await h.settled()
      }
    }
    await h.settled()
    expect(await h.read('next-wait')).toMatchObject({ ref: next.control.ref, status: 'terminal-confirmed' })
    expect(h.writes.mock.calls.map(([, request]) => request.data)).toEqual(['\u001b[200~' + h.wire('next-wait') + '\u001b[201~', '\r'])
    expect(await h.read('first-wait')).toMatchObject({ ref: first.control.ref, status: release === 'stopped' ? 'stopped' : 'waiting' })
  } finally {
    vi.useRealTimers()
  }
})

it('first delivers a retained human input on the verified resumed Session and exposes the actual admission through the original RPC key', async () => {
  const h = await fixture(), saved = await h.save('accepted-human'), resumed = await h.resumeFacts()
  await h.wake()
  const receipt = await h.read('accepted-human'), actualKey = { ...saved.intent.key, expectedRun: resumed.run }
  expect(receipt).toMatchObject({ key: saved.intent.key, ref: saved.control.ref, status: 'terminal-confirmed',
    control: { state: 'dispatch-authorized', deliveryKey: actualKey }, admission: { run: resumed.run, admission: { inputKey: actualKey,
      inputDispatch: { ref: saved.control.ref, deliveryKey: actualKey } } } })
  expect(parseAgentInputSubmissionReceipt(receipt)).toEqual(receipt)
  expect(h.writes.mock.calls.map(([id]) => id)).toEqual([resumed.run.runId, resumed.run.runId])
  const wire = renderHumanMessage(promptMessageId(saved.intent.key), h.input('accepted-human').prompt)
  expect(h.writes.mock.calls.map(([, op]) => op.data)).toEqual(['\u001b[200~' + wire + '\u001b[201~', '\r'])
  expect(h.beforeWrites).toHaveLength(2)
  for (const before of h.beforeWrites) {
    expect(before.intent).toEqual(saved.intent)
    expect(before.control).toMatchObject({ ref: saved.control.ref, state: 'dispatch-authorized', deliveryKey: actualKey, gateId: receipt.control.gateId })
  }
  const mailbox = await h.rpc.call('agent.input.ls', { hostId: 'local', agentSessionId: 'recipient' })
  expect(mailbox.items).toHaveLength(1)
  expect(mailbox.items[0]).toMatchObject({ kind: 'item', item: { kind: 'controlled', intent: { key: saved.intent.key }, receipt: { key: saved.intent.key } } })
  await h.wake('connection'); await h.wake()
  expect(h.writes).toHaveBeenCalledTimes(2)
  expect(await h.client.inspectAgentPromptSubmission(saved.intent.key)).toBeNull()
  expect(await h.queue.inspectInput({ key: actualKey })).toBeNull()
  expect(await h.queue.resolveInputOwnerKey(actualKey)).toEqual(saved.intent.key)
  const { admissionIntent: _manual, ...uncontrolled } = h.input('accepted-human')
  const bypass = await h.client.submitAgentPrompt({ ...uncontrolled, expectedRun: resumed.run,
    afterSubmissionId: null }).then(() => null, error => error)
  expect(bypass).toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  expect(h.writes).toHaveBeenCalledTimes(2)
})

it('reopens Core over the original journal and resumes an enabled human wait without a second submit', async () => {
  const h = await fixture(), saved = await h.save('reopened-human')
  await h.reopen(); const resumed = await h.resumeFacts(); await h.wake('connection')
  expect(await h.read('reopened-human')).toMatchObject({ ref: saved.control.ref, key: saved.intent.key, status: 'terminal-confirmed',
    control: { deliveryKey: { ...saved.intent.key, expectedRun: resumed.run } } })
  expect(h.writes).toHaveBeenCalledTimes(2)
})

it('reopens an enabled same-Run human wait after a connection loss without requiring semantic recovery', async () => {
  const h = await fixture(), saved = await h.save('same-run')
  await h.reopen(); await h.wake('connection')
  expect(await h.read('same-run')).toMatchObject({ ref: saved.control.ref, status: 'terminal-confirmed' })
  expect((await h.read('same-run')).control.deliveryKey).toBeUndefined()
  expect(h.writes.mock.calls.every(([id]) => id === h.original.run.runId)).toBe(true)
})

it.each(['native-target', 'provider', 'executor', 'missing-chain', 'ambiguous-chain'] as const)('retains unclaimed input when the recovered %s cannot establish the original target', async mismatch => {
  const h = await fixture(), saved = await h.save('unconfirmed-target')
  await h.resumeFacts(next => {
    if (mismatch === 'native-target') return { ...next, nativeHandle: { ...h.nativeHandle, sessionId: 'another-native' } }
    if (mismatch === 'provider') return { ...next, providerId: 'claude', nativeHandle: { ...h.nativeHandle, providerId: 'claude' } }
    if (mismatch === 'executor') return { ...next, executorId: 'another-executor' }
    if (mismatch === 'missing-chain') { const { continuity: _current, continuityOperations: _operations, ...without } = next; return without }
    return { ...next, continuityOperations: { ...next.continuityOperations, conflicting: { ...next.continuity!, operationId: 'conflicting', previousRun: { runId: 'unrelated-run' } } } }
  })
  await h.wake(); await h.wake('connection')
  expect(h.writes).not.toHaveBeenCalled()
  const receipt = await h.read('unconfirmed-target')
  expect(receipt).toMatchObject({ ref: saved.control.ref, status: 'waiting', admission: null })
  expect(receipt.control.deliveryKey).toBeUndefined()
  expect((await h.queue.inspectInput({ key: saved.intent.key }))?.intent).toEqual(saved.intent)
})

it.each(['stopped', 'authorized-unknown'] as const)('does not reconstruct a %s wait after reopening on a recovered Session', async state => {
  const h = await fixture(), saved = await h.save('retained-control')
  if (state === 'stopped') await h.client.stopAgentInputWaiting({ ref: saved.control.ref, cancelOperationId: 'original-stop' })
  else await h.queue.authorizeInputDispatch(saved.control.ref)
  await h.reopen(); await h.resumeFacts(); await h.wake('connection')
  const receipt = await h.read('retained-control')
  expect(receipt).toMatchObject({ ref: saved.control.ref, status: state === 'stopped' ? 'stopped' : 'unknown' })
  expect(h.writes).not.toHaveBeenCalled()
  expect(receipt.control.deliveryKey).toBeUndefined()
})

it.each(['generic', 'CTXMUX_UNAVAILABLE'] as const)('retains an actual unknown original byte claim across semantic recovery without dispatching it again (%s)', async failure => {
  const h = await fixture(); h.connect()
  h.loseReply(failure === 'generic' ? undefined : new AgentMuxError('Runtime reply unavailable after the write', failure))
  const saved = await h.client.submitAgentPrompt(h.input('unknown-applied')) as AgentInputSubmissionReceipt
  await h.settled()
  expect(await h.read('unknown-applied')).toMatchObject({ status: 'unknown', ref: saved.ref })
  expect(h.writes).toHaveBeenCalledTimes(1)
  await h.reopen(); await h.resumeFacts(); await h.wake('connection')
  expect(await h.read('unknown-applied')).toMatchObject({ status: 'unknown', ref: saved.ref })
  expect(h.writes).toHaveBeenCalledTimes(1)
})

it('does not reconstruct nonhuman prompt authority from a durable source flag', async () => {
  const h = await fixture(), saved = await h.save('nonhuman', false)
  await h.reopen(); await h.resumeFacts(); await h.wake('connection')
  expect(await h.read('nonhuman')).toMatchObject({ ref: saved.control.ref, status: 'waiting', admission: null })
  expect(h.writes).not.toHaveBeenCalled()
})

it('keeps a live author check out of cold recovery and rejoins the same input only with current authority', async () => {
  const h = await fixture(), originalAuthority = vi.fn(async () => {})
  const saved = await h.client.submitAgentPrompt(h.input('live-human'), { assertCurrent: originalAuthority }) as AgentInputSubmissionReceipt
  await h.settled(); expect(saved.status).toBe('waiting'); expect(h.writes).not.toHaveBeenCalled()
  const oldChecks = originalAuthority.mock.calls.length
  await h.reopen(); await h.wake('connection')
  expect(await h.read('live-human')).toMatchObject({ key: saved.key, ref: saved.ref, status: 'waiting', admission: null })
  expect(h.writes).not.toHaveBeenCalled(); expect(originalAuthority).toHaveBeenCalledTimes(oldChecks)
  const currentAuthority = vi.fn(async () => {})
  await h.client.rejoinAgentInputWaiting({ ref: saved.ref }, { assertCurrent: currentAuthority }); await h.settled()
  expect(await h.read('live-human')).toMatchObject({ key: saved.key, status: 'terminal-confirmed' })
  expect(currentAuthority).toHaveBeenCalled(); expect(h.writes).toHaveBeenCalledTimes(2)
})

it('first delivers the retained input when the public resume lifecycle publishes its committed original Session', async () => {
  const h = await fixture(), saved = await h.save('lifecycle-human')
  const resumed = await h.resume(); await h.settled()
  expect(resumed.continuity).toMatchObject({ kind: 'resumed', previousRun: h.original.run, newRun: resumed.run, nativeTarget: h.nativeHandle })
  expect(await h.read('lifecycle-human')).toMatchObject({ key: saved.intent.key, ref: saved.control.ref, status: 'terminal-confirmed',
    control: { deliveryKey: { ...saved.intent.key, expectedRun: resumed.run } }, admission: { run: resumed.run } })
  expect(h.writes.mock.calls.map(([id]) => id)).toEqual([resumed.run.runId, resumed.run.runId])
  expect(h.writes.mock.calls[0]![1].data).toBe('\u001b[200~' + h.wire('lifecycle-human') + '\u001b[201~')
})

it.each(['agent', 'external'] as const)('does not reconstruct %s message authority when Core reopens', async author => {
  const h = await fixture()
  const external: AgentExternalMessageAuthor = { kind: 'external', connectionId: 'connection',
    actor: { application: { domain: 'example.test', appId: 'app' }, idType: 'user-id', userId: 'external-user' },
    externalConversationId: 'room', externalMessageId: 'external-message', bindingId: 'binding', bindingRevision: 1, grantId: 'grant', grantRevision: 1 }
  const sender: AgentMuxMessageIdentity = author === 'agent' ? { kind: 'agent-session', agentSessionId: 'sender' } : external
  const envelope: AgentMuxMessageEnvelope = { schema: 'agentmux.a2a.v1', messageId: 'foreign-input', operationId: 'foreign-send', createdAt: 1,
    sender, recipient: { kind: 'agent-session', agentSessionId: 'recipient' }, senderSessionId: author === 'agent' ? 'sender' : null,
    senderRunId: author === 'agent' ? 'run-sender' : null, recipientSessionId: 'recipient', recipientRunId: h.original.run.runId,
    threadId: 'thread', correlationId: 'correlation', replyTo: null, workspaceId: null, body: 'Original foreign input' }
  const assertCurrent = vi.fn(async () => {})
  const saved = await h.client.submitAgentMessage({ agentSessionId: 'recipient', envelope,
    admissionIntent: { kind: 'manual-actor', expectedRun: h.original.run }, execution: 'immediate',
    ...(author === 'agent' ? { caller: h.credentials } : {}) }, author === 'external' ? { externalAuthor: { identity: external, assertCurrent } } : undefined) as AgentInputSubmissionReceipt
  await h.settled(); expect(saved.status).toBe('waiting'); expect(h.writes).not.toHaveBeenCalled()
  const checks = assertCurrent.mock.calls.length
  await h.reopen(); await h.resumeFacts(); await h.wake('connection')
  const receipt = (await h.rpc.call('agent.input.inspect', { key: saved.key })).input!
  expect(receipt).toMatchObject({ key: saved.key, ref: saved.ref, status: 'waiting', admission: null })
  expect(receipt.control.deliveryKey).toBeUndefined()
  expect(h.writes).not.toHaveBeenCalled(); expect(assertCurrent).toHaveBeenCalledTimes(checks)
})

it('keeps the actual dispatch Run frozen when its byte outcome is unknown and the Session resumes again', async () => {
  const h = await fixture(), saved = await h.save('frozen-delivery'), first = await h.resumeFacts()
  h.loseReply(); await h.wake()
  const claimed = await h.read('frozen-delivery')
  expect(claimed).toMatchObject({ key: saved.intent.key, ref: saved.control.ref, status: 'unknown',
    control: { state: 'dispatch-authorized', deliveryKey: { ...saved.intent.key, expectedRun: first.run } }, admission: { run: first.run } })
  expect(h.writes).toHaveBeenCalledTimes(1)
  await h.reopen(); const second = await h.resumeFacts(); await h.wake('connection')
  const after = await h.read('frozen-delivery')
  expect(after).toMatchObject({ key: saved.intent.key, ref: saved.control.ref, status: 'unknown', control: claimed.control, admission: { run: first.run } })
  expect(second.run).not.toEqual(first.run); expect(h.writes).toHaveBeenCalledTimes(1)
})

it('discards a late preclaim Run observation after the Session moves and authorizes only the current recovery target', async () => {
  const h = await fixture(), saved = await h.save('late-preparation'), first = await h.resumeFacts()
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve }), released = new Promise<void>(resolve => { release = resolve })
  const originalStatus = h.inner.kernel.status as (id: string) => Promise<ReturnType<typeof h.run>>
  let held = false
  h.inner.kernel.status = vi.fn(async (id: string) => {
    const observed = await originalStatus(id)
    if (!held && id === first.run.runId) { held = true; enter(); await released }
    return observed
  })
  const firstWake = h.wake(); await entered
  expect((await h.read('late-preparation')).control.state).toBe('enabled')
  const current = await h.resumeFacts(), nextWake = h.wake()
  release(); await Promise.all([firstWake, nextWake])
  const receipt = await h.read('late-preparation')
  expect(receipt, JSON.stringify(receipt)).toMatchObject({ key: saved.intent.key, ref: saved.control.ref, status: 'terminal-confirmed',
    control: { deliveryKey: { ...saved.intent.key, expectedRun: current.run } }, admission: { run: current.run } })
  expect(h.writes.mock.calls.map(([id]) => id)).toEqual([current.run.runId, current.run.runId])
})

it.each(['connection', 'backoff'] as const)('retains the original wait after a failed target observation and resumes on %s', async recovery => {
  const h = await fixture(), saved = await h.save('target-observation'), first = await h.resumeFacts()
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve }), released = new Promise<void>(resolve => { release = resolve })
  const originalStatus = h.inner.kernel.status as (id: string) => Promise<ReturnType<typeof h.run>>
  let held = false
  h.inner.kernel.status = vi.fn(async (id: string) => {
    const observed = await originalStatus(id)
    if (!held && id === first.run.runId) { held = true; enter(); await released }
    return observed
  })
  const pending = h.wake(); await entered
  const current = await h.resumeFacts()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    // The delayed old Run read fails its binding before Core rechecks the current
    // target. Fail that exact Store observation once, leaving the journal healthy.
    const metadata = vi.spyOn(h.store, 'readMetadata').mockRejectedValueOnce(new Error('Current target observation unavailable'))
    release(); await pending
    expect(metadata.mock.calls[0]).toEqual(['recipient'])
    metadata.mockRestore()
    const waiting = await h.read('target-observation')
    expect(waiting).toMatchObject({ key: saved.intent.key, ref: saved.control.ref, status: 'waiting', admission: null,
      control: { state: 'enabled', waiting: { phase: 'service', reason: 'observation-failed', wake: 'session-restored',
        observation: { phase: 'current-target' }, failure: { message: 'Current target observation unavailable' } } } })
    expect(h.writes).not.toHaveBeenCalled()
    if (recovery === 'connection') await h.wake('connection')
    await vi.advanceTimersByTimeAsync(1_000)
    await h.settled()
    expect(await h.read('target-observation')).toMatchObject({ key: saved.intent.key, ref: saved.control.ref, status: 'terminal-confirmed',
      control: { deliveryKey: { ...saved.intent.key, expectedRun: current.run } }, admission: { run: current.run } })
    expect(h.writes.mock.calls.map(([id]) => id)).toEqual([current.run.runId, current.run.runId])
  } finally { vi.useRealTimers() }
})

it.each(['metadata', 'resumed', 'status', 'preclaim', 'stop'] as const)('rechecks the original wait after one failed first target read (%s)', async fault => {
  const h = await fixture(), id = 'first-read', saved = await h.save(id)
  const current = fault === 'resumed' ? (await h.resumeFacts()).run : saved.intent.key.expectedRun
  const owner = h.client as unknown as { currentStoredAgentSession(id: string): Promise<AgentMuxStoredAgentSession> }
  const reader = vi.spyOn(owner, 'currentStoredAgentSession')
  const status = vi.mocked(h.inner.kernel.status as (id: string) => Promise<ReturnType<typeof h.run>>)
  if (fault === 'metadata' || fault === 'resumed') reader.mockRejectedValueOnce(new Error('Current target observation unavailable'))
  else {
    if (fault === 'preclaim') status.mockResolvedValueOnce(h.run(current.runId))
    status.mockRejectedValueOnce(new AgentMuxError('Runtime status unavailable', 'CTXMUX_UNAVAILABLE'))
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await h.wake()
    expect(reader.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(await h.read(id)).toMatchObject({ ref: saved.control.ref, status: 'waiting', observation: 'owned', admission: null,
      control: { state: 'enabled', waiting: { phase: 'service', reason: 'observation-failed', wake: 'session-restored' } } })
    expect(h.writes).not.toHaveBeenCalled()
    if (fault === 'stop') await h.rpc.call('agent.input.stop', { ref: saved.control.ref, cancelOperationId: 'stop-first-read' })
    await vi.advanceTimersByTimeAsync(500)
    await h.settled()
    expect(await h.read(id)).toMatchObject({ ref: saved.control.ref, status: fault === 'stop' ? 'stopped' : 'terminal-confirmed' })
    await vi.advanceTimersByTimeAsync(60_000)
    await h.settled()
    expect(h.writes.mock.calls.map(([id]) => id)).toEqual(fault === 'stop' ? [] : [current.runId, current.runId])
    if (fault === 'resumed') expect(await h.read(id)).toMatchObject({ key: saved.intent.key,
      control: { deliveryKey: { ...saved.intent.key, expectedRun: current } }, admission: { run: current } })
  } finally { vi.useRealTimers() }
})

it('does not grant an unverified successor after the first target read fails', async () => {
  const h = await fixture(), id = 'unverified-first-read', saved = await h.save(id)
  await h.resumeFacts(({ nativeBinding: _, ...next }) => next)
  const owner = h.client as unknown as { currentStoredAgentSession(id: string): Promise<AgentMuxStoredAgentSession> }
  const reader = vi.spyOn(owner, 'currentStoredAgentSession').mockRejectedValueOnce(new Error('Current target observation unavailable'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await h.wake()
    const reads = reader.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    await h.settled()
    expect(reader).toHaveBeenCalledTimes(reads)
    expect(await h.read(id)).toMatchObject({ ref: saved.control.ref, status: 'waiting', admission: null,
      control: { state: 'enabled', waiting: { reason: 'session-resume-needed' } } })
    expect(h.writes).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it.each(['continue', 'stop'] as const)('backs off a stale target without blocking newer input on the same Run (%s)', async action => {
  const h = await fixture(), id = 'transient-target', saved = await h.save(id)
  const status = vi.mocked(h.inner.kernel.status as (id: string) => Promise<ReturnType<typeof h.run>>)
  const stale = new AgentMuxError('Target observation lost its stable view', 'STALE_AGENT_SESSION')
  status.mockRejectedValueOnce(stale).mockRejectedValueOnce(stale)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await h.wake()
    const waiting = await h.read(id)
    expect(waiting).toMatchObject({ ref: saved.control.ref, status: 'waiting', observation: 'owned',
      control: { waiting: { reason: 'session-resume-needed' } } })
    expect(status).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(500)
    await h.settled()
    expect(status).toHaveBeenCalledTimes(2)
    expect(await h.read(id)).toMatchObject({ ref: waiting.ref, status: 'waiting', observation: 'owned' })
    await vi.advanceTimersByTimeAsync(500)
    await h.settled()
    expect(status).toHaveBeenCalledTimes(2)
    await h.client.submitAgentPrompt(h.input('newer'))
    await h.settled()
    expect((await h.read('newer')).status).toBe('terminal-confirmed')
    expect(h.writes).toHaveBeenCalledTimes(2)
    if (action === 'stop') await h.rpc.call('agent.input.stop', { ref: waiting.ref, cancelOperationId: 'stop-stale-target' })
    await vi.advanceTimersByTimeAsync(500)
    await h.settled()
    expect(await h.read(id)).toMatchObject({ ref: waiting.ref, status: action === 'stop' ? 'stopped' : 'terminal-confirmed' })
    expect(h.writes).toHaveBeenCalledTimes(action === 'stop' ? 2 : 4)
    const calls = status.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    await h.settled()
    expect(status).toHaveBeenCalledTimes(calls)
  } finally { vi.useRealTimers() }
})

it.each(['reconnect', 'quiet recovery', 'stale on reconnect', 'unverified successor', 'stop'] as const)('keeps a cold original through a prolonged Runtime read outage (%s)', async action => {
  const h = await fixture(), id = 'cold-runtime-gap', saved = await h.save(id)
  await h.reopen()
  const client = h.client as unknown as typeof h.inner
  const status = vi.mocked(client.kernel.status as (id: string) => Promise<ReturnType<typeof h.run>>)
  status.mockRejectedValue(new AgentMuxError('Run observation unavailable', 'CTXMUX_UNAVAILABLE'))
  const queue = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const pages = vi.spyOn(queue, 'readRestorablePromptInputs')
  const dispatch = vi.spyOn(queue, 'authorizeInputDispatch')
  const reconnect = () => Promise.all(Array.from({ length: 32 }, () => h.wake('connection')))
  const advance = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await h.settled() }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await h.wake('connection')
    const coldReads = pages.mock.calls.length
    expect(coldReads).toBeGreaterThan(0)
    // Exhaust the old 15.5 second target-observation window. No new inputs,
    // user retries or Session changes will help the original across this gap.
    for (const delay of [500, 1_000, 2_000, 4_000, 8_000]) await advance(delay)
    expect(status).toHaveBeenCalledTimes(6)
    expect(h.writes).not.toHaveBeenCalled()
    expect(await h.read(id)).toMatchObject({ key: saved.intent.key, ref: saved.control.ref,
      status: 'waiting', admission: null, control: { state: 'enabled' } })
    if (action === 'reconnect') {
      const before = status.mock.calls.length
      await reconnect()
      expect(status.mock.calls.length - before).toBeGreaterThan(0)
      expect(status.mock.calls.length - before).toBeLessThanOrEqual(2)
    } else if (action === 'quiet recovery') {
      // Each slow probe waits 75–90 seconds, even if the first one also fails.
      await advance(74_999)
      expect(status).toHaveBeenCalledTimes(6)
      await advance(15_001)
      expect(status).toHaveBeenCalledTimes(7)
      await advance(90_000)
      expect(status).toHaveBeenCalledTimes(8)
      expect((await h.read(id)).observation).toBe('owned')
    }
    expect(dispatch).not.toHaveBeenCalled()
    if (action === 'stop') await h.rpc.call('agent.input.stop', { ref: saved.control.ref, cancelOperationId: 'stop-cold' })
    const checks = status.mock.calls.length
    status.mockImplementation(async runId => h.run(runId))
    if (action === 'stale on reconnect' || action === 'unverified successor') {
      // The network outage must not spend the separate, bounded target checks.
      status.mockRejectedValueOnce(new AgentMuxError('One stale target view', 'STALE_AGENT_SESSION'))
      await h.wake('connection')
      expect((await h.read(id)).observation).toBe('owned')
      expect(h.writes).not.toHaveBeenCalled()
      if (action === 'unverified successor') await h.resumeFacts(({ nativeBinding: _, ...next }) => next)
      await advance(500)
      expect(h.writes).toHaveBeenCalledTimes(action === 'unverified successor' ? 0 : 2)
    } else if (action !== 'quiet recovery') {
      await reconnect()
      expect(h.writes).toHaveBeenCalledTimes(action === 'stop' ? 0 : 2)
    }
    await advance(90_000)
    const receipt = await h.read(id)
    const outcome = action === 'stop' ? 'stopped' : action === 'unverified successor' ? 'waiting' : 'terminal-confirmed'
    expect(receipt).toMatchObject({ key: saved.intent.key, ref: saved.control.ref, status: outcome })
    if (action === 'unverified successor') expect(receipt).toMatchObject({ admission: null,
      control: { state: 'enabled', waiting: { reason: 'session-resume-needed' } } })
    expect(receipt.control.retry).toBeUndefined()
    expect(dispatch).toHaveBeenCalledTimes(outcome === 'terminal-confirmed' ? 1 : 0)
    expect(pages).toHaveBeenCalledTimes(coldReads)
    expect(h.writes.mock.calls.map(([run, op]) => [run, op.data])).toEqual(outcome === 'terminal-confirmed' ? [
      [h.original.run.runId, '\u001b[200~' + h.wire(id) + '\u001b[201~'], [h.original.run.runId, '\r']
    ] : [])
    if (action === 'stop') expect(status).toHaveBeenCalledTimes(checks)
  } finally { vi.useRealTimers() }
})

it.each(['resume', 'stop', 'revoke'] as const)('parks the original input after a confirmed Run exit until semantic recovery (%s)', async action => {
  const h = await fixture(), id = 'confirmed-exit'
  h.exitRun()
  let revoked = false
  const release = vi.fn(), assertCurrent = vi.fn(async () => {
    if (revoked) throw new AgentMuxError('Original restriction changed', 'CONTROL_FORBIDDEN')
  })
  const saved = await h.client.submitAgentPrompt(h.input(id), {
    retainAcceptedInputAuthority: async () => ({ assertCurrent, release })
  }) as AgentInputSubmissionReceipt
  await h.settled()
  const waiting = { key: h.key(id), ref: saved.ref, status: 'waiting', observation: 'owned', admission: null,
    control: { state: 'enabled', waiting: { reason: 'session-resume-needed', failure: { code: 'STALE_AGENT_SESSION' } } } }
  const status = vi.mocked(h.inner.kernel.status as (id: string) => Promise<ReturnType<typeof h.run>>)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await h.wake()
    expect(await h.read(id)).toMatchObject(waiting)
    expect(status).toHaveBeenCalledOnce()
    for (const delay of [500, 1_000, 2_000, 4_000, 8_000, 90_000]) {
      await vi.advanceTimersByTimeAsync(delay)
      await h.settled()
    }
  } finally { vi.useRealTimers() }
  expect(await h.read(id)).toMatchObject(waiting)
  expect(status).toHaveBeenCalledOnce()
  expect(h.writes).not.toHaveBeenCalled()
  expect(release).not.toHaveBeenCalled()

  if (action === 'stop') await h.client.stopAgentInputWaiting({ ref: saved.ref, cancelOperationId: 'stop-before-recovery' })
  revoked = action === 'revoke'
  const current = await h.resumeFacts()
  await h.wake()
  const receipt = await h.read(id)
  expect(receipt).toMatchObject({ ref: saved.ref, key: saved.key })
  if (action === 'resume') {
    expect(receipt).toMatchObject({ status: 'terminal-confirmed', admission: { run: current.run } })
    expect(h.writes.mock.calls.map(([run, op]) => [run, op.data])).toEqual([
      [current.run.runId, '\u001b[200~' + h.wire(id) + '\u001b[201~'], [current.run.runId, '\r']
    ])
  } else {
    expect(receipt).toMatchObject(action === 'stop' ? { status: 'stopped' } : {
      status: 'waiting', observation: 'rejoin-needed', control: { waiting: { phase: 'authorization' } }
    })
    expect(h.writes).not.toHaveBeenCalled()
  }
  expect(release).toHaveBeenCalledOnce()
})

it('returns the original wait to its owner when target rechecks make no progress', async () => {
  const h = await fixture(), id = 'stale-target', saved = await h.save(id)
  const status = vi.mocked(h.inner.kernel.status as (id: string) => Promise<ReturnType<typeof h.run>>)
  status.mockRejectedValue(new AgentMuxError('Target observation remains stale', 'STALE_AGENT_SESSION'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await h.wake()
    for (const delay of [500, 1_000, 2_000, 4_000, 8_000]) {
      await vi.advanceTimersByTimeAsync(delay)
      await h.settled()
    }
    await vi.advanceTimersByTimeAsync(60_000)
    await h.settled()
    expect(status).toHaveBeenCalledTimes(6)
    expect(h.writes).not.toHaveBeenCalled()
    expect(await h.read(id)).toMatchObject({ ref: saved.control.ref, status: 'waiting', observation: 'rejoin-needed', continuation: 'rejoin-wait' })
  } finally { vi.useRealTimers() }
  status.mockImplementation(async runId => h.run(runId))
  await h.client.rejoinAgentInputWaiting({ ref: saved.control.ref, scope: 'wake-only' })
  await h.settled()
  expect(await h.read(id)).toMatchObject({ ref: saved.control.ref, status: 'terminal-confirmed' })
  expect(h.writes).toHaveBeenCalledTimes(2)
})

it('replaces a stale local observer after a peer stops and reopens the same input', async () => {
  const h = await fixture(), id = 'peer-reopens-wait'
  const { control: { ref } } = await h.save(id)
  expect(h.client.isObservingAgentInput(ref)).toBe(true)
  const { stdout } = await promisify(execFile)(process.execPath, [
    fileURLToPath(new URL('fixtures/message-wait-peer.mjs', import.meta.url)), h.queue.path, JSON.stringify(ref)])
  const next = JSON.parse(stdout) as typeof ref
  expect(next).toEqual({ key: ref.key, waitGeneration: 2 })
  expect(await h.read(id)).toMatchObject({ ref: next, observation: 'rejoin-needed', continuation: 'rejoin-wait' })
  await h.rpc.call('agent.input.rejoin', { ref: next, scope: 'wake-only' })
  await h.settled()
  expect(h.client.isObservingAgentInput(ref)).toBe(false)
  expect(h.client.isObservingAgentInput(next)).toBe(true)
  await h.rpc.call('agent.input.stop', { ref, cancelOperationId: 'late-stop' })
  await h.wake('connection')
  expect(await h.read(id)).toMatchObject({ ref: next, status: 'terminal-confirmed' })
  expect(h.writes).toHaveBeenCalledTimes(2)
})

it.each([
  'same generation', 'peer reopens', 'changed journal', 'changed gate', 'unavailable'
])('reconciles a claim read after the original control snapshot (%s)', async scenario => {
  const h = await fixture(), id = 'claim-during-inspection'
  const { control: { ref } } = await h.save(id)
  const captured = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const observe = h.queue.observeInput.bind(h.queue)
  const lookup = vi.spyOn(h.queue, 'observeInput').mockImplementationOnce(async (...args) => {
    const saved = await observe(...args)
    captured.resolve()
    await release.promise
    return saved
  })
  const delayed = h.client.inspectAgentInput({ key: ref.key })
  await captured.promise
  let next = ref
  try {
    if (scenario === 'peer reopens') {
      const peer = new DurableAgentMuxMessageQueue(h.queue.path)
      await peer.stopInputWaiting(ref, 'stop-before-claim', false)
      next = await peer.reenableInputWaiting(ref)
      await h.rpc.call('agent.input.rejoin', { ref: next, scope: 'wake-only' })
    }
    await h.wake('connection')
    if (scenario === 'changed journal' || scenario === 'changed gate' || scenario === 'unavailable') {
      lookup.mockImplementationOnce(async (...args) => {
        if (scenario === 'unavailable') throw new Error('Journal read failed')
        const current = (await observe(...args))!
        if (scenario === 'changed journal') current.entry.controlPosition!.incarnation = 'other'
        else current.entry.control.gateId = 'other'
        return current
      })
    }
  } finally { release.resolve() }
  const late = (await delayed)!
  lookup.mockRestore()
  const current = await h.read(id)
  expect(current).toMatchObject({ ref: next, status: 'terminal-confirmed' })
  expect(projectInputReceipt(late, current)).toEqual(current)
  if (scenario === 'same generation' || scenario === 'peer reopens') {
    expect(late).toMatchObject({ ref: next, control: current.control, controlPosition: current.controlPosition,
      status: 'terminal-confirmed', admission: { admission: { inputDispatch: { ref: next, gateId: current.control.gateId } } } })
  } else {
    expect(late).toMatchObject({ ref, status: 'unknown', admission: null, admissionFailure: expect.any(Object) })
    expect(late.continuation).toBeUndefined()
  }
  expect(h.writes).toHaveBeenCalledTimes(2)
})

it('does not return a cached stop receipt to a colliding producer after reopen', async () => {
  const h = await fixture(), id = 'producer-collision'
  const { control: { ref } } = await h.save(id)
  const stopped = await h.queue.stopInputWaiting(ref, 'cancel-same', false)
  const peer = new DurableAgentMuxMessageQueue(h.queue.path)
  const alias = { ...ref, key: { kind: 'message' as const, agentSessionId: ref.key.agentSessionId, expectedRun: ref.key.expectedRun, messageId: id } }
  await expect(peer.stopInputWaiting(alias, 'cancel-same', false)).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  expect(await peer.stopInputWaiting(ref, 'cancel-same', false)).toEqual(stopped)
  expect(h.writes).not.toHaveBeenCalled()
})

it('freezes SDK admission, mailbox, change and stop identities before asynchronous reads', async () => {
  const h = await fixture(), id = 'freeze-reads'
  const saved = await h.save(id)
  const key = h.key(id), query = { agentSessionId: 'recipient' }
  const read = vi.spyOn(h.store, 'readPromptAdmission')
  const admission = h.client.inspectAgentPromptSubmission(key)
  key.agentSessionId = 'sender'
  key.submissionId = 'replacement'
  expect(await admission).toBeNull()
  expect(read).toHaveBeenCalledWith('recipient', h.original.run, id)
  const mailbox = h.client.readAgentInputMailbox(query)
  const changes = h.client.readAgentInputChanges(query)
  query.agentSessionId = 'sender'
  expect((await mailbox).agentSessionId).toBe('recipient')
  expect((await changes).agentSessionId).toBe('recipient')
  const request = { ref: saved.control.ref, cancelOperationId: 'original-stop' }
  const stop = h.client.stopAgentInputWaiting(request)
  request.cancelOperationId = 'replacement-stop'
  expect((await stop).cancelOperationId).toBe('original-stop')
  expect(h.writes).not.toHaveBeenCalled()
})

it('does not downgrade a gate when an earlier confirmed wait arrives after an observed dispatch', async () => {
  const h = await fixture(), id = 'late-wait'
  const saved = await h.save(id)
  const initial = await h.read(id)
  await h.queue.authorizeInputDispatch(saved.control.ref)
  const gate = parseAgentInputSubmissionReceipt({ ...await h.read(id), persistence: 'observed' })
  expect(gate.control.state).toBe('dispatch-authorized')
  expect(projectInputReceipt(gate, initial)).toEqual(gate)
  expect(projectInputReceipt(gate, await h.read(id)).persistence).toBe('confirmed')
  expect(h.writes).not.toHaveBeenCalled()
})

it('keeps the newest observer when authority retention for an older generation finishes late', async () => {
  const h = await fixture(), id = 'late-authority'
  const { control: { ref } } = await h.save(id)
  const peer = new DurableAgentMuxMessageQueue(h.queue.path)
  await peer.stopInputWaiting(ref, 'stop-first', false)
  const second = await peer.reenableInputWaiting(ref)
  const started = Promise.withResolvers<void>(), unblock = Promise.withResolvers<void>()
  const release = vi.fn(), staleCheck = vi.fn(async () => {})
  const late = h.client.rejoinAgentInputWaiting({ ref: second, scope: 'wake-only' }, {
    retainAcceptedInputAuthority: async () => {
      started.resolve()
      await unblock.promise
      return { release, assertCurrent: staleCheck }
    }
  })
  try {
    await started.promise
    await peer.stopInputWaiting(second, 'stop-second', false)
    const latest = await peer.reenableInputWaiting(second)
    await h.client.rejoinAgentInputWaiting({ ref: latest, scope: 'wake-only' })
    await h.settled()
    unblock.resolve()
    await late
    expect(h.client.isObservingAgentInput(latest)).toBe(true)
    expect(release).toHaveBeenCalledOnce()
    await h.wake('connection')
    expect(await h.read(id)).toMatchObject({ ref: latest, status: 'terminal-confirmed' })
    expect(h.writes).toHaveBeenCalledTimes(2)
    expect(staleCheck).not.toHaveBeenCalled()
  } finally { unblock.resolve() }
})

it('returns the control position over Unix and accepts legacy snapshots without trusting malformed positions', async () => {
  const h = await fixture(), id = 'control-position'
  const saved = await h.save(id)
  const current = await h.read(id)
  expect(current.controlPosition).toMatchObject({ queueId: h.queue.queueId, incarnation: expect.any(String) })
  expect(current.controlPosition!.sequence).toBeGreaterThanOrEqual(saved.sequence)
  const { controlPosition, observationPosition, ...legacy } = current
  expect(observationPosition).toMatchObject({ ownerId: expect.any(String), sequence: expect.any(Number) })
  for (const invalid of [{ ownerId: '', sequence: 1 }, { ownerId: 'a', sequence: 0 }, { ownerId: 'a', sequence: 1.1 },
    { ownerId: 'a', sequence: Number.MAX_SAFE_INTEGER + 1 }, { ownerId: 'a', sequence: 1, extra: 1 }]) {
    expect(() => parseAgentInputSubmissionReceipt({ ...current, observationPosition: invalid }))
      .toThrowError(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  }
  expect(parseAgentInputSubmissionReceipt(legacy)).toEqual(legacy)
  for (const sequence of [0, -1, 1.1, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => parseAgentInputSubmissionReceipt({ ...current, controlPosition: { ...controlPosition, sequence } }))
      .toThrowError(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  }
  await h.rpc.call('agent.input.stop', { ref: current.ref, cancelOperationId: 'position-stop' })
  expect((await h.read(id)).controlPosition!.sequence).toBeGreaterThan(controlPosition!.sequence)
})

it.each(['wake-only', 'full'] as const)('keeps a manual rejoin through the last stale storage failure (%s)', async mode => {
  const h = await fixture(), id = 'manual-during-storage'
  const { control: { ref } } = await h.save(id)
  const read = h.queue.inspectInput.bind(h.queue)
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let last = false
  const fault = vi.spyOn(h.queue, 'inspectInput').mockImplementation(async () => {
    if (last) { started.resolve(); await release.promise }
    throw Object.assign(new Error('Storage observation unavailable'), { code: 'MESSAGE_QUEUE_UNAVAILABLE' })
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await h.wake()
    for (const delay of [150, 600, 2_400]) { await vi.advanceTimersByTimeAsync(delay); await h.settled() }
    last = true
    await vi.advanceTimersByTimeAsync(9_600)
    await started.promise
    fault.mockImplementation(read)
    const click = () => h.rpc.call('agent.input.rejoin', { ref, ...(mode === 'wake-only' ? { scope: mode } : {}) })
    await Promise.all([click(), click()])
    release.resolve()
    await h.settled()
    expect(await h.read(id)).toMatchObject({ ref, status: 'terminal-confirmed' })
    await click()
    await vi.advanceTimersByTimeAsync(60_000)
    await h.settled()
    expect(h.writes).toHaveBeenCalledTimes(2)
  } finally { release.resolve(); vi.useRealTimers() }
})

it('orders observer release and real reacquisition separately from equal control positions across RPC', async () => {
  const h = await fixture(), id = 'late-observation'
  await h.save(id)
  const stale = await h.read(id)
  expect(stale.observation).toBe('owned')
  const spy = vi.spyOn(h.queue, 'inspectInput').mockImplementation(async () => {
    throw Object.assign(new Error('I/O'), { code: 'MESSAGE_QUEUE_UNAVAILABLE' })
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await h.wake()
    for (const ms of [150, 600, 2_400, 9_600]) { await vi.advanceTimersByTimeAsync(ms); await h.settled() }
  } finally { vi.useRealTimers(); spy.mockRestore() }
  const current = await h.read(id)
  expect(stale.controlPosition).toEqual(current.controlPosition)
  expect(stale.control).toEqual(current.control)
  expect(current.observation).toBe('rejoin-needed')
  expect(projectInputReceipt(current, stale)).toEqual(current)
  expect(projectInputReceipt(stale, current)).toEqual(current)
  const { observationPosition: _position, ...legacy } = stale
  expect(projectInputReceipt(current, legacy)).toEqual(current)
  const { controlPosition: _journal, ...unversioned } = legacy
  expect(projectInputReceipt(current, unversioned)).toEqual(current)
  const foreign = { ...stale, observationPosition: { ownerId: 'previous-process', sequence: 99_999 } }
  expect(projectInputReceipt(current, foreign)).toEqual(current)
  for (const part of ['queueId', 'incarnation']) {
    const other = { ...stale, controlPosition: { ...stale.controlPosition!, [part]: 'other' } }
    expect(() => projectInputReceipt(current, other)).toThrowError(expect.objectContaining({ code: 'CONTROL_REQUEST_CONFLICT' }))
  }
  Reflect.set(h.client, 'connected', false)
  await h.rpc.call('agent.input.rejoin', { ref: current.ref })
  await h.settled()
  const owned = await h.read(id)
  expect(owned.controlPosition).toEqual(current.controlPosition)
  expect(owned.observation).toBe('owned')
  expect(projectInputReceipt(current, owned)).toEqual(owned)
  expect(projectInputReceipt(owned, current)).toEqual(owned)
  expect(h.writes).not.toHaveBeenCalled()
})
