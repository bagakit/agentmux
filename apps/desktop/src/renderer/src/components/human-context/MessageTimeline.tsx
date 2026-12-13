import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { HumanSource } from '@agentmux/core'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { ConversationLatestButton } from '@agentmux/client-ui/components/ConversationLatestButton'
import { SearchInput } from '@agentmux/client-ui/input'
import { HumanMessage, editedMessage, messageLabel, missingBody, threadCount } from './HumanMessage'
import { type Message, readMessages, useInboxPages } from './inboxPages'
import { messageTimeline } from './messageThreads'
import './MessageTimeline.css'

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
  page: ReturnType<typeof useInboxPages<Message, number>>; count: number
}) {
  const [scan, setScan] = useState<{ after: number; left: number; count: number; first: Message | undefined }>()
  const [missAt, setMissAt] = useState<number>()
  useEffect(() => {
    if (!scan) return
    if (page.busy) return
    if (page.error || page.items[0] !== scan.first || count !== scan.count || page.next === null) {
      setScan(undefined)
    } else if (page.next !== scan.after) {
      if (scan.left > 0) {
        setScan({ ...scan, after: page.next, left: scan.left - 1 })
        page.more()
      } else {
        setScan(undefined)
        setMissAt(page.next)
      }
    }
  }, [scan, page, count])

  if (page.error) return <p className="hi-info" role="alert">{page.error} <Button onClick={page.retry}>Retry</Button></p>
  if (page.busy || scan) return <p className="hi-info" role="status">{scan ? 'Looking for earlier replies…' : 'Reading saved messages…'}</p>
  if (page.next === null) return null
  return <>
    {missAt === page.next && <p className="hi-info" role="status">No replies in the last {threadPageLimit} pages checked.</p>}
    <button className="hi-earlier hi-link" title={'Check up to ' + threadPageLimit + ' more pages of saved messages.'}
      onClick={() => {
        if (page.next === null) return
        setScan({ after: page.next, count, first: page.items[0], left: threadPageLimit - 1 })
        page.more()
      }}>Find earlier replies</button>
  </>
}

export function MessageTimeline({ item, collected, onImport, collecting = false }: {
  item: HumanSource; collected: boolean; onImport?: (() => void) | undefined; collecting?: boolean | undefined
}) {
  const { adapterId, accountId, channelId } = item.source
  // Only the connector can map a composite account to its native sender.
  const self = item.selfSenderId
  const load = useCallback((after?: number) => readMessages({ adapterId, accountId, channelId }, after),
    [adapterId, accountId, channelId])
  const page = useInboxPages(load)
  const { refresh } = page
  const previous = useRef(collected)
  useEffect(() => {
    if (collected && !previous.current) refresh()
    previous.current = collected
  }, [collected, refresh])
  const [query, search] = useState('')
  const [hooks, onlyHooks] = useState(false)
  const [expanded, expand] = useState(false)
  const [selected, select] = useState<string>()
  const [aboveLatest, showLatest] = useState(false)
  const log = useRef<HTMLDivElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const term = query.toLowerCase().trim()
  const { rows, byMessage, byId } = useMemo(() => messageTimeline(page.items), [page.items])
  const messages = rows.filter(row => (!hooks || row.hooks?.length) &&
    (!term || [messageLabel(row), row.senderId, row.senderName, row.id].some(text =>
      text?.toLowerCase().includes(term))))
  const active = selected && byId.has(selected) ? byMessage.get(selected) : undefined
  // A policy change can leave a mix of earlier saved text and later details.
  // Never hide an explicit search, a Hook match, or an open thread behind the summary.
  const unavailable = !term && !hooks ? rows.filter(missingBody) : []
  const allMissing = unavailable.length > 0 && unavailable.length === rows.length
  const folded = allMissing && !expanded && !active
  const parent = (event: Message) => event.parentId ? byId.get(event.parentId) : undefined

  function latest() {
    if (log.current) log.current.scrollTop = folded ? 0 : log.current.scrollHeight
    showLatest(false)
  }
  // Loading an older change can insert an edited message anywhere by send
  // time. Let the browser anchor the visible card instead of adding total height.
  useLayoutEffect(latest, [page.items[0], term, hooks, folded])
  useLayoutEffect(() => {
    if (selected) back.current?.focus({ preventScroll: true })
    else if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true })
  }, [selected])
  useEffect(() => {
    if (selected && !active) select(undefined)
  }, [selected, active])

  const earlier = page.busy || page.error ? <p className="hi-info" role={page.error ? 'alert' : 'status'}>
    {page.error || 'Reading saved messages…'} <Button onClick={page.retry}>Retry</Button>
  </p> : page.next !== null && <button className="hi-earlier hi-link" onClick={page.more}>Load earlier changes</button>

  return <div className="hi-timeline" data-thread={!!active}>
    <div className="hi-stream">
      <div className="hi-toolbar">
        <SearchInput aria-label="Search loaded messages" clearLabel="Clear message search"
          value={query} spellCheck={false} placeholder={rows.length ? 'Search ' + rows.length + ' loaded messages' : 'Search loaded messages'} onValueChange={search} />
        <button aria-pressed={hooks} title="Hook times show when the batch was recorded for this version." onClick={() => onlyHooks(!hooks)}>Hook matches</button>
        <button className="icon-button" aria-label="Refresh messages" title="Refresh messages"
          disabled={page.busy} onClick={page.refresh}>
          <SemanticIcon name="action.refresh" size={15} />
        </button>
      </div>
      <div className="hi-log" data-folded={folded} ref={log} tabIndex={0} aria-label="Saved messages" role="region" onScroll={({ currentTarget: view }) => {
        showLatest(!folded && view.scrollHeight - view.clientHeight - view.scrollTop > 160)
      }}>
        {earlier}
        {!messages.length && !page.error && !page.busy && <p className="hi-info">{hooks ? 'No matching Hook receipts on the loaded versions.'
          : term ? 'No matches in the loaded messages.' : 'No saved messages yet.'}</p>}
        {unavailable.length > 0 && <DetailsOverview rows={unavailable} onImport={onImport} pending={item.coverage === 'partial'}
          collecting={collecting} folded={folded}
          toggle={allMissing ? () => { select(undefined); expand(folded) } : undefined} />}
        {!folded && messages.map((event, index) => {
          const thread = byMessage.get(event.id)
          const prior = messages[index - 1]
          return <div key={event.sequence} data-selected={event.id === selected}>
            {dateBreak(event, prior)}
            <HumanMessage source={item.source} self={self} event={event} parent={parent(event)}
              continuation={!term && !hooks && !thread && !!prior && !byMessage.has(prior.id) && continues(event, prior)}
              topic={thread && {
                thread, selected: active === thread, open(button) { trigger.current = button; select(event.id) }
              }} />
          </div>
        })}
      </div>
      {aboveLatest && <ConversationLatestButton label="Latest" onClick={latest} />}
    </div>
    {active && <aside className="hi-thread" aria-label="Message thread" key={selected}>
      <header>
        <button ref={back} className="icon-button" aria-label="Back to messages" title="Back to messages"
          onClick={() => select(undefined)}><SemanticIcon name="navigation.back" size={16} /></button>
        <h3>Thread</h3>
        <small>{threadCount(active)} loaded</small>
      </header>
      <div className="hi-thread-log" tabIndex={0} role="region" aria-label="Thread messages">
        <EarlierReplies page={page} count={active.rows.length} />
        {!active.root && <p className="hi-info">Thread root not identified in loaded messages.</p>}
        {active.rows.map((event, index) => <div key={event.sequence} data-reply={event !== active.root}>
          {dateBreak(event, active.rows[index - 1])}
          <HumanMessage source={item.source} self={self} event={event}
            continuation={active.rows[index - 1] !== active.root && continues(event, active.rows[index - 1])} />
        </div>)}
      </div>
    </aside>}
  </div>
}
