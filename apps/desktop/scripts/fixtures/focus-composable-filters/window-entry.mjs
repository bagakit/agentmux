import { createElement } from 'react'
import { createClientUiRoot } from '../../../test/helpers/client-ui-render'
import { createWorkspaceLayout } from '@agentmux/layout'
import { App } from '../../../src/renderer/src/App'
import { api } from '../../../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'
import { desktopSpatialGraph } from '../../../src/renderer/src/lib/desktop-spatial-state'
import { useAppStore, prepareRendererUpdate } from '../../../src/renderer/src/store'
import { fixturePath } from '../../lib/fixture-values.mjs'
import '../../../src/renderer/src/styles/index.css'

const query = new URLSearchParams(location.search)
const phase = query.get('phase'), now = Number(query.get('now')), visit = Number(query.get('visit'))
Date.now = () => now
const errors = [], controls = []
window.addEventListener('error', event => errors.push(event.message))
window.addEventListener('unhandledrejection', event => errors.push(String(event.reason)))
window.presentationLeaves = { mounts: [], unmounts: [] }
const config = await api.config.get(), snapshot = await api.sessions.snapshot()
const { name, version } = useAppStore.persist.getOptions()
const workspace = { id: 'history-project', hostId: 'local', kind: 'folder', path: fixturePath('window-restart'), name: 'Timeline review' }
const sessionKey = 'fixture-original-session', spatialKey = 'fixture-spatial-owner'
const saved = () => JSON.parse(localStorage.getItem(name))?.state
const initial = saved()
const tabId = 'history-tab', regionId = 'history-region'
let seedCount = 0
if (phase === 'seed') {
  if (initial || localStorage.getItem(sessionKey)) throw new Error('Expected a fresh private profile')
  const base = snapshot.sessions.find(value => value.kind === 'agent')
  if (!base?.control?.run?.runId) throw new Error('Expected a typed preview Agent')
  const session = { ...base, workspacePath: workspace.path, label: 'Review persisted timeline' }
  localStorage.setItem(sessionKey, JSON.stringify(session))
  const tab = createWorkbenchTab(tabId, { workspaceId: workspace.id, regionId, kind: 'agent', phase: 'attached', sessionId: session.id }, session.label)
  const graph = desktopSpatialGraph({
    ...useAppStore.getState(), config: { ...config, workspaces: [workspace] }, sessions: [session], activeWorkspaceId: workspace.id,
    tabs: { [tabId]: tab }, layouts: { [workspace.id]: createWorkspaceLayout('history-group', [tabId]) }
  }, [])
  localStorage.setItem(spatialKey, JSON.stringify(graph))
  const identity = { name: session.label, kind: 'agent', hostId: session.hostId, providerId: session.providerId, workspacePath: workspace.path, project: { id: workspace.id, name: workspace.name } }
  // The first launch supplies a pre-existing visit and workface, never a time window.
  localStorage.setItem(name, JSON.stringify({ version, state: {
    mainSurface: 'agents', activeWorkspaceId: workspace.id, toolsOpen: false, projectRailOpen: false, focusTimelineHeight: 270,
    focusTimelineRuler: { timeZone: 'UTC' },
    agentFocus: { execution: { sessionId: session.id, history: [{ sessionId: session.id, focusedAt: visit, identity }] }, pmo: { sessionId: null } },
    agentComposerDrafts: { [session.id]: 'Retain the unsent review' }
  } }))
  seedCount++
} else if (!initial) throw new Error('Original profile missing at restart')

// The preview spatial API only keeps its graph in memory. Back that separate owner
// with the same private profile. App preferences and visits use the unmodified Store.
const originalGraph = JSON.parse(localStorage.getItem(spatialKey))
await api.spatial.commit({ expectedRevision: 0, graph: originalGraph })
const commit = api.spatial.commit
api.spatial.commit = async input => {
  const result = await commit(input)
  localStorage.setItem(spatialKey, JSON.stringify(result.graph))
  return result
}
const session = JSON.parse(localStorage.getItem(sessionKey))
api.config.get = async () => ({ ...config, workspaces: [workspace] })
api.sessions.snapshot = async () => ({ ...snapshot, sessions: [session], timelines: {}, recoveryCandidates: [] })
api.scratch.listTopics = async () => []
api.workspaces.listBranches = async () => ({ kind: 'not-a-git-repository', hostId: workspace.hostId, workspacePath: workspace.path })
api.sessions.historySources = async () => ({ sources: [{ hostId: session.hostId, agentSessionId: session.id, state: 'active',
  history: { providerId: session.providerId, executorId: session.executorId, workspacePath: workspace.path, createdAt: session.createdAt } }], warnings: [] })
// The normal startup reader checks the original Run before it can reattach.
// The default preview recovery would mint a different Run.
const startup = []
api.sessions.recover = async (control, workspacePath, _operationId, request) => {
  startup.push({ control, workspacePath, request })
  if (request?.trigger !== 'startup' || control?.run?.runId !== session.control.run.runId || workspacePath !== session.workspacePath)
    throw new Error('Unexpected startup recovery')
  return { kind: 'reattachable', session: structuredClone(session) }
}
for (const method of ['launchAgent', 'launchTerminal', 'stop', 'resume', 'write', 'interrupt']) {
  api.sessions[method] = async () => { controls.push(method); throw new Error('Unexpected Session control ' + method) }
}

function facts() {
  const state = useAppStore.getState(), pane = document.querySelector('[data-fixture-session]')
  const timeline = document.querySelector('.recent-focus')
  return {
    choice: state.focusTimelineWindow, start: Number(timeline?.dataset.windowStart), end: Number(timeline?.dataset.windowEnd),
    following: timeline?.querySelector('[aria-label="Return to current focus window"]')?.getAttribute('aria-pressed'),
    hours: timeline?.querySelector('[aria-label="Focus window size"]')?.value, date: timeline?.querySelector('input[type=datetime-local]')?.value,
    identity: {
      workspace: state.activeWorkspaceId, session: state.agentFocus.execution.sessionId, control: state.sessions.find(item => item.id === session.id)?.control,
      history: state.agentFocus.execution.history, pane: pane && { ...pane.dataset }, draft: pane?.querySelector('textarea')?.value
    },
    visible: [...document.querySelectorAll('[data-focused-at]')].map(node => Number(node.dataset.focusedAt)),
    errors, controls, startup
  }
}
window.timelineRestart = {
  seedCount, initial: initial?.focusTimelineWindow, facts,
  ready: () => !useAppStore.getState().loading && useAppStore.getState().sessions.some(value => value.id === session.id) && !!document.querySelector('.recent-focus select') && !!document.querySelector('[data-fixture-session] textarea'),
  async flush() { await prepareRendererUpdate('quit'); return saved()?.focusTimelineWindow }
}
createClientUiRoot(document.getElementById('root')).render(createElement(App))
