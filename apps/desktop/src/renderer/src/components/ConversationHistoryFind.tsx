import { memo, useMemo, useState } from 'react'
import type { SessionHistoryReference } from '../../../shared/contracts'
import type { ConversationItemRef } from '@agentmux/core/conversation'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { focusHistoryHitKey, useFocusHistorySearch, type FocusHistoryHit } from '../lib/use-focus-history-search'
import { historyHitExcerpt } from '../lib/history-hit-excerpt'
import { highlightSearchRanges } from '../lib/focus-search-highlight'
import { OriginalConversationRecord } from './RecallOriginalRecord'
import '../styles/conversation-history-find.css'

type Selected = { reference: ConversationItemRef; routeHostId: string; returnFocus: HTMLButtonElement }

function timeOf(hit: FocusHistoryHit) {
  const item = hit.entry.item
  return 'createdAt' in item ? item.createdAt : item.startedAt ?? item.completedAt
}

const timeGroup = (hit: FocusHistoryHit) => JSON.stringify([hit.reference.source, Math.floor((timeOf(hit) ?? NaN) / 1000)])

const Result = memo(function Result({ hit, query, select, showId }: {
  hit: FocusHistoryHit; query: string; showId: boolean; select(value: Selected): void
}) {
  const { excerpt, at, start, text, ranges } = historyHitExcerpt(hit, query, false)
  const item = hit.entry.item
  const stamp = timeOf(hit)
  const source = hit.reference.source === 'native' ? '原生历史' : '会话记录'
  const kind = item.kind.replaceAll('_', '-')
  const label = kind === 'user-message' ? '用户消息' : kind === 'assistant-message' ? 'Agent 回复' : item.title || kind
  return <li><button type="button" className="conversation-history-find__hit" onClick={event => {
    const ref: ConversationItemRef = { hostId: hit.reference.sourceHostId, agentSessionId: hit.reference.agentSessionId,
      source: hit.nativeSource ? { kind: 'native', ...hit.nativeSource, recordId: item.id } : { kind: 'captured', recordId: item.id } }
    select({ reference: ref, routeHostId: hit.reference.hostId, returnFocus: event.currentTarget })
  }} title={item.id}>
    <span className="conversation-history-find__meta"><strong>{label}{showId && <code>{item.id}</code>}</strong><span>{source}{stamp === undefined ? '' : ' · ' + new Date(stamp).toLocaleString()}</span></span>
    <span className="conversation-history-find__excerpt">{at < 0 ? '原记录中的文字匹配' : <>{start > 0 && '…'}{highlightSearchRanges(excerpt, ranges)}{start + excerpt.length < text.length && '…'}</>}</span>
  </button></li>
})

export function ConversationHistoryFind({ query, reference, routed }: { query: string; reference: SessionHistoryReference; routed: boolean }) {
  const search = useFocusHistorySearch(query, true)
  const { result } = search
  const sameTime = useMemo(() => {
    const counts = new Map<string, number>()
    for (const hit of result?.hits ?? []) { const key = timeGroup(hit); counts.set(key, (counts.get(key) ?? 0) + 1) }
    return counts
  }, [result?.hits])
  const [selected, setSelected] = useState<Selected | null>(null)
  const [attempted, setAttempted] = useState(false)
  const start = () => {
    setAttempted(true)
    if (routed) search.startScoped(reference)
  }
  const complete = result?.confirmed && !result.nextCursor && result.completed === result.total && !result.issues.length
  return <section className="conversation-history-find" aria-label="本会话历史查找">
    {!result ? <><button type="button" className="conversation-history-find__start" onClick={start}>
      <SemanticIcon name="object.history" size={14} />在本会话历史中继续搜<SemanticIcon name="navigation.disclosure" size={12} />
    </button>{attempted && !routed && <p role="status">此阅读面的历史查找连接尚未确认。仍可在已载正文中查找。</p>}</> : <>
      <div className="conversation-history-find__header"><strong>会话历史</strong>
        {result.readError && result.nextCursor && !result.loading && <button type="button" onClick={start}>重新搜索</button>}
        {result.loading ? <button type="button" onClick={search.cancel}>停止</button>
          : result.readError || !result.confirmed || result.nextCursor ? <button type="button" onClick={search.more}>{result.readError ? '重试此批' : '继续搜索'}</button>
          : result.issues.length || result.trimmed ? <button type="button" onClick={start}>重新搜索</button> : null}
      </div>
      <div className="conversation-history-find__body">
        <p role="status">{result.loading ? '正在查找…' : complete ? '已查完' : result.confirmed ? '部分已查' : '覆盖未确认'} · {result.examined} 条已查 · {result.matched} 条命中{result.confirmed && !complete ? ` · ${result.completed}/${result.total} 来源查完` : ''}</p>
        {result.trimmed > 0 && <p>当前保留 {result.hits.length} 条命中。重新搜索可回看较早的结果。</p>}
        {result.readError && <p className="conversation-history-find__issue">{result.readError}</p>}
        {result.issues.map((issue, i) => <p key={i} className="conversation-history-find__issue">{issue}</p>)}
        {result.hits.length > 0 && <ol>{result.hits.map(hit => <Result key={focusHistoryHitKey(hit)} hit={hit} query={query} showId={(sameTime.get(timeGroup(hit)) ?? 0) > 1} select={setSelected} />)}</ol>}
      </div>
    </>}
    {selected && <OriginalConversationRecord title="原消息" findText={query} reference={selected.reference} routeHostId={selected.routeHostId}
      identity={JSON.stringify(['history-find', selected.routeHostId, selected.reference])} returnFocus={selected.returnFocus} onClose={() => setSelected(null)} />}
  </section>
}
