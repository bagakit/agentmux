import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentProviderRegistry, type AgentProvider } from '../src/agent-provider.js'
import { AgentMuxError } from '../src/errors.js'
import { normalizeAgentContinuityPolicy, type AgentMuxContinuityOperation } from '../src/agent-session-recovery/continuity-contract.js'
import { nativeInputObservationUnavailable } from '../src/prompt-preparation.js'
import { setTimeout as wait } from 'node:timers/promises'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { readCodexPromptExecutionEvidence } from '../src/providers/codex-prompt-execution-evidence.js'
import { validateMessageNotification } from '../src/agent-message-notification.js'
import { nativeInputCorrelationKey } from '../src/native-input-correlation.js'
import type { AgentCurrentActivity, AgentMuxClientEvent, AgentNativePromptInputPlan } from '../src/types.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'

// The private owner clears AgentMux env; retain the evidence destination before that isolation.
const cliLoadedPath = process.env.AGENTMUX_INITIAL_IDLE_CLI_LOADED
const cliSourceLoader = new URL('./fixtures/a2a-initial-idle/source-loader.mjs', import.meta.url)

vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>()
  return { ...actual, fork: ((path: string | URL, args: readonly string[], options: import('node:child_process').ForkOptions) =>
    actual.fork(String(path).endsWith('/control-endpoint-listener-worker.js')
      ? fileURLToPath(new URL('../src/control-endpoint-listener-worker.ts', import.meta.url)) : path, args, options)) as typeof actual.fork }
})

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  const failures = []
  for (const close of cleanup.splice(0).reverse()) try { await close() } catch (error) { failures.push(error) }
  vi.restoreAllMocks(); vi.unstubAllEnvs()
  if (failures.length) throw new AggregateError(failures, 'Private initial-idle fixture cleanup failed')
})

async function fixture(mode: 'initial' | 'restored' | 'completed' | 'working' | 'unknown', loseAck: boolean | 'not-applied' = false, activity?: 'active' | 'unknown') {
  const h = await rpcOwnerFixture(['sender', 'recipient']); cleanup.push(h.close)
  const path = join(h.root, 'original-rollout.jsonl')
  const header = JSON.stringify({ type: 'session_meta', payload: { id: 'original-native' } }) + '\n'
  const record = (ordinal: number, type: string) => JSON.stringify({ type: 'event_msg', ordinal, payload: { type, turn_id: 'old-turn' } }) + '\n'
  await writeFile(path, header + (['restored', 'working'].includes(mode) ? record(1, 'task_started') : mode === 'completed' ? record(1, 'task_complete') : mode === 'unknown' ? '{bad-native-record}\n' : ''))
  const original = (await h.store.readMetadata('recipient'))!
  const nativeHandle = { kind: 'provider' as const, providerId: 'codex', sessionId: 'original-native', transcriptPath: path }
  const predecessor = mode === 'restored' ? await readCodexPromptExecutionEvidence({ args: [], workspacePath: h.root, nativeHandle }) : null
  const observedAt = Date.now()
  await h.store.compareAndSwapMetadata(original, { ...original, nativeHandle, updatedAt: observedAt,
    ...(predecessor ? { retiredRuns: [{ runId: 'prior-run' }], nativePromptPredecessor: {
      run: original.run, previousRun: { runId: 'prior-run' }, sourceId: predecessor.sourceId, evidenceId: predecessor.id } } : {}),
    ...(mode === 'completed' ? { semanticStatus: { state: 'done' as const, source: 'native-hook' as const, observedAt } } : {}) })
  await h.inner.registry.load('local')
  const providers = Reflect.get(h.client, 'providers') as AgentProviderRegistry
  const builtin = providers.get('codex')
  const readEvidence = vi.fn(readCodexPromptExecutionEvidence)
  let nativeAttempts = 0
  const send = vi.fn(async (wire: string, plan: AgentNativePromptInputPlan) => {
    nativeAttempts++
    const key = nativeInputCorrelationKey(plan.clientCorrelation!)
    if (key?.kind !== 'prompt') throw new Error('Original notification input correlation is missing')
    const stored = await new AgentMuxFileAgentSessionStore(h.store.path).readPromptAdmission('recipient', key.expectedRun, key.submissionId)
    expect(stored?.admission?.intent?.plan).toEqual(plan)
    expect(stored?.admission?.intent?.message).toEqual({ systemContext: wire, a2aNotificationId: key.submissionId })
    // Bound the counterexample even if a mutated dispatcher retries its own refusal forever.
    if (loseAck === 'not-applied' && nativeAttempts < 5) return { outcome: 'not-applied' as const, errorCode: -32602 }
    if (loseAck) throw new Error('Private queue accepted; original ACK unavailable')
    return { outcome: 'admitted' as const, queuedSubmissionId: 'queued-' + key.submissionId }
  })
  const prepare = vi.fn<NonNullable<AgentProvider['prepareNativeInput']>>(async (context, target) => {
    expect(context.processId).toBe(1234); expect(target).toEqual({ providerId: 'codex', nativeSessionId: 'original-native', idleOnly: true })
    return { plan: { kind: 'native-rpc', protocolId: 'private-initial-idle-queue', sourceId: JSON.stringify([target.providerId, target.nativeSessionId]),
      threadId: target.nativeSessionId, actorId: 'private-native-writer', operation: 'queue-idle' },
      assertCurrent: async () => {}, send, dispose: async () => {} }
  })
  const { observeSessionStatus: _status, discoverNativeSession: _source, ...provider } = builtin
  providers.replace({ ...provider, readPromptExecutionEvidence: readEvidence, prepareNativeInput: prepare })
  let extraInputByte = 0, runtimeRunId = original.run.runId
  const runtimeStatus = vi.fn(async (id: string) => ({ ...h.run(id), ...(id === runtimeRunId ? { pid: 1234, acceptedInputBytes: h.run(id).acceptedInputBytes! + extraInputByte } : {}) }))
  h.inner.kernel.status = runtimeStatus
  if (activity) {
    const fact: AgentCurrentActivity = { state: activity, source: 'native-hook', run: original.run, nativeSessionId: nativeHandle.sessionId,
      nativeTurnId: 'current-turn', sourceId: 'current-activity-source', sequence: 1, hookReceiptId: 'original-hook', observedAt: Date.now() }
    Reflect.get(h.client, 'nativeCurrentActivities').set('recipient', { runId: original.run.runId, event: fact, fact, conflicted: false, invalidated: false })
  }
  const events: AgentMuxClientEvent[] = []; h.client.onEvent(event => events.push(event))
  const server = new AgentMuxControlServer({ socketPath: join(h.root, 'control.sock'), coreClients: h.coreClients })
  await server.start(); cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path }, credentials: h.credentials }); cleanup.push(() => rpc.dispose())
  const cli = async (args: string[], recipient = false) => {
    const env = objectCliEnvironment(h.root, { AGENTMUX_AGENT_SESSION_ID: recipient ? 'recipient' : 'sender', AGENTMUX_AGENT_CAPABILITY: h.capability,
      ...(cliLoadedPath ? { AGENTMUX_INITIAL_IDLE_CLI_LOADED: cliLoadedPath } : {}) })
    const result = await runSourceObjectCli(['--endpoint', 'unix://' + server.path, ...args], env, '', 15_000, cliSourceLoader)
    expect(result.code, result.stderr + result.stdout).toBe(0)
    return JSON.parse(result.stdout).result
  }
  const queue = new DurableAgentMuxMessageQueue(join(h.root, 'messages.ndjson'))
  const notifications = Reflect.get(h.client, 'messageNotifications')
  const settled = async () => {
    // Wait for the owner started by public send, including journal observation catch-up.
    await notifications.observation?.ready
    const drains = Reflect.get(notifications, 'drains') as Map<string, { pending: Promise<void> }>
    while (drains.size) await Promise.all([...drains.values()].map(entry => entry.pending))
  }
  return { ...h, original, path, queue, cli, rpc, send, prepare, events, readEvidence, notifications, settled, runtimeStatus,
    changeByte: () => { extraInputByte++ }, changeRuntimeRun: (id: string) => { runtimeRunId = id } }
}

it.each(['initial', 'restored', 'completed'] as const)('source CLI sends a retained reference at %s idle through the original Core and Provider input owner', async mode => {
  const h = await fixture(mode), mid = 'original-' + mode, body = 'Opaque original body ' + mode
  const sent = await h.cli(['agent', 'send', '--to-session', 'recipient', '--message-id', mid, '--operation-id', 'send-' + mode, '--text', body])
  expect(sent).toMatchObject({ deliveryMode: 'reference', envelope: { body, recipientSessionId: 'recipient', recipientRunId: h.original.run.runId } })
  await vi.waitFor(async () => expect((await h.client.readMessage({ messageId: mid }))?.notification?.state, JSON.stringify(h.events)).toBe('submitted'), { timeout: 8000 })
  await h.settled()
  const original = (await h.queue.readByMessageId(mid))!, notice = (await h.queue.readNotification(original.notification!.notificationId!))!
  expect(notice.messageIds).toEqual([mid]); expect(notice.wire).not.toContain(body)
  expect(notice.wire).toContain(`<msg a2a id="${mid}" from="sender"`)
  expect(notice.wire).toContain('amux message read')
  const claim = await h.client.inspectAgentPromptSubmission(notice.key)
  expect(claim?.admission?.native).toMatchObject({ outcome: 'admitted', plan: { operation: 'queue-idle' } })
  if (mode !== 'completed') {
    expect(notice.idle).toMatchObject({ nativeEvidence: { sourceId: expect.any(String), id: expect.any(String) }, inputByte: 0 })
    expect(notice.idle?.completionId).toBeUndefined(); expect(claim?.admission?.completionId).toBeUndefined()
    expect(h.client.agentSession('recipient').semanticStatus).toBeUndefined()
    expect(h.client.agentSession('recipient').currentActivity).toBeUndefined()
  } else expect(notice.idle?.completionId).toEqual(expect.any(String))
  const opened = await h.cli(['message', 'read', '--message-id', mid], true)
  expect(opened.message.envelope.body).toBe(body)
  const outbox = await h.rpc.call('message.events', { messageId: mid })
  expect(outbox.events.some(event => event.kind === 'a2a-notification-result')).toBe(true)
  expect(await new DurableAgentMuxMessageQueue(h.queue.path).readNotification(notice.notificationId)).toEqual(notice)
  expect(h.send).toHaveBeenCalledTimes(1)
  expect(h.inner.kernel.input).not.toHaveBeenCalled(); expect(h.inner.kernel.stop).not.toHaveBeenCalled()
})

it('an unknown activity observation does not erase independently confirmed native initial idle', async () => {
  const h = await fixture('initial', false, 'unknown')
  await h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, messageId: 'unknown-activity', operationId: 'send-unknown-activity', text: 'Original body' })
  await vi.waitFor(async () => expect((await h.client.readMessage({ messageId: 'unknown-activity' }))?.notification?.state).toBe('submitted'), { timeout: 8000 })
  expect(h.send).toHaveBeenCalledTimes(1)
})

it.each(['working', 'unknown', 'active'] as const)('retains the Inbox when native opportunity is %s and keeps normal manual input available', async mode => {
  const h = await fixture(mode === 'active' ? 'initial' : mode, false, mode === 'active' ? 'active' : undefined)
  await h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, messageId: 'pending-' + mode, operationId: 'send-pending-' + mode, text: 'Retained original body' })
  await h.settled()
  expect((await h.queue.readByMessageId('pending-' + mode))?.notification).toEqual({ state: 'pending' })
  expect(h.send).not.toHaveBeenCalled()
  if (mode === 'unknown') expect(h.events.some(event => event.type === 'agent-error' && event.code === 'A2A_NOTIFICATION_UNCONFIRMED')).toBe(true)
  await h.client.submitAgentPrompt({ agentSessionId: 'recipient', expectedRun: h.original.run, operationId: 'healthy-manual',
    admissionIntent: { kind: 'manual-actor' }, execution: 'immediate', prompt: 'Existing manual ability', authorHuman: true })
  await vi.waitFor(() => expect(h.inner.kernel.input).toHaveBeenCalledWith(h.original.run.runId, expect.anything()), { timeout: 8000 })
  expect(h.inner.kernel.stop).not.toHaveBeenCalled()
})

it('reopens the exact unknown native-idle notice without replay and admits a distinct later MID independently', async () => {
  const h = await fixture('restored', true)
  const send = (id: string) => h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, messageId: id, operationId: 'send-' + id, text: 'Original body ' + id })
  await send('unknown-original')
  await vi.waitFor(async () => expect((await h.queue.readByMessageId('unknown-original'))?.notification?.state).toBe('unconfirmed'), { timeout: 8000 })
  await h.settled()
  const first = (await h.queue.readByMessageId('unknown-original'))!, notice = (await h.queue.readNotification(first.notification!.notificationId!))!
  const reopened = new DurableAgentMuxMessageQueue(h.queue.path)
  expect(await reopened.readNotification(notice.notificationId)).toEqual(notice)
  await h.notifications.restore(); await h.settled()
  expect(h.send).toHaveBeenCalledTimes(1)
  await send('independent-new')
  await vi.waitFor(async () => expect((await reopened.readByMessageId('independent-new'))?.notification?.state).toBe('unconfirmed'), { timeout: 8000 })
  await h.settled()
  expect(h.send).toHaveBeenCalledTimes(2)
  expect((await reopened.readByMessageId('independent-new'))?.notification?.key).not.toEqual(notice.key)
  expect(await reopened.readNotification(notice.notificationId)).toEqual(notice)
  expect(h.client.agentSession('recipient').run).toEqual(h.original.run)
})

it('validates native idle as a distinct durable boundary without accepting ambiguous or missing evidence', async () => {
  const h = await fixture('initial')
  await h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, messageId: 'validation', operationId: 'send-validation', text: 'Opaque original' })
  await vi.waitFor(async () => expect((await h.queue.readByMessageId('validation'))?.notification?.state).toBe('submitted'), { timeout: 8000 })
  const message = (await h.queue.readByMessageId('validation'))!, notice = (await h.queue.readNotification(message.notification!.notificationId!))!
  expect(validateMessageNotification(notice)).toEqual(notice)
  for (const idle of [{ inputByte: 0 }, { inputByte: 0, nativeEvidence: { id: 'id' } }, { inputByte: 0, nativeEvidence: { sourceId: 'source', id: 'id' }, completionId: 'fake-completion' }]) {
    expect(() => validateMessageNotification({ ...notice, idle } as typeof notice)).toThrow('original idle input boundary')
  }
  expect((await readFile(h.path, 'utf8')).includes('task_complete')).toBe(false)
})

it('reselects only the untouched sibling when a handled batch loses its unclaimed input at this same idle boundary', async () => {
  const h = await fixture('initial')
  const queue = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const prepare = queue.prepareNotification.bind(queue)
  // Hold exactly at the original claim boundary while another caller commits the recipient's decision.
  const intercepted = vi.spyOn(queue, 'prepareNotification').mockImplementationOnce(async input => {
    const frozen = await prepare(input)
    await h.client.markInboxHandled({ callerAgentSessionId: 'recipient', capability: h.capability, operationId: 'handled', messageIds: ['B'] })
    return frozen
  })
  for (const id of ['A', 'B']) await h.queue.append({
    messageId: id, operationId: 'send-' + id, createdAt: Date.now(), body: 'Body',
    sender: { kind: 'agent-session', agentSessionId: 'sender' }, senderSessionId: 'sender', senderRunId: 'run-sender',
    recipient: { kind: 'agent-session', agentSessionId: 'recipient' }, recipientSessionId: 'recipient', recipientRunId: h.original.run.runId,
    threadId: 'thread', correlationId: id, replyTo: null, workspaceId: null
  }, { deliveryMode: 'reference' })
  await h.notifications.restore()
  await h.settled()
  await h.notifications.observation.refresh()
  await h.settled()
  expect((await intercepted.mock.results[0]!.value).messageIds).toEqual(['A', 'B'])
  expect(h.send).toHaveBeenCalledTimes(1)
  expect(h.send.mock.calls[0]![0]).toContain('id="A"')
  expect(h.send.mock.calls[0]![0]).not.toContain('id="B"')
  expect(await h.queue.hasPendingNotification('recipient')).toBe(false)
})

it.each(['first', 'second'])('handling %s after an idle refusal cannot retry its sibling at the same boundary', async id => {
  const h = await fixture('initial', 'not-applied')
  for (const messageId of ['first', 'second']) {
    await h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, messageId, operationId: 'send-' + messageId, text: 'Body' })
    await h.settled()
  }
  expect(h.send).toHaveBeenCalledTimes(2)
  await h.client.markInboxHandled({ callerAgentSessionId: 'recipient', capability: h.capability, operationId: 'handled', messageIds: [id] })
  await h.notifications.observation.refresh()
  await h.settled()
  h.notifications.changed('recipient'); await h.settled()
  expect(h.send).toHaveBeenCalledTimes(2)
  h.changeByte(); h.notifications.changed('recipient'); await h.settled()
  expect(h.send).toHaveBeenCalledTimes(3)
  expect(h.send.mock.calls[2]![0]).not.toContain('id="' + id + '"')
  expect(h.send.mock.calls[2]![0]).toContain('id="' + (id === 'first' ? 'second' : 'first') + '"')
})

it('a rejected claim cannot create another idle opportunity, while new MID, native evidence and input boundaries can', async () => {
  const h = await fixture('initial', 'not-applied')
  const send = (id: string) => h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, messageId: id, operationId: 'send-' + id, text: 'Original body ' + id })
  await send('rejected-original'); await h.settled()
  expect(h.send).toHaveBeenCalledTimes(1)
  expect((await h.queue.readByMessageId('rejected-original'))?.notification).toMatchObject({ state: 'pending' })
  h.notifications.changed('recipient'); await h.settled()
  expect(h.send).toHaveBeenCalledTimes(1)
  await send('new-reference'); await h.settled()
  expect(h.send).toHaveBeenCalledTimes(2)
  const evidence = await readCodexPromptExecutionEvidence({ args: [], workspacePath: h.root, nativeHandle: h.client.agentSession('recipient').nativeHandle! })
  h.readEvidence.mockResolvedValue({ ...evidence!, id: 'another-authoritative-idle', state: 'idle' })
  h.notifications.changed('recipient'); await h.settled()
  expect(h.send).toHaveBeenCalledTimes(3)
  h.changeByte(); h.notifications.changed('recipient'); await h.settled()
  expect(h.send).toHaveBeenCalledTimes(4)
  expect((await h.queue.readByMessageId('rejected-original'))?.envelope.body).toBe('Original body rejected-original')
  expect(h.inner.kernel.input).not.toHaveBeenCalled(); expect(h.inner.kernel.stop).not.toHaveBeenCalled()
})


const preparationGap = (phase: 'executable' | 'queue-source') => nativeInputObservationUnavailable(
  'The original native preparation observation is unconfirmed.',
  phase === 'executable' ? 'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE' : 'AGENT_NATIVE_INPUT_UNAVAILABLE', phase)

it.each(['executable', 'queue-source'] as const)('source CLI Inbox converges after a temporary %s observation failure without another event', async phase => {
  const h = await fixture('restored'), messageId = 'pending-native-observation', body = 'Original Inbox body'
  h.prepare.mockRejectedValueOnce(preparationGap(phase))
  await h.cli(['agent', 'send', '--to-session', 'recipient', '--message-id', messageId, '--operation-id', 'send-' + messageId, '--text', body])

  const message = await vi.waitFor(async () => {
    const original = await h.queue.readByMessageId(messageId)
    expect(original?.notification?.state).toBe('submitted')
    return original!
  }, { timeout: 4_000 })
  expect(message.envelope).toMatchObject({ messageId, body, recipientRunId: h.original.run.runId })
  expect(h.prepare).toHaveBeenCalledTimes(2)
  expect(h.send).toHaveBeenCalledTimes(1)
  const failed = h.events.filter(event => event.type === 'agent-error' && event.code === 'A2A_NOTIFICATION_UNCONFIRMED')
  expect(failed).toHaveLength(1)
  const events = (await h.rpc.call('message.events', { messageId })).events
  const outcomes = events.filter(event => event.kind === 'a2a-notification-result')
  expect(outcomes.map(event => event.state)).toEqual(['not-applied', 'submitted'])
  expect(outcomes[0]?.notificationId).not.toBe(outcomes[1]?.notificationId)
  expect(await h.client.inspectAgentPromptSubmission({
    kind: 'prompt', agentSessionId: 'recipient', expectedRun: h.original.run, submissionId: outcomes[0]!.notificationId!
  })).toBeNull()
  expect((await h.cli(['message', 'read', '--message-id', messageId], true)).message.envelope.body).toBe(body)
  expect(h.send.mock.calls[0]![0]).not.toContain(body)
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
  expect(h.inner.kernel.stop).not.toHaveBeenCalled()
})

it.each(['identity-conflict', 'foreign-qualification', 'dispatch-unknown'] as const)('a %s failure does not reopen the original automatic notification', async scenario => {
  const h = await fixture('initial'), messageId = 'no-native-retry'
  if (scenario === 'identity-conflict') h.prepare.mockRejectedValueOnce(new AgentMuxError(
    'The original native preparation observation is unconfirmed.', 'AGENT_NATIVE_INPUT_UNAVAILABLE'))
  else if (scenario === 'foreign-qualification') h.prepare.mockRejectedValueOnce(nativeInputObservationUnavailable(
    'A different observation is unconfirmed.', 'AGENT_OTHER_UNAVAILABLE', 'queue-source'))
  else h.send.mockRejectedValueOnce(preparationGap('queue-source'))
  await h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, messageId, operationId: 'send-' + messageId, text: 'Retained original' })
  await h.settled()
  await wait(600)
  await h.settled()
  const outcomes = (await h.rpc.call('message.events', { messageId })).events.filter(event => event.kind === 'a2a-notification-result')
  expect(outcomes.map(event => event.state)).toEqual([scenario === 'dispatch-unknown' ? 'unconfirmed' : 'not-applied'])
  expect(h.prepare).toHaveBeenCalledTimes(1)
  expect(h.send).toHaveBeenCalledTimes(scenario === 'dispatch-unknown' ? 1 : 0)
})

it('a delayed preparation cannot adopt a different input cursor without a new opportunity event', async () => {
  const h = await fixture('initial'), messageId = 'changed-retry-fence'
  h.prepare.mockRejectedValueOnce(preparationGap('queue-source'))
  await h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, messageId, operationId: 'send-' + messageId, text: 'Original retained' })
  await h.settled()
  h.changeByte()
  await wait(600)
  await h.settled()
  expect(h.prepare).toHaveBeenCalledTimes(1)
  expect(h.send).not.toHaveBeenCalled()
  h.notifications.changed('recipient')
  const current = await vi.waitFor(async () => {
    const notification = (await h.queue.readByMessageId(messageId))?.notification
    expect(notification?.state).toBe('submitted')
    return notification!
  })
  expect(h.send).toHaveBeenCalledTimes(1)
  expect((await h.queue.readNotification(current.notificationId!))?.idle?.inputByte).toBe(1)
})

it.each([0, 96])('one persistently unavailable recipient bounds preparation and durable writes with %s unrelated Inbox references', async unrelated => {
  const h = await fixture('initial'), messageId = 'bounded-native-observation'
  for (let index = 0; index < unrelated; index++) {
    const id = 'unrelated-' + index
    await h.queue.append({ messageId: id, operationId: 'send-' + id, createdAt: Date.now(),
      sender: { kind: 'agent-session', agentSessionId: 'sender' }, senderSessionId: 'sender', senderRunId: 'run-sender',
      recipient: { kind: 'agent-session', agentSessionId: 'unrelated' }, recipientSessionId: 'unrelated', recipientRunId: 'run-unrelated',
      threadId: id, correlationId: id, replyTo: null, workspaceId: null, body: 'Unrelated retained original' }, { deliveryMode: 'reference' })
  }
  await h.settled()
  const journal = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const list = vi.spyOn(journal, 'pendingNotificationRecipients')
  const attempts = vi.spyOn(journal, 'prepareNotification'), available = h.prepare.getMockImplementation()!
  h.prepare.mockRejectedValue(preparationGap('queue-source'))
  await h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, messageId, operationId: 'send-' + messageId, text: 'Retained despite persistent outage' })
  await vi.waitFor(() => expect(h.prepare).toHaveBeenCalledTimes(4), { timeout: 9_000 })
  await h.settled()
  h.notifications.changed('recipient')
  await h.settled()
  await wait(600)
  await h.settled()
  const events = (await h.rpc.call('message.events', { messageId })).events
  const outcomes = events.filter(event => event.kind === 'a2a-notification-result')
  expect(outcomes.map(event => event.state)).toEqual(['not-applied', 'not-applied', 'not-applied', 'not-applied'])
  expect(new Set(outcomes.map(event => event.notificationId)).size).toBe(4)
  expect(attempts.mock.calls.map(([attempt]) => attempt.agentSessionId)).toEqual(Array(4).fill('recipient'))
  expect(list).not.toHaveBeenCalled()
  expect(h.events.filter(event => event.type === 'agent-error' && event.code === 'A2A_NOTIFICATION_UNCONFIRMED')).toHaveLength(1)
  expect(h.send).not.toHaveBeenCalled()
  const reopened = new DurableAgentMuxMessageQueue(h.queue.path)
  expect((await reopened.readByMessageId(messageId))?.envelope.body).toBe('Retained despite persistent outage')
  if (unrelated) expect((await reopened.readByMessageId('unrelated-95'))?.envelope.body).toBe('Unrelated retained original')

  h.prepare.mockImplementation(available)
  const next = 'new-reference-after-exhaustion'
  await h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, messageId: next, operationId: 'send-' + next, text: 'An independent new reference' })
  await vi.waitFor(async () => expect((await h.queue.readByMessageId(next))?.notification?.state).toBe('submitted'))
  expect(h.prepare).toHaveBeenCalledTimes(5)
  expect(h.send).toHaveBeenCalledTimes(1)
  expect((await reopened.readByMessageId(messageId))?.notification?.key).toEqual((await reopened.readByMessageId(next))?.notification?.key)
  const write = await h.client.writeAgent({ agentSessionId: 'recipient', expectedRun: h.original.run, source: 'user', data: 'Ordinary terminal input' })
  expect(write.appliedByteRange?.endByte).toBe(Buffer.byteLength('Ordinary terminal input'))
})


it('keeps the recipient of a new Inbox event queued behind an empty snapshot eligible for retry', async () => {
  const h = await fixture('initial'), messageId = 'saved-during-empty-check'
  await h.notifications.restore()
  await h.settled()
  const journal = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const check = journal.hasPendingNotification.bind(journal)
  h.prepare.mockRejectedValueOnce(preparationGap('queue-source'))
  vi.spyOn(journal, 'hasPendingNotification').mockImplementationOnce(async id => {
    const emptySnapshot = await check(id)
    expect(emptySnapshot).toBe(false)
    // Let the journal observer queue a real save before this previous check returns.
    const saved = vi.spyOn(h.notifications, 'saved')
    await h.queue.append({ messageId, operationId: 'send-' + messageId, createdAt: Date.now(),
      sender: { kind: 'agent-session', agentSessionId: 'sender' }, senderSessionId: 'sender', senderRunId: 'run-sender',
      recipient: { kind: 'agent-session', agentSessionId: id }, recipientSessionId: id, recipientRunId: h.original.run.runId,
      threadId: messageId, correlationId: messageId, replyTo: null, workspaceId: null, body: 'New during read' }, { deliveryMode: 'reference' })
    await vi.waitFor(() => expect(saved).toHaveBeenCalledWith(id), { timeout: 3000 })
    return emptySnapshot
  })
  h.notifications.saved('recipient')
  await h.settled()
  await vi.waitFor(async () => expect((await h.queue.readByMessageId(messageId))?.notification?.state).toBe('submitted'), { timeout: 4000 })
  expect(h.prepare).toHaveBeenCalledTimes(2)
  expect(h.send).toHaveBeenCalledOnce()
})

it.each(['recovers', 'outage', 'cursor changed'] as const)(
  'a failed retry Run observation keeps the original budget without new mail: %s', async scenario => {
    const h = await fixture('initial'), messageId = 'one-pending-reference'
    h.prepare.mockRejectedValueOnce(preparationGap('queue-source'))
    await h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' },
      messageId, operationId: 'send-' + messageId, text: 'Retained during a Run observation error' })
    await h.settled()
    const failure = new Error('Private retry status unavailable')
    const originalStatus = h.runtimeStatus.getMockImplementation()!
    const observe = vi.fn(async (id: string) => {
      if (scenario === 'outage' || observe.mock.calls.length === 1) {
        if (scenario === 'cursor changed') h.changeByte()
        throw failure
      }
      return originalStatus(id)
    })
    h.runtimeStatus.mockImplementation(observe)
    if (scenario === 'recovers') {
      await vi.waitFor(async () => expect((await h.queue.readByMessageId(messageId))?.notification?.state).toBe('submitted'),
        { timeout: 6000 })
    } else {
      const reads = scenario === 'outage' ? 3 : 2
      await vi.waitFor(() => expect(observe).toHaveBeenCalledTimes(reads), { timeout: 9000 })
      await h.settled()
      expect((await h.queue.readByMessageId(messageId))?.notification?.state).toBe('pending')
      expect(observe).toHaveBeenCalledTimes(reads)
    }
    const outcomes = (await h.rpc.call('message.events', { messageId })).events.filter(e => e.kind === 'a2a-notification-result')
    expect(outcomes.map(e => e.state)).toEqual(scenario === 'recovers' ? ['not-applied', 'submitted'] : ['not-applied'])
    expect(h.events.filter(e => e.type === 'agent-error' && e.message.includes(failure.message))).toHaveLength(1)
    expect(h.prepare).toHaveBeenCalledTimes(scenario === 'recovers' ? 2 : 1)
    expect(h.send).toHaveBeenCalledTimes(scenario === 'recovers' ? 1 : 0)
    expect(h.inner.kernel.input).not.toHaveBeenCalled()
    expect(h.inner.kernel.stop).not.toHaveBeenCalled()
  })

function checkpoint() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

it('a retry Run observation cannot renew its due check on repeated status changes', async () => {
  const h = await fixture('initial'), messageId = 'status-changes'
  h.prepare.mockRejectedValueOnce(preparationGap('queue-source'))
  await h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' },
    messageId, operationId: 'send-' + messageId, text: 'Original reference' })
  await h.settled()
  const status = h.runtimeStatus.getMockImplementation()!, recovered = checkpoint()
  const changed = async () => {
    h.notifications.changed('recipient')
    throw new Error('Run status changed during observation')
  }
  h.runtimeStatus.mockImplementationOnce(changed).mockImplementationOnce(changed).mockImplementationOnce(async id => {
    recovered.resolve()
    return status(id)
  })
  await recovered.promise
  await h.settled()
  expect(h.prepare).toHaveBeenCalledOnce()
  expect(h.send).not.toHaveBeenCalled()
  await vi.waitFor(async () => expect((await h.queue.readByMessageId(messageId))?.notification?.state).toBe('submitted'),
    { timeout: 6000 })
  expect(h.send).toHaveBeenCalledOnce()
})

it.each(['Run', 'Inbox'])('preserves a concurrent Inbox wake when the retry %s observation throws', async source => {
  const h = await fixture('initial')
  const send = (messageId: string) => h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' },
    messageId, operationId: 'send-' + messageId, text: 'Original body ' + messageId })
  const saved = vi.spyOn(h.notifications, 'saved')
  h.prepare.mockRejectedValueOnce(preparationGap('queue-source'))
  await send('first')
  await h.settled()
  const entered = checkpoint(), release = checkpoint()
  const failRead = async () => {
    entered.resolve()
    await release.promise
    throw new Error('Private ' + source + ' observation failed')
  }
  if (source === 'Run') h.runtimeStatus.mockImplementationOnce(failRead)
  else {
    const journal = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
    vi.spyOn(journal, 'hasPendingNotification').mockImplementationOnce(failRead)
  }
  try {
    await entered.promise
    saved.mockClear()
    await send('second')
    // Let both the sender and the journal observer deliver their wake before the
    // failed read exits. A late event would conceal a dropped wake.
    await vi.waitFor(() => expect(saved.mock.calls.filter(([id]) => id === 'recipient').length).toBeGreaterThanOrEqual(2),
      { timeout: 3000 })
  } finally { release.resolve() }
  await h.settled()
  const first = await h.queue.readByMessageId('first'), second = await h.queue.readByMessageId('second')
  expect(h.events.some(event => event.type === 'agent-error' && event.message.includes('Private ' + source + ' observation failed'))).toBe(true)
  expect(second?.notification?.state).toBe('submitted')
  expect(first?.notification?.key).toEqual(second?.notification?.key)
  expect(h.send).toHaveBeenCalledOnce()
  expect(h.prepare).toHaveBeenCalledTimes(2)
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
  expect(h.inner.kernel.stop).not.toHaveBeenCalled()
})

it('disposing the Core notification owner cancels a pending native observation retry', async () => {
  const h = await fixture('initial'), messageId = 'disposed-retry'
  h.prepare.mockRejectedValueOnce(preparationGap('queue-source'))
  await h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, messageId, operationId: 'send-' + messageId, text: 'Retained at shutdown' })
  await h.settled()
  expect(h.prepare).toHaveBeenCalledTimes(1)
  const evidenceReads = h.readEvidence.mock.calls.length
  await h.notifications.dispose()
  await wait(600)
  expect(h.readEvidence).toHaveBeenCalledTimes(evidenceReads)
  expect(h.send).not.toHaveBeenCalled()
  expect((await h.queue.readByMessageId(messageId))?.envelope.body).toBe('Retained at shutdown')
})

it('a delayed observation cannot dispatch into a different Run even when that Run inherited the original Inbox', async () => {
  const h = await fixture('initial'), messageId = 'resumed-after-retry'
  h.prepare.mockImplementationOnce(async () => {
    // Change the authority facts just before the original preparation returns. The scheduler
    // receives no new Session status event until the assertion explicitly sends one below.
    const previous = (await h.store.readMetadata('recipient'))!, at = Date.now(), newRun = { runId: 'resumed-recipient' }
    if (previous.nativeHandle?.kind !== 'provider') throw new Error('Private original Provider identity is missing')
    const continuity: AgentMuxContinuityOperation = { operationId: 'private-resume', agentSessionId: 'recipient', trigger: 'startup',
      policy: normalizeAgentContinuityPolicy({}), previousRun: previous.run, newRun, nativeTarget: previous.nativeHandle,
      admittedAt: at, observedAt: at, rechecks: 0, kind: 'resumed', reason: 'run-ended',
      evidence: { kind: 'run-ended', state: 'exited', observedAt: at } }
    await h.store.compareAndSwap(previous, { ...previous, run: newRun, updatedAt: at, retiredRuns: [...previous.retiredRuns, previous.run],
      nativeBinding: { source: 'semantic-resume-target', run: newRun, observedAt: at },
      continuity, continuityOperations: { [continuity.operationId]: continuity } })
    h.changeRuntimeRun(newRun.runId)
    await h.inner.registry.load('local')
    throw preparationGap('queue-source')
  })
  await h.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' }, messageId, operationId: 'send-' + messageId, text: 'Original Inbox across Run change' })
  await h.settled()
  await wait(600)
  await h.settled()
  expect(h.prepare).toHaveBeenCalledTimes(1)
  expect(h.send).not.toHaveBeenCalled()
  expect(h.client.agentSession('recipient').run.runId,
    JSON.stringify(h.events.filter(event => event.type === 'agent-error').map(event => event.message))).toBe('resumed-recipient')
  h.notifications.changed('recipient')
  const delivered = await vi.waitFor(async () => {
    const original = await h.queue.readByMessageId(messageId)
    expect(original?.notification?.state).toBe('submitted')
    return original!
  })
  expect(delivered.envelope.recipientRunId).toBe(h.original.run.runId)
  expect(delivered.notification?.key?.expectedRun.runId).toBe('resumed-recipient')
})
