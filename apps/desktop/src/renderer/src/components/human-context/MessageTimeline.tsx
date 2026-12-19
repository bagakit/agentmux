import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { HumanSource } from '@agentmux/core'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { ConversationLatestButton } from '@agentmux/client-ui/components/ConversationLatestButton'
import { MessageSearchBar, useMessageSearch } from './MessageSearch'
import { sourceKey } from '../../lib/context-source'
import { HumanMessage, editedMessage, hasSavedText, missingBody, threadCount } from './HumanMessage'
import { MessageMediaSession, MatchTerm, mediaRevision, MessageMediaScope } from './MessageContent'
import { type Message, autoImages, readMessages, timeLabel, useInboxPages } from './inboxPages'
import { useEarlierPages, type HistoryPage } from './earlierPages'
import { createReadingMemory, useReadingPosition } from './readingPosition'
import { ArchiveBrowser, type ArchiveSearch } from './ArchiveBrowser'
import { ThreadHistory } from './ThreadHistory'
import { useSavedTopic } from './savedTopic'
import './MessageTimeline.css'

export { createReadingMemory }
const emptyRows: Message[] = []

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

function dateBreak(event: Message, previous: Message | undefined) {
  return (!previous || timeLabel(previous.at, day) !== timeLabel(event.at, day)) && <div className="hi-day">{timeLabel(event.at, day)}</div>
}

function continues(row: Message, previous?: Message) {
  return !!previous && row.senderId === previous.senderId && row.senderName === previous.senderName &&
    !row.deleted && !previous.deleted && !row.retained && !previous.retained &&
    row.kind !== 'document' && previous.kind !== 'document' && !editedMessage(row) && row.at - previous.at < 300_000 &&
    new Date(row.at).toDateString() === new Date(previous.at).toDateString()
}

function DetailsOverview({ rows, withText, onImport, pending, collecting, folded, toggle }: {
  rows: Message[]; withText: number; onImport: (() => void) | undefined; pending: boolean; collecting: boolean
  folded: boolean; toggle: (() => void) | undefined
}) {
  const hits = rows.reduce((count, row) => count + (row.hooks?.length ? 1 : 0), 0)
  return <div className="hi-details">
    <div>
      <strong>{rows.length} {rows.length === 1 ? 'message' : 'messages'} loaded without saved text</strong>
      {hits > 0 && <p>{hits} with Hook activity</p>}
      {withText > 0 && <p>{withText} {withText === 1 ? 'message' : 'messages'} loaded with saved text</p>}
    </div>
    {onImport && <Button variant="primary" disabled={collecting} onClick={onImport}>
      {pending ? 'Review pending import' : 'Choose dates to import'}
    </Button>}
    {toggle && <button className="hi-link" aria-expanded={!folded} onClick={toggle}>
      {folded ? 'Show details' : 'Hide details'}
      <SemanticIcon name={folded ? 'navigation.down' : 'navigation.up'} size={13} aria-hidden="true" />
    </button>}
  </div>
}

const threadPageLimit = 3

/** Follow the conversation's one local cursor. Closing the keyed thread retires
 * the search. A page already in flight still belongs to the conversation. */
function EarlierReplies({ page, scan }: { page: HistoryPage; scan: ReturnType<typeof useEarlierPages> }) {
  if (page.error) return <p className="hi-info" role="alert">{page.error} <Button onClick={page.retry}>Retry</Button></p>
  if (page.busy || scan.running) return <p className="hi-info" role="status">{scan.running ? 'Looking for earlier replies…' : 'Reading saved messages…'}</p>
  if (page.next === null) return null
  return <>
    {scan.paused && <p className="hi-info" role="status">No replies in the last {threadPageLimit} pages checked.</p>}
    <button className="hi-earlier hi-link" title={'Check up to ' + threadPageLimit + ' more pages of saved messages.'}
      onClick={scan.start}>Find earlier replies</button>
  </>
}

type TimelineProps = {
  item: HumanSource; collected: boolean; onImport?: (() => void) | undefined; collecting?: boolean | undefined
  memory?: ReturnType<typeof createReadingMemory>
  progressKey?: number | undefined
  liveKey?: number | undefined
  hidden?: boolean | undefined
  refreshKey?: number
  searchAll?(query: string, origin: HTMLElement): void
}

export function MessageTimeline(props: TimelineProps) {
  const [archive, browse] = useState<ArchiveSearch>()
  const [target, jump] = useState<Message>()
  const [latest, restart] = useState(0)
  // A location requires the exact saved version. The search owns its
  // continuation and can reconcile a new snapshot without remounting.
  const location = JSON.stringify([props.refreshKey, props.item.revision, props.progressKey])
  const snapshot = JSON.stringify([location, props.liveKey, props.item.selfSenderId, props.item.canReadRichHistory])
  const archiveButton = useRef<HTMLButtonElement>(null)
  const origin = useRef<HTMLElement | null>(null)
  function backToArchive() {
    jump(undefined)
    requestAnimationFrame(()=>origin.current?.focus({preventScroll:true}))
  }
  function close() {
    browse(undefined)
    requestAnimationFrame(()=>archiveButton.current?.focus({preventScroll:true}))
  }
  return <MessageMediaSession source={props.item.source}>
    <div className="hi-reader" hidden={!!archive}>
      <Reader key={latest} {...props} hidden={props.hidden || !!archive} fromLatest={latest > 0} browse={browse} archiveButton={archiveButton}/>
    </div>
    {archive && <ArchiveBrowser snapshot={snapshot} item={props.item} initial={archive} visible={!props.hidden && !target}
      close={close} open={row => { origin.current = document.activeElement as HTMLElement; jump(row) }}/>}
    {target && <LocatedMessages key={location} item={props.item} collected={props.collected} anchor={target} liveKey={props.liveKey} hidden={props.hidden}
      back={backToArchive} latest={() => { restart(n => n + 1); jump(undefined); close() }} />}
  </MessageMediaSession>
}

type LocatedPage = Awaited<ReturnType<typeof readMessages>>
type Location = { initial?: LocatedPage; expectedVersion?: string; hitTerm?: string; onExpired?(): void }

export function LocatedMessages({ back, latest, heading, ...props }: TimelineProps & Location & {
  anchor: Message; back(): void; latest?(): void; heading?: React.ReactNode
}) {
  return <div className="hi-reader hi-context-reader" onKeyDown={event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) { event.stopPropagation(); back() }
  }}>
    <div className="hi-search-summary">
      <button className="hi-link" autoFocus onClick={back}>
        <SemanticIcon name="navigation.back" size={14}/>Back to saved results
      </button>
      {heading}
      {latest && <button className="hi-link" onClick={latest}>Latest</button>}
    </div>
    <Reader {...props} />
  </div>
}

function Reader({ item, collected, onImport, collecting = false, memory, progressKey, liveKey, hidden, refreshKey = 0, anchor,
  initial, expectedVersion, hitTerm, onExpired, fromLatest, browse, archiveButton, searchAll }: TimelineProps & Location & {
  anchor?: Message
  fromLatest?: boolean
  archiveButton?: React.RefObject<HTMLButtonElement | null>
  browse?(value: ArchiveSearch): void
}) {
  const { adapterId, accountId, channelId } = item.source
  const key = sourceKey(item.source)
  const [saved] = useState(() => fromLatest ? undefined : memory?.restore(key, item.revision))
  // Only the connector can map a composite account to its native sender.
  const self = item.selfSenderId
  const visible = useRef(!hidden)
  useLayoutEffect(() => { visible.current = !hidden }, [hidden])
  const load = useCallback((after?: number, beforeAt?: number, legacy?: boolean, _format?: unknown, current?: () => boolean) =>
    readMessages({ adapterId, accountId, channelId }, after, beforeAt, legacy, anchor?.sequence, item.canReadRichHistory,
      initial && current ? () => visible.current && current() : undefined, expectedVersion),
    [adapterId, accountId, channelId, anchor, item.canReadRichHistory, initial, expectedVersion])
  const page = useInboxPages(load, initial)
  const { refresh, recheck } = page
  const lastUpdate = useRef(liveKey)
  useEffect(() => {
    if (hidden) return
    if (lastUpdate.current !== liveKey) recheck()
    lastUpdate.current = liveKey
  }, [hidden, liveKey, recheck])
  const previous = useRef({ collected, refreshKey, progressKey, refreshing: false })
  const requested = collected && !previous.current.collected || refreshKey !== previous.current.refreshKey ||
    progressKey !== undefined && progressKey !== previous.current.progressKey
  const refreshing = requested || previous.current.refreshing && page.busy
  useEffect(() => {
    if (requested) refresh()
    previous.current = { collected, refreshKey, progressKey, refreshing }
  }, [collected, refreshKey, progressKey, requested, refreshing, refresh])
  const [expanded, expand] = useState(saved?.expanded ?? false)
  const [selected, select] = useState(saved?.selected)
  const back = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const savedTopic = useSavedTopic(item, page.items, page.next !== null, !!anchor, selected, refreshKey, refreshing)
  const { rows, byMessage, paged } = savedTopic.timeline
  const original = anchor && savedTopic.timeline.byId.get(anchor.id)
  const expired = !!onExpired && !!anchor && (page.invalid || original?.sequence !== anchor.sequence ||
    !!original.deleted || !!original.retained || selected === anchor.id && !!savedTopic.references?.invalid)
  useLayoutEffect(() => {
    if (expired) onExpired?.()
  }, [expired, onExpired])
  const search = useMessageSearch(rows, saved)
  const { query, hooks, term, filtering, inResults, messages, landing } = search
  function highlightHit(event: Message, card: React.ReactNode) {
    return hitTerm && event.sequence === anchor?.sequence
      ? <MatchTerm.Provider value={filtering ? term : hitTerm}>{card}</MatchTerm.Provider> : card
  }
  const active = savedTopic.topic
  // Viewing a Hook hit in context must keep even a metadata-only row visible.
  const details = useMemo(() => rows.filter(missingBody), [rows])
  const withText = useMemo(() => details.length ? rows.filter(hasSavedText).length : 0, [rows, details])
  const unavailable = !filtering ? details : []
  const pendingImport = item.more || item.coverage === 'partial' && !!item.range
  const allMissing = unavailable.length > 0 && unavailable.length === rows.length
  const folded = allMissing && !expanded && !active && !anchor

  const exact = useMemo(() => anchor && { id:anchor.id,offset:80 },[anchor])
  const stream = useReadingPosition('chat', folded ? emptyRows : messages, search.scope, saved?.stream ?? exact, landing)
  // A neighborhood scan borrows the stream cursor. Indexed thread reads own a separate one.
  const scan = useEarlierPages(page, hidden ? { scope: '', count: 0, limit: 0 } : savedTopic.pageRows
    ? { scope: 'thread:' + selected, count: savedTopic.pageRows.length, limit: threadPageLimit }
    : search.earlier)
  const findSender = browse && ((id: string, label: string) => {
    scan.stop()
    browse({ query: '', hooks: false, author: { id, label } })
  })
  function filter(value: string, only: boolean) {
    scan.stop()
    select(undefined)
    search.change(value, only, stream.anchor.current)
  }
  function backToResults() {
    select(undefined)
    search.back()
  }
  const thread = useReadingPosition('thread', active?.rows ?? emptyRows, selected, saved?.thread)
  const filteredHit = useRef(saved?.filteredHit)
  const reading = useRef(saved)
  useLayoutEffect(() => {
    if (query !== saved?.query || hooks !== saved?.hooks) filteredHit.current = undefined
    reading.current = { revision: item.revision, query, hooks, expanded, selected, reveal: search.reveal,
      filteredHit: filteredHit.current ?? (filtering ? search.results.at(-1)?.id : undefined),
      stream: undefined, thread: undefined }
  })
  const mainAnchor = stream.anchor
  const threadAnchor = thread.anchor
  useLayoutEffect(() => () => {
    if (reading.current) memory?.remember(key, { ...reading.current, stream: mainAnchor.current, thread: threadAnchor.current })
  }, [memory, key, mainAnchor, threadAnchor])

  // A fresh first page may no longer contain the old viewport or thread.
  // Bound automatic local reads as for Find earlier replies, then leave the
  // original cursor available for the reader to continue manually.
  const seek = useRef<{ first: Message | undefined; after: number; pages: number } | undefined>(undefined)
  const [paused, pause] = useState(false)
  useEffect(() => {
    if (hidden || expired || page.busy || page.error || scan.running) return
    const target = savedTopic.referenceTarget
    const reference = target && threadAnchor.current && (threadAnchor.current.id === target.parentId ||
      threadAnchor.current.id === target.threadId)
    const pending = mainAnchor.current && !paged.has(mainAnchor.current.id) ||
      filteredHit.current && !paged.has(filteredHit.current) ||
      selected && (!active || !reference && threadAnchor.current && !active.rows.some(row => row.id === threadAnchor.current?.id))
    if (!pending || page.next === null) {
      filteredHit.current = undefined
      seek.current = undefined
      pause(false)
      if (selected && !active) select(undefined)
      if (mainAnchor.current && !messages.some(row => row.id === mainAnchor.current?.id)) stream.latest()
      if (!reference && threadAnchor.current && !active?.rows.some(row => row.id === threadAnchor.current?.id)) thread.latest()
      return
    }
    const last = seek.current
    const pages = last && last.first === page.items[0] ? last.pages : 0
    if (pages >= threadPageLimit) { pause(true); return }
    if (pages && last?.after === page.next) return
    seek.current = { first: page.items[0], after: page.next, pages: pages + 1 }
    page.more()
  }, [hidden, expired, page.items, page.next, page.busy, page.error, selected, active, paged, messages, scan.running, savedTopic.referenceTarget])

  useLayoutEffect(() => {
    if (selected && trigger.current) back.current?.focus({ preventScroll: true })
    else if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true })
  }, [selected])

  if (expired) return null
  const earlier = page.busy || page.error ? <p className="hi-info" role={page.error ? 'alert' : 'status'}>
    {page.error || 'Reading saved messages…'} <Button onClick={page.retry}>Retry</Button>
  </p> : page.next !== null && <>
    {paused && <p className="hi-info" role="status">Reading position not found yet. Load earlier messages to continue.</p>}
    <button className="hi-earlier hi-link" onClick={page.more}>
      <SemanticIcon name="navigation.up" size={13} aria-hidden="true" />{page.legacy ? 'Load earlier changes' : 'Earlier messages'}
    </button>
  </>

  function earlierAtTop(view: HTMLElement) {
    if (!hidden && !inResults && !page.busy && !page.error && page.next !== null && !folded && view.scrollTop < 72) page.more()
  }

  const previews = !hidden && !anchor && autoImages(item)
  return <MessageMediaScope previewRevision={item.revision} autoImages={previews} source={item.source} revision={mediaRevision(item)} rows={rows}><div className="hi-timeline" data-thread={!!active}>
    <div className="hi-stream" onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.defaultPrevented || e.key !== 'Escape' || (!filtering && !active)) return
      e.preventDefault()
      e.stopPropagation()
      if (active) select(undefined)
      else {
        if (search.reveal) backToResults()
        else filter('', false)
        search.input.current?.focus({ preventScroll: true })
      }
    }}>
      <MessageSearchBar search={search} page={page} scan={scan} threadOpen={!!active}
        filter={filter} backToResults={backToResults} searchAll={searchAll}>
        {browse && <button className="hi-open-archive" ref={archiveButton} aria-label="Search saved history"
          title="Search saved history by sender, date, media, files or links" onClick={() => { scan.stop(); browse({query,hooks}) }}>
          <SemanticIcon name="object.history" size={15} aria-hidden="true" /><span>History</span>
        </button>}
        {!anchor && !folded && stream.jump && <ConversationLatestButton label={stream.jump} onClick={stream.latest} />}
      </MessageSearchBar>
      <div className="hi-log" data-folded={folded} ref={stream.log} tabIndex={0} aria-label="Saved messages" role="region"
        onScroll={({ currentTarget }) => { if (stream.scroll(currentTarget)) earlierAtTop(currentTarget) }}
        onWheel={({ currentTarget, deltaY }) => { if (deltaY < 0 && currentTarget.scrollTop <= 0) earlierAtTop(currentTarget) }}>
        <div>
          {!inResults && earlier}
          {!messages.length && !page.error && !page.busy && !scan.running && <p className="hi-info">{hooks ? 'No matching Hook receipts on the loaded versions.'
            : term ? 'No matches in the loaded messages.' : collecting ? 'Collecting messages…' : 'No saved messages yet.'}
            {!collecting && !hooks && !term && onImport && <Button disabled={collecting} onClick={onImport}>
              {pendingImport ? 'Review pending import' : 'Choose dates to import'}
            </Button>}
          </p>}
          {unavailable.length > 0 && <DetailsOverview rows={unavailable} withText={withText} onImport={onImport} pending={pendingImport}
            collecting={collecting} folded={folded}
            toggle={allMissing ? () => { select(undefined); expand(folded) } : undefined} />}
          <MatchTerm.Provider value={term}><div ref={stream.entries} style={stream.window.style}>{!folded && stream.window.map((event, index, layout) => {
            const thread = byMessage.get(event.id)
            const prior = messages[index - 1]
            const focused = selected ?? landing?.id
            return <div key={event.sequence} {...layout} data-selected={focused ? event.id === focused : event.sequence === anchor?.sequence} data-message-id={event.id}>
              {dateBreak(event, prior)}
              {highlightHit(event, <HumanMessage findSender={findSender} source={item.source} revision={mediaRevision(item)} self={self} event={event} parent={savedTopic.parent(event)}
                showInChat={inResults ? button => {
                  scan.stop()
                  select(undefined)
                  search.open(event.id, button, stream.log.current)
                } : undefined}
                continuation={event.sequence !== anchor?.sequence && !term && !hooks && !thread && !!prior && !byMessage.has(prior.id) && continues(event, prior)}
                topic={thread && {
                  thread, selected: active === thread, open(button) { scan.stop(); trigger.current = button; select(event.id) }
                }} />)}
            </div>
          })}</div></MatchTerm.Provider>
        </div>
      </div>
    </div>
    {active && <aside className="hi-thread" aria-label="Message thread" key={selected}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); select(undefined) } }}>
      <header>
        <button ref={back} className="hi-link" aria-label="Back to messages" title="Back to messages"
          onClick={() => select(undefined)}><SemanticIcon name="navigation.back" size={16} aria-hidden="true" />Messages</button>
        <h3>Thread</h3>
        <small>{threadCount(active)} loaded</small>
        {thread.jump && <ConversationLatestButton label={thread.jump === 'Latest' ? 'Latest reply' : thread.jump} onClick={thread.latest} />}
      </header>
      <div className="hi-thread-log" tabIndex={0} role="region" aria-label="Thread messages" ref={thread.log}
        onScroll={({ currentTarget }) => thread.scroll(currentTarget)}>
        <div>
          {!page.legacy && <ThreadHistory item={item} lookup={savedTopic} selected={selected}
            stop={scan.stop} refresh={() => { scan.stop(); refresh() }} canBrowse={page.next !== null || !!anchor} />}
          {(!savedTopic.current || savedTopic.current.error || !active.root) && <EarlierReplies page={page} scan={scan} />}
          {!active.root && <p className="hi-info">Thread root not identified in loaded messages.</p>}
          <MessageMediaScope previewRevision={item.revision} autoImages={previews} source={item.source} revision={mediaRevision(item)} rows={active.rows}>
          <div ref={thread.entries} style={thread.window.style}>{thread.window.map((event, index, layout) => <div key={event.sequence} {...layout} data-reply={event !== active.root}
            data-selected={event.id === selected} data-message-id={event.id}>
            {dateBreak(event, active.rows[index - 1])}
            {highlightHit(event, <HumanMessage findSender={findSender} source={item.source} revision={mediaRevision(item)} self={self} event={event}
              continuation={active.rows[index - 1] !== active.root && continues(event, active.rows[index - 1])} />)}
          </div>)}</div>
          </MessageMediaScope>
        </div>
      </div>
    </aside>}
  </div></MessageMediaScope>
}
