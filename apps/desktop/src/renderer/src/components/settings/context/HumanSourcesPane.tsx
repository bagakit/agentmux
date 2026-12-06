import { useCallback, useLayoutEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, TextInput } from '@agentmux/client-ui/input'
import type { ContextSource, HumanSource, UserContextParamsMap } from '@agentmux/core'
import { api } from '../../../lib/api'
import type { SettingsPaneProps } from '../settings-catalog'
import { useSettingsSave } from '../SettingsSaveBar'
import { ContextScene } from './ContextScene'
import { ConversationTitle } from './ContextConversation'
import { ContextRange, parseRange, RangeLabel } from './ContextRange'
import { AccountPicker, SourceAccount, useHumanConnectors } from './HumanConnectors'
import { channelHint, ConversationIdHelp, humanConnectorPage, validChannelId } from './HumanConnectorCatalog'
import { ConversationPicker } from './ConversationPicker'
import { SourceHistory } from './SourceHistory'
import { useContextRead } from './useContextRead'

type Policy = Pick<HumanSource, 'enabled' | 'retention' | 'continuous'>
const defaultPolicy: Policy = { enabled: true, continuous: false, retention: 'metadata' }

function PolicyFields({ adapterId, value, onChange }: { adapterId: string; value: Policy; onChange(value: Policy): void }) {
  const { connectors, error, reload } = useHumanConnectors(true)
  const connector = connectors?.find(item => item.adapterId === adapterId)
  const manual = connector?.capabilities.includes('on-demand')
  return <>
    <div className="context-policy">
      <label>Personal collection
        <NativeSelect value={!value.enabled ? 'off' : value.continuous ? 'background' : 'on'}
          onChange={e => onChange({ ...value, enabled: e.target.value !== 'off', continuous: e.target.value === 'background' })}>
          <option value="on">On demand</option>
          {(value.continuous || connector && !manual) && <option value="background">In the background</option>}
          <option value="off">Off</option>
        </NativeSelect>
      </label>
      <label>Keep from new messages
        <NativeSelect value={value.retention} onChange={e => onChange({ ...value, retention: e.target.value as Policy['retention'] })}>
          <option value="metadata">Metadata only</option>
          <option value="full">Full message</option>
        </NativeSelect>
      </label>
    </div>
    {error && <p role="alert">{error} <Button onClick={reload}>Retry connectors</Button></p>}
    {manual && <p>This connector only reads messages when you collect them here or from the CLI.</p>}
    <p>{value.retention === 'metadata'
      ? 'Only sender, time, message ID and type will be saved for new messages.'
      : 'New records can include message text and attachment references.'} Saved history and Mote permissions stay unchanged.</p>
  </>
}

function AddSource({ active, initialAdapter, initialAccountId, initialFile, onSaved, cancel }: {
  active: boolean; initialAdapter: string | undefined; initialAccountId: string | undefined; initialFile: true | undefined; onSaved(value: HumanSource & { existing?: true }): void; cancel(): void
}) {
  const [account, setAccount] = useState<Omit<ContextSource, 'channelId'>>()
  const [chat, setChat] = useState('')
  const [policy, setPolicy] = useState(defaultPolicy)
  const action = useSettingsSave()
  function resetAccount() {
    setAccount(undefined)
    setChat('')
    setPolicy(defaultPolicy)
    action.resolve()
  }
  const channelId = chat.trim()
  const valid = account && validChannelId(account.adapterId, channelId)
  return <fieldset disabled={action.saving} className="context-detail">
    <div className="context-line"><h3>Add a conversation</h3><Button onClick={cancel}>Cancel</Button></div>
    <AccountPicker active={active} initialAdapter={initialAdapter} initialAccountId={initialAccountId} initialFile={initialFile} initialAccount={account?.accountId} onReset={resetAccount}
      onVerified={(adapterId, accountId) => setAccount({ adapterId, accountId })} />
    {account && <>
      {active && <ConversationPicker account={account} channelId={channelId}
        onSelect={id => { setChat(id); action.resolve() }} />}
      <label>Conversation ID · choose above or enter manually
        <TextInput spellCheck={false} value={chat} placeholder={channelHint(account.adapterId)}
          onChange={e => { setChat(e.target.value); action.resolve() }} />
      </label>
      {channelId && !valid && <p role="alert">Enter a conversation ID like {channelHint(account.adapterId)}.</p>}
      <ConversationIdHelp adapterId={account.adapterId} />
      <PolicyFields adapterId={account.adapterId} value={policy} onChange={value => { setPolicy(value); action.resolve() }} />
      <div className="context-line">
        <p>Existing conversations keep their settings and collection progress.</p>
        <Button variant="primary" disabled={!valid} onClick={() => void action.run(async () => {
          onSaved(await api.userContext.call('context.source', { source: { ...account, channelId }, createOnly: true, ...policy }))
        })}>{action.saving ? 'Saving…' : 'Save source'}</Button>
      </div>
    </>}
    {action.error && <p role="alert">{action.error}</p>}
  </fieldset>
}

function sourceKey({ source }: HumanSource) {
  return JSON.stringify([source.adapterId, source.accountId, source.channelId])
}

function SourceRow({ initial, visible, pinned, retain }: { initial: HumanSource; visible: boolean; pinned: boolean; retain(item: HumanSource, keep: boolean): void }) {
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
  return <li data-personal-source={source.channelId}>
    <div className="context-line">
      <ConversationTitle source={source} />
      <strong className="context-source-state" data-enabled={enabled}>{!enabled ? 'Off' : continuous ? 'Background' : 'On demand'}</strong>
    </div>
    <p>Account <code>{source.accountId}</code> · {retention === 'full' ? 'Full messages' : 'Metadata only'}</p>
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
  const [saved, setSaved] = useState<HumanSource & { existing?: true }>()
  const { page, error, reload } = useContextRead(active, 'context.sources', after ? { after } : {})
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
  if (active && page) {
    if (saved?.existing) visible.set(sourceKey(saved), saved)
    for (const item of page.sources) visible.set(sourceKey(item), item)
  }
  const rows = new Map(visible)
  for (const [key, item] of retained) if (!visible.has(key)) rows.set(key, item)
  function changePage(cursor?: ContextSource) {
    setSaved(undefined)
    move(cursor)
  }
  return <div className="settings-pane-stack context-settings">
    <ContextScene scene="sources" />
    <section>
      <div className="context-line">
        <h3>Personal sources</h3>
        <div className="context-actions">
          <Button onClick={() => { setSaved(undefined); reload() }}>Refresh</Button>
          {!adding && <Button variant="primary" onClick={() => { setSaved(undefined); add(true) }}>Add source</Button>}
        </div>
      </div>
      {adding && <AddSource active={active} initialAdapter={navigationRequest?.field} initialAccountId={navigationRequest?.humanAccountId} initialFile={navigationRequest?.humanAccountFile} cancel={() => add(false)}
        onSaved={value => { setSaved(value); add(false); reload() }} />}
      {saved?.existing ? <p role="status">Already saved. No changes made to <code>{saved.source.channelId}</code> for <code>{saved.source.accountId}</code>. Review the original settings before editing.</p> : saved && <p role="status">Saved <code>{saved.source.channelId}</code> for <code>{saved.source.accountId}</code>.</p>}
      {!active ? null : error ? <p role="alert" className="context-notice">{error}</p> : !page ? <p role="status">Loading personal sources…</p> :
        !visible.size && !adding && <p>{after ? 'No more sources.' : 'Add a conversation from a personal account to get started.'}</p>}
      <ul>{[...rows].map(([key, item]) =>
        <SourceRow key={key} initial={item} visible={visible.has(key)} pinned={retained.has(key)} retain={retain} />)}</ul>
      <div className="context-actions">
        {after && <Button onClick={() => changePage()}>First page</Button>}
        {page?.next && <Button onClick={() => changePage(page.next!)}>Next page</Button>}
      </div>
    </section>
    <section className="context-line">
      <div><h3>Sharing with Motes</h3><p>Review existing grants by conversation or set reading limits for a Mote.</p></div>
      <div className="context-actions">
        <Button onClick={() => onNavigate('context-sharing')}>Sharing Overview</Button>
        <Button onClick={() => onNavigate('context-access')}>Access &amp; Permissions</Button>
      </div>
    </section>
  </div>
}
