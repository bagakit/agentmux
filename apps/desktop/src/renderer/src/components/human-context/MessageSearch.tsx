import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, SearchInput } from '@agentmux/client-ui/input'
import { readingQuery } from '@agentmux/client-ui/reading-find'
import { messageLinks } from './MessageContent'
import { messageLabel } from './HumanMessage'
import type { HistoryPage, useEarlierPages } from './earlierPages'
import type { Message } from './inboxPages'
import type { Anchor } from './readingPosition'

export function senderLabels(row: Message) {
  return [row.senderId, row.senderName, row.person?.name, row.person?.alternateName]
}

function messageMatcher(term: string, hooks: boolean) {
  const expression = term && readingQuery(term)
  return (row: Message) => {
    if (hooks && !row.hooks?.length) return false
    if (!expression) return true
    return senderLabels(row).some(text => text && text.search(expression) >= 0) || row.id.search(expression) >= 0 ||
      messageLabel(row).search(expression) >= 0 ||
      !!row.parts?.length && messageLinks(row).some(link => link.href.search(expression) >= 0)
  }
}

export function matchesMessage(row: Message, term: string, hooks: boolean) {
  return messageMatcher(term, hooks)(row)
}

// Results and the surrounding chat are projections of the same rows. The
// reader stores only the two positions needed for the round trip.
export function useMessageSearch(rows: Message[], saved?: { query: string; hooks: boolean; reveal?: Anchor | undefined }) {
  const [query, search] = useState(saved?.query ?? '')
  const [hooks, onlyHooks] = useState(saved?.hooks ?? false)
  const [reveal, show] = useState<Anchor | undefined>(saved?.reveal)
  const [landing, land] = useState<Anchor>()
  const input = useRef<HTMLInputElement>(null)
  const chatPosition = useRef<Anchor | undefined>(undefined)
  const term = query.trim()
  const filtering = !!term || hooks
  const scope = reveal ? 'context' : JSON.stringify([term, hooks])
  const matches = useMemo(() => messageMatcher(term, hooks), [term, hooks])
  const results = useMemo(() => filtering ? rows.filter(matches) : rows, [rows, filtering, matches])

  function change(value: string, only: boolean, position?: Anchor) {
    if (!filtering) chatPosition.current = position
    const returnTo = reveal ? position : chatPosition.current
    land(!value.trim() && !only ? returnTo : undefined)
    show(undefined)
    search(value)
    onlyHooks(only)
  }

  function open(id: string, button: HTMLButtonElement, view: HTMLElement | null) {
    if (!view) return
    const card = button.closest('[role="article"]') ?? button
    show({ id, offset: card.getBoundingClientRect().top - view.getBoundingClientRect().top })
    land({ id, offset: Math.min(140, view.clientHeight / 4) })
  }

  function back() {
    land(reveal)
    show(undefined)
  }

  const earlier = {
    scope, count: results.length, limit: 5,
    found(appended: Message[]) {
      // An older Host may page by change time. Choose from this read, not
      // by position in the timeline, which always displays by sent time.
      const closest = appended.find(matches)
      if (closest) land({ id: closest.id, offset: 36 })
    }
  }
  return { rows, query, hooks, input, term, results, scope, filtering, inResults: filtering && !reveal,
    messages: reveal ? rows : results, landing, reveal, open, back, change, earlier }
}

export function MessageSearchBar({ search, page, scan, threadOpen, filter, backToResults, searchAll, children }: {
  search: ReturnType<typeof useMessageSearch>
  page: HistoryPage
  scan: ReturnType<typeof useEarlierPages>
  threadOpen: boolean
  filter(value: string, only: boolean): void
  backToResults(): void
  searchAll?: ((query: string, origin: HTMLElement) => void) | undefined
  children: ReactNode
}) {
  const { input, query, hooks, inResults, filtering, results, reveal } = search
  const placeholder = hooks ? 'Search Hook matches' : page.next !== null || !search.rows.length
    ? 'Search this chat'
    : 'Search ' + search.rows.length + (search.rows.length === 1 ? ' loaded message' : ' loaded messages')
  const limited = search.term && search.rows.some(row => row.truncated || row.retained === 'metadata')
  const resultButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (reveal) resultButton.current?.focus({ preventScroll: true })
  }, [reveal])
  return <>
    <div className="hi-toolbar">
      <SearchInput ref={input} aria-label="Search loaded messages" clearLabel="Clear message search"
        value={query} spellCheck={false} placeholder={placeholder} onValueChange={value => filter(value, hooks)}
        onKeyDown={e => {
          if (e.key === 'Enter' && inResults && !scan.running && !threadOpen) {
            e.preventDefault()
            scan.start()
          }
        }} />
      {searchAll && <NativeSelect className="hi-search-scope" aria-label="Message search scope" value="chat"
        onChange={event => { scan.stop(); searchAll(query, event.currentTarget) }}>
        <option value="chat">This chat</option>
        <option value="all">All saved chats</option>
      </NativeSelect>}
      {children}
      <button aria-pressed={hooks} aria-label="Hook matches"
        aria-description={hooks ? results.length + ' of ' + search.rows.length + ' checked. Clear Hook filter.' : undefined}
        title={hooks ? 'Clear Hook filter' : 'Hook times show when the batch was recorded for this version.'}
        onClick={() => filter(query, !hooks)}>
        {hooks && <SemanticIcon name="control.checkbox-checked" size={14} aria-hidden="true" />}
        Hook matches
        {hooks && <><span>{results.length}/{search.rows.length}</span><SemanticIcon name="action.close" size={13} aria-hidden="true" /></>}
      </button>
      <button className="icon-button" aria-label="Refresh messages" title="Refresh messages"
        disabled={page.busy} onClick={() => { scan.stop(); page.refresh() }}>
        <SemanticIcon name="action.refresh" size={15} />
      </button>
    </div>
    {filtering && <div className="hi-search-summary">
      {reveal ? <button className="hi-link" aria-label="Back to results" ref={resultButton} onClick={backToResults}>
        <SemanticIcon name="navigation.back" size={13} />Back to results
      </button> : <>
        {(!hooks || limited) && <span role="status">
          {!hooks && <>{results.length} {results.length === 1 ? 'match' : 'matches'} · {search.rows.length} checked</>}
          {limited && <span title="Missing text and text beyond a preview are not searched.">{!hooks && ' · '}Partial text</span>}
        </span>}
        {page.error ? <span role="alert">{page.error} <Button onClick={threadOpen ? page.retry : scan.retry}>Retry</Button></span> :
          !threadOpen && scan.running ? <button className="hi-link" onClick={scan.stop}>Stop searching</button> :
          page.next !== null ? <button className="hi-link" aria-label="Search earlier messages"
            title={threadOpen ? 'Close the thread to search earlier messages.' : 'Search up to ' + search.earlier.limit + ' earlier pages on this device. Press Enter in the search field.'}
            disabled={page.busy || threadOpen} onClick={scan.start}>
            <SemanticIcon name="navigation.up" size={13} />{scan.paused ? 'Keep searching' : 'Search earlier'}
          </button> : !page.busy && <span>Start of saved history</span>}
      </>}
      <button className="hi-link" onClick={() => { filter('', false); input.current?.focus({ preventScroll: true }) }}>Done</button>
    </div>}
  </>
}
