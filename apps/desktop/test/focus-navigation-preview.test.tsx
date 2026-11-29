// @vitest-environment happy-dom
import { act, createElement, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentTimelineSnapshot } from '@agentmux/core'
import { agentActivityRemainingMs, msUntilSemanticStatusStale } from '@agentmux/core/agent-status'
import { conversationRevision } from '@agentmux/core/conversation'
import { applyAgentTimelineMutation } from '@agentmux/core/timeline'
import { observeAgentSession } from '../src/renderer/src/lib/agent-observation'
import { replaceSessionPresentation } from '../src/renderer/src/lib/session-presentation'
import { useAgentStatusDecay, nextAgentStatusDecayDelayMs } from '../src/renderer/src/lib/agent-status-decay'
import type { SessionSnapshot } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context'
import { FocusContextStateMark } from '../src/renderer/src/components/FocusContextState'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { seedMoteWorkface } from './fixtures/mote-workface'
vi.mock('../src/renderer/src/components/PmoTeamsTopicEntry', () => ({ PmoTeamsTopicEntry: () => createElement('button', null, 'PMO') }))
import { SurfaceSwitch } from '../src/renderer/src/components/TopRowChrome'
const baseline = useAppStore.getState()
let root: Root, container: HTMLDivElement
const commits = vi.fn()
const preview = () => document.querySelector<HTMLElement>('#surface-navigation-tooltip-focus')
const focus = () => container.querySelector<HTMLButtonElement>('button[aria-label^="Focus: show execution contexts."]')!
const hover = () => act(async () => { focus().dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); vi.advanceTimersByTime(150) })
const leave = () => act(async () => focus().dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })))
const agent = (id: string, state: SessionSnapshot['status']['state']) => ({ ...composerSession(id), status: { state, source: 'native-hook' as const, observedAt: Date.now() } })
function timeline(id: string, kind: 'user_message' | 'assistant_message', content: string): AgentTimelineSnapshot {
  return { agentSessionId: id, sourceHostId: 'local', revision: 1, items: [{ id: `${id}-item`, agentSessionId: id, source: 'native-hook', kind, status: 'complete', title: 'Record', content, createdAt: Date.now(), updatedAt: Date.now() }] }
}
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  useAppStore.setState({ config: composerConfig, mainSurface: 'workbench', agentNames: { working: 'Build the parser', attention: 'Review the change', result: 'Ready for review', unknown: 'Previous Agent' },
    sessions: [agent('working', 'working'), { ...agent('attention', 'waiting'), pendingInteraction: { kind: 'permission', id: 'request', title: 'Allow access to the selected project?', operation: 'read' } as never }, agent('result', 'done'), agent('unknown', 'running'), { ...agent('interrupted', 'working'), processState: 'interrupted' }],
    timelines: { working: timeline('working', 'user_message', 'Compile the parser'), result: timeline('result', 'assistant_message', 'Parser tests pass'), attention: timeline('attention', 'assistant_message', 'Old reply must not hide the request') },
    scratchTopicSnapshots: {}, agentComposerDrafts: { unknown: 'Keep the original draft' },
    agentFocus: { execution: { sessionId: 'unknown', history: [] }, pmo: { sessionId: null } } })
  commits.mockClear(); await act(async () => root.render(<Profiler id="navigation" onRender={commits}><SurfaceSwitch /></Profiler>))
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); document.getElementById('agentmux-window-overlay-host')?.remove(); useAppStore.setState(baseline, true); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('prioritizes real attention over execution MRU and uses the standard read-only face and group glyphs', async () => {
  const before = useAppStore.getState(), source = vi.spyOn(api.sessions, 'historySources'), page = vi.spyOn(api.sessions, 'historyPage'), appearance = vi.spyOn(api.workspaces, 'appearance')
  expect(preview()).toBeNull(); await hover(); expect(preview()?.getAttribute('role')).toBe('tooltip')
  expect([...preview()!.querySelectorAll('[data-preview-session]')].map(row => row.getAttribute('data-preview-session'))).toEqual(['attention', 'working', 'result'])
  expect(preview()?.textContent).not.toContain('Focused'); expect(preview()?.textContent).not.toContain('Old reply must not hide the request')
  expect(preview()?.textContent).toContain('Allow access to the selected project?'); expect(preview()?.textContent).toContain('Parser tests pass')
  expect(preview()?.textContent).toContain(composerConfig.workspaces[0]!.name); expect(preview()?.textContent).toContain('2 more')
  expect(preview()?.querySelector('[data-preview-count="idle"] [data-semantic-icon="status.neutral"]')).not.toBeNull()
  expect(preview()?.querySelector('[data-preview-session="attention"] .focus-context__state [data-semantic-icon="status.needs-input"]')).not.toBeNull()
  expect(preview()?.querySelector('[data-preview-session] [data-executor-id="codex"]')).not.toBeNull()
  expect(preview()?.querySelector('button, input, [tabindex]')).toBeNull(); expect(focus().hasAttribute('title')).toBe(false)
  expect(source).not.toHaveBeenCalled(); expect(page).not.toHaveBeenCalled(); expect(appearance).not.toHaveBeenCalled()
  expect(useAppStore.getState().sessions).toBe(before.sessions); expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})
it.each(['working', 'waiting', 'error', 'unknown', 'unsupported', 'interrupted', 'unobserved', 'disconnected'] as const)('keeps the actual footer %s mark identical to the shared Agent card mark', async kind => {
  const base = agent(kind, kind === 'waiting' ? 'waiting' : kind === 'error' ? 'error' : kind === 'disconnected' ? 'disconnected' : kind === 'working' || kind === 'interrupted' ? 'working' : 'running')
  const session = { ...base, ...(kind === 'unsupported' ? { capabilities: { ...base.capabilities, timeline: 'unavailable' as const } } : {}), ...(kind === 'interrupted' || kind === 'unobserved' || kind === 'disconnected' ? { processState: 'interrupted' as const } : {}), ...(kind === 'unobserved' ? { runUnobserved: true as const } : {}) }
  await act(async () => useAppStore.setState({ sessions: [session], timelines: {} })); await hover()
  const context = agentContextForSession(session, undefined, kind, composerConfig.workspaces[0], null)
  await act(async () => root.render(<><SurfaceSwitch /><div data-card-reference><FocusContextStateMark context={context} /></div></>))
  const expected = { working: 'status.working', waiting: 'status.needs-input', error: 'status.failed', unknown: 'status.activity-unknown', unsupported: 'status.activity-unknown', interrupted: 'status.activity-unknown', unobserved: 'status.presence-unknown', disconnected: 'status.activity-unknown' }[kind]
  // Replacing the tree above creates a new footer owner; explicitly focus its original trigger.
  await act(async () => focus().focus())
  expect(preview()?.querySelector('[data-preview-session] .focus-state-mark [data-semantic-icon]')?.getAttribute('data-semantic-icon')).toBe(expected)
  expect(container.querySelector('[data-card-reference] [data-semantic-icon]')?.getAttribute('data-semantic-icon')).toBe(expected)
  const row = preview()?.querySelector('[data-preview-session]')
  expect(row?.getAttribute('aria-label')).toContain(context.stateLabel)
  if (kind === 'interrupted' || kind === 'disconnected') {
    expect(row?.getAttribute('aria-label')).toContain('Activity not confirmed')
    expect(row?.querySelector('[data-recovery="unconfirmed"]')?.getAttribute('title')).toContain('Run interrupted')
  }
})
it('separates working, pending request and real error counts with their current shared glyphs', async () => {
  await act(async () => useAppStore.setState(state => ({ sessions: [...state.sessions, { ...agent('failure', 'error'), status: { ...agent('failure', 'error').status, detail: 'Model request failed' } }] })))
  for (const [count, glyph] of [['working', 'status.working'], ['requests', 'status.needs-input'], ['errors', 'status.failed']]) {
    const slot = focus().querySelector(`[data-focus-count="${count}"]`)!; expect(slot.textContent).toBe('1'); expect(slot.querySelector(`[data-semantic-icon="${glyph}"]`)).not.toBeNull()
  }
  expect(focus().getAttribute('aria-label')).toContain('1 failed'); await hover(); expect(preview()?.textContent).toContain('Model request failed')
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === 'failure' ? { ...session, pendingInteraction: { kind: 'permission', id: 'failed-request', title: 'Allow the original operation?', operation: 'read' } as never } : session) })))
  expect(focus().querySelector('[data-focus-count="requests"]')?.textContent).toBe('2')
  expect(focus().querySelector('[data-focus-count="errors"]')?.textContent).toBe('1')
  expect(preview()?.querySelector('[data-preview-count="attention"] b')?.textContent).toBe('2')
})
it('ignores unrelated bytes and detaches detailed projection when closed', async () => {
  await hover(); const before = commits.mock.calls.length
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(s => ({ ...s, latestOutputBytes: s.latestOutputBytes + 128 })) })))
  expect(commits.mock.calls.length).toBe(before); await leave(); const closed = commits.mock.calls.length
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, working: timeline('working', 'assistant_message', 'Changed while closed') } })))
  expect(commits.mock.calls.length).toBe(closed); await hover(); expect(preview()?.textContent).toContain('Changed while closed')
})
it('keeps explicit navigation and cancels pointer intent on activation, Escape, blur and document hiding', async () => {
  const before = useAppStore.getState()
  await act(async () => { focus().dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); focus().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); focus().focus(); focus().click(); vi.advanceTimersByTime(300) })
  expect(preview()).toBeNull(); expect(useAppStore.getState().mainSurface).toBe('agents'); expect(useAppStore.getState().agentFocus).toBe(before.agentFocus)
  for (const dismiss of [() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), () => window.dispatchEvent(new Event('blur')), () => { vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden'); document.dispatchEvent(new Event('visibilitychange')) }]) {
    await leave(); await act(async () => { focus().dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); dismiss(); vi.advanceTimersByTime(300) }); expect(preview()).toBeNull()
  }
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})
it('retains interrupted and unobserved contexts in the original neutral group and updates actual accepted detail', async () => {
  const interrupted = useAppStore.getState().sessions.find(s => s.id === 'interrupted')!
  await act(async () => useAppStore.setState({ sessions: [interrupted], timelines: {} })); await hover()
  expect(preview()?.querySelector('[data-preview-session="interrupted"]')).not.toBeNull(); expect(preview()?.textContent).toContain('Run interrupted')
  await act(async () => useAppStore.setState({ sessions: [{ ...interrupted, runUnobserved: true }] }))
  expect(preview()?.textContent).toContain('Run not observed'); expect(preview()?.querySelector('[data-semantic-icon="status.presence-unknown"]')).not.toBeNull()
})
it('uses the original confirmed PMO membership and preserves truthful empty navigation', async () => {
  await act(async () => { seedMoteWorkface(); useAppStore.setState(state => ({ sessions: state.sessions.map(session => ({ ...session, status: { ...session.status, observedAt: Date.now() } })) })) }); await hover()
  expect([...preview()!.querySelectorAll('[data-preview-session]')].map(row => row.getAttribute('data-preview-session'))).toEqual(['ordinary-agent', 'execution-agent'])
  expect(focus().querySelector('[data-focus-count="working"]')?.textContent).toBe('2')
  await act(async () => useAppStore.setState({ sessions: [], timelines: {} }))
  expect(preview()?.textContent).toContain('0 contexts'); expect(preview()?.textContent).toContain('No execution contexts yet')
  await act(async () => focus().click()); expect(useAppStore.getState().mainSurface).toBe('agents'); expect(preview()).toBeNull()
})

function OriginalStatusOwner() { useAgentStatusDecay(); return null }
function activeAgent(id: string, observedAt: number) {
  const original = agent(id, 'running')
  return { ...original, updatedAt: observedAt, currentActivity: {
    state: 'active' as const, source: 'native-hook' as const, run: original.control.run,
    nativeSessionId: id, nativeTurnId: 'turn-current', sourceId: 'source-current',
    sequence: 1, hookReceiptId: 'receipt-current', observedAt
  } }
}

async function appendClockTimeline(target: ReturnType<typeof agent>, revision: number) {
  await act(async () => {
    vi.advanceTimersByTime(1)
    const item = { ...timeline(target.id, 'assistant_message', `Result ${revision}`).items[0]!, id: `item-${revision}` }
    const mutation = { type: 'append' as const, agentSessionId: target.id, item }
    const [normalized] = applyAgentTimelineMutation([], mutation)
    useAppStore.getState().applyEvent({ type: 'core', hostId: target.hostId, event: {
      type: 'agent-timeline', agentSessionId: target.id, sourceHostId: target.hostId, revision, mutation,
      stream: { epoch: 'clock-timeline', revision, sequence: revision, origin: 'beginning', gaps: [] },
      position: { id: item.id, firstSequence: revision, sequence: revision, revision: conversationRevision(normalized!) },
      evidence: { source: 'native-hook', observedAt: Date.now(), run: target.control.run }
    } })
  })
}

it.each([1, 64, 256])('keeps the window clock off %i unrelated rows after a committed timeline update', async count => {
  const now = Date.now(), target = activeAgent('clock-target', now)
  let rows = 0, statuses = 0
  const peers = Array.from({ length: count }, (_, index) => {
    const peer = agent(`neighbor-${index}`, 'running')
    return { ...peer, get kind() { rows++; return peer.kind }, get status() { statuses++; return peer.status } }
  })
  await act(async () => root.render(<OriginalStatusOwner />))
  await act(async () => useAppStore.setState({ sessions: [...peers, target], timelines: {} }))
  const delay = agentActivityRemainingMs(observeAgentSession(target, now), now)
  // Establish the real event routing index before measuring subsequent clock publications.
  await appendClockTimeline(target, 1)
  expect(rows).toBeGreaterThanOrEqual(count)
  expect(statuses).toBeGreaterThanOrEqual(count)
  rows = statuses = 0
  for (let revision = 2; revision <= 5; revision++) await appendClockTimeline(target, revision)
  const latest = useAppStore.getState()
  expect(latest.timelines[target.id]?.revision).toBe(5)
  expect(latest.sessions[count]?.updatedAt).toBe(now + 5)
  expect({ rows, statuses }).toEqual({ rows: 0, statuses: 0 })
  await act(async () => vi.advanceTimersByTime(delay - 5))
  expect(useAppStore.getState().sessions[count]).not.toBe(latest.sessions[count])
  expect(useAppStore.getState().sessions[count]).toEqual(latest.sessions[count])
})

it('reschedules working evidence without native activity and preserves waiting and failure across former deadlines', async () => {
  const target = agent('status-only', 'working')
  const ttl = msUntilSemanticStatusStale(target.status, Date.now())
  expect(ttl).toBeGreaterThan(10)
  await act(async () => useAppStore.setState({ sessions: [target], timelines: {} }))
  await act(async () => root.render(<OriginalStatusOwner />))
  const current = () => useAppStore.getState().sessions[0]!.status
  const advance = async (ms: number) => act(async () => { vi.advanceTimersByTime(ms) })
  const observe = async (state: 'working' | 'error' | 'waiting') => {
    await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: target.hostId, event: {
      type: 'agent-status', agentSessionId: target.id, state,
      evidence: { source: 'native-hook', observedAt: Date.now(), run: target.control.run }
    } }))
    expect(current().state).toBe(state)
  }
  await appendClockTimeline(target, 1)
  await advance(ttl - 2)
  await observe('working')
  await advance(1)
  expect(current().state).toBe('working')
  await advance(ttl - 1)
  expect(current().state).toBe('running')
  for (const state of ['waiting', 'error'] as const) {
    await observe('working')
    await advance(1)
    await observe(state)
    const retained = current()
    await advance(ttl)
    expect(current()).toBe(retained)
  }
})

it('keeps the native activity deadline across accepted timeline updates with no new activity evidence', async () => {
  const now = Date.now()
  const target = activeAgent('clock-target', now)
  const neighbors = Array.from({ length: 64 }, (_, index) => agent(`neighbor-${index}`, 'running'))
  await act(async () => useAppStore.setState({ sessions: [target, ...neighbors], timelines: {} }))
  const schedule = vi.spyOn(window, 'setTimeout')
  const delay = agentActivityRemainingMs(observeAgentSession(target, now), now)
  expect(delay).toBeGreaterThan(100)
  await act(async () => root.render(<><OriginalStatusOwner /><SurfaceSwitch /></>))
  expect(schedule.mock.calls.filter(([, wait]) => wait === delay)).toHaveLength(1)
  schedule.mockClear()

  for (let revision = 1; revision <= 32; revision++) {
    await appendClockTimeline(target, revision)
  }
  const latest = useAppStore.getState()
  expect(latest.sessions[0]?.updatedAt).toBe(now + 32)
  expect(latest.timelines[target.id]?.items).toHaveLength(32)
  expect(schedule.mock.calls.filter(([, wait]) => Number(wait) >= delay - 32)).toHaveLength(0)
  expect(focus().querySelector('[data-focus-count="working"]')?.textContent).toBe('1')

  await act(async () => vi.advanceTimersByTime(delay - 32))
  const expired = useAppStore.getState()
  expect(focus().querySelector('[data-focus-count="working"]')).toBeNull()
  expect(expired.sessions[0]).not.toBe(latest.sessions[0])
  expect(expired.sessions[0]).toEqual(latest.sessions[0])
  expect(expired.timelines).toBe(latest.timelines)
  neighbors.forEach((neighbor, index) => expect(expired.sessions[index + 1]).toBe(neighbor))
})

it('expires successive native activities with the same original evidence references', async () => {
  const now = Date.now(), offset = 30
  const first = activeAgent('first-expiry', now - offset)
  const second = activeAgent('second-expiry', now)
  await act(async () => useAppStore.setState({ sessions: [first, second], timelines: {} }))
  await act(async () => root.render(<><OriginalStatusOwner /><SurfaceSwitch /></>))
  const delay = agentActivityRemainingMs(observeAgentSession(first, now), now)
  expect(delay).toBeGreaterThan(0)
  expect(focus().querySelector('[data-focus-count="working"]')?.textContent).toBe('2')
  await act(async () => vi.advanceTimersByTime(delay))
  expect(focus().querySelector('[data-focus-count="working"]')?.textContent).toBe('1')
  expect(useAppStore.getState().sessions[1]).toBe(second)
  await act(async () => vi.advanceTimersByTime(offset))
  expect(focus().querySelector('[data-focus-count="working"]')).toBeNull()
})

it('expires every due native activity when a window timer wakes after both deadlines', async () => {
  const now = Date.now(), offset = 30
  const first = activeAgent('first-expiry', now - offset)
  const second = activeAgent('second-expiry', now)
  await act(async () => useAppStore.setState({ sessions: [first, second], timelines: {} }))
  const schedule = vi.spyOn(window, 'setTimeout')
  await act(async () => root.render(<><OriginalStatusOwner /><SurfaceSwitch /></>))
  const delay = agentActivityRemainingMs(observeAgentSession(first, now), now)
  const wake = schedule.mock.calls.find(([, wait]) => wait === delay)?.[0]
  expect(wake).toBeTypeOf('function')
  expect(focus().querySelector('[data-focus-count="working"]')?.textContent).toBe('2')

  await act(async () => {
    vi.setSystemTime(now + delay + offset)
    if (typeof wake === 'function') wake()
  })
  expect(focus().querySelector('[data-focus-count="working"]')).toBeNull()
  const [expiredFirst, expiredSecond] = useAppStore.getState().sessions
  expect(expiredFirst).not.toBe(first)
  expect(expiredFirst).toEqual(first)
  expect(expiredSecond).not.toBe(second)
  expect(expiredSecond).toEqual(second)
})

it.each(['one row', 'a new roster'])('expires native activity after replacing %s without changing facts or polling after expiry', async replacement => {
  const neighbor = agent('unchanged-neighbor', 'running'), observedAt = Date.now()
  const session = activeAgent('native-current', observedAt)
  await act(async () => useAppStore.setState({ sessions: [session, neighbor], timelines: {} }))
  await act(async () => root.render(<Profiler id="navigation" onRender={commits}><OriginalStatusOwner /><SurfaceSwitch /></Profiler>))
  await act(async () => focus().focus())
  expect(focus().querySelector('[data-focus-count="working"]')?.textContent).toBe('1')
  const delay = agentActivityRemainingMs(observeAgentSession(session, observedAt), observedAt); expect(delay).toBeGreaterThan(0)
  await act(async () => vi.advanceTimersByTime(delay - 1)); expect(focus().querySelector('[data-focus-count="working"]')).not.toBeNull()
  const newer = { ...session, currentActivity: { ...session.currentActivity, sequence: 2, observedAt: Date.now() } }
  await act(async () => useAppStore.setState(({ sessions }) => ({
    sessions: replacement === 'one row' ? replaceSessionPresentation(sessions, session, newer) : [newer, neighbor]
  })))
  await act(async () => vi.advanceTimersByTime(2)); expect(focus().querySelector('[data-focus-count="working"]')).not.toBeNull()
  const remaining = agentActivityRemainingMs(observeAgentSession(newer, Date.now()), Date.now())
  await act(async () => vi.advanceTimersByTime(remaining))
  expect(focus().querySelector('[data-focus-count="working"]')).toBeNull()
  expect(preview()?.querySelector('[data-preview-session="native-current"] [data-semantic-icon="status.activity-unknown"]')).not.toBeNull()
  expect(useAppStore.getState().sessions[0]).not.toBe(newer); expect(useAppStore.getState().sessions[0]!.status).toBe(newer.status)
  const refreshed = useAppStore.getState().sessions[0]!
  expect(refreshed.kind === 'agent' && refreshed.currentActivity).toBe(newer.currentActivity); expect(refreshed.control).toBe(newer.control)
  expect(useAppStore.getState().sessions[1]).toBe(neighbor)
  expect(nextAgentStatusDecayDelayMs(useAppStore.getState().sessions, Date.now())).toBeNull()
  const rendered = commits.mock.calls.length; await act(async () => vi.advanceTimersByTime(delay * 2)); expect(commits.mock.calls.length).toBe(rendered)
})
