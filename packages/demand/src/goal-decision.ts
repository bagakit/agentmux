import type { Demand } from './demand-types.js'
import type { GoalPerson } from './goals.js'

/** A decision is an explicit question about the current work. It grants no execution authority. */
type DecisionQuestion = {
  basis: string
  question: string
  context: string
  options: Array<{ id: string; label: string; consequence: string }>
  recommendedId: string
}
export type GoalDecisionAction =
  | ({ kind: 'ask' } & DecisionQuestion)
  | { kind: 'answer'; decisionId: string; optionId: string }
  | { kind: 'withdraw'; decisionId: string }
export type GoalDecisionRequest = DecisionQuestion & {
  id: string
  askedAt: number
  askedBy: { hostId: string; agentSessionId: string; runtimeId: string }
  resolution?:
    | { kind: 'stale'; at: number }
    | { kind: 'withdraw'; at: number; operationId: string }
    | { kind: 'answer'; optionId: string; at: number; operationId: string; by: GoalPerson; supersededAt?: number }
}

export function pendingGoalDecision(goal: Pick<Demand, 'decisionRequests'>): GoalDecisionRequest | undefined {
  const latest = goal.decisionRequests?.at(-1)
  return latest?.resolution ? undefined : latest
}

function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k)))
    throw new Error('Invalid Goal decision fields.')
  return value as Record<string, unknown>
}
function text(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error(`A Goal decision needs a non-empty ${name}.`)
  return value
}
function time(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error('Invalid Goal decision time.')
  return value
}
const questionFields = ['basis', 'question', 'context', 'options', 'recommendedId']
function parseQuestion(p: Record<string, unknown>): DecisionQuestion {
  if (!Array.isArray(p.options) || p.options.length < 2) throw new Error('Give at least two choices and their consequences.')
  const options = p.options.map(entry => {
    const o = object(entry, ['id', 'label', 'consequence'])
    return { id: text(o.id, 'option ID'), label: text(o.label, 'option label'), consequence: text(o.consequence, 'consequence') }
  })
  const ids = new Set(options.map(o => o.id)), recommendedId = text(p.recommendedId, 'recommended option ID')
  if (ids.size !== options.length || new Set(options.map(o => o.label.trim())).size !== options.length || !ids.has(recommendedId))
    throw new Error('Give distinct option IDs and labels, and recommend one of those choices.')
  return { basis: text(p.basis, 'basis'), question: text(p.question, 'question'), context: text(p.context, 'context'), options, recommendedId }
}

export function parseGoalDecisionAction(value: unknown): GoalDecisionAction {
  const kind = (value as { kind?: unknown } | null)?.kind
  if (kind === 'ask') return { kind, ...parseQuestion(object(value, ['kind', ...questionFields])) }
  if (kind === 'answer' || kind === 'withdraw') {
    const p = object(value, kind === 'answer' ? ['kind', 'decisionId', 'optionId'] : ['kind', 'decisionId'])
    const decisionId = text(p.decisionId, 'decision ID')
    return kind === 'answer' ? { kind, decisionId, optionId: text(p.optionId, 'option ID') } : { kind, decisionId }
  }
  throw new Error('Expected a Goal decision ask, answer or withdraw action.')
}

function parseResolution(value: unknown, question: DecisionQuestion): NonNullable<GoalDecisionRequest['resolution']> {
  const kind = (value as { kind?: unknown } | null)?.kind
  if (kind === 'stale') return { kind, at: time(object(value, ['kind', 'at']).at) }
  if (kind === 'withdraw') {
    const p = object(value, ['kind', 'at', 'operationId'])
    return { kind, at: time(p.at), operationId: text(p.operationId, 'operation ID') }
  }
  const p = object(value, ['kind', 'at', 'operationId', 'optionId', 'by', 'supersededAt'])
  const by = object(p.by, ['kind', 'id']), optionId = text(p.optionId, 'option ID')
  if (kind !== 'answer' || by.kind !== 'user' && by.kind !== 'device' || !question.options.some(o => o.id === optionId))
    throw new Error('Only a person or device can choose one of the original options.')
  return { kind, optionId, at: time(p.at), operationId: text(p.operationId, 'operation ID'), by: { kind: by.kind, id: text(by.id, 'author') },
    ...(p.supersededAt === undefined ? {} : { supersededAt: time(p.supersededAt) }) }
}

export function parseGoalDecisionRequests(value: unknown): GoalDecisionRequest[] {
  if (!Array.isArray(value)) throw new Error('Expected original Goal decision records.')
  const operations = new Set<string>()
  return value.map((entry, index) => {
    const p = object(entry, [...questionFields, 'id', 'askedAt', 'askedBy', 'resolution'])
    const id = text(p.id, 'operation ID'), by = object(p.askedBy, ['hostId', 'agentSessionId', 'runtimeId'])
    const askedBy = { hostId: text(by.hostId, 'Host'), agentSessionId: text(by.agentSessionId, 'Supervisor'), runtimeId: text(by.runtimeId, 'Runtime') }
    const askedAt = time(p.askedAt), question = parseQuestion(p)
    const resolution = p.resolution === undefined ? undefined : parseResolution(p.resolution, question)
    if (!resolution && index !== value.length - 1 || resolution && (resolution.at < askedAt ||
      resolution.kind === 'answer' && resolution.supersededAt !== undefined && resolution.supersededAt < resolution.at))
      throw new Error('Invalid Goal decision history.')
    for (const op of resolution && resolution.kind !== 'stale' ? [id, resolution.operationId] : [id]) {
      if (operations.has(op)) throw new Error('Duplicate Goal decision operation.')
      operations.add(op)
    }
    return { id, ...question, askedAt, askedBy, ...(resolution ? { resolution } : {}) }
  })
}

/** A summary carries the latest question and only that answer's notice. Full history stays in inspect. */
type DecisionFacts = Pick<Demand, 'decisionRequests' | 'patrols'>
export function latestGoalDecisionFacts({ decisionRequests, patrols }: DecisionFacts): DecisionFacts {
  const resolution = decisionRequests?.at(-1)?.resolution
  const answerId = resolution?.kind === 'answer' ? resolution.operationId : undefined
  return {
    ...(decisionRequests ? { decisionRequests: decisionRequests.slice(-1) } : {}),
    ...(patrols ? { patrols: decisionRequests ? patrols.filter(p => p.purpose !== 'decision' || p.operationId === answerId) : patrols } : {})
  }
}

export function goalDecisionNoticeContext(goalId: string, decisionId: string, optionId: string, operationId: string) {
  return JSON.stringify({ goalId, decisionId, optionId, operationId })
}

/** Durable notices must refer to exactly one real user choice and its original recipient. */
export function assertGoalDecisionNotices(goal: DecisionFacts & Pick<Demand, 'id'>): void {
  const notices = goal.patrols?.filter(p => p.purpose === 'decision')
  if (!goal.decisionRequests && !notices?.length) return
  const byOperation = new Map(notices?.map(p => [p.operationId, p]))
  for (const question of goal.decisionRequests ?? []) {
    const answer = question.resolution
    if (answer?.kind !== 'answer') continue
    const notice = byOperation.get(answer.operationId)
    if (!notice || notice.requestedBy.id !== answer.by.id || notice.requestedBy.kind !== answer.by.kind || notice.requestedAt !== answer.at ||
        notice.supervisorAgentSessionId !== question.askedBy.agentSessionId || notice.recipientHostId !== question.askedBy.hostId ||
        notice.attempts.some(a => a.target.runtimeId !== question.askedBy.runtimeId) ||
        notice.context !== goalDecisionNoticeContext(goal.id, question.id, answer.optionId, answer.operationId))
      throw new Error('A Goal decision notice does not match its original answer.')
    byOperation.delete(answer.operationId)
  }
  if (byOperation.size) throw new Error('A Goal decision notice has no original answer.')
}
