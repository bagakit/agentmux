import { createRoot } from 'react-dom/client'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { DocumentOverlayPortal } from '../../../src/renderer/src/components/WindowOverlayHost'
import { MotePrivateChat } from '../../../src/renderer/src/components/MotePrivateChat'
import { moteConnectionTarget } from '../../../src/renderer/src/lib/mote-connection-default'
import type { MoteWorkfaceScope } from '../../../src/renderer/src/lib/mote-workface'
import { MOTE_CHAT_DEFAULT_VALUES } from '@agentmux/core/mote-chat'
import { SettingsNavigation } from '../../../src/renderer/src/components/SettingsNavigation'
import { settingsCatalog } from '../../../src/renderer/src/components/settings/settings-modules'
import { MoteConnectionPanel } from '../../../src/renderer/src/components/MoteConnectionIdentity'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import { mountThemeRuntime } from '@agentmux/client-ui/theme'
import '../../../src/renderer/src/styles/index.css'
import '../../../src/renderer/src/styles/mote-connection-identity.css'
declare const __MOTE_PREPARED_IMAGE__: { dataUrl: string; sha256: string }
const rootPath = new URL('file:///').pathname + 'preview/mote'
const scope = { rootPath, workspace: { id: 'preview-workspace', hostId: 'preview-host', name: 'Research', path: rootPath, kind: 'directory' },
  topic: { id: 'preview-topic', title: 'Research companion', directoryPath: rootPath } } as MoteWorkfaceScope
const target = moteConnectionTarget(scope, {})!, revision = 'sha256:' + 'a'.repeat(64)
const config = { ...await api.config.get(), hosts: [], workspaces: [], startup: { skipAgentAvailabilityCheckWait: true } }
api.config.get = async () => config
api.sessions.snapshot = async () => ({ sessions: [], timelines: {}, recoveryCandidates: [] })
await useAppStore.persist.rehydrate()
const stop = await useAppStore.getState().initialize(); stop()
useAppStore.setState({ config, sessions: [] }); mountThemeRuntime(window, config.appearance)
const name = 'Research companion', description = 'Public notes and useful findings for our shared work.'
const hostingTarget = { hostId: 'preview-connector-host', runtimeId: 'preview-connector-runtime' }
api.connections.hostingTarget = async () => ({ ...hostingTarget })
const resource = { ...target.expectedResource, zoneId: target.zoneId, zonePath: (new URL('file:///').pathname + "preview/mote"), path: 'MOTE.md' }
const moteDocument = { path: 'MOTE.md', content: '# Mote preferences\n', revision }
const reference = { connectionId: 'research-bot', application: { domain: 'discord.com', appId: '12345678' } }
const values = { connection: reference }
const record = { config: { ...reference, adapterId: 'discord', label: 'Research group bot', enabled: true, credentialRef: 'preview-reference' }, revision: 1, observation: { authentication: { state: 'unknown', reason: 'not-tested' }, transport: { state: 'unknown', reason: 'not-started' }, intake: { state: 'unknown', reason: 'not-started' }, delivery: { state: 'unknown', reason: 'not-started' } } }
api.motePreferences.read = async () => ({ kind: 'connection', target, status: 'ready', source: { resource, result: { status: 'read', document: moteDocument } }, values, issue: null })
api.motePreferences.save = async () => { throw Error('Visual preview never saves a preference') }
useAppStore.setState({ moteBotRequests: {}, botTaskSelections: {}, moteConnectionSaveIntents: { 'original-choice-unknown': { phase: 'may-have-dispatched', input: { kind: 'connection', target, operationId: 'original-choice-unknown', baseline: { resource, document: moteDocument, values }, values: { connection: null } } } } })
api.files.readPublic = async params => ({ resource: { ...target.expectedResource, zoneId: target.zoneId, zonePath: target.expectedResource.workspacePath, path: 'topic.md' }, result: { status: 'read', document: { path: 'topic.md', content: '# '+name+'\n\n'+description+'\n', revision } } })
api.moteAvatars.read = async params => ({ target: params.target, revision, choice: null, image: { dataUrl: __MOTE_PREPARED_IMAGE__.dataUrl, width: 256, height: 256 }, issues: [] })
api.moteConnections.call = async method => {
  if (method === 'space.mote.connection.ls') return { operations: [], next: null } as never
  throw Error('Visual preview never dispatches ' + method)
}
api.connections.call = async method => {
  if (method === 'connection.service.get') return { enabled: true, revision: 0 } as never
  if (method === 'connection.ls') return { connections: [record, telegram] } as never
  if (method === 'connection.enrollment.ls') return { operations: [], next: null, capabilities: [] } as never
  throw Error('Visual preview never dispatches ' + method)
}
const telegram = { ...record, config: { ...record.config, connectionId: 'telegram-bot', adapterId: 'telegram', application: { domain: 'telegram.org', appId: '87654321' }, label: 'Research Telegram bot' } }
api.moteChat.call = async (method, input) => {
  if (method === 'space.mote.chat.inspect') return { configuration: { target, revision: 1, creator: null,
    values: { ...MOTE_CHAT_DEFAULT_VALUES, enabled: true, connection: reference } }, operation: null } as never
  if (method === 'space.mote.chat.history') return { generations: [], next: null } as never
  if (method === 'space.mote.chat.audience') return { people: [], next: null } as never
  if (method === 'space.mote.chat.diagnose') {
    const group = 'conversationKind' in input && input.conversationKind === 'group'
    return {
      limit: 5, configuration: { enabled: !group, revision: 1, connection: reference }, readiness: { state: 'ready', code: null },
      incoming: { rows: group ? [] : [{ key: 'preview-refusal', state: 'refused', code: 'MOTE_CHAT_QUOTA_EXHAUSTED',
        codeRecorded: true, preparation: 'not-admitted', input: { status: null, observation: 'not-started' } }], more: false },
      publications: [], issues: [], ...(group ? { unroutedGroupMessages: { count: 2, more: false } } : {})
    } as never
  }
  if (method !== 'space.mote.chat.events') throw Error('Visual preview never dispatches ' + method)
  return { application: reference.application, events: [{ sequence: 1, ingressId: 'received-preview', receivedAt: 120,
    application: reference.application, conversationKind: 'direct', externalConversationId: 'preview-dm',
    author: { application: reference.application, idType: 'snowflake', userId: '12349876' }, authorName: 'Researcher',
    externalMessageId: 'preview-message', addressing: 'message', replyToMessageId: null, externalText: 'Hello Research companion', state: 'refused', code: 'MOTE_CHAT_QUOTA_EXHAUSTED', handledBy: null }],
    next: null, reviewed: null, unreviewed: { count: 1, more: false } } as never
}
const noop = () => {}
const navigation = { open: noop, openToolkit: noop, openHost: noop, openChannel: noop, openMoteConnection: noop, chooseAgent: noop,
  channelEntries: settingsCatalog.channelEntries, channelPresentation: settingsCatalog.channelPresentation }
const surface = new URLSearchParams(location.search).get('surface')
const activity = surface === 'account' || surface === 'group'
const title = surface === 'account' ? 'Your account for Main' : surface === 'group' ? 'Group requests' : 'Bot for Research companion'

const proof = { ready: false, errors: [] as string[] }; Object.assign(window, { moteIdentityHostingProof: proof })
window.addEventListener('error', event => proof.errors.push(event.message)); window.addEventListener('unhandledrejection', event => proof.errors.push(String(event.reason)))
createRoot(document.getElementById('root')!).render(<DesktopClientUiProvider><SettingsNavigation.Provider value={navigation}><Dialog.Root open><DocumentOverlayPortal component={Dialog.Portal}><Dialog.Overlay className="dialog-scrim" /><Dialog.Content className="dialog-surface mote-connection-dialog"><header className="mote-connection-dialog__header"><div><Dialog.Title>{title}</Dialog.Title><Dialog.Description>{activity ? 'Research companion · Discord' : 'New groups use the selected bot.'}</Dialog.Description></div><Dialog.Close asChild><button className="icon-button" aria-label="Close bot choice">×</button></Dialog.Close></header>{activity ? <div className="mote-connection-dialog__body">
  <MotePrivateChat scope={scope} active onOpenPath={async () => {}} />
</div> : <MoteConnectionPanel target={target} hostingTarget={hostingTarget} topicId="preview-topic" moteName="Research companion" onRead={noop} />}</Dialog.Content></DocumentOverlayPortal></Dialog.Root></SettingsNavigation.Provider></DesktopClientUiProvider>); proof.ready = true
