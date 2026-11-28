import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { renderAgentMuxMessageEnvelope } from '../src/agent-message-render.js'
import { projectConversationWindow, savedConversationNotificationOrigin } from '../src/conversation.js'
import { consumeConversationWindowPage, type AgentConversationReadPage, type ConversationWindowAssembly } from '../src/conversation-changes.js'
import { conversationNativeInputWitness } from '../src/conversation-stream.js'
import { createNativeInputCorrelation, nativeInputSourceId } from '../src/native-input-correlation.js'
import type { AgentPromptInputKey } from '../src/agent-prompt-condition.js'
import type { AgentPromptSubmissionRecord, AgentTimelineItem } from '../src/types.js'
import { context, jsonl, paginatedFixture, source, turn } from './helpers/codex-paginated.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'

const closes: Array<() => Promise<void>> = []
beforeEach(() => vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', undefined))
afterEach(async () => { try { for (const close of closes.splice(0)) await close() } finally { vi.unstubAllEnvs() } })

async function fixture(kind: 'direct' | 'notice') {
  const f = await paginatedFixture([], 'legacy')
  closes.push(f.close)
  expect(f.client.agentMessageQueuePath()).toBe(join(f.root, 'global-messages.ndjson'))
  const { agentSessionId, run, createdAt } = f.session, ref = { hostId: 'local', agentSessionId }
  const mid = 'original-letter', sender = 'letter-author', notice = 'incoming-batch'
  const prompt = kind === 'notice' ? '<amux>\n<a2a from="letter-author" msg-id="original-letter" read-via="message --skill" />\n</amux>' :
    renderAgentMuxMessageEnvelope({ messageId: mid, sender: { kind: 'agent-session', agentSessionId: sender }, senderSessionId: sender, body: 'An original letter.' })
  const key: AgentPromptInputKey = kind === 'notice' ? { kind: 'prompt', submissionId: notice, agentSessionId, expectedRun: run } :
    { kind: 'message', messageId: mid, agentSessionId, expectedRun: run }
  const clientCorrelation = createNativeInputCorrelation(key)
  const operation = kind === 'notice' ? 'queue-idle' : 'start-or-steer'
  const plan = { kind: 'native-rpc' as const, operation, actorId: 'actor', protocolId: 'input-protocol',
    sourceId: nativeInputSourceId(source), threadId: source.nativeSessionId, clientCorrelation } as const
  const id = kind === 'notice' ? notice : mid
  const admission: NonNullable<AgentPromptSubmissionRecord['admission']> = { inputKey: key, submissionId: id, operationId: id,
    acknowledged: true, transport: 'native', native: kind === 'notice' ? { plan, outcome: 'admitted', queuedSubmissionId: 'queued-original' } :
      { plan, outcome: 'admitted', turnId: turn }, intent: { run, ownerInstanceId: 'writer', prompt, plan, execution: 'default',
      admissionIntent: { kind: 'exact-condition', condition: { expectedRun: run, afterSubmissionId: null } },
      message: kind === 'notice' ? { systemContext: prompt, a2aNotificationId: notice } : { userContent: prompt, authorAgentSessionId: sender } } }
  const captured: AgentTimelineItem = { agentSessionId, id: kind === 'notice' ? 'system-context:' + notice : 'sent-original',
    ...(kind === 'notice' ? { kind: 'system_message', source: 'agentmux', a2aNotificationId: notice } as const :
      { kind: 'user_message', source: 'user', authorAgentSessionId: sender, publicContent: 'confirmed' } as const),
    inputRef: key, createdAt, updatedAt: createdAt, content: prompt, title: 'Saved input', status: 'complete' }
  const response = (id: string, text = prompt) => ({ type: 'response_item', payload: { type: 'message', role: 'user', id,
    content: [{ type: 'input_text', text }], internal_chat_message_metadata_passthrough: { turn_id: turn,
      content_item_kinds: ['user.text'], content_item_metadata: [{ provenance: { type: 'user' } }] } } })
  const event = { type: 'event_msg', payload: { type: 'user_message', turn_id: turn, message: prompt, client_id: clientCorrelation } }
  return { ...f, ref, sender, key, notice, captured, response, event, prompt,
    saveClaim: async () => { const next = { ...f.session, promptCompletionAdmission: admission }
      await f.store.compareAndSwap(f.session, next); Object.assign(f.session, next) },
    capture: () => f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: captured }),
    append: (...rows: unknown[]) => appendFile(f.transcriptPath, jsonl(rows)),
    open: (limit = 30) => settledConversationOpening(input => f.client.readAgentConversation(input), { ...ref, limit }),
    changes: (page: AgentConversationReadPage) => f.client.readConversationChanges({ ...ref, checkpoint: page.window.checkpoint, view: page.window.view!, limit: 30 }) }
}

function decode(page: AgentConversationReadPage) {
  const read = consumeConversationWindowPage(JSON.parse(JSON.stringify(page)))
  if (read.kind !== 'complete') throw Error('Expected the complete accepted window')
  return read.snapshot
}

async function smallPage(f: Awaited<ReturnType<typeof fixture>>, limit: number, cursor?: string) {
  let pending: ConversationWindowAssembly | undefined
  let page = await settledConversationOpening(input => f.client.readAgentConversation(input), { ...f.ref, limit, ...(cursor ? { cursor } : {}) })
  for (;;) {
    const value = consumeConversationWindowPage(JSON.parse(JSON.stringify(page)), pending)
    if (value.kind === 'complete') return { page, snapshot: value.snapshot }
    pending = value.pending
    page = await f.client.readAgentConversation({ ...f.ref, limit, cursor: page.nextCursor! })
  }
}

it.each(['direct', 'notice'] as const)('reads one legacy %s with its original role, body and physical sources on opening and live arrival', async kind => {
  const f = await fixture(kind)
  await f.saveClaim(); await f.capture()
  await f.append(context(f.prompt), f.response('original-user'))
  const before = await f.open()
  expect(decode(before).units.every(unit => unit.records.length === 1)).toBe(true)
  await f.append(f.event)
  for (const page of [await f.changes(before), await f.open()]) {
    const snapshot = decode(page), independent = snapshot.units.find(u => u.records.some(r => r.reference?.source.recordId === 'model-context-record'))
    expect(independent?.records).toHaveLength(1)
    expect(independent?.event.author.kind).toBe('unknown')
    const unit = snapshot.units.find(u => u.records.some(r => r.reference?.source.recordId === f.captured.id))!
    expect(unit.records).toHaveLength(3)
    expect(unit.event.reference).toEqual({ ...f.ref, source: { kind: 'native', ...source, recordId: 'original-user' } })
    expect(unit.event.author).toEqual(kind === 'notice' ? { kind: 'system' } : { kind: 'agent', agentSessionId: f.sender })
    expect(unit.event.role).toBe(kind === 'notice' ? 'notice' : 'message')
    expect(unit.records.find(r => r.original.kind === 'captured')?.original.item).toEqual(f.captured)
    const reading = projectConversationWindow(snapshot), rendered = reading.records.find(r => r.event?.id === unit.event.id)!
    expect(rendered.content).toBe(f.prompt)
    expect(rendered.rawId).toBe(kind === 'notice' ? f.captured.id : 'original-user')
    expect(reading.inputs.some(input => input.event.id === unit.event.id)).toBe(kind === 'direct')
  }
})

it('qualifies an original letter only after its frozen claim is readable', async () => {
  const f = await fixture('direct')
  await f.append(f.response('original-user'), f.event); await f.capture()
  const first = decode(await f.open())
  expect(first.units.filter(u => u.event.role === 'message')).toHaveLength(2)
  await f.saveClaim()
  const next = decode(await f.open())
  expect(next.units.filter(u => u.event.role === 'message')).toHaveLength(1)
  expect(next.units.find(u => u.event.role === 'message')?.records).toHaveLength(3)
})

it('retains the earlier physical candidate if a second same-token letter arrives after its claim', async () => {
  const f = await fixture('direct')
  await f.capture(); await f.append(f.response('earlier-user'), f.event)
  const before = await f.open()
  expect(decode(before).units.filter(u => u.event.role === 'message')).toHaveLength(2)
  await f.saveClaim(); await f.append(f.response('later-user'), f.event)
  for (const page of [await f.changes(before), await f.open()]) {
    const units = decode(page).units
    const submission = units.find(unit => unit.records.some(r => r.reference?.source.recordId === f.captured.id))!
    expect(submission.records).toHaveLength(1)
    expect(submission.event.diagnostics?.map(d => d.code)).toContain('CONVERSATION_INPUT_ADOPTION_AMBIGUOUS')
    expect(units.filter(unit => unit.event.role === 'message')).toHaveLength(3)
  }
})

it.each(['changed-wire', 'another-nonce', 'another-run', 'foreign-thread'] as const)('keeps an independent direct original with %s', async variant => {
  const f = await fixture('direct')
  await f.saveClaim(); await f.capture()
  const text = variant === 'changed-wire' ? f.prompt + ' edited' : f.prompt
  const response = f.response('independent-user', text)
  if (variant === 'foreign-thread') Object.assign(response.payload, { thread_id: 'another-thread' })
  const correlation = variant === 'another-nonce' ? createNativeInputCorrelation(f.key) : variant === 'another-run' ?
    createNativeInputCorrelation({ ...f.key, expectedRun: { runId: 'another-run' } }) : f.event.payload.client_id
  await f.append(response, { ...f.event, payload: { ...f.event.payload, message: text, client_id: correlation } })
  const events = decode(await f.open()).units
  expect(events.filter(u => u.event.role === 'message')).toHaveLength(2)
  expect(events.every(u => u.records.length === 1)).toBe(true)
})

it.each(['direct', 'notice'] as const)('withdraws the %s submission join when a second physical input repeats its token', async kind => {
  const f = await fixture(kind)
  await f.saveClaim(); await f.capture(); await f.append(f.response('first-user'), f.event)
  const original = await f.open()
  expect(decode(original).units).toHaveLength(1)
  await f.append(f.response('second-user'), f.event)
  const updates = [decode(await f.changes(original)), decode(await f.open())]
  let older = await smallPage(f, 1)
  expect(older.snapshot.units.some(u => u.records.length > 1)).toBe(true)
  for (let i = 0; i < 5 && older.page.nextCursor; i++) older = await smallPage(f, 1, older.page.nextCursor)
  updates.push(older.snapshot)
  for (const { units } of updates) {
    const captured = units.find(u => u.records.some(r => r.reference?.source.recordId === f.captured.id))!
    expect(captured.records).toHaveLength(1)
    expect(captured.event.author).toEqual(kind === 'notice' ? { kind: 'system' } : { kind: 'agent', agentSessionId: f.sender })
    expect(captured.event.diagnostics?.some(d => d.code === 'CONVERSATION_INPUT_ADOPTION_AMBIGUOUS')).toBe(true)
  }
})

it('keeps the saved notice locator when only its typed native pair is in the reading window', async () => {
  const f = await fixture('notice')
  await f.saveClaim(); await f.capture()
  for (let i = 0; i < 4; i++) await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.ref.agentSessionId,
    item: { id: 'other-' + i, agentSessionId: f.ref.agentSessionId, source: 'agentmux', kind: 'lifecycle',
      title: 'Trace', status: 'complete', createdAt: f.session.createdAt + i + 1, updatedAt: f.session.createdAt + i + 1 } })
  await f.append(f.response('typed-notice'), f.event)
  const { snapshot } = await smallPage(f, 2)
  const record = projectConversationWindow(snapshot).records.find(r => r.role === 'notice')!
  expect(record.records).toHaveLength(2)
  expect(record.original.kind).toBe('native')
  expect(record.author).toEqual({ kind: 'system' })
  const origin = savedConversationNotificationOrigin(record.event, { ...f.ref, source: record.source }, f.notice)
  expect(origin).toEqual({ ...f.ref, source: { kind: 'captured', recordId: f.captured.id } })
  expect(savedConversationNotificationOrigin(record.event, { ...f.ref, source: record.source }, 'other-notice')).toBeUndefined()
})

it('accepts the previous unlinked notice observation while rejecting an explicitly misaddressed native relation', async () => {
  const f = await fixture('notice')
  await f.saveClaim(); await f.capture(); await f.append(f.response('typed-notice'), f.event)
  const records = decode(await f.open()).units.flatMap(unit => unit.records)
  const observation = records.find(record => record.original.kind === 'native' && record.original.item.kind === 'activity')
  if (observation?.original.kind !== 'native') throw Error('Expected the native notice observation')
  const item = observation.original.item, proof = item.conversation!
  const { sameEvent, ...previous } = proof
  expect(sameEvent?.source.recordId).toBe('typed-notice')
  const witness = (conversation: typeof proof) => conversationNativeInputWitness({ ...observation,
    original: { kind: 'native', item: { ...item, conversation } } })
  expect(witness(previous)?.key).toEqual(f.key)
  expect(witness({ ...proof, sameEvent: { ...f.ref, source: { kind: 'native', ...source, recordId: 'different-user' } } })).toBeUndefined()
})
