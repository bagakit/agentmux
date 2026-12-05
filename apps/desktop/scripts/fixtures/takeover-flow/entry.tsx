import { useEffect, useState } from 'react'
import { createClientUiRoot } from '../../../test/helpers/client-ui-render'
import { prepareRendererUpdate, useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import { SessionPane } from '../../../src/renderer/src/components/SessionPane'
import { AgentOperationFeedback } from '../../../src/renderer/src/components/AgentOperationFeedback'
import { FocusGroupDiscussion } from '../../../src/renderer/src/components/FocusGroupDiscussion'
import { useLauncherState } from '../../../src/renderer/src/lib/launcher-state'
import type { FocusScanLane } from '../../../src/renderer/src/lib/focus-collection-lanes'
import { DEFAULT_AGENT_CONTINUITY_POLICY } from '@agentmux/core/agent-session-recovery'
import { beginAgentOperation } from '../../../src/renderer/src/lib/agent-operation-feedback'
import { SettingsPanel } from '../../../src/renderer/src/components/SettingsPanel'
import { observeNativeOverlayRegions } from '../../../src/renderer/src/lib/native-overlay-regions'
import { observeBrowserStageGeometry } from '../../../src/renderer/src/lib/browser-stage-geometry'
import { WorkbenchPresentationContext } from '../../../src/renderer/src/lib/workbench-presentation'
import { createWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'
import { desktopSpatialGraph } from '../../../src/renderer/src/lib/desktop-spatial-state'
import { spatialCatalog } from '../../../src/renderer/src/lib/space-agent-control'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import { createWorkspaceLayout } from '@agentmux/layout'
import { directoryIdentity, homeZoneId } from '../../../src/shared/space-addresses'
import { scratchTopicsScope } from '../../../src/renderer/src/lib/scratch-topic-snapshots'
import { mintObjectId } from '@agentmux/core/object-id'
import { DEFAULT_MOTE_FACE } from '../../../src/shared/mote-avatars'
import { scratchTopicDirectoryName } from '@agentmux/host/mote-model'
import type { AgentMuxRpcParams, AgentMuxRpcResult } from '@agentmux/core'
import type { AgentTakeoverProvenance } from '@agentmux/core/agent-takeover'
import type { AppConfig, ScratchTopicSnapshot, SessionSnapshot, SessionRecoveryResult, SessionHistoryDescriptor, SessionHistorySourcesRequest, SessionHistorySourcesObservation } from '../../../src/shared/contracts'
import { fixturePath } from '../../lib/fixture-values.mjs'
import '../../../src/renderer/src/styles/index.css'

declare global {
  interface Window {
    takeoverFlowNative: {
      boot(): Promise<{ mode: 'first' | 'second'; subset?: string; topics: ScratchTopicSnapshot[] | null }>
      saveTopics(topics: ScratchTopicSnapshot[]): Promise<void>
      spatialRead(): ReturnType<typeof api.spatial.read>
      spatialCommit(input: Parameters<typeof api.spatial.commit>[0]): ReturnType<typeof api.spatial.commit>
      flush(): Promise<void>
    }
  }
}
const bridge = window.takeoverFlowNative, boot = await bridge.boot()

const remoteMoteTitle = 'Studio Mote'
const runtimeId = 'private-flow-core', reference = { displayWorkspaceId: 'project', groupId: 'project-group', tabId: 'original-tab', regionId: 'original-region' }
const sourcePath = fixturePath('fixture/project'), scratchPath = fixturePath('fixture/clubs')
const scratch = { id: '__scratch__', hostId: 'local', name: 'Motes', path: scratchPath, kind: 'folder' as const }
const config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
  executors: Object.fromEntries([
    ...['codex', 'claude', 'gemini', 'traex', 'hermes', 'grok', 'cursor', 'antigravity'].map(providerId => [providerId, { label: providerId[0]!.toUpperCase() + providerId.slice(1), providerId, command: providerId, args: [], env: {}, injectAgentMuxGuide: false }]),
    ['codex-design', { label: 'Codex Design', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: false }],
  ]),
  workspaces: [{ id: 'project', hostId: 'local', name: 'Design workspace', path: sourcePath, kind: 'folder' }, scratch],
  appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }, promotion: { enabled: true } }
const extraWorkspaces = Array.from({ length: 60 }, (_, index) => ({ id: 'extra-' + index, hostId: 'local', name: 'Reference project ' + index, path: sourcePath + '/extra-' + index, kind: 'folder' as const }))
config.workspaces.push(...extraWorkspaces)
const original: Extract<SessionSnapshot, { kind: 'agent' }> = { id: 'original-agent', kind: 'agent', hostId: 'local', providerId: 'codex', executorId: 'codex-design', workspacePath: sourcePath,
  control: { kind: 'agent', hostId: 'local', agentSessionId: 'original-agent', run: { runId: 'original-run' } },
  label: 'Design research · system architecture', createdAt: 1, updatedAt: 1, agentSessionUpdatedAt: 1, latestOutputBytes: 0,
  processState: 'running', promptSubmissionPredecessor: null, status: { state: 'running', source: 'run-process', observedAt: 1 },
  capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' } }
// This file contains only controlled content inputs, never a second spatial or admission store.
function moteContent(id: string, title: string, summary = ''): ScratchTopicSnapshot {
  const name = scratchTopicDirectoryName(id), path = scratchPath + '/' + name
  return { id, title, summary, kind: 'mote', directoryPath: name, physicalDirectoryPath: path,
    identityDirectoryPath: path, topicPath: name + '/topic.md', collaborators: [],
    moteArchive: { state: 'active', version: 'unwritten' },
    soul: { path: name + '/SOUL.md', content: '# ' + title + '\n\nControlled private Mote content.\n', version: 'controlled-soul-v1' } }
}
const topics = boot.topics ?? [
  ...[
    ['Design Mote', 'Design systems and interaction review'],
    ['Build Mote', 'Tools and infrastructure'],
    ['研究所', '产品调研、行业资料与长期观察'],
    ['Documentation and Product Research Studio', 'Field notes and documentation'],
    ['Release Mote', 'Release coordination'],
    [remoteMoteTitle, 'Work kept on the Studio device'],
  ].map(([title, summary]) => moteContent('launcher:' + mintObjectId(), title!, summary)),
  { ...moteContent('launcher:' + mintObjectId(), 'Archived Research Mote'), moteArchive: { state: 'archived' as const, version: mintObjectId() } },
]
const tab = createWorkbenchTab(reference.tabId, { kind: 'agent', phase: 'attached', workspaceId: 'project', sessionId: original.id, regionId: reference.regionId })
const forbidden: string[] = [], calls: Array<{ method: string; input: unknown }> = [], nativeReads: Array<{ operation: string; runId: string }> = []
const sourceSpace = directoryIdentity('local', sourcePath)
const initial = { config, loading: false, sessions: [original], tabs: { [tab.id]: tab }, layouts: { project: createWorkspaceLayout(reference.groupId, [tab.id]), ...Object.fromEntries(extraWorkspaces.map(workspace => [workspace.id, createWorkspaceLayout(workspace.id + '-group', [])])) },
  activeWorkspaceId: 'project', mainSurface: 'workbench' as const, agentComposerDrafts: { [original.id]: 'Keep the unsent original design notes.' },
  spaceZoneBindings: Object.fromEntries(topics.map(topic => {
    const spaceId = directoryIdentity('local', topic.identityDirectoryPath!)
    return [homeZoneId(spaceId), { spaceId, workspaceId: scratch.id, directoryPath: topic.physicalDirectoryPath!, topicId: topic.id, contentKind: 'mote' as const,
      ...(topic.title === remoteMoteTitle ? { resource: { kind: 'home' as const, hostId: 'Studio Mac', directoryPath: '/work/studio-mote', branch: null } } : {}) }]
  })),
  scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), topics, revision: 1, reading: false, error: null } },
  spaceObjectIcons: Object.fromEntries(topics.slice(0, 5).map((topic, index) => [
    directoryIdentity('local', topic.identityDirectoryPath!),
    { ...DEFAULT_MOTE_FACE, palette: (['rose', 'mint', 'lavender', 'sand', 'sky'] as const)[index]! },
  ])),
  topicCategories: [], spatialRequests: {}, agentOperations: {}, error: null }
if (boot.mode === 'first') {
  if (await bridge.spatialRead()) throw Error('The private first process must arrange an empty original Core spatial owner.')
  const graph = desktopSpatialGraph({ ...useAppStore.getState(), ...initial }, topics)
  graph.regions.find(region => region.regionId === reference.regionId)!.execution = { hostId: 'local', runtimeId, cwd: sourcePath }
  await bridge.saveTopics(topics)
  await bridge.spatialCommit({ expectedRevision: 0, graph })
} else if (!boot.topics || !await bridge.spatialRead()) throw Error('The second Renderer needs the original content inputs and Core spatial file; it cannot reseed them.')
const owner = { runtimeId, ownerInstanceId: 'private-flow-instance', protocolVersion: 2 as const, availability: 'connected' as const, ctxmux: null, processId: 1 }
api.spatial.owner = async () => ({ owner })
api.config.get = async () => config
api.executors.detect = async (executorId, hostId) => {
  const executor = config.executors[executorId], host = config.hosts.find(item => item.id === hostId)
  if (!executor || !host) throw Error('The requested Executor is outside the private visual configuration')
  const { providerId, command } = executor
  return { input: { executorId, providerId, command, host }, executable: command, availability: 'available' }
}
api.spatial.read = () => bridge.spatialRead()
api.spatial.commit = input => bridge.spatialCommit(input)
api.spatial.onChange = () => () => {}
api.ui.requestStorageFlush = () => bridge.flush()
api.scratch.listTopics = async workspaceId => workspaceId === scratch.id ? topics : []
api.scratch.readTopic = async (workspaceId, id) => workspaceId === scratch.id ? topics.find(topic => topic.id === id) ?? null : null
api.scratch.ensureMote = async (workspaceId, id) => {
  if (boot.mode !== 'first' || workspaceId !== scratch.id || topics.some(topic => topic.id === id)) throw Error('Unexpected Mote preparation in the private fixture')
  const topic = moteContent(id, 'New Mote')
  topics.push(topic)
  await bridge.saveTopics(topics)
  return topic
}
api.motePreferences.read = async input => {
  if (input.kind !== 'quick') throw Error('Unexpected preferences request in the private fixture')
  const { zoneId, spaceId, expectedResource } = input.target
  const topic = topics.find(item => directoryIdentity('local', item.identityDirectoryPath!) === spaceId)
  if (!topic?.physicalDirectoryPath) throw Error('Unknown Mote preferences target in the private fixture')
  return { ...input, status: 'ready', source: { resource: { ...expectedResource, zoneId, zonePath: topic.physicalDirectoryPath, path: 'MOTE.md' }, result: { status: 'deleted' } },
    defaults: {}, choices: null, main: false, issue: null }
}
api.agentPromotions.call = async () => ({ promotion: null }) as never
const recipient = { ...original, id: 'review-agent', label: 'Implementation review', control: { ...original.control,
  agentSessionId: 'review-agent', run: { runId: 'review-run' } } }
if (boot.subset === 'existing-handoff') {
  api.sessions.takeoverDeliver = async input => {
    calls.push({ method: 'agent.takeover.deliver', input })
    throw new Error('The reply was lost. Check the original handoff.')
  }
  api.sessions.takeoverDeliverInspect = async input => {
    calls.push({ method: 'agent.takeover.deliver.inspect', input })
    return { ...input, handoff: 'confirmed', inputStatus: 'admitted', issues: [], inputKey: { kind: 'prompt',
      agentSessionId: recipient.id, expectedRun: recipient.control.run, submissionId: input.operationId } }
  }
}
api.sessions.snapshot = async () => ({ sessions: boot.subset === 'existing-handoff' ? [original, recipient] : [original], timelines: { [original.id]: { agentSessionId: original.id, revision: 0, items: [] } }, recoveryCandidates: [] })
function controlledOriginal(control: Parameters<typeof api.sessions.refresh>[0], operation: string) {
  if (control.kind !== 'agent' || control.hostId !== original.hostId || control.agentSessionId !== original.control.agentSessionId || control.run.runId !== original.control.run.runId)
    throw Error('The controlled Native snapshot does not own this exact source Host, Session and Run.')
  nativeReads.push({ operation, runId: control.run.runId })
  return structuredClone(original)
}
api.sessions.refresh = async control => controlledOriginal(control, 'refresh')
// The controlled Native source already reports this running Run. The generic web-preview
// recovery owns different sessions and must not fabricate a replacement for this source.
api.sessions.recover = async control => ({ kind: 'reattachable', session: controlledOriginal(control, 'recover') })
function historySources(): Promise<SessionHistoryDescriptor[]>
function historySources(options: SessionHistorySourcesRequest): Promise<SessionHistorySourcesObservation>
async function historySources(options?: SessionHistorySourcesRequest): Promise<SessionHistoryDescriptor[] | SessionHistorySourcesObservation> {
  return options ? { sources: [], warnings: [] } : []
}
api.sessions.historySources = historySources
api.sessions.launchAgent = async () => { forbidden.push('renderer-creator'); throw Error('This visual scene has no native creation port') }
api.sessions.stop = async () => { forbidden.push('stop'); throw Error('This visual scene cannot stop an Agent') }
api.sessions.write = async () => { forbidden.push('input'); throw Error('This visual scene cannot send Agent input') }
const records = new Map<string, { input: AgentMuxRpcParams<'agent.open'>; report: AgentMuxRpcResult<'agent.open'> | null }>()
const exitFixtureKey = 'takeover-flow/first-run-exit'
if (boot.subset === 'first-run-exit' && boot.mode === 'second') {
  const saved = JSON.parse(localStorage.getItem(exitFixtureKey) ?? 'null')
  if (!saved?.input?.operationId || !saved.report?.agent?.takeoverRecipient) throw Error('The original public receipt was not retained')
  records.set(saved.input.operationId, saved)
}
let held: { operationId: string; resolve(value: AgentMuxRpcResult<'agent.open'>): void; reject(error: Error): void } | null = null
const creations = new Map<string, ReturnType<typeof createdSession>>()
function createdSession(id: string, operationId: string) {
  const input = records.get(operationId)?.input.content
  const executorId = input && 'executorId' in input ? input.executorId : original.executorId
  return { ...original, id, executorId, providerId: config.executors[executorId]!.providerId, control: { ...original.control, agentSessionId: id, run: { runId: 'receiver-run' } }, creation: { createOperationId: operationId, initialPrompt: 'confirmed' as const } }
}
function report(operationId: string, outcome: 'opened' | 'partial' | 'retired' | 'unknown'): AgentMuxRpcResult<'agent.open'> {
  const input = records.get(operationId)!.input, destination = input.destination
  const target = topics.find(topic => directoryIdentity('local', topic.identityDirectoryPath!) === destination.spaceId)!
  const sid = 'private-receiver', to = { spaceId: destination.spaceId!, zoneId: destination.zoneId!, workspaceId: target ? scratch.id : 'project',
    displayWorkspaceId: destination.displayWorkspaceId!, groupId: destination.groupId!, tabId: 'receiver-tab', regionId: 'receiver-region' }
  const takeover: AgentTakeoverProvenance = { source: { hostId: 'local', runtimeId, agentSessionId: original.id, run: original.control.run,
    organization: { reference: { runtimeId, spaceId: sourceSpace }, kind: 'project', organizationId: sourceSpace, title: 'Design project' } },
    destination: { owner: { runtimeId }, address: to, organization: target ? { reference: { runtimeId, spaceId: to.spaceId }, kind: 'mote', organizationId: target.id, title: target.title }
      : { reference: { runtimeId, spaceId: sourceSpace }, kind: 'project', organizationId: sourceSpace, title: 'Design project' } }, nature: target ? 'promotion' : 'takeover' }
  const { executorId, providerId } = createdSession(sid, operationId)
  const value = { operation: 'agent.open' as const, operationId, outcome, from: null, to, resource: null,
    agent: outcome === 'unknown' ? null : { agentSessionId: sid, hostId: 'local', runId: outcome === 'retired' ? null : 'receiver-run', executorId, providerId, cwd: target?.physicalDirectoryPath ?? sourcePath,
      createOperationId: operationId, initialPrompt: 'confirmed' as const, takeover },
    save: { layoutApplied: true, clientStateWritten: true, storageFlushRequested: true, diskDurability: 'confirmed' as const },
    issues: outcome === 'unknown' ? [{ step: 'observation', code: 'PRIVATE_VISUAL_UNCONFIRMED', message: 'The original creation result is unconfirmed. This same request is retained.', recovery: 'Inspect the original operation.' }] : [] }
  return value as never
}
api.spatial.openAgent = async input => {
  const { operationId } = input
  if (!operationId) throw Error('The original opening operation is required')
  calls.push({ method: 'agent.open', input: structuredClone(input) })
  records.set(operationId, { input: structuredClone(input), report: null })
  return await new Promise((resolve, reject) => { held = { operationId, resolve, reject } })
}
api.spatial.inspectOperation = async input => {
  calls.push({ method: 'space.inspect', input: structuredClone(input) })
  const id = 'operationId' in input.target ? input.target.operationId : '', original = records.get(id)
  return { operation: 'space.inspect', request: original ? { operationId: id, report: original.report } : null } as never
}
api.sessions.creation = async (_host, id) => { const session = creations.get(id); if (!session) throw Error('No controlled visual creation was recorded'); return { kind: 'agent', hostId: 'local', agentSessionId: id, providerId: session.providerId, executorId: session.executorId, workspacePath: sourcePath,
  createdAt: session.createdAt, updatedAt: session.updatedAt, run: session.control.run, retiredRuns: [], creation: session.creation } }
await useAppStore.getState().initialize()
await useAppStore.getState().selectWorkspace('project')
if (boot.mode === 'first') {
  useAppStore.setState({ agentComposerDrafts: initial.agentComposerDrafts, spaceObjectIcons: initial.spaceObjectIcons,
    activeWorkspaceId: initial.activeWorkspaceId, mainSurface: initial.mainSurface })
}
await useAppStore.getState().refreshScratchTopics(scratch.id, true)
useAppStore.setState({ detectExecutors: async () => {}, refreshSpatialState: async () => {}, renameAgent: async () => true })
mountThemeRuntime(window, config.appearance)
const lane = { id: 'original-focus', name: 'Design workspace', hostId: 'local', projectId: 'project', workspaceId: 'project',
  topicId: null, path: sourcePath, recovery: null, contextRefs: [{ hostId: 'local', id: original.id }] } as FocusScanLane
const originalScope = { hostId: 'local', sessionId: original.id, ...reference }
function prepareFocusFailure() {
  useLauncherState.getState().selectMote(topics[0]!.id)
  api.continuousProgress.pauseForInput = async () => undefined
  api.moteDialogue.read = async input => ({ main: { target: input.target, identity: null, status: 'ready', resource: null,
    documentRevision: 'fixture-main', roleRevision: 'fixture-role', current: originalScope, issue: null }, links: [],
    incarnation: null, throughSequence: 0, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null })
  api.sessions.recover = async (control, _path, operationId, request): Promise<SessionRecoveryResult> => {
    if (control.kind !== 'agent' || control.agentSessionId !== original.id || !operationId || !request?.input?.prompt) throw Error('Unexpected preview recovery')
    const evidence = { kind: 'run-ended' as const, state: 'exited' as const, observedAt: 2 }
    const unavailable = { kind: 'unavailable' as const, reason: 'native-handle-unavailable' as const, agentSessionId: original.id, previousRun: control.run, evidence }
    const input = request.input
    return { ...unavailable, continuity: { ...unavailable, operationId, trigger: 'input', policy: DEFAULT_AGENT_CONTINUITY_POLICY, admittedAt: 1, observedAt: 2, rechecks: 0,
      launchInput: { input, prompt: input.prompt, digest: 'fixture-focus-input', message: { userContent: input.prompt, authorHuman: true, sourceChannel: 'message-tool' },
        delivery: 'launch', lifecycleOperationId: operationId, state: 'prepared' } },
      inputFailure: { name: 'AgentMuxError', code: 'AGENT_NATIVE_IDENTITY_UNCONFIRMED', message: 'The original conversation has no verified Provider session to resume.' } }
  }
  useAppStore.setState(state => ({ sessions: state.sessions.map(item => item.id === original.id ? { ...item, processState: 'exited' } : item) }))
}
function Scene() {
  const [settings, setSettings] = useState<'mote-promotion' | 'derived-actions' | null>(null), [notes, setNotes] = useState(false)
  const [focus, setFocus] = useState(false), [menu, setMenu] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    const show = () => setFocus(true), hide = () => setFocus(false)
    const derive = () => setSettings('derived-actions')
    window.addEventListener('fixture-focus', show); window.addEventListener('fixture-focus-close', hide)
    window.addEventListener('fixture-derive-settings', derive)
    return () => { window.removeEventListener('fixture-focus', show); window.removeEventListener('fixture-focus-close', hide); window.removeEventListener('fixture-derive-settings', derive) }
  }, [])
  return <main style={{ height: '100vh', padding: '32px clamp(18px, 5vw, 64px)', display: 'flex', flexDirection: 'column', gap: 14, background: 'var(--surface-0)', color: 'var(--text)' }}>
    <header style={{ fontSize: 12, color: 'var(--text-3)' }}>Design workspace <span style={{ opacity: .45 }}> / </span> original work</header>
    <div style={{ flex: 1, display: 'flex', gap: 12, minHeight: 0 }}>
    <section data-original-agent-region style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative', border: '1px solid var(--line)', borderRadius: 12, overflow: 'hidden', background: 'var(--surface-1)' }}>
      <WorkbenchPresentationContext.Provider value={{ active: true, retainedRegionId: null, reference }}>
        <SessionPane sessionId={original.id} surfaceKind="agent" visible interactiveResize={false}
          linkOrigin={{ workspaceId: 'project', tabGroupId: reference.groupId, tabId: reference.tabId, regionId: reference.regionId }} />
      </WorkbenchPresentationContext.Provider>
    </section>
    <style>{'@media (max-width: 870px) { [data-promotion-neighbor] { display: none } }'}</style>
    <aside data-promotion-neighbor style={{ width: 182, padding: 15, border: '1px solid var(--line)', borderRadius: 12 }}>
      <div data-native-browser-stage="promotion-visual-browser" style={{ height: 112, color: 'var(--text-2)' }}>Project references</div>
      <button className="small-button" onClick={() => setNotes(value => !value)}>{notes ? 'Hide notes' : 'Show notes'}</button>
      {notes ? <p>Release checklist</p> : null}
    </aside>
    </div>
    <footer style={{ display: 'flex', gap: 16, alignItems: 'center', fontSize: 12, color: 'var(--text-3)' }}><span>Original Session and draft stay here.</span><button className="small-button" onClick={() => setSettings('mote-promotion')}>Promotion settings</button></footer>
    <div data-promotion-card style={{ display: 'contents' }}><AgentOperationFeedback subject={{ hostId: 'local', regionId: 'prepared-card-source' }} /></div>
    {focus ? <><div ref={setMenu} data-fixture-focus-menu className="composer-menu tab-context-menu focus-project-preferences" data-state="open" style={{ position: 'fixed', top: 64, right: 24, zIndex: 1000, width: 'min(340px, calc(100vw - 48px))', padding: 10 }} />
      <FocusGroupDiscussion lane={lane} contexts={[]} active={true} container={menu} /></> : null}
    {settings ? <SettingsPanel initialSection={settings} onClose={() => setSettings(null)} /> : null}
  </main>
}
createClientUiRoot(document.getElementById('root')!).render(<Scene />)
Object.assign(window, { takeoverFlowProbe: { ready: true,
  watchBrowserStage() {
    const stage = document.querySelector<HTMLElement>('[data-native-browser-stage="promotion-visual-browser"]')!
    const bounds = stage.getBoundingClientRect()
    const geometry: boolean[] = [], published: { count: number; warning: string | undefined }[] = []
    const regions = observeNativeOverlayRegions(document.body, () => 1, (values, warning) => {
      published.push({ count: values.length, warning })
    }, undefined, { revision: 1, bounds: [{ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }] })
    const stop = observeBrowserStageGeometry(stage, () => geometry.push(stage.getBoundingClientRect().width > 0), true)
    return { geometry, published, dispose() { stop(); regions.dispose() } }
  },
  checkpoint() { return prepareRendererUpdate() },
  prepareClubFeedback() {
    const operationId = 'original-club-preparation'
    const origin = { workspaceId: 'project', tabGroupId: reference.groupId, tabId: reference.tabId, regionId: reference.regionId }
    beginAgentOperation({ kind: 'takeover', operationId, subject: { hostId: 'local', agentSessionId: original.id, regionId: 'prepared-card-source' },
      phase: 'partial', startedAt: Date.now(), takeoverSource: { kind: 'session', agentSessionId: original.id, presentationSessionId: original.id,
        hostId: 'local', expectedRun: original.control.run, cwd: original.workspacePath, label: original.label, executorId: original.executorId,
        diagnostic: '', origin, destinationKind: 'club', clubPreparation: { operationId, topicId: topics[0]!.id, tabId: 'prepared-club-tab',
          expectedResource: { hostId: scratch.hostId, workspaceId: scratch.id, workspacePath: scratch.path } } } })
  },
  theme(light: boolean) { const appearance = { ...config.appearance, appAppearance: light ? 'light' as const : 'dark' as const }; updateThemeSelection(appearance, window); useAppStore.setState(state => ({ config: { ...state.config!, appearance } })) },
  endFirstRun() {
    if (!held || boot.subset !== 'first-run-exit') throw Error('The original exit fixture has no submitted operation')
    const { operationId, resolve } = held, record = records.get(operationId)!, value = report(operationId, 'opened')
    if (!value.agent?.runId) throw Error('The original Run is unavailable')
    value.agent.createdRun = { runId: value.agent.runId }
    value.agent.takeoverRecipient = { run: { runId: value.agent.runId, state: 'exited', exitCode: 1 },
      initialInput: 'launch-carried', nativeIdentity: 'unconfirmed' }
    record.report = value
    localStorage.setItem(exitFixtureKey, JSON.stringify(record))
    held = null
    resolve(value)
  },
  complete(main = false) {
    if (!held) throw Error('No original request')
    const { operationId, resolve } = held, original = records.get(operationId)!
    if (Boolean(original.input.moteMain) !== main) throw Error('The received operation has a different Main intent')
    const value = report(operationId, 'opened'); original.report = value; held = null; resolve(value)
  },
  unknown() { if (!held) throw Error('No original request'); const { operationId, reject } = held; records.get(operationId)!.report = report(operationId, 'unknown'); held = null; reject(Error('The original reply was lost. The exact operation is kept.')) },
  unknownMain() {
    if (!held) throw Error('No original request')
    const { operationId, resolve } = held
    if (!records.get(operationId)?.input.moteMain) throw Error('The original request did not include Main setup')
    const value = { ...report(operationId, 'partial'), issues: [{ step: 'mote-main', code: 'MOTE_PROMOTION_MAIN_INSPECT_ONLY',
      message: 'The Agent was created. The original Main write may have been dispatched.', recovery: 'Check the original Main write.' }] }
    records.get(operationId)!.report = value; held = null; resolve(value)
  },
  confirmMainReadback() {
    const selected = [...records.entries()].at(-1)
    if (!selected || !selected[1].input.moteMain || selected[1].report?.outcome !== 'partial')
      throw Error('The original partial Main receipt is unavailable in the private fixture')
    selected[1].report = report(selected[0], 'opened')
  },
  showFocusFailure() { prepareFocusFailure(); window.dispatchEvent(new Event('fixture-focus')) },
  hideFocusFailure() { useAppStore.setState({ sessions: [original] }); window.dispatchEvent(new Event('fixture-focus-close')) },
  retired() { if (!held) throw Error('No original request'); const { operationId, resolve } = held; const value = report(operationId, 'retired'); records.get(operationId)!.report = value; held = null; resolve(value) },
  facts() { const state = useAppStore.getState(); return { processMode: boot.mode, noWorkfaceReseed: boot.mode === 'second', sessions: state.sessions,
    source: state.tabs[reference.tabId], layouts: state.layouts, draft: state.agentComposerDrafts[original.id], queue: state.agentSteerQueues[original.id], forbidden, calls, nativeReads, operations: state.agentOperations,
    catalog: spatialCatalog(state, Object.values(state.scratchTopicSnapshots).flatMap(value => value.topics ?? [])) } }
} })
