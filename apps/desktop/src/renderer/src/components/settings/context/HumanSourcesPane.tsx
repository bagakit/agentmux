import { useCallback, useLayoutEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { ContextSource, HumanSource, UserContextParamsMap } from '@agentmux/core'
import { api } from '../../../lib/api'
import type { SettingsPaneProps } from '../settings-catalog'
import { useSettingsSave } from '../SettingsSaveBar'
import { ContextScene } from './ContextScene'
import { ConversationTitle } from './ContextConversation'
import { ContextRange, parseRange, RangeLabel } from './ContextRange'
import { SourceAccount } from './HumanConnectors'
import { humanConnectorPage } from './HumanConnectorCatalog'
import { SourceHistory } from './SourceHistory'
import { useContextRead } from './useContextRead'
import { AddSource, PolicyFields, SourcePolicies, retentionTitles, type Policy } from './SourceSetup'

function sourceKey({ source }: HumanSource) {
  return JSON.stringify([source.adapterId, source.accountId, source.channelId])
}

type Saved = HumanSource & { existing?: true; name?: string }

function SourceRow({ initial, receipt, visible, pinned, retain, onGrant }: {
  initial: HumanSource
  receipt: Saved | undefined
  visible: boolean
  pinned: boolean
  retain(item: HumanSource, keep: boolean): void
  onGrant(item: HumanSource): void
}) {
  const [item, update] = useState(initial)
  const { source, enabled, continuous = false, issue, more, range, retention } = item
  const [tool, setTool] = useState<'account' | 'policy' | 'history' | 'range' | 'cancel'>()
  const [policy, setPolicy] = useState<Policy>({ enabled, continuous, retention })
  const [draft, setDraft] = useState({ from: '', to: '' })
  const requested = parseRange(draft)
  const action = useSettingsSave()
  const [observed, setObserved] = useState(initial)
  const [base, setBase] = useState(initial.revision)
  const editing = tool === 'policy' || tool === 'range'
  const changed = editing && item.revision !== base
  const keep = editing || action.saving || !!action.error
  useLayoutEffect(() => {
    if (visible && keep !== pinned) retain(item, keep)
  }, [visible, item, keep, pinned, retain])
  // The keyed row stays mounted only for a draft or an outstanding operation. Hidden
  // rows render no account, history or capability readers.
  if (!visible) return null
  if (observed !== initial) {
    setObserved(initial)
    if (!action.saving) update(initial)
  }
  function choose(next?: typeof tool) {
    action.resolve()
    setBase(item.revision)
    setPolicy({ enabled, continuous, retention })
    setTool(tool === next ? undefined : next)
  }
  function collect(options: Pick<UserContextParamsMap['context.collect'], 'range' | 'restartWindow'> = {}) {
    if (changed) return
    void action.run(async () => {
      const result = await api.userContext.call('context.collect', { source, expectedRevision: item.revision, ...options })
      setTool(undefined)
      update(result)
    })
  }
  function save(next: Policy, cancelRange?: NonNullable<typeof range>) {
    if (changed) return
    void action.run(async () => {
      update(await api.userContext.call('context.source', { source, ...next, expectedRevision: item.revision, ...(cancelRange && { cancelRange }) }))
      setTool(undefined)
    })
  }
  const accountPage = humanConnectorPage(source.adapterId)
  const pendingRange = range && item.coverage === 'partial'
  return <li data-personal-source={source.channelId} data-just-saved={!!receipt || undefined}>
    {receipt && <p role="status" className="source-receipt">
      {receipt.existing ? 'Already saved' : 'Saved source'}{receipt.name && <> · <strong dir="auto">{receipt.name}</strong></>}
      {receipt.existing ? '. Settings and progress are unchanged.' :
        enabled && !continuous && item.collectedAt === null && !issue && '. Choose Collect now to read the last 24 hours.'}
    </p>}
    <div className="context-line">
      <ConversationTitle source={source} />
      <strong className="context-source-state" data-enabled={enabled}>{!enabled ? 'Off' : continuous ? 'Background' : 'On demand'}</strong>
    </div>
    <p>Account <code>{source.accountId}</code> · {retentionTitles[retention]}</p>
    <p>{item.collectedAt === null ? 'No confirmed collection' : 'Last collected ' + new Date(item.collectedAt).toLocaleString()}
      {' · '}{item.coverage === 'partial' ? 'Partial coverage' : 'Coverage unconfirmed'}{more && ' · More available'}</p>
    {range && <p>{pendingRange ? 'Pending' : 'Last'} backfill · <RangeLabel range={range} /></p>}
    {issue && <p role="alert">{issue}</p>}
    {changed && <p role="alert">The saved source changed. Review the current settings above before using this draft.
      <Button onClick={() => { setBase(item.revision); action.resolve() }}>Keep draft on current revision</Button>
      <Button onClick={() => choose()}>Use saved settings</Button>
    </p>}
    <fieldset disabled={action.saving || changed}>
      <div className="context-actions">
        {enabled && <Button variant="primary" onClick={() => collect()}>
          {issue ? 'Retry page' : more ? 'Collect next page' : pendingRange ? 'Resume backfill' : 'Collect now'}
        </Button>}
        {issue && accountPage && <Button aria-expanded={tool === 'account'} onClick={() => choose('account')}>Review account</Button>}
        {enabled && issue && more && <Button onClick={() => collect({ restartWindow: true })}>Restart this window</Button>}
        {pendingRange ? <Button aria-expanded={tool === 'cancel'} onClick={() => choose('cancel')}>Stop backfill…</Button> :
          enabled && item.coverage !== 'partial' && <Button aria-expanded={tool === 'range'} onClick={() => choose('range')}>Backfill dates</Button>}
        <Button aria-expanded={tool === 'history'} onClick={() => choose('history')}>{tool === 'history' ? 'Close history' : 'History'}</Button>
        <Button aria-expanded={tool === 'policy'} onClick={() => choose('policy')}>Edit source</Button>
        <Button onClick={() => onGrant(item)}>Grant this source to a Mote</Button>
      </div>
      {tool === 'account' && <div className="context-detail">
        <SourceAccount source={source} />
      </div>}
      {tool === 'policy' && <div className="context-detail">
        <PolicyFields adapterId={source.adapterId} value={policy} onChange={setPolicy} />
        <div className="context-actions">
          <Button variant="primary" disabled={changed || policy.enabled === enabled && policy.continuous === continuous && policy.retention === retention} onClick={() => save(policy)}>Save changes</Button>
          <Button onClick={() => choose()}>Cancel</Button>
        </div>
      </div>}
      {tool === 'history' && <SourceHistory source={source} />}
      {tool === 'range' && <div className="context-detail">
        <h3>Collect an earlier period</h3>
        <p>Read one page for these dates. Regular collection keeps its place.</p>
        <ContextRange value={draft} onChange={setDraft} />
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
    {action.saving && <p role="status">Waiting for the Host…</p>}
    {action.state === 'saved' && !issue && <p role="status">Updated on this Host.</p>}
  </li>
}

export function HumanSourcesPane({ active, onNavigate, navigationRequest }: SettingsPaneProps) {
  const [after, move] = useState<ContextSource>()
  const [adding, add] = useState(false)
  const [saved, setSaved] = useState<Saved>()
  const { page, error, reload } = useContextRead(active, 'context.sources', after ? { after } : {})
  // Retire both the pinned receipt and the old list before reactivating row readers.
  useLayoutEffect(() => {
    if (!active) {
      setSaved(undefined)
      reload()
    }
  }, [active])
  const [retained, setRetained] = useState(new Map<string, HumanSource>())
  const retain = useCallback((item: HumanSource, keep: boolean) => {
    const key = sourceKey(item)
    setRetained(current => {
      if (keep ? current.get(key) === item : !current.has(key)) return current
      const next = new Map(current)
      if (keep) next.set(key, item)
      else next.delete(key)
      return next
    })
  }, [])
  const visible = new Map<string, HumanSource>()
  if (active && saved) visible.set(sourceKey(saved), saved)
  if (active && page) for (const item of page.sources) visible.set(sourceKey(item), item)
  const rows = new Map(visible)
  for (const [key, item] of retained) if (!visible.has(key)) rows.set(key, item)
  function changePage(cursor?: ContextSource) {
    setSaved(undefined)
    move(cursor)
  }
  return <SourcePolicies><div className="settings-pane-stack context-settings">
    {adding ? <AddSource active={active} initialAdapter={navigationRequest?.field} initialAccountId={navigationRequest?.humanAccountId}
      initialFile={navigationRequest?.humanAccountFile} cancel={() => add(false)}
      onSaved={(value, name) => { setSaved(value && name ? { ...value, name } : value); add(false); reload() }} /> : <ContextScene scene="sources" />}
    <section hidden={adding}>
      <div className="context-line">
        <h3>Personal sources</h3>
        <div className="context-actions">
          <Button onClick={() => { setSaved(undefined); reload() }}>Refresh</Button>
          <Button variant="primary" onClick={() => { setSaved(undefined); add(true) }}>Add source</Button>
        </div>
      </div>
      {!active ? null : error ? <p role="alert" className="context-notice">{error}</p> : !page ? <p role="status">Loading personal sources…</p> :
        !visible.size && !adding && <p>{after ? 'No more sources.' : 'Add a conversation from a personal account to get started.'}</p>}
      <ul>{[...rows].map(([key, item]) =>
        <SourceRow key={key} initial={item} receipt={saved && key === sourceKey(saved) ? saved : undefined} visible={visible.has(key)} pinned={retained.has(key)} retain={retain}
          onGrant={value => onNavigate({ section: 'context-access', humanSource: { source: value.source, retention: value.retention } })} />)}</ul>
      <div className="context-actions">
        {after && <Button onClick={() => changePage()}>First page</Button>}
        {page?.next && <Button onClick={() => changePage(page.next!)}>Next page</Button>}
      </div>
    </section>
    <section hidden={adding} className="context-line">
      <div><h3>Sharing with Motes</h3><p>Review existing grants by conversation or set reading limits for a Mote.</p></div>
      <div className="context-actions">
        <Button onClick={() => onNavigate('context-sharing')}>Sharing Overview</Button>
        <Button onClick={() => onNavigate('context-access')}>Access &amp; Permissions</Button>
      </div>
    </section>
  </div></SourcePolicies>
}
