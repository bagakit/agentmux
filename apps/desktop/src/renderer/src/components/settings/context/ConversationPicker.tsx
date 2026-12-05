import { useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect } from '@agentmux/client-ui/input'
import type { ContextSource, HumanSource } from '@agentmux/core'
import { humanConnectorName } from './HumanConnectorCatalog'
import { useContextRead } from './useContextRead'

export function ConversationPicker({ account, channelId, onSelect }: {
  account: Omit<ContextSource, 'channelId'>; channelId: string; onSelect(id: string): void
}) {
  const [open, setOpen] = useState(false)
  const [after, setAfter] = useState<string>()
  const { page, error, reload } = useContextRead(open, 'context.discover', { ...account, ...(after && { after }) })
  if (!open) return <div><Button onClick={() => setOpen(true)}>Browse conversations</Button></div>
  const issue = error || (page && (page.accountId !== account.accountId || page.adapterId !== account.adapterId)
    ? 'Account changed. Check the account again.' : '')
  return <>
    {issue ? <div className="context-line"><p role="alert">{issue}</p><Button onClick={reload}>Retry</Button></div> :
      !page ? <p role="status">Loading conversations…</p> :
        !page.conversations.length ? <p>No conversations on this page.</p> :
          <label>Conversations
            <NativeSelect aria-label="Conversations" value={channelId} onChange={e => onSelect(e.target.value)}>
              <option value="">Choose a conversation</option>
              {page.conversations.map(({ channelId: id, name }) =>
                <option key={id} value={id}>{name ? name + ' · ' + id : id}</option>)}
            </NativeSelect>
          </label>}
    <div className="context-actions">
      {after && <Button onClick={() => setAfter(undefined)}>First conversations</Button>}
      {!issue && page?.next && <Button onClick={() => setAfter(page.next!)}>Next conversations</Button>}
      <Button onClick={() => { setOpen(false); setAfter(undefined) }}>Close list</Button>
    </div>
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
