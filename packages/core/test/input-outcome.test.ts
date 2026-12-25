import { expect, it } from 'vitest'
import { AgentMuxError } from '../src/errors.js'
import type { AgentMuxInteractionOperationReceipt } from '../src/types.js'
import { canAdoptInteractionReceipt, canResumeSavedQuestion, classifyInputFailure, interactionReceiptPhase } from '../src/input-outcome.js'

const zero = { disposition: 'not_applied', confirmedInputBytes: 0 } as const

it.each(['prompt', 'question', 'interaction'] as const)('protects the earlier %s operation across a later refusal', kind => {
  const error = kind === 'interaction'
    ? new AgentMuxError('Request closed', 'UNKNOWN_AGENT_INTERACTION', 'interaction_unclaimed', zero)
    : new AgentMuxError('Input changed', 'AGENT_PROMPT_CONDITION_CHANGED', undefined, zero)
  expect(classifyInputFailure(kind, error).phase).toBe('rejected')
  for (const previous of ['sending', 'saved', 'unknown'] as const) {
    expect(classifyInputFailure(kind, error, { previous })).toEqual({ phase: 'unknown' })
    expect(classifyInputFailure(kind, error, { previous, dispatched: false })).toEqual({ phase: 'unknown' })
  }
  expect(classifyInputFailure(kind, error, { returned: true })).toEqual({ phase: 'unknown' })
})

it('does not release a reserved response on a Provider zero-write or a settlement error', () => {
  const failure = (detail?: string, controlFailure?: typeof zero) =>
    classifyInputFailure('interaction', new AgentMuxError('Request changed', 'UNKNOWN_AGENT_INTERACTION', detail, controlFailure))
  expect(failure('interaction_unclaimed', zero)).toEqual({ phase: 'rejected' })
  expect(failure(undefined, zero)).toEqual({ phase: 'unknown' })
  expect(failure('interaction_unclaimed')).toEqual({ phase: 'unknown' })
  expect(failure()).toEqual({ phase: 'unknown' })
})

it('only releases an Enter condition on original evidence of a first refusal', () => {
  const error = new AgentMuxError('Input changed', 'AGENT_PROMPT_CONDITION_CHANGED', undefined, zero)
  expect(classifyInputFailure('prompt', error)).toEqual({ phase: 'rejected', enterRefusal: 'condition-changed' })
  expect(classifyInputFailure('prompt', { ...error })).toEqual({ phase: 'rejected' })
  expect(classifyInputFailure('question', error)).toEqual({ phase: 'rejected' })
  expect(classifyInputFailure('prompt', { code: error.code })).toEqual({ phase: 'unknown' })
})

it('requires an authoritative nonapplication fact; a stale post-admission error remains unknown', () => {
  expect(classifyInputFailure('prompt', { code: 'AGENT_PROMPT_INPUT_NOT_APPLIED', detail: 'not_applied' }).phase).toBe('unknown')
  expect(classifyInputFailure('prompt', { code: 'AGENT_INTERACTION_PENDING' }).phase).toBe('unknown')
  expect(classifyInputFailure('prompt', { code: 'AGENT_PROMPT_SUBMISSION_STATE_INVALID' }).phase).toBe('unknown')
  expect(classifyInputFailure('prompt', { code: 'AGENT_PROMPT_SUBMISSION_RECEIPT_MISMATCH' }).phase).toBe('unknown')
  expect(classifyInputFailure('prompt', { code: 'INVALID_AGENT_PROMPT' }).phase).toBe('rejected')
  expect(classifyInputFailure('interaction', { code: 'INVALID_AGENT_INTERACTION_RESPONSE' }).phase).toBe('unknown')
  expect(classifyInputFailure('prompt', { code: 'CTXMUX_input_cursor_mismatch', detail: 'not_applied' }).phase).toBe('unknown')
  expect(classifyInputFailure('interaction', { code: 'CTXMUX_input_cursor_mismatch', detail: 'not_applied' }).phase).toBe('unknown')
  expect(classifyInputFailure('prompt', { code: 'STALE_AGENT_SESSION' }).phase).toBe('unknown')
  expect(classifyInputFailure('prompt', { code: 'INVALID_AGENT_PROMPT', detail: 'unknown' }).phase).toBe('unknown')
  expect(classifyInputFailure('prompt', new Error('socket closed')).phase).toBe('unknown')
})

it.each([
  [{ code: 'AGENT_PROMPT_IMMEDIATE_UNSUPPORTED' }, 'rejected'],
  [{ code: 'AGENT_PROMPT_IMMEDIATE_UNSUPPORTED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } }, 'rejected'],
  [{ code: 'AGENT_PROMPT_IMMEDIATE_UNSUPPORTED', detail: 'unknown' }, 'unknown'],
  [{ code: 'AGENT_PROMPT_IMMEDIATE_UNSUPPORTED', controlFailure: { disposition: 'unknown', confirmedInputBytes: 0 } }, 'unknown'],
  [{ code: 'AGENT_PROMPT_IMMEDIATE_UNSUPPORTED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 3 } }, 'unknown']
])('classifies only exact unapplied immediate failures %j as %s', (error, expected) => {
  expect(classifyInputFailure('prompt', error).phase).toBe(expected)
})

it('keeps observations of the exact same operation in delivery order across stale reads and cold clients', () => {
  const run = { runId: 'run' }
  const saved: AgentMuxInteractionOperationReceipt = {
    operationId: 'op', agentSessionId: 'session', run, nativeAdoption: 'unknown', delivery: 'saved',
    expectedRequest: { kind: 'question', id: 'request', agentSessionId: 'session',
      evidence: { source: 'native-hook', observedAt: 1, run },
      questions: [{ id: 'q', prompt: 'Destination?', acceptsText: true, options: [] }] },
    response: { kind: 'question', requestId: 'request', outcome: 'answered', answers: [{ questionId: 'q', text: 'local' }] }
  }
  const input = { ...saved, expectedRun: run }
  const unknown = { ...saved, delivery: 'unknown' as const }
  const written = { ...saved, delivery: 'hook-written' as const }
  const completed = { ...written, nativeCompleted: { source: 'native-hook' as const, observedAt: 2, run } }
  expect([saved, unknown, written, completed].map(interactionReceiptPhase)).toEqual(['saved', 'unknown', 'submitted', 'completed'])
  expect(canResumeSavedQuestion(input, saved)).toBe(true)
  expect(canResumeSavedQuestion({ ...input, operationId: 'other' }, saved)).toBe(false)
  expect(canResumeSavedQuestion(input, unknown)).toBe(false)
  expect(canAdoptInteractionReceipt(null, saved)).toBe(true)
  expect(canAdoptInteractionReceipt(saved, unknown)).toBe(true)
  expect(canAdoptInteractionReceipt(unknown, saved)).toBe(false)
  expect(canAdoptInteractionReceipt(written, unknown)).toBe(false)
  expect(canAdoptInteractionReceipt(null, saved, true)).toBe(false)
  expect(canAdoptInteractionReceipt(written, completed)).toBe(true)
  expect(canAdoptInteractionReceipt(completed, written)).toBe(false)
})
