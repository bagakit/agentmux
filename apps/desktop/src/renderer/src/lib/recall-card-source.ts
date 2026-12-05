import { CONVERSATION_MAX_READ_BYTES, conversationRecordId } from '@agentmux/core/conversation'
import { readTemporaryConversation } from '@agentmux/client-ui/read-conversation-frame'
import type { RecallCard } from '@agentmux/core/notebook-observation'
import { noteBlocksFromMessageMarkdown } from '@agentmux/client-ui/note/note-document'
import { noteContentSchema } from '@agentmux/client-ui/note/note-content-schema'
import { noteSemanticText } from '@agentmux/client-ui/note/note-wikilinks'
import { api } from './api'

/** Capture only the selected record's visible text slots. Other material remains at its source. */
export async function readRecallSource(card: RecallCard): Promise<{ text: string; partial: boolean } | null> {
  const scope = { hostId: card.routeHostId, agentSessionId: card.reference.agentSessionId }
  const request = { ...scope, record: card.reference, limit: 100, maxBytes: CONVERSATION_MAX_READ_BYTES }
  const id = conversationRecordId(card.reference)
  try {
    const snapshot = await readTemporaryConversation(api.conversation, request)
    const unit = snapshot.units.find(candidate => candidate.records.some(record => record.id === id))
    const source = unit?.records.find(record => record.id === id)?.original
    if (unit?.event.role !== 'message' || !source || source.kind === 'deferred') return null
    const slots = unit.event.content.filter(slot => slot.recordId === id && slot.placement === 'body')
    const parts = slots.flatMap(({ selector }) => {
      if (source.kind === 'native' && selector.kind === 'native-part') {
        const part = source.item.contentParts[selector.partIndex]
        return part?.kind === 'text' && !part.contentRole ? [part.text] : []
      }
      if (source.kind === 'captured' && selector.kind === 'captured-field' && selector.field === 'content' &&
        typeof source.item.content === 'string') return [source.item.content]
      return []
    })
    const text = parts.join('\n\n')
    return text.trim() ? { text, partial: parts.length !== slots.length } : null
  } catch {
    // The caller presents a link-only result and keeps the exact source reference.
    return null
  }
}

/** Use readable text for an automatic title. Explicit reading point names remain verbatim. */
export function recallSourceTitle(text: string) {
  const line = text.split(/\r?\n/u).map(value => value.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim()).find(Boolean)
  const first = line && noteBlocksFromMessageMarkdown(line)?.[0]
  return first && noteSemanticText(noteContentSchema.nodeFromJSON(first), ' ').trim() || line
}
