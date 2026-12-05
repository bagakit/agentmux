import { useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, TextInput } from '@agentmux/client-ui/input'
import type { ContextReadScope, ContextSource, ContextSubscription, UserContextParamsMap } from '@agentmux/core'
import { api } from '../../../lib/api'
import type { SettingsPaneProps } from '../settings-catalog'
import { useSettingsSave } from '../SettingsSaveBar'
import { MessageApproval, ReceiptLookup } from './ContextApproval'
import { ConversationTitle } from './ContextConversation'
import { ContextRange, parseRange, RangeLabel } from './ContextRange'
import { ContextScene } from './ContextScene'
import { AccountPicker, channelHint, ConversationIdHelp, useHumanConnectors, validChannelId } from './HumanConnectors'
import { LocalMotePane, type Home } from './LocalMotePane'
import { useContextRead } from './useContextRead'
import './ContextAccess.css'

type View = 'access' | 'subscriptions'
type ReceiptRef = UserContextParamsMap['context.inspect']
const levels = { metadata: 'Metadata only', summary: 'Text previews', full: 'Full messages' }
const limits = {
  metadata: 'Shares sender, time, message ID and type. No message content.',
  summary: 'Adds a short preview for plain text messages. No originals or attachments.',
  full: 'Includes saved originals, mentions and resource references when available.'
}

function GrantAccess({ home, active, onGranted }: {
  home: Home; active: boolean; onGranted(channel: string): void
}) {
  const [account, setAccount] = useState<Omit<ContextSource, 'channelId'>>()
  const [chat, setChat] = useState('')
  const [read, setRead] = useState<ContextReadScope['read']>('metadata')
  const [history, setHistory] = useState(false)
  const [draft, setDraft] = useState({ from: '', to: '' })
  const [request, setRequest] = useState(() => crypto.randomUUID())
  const action = useSettingsSave()
  const channelId = chat.trim()
  const valid = account && validChannelId(account.adapterId, channelId)
  const range = history ? parseRange(draft) : undefined

  function reset() {
    setChat('')
    setRead('metadata')
    setHistory(false)
    setDraft({ from: '', to: '' })
    setRequest(crypto.randomUUID())
    action.resolve()
  }

  return <section>
    <fieldset disabled={action.saving}>
      <AccountPicker active={active} onReset={() => { setAccount(undefined); reset() }}
        onVerified={(adapterId, accountId) => setAccount({ adapterId, accountId })} />
      {account && <fieldset onChange={() => { setRequest(crypto.randomUUID()); action.resolve() }}>
        <label>Conversation ID
          <TextInput aria-label="Conversation ID" placeholder={channelHint(account.adapterId)} value={chat}
            spellCheck={false} onChange={e => setChat(e.target.value)} />
        </label>
        {channelId && !valid && <p role="alert">Enter a conversation ID like {channelHint(account.adapterId)}.</p>}
        <ConversationIdHelp adapterId={account.adapterId} />
        <div className="context-policy">
          <label>Reading level
            <NativeSelect aria-label="Reading level" value={read} onChange={e => setRead(e.target.value as ContextReadScope['read'])}>
              <option value="metadata">{levels.metadata}</option>
              <option value="summary">{levels.summary}</option>
              <option value="full">{levels.full}</option>
            </NativeSelect>
          </label>
          <label>History access
            <NativeSelect aria-label="History access" value={history ? 'range' : 'live'} onChange={e => setHistory(e.target.value === 'range')}>
              <option value="live">Shared history and new messages</option>
              <option value="range">Specific dates only</option>
            </NativeSelect>
          </label>
        </div>
        {history && <ContextRange value={draft} onChange={setDraft} />}
        <div className="context-line">
          <div>
            <p><strong>{home.name}</strong> · {limits[read]}</p>
            <p>{history ? 'Includes personal archives and shared messages dated within this range. No live sync.'
              : 'Includes shared history. New live collections start with the last 24 hours.'}</p>
          </div>
          <Button variant="primary" disabled={!valid || (history && !range)} onClick={() => void action.run(async () => {
            const item = await api.userContext.call('context.subscribe', {
              subscriptionId: request, target: home.target, userId: 'local', source: { ...account, channelId },
              scope: { read, ...(range && { range }) }
            })
            if (!item.active) throw new Error('This grant was revoked. Check the current access list.')
            reset()
            onGranted(channelId)
          })}>{action.saving ? 'Granting…' : 'Grant read access'}</Button>
        </div>
        {action.error && <p role="alert">{action.error}</p>}
      </fieldset>}
    </fieldset>
  </section>
}

function ReadingScope({ item }: { item: ContextSubscription }) {
  const range = item.scope?.range
  return <p>{levels[item.scope?.read ?? 'full']} · {range
    ? <>History only · <RangeLabel range={range} /></>
    : 'Shared history and new messages'}</p>
}

function SubscriptionPage({ home, view, active, remember }: {
  home: Home; view: View; active: boolean; remember(ref: ReceiptRef): void
}) {
  const access = view === 'access'
  const [after, move] = useState<string | null>(null)
  const { page, error, reload } = useContextRead(active, 'context.ls', { target: home.target, ...(after && { after }) })
  const discovery = useHumanConnectors(active && access && !home.archived)
  const action = useSettingsSave()
  const [selected, setSelected] = useState<{ id: string; tool: 'approve' | 'revoke' }>()
  const [subject, setSubject] = useState<ContextSubscription>()
  const [grant, setGrant] = useState('')

  function go(cursor: string | null) {
    setSelected(undefined)
    action.resolve()
    move(cursor)
    if (cursor === after) reload()
  }

  function update(item: ContextSubscription, method: 'context.sync' | 'context.revoke', restart = false) {
    void action.run(async () => {
      setSubject(item)
      const { subscriptionId } = item
      try {
        if (method === 'context.revoke') {
          await api.userContext.call(method, { subscriptionId })
          setGrant('')
        } else {
          await api.userContext.call(method, { subscriptionId, ...(restart && { restartWindow: true as const }) })
        }
      } finally {
        // A failed collection can leave a resumable window. Only the Host knows its position.
        setSelected(undefined)
        reload()
      }
    })
  }

  return <>
    {access && !home.archived && <GrantAccess home={home} active={active} onGranted={id => { setGrant(id); go(null) }} />}
    <section>
      <div className="context-line">
        <h3>{access ? 'Read access' : 'Subscribed conversations'}</h3>
        <Button disabled={action.saving} onClick={() => go(after)}>Refresh</Button>
      </div>
      {access && <p>To change a reading limit, revoke access and grant it again.</p>}
      {grant && <p role="status">Granted {home.name} read access to <code>{grant}</code>.</p>}
      {action.error && <p role="alert">{subject?.source.channelId} · {action.error}</p>}
      {discovery.error && <p role="alert">{discovery.error} <Button onClick={discovery.reload}>Retry connectors</Button></p>}
      {error ? <p role="alert">{error}</p> : !page ? <p role="status">Loading conversations…</p> :
        !page.subscriptions.length ? <p>{after ? 'No more conversations.' : 'No conversations shared with this Mote yet.'}</p> :
        <ul>{page.subscriptions.map(item => {
          const { subscriptionId: id, source, pending, reviewed, issue, more, collectedAt } = item
          const tool = selected?.id === id ? selected.tool : undefined
          const canSend = !home.archived && discovery.connectors?.find(c => c.adapterId === source.adapterId)?.capabilities.includes('send')
          const syncing = action.saving && subject?.subscriptionId === id
          const live = !item.scope?.range
          return <li key={id} data-subscription={id}>
            <div className="context-line">
              <div>
                <ConversationTitle source={source} />
                <p>Account <code>{source.accountId}</code></p>
                <ReadingScope item={item} />
              </div>
              {access ? <div className="context-actions">
                {canSend && <Button aria-expanded={tool === 'approve'} disabled={action.saving} onClick={() =>
                  setSelected(tool === 'approve' ? undefined : { id, tool: 'approve' })}>Message approval</Button>}
                <Button aria-expanded={tool === 'revoke'} disabled={action.saving} onClick={() => setSelected({ id, tool: 'revoke' })}>Revoke…</Button>
              </div> : <strong className="context-source-state" data-enabled={pending}>{pending ? 'Unread messages' : 'No unread messages'}</strong>}
            </div>
            {!access && <>
              <p>{reviewed ? 'Reviewed through #' + reviewed : 'No messages reviewed yet'}</p>
              {live && <div className="context-line">
                <p>{collectedAt === null ? 'No confirmed sync' : 'Last sync ' + new Date(collectedAt).toLocaleString()}
                  {more && ' · More available'}</p>
                {!home.archived && <div className="context-actions">
                  <Button disabled={action.saving} onClick={() => update(item, 'context.sync')}>
                    {syncing ? 'Syncing…' : more ? 'Sync next page' : 'Sync now'}
                  </Button>
                  {issue && more && <Button disabled={action.saving} onClick={() => update(item, 'context.sync', true)}>Restart this window</Button>}
                </div>}
              </div>}
              {issue && <p role="alert">{issue}</p>}
            </>}
            {tool === 'revoke' && <div className="context-line">
              <p>Remove <strong>{home.name}</strong>’s access to <code>{source.channelId}</code>? This cancels unused disclosures and approvals involving this conversation and disables its event hook.</p>
              <div className="context-actions">
                <Button disabled={action.saving} onClick={() => setSelected(undefined)}>Cancel</Button>
                <Button disabled={action.saving} variant="danger" onClick={() => update(item, 'context.revoke')}>Revoke access</Button>
              </div>
            </div>}
            {tool === 'approve' && canSend && <MessageApproval destination={item} home={home} page={page}
              after={after} remember={remember} />}
          </li>
        })}</ul>}
      <div className="context-actions">
        {after && <Button disabled={action.saving} onClick={() => go(null)}>First page</Button>}
        {page?.next && <Button disabled={action.saving} onClick={() => go(page.next)}>Next page</Button>}
      </div>
    </section>
  </>
}

export function MoteSourcesPane({ active, view, onNavigate }: SettingsPaneProps & { view: View }) {
  // Keep only identifiers for this Settings session, even if the original Home or draft is gone.
  const [receipts, setReceipts] = useState<ReceiptRef[]>([])
  function remember(ref: ReceiptRef) { setReceipts(previous => [ref, ...previous]) }
  return <LocalMotePane active={active} onNavigate={onNavigate} intro={<ContextScene scene={view} />}
    footer={view === 'access' ? <ReceiptLookup key={receipts[0]?.operationId} receipts={receipts} />
      : <div><Button onClick={() => onNavigate('context-access')}>Access &amp; Permissions</Button></div>}>
    {home => <SubscriptionPage key={home.id} home={home} active={active} view={view} remember={remember} />}
  </LocalMotePane>
}
