import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { scratchTopicsScope } from '../../../src/renderer/src/lib/scratch-topic-snapshots'
import type { AutomationHook, ContextSubscription, AutomationHookParamsMap, AutomationHookResultMap, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { ConnectionEnrollmentOperation, ConnectionRecord, ConnectionMethod, ConnectionParamsMap, ConnectionResultMap } from '@agentmux/core/connections'
import { SettingsPanel } from '../../../src/renderer/src/components/SettingsPanel'
import type { SettingsPageId } from '../../../src/renderer/src/components/settings/settings-modules'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import { sourceKey } from '../../../src/renderer/src/lib/context-source'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import { deviceInvitation, deviceList } from '../settings-connections/data'
import '../../../src/renderer/src/styles/index.css'

// Controlled public DTOs exercise production presentation; no real device or tenant is contacted.
const savedSources = new Map<string, UserContextResultMap['context.source']>()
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
const cli = { adapterId: 'feishu-cli', accountId: 'feishu:work:cli_demo:ou_11111111111111111111111111111111' }
const account = { adapterId: 'feishu', accountId: 'ou_11111111111111111111111111111111' }
let sourceDraft: Awaited<ReturnType<typeof api.ui.readSourceSetupDraft>> = {
  revision: 'resume', draft: { adding: { ...cli, fromFile:false, chats:[{channelId:'oc_sketch',name:'Release review'}],
    policy:{enabled:true,continuous:false,retention:'full'} }, selected:[] }
}
api.ui.readSourceSetupDraft = async () => structuredClone(sourceDraft)
api.ui.writeSourceSetupDraft = async (expected, next) => {
  if ((sourceDraft?.revision ?? null) !== expected) throw new Error('Unexpected draft revision')
  sourceDraft = structuredClone(next)
  return next?.revision ?? null
}
const conversation = { ...account, channelId: 'oc_22222222222222222222222222222222' }
const slack = { adapterId: 'slack', accountId: 'T2G6K170S:U8R752A01', channelId: 'C0821RTL6W' }
const note = { id: 'memo-516', senderId: 'U95384', kind: 'text' as const, text: 'Please keep the release notes in the project folder. I’ll review the screenshots this afternoon.', at: Date.now() - 5400000 }
let sourceGuide = false
const range = { from: note.at - 86400000, to: note.at + 3600000 }
const archive = { subscriptionId: 'archive-preview', userId: 'local' as const, active: true, source: { ...slack, channelId: 'C0821ARCHIVE' },
  more: false, issue: null, collectedAt: null, reviewed: 0, pending: true, scope: { read: 'full' as const, range } }
const pausedSource = { ...account, channelId: 'oc_research_design_reviews' }
const activity = { at: note.at, id: 5, subscriptionId: 'preview-subscription', scheduleId: 'design', submissionId: 'design-mention', through: 8,
  execution: { event: 'mention', status: 'completed', count: 2, revision: 1, agentSessionId: 'private-main', destination: { kind: 'mote' } } } as const
let archiveSubscription: ContextSubscription | undefined
let live: ContextSubscription | undefined
let paused: ContextSubscription | undefined
let watch: ContextSubscription | undefined
let missingCli = false
let missingToken: 'default' | 'custom' | undefined
api.userContext.configureAccount = async ({ adapterId, token }) => {
  if (adapterId !== account.adapterId || token !== 'illustration-only') throw new Error('Invalid example input')
  calls.push({ method: 'fixture.connected', input: { adapterId } })
  return account
}
api.userContext.call = async <M extends keyof UserContextParamsMap,>(method: M, input: UserContextParamsMap[M]) => {
  calls.push({ method, input: structuredClone(input) })
  if (method === 'context.connectors') return { connectors: [
    { adapterId: 'feishu-docx', identity: 'human', capabilities: ['account','document','automation'] },
    { adapterId: cli.adapterId, identity: 'human', capabilities: ['account', 'discover', 'search-groups', 'search-direct', 'history', 'topic-history', 'range', 'edits', 'deletions', 'on-demand'] },
    { adapterId: 'feishu', identity: 'human', capabilities: ['account', 'discover', 'search-groups', 'search-direct', 'history', 'topic-history', 'range', 'edits', 'deletions', 'send', 'automation'] },
    { adapterId: 'slack', identity: 'human', capabilities: ['account', 'discover', 'history', 'range', 'edits', 'automation'] }
  ] } as UserContextResultMap[M]
  if (method === 'context.accounts' && 'adapterId' in input && input.adapterId === cli.adapterId && missingCli) {
    missingCli = false
    throw new Error('Install lark-cli on this Host and make it available on PATH.')
  }
  if (method === 'context.accounts' && 'adapterId' in input)
    return { adapterId: input.adapterId, custom: false, hasDefault: input.adapterId === 'feishu',
      accountIds: input.adapterId === cli.adapterId ? [cli.accountId] : input.adapterId === 'slack' ? [slack.accountId] : [] } as UserContextResultMap[M]
  if (method === 'context.account' && 'adapterId' in input && 'accountId' in input && input.adapterId === cli.adapterId && input.accountId === cli.accountId)
    return cli as UserContextResultMap[M]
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
  if (method === 'context.discover' && 'directQuery' in input) return {
    ...(input.adapterId === cli.adapterId ? cli : account),
    conversations: [{ name: 'Mina Chen', channelId: 'oc_mina' }], next: null
  } as UserContextResultMap[M]
  if (method === 'context.discover' && 'groupQuery' in input) return {
    ...(input.adapterId === cli.adapterId ? cli : account),
    conversations: [{ name: 'Design review', channelId: conversation.channelId }], next: null
  } as UserContextResultMap[M]
  if (method === 'context.discover' && 'adapterId' in input && input.adapterId === cli.adapterId) return { ...cli,
    conversations: [
      { name: 'Design review', channelId: 'oc_' + 'a'.repeat(32) },
      { name: 'Product design · 体验组', channelId: 'oc_' + 'b'.repeat(32) },
      { name: 'Mina Chen', channelId: 'oc_' + 'c'.repeat(32) },
      { name: 'Design review', channelId: 'oc_' + 'd'.repeat(32) },
      { name: 'Project North', channelId: 'oc_' + 'e'.repeat(32) }
    ], next: null } as UserContextResultMap[M]
  if (method === 'context.discover') return { ...account,
    conversations: [{ name: 'Design review', channelId: conversation.channelId }], next: 'next-page' } as UserContextResultMap[M]
  if (method === 'context.source' && 'enabled' in input) {
    const isCli = input.source.adapterId === cli.adapterId && input.source.accountId === cli.accountId
    const expected = isCli ? ['a','d'].some(value => input.source.channelId === 'oc_' + value.repeat(32))
      : JSON.stringify(input.source) === JSON.stringify(conversation)
    if (!expected || input.displayName !== 'Design review' || input.retention !== (isCli ? 'full' : 'metadata')
      || !input.createOnly || input.continuous || !input.enabled) throw new Error('Unexpected conversation or policy')
    const saved: UserContextResultMap['context.source'] = { ...input as UserContextParamsMap['context.source'], revision: 'demo-selected',
      more: false, issue: null, collectedAt: null, coverage: 'unknown', range: null }
    savedSources.set(sourceKey(saved.source), saved)
    return saved as UserContextResultMap[M]
  }
  if (method === 'context.collect' && 'source' in input && input.source.channelId === slack.channelId) {
    return { source: slack, displayName: 'Release notes', revision: 'checked', enabled: true, continuous: true,
      retention: 'full', more: false, issue: null, collectedAt: Date.now(), coverage: 'unknown', range: null,
      page: { received: 12, written: 2 } } as UserContextResultMap[M]
  }
  if (method === 'context.sources') {
    const sources: UserContextResultMap['context.sources']['sources'] = [
      { source: slack, displayName: 'Release notes', revision: 'demo-live', enabled: true, continuous: true, retention: 'full', more: false, issue: null, collectedAt: Date.now(), coverage: 'unknown', range: null },
      { source: { ...cli, channelId: 'oc_design_history' }, displayName: 'Design history', backgroundSource: {...account, channelId:'oc_design_history'}, revision: 'demo-cli', enabled: true, retention: 'metadata', more: false, issue: null, collectedAt: note.at, coverage: 'unknown', range: null },
      { source: { ...account, adapterId: 'feishu-docx', channelId: 'D2f9Proposal1' }, displayName: 'Proposal', revision: 'demo-doc', enabled: true, retention: 'metadata', more: false, issue: null, collectedAt: note.at, coverage: 'unknown', range: null },
      { source: pausedSource, displayName: 'Research reviews', revision: 'demo-backfill', enabled: true, retention: 'metadata', more: true, issue: 'Page unavailable. Check the account and retry this page.', collectedAt: note.at, coverage: 'partial', range }
    ]
    if (sourceGuide) {
      const latestAt = Math.floor(note.at / 60000) * 60000
      sources[0]!.savedSpan = null
      sources[1]!.savedSpan = { earliestAt: latestAt - 9 * 86400000 - 3 * 3600000, latestAt }
      sources[2]!.savedSpan = { earliestAt: latestAt, latestAt }
    }
    const exact = (input as UserContextParamsMap['context.sources']).source
    if (!exact) return { sources, next: null } as UserContextResultMap[M]
    // The list is a fixed page. Exact reads also include this run's create receipts.
    const key = sourceKey(exact)
    const row = savedSources.get(key) ?? sources.find(({ source }) => sourceKey(source) === key)
    if (!row) throw new Error('Unexpected saved source')
    // The CLI source changed between choosing the list entry and confirming the grant.
    if (row.source.channelId === 'oc_design_history') row.retention = 'full'
    return { sources: [row], next: null } as UserContextResultMap[M]
  }
  if (method === 'context.history') return { source: slack, events: [{ ...note, sequence: 8, truncated: false }], next: null } as UserContextResultMap[M]
  if (method === 'context.item') return { source: slack, event: note, sequence: 8 } as UserContextResultMap[M]
  if (method === 'context.subscribe' && 'userId' in input) {
    const { target, subscriptionId, source, userId, scope, receiving } = input
    if (watch || !receiving || scope?.read !== 'metadata' || scope.range || input.expectedRetention !== 'full' ||
        JSON.stringify(source) !== JSON.stringify(slack)) throw new Error('Unexpected grant')
    watch = { target, subscriptionId, source, userId, scope, receiving, active: true, deliveryRevision: 0,
      more: false, pending: false, issue: null, collectedAt: null, reviewed: 0 }
    return watch as UserContextResultMap[M]
  }
  if (watch && 'subscriptionId' in input && input.subscriptionId === watch.subscriptionId) {
    if (method === 'context.delivery' && 'expectedRevision' in input && 'receiving' in input && !input.receiving && input.expectedRevision === 0) {
      watch = { ...watch, receiving: false, deliveryRevision: 1 }
      return watch as UserContextResultMap[M]
    }
    if (method === 'context.revoke' && !watch.receiving) {
      const revoked = { ...watch, active: false }
      watch = undefined
      return revoked as UserContextResultMap[M]
    }
  }
  if (method === 'context.ls' && 'target' in input) {
    archiveSubscription = { ...archive, target: input.target, receiving: true, deliveryRevision: 0 }
    live = { subscriptionId: 'preview-subscription', userId: 'local', active: true, source: conversation,
      scope: { read: 'summary' }, receiving: true, deliveryRevision: 1,
      target: input.target, more: true, issue: null, collectedAt: Date.now(), reviewed: 7, pending: true }
    paused = { ...live, source: pausedSource, subscriptionId: 'paused-preview', scope: { read: 'full' },
      receiving: false, reviewed: 0, more: false, pending: false, collectedAt: null }
    return { subscriptions: [live, archiveSubscription, paused, ...(watch ? [watch] : [])].filter(row =>
      !('subscriptionId' in input) || row.subscriptionId === input.subscriptionId), next: null } as UserContextResultMap[M]
  }
  if (method === 'context.sharing' && live && paused) {
    const rule = previewRule()
    const page: UserContextResultMap['context.sharing'] = { items: [
      { subscription: live, hook: rule, latest: activity },
      { subscription: paused, hook: { ...rule, subscriptionId: paused.subscriptionId, source: pausedSource,
        context: { receiving: false, read: 'full', retention: 'metadata', archive: false } },
        personal: { source: pausedSource, displayName: 'Research reviews', revision: 'demo-backfill', enabled: true, retention: 'metadata',
          more: true, issue: 'Check account', collectedAt: note.at, coverage: 'partial', range } }
    ], next: null }
    return page as UserContextResultMap[M]
  }
  if (archiveSubscription && 'subscriptionId' in input && input.subscriptionId === archive.subscriptionId) {
    if (method === 'context.events') return { subscription: archiveSubscription, events: [{ ...note, sequence: 8, truncated: false }], next: null } as UserContextResultMap[M]
    if (method === 'context.read') return { source: archive.source, subscriptionId: archive.subscriptionId, sequence: 8, event: note } as UserContextResultMap[M]
  }
  if (method === 'context.disclose' && 'origin' in input && input.origin?.subscriptionId === archive.subscriptionId &&
    input.origin.sequence === 8 && input.subscriptionId === 'preview-subscription' && input.source.channelId === conversation.channelId)
    return { ...(input as UserContextParamsMap['context.disclose']), status: 'disclosed', messageId: null } as UserContextResultMap[M]
  if (method === 'context.inspect' && 'operationId' in input && 'subscriptionId' in input) {
    const status = input.operationId === 'unknown-op' ? 'unknown' as const : 'revoked' as const
    const receipt: UserContextResultMap['context.inspect'] = { operationId: input.operationId, subscriptionId: input.subscriptionId, source: conversation,
      text: 'Controlled receipt lookup for the original operation.', status, messageId: null }
    return receipt as UserContextResultMap[M]
  }
  throw new Error('This preview never grants access or sends messages.')
}
let enabled = false, delegated = true
let delegatedObservation: AutomationHook['delegatedObservation'] = 'main'
function previewRule() {
  const rule: AutomationHook = { enabled, context: { receiving: true, read: 'summary', retention: 'full', archive: false }, subscriptionId: 'preview-subscription', executable: true, delegated, ...(delegatedObservation && { delegatedObservation }),
    rules: [{ event: 'group', enabled: true, thread: 'reuse', access: 'around', prompt: 'Summarize the new decisions and list questions that still need a reply.',
      debounceMs: 30000, maxWaitMs: 120000, revision: 2 },
      { event:'mention', enabled:true, destination:{kind:'mote'}, prompt:'Review the new mention.',
        debounceMs:1000, maxWaitMs:10000, revision:1 },
      { event:'direct', enabled:true, destination:{kind:'thread',threadId:'mote-schedule-thread-'+'a'.repeat(64)}, prompt:'Review the event.',
        debounceMs:1000, maxWaitMs:10000, revision:1 }], source: conversation }
  return rule
}
api.automation.call = async <M extends keyof AutomationHookParamsMap,>(method: M, input: AutomationHookParamsMap[M]) => {
  calls.push({ method, input: structuredClone(input) })
  const rule = previewRule()
  if (method === 'automation.history' && 'from' in input) {
    const events = [activity, { ...activity, id: 4, submissionId: 'design-direct', through: 7, at: note.at - 60000,
      execution: { event: 'direct', status: 'accepted', count: 1, revision: 1, agentSessionId: 'private-member', threadId: 'internal-design',
        destination: { kind: 'thread', threadId: 'internal-design' } } } as const]
    const history: AutomationHookResultMap['automation.history'] = {
      events: events.filter(event => !input.subscriptionId || event.subscriptionId === input.subscriptionId),
      next: null, buckets: []
    }
    return history as AutomationHookResultMap[M]
  }
  if (method === 'automation.hooks') {
    if (watch && 'subscriptionId' in input && input.subscriptionId === watch.subscriptionId) {
      const hook: AutomationHook = { subscriptionId: watch.subscriptionId, source: watch.source, enabled: false,
        executable: true, delegated: false, rules: [], context: { receiving: !!watch.receiving, read: 'metadata', retention: 'full', archive: false } }
      return { hooks: [hook], next: null } as AutomationHookResultMap[M]
    }
    const paused = { ...rule, subscriptionId: 'paused-preview', source: pausedSource,
      context: { receiving: false, read: 'full', retention: 'metadata', archive: false } }
    const document: AutomationHook = {subscriptionId:'document',enabled:false,executable:true,delegated:false,rules:[],
      source:{...account,adapterId:'feishu-docx',channelId:'D2f9Proposal1'},eventTypes:['document'],
      context:{receiving:true,read:'metadata',retention:'metadata',archive:false}}
    const fresh = [slack, { ...account, channelId: 'oc_deployment' }].map((source, i) => ({
      ...rule, subscriptionId: 'available-' + i, source, rules: [], delegated: false,
      context: { ...rule.context!, read: i ? 'metadata' as const : 'full' as const }
    }))
    return { hooks: [rule, document, ...fresh, paused].filter(row => !('subscriptionId' in input) || row.subscriptionId === input.subscriptionId),
      next: null } as AutomationHookResultMap[M]
  }
  if (method === 'automation.hook' && 'enabled' in input && input.subscriptionId === rule.subscriptionId) {
    enabled = input.enabled
    if (input.delegated !== undefined) {
      delegated = input.delegated
      delegatedObservation = input.delegatedObservation
    }
    return previewRule() as AutomationHookResultMap[M]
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
  showSavedSpans() { sourceGuide = true },
  requireCliSetup() { missingCli = true },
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
