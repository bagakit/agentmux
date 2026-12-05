import { useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect, TextInput } from '@agentmux/client-ui/input'
import type { ContextSource, HumanSource, UserContextParamsMap } from '@agentmux/core'
import { api } from '../../../lib/api'
import type { SettingsPaneProps } from '../settings-catalog'
import { useSettingsSave } from '../SettingsSaveBar'
import { ContextScene } from './ContextScene'
import { ConversationTitle } from './ContextConversation'
import { ContextRange, parseRange, RangeLabel } from './ContextRange'
import { AccountPicker, channelHint, ConversationIdHelp, humanConnectorPage, validChannelId } from './HumanConnectors'
import { SourceHistory } from './SourceHistory'
import { useContextRead } from './useContextRead'

type Policy = Pick<HumanSource, 'enabled' | 'retention' | 'continuous'>
const defaultPolicy: Policy = { enabled: true, continuous: false, retention: 'metadata' }

function PolicyFields({ value, onChange }: { value: Policy; onChange(value: Policy): void }) {
  return <>
    <div className="context-policy">
      <label>Personal collection
        <NativeSelect value={!value.enabled ? 'off' : value.continuous ? 'background' : 'on'}
          onChange={e => onChange({ ...value, enabled: e.target.value !== 'off', continuous: e.target.value === 'background' })}>
          <option value="on">On demand</option>
          <option value="background">In the background</option>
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
    <p>{value.retention === 'metadata'
      ? 'Personal history, shared chats and hooks will save only metadata for new messages.'
      : 'New records can include message text and attachment references.'} Saved history and Mote permissions stay unchanged.</p>
  </>
}

function ConversationPicker({ account, channelId, onSelect }: {
  account: Omit<ContextSource, 'channelId'>; channelId: string; onSelect(id: string): void
}) {
  const [open, setOpen] = useState(false)
  const [after, setAfter] = useState<string>()
  const { page, error, reload } = useContextRead(open, 'context.discover', { ...account, ...(after && { after }) })
  if (!open) return <div><Button onClick={() => setOpen(true)}>Browse conversations</Button></div>
  const issue = error || (page && (page.accountId !== account.accountId || page.adapterId !== account.adapterId)
    ? 'Account changed. Check the account again.' : '')
  return <>
    {issue ? <div className="context-line"><p role="alert">{issue}</p><Button onClick={reload}>Retry</Button></div> :
      !page ? <p role="status">Loading conversations…</p> :
        !page.conversations.length ? <p>No conversations on this page.</p> :
          <label>Conversations
            <NativeSelect aria-label="Conversations" value={channelId} onChange={e => onSelect(e.target.value)}>
              <option value="">Choose a conversation</option>
              {page.conversations.map(({ channelId: id, name }) =>
                <option key={id} value={id}>{name ? name + ' · ' + id : id}</option>)}
            </NativeSelect>
          </label>}
    <div className="context-actions">
      {after && <Button onClick={() => setAfter(undefined)}>First conversations</Button>}
      {!issue && page?.next && <Button onClick={() => setAfter(page.next!)}>Next conversations</Button>}
      <Button onClick={() => { setOpen(false); setAfter(undefined) }}>Close list</Button>
    </div>
  </>
}

function AddSource({ active, initialAdapter, onSaved, cancel }: {
  active: boolean; initialAdapter: string | undefined; onSaved(value: HumanSource): void; cancel(): void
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
    <div className="context-line"><h3>Add or update a conversation</h3><Button onClick={cancel}>Cancel</Button></div>
    <AccountPicker active={active} initialAdapter={initialAdapter} onReset={resetAccount}
      onVerified={(adapterId, accountId) => setAccount({ adapterId, accountId })} />
    {account && <>
      {active && <ConversationPicker account={account} channelId={channelId}
        onSelect={id => { setChat(id); action.resolve() }} />}
      <label>Conversation ID
        <TextInput spellCheck={false} value={chat} placeholder={channelHint(account.adapterId)}
          onChange={e => { setChat(e.target.value); action.resolve() }} />
      </label>
      {channelId && !valid && <p role="alert">Enter a conversation ID like {channelHint(account.adapterId)}.</p>}
      <ConversationIdHelp adapterId={account.adapterId} />
      <PolicyFields value={policy} onChange={value => { setPolicy(value); action.resolve() }} />
      <div className="context-line">
        <p>Saving replaces this conversation’s settings.</p>
        <Button variant="primary" disabled={!valid} onClick={() => void action.run(async () => {
          onSaved(await api.userContext.call('context.source', { source: { ...account, channelId }, ...policy }))
        })}>{action.saving ? 'Saving…' : 'Save source'}</Button>
      </div>
    </>}
    {action.error && <p role="alert">{action.error}</p>}
  </fieldset>
}

function SourceRow({ initial, onNavigate }: { initial: HumanSource; onNavigate: SettingsPaneProps['onNavigate'] }) {
  const [item, update] = useState(initial)
  const { source, enabled, continuous = false, issue, more, range, retention } = item
  const [tool, setTool] = useState<'policy' | 'history' | 'range' | 'cancel'>()
  const [policy, setPolicy] = useState<Policy>({ enabled, continuous, retention })
  const [draft, setDraft] = useState({ from: '', to: '' })
  const requested = parseRange(draft)
  const action = useSettingsSave()
  function choose(next?: typeof tool) {
    action.resolve()
    setPolicy({ enabled, continuous, retention })
    setTool(tool === next ? undefined : next)
  }
  function collect(options: Pick<UserContextParamsMap['context.collect'], 'range' | 'restartWindow'> = {}) {
    void action.run(async () => {
      const result = await api.userContext.call('context.collect', { source, expectedRevision: item.revision, ...options })
      setTool(undefined)
      update(result)
    })
  }
  function save(next: Policy, cancelRange?: NonNullable<typeof range>) {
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
    <fieldset disabled={action.saving}>
      <div className="context-actions">
        {enabled && <Button variant="primary" onClick={() => collect()}>
          {issue ? 'Retry page' : more ? 'Collect next page' : pendingRange ? 'Resume backfill' : 'Collect now'}
        </Button>}
        {issue && accountPage && <Button onClick={() => onNavigate(accountPage)}>Review account</Button>}
        {enabled && issue && more && <Button onClick={() => collect({ restartWindow: true })}>Restart this window</Button>}
        {pendingRange ? <Button aria-expanded={tool === 'cancel'} onClick={() => choose('cancel')}>Stop backfill…</Button> :
          enabled && item.coverage !== 'partial' && <Button aria-expanded={tool === 'range'} onClick={() => choose('range')}>Backfill dates</Button>}
        <Button aria-expanded={tool === 'history'} onClick={() => choose('history')}>{tool === 'history' ? 'Close history' : 'History'}</Button>
        <Button aria-expanded={tool === 'policy'} onClick={() => choose('policy')}>Edit source</Button>
      </div>
      {tool === 'policy' && <div className="context-detail">
        <PolicyFields value={policy} onChange={setPolicy} />
        <div className="context-actions">
          <Button variant="primary" disabled={policy.enabled === enabled && policy.continuous === continuous && policy.retention === retention} onClick={() => save(policy)}>Save changes</Button>
          <Button onClick={() => choose()}>Cancel</Button>
        </div>
      </div>}
      {tool === 'history' && <SourceHistory source={source} />}
      {tool === 'range' && <div className="context-detail">
        <h3>Collect an earlier period</h3>
        <p>Read one page for these dates. Regular collection keeps its place.</p>
        <ContextRange value={draft} onChange={setDraft} />
        <div className="context-actions">
          <Button variant="primary" disabled={!requested} onClick={() => requested && collect({ range: requested })}>Collect date range</Button>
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
  const [saved, setSaved] = useState<HumanSource>()
  const { page, error, reload } = useContextRead(active, 'context.sources', after ? { after } : {})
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
      {adding && <AddSource active={active} initialAdapter={navigationRequest?.field} cancel={() => add(false)}
        onSaved={value => { setSaved(value); add(false); reload() }} />}
      {saved && <p role="status">Saved <code>{saved.source.channelId}</code> for <code>{saved.source.accountId}</code>.</p>}
      {!active ? null : error ? <p role="alert">{error}</p> : !page ? <p role="status">Loading personal sources…</p> :
        !page.sources.length ? !adding && <p>{after ? 'No more sources.' : 'Add a conversation from a personal account to get started.'}</p> :
          <ul>{page.sources.map(item => <SourceRow key={JSON.stringify(item.source)} initial={item} onNavigate={onNavigate} />)}</ul>}
      <div className="context-actions">
        {after && <Button onClick={() => move(undefined)}>First page</Button>}
        {page?.next && <Button onClick={() => move(page.next!)}>Next page</Button>}
      </div>
    </section>
    <section className="context-line">
      <div><h3>Share a conversation</h3><p>Manage what each Mote can read, independently of personal collection.</p></div>
      <Button onClick={() => onNavigate('context-access')}>Access &amp; Permissions</Button>
    </section>
  </div>
}
