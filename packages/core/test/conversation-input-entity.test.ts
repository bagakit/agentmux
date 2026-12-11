import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
import { afterEach, beforeEach, expect, expectTypeOf, it, vi } from 'vitest'
import { appendFile } from 'node:fs/promises'
import { nativeHistoryFixture } from './fixtures/native-history-session.js'
import { NativeJsonlHistoryReader } from '../src/native-jsonl-history-reader.js'
import { SESSION_HISTORY_MAX_PAGE_BYTES } from '../src/session-history.js'
import { join } from 'node:path'
import { paginatedFixture, user, source, turn, jsonl } from './helpers/codex-paginated.js'
import { agentInputIdentity } from '../src/agent-input-identity.js'
import { agentInputDeliveryKey, validateAgentInputDeliveryKey } from '../src/agent-input-wait.js'
import { createNativeInputCorrelation, nativeInputCorrelationKey } from '../src/native-input-correlation.js'
import { renderAgentMuxMessageEnvelope, renderHumanMessage } from '../src/agent-message-render.js'
import { prepareMessageInputRepresentation } from '../src/agent-message-input.js'
import type { AgentExternalMessageAuthor } from '../src/external-author.js'
import { promptMessageId } from '../src/agent-message-identity.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { fileUploadRevision } from '../src/public-rpc-files.js'
import { projectSessionInputs } from '../src/session-inputs.js'
import { conversationInputIdentity, conversationOriginalInput, conversationRecordId, conversationSubmissionAdoption,
  conversationSubmissionAdopted, consumeConversationWindowPage, projectConversationWindow, projectConversationReading, retainConversationInputs,
  type AgentConversationReadPage, type ConversationTimelineReadInput, type ConversationWindowAssembly, type ConversationWindowSnapshot } from '../src/conversation.js'
import type { AgentPromptSubmissionRecord, AgentTimelineItem } from '../src/types.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'

const closes: Array<() => unknown | Promise<unknown>> = []
beforeEach(() => vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', undefined))
afterEach(async () => {
  try { for (const close of closes.splice(0).reverse()) await close() }
  finally { vi.restoreAllMocks(); vi.unstubAllEnvs() }
})

it('preserves the producer through ten distinct attempts across Runs for both input kinds', () => {
  for (const producer of [{ kind: 'prompt', submissionId: 'send' }, { kind: 'message', messageId: 'send' }] as const) {
    const key = { ...producer, agentSessionId: 'owner', expectedRun: { runId: 'initial' } }
    const ref = { key, waitGeneration: 1 }, mid = promptMessageId(key)
    const deliveries = new Set<string>()
    for (let attempt = 0; attempt < 10; attempt++) {
      const deliveryKey = validateAgentInputDeliveryKey(key, { ...key,
        expectedRun: { runId: 'run-' + (attempt % 2) }, attemptId: 'attempt-' + attempt })
      const identity = agentInputIdentity(agentInputDeliveryKey({ ref, deliveryKey }), { ref })
      expect(promptMessageId(identity.original)).toBe(mid)
      expect(nativeInputCorrelationKey(createNativeInputCorrelation(identity.delivery))).toEqual(deliveryKey)
      const id = conversationInputIdentity('host', identity.delivery)
      deliveries.add(id)
      expect(id).not.toBe(conversationInputIdentity('host', { ...deliveryKey, ...(
        key.kind === 'message' ? { kind: key.kind, messageId: 'other' } : { kind: key.kind, submissionId: 'other' }) }))
      expectTypeOf(identity.delivery).not.toMatchTypeOf<Parameters<typeof promptMessageId>[0]>()
      expectTypeOf(identity.original).not.toMatchTypeOf<Parameters<typeof createNativeInputCorrelation>[0]>()
      expectTypeOf(id).not.toMatchTypeOf<ReturnType<typeof conversationRecordId>>()
      expectTypeOf(mid).not.toMatchTypeOf<typeof id>()
    }
    expect(deliveries.size).toBe(10)
  }
})

async function complete(read: (input: ConversationTimelineReadInput) => Promise<AgentConversationReadPage>, input: ConversationTimelineReadInput) {
  let assembly: ConversationWindowAssembly | undefined, cursor = input.cursor
  for (let count = 0; count < 30; count++) {
    const page = await read({ ...input, ...(cursor ? { cursor } : {}) }), result = consumeConversationWindowPage(page, assembly)
    if (result.kind === 'complete') {
      const opening = result.snapshot.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')
      if (!opening?.continuation) return result.snapshot
      cursor = opening.continuation; assembly = undefined
      continue
    }
    assembly = result.pending; cursor = page.nextCursor!
    expect(cursor, 'Every unfinished public frame must retain its original continuation').toBeTruthy()
  }
  throw Error('The original bounded conversation frame did not complete')
}

async function fixture({ saved = false, textCarrier = false, selectedImage = false, nativeImageCarrier = false, peer = false, channel, dispatch }: {
  dispatch?: 'resumed' | 'retry' | 'unlinked'
  saved?: boolean; textCarrier?: boolean; selectedImage?: boolean; nativeImageCarrier?: boolean; peer?: boolean; channel?: 'inline' | 'reference'
} = {}) {
  const f = await paginatedFixture([]); closes.push(f.close)
  const binding = { agentSessionId: f.session.agentSessionId, expectedRun: f.session.run }
  const operationId = 'original-input'
  const key = peer || channel ? { ...binding, kind: 'message' as const, messageId: operationId } : { ...binding, kind: 'prompt' as const, submissionId: operationId }
  const original = dispatch && dispatch !== 'retry' ? { ...key, expectedRun: { runId: 'saved-before-recovery' } } : key
  const inputId = dispatch === 'retry' ? 'delivery-attempt' : operationId
  const delivery = dispatch === 'retry' ? { ...key, attemptId: inputId } : key
  const link = dispatch && dispatch !== 'unlinked'
    ? { inputDispatch: { ref: { key: original, waitGeneration: 1 }, gateId: 'original-gate', deliveryKey: delivery } } : {}
  const correlation = createNativeInputCorrelation(delivery), plan = { kind: 'native-rpc' as const, protocolId: 'original-protocol', actorId: 'original-actor',
    sourceId: JSON.stringify(['codex', source.nativeSessionId]), threadId: source.nativeSessionId, operation: 'start-or-steer' as const, clientCorrelation: correlation }
  const originalText = channel === 'reference' ? 'Original external request. '.repeat(700) : 'Original user content'
  const messageId = promptMessageId(original)
  const external: AgentExternalMessageAuthor = { kind: 'external', connectionId: 'original-connection',
    actor: { application: { domain: 'chat.example', appId: 'original-app' }, idType: 'user-id', userId: 'original-person' },
    externalConversationId: 'original-chat', externalMessageId: 'external-message', bindingId: 'binding', bindingRevision: 1,
    grantId: 'grant', grantRevision: 1 }
  const author = channel ? { authorExternal: external } : peer ? { authorAgentSessionId: 'original-peer' } : { authorHuman: true as const }
  const wire = channel ? prepareMessageInputRepresentation({ schema: 'agentmux.a2a.v1', messageId, operationId, createdAt: _tailFixtureEpoch(0, 0, 1),
    sender: external, senderSessionId: null, senderRunId: null, recipient: { kind: 'agent-session', agentSessionId: binding.agentSessionId },
    recipientSessionId: binding.agentSessionId, recipientRunId: binding.expectedRun.runId, threadId: 'thread', correlationId: 'correlation',
    replyTo: null, workspaceId: null, body: originalText }, 'group').promptWire
    : peer ? renderAgentMuxMessageEnvelope({ messageId, senderSessionId: 'original-peer',
    sender: { kind: 'agent-session', agentSessionId: 'original-peer' }, body: originalText }) : renderHumanMessage(messageId, originalText)
  const image = { observation: 'confirmed' as const, start: 0, end: originalText.length, bodyRevision: fileUploadRevision(Buffer.from(originalText)),
    upload: { hostId: 'local', agentSessionId: key.agentSessionId, expectedRun: key.expectedRun, operationId: 'original-upload',
      name: 'photo.png', mimeType: 'image/png', byteLength: 1, revision: fileUploadRevision(Buffer.from([0])) } }
  const inputImages = selectedImage ? { inputImages: [image] } : {}
  const admission: NonNullable<AgentPromptSubmissionRecord['admission']> = textCarrier && !nativeImageCarrier ? {
    submissionId: inputId, operationId: inputId, inputKey: delivery, ...link,
    transport: 'pty', startByte: 0, endByte: Buffer.byteLength(wire), acknowledged: true,
    intent: { run: f.session.run, ownerInstanceId: 'original-owner', prompt: wire, messageId, textInputSource: source,
      plan: { kind: 'single-phase', data: wire + '\r' }, execution: 'immediate', message: { userContent: originalText, ...author, ...inputImages } }
  } : { submissionId: inputId, operationId: inputId, inputKey: delivery, ...link,
    transport: 'native', acknowledged: true,
    intent: { run: f.session.run, ownerInstanceId: 'original-owner', prompt: 'Generated context\nOriginal user content', plan, execution: 'immediate',
      message: { userContent: 'Original user content', systemContext: 'Generated context', authorHuman: true }, admissionIntent: { kind: 'native-conversation', source, expectedRun: f.session.run },
      ...(nativeImageCarrier ? { prompt: wire, messageId, textInputSource: source, message: { userContent: originalText, ...author, ...inputImages } } : {}) },
    native: { plan, outcome: 'admitted', turnId: turn } }
  const next = { ...f.session, promptCompletionAdmission: admission }
  await f.store.compareAndSwap(f.session, next); Object.assign(f.session, next)
  const captured: AgentTimelineItem = { id: 'original-captured', agentSessionId: f.session.agentSessionId, kind: 'user_message', source: 'user', status: 'complete',
    ...(saved ? { inputOrigin: { queueId: 'original', incarnation: 'original', sequence: 1 }, inputSubmission: { status: 'terminal-confirmed' as const, observation: 'closed' as const } } : {}),
    title: 'Original input', content: originalText, inputRef: original, publicContent: 'confirmed', ...author, ...inputImages,
    createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: _tailFixtureEpoch(0, 0, 1) }
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId, item: captured })
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'entity.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  const reference = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const native = (id = 'canonical-input', qualified = true) => {
    const value = user(id, [{ type: 'text', text: admission.intent!.prompt }])
    value.payload.item.client_id = qualified ? correlation : 'unrelated-client-correlation'
    return value
  }
  const read = () => complete(input => rpc.call('agent.conversation.inspect', input), { ...reference, limit: 100 })
  const changes = (prior: ConversationWindowSnapshot) => complete(input => rpc.call('agent.conversation.changes', {
    ...input, view: prior.window.view!, checkpoint: prior.window.checkpoint
  }), { ...reference, limit: 100 })
  return { ...f, rpc, endpoint: 'unix:' + server.path, reference, key: original, delivery, captured, native, read, changes, wire, messageId }
}

it.each([
  { textCarrier: true, dispatch: 'resumed' }, { textCarrier: true, dispatch: 'retry' },
  { textCarrier: false, dispatch: 'resumed' }, { textCarrier: false, dispatch: 'retry' }
] as const)('joins the original journal input after $dispatch (text carrier $textCarrier)', async options => {
  const f = await fixture({ ...options, saved: true })
  const before = await f.read()
  await appendFile(f.transcriptPath, jsonl([f.native('delivered', !options.textCarrier)]))
  for (const snapshot of [await f.changes(before), await f.read()]) {
    const { inputs, records } = projectConversationWindow(snapshot)
    expect(inputs).toHaveLength(1)
    const entity = inputs[0]!
    const captured = entity.records.find(row => row.original.kind === 'captured')!
    expect(entity.records).toHaveLength(2)
    expect(captured.original.item).toMatchObject({ inputRef: f.key, inputSubmission: { status: 'terminal-confirmed' } })
    const native = entity.records.find(row => row.original.kind === 'native')!
    expect(native.original.kind === 'native' && native.original.item.conversation?.adoptedInput?.key).toEqual(f.key)
    const record = records.find(row => row.event?.id === entity.event.id)!
    expect(conversationSubmissionAdopted(record, captured)).toBe(true)
    expect(conversationOriginalInput(native)).toEqual(f.key)
    expect(conversationSubmissionAdoption({ ...record, event: { ...entity.event, relations: [] } }, captured)).toBe('unlinked')
    const other = structuredClone(captured)
    if (other.original.kind !== 'captured') throw new Error('Expected the saved contribution')
    other.original.item.inputRef = { ...f.key, expectedRun: { runId: 'unrelated' } }
    expect(conversationSubmissionAdopted(record, other)).toBe(false)
    other.original.item.inputRef = { ...f.key, agentSessionId: 'another-session' }
    expect(conversationOriginalInput(other)).toBeUndefined()
  }
  expect((await f.rpc.call('agent.input.inspect', { key: f.delivery })).record?.admission?.inputKey).toEqual(f.delivery)
})

it('keeps the same logical ID on different Runs separate without a dispatch link', async () => {
  const f = await fixture({ textCarrier: true, saved: true, dispatch: 'unlinked' })
  await appendFile(f.transcriptPath, jsonl([f.native('unrelated', false)]))
  expect(projectConversationWindow(await f.read()).inputs).toHaveLength(2)
})

it('reopens a PTY receipt before its native page without publishing or moving that page', async () => {
  const f = await fixture({ textCarrier: true, saved: true })
  const older = f.native('original-text-witness', false)
  const read = (cursor?: string) => complete(input => f.rpc.call('agent.conversation.inspect', input),
    { ...f.reference, limit: 1, processDetails: 'outline', ...(cursor ? { cursor } : { inputProjection: 'committed' }) })
  await appendFile(f.transcriptPath, jsonl([older, user('newer-unrelated')]))
  const check = (snapshot: ConversationWindowSnapshot) => {
    const entity = projectConversationWindow(snapshot).inputs.find(input => input.records.some(record => record.original.kind === 'captured'))!
    expect(entity.records.map(record => record.original.kind)).toEqual(['captured'])
    expect(entity.event.inputAdoption?.witnesses).toMatchObject([{ key: f.key, textMessage: true, messageId: f.messageId }])
    expect(entity.event.relations).toContainEqual({ kind: 'same-event', from: entity.records[0]!.reference,
      to: entity.event.inputAdoption!.witnesses[0]!.record })
    return entity.event.anchorId
  }
  const first = await read(), anchor = check(first)
  expect(check(await read())).toBe(anchor)
  expect(first.window.navigation.older).toBeTruthy()
  const olderPage = projectConversationWindow(await read(first.window.navigation.older!))
  expect(olderPage.inputs.filter(input => input.event.anchorId === anchor).map(input => input.records.length)).toEqual([2])
  expect(await f.store.readCapturedHistory(f.session.agentSessionId, { limit: 1 })).toMatchObject({
    records: [{ item: { inputSubmission: { status: 'terminal-confirmed' } } }] })
})

it('does not promote a changed wire or conflicting off-page originals to acceptance', async () => {
  const f = await fixture({ textCarrier: true, saved: true })
  const read = (limit: number, cursor?: string) => complete(input => f.rpc.call('agent.conversation.inspect', input),
    { ...f.reference, limit, ...(cursor ? { cursor } : {}) })
  await appendFile(f.transcriptPath, jsonl([user('changed', [{ type: 'text', text: f.wire + '!' }]), user('latest')]))
  const captured = (snapshot: ConversationWindowSnapshot) => projectConversationWindow(snapshot).inputs.find(input =>
    input.records.some(record => record.original.kind === 'captured'))!
  expect(captured(await read(1)).event.relations).toEqual([])
  await appendFile(f.transcriptPath, jsonl([f.native('one', false), f.native('two', false), user('newest')]))
  // Both off-page, split at the page boundary, then both in view.
  const first = await read(1)
  expect(first.window.navigation.older).toBeTruthy()
  const next = await read(1, first.window.navigation.older!)
  expect(next.window.navigation.older).toBeTruthy()
  for (const snapshot of [first, next, await read(1, next.window.navigation.older!), await read(2), await read(100)]) {
    const ambiguous = captured(snapshot)
    expect(ambiguous.event.inputAdoption?.witnesses).toHaveLength(2)
    expect(ambiguous.event.relations).toEqual([])
    const record = projectConversationWindow(snapshot).records.find(row => row.records?.some(part => part.original.kind === 'captured'))!
    expect(conversationSubmissionAdoption(record, record.records!.find(part => part.original.kind === 'captured')!)).toBe('ambiguous')
  }
})

it('keeps a visible singleton readable but unconfirmed only while its bounded check is unavailable', async () => {
  const f = await fixture({ textCarrier: true, saved: true })
  await appendFile(f.transcriptPath, jsonl([user('earlier'), f.native('unique', false)]))
  const probe = vi.spyOn(f.client.providers.get('codex'), 'readNativeMessageCandidates')
  probe.mockRejectedValueOnce(new Error('Earlier messages unavailable'))
  const read = (cursor?: string) => complete(input => f.rpc.call('agent.conversation.inspect', input),
    { ...f.reference, limit: 1, ...(cursor ? { cursor } : {}) })
  const adoption = (snapshot: ConversationWindowSnapshot) => {
    const record = projectConversationWindow(snapshot).records.find(row => row.records?.some(part => part.original.kind === 'captured'))!
    return conversationSubmissionAdoption(record, record.records!.find(part => part.original.kind === 'captured')!)
  }
  const first = await read()
  expect(adoption(first)).toBe('unconfirmed')
  expect(first.window.navigation.older).toBeTruthy()
  expect(adoption(await read(first.window.navigation.older!))).toBe('confirmed')
  expect(adoption(await read())).toBe('confirmed')
  expect(probe.mock.calls.map(([context]) => context.messageIds)).toEqual([[f.messageId], [f.messageId], [f.messageId]])
  probe.mockRestore()
})

it('does not treat an overflowing candidate read as proof that the visible record is unique', async () => {
  const f = await fixture({ textCarrier: true, saved: true })
  await appendFile(f.transcriptPath, jsonl(Array.from({ length: 102 }, (_, i) => f.native('original-' + i, false))))
  const read = (cursor?: string) => complete(input => f.rpc.call('agent.conversation.inspect', input),
    { ...f.reference, limit: 1, ...(cursor ? { cursor } : {}) })
  const first = await read()
  for (const [snapshot, status] of [[first, 'unconfirmed'], [await read(first.window.navigation.older!), 'ambiguous']] as const) {
    const record = projectConversationWindow(snapshot).records.find(row => row.records?.some(part => part.original.kind === 'captured'))!
    expect(conversationSubmissionAdoption(record, record.records!.find(part => part.original.kind === 'captured')!)).toBe(status)
    expect(record.event?.relations).toEqual([])
  }
})

it('batches three original receipts in one bounded read regardless of unrelated older JSONL', async () => {
  const source = { providerId: 'claude', nativeSessionId: 'native-main' }
  const native = (uuid: string, content: string) => ({ type: 'user', uuid, sessionId: source.nativeSessionId, message: { role: 'user', content } })
  const physical = vi.spyOn(NativeJsonlHistoryReader.prototype as unknown as { read(position: number, length: number): Promise<Buffer> }, 'read')
  const costs = []
  for (const count of [5, 13]) {
    const f = await nativeHistoryFixture('claude', jsonl(Array.from({ length: count }, (_, i) => native('prefix-' + i, 'x'.repeat(1024 * 1024)))))
    closes.push(() => f.close())
    const agentSessionId = f.session.agentSessionId, reference = { agentSessionId, hostId: 'local' }
    const ids = []
    for (const sequence of [1, 2, 3]) {
      const submissionId = 'submission-' + sequence
      const key = { agentSessionId, expectedRun: f.session.run, kind: 'prompt' as const, submissionId }
      const original = { ...key, expectedRun: { runId: 'saved-before-recovery' } }
      const messageId = promptMessageId(original), prompt = renderHumanMessage(messageId, 'same body')
      ids.push(messageId)
      const admission: NonNullable<AgentPromptSubmissionRecord['admission']> = {
        inputDispatch: { ref: { key: original, waitGeneration: 1 }, gateId: 'original-gate', deliveryKey: key },
        submissionId, operationId: submissionId, inputKey: key, transport: 'pty', acknowledged: true, startByte: 0, endByte: Buffer.byteLength(prompt),
        intent: { run: key.expectedRun, ownerInstanceId: 'owner', messageId, prompt, textInputSource: source, execution: 'immediate',
          message: { userContent: 'same body', authorHuman: true }, plan: { kind: 'single-phase', data: prompt } } }
      const next = { ...f.session, promptCompletionAdmission: admission }
      await f.store.compareAndSwap(f.session, next); Object.assign(f.session, next)
      await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: { agentSessionId, id: submissionId, title: 'Input',
        kind: 'user_message', source: 'user', content: 'same body', authorHuman: true, inputRef: original, createdAt: sequence, updatedAt: sequence,
        publicContent: 'confirmed', status: 'recorded', inputOrigin: { queueId: 'saved', incarnation: 'original', sequence },
        inputSubmission: { status: 'terminal-confirmed', observation: 'closed' } } })
      await appendFile(f.path, jsonl([native('original-' + sequence, prompt)]))
    }
    await appendFile(f.path, jsonl([native('newer-a', 'same body'), native('newer-b', 'same body'), native('newer-c', 'same body')]))
    const provider = f.client.providers.get('claude')
    vi.spyOn(provider, 'readNativeMessageCandidates')
    const probe = vi.mocked(provider.readNativeMessageCandidates!)
    const read = () => complete(input => f.client.readAgentConversation(input), { ...reference, limit: 3, inputProjection: 'committed' })
    physical.mockClear()
    const records = projectConversationWindow(await read()).inputs.filter(input => input.source.kind === 'captured')
    expect(records).toHaveLength(3)
    expect(records.every(input => input.event.relations.some(edge => edge.kind === 'same-event'))).toBe(true)
    expect(probe).toHaveBeenCalledTimes(1)
    expect(new Set(probe.mock.calls[0]![0].messageIds)).toEqual(new Set(ids))
    const bytes = physical.mock.calls.reduce((sum, [, length]) => sum + length, 0)
    expect(bytes).toBeGreaterThan(0)
    expect(bytes).toBeLessThan(SESSION_HISTORY_MAX_PAGE_BYTES + 512 * 1024)
    costs.push(bytes)
    probe.mockRejectedValueOnce(new Error('unavailable'))
    const unavailable = projectConversationWindow(await read()).inputs.filter(input => input.source.kind === 'captured')
    expect(unavailable).toHaveLength(3)
    expect(unavailable.every(input => !input.event.relations.length && input.content === 'same body')).toBe(true)
    expect(f.controls.every(control => !control.mock.calls.length)).toBe(true)
    probe.mockRestore()
  }
  expect(costs[1]).toBe(costs[0])
})

it('authorizes only exact AMUX text in the original source and withdraws a duplicate witness', async () => {
  const f = await fixture({ textCarrier: true })
  const original = f.native('original-text-witness', false)
  const altered = user('altered-original', [{ type: 'text', text: f.wire + ' changed' }])
  const bodyOnly = user('typical-native-input', [{ type: 'text', text: f.captured.content }])
  await appendFile(f.transcriptPath, jsonl([original, bodyOnly]))
  const first = projectConversationWindow(await f.read())
  expect(first.inputs.map(input => input.records.length).sort()).toEqual([1, 2])
  const joined = first.inputs.find(input => input.records.length === 2)!
  expect(joined.content).toBe(f.captured.content)
  expect(joined.records.find(r => r.original.kind === 'native')!.original.item.conversation?.nativeInput).toMatchObject({ textMessage: true })
  await appendFile(f.transcriptPath, jsonl([altered]))
  const after = projectConversationWindow(await f.read())
  expect(after.inputs.map(input => input.records.length).sort()).toEqual([1, 1, 2])
  expect(after.inputs.some(input => input.records.some(record => record.original.kind === 'native' &&
    record.original.item.contentParts.some(part => part.kind === 'text' && part.text === f.wire + ' changed')))).toBe(true)
  await appendFile(f.transcriptPath, jsonl([f.native('duplicate-original', false)]))
  const ambiguous = projectConversationWindow(await f.read())
  expect(ambiguous.inputs.map(input => input.records.length)).toEqual([1, 1, 1, 1, 1])
  expect(ambiguous.inputs.some(input => input.event.coalesces?.length)).toBe(false)
})

it('joins a direct Agent message without Provider correlation and keeps a different declared sender separate', async () => {
  const f = await fixture({ textCarrier: true, peer: true })
  const unrelated = user('foreign-declaration', [{ type: 'text', text: f.wire.replace('from="original-peer"', 'from="other-peer"') }])
  await appendFile(f.transcriptPath, jsonl([f.native('exact-peer-wire', false), unrelated]))
  const reading = projectConversationWindow(await f.read())
  const joined = reading.inputs.find(input => input.records.length === 2)
  expect(reading.inputs.map(input => input.records.length).sort()).toEqual([1, 2])
  expect(joined?.content).toBe(f.captured.content)
  expect(joined?.author).toMatchObject({ kind: 'agent', agentSessionId: 'original-peer' })
})

it.each(['inline', 'reference'] as const)('joins connector text (%s) through its original claim without Provider correlation', async channel => {
  const f = await fixture({ textCarrier: true, channel })
  expect(f.wire.includes(f.captured.content!)).toBe(channel === 'inline')
  const reads = vi.spyOn(f.store, 'readPromptMessageClaim')
  const unclaimed = user('edited-connector-wire', [{ type: 'text', text: f.wire.replace('Read it when', 'Open it when') + ' edited' }])
  await appendFile(f.transcriptPath, jsonl([f.native('original-connector-wire', false), unclaimed, user('unrelated-native')]))
  const reading = projectConversationWindow(await f.read())
  expect(reading.inputs.map(input => input.records.length).sort()).toEqual([1, 1, 2])
  const original = reading.inputs.find(input => input.records.length === 2)!
  expect(original).toMatchObject({ author: f.captured.authorExternal, content: f.captured.content })
  expect(original.records.find(record => record.original.kind === 'native')?.original.item.conversation?.adoptedInput).toEqual({ key: f.key })
  expect(reading.inputs.filter(input => input.records.length === 1).map(input => input.author)).toEqual([{ kind: 'unknown' }, { kind: 'unknown' }])
  expect(reads.mock.calls.map(([query]) => query.messageId)).toEqual([f.messageId, f.messageId])
})

it('joins the exact terminal text input and retains its original attachment without native image bytes', async () => {
  const f = await fixture({ textCarrier: true, selectedImage: true })
  const before = await f.read()
  const exact = f.native('terminal-text-witness', false)
  const edited = user('edited-terminal-text', [{ type: 'text', text: f.wire + ' changed' }])
  await appendFile(f.transcriptPath, jsonl([exact, edited]))
  for (const frame of [await f.changes(before), await f.read()]) {
    const reading = projectConversationWindow(frame)
    expect(reading.inputs.map(input => input.records.length).sort()).toEqual([1, 2])
    const merged = reading.inputs.find(input => input.records.length === 2)!
    expect(merged.content).toBe(f.captured.content)
    expect(merged.records.find(record => record.original.kind === 'captured')?.original.item)
      .toMatchObject({ inputRef: f.key, inputImages: f.captured.inputImages })
    expect(merged.records.find(record => record.original.kind === 'native')?.original.item)
      .toMatchObject({ conversation: { adoptedInput: { key: f.key } }, contentParts: [{ kind: 'text', text: f.wire }] })
  }
})

it('keeps an image-capable native input separate when its original image witness is missing', async () => {
  const f = await fixture({ textCarrier: true, selectedImage: true, nativeImageCarrier: true })
  await appendFile(f.transcriptPath, jsonl([f.native('native-text-without-original-image', false)]))
  const reading = projectConversationWindow(await f.read())
  expect(reading.inputs.map(input => input.records.length)).toEqual([1, 1])
  expect(reading.inputs.find(input => input.source.kind === 'captured')?.records[0]?.original.item).toMatchObject({ inputImages: f.captured.inputImages })
  expect(reading.inputs.find(input => input.source.kind === 'native')?.records[0]?.original.item).not.toHaveProperty('conversation.adoptedInput')
})

it.each(['edited-text', 'missing-attachment'] as const)('groups %s using the structured original input identity without confirming adoption', async difference => {
  const f = await fixture({ textCarrier: true, nativeImageCarrier: true, selectedImage: difference === 'missing-attachment' })
  const before = await f.read()
  const native = f.native('original-native-input')
  const rawText = difference === 'edited-text' ? f.wire.replace(f.captured.content!, 'Different native text') : f.wire
  native.payload.item.content = [{ type: 'text', text: rawText }]
  const foreign = f.native('another-native-input')
  foreign.payload.item.client_id = createNativeInputCorrelation(f.key)
  foreign.payload.item.content = [{ type: 'text', text: f.wire.replace(f.captured.content!, 'Other original text') }]
  await appendFile(f.transcriptPath, jsonl([native, foreign]))
  for (const frame of [await f.changes(before), await f.read()]) {
    const { inputs } = projectConversationWindow(frame)
    const joined = inputs.find(input => input.records.length === 2)!
    expect(inputs.map(input => input.records.length).sort()).toEqual([1, 2])
    expect(joined).toMatchObject({ content: f.captured.content, source: { kind: 'captured' } })
    expect(joined.event.content.map(slot => slot.placement)).toEqual(['body', 'detail'])
    const contribution = joined.records.find(record => record.original.kind === 'native')!.original.item
    expect(contribution).toMatchObject({ contentParts: [{ kind: 'text', text: rawText }], conversation: { inputContentDifference: f.key } })
    expect(contribution.conversation?.adoptedInput).toBeUndefined()
    const row = projectConversationWindow(frame).records.find(value => value.event?.id === joined.event.id)!
    expect(conversationSubmissionAdoption(row, joined.records.find(part => part.original.kind === 'captured')!)).toBe('content-differs')
    expect(conversationOriginalInput(joined.records.find(part => part.original.kind === 'native')!)).toBeUndefined()
    expect(inputs.find(input => input !== joined)?.conversation?.inputContentDifference).toBeUndefined()
  }
  const captured = await f.rpc.call('agent.history', { ...f.reference, source: 'captured', kind: 'user-message' })
  const nativeHistory = await f.rpc.call('agent.history', { ...f.reference, source: 'native', kind: 'user-message' })
  const groups = projectSessionInputs({ ...f.reference, sourceHostId: f.reference.hostId,
    messages: [...captured.userMessages ?? [], ...nativeHistory.userMessages ?? []] })
  const grouped = groups.find(group => group.messages.length === 2)
  expect(grouped?.primary?.source.kind).toBe('captured')
  expect(grouped?.nativeAdmitted).toBeUndefined()
  if (difference === 'edited-text') {
    const cli = await runSourceObjectCli(['--endpoint', f.endpoint, 'agent', 'history', '--host', f.reference.hostId,
      '--session', f.key.agentSessionId, '--source', 'native', '--kind', 'user-message'], objectCliEnvironment(f.root))
    expect(cli.code, cli.stderr || cli.stdout).toBe(0)
    const result = JSON.parse(cli.stdout).result
    expect(result.userMessages).toEqual(nativeHistory.userMessages)
  }
})

it('keeps claim lookups fixed when a fresh Reader view includes more unrelated native inputs', async () => {
  const f = await fixture({ textCarrier: true })
  const claim = vi.spyOn(f.store, 'readPromptMessageClaim')
  const write = vi.spyOn(f.store, 'applyTimelineMutation')
  const settle = vi.spyOn(f.store, 'settlePromptAdmission')
  await appendFile(f.transcriptPath, jsonl([f.native('original-text-witness', false)]))
  const first = projectConversationWindow(await f.read())
  expect(first.inputs[0]?.records).toHaveLength(2)
  const originalReads = claim.mock.calls.map(([query]) => query)
  expect(originalReads).toEqual([{ agentSessionId: f.key.agentSessionId, messageId: f.messageId, source, wire: f.wire }])
  claim.mockClear()

  const unrelated = Array.from({ length: 24 }, (_, index) => user(`ordinary-input-${index}`))
  await appendFile(f.transcriptPath, jsonl(unrelated))
  const reopened = projectConversationWindow(await f.read())
  expect(reopened.inputs).toHaveLength(unrelated.length + 1)
  expect(reopened.inputs.find(input => input.id === first.inputs[0]?.id)?.records).toHaveLength(2)
  expect(claim.mock.calls.map(([query]) => query)).toEqual(originalReads)
  expect(write).not.toHaveBeenCalled()
  expect(settle).not.toHaveBeenCalled()
})

it('the public Reader projects one exact input entity after late adoption with canonical author and all original contributions', async () => {
  const f = await fixture(), before = await f.read(), initial = projectConversationWindow(before)
  expect(initial.inputs, 'Core must expose accepted input entities directly').toHaveLength(1)
  const prior = initial.inputs[0]!
  expect(prior.id, 'Input identity must be the accepted canonical event identity').toBe(initial.records[0]!.id)
  expect(prior).toMatchObject({ author: { kind: 'human' }, hostId: 'local', sourceHostId: 'local', publicContent: 'confirmed',
    content: 'Original user content', source: { kind: 'captured', submissionId: f.captured.id }, event: before.units[0]!.event, records: before.units[0]!.records })
  await appendFile(f.transcriptPath, jsonl([f.native()]))
  const after = await f.changes(before), reading = projectConversationWindow(after)
  expect(after.units).toHaveLength(1); expect(after.units[0]!.records).toHaveLength(2)
  expect(reading.inputs, 'Submission and exact native adoption must be one input entity').toHaveLength(1)
  const entity = reading.inputs[0]!
  expect(entity.id, 'Input identity must be the accepted canonical event identity').toBe(reading.records[0]!.id)
  expect(entity.event).toEqual(after.units[0]!.event); expect(entity.records).toEqual(after.units[0]!.records)
  expect(entity.author, 'Input entity attribution must consume the canonical event author').toEqual({ kind: 'human' })
  expect(entity.source.kind).toBe('native'); expect(entity.contentParts).toEqual(reading.records[0]!.input!.contentParts)
  expect(entity.publicContent, 'Captured qualification cannot upgrade native context').toBe('unknown')
  expect(entity.event.coalesces!.some(edge => edge.fromEventIds.includes(prior.event.id))).toBe(true)
  const original = entity.records.find(record => record.original.kind === 'captured')!
  expect(original.original.item).toEqual(f.captured)
  expect(entity.records.find(record => record.original.kind === 'native')!.original.item.conversation?.adoptedInput).toEqual({ key: f.key })
  expect(reading.records[0]!.input!.author).toEqual({ kind: 'unknown' })
  const retained = retainConversationInputs([prior], reading.inputs, 6)
  expect(retained, 'Pin admission must not append the adopted alias as another entity').toEqual([prior]); expect(retained[0]).toBe(prior)
})

it('the raw public history keeps separate source records and their original identities after entity adoption', async () => {
  const f = await fixture()
  await appendFile(f.transcriptPath, jsonl([f.native()]))
  const reading = projectConversationWindow(await f.read())
  expect(reading.inputs).toHaveLength(1)
  const captured = await f.rpc.call('agent.history', { ...f.reference, source: 'captured', kind: 'user-message', limit: 100 })
  const native = await f.rpc.call('agent.history', { ...f.reference, source: 'native', kind: 'user-message', limit: 100 })
  expect(captured.userMessages).toHaveLength(1); expect(native.userMessages).toHaveLength(1)
  expect(captured.userMessages![0]).toMatchObject({ id: 'captured:' + f.captured.id, rawId: f.captured.id, author: { kind: 'human' }, publicContent: 'confirmed' })
  expect(native.userMessages![0]).toMatchObject({ author: { kind: 'unknown' }, publicContent: 'unknown', source: { kind: 'native', ...source } })
  const nativeOriginal = reading.inputs[0]!.records.find(record => record.original.kind === 'native')!
  expect(native.userMessages![0]!.sourceRecord).toEqual({ record: nativeOriginal.reference, revision: nativeOriginal.revision })
  expect(reading.records[0]!.input!.sourceRecord).toEqual(native.userMessages![0]!.sourceRecord)
  expect(reading.records[0]!.input!.author).toEqual({ kind: 'unknown' })
  for (const record of reading.originalRecords) {
    const original = record.records![0]!
    expect(record.input!.sourceRecord).toEqual({ record: original.reference, revision: original.revision })
  }
  expect(native.userMessages![0]!.id).toMatch(/^native:/)
  expect(native.userMessages![0]!.id).not.toBe(reading.inputs[0]!.id)
  expect('event' in captured.userMessages![0]!).toBe(false); expect('records' in native.userMessages![0]!).toBe(false)
})

it('equal input text with an unrelated key or unqualified native correlation remains independent', async () => {
  const f = await fixture()
  const unrelated = { ...f.captured, id: 'unrelated-captured', inputRef: { ...f.key, submissionId: 'another-input' } }
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId, item: unrelated })
  await appendFile(f.transcriptPath, jsonl([f.native('native-unqualified', false)]))
  const reading = projectConversationWindow(await f.read())
  expect(reading.inputs, 'Equal bodies cannot establish input entity membership').toHaveLength(3)
  expect(new Set(reading.inputs.map(input => input.id)).size).toBe(3)
  expect(reading.inputs.every(input => input.records.length === 1 && !input.event.coalesces?.length)).toBe(true)
  const captured = reading.inputs.filter(input => input.source.kind === 'captured')
  expect(captured.map(input => input.content)).toEqual(['Original user content', 'Original user content'])
  expect(retainConversationInputs(captured.slice(0, 1), reading.inputs, 6)).toHaveLength(3)
})

it('later ambiguous native witnesses withdraw adoption without using shared original records to identify one entity', async () => {
  const f = await fixture()
  await appendFile(f.transcriptPath, jsonl([f.native('first-candidate')]))
  const before = await f.read(), previous = projectConversationWindow(before).inputs
  expect(previous).toHaveLength(1); expect(previous[0]!.records).toHaveLength(2)
  await appendFile(f.transcriptPath, jsonl([f.native('conflicting-candidate')]))
  const changed = await f.changes(before), current = projectConversationWindow(changed).inputs
  expect(current, 'Conflicting accurate native originals must remain independent input entities').toHaveLength(3)
  expect(current.every(input => input.records.length === 1 && !input.event.coalesces?.length)).toBe(true)
  expect(changed.units.flatMap(unit => unit.event.diagnostics ?? []).map(diagnostic => diagnostic.code)).toContain('CONVERSATION_INPUT_ADOPTION_AMBIGUOUS')
  const retained = retainConversationInputs(previous, current, 6)
  expect(retained, 'Shared raw contributions do not authorize entity coalescence after ambiguity').toHaveLength(3)
  expect(retained[0]).toBe(previous[0]); expect(previous[0]!.records).toHaveLength(2)
})

it('pin admission fences exact route, original Host and Session even when a current event carries an adopted alias', async () => {
  const f = await fixture(), previous = projectConversationWindow(await f.read()).inputs
  await appendFile(f.transcriptPath, jsonl([f.native()]))
  const snapshot = await f.read(), current = projectConversationWindow(snapshot).inputs
  for (const [field, value] of [['hostId', 'another-route'], ['sourceHostId', 'another-original-host'], ['agentSessionId', 'another-session']] as const) {
    const other = current.map(entity => ({ ...entity, [field]: value }))
    expect(retainConversationInputs(previous, other, 6), 'An adopted alias cannot cross the original input scope').toHaveLength(2)
  }
  const noRoutePrevious = previous.map(({ hostId: _hostId, ...entity }) => entity)
  const noRouteCurrent = current.map(({ hostId: _hostId, ...entity }) => entity)
  expect(retainConversationInputs(noRoutePrevious, noRouteCurrent, 6), 'Unknown routes cannot establish entity aliases').toHaveLength(2)
  const noSourcePrevious = previous.map(entity => ({ ...entity, sourceHostId: null }))
  const noSourceCurrent = current.map(entity => ({ ...entity, sourceHostId: null }))
  expect(retainConversationInputs(noSourcePrevious, noSourceCurrent, 6), 'Unknown original Hosts cannot establish entity aliases').toHaveLength(2)
  expect(retainConversationInputs(noSourcePrevious, noSourcePrevious, 6)).toEqual(noSourcePrevious)
  expect(retainConversationInputs(noSourcePrevious, noSourcePrevious, 6)[0]).toBe(noSourcePrevious[0])
  const route = projectConversationWindow({ ...snapshot, hostId: 'another-route', window: { ...snapshot.window, checkpoint: { ...snapshot.window.checkpoint, hostId: 'another-route' } } }).inputs
  expect(route[0]!.hostId).toBe('another-route'); expect(route[0]!.sourceHostId).toBe('local')
  expect(route[0]!.id).not.toBe(current[0]!.id)
  expect(retainConversationInputs(previous, route, 6)).toHaveLength(2)
  expect(retainConversationInputs(previous, current, previous.length)).toEqual(previous)
  const pure = projectConversationReading({ agentSessionId: snapshot.agentSessionId, routeHostId: snapshot.hostId, executionHostId: snapshot.sourceHostId,
    historyPage: projectConversationWindow(snapshot).historyPage, timeline: projectConversationWindow(snapshot).captured })
  expect(pure.inputs.map(entity => entity.event.id)).toEqual(current.map(entity => entity.event.id))
})
