import { conversationA2ANotificationId } from '@agentmux/core/conversation'
import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { COLLECTED_REPLY_TITLE } from '@agentmux/client-ui/conversation-sources'
import { focusBodyExcerpt, focusClipCues, focusPeerExcerpt, hasHiddenParts } from './focus-work-clips'

// This is a description of the notification, not a message or a speaker.
// Only the recipient's journal can describe the members of a batch.
type Sender = { id: string; name: string }
export type FocusNoticeIndex = Map<string, Map<string, Sender>>
export type FocusNotices = ReadonlyMap<string, ReadonlyMap<string, Sender>>

export const noticeKey = (host: string, recipient: string, id: string) => JSON.stringify([host, recipient, id])

function noticeLetters(record: ConversationRecord, id: string, notices?: FocusNotices) {
  const host = record.executionHostId
  if (host && host === record.sourceHostId) return notices?.get(noticeKey(host, record.agentSessionId, id))
}

export function focusRecordTitle(record: ConversationRecord, fallback: string, notices?: FocusNotices) {
  if (record.role === 'observation') return COLLECTED_REPLY_TITLE
  const id = conversationA2ANotificationId(record)
  if (!id) return fallback
  const letters = noticeLetters(record, id, notices)
  if (!letters?.size) return 'AgentMux notification'
  return [...new Set(Array.from(letters.values(), sender => sender.name))].join(' · ')
}

export function matchesNotice(record: ConversationRecord, id: string, needle: string, notices?: FocusNotices) {
  const letters = noticeLetters(record, id, notices)
  if (!letters?.size) return 'agentmux notification'.includes(needle)
  for (const sender of letters.values()) {
    if (sender.name.toLocaleLowerCase().includes(needle) || sender.id.toLocaleLowerCase().includes(needle)) return true
  }
  return false
}

export function focusRecordSummary(record: ConversationRecord, notices?: FocusNotices) {
  const id = conversationA2ANotificationId(record)
  if (id) {
    const count = noticeLetters(record, id, notices)?.size
    if (!count) return 'View notification'
    return count === 1 ? 'Incoming message · View original' : `${count} messages · View originals`
  }
  return focusPeerExcerpt(record) ?? focusClipCues([record], record.agentSessionId)[0]?.text
}

// The record browser can also show ordinary system records and unattributed
// inputs. They are not eligible to describe work or a nearby conversation.
export function focusReaderExcerpt(record: ConversationRecord, notices?: FocusNotices) {
  const summary = focusRecordSummary(record, notices)
  if (summary || record.role === 'observation' || record.original.kind === 'deferred' || hasHiddenParts(record)) return summary
  return focusBodyExcerpt(record.content)
}
