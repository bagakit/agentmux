import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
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
  groupQuery: string | undefined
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

type PickerMode = 'groups' | 'browse'
const firstPage = (groupQuery?: string): ConversationCursor => ({ groupQuery, loaded: [], visited: new Set() })

function ConversationList({ account, groups, selected, choose, close }: {
  account: Account; groups: boolean; selected: string; choose(item: Conversation): void; close(): void
}) {
  const [cursor, setCursor] = useState(() => firstPage())
  const [draft, setDraft] = useState('')
  const term = draft.trim()
  const editing = groups && term !== cursor.groupQuery
  const tooLong = groups && Array.from(term).length > 64
  const { page, error, reload } = useContextRead(!groups || !!cursor.groupQuery, 'context.discover', {
    ...account, ...(cursor.groupQuery && { groupQuery: cursor.groupQuery }), ...(cursor.after && { after: cursor.after })
  })
  const mismatch = page && (page.adapterId !== account.adapterId || page.accountId !== account.accountId)
  const items = useMemo(() => page && !mismatch ? mergeConversations(cursor.loaded, page.conversations) : cursor.loaded,
    [cursor.loaded, page, mismatch])
  const next = page?.next
  const repeated = next && cursor.visited.has(next)
  const [highlight, setHighlight] = useState(selected)
  const results = useMemo(() => {
    if (editing || mismatch) return []
    return groups ? items : filterConversations(items, term)
  }, [items, term, groups, mismatch, editing])
  const index = Math.max(0, results.findIndex(item => item.channelId === highlight))
  const current = results[index]
  const listId = useId()
  const field = useRef<HTMLInputElement>(null)
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { field.current?.focus() }, [])
  useLayoutEffect(() => { row.current?.scrollIntoView({ block: 'nearest' }) }, [index, current])

  function submit() {
    if (!term || tooLong || !editing) return
    setCursor(firstPage(term))
    field.current?.focus({ preventScroll: true })
  }

  const count = results.length
  const status = !page ? (groups ? 'Searching groups…' : 'Loading conversations…') :
    !count && groups ? (next ? 'No groups on this page.' : 'No groups found. Try another keyword or enter an ID.') :
    !count && term ? 'No matches in loaded conversations.' :
    !count ? (next ? 'No conversations on this page.' : 'No conversations found. Try Enter ID.') :
    groups ? (count === 1 ? '1 group found' : count + ' groups found') :
    term ? count + ' of ' + items.length + ' loaded' : count + ' loaded'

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
        aria-label={groups ? 'Search joined groups' : 'Filter loaded conversations'}
        placeholder={groups ? 'Search joined groups' : 'Filter loaded names or IDs'}
        value={draft} clearLabel="Clear search" spellCheck={false}
        onValueChange={value => {
          setDraft(value)
          if (groups && !value.trim()) setCursor(firstPage())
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
      {groups && <Button variant="primary" disabled={!editing || !term || tooLong} onClick={submit}>Search</Button>}
    </div>
    {groups && <small>Search sends your keyword to the platform via {humanConnectorName(account.adapterId)}. Only joined groups are included.</small>}
    <div className="conversation-list__results" id={listId} role="listbox" aria-label="Conversations">
      {results.map((item, i) => <ConversationOption key={item.channelId} item={item} id={listId + '-' + i}
        selected={item.channelId === selected} activeRow={i === index ? row : undefined} choose={choose} />)}
    </div>
    {tooLong ? <p role="alert">Use up to 64 characters.</p> :
      editing ? null :
      mismatch ? <p role="alert">Account changed. Check the account again.</p> :
      repeated ? <p role="alert">The service returned a previous page. Reopen the list to try again.</p> :
      error ? <div className="context-line context-notice" role="alert">
        <div><strong>{groups ? 'Couldn’t search groups' : 'Couldn’t load conversations'}</strong><p>{error}</p></div>
        <Button onClick={reload}>Retry</Button>
      </div> :
      <div className="conversation-list__footer">
        <span role="status">{status}</span>
        {next && <Button onClick={() => {
          field.current?.focus({ preventScroll: true })
          setCursor({ ...cursor, loaded: items, after: next, visited: new Set(cursor.visited).add(next) })
        }}>Load more</Button>}
      </div>}
  </div>
}

export function useConversationPicker(account: Account | undefined, canSearch = false) {
  const [open, show] = useState<PickerMode>()
  useLayoutEffect(() => { show(undefined) }, [account])
  return { account, open, show, canSearch }
}

export function ConversationPicker({ picker, choice, onSelect, children }: {
  picker: ReturnType<typeof useConversationPicker>; choice: ConversationChoice; onSelect(value: ConversationChoice): void; children?: ReactNode
}) {
  const { account, open, show, canSearch } = picker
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
          {(canSearch || open === 'groups') && <Button aria-expanded={open === 'groups'}
            variant={choice === undefined && !open ? 'primary' : 'secondary'}
            onClick={event => toggle('groups', event.currentTarget)}>
            {open === 'groups' ? 'Close search' : 'Search groups'}
          </Button>}
          <Button aria-expanded={open === 'browse'} variant={!canSearch && choice === undefined && !open ? 'primary' : 'secondary'}
            onClick={event => toggle('browse', event.currentTarget)}>
            {!open && (!canSearch || (choice && !manual)) && <SemanticIcon name={choice && !manual ? 'action.edit' : 'action.search'} size={13} aria-hidden="true" />}
            {open === 'browse' ? 'Close list' : choice && !manual ? 'Change conversation' : 'Browse conversations'}
          </Button>
          {(choice === undefined || open) && <Button onClick={() => {
            show(undefined)
            focusManual.current = true
            onSelect(channelId)
          }}>Enter ID</Button>}
        </div>
      </div>
      {open ? <ConversationList key={open} groups={open === 'groups'} account={account} selected={channelId} close={close} choose={item => { onSelect(item); close() }} /> :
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
