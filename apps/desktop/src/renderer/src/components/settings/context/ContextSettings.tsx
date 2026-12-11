import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, Switch } from '@agentmux/client-ui/input'
import type { ContextReadScope, ContextSource, ContextSubscription, HumanSource, UserContextParamsMap } from '@agentmux/core'
import { api } from '../../../lib/api'
import type { SettingsPaneProps } from '../settings-catalog'
import { useSettingsSave } from '../SettingsSaveBar'
import { MessageApproval, ReceiptLookup } from './ContextApproval'
import { ConversationTitle } from './ContextConversation'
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
type RetentionCheckState = 'manual' | 'checking' | 'unavailable' | 'confirmed' | 'changed'

function retentionLabel(retention: HumanSource['retention']) {
  return retention === 'metadata' ? 'metadata only' : 'full messages'
}

export function contextRetentionNotice(selected: HumanSource['retention'] | undefined, read: ContextReadScope['read'],
  current: HumanSource['retention'] | undefined = selected,
  state: RetentionCheckState = selected === undefined ? 'manual' : current === undefined ? 'checking' : current === selected ? 'confirmed' : 'changed') {
  if (state === 'checking') return 'Checking the current source retention. Grant access stays unavailable until the Host confirms it.'
  if (state === 'unavailable') return 'Current source retention could not be confirmed. Retry the source check before granting access.'
  if (state === 'changed' && selected && current) {
    return `Current source retention is ${retentionLabel(current)}. The pending grant still uses the previously selected ${retentionLabel(selected)} value. Confirm the current value before granting access.`
  }
  if (state === 'manual' || !current)
    return `Source retention is separate from this grant. The Host may keep full messages locally, while this Mote can read ${levels[read].toLowerCase()} within the grant.`
  return current === 'metadata'
    ? `Source retention is metadata only for new records. This Mote grant is ${levels[read].toLowerCase()}, but full message bodies are unavailable for new records.`
    : `Current source retention allows full messages for new records. This Mote can read ${levels[read].toLowerCase()} within the grant.`
}

// In-memory drafts belong to one Settings session, the exact Home and the selected input method.
function emptyGrant() {
  return { saved: undefined as Pick<HumanSource, 'source' | 'retention'> | undefined, receiving: false,
    account: undefined as Omit<ContextSource, 'channelId'> | undefined, chat: undefined as ConversationChoice,
    read: 'metadata' as ContextReadScope['read'], history: false, draft: { from: '', to: '' }, request: crypto.randomUUID() }
}
type Drafts = Map<string, ReturnType<typeof emptyGrant>>
type SavedSelection = Pick<HumanSource, 'source' | 'retention'>

function savedSourceKey(source: ContextSource) {
  return JSON.stringify([source.adapterId, source.accountId, source.channelId])
}

function sameSavedSource(left: SavedSelection['source'] | undefined, right: SavedSelection['source'] | undefined) {
  return !!left && !!right && left.adapterId === right.adapterId && left.accountId === right.accountId && left.channelId === right.channelId
}

function latestSavedDraft(drafts: Drafts, homeId: string) {
  const prefix = homeId + '/saved:'
  return [...drafts].reverse().find(([key, value]) => key.startsWith(prefix) && !!value.saved)?.[1]
}

function GrantAccess({ home, active, savedMode, toggle, drafts, onGranted, connectors, initialSaved }: {
  connectors: ReturnType<typeof useHumanConnectors>['connectors']
  home: Home & { id: string }; active: boolean; savedMode: boolean; toggle(): void; drafts: Drafts
  onGranted(subscription: ContextSubscription): void
  initialSaved: SavedSelection | undefined
}) {
  const initialKey = home.id + (savedMode ? '/saved:' + (initialSaved ? savedSourceKey(initialSaved.source) : 'empty') : '/manual')
  const [form, setForm] = useState(() => {
    const draft = drafts.get(initialKey)
    if (!initialSaved) return draft ?? emptyGrant()
    if (draft?.saved && sameSavedSource(draft.saved.source, initialSaved.source))
      return { ...draft, saved: initialSaved }
    return { ...emptyGrant(), saved: initialSaved }
  })
  const { saved, receiving, account, chat, read, draft, request } = form
  const key = home.id + (savedMode ? '/saved:' + (saved ? savedSourceKey(saved.source) : 'empty') : '/manual')
  const adapterId = savedMode ? saved?.source.adapterId : account?.adapterId
  const connector = connectors?.find(item => item.adapterId === adapterId)
  const archiveOnly = connector?.capabilities.includes('on-demand')
  const history = archiveOnly || form.history
  const receivingHint = history ? archiveOnly
    ? 'This source is on-demand. Read only saved messages in the selected dates. It does not listen for new messages.'
    : 'This grant is limited to the selected dates. Read archived messages only. It does not listen for new messages.' :
    connector?.capabilities.includes('automation') ? 'Allow reading, subscription sync and enabled hooks.' :
      'Allow reading within this grant.'
  const pausedHint = history ? 'Save this archive grant paused. It remains available for review and does not listen for new messages.' :
    'Save the grant paused. Turn it on later in Subscriptions.'
  useLayoutEffect(() => {
    drafts.delete(key)
    drafts.set(key, form)
  }, [drafts, key, form])
  const action = useSettingsSave()
  const picker = useConversationPicker(active ? account : undefined, connector?.capabilities.includes('search-groups'))
  const checking = active && !!saved
  const check = useContextRead(checking, 'context.sources', saved ? { source: saved.source } : {})
  // A draft survives leaving this Home. An observation must not survive leaving it.
  useLayoutEffect(() => { if (!checking && (check.page || check.error)) check.reload() }, [checking])
  const current = check.page?.sources[0]
  const retentionState: RetentionCheckState = !saved ? 'manual' : check.error || check.page && !current ? 'unavailable'
    : !current ? 'checking' : current.retention === saved.retention ? 'confirmed' : 'changed'
  const confirmed = retentionState === 'manual' || retentionState === 'confirmed'
  const channelId = savedMode ? saved?.source.channelId ?? '' : conversationId(chat)
  const source = savedMode ? saved?.source :
    account && validChannelId(account.adapterId, channelId) ? { ...account, channelId } : undefined
  const range = history ? parseRange(draft) : undefined

  function edit(next: Partial<typeof form>) {
    const request = crypto.randomUUID()
    setForm(current => ({ ...current, ...next, request }))
    action.resolve()
  }

  function confirmSource({ source, retention }: HumanSource) {
    edit({ saved: { source, retention } })
  }

  return <section>
    <fieldset disabled={action.saving}>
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
              {!confirmed && <p role="alert">Retention changed. Review what is saved before granting access.
                <Button onClick={() => confirmSource(current)}>Use current retention</Button>
              </p>}
            </> : check.error || check.page ? <p role="alert">{check.error || 'Saved source unavailable.'}
              <Button onClick={check.reload}>Retry source</Button>
            </p> : <p role="status">Checking saved source…</p>}</div>
          <Button onClick={() => edit(emptyGrant())}>Change source</Button>
        </div> : <SavedSourcePicker active={active} onSelect={confirmSource} />}
      </> : <AccountPicker active={active} initialAdapter={account?.adapterId} initialAccount={account?.accountId} onReset={() => edit(emptyGrant())}
        onVerified={(adapterId, accountId) => edit({ account: { adapterId, accountId } })} />}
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
            <div><h3>Start receiving now</h3>
              <p>{receiving ? receivingHint : pausedHint}</p></div>
            <Switch aria-label="Start receiving now" checked={receiving} onChange={() => edit({ receiving: !receiving })} />
          </div>
          <p className="context-policy-note" data-context-boundary="retention">
            {contextRetentionNotice(saved?.retention, read, current?.retention, retentionState)}
          </p>
          <div className="context-line">
            <div>
              <p><strong>{home.name}</strong> · {limits[read]}</p>
              {connector && <p>{history ? 'Includes personal archives and shared messages dated within this range. No live sync or Hook runs.'
                : 'Includes shared history. New live collections start with the last 24 hours.'}</p>}
            </div>
            <Button variant="primary" disabled={!confirmed || !connector || !source || (history && !range)} onClick={() => void action.run(async () => {
              const item = await api.userContext.call('context.subscribe', {
                subscriptionId: request, target: home.target, userId: 'local', source: source!, receiving,
                ...(saved && { expectedRetention: saved.retention }),
                scope: { read, ...(range && { range }) }
              })
              if (!item.active) throw new Error('This grant was revoked. Check the current access list.')
              if (drafts.get(key)?.request === request) drafts.delete(key)
              setForm({ ...emptyGrant(), account })
              onGranted(item)
            }).then(ok => { if (!ok && saved) check.reload() })}>{action.saving ? 'Granting…' : 'Grant read access'}</Button>
          </div>
          {action.error && <p role="alert">{action.error}</p>}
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

function SubscriptionPage({ home, view, active, remember, navigationRequest, drafts }: Pick<SettingsPaneProps, 'navigationRequest'> & {
  home: Home & { id: string }; drafts: Drafts; view: View; active: boolean; remember(ref: ReceiptRef): void
}) {
  const access = view === 'access'
  const requestedSaved = navigationRequest?.humanSource
  const savedDraft = latestSavedDraft(drafts, home.id)
  const sourceRequest = useRef(requestedSaved)
  const sourceRequestToken = useRef(0)
  if (sourceRequest.current !== requestedSaved) {
    sourceRequest.current = requestedSaved
    sourceRequestToken.current++
  }
  const [grantMode, setGrantMode] = useState(() => ({
    saved: !!requestedSaved || !!savedDraft?.saved && !drafts.get(home.id + '/manual')?.chat,
    sourceRequestToken: sourceRequestToken.current
  }))
  const explicitSavedRequest = !!requestedSaved && grantMode.sourceRequestToken !== sourceRequestToken.current
  const savedMode = explicitSavedRequest || grantMode.saved
  const initialSaved = savedMode ? requestedSaved ?? savedDraft?.saved : undefined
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
  useLayoutEffect(() => {
    if (explicitSavedRequest) setGrantMode({ saved: true, sourceRequestToken: sourceRequestToken.current })
  }, [explicitSavedRequest])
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
      key={String(savedMode) + ':' + sourceRequestToken.current + ':' + JSON.stringify(initialSaved?.source ?? null)} home={home} active={active}
      savedMode={savedMode} toggle={() => setGrantMode({ saved: !savedMode, sourceRequestToken: sourceRequestToken.current })}
      drafts={drafts} initialSaved={initialSaved}
      onGranted={item => { clear(navigationRequest); go(null); setGrant(item) }} />}
    <section>
      <div className="context-line">
        <h3>{access ? 'Read access' : 'Subscribed conversations'}</h3>
        <Button disabled={action.saving} onClick={() => go(after)}>Refresh</Button>
      </div>
      {focus && <div className="context-line"><p>Showing the selected grant.</p>
        <Button onClick={() => { clear(navigationRequest); go(null) }}>Show all</Button></div>}
      {access && <p>To change a reading limit, revoke access and grant it again.</p>}
      {grant && <p role="status">Grant saved for {home.name} · <code>{grant.source.channelId}</code></p>}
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
                {access && <p>{item.receiving === false ? 'Paused' : 'Receiving'}</p>}
              </div>
              {access ? <div className="context-actions">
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
            </>}
            {tool === 'revoke' && <div className="context-line">
              <p>Remove <strong>{home.name}</strong>’s access to <code>{source.channelId}</code>? This cancels unused disclosures and approvals involving this conversation and disables its event hook.</p>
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
    {home => <SubscriptionPage drafts={drafts} navigationRequest={navigationRequest} key={home.id} home={home} active={active} view={view} remember={remember} />}
  </LocalMotePane>
}
