import type { AgentSessionHistoryContentPart } from '@agentmux/core'
import { readCapturedHumanQuestionReply } from '@agentmux/core/agent-message-render'
import { sessionHistoryTextForReading, sessionUserMessageText } from '@agentmux/core/session-user-messages'
import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import type { FocusHistoryHit } from './use-focus-history-search'

function findExcerptMatchIndex(text: string, query: string, caseSensitive: boolean): number {
 if (!query) return 0
 if (caseSensitive) return text.indexOf(query)
 const loweredText = text.toLocaleLowerCase(), loweredQuery = query.toLocaleLowerCase()
 if (loweredText.length === text.length) return loweredText.indexOf(loweredQuery)
 return text.toLowerCase().indexOf(query.toLowerCase())
}

export function historyHitExcerpt(hit: FocusHistoryHit, query: string, caseSensitive: boolean, record?: ConversationRecord) {
 const item = hit.entry.item
 const parts: readonly AgentSessionHistoryContentPart[] = record?.contentParts ?? ('contentParts' in item ? item.contentParts : [item.content, item.toolInput, item.toolOutput].filter((text): text is string => text !== undefined).map(text => ({ kind: 'text', text })))
 const answers = record ? record.input?.questionAnswers
   : item.kind === 'user-message' ? item.questionAnswers
   : item.kind === 'user_message' ? readCapturedHumanQuestionReply(item)?.answers : undefined
 const answer = answers?.length ? sessionUserMessageText(record?.input?.contentParts ?? parts, answers) : null
 const text = answer ?? parts.map(part => part.kind === 'text' ? sessionHistoryTextForReading(part) : part.kind === 'reasoning' ? part.text : part.kind === 'tool-call' ? `${part.name}\n${part.input}` : part.kind === 'tool-result' ? part.output : '').join('\n')
 const at = findExcerptMatchIndex(text, query, caseSensitive), start = Math.max(0, at - 40)
 const excerpt = text.slice(start, start + 320)
 return { parts, answer, text, at, start, excerpt }
}
