import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { TextInput } from '@agentmux/client-ui/input'
import { describeError, presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextCapability, UserContextResultMap } from '@agentmux/core'
import { api } from '../../../lib/api'
import { ConnectorInstanceList, ConnectorTypeGrid, type ConnectorInstance } from '../ConnectorDirectory'
import type { SettingsPaneProps } from '../settings-catalog'
import { ContextScene } from './ContextScene'
import './HumanConnectors.css'
import { useContextRead } from './useContextRead'
import { HumanConnectorIcon, platform, platforms, lark, slack, type Platform, TokenSetup, SetupHelp, tokenVariable } from './HumanPlatforms'

type Account = UserContextResultMap['context.account']
type Inventory = UserContextResultMap['context.accounts']
type Selection = { adapter: Platform; accountId?: string; file?: boolean }
type AccountEvents = {
  initialAccount?: string | undefined
  onVerified(adapterId: string, accountId: string): void
  onReset(): void
}

function icon({ id }: Platform) {
  return ({ size = 20 }: { size?: number | undefined }) => <HumanConnectorIcon adapterId={id} size={size} />
}

/** Keep failures local to one platform. Listing never verifies a credential. */
export function HumanDirectory({ active, open }: { active: boolean; open(value: Selection): void }) {
  const [revision, refresh] = useState(0)
  const [results, setResults] = useState<Record<string, Inventory | string>>({})
  useEffect(() => {
    if (!active) return
    let current = true
    setResults({})
    for (const adapter of platforms) {
      const update = (result: Inventory | string) => {
        if (current) setResults(saved => ({ ...saved, [adapter.id]: result }))
      }
      void api.userContext.call('context.accounts', { adapterId: adapter.id }).then(update, cause => update(presentError(cause)))
    }
    return () => { current = false }
  }, [active, revision])
  const rows: ConnectorInstance[] = []
  for (const adapter of platforms) {
    const result = results[adapter.id]
    if (!result || typeof result === 'string') continue
    const common = { icon: icon(adapter), keywords: adapter.id }
    for (const accountId of result.accountIds)
      rows.push({ ...common, id: adapter.id + ':' + accountId, title: accountId, description: adapter.name,
        status: 'Saved', onOpen: () => open({ adapter, accountId }) })
    if (result.hasDefault || result.custom)
      rows.push({ ...common, id: adapter.id + ':file', title: adapter.name, description: result.custom ? 'Custom token file' : 'Default token file',
        status: 'File', onOpen: () => open({ adapter, file: true }) })
  }
  const loading = Object.keys(results).length < platforms.length
  return <div className="context-account-picker">
    <div className="context-line">
      <h3>Personal accounts on this Host</h3>
      <Button onClick={() => refresh(n => n + 1)}>Refresh accounts</Button>
    </div>
    <ConnectorInstanceList items={rows} />
    {loading && <p role="status">Loading accounts…</p>}
    {platforms.map(({ id, name }) => typeof results[id] === 'string' && <p key={id} role="alert">{name} · {results[id]}</p>)}
    {!rows.length && !loading && Object.values(results).every(item => typeof item !== 'string') &&
      <p>No saved accounts or token files on this Host.</p>}
    <h3>Connect an account</h3>
    <p>Verification checks your identity without reading messages or granting access to a Mote.</p>
    <ConnectorTypeGrid items={platforms.map(adapter => {
      const result = results[adapter.id]
      const custom = typeof result !== 'string' && result?.custom
      return { id: adapter.page, title: adapter.name, icon: icon(adapter), keywords: adapter.id,
        description: custom ? 'Check custom file' : adapter.id === 'feishu' ? 'Feishu user account' : 'Personal workspace account',
        onOpen: () => open(custom ? { adapter, file: true } : { adapter }) }
    })} />
  </div>
}

type EditorProps = Partial<AccountEvents> & { selection: Selection; active: boolean; original?: Account; openSources?(accountId?: string): void }
function AccountEditor({ selection, active, onReset, onVerified, original, openSources, initialAccount }: EditorProps) {
  const { adapter, file } = selection
  const [managed, bind] = useState(selection.accountId)
  const [verified, setVerified] = useState<Account | undefined>(() => initialAccount ? { adapterId: adapter.id, accountId: initialAccount } : undefined)
  const { page, error, reload } = useContextRead(active && !verified, 'context.accounts', { adapterId: adapter.id })
  const accountId = managed ?? (original && page?.accountIds.includes(original.accountId) ? original.accountId : undefined)
  const [failure, setFailure] = useState<ReturnType<typeof describeError>>()
  const [pending, setPending] = useState(false)
  const [updating, setUpdating] = useState(false)
  const token = useRef<HTMLInputElement>(null)
  const generation = useRef(0)
  useLayoutEffect(() => {
    if (!active) setPending(false)
    return () => { generation.current++ }
  }, [active])

  async function check(save: boolean) {
    const credential = save ? token.current?.value.trim() : undefined
    if (save && !credential) {
      token.current?.focus()
      setFailure(describeError(new Error('Enter a personal user token to connect.')))
      return
    }
    if (token.current) token.current.value = ''
    const request = ++generation.current
    onReset?.()
    setPending(true)
    setVerified(undefined)
    setFailure(undefined)
    const identity = { adapterId: adapter.id, ...(accountId && { accountId }) }
    try {
      const account = credential ? await api.userContext.configureAccount({
        ...identity, token: credential, ...(original && !accountId && { expectedAccountId: original.accountId })
      }) :
        await api.userContext.call('context.account', original ? { ...identity, accountId: original.accountId } : identity)
      if (request !== generation.current) return
      if (original && original.accountId !== account.accountId) {
        setFailure(describeError(new Error('This account differs from the source. Choose the original account and try again.')))
        return
      }
      if (save) bind(account.accountId)
      setVerified(account)
      setUpdating(false)
      onVerified?.(account.adapterId, account.accountId)
    } catch (cause) {
      if (request === generation.current) setFailure(describeError(cause))
    } finally {
      if (request === generation.current) setPending(false)
    }
  }

  if (!page && !verified && !error) return <p role="status">Loading accounts…</p>
  const custom = page?.custom || failure?.detail === tokenVariable(adapter)
  const editing = !verified && !custom && (updating || !file && !accountId)
  const showFile = file || custom || page?.hasDefault && !accountId
  const checkButton = <Button onClick={() => check(false)} disabled={!active || pending}
    variant={verified || editing ? 'secondary' : 'primary'}>{pending ? 'Checking…' : editing ? 'Check token file' : verified || failure ? 'Check again' : 'Check account'}</Button>
  return <div className="context-account-picker" data-account-editor={adapter.id}>
    <div className="context-line">
      <div>
        <h3><HumanConnectorIcon adapterId={adapter.id} />Personal {adapter.name} account</h3>
        {verified ? <p role="status">Verified user <code>{verified.accountId}</code></p> :
          <p>{accountId ? <code>{accountId}</code> : 'Verify your identity without reading any conversations.'}</p>}
      </div>
      {verified && <div className="context-actions">
        {checkButton}
        {openSources && <Button variant="primary" onClick={() => openSources(accountId)}>Open Sources</Button>}
      </div>}
    </div>
    {failure && <p role="alert">{failure.message}</p>}
    {!verified && <>
      {error && <div className="context-line"><p role="alert">{error}</p><Button onClick={reload}>Refresh accounts</Button></div>}
      {custom && <TokenSetup adapter={adapter} source={tokenVariable(adapter)} />}
      {!editing && <div className="context-actions">
        {checkButton}
        {!custom && <Button onClick={() => setUpdating(true)}>{accountId ? 'Update token' : 'Connect with a token'}</Button>}
      </div>}
      {editing && active && <>
        <label>Personal user token
          <TextInput ref={token} type="password" aria-label="Personal user token" autoComplete="off" spellCheck={false}
            disabled={pending} placeholder={adapter.token} />
        </label>
        <div className="human-token-note">
          <p>Only tokens verified by {adapter.name} are saved privately on this Host. No Mote gets access.</p>
          <SetupHelp title="How do I get a personal token?" text={adapter.tokenHelp} guide={adapter.tokenGuide} />
        </div>
        <div className="context-actions">
          <Button variant="primary" onClick={() => check(true)} disabled={pending}>
            {pending ? 'Verifying…' : accountId ? 'Verify and update' : 'Verify and connect'}
          </Button>
          {updating && <Button disabled={pending} onClick={() => { setUpdating(false); setFailure(undefined) }}>Cancel update</Button>}
          {showFile && !updating && checkButton}
        </div>
      </>}
      {!custom && !accountId && <details className="human-setup-help">
        <summary>Use a token file</summary>
        <TokenSetup adapter={adapter} source={failure?.detail} />
        {!showFile && checkButton}
      </details>}
    </>}
  </div>
}

export function SourceAccount({ source }: { source: Account }) {
  const adapter = platform(source.adapterId)
  return adapter && <AccountEditor selection={{ adapter }} original={source} active />
}

export function AccountPicker({ initialAdapter, initialAccountId, ...props }: AccountEvents & {
  active: boolean; initialAdapter?: string | undefined; initialAccountId?: string | undefined
}) {
  const [selected, select] = useState<Selection | undefined>(() => {
    const adapter = platform(initialAdapter ?? '')
    if (adapter) return { adapter, ...(initialAccountId && { accountId: initialAccountId }) }
  })
  const [lastTarget, acknowledge] = useState(initialAdapter)
  useLayoutEffect(() => { if (!props.active) acknowledge(undefined) }, [props.active])
  const requested = initialAdapter !== lastTarget && initialAdapter !== selected?.adapter.id ? platform(initialAdapter ?? '') : undefined
  return selected ? <div className="context-account-picker">
    <div><Button onClick={() => { props.onReset(); acknowledge(initialAdapter); select(undefined) }}>Change account</Button></div>
    {requested && <p role="status">Your {selected.adapter.name} draft is still open. Choose Change account to switch to {requested.name}.</p>}
    <AccountEditor selection={selected} {...props} />
  </div> : <HumanDirectory active={props.active} open={value => { acknowledge(initialAdapter); select(value) }} />
}

export function HumanConnectorsPane({ active, onNavigate }: SettingsPaneProps) {
  return <div className="settings-pane-stack context-settings">
    <section><HumanDirectory active={active} open={({ adapter, accountId, file }) =>
      onNavigate({ section: adapter.page, field: file ? 'file' : undefined, humanAccountId: accountId })} /></section>
  </div>
}

export function useHumanConnectors(active: boolean) {
  const { page, error, reload } = useContextRead(active, 'context.connectors', {})
  return { connectors: page?.connectors.filter(item => item.identity === 'human') ?? null, error: error ?? '', reload }
}

const labels: Record<ContextCapability, string> = {
  account: 'Account check', discover: 'Browse conversations', history: 'History', range: 'Date range', edits: 'Edits', deletions: 'Deletions',
  send: 'Send with approval', automation: 'Automation events',
  ingress: 'Incoming messages', publish: 'Publishing', rooms: 'Rooms', api: 'API'
}

function HumanConnectorPane({ adapter, active, onNavigate, navigationRequest }: SettingsPaneProps & { adapter: Platform }) {
  const { connectors, error, reload } = useHumanConnectors(active)
  if (!active) return null
  const managed = navigationRequest?.humanAccountId
  const capabilities = connectors?.find(item => item.adapterId === adapter.id)?.capabilities
  return <div className="settings-pane-stack context-settings" data-human-connector={adapter.id}>
    <ContextScene scene="account" />
    <section>
      <AccountEditor key={managed ?? navigationRequest?.field ?? 'new'} active={active} selection={{ adapter,
        ...(navigationRequest?.field === 'file' && { file: true }), ...(managed && { accountId: managed }) }}
        openSources={humanAccountId => onNavigate({ section: 'context-sources', field: adapter.id, humanAccountId })} />
    </section>
    <section>
      <h3>Connector capabilities</h3>
      {error ? <div className="context-line">
        <p role="alert">{error}</p>
        <Button onClick={reload}>Retry</Button>
      </div> : capabilities?.length ? <>
        <p>{capabilities.includes('send') ? 'Each message needs your approval before sending.' : 'This connector is read-only.'} Actual access depends on your account permissions.</p>
        <ul className="human-capabilities" aria-label="Connector capabilities">
          {capabilities.map(capability => <li key={capability}>{labels[capability]}</li>)}
        </ul>
      </> : <p role="status">{connectors ? 'No capabilities reported for this personal connector.' : 'Loading capabilities…'}</p>}
    </section>
  </div>
}

export function HumanLarkPane(props: SettingsPaneProps) { return <HumanConnectorPane {...props} adapter={lark} /> }
export function HumanSlackPane(props: SettingsPaneProps) { return <HumanConnectorPane {...props} adapter={slack} /> }
