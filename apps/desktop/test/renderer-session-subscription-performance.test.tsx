const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act, Profiler } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppConfig, SessionSnapshot } from '../src/shared/contracts.js'

const counters = vi.hoisted(() => ({ workspace: 0, avatar: 0 }))
vi.mock('../src/renderer/src/components/WorkspaceWorkbench.js', () => ({
  WorkspaceWorkbench: () => { counters.workspace += 1; return <output data-workspace-probe /> }
}))
vi.mock('@agentmux/client-ui/components/AgentProviderIcon', () => ({
  AgentProviderIcon: () => { counters.avatar += 1; return <span data-provider-icon /> },
  agentProviderLabel: (id: string) => id
}))
import { App } from '../src/renderer/src/App.js'
import { AgentAvatar, ExecutorIdentityContext } from '../src/renderer/src/components/AgentAvatar.js'
import { useAppStore } from '../src/renderer/src/store.js'
import * as memoryCandidates from '../src/renderer/src/lib/surface-memory-budget-candidates.js'
import { useSurfaceMemoryBudget } from '../src/renderer/src/lib/surface-memory-budget-coordinator.js'
import { sessionPresentationById } from '../src/renderer/src/lib/session-presentation.js'
import { AgentRoster, AgentTreePanel } from '../src/renderer/src/components/AgentRoster.js'
import * as roster from '../src/renderer/src/lib/agent-roster.js'
import * as tree from '../src/renderer/src/lib/agent-tree.js'
import { recordForWorkbenchTab, useWorkbenchTabSessions } from '../src/renderer/src/lib/workbench-session-subscriptions.js'
import { createWorkspaceLayout } from '@agentmux/layout'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs.js'

const config: AppConfig = {
  version: 9, hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
  executors: { codex: { label: 'Codex', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true } },
  workspaces: [{ id: 'workspace', name: 'Project', hostId: 'local', path: _hygiene_fixturePath("repo"), kind: 'folder' }],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
}
function agent(id: string): Extract<SessionSnapshot, { kind: 'agent' }> {
  return {
    id, kind: 'agent', providerId: 'codex', executorId: 'codex', hostId: 'local', workspacePath: _hygiene_fixturePath("repo"),
    label: id, createdAt: 1, updatedAt: 1, latestOutputBytes: 0, processState: 'running',
    status: { state: 'running', source: 'run-process', observedAt: 1 },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
    control: { kind: 'agent', hostId: 'local', agentSessionId: id, run: { runId: `run-${id}` } }
  }
}
const initial = useAppStore.getState()
let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  counters.workspace = 0
  counters.avatar = 0
  const tab = createWorkbenchTab('tab', { kind: 'agent', phase: 'attached', regionId: 'region', workspaceId: 'workspace', sessionId: 'visible' })
  useAppStore.setState({
    ...initial, initialize: vi.fn(async () => () => {}), loading: false, config,
    sessions: [agent('visible'), agent('background')], tabs: { [tab.id]: tab },
    layouts: { workspace: createWorkspaceLayout('group', [tab.id]) },
    mainSurface: 'workbench', activeWorkspaceId: 'workspace', error: null
  }, true)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  useAppStore.setState(initial, true)
  vi.restoreAllMocks()
})

async function updateBackgroundStatus(observedAt: number) {
  await act(async () => useAppStore.getState().applyEvent({
    type: 'core', hostId: 'local', event: {
      type: 'agent-status', agentSessionId: 'background', state: 'working',
      evidence: { source: 'native-hook', observedAt }
    }
  }))
}

describe('mounted Renderer session subscription cost', () => {
  it.each([1, 128])('limits completion lookup with %i unrelated Sessions', count => {
    let reads = 0
    const unrelated = Array.from({ length: count }, (_, index) => {
      const row = agent(`other-${index}`)
      return { ...row, get id() { reads++; return row.id } }
    })
    const target = { ...agent('background'), agentSessionUpdatedAt: 1 }
    const { agentSessionId, run } = target.control
    const flush = vi.fn(async () => {})
    useAppStore.setState({ sessions: [...unrelated, target], agentSteerQueues: {}, flushAgentSteerQueue: flush })
    const apply = useAppStore.getState().applyEvent
    const status = (state: 'working' | 'done' | 'unknown', observedAt: number, sourceRun = run) =>
      apply({ type: 'core', hostId: 'local', event: { type: 'agent-status', agentSessionId, state,
        evidence: { source: 'native-hook', observedAt, run: sourceRun } } })
    const snapshot = (state: 'working' | 'done', observedAt: number, sourceRun = run) =>
      apply({ type: 'core', hostId: 'local', event: { type: 'agent-session', session: {
        kind: 'agent', agentSessionId, run: sourceRun, retiredRuns: [], hostId: 'local', workspacePath: target.workspacePath,
        providerId: target.providerId, executorId: target.executorId, createdAt: 1, updatedAt: observedAt,
        semanticStatus: { state, source: 'native-hook', observedAt }
      } } })

    status('working', 2) // Build the Store's shared lookup for this membership.
    expect(reads).toBeGreaterThanOrEqual(count)
    reads = 0
    status('working', 3)
    snapshot('working', 4)
    status('done', 5)
    expect(useAppStore.getState().sessions.at(-1)?.status).toMatchObject({ state: 'done', observedAt: 5 })
    const withoutQueue = reads
    const queue = [{ operationId: 'next', text: 'Keep this', runId: run.runId, status: 'queued' as const }]
    useAppStore.setState({ agentSteerQueues: { [target.id]: queue } })
    reads = 0
    snapshot('done', 5)
    status('unknown', 6)
    status('done', 7, { runId: 'retired' })
    expect(flush).not.toHaveBeenCalled()
    status('done', 8)
    status('done', 8)
    expect(flush.mock.calls).toEqual([[target.id]])
    snapshot('done', 9)
    snapshot('done', 9)
    expect(flush.mock.calls).toEqual([[target.id], [target.id]])
    expect(useAppStore.getState().agentSteerQueues[target.id]).toBe(queue)
    expect({ withoutQueue, withQueue: reads }).toEqual({ withoutQueue: 0, withQueue: 0 })

    useAppStore.setState({ sessions: [{ ...target, agentSessionUpdatedAt: 10, pendingInteraction: { kind: 'question', id: 'q', agentSessionId,
      questions: [], evidence: { source: 'native-hook', observedAt: 10, run } } }] })
    snapshot('working', 9)
    snapshot('working', 11, { runId: 'retired' })
    expect(useAppStore.getState().sessions[0]).toMatchObject({ pendingInteraction: { id: 'q' }, control: { run } })
    expect(flush).toHaveBeenCalledTimes(2)
    snapshot('working', 12)
    expect(flush).toHaveBeenCalledTimes(3)
  })

  it('does not rebuild window work surfaces for Browser navigation or loading snapshots', async () => {
    const browser = { id: 'browser', browserId: 'browser', kind: 'browser' as const,
      regionId: 'browser-region', workspaceId: 'workspace', navigationId: 'navigation',
      url: 'https://example.test/original', title: 'Original', profileId: 'profile',
      driving: false, appLinkPrompt: null, loading: false, canGoBack: false, canGoForward: false,
      viewport: 'responsive' as const, error: null }
    const tab = createWorkbenchTab('browser-tab', browser)
    useAppStore.setState(state => ({ tabs: { ...state.tabs, [tab.id]: tab } }))
    await act(async () => root.render(<App />))
    expect(container.querySelectorAll('[data-workspace-probe]').length).toBeGreaterThan(0)
    expect(counters.workspace).toBeGreaterThan(0)
    const before = counters.workspace
    for (let index = 0; index < 12; index++) {
      await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: {
        ...browser, navigationId: `navigation-${index}`, title: `Page ${index}`,
        url: `https://example.test/${index}`, loading: index % 2 === 0
      } }))
    }
    expect(useAppStore.getState().tabs[tab.id]?.regions['browser-region']).toMatchObject({
      title: 'Page 11', url: 'https://example.test/11', navigationId: 'navigation-11', loading: false
    })
    expect(counters.workspace - before).toBe(0)
    await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'closed', id: 'browser' }))
    expect(useAppStore.getState().tabs[tab.id]).toBeUndefined()
    expect(counters.workspace).toBeGreaterThan(before)
    expect(useAppStore.getState().sessions.find(session => session.id === 'visible')?.control.run.runId).toBe('run-visible')
  })

  it('keeps unrelated Session status, naming and timeline updates outside a mounted Tab consumer', async () => {
    const tab = useAppStore.getState().tabs.tab!
    let renders = 0
    function TabProbe() {
      const sessions = useWorkbenchTabSessions(tab)
      renders += 1
      return <output data-tab-state>{sessions.map((session) => `${session.id}:${session.status.state}`).join(',')}</output>
    }
    await act(async () => root.render(<TabProbe />))
    expect(container.querySelector('[data-tab-state]')?.textContent).toBe('visible:running')
    expect(recordForWorkbenchTab({ visible: 'Own name', background: 'Unrelated name' }, tab)).toEqual({ visible: 'Own name' })
    const before = renders
    await updateBackgroundStatus(Date.now())
    expect(renders).toBe(before)
    await act(async () => useAppStore.getState().applyEvent({
      type: 'core', hostId: 'local', event: {
        type: 'agent-status', agentSessionId: 'visible', state: 'waiting',
        evidence: { source: 'native-hook', observedAt: Date.now() + 1 }
      }
    }))
    expect(renders).toBeGreaterThan(before)
    expect(container.querySelector('[data-tab-state]')?.textContent).toBe('visible:waiting')
  })



  it('keeps the mounted status decay owner active without replacing Session or Run identity', async () => {
    const session = agent('visible')
    const stale = { ...session, status: { state: 'working' as const, source: 'native-hook' as const, observedAt: Date.now() - 16 * 60_000 } }
    useAppStore.setState({ sessions: [stale] })
    await act(async () => root.render(<App />))
    expect(container.querySelector('main.main-shell')).not.toBeNull()
    expect(useAppStore.getState().sessions.map((entry) => [entry.id, entry.status.state, entry.control.run.runId])).toEqual([
      ['visible', 'running', 'run-visible']
    ])
  })

  it('shares one index traversal across every Avatar lookup and unrelated Store writes', () => {
    let reads = 0
    const sessions = Array.from({ length: 32 }, (_, position) => {
      const session = agent(`indexed-${position}`)
      Object.defineProperty(session, 'id', { get() { reads += 1; return `indexed-${position}` } })
      return session
    })
    expect(sessions).toHaveLength(32)
    for (let consumer = 0; consumer < 16; consumer += 1) {
      expect(sessionPresentationById(sessions).get('indexed-31')).toBe(sessions[31])
    }
    expect(reads).toBe(32)
    const changed = { ...agent('indexed-31'), label: 'Updated identity' }
    const next = [...sessions.slice(0, -1), changed]
    expect(sessionPresentationById(next).get('indexed-31')).toBe(changed)
    expect(sessionPresentationById(next).get('indexed-0')).toBe(sessions[0])
  })

  it('keeps sorting and grouping unmounted while Agent disclosures are closed', async () => {
    const buildRoster = vi.spyOn(roster, 'buildAgentRoster')
    const buildTree = vi.spyOn(tree, 'buildAgentTree')
    await act(async () => root.render(<>
      <AgentRoster total={2} />
      <AgentTreePanel filter="all" count={2} heading="All Agents" label="Show every Agent" />
    </>))
    expect(container.querySelectorAll('button')).toHaveLength(2)
    expect(buildRoster).not.toHaveBeenCalled()
    expect(buildTree).not.toHaveBeenCalled()
    for (let index = 0; index < 12; index += 1) await updateBackgroundStatus(Date.now() + index)
    expect(buildRoster).not.toHaveBeenCalled()
    expect(buildTree).not.toHaveBeenCalled()
    const trigger = container.querySelector<HTMLButtonElement>('.agent-tree__disclose')!
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    expect(buildTree).toHaveBeenCalled()
    expect(buildRoster).toHaveBeenCalled()
    expect(document.querySelectorAll('.agent-tree .agent-roster__row')).toHaveLength(2)
    await act(async () => useAppStore.setState((state) => ({ sessions: state.sessions.map((session) => session.id === 'visible' ? { ...session, label: 'Updated visible Agent' } : session) })))
    expect(document.querySelector('.agent-tree')?.textContent).toContain('Updated visible Agent')
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    const before = buildTree.mock.calls.length
    await updateBackgroundStatus(Date.now() + 100)
    expect(buildTree.mock.calls.length).toBe(before)
  })

  it('does not rerender the window work surface for an unrelated Session status update', async () => {
    await act(async () => root.render(<App />))
    expect(container.querySelector('main.main-shell')).not.toBeNull()
    expect(container.querySelectorAll('[data-workspace-probe]')).toHaveLength(1)
    expect(counters.workspace).toBeGreaterThan(0)
    const before = counters.workspace
    for (let index = 0; index < 12; index += 1) await updateBackgroundStatus(Date.now() + index)
    expect(useAppStore.getState().sessions.find((session) => session.id === 'background')?.status.state).toBe('working')
    expect(counters.workspace - before).toBe(0)
    expect(useAppStore.getState().sessions.find((session) => session.id === 'visible')?.control.run.runId).toBe('run-visible')
  })

  it('does not recompute Browser/Monaco candidates for Agent status changes', async () => {
    const collect = vi.spyOn(memoryCandidates, 'collectSurfaceMemoryCandidates')
    let commits = 0
    function BudgetProbe() { useSurfaceMemoryBudget({ workbenchVisible: true }); return <output data-budget-probe /> }
    await act(async () => root.render(<Profiler id="budget" onRender={() => { commits += 1 }}><BudgetProbe /></Profiler>))
    expect(container.querySelector('[data-budget-probe]')).not.toBeNull()
    expect(collect).toHaveBeenCalled()
    const beforeCalls = collect.mock.calls.length
    const beforeCommits = commits
    for (let index = 0; index < 12; index += 1) await updateBackgroundStatus(Date.now() + index)
    expect(collect.mock.calls.length - beforeCalls).toBe(0)
    expect(commits - beforeCommits).toBe(0)
    await act(async () => useAppStore.setState({ dirtyDocuments: { file: true } }))
    expect(collect.mock.calls.length).toBeGreaterThan(beforeCalls)
  })

  it('updates only the matching Avatar presentation and ignores bookkeeping-only Session changes', async () => {
    await act(async () => root.render(
      <ExecutorIdentityContext.Provider value={{ config }}>
        <AgentAvatar sessionId="visible" />
      </ExecutorIdentityContext.Provider>
    ))
    expect(container.querySelector('[data-provider-icon]')).not.toBeNull()
    expect(counters.avatar).toBeGreaterThan(0)
    const before = counters.avatar
    await updateBackgroundStatus(Date.now())
    await act(async () => useAppStore.setState((state) => ({ sessions: state.sessions.map((session) => session.id === 'visible' ? { ...session, updatedAt: session.updatedAt + 1 } : session) })))
    expect(counters.avatar - before).toBe(0)
    await act(async () => useAppStore.getState().applyEvent({
      type: 'core', hostId: 'local', event: {
        type: 'agent-status', agentSessionId: 'visible', state: 'waiting',
        evidence: { source: 'native-hook', observedAt: Date.now() + 1 }, detail: 'Your answer is needed'
      }
    }))
    expect(container.querySelector('.agent-avatar')?.getAttribute('aria-label')).toContain('waiting')
    expect(counters.avatar).toBeGreaterThan(before)
  })
})
