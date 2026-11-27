import { ConversationCoverage } from '@agentmux/client-ui/components/ConversationCoverage'
import { memo, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import type { AgentSessionHistoryContentPart, AgentSessionHistoryItem, AgentTimelineItem } from '@agentmux/core'
import { sessionHistoryTextForReading, sessionUserMessageText } from '@agentmux/core/session-user-messages'
import { projectConversationRecords } from '@agentmux/client-ui/conversation-records'
import { ConversationMessage } from '@agentmux/client-ui/components/ConversationMessage'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { focusHistoryHitKey, type FocusHistoryHit, type useFocusHistorySearch } from '../lib/use-focus-history-search'
import { highlightSearchText } from '../lib/focus-search-highlight'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { agentSessionPresentationIndex } from '../lib/session-presentation'
import { originalSessionNameMetadata } from '../lib/session-name-metadata'
import { agentDisplayName } from '../lib/workbench-tabs'
import { firstPromptFromTimeline } from '@agentmux/client-ui/display-name'

const HistoryIcon = semanticIconComponent('object.history')
const DisclosureIcon = semanticIconComponent('navigation.disclosure')
const CloseIcon = semanticIconComponent('action.close')
const recordKinds: Record<string, string> = {
 'assistant-message': 'Agent reply',
 'user-message': 'User message',
 'tool-call': 'Tool call',
 'tool-result': 'Tool result',
 lifecycle: 'Execution event',
 reasoning: 'Reasoning'
}

function findExcerptMatchIndex(text: string, query: string, caseSensitive: boolean): number {
 if (!query) return 0
 if (caseSensitive) return text.indexOf(query)
 const loweredText = text.toLocaleLowerCase(), loweredQuery = query.toLocaleLowerCase()
 if (loweredText.length === text.length) return loweredText.indexOf(loweredQuery)
 return text.toLowerCase().indexOf(query.toLowerCase())
}

const Hit = memo(function Hit({ hit, query, caseSensitive, scoped, open, onExpand, active }: { active: boolean; hit: FocusHistoryHit; query: string; caseSensitive: boolean; scoped: boolean; open: boolean; onExpand(key: string, open: boolean): void }) {
 const item = hit.entry.item
 const kind = item.kind.replaceAll('_', '-')
 const kindName = recordKinds[kind] ?? kind.replaceAll('-', ' ')
 const currentNameSelector = useMemo(() => {
  let previous: readonly unknown[] | undefined, name: string | undefined
  return (state: ReturnType<typeof useAppStore.getState>, observing: boolean) => {
   if (!observing) return name
   const matches = (agentSessionPresentationIndex(state.sessions).get(hit.reference.agentSessionId) ?? []).filter(session =>
    session.hostId === hit.reference.hostId && session.control.hostId === hit.reference.hostId && session.control.agentSessionId === hit.reference.agentSessionId)
   const session = matches.length === 1 ? matches[0] : undefined
   const metadata = originalSessionNameMetadata(state.sessionNameMetadata, hit.reference)
   const promptTitle = metadata?.promptTitle, fallbackLabel = session?.label ?? metadata?.label
   const providerLabel = session?.providerId ?? metadata?.providerId ?? 'Agent'
   const userName = session ? state.agentNames[session.id] : undefined
   const candidate = session && !promptTitle && !userName?.trim() ? state.timelines[session.id] : undefined
   const timeline = candidate?.agentSessionId === hit.reference.agentSessionId &&
    (!candidate.sourceHostId || candidate.sourceHostId === hit.reference.hostId) ? candidate : undefined
   const facts = [session?.id, fallbackLabel, providerLabel, userName, promptTitle, timeline, timeline?.revision, timeline?.items, timeline?.items.length]
   if (previous && facts.every((fact, index) => fact === previous![index])) return name
   previous = facts
   const display = fallbackLabel === undefined ? undefined : agentDisplayName({ userName, promptTitle, firstPrompt: firstPromptFromTimeline(timeline),
    fallbackLabel: fallbackLabel.trim() || hit.reference.agentSessionId, providerLabel })
   name = display === hit.reference.agentSessionId ? undefined : display
   return name
  }
 }, [hit.reference.hostId, hit.reference.agentSessionId])
 const currentName = useAppStore(state => currentNameSelector(state, active && !scoped))
 const hosts = useAppStore(state => state.config?.hosts)
 const hostName = hosts?.find(host => host.id === hit.reference.hostId)?.label.trim() || hit.reference.hostId
 const record = useMemo(() => projectConversationRecords({ agentSessionId: hit.reference.agentSessionId, executionHostId: hit.reference.hostId,
  ...(hit.nativeSource ? { historyPage: { agentSessionId: hit.reference.agentSessionId, source: hit.nativeSource, items: [item as AgentSessionHistoryItem], nextCursor: null } }
   : { timeline: { agentSessionId: hit.reference.agentSessionId, revision: 0, items: [item as AgentTimelineItem] } }) })[0], [hit])
 const parts = useMemo<readonly AgentSessionHistoryContentPart[]>(() => record?.contentParts ?? ('contentParts' in item ? item.contentParts : [item.content, item.toolInput, item.toolOutput].filter((text): text is string => text !== undefined).map(text => ({ kind: 'text', text }))), [record, item])
 const answer = record?.input?.questionAnswers?.length ? sessionUserMessageText(record.input.contentParts, record.input.questionAnswers) : null
 const text = answer ?? parts.map(part => part.kind === 'text' ? sessionHistoryTextForReading(part) : part.kind === 'reasoning' ? part.text : part.kind === 'tool-call' ? `${part.name}\n${part.input}` : part.kind === 'tool-result' ? part.output : '').join('\n')
 const at = findExcerptMatchIndex(text, query, caseSensitive), start = Math.max(0, at - 40)
 const excerpt = text.slice(start, start + 320)
 const showExcerpt = query || !['tool-call', 'tool-result', 'lifecycle', 'reasoning'].includes(kind)
 const title = ('toolName' in item && item.toolName) || ('title' in item && item.title.trim())
 const source = hit.reference.source === 'native' ? 'Native history' : 'Captured'
 const readResource = useCallback((input: Parameters<typeof api.sessions.historyResource>[1]) => api.sessions.historyResource({ hostId: hit.reference.hostId, agentSessionId: hit.reference.agentSessionId }, input), [hit.reference.hostId, hit.reference.agentSessionId])
 const nativeRecord = useMemo(() => hit.nativeSource ? { source: hit.nativeSource, recordId: item.id, ...('turnId' in item && item.turnId ? { turnId: item.turnId } : {}) } : undefined, [hit])
 const body = (content: string | readonly AgentSessionHistoryContentPart[]) => <ConversationMessage sources={record?.sources} {...(record?.event ? { conversationEvent: record.event } : {})} active={active} compact recordedIdentity {...(record?.speaker ? { speaker: record.speaker } : {})} {...(record?.input ? { inputSource: record.input.source } : {})} content={content} {...(record?.role === 'observation' ? {} : { recordTitle: item.kind })} messageId={item.id} conversationSessionId={hit.reference.agentSessionId} executionHostId={hit.reference.hostId} {...(nativeRecord ? { nativeResourceRecord: nativeRecord } : {})} readHistoryResource={readResource} />
 return <details className="focus-history-hit" open={open} onToggle={event => onExpand(focusHistoryHitKey(hit), event.currentTarget.open)}>
  <summary>
   <DisclosureIcon size={12} aria-hidden="true" />
   <span className="focus-history-hit__copy">
    <span className="focus-history-hit__identity">
     <strong>{scoped ? kindName : currentName || hit.reference.agentSessionId}</strong>
     <small>{scoped ? (!showExcerpt && title) || source : `${currentName ? 'Current name · ' : ''}${hostName} · ${kindName}`}</small>
    </span>
    {showExcerpt && (excerpt || at < 0) ? <span className="focus-history-hit__excerpt">{at < 0 ? 'Matches original stored text' : <>{start ? '…' : ''}{highlightSearchText(excerpt, query, caseSensitive)}{text.length > start + 320 ? '…' : ''}</>}</span>
     : showExcerpt && title && <span className="focus-history-hit__excerpt">{title}</span>}
   </span>
  </summary>
  {open ? <div className="focus-history-hit__record">
   {record?.coverage ? <ConversationCoverage coverage={record.coverage} record={record} /> : null}
   {body(answer ?? parts)}{answer !== null ? <details><summary>Original record</summary>{body(parts)}</details> : null}
   <details className="focus-search-details"><summary>Record source</summary><dl className="focus-history-hit__provenance" aria-label="Original record source">
    <div><dt>Host</dt><dd>{hit.reference.hostId}</dd></div>
    {hit.reference.sourceHostId !== hit.reference.hostId ? <div><dt>Source Host</dt><dd>{hit.reference.sourceHostId}</dd></div> : null}
    <div><dt>Session</dt><dd>{hit.reference.agentSessionId}</dd></div>
    <div><dt>Source</dt><dd>{hit.reference.source}</dd></div>
    {hit.nativeSource ? <div><dt>Provider</dt><dd>{hit.nativeSource.providerId}</dd></div> : null}
    {hit.nativeSource ? <div><dt>Native session</dt><dd>{hit.nativeSource.nativeSessionId}</dd></div> : null}
    <div><dt>Record</dt><dd>{item.id}</dd></div>
   </dl></details>
  </div> : null}
 </details>
})
export function FocusHistorySearch({ search, active = true, embedded = false, hidden = false, onClose }: { active?: boolean; embedded?: boolean; hidden?: boolean; search: ReturnType<typeof useFocusHistorySearch>; onClose(): void }) {
 const { result } = search
 const heading = useRef<HTMLElement>(null)
 const open = Boolean(result)
 useLayoutEffect(() => { if (open && !hidden) heading.current?.focus({ preventScroll: true }) }, [open, hidden])
 if (!result) return null
 const scoped = result.input.agentSessionId !== undefined
 const caseSensitive = Boolean(result.input.caseSensitive)
 const name = scoped ? result.label : 'Conversation search'
 const coverage = !result.confirmed ? 'source coverage unconfirmed' : result.remaining
  ? `${result.remaining} source ${result.remaining === 1 ? 'stream' : 'streams'} remaining`
  : `${result.completed} / ${result.total} source streams checked`
 return <section className={`focus-history-search${embedded ? ' focus-history-search--embedded' : ''}`} aria-label="History search results" aria-busy={result.loading} hidden={hidden} onKeyDown={event => {
  if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
  event.preventDefault(); event.stopPropagation(); onClose()
 }}>
  <header>
   <HistoryIcon size={15} aria-hidden="true" />
   <div className="focus-history-search__heading">
    <strong ref={heading} tabIndex={-1} title={name}>{name}</strong>
    <small title={scoped ? undefined : result.label}>{scoped ? 'Recorded history' : result.label} · Separate from context filters</small>
   </div>
   {!scoped ? <button type="button" className="focus-history-search__case" aria-pressed={caseSensitive} aria-label="Match case" title={caseSensitive ? 'Match case: on (Aa)' : 'Match case: off (Aa)'} onClick={search.toggleCaseSensitive}>Aa</button> : null}
   {result.loading ? <Button type="button" onClick={search.cancel}>Cancel search</Button> : result.nextCursor ? <Button type="button" aria-label="Continue history search" onClick={search.more}>Continue</Button> : null}
   <Button type="button" className="focus-history-search__close" onClick={onClose} aria-label="Close history" title="Close history · Esc"><CloseIcon size={14} aria-hidden="true" /></Button>
  </header>
  <div className="focus-history-search__body">
  <details className="focus-history-coverage"><summary><small role="status">{result.hits.length} {scoped ? (result.hits.length === 1 ? 'record' : 'records') : (result.hits.length === 1 ? 'match' : 'matches')} · {coverage}{result.issues.length ? ` · ${result.issues.length} unavailable` : ''}</small></summary>
   {result.trimmed ? <p>{result.hits.length} of {result.matched} matching records read remain in this bounded window; {result.trimmed} earlier results are outside it. The expanded record is kept. Search again to read earlier results.</p> : null}
   <p>{result.confirmed ? `${result.completed} / ${result.total} source streams checked · ${result.examined} records examined.` : 'Original source coverage is unconfirmed.'} Retained captured and native text is independent of project, state and type filters. Literal text is {caseSensitive ? 'case-sensitive' : 'case-insensitive'}.</p>
   {result.issues.length ? <><strong>Unavailable search coverage</strong>{result.issues.map((issue, index) => <p key={index}>{issue}</p>)}<p>Search again to retry unavailable sources.</p></> : null}
  </details>
  {!result.hits.length && !result.loading ? <p>{!result.confirmed || result.remaining || result.issues.length ? 'No matches in the checked records. Search coverage is incomplete.' : 'No matches in the retained text of the checked sources.'}</p> : null}
  {result.hits.map(hit => <Hit active={active} key={focusHistoryHitKey(hit)} hit={hit} query={result.query} caseSensitive={caseSensitive} scoped={scoped} open={search.expandedKey === focusHistoryHitKey(hit)} onExpand={search.expand} />)}
  </div>
 </section>
}
