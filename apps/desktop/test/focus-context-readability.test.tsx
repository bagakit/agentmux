import { chooseFocusFilter, focusFilterOptions } from './fixtures/focus-filter-menu'
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentTimelineItem, AgentTimelineSnapshot } from '@agentmux/core'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
const draws = vi.hoisted(() => ({ counts: {} as Record<string, number>, consumers: {} as Record<string, number> }))
vi.mock('../src/renderer/src/components/AgentAvatar', async original => ({
  ...await original<typeof import('../src/renderer/src/components/AgentAvatar')>(),
  AgentAvatar: ({ sessionId, size }: { sessionId: string; size: number }) => {
    draws.counts[sessionId] = (draws.counts[sessionId] ?? 0) + 1
    const consumer = `${sessionId}:${size}`
    draws.consumers[consumer] = (draws.consumers[consumer] ?? 0) + 1
    return createElement('span', { 'data-avatar': sessionId, 'data-avatar-size': size })
  }
}))
vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context'
const baseline = useAppStore.getState()
let root: Root, container: HTMLDivElement
function event(id: string, kind: AgentTimelineItem['kind'], content: string, status: AgentTimelineItem['status'] = 'complete', agentSessionId = 'a'): AgentTimelineItem { return { id, agentSessionId, kind, status, source: 'native-hook', createdAt: Number(id), updatedAt: Number(id), title: kind === 'tool_call' ? content : kind, content } }
function timeline(id: string, items: AgentTimelineItem[]): AgentTimelineSnapshot { return { agentSessionId: id, revision: items.length, items } }
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); draws.counts = {}; draws.consumers = {}
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  const config = await api.config.get(), snapshot = await api.sessions.snapshot()
  const original = snapshot.sessions.find(session => session.kind === 'agent')
  if (!original) throw Error('A real typed preview Agent is required')
  // Each row supplies its own coherent Native observation. Preview currentActivity
  // and pending requests belong to another Session and must not leak into this scene.
  const { currentActivity: _activity, pendingInteraction: _pending, ...base } = original
  const now = Date.now()
  useAppStore.setState({ config, mainSurface: 'agents', focusView: 'list', sessions: ['a', 'b', 'c', 'd', 'e'].map((id, i) => ({ ...base, id,
    processState: 'running', control: { ...base.control, agentSessionId: id, run: { runId: `readability-original-run-${id}` } },
    semanticStatus: { state: (['done', 'working', 'unknown', 'waiting', 'error'] as const)[i]!, source: 'native-hook', observedAt: now }, label: 'Codex · demo',
    status: { source: 'native-hook', state: (['done', 'working', 'running', 'waiting', 'error'] as const)[i]!, observedAt: now } })),
    timelines: { a: timeline('a', [event('1', 'user_message', 'Repair scrolling'), event('2', 'assistant_message', 'Scrolling repaired and checked')]),
      b: timeline('b', [event('3', 'user_message', 'Measure frame latency', 'complete', 'b')]) },
    agentNames: {}, tabs: {}, providerCatalog: [], agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } })
  await act(async () => root.render(createElement(GlobalFocusSurface)))
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); useAppStore.setState(baseline, true); vi.restoreAllMocks() })
const row = (id: string) => container.querySelector<HTMLButtonElement>(`button[data-session-id="${id}"]`)!
it('shows distinguishable task names, real result content and explicit idle/unknown states in compact project groups', () => {
  expect(row('a').textContent).toContain('Repair scrolling'); expect(row('a').textContent).toContain('Scrolling repaired and checked'); expect(row('a').dataset.bucket).toBe('results')
  expect(row('b').textContent).toContain('Measure frame latency'); expect(row('b').dataset.bucket).toBe('working')
  expect(row('c').dataset.activity).toBe('unknown'); expect(row('c').dataset.bucket).toBe('idle')
  expect(row('d').dataset.bucket).toBe('attention'); expect(row('e').dataset.bucket).toBe('attention'); expect(row('e').textContent).toMatch(/fail/i)
  expect(container.querySelectorAll('.focus-context')).toHaveLength(5)
  expect(row('a').textContent).not.toContain(useAppStore.getState().sessions[0]!.workspacePath)
  expect(container.textContent).not.toContain('PMO context is isolated'); expect(container.querySelector('.global-board-toolbar__scope')).toBeNull(); expect(container.querySelector('.focus-project-lanes__header')).toBeNull(); expect(container.querySelector('.global-board-footer')).toBeNull()
})

it('keeps title emphasis tied to the original source even when the visible text matches', async () => {
  await act(async () => useAppStore.getState().setFocusTaskLayout('list'))
  const title = (id: string) => row(id).querySelector('.focus-task-list__title')!
  expect(title('b').getAttribute('data-agent-title-source')).toBe('prompt')
  expect(title('c').getAttribute('data-agent-title-source')).toBe('fallback')
  await act(async () => useAppStore.setState({ agentNames: { b: 'Measure frame latency', c: 'Codex · demo' } }))
  expect(title('b').textContent).toBe('Measure frame latency')
  expect(title('c').textContent).toBe('Codex · demo')
  expect(title('b').getAttribute('data-agent-title-source')).toBe('')
  expect(title('c').getAttribute('data-agent-title-source')).toBe('')
})
it('invalidates a completed result on a new prompt and authoritative working state, while retaining the Run and original reply context', async () => {
  const run = useAppStore.getState().sessions[0]!.control.run
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, a: timeline('a', [...state.timelines.a!.items, event('4', 'user_message', 'Now inspect loading')]) } })))
  // The last confirmed reply remains reading context. A newer prompt invalidates
  // its current Results qualification; it does not rewrite the original excerpt.
  expect(row('a').dataset.bucket).toBe('idle'); expect(row('a').textContent).toContain('Scrolling repaired and checked')
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(s => s.id === 'a' ? { ...s, semanticStatus: { state: 'working', source: 'native-hook', observedAt: Date.now() }, status: { ...s.status, state: 'working' } } : s) })))
  expect(row('a').dataset.bucket).toBe('working'); expect(useAppStore.getState().sessions[0]!.control.run).toBe(run)
})
it('does not redraw neighbouring task rows when one Session receives facts', async () => {
  const counts = { ...draws.counts }, consumers = { ...draws.consumers }; expect(Object.keys(counts).sort()).toEqual(['a', 'b', 'c', 'd', 'e'])
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(s => s.id === 'b' ? { ...s, latestOutputBytes: s.latestOutputBytes + 10 } : s) })))
  expect(draws.counts).toEqual(counts); expect(draws.consumers).toEqual(consumers)
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, b: timeline('b', [event('3', 'user_message', 'Measure frame latency', 'complete', 'b'), event('5', 'tool_call', 'Read profile', 'complete', 'b')]) } })))
  const leftKeys = [...container.querySelectorAll<HTMLElement>('.focus-context [data-avatar]')].map(node => `${node.dataset.avatar}:${node.dataset.avatarSize}`)
  expect(leftKeys.sort()).toEqual(['a:18', 'b:18', 'c:18', 'd:18', 'e:18'])
  const leftBefore = Object.fromEntries(leftKeys.map(key => [key, consumers[key]]))
  const leftAfter = Object.fromEntries(leftKeys.map(key => [key, draws.consumers[key]]))
  expect(leftAfter).toEqual({ ...leftBefore, 'b:18': leftBefore['b:18']! + 1 })
  const relatedTrack = container.querySelector<HTMLElement>('.recent-focus [data-avatar="b"]')
  expect(relatedTrack).not.toBeNull()
  const trackKey = `${relatedTrack!.dataset.avatar}:${relatedTrack!.dataset.avatarSize}`
  expect(consumers[trackKey]).toBeGreaterThan(0)
  expect(draws.consumers).toEqual({ ...consumers, 'b:18': consumers['b:18']! + 1, [trackKey]: consumers[trackKey]! + 1 })
  expect(row('b').textContent).toContain('Measure frame latency')
  const current = useAppStore.getState(), original = current.sessions.find(session => session.id === 'b')!
  expect(agentContextForSession(original, current.timelines.b, current.agentNames.b, undefined, null).detail).toContain('Read profile')
})

it('holds hidden Focus task rows and tracks through original Session updates', async () => {
  const originalTask = row('b')
  const originalTrack = container.querySelector<HTMLElement>('[data-focus-timeline-id="b"]')
  expect(originalTrack).not.toBeNull()
  await act(async () => root.render(createElement(GlobalFocusSurface, { visible: false })))
  const hidden = { ...draws.consumers }
  await act(async () => useAppStore.setState(state => ({
    agentNames: { ...state.agentNames, b: 'Current original name' },
    timelines: { ...state.timelines, b: timeline('b', [...state.timelines.b!.items, event('10', 'assistant_message', 'Newest original result', 'complete', 'b')]) }
  })))
  expect(draws.consumers).toEqual(hidden)
  await act(async () => root.render(createElement(GlobalFocusSurface)))
  expect(row('b')).toBe(originalTask)
  expect(container.querySelector('[data-focus-timeline-id="b"]')).toBe(originalTrack)
  expect(row('b').textContent).toContain('Current original name')
})

it('keeps empty categories discoverable in the shared filter without repeating project empties', async () => {
  expect((await focusFilterOptions(container, 'state')).map(option => option.value)).toEqual(['all', 'attention', 'working', 'results', 'idle', 'unknown', 'recovery'])
  await chooseFocusFilter(container, 'state', 'results')
  expect([...container.querySelectorAll<HTMLElement>('.focus-context')].map(context => context.dataset.sessionId)).toEqual(['a'])
  expect([...container.querySelectorAll<HTMLElement>('.focus-context-group')].map(group => [group.dataset.bucket, group.dataset.empty ?? 'false'])).toEqual([['results', 'false']])
  expect([...container.querySelectorAll<HTMLElement>('.focus-project-lanes__status-rail [data-bucket]')].map(group=>group.dataset.bucket)).toEqual(['attention','working','results','idle'])
  expect(container.querySelector('.focus-project-lanes__status-rail [data-bucket=results]')?.getAttribute('aria-label')).toBe('Results · 1')
  for (const bucket of ['attention', 'working', 'idle']) expect(container.querySelector(`.focus-project-lanes__status-rail [data-bucket=${bucket}]`)?.getAttribute('aria-label')).toMatch(/ · 0$/)
  expect(container.textContent).not.toContain('Nothing here')
})
