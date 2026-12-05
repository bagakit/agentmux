import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { scratchTopicsScope } from '../../../src/renderer/src/lib/scratch-topic-snapshots'
import type { AutomationHookParamsMap, AutomationHookResultMap, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { ConnectionEnrollmentOperation, ConnectionRecord, ConnectionMethod, ConnectionParamsMap, ConnectionResultMap } from '@agentmux/core/connections'
import { SettingsPanel } from '../../../src/renderer/src/components/SettingsPanel'
import type { SettingsPageId } from '../../../src/renderer/src/components/settings/settings-modules'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import { deviceInvitation, deviceList } from '../settings-connections/data'
import '../../../src/renderer/src/styles/index.css'

// Controlled public DTOs exercise production presentation; no real device or tenant is contacted.
const calls: Array<{ method: string; input?: unknown }> = []
const connection: ConnectionRecord = {
  config: { connectionId: 'preview-bot', adapterId: 'feishu', application: { domain: 'open.feishu.cn', appId: 'preview-app' },
    label: 'Research and engineering team', enabled: true, credentialRef: 'preview-reference' },
  revision: 1, observation: { authentication: { state: 'unknown' }, transport: { state: 'unknown' }, intake: { state: 'unknown' }, delivery: { state: 'unknown' } }
}
const original: ConnectionEnrollmentOperation = {
  operationId: 'original-preview-setup', connectionId: 'original-preview-connection', adapterId: 'feishu', domain: 'open.feishu.cn', label: 'Team conversation assistant',
  revision: 2, authorization: 'not-started', credential: 'not-started', configuration: 'not-started', application: null, configured: null,
  authentication: { attemptId: 'original-preview-sign-in', stage: 'unknown' },
  diagnostic: { stage: 'authentication', code: 'native-unconfirmed', step: 'console', failure: 'redirect-unconfirmed', boundary: 'handoff', httpStatus: 302 }
}
const workspace = { id: SCRATCH_WORKSPACE_ID, name: 'Topics', kind: 'folder' as const, hostId: 'local', path: '/preview/topics' }
const config = { ...await api.config.get(), workspaces: [workspace] }
useAppStore.setState({ config, sessions: [], refreshScratchTopics: async () => {},
  scratchTopicSnapshots: { [workspace.id]: { scope: scratchTopicsScope(workspace), revision: 1, topics: [], reading: false, error: null } } })
api.connections.hostingTarget = async () => ({ hostId: 'local', runtimeId: 'preview-runtime' })
const account = { adapterId: 'feishu', accountId: 'ou_45e89c24be510a233482bf380c020c79' }
const conversation = { ...account, channelId: 'oc_ef7a8fb4488a726db334c55ed00fee56' }
const slack = { adapterId: 'slack', accountId: 'T2G6K170S:U8R752A01', channelId: 'C0821RTL6W' }
const note = { id: 'memo-516', senderId: 'U95384', kind: 'text' as const, text: 'Please keep the release notes in the project folder. I’ll review the screenshots this afternoon.', at: Date.now() - 5400000 }
const range = { from: note.at - 86400000, to: note.at + 3600000 }
const archive = { subscriptionId: 'archive-preview', userId: 'local' as const, active: true, source: slack,
  more: false, issue: null, collectedAt: null, reviewed: 0, pending: true, scope: { read: 'full' as const, range } }
let archiveSubscription: UserContextResultMap['context.events']['subscription'] | undefined
let missingToken: 'default' | 'custom' | undefined
api.userContext.call = async <M extends keyof UserContextParamsMap,>(method: M, input: UserContextParamsMap[M]) => {
  calls.push({ method, input: structuredClone(input) })
  if (method === 'context.connectors') return { connectors: [
    { adapterId: 'feishu', identity: 'human', capabilities: ['account', 'discover', 'history', 'range', 'edits', 'deletions', 'send', 'automation'] },
    { adapterId: 'slack', identity: 'human', capabilities: ['account', 'discover', 'history', 'range', 'edits', 'automation'] }
  ] } as UserContextResultMap[M]
  if (method === 'context.account' && missingToken) {
    const custom = missingToken === 'custom'
    missingToken = undefined
    if (custom) throw Object.assign(new Error('The configured personal token file was not found.'), {
      code: 'FEISHU_CONTEXT_CREDENTIAL_UNAVAILABLE', detail: 'AGENTMUX_FEISHU_USER_TOKEN_FILE'
    })
    throw Object.assign(new Error('No personal token file was found in the default folder.'), { code: 'FEISHU_CONTEXT_CREDENTIAL_UNAVAILABLE', detail: 'feishu-user-token' })
  }
  if (method === 'context.account' && 'adapterId' in input) return (input.adapterId === 'slack'
    ? { adapterId: slack.adapterId, accountId: slack.accountId } : account) as UserContextResultMap[M]
  if (method === 'context.discover') return { ...account,
    conversations: [{ name: 'Design review', channelId: conversation.channelId }], next: 'next-page' } as UserContextResultMap[M]
  if (method === 'context.sources') return { sources: [
    { source: slack, revision: 'demo-live', enabled: true, continuous: true, retention: 'full', more: false, issue: null, collectedAt: Date.now(), coverage: 'unknown', range: null },
    { source: conversation, revision: 'demo-backfill', enabled: true, retention: 'metadata', more: true, issue: 'Page unavailable. Check the account and retry this page.', collectedAt: note.at, coverage: 'partial', range }
  ], next: null } as UserContextResultMap[M]
  if (method === 'context.history') return { source: slack, events: [{ ...note, sequence: 8, truncated: false }], next: null } as UserContextResultMap[M]
  if (method === 'context.item') return { source: slack, event: note, sequence: 8 } as UserContextResultMap[M]
  if (method === 'context.ls' && 'target' in input) {
    archiveSubscription = { ...archive, target: input.target }
    return { subscriptions: [{
      subscriptionId: 'preview-subscription', userId: 'local', active: true, source: conversation,
      target: input.target, more: true, issue: null, collectedAt: Date.now(), reviewed: 7, pending: true
    }, archiveSubscription], next: null } as UserContextResultMap[M]
  }
  if (archiveSubscription && 'subscriptionId' in input && input.subscriptionId === archive.subscriptionId) {
    if (method === 'context.events') return { subscription: archiveSubscription, events: [{ ...note, sequence: 8, truncated: false }], next: null } as UserContextResultMap[M]
    if (method === 'context.read') return { source: slack, subscriptionId: archive.subscriptionId, sequence: 8, event: note } as UserContextResultMap[M]
  }
  if (method === 'context.disclose' && 'origin' in input && input.origin?.subscriptionId === archive.subscriptionId &&
    input.origin.sequence === 8 && input.subscriptionId === 'preview-subscription' && input.source.channelId === conversation.channelId)
    return { ...(input as UserContextParamsMap['context.disclose']), status: 'disclosed', messageId: null } as UserContextResultMap[M]
  throw new Error('This preview never grants access or sends messages.')
}
let enabled = false, delegated = true
api.automation.call = async <M extends keyof AutomationHookParamsMap,>(method: M, input: AutomationHookParamsMap[M]) => {
  calls.push({ method, input: structuredClone(input) })
  const rule = { subscriptionId: 'preview-subscription', executable: true, delegated,
    rules: [{ event: 'group', enabled: true, thread: 'reuse', access: 'around', prompt: 'Summarize the new decisions and list questions that still need a reply.',
      debounceMs: 30000, maxWaitMs: 120000, revision: 2 },
      { event:'mention', enabled:true, destination:{kind:'mote'}, prompt:'Review the new mention.',
        debounceMs:1000, maxWaitMs:10000, revision:1 },
      { event:'direct', enabled:true, destination:{kind:'thread',threadId:'mote-schedule-thread-'+'a'.repeat(64)}, prompt:'Review the event.',
        debounceMs:1000, maxWaitMs:10000, revision:1 }], source: { ...account, channelId: 'oc_ef7a8fb4488a726db334c55ed00fee56' } }
  if (method === 'automation.hooks') return { hooks: [{ ...rule, enabled }], next: null } as AutomationHookResultMap[M]
  if (method === 'automation.hook' && 'enabled' in input && input.subscriptionId === rule.subscriptionId) {
    enabled = input.enabled
    if (input.delegated !== undefined) delegated = input.delegated
    return { ...rule, enabled, delegated } as AutomationHookResultMap[M]
  }
  throw new Error('Unknown preview subscription')
}
mountThemeRuntime(window, config.appearance)
api.deviceManagement.ls = async input => { calls.push({ method: 'device.ls', input }); return structuredClone({ ...deviceList, mobileAccess: { state: 'connected' as const, message: 'Controlled first-party connection' } }) }
api.deviceManagement.link = async input => { calls.push({ method: 'device.link', input }); return structuredClone(deviceInvitation) }
api.deviceManagement.revoke = async input => { calls.push({ method: 'device.revoke', input }); throw new Error('Preview does not revoke real device access') }
api.ui.writeClipboardText = async value => { calls.push({ method: 'clipboard', input: value }) }
api.connections.call = async <M extends ConnectionMethod>(method: M, input: ConnectionParamsMap[M]): Promise<ConnectionResultMap[M]> => {
  calls.push({ method, input: structuredClone(input) })
  const value = method === 'connection.ls' ? { connections: [connection] }
    : method === 'connection.service.get' ? { enabled: false, revision: 1 }
    : method === 'connection.enrollment.ls' ? { operations: [original], next: null, capabilities: [] }
    : method === 'connection.enrollment.inspect' ? { operation: original, challenge: null, account: null, actions: [] }
    : method === 'connection.setup.ls' ? { operations: [], next: null, capability: null }
    : null
  if (!value) throw new Error('Preview does not execute ' + method)
  return structuredClone(value) as ConnectionResultMap[M]
}
const proof = { ready: false, calls, errors: [] as string[],
  requireAccountSetup(location: 'default' | 'custom' = 'default') { missingToken = location },
  theme(appAppearance: 'light' | 'dark') { updateThemeSelection({ ...config.appearance, appAppearance }) }
}
Object.assign(window, { conversationChannelsProof: proof })
window.addEventListener('error', event => proof.errors.push(event.message))
window.addEventListener('unhandledrejection', event => proof.errors.push(String(event.reason)))
function Fixture() {
  const [visible, setVisible] = useState(true)
  return <DesktopClientUiProvider><SettingsPanel visible={visible} initialSection={'overview' satisfies SettingsPageId} onClose={() => setVisible(false)} /></DesktopClientUiProvider>
}
createRoot(document.getElementById('root')!).render(<Fixture />)
proof.ready = true
