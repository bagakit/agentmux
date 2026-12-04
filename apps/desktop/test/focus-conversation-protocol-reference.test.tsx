// @vitest-environment happy-dom
const { fixtureEpoch: _newTailFixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
import { focusContextIdentityKey } from '../src/renderer/src/lib/focus-context-identity'
import { act, useEffect } from 'react'
import { afterAll, afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AgentMuxClient as SourceClient } from '../../../packages/core/src/client'
import { AgentMuxClient, AgentMuxFileAgentSessionStore, AgentMuxControlServer, connectAgentMuxRpc, defaultAgentMuxMessageQueuePath, DurableAgentMuxMessageQueue, type AgentTimelineItem } from '@agentmux/core'
import { consumeConversationWindowPage, conversationItemRef, projectConversationRecords, projectConversationWindow, type ConversationItemRef } from '@agentmux/core/conversation'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import { createWorkspaceLayout } from '@agentmux/layout'
import { fixtureTime } from '../scripts/lib/fixture-values.mjs'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { composerDOM, composerSession, composerConfig } from './helpers/composer-dom-fixture'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { readStyleSheet } from './helpers/styles'
import { inspectConversationConsumers } from '../src/renderer/src/lib/conversation-consumer-observation'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { addWorkbenchRegion, createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { openRecallCardRecord } from '../src/renderer/src/lib/recall-card-navigation'
import type { MailboxMessageNavigationResult } from '../src/renderer/src/lib/mailbox-message-navigation'
import type { WorkbenchProjectionSelection } from '../src/renderer/src/lib/workbench-projection'

const terminal = vi.hoisted(() => ({ mounted: 0, disposed: 0 }))
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => {
  useEffect(() => { ++terminal.mounted; return () => { ++terminal.disposed } }, [])
  return <div data-original-terminal />
} }))
// The original writable SessionPane is mounted below at its real occurrence. No copied observation pane.
vi.mock('../src/renderer/src/components/SessionObservationRegions', () => ({ SessionObservationRegions: () => null }))
vi.mock('../src/renderer/src/components/SessionResultReview', () => ({ SessionResultReview: () => null }))
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { SessionPane } from '../src/renderer/src/components/SessionPane'

const SESSION = 'original', NOW = fixtureTime(12 * 3_600_000), BODY = 'Same recorded body', mailboxMessageId = 'mailbox'
const REMOTE_ROUTE = 'original-route'
let directory: string, client: AgentMuxClient, reads: string[], forbidden: ReturnType<typeof vi.spyOn>[]
type NativeRead = SourceClient['readSessionHistoryPage']
let nativeRead: Mock<NativeRead>
const closes: Array<() => unknown | Promise<unknown>> = []
// composerDOM registers later: unmount the original React consumers before closing their private sources.
afterEach(async () => {
  useAppStore.getState().conversationRevealIntent?.complete({ kind: 'cancelled' })
  try {
    const failures: unknown[] = []
    for (const close of closes.splice(0).reverse()) { try { await close() } catch (error) { failures.push(error) } }
    if (failures.length) throw new AggregateError(failures, 'Original Focus reading sources failed to close')
  } finally {
    try { await client?.dispose() } finally {
      await rm(directory, { recursive: true, force: true }); vi.useRealTimers(); vi.unstubAllEnvs(); overlay()?.remove()
    }
  }
})
const dom = composerDOM()
const location = { displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'original-tab', regionId: 'original-region' }
const origin = { workspaceId: location.displayWorkspaceId, tabGroupId: location.groupId, tabId: location.tabId, regionId: location.regionId, sessionId: SESSION }
const native = (recordId: string, nativeSessionId = 'native-original'): ConversationItemRef => ({ hostId: 'local', agentSessionId: SESSION, source: { kind: 'native', providerId: 'claude', nativeSessionId, recordId } })
const captured = (recordId: string): ConversationItemRef => ({ hostId: 'local', agentSessionId: SESSION, source: { kind: 'captured', recordId } })
let navigate: ReturnType<typeof vi.fn>
const overlay = () => document.getElementById('agentmux-window-overlay-host')!
const inputRecord = (source: string, recordId: string) => overlay().querySelector<HTMLButtonElement>(`[data-record-source="${source}"][data-record-raw-id="${recordId}"]`)!
const locatedRecords = () => dom.container.querySelectorAll<HTMLElement>('.activity-feed [data-message-located]')
const located = () => locatedRecords().item(0)
async function flush() { await act(async () => { for (let i = 0; i < 15; i++) await Promise.resolve() }); await act(async () => new Promise(resolve => setTimeout(resolve, 20))) }
async function wait(check: () => void) {
  await vi.waitFor(async () => {
    // Let each original Reader/IPC result commit before checking its actual DOM.
    await act(async () => { await Promise.resolve() })
    check()
  }, { timeout: 3000, interval: 10 })
}
async function click(button: HTMLElement | null) { expect(button).not.toBeNull(); await act(async () => button!.click()); await flush() }
async function records() { await click(dom.container.querySelector('[aria-label="View conversation records"]')); await wait(() => expect(inputRecord('native', 'untimed')).not.toBeNull()) }
async function expectFocusReturn(reference: ConversationItemRef) {
  // The marker precedes the frame that focuses the record and completes the request.
  await wait(() => {
    expect(located()?.dataset.messageSourceKey).toBe(conversationMessageSourceKey(SESSION, reference.source))
    expect(useAppStore.getState().conversationRevealIntent).toBeNull()
    expect(overlay().querySelector('.recent-focus__message-body')).toBeNull()
  })
  expect(locatedRecords()).toHaveLength(1)
  const target = located()!
  expect(JSON.parse(target.dataset.conversationItemRef!)).toEqual(reference)
  expect(document.activeElement).toBe(target)
}
function render(focus = true, pane = true, visible = true, presentationId = SESSION) {
  return dom.render(<>{focus ? <GlobalFocusSurface visible={visible} onSelectContext={navigate} /> : null}{pane ? <SessionPane sessionId={presentationId} surfaceKind="agent" visible={visible} interactiveResize={false} linkOrigin={{ ...origin, sessionId: presentationId }} /> : null}</>)
}
function noRuntime() { for (const spy of forbidden) expect(spy).not.toHaveBeenCalled(); expect(api.sessions.historyPage).not.toHaveBeenCalled() }

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
  terminal.mounted = terminal.disposed = 0; reads = []; localStorage.clear()
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id))
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const height = this.classList.contains('activity-feed') ? 300 : this.classList.contains('recent-focus__input-list') ? 120 : 20
    return { x: 0, y: 0, top: 0, left: 0, right: 600, bottom: height, width: 600, height, toJSON() {} }
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  Object.defineProperty(HTMLElement.prototype, 'hidePopover', { configurable: true, value() {
    const event = new Event('toggle'); Object.defineProperty(event, 'newState', { value: 'closed' }); this.dispatchEvent(event)
  } })
  directory = await mkdtemp(join(tmpdir(), 'fr-'))
  const transcriptPath = join(directory, 'original.jsonl')
  await writeFile(transcriptPath, ['same', 'second', 'untimed'].map((uuid, index) => JSON.stringify({ sessionId: 'native-original', uuid,
    type: index === 2 ? 'user' : 'assistant', message: { role: index === 2 ? 'user' : 'assistant', content: index === 2 ? 'Untimed original input' : BODY },
    ...(index === 2 ? {} : { timestamp: new Date(NOW - (index + 1) * 3_600_000).toISOString() }) })).join('\n') + '\n')
  const store = new AgentMuxFileAgentSessionStore(join(directory, 'sessions.json'))
  const nativeHandle = { kind: 'provider' as const, providerId: 'claude', sessionId: 'native-original', transcriptPath }
  await store.compareAndSwap(null, { kind: 'agent', agentSessionId: SESSION, providerId: 'claude', executorId: 'claude', hostId: 'local', workspacePath: directory,
    run: { runId: `run-${SESSION}` }, retiredRuns: [], createdAt: _newTailFixtureEpoch(0, 0, 1), updatedAt: _newTailFixtureEpoch(0, 0, 1), hookBindingId: 'original-binding', hookToken: 'fixture-private-token', nativeHandle })
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', '')
  client = new AgentMuxClient({ store })
  const kernel = client['kernel']
  forbidden = (['connect', 'start', 'stop', 'resize', 'attach', 'status', 'input'] as const).map(name => vi.spyOn(kernel, name).mockImplementation(() => { throw new Error(`Unexpected Runtime action: ${name}`) }))
  const originalClient = client
  const nativeOwner: NativeRead = originalClient['readSessionHistoryPage'], nativeDescriptor = Object.getOwnPropertyDescriptor(originalClient, 'readSessionHistoryPage')
  nativeRead = vi.fn<typeof nativeOwner>((...args) => nativeOwner.call(originalClient, ...args))
  client['readSessionHistoryPage'] = (...args: Parameters<NativeRead>) => { reads.push(args[0]); return nativeRead(...args) }
  closes.push(() => { if (nativeDescriptor) Object.defineProperty(originalClient, 'readSessionHistoryPage', nativeDescriptor); else Reflect.deleteProperty(originalClient, 'readSessionHistoryPage') })
  vi.spyOn(api.sessions, 'historyPage')
  const originals: AgentTimelineItem[] = [{ id: 'same', agentSessionId: SESSION, kind: 'assistant_message', source: 'native-hook', status: 'complete', authorAgentSessionId: SESSION, title: 'Original captured reply', content: BODY, createdAt: NOW - 3_600_000, updatedAt: NOW - 3_600_000 },
    { id: 'mailbox', agentSessionId: SESSION, kind: 'user_message', source: 'user', status: 'complete', authorAgentSessionId: 'decoy', publicContent: 'confirmed',
      inputRef: { kind: 'message', agentSessionId: SESSION, messageId: mailboxMessageId, expectedRun: { runId: `run-${SESSION}` } },
      title: 'Original collaboration input', content: 'Original collaboration input', createdAt: NOW - 3_600_000, updatedAt: NOW - 3_600_000 }]
  for (const item of originals) await client['persistAndPublishTimeline']({ type: 'upsert', agentSessionId: SESSION, item }, { source: 'agentmux', observedAt: item.updatedAt }, 'local')
  const journal = new DurableAgentMuxMessageQueue(defaultAgentMuxMessageQueuePath(store.path, ''))
  await journal.append({ messageId: mailboxMessageId, operationId: 'focus-original-mailbox-operation', createdAt: NOW - 3_600_000,
    sender: { kind: 'agent-session', agentSessionId: 'decoy' }, recipient: { kind: 'agent-session', agentSessionId: SESSION },
    senderSessionId: 'decoy', senderRunId: null, recipientSessionId: SESSION, recipientRunId: `run-${SESSION}`,
    threadId: 'focus-original-thread', correlationId: 'focus-original-correlation', replyTo: null, workspaceId: null, body: 'Original collaboration input' })
  const capturedRecords = (await store.readCapturedHistory(SESSION, { limit: 2 })).records.map(record => record.item)
  expect(capturedRecords).toHaveLength(2); expect(capturedRecords).toEqual(expect.arrayContaining(originals))
  expect((await client.readMessage({ messageId: mailboxMessageId }))?.envelope).toMatchObject({ messageId: mailboxMessageId, senderSessionId: 'decoy', recipientSessionId: SESSION })
  await desktopConversationReadBridge({ root: directory, client }, closes,
    () => [{ hostId: 'local', client }, { hostId: REMOTE_ROUTE, client }])
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(directory, 'conversation.sock') } })
  closes.push(() => rpc.dispose())
  vi.spyOn(api.sessions, 'readHistory').mockImplementation((reference, input, context) => rpc.call('agent.history', { ...input, ...reference }, context?.signal ? { signal: context.signal } : {}))
  vi.spyOn(api.sessions, 'inputMailbox').mockImplementation(async (reference, input = {}) => {
    const { hostId, ...page } = await rpc.call('agent.input.ls', { ...input, ...reference })
    expect(hostId).toBe(reference.hostId)
    return page
  })
  vi.spyOn(api.sessions, 'listMessages').mockImplementation((reference, input) => rpc.call('message.ls', { ...input, hostId: reference.hostId, participantSessionId: reference.agentSessionId }))
  vi.spyOn(api.sessions, 'readMessage').mockImplementation((reference, messageId) => rpc.call('message.read', { hostId: reference.hostId, messageId }))
  const originalTimeline = await client.sessionTimeline(SESSION)
  expect(originalTimeline.sourceHostId).toBe('local'); expect(originalTimeline.items).toHaveLength(2)
  expect(originalTimeline.items).toEqual(expect.arrayContaining(originals))
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue([])
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([])
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: directory })
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'directory', icon: null })
  const original = { ...composerSession(SESSION, 'claude'), workspacePath: directory, nativeHandle }
  const tab = addWorkbenchRegion(createWorkbenchTab(location.tabId, { kind: 'agent', phase: 'attached', regionId: location.regionId, workspaceId: 'workspace', sessionId: SESSION }), location.regionId, 'right', { kind: 'agent', phase: 'attached', regionId: 'decoy-region', workspaceId: 'workspace', sessionId: 'decoy' })
  useAppStore.setState({ config: { ...composerConfig, executors: { claude: { ...composerConfig.executors.codex!, providerId: 'claude', command: 'claude' } }, workspaces: [{ ...composerConfig.workspaces[0]!, path: directory }] },
    sessions: [original, { ...composerSession('decoy', 'claude'), workspacePath: directory }], tabs: { [tab.id]: tab }, layouts: { workspace: createWorkspaceLayout('group', [tab.id]) },
    mainSurface: 'agents', activeWorkspaceId: 'workspace', workbenchSpaceSelection: null, agentFocus: { execution: { sessionId: SESSION, history: [] }, pmo: { sessionId: null } },
    timelines: { [SESSION]: originalTimeline },
    viewModes: { [SESSION]: 'terminal' }, agentComposerDrafts: { [SESSION]: 'Keep original draft' }, recoveryCandidates: [], error: null, conversationRevealIntent: null })
  expect(useAppStore.getState().focusExecutionSession(SESSION)).toBe(true)
  navigate = vi.fn((id: string, reference?: WorkbenchProjectionSelection) => useAppStore.getState().focusExecutionSession(id, reference))
})

afterAll(() => vi.unstubAllGlobals())

function routeThrough(presentationId: string) {
  const state = useAppStore.getState()
  const session = state.sessions.find(item => item.id === SESSION)
  if (session?.kind !== 'agent') throw new Error('Expected the original Session fixture')
  const original = { ...session, id: presentationId, hostId: REMOTE_ROUTE, control: { ...session.control, hostId: REMOTE_ROUTE } }
  const tab = state.tabs[location.tabId]!, region = tab.regions[location.regionId]!
  if (region.kind !== 'agent') throw new Error('Expected the original Agent Region fixture')
  const updatedTab = { ...tab, regions: { ...tab.regions, [location.regionId]: { ...region, sessionId: presentationId } } }
  useAppStore.setState({
    config: { ...state.config!, hosts: [...state.config!.hosts, { id: REMOTE_ROUTE, kind: 'ssh', label: 'Original route', hostname: 'unused.invalid' }],
      workspaces: state.config!.workspaces.map(workspace => ({ ...workspace, hostId: REMOTE_ROUTE })) },
    sessions: state.sessions.map(item => item === session ? original : item), tabs: { ...state.tabs, [tab.id]: updatedTab },
    timelines: { [presentationId]: state.timelines[SESSION]! },
    viewModes: { [presentationId]: 'terminal' }, agentComposerDrafts: { [presentationId]: 'Keep original draft' },
    workbenchSpaceSelection: null, agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } }
  })
  expect(useAppStore.getState().focusExecutionSession(presentationId)).toBe(true)
}

it.each([SESSION, 'original-presentation'])('returns from Focus to the original record across distinct source and route Hosts in %s', async presentationId => {
  routeThrough(presentationId)
  await render(true, true, true, presentationId)
  await records()
  const reference = native('same')
  await click(inputRecord(reference.source.kind, reference.source.recordId))
  expect(JSON.parse(overlay().querySelector('.recent-focus__message-body .log-turn')!.getAttribute('data-conversation-item-ref')!)).toEqual(reference)
  navigate.mockClear()
  const reader = vi.mocked(api.conversation.readAgentConversation)
  const priorCalls = reader.mock.calls.length
  await click([...overlay().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Return to Context')!)
  await expectFocusReturn(reference)
  expect(navigate.mock.calls).toEqual([[presentationId, location]])
  const targetReads = reader.mock.calls.slice(priorCalls).map(([input]) => input)
  expect(targetReads.length).toBeGreaterThan(0)
  expect(targetReads.every(input => input.hostId === REMOTE_ROUTE && input.agentSessionId === SESSION)).toBe(true)
  expect(useAppStore.getState().agentFocus.execution.reference).toEqual(location)
  expect(dom.draft(presentationId)).toBe('Keep original draft')
  noRuntime()
})

it('opens a Recall reference in its exact existing alias when another Host has the same Session ID', async () => {
  const presentationId = 'original-presentation'
  routeThrough(presentationId)
  await act(async () => {
    useAppStore.setState(state => ({ sessions: [...state.sessions, { ...composerSession(SESSION, 'claude'), id: 'different-host-presentation' }] }))
    expect(useAppStore.getState().focusExecutionSession('decoy')).toBe(true)
    useAppStore.getState().setMainSurface('recall')
  })
  await render(false, true, true, presentationId)
  const card = { id: 'original-card', title: 'Original saved reply', reference: native('same'), routeHostId: REMOTE_ROUTE }
  const before = useAppStore.getState().workbenchSpaceSelection
  expect(await openRecallCardRecord({ ...card, routeHostId: 'local' })).toBe(false)
  expect(useAppStore.getState().workbenchSpaceSelection).toBe(before)
  expect(useAppStore.getState().mainSurface).toBe('recall')
  expect(reads).toHaveLength(0)
  let opened: boolean | undefined
  await act(async () => { void openRecallCardRecord(card).then(result => { opened = result }) })
  await wait(() => expect(opened).toBe(true))
  expect(useAppStore.getState().mainSurface).toBe('agents')
  expect(JSON.parse(located()!.dataset.conversationItemRef!)).toEqual(card.reference)
  expect(useAppStore.getState().agentFocus.execution.reference).toEqual(location)
  expect(dom.draft(presentationId)).toBe('Keep original draft')
  noRuntime()
})

it('does not select a workface or begin reading when a Recall record has two original occurrences and neither is selected', async () => {
  const presentationId = 'original-presentation'
  routeThrough(presentationId)
  const originalTab = useAppStore.getState().tabs[location.tabId]!
  await act(async () => {
    const tab = addWorkbenchRegion(originalTab, location.regionId, 'left', { kind: 'agent', phase: 'attached',
      regionId: 'other-original-region', workspaceId: 'workspace', sessionId: presentationId })
    useAppStore.setState(state => ({ tabs: { ...state.tabs, [tab.id]: tab } }))
    expect(useAppStore.getState().focusExecutionSession('decoy')).toBe(true)
  })
  const before = useAppStore.getState().workbenchSpaceSelection
  expect(await openRecallCardRecord({ id: 'original-card', title: 'Original saved reply', reference: native('same'), routeHostId: REMOTE_ROUTE })).toBe(false)
  expect(useAppStore.getState().workbenchSpaceSelection).toBe(before)
  expect(useAppStore.getState().conversationRevealIntent).toBeNull()
  expect(reads).toHaveLength(0)
  noRuntime()
})

it('common references preserve original source, record, Host and unknown time without acquiring an identity from text', () => {
  const page = { agentSessionId: SESSION, source: { providerId: 'claude', nativeSessionId: 'native-original' }, nextCursor: null, items: [{ id: 'same', kind: 'assistant-message' as const, contentParts: [{ kind: 'text' as const, text: BODY }] }] }
  const [unknown] = projectConversationRecords({ agentSessionId: SESSION, historyPage: page })
  expect(unknown!.content).toBe(BODY); expect(unknown!.recordedAt).toBeUndefined(); expect(conversationItemRef(unknown!)).toBeNull()
  const [known] = projectConversationRecords({ agentSessionId: SESSION, executionHostId: 'local', historyPage: page })
  expect(conversationItemRef(known!)).toEqual(native('same'))
  expect(conversationMessageSourceKey(SESSION, native('same').source)).not.toBe(conversationMessageSourceKey(SESSION, captured('same').source))
})

it('the existing public conversation inspect RPC and compiled CLI retain the same exact original references without Runtime control', async () => {
  const rpcRoot = await mkdtemp(join(tmpdir(), 'fr-rpc-')), socketPath = join(rpcRoot, 'control.sock')
  const server = new AgentMuxControlServer({ socketPath, coreClients: () => [{ hostId: 'local', client }] })
  await server.start()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
  try {
    const input = { hostId: 'local', agentSessionId: SESSION, record: native('same'), limit: 10 }
    const page = await rpc.call('agent.conversation.inspect', input)
    // happy-dom gives imported modules a browser URL; use the helper's explicit compiled entry.
    vi.stubEnv('AGENTMUX_TEST_OBJECT_CLI', join(process.cwd(), 'packages/core/bin/amux'))
    const cli = await runCompiledObjectCli(['--endpoint', `unix:${socketPath}`, 'agent', 'conversation', 'inspect', '--input', '-'],
      objectCliEnvironment(rpcRoot), JSON.stringify(input))
    expect(cli.code, cli.stderr).toBe(0); expect(cli.stderr).toBe('')
    expect(JSON.parse(cli.stdout)).toMatchObject({ ok: true, operation: 'agent.conversation.inspect', result: { items: page.items, scope: page.scope } })
    const accepted = consumeConversationWindowPage(page)
    expect(accepted.kind).toBe('complete')
    if (accepted.kind !== 'complete') throw new Error('The original RPC page did not complete its exact conversation window')
    const refs = projectConversationWindow(accepted.snapshot).records.map(conversationItemRef)
    expect(refs).toContainEqual(input.record)
    await expect(rpc.call('agent.conversation.inspect', { ...input, hostId: 'unrelated-host' })).rejects.toMatchObject({ code: 'RUNTIME_UNAVAILABLE' })
    noRuntime()
    const artifact = '.bagakit/feature-tracker/features/f-2wr8fmvnv/artifacts'
    await mkdir(artifact, { recursive: true }); await writeFile(join(artifact, 'T-016-public-reader.json'), JSON.stringify({ method: 'agent.conversation.inspect', input, refs, cliExit: cli.code, cliResult: JSON.parse(cli.stdout), runtimeActions: 0 }, null, 2) + '\n')
  } finally { vi.unstubAllEnvs(); await rpc.dispose(); await server.stop(); await rm(rpcRoot, { recursive: true, force: true }) }
})

it('actual Focus → original spatial selection → public Core reader → SessionPane locates same-body native and captured replies separately', async () => {
  // The original ruler needs a measured width before it can place its markers.
  vi.stubGlobal('ResizeObserver', class {
    private targets = new Set<Element>()
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      this.targets.add(target)
      queueMicrotask(() => {
        if (!this.targets.has(target)) return
        const box = target.getBoundingClientRect()
        const size = { inlineSize: box.width, blockSize: box.height }
        this.callback([{ target, contentRect: box, borderBoxSize: [size], contentBoxSize: [size], devicePixelContentBoxSize: [size] }], this as unknown as ResizeObserver)
      })
    }
    unobserve(target: Element) { this.targets.delete(target) }
    disconnect() { this.targets.clear() }
  })
  await render()
  const allTimelineProjects = dom.container.querySelector<HTMLElement>('[aria-label="Show all timeline projects"]')
  if (allTimelineProjects) await click(allTimelineProjects)
  await records()
  const workface = useAppStore.getState().tabs, run = useAppStore.getState().sessions[0]!.control.run
  await wait(() => {
    const markerRefs = [...dom.container.querySelectorAll<HTMLElement>('[data-conversation-item-refs]')].flatMap(node => JSON.parse(node.dataset.conversationItemRefs!) as ConversationItemRef[])
    expect(markerRefs, JSON.stringify(dom.container.querySelector<HTMLElement>('.recent-focus')?.dataset)).toEqual(expect.arrayContaining([native('same'), native('second'), captured('same'), captured('mailbox')]))
    expect(markerRefs).not.toContainEqual(native('untimed'))
  })
  const witnesses: unknown[] = []
  for (const ref of [native('same'), native('second'), captured('same'), native('untimed')]) {
    const before = useAppStore.getState().agentFocus
    await click(inputRecord(ref.source.kind, ref.source.recordId))
    expect(useAppStore.getState().agentFocus).toBe(before)
    expect(JSON.parse(overlay().querySelector('.recent-focus__message-body .log-turn')!.getAttribute('data-conversation-item-ref')!)).toEqual(ref)
    if (ref.source.recordId === 'untimed') expect(overlay().textContent).toContain('Record time unknown')
    const button = [...overlay().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Return to Context')!
    await click(button)
    await expectFocusReturn(ref)
    expect(useAppStore.getState().agentFocus.execution.reference).toEqual(location)
    witnesses.push({ itemRef: ref, rendered: located()!.dataset.conversationItemRef, selectedLocation: useAppStore.getState().agentFocus.execution.reference })
    if (ref.source.recordId !== 'untimed') await records()
  }
  expect(navigate.mock.calls).toEqual(Array.from({ length: 4 }, () => [SESSION, location]))
  expect(reads.length).toBeGreaterThan(0); expect(new Set(reads)).toEqual(new Set([SESSION]))
  expect(useAppStore.getState().tabs).toBe(workface); expect(useAppStore.getState().sessions[0]!.control.run).toEqual(run)
  expect(dom.draft(SESSION)).toBe('Keep original draft'); expect(terminal).toEqual({ mounted: 1, disposed: 0 }); noRuntime()
  const artifact = '.bagakit/feature-tracker/features/f-2wr8fmvnv/artifacts'
  await mkdir(artifact, { recursive: true }); await writeFile(join(artifact, 'T-016-consumer.json'), JSON.stringify({ witnesses, reads, terminal, runtimeActions: 0,
    chain: 'Mounted GlobalFocusSurface/RecentFocusTimeline/FocusMessagePreview → original Store.focusExecutionSession/selectMainRegion → ephemeral SessionPane intent → target Activity/useSessionConversationWindow/useConversationView → original Renderer conversation API/preload/Main IPC/Unix service → public Core readAgentConversation → built-in Claude JSONL reader and persisted captured originals → actual ConversationView/ConversationMessage row and focus',
    boundary: 'Native transcript and captured timeline fixtures; Terminal leaf controlled. No vendor CLI, physical keyboard, OS restart or installation claim.' }, null, 2) + '\n')
})

it('locates an accepted captured record while the original native history is unavailable', async () => {
  nativeRead.mockRejectedValue(Object.assign(new Error('Native source offline'), { code: 'AGENT_SESSION_HISTORY_LOCATOR_UNAVAILABLE' }))
  useAppStore.getState().setViewMode(SESSION, 'activity', { focus: false })
  await render()
  const observation = () => inspectConversationConsumers({ hostId: 'local', agentSessionId: SESSION }).consumers[0]
  await wait(() => {
    expect(observation()?.sourceError).toBeTruthy()
    expect(observation()?.accepted?.coverage).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: expect.objectContaining({ kind: 'captured' }), current: 'partial', gaps: [] }),
      expect.objectContaining({ source: expect.objectContaining({ kind: 'native' }), current: 'unavailable' })
    ]))
  })
  await click(dom.container.querySelector('[aria-label="View conversation records"]'))
  await wait(() => expect(inputRecord('captured', 'mailbox')).not.toBeNull())
  await click(inputRecord('captured', 'mailbox'))
  const body = overlay().querySelector('.recent-focus__message-body')!
  expect(JSON.parse(body.querySelector('.log-turn')!.getAttribute('data-conversation-item-ref')!)).toEqual(captured('mailbox'))
  const button = [...overlay().querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Return to Context')!
  await click(button)
  await expectFocusReturn(captured('mailbox'))
  expect(observation()?.sourceError?.message).toContain('Native source offline')
  expect(dom.container.querySelector('.activity-feed__overlay .conversation-read-issues__source')?.textContent).toContain('Native source offline')
  expect(dom.draft(SESSION)).toBe('Keep original draft')
  noRuntime()
})

it('wrong original source never matches an equal raw ID or equal body and keeps the original Terminal, record and draft', async () => {
  await render(); await records()
  const firstReads = reads.length, firstNativeReads = nativeRead.mock.calls.length
  const originalSession = useAppStore.getState().sessions.find(session => session.id === SESSION)
  if (originalSession?.kind !== 'agent') throw new Error('The original Agent control is unavailable')
  const run = originalSession.control.run
  type Read = typeof api.conversation.readAgentConversation
  const returned: Array<{ input: Parameters<Read>[0]; page: Awaited<ReturnType<Read>> }> = []
  const read = vi.mocked(api.conversation.readAgentConversation).getMockImplementation()!
  vi.mocked(api.conversation.readAgentConversation).mockImplementation(async (...args) => {
    const page = await read(...args); returned.push({ input: args[0], page }); return page
  })
  let outcome: MailboxMessageNavigationResult | undefined
  await act(async () => { void useAppStore.getState().revealConversationItem(native('same', 'different-original-source')).then(result => { outcome = result }) })
  await wait(() => expect(outcome?.kind).toBe('unavailable'))
  expect(outcome?.kind === 'unavailable' && outcome.itemRef).toEqual(native('same', 'different-original-source'))
  expect(useAppStore.getState().viewModes[SESSION]).toBe('terminal'); expect(located()).toBeNull()
  // The cold target Reader must establish its own current source. It may read
  // that original page once, but must never issue the forged exact record read.
  expect(reads).toHaveLength(firstReads + 1)
  const initialized = nativeRead.mock.calls.slice(firstNativeReads)
  expect(initialized).toHaveLength(1)
  expect(initialized[0]![0]).toBe(SESSION); expect(initialized[0]![1].cursor).toBeUndefined()
  expect(initialized[0]![2]).toEqual({ providerId: 'claude', nativeSessionId: 'native-original' })
  const roots = returned.filter(receipt => !receipt.input.cursor)
  expect(roots.length).toBeGreaterThan(0)
  for (const { input } of returned) {
    expect(input).toMatchObject({ hostId: 'local', agentSessionId: SESSION }); expect(input.record).toBeUndefined()
    if (input.nativeSource) expect(input.nativeSource).toEqual({ providerId: 'claude', nativeSessionId: 'native-original' })
  }
  const complete = returned.flatMap(receipt => receipt.page.window.complete ? [receipt.page] : [])
  expect(complete.length).toBeGreaterThan(0)
  const acceptedRefs = complete.flatMap(page => {
    expect(page.scope.sources.filter(source => source.kind === 'native')).toEqual([{ kind: 'native', providerId: 'claude', nativeSessionId: 'native-original' }])
    return page.items.flatMap(entry => entry.kind === 'item' ? entry.item.records.map(record => {
      expect(record.reference).not.toBeNull()
      if (!record.reference) throw new Error('The actual original source record has no exact reference')
      return record.reference
    }) : [])
  })
  // A completed captured frame may arrive before the native frame.
  expect(acceptedRefs.length).toBeGreaterThan(0)
  expect(acceptedRefs.filter(ref => ref.source.kind === 'native').every(ref => ref.hostId === 'local' && ref.agentSessionId === SESSION &&
    ref.source.kind === 'native' && ref.source.providerId === 'claude' && ref.source.nativeSessionId === 'native-original')).toBe(true)
  expect(acceptedRefs).not.toContainEqual(native('same', 'different-original-source'))
  expect(inputRecord('native', 'same').textContent).toContain(BODY)
  expect(useAppStore.getState().conversationRevealIntent).toBeNull(); expect(dom.draft(SESSION)).toBe('Keep original draft')
  const retained = useAppStore.getState().sessions.find(session => session.id === SESSION)
  expect(retained?.kind === 'agent' && retained.control.run).toEqual(run); expect(terminal).toEqual({ mounted: 1, disposed: 0 }); noRuntime()
})

it('a later input cancels an in-flight original read and its late result cannot switch mode or seize focus', async () => {
  await render(false)
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const nativeOwner = nativeRead.getMockImplementation()!
  nativeRead.mockImplementationOnce(async (...args) => { await hold; return nativeOwner(...args) })
  let outcome: MailboxMessageNavigationResult | undefined
  await act(async () => { void useAppStore.getState().revealConversationItem(native('same')).then(result => { outcome = result }) })
  await wait(() => expect(reads).toEqual([SESSION]))
  await act(async () => document.dispatchEvent(new Event('wheel')))
  await wait(() => expect(outcome).toEqual({ kind: 'cancelled' }))
  await act(async () => release()); await flush()
  expect(useAppStore.getState().viewModes[SESSION]).toBe('terminal'); expect(located()).toBeNull(); expect(useAppStore.getState().conversationRevealIntent).toBeNull()
  expect(terminal).toEqual({ mounted: 1, disposed: 0 }); expect(dom.draft(SESSION)).toBe('Keep original draft'); noRuntime()
})

it('an unmounted original occurrence keeps one cancellable intent, freezes its target and never rebinds to later focus', async () => {
  await render(false, false)
  const ref = native('same')
  let outcome: MailboxMessageNavigationResult | undefined
  await act(async () => { void useAppStore.getState().revealConversationItem(ref).then(result => { outcome = result }) })
  expect(useAppStore.getState().conversationRevealIntent?.itemRef).toEqual(ref)
  ref.source.recordId = 'changed-after-click'
  expect(useAppStore.getState().conversationRevealIntent?.itemRef.source.recordId).toBe('same')
  await act(async () => { expect(useAppStore.getState().focusExecutionSession('decoy')).toBe(true) })
  await wait(() => expect(outcome).toEqual({ kind: 'cancelled' }))
  await render(false); await flush()
  expect(useAppStore.getState().conversationRevealIntent).toBeNull(); expect(useAppStore.getState().viewModes[SESSION]).toBe('terminal'); expect(reads).toEqual([]); noRuntime()
})


it('original Mailbox still reveals only its user record through the same owner and never promotes Focus replies into input', async () => {
  await render(false)
  const panel = dom.container.querySelector<HTMLElement>('.composer-mailbox')!
  const tokens = readStyleSheet('./tokens.css')
  for (const name of ['--dur-enter', '--ease-enter']) {
    const value = new RegExp(`${name}:\\s*([^;]+);`, 'u').exec(tokens)?.[1]?.trim()
    expect(value, name).toBeTruthy(); panel.style.setProperty(name, value!)
  }
  let nativeOpen = false
  const matches = panel.matches.bind(panel)
  vi.spyOn(panel, 'matches').mockImplementation(selector => selector === ':popover-open' ? nativeOpen : matches(selector))
  const state = (newState: 'open' | 'closed') => {
    const before = new Event('beforetoggle'); Object.defineProperty(before, 'newState', { value: newState }); panel.dispatchEvent(before)
    nativeOpen = newState === 'open'
    const event = new Event('toggle'); Object.defineProperty(event, 'newState', { value: newState }); panel.dispatchEvent(event)
  }
  Object.defineProperties(panel, { showPopover: { configurable: true, value: () => state('open') }, hidePopover: { configurable: true, value: () => state('closed') } })
  await act(async () => panel.showPopover()); await flush()
  await click(panel.querySelector('[id$="-user-tab"]'))
  await wait(() => {
    const inputs = panel.querySelectorAll('.composer-mailbox__row')
    expect(inputs).toHaveLength(1); expect(inputs[0]!.textContent).toContain('Untimed original input')
  })
  expect(panel.querySelector('[data-record-key="timeline:same"]')).toBeNull()
  expect(panel.querySelector('.composer-mailbox__messages')?.textContent).not.toContain(BODY)
  await click(panel.querySelector('[id$="-agents-tab"]')); await click(panel.querySelector('[id$="-inbox-tab"]'))
  let user: HTMLElement | null = null
  await wait(() => { user = panel.querySelector(`[data-record-key="a2a:${mailboxMessageId}"]`); expect(user).not.toBeNull() })
  expect(panel.querySelector('[data-record-key="timeline:same"]')).toBeNull()
  expect(panel.querySelector('[data-record-key="a2a:same"]')).toBeNull()
  await click(user!.parentElement!.querySelector('.composer-mailbox__reveal'))
  await wait(() => expect(located()?.dataset.messageSourceKey).toBe(conversationMessageSourceKey(SESSION, captured('mailbox').source)))
  expect(JSON.parse(located()!.dataset.conversationItemRef!)).toEqual(captured('mailbox'))
  expect(located()!.textContent).toContain('Original collaboration input')
  expect(dom.draft(SESSION)).toBe('Keep original draft'); expect(terminal).toEqual({ mounted: 1, disposed: 0 }); noRuntime()
})


it('Focus keeps pending reading progress cancellable and hiding releases that intent without operating its original Run', async () => {
  await render(true, false)
  await records(); await click(inputRecord('native', 'same'))
  const button = [...overlay().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Return to Context')!
  await click(button)
  expect(overlay().textContent).toContain('Locating original record…')
  const navigation = button.closest('footer')!
  expect(navigation).not.toBeNull()
  expect(navigation.querySelector('[role="status"]')?.textContent).toBe('Locating original record…')
  expect(navigation.contains(overlay().querySelector('.recent-focus__message-body'))).toBe(false)
  expect(overlay().textContent).toContain(BODY)
  expect(useAppStore.getState().conversationRevealIntent?.itemRef).toEqual(native('same'))
  const before = reads.length
  await render(true, false, false); await flush()
  expect(useAppStore.getState().conversationRevealIntent).toBeNull()
  expect(useAppStore.getState().viewModes[SESSION]).toBe('terminal'); expect(reads).toHaveLength(before); noRuntime()
})

it('a failed return from another Context retains the exact original body and source diagnosis until a later explicit selection', async () => {
  expect(useAppStore.getState().focusExecutionSession('decoy')).toBe(true)
  await render(); await click(dom.container.querySelector('[aria-label="View conversation records"]'))
  const context = overlay().querySelector<HTMLSelectElement>('[aria-label="Conversation records Context"]')!
  await act(async () => { context.value = focusContextIdentityKey('local', SESSION); context.dispatchEvent(new Event('change', { bubbles: true })) })
  await wait(() => expect(inputRecord('native', 'same')).not.toBeNull())
  await click(inputRecord('native', 'same'))
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.kind === 'agent' && session.id === SESSION ? { ...session, providerId: 'codex' as const } : session) })))
  await click([...overlay().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Return to Context')!)
  await wait(() => expect(overlay().querySelector('.recent-focus__message-body')).not.toBeNull())
  const original = overlay().querySelector<HTMLElement>('.recent-focus__message-body .log-turn')!
  expect(original.textContent).toContain(BODY); expect(JSON.parse(original.dataset.conversationItemRef!)).toEqual(native('same'))
  expect(overlay().textContent).toContain('原生来源已变化')
  const navigation = [...overlay().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Return to Context')!.closest('footer')!
  expect(navigation).not.toBeNull()
  expect(navigation.querySelector('[role="status"]')?.textContent).toContain('原文仍可阅读和复制')
  expect(navigation.contains(original)).toBe(false)
  expect(useAppStore.getState().viewModes[SESSION]).toBe('terminal'); expect(useAppStore.getState().conversationRevealIntent).toBeNull()
  await act(async () => { expect(useAppStore.getState().focusExecutionSession('decoy')).toBe(true) }); await flush()
  expect(overlay().querySelector('.recent-focus__message-preview')).toBeNull(); noRuntime()
})
