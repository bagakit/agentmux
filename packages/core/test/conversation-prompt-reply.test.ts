import { appendFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { conversationPromptReply, conversationItemRef, conversationRevision, projectConversationRecords, rereadConversationReply } from '../src/conversation.js'
import { createNativeInputCorrelation, nativeInputSourceId } from '../src/native-input-correlation.js'
import type { AgentPromptNativeResult, AgentPromptSubmissionRecord, AgentSessionHistoryItem } from '../src/types.js'
import { jsonl, paginatedFixture, source, turn, user } from './helpers/codex-paginated.js'

afterEach(() => { vi.restoreAllMocks() })

it('projects the original native prompt from a real Provider read without an inspection result', async () => {
  const f = await paginatedFixture([])
  try {
    const { agentSessionId, run } = f.session
    const key = { agentSessionId, expectedRun: run, kind: 'prompt' as const, submissionId: 'query' }
    const prompt = 'Which approach?', correlation = createNativeInputCorrelation(key)
    const plan = { kind: 'native-rpc' as const, protocolId: 'original-protocol', actorId: 'original-actor',
      sourceId: nativeInputSourceId(source), threadId: source.nativeSessionId, operation: 'start-or-steer' as const, clientCorrelation: correlation }
    const admission: NonNullable<AgentPromptSubmissionRecord['admission']> = {
      submissionId: key.submissionId, operationId: key.submissionId, inputKey: key,
      transport: 'native', acknowledged: true,
      intent: { run, ownerInstanceId: 'original-owner', prompt, plan, execution: 'immediate',
        message: { userContent: prompt, authorHuman: true }, admissionIntent: { kind: 'session-conversation', expectedRun: run } },
      native: { plan, outcome: 'admitted', turnId: turn } }
    const next = { ...f.session, promptCompletionAdmission: admission }
    await f.store.compareAndSwap(f.session, next)
    Object.assign(f.session, next)
    const request = user('question', [{ type: 'text', text: prompt }])
    request.payload.item.client_id = correlation
    const response = (id: string, turnId: string) => ({ type: 'response_item', payload: {
      type: 'message', role: 'assistant', phase: 'final_answer', id,
      internal_chat_message_metadata_passthrough: { turn_id: turnId }, content: [{ type: 'output_text', text: id }] } })
    await appendFile(f.transcriptPath, jsonl([request, response('chosen', turn), response('decoy', 'later')]))
    const historyPage = await f.client.sessionHistoryPage(agentSessionId)
    const records = projectConversationRecords({ executionHostId: 'local', agentSessionId, historyPage })
    expect(conversationPromptReply(records, key)).toMatchObject({ state: 'reply', text: 'chosen', source: { recordId: 'chosen' }, turnId: turn })
    const laterPage = records.filter(record => record.rawId === 'chosen')
    expect(conversationPromptReply(laterPage, key)).toMatchObject({ state: 'reply', text: 'chosen' })
    expect(conversationPromptReply(laterPage, key, { ...receipt, run, nativeTurnId: 'later' }).state).toBe('ambiguous')
    expect(conversationPromptReply(records, { ...key, expectedRun: { runId: 'different-run' } }).state).toBe('unknown')
    expect(conversationPromptReply(records, { ...key, attemptId: 'different-attempt' }).state).toBe('unknown')
  } finally { await f.close() }
})

const key = { agentSessionId: 'owner', expectedRun: { runId: 'run' }, kind: 'prompt' as const, submissionId: 'query' }
const receipt = { state: 'completed', run: key.expectedRun, promptSubmissionId: key.submissionId, sourceId: nativeInputSourceId(source),
  nativeSessionId: source.nativeSessionId, nativeTurnId: turn, recordId: 'end', observedAt: 1,
  correlation: { kind: 'native-ack', clientCorrelation: 'correlation' } } satisfies AgentPromptNativeResult
const reply: AgentSessionHistoryItem = { id: 'answer', kind: 'assistant-message', turnId: turn, messagePhase: 'final',
  contentParts: [{ kind: 'text', text: 'answer', contentEligibility: 'public' }] }
const project = (items: AgentSessionHistoryItem[], executionHostId = 'local') => projectConversationRecords({
  agentSessionId: key.agentSessionId, executionHostId, historyPage: { agentSessionId: key.agentSessionId, source, items, nextCursor: null }
})

it('requires the inspected native receipt and original source identity, even when record IDs collide', () => {
  const records = project([reply])
  expect(conversationPromptReply(records, key).state).toBe('unknown')
  expect(conversationPromptReply(records, key, receipt)).toMatchObject({ state: 'reply', text: 'answer' })
  expect(conversationPromptReply(project([{ ...reply, turnId: 'later' }]), key, receipt).state).toBe('unknown')
  for (const change of [{ sourceId: nativeInputSourceId({ ...source, providerId: 'other' }) },
    { run: { runId: 'other' } }, { promptSubmissionId: 'other' }, { nativeSessionId: 'other' }, { nativeTurnId: 'other' }]) {
    expect(conversationPromptReply(records, key, { ...receipt, ...change }).state).not.toBe('reply')
  }
  expect(conversationPromptReply([...records, ...project([reply], 'remote')], key, receipt).state).toBe('ambiguous')
})

it('keeps the public reading span and excludes reasoning, tools, missing eligibility and private detail', () => {
  const records = project([{ ...reply, contentParts: [
    { kind: 'text', text: 'raw answer end', readingRange: { start: 4, end: 10 }, contentEligibility: 'public' },
    { kind: 'text', text: 'legacy' }, { kind: 'text', text: 'secret', contentEligibility: 'private' },
    { kind: 'text', text: 'hidden', contentEligibility: 'unconfirmed' },
    { kind: 'text', text: 'tool detail', contentEligibility: 'public', contentRole: 'tool' },
    { kind: 'reasoning', text: 'reasoning', contentEligibility: 'public' },
    { kind: 'tool-result', output: 'tool result', contentEligibility: 'public' }
  ] }])
  expect(conversationPromptReply(records, key, receipt)).toMatchObject({ state: 'reply', text: 'answer' })
})

it('rejects another input in the same turn when only retained witnesses survive', () => {
  const request = (id: string): AgentSessionHistoryItem => ({ id, turnId: turn, kind: 'user-message', contentParts: [{ kind: 'text', text: id }],
    conversation: { nativeInput: { source, semanticItemId: id, turnId: turn, clientCorrelation: 'amux-input-v1.' + id },
      adoptedInput: { key: { ...key, submissionId: id } } } })
  const answerOnly = project([request('query'), request('second'), reply]).filter(record => record.rawId === reply.id)
  expect(conversationPromptReply(answerOnly, key).state).toBe('ambiguous')
})

it('never substitutes another final, a progress message or a failed turn', () => {
  const request: AgentSessionHistoryItem = { id: 'input', turnId: turn, kind: 'user-message', contentParts: [{ kind: 'text', text: 'request' }] }
  expect(conversationPromptReply(project([request, { ...request, id: 'steer' }, reply]), key, receipt).state).toBe('ambiguous')
  expect(conversationPromptReply(project([reply, { ...reply, id: 'second' }]), key, receipt).state).toBe('ambiguous')
  expect(conversationPromptReply(project([{ ...reply, messagePhase: 'progress', completedAt: 1 }]), key, receipt).state).toBe('no-answer')
  expect(conversationPromptReply(project([{ ...reply, turnOutcome: { status: 'interrupted' } }]), key, receipt).state).toBe('ambiguous')
  expect(conversationPromptReply(project([reply]), key, { ...receipt, state: 'failed' }).state).toBe('failed')
})

it('reopens a confirmed public reply only at its original Host, source and unchanged revision', () => {
  const records = project([reply])
  const ref = conversationItemRef(records[0]!)!
  const revision = conversationRevision([ref, 'answer'])
  expect(rereadConversationReply(records, ref, revision)).toBe('answer')
  expect(rereadConversationReply(project([reply], 'remote'), ref, revision)).toBeUndefined()
  expect(rereadConversationReply(project([{ ...reply, id: 'other' }]), ref, revision)).toBeUndefined()
  expect(rereadConversationReply(project([{ ...reply, messagePhase: 'progress' }]), ref, revision)).toBeUndefined()
  for (const part of [{ text: 'answer', contentEligibility: 'private' }, { text: 'changed', contentEligibility: 'public' }] as const) {
    const changed = project([{ ...reply, contentParts: [{ kind: 'text', ...part }] }])
    expect(rereadConversationReply(changed, ref, revision)).toBeUndefined()
  }
})
