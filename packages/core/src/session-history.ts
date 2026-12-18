import { AgentMuxError } from './errors.js'
import { normalizeTurnOutcome } from './turn-outcome.js'
import { conversationProvenanceFields } from './conversation-provenance.js'
import { isPublicReplyText, normalizeFollowUpPrompts } from './agent-follow-up-prompts.js'
import type {
  AgentProviderSessionHistoryPage,
  AgentSessionHistoryContentPart,
  AgentSessionHistoryCollaboration,
  AgentSessionHistoryItem,
  AgentSessionHistoryMetrics,
  AgentSessionHistoryTokenUsage,
  AgentSessionHistoryQuestionRequest,
  AgentSessionHistoryQuestionAnswer,
  AgentSessionHistorySource
} from './types.js'

export const SESSION_HISTORY_MAX_PAGE_BYTES = 4 * 1024 * 1024
export const SESSION_HISTORY_TIMEOUT_MS = 10_000

/**
 * A history read stops only after SESSION_HISTORY_TIMEOUT_MS without progress. The owner of a read
 * registers its signal; each completed physical read reports progress on that same signal, which
 * restarts the owner's wait. A read that keeps making progress is never cut off by elapsed time alone.
 */
const historyReadProgress = new WeakMap<AbortSignal, () => void>()
export function watchSessionHistoryProgress(signal: AbortSignal, onProgress: () => void): () => void {
  historyReadProgress.set(signal, onProgress)
  return () => { if (historyReadProgress.get(signal) === onProgress) historyReadProgress.delete(signal) }
}
export function reportSessionHistoryProgress(signal: AbortSignal): void {
  historyReadProgress.get(signal)?.()
}

function invalid(): never {
  throw new AgentMuxError('Provider returned an invalid native history page.', 'INVALID_AGENT_SESSION_HISTORY_PAGE')
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid()
  return value as Record<string, unknown>
}

function nonempty(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return invalid()
  return value
}

function optionalTime(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isSafeInteger(value) || (value as number) < 0) return invalid()
  return value as number
}

function choice<T extends string>(value: unknown, values: readonly T[]): T {
  if (typeof value !== 'string' || !values.includes(value as T)) return invalid()
  return value as T
}

export function normalizeSessionHistoryContentEligibility(value: unknown): AgentSessionHistoryContentPart['contentEligibility'] {
  return value === undefined ? undefined : choice<NonNullable<AgentSessionHistoryContentPart['contentEligibility']>>(value, ['public', 'private', 'unconfirmed'])
}
export function normalizeSessionHistoryContentRole(value: unknown): AgentSessionHistoryContentPart['contentRole'] {
  return value === undefined ? undefined : choice<NonNullable<AgentSessionHistoryContentPart['contentRole']>>(value, ['tool', 'reasoning'])
}

export function normalizeSessionHistoryBackgroundTask(item: { kind?: unknown; backgroundTask?: unknown }): Pick<AgentSessionHistoryItem, 'backgroundTask'> {
  if (item.kind !== 'activity' || !item.backgroundTask || typeof item.backgroundTask !== 'object' || Array.isArray(item.backgroundTask)) return {}
  const task = item.backgroundTask as Record<string, unknown>
  const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && !/\s|\p{Cc}/u.test(value)
  if (!id(task.taskId) || !id(task.nativeToolCallId) || task.nativeTaskRunId !== undefined && !id(task.nativeTaskRunId) ||
    task.status !== 'completed' && task.status !== 'failed' && task.status !== 'stopped' ||
    Object.keys(task).some(key => !['taskId', 'nativeTaskRunId', 'nativeToolCallId', 'status'].includes(key))) return {}
  return { backgroundTask: { taskId: task.taskId, nativeToolCallId: task.nativeToolCallId, status: task.status,
    ...(task.nativeTaskRunId === undefined ? {} : { nativeTaskRunId: task.nativeTaskRunId }) } }
}


function nativeReference(value: unknown): AgentSessionHistorySource {
  const reference = object(value)
  return { providerId: nonempty(reference.providerId), nativeSessionId: nonempty(reference.nativeSessionId) }
}

function collaboration(value: unknown): AgentSessionHistoryCollaboration {
  const record = object(value)
  if (record.kind === 'agent-activity') {
    if (record.path !== undefined && typeof record.path !== 'string') return invalid()
    return { kind: 'agent-activity',
      event: choice(record.event, ['started', 'interacted', 'interrupted', 'completed']),
      agent: nativeReference(record.agent),
      ...(record.path === undefined ? {} : { path: record.path }) }
  }
  if (record.kind !== 'operation' || !Array.isArray(record.receivers) || !Array.isArray(record.agentStates)) return invalid()
  if (record.prompt !== undefined && typeof record.prompt !== 'string') return invalid()
  return { kind: 'operation',
    ...(record.operation === undefined ? {} : { operation: choice(record.operation,
      ['spawn', 'send-input', 'send-message', 'followup', 'wait', 'resume', 'interrupt', 'close', 'list']) }),
    ...(record.status === undefined ? {} : { status: choice(record.status, ['running', 'completed', 'failed', 'interrupted']) }),
    ...(record.sender === undefined ? {} : { sender: nativeReference(record.sender) }),
    receivers: record.receivers.map(nativeReference),
    ...(record.prompt === undefined ? {} : { prompt: record.prompt }),
    agentStates: record.agentStates.map(value => {
      const agent = object(value)
      if (agent.message !== undefined && typeof agent.message !== 'string') return invalid()
      return { source: nativeReference(agent.source),
        ...(agent.state === undefined ? {} : { state: choice(agent.state,
          ['pending', 'running', 'completed', 'failed', 'interrupted', 'stopped', 'not-found']) }),
        ...(agent.message === undefined ? {} : { message: agent.message }) }
    }) }
}

/** Native message attribution is optional reading metadata, never input authority. */
function collaborationFields(value: unknown, source: AgentSessionHistorySource): Pick<AgentSessionHistoryItem, 'collaboration' | 'conversationDiagnostic'> {
  const record = object(value)
  if (record.kind !== 'message') return { collaboration: collaboration(value) }
  const invalidFields: string[] = []
  const reportedSource = record.source && typeof record.source === 'object' && !Array.isArray(record.source)
    ? record.source as Record<string, unknown> : undefined
  const sourceConfirmed = reportedSource !== undefined && reportedSource.providerId === source.providerId && reportedSource.nativeSessionId === source.nativeSessionId &&
    Object.keys(reportedSource).every(key => key === 'providerId' || key === 'nativeSessionId')
  if (!sourceConfirmed) invalidFields.push('source')
  if (Object.keys(record).some(key => !['kind', 'source', 'sender', 'recipient'].includes(key))) invalidFields.push('fields')
  const actor = (key: 'sender' | 'recipient'): string | undefined => {
    const value = record[key]
    if (value === undefined) return undefined
    if (typeof value === 'string' && value.length > 0 && value.length <= 16_384 && !/[\u0000-\u001f\u007f]/u.test(value)) return value
    invalidFields.push(key)
    return undefined
  }
  const sender = actor('sender'), recipient = actor('recipient')
  return { collaboration: { kind: 'message', source: { providerId: source.providerId, nativeSessionId: source.nativeSessionId },
    ...(sender === undefined || !sourceConfirmed ? {} : { sender }), ...(recipient === undefined || !sourceConfirmed ? {} : { recipient }) },
    ...(invalidFields.length ? { conversationDiagnostic: { code: 'NATIVE_COLLABORATION_ATTRIBUTION_UNCONFIRMED',
      message: `Optional native collaboration attribution is unknown (${invalidFields.join(', ')}). The original message remains readable.`, original: value } } : {}) }
}

function questionRequest(value: unknown): AgentSessionHistoryQuestionRequest {
  const request = object(value)
  if (request.delivery !== 'async' || !Array.isArray(request.questions) || !request.questions.length) return invalid()
  const ids = new Set<string>()
  return { delivery: 'async', questions: request.questions.map(value => {
    const question = object(value), id = nonempty(question.id)
    if (ids.has(id) || !Array.isArray(question.options) || typeof question.acceptsText !== 'boolean') return invalid()
    ids.add(id)
    const optionIds = new Set<string>()
    const options = question.options.map(value => {
      const option = object(value), id = nonempty(option.id)
      if (optionIds.has(id)) return invalid()
      optionIds.add(id)
      return { id, label: nonempty(option.label) }
    })
    if (!options.length && !question.acceptsText) return invalid()
    return { id, prompt: nonempty(question.prompt), options, acceptsText: question.acceptsText }
  }) }
}

function questionAnswers(value: unknown): AgentSessionHistoryQuestionAnswer[] {
  if (!Array.isArray(value) || !value.length) return invalid()
  return value.map(value => {
    const answer = object(value)
    if (typeof answer.answer !== 'string' || answer.prompt !== undefined && typeof answer.prompt !== 'string') return invalid()
    return { questionId: nonempty(answer.questionId), answer: answer.answer,
      ...(answer.prompt === undefined ? {} : { prompt: answer.prompt }) }
  })
}

/** Optional observations cannot take away an otherwise readable original native record. */
export function normalizeSessionHistoryMetrics(item: { metrics?: unknown; metricsDiagnostic?: unknown; turnId?: unknown }):
  Pick<AgentSessionHistoryItem, 'metrics' | 'metricsDiagnostic'> {
  const result: Pick<AgentSessionHistoryItem, 'metrics' | 'metricsDiagnostic'> = {}, invalid: string[] = []
  const optionalObject = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
  if (item.metricsDiagnostic !== undefined) {
    const diagnostic = optionalObject(item.metricsDiagnostic)
    if (typeof diagnostic?.code === 'string' && diagnostic.code.length > 0 && diagnostic.code.length <= 256 &&
      typeof diagnostic.message === 'string' && diagnostic.message.length > 0 && diagnostic.message.length <= 1024) {
      result.metricsDiagnostic = { code: diagnostic.code, message: diagnostic.message }
    } else invalid.push('diagnostic')
  }
  if (item.metrics !== undefined) {
    const value = optionalObject(item.metrics)
    if (!value || value.scope !== 'turn' && value.scope !== 'response' ||
      value.scope === 'turn' && (typeof item.turnId !== 'string' || !item.turnId)) invalid.push('scope/turn identity')
    else {
      const metrics: AgentSessionHistoryMetrics = { scope: value.scope as AgentSessionHistoryMetrics['scope'] }
      if (value.durationMs !== undefined) {
        if (typeof value.durationMs === 'number' && Number.isFinite(value.durationMs) && value.durationMs >= 0) metrics.durationMs = value.durationMs
        else invalid.push('durationMs')
      }
      if (value.usage !== undefined) {
        const counts = optionalObject(value.usage), usage: AgentSessionHistoryTokenUsage = {}
        if (!counts) invalid.push('usage')
        else for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cachedInputTokens', 'reasoningOutputTokens'] as const) {
          if (counts[key] === undefined) continue
          if (Number.isSafeInteger(counts[key]) && (counts[key] as number) >= 0) usage[key] = counts[key] as number
          else invalid.push(`usage.${key}`)
        }
        if (Object.keys(usage).length) metrics.usage = usage
      }
      // Invalid optional first-token timing must not invalidate an otherwise healthy count.
      if (value.scope === 'turn' && typeof value.timeToFirstTokenMs === 'number' &&
          Number.isSafeInteger(value.timeToFirstTokenMs) && value.timeToFirstTokenMs > 0 &&
          metrics.durationMs !== undefined && value.timeToFirstTokenMs < metrics.durationMs) {
        metrics.timeToFirstTokenMs = value.timeToFirstTokenMs
      }
      if (value.turnStart === true && value.scope === 'turn') metrics.turnStart = true
      if (value.response !== undefined) {
        const response = optionalObject(value.response)
        const label = (v: unknown): v is string => typeof v === 'string' && v.length <= 512 && !!v.trim() && !/[\u0000-\u001f\u007f]/u.test(v)
        const count = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0
        if (response && label(response.id) && count(response.outputTokens)) {
          const { inputTokens, cachedInputTokens, outputTokens, generationMs } = response
          metrics.response = { id: response.id, outputTokens,
            ...(label(response.model) ? { model: response.model } : {}) }
          if (count(inputTokens)) {
            metrics.response.inputTokens = inputTokens
            if (count(cachedInputTokens) && cachedInputTokens <= inputTokens) metrics.response.cachedInputTokens = cachedInputTokens
          }
          if (outputTokens > 1 && typeof generationMs === 'number' && Number.isFinite(generationMs) && generationMs > 0) {
            metrics.response.generationMs = generationMs
          }
        }
      }
      if (metrics.turnStart || metrics.response || metrics.durationMs !== undefined || metrics.usage !== undefined) result.metrics = metrics
      else invalid.push('unreported values')
    }
  }
  if (invalid.length) result.metricsDiagnostic = { code: 'NATIVE_HISTORY_METRICS_UNAVAILABLE',
    message: `Optional native metrics are unknown (${invalid.join(', ')}). The original record remains readable; retry this exact source to refresh the observation.` }
  return result
}

/** Ignore only optional metrics when proving that the original record has not been rewritten. */
export function sessionHistoryWithoutMetrics<T extends { items: readonly unknown[] }>(page: T): T {
  if (!page.items.some(value => value && typeof value === 'object' && !Array.isArray(value) &&
    ((value as Record<string, unknown>).metrics !== undefined || (value as Record<string, unknown>).metricsDiagnostic !== undefined))) return page
  return { ...page, items: page.items.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    const { metrics: _metrics, metricsDiagnostic: _diagnostic, ...original } = value as Record<string, unknown>
    return original
  }) } as T
}

function withoutConversationProvenance<T extends { items: readonly unknown[] }>(page: T): T {
  if (!page.items.some(value => value && typeof value === 'object' && ((value as Record<string, unknown>).conversation !== undefined || (value as Record<string, unknown>).conversationDiagnostic !== undefined))) return page
  return { ...page, items: page.items.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    const { conversation: _conversation, conversationDiagnostic: _diagnostic, ...original } = value as Record<string, unknown>
    return original
  }) } as T
}

export function normalizeSessionHistoryPage(
  source: AgentSessionHistorySource,
  value: unknown,
  limit: number
): AgentProviderSessionHistoryPage {
  const page = object(value)
  const actualSource = object(page.source)
  if (actualSource.providerId !== source.providerId || actualSource.nativeSessionId !== source.nativeSessionId) {
    throw new AgentMuxError('Native history source does not match the main Session.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
  }
  if (!Array.isArray(page.items) || page.items.length > limit ||
    (page.nextCursor !== null && (typeof page.nextCursor !== 'string' || !page.nextCursor)) ||
    page.changesCursor !== undefined && (typeof page.changesCursor !== 'string' || !page.changesCursor || page.changesCursor.length > 16_384) ||
    page.replayCursor !== undefined && (typeof page.replayCursor !== 'string' || !page.replayCursor || page.replayCursor.length > 16_384)) return invalid()
  // Invalid optional size metadata must not prevent an otherwise valid history page from being read.
  const { sourceSizeBytes: _sourceSizeBytes, revisionedIds: _revisionedIds, ...pageBody } = page
  const originalBody = { ...pageBody, items: page.items }, originalPage = sessionHistoryWithoutMetrics(withoutConversationProvenance(originalBody))
  if (new TextEncoder().encode(JSON.stringify(originalPage)).byteLength > SESSION_HISTORY_MAX_PAGE_BYTES) {
    throw new AgentMuxError('Native history page exceeds its byte budget.', 'AGENT_SESSION_HISTORY_TOO_LARGE')
  }
  const ids = new Set<string>()
  const items: AgentSessionHistoryItem[] = page.items.map((value: unknown) => {
    const item = object(value)
    const id = nonempty(item.id)
    if (ids.has(id)) return invalid()
    ids.add(id)
    if (item.kind !== 'user-message' && item.kind !== 'assistant-message' && item.kind !== 'system-message' && item.kind !== 'activity') return invalid()
    if (!Array.isArray(item.contentParts)) return invalid()
    const contentParts: AgentSessionHistoryContentPart[] = item.contentParts.map((value: unknown) => {
      const part = object(value)
      const contentEligibility = normalizeSessionHistoryContentEligibility(part.contentEligibility)
      const contentRole = normalizeSessionHistoryContentRole(part.contentRole)
      const eligibility = { ...(contentEligibility === undefined ? {} : { contentEligibility }), ...(contentRole === undefined ? {} : { contentRole }) }
      if (part.kind === 'text' && typeof part.text === 'string') {
        const readingRange = part.readingRange === undefined ? undefined : object(part.readingRange)
        if (readingRange && (!Number.isSafeInteger(readingRange.start) || !Number.isSafeInteger(readingRange.end) ||
          (readingRange.start as number) < 0 || (readingRange.end as number) < (readingRange.start as number) ||
          (readingRange.end as number) > part.text.length ||
          readingRange.jsonString !== undefined && readingRange.jsonString !== true)) return invalid()
        return { kind: 'text', text: part.text, ...eligibility, ...(readingRange === undefined ? {} : {
          readingRange: { start: readingRange.start as number, end: readingRange.end as number,
            ...(readingRange.jsonString ? { jsonString: true as const } : {}) }
        }) }
      }
      if (part.kind === 'reasoning' && typeof part.text === 'string') {
        if (part.signature !== undefined && typeof part.signature !== 'string') return invalid()
        if (part.redacted !== undefined && typeof part.redacted !== 'boolean') return invalid()
        return {
          kind: 'reasoning',
          ...eligibility,
          text: part.text,
          ...(part.signature !== undefined ? { signature: part.signature } : {}),
          ...(part.redacted !== undefined ? { redacted: part.redacted } : {})
        }
      }
      if (part.kind === 'tool-call' || part.kind === 'tool-result') {
        const callId = part.callId === undefined ? {} : { callId: nonempty(part.callId) }
        if (part.kind === 'tool-call') {
          if (typeof part.input !== 'string') return invalid()
          return { kind: 'tool-call', name: nonempty(part.name), input: part.input, ...callId, ...eligibility }
        }
        if (typeof part.output !== 'string' || (part.failed !== undefined && typeof part.failed !== 'boolean')) return invalid()
        return { kind: 'tool-result', output: part.output, ...callId, ...eligibility,
          ...(part.name === undefined ? {} : { name: nonempty(part.name) }),
          ...(part.failed === undefined ? {} : { failed: part.failed }) }
      }
      if (part.kind !== 'resource' || !['image', 'audio', 'file', 'other', 'text'].includes(part.resourceType as string)) return invalid()
      if (part.label !== undefined && typeof part.label !== 'string') return invalid()
      const content = part.content === undefined ? undefined : object(part.content)
      if (part.resourceType === 'text' ? !content : content !== undefined) return invalid()
      if (content && (content.encoding !== 'json-utf8' || !['text', 'reasoning', 'tool-call', 'tool-result', 'resource'].includes(String(content.kind)) ||
        !Number.isSafeInteger(content.byteLength) || (content.byteLength as number) < 1 || typeof content.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(content.sha256))) return invalid()
      return { kind: 'resource', resourceType: part.resourceType as 'image' | 'audio' | 'file' | 'other' | 'text',
        reference: nonempty(part.reference), ...eligibility, ...(part.label === undefined ? {} : { label: part.label }),
        ...(content === undefined ? {} : { content: { encoding: 'json-utf8' as const,
          kind: content.kind as 'text' | 'reasoning' | 'tool-call' | 'tool-result' | 'resource', byteLength: content.byteLength as number, sha256: content.sha256 as string } }) }
    })
    if (item.title !== undefined && typeof item.title !== 'string') return invalid()
    const startedAt = optionalTime(item.startedAt)
    const completedAt = optionalTime(item.completedAt)
    if (item.messagePhase !== undefined && item.kind !== 'assistant-message') return invalid()
    if (item.collaboration !== undefined && item.kind !== 'activity') return invalid()
    if (item.questionRequest !== undefined && item.kind !== 'assistant-message') return invalid()
    if (item.questionAnswers !== undefined && item.kind !== 'user-message') return invalid()
    const questionDiagnostic = item.questionDiagnostic === undefined ? undefined : object(item.questionDiagnostic)
    if (questionDiagnostic && item.kind !== 'assistant-message' && item.kind !== 'user-message') return invalid()
    const collaborationMetadata = item.collaboration === undefined ? {} : collaborationFields(item.collaboration, source)
    const outcome = normalizeTurnOutcome(item)
    const followUpPrompts = item.followUpPrompts !== undefined && item.kind === 'assistant-message' &&
      item.messagePhase !== 'progress' && item.questionRequest === undefined &&
      (!outcome.turnOutcome || outcome.turnOutcome.status === 'completed') && contentParts.some(isPublicReplyText)
      ? normalizeFollowUpPrompts(item.followUpPrompts) : undefined
    return { id, kind: item.kind, contentParts,
      ...(item.kind === 'activity' && item.recordPurpose === 'system-event' ? { recordPurpose: 'system-event' as const } : {}),
      ...normalizeSessionHistoryBackgroundTask(item),
      ...conversationProvenanceFields(item),
      ...collaborationMetadata,
      ...normalizeSessionHistoryMetrics(item),
      ...outcome,
      ...(item.messagePhase === undefined ? {} : { messagePhase: choice(item.messagePhase, ['progress', 'final']) }),
      ...(followUpPrompts ? { followUpPrompts } : {}),
      ...(item.questionRequest === undefined ? {} : { questionRequest: questionRequest(item.questionRequest) }),
      ...(item.questionAnswers === undefined ? {} : { questionAnswers: questionAnswers(item.questionAnswers) }),
      ...(questionDiagnostic === undefined ? {} : { questionDiagnostic: {
        code: nonempty(questionDiagnostic.code), message: nonempty(questionDiagnostic.message)
      } }),
      ...(item.turnId === undefined ? {} : { turnId: nonempty(item.turnId) }),
      ...(item.title === undefined ? {} : { title: item.title }),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(completedAt === undefined ? {} : { completedAt }) }
  })
  // Keep optional observations inside the original page budget. They cannot displace content.
  if (originalPage !== originalBody) {
    let pageBytes = new TextEncoder().encode(JSON.stringify({ ...pageBody, items })).byteLength
    for (let index = items.length - 1; index >= 0 && pageBytes > SESSION_HISTORY_MAX_PAGE_BYTES; index--) {
      const item = items[index]!, { metrics: _metrics, metricsDiagnostic: _diagnostic, conversation: _conversation, conversationDiagnostic: _conversationDiagnostic, ...original } = item
      pageBytes -= new TextEncoder().encode(JSON.stringify(item)).byteLength - new TextEncoder().encode(JSON.stringify(original)).byteLength
      items[index] = original
      if (_conversation || _conversationDiagnostic) console.warn('Optional native conversation provenance did not fit the page budget; original record retained.', { source, recordId: item.id })
      if (_metrics || _diagnostic) console.warn('Optional native history metrics did not fit the page budget; original record retained.', { source, recordId: item.id })
    }
  }
  return { source: { ...source }, items, nextCursor: page.nextCursor as string | null,
    ...(page.changesCursor === undefined ? {} : { changesCursor: page.changesCursor as string }),
    ...(page.replayCursor === undefined ? {} : { replayCursor: page.replayCursor as string }),
    ...(page.supplementalRecords && typeof page.supplementalRecords === 'object' ? {
      supplementalRecords: Object.fromEntries(Object.entries(page.supplementalRecords).filter(([id, token]) =>
        ids.has(id) && typeof token === 'string' && token.length > 0 && token.length <= 512)) as Record<string, string>
    } : {}),
    ...(Number.isSafeInteger(page.sourceSizeBytes) && (page.sourceSizeBytes as number) >= 0
      ? { sourceSizeBytes: page.sourceSizeBytes as number } : {}) }
}

export * from './session-user-messages.js'
