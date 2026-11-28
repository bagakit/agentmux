import { fixturePath as _hygiene_fixturePath } from "../../lib/fixture-values.mjs"
import { createClientUiRoot as createRoot } from '../../../test/helpers/client-ui-render'
import type { AgentSessionHistoryPage } from '@agentmux/core'
import { parseConversationReadPage, projectConversationReading, type ConversationTimelineReadInput } from '@agentmux/core/conversation'
import { mountThemeRuntime, updateThemeSelection } from '@agentmux/client-ui/theme'
import type { AppConfig, SessionSnapshot } from '../../../src/shared/contracts'
import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore } from '../../../src/renderer/src/store'
import { SessionPane } from '../../../src/renderer/src/components/SessionPane'
import { addWorkbenchRegion, createWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'
import { createWorkspaceLayout } from '@agentmux/layout'
import { parseConversationQuote } from '@agentmux/core/conversation-quote'
import '../../../src/renderer/src/styles/index.css'
import './preview.css'

const id = 'private-annotation-agent'
const childId = 'private-side-answer'
const sceneParams = new URLSearchParams(location.search)
const sideQuestionScene = sceneParams.has('side-question')
const workspaceId = 'preview-project', tabGroupId = 'preview-group', tabId = 'preview-tab', regionId = 'preview-region'
const childRegionId = 'preview-right-region'
const origin = { workspaceId, tabGroupId, tabId, regionId }
const session: Extract<SessionSnapshot, { kind: 'agent' }> = {
  id, kind: 'agent', hostId: 'local', workspacePath: _hygiene_fixturePath("private-annotation"), label: 'Annotation preview',
  providerId: 'codex', executorId: 'codex', agentSessionUpdatedAt: 1, promptSubmissionPredecessor: null,
  createdAt: 1, updatedAt: 1, processState: 'running', status: { state: 'done', source: 'run-process', observedAt: 1 },
  latestOutputBytes: 0, capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
  control: { kind: 'agent', hostId: 'local', agentSessionId: id, run: { runId: 'private-annotation-run' } }
}
const handle = { kind: 'provider' as const, providerId: 'codex', sessionId: 'private-native-annotation', transcriptPath: _hygiene_fixturePath('private-annotation.jsonl') }
if (sideQuestionScene) {
  session.capabilities.providerFork = { current: true }
  session.nativeHandle = handle
  session.label = '工作计划'
}
const child: typeof session = { ...session, id: childId, label: '侧问', control: { ...session.control, agentSessionId: childId, run: { runId: 'private-side-run' } },
  nativeHandle: { ...handle, sessionId: 'private-side-native' }, forkedFrom: { agentSessionId: id, expectedRun: session.control.run, expectedNativeHandle: handle } }
const config: AppConfig = {
  version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private preview' }],
  executors: { codex: { label: 'Codex', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true } },
  workspaces: [{ id: 'preview-project', hostId: 'local', path: _hygiene_fixturePath("private-annotation"), kind: 'folder', name: 'Private preview' }],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
}
const compactEditorScene = sceneParams.has('compact-editor')
const text = sideQuestionScene ? '## 本周评审\n\n把故障恢复单独排一轮。先请一位同事核对原会话与 Run 身份，再模拟创建回执丢失。\n\n然后把有代表性的处理过程写进交接。' : `## Make the reading surface useful

The first repeated phrase is background. The second repeated phrase is the passage we want to discuss.

The annotation should stay attached to **the selected words**, with a light underline and a note beside the reading area. It must keep the original message, not guess the first matching phrase.

### A small, complete change

Keep the Markdown nodes and the actual selection. At narrow widths the note can sit below the reading area, leaving the passage visible and the reply draft available.

The user decides when to send. Adding the note only appends the original message ID, quote and note to the existing draft.

${compactEditorScene ? '' : Array.from({ length: 20 }, (_, n) => `Reading context ${n + 1}. Scroll this same message; its source identity and selected text remain unchanged.`).join('\n\n')}`
const page: AgentSessionHistoryPage = {
  agentSessionId: id, source: { providerId: 'codex', nativeSessionId: 'private-native-annotation' },
  items: [{ id: 'native-annotation-original', kind: 'assistant-message', contentParts: [
    { kind: 'reasoning', text: 'A preceding disclosure can move the actual text Range without resizing the reading viewport. '.repeat(8) },
    { kind: 'text', text }
  ] }], nextCursor: null
}
const answerPage: AgentSessionHistoryPage = { agentSessionId: childId,
  source: { providerId: 'codex', nativeSessionId: 'private-side-native' },
  items: [{ id: 'native-side-answer', kind: 'assistant-message', contentParts: [{ kind: 'text',
    text: '先记录原请求标识。缺少回执时，按原请求标识查询已受理的操作。两次创建会让团队无法区分已经完成的回执。' }] }], nextCursor: null }
const controls: string[] = [], reads: unknown[] = [], pauses: unknown[] = []
api.sessions.historyPage = async (control, options) => { reads.push({ control, options }); return control.agentSessionId === childId ? answerPage : page }
function project(historyPage: AgentSessionHistoryPage) {
  const reference = { hostId: session.hostId, agentSessionId: historyPage.agentSessionId }
  const timeline = projectConversationReading({ agentSessionId: historyPage.agentSessionId, routeHostId: session.hostId, executionHostId: session.hostId, historyPage }).timeline
  const units = [...timeline.events].reverse().map(event => ({ kind: 'item' as const,
    item: { event, records: timeline.records.filter(record => event.recordIds.includes(record.id)) } }))
  return { reference, timeline, units }
}
const projections = { [id]: project(page), [childId]: project(answerPage) }
function readWindow(input: ConversationTimelineReadInput) {
  const { reference, timeline, units } = projections[input.agentSessionId as keyof typeof projections]
  return parseConversationReadPage({ ...reference, sourceHostId: session.hostId, scope: timeline.scope, coverage: timeline.coverage,
    order: { ...timeline.order, direction: 'newest-first' }, items: units, nextCursor: null, budgetBytes: input.maxBytes ?? 65536,
    ...(input.processDetails ? { processDetails: input.processDetails } : {}),
    window: { id: 'annotation-window', revision: 1, itemCount: units.length, complete: true, view: input.view ?? 'annotation-view', replay: 'annotation-replay',
      checkpoint: { ...reference, sourceHostId: session.hostId, frontier: { ...reference, scope: timeline.scope, cuts: [] } },
      outside: { older: null, newer: null }, navigation: { older: null, newer: null } } }, input)
}
api.conversation.readAgentConversation = async input => {
  try { const result = readWindow(input); reads.push({ input, records: result.items.length }); return result }
  catch (error) { reads.push({ input, error: String(error) }); throw error }
}
api.conversation.readConversationChanges = async input => {
  const result = readWindow(input)
  return { ...result, checkpoint: result.window.checkpoint, more: false }
}
api.conversation.observeConversation = async input => {
  const { reference, timeline } = projections[input.agentSessionId as keyof typeof projections]
  const closed = new AbortController()
  return { ...reference, sourceHostId: session.hostId, coverage: timeline.coverage, scope: timeline.scope, closed: closed.signal, dispose() { closed.abort() } }
}
api.conversation.releaseConversationView = async input => ({ ...projections[input.agentSessionId as keyof typeof projections].reference, sourceHostId: session.hostId, viewId: input.view, released: true })
api.continuousProgress.pauseForInput = async control => { pauses.push(control) }
for (const method of ['submitPrompt', 'write', 'resume', 'recover', 'stop'] as const) {
  api.sessions[method] = async () => { controls.push(method); throw new Error(`Private preview forbids ${method}`) }
}
useAppStore.setState({ config, sessions: [session], pendingAgentLaunches: {}, recoveryCandidates: [], runtimeOwnershipWarnings: [],
  viewModes: { [id]: 'activity', ...(sideQuestionScene ? { [childId]: 'activity' as const } : {}) }, timelines: { [id]: { agentSessionId: id, revision: 1, items: [{ id: 'live-annotation-original', agentSessionId: id, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Private message', createdAt: 1, updatedAt: 1, content: text }] } },
  agentNames: {}, agentComposerDrafts: { [id]: sideQuestionScene ? '我会整理本周评审的验收清单。' : 'Keep this existing draft.' }, agentSteerQueues: {} })
const forkRequests: unknown[] = []
if (sideQuestionScene) {
  const tab = createWorkbenchTab(tabId, { kind: 'agent', phase: 'attached', sessionId: id, workspaceId, regionId })
  const location = { spaceId: null, zoneId: 'preview-zone', workspaceId, displayWorkspaceId: workspaceId, groupId: tabGroupId, tabId, regionId }
  const catalog = { spaces: [], zones: [], bindings: [], tabs: [], locations: [location], regions: [
    { kind: 'agent', tabId, regionId, agentSessionId: id, runId: session.control.run.runId } ] }
  useAppStore.setState({ activeWorkspaceId: workspaceId, tabs: { [tabId]: tab }, layouts: { [workspaceId]: createWorkspaceLayout(tabGroupId, [tabId]) },
    executeControl: async request => {
      if (request.operation === 'space.inspect') return { operation: 'space.inspect', catalog } as Awaited<ReturnType<ReturnType<typeof useAppStore.getState>['executeControl']>>
      if (request.operation !== 'agent.open' || request.content.kind !== 'fork-agent' || request.destination.split !== 'right') throw new Error('Unexpected private side-question action')
      forkRequests.push({ ...request, quote: parseConversationQuote(request.content.prompt ?? '') })
      const split = addWorkbenchRegion(tab, regionId, request.destination.split, { kind: 'agent', phase: 'attached', sessionId: childId, workspaceId, regionId: childRegionId })
      useAppStore.setState({ tabs: { [tabId]: split }, sessions: [session, child] })
      return { operation: 'agent.open', requestId: request.requestId, outcome: 'opened', from: null, to: { ...location, regionId: childRegionId },
        agent: { agentSessionId: childId, runId: child.control.run.runId, hostId: child.hostId, initialPrompt: 'confirmed',
          providerId: child.providerId, executorId: child.executorId, cwd: child.workspacePath, createOperationId: request.requestId, forkedFrom: child.forkedFrom! },
        resource: null, save: { layoutApplied: true, clientStateWritten: true, storageFlushRequested: true, diskDurability: 'confirmed', reason: null }, issues: [] }
    } })
}
const append = useAppStore.getState().appendAgentComposerDraft
let rejectNextDraft = false
useAppStore.setState({ appendAgentComposerDraft: (sessionId, quote) => {
  if (rejectNextDraft) {
    rejectNextDraft = false
    throw new Error('Private draft handoff rejected')
  }
  append(sessionId, quote)
} })
mountThemeRuntime(window, config.appearance ?? {})
Object.assign(window, { annotationPreview: { sessionId: id, runId: session.control.run.runId, controls, reads, pauses, forkRequests,
  draft: () => useAppStore.getState().agentComposerDrafts[id],
  theme(appearance: 'dark' | 'light') { updateThemeSelection({ ...config.appearance, appAppearance: appearance }) },
  failNextAdd() { rejectNextDraft = true }
} })
function Preview() {
  const childVisible = useAppStore(state => Boolean(state.tabs[tabId]?.regions[childRegionId]))
  return <main className="annotation-preview" data-side-question-preview={sideQuestionScene || undefined}>
    {!sideQuestionScene ? <p className="annotation-preview__label">Private Source scene · actual SessionPane / Activity / History · no Agent Run</p> : null}
    <div className="annotation-preview__panes">
      <div className="annotation-preview__pane" data-side-original><SessionPane sessionId={id} surfaceKind="agent" interactiveResize={false} visible linkOrigin={{ ...origin, sessionId: id }} /></div>
      {childVisible ? <div className="annotation-preview__pane" data-side-answer><SessionPane sessionId={childId} surfaceKind="agent" interactiveResize={false} visible
        linkOrigin={{ ...origin, regionId: childRegionId, sessionId: childId }} /></div> : null}
    </div>
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview />)
