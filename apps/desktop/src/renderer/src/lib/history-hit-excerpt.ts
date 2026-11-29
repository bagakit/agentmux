import type { AgentSessionHistoryContentPart } from '@agentmux/core'
import { readCapturedHumanQuestionReply } from '@agentmux/core/agent-message-render'
import { sessionHistoryTextForReading, sessionUserMessageText } from '@agentmux/core/session-user-messages'
import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import type { FocusHistoryHit } from './use-focus-history-search'

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

// Match Core's literal history query. Lowercasing can expand a code point (İ → i + combining dot).
// Advance once through the original only when offsets differ, without allocating a per-character map.
function historyExcerpt(text: string, query: string, caseSensitive: boolean) {
 const haystack = caseSensitive || !query ? text : text.toLowerCase()
 const needle = caseSensitive ? query : query.toLowerCase()
 let original = 0, folded = 0
 function offset(index: number, end = false) {
  if (haystack.length === text.length) return index
  while (folded < index) {
   const char = String.fromCodePoint(text.codePointAt(original)!)
   const next = folded + char.toLowerCase().length
   if (next > index && !end) break
   folded = next
   original += char.length
  }
  return original
 }
 const first = haystack.indexOf(needle)
 const at = first < 0 ? -1 : offset(first)
 const desired = Math.max(0, at - 40)
 const segments = desired > 0 || text.length > 320 ? graphemes.segment(text) : null
 const start = segments?.containing(desired)?.index ?? desired
 const end = segments?.containing(start + 320)?.index ?? text.length
 const ranges: [number, number][] = []
 if (needle && first >= 0) {
  // Limit subsequent matches to the visible window. Re-folding a slice would lose context at its edges.
  const visible = haystack.slice(0, end + (haystack.length - text.length))
  for (let found = first; found >= 0; found = visible.indexOf(needle, found + needle.length)) {
   const from = offset(found)
   if (from >= end) break
   const to = offset(found + needle.length, true)
   if (to > end) break
   ranges.push([from - start, to - start])
  }
 }
 return { at, start, excerpt: text.slice(start, end), ranges }
}

export function historyHitExcerpt(hit: FocusHistoryHit, query: string, caseSensitive: boolean, record?: ConversationRecord) {
 const item = hit.entry.item
 const parts: readonly AgentSessionHistoryContentPart[] = record?.contentParts ?? ('contentParts' in item ? item.contentParts : [item.content, item.toolInput, item.toolOutput].filter((text): text is string => text !== undefined).map(text => ({ kind: 'text', text })))
 const answers = record ? record.input?.questionAnswers
   : item.kind === 'user-message' ? item.questionAnswers
   : item.kind === 'user_message' ? readCapturedHumanQuestionReply(item)?.answers : undefined
 const answer = answers?.length ? sessionUserMessageText(record?.input?.contentParts ?? parts, answers) : null
 const text = answer ?? parts.map(part => part.kind === 'text' ? sessionHistoryTextForReading(part) : part.kind === 'reasoning' ? part.text : part.kind === 'tool-call' ? `${part.name}\n${part.input}` : part.kind === 'tool-result' ? part.output : '').join('\n')
 return { parts, answer, text, ...historyExcerpt(text, query, caseSensitive) }
}
