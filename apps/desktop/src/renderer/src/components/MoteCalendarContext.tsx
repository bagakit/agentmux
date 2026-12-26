import { useContext, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { ContextSubscription } from '@agentmux/core'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { ContextSyncStatus } from './ContextSyncStatus'
import { SettingsNavigation } from './SettingsNavigation'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { ContextDeliverySwitch } from './settings/context/ContextDeliverySwitch'
import { GrantAction, grantSubject, ReadingScope } from './settings/context/GrantControls'
import { useDeliveryPage, type DeliveryChange } from './settings/context/useDeliveryPage'
import '../styles/mote-calendar-context.css'

const ContextIcon = semanticIconComponent('object.human-context')
const Close = semanticIconComponent('action.close')

function Subscription({ item, archived, change, refresh, openHooks }: {
  refresh(): void
  openHooks: ((subscriptionId: string) => void) | null
  item: ContextSubscription; archived: boolean; change: DeliveryChange | undefined
}) {
  const { source, reviewed, pending, issue, more } = item
  return <li>
    <div className="mote-context__row">
      <div>
        <h3>{source.channelId}</h3>
        <p>{source.adapterId} · {source.accountId}</p>
      </div>
      {openHooks && !item.scope?.range && <GrantAction subject={grantSubject(source, undefined, true)}
        onClick={() => openHooks(item.subscriptionId)}>Hooks &amp; activity</GrantAction>}
      <ContextDeliverySwitch refresh={refresh} subscription={item} disabled={archived && item.receiving === false} change={change} />
    </div>
    <ReadingScope item={item} />
    <p>{reviewed ? 'Reviewed through #' + reviewed : 'No messages reviewed yet'}{pending && ' · Unread messages'}{more && ' · More to sync'}</p>
    {issue && <p role="alert">{issue}</p>}
  </li>
}

function Subscriptions({ target, archived, close }: { target: MotePreferencesTarget; archived: boolean; close(): void }) {
  const settings = useContext(SettingsNavigation)
  const [after, move] = useState<string | null>(null)
  const { displayPage: page, error, reload, change } = useDeliveryPage(true, 'context.ls', { target, ...(after && { after }) },
    { progress: true })
  const openHooks = settings && ((subscriptionId: string) => {
    close()
    settings.open('automation-hooks', undefined, JSON.stringify({ target, subscriptionId }))
  })
  return <>
    <div className="mote-context__body">
      <ContextSyncStatus />
      {archived && <p role="status">Restore this archived Mote to resume receiving messages.</p>}
      {error && <p role="alert">{page ? 'Showing the last view. Refresh to check subscriptions.' : 'Subscriptions unavailable.'} {error}</p>}
      {!page ? !error && <p role="status">Checking subscriptions…</p> :
        !page.subscriptions.length ? !error && <p role="status">{after ? 'No more conversations.' : 'No conversations shared with this Mote.'}</p> :
        <ul>{page.subscriptions.map(item => <Subscription refresh={reload} key={item.subscriptionId} item={item}
          change={change(item)} archived={archived} openHooks={openHooks} />)}</ul>}
    </div>
    <footer>
      <Button onClick={reload}>Refresh</Button>
      {after && <Button onClick={() => move(null)}>First page</Button>}
      {page?.next && <Button onClick={() => move(page.next)}>Next page</Button>}
      {settings ? <Button variant="primary" onClick={() => {
        close()
        settings.open('context-access',undefined,JSON.stringify({ target }))
      }}>Manage access</Button> : <p>Settings → Human Context → Access &amp; Permissions</p>}
    </footer>
  </>
}

export function MoteCalendarContext({ active, name, target, archived }: {
  active: boolean; name: string; target: MotePreferencesTarget | null; archived: boolean
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <>
    <Button ref={trigger} type="button" className="mote-calendar__context" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <ContextIcon size={14} aria-hidden />Context
    </Button>
    {active && open && <Dialog.Root open onOpenChange={setOpen}>
      <DocumentOverlayPortal component={Dialog.Portal}>
        <Dialog.Overlay className="dialog-scrim" />
        <Dialog.Content className="dialog-surface mote-context"
          onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus({ preventScroll:true }) }}>
          <header>
            <Dialog.Title>Human Context · {name}</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label="Close Human Context"><Close size={17} aria-hidden /></Dialog.Close>
          </header>
          <Dialog.Description>
            Pausing stops this Mote from reading, syncing or triggering rules for a conversation. Access, rules and review progress stay saved.
            Personal collection and messages already delivered are unaffected.
          </Dialog.Description>
          {target?.expectedResource.hostId === 'local'
            ? <Subscriptions target={target} archived={archived} close={() => setOpen(false)} />
            : <p role="alert">Open this Mote from its original local Home to manage subscriptions.</p>}
        </Dialog.Content>
      </DocumentOverlayPortal>
    </Dialog.Root>}
  </>
}
