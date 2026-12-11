import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { NativeSelect, SearchInput, TextInput } from '@agentmux/client-ui/input'
import type { ContextSource, HumanSource } from '@agentmux/core'
import { humanConversationMatcher, type HumanConversation as Conversation } from '@agentmux/core/context-discovery'
import { channelHint, ConversationIdHelp, humanConnectorName, validChannelId } from './HumanConnectorCatalog'
import { useContextRead } from './useContextRead'
import './ConversationPicker.css'

type Account = Omit<ContextSource, 'channelId'>
type ConversationCursor = {
  query: string
  after?: string
  loaded: Conversation[]
  visited: Set<string>
}
// A manual draft keeps its raw input. Discovered names never enter the source identity.
export type ConversationChoice = Conversation | string | undefined

export function conversationId(choice: ConversationChoice) {
  return typeof choice === 'string' ? choice.trim() : choice?.channelId ?? ''
}

function filterConversations(items: Conversation[], query: string) {
  if (!query) return items
  const match = humanConversationMatcher(query)
  const groups: Record<NonNullable<ReturnType<typeof match>>, Conversation[]> = { id: [], name: [], prefix: [], contains: [] }
  for (const item of items) {
    const kind = match(item)
    if (kind) groups[kind].push(item)
  }
  return groups.id.concat(groups.name, groups.prefix, groups.contains)
}

function mergeConversations(loaded: Conversation[], incoming: Conversation[]) {
  if (!incoming.length) return loaded
  const unique = new Map(loaded.map(item => [item.channelId, item]))
  for (const item of incoming) unique.set(item.channelId, item)
  return [...unique.values()]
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
const emptyConversationCursor = (query = ''): ConversationCursor => ({
  query, loaded: [], visited: new Set()
})

function directoryStatus(searching: boolean, count: number, loading: boolean, more: boolean, paused: boolean) {
  if (paused) return `Search paused after ${MAX_AUTOMATIC_SEARCH_CONTINUATIONS} automatic continuations. Load more to continue.`
  if (searching && (loading || more)) return 'Searching conversations…'
  if (loading) return 'Loading conversations…'
  if (!count) return more ? 'No conversations on this page.' : 'No conversations found. Try another name or use Enter ID.'
  if (!searching) return count + ' loaded'
  return count === 1 ? '1 conversation found' : count + ' conversations found'
}

function ConversationList({ account, selected, choose, close }: {
  account: Account; selected: string; choose(item: Conversation): void; close(): void
}) {
  const [cursor, setCursor] = useState<ConversationCursor>(() => emptyConversationCursor())
  const [draft, setDraft] = useState<{ text: string; preview: Conversation[] }>({ text: '', preview: [] })
  const term = draft.text.trim()
  const editing = term !== cursor.query
  useEffect(() => {
    if (!editing) return
    const timer = setTimeout(() => setCursor(emptyConversationCursor(term)), 300)
    return () => clearTimeout(timer)
  }, [term, editing])
  const { page, error, reload } = useContextRead(true, 'context.discover', {
    ...account, ...(cursor.query && { query: cursor.query }), ...(cursor.after && { after: cursor.after })
  })
  const mismatch = page && (page.adapterId !== account.adapterId || page.accountId !== account.accountId)
  const items = useMemo(() => page && !mismatch ? mergeConversations(cursor.loaded, page.conversations) : cursor.loaded,
    [cursor.loaded, page, mismatch])
  const next = mismatch || editing ? null : page?.next
  const repeated = next && cursor.visited.has(next)
  const paused = !!term && !!next && cursor.visited.size >= MAX_AUTOMATIC_SEARCH_CONTINUATIONS
  const advance = useCallback(() => {
    if (next && !repeated) setCursor({ query: cursor.query, loaded: items, after: next, visited: new Set(cursor.visited).add(next) })
  }, [next, repeated, items, cursor])

  // Discovery is account-scoped. Keep the query local and pace one page at a time.
  useEffect(() => {
    if (!term || !next || repeated || paused) return
    const timer = setTimeout(advance, 300)
    return () => clearTimeout(timer)
  }, [term, next, repeated, paused, advance])

  const [highlight, setHighlight] = useState(selected)
  const candidates = useMemo(() => {
    if (mismatch) return []
    if (editing) return draft.preview
    if (term && page?.next !== null && draft.preview.length) return mergeConversations(draft.preview, items)
    return items
  }, [items, term, mismatch, editing, draft.preview, page?.next])
  const results = useMemo(() => filterConversations(candidates, term), [candidates, term])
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
      placeholder="Search by name or ID" value={draft.text} clearLabel="Clear search" spellCheck={false}
      onValueChange={value => {
        const input = value.trim()
        setDraft({ text: value, preview: input ? candidates : [] })
        if (!input && cursor.query) setCursor(emptyConversationCursor())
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
      error && !editing ? <div className="context-line context-notice" role="alert">
        <div><strong>Couldn’t load conversations</strong><p>{error}</p></div><Button onClick={reload}>Retry</Button>
      </div> :
      <div className="conversation-list__footer">
        <span role="status">{directoryStatus(!!term, results.length, !page || editing, !!next, paused)}</span>
        {next && (!term || paused) && <Button onClick={() => {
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
