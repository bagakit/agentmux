import { parseAgentMuxMessagePrefix } from './agent-message-render.js'
import { renderAmuxProtocol } from './amux-protocol.js'
import { splitPastedImageReferences } from './pasted-images.js'
import type { AgentSessionHistoryContentPart, AgentSessionHistoryItem } from './types.js'

const [header, footer] = /* @__PURE__ */ renderAmuxProtocol('follow-ups', 'wire', { json: '' }).split('\n\n')
const start = '\n\n' + header + '\n'
const end = '\n' + footer
const escapeTag = (value: string) => value.replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const suffixes = [{ start, end }, { start: escapeTag(start), end: escapeTag(end) }]
const maxEnvelopeLength = 4096

export function normalizeFollowUpPrompts(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > 3) return
  const prompts: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.length > 280 || /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(entry) ||
      entry.includes('<amux') || entry.includes('](agentmux-') ||
      splitPastedImageReferences(entry).some(part => part.kind === 'image')) return
    const prompt = entry.trim()
    if (!prompt || prompts.includes(prompt)) return
    prompts.push(prompt)
  }
  return prompts
}

export function isPublicReplyText(part: AgentSessionHistoryContentPart | undefined): part is Extract<AgentSessionHistoryContentPart, { kind: 'text' }> {
  return part?.kind === 'text' && part.contentRole === undefined &&
    part.contentEligibility !== 'private' && part.contentEligibility !== 'unconfirmed'
}

function parseFollowUpBody(json: string): string[] | undefined {
  try {
    const rows = json.split('\n')
    if (rows.length === 1) return normalizeFollowUpPrompts(JSON.parse(json))
    if (rows.length > 3) return
    const entries: unknown[] = rows.map(row => JSON.parse(row))
    if (!entries.every(row => Array.isArray(row) && row.length === 1)) return
    return normalizeFollowUpPrompts(entries.flat())
  } catch { return undefined }
}

/** The original text stays available for copy and source inspection. */
export function projectFollowUpPrompts(item: AgentSessionHistoryItem): AgentSessionHistoryItem {
  if (item.kind !== 'assistant-message' || item.messagePhase === 'progress' || item.questionRequest ||
    item.turnOutcome && item.turnOutcome.status !== 'completed') return item
  const parts = item.contentParts
  const part = parts.at(-1)
  if (!isPublicReplyText(part)) return item
  const text = part.text
  const suffix = suffixes.find(({ end }) => text.endsWith(end))
  if (!suffix) return item
  const tailStart = Math.max(0, text.length - maxEnvelopeLength)
  const relativeIndex = text.slice(tailStart).lastIndexOf(suffix.start)
  if (relativeIndex < 0) return item
  const boundary = tailStart + relativeIndex
  const visibleStart = part.readingRange?.start ?? 0
  const visibleEnd = part.readingRange?.end ?? text.length
  if (boundary <= visibleStart || visibleEnd !== boundary && visibleEnd !== text.length) return item
  const json = text.slice(boundary + suffix.start.length, -suffix.end.length)
  const prompts = parseFollowUpBody(json)
  return prompts ? { ...item, followUpPrompts: prompts, contentParts: [
    ...parts.slice(0, -1), { ...part, readingRange: { start: visibleStart, end: boundary } }
  ] } : item
}

/** Optional reading metadata cannot make an otherwise readable native page exceed its budget. */
export function projectFollowUpPage<Page extends { items: AgentSessionHistoryItem[] }>(page: Page, maxBytes: number): Page {
  const items = page.items.map(projectFollowUpPrompts)
  if (items.every((item, index) => item === page.items[index])) return page
  const projected = { ...page, items }
  return Buffer.byteLength(JSON.stringify(projected)) <= maxBytes ? projected : page
}

const backgroundTurnLimit = 3

/** A declared sender alone cannot distinguish a peer from a pasted envelope. */
function confirmedBackgroundInput(item: AgentSessionHistoryItem): boolean {
  const input = item.conversation?.adoptedInput
  if (!input || item.conversation?.inputContentDifference || item.conversationDiagnostic) return false
  if (input.purpose === 'a2a-notification' || input.trigger) return true
  if (input.key.kind !== 'message') return false
  const first = item.contentParts[0]
  const frame = first?.kind === 'text' && parseAgentMuxMessagePrefix(first.text)
  return !!frame && frame.kind === 'content' && !!frame.declaredAgentSessionId && frame.declaredMessageId === input.key.messageId
}

/** Some native histories attach the confirmed input to a separate observation. */
function backgroundTurn(turn: readonly AgentSessionHistoryItem[]): boolean {
  const first = turn[0]!
  if (first.kind !== 'user-message' && first.kind !== 'system-message' &&
      first.collaboration?.kind !== 'message' && !confirmedBackgroundInput(first)) return false
  const linked = new Set<string>()
  for (const item of turn) {
    if (item.kind !== 'activity' || item.collaboration?.kind === 'message') continue
    if (!confirmedBackgroundInput(item)) return false
    const target = item.conversation?.sameEvent?.source
    if (target?.kind === 'native' && target.recordId === item.conversation?.nativeInput?.userMessageRecordId)
      linked.add(target.recordId)
  }
  return turn.every(item => item.kind !== 'user-message' || confirmedBackgroundInput(item) || linked.has(item.id))
}

function interruptsFollowUps(item: AgentSessionHistoryItem): boolean {
  return !!(item.questionRequest || item.questionAnswers?.length || item.turnOutcome && item.turnOutcome.status !== 'completed')
}

/** Select from one chronological page before fragmentation. Only a shared
 * native turn can tie an assistant acknowledgement to a background input. */
export function latestFollowUpReply(items: readonly AgentSessionHistoryItem[]) {
  const records = items.filter(item => item.kind !== 'activity' || item.collaboration?.kind === 'message' ||
    item.conversation?.adoptedInput || interruptsFollowUps(item))
  let skipped = 0, throughTurnId: string | undefined, backgroundInputAt: number | undefined
  for (let end = records.length; end > 0;) {
    let start = end - 1
    const turnId = records[start]!.turnId
    while (turnId && start > 0 && records[start - 1]!.turnId === turnId) start--
    const turn = records.slice(start, end)
    end = start
    const last = turn.filter(item => item.kind === 'user-message' ||
      item.kind === 'assistant-message' && item.collaboration?.kind !== 'message').at(-1)
    if (last?.messagePhase === 'progress') return
    const background = backgroundTurn(turn)
    // A resolved question earlier in the original turn does not hide its final answer.
    const tail = background || !last ? turn : turn.slice(turn.lastIndexOf(last))
    if (tail.some(interruptsFollowUps)) return
    if (background) {
      if (++skipped > backgroundTurnLimit) return
      throughTurnId ??= turnId
      for (const item of turn) {
        if ((item.kind === 'user-message' || item.conversation?.adoptedInput) && item.startedAt !== undefined)
          backgroundInputAt = Math.max(backgroundInputAt ?? 0, item.startedAt)
      }
      continue
    }
    if (last?.kind !== 'assistant-message' || !last.followUpPrompts?.length) return
    return { item: last, prompts: last.followUpPrompts, atHead: last === items.at(-1), throughTurnId, backgroundInputAt }
  }
}
