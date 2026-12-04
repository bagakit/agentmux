import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { DispatchObservation } from '@agentmux/core'
import type { MoteDialogueLink, MoteDialoguePage } from '@agentmux/core/mote-dialogue'
import type { ConversationRef } from '@agentmux/core/conversation'
import { useConversationView, type ConversationViewClient } from '../lib/use-conversation-view.js'
import { describeConversationWindow, type ConversationRecord } from '../lib/conversation-records.js'
import { useVisibleWork } from '../lib/use-visible-work.js'
import { useMoteThreadReadingAnchor } from '../lib/use-mote-thread-reading-anchor.js'
import { ConversationView } from './ConversationView.js'
import type { ConversationRecordInsertion } from './ConversationRecordSequence.js'
import type { ConversationReadingGeometry } from '../lib/conversation-body-work.js'
import { createSpeakerResolver, type DescribeSpeaker } from '../lib/conversation-speaker.js'
import { semanticIconComponent } from '../theme/icons.js'
import { TextInput } from '../input/index.js'
import { AgentMarkdown } from './AgentMarkdown.js'
import { Tabs, type TabOption } from './Tabs.js'
import '../styles/mote-conversation.css'
import { MotePeriodConversation } from './MotePeriodConversation.js'
export { MotePeriodConversation } from './MotePeriodConversation.js'
import { moteConversationPeriodLabel, moteConversationTransitionLabel, motePreviousMainSource } from './MoteConversationStart.js'
const ThreadIcon = semanticIconComponent('object.conversations')
const SearchIcon = semanticIconComponent('action.search')
const DisclosureIcon = semanticIconComponent('navigation.disclosure')

type Work = Extract<MoteDialogueLink, { kind: 'work' }>
type Source = Extract<MoteDialogueLink, { kind: 'main' }>
type ReadWork = { source: Work; value: DispatchObservation }
export type MoteWorkEvent = { id: string; sources: Work[]; at: number | null }
export type MoteWorkReader = (source: Work) => Promise<DispatchObservation>
type ThreadSummary = { key: string; search: string; read: boolean; reported: boolean; question: boolean; replies: number }
type ThreadFilter = 'all' | 'question' | 'reported' | 'unconfirmed'
const workKey = (event: MoteWorkEvent) => JSON.stringify(event.sources.map(source => [source.origin.hostId, source.origin.messageId]))
const sameActor = (a: ConversationRef, b: ConversationRef) => a.hostId === b.hostId && a.agentSessionId === b.agentSessionId
/** Multiple workers and repeated role generations retain one original event/source identity. */
export function moteWorkEvents(links: readonly MoteDialogueLink[]): MoteWorkEvent[] {
  const events = new Map<string, MoteWorkEvent>()
  for (const link of links) if (link.kind === 'work') {
    const prior = events.get(link.eventId)
    if (prior) { prior.sources.push(link); if (link.origin.createdAt !== null && (prior.at === null || link.origin.createdAt < prior.at)) prior.at = link.origin.createdAt }
    else events.set(link.eventId, { id: link.eventId, sources: [link], at: link.origin.createdAt })
  }
  for (const event of events.values()) event.sources.sort((a, b) => a.origin.createdAt === b.origin.createdAt ? a.sequence - b.sequence : a.origin.createdAt === null ? 1 : b.origin.createdAt === null ? -1 : a.origin.createdAt - b.origin.createdAt)
  return [...events.values()].sort((a, b) => a.at === b.at ? a.sources[0]!.sequence - b.sources[0]!.sequence : a.at === null ? 1 : b.at === null ? -1 : a.at - b.at)
}
function recordedTime(at: number | null) {
  const date = at === null ? null : new Date(at)
  return date && Number.isFinite(date.getTime()) ? <time className="mote-work-event__time" dateTime={date.toISOString()}>{date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time> : <span className="mote-work-event__time">时间未记录</span>
}
function EarlierConversation({ source, client, visible, name, geometry, describeSpeaker, mainAvatar }: {
  source: Source; client: ConversationViewClient | null; visible: boolean; name: string; geometry?: ConversationReadingGeometry | undefined; describeSpeaker?: DescribeSpeaker | undefined; mainAvatar?: ((size?: number) => ReactNode) | undefined
}) {
  const work = useVisibleWork<HTMLElement>(visible)
  const reference = useMemo(() => ({ hostId: source.reference.hostId, agentSessionId: source.reference.sessionId }), [source.reference.hostId, source.reference.sessionId])
  const view = useConversationView(client, reference, work.visible, { identity: 'mote-earlier-source' })
  const reading = useMemo(() => view.reading ? describeConversationWindow(view.reading) : null, [view.reading])
  const describe = useMemo<DescribeSpeaker>(() => {
    const original = describeSpeaker ?? createSpeakerResolver()
    return (speaker, size) => speaker.role === 'agent' && speaker.id === reference.agentSessionId
      ? { ...original(speaker, size), name, ...(mainAvatar ? { avatar: mainAvatar(size) } : {}) } : original(speaker, size)
  }, [describeSpeaker, reference.agentSessionId, name, mainAvatar])
  return <section ref={work.ref} className="mote-conversation__earlier" data-mote-earlier-source={JSON.stringify(reference)}>
    <div className="mote-conversation__handoff"><span>{name} · 原 Agent 对话</span><small>完整 Session，可能包含其他时期的工作</small><details><summary>来源</summary><p>{reference.hostId} / {reference.agentSessionId}</p><p>原 Session 全段；没有推断消息切点。</p></details></div>
    {view.error || view.observationError ? <p role="status">{(view.error ?? view.observationError)?.message}
      <button type="button" onClick={() => void (view.retry ?? view.returnToLatest)()}>{view.retry ? '重读原对话' : '读取当前记录'}</button></p> : null}
    {reading ? <ConversationView sessionId={reference.agentSessionId} executionHostId={reference.hostId} records={reading.records} originalRecords={reading.originalRecords}
      page={reading.historyPage ?? null} coverage={reading.timeline.coverage} coverageSummary="阅读范围与来源" showInputSource={false} detailsOnlyMetadata sourceLabelsInDetails
      active={work.visible} readProcessDetail={view.readProcessDetail} describeSpeaker={describe}
      {...(geometry ? { readingGeometry: { ...geometry, following: () => false } } : {})} /> : <p className="mote-conversation__muted">{work.visible ? '读取原对话…' : '向上阅读这段原对话'}</p>}
    {view.hasMore ? <button type="button" className="mote-conversation__link" onClick={() => void view.earlier()}>更早的消息</button> : null}
  </section>
}
export { EarlierConversation as MoteOriginalConversation }
type WorkListRow = { title: string; detail: string; time: ReactNode; expanded: boolean }
type WorkListPresentation = {
  event(row: WorkListRow): ReactNode
  source(name: string): ReactNode
}

function WorkEventCard({ event, read, visible, memberName, onOpen, expanded, onExpand, refreshSource, discovering = false, onSummary, detailHost, detailHidden = false, renderEventActions, listPresentation }: {
  event: MoteWorkEvent; read: MoteWorkReader; visible: boolean; memberName?: ((source: Work) => string) | undefined; onOpen?: ((source: Work) => void) | undefined
  expanded: boolean; onExpand(): void; refreshSource: MoteDialoguePage | null; discovering?: boolean
  onSummary?: ((id: string, summary: ThreadSummary) => void) | undefined
  /** A selected thread uses the same pane at every width. Omit for inline readers. */
  detailHost?: HTMLElement | null | undefined
  detailHidden?: boolean
  renderEventActions?: ((event: MoteWorkEvent) => ReactNode) | undefined
  listPresentation?: WorkListPresentation | undefined
}) {
  const visibility = useVisibleWork<HTMLElement>(visible)
  const key = workKey(event)
  const [state, setState] = useState<{ key: string; values: ReadWork[]; issue: string | null }>({ key, values: [], issue: null })
  const [allReplies, setAllReplies] = useState(false)
  const [retry, setRetry] = useState(0), owner = useRef<object>({})
  const observed = useRef<{ key: string; read: MoteWorkReader; page: MoteDialoguePage | null; retry: number } | null>(null)
  const canRead = visible && (visibility.visible || discovering)
  useEffect(() => {
    const lifetime = {}; owner.current = lifetime
    if (!canRead) return
    if (observed.current?.key === key && observed.current.read === read && observed.current.page === refreshSource && observed.current.retry === retry) return
    void Promise.all(event.sources.map(async source => {
      const value = await read(source), original = value.source.envelope
      if (original.messageId !== source.origin.messageId || original.threadId !== source.origin.threadId || original.senderSessionId !== source.origin.senderSessionId ||
        original.recipientSessionId !== source.origin.recipientSessionId || value.dispatch.sourceMessageId !== original.messageId) throw new Error('原工作来源未能核对；关联和原工作面已保留。')
      return { source, value }
    })).then(values => { if (owner.current === lifetime) { observed.current = { key, read, page: refreshSource, retry }; setState({ key, values, issue: null }) } })
      .catch(error => { if (owner.current === lifetime) setState(previous => ({ key, values: previous.key === key ? previous.values : [], issue: error instanceof Error ? error.message : String(error) })) })
    return () => { if (owner.current === lifetime) owner.current = {} }
  }, [key, read, canRead, retry, refreshSource])
  const selected = state.key === key ? state : { values: [], issue: null }
  const first = selected.values[0]?.value, summary = first?.source.envelope.body.split('\n').find(line => line.trim())
  const hasQuestion = selected.values.some(({ value }) => value.dispatch.events.some(event => event.kind === 'question' || event.kind === 'escalation'))
  const reported = selected.values.length > 0 && selected.values.every(({ value }) => value.dispatch.events.some(event => event.kind === 'worker_done'))
  const workerCount = new Set(event.sources.map(source => JSON.stringify([source.origin.hostId, source.origin.recipientSessionId]))).size
  const replies = new Set(selected.values.flatMap(({ source, value }) => value.replies.map(reply => JSON.stringify([source.origin.hostId, reply.envelope.messageId])))).size
  const search = [summary ?? '', ...event.sources.map(source => memberName?.(source) ?? '')].join(' ').toLocaleLowerCase()
  useEffect(() => { onSummary?.(event.id, { key, search, read: selected.values.length === event.sources.length && !selected.issue, reported, question: hasQuestion, replies }) },
    [event.id, key, search, selected.values.length, selected.issue, event.sources.length, reported, hasQuestion, replies, onSummary])
  const thread = expanded ? <div className="mote-work-event__thread" data-mote-work-thread={event.id} hidden={detailHidden}>
      {onOpen && !listPresentation ? <div className="mote-work-event__actions">{event.sources.map(source => <button type="button" key={source.sequence} onClick={() => onOpen(source)}>继续原工作{event.sources.length > 1 ? ` · ${memberName?.(source) ?? '执行者未确认'}` : ''}</button>)}</div> : null}
      {selected.issue ? <p role="status" className="mote-work-event__issue">{selected.issue}<button type="button" onClick={() => setRetry(value => value + 1)}>重读原来源</button></p> : null}
      {selected.values.map(({ source, value }) => {
        const replyName = (sender: string | null) => sender === source.origin.recipientSessionId ? memberName?.(source) ?? sender : sender
        // One flat document per source: the original task as a quoted block, then the reply timeline. No nested disclosures.
        return <section key={source.sequence} className="mote-work-event__source">
        <blockquote className="mote-work-event__assignment"><small>原任务{event.sources.length > 1 ? ` · ${memberName?.(source) ?? '执行者未确认'}` : ''}</small>
          <AgentMarkdown content={value.source.envelope.body} visible={visible && expanded} readOnly /></blockquote>
        {!allReplies && value.replies.length > 3 ? <button type="button" className="mote-conversation__link" onClick={() => setAllReplies(true)}>查看更早的 {value.replies.length - 3} 条原回复</button> : null}
        <ol className="mote-work-event__replies">{(allReplies ? value.replies : value.replies.slice(-3)).map(reply => <li className="mote-work-event__reply" key={reply.envelope.messageId}>
          <small><span className="mote-work-event__sender">{replyName(reply.envelope.senderSessionId)}</span>{recordedTime(reply.envelope.createdAt)}</small>
          <AgentMarkdown content={reply.envelope.body} visible={visible && expanded} readOnly /></li>)}</ol>
        {!value.replies.length ? <p className="mote-conversation__muted">尚未读取到该派工的回复记录。</p> : null}
      </section> })}
      {!selected.values.length && !selected.issue ? <p className="mote-conversation__muted">读取原工作 thread…</p> : null}
      <p className="mote-work-event__provenance">{reported ? '执行者已回报；任务验收另见原工作记录 · ' : ''}来源 {event.sources.map(source => `${source.origin.hostId} / ${source.origin.messageId} / ${source.origin.threadId}`).join('，')}</p>
    </div> : null
  const detail = [memberName?.(event.sources[0]!) ?? '执行者未确认', workerCount > 1 && `${workerCount} 位执行者`,
    reported ? '已回报' : hasQuestion ? '含问题记录' : first ? '已派出' : '待核对', replies > 0 && `${replies} 条回复`].filter(Boolean).join(' · ')
  const row = { title: summary || '工作 Thread', detail, time: recordedTime(event.at), expanded }
  return <article ref={visibility.ref} className="mote-work-event" data-mote-work-event={event.id} data-expanded={expanded}>
    <button type="button" className={listPresentation ? 'mote-work-event__summary--focus focus-context focus-context--card focus-context--list' : 'mote-work-event__summary'} aria-expanded={expanded} onClick={onExpand}>
      {listPresentation ? listPresentation.event(row) : <>
        <ThreadIcon className="mote-work-event__mark" size={16} aria-hidden="true" /><span><strong>{row.title}</strong><small>{detail}</small></span>
        {row.time}<span className="mote-work-event__disclosure" aria-hidden="true">{expanded ? '−' : '+'}</span>
      </>}
    </button>
    {expanded && listPresentation && onOpen ? <ol className="mote-work-event__sources" data-focus-creation-tree>{event.sources.map(source => {
      const name = memberName?.(source) ?? '执行者未确认'
      return <li key={source.sequence} data-focus-card-key={source.sequence} data-focus-creation-depth="1">
        <button type="button" className="mote-conversation-browser__choice focus-context focus-context--card focus-context--list"
          onClick={() => onOpen(source)} aria-label={`继续原工作 · ${name}`}>{listPresentation.source(name)}</button>
      </li>
    })}</ol> : null}
    {expanded ? renderEventActions?.(event) : null}
    {detailHost === undefined ? thread : detailHost && thread ? createPortal(thread, detailHost) : null}
  </article>
}
/** Original dispatch threads, independent of the Main Agent's native reader.
 * Master-detail: one toolbar row (status tabs, search, refresh), a dense list, and the selected thread as a flat document.
 * Narrow containers show the list, then the selected thread full width with a back control. Grouping by day is a list option, not a mode. */
export type MoteThreadView = 'work' | 'private' | 'group' | 'members'
export function MoteWorkThreads({ page, issue, loading, visible, readWork, memberName, onRefresh, onOlder, onOpenWork, members, privateChats, groupThreads, requestedEvent, renderEventActions, listPresentation, view: controlledView, onViewChange, showViews = true, scrollsWork }: {
  page: MoteDialoguePage | null; issue: string | null; loading: boolean; visible: boolean; readWork: MoteWorkReader
  memberName?: ((source: Work) => string) | undefined; onRefresh(): void; onOlder?(): void; onOpenWork(source: Work): void
  /** The host's original member directory, shown as a peer tab instead of a second block under the list. */
  members?: { count: number | null; attention?: boolean | undefined; content(visible: boolean): ReactNode } | undefined
  privateChats?: ((visible: boolean) => ReactNode) | undefined
  groupThreads?: ((visible: boolean) => ReactNode) | undefined
  /** One explicit host navigation to this Mote's original event; no member inference. */
  requestedEvent?: { eventId: string; token: string } | undefined
  renderEventActions?: ((event: MoteWorkEvent) => ReactNode) | undefined
  listPresentation?: WorkListPresentation | undefined
  /** The work section itself scrolls when the host gives it a bounded height. */
  scrollsWork?: boolean
  /** Desktop places these same views in its persistent header; other hosts retain local navigation. */
  view?: MoteThreadView | undefined; onViewChange?: ((view: MoteThreadView) => void) | undefined; showViews?: boolean
}) {
  const viewport = useVisibleWork<HTMLElement>(visible)
  const tabsId = useId()
  const [history, setHistory] = useState(false), [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [localView, setLocalView] = useState<MoteThreadView>('work')
  const view = controlledView ?? localView
  const setView = useCallback((next: MoteThreadView) => { setLocalView(next); if (next !== controlledView) onViewChange?.(next) }, [onViewChange, controlledView])
  const [query, setQuery] = useState(''), [filter, setFilter] = useState<ThreadFilter>('all')
  const [summaries, setSummaries] = useState<Record<string, ThreadSummary>>({})
  const identity = page?.main.identity ? JSON.stringify(page.main.identity) : ''
  useEffect(() => { setExpanded(new Set()); setQuery(''); setFilter('all'); setSummaries({}) }, [identity])
  const events = useMemo(() => moteWorkEvents(page?.links ?? []), [page?.links])
  const onSummary = useCallback((id: string, summary: ThreadSummary) => setSummaries(previous =>
    JSON.stringify(previous[id]) === JSON.stringify(summary) ? previous : { ...previous, [id]: summary }), [])
  const search = query.trim().toLocaleLowerCase(), discovering = Boolean(search || filter !== 'all')
  const knownSummary = (event: MoteWorkEvent) => summaries[event.id]?.key === workKey(event) ? summaries[event.id] : undefined
  const inFilter = (summary: ThreadSummary | undefined, value: ThreadFilter) => value === 'all' || !summary ? true :
    value === 'question' ? summary.question : value === 'reported' ? summary.reported : !summary.read
  const matches = (event: MoteWorkEvent) => {
    const summary = knownSummary(event)
    if (!summary) return true // Keep the exact unread source discoverable until its own read returns.
    return (!search || summary.search.includes(search)) && inFilter(summary, filter)
  }
  const count = (value: ThreadFilter) => events.filter(event => { const summary = knownSummary(event); return summary ? inFilter(summary, value) && (!search || summary.search.includes(search)) : value === 'all' }).length
  const pending = events.filter(event => !knownSummary(event)?.read).length
  const matched = events.filter(matches).length
  // The open thread is the most recently opened one; the list keeps every expanded card's DOM so reads are not repeated.
  const [selected, setSelected] = useState<string | null>(null)
  useEffect(() => { setSelected(null) }, [identity])
  const requested = useRef<{ token: string; settled: boolean } | null>(null)
  if (requestedEvent && requested.current?.token !== requestedEvent.token) requested.current = { token: requestedEvent.token, settled: false }
  useEffect(() => {
    if (!visible || !requestedEvent || requested.current?.settled || !events.some(event => event.id === requestedEvent.eventId)) return
    requested.current!.settled = true
    setView('work'); setQuery(''); setFilter('all')
    setExpanded(previous => new Set(previous).add(requestedEvent.eventId)); setSelected(requestedEvent.eventId)
  }, [visible, requestedEvent?.token, events])
  useEffect(() => {
    if (!visible || !requestedEvent || requested.current?.settled) return
    const cancel = () => { if (requested.current?.token === requestedEvent.token) requested.current.settled = true }
    const node = viewport.ref.current
    node?.addEventListener('pointerdown', cancel, true); node?.addEventListener('keydown', cancel, true)
    return () => { node?.removeEventListener('pointerdown', cancel, true); node?.removeEventListener('keydown', cancel, true) }
  }, [visible, requestedEvent?.token, events])

  // The active detail stays mounted in one pane. CSS lays it out beside or after the original row.
  const [pane, setPane] = useState<HTMLElement | null>(null)
  const open = selected && expanded.has(selected) ? selected : null
  const shownOpen = open !== null && events.some(event => event.id === open && matches(event))
  useMoteThreadReadingAnchor(pane, viewport.visible && view === 'work' && shownOpen ? open : null)
  const localTabs = showViews && Boolean(members || privateChats || groupThreads)
  const panelId = (value: MoteThreadView) => `${tabsId}-${value}`
  const tabId = (value: MoteThreadView) => `${panelId(value)}-tab`
  const panelProps = (value: MoteThreadView, label: string) => localTabs
    ? { role: 'tabpanel', id: panelId(value), 'aria-labelledby': tabId(value) }
    : { role: 'tabpanel', 'aria-label': label }
  const tabs: TabOption<MoteThreadView>[] = [
    { value: 'work', panelId: panelId('work'), button: { id: tabId('work') }, label: <>委派工作<span>{events.length}</span></> },
  ]
  if (groupThreads) tabs.push({ value: 'group', panelId: panelId('group'), button: { id: tabId('group') }, label: 'Club' })
  if (privateChats) tabs.push({ value: 'private', panelId: panelId('private'), button: { id: tabId('private') }, label: '外部交互' })
  if (members) tabs.push({ value: 'members', panelId: panelId('members'), button: { id: tabId('members'), 'data-attention': members.attention || undefined },
    label: <>空间成员{members.count === null ? null : <span>{members.count}</span>}</> })
  const toggle = (id: string) => {
    setExpanded(previous => { const next = new Set(previous); if (next.has(id)) { next.delete(id); if (selected === id) setSelected(null) } else { next.add(id); setSelected(id) } return next })
  }
  let previousDay = ''
  return <section ref={viewport.ref} className="mote-conversation mote-threads" data-workbench-reading-scroll={scrollsWork && view === 'work' || undefined}
    data-mote-threads={identity || undefined} data-view={view} data-detail={shownOpen ? 'open' : undefined}>
    <header className="mote-threads__toolbar" hidden={!localTabs && view !== 'work'}>
      {localTabs ? <Tabs className="mote-threads__views" aria-label="Threads 内容" options={tabs} value={view} onValueChange={setView} /> : null}
      <div className="mote-threads__filters" role="group" aria-label="按回报记录筛选" hidden={view !== 'work'}>{([
        ['all', '全部'], ['question', '含问题'], ['reported', '已回报'], ['unconfirmed', '待核对']
      ] as const).map(([value, label]) => {
        const total = count(value)
        return <button type="button" key={value} aria-pressed={filter === value} aria-label={label} data-count={total}
          aria-description={`${total} 项`} onClick={() => setFilter(value)}>{label}<span aria-hidden="true">{total}</span></button>
      })}</div>
      <label className="mote-threads__search" hidden={view !== 'work'}><SearchIcon size={14} aria-hidden="true" /><TextInput aria-label="查找工作标题或执行者" placeholder="查找" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <nav className="mote-conversation__navigation" aria-label="Threads 浏览方式">
        {view === 'work' ? <><button type="button" aria-pressed={!history} onClick={() => setHistory(false)}>工作列表</button>
        <button type="button" aria-pressed={history} onClick={() => setHistory(true)}>事件历史</button></> : null}
        {view === 'work' ? <button type="button" className="mote-conversation__refresh" onClick={onRefresh} disabled={loading} aria-label={loading ? '正在读取' : '刷新'} title="刷新">{loading ? '正在读取…' : '刷新'}</button> : null}
      </nav>
    </header>
    {issue && view === 'work' ? <p role="status" className="mote-conversation__issue">{issue} 原工作与输入仍保留。</p> : null}
    {privateChats ? <div className="mote-threads__private" {...panelProps('private', '外部交互')} hidden={view !== 'private'}>{privateChats(visible && view === 'private')}</div> : null}
    {groupThreads ? <div className="mote-threads__group" {...panelProps('group', 'Club')} hidden={view !== 'group'}>{groupThreads(visible && view === 'group')}</div> : null}
    {members ? <div className="mote-threads__members" {...panelProps('members', '空间成员')} hidden={view !== 'members'}>{members.content(visible && view === 'members')}</div> : null}
    <div className="mote-threads__work" {...(localTabs || members ? panelProps('work', '委派工作') : {})} hidden={view !== 'work'}>
    {discovering ? <p className="mote-threads__scope" role="status">在已载入的 {events.length} 项工作中查找{pending ? ` · ${pending} 项资料待核对` : ''}{page?.next ? ' · 可继续读取更早工作' : ''}</p> : null}
    {open && shownOpen ? <button type="button" className="mote-threads__back" onClick={() => toggle(open)}>
      <DisclosureIcon size={12} aria-hidden="true" />返回工作列表</button> : null}
    <div className="mote-threads__body">
    <ol className={`mote-threads__list${history ? ' mote-threads__list--history' : ''}`} data-task-layout={listPresentation ? 'list' : undefined}>{[...events].reverse().map(event => {
      const date = event.at === null ? null : new Date(event.at), valid = date && Number.isFinite(date.getTime())
      const day = valid ? date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '日期未记录'
      const shown = matches(event), heading = history && shown && previousDay !== day
      if (shown) previousDay = day
      return <li key={event.id} hidden={!shown} data-selected={open === event.id || undefined} data-focus-card-key={listPresentation ? event.id : undefined}>{heading ? <h3 className="mote-threads__day">{day}</h3> : null}
        <WorkEventCard key={event.id} event={event} read={readWork} visible={visible && view === 'work'} discovering={discovering && viewport.visible} memberName={memberName} onOpen={onOpenWork} refreshSource={page} onSummary={onSummary} renderEventActions={renderEventActions}
          listPresentation={listPresentation} expanded={expanded.has(event.id)} onExpand={() => toggle(event.id)} detailHost={open === event.id ? pane : undefined} detailHidden={!shown} />
      </li>
    })}</ol>
    <div ref={setPane} className="mote-threads__pane" aria-live="polite">
      {shownOpen ? null : <p className="mote-threads__pane-empty">{events.length ? '选择左侧一项工作，在这里阅读原任务与回复。' : ''}</p>}
    </div>
    </div>
    {events.length > 0 && !matched ? <p className="mote-conversation__muted">没有匹配的已载入工作。{pending ? '部分原资料尚未确认，可重新读取。' : page?.next ? '可继续读取更早的工作。' : '试试其他标题或执行者。'}</p> : null}
    {!events.length ? <p className="mote-conversation__muted">{loading ? '读取工作 threads…' : members ? '还没有已关联的工作。成员的原对话在「空间成员」中。' : '还没有已关联的工作事件。'}</p> : null}
    {page?.next ? <button type="button" className="mote-conversation__link" onClick={onOlder}>更早的工作事件</button> : null}
    </div>
  </section>
}

function EarlierSource({ source, ...props }: Parameters<typeof EarlierConversation>[0]) {
  const [open, setOpen] = useState(false), [original, setOriginal] = useState(false)
  // A handover reads as a quiet divider in the one continuous conversation, not a separate card.
  return <details className="mote-conversation__source" data-transition={source.period?.end?.kind ?? 'unknown'} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span className="mote-conversation__source-line"><span className="mote-conversation__source-rule" aria-hidden="true" />
      <span className="mote-conversation__source-title">此前的主对话<DisclosureIcon className="mote-conversation__source-chevron" size={12} aria-hidden="true" /></span>
      <span className="mote-conversation__source-rule" aria-hidden="true" /></span>
      <span className="mote-conversation__source-meta">{moteConversationPeriodLabel(source.period)} · {moteConversationTransitionLabel(source.period)}</span></summary>
    {source.period ? <><MotePeriodConversation {...props} source={source} visible={props.visible && open} onOpenOriginal={() => setOriginal(true)} />
      {original && <details open><summary>原 Agent 对话 · 完整 Session</summary><EarlierConversation {...props} source={source} visible={props.visible && open} /></details>}</> : <>
      <p className="mote-conversation__muted">此来源未记录主角色的消息切点。展开查看原 Session 全段；轮转后的其他工作也可能在内。</p>
      <EarlierConversation {...props} source={source} visible={props.visible && open} /></>}
  </details>
}

export type MoteInlineWork = {
  readWork: MoteWorkReader
  memberName?(source: Work): string
  onOpenWork?(source: Work): void
  onShowThreads?(): void
}

/** Related work is a disclosure after this original dialogue, never a fabricated message/time anchor. */
function InlineWorkThreads({ page, actor, visible, work }: { page: MoteDialoguePage; actor: ConversationRef; visible: boolean; work: MoteInlineWork }) {
  const events = useMemo(() => moteWorkEvents(page.links).filter(event => event.sources.some(source => sameActor(source.main, actor))), [page.links, actor.hostId, actor.agentSessionId])
  const [open, setOpen] = useState(false), [presented, setPresented] = useState(false), [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const identity = JSON.stringify([page.main.identity, actor])
  useEffect(() => { setOpen(false); setPresented(false); setExpanded(new Set()) }, [identity])
  if (!events.length) return null
  return <details className="mote-conversation__related" data-mote-related-work={identity} open={open} onToggle={event => {
    setOpen(event.currentTarget.open); if (event.currentTarget.open) setPresented(true)
  }}>
    <summary><ThreadIcon size={16} aria-hidden="true" /><span>相关工作 Threads</span><span className="mote-conversation__related-count">{events.length}</span><DisclosureIcon className="mote-conversation__related-chevron" size={14} aria-hidden="true" /></summary>
    {presented ? <div className="mote-conversation__related-body" hidden={!open}>{events.map(event => <WorkEventCard key={event.id} event={event} read={work.readWork} visible={visible && open}
      memberName={work.memberName} onOpen={work.onOpenWork} refreshSource={page} expanded={expanded.has(event.id)} onExpand={() => setExpanded(previous => {
        const next = new Set(previous); next.has(event.id) ? next.delete(event.id) : next.add(event.id); return next
      })} />)}
      {work.onShowThreads ? <button type="button" className="mote-conversation__link" onClick={work.onShowThreads}>查看全部 Threads</button> : null}
    </div> : null}
  </details>
}

/** Discussion retains Main sources and a compact disclosure of exactly linked work. */
export function MoteConversationThreads({ page, issue, actor, name, visible, enabled = true, conversationClient, renderCurrent, onOlder, onOpenPrevious, readingGeometry, describeSpeaker, mainAvatar, work }: {
  page: MoteDialoguePage | null; issue: string | null; actor: ConversationRef | null; name: string; visible: boolean; enabled?: boolean
  conversationClient: ConversationViewClient | null
  mainAvatar?: ((size?: number) => ReactNode) | undefined
  work?: MoteInlineWork | undefined
  onOlder?(): void
  onOpenPrevious?(source: Source, invoker: HTMLElement): void
  renderCurrent(insertions: readonly ConversationRecordInsertion[]): ReactNode; readingGeometry?: ConversationReadingGeometry; describeSpeaker?: DescribeSpeaker
}) {
  const decorated = enabled && actor != null
  const main = decorated ? page?.main.current : null
  const current = Boolean(actor && main && sameActor(actor, { hostId: main.hostId, agentSessionId: main.sessionId }))
  const sourceKey = JSON.stringify([page?.main.target, actor])
  const sources = useMemo(() => {
    if (!decorated || !actor || onOpenPrevious) return []
    const unique = new Map<string, Source>()
    for (const link of [...page?.links ?? []].reverse()) if (link.kind === 'main' && (link.period ? link.period.roleRevision !== page?.main.roleRevision : !sameActor(actor, { hostId: link.reference.hostId, agentSessionId: link.reference.sessionId }))) {
      const key = link.period?.id ?? JSON.stringify([link.roleRevision, link.operationId]); if (!unique.has(key)) unique.set(key, link)
    }
    return [...unique.values()]
  }, [decorated, onOpenPrevious, page?.links, actor?.hostId, actor?.agentSessionId])
  const previous = onOpenPrevious && current && page ? motePreviousMainSource(page.links, page.main.roleRevision) : undefined
  // The current body keeps one parent and child slot when Mote qualification
  // temporarily disappears. Neutral presentation grants no Mote source reads.
  return <div className={decorated ? 'mote-conversation' : undefined} data-mote-discussion={decorated ? page?.main.identity?.moteId : undefined}>
    {decorated && issue ? <p role="status" className="mote-conversation__issue">{issue} 原对话与输入仍可用。</p> : null}
    {current && !onOpenPrevious ? sources.map(source => <EarlierSource key={JSON.stringify([sourceKey, source.period?.id ?? [source.roleRevision, source.operationId]])} source={source} client={conversationClient} visible={visible && decorated} name={name} geometry={readingGeometry} describeSpeaker={describeSpeaker} mainAvatar={mainAvatar} />) : null}
    {previous && onOpenPrevious ? <div className="mote-conversation__previous mote-conversation__source-line">
      <span className="mote-conversation__source-rule" aria-hidden="true" />
      <span className="mote-conversation__source-meta">{moteConversationTransitionLabel(previous.period)}</span>
      <button type="button" className="mote-conversation__link" onClick={event => onOpenPrevious(previous, event.currentTarget)}>查看上一轮<DisclosureIcon size={13} aria-hidden="true" /></button>
      <span className="mote-conversation__source-rule" aria-hidden="true" />
    </div> : null}
    {renderCurrent([])}
    {current && page && work && actor ? <InlineWorkThreads key={sourceKey} page={page} actor={actor} visible={visible && decorated} work={work} /> : null}
    {current && page?.next && onOlder ? <button type="button" className="mote-conversation__link" onClick={onOlder}>更早的主对话来源</button> : null}
  </div>
}
