import type { AgentSessionHistoryPage, AgentProviderSessionHistoryPage, AgentTimelineItem } from '@agentmux/core'
import { projectConversationRecords, type AgentConversationRecord } from '@agentmux/core/conversation'
import { parseAgentMuxMessagePrefix } from '@agentmux/core/agent-message-render'
import { sessionUserMessageText } from '@agentmux/core/session-user-messages'

export type LauncherRecap = { text: string; displayText?: string; reading?: { text: string; truncated: boolean }; source: 'Last assistant message' | 'Last prompt' | 'Last reply observation' | 'Saved conversation excerpt'; origin: 'timeline' | 'native' }

const RECAP_EXCERPT_LENGTH = 800

/** Keep source line boundaries for the shared Markdown grammar. This is the
 * same compact excerpt budget, not a limit on the original reading. */
export function launcherRecapExcerpt(recap: LauncherRecap): string {
  const source = recap.reading?.text ?? recap.displayText ?? recap.text
  return source.length > RECAP_EXCERPT_LENGTH ? `${source.slice(0, RECAP_EXCERPT_LENGTH - 1).trimEnd()}…` : source
}

// Compaction can split a message envelope. Use its bounded reading hint
// once, leaving the original text and speaker evidence untouched.
export function conversationReadingBody(text: string, original?: AgentConversationRecord['original']) {
  if (original?.kind === 'captured' && 'displayReading' in original.item && typeof original.item.displayReading === 'string')
    return original.item.displayReading
  return parseAgentMuxMessagePrefix(text)?.body ?? text
}

function excerpt(text: string | undefined, original?: AgentConversationRecord['original']): Pick<LauncherRecap, 'text' | 'displayText' | 'reading'> | null {
  const value = text?.replace(/\s+/gu, ' ').trim()
  if (!value) return null
  const clamp = (body: string) => body.length > RECAP_EXCERPT_LENGTH ? `${body.slice(0, RECAP_EXCERPT_LENGTH - 1).trimEnd()}…` : body
  // Interpret complete reading wrappers before flattening; declarations prove no author.
  const parsedBody = conversationReadingBody(text!, original).trim()
  const reading = parsedBody || text!.trim()
  const body = reading.replace(/\s+/gu, ' ').trim()
  return { text: clamp(value), ...(body && body !== value ? { displayText: clamp(body) } : {}),
    reading: { text: reading, truncated: false } }
}

type RecapRecord = Pick<AgentConversationRecord, 'role' | 'kind' | 'content'> & Partial<Pick<AgentConversationRecord, 'original'>>

export function canSummarizeCapturedItem(item: Pick<AgentTimelineItem, 'contentEligibility'>) {
  return item.contentEligibility !== 'private' && item.contentEligibility !== 'unconfirmed'
}

function isSpeech(record: RecapRecord) {
  return record.role === 'message' || record.role === 'observation'
}

function canSummarize(record: RecapRecord) {
  return record.original?.kind !== 'captured' || canSummarizeCapturedItem(record.original.item)
}

// The sender of an input can be another Agent. Direction belongs to the record.
function recapSource(record: RecapRecord) {
  if (record.role === 'observation') return 'Last reply observation'
  return record.kind === 'assistant-message' ? 'Last assistant message' : 'Last prompt'
}

/** Resume prefers a reply. Focus follows the conversation across turn boundaries. */
export function launcherTimelineRecap(records: readonly RecapRecord[]): LauncherRecap | null {
  let sawReply = false
  let prompt: RecapRecord | undefined
  for (let index = records.length - 1; index >= 0; index--) {
    const record = records[index]!
    if (!isSpeech(record) || !canSummarize(record)) continue
    const source = recapSource(record)
    if (source !== 'Last prompt') {
      sawReply = true
      const text = excerpt(record.content, record.original)
      if (text) return { ...text, source, origin: 'timeline' }
    } else if (!sawReply && prompt === undefined && /\S/u.test(record.content ?? '')) {
      prompt = record
    }
  }
  // An observed but blank reply still takes precedence over a prompt.
  const text = sawReply ? null : excerpt(prompt?.content, prompt?.original)
  return text ? { ...text, source: 'Last prompt', origin: 'timeline' } : null
}

export function latestFocusActivityId(items: readonly Pick<AgentTimelineItem, 'kind' | 'id'>[] | undefined) {
  if (!items) return
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!
    if (item.kind !== 'lifecycle') return item.id
  }
}

type FocusRecord = Pick<AgentConversationRecord, 'role' | 'kind' | 'content' | 'rawId' | 'original'>

/** A recent excerpt may still be useful after a tool runs, but is no longer a current result. */
export function focusConversationReading(records: readonly FocusRecord[], latestId?: string) {
  let newest: FocusRecord | undefined
  let latest: FocusRecord | undefined
  let recap: LauncherRecap | null = null
  for (let index = records.length - 1; index >= 0; index--) {
    const record = records[index]!
    if (!isSpeech(record)) continue
    // A later message supersedes a result even if its text is withheld.
    newest ??= record
    if (!canSummarize(record)) continue
    latest ??= record
    const text = excerpt(record.content, record.original)
    if (!text) continue
    recap = { ...text, source: recapSource(record), origin: 'timeline' }
    break
  }
  const source = latest && recapSource(latest)
  const currentResult = Boolean(latest && latest === newest && source !== 'Last prompt' && (latestId === undefined || latest.rawId === latestId) &&
    latest.original.kind === 'captured' && latest.original.item.status === 'complete' &&
    (!latest.original.item.turnOutcome || latest.original.item.turnOutcome.status === 'completed') && latest.content.trim())
  return { latest, source, recap, currentResult }
}

export function launcherNativeRecap(page: AgentSessionHistoryPage): LauncherRecap | null {
  const records = projectConversationRecords({ agentSessionId: page.agentSessionId, historyPage: page })
  for (const record of [...records].reverse()) {
    if (record.role !== 'message' && record.role !== 'interaction') continue
    const text = excerpt(record.input ? sessionUserMessageText(record.input.contentParts, record.input.questionAnswers) : record.content)
    if (text) return { ...text, source: recapSource(record), origin: 'native' }
  }
  return null
}

/** Unregistered Provider history has no Core Session, author or unified event identity. */
export function launcherSavedNativeRecap(page: AgentProviderSessionHistoryPage): LauncherRecap | null {
  for (const item of [...page.items].reverse()) {
    const text = excerpt(sessionUserMessageText(item.contentParts, item.questionAnswers))
    if (text) return { ...text, source: 'Saved conversation excerpt', origin: 'native' }
  }
  return null
}
