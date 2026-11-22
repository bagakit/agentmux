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

/** The original native page is chronological. Choose before its wire fragments are made. */
export function latestFollowUpReply(items: readonly AgentSessionHistoryItem[]) {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!
    if (item.kind === 'user-message' || item.questionRequest || item.turnOutcome && item.turnOutcome.status !== 'completed') return
    if (item.kind !== 'assistant-message') continue
    if (item.messagePhase === 'progress' || !item.followUpPrompts?.length) return
    return { item, prompts: item.followUpPrompts, atHead: index === items.length - 1 }
  }
}
