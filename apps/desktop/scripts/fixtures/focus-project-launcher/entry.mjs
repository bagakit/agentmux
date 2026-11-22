import { createElement } from 'react'
import { createClientUiRoot } from '../../../test/helpers/client-ui-render'
import { App } from '../../../src/renderer/src/App'
import { useAppStore, prepareRendererUpdate, checkpointSpatialWorkbench } from '../../../src/renderer/src/store'
import { checkpointLauncherState, useLauncherState } from '../../../src/renderer/src/lib/launcher-state'
import { focusLauncherId } from '../../../src/renderer/src/lib/focus-project-launcher'
import { api } from '../../../src/renderer/src/lib/api'
import { createRendererSessionEvents } from '../../../src/renderer/src/lib/session-events'
import { createWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'
import { desktopSpatialGraph } from '../../../src/renderer/src/lib/desktop-spatial-state'
import { projectPersistedWorkbench } from '../../../src/renderer/src/lib/workbench-persistence'
import { updateThemeSelection } from '@agentmux/client-ui/theme'
import { createWorkspaceLayout, splitWorkbenchRegion } from '@agentmux/layout'
import '../../../src/renderer/src/styles/index.css'

const request = window.projectHistoryBoundary.request
const setup = await request('setup')
const [alpha, beta, betaWorktree] = setup.config.workspaces
api.config.get = async () => setup.config
api.demands.list = async () => []
api.scratch.listTopics = async () => []
api.workspaces.listBranches = async id => ({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: setup.config.workspaces.find(workspace => workspace.id === id).path })
api.executors.detect = async () => ({ codex: { state: 'ready', command: 'codex' } })
api.sessions.snapshot = () => request('snapshot')
api.sessions.launchAgent = async input => {
  const result = await request('launch-agent', input)
  if (result.failure) throw Object.assign(new Error(result.failure.message), result.failure)
  return result
}
api.sessions.launchTerminal = input => request('launch-terminal', input)
api.sessions.onEvent = createRendererSessionEvents(window.projectHistoryBoundary.onEvent)
for (const name of ['attach', 'detach', 'replay', 'resize', 'timeline', 'historySources', 'refresh', 'resolve']) {
  api.sessions[name] = (...args) => request(name, ...args)
}
api.spatial.read = () => request('spatial-read')
api.spatial.commit = input => request('spatial-commit', input)
api.spatial.retainLabels = () => request('spatial-read')
api.ui.readWorkbenchState = () => request('user-read')
let userWriteRevision = 0
api.ui.writeWorkbenchState = async value => {
  const revision = ++userWriteRevision
  const { writeRevision, ...confirmed } = await request('user-write', { value, writeRevision: revision })
  if (writeRevision !== revision) throw new Error('The private Main save acknowledgement answered another revision')
  return confirmed
}
api.ui.importWorkbenchState = value => request('user-import', value)
api.ui.requestStorageFlush = () => request('flush')

// The 22-code-unit Beta tail puts the final emoji across the preview's 23-unit cut.
const savedPrefix = 'Review the retained plan and compare delivery receipts 👩‍💻before publishing'
const savedAliases = [
  { zoneId: 'beta-separate-context', field: 'prompt', value: savedPrefix + ' Alpha' },
  { zoneId: 'beta-retained-context', field: 'prompt', value: savedPrefix + ' Alpha' },
  { zoneId: 'beta-overlapping-draft', field: 'prompt', value: savedPrefix + ' Beta' },
  { zoneId: 'beta-empty-draft', field: 'note', value: 'A note without an Agent prompt' }
]

if (['seed', 'mutation', 'duplicate-location', 'wrong-pane-preview', 'duplicate-draft-label', 'repeated-location-resolution'].includes(setup.phase)) {
  const makeTab = (workspace, session) => createWorkbenchTab(workspace.id + '-tab', {
    regionId: workspace.id + '-region', kind: 'agent', phase: 'attached', workspaceId: workspace.id, sessionId: session.id
  })
  const [first, second] = setup.originals
  const left = makeTab(alpha, first), right = makeTab(beta, second)
  right.name = 'Review changes'
  left.layout = splitWorkbenchRegion(left.layout, 'alpha-region', 'right', 'alpha-file')
  left.regions['alpha-file'] = { regionId: 'alpha-file', kind: 'file', workspaceId: alpha.id, path: 'README.md' }
  left.layout.activeRegionId = 'alpha-region'
  const tabs = { [left.id]: left, [right.id]: right }
  const betaLayout = createWorkspaceLayout('beta-group', [right.id])
  for (const id of ['beta-upper-middle', 'beta-middle', 'beta-lower-middle', 'beta-second-group']) {
    const pane = createWorkspaceLayout(id)
    betaLayout.root = { type: 'split', direction: 'vertical', first: betaLayout.root, second: pane.root, ratio: 0.7 }
    betaLayout.groups.push(pane.groups[0])
  }
  const layouts = { alpha: createWorkspaceLayout('alpha-group', [left.id]), beta: betaLayout,
    [betaWorktree.id]: createWorkspaceLayout('beta-feature-group') }
  const snapshot = await api.sessions.snapshot()
  const originalSpatial = await api.spatial.read()
  const graph = desktopSpatialGraph({ ...useAppStore.getState(), config: setup.config, sessions: snapshot.sessions, tabs, layouts }, [])
  const betaZone = graph.zones.find(zone => zone.workspaceId === beta.id)
  if (!betaZone) throw new Error('The registered Beta Zone is required for the location regression')
  const betaBindings = graph.bindings.filter(binding => binding.zoneId === betaZone.zoneId)
  for (const { zoneId } of savedAliases) {
    graph.zones.push({ ...betaZone, zoneId })
    graph.bindings.push(...betaBindings.map(binding => ({ ...binding, zoneId })))
  }
  await api.spatial.commit({
    expectedRevision: originalSpatial?.revision ?? 0,
    graph
  })
  const { name, version } = useAppStore.persist.getOptions()
  localStorage.setItem(name, JSON.stringify({ version, state: {
    restoredWorkbench: projectPersistedWorkbench({ tabs, layouts }),
    activeWorkspaceId: alpha.id, mainSurface: 'agents', toolsOpen: false, projectRailOpen: false,
    agentComposerDrafts: { 'alpha-region': 'Original Agent draft' }
  } }))
}

let locationResolutions = 0
window.addEventListener('focus-launcher-proof-resolve', () => { locationResolutions++ })
window.focusLauncherProof = {
  locationResolutions: () => locationResolutions,
  updateUnrelatedStore() {
    useAppStore.setState(state => ({ timelines: { ...state.timelines } }))
  },
  retainAliasDrafts(ready) {
    return savedAliases.map(({ zoneId, field, value }) => {
      const id = focusLauncherId({ workspaceId: beta.id, displayWorkspaceId: beta.id, hostId: beta.hostId,
        path: beta.path, zoneId, groupId: 'beta-group' })
      if (!useLauncherState.getState().setDraft(id, field, ready ? value : '')) throw Error('The fixture could not retain the original draft')
      return { id, prompt: field === 'prompt' ? value : '' }
    })
  },
  theme(appAppearance) { updateThemeSelection({ themeId: 'graphite', appAppearance }) },
  facts() {
    const state = useAppStore.getState()
    return { mainSurface: state.mainSurface, selected: state.workbenchSpaceSelection, tabs: state.tabs, layouts: state.layouts,
      pending: Object.fromEntries(Object.entries(state.pendingAgentLaunches).map(([id, item]) => [id, item.request])),
      drafts: state.agentComposerDrafts, focus: state.agentFocus.execution,
      ready: !state.loading, error: state.error }
  },
  async flush() {
    await checkpointLauncherState()
    await checkpointSpatialWorkbench()
    await prepareRendererUpdate()
    await request('flush')
  }
}
createClientUiRoot(document.getElementById('root')).render(createElement(App))
