import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { HumanSource } from '@agentmux/core'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { SearchInput } from '@agentmux/client-ui/input'
import { hookLabels, hookStatus } from '../../lib/mote-automation'
import { useContextRead } from '../settings/context/useContextRead'
import { type Message, preview, readMessages, timeLabel, useInboxPages } from './inboxPages'

function MessageText({ source, event }: { source: HumanSource['source']; event: Message }) {
  const [expanded, expand] = useState(false)
  const { page, error, reload } = useContextRead(expanded, 'context.item', { source, sequence: event.sequence })
  const item = expanded && page ? page.event : event
  const shortened = item === event && event.truncated
  return <>
    <div className="hi-bubble" dir="auto" data-withheld={!!item.deleted || !!item.retained}>
      {preview(item)}{shortened && '…'}
    </div>
    {event.truncated && <button className="hi-link" aria-expanded={expanded} onClick={() => expand(!expanded)}>
      {expanded ? 'Collapse message' : 'Show full message'}
    </button>}
    {expanded && !page && <div role={error ? 'alert' : 'status'}>{error || 'Reading full message…'} <Button onClick={reload}>Retry</Button></div>}
    {!!item.resources?.length && <details><summary>{item.resources.length} attachment references</summary>
      {item.resources.map((id, index) => <code key={index}>{id}</code>)}</details>}
  </>
}

function HookActivity({ event }: { event: Message }) {
  return <>{event.hooks?.map(hit => <details className="hi-hook" key={hit.receiptId}>
    <summary>Hook · {hookLabels[hit.event]} · {hookStatus[hit.status]} · Batch {timeLabel(hit.at)}</summary>
    <p>Batch #{hit.receiptId} recorded {new Date(hit.at).toLocaleString()}</p>
    <p>Subscription <code>{hit.subscriptionId}</code></p>
  </details>)}
    {event.moreHooks && <small>Showing the five most recent matches for this message.</small>}
  </>
}

function initials(sender: string) {
  if (sender.includes('_')) return Array.from(sender).slice(-2).join('').toUpperCase()
  return sender.trim().split(/\s+/u, 2).map(word => Array.from(word)[0]).join('').toUpperCase()
}

function MessageRow({ event, item, own }: { event: Message; item: HumanSource; own: boolean }) {
  return <article className="hi-message" data-own={own}>
    <span className="hi-avatar" aria-hidden="true">{own ? 'Me' : initials(event.senderId)}</span>
    <div>
      <header>
        <bdi title={event.senderId}>{own ? 'You' : event.senderId}</bdi>
        <time title={new Date(event.at).toLocaleString()}>{timeLabel(event.at)}</time>
        {event.updatedAt !== undefined && !event.deleted && <small title={new Date(event.updatedAt).toLocaleString()}>Edited</small>}
      </header>
      {event.parentId && <small>Reply to <bdi>{event.parentId}</bdi></small>}
      <MessageText source={item.source} event={event} />
      <HookActivity event={event} />
    </div>
  </article>
}

export function MessageTimeline({ item, collected }: { item: HumanSource; collected: boolean }) {
  const { adapterId, accountId, channelId } = item.source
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
  const scroll = useRef<HTMLDivElement>(null)
  const height = useRef(0)
  const term = query.toLowerCase().trim()
  const messages = page.items.filter(row => (!hooks || row.hooks?.length) &&
    (!term || [preview(row), row.senderId, row.id].some(text => text.toLowerCase().includes(term)))).reverse()

  useLayoutEffect(() => {
    const view = scroll.current
    if (!view || page.busy) return
    if (height.current) view.scrollTop += view.scrollHeight - height.current
    else view.scrollTop = view.scrollHeight
    height.current = 0
  }, [page.items, page.busy, hooks, term])

  return <>
    <div className="hi-toolbar">
      <SearchInput aria-label="Search loaded messages" clearLabel="Clear message search"
        value={query} spellCheck={false} placeholder="Search loaded previews" onValueChange={search} />
      <button aria-pressed={hooks} onClick={() => onlyHooks(!hooks)}>Hook matches</button>
      <button className="icon-button" aria-label="Refresh messages" title="Refresh messages"
        disabled={page.busy} onClick={page.refresh}>
        <SemanticIcon name="action.refresh" size={15} />
      </button>
    </div>
    <div className="hi-log" ref={scroll} tabIndex={0} aria-label="Saved messages" role="region">
      {page.busy || page.error ? <p className="hi-info" role={page.error ? 'alert' : 'status'}>
        {page.error || 'Reading saved messages…'} <Button onClick={page.retry}>Retry</Button>
      </p> : page.next !== null && <button className="hi-earlier hi-link" onClick={() => {
        height.current = scroll.current?.scrollHeight ?? 0
        page.more()
      }}>Load earlier changes</button>}
      {!messages.length && !page.error && !page.busy && <p className="hi-info">{hooks ? 'No matching Hook receipts on the loaded versions.'
        : term ? 'No matches in the loaded message previews.' : 'No saved messages yet.'}</p>}
      {messages.map((event, index) => {
        const previous = messages[index - 1]
        const date = new Date(event.at)
        return <div key={event.sequence}>
          {(!previous || new Date(previous.at).toDateString() !== date.toDateString()) &&
            <div className="hi-day">{date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</div>}
          <MessageRow item={item} event={event} own={event.senderId === accountId} />
        </div>
      })}
    </div>
    <div className="hi-foot">{hooks ? 'Hook times show when the batch was recorded for this version.' :
      'Local changes · ' + page.items.length + ' loaded' + (page.next !== null ? ' · Earlier changes available' : '')}</div>
  </>
}
