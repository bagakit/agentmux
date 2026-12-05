import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextCapability } from '@agentmux/core'
import { api } from '../../../lib/api'
import type { SettingsPaneProps } from '../settings-catalog'
import { ContextScene } from './ContextScene'
import { useContextRead } from './useContextRead'
import './HumanConnectors.css'

const larkArtwork = new URL('../../../assets/connector-icons/feishu.ico', import.meta.url).href
const slackArtwork = new URL('../../../assets/connector-icons/slack.png', import.meta.url).href

const lark = { artwork: larkArtwork, id: 'feishu', name: 'Lark', hint: 'oc_…', channel: /^oc_[\w-]+$/u, token: 'Feishu user access token' }
const slack = { artwork: slackArtwork, id: 'slack', name: 'Slack', hint: 'C… / G… / D…', channel: /^[CGD][A-Z0-9]+$/u, token: 'Slack user token (xoxp-…)' }
const platforms = [lark, slack]
const platform = (id: string) => platforms.find(item => item.id === id)
export const humanConnectorName = (id: string) => platform(id)?.name ?? id
export const channelHint = (id: string) => platform(id)?.hint ?? 'Conversation ID'
export const validChannelId = (id: string, channelId: string) => platform(id)?.channel.test(channelId) ?? false

export function HumanConnectorIcon({ adapterId, size = 15 }: { adapterId: string; size?: number }) {
  const artwork = platform(adapterId)?.artwork
  return artwork ? <img src={artwork} alt="" width={size} height={size} draggable={false} /> : null
}

export function useHumanConnectors(active: boolean) {
  const { page, error, reload } = useContextRead(active, 'context.connectors', {})
  return { connectors: page?.connectors.filter(item => item.identity === 'human') ?? null, error: error ?? '', reload }
}

type AccountEvents = {
  onVerified(adapterId: string, accountId: string): void
  onReset(): void
}

function AccountCheck({ adapterId, active, onReset, onVerified }: { adapterId: string; active: boolean } & Partial<AccountEvents>) {
  const [account, setAccount] = useState('')
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const pending = useRef(0)
  // A hidden pane can stay mounted. Its old reply must never validate a later choice.
  useLayoutEffect(() => {
    if (!active) setChecking(false)
    return () => { pending.current++ }
  }, [active])

  async function verify() {
    onReset?.()
    setAccount('')
    setError('')
    setChecking(true)
    const request = ++pending.current
    try {
      const { accountId } = await api.userContext.call('context.account', { adapterId })
      if (pending.current !== request) return
      setAccount(accountId)
      onVerified?.(adapterId, accountId)
    } catch (cause) {
      if (pending.current === request) setError(presentError(cause))
    } finally {
      if (pending.current === request) setChecking(false)
    }
  }

  return <div>
    <div className="context-line">
      <div>
        <h3><HumanConnectorIcon adapterId={adapterId} />Personal {humanConnectorName(adapterId)} account</h3>
        <p role="status">{account
          ? <>Verified user <code>{account}</code></>
          : checking ? 'Checking the user token on this Host…' : 'Check your identity without reading any conversations.'}</p>
      </div>
      <Button variant={account ? 'secondary' : 'primary'} onClick={verify} disabled={checking || !active}>
        {checking ? 'Checking…' : account ? 'Check again' : 'Check account'}
      </Button>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>
}

export function AccountPicker({ initialAdapter, ...props }: AccountEvents & { active: boolean; initialAdapter?: string | undefined }) {
  const [adapterId, select] = useState(() => platform(initialAdapter ?? '')?.id ?? lark.id)
  return <div className="context-account-picker">
    <label>Human connector
      <NativeSelect aria-label="Human connector" value={adapterId} onChange={event => {
        props.onReset()
        select(event.target.value)
      }}>
        {platforms.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </NativeSelect>
    </label>
    <AccountCheck key={adapterId} adapterId={adapterId} {...props} />
  </div>
}

const labels: Record<ContextCapability, string> = {
  account: 'Account check', history: 'History', range: 'Date range', edits: 'Edits', deletions: 'Deletions',
  send: 'Send with approval', automation: 'Automation events',
  ingress: 'Incoming messages', publish: 'Publishing', rooms: 'Rooms', api: 'API'
}

function HumanConnectorPane({ adapter, active, onNavigate }: SettingsPaneProps & { adapter: typeof platforms[number] }) {
  const { connectors, error, reload } = useHumanConnectors(active)
  const capabilities = connectors?.find(item => item.adapterId === adapter.id)?.capabilities
  return <div className="settings-pane-stack context-settings" data-human-connector={adapter.id}>
    <ContextScene scene="account" />
    <section>
      <AccountCheck adapterId={adapter.id} active={active} />
    </section>
    <section>
      <h3>Connector capabilities</h3>
      {error ? <div className="context-line">
        <p role="alert">{error}</p>
        <Button onClick={reload}>Retry</Button>
      </div> : capabilities?.length ? <>
        <p>{capabilities.includes('send') ? 'Each message needs your approval.' : 'This connector is read-only.'} Actual access depends on your account permissions.</p>
        <ul className="human-capabilities" aria-label="Connector capabilities">
          {capabilities.map(capability => <li key={capability}>{labels[capability]}</li>)}
        </ul>
      </> : <p role="status">{connectors ? 'No capabilities reported for this personal connector.' : 'Loading capabilities…'}</p>}
    </section>
    <section>
      <h3>Set up the user token</h3>
      <p>Save your {adapter.token} in <code>{adapter.id}-user-token</code> beside the local Host’s <code>user-context.sqlite</code>. Use a regular file owned by the Host user with mode <code>600</code>.</p>
      <p>For a different location, start the Host with <code>AGENTMUX_{adapter.id.toUpperCase()}_USER_TOKEN_FILE</code> set to the absolute file path.</p>
    </section>
    <section className="context-line">
      <div><h3>Personal history</h3><p>Choose a conversation to collect privately. You can share it with a Mote later.</p></div>
      <Button onClick={() => onNavigate('context-sources', adapter.id)}>Open Sources</Button>
    </section>
  </div>
}

export function HumanLarkPane(props: SettingsPaneProps) { return <HumanConnectorPane {...props} adapter={lark} /> }
export function HumanSlackPane(props: SettingsPaneProps) { return <HumanConnectorPane {...props} adapter={slack} /> }
