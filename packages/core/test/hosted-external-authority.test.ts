import { afterEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import * as core from '../dist/index.js'
import { connectHostedAgentMux } from '../dist/hosted.js'
import { AgentMuxHostedRuntimeService } from '../dist/hosted-runtime-service.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { hostedTestOwner } from './helpers/hosted-runtime-port.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks() })
async function fixture() {
  const f = await rpcOwnerFixture(['recipient'], core, () => ({ providerId: 'claude', executorId: 'claude' }))
  cleanup.push(() => f.close())
  vi.spyOn(f.client, 'connect').mockResolvedValue()
  const provider = (f.client as unknown as { providers: { get(id: string): { planPromptInput(text: string): unknown } } }).providers.get('claude')
  vi.spyOn(provider, 'planPromptInput').mockImplementation(text => ({ kind: 'single-phase', data: text + '\r' }))
  const author: core.AgentExternalMessageAuthor = {
    kind: 'external', connectionId: 'original-connection', actor: { application: { domain: 'chat.example', appId: 'original-app' }, idType: 'user_id', userId: 'original-user' },
    externalConversationId: 'original-room', externalMessageId: 'original-external-message', bindingId: 'original-binding', bindingRevision: 1, grantId: 'original-grant', grantRevision: 1
  }
  const intent: core.AgentExternalInputIntent = { agentSessionId: 'recipient', expectedRun: { runId: 'run-recipient' }, operationId: 'original-operation', messageId: 'original-message', body: 'Original full external body\nSecond line',
    admissionIntent: { kind: 'manual-actor', expectedRun: { runId: 'run-recipient' } } }
  let current = true
  // This trusted process port models a read from the original claim owner, never wire-supplied permission.
  const assertCurrent = vi.fn(async (actualAuthor, actualIntent) => {
    if (!current || !isDeepStrictEqual(actualAuthor, author) || !isDeepStrictEqual(actualIntent, intent)) throw new core.AgentMuxError('The original external claim or current authority is unavailable.', 'EXTERNAL_INPUT_AUTHORITY_UNCONFIRMED')
  })
  const service = new AgentMuxHostedRuntimeService(f.client, f.store.path, () => hostedTestOwner(f.client), undefined, { assertCurrent })
  cleanup.push(() => service.dispose())
  const server = new core.AgentMuxControlServer({ socketPath: join(f.root, 'hosted-external.sock'), coreClients: f.coreClients, hostedRuntime: () => service })
  await server.start(); cleanup.push(() => server.stop())
  const rpc = await core.connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanup.push(() => rpc.dispose())
  const client = await connectHostedAgentMux({ rpc }); cleanup.push(() => client.dispose())
  const message: Parameters<typeof client.submitAgentMessage>[0] = {
    agentSessionId: intent.agentSessionId, admissionIntent: { kind: 'manual-actor', expectedRun: intent.expectedRun }, execution: 'immediate', sourceChannel: 'agent-message',
    envelope: { schema: 'agentmux.a2a.v1', createdAt: Date.now(), operationId: intent.operationId, messageId: intent.messageId,
      sender: author, recipient: { kind: 'agent-session', agentSessionId: intent.agentSessionId }, recipientSessionId: intent.agentSessionId, recipientRunId: intent.expectedRun.runId,
      senderSessionId: null, senderRunId: null, threadId: 'original-thread', correlationId: 'original-correlation', replyTo: null, workspaceId: null, body: intent.body }
  }
  return { ...f, client, rpc, message, author, intent, assertCurrent, setCurrent(value: boolean) { current = value } }
}

it('the real Hosted transport borrows only the installed current-authority port for the original external input', async () => {
  const f = await fixture()
  await expect(f.client.submitAgentMessage(f.message)).resolves.toMatchObject({ key: { kind: 'message', messageId: f.intent.messageId } })
  await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  expect(f.assertCurrent).toHaveBeenCalledWith(f.author, f.intent)
  const original = await new core.DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath()).readByOperationId(f.intent.operationId)
  expect(original!.envelope.sender).toEqual(f.author); expect(original!.envelope.body).toBe(f.intent.body)
  await f.client.submitAgentMessage(f.message)
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  const owner = f.client.runtimeOwnerIdentity()!
  await expect(f.rpc.call('runtime.invoke', { consumerId: 'forged-context', fence: { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }, invocation: { method: 'submitAgentMessage', args: [f.message, { externalAuthor: f.author, authenticated: true }] } } as never)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  await expect(f.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, text: f.intent.body, externalAuthor: f.author } as never)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
})

it('Hosted rejoin takes its external author from the original Core journal and rechecks the current owner', async () => {
  const f = await fixture()
  let entered!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { entered = resolve }), paused = new Promise<void>(resolve => { release = resolve })
  f.inner.kernel.status = vi.fn(async (runId: string) => { entered(); await paused; return f.run(runId) })
  await f.client.submitAgentMessage(f.message)
  await started; f.setCurrent(false); release()
  let receipt: core.AgentInputSubmissionReceipt | null = null
  await vi.waitFor(async () => {
    receipt = await f.client.inspectAgentInput({ kind: 'message-control', originalControlOperationId: f.intent.operationId })
    expect(receipt?.control.waiting?.phase).toBe('authorization')
  })
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
  f.setCurrent(true)
  await f.client.rejoinAgentInputWaiting({ ref: receipt!.ref })
  await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  expect(f.assertCurrent).toHaveBeenLastCalledWith(f.author, f.intent)
  expect((await f.client.inspectAgentInput({ key: receipt!.key }))?.originalControlOperationId).toBe(f.intent.operationId)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it.each([4, 40])('Hosted rejoin reads one original per owner with %i unrelated messages and rechecks each grant', async count => {
  const f = await fixture()
  const queue: core.DurableAgentMuxMessageQueue = Reflect.get(f.inner, 'messageQueue')
  for (let i = 0; i < count; i++) await queue.append({ ...f.message.envelope,
    sender: { kind: 'human', principal: 'local-cli' }, operationId: `other-op-${i}`, messageId: `other-message-${i}`, body: 'Other body '.repeat(512) })
  f.inner.connected = false; f.inner.kernel.isConnected = () => false
  const first = (await f.client.submitAgentMessage(f.message))!
  await f.client.stopAgentInputWaiting({ ref: first.ref, cancelOperationId: 'hold-original' })
  await Reflect.get(f.inner, 'inputWaitingRecipients').get('recipient')?.pending
  f.inner.connected = true; f.inner.kernel.isConnected = () => true
  f.setCurrent(false)
  const reads = vi.spyOn(queue, 'readByOperationId')
  const byId = vi.spyOn(queue, 'readByMessageId')
  const scans = vi.spyOn(queue, 'listAfter')
  for (const request of [{ ref: first.ref }, { ref: first.ref, caller: f.credentials }]) {
    reads.mockClear(); f.assertCurrent.mockClear()
    await expect(f.client.rejoinAgentInputWaiting(request)).rejects.toMatchObject({ code: 'EXTERNAL_INPUT_AUTHORITY_UNCONFIRMED' })
    expect(f.assertCurrent).toHaveBeenCalledWith(f.author, f.intent)
    expect(f.inner.kernel.input).not.toHaveBeenCalled()
    // Hosted resolves the retained author independently. Core verifies and reconstructs the same original once.
    expect(reads.mock.calls.map(([operation]) => operation)).toEqual([f.intent.operationId, f.intent.operationId])
  }
  expect(byId).not.toHaveBeenCalled()
  expect(scans).not.toHaveBeenCalled()
  expect((await f.client.inspectAgentInput({ key: first.key }))?.control.state).toBe('stopped-before-dispatch')
  f.setCurrent(true)
  await expect(f.client.rejoinAgentInputWaiting({ ref: first.ref, caller: f.credentials })).rejects.toMatchObject({ code: 'AGENT_INPUT_WAIT_STOPPED' })
  reads.mockClear(); f.assertCurrent.mockClear()
  const next = await f.client.rejoinAgentInputWaiting({ ref: first.ref })
  expect(f.assertCurrent).toHaveBeenNthCalledWith(1, f.author, f.intent)
  // Later conversation writes can read the original again after the waiting generation changes.
  const beforeGrant = reads.mock.calls.filter((_, i) => reads.mock.invocationCallOrder[i]! < f.assertCurrent.mock.invocationCallOrder[0]!)
  expect(beforeGrant.map(([operation]) => operation)).toEqual([f.intent.operationId, f.intent.operationId])
  expect(next.ref.waitGeneration).toBe(first.ref.waitGeneration + 1)
  await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  expect(f.inner.kernel.input).toHaveBeenCalledWith(f.intent.expectedRun.runId, expect.objectContaining({ data: expect.stringContaining(f.intent.body) }))
  expect((await f.client.rejoinAgentInputWaiting({ ref: first.ref })).ref).toEqual(next.ref)
  expect((await f.client.rejoinAgentInputWaiting({ ref: next.ref })).ref).toEqual(next.ref)
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
})

it('Hosted wake-only preserves a stop during external authorization until the author explicitly rejoins', async () => {
  const f = await fixture()
  f.inner.connected = false; f.inner.kernel.isConnected = () => false
  const first = (await f.client.submitAgentMessage(f.message))!
  await Reflect.get(f.inner, 'inputWaitingRecipients').get('recipient')?.pending
  expect(await f.client.inspectAgentInput({ key: first.key })).toMatchObject({ ref: first.ref, control: { state: 'enabled' } })
  f.inner.connected = true; f.inner.kernel.isConnected = () => true
  const check = f.assertCurrent.getMockImplementation()!
  let stopped: core.AgentInputWaitStopReceipt | undefined
  f.assertCurrent.mockImplementationOnce(async (author, intent) => {
    stopped = await f.client.stopAgentInputWaiting({ ref: first.ref, cancelOperationId: 'stop-during-authorization' })
    await check(author, intent)
  })
  const wake = await f.client.rejoinAgentInputWaiting({ ref: first.ref, scope: 'wake-only' })
  expect(stopped).toMatchObject({ ref: first.ref, outcome: 'stopped-before-dispatch' })
  const expected = { ref: first.ref, control: { state: 'stopped-before-dispatch' } }
  expect.soft(wake).toMatchObject(expected)
  await Reflect.get(f.inner, 'inputWaitingRecipients').get('recipient')?.pending
  expect.soft(await f.client.inspectAgentInput({ key: first.key })).toMatchObject(expected)
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
  const resumed = await f.client.rejoinAgentInputWaiting({ ref: first.ref })
  expect(resumed.ref).toEqual({ key: first.key, waitGeneration: first.ref.waitGeneration + 1 })
  await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  expect(f.inner.kernel.input).toHaveBeenCalledWith(f.intent.expectedRun.runId, expect.objectContaining({ data: expect.stringContaining(f.intent.body) }))
})

it('ordinary Hosted message rejoin remains usable while the connector authority port is unavailable', async () => {
  const f = await fixture(); f.setCurrent(false)
  f.inner.connected = false; f.inner.kernel.isConnected = () => false
  const local = { ...f.message, envelope: { ...f.message.envelope, operationId: 'local-operation', messageId: 'local-message', sender: { kind: 'human' as const, principal: 'local-cli' as const }, body: 'Original local input' } }
  await f.client.submitAgentMessage(local)
  const receipt = await f.client.inspectAgentInput({ kind: 'message-control', originalControlOperationId: 'local-operation' })
  expect(receipt?.control.state).toBe('enabled'); expect(f.assertCurrent).not.toHaveBeenCalled()
  f.inner.connected = true; f.inner.kernel.isConnected = () => true
  await f.client.rejoinAgentInputWaiting({ ref: receipt!.ref })
  await vi.waitFor(() => expect(f.inner.kernel.input).toHaveBeenCalledOnce())
  expect(f.assertCurrent).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('Hosted custody scope keeps its original generation without replacing a newer accepted restriction', async () => {
  const f = await fixture(), inner = f.inner as any
  inner.connected = false; inner.kernel.isConnected = () => false
  const first = (await f.client.submitAgentMessage({ ...f.message, scope: 'ensure-custody' }))!
  await f.client.stopAgentInputWaiting({ ref: first.ref, cancelOperationId: 'hosted-stop-initial' })
  let permit = true
  const second = await inner.rejoinAgentInputWaiting({ ref: first.ref }, {
    externalAuthor: { identity: f.author, assertCurrent: async () => { await f.assertCurrent(f.author, f.intent) } },
    assertCurrent: async () => { if (!permit) throw new Error('Current generation restriction withdrawn') }
  })
  expect(second.ref.waitGeneration).toBe(2)
  await inner.inputWaitingRecipients.get('recipient')?.pending
  permit = false; inner.connected = true; inner.kernel.isConnected = () => true
  inner.publisher.publish({ type: 'connection-state', state: 'restored' })
  await vi.waitFor(async () => expect((await f.client.inspectAgentInput({ key: first.key }))?.control.waiting?.reason).toBe('author-authorization-needed'), { timeout: 10000 })
  const wake = vi.spyOn(inner, 'rejoinAgentInputWaiting')
  expect(await f.client.submitAgentMessage({ ...f.message, scope: 'ensure-custody' })).toMatchObject({ ref: second.ref })
  expect(wake).toHaveBeenCalledWith(expect.objectContaining({ ref: first.ref, scope: 'wake-only' }), expect.anything())
  await inner.inputWaitingRecipients.get('recipient')?.pending
  expect(inner.kernel.input).not.toHaveBeenCalled()
  await f.client.submitAgentMessage(f.message)
  await vi.waitFor(() => expect(inner.kernel.input).toHaveBeenCalledOnce())
  expect((await f.client.inspectAgentInput({ key: first.key }))?.ref).toEqual(second.ref)
})

it.each(['unsupported', 'conditional'] as const)('Hosted rejects %s custody scope before saving or dispatching a message', async mode => {
  const f = await fixture()
  const input = mode === 'unsupported' ? { ...f.message, scope: 'unsupported' }
    : { ...f.message, scope: 'ensure-custody', admissionIntent: undefined, condition: { expectedRun: f.intent.expectedRun, afterSubmissionId: null } }
  await expect(f.client.submitAgentMessage(input as never)).rejects.toMatchObject({ code: 'INVALID_AGENT_PROMPT' })
  expect(await new core.DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath()).listAfter()).toEqual([])
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

it('managed Inbox intake rejects custody scope before its early append while normal Inbox remains usable', async () => {
  const f = await fixture(), inner = f.inner as any
  const inbox = { ...f.message, admissionIntent: undefined, execution: 'default' as const,
    caller: { agentSessionId: 'recipient', capability: f.capability },
    envelope: { ...f.message.envelope, sender: { kind: 'agent-session' as const, agentSessionId: 'recipient' },
      senderSessionId: 'recipient', senderRunId: f.intent.expectedRun.runId } }
  await expect(inner.submitAgentMessage({ ...inbox, scope: 'ensure-custody' })).rejects.toMatchObject({ code: 'INVALID_AGENT_PROMPT' })
  const queue = new core.DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath())
  expect(await queue.listAfter()).toEqual([])
  await expect(inner.submitAgentMessage(inbox)).resolves.toBeUndefined()
  expect((await queue.listAfter()).map(message => [message.envelope.messageId, message.deliveryMode])).toEqual([[f.intent.messageId, 'reference']])
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

it.each(['body', 'operation', 'recipient'] as const)('the original Hosted owner refuses a changed %s before queue or input', async changed => {
  const f = await fixture()
  const message = { ...f.message, envelope: { ...f.message.envelope,
    ...(changed === 'body' ? { body: 'Untrusted replacement' } : changed === 'operation' ? { operationId: 'different-operation' } : { recipient: { kind: 'agent-session' as const, agentSessionId: 'different-recipient' }, recipientSessionId: 'different-recipient' }) },
    ...(changed === 'recipient' ? { agentSessionId: 'different-recipient' } : {}) }
  await expect(f.client.submitAgentMessage(message)).rejects.toBeInstanceOf(Error)
  expect(await new core.DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath()).listAfter()).toEqual([])
  expect(f.inner.kernel.input).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})
