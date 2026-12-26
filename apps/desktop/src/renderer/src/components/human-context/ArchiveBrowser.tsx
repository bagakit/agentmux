import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SearchInput, TextInput } from '@agentmux/client-ui/input'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextRange, HumanSource } from '@agentmux/core'
import { HumanMessage, ReadingVisible } from './HumanMessage'
import { matchesMessage, senderLabels } from './MessageSearch'
import { MatchTerm, mediaRevision, MessageContent, MessageMediaScope, messageLinks } from './MessageContent'
import { readFullMessage, readHistory, rejectedRead, timeLabel, type Message } from './inboxPages'
import { useReadingPosition } from './readingPosition'
import './ArchiveBrowser.css'

const sections = ['Messages','Media','Files','Links','Threads','Hooks'] as const
type Section = typeof sections[number]
export type ArchiveSearch = { query: string; hooks: boolean; author?: { id: string; label: string } }
type Filter = { text: string; sender: string; author?: ArchiveSearch['author']; from: string; until: string; section: Section }
export type Location = Pick<Message, 'id' | 'sequence'> & { hitTerm?: string }
type Cursor = { after: number; beforeAt: number }
type Results = { pages: number; newest?: number | undefined; matches: Message[]; checked: number; missing: number; cursor?: Cursor | undefined }

function midnight(date: string, next = false) {
  const value = new Date(date + 'T00:00:00')
  if (next) value.setDate(value.getDate()+1)
  return value.getTime()
}

export function searchDates({ from, until }: Pick<Filter, 'from' | 'until'>): ContextRange | undefined {
  if (!from && !until) return
  return { from: from ? midnight(from) : 0, to: until ? midnight(until,true) : 8640000000000000 }
}

function resources(row: Message, section: Section) {
  switch (section) {
    case 'Links': return messageLinks(row)
    case 'Files': return row.parts?.filter(part => part.kind === 'file') ?? []
    case 'Media': return row.parts?.filter(part => ['image','video','audio'].includes(part.kind)) ?? []
  }
}

// These fields belong to the saved envelope. Ignore unrelated messages before
// reading truncated bodies, but count the entire page for progress and paging.
function matchesEnvelope(message: Message, filter: Filter, self: string | undefined) {
  const { section, sender } = filter
  if (filter.author) {
    if (message.senderId !== filter.author.id) return false
  } else if (sender === 'you' || sender === '我') {
    if (message.senderId !== self) return false
  } else if (sender && !senderLabels(message).some(value => value?.toLowerCase().includes(sender))) return false
  if (section === 'Threads' && !message.threadId && !message.parentId) return false
  return section !== 'Hooks' || !!message.hooks?.length
}

function matchesBody(message: Message, { section, text }: Filter) {
  const parts = resources(message,section)
  if (parts && !parts.length) return false
  return matchesMessage(parts ? {...message,parts} : message, text, false)
}

type Read = { from: Results } | { snapshot: string; checked: Results }
const empty: Results = { pages:0,matches:[],checked:0,missing:0 }
const day = new Intl.DateTimeFormat(undefined, { year:'numeric',month:'short',day:'numeric' })

// Read the original sent-order cursor. Do not retain the pages that failed the
// filter, or create another index of personal text in the renderer.
function ResultsList({ item, filter, open, findSender, snapshot }: {
  snapshot: string
  item: HumanSource; filter: Filter; open(row: Location): void
  findSender(id: string, label: string): void
}) {
  const visible = useContext(ReadingVisible)
  const [result, publish] = useState(empty)
  const { log, entries, scroll, window } = useReadingPosition('archive', result.matches)
  const [request, read] = useState<Read | undefined>({ from: empty })
  // A successful continuation cannot certify the pages behind it.
  const [checkIssue, reportCheck] = useState<{ message: string; retry: boolean }>()
  const [error, fail] = useState<string>()
  const observed = useRef(snapshot)
  const [stopped, pause] = useState(false)
  const busy = request && 'from' in request
  const earlier = !result.pages || !!result.cursor
  const { source } = item
  const { adapterId, accountId, channelId } = source
  const range = searchDates(filter)
  const invalid = range && !(range.from >= 0 && range.to > range.from)
  // A notification never starts or interrupts a search. Reconcile only its
  // completed prefix, combining changes while a read is already in progress.
  useEffect(() => {
    if (!visible || invalid || request || snapshot === observed.current) return
    if (result.pages) read({ snapshot, checked: result })
    else observed.current = snapshot
  }, [visible, invalid, request, snapshot, result])
  useEffect(() => {
    if (!request || invalid) return
    // Keep the last completed page. Returning never starts a fresh search
    // budget or repeats an interrupted check against an obsolete snapshot.
    if (!visible) {
      if ('from' in request) pause(true)
      read(undefined)
      return
    }
    let current = true
    const checking = 'snapshot' in request
    const limit = checking ? request.checked.pages : 10
    const boundary = checking ? request.checked.cursor : undefined
    const newest = checking ? request.checked.newest : undefined
    let prior = checking ? empty : request.from
    async function scan() {
      const start = prior.matches.length
      const source = { adapterId,accountId,channelId }
      // A partial search owns a sent-order interval. A newer message must
      // not evict the oldest hit or change the user's continuation cursor.
      const range = boundary && newest !== undefined
        ? { from: boundary.beforeAt, to: newest + 1 } : searchDates(filter)
      for (let page = 0; page < limit && current; page++) {
        const { events: batch, next } = await readHistory({
          source, recent:true, bodies:true, order:'sent', limit:20, ...prior.cursor, ...(range && {range})
        }, item.canReadRichHistory)
        if (!current) return
        const events = boundary ? batch.filter(row => row.at > boundary.beforeAt ||
          row.at === boundary.beforeAt && row.sequence >= boundary.after) : batch
        const rows: Message[] = []
        for (const event of events) {
          if (!matchesEnvelope(event, filter, item.selfSenderId)) continue
          if (!event.truncated) rows.push(event)
          else {
            // A preview is not negative evidence. Fetch that exact version
            // before advancing, never fetch an attachment or a remote page.
            const full = await readFullMessage(source, event)
            if (!current) return
            rows.push(full)
          }
        }
        const tail = batch.at(-1)
        const cursor = next !== null && tail ? { after:next, beforeAt:tail.at } : undefined
        if (next !== null && (!cursor || next === prior.cursor?.after)) throw Error('The local reading position did not advance.')
        const reached = boundary && (batch.length !== events.length || tail?.sequence === boundary.after)
        prior = {
          pages: prior.pages + 1, newest: prior.newest ?? events[0]?.at,
          matches: prior.matches.concat(rows.filter(row => matchesBody(row, filter))),
          checked: prior.checked + events.length,
          missing: prior.missing + events.filter(row => row.retained === 'metadata').length,
          cursor: reached ? undefined : cursor
        }
        // Publish explicit progress page by page. Keep the old results and
        // reading anchor until a background check has the entire prefix.
        if (!checking) publish(prior)
        if (!prior.cursor || !checking && prior.matches.length - start >= 20) break
      }
      if (current && checking) {
        if (prior.cursor) {
          reportCheck({ message: 'More messages are available. Search again to update results.', retry: false })
          return
        }
        publish(boundary ? { ...prior, cursor: boundary } : prior)
        reportCheck(undefined)
      }
    }
    void scan().catch(error => {
      if (!current) return
      const message = presentError(error) || 'Could not read saved messages.'
      if (rejectedRead(error)) {
        publish(empty)
        reportCheck(undefined)
      } else if (checking) {
        reportCheck({ message, retry: true })
        return
      }
      fail(message)
    }).finally(() => {
      if (!current) return
      if (checking) observed.current = request.snapshot
      read(undefined)
    })
    return () => { current = false }
  }, [request, visible, invalid, item.canReadRichHistory, item.selfSenderId, filter, adapterId, accountId, channelId])
  if (invalid) return <p role="alert" className="hi-info">Choose an end date on or after the start date.</p>
  const revision = mediaRevision(item)
  function resultBody(row: Message) {
    const parts = resources(row,filter.section)
    return parts && <div className="hi-resource-list">
      <MessageContent key={JSON.stringify([revision, row.sequence])} source={source} sequence={row.sequence} parts={parts} text=""/>
    </div>
  }
  return <MessageMediaScope source={source} revision={revision} rows={result.matches}>
    <div className="hi-search-summary">
      <span role="status">{result.matches.length} {result.matches.length === 1 ? 'match' : 'matches'} · {result.checked} checked
        {result.missing > 0 && ' · ' + result.missing + ' without text'}
        {busy ? ' · Searching…' : stopped ? ' · Stopped' : !earlier && !checkIssue && !error && ' · End of saved history'}</span>
      {checkIssue && <span role="alert">{checkIssue.message}</span>}
      {!request && checkIssue?.retry &&
        <button className="hi-link" onClick={() => read({ snapshot, checked: result })}>Retry check</button>}
      {error && <span role="alert">{error}</span>}
      {(busy || earlier) && <button className="hi-link" onClick={() => {
        fail(undefined)
        pause(!!busy)
        read(busy ? undefined : { from: result })
      }}>
        {busy ? 'Stop' : error ? checkIssue ? 'Retry search' : 'Retry' : 'Search earlier'}</button>}
    </div>
    <div ref={log} className="hi-archive-results" role="region" aria-label="Saved results" tabIndex={0}
      onScroll={event => scroll(event.currentTarget)}>
      {!busy && !checkIssue && !error && result.pages > 0 && !result.matches.length && <p className="hi-info">
        {result.cursor ? 'No results in these messages. Continue to search earlier dates.' : 'No saved messages match these filters.'}
      </p>}
      <MatchTerm.Provider value={filter.text}><div ref={entries} style={window.style}>{window.map((event,index,layout) => <div key={event.sequence} data-message-id={event.id} {...layout}>
        {(!index || timeLabel(event.at, day)!==timeLabel(result.matches[index-1]!.at, day)) && <div className="hi-day">{timeLabel(event.at, day)}</div>}
        <HumanMessage canReadEdits={item.enabled && item.retention === 'full'} source={source} event={event} revision={revision} self={item.selfSenderId} findSender={findSender}
          continuation={false} showInChat={() => open({ id: event.id, sequence: event.sequence, hitTerm: filter.text })}>
          {resultBody(event)}
        </HumanMessage>
      </div>)}</div></MatchTerm.Provider>
    </div>
  </MessageMediaScope>
}

export function ArchiveBrowser({ item, initial, open, close, visible, snapshot }: {
  snapshot: string
  item: HumanSource; initial: ArchiveSearch; open(row: Location):void; close():void; visible:boolean
}) {
  const [{ applied, run }, search] = useState<{ applied: Filter; run: number }>({
    applied: { text: initial.query, section: initial.hooks ? 'Hooks' : 'Messages', sender: '', author: initial.author, from: '', until: '' },
    run: 0
  })
  const [edits, edit] = useState<Filter>()
  const draft = edits ?? applied
  const filter = useMemo(() => ({ ...applied, text: applied.text.trim().toLowerCase(), sender: applied.sender.trim().toLowerCase() }), [applied])
  const changed = draft.text.trim().toLowerCase() !== filter.text || draft.sender.trim().toLowerCase() !== filter.sender ||
    draft.from !== filter.from || draft.until !== filter.until
  function submit(applied: Filter) {
    edit(undefined)
    search({ applied, run: run + 1 })
  }
  return <section className="hi-archive" aria-label="Search saved history" hidden={!visible}
    onKeyDown={e => { if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) { e.stopPropagation(); if (changed) edit(undefined); else close() } }}>
    <div className="hi-toolbar">
      <button className="hi-link" onClick={close}><SemanticIcon name="navigation.back" size={15}/>Chat</button>
      <strong>Saved history</strong>
      <span>On this device</span>
    </div>
    <form onSubmit={e => { e.preventDefault();submit(draft) }}>
      <div className="hi-archive-tabs" aria-label="Message type" role="group">
        {sections.map(section => <button key={section} type="button" aria-pressed={filter.section === section}
          onClick={() => submit({...draft,section})}>{section}</button>)}
      </div>
      <div className="hi-archive-search">
        <SearchInput aria-label="Search saved messages" placeholder="Message, link or file" value={draft.text} autoFocus
          spellCheck={false} clearLabel="Clear keywords" onValueChange={text=>edit({...draft,text})}/>
        {draft.author ? <Button type="button" aria-label={'Clear sender · ' + draft.author.label}
          title={'Exact sender · ' + draft.author.id} onClick={() => submit({ ...draft, author: undefined })}>
          <bdi style={{overflow:'hidden',textOverflow:'ellipsis'}}>From {draft.author.label}</bdi> ×
        </Button> : <TextInput aria-label="From sender" placeholder="Name, alias or ID" value={draft.sender}
          onChange={e => edit({ ...draft, sender:e.currentTarget.value })} />}
        <label>From <input type="date" value={draft.from} onChange={e=>edit({...draft,from:e.currentTarget.value})}/></label>
        <label>To <input type="date" value={draft.until} onChange={e=>edit({...draft,until:e.currentTarget.value})}/></label>
        <Button type="submit" variant="primary">Search</Button>
      </div>
    </form>
    {changed && <div className="hi-search-summary">
      <span role="status">Search to apply these filters.</span>
      <button className="hi-link" onClick={() => edit(undefined)}>Restore previous filters</button>
    </div>}
    <div className="hi-archive-page" hidden={changed}>
      <ReadingVisible.Provider value={visible && !changed}>
        <ResultsList key={run} snapshot={snapshot} item={item} filter={filter} open={open}
          findSender={(id, label) => submit({ text: '', section: 'Messages', sender: '', author: { id, label }, from: '', until: '' })} />
      </ReadingVisible.Provider>
    </div>
  </section>
}
