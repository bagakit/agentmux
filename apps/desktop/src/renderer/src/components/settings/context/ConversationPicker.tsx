import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { NativeSelect, SearchInput, TextInput } from '@agentmux/client-ui/input'
import type { ContextSource, HumanSource, UserContextResultMap } from '@agentmux/core'
import { channelHint, ConversationIdHelp, humanConnectorName, validChannelId } from './HumanConnectorCatalog'
import { useContextRead } from './useContextRead'
import './ConversationPicker.css'

type Account = Omit<ContextSource, 'channelId'>
type Conversation = UserContextResultMap['context.discover']['conversations'][number]
// A manual draft keeps its raw input. Discovered names never enter the source identity.
export type ConversationChoice = Conversation | string | undefined

export function conversationId(choice: ConversationChoice) {
  return typeof choice === 'string' ? choice.trim() : choice?.channelId ?? ''
}

function filterConversations(items: Conversation[], query: string) {
  const text = query.trim().toLowerCase()
  if (!text) return items
  const words = text.split(/\s+/)
  const groups: Conversation[][] = [[], [], [], []]
  for (const item of items) {
    const id = item.channelId.toLowerCase()
    const name = item.name?.toLowerCase() ?? ''
    if (!words.every(word => name.includes(word) || id.includes(word))) continue
    const rank = id === text ? 0 : name === text ? 1 : name.startsWith(text) || id.startsWith(text) ? 2 : 3
    groups[rank]!.push(item)
  }
  return groups.flat()
}

function ConversationLabel({ item, compact }: { item: Conversation; compact?: boolean }) {
  const initial = Array.from(item.name?.trim() || '#')[0]
  const id = item.channelId
  const short = compact && item.name && id.length > 18
  return <>
    <span className="conversation-choice__initial" aria-hidden="true">{initial}</span>
    <span className="conversation-choice__label">
      {item.name && <strong dir="auto">{item.name}</strong>}
      <code dir="ltr" title={id}>{short ? id.slice(0, 7) + '…' + id.slice(-6) : id}</code>
    </span>
  </>
}

const ConversationOption = memo(function ConversationOption({ item, id, selected, activeRow, choose }: {
  item: Conversation; id: string; selected: boolean; activeRow: Ref<HTMLDivElement> | undefined; choose(item: Conversation): void
}) {
  return <div role="option" id={id} aria-label={item.name ? item.name + ' · ' + item.channelId : item.channelId}
    aria-selected={selected} ref={activeRow} className="conversation-choice" data-active={!!activeRow} onClick={() => choose(item)}>
    <ConversationLabel item={item} compact />
    {selected && <SemanticIcon name="control.checkbox-checked" size={16} aria-hidden="true" />}
  </div>
})

const MAX_AUTOMATIC_SEARCH_CONTINUATIONS = 20

function directoryStatus(searching: boolean, count: number, loading: boolean, more: boolean, paused: boolean) {
  if (paused) return 'Search paused after 20 automatic continuations. Load more to continue.'
  if (searching && (loading || more)) return 'Searching conversations…'
  if (loading) return 'Loading conversations…'
  if (!count) return more ? 'No conversations on this page.' : 'No conversations found.'
  if (!searching) return count + ' loaded'
  return count === 1 ? '1 conversation found' : count + ' conversations found'
}

function ConversationList({ account, selected, choose, close }: {
  account: Account; selected: string; choose(item: Conversation): void; close(): void
}) {
  const [cursor, setCursor] = useState<{ query: string; after?: string; previous: Conversation[]; visited: Set<string>; pages: number }>({
    query: '', previous: [], visited: new Set(), pages: 0
  })
  const [query, search] = useState('')
  const term = query.trim()
  const [remoteTerm, setRemoteTerm] = useState('')
  useEffect(() => {
    if (!term || term === remoteTerm) return
    const timer = setTimeout(() => {
      setCursor({ query: term, previous: [], visited: new Set(), pages: 0 })
      setRemoteTerm(term)
    }, 300)
    return () => clearTimeout(timer)
  }, [term, remoteTerm])
  const activeCursor = cursor.query === remoteTerm ? cursor : { query: remoteTerm, previous: [], visited: new Set<string>(), pages: 0 }
  const { page, error, reload } = useContextRead(true, 'context.discover', {
    ...account, ...(remoteTerm && { query: remoteTerm }), ...(activeCursor.after && { after: activeCursor.after })
  })
  const mismatch = page && (page.adapterId !== account.adapterId || page.accountId !== account.accountId)
  const items = useMemo(() => {
    if (!page || mismatch) return activeCursor.previous
    const unique = new Map(activeCursor.previous.map(item => [item.channelId, item]))
    for (const item of page.conversations) unique.set(item.channelId, item)
    return [...unique.values()]
  }, [activeCursor, page, mismatch])
  const next = mismatch ? null : page?.next
  const repeated = next && activeCursor.visited.has(next)
  const advance = useCallback(() => {
    if (next && !repeated) setCursor({
      query: remoteTerm, previous: items, after: next, visited: new Set(activeCursor.visited).add(next), pages: activeCursor.pages + 1
    })
  }, [next, repeated, items, activeCursor, remoteTerm])

  // Discovery is account-scoped. Keep the query local and pace one page at a time.
  useEffect(() => {
    if (!term || remoteTerm !== term || !next || repeated || activeCursor.pages >= MAX_AUTOMATIC_SEARCH_CONTINUATIONS) return
    const timer = setTimeout(advance, 300)
    return () => clearTimeout(timer)
  }, [term, remoteTerm, next, repeated, activeCursor.pages, advance])

  const [highlight, setHighlight] = useState(selected)
  const results = useMemo(() => filterConversations(items, query), [items, query])
  const index = Math.max(0, results.findIndex(item => item.channelId === highlight))
  const current = results[index]
  const listId = useId()
  const field = useRef<HTMLInputElement>(null)
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { field.current?.focus() }, [])
  useLayoutEffect(() => { row.current?.scrollIntoView({ block: 'nearest' }) }, [index, current])

  return <div className="conversation-list" onKeyDown={event => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }}>
    <SearchInput ref={field} role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
      aria-activedescendant={current ? listId + '-' + index : undefined} aria-label="Search conversations"
      placeholder="Search by name or ID" value={query} clearLabel="Clear search" spellCheck={false}
      onValueChange={value => {
        search(value)
        if (!value.trim()) {
          setRemoteTerm('')
          setCursor({ query: '', previous: [], visited: new Set(), pages: 0 })
        }
        setHighlight('')
      }}
      onKeyDown={event => {
        if (!current) return
        if (event.key === 'Enter') {
          event.preventDefault()
          choose(current)
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const next = index + (event.key === 'ArrowDown' ? 1 : -1)
          setHighlight(results[(next + results.length) % results.length]!.channelId)
        }
      }} />
    <div className="conversation-list__results" id={listId} role="listbox" aria-label="Conversations">
      {results.map((item, i) => <ConversationOption key={item.channelId} item={item} id={listId + '-' + i}
        selected={item.channelId === selected} activeRow={i === index ? row : undefined} choose={choose} />)}
    </div>
    {mismatch ? <p role="alert">Account changed. Check the account again.</p> :
      repeated ? <p role="alert">The directory returned a previous page. Reopen the list to search again.</p> :
      error ? <div className="context-line"><p role="alert">{error}</p><Button onClick={reload}>Retry</Button></div> :
      <div className="conversation-list__footer">
        <span role="status">{directoryStatus(!!term, results.length, !page || remoteTerm !== term, !!next,
          !!term && activeCursor.pages >= MAX_AUTOMATIC_SEARCH_CONTINUATIONS && !!next)}</span>
        {next && (!term || activeCursor.pages >= MAX_AUTOMATIC_SEARCH_CONTINUATIONS) && <Button onClick={() => {
          field.current?.focus({ preventScroll: true })
          advance()
        }}>Load more</Button>}
      </div>}
  </div>
}

export function useConversationPicker(account: Account | undefined) {
  const [open, show] = useState(false)
  useLayoutEffect(() => { show(false) }, [account])
  return { account, open, show }
}

export function ConversationPicker({ picker, choice, onSelect, children }: {
  picker: ReturnType<typeof useConversationPicker>; choice: ConversationChoice; onSelect(value: ConversationChoice): void; children?: ReactNode
}) {
  const { account, open, show } = picker
  const focusManual = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const channelId = conversationId(choice)
  const manual = typeof choice === 'string'
  function close() {
    show(false)
    trigger.current?.focus({ preventScroll: true })
  }
  return <>
    {account && <div className="conversation-picker">
      <div className="conversation-picker__actions">
        {choice && !manual && <div className="conversation-choice" role="status"><ConversationLabel item={choice} /></div>}
        <Button ref={trigger} aria-expanded={open} variant={choice === undefined && !open ? 'primary' : 'secondary'}
          onClick={() => open ? close() : show(true)}>
          {!open && <SemanticIcon name={choice && !manual ? 'action.edit' : 'action.search'} size={13} aria-hidden="true" />}
          {open ? 'Close list' : choice && !manual ? 'Change conversation' : 'Browse conversations'}
        </Button>
        {(choice === undefined || open) && <Button onClick={() => {
          show(false)
          focusManual.current = true
          onSelect(channelId)
        }}>Enter ID</Button>}
      </div>
      {open ? <ConversationList account={account} selected={channelId} close={close} choose={item => { onSelect(item); close() }} /> :
        manual && <div>
          <label>Conversation ID
            <TextInput aria-label="Conversation ID" spellCheck={false} value={choice}
              ref={node => { if (node && focusManual.current) { focusManual.current = false; node.focus() } }}
              placeholder={channelHint(account.adapterId)} onChange={e => onSelect(e.target.value)} />
          </label>
          {channelId && !validChannelId(account.adapterId, channelId) && <p role="alert">Enter a conversation ID like {channelHint(account.adapterId)}.</p>}
          <ConversationIdHelp adapterId={account.adapterId} />
        </div>}
    </div>}
    {children && <div hidden={open} className="conversation-picker__next">{children}</div>}
  </>
}

export function SavedSourcePicker({ active, onSelect }: { active: boolean; onSelect(item: HumanSource): void }) {
  const [after, move] = useState<ContextSource>()
  const { page, error, reload } = useContextRead(active, 'context.sources', after ? { after } : {})
  return <>
    {error ? <p role="alert">{error} <Button onClick={reload}>Retry sources</Button></p> :
      !page ? <p role="status">Loading saved sources…</p> :
        !page.sources.length ? <p>No saved sources on this page.</p> :
          <label>Saved source
            <NativeSelect aria-label="Saved source" value="" onChange={event => {
              const item = page.sources[Number(event.target.value)]
              if (item) onSelect(item)
            }}>
              <option value="" disabled>Choose a saved conversation</option>
              {page.sources.map(({ source }, index) => <option value={index} key={JSON.stringify(source)}>
                {humanConnectorName(source.adapterId)} · {source.channelId} · {source.accountId}
              </option>)}
            </NativeSelect>
          </label>}
    {(after || page?.next) && <div className="context-actions">
      {after && <Button onClick={() => move(undefined)}>First sources</Button>}
      {page?.next && <Button onClick={() => move(page.next!)}>Next sources</Button>}
    </div>}
  </>
}
