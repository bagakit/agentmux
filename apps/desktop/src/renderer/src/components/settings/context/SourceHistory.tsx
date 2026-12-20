import { useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { ContextSource, ContextRange as Range } from '@agentmux/core'
import { projectedText } from '../../human-context/MessageContent'
import { MessageBody } from './ContextConversation'
import { ContextRange, parseRange, RangeLabel } from './ContextRange'
import { useContextRead } from './useContextRead'

function SavedMessage({ source, sequence }: { source: ContextSource; sequence: number }) {
  const { page, error, reload } = useContextRead(true, 'context.item', { source, sequence })
  if (error) return <div role="alert">{error} <Button onClick={reload}>Try again</Button></div>
  if (!page) return <p role="status">Opening saved message…</p>
  const { event } = page
  const text = event.kind === 'text' && !event.deleted && !event.retained && page.parts?.length
    ? projectedText(page.parts) : undefined
  return <>
    <MessageBody event={text ? { ...event, text } : event} />
    {text && text !== event.text && <details><summary>Original content</summary><p dir="auto">{event.text}</p></details>}
    <p>Message <code>{event.id}</code></p>
    {event.parentId && <p>Reply to <code>{event.parentId}</code></p>}
    {event.threadId && <p>Thread <code>{event.threadId}</code></p>}
    {event.mentions?.length ? <p>Mentions <code>{event.mentions.join(' · ')}</code></p> : null}
    {event.resources?.length ? <p>Resources <code>{event.resources.join(' · ')}</code></p> : null}
  </>
}

export function SourceHistory({ source }: { source: ContextSource }) {
  const [filter, showFilter] = useState(false)
  const [draft, setDraft] = useState({ from: '', to: '' })
  const [query, setQuery] = useState<{ range?: Range; after?: number }>({})
  const [opened, open] = useState<number>()
  const { page, error, reload } = useContextRead(true, 'context.history', { source, ...query, limit: 10 })
  const range = parseRange(draft)
  function search(next: typeof query) {
    open(undefined)
    setQuery(next)
  }
  return <div className="context-detail">
    <div className="context-line">
      <h3>Saved history</h3>
      <div className="context-actions">
        <Button aria-expanded={filter} onClick={() => showFilter(!filter)}>Filter by date</Button>
        <Button onClick={reload}>Refresh history</Button>
      </div>
    </div>
    {filter && <>
      <ContextRange value={draft} onChange={setDraft} />
      <div><Button disabled={!range} onClick={() => range && search({ range })}>Apply dates</Button></div>
    </>}
    {query.range && <div className="context-line">
      <p><RangeLabel range={query.range} /></p>
      <Button onClick={() => { showFilter(false); search({}) }}>Clear dates</Button>
    </div>}
    {error && <p role="alert">{error}</p>}
    {!page ? !error && <p role="status">Loading history…</p> :
      page.events.length === 0 ? <p>No saved messages here.</p> :
        <ol className="context-history">{page.events.map(event => {
          const selected = opened === event.sequence
          return <li key={event.sequence}>
            <div className="context-line">
              <strong>#{event.sequence}</strong>
              <Button aria-expanded={selected} onClick={() => open(selected ? undefined : event.sequence)}>
                {selected ? 'Close message' : 'View message'}
              </Button>
            </div>
            {selected ? <SavedMessage source={source} sequence={event.sequence} /> :
              <MessageBody event={event} truncated={event.truncated} />}
          </li>
        })}</ol>}
    <div className="context-actions">
      {query.after && <Button onClick={() => search(query.range ? { range: query.range } : {})}>First messages</Button>}
      {page?.next && <Button onClick={() => search({ ...query, after: page.next! })}>Next messages</Button>}
    </div>
  </div>
}
