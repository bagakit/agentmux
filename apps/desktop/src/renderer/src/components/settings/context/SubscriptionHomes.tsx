import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { SearchInput } from '@agentmux/client-ui/input'
import { repeatedNames } from './ContextConversation'
import type { HomeSelection } from './LocalMotePane'
import './subscription-homes.css'

const Mote = semanticIconComponent('object.mote')
const Selected = semanticIconComponent('status.selected')

export function SubscriptionHomes({ homes, home, select }: HomeSelection) {
  const [query, search] = useState('')
  const current = useRef<HTMLButtonElement>(null)
  const duplicates = useMemo(() => repeatedNames(homes.map(item => item.name)), [homes])
  const sole = home && homes.length === 1
  const needle = query.trim().toLowerCase()
  const matches = needle ? homes.filter(item =>
    [item.name, item.path, item.summary].some(value => value?.toLowerCase().includes(needle))) : homes

  // Clearing a filter can put the chosen Mote below the fold. Leave Settings and focus in place.
  useLayoutEffect(() => {
    const button = current.current
    const list = button?.parentElement
    if (!button || !list || needle || list.scrollHeight <= list.clientHeight) return
    const top = button.offsetTop
    const bottom = top + button.offsetHeight
    if (top < list.scrollTop) list.scrollTop = top
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
  }, [home?.id, homes, needle])

  function choose(id: string) {
    search('')
    select(id)
  }

  return <div className="subscription-homes">
    <div className="context-line">
      <h3>{home ? <><Mote size={17} aria-hidden /> <bdi title={home.path}>{home.name}</bdi>
        {duplicates.has(home.name) && <code>{home.path}</code>}</> : 'Choose a Mote'}</h3>
      {!sole && (homes.length > 6 || query) && <SearchInput aria-label="Find a Mote"
        placeholder="Find a Mote" value={query} onValueChange={search} clearLabel="Clear Mote search"
        onKeyDown={event => {
          if (isImeOwnedKeyboardEvent(event.nativeEvent)) return
          if (event.key === 'Escape' && query) {
            event.preventDefault()
            event.stopPropagation()
            search('')
          } else if (event.key === 'Enter' && matches.length === 1) {
            event.preventDefault()
            choose(matches[0]!.id)
          }
        }} />}
    </div>
    {!sole && <div role="group" aria-label="Local Motes" className="subscription-homes__choices">
      {matches.map(item => <button type="button" key={item.id} title={item.path}
        ref={home?.id === item.id ? current : undefined}
        aria-current={home?.id === item.id || undefined} onClick={() => choose(item.id)}>
        <span>
          <bdi>{item.name}</bdi>
          {item.archived && <small>Archived</small>}
          {duplicates.has(item.name) && <code>{item.path}</code>}
        </span>
        {home?.id === item.id && <Selected size={16} aria-hidden />}
      </button>)}
      {!matches.length && <p role="status">No matching Motes.</p>}
    </div>}
    {home?.archived && <p role="status">Archived Mote. Restore it in Motes to resume paused sources.</p>}
  </div>
}
