import { conversationItemRef, type ConversationItemRef } from '@agentmux/core/conversation'
import type { ConversationRecord } from './conversation-records.js'

/** Accepted presentation identity and the exact original records it represents. */
export type ConversationProcessMember = { id: string; sources: readonly ConversationItemRef[] }

export function processMembers(records: readonly ConversationRecord[]): ConversationProcessMember[] {
  return records.map(record => {
    const originals = (record.deferred?.records ?? record.records)?.flatMap(source => source.reference ? [source.reference] : [])
    const primary = conversationItemRef(record)
    return { id: record.id, sources: originals?.length ? originals : primary ? [primary] : [] }
  })
}
