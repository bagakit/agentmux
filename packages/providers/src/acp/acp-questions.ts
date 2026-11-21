/** One original native question callback. Its encoding stays on the owning process. */
export type AcpNativeQuestion = {
  nativeToolCallId?: string
  canDecline?: true
  questions: AcpQuestion[]
  encode(decision: AcpQuestionDecision): unknown
}

export type AcpQuestion = {
  id: string
  prompt: string
  title?: string
  options: { id: string; label: string; description?: string }[]
  acceptsText?: true
}

export type AcpQuestionAnswer = { questionId: string } & (
  { optionId: string; text?: never } | { text: string; optionId?: never }
)

export type AcpQuestionDecision = { outcome: 'cancelled' | 'declined' } | { outcome: 'answered'; answers: AcpQuestionAnswer[] }

export function readAcpQuestionDecision(value: unknown, { questions, canDecline }: AcpNativeQuestion): AcpQuestionDecision | undefined {
  if (!value || typeof value !== 'object') return undefined
  const decision = value as Partial<AcpQuestionDecision>
  if (decision.outcome === 'cancelled' || decision.outcome === 'declined' && canDecline) return { outcome: decision.outcome }
  if (decision.outcome !== 'answered' || !Array.isArray(decision.answers) || decision.answers.length !== questions.length) return undefined
  const remaining = new Map(questions.map(question => [question.id, question]))
  for (const answer of decision.answers) {
    const question = remaining.get(answer?.questionId)
    if (!question) return undefined
    const valid = answer.optionId === undefined
      ? question.acceptsText === true && typeof answer.text === 'string'
      : answer.text === undefined && question.options.some(option => option.id === answer.optionId)
    if (!valid) return undefined
    remaining.delete(question.id)
  }
  return { outcome: 'answered', answers: decision.answers }
}
