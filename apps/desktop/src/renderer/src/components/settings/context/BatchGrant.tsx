import { useLayoutEffect, useMemo, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextSubscription, HumanSource } from '@agentmux/core'
import { BatchHooks } from '../automation/BatchHooks'
import { acceptRetention, grantSelection, useGrantWaiters, type GrantWrites } from './grantReview'
import { forSelected, readSavedSource } from './selected-sources'
import { GrantEffect, GrantLimits, GrantPolicy, ReadingScope, SourceRetention } from './GrantControls'
import { grantDecision, levels } from './grantPolicy'
import { grantRequest, subscribe } from './grantRequest'
import { ConversationTitle, repeatedNames } from './ContextConversation'
import { humanConnectorName, larkDocument } from './HumanConnectorCatalog'
import { parseRange, RangeLabel } from './ContextRange'
import type { useHumanConnectors } from './HumanConnectors'
import type { Home } from './LocalMotePane'
import { useExistingGrants } from './useExistingGrants'
import {
  remember, restore, startBatch,
  type BatchDrafts, type Draft, type SavedSelection
} from './batchGrantState'

type Check = { current: HumanSource } | { error: string }

export function BatchGrant({ home, selection, drafts, writes, previouslyShared, revisionKey, connectors, subscriptions, inventoryError, paginated, retryConnectors, reload, change, close, inspect }: {
  home: Home & { id: string }
  selection: readonly SavedSelection[]
  drafts: BatchDrafts
  writes: GrantWrites
  previouslyShared: Set<string>
  revisionKey: number
  connectors: ReturnType<typeof useHumanConnectors>['connectors']
  subscriptions: ContextSubscription[] | undefined
  inventoryError: string | undefined
  paginated: boolean
  retryConnectors(): void
  reload(): void
  change(): void
  close(): void
  inspect(subscriptionId: string, receiving: boolean): void
}) {
  const [{ key, draft: initial }] = useState(() => restore(drafts, home.id, selection, previouslyShared))
  const [draft, show] = useState<Draft>(initial)
  const { entries, pending, seen } = draft
  const [checks, update] = useState(new Map<string, Check>())
  const [revision, refresh] = useState(0)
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
    const decision = grantDecision(access(key), seen.has(key), fresh ? result?.item : undefined)
    const { action, shared, removed, issue } = decision
    const granted = shared && entry.request?.input.subscriptionId === shared.subscriptionId
    const supported = capabilities.has(saved.source.adapterId)
    const editing = !waiting.has(key) && action !== 'manage' && action !== 'reselect'
    const eligible = editing && !stage && supported && item?.retention === saved.retention
    const operation = eligible && (action === 'grant' || action === 'verify') ? action : undefined
    const status = removed ? 'No longer shared'
      : waiting.has(key) ? 'Another request is in progress'
      : stage === 'sending' ? 'Granting…' : stage === 'queued' ? 'Queued'
      : issue ? 'Access unknown' : action === 'wait' || action === 'reselect' ? 'Checking access…'
      : result?.error ? 'Retry needed' : operation === 'grant' ? 'Ready' : ''
    const name = item ? item.displayName : saved.displayName
    return { ...decision, name, entry, check, item, granted, supported, operation, status, editing }
  })
  const duplicate = repeatedNames(rows.map(row => row.name || row.entry.saved.source.channelId))
  // Editors only apply to unsent sources. A retry shows the submitted limits
  // and never borrows the live editor's dates or delivery choice.
  const remaining = rows.filter(row => row.editing).map(row => row.entry)
  const unsent = remaining.filter(entry => !entry.request)
  const retryOnly = !unsent.length
  const scopeEntries = retryOnly ? remaining : unsent
  const policy = retryOnly ? remaining[0]?.request?.policy ?? draft.policy : draft.policy
  const samePolicy = !retryOnly || remaining.every(entry => entry.request?.policy === policy)
  const documents = scopeEntries.every(({ saved }) => saved.source.adapterId === larkDocument.id)
  const hasDocuments = scopeEntries.some(({ saved }) => saved.source.adapterId === larkDocument.id)
  const archiveOnly = scopeEntries.some(({ saved }) => capabilities.get(saved.source.adapterId)?.includes('on-demand'))
  const automation = scopeEntries.some(({ saved }) => capabilities.get(saved.source.adapterId)?.includes('automation'))
  const available = scopeEntries.some(({ saved }) => capabilities.has(saved.source.adapterId))
  const history = policy.history || (!retryOnly && archiveOnly)
  const range = retryOnly ? remaining[0]?.request?.input.scope?.range : history ? parseRange(policy.draft) : undefined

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
    // Refresh once at settlement, even after changing editor. A remounted
    // Home replaces the original page callback while the batch is running.
    pending.reload = reload
    pending.listeners.add(show)
    show(pending.current)
    return () => { pending.listeners.delete(show) }
  }, [pending])

  useLayoutEffect(() => {
    for (const row of rows) if (row.shared) seen.add(row.entry.key)
  }, [rows, seen])
  const ready = rows.filter(row => row.operation === 'grant')
  const unchecked = rows.filter(row => row.operation === 'verify')
  const actions = [
    { label: 'Retry', items: ready.filter(row => row.entry.request) },
    { label: 'Grant access to', items: ready.filter(row => !row.entry.request) },
    { label: 'Retry with Host for', items: unchecked.filter(row => row.entry.request) },
    { label: 'Check and grant via Host for', items: unchecked.filter(row => !row.entry.request) }
  ].filter(action => action.items.length)
  const confirmed = rows.filter(row => row.shared).length
  const added = rows.filter(row => row.granted).length
  const complete = confirmed === entries.length && !pending
  const automationRows = rows.filter(({ shared }) => shared && !shared.scope?.range && capabilities.get(shared.source.adapterId)?.includes('automation'))
  const enabledCount = automationRows.filter(({ shared }) => shared?.receiving !== false).length
  const subscriptionsToReview = rows.flatMap(({ shared, name }) => shared
    ? [{ subscriptionId: shared.subscriptionId, source: shared.source, displayName: name }] : [])
  const showPolicy = !complete && remaining.length > 0

  // A complete selection can include grants that predate this visit.
  useLayoutEffect(() => {
    if (complete) drafts.delete(key)
  }, [complete, drafts, key])

  function submit(items: typeof rows) {
    if (drafts.get(key)?.pending) return
    const limits = { ...draft.policy, history }
    const selected = items.map(({ entry }) => {
      const { source, retention } = entry.saved
      const request = entry.request
        ? { ...entry.request, input: { ...entry.request.input, expectedRetention: retention } }
        : { input: grantRequest(home.target, source, crypto.randomUUID(), limits, retention), policy: limits }
      return { ...entry, request }
    })
    if (!writes.reserve(home.id, selected.map(entry => entry.key))) return
    show(startBatch(drafts, key, draft, selected, subscriptions, reload, (input, entryKey) =>
      subscribe(input).finally(() => writes.finish(home.id, entryKey))))
  }

  function sourceLabel(row: typeof rows[number]) {
    const { source } = row.entry.saved
    const name = row.name || source.channelId
    return <><bdi>{name}</bdi>{duplicate.has(name) && <>
      {' · '}{humanConnectorName(source.adapterId)} · <code>{source.channelId}</code> · <code>{source.accountId}</code>
    </>}</>
  }

  function action({ label, items }: typeof actions[number], index: number) {
    const first = items[0]!
    const retry = !!first.entry.request
    return <div key={label} className="grant-operation">
      {items.length === 1 ? <strong>Only {sourceLabel(first)}</strong> : <details className="grant-explanation">
        <summary>Review {items.length} sources</summary>
        {items.map(row => <p key={row.entry.key}>{sourceLabel(row)}</p>)}
      </details>}
      <Button variant={index === 0 ? 'primary' : 'secondary'} disabled={!retry && history && !range} onClick={() => submit(items)}>
        {label} {items.length} {items.length === 1 ? 'source' : 'sources'}
      </Button>
    </div>
  }

  function group(label: string, items: typeof rows) {
    if (!items.length) return null
    return <section className="grant-group" aria-label={label}>
      <h4>{label} · {items.length}</h4>
      <ul>{items.map(({ name, entry, check, item, granted, shared, supported, operation, status, removed, issue, action }) => {
        const { key, saved, result } = entry
        const retention = item?.retention
        return <li key={key}>
          <div className="context-line">
            <ConversationTitle source={saved.source} displayName={name} distinguish={duplicate.has(name || saved.source.channelId)} />
            {shared && <div className="context-actions grant-delivery">
              <strong>{shared.scope?.range && 'Archive access only · '}{shared.receiving === false ? 'Paused' : shared.scope?.range ? 'Archive reading on' : 'Receiving'}</strong>
              {shared.receiving === false && <Button onClick={() => inspect(shared.subscriptionId, false)}>Manage receiving</Button>}
            </div>}
            {status && !shared && <strong className="context-source-state" data-enabled={operation === 'grant'}>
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
            : removed ? <p>{result?.revoked && <>{result.error} </>}Choose this source again to grant new access.</p>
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
            {entry.request && !entry.stage && (!retryOnly || !samePolicy) && <p>
              Retry keeps {saved.source.adapterId === larkDocument.id ? 'Editor and time only' : levels[entry.request.policy.read]} · <GrantEffect receiving={entry.request.policy.receiving} history={entry.request.policy.history} />
              {entry.request.input.scope?.range && <> · <RangeLabel range={entry.request.input.scope.range} /></>}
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
    {group('New access', rows.filter(row => row.operation === 'grant' || row.entry.stage))}
    {group('Verify with Host', unchecked)}
    {group('Needs review', rows.filter(row => !row.operation && !row.entry.stage && !row.shared))}
    {showPolicy && samePolicy &&
      <fieldset className="grant-policy" disabled={!!pending || retryOnly}>
        {retryOnly ? <p>Retry keeps the original limits.</p> : remaining.length > unsent.length && <p>These settings apply only to new requests.</p>}
        <GrantPolicy documents={documents} form={policy} available={available} archiveOnly={archiveOnly} automation={automation}
          edit={next => show({ ...draft, policy: { ...policy, history, ...next } })} />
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
          <strong><bdi>{home.name}</bdi></strong>
          {samePolicy ? <p className="grant-effect">
            {!retryOnly && remaining.length > unsent.length && 'New only · '}
            {documents ? 'Editor and time only' : levels[policy.read]}{hasDocuments && !documents && ' · Documents share editor and time only'} · <GrantEffect receiving={policy.receiving} history={history} />
            {range && <> · <RangeLabel range={range} /></>}
          </p> : <p>Retry keeps each source’s original limits.</p>}
          {pending && <p role="status">{entries.filter(entry => entry.stage).length} remaining</p>}
        </div>
        <div className="context-actions">
          {pending ? <Button disabled>Granting…</Button> : <>
            {!actions.length && <Button disabled>Grant read access</Button>}
            {actions.map(action)}
          </>}
        </div>
      </div>}
  </section>
}
