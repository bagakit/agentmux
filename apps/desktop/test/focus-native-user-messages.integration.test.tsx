import { focusContextIdentityKey } from '../src/renderer/src/lib/focus-context-identity'
import { fixtureIso as _hygiene_fixtureIso } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { recordButtons, recordList, recordTotal, scanRecords, scrollRecords } from './helpers/focus-conversation-list'
import { act, createElement, useEffect } from 'react'
import { isolateCoreFixtureEnvironment } from './helpers/isolate-core-environment'
import { submitRecordedAgentMessage } from './helpers/recorded-agent-message'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { waitForConversation } from './helpers/wait-for-conversation'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxClient, AgentMuxFileAgentSessionStore, AgentProviderRegistry, defineAgentProvider, hashAgentCapability, issueAgentCapability, loadAgentSessions } from '@agentmux/core'
import * as ConversationRecords from '@agentmux/client-ui/conversation-records'
import { requestRelativeConversationView, type AgentConversationReadPage } from '@agentmux/core/conversation'
import type { AgentMuxStoredAgentSession } from '@agentmux/core'
import type { CtxmuxAdapterRun } from '../../../packages/core/src/ctxmux-run-adapter.js'
import type { AppConfig, SessionSnapshot } from '../src/shared/contracts'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { useSessionUserMessages } from '../src/renderer/src/lib/session-user-messages'
import { localDateTime } from '../src/renderer/src/lib/focus-time-window'
// Only the right-side terminal leaf is replaced. The built-in Claude history
// reader, public Client/FileStore, actual Store and Global Focus are real.
// Private recorded files are not a live CLI, physical keyboard, daemon or PTY.
vi.mock('../src/renderer/src/components/SessionObservationRegions', () => ({ SessionObservationRegions: () => createElement('output', { 'data-terminal-leaf': 'controlled' }) }))
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'

const NOW = Date.parse(_hygiene_fixtureIso(23803200000, "second"))
const HOUR = 3_600_000
const A = 'native-focus-a', B = 'native-focus-b', C = 'native-focus-c'
const baseline = useAppStore.getState()
const conversationCleanups: Array<() => unknown | Promise<unknown>> = []
const roots: Root[] = [], nodes: HTMLElement[] = [], clients: AgentMuxClient[] = [], directories: string[] = []
type NativeRecord = { uuid: string; type: string; message: { role: string; content: unknown }; timestamp?: string }
const record = (uuid: string, content: unknown, at: number | null = NOW - HOUR, type = 'user'): NativeRecord => ({ uuid, type, message: { role: type, content }, ...(at === null ? {} : { timestamp: new Date(at).toISOString() }) })
const nativeId = (id: string) => `native:claude:native-${A}:${id}`
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  for (const node of nodes.splice(0)) node.remove()
  for (const close of conversationCleanups.splice(0).reverse()) await close()
  for (const client of clients.splice(0)) await client.dispose()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  useAppStore.setState(baseline, true); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers()
  document.getElementById('agentmux-window-overlay-host')?.remove()
})

function floating() {
  const node = document.getElementById('agentmux-window-overlay-host')
  expect(node, 'Actual shared overlay host').not.toBeNull(); return node!
}

async function fixture(records: NativeRecord[], captured = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
  const directory = await mkdtemp(join(tmpdir(), 'focus-native-inputs-')); directories.push(directory)
  isolateCoreFixtureEnvironment(directory)
  const capability = issueAgentCapability()
  const store = new AgentMuxFileAgentSessionStore(join(directory, 'sessions.json'))
  const writeRecords = (values: NativeRecord[], id = A) => writeFile(join(directory, `${id}.jsonl`), values.map(value => JSON.stringify({ sessionId: `native-${id}`, ...value })).join('\n') + '\n')
  await writeRecords(records); await writeRecords([record('other', 'Another Context input')], B); await writeRecords([record('decoy', 'Same-name Context input')], C)
  const stored: AgentMuxStoredAgentSession[] = [A, C, B].map(id => ({ kind: 'agent', agentSessionId: id, providerId: 'claude', executorId: 'claude', hostId: 'local', workspacePath: directory,
    run: { runId: `${id}-original-run` }, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: `${id}-binding`, hookToken: `${id}-private`,
    ...(captured && id === B ? { capabilityHash: hashAgentCapability(capability) } : {}),
    semanticStatus: { state: 'done', source: 'native-hook', observedAt: 1, stateEnteredAt: 1 }, nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: `native-${id}`, transcriptPath: join(directory, `${id}.jsonl`) } }))
  for (const session of stored) await store.compareAndSwap(null, session)
  // The captured-only controlled input adapter has no physical screen. Native
  // records still use the unchanged built-in Claude history contribution.
  const base = new AgentProviderRegistry().get('claude')
  const { nativeConversationInput, asyncQuestionReply, providerFork, promptExecution, ...capabilities } = base.catalog.capabilities
  const nativeRead = vi.fn(base.readSessionHistoryPage!)
  const captureProvider = captured && defineAgentProvider({
    catalog: { ...base.catalog, resumeStrategy: { kind: 'none' }, capabilities: { ...capabilities, providerResume: false, permission: 'none' } },
    hook: base.hook, buildArgs: (_prompt, args) => [...args], planManagedHooks: base.planManagedHooks!,
    readSessionHistoryPage: nativeRead, readConversationChanges: base.readConversationChanges!,
    readSessionHistoryRecord: base.readSessionHistoryRecord!, observeSessionHistory: base.observeSessionHistory!
  })
  const client = new AgentMuxClient({ store, providers: [captureProvider || { ...base, readSessionHistoryPage: nativeRead }] }); clients.push(client)
  const inner = client as unknown as { connected: boolean; registry: { load(host: string): Promise<void> }; kernel: {
    isConnected(): boolean; identity(): object; status(runId: string): Promise<CtxmuxAdapterRun>; input(runId: string, operation: { expectedByte: number; data: string }): Promise<{ run: CtxmuxAdapterRun; appliedByteRange: { startByte: number; endByte: number } }>
  } & Record<string, unknown> }
  const forbiddenNames = ['connect', 'start', 'stop', 'resize', 'attach'] as const
  const forbidden: Array<{ mock: { calls: unknown[][] } }> = forbiddenNames.map(name => vi.spyOn(inner.kernel as Record<string, (...args: unknown[]) => unknown>, name).mockImplementation(() => { throw new Error(`Forbidden Runtime control: ${name}`) }))
  const writes: string[] = []
  if (captured) {
    await inner.registry.load('local'); inner.connected = true; inner.kernel.isConnected = () => true; inner.kernel.identity = () => ({ daemonInstanceId: 'controlled-input-adapter-no-daemon' })
    let cursor = 0
    const run = (runId: string): CtxmuxAdapterRun => ({ runId, nativeService: null, lifecycleOperationId: null, program: 'claude', args: [], workspacePath: directory, pid: 123, state: { type: 'running' }, cols: 80, rows: 24, latestOutputBytes: 0, firstAvailableByte: 0, acceptedInputBytes: cursor })
    inner.kernel.status = async id => run(id)
    inner.kernel.input = async (id, operation) => { expect(id).toBe(stored[0]!.run.runId); expect(operation.expectedByte).toBe(cursor); const startByte = cursor; cursor += Buffer.byteLength(operation.data); writes.push(operation.data); return { run: run(id), appliedByteRange: { startByte, endByte: cursor } } }
  } else {
    forbidden.push(vi.spyOn(inner.kernel, 'status').mockImplementation(async () => { throw new Error('No Runtime status required for history') }))
    forbidden.push(vi.spyOn(inner.kernel, 'input').mockImplementation(async () => { throw new Error('No Runtime input required for history') }))
  }
  const sessions: SessionSnapshot[] = stored.map(session => ({ id: session.agentSessionId, kind: 'agent', providerId: 'claude', executorId: 'claude', hostId: 'local', workspacePath: directory,
    label: session.agentSessionId === A ? 'Primary input Context' : 'Same worker name', createdAt: 1, updatedAt: 1, agentSessionUpdatedAt: 1, processState: 'running', latestOutputBytes: 0,
    status: { state: 'running', source: 'run-process', observedAt: 1 }, capabilities: { terminal: true, timeline: 'streaming', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
    control: { kind: 'agent', hostId: 'local', agentSessionId: session.agentSessionId, run: session.run } }))
  const config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private' }], executors: { claude: { label: 'Claude', providerId: 'claude', command: 'claude', args: [], env: {}, injectAgentMuxGuide: true } },
    workspaces: [{ id: 'native-project', hostId: 'local', name: 'Native inputs', path: directory, kind: 'folder' }], appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([])
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: directory })
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'directory', icon: null })
  const history = vi.spyOn(api.sessions, 'historyPage')
  const resource = vi.spyOn(api.sessions, 'historyResource').mockImplementation((ref, input) => client.sessionHistoryResource(ref.agentSessionId, input))
  const bridge = await desktopConversationReadBridge({ root: directory, client }, conversationCleanups)
  const read = vi.mocked(api.conversation.readAgentConversation)
  vi.spyOn(api.sessions, 'timeline').mockImplementation(ref => client.sessionTimeline(ref.agentSessionId))
  useAppStore.setState({ config, sessions, timelines: {}, tabs: {}, layouts: {}, recoveryCandidates: [], agentNames: {}, workspaceFileRevisions: {}, mainSurface: 'agents', activeWorkspaceId: 'native-project', error: null,
    agentFocus: { execution: { sessionId: A, history: [] }, pmo: { sessionId: null } } })
  client.onEvent(event => { if (event.type === 'agent-timeline') useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event }) })
  if (captured) {
    expect(useAppStore.getState().focusExecutionSession(A, undefined, { placeRunning: true })).toBe(true)
  }
  const element = document.createElement('div'); document.body.append(element); nodes.push(element)
  const root = createRoot(element); roots.push(root)
  const render = () => act(async () => root.render(createElement(GlobalFocusSurface)))
  const click = async (selector: string) => { const target = element.querySelector<HTMLButtonElement>(selector) ?? floating().querySelector<HTMLButtonElement>(selector); expect(target, selector).not.toBeNull(); await act(async () => target!.click()) }
  // This fixture records no project at message time. Inspect all projects.
  const show = async () => { await render(); await click('[aria-label="Show all timeline projects"]') }
  const wait = waitForConversation
  const windowSize = (count: number) => wait(() => expect(element.querySelector('.recent-focus')?.getAttribute('data-native-record-count')).toBe(String(count)))
  const action = async (label: string) => {
    const button = () => [...floating().querySelectorAll<HTMLButtonElement>('.recent-focus__input-actions button')].find(node => node.textContent === label)
    await wait(() => expect(button()?.disabled).toBe(false))
    await act(async () => button()!.click())
  }
  const readInputs = async () => { await click('[aria-label="View conversation records"]'); await wait(() => expect(floating().querySelector('[aria-label="Available conversation records"]')).not.toBeNull()) }
  const verifyNoRuntime = () => {
    expect(history).not.toHaveBeenCalled()
    expect(forbidden.map(spy => spy.mock.calls.length)).toEqual(forbidden.map(() => 0))
  }
  return { nativeRead, directory, store, client, sessions, element, history, read, bridge, resource, show, action, windowSize, writes, capability, click, wait, readInputs, writeRecords, verifyNoRuntime }
}

async function changeDate(h: Awaited<ReturnType<typeof fixture>>, timestamp: number) {
  await act(async () => { const input = h.element.querySelector<HTMLInputElement>('[aria-label="Focus history date and time"]')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, localDateTime(timestamp)); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })) })
}

it('built-in Provider → public Core → Store → mounted Focus keeps exact native and captured IDs, repeated bodies and unknown authors', async () => {
  const h = await fixture([record('one', 'Same body', NOW - 2 * HOUR), record('two', 'Same body')], true)
  const { wire } = await submitRecordedAgentMessage(h.client, B, A, 'focus-native-captured', 'Same body', h.capability)
  expect(h.writes).toEqual([wire + '\r'])
  await h.show()
  await waitForConversation(() => expect(h.element.querySelectorAll('.recent-focus__message')).toHaveLength(3), 2000)
  expect(useAppStore.getState().timelines[A]!.items.map(item => [item.id, item.authorAgentSessionId])).toEqual([['prompt:focus-native-captured', B]])
  const markers = [...h.element.querySelectorAll<HTMLButtonElement>('.recent-focus__message')]
  expect(markers.map(item => [item.dataset.inputMessageId, item.dataset.messageAuthor, item.closest<HTMLElement>('[data-focus-timeline-id]')!.dataset.focusTimelineId])).toEqual([
    [nativeId('one'), 'unknown', A], [nativeId('two'), 'unknown', A], ['captured:prompt:focus-native-captured', 'agent', A]
  ])
  await expectOpening(h, A)
  expect(h.nativeRead).toHaveBeenCalledOnce()
  expect(h.history).not.toHaveBeenCalled(); h.verifyNoRuntime()
  const before = useAppStore.getState().agentFocus
  await h.click(`[data-input-message-id="${nativeId('one')}"]`)
  const preview = floating().querySelector('[role="dialog"]')!.textContent
  expect(preview).toContain('Sender not recorded')
  expect(preview).not.toContain('Human')
  expect(preview).toContain('Same body')
  expect(useAppStore.getState().agentFocus).toBe(before)
  const proof = process.env.FOCUS_NATIVE_EVIDENCE_DIR ?? '.bagakit/feature-tracker/conversation-input-cards-artifacts/T006'
  await mkdir(proof, { recursive: true })
  await act(async () => writeFile(join(proof, 'public-captured-reader.json'), JSON.stringify({ now: NOW,
    config: useAppStore.getState().config, sessions: h.sessions, agentFocus: useAppStore.getState().agentFocus,
    timeline: await h.client.sessionTimeline(A), nativePage: await h.client.sessionHistoryPage(A), historySources: await h.client.sessionHistorySources(),
    writes: h.writes, boundary: 'Actual authenticated submitAgentMessage with a private input adapter; accepted captured ID and author remain distinct from built-in Claude native IDs. No vendor CLI or physical Terminal.'
  }, null, 2) + '\n'))
})

it('unknown-time native inputs stay accessible in Focus and ordered parts use the real shared message component', async () => {
  const h = await fixture([record('timed', 'Timed input'), record('untimed', [{ type: 'text', text: 'Before resource' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aW1hZ2U=' } }, { type: 'text', text: 'After resource' }], null)])
  await h.show(); await h.windowSize(2)
  await h.wait(() => expect(h.element.querySelectorAll('.recent-focus__message')).toHaveLength(1))
  expect([...h.element.querySelectorAll<HTMLElement>('.recent-focus__message')].map(item => item.dataset.inputMessageId)).toEqual([nativeId('timed')])
  const focus = useAppStore.getState().agentFocus
  await h.readInputs(); await h.click(`[data-input-message-id="${nativeId('untimed')}"]`)
  const preview = floating().querySelector<HTMLElement>(`[data-input-preview-id="${nativeId('untimed')}"]`)!
  expect(preview).not.toBeNull(); expect(floating().querySelector('[role="dialog"]')!.textContent).toContain('Record time unknown')
  const parts = [...preview.querySelector('.log-turn__body')!.children]
  expect(parts).toHaveLength(3); expect(parts[0]!.textContent).toBe('Before resource'); expect(parts[2]!.textContent).toBe('After resource')
  // The fixture embeds the word "image" as invalid PNG bytes. The public
  // resource read must keep its exact reference and show a retry in place.
  await h.wait(() => expect(parts[1]!.querySelector('.md-conversation-image__retry')).not.toBeNull())
  expect(h.resource.mock.calls).toEqual([[{ hostId: 'local', agentSessionId: A }, {
    source: { providerId: 'claude', nativeSessionId: `native-${A}` }, recordId: 'untimed', partIndex: 1,
    expectedReference: 'data:image/png;base64,aW1hZ2U=', representation: 'image'
  }]])
  expect(parts[1]!.textContent).toContain('Its reference is kept.')
  expect(h.nativeRead).toHaveBeenCalledOnce()
  expect(useAppStore.getState().agentFocus).toBe(focus); h.verifyNoRuntime()
})

it('out-of-window, future and missing-time records never get guessed time positions; only the explicit Context is read', async () => {
  const h = await fixture([record('old', 'Old input', NOW - 8 * HOUR), record('future', 'Future input', NOW + HOUR / 2), record('missing', 'Untimed input', null), record('current', 'Current input')])
  await h.show()
  await waitForConversation(() => {
    expect(h.element.querySelector('.recent-focus')?.getAttribute('data-native-record-count')).toBe('4')
    expect(h.element.querySelectorAll('.recent-focus__message')).toHaveLength(1)
  }, 2000)
  expect([...h.element.querySelectorAll<HTMLElement>('.recent-focus__message')].map(item => item.dataset.inputMessageId)).toEqual([nativeId('current')])
  await expectOpening(h, A)
  expect(h.nativeRead).toHaveBeenCalledOnce()
  const start = h.read.mock.calls.length
  const focus = useAppStore.getState().agentFocus
  await h.readInputs()
  const select = floating().querySelector<HTMLSelectElement>('[aria-label="Conversation records Context"]')!
  const key = focusContextIdentityKey('local', B)
  expect([...select.options].map(option => option.value)).toContain(key)
  await act(async () => { select.value = key; select.dispatchEvent(new Event('change', { bubbles: true })) })
  await waitForConversation(() => expect(floating().querySelector(`[data-input-message-id="native:claude:native-${B}:other"]`)).not.toBeNull(), 2000)
  await expectOpening(h, B, start)
  expect(h.nativeRead).toHaveBeenCalledTimes(2)
  expect(h.history).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentFocus).toBe(focus); h.verifyNoRuntime()
})

type Fixture = Awaited<ReturnType<typeof fixture>>
const listed = () => [...floating().querySelectorAll<HTMLElement>('[data-input-source="native"][data-input-message-id]')].map(item => item.dataset.inputMessageId)
const dialog = () => floating().querySelector('[role="dialog"]')!.textContent
const allListed = () => scanRecords(button => button.dataset.inputMessageId)
async function selectLastRecord(id: string) {
  const button = await scrollRecords(recordTotal() - 1)
  expect(button.dataset.inputMessageId).toBe(nativeId(id))
  await act(async () => button.click())
}

// An empty captured opening may arrive before the native source. The only
// additional request allowed here must carry its exact public continuation.
async function expectOpening(h: Fixture, id: string, start = 0) {
  const first: AgentConversationReadPage = await h.read.mock.results[start]!.value
  const opening = first.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')
  const requests = h.read.mock.calls.slice(start).map(([ref]) => [ref.hostId, ref.agentSessionId, ref.cursor])
  const expected = [['local', id, undefined]]
  if (!first.window.itemCount) {
    expect(opening?.continuation).toBeTruthy()
    expected.push(['local', id, opening!.continuation])
  }
  expect(requests).toEqual(expected)
}

// Check both cursor layers. A complete replacement can span multiple transport
// pages, but a single earlier action must advance the native source only once.
async function earlier(h: Fixture, count: number) {
  const start = h.read.mock.calls.length
  const prior: AgentConversationReadPage = await h.read.mock.results[start - 1]!.value
  const native = h.nativeRead.mock.calls.length
  await h.action('Read earlier records')
  await h.windowSize(count)
  expect(h.nativeRead).toHaveBeenCalledTimes(native + 1)
  const pages: AgentConversationReadPage[] = await Promise.all(h.read.mock.results.slice(start).map(result => result.value))
  expect(pages.map(page => page.window.complete)).toEqual(count - prior.window.itemCount === 100 ? [false, true] : [true])
  const navigation = prior.window.navigation
  const cursor = (navigation.available ?? navigation).older
  expect(cursor).toBeTruthy()
  expect(h.read.mock.calls.slice(start).map(([ref]) => [ref.hostId, ref.agentSessionId, ref.cursor]))
    .toEqual(pages.map((_, i) => ['local', A, i ? pages[i - 1]!.nextCursor : requestRelativeConversationView(cursor!)]))
}

it('an old window advances by explicit opaque cursors even when nearly all native records are assistant replies', async () => {
  const h = await fixture(Array.from({ length: 310 }, (_, index) => record(`raw-${index}`, index === 5 ? 'Far old input' : `Answer ${index}`, NOW - (index === 5 ? 24 : 1) * HOUR, index === 5 ? 'user' : 'assistant')))
  await h.show(); await h.windowSize(100)
  const initial = h.read.mock.calls.length
  await changeDate(h, NOW - 24 * HOUR)
  await h.readInputs()
  expect(h.read).toHaveBeenCalledTimes(initial)
  expect(h.nativeRead).toHaveBeenCalledOnce()
  expect(h.element.querySelector('.recent-focus__message')).toBeNull()
  for (const size of [200, 300]) {
    await earlier(h, size)
    expect(h.element.querySelector('.recent-focus__message')).toBeNull()
    expect(dialog()).toContain(`${size} native records retained`)
    expect(dialog()).toContain('Coverage incomplete')
  }
  await earlier(h, 310)
  const pages = await Promise.all(h.nativeRead.mock.results.map(result => result.value))
  expect(pages.map(page => page.items.length)).toEqual([100, 100, 100, 10])
  expect(h.nativeRead.mock.calls.map(([input]) => input.cursor)).toEqual([undefined, ...pages.slice(0, -1).map(page => page.nextCursor)])
  expect(h.element.querySelector(`[data-input-message-id="${nativeId('raw-5')}"]`)).not.toBeNull()
  expect(dialog()).toContain('Beginning of these available sources reached')
  expect(dialog()).toContain('310 native records retained'); h.verifyNoRuntime()
})

it('unrelated Session output causes zero new native reads or marker DOM replacement', async () => {
  const h = await fixture([record('one', 'Relevant input')])
  await h.show(); await h.windowSize(1)
  const marker = h.element.querySelector(`[data-input-message-id="${nativeId('one')}"]`)
  expect(marker).not.toBeNull()
  const projection = vi.spyOn(ConversationRecords, 'describeConversationWindow')
  const initial = h.read.mock.calls.length
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, [C]: { agentSessionId: C, revision: 1, items: [{ id: 'decoy-output', agentSessionId: C, kind: 'assistant_message', source: 'native-hook', status: 'complete', createdAt: NOW, updatedAt: NOW, title: 'Unrelated output', content: 'Only Context C changed' }] } } })))
  expect(h.nativeRead).toHaveBeenCalledOnce()
  expect(h.read).toHaveBeenCalledTimes(initial)
  expect(h.element.querySelector(`[data-input-message-id="${nativeId('one')}"]`)).toBe(marker)
  expect(projection).not.toHaveBeenCalled()
  await h.readInputs()
  expect(projection).not.toHaveBeenCalled()
  await act(async () => h.writeRecords([record('one', 'Relevant input'), record('related-new', 'New input in Context A')]))
  await h.action('Refresh source')
  await h.wait(() => expect(listed()).toEqual([nativeId('one'), nativeId('related-new')]))
  expect(h.read.mock.calls.filter(([input]) => !input.cursor).map(([input]) => input.agentSessionId)).toEqual([A, A])
  expect(h.nativeRead).toHaveBeenCalledTimes(2)
  expect(projection.mock.calls.some(([reading]) => reading.records.some(item => item.input?.id === nativeId('related-new')))).toBe(true)
  h.verifyNoRuntime()
})

it('explicit continuation rotates the full public window only after releasing the pinned body and selection', async () => {
  const h = await fixture(Array.from({ length: 1201 }, (_, index) => record(`row-${index}`, `Input body ${index}`)))
  await h.show(); await h.windowSize(100); await h.readInputs(); await selectLastRecord('row-1200')
  const preview = () => floating().querySelector<HTMLElement>(`[data-input-preview-id="${nativeId('row-1200')}"]`)
  const body = preview()!
  const text = body.querySelector('.log-turn__body p')!.firstChild!
  const selected = document.createRange(); selected.setStart(text, 0); selected.setEnd(text, 5)
  document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(selected)
  for (let size = 200; size <= 1200; size += 100) {
    await earlier(h, size)
    expect(preview()).toBe(body)
    expect(document.getSelection()!.toString()).toBe('Input')
  }
  await h.action('Read earlier records')
  await h.wait(() => expect(floating().querySelector('.recent-focus__input-error')?.textContent).toContain('The pinned original frame is retained'))
  const candidate: AgentConversationReadPage = await h.read.mock.results.at(-1)!.value
  expect(candidate.window).toMatchObject({ itemCount: 1200, complete: true, outside: {
    older: null, newer: { record: { agentSessionId: A, source: { kind: 'native', nativeSessionId: `native-${A}`, recordId: 'row-1200' } } }
  } })
  expect(preview()).toBe(body)
  expect(document.getSelection()!.toString()).toBe('Input')
  const ids = Array.from({ length: 1201 }, (_, index) => nativeId(`row-${index}`))
  expect(await allListed()).toEqual(ids.slice(1))
  expect(preview()).toBe(body)
  expect(document.getSelection()!.getRangeAt(0)).toBe(selected)
  expect(document.getSelection()!.toString()).toBe('Input')
  const reads = h.read.mock.calls.length
  await h.click('[aria-label="Close message"]'); await h.readInputs()
  expect(await allListed()).toEqual(ids.slice(0, 1200))
  expect(dialog()).toContain('Some records are outside this bounded reading window')
  expect(h.read).toHaveBeenCalledTimes(reads)
  const pages = await Promise.all(h.nativeRead.mock.results.map(result => result.value))
  expect(pages.map(page => page.items.length)).toEqual([...Array(12).fill(100), 1])
  h.verifyNoRuntime()
}, 20_000)

it.each(['Home', 'End'])('restores visible keyboard focus with %s after scrolling away from the focused endpoint', async key => {
  const h = await fixture(Array.from({ length: 200 }, (_, i) => record(`row-${i}`, `Record ${i}`)))
  await h.show(); await h.windowSize(100)
  // happy-dom has no layout. Deliver differently sized rows through the real
  // virtualizer's observer and use its rendered extent as the scroll range.
  vi.stubGlobal('ResizeObserver', class extends ResizeObserver {
    constructor(private readonly deliver: ResizeObserverCallback) { super(deliver) }
    override observe(target: Element, options?: ResizeObserverOptions) {
      if (!(target instanceof HTMLElement) || !target.matches('.recent-focus__input-list [role="listitem"]')) return super.observe(target, options)
      const size = { inlineSize: 300, blockSize: Number(target.dataset.index) % 2 ? 56 : 32 }
      queueMicrotask(() => {
        if (target.isConnected) this.deliver([{ target, contentRect: new DOMRect(0, 0, size.inlineSize, size.blockSize),
          borderBoxSize: [size], contentBoxSize: [size], devicePixelContentBoxSize: [size] }], this)
      })
    }
  })
  await h.readInputs()
  const list = recordList()
  Object.defineProperties(list, {
    clientHeight: { value: 120 },
    scrollHeight: { get: () => parseFloat((list.firstElementChild as HTMLElement).style.height) }
  })
  const scroll = (top: number) => act(async () => {
    list.scrollTop = top
    list.dispatchEvent(new Event('scroll'))
  })
  const rowTop = (button: HTMLElement) => parseFloat(button.parentElement!.style.top) - list.scrollTop
  const [first, second, third] = recordButtons()
  expect([rowTop(second!) - rowTop(first!), rowTop(third!) - rowTop(second!)]).toEqual([32, 56])
  await scroll(39)
  expect(second!.dataset.recordRawId).toBe('row-101')
  expect(rowTop(second!)).toBe(-7)
  await earlier(h, 200)
  expect(second!.isConnected).toBe(true)
  expect(second!.dataset.recordRawId).toBe('row-101')
  expect(rowTop(second!)).toBe(-7)
  const reads = h.read.mock.calls.length
  await scroll(key === 'Home' ? 0 : list.scrollHeight - list.clientHeight)
  const endpoint = recordButtons().at(key === 'Home' ? 0 : -1)!
  expect(endpoint.dataset.recordRawId).toBe(key === 'Home' ? 'row-0' : 'row-199')
  await act(async () => endpoint.focus())
  await scroll(2500)
  expect(document.activeElement).toBe(endpoint)
  expect(Math.abs(rowTop(endpoint))).toBeGreaterThan(list.clientHeight)
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  await act(async () => { endpoint.dispatchEvent(event) })
  // happy-dom's scrollTo updates scrollTop without delivering a scroll event.
  await act(async () => { list.dispatchEvent(new Event('scroll')) })
  expect(event.defaultPrevented).toBe(true)
  expect(document.activeElement).toBe(endpoint)
  expect(rowTop(endpoint)).toBe(key === 'Home' ? 0 : list.clientHeight - 56)
  expect(h.read).toHaveBeenCalledTimes(reads)
  h.verifyNoRuntime()
})

it('a focused record remains reachable across scroll, keyboard traversal and prepend until its source changes', async () => {
  const h = await fixture(Array.from({ length: 230 }, (_, i) => record(`key-${i}`, `Keyboard input ${i}`)))
  await h.show(); await h.windowSize(100); await h.readInputs()
  const list = recordList(), reads = h.read.mock.calls.length
  expect(recordTotal()).toBe(100)
  expect(recordButtons().length).toBeLessThanOrEqual(7)
  const first = recordButtons()[0]!
  expect(first.dataset.recordRawId).toBe('key-130')
  const key = async (name: string, expected: number, shiftKey = false, handled = true) => {
    const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, shiftKey })
    await act(async () => { document.activeElement!.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(handled)
    expect((document.activeElement as HTMLElement).dataset.recordRawId).toBe(`key-${expected}`)
    expect(recordButtons().length).toBeLessThanOrEqual(11)
  }
  await act(async () => first.focus())
  await key('Tab', 130, true, false)
  await key('End', 229)
  await key('Tab', 229, false, false)
  await key('ArrowUp', 228)
  await key('Tab', 229)
  await key('Tab', 228, true)
  await key('Home', 130)
  const scroll = vi.spyOn(list, 'scrollTo')
  await key('ArrowDown', 131)
  expect(scroll).not.toHaveBeenCalled()
  const focused = document.activeElement
  const middle = await scrollRecords(46)
  expect(document.activeElement).toBe(focused)
  expect(floating().querySelector('.recent-focus__message-body')).toBeNull()
  await act(async () => { middle.focus(); middle.click() })
  expect(middle.getAttribute('aria-pressed')).toBe('true')
  const body = floating().querySelector('.recent-focus__message-body')
  expect(body?.textContent).toContain('Keyboard input 176')
  await scrollRecords(0)
  expect(document.activeElement).toBe(middle)
  await key('ArrowUp', 175)
  expect(middle.isConnected).toBe(false)
  expect(floating().querySelector('.recent-focus__message-body')).toBe(body)
  expect(h.read).toHaveBeenCalledTimes(reads)
  const retained = await scrollRecords(45)
  const offset = list.scrollTop
  await earlier(h, 200)
  expect(document.activeElement).toBe(retained)
  expect(retained.parentElement!.getAttribute('aria-posinset')).toBe('146')
  expect(list.scrollTop).toBeGreaterThan(offset)
  expect(retained).toBe(await scrollRecords(145))
  expect((await scrollRecords(146)).getAttribute('aria-pressed')).toBe('true')
  expect(floating().querySelector('.recent-focus__message-body')).toBe(body)
  const select = floating().querySelector<HTMLSelectElement>('[aria-label="Conversation records Context"]')!
  await act(async () => { select.value = focusContextIdentityKey('local', B); select.dispatchEvent(new Event('change', { bubbles: true })) })
  await h.wait(() => expect(listed()).toEqual([`native:claude:native-${B}:other`]))
  expect(list.isConnected).toBe(false)
  expect(retained.isConnected).toBe(false)
  expect(recordButtons()[0]!.getAttribute('aria-pressed')).toBe('false')
  expect(floating().querySelector('.recent-focus__message-body')).toBe(body)
  expect(h.nativeRead).toHaveBeenCalledTimes(3)
  h.verifyNoRuntime()
})

it('Focus shares one window across markers, list and preview while an independent input summary releases its own view', async () => {
  const h = await fixture(Array.from({ length: 130 }, (_, index) => record(`shared-${index}`, `Shared input ${index}`)))
  const control = h.sessions[0]!.control
  expect(control.kind).toBe('agent')
  let summary: ReturnType<typeof useSessionUserMessages> | undefined
  function OtherConsumer() {
    const value = useSessionUserMessages(control.kind === 'agent' ? control : undefined)
    useEffect(() => { summary = value }, [value])
    return createElement('output', { 'data-other-consumer-count': value.messages.length })
  }
  const node = document.createElement('div'); document.body.append(node); nodes.push(node); const root = createRoot(node); roots.push(root)
  await act(async () => root.render(createElement(OtherConsumer)))
  await h.wait(() => expect(summary?.messages).toHaveLength(100))
  await act(async () => { await summary!.loadEarlier() })
  await h.wait(() => expect(summary?.messages).toHaveLength(130))
  expect(summary!.hasMore).toBe(false)
  await act(async () => { await summary!.loadEarlier() })
  expect(h.nativeRead).toHaveBeenCalledTimes(2)
  const summaryView = summary!.conversation.snapshot!.window
  await h.show(); await h.windowSize(100)
  expect(h.nativeRead).toHaveBeenCalledTimes(3)
  const initial = h.read.mock.calls.length
  const focus: AgentConversationReadPage = await h.read.mock.results.at(-1)!.value
  expect(focus.window.id).not.toBe(summaryView.id)
  const ids = Array.from({ length: 130 }, (_, index) => nativeId(`shared-${index}`))
  await h.readInputs()
  expect(await allListed()).toEqual(ids.slice(30))
  expect(dialog()).toContain('Earlier coverage is unknown')
  expect(dialog()).not.toContain('Beginning of these available sources reached')
  await selectLastRecord('shared-129')
  expect(dialog()).toContain('Shared input 129')
  expect(summary!.messages).toHaveLength(130)
  expect(h.read).toHaveBeenCalledTimes(initial)
  await act(async () => root.render(null))
  const release = vi.mocked(api.conversation.releaseConversationView)
  await h.wait(() => expect(release).toHaveBeenCalledOnce())
  await expect(release.mock.results[0]!.value).resolves.toMatchObject({ viewId: summaryView.id, released: true })
  await earlier(h, 130)
  expect(await allListed()).toEqual(ids)
  expect(h.nativeRead).toHaveBeenCalledTimes(4)
  expect(dialog()).toContain('Beginning of these available sources reached')
  h.verifyNoRuntime()
})

it('a real Source replacement keeps the old pinned input and only explicit Refresh reads a new Source', async () => {
  const h = await fixture(Array.from({ length: 210 }, (_, index) => record(`source-${index}`, `Old Source ${index}`)))
  await h.show(); await h.windowSize(100); await h.readInputs(); await earlier(h, 200)
  await selectLastRecord('source-209')
  const preview = () => floating().querySelector(`[data-input-preview-id="${nativeId('source-209')}"]`)
  const body = preview()
  expect(body?.textContent).toContain('Old Source 209')
  await act(async () => {
    const replacement = join(h.directory, 'replacement.jsonl')
    await writeFile(replacement, JSON.stringify({ sessionId: 'native-replacement', ...record('new-source', 'New Source body') }) + '\n')
    const original = (await loadAgentSessions(h.store)).find(session => session.agentSessionId === A)!
    expect(original.nativeHandle?.kind).toBe('provider')
    await h.store.compareAndSwap(original, { ...original, updatedAt: NOW, nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'native-replacement', transcriptPath: replacement } })
  })
  const initial = h.read.mock.calls.length
  await h.action('Read earlier records')
  await h.wait(() => expect(h.read).toHaveBeenCalledTimes(initial + 1))
  await act(async () => { await expect(h.read.mock.results[initial]!.value).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' }) })
  await h.wait(() => expect(floating().querySelector('.recent-focus__input-error')?.textContent).toContain('The exact original native source is not retained'))
  expect(preview()).toBe(body)
  expect(await allListed()).not.toContain('native:claude:native-replacement:new-source')
  expect(h.nativeRead).toHaveBeenCalledTimes(2)
  await h.action('Refresh source')
  await h.wait(() => expect(floating().querySelector('.recent-focus__input-error')?.textContent).toContain('The pinned original frame is retained'))
  expect(h.nativeRead).toHaveBeenCalledTimes(3)
  await expect(h.nativeRead.mock.results[2]!.value).resolves.toMatchObject({
    source: { providerId: 'claude', nativeSessionId: 'native-replacement' }, items: [{ id: 'new-source', kind: 'user-message' }]
  })
  expect(preview()).toBe(body)
  await h.click('[aria-label="Close message"]'); await h.readInputs()
  await h.wait(() => expect(listed()).toEqual(['native:claude:native-replacement:new-source']))
  expect(h.nativeRead).toHaveBeenCalledTimes(3)
  h.verifyNoRuntime()
})

// Hold a real, physically completed IPC response before delivery. This frame
// still needs a transport continuation, so an accidental resume is observable.
async function pendingEarlier(h: Fixture) {
  await h.show(); await h.windowSize(100); await h.readInputs()
  const start = h.read.mock.calls.length
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let pending: AgentConversationReadPage | undefined
  h.read.mockImplementationOnce(async (input, options) => {
    const page = await h.bridge.readAgentConversation(input, options)
    pending = page
    await gate
    return page
  })
  await h.action('Read earlier records')
  await h.wait(() => expect(pending?.window.complete).toBe(false))
  expect(pending!.nextCursor).toBeTruthy()
  return async () => {
    await act(async () => { release(); await h.read.mock.results[start]!.value })
    expect(h.read).toHaveBeenCalledTimes(start + 1)
    expect(h.nativeRead).toHaveBeenCalledTimes(2)
    await h.windowSize(100)
  }
}

it('hidden scope stops new old-window pages and discards a physically completed late page without disposing the shared Client', async () => {
  const h = await fixture(Array.from({ length: 210 }, (_, index) => record(`late-${index}`, `Input ${index}`)))
  const deliver = await pendingEarlier(h)
  await h.click('[aria-label="Collapse focus history"]')
  await deliver()
  expect(h.element.querySelector('.recent-focus__viewport')).toBeNull()
  await h.click('[aria-label="Show focus history"]'); await h.readInputs()
  expect(await allListed()).toEqual(Array.from({ length: 100 }, (_, i) => nativeId(`late-${110 + i}`)))
  expect(h.nativeRead).toHaveBeenCalledTimes(2)
  const retry = h.read.mock.calls.length
  const discarded = await h.read.mock.results[retry - 1]!.value
  expect(discarded.window.complete).toBe(false)
  await h.action('Read earlier records'); await h.windowSize(200)
  expect(h.read).toHaveBeenCalledTimes(retry + 2)
  const first = await h.read.mock.results[retry]!.value
  const last = await h.read.mock.results[retry + 1]!.value
  expect(first.window).toMatchObject({ id: discarded.window.id, complete: false })
  expect(first.nextCursor).toBeTruthy()
  expect(h.read.mock.calls[retry + 1]![0].cursor).toBe(first.nextCursor)
  expect(last.window).toMatchObject({ id: first.window.id, revision: first.window.revision, complete: true, itemCount: 200 })
  // Reopening may refresh the view before the retry. An exact frozen replay
  // needs no new Provider page. A different receipt must read exactly one.
  expect(h.nativeRead).toHaveBeenCalledTimes(first.window.replay === discarded.window.replay ? 2 : 3)
  expect(await allListed()).toEqual(Array.from({ length: 200 }, (_, i) => nativeId(`late-${10 + i}`)))
  h.verifyNoRuntime()
})

it('empty native pages and latest loading facts never claim a complete old window or a missing Source', async () => {
  const h = await fixture([])
  await h.show(); await h.readInputs()
  await h.wait(() => expect(h.element.querySelector('.recent-focus')?.getAttribute('data-read-source-count')).toBe('1'))
  await h.wait(() => expect(h.nativeRead.mock.settledResults[0]?.type).toBe('fulfilled'))
  await expect(h.nativeRead.mock.results[0]!.value).resolves.toMatchObject({
    source: { providerId: 'claude', nativeSessionId: `native-${A}` }, items: [], nextCursor: null
  })
  expect(dialog()).toContain('Earlier coverage is unknown')
  expect(dialog()).not.toContain('Beginning of these available sources reached')
  await h.action('Read earlier records')
  await h.wait(() => expect(dialog()).toContain('Beginning of these available sources reached'))
  expect(dialog()).toContain('0 native records retained')
  expect(h.nativeRead).toHaveBeenCalledOnce()
  h.verifyNoRuntime()
})

it.each(['Escape', 'button'] as const)('known captured Agent inspection stays read-only and navigation resolves the exact sender ID before the same-name decoy (%s)', async closeBy => {
  const h = await fixture([record('one', 'Native input')], true)
  const { wire } = await submitRecordedAgentMessage(h.client, B, A, 'sender-core', 'Known Agent input', h.capability)
  expect(h.writes).toEqual([wire + '\r'])
  await h.show()
  const senderMarker = () => h.element.querySelector<HTMLButtonElement>('[data-input-message-id="captured:prompt:sender-core"]')
  await waitForConversation(() => {
    expect(senderMarker()).not.toBeNull()
    expect(h.element.querySelector(`[data-input-message-id="${nativeId('one')}"]`)).not.toBeNull()
  }, 2000)
  await act(async () => useAppStore.getState().focusExecutionSession(B))
  await waitForConversation(() => expect(h.element.querySelector(`[data-input-message-id="native:claude:native-${B}:other"]`)).not.toBeNull(), 2000)
  // The Reader may finish opening with a cursor. Count the actual Provider
  // pages as well as the initial public requests for the two Contexts.
  const reads = vi.mocked(api.conversation.readAgentConversation).mock
  expect(reads.calls.filter(([ref]) => !ref.cursor).map(([ref]) => [ref.hostId, ref.agentSessionId])).toEqual([['local', A], ['local', B]])
  expect(h.nativeRead).toHaveBeenCalledTimes(2)
  await expect(Promise.all(h.nativeRead.mock.results.map(result => result.value))).resolves.toMatchObject([
    { source: { providerId: 'claude', nativeSessionId: `native-${A}` }, items: [{ id: 'one' }] },
    { source: { providerId: 'claude', nativeSessionId: `native-${B}` }, items: [{ id: 'other' }] }
  ])
  expect(h.history).not.toHaveBeenCalled()
  expect([...h.element.querySelectorAll<HTMLElement>('.recent-focus__message[data-message-source="native"]')]
    .map(node => [node.closest<HTMLElement>('[data-focus-timeline-id]')!.dataset.focusTimelineId, node.dataset.inputMessageId]).sort())
    .toEqual([[A, nativeId('one')], [B, `native:claude:native-${B}:other`]])
  const origin = useAppStore.getState().agentFocus
  expect(origin.execution.sessionId).toBe(B)
  const marker = senderMarker()!
  await act(async () => marker.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: null })))
  await waitForConversation(() => expect(floating().querySelector('[role="tooltip"]')).not.toBeNull(), 2000)
  const summary = floating().querySelector<HTMLElement>('[role="tooltip"]')!
  expect(summary.dataset.messageAuthor).toBe('agent')
  expect(summary.textContent).toContain('Same worker name')
  expect(summary.textContent).toContain('Known Agent input')
  expect(useAppStore.getState().agentFocus).toBe(origin)
  await act(async () => { marker.focus(); marker.click() })
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(A)
  expect(marker.isConnected).toBe(false)
  const senderDetails = floating().querySelector('.recent-focus__sender-details')
  expect(senderDetails).not.toBeNull()
  expect(senderDetails!.textContent).toContain('Sender Run not recorded')
  expect(senderDetails!.textContent).toContain(B)
  expect(floating().querySelector('[role="dialog"]')!.textContent).not.toContain(`${B}-original-run`)
  const knownBody = floating().querySelector<HTMLElement>('[data-input-preview-id="captured:prompt:sender-core"] .log-turn')
  expect(knownBody).not.toBeNull(); expect(knownBody!.dataset.speakerRole).toBe('agent')
  expect(knownBody!.querySelector('.conversation-avatar--human')).toBeNull()
  const dismiss = async (method: 'Escape' | 'button' | 'pointer' = 'Escape', moveTo?: HTMLElement) => {
    await waitForConversation(() => expect(document.activeElement?.closest('[role="dialog"]')).toBeTruthy(), 2000)
    await act(async () => {
      if (method === 'Escape') {
        moveTo?.focus()
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      } else {
        const close = floating().querySelector<HTMLButtonElement>('[aria-label="Close message"]')!
        close.focus()
        // Native Enter and Space activation delivers a click with no pointer count.
        if (method === 'button') close.click()
        else close.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }))
      }
    })
    expect(floating().querySelector('[role="dialog"]')).toBeNull()
    expect(floating().querySelector('[role="tooltip"]')).toBeNull()
  }
  // Selecting A remounted the track. The same record on another presentation
  // cannot claim the original marker's keyboard focus.
  const current = senderMarker()!
  expect(current.isConnected).toBe(true)
  const other = current.cloneNode(true) as HTMLButtonElement
  h.element.querySelector(`[data-focus-timeline-id="${B}"]`)!.prepend(other)
  await dismiss(closeBy)
  expect(document.activeElement).toBe(current)
  other.remove()
  await act(async () => current.click())
  await dismiss()
  expect(document.activeElement).toBe(current)

  const scope = h.element.querySelector<HTMLButtonElement>('[aria-label="Follow selected project"]')!
  await act(async () => current.click())
  await dismiss('Escape', scope)
  expect(document.activeElement).toBe(scope)
  await act(async () => current.click())
  await dismiss('pointer')
  expect(document.activeElement).toBe(scope)

  await act(async () => { current.focus(); current.click() })
  await h.click('[aria-label="Previous focus window"]')
  expect(senderMarker()).toBeNull()
  await dismiss()
  expect(document.activeElement?.closest('.recent-focus__message')).toBeNull()
  await h.click('[aria-label="Return to current focus window"]')
  await act(async () => senderMarker()!.click())
  await h.click('.recent-focus__sender-link')
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(B)
  expect(useAppStore.getState().agentFocus.execution.sessionId).not.toBe(C)
  expect(h.writes).toEqual([wire + '\r'])
  expect(floating().querySelector('[role="dialog"]')).toBeNull(); h.verifyNoRuntime()
})

it('same Source repeated records across accepted pages are deduplicated without deduplicating equal bodies', async () => {
  const h = await fixture(Array.from({ length: 130 }, (_, index) => record(`duplicate-${index}`, 'Equal body')))
  await h.show(); await h.windowSize(100); await h.readInputs()
  const ids = Array.from({ length: 130 }, (_, index) => nativeId(`duplicate-${index}`))
  expect(await allListed()).toEqual(ids.slice(30))
  const start = h.read.mock.calls.length
  const first: AgentConversationReadPage = await h.read.mock.results[start - 1]!.value
  // Request a full Core replacement instead of the compact base-range update:
  // these are the same 100 original records crossing the real transport again.
  const cursor = first.window.navigation.older!
  expect(cursor).toBeTruthy()
  h.read.mockImplementationOnce((input, options) => h.bridge.readAgentConversation({ ...input, cursor }, options))
  await h.action('Read earlier records'); await h.windowSize(130)
  expect(h.read.mock.calls[start]![0].cursor).toBe(requestRelativeConversationView(cursor))
  const pages: AgentConversationReadPage[] = await Promise.all(h.read.mock.results.slice(start).map(result => result.value))
  const originals = (page: AgentConversationReadPage) => page.items.flatMap(entry => entry.kind === 'item' ? entry.item.records.map(record => record.id) : [])
  expect(originals(first)).toHaveLength(100)
  expect(pages.flatMap(originals)).toHaveLength(130)
  expect(pages.flatMap(originals)).toEqual(expect.arrayContaining(originals(first)))
  expect(await allListed()).toEqual(ids)
  expect(dialog()).toContain('130 native records retained')
  expect(h.nativeRead).toHaveBeenCalledTimes(2)
  h.verifyNoRuntime()
})

it('document hiding and a late old-Context result never read subsequent pages or contaminate the newly selected Context', async () => {
  const h = await fixture(Array.from({ length: 210 }, (_, index) => record(`hidden-${index}`, `Old Context ${index}`)))
  const deliver = await pendingEarlier(h)
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  await deliver()
  // Hidden readers park the already accepted view. Only the late range is absent.
  expect(await allListed()).toEqual(Array.from({ length: 100 }, (_, i) => nativeId(`hidden-${110 + i}`)))
  expect(h.element.querySelector(`[data-input-message-id="${nativeId('hidden-109')}"]`)).toBeNull()
  const start = h.read.mock.calls.length
  await act(async () => useAppStore.getState().focusExecutionSession(B))
  expect(h.read).toHaveBeenCalledTimes(start)
  visibility.mockReturnValue('visible'); await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  await h.windowSize(101)
  await expectOpening(h, B, start)
  expect(h.nativeRead).toHaveBeenCalledTimes(3)
  await h.readInputs()
  expect(listed()).toEqual([`native:claude:native-${B}:other`])
  h.verifyNoRuntime()
})

it('record time zero remains real, while a public page from another Context is rejected without inventing Source or coverage', async () => {
  const h = await fixture([record('epoch', 'Epoch input', 0), record('one', 'Current input')])
  await h.show(); await h.windowSize(2)
  const start = h.read.mock.calls.length
  await changeDate(h, 0)
  const selector = `[data-input-message-id="${nativeId('epoch')}"]`
  const marker = h.element.querySelector<HTMLElement>(selector)!
  expect(marker).not.toBeNull(); expect(marker.dataset.messageAt).toBe('0'); expect(marker.style.left).toBe('75%')
  const focus = useAppStore.getState().agentFocus
  await h.readInputs()
  expect(h.read).toHaveBeenCalledTimes(start)
  const read = h.client.readAgentConversation.bind(h.client)
  const wrong = vi.spyOn(h.client, 'readAgentConversation').mockImplementationOnce(() => read({ hostId: 'local', agentSessionId: B }))
  await h.action('Refresh source')
  await h.wait(() => expect(floating().querySelector('.recent-focus__input-error')?.textContent).toContain('another conversation source'))
  expect(wrong.mock.calls[0]![0]).toMatchObject({ hostId: 'local', agentSessionId: A })
  await expect(wrong.mock.results[0]!.value).resolves.toMatchObject({ hostId: 'local', agentSessionId: B })
  await expect(h.read.mock.results[start]!.value).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
  expect(h.element.querySelector(selector)).toBe(marker)
  expect(listed()).toEqual([nativeId('epoch'), nativeId('one')])
  expect(dialog()).toContain('Earlier coverage is unknown')
  expect(useAppStore.getState().agentFocus).toBe(focus); h.verifyNoRuntime()
})
