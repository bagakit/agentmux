import { fixtureIso as _hygiene_fixtureIso, fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import type { SessionSnapshot, AgentTimelineItem } from '../src/shared/contracts.js'
import { api } from '../src/renderer/src/lib/api'
import { agentCardConversationFixture } from './helpers/agent-card-conversation-fixture'
import { waitForConversation } from './helpers/wait-for-conversation'
import { RecentFocusTimeline } from '../src/renderer/src/components/RecentFocusTimeline.js'
import { restorePersistedUiState, useAppStore } from '../src/renderer/src/store'
import { focusExecution, restoreAgentFocus, EMPTY_AGENT_FOCUS, executionFocusHistory, type AgentFocusHistoryEntry } from '../src/renderer/src/lib/agent-focus'
import { HOUR_MS, localDateTime } from '../src/renderer/src/lib/focus-time-window'

const NOW = new Date(_hygiene_fixtureIso(23716800000, "second")).getTime()
const baseline = useAppStore.getState()
function agent(id: string): SessionSnapshot {
  return { id, kind: 'agent', providerId: 'codex', executorId: 'codex', hostId: 'local', workspacePath: _hygiene_fixturePath("repo"), label: id,
    createdAt: 1, updatedAt: 1, processState: 'running', latestOutputBytes: 0,
    status: { state: 'working', source: 'run-process', observedAt: 1 },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'respond', providerResume: true, replyCorrelation: 'none' },
    control: { kind: 'agent', hostId: 'local', agentSessionId: id, run: { runId: id } } } as SessionSnapshot
}
function message(id: string, session = 'one', createdAt = NOW - HOUR_MS, kind: AgentTimelineItem['kind'] = 'user_message'): AgentTimelineItem {
  return { id, agentSessionId: session, kind, source: 'user', status: 'complete', createdAt, updatedAt: Math.max(NOW, createdAt), title: 'User prompt', content: `Original message ${id}` }
}

describe('Recent Focus timeline', () => {
  let root: Root, container: HTMLDivElement
  const contexts = () => createFocusProjectionSelector()({ sessions: [agent('one'), agent('two')], config: null, timelines: {}, agentNames: {}, scratchTopicSnapshots: {} }).contexts
  // Visits retain the Host/project they were observed in; only matching identities share a current track.
  const visit = (sessionId: string, focusedAt: number) => ({ sessionId, focusedAt, identity: { name: sessionId, kind: 'agent' as const, providerId: 'codex', hostId: 'local', workspacePath: _hygiene_fixturePath("repo") } })
  const render = (onSelect = vi.fn(), entries: AgentFocusHistoryEntry[] = [visit('one', NOW - 2 * HOUR_MS), visit('two', NOW - HOUR_MS / 2)], currentSessionId = 'two') => act(async () => { const current = contexts(); root.render(createElement(RecentFocusTimeline, { entries, currentSessionId, currentContext: current.find(context => context.id === currentSessionId) ?? null, contexts: current, onSelect })) })
  const click = (label: string) => act(async () => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click())
  const range = () => [Number(container.querySelector<HTMLElement>('.recent-focus')!.dataset.windowStart), Number(container.querySelector<HTMLElement>('.recent-focus')!.dataset.windowEnd)]
  const changeDate = (timestamp: number) => act(async () => { const input = container.querySelector<HTMLInputElement>('[aria-label="Focus history date and time"]')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, localDateTime(timestamp)); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })) })
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); container = document.createElement('div'); document.body.append(container); root = createRoot(container); useAppStore.setState({ timelines: {} }) })
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); useAppStore.setState(baseline, true); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('renders source-derived tracks on the default past3h/future1h window, with true Now at 75%', async () => {
    const onSelect = vi.fn(); await render(onSelect)
    expect(range()).toEqual([NOW - 3 * HOUR_MS, NOW + HOUR_MS])
    expect(container.querySelectorAll('.recent-focus__track').length).toBe(2)
    expect(container.querySelector('[data-focus-timeline-id="two"] .recent-focus__segment')?.getAttribute('aria-current')).toBe('true')
    expect([...container.querySelectorAll<HTMLElement>('.recent-focus__playhead')].map(line => line.style.left)).toEqual(['75%', '75%', '75%'])
    expect(container.querySelector<HTMLButtonElement>('[data-focus-timeline-id="one"] .recent-focus__segment')!.style.width).toBe('37.5%')
    await act(async () => container.querySelector<HTMLButtonElement>('[data-focus-timeline-id="one"] .recent-focus__segment')!.click()); expect(onSelect).toHaveBeenCalledWith('one')
  })

  it('shows actual elapsed work independently of the visible left edge and never invents a start', async () => {
    const current = contexts().map(context => ({ ...context, state: 'working' as const, activitySemantic: 'active' as const,
      workingEnteredAt: context.id === 'one' ? NOW - 5 * HOUR_MS : null }))
    await act(async () => root.render(createElement(RecentFocusTimeline, {
      contexts: current, currentSessionId: 'one', currentContext: current[0]!, entries: [], onSelect: vi.fn()
    })))
    const bands = container.querySelectorAll<HTMLElement>('.recent-focus__working')
    expect(bands).toHaveLength(1)
    expect(bands[0]!.style.left).toBe('0%')
    expect(bands[0]!.querySelector('b')?.textContent).toBe('5h00m00s')
    expect(bands[0]!.textContent).toContain('Now')
    expect(container.querySelector('[data-focus-timeline-id="two"] .recent-focus__working')).toBeNull()
  })

  it('restores the chosen historical window and follows the new clock only after returning to Now', async () => {
    const config = await api.config.get()
    const reopen = async (now: number) => {
      await act(async () => root.unmount())
      const saved = useAppStore.persist.getOptions().partialize!(useAppStore.getState())
      vi.setSystemTime(now)
      useAppStore.setState({ focusTimelineWindow: baseline.focusTimelineWindow })
      useAppStore.setState(restorePersistedUiState(config, JSON.parse(JSON.stringify(saved))))
      root = createRoot(container)
      await render()
    }
    const old = NOW - 7 * 24 * HOUR_MS
    await render()
    await act(async () => {
      const select = container.querySelector<HTMLSelectElement>('[aria-label="Focus window size"]')!
      select.value = '12'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await changeDate(old)
    await reopen(NOW + HOUR_MS)
    expect(range()).toEqual([old - 9 * HOUR_MS, old + 3 * HOUR_MS])
    await click('Return to current focus window')
    await reopen(NOW + 2 * HOUR_MS)
    expect(range()).toEqual([NOW - 7 * HOUR_MS, NOW + 5 * HOUR_MS])
    expect(restorePersistedUiState(config, { workbenchSpaceSelection: null, focusTimelineWindow: { hours: 99, anchor: Infinity } }).focusTimelineWindow).toEqual({ hours: 4, anchor: null })
  })

  it('commits a pan once on settle, lets Now cancel a pending pan, and never persists live ticks', async () => {
    const save = vi.spyOn(useAppStore.getState(), 'setFocusTimelineWindow')
    await render()
    const scale = container.querySelector<HTMLElement>('.recent-focus__time-scale')!
    vi.spyOn(scale, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 24))
    const pan = () => act(async () => {
      for (let i = 0; i < 20; i++) scale.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: -10 }))
    })
    await pan()
    expect(range()).toEqual([NOW - 4 * HOUR_MS, NOW])
    expect(save).not.toHaveBeenCalled()
    await act(async () => vi.advanceTimersByTime(200))
    expect(save.mock.calls).toEqual([[{ hours: 4, anchor: NOW - HOUR_MS }]])
    await pan()
    await click('Return to current focus window')
    await act(async () => vi.advanceTimersByTime(60_000))
    expect(save).toHaveBeenCalledTimes(2)
    expect(useAppStore.getState().focusTimelineWindow).toEqual({ hours: 4, anchor: null })
    expect(range()[0]).toBeGreaterThan(NOW - 3 * HOUR_MS)
  })

  it('compares the same clock position across lanes without selecting a Context', async () => {
    const onSelect = vi.fn()
    await render(onSelect)
    const viewport = container.querySelector<HTMLElement>('.recent-focus__viewport')!
    const scale = container.querySelector<HTMLElement>('.recent-focus__time-scale')!
    const guide = scale.querySelector<HTMLElement>('.timeline-guide')!
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 512, 180))
    vi.spyOn(scale, 'getBoundingClientRect').mockReturnValue(new DOMRect(112, 0, 400, 18))
    const lane = container.querySelector<HTMLElement>('.recent-focus__lane')!
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => window.setTimeout(() => callback(performance.now()), 1))
    const near = scale.querySelector<HTMLElement>('[data-tick-at] time')!
    vi.spyOn(near, 'getBoundingClientRect').mockReturnValue(new DOMRect(250, 0, 36, 14))
    const enter = async (clientX: number) => act(async () => {
      lane.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX }))
      await vi.advanceTimersByTimeAsync(20)
    })
    await enter(312)
    expect(guide.hidden).toBe(false)
    expect(guide.style.left).toBe('50%')
    expect(near.style.opacity).toBe('0')
    expect(guide.dataset.clock).toBe(new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(NOW - HOUR_MS))
    await enter(50)
    expect(near.style.opacity).toBe('')
    expect(guide.hidden).toBe(true)
    const visit = container.querySelector<HTMLButtonElement>('[data-focus-timeline-id="one"] .recent-focus__segment')!
    await act(async () => { visit.focus(); await vi.advanceTimersByTimeAsync(20) })
    expect(guide.style.left).toBe('25%')
    expect(guide.hidden).toBe(false)
    await click('Previous focus window')
    expect(guide.hidden).toBe(true)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('queries arbitrary history, moves/resizes windows, holds the query through clock ticks and returns to Now', async () => {
    const onSelect = vi.fn(), old = NOW - 7 * 24 * HOUR_MS; await render(onSelect, [{ sessionId: 'one', focusedAt: old - HOUR_MS }, { sessionId: 'two', focusedAt: old }])
    expect(container.querySelectorAll('.recent-focus__track')).toHaveLength(2)
    expect(container.querySelectorAll('.recent-focus__segment')).toHaveLength(0)
    expect(container.querySelectorAll('[data-run-state="running"]')).toHaveLength(2)
    await changeDate(old); expect(range()).toEqual([old - 3 * HOUR_MS, old + HOUR_MS]); expect(container.querySelectorAll('.recent-focus__track')).toHaveLength(2)
    expect(container.querySelector('.recent-focus__playhead')).toBeNull()
    await click('Previous focus window'); expect(range()).toEqual([old - 7 * HOUR_MS, old - 3 * HOUR_MS])
    await click('Next focus window'); expect(range()).toEqual([old - 3 * HOUR_MS, old + HOUR_MS])
    await act(async () => { const select = container.querySelector<HTMLSelectElement>('[aria-label="Focus window size"]')!; select.value = '24'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(range()).toEqual([old - 18 * HOUR_MS, old + 6 * HOUR_MS])
    await act(async () => vi.advanceTimersByTime(60_000)); expect(range()).toEqual([old - 18 * HOUR_MS, old + 6 * HOUR_MS]); expect(onSelect).not.toHaveBeenCalled()
    await click('Return to current focus window'); expect(range()).toEqual([NOW + 60_000 - 18 * HOUR_MS, NOW + 60_000 + 6 * HOUR_MS])
    expect(container.querySelector('[aria-label="Focus window size"]')!.textContent).toBe('30m1h2h4h6h8h12h18h24h1.5d2d')
  })

  it('places original messages at creation, previews without selection and selects the exact recipient on click', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const source = (id: string) => ({ providerId: 'codex', nativeSessionId: 'native-' + id })
    vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
    vi.spyOn(api.sessions, 'historyPage').mockImplementation(async ({ agentSessionId }) => ({
      agentSessionId, source: source(agentSessionId), items: [], nextCursor: null
    }))
    useAppStore.setState({ sessions: [agent('one'), agent('two')], timelines: { one: { agentSessionId: 'one', revision: 1, items: [message('first'), message('reply', 'one', NOW - HOUR_MS, 'assistant_message'), message('old', 'one', NOW - 4 * HOUR_MS), message('future', 'one', NOW + HOUR_MS / 2)] }, two: { agentSessionId: 'two', revision: 1, items: [message('second', 'two', NOW - HOUR_MS / 2)] } } })
    await agentCardConversationFixture(control => source(control.agentSessionId))
    const onSelect = vi.fn()
    // The timeline only reads the chosen Context. Switch after the original
    // frame arrives to exercise the retained and live projections together.
    await render(onSelect, [], 'one')
    await waitForConversation(() => expect(container.querySelector('[data-message-raw-id="first"]')).not.toBeNull())
    await render(onSelect, [], 'two')
    await waitForConversation(() => expect(container.querySelector('[data-message-raw-id="second"]')).not.toBeNull())
    const markers = [...container.querySelectorAll<HTMLButtonElement>('.recent-focus__message')]
    expect(markers.map(marker => [marker.dataset.messageRawId, marker.closest<HTMLElement>('.recent-focus__track')!.dataset.focusTimelineId, marker.style.left])).toEqual([['first', 'one', '50%'], ['reply', 'one', '50%'], ['second', 'two', '62.5%']])
    expect(container.querySelector('[data-focus-timeline-id="two"] [data-band="messages"]')?.getAttribute('d')).toContain('M62.5 ')
    await act(async () => markers[0]!.focus())
    expect(onSelect).not.toHaveBeenCalled()
    await act(async () => markers[0]!.click())
    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Message"]')
    expect(dialog).not.toBeNull()
    expect(container.contains(dialog)).toBe(false)
    expect(dialog!.textContent).toContain('Original message first'); expect(onSelect.mock.calls).toEqual([['one']])
    onSelect.mockClear()
    const returnButton = [...dialog!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Return to Context')
    expect(returnButton).toBeDefined()
    await act(async () => returnButton!.click()); expect(onSelect).toHaveBeenCalledWith('one'); expect(document.querySelector('[role="dialog"][aria-label="Message"]')).toBeNull()
    const before = markers[2]
    await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, unrelated: { agentSessionId: 'unrelated', revision: 1, items: [message('unrelated', 'unrelated')] } } })))
    expect(container.querySelector('[data-message-raw-id="second"]')).toBe(before)
    expect(container.querySelector('.recent-focus__range')!.getAttribute('title')).toContain('retained')
  })

  it('keeps revisits in the single durable event sequence through save/restore while MRU is unique', async () => {
    let focus = focusExecution(EMPTY_AGENT_FOCUS, 'one', NOW - 2 * HOUR_MS)
    focus = focusExecution(focus, 'two', NOW - HOUR_MS); focus = focusExecution(focus, 'one', NOW)
    useAppStore.setState({ agentFocus: focus }); const saved = useAppStore.persist.getOptions().partialize!(useAppStore.getState())
    const restored = restoreAgentFocus(saved.agentFocus)
    expect(restored).toEqual(focus); expect(executionFocusHistory(restored)).toEqual([{ sessionId: 'one', focusedAt: NOW }, { sessionId: 'two', focusedAt: NOW - HOUR_MS }])
    await render(vi.fn(), restored.execution.history)
    expect([...container.querySelectorAll<HTMLElement>('[data-focus-timeline-id="one"] .recent-focus__segment')].map(node => node.dataset.focusedAt)).toEqual([String(NOW - 2 * HOUR_MS), String(NOW)])
  })
})
