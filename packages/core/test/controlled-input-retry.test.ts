import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import { appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { createNativeInputCorrelation, nativeInputCorrelationKey } from '../src/native-input-correlation.js'
import { channelInputMessageId } from '../src/agent-message-input.js'
import { consumeConversationWindowPage, conversationSubmissionAdoption, projectConversationWindow } from '../src/conversation.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'
import { originalInputCanRejoin, projectInputReceipt } from '../src/input-receipt-projection.js'
import { AgentMuxClient } from '../src/client.js'
import type { AgentMuxClientEventPublisher } from '../src/client-event-publisher.js'
import { AgentMuxError } from '../src/errors.js'
import { nativeInputObservationUnavailable } from '../src/prompt-preparation.js'
import { parseAgentInputMailboxPage } from '../src/agent-input-mailbox-codec.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { connectHostedAgentMux } from '../src/hosted-client.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { DEFAULT_AGENT_CONTINUITY_POLICY } from '../src/agent-session-recovery/continuity-contract.js'
import type { AgentInputSubmissionReceipt } from '../src/agent-input-wait.js'
import type { AgentExternalMessageAuthor } from '../src/external-author.js'
import type { AgentMuxStoredAgentSession } from '../src/types.js'
import type { AgentProviderPreparedNativeInput } from '../src/agent-provider.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

const useCli = process.env.AGENTMUX_TEST_INPUT_RETRY_CLI === '1'
const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })

/** Real file Store, original journal, hosted external authority and public RPC; only Runtime I/O is controlled. */
async function fixture(plan: 'single' | 'render' | 'native' | 'queue' = 'single', neighbors = 0, channel?: 'direct') {
  const h = await rpcOwnerFixture(['recipient', ...Array.from({ length: neighbors }, (_, i) => 'other-' + i)]); cleanup.push(h.close)
  const usesNative = plan === 'native' || plan === 'queue'
  const nativeHandle = { kind: 'provider' as const, providerId: 'codex', sessionId: 'original-native', transcriptPath: join(h.root, 'original.jsonl') }
  const old = (await h.store.readMetadata('recipient'))!
  const nativeActor = { protocolId: 'fixture-native-protocol', actorId: 'original-actor', lifecycleOperationId: 'original-native-launch', token: 'a'.repeat(64), launch: { command: 'codex', args: [] } }
  await h.store.compareAndSwap(old, { ...old, nativeHandle, ...(usesNative ? { nativeActor } : {}) })
  let client = h.client, activeRun = old.run.runId, mode: 'refuse' | 'unknown' | 'accept' | 'partial' = 'refuse', authorized = true, expireAfterCheck = false
  const baseInput = h.inner.kernel.input as (id: string, input: { operationId: string; expectedByte: number; data: string }) => Promise<unknown>
  const writes = vi.fn(async (id: string, operation: { operationId: string; expectedByte: number; data: string }) => {
    if (mode === 'refuse' || mode === 'partial' && operation.data === '\r') throw new AgentMuxError('Exact operation was refused before applying bytes.', 'CTXMUX_input_cursor_mismatch', 'not_applied', { disposition: 'not_applied', confirmedInputBytes: 0 })
    const result = await baseInput(id, operation)
    if (mode === 'unknown') throw new Error('Lost original Runtime reply after bytes were applied')
    return result
  })
  const nativeWrites = vi.fn<AgentProviderPreparedNativeInput['send']>(async () => mode === 'refuse'
    ? { outcome: 'not-applied', errorCode: -32600 } : plan === 'queue' ? { outcome: 'admitted', queuedSubmissionId: 'queued-native' } : { outcome: 'admitted', turnId: 'original-native-turn' })
  const install = async (target = client) => {
    const inner = target as unknown as typeof h.inner
    await inner.registry.load('local'); inner.connected = true
    inner.kernel.isConnected = () => true; inner.kernel.identity = () => ({ daemonInstanceId: 'fixture-runtime', protocolVersion: 1, buildIdentity: 'fixture' })
    inner.kernel.status = vi.fn(async (id: string) => ({ ...h.run(id), ...(usesNative ? { pid: 1234 } : {}) })); inner.kernel.input = writes; inner.kernel.stop = vi.fn(async () => ({ disposition: 'graceful' as const }))
    if (plan === 'single') vi.spyOn(target.providers.get('codex'), 'planPromptInput').mockImplementation(text => ({ kind: 'single-phase', data: text + '\r' }))
    if (usesNative) target.providers.get('codex').prepareNativeInput = async (context, selected) => {
      expect(context.nativeActor).toEqual(nativeActor)
      expect(selected).toMatchObject({ providerId: 'codex', nativeSessionId: nativeHandle.sessionId })
      return { plan: { kind: 'native-rpc', protocolId: nativeActor.protocolId, actorId: nativeActor.actorId,
        sourceId: JSON.stringify(['codex', nativeHandle.sessionId]), threadId: nativeHandle.sessionId, operation: plan === 'queue' ? 'queue-idle' : 'start-or-steer' },
        assertCurrent: async () => {}, send: nativeWrites, dispose: () => {} }
    }
  }
  await install()
  const author: AgentExternalMessageAuthor = { kind: 'external', connectionId: 'connection',
    ...(channel ? { authoritySource: { hostingRuntimeId: 'original-runtime', executionRuntimeId: 'original-runtime' } } : {}),
    actor: { application: { domain: 'example.test', appId: 'application' }, idType: 'user-id', userId: 'original-author' },
    externalConversationId: 'original-room', externalMessageId: 'platform-message', bindingId: 'binding', bindingRevision: 1, grantId: 'grant', grantRevision: 1 }
  const assertCurrent = vi.fn(async (identity, intent) => {
    expect(identity).toEqual(author)
    expect(intent).toMatchObject({ agentSessionId: 'recipient', expectedRun: old.run, operationId: 'original-operation', messageId: 'original-message', body: 'Original external input\n原文' })
    if (!authorized) throw new AgentMuxError('Original author grant revoked.', 'INGRESS_ACTOR_NOT_AUTHORIZED')
    if (expireAfterCheck) { authorized = false; expireAfterCheck = false }
  })
  const identity = () => ({ runtimeId: 'original-runtime', ownerInstanceId: 'original-host', protocolVersion: 2 as const, processId: process.pid,
    ctxmux: client.runtimeIdentity(), availability: 'connected' as const })
  let hosted = new AgentMuxHostedRuntimeService(client, h.store.path, identity, undefined, { assertCurrent })
  const server = new AgentMuxControlServer({ socketPath: join(h.root, 'retry.sock'), coreClients: () => [{ hostId: 'local', client }], hostedRuntime: () => hosted })
  await server.start(); cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanup.push(() => rpc.dispose())
  let peer = await connectHostedAgentMux({ rpc }); cleanup.push(async () => { await peer.dispose(); hosted.dispose(); if (client !== h.client) await client.dispose() })
  const settled = (target = client): Promise<void> => Reflect.get(target, 'inputWaitingRecipients').waitForIdle()
  const key = { kind: 'message' as const, agentSessionId: 'recipient', expectedRun: old.run, messageId: 'original-message' }
  const read = async () => (await rpc.call('agent.input.inspect', { key })).input!
  const submit = async () => {
    await peer.submitAgentMessage({ agentSessionId: 'recipient', execution: 'immediate',
      ...(channel ? { sourceChannel: 'agent-message' as const, conversationKind: channel,
        moteReply: { ingressId: 'original-ingress', route: 'original-owner' as const } } : {}), admissionIntent: plan === 'queue' ? { kind: 'session-conversation', expectedRun: old.run } : plan === 'native'
      ? { kind: 'native-conversation', expectedRun: old.run, source: { providerId: 'codex', nativeSessionId: nativeHandle.sessionId } }
      : { kind: 'manual-actor', expectedRun: old.run }, envelope: {
      ...(channel ? { channelProfile: { actor: author.actor, state: 'observed' as const, checkedAt: 1, freshness: 'current' as const,
        profile: { name: 'Original sender', avatarUrl: 'https://example.invalid/channel-avatar', observedAt: 1 } } } : {}),
      schema: 'agentmux.a2a.v1', operationId: 'original-operation', messageId: key.messageId, sender: author, recipient: { kind: 'agent-session', agentSessionId: 'recipient' },
      senderSessionId: null, senderRunId: null, recipientSessionId: 'recipient', recipientRunId: old.run.runId, createdAt: 1, body: 'Original external input\n原文',
      threadId: 'thread', correlationId: 'correlation', replyTo: null, workspaceId: null
    } })
    await settled(); return await read()
  }
  const rejoin = (receipt: AgentInputSubmissionReceipt) => rpc.call('agent.input.rejoin', { ref: receipt.ref })
  const wireMailboxes = async (receipt: AgentInputSubmissionReceipt) => {
    const read = { agentSessionId: 'recipient' }
    const [routed, hosted] = await Promise.all([rpc.call('agent.input.ls', { hostId: 'local', ...read }), peer.readAgentInputMailbox(read)])
    for (const page of [routed, hosted]) {
      expect(page.items).toHaveLength(1)
      expect(page.items[0]).toMatchObject({ kind: 'item', item: { kind: 'controlled', intent: { key }, receipt } })
    }
    const tampered = structuredClone(hosted), entry = tampered.items[0]!
    if (entry.kind !== 'item' || entry.item.kind !== 'controlled' || !entry.item.receipt?.control.deliveryKey) throw new Error('Expected original controlled successor')
    const delivery = entry.item.receipt.control.deliveryKey
    if (delivery.kind !== 'message') throw new Error('Expected original message input')
    delivery.messageId = 'foreign-logical-message'
    expect(() => parseAgentInputMailboxPage(tampered, read)).toThrow()
    return hosted
  }
  const recipientRejoin = (receipt: AgentInputSubmissionReceipt, capability = h.capability) => rpc.call('agent.input.rejoin', { ref: receipt.ref },
    { credentials: { agentSessionId: 'recipient', capability } })
  const reopen = async () => {
    await peer.dispose(); hosted.dispose(); await client.dispose()
    client = new AgentMuxClient({ store: h.store }); await install()
    hosted = new AgentMuxHostedRuntimeService(client, h.store.path, identity, undefined, { assertCurrent })
    peer = await connectHostedAgentMux({ rpc })
  }
  const resumeFacts = async () => {
    const previous = (await h.store.readMetadata('recipient'))!; activeRun = 'resumed-original-run'
    const operation = { operationId: 'original-resume', agentSessionId: 'recipient', trigger: 'input', policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY, continuationEnabled: false },
      previousRun: previous.run, newRun: { runId: activeRun }, nativeTarget: nativeHandle, admittedAt: 1, observedAt: 1, rechecks: 0, kind: 'resumed' as const,
      reason: 'run-ended', evidence: { kind: 'run-ended' as const, state: 'exited' as const, observedAt: 1 } }
    const next: AgentMuxStoredAgentSession = { ...previous, run: operation.newRun, retiredRuns: [...previous.retiredRuns, previous.run],
      nativeBinding: { source: 'semantic-resume-target', run: operation.newRun, observedAt: 1 }, continuity: operation,
      continuityOperations: { ...previous.continuityOperations, [operation.operationId]: operation } }
    delete next.promptCompletionAdmission; delete next.terminalPromptSubmission
    await h.store.compareAndSwap(previous, next); await (client as unknown as typeof h.inner).registry.load('local')
  }
  return { ...h, get client() { return client }, key, old, read, submit, rejoin, wireMailboxes, recipientRejoin, reopen, resumeFacts, rpc, settled, writes, nativeWrites, assertCurrent, install,
    setMode(value: typeof mode) { mode = value }, revoke() { authorized = false }, expireAfterNextCheck() { expireAfterCheck = true },
    disconnect() { Reflect.set(client, 'connected', false) },
    advanceCursor: () => baseInput(activeRun, { operationId: 'independent-terminal-input', expectedByte: h.run(activeRun).acceptedInputBytes!, data: 'intervening input' }),
    cli: (ref: AgentInputSubmissionReceipt['ref'], scope?: 'wake-only') => runCompiledObjectCli(['--endpoint', 'unix:' + server.path, 'agent', 'input', 'rejoin', '--input', '-'], objectCliEnvironment(h.root), JSON.stringify({ ref, scope })) }
}

it.each([['indexed', 0], ['journal', 0], ['journal', 32], ['conflicting-source', 32], ['terminal', 0]] as const)(
  'verifies the hosted connector echo via %s with %i unrelated Sessions after reopen', async (locator, others) => {
  const terminal = locator === 'terminal', retained = locator === 'journal' || locator === 'conflicting-source'
  const h = await fixture(terminal ? 'single' : 'queue', others)
  h.setMode('accept')
  const receipt = await h.submit()
  expect(receipt.status).toBe(terminal ? 'terminal-confirmed' : 'admitted')
  const record = await h.client.inspectAgentPromptSubmission(h.key)
  const intent = record!.admission!.intent!, wire = intent.prompt
  expect(channelInputMessageId(wire)).toBe(h.key.messageId)
  const source = { providerId: 'codex', nativeSessionId: 'original-native' }
  const query = { agentSessionId: h.key.agentSessionId, source, messageId: h.key.messageId, wire }
  if (retained) {
    await h.resumeFacts()
    // Recreate the original persisted shape on the fixture's private disk. Keep the
    // dispatched input, frozen native actor, correlation and queue receipt intact.
    const db = new DatabaseSync(h.store.path)
    try {
      db.prepare('DELETE FROM prompt_message_locations WHERE session_id=? AND message_id=?').run(h.key.agentSessionId, h.key.messageId)
      const remove = locator === 'journal' ? "json_remove(json, '$.admission.intent.messageId', '$.admission.intent.textInputSource')"
        : "json_set(json_remove(json, '$.admission.intent.messageId'), '$.admission.intent.textInputSource.nativeSessionId', 'another-thread')"
      expect(db.prepare(`UPDATE prompt_admissions SET json=${remove} WHERE session_id=? AND run_id=? AND record_id=?`)
        .run(h.key.agentSessionId, h.key.expectedRun.runId, JSON.stringify(['submission', h.key.messageId])).changes).toBe(1)
    } finally { db.close() }
    expect(await h.store.readPromptMessageClaim(query)).toBeNull()
  } else {
    expect(intent).toMatchObject({ messageId: h.key.messageId, textInputSource: source })
    expect(await h.store.readPromptMessageClaim(query)).toEqual(record)
  }
  const native = (id: string, text: string) => ({ type: 'event_msg', payload: {
    type: 'item_completed', thread_id: source.nativeSessionId, turn_id: 'original-native-turn',
    item: { type: 'UserMessage', id, content: [{ type: 'text', text }] }
  } })
  await writeFile(join(h.root, 'original.jsonl'), [{ type: 'session_meta', payload: { id: source.nativeSessionId, cwd: h.root, history_mode: 'paginated' } },
    native('original-observation', wire), native('altered-observation', wire + ' changed')].map(row => JSON.stringify(row) + '\n').join(''))
  await h.reopen()
  const directory = vi.spyOn(h.store, 'readSessionDirectory'), reads = vi.spyOn(h.store, 'readPromptAdmission')
  const writes = vi.spyOn(h.store, 'compareAndSwapMetadata')
  const ref = { agentSessionId: h.key.agentSessionId, hostId: 'local' }
  const part = consumeConversationWindowPage(await settledConversationOpening(input => h.rpc.call('agent.conversation.inspect', input), ref))
  if (part.kind !== 'complete') throw Error('Expected a complete connector window')
  const inputs = projectConversationWindow(part.snapshot).inputs
  if (locator === 'conflicting-source') {
    expect(inputs.map(input => input.records.length)).toEqual([1, 1, 1])
  } else {
    expect(inputs.map(input => input.records.length).sort()).toEqual([1, 2])
    expect(inputs.find(input => input.records.length === 2)).toMatchObject({ author: { kind: 'external', externalMessageId: 'platform-message' } })
    expect(inputs.find(input => input.records.length === 1)?.author).toEqual({ kind: 'unknown' })
  }
  expect(directory).not.toHaveBeenCalled()
  expect(writes).not.toHaveBeenCalled()
  if (retained) expect(reads).toHaveBeenCalledTimes(2)
  for (const [id, run, op] of reads.mock.calls) expect([id, run, op]).toEqual([h.key.agentSessionId, h.key.expectedRun, h.key.messageId])
  expect(h.nativeWrites).toHaveBeenCalledTimes(terminal ? 0 : 1)
  expect(h.writes).toHaveBeenCalledTimes(terminal ? 1 : 0)
})

it.each(['live', 'reopened'] as const)('projects the external channel body and exact actor through an admitted native echo (%s)', async mode => {
  const h = await fixture('queue', 0, 'direct')
  h.setMode('accept')
  const receipt = await h.submit()
  expect(receipt.status).toBe('admitted')
  const admission = receipt.admission!.admission!
  if (admission.transport !== 'native') throw new Error('Expected original native admission')
  const wire = admission.intent!.prompt, sender = admission.intent!.message!.authorExternal!
  const { grantId: _grant, grantRevision: _revision, ...author } = sender
  expect(author.authoritySource).toBeDefined()
  expect(wire).toContain('https://example.invalid/channel-avatar')
  const native = (id: string, text: string, clientId: string) => ({ type: 'event_msg', payload: {
    type: 'item_completed', thread_id: 'original-native', turn_id: id,
    item: { type: 'UserMessage', id, client_id: clientId, content: [{ type: 'text', text }] }
  } })
  const path = join(h.root, 'original.jsonl')
  const ref = { agentSessionId: h.key.agentSessionId, hostId: 'local', inputProjection: 'committed' as const, processDetails: 'outline' as const }
  const open = async () => {
    const part = consumeConversationWindowPage(await settledConversationOpening(input => h.rpc.call('agent.conversation.inspect', input), ref))
    if (part.kind !== 'complete') throw new Error('Expected the complete connector window')
    return part.snapshot
  }
  await writeFile(path, JSON.stringify({ type: 'session_meta', payload: { id: 'original-native', cwd: h.root, history_mode: 'paginated' } }) + '\n')
  const before = mode === 'live' ? await open() : undefined
  if (before) {
    const { inputs } = projectConversationWindow(before)
    expect(inputs).toMatchObject([{ author, inputRef: h.key, content: 'Original external input\n原文',
      source: { kind: 'captured' }, inputSubmission: { status: 'admitted' } }])
  }
  await appendFile(path, [
    native('original', wire, admission.native.plan.clientCorrelation!),
    native('altered', wire.replace('Original sender', 'Another sender'), 'unrelated')
  ].map(row => JSON.stringify(row) + '\n').join(''))
  if (!before) await h.reopen()
  const part = before ? consumeConversationWindowPage(await h.rpc.call('agent.conversation.changes', {
    ...ref, view: before.window.view!, checkpoint: before.window.checkpoint
  }), undefined, before) : { kind: 'complete', snapshot: await open() } as const
  if (part.kind !== 'complete') throw new Error('Expected a complete native echo')
  const { records, inputs } = projectConversationWindow(part.snapshot)
  const record = records.find(row => row.records?.some(part => part.original.kind === 'captured' && part.original.item.inputRef))
  const captured = record?.records?.find(part => part.original.kind === 'captured')!
  expect(record?.records).toHaveLength(2)
  expect(conversationSubmissionAdoption(record!, captured)).toBe('confirmed')
  expect(record?.author).toEqual(author)
  expect(record).toMatchObject({ author, event: { author }, content: 'Original external input\n原文',
    input: { author, inputRef: h.key, source: { kind: 'captured' }, inputSubmission: { status: 'admitted' } } })
  expect(inputs).toHaveLength(2)
  expect(inputs.find(item => item.inputRef)).toMatchObject({ author, content: record!.content })
  expect(inputs.find(item => !item.inputRef)?.author).toEqual({ kind: 'unknown' })
  expect(h.nativeWrites).toHaveBeenCalledOnce()
})

it('retains only the accepted native turn for an exact channel echo after reopening', async () => {
  const h = await fixture('native', 0, 'direct')
  h.setMode('accept')
  const receipt = await h.submit(), admission = receipt.admission!.admission!
  if (admission.transport !== 'native') throw new Error('Expected original native admission')
  const { turnId, plan: { clientCorrelation } } = admission.native
  expect(turnId).toBe('original-native-turn')
  const user = (id: string, turn: string, clientId?: string) => ({ type: 'event_msg', payload: {
    type: 'item_completed', thread_id: 'original-native', turn_id: turn,
    item: { type: 'UserMessage', id, client_id: clientId, content: [{ type: 'text', text: admission.intent!.prompt }] }
  } })
  await writeFile(join(h.root, 'original.jsonl'), [
    { type: 'session_meta', payload: { id: 'original-native', cwd: h.root, history_mode: 'paginated' } },
    user('exact', turnId!, clientCorrelation), user('wrong-turn', 'other-turn', clientCorrelation),
    user('different-token', turnId!, createNativeInputCorrelation(h.key)), user('text-only', turnId!)
  ].map(row => JSON.stringify(row) + '\n').join(''))
  await h.reopen()
  const page = await h.client.sessionHistoryPage(h.key.agentSessionId)
  const rows = page.items.filter(item => item.kind === 'user-message')
  expect(rows).toHaveLength(4)
  const exact = rows.filter(item => item.conversation?.nativeInput?.turnId !== undefined)
  expect(exact.map(item => item.conversation)).toMatchObject([{ adoptedInput: { key: h.key },
    nativeInput: { semanticItemId: 'exact', turnId, clientCorrelation } }])
  for (const row of rows.filter(item => item !== exact[0])) expect(row.conversation).toMatchObject({
    adoptedInput: { key: h.key }, nativeInput: { textMessage: true, messageId: h.key.messageId }
  })
  expect(h.nativeWrites).toHaveBeenCalledOnce()
})

it.each(['original', 'missing', 'different', 'duplicate'] as const)(
  'settles an adopted external message only with one frozen queue correlation (%s)', async evidence => {
  const h = await fixture('queue')
  h.setMode('accept')
  expect((await h.submit()).status).toBe('admitted')
  const claim = (await h.client.inspectAgentPromptSubmission(h.key))!.admission!
  if (claim.transport !== 'native') throw new Error('Expected original native queue admission')
  const wire = claim.intent!.prompt, correlation = claim.native.plan.clientCorrelation
  const clientId = evidence === 'missing' ? undefined : evidence === 'different' ? createNativeInputCorrelation(h.key) : correlation
  const event = (type: string, ordinal: number, id?: string) => ({
    timestamp: new Date(ordinal * 1000).toISOString(), ordinal, type: 'event_msg',
    payload: { type, thread_id: 'original-native', turn_id: 'turn-one',
      ...(id ? { item: { type: 'UserMessage', id, client_id: clientId, content: [{ type: 'text', text: wire }] } } : {}) }
  })
  await writeFile(join(h.root, 'original.jsonl'), [
    { type: 'session_meta', payload: { id: 'original-native', cwd: h.root, history_mode: 'paginated' } },
    event('task_started', 1), event('item_completed', 2, 'one'),
    ...(evidence === 'duplicate' ? [event('item_completed', 3, 'two')] : []), event('task_complete', 4)
  ].map(row => JSON.stringify(row) + '\n').join(''))
  const page = await h.client.sessionHistoryPage(h.key.agentSessionId)
  expect(page.nextCursor).toBeNull()
  expect(page.changesCursor).toBeTruthy()
  const rows = page.items.filter(item => item.kind === 'user-message')
  expect(rows).toHaveLength(evidence === 'duplicate' ? 2 : 1)
  for (const row of rows) expect(row.conversation).toMatchObject({ adoptedInput: { key: h.key }, nativeInput: { textMessage: true } })
  const observed = await h.client.inspectAgentPromptSubmission(h.key)
  expect(observed?.nativeResult).toMatchObject(evidence === 'original'
    ? { state: 'completed', nativeTurnId: 'turn-one', correlation: { kind: 'native-adoption',
      clientCorrelation: correlation, nativeRecordId: rows[0]!.id, queuedSubmissionId: 'queued-native' } }
    : { state: 'unknown' })
  expect(h.nativeWrites).toHaveBeenCalledOnce()
  expect(h.writes).not.toHaveBeenCalled()
})

async function manualInput(h: Awaited<ReturnType<typeof fixture>>, submissionId = 'manual-original') {
  const key = { kind: 'prompt' as const, agentSessionId: 'recipient', expectedRun: h.old.run, submissionId }
  await h.client.submitAgentPrompt({ agentSessionId: key.agentSessionId, expectedRun: key.expectedRun, operationId: submissionId,
    prompt: '原消息 keeps its MID', execution: 'immediate', admissionIntent: { kind: 'manual-actor' }, authorHuman: true })
  await h.settled()
  return (await h.client.inspectAgentInput({ key }))!
}

it.each(['single', 'render'] as const)('automatically continues one wholly refused live manual %s input at the current cursor with its original MID', async plan => {
  const h = await fixture(plan)
  const write = h.writes.getMockImplementation()!
  h.writes.mockImplementationOnce(async (run, operation) => {
    await h.advanceCursor()
    try { return await write(run, operation) } finally { h.setMode('accept') }
  })
  const result = await manualInput(h)
  expect(result).toMatchObject({ status: 'terminal-confirmed', ref: { waitGeneration: 2 }, control: { retry: { previousKey: result.key } } })
  const original = await h.client.inspectAgentPromptSubmission(result.key), intent = original!.admission!.intent!
  expect(original!.admission!.notApplied).toBe(true)
  expect(intent.messageId).toBeTruthy()
  expect(result.admission!.admission!.intent).toMatchObject({ prompt: intent.prompt, messageId: intent.messageId })
  expect(result.admission!.admission!.startByte).toBe(Buffer.byteLength('intervening input'))
  const payload = intent.plan.kind === 'render-then-submit' ? intent.plan.payload : intent.prompt + '\r'
  expect(h.writes.mock.calls.map(([, op]) => op.data)).toEqual(plan === 'single' ? [payload, payload] : [payload, payload, '\r'])
  expect(h.writes.mock.calls[0]![1].operationId).not.toBe(h.writes.mock.calls[1]![1].operationId)
})

it('keeps the automatic retry scoped to its own admission and Session as unrelated Sessions grow', async () => {
  const measure = async (others: number) => {
    const h = await fixture('single', others)
    const directory = vi.spyOn(h.store, 'readSessionDirectory'), reads = vi.spyOn(h.store, 'readPromptAdmission')
    const writes = vi.spyOn(h.store, 'compareAndSwapMetadata')
    const result = await manualInput(h)
    expect(result.status).toBe('not-applied')
    expect(h.writes).toHaveBeenCalledTimes(2)
    expect(directory).not.toHaveBeenCalled()
    expect(reads.mock.calls.length).toBeGreaterThan(0)
    expect(new Set(reads.mock.calls.map(([id]) => id))).toEqual(new Set(['recipient']))
    expect(writes.mock.calls.length).toBeGreaterThan(0)
    return [reads.mock.calls.length, writes.mock.calls.length]
  }
  expect(await measure(32)).toEqual(await measure(0))
})

it.each(['single', 'render'] as const)('dispatches a second saved manual %s input as the previous recipient drain exits', async plan => {
  const h = await fixture(plan)
  h.setMode('accept')
  const owner = h.client as unknown as {
    advanceInputWaiting: AgentMuxClient['advanceInputWaiting']
    retainOriginalInputWait: AgentMuxClient['retainOriginalInputWait']
  }
  const advance = owner.advanceInputWaiting.bind(owner), retain = owner.retainOriginalInputWait.bind(owner)
  let wroteFirst!: () => void, savedSecond!: () => void, releaseSecond!: () => void
  const written = new Promise<void>(resolve => { wroteFirst = resolve })
  const saved = new Promise<void>(resolve => { savedSecond = resolve })
  const release = new Promise<void>(resolve => { releaseSecond = resolve })
  // Both journal commits and both dispatches stay real. Let the second registration
  // resume at the first drain's final await, before its pending promise settles.
  vi.spyOn(owner, 'advanceInputWaiting').mockImplementationOnce(async context => {
    await advance(context)
    wroteFirst()
    await saved
    releaseSecond()
  })
  vi.spyOn(owner, 'retainOriginalInputWait').mockImplementation(async (...args) => {
    const key = args[0].key
    if (key.kind === 'prompt' && key.submissionId === 'second-message') {
      savedSecond()
      await release
    }
    return retain(...args)
  })
  const first = manualInput(h)
  await Promise.race([written, first])
  const [a, b] = await Promise.all([first, manualInput(h, 'second-message')]).finally(savedSecond)
  expect([a.status, b.status]).toEqual(['terminal-confirmed', 'terminal-confirmed'])
  const intents = [a, b].map(result => result.admission!.admission!.intent!)
  expect(intents[1]!.messageId).not.toBe(intents[0]!.messageId)
  expect(h.writes.mock.calls.map(([, op]) => op.data)).toEqual(intents.flatMap(intent =>
    intent.plan.kind === 'render-then-submit' ? [intent.plan.payload, '\r'] : [intent.prompt + '\r']))
})

it('preserves a failed message across a later successful identical prompt and retries only the explicitly selected MID', async () => {
  const h = await fixture('render')
  const failed = await manualInput(h)
  expect(failed.status).toBe('not-applied')
  h.setMode('accept')
  const later = await manualInput(h, 'second-message')
  expect(later.status).toBe('terminal-confirmed')
  const firstIntent = failed.admission!.admission!.intent!, secondIntent = later.admission!.admission!.intent!
  expect(secondIntent.message!.userContent).toBe(firstIntent.message!.userContent)
  expect(secondIntent.messageId).not.toBe(firstIntent.messageId)
  expect(await h.client.inspectAgentInput({ key: failed.key })).toEqual(failed)
  const before = h.writes.mock.calls.length
  await h.client.rejoinAgentInputWaiting({ ref: failed.ref })
  await h.settled()
  const done = await h.client.inspectAgentInput({ key: failed.key })
  expect(done).toMatchObject({ key: failed.key, status: 'terminal-confirmed', admission: { admission: {
    intent: { messageId: firstIntent.messageId, prompt: firstIntent.prompt }, startByte: later.admission!.admission!.endByte } } })
  expect(h.writes).toHaveBeenCalledTimes(before + 2)
  expect(await h.client.inspectAgentInput({ key: later.key })).toEqual(later)
})

it('does not swallow a manual retry between the durable refusal and observer cleanup', async () => {
  const h = await fixture()
  const read = h.client.inspectAgentPromptSubmission.bind(h.client)
  let reveal!: () => void, release!: () => void
  const visible = new Promise<void>(resolve => { reveal = resolve })
  const cleanup = new Promise<void>(resolve => { release = resolve })
  let held = false
  vi.spyOn(h.client, 'inspectAgentPromptSubmission').mockImplementation(async key => {
    const record = await read(key)
    if (!held && key.attemptId && record?.admission?.notApplied) {
      held = true
      reveal()
      await cleanup
    }
    return record
  })
  const sending = manualInput(h)
  try {
    await Promise.race([visible, sending])
    expect(held).toBe(true)
    const observed = await h.client.inspectAgentInput({ key: { kind: 'prompt', agentSessionId: 'recipient',
      expectedRun: h.old.run, submissionId: 'manual-original' } })
    expect(observed?.status).toBe('not-applied')
    h.setMode('accept')
    const response = await h.client.rejoinAgentInputWaiting({ ref: observed!.ref })
    expect(response.ref.waitGeneration).toBe(observed!.ref.waitGeneration + 1)
  } finally { release(); await h.settled() }
  expect((await sending).status).toBe('terminal-confirmed')
  expect(h.writes).toHaveBeenCalledTimes(3)
})

it('stops automatic manual retries after one successor and lets only a fresh explicit action advance it', async () => {
  const h = await fixture(), failed = await manualInput(h)
  expect(failed.status).toBe('not-applied')
  expect(failed.ref.waitGeneration).toBe(2)
  expect(h.writes).toHaveBeenCalledTimes(2)
  h.setMode('accept')
  await h.client.rejoinAgentInputWaiting({ ref: failed.ref, scope: 'wake-only' })
  await h.client.rejoinAgentInputWaiting({ ref: { ...failed.ref, waitGeneration: 1 } })
  await h.settled()
  expect(await h.client.inspectAgentInput({ key: failed.key })).toEqual(failed)
  expect(h.writes).toHaveBeenCalledTimes(2)
  await Promise.all([1, 2].map(() => h.client.rejoinAgentInputWaiting({ ref: failed.ref })))
  await h.settled()
  const done = (await h.client.inspectAgentInput({ key: failed.key }))!
  expect(done).toMatchObject({ status: 'terminal-confirmed', ref: { waitGeneration: 3 } })
  expect(h.writes).toHaveBeenCalledTimes(3)
  expect(projectInputReceipt(failed, done)).toEqual(done)
  expect(projectInputReceipt(done, failed)).toEqual(done)
  const bad = structuredClone(done)
  bad.control.retry!.previousGateId = 'different-gate'
  expect(() => projectInputReceipt(failed, bad)).toThrowError(expect.objectContaining({ code: 'CONTROL_REQUEST_CONFLICT' }))
})

it.each(['unknown', 'partial'] as const)('never retries a manual %s write on rejection, inspection or rejoin', async mode => {
  const h = await fixture('render')
  h.setMode(mode)
  const ambiguous = await manualInput(h)
  expect(ambiguous.status).toBe('unknown')
  expect(originalInputCanRejoin(ambiguous)).toBe(false)
  h.setMode('accept')
  await h.client.rejoinAgentInputWaiting({ ref: ambiguous.ref })
  await h.settled()
  expect(h.writes).toHaveBeenCalledTimes(mode === 'unknown' ? 1 : 2)
})

it.each(['single', 'render'] as const)('public author rejoin creates one %s successor at the current byte fence and preserves the failed receipt', async plan => {
  const h = await fixture(plan), first = await h.submit()
  expect(first).toMatchObject({ key: h.key, status: 'not-applied', observation: 'closed', control: { state: 'dispatch-authorized' } })
  const failed = await h.client.inspectAgentPromptSubmission(h.key), writesBefore = h.writes.mock.calls.length
  if (useCli) {
    const result = await h.cli(first.ref, 'wake-only')
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout).result).toMatchObject({ key: h.key, status: 'not-applied', ref: first.ref })
    expect(h.writes).toHaveBeenCalledTimes(writesBefore)
  }
  await h.advanceCursor(); h.setMode('accept')
  const [a, b] = await Promise.all([h.rejoin(first), h.rejoin(first)])
  expect(a.ref).toEqual(b.ref); expect(a.ref.waitGeneration).toBe(first.ref.waitGeneration + 1)
  await h.settled()
  const completed = await h.read()
  expect(completed).toMatchObject({ key: h.key, status: 'terminal-confirmed', ref: a.ref,
    control: { deliveryKey: { ...h.key, attemptId: expect.any(String) }, retry: { previousKey: h.key, previousGateId: first.control.gateId, previousWaitGeneration: first.ref.waitGeneration } } })
  expect(completed.admission!.admission!.inputKey).toEqual(completed.control.deliveryKey)
  expect(completed.admission!.admission!.intent!.prompt).toBe(failed!.admission!.intent!.prompt)
  expect(completed.admission!.admission!.startByte).toBe(Buffer.byteLength('intervening input'))
  expect(await h.client.inspectAgentPromptSubmission(h.key)).toEqual(failed)
  expect(h.writes.mock.calls.length - writesBefore).toBe(plan === 'single' ? 1 : 2)
  expect((await h.rejoin(first)).ref).toEqual(completed.ref)
  expect(h.writes.mock.calls.length - writesBefore).toBe(plan === 'single' ? 1 : 2)
  const mailbox = await h.client.readAgentInputMailbox({ agentSessionId: 'recipient' })
  expect(mailbox.items).toHaveLength(1)
  await h.wireMailboxes(completed)
  if (useCli) {
    const result = await h.cli(first.ref)
    expect(result.code, result.stderr).toBe(0)
    expect(completed.controlPosition?.sequence).toBeGreaterThan(first.controlPosition!.sequence)
    expect(JSON.parse(result.stdout).result).toMatchObject({ key: h.key, ref: completed.ref, status: 'terminal-confirmed', controlPosition: completed.controlPosition })
  }
})

it('retries a confirmed whole native refusal with a fresh correlation and the same original conversation', async () => {
  const h = await fixture('native'), first = await h.submit()
  expect(first.status).toBe('not-applied')
  const original = await h.client.inspectAgentPromptSubmission(h.key)
  h.setMode('accept'); await h.rejoin(first); await h.settled()
  const complete = await h.read()
  expect(complete).toMatchObject({ key: h.key, status: 'admitted', ref: { waitGeneration: first.ref.waitGeneration + 1 },
    admission: { admission: { transport: 'native', native: { outcome: 'admitted' } } } })
  expect(h.nativeWrites).toHaveBeenCalledTimes(2)
  const [originalPlan, successorPlan] = h.nativeWrites.mock.calls.map(([, plan]) => plan)
  expect(successorPlan).toMatchObject({ threadId: originalPlan!.threadId, sourceId: originalPlan!.sourceId, actorId: originalPlan!.actorId })
  expect(successorPlan!.clientCorrelation).not.toEqual(originalPlan!.clientCorrelation)
  expect(await h.client.inspectAgentPromptSubmission(h.key)).toEqual(original)
  expect(h.writes).not.toHaveBeenCalled()
  const page = await h.wireMailboxes(complete), entry = structuredClone(page.items[0]!)
  if (entry.kind !== 'item' || entry.item.kind !== 'controlled' || !entry.item.receipt?.control.deliveryKey) throw new Error('Expected original native successor')
  entry.item.receipt.control.deliveryKey.expectedRun = { runId: 'unrelated-native-run' }
  entry.item.receipt.admission = null; entry.item.receipt.status = 'unknown'
  expect(() => parseAgentInputMailboxPage({ ...page, items: [entry] }, { agentSessionId: 'recipient' })).toThrow()
})

it('allows the exact recipient to continue one refused external input while rechecking its original author', async () => {
  const h = await fixture(), first = await h.submit(), original = await h.client.inspectAgentPromptSubmission(h.key)
  h.setMode('accept')
  const [a, b] = await Promise.all([h.recipientRejoin(first), h.recipientRejoin(first)]); await h.settled()
  expect(a.ref).toEqual(b.ref)
  expect(await h.read()).toMatchObject({ status: 'terminal-confirmed', key: h.key, ref: { waitGeneration: first.ref.waitGeneration + 1 } })
  expect(h.writes).toHaveBeenCalledTimes(2)
  expect(await h.client.inspectAgentPromptSubmission(h.key)).toEqual(original)
  expect((await h.recipientRejoin(first)).ref).toEqual(a.ref)
  expect(h.assertCurrent).toHaveBeenCalled()
})

it('does not let recipient continuation bypass revoked original author authority', async () => {
  const h = await fixture(), first = await h.submit(), before = h.writes.mock.calls.length
  h.revoke(); h.setMode('accept')
  await expect(h.recipientRejoin(first)).rejects.toMatchObject({ code: 'INGRESS_ACTOR_NOT_AUTHORIZED' })
  expect(await h.read()).toEqual(first); expect(h.writes).toHaveBeenCalledTimes(before)
})

it('reconstructs an unclaimed successor after Core reopens and verifies the same Session resume using current external authority', async () => {
  const h = await fixture(), first = await h.submit(), original = await h.client.inspectAgentPromptSubmission(h.key)
  h.disconnect()
  const waiting = await h.rejoin(first); await h.settled()
  expect(await h.read()).toMatchObject({ status: 'waiting', ref: waiting.ref, control: { retry: { previousKey: h.key } } })
  await h.reopen(); await h.resumeFacts(); h.setMode('accept')
  const before = h.writes.mock.calls.length
  await h.rejoin(waiting); await h.settled()
  expect(await h.read()).toMatchObject({ key: h.key, ref: waiting.ref, status: 'terminal-confirmed',
    control: { deliveryKey: { ...h.key, expectedRun: { runId: 'resumed-original-run' }, attemptId: expect.any(String) } } })
  expect(h.writes.mock.calls.slice(before).map(([id]) => id)).toEqual(['resumed-original-run'])
  expect(await h.client.inspectAgentPromptSubmission(h.key)).toEqual(original)
  expect(h.assertCurrent).toHaveBeenCalled()
  await h.wireMailboxes(await h.read())
})

it.each(['unknown', 'partial', 'accept'] as const)('does not create another attempt for %s original effects', async effect => {
  const h = await fixture(effect === 'partial' ? 'render' : 'single'); h.setMode(effect)
  const first = await h.submit(), original = await h.client.inspectAgentPromptSubmission(h.key), before = h.writes.mock.calls.length
  expect(first.status).toBe(effect === 'accept' ? 'terminal-confirmed' : 'unknown')
  h.setMode('accept'); await h.rejoin(first); await h.settled()
  expect(await h.read()).toEqual(first); expect(h.writes).toHaveBeenCalledTimes(before)
  expect(await h.client.inspectAgentPromptSubmission(h.key)).toEqual(original)
})

it('refuses a revoked original external author without changing the failed receipt or stopping its healthy Run', async () => {
  const h = await fixture(), first = await h.submit(), before = h.writes.mock.calls.length
  h.revoke(); h.setMode('accept')
  await expect(h.rejoin(first)).rejects.toMatchObject({ code: 'INGRESS_ACTOR_NOT_AUTHORIZED' })
  expect(await h.read()).toEqual(first); expect(h.writes).toHaveBeenCalledTimes(before)
  expect(h.inner.kernel.stop).not.toHaveBeenCalled()
})

it('rechecks the original authority before entering the predecessor CAS', async () => {
  const h = await fixture(), first = await h.submit(), before = h.writes.mock.calls.length
  h.expireAfterNextCheck(); h.setMode('accept')
  await expect(h.rejoin(first)).rejects.toMatchObject({ code: 'INGRESS_ACTOR_NOT_AUTHORIZED' })
  expect(await h.read()).toEqual(first); expect(h.writes).toHaveBeenCalledTimes(before)
})

it('retains each rejected attempt and reads current facts for an older ref without creating another attempt', async () => {
  const h = await fixture(), first = await h.submit(), original = await h.client.inspectAgentPromptSubmission(h.key)
  await h.rejoin(first); await h.settled()
  const second = await h.read(), secondKey = second.control.deliveryKey!
  expect(second).toMatchObject({ status: 'not-applied', ref: { key: h.key, waitGeneration: first.ref.waitGeneration + 1 } })
  const secondRecord = await h.client.inspectAgentPromptSubmission(secondKey), before = h.writes.mock.calls.length
  expect(await h.rejoin(first)).toEqual(second); expect(h.writes).toHaveBeenCalledTimes(before)
  if (secondKey.kind !== 'message' || !secondKey.attemptId) throw new Error('Missing retry identity')
  const prompt = { kind: 'prompt' as const, agentSessionId: secondKey.agentSessionId, expectedRun: secondKey.expectedRun }
  for (const key of [
    { ...secondKey, messageId: 'foreign-message' },
    { ...prompt, submissionId: secondKey.messageId, attemptId: secondKey.attemptId },
    { ...prompt, submissionId: secondKey.attemptId }
  ]) {
    await expect(h.client.inspectAgentInput({ key })).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
    await expect(h.rpc.call('agent.input.inspect', { key })).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  }
  h.setMode('accept'); await h.rejoin(second); await h.settled()
  const complete = await h.read()
  expect(complete).toMatchObject({ status: 'terminal-confirmed', ref: { key: h.key, waitGeneration: first.ref.waitGeneration + 2 }, control: { retry: { previousKey: secondKey } } })
  expect(complete.control.deliveryKey).not.toEqual(secondKey)
  expect(projectInputReceipt(first, complete)).toEqual(complete)
  expect(projectInputReceipt(second, complete)).toEqual(complete)
  expect(await h.client.inspectAgentPromptSubmission(h.key)).toEqual(original)
  expect(await h.client.inspectAgentPromptSubmission(secondKey)).toEqual(secondRecord)
  expect(await h.rpc.call('agent.input.inspect', { key: secondKey })).toEqual({ record: secondRecord, sourceNow: expect.any(Number) })
  expect((await h.rejoin(first)).ref).toEqual(complete.ref)
  expect(h.writes).toHaveBeenCalledTimes(before + 1)
})

it.each(['queue', 'native'] as const)('reads an external conversation message after its original Session resumes on another Run (%s)', async plan => {
  const h = await fixture(plan)
  const provider = h.client.providers.get('codex')
  provider.prepareNativeInput = vi.fn(provider.prepareNativeInput!).mockRejectedValueOnce(
    new AgentMuxError('Original actor temporarily unavailable', 'AGENT_NATIVE_INPUT_UNAVAILABLE'))
  const waiting = await h.submit()
  expect(waiting.status).toBe('waiting')
  await h.reopen()
  await h.resumeFacts()
  h.setMode('accept')
  await h.rejoin(waiting)
  await h.settled()
  const receipt = await h.read()
  expect(receipt).toMatchObject({ key: h.key, status: 'admitted',
    control: { deliveryKey: { ...h.key, expectedRun: { runId: 'resumed-original-run' } } } })
  await h.wireMailboxes(receipt)
  expect(h.nativeWrites).toHaveBeenCalledTimes(1)
  expect(h.writes).not.toHaveBeenCalled()
})

async function restoreRuntime(h: Awaited<ReturnType<typeof fixture>>) {
  h.inner.connected = true
  h.inner.kernel.isConnected = () => true
  const publisher = Reflect.get(h.client, 'publisher') as AgentMuxClientEventPublisher
  publisher.publish({ type: 'connection-state', state: 'restored', observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
    evidence: { source: 'run-process', observedAt: 1 } })
  await Reflect.get(h.client, 'inputWaitingRestore')
  await h.settled()
}

async function disconnectedNativeQueue() {
  const h = await fixture('queue')
  h.disconnect()
  h.inner.kernel.isConnected = () => false
  const key = (submissionId: string) => ({ kind: 'prompt' as const, agentSessionId: 'recipient', expectedRun: h.old.run, submissionId })
  const submit = (input: ReturnType<typeof key>, authorHuman = false) => h.client.submitAgentPrompt({
    agentSessionId: 'recipient', expectedRun: h.old.run, operationId: input.submissionId, prompt: input.submissionId,
    authorHuman, admissionIntent: { kind: 'session-conversation' }, execution: 'immediate' })
  h.nativeWrites.mockImplementation(async () => ({ outcome: 'admitted', queuedSubmissionId: 'ack-' + h.nativeWrites.mock.calls.length }))
  const written = () => h.nativeWrites.mock.calls.map(([, plan]) => nativeInputCorrelationKey(plan.clientCorrelation!))
  return { h, key, submit, written }
}

it.each([
  { name: 'lets a waiting ordinary peer advance before the same active prompt rejoins', withPerson: false },
  { name: 'lets a waiting human input and the ordinary peer behind it advance before a background rejoin', withPerson: true }
])('$name', async ({ withPerson }) => {
  const { h, key, submit, written } = await disconnectedNativeQueue()
  const person = key('person'), first = key('first'), peer = key('peer')
  const waiting: AgentInputSubmissionReceipt[] = []
  for (const input of withPerson ? [first, person, peer] : [first, peer]) {
    await submit(input, input === person)
    await h.settled()
    const receipt = (await h.client.inspectAgentInput({ key: input }))!
    expect(receipt).toMatchObject({ key: input, status: 'waiting', observation: 'owned' })
    waiting.push(receipt)
  }
  const original = waiting[0]!
  let wake: AgentInputSubmissionReceipt | undefined
  const provider = h.client.providers.get('codex')
  const prepare = vi.fn(provider.prepareNativeInput!).mockImplementationOnce(async () => {
    // A wake accepted during the failed probe still belongs to the original wait.
    wake = await h.rpc.call('agent.input.rejoin', { ref: original.ref, scope: 'wake-only' })
    throw new AgentMuxError('Temporarily missing native listener', 'AGENT_NATIVE_INPUT_UNAVAILABLE')
  })
  provider.prepareNativeInput = prepare
  await restoreRuntime(h)

  expect(wake).toMatchObject({ status: 'waiting', ref: original.ref })
  expect(prepare).toHaveBeenCalledTimes(waiting.length + 1)
  expect(written()).toEqual(withPerson ? [person, peer, first] : [peer, first])
  expect(h.writes).not.toHaveBeenCalled()
  for (const [i, { key, ref }] of [...waiting.slice(1), original].entries()) {
    expect(await h.client.inspectAgentInput({ key })).toMatchObject({ status: 'admitted', ref,
      admission: { admission: { transport: 'native', native: { queuedSubmissionId: 'ack-' + (i + 1) } } } })
  }
})

it('keeps the interrupted storage turn and its waiting peer ahead of a later arrival across a rejoin', async () => {
  const { h, key, submit, written } = await disconnectedNativeQueue()
  const first = key('first'), interrupted = key('interrupted'), peer = key('peer'), later = key('later')
  for (const input of [first, interrupted, peer]) { await submit(input); await h.settled() }
  const original = (await h.client.inspectAgentInput({ key: first }))!
  const waiting = (await h.client.inspectAgentInput({ key: interrupted }))!
  const provider = h.client.providers.get('codex')
  provider.prepareNativeInput = vi.fn(provider.prepareNativeInput!).mockImplementationOnce(async () => {
    await h.rpc.call('agent.input.rejoin', { ref: original.ref, scope: 'wake-only' })
    await submit(later)
    throw new AgentMuxError('Temporarily missing native listener', 'AGENT_NATIVE_INPUT_UNAVAILABLE')
  })
  const queue = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const authorize = vi.spyOn(queue, 'authorizeInputDispatch').mockRejectedValueOnce(
    new AgentMuxError('Original journal temporarily unavailable', 'MESSAGE_QUEUE_UNAVAILABLE'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await restoreRuntime(h)
    expect(authorize.mock.calls[0]?.[0]).toEqual(waiting.ref)
    // Only the earlier rejoin may proceed while the original storage turn is parked.
    expect(written()).toEqual([first])
    await vi.advanceTimersByTimeAsync(150)
    await h.settled()
    expect(written()).toEqual([first, interrupted, peer, later])
    expect(await h.client.inspectAgentInput({ key: interrupted })).toMatchObject({ status: 'admitted', ref: waiting.ref,
      admission: { admission: { native: { queuedSubmissionId: 'ack-2' } } } })
    expect(h.writes).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it.each([false, true])('continues the original committed gate after a lost ACK with an active wake=%s', async clicked => {
  const { h, key, submit, written } = await disconnectedNativeQueue()
  const first = key('first'), peer = key('peer')
  for (const input of [first, peer]) { await submit(input); await h.settled() }
  const original = (await h.client.inspectAgentInput({ key: first }))!
  let wake: AgentInputSubmissionReceipt | undefined
  const provider = h.client.providers.get('codex')
  const prepare = provider.prepareNativeInput!
  if (clicked) provider.prepareNativeInput = vi.fn(prepare).mockImplementationOnce(async (...args) => {
    wake = await h.rpc.call('agent.input.rejoin', { ref: original.ref, scope: 'wake-only' })
    return prepare(...args)
  })
  const queue = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const authorize = queue.authorizeInputDispatch.bind(queue)
  let gate: Awaited<ReturnType<typeof authorize>> | undefined
  vi.spyOn(queue, 'authorizeInputDispatch').mockImplementationOnce(async (...args) => {
    gate = await authorize(...args)
    throw new AgentMuxError('Lost journal reply after committing the gate', 'MESSAGE_QUEUE_UNAVAILABLE')
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await restoreRuntime(h)
    expect(gate).toMatchObject({ ref: original.ref, gateId: expect.any(String) })
    if (clicked) expect(wake).toMatchObject({ status: 'waiting', ref: original.ref })
    expect(written()).toEqual(clicked ? [first, peer] : [])
    await vi.advanceTimersByTimeAsync(150)
    await h.settled()
    expect(written()).toEqual([first, peer])
    expect(await h.client.inspectAgentInput({ key: first })).toMatchObject({ status: 'admitted', ref: original.ref,
      control: { gateId: gate!.gateId }, admission: { admission: { inputDispatch: gate, native: { queuedSubmissionId: 'ack-1' } } } })
    expect(h.writes).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it.each([true, false])('scopes a stop to its original observation after a same-gate rejoin, duplicate=%s', async duplicate => {
  const { h, key, submit, written } = await disconnectedNativeQueue()
  const input = key('original')
  await submit(input)
  await h.settled()
  const { ref } = (await h.client.inspectAgentInput({ key: input }))!
  const queue = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const authorize = queue.authorizeInputDispatch.bind(queue)
  const gate = vi.spyOn(queue, 'authorizeInputDispatch').mockImplementationOnce(async (...args) => {
    await authorize(...args)
    throw new AgentMuxError('Lost ACK after durable gate', 'MESSAGE_QUEUE_UNAVAILABLE')
  })
  const stop = { ref, cancelOperationId: 'original-stop' }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let first
  try {
    await restoreRuntime(h)
    first = await h.client.stopAgentInputWaiting(stop)
    expect(first.outcome).toBe('observation-stopped')
    await h.settled()
  } finally { vi.useRealTimers() }
  const saved = (await h.client.inspectAgentInput({ key: input }))!
  expect(saved.control.gateId).toBeTruthy()
  expect(written()).toEqual([])

  let entered!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  gate.mockImplementationOnce(async (...args) => {
    entered()
    await held
    return authorize(...args)
  })
  try {
    await h.client.rejoinAgentInputWaiting({ ref })
    await started
    const reply = await h.client.stopAgentInputWaiting(duplicate ? stop : { ref, cancelOperationId: 'fresh-stop' })
    if (duplicate) expect(reply).toEqual(first)
    else expect(reply).toMatchObject({ outcome: 'observation-stopped', cancelOperationId: 'fresh-stop' })
  } finally { release() }
  await h.settled()
  expect(written()).toEqual(duplicate ? [input] : [])
  expect(await h.client.inspectAgentInput({ key: input })).toMatchObject({ ref,
    control: { gateId: saved.control.gateId }, ...(duplicate ? { status: 'admitted' } : {}) })
  expect(h.writes).not.toHaveBeenCalled()
})

// A failure after the durable gate but before claiming the Session. A generic
// interruption needs an explicit rejoin. A transport outage can heal by itself.
async function unclaimedNativeHandoff(errorCode = 'AGENT_PROMPT_INPUT_UNCONFIRMED') {
  const h = await fixture('queue')
  h.setMode('accept')
  const queue = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const authorize = queue.authorizeInputDispatch.bind(queue)
  vi.spyOn(queue, 'authorizeInputDispatch').mockImplementationOnce(async (...args) => {
    await authorize(...args)
    throw new AgentMuxError('Interrupted between gate commit and Session claim', errorCode)
  })
  const key = { kind: 'prompt' as const, agentSessionId: 'recipient', expectedRun: h.old.run, submissionId: 'original-gated' }
  await h.client.submitAgentPrompt({ agentSessionId: 'recipient', expectedRun: h.old.run, operationId: key.submissionId,
    prompt: key.submissionId, authorHuman: true, admissionIntent: { kind: 'session-conversation' }, execution: 'immediate' })
  await h.settled()
  const read = async () => (await h.client.inspectAgentInput({ key }))!
  const original = await read()
  expect(original).toMatchObject({ control: { state: 'dispatch-authorized', gateId: expect.any(String) }, admission: null })
  expect(h.nativeWrites).not.toHaveBeenCalled()
  return { h, queue, key, read, original }
}

function nativeGap(phase: 'listener' | 'queue-source' | 'untyped') {
  const message = 'Temporary native observation gap', code = 'AGENT_NATIVE_INPUT_UNAVAILABLE'
  return phase === 'untyped' ? new AgentMuxError(message, code) : nativeInputObservationUnavailable(message, code, phase)
}

it.each(['healthy', 'stale'] as const)('resumes an interrupted original native gate without a second grant or wake (%s)', async mode => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const { h, key, read, original } = await unclaimedNativeHandoff('CTXMUX_UNAVAILABLE')
    if (mode === 'stale') {
      vi.mocked(h.inner.kernel.status as (id: string) => Promise<unknown>)
        .mockRejectedValueOnce(new AgentMuxError('Snapshot is stale on reconnect', 'STALE_AGENT_SESSION'))
      await vi.advanceTimersByTimeAsync(500)
      await h.settled()
      expect(await read()).toMatchObject({ ref: original.ref, control: original.control, admission: null })
      expect(h.nativeWrites).not.toHaveBeenCalled()
    }
    await vi.advanceTimersByTimeAsync(500)
    await h.settled()
    expect(await read()).toMatchObject({ status: 'admitted', ref: original.ref, control: original.control,
      admission: { admission: { inputDispatch: { ref: original.ref, gateId: original.control.gateId } } } })
    expect(h.nativeWrites.mock.calls.map(([, plan]) => nativeInputCorrelationKey(plan.clientCorrelation!))).toEqual([key])
    expect(h.writes).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it.each(['listener', 'queue-source', 'stop', 'untyped'] as const)(
  'rechecks a manually rejoined native handoff through a silent %s gap', async mode => {
    const { h, key, read, original } = await unclaimedNativeHandoff()
    await h.reopen()
    const provider = h.client.providers.get('codex'), prepare = provider.prepareNativeInput!
    const observed = vi.fn(prepare).mockRejectedValue(nativeGap(mode === 'stop' ? 'listener' : mode))
    provider.prepareNativeInput = observed
    const stopped = mode === 'stop', retry = mode !== 'untyped' && !stopped
    const tick = async (delay: number) => { await vi.advanceTimersByTimeAsync(delay); await h.settled() }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await h.client.rejoinAgentInputWaiting({ ref: original.ref, scope: 'wake-only' })
      await h.settled()
      expect(observed).toHaveBeenCalledTimes(1)
      expect(originalInputCanRejoin(await read())).toBe(mode === 'untyped')
      if (stopped) expect(await h.client.stopAgentInputWaiting({ ref: original.ref, cancelOperationId: 'stop-gap' }))
        .toMatchObject({ outcome: 'observation-stopped' })
      for (const delay of [500, 1_000, 2_000, 4_000, 8_000, 60_000]) await tick(delay)
      expect(observed).toHaveBeenCalledTimes(retry ? 6 : 1)
      expect(h.nativeWrites).not.toHaveBeenCalled()
      observed.mockImplementation(prepare)
      await tick(30_000)
      expect(observed).toHaveBeenCalledTimes(retry ? 7 : 1)
      expect(await read()).toMatchObject({ ref: original.ref, control: original.control,
        ...(retry ? { status: 'admitted', admission: { admission: { inputDispatch: { gateId: original.control.gateId } } } }
          : { admission: null, continuation: 'continue-handoff' }) })
      await tick(180_000)
      expect(observed).toHaveBeenCalledTimes(retry ? 7 : 1)
      expect(h.nativeWrites.mock.calls.map(([, plan]) => nativeInputCorrelationKey(plan.clientCorrelation!))).toEqual(retry ? [key] : [])
      expect(h.writes).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

it('retires a manually rejoined native handoff when another Core claims it during the gap', async () => {
  const { h, key, read, original } = await unclaimedNativeHandoff()
  const provider = h.client.providers.get('codex')
  const other = new AgentMuxClient({ store: h.store, providers: [{ ...provider }] })
  cleanup.push(() => other.dispose())
  await h.install(other)
  const gap = vi.fn(provider.prepareNativeInput!).mockRejectedValueOnce(nativeGap('listener'))
  provider.prepareNativeInput = gap
  const wake = { ref: original.ref, scope: 'wake-only' as const }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await h.client.rejoinAgentInputWaiting(wake)
    await h.settled()
    expect(originalInputCanRejoin(await read())).toBe(false)
    expect(h.nativeWrites).not.toHaveBeenCalled()
    await other.rejoinAgentInputWaiting(wake)
    await h.settled(other)
    expect(await read()).toMatchObject({ ref: original.ref, control: original.control, status: 'admitted' })
    for (const delay of [500, 180_000]) { await vi.advanceTimersByTimeAsync(delay); await h.settled() }
    expect(gap).toHaveBeenCalledTimes(1)
    expect(h.nativeWrites.mock.calls.map(([, plan]) => nativeInputCorrelationKey(plan.clientCorrelation!))).toEqual([key])
    expect(h.writes).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

async function submitThroughNativeClaim(h: Awaited<ReturnType<typeof fixture>>) {
  const key = { kind: 'prompt' as const, agentSessionId: 'recipient', expectedRun: h.old.run, submissionId: 'native-check' }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await h.client.submitAgentPrompt({ agentSessionId: 'recipient', expectedRun: h.old.run, operationId: key.submissionId,
      prompt: 'Original native input', authorHuman: true, admissionIntent: { kind: 'session-conversation' }, execution: 'immediate' })
    await h.settled()
    for (const delay of [500, 90_000]) { await vi.advanceTimersByTimeAsync(delay); await h.settled() }
    const result = (await h.client.inspectAgentInput({ key }))!
    const first = await h.client.inspectAgentPromptSubmission(key)
    const sends = h.nativeWrites.mock.calls.map(([, plan]) => nativeInputCorrelationKey(plan.clientCorrelation!))
    expect(h.writes).not.toHaveBeenCalled()
    return { key, first, result, sends }
  } finally { vi.useRealTimers() }
}

it.each(['listener', 'queue-source', 'persistent', 'untyped', 'runtime'] as const)(
  'limits native automatic successors to one after a confirmed pre-send gap (%s)', async mode => {
    const h = await fixture('queue')
    h.setMode('accept')
    const provider = h.client.providers.get('codex'), prepare = provider.prepareNativeInput!
    const gap = nativeGap(mode === 'persistent' || mode === 'runtime' ? 'listener' : mode)
    const persistent = mode === 'persistent'
    const attempts = vi.fn(prepare).mockImplementation(async (...args) => {
      const prepared = await prepare(...args)
      return { ...prepared, assertCurrent: async () => {
        // Fail only after a durable claim, never the initial plan verification.
        const claim = (await h.store.readMetadata('recipient'))?.promptCompletionAdmission
        if (claim?.transport === 'native' && claim.native.outcome === 'claimed') {
          if (!persistent) attempts.mockImplementation(prepare)
          if (mode === 'runtime') {
            vi.mocked(h.inner.kernel.status as (id: string) => Promise<unknown>)
              .mockRejectedValueOnce(new AgentMuxError('Runtime disconnected before send', 'CTXMUX_UNAVAILABLE'))
            return prepared.assertCurrent()
          }
          throw gap
        }
        return prepared.assertCurrent()
      } }
    })
    provider.prepareNativeInput = attempts
    const { key, first, result, sends } = await submitThroughNativeClaim(h)
    expect(first?.admission).toMatchObject({ transport: 'native', native: { outcome: 'not-applied' } })
    if (mode === 'untyped') {
      expect(result).toMatchObject({ key, ref: { waitGeneration: 1 }, status: 'not-applied' })
      expect(attempts).toHaveBeenCalledTimes(1)
      expect(sends).toEqual([])
      return
    }
    expect(result).toMatchObject({ key, ref: { waitGeneration: 2 }, status: persistent ? 'not-applied' : 'admitted',
      control: { retry: { previousKey: key, previousGateId: first!.admission!.inputDispatch!.gateId, previousWaitGeneration: 1 } } })
    expect(attempts).toHaveBeenCalledTimes(2)
    expect(sends).toEqual(persistent ? [] : [result.control.deliveryKey])
  })

it.each(['lost-ack', 'actor-refusal'] as const)(
  'disallows native automatic successors after entering send (%s)', async mode => {
    const h = await fixture('queue')
    const lost = mode === 'lost-ack'
    h.setMode(lost ? 'accept' : 'refuse')
    if (lost) h.nativeWrites.mockRejectedValueOnce(nativeGap('listener'))
    const attempts = vi.spyOn(h.client.providers.get('codex'), 'prepareNativeInput')
    const { key, first, result, sends } = await submitThroughNativeClaim(h)
    const outcome = lost ? 'unknown' : 'not-applied'
    expect(first?.admission).toMatchObject({ transport: 'native', native: { outcome } })
    expect(result).toMatchObject({ key, ref: { waitGeneration: 1 }, status: outcome })
    expect(attempts).toHaveBeenCalledTimes(1)
    expect(sends).toEqual([key])
  })

it.each(['during', 'after', 'stopped', 'held'] as const)('coalesces rejoin on the original unclaimed native handoff (%s)', async when => {
  const { h, queue, key, read, original } = await unclaimedNativeHandoff()
  expect(original.continuation).toBe('continue-handoff')
  if (when === 'held') await queue['holdRestoredInputs']('restore-handoff', 'a'.repeat(64), 'b'.repeat(64))
  await h.reopen()

  const reopened = await read()
  if (when === 'held') {
    expect(reopened.controlPosition).toEqual(original.controlPosition)
    expect(reopened.observationPosition).toBeUndefined()
    expect(originalInputCanRejoin(reopened)).toBe(false)
    expect(originalInputCanRejoin(projectInputReceipt(original, reopened))).toBe(false)
    return
  }
  const rejoin = () => h.rpc.call('agent.input.rejoin', { ref: original.ref, scope: 'wake-only' })
  const provider = h.client.providers.get('codex')
  let active: AgentInputSubmissionReceipt | undefined, released: AgentInputSubmissionReceipt | undefined
  let wake: AgentInputSubmissionReceipt | undefined, stop: string | undefined
  const prepare = vi.fn(provider.prepareNativeInput!).mockImplementationOnce(async () => {
    if (when === 'after') active = (await h.rpc.call('agent.input.inspect', { key })).input!
    else wake = await rejoin()
    if (when === 'stopped') stop = (await h.client.stopAgentInputWaiting({ ref: original.ref, cancelOperationId: 'stop-handoff' })).outcome
    throw new AgentMuxError('Temporary listener gap', 'AGENT_NATIVE_INPUT_UNAVAILABLE')
  })
  provider.prepareNativeInput = prepare
  await rejoin()
  await h.settled()
  if (when === 'after') {
    released = (await h.rpc.call('agent.input.inspect', { key })).input!
    expect(active?.controlPosition).toEqual(released.controlPosition)
    expect(originalInputCanRejoin(active!)).toBe(false)
    expect(originalInputCanRejoin(released)).toBe(true)
    // The old RPC reply can arrive after the unchanged gate was released.
    expect(originalInputCanRejoin(projectInputReceipt(released, active!))).toBe(true)
    expect(originalInputCanRejoin(projectInputReceipt(active!, released))).toBe(true)
    expect(originalInputCanRejoin(projectInputReceipt(reopened, active!))).toBe(false)
    // An observer from another process cannot retire an earlier continuation.
    expect(originalInputCanRejoin(projectInputReceipt(original, active!))).toBe(true)
    wake = await rejoin()
    await h.settled()
  }
  expect(wake?.ref).toEqual(original.ref)
  const result = await read()
  expect(result.ref).toEqual(original.ref)
  expect(result.control).toEqual(original.control)
  if (when === 'stopped') {
    expect(stop).toBe('observation-stopped')
    expect(result.admission).toBeNull()
  } else {
    expect(result.status).toBe('admitted')
    if (released) expect(originalInputCanRejoin(projectInputReceipt(released, result))).toBe(false)
    // A later wake after the real claim can only return the original receipt.
    expect(await rejoin()).toMatchObject({ status: 'admitted', ref: original.ref })
    await h.settled()
  }
  expect(prepare).toHaveBeenCalledTimes(when === 'stopped' ? 1 : 2)
  expect(h.nativeWrites.mock.calls.map(([, plan]) => nativeInputCorrelationKey(plan.clientCorrelation!))).toEqual(when === 'stopped' ? [] : [key])
  expect(h.writes).not.toHaveBeenCalled()
})

it.each(['manual', 'wake-only', 'after-stop', 'concurrent'] as const)('resumes only a wait already stopped when the author rejoined (%s)', async when => {
  const h = await fixture('queue')
  h.setMode('accept')
  h.disconnect()
  h.inner.kernel.isConnected = () => false
  const key = { kind: 'prompt' as const, agentSessionId: 'recipient', expectedRun: h.old.run, submissionId: 'stop-race' }
  await h.client.submitAgentPrompt({ agentSessionId: 'recipient', expectedRun: h.old.run, operationId: key.submissionId,
    prompt: key.submissionId, authorHuman: true, admissionIntent: { kind: 'session-conversation' }, execution: 'immediate' })
  await h.settled()
  const read = async () => (await h.client.inspectAgentInput({ key }))!
  const original = await read()
  expect(original.status).toBe('waiting')
  const stop = () => h.client.stopAgentInputWaiting({ ref: original.ref, cancelOperationId: 'chosen-stop' })
  const alreadyStopped = when === 'after-stop' || when === 'concurrent'
  let stopped = alreadyStopped ? await stop() : undefined
  let winner: AgentInputSubmissionReceipt | undefined
  if (when !== 'after-stop') {
    // The first rejoin has read the journal. Commit a competing action during its claim read.
    const inspect = h.client.inspectAgentPromptSubmission.bind(h.client)
    vi.spyOn(h.client, 'inspectAgentPromptSubmission').mockImplementationOnce(async (...args) => {
      const claim = await inspect(...args)
      if (when === 'concurrent') winner = await h.rpc.call('agent.input.rejoin', { ref: original.ref })
      else stopped = await stop()
      return claim
    })
  }
  const reply = await h.client.rejoinAgentInputWaiting({ ref: original.ref, ...(when === 'wake-only' ? { scope: 'wake-only' as const } : {}) })
  await h.settled()
  expect(stopped?.outcome).toBe('stopped-before-dispatch')
  if (when === 'concurrent') expect(winner?.ref).toEqual(reply.ref)
  expect(reply.status).toBe(alreadyStopped ? 'waiting' : 'stopped')
  const expected = { key, waitGeneration: original.ref.waitGeneration + (alreadyStopped ? 1 : 0) }
  expect(reply.ref).toEqual(expected)
  await restoreRuntime(h)
  expect(await read()).toMatchObject({ ref: expected, status: alreadyStopped ? 'admitted' : 'stopped' })
  expect(h.nativeWrites.mock.calls.map(([, plan]) => nativeInputCorrelationKey(plan.clientCorrelation!))).toEqual(alreadyStopped ? [key] : [])
  expect(h.writes).not.toHaveBeenCalled()
})

it('rechecks an uncommitted input immediately on wake without spending the first automatic retry', async () => {
  const { h, key, submit, written } = await disconnectedNativeQueue()
  const first = key('first'), peer = key('peer')
  for (const input of [first, peer]) { await submit(input); await h.settled() }
  const original = (await h.client.inspectAgentInput({ key: first }))!
  const provider = h.client.providers.get('codex')
  const prepare = provider.prepareNativeInput!
  provider.prepareNativeInput = vi.fn(prepare).mockImplementationOnce(async (...args) => {
    await h.rpc.call('agent.input.rejoin', { ref: original.ref, scope: 'wake-only' })
    return prepare(...args)
  })
  const queue = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const unavailable = new AgentMuxError('Journal unavailable before commit', 'MESSAGE_QUEUE_UNAVAILABLE')
  const authorize = vi.spyOn(queue, 'authorizeInputDispatch').mockRejectedValueOnce(unavailable).mockRejectedValueOnce(unavailable)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await restoreRuntime(h)
    expect(authorize.mock.calls.map(([ref]) => ref)).toEqual([original.ref, original.ref])
    expect(await h.client.inspectAgentInput({ key: first })).toMatchObject({ ref: original.ref, control: { state: 'enabled' } })
    await vi.advanceTimersByTimeAsync(149)
    await h.settled()
    expect(written()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await h.settled()
    expect(written()).toEqual([first, peer])
    expect(await h.client.inspectAgentInput({ key: first })).toMatchObject({ status: 'admitted', ref: original.ref })
    await vi.advanceTimersByTimeAsync(600)
    await h.settled()
    expect(written()).toEqual([first, peer])
    expect(h.writes).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it('restores background input with bounded priority while preserving user order and original native receipts', async () => {
  const h = await fixture('queue')
  h.disconnect()
  h.inner.kernel.isConnected = () => false
  const priority = Array.from({ length: 9 }, (_, i) => 'priority-' + i)
  const key = (submissionId: string) => ({ kind: 'prompt' as const, agentSessionId: 'recipient', expectedRun: h.old.run, submissionId })
  const intake = ['oldest', ...priority, 'second', 'person', 'after', 'priority-after']
  for (const operationId of intake) {
    await h.client.submitAgentPrompt({ agentSessionId: 'recipient', expectedRun: h.old.run, operationId, prompt: operationId,
      authorHuman: operationId === 'person', admissionIntent: { kind: 'session-conversation' }, execution: 'immediate' },
      operationId.startsWith('priority-') ? { backgroundPriority: true } : {})
    await h.settled()
  }
  expect(h.nativeWrites).not.toHaveBeenCalled()
  const provider = h.client.providers.get('codex')
  const prepare = vi.fn(provider.prepareNativeInput!)
  provider.prepareNativeInput = prepare
  h.nativeWrites.mockImplementation(async () => ({ outcome: 'admitted', queuedSubmissionId: 'ack-' + h.nativeWrites.mock.calls.length }))
  await restoreRuntime(h)

  // Only eight priorities can precede the oldest peer. Neither class may cross the person.
  const expected = [...priority.slice(0, 8), 'oldest', priority[8]!, 'second', 'person', 'priority-after', 'after']
  expect(h.nativeWrites.mock.calls.map(([, plan]) => nativeInputCorrelationKey(plan.clientCorrelation!))).toEqual(expected.map(key))
  expect(prepare.mock.calls.map(([, source]) => !!source.idleOnly)).toEqual(expected.map(id => id.startsWith('priority-')))
  expect(h.writes).not.toHaveBeenCalled()
  for (const [i, id] of expected.entries()) {
    expect(await h.client.inspectAgentInput({ key: key(id) })).toMatchObject({ key: key(id), status: 'admitted',
      admission: { admission: { transport: 'native', native: { queuedSubmissionId: 'ack-' + (i + 1) } } } })
  }
})

it('bounds recipient visits across repeated same-target events and native admissions without parked listeners', async () => {
  const h = await fixture('queue')
  h.disconnect()
  h.inner.kernel.isConnected = () => false
  const keys = Array.from({ length: 10 }, (_, i) => ({ kind: 'prompt' as const, agentSessionId: 'recipient',
    expectedRun: h.old.run, submissionId: 'burst-' + i }))
  const submit = async (key: (typeof keys)[number]) => {
    await h.client.submitAgentPrompt({ agentSessionId: key.agentSessionId, operationId: key.submissionId, expectedRun: key.expectedRun,
      prompt: key.submissionId, authorHuman: true, admissionIntent: { kind: 'session-conversation' }, execution: 'immediate' })
    await h.settled()
  }
  await submit(keys[0]!)
  expect(await h.client.inspectAgentInput({ key: keys[0]! })).toMatchObject({ status: 'waiting', observation: 'owned' })
  const ids = (Reflect.get(h.client, 'inputWaitingByRecipient') as Map<string, Set<string>>).get('recipient')!
  const publisher = Reflect.get(h.client, 'publisher') as AgentMuxClientEventPublisher
  const session = h.client.agentSession('recipient')
  const notify = () => publisher.publish({ type: 'agent-session', session })
  // Prime the target before adding more observers for that same recipient.
  notify()
  await h.settled()
  const iterate = ids[Symbol.iterator].bind(ids)
  const index = Reflect.get(h.client, 'inputWaitingContexts') as Map<string, unknown>
  const scans = [vi.spyOn(index, 'values'), vi.spyOn(index, 'entries'), vi.spyOn(index, Symbol.iterator)]
  let visits = 0
  Object.defineProperty(ids, Symbol.iterator, { configurable: true, *value() {
    for (const id of iterate()) { visits++; yield id }
  } })
  try {
    for (const key of keys.slice(1)) await submit(key)
    // Each submission started a distinct drain. Previously it re-read all older sleepers.
    expect(visits).toBe(0)
    for (const scan of scans) expect(scan).not.toHaveBeenCalled()
    expect([...ids]).toHaveLength(keys.length)
    expect(visits).toBe(keys.length)
    visits = 0
    const queue = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
    const waits = vi.spyOn(queue, 'recordInputWaiting')
    for (let i = 0; i < keys.length; i++) notify()
    await h.settled()
    // Newly registered waits must still observe this target once.
    expect(waits.mock.calls.map(([ref]) => ref.key)).toEqual(keys.slice(1))
    expect(h.nativeWrites).not.toHaveBeenCalled()
    expect.soft(visits).toBeLessThanOrEqual(keys.length)
    visits = 0
    h.nativeWrites.mockImplementation(async () => {
      notify()
      return { outcome: 'admitted', queuedSubmissionId: 'queued-' + h.nativeWrites.mock.calls.length }
    })
    await restoreRuntime(h)
    expect(h.nativeWrites).toHaveBeenCalledTimes(keys.length)
    expect(h.writes).not.toHaveBeenCalled()
    expect(ids.size).toBe(0)
    // Allow whole-queue passes for reconnect, initial ordering and final reconciliation.
    // Scanning just the remaining siblings on every native ACK costs 45 visits alone.
    expect.soft(visits).toBeLessThanOrEqual(4 * keys.length)
    for (const [i, key] of keys.entries()) {
      expect(await h.client.inspectAgentInput({ key })).toMatchObject({ key, status: 'admitted',
        admission: { admission: { transport: 'native', native: { queuedSubmissionId: 'queued-' + (i + 1) } } } })
    }
  } finally {
    for (const scan of scans) scan.mockRestore()
    Reflect.deleteProperty(ids, Symbol.iterator)
  }
})

it('visits each parked native listener once per gap as a burst recovers', async () => {
  const h = await fixture('queue')
  h.setMode('accept')
  const provider = h.client.providers.get('codex'), prepare = provider.prepareNativeInput!
  const unavailable = new AgentMuxError('Missing listener', 'AGENT_NATIVE_INPUT_UNAVAILABLE',
    JSON.stringify({ nativeInputObservation: 'listener' }))
  const gap = vi.fn(prepare).mockRejectedValue(unavailable)
  provider.prepareNativeInput = gap
  h.nativeWrites.mockImplementation(async () => ({ outcome: 'admitted', queuedSubmissionId: 'queued-' + h.nativeWrites.mock.calls.length }))
  const keys = Array.from({ length: 8 }, (_, i) => ({ kind: 'prompt' as const, agentSessionId: 'recipient',
    expectedRun: h.old.run, submissionId: 'listener-' + i }))
  const submit = async (operationId: string) => {
    await h.client.submitAgentPrompt({ agentSessionId: 'recipient', operationId, expectedRun: h.old.run,
      prompt: operationId, authorHuman: true, admissionIntent: { kind: 'session-conversation' }, execution: 'immediate' })
    await h.settled()
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    for (const key of keys) await submit(key.submissionId)
    expect(h.nativeWrites).not.toHaveBeenCalled()
    const ids = Reflect.get(h.client, 'inputWaitingByRecipient').get('recipient')
    const candidates = ids.nativeCandidates.bind(ids)
    let visits = 0
    vi.spyOn(ids, 'nativeCandidates').mockImplementation(function* (run) {
      for (const wait of candidates(run)) { visits++; yield wait }
    })
    // The first recheck still has no listener. The next admission must wake it
    // again, without visiting its already requested siblings on every ACK.
    gap.mockImplementationOnce(prepare).mockRejectedValueOnce(unavailable).mockImplementation(prepare)
    await submit('trigger')
    expect(h.nativeWrites).toHaveBeenCalledTimes(keys.length + 1)
    await vi.advanceTimersByTimeAsync(60_000)
    await h.settled()
    expect(gap).toHaveBeenCalledTimes(2 * keys.length + 2)
    expect(h.nativeWrites).toHaveBeenCalledTimes(keys.length + 1)
    expect(h.writes).not.toHaveBeenCalled()
    expect(ids.size).toBe(0)
    for (const key of keys) expect(await h.client.inspectAgentInput({ key })).toMatchObject({ key, status: 'admitted' })
    expect(visits).toBe(keys.length + 1)
  } finally { vi.useRealTimers() }
})

it.each(['parked', 'stopped'] as const)('bounds native checks and lets a real admission wake only an eligible %s wait', async mode => {
  const h = await fixture('queue')
  h.setMode('accept')
  const provider = h.client.providers.get('codex')
  const prepare = provider.prepareNativeInput!
  const gap = vi.fn(prepare).mockRejectedValue(new AgentMuxError(
    'Missing listener', 'AGENT_NATIVE_INPUT_UNAVAILABLE', JSON.stringify({ nativeInputObservation: 'listener' })))
  provider.prepareNativeInput = gap
  const submit = async (operationId: string) => {
    await h.client.submitAgentPrompt({ agentSessionId: 'recipient', operationId, expectedRun: h.old.run,
      prompt: operationId, authorHuman: true, admissionIntent: { kind: 'session-conversation' }, execution: 'immediate' })
    await h.settled()
  }
  const key = { kind: 'prompt' as const, agentSessionId: 'recipient', expectedRun: h.old.run, submissionId: 'first-question' }
  const read = async () => (await h.client.inspectAgentInput({ key }))!
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await submit(key.submissionId)
    const original = await read()
    expect(original.observation).toBe('owned')
    if (mode === 'stopped') await h.client.stopAgentInputWaiting({ ref: original.ref, cancelOperationId: 'stop-first' })
    for (const delay of [500, 1_000, 2_000, 4_000, 8_000, 60_000]) {
      await vi.advanceTimersByTimeAsync(delay)
      await h.settled()
    }
    expect(gap).toHaveBeenCalledTimes(mode === 'stopped' ? 1 : 6)
    expect(h.nativeWrites).not.toHaveBeenCalled()
    if (mode === 'parked') {
      // A successful PTY write on this same Run says nothing about its native listener.
      vi.spyOn(provider, 'planPromptInput').mockImplementation(text => ({ kind: 'single-phase', data: text + '\r' }))
      expect((await manualInput(h)).status).toBe('terminal-confirmed')
      expect(gap).toHaveBeenCalledTimes(6)
      expect((await read()).status).toBe('waiting')
    }
    gap.mockImplementation(prepare)
    await submit('second-question')
    expect((await read()).status).toBe(mode === 'stopped' ? 'stopped' : 'admitted')
    expect(h.nativeWrites).toHaveBeenCalledTimes(mode === 'stopped' ? 1 : 2)
    expect(h.writes).toHaveBeenCalledTimes(mode === 'parked' ? 1 : 0)
  } finally { vi.useRealTimers() }
})

it.each(['automatic', 'explicit'] as const)('does not transfer a losing %s retry to a later author generation', async kind => {
  const h = await fixture()
  const failed = kind === 'explicit' ? await manualInput(h) : undefined
  const queue = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const peer = new DurableAgentMuxMessageQueue(queue.path)
  const retry = queue.retryInputWaiting.bind(queue)
  let reopened: AgentInputSubmissionReceipt['ref'] | undefined
  vi.spyOn(queue, 'retryInputWaiting').mockImplementationOnce(async (ref, check) => {
    const successor = (await peer.retryInputWaiting(ref, check))!
    await peer.stopInputWaiting(successor, 'peer-stopped', false)
    reopened = await peer.reenableInputWaiting(successor)
    h.setMode('accept')
    return retry(ref, check)
  })
  if (failed) await h.client.rejoinAgentInputWaiting({ ref: failed.ref })
  else await manualInput(h)
  await h.settled()
  expect(reopened).toBeDefined()
  expect(h.writes).toHaveBeenCalledTimes(failed ? 2 : 1)
  expect(await h.client.inspectAgentInput({ key: reopened!.key })).toMatchObject({
    ref: reopened, observation: 'rejoin-needed', status: 'waiting', admission: null })
  await h.client.rejoinAgentInputWaiting({ ref: reopened!, scope: 'wake-only' })
  await h.settled()
  expect(await h.client.inspectAgentInput({ key: reopened!.key })).toMatchObject({ ref: reopened, status: 'terminal-confirmed' })
  expect(h.writes).toHaveBeenCalledTimes(failed ? 3 : 2)
})

it('keeps another Session writable while retry authority is pending and ignores a cancelled late answer', async () => {
  const h = await fixture('single', 1), failed = await manualInput(h)
  const queue = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const controller = new AbortController()
  let enter!: () => void, finish!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve })
  const pending = new Promise<void>(resolve => { finish = resolve })
  const retry = h.client.rejoinAgentInputWaiting({ ref: failed.ref }, {
    requestSignal: controller.signal, assertCurrent: async () => { enter(); await pending }
  }).then(() => 'advanced', error => error)
  try {
    await entered
    const peer = new DurableAgentMuxMessageQueue(queue.path)
    const other = (await h.store.readMetadata('other-0'))!
    const key = { kind: 'prompt' as const, agentSessionId: 'other-0', expectedRun: other.run, submissionId: 'independent' }
    const saved = await peer.savePromptInput({ key, admissionIntent: { kind: 'manual-actor', expectedRun: other.run },
      execution: 'immediate', environment: { providerId: other.providerId, executorId: other.executorId },
      source: { kind: 'prompt', prompt: 'Independent input', authorHuman: true } })
    expect((await peer.stopInputWaiting(saved!.control.ref, 'independent-stop', false)).outcome).toBe('stopped-before-dispatch')
    controller.abort(new Error('Reader cancelled before retry'))
    expect(await retry).toBe(controller.signal.reason)
  } finally { finish() }
  await h.settled()
  expect(await h.client.inspectAgentInput({ key: failed.key })).toEqual(failed)
  expect(h.writes).toHaveBeenCalledTimes(2)
  h.setMode('accept')
  await h.client.rejoinAgentInputWaiting({ ref: failed.ref })
  await h.settled()
  expect(h.writes).toHaveBeenCalledTimes(3)
})

it.each(['single', 'native'] as const)('rechecks the full predecessor at the %s writer, then reuses the same waiting successor', async plan => {
  const h = await fixture(plan), first = await h.submit()
  await h.rejoin(first)
  await h.settled()
  const failed = await h.read()
  expect(failed.control.deliveryKey?.attemptId).toBeTruthy()
  expect(failed.status).toBe('not-applied')
  const queue = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const authorize = queue.authorizeInputDispatch.bind(queue)
  const inspect = h.client.inspectAgentPromptSubmission.bind(h.client)
  const writes = plan === 'native' ? h.nativeWrites : h.writes
  let mixed = 0, checking = false
  // Simulate a misrouted Store reply only during the final claim check. The
  // gate ID, generation, actual key and whole refusal are all still correct.
  vi.spyOn(h.client, 'inspectAgentPromptSubmission').mockImplementation(async key => {
    const prior = await inspect(key)
    if (checking && prior?.admission?.inputDispatch && key.attemptId === failed.control.deliveryKey?.attemptId) {
      const link = prior.admission.inputDispatch
      link.ref = { ...link.ref, key: { ...h.key, messageId: 'other-message' } }
      mixed++
    }
    return prior
  })
  vi.spyOn(queue, 'authorizeInputDispatch').mockImplementationOnce(async (ref, signal, delivery, owner) => {
    checking = true
    try { return await authorize(ref, signal, delivery, owner) }
    finally { checking = false }
  })
  h.setMode('accept')
  await h.rejoin(failed)
  await h.settled()
  expect(mixed).toBe(1)
  expect(writes).toHaveBeenCalledTimes(2)
  const waiting = await h.read()
  expect(waiting).toMatchObject({ status: 'waiting', control: { state: 'enabled' }, ref: { waitGeneration: 3 } })
  await h.rejoin(waiting)
  await h.settled()
  expect(await h.read()).toMatchObject({ status: plan === 'native' ? 'admitted' : 'terminal-confirmed', ref: waiting.ref })
  expect(writes).toHaveBeenCalledTimes(3)
})

it('declines a stale refusal inside the journal transaction before allocating the successor', async () => {
  const h = await fixture(), failed = await h.submit()
  expect(failed.status).toBe('not-applied')
  const queue = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const retry = queue.retryInputWaiting.bind(queue)
  vi.spyOn(queue, 'retryInputWaiting').mockImplementationOnce((ref, _check, signal) =>
    retry(ref, async () => false, signal))
  h.setMode('accept')
  await expect(h.rejoin(failed)).rejects.toMatchObject({ code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
  await h.settled()
  expect(await h.read()).toEqual(failed)
  expect(h.writes).toHaveBeenCalledTimes(1)
  await h.rejoin(failed)
  await h.settled()
  expect(await h.read()).toMatchObject({ status: 'terminal-confirmed', ref: { waitGeneration: 2 } })
  expect(h.writes).toHaveBeenCalledTimes(2)
})
