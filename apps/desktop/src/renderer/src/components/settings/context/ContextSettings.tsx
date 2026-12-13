import { useLayoutEffect, useMemo, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { ContextSource, ContextSubscription, UserContextParamsMap } from '@agentmux/core'
import { sourceSetupDraftSession } from '../../../lib/source-setup-draft'
import { api } from '../../../lib/api'
import type { SettingsPaneProps } from '../settings-catalog'
import { useSettingsSave } from '../SettingsSaveBar'
import { MessageApproval, ReceiptLookup } from './ContextApproval'
import { ConversationTitle, GrantTarget, repeatedNames } from './ContextConversation'
import { sourceKey } from '../../../lib/context-source'
import { parseRange } from './ContextRange'
import { BatchGrant } from './BatchGrant'
import { acceptRetention, grantSelection, GrantWrites, useGrantWaiters } from './grantReview'
import { clearUnsubmittedDrafts, useExistingGrants, type BatchDrafts, type SavedSelection } from './batchGrantState'
import { GrantEffect, GrantLimits, GrantPolicy, ReadingScope, SourceRetention } from './GrantControls'
import { contextRetentionNotice, defaultPolicy, grantDecision, levels, subscribe } from './grantPolicy'
import { selectedSubscription } from './ContextHome'
import { ContextDeliverySwitch } from './ContextDeliverySwitch'
import { conversationId, ConversationPicker, SavedSourcePicker, useConversationPicker, type ConversationChoice } from './ConversationPicker'
import { ContextScene } from './ContextScene'
import { AccountPicker, useHumanConnectors } from './HumanConnectors'
import { larkDocument, validChannelId } from './HumanConnectorCatalog'
import { LocalMotePane, type Home } from './LocalMotePane'
import { useSourceNames } from './useSourceNames'
import { useContextRead } from './useContextRead'
import './ContextAccess.css'

type View = 'access' | 'subscriptions'
type ReceiptRef = UserContextParamsMap['context.inspect']
// In-memory drafts belong to one Settings session, the exact Home and the selected input method.
function emptyGrant() {
  return { ...defaultPolicy(), observedGrant: false, saved: undefined as SavedSelection | undefined,
    account: undefined as Omit<ContextSource, 'channelId'> | undefined, fromFile: false, rechecking: false, chat: undefined as ConversationChoice,
    request: crypto.randomUUID() }
}
type Submission = ReturnType<typeof subscribe>
type GrantDraft = ReturnType<typeof emptyGrant> & { pending?: Submission | undefined; error?: string | undefined }
type Drafts = Map<string, GrantDraft>

function draftKey(home: string, savedMode: boolean, source?: ContextSource) {
  if (!savedMode) return home + '/manual'
  return home + '/saved:' + (source ? sourceKey(source) : 'empty')
}

function restoreGrant(drafts: Drafts, home: string, savedMode: boolean, saved?: SavedSelection, reselected = false): GrantDraft {
  const prior = drafts.get(draftKey(home, savedMode, saved?.source))
  if (!prior || (reselected && prior.observedGrant && !prior.pending)) return { ...emptyGrant(), saved }
  if (prior.pending || prior.saved?.retention === saved?.retention) return prior
  return { ...prior, saved, request: crypto.randomUUID(), error: undefined }
}

function latestSavedSource(drafts: Drafts, homeId: string) {
  const prefix = homeId + '/saved:'
  // The empty picker is itself the last selection after Change source.
  return [...drafts].reverse().find(([key]) => key.startsWith(prefix))?.[1].saved
}

function GrantAccess({ home, active, savedMode, toggle, drafts, onGranted, connectors, initialSaved, inventory, writes, inspect }: {
  inventory: { subscriptions: ContextSubscription[] | undefined; paginated: boolean; error: string | undefined; revision: number; reload(): void }
  writes: GrantWrites
  inspect(item: ContextSubscription): void
  connectors: ReturnType<typeof useHumanConnectors>['connectors']
  home: Home & { id: string }; active: boolean; savedMode: boolean; toggle(): void; drafts: Drafts
  onGranted(subscription: ContextSubscription): void
  initialSaved: SavedSelection | undefined
}) {
  const [form, setForm] = useState(() => restoreGrant(drafts, home.id, savedMode,
    savedMode ? initialSaved ?? latestSavedSource(drafts, home.id) : undefined, !!initialSaved))
  const { saved, receiving, chat, read, draft, request } = form
  // Keep the original request across visits, but don't expose it until its identity is verified again.
  const account = form.rechecking ? undefined : form.account
  const key = draftKey(home.id, savedMode, saved?.source)
  const adapterId = savedMode ? saved?.source.adapterId : account?.adapterId
  const connector = connectors?.find(item => item.adapterId === adapterId)
  const document = adapterId === larkDocument.id
  const archiveOnly = !!connector?.capabilities.includes('on-demand')
  const history = archiveOnly || form.history
  useLayoutEffect(() => {
    // submit owns the entry until settlement, including when this editor remounts.
    if (form.pending) return
    drafts.delete(key)
    drafts.set(key, form)
  }, [drafts, key, form])
  const picker = useConversationPicker(active ? account : undefined, connector?.capabilities)
  const checking = active && !!saved
  const check = useContextRead(checking, 'context.sources', saved ? { source: saved.source } : {}, inventory.revision)
  // A draft survives leaving this Home. An observation must not survive leaving it.
  useLayoutEffect(() => { if (!checking && (check.page || check.error)) check.reload() }, [checking])
  const current = checking ? check.page?.sources[0] : undefined
  const displayName = saved ? (current ? current.displayName : saved.displayName) : typeof chat === 'object' ? chat.name : undefined
  const confirmed = !saved || current?.retention === saved.retention
  const channelId = savedMode ? saved?.source.channelId ?? '' : conversationId(chat)
  const source = savedMode ? saved?.source :
    account && validChannelId(account.adapterId, channelId) ? { ...account, channelId } : undefined
  const range = history ? parseRange(draft) : undefined
  const identity = source && sourceKey(source)
  const sources = useMemo(() => source ? [source] : [], [identity])
  const waiting = useGrantWaiters(writes, home.id, active && identity && !form.pending ? [identity] : [], inventory.reload)
  const access = useExistingGrants(home, sources, inventory.subscriptions, active && !!source && inventory.paginated,
    inventory.error, !savedMode && typeof chat === 'string')
  const { action, shared, removed, issue } = grantDecision(identity ? access(identity) : undefined, form.observedGrant)
  const unresolved = identity && waiting.has(identity)
  const savedHere = shared && shared.subscriptionId === request
  // The review belongs to the draft, even while a different input or grant is open.
  useLayoutEffect(() => {
    if (shared && !form.observedGrant) setForm(current => ({ ...current, observedGrant: true }))
  }, [shared, form.observedGrant])
  const canSubmit = (action === 'grant' || action === 'verify') && confirmed && !!connector && (!history || !!range)

  function edit(next: Partial<typeof form>) {
    const request = crypto.randomUUID()
    setForm(current => ({ ...current, ...next, request, error: undefined }))
  }

  function submit() {
    if (!source || !identity || !canSubmit || drafts.get(key)?.pending || !writes.reserve(home.id, [identity])) return
    const pending = subscribe({
      subscriptionId: request, target: home.target, userId: 'local', source, receiving,
      ...(saved && { expectedRetention: saved.retention }),
      scope: { read: document ? 'metadata' : read, ...(range && { range }) }
    }).finally(() => writes.finish(home.id, identity))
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
        setForm(current => ({ ...current, pending: undefined, error: result.error }))
        inventory.reload()
        if (saved) check.reload()
      } else {
        setForm({ ...emptyGrant(), account, fromFile: form.fromFile })
        if (active) onGranted(result.item)
      }
    })
    return () => { mounted = false }
  }, [form.pending, active])

  return <section className="grant-single">
    <fieldset disabled={!!form.pending}>
      <div className={saved ? 'context-grant-target' : undefined}>
        <div className="context-line">
          <h3>{saved ? <>Share with <strong>{home.name}</strong></> : 'Grant access'}</h3>
          <Button onClick={toggle}>
            {savedMode ? 'Check a new account' : 'Use a saved source'}
          </Button>
        </div>
        {savedMode ? <>
          {saved ? <div className="context-line">
            <div>
              <ConversationTitle source={saved.source} displayName={displayName} />
              {current ? <>
                <SourceRetention item={current} />
                {!document && current.retention === 'metadata' && <p>Saved history may include text.</p>}
                {!confirmed && <p className="context-actions" role="alert">Retention changed from {levels[saved.retention].toLowerCase()} to {levels[current.retention].toLowerCase()}.
                  <Button onClick={() => { acceptRetention(current); edit({ saved: grantSelection(current) }) }}>Use current retention</Button>
                </p>}
              </> : check.error || check.page ? <p role="alert">{check.error || 'Saved source unavailable.'}
                <Button onClick={check.reload}>Retry source</Button>
              </p> : <p role="status">Checking saved source…</p>}</div>
            {action !== 'reselect' && <Button onClick={() => edit(emptyGrant())}>Change source</Button>}
          </div> : <SavedSourcePicker active={active} onSelect={item =>
            setForm(restoreGrant(drafts, home.id, true, item, true))} />}
        </> : <AccountPicker active={active} initialAdapter={form.account?.adapterId} initialAccount={account?.accountId}
          initialAccountId={form.rechecking ? form.account?.accountId : undefined} initialFile={form.fromFile || undefined}
          onReset={reason => setForm(reason === 'check' && form.account ? { ...form, rechecking: true } : emptyGrant())}
          onVerified={(adapterId, accountId, fromFile) => {
            const same = form.account?.adapterId === adapterId && form.account.accountId === accountId && form.fromFile === fromFile
            setForm(same ? { ...form, rechecking: false } : { ...emptyGrant(), account: { adapterId, accountId }, fromFile })
          }} />}
      </div>
      {(saved || account) && <fieldset>
        <ConversationPicker picker={picker} choice={chat} onSelect={chat => edit({ chat, observedGrant: false })}>
          {shared ? <div className="context-detail">
            {!saved && <GrantTarget name={home.name} source={shared.source} displayName={displayName} />}
            <p role="status">{savedHere ? 'Grant saved' : 'Already shared'} with <strong>{home.name}</strong></p>
            <ReadingScope item={shared} label="Read access" />
            <p>{shared.receiving === false ? 'Paused' : shared.scope?.range ? 'Archive reading on' : 'Receiving'}</p>
            {form.pending && <p>Waiting for receipt from this request.</p>}
            <Button onClick={() => inspect(shared)}>View grant</Button>
          </div> : action === 'reselect' ? <div className="context-actions">
            <p role="status">{removed ? 'No longer shared. Choose this source again to grant new access.'
              : 'Previously shared. Current access is unconfirmed.'}</p>
            {issue && <Button onClick={inventory.reload}>Retry check</Button>}
            <Button onClick={() => edit(savedMode ? emptyGrant() : { chat: undefined, observedGrant: false, ...defaultPolicy() })}>Choose again</Button>
          </div> : unresolved ? <p role="status">Another request is in progress. Access will refresh when it finishes.</p> : <>
            <GrantPolicy documents={document} form={form} edit={edit} available={!!connector} archiveOnly={archiveOnly}
              automation={!!connector?.capabilities.includes('automation')} />
            <details className="grant-explanation">
              <summary>What can {home.name} read?</summary>
              <GrantLimits documents={document} read={read} history={history} available={!!connector} />
              <p className="context-policy-note" data-context-boundary="retention">
                {saved && !current ? check.error || check.page ? 'Current source retention could not be confirmed.' : 'Checking the current source retention…'
                  : document ? 'No title or document text is shared.' : contextRetentionNotice(current?.retention, read)}
              </p>
            </details>
            {!saved && source && <GrantTarget name={home.name} source={source} displayName={displayName} />}
            <div className="context-grant-review">
              <GrantEffect receiving={receiving} history={history} />
              <Button variant="primary" disabled={!canSubmit} onClick={submit}>
                {form.pending ? 'Granting…' : action === 'verify' ? 'Check and grant via Host' : 'Grant read access'}
              </Button>
            </div>
            {action === 'verify' && <p role="alert">Access could not be checked. Existing access will stay unchanged. <Button onClick={inventory.reload}>Retry check</Button></p>}
            {form.error && <p role="alert">{form.error}</p>}
          </>}
        </ConversationPicker>
      </fieldset>}
    </fieldset>
  </section>
}

function SubscriptionPage({ home, view, active, remember, navigationRequest, drafts, batches, writes, selection, clearSelection, onNavigate }: Pick<SettingsPaneProps, 'navigationRequest' | 'onNavigate'> & {
  home: Home & { id: string }; drafts: Drafts; view: View; active: boolean; remember(ref: ReceiptRef): void
  batches: BatchDrafts; writes: GrantWrites
  selection: { seen: Map<string, Set<string>>; linked: Set<string>; single: SavedSelection | undefined; sources: readonly SavedSelection[]; visit: number }; clearSelection(): void
}) {
  const access = view === 'access'
  const requestedSaved = selection.single
  const [revision, refresh] = useState(0)
  // A detour or a different Home unmounts the review. Only an explicit
  // selection starts a new history of grants seen for this Home.
  const seen = useMemo(() => selection.seen.get(home.id) ?? new Set<string>(), [selection.seen, home.id])
  useLayoutEffect(() => { selection.seen.set(home.id, seen) }, [selection.seen, home.id, seen])
  const [mode, setMode] = useState(() => ({
    request: requestedSaved, visit: 0,
    saved: !!requestedSaved || (!drafts.get(draftKey(home.id, false))?.chat && !!latestSavedSource(drafts, home.id)),
    initial: requestedSaved
  }))
  if (mode.request !== requestedSaved) {
    setMode({ request: requestedSaved, initial: requestedSaved, saved: !!requestedSaved || mode.saved,
      visit: requestedSaved ? mode.visit + 1 : mode.visit })
  }
  useLayoutEffect(() => {
    if (requestedSaved) selection.linked.add(draftKey(home.id, true, requestedSaved.source))
  }, [selection.linked, home.id, requestedSaved])
  const [after, move] = useState<string | null>(null)
  const [cleared, clear] = useState<SettingsPaneProps['navigationRequest']>()
  const focus = cleared === navigationRequest ? undefined : selectedSubscription(navigationRequest?.field, home.target)
  const { page, key: pageKey, error, reload, update: patch } = useContextRead(active, 'context.ls', {
    target: home.target, ...(focus ? { subscriptionId: focus } : after && { after })
  })
  const discovery = useHumanConnectors(active && access && !home.archived)
  const action = useSettingsSave()
  const [selected, setSelected] = useState<{ id: string; tool: 'approve' | 'revoke' }>()
  const [subject, setSubject] = useState<ContextSubscription>()
  // A receipt identifies the write. Only the current Home inventory can offer follow-up actions.
  const [receipt, setReceipt] = useState<string>()
  const listed = receipt && page?.subscriptions.find(item => item.active && item.subscriptionId === receipt)
  const exact = useContextRead(active && !!receipt && !listed && !!page?.next, 'context.ls',
    { target: home.target, ...(receipt && { subscriptionId: receipt }) })
  const grant = listed || exact.page?.subscriptions.find(item => item.active && item.subscriptionId === receipt)
  const names = useSourceNames(active ? pageKey : undefined, page?.subscriptions)
  const title = (source: ContextSource) => names.get(sourceKey(source))
  const duplicate = repeatedNames(page?.subscriptions.map(({ source }) => title(source) || source.channelId) ?? [])

  const [changing, setChanging] = useState<Set<ContextSubscription>>(new Set())
  useLayoutEffect(() => { if (!active) setReceipt(undefined) }, [active])
  function open(item: ContextSubscription, section: 'context-access' | 'context-subscriptions' | 'automation-hooks') {
    const { target, subscriptionId } = item
    onNavigate(section, JSON.stringify({ target, subscriptionId }))
  }
  function go(cursor: string | null) {
    setReceipt(undefined)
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
          setReceipt(undefined)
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
    {access && !home.archived && !focus && (selection.sources.length ? active && <BatchGrant
      inspect={(subscriptionId, receiving) => onNavigate(receiving ? 'automation-hooks' : 'context-subscriptions',
        JSON.stringify({ target: home.target, subscriptionId }))}
      key={selection.visit} selection={selection.sources} home={home} writes={writes} previouslyShared={seen} revisionKey={revision} drafts={batches} connectors={discovery.connectors}
      subscriptions={page?.subscriptions} inventoryError={error}
      onSaved={item => {
        if (!after && !page?.next) patch(current => current.subscriptions.some(row => row.subscriptionId === item.subscriptionId)
          ? current : { ...current, subscriptions: [item, ...current.subscriptions] })
      }} paginated={!!after || !!page?.next} reload={reload} retryConnectors={discovery.reload}
      change={() => onNavigate({ section: 'context-sources', humanSources: selection.sources })} close={clearSelection} /> :
      <GrantAccess connectors={discovery.connectors}
        key={selection.visit + '/' + mode.visit} home={home} active={active} writes={writes}
        inventory={{ subscriptions: page?.subscriptions, paginated: !!after || !!page?.next, error, revision, reload }}
        inspect={item => open(item, 'context-access')}
        savedMode={mode.saved} toggle={() => {
          // A deliberate switch to manual entry also retires this navigation on the next Home.
          if (requestedSaved) clearSelection()
          setMode({ ...mode, initial: undefined, saved: !mode.saved, visit: mode.visit + 1 })
        }}
        drafts={drafts} initialSaved={mode.initial}
        onGranted={item => { clear(navigationRequest); go(null); setReceipt(item.subscriptionId) }} />)}
    <section>
      <div className="context-line">
        <h3>{access ? 'Read access' : 'Subscribed sources'}</h3>
        <Button disabled={action.saving} onClick={() => { refresh(n => n + 1); go(after) }}>Refresh</Button>
      </div>
      {focus && <div className="context-line"><p>Showing the selected grant.</p>
        <Button onClick={() => { clear(navigationRequest); go(null) }}>Show all</Button></div>}
      {access && !!page?.subscriptions.length && <details className="grant-explanation"><summary>Change a reading limit</summary><p>Revoke access and grant it again.</p></details>}
      {receipt && page && !grant && <p role="status">{!page.next || exact.page
        ? 'The original grant is no longer shared.' : exact.error ? 'Current access could not be confirmed.' : 'Checking current access…'}</p>}
      {grant && <div className="context-detail">
        <p role="status">Grant saved for <strong>{home.name}</strong> · {title(grant.source) && <><bdi>{title(grant.source)}</bdi> · </>}<code>{grant.source.channelId}</code> · <code>{grant.source.accountId}</code></p>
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
        !page.subscriptions.length ? <p>{focus ? 'This grant is no longer available.' : after ? 'No more sources.' : 'No sources shared with this Mote yet.'}</p> :
        <ul>{page.subscriptions.map(item => {
          const { subscriptionId: id, source, pending, reviewed, issue, more, collectedAt } = item
          const tool = selected?.id === id ? selected.tool : undefined
          const canSend = !home.archived && discovery.connectors?.find(c => c.adapterId === source.adapterId)?.capabilities.includes('send')
          const syncing = action.saving && subject?.subscriptionId === id
          const live = !item.scope?.range
          return <li className="subscription-row" key={id} data-subscription={id}>
            <div className="context-line">
              <div>
                <ConversationTitle source={source} displayName={title(source)} distinguish={duplicate.has(title(source) || source.channelId)} />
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
              <p>Remove <strong>{home.name}</strong>’s access to {title(source) && <><bdi>{title(source)}</bdi> · </>}<code>{source.channelId}</code> on <code>{source.accountId}</code>? This cancels unused disclosures and approvals involving this conversation and disables its event hook.</p>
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
  const [batches] = useState<BatchDrafts>(() => new Map())
  const [writes] = useState(() => new GrantWrites())
  // Navigation metadata is transient. Keep the selection while visiting another Settings page.
  function fromRequest(request: typeof navigationRequest) {
    const single = request?.humanSource
    const marks = sourceSetupDraftSession(api.ui).get().draft?.selected
    return { request, single, sources: request?.humanSources ?? [], linked: new Set<string>(), seen: new Map<string, Set<string>>(),
      checked: single && marks?.length === 1 && marks[0] === single ? sourceKey(single.source) : undefined }
  }
  const [selection, setSelection] = useState(() => ({ ...fromRequest(navigationRequest), visit: 0 }))
  if (selection.request !== navigationRequest) {
    setSelection(navigationRequest?.humanSource || navigationRequest?.humanSources
      ? { ...fromRequest(navigationRequest), visit: selection.visit + 1 }
      : { ...selection, request: navigationRequest, single: undefined })
  }
  // A selection edit retires only the linked review. Changes to titles or
  // acknowledged retention are not a new choice of source.
  useLayoutEffect(() => {
    const session = sourceSetupDraftSession(api.ui)
    let original = session.get().draft?.selected ?? []
    return session.subscribe(() => {
      const next = session.get().draft?.selected ?? []
      if (next === original || (next.length === original.length &&
        next.every((item, index) => sourceKey(item.source) === sourceKey(original[index]!.source)))) return
      original = next
      if (!next.length) clearUnsubmittedDrafts(batches)
      if (!selection.sources.length && !selection.checked) return
      if (selection.checked) {
        for (const key of selection.linked) if (!drafts.get(key)?.pending) drafts.delete(key)
      }
      setSelection(previous => ({ ...previous, single: undefined, checked: undefined, sources: [], visit: previous.visit + 1 }))
    })
  }, [selection.sources, selection.checked, selection.linked, batches, drafts])
  // Keep only receipt identifiers, even if the original Home or draft is gone.
  const [receipts, setReceipts] = useState<ReceiptRef[]>([])
  function remember(ref: ReceiptRef) { setReceipts(previous => [ref, ...previous]) }
  return <LocalMotePane active={active} onNavigate={onNavigate} navigationRequest={navigationRequest} intro={view === 'subscriptions' && <ContextScene scene={view} />}
    footer={view === 'access' ? <><ContextScene scene={view} /><ReceiptLookup key={receipts[0]?.operationId} receipts={receipts} /></>
      : <section className="context-line" aria-label="Reading permissions">
        <div><h3>Reading permissions</h3><p>Choose sources to share or review existing grants for this Mote.</p></div>
        <div className="context-actions">
          <Button onClick={() => onNavigate('context-sources')}>Choose sources</Button>
          <Button onClick={() => onNavigate('context-access')}>Access &amp; Permissions</Button>
        </div>
      </section>}>
    {home => <SubscriptionPage key={home.id} drafts={drafts} batches={batches} writes={writes} selection={selection} clearSelection={() => setSelection({ ...selection, single: undefined, sources: [] })}
      navigationRequest={navigationRequest} home={home} active={active} view={view} remember={remember} onNavigate={onNavigate} />}
  </LocalMotePane>
}
