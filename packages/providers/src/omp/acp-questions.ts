import { acpRecord } from '../acp/acp-process.js'
import type { AcpNativeQuestion, AcpQuestion } from '../acp/acp-questions.js'

const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0

function choices(value: unknown): AcpQuestion['options'] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined
  const options: AcpQuestion['options'] = []
  const ids = new Set<string>()
  for (const entry of value) {
    const option = acpRecord(entry)
    if (!text(option?.const) || !text(option.title) || ids.has(option.const)) return undefined
    ids.add(option.const)
    options.push({ id: option.const, label: option.title, ...(text(option.description) ? { description: option.description } : {}) })
  }
  return options
}

/** OMP expresses its dialog as ACP elicitation. Never infer controls from a displayed title. */
export function readOmpAcpQuestion(method: string, params: unknown, sessionId: string): AcpNativeQuestion | undefined {
  if (method !== 'elicitation/create') return undefined
  const request = acpRecord(params)
  const schema = acpRecord(request?.requestedSchema)
  const properties = acpRecord(schema?.properties)
  if (request?.sessionId !== sessionId || request.mode !== 'form' || !text(request.message) ||
      schema?.type !== 'object' || !properties) return undefined
  const keys = Object.keys(properties)
  const required = schema.required ?? []
  if (!Array.isArray(required) || required.some(id => typeof id !== 'string' || !keys.includes(id))) return undefined

  if (keys.length === 1 && keys[0] === 'value') {
    const field = acpRecord(properties.value)
    if (!field) return undefined
    const boolean = field.type === 'boolean'
    const options = boolean ? [{ id: 'true', label: 'Yes' }, { id: 'false', label: 'No' }]
      : field.type === 'string' && Array.isArray(field.enum) ? choices(field.enum.map(id => ({ const: id, title: id })))
      : field.type === 'string' && field.oneOf !== undefined ? choices(field.oneOf) : undefined
    const acceptsText = field.type === 'string' && field.enum === undefined && field.oneOf === undefined
    if (!options && !acceptsText) return undefined
    return {
      canDecline: true,
      questions: [{ id: 'value', prompt: request.message, options: options ?? [], ...(acceptsText ? { acceptsText: true } : {}) }],
      encode: decision => {
        if (decision.outcome !== 'answered') return { action: decision.outcome === 'declined' ? 'decline' : 'cancel' }
        const [answer] = decision.answers
        if (!answer) return undefined
        return { action: 'accept', content: { value: boolean ? answer.optionId === 'true' : answer.optionId ?? answer.text } }
      }
    }
  }

  const questions: AcpQuestion[] = []
  for (const id of keys) {
    if (!/^q\d+$/u.test(id)) continue
    const field = acpRecord(properties[id])
    const other = acpRecord(properties[`${id}__other`])
    const options = field?.type === 'string' ? choices(field.oneOf) : undefined
    if (!options || !text(field?.title) || other?.type !== 'string' || other.enum !== undefined ||
        other.oneOf !== undefined || required.includes(id) || required.includes(`${id}__other`)) return undefined
    questions.push({ id, prompt: field.title, options, acceptsText: true, ...(text(field.description) ? { title: field.description } : {}) })
  }
  if (!questions.length || keys.length !== questions.length * 2) return undefined
  return {
    canDecline: true,
    questions,
    encode(decision) {
      if (decision.outcome !== 'answered') return { action: decision.outcome === 'declined' ? 'decline' : 'cancel' }
      if (decision.answers.some(answer => answer.optionId === undefined && !text(answer.text))) return undefined
      return { action: 'accept', content: Object.fromEntries(decision.answers.map(answer => answer.optionId !== undefined
        ? [answer.questionId, answer.optionId] : [`${answer.questionId}__other`, answer.text])) }
    }
  }
}
