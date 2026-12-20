import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
import { isolateCoreFixtureEnvironment } from './helpers/isolate-core-environment'
import { waitForConversation } from './helpers/wait-for-conversation'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxClient, AgentMuxMemoryAgentSessionStore, agentPromptCondition, hashAgentCapability, issueAgentCapability,
  type AgentMuxStoredAgentSession, type AgentTimelineSnapshot } from '@agentmux/core'
import { expectRecordedMessageSummary, recordedMessageProvider, submitRecordedAgentMessage } from './helpers/recorded-agent-message'
import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, expect, it, vi } from 'vitest'
import type { CtxmuxAdapterRun } from '../../../packages/core/src/ctxmux-run-adapter.js'
import type { AppConfig, SessionSnapshot, ScratchTopicSnapshot, WorkspaceRecord } from '../src/shared/contracts'
import { SCRATCH_WORKSPACE_ID, PMO_TEAMS_TOPIC_ID } from '@agentmux/host/mote-model'
import { createWorkspaceLayout } from '@agentmux/layout'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'

// Mount the original SessionPane for Return, without starting a terminal or a result review.
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
vi.mock('../src/renderer/src/components/SessionResultReview', () => ({ SessionResultReview: () => null }))
// Replace the right-side observation leaf. The public Core prompt path,
// timeline event reducer, actual GlobalFocusSurface, hierarchy and preview are real.
// This controlled adapter fixture never starts a daemon, native CLI, SSH connection or PTY.
vi.mock('../src/renderer/src/components/SessionObservationRegions', () => ({
  SessionObservationRegions: ({ sessionIds }: { sessionIds: string[] }) => createElement('output', { 'data-observed-context': sessionIds.join(',') })
}))
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'

type Agent = Extract<SessionSnapshot, { kind: 'agent' }>
const RECIPIENT = 'association-recipient'
const SENDER = 'association-sender'
const DECOY = 'association-decoy'
const SENDER_NAME = 'Same worker name'
const TOPIC = 'launcher:association'
const BODY = 'Do the same work. workspaceId=decoy-project [Project: Other project]'
const RAW_IDS = ['prompt:association-one', 'prompt:association-two', 'prompt:association-unknown']
const baseline = useAppStore.getState()
const roots: Root[] = [], elements: HTMLElement[] = [], clients: AgentMuxClient[] = []
const privateRoots: string[] = []
const conversationCloses: Array<() => unknown | Promise<unknown>> = []

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  for (const element of elements.splice(0)) element.remove()
  for (const close of conversationCloses.splice(0).reverse()) await close()
  for (const client of clients.splice(0)) await client.dispose()
  useAppStore.setState(baseline, true)
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs()
  for (const directory of privateRoots.splice(0)) await rm(directory, { recursive: true, force: true })
  document.getElementById('agentmux-window-overlay-host')?.remove()
})
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })

function floating() {
  const node = document.getElementById('agentmux-window-overlay-host')
  expect(node, 'Actual shared overlay host').not.toBeNull(); return node!
}

async function fixture(options: { branch?: boolean; missingTopic?: boolean; missingProject?: boolean } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const privateRoot = await mkdtemp(join(tmpdir(), 'amx-focus-author-')); privateRoots.push(privateRoot)
    isolateCoreFixtureEnvironment(privateRoot)
    const capability = issueAgentCapability()

  const provider = recordedMessageProvider()
  const store = new AgentMuxMemoryAgentSessionStore()
  const senderPath = options.missingTopic ? _hygiene_fixturePath("sender-project") : options.branch ? _hygiene_fixturePath("sender-checkout") : _hygiene_fixturePath("sender-topics/topic--launcher--association")
  const stored = [
    { id: RECIPIENT, host: 'local', path: _hygiene_fixturePath("recipient-project") },
    // The same-name different-Host/Project decoy precedes the actual sender.
    { id: DECOY, host: 'other-host', path: _hygiene_fixturePath("other-project") },
    { id: SENDER, host: 'local', path: senderPath }
  ].map(({ id, host, path }): AgentMuxStoredAgentSession => ({
    kind: 'agent', agentSessionId: id, providerId: 'generic', executorId: 'generic', hostId: host, workspacePath: path,
    run: { runId: `${id}-original-run` }, retiredRuns: [], hookBindingId: `${id}-binding`, hookToken: `${id}-private-token`, capabilityHash: hashAgentCapability(capability),
    createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: _tailFixtureEpoch(0, 0, 1), semanticStatus: { state: 'done', source: 'native-hook', observedAt: _tailFixtureEpoch(0, 0, 1), stateEnteredAt: _tailFixtureEpoch(0, 0, 1) }
  }))
  for (const session of stored) await store.compareAndSwap(null, session)
  const client = new AgentMuxClient({ store, providers: [provider] }); clients.push(client)
  const adapter = client as unknown as {
    connected: boolean; registry: { load(host: string): Promise<void> }
    kernel: {
      isConnected(): boolean; identity(): object; status(runId: string): Promise<CtxmuxAdapterRun>
      input(runId: string, operation: { operationId: string; expectedByte: number; data: string }): Promise<{ run: CtxmuxAdapterRun; appliedByteRange: { startByte: number; endByte: number } }>
    }
  }
  // One Client has one loaded Host registry. The other-Host decoy is a controlled
  // persisted/Store Context, not a second connected Runtime or native SSH Session.
  await adapter.registry.load('local')
  adapter.connected = true; adapter.kernel.isConnected = () => true
  adapter.kernel.identity = () => ({ daemonInstanceId: 'association-controlled-adapter-no-daemon' })
  const cursors = new Map<string, number>(), writes: Array<{ runId: string; data: string }> = []
  const run = (runId: string): CtxmuxAdapterRun => {
    const session = stored.find(item => item.run.runId === runId)
    expect(session, 'Every adapter request belongs to a real private stored Session').toBeDefined()
    return { runId, lifecycleOperationId: null, nativeService: null, program: 'generic', args: [], workspacePath: session!.workspacePath,
      pid: 123, state: { type: 'running' }, cols: 80, rows: 24, latestOutputBytes: 0, firstAvailableByte: 0,
      acceptedInputBytes: cursors.get(runId) ?? 0 }
  }
  adapter.kernel.status = async runId => run(runId)
  adapter.kernel.input = async (runId, operation) => {
    const startByte = cursors.get(runId) ?? 0
    expect(operation.expectedByte).toBe(startByte)
    writes.push({ runId, data: operation.data }); cursors.set(runId, startByte + Buffer.byteLength(operation.data))
    return { run: run(runId), appliedByteRange: { startByte, endByte: cursors.get(runId)! } }
  }
  const sessions = stored.map((session): Agent => ({
    id: session.agentSessionId, kind: 'agent', providerId: 'generic', executorId: 'generic', hostId: session.hostId,
    workspacePath: session.workspacePath, label: session.agentSessionId === RECIPIENT ? 'Recipient worker' : SENDER_NAME,
    createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: _tailFixtureEpoch(0, 0, 1), agentSessionUpdatedAt: _tailFixtureEpoch(0, 0, 1), processState: 'running', latestOutputBytes: 0,
    status: { state: 'running', source: 'run-process', observedAt: _tailFixtureEpoch(0, 0, 1) },
    capabilities: provider.catalog.capabilities,
    control: { kind: 'agent', hostId: session.hostId, agentSessionId: session.agentSessionId, run: session.run }
  }))
  const senderWorkspaces: WorkspaceRecord[] = options.missingTopic ? [
    { id: 'sender-project', hostId: 'local', name: 'Sender topics', path: senderPath, kind: 'folder' }
  ] : options.branch ? [
    { id: 'sender-project', hostId: 'local', name: 'Sender project', path: _hygiene_fixturePath("sender-project"), kind: 'folder' },
    { id: 'sender-checkout', hostId: 'local', name: 'Sender checkout', path: senderPath, kind: 'worktree', repoPath: _hygiene_fixturePath("sender-project"), branch: 'feature/current-sender' }
  ] : [{ id: SCRATCH_WORKSPACE_ID, hostId: 'local', name: 'Sender topics', path: _hygiene_fixturePath("sender-topics"), kind: 'folder' }]
  const config: AppConfig = {
    version: 9,
    hosts: [{ id: 'local', kind: 'local', label: 'Private' }, { id: 'other-host', kind: 'ssh', label: 'Controlled other Host', hostname: 'private.invalid' }],
    executors: { generic: { label: 'Generic', providerId: 'generic', command: 'generic', args: [], env: {}, injectAgentMuxGuide: true } },
    workspaces: [
      { id: 'recipient-project', hostId: 'local', name: 'Recipient project', path: _hygiene_fixturePath("recipient-project"), kind: 'folder' },
      { id: 'decoy-project', hostId: 'other-host', name: 'Other project', path: _hygiene_fixturePath("other-project"), kind: 'folder' },
      ...(options.missingProject ? [] : senderWorkspaces)
    ],
    appearance: { terminalTheme: 'graphite' },
    browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
  }
  let topics: ScratchTopicSnapshot[] = options.missingTopic ? [] : [{
    id: TOPIC, title: 'Current sender topic', directoryPath: senderPath, topicPath: `${senderPath}/topic.md`,
    summary: 'Current work, never historical message ownership', collaborators: []
  }]
  const topicReads = vi.spyOn(api.scratch, 'listTopics').mockImplementation(async () => topics)
  const branchReads = vi.spyOn(api.workspaces, 'listBranches').mockImplementation(async id => options.branch && id === 'sender-project'
    ? { kind: 'git-repository', hostId: 'local', repoPath: _hygiene_fixturePath("sender-project"), branches: [{ name: 'feature/current-sender', worktreePath: senderPath, workspaceId: 'sender-checkout', isCurrent: true }] }
    : { kind: 'not-a-git-repository', hostId: id === 'decoy-project' ? 'other-host' : 'local', workspacePath: config.workspaces.find(workspace => workspace.id === id)!.path })
  const iconReads = vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'directory', icon: null })
  const historyReads = vi.spyOn(api.sessions, 'historyPage')
  const timelineReads = vi.spyOn(api.sessions, 'timeline')
  const unsafe = ['resume', 'recover', 'stop', 'interrupt', 'write', 'paste'] as const
  const lifecycle = unsafe.map(method => vi.spyOn(api.sessions, method))
  useAppStore.setState({ config, sessions, timelines: {}, tabs: {}, layouts: {}, recoveryCandidates: [], agentNames: {
    [RECIPIENT]: 'Recipient worker', [DECOY]: SENDER_NAME, [SENDER]: SENDER_NAME
  }, workspaceFileRevisions: {}, mainSurface: 'agents', activeWorkspaceId: 'recipient-project', error: null,
  agentFocus: { execution: { sessionId: RECIPIENT, history: [] }, pmo: { sessionId: null } } })
  useAppStore.setState({ scratchTopicSnapshots: {} })
  await useAppStore.getState().refreshScratchTopics(SCRATCH_WORKSPACE_ID)
  client.onEvent(event => { if (event.type === 'agent-timeline') useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event }) })
  // Original Core recording, actual event reducer and mounted marker consumers.
  const first = await submitRecordedAgentMessage(client, SENDER, RECIPIENT, 'association-one', BODY, capability)
  const second = await submitRecordedAgentMessage(client, SENDER, RECIPIENT, 'association-two', BODY, capability)
  await client.submitAgentPrompt({ ...agentPromptCondition(client.agentSession(RECIPIENT)), agentSessionId: RECIPIENT, operationId: 'association-unknown', prompt: 'Public Core input without a recorded author', allowUncertainTurn: true })
  const captured = await client.sessionTimeline(RECIPIENT)
  expect(captured.items.map(item => [item.id, item.agentSessionId, item.kind, item.source, item.content, item.authorAgentSessionId])).toEqual([
    [RAW_IDS[0], RECIPIENT, 'user_message', 'user', first.wire, SENDER],
    [RAW_IDS[1], RECIPIENT, 'user_message', 'user', second.wire, SENDER],
    [RAW_IDS[2], RECIPIENT, 'user_message', 'user', 'Public Core input without a recorded author', undefined]
  ])
  expect(writes.every(write => write.runId === `${RECIPIENT}-original-run`)).toBe(true)
  expect(writes.map(write => write.data).join('')).toBe(first.wire + '\r' + second.wire + '\rPublic Core input without a recorded author\r')
  expectRecordedMessageSummary(useAppStore.getState().timelines[RECIPIENT]!, captured)
  await desktopConversationReadBridge({ root: privateRoot, client }, conversationCloses)
  const element = document.createElement('div'); document.body.append(element); elements.push(element)
  const root = createRoot(element); roots.push(root)
  await act(async () => root.render(createElement(GlobalFocusSurface))); await settle()
  // These captured inputs have no recorded project at message time.
  await act(async () => element.querySelector<HTMLButtonElement>('[aria-label="Show all timeline projects"]')!.click())
  await waitForConversation(() => expect(element.querySelectorAll('.recent-focus__message')).toHaveLength(RAW_IDS.length))
  expect([...element.querySelectorAll<HTMLElement>('[data-session-id]')].map(node => node.dataset.sessionId).sort()).toEqual([RECIPIENT, DECOY, SENDER].sort())
  return { element, client, captured, writes, sessions, config, topicReads, branchReads, iconReads, historyReads, timelineReads, lifecycle,
    setTopics(next: ScratchTopicSnapshot[]) { topics = next } }
}
type Harness = Awaited<ReturnType<typeof fixture>>
function marker(h: Harness, id = RAW_IDS[0]!) {
  const node = [...h.element.querySelectorAll<HTMLButtonElement>('.recent-focus__message')].find(node => node.dataset.messageRawId === id)
  expect(node, `Actual marker ${id}`).toBeTruthy(); return node!
}
function preview(h: Harness, role: 'dialog' | 'tooltip' = 'dialog') {
  const node = floating().querySelector<HTMLElement>(`.recent-focus__message-preview[role="${role}"][aria-label="Message"]`)
  expect(node, `Actual ${role} preview`).toBeTruthy(); return node!
}
async function inspect(h: Harness, id = RAW_IDS[0]!) { await act(async () => marker(h, id).click()); return preview(h) }
function field(node: HTMLElement, label: string) {
  const dt = [...node.querySelectorAll('dt')].find(element => element.textContent === label)
  expect(dt, `Current fact ${label}`).toBeTruthy(); expect(dt!.nextElementSibling?.tagName).toBe('DD')
  return dt!.nextElementSibling!.textContent!
}
function button(node: HTMLElement, label: string) {
  const found = [...node.querySelectorAll<HTMLButtonElement>('button')].find(element => element.textContent === label || element.getAttribute('aria-label') === label)
  expect(found, label).toBeTruthy(); return found!
}
function reads(h: Harness) { return [h.topicReads.mock.calls.length, h.branchReads.mock.calls.length, h.iconReads.mock.calls.length, h.historyReads.mock.calls.length, h.timelineReads.mock.calls.length] }
function authoredBody(node: HTMLElement) {
  const body = node.querySelector('.recent-focus__message-body .log-turn__body')!.cloneNode(true) as HTMLElement
  body.querySelectorAll('.log-turn__reminder').forEach(reminder => reminder.remove())
  return body.textContent
}
function senderRunUnknown(node: HTMLElement) {
  expect(node.querySelector('.recent-focus__sender-run')?.textContent).toBe('Sender Run not recorded · Execution relationship unknown')
}

it('keeps two identical public captured Agent inputs and an unknown input on the exact recipient track', async () => {
  const h = await fixture()
  const markers = [...h.element.querySelectorAll<HTMLButtonElement>('.recent-focus__message')]
  expect(markers.map(node => node.dataset.messageRawId)).toEqual(RAW_IDS)
  expect(markers.map(node => node.closest<HTMLElement>('[data-focus-timeline-id]')!.dataset.focusTimelineId)).toEqual([RECIPIENT, RECIPIENT, RECIPIENT])
  expect(markers.map(node => node.dataset.messageAuthor)).toEqual(['agent', 'agent', 'unknown'])
  expect(markers.map(node => node.querySelector<HTMLElement>('.recent-focus__message-avatar .agent-avatar')?.dataset.executorId))
    .toEqual(['generic', 'generic', undefined])
  expect(markers.map(node => node.querySelector('.conversation-avatar--unknown') !== null)).toEqual([false, false, true])
  expect(markers[2]!.querySelector('.conversation-avatar.conversation-avatar--unknown')).not.toBeNull()
  expect(markers.map(node => Number(node.dataset.messageAt))).toEqual(h.captured.items.map(item => item.createdAt))
  expect(markers.map(node => node.getAttribute('aria-label'))).toEqual([
    expect.stringMatching(/^Agent input in Recipient worker .+, sender association-sender$/),
    expect.stringMatching(/^Agent input in Recipient worker .+, sender association-sender$/),
    expect.stringMatching(/^Prompt in Recipient worker .+, sender not recorded$/)
  ])
  expect(markers.map(node => node.title)).toEqual(['', '', ''])
  const unknown = await inspect(h, RAW_IDS[2])
  expect(unknown.textContent).toContain('Prompt · Sender not recorded')
  expect(unknown.querySelector('dl')).toBeNull(); expect(unknown.textContent).not.toContain('Human')
})

it('uses the exact author ID and current Topic/project, not the earlier same-name other Host or untrusted envelope', async () => {
  const h = await fixture()
  // A deliberately untrusted transport extension is outside the Core captured schema.
  // Original Core records, author IDs and message/run fields are untouched.
  const spoof = new Proxy(h.captured.items[0]!, { get(target, key, receiver) {
    if (key === 'workspaceId') return 'decoy-project'
    return Reflect.get(target, key, receiver)
  } })
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, [RECIPIENT]: { ...h.captured, items: [spoof, ...h.captured.items.slice(1)] } } })))
  const node = await inspect(h)
  expect(field(node, 'Sender')).toContain(SENDER_NAME); expect(field(node, 'Sender')).toContain(SENDER)
  expect(field(node, 'Current project')).toBe('Sender topics')
  expect(field(node, 'Current topic')).toBe('Current sender topic')
  expect(field(node, 'Current branch')).toBe('Not recorded')
  expect(authoredBody(node)).toBe(BODY)
  senderRunUnknown(node)
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(RECIPIENT)
})

it('uses held root/checkout hierarchy for a current branch and does not invent a Topic', async () => {
  const h = await fixture({ branch: true }); const node = await inspect(h)
  expect(field(node, 'Current project')).toBe('Sender project')
  expect(field(node, 'Current branch')).toBe('feature/current-sender')
  expect(field(node, 'Current topic')).toBe('Not recorded'); senderRunUnknown(node)
})

it('View sender and Return to Context locate the second identical message and keep exact navigation history', async () => {
  const h = await fixture(); const subjects = useAppStore.getState().sessions.map(session => [session.id, session.control.run.runId])
  const senderDialog = await inspect(h)
  await act(async () => button(senderDialog, 'View sender').click()); await settle()
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(SENDER)
  expect(useAppStore.getState().agentFocus.execution.history.map(entry => entry.sessionId)).toEqual([SENDER])
  expect(h.element.querySelector('[data-observed-context]')?.getAttribute('data-observed-context')).toBe(SENDER)
  const location = { displayWorkspaceId: 'recipient-project', groupId: 'recipient-group', tabId: 'original-tab', regionId: 'original-region' }
  const tab = createWorkbenchTab(location.tabId, { kind: 'agent', phase: 'attached', regionId: location.regionId,
    workspaceId: location.displayWorkspaceId, sessionId: RECIPIENT })
  // Give the real virtualized conversation reader a visible viewport in happy-dom.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, 600, this.classList.contains('activity-feed') ? 300 : 20)
  })
  const pane = document.createElement('div'); document.body.append(pane); elements.push(pane)
  const root = createRoot(pane); roots.push(root)
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  await act(async () => {
    useAppStore.setState({ tabs: { [tab.id]: tab }, layouts: { [location.displayWorkspaceId]: createWorkspaceLayout(location.groupId, [tab.id]) },
      workbenchSpaceSelection: null, viewModes: { [RECIPIENT]: 'terminal' }, conversationRevealIntent: null })
    root.render(<SessionPane sessionId={RECIPIENT} surfaceKind="agent" visible interactiveResize={false} linkOrigin={{
      workspaceId: location.displayWorkspaceId, tabGroupId: location.groupId, tabId: location.tabId, regionId: location.regionId, sessionId: RECIPIENT
    }} />)
  })
  const recipientDialog = await inspect(h, RAW_IDS[1])
  await act(async () => button(recipientDialog, 'Return to Context').click())
  await waitForConversation(() => {
    const located = pane.querySelectorAll<HTMLElement>('.activity-feed [data-message-located]')
    expect(located).toHaveLength(1)
    expect(JSON.parse(located[0]!.dataset.conversationItemRef!)).toEqual({ hostId: 'local', agentSessionId: RECIPIENT,
      source: { kind: 'captured', recordId: RAW_IDS[1] } })
    expect(document.activeElement).toBe(located[0])
    expect(useAppStore.getState().conversationRevealIntent).toBeNull()
    expect(floating().querySelector('.recent-focus__message-body')).toBeNull()
  })
  expect(useAppStore.getState().agentFocus.execution.reference).toEqual(location)
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(RECIPIENT)
  expect(useAppStore.getState().agentFocus.execution.history.map(entry => entry.sessionId)).toEqual([RECIPIENT, SENDER])
  expect(useAppStore.getState().sessions.map(session => [session.id, session.control.run.runId])).toEqual(subjects)
  expect((await h.client.sessionTimeline(RECIPIENT)).items).toEqual(h.captured.items)
  expect(h.writes).toHaveLength(3)
  expect(h.lifecycle.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('hover and focus are passive, clicking selects the exact recipient and closing preserves that choice', async () => {
  const h = await fixture()
  // Observation must also stay passive when this marker belongs to a different
  // Context: re-selecting the initial recipient would otherwise be a no-op.
  await act(async () => useAppStore.getState().focusExecutionSession(SENDER)); await settle()
  const origin = useAppStore.getState().agentFocus
  expect(origin.execution.sessionId).toBe(SENDER)
  expect(origin.execution.history.map(entry => entry.sessionId)).toEqual([SENDER])
  const search = h.element.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!; search.focus()
  // A real managed-to-managed crossing includes both events. React's enter/leave
  // plugin intentionally ignores an isolated over with a managed relatedTarget.
  const target = marker(h)
  await act(async () => {
    search.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: target }))
    target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: search }))
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
  const quick = preview(h, 'tooltip')
  expect(quick.textContent).toContain(SENDER_NAME); expect(quick.textContent).toContain(BODY)
  expect(quick.querySelectorAll('.log-turn, button')).toHaveLength(0)
  expect(document.activeElement).toBe(search); expect(useAppStore.getState().agentFocus).toBe(origin)
  await act(async () => marker(h).dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: search })))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 180)) })
  expect(floating().querySelector('[role="tooltip"]')).toBeNull()
  await act(async () => marker(h).focus())
  expect(preview(h, 'tooltip').getAttribute('data-preview-message-id')).toBe(target.dataset.messageId)
  expect(preview(h, 'tooltip').getAttribute('data-message-author')).toBe('agent')
  expect(useAppStore.getState().agentFocus).toBe(origin)
  await act(async () => marker(h).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  expect(floating().querySelector('[role="tooltip"]')).toBeNull()
  const node = await inspect(h)
  expect(field(node, 'Current topic')).toBe('Current sender topic'); expect(field(node, 'Sender')).toContain(SENDER)
  const selected = useAppStore.getState().agentFocus
  expect(selected.execution.sessionId).toBe(RECIPIENT)
  expect(selected.execution.history.map(entry => entry.sessionId)).toEqual([RECIPIENT, SENDER])
  await act(async () => button(node, 'Close message').click())
  expect(floating().querySelector('[role="dialog"]')).toBeNull()
  expect(useAppStore.getState().agentFocus).toBe(selected)
  expect(h.writes).toHaveLength(3); expect(h.lifecycle.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('pinned Escape restores its real marker without reopening a tooltip, and an explicit next click works', async () => {
  const h = await fixture(), target = marker(h)
  await act(async () => target.focus())
  expect(preview(h, 'tooltip')).toBeTruthy(); expect(document.activeElement).toBe(target)
  const node = await inspect(h)
  const selected = useAppStore.getState().agentFocus
  expect(selected.execution.sessionId).toBe(RECIPIENT)
  expect(document.activeElement).toBe(node)
  await act(async () => node.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  expect(document.activeElement).toBe(target)
  expect(floating().querySelectorAll('.recent-focus__message-preview')).toHaveLength(0)
  expect(useAppStore.getState().agentFocus).toBe(selected)
  await act(async () => target.click())
  expect(preview(h)).toBeTruthy()
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(RECIPIENT)
  expect(useAppStore.getState().agentFocus.execution.history).toEqual(selected.execution.history)
})

it.each(['removed', 'pmo'] as const)('a %s sender Context retains original author/body and cannot navigate to the same-name decoy', async kind => {
  const h = await fixture(); await inspect(h)
  const motePath = _hygiene_fixturePath("sender-topics/topic--launcher--leader")
  if (kind === 'pmo') {
    h.setTopics([{ id: PMO_TEAMS_TOPIC_ID, kind: 'mote', title: 'Coordinator', directoryPath: motePath,
      identityDirectoryPath: motePath, topicPath: `${motePath}/topic.md`, summary: '', collaborators: [] }])
    await act(async () => useAppStore.getState().refreshScratchTopics(SCRATCH_WORKSPACE_ID, true))
  }
  await act(async () => useAppStore.setState(state => ({ sessions: kind === 'removed' ? state.sessions.filter(session => session.id !== SENDER)
    : state.sessions.map(session => session.id === SENDER ? { ...session, workspacePath: motePath } : session) })))
  const node = preview(h)
  expect(node.textContent).toContain(SENDER); expect(authoredBody(node)).toBe(BODY)
  expect(button(node, 'View sender').disabled).toBe(true)
  const origin = useAppStore.getState().agentFocus
  await act(async () => button(node, 'View sender').click())
  expect(useAppStore.getState().agentFocus).toBe(origin); senderRunUnknown(node)
  expect(field(node, 'Current project')).toBe('Not recorded')
  expect(field(node, 'Current branch')).toBe('Not recorded'); expect(field(node, 'Current topic')).toBe('Not recorded')
  if (kind === 'pmo') expect(h.element.querySelector(`[data-session-id="${SENDER}"]`)).toBeNull()
})

it('Return reports a missing original location and keeps the pinned record without picking another Context', async () => {
  const h = await fixture(); await inspect(h)
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.filter(session => session.id !== RECIPIENT) })))
  const node = preview(h), origin = useAppStore.getState().agentFocus
  expect(authoredBody(node)).toBe(BODY)
  expect(button(node, 'Return to Context').disabled).toBe(false)
  await act(async () => button(node, 'Return to Context').click())
  expect(preview(h)).toBe(node)
  expect(node.querySelector('[role="status"]')?.textContent).toContain('Original location is unconfirmed')
  expect(authoredBody(node)).toBe(BODY)
  expect(useAppStore.getState().agentFocus).toBe(origin)
  expect(button(node, 'View sender').disabled).toBe(false)
})

it.each(['project', 'topic'] as const)('a missing sender %s remains explicitly unknown independently of the captured author', async missing => {
  const h = await fixture({ missingProject: missing === 'project', missingTopic: missing === 'topic' })
  const node = await inspect(h)
  expect(field(node, 'Sender')).toContain(SENDER)
  expect(field(node, 'Current project')).toBe(missing === 'project' ? 'Not recorded' : 'Sender topics')
  expect(field(node, 'Current topic')).toBe('Not recorded')
  expect(authoredBody(node)).toBe(BODY); senderRunUnknown(node)
})

it('sender old-to-current Run replacement and unknown working start never become this message execution', async () => {
  const h = await fixture(); await inspect(h)
  expect(h.captured.items.map(item => item.authorAgentSessionId)).toEqual([SENDER, SENDER, undefined])
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === SENDER && session.kind === 'agent'
    ? { ...session, control: { ...session.control, run: { runId: 'sender-current-replacement-run' } },
        status: { state: 'working', source: 'native-hook', observedAt: Date.now() },
        semanticStatus: { state: 'working', source: 'native-hook', observedAt: Date.now() } }
    : session) })))
  const node = preview(h); senderRunUnknown(node)
  expect(node.querySelector('.recent-focus__sender-work')!.textContent).toContain('Current: Working')
  expect(node.textContent).not.toContain('sender-current-replacement-run')
  expect(node.textContent).not.toContain(`${RECIPIENT}-original-run`)
  const live = h.element.querySelector<HTMLButtonElement>(`[data-focus-timeline-id="${SENDER}"] .recent-focus__live`)!
  expect(live.dataset.runId).toBe('sender-current-replacement-run'); expect(live.getAttribute('aria-label')).toContain('Work start unknown')
  expect(h.element.querySelector(`[data-focus-timeline-id="${SENDER}"] .recent-focus__working`)).toBeNull()
  expect((await h.client.sessionTimeline(RECIPIENT)).items).toEqual(h.captured.items)
})

it('unchanged messages and unrelated bytes/observedAt incur no new sender, Topic, icon or source reads', async () => {
  const h = await fixture()
  expect(h.topicReads.mock.calls.map(call => call[0])).toEqual([SCRATCH_WORKSPACE_ID])
  const initialReads = reads(h)
  expect(initialReads[0]).toBe(1); expect(initialReads[1]).toBe(2)
  let itemReads = 0
  const measured: AgentTimelineSnapshot = new Proxy(useAppStore.getState().timelines[RECIPIENT]!, { get(target, key, receiver) {
    if (key === 'items') itemReads++
    return Reflect.get(target, key, receiver)
  } })
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, [RECIPIENT]: measured } })))
  expect([...h.element.querySelectorAll<HTMLButtonElement>('.recent-focus__message')].map(node => node.dataset.messageRawId)).toEqual(RAW_IDS)
  expect(itemReads).toBeGreaterThan(0)
  const updateUnrelated = async () => {
    for (let i = 1; i <= 10; i++) await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === DECOY
      ? { ...session, latestOutputBytes: i, status: { ...session.status, observedAt: i } } : session) })))
  }
  itemReads = 0; await updateUnrelated(); expect(itemReads).toBe(0); expect(reads(h)).toEqual(initialReads)
  await inspect(h); expect(reads(h)).toEqual(initialReads)
  itemReads = 0; await updateUnrelated(); expect(itemReads).toBe(0); expect(reads(h)).toEqual(initialReads)
  await act(async () => button(preview(h), 'Close message').click())
  itemReads = 0; await updateUnrelated(); expect(itemReads).toBe(0); expect(reads(h)).toEqual(initialReads)
  expect(h.writes).toHaveLength(3)
})

it('late current Topic facts and source changes cannot rewrite a pinned original message author', async () => {
  const h = await fixture(); await inspect(h)
  h.setTopics([{ id: TOPIC, title: 'Updated current topic', directoryPath: _hygiene_fixturePath("sender-topics/topic--launcher--association"),
    topicPath: '', summary: '', collaborators: [] }])
  await act(async () => useAppStore.getState().refreshScratchTopics(SCRATCH_WORKSPACE_ID, true))
  expect(field(preview(h), 'Current topic')).toBe('Updated current topic')
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, [RECIPIENT]: { ...h.captured,
    revision: h.captured.revision + 1, items: h.captured.items.map((item, index) => index === 0 ? { ...item, authorAgentSessionId: DECOY } : item) } } })))
  const node = preview(h)
  expect(field(node, 'Sender')).toContain(SENDER)
  expect(field(node, 'Current project')).toBe('Sender topics')
  expect(authoredBody(node)).toBe(BODY)
  expect((await h.client.sessionTimeline(RECIPIENT)).items).toEqual(h.captured.items)
})
