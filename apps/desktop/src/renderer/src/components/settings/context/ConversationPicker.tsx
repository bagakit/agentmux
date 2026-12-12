import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { NativeSelect, SearchInput, TextInput } from '@agentmux/client-ui/input'
import type { ContextCapability, ContextSource, HumanSource } from '@agentmux/core'
import { humanConversationMatcher, type HumanConversation } from '@agentmux/core/context-discovery'
import { channelHint, ConversationIdHelp, humanConnectorName, validChannelId } from './HumanConnectorCatalog'
import { useContextRead } from './useContextRead'
import './ConversationPicker.css'

export type Conversation = HumanConversation & { kind?: 'Direct' | 'Group' }
type Account = Omit<ContextSource, 'channelId'>
type ConversationCursor = {
  query: string | undefined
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
    {item.kind && <span className="conversation-choice__kind">{item.kind}</span>}
  </>
}

const ConversationOption = memo(function ConversationOption({ item, id, selected, activeRow, choose }: {
  item: Conversation; id: string; selected: boolean; activeRow: Ref<HTMLDivElement> | undefined; choose(item: Conversation): void
}) {
  return <div role="option" id={id} aria-label={[item.kind, item.name, item.channelId].filter(Boolean).join(' · ')}
    aria-selected={selected} ref={activeRow} className="conversation-choice" data-active={!!activeRow}
    onMouseDown={event => event.preventDefault()} onClick={() => choose(item)}>
    <ConversationLabel item={item} compact />
    {selected && <SemanticIcon name="control.checkbox-checked" size={16} aria-hidden="true" />}
  </div>
})

type PickerMode = 'both' | 'groups' | 'direct' | 'browse'
const firstPage = (query?: string): ConversationCursor => ({ query, loaded: [], visited: new Set() })
const searchAction = { both: 'Search chats', groups: 'Search groups', direct: 'Find direct chats' }

// Show early hits from each native ranking without comparing unrelated scores.
function combineChats(groups: Conversation[], direct: Conversation[]) {
  const results: Conversation[] = []
  const seen = new Set<string>()
  function add(item: Conversation | undefined, kind: 'Group' | 'Direct') {
    if (!item || seen.has(item.channelId)) return
    seen.add(item.channelId)
    results.push({ ...item, kind })
  }
  for (let i = 0; i < Math.max(groups.length, direct.length); ++i) {
    add(groups[i], 'Group')
    add(direct[i], 'Direct')
  }
  return results
}

function ConversationList({ account, mode, selected, choose, close }: {
  account: Account; mode: PickerMode; selected: string | ReadonlyMap<string, Conversation>; choose(item: Conversation): void; close(): void
}) {
  const search = mode !== 'browse'
  const groups = mode === 'both' || mode === 'groups'
  const direct = mode === 'both' || mode === 'direct'
  const [cursor, setCursor] = useState(() => firstPage())
  const [draft, setDraft] = useState('')
  const term = draft.trim()
  const editing = search && term !== cursor.query
  const limit = groups ? 64 : 50
  const tooLong = search && Array.from(term).length > limit
  const { page, error, reload } = useContextRead(!search || (groups && !!cursor.query), 'context.discover', {
    ...account, ...(cursor.query && { groupQuery: cursor.query }), ...(cursor.after && { after: cursor.after })
  })
  const directTooLong = direct && Array.from(cursor.query ?? '').length > 50
  const people = useContextRead(direct && !!cursor.query && !directTooLong, 'context.discover',
    { ...account, directQuery: cursor.query ?? '' })
  const mismatch = page && (page.adapterId !== account.adapterId || page.accountId !== account.accountId)
  const wrongPeer = people.page && (people.page.adapterId !== account.adapterId || people.page.accountId !== account.accountId)
  const items = useMemo(() => page && !mismatch ? mergeConversations(cursor.loaded, page.conversations) : cursor.loaded,
    [cursor.loaded, page, mismatch])
  const next = page?.next
  const repeated = next && cursor.visited.has(next)
  const [highlight, setHighlight] = useState(typeof selected === 'string' ? selected : '')
  const results = useMemo(() => {
    if (editing) return []
    if (!search) return mismatch ? [] : filterConversations(items, term)
    const found = mismatch ? [] : items
    return direct ? combineChats(found, wrongPeer ? [] : people.page?.conversations ?? []) : found
  }, [items, term, search, direct, mismatch, wrongPeer, people.page, editing])
  const index = Math.max(0, results.findIndex(item => item.channelId === highlight))
  const current = results[index]
  const listId = useId()
  const field = useRef<HTMLInputElement>(null)
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { field.current?.focus() }, [])
  // A later reply from the other search must not move Enter to a different chat.
  useLayoutEffect(() => {
    if (current && !highlight && direct) setHighlight(current.channelId)
    row.current?.scrollIntoView({ block: 'nearest' })
  }, [index, current, direct, highlight])

  function submit() {
    if (!term || tooLong || !editing) return
    setCursor(firstPage(term))
    field.current?.focus({ preventScroll: true })
  }

  const count = results.length
  const directCount = people.page?.conversations.length ?? 0
  const status = search ? [
    groups && !mismatch && !error && (!page ? 'Searching groups…' : items.length === 1 ? '1 group' : items.length + ' groups'),
    direct && !wrongPeer && !people.error && !directTooLong && (!people.page ? 'Searching direct chats…' :
      directCount === 1 ? '1 direct chat' : directCount + ' direct chats')
  ].filter(Boolean).join(' · ') :
    !page ? 'Loading conversations…' :
    !count && term ? 'No matches in loaded conversations.' :
    !count ? (next ? 'No conversations on this page.' : 'No conversations found. Try Enter ID.') :
    term ? count + ' of ' + items.length + ' loaded' : count + ' loaded'
  const empty = search && !people.page?.refine && !count && !next && !mismatch && !wrongPeer && (!groups || page) && (!direct || people.page)
  const label = mode === 'both' ? 'Search groups and direct chats' : groups ? 'Search joined groups' :
    direct ? 'Find direct chats by name' : 'Filter loaded conversations'

  return <div className="conversation-list" onKeyDown={event => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }}>
    <div className="conversation-list__input">
      <SearchInput ref={field} role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={current ? listId + '-' + index : undefined}
        aria-label={label}
        placeholder={search ? label : 'Filter loaded names or IDs'}
        value={draft} clearLabel="Clear search" spellCheck={false}
        onValueChange={value => {
          setDraft(value)
          if (search && !value.trim()) setCursor(firstPage())
          setHighlight('')
        }}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault()
            if (editing) submit()
            else if (current) choose(current)
          } else if (current && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            const next = index + (event.key === 'ArrowDown' ? 1 : -1)
            setHighlight(results[(next + results.length) % results.length]!.channelId)
          }
        }} />
      {search && <Button variant="primary" disabled={!editing || !term || tooLong} onClick={submit}>Search</Button>}
    </div>
    {search && <small>Search sends your keyword to {humanConnectorName(account.adapterId)} for {
      mode === 'both' ? 'joined groups and people you’ve chatted with' : groups ? 'joined groups' : 'people you’ve chatted with'}.</small>}
    <div className="conversation-list__results" id={listId} role="listbox" aria-label="Conversations" aria-multiselectable={typeof selected !== 'string'}>
      {results.map((item, i) => <ConversationOption key={item.channelId} item={item} id={listId + '-' + i}
        selected={typeof selected === 'string' ? item.channelId === selected : selected.has(item.channelId)} activeRow={i === index ? row : undefined} choose={choose} />)}
    </div>
    {tooLong ? <p role="alert">Use up to {limit} characters.</p> : !editing && <>
      {(mismatch || wrongPeer) && <p role="alert">Account changed. Check the account again.</p>}
      {repeated && <p role="alert">The service returned a previous page. Reopen the list to try again.</p>}
      {error && <div className="context-line context-notice" role="alert">
        <div><strong>{groups ? 'Couldn’t search groups' : 'Couldn’t load conversations'}</strong><p>{error}</p></div>
        <Button onClick={reload}>{mode === 'both' ? 'Retry groups' : 'Retry'}</Button>
      </div>}
      {people.error && <div className="context-line context-notice" role="alert">
        <div><strong>Couldn’t find direct chats</strong><p>{people.error}</p></div>
        <Button onClick={people.reload}>Retry direct chats</Button>
      </div>}
      {directTooLong && <p role="status">Use up to 50 characters to include direct chats.</p>}
      {people.page?.refine && !wrongPeer && <p role="status">More direct chats match. Try a more specific name.</p>}
      {status && <div className="conversation-list__footer">
        <span role="status">{empty ? 'No chats found. Try another name or enter an ID.' : status}</span>
        {next && !mismatch && !repeated && <Button onClick={() => {
          field.current?.focus({ preventScroll: true })
          setCursor({ ...cursor, loaded: items, after: next, visited: new Set(cursor.visited).add(next) })
        }}>{direct ? 'More groups' : 'Load more'}</Button>}
      </div>}
    </>}
  </div>
}

export function useConversationPicker(account: Account | undefined, capabilities?: readonly ContextCapability[]) {
  const [open, show] = useState<PickerMode>()
  useLayoutEffect(() => { show(undefined) }, [account])
  const groups = capabilities?.includes('search-groups')
  const direct = capabilities?.includes('search-direct')
  const mode = groups ? direct ? 'both' : 'groups' : direct ? 'direct' : undefined
  return { account, open, show, mode } as const
}

export function ConversationPicker({ picker, choice, onSelect, multiple, children }: {
  multiple?: ReadonlyMap<string, Conversation>
  picker: ReturnType<typeof useConversationPicker>; choice: ConversationChoice; onSelect(value: ConversationChoice): void; children?: ReactNode
}) {
  const { account, open, show, mode } = picker
  const searching = open && open !== 'browse'
  const searchMode = searching ? open : mode
  const focusManual = useRef(false)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const channelId = conversationId(choice)
  const manual = typeof choice === 'string'
  function close() {
    show(undefined)
    trigger.current?.focus({ preventScroll: true })
  }
  function toggle(mode: PickerMode, button: HTMLButtonElement) {
    if (mode === open) close()
    else {
      trigger.current = button
      show(mode)
    }
  }
  return <>
    {account && <div className="conversation-picker">
      <div className="conversation-picker__row">
        {choice && !manual && <div className="conversation-choice" role="status"><ConversationLabel item={choice} /></div>}
        <div className="conversation-picker__actions">
          {searchMode && <Button aria-expanded={!!searching}
            variant={choice === undefined && !open ? 'primary' : 'secondary'}
            onClick={event => toggle(searchMode, event.currentTarget)}>
            {searching ? 'Close search' : searchAction[searchMode]}
          </Button>}
          <Button aria-expanded={open === 'browse'} variant={!searchMode && choice === undefined && !open ? 'primary' : 'secondary'}
            onClick={event => toggle('browse', event.currentTarget)}>
            {!open && (!searchMode || (choice && !manual)) && <SemanticIcon name={choice && !manual ? 'action.edit' : 'action.search'} size={13} aria-hidden="true" />}
            {open === 'browse' ? 'Close list' : choice && !manual ? 'Change conversation' : 'Browse conversations'}
          </Button>
          {(choice === undefined || open || multiple && !manual) && <Button onClick={() => {
            show(undefined)
            focusManual.current = true
            onSelect(manual ? choice : channelId)
          }}>Enter ID</Button>}
        </div>
      </div>
      {open ? <ConversationList key={open} mode={open} account={account} selected={multiple ?? channelId} close={close}
        choose={item => { onSelect(item); if (!multiple) close() }} /> : null}
      {manual && (!open || multiple && choice) && <div>
          <label>Conversation ID
            <TextInput aria-label="Conversation ID" spellCheck={false} value={choice}
              ref={node => { if (node && focusManual.current) { focusManual.current = false; node.focus() } }}
              placeholder={channelHint(account.adapterId)} onChange={e => onSelect(e.target.value)} />
          </label>
          {channelId && !validChannelId(account.adapterId, channelId) && <p role="alert">Enter a conversation ID like {channelHint(account.adapterId)}.</p>}
          {multiple && <div className="context-actions">
            <Button disabled={!validChannelId(account.adapterId, channelId) || multiple.has(channelId)}
              onClick={() => { onSelect({ channelId }); onSelect('') }}>Add ID</Button>
            <Button onClick={() => onSelect(undefined)}>Close ID entry</Button>
          </div>}
          <ConversationIdHelp adapterId={account.adapterId} />
        </div>}
    </div>}
    {children && <div hidden={!!open} className="conversation-picker__next">{children}</div>}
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
              {page.sources.map(({ source, displayName }, index) => <option value={index} key={JSON.stringify(source)}>
                {humanConnectorName(source.adapterId)} · {displayName && displayName + ' · '}{source.channelId} · {source.accountId}
              </option>)}
            </NativeSelect>
          </label>}
    {(after || page?.next) && <div className="context-actions">
      {after && <Button onClick={() => move(undefined)}>First sources</Button>}
      {page?.next && <Button onClick={() => move(page.next!)}>Next sources</Button>}
    </div>}
  </>
}
