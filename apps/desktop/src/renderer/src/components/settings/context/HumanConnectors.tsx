import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect } from '@agentmux/client-ui/input'
import { describeError, presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextCapability } from '@agentmux/core'
import { api } from '../../../lib/api'
import type { SettingsPaneProps } from '../settings-catalog'
import { ContextScene } from './ContextScene'
import { useContextRead } from './useContextRead'
import './HumanConnectors.css'

const larkArtwork = new URL('../../../assets/connector-icons/feishu.ico', import.meta.url).href
const slackArtwork = new URL('../../../assets/connector-icons/slack.png', import.meta.url).href

const lark = {
  page: 'human-lark', tokenGuide: 'https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-access-token',
  conversationGuide: 'https://open.feishu.cn/document/server-docs/group/chat/intro',
  tokenHelp: 'Use a user_access_token granted to your account through a Feishu app on open.feishu.cn. An app or tenant token cannot verify you.',
  chatHelp: 'Use the chat_id returned by Feishu for this conversation. For a group, look it up in the list of chats you belong to.',
  artwork: larkArtwork, id: 'feishu', name: 'Lark', hint: 'oc_…', channel: /^oc_[\w-]+$/u, token: 'Feishu user access token'
} as const
const slack = {
  page: 'human-slack', tokenGuide: 'https://docs.slack.dev/authentication/tokens/',
  conversationGuide: 'https://docs.slack.dev/reference/methods/conversations.list/',
  tokenHelp: 'Use a user token issued for your own account and workspace by a Slack app. A bot token cannot verify you.',
  chatHelp: 'Use the conversation ID from Slack’s channel details or conversations.list. Channel names and user IDs won’t work.',
  artwork: slackArtwork, id: 'slack', name: 'Slack', hint: 'C… / G… / D…', channel: /^[CGD][A-Z0-9]+$/u, token: 'Slack user token (xoxp-…)'
} as const
const platforms = [lark, slack]
const platform = (id: string) => platforms.find(item => item.id === id)
export const humanConnectorPage = (id: string) => platform(id)?.page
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

type Platform = typeof platforms[number]

function SetupHelp({ title, text, guide }: { title: string; text: string; guide: string }) {
  const [error, setError] = useState('')
  async function openGuide() {
    setError('')
    try { await api.ui.openExternal(guide) }
    catch (cause) { setError(presentError(cause)) }
  }
  return <details className="human-setup-help">
    <summary>{title}</summary>
    <p>{text}</p>
    <button type="button" className="human-guide-link" onClick={openGuide}>Open official guide ↗</button>
    {error && <p role="alert">{error} <code>{guide}</code></p>}
  </details>
}

export function ConversationIdHelp({ adapterId }: { adapterId: string }) {
  const adapter = platform(adapterId)
  return adapter && <SetupHelp title="Where do I find the conversation ID?" text={adapter.chatHelp} guide={adapter.conversationGuide} />
}

const tokenVariable = (adapter: Platform) => 'AGENTMUX_' + adapter.id.toUpperCase() + '_USER_TOKEN_FILE'

function TokenSetup({ adapter, source }: { adapter: Platform; source: string | undefined }) {
  const custom = source === tokenVariable(adapter)
  const file = adapter.id + '-user-token'
  const [error, setError] = useState('')
  async function openFolder() {
    setError('')
    try { await api.userContext.openDefaultFolder() }
    catch (cause) { setError(presentError(cause)) }
  }
  return <div className="human-token-setup">
    <div className="context-line">
      <h4>{custom ? 'Check your custom token file' : 'Set up your personal token'}</h4>
      {!custom && <Button onClick={openFolder}>Open default folder</Button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {custom ? <p>This Host uses the file set by <code>{tokenVariable(adapter)}</code>. Use an absolute path to a plain text file.
      {' '}The default folder is ignored.</p> :
      <p>{source !== file && <>If <code>{tokenVariable(adapter)}</code> is set, update that file. Otherwise, use the default folder. </>}
        The default file is <code>{file}</code> without an extension. Create it as plain text if needed.</p>}
    <p>Save only your {adapter.token} in the file. Set permissions to <code>600</code> so only your Host user can read and write it. Check again after saving.</p>
    <SetupHelp title="How do I get a personal token?" text={adapter.tokenHelp + ' Replace expired tokens in the same file.'} guide={adapter.tokenGuide} />
    {!custom && <details className="human-setup-help">
      <summary>Use a different folder</summary>
      <p>Start the Host with <code>{tokenVariable(adapter)}</code> set to the absolute path of your token file. This overrides the default folder.</p>
    </details>}
  </div>
}

type AccountEvents = {
  initialAccount?: string | undefined
  onVerified(adapterId: string, accountId: string): void
  onReset(): void
}

function AccountCheck({ adapter, active, showSetup, onReset, onVerified, initialAccount }: { adapter: Platform; active: boolean; showSetup?: boolean } & Partial<AccountEvents>) {
  const { id: adapterId, name } = adapter
  const [account, setAccount] = useState(initialAccount ?? '')
  const [failure, setFailure] = useState<ReturnType<typeof describeError>>()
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
    setFailure(undefined)
    setChecking(true)
    const request = ++pending.current
    try {
      const { accountId } = await api.userContext.call('context.account', { adapterId })
      if (pending.current !== request) return
      setAccount(accountId)
      onVerified?.(adapterId, accountId)
    } catch (cause) {
      if (pending.current !== request) return
      setFailure(describeError(cause))
    } finally {
      if (pending.current === request) setChecking(false)
    }
  }

  const needsToken = failure?.code === adapterId.toUpperCase() + '_CONTEXT_CREDENTIAL_UNAVAILABLE'
  const setup = <TokenSetup adapter={adapter} source={failure?.detail} />
  return <div>
    <div className="context-line">
      <div>
        <h3><HumanConnectorIcon adapterId={adapterId} />Personal {name} account</h3>
        {failure ? <p role="alert">{failure.message}</p> : <p role="status">{account
          ? <>Verified user <code>{account}</code></>
          : checking ? 'Checking your account…' : 'Verify your identity without reading any conversations.'}</p>}
      </div>
      <Button variant={account ? 'secondary' : 'primary'} onClick={verify} disabled={checking || !active}>
        {checking ? 'Checking…' : account || failure ? 'Check again' : 'Check account'}
      </Button>
    </div>
    {needsToken || (showSetup && !checking && !account && !failure) ? setup : failure && <details className="human-setup-help">
      <summary>Review token setup</summary>
      {setup}
    </details>}
  </div>
}

export function AccountPicker({ initialAdapter, ...props }: AccountEvents & { active: boolean; initialAdapter?: string | undefined }) {
  const [adapter, select] = useState(() => platform(initialAdapter ?? '') ?? lark)
  const [lastTarget, acknowledge] = useState(initialAdapter)
  useLayoutEffect(() => {
    if (!props.active) acknowledge(undefined)
  }, [props.active])
  const requested = initialAdapter !== lastTarget && initialAdapter !== adapter.id ? platform(initialAdapter ?? '') : undefined
  return <div className="context-account-picker">
    <label>Human connector
      <NativeSelect aria-label="Human connector" value={adapter.id} onChange={event => {
        props.onReset()
        acknowledge(initialAdapter)
        select(platform(event.target.value)!)
      }}>
        {platforms.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </NativeSelect>
    </label>
    {requested && <p role="status">Your {adapter.name} draft is still open. Select {requested.name} above to start over.</p>}
    <AccountCheck key={adapter.id} adapter={adapter} {...props} />
  </div>
}

const labels: Record<ContextCapability, string> = {
  account: 'Account check', discover: 'Browse conversations', history: 'History', range: 'Date range', edits: 'Edits', deletions: 'Deletions',
  send: 'Send with approval', automation: 'Automation events',
  ingress: 'Incoming messages', publish: 'Publishing', rooms: 'Rooms', api: 'API'
}

function HumanConnectorPane({ adapter, active, onNavigate }: SettingsPaneProps & { adapter: Platform }) {
  const { connectors, error, reload } = useHumanConnectors(active)
  const capabilities = connectors?.find(item => item.adapterId === adapter.id)?.capabilities
  return <div className="settings-pane-stack context-settings" data-human-connector={adapter.id}>
    <ContextScene scene="account" />
    <section>
      <AccountCheck adapter={adapter} active={active} showSetup />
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
    <section className="context-line">
      <div><h3>Personal history</h3><p>Choose a conversation to collect privately. You can share it with a Mote later.</p></div>
      <Button onClick={() => onNavigate('context-sources', adapter.id)}>Open Sources</Button>
    </section>
  </div>
}

export function HumanLarkPane(props: SettingsPaneProps) { return <HumanConnectorPane {...props} adapter={lark} /> }
export function HumanSlackPane(props: SettingsPaneProps) { return <HumanConnectorPane {...props} adapter={slack} /> }
