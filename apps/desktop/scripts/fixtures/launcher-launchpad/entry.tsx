import { fixturePath as _hygiene_fixturePath } from "../../lib/fixture-values.mjs"
import React from 'react'
import { createClientUiRoot as createRoot } from '../../../test/helpers/client-ui-render'
import { flushSync } from 'react-dom'
import { createWorkspaceLayout } from '@agentmux/layout'
import { WorkspaceWorkbench } from '../../../src/renderer/src/components/WorkspaceWorkbench'
import { MoteWorkface } from '../../../src/renderer/src/components/MoteWorkface'
import { GlobalSurveySurface } from '../../../src/renderer/src/components/GlobalSurveySurface'
import { PmoTeamsTopicEntry } from '../../../src/renderer/src/components/PmoTeamsTopicEntry'
import { PmoTeamsTopicFloatingPanel } from '../../../src/renderer/src/components/PmoTeamsTopicFloatingPanel'
import { SettingsPanel } from '../../../src/renderer/src/components/SettingsPanel'
import { WindowOverlayHost } from '../../../src/renderer/src/components/WindowOverlayHost'
import { useAppStore, executorDetectionKey, warmTerminalKey, prepareRendererUpdate } from '../../../src/renderer/src/store'
import { api, PREVIEW_WORKSPACE_PATH } from '../../../src/renderer/src/lib/api'
import { useLauncherState } from '../../../src/renderer/src/lib/launcher-state'
import { spatialCatalog } from '../../../src/renderer/src/lib/space-agent-control'
import { workbenchProjectionSlotId, type WorkbenchProjection } from '../../../src/renderer/src/lib/workbench-projection'
import { usePmoTeamsTopicFloatingState, readPmoTeamsTopicFloatingState, pmoTeamsTopicFloatingViewTargets, requestPmoTeamsTopicFloatingOpen, requestPmoTeamsTopicFloatingClose } from '../../../src/renderer/src/lib/pmo-teams-topic-floating'
import { createWorkbenchTab, addWorkbenchRegion } from '../../../src/renderer/src/lib/workbench-tabs'
import { draftDocument } from '@agentmux/client-ui/components/InlineComposer'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import type { Editor } from '@tiptap/core'
import { SCRATCH_WORKSPACE_ID, PMO_TEAMS_TOPIC_ID } from '@agentmux/host/mote-model'
import '../../../src/renderer/src/styles/index.css'

// The production Workbench/Region, rich inputs, CSS and xterm run unchanged. Only native preview
// facts are controlled. This is not a vendor CLI or installed user-App proof.
const restarting = new URLSearchParams(location.search).get('phase') === 'restart'
const moteOnly = new URLSearchParams(location.search).get('suite') === 'terminal-host-mote'
const restartFacts = (window as typeof window & { launchpadFixtureBootFacts?: any }).launchpadFixtureBootFacts
// The preview file owner uses relative keys; the desktop directory owner returns
// absolute directory facts. Preserve that production contract at this controlled API seam.
for (const name of ['listTopics'] as const) {
  const original = api.scratch[name] as (...args: any[]) => Promise<any>
  ;(api.scratch[name] as (...args: any[]) => Promise<any>) = async (workspaceId: string, ...args: any[]) => {
    const result = await original(workspaceId, ...args)
    const workspace = useAppStore.getState().config?.workspaces.find(item => item.id === workspaceId)
    const absolute = (topic: any) => topic && workspace && !topic.directoryPath.startsWith('/')
      ? { ...topic, directoryPath: workspace.path.replace(/\/+$/, '') + '/' + topic.directoryPath } : topic
    return Array.isArray(result) ? result.map(absolute) : absolute(result)
  }
}
if (!restarting) {
  const initial=await api.config.get()
  await api.config.save({...initial,workspaces:[...initial.workspaces.map(item=>item.path===PREVIEW_WORKSPACE_PATH?{...item,path:_hygiene_fixturePath("Users/preview/projects/agentmux")}:item),{id:SCRATCH_WORKSPACE_ID,name:'No Project',path:_hygiene_fixturePath("Users/preview/.agentmux/scratch"),hostId:'local',kind:'folder'}]},initial)
  const snapshot=api.sessions.snapshot
  api.sessions.snapshot=async()=>{const value=await snapshot();return {...value,localHome:_hygiene_fixturePath("Users/preview"),sessions:value.sessions.map(session=>session.workspacePath===PREVIEW_WORKSPACE_PATH?{...session,workspacePath:_hygiene_fixturePath("Users/preview/projects/agentmux")}:session)}}
}
if (restarting) {
  if (!restartFacts) throw new Error('Restart must have the exact captured preview API facts, not seeded views')
  api.config.get = async () => structuredClone(restartFacts.config)
  api.sessions.snapshot = async () => structuredClone(restartFacts.snapshot)
  // The first process writes the production Core spatial owner. The isolated
  // preview transports that exact read receipt across processes, as it does Runs.
  if (restartFacts.spatial) api.spatial.read = async () => structuredClone(restartFacts.spatial)
  if (restartFacts.scratchTopics) {
    api.scratch.listTopics = async () => structuredClone(restartFacts.scratchTopics)
    api.scratch.readTopic = async (_workspaceId, topicId) => structuredClone(restartFacts.scratchTopics.find((topic: any) => topic.id === topicId) ?? null)
  }
  api.sessions.attach = async control => {
    const session = restartFacts.snapshot.sessions.find((item: any) => item.control.run.runId === control.run.runId)
    if (!session) throw new Error('Captured preview Run is absent')
    const data = '$ original neighboring shell retained\r\n$ ', dataBytes = new TextEncoder().encode(data)
    return { attachmentId: crypto.randomUUID(), session, currentSize: {cols:80,rows:24}, resizeRevision:0,
      terminal: {type:'basic-vt',checkpoint:{runId:control.run.runId,throughByte:0,resizeRevision:0,size:{cols:80,rows:24}},restoreBytes:new Uint8Array(),resizes:[]},
      replay:[{type:'data',runId:control.run.runId,startByte:0,endByte:dataBytes.length,data,dataBytes}],gap:null }
  }
}
await useAppStore.getState().initialize()
const boot = useAppStore.getState(), baseConfig = boot.config!
mountThemeRuntime(window, baseConfig.appearance ?? {})
const workspace = baseConfig.workspaces[0]!, workspaceId = workspace.id
const tabId = 'launchpad-tab', regionId = 'launchpad-input', neighborId = 'launchpad-neighbor', groupId = 'launchpad-group'
const snapshot = await api.sessions.snapshot()
const agents = snapshot.sessions.filter(session => session.kind === 'agent')
const warmWorkspace = moteOnly ? baseConfig.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)! : workspace
const warm = restarting ? restartFacts.warm : await api.sessions.launchTerminal({ hostId: warmWorkspace.hostId, workspacePath: warmWorkspace.path })
const neighbor = restarting ? restartFacts.neighbor : await api.sessions.launchTerminal({ hostId: workspace.hostId, workspacePath: workspace.path })
const calls = { stops: [] as unknown[], browsers: [] as unknown[], files: [] as unknown[], submissions: [] as unknown[], launches: [] as unknown[] }
// Controlled native history facts keep the normal UI scene separate from the
// web-preview host's intentional unsupported-history service notice.
const historyScope = (target: Parameters<typeof api.browser.listInputHistory>[0]) => ({
  workspaceId: target.kind === 'workspace' ? target.workspaceId : workspaceId,
  profileId: target.kind === 'browser' ? target.profileId : 'launcher-private-profile'
})
api.browser.listInputHistory = async target => ({ scope: historyScope(target), entries: [] })
api.browser.recordInputHistory = async (target, text) => ({ scope: historyScope(target), entries: text.trim() ? [{ text, submittedAt: Date.now() }] : [], outcome: text.trim() ? 'recorded' : 'empty' })
const stop = api.sessions.stop, browserCreate = api.browser.create, write = api.files.write, submit = api.sessions.submitPrompt, launch = api.sessions.launchAgent
api.sessions.stop = async (...args) => { calls.stops.push(args); return stop(...args) }
api.browser.create = async (...args) => { calls.browsers.push(args); return browserCreate(...args) }
api.files.write = async (...args) => { calls.files.push(args); return write(...args) }
api.sessions.submitPrompt = async (...args) => { calls.submissions.push(args); return submit(...args) }
api.sessions.launchAgent = async (...args) => { calls.launches.push(args); return launch(...args) }
if (!restarting) {
  const attach=api.sessions.attach
  api.sessions.attach=async (...args)=>{
    const result=await attach(...args)
    return {...result,session:{...result.session,latestOutputBytes:Math.max(0,...result.replay.map(chunk=>chunk.endByte))},currentSize:{cols:80,rows:24},terminal:{type:'basic-vt',checkpoint:{runId:args[0].run.runId,throughByte:0,resizeRevision:0,size:{cols:80,rows:24}},restoreBytes:new Uint8Array(),resizes:[]}}
  }
}
const root = createRoot(document.getElementById('root')!)
let fixtureVisible = true
let fixtureHost: 'ordinary' | 'survey' | 'mote' | 'original-mote' = moteOnly ? 'original-mote' : 'ordinary'
let fixtureEntity: 'tab' | 'zone' = 'tab'
function Shell() {
  const [floating, setFloating] = usePmoTeamsTopicFloatingState()
  const tabs=useAppStore(state=>state.tabs),layouts=useAppStore(state=>state.layouts),agentFocus=useAppStore(state=>state.agentFocus)
  const targets=pmoTeamsTopicFloatingViewTargets(floating,tabs,layouts[SCRATCH_WORKSPACE_ID],agentFocus.pmo.sessionId)
  const reference = { displayWorkspaceId: workspaceId, groupId, tabId, regionId }
  const catalog = spatialCatalog(useAppStore.getState(), [])
  const zoneId = catalog.tabs.find(tab => tab.tabId === tabId)?.zoneId
  const projection: WorkbenchProjection | undefined = fixtureHost === 'survey' && zoneId ? {
    entity: fixtureEntity === 'tab' ? { kind: 'tab', tabId } : { kind: 'zone', zoneId },
    presentationId: 'survey-workbench', displayWorkspaceId: workspaceId, catalog,
    selection: [reference], onSelect() {}
  } : undefined
  const hostId = workbenchProjectionSlotId('survey-workbench-slot', reference)
  return <>{!moteOnly ? <div id="fixture-workbench" hidden={!fixtureVisible || fixtureHost === 'original-mote'} inert={!fixtureVisible || fixtureHost === 'original-mote'}>
    {projection ? <GlobalSurveySurface catalog={catalog} projection={projection} visible={fixtureVisible}
      tabViewControl={{ active: fixtureEntity === 'tab', available: true, onToggle() {} }} /> : null}
    <div className={projection ? 'workspace-workbench-slot workspace-workbench-slot--parked' : 'launcher-fixture-original'}>
      <WorkspaceWorkbench workspaceId={workspaceId} visible={fixtureVisible && fixtureHost === 'ordinary'} viewTargets={projection ? {
        [tabId]: [{ hostId, active: true, visible: fixtureVisible, surface: 'survey', reference, projection, retainedRegionId: regionId }]
      } : undefined} />
    </div></div> : null}
    <footer id="fixture-footer"><span>{useAppStore.getState().config?.workspaces.find(item => item.id === workspaceId)?.name}</span><PmoTeamsTopicEntry /></footer>
    <div className={fixtureHost === 'original-mote' ? 'launcher-fixture-original-mote' : 'workspace-workbench-slot workspace-workbench-slot--parked'}
      aria-hidden={fixtureHost !== 'original-mote'} inert={fixtureHost !== 'original-mote'}>
      <MoteWorkface workspaceId={SCRATCH_WORKSPACE_ID} topicId="launcher:design" visible={fixtureVisible && fixtureHost === 'original-mote'}>
        <WorkspaceWorkbench workspaceId={SCRATCH_WORKSPACE_ID} topicId="launcher:design" visible={fixtureVisible && fixtureHost === 'original-mote'} viewTargets={targets} />
      </MoteWorkface></div>
    <WindowOverlayHost><PmoTeamsTopicFloatingPanel floating={floating} setFloating={setFloating} /></WindowOverlayHost></>
}
const probe = {
  workspaceId, tabId, regionId, neighborId, groupId,
  readBeforeFixtureSetup: restarting ? {tabs:boot.tabs,layouts:boot.layouts,activeWorkspaceId:boot.activeWorkspaceId,sections:useLauncherState.getState().sections,drafts:useLauncherState.getState().drafts,sourceDraft:boot.agentComposerDrafts[regionId],agentDrafts:boot.agentComposerDrafts,moteTopicId:useLauncherState.getState().moteTopicId,selectedExecutor:useLauncherState.getState().executors[workspaceId],sessions:boot.sessions} : null,
  flush() { return prepareRendererUpdate('quit') },
  async bootFacts() { const state=useAppStore.getState(); return {config:state.config,snapshot:await api.sessions.snapshot(),spatial:await api.spatial.read(),scratchTopics:await api.scratch.listTopics(SCRATCH_WORKSPACE_ID),warm,neighbor} },
  async runtimeFacts() { const value=await api.sessions.snapshot();return {warm:value.sessions.find(session=>session.id===warm.id),neighbor:value.sessions.find(session=>session.id===neighbor.id)} },
  settings() { flushSync(()=>root.render(<div style={{display:'flex',width:'100%',height:'100%'}}><SettingsPanel onClose={()=>probe.scene()} /></div>)) },
  visibility(visible: boolean) { fixtureVisible = visible; flushSync(() => root.render(<Shell />)) },
  host(surface: typeof fixtureHost, entity: typeof fixtureEntity = 'tab') {
    fixtureHost = surface; fixtureEntity = entity
    if (surface === 'survey') {
      const state = useAppStore.getState(), catalog = spatialCatalog(state, [])
      const zoneId = catalog.tabs.find(tab => tab.tabId === tabId)?.zoneId
      if (!zoneId) throw new Error('The real original Launcher Zone is absent')
      const reference = { displayWorkspaceId: workspaceId, groupId, tabId, regionId }
      useAppStore.setState({ surveyZoneSelection: { zoneId, selection: [reference], active: reference },
        surveyCollectedZones: { ...state.surveyCollectedZones, [zoneId]: true }, surveySidebarCollapsed: true })
    }
    if (surface === 'mote') requestPmoTeamsTopicFloatingOpen({ targetTopicId: 'launcher:design' })
    else requestPmoTeamsTopicFloatingClose({ restoreFocus: false })
    flushSync(() => root.render(<Shell />))
  },
  documentVisibility(hidden: boolean) {
    // Controlled browser signals exercise production visibility listeners; this is not an OS window claim.
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => hidden ? 'hidden' : 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
  },
  /** Runs on states for review: preparing never settles, failed carries the original reason. */
  deviceState(state: 'preparing' | 'failed') {
    api.hosts.home = state === 'preparing' ? (() => new Promise(() => {})) as typeof api.hosts.home
      : async () => { throw new Error('Device home requires its original authenticated Host. This preview does not invent home paths.') }
  },
  /** A Settings-prepared arrangement: the Agent starts in a folder on the project's own device. */
  arrangement() {
    const state = useAppStore.getState(), tab = state.tabs[tabId]!, surface = tab.regions[regionId]!
    flushSync(() => useAppStore.setState({ tabs: { ...state.tabs, [tabId]: { ...tab, regions: { ...tab.regions, [regionId]: { ...surface, agentWorkspaceId: workspaceId } as typeof surface } } } }))
  },
  pathStyle(absolute: boolean) {
    const config = useAppStore.getState().config!
    flushSync(() => useAppStore.setState({ config: { ...config, copyPathsAsAbsolute: absolute } }))
  },
  scene({ split = false, long = false, theme = 'dark', ratio = 0.5, mount = true, executorCount = 6, devices = 1 } = {}) {
    updateThemeSelection({ ...baseConfig.appearance, appAppearance: theme })
    const config = structuredClone(baseConfig)
    config.executors = Object.fromEntries(Object.entries(config.executors).slice(0, executorCount))
    // Additional configured commands exercise the user's full catalog density, with real
    // Provider declarations and unique Executor identities at the controlled API seam.
    const declared = Object.entries(config.executors)
    for (let index = declared.length; index < executorCount; index++) {
      const [id, executor] = declared[index % declared.length]!
      config.executors[`fixture-${id}-${index}`] = { ...executor, label: `${executor.label} · ${index + 1}` }
    }
    config.workspaces = config.workspaces.map(item => item.id === workspaceId ? { ...item,
      name: long ? 'AgentMux · distributed runtime & workspace orchestration' : 'AgentMux',
      path: workspace.path } : item)
    config.hosts = config.hosts.map(host => host.id === workspace.hostId ? { ...host, label: long ? 'Local development · engineering workstation' : 'This Mac' } : host)
    // Exactly `devices` configured devices: one shows the common page without Runs on; more
    // bring the Agent section's Runs on field onto the start page.
    const others = config.hosts.filter(host => host.id !== workspace.hostId).slice(0, Math.max(0, devices - 1))
    config.hosts = [...config.hosts.filter(host => host.id === workspace.hostId), ...others]
    config.workspaces = config.workspaces.filter(item => config.hosts.some(host => host.id === item.hostId))
    const detections = Object.fromEntries(Object.entries(config.executors).map(([executorId, executor]) => [executorDetectionKey(workspace.hostId, executorId), {
      state: 'ready' as const, input: { executorId, providerId: executor.providerId, command: executor.command, host: config.hosts.find(host => host.id === workspace.hostId)! },
      result: { availability: 'available', executable: executor.command }, detail: 'Controlled preview detection result' }]))
    let tab = createWorkbenchTab(tabId, { regionId, kind: 'launcher', workspaceId })
    if (split) tab = addWorkbenchRegion(tab, regionId, 'right', { regionId: neighborId, kind: 'terminal', phase: 'attached', workspaceId, sessionId: neighbor.id })
    tab = { ...tab, layout: { ...tab.layout, root: tab.layout.root.type==='split'?{...tab.layout.root,ratio}:tab.layout.root, activeRegionId: regionId } }
    const state = useAppStore.getState()
    flushSync(() => useAppStore.setState({ config, sessions: [...agents, neighbor], executorDetections: detections,
      tabs: { ...Object.fromEntries(Object.entries(state.tabs).filter(([, item]) => item.workspaceId !== workspaceId)), [tabId]: tab },
      layouts: { ...state.layouts, [workspaceId]: createWorkspaceLayout(groupId, [tabId]) }, activeWorkspaceId: workspaceId,
      mainSurface: 'workbench', loading: false, retainedSpatialFocus: null, workbenchNavigationInputPolicy: null, workbenchSpaceSelection: null,
      warmTerminals: { [warmTerminalKey(warmWorkspace.hostId, warmWorkspace.path)]: [{ key: warmTerminalKey(warmWorkspace.hostId, warmWorkspace.path), ownerLauncherId: `region:${regionId}`, session: warm, ready: Promise.resolve(warm) }] },
      recoveryCandidates: agents.map(session => ({ agentSessionId: session.id, hostId: session.hostId, workspacePath: session.workspacePath,
        providerId: session.providerId!, executorId: session.executorId!, capabilities: session.capabilities, label: session.label,
        createdAt: session.createdAt, updatedAt: session.updatedAt, run: session.control.run })),
      agentNames: { ...state.agentNames, [agents[0]!.id]: 'Runtime architecture', [agents[1]!.id]: 'Renderer composition' },
      agentComposerDrafts: { [regionId]: 'Review the launch experience and preserve the original working context.\nFocus on clear runtime facts and small Region usability.', ...state.agentComposerDrafts } }))
    if (mount) flushSync(() => root.render(<Shell />))
  },
  async motes() {
    const state = useAppStore.getState()
    await api.scratch.ensureMote(SCRATCH_WORKSPACE_ID, PMO_TEAMS_TOPIC_ID)
    await api.scratch.renameTitle(SCRATCH_WORKSPACE_ID, PMO_TEAMS_TOPIC_ID, 'Mote')
    await api.scratch.ensureMote(SCRATCH_WORKSPACE_ID, 'launcher:design')
    await api.scratch.renameTitle(SCRATCH_WORKSPACE_ID, 'launcher:design', 'Design & implementation partner with a long readable name')
    await state.openScratchTopic(PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, { reveal: false })
    await state.openScratchTopic('launcher:design', SCRATCH_WORKSPACE_ID, { reveal: false })
    await state.refreshScratchTopics(SCRATCH_WORKSPACE_ID, true)
    const current = useAppStore.getState()
    const drafts = { ...current.agentComposerDrafts }
    for (const tab of Object.values(current.tabs).filter(tab => tab.workspaceId === SCRATCH_WORKSPACE_ID)) {
      const region = tab.regions[tab.layout.activeRegionId]
      if (region?.kind === 'launcher') drafts[region.regionId] = 'Existing Mote draft must stay unsent.'
    }
    useAppStore.setState({ agentComposerDrafts: drafts })
  },
  editNote(text: string) {
    const node = document.querySelector<HTMLElement & { editor: Editor }>(`[data-workbench-region-id="${regionId}"] .launcher-note-composer .tiptap`)
    if (!node?.editor) throw new Error('Actual Note editor is absent')
    node.editor.commands.setContent(draftDocument(text)); node.editor.commands.focus()
  },
  terminalFacts() { const records=(window as any).launchpadTerminals??[];const node=document.querySelector(`[data-workbench-region-id="${regionId}"] .launch-terminal__body .xterm`);const actual=records.find((item:any)=>item.element===node&&!item.disposed);if(!actual)return null;const buffer=actual.buffer.active;return {rows:actual.rows,cols:actual.cols,fontSize:actual.options.fontSize,fontFamily:actual.options.fontFamily,lines:Array.from({length:actual.rows},(_,index)=>buffer.getLine(buffer.viewportY+index)?.translateToString(true)??'')} },
  moteLauncher() { const tab=Object.values(useAppStore.getState().tabs).find(tab=>tab.workspaceId===SCRATCH_WORKSPACE_ID&&tab.topicId==='launcher:design');return tab ? [...document.querySelectorAll<HTMLElement>('[data-mote-workface="launcher:design"] [data-workbench-region-id] .launch-surface')].find(node=>node.closest('[data-workbench-region-id]')?.getAttribute('data-workbench-region-id')===tab.layout.activeRegionId&&getComputedStyle(node).visibility==='visible'&&node.getBoundingClientRect().width>0)??null:null },
  moteTerminalFacts() { const records=(window as any).launchpadTerminals??[];const node=probe.moteLauncher()?.querySelector('.launch-terminal__body .xterm');const actual=records.find((item:any)=>item.element===node&&!item.disposed);if(!actual)return null;const buffer=actual.buffer.active;return {rows:actual.rows,cols:actual.cols,fontSize:actual.options.fontSize,fontFamily:actual.options.fontFamily,lines:Array.from({length:actual.rows},(_,index)=>buffer.getLine(buffer.viewportY+index)?.translateToString(true)??'')} },
  facts() {
    const state = useAppStore.getState(), launcher = useLauncherState.getState()
    const candidate = Object.values(state.warmTerminals).flat().find(item => item.session?.control.run.runId === warm.control.run.runId)
    return { sections: launcher.sections[workspaceId], allSections: launcher.sections, drafts: launcher.drafts[`region:${regionId}`], selectedExecutor: launcher.executors[workspaceId], moteTopicId: launcher.moteTopicId,
      sourceDraft: state.agentComposerDrafts[regionId], agentDrafts: state.agentComposerDrafts, activeWorkspaceId: state.activeWorkspaceId,
      tab: state.tabs[tabId], layout: state.layouts[workspaceId], warmRun: candidate?.session?.control.run.runId,
      originalWarmRun: warm.control.run.runId, originalWarmSession: warm.id, observedWarmRun: state.sessions.find(session => session.id === warm.id)?.control.run.runId,
      warmOwner: candidate?.ownerLauncherId, warmKey: candidate?.key, warmPath: candidate?.session?.workspacePath, neighborRun: neighbor.control.run.runId, observedNeighborRun: state.sessions.find(session => session.id === neighbor.id)?.control.run.runId, calls, floating: readPmoTeamsTopicFloatingState(),
      storageBytes: localStorage.getItem('agentmux-launcher'), workbenchStorageBytes: localStorage.getItem('agentmux-workbench-v1'), persistenceIssue: launcher.persistenceIssue }
  },
  moteHostFacts() {
    const state = useAppStore.getState()
    return { workspace: state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID),
      snapshot: state.scratchTopicSnapshots[SCRATCH_WORKSPACE_ID],
      tabs: Object.values(state.tabs).filter(tab => tab.workspaceId === SCRATCH_WORKSPACE_ID),
      hosts: [...document.querySelectorAll('.mote-workface')].map(node => ({ identity: node.getAttribute('data-mote-workface'), launchers: node.querySelectorAll('.launch-surface').length })) }
  },
  geometry() {
    const region = fixtureHost === 'mote'
      ? probe.moteLauncher()!.closest<HTMLElement>('[data-workbench-region-id]')!
      : fixtureHost === 'original-mote'
      ? probe.moteLauncher()!.closest<HTMLElement>('[data-workbench-region-id]')!
      : document.querySelector<HTMLElement>(`[data-workbench-region-id="${regionId}"]`)!
    const surface = region.querySelector<HTMLElement>('.launch-surface')!
    const box = (e: Element) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom } }
    return { region: box(region), surface: box(surface), clientWidth: surface.clientWidth, scrollWidth: surface.scrollWidth,
      clientHeight: surface.clientHeight, scrollHeight: surface.scrollHeight,
      controls: [...surface.querySelectorAll('button,input,[role="textbox"]')].map(e => ({ label: e.getAttribute('aria-label') ?? e.textContent?.trim(), box: box(e) })) }
  }
}
Object.assign(window, { launchpad: probe })
if (restarting) flushSync(()=>root.render(<Shell />)); else if (moteOnly) {
  // This independent scenario begins at an already confirmed real Mote owner.
  // An unrelated temporary empty Group before directory/Tab discovery is not its host.
  probe.scene({ mount: false }); await probe.motes(); flushSync(()=>root.render(<Shell />))
} else probe.scene()
