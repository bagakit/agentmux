import { useContext, useEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, TextInput } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextSubscription, UserContextResultMap } from '@agentmux/core'
import { isMoteNewTarget, moteArchiveIssue } from '@agentmux/host/mote-model'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { api } from '../../../lib/api'
import { moteConnectionTarget } from '../../../lib/mote-connection-default'
import { useMoteHomes } from '../useMoteHomes'
import type { SettingsPaneProps } from '../settings-catalog'
import { useSettingsSave } from '../SettingsSaveBar'
import { ContextHome } from './ContextHome'
import './context-settings.css'

type View = 'access' | 'sources' | 'subscriptions'
type Home = { target: MotePreferencesTarget; name: string; archived: boolean }

function usePersonalAccount(onVerify?: () => void) {
  const check = useSettingsSave()
  const [account, setAccount] = useState('')
  function verify() {
    onVerify?.()
    void check.run(async () => {
      const { accountId } = await api.userContext.call('context.account', { adapterId: 'feishu' })
      setAccount(accountId)
    })
  }
  return { ...check, account, verify, verified: check.state === 'saved' }
}

function AccountCheck({ check }: { check: ReturnType<typeof usePersonalAccount> }) {
  return <>
    <div className="context-line">
      <div>
        <h3>Personal Feishu account</h3>
        <div role="status">{check.verified
          ? <>Verified user <code>{check.account}</code></>
          : 'Check the user token on this Host. This does not read any chats.'}</div>
      </div>
      <Button variant={check.verified ? 'secondary' : 'primary'} onClick={check.verify} disabled={check.saving}>
        {check.saving ? 'Checking…' : check.verified ? 'Check again' : 'Check account'}
      </Button>
    </div>
    {check.error && <p role="alert">{check.error}</p>}
  </>
}

export function HumanLarkPane({ onNavigate }: SettingsPaneProps) {
  const check = usePersonalAccount()
  return <div className="settings-pane-stack context-settings">
    <section><AccountCheck check={check} /></section>
    <section>
      <h3>Set up the user token</h3>
      <p>Save a Feishu user access token in <code>feishu-user-token</code> beside the local Host’s <code>user-context.sqlite</code>. Only the Host user should have access to the file (mode 600).</p>
      <p>For a different location, start the Host with <code>AGENTMUX_FEISHU_USER_TOKEN_FILE</code> set to the absolute file path.</p>
    </section>
    <section className="context-line">
      <div><h3>Chat access</h3><p>Choose which chats to share with a Mote. Sending as you requires separate approval for each message.</p></div>
      <Button onClick={() => onNavigate('context-access')}>Access &amp; Permissions</Button>
    </section>
  </div>
}

type GrantProps = { home: Home; onGranted(channel: string): void }

function GrantAccess({ home, onGranted }: GrantProps) {
  const action = useSettingsSave()
  const check = usePersonalAccount(action.resolve)
  return <section>
    <fieldset disabled={action.saving}>
      <AccountCheck check={check} />
      {check.account && <GrantForm key={check.account} account={check.account} verified={check.verified}
        action={action} home={home} onGranted={onGranted} />}
    </fieldset>
  </section>
}

function GrantForm({ home, onGranted, account, verified, action }: GrantProps & {
  account: string; verified: boolean; action: ReturnType<typeof useSettingsSave>
}) {
  const [chat, setChat] = useState('')
  const [request, setRequest] = useState(() => crypto.randomUUID())
  const channelId = chat.trim()
  const valid = /^oc_[\w-]+$/u.test(channelId)
  function grant() {
    void action.run(async () => {
      const subscription = await api.userContext.call('context.subscribe', {
        subscriptionId: request, userId: 'local', target: home.target,
        source: { adapterId: 'feishu', accountId: account, channelId }
      })
      if (!subscription.active) throw new Error('This grant was revoked. Check the current access list.')
      setChat('')
      setRequest(crypto.randomUUID())
      onGranted(channelId)
    })
  }
  return <fieldset hidden={!verified} disabled={!verified} onChange={action.resolve}>
    <label>Feishu chat ID
      <TextInput placeholder="oc_…" value={chat} spellCheck={false} onChange={event => {
        setChat(event.target.value)
        setRequest(crypto.randomUUID())
      }} />
    </label>
    <div className="context-line">
      <p>{channelId && !valid ? 'Enter the chat ID starting with oc_.' :
        <>Allow <strong>{home.name}</strong> to read this chat, including collected history. New sources start with the last 24 hours. Sending needs separate approval.</>}</p>
      <Button variant="primary" disabled={!valid} onClick={grant}>{action.saving ? 'Granting…' : 'Grant read access'}</Button>
    </div>
    {action.error && <p role="alert">{action.error}</p>}
  </fieldset>
}

function SourceRow({ item, view, name, run, busy }: {
  item: ContextSubscription; view: View; name: string; busy: boolean
  run(item: ContextSubscription, operation: () => Promise<unknown>): void
}) {
  const { subscriptionId, source } = item
  const [confirm, setConfirm] = useState(false)
  function sync(restartWindow = false) {
    run(item, () => api.userContext.call('context.sync', { subscriptionId, ...(restartWindow && { restartWindow: true as const }) }))
  }
  function revoke() {
    run(item, () => api.userContext.call('context.revoke', { subscriptionId }))
  }
  return <li>
    <div className="context-line">
      <div>
        <strong>{source.adapterId === 'feishu' ? 'Feishu' : source.adapterId}</strong> · <code>{source.channelId}</code>
        <p>Account <code>{source.accountId}</code></p>
        {view === 'sources' && <>
          <p>{item.collectedAt === null ? 'No messages collected yet' : 'Last sync ' + new Date(item.collectedAt).toLocaleString()}
            {item.more && ' · More available'}</p>
          {item.issue && <p role="alert">{item.issue}</p>}
        </>}
        {view === 'subscriptions' && <p>{item.pending ? 'Unread messages' : 'No unread messages'} · {item.reviewed ? 'Reviewed through #' + item.reviewed : 'No messages reviewed yet'}</p>}
      </div>
      {view === 'sources' && <div className="context-actions">
        <Button disabled={busy} onClick={() => sync()}>{busy ? 'Syncing…' : item.more ? 'Sync next page' : 'Sync now'}</Button>
        {item.issue && item.more && <Button disabled={busy} onClick={() => sync(true)}>Restart this window</Button>}
      </div>}
      {view === 'access' && !confirm && <Button onClick={() => setConfirm(true)}>Revoke…</Button>}
    </div>
    {confirm && <div className="context-line">
      <p>Remove access for {name} and cancel unused sending approvals for this chat?</p>
      <div className="context-actions">
        <Button disabled={busy} onClick={() => setConfirm(false)}>Cancel</Button>
        <Button disabled={busy} variant="danger" onClick={revoke}>Revoke access</Button>
      </div>
    </div>}
  </li>
}

function SubscriptionPage({ home, view, active }: { home: Home; view: View; active: boolean }) {
  const [after, move] = useState<string | null>(null)
  const [revision, reload] = useState(0)
  const [page, setPage] = useState<UserContextResultMap['context.ls']>()
  const [issue, setIssue] = useState('')
  const action = useSettingsSave()
  const [subject, setSubject] = useState<ContextSubscription>()
  const [grant, setGrant] = useState('')
  function refresh() { reload(n => n + 1) }
  function run(item: ContextSubscription, operation: () => Promise<unknown>) {
    void action.run(async () => {
      setSubject(item)
      await operation()
      if (item.source.channelId === grant) setGrant('')
      refresh()
    })
  }
  const key = JSON.stringify(home.target)
  useEffect(() => {
    if (!active) return
    let current = true
    setIssue('')
    setPage(undefined)
    void api.userContext.call('context.ls', { target: home.target, ...(after && { after }) }).then(
      result => { if (current) setPage(result) },
      error => { if (current) setIssue(presentError(error)) }
    )
    return () => { current = false }
  }, [active, key, after, revision])
  return <>
    {view === 'access' && !home.archived && <GrantAccess home={home} onGranted={channel => { setGrant(channel); move(null); refresh() }} />}
    <section>
      <div className="context-line">
        <h3>{view === 'access' ? 'Read access' : view === 'sources' ? 'Shared sources' : 'Subscribed chats'}</h3>
        <Button disabled={action.saving} onClick={refresh}>Refresh</Button>
      </div>
      {grant && <p role="status">Granted {home.name} read access to <code>{grant}</code>.</p>}
      {action.error && <p role="alert">{subject?.source.channelId} · {action.error}</p>}
      {issue ? <p role="alert">{issue}</p> : !page ? <p role="status">Loading chats…</p> :
        page.subscriptions.length ? <fieldset disabled={action.saving}><ul>{page.subscriptions.map(item =>
          <SourceRow key={item.subscriptionId} item={item} name={home.name} view={view} run={run}
            busy={action.saving && subject?.subscriptionId === item.subscriptionId} />)}</ul></fieldset>
          : <p>{after ? 'No more chats.' : 'No chats shared with this Mote yet.'}</p>}
      <div className="context-actions">
        {after && <Button disabled={action.saving} onClick={() => move(null)}>First page</Button>}
        {page?.next && <Button disabled={action.saving} onClick={() => move(page.next)}>Next page</Button>}
      </div>
    </section>
  </>
}

export function MoteSourcesPane({ active, view, onNavigate }: SettingsPaneProps & { view: View }) {
  const { scopes, directory, bindings } = useMoteHomes(active)
  const [selection, select] = useContext(ContextHome)!
  const homes = scopes.flatMap(scope => {
    const target = moteConnectionTarget(scope, bindings)
    return target?.expectedResource.hostId === 'local' ? [{ target, name: scope.topic.title, path: scope.rootPath, id: JSON.stringify(target),
      archived: !isMoteNewTarget(scope.topic, true), issue: moteArchiveIssue(scope.topic) }] : []
  })
  const home = selection ? homes.find(item => item.id === selection) : homes.length === 1 ? homes[0] : undefined
  return <div className="settings-pane-stack context-settings">
    <section>
      {homes.length ? <label>Mote
        <NativeSelect value={home?.id ?? ''} onChange={event => select(event.target.value)}>
          <option value="" disabled>Choose a Mote</option>
          {homes.map(item => <option key={item.id} value={item.id}>{item.name}{item.archived ? ' (archived)' : ''} · {item.path}</option>)}
        </NativeSelect>
      </label> : <p role="status">{directory.reading ? 'Loading Motes…' : 'No local Mote home is available.'}</p>}
      {home && <p className="context-home">Local home <code>{home.path}</code></p>}
      {home?.archived && <p role="status">Archived Mote. Restore it in Motes to grant new access. Existing access can still be revoked.</p>}
      {home?.issue && <p role="alert">{home.issue}</p>}
      {selection && !home && homes.length > 0 && <p role="alert">The selected home is unavailable. Choose a Mote to continue.</p>}
      {directory.error && <p role="alert">{directory.error}</p>}
      {!homes.length && !directory.reading && <Button onClick={() => onNavigate('mote')}>Open Motes</Button>}
    </section>
    {home && <SubscriptionPage key={home.id} home={home} active={active} view={view} />}
    {view !== 'access' && <div><Button onClick={() => onNavigate('context-access')}>Access &amp; Permissions</Button></div>}
  </div>
}
