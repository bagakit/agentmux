import { humanChannelDefinitions as channels } from '@agentmux/connectors/human-catalog'
import { isDocumentOnlyChannel, type ContextCapability } from '@agentmux/core/context-capabilities'
import { useState, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../../../lib/api'

const larkArtwork = new URL('../../../assets/connector-icons/feishu.ico', import.meta.url).href
const slackArtwork = new URL('../../../assets/connector-icons/slack.png', import.meta.url).href

const lark = {
  directScope: 'contact:user:search',
  artwork: larkArtwork, hint: 'oc_…', channel: /^oc_[\w-]+$/u,
  conversationGuide: 'https://open.feishu.cn/document/server-docs/group/chat/intro',
  chatHelp: 'Use the chat_id returned by Lark for this conversation. For a group, look it up in the list of chats you belong to.'
}
const larkApi = {
  ...lark, ...channels.larkApi, page: 'human-lark', name: 'Lark OpenAPI', mode: 'API', description: 'Feishu account · user token',
  chatHelp: 'Browse lists joined groups. You can also enter the exact oc_ chat ID for a group or direct chat.',
  keywords: 'feishu lark account credentials 飞书个人账号 飞书账号 令牌',
  tokenGuide: 'https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-access-token',
  tokenHelp: 'Use a user_access_token granted to your account through a Feishu app on open.feishu.cn. An app or tenant token cannot verify you.',
  token: 'Feishu user access token'
} as const
const larkCli = {
  ...lark, ...channels.larkCli, page: 'human-lark-cli', name: 'Lark CLI', mode: 'CLI', description: 'Local sign-in · read only',
  keywords: 'feishu lark-cli profile local sign-in 飞书命令行 本地登录 配置',
  profileHelp: 'Install Lark CLI and configure your app on this Host. Replace NAME with your profile.',
  statusCheck: 'lark-cli auth status --json --profile NAME',
  scopeCheck: 'lark-cli auth check --profile NAME --scope "im:chat:read im:message.group_msg:get_as_user im:message.p2p_msg:get_as_user"',
  directCheck: `lark-cli auth check --profile NAME --scope "${lark.directScope}"`,
  profileGrantHelp: 'To grant access, replace auth check with auth login and keep only the scopes you need. Then refresh profiles.',
  guide: 'https://github.com/larksuite/cli#readme', command: 'lark-cli'
} as const
const slack = {
  keywords: 'workspace credentials slack account slack 个人账号 工作区 令牌',
  page: 'human-slack', tokenGuide: 'https://docs.slack.dev/authentication/tokens/',
  conversationGuide: 'https://docs.slack.dev/reference/methods/conversations.list/',
  tokenHelp: 'Use a user token issued for your own account and workspace by a Slack app. A bot token cannot verify you.',
  chatHelp: 'Use the conversation ID from Slack’s channel details or conversations.list. Channel names and user IDs won’t work.',
  artwork: slackArtwork, ...channels.slack, name: 'Slack OpenAPI', mode: 'API', description: 'Workspace account · user token', hint: 'C… / G… / D…', channel: /^[CGD][A-Z0-9]+$/u, token: 'Slack user token (xoxp-…)'
} as const
const documentSources = [{
  ...channels.larkDocument,
  name: 'Lark document', channel: /^[a-zA-Z0-9_-]{1,256}$/u, hint: 'Token from /docx/…',
  help: 'Enter the identifier after /docx/ in a Feishu document link. Requires Drive metadata access.'
}]
export const humanAdapters = [larkCli, larkApi, slack]
export const humanAdapter = (id: string) => humanAdapters.find(item => item.id === id)
const documentSource = (id: string) => documentSources.find(item => item.id === id)
export const humanAccountAdapter = (id: string) => humanAdapter(documentSource(id)?.accountAdapterId ?? id)
export const humanConnectorPage = (id: string) => humanAccountAdapter(id)?.page
export const humanConnectorName = (id: string) => documentSource(id)?.name ?? humanAdapter(id)?.name ?? id

type Channel = { adapterId: string; identity?: 'agent' | 'human'; capabilities: readonly ContextCapability[] }

/** An existing draft can use local help while disconnected. Creation needs one matching Host channel. */
export function documentSourceFor(accountAdapterId: string, connectors?: readonly Channel[] | null) {
  const candidates = documentSources.filter(source => source.accountAdapterId === accountAdapterId)
  const [source] = candidates
  if (!source || candidates.length !== 1) return
  if (connectors === undefined) return source
  const matches = connectors?.filter(item => item.identity !== 'agent' && item.adapterId === source.id)
  if (matches?.length === 1 && isDocumentOnlyChannel(matches[0]?.capabilities)) return source
}

/** Local descriptions can explain a saved source on older Hosts. Never grant from this fallback. */
export function sourceCapabilities(adapterId: string | undefined, reported?: readonly ContextCapability[]) {
  const capabilities: readonly ContextCapability[] | undefined = reported ??
    Object.values(channels).find(channel => channel.id === adapterId)?.capabilities
  const document = isDocumentOnlyChannel(capabilities)
  return {
    document,
    onDemand: !!capabilities?.includes('on-demand'),
    canBackfill: !document && (capabilities === undefined || capabilities.includes('range'))
  }
}

export const channelHint = (id: string) => humanAdapter(id)?.hint ?? 'Conversation ID'
export const validChannelId = (id: string, channelId: string) => humanAdapter(id)?.channel.test(channelId) ?? false

export function HumanConnectorIcon({ adapterId, size = 15 }: { adapterId: string; size?: number }) {
  const adapter = humanAccountAdapter(adapterId)
  if (!adapter) return null
  return <span className="human-connector-icon" aria-hidden="true" data-mode={adapter.mode}>
    <img src={adapter.artwork} alt="" width={size} height={size} draggable={false} />
    <span>{adapter.mode}</span>
  </span>
}

export type HumanAdapter = typeof humanAdapters[number]

export function SetupHelp({ title, text, guide }: { title: string; text: ReactNode; guide: string }) {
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

export function DirectSearchHelp({ adapterId }: { adapterId: string }) {
  const adapter = humanAdapter(adapterId)
  return adapter && 'directScope' in adapter &&
    <p>To search by name, check <code>{adapter.directScope}</code> for this app and account.</p>
}

export function ConversationIdHelp({ adapterId, search }: { adapterId: string; search: string | undefined }) {
  const adapter = humanAdapter(adapterId)
  return adapter && <SetupHelp title="Where do I find the conversation ID?" guide={adapter.conversationGuide}
    text={<>{search && <>Use {search} to find an existing direct chat by name. </>}{adapter.chatHelp}</>} />
}

export type TokenAdapter = Extract<HumanAdapter, { mode: 'API' }>
export const tokenVariable = (adapter: TokenAdapter) => 'AGENTMUX_' + adapter.id.toUpperCase() + '_USER_TOKEN_FILE'

export function TokenSetup({ adapter, source }: { adapter: TokenAdapter; source: string | undefined }) {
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
    {custom && <SetupHelp title="How do I get a personal token?" text={adapter.tokenHelp} guide={adapter.tokenGuide} />}
    {!custom && <details className="human-setup-help">
      <summary>Use a different folder</summary>
      <p>Start the Host with <code>{tokenVariable(adapter)}</code> set to the absolute path of your token file. This overrides the default folder.</p>
    </details>}
  </div>
}
