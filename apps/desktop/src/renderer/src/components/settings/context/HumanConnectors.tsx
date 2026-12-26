import { useEffect, useLayoutEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { AccountEditor, type Selection, type AccountEvents } from './AccountEditor'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextCapability, UserContextResultMap } from '@agentmux/core'
import { api } from '../../../lib/api'
import { ConnectorInstanceList, ConnectorTypeGrid, type ConnectorInstance } from '../ConnectorDirectory'
import type { SettingsPaneProps } from '../settings-catalog'
import { ContextScene } from './ContextScene'
import './HumanConnectors.css'
import { useContextRead } from './useContextRead'
import { HumanConnectorIcon, humanAccountAdapter, humanAdapter, humanAdapters, type HumanAdapter } from './HumanConnectorCatalog'

type Account = UserContextResultMap['context.account']
type Inventory = UserContextResultMap['context.accounts']

function icon({ id }: HumanAdapter) {
  return ({ size = 20 }: { size?: number | undefined }) => <HumanConnectorIcon adapterId={id} size={size} />
}

/** Keep failures local to one connector. Listing never verifies a credential. */
export function HumanDirectory({ active, open }: { active: boolean; open(value: Selection): void }) {
  const [revision, refresh] = useState(0)
  const [results, setResults] = useState<Record<string, Inventory | string>>({})
  useEffect(() => {
    if (!active) return
    let current = true
    setResults({})
    for (const adapter of humanAdapters) {
      const update = (result: Inventory | string) => {
        if (current) setResults(saved => ({ ...saved, [adapter.id]: result }))
      }
      void api.userContext.call('context.accounts', { adapterId: adapter.id }).then(update, cause => update(presentError(cause).trim() || 'The Host did not confirm the saved accounts.'))
    }
    return () => { current = false }
  }, [active, revision])
  const rows: ConnectorInstance[] = []
  const issues = new Map<string, string[]>()
  for (const adapter of humanAdapters) {
    const result = results[adapter.id]
    if (typeof result === 'string') {
      // Local CLI discovery is optional. Its tile keeps the setup path available.
      if (adapter.mode !== 'CLI') issues.set(result, [...(issues.get(result) ?? []), adapter.name])
      continue
    }
    if (!result) continue
    if (result.unconfirmed) {
      const message = 'Some saved accounts could not be read. Refresh to check them again.'
      issues.set(message, [...(issues.get(message) ?? []), adapter.name])
    }
    const common = { icon: icon(adapter), keywords: adapter.id }
    for (const accountId of result.accountIds)
      rows.push({ ...common, id: adapter.id + ':' + accountId, title: adapter.mode === 'CLI' ? adapter.name : accountId,
        description: adapter.mode === 'CLI' ? accountId : adapter.name, status: adapter.mode === 'CLI' ? 'Profile' : 'Saved', onOpen: () => open({ adapter, accountId, inventory: result }) })
    if (adapter.mode === 'API' && (result.hasDefault || result.custom))
      rows.push({ ...common, id: adapter.id + ':file', title: adapter.name, description: result.custom ? 'Custom token file' : 'Default token file',
        status: 'File', onOpen: () => open({ adapter, file: true, inventory: result }) })
  }
  const waiting = humanAdapters.filter(adapter => !results[adapter.id])
  const loading = waiting.length > 0
  return <div className="context-account-picker">
    <div className="context-line">
      <h3>Personal accounts on this Host</h3>
      <Button onClick={() => refresh(n => n + 1)}>Refresh accounts</Button>
    </div>
    <ConnectorInstanceList items={rows} />
    {loading && <p role="status">Looking for accounts on this Host · {waiting.map(adapter => adapter.name).join(', ')}</p>}
    {Array.from(issues, ([message, names]) => <div key={message} role="alert" className="context-notice">
      <strong>{names.join(' · ')}</strong>
      <p>{message}</p>
    </div>)}
    {!rows.length && !loading && !issues.size && humanAdapters.some(adapter => adapter.mode === 'CLI' && typeof results[adapter.id] === 'string') &&
      <p role="status">No saved API accounts or token files found. CLI profiles could not be confirmed. Refresh accounts or check local setup.</p>}
    {!rows.length && !loading && Object.values(results).every(item => typeof item !== 'string') &&
      <p>No saved accounts or token files on this Host.</p>}
    <div className="context-account-picker__platforms">
      <h3>Connect an account</h3>
      <p>Verification checks your identity without reading messages or granting access to a Mote.</p>
    </div>
    <ConnectorTypeGrid items={humanAdapters.map(adapter => {
      const result = results[adapter.id]
      const inventory = typeof result !== 'string' ? result : undefined
      return { id: adapter.page, title: adapter.name, icon: icon(adapter), keywords: adapter.id,
        description: adapter.mode === 'CLI' && typeof result === 'string' ? 'Check local setup' :
          inventory?.custom ? 'Check custom file' : adapter.description,
        onOpen: () => open({ adapter, ...(inventory && { inventory }), ...(inventory?.custom && { file: true }) }) }
    })} />
  </div>
}

export function SourceAccount({ source }: { source: Account }) {
  const adapter = humanAccountAdapter(source.adapterId)
  return adapter && <AccountEditor selection={{ adapter }} original={{ adapterId: adapter.id, accountId: source.accountId }} active />
}

function accountSelection(adapter: HumanAdapter, accountId: string, fromFile: boolean): Selection {
  return fromFile ? { adapter, file: true, expectedFileAccount: accountId } : { adapter, accountId }
}

export function AccountPicker({ initialAdapter, initialAccountId, initialFile, ...props }: AccountEvents & {
  active: boolean; initialAdapter?: string | undefined; initialAccountId?: string | undefined; initialFile?: true | undefined
}) {
  function initialSelection(): Selection | undefined {
    const adapter = humanAdapter(initialAdapter ?? '')
    // A verified draft seeds this editor only on mount. Only a navigation target can request a switch.
    const accountId = initialAccountId ?? props.initialAccount
    if (adapter) return accountId ? accountSelection(adapter, accountId, !!initialFile) : { adapter }
  }
  const [selected, select] = useState(initialSelection)
  const target = initialAdapter && JSON.stringify([initialAdapter,initialAccountId,initialFile])
  const [lastTarget, acknowledge] = useState(target)
  useLayoutEffect(() => { if (!props.active) acknowledge(undefined) }, [props.active])
  const different = initialAdapter !== selected?.adapter.id ||
    initialAccountId && (!!initialFile !== !!selected?.file || initialAccountId !== (props.initialAccount ?? selected?.accountId ?? selected?.expectedFileAccount))
  const requested = target !== lastTarget && different ? humanAdapter(initialAdapter ?? '') : undefined
  // The directory can stay mounted while the person verifies a file or profile elsewhere.
  // Never replace an open editor or treat a navigation request as verification.
  if (props.active && requested && initialAccountId && !selected && !props.initialAccount) {
    acknowledge(target)
    select(initialSelection())
  }
  const changeAccount = () => { props.onReset('change'); acknowledge(target); select(undefined) }
  return selected ? <div className="context-account-picker">
    {requested && <p role="status">Your {selected.adapter.name} draft is still open. Choose Change account to switch to {requested.name}{initialAccountId && <> <code>{initialAccountId}</code></>}.</p>}
    <AccountEditor selection={selected} changeAccount={changeAccount} {...props}
      onVerified={(adapterId, accountId, fromFile) => {
        // Recheck this exact account or file even if the directory changes.
        select(accountSelection(selected.adapter, accountId, fromFile))
        props.onVerified(adapterId, accountId, fromFile)
      }} />
  </div> : <HumanDirectory active={props.active} open={value => { acknowledge(target); select(value) }} />
}

export function HumanConnectorsPane({ active, onNavigate }: SettingsPaneProps) {
  return <div className="settings-pane-stack context-settings">
    <section><HumanDirectory active={active} open={({ adapter, accountId, file }) =>
      onNavigate({ section: adapter.page, field: file ? 'file' : undefined, humanAccountId: accountId })} /></section>
  </div>
}

export const creationCapabilities: ContextCapability[] = ['scheduled-history', 'all-history']

export function useHumanConnectors(active: boolean, acceptCapabilities?: ContextCapability[]) {
  const { page, error, reload } = useContextRead(active, 'context.connectors', acceptCapabilities ? { acceptCapabilities } : {})
  return { connectors: page?.connectors.filter(item => item.identity === 'human') ?? null, error: error ?? '', reload }
}

const labels: Record<ContextCapability, string> = {
  account: 'Account check', discover: 'Browse conversations', 'search-groups': 'Search joined groups', 'search-direct': 'Find existing direct chats', history: 'History', 'topic-history': 'Topic history', 'message-reactions': 'Read message reactions', range: 'Date range', edits: 'Detect edits', deletions: 'Detect deletions',
  'on-demand': 'Share saved history by date only', 'scheduled-history': 'Automatic personal checks',
  'media-archive': 'Archive original images and videos', 'all-history': 'Import all available history', send: 'Send with approval', automation: 'Automation events', document: 'Document edit details',
  ingress: 'Incoming messages', publish: 'Publishing', rooms: 'Rooms', api: 'API'
}

export function HumanConnectorPane({ adapter, active, onNavigate, navigationRequest }: SettingsPaneProps & { adapter: HumanAdapter }) {
  const { connectors, error, reload } = useHumanConnectors(active, ['message-reactions', ...creationCapabilities])
  if (!active) return null
  const managed = navigationRequest?.humanAccountId
  const capabilities = connectors?.find(item => item.adapterId === adapter.id)?.capabilities
  return <div className="settings-pane-stack context-settings" data-human-connector={adapter.id}>
    <ContextScene scene="account" />
    <section>
      <AccountEditor key={managed ?? navigationRequest?.field ?? 'new'} active={active} selection={{ adapter,
        ...(navigationRequest?.field === 'file' && { file: true }), ...(managed && { accountId: managed }) }}
        onChooseProfile={() => onNavigate('human-connectors')}
        openSources={(humanAccountId, file) => onNavigate({ section: 'context-sources', field: adapter.id, humanAccountId, ...(file && { humanAccountFile: true as const }) })} />
    </section>
    <section>
      <h3>Connector capabilities</h3>
      {error ? <div className="context-line context-notice" role="alert">
        <div><strong>Could not load capabilities</strong><p>{error}</p></div>
        <Button onClick={reload}>Retry capabilities</Button>
      </div> : capabilities?.length ? <>
        <p>{capabilities.includes('send') ? 'Each message needs your approval before sending.' : 'This connector is read-only.'} Actual access depends on your account permissions.</p>
        <ul className="human-capabilities" aria-label="Connector capabilities">
          {capabilities.map(capability => <li key={capability}>{labels[capability]}</li>)}
        </ul>
      </> : <p role="status">{connectors ? 'No capabilities reported for this personal connector.' : 'Loading capabilities…'}</p>}
    </section>
  </div>
}
