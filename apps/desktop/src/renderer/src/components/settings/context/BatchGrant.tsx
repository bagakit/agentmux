import { useLayoutEffect, useMemo, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextSubscription, HumanSource } from '@agentmux/core'
import { BatchHooks } from '../automation/BatchHooks'
import { acceptRetention, grantSelection, type GrantWrites } from './grantReview'
import { forSelected, readSavedSource, readSelected } from './selected-sources'
import { deliveryStatus, GrantAction, GrantEffect, GrantLimits, GrantPolicy, grantSubject, ReadingScope, SourceRetention } from './GrantControls'
import { grantDecision, levels } from './grantPolicy'
import { grantRequest } from './grantRequest'
import { conversationLabel, ConversationTitle, repeatedNames } from './ContextConversation'
import { humanConnectorName, sourceCapabilities } from './HumanConnectorCatalog'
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
  previouslyShared: Map<string, Set<string>>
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
  const access = useExistingGrants(home, sources, subscriptions, paginated, inventoryError)
  const capabilities = new Map(connectors?.map(item => [item.adapterId, item.capabilities]))
  const isDocument = (id: string) => sourceCapabilities(id, capabilities.get(id)).document
  const rows = entries.map(entry => {
    const { key, saved, result, stage } = entry
    const check = checks.get(key)
    const item = check && 'current' in check ? check.current : undefined
    // A receipt can supersede the pre-submit page, never a later observation.
    const fresh = pending && subscriptions && pending.startedWith === subscriptions && pending.submitted.has(key)
    const decision = grantDecision(access(key), seen.has(key), fresh ? result?.item : undefined)
    const { action, shared, removed, issue } = decision
    const granted = shared && entry.request?.input.subscriptionId === shared.subscriptionId
    const supported = capabilities.has(saved.source.adapterId)
    const waiting = !stage && writes.pending(home.id, key)
    const editing = !waiting && action !== 'manage' && action !== 'reselect'
    const eligible = editing && !stage && supported && item?.retention === saved.retention
    const operation = eligible && (action === 'grant' || action === 'verify') ? action : undefined
    const status = removed ? 'No longer shared'
      : waiting ? 'Another request is in progress'
      : stage === 'sending' ? 'Granting…' : stage === 'queued' ? 'Queued'
      : issue ? 'Access unknown' : action === 'wait' || action === 'reselect' ? 'Checking access…'
      : result?.error ? 'Retry needed' : operation === 'grant' ? 'Ready' : ''
    const name = item ? item.displayName : saved.displayName
    return { ...decision, waiting, name, entry, check, item, granted, supported, operation, status, editing }
  })
  const duplicate = repeatedNames(rows.map(row => conversationLabel(row.entry.saved.source, row.name)))
  // Editors only apply to unsent sources. A retry shows the submitted limits
  // and never borrows the live editor's dates or delivery choice.
  const remaining = rows.filter(row => row.editing).map(row => row.entry)
  const unsent = remaining.filter(entry => !entry.request)
  const retryOnly = !unsent.length
  const scopeEntries = retryOnly ? remaining : unsent
  const policy = retryOnly ? remaining[0]?.request?.policy ?? draft.policy : draft.policy
  const samePolicy = !retryOnly || remaining.every(entry => entry.request?.policy === policy)
  const documents = scopeEntries.every(({ saved }) => isDocument(saved.source.adapterId))
  const hasDocuments = scopeEntries.some(({ saved }) => isDocument(saved.source.adapterId))
  const archiveOnly = scopeEntries.some(({ saved }) => capabilities.get(saved.source.adapterId)?.includes('on-demand'))
  const automation = scopeEntries.some(({ saved }) => capabilities.get(saved.source.adapterId)?.includes('automation'))
  const available = scopeEntries.some(({ saved }) => capabilities.has(saved.source.adapterId))
  const history = policy.history || (!retryOnly && archiveOnly)
  const range = retryOnly ? remaining[0]?.request?.input.scope?.range : history ? parseRange(policy.draft) : undefined

  useLayoutEffect(() => {
    previouslyShared.set(key, seen)
    if (!pending) remember(drafts, key, draft)
  }, [draft, drafts, key, pending, previouslyShared, seen])

  // Review the specific sources again on entry or after a failed grant. Never reuse a prior Home's observation.
  useLayoutEffect(() => {
    if (pending) return
    update(new Map())
    const selected = new Set(entries.map(entry => entry.key))
    return readSelected(selected, false, (current, changed) =>
      forSelected(changed ? entries.filter(entry => changed.has(entry.key)) : entries, async ({ key, saved }) => {
        if (!current()) return
        let check: Check
        try {
          check = { current: await readSavedSource(saved.source) }
        } catch (cause) { check = { error: presentError(cause) } }
        if (current()) update(previous => new Map(previous).set(key, check))
      }))
  }, [revision, revisionKey, pending])

  useLayoutEffect(() => {
    if (!pending) return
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
      const policy = entry.request?.policy ?? limits
      const input = grantRequest(home.target, source, policy, retention, capabilities.get(source.adapterId)!, entry.request?.input)
      return { ...entry, request: { input, policy } }
    })
    if (!writes.reserve(home.id, selected.map(entry => entry.key))) return
    show(startBatch(drafts, key, draft, selected, subscriptions, writes, home.id))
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
      <ul>{items.map(({ name, entry, waiting, check, item, granted, shared, supported, operation, status, removed, issue, action }) => {
        const { key, saved, result } = entry
        const retention = item?.retention
        const distinguish = duplicate.has(conversationLabel(saved.source, name))
        const subject = grantSubject(saved.source, name, distinguish)
        return <li key={key}>
          <div className="context-line">
            <ConversationTitle source={saved.source} displayName={name} distinguish={distinguish} />
            {shared && <div className="context-actions grant-delivery">
              <strong>{deliveryStatus(shared)}</strong>
              {shared.receiving === false && <GrantAction subject={subject} onClick={() => inspect(shared.subscriptionId, false)}>
                {shared.scope?.range ? 'Review archive access' : 'Manage receiving'}
              </GrantAction>}
            </div>}
            {status && !shared && <strong className="context-source-state" data-enabled={operation === 'grant'}>
              {status}
            </strong>}
          </div>
          {item && <SourceRetention item={item} document={isDocument(saved.source.adapterId)} />}
          {entry.stage === 'sending' && (shared || removed) && <p>Waiting for receipt from this request.</p>}
          {issue && <p role="alert">{issue}</p>}
          {shared ? <>
            {entry.request && !granted && <p role="alert">Existing access was kept. The requested settings were not applied.</p>}
            <ReadingScope item={shared} document={isDocument(saved.source.adapterId)} label="Read access" />
          </>
            : waiting ? <p>Access will refresh when it finishes.</p>
            : removed ? <p>{result?.revoked && <>{result.error} </>}Choose this source again to grant new access.</p>
            : action === 'reselect' ? <p>Previously shared. Current access is unconfirmed.</p> : <>
            {capabilities.get(saved.source.adapterId)?.includes('on-demand') && <p>Archive only · Select dates or remove this source for live access.</p>}
            {!supported && connectors && <p role="alert">Connector unavailable. <GrantAction subject={subject} onClick={retryConnectors}>Retry connectors</GrantAction></p>}
            {!check ? <p role="status">{pending ? 'Waiting for the Host…' : 'Checking saved source…'}</p> : 'error' in check ?
              <p role="alert">{check.error} <GrantAction subject={subject} disabled={!!pending} onClick={() => refresh(n => n + 1)}>Retry source</GrantAction></p> :
              retention && retention !== saved.retention && <p className="context-actions" role="alert">
                Retention changed from {levels[saved.retention].toLowerCase()} to {levels[retention].toLowerCase()}.
                <GrantAction subject={subject} disabled={!!pending} onClick={() => {
                  if (!item) return
                  acceptRetention(item)
                  show({ ...draft, entries: entries.map(row => row === entry ? { ...row, saved: grantSelection(item) } : row) })
                }}>Use current retention</GrantAction>
              </p>}
            {entry.request && !entry.stage && (!retryOnly || !samePolicy) && <p>
              Retry keeps {isDocument(saved.source.adapterId) ? 'Editor and time only' : levels[entry.request.policy.read]} · <GrantEffect receiving={entry.request.policy.receiving} history={entry.request.policy.history} />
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
      ? <p>{enabledCount} {enabledCount === 1 ? 'source is' : 'sources are'} receiving and can be checked for hooks.</p>
      : <p>Turn on receiving for a source to set up hooks.</p>)}
    <BatchHooks home={home} selectionKey={key} sources={complete && enabledCount ? subscriptionsToReview : []} onInspect={inspect} />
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
