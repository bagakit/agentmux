import { fixtureIso as _hygiene_fixtureIso, fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import * as floating from '@floating-ui/dom'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { jsonl, nativeHistoryFixture } from '../../../packages/core/test/fixtures/native-history-session'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import type { SessionSnapshot, WorkspaceRecord } from '../src/shared/contracts'
import type { AgentFocusHistoryEntry, AgentFocusHistoryIdentity } from '../src/renderer/src/lib/agent-focus'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { createFocusTimeFormatters } from '../src/renderer/src/lib/focus-timeline-ruler'
import { createClientUiRoot } from './helpers/client-ui-render'
import { chooseFocusFilter, focusFilterOptions } from './fixtures/focus-filter-menu'
import { deriveRetainedFocusProjects, focusProjectMembers, retainedFocusProjectVisits } from '../src/renderer/src/lib/focus-project-lanes'
import { historySourcesReader } from './helpers/startup-observation-api-fixture'
import * as Avatars from '../src/renderer/src/components/AgentAvatar'

// Observe the virtual reference passed to the actual positioning engine.
vi.mock('@floating-ui/dom', async importOriginal => ({ ...await importOriginal<typeof import('@floating-ui/dom')>() }))
// Only PTY painting is isolated. Global, original Timeline/reader, Store,
// Original project components, SessionPane and shared Markdown remain real.
vi.mock('../src/renderer/src/components/TerminalView', () => ({
  TerminalView: ({ sessionId }: { sessionId: string }) => createElement('output', { 'data-private-pty-paint': sessionId })
}))
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'

const initial = useAppStore.getState()
const NOW = Date.parse(_hygiene_fixtureIso(24148800000, "second")), DAY = 86_400_000
let root: Root | undefined, container: HTMLDivElement | undefined
let base: Extract<SessionSnapshot, { kind: 'agent' }>

function agent(id: string, workspacePath: string, hostId = 'local', offline = false): Extract<SessionSnapshot, { kind: 'agent' }> {
  return { ...base, id, hostId, workspacePath, label: id, processState: offline ? 'interrupted' : 'running', latestOutputBytes: 0,
    status: { state: offline ? 'disconnected' : 'running', source: 'run-process', observedAt: NOW },
    control: { ...base.control, hostId, agentSessionId: id, run: { runId: `${id}-original-run` } } }
}
function workspace(id: string, name: string, path: string, hostId = 'local'): WorkspaceRecord {
  return { id, name, path, hostId, kind: 'folder' }
}
function history(sessionId: string, projectId: string, name: string, at: number, extra: Partial<AgentFocusHistoryIdentity> = {}): AgentFocusHistoryEntry {
  return { sessionId, focusedAt: at, identity: { name: `Observed ${sessionId}`, kind: 'agent', providerId: 'generic', hostId: 'local',
    workspacePath: (_hygiene_fixturePath("observed/") + (projectId) + ""), project: { id: projectId, name }, ...extra } }
}
const closes: Array<() => unknown | Promise<unknown>> = []
const key = (hostId: string, projectId: string) => JSON.stringify([hostId, projectId])
function boardLanes(): HTMLElement[] {
  return [...container!.querySelectorAll<HTMLElement>('.focus-project-board__live .focus-project-lanes__row')]
}
function retainedRows(): HTMLButtonElement[] {
  return [...container!.querySelectorAll<HTMLButtonElement>('[data-retained-project]')]
}
function retainedRow(hostId: string, projectId: string): HTMLButtonElement {
  const node = retainedRows().find(row => row.dataset.retainedProject === key(hostId, projectId))
  expect(node).toBeDefined(); return node!
}
function button(label: string): HTMLButtonElement {
  const node = [...container!.querySelectorAll<HTMLButtonElement>('button')].find(node => node.getAttribute('aria-label') === label || node.textContent === label)
  expect(node, label).toBeDefined(); return node!
}

async function click(node: HTMLElement): Promise<void> { expect(node).toBeDefined(); await act(async () => node.click()) }
async function mount(sessions: SessionSnapshot[], workspaces: WorkspaceRecord[], entries: AgentFocusHistoryEntry[], selectedId: string | null = null): Promise<void> {
  useAppStore.setState(state => ({ config: { ...state.config!, workspaces }, sessions, agentFocus: {
    execution: { sessionId: selectedId, history: entries }, pmo: { sessionId: null }
  } }))
  await act(async () => root!.render(<GlobalFocusSurface />))
  await act(async () => new Promise<void>(resolve => setTimeout(resolve, 30)))
  expect(container!.querySelector('.recent-focus')).not.toBeNull()
}

async function search(value: string): Promise<void> {
  const input = container!.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
  expect(input).not.toBeNull()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) })
}
function readCounts() {
  return {
    timeline: vi.mocked(api.sessions.timeline).mock.calls.map(([ref]) => [ref.hostId, ref.agentSessionId]),
    appearances: vi.mocked(api.workspaces.appearance).mock.calls.map(call => [...call]),
    other: [api.sessions.historyPage, api.sessions.observeHistory, api.sessions.historySources,
      api.workspaces.listBranches, api.scratch.listTopics, api.ui.readPastedImage, api.files.read,
      api.conversation.readAgentConversation, api.conversation.readConversationChanges,
      api.conversation.observeConversation, api.conversation.releaseConversationView].map(fn => vi.mocked(fn).mock.calls.length)
  }
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.spyOn(Date, 'now').mockReturnValue(NOW)
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {})
  const config = await api.config.get(), snapshot = await api.sessions.snapshot()
  const found = snapshot.sessions.find((session): session is typeof base => session.kind === 'agent')
  expect(found).toBeDefined(); if (!found) throw new Error('A nonempty canonical Agent fixture is required'); base = found
  useAppStore.setState({ ...initial, loading: false, config: { ...config, hosts: [
    { id: 'local', kind: 'local', label: 'Local proof' }, { id: 'other', kind: 'ssh', hostname: 'example.invalid', label: 'Other proof' }
  ], workspaces: [] }, sessions: [], tabs: {}, layouts: {}, timelines: {}, providerCatalog: [], recoveryCandidates: [],
    scratchTopicSnapshots: {}, spaceObjectIcons: {}, workspaceFileRevisions: {}, demands: {}, agentNames: {},
    mainSurface: 'agents', error: null, activeWorkspaceId: null,
    focusTimelineRuler: { ...initial.focusTimelineRuler, timeZone: 'UTC' },
    agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } },
    agentComposerDrafts: { live: 'Original unsent draft' }
  }, true)
  vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader())
  vi.spyOn(api.sessions, 'historyPage'); vi.spyOn(api.sessions, 'observeHistory')
  for (const method of ['readAgentConversation', 'readConversationChanges', 'observeConversation', 'releaseConversationView'] as const) vi.spyOn(api.conversation, method)
  vi.spyOn(api.sessions, 'timeline').mockImplementation(async control => ({ agentSessionId: control.agentSessionId, revision: 0, items: [] }))
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: _hygiene_fixturePath("current") })
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'repository', icon: null })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([])
  vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue(null); vi.spyOn(api.files, 'read')
  for (const method of ['launchAgent', 'resume', 'recover', 'stop', 'write', 'paste'] as const) vi.spyOn(api.sessions, method)
  container = document.createElement('div'); document.body.append(container); root = createClientUiRoot(container)
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  await act(async () => new Promise<void>(resolve => setTimeout(resolve, 0)))
  for (const close of closes.splice(0).reverse()) await close()
  root = undefined; container?.remove(); container = undefined
  document.getElementById('agentmux-window-overlay-host')?.remove(); window.getSelection()?.removeAllRanges()
  useAppStore.setState(initial, true); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals()
})

it('shows original saved tasks before the startup directory resolves, then yields to current Session cards without input or recovery', async () => {
  vi.mocked(api.sessions.historySources).mockImplementation(() => new Promise(() => {}) as never)
  const newest = history('same-sid', 'startup', 'Startup project', NOW - 1000, { name: '原来的任务：优化启动体验', branch: 'feature/startup', topicId: 'original-topic' })
  const other = history('same-sid', 'startup', 'Other Host project', NOW - 2000, { hostId: 'other', name: 'Other Host original task' })
  const entries = [history('same-sid', 'startup', 'Startup project', NOW - DAY, { name: 'Older task name' }), other, newest,
    history('second-task', 'startup', 'Startup project', NOW - 3000, { name: '第二项已保存工作' })]
  await mount([], [], entries)
  const original = useAppStore.getState()
  const localTasks = container!.querySelector('[aria-label="Saved tasks in Startup project"]')!
  expect(localTasks.textContent).toContain(newest.identity!.name)
  expect(localTasks.querySelector('button')?.title).toContain('feature/startup / original-topic')
  expect(localTasks.textContent).not.toContain('Older task name')
  expect([...localTasks.querySelectorAll<HTMLElement>('[data-saved-focus-session]')].map(node => node.dataset.savedFocusSession)).toEqual(['same-sid', 'second-task'])
  expect(container!.querySelector('[aria-label="Saved tasks in Other Host project"]')?.textContent).toContain('Other Host original task')
  const project = localTasks.closest('[data-observed-project]')!.querySelector('[data-recent-project]')!
  expect(project.textContent).toContain('Startup project')
  expect(project.querySelector('[data-host-id]')).toBeNull()
  expect(container!.querySelector('[data-recent-project] [data-host-id="other"]')?.textContent).toContain('Other proof')
  expect(localTasks.querySelectorAll('.focus-saved-task')).toHaveLength(2)
  expect(localTasks.closest<HTMLElement>('[data-observed-project]')?.dataset.projectKey).toBe(key('local', 'startup'))
  const pendingCard = localTasks.querySelector('[data-saved-focus-session="second-task"]')!
  expect(container!.querySelectorAll('.focus-context[data-session-id]')).toHaveLength(0)
  const counts = readCounts()
  await act(async () => pendingCard.querySelector('button')!.focus())
  await click(localTasks.closest('[data-observed-project]')!.querySelector('[data-recent-project]')!)
  expect(readCounts()).toEqual(counts)
  expect(useAppStore.getState().agentFocus).toBe(original.agentFocus)
  expect(useAppStore.getState().tabs).toBe(original.tabs)
  expect(useAppStore.getState().layouts).toBe(original.layouts)
  expect(useAppStore.getState().agentComposerDrafts).toBe(original.agentComposerDrafts)
  await act(async () => useAppStore.setState(state => ({ sessions: [agent('same-sid', _hygiene_fixturePath('startup'))],
    config: { ...state.config!, workspaces: [workspace('startup', 'Startup project', _hygiene_fixturePath('startup'))] } })))
  expect(container!.querySelector('[data-session-id="same-sid"]')).not.toBeNull()
  expect([...container!.querySelectorAll<HTMLElement>('[aria-label="Saved tasks in Startup project"] [data-saved-focus-session]')].map(node => node.dataset.savedFocusSession)).toEqual(['second-task'])
  expect(container!.querySelector('[aria-label="Saved tasks in Startup project"] [data-saved-focus-session="second-task"]')).toBe(pendingCard)
  expect(container!.querySelector('[aria-label="Saved tasks in Other Host project"]')).not.toBeNull()
  for (const method of ['launchAgent', 'resume', 'recover', 'stop', 'write', 'paste'] as const) expect(api.sessions[method]).not.toHaveBeenCalled()
})

it('uses the exact retired Session and checks the same restore after an unknown result', async () => {
  const entry = history('retired-task', 'saved', 'Saved project', NOW - DAY)
  const source = { hostId: 'local', agentSessionId: entry.sessionId, state: 'retired' as const, retiredAt: NOW - 1000 }
  vi.mocked(api.sessions.historySources).mockImplementation(historySourcesReader([source]))
  const restore = vi.fn<typeof initial.reopenRetiredSession>()
    .mockRejectedValueOnce(new Error('Original receipt unavailable')).mockResolvedValueOnce(undefined)
  useAppStore.setState({ reopenRetiredSession: restore })
  await mount([], [], [entry])
  await click(button('Retained projects'))
  async function selectMenu(label: string) {
    await vi.waitFor(() => expect(document.querySelector('[role=menu][data-state=open]')).toBeNull())
    const row = container!.querySelector<HTMLButtonElement>('[data-saved-focus-session="retired-task"] button')!
    await act(async () => row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))
    const item = () => [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(node => node.textContent === label)
    await vi.waitFor(() => expect(item()).toBeDefined())
    await click(item()!)
  }
  await selectMenu('Resume from here')
  expect(restore).toHaveBeenCalledOnce()
  expect(restore.mock.calls[0]).toEqual([source, expect.any(String), false, expect.any(Function)])
  await selectMenu('Check original restore')
  expect(restore.mock.calls[1]).toEqual([source, restore.mock.calls[0]![1], true, expect.any(Function)])
  expect(api.sessions.launchAgent).not.toHaveBeenCalled()
})

it('shows one real source-read indicator, settles errors and retry, and reads the selected saved visit without changing original work', async () => {
  let reject!: (error: Error) => void
  vi.mocked(api.sessions.historySources).mockImplementation(() => new Promise((_resolve, fail) => { reject = fail }) as never)
  const entries = [history('saved-a', 'startup', 'Startup project', NOW - 1000), history('saved-b', 'startup', 'Startup project', NOW - DAY)]
  await mount([], [], entries)
  const original = useAppStore.getState(), cards = [...container!.querySelectorAll('[data-saved-focus-session]')]
  expect(cards).toHaveLength(2)
  expect(container!.querySelector('.focus-toolbar .focus-source-status')).toBeNull()
  expect(cards.every(card => !card.querySelector('[data-session-id], .focus-context__state'))).toBe(true)
  await act(async () => reject(new Error('Original source read failed')))
  expect(container!.querySelector('.recent-focus__controls .focus-source-status')?.textContent).toContain('Original source read failed')
  expect([...container!.querySelectorAll('[data-saved-focus-session]')]).toEqual(cards)

  let finish!: () => void
  vi.mocked(api.sessions.historySources).mockImplementationOnce((options => new Promise<void>(done => { finish = done }).then(() => options ? { sources: [], warnings: [] } : [])) as typeof api.sessions.historySources)
  await click(button('Check history again'))
  expect(container!.querySelector('.focus-source-status')?.textContent).toContain('Checking history…')
  expect(container!.querySelector('.recent-focus__controls .focus-source-status')?.textContent).toContain('Original source read failed')
  await act(async () => finish())
  expect(container!.querySelector('.focus-source-status')).toBeNull()
  expect([...container!.querySelectorAll('[data-saved-focus-session]')]).toEqual(cards)
  expect(api.sessions.historySources).toHaveBeenCalledTimes(2)
  const counts = readCounts()
  await click(button('View Observed saved-b saved focus history'))
  expect(container!.querySelector<HTMLInputElement>('[aria-label="Focus history date and time"]')!.value).toBe(createFocusTimeFormatters('UTC').dateInput(entries[1]!.focusedAt))
  expect(readCounts()).toEqual(counts)
  expect(useAppStore.getState().agentComposerDrafts).toBe(original.agentComposerDrafts)
  expect(useAppStore.getState().agentFocus).toBe(original.agentFocus)
  expect(useAppStore.getState().tabs).toBe(original.tabs)
  expect(useAppStore.getState().layouts).toBe(original.layouts)
  for (const method of ['launchAgent', 'resume', 'recover', 'stop', 'write', 'paste'] as const) expect(api.sessions[method]).not.toHaveBeenCalled()
})

it('keeps saved card bodies asleep through live timeline ticks, unrelated bytes, source reads and partial arrival', async () => {
  const avatar = vi.spyOn(Avatars, 'ResolvedAgentAvatar')
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  vi.mocked(api.sessions.historySources).mockImplementation(() => new Promise(() => {}) as never)
  const entries = Array.from({ length: 80 }, (_, index) => history(`saved-${index}`, 'startup', 'Startup project', NOW - (index + 1) * 1000))
  await mount([agent('unrelated-live', _hygiene_fixturePath('elsewhere'))], [workspace('startup', 'Startup project', _hygiene_fixturePath('startup'))], entries)
  const renders = () => avatar.mock.calls.filter(([props]) => props.label.startsWith('Observed saved-')).length
  const baseline = renders(), cards = [...container!.querySelectorAll('[data-saved-focus-session]')], reads = readCounts()
  expect(baseline).toBe(80)
  const playhead = () => container!.querySelector<HTMLElement>('.recent-focus__playhead--ruler')?.dataset.now
  expect(playhead()).toBe(String(NOW))
  for (let index = 0; index < 8; index++) {
    vi.mocked(Date.now).mockReturnValue(NOW + (index + 1) * 60_000)
    await act(async () => { vi.advanceTimersByTime(60_000) })
    expect(playhead()).toBe(String(Date.now()))
    await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => ({ ...session, latestOutputBytes: session.latestOutputBytes + 1 })),
      timelines: { ...state.timelines, unrelated: { agentSessionId: 'unrelated', revision: index + 1, items: [] } } })))
  }
  expect(renders()).toBe(baseline)
  expect([...container!.querySelectorAll('[data-saved-focus-session]')]).toEqual(cards)
  expect(readCounts()).toEqual(reads)
  await act(async () => cards[1]!.querySelector('button')!.focus())
  await act(async () => useAppStore.setState(state => ({ sessions: [...state.sessions, agent('saved-0', _hygiene_fixturePath('startup'))] })))
  expect(container!.querySelector('[data-session-id="saved-0"]')).not.toBeNull()
  expect(container!.querySelector('[data-saved-focus-session="saved-0"]')).toBeNull()
  expect(container!.querySelector('[data-saved-focus-session="saved-1"]')).toBe(cards[1])
  expect(renders()).toBe(baseline)
  const settledReads = readCounts()
  await act(async () => root!.render(<GlobalFocusSurface visible={false} />))
  expect(renders()).toBe(baseline)
  expect(readCounts()).toEqual(settledReads)
})

it('retains the latest original visit per exact Host and Session, including unnamed and undated observations', async () => {
  vi.mocked(api.sessions.historySources).mockImplementation(historySourcesReader())
  const undated = history('undated', 'saved', 'Saved project', 0, { name: '' })
  const newest = history('same', 'saved', 'Saved project', NOW - 1000, { name: 'Latest original name' })
  const entries = [history('same', 'saved', 'Saved project', NOW - 2000, { name: 'Old original name' }), undated, newest,
    history('same', 'saved', 'Remote project', NOW - 1500, { hostId: 'other', name: 'Remote original name' }),
    history('terminal', 'saved', 'Saved project', NOW - 1000, { kind: 'terminal' })]
  const copy = structuredClone(entries)
  const projects = deriveRetainedFocusProjects(retainedFocusProjectVisits(entries, focusProjectMembers([])), { now: NOW })
  const local = projects.find(project => project.hostId === 'local')!
  expect(local.observations).toEqual([newest, undated])
  expect(local.observations[0]).toBe(newest)
  expect(projects.find(project => project.hostId === 'other')!.observations).toHaveLength(1)
  expect(entries).toEqual(copy)
  await mount([], [], entries)
  const node = container!.querySelector('[aria-label="Saved tasks in Saved project"] [data-saved-focus-session="undated"]')!
  expect(node.textContent).toContain('undated')
  expect(node.textContent).not.toContain('Focus time unknown')
  expect(node.querySelector('button')).not.toBeNull()
  expect(node.querySelector('.focus-context__state')).toBeNull()
  expect(node.querySelector('button')?.title).toContain('Focus time not recorded')
  expect(node.querySelector('time')).toBeNull()
})

it('keeps interrupted and retained project entry points together with the original live task and workface',async()=>{
  const sessions=[agent('live',_hygiene_fixturePath("current")),agent('off-one',_hygiene_fixturePath("offline"),'local',true),agent('off-two',_hygiene_fixturePath("offline"),'local',true)]
  const entries=[history('archived','past','Past project',NOW-3*DAY,{branch:'old-branch',topicId:'old-topic'})]
  await mount(sessions,[workspace('current','Current project',_hygiene_fixturePath("current")),workspace('offline','Offline project',_hygiene_fixturePath("offline"))],entries)
  expect(boardLanes().map(row=>row.dataset.projectKey).sort()).toEqual([key('local','current'),key('local','offline')].sort())
  const original=container!.querySelector('[data-session-id="live"]'),offline=boardLanes().find(row=>row.dataset.projectId==='offline')!
  expect(offline.querySelectorAll('.focus-context[data-session-id]')).toHaveLength(2);expect(offline.textContent).toContain('Recovery unconfirmed')
  for (const id of ['off-one', 'off-two']) {
    const card = offline.querySelector(`[data-session-id="${id}"]`)
    expect(card?.getAttribute('data-bucket')).toBe('idle')
    expect(card?.getAttribute('aria-description')).toContain('Run interrupted · Cause unknown')
  }
  expect(retainedRows().map(row=>row.dataset.retainedProject)).toEqual([key('local','past')]);const before=useAppStore.getState()
  await click(button('Retained projects'));expect(retainedRow('local','past').title).toContain('old-branch')
  expect(container!.querySelector('[data-session-id="live"]')).toBe(original);expect(useAppStore.getState().sessions).toBe(sessions);expect(useAppStore.getState().agentFocus).toBe(before.agentFocus);expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})

it('shows all interrupted projects directly in Recovery without opening a directory or resuming anything',async()=>{
  const sessions=[agent('off-alpha',_hygiene_fixturePath("alpha"),'local',true),agent('off-beta',_hygiene_fixturePath("beta"),'local',true)]
  await mount(sessions,[workspace('alpha','Alpha project',_hygiene_fixturePath("alpha")),workspace('beta','Beta project',_hygiene_fixturePath("beta"))],[])
  expect(boardLanes()).toHaveLength(2);expect(container!.querySelectorAll('.focus-context[data-session-id]')).toHaveLength(2);expect(container!.querySelector('[aria-label="Disconnected projects"]')).toBeNull()
  for(const row of boardLanes())expect(row.querySelector('[data-bucket="idle"]')).not.toBeNull()
  expect(useAppStore.getState().sessions).toBe(sessions);expect(useAppStore.getState().agentFocus.execution.sessionId).toBeNull();expect(api.sessions.launchAgent).not.toHaveBeenCalled();expect(api.sessions.resume).not.toHaveBeenCalled();expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('retains only recorded Agent Host/Project facts without inventing current cards, and marks zero or invalid-date visits as unknown', async () => {
  const entries: AgentFocusHistoryEntry[] = [
    history('known-old', 'known', 'Known past project', NOW - 5 * DAY),
    history('zero-time', 'zero', 'Zero-time project', 0),
    history('invalid-date', 'invalid', 'Invalid-date project', 8_640_000_000_000_001),
    history('terminal', 'terminal-project', 'Terminal project', NOW - DAY, { kind: 'terminal', providerId: null }),
    history('missing-host', 'hostless', 'Unconfirmed host project', NOW - DAY, { hostId: '' }),
    { sessionId: 'legacy', focusedAt: NOW - 1000 },
    { sessionId: 'without-project', focusedAt: NOW - 2000, identity: { name: 'Project not recorded', kind: 'agent', providerId: 'generic', hostId: 'local', workspacePath: _hygiene_fixturePath("same/current/path") } }
  ]
  await mount([], [], entries)
  expect(container!.querySelector('.global-agents-empty')).toBeNull(); expect(boardLanes()).toHaveLength(0)
  expect(container!.querySelectorAll('.focus-context[data-session-id]')).toHaveLength(0)
  expect(retainedRows().map(row => row.dataset.retainedProject).sort()).toEqual(['known', 'zero', 'invalid'].map(id => key('local', id)).sort())
  expect(button('Retained projects').querySelector('.focus-retained-projects__count')?.textContent).toBe('3')
  await click(button('Retained projects'))
  for (const id of ['zero', 'invalid']) {
    const row = retainedRow('local', id)
    expect(row.disabled).toBe(true); expect(row.textContent).toContain('Time unknown')
    expect(row.querySelector('time')).toBeNull(); expect(row.title).toContain('Focus time not recorded'); expect(row.textContent).not.toContain('1970')
  }
  expect(retainedRow('local', 'known').disabled).toBe(false)
  expect(retainedRow('local', 'known').querySelector('time')?.dateTime).toBe(new Date(NOW - 5 * DAY).toISOString())
  const reads = readCounts()
  await click(retainedRow('local', 'zero')); await click(retainedRow('local', 'invalid'))
  expect(button('Return to current focus window').getAttribute('aria-pressed')).toBe('true')
  await click(retainedRow('local', 'known'))
  expect(container!.querySelector<HTMLInputElement>('[aria-label="Focus history date and time"]')!.value).toBe(createFocusTimeFormatters('UTC').dateInput(NOW - 5 * DAY))
  expect(readCounts()).toEqual(reads); expect(useAppStore.getState().agentFocus.execution.history).toBe(entries)
  expect(useAppStore.getState().sessions).toHaveLength(0); expect(useAppStore.getState().agentFocus.execution.sessionId).toBeNull()
  expect(api.sessions.recover).not.toHaveBeenCalled(); expect(api.sessions.launchAgent).not.toHaveBeenCalled()
})

it('isolates same-path projects and identical retained project IDs across Hosts', async () => {
  const sessions = [agent('local-off', _hygiene_fixturePath("same/repo"), 'local', true), agent('other-off', _hygiene_fixturePath("same/repo"), 'other', true)]
  const entries = [history('past-local', 'same-past-id', 'Same past', NOW - 3 * DAY), history('past-other', 'same-past-id', 'Same past', NOW - 4 * DAY, { hostId: 'other' })]
  await mount(sessions, [workspace('same-id', 'Same project', _hygiene_fixturePath("same/repo")), workspace('remote-id', 'Same project', _hygiene_fixturePath("same/repo"), 'other')], entries)
  expect(boardLanes()).toHaveLength(2); expect(new Set(boardLanes().map(row => row.dataset.laneId)).size).toBe(2)
  expect(boardLanes().map(row => row.dataset.projectKey).sort()).toEqual([key('local', 'same-id'), key('other', 'remote-id')].sort())
  expect(container!.querySelectorAll('.focus-context[data-session-id]')).toHaveLength(2)
  const options = await focusFilterOptions(container!, 'project')
  expect(options.filter(option => option.value === key('local', 'same-id'))).toHaveLength(1)
  expect(options.find(option => option.value === key('local', 'same-id'))?.text).toContain('Local proof')
  expect(options.find(option => option.value === key('other', 'remote-id'))?.text).toContain('Other proof')
  await chooseFocusFilter(container!, 'project', key('local', 'same-id')); expect([...container!.querySelectorAll<HTMLElement>('.focus-context[data-session-id]')].map(node=>node.dataset.sessionId)).toEqual(['local-off'])
  await chooseFocusFilter(container!, 'project', key('other', 'remote-id')); expect([...container!.querySelectorAll<HTMLElement>('.focus-context[data-session-id]')].map(node=>node.dataset.sessionId)).toEqual(['other-off'])
  await chooseFocusFilter(container!, 'project', key('local', 'same-past-id'))
  await click(button('Retained projects'))
  expect([...container!.querySelectorAll<HTMLElement>('.focus-context[data-session-id]')].map(node=>node.dataset.sessionId)).toHaveLength(0); expect(retainedRows().map(row => row.dataset.retainedProject)).toEqual([key('local', 'same-past-id')])
  expect(button('Retained projects').querySelector('.focus-retained-projects__count')?.textContent).toBe('1')
  expect(retainedRow('local', 'same-past-id').querySelector('time')?.dateTime).toBe(new Date(NOW - 3 * DAY).toISOString())
  await chooseFocusFilter(container!, 'project', key('other', 'same-past-id'))
  expect(retainedRows().map(row => row.dataset.retainedProject)).toEqual([key('other', 'same-past-id')])
  expect(retainedRow('other', 'same-past-id').querySelector('time')?.dateTime).toBe(new Date(NOW - 4 * DAY).toISOString())
  expect(useAppStore.getState().sessions).toBe(sessions); expect(useAppStore.getState().agentFocus.execution.history).toBe(entries)
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBeNull()
})

it('deduplicates historical projects before filtering and keeps hidden or unrelated-byte updates free of new hierarchy and input reads', async () => {
  const sessions = [agent('live', _hygiene_fixturePath("current"))]
  const entries = [history('a-new', 'archive-a', 'Archive A', NOW - 3 * DAY), history('a-old', 'archive-a', 'Old label A', NOW - 4 * DAY),
    history('b', 'archive-b', 'Archive B', NOW - 3 * DAY), history('current-before', 'current', 'Current previous name', NOW - 3 * DAY)]
  await mount(sessions, [workspace('current', 'Current project', _hygiene_fixturePath("current"))], entries)
  const currentHistory = () => container!.querySelector<HTMLElement>('[data-project-history]')
  expect(currentHistory()?.dataset.projectHistory).toBe(key('local', 'current'))
  expect(currentHistory()?.querySelector('button')?.getAttribute('aria-expanded')).toBe('false')
  expect(retainedRows()).toHaveLength(2); expect(retainedRow('local', 'archive-a').textContent).toContain('Archive A')
  expect(retainedRow('local', 'archive-a').querySelector('time')?.dateTime).toBe(new Date(NOW - 3 * DAY).toISOString())
  const toggle = button('Retained projects'), originalRows = retainedRows(), originalCurrent = container!.querySelector('.focus-context[data-session-id="live"]')!
  expect(originalCurrent).not.toBeNull()
  await click(toggle); const reads = readCounts()
  expect(reads.timeline).toEqual([['local', 'live']])
  await click(toggle); await click(toggle)
  for (let index = 0; index < 20; index++) await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => ({
    ...session, latestOutputBytes: session.latestOutputBytes + 1, status: { ...session.status, observedAt: session.status.observedAt + 1 }
  })) })))
  expect(retainedRows()).toEqual(originalRows); expect(container!.querySelector('.focus-context[data-session-id="live"]')).toBe(originalCurrent)
  expect(readCounts()).toEqual(reads)
  await search('Archive'); expect(boardLanes()).toHaveLength(0); expect(retainedRows()).toHaveLength(2)
  expect(retainedRows().some(row => row.dataset.retainedProject === key('local', 'current'))).toBe(false)
  await chooseFocusFilter(container!, 'state', 'working'); expect(retainedRows()).toHaveLength(0)
  expect(currentHistory()).toBeNull()
  expect(container!.querySelector('[aria-label="Retained projects"]')).toBeNull()
  await chooseFocusFilter(container!, 'state', 'all'); await chooseFocusFilter(container!, 'project', key('local', 'archive-b'))
  expect(retainedRows().map(row => row.dataset.retainedProject)).toEqual([key('local', 'archive-b')])
  expect(container!.querySelector('[data-timeline-project]')).toBeNull()
  expect(readCounts()).toEqual(reads)
  // Restoring project scope remounts the Timeline track and its icon. Search then restores the board icon.
  await chooseFocusFilter(container!, 'project', 'all')
  expect(container!.querySelector('[data-timeline-project]')).not.toBeNull()
  const restoredTrack = { ...reads, timeline: [...reads.timeline, ['local', 'live']], appearances: [...reads.appearances, ['current']] }
  expect(readCounts()).toEqual(restoredTrack)
  await search('')
  expect(currentHistory()?.dataset.projectHistory).toBe(key('local', 'current'))
  expect(retainedRows()).toHaveLength(2)
  const restoredReads = { ...restoredTrack, appearances: [...restoredTrack.appearances, ['current']] }
  expect(readCounts()).toEqual(restoredReads)
  await act(async () => useAppStore.setState({ sessions: [] }))
  expect(retainedRows()).toHaveLength(3); expect(retainedRow('local', 'current').textContent).toContain('Current previous name')
  expect(useAppStore.getState().agentFocus.execution.history).toBe(entries)
  expect(readCounts()).toEqual(restoredReads)
})

it('moves the original Timeline viewport from Now through a real retained-date caller without rereading or replacing the pinned native body and Range', async () => {
  const native = await nativeHistoryFixture('claude', jsonl([{ type: 'user', sessionId: 'native-main', uuid: 'record-live',
    timestamp: new Date(NOW - 1000).toISOString(), message: { role: 'user', content: 'Keep this original native message selected.' } }]),
    { agentSessionId: 'live' })
  closes.push(() => native.close())
  await desktopConversationReadBridge(native, closes)
  const live = agent('live', native.root), entries = [history('past', 'past-project', 'Past project', NOW - 4 * DAY)]
  live.control.run = native.session.run
  live.providerId = native.session.providerId
  await mount([live], [workspace('current', 'Current project', native.root)], entries, live.id)
  const messageId = 'native:claude:native-main:record-live'
  // The source observer and the window observer can acknowledge in either order.
  // Measure navigation only after both are attached and the initial catch-up has settled.
  await act(async () => vi.waitFor(() => {
    const observers = vi.mocked(api.conversation.observeConversation).mock
    expect(observers.calls.some(([request]) => !request.view)).toBe(true)
    expect(observers.calls.some(([request]) => request.view)).toBe(true)
    expect(observers.settledResults.filter(result => result.type === 'fulfilled')).toHaveLength(observers.calls.length)
    expect(vi.mocked(api.conversation.readConversationChanges).mock.settledResults.at(-1))
      .toMatchObject({ type: 'fulfilled', value: { update: 'unchanged', more: false } })
  }, { timeout: 2000 }))
  const marker = container!.querySelector<HTMLButtonElement>(`[data-input-message-id="${messageId}"]`)!
  expect(marker).not.toBeNull()
  expect(button('Return to current focus window').getAttribute('aria-pressed')).toBe('true')
  await click(button('Retained projects'))
  const date = retainedRow('local', 'past-project'); expect(date.disabled).toBe(false)
  expect(marker.isConnected).toBe(true)
  const header = marker.closest('.recent-focus')!.querySelector('.recent-focus__header')
  const position = vi.spyOn(floating, 'computePosition')
  vi.spyOn(marker, 'getBoundingClientRect').mockImplementation(() => marker.isConnected ? new DOMRect(257, 290, 11, 18) : new DOMRect())
  await act(async () => { marker.focus(); marker.click() })
  expect(marker.isConnected).toBe(false)
  let preview: HTMLElement | null = null
  await act(async () => vi.waitFor(() => { preview = document.querySelector<HTMLElement>('.recent-focus__message-preview[data-interactive="true"]'); expect(preview?.style.visibility).toBe('visible') }))
  const reference = position.mock.calls.find(([, surface]) => surface === preview)?.[0] as floating.VirtualElement
  expect(reference.contextElement).toBe(header)
  expect(reference.getBoundingClientRect()).toMatchObject({ left: 257, width: 11 })
  const body = preview!.querySelector<HTMLElement>('[data-input-preview-id]')!
  expect(body).not.toBeNull(); expect(body.dataset.inputPreviewId).toBe(messageId); expect(body.dataset.inputSource).toBe('native')
  expect(body.textContent).toContain('Keep this original native message selected.')
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  let text: Node | null
  do { text = walker.nextNode() } while (text && !text.textContent?.includes('Keep this original native message'))
  expect(text).not.toBeNull()
  const range = document.createRange(); range.setStart(text!, 0); range.setEnd(text!, 4)
  const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); expect(selection.toString()).toBe('Keep')
  const before = useAppStore.getState(), counts = readCounts()
  expect(api.sessions.historySources).toHaveBeenCalled()
  expect(api.conversation.readAgentConversation).toHaveBeenCalled()
  expect(api.conversation.observeConversation).toHaveBeenCalled()
  const sourceCalls = () => [...vi.mocked(api.conversation.readAgentConversation).mock.calls,
    ...vi.mocked(api.conversation.readConversationChanges).mock.calls,
    ...vi.mocked(api.conversation.observeConversation).mock.calls].map(([request]) => request)
  const originalRequests = sourceCalls()
  for (const request of originalRequests) expect(request).toMatchObject({ hostId: 'local', agentSessionId: 'live' })
  await act(async () => { date.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, cancelable: true })); date.click() })
  await act(async () => new Promise<void>(resolve => setTimeout(resolve, 60)))
  expect(container!.querySelector<HTMLInputElement>('[aria-label="Focus history date and time"]')!.value).toBe(createFocusTimeFormatters('UTC').dateInput(NOW - 4 * DAY))
  expect(button('Return to current focus window').getAttribute('aria-pressed')).toBe('false')
  expect(document.querySelector('.recent-focus__message-preview[data-interactive="true"]')).toBe(preview)
  expect(preview!.querySelector('[data-input-preview-id]')).toBe(body); expect(body.dataset.inputPreviewId).toBe(messageId)
  expect(selection.rangeCount).toBe(1); expect(selection.getRangeAt(0)).toBe(range)
  expect(selection.getRangeAt(0).startContainer).toBe(text); expect(selection.toString()).toBe('Keep')
  expect(readCounts()).toEqual(counts)
  expect(sourceCalls()).toEqual(originalRequests)
  for (const operation of native.controls) expect(operation).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentFocus).toBe(before.agentFocus); expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().sessions[0]!.control).toBe(live.control); expect(live.processState).toBe('running')
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(api.sessions.stop).not.toHaveBeenCalled(); expect(api.sessions.recover).not.toHaveBeenCalled()
})
