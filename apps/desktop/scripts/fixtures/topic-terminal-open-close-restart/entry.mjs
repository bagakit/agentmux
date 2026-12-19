import { checkpointTerminalViewReadings } from '../../../src/renderer/src/lib/terminal-view-observation'
import { createElement } from 'react'
import { createClientUiRoot as createRoot } from '../../../test/helpers/client-ui-render'
import { App } from '../../../src/renderer/src/App'
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import { createRendererSessionEvents } from '../../../src/renderer/src/lib/session-events'
import { createWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'
import { createWorkspaceLayout, splitWorkbenchRegion } from '@agentmux/layout'
import { focusExecution } from '../../../src/renderer/src/lib/agent-focus'
import { projectPersistedWorkbench } from '../../../src/renderer/src/lib/workbench-persistence'
import { desktopSpatialGraph } from '../../../src/renderer/src/lib/desktop-spatial-state'
import { workbenchProjectionSlotId } from '../../../src/renderer/src/lib/workbench-projection'
import { requestPmoTeamsTopicFloatingOpen, requestPmoTeamsTopicFloatingClose } from '../../../src/renderer/src/lib/pmo-teams-topic-floating'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, scratchTopicPhysicalPath } from '@agentmux/host/mote-model'
import { topicSpatialAddress } from '../../../src/shared/space-addresses'
import '../../../src/renderer/src/styles/index.css'
window.terminals = []
const request = window.topicTerminalBoundary.request
const setup = await request('setup')
const workspace = setup.config.workspaces[0]
window.topicTerminalMoteSlotId = prefix => workbenchProjectionSlotId(prefix,
  { displayWorkspaceId: workspace.id, groupId: 'original-group', tabId: 'mote-tab' })
const floatingStorageKey = 'agentmux.leader-topic-floating.v1'
if (setup.phase === 'seed') window.localStorage.setItem(floatingStorageKey, JSON.stringify({
  open: true, targetTabId: 'mote-tab', maximized: false,
  position: { left: 80, top: 72 }, size: { width: 720, height: 520 }
}))
window.topicTerminalSavedFloating = () => JSON.parse(window.localStorage.getItem(floatingStorageKey) ?? 'null')
window.topicTerminalFloatingAtStartup = window.topicTerminalSavedFloating()
window.topicTerminalClose = request => useAppStore.getState().executeWorkbenchClose(request)
api.workbenchClose.call = (method, input) => request('workbench-close', method, input)
api.config.get = async () => setup.config
api.spatial.read = () => request('spatial-read')
api.spatial.commit = input => request('spatial-commit', input)
api.spatial.retainLabels = values => request('spatial-labels', values)
api.spatial.onChange = window.topicTerminalBoundary.onSpatialChange
api.providers.list = async options => options?.observation ? { catalog: [], warnings: [] } : []
api.demands.list = async () => []
api.sessions.snapshot = async () => request('snapshot')
api.sessions.launchTerminal = async input => request('launch', input)
api.sessions.attach = async (control, afterByte, reading) => request('attach', control, afterByte, reading)
api.sessions.detach = async id => request('detach', id)
api.sessions.replay = async (id, afterByte, throughByte) => request('replay', id, afterByte, throughByte)
api.sessions.resize = async (id, cols, rows) => request('resize', id, cols, rows)
api.sessions.write = async (control, data, source) => request('write', control, data, source)
api.sessions.stop = async control => request('stop', control)
api.sessions.refresh = async control => request('refresh', control)
window.topicEventCounts = { raw: {}, delivered: {}, tracking: false }
const onEvent = createRendererSessionEvents(listener => window.topicTerminalBoundary.onEvent(event => {
  if (window.topicEventCounts.tracking && event.event.type === 'terminal-output') {
    const id = event.event.run.runId; window.topicEventCounts.raw[id] = (window.topicEventCounts.raw[id] ?? 0) + 1
  }
  listener(event)
}), (hostId, runId, active) => { void request('terminal-demand', hostId, runId, active) })
api.sessions.onEvent = (listener, control) => onEvent(event => {
  if (window.topicEventCounts.tracking && event.event.type === 'terminal-output') {
    const id = event.event.run.runId; window.topicEventCounts.delivered[id] = (window.topicEventCounts.delivered[id] ?? 0) + 1
  }
  listener(event)
}, control)
api.ui.readTerminalRegionReading = regionId => request('read-reading', regionId)
api.ui.writeTerminalRegionReading = (regionId, record) => request('write-reading', regionId, record)
window.checkpointReadings = checkpointTerminalViewReadings
window.firstLine = () => {
  const buffer = window.originalTopicTerminal.buffer.active
  return buffer.getLine(buffer.viewportY)?.translateToString(true)
}
api.ui.requestStorageFlush = async () => request('flush')
api.scratch.readTopic = async (id, topic) => request('topic', id, topic)
api.scratch.listTopics = async id => request('topics', id)
api.scratch.ensureTopic = async (id, topic) => request('ensure-topic', id, topic)
api.scratch.ensureMote = async (id, topic) => request('ensure-mote', id, topic)
api.topics.call = (method, params) => request('topic-call', method, params)
api.spaceObjects.appearance = target => request('object-appearance', target)
api.files.readDirectory = async () => []
api.files.observe = async () => {}
api.files.unobserve = async () => {}
// A saved floating target refers to a durable workface that already exists before App mounts.
// Seed that existing Mote Run once, then let the real main launcher prewarm and ordinary Topic
// open claim its own Run through production store owners.
let seededMote
if (setup.phase === 'seed') {
  const mote = await api.scratch.ensureMote(workspace.id, PMO_TEAMS_TOPIC_ID)
  const space = topicSpatialAddress(setup.config, mote)
  if (!space) throw new Error('Private Mote must have its original confirmed spatial address')
  const session = await api.sessions.launchTerminal({ hostId: 'local', workspacePath: scratchTopicPhysicalPath(workspace, mote) })
  const launcher = { ...createWorkbenchTab('mote-launcher-tab', { regionId: 'mote-launcher-region', kind: 'launcher', workspaceId: workspace.id }), topicId: PMO_TEAMS_TOPIC_ID, space }
  const tab = { ...createWorkbenchTab('mote-tab', { regionId: 'mote-region', kind: 'terminal', phase: 'attached', workspaceId: workspace.id, sessionId: session.id }), topicId: PMO_TEAMS_TOPIC_ID, space }
  const layout = createWorkspaceLayout('original-group', [launcher.id, tab.id])
  layout.groups[0].activeTabId = null
  layout.groups[0].recentTabIds = []
  seededMote = { session, launcher, tab }
  // The original durable workface belongs to Core. A Renderer-only preference
  // record cannot supply the execution Host for a saved Region during recovery.
  const graph = desktopSpatialGraph({ config: setup.config, tabs: { [launcher.id]: launcher, [tab.id]: tab },
    layouts: { [workspace.id]: layout }, sessions: [session], spaceZoneBindings: {}, spatialRequests: {} }, [mote])
  const original = graph.regions.find(region => region.regionId === 'mote-region')
  if (original?.runId !== session.control.run.runId || original.execution?.hostId !== session.hostId)
    throw new Error('Private saved Mote must retain the exact Core Run and execution Host')
  await api.spatial.commit({ expectedRevision: 0, graph })
  const { name, version } = useAppStore.persist.getOptions()
  window.localStorage.setItem(name, JSON.stringify({ version, state: {
    restoredWorkbench: projectPersistedWorkbench({ tabs: { [launcher.id]: launcher, [tab.id]: tab }, layouts: { [workspace.id]: layout } }),
    activeWorkspaceId: workspace.id, mainSurface: 'workbench', toolsOpen: false, projectRailOpen: false
  } }))
}
const initialize = useAppStore.getState().initialize
useAppStore.setState({ initialize: async () => {
  const dispose = await initialize()
  if (setup.phase === 'seed') {
    // The real creation owner must bind its canonical topics/ identity before
    // the existing Terminal lifecycle starts. Scratch is a separate logical root.
    const created = await useAppStore.getState().createScratchTopic()
    const fact = (await api.topics.call('topic.inspect', { topicId: created.id })).topic
    const born = Object.values(useAppStore.getState().tabs).find(tab => tab.topicId === created.id)
    if (!born || born.space?.zoneId !== fact.zoneId || created.physicalDirectoryPath !== fact.directoryPath)
      throw new Error('Created Topic must use its original owner-confirmed identity')
    await Promise.all([useAppStore.getState().openScratchTopic(created.id), useAppStore.getState().openScratchTopic(created.id)])
    const ordinary = Object.values(useAppStore.getState().tabs).find(tab => tab.topicId === created.id)
    if (!ordinary || Object.values(ordinary.regions).length !== 1) throw new Error('One default Topic Region required')
    window.topicDefault = { topicId: created.id, zoneId: fact.zoneId, directoryPath: fact.directoryPath, tabId: ordinary.id, regionId: ordinary.layout.activeRegionId,
      sessionId: ordinary.regions[ordinary.layout.activeRegionId].sessionId }
    const second = await api.sessions.launchTerminal({ hostId: 'local', workspacePath: workspace.path })
    const split = { ...ordinary, layout: splitWorkbenchRegion(ordinary.layout, ordinary.layout.activeRegionId, 'right', 'secondary-region'),
      regions: { ...ordinary.regions, 'secondary-region': { regionId: 'secondary-region', kind: 'terminal', phase: 'attached', workspaceId: workspace.id, sessionId: second.id } } }
    split.layout.root.ratio = 0.61
    const { session: moteSession, launcher: moteLauncher, tab: mote } = seededMote
    const closeSession = await api.sessions.launchTerminal({ hostId: 'local', workspacePath: workspace.path })
    const close = { ...createWorkbenchTab('close-tab', { regionId: 'close-region', kind: 'terminal', phase: 'attached', workspaceId: workspace.id, sessionId: closeSession.id }), topicId: created.id }
    const layout = createWorkspaceLayout('original-group', [ordinary.id, moteLauncher.id, mote.id, close.id])
    layout.groups[0].activeTabId = ordinary.id
    useAppStore.setState({ sessions: [await request('resolve', window.topicDefault.sessionId), second, moteSession, closeSession],
      tabs: { [split.id]: split, [moteLauncher.id]: moteLauncher, [mote.id]: mote, [close.id]: close }, layouts: { [workspace.id]: layout },
      agentFocus: focusExecution(useAppStore.getState().agentFocus, window.topicDefault.sessionId),
      activeWorkspaceId: workspace.id, mainSurface: 'workbench', agentComposerDrafts: { 'untouched-draft': 'An unsent draft remains' }, toolsOpen: false, projectRailOpen: false })
    await request('save-ids', { ...window.topicDefault, moteId: moteSession.id, secondId: second.id, closeId: closeSession.id })
  }
  window.topicTerminalReady = true
  return dispose
} })
window.topicTerminalState = () => {
  const state = useAppStore.getState()
  const workbench = projectPersistedWorkbench(state)
  return { tabs: workbench.tabs, layouts: workbench.layouts, focus: state.agentFocus, drafts: state.agentComposerDrafts,
    sessions: state.sessions.map(session => ({ id: session.id, state: session.processState, run: session.control.run })),
    activeWorkspaceId: state.activeWorkspaceId, mainSurface: state.mainSurface, error: state.error }
}
window.topicTerminalUi = () => ({
  regions: [...document.querySelectorAll('[data-workbench-region-id]')].map(node => node.dataset.workbenchRegionId).sort(),
  terminals: window.terminals.filter(terminal => terminal.element?.isConnected).map(terminal => ({ regionId: terminal.element.closest('[data-workbench-region-id]')?.dataset.workbenchRegionId,
    visible: (() => { const rect = terminal.element.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.x < innerWidth && rect.y < innerHeight && getComputedStyle(terminal.element).visibility !== 'hidden' })(),
    baseY: terminal.buffer.active.baseY, viewportY: terminal.buffer.active.viewportY, rows: terminal.rows,
    point: (() => { const rect = terminal.element.getBoundingClientRect(); return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } })() })),
  sessionPanes: document.querySelectorAll('.agent-surface').length,
  close: [...document.querySelectorAll('.workbench-tab__close,.workbench-region__close')].map(button => ({ label: button.getAttribute('aria-label'), opacity: getComputedStyle(button).opacity })),
  floating: {
    open: document.querySelector('[data-pmo-teams-topic-floating]')?.matches(':popover-open') === true,
    saved: window.topicTerminalSavedFloating(),
    activeTabIds: [...document.querySelectorAll('[data-pmo-teams-topic-floating] .workbench-tab--active')].map(button => button.dataset.workbenchTabId)
  }
})
window.topicTerminalOpenFloat = () => requestPmoTeamsTopicFloatingOpen({ targetTabId: 'mote-tab' })
window.topicTerminalCloseFloat = () => requestPmoTeamsTopicFloatingClose({ restoreFocus: false })
window.topicTerminalBoard = () => useAppStore.getState().setMainSurface('board')
window.topicTerminalWorkbench = () => useAppStore.getState().setMainSurface('workbench')
window.topicTerminalRestoreWorkspace = () => useAppStore.setState({ activeWorkspaceId: workspace.id, mainSurface: "workbench" })
window.topicTerminalNoWorkspace = () => useAppStore.setState({ mainSurface: 'board', activeWorkspaceId: null })
createRoot(document.getElementById('root')).render(createElement(App))
