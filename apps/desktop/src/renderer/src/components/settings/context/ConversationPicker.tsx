import { memo, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { NativeSelect, SearchInput, TextInput } from '@agentmux/client-ui/input'
import type { ContextCapability, ContextSource, HumanSource } from '@agentmux/core'
import { discoveryLimits } from '@agentmux/core/context-discovery'
import { channelHint, ConversationIdHelp, DirectSearchHelp, humanConnectorName, validChannelId } from './HumanConnectorCatalog'
import { useContextRead } from './useContextRead'
import { useConversationSearch, type Conversation, type PickerMode } from './useConversationSearch'
import './ConversationPicker.css'

export type { Conversation }
type Account = Omit<ContextSource, 'channelId'>
// A manual draft keeps its raw input. Discovered names never enter the source identity.
export type ConversationChoice = Conversation | string | undefined

export function conversationId(choice: ConversationChoice) {
  return typeof choice === 'string' ? choice.trim() : choice?.channelId ?? ''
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

const searchAction = { both: 'Search chats', groups: 'Search groups', direct: 'Find direct chats' }

function ConversationList({ account, mode, selected, choose, close }: {
  account: Account; mode: PickerMode; selected: string | ReadonlyMap<string, Conversation>; choose(item: Conversation): void; close(): void
}) {
  const { search, groups, direct, input, directory, people, directTooLong, results, loaded, empty, repeated, loadMore } =
    useConversationSearch(account, mode)
  const { page, error, mismatch } = directory
  const [highlight, setHighlight] = useState(typeof selected === 'string' ? selected : '')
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
    input.submit()
    field.current?.focus({ preventScroll: true })
  }

  const count = results.length
  const directCount = people.page?.conversations.length ?? 0
  const status = search ? [
    groups && !mismatch && !error && (!page ? 'Searching groups…' : loaded === 1 ? '1 group' : loaded + ' groups'),
    direct && !people.mismatch && !people.error && !directTooLong && (!people.page ? 'Searching direct chats…' :
      directCount === 1 ? '1 direct chat' : directCount + ' direct chats')
  ].filter(Boolean).join(' · ') :
    mismatch || error ? '' : !page ? 'Loading conversations…' :
    !count && input.draft.trim() ? 'No matches in loaded conversations.' :
    !count ? (loadMore ? 'No conversations on this page.' : 'No conversations found. Try Enter ID.') :
    input.draft.trim() ? count + ' of ' + loaded + ' loaded' : count + ' loaded'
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
        value={input.draft} clearLabel="Clear search" spellCheck={false}
        onValueChange={value => {
          input.change(value)
          setHighlight('')
        }}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault()
            if (input.editing) submit()
            else if (current) choose(current)
          } else if (current && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            const next = index + (event.key === 'ArrowDown' ? 1 : -1)
            setHighlight(results[(next + results.length) % results.length]!.channelId)
          }
        }} />
      {search && <Button variant="primary" disabled={!input.canSubmit} onClick={submit}>Search</Button>}
    </div>
    {search && <small>Search sends your keyword to {humanConnectorName(account.adapterId)} for {
      mode === 'both' ? 'joined groups and people you’ve chatted with' : groups ? 'joined groups' : 'people you’ve chatted with'}.</small>}
    <div className="conversation-list__results" id={listId} role="listbox" aria-label="Conversations" aria-multiselectable={typeof selected !== 'string'}>
      {results.map((item, i) => <ConversationOption key={item.channelId} item={item} id={listId + '-' + i}
        selected={typeof selected === 'string' ? item.channelId === selected : selected.has(item.channelId)} activeRow={i === index ? row : undefined} choose={choose} />)}
    </div>
    {input.tooLong ? <p role="alert">Use up to {input.limit} characters.</p> : !input.editing && <>
      {(mismatch || people.mismatch) && <p role="alert">Account changed. Check the account again.</p>}
      {repeated && <p role="alert">The service returned a previous page. Reopen the list to try again.</p>}
      {(error || page?.partial) && <div className="context-line context-notice" role="alert">
        <div>{error ? <><strong>{groups ? 'Couldn’t search groups' : 'Couldn’t load conversations'}</strong><p>{error}</p></> :
          groups ? 'Some group results could not be verified.' : 'Some conversations could not be verified.'}</div>
        <Button onClick={directory.reload}>{mode === 'both' ? 'Retry groups' : 'Retry'}</Button>
      </div>}
      {(people.error || people.page?.partial) && <div className="context-line context-notice" role="alert">
        <div>{people.error ? <>
          <strong>Couldn’t find direct chats</strong><p>{people.error}</p>
          <DirectSearchHelp adapterId={account.adapterId} />
        </> : 'Some direct chats could not be verified.'}</div>
        <Button onClick={people.reload}>Retry direct chats</Button>
      </div>}
      {directTooLong && <p role="status">Use up to {discoveryLimits.directQuery} characters to include direct chats.</p>}
      {people.page?.refine && <p role="status">More direct chats match. Try a more specific name.</p>}
      {status && <div className="conversation-list__footer">
        <span role="status">{empty ? 'No chats found. Try another name or enter an ID.' : status}</span>
        {loadMore && <Button onClick={() => {
          field.current?.focus({ preventScroll: true })
          loadMore()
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
  const browse = capabilities?.includes('discover') ?? false
  // A catalog refresh must not silently change which platform operations a submitted keyword runs.
  const available = open === 'browse' ? browse : open === mode
  return { account, open: available ? open : undefined, show, mode, browse } as const
}

export function ConversationPicker({ picker, choice, onSelect, multiple, children }: {
  multiple?: ReadonlyMap<string, Conversation>
  picker: ReturnType<typeof useConversationPicker>; choice: ConversationChoice; onSelect(value: ConversationChoice): void; children?: ReactNode
}) {
  const { account, open, show, mode, browse } = picker
  const searching = open && open !== 'browse'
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
          {mode && <Button aria-expanded={!!searching}
            variant={choice === undefined && !open ? 'primary' : 'secondary'}
            onClick={event => toggle(mode, event.currentTarget)}>
            {searching ? 'Close search' : searchAction[mode]}
          </Button>}
          {browse && <Button aria-expanded={open === 'browse'} variant={!mode && choice === undefined && !open ? 'primary' : 'secondary'}
            onClick={event => toggle('browse', event.currentTarget)}>
            {!open && (!mode || (choice && !manual)) && <SemanticIcon name={choice && !manual ? 'action.edit' : 'action.search'} size={13} aria-hidden="true" />}
            {open === 'browse' ? 'Close list' : choice && !manual ? 'Change conversation' : 'Browse conversations'}
          </Button>}
          {(!browse || choice === undefined || open || multiple && !manual) && <Button onClick={() => {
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
              onClick={() => onSelect({ channelId })}>Add ID</Button>
            <Button onClick={() => onSelect(undefined)}>Close ID entry</Button>
          </div>}
          <ConversationIdHelp adapterId={account.adapterId} search={mode && mode !== 'groups' ? searchAction[mode] : undefined} />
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
              <option value="" disabled>Choose a saved source</option>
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
