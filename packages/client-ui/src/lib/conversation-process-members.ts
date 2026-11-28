import { conversationItemRef, type ConversationItemRef } from '@agentmux/core/conversation'
import type { ConversationRecord } from './conversation-records.js'

/** Accepted presentation identity and the exact original records it represents. */
export type ConversationProcessMember = { id: string; sources: readonly ConversationItemRef[] }

/** Recorded issues remain readable even while routine process headings are grouped. */
export function recordedProcessFailure(record: Pick<ConversationRecord, 'original'>): boolean {
  const original = record.original.kind === 'deferred' ? record.original.item : record.original
  if (original.kind === 'captured') return original.item.status === 'failed'
  const parts = 'parts' in original ? original.parts : original.item.contentParts
  const collaboration = 'parts' in original ? original.collaboration : original.item.collaboration
  return original.item.turnOutcome?.status === 'failed'
    || collaboration?.kind === 'operation' && collaboration.status === 'failed'
    || parts.some(part => part.kind === 'tool-result' && part.failed === true)
}

export function processMembers(records: readonly ConversationRecord[]): ConversationProcessMember[] {
  return records.map(record => {
    const originals = (record.deferred?.records ?? record.records)?.flatMap(source => source.reference ? [source.reference] : [])
    const primary = conversationItemRef(record)
    return { id: record.id, sources: originals?.length ? originals : primary ? [primary] : [] }
  })
}
