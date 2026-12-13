// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { homedir, tmpdir } from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { appendFileSync } from 'node:fs'
import { createWorkspaceLayout, moveTabToNewGroup } from '@agentmux/layout'
import { AgentMuxClient } from '../../../packages/core/src/client'
import { AgentMuxFileAgentSessionStore } from '../../../packages/core/src/agent-session-store'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { normalizeAgentTimelineItem } from '@agentmux/core/timeline'
import { WorkspaceWorkbench } from '../src/renderer/src/components/WorkspaceWorkbench'
import { App } from '../src/renderer/src/App'
import { addWorkbenchRegion, createWorkbenchTab, focusWorkbenchTabRegion } from '../src/renderer/src/lib/workbench-tabs'
import type { RegionSwapMenuEntry } from '../src/renderer/src/lib/workbench-tab-actions'
import type { WorkbenchViewTargets } from '../src/renderer/src/lib/workbench-presentation'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { browserProfiles } from '../src/renderer/src/lib/browser-profiles'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { waitForAgentCardReading } from './helpers/agent-card-conversation-fixture'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'


// Keep the original Store, Workbench, Pane, Activity, Composer and editor.
// Only PTY painting and the native Desktop API ports are controlled in Node.
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => <div data-original-terminal /> }))

type Counts = {
  workspace: number
  hosts: Record<string, number>
  trees: Record<string, number>
  paneRender: Record<string, number>
  composerRender: Record<string, number>
  paneCommit: Record<string, number>
  composerCommit: Record<string, number>
  browser: Record<string, number>
  paneProps: Record<string, { visible: boolean; interactiveResize: boolean }>
  menus: Record<string, readonly RegionSwapMenuEntry[]>
}
const globals = globalThis as typeof globalThis & { __retainedTabCounts: Counts }
const counts = () => globals.__retainedTabCounts
function reset() {
  globals.__retainedTabCounts = { workspace: 0, hosts: {}, trees: {}, paneRender: {}, composerRender: {},
    paneCommit: {}, composerCommit: {}, browser: {}, paneProps: {}, menus: {} }
}
const dom = composerDOM()
const a = 'retained-agent-a', b = 'retained-agent-b'
const browser = { id: 'retained-browser', mode: 'normal' as const, navigationId: 'original-navigation',
  profileId: 'original-profile', url: 'https://example.test/original', title: 'Original page', loading: false,
  canGoBack: false, canGoForward: false, viewport: 'responsive' as const, error: null, driving: false, appLinkPrompt: null }
const region = (id: string) => dom.container.querySelector<HTMLElement>(`[data-workbench-region-id="${id}"]`)!
const settle = async () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
const noNative = () => [api.browser.create, api.browser.restore, api.browser.armPresentationCapture,
  api.browser.captureScreenshot, api.browser.openDevTools]

beforeEach(() => {
  expect(homedir()).toBe(process.env.AGENTMUX_RETAINED_TAB_PRIVATE_HOME)
  for (const name of ['HOME', 'CODEX_HOME', 'AGENTMUX_RUNTIME_DIR', 'AGENTMUX_STATE_DIR']) {
    expect(process.env[name]).toContain(process.env.AGENTMUX_RETAINED_TAB_PRIVATE_ROOT)
  }
  reset()
  onTestFinished(() => { vi.unstubAllGlobals() })
  vi.spyOn(Date, 'now').mockReturnValue(_historyFixtureEpoch(0, 1, 0))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = vi.fn()
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  vi.spyOn(api.automation, 'workspace').mockResolvedValue({ rows: [], coverage: [], asOf: 1 })
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  const sourceFor = (reference: { agentSessionId: string }) => ({ providerId: 'codex', nativeSessionId: `original-source-${reference.agentSessionId}` })
  vi.spyOn(api.sessions, 'observeHistory').mockImplementation(async reference => ({ source: sourceFor(reference), dispose() {} }))
  vi.spyOn(api.sessions, 'historyPage').mockImplementation(async reference => ({ agentSessionId: reference.agentSessionId, source: sourceFor(reference), items: [], nextCursor: null }))
  vi.spyOn(api.sessions, 'readHistory').mockImplementation(async (reference, input) => ({ ...reference, source: input.source,
    kind: 'user-message', revision: 'a'.repeat(64), availability: 'empty', order: 'newest-first', items: [], userMessages: [],
    budgetBytes: 128 * 1024, scan: { examined: 0, complete: true }, nextCursor: null }))
  vi.spyOn(api.browser, 'registerPresentation').mockImplementation(async request => ({ leaseId: `original-${request.occurrence.presentationId}` }))
  vi.spyOn(api.browser, 'updatePresentation').mockResolvedValue(undefined)
  vi.spyOn(api.browser, 'removePresentation').mockResolvedValue(undefined)
  vi.spyOn(api.browser, 'create'); vi.spyOn(api.browser, 'restore'); vi.spyOn(api.browser, 'armPresentationCapture')
  vi.spyOn(api.browser, 'captureScreenshot'); vi.spyOn(api.browser, 'openDevTools')
})

async function append(client: AgentMuxClient, sessionId: string, content: string) {
  const revision = (useAppStore.getState().timelines[sessionId]?.revision ?? 0) + 1
  const item = normalizeAgentTimelineItem({ id: `record-${sessionId}-${revision}`, agentSessionId: sessionId,
    kind: 'assistant_message', status: 'complete', source: 'native-hook', title: 'Original reading',
    content, createdAt: _historyFixtureEpoch(0, 0, 100) + revision, updatedAt: _historyFixtureEpoch(0, 0, 100) + revision })
  await client['persistAndPublishTimeline']({ type: 'append', agentSessionId: sessionId, item },
    { source: 'native-hook', observedAt: item.updatedAt, run: { runId: `run-${sessionId}` } }, 'local')
  const { content: displayExcerpt, ...metadata } = item
  expect(useAppStore.getState().timelines[sessionId]!.items.at(-1)).toEqual({ ...metadata, displayExcerpt })
  expect(useAppStore.getState().timelines[sessionId]!.stream?.sequence).toBe(revision)
}
async function fixture(kind: 'browser' | 'agent', extras: string[] = []) {
  // Core keeps the complete records. The Renderer consumes compact events and reads
  // the original bodies through the shared Reader over RPC, IPC and preload.
  const root = await mkdtemp(join(tmpdir(), 'retained-reading-'))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.json'))
  const sessions = [a, b, ...extras].map(id => composerSession(id))
  const client = new AgentMuxClient({ store })
  const pending: Promise<unknown>[] = []
  const closes: Array<() => unknown | Promise<unknown>> = []
  onTestFinished(async () => {
    await Promise.allSettled(pending)
    for (const close of closes.reverse()) await close()
    await client.dispose()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  for (const session of sessions) {
    const { hostId, agentSessionId, run } = session.control
    await store.compareAndSwap(null, { kind: 'agent', hostId, agentSessionId, run, retiredRuns: [],
      providerId: session.providerId, executorId: session.executorId, workspacePath: session.workspacePath,
      createdAt: session.createdAt, updatedAt: session.updatedAt, hookBindingId: session.id, hookToken: 'fixture-token' })
  }
  vi.spyOn(api.sessions, 'timeline').mockImplementation(control => {
    expect(control.hostId).toBe('local')
    const read = client.sessionTimeline(control.agentSessionId)
    pending.push(read)
    return read
  })
  closes.push(client.onEvent(event => {
    if (event.type === 'agent-timeline') useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event })
  }, { observeMessages: false }))
  const reader = await desktopConversationReadBridge({ root, client }, closes)
  vi.mocked(api.conversation.releaseConversationView).mockImplementation(input => {
    const release = reader.releaseConversationView(input)
    pending.push(release)
    return release
  })

  const tabB = createWorkbenchTab('tab-b', { kind: 'agent', phase: 'attached', workspaceId: 'workspace', regionId: 'region-b', sessionId: b })
  const tabA = createWorkbenchTab('tab-a', kind === 'browser'
    ? { ...browser, browserId: browser.id, kind: 'browser', workspaceId: 'workspace', regionId: 'region-a' }
    : { kind: 'agent', phase: 'attached', workspaceId: 'workspace', regionId: 'region-a', sessionId: a })
  useAppStore.setState({ config: composerConfig, loading: false, sessions,
    tabs: { [tabB.id]: tabB, [tabA.id]: tabA }, layouts: { workspace: createWorkspaceLayout('group', [tabB.id, tabA.id]) },
    mainSurface: 'workbench', activeWorkspaceId: 'workspace', workbenchSpaceSelection: null, retainedSpatialFocus: null,
    workbenchNavigationInputPolicy: null, agentNames: { [a]: 'Original A', [b]: 'Original B' }, sessionNameMetadata: {},
    pendingAgentLaunches: {}, recoveryCandidates: [], viewModes: { [a]: 'activity', [b]: 'activity' }, timelines: {},
    agentComposerDrafts: { [a]: 'Original A draft', [b]: 'Original B draft' }, agentSteerQueues: {}, agentSteerInFlight: {},
    scratchTopicSnapshots: {}, noticeReadReceipts: {}, runtimeEndpointWarnings: [], runtimeOwnershipWarnings: [],
    displacedAgentSessionIds: [], notificationEvents: [], error: null, errorNoticeContext: null,
    workbenchSaveWarning: null, nameSaveUnconfirmed: null, nameEditFailure: null, desktopNavigationNotice: null })
  await append(client, b, 'Original B reading')
  if (kind === 'agent') await append(client, a, 'Original A reading')
  return { tabA, tabB, client }
}
function preserveB() {
  const state = useAppStore.getState(), session = state.sessions.find(value => value.id === b)!
  const node = region('region-b'), editor = node.querySelector<HTMLElement>('.ProseMirror')!, feed = node.querySelector<HTMLElement>('.activity-feed')!
  feed.scrollTop = 73
  const range = document.createRange(); range.selectNodeContents(editor)
  document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range)
  return { node, editor, feed, selection: document.getSelection()!.toString(), tab: state.tabs['tab-b'],
    session, control: session.control, run: session.control.run, draft: state.agentComposerDrafts[b], layout: state.layouts }
}
function unchangedB(original: ReturnType<typeof preserveB>) {
  const state = useAppStore.getState(), session = state.sessions.find(value => value.id === b)!
  expect(state.tabs['tab-b']).toBe(original.tab); expect(session).toBe(original.session)
  expect(session.control).toBe(original.control); expect(session.control.run).toBe(original.run)
  expect(state.layouts).toBe(original.layout); expect(state.agentComposerDrafts[b]).toBe(original.draft)
  expect(region('region-b')).toBe(original.node); expect(original.node.querySelector('.ProseMirror')).toBe(original.editor)
  expect(original.node.querySelector('.activity-feed')).toBe(original.feed); expect(original.feed.scrollTop).toBe(73)
  expect(document.getSelection()!.toString()).toBe(original.selection)
  for (const port of noNative()) expect(port).not.toHaveBeenCalled()
}
function zeroB(phase: string) {
  const current = structuredClone(counts())
  if (process.env.AGENTMUX_RETAINED_TAB_SAMPLES) appendFileSync(process.env.AGENTMUX_RETAINED_TAB_SAMPLES, JSON.stringify({ phase, counts: current }) + '\n')
  expect.soft(current.hosts['tab-b'] ?? 0, 'Unchanged B content owner renders').toBe(0)
  expect.soft(current.paneRender[b] ?? 0, 'Unchanged B Pane renders').toBe(0)
  expect.soft(current.composerRender[b] ?? 0, 'Unchanged B Composer renders').toBe(0)
  expect.soft(current.paneCommit[b] ?? 0, 'Unchanged B Pane commits').toBe(0)
  expect.soft(current.composerCommit[b] ?? 0, 'Unchanged B Composer commits').toBe(0)
}
function initialProgressCost(extraIds: readonly string[]) {
  const controls = document.querySelectorAll('.continuous-progress-control')
  const reads = {
    progress: vi.mocked(api.continuousProgress.list).mock.calls.length,
    schedules: vi.mocked(api.schedule.list).mock.calls.length,
    directory: vi.mocked(api.automation.workspace).mock.calls.length
  }
  const extras = extraIds.map(id => {
    const node = dom.container.querySelector('[data-workbench-region-id="region-' + id + '"]')
    const control = node?.querySelector('.continuous-progress-control') ?? null
    return { id, nodeFound: node !== null, elements: node ? 1 + node.querySelectorAll('*').length : null,
      progressRoot: control !== null, progressDescendants: control?.querySelectorAll('*').length ?? 0,
      prosemirror: node?.querySelectorAll('.ProseMirror').length ?? null,
      activity: node?.querySelectorAll('.activity-feed').length ?? null,
      terminal: node?.querySelector('[data-original-terminal]') ?? null }
  })
  if (process.env.AGENTMUX_RETAINED_TAB_SAMPLES) appendFileSync(process.env.AGENTMUX_RETAINED_TAB_SAMPLES,
    JSON.stringify({ phase: 'initial-progress-cost', extraCount: extraIds.length,
      totalElements: dom.container.querySelectorAll('*').length, controls: controls.length,
      reads, controlDescendants: Array.from(controls, control => control.querySelectorAll('*').length),
      extras: extras.map(({ terminal, ...row }) => ({ ...row, controlledTerminal: terminal !== null })) }) + '\n')
  expect(controls, 'A retained Tab owns an opener, without a hidden Automation controller').toHaveLength(0)
  expect(reads).toEqual({ progress: 0, schedules: 0, directory: 0 })
  for (const row of extras) {
    expect(row.nodeFound, row.id).toBe(true)
    expect(row.progressRoot, row.id).toBe(false)
    expect(row.progressDescendants, row.id).toBe(0)
    expect(row.prosemirror, row.id).toBe(0)
    expect(row.activity, row.id).toBe(0)
    expect(row.terminal, row.id).not.toBeNull()
  }
  return extras
}
async function prepare(kind: 'browser' | 'agent') {
  const original = await fixture(kind)
  await dom.render(<WorkspaceWorkbench workspaceId="workspace" visible />); await settle()
  expect(dom.container.querySelectorAll('.retained-workbench-region')).toHaveLength(2)
  expect(region('region-b').querySelector('.ProseMirror')!.textContent).toBe('Original B draft')
  await waitForAgentCardReading(() => expect(region('region-b').querySelector('.activity-feed')!.textContent).toContain('Original B reading'))
  if (kind === 'browser') {
    // Wait for the real deferred renderer before measuring the original address and retained Tab.
    await act(async () => { await import('../src/renderer/src/components/BrowserPane') })
    await waitForAgentCardReading(() =>
      expect(region('region-a').querySelector<HTMLInputElement>('[aria-label="Browser address"]')?.value).toBe(browser.url))
  }
  for (const field of ['paneRender', 'paneCommit', 'composerRender', 'composerCommit'] as const) expect(counts()[field][b]).toBeGreaterThan(0)
  await act(async () => useAppStore.setState({ mainSurface: 'agents' }))
  await dom.render(<WorkspaceWorkbench workspaceId="workspace" visible={false} />); await settle()
  const preserved = preserveB()
  reset()
  return { ...original, preserved }
}

it('opens Automation on demand from the Session header and retains its editor through the global view', async () => {
  await fixture('agent')
  const createSchedule = vi.spyOn(api.schedule, 'create')
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  useAppStore.setState({ initialize: vi.fn(async () => () => {}), projectRailOpen: false, toolsOpen: false })
  await dom.render(<App />); await settle()
  await waitForAgentCardReading(() => expect(region('region-b').querySelector('.activity-feed')!.textContent).toContain('Original B reading'))
  initialProgressCost([])
  const header = document.querySelector<HTMLElement>(`.agent-region-header[data-agent-session-id="${b}"]`)!
  const opener = header.querySelector<HTMLButtonElement>('[aria-label^="Automation for "]')!
  await act(async () => {
    opener.click()
    await import('../src/renderer/src/components/automation/AutomationWindow')
  })
  const dialog = document.querySelector<HTMLElement>('.automation-window')!
  const control = dialog.querySelector<HTMLElement>('.continuous-progress-control')!
  expect(document.querySelectorAll('.continuous-progress-control')).toHaveLength(1)
  const session = composerSession(b)
  const target = { hostId: session.control.hostId, agentSessionId: session.control.agentSessionId,
    providerId: session.providerId, workspacePath: session.workspacePath }
  expect(api.continuousProgress.list).toHaveBeenCalledExactlyOnceWith(target)
  expect(api.schedule.list).toHaveBeenCalledExactlyOnceWith({ target })
  expect(api.automation.workspace).not.toHaveBeenCalled()

  const create = [...control.querySelectorAll('button')].find(button => button.textContent?.includes('New automation'))!
  await act(async () => create.click())
  const message = () => dialog.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')!
  const input = message()
  await act(async () => {
    input.focus()
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '原来的' }))
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '原来的未保存日程草稿')
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', isComposing: true }))
    input.setSelectionRange(1, 4, 'forward')
  })
  const all = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'All automations')!
  await act(async () => all.click())
  expect(dialog.dataset.mode).toBe('global')
  expect(message()).toBe(input)
  expect(input.closest('[hidden]')).not.toBeNull()
  await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="Back to session"]')!.click())
  expect(dialog.dataset.mode).toBe('session')
  expect(message()).toBe(input)
  expect(input.closest('[hidden]')).toBeNull()
  expect(input.value).toBe('原来的未保存日程草稿')
  expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([1, 4, 'forward'])
  await act(async () => input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: input.value })))
  expect(createSchedule).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts[b]).toBe('Original B draft')
})

it.each([0, 24])('switches actual App surfaces without rendering unchanged retained Tab consumers with %i additional Tabs', async extraCount => {
  const extraIds = Array.from({ length: extraCount }, (_, index) => `unrelated-${index}`)
  await fixture('agent', extraIds)
  const extraTabs = extraIds.map(id => createWorkbenchTab(id, { kind: 'agent', phase: 'attached', workspaceId: 'workspace', regionId: `region-${id}`, sessionId: id }))
  useAppStore.setState(state => ({ initialize: vi.fn(async () => () => {}), projectRailOpen: false, toolsOpen: false,
    tabs: { ...state.tabs, ...Object.fromEntries(extraTabs.map(tab => [tab.id, tab])) },
    layouts: { workspace: createWorkspaceLayout('group', ['tab-b', 'tab-a', ...extraIds]) },
    viewModes: { ...state.viewModes, ...Object.fromEntries(extraIds.map(id => [id, 'terminal' as const])) } }))
  await dom.render(<App />); await settle()
  await waitForAgentCardReading(() => expect(region('region-b').querySelector('.activity-feed')!.textContent).toContain('Original B reading'))
  const initial = initialProgressCost(extraIds)
  await dom.click('button[data-workbench-tab-id="tab-a"]'); await settle()
  expect(useAppStore.getState().workbenchSpaceSelection?.tabId).toBe('tab-a')
  const original = preserveB()
  reset()
  await dom.click('button[aria-label^="Focus: show execution contexts"]'); await settle()
  expect(useAppStore.getState().mainSurface).toBe('agents')
  await waitForAgentCardReading(() => expect(dom.container.querySelector('.global-focus-surface')?.hasAttribute('hidden')).toBe(false))
  zeroB('app-space-to-focus'); unchangedB(original)
  for (const id of extraIds) {
    expect(counts().hosts[id] ?? 0, id).toBe(0)
    expect(counts().paneRender[id] ?? 0, id).toBe(0)
    expect(counts().paneCommit[id] ?? 0, id).toBe(0)
    expect(counts().composerRender[id] ?? 0, id).toBe(0)
    expect(counts().composerCommit[id] ?? 0, id).toBe(0)
    expect(region('region-' + id).querySelector('[data-original-terminal]'), id).toBe(initial.find(row => row.id === id)!.terminal)
  }
  reset()
  await dom.click('button[aria-label="Space: show terminal and file workbench"]'); await settle()
  expect(useAppStore.getState().mainSurface).toBe('workbench')
  zeroB('app-focus-to-space'); unchangedB(original)
  for (const id of extraIds) {
    expect(counts().hosts[id] ?? 0, id).toBe(0)
    expect(counts().paneRender[id] ?? 0, id).toBe(0)
    expect(counts().paneCommit[id] ?? 0, id).toBe(0)
    expect(counts().composerRender[id] ?? 0, id).toBe(0)
    expect(counts().composerCommit[id] ?? 0, id).toBe(0)
    expect(region('region-' + id).querySelector('[data-original-terminal]'), id).toBe(initial.find(row => row.id === id)!.terminal)
  }
})

it('updates the original hidden Browser without rendering or committing an unchanged retained Agent Tab', async () => {
  const profile = { id: browser.profileId, label: 'Original profile', revision: 'original', createdAt: 1, isDefault: false, source: null }
  vi.spyOn(api.browser, 'readProfiles').mockResolvedValue({ revision: 1, sequence: 1, folders: [], views: [],
    profiles: [{ ...profile, id: 'default-profile', label: 'Default', isDefault: true }, profile] })
  onTestFinished(() => browserProfiles.reset())
  const original = await prepare('browser'), before = useAppStore.getState().tabs['tab-a']
  const address = () => region('region-a').querySelector<HTMLInputElement>('[aria-label="Browser address"]')!
  const profileChip = () => region('region-a').querySelector<HTMLButtonElement>('[aria-label="Profile: Original profile"]')!
  const originalAddress = address(), originalChip = profileChip()
  expect(originalChip.title).toContain(browser.profileId)
  const next = { ...browser, navigationId: 'next-navigation', url: 'https://example.test/next', title: 'Updated original page', loading: true }
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: next })); await settle()
  expect(useAppStore.getState().tabs['tab-a']).not.toBe(before)
  expect(useAppStore.getState().tabs['tab-a']!.regions['region-a']).toMatchObject({ browserId: browser.id,
    profileId: browser.profileId, navigationId: next.navigationId, url: next.url, title: next.title, loading: true })
  expect(address()).toBe(originalAddress)
  expect(address().value).toBe(next.url)
  expect(profileChip()).toBe(originalChip)
  expect(counts().browser[browser.id]).toBeGreaterThan(0)
  zeroB('browser-updated'); unchangedB(original.preserved)
})

async function readFreshReply(node: HTMLElement, sessionId: string, expected: string) {
  const group = () => node.querySelector<HTMLButtonElement>('[data-conversation-reply-snapshot-summary]')!
  await waitForAgentCardReading(() => expect(group()).not.toBeNull())
  await act(async () => group().click())
  const reply = node.querySelector<HTMLElement>(`[data-captured-reply-observation="record-${sessionId}-2"]`)!
  await act(async () => reply.querySelector<HTMLButtonElement>('.conversation-reply-observation__toggle')!.click())
  await waitForAgentCardReading(() => expect(reply.querySelector('.conversation-reply-observation__body')!.textContent).toContain(expected))
}

it('admits exact Agent events without waking another hidden Tab and shows its own new message and status on reveal', async () => {
  const original = await prepare('agent')
  await act(async () => { await append(original.client, a, 'Fresh A output') }); await settle()
  // A hidden Session accepts its new record without rendering its reader or composer.
  expect(counts().paneCommit[a] ?? 0).toBe(0); expect(counts().composerCommit[a] ?? 0).toBe(0)
  zeroB('agent-timeline'); unchangedB(original.preserved); reset()
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: {
    type: 'agent-status', agentSessionId: a, state: 'working',
    evidence: { source: 'native-hook', observedAt: _historyFixtureEpoch(0, 0, 110), run: { runId: `run-${a}` } }
  } })); await settle()
  expect(useAppStore.getState().sessions.find(session => session.id === a)!.status.state).toBe('working')
  expect(counts().paneCommit[a]).toBeGreaterThan(0); expect(counts().composerCommit[a]).toBeGreaterThan(0)
  zeroB('agent-status'); unchangedB(original.preserved)
  // Selection and visibility are positive controls outside the isolated cost window.
  reset()
  await act(async () => useAppStore.setState(state => ({ mainSurface: 'workbench', layouts: { ...state.layouts,
    workspace: { ...state.layouts.workspace!, groups: state.layouts.workspace!.groups.map(group => ({ ...group, activeTabId: 'tab-a' })) } } })))
  await dom.render(<WorkspaceWorkbench workspaceId="workspace" visible />); await settle()
  await readFreshReply(region('region-a'), a, 'Fresh A output')
  expect(counts().paneCommit[a]).toBeGreaterThan(0); expect(counts().composerCommit[a]).toBeGreaterThan(0)
  expect(region('region-a').querySelector('[aria-label="Interrupt the current turn"]')).not.toBeNull()
  await act(async () => useAppStore.setState(state => ({ layouts: { ...state.layouts,
    workspace: { ...state.layouts.workspace!, groups: state.layouts.workspace!.groups.map(group => ({ ...group, activeTabId: 'tab-b' })) } } })))
  reset()
  await act(async () => {
    await append(original.client, b, 'Fresh B output')
    useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: { type: 'agent-status', agentSessionId: b,
      state: 'working', evidence: { source: 'native-hook', observedAt: _historyFixtureEpoch(0, 0, 111), run: { runId: `run-${b}` } } } })
  }); await settle()
  await readFreshReply(region('region-b'), b, 'Fresh B output')
  expect(region('region-b').querySelector('[aria-label="Interrupt the current turn"]')).not.toBeNull()
  expect(counts().paneCommit[b]).toBeGreaterThan(0); expect(counts().composerCommit[b]).toBeGreaterThan(0)
  expect(region('region-b').querySelector('.ProseMirror')).toBe(original.preserved.editor)
  expect(useAppStore.getState().agentComposerDrafts[b]).toBe(original.preserved.draft)
  expect(useAppStore.getState().sessions.find(session => session.id === b)!.control.run).toBe(original.preserved.run)
})

it('keeps original names, Region layout, visibility, resize and explicit target presentation live across the memo boundary', async () => {
  const { tabB } = await fixture('agent')
  await dom.render(<WorkspaceWorkbench workspaceId="workspace" visible />); await settle()
  const original = preserveB()
  const split = focusWorkbenchTabRegion(addWorkbenchRegion(tabB, 'region-b', 'right', { kind: 'agent', phase: 'attached',
    workspaceId: 'workspace', regionId: 'region-c', sessionId: a }), 'region-b')
  await act(async () => useAppStore.setState(state => ({ tabs: { ...state.tabs, [split.id]: split } })))
  expect(dom.container.querySelectorAll('.retained-workbench-region')).toHaveLength(3)
  expect(counts().menus['region-c']![0]).toMatchObject({ targetRegionId: 'region-b', label: 'Swap with Original B' })
  const splitTab = useAppStore.getState().tabs['tab-b']
  await act(async () => useAppStore.setState({ agentNames: { [a]: 'Original A', [b]: 'Renamed original B' } }))
  expect(useAppStore.getState().tabs['tab-b']).toBe(splitTab)
  expect(counts().menus['region-c']![0]).toMatchObject({ targetRegionId: 'region-b', label: 'Swap with Renamed original B' })
  const primary = dom.container.querySelector<HTMLElement>('[data-workbench-primary-tab-id="tab-b"]')!
  expect(primary.dataset.workbenchPrimaryReference).toContain('region-b')
  const selected = focusWorkbenchTabRegion(split, 'region-c')
  await act(async () => useAppStore.setState(state => ({ tabs: { ...state.tabs, [selected.id]: selected } })))
  expect(primary.dataset.workbenchPrimaryReference).toContain('region-c')
  expect(region('region-b').querySelector('.ProseMirror')).toBe(original.editor)

  await act(async () => useAppStore.setState(state => ({ layouts: { ...state.layouts,
    workspace: moveTabToNewGroup(state.layouts.workspace!, 'tab-b', 'group', 'group', 'right', 'group-b') } })))
  expect(dom.container.querySelector('.pane-split')).not.toBeNull()
  expect(primary.dataset.workbenchPrimaryReference).toContain('group-b')
  expect(useAppStore.getState().tabs['tab-b']).toBe(selected)

  await dom.render(<WorkspaceWorkbench workspaceId="workspace" visible={false} interactiveResize />); await settle()
  expect(counts().paneProps[b]).toEqual({ visible: false, interactiveResize: true })
  await dom.render(<WorkspaceWorkbench workspaceId="workspace" visible interactiveResize={false} />); await settle()
  expect(counts().paneProps[b]).toEqual({ visible: true, interactiveResize: false })

  const destination = document.createElement('div'); destination.id = 'retained-exact-target'; dom.container.append(destination)
  const reference = { displayWorkspaceId: 'workspace', groupId: 'group-b', tabId: 'tab-b', regionId: 'region-c' }
  const oldSelect = vi.fn(), currentSelect = vi.fn()
  const targets: WorkbenchViewTargets = { 'tab-b': [{ hostId: destination.id, active: true, visible: true, surface: 'space', reference, onSelectRegion: oldSelect }] }
  await dom.render(<WorkspaceWorkbench workspaceId="workspace" visible viewTargets={targets} />); await settle()
  expect(destination.querySelector('[data-workbench-primary-tab-id="tab-b"]')).toBe(primary)
  expect(destination.querySelector('[data-workbench-region-id="region-b"] .ProseMirror')).toBe(original.editor)
  expect(primary.dataset.workbenchPrimaryReference).toContain('region-c')
  const updatedTargets: WorkbenchViewTargets = { 'tab-b': [{ ...targets['tab-b']![0]!, onSelectRegion: currentSelect }] }
  await dom.render(<WorkspaceWorkbench workspaceId="workspace" visible viewTargets={updatedTargets} />); await settle()
  await act(async () => region('region-b').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
  expect(currentSelect).toHaveBeenCalledWith('region-b'); expect(oldSelect).not.toHaveBeenCalled()
  await dom.render(<WorkspaceWorkbench workspaceId="workspace" visible />); await settle()
  expect(dom.container.querySelector('[data-workbench-primary-tab-id="tab-b"]')).toBe(primary)
  expect(destination.querySelector('[data-workbench-primary-tab-id]')).toBeNull()
  expect(useAppStore.getState().agentComposerDrafts[b]).toBe(original.draft)
  expect(useAppStore.getState().sessions.find(session => session.id === b)!.control.run).toBe(original.run)
  for (const port of noNative()) expect(port).not.toHaveBeenCalled()
})

const tabSorts = vi.hoisted(() => new Map<string, number>())
vi.mock('@dnd-kit/sortable', async importOriginal => {
  const kit = await importOriginal<typeof import('@dnd-kit/sortable')>()
  return { ...kit, useSortable(options: Parameters<typeof kit.useSortable>[0]) {
    if (options.data?.kind === 'tab') tabSorts.set(options.data.tabId, (tabSorts.get(options.data.tabId) ?? 0) + 1)
    return kit.useSortable(options)
  } }
})

it.each([2, 32])('keeps a background tab strip idle while updating one of %i original pages', async count => {
  const tabs = Array.from({ length: count }, (_, i) => createWorkbenchTab('page-' + i, {
    ...browser, browserId: i ? 'other-' + i : browser.id, kind: 'browser', workspaceId: 'workspace', regionId: 'region-' + i
  }))
  useAppStore.setState({ config: composerConfig, loading: false, sessions: [],
    tabs: Object.fromEntries(tabs.map(tab => [tab.id, tab])), layouts: { workspace: createWorkspaceLayout('group', tabs.map(tab => tab.id)) },
    mainSurface: 'agents', activeWorkspaceId: 'workspace', workbenchSpaceSelection: null, retainedSpatialFocus: null })
  await dom.render(<WorkspaceWorkbench workspaceId="workspace" visible />); await settle()
  const button = () => dom.container.querySelector('button[data-workbench-tab-id="page-0"]')
  const original = button()
  expect(original).toBeTruthy()
  expect(tabSorts.get('page-1')).toBeGreaterThan(0)
  await dom.render(<WorkspaceWorkbench workspaceId="workspace" visible={false} />); await settle()
  tabSorts.clear()
  const next = { ...browser, navigationId: 'next-navigation', url: 'https://example.test/next', title: 'Updated original page', loading: false }
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: next })); await settle()
  expect(useAppStore.getState().tabs['page-0']!.regions['region-0']).toMatchObject({ title: next.title })
  expect(tabSorts.get('page-1') ?? 0).toBe(0)
  await dom.render(<WorkspaceWorkbench workspaceId="workspace" visible />); await settle()
  expect(tabSorts.get('page-1')).toBeGreaterThan(0)
  expect(button()).toBe(original)
  expect(button()?.textContent).toContain(next.title)
})
