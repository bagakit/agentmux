import { capturedSystemContextId, savedConversationNotificationOrigin, type ConversationItemRef } from './conversation.js'
import type { ConversationFrontier } from './conversation-changes.js'
import type { ConversationReaderPort } from './conversation-reader.js'
import { conversationRecordId, conversationValuesEqual, type ConversationEvent, type ConversationSourceRecord } from './conversation-stream.js'
import type { AgentTimelineItem } from './types.js'

type OriginalUnit = { event: ConversationEvent; records: readonly Pick<ConversationSourceRecord, 'revision'>[] }

/** A readable saved notice can precede native adoption by many physical pages.
 * Reuse only affirmative proof at the exact retained cut and native revision. */
export async function readConversationNoticeOrigins(rows: readonly ConversationSourceRecord[], frontier: ConversationFrontier,
  port: ConversationReaderPort, previous: ConversationFrontier | undefined, retained: ReadonlyMap<string, OriginalUnit>) {
  const origins = new Map<string, ConversationItemRef>()
  const cut = frontier.cuts.find(row => row.kind === 'captured')
  if (!cut) return origins
  const before = previous?.cuts.find(row => row.kind === 'captured')
  const sameCut = before?.epoch === cut.epoch && before.sequence === cut.sequence
  const originals = new Map<string, AgentTimelineItem | undefined>()
  let loaded: Set<string> | undefined
  for (const row of rows) {
    if (row.original.kind !== 'native' || !row.reference) continue
    const adopted = row.original.item.conversation?.adoptedInput
    if (adopted?.purpose !== 'a2a-notification' || adopted.key.kind !== 'prompt') continue
    const id = capturedSystemContextId(adopted.key.submissionId)
    loaded ??= new Set(rows.flatMap(value => value.original.kind === 'captured' ? [value.original.item.id] : []))
    if (loaded.has(id)) continue
    const target = row.original.item.conversation?.sameEvent
    const unit = sameCut ? retained.get(target ? conversationRecordId(target) : row.id) : undefined
    const confirmed = unit?.records[unit.event.recordIds.indexOf(row.id)]?.revision === row.revision &&
      savedConversationNotificationOrigin(unit.event, row.reference, adopted.key.submissionId)
    if (confirmed) { origins.set(row.id, confirmed); continue }
    if (!originals.has(id)) {
      let item: AgentTimelineItem | undefined
      try {
        const query = { epoch: cut.epoch, throughSequence: cut.sequence, recordId: id, limit: 1 }
        const page = await (port.capturedRecord ?? port.captured)(query)
        if (page?.agentSessionId === frontier.agentSessionId && page.stream.epoch === cut.epoch && page.stream.sequence === cut.sequence) {
          const record = page.records[0]
          if (record && 'item' in record) item = record.item ?? undefined
        }
      } catch {
        // A failed optional proof leaves the full native notice in place.
        port.signal?.throwIfAborted()
      }
      originals.set(id, item)
    }
    const item = originals.get(id), parts = row.original.item.contentParts
    if (item?.id === id && item.agentSessionId === frontier.agentSessionId && item.kind === 'system_message' && item.source === 'agentmux' &&
      item.a2aNotificationId === adopted.key.submissionId && conversationValuesEqual(item.inputRef, adopted.key) &&
      parts.length === 1 && parts[0]?.kind === 'text' && item.content === parts[0].text) {
      origins.set(row.id, { hostId: frontier.hostId, agentSessionId: frontier.agentSessionId, source: { kind: 'captured', recordId: id } })
    }
  }
  return origins
}
