import type { AgentSessionHistoryContentPart } from '@agentmux/core'
import { readCapturedHumanQuestionReply } from '@agentmux/core/agent-message-render'
import type { AgentMuxSearchHistoryReference, AgentMuxSearchPage } from '@agentmux/core/search'
import { sessionHistoryTextForReading, sessionUserMessageText } from '@agentmux/core/session-user-messages'
import { formatMobileTime } from '../presentation/time'

export { readAgentMuxSearch } from '@agentmux/core/search'

type Hit = { key: string; reference: AgentMuxSearchHistoryReference; text: string; excerpt: string; time: string | null }
export type FocusHistoryResult = { hits: Hit[]; coverage: AgentMuxSearchPage['coverage']; cursor: string | null; trimmed: boolean }

// Core owns matching and the continuation. Only the visible reading window is held on the phone.
export function projectPage(page: AgentMuxSearchPage, previous?: FocusHistoryResult): FocusHistoryResult {
  const hits = new Map(previous?.hits.map(hit => [hit.key, hit]))
  const query = page.query.toLowerCase()
  for (const hit of page.hits) {
    if (hit.kind !== 'history') continue
    const { reference, page: { nativeSource, items } } = hit
    for (const entry of items) {
      if (entry.kind !== 'item') continue
      const { item } = entry
      const key = JSON.stringify([reference.hostId, reference.sourceHostId, reference.agentSessionId, reference.source,
        nativeSource?.providerId, nativeSource?.nativeSessionId, item.id])
      const parts: readonly AgentSessionHistoryContentPart[] = 'contentParts' in item ? item.contentParts
        : [item.content, item.toolInput, item.toolOutput].flatMap(text => text === undefined ? [] : [{ kind: 'text' as const, text }])
      const answers = item.kind === 'user-message' ? item.questionAnswers
        : item.kind === 'user_message' ? readCapturedHumanQuestionReply(item)?.answers : undefined
      const text = answers?.length ? sessionUserMessageText(parts, answers)
        : parts.map(part => part.kind === 'text' ? sessionHistoryTextForReading(part)
          : part.kind === 'tool-call' ? part.name + '\n' + part.input : part.kind === 'tool-result' ? part.output
          : part.kind === 'reasoning' && !part.redacted ? part.text : '').join('\n')
      const at = text.toLowerCase().indexOf(query)
      const start = Math.max(0, at - 20)
      const excerpt = at < 0 ? '匹配内容在原始记录中' : (start ? '…' : '') + text.slice(start, start + 120)
      hits.set(key, { key, reference, text, excerpt, time: formatMobileTime('contentParts' in item ? item.startedAt : item.createdAt) })
    }
  }
  const window = [...hits.values()]
  let size = 0, keep = 0
  for (let i = window.length - 1; i >= 0; i--) {
    size += window[i]!.text.length
    if (keep && (size > 512 * 1024 || keep === 36)) break
    keep++
  }
  return { hits: window.slice(window.length - keep), trimmed: !!previous?.trimmed || keep < window.length, cursor: page.nextCursor,
    coverage: { ...page.coverage, unavailable: [...(previous?.coverage.unavailable ?? []), ...page.coverage.unavailable].slice(-12) } }
}
