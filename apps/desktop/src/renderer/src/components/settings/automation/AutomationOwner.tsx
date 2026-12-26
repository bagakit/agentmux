import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SearchInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import type { SettingsPaneProps } from '../settings-catalog'
import { repeatedNames } from '../context/ContextConversation'
import type { HomeSelection } from '../context/LocalMotePane'
import './automation-owner.css'

const MoteIcon = semanticIconComponent('object.mote')
const Forward = semanticIconComponent('navigation.forward')

/** Browse the local directory. Reading a Mote's rules or board starts only after choosing it. */
export function AutomationOwner({ homes, home, select, board = false, onNavigate }: HomeSelection & Pick<SettingsPaneProps, 'onNavigate'> & {
  board?: boolean
}) {
  const [query, search] = useState('')
  const [expanded, show] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const focus = useRef(false)
  const id = useId()
  const open = !home || expanded
  const needle = query.trim().toLowerCase()
  const matches = open ? homes.filter(item => !needle || [item.name, item.path, item.summary]
    .some(text => text?.toLowerCase().includes(needle))) : []
  const duplicates = useMemo(() => repeatedNames(homes.map(item => item.name)), [homes])
  useLayoutEffect(() => {
    if (!focus.current) return
    focus.current = false
    if (open) input.current?.focus()
    else (toggle.current ?? heading.current)?.focus()
  }, [open])

  function change(next?: string) {
    focus.current = true
    if (next) select(next)
    search('')
    show(!open)
  }

  return <div className="automation-owner" onKeyDown={event => {
    if (event.key !== 'Escape' || !open || isImeOwnedKeyboardEvent(event.nativeEvent)) return
    if (!query && !home) return
    event.preventDefault()
    event.stopPropagation()
    if (query) { search(''); input.current?.focus() }
    else change()
  }}>
    <div className="context-line">
      <div>
        <h3 ref={heading} tabIndex={-1}>{home ? <>{board ? 'Follow-ups for ' : 'Rules for '}<bdi>{home.name}</bdi></>
          : board ? 'Choose a Mote to review its plans' : 'Choose a Mote to see its rules'}</h3>
        {home && <details className="automation-owner__folder" key={home.id}>
          <summary>{duplicates.has(home.name) ? <>Folder · <code>{home.path}</code></> : 'Mote details'}</summary>
          {home.summary && <p dir="auto">{home.summary}</p>}
          {!duplicates.has(home.name) && <p>Folder · <code>{home.path}</code></p>}
          <p>Switching Motes leaves access and assignments unchanged.</p>
        </details>}
      </div>
      {home && <div className="context-actions">
        {homes.length > 1 && <Button ref={toggle} aria-expanded={open} aria-controls={open ? id : undefined}
          onClick={() => change()}>{open ? 'Cancel' : 'Change Mote'}</Button>}
        {!open && <Button onClick={() => onNavigate(board ? 'automation-hooks' : 'automation-matters', JSON.stringify({ target: home.target }))}>
          {board ? 'Event rules' : 'Follow-ups'}
        </Button>}
      </div>}
    </div>
    {home?.archived && <p role="status">{board ? 'Archived Mote. Its follow-ups are read-only.'
      : 'Archived Mote. Existing rules can still run. Pause rules here or restore this Mote to set up new ones.'}</p>}
    {open && <div id={id} className="automation-owner__directory">
      <p>Switching Motes only changes this view. Access and assignments stay the same.</p>
      <SearchInput ref={input} aria-label="Find a Mote" value={query} onValueChange={search}
        placeholder="Find a Mote by name, description or folder" clearLabel="Clear Mote search"
        spellCheck={false} onKeyDown={event => {
          if (event.key === 'Enter' && matches.length === 1) {
            event.preventDefault()
            change(matches[0]!.id)
          }
        }} />
      {matches.length ? <ul aria-label="Local Motes">
        {matches.map(item => <li key={item.id}>
          <button type="button" aria-current={home?.id === item.id || undefined} onClick={() => change(item.id)}>
            <MoteIcon size={19} aria-hidden="true" />
            <span>
              <strong dir="auto">{item.name}</strong>
              {item.archived && <small>Archived</small>}
              {item.summary && <bdi>{item.summary}</bdi>}
              {(duplicates.has(item.name) || needle && item.path.toLowerCase().includes(needle)) && <code>Folder · {item.path}</code>}
            </span>
            {home?.id === item.id ? <small>Viewing</small> : <Forward size={15} aria-hidden="true" />}
          </button>
        </li>)}
      </ul> : <p role="status">No matching Motes. Try a different name or clear the search.</p>}
    </div>}
  </div>
}
