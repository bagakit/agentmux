import { acpRecord } from '../acp/acp-process.js'
import type { AcpNativeQuestion, AcpQuestion } from '../acp/acp-questions.js'

const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0

export function readGrokAcpQuestion(method: string, params: unknown, sessionId: string): AcpNativeQuestion | undefined {
  if (method !== '_x.ai/ask_user_question' && method !== 'x.ai/ask_user_question') return undefined
  const envelope = acpRecord(params)
  const request = envelope?.method === method ? acpRecord(envelope.params) : envelope
  if (request?.sessionId !== sessionId || !text(request.toolCallId) || !['default', 'plan'].includes(String(request.mode)) ||
      !Array.isArray(request.questions) || request.questions.length === 0) return undefined
  const questions: AcpQuestion[] = []
  const questionIds = new Set<string>()
  const questionTexts = new Set<string>()
  const previews = new Map<string, Map<string, string>>()
  for (const [index, value] of request.questions.entries()) {
    const field = acpRecord(value)
    if (!text(field?.question) || field.multiSelect === true || !Array.isArray(field.options)) return undefined
    const id = text(field.id) ? field.id : `question-${index + 1}`
    if (questionIds.has(id) || questionTexts.has(field.question)) return undefined
    questionIds.add(id)
    questionTexts.add(field.question)
    const options: AcpQuestion['options'] = []
    const ids = new Set<string>()
    const labels = new Set<string>()
    const optionPreviews = new Map<string, string>()
    for (const [position, value] of field.options.entries()) {
      const option = acpRecord(value)
      if (!text(option?.label)) return undefined
      const optionId = text(option.id) ? option.id : `option-${position + 1}`
      if (ids.has(optionId) || labels.has(option.label)) return undefined
      ids.add(optionId)
      labels.add(option.label)
      options.push({ id: optionId, label: option.label,
        ...(text(option.description) ? { description: option.description } : {}) })
      if (text(option.preview)) optionPreviews.set(optionId, option.preview)
    }
    previews.set(id, optionPreviews)
    questions.push({ id, prompt: field.question, options, acceptsText: true })
  }
  const byId = new Map(questions.map(question => [question.id, question]))
  return {
    nativeToolCallId: request.toolCallId,
    questions,
    encode(decision) {
      if (decision.outcome !== 'answered') return { outcome: 'cancelled' }
      const answers = new Map<string, string[]>()
      const annotations = new Map<string, { notes?: string; preview?: string }>()
      for (const answer of decision.answers) {
        const question = byId.get(answer.questionId)
        if (!question) return undefined
        if (answer.optionId !== undefined) {
          const selection = question.options.find(option => option.id === answer.optionId)
          if (!selection) return undefined
          answers.set(question.prompt, [selection.label])
          const preview = previews.get(question.id)?.get(answer.optionId)
          if (preview) annotations.set(question.prompt, { preview })
        } else {
          if (!text(answer.text)) return undefined
          answers.set(question.prompt, ['Other'])
          annotations.set(question.prompt, { notes: answer.text })
        }
      }
      return { outcome: 'accepted', answers: Object.fromEntries(answers),
        ...(annotations.size ? { annotations: Object.fromEntries(annotations) } : {}) }
    }
  }
}

export function grokInterjection(sessionId: string, text: string,
  images: readonly { type: 'image'; data: string; mimeType: string }[]) {
  return { method: '_x.ai/interject', params: { sessionId, text, ...(images.length ? { content: images } : {}) },
    receive(result: unknown) {
      const status = acpRecord(result)?.status
      return status === 'queued' ? 'admitted' as const : status === 'rejected' ? 'not-applied' as const : 'unconfirmed' as const
    } }
}
