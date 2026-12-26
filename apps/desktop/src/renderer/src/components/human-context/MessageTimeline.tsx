import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { HumanSource } from '@agentmux/core'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { ConversationLatestButton } from '@agentmux/client-ui/components/ConversationLatestButton'
import { ConversationDisclosures, createConversationDisclosures } from '@agentmux/client-ui/components/ConversationParts'
import { contextSystemSender } from '@agentmux/core/context-capabilities'
import { MessageSearchBar, useMessageSearch } from './MessageSearch'
import { hasPendingCollection, sourceKey } from '../../lib/context-source'
import { HumanMessage, ThreadLink, ReadingVisible, editedMessage, hasSavedText, missingBody, threadCount } from './HumanMessage'
import { MessageMediaSession, MatchTerm, mediaRevision, MessageMediaScope } from './MessageContent'
import { type Message, autoImages, readMessages, repairMessages, timeLabel, useInboxPages } from './inboxPages'
import { useEarlierPages, type HistoryPage } from './earlierPages'
import { createReadingMemory, useReadingPosition } from './readingPosition'
import { ArchiveBrowser, type ArchiveSearch, type Location } from './ArchiveBrowser'
import { ThreadHistory } from './ThreadHistory'
import { chatWindow } from './messageThreads'
import { useSavedTopic } from './savedTopic'
import './MessageTimeline.css'

export { createReadingMemory }
const emptyRows: Message[] = []

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

function dateBreak(event: Message, previous: Message | undefined) {
  return (!previous || timeLabel(previous.at, day) !== timeLabel(event.at, day)) && <div className="hi-day">{timeLabel(event.at, day)}</div>
}

function continues(row: Message, previous?: Message) {
  return !!previous && row.senderId !== contextSystemSender && row.senderId === previous.senderId && row.senderName === previous.senderName &&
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
  memory?: ReturnType<typeof createReadingMemory> | undefined
  readingRevision?: string | undefined
  liveKey?: number | undefined
  hidden?: boolean | undefined
  refreshKey?: number
  searchAll?(query: string, origin: HTMLElement): void
}

export function MessageTimeline(props: TimelineProps) {
  const [archive, browse] = useState<ArchiveSearch & { target?: Location | 'unavailable' | undefined; check?: number }>()
  const target = archive?.target
  const [latest, restart] = useState(0)
  // Collection advances the source revision on every page. Only the first
  // write, throttled progress and final receipt should refresh a reader.
  const snapshot = JSON.stringify([props.refreshKey, props.liveKey, props.readingRevision ?? props.item.revision,
    props.item.selfSenderId, props.item.canReadRichHistory, archive?.check])
  const archiveButton = useRef<HTMLButtonElement>(null)
  const origin = useRef<HTMLElement | null>(null)
  function backToArchive() {
    if (archive) browse({ ...archive, target: undefined, ...(target === 'unavailable' && { check: (archive.check ?? 0) + 1 }) })
    requestAnimationFrame(() => {
      const button = origin.current
      if (button?.isConnected) button.focus({ preventScroll: true })
    })
  }
  function close() {
    browse(undefined)
    requestAnimationFrame(()=>archiveButton.current?.focus({preventScroll:true}))
  }
  return <MessageMediaSession source={props.item.source}>
    <div className="hi-reader" hidden={!!archive}>
      <Reader key={latest} {...props} hidden={!!archive || !!props.hidden} fromLatest={latest > 0} browse={browse} archiveButton={archiveButton}/>
    </div>
    {archive && <ArchiveBrowser snapshot={snapshot} item={props.item} initial={archive} visible={!target && !props.hidden}
      close={close} open={target => {
        origin.current = document.activeElement as HTMLElement
        browse({ ...archive, target })
      }}/>}
    {archive && target && <LocatedMessages {...props} memory={undefined} onImport={undefined} anchor={target} hitTerm={target === 'unavailable' ? undefined : target.hitTerm}
      onExpired={() => browse({ ...archive, target: 'unavailable' })}
      back={backToArchive} latest={() => { restart(n => n + 1); close() }} />}
  </MessageMediaSession>
}

type LocatedPage = Awaited<ReturnType<typeof readMessages>>
type LocationOptions = { initial?: LocatedPage; expectedVersion?: string; hitTerm?: string | undefined; onExpired?(): void }

export function LocatedMessages({ back, latest, heading, anchor, linked, ...props }: TimelineProps & LocationOptions & {
  anchor: Location | 'unavailable'; linked?: boolean; back(): void; latest?(): void; heading?: React.ReactNode
}) {
  return <div className="hi-reader hi-context-reader" onKeyDown={event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) { event.stopPropagation(); back() }
  }}>
    <div className="hi-search-summary">
      <button className="hi-link" autoFocus={!linked} onClick={back}>
        <SemanticIcon name="navigation.back" size={14}/>{linked ? 'Back to chat' : anchor === 'unavailable' ? 'Refresh saved results' : 'Back to saved results'}
      </button>
      {heading}
      {latest && <button className="hi-link" onClick={latest}>Latest</button>}
    </div>
    {anchor === 'unavailable'
      ? <p className="hi-info" role="alert">Couldn’t open this version. Refresh saved results to check the original search.</p>
      : <Reader {...props} anchor={anchor} />}
  </div>
}

function Reader({ item, collected, onImport, collecting = false, memory, readingRevision: published, liveKey, hidden, refreshKey = 0, anchor,
  initial, expectedVersion, hitTerm, onExpired, fromLatest, browse, archiveButton, searchAll }: TimelineProps & LocationOptions & {
  anchor?: Location
  fromLatest?: boolean
  archiveButton?: React.RefObject<HTMLButtonElement | null>
  browse?(value: ArchiveSearch): void
}) {
  const { adapterId, accountId, channelId } = item.source
  const key = sourceKey(item.source)
  const [saved] = useState(() => fromLatest ? undefined : memory?.restore(key, item.revision))
  const [localDisclosures] = useState(createConversationDisclosures)
  const [threadDisclosures] = useState(createConversationDisclosures)
  // Only the connector can map a composite account to its native sender.
  const self = item.selfSenderId
  const visible = useRef(!hidden)
  useLayoutEffect(() => { visible.current = !hidden }, [hidden])
  // Negotiate once for the original location. A rejected recheck of an
  // already verified page must not reopen an expired version in another mode.
  const supportsNewer = useRef(initial && initial.newer !== undefined)
  const load = useCallback(async (after?: number, beforeAt?: number, legacy?: boolean, _format?: unknown, current?: () => boolean,
    newer?: NonNullable<LocatedPage['newer']>, checkpoint?: string | false) => {
    const result = await readMessages({ adapterId, accountId, channelId }, after, beforeAt, legacy, anchor?.sequence, item.canReadRichHistory,
      (initial || anchor?.hitTerm !== undefined) && current ? () => visible.current && current() : undefined, expectedVersion, newer, supportsNewer.current, checkpoint)
    if (anchor && !newer && after === undefined && current?.()) supportsNewer.current = result.newer !== undefined
    return result
  }, [adapterId, accountId, channelId, anchor, item.canReadRichHistory, initial, expectedVersion])
  const { canReadRichHistory } = item
  const readingRevision = published ?? item.revision
  const previous = useRef({ hidden, collected, refreshKey, liveKey, readingRevision, canReadRichHistory, refreshing: false })
  const last = previous.current
  const progressed = readingRevision !== last.readingRevision
  const requested = !hidden && (collected && !last.collected || refreshKey !== last.refreshKey ||
    published !== undefined && progressed)
  // A live directory may already have replaced the collection receipt while
  // this reader was hidden. Its new revision still needs a window check.
  const changed = !hidden && (last.liveKey !== liveKey || last.canReadRichHistory !== canReadRichHistory ||
    !initial && (!!anchor || !!last.hidden) && progressed)
  // Schedule a replacement before releasing a suspended first page.
  const page = useInboxPages(load, hidden || requested && !anchor, initial, repairMessages)
  const { refresh, recheck } = page
  const resuming = !!last.hidden && page.readingFirst
  const refreshing = requested || !!last.hidden && changed || last.refreshing && (page.busy || page.checking)
  useEffect(() => {
    if (hidden) { previous.current.hidden = true; return }
    if (requested && !anchor) refresh()
    else if ((changed || requested) && !resuming) recheck()
    previous.current = { hidden, collected, refreshKey, liveKey, readingRevision, canReadRichHistory, refreshing }
  }, [hidden, anchor, changed, requested, resuming, collected, refreshKey, liveKey, readingRevision, canReadRichHistory, refreshing, refresh, recheck])
  const [expanded, expand] = useState(saved?.expanded ?? false)
  const [selected, select] = useState(saved?.selected)
  const back = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const savedTopic = useSavedTopic(item, page.items, page.next !== null, !!anchor, selected, refreshKey, refreshing || !!hidden || page.checking)
  const { rows, byMessage, paged } = savedTopic.timeline
  const original = anchor && savedTopic.timeline.byId.get(anchor.id)
  // Archive results may be metadata-only. A cross-chat hit is tied to
  // verified saved content, including its copy in the opened thread.
  const expired = !!anchor && (page.invalid || page.items.length > 0 && original?.sequence !== anchor.sequence ||
    !!initial && (!!original?.deleted || !!expectedVersion && !!original?.retained || selected === anchor.id && !!savedTopic.references?.invalid))
  useLayoutEffect(() => {
    if (expired) onExpired?.()
  }, [expired, onExpired])
  const search = useMessageSearch(rows, saved)
  const { query, hooks, term, filtering, inResults, landing } = search
  // Searches and explicit locations must still display the exact reply.
  const pinned = search.reveal?.id ?? anchor?.id
  const chat = useMemo(() => inResults ? undefined : chatWindow(rows, byMessage, pinned),
    [inResults, pinned, rows, byMessage])
  const messages = chat?.messages ?? search.messages
  const gallery = useMemo(() => chat?.summaries.size
    ? messages.filter(row => !chat.summaries.has(row)) : messages, [chat, messages])
  function highlightHit(event: Message, card: React.ReactNode) {
    return hitTerm && event.sequence === anchor?.sequence
      ? <MatchTerm.Provider value={filtering ? term : hitTerm}>{card}</MatchTerm.Provider> : card
  }
  const active = savedTopic.topic
  // Viewing a Hook hit in context must keep even a metadata-only row visible.
  const details = useMemo(() => rows.filter(missingBody), [rows])
  const withText = useMemo(() => details.length ? rows.filter(hasSavedText).length : 0, [rows, details])
  const unavailable = !filtering ? details : []
  const pendingImport = hasPendingCollection(item)
  const allMissing = unavailable.length > 0 && unavailable.length === rows.length
  const folded = allMissing && !expanded && !active && !anchor

  const exact = useMemo(() => anchor && { id:anchor.id,offset:80 },[anchor])
  const stream = useReadingPosition('chat', folded ? emptyRows : messages, search.scope, saved?.stream ?? exact, landing, chat?.collapsed, !!page.newer)
  // A neighborhood scan borrows the stream cursor. Indexed thread reads own a separate one.
  const scan = useEarlierPages(page, hidden ? { scope: '', count: 0, limit: 0 } : savedTopic.pageRows
    ? { scope: 'thread:' + selected, count: savedTopic.pageRows.length, limit: threadPageLimit }
    : search.earlier, hidden)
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
  // When a quoted original also owns a separate topic, focus it here
  // without switching the selected reply into that other conversation.
  const focus = selected && active?.kind === 'reply' && active.root && byMessage.get(active.root.id) !== active &&
    savedTopic.timeline.byId.get(selected)?.parentId === active.root.id ? active.root.id : selected
  // Only an explicit excerpt click requests a new landing. A refresh or
  // restored selection must leave the reader's current offset alone.
  const [threadLanding, landThread] = useState<{ owner: string; id: string; offset: number }>()
  const withinThread = selected && threadLanding?.owner === selected ? threadLanding : undefined
  const thread = useReadingPosition('thread', active?.rows ?? emptyRows, focus, saved?.thread,
    withinThread)
  function jumpToParent(id: string) {
    if (!selected) return
    thread.log.current?.focus({ preventScroll: true })
    landThread({ owner: selected, id, offset: 40 })
  }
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
  const indexed = !!savedTopic.topicId && !!(savedTopic.current || item.canReadRichHistory)
  const checked = !indexed || !!savedTopic.current && !savedTopic.current.busy && !savedTopic.current.error
  const topicAfter = savedTopic.current?.cursor?.after
  useLayoutEffect(() => () => {
    if (reading.current) memory?.remember(key, { ...reading.current, stream: mainAnchor.current, thread: threadAnchor.current })
  }, [memory, key, mainAnchor, threadAnchor])

  // Seek the selected message in chat, then a displaced reply in its index.
  // Each cursor gets the same bounded search and a manual continuation.
  const seek = useRef<{ first: Message | undefined; thread: string | undefined; after: number; pages: number } | undefined>(undefined)
  const [paused, pause] = useState<'chat' | 'thread'>()
  useEffect(() => {
    if (hidden || expired || refreshing || page.checking || page.busy || page.error || scan.running) return
    const target = savedTopic.referenceTarget
    const reference = target && threadAnchor.current && (threadAnchor.current.id === target.parentId ||
      threadAnchor.current.id === target.threadId)
    const missingReply = !reference && threadAnchor.current && !active?.rows.some(row => row.id === threadAnchor.current?.id)
    const chat = page.next !== null && (mainAnchor.current && !paged.has(mainAnchor.current.id) ||
      filteredHit.current && !paged.has(filteredHit.current) ||
      selected && (!active || !indexed && missingReply))
    const topic = !chat && active && indexed && missingReply ? selected : undefined
    if (!chat) {
      filteredHit.current = undefined
      if (selected && !active) select(undefined)
      if (mainAnchor.current && !messages.some(row => row.id === mainAnchor.current?.id)) stream.latest()
      if (topic && !checked) return
    }
    const after = chat ? page.next : topic ? topicAfter : undefined
    if (after === undefined || after === null) {
      seek.current = undefined
      pause(undefined)
      if (missingReply && checked) thread.latest()
      return
    }
    const last = seek.current
    const pages = last && last.first === page.items[0] && last.thread === topic ? last.pages : 0
    if (pages >= threadPageLimit) { pause(topic ? 'thread' : 'chat'); return }
    if (pages && last?.after === after) return
    seek.current = { first: page.items[0], thread: topic, after, pages: pages + 1 }
    if (topic) savedTopic.read()
    else page.more()
  }, [hidden, expired, refreshing, page.checking, page.items, page.next, page.busy, page.error, selected, active,
    indexed, checked, topicAfter, paged, messages, scan.running, savedTopic.referenceTarget])

  const returnTo = useRef<string>(undefined)
  useLayoutEffect(() => {
    if (selected) returnTo.current = chat?.collapsed.get(selected) ?? selected
  }, [selected, chat])
  useLayoutEffect(() => {
    if (selected && trigger.current) back.current?.focus({ preventScroll: true })
    else if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true })
    else if (trigger.current) {
      // Paging can replace the summary that opened this thread with its root.
      const row = Array.from(stream.entries.current?.children ?? []).find(node =>
        node.getAttribute('data-message-id') === returnTo.current)
      const button = row?.querySelector<HTMLButtonElement>('.hi-open-thread')
      const target = button ?? stream.log.current
      target?.focus({ preventScroll: true })
    }
    if (!selected) trigger.current = null
  }, [selected, stream.entries, stream.log])

  if (expired) return onExpired ? null : <p className="hi-info" role="alert">This saved message changed or is unavailable. Open the original link again.</p>
  const earlier = page.busy && !page.forwarding || page.error ? <p className="hi-info" role={page.error ? 'alert' : 'status'}>
    {page.error || 'Reading saved messages…'} <Button onClick={page.retry}>Retry</Button>
  </p> : page.next !== null && <>
    {paused === 'chat' && <p className="hi-info" role="status">Reading position not found yet. Load earlier messages to continue.</p>}
    <button className="hi-earlier hi-link" onClick={page.more}>
      <SemanticIcon name="navigation.up" size={13} aria-hidden="true" />{page.legacy ? 'Load earlier changes' : 'Earlier messages'}
    </button>
  </>

  function earlierAtTop(view: HTMLElement) {
    if (!hidden && !inResults && !page.busy && !page.error && page.next !== null && !folded && view.scrollTop < 72) page.more()
  }
  function readNewer() {
    // The browser can clamp a landing near the bottom. Pin where the reader
    // actually landed before adding enough space to reach the requested offset.
    stream.pinVisible()
    page.forward()
  }
  function newerAtBottom(view: HTMLElement) {
    if (!hidden && !inResults && !page.busy && !page.error && !page.forwardError && page.newer &&
        view.scrollHeight - view.scrollTop - view.clientHeight < 72) readNewer()
  }

  const previews = !hidden && !refreshing && !anchor && autoImages(item)
  return <ReadingVisible.Provider value={!hidden && !refreshing}>
    <MessageMediaScope previewRevision={item.revision} autoImages={previews} source={item.source} revision={mediaRevision(item)} rows={gallery}><div className="hi-timeline" data-thread={!!active} data-refreshing={refreshing || undefined}>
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
      <div className="hi-log" data-folded={folded} data-app-page-viewport={hidden || folded ? undefined : 'main'}
        ref={stream.log} tabIndex={0} aria-label="Saved messages" role="region"
        onScroll={({ currentTarget }) => {
          const upward = stream.scroll(currentTarget)
          if (upward) earlierAtTop(currentTarget)
          else if (upward === false) newerAtBottom(currentTarget)
        }}
        onWheel={({ currentTarget, deltaY }) => {
          if (deltaY < 0 && currentTarget.scrollTop <= 0) earlierAtTop(currentTarget)
          if (deltaY > 0 && currentTarget.scrollHeight - currentTarget.scrollTop <= currentTarget.clientHeight + 1) newerAtBottom(currentTarget)
        }}>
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
          <ConversationDisclosures.Provider value={memory?.disclosures ?? localDisclosures}>
          <MatchTerm.Provider value={term}><div ref={stream.entries} style={stream.window.style}>{!folded && stream.window.map((event, index, layout) => {
            const thread = byMessage.get(event.id)
            const summary = chat?.summaries.has(event)
            const topic = thread && {
              thread, selected: active === thread, preview: !!chat, open(button: HTMLButtonElement, id?: string) {
                scan.stop()
                trigger.current = button
                const target = id && paged.has(id) && byMessage.get(id) === thread ? id : undefined
                landThread(target ? { owner: target, id: target, offset: 40 } : undefined)
                select(target ?? event.id)
              }
            }
            const prior = messages[index - 1]
            const focused = selected ? chat?.collapsed.get(selected) ?? selected : landing?.id
            return <div key={event.sequence} {...layout} data-selected={focused ? event.id === focused : event.sequence === anchor?.sequence} data-message-id={event.id}>
              {dateBreak(event, prior)}
              {summary && topic
                ? <ThreadLink {...topic} summary event={event} account={self} parent={savedTopic.parent(event)} />
                : highlightHit(event, <HumanMessage canReadEdits={item.enabled && item.retention === 'full'} findSender={findSender} source={item.source} revision={mediaRevision(item)} self={self} event={event} parent={savedTopic.parent(event)}
                showInChat={inResults ? button => {
                  scan.stop()
                  select(undefined)
                  search.open(event.id, button, stream.log.current)
                } : undefined}
                continuation={event.sequence !== anchor?.sequence && !term && !hooks && !thread && !!prior && !byMessage.has(prior.id) && continues(event, prior)}
                topic={topic} />)}
            </div>
          })}</div></MatchTerm.Provider>
          {!inResults && page.newer && (page.forwardError
            ? <p className="hi-info" role="alert">{page.forwardError} <Button onClick={readNewer}>Retry newer messages</Button></p>
            : <button className="hi-earlier hi-link hi-newer" disabled={page.busy} onClick={readNewer}>
              <SemanticIcon name="navigation.down" size={13} aria-hidden="true" />
              {page.forwarding ? 'Reading newer messages…' : 'Newer messages'}
            </button>)}
          </ConversationDisclosures.Provider>
        </div>
      </div>
    </div>
    {active && <aside className="hi-thread" aria-label="Message thread" key={selected}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); select(undefined) } }}>
      <header>
        <button ref={back} className="hi-link" aria-label="Back to messages" title="Back to messages"
          onClick={() => select(undefined)}><SemanticIcon name="navigation.back" size={16} aria-hidden="true" />Messages</button>
        <h3>{active.kind === 'reply' ? 'Replies' : 'Thread'}</h3>
        <small>{threadCount(active)} loaded</small>
        {thread.jump && <ConversationLatestButton label={thread.jump === 'Latest' ? 'Latest reply' : thread.jump} onClick={thread.latest} />}
      </header>
      <div className="hi-thread-log" data-app-page-viewport={hidden ? undefined : 'thread'}
        tabIndex={0} role="region" aria-label="Thread messages" ref={thread.log}
        onScroll={({ currentTarget }) => thread.scroll(currentTarget)}>
        <div>
          {paused === 'thread' && <p className="hi-info" role="status">Reading position not found yet. Load earlier thread messages to continue.</p>}
          {!page.legacy && <ThreadHistory item={item} lookup={savedTopic} selected={selected}
            stop={scan.stop} refresh={() => { scan.stop(); refresh() }} canBrowse={page.next !== null || !!anchor} />}
          {(!savedTopic.current || savedTopic.current.error || !active.root) && <EarlierReplies page={page} scan={scan} />}
          {!active.root && <p className="hi-info">Thread root not identified in loaded messages.</p>}
          <MessageMediaScope previewRevision={item.revision} autoImages={previews} source={item.source} revision={mediaRevision(item)} rows={active.rows}>
          <ConversationDisclosures.Provider value={threadDisclosures}>
          <div ref={thread.entries} style={thread.window.style}>{thread.window.map((event, index, layout) => <div key={event.sequence} {...layout} data-reply={event !== active.root}
            data-selected={event.id === (withinThread?.id ?? focus)} data-message-id={event.id}>
            {dateBreak(event, active.rows[index - 1])}
            {highlightHit(event, <HumanMessage canReadEdits={item.enabled && item.retention === 'full'} findSender={findSender} source={item.source} revision={mediaRevision(item)} self={self} event={event}
              parent={savedTopic.parent(event)}
              jumpToParent={event.parentId && event.parentId !== event.id && event.parentId !== active.root?.id &&
                byMessage.get(event.parentId) === active ? jumpToParent : undefined}
              continuation={active.rows[index - 1] !== active.root && continues(event, active.rows[index - 1])} />)}
          </div>)}</div>
          </ConversationDisclosures.Provider>
          </MessageMediaScope>
        </div>
      </div>
    </aside>}
  </div></MessageMediaScope>
  </ReadingVisible.Provider>
}
