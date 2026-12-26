import { useState, type ComponentType } from 'react'
import { ChannelProfileAvatar } from '@agentmux/client-ui/components/ChannelProfileAvatar'
import { SearchInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import './ConnectorDirectory.css'

const Forward = semanticIconComponent('navigation.forward')

export type ConnectorInstance = {
  id: string
  title: string
  description: string
  icon: ComponentType<{ size?: number | undefined }>
  avatar?: { url: string; key: string } | undefined
  status?: string
  keywords?: string
  onOpen?: () => void
}
export type ConnectorType = Omit<ConnectorInstance, 'status' | 'onOpen'> & { onOpen(): void }

export function ConnectorTypeGrid({ items }: { items: readonly ConnectorType[] }) {
  return <Directory items={items} types />
}

export function ConnectorInstanceList({ items }: { items: readonly ConnectorInstance[] }) {
  return <Directory items={items} types={false} />
}

/** Presentation only. A filter never reads credentials or contacts a platform. */
function Directory({ items, types }: { items: readonly ConnectorInstance[]; types: boolean }) {
  const [query, setQuery] = useState('')
  if (!items.length) return null
  const filter = items.length > (types ? 4 : 1)
  const needle = filter ? query.trim().toLowerCase() : ''
  const shown = needle ? items.filter(item =>
    [item.title, item.description, item.keywords].some(text => text?.toLowerCase().includes(needle))) : items
  const label = types ? 'Find a platform' : 'Find a connection'
  return <div className="connector-directory">
    {filter && <SearchInput value={query} onValueChange={setQuery} placeholder={label} aria-label={label}
      clearLabel="Clear filter" onKeyDown={event => {
        if (event.key === 'Escape' && query && !isImeOwnedKeyboardEvent(event.nativeEvent)) {
          event.preventDefault()
          event.stopPropagation()
          setQuery('')
        }
      }} />}
    {shown.length ? <div className={types ? 'connector-directory__grid' : 'connector-directory__list'} role="list">
      {shown.map(({ id, title, description, status, avatar, icon: Icon, onOpen }) => {
        const content = <>
          <ChannelProfileAvatar key={avatar?.key} url={avatar?.url} size={32}>
            <Icon size={types ? 24 : 20} />
          </ChannelProfileAvatar>
          <span className="connector-directory__copy"><strong>{title}</strong><small>{description}</small></span>
          {status && <span className="connector-directory__status">{status}</span>}
          {onOpen && <Forward size={14} aria-hidden="true" />}
        </>
        const row = {
          className: 'connector-directory__entry',
          'data-connector-type': types ? id : undefined,
          'data-connector-instance': types ? undefined : id
        }
        return <div role="listitem" key={id}>
          {onOpen ? <button type="button" {...row} onClick={onOpen}>{content}</button> : <div {...row}>{content}</div>}
        </div>
      })}
    </div> : <p className="settings-group-note" role="status">{types ? 'No matching platforms.' : 'No matching connections.'}</p>}
  </div>
}
