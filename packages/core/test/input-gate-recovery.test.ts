import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxError } from '../src/errors.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import type { AgentMuxClientEventPublisher } from '../src/client-event-publisher.js'
import type { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import type { AgentProviderPreparedNativeInput } from '../src/agent-provider.js'
import type { AgentExternalMessageAuthor } from '../src/external-author.js'
import { nativeInputCorrelationKey } from '../src/native-input-correlation.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const queue = (client: AgentMuxClient) => Reflect.get(client, 'messageQueue') as DurableAgentMuxMessageQueue
async function idle(client: AgentMuxClient) {
  await Reflect.get(client, 'inputWaitingRestore')
  await Reflect.get(client, 'inputWaitingRecipients').waitForIdle()
}
async function restored(client: AgentMuxClient) {
  const publisher = Reflect.get(client, 'publisher') as AgentMuxClientEventPublisher
  publisher.publish({ type: 'connection-state', state: 'restored', observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
    evidence: { source: 'run-process', observedAt: 1 } })
  await idle(client)
}

// Real journal, submission lock, Session Store and recovery subscription. The
// native actor and the ordered byte interface are deterministic Runtime ports.
async function fixture(carrier: 'pty' | 'native', phase: 'gate' | 'effect' | 'live-authority' | 'external' | 'new-queue' = 'gate') {
  const h = await rpcOwnerFixture(['recipient'])
  cleanup.push(h.close)
  const old = (await h.store.readMetadata('recipient'))!
  const nativeHandle = { kind: 'provider' as const, providerId: 'codex', sessionId: 'original-native', transcriptPath: join(h.root, 'private.jsonl') }
  const nativeActor = { protocolId: 'private-native', actorId: 'original-actor', lifecycleOperationId: 'private-launch',
    token: 'a'.repeat(64), launch: { command: 'codex', args: [] } }
  if (carrier === 'native') await h.store.compareAndSwap(old, { ...old, nativeHandle, nativeActor })
  const operationId = 'original-gate'
  const key = phase === 'external'
    ? { kind: 'message' as const, agentSessionId: 'recipient', expectedRun: old.run, messageId: 'external-gate-message' }
    : { kind: 'prompt' as const, agentSessionId: 'recipient', expectedRun: old.run, submissionId: operationId }
  const submit = { agentSessionId: 'recipient', expectedRun: old.run, operationId, prompt: 'Original local input 原文',
    authorHuman: true, execution: 'immediate' as const, admissionIntent: { kind: carrier === 'native' ? 'session-conversation' as const : 'manual-actor' as const } }
  const pty = { kind: 'single-phase' as const, data: 'Original frozen carrier 原文\r' }
  const baseInput = h.inner.kernel.input as (id: string, input: { expectedByte: number; data: string; operationId: string }) => Promise<unknown>
  const writes = vi.fn(async (...args: Parameters<typeof baseInput>) => {
    const reply = await baseInput(...args)
    if (phase === 'effect') throw new Error('Lost acknowledgement after applying bytes')
    return reply
  })
  const native = vi.fn<AgentProviderPreparedNativeInput['send']>(async () => phase === 'new-queue'
    ? { outcome: 'admitted', turnId: 'same-turn' } : { outcome: 'admitted', queuedSubmissionId: 'same-queue' })
  const replan = vi.fn(() => { throw new Error('The persisted carrier must remain frozen') })
  async function install(client: AgentMuxClient) {
    const inner = client as unknown as typeof h.inner
    await inner.registry.load('local')
    inner.connected = true
    inner.kernel.isConnected = () => true
    inner.kernel.identity = h.inner.kernel.identity
    inner.kernel.status = async (id: string) => ({ ...h.run(id), ...(carrier === 'native' ? { pid: 1234 } : {}) })
    inner.kernel.input = writes
    const provider = client.providers.get('codex')
    if (carrier === 'pty') client.providers.replace({ ...provider, planPromptInput: client === h.client ? () => pty : replan })
    else client.providers.replace({ ...provider, async prepareNativeInput(context, selected) {
      expect(context.nativeActor).toEqual(nativeActor)
      expect(selected).toMatchObject({ providerId: 'codex', nativeSessionId: nativeHandle.sessionId })
      return { plan: { kind: 'native-rpc', protocolId: nativeActor.protocolId, actorId: nativeActor.actorId,
        sourceId: JSON.stringify(['codex', nativeHandle.sessionId]), threadId: nativeHandle.sessionId,
        ...(phase === 'new-queue' ? { operation: 'start-or-steer' as const, ...(client !== h.client ? { interactionQueue: true as const } : {}) }
          : { operation: 'queue-idle' as const }) },
        assertCurrent: async () => {}, send: native, dispose: () => {} }
    } })
    return client
  }
  await install(h.client)
  const originalJournal = queue(h.client)
  const permit = originalJournal.authorizeInputDispatch.bind(originalJournal)
  if (phase !== 'effect') vi.spyOn(originalJournal, 'authorizeInputDispatch').mockImplementationOnce(async (...args) => {
    await permit(...args)
    throw new AgentMuxError('Interrupted after durable permission and before Session claim', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
  })
  const assertCurrent = vi.fn(async () => {})
  const identity: AgentExternalMessageAuthor = { kind: 'external', connectionId: 'private-connection',
    actor: { application: { domain: 'example.test', appId: 'private-app' }, idType: 'user-id', userId: 'original-author' },
    externalConversationId: 'room', externalMessageId: 'message', bindingId: 'binding', bindingRevision: 1, grantId: 'grant', grantRevision: 1 }
  const externalAuthor = { identity, assertCurrent }
  if (key.kind === 'message') await h.client.submitAgentMessage({
    agentSessionId: 'recipient', execution: 'immediate', admissionIntent: { kind: 'manual-actor', expectedRun: old.run },
    envelope: { schema: 'agentmux.a2a.v1', operationId, messageId: key.messageId, sender: identity,
      recipient: { kind: 'agent-session', agentSessionId: 'recipient' }, recipientSessionId: 'recipient', recipientRunId: old.run.runId,
      senderSessionId: null, senderRunId: null, createdAt: 1, body: 'Private external gate', threadId: 'thread', correlationId: 'link',
      replyTo: null, workspaceId: null }
  }, { externalAuthor })
  else await h.client.submitAgentPrompt(submit, phase === 'live-authority' ? { assertCurrent } : undefined)
  await idle(h.client)
  const inspect = async (client: AgentMuxClient) => (await client.inspectAgentInput({ key }))!
  const before = await inspect(h.client)
  expect(before).toMatchObject({ key, status: 'unknown', control: { state: 'dispatch-authorized', gateId: expect.any(String) } })
  if (phase === 'effect') {
    expect(before.admission).not.toBeNull()
    expect(writes).toHaveBeenCalledTimes(1)
  } else {
    expect(before).toMatchObject({ admission: null, continuation: 'continue-handoff' })
    expect(writes).not.toHaveBeenCalled()
    expect(native).not.toHaveBeenCalled()
  }
  await h.client.dispose()
  async function reopen() {
    const client = new AgentMuxClient({ store: new AgentMuxFileAgentSessionStore(h.store.path) })
    cleanup.push(() => client.dispose())
    return install(client)
  }
  return { key, before, inspect, reopen, native, writes, pty, replan, assertCurrent, externalAuthor }
}

it.each(['pty', 'native'] as const)('two reopened Cores resume one authorized %s gate without another grant or manual rejoin', async carrier => {
  const h = await fixture(carrier)
  const owners = await Promise.all([h.reopen(), h.reopen()])
  await Promise.all(owners.map(restored))
  await Promise.all(owners.map(restored))
  for (const client of owners) {
    const after = await h.inspect(client)
    expect(after).toMatchObject({ ref: h.before.ref, status: carrier === 'pty' ? 'terminal-confirmed' : 'admitted',
      admission: { admission: { inputDispatch: { ref: h.before.ref, gateId: h.before.control.gateId } } } })
    expect(after.control).toEqual(h.before.control)
  }
  expect(h.writes.mock.calls.map(([, input]) => input.data)).toEqual(carrier === 'pty' ? [h.pty.data] : [])
  expect(h.native.mock.calls.map(([, plan]) => nativeInputCorrelationKey(plan.clientCorrelation!))).toEqual(carrier === 'native' ? [h.key] : [])
  expect(h.replan).not.toHaveBeenCalled()
  const controls = (await queue(owners[0]!).readJournal())
    .filter(row => row.kind === 'input-control' && row.control.state === 'dispatch-authorized')
  expect(controls).toEqual([expect.objectContaining({ control: h.before.control })])
})

it('restores a frozen native send without borrowing the upgraded interaction queue', async () => {
  const h = await fixture('native', 'new-queue')
  const client = await h.reopen()
  await restored(client)
  await restored(client)
  expect(await h.inspect(client)).toMatchObject({ ref: h.before.ref, status: 'admitted', control: h.before.control })
  expect(h.native).toHaveBeenCalledTimes(1)
  const plan = h.native.mock.calls[0]![1]
  expect(nativeInputCorrelationKey(plan.clientCorrelation!)).toEqual(h.key)
  expect(plan).not.toHaveProperty('interactionQueue')
  expect(h.writes).not.toHaveBeenCalled()
})

it('does not resurrect a stopped gate after another Core reopens', async () => {
  const h = await fixture('native')
  const stopping = await h.reopen()
  await expect(stopping.stopAgentInputWaiting({ ref: h.before.ref, cancelOperationId: 'stop-original' }))
    .resolves.toMatchObject({ outcome: 'observation-stopped' })
  await stopping.dispose()
  const next = await h.reopen()
  await restored(next)
  expect(await h.inspect(next)).toMatchObject({ ref: h.before.ref, admission: null, control: { gateId: h.before.control.gateId } })
  expect(h.native).not.toHaveBeenCalled()
  expect(h.writes).not.toHaveBeenCalled()
})

it('never replays a claim after applied bytes lose their acknowledgement', async () => {
  const h = await fixture('pty', 'effect')
  const next = await h.reopen()
  await restored(next)
  expect(await h.inspect(next)).toMatchObject({ ref: h.before.ref, status: 'unknown', admission: h.before.admission })
  expect(h.writes).toHaveBeenCalledTimes(1)
})

it('does not infer a missing live authority from the human flag on disk', async () => {
  const h = await fixture('pty', 'live-authority')
  expect(h.assertCurrent).toHaveBeenCalled()
  const next = await h.reopen()
  await restored(next)
  expect(await h.inspect(next)).toMatchObject({ ref: h.before.ref, admission: null, control: h.before.control })
  expect(h.writes).not.toHaveBeenCalled()
})

it('cannot restore or explicitly continue a frozen message after the original external grant is revoked', async () => {
  const h = await fixture('pty', 'external')
  expect(h.assertCurrent).toHaveBeenCalled()
  h.assertCurrent.mockRejectedValue(new AgentMuxError('Original grant revoked.', 'INGRESS_ACTOR_NOT_AUTHORIZED'))
  const next = await h.reopen()
  await restored(next)
  await expect(next.rejoinAgentInputWaiting({ ref: h.before.ref }, { externalAuthor: h.externalAuthor }))
    .rejects.toMatchObject({ code: 'INGRESS_ACTOR_NOT_AUTHORIZED' })
  expect(await h.inspect(next)).toMatchObject({ ref: h.before.ref, admission: null, control: h.before.control })
  expect(h.writes).not.toHaveBeenCalled()
})

it('honors an explicit rejoin after a peer stops an older in-flight probe of the same gate', async () => {
  const h = await fixture('native')
  const [observing, peer] = await Promise.all([h.reopen(), h.reopen()])
  const provider = observing.providers.get('codex')
  const prepare = provider.prepareNativeInput!.bind(provider)
  const stop = vi.fn(() => peer.stopAgentInputWaiting({ ref: h.before.ref, cancelOperationId: 'stop-active-probe' }))
  const rejoin = vi.fn(() => observing.rejoinAgentInputWaiting({ ref: h.before.ref }))
  // Pause after reading the gate but before acquiring the claim. A peer Stop
  // keeps the same ref and gateId. Only the subsequent explicit action can
  // observe that Stop and authorize a new observer on this original input.
  provider.prepareNativeInput = vi.fn(prepare).mockImplementationOnce(async (...args) => {
    await stop()
    await rejoin()
    return prepare(...args)
  })
  await restored(observing)
  expect(stop).toHaveBeenCalledOnce()
  await expect(stop.mock.results[0]!.value).resolves.toMatchObject({ outcome: 'observation-stopped' })
  expect(rejoin).toHaveBeenCalledOnce()
  await expect(rejoin.mock.results[0]!.value).resolves.toMatchObject({ ref: h.before.ref })
  expect(await h.inspect(peer)).toMatchObject({ ref: h.before.ref, control: h.before.control, status: 'admitted' })
  expect(h.native.mock.calls.map(([, plan]) => nativeInputCorrelationKey(plan.clientCorrelation!))).toEqual([h.key])
  expect(h.writes).not.toHaveBeenCalled()
})
