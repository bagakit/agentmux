import type { ReplyLocation } from './focus-query-rounds'
import type { SurveyDeriveReceiptInput } from './survey-derive'

export const displayText = (value: string) => value.normalize('NFKC').trim().replace(/\s+/gu, ' ')
export const normalizeTaskText = (value: string) => displayText(value).toLowerCase()

export type TaskReply = ReplyLocation & { runId: string; start: number; end: number }
export type TaskHit = { location?: TaskReply; field: string; before: string; match: string; after: string }

export function hit(field: string, value: string | undefined, phrase: string): TaskHit | undefined {
  if (!value) return
  const text = displayText(value)
  const lower = text.toLowerCase()
  const start = lower.indexOf(phrase)
  if (start < 0) return
  // Some case mappings expand a code point. Slice in the matched coordinate system.
  const line = lower.length === text.length ? text : lower
  const end = start + phrase.length
  const before = Array.from(line.slice(Math.max(0, start - 42), start)).slice(-20).join('')
  const after = Array.from(line.slice(end, end + 90)).slice(0, 44).join('')
  const found = line.slice(start, end)
  return { field, before: (start > before.length ? '…' : '') + before,
    match: found.length > 80 ? Array.from(found.slice(0, 80)).slice(0, 40).join('') + '…' : found,
    after: after + (end + after.length < line.length ? '…' : '') }
}

export function findRequest(input: SurveyDeriveReceiptInput, phrase: string) {
  const question = hit('Request', input.question, phrase)
  if (question) return question
  for (const { material } of input.sources) {
    const name = 'Page ' + material.index
    const result = hit(name, material.title, phrase) ?? hit(name, material.url, phrase) ?? hit(name, material.excerpt, phrase)
    if (result) return result
  }
}
