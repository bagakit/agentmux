import type { AgentMuxQuestionAnswer, AgentMuxQuestionRequest } from '@agentmux/core'

export type AttentionQuestionDraftOwner = {
  hostId: string
  agentSessionId: string
  runId: string
  request: AgentMuxQuestionRequest
}

export type AttentionQuestionDraft = {
  answers: AgentMuxQuestionAnswer[]
  changedVersion: boolean
}

export function attentionQuestionDraftAddress(owner: AttentionQuestionDraftOwner) {
  const { hostId, agentSessionId, runId, request } = owner
  const evidence = request?.evidence
  if (request?.kind !== 'question' || request.agentSessionId !== agentSessionId || evidence?.run?.runId !== runId ||
      !['acp', 'native-rpc', 'native-hook'].includes(evidence.source) || !Array.isArray(request.questions) ||
      request.questions.length < 2 || ![hostId, agentSessionId, runId, request.id].every(id => typeof id === 'string' && id.length > 0)) {
    throw new Error('An exact original native question is required to restore this draft.')
  }
  const original = JSON.stringify([hostId, agentSessionId, runId, request.id, request.nativeToolCallId ?? null, evidence.source,
    evidence.hookReceiptId ?? null, evidence.acpAdapterId ?? null, evidence.acpSessionId ?? null, evidence.acpBindingId ?? null,
    evidence.nativeProtocolId ?? null, evidence.nativeSessionId ?? null, evidence.nativeActorId ?? null])
  const version = JSON.stringify([request.canDecline === true, request.questions.map(question => [
    question.id, question.prompt, question.title ?? null, question.acceptsText === true, question.textInitialValue ?? null,
    question.textPlaceholder ?? null, question.options.map(option => [option.id, option.label, option.description ?? null])
  ])])
  return { original, version }
}

/** A partial form may contain empty text and need not contain every question. */
export function validateAttentionQuestionAnswers(owner: AttentionQuestionDraftOwner, value: unknown): AgentMuxQuestionAnswer[] {
  if (!Array.isArray(value)) throw new Error('The original question draft could not be read.')
  const questions = new Map(owner.request.questions.map(question => [question.id, question]))
  const seen = new Set<string>()
  return value.map(answer => {
    const question = questions.get(answer?.questionId)
    if (question && !seen.has(question.id)) {
      seen.add(question.id)
      if (question.acceptsText && typeof answer.text === 'string' && answer.optionId === undefined) {
        return { questionId: question.id, text: answer.text }
      }
      if (answer.text === undefined && typeof answer.optionId === 'string' && question.options.some(option => option.id === answer.optionId)) {
        return { questionId: question.id, optionId: answer.optionId }
      }
    }
    throw new Error('The saved draft does not match the original question version. The saved text is retained.')
  })
}
