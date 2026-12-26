import { useLayoutEffect, useMemo, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { ContextSource, ContextSubscription } from '@agentmux/core'
import { sourceSetupDraftSession } from '../../../lib/source-setup-draft'
import { api } from '../../../lib/api'
import type { SettingsPaneProps } from '../settings-catalog'
import { MessageApproval, ReceiptLookup, UnsubmittedMessages } from './ContextApproval'
import { conversationLabel, ConversationTitle, GrantTarget, repeatedNames } from './ContextConversation'
import { sourceKey } from '../../../lib/context-source'
import { parseRange } from './ContextRange'
import { BatchGrant } from './BatchGrant'
import { useSubscriptionOperations, acceptRetention, grantSelection, type GrantWrites } from './grantReview'
import { useExistingGrants } from './useExistingGrants'
import { clearUnsubmittedDrafts, type BatchDrafts, type SavedSelection } from './batchGrantState'
import { deliveryStatus, GrantAction, GrantEffect, GrantLimits, GrantPolicy, grantSubject, ReadingScope, SourceRetention } from './GrantControls'
import { contextRetentionNotice, defaultPolicy, grantDecision, levels } from './grantPolicy'
import { grantRequest, subscribe, type Grant, type GrantFailure } from './grantRequest'
import { selectedSubscription, useGrantWrites } from './ContextHome'
import { BrowserPermissions } from '../BrowserPermissions'
import { HostPermissions } from '../HostPermissions'
import { AgentPageAccess } from './AgentPageAccess'
import { ContextDeliverySwitch } from './ContextDeliverySwitch'
import { conversationId, ConversationPicker, SavedSourcePicker, useConversationPicker, type ConversationChoice } from './ConversationPicker'
import { ContextSyncStatus } from '../../ContextSyncStatus'
import { RevokeConfirmation, useRevokePanel } from './RevokeConfirmation'
import { AccountPicker, useHumanConnectors } from './HumanConnectors'
import { sourceCapabilities, validChannelId } from './HumanConnectorCatalog'
import { LocalMotePane, type Home, type HomeSelection } from './LocalMotePane'
import { SubscriptionHomes } from './SubscriptionHomes'
import { useSourceNames } from './useSourceNames'
import { useDeliveryPage } from './useDeliveryPage'
import { useContextRead } from './useContextRead'
import './ContextAccess.css'

type View = 'access' | 'subscriptions'
// In-memory drafts belong to one Settings session, the exact Home and the selected input method.
function emptyGrant() {
  return { ...defaultPolicy(), observedGrant: false, saved: undefined as SavedSelection | undefined,
    account: undefined as Omit<ContextSource, 'channelId'> | undefined, fromFile: false, rechecking: false, chat: undefined as ConversationChoice,
    request: undefined as Grant | undefined }
}
type Submission = ReturnType<typeof subscribe>
type GrantDraft = ReturnType<typeof emptyGrant> & {
  pending?: Submission | undefined
  failure?: GrantFailure | undefined
}
type Drafts = {
  forms: Map<string, GrantDraft>
  // Keep the picker, including an explicit empty selection, independent of
  // submission order. A late receipt must never select the source it updates.
  current: Map<string, { savedMode: boolean; selected: string | undefined }>
}

function failedGrant(form: GrantDraft, failure: GrantFailure): GrantDraft {
  return { ...form, observedGrant: form.observedGrant || !!failure.revoked, pending: undefined, failure }
}

function draftKey(home: string, savedMode: boolean, source?: ContextSource) {
  if (!savedMode) return home + '/manual'
  return home + '/saved:' + (source ? sourceKey(source) : 'empty')
}

function restoreGrant(drafts: Drafts, home: string, savedMode: boolean, saved?: SavedSelection, reselected = false): GrantDraft {
  const prior = drafts.forms.get(draftKey(home, savedMode, saved?.source))
  if (!prior || (reselected && prior.observedGrant && !prior.pending)) return { ...emptyGrant(), saved }
  return prior.pending || !saved ? prior : { ...prior, saved }
}

function GrantAccess({ home, active, drafts, onGranted, retire, connectors, initialSaved, inventory, writes, inspect }: {
  inventory: { subscriptions: ContextSubscription[] | undefined; paginated: boolean; error: string | undefined; revision: number; reload(): void }
  writes: GrantWrites
  inspect(item: ContextSubscription): void
  connectors: ReturnType<typeof useHumanConnectors>['connectors']
  home: Home & { id: string }; active: boolean; drafts: Drafts
  onGranted(subscription: ContextSubscription): void
  retire(): void
  initialSaved: SavedSelection | undefined
}) {
  const cursor = drafts.current.get(home.id)
  const selected = cursor?.selected ? drafts.forms.get(cursor.selected)?.saved : undefined
  const [savedMode, setSavedMode] = useState(!!initialSaved || !!cursor?.savedMode)
  const [form, setForm] = useState(() => restoreGrant(drafts, home.id, savedMode,
    savedMode ? initialSaved ?? selected : undefined, !!initialSaved))
  function toggle() {
    retire()
    setSavedMode(!savedMode)
    setForm(restoreGrant(drafts, home.id, !savedMode, savedMode ? undefined : selected))
  }
  const { saved, chat, read, draft, request, receiving } = form
  // Keep the original request across visits, but don't expose it until its identity is verified again.
  const account = form.rechecking ? undefined : form.account
  const key = draftKey(home.id, savedMode, saved?.source)
  const adapterId = savedMode ? saved?.source.adapterId : account?.adapterId
  const connector = connectors?.find(item => item.adapterId === adapterId)
  const { document } = sourceCapabilities(adapterId, connector?.capabilities)
  const archiveOnly = !!connector?.capabilities.includes('on-demand')
  const history = archiveOnly || form.history
  useLayoutEffect(() => {
    if (form.pending && drafts.forms.get(key)?.pending !== form.pending) return
    drafts.forms.set(key, form)
    drafts.current.set(home.id, { savedMode, selected: savedMode ? key : drafts.current.get(home.id)?.selected })
  }, [drafts, key, form, home.id, savedMode])
  const picker = useConversationPicker(active ? account : undefined, connector?.capabilities)
  const checking = active && !!saved
  const check = useContextRead(checking, 'context.sources', saved ? { source: saved.source } : {}, { refreshKey: inventory.revision })
  // A draft survives leaving this Home. An observation must not survive leaving it.
  useLayoutEffect(() => { if (!checking && (check.page || check.error)) check.reload() }, [checking])
  const candidate = check.page?.sources[0]
  const current = checking && saved && candidate && sourceKey(candidate.source) === sourceKey(saved.source) ? candidate : undefined
  const displayName = saved ? (current ? current.displayName : saved.displayName) : typeof chat === 'object' ? chat.name : undefined
  const confirmed = !saved || current?.retention === saved.retention
  const channelId = savedMode ? saved?.source.channelId ?? '' : conversationId(chat)
  const source = savedMode ? saved?.source :
    account && validChannelId(account.adapterId, channelId) ? { ...account, channelId } : undefined
  const range = history ? parseRange(draft) : undefined
  const identity = source && sourceKey(source)
  const sources = useMemo(() => source ? [source] : [], [identity])
  const access = useExistingGrants(home, sources, inventory.subscriptions, active && !!source && inventory.paginated,
    inventory.error, !savedMode && typeof chat === 'string')
  const { action, shared, removed, issue } = grantDecision(identity ? access(identity) : undefined, form.observedGrant)
  const unresolved = identity && !form.pending && writes.pending(home.id, identity)
  const savedHere = shared && shared.subscriptionId === request?.subscriptionId
  // The review belongs to the draft, even while a different input or grant is open.
  useLayoutEffect(() => {
    if (shared && !form.observedGrant) setForm(current => ({ ...current, observedGrant: true }))
  }, [shared, form.observedGrant])
  const canSubmit = (action === 'grant' || action === 'verify') && confirmed && !!connector && (!history || !!range)

  function edit(next: Partial<typeof form>) {
    setForm(current => ({ ...current, ...next, request: undefined, failure: undefined }))
  }

  function submit() {
    if (!source || !identity || !canSubmit || drafts.forms.get(key)?.pending) return
    const input = grantRequest(home.target, source, { ...form, history }, saved?.retention, connector.capabilities, request)
    if (!writes.reserve(home.id, [identity])) return
    const pending = subscribe(input)
    const submitting = { ...form, request: input, pending, failure: undefined }
    drafts.forms.set(key, submitting)
    // Use the latest draft: a read can confirm this grant while the response
    // is outstanding. Settle that exact request even after leaving the editor.
    void pending.then(result => {
      const latest = drafts.forms.get(key)
      if (latest?.pending === pending) {
        if (result.item) drafts.forms.delete(key)
        else drafts.forms.set(key, failedGrant(latest, result))
      }
      writes.finish(home.id, identity)
      writes.invalidate(input.target, [input])
    })
    setForm(submitting)
  }

  useLayoutEffect(() => {
    if (!form.pending) return
    let mounted = true
    void form.pending.then(result => {
      if (!mounted) return
      if (!result.item) {
        setForm(current => failedGrant(current, result))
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
                <SourceRetention item={current} document={document} />
                {!document && current.retention === 'metadata' && <p>Saved history may include text.</p>}
                {!confirmed && <p className="context-actions" role="alert">Retention changed from {levels[saved.retention].toLowerCase()} to {levels[current.retention].toLowerCase()}.
                  <Button onClick={() => { acceptRetention(current); setForm({ ...form, saved: grantSelection(current) }) }}>Use current retention</Button>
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
        <ConversationPicker picker={picker} choice={chat} onSelect={next => {
          if (conversationId(next) === channelId) setForm(current => ({ ...current, chat: next }))
          else edit({ chat: next, observedGrant: false })
        }}>
          {shared ? <div className="context-detail">
            {!saved && <GrantTarget name={home.name} source={shared.source} displayName={displayName} />}
            <p role="status">{savedHere ? 'Grant saved' : 'Already shared'} with <strong>{home.name}</strong></p>
            <p>{deliveryStatus(shared)}</p>
            <ReadingScope item={shared} document={document} label="Read access" />
            {form.pending && <p>Waiting for receipt from this request.</p>}
            <Button onClick={() => inspect(shared)}>View grant</Button>
          </div> : action === 'reselect' ? <div className="context-actions">
            <p role="status">{form.failure?.revoked ? form.failure.error
              : removed ? 'No longer shared.' : 'Previously shared. Current access is unconfirmed.'}
              {(removed || form.failure?.revoked) && ' Choose this source again to grant new access.'}</p>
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
            {form.failure && <div role="alert" className="context-line context-notice">
              <p><strong>Grant request</strong> · {form.failure.error}</p>
              {action !== 'verify' && <Button onClick={inventory.reload}>Check access</Button>}
            </div>}
          </>}
        </ConversationPicker>
      </fieldset>}
    </fieldset>
  </section>
}

function SubscriptionPage({ home, view, active, navigationRequest, drafts, batches, writes, selection, clearSelection, onNavigate }: Pick<SettingsPaneProps, 'navigationRequest' | 'onNavigate'> & {
  home: Home & { id: string }; drafts: Drafts; view: View; active: boolean
  batches: BatchDrafts; writes: GrantWrites
  selection: { seen: Map<string, Set<string>>; linked: Map<string, string>; single: SavedSelection | undefined; sources: readonly SavedSelection[]; visit: number }; clearSelection(): void
}) {
  const access = view === 'access'
  const [revision, refresh] = useState(0)
  // A Sources navigation initializes each Home once. Remounting, changing
  // input mode and revisiting a Home resume its own picker instead.
  const initialSaved = selection.linked.has(home.id) ? undefined : selection.single
  useLayoutEffect(() => {
    if (initialSaved) selection.linked.set(home.id, draftKey(home.id, true, initialSaved.source))
  }, [selection.linked, home.id, initialSaved])
  const [after, move] = useState<string | null>(null)
  const [cleared, clear] = useState<SettingsPaneProps['navigationRequest']>()
  const focus = cleared === navigationRequest ? undefined : selectedSubscription(navigationRequest?.field, home.target)
  const inventory = useDeliveryPage(active, 'context.ls', {
    target: home.target, ...(focus ? { subscriptionId: focus } : after && { after })
  }, { progress: !access })
  const { page, displayPage, refreshing, key: pageKey, error, reload, change } = inventory
  const discovery = useHumanConnectors(active && access && !home.archived)
  const canApprove = ({ source }: ContextSubscription) => !home.archived &&
    discovery.connectors?.some(c => c.adapterId === source.adapterId && c.capabilities.includes('send')) === true
  const operations = useSubscriptionOperations(writes)
  const [selected, setSelected] = useState<{ id: string; tool: 'approve' | 'revoke' }>()
  const revoke = useRevokePanel(() => setSelected(undefined))
  // A receipt identifies the write. Only the current Home inventory can offer follow-up actions.
  const [receipt, setReceipt] = useState<string>()
  const listed = receipt && page?.subscriptions.find(item => item.active && item.subscriptionId === receipt)
  const exact = useDeliveryPage(active && !!receipt && !listed && !!page?.next, 'context.ls',
    { target: home.target, ...(receipt && { subscriptionId: receipt }) })
  const grant = listed || exact.page?.subscriptions.find(item => item.active && item.subscriptionId === receipt)
  const names = useSourceNames(active ? pageKey : undefined, displayPage?.subscriptions)
  const title = (source: ContextSource) => names.get(sourceKey(source))
  const duplicate = repeatedNames(displayPage?.subscriptions.map(({ source }) => conversationLabel(source, title(source))) ?? [])

  useLayoutEffect(() => { if (!active) setReceipt(undefined) }, [active])
  function open(item: ContextSubscription, section: 'context-access' | 'context-subscriptions' | 'automation-hooks') {
    const { target, subscriptionId } = item
    onNavigate(section, JSON.stringify({ target, subscriptionId }))
  }
  function go(cursor: string | null) {
    setReceipt(undefined)
    setSelected(undefined)
    move(cursor)
    if (cursor === after) reload()
  }

  return <>
    {access && !home.archived && !focus && (selection.sources.length ? active && <BatchGrant
      inspect={(subscriptionId, receiving) => onNavigate(receiving ? 'automation-hooks' : 'context-subscriptions',
        JSON.stringify({ target: home.target, subscriptionId }))}
      key={selection.visit} selection={selection.sources} home={home} writes={writes} previouslyShared={selection.seen} revisionKey={revision} drafts={batches} connectors={discovery.connectors}
      subscriptions={page?.subscriptions} inventoryError={error}
      paginated={!!after || !!page?.next} reload={reload} retryConnectors={discovery.reload}
      change={() => onNavigate({ section: 'context-sources', humanSources: selection.sources })} close={clearSelection} /> :
      <GrantAccess connectors={discovery.connectors}
        key={selection.visit} home={home} active={active} writes={writes}
        inventory={{ subscriptions: page?.subscriptions, paginated: !!after || !!page?.next, error, revision, reload }}
        inspect={item => open(item, 'context-access')}
        drafts={drafts} initialSaved={initialSaved} retire={clearSelection}
        onGranted={item => { clear(navigationRequest); move(null); setReceipt(item.subscriptionId) }} />)}
    <section className="grant-inventory">
      <div className="context-line">
        <h3>{access ? 'Read access' : 'Subscribed sources'}</h3>
        <div className="context-actions">
          {refreshing && <span role="status">Refreshing…</span>}
          <Button onClick={() => {
            setSelected(current => current?.tool === 'approve' ? current : undefined)
            refresh(n => n + 1)
            reload()
          }}>Refresh</Button>
        </div>
      </div>
      <ContextSyncStatus />
      {focus && <div className="context-line"><p>Showing the selected grant.</p>
        <Button onClick={() => { clear(navigationRequest); go(null) }}>Show all</Button></div>}
      {access && !!displayPage?.subscriptions.length && <details className="grant-explanation">
        <summary>Reading and sending permissions</summary>
        <p>Revoke and grant again to change a reading limit. Sending as you requires separate approval for each message and destination.</p>
      </details>}
      {!access && <details className="grant-explanation">
        <summary>What happens when I pause?</summary>
        <p>This Mote stops reading, syncing and triggering rules for this source. Its grant and progress stay saved. Personal collection, other grants and delivered work stay unchanged.</p>
      </details>}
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
      {discovery.error && <p role="alert">{discovery.error} <Button onClick={discovery.reload}>Retry connectors</Button></p>}
      {error && <p className="context-notice" role="alert">{displayPage && <strong>Showing the last view · </strong>}{error}</p>}
      {!displayPage ? !error && <p role="status">Loading conversations…</p> :
        !displayPage.subscriptions.length ? page && <p>{focus ? 'This grant is no longer available.' : after ? 'No more sources.' : 'No sources shared with this Mote yet.'}</p> :
        <ul>{displayPage.subscriptions.map(item => {
          const { subscriptionId: id, source, pending, reviewed, issue, more, collectedAt } = item
          const tool = selected?.id === id ? selected.tool : undefined
          const canSend = canApprove(item)
          const operation = operations.get(id)
          const syncing = operation?.kind === 'syncing'
          const revoking = operation?.kind === 'revoking'
          const live = !item.scope?.range
          const displayName = title(source)
          const distinguish = duplicate.has(conversationLabel(source, displayName))
          const subject = grantSubject(source, displayName, distinguish)
          return <li className="subscription-row" key={id} data-subscription={id}
            onKeyDown={tool === 'revoke' ? revoke.onKeyDown : undefined}>
            <div className="context-line">
              <ConversationTitle source={source} displayName={displayName} distinguish={distinguish} />
              <ContextDeliverySwitch refresh={reload} subscription={item} change={change(item)} subject={subject}
                disabled={revoking || home.archived && item.receiving === false} />
            </div>
            <ReadingScope item={item} document={sourceCapabilities(source.adapterId,
              discovery.connectors?.find(c => c.adapterId === source.adapterId)?.capabilities).document} />
            {operation?.kind === 'failed' && <p role="alert">{source.channelId} · {operation.error}</p>}
            {access && <div className="context-actions grant-tools">
              <GrantAction subject={subject} onClick={() => open(item, 'context-subscriptions')}>Subscriptions</GrantAction>
              {canSend && <GrantAction subject={subject} aria-expanded={tool === 'approve'} onClick={() =>
                setSelected(tool === 'approve' ? undefined : { id, tool: 'approve' })}>Message approval</GrantAction>}
              <GrantAction subject={subject} className="grant-remove" aria-expanded={tool === 'revoke'} disabled={revoking}
                onClick={event => { revoke.trigger.current = event.currentTarget; setSelected({ id, tool: 'revoke' }) }}>{revoking ? 'Revoking…' : 'Revoke…'}</GrantAction>
            </div>}
            {!access && <>
              <p className="subscription-progress">
                <span><strong className="context-source-state" data-enabled={pending}>{pending ? 'Unread messages' : 'No unread messages'}</strong> · {reviewed ? 'Reviewed through #' + reviewed : 'None reviewed yet'}</span>
                {live && <span>{collectedAt === null ? 'No confirmed shared sync' : 'Shared source last synced ' + new Date(collectedAt).toLocaleString()}
                  {more && ' · More available'}</span>}
              </p>
              {issue && <p role="alert">{issue}</p>}
              <div className="context-actions grant-tools">
                {live && <GrantAction subject={subject} onClick={() => open(item, 'automation-hooks')}>Hooks &amp; activity</GrantAction>}
                <GrantAction subject={subject} onClick={() => open(item, 'context-access')}>Permissions</GrantAction>
                {live && !home.archived && !change(item) && item.receiving !== false && <div className="context-actions subscription-sync">
                  <GrantAction subject={subject} disabled={syncing || revoking} onClick={() => void writes.update(item, 'context.sync')}>
                    {syncing ? 'Syncing…' : more ? 'Sync next page' : 'Sync now'}
                  </GrantAction>
                  {issue && more && <GrantAction subject={subject} disabled={syncing || revoking} onClick={() => void writes.update(item, 'context.sync', true)}>Restart this window</GrantAction>}
                </div>}
              </div>
            </>}
            {tool === 'revoke' && <RevokeConfirmation item={item} name={home.name} displayName={displayName}
              panel={revoke.panel} busy={revoking} cancel={revoke.cancel} confirm={() => {
                setSelected(undefined)
                if (receipt === id) setReceipt(undefined)
                void writes.update(item, 'context.revoke')
              }} />}
            {active && tool === 'approve' && canSend && <MessageApproval destination={item} home={home} inventory={inventory} review={revision}
              after={after} focused={!!focus} />}
          </li>
        })}</ul>}
      <div className="context-actions">
        {!focus && after && <Button onClick={() => go(null)}>First page</Button>}
        {page?.next && <Button onClick={() => go(page.next)}>Next page</Button>}
      </div>
      {active && access && <UnsubmittedMessages home={home} visible={displayPage?.subscriptions.filter(canApprove)} />}
    </section>
  </>
}

export function MoteSourcesPane({ active, config, view, onNavigate, navigationRequest }: SettingsPaneProps & { view: View }) {
  const [drafts] = useState<Drafts>(() => ({ forms: new Map(), current: new Map() }))
  const [batches] = useState<BatchDrafts>(() => new Map())
  const writes = useGrantWrites()
  // Navigation metadata is transient. Keep the selection while visiting another Settings page.
  function fromRequest(request: typeof navigationRequest) {
    const single = request?.humanSource
    const marks = sourceSetupDraftSession(api.ui).get().draft?.selected
    return { request, single, sources: request?.humanSources ?? [], linked: new Map<string, string>(), seen: new Map<string, Set<string>>(),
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
      if (!next.length) clearUnsubmittedDrafts(batches, selection.seen)
      if (!selection.sources.length && !selection.checked) return
      if (selection.checked) {
        for (const [home, key] of selection.linked) {
          const cursor = drafts.current.get(home)
          if (cursor?.selected === key) drafts.current.set(home, { ...cursor, selected: undefined })
          // Clearing checkboxes discards unsent limits only. A missing reply
          // still needs the original request ID and exact submitted inputs.
          if (!drafts.forms.get(key)?.request) drafts.forms.delete(key)
        }
      }
      setSelection(previous => ({ ...previous, single: undefined, checked: undefined, sources: [], visit: previous.visit + 1 }))
    })
  }, [selection.sources, selection.checked, selection.linked, selection.seen, batches, drafts])
  return <LocalMotePane active={active} onNavigate={onNavigate} navigationRequest={navigationRequest}
    {...(view === 'subscriptions' && { renderHomes: (choices: HomeSelection) => <SubscriptionHomes {...choices} /> })}
    intro={view === 'access' && <>
      <AgentPageAccess defaults={config.humanContext?.agentPage} />
      <BrowserPermissions active={active} browser={config.browser} onProfiles={() => onNavigate('browser-profiles')} />
      <HostPermissions hosts={config.hosts} active={active} request={navigationRequest} onNavigate={onNavigate} />
      <h3 data-settings-field="mote-access">Mote sharing</h3>
    </>}
    footer={view === 'access' ? <ReceiptLookup />
      : <section className="context-actions" aria-label="Reading permissions">
        <Button onClick={() => onNavigate('context-sources')}>Choose sources</Button>
        <Button onClick={() => onNavigate('context-access')}>Access &amp; Permissions</Button>
      </section>}>
    {home => <SubscriptionPage key={home.id} drafts={drafts} batches={batches} writes={writes} selection={selection} clearSelection={() => setSelection({ ...selection, single: undefined, sources: [] })}
      navigationRequest={navigationRequest} home={home} active={active} view={view} onNavigate={onNavigate} />}
  </LocalMotePane>
}
