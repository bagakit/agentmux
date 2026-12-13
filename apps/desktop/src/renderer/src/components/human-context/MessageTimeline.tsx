import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { HumanSource } from '@agentmux/core'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { ConversationLatestButton } from '@agentmux/client-ui/components/ConversationLatestButton'
import { SearchInput } from '@agentmux/client-ui/input'
import { sourceKey } from '../settings/context/ContextConversation'
import { HumanMessage, editedMessage, messageLabel, missingBody, threadCount } from './HumanMessage'
import { MatchTerm, PreviewRevocations } from './MessageContent'
import { type Message, readMessages, useInboxPages } from './inboxPages'
import { messageTimeline } from './messageThreads'
import { useEarlierPages, type HistoryPage } from './earlierPages'
import { createReadingMemory, useReadingPosition, type Anchor } from './readingPosition'
import './MessageTimeline.css'

export { createReadingMemory }
const emptyRows: Message[] = []

const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

function dateBreak(event: Message, previous: Message | undefined) {
  return (!previous || day.format(previous.at) !== day.format(event.at)) && <div className="hi-day">{day.format(event.at)}</div>
}

function continues(row: Message, previous?: Message) {
  return !!previous && row.senderId === previous.senderId && row.senderName === previous.senderName &&
    !row.deleted && !previous.deleted && !row.retained && !previous.retained &&
    row.kind !== 'document' && previous.kind !== 'document' && !editedMessage(row) && row.at - previous.at < 300_000 &&
    new Date(row.at).toDateString() === new Date(previous.at).toDateString()
}

function DetailsOverview({ rows, onImport, pending, collecting, folded, toggle }: {
  rows: Message[]; onImport: (() => void) | undefined; pending: boolean; collecting: boolean
  folded: boolean; toggle: (() => void) | undefined
}) {
  const hits = rows.reduce((count, row) => count + (row.hooks?.length ? 1 : 0), 0)
  return <div className="hi-details">
    <div>
      <strong>Message text unavailable</strong>
      <p>{rows.length} {rows.length === 1 ? 'message' : 'messages'} loaded without text
        {hits > 0 && ' · ' + hits + ' with Hook activity'}</p>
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
function EarlierReplies({ page, count }: {
  page: HistoryPage; count: number
}) {
  const scan = useEarlierPages(page, 'thread', count, threadPageLimit)
  if (page.error) return <p className="hi-info" role="alert">{page.error} <Button onClick={page.retry}>Retry</Button></p>
  if (page.busy || scan.running) return <p className="hi-info" role="status">{scan.running ? 'Looking for earlier replies…' : 'Reading saved messages…'}</p>
  if (page.next === null) return null
  return <>
    {scan.paused && <p className="hi-info" role="status">No replies in the last {threadPageLimit} pages checked.</p>}
    <button className="hi-earlier hi-link" title={'Check up to ' + threadPageLimit + ' more pages of saved messages.'}
      onClick={scan.start}>Find earlier replies</button>
  </>
}

export function MessageTimeline({ item, collected, onImport, collecting = false, memory, refreshKey = 0 }: {
  item: HumanSource; collected: boolean; onImport?: (() => void) | undefined; collecting?: boolean | undefined
  memory?: ReturnType<typeof createReadingMemory>
  refreshKey?: number
}) {
  const { adapterId, accountId, channelId } = item.source
  const key = sourceKey(item.source)
  const [saved] = useState(() => memory?.restore(key, item.revision))
  const [revocations] = useState(() => new EventTarget())
  // Only the connector can map a composite account to its native sender.
  const self = item.selfSenderId
  const load = useCallback((after?: number, beforeAt?: number, legacy?: boolean) =>
    readMessages({ adapterId, accountId, channelId }, after, beforeAt, legacy),
    [adapterId, accountId, channelId])
  const page = useInboxPages(load)
  const { refresh } = page
  const previous = useRef({ collected, refreshKey })
  useEffect(() => {
    if (collected && !previous.current.collected || refreshKey !== previous.current.refreshKey) refresh()
    previous.current = { collected, refreshKey }
  }, [collected, refreshKey, refresh])
  const [query, search] = useState(saved?.query ?? '')
  const [hooks, onlyHooks] = useState(saved?.hooks ?? false)
  const [expanded, expand] = useState(saved?.expanded ?? false)
  const [selected, select] = useState(saved?.selected)
  const back = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const term = query.toLowerCase().trim()
  const { rows, byMessage, byId } = useMemo(() => messageTimeline(page.items), [page.items])
  const [reveal, show] = useState<Anchor>()
  const [landing, land] = useState<Anchor>()
  const resultButton = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const chatPosition = useRef<Anchor | undefined>(undefined)
  const filtering = !!term || hooks
  const scope = JSON.stringify([term, hooks])
  const results = useMemo(() => !filtering ? rows : rows.filter(row => (!hooks || row.hooks?.length) &&
    (!term || [messageLabel(row), row.senderId, row.senderName, row.id].some(text => text?.toLowerCase().includes(term)) ||
      row.parts?.some(part => part.kind === 'link' && part.href.toLowerCase().includes(term)))), [rows, hooks, term, filtering])
  const messages = reveal ? rows : results
  const active = selected && byId.has(selected) ? byMessage.get(selected) : undefined
  // Viewing a Hook hit in context must keep even a metadata-only row visible.
  const unavailable = !filtering ? rows.filter(missingBody) : []
  const allMissing = unavailable.length > 0 && unavailable.length === rows.length
  const folded = allMissing && !expanded && !active
  const parent = (event: Message) => event.parentId ? byId.get(event.parentId) : undefined

  const stream = useReadingPosition(folded ? emptyRows : messages, reveal ? 'context' : scope, saved?.stream, false, landing)
  const scan = useEarlierPages(page, scope, results.length, 5, added => {
    // Older hits are prepended. Start at the closest new match, not the oldest page.
    const closest = results[added - 1]
    if (closest) land({ id: closest.id, offset: 36 })
  })
  function filter(value: string, only: boolean) {
    if (!filtering) chatPosition.current = stream.anchor.current
    scan.stop()
    show(undefined)
    select(undefined)
    land(!value.trim() && !only ? reveal ? stream.anchor.current : chatPosition.current : undefined)
    search(value)
    onlyHooks(only)
  }
  function showInChat(id: string, button: HTMLButtonElement) {
    const top = stream.log.current?.getBoundingClientRect().top ?? 0
    const offset = (button.closest('article, [role="article"]') ?? button).getBoundingClientRect().top - top
    scan.stop()
    select(undefined)
    show({ id, offset })
    land({ id, offset: Math.min(140, (stream.log.current?.clientHeight ?? 0) / 4) })
  }
  function backToResults() {
    land(reveal)
    show(undefined)
    select(undefined)
  }
  useLayoutEffect(() => {
    if (reveal) resultButton.current?.focus({ preventScroll: true })
  }, [reveal])
  const thread = useReadingPosition(active?.rows ?? emptyRows, selected, saved?.thread, true)
  const filteredHit = useRef(saved?.filteredHit)
  const reading = useRef(saved)
  useLayoutEffect(() => {
    if (query !== saved?.query || hooks !== saved?.hooks) filteredHit.current = undefined
    reading.current = { revision: item.revision, query, hooks, expanded, selected,
      filteredHit: filteredHit.current ?? (hooks || term ? messages.at(-1)?.id : undefined),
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
    if (page.busy || page.error || scan.running) return
    const pending = mainAnchor.current && !byId.has(mainAnchor.current.id) ||
      filteredHit.current && !byId.has(filteredHit.current) ||
      selected && (!active || threadAnchor.current && !byId.has(threadAnchor.current.id))
    if (!pending || page.next === null) {
      filteredHit.current = undefined
      seek.current = undefined
      pause(false)
      if (selected && !active) select(undefined)
      if (mainAnchor.current && !messages.some(row => row.id === mainAnchor.current?.id)) stream.latest()
      if (threadAnchor.current && !active?.rows.some(row => row.id === threadAnchor.current?.id)) thread.latest()
      return
    }
    const last = seek.current
    const pages = last && last.first === page.items[0] ? last.pages : 0
    if (pages >= threadPageLimit) { pause(true); return }
    if (pages && last?.after === page.next) return
    seek.current = { first: page.items[0], after: page.next, pages: pages + 1 }
    page.more()
  }, [page.items, page.next, page.busy, page.error, selected, active, byId, messages, scan.running])

  useLayoutEffect(() => {
    if (selected && trigger.current) back.current?.focus({ preventScroll: true })
    else if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true })
  }, [selected])

  const inResults = filtering && !reveal
  const earlier = page.busy || page.error ? <p className="hi-info" role={page.error ? 'alert' : 'status'}>
    {page.error || 'Reading saved messages…'} <Button onClick={page.retry}>Retry</Button>
  </p> : page.next !== null && <>
    {paused && <p className="hi-info" role="status">Reading position not found yet. Load earlier messages to continue.</p>}
    <button className="hi-earlier hi-link" onClick={page.more}>
      <SemanticIcon name="navigation.up" size={13} aria-hidden="true" />{page.legacy ? 'Load earlier changes' : 'Earlier messages'}
    </button>
  </>

  function earlierAtTop(view: HTMLElement) {
    if (!inResults && !page.busy && !page.error && page.next !== null && !folded && view.scrollTop < 72) page.more()
  }

  return <PreviewRevocations.Provider value={revocations}><div className="hi-timeline" data-thread={!!active}>
    <div className="hi-stream" onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.defaultPrevented || e.key !== 'Escape' || !filtering && !active) return
      e.preventDefault()
      e.stopPropagation()
      if (active) select(undefined)
      else {
        if (reveal) backToResults()
        else filter('', false)
        input.current?.focus({ preventScroll: true })
      }
    }}>
      <div className="hi-toolbar">
        <SearchInput ref={input} aria-label="Search loaded messages" clearLabel="Clear message search"
          value={query} spellCheck={false} placeholder="Search this chat" onValueChange={value => filter(value, hooks)}
          onKeyDown={e => {
            if (e.key === 'Enter' && inResults && !scan.running && !active) {
              e.preventDefault()
              scan.start()
            }
          }} />
        {!folded && stream.jump && <ConversationLatestButton label={stream.jump} onClick={stream.latest} />}
        <button aria-pressed={hooks} title="Hook times show when the batch was recorded for this version." onClick={() => filter(query, !hooks)}>Hook matches</button>
        <button className="icon-button" aria-label="Refresh messages" title="Refresh messages"
          disabled={page.busy} onClick={() => { scan.stop(); refresh() }}>
          <SemanticIcon name="action.refresh" size={15} />
        </button>
      </div>
      {filtering && <div className="hi-search-summary">
        {reveal ? <button className="hi-link" aria-label="Back to results" ref={resultButton} onClick={backToResults}>
          <SemanticIcon name="navigation.back" size={13} />Back to results
        </button> : <>
          <span role="status">{results.length} {results.length === 1 ? 'match' : 'matches'} · {rows.length} checked</span>
          {page.error ? <span role="alert">{page.error} <Button onClick={page.retry}>Retry</Button></span> :
            scan.running ? <button className="hi-link" onClick={scan.stop}>Stop searching</button> :
            page.next !== null ? <button className="hi-link" aria-label="Search earlier messages"
              title="Search up to 5 earlier pages on this device. Press Enter in the search field."
              disabled={page.busy || !!active} onClick={scan.start}>
              <SemanticIcon name="navigation.up" size={13} />{scan.paused ? 'Keep searching' : 'Search earlier'}
            </button> : !page.busy && <span>Start of saved history</span>}
        </>}
        <button className="hi-link" onClick={() => filter('', false)}>Done</button>
      </div>}
      <div className="hi-log" data-folded={folded} ref={stream.log} tabIndex={0} aria-label="Saved messages" role="region"
        onScroll={({ currentTarget }) => { if (stream.scroll(currentTarget)) earlierAtTop(currentTarget) }}
        onWheel={({ currentTarget, deltaY }) => { if (deltaY < 0 && currentTarget.scrollTop <= 0) earlierAtTop(currentTarget) }}>
        <div>
          {!inResults && earlier}
          {!messages.length && !page.error && !page.busy && !scan.running && <p className="hi-info">{hooks ? 'No matching Hook receipts on the loaded versions.'
            : term ? 'No matches in the loaded messages.' : 'No saved messages yet.'}
            {!hooks && !term && onImport && <Button disabled={collecting} onClick={onImport}>
              {item.coverage === 'partial' ? 'Review pending import' : 'Choose dates to import'}
            </Button>}
          </p>}
          {unavailable.length > 0 && <DetailsOverview rows={unavailable} onImport={onImport} pending={item.coverage === 'partial'}
            collecting={collecting} folded={folded}
            toggle={allMissing ? () => { select(undefined); expand(folded) } : undefined} />}
          <MatchTerm.Provider value={term}><div ref={stream.entries}>{!folded && messages.map((event, index) => {
            const thread = byMessage.get(event.id)
            const prior = messages[index - 1]
            return <div key={event.sequence} data-selected={event.id === (selected ?? landing?.id)} data-message-id={event.id}>
              {dateBreak(event, prior)}
              <HumanMessage source={item.source} revision={item.revision} self={self} event={event} parent={parent(event)}
                showInChat={inResults ? button => showInChat(event.id, button) : undefined}
                continuation={!term && !hooks && !thread && !!prior && !byMessage.has(prior.id) && continues(event, prior)}
                topic={thread && {
                  thread, selected: active === thread, open(button) { scan.stop(); trigger.current = button; select(event.id) }
                }} />
            </div>
          })}</div></MatchTerm.Provider>
        </div>
      </div>
    </div>
    {active && <aside className="hi-thread" aria-label="Message thread" key={selected}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); select(undefined) } }}>
      <header>
        <button ref={back} className="icon-button" aria-label="Back to messages" title="Back to messages"
          onClick={() => select(undefined)}><SemanticIcon name="navigation.back" size={16} /></button>
        <h3>Thread</h3>
        <small>{threadCount(active)} loaded</small>
        {thread.jump && <ConversationLatestButton label={thread.jump === 'Latest' ? 'Latest reply' : thread.jump} onClick={thread.latest} />}
      </header>
      <div className="hi-thread-log" tabIndex={0} role="region" aria-label="Thread messages" ref={thread.log}
        onScroll={({ currentTarget }) => thread.scroll(currentTarget)}>
        <div>
          <EarlierReplies page={page} count={active.rows.length} />
          {!active.root && <p className="hi-info">Thread root not identified in loaded messages.</p>}
          <div ref={thread.entries}>{active.rows.map((event, index) => <div key={event.sequence} data-reply={event !== active.root}
            data-selected={event.id === selected} data-message-id={event.id}>
            {dateBreak(event, active.rows[index - 1])}
            <HumanMessage source={item.source} revision={item.revision} self={self} event={event}
              continuation={active.rows[index - 1] !== active.root && continues(event, active.rows[index - 1])} />
          </div>)}</div>
        </div>
      </div>
    </aside>}
  </div></PreviewRevocations.Provider>
}
