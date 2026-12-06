import { fixtureIso as _hygiene_fixtureIso, fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryDescriptor, AgentTimelineSnapshot } from '@agentmux/core'
import type { SessionSnapshot } from '../src/shared/contracts'
import type { AgentFocusHistoryEntry } from '../src/renderer/src/lib/agent-focus'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { useSessionTimelineObservation } from '../src/renderer/src/lib/use-session-timeline-observation'
import { createClientUiRoot } from './helpers/client-ui-render'
import { chooseFocusFilter } from './fixtures/focus-filter-menu'
import { historySourcesReader } from './helpers/startup-observation-api-fixture'
import { observeFocusCardCommits } from './helpers/focus-card-commits'
import { focusAgentPinScope } from '../src/renderer/src/lib/focus-agent-pins'
import { replaceSessionPresentation } from '../src/renderer/src/lib/session-presentation'
import * as ProjectRows from '../src/renderer/src/components/FocusProjectLanes'

vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: ({ sessionId }: { sessionId: string }) => createElement('output', { 'data-private-pty': sessionId }) }))
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'

const initial = useAppStore.getState(), NOW = Date.parse(_hygiene_fixtureIso(24235200000, "second")), HOUR = 3_600_000
let root: Root, container: HTMLDivElement, base: Extract<SessionSnapshot, { kind: 'agent' }>
const key = (project: string, host = 'local') => JSON.stringify([host, project])
function visit(id: string, project = id, hours = 36, hostId = 'local'): AgentFocusHistoryEntry {
  return { sessionId: id, focusedAt: NOW - hours * HOUR, identity: { kind: 'agent', providerId: 'generic', name: `Observed ${id}`,
    hostId, workspacePath: (_hygiene_fixturePath("observed/") + (project) + ""), project: { id: project, name: `Project ${project}` }, branch: 'observed-branch', topicId: 'observed-topic' } }
}
const source = (id: string, state: 'active' | 'retired' = 'active', hostId = 'local'): AgentSessionHistoryDescriptor => ({ agentSessionId: id, hostId, state, ...(state === 'retired' ? { retiredAt: NOW - HOUR } : {}) })
function agent(id: string): Extract<SessionSnapshot, { kind: 'agent' }> {
  return { ...base, id, label: id, hostId: 'local', workspacePath: _hygiene_fixturePath("current"), processState: 'running', latestOutputBytes: 0,
    status: { state: 'running', source: 'run-process', observedAt: NOW - 168 * HOUR },
    control: { ...base.control, hostId: 'local', agentSessionId: id, run: { runId: `new-current-${id}` } } }
}
function recent(): HTMLButtonElement[] { return [...container.querySelectorAll<HTMLButtonElement>('[data-recent-project]')] }
function past(): HTMLButtonElement[] { return [...container.querySelectorAll<HTMLButtonElement>('[data-retained-project]')] }
async function mount(entries: AgentFocusHistoryEntry[], options: { sessions?: SessionSnapshot[]; visible?: boolean; timelines?: Record<string, AgentTimelineSnapshot> } = {}) {
  useAppStore.setState({ agentFocus: { execution: { sessionId: null, history: entries }, pmo: { sessionId: null } },
    sessions: options.sessions ?? [], timelines: options.timelines ?? {} })
  await act(async () => root.render(<GlobalFocusSurface visible={options.visible ?? true} />))
  await act(async () => new Promise<void>(resolve => setTimeout(resolve, 25)))
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.spyOn(Date, 'now').mockReturnValue(NOW)
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {})
  const config = await api.config.get(), snapshot = await api.sessions.snapshot()
  const found = snapshot.sessions.find((session): session is typeof base => session.kind === 'agent')
  expect(found).toBeDefined(); base = found!
  useAppStore.setState({ ...initial, loading: false, config: { ...config, focus: { recentActivityHours: 24 }, workspaces: [{ id: 'current', name: 'Current project', path: _hygiene_fixturePath("current"), hostId: 'local', kind: 'folder' }] },
    sessions: [], tabs: {}, layouts: {}, timelines: {}, scratchTopicSnapshots: {}, providerCatalog: [], recoveryCandidates: [], spaceObjectIcons: {}, agentNames: {}, demands: {},
    mainSurface: 'agents', error: null, activeWorkspaceId: null, agentComposerDrafts: { healthy: 'Original unsent draft' },
    agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } }, focusTimelineRuler: { ...initial.focusTimelineRuler, timeZone: 'UTC' } }, true)
  vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader())
  vi.spyOn(api.sessions, 'historyPage').mockImplementation(async control => ({ agentSessionId: control.agentSessionId, source: { providerId: 'generic', nativeSessionId: `native-${control.agentSessionId}` }, items: [], nextCursor: null }))
  vi.spyOn(api.sessions, 'observeHistory').mockImplementation(async control => ({ agentSessionId: control.agentSessionId, source: { providerId: 'generic', nativeSessionId: `native-${control.agentSessionId}` }, dispose: vi.fn() }))
  vi.spyOn(api.sessions, 'timeline').mockImplementation(async control => ({ agentSessionId: control.agentSessionId, revision: 0, items: [] }))
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: _hygiene_fixturePath("current") })
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'repository', icon: null })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([])
  for (const method of ['launchAgent', 'recover', 'resume', 'stop', 'write', 'interrupt'] as const) vi.spyOn(api.sessions, method)
  container = document.createElement('div'); document.body.append(container); root = createClientUiRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); document.getElementById('agentmux-window-overlay-host')?.remove()
  useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
})

it('keeps 36h and exactly 48h observations in the original board despite a saved 24h sort, while closed/49h observations remain Past and old healthy Context stays', async () => {
  vi.mocked(api.sessions.historySources).mockImplementation(historySourcesReader([source('recent'), source('edge'), source('closed', 'retired'), source('old')]))
  const healthy = agent('healthy')
  await mount([visit('recent'), visit('edge', 'edge', 48), visit('old', 'old', 49), visit('closed', 'closed', 1)], { sessions: [healthy] })
  expect(recent().map(row => row.dataset.recentProject).sort()).toEqual([key('edge'), key('recent')])
  expect(past().map(row => row.dataset.retainedProject).sort()).toEqual([key('closed'), key('old')])
  expect(container.querySelectorAll('.focus-project-board__live .focus-project-lanes__row')).toHaveLength(3)
  expect(container.querySelectorAll('.focus-context[data-session-id]')).toHaveLength(1)
  expect(container.querySelector('.focus-context[data-session-id]')?.getAttribute('data-session-id')).toBe('healthy')
  expect(recent()[0]!.title).toContain('observed-branch'); expect(recent()[0]!.title).toContain('observed-topic')
  expect(useAppStore.getState().config?.focus?.recentActivityHours).toBe(24)
  expect(useAppStore.getState().sessions).toEqual([healthy]); expect(useAppStore.getState().agentComposerDrafts.healthy).toBe('Original unsent draft')
  for (const method of ['launchAgent', 'recover', 'resume', 'stop', 'write', 'interrupt'] as const) expect(api.sessions[method]).not.toHaveBeenCalled()
})

it('keeps recent unknown during catalogue wait and missing/error facts, and a late retired catalogue cannot erase a newer current Run', async () => {
  let resolve!: (sources: AgentSessionHistoryDescriptor[]) => void
  vi.mocked(api.sessions.historySources).mockImplementation((options => new Promise<AgentSessionHistoryDescriptor[]>(done => { resolve = done }).then(sources => options ? { sources, warnings: [] } : sources)) as typeof api.sessions.historySources)
  await mount([visit('newborn'), visit('missing')])
  expect(recent()).toHaveLength(2); expect(recent().every(row => row.title.includes('Current status unknown'))).toBe(true)
  const current = agent('newborn')
  await act(async () => useAppStore.setState({ sessions: [current] }))
  await act(async () => resolve([source('newborn', 'retired')]))
  expect(container.querySelector('.focus-context[data-session-id="newborn"]')).not.toBeNull()
  expect(recent().map(row => row.dataset.recentProject)).toEqual([key('missing')])
  expect(recent()[0]!.title).toContain('Current status unknown')
  expect(useAppStore.getState().sessions[0]!.control.run.runId).toBe('new-current-newborn')
})

it('uses held real task timestamps as well as visits, without promoting future visits or same-state lifecycle observation times', async () => {
  const task = (id: string, hours: number, stateOnly = false): AgentTimelineSnapshot => ({ agentSessionId: id, revision: 1, items: [{ id: `${id}-event`, agentSessionId: id,
    kind: stateOnly ? 'lifecycle' : 'tool_call', title: 'Held task event', status: 'complete', source: 'native-hook', createdAt: NOW - hours * HOUR, updatedAt: NOW,
    ...(stateOnly ? { activityState: { run: { runId: `old-${id}` }, state: 'done', stateEnteredAt: NOW - 49 * HOUR } } : {}) }] })
  await mount([visit('task', 'task', 168), visit('edited', 'edited', 168), visit('heartbeat', 'heartbeat', 168), visit('future', 'future', -1)], {
    timelines: { task: task('task', 36), edited: task('edited', 49), heartbeat: task('heartbeat', 1, true) }
  })
  expect(recent().map(row => row.dataset.recentProject)).toEqual([key('task')])
  expect(recent()[0]!.textContent).toContain('Last active')
  expect(recent()[0]!.querySelector('time')?.dateTime).toBe(new Date(NOW - 36 * HOUR).toISOString())
  expect(past().map(row => row.dataset.retainedProject).sort()).toEqual([key('edited'), key('future'), key('heartbeat')])
})

it('requires every recorded Host/SID source to be retired, isolates equal project IDs across Hosts, and filters the same lightweight board rows', async () => {
  vi.mocked(api.sessions.historySources).mockImplementation(historySourcesReader([source('old-local', 'retired'), source('active-local'), source('closed-remote', 'retired', 'remote')]))
  await mount([visit('old-local', 'shared'), visit('active-local', 'shared'), visit('closed-remote', 'shared', 1, 'remote')])
  expect(recent().map(row => row.dataset.recentProject)).toEqual([key('shared')])
  expect(past().map(row => row.dataset.retainedProject)).toEqual([key('shared', 'remote')])
  await chooseFocusFilter(container, 'project', key('shared', 'remote'))
  expect(recent()).toHaveLength(0); expect(past()).toHaveLength(1)
  await chooseFocusFilter(container, 'project', key('shared'))
  expect(recent()).toHaveLength(1); expect(past()).toHaveLength(0)
  const before = useAppStore.getState(), row = recent()[0]!
  await act(async () => { row.focus(); row.click() })
  expect(container.querySelector('.recent-focus')?.getAttribute('data-window-start')).not.toBeNull()
  expect(useAppStore.getState().agentFocus).toBe(before.agentFocus); expect(useAppStore.getState().sessions).toBe(before.sessions)
})

it('shares exactly one actual catalogue read with Timeline, keeps errors visible on recent unknown, and hidden/bytes add no catalogue or body reads', async () => {
  vi.mocked(api.sessions.historySources).mockRejectedValue(new Error('Catalogue service unavailable'))
  await mount([visit('missing')], { visible: false, sessions: [agent('healthy')] })
  expect(api.sessions.historySources).not.toHaveBeenCalled()
  await act(async () => root.render(<GlobalFocusSurface visible />))
  await act(async () => new Promise<void>(resolve => setTimeout(resolve, 25)))
  expect(api.sessions.historySources).toHaveBeenCalledTimes(1)
  expect(recent()).toHaveLength(1); expect(recent()[0]!.title).toContain('Current status unknown')
  const notice = container.querySelector('.recent-focus__controls .focus-source-status')!
  expect(notice).not.toBeNull()
  expect(notice.textContent).toContain('Catalogue service unavailable')
  expect(container.querySelector('.global-focus-main > [role="status"]')).toBeNull()
  await act(async () => notice.querySelector<HTMLButtonElement>('.service-disclosure__details .service-disclosure__close')!.click())
  expect(notice.getAttribute('data-unread')).toBe('false')
  expect(notice.querySelector('.service-disclosure__trigger')).not.toBeNull()
  const node = recent()[0], reads = [api.sessions.historySources, api.sessions.historyPage, api.sessions.observeHistory, api.sessions.timeline].map(fn => vi.mocked(fn).mock.calls.length)
  for (let i = 0; i < 12; i++) await act(async () => useAppStore.setState({ sessions: [agent('healthy')] }))
  expect(recent()[0]).toBe(node)
  await act(async () => root.render(<GlobalFocusSurface visible={false} />))
  expect([api.sessions.historySources, api.sessions.historyPage, api.sessions.observeHistory, api.sessions.timeline].map(fn => vi.mocked(fn).mock.calls.length)).toEqual(reads)
})

it('marks a different source failure unread after the previous notice was acknowledged', async () => {
  vi.mocked(api.sessions.historySources).mockRejectedValueOnce(new Error('First source failure'))
  await mount([visit('missing')])
  const notice = container.querySelector('.focus-source-status')!
  await act(async () => notice.querySelector<HTMLButtonElement>('.service-disclosure__details .service-disclosure__close')!.click())
  expect(notice.getAttribute('data-unread')).toBe('false')
  vi.mocked(api.sessions.historySources).mockRejectedValueOnce(new Error('Different source failure'))
  await act(async () => [...notice.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Check history again')!.click())
  expect(notice.getAttribute('data-unread')).toBe('true')
  expect(notice.textContent).toContain('Different source failure')
})

it('keeps a failed project source visible during retry and clears it only on confirmed success', async () => {
  vi.mocked(api.sessions.historySources).mockRejectedValueOnce(new Error('Original source failure'))
  await mount([visit('missing')], { sessions: [agent('healthy')] })
  const card = container.querySelector('[data-session-id="healthy"]'), project = recent()[0]!, before = useAppStore.getState()
  let finish!: (sources: AgentSessionHistoryDescriptor[]) => void
  vi.mocked(api.sessions.historySources).mockImplementationOnce((options => new Promise<AgentSessionHistoryDescriptor[]>(resolve => { finish = resolve }).then(sources => options ? { sources, warnings: [] } : sources)) as typeof api.sessions.historySources)
  const retry = [...container.querySelectorAll<HTMLButtonElement>('.focus-source-status button')].find(button => button.textContent === 'Check history again')!
  await act(async () => retry.click())
  expect(api.sessions.historySources).toHaveBeenCalledTimes(2)
  expect(container.querySelector('.focus-source-status')!.textContent).toContain('Original source failure')
  expect(container.querySelector('.focus-source-status')!.textContent).toContain('Checking history…')
  expect(project.title).toContain('Current status unknown')
  expect(container.querySelector('[data-session-id="healthy"]')).toBe(card)
  expect(recent()[0]).toBe(project)
  await act(async () => finish([]))
  expect(container.querySelector('.focus-source-status')).toBeNull()
  expect(recent()[0]).toBe(project)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  expect(useAppStore.getState().agentFocus).toBe(before.agentFocus)
  for (const method of ['launchAgent', 'recover', 'resume', 'stop', 'write', 'interrupt'] as const) expect(api.sessions[method]).not.toHaveBeenCalled()
})

it('unrelated loaded timeline changes do not rerender the real lane consumer or reread project sources', async () => {
  const render = vi.spyOn(ProjectRows, 'FocusProjectLanes')
  await mount([visit('recent')])
  expect(render.mock.calls.length).toBeGreaterThan(0)
  const baseline = render.mock.calls.length, original = recent()[0]!
  const calls = vi.mocked(api.sessions.historySources).mock.calls.length
  for (let index = 0; index < 15; index++) await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines,
    unrelated: { agentSessionId: 'unrelated', revision: index + 1, items: [{ id: 'unrelated-tool', agentSessionId: 'unrelated', kind: 'tool_call', title: 'Unrelated output', status: 'streaming', source: 'native-hook', createdAt: NOW, updatedAt: NOW }] }
  } })))
  expect(render.mock.calls.length).toBe(baseline); expect(recent()[0]).toBe(original)
  expect(api.sessions.historySources).toHaveBeenCalledTimes(calls)
})

it('keeps focus and rechecks timeline identity when a duplicate appears before the original row', async () => {
  const original = agent('healthy')
  const conflict = { ...original, control: { ...original.control, agentSessionId: 'different' } }
  function Reader() {
    return useSessionTimelineObservation(original.id, original.control, true).status
  }
  useAppStore.setState({ sessions: [original], timelines: { healthy: { agentSessionId: original.id, revision: 1, items: [] } } })
  await act(async () => root.render(<Reader />))
  expect(container.textContent).toBe('ready')
  const previous = useAppStore.getState().agentFocus
  await act(async () => useAppStore.setState({ sessions: [conflict, original] }))
  expect(container.textContent).not.toBe('ready')
  expect(useAppStore.getState().focusExecutionSession(original.id, undefined, { navigate: false })).toBe(false)
  expect(useAppStore.getState().agentFocus).toBe(previous)
  await act(async () => useAppStore.setState({ sessions: [original] }))
  expect(container.textContent).toBe('ready')
  expect(useAppStore.getState().focusExecutionSession(original.id, undefined, { navigate: false })).toBe(true)
  expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(original.id)
})

for (const pinned of [false, true]) for (const count of [8, 128]) it(`opens and updates the last card without refreshing ${count} stopped peers${pinned ? ' in pinned placements' : ''}`, async ({ task }) => {
  const commits = new Map<string, number>()
  observeFocusCardCommits(key => commits.set(key, (commits.get(key) ?? 0) + 1))
  let reads = 0
  const peers = Array.from({ length: count }, (_, index) => {
    const session = agent('stopped-' + index)
    return new Proxy({ ...session, processState: 'interrupted' as const, status: { ...session.status, state: 'exited' as const } },
      { get(row, key, receiver) { reads++; return Reflect.get(row, key, receiver) } })
  })
  if (pinned) {
    const pins = peers.map(({ id }, index) => (index % 2 ? 'pinned-only:' : '') + JSON.stringify(['host', 'local', id]))
    useAppStore.setState({ pinnedItems: { [focusAgentPinScope(key('current'))]: pins } })
  }
  await mount([], { sessions: [...peers, agent('healthy')] })
  expect(container.querySelectorAll('[data-focus-agent-pin]')).toHaveLength(pinned ? count : 0)
  expect(container.querySelectorAll('button.focus-context')).toHaveLength(count + 1 + (pinned ? count / 2 : 0))
  expect(reads).toBeGreaterThanOrEqual(count)
  const card = container.querySelector<HTMLButtonElement>('button.focus-context[data-session-id="healthy"]')!
  const target = key('healthy')
  expect(commits.size).toBe(count + 1)
  commits.clear()
  reads = 0
  await act(async () => card.click())
  expect(useAppStore.getState().agentFocus.execution.history[0]?.sessionId).toBe('healthy')
  expect(useAppStore.getState().agentComposerDrafts.healthy).toBe('Original unsent draft')
  expect.soft(reads).toBe(0)
  const peerReads = reads
  const peerCommits = () => [...commits].reduce((sum, [id, total]) => id === target ? sum : sum + total, 0)
  const clickCommits = peerCommits()
  const updateCommits: number[] = []
  for (const detail of ['Connection interrupted', 'Waiting for connection']) {
    commits.clear()
    const { sessions } = useAppStore.getState()
    const current = sessions[count]!
    const next = { ...current, status: { ...current.status, state: 'error' as const, source: 'native-hook' as const, observedAt: NOW, detail } }
    await act(async () => useAppStore.setState({ sessions: replaceSessionPresentation(sessions, current, next) }))
    expect(container.querySelector('button.focus-context[data-session-id="healthy"]')?.textContent).toContain(detail)
    expect(commits.get(target)).toBeGreaterThan(0)
    updateCommits.push(peerCommits())
  }
  expect([clickCommits, ...updateCommits]).toEqual([0, 0, 0])
  Object.assign(task.meta, { benchmark: { [`${pinned ? 'pinned' : 'cards'}-${count}`]: { stopped: count, peerReads, clickCommits, changeCommits: updateCommits[0], detailCommits: updateCommits[1] } } })
})

it('honors the original activity once the clock reaches it when opening a current card', async () => {
  const at = NOW + 1000
  const timeline: AgentTimelineSnapshot = { agentSessionId: 'saved', revision: 1, items: [{
    id: 'task', agentSessionId: 'saved', kind: 'tool_call', title: 'Task', status: 'complete',
    source: 'native-hook', createdAt: at, updatedAt: at
  }] }
  await mount([visit('saved', 'past', 72)], { sessions: [agent('healthy')], timelines: { saved: timeline } })
  expect(past().map(row => row.dataset.retainedProject)).toEqual([key('past')])
  vi.mocked(Date.now).mockReturnValue(at)
  const card = container.querySelector<HTMLButtonElement>('button.focus-context[data-session-id="healthy"]')!
  await act(async () => card.click())
  expect(recent().map(row => row.dataset.recentProject)).toEqual([key('past')])
  expect(recent()[0]!.querySelector('time')?.dateTime).toBe(new Date(at).toISOString())
})

for (const count of [8, 512]) it(`opening a live card skips the ${count} unchanged saved timelines and still accepts a new visit`, async ({ task }) => {
  const entries = Array.from({ length: count }, (_, index) => visit('saved-' + index, 'past', 72))
  const reads = new Set<string>()
  const timelines = Object.fromEntries(entries.map(({ sessionId }) => [sessionId, {
    get agentSessionId() { reads.add(sessionId); return sessionId },
    sourceHostId: 'local', revision: 1, items: []
  }]))
  const live = agent('healthy')
  await mount(entries, { sessions: [live], timelines })
  expect(reads.size).toBe(count)
  expect(past().map(row => row.dataset.retainedProject)).toEqual([key('past')])
  reads.clear()
  const card = container.querySelector<HTMLButtonElement>('button.focus-context[data-session-id="healthy"]')!
  await act(async () => card.click())
  const state = useAppStore.getState()
  expect(state.agentFocus.execution.history[0]).toMatchObject({ sessionId: live.id, identity: { project: { id: 'current' } } })
  expect(state.agentFocus.execution.history).toHaveLength(count + 1)
  expect(state.agentComposerDrafts.healthy).toBe('Original unsent draft')
  expect(reads.size).toBe(0)
  Object.assign(task.meta, { benchmark: { [`saved-${count}`]: { retained: count, revisited: reads.size } } })
  await act(async () => useAppStore.setState({ agentFocus: { ...state.agentFocus, execution: { ...state.agentFocus.execution,
    history: [visit(entries[0]!.sessionId, 'past', 1), ...entries.slice(1)] } } }))
  expect(recent().map(row => row.dataset.recentProject)).toContain(key('past'))
})

for (const mode of ['unread', 'zones'] as const) for (const count of [4, 40]) {
  it(`avoids idle card commits on a live status change beside ${count} ${mode} placements`, async ({ task }) => {
    const commits: string[] = []
    observeFocusCardCommits(id => commits.push(id))
    const config = useAppStore.getState().config!, root = config.workspaces[0]!
    const checkout = { ...root, id: 'checkout', kind: 'worktree' as const, repoPath: root.path,
      path: _hygiene_fixturePath('checkout'), branch: 'feature/peer' }
    if (mode === 'zones') useAppStore.setState({ config: { ...config, workspaces: [root, checkout] } })
    const peers = Array.from({ length: count }, (_, index) => ({
      ...agent('peer-' + index), workspacePath: mode === 'zones' ? checkout.path : root.path,
      status: { state: 'working' as const, source: 'native-hook' as const, observedAt: NOW - 100 }
    }))
    const active = agent('healthy')
    const fail = (session: typeof active, detail: string, observedAt: number) =>
      useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: {
        type: 'agent-status', agentSessionId: session.id, state: 'error', detail,
        evidence: { source: 'native-hook', run: session.control.run, observedAt }
      } })
    await mount([], { sessions: [...peers, active] })
    expect(new Set(commits).size).toBe(count + 1)
    const row = (id: string) => container.querySelector<HTMLButtonElement>(`button.focus-context[data-session-id="${id}"]`)!
    const markers = () => container.querySelectorAll('[data-focus-presentation-session^="peer-"] .focus-context__group-change').length
    if (mode === 'unread') {
      await act(async () => { for (const peer of peers) fail(peer, 'Unopened failure', NOW - 50) })
      expect(markers()).toBe(count)
    } else {
      expect(container.querySelectorAll('[data-focus-zone-tags]')).toHaveLength(count + 1)
      expect(row('peer-0').getAttribute('aria-label')).toContain(checkout.branch)
    }
    const peer = row('peer-0')
    expect(peer).not.toBeNull()
    const costs: number[] = []
    for (const [index, detail] of ['Connection interrupted', 'Waiting for connection'].entries()) {
      commits.length = 0
      await act(async () => fail(active, detail, NOW - 1 + index))
      expect(row(active.id).textContent).toContain(detail)
      expect(row('peer-0')).toBe(peer)
      expect(commits).toContain(key(active.id))
      costs.push(commits.filter(id => id !== key(active.id)).length)
    }
    expect.soft(costs).toEqual([0, 0])
    Object.assign(task.meta, { benchmark: { [`${mode}-${count}`]: { peers: count, changeCommits: costs[0], detailCommits: costs[1] } } })
    if (mode === 'unread') {
      expect(markers()).toBe(count)
      await act(async () => peer.click())
      expect(markers()).toBe(count - 1)
      expect(peer.closest('[data-focus-card-key]')?.querySelector('.focus-context__group-change')).toBeNull()
      expect(useAppStore.getState().agentFocus.execution.sessionId).toBe('peer-0')
    } else {
      await act(async () => useAppStore.setState({ config: { ...config, workspaces: [root, { ...checkout, branch: 'feature/current' }] } }))
      expect(row('peer-0').getAttribute('aria-label')).toContain('feature/current')
      const zone = () => row('peer-0').closest('[data-focus-card-key]')!.querySelector<HTMLButtonElement>('[data-focus-zone-tags] button[data-focus-project-scope-control]')!
      expect(zone().textContent).toContain('feature/current')
      expect(zone().getAttribute('aria-pressed')).toBe('false')
      await act(async () => zone().click())
      expect(zone().getAttribute('aria-pressed')).toBe('true')
      expect(row('peer-0').closest('[data-project-key]')?.getAttribute('data-project-key')).toBe(key(root.id))
    }
    expect(useAppStore.getState().agentComposerDrafts.healthy).toBe('Original unsent draft')
    expect(useAppStore.getState().sessions.at(-1)?.control).toBe(active.control)
  })
}
