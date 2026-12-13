import { useLayoutEffect, useMemo, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextSubscription, HumanSource } from '@agentmux/core'
import { BatchHooks } from '../automation/BatchHooks'
import { acceptRetention, grantSelection, useGrantWaiters, type GrantWrites } from './grantReview'
import { forSelected, readSavedSource } from './selected-sources'
import { GrantEffect, GrantLimits, GrantPolicy, ReadingScope, SourceRetention } from './GrantControls'
import { grantDecision, levels, subscribe } from './grantPolicy'
import { ConversationTitle, repeatedNames } from './ContextConversation'
import { larkDocument } from './HumanConnectorCatalog'
import { parseRange } from './ContextRange'
import type { useHumanConnectors } from './HumanConnectors'
import type { Home } from './LocalMotePane'
import {
  remember, restore, startBatch, useExistingGrants,
  type BatchDrafts, type Draft, type Entry, type SavedSelection
} from './batchGrantState'

type Check = { current: HumanSource } | { error: string }

export function BatchGrant({ home, selection, drafts, writes, previouslyShared, revisionKey, connectors, subscriptions, inventoryError, onSaved, paginated, retryConnectors, reload, change, close, inspect }: {
  home: Home & { id: string }
  selection: readonly SavedSelection[]
  drafts: BatchDrafts
  writes: GrantWrites
  previouslyShared: Set<string>
  revisionKey: number
  connectors: ReturnType<typeof useHumanConnectors>['connectors']
  subscriptions: ContextSubscription[] | undefined
  inventoryError: string | undefined
  onSaved(item: ContextSubscription): void
  paginated: boolean
  retryConnectors(): void
  reload(): void
  change(): void
  close(): void
  inspect(subscriptionId: string, receiving: boolean): void
}) {
  const [{ key, draft: initial }] = useState(() => restore(drafts, home.id, selection))
  const [draft, show] = useState<Draft>(initial)
  const { entries, policy, pending } = draft
  const [checks, update] = useState(new Map<string, Check>())
  const [revision, refresh] = useState(0)
  const saved = entries.filter(entry => entry.result?.item)
  const sources = useMemo(() => initial.entries.map(entry => entry.saved.source), [initial])
  const waiting = useGrantWaiters(writes, home.id, entries.filter(entry => !entry.stage).map(entry => entry.key), reload)
  const access = useExistingGrants(home, sources, subscriptions, paginated, inventoryError)
  const capabilities = new Map(connectors?.map(item => [item.adapterId, item.capabilities]))
  const rows = entries.map(entry => {
    const { key, saved, result, stage } = entry
    const check = checks.get(key)
    const item = check && 'current' in check ? check.current : undefined
    // A receipt can supersede the pre-submit page, never a later observation.
    const fresh = pending && pending.startedWith === subscriptions && pending.submitted.has(key)
    const decision = grantDecision(access(key), !!result?.item || previouslyShared.has(key), fresh ? result?.item : undefined)
    const { action, shared, removed, issue } = decision
    const granted = shared && entry.request === shared.subscriptionId
    const supported = capabilities.has(saved.source.adapterId)
    const editing = !waiting.has(key) && action !== 'manage' && action !== 'reselect'
    const eligible = editing && !stage && supported && item?.retention === saved.retention
    const ready = eligible && action === 'grant'
    const status = removed ? 'No longer shared'
      : waiting.has(key) ? 'Another request is in progress'
      : stage === 'sending' ? 'Granting…' : stage === 'queued' ? 'Queued'
      : issue ? 'Access unknown' : action === 'wait' || action === 'reselect' ? 'Checking access…'
      : result?.error ? 'Retry needed' : ready ? 'Ready' : ''
    const name = item ? item.displayName : saved.displayName
    return { ...decision, name, entry, check, item, granted, supported, ready, status, editing, verify: eligible && action === 'verify' }
  })
  const duplicate = repeatedNames(rows.map(row => row.name || row.entry.saved.source.channelId))
  const remaining = rows.filter(row => row.editing).map(row => row.entry)
  const documents = remaining.every(({ saved }) => saved.source.adapterId === larkDocument.id)
  const hasDocuments = remaining.some(({ saved }) => saved.source.adapterId === larkDocument.id)
  const archiveOnly = remaining.some(({ saved }) => capabilities.get(saved.source.adapterId)?.includes('on-demand'))
  const automation = remaining.some(({ saved }) => capabilities.get(saved.source.adapterId)?.includes('automation'))
  const available = remaining.some(({ saved }) => capabilities.has(saved.source.adapterId))
  const history = archiveOnly || policy.history
  const range = history ? parseRange(policy.draft) : undefined

  useLayoutEffect(() => {
    if (!pending) remember(drafts, key, draft)
  }, [draft])

  // Review the specific sources again on entry or after a failed grant. Never reuse a prior Home's observation.
  useLayoutEffect(() => {
    let current = true
    if (!pending) update(new Map())
    if (!pending) void forSelected(entries, async ({ key, saved }) => {
      if (!current) return
      let check: Check
      try {
        check = { current: await readSavedSource(saved.source) }
      } catch (cause) { check = { error: presentError(cause) } }
      if (current) update(previous => new Map(previous).set(key, check))
    })
    return () => { current = false }
  }, [revision, revisionKey, pending])

  useLayoutEffect(() => {
    if (!pending) return
    function receive(next: Draft) {
      if (!next.pending) reload()
      show(next)
    }
    pending.listeners.add(receive)
    receive(pending.current)
    return () => { pending.listeners.delete(receive) }
  }, [pending])

  useLayoutEffect(() => {
    for (const row of rows) if (row.shared) previouslyShared.add(row.entry.key)
  }, [rows, previouslyShared])
  const ready = rows.filter(row => row.ready).map(row => row.entry)
  const retries = ready.filter(entry => entry.request)
  const first = ready.filter(entry => !entry.request)
  const unchecked = rows.filter(row => row.verify).map(row => row.entry)
  const confirmed = rows.filter(row => row.shared).length
  const added = rows.filter(row => row.granted).length
  const complete = confirmed === entries.length && !pending
  const automationRows = rows.filter(({ shared }) => shared && !shared.scope?.range && capabilities.get(shared.source.adapterId)?.includes('automation'))
  const enabledCount = automationRows.filter(({ shared }) => shared?.receiving !== false).length
  const subscriptionsToReview = rows.flatMap(({ shared, name }) => shared
    ? [{ subscriptionId: shared.subscriptionId, source: shared.source, displayName: name }] : [])
  const showPolicy = !complete && remaining.length > 0
  const preferred = retries.length ? retries : first.length ? first : unchecked
  const disabled = !!pending || (history && !range)

  // A complete selection can include grants that predate this visit.
  useLayoutEffect(() => {
    if (complete) drafts.delete(key)
  }, [complete, drafts, key])

  function submit(group: Entry[]) {
    if (disabled || !group.length || drafts.get(key)?.pending || !writes.reserve(home.id, group.map(entry => entry.key))) return
    show(startBatch(drafts, key, { ...draft, policy: { ...policy, history } }, group, subscriptions, async (entry, request) => {
      const { source, retention } = entry.saved
      const result = await subscribe({
        subscriptionId: request, target: home.target, userId: 'local', source, expectedRetention: retention,
        receiving: policy.receiving, scope: { read: source.adapterId === larkDocument.id ? 'metadata' : policy.read, ...(range && { range }) }
      }).finally(() => writes.finish(home.id, entry.key))
      if (result.item) {
        previouslyShared.add(entry.key)
        onSaved(result.item)
      }
      return result
    }))
  }

  function action(group: Entry[], label: string) {
    if (!group.length) return null
    const only = group.length === 1 ? group[0] : undefined
    const name = only && rows.find(row => row.entry === only)?.name
    return <div className="grant-operation">
      {only && <strong>Only <bdi>{name || only.saved.source.channelId}</bdi>
        {duplicate.has(name || only.saved.source.channelId) && <> · <code>{only.saved.source.channelId}</code> · <code>{only.saved.source.accountId}</code></>}
      </strong>}
      <Button variant={preferred[0] === group[0] ? 'primary' : 'secondary'} disabled={disabled} onClick={() => submit(group)}>
        {label} {group.length} {group.length === 1 ? 'source' : 'sources'}
      </Button>
    </div>
  }

  function group(label: string, items: typeof rows) {
    if (!items.length) return null
    return <section className="grant-group" aria-label={label}>
      <h4>{label} · {items.length}</h4>
      <ul>{items.map(({ name, entry, check, item, granted, shared, supported, ready: isReady, status, removed, issue, action }) => {
        const { key, saved, result } = entry
        const retention = item?.retention
        return <li key={key}>
          <div className="context-line">
            <ConversationTitle source={saved.source} displayName={name} distinguish={duplicate.has(name || saved.source.channelId)} />
            {shared && <div className="context-actions grant-delivery">
              <strong>{shared.scope?.range && 'Archive access only · '}{shared.receiving === false ? 'Paused' : shared.scope?.range ? 'Archive reading on' : 'Receiving'}</strong>
              {shared.receiving === false && <Button onClick={() => inspect(shared.subscriptionId, false)}>Manage receiving</Button>}
            </div>}
            {status && !shared && <strong className="context-source-state" data-enabled={isReady}>
              {status}
            </strong>}
          </div>
          {item && <SourceRetention item={item} />}
          {entry.stage === 'sending' && (shared || removed) && <p>Waiting for receipt from this request.</p>}
          {issue && <p role="alert">{issue}</p>}
          {shared ? <>
            {entry.request && !granted && <p role="alert">Existing access was kept. The requested settings were not applied.</p>}
            <ReadingScope item={shared} label="Read access" />
          </>
            : waiting.has(key) ? <p>Access will refresh when it finishes.</p>
            : removed ? <p>Choose this source again to grant new access.</p>
            : action === 'reselect' ? <p>Previously shared. Current access is unconfirmed.</p> : <>
            {capabilities.get(saved.source.adapterId)?.includes('on-demand') && <p>Archive only · Select dates or remove this source for live access.</p>}
            {!supported && connectors && <p role="alert">Connector unavailable. <Button onClick={retryConnectors}>Retry connectors</Button></p>}
            {!check ? <p role="status">{pending ? 'Waiting for the Host…' : 'Checking saved source…'}</p> : 'error' in check ?
              <p role="alert">{check.error} <Button disabled={!!pending} onClick={() => refresh(n => n + 1)}>Retry source</Button></p> :
              retention && retention !== saved.retention && <p className="context-actions" role="alert">
                Retention changed from {levels[saved.retention].toLowerCase()} to {levels[retention].toLowerCase()}.
                <Button disabled={!!pending} onClick={() => {
                  if (!item) return
                  acceptRetention(item)
                  show({ ...draft, entries: entries.map(row => row === entry ? { ...row, saved: grantSelection(item) } : row) })
                }}>Use current retention</Button>
              </p>}
            {!entry.stage && result?.error && <p role="alert">{result.error}</p>}
          </>}
        </li>
      })}</ul>
    </section>
  }

  return <section className="grant-batch" aria-label="Grant selected sources">
    <div className="context-line">
      <h3 className="context-grant-target">Share with {home.name}</h3>
      <div className="context-actions">
        <Button onClick={change}>Change sources</Button>
        <Button onClick={close}>{complete ? 'Done' : 'Switch to single grant'}</Button>
      </div>
    </div>
    {rows.some(row => row.issue) && <p role="alert">Some grants could not be checked. The Host keeps existing access unchanged. <Button onClick={reload}>Retry check</Button></p>}
    {group('New access', rows.filter(row => row.ready || row.entry.stage))}
    {group('Verify with Host', rows.filter(row => row.verify))}
    {group('Needs review', rows.filter(row => !row.ready && !row.verify && !row.entry.stage && !row.shared))}
    {showPolicy &&
      <fieldset className="grant-policy" disabled={!!pending || !!saved.length}>
        {!!saved.length && <p>Keeping the same limits for this batch.</p>}
        <GrantPolicy documents={documents} form={policy} available={available} archiveOnly={archiveOnly} automation={automation}
          edit={next => show({ ...draft, policy: { ...policy, ...(archiveOnly && { history: true }), ...next }, entries: entries.map(entry => entry.result?.item ? entry : { key: entry.key, saved: entry.saved }) })} />
        <details className="grant-explanation">
          <summary>What can {home.name} read?</summary>
          <GrantLimits documents={documents} read={policy.read} available={available} history={history} />
          <p className="context-policy-note">{!documents && 'Each chat keeps its own retention policy. Saved history may include text even when new records contain only metadata.'}
          {hasDocuments && (documents ? 'No document titles or text are shared.' : ' Documents share only the editor and time, regardless of the chat reading level.')}</p>
        </details>
      </fieldset>}
    {group('Grant saved', rows.filter(row => row.granted && !row.entry.stage))}
    {group('Already shared · unchanged', rows.filter(row => row.shared && !row.granted && !row.entry.stage))}
    {added > 0 && <p role="status">{confirmed} of {entries.length} grants confirmed for {home.name}. {added} new · {confirmed - added} already shared</p>}
    {complete && automationRows.length > 0 && (enabledCount
      ? <><p>{enabledCount} {enabledCount === 1 ? 'source is' : 'sources are'} receiving and can be checked for hooks.</p>
        <BatchHooks home={home} sources={subscriptionsToReview} onInspect={inspect} /></>
      : <p>Turn on receiving for a source to set up hooks.</p>)}
    {showPolicy &&
      <div className="context-grant-review">
        <div>
          <GrantEffect receiving={policy.receiving} history={history} />
          {pending && <p role="status">{entries.filter(entry => entry.stage).length} remaining</p>}
        </div>
        <div className="context-actions">
          {pending ? <Button disabled>Granting…</Button> : <>
            {!ready.length && !unchecked.length && <Button disabled>Grant read access</Button>}
            {action(retries, 'Retry')}
            {action(first, 'Grant access to')}
            {action(unchecked.filter(entry => entry.request), 'Retry with Host for')}
            {action(unchecked.filter(entry => !entry.request), 'Check and grant via Host for')}
          </>}
        </div>
      </div>}
  </section>
}
