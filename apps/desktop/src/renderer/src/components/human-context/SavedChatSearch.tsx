import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { HumanSource } from '@agentmux/core'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { NativeSelect, SearchInput, TextInput } from '@agentmux/client-ui/input'
import { sourceKey } from '../../lib/context-source'
import { humanConnectorName } from '../settings/context/HumanConnectorCatalog'
import { MessageMediaSession } from './MessageContent'
import { timeLabel } from './inboxPages'
import { LocatedMessages } from './MessageTimeline'
import { useReadingWindow } from './messageWindow'
import { useSavedChatSearch, type Chat, type Filters, type Hit } from './useSavedChatSearch'
import './SavedChatSearch.css'

const sent = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const media = { image: 'Images', file: 'Files', video: 'Videos', audio: 'Audio', link: 'Links' }
const empty: Hit[] = []
const hitKey = ({ ref }: Hit) => sourceKey(ref.source) + ':' + ref.sequence
type HitPosition = { index: number; key: string; offset: number }

function identity({ source, displayName }: Chat) {
  return [displayName, humanConnectorName(source.adapterId), source.accountId, source.channelId].filter(Boolean).join(' · ')
}

function SearchFilters({ draft, change, conversations, hits }: {
  draft: Filters; change(filters: Filters): void; conversations: HumanSource[]; hits: Hit[]
}) {
  const choices = useMemo(() => {
    const options = new Map<string, Chat>()
    for (const item of conversations) options.set(sourceKey(item.source), item)
    for (const { ref, displayName } of hits) {
      const key = sourceKey(ref.source)
      if (!options.has(key)) options.set(key, { source: ref.source, ...(displayName && { displayName }) })
    }
    for (const item of draft.chats) options.delete(sourceKey(item.source))
    return options
  }, [conversations, hits, draft.chats])
  return <div className="hi-across-filters">
    <TextInput aria-label="From sender" placeholder="Sender name or ID" value={draft.sender}
      onChange={event => change({ ...draft, sender: event.currentTarget.value })} />
    <NativeSelect aria-label="Filter by conversation" value="" onChange={event => {
      const chat = choices.get(event.currentTarget.value)
      if (chat) change({ ...draft, chats: [...draft.chats, chat] })
    }}>
      <option value="">{draft.chats.length ? 'Add chat · ' + draft.chats.length + '/8' : 'All saved chats'}</option>
      {draft.chats.length < 8 && <optgroup label="Loaded chats and results">
        {[...choices].map(([key, chat]) => <option key={key} value={key}>{identity(chat)}</option>)}
      </optgroup>}
    </NativeSelect>
    <NativeSelect aria-label="Content type" value={draft.media}
      onChange={event => change({ ...draft, media: event.currentTarget.value as Filters['media'] })}>
      <option value="">All content</option>
      {Object.entries(media).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </NativeSelect>
    <label>From <TextInput type="date" value={draft.from} aria-label="From date"
      onChange={event => change({ ...draft, from: event.currentTarget.value })} /></label>
    <label>To <TextInput type="date" value={draft.until} aria-label="To date"
      onChange={event => change({ ...draft, until: event.currentTarget.value })} /></label>
    {draft.chats.map(chat => <Button key={sourceKey(chat.source)} title={identity(chat)}
      aria-label={'Remove ' + identity(chat)} onClick={() => change({ ...draft, chats: draft.chats.filter(item => item !== chat) })}>
      <bdi>{identity(chat)}</bdi><SemanticIcon name="action.close" size={13} aria-hidden="true" />
    </Button>)}
  </div>
}

function SearchHit({ hit, failed, open }: { hit: Hit; failed: boolean; open(button: HTMLButtonElement): void }) {
  const { ref: { source }, displayName, senderName, senderId, field, snippet, start, length, mediaCount } = hit
  const details = identity({ source, ...(displayName && { displayName }) })
  return <button type="button" className="hi-hit" title={'Show in chat · ' + details} onClick={event => open(event.currentTarget)}>
    <span className="hi-hit-title">
      <strong><bdi>{displayName || source.channelId}</bdi></strong>
      <time title={new Date(hit.at).toLocaleString()}>{timeLabel(hit.at, sent)}</time>
    </span>
    <span className="hi-hit-meta">
      <bdi title={senderId}>{senderName || senderId}</bdi>
      <span>{humanConnectorName(source.adapterId)} · <bdi>{source.accountId}</bdi>{displayName && <> · <bdi>{source.channelId}</bdi></>}</span>
      {mediaCount > 0 && <small>{mediaCount} {mediaCount === 1 ? 'attachment' : 'attachments'}</small>}
    </span>
    <span className="hi-hit-snippet">
      {field !== 'body' && <small>{field === 'link' ? 'Link' : 'Sender'} · </small>}
      <bdi>{snippet.slice(0, start)}<mark>{snippet.slice(start, start + length)}</mark>{snippet.slice(start + length)}</bdi>
    </span>
    {failed && <small>Could not verify this version</small>}
  </button>
}

export function SavedChatSearch({ initial, conversations, active, close, backLabel }: {
  initial: string; conversations: HumanSource[]; active: boolean; close(): void; backLabel: string
}) {
  const { draft, change, results, busy, stopped, failure, run, stop, target, back, expire } = useSavedChatSearch(initial, conversations, active)
  const [expanded, expand] = useState(false)
  const log = useRef<HTMLDivElement>(null)
  const origin = useRef<HitPosition>(null)
  const pending = useRef<HitPosition>(null)
  const [pinned, pin] = useState<number>()
  const previous = useRef(results)
  const continuation = useRef<HTMLButtonElement>(null)
  const hits = results?.items ?? empty
  const window = useReadingWindow(log, hits, hitKey, pinned)
  const changed = results && results.filters !== draft
  const count = [draft.sender.trim(), draft.from || draft.until, draft.media, draft.chats.length].filter(Boolean).length
  function progress() {
    if (busy) return typeof busy === 'string' ? 'Searching…' : 'Opening saved message…'
    if (stopped) return 'Stopped'
    if (!results) return 'Search local messages by keyword'
    if (results.expired) return 'Refresh needed'
    if (changed || failure) return 'Previous results'
    if (results.next) return 'More to check'
    return results.skipped ? 'Partial results' : 'End of saved history'
  }

  useLayoutEffect(() => {
    const last = previous.current
    previous.current = results
    if (!results || !log.current) return
    if (last?.input !== results.input) {
      origin.current = pending.current = null
      pin(undefined)
      log.current.scrollTop = 0
    } else if (last.items !== hits) {
      const index = last.items.length
      const added = hits[index]
      if (!added) (continuation.current ?? log.current).focus({ preventScroll: true })
      else {
        pending.current = { index, key: hitKey(added), offset: 0 }
        pin(index)
      }
    }
  }, [results, hits])
  useLayoutEffect(() => {
    if (target || !origin.current) return
    pending.current = origin.current
    pin(origin.current.index)
    origin.current = null
  }, [target])
  useLayoutEffect(() => {
    const position = pending.current
    const view = log.current
    if (!position || !active || target || !view) return
    const hit = hits[position.index]
    if (!hit || hitKey(hit) !== position.key) return
    const button = view.querySelector<HTMLButtonElement>(`[data-index="${position.index}"] .hi-hit`)
    if (!button) return
    pending.current = null
    view.scrollTop += button.getBoundingClientRect().top - view.getBoundingClientRect().top - position.offset
    button.focus({ preventScroll: true })
  })

  const listed = target && conversations.find(row => sourceKey(row.source) === sourceKey(target.item.source))
  const item = listed ?? target?.item
  return <section className="hi-across" aria-label="Search all saved chats" onKeyDown={event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || target) return
    event.preventDefault()
    event.stopPropagation()
    if (busy) stop()
    else close()
  }}>
    <div className="hi-across-panel" inert={!!target} aria-hidden={!!target}>
      <header className="hi-tools">
        <button className="hi-link" onClick={close} aria-label={backLabel}>
          <SemanticIcon name="navigation.back" size={16} aria-hidden="true" />{backLabel}
        </button>
        <h3>All saved chats</h3>
        <small>On this device</small>
      </header>
      <form autoComplete="off" onSubmit={event => { event.preventDefault(); void run('search') }}>
        <div className="hi-toolbar">
          <SearchInput aria-label="Search messages in all saved chats" autoFocus spellCheck={false} value={draft.text}
            placeholder="Message, link or sender" clearLabel="Clear keywords" onValueChange={text => change({ ...draft, text })}
            onKeyDown={event => {
              if (event.key === 'Enter') { event.preventDefault(); void run('search') }
            }} />
          <Button aria-expanded={expanded} onClick={() => expand(!expanded)}>
            Filters{count ? ' · ' + count : ''}<SemanticIcon name={expanded ? 'navigation.up' : 'navigation.down'} size={13} aria-hidden="true" />
          </Button>
          <Button type="submit" variant="primary">{results && !changed ? 'Refresh results' : 'Search'}</Button>
        </div>
        {expanded && <SearchFilters draft={draft} change={change} conversations={conversations} hits={hits} />}
      </form>
      <div className="hi-search-summary">
        <span role="status">
          {results && !changed && <>{hits.length} {hits.length === 1 ? 'match' : 'matches'} · {results.checked} checked ·{' '}
            {!!results.skipped && <>{results.skipped} could not be verified · </>}
            {results.sourceCount} {results.sourceCount === 1 ? 'chat' : 'chats'} · </>}
          {progress()}
        </span>
        {busy ? <button className="hi-link" onClick={stop}>Stop</button> :
          changed ? <button className="hi-link" onClick={() => change(results.filters)}>Restore previous search</button> :
          results?.next && !results.expired && failure?.action !== 'continue' &&
            <button ref={continuation} className="hi-link" onClick={() => void run('continue')}>Continue search</button>}
      </div>
      {failure && <div role="alert" className="hi-across-error">
        <span>{failure.message}</span>
        {!failure.expired && <button className="hi-link" onClick={() => void run(failure.action)}>Retry</button>}
      </div>}
      <div ref={log} className="hi-archive-results" role="region" aria-label="Message search results" tabIndex={0}>
        {results && !hits.length && !busy && !changed && !failure && !results.expired && <p className="hi-info">
          {results.next ? 'No matches yet. Continue to check earlier messages.' :
            results.skipped ? 'No matches in verified messages. Refresh results to check again.' : 'No saved messages match this search.'}
        </p>}
        <div style={window.style}>{window.map((hit, index, layout) => <div key={hitKey(hit)} {...layout}>
          <SearchHit hit={hit} failed={failure?.action === hit} open={button => {
            origin.current = { index, key: hitKey(hit), offset: button.getBoundingClientRect().top - log.current!.getBoundingClientRect().top }
            pin(undefined)
            void run(hit)
          }} />
        </div>)}</div>
      </div>
    </div>
    {target && results && item && <MessageMediaSession source={item.source}>
      <LocatedMessages item={item} anchor={target.anchor} initial={target.initial} expectedVersion={target.hit.version} liveKey={target.liveKey}
        collected={false} hidden={!active} hitTerm={results.input.text} onExpired={() => expire(target.hit)}
        back={back} heading={<><bdi title={identity(item)}>{identity(item)}</bdi>
          {!listed && target.sourceIssue && <small role="status">{target.sourceIssue}</small>}</>} />
    </MessageMediaSession>}
  </section>
}
