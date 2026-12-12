import { useLayoutEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, Switch } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextReadScope, ContextSource, ContextSubscription, HumanSource, UserContextParamsMap } from '@agentmux/core'
import { api } from '../../../lib/api'
import type { SettingsPaneProps } from '../settings-catalog'
import { useSettingsSave } from '../SettingsSaveBar'
import { MessageApproval, ReceiptLookup } from './ContextApproval'
import { ConversationTitle, GrantTarget } from './ContextConversation'
import { ContextRange, parseRange, RangeLabel } from './ContextRange'
import { selectedSubscription } from './ContextHome'
import { ContextDeliverySwitch } from './ContextDeliverySwitch'
import { conversationId, ConversationPicker, SavedSourcePicker, useConversationPicker, type ConversationChoice } from './ConversationPicker'
import { ContextScene } from './ContextScene'
import { AccountPicker, useHumanConnectors } from './HumanConnectors'
import { validChannelId } from './HumanConnectorCatalog'
import { LocalMotePane, type Home } from './LocalMotePane'
import { useContextRead } from './useContextRead'
import './ContextAccess.css'

type View = 'access' | 'subscriptions'
type ReceiptRef = UserContextParamsMap['context.inspect']
export const levels = { metadata: 'Metadata only', summary: 'Text previews', full: 'Full messages' }
const limits = {
  metadata: 'Shares sender, time, message ID and type. No message content.',
  summary: 'Adds a short preview for plain text messages. No originals or attachments.',
  full: 'Includes saved originals, mentions and resource references when available.'
}
export function contextRetentionNotice(current: HumanSource['retention'] | undefined, read: ContextReadScope['read']) {
  if (!current)
    return `Source retention is separate from this grant. The Host may keep full messages locally, while this Mote can read ${levels[read].toLowerCase()} within the grant.`
  return current === 'metadata'
    ? `Source retention is metadata only for new records. This Mote grant is ${levels[read].toLowerCase()}, but full message bodies are unavailable for new records.`
    : `Current source retention allows full messages for new records. This Mote can read ${levels[read].toLowerCase()} within the grant.`
}

// In-memory drafts belong to one Settings session, the exact Home and the selected input method.
function emptyGrant() {
  return { saved: undefined as Pick<HumanSource, 'source' | 'retention'> | undefined, receiving: false,
    account: undefined as Omit<ContextSource, 'channelId'> | undefined, fromFile: false, rechecking: false, chat: undefined as ConversationChoice,
    read: 'metadata' as ContextReadScope['read'], history: false, draft: { from: '', to: '' }, request: crypto.randomUUID() }
}
type Submission = Promise<{ item: ContextSubscription } | { error: string }>
type GrantDraft = ReturnType<typeof emptyGrant> & { pending?: Submission | undefined; error?: string | undefined }
type Drafts = Map<string, GrantDraft>
type SavedSelection = Pick<HumanSource, 'source' | 'retention'>

function draftKey(home: string, savedMode: boolean, source?: ContextSource) {
  if (!savedMode) return home + '/manual'
  return home + '/saved:' + (source ? JSON.stringify([source.adapterId, source.accountId, source.channelId]) : 'empty')
}

function restoreGrant(drafts: Drafts, home: string, savedMode: boolean, saved?: SavedSelection): GrantDraft {
  const prior = drafts.get(draftKey(home, savedMode, saved?.source))
  if (!prior) return { ...emptyGrant(), saved }
  if (prior.pending || prior.saved?.retention === saved?.retention) return prior
  return { ...prior, saved, request: crypto.randomUUID(), error: undefined }
}

function latestSavedSource(drafts: Drafts, homeId: string) {
  const prefix = homeId + '/saved:'
  // The empty picker is itself the last selection after Change source.
  return [...drafts].reverse().find(([key]) => key.startsWith(prefix))?.[1].saved
}

function GrantAccess({ home, active, savedMode, toggle, drafts, onGranted, connectors, initialSaved }: {
  connectors: ReturnType<typeof useHumanConnectors>['connectors']
  home: Home & { id: string }; active: boolean; savedMode: boolean; toggle(): void; drafts: Drafts
  onGranted(subscription: ContextSubscription): void
  initialSaved: SavedSelection | undefined
}) {
  const [form, setForm] = useState(() => restoreGrant(drafts, home.id, savedMode, initialSaved))
  const { saved, receiving, chat, read, draft, request } = form
  // Keep the original request across visits, but don't expose it until its identity is verified again.
  const account = form.rechecking ? undefined : form.account
  const key = draftKey(home.id, savedMode, saved?.source)
  const adapterId = savedMode ? saved?.source.adapterId : account?.adapterId
  const connector = connectors?.find(item => item.adapterId === adapterId)
  const archiveOnly = connector?.capabilities.includes('on-demand')
  const history = archiveOnly || form.history
  const receivingLabel = history ? 'Allow archive reading now' : 'Start receiving now'
  const receivingHint = history
    ? receiving ? 'Read saved messages in the selected dates only.' : 'Save with archive reading paused. Enable it later in Subscriptions.'
    : !receiving ? 'Save the grant paused. Turn it on later in Subscriptions.'
    : connector?.capabilities.includes('automation') ? 'Allow reading, subscription sync and enabled hooks.' : 'Allow reading within this grant.'
  useLayoutEffect(() => {
    // submit owns the entry until settlement, including when this editor remounts.
    if (form.pending) return
    drafts.delete(key)
    drafts.set(key, form)
  }, [drafts, key, form])
  const picker = useConversationPicker(active ? account : undefined, connector?.capabilities)
  const checking = active && !!saved
  const check = useContextRead(checking, 'context.sources', saved ? { source: saved.source } : {})
  // A draft survives leaving this Home. An observation must not survive leaving it.
  useLayoutEffect(() => { if (!checking && (check.page || check.error)) check.reload() }, [checking])
  const current = checking ? check.page?.sources[0] : undefined
  const confirmed = !saved || current?.retention === saved.retention
  const channelId = savedMode ? saved?.source.channelId ?? '' : conversationId(chat)
  const source = savedMode ? saved?.source :
    account && validChannelId(account.adapterId, channelId) ? { ...account, channelId } : undefined
  const range = history ? parseRange(draft) : undefined

  function edit(next: Partial<typeof form>) {
    const request = crypto.randomUUID()
    setForm(current => ({ ...current, ...next, request, error: undefined }))
  }

  function submit() {
    if (!source || drafts.get(key)?.pending) return
    const pending: Submission = api.userContext.call('context.subscribe', {
      subscriptionId: request, target: home.target, userId: 'local', source, receiving,
      ...(saved && { expectedRetention: saved.retention }),
      scope: { read, ...(range && { range }) }
    }).then(item => item.active ? { item } : { error: 'This grant was revoked. Check the current access list.' },
      cause => ({ error: presentError(cause) }))
    const submitting = { ...form, pending, error: undefined }
    drafts.set(key, submitting)
    // Settle the original draft even if its editor has gone away. A later visit reads current grants.
    void pending.then(result => {
      if (drafts.get(key) !== submitting) return
      if ('error' in result) drafts.set(key, { ...form, error: result.error })
      else drafts.delete(key)
    })
    setForm(submitting)
  }

  useLayoutEffect(() => {
    if (!form.pending) return
    let mounted = true
    void form.pending.then(result => {
      if (!mounted) return
      if ('error' in result) {
        setForm({ ...form, pending: undefined, error: result.error })
        if (saved) check.reload()
      } else {
        setForm({ ...emptyGrant(), account, fromFile: form.fromFile })
        if (active) onGranted(result.item)
      }
    })
    return () => { mounted = false }
  }, [form.pending, active])

  return <section>
    <fieldset disabled={!!form.pending}>
      <div className="context-line">
        <h3>Grant access</h3>
        <Button onClick={toggle}>
          {savedMode ? 'Check a new account' : 'Use a saved source'}
        </Button>
      </div>
      {savedMode ? <>
        {saved ? <div className="context-line">
          <div><ConversationTitle source={saved.source} /><p>Account <code>{saved.source.accountId}</code></p>
            {current ? <>
              <p>{current.retention === 'metadata' ? 'Only metadata is kept for new messages. Saved history may include text.' :
                'New records may include full messages.'}</p>
              {!confirmed && <p role="alert">Retention changed from {levels[saved.retention].toLowerCase()} to {levels[current.retention].toLowerCase()}.
                <Button onClick={() => edit({ saved: { source: current.source, retention: current.retention } })}>Use current retention</Button>
              </p>}
            </> : check.error || check.page ? <p role="alert">{check.error || 'Saved source unavailable.'}
              <Button onClick={check.reload}>Retry source</Button>
            </p> : <p role="status">Checking saved source…</p>}</div>
          <Button onClick={() => edit(emptyGrant())}>Change source</Button>
        </div> : <SavedSourcePicker active={active} onSelect={({ source, retention }) =>
          setForm(restoreGrant(drafts, home.id, true, { source, retention }))} />}
      </> : <AccountPicker active={active} initialAdapter={form.account?.adapterId} initialAccount={account?.accountId}
        initialAccountId={form.rechecking ? form.account?.accountId : undefined} initialFile={form.fromFile || undefined}
        onReset={reason => setForm(reason === 'check' && form.account ? { ...form, rechecking: true } : emptyGrant())}
        onVerified={(adapterId, accountId, fromFile) => {
          const same = form.account?.adapterId === adapterId && form.account.accountId === accountId && form.fromFile === fromFile
          setForm(same ? { ...form, rechecking: false } : { ...emptyGrant(), account: { adapterId, accountId }, fromFile })
        }} />}
      {(saved || account) && <fieldset>
        <ConversationPicker picker={picker} choice={chat} onSelect={chat => edit({ chat })}>
          <div className="context-policy">
            <label>Reading level
              <NativeSelect aria-label="Reading level" value={read} onChange={e => edit({ read: e.target.value as ContextReadScope['read'] })}>
                <option value="metadata">{levels.metadata}</option>
                <option value="summary">{levels.summary}</option>
                <option value="full">{levels.full}</option>
              </NativeSelect>
            </label>
            {!connector ? <p role="status">Confirm connector capabilities to grant access.</p> : archiveOnly ? <p>Share only messages you’ve collected locally, within the dates you choose.</p> : <label>History access
              <NativeSelect aria-label="History access" value={history ? 'range' : 'live'} onChange={e => edit({ history: e.target.value === 'range' })}>
                <option value="live">Shared history and new messages</option>
                <option value="range">Specific dates only</option>
              </NativeSelect>
            </label>}
          </div>
          {history && <ContextRange value={draft} onChange={draft => edit({ draft })} />}
          <div className="context-line">
            <div><h3>{receivingLabel}</h3><p>{receivingHint}</p></div>
            <Switch aria-label={receivingLabel} checked={receiving} onChange={() => edit({ receiving: !receiving })} />
          </div>
          <p className="context-policy-note" data-context-boundary="retention">
            {saved && !current ? check.error || check.page ? 'Current source retention could not be confirmed.' : 'Checking the current source retention…'
              : contextRetentionNotice(current?.retention, read)}
          </p>
          <div className="context-line context-grant-review">
            <div>
              {source && <GrantTarget name={home.name} source={source} />}
              <p>{limits[read]}</p>
              {connector && <p>{history ? 'Includes personal archives and shared messages dated within this range. No live sync or Hook runs.'
                : 'Includes shared history. New live collections start with the last 24 hours.'}</p>}
            </div>
            <Button variant="primary" disabled={!confirmed || !connector || !source || (history && !range)} onClick={submit}>
              {form.pending ? 'Granting…' : 'Grant read access'}
            </Button>
          </div>
          {form.error && <p role="alert">{form.error}</p>}
        </ConversationPicker>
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

function SubscriptionPage({ home, view, active, remember, navigationRequest, drafts, onNavigate }: Pick<SettingsPaneProps, 'navigationRequest' | 'onNavigate'> & {
  home: Home & { id: string }; drafts: Drafts; view: View; active: boolean; remember(ref: ReceiptRef): void
}) {
  const access = view === 'access'
  const requestedSaved = navigationRequest?.humanSource
  const [mode, setMode] = useState(() => ({
    request: requestedSaved, visit: 0,
    saved: !!requestedSaved || (!drafts.get(draftKey(home.id, false))?.chat && !!latestSavedSource(drafts, home.id)),
    initial: requestedSaved
  }))
  if (mode.request !== requestedSaved) {
    setMode({ request: requestedSaved, initial: requestedSaved, saved: !!requestedSaved || mode.saved,
      visit: requestedSaved ? mode.visit + 1 : mode.visit })
  }
  const [after, move] = useState<string | null>(null)
  const [cleared, clear] = useState<SettingsPaneProps['navigationRequest']>()
  const focus = cleared === navigationRequest ? undefined : selectedSubscription(navigationRequest?.field, home.target)
  const { page, error, reload, update: patch } = useContextRead(active, 'context.ls', {
    target: home.target, ...(focus ? { subscriptionId: focus } : after && { after })
  })
  const discovery = useHumanConnectors(active && access && !home.archived)
  const action = useSettingsSave()
  const [selected, setSelected] = useState<{ id: string; tool: 'approve' | 'revoke' }>()
  const [subject, setSubject] = useState<ContextSubscription>()
  const [grant, setGrant] = useState<ContextSubscription>()

  const [changing, setChanging] = useState<Set<ContextSubscription>>(new Set())
  useLayoutEffect(() => { if (!active) setGrant(undefined) }, [active])
  function open(item: ContextSubscription, section: 'context-access' | 'context-subscriptions' | 'automation-hooks') {
    const { target, subscriptionId } = item
    onNavigate(section, JSON.stringify({ target, subscriptionId }))
  }
  function go(cursor: string | null) {
    setGrant(undefined)
    setChanging(new Set())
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
          setGrant(undefined)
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
    {access && !home.archived && !focus && <GrantAccess connectors={discovery.connectors}
      key={mode.visit} home={home} active={active}
      savedMode={mode.saved} toggle={() => setMode({ ...mode, initial: undefined, saved: !mode.saved, visit: mode.visit + 1 })}
      drafts={drafts} initialSaved={mode.saved ? mode.initial ?? latestSavedSource(drafts, home.id) : undefined}
      onGranted={item => { clear(navigationRequest); go(null); setGrant(item) }} />}
    <section>
      <div className="context-line">
        <h3>{access ? 'Read access' : 'Subscribed conversations'}</h3>
        <Button disabled={action.saving} onClick={() => go(after)}>Refresh</Button>
      </div>
      {focus && <div className="context-line"><p>Showing the selected grant.</p>
        <Button onClick={() => { clear(navigationRequest); go(null) }}>Show all</Button></div>}
      {access && <p>To change a reading limit, revoke access and grant it again.</p>}
      {grant && <div className="context-detail">
        <p role="status">Grant saved for <strong>{home.name}</strong> · <code>{grant.source.channelId}</code> · <code>{grant.source.accountId}</code></p>
        <div className="context-actions">
          <Button onClick={() => open(grant, 'context-subscriptions')}>{grant.scope?.range ? 'Review archive access' : 'Manage receiving'}</Button>
          {!grant.scope?.range && grant.receiving && discovery.connectors?.some(connector =>
            connector.adapterId === grant.source.adapterId && connector.capabilities.includes('automation')) &&
            <Button onClick={() => open(grant, 'automation-hooks')}>Set up hooks</Button>}
        </div>
      </div>}
      {action.error && <p role="alert">{subject?.source.channelId} · {action.error}</p>}
      {discovery.error && <p role="alert">{discovery.error} <Button onClick={discovery.reload}>Retry connectors</Button></p>}
      {error ? <p role="alert">{error}</p> : !page ? <p role="status">Loading conversations…</p> :
        !page.subscriptions.length ? <p>{focus ? 'This grant is no longer available.' : after ? 'No more conversations.' : 'No conversations shared with this Mote yet.'}</p> :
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
                {access && <p>{item.receiving === false ? 'Paused' : live ? 'Receiving' : 'Archive reading on'}</p>}
              </div>
              {access ? <div className="context-actions">
                <Button onClick={() => open(item, 'context-subscriptions')}>Subscriptions</Button>
                {canSend && <Button aria-expanded={tool === 'approve'} disabled={action.saving} onClick={() =>
                  setSelected(tool === 'approve' ? undefined : { id, tool: 'approve' })}>Message approval</Button>}
                <Button aria-expanded={tool === 'revoke'} disabled={action.saving} onClick={() => setSelected({ id, tool: 'revoke' })}>Revoke…</Button>
              </div> : <ContextDeliverySwitch subscription={item} onPending={() => setChanging(current => new Set(current).add(item))} disabled={action.saving || home.archived && item.receiving === false}
                onChange={value => {
                  setChanging(current => { const next = new Set(current); next.delete(item); return next })
                  patch(current => ({ ...current, subscriptions: current.subscriptions.map(row => row.subscriptionId === value.subscriptionId ? value : row) }))
                }} />}
            </div>
            {!access && <>
              <p><strong className="context-source-state" data-enabled={pending}>{pending ? 'Unread messages' : 'No unread messages'}</strong> · {reviewed ? 'Reviewed through #' + reviewed : 'No messages reviewed yet'}</p>
              {live && <div className="context-line">
                <p>{collectedAt === null ? 'No confirmed shared sync' : 'Shared source last synced ' + new Date(collectedAt).toLocaleString()}
                  {more && ' · More available'}</p>
                {!home.archived && !changing.has(item) && item.receiving !== false && <div className="context-actions">
                  <Button disabled={action.saving} onClick={() => update(item, 'context.sync')}>
                    {syncing ? 'Syncing…' : more ? 'Sync next page' : 'Sync now'}
                  </Button>
                  {issue && more && <Button disabled={action.saving} onClick={() => update(item, 'context.sync', true)}>Restart this window</Button>}
                </div>}
              </div>}
              {issue && <p role="alert">{issue}</p>}
              <div className="context-actions">
                {live && <Button onClick={() => open(item, 'automation-hooks')}>Hooks &amp; activity</Button>}
                <Button onClick={() => open(item, 'context-access')}>Permissions</Button>
              </div>
            </>}
            {tool === 'revoke' && <div className="context-line">
              <p>Remove <strong>{home.name}</strong>’s access to <code>{source.channelId}</code> on <code>{source.accountId}</code>? This cancels unused disclosures and approvals involving this conversation and disables its event hook.</p>
              <div className="context-actions">
                <Button disabled={action.saving} onClick={() => setSelected(undefined)}>Cancel</Button>
                <Button disabled={action.saving} variant="danger" onClick={() => update(item, 'context.revoke')}>Revoke access</Button>
              </div>
            </div>}
            {tool === 'approve' && canSend && <MessageApproval destination={item} home={home} page={page}
              after={after} focused={!!focus} remember={remember} />}
          </li>
        })}</ul>}
      <div className="context-actions">
        {!focus && after && <Button disabled={action.saving} onClick={() => go(null)}>First page</Button>}
        {page?.next && <Button disabled={action.saving} onClick={() => go(page.next)}>Next page</Button>}
      </div>
    </section>
  </>
}

export function MoteSourcesPane({ active, view, onNavigate, navigationRequest }: SettingsPaneProps & { view: View }) {
  const [drafts] = useState<Drafts>(() => new Map())
  // Keep only receipt identifiers, even if the original Home or draft is gone.
  const [receipts, setReceipts] = useState<ReceiptRef[]>([])
  function remember(ref: ReceiptRef) { setReceipts(previous => [ref, ...previous]) }
  return <LocalMotePane active={active} onNavigate={onNavigate} navigationRequest={navigationRequest} intro={<ContextScene scene={view} />}
    footer={view === 'access' ? <ReceiptLookup key={receipts[0]?.operationId} receipts={receipts} />
      : <section className="context-line" aria-label="Reading permissions">
        <div><h3>Reading permissions</h3><p>Grant access to a conversation or change how much a Mote can read.</p></div>
        <Button onClick={() => onNavigate('context-access')}>Access &amp; Permissions</Button>
      </section>}>
    {home => <SubscriptionPage drafts={drafts} navigationRequest={navigationRequest} key={home.id} home={home} active={active} view={view} remember={remember} onNavigate={onNavigate} />}
  </LocalMotePane>
}
