import { AgentMuxError, type AgentPromptInputKey } from '@agentmux/core'
import { isCompleteConversationRecord } from '@agentmux/core/conversation'
import { afterCapturedCut, publicationPartDisposition, type PublicationAudience } from './publication-access.js'
import { conversationRecordAuthor, conversationRecordId, conversationInputKey, type ConversationCheckpoint, type ConversationContentRef, type ConversationUnit } from '@agentmux/core/conversation'
import type { FailurePublicationPayload } from './publication-store.js'
import type { PublicationImage, PublicationFile, PublicationMarkdown, ResolvedPublicationPart } from './publication-resource.js'
import type { ConnectionDeliveryGap, ConnectionDeliveryRelay, ConnectionOriginRepresentation } from '@agentmux/core/connections'

export type PublicationContentPlan = {
  text: string
  failure?: FailurePublicationPayload
  pieces: Array<{ part: ConversationContentRef; text: string; image?: PublicationImage; file?: PublicationFile; segments?: PublicationMarkdown['segments']; contentEligibility?: 'public'; purpose?: 'conversation'; relay?: ConnectionDeliveryRelay['sources'][number]; publicInputKey?: AgentPromptInputKey }>
  relay?: ConnectionDeliveryRelay
  phase?: 'progress' | 'final'
  quietIngressId?: string
  inputSubmission?: import('@agentmux/core').AgentInputSubmissionObservation
  gaps: ConnectionDeliveryGap[]
  origins: ConnectionOriginRepresentation[]
  excluded: ConversationContentRef[]
  /** Empty supported content can withdraw a previously delivered representation; a gap cannot. */
  complete: boolean
}
export type PublicationContentOptions = {
  resolved: ReadonlyMap<string, ResolvedPublicationPart>
  origin(recordId: string): ConnectionOriginRepresentation['origin'] | undefined
  selected?: ConversationContentRef
  /** A new operation carries original typed attribution separately from authored text. */
  attributed?: boolean
  quietGroupResponse?(text: string): string | undefined
}
export const publicationPartKey = (part: Pick<ConversationContentRef, 'record' | 'selector'>) => {
  const selector = part.selector.kind === 'native-part' ? { kind: 'native-part', partIndex: part.selector.partIndex } : { kind: 'captured-field', field: part.selector.field }
  return JSON.stringify([conversationRecordId(part.record), selector])
}

/** Render only original parts admitted for this exact audience. */
export function publicationContent(unit: ConversationUnit, binding: PublicationAudience, frontier: ConversationCheckpoint, options: PublicationContentOptions): PublicationContentPlan {
  if (unit.records.some(record => !isCompleteConversationRecord(record))) throw new AgentMuxError('Publication requires complete original records; read the same checkpoint without deferred process details.', 'PUBLICATION_COMPLETE_RECORDS_REQUIRED')
  const records = new Map(unit.records.map(record => [record.id, record])), gaps: ConnectionDeliveryGap[] = [], origins: ConnectionOriginRepresentation[] = [], excluded: ConversationContentRef[] = []
  const event = { id: unit.event.id, revision: unit.event.revision }, sections: string[] = [], pieces: PublicationContentPlan['pieces'] = [], questions = new Set<string>()
  const narrow = binding.scope.publication === 'future-native-user-facing'
  let phase: 'progress' | 'final' | undefined
  let quietIngressId: string | undefined
  // Outcome qualification is independent of raw process content eligibility. Native
  // and captured witnesses in one accepted Core event produce one public summary.
  const failures = unit.records.filter(isCompleteConversationRecord).filter(record => record.original.item.turnOutcome?.status === 'failed')
  const failed = failures.find(record => record.original.kind === 'native') ?? failures[0]
  let failure: FailurePublicationPayload | undefined
  if (failed && !options.selected) {
    const outcome = failed.original.item.turnOutcome!
    if (failed.original.kind === 'captured' && !afterCapturedCut(failed, binding)) {
      gaps.push({ gapId: failed.id, event, record: failed.reference!, anchor: { record: failed.reference!, revision: failed.revision, frontier }, reason: 'start-cut-unconfirmed' })
    } else if (outcome.status === 'failed') {
      const original = outcome.failure
      failure = { kind: 'failure', turnId: original.nativeTurnId, code: original.code,
        ...(original.publicMessage ? { message: original.publicMessage } : {}), recovery: original.recovery,
        ...(original.httpStatusCode === undefined ? {} : { httpStatusCode: original.httpStatusCode }) }
    }
  }
  for (const slot of unit.event.content) {
    const record = records.get(slot.recordId)!
    const part: ConversationContentRef = { record: record.reference!, recordRevision: record.revision, selector: slot.selector }
    if (!isCompleteConversationRecord(record)) continue // Complete originals were required before planning or mutation.
    const original = record.original, key = publicationPartKey(part)
    if (options.selected && publicationPartKey(options.selected) !== key) continue
    const disposition = publicationPartDisposition(binding, unit.event, record, slot.selector)
    if (disposition === 'exclude') { excluded.push(part); continue }
    const gap = (reason: ConnectionDeliveryGap['reason']) => gaps.push({ gapId: key, event, part,
      anchor: { record: part.record, revision: part.recordRevision, frontier }, reason })
    if (disposition === 'start-cut-unconfirmed' || disposition === 'public-content-unconfirmed') { gap(disposition); continue }
    if (disposition === 'origin') {
      const origin = options.origin(record.id)
      if (origin) { origins.push({ event, part, origin }); continue }
      gap('public-content-unconfirmed'); continue
    }
    let value: string | undefined, segments: PublicationMarkdown['segments'] | undefined
    if (original.kind === 'native' && slot.selector.kind === 'native-part') {
      const raw = original.item.contentParts[slot.selector.partIndex]!, body = options.resolved.get(key) ?? raw
      const quiet = unit.event.content.length === 1 && unit.event.author.kind === 'agent' && original.item.kind === 'assistant-message' && original.item.messagePhase !== 'progress' &&
        raw.kind === 'text' && options.quietGroupResponse?.(raw.text)
      if (quiet) { quietIngressId = quiet; excluded.push(part); continue }
      if (narrow && body.kind !== 'text' && body.kind !== 'markdown' && !(body.kind === 'resource' && body.content?.kind === 'text')) { excluded.push(part); continue }
      phase ??= original.item.messagePhase
      if (body.kind === 'resource-deferred' || body.kind === 'image-unavailable' || body.kind === 'file-unavailable') { gap('resource-unavailable'); continue }
      if (body.kind === 'image') { pieces.push({ part, text: '', image: body.image, contentEligibility: 'public', purpose: 'conversation' }); continue }
      if (body.kind === 'file') { pieces.push({ part, text: '', file: body.file, contentEligibility: 'public', purpose: 'conversation' }); continue }
      switch (body.kind) {
        case 'text': value = body.text; break
        case 'markdown':
          value = body.text; segments = [...body.segments]
          if (!body.complete) gap('resource-unavailable')
          break
        case 'tool-call': case 'tool-result': break // Only the typed question/answer below is shared.
        case 'reasoning': excluded.push(part); continue
        case 'resource': gap(body.content && body.content.kind !== 'resource' ? 'resource-unavailable' : 'transport-unsupported'); continue
      }
      // Question projection describes these same original parts. Its prompt is
      // emitted once, while every option and recorded answer remains complete.
      if (!questions.has(record.id) && original.item.questionRequest) {
        questions.add(record.id)
        const suffix = original.item.questionRequest.questions.map(q => [value?.includes(q.prompt) ? '' : q.prompt,
          ...q.options.map(option => `- ${option.label}`), q.acceptsText ? 'Free text is accepted by the original request.' : '',
          'Original recorded question.'].filter(Boolean).join('\n')).join('\n\n')
        value = [value, suffix].filter(Boolean).join('\n\n')
      }
      if (!questions.has(record.id + ':answers') && original.item.questionAnswers?.length) {
        questions.add(record.id + ':answers')
        value = [value, ...original.item.questionAnswers.map(answer => `Recorded answer (${answer.questionId})${value?.includes(answer.answer) ? '' : `: ${answer.answer}`}`)].filter(Boolean).join('\n\n')
      }
      if (body.kind === 'markdown' && value && value.length > body.text.length) segments!.push({ text: value.slice(body.text.length) })
    } else if (original.kind === 'captured' && slot.selector.kind === 'captured-field') {
      const resolved = options.resolved.get(key)
      if (resolved?.kind === 'markdown') { value = resolved.text; segments = [...resolved.segments]; if (!resolved.complete) gap('resource-unavailable') }
      else value = original.item[slot.selector.field]
    }
    if (value !== undefined) {
      const author = original.kind === 'captured' && original.item.kind === 'user_message' && slot.selector.kind === 'captured-field' && slot.selector.field === 'content'
        ? conversationRecordAuthor(record, unit.event.reference!.agentSessionId) : undefined
      const source = original.kind === 'native' ? 'Original conversation' : original.item.source
      const label = options.attributed ? '' : author ? `${({ human: 'Human user', unknown: 'Unknown author', agent: 'Agent input', external: 'External user', system: 'System' } as const)[author.kind]} · via amux\n`
        : narrow || unit.event.role === 'message' && unit.event.author.kind === 'agent' && slot.placement === 'body' ? ''
        : `[${unit.event.role} · ${source} · ${unit.event.author.kind}${original.kind === 'captured' ? ` · ${original.item.status}` : ''}${unit.event.role === 'message' ? ' · via amux' : ' · read-only'}]\n`
      const text = value ? label + value : ''
      pieces.push({ part, text, ...(segments ? { segments: label ? [{ text: label }, ...segments] : segments } : {}), purpose: 'conversation', ...(original.kind === 'native' ? { contentEligibility: 'public' as const } : {}),
        ...(original.kind === 'captured' && original.item.kind === 'user_message' && conversationInputKey(record) ? { publicInputKey: original.item.inputRef! } : {}),
        ...(author && author.kind !== 'system' ? { relay: { part, author } } : {}) })
      if (text) sections.push(text)
    }
  }
  const inputs = unit.records.flatMap(record => record.original.kind === 'captured' && record.original.item.inputOrigin && record.original.item.inputSubmission && record.original.item.authorHuman === true
    ? [{ key: record.original.item.inputRef, observation: record.original.item.inputSubmission }] : [])
  const inputSubmission = inputs.length && new Set(inputs.map(value => JSON.stringify(value.key))).size === 1 ? inputs[0]!.observation : undefined
  return { text: sections.join('\n\n'), ...(failure ? { failure } : {}), pieces, ...(phase ? { phase } : {}), ...(quietIngressId ? { quietIngressId } : {}), ...(inputSubmission ? { inputSubmission } : {}), gaps, origins, excluded, complete: gaps.length === 0 }
}
