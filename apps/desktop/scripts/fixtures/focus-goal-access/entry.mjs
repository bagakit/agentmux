import { createElement } from 'react'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import { createAgentInformationRoot } from '../../../test/helpers/agent-information-root'
import { GlobalFocusSurface } from '../../../src/renderer/src/components/GlobalFocusSurface'
import { useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import { fixturePath } from '../../lib/fixture-values.mjs'
import '../../../src/renderer/src/styles/index.css'

const config = await api.config.get()
const snapshot = await api.sessions.snapshot()
const original = snapshot.sessions.find(session => session.kind === 'agent')
const workspace = { ...config.workspaces[0], id: 'release', name: 'Release engineering', hostId: 'local', path: fixturePath('private/release') }
const now = Date.now()
const work = [
  ['release', 'Release quality review', 'working', 'Checking the release report against the deployment records.'],
  ['mobile', 'Mobile smoke tests', 'working', 'Checking the upgrade path for returning users.'],
  ['data', 'Reconcile test data', 'done', 'The sample counts match the release manifest.'],
  ['docs', 'Update release notes', 'done', 'The rollout checklist is ready for review.']
]
const sessions = work.map(([id, label, state]) => ({
  ...original, id, label, hostId: workspace.hostId, workspacePath: workspace.path, processState: 'running', pendingInteraction: undefined,
  status: { state, source: 'native-hook', observedAt: now }, semanticStatus: { state, source: 'native-hook', observedAt: now, stateEnteredAt: now },
  control: { ...original.control, hostId: workspace.hostId, agentSessionId: id, run: { runId: `run-${id}` } }
}))
const timelines = Object.fromEntries(work.map(([id, , , content]) => [id, { agentSessionId: id, revision: 1, items: [
  { id: `reply-${id}`, agentSessionId: id, kind: 'assistant_message', status: 'complete', source: 'native-hook', title: 'Response', content, createdAt: now, updatedAt: now }
] }]))
const goal = (id, title, facts = {}) => ({
  id, title, description: '', projectId: workspace.id, projectName: workspace.name, status: 'done', priority: 'normal',
  source: 'default-topic', sessionIds: [], createdAt: now - 5000, updatedAt: now,
  participations: [{ id, operationId: id, kind: 'discussion', entryPoint: 'discussion', hostId: workspace.hostId, agentSessionId: 'release', recordedAt: now - 4000 }],
  ...facts
})
const demands = {
  staging: goal('staging', 'Check staging deployment'),
  legacy: goal('legacy', 'Retire the legacy build', { closures: [{ operationId: 'close-legacy', by: { kind: 'user', id: 'reviewer' },
    reason: 'The old build is no longer distributed.', expectedUpdatedAt: now - 2000, recordedAt: now }] }),
  reports: goal('reports', 'Verify crash reporting', {
    alignment: { revision: 1, summary: 'Verify crash reports', criteria: [{ id: 'report', text: 'Report received' }], openQuestions: [], confirmedAt: now - 3000 },
    grounding: { alignmentRevision: 1, submissionId: 'release-report', summary: 'Report received', acceptedAt: now,
      checks: [{ criterionId: 'report', outcome: 'met', note: 'Verified receipt', evidence: ['report.md'] }] }
  }),
  rollout: goal('rollout', 'Expand the beta rollout', { status: 'cancelled', cancelledAt: now })
}
api.workspaces.listBranches = async () => ({ kind: 'not-a-git-repository', hostId: workspace.hostId, workspacePath: workspace.path })
api.scratch.listTopics = async () => []
mountThemeRuntime(window, config.appearance ?? {})
useAppStore.setState({ loading: false, mainSurface: 'agents', config: { ...config, workspaces: [workspace] },
  sessions, timelines, demands, activeWorkspaceId: workspace.id, agentNames: Object.fromEntries(work.map(([id, label]) => [id, label])),
  agentComposerDrafts: { release: 'Compare rollout records' }, agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } })
const initial = useAppStore.getState()
createAgentInformationRoot(document.getElementById('root')).render(createElement(GlobalFocusSurface, { workspaceOpen: false }))
window.focusGoals = {
  theme: appAppearance => updateThemeSelection({ ...config.appearance, appAppearance }),
  preserved: () => ['sessions', 'demands', 'agentFocus', 'agentComposerDrafts', 'mainSurface'].every(key => initial[key] === useAppStore.getState()[key])
}
