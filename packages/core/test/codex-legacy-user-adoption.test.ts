import { join } from 'node:path'
import { appendFile } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import { composeAgentPrompt, formatAmuxTriggerNote } from '../src/agent-outbound-message.js'
import { projectConversationWindow, projectSessionInputs } from '../src/conversation.js'
import { consumeConversationWindowPage } from '../src/conversation-changes.js'
import { createNativeInputCorrelation, nativeInputSourceId } from '../src/native-input-correlation.js'
import type { AgentPromptSubmissionRecord, AgentTimelineItem } from '../src/types.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'
import { jsonl, paginatedFixture, source, turn } from './helpers/codex-paginated.js'

const text = 'Review the selected passage and retain the exact original.'
const interveningReply = { type: 'response_item', payload: { type: 'message', role: 'assistant', id: 'previous-turn-reply',
  phase: 'commentary', content: [{ type: 'output_text', text: 'Finishing up the previous turn.' }],
  internal_chat_message_metadata_passthrough: { turn_id: 'previous-turn' } } }
const interveningTool = { type: 'response_item', payload: { type: 'function_call', id: 'previous-turn-tool',
  call_id: 'original-call', name: 'read', arguments: '{}', turn_id: 'previous-turn' } }
const closes: Array<() => Promise<void>> = []
beforeEach(() => vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', undefined))
afterEach(async () => {
  try { for (const close of closes.splice(0).reverse()) await close() }
  finally { vi.unstubAllEnvs() }
})

async function fixture(operation: 'start-or-steer' | 'queue-idle' = 'start-or-steer', schedule = false) {
  expect(process.env.AGENTMUX_MESSAGE_QUEUE_PATH).toBeUndefined()
  const f = await paginatedFixture([], 'legacy')
  closes.push(f.close)
  const agentSessionId = f.session.agentSessionId, run = f.session.run
  const key = { kind: 'prompt' as const, agentSessionId, expectedRun: run, submissionId: 'saved-annotation' }
  const clientCorrelation = createNativeInputCorrelation(key)
  const plan = { kind: 'native-rpc' as const, operation, protocolId: 'input-protocol',
    actorId: 'original-actor', threadId: source.nativeSessionId, sourceId: nativeInputSourceId(source), clientCorrelation }
  const note = schedule ? formatAmuxTriggerNote('heartbeat', 'Original heartbeat guidance.') : undefined
  const prompt = composeAgentPrompt(text, note).text
  const admission: NonNullable<AgentPromptSubmissionRecord['admission']> = {
    inputKey: key, submissionId: key.submissionId, operationId: key.submissionId, acknowledged: true, transport: 'native',
    native: operation === 'queue-idle' ? { plan, outcome: 'admitted', queuedSubmissionId: 'original-queue-entry' } : { plan, outcome: 'admitted', turnId: turn },
    ...(schedule ? { futureIntent: { intentId: 'saved-heartbeat', occurrenceAt: f.session.createdAt } } : {}),
    intent: { run, ownerInstanceId: 'writer', prompt, plan, execution: schedule ? 'default' : 'immediate',
      admissionIntent: schedule ? { kind: 'exact-condition', condition: { expectedRun: run, afterSubmissionId: null } } : { kind: 'session-conversation', expectedRun: run },
      message: { userContent: text, ...(note ? { systemContext: note } : { authorHuman: true }) } }
  }
  const next = { ...f.session, promptCompletionAdmission: admission }
  await f.store.compareAndSwap(f.session, next)
  Object.assign(f.session, next)
  const captured: AgentTimelineItem = { id: 'saved-input', agentSessionId, kind: 'user_message', source: 'user', publicContent: 'confirmed',
    authorHuman: true, title: 'User input', content: text, inputRef: key, status: 'complete', createdAt: next.createdAt, updatedAt: next.createdAt }
  if (!schedule) await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: captured })
  const response = { type: 'response_item', payload: { type: 'message', role: 'user', id: 'native-user', content: [{ type: 'input_text', text: prompt }],
    internal_chat_message_metadata_passthrough: { turn_id: turn, content_item_kinds: ['user.text'], content_item_metadata: [{ provenance: { type: 'user' } }] } } }
  const observed = { type: 'event_msg', payload: { type: 'user_message', client_id: clientCorrelation, message: prompt,
    images: [], local_images: [], audio: [], local_audio: [], text_elements: [] } }
  const ref = { hostId: 'local', agentSessionId }
  const read = async () => {
    const page = await settledConversationOpening(input => f.client.readAgentConversation(input), { ...ref, limit: 30 })
    const value = consumeConversationWindowPage(page)
    if (value.kind !== 'complete') throw Error('Expected one complete window')
    return { units: value.snapshot.units, page, snapshot: value.snapshot }
  }
  return { ...f, key, admission, response, observed, captured, ref, read }
}

it('keeps a legacy heartbeat in one Schedule event when the provider observation arrives after the body', async () => {
  const f = await fixture('queue-idle', true)
  await appendFile(f.transcriptPath, jsonl([f.response]))
  const before = await f.read()
  expect(projectConversationWindow(before.snapshot).inputs).toMatchObject([{ content: f.admission.intent!.prompt }])
  expect(projectConversationWindow(before.snapshot).inputs[0]?.declaredTrigger).toBeUndefined()
  await appendFile(f.transcriptPath, jsonl([f.observed]))
  const changes = await f.client.readConversationChanges({ ...f.ref, checkpoint: before.page.window.checkpoint, view: before.page.window.view!, limit: 30 })
  const read = consumeConversationWindowPage(changes)
  if (read.kind !== 'complete') throw Error('Expected the updated Schedule event')
  for (const snapshot of [read.snapshot, (await f.read()).snapshot]) {
    const projection = projectConversationWindow(snapshot)
    expect(projection.inputs).toMatchObject([{ declaredTrigger: 'heartbeat', rawId: f.response.payload.id,
      content: f.admission.intent!.prompt, author: { kind: 'unknown' } }])
    expect(projection.inputs[0]?.records).toHaveLength(2)
    expect(projection.inputs[0]?.event.id).toBe(before.units.find(unit => unit.event.role === 'message')?.event.id)
  }
})
it.each(['start-or-steer', 'queue-idle'] as const)('joins legacy user speech admitted by %s without changing the originals', async operation => {
  const f = await fixture(operation)
  await appendFile(f.transcriptPath, jsonl([f.response, f.observed]))
  const { units, page } = await f.read(), speech = units.filter(unit => unit.event.role === 'message')
  expect(speech).toHaveLength(1)
  const unit = speech[0]!
  expect(unit.records).toHaveLength(3)
  expect(unit.records.find(record => record.id === unit.event.anchorId)?.reference?.source.recordId).toBe(f.response.payload.id)
  expect(unit.records.find(record => record.original.kind === 'captured')?.original.item).toEqual(f.captured)
  const witness = unit.records.find(record => record.original.kind === 'native' && record.original.item.kind === 'activity')
  expect(witness?.original.item).toMatchObject({ conversation: { adoptedInput: { key: f.key }, sameEvent: { ...f.ref, source: { ...source, recordId: f.response.payload.id } } } })
  expect(unit.event.author).toEqual({ kind: 'human' })
  const value = consumeConversationWindowPage(page)
  if (value.kind !== 'complete') throw Error('Expected complete original records')
  const { inputs, originalRecords } = projectConversationWindow(value.snapshot)
  const groups = projectSessionInputs({ ...f.ref, sourceHostId: value.snapshot.sourceHostId, inputs,
    messages: originalRecords.flatMap(record => record.input ? [record.input] : []),
    mailbox: [{ kind: 'submission', key: f.key, record: null, recordedAt: 1, sequence: 1 }] })
  expect(groups).toHaveLength(1)
  expect(groups[0]).toMatchObject({ nativeAdmitted: true, author: { kind: 'human' }, mailbox: [{ key: f.key }] })
  expect(groups[0]!.messages).toHaveLength(2)
})
it.each(['foreign-client', 'provider-only-after-output', 'different-nonce', 'edited-original', 'other-turn', 'platform-context', 'different-provenance', 'attachment', 'different-content'] as const)(
  'does not associate nearby equal speech with %s evidence', async variant => {
    const f = await fixture()
    if (variant === 'foreign-client') f.observed.payload.client_id = createNativeInputCorrelation({ ...f.key, submissionId: 'another-submission' })
    if (variant === 'provider-only-after-output') f.observed.payload.client_id = 'provider-assigned-client-id'
    if (variant === 'different-nonce') f.observed.payload.client_id = createNativeInputCorrelation(f.key)
    if (variant === 'edited-original') f.observed.payload.message = f.response.payload.content[0]!.text = text + ' edited'
    if (variant === 'other-turn') Object.assign(f.observed.payload, { turn_id: 'other-turn' })
    if (variant === 'platform-context') f.response.payload.internal_chat_message_metadata_passthrough.content_item_kinds = ['runtime.context']
    if (variant === 'different-provenance') f.response.payload.internal_chat_message_metadata_passthrough.content_item_metadata[0]!.provenance.type = 'injected'
    if (variant === 'attachment') Object.assign(f.observed.payload, { images: ['attachment'] })
    if (variant === 'different-content') f.observed.payload.message = text + ' edited'
    const earlier = variant === 'provider-only-after-output' ? [interveningReply] : []
    await appendFile(f.transcriptPath, jsonl([...earlier, f.response, f.observed]))
    const { units } = await f.read()
    const messages = units.filter(unit => unit.event.role === 'message')
    expect(messages).toHaveLength(2 + earlier.length)
    expect(messages.filter(unit => unit.event.author.kind !== 'agent')).toHaveLength(2)
    if (variant === 'provider-only-after-output') expect(units.some(unit =>
      unit.records.some(record => record.reference?.source.recordId === interveningReply.payload.id))).toBe(true)
    expect(units.every(unit => unit.records.length === 1)).toBe(true)
  })

it.each(['none', 'reply', 'process'] as const)('reconciles the original prompt across change reads with intervening output=%s', async output => {
  const f = await fixture()
  const before = await f.read()
  const earlier = output === 'reply' ? [interveningReply] : output === 'process' ? [interveningTool] : []
  await appendFile(f.transcriptPath, jsonl([...earlier, f.response]))
  const interim = await f.client.readConversationChanges({ ...f.ref, checkpoint: before.page.window.checkpoint, view: before.page.window.view!, limit: 30 })
  const awaiting = consumeConversationWindowPage(interim)
  if (awaiting.kind !== 'complete') throw Error('Expected the intermediate window')
  expect(awaiting.snapshot.units.every(unit => unit.records.length === 1)).toBe(true)
  await appendFile(f.transcriptPath, jsonl([f.observed]))
  const patch = await f.client.readConversationChanges({ ...f.ref, checkpoint: interim.checkpoint, view: interim.window.view!, limit: 30 })
  const update = consumeConversationWindowPage(patch)
  if (update.kind !== 'complete') throw Error('Expected a qualified update')
  const joined = update.snapshot.units.find(unit => unit.records.some(record => record.reference?.source.recordId === f.captured.id))
  expect(joined?.records).toHaveLength(3)
  expect(joined?.records.find(record => record.id === joined.event.anchorId)?.reference?.source.recordId).toBe(f.response.payload.id)
  const full = await f.read()
  const messages = full.units.filter(unit => unit.event.role === 'message')
  expect(messages).toHaveLength(output === 'reply' ? 2 : 1)
  expect(messages.filter(unit => unit.event.author.kind !== 'agent').map(unit => unit.event.id)).toEqual([joined!.event.id])
  if (earlier.length) {
    const intervening = (units: typeof full.units) => units.find(unit => unit.records.some(record =>
      record.reference?.source.recordId === earlier[0]!.payload.id))
    const previous = intervening(awaiting.snapshot.units)
    expect(previous?.event.role).toBe(output === 'reply' ? 'message' : 'process')
    expect(intervening(update.snapshot.units)?.event.id).toBe(previous?.event.id)
    expect(intervening(full.units)?.event.id).toBe(previous?.event.id)
  }
})

it('keeps two independent submissions of identical text distinct even in one native turn', async () => {
  const f = await fixture()
  const key = { ...f.key, submissionId: 'second-submission' }
  const clientCorrelation = createNativeInputCorrelation(key)
  const plan = { ...f.admission.native.plan, clientCorrelation }
  const admission = { ...f.admission, inputKey: key, submissionId: key.submissionId, operationId: key.submissionId,
    intent: { ...f.admission.intent!, plan }, native: { ...f.admission.native, plan } }
  const next = { ...f.session, promptCompletionAdmission: admission }
  await f.store.compareAndSwap(f.session, next)
  Object.assign(f.session, next)
  const capture = { ...f.captured, id: 'another-capture', inputRef: key }
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId, item: capture })
  const second = { ...f.response, payload: { ...f.response.payload, id: 'second-native-user' } }
  await appendFile(f.transcriptPath, jsonl([f.response, f.observed, second,
    { ...f.observed, payload: { ...f.observed.payload, client_id: clientCorrelation } }]))
  const { units } = await f.read()
  const speech = units.filter(unit => unit.event.role === 'message')
  expect(speech).toHaveLength(2)
  for (const [captureId, nativeId] of [[f.captured.id, f.response.payload.id], [capture.id, second.payload.id]]) {
    const unit = speech.find(unit => unit.records.some(record => record.reference?.source.recordId === captureId))
    expect(unit?.records).toHaveLength(3)
    expect(unit?.records.find(record => record.id === unit.event.anchorId)?.reference?.source.recordId).toBe(nativeId)
  }
})

it('preserves all original messages when the same client correlation occurs in two native pairs', async () => {
  const f = await fixture()
  const second = { ...f.response, payload: { ...f.response.payload, id: 'ambiguous-native-user' } }
  await appendFile(f.transcriptPath, jsonl([f.response, f.observed, second, f.observed]))
  const { units } = await f.read()
  const messages = units.filter(unit => unit.event.role === 'message')
  expect(messages).toHaveLength(3)
  expect(messages.find(unit => unit.records.some(record => record.reference?.source.recordId === f.captured.id))?.records).toHaveLength(1)
})

it('uses the same original record when explicitly inspecting native adoption and retains ambiguous results', async () => {
  const f = await fixture()
  const journalPath = join(f.root, 'global-messages.ndjson')
  expect(f.client.agentMessageQueuePath()).toBe(journalPath)
  const queue = new DurableAgentMuxMessageQueue(journalPath)
  const saved = await queue.savePromptInput({ key: f.key, execution: 'immediate',
    admissionIntent: { kind: 'session-conversation', expectedRun: f.key.expectedRun },
    environment: { providerId: 'codex', executorId: 'codex' }, source: { kind: 'prompt', authorHuman: true, prompt: text } })
  await queue.authorizeInputDispatch(saved!.control.ref)
  const inspect = async () => (await f.client.inspectAgentInput({ key: f.key, inspectNativeAdoption: true }))?.nativeAdoption
  await appendFile(f.transcriptPath, jsonl([f.response, f.observed]))
  expect(await inspect()).toEqual({ state: 'observed', recordId: f.response.payload.id, turnId: turn })
  const second = { ...f.response, payload: { ...f.response.payload, id: 'second-original-candidate' } }
  await appendFile(f.transcriptPath, jsonl([second, f.observed]))
  expect(await inspect()).toEqual({ state: 'ambiguous' })
})
