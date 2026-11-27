import { appendFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { consumeConversationWindowPage } from '../src/conversation-changes.js'
import { conversationNativeInputWitness } from '../src/conversation-stream.js'
import { confirmNativeInputAdoption } from '../src/native-input-adoption.js'
import { createNativeInputCorrelation, nativeInputSourceId } from '../src/native-input-correlation.js'
import type { AgentPromptSubmissionRecord } from '../src/types.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'
import { context, jsonl, paginatedFixture, source, turn } from './helpers/codex-paginated.js'

const wire = '<amux>\n<a2a from="peer" msg-id="first" read-via="message --skill" />\n<a2a from="peer" msg-id="second" read-via="message --skill" />\n</amux>'
const openedTurn = { type: 'turn_context', payload: { turn_id: turn } }
const closes: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of closes.splice(0)) await close(); vi.restoreAllMocks() })

async function openNotice() {
  const f = await paginatedFixture([], 'legacy')
  closes.push(f.close)
  const { agentSessionId, run } = f.session
  const key = { kind: 'prompt' as const, agentSessionId, expectedRun: run, submissionId: 'batch-notice' }
  const clientCorrelation = createNativeInputCorrelation(key)
  const plan = { kind: 'native-rpc' as const, operation: 'queue-idle' as const, actorId: 'sender',
    protocolId: 'input-protocol', threadId: source.nativeSessionId, sourceId: nativeInputSourceId(source), clientCorrelation }
  const admission: NonNullable<AgentPromptSubmissionRecord['admission']> = {
    inputKey: key, submissionId: key.submissionId, operationId: key.submissionId, acknowledged: true, transport: 'native',
    native: { plan, outcome: 'admitted', queuedSubmissionId: 'queued-original' },
    intent: { run, ownerInstanceId: 'writer', prompt: wire, plan, execution: 'default',
      admissionIntent: { kind: 'exact-condition', condition: { expectedRun: run, afterSubmissionId: null } },
      message: { a2aNotificationId: key.submissionId, systemContext: wire } }
  }
  const next = { ...f.session, promptCompletionAdmission: admission }
  await f.store.compareAndSwap(f.session, next)
  Object.assign(f.session, next)
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
    id: 'system-context:' + key.submissionId, agentSessionId, kind: 'system_message', source: 'agentmux', status: 'complete',
    title: 'Platform notification', content: wire, a2aNotificationId: key.submissionId, inputRef: key,
    createdAt: next.createdAt, updatedAt: next.updatedAt
  } })
  return { ...f, key, admission, plan, event: { type: 'event_msg', payload: { type: 'user_message', message: wire, client_id: clientCorrelation } } }
}

it('joins a legacy input event to its exact Inbox notice and keeps the model-context record independent', async () => {
  const f = await openNotice(), ref = { hostId: 'local', agentSessionId: f.key.agentSessionId }
  await appendFile(f.transcriptPath, jsonl([openedTurn, context(wire), f.event]))
  const history = await f.client.sessionHistoryPage(f.key.agentSessionId, { limit: 30 })
  expect(history.items.find(item => item.kind === 'activity')?.conversation?.nativeInput).toMatchObject({ clientCorrelation: f.event.payload.client_id, turnId: turn })
  const page = await settledConversationOpening(input => f.client.readAgentConversation(input), { ...ref, limit: 30, processDetails: 'deferred' })
  const result = consumeConversationWindowPage(page)
  expect(result.kind).toBe('complete')
  if (result.kind !== 'complete') throw Error('Expected one complete window')
  const events = result.snapshot.units
  const notices = events.filter(unit => unit.event.role === 'notice')
  expect(notices).toHaveLength(1)
  expect(notices[0]!.event.author).toEqual({ kind: 'system' })
  expect(notices[0]!.records).toHaveLength(2)
  const native = notices[0]!.records.find(record => record.original.kind === 'native')
  expect(native?.original.item).toMatchObject({ kind: 'activity', turnId: turn, conversation: { adoptedInput: { key: f.key, purpose: 'a2a-notification' } } })
  if (native?.original.kind !== 'native') throw Error('Expected the original native event')
  const item = native.original.item
  const relabeled = { ...item, conversation: { ...item.conversation, adoptedInput: { key: f.key } } }
  expect(conversationNativeInputWitness({ ...native, original: { kind: 'native', item: relabeled } })).toBeUndefined()
  const independent = events.find(unit => unit.records.some(record => record.reference?.source.recordId === 'model-context-record'))
  expect(independent?.event.author.kind).toBe('unknown')
  expect(independent?.records).toHaveLength(1)
})

it('keeps edited or misaddressed events independent and never borrows another turn across a boundary', async () => {
  const f = await openNotice()
  const conflicting = { ...context(wire), payload: { ...context(wire).payload, id: 'foreign-model-context', turn_id: 'other-turn' } }
  await appendFile(f.transcriptPath, jsonl([openedTurn, conflicting, f.event, openedTurn, context(wire),
    { ...f.event, payload: { ...f.event.payload, images: ['image'] } },
    { ...f.event, payload: { ...f.event.payload, turn_id: turn, thread_id: 'another-thread' } },
    { ...f.event, payload: { ...f.event.payload, turn_id: turn, message: 'user edited note' } }]))
  const page = await f.client.sessionHistoryPage(f.key.agentSessionId, { limit: 30 })
  const inputs = page.items.filter(item => item.title === 'user_message' || item.kind === 'activity')
  expect(inputs).toHaveLength(4)
  expect(inputs.filter(item => item.conversation?.nativeInput)).toHaveLength(1)
  const view = await settledConversationOpening(input => f.client.readAgentConversation(input), { hostId: 'local', agentSessionId: f.key.agentSessionId, limit: 30 })
  const result = consumeConversationWindowPage(view)
  expect(result.kind).toBe('complete')
  if (result.kind !== 'complete') throw Error('Expected one complete window')
  const notice = result.snapshot.units.filter(unit => unit.event.role === 'notice')
  expect(notice).toHaveLength(1)
  expect(notice[0]!.records).toHaveLength(1)
})

it('never qualifies a native activity as an authored message on a conversation-addressed input', async () => {
  const f = await openNotice()
  await appendFile(f.transcriptPath, jsonl([openedTurn, context(wire), f.event]))
  const history = await f.client.sessionHistoryPage(f.key.agentSessionId)
  const activity = history.items.find(item => item.kind === 'activity')!
  expect(activity.conversation?.nativeInput?.turnId).toBe(turn)
  const plan = { ...f.plan, operation: 'start-or-steer' as const }
  const admission = { ...f.admission, native: { plan, outcome: 'admitted' as const, turnId: turn },
    intent: { ...f.admission.intent!, plan, message: { userContent: wire, authorHuman: true as const }, execution: 'immediate' as const,
      admissionIntent: { kind: 'native-conversation' as const, source, expectedRun: f.key.expectedRun } } }
  const checked = await confirmNativeInputAdoption(activity, { hostId: 'local', agentSessionId: f.key.agentSessionId }, source,
    async () => ({ agentSessionId: f.key.agentSessionId, run: f.key.expectedRun, admission }))
  expect(checked.conversation?.adoptedInput).toBeUndefined()
  expect(checked.kind).toBe('activity')
})
