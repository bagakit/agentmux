import { useCallback, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ContextSyncStatus } from '../../ContextSyncStatus'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { SearchInput, Switch, TextInput } from '@agentmux/client-ui/input'
import { supportsPersonalChecks } from '@agentmux/core/context-capabilities'
import type { ContextSource, HumanSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import type { PendingSourceSetup } from '../../../../../shared/source-setup-draft'
import { sourceSetupDraftSession } from '../../../lib/source-setup-draft'
import { api } from '../../../lib/api'
import type { SettingsPaneProps } from '../settings-catalog'
import { useSettingsSave } from '../SettingsSaveBar'
import { grantSelection } from './grantReview'
import { useSourceTimingBatch } from './SourceTimingBatch'
import type { ListedSource } from './source-timing-batch'
import { SourceGuide } from './SourceGuide'
import { SourceAction, SourceHint, SourceHintScope } from './SourceHint'
import { ConversationIdentity, repeatedNames } from './ContextConversation'
import { ConversationAvatar } from '../../human-context/ConversationAvatar'
import { collectionTiming, hasPendingBackfill, sourceKey } from '../../../lib/context-source'
import { CollectionRange, SavedSpan, savedSpanLabel } from './CollectionRange'
import { parseRange, RangeLabel } from './ContextRange'
import { SourceAccount } from './HumanConnectors'
import { HumanConnectorIcon, humanConnectorName, humanConnectorPage, sourceCapabilities } from './HumanConnectorCatalog'
import { SourceMediaArchive } from './SourceMediaArchive'
import { SourceHistory } from './SourceHistory'
import { useContextRead } from './useContextRead'
import { useContextSyncUnavailable } from '../../../lib/context-observation'
import { SourceCheck, checkDetails } from './SourceCheck'
import { useInlinePanel } from './useInlinePanel'
import { forSelected, readSavedSource, readSelected } from './selected-sources'
import {
  AddSource, automaticCheckHelp, ConfirmedSources, PolicyFields, SourcePolicies, retentionTitles, savedReceipt,
  type Policy, type SavedReceipt, type SavedSource, type VerifiedAccount
} from './SourceSetup'

type Receipt = SavedReceipt & { inBatch: boolean; error?: string }

function observedReceipt(receipt: Receipt, current: HumanSource, retention = receipt.retention): Receipt {
  return { ...grantSelection(current), retention, current, inBatch: receipt.inBatch, ...(receipt.existing && { existing: true }) }
}

type Selection = ReturnType<typeof grantSelection>
function selections(rows: readonly Selection[] = []) {
  return new Map(rows.map(item => [sourceKey(item.source), item]))
}

type Check = UserContextResultMap['context.collect']

function PageResult({ received, written }: NonNullable<Check['page']>) {
  return <strong data-collection-page>{!received ? <SourceHint label="No records returned"
    detail="This page was empty. The source may have older records. Check earlier dates where supported." />
    : received + ' received · ' + (written ? written + ' new or updated' : 'No changes')}</strong>
}

function sourceLabel({ displayName, source: { channelId } }: HumanSource) {
  return displayName || (channelId.length > 16 ? channelId.slice(0, 5) + '…' + channelId.slice(-7) : channelId)
}

function SourceCoordinates({ source }: { source: ContextSource }) {
  return <div className="source-coordinates">
    <span>ID <code><bdi>{source.channelId}</bdi></code></span>
    <span>Account <code><bdi>{source.accountId}</bdi></code></span>
  </div>
}

function SourceTitle({ item, distinguish, document }: { item: HumanSource; distinguish: boolean; document: boolean }) {
  const { source, displayName } = item
  const connector = <><HumanConnectorIcon adapterId={source.adapterId} size={14} /><span>{humanConnectorName(source.adapterId)}</span></>
  return <ConversationIdentity source={source} mark={<ConversationAvatar name={displayName} />}
    title={displayName ? <bdi title={displayName}>{displayName}</bdi> : <>
      {document ? 'Document' : 'Conversation'} <bdi className="source-id">{sourceLabel(item)}</bdi>
    </>}>
    {distinguish ? <div className="source-provider">{connector}</div> : <details>
      <summary aria-label={humanConnectorName(source.adapterId)} title={humanConnectorName(source.adapterId)}>{connector}</summary>
      <SourceCoordinates source={source} />
    </details>}
  </ConversationIdentity>
}

function SourceRow({ interrupted, changingTiming, selecting, distinguish, item, receipt, visible, pinned, retain, onGrant, selected, onSelect, onCommitted, onCreated, openAccounts }: {
  interrupted: boolean
  changingTiming: boolean
  selecting: boolean
  distinguish: boolean
  item: ListedSource
  receipt: SavedReceipt | undefined
  selected: boolean
  onCreated(item: SavedSource): void
  openAccounts(): void
  onCommitted(before: ListedSource, after: HumanSource): void
  onSelect(item: HumanSource, selected: boolean): void
  visible: boolean
  pinned: { busy: boolean } | undefined
  retain(item: HumanSource, keep: boolean, busy: boolean): void
  onGrant(item: HumanSource): void
}) {
  const outlet = useRef<HTMLDivElement>(null)
  const [expanded, expand] = useState(false)
  const [check, setCheck] = useState<Check>()
  const { source, enabled, continuous = false, issue, more, range, retention } = item
  // A restored connection only requests a fresh read. The pre-disconnect
  // snapshot is still stale until that read has returned for this exact row.
  const [stale, retire] = useState<ListedSource['checkStatus']>()
  useLayoutEffect(() => {
    if (interrupted) retire(item.checkStatus)
  }, [interrupted, item.checkStatus])
  const [tool, setTool] = useState<'background' | 'account' | 'policy' | 'history' | 'archive' | 'range' | 'cancel'>()
  const backfill = useInlinePanel()
  const [editor, setEditor] = useState<{ name: string; policy: Policy }>()
  const name = editor?.name ?? item.displayName ?? ''
  const policy = editor?.policy ?? { enabled, continuous, retention }
  const renamed = name.trim() !== (item.displayName ?? '')
  const dirty = renamed || policy.enabled !== enabled || policy.continuous !== continuous || policy.retention !== retention
  const invalidName = renamed && (!name.trim() || /[\u0000-\u001f\u007f]/u.test(name))
  const [draft, setDraft] = useState({ from: '', to: '' })
  const requested = parseRange(draft)
  const action = useSettingsSave()
  const [base, setBase] = useState(item.revision)
  const editing = !!editor || tool === 'range' || tool === 'background'
  const changed = editing && item.revision !== base
  const busy = editing || action.saving || tool === 'cancel'
  const keep = busy || !!action.error
  useLayoutEffect(() => {
    if (keep !== !!pinned || pinned && pinned.busy !== busy) retain(item, keep, busy)
  }, [item, keep, busy, pinned, retain])
  // The keyed row stays mounted only for a draft or an outstanding operation. Hidden
  // rows render no account, history or capability readers.
  if (!visible) return null
  // The active disclosure can change without abandoning an unsaved edit.
  function choose(next?: typeof tool) {
    action.resolve()
    if (!editor) {
      setBase(item.revision)
      if (next === 'policy') setEditor({ name: item.displayName ?? '', policy: { enabled, continuous, retention } })
    }
    if (tool === 'policy' && next === tool && !dirty) setEditor(undefined)
    if (!next || next === tool) setTool(editor && tool !== 'policy' ? 'policy' : undefined)
    else setTool(next)
  }
  function discard() {
    action.resolve()
    setEditor(undefined)
    setTool(undefined)
  }
  function advanceDraft(result: HumanSource) {
    if (result.displayName === item.displayName && result.retention === retention &&
      result.enabled === enabled && !!result.continuous === continuous) setBase(result.revision)
  }
  function collect(options: Pick<UserContextParamsMap['context.collect'], 'range' | 'restartWindow'> = {}) {
    if (changed) return
    void action.run(async () => {
      setCheck(undefined)
      const result = await api.userContext.call('context.collect', { source, expectedRevision: item.revision, ...options })
      setCheck(result)
      // A manual check changes progress. Keep an unrelated open editor on the
      // new revision only if its original policy and display name still match.
      if (!editing || options.range) setTool(editor ? 'policy' : undefined)
      if (editing) advanceDraft(result)
      const { page: _, ...status } = result
      onCommitted(item, status)
    })
  }
  function save(next: Policy, cancelRange?: NonNullable<typeof range>) {
    if (changed) return
    void action.run(async () => {
      setCheck(undefined)
      const saved = await api.userContext.call('context.source', { source, ...next, expectedRevision: item.revision,
        ...(tool === 'policy' && renamed && { displayName: name.trim() }), ...(cancelRange && { cancelRange }) })
      onCommitted(item, saved)
      if (cancelRange) advanceDraft(saved)
      else setEditor(undefined)
      setTool(cancelRange && editor ? 'policy' : undefined)
    })
  }
  const { document, onDemand, canBackfill } = sourceCapabilities(source.adapterId, item.capabilities)
  const supportsArchive = item.capabilities?.includes('media-archive')
  const accountPage = humanConnectorPage(source.adapterId)
  const target = item.backgroundSource
  function createBackground() {
    if (!target || changed) return
    void action.run(async () => {
      setCheck(undefined)
      const saved = await api.userContext.call('context.background-source', { source, expectedRevision: base })
      onCreated(saved)
      setTool(editor ? 'policy' : undefined)
    })
  }
  const page = check?.revision === item.revision && !issue ? check.page : undefined
  const pendingRange = hasPendingBackfill(item)
  const mode = collectionTiming(item)
  const scheduled = mode === 'background'
  const timing = mode === 'off' ? 'Paused' : scheduled ? 'Automatic' : 'On demand'
  const automatic = supportsPersonalChecks(item.capabilities)
  const progress = scheduled ? item.checkStatus : undefined
  const unconfirmed = scheduled && !automatic
  const automaticIssue = progress?.issue
  const outdated = interrupted || !!stale && stale === progress
  const timingHelp = mode === 'off' ? 'Personal collection is paused. Saved history and Mote permissions stay in place.'
    : scheduled ? pendingRange && progress ? 'Automatic checks for recent messages run separately from this date backfill.'
      : document ? 'This Host checks the latest edit automatically.'
      : automatic ? automaticCheckHelp : 'Automatic checks are configured. This Host has not confirmed support.'
    : automatic ? 'Choose Automatic to check for updates on this Host without changing what you save.'
    : 'This source reads only when requested.'
  const keepHint = document ? 'Only the latest edit time and editor are collected. Document contents are not saved.'
    : retention === 'metadata' ? 'Keep sender, time, ID and type. To keep text, choose Full message in Edit source before collecting.'
    : !canBackfill ? 'Keep the text of newly collected messages.'
    : 'Keep the text of newly collected messages. Use Backfill dates to collect earlier messages again.'
  const subject = sourceLabel(item) + (distinguish ? ' · ' + source.channelId + ' · ' + source.accountId : '')
  const collectLabel = issue ? 'Retry page' : more ? 'Collect next page' : pendingRange ? 'Resume backfill' : 'Collect now'
  const historyLabel = tool === 'history' ? 'Close history' : 'History'
  const moreLabel = expanded ? 'Less' : selecting ? 'Manage' : 'More'
  const checkHint = pendingRange ? 'Read one page of the pending date range. Regular collection keeps its place.'
    : document ? 'Check the most recent edit. No document text is read.'
    : more ? 'Read the next page for the same period. A page can be empty even when more are available.'
    : 'Read one page from the selected starting point or resume from saved progress.'
  return <SourceHintScope.Provider value={{ name: item.displayName || source.channelId, outlet }}>
    <li data-personal-source={source.channelId} data-selecting={selecting || undefined} data-compact={selecting && !expanded && !tool && !issue && !pendingRange || undefined} data-just-saved={!!receipt || undefined}>
    {receipt && <p role="status" className="source-receipt">
      {receipt.existing ? 'Already saved' : 'Saved source'}
      {receipt.existing ? '. Settings and progress are unchanged.' :
        mode === 'on' && item.collectedAt === null && !issue && (document ? '. Choose Collect now to check the latest edit.' : '. Choose Collect now to read the first page.')}
    </p>}
    <div className="source-overview">
      <div className="source-row-title">
        <input type="checkbox" role="checkbox" aria-label={'Select ' + (item.displayName ? item.displayName + ' · ' : '') + source.channelId + ' · ' + source.accountId}
          checked={selected} onChange={event => onSelect(item, event.target.checked)} />
        <SourceTitle item={item} document={document} distinguish={distinguish} />
      </div>
      <strong className="context-source-state" aria-live="polite" data-enabled={scheduled && automatic && !outdated && (progress ? !automaticIssue : !issue && !pendingRange)}>
        {enabled && (automatic || scheduled) && <Switch checked={scheduled} aria-label={'Automatic collection · ' + subject}
          title={editing ? 'Finish editing this source first.' : scheduled ? 'Switch to on-demand collection' : 'Switch to automatic collection'}
          disabled={editing || tool === 'cancel'} aria-disabled={action.saving || changingTiming || undefined}
          onChange={() => { if (!action.saving && !changingTiming) save({ enabled, continuous: !scheduled, retention }) }} />}
        <SourceAction detail={timingHelp + ' Edit collection timing for this source.'}
          aria-label={'Edit collection timing · ' + timing + ' · ' + subject}
          aria-expanded={tool === 'policy'} disabled={action.saving || changed || changingTiming}
          onClick={() => choose('policy')}>{timing}</SourceAction>
      </strong>
      <p className="source-policy-line"><SourceHint label={document ? 'Latest edit' : retentionTitles[retention]} detail={keepHint} /></p>
      <SourceCheck automatic={scheduled} check={progress} collectedAt={item.collectedAt} interrupted={outdated} />
      <fieldset disabled={action.saving || changed} className="context-actions source-row-actions" data-expanded={expanded || undefined}>
        {enabled && <SourceAction detail={issue ? 'Retry the original check. ' + checkHint : checkHint}
          disabled={changingTiming} icon="action.download" className="source-collect" data-short={issue ? 'Retry' : more ? 'Next' : pendingRange ? 'Resume' : undefined}
          aria-label={collectLabel + ' · ' + subject} data-attention={!!issue || !!pendingRange || undefined} onClick={() => collect()}>
          {collectLabel}
        </SourceAction>}
        <SourceAction icon="object.history" aria-label={historyLabel + ' · ' + subject} detail={tool === 'history' ? 'Close the local history viewer.' : 'Read saved records on this Host without contacting the platform.'}
          aria-expanded={tool === 'history'} onClick={() => choose('history')}>{historyLabel}</SourceAction>
        <SourceAction icon="toolkit.key" aria-label={'Share with Mote… · ' + subject} detail={onDemand
          ? `Share saved history for chosen dates. ${humanConnectorName(source.adapterId)} cannot run live Hooks.`
          : 'Review the Mote, reading level and dates before granting access. Hooks are configured separately.'}
          onClick={() => onGrant(item)}>Share with Mote…</SourceAction>
        <Button className="source-more" aria-label={moreLabel + ' · ' + subject} title={moreLabel} aria-expanded={expanded} onClick={() => expand(!expanded)}>
          <SemanticIcon name="action.more" size={16} aria-hidden="true" /><span>{moreLabel}</span>
        </Button>
      </fieldset>
    </div>
    {distinguish && <SourceCoordinates source={source} />}
    <div className="source-facts" hidden={!expanded && !page && !issue && !automaticIssue && !pendingRange && !unconfirmed && !receipt && !changed}>
      <p data-collection-status role="status" hidden={selecting && !expanded && !issue && !automaticIssue && !page && !more && !pendingRange && !unconfirmed}>
        {page && <><PageResult {...page} /> · </>}
        {unconfirmed && 'Automatic checks unconfirmed · '}
        {scheduled && pendingRange && (progress ? 'Automatic checks run separately from the date backfill · ' : 'Date backfill pending · ')}
        {progress ? checkDetails(progress, outdated)
          : item.collectedAt === null ? 'No successful check yet' : <>Last successful check <time>{new Date(item.collectedAt).toLocaleString()}</time></>}
        {progress && item.collectedAt !== null && (progress.lastSuccessAt == null || item.collectedAt > progress.lastSuccessAt) &&
          <> · Last successful check <time>{new Date(item.collectedAt).toLocaleString()}</time></>}
        {document && ' · Latest edit only'}{more && !progress?.more && ' · More available'}
      </p>
      {item.savedSpan && <details className="saved-coverage">
        <summary>{savedSpanLabel(item.savedSpan, true)}</summary>
        <SavedSpan span={item.savedSpan} />
      </details>}
      {item.savedSpan === null && <SavedSpan span={null} />}
    </div>
    {range && <p hidden={!pendingRange && !expanded}>{pendingRange ? 'Pending' : 'Last'} backfill · <RangeLabel range={range} /></p>}
    {(issue || automaticIssue || tool === 'account') && <div className="source-recovery">
      <div>
        {issue && <p role="alert">{issue}</p>}
        {automaticIssue && automaticIssue !== issue && <p role="alert">Automatic check failed. {automaticIssue}</p>}
      </div>
      {accountPage && <SourceAction detail="Verify the original account without changing this source."
        disabled={action.saving || changed} aria-expanded={tool === 'account'} onClick={() => choose('account')}>
        {tool === 'account' ? 'Close account review' : 'Review account'}
      </SourceAction>}
    </div>}
    {changed && <p role="alert">The saved source changed. Review the current settings above before using this draft.
      <Button onClick={() => { setBase(item.revision); action.resolve() }}>Keep draft on current revision</Button>
      <Button onClick={discard}>Use saved settings</Button>
    </p>}
    <fieldset disabled={action.saving || changed} hidden={!expanded && !tool}>
      <div className="context-actions source-extra" hidden={!expanded}>
        {enabled && issue && more && <SourceAction disabled={changingTiming} detail="Read the same period again from its first page. Keep saved records."
          onClick={() => collect({ restartWindow: true })}>Restart this window</SourceAction>}
        {pendingRange ? <SourceAction disabled={changingTiming} detail="Review before stopping this date range. Saved records and regular progress stay in place."
          aria-expanded={tool === 'cancel'} onClick={() => choose('cancel')}>Stop backfill…</SourceAction> :
          canBackfill && enabled && item.coverage !== 'partial' && <SourceAction disabled={changingTiming} detail="Choose any start and end time or fill the last 7 or 30 days. Read one page at a time. Regular progress is unchanged."
          ref={backfill.trigger} aria-expanded={tool === 'range'} onClick={() => choose('range')}>Backfill dates</SourceAction>}
        {supportsArchive && <SourceAction detail="Manage local copies of original images and videos for this source."
          aria-expanded={tool === 'archive'} onClick={() => choose('archive')}>Media archive</SourceAction>}
        <SourceAction disabled={changingTiming} icon="action.edit" detail="Change the name, collection timing or what gets saved. Review changes before saving."
          aria-expanded={tool === 'policy'} onClick={() => choose('policy')}>Edit source</SourceAction>
        {target && <SourceAction disabled={changingTiming} detail={`Verify ${humanConnectorName(target.adapterId)} for this chat. The new source keeps details only and needs its own sharing permissions.`}
          aria-expanded={tool === 'background'} onClick={() => choose('background')}>Create separate source…</SourceAction>}
        {item.savedSpan === undefined && <SavedSpan span={item.savedSpan} />}
      </div>
      {tool === 'background' && target && <div className="context-detail">
        <h3>Create a separate source for this chat</h3>
        <p>Use <strong>{humanConnectorName(target.adapterId)}</strong> with account <code>{target.accountId}</code> for <code>{target.channelId}</code>.</p>
        <p>A new source collects sender, time, ID and type only. Existing settings stay unchanged. History, sharing and Hooks stay with the original source.</p>
        <div className="context-actions">
          <Button variant="primary" onClick={createBackground}>Verify and create source</Button>
          {humanConnectorPage(target.adapterId) && <Button onClick={openAccounts}>Set up account</Button>}
          <Button onClick={() => choose()}>Cancel</Button>
        </div>
      </div>}
      {tool === 'account' && <div className="context-detail">
        <SourceAccount source={source} />
      </div>}
      {tool === 'policy' && <div className="context-detail">
        <label>Source name
          <TextInput value={name} maxLength={4096} placeholder={source.channelId} onChange={event => setEditor({ name: event.target.value, policy })} />
        </label>
        {invalidName && <p role="alert">Enter a name without control characters.</p>}
        {supportsArchive && retention === 'full' && (policy.retention === 'metadata'
          ? <p role="alert">Saving details only removes archived images and videos for this source. Files you saved separately stay in place.</p>
          : enabled && !policy.enabled && <p>Pausing also turns off media archiving and keeps saved files. Turn archiving back on separately after resuming.</p>)}
        <PolicyFields adapterId={source.adapterId} reported={item.capabilities} value={policy} onChange={policy => setEditor({ name, policy })} />
        <div className="context-actions">
          <Button variant="primary" disabled={changed || invalidName || !dirty} onClick={() => save(policy)}>Save changes</Button>
          <Button onClick={discard}>Cancel</Button>
        </div>
      </div>}
      {tool === 'archive' && supportsArchive && <SourceMediaArchive source={source} available={enabled && retention === 'full'} close={() => choose()} />}
      {tool === 'history' && <SourceHistory source={source} />}
      {canBackfill && tool === 'range' && <div ref={backfill.panel} className="context-detail">
        <h3>Collect a custom date range</h3>
        <p>Choose any start and end time or edit a preset. The first check uses your starting range. When available, choose all history or the last 7 days. Each check reads one page. Regular progress is unchanged.</p>
        <CollectionRange value={draft} onChange={setDraft} />
        <div className="context-actions">
          <Button variant="primary" disabled={changed || !requested} onClick={() => requested && collect({ range: requested })}>Collect date range</Button>
          <Button onClick={() => choose()}>Cancel</Button>
        </div>
      </div>}
      {tool === 'cancel' && range && <div className="context-detail">
        <p>Stop the pending backfill for these dates? Saved messages and the regular collection position will stay in place.</p>
        <div className="context-actions">
          <Button variant="danger" onClick={() => save({ enabled, continuous, retention }, range)}>Stop backfill</Button>
          <Button onClick={() => choose()}>Keep backfill</Button>
        </div>
      </div>}
    </fieldset>
    {action.error && <p role="alert">{action.error}</p>}
    <div className="source-help" ref={outlet} />
    {action.saving && <p role="status">Waiting for the Host…</p>}
    {action.state === 'saved' && expanded && !issue && !check && <p role="status">Updated on this Host.</p>}
    </li>
  </SourceHintScope.Provider>
}

export function HumanSourcesPane({ active, onNavigate, navigationRequest }: SettingsPaneProps) {
  const headerHelp = useRef<HTMLDivElement>(null)
  const [after, move] = useState<ContextSource>()
  const [adding, add] = useState(false)
  // Reuse only a successful selection on this visit. Never retain a token or carry over its policy.
  const [recent, remember] = useState<VerifiedAccount>()
  const [saved, setSaved] = useState(new Map<string, Receipt>())
  const [session] = useState(() => sourceSetupDraftSession(api.ui))
  const { draft, issue } = useSyncExternalStore(session.subscribe, session.get)
  useLayoutEffect(() => { if (active) void session.load() }, [active, session])
  const selected = useMemo(() => selections(draft?.selected), [draft?.selected])
  function setSelected(update: typeof selected | ((current: typeof selected) => typeof selected)) {
    // A page or edit receipt may arrive after other rows were selected.
    const latest = session.get().draft
    const current = latest?.selected === draft?.selected ? selected : selections(latest?.selected)
    const next = typeof update === 'function' ? update(current) : update
    if (next === current) return
    const pending = latest?.adding ?? null
    session.edit(next.size || pending ? { adding: pending, selected: [...next.values()] } : null)
  }
  function edit(adding: PendingSourceSetup | null, flush = false) {
    const current = session.get().draft
    // A late save from a closed editor cannot clear a newer draft.
    if (current?.adding !== draft?.adding || !adding && !current?.adding) return
    const selected = current?.selected ?? []
    session.edit(adding || selected.length ? { adding, selected } : null)
    if (flush) void session.checkpoint().catch(() => { /* the draft owner keeps the failed write for retry */ })
  }
  const [query, filter] = useState('')
  const [expanded, expand] = useState(false)
  // Opening a save receipt leaves the user's other choices alone. Only Change
  // sources makes the reviewed set editable, with a way back to those choices.
  const [previous, restore] = useState<typeof selected>()
  const requested = navigationRequest?.humanSources
  useLayoutEffect(() => {
    if (!active || !requested) return
    const incoming = selections(requested)
    if (incoming.size === selected.size && [...incoming.keys()].every(key => selected.has(key))) return
    if (selected.size) restore(selected)
    setSelected(incoming)
    filter('')
    expand(true)
  }, [requested, active])
  function remove(key: string) {
    const next = new Map(selected)
    next.delete(key)
    setSelected(next)
    if (!next.size) expand(false)
  }
  function select(item: HumanSource, checked: boolean) {
    const key = sourceKey(item.source)
    if (checked) setSelected(new Map(selected).set(key, grantSelection(item)))
    else remove(key)
  }
  function grant() {
    const values = [...selected.values()]
    onNavigate(values.length === 1 ? { section: 'context-access', humanSource: values[0] }
      : { section: 'context-access', humanSources: values })
  }
  const interrupted = useContextSyncUnavailable()
  const { page, error, reload, update } = useContextRead(active, 'context.sources', { includeCheckStatus: true, includeCapabilities: true, acceptCapabilities: ['scheduled-history', 'media-archive'], ...(after && { after }) })
  const listed = new Map(page?.sources.map(item => [sourceKey(item.source), item]))
  const pinned = new Set<string>()
  if (active && (page || error)) for (const [key, entry] of saved) {
    if (!entry.current || !listed.has(key)) pinned.add(key)
  }
  // Refresh labels without silently accepting a different retention policy.
  useLayoutEffect(() => {
    if (!page || !active) return
    setSelected(current => {
      let next = current
      for (const [key, row] of current) {
        const item = listed.get(key) ?? saved.get(key)?.current
        if (!item || row.displayName === item.displayName) continue
        if (next === current) next = new Map(current)
        next.set(key, grantSelection({ ...item, retention: row.retention }))
      }
      return next
    })
  }, [page, active, saved])
  // Edits and collection update the same page used for filtering, even if the row unmounts.
  function committed(before: ListedSource, item: HumanSource, original = before) {
    // A retry can observe a newer revision. Replace only the snapshot present
    // at the click, never an independent change made while awaiting the Host.
    const current = before.capabilities ? { ...item, capabilities: before.capabilities } : item
    const key = sourceKey(item.source)
    update(list => ({ ...list, sources: list.sources.map(row =>
      row.revision === original.revision && sourceKey(row.source) === key ? current : row) }))
    setSaved(previous => {
      const receipt = previous.get(key)
      if (!receipt || receipt.current && receipt.current.revision !== original.revision) return previous
      const retention = before.retention !== item.retention ? item.retention : receipt.retention
      return new Map(previous).set(key, observedReceipt(receipt, current, retention))
    })
    if (before.retention !== item.retention || before.displayName !== item.displayName)
      setSelected(previous => previous.has(key) ? new Map(previous).set(key, grantSelection(item)) : previous)
  }
  function clearReceipts() {
    setSaved(new Map())
  }
  // Retire both the pinned receipt and the old list before reactivating row readers.
  useLayoutEffect(() => {
    if (!active) {
      remember(undefined)
      clearReceipts()
      reload()
    }
  }, [active])
  const [retained, setRetained] = useState(new Map<string, { item: ListedSource; busy: boolean }>())
  const retain = useCallback((item: ListedSource, keep: boolean, busy: boolean) => {
    const key = sourceKey(item.source)
    setRetained(current => {
      if (!keep && !current.has(key)) return current
      const next = new Map(current)
      if (keep) next.set(key, { item, busy })
      else next.delete(key)
      return next
    })
  }, [])
  const timing = useSourceTimingBatch(selected, key => listed.get(key) ?? saved.get(key)?.current,
    key => !!retained.get(key)?.busy, committed)
  const visible = new Map<string, ListedSource>()
  if (active) for (const [key, { current }] of saved) if (current) visible.set(key, current)
  if (active) for (const [key, item] of listed) visible.set(key, item)
  const terms = query.toLowerCase().trim().split(/\s+/u)
  if (query.trim()) for (const [key, { displayName, source }] of visible) {
    const text = [displayName, humanConnectorName(source.adapterId), source.accountId, source.channelId].join(' ').toLowerCase()
    if (!terms.every(word => text.includes(word))) visible.delete(key)
  }
  const selectedHere = [...visible.keys()].filter(key => selected.has(key)).length
  const allVisible = selectedHere === visible.size
  function toggleVisible() {
    setSelected(current => {
      const next = new Map(current)
      for (const [key, row] of visible) {
        if (allVisible) next.delete(key)
        else if (!next.has(key)) next.set(key, grantSelection(row))
      }
      return next
    })
    if (allVisible && selected.size === selectedHere) expand(false)
  }
  const duplicate = repeatedNames(Array.from(visible.values(), sourceLabel))
  const rows = new Map(visible)
  for (const [key, { item }] of retained) if (!visible.has(key)) rows.set(key, item)
  const batch = [...saved.values()].filter(item => item.inBatch)
  const existing = batch.filter(item => item.existing).length
  function created(values: SavedReceipt[], inBatch = false) {
    const entries = values.map(value => ({ ...value, inBatch }))
    if (entries.length) setSaved(previous => {
      const receipts = new Map(previous)
      for (const entry of entries) receipts.set(sourceKey(entry.source), entry)
      return receipts
    })
    reload()
  }
  // A saved row can be pinned outside the current page. Read it by identity
  // on entry and reconnect, then only when that source changes.
  const receipts = useEffectEvent(() => saved)
  const pinnedKeys = JSON.stringify([...pinned])
  useLayoutEffect(() => {
    if (!pinned.size) return
    return readSelected(pinned, true, async (current, changed) => {
      const entries = receipts()
      await forSelected([...(changed ?? pinned)], async key => {
        const entry = entries.get(key)
        if (!entry || !current()) return
        let result: Receipt
        try {
          result = observedReceipt(entry, await readSavedSource(entry.source, current))
        } catch (cause) { result = { ...entry, error: presentError(cause) } }
        if (current()) setSaved(previous => previous.get(key) === entry ? new Map(previous).set(key, result) : previous)
      })
    })
  }, [pinnedKeys])
  function changePage(cursor?: ContextSource) {
    clearReceipts()
    filter('')
    move(cursor)
  }
  return <SourcePolicies><div className="settings-pane-stack context-settings" data-source-directory={!adding || undefined}>
    {issue && <div role="alert">{issue} <Button onClick={() => void session.retry().catch(() => {})}>Retry draft</Button></div>}
    {adding ? <AddSource active={active} edit={edit} pending={draft?.adding ?? null} initialAdapter={navigationRequest?.field} initialAccountId={navigationRequest?.humanAccountId}
      initialFile={navigationRequest?.humanAccountFile} previous={recent}
      cancel={() => { edit(null, true); session.closeEditor(); remember(undefined); add(false) }}
      onSaved={(values, verified) => {
        session.closeEditor()
        remember(verified)
        add(false)
        created(values, true)
      }} /> : null}
    <section hidden={adding} className="personal-sources">
      <ContextSyncStatus />
      <div className="context-line">
        <h3>Personal sources</h3>
        <SourceHintScope.Provider value={{ name: '', outlet: headerHelp }}>
          <div className="context-actions">
            <SourceAction icon="action.refresh" detail="Reload saved sources and check times from this Host without collecting new messages."
              onClick={() => { clearReceipts(); reload() }}>Refresh</SourceAction>
            <Button variant={selected.size || batch.length > 1 ? 'secondary' : 'primary'}
              onClick={() => { filter(''); clearReceipts(); session.openEditor(); add(true) }}>
              <SemanticIcon name="action.add-item" aria-hidden="true" size={14} />{draft?.adding ? 'Resume adding sources' : 'Add source'}
            </Button>
          </div>
        </SourceHintScope.Provider>
      </div>
      <div className="source-help" ref={headerHelp} />
      {!adding && (query || visible.size > 0) && <div className="source-filter">
        <SearchInput aria-label="Filter personal sources" placeholder="Filter by name, ID or account"
          value={query} onValueChange={filter} clearLabel="Clear filter" />
        {!!visible.size && <Button onClick={toggleVisible}>{allVisible ? 'Deselect visible' : 'Select visible'}</Button>}
      </div>}
      {batch.length > 1 && !query.trim() && <div className="context-line context-detail" data-saved-batch>
        <details>
          <summary>{batch.length - existing} new · {existing} already saved</summary>
          <ConfirmedSources receipts={batch} />
        </details>
        <p>Saved for you. No new access granted.</p>
        <Button onClick={() => onNavigate({ section: 'context-access', humanSources: batch.map(grantSelection) })}>
          <SemanticIcon name="toolkit.key" size={14} aria-hidden="true" />Review access for {batch.length} sources
        </Button>
      </div>}
      {batch.map(item => item.error && <p role="alert" key={sourceKey(item.source)}>
        Saved <code>{item.source.channelId}</code>. Could not reload its settings. {item.error}
      </p>)}
      {previous && <div className="context-line">
        <span>Previous selection kept separately.</span>
        <Button onClick={() => { setSelected(previous); restore(undefined); expand(true) }}>Restore previous selection ({previous.size})</Button>
      </div>}
      {selected.size > 0 && <div className="source-grant-actions">
        <div className="context-line">
          <Button aria-expanded={expanded} onClick={() => expand(!expanded)}>Selected sources ({selected.size})</Button>
          {timing.controls}
          <div className="context-actions">
            <Button onClick={() => { expand(false); setSelected(new Map()) }}>Clear selection</Button>
            <Button variant="primary" onClick={grant}><SemanticIcon name="toolkit.key" size={14} aria-hidden="true" />Review access</Button>
          </div>
        </div>
        {selectedHere < selected.size && <p className="source-offpage">
          Includes {selected.size - selectedHere} selected outside this view.
        </p>}
        {expanded && <div className="source-selection__items" role="group" aria-label="Selected sources">
          {[...selected].map(([key, { source, displayName }]) => <button type="button" key={key}
            aria-label={['Remove', displayName, humanConnectorName(source.adapterId), source.accountId, source.channelId].filter(Boolean).join(' ')}
            onClick={() => remove(key)}>
            <span><bdi>{displayName || humanConnectorName(source.adapterId)}</bdi> · <code>{source.channelId}</code>
              <br />{humanConnectorName(source.adapterId)} · <code>{source.accountId}</code></span>
            <SemanticIcon name="action.close" size={13} aria-hidden="true" />
          </button>)}
        </div>}
      </div>}
      {timing.feedback}
      {!active ? null : error ? <p role="alert" className="context-notice">{error}</p> : !page ? <p role="status">Loading personal sources…</p> :
        !visible.size && !adding && <p>{query.trim() ? 'No matching sources on this page.' : after ? 'No more sources.' : 'Add a source from a personal account to get started.'}</p>}
      {!!visible.size && <details className="context-home">
        <summary>What does a check cover?</summary>
        <p>Choose the timing beside a source to change it. {automaticCheckHelp} Checks resume from saved progress. Open More for the last automatic page count and schedule. Saving full messages does not change the schedule.</p>
        <p>With automatic checks and full messages, supported sources also import replies to known threads and cache sender photos from new and saved messages. Photos refresh after 15 days.</p>
        <p>The first check uses your starting range. When available, choose all history or the last 7 days. Each check reads one page. A successful check can return no records. Counts apply to that page only.
          Use Backfill dates for a custom period. The saved span runs from the earliest to the latest saved record, including details-only records and withdrawals. There may be gaps between them.</p>
      </details>}
      {!!visible.size && <div className="source-columns" aria-hidden="true">
        <span>Source</span><span>Auto collect</span><span>Keep</span><span>Check status</span><span>Actions</span>
      </div>}
      <ul>{[...rows].map(([key, item]) =>
        <SourceRow interrupted={interrupted || !!error || !!saved.get(key)?.error} distinguish={duplicate.has(sourceLabel(item))} selecting={selected.size > 0} key={key} item={item} receipt={saved.get(key)} selected={selected.has(key)} onSelect={select} onCommitted={committed} visible={visible.has(key)} pinned={retained.get(key)} retain={retain} changingTiming={!!timing.pending?.has(key)}
          onCreated={value => { filter(''); created([savedReceipt(value)]) }}
          openAccounts={() => {
            const page = item.backgroundSource && humanConnectorPage(item.backgroundSource.adapterId)
            if (page) onNavigate(page)
          }}
          onGrant={value => onNavigate({ section: 'context-access', humanSource: grantSelection(value) })} />)}</ul>
      <div className="context-actions">
        {after && <Button onClick={() => changePage()}>First page</Button>}
        {page?.next && <Button onClick={() => changePage(page.next!)}>Next page</Button>}
      </div>
    </section>
    {!adding && <details className="sources-guide" key={visible.size ? 'list' : 'empty'} open={!visible.size && !query && !!page && !after}>
      <summary>How sources work</summary>
      <SourceGuide />
    </details>}
    <section hidden={adding} className="context-line">
      <div><h3>Sharing with Motes</h3><p>Review existing grants by source or set reading limits for a Mote.</p></div>
      <div className="context-actions">
        <Button onClick={() => onNavigate('context-sharing')}>Sharing Overview</Button>
        <Button onClick={() => onNavigate('context-access')}>Access &amp; Permissions</Button>
      </div>
    </section>
  </div></SourcePolicies>
}
