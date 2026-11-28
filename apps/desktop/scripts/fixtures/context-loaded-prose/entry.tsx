import { fixturePath as _hygiene_fixturePath } from '../../lib/fixture-values.mjs'
import { fixtureEpoch as _hygiene_fixtureEpoch } from '../../../../../test/fixture-values.mjs'
import { createRoot } from 'react-dom/client'
import { createWorkspaceLayout } from '@agentmux/layout'
import { createWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import { SessionPane } from '../../../src/renderer/src/components/SessionPane'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore } from '../../../src/renderer/src/store'
import type { SessionSnapshot } from '../../../src/shared/contracts'
import '../../../src/renderer/src/styles/index.css'
import './preview.css'

type Frame = Awaited<ReturnType<typeof api.conversation.readAgentConversation>>
const frame: Frame = await fetch('./frame.json').then(response => {
  if (!response.ok) throw new Error('The private source frame is missing')
  return response.json()
})
const id = frame.agentSessionId
const reference = { hostId: frame.hostId, agentSessionId: id }
const reads: string[] = []
const controls: string[] = []
api.conversation.readAgentConversation = async input => {
  reads.push('read')
  if (input.hostId !== reference.hostId || input.agentSessionId !== id || input.cursor || input.record) throw new Error('Unexpected read target')
  return frame
}
api.conversation.readConversationChanges = async () => {
  reads.push('changes')
  return frame
}
api.conversation.observeConversation = async () => {
  reads.push('observe')
  const observer = new AbortController()
  return { sourceHostId: frame.sourceHostId, scope: frame.scope, closed: observer.signal, dispose() { observer.abort() } }
}
api.conversation.releaseConversationView = async () => {}
for (const name of ['submitPrompt', 'write', 'resume', 'recover', 'stop'] as const) {
  api.sessions[name] = async () => { controls.push(name); throw new Error('The preview has no Agent process') }
}
const draft = 'Please include the verification output in the handoff.'
const config = await api.config.get()
const session: Extract<SessionSnapshot, { kind: 'agent' }> = {
  id, kind: 'agent', hostId: reference.hostId, workspacePath: _hygiene_fixturePath('catalog'), label: 'Catalog review',
  providerId: 'claude', executorId: 'claude', agentSessionUpdatedAt: 1, promptSubmissionPredecessor: null,
  createdAt: 1, updatedAt: 1, latestOutputBytes: 0, processState: 'running',
  status: { state: 'done', source: 'run-process', observedAt: 1 },
  capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
  control: { kind: 'agent', ...reference, run: { runId: 'private-preview-run' } },
  turnUsage: { inputTokens: 12500, outputTokens: 2540, totalTokens: 15040, observedAt: _hygiene_fixtureEpoch(20_780, 38_760),
    context: { usedTokens: 38000, capacityTokens: 100000 }, cumulative: { inputTokens: 54000, outputTokens: 9330, totalTokens: 63330 } }
}
useAppStore.setState({ config: { ...config, appearance: { ...config.appearance, terminalTheme: 'graphite' },
  workspaces: [{ id: 'catalog', hostId: reference.hostId, name: 'Catalog', kind: 'folder', path: session.workspacePath }] },
  activeWorkspaceId: 'catalog', tabs: { tab: createWorkbenchTab('tab', { kind: 'agent', phase: 'attached', regionId: 'region', workspaceId: 'catalog', sessionId: id }) },
  layouts: { catalog: createWorkspaceLayout('group', ['tab']) },
  sessions: [session], pendingAgentLaunches: {}, recoveryCandidates: [], runtimeOwnershipWarnings: [], timelines: {},
  viewModes: { [id]: 'activity' }, agentComposerDrafts: { [id]: draft }, agentSteerQueues: {} })
mountThemeRuntime(window, { appAppearance: 'dark' })
Object.assign(window, { contextPreview: { reads, controls, draft: () => useAppStore.getState().agentComposerDrafts[id],
  theme: (appAppearance: 'dark' | 'light') => updateThemeSelection({ appAppearance }) } })
createRoot(document.getElementById('root')!).render(<DesktopClientUiProvider>
  <SessionPane sessionId={id} surfaceKind="agent" visible interactiveResize={false}
    linkOrigin={{ workspaceId: 'catalog', tabGroupId: 'group', tabId: 'tab', regionId: 'region', sessionId: id }} />
</DesktopClientUiProvider>)
