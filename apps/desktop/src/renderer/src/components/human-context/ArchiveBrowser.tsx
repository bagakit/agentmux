import { useEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SearchInput, TextInput } from '@agentmux/client-ui/input'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextRange, HumanSource } from '@agentmux/core'
import { api } from '../../lib/api'
import { HumanMessage } from './HumanMessage'
import { matchesMessage, senderLabels } from './MessageSearch'
import { MatchTerm, mediaRevision, MessageContent, MessageMediaScope, messageLinks } from './MessageContent'
import { readHistory, type Message } from './inboxPages'
import { useMessageWindow } from './messageWindow'
import './ArchiveBrowser.css'

const sections = ['Messages','Media','Files','Links','Threads','Hooks'] as const
type Section = typeof sections[number]
export type ArchiveSearch = { query: string; hooks: boolean; author?: { id: string; label: string } }
type Filter = { text: string; sender: string; author?: ArchiveSearch['author']; from: string; until: string; section: Section }
type Cursor = { after: number; beforeAt: number }
type Results = { matches: Message[]; checked: number; missing: number; cursor?: Cursor | undefined }

function midnight(date: string, next = false) {
  const value = new Date(date + 'T00:00:00')
  if (next) value.setDate(value.getDate()+1)
  return value.getTime()
}

function dates({ from, until }: Filter): ContextRange | undefined {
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

const empty: Results = { matches:[],checked:0,missing:0 }
const day = new Intl.DateTimeFormat(undefined, { year:'numeric',month:'short',day:'numeric' })

// Read the original sent-order cursor. Do not retain the pages that failed the
// filter, or create another index of personal text in the renderer.
function ResultsList({ item, filter, open, visible, findSender }: {
  item: HumanSource; filter: Filter; open(row: Message): void; visible: boolean
  findSender(id: string, label: string): void
}) {
  const [result, publish] = useState(empty)
  const log = useRef<HTMLDivElement>(null)
  const window = useMessageWindow(log,result.matches)
  const [busy, run] = useState(true)
  const [error, fail] = useState('')
  const last = useRef(empty)
  const { source } = item
  const { adapterId, accountId, channelId } = source
  const range = dates(filter)
  const invalid = range && !(range.from >= 0 && range.to > range.from)
  useEffect(() => {
    if (!visible || !busy || invalid) return
    let current = true
    async function scan() {
      fail('')
      const start = last.current.matches.length
      const source = { adapterId,accountId,channelId }
      const range = dates(filter)
      // One action stops at a screenful of results or 200 examined records.
      for (let page = 0; page < 10 && current; page++) {
        const prior = last.current
        const { events, next } = await readHistory({
          source, recent:true, bodies:true, order:'sent', limit:20, ...prior.cursor, ...(range && {range})
        }, item.canReadRichHistory)
        if (!current) return
        const rows: Message[] = []
        for (const event of events) {
          if (!matchesEnvelope(event, filter, item.selfSenderId)) continue
          if (!event.truncated) rows.push(event)
          else {
            // A preview is not negative evidence. Fetch that exact version
            // before advancing, never fetch an attachment or a remote page.
            const full = await api.userContext.call('context.item',{source,sequence:event.sequence,...(event.rich && {rich:event.rich})})
            if (!current) return
            rows.push({...event,...full.event,...(full.parts && {parts:full.parts}),truncated:false})
          }
        }
        const tail = events.at(-1)
        const cursor = next !== null && tail ? { after:next, beforeAt:tail.at } : undefined
        if (next !== null && (!cursor || next === prior.cursor?.after)) throw Error('The local reading position did not advance.')
        last.current = {
          matches: prior.matches.concat(rows.filter(row => matchesBody(row, filter))),
          checked: prior.checked + events.length,
          missing: prior.missing + events.filter(row => row.retained === 'metadata').length,
          cursor
        }
        publish(last.current)
        if (!cursor || last.current.matches.length-start >= 20) break
      }
      if (current) run(false)
    }
    void scan().catch(error => {
      if (current) { fail(presentError(error) || 'Could not read saved messages.'); run(false) }
    })
    return () => { current = false }
  }, [busy, visible, invalid, item.canReadRichHistory, item.selfSenderId, filter, adapterId, accountId, channelId])
  if (invalid) return <p role="alert" className="hi-info">Choose an end date on or after the start date.</p>
  function resultBody(row: Message) {
    const parts = resources(row,filter.section)
    return parts && <div className="hi-resource-list">
      <MessageContent source={source} sequence={row.sequence} parts={parts} text=""/>
    </div>
  }
  return <MessageMediaScope source={source} revision={mediaRevision(item)} rows={result.matches}>
    <div className="hi-search-summary">
      <span role="status">{result.matches.length} {result.matches.length === 1 ? 'match' : 'matches'} · {result.checked} checked
        {result.missing > 0 && ' · ' + result.missing + ' without text'}
        {busy ? ' · Searching…' : !result.cursor && !error && ' · End of saved history'}</span>
      {error && <span role="alert">{error}</span>}
      {(busy || error || result.cursor) && <button className="hi-link" onClick={() => run(!busy)}>
        {busy ? 'Stop' : error ? 'Retry' : 'Search earlier'}</button>}
    </div>
    <div ref={log} className="hi-archive-results" role="region" aria-label="Saved results" tabIndex={0}>
      {!busy && !error && !result.matches.length && <p className="hi-info">
        {result.cursor ? 'No results in these messages. Continue to search earlier dates.' : 'No saved messages match these filters.'}
      </p>}
      <MatchTerm.Provider value={filter.text}><div style={window.style}>{window.map((event,index,layout) => <div key={event.sequence} {...layout}>
        {(!index || day.format(event.at)!==day.format(result.matches[index-1]!.at)) && <div className="hi-day">{day.format(event.at)}</div>}
        <HumanMessage source={source} event={event} revision={mediaRevision(item)} self={item.selfSenderId} findSender={findSender}
          continuation={false} showInChat={() => { run(false);open(event) }}>
          {resultBody(event)}
        </HumanMessage>
      </div>)}</div></MatchTerm.Provider>
    </div>
  </MessageMediaScope>
}

export function ArchiveBrowser({ item, initial, open, close, visible, snapshot }: {
  snapshot: string
  item: HumanSource; initial: ArchiveSearch; open(row: Message):void; close():void; visible:boolean
}) {
  const [draft, edit] = useState<Filter>({ text:initial.query, section:initial.hooks ? 'Hooks' : 'Messages',sender:'',author:initial.author,from:'',until:'' })
  const [filter, apply] = useState(() => ({...draft,text:draft.text.toLowerCase().trim()}))
  const [run, next] = useState(0)
  function submit(nextFilter: Filter) {
    edit(nextFilter)
    apply({...nextFilter,text:nextFilter.text.trim().toLowerCase(),sender:nextFilter.sender.trim().toLowerCase()})
    next(value => value+1)
  }
  return <section className="hi-archive" aria-label="Search saved history" hidden={!visible}
    onKeyDown={e => { if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) { e.stopPropagation(); close() } }}>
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
    <ResultsList key={run + ':' + snapshot} item={item} filter={filter} open={open} visible={visible}
      findSender={(id, label) => submit({ text: '', section: 'Messages', sender: '', author: { id, label }, from: '', until: '' })} />
  </section>
}
