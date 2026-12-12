import { useLayoutEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextSubscription, HumanSource } from '@agentmux/core'
import { BatchHooks } from '../automation/BatchHooks'
import { forSelected } from './selected-sources'
import { api } from '../../../lib/api'
import { GrantLimits, GrantPolicy, levels, ReadingScope, subscribe } from './BatchGrantPolicy'
import { ConversationTitle, sourceKey } from './ContextConversation'
import { larkDocument } from './HumanConnectorCatalog'
import { parseRange } from './ContextRange'
import type { useHumanConnectors } from './HumanConnectors'
import type { Home } from './LocalMotePane'
import {
  remember, restore, startBatch, useExistingGrants,
  type BatchDrafts, type Draft, type Entry, type SavedSelection
} from './batchGrantState'

type Check = { current: HumanSource } | { error: string }

export function BatchGrant({ home, selection, drafts, connectors, subscriptions, inventoryError, onSaved, paginated, retryConnectors, reload, change, close, inspect }: {
  home: Home & { id: string }
  selection: readonly SavedSelection[]
  drafts: BatchDrafts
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
  // Remember only which identities were confirmed during this review. A later
  // absence cannot turn an earlier grant into an implicit new selection.
  const [previouslyShared] = useState(() => new Set<string>())
  const [checks, update] = useState(new Map<string, Check>())
  const [revision, refresh] = useState(0)
  const saved = entries.filter(entry => entry.result?.item)
  const access = useExistingGrants(home, entries, subscriptions, paginated, inventoryError)
  const capabilities = new Map(connectors?.map(item => [item.adapterId, item.capabilities]))
  const remaining = entries.filter(entry => {
    const observed = access(entry.key)
    return !entry.result?.item && !previouslyShared.has(entry.key) && !(observed && 'item' in observed && observed.item)
  })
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
    const remaining = entries.filter(entry => !entry.result || 'error' in entry.result)
    if (!pending) void forSelected(remaining, async ({ key, saved }) => {
      if (!current) return
      let check: Check
      try {
        const page = await api.userContext.call('context.sources', { source: saved.source })
        const item = page.sources[0]
        check = item && sourceKey(item.source) === key ? { current: item } : { error: 'Saved source unavailable.' }
      } catch (cause) { check = { error: presentError(cause) } }
      if (current) update(previous => new Map(previous).set(key, check))
    })
    return () => { current = false }
  }, [revision, pending])

  useLayoutEffect(() => {
    if (!pending) return
    function receive(next: Draft) {
      if (!next.pending) {
        update(new Map())
        reload()
      }
      show(next)
    }
    pending.listeners.add(receive)
    receive(pending.current)
    return () => { pending.listeners.delete(receive) }
  }, [pending])

  const rows = entries.map(entry => {
    const { key, saved, result, stage } = entry
    const check = checks.get(key)
    const item = check && 'current' in check ? check.current : undefined
    const observed = access(key)
    const prior = observed && 'item' in observed ? observed.item : undefined
    const receipt = result?.item
    // Use a write receipt over the pre-submit page, never over a later refresh.
    const fresh = pending && pending.startedWith === subscriptions && pending.submitted.has(key)
    const shared = prior ?? (fresh ? receipt : undefined)
    const granted = shared && receipt?.subscriptionId === shared.subscriptionId
    const wasShared = !!receipt || previouslyShared.has(key)
    const removed = wasShared && !shared && prior === null
    const supported = capabilities.has(saved.source.adapterId)
    const eligible = !wasShared && !stage && !prior && supported && item?.retention === saved.retention
    const ready = eligible && prior === null
    const issue = observed && 'error' in observed ? observed.error : undefined
    const status = stage === 'sending' ? 'Granting…' : stage === 'queued' ? 'Queued'
      : granted ? 'Grant saved' : prior ? 'Already shared' : removed ? 'No longer shared'
      : !observed ? 'Checking access…' : issue ? 'Access unknown' : result?.error ? 'Retry needed' : ready ? 'Ready' : ''
    return { entry, check, item, shared, granted, supported, ready, status, removed, issue, eligible, wasShared }
  })
  useLayoutEffect(() => {
    for (const row of rows) if (row.shared) previouslyShared.add(row.entry.key)
  }, [rows, previouslyShared])
  const ready = rows.filter(row => row.ready).map(row => row.entry)
  const retries = ready.filter(entry => entry.request)
  const first = ready.filter(entry => !entry.request)
  const unchecked = rows.filter(row => row.eligible && row.issue).map(row => row.entry)
  const confirmed = rows.filter(row => row.shared).length
  const added = rows.filter(row => row.granted).length
  const complete = confirmed === entries.length && !pending
  const subscriptionsToReview = rows.flatMap(({ shared, entry }) => shared
    ? [{ subscriptionId: shared.subscriptionId, source: shared.source, displayName: entry.saved.displayName }] : [])
  const disabled = !!pending || (history && !range)

  // A complete selection can include grants that predate this visit.
  useLayoutEffect(() => {
    if (complete) drafts.delete(key)
  }, [complete, drafts, key])

  function submit(group: Entry[]) {
    if (disabled || !group.length || drafts.get(key)?.pending) return
    show(startBatch(drafts, key, { ...draft, policy: { ...policy, history } }, group, subscriptions, async (entry, request) => {
      const { source, retention } = entry.saved
      const result = await subscribe({
        subscriptionId: request, target: home.target, userId: 'local', source, expectedRetention: retention,
        receiving: policy.receiving, scope: { read: source.adapterId === larkDocument.id ? 'metadata' : policy.read, ...(range && { range }) }
      })
      if (result.item) onSaved(result.item)
      return result
    }))
  }

  function action(group: Entry[], label: string) {
    return !!group.length && <Button variant="primary" disabled={disabled} onClick={() => submit(group)}>
      {label} {group.length} {group.length === 1 ? 'source' : 'sources'}
    </Button>
  }

  return <section aria-label="Grant selected sources">
    <div className="context-line">
      <h3>{entries.length} sources for {home.name}</h3>
      <div className="context-actions">
        <Button onClick={change}>Change sources</Button>
        <Button onClick={close}>{complete ? 'Done' : 'Grant one source'}</Button>
      </div>
    </div>
    {rows.some(row => row.issue) && <p role="alert">Some grants could not be checked. The Host keeps existing access unchanged. <Button onClick={reload}>Retry check</Button></p>}
    <ul>{rows.map(({ entry, check, item, granted, shared, supported, status, removed, issue, wasShared }) => {
      const { key, saved, result } = entry
      const retention = item?.retention
      return <li key={key}>
        <div className="context-line">
          <ConversationTitle source={saved.source} displayName={item ? item.displayName : saved.displayName} />
          <strong className="context-source-state" data-enabled={!!granted}>
            {status}
          </strong>
        </div>
        <p>Account <code>{saved.source.accountId}</code>{retention && <> · {shared ? 'Source retention' : 'New records'} · {levels[retention]}</>}</p>
        {issue && <p role="alert">{issue}</p>}
        {shared ? <>
          <ReadingScope item={shared} label="Read access" />
          <p>{shared.scope?.range && 'Archive access only · '}{shared.receiving === false ? 'Paused' : shared.scope?.range ? 'Archive reading on' : 'Receiving'}</p>
          {shared.receiving === false && <Button onClick={() => inspect(shared.subscriptionId, false)}>Manage receiving</Button>}
        </>
          : removed ? <p>Choose this source again to grant new access.</p>
          : wasShared ? <p>Previously shared. Current access is unconfirmed.</p> : <>
          {capabilities.get(saved.source.adapterId)?.includes('on-demand') && <p>Archive only · Select dates or remove this source for live access.</p>}
          {!supported && connectors && <p role="alert">Connector unavailable. <Button onClick={retryConnectors}>Retry connectors</Button></p>}
          {!check ? <p role="status">{pending ? 'Waiting for the Host…' : 'Checking saved source…'}</p> : 'error' in check ?
            <p role="alert">{check.error} <Button disabled={!!pending} onClick={() => refresh(n => n + 1)}>Retry source</Button></p> :
            retention && retention !== saved.retention && <p role="alert">
              Retention changed from {levels[saved.retention].toLowerCase()} to {levels[retention].toLowerCase()}.
              <Button disabled={!!pending} onClick={() => show({ ...draft, entries: entries.map(row =>
                row === entry ? { ...row, saved: { ...saved, retention } } : row) })}>Use current retention</Button>
            </p>}
          {!entry.stage && result?.error && <p role="alert">{result.error}</p>}
        </>}
      </li>
    })}</ul>
    {!!confirmed && <p role="status">{confirmed} of {entries.length} grants confirmed for {home.name}. {added} new · {confirmed - added} already shared</p>}
    {complete && subscriptionsToReview.some(row => capabilities.get(row.source.adapterId)?.includes('automation')) &&
      <BatchHooks home={home} sources={subscriptionsToReview} onInspect={inspect} />}
    {!complete && rows.some(row => !row.shared && !row.wasShared) && <>
      <fieldset disabled={!!pending || !!saved.length}>
        <GrantPolicy documents={documents} form={policy} available={available} archiveOnly={archiveOnly} automation={automation}
          edit={next => show({ ...draft, policy: { ...policy, ...(archiveOnly && { history: true }), ...next }, entries: entries.map(entry => entry.result?.item ? entry : { key: entry.key, saved: entry.saved }) })} />
        <p className="context-policy-note">{!documents && 'Each chat keeps its own retention policy. Saved history may include text even when new records contain only metadata.'}
          {hasDocuments && (documents ? 'No document titles or text are shared.' : ' Documents share only the editor and time, regardless of the chat reading level.')}</p>
      </fieldset>
      <div className="context-line context-grant-review">
        <div>
          <p className="context-grant-target"><strong>{home.name}</strong> · {pending
            ? entries.filter(entry => entry.stage).length + ' remaining'
            : ready.length + ' of ' + entries.length + ' sources ready'}</p>
          <GrantLimits documents={documents} read={policy.read} available={available} history={history} />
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
      </div>
    </>}
  </section>
}
