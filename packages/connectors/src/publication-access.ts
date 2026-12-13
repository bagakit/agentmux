import { conversationRecordRole, type ConversationSourceRecord, type ConversationContentRef, type ConversationUnit } from '@agentmux/core/conversation'
import type { RoomBinding } from '@agentmux/core/connections'

export type PublicationAudience = Pick<RoomBinding, 'bindingId' | 'connectionId' | 'externalConversationId' | 'scope' | 'sourceFrontier'>

/** Original message and per-part Provider purpose select sharing; bytes and presentation cannot. */
function isConversationPublicationPart(record: ConversationSourceRecord, selector: ConversationContentRef['selector'], author: ConversationUnit['event']['author']): boolean {
  const { original } = record
  if (original.kind === 'captured') {
    const item = original.item
    return selector.kind === 'captured-field' && selector.field === 'content' &&
      conversationRecordRole(record) === 'message' &&
      (item.kind === 'user_message' || item.kind === 'assistant_message') &&
      !item.a2aNotificationId && !(item.kind === 'user_message' && item.authorAgentSessionId)
  }
  const item = original.item
  if (selector.kind !== 'native-part' ||
    item.collaboration || item.conversation?.adoptedInput?.purpose === 'a2a-notification' || item.kind === 'user-message' && author.kind === 'agent') return false
  const part = item.contentParts[selector.partIndex]
  if (!part || part.contentRole === 'tool' || part.contentRole === 'reasoning') return false
  // The Provider can give a typed artifact its own public purpose while keeping the raw tool result unconfirmed.
  if (item.kind === 'activity') return part.kind === 'resource' && part.contentEligibility === 'public' && (!part.content || part.content.kind === 'text' || part.content.kind === 'resource')
  if (!['user-message', 'assistant-message'].includes(item.kind)) return false
  // Typed question/answer projections can share their ordinary content without sending the raw tool envelope.
  if (part.kind === 'tool-call') return item.questionRequest !== undefined
  if (part.kind === 'tool-result') return !!item.questionAnswers?.length
  return part.kind === 'text' || part.kind === 'resource' && (!part.content || part.content.kind === 'text' || part.content.kind === 'resource')
}

/** A captured edit cannot move a pre-consent message past the accepted cut. */
export function afterCapturedCut(record: ConversationSourceRecord, binding: PublicationAudience): boolean {
  const start = binding.sourceFrontier?.frontier.cuts.find(cut => cut.kind === 'captured')
  if (!start || record.order.kind !== 'captured-stream' || record.order.epoch !== start.epoch || record.order.firstSequence <= start.sequence) return false
  const origin = record.original.kind === 'captured' && record.original.item.inputOrigin
  return !origin || !!start.inputJournal && origin.queueId === start.inputJournal.queueId &&
    origin.incarnation === start.inputJournal.incarnation && origin.sequence > start.inputJournal.sequence
}

/** Review, resource reads and durable planning consult the same original facts.
 * Only publishable content may open a resource. A platform origin is accounted separately. */
export function publicationPartDisposition(binding: PublicationAudience, event: ConversationUnit['event'],
  record: ConversationSourceRecord, selector: ConversationContentRef['selector']):
  'publish' | 'exclude' | 'origin' | 'start-cut-unconfirmed' | 'public-content-unconfirmed' {
  const { original } = record
  const narrow = binding.scope.publication === 'future-native-user-facing'
  if (narrow && (original.kind !== 'native' || !['message', 'interaction'].includes(event.role) || event.author.kind !== 'agent')) return 'exclude'
  if (!isConversationPublicationPart(record, selector, event.author)) return 'exclude'
  if (original.kind === 'native') {
    const item = original.item
    if (item.kind === 'user-message' && item.conversation?.adoptedInput && event.author.kind === 'unknown') return 'public-content-unconfirmed'
    const part = selector.kind === 'native-part' ? original.item.contentParts[selector.partIndex] : undefined
    if (part?.contentEligibility === 'private') return 'exclude'
    if (part?.contentEligibility !== 'public') return 'public-content-unconfirmed'
    if (narrow && part.kind !== 'text' && !(part.kind === 'resource' && part.resourceType === 'text')) return 'exclude'
    return 'publish'
  }
  if (!afterCapturedCut(record, binding)) return 'start-cut-unconfirmed'
  const captured = original.item
  if (captured.contentEligibility === 'private') return 'exclude'
  if (captured.contentEligibility === 'unconfirmed' || captured.kind === 'user_message' && captured.publicContent !== 'confirmed') return 'public-content-unconfirmed'
  const external = captured.authorExternal
  if (external && external.connectionId === binding.connectionId && external.externalConversationId === binding.externalConversationId && external.bindingId === binding.bindingId) return 'origin'
  return 'publish'
}
