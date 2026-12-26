import { observeRulerWidth } from './helpers/focus-ruler-width'
import { fixtureIso as _hygiene_fixtureIso, fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { projectConversationRecords } from '@agentmux/core/conversation'
import * as markdown from '@agentmux/client-ui/agent-markdown'
import { focusClipDetails } from '../src/renderer/src/lib/focus-timeline-event-facts'
import { createFocusTimeFormatters } from '../src/renderer/src/lib/focus-timeline-ruler'
import { focusClipCues, matchFocusClipCues, focusClipStory, focusMessageCues, type FocusClipCue } from '../src/renderer/src/lib/focus-work-clips'
import { launcherResumeRows } from '../src/renderer/src/lib/launcher-resume'
import { focusConversationReading, launcherTimelineRecap } from '@agentmux/client-ui/conversation-recap'
import { compactCapturedTimeline, timelineSummaryItems } from '../src/renderer/src/lib/captured-timeline-presentation'
import { createFocusClipSelector, createFocusProjectionSelector, focusTimelineReadingFacts } from '../src/renderer/src/lib/focus-context'
import type { SessionSnapshot, AgentTimelineItem } from '../src/shared/contracts.js'
import { api } from '../src/renderer/src/lib/api'
import { agentCardConversationFixture } from './helpers/agent-card-conversation-fixture'
import { waitForConversation } from './helpers/wait-for-conversation'
import { RecentFocusTimeline } from '../src/renderer/src/components/RecentFocusTimeline.js'
import { restorePersistedUiState, useAppStore } from '../src/renderer/src/store'
import { focusExecution, restoreAgentFocus, EMPTY_AGENT_FOCUS, executionFocusHistory, type AgentFocusHistoryEntry } from '../src/renderer/src/lib/agent-focus'
import { timeAtPosition, timePosition } from '../src/renderer/src/lib/timeline-scale'
import { focusIntervalWindow, focusTimeWindow, HOUR_MS, localDateTime } from '../src/renderer/src/lib/focus-time-window'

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
    expect(bands[0]!.textContent).toBe('Working')
    expect(bands[0]!.querySelector('time')).toBeNull()
    await act(async () => (bands[0] as HTMLButtonElement).focus())
    const reading = document.getElementById(bands[0]!.getAttribute('aria-describedby')!)!
    expect(reading.querySelector('.recent-focus__event-kind strong')?.textContent).toBe('5h00m00s')
    expect(reading.querySelector('.recent-focus__event-time')?.textContent).toContain('Now')
    expect(container.querySelector('[data-focus-timeline-id="two"] .recent-focus__working')).toBeNull()
  })

  const ago = (hours: number) => NOW - HOUR_MS * hours
  const activity = (id: string, hours: number, state: 'working' | 'done', previousObservationId?: string): AgentTimelineItem => ({
    ...message(id, 'one', ago(hours), 'lifecycle'), source: 'acp', updatedAt: ago(hours),
    activityState: { run: { runId: 'one' }, state, stateEnteredAt: ago(hours), ...(previousObservationId ? { previousObservationId } : {}) }
  })

  it('shows the latest eligible reply snapshot in its own compact interval without inventing dialogue', async () => {
    const snapshot = (id: string, at: number): AgentTimelineItem => ({
      ...message(id, 'one', at, 'assistant_message'), source: 'native-hook', updatedAt: at
    })
    const end = ago(.5)
    const items: AgentTimelineItem[] = [
      activity('start', 1, 'working'), snapshot('earlier', end - 769), snapshot('snapshot', end - 134),
      { ...snapshot('hidden', end - 130), contentEligibility: 'private' },
      { ...snapshot('unknown', end - 125), contentEligibility: 'unconfirmed' },
      { ...snapshot('partial', end - 120), status: 'streaming' },
      { ...snapshot('interrupted', end - 110), turnOutcome: { status: 'interrupted' } },
      { ...snapshot('failed', end - 100), turnOutcome: { status: 'failed',
        failure: { code: 'TIMEOUT', message: 'Timed out', recovery: 'Retry', nativeTurnId: 'failed-turn' } } },
      snapshot('boundary', end), activity('done', .5, 'done', 'start')
    ]
    const timeline = { agentSessionId: 'one', revision: 1, items }
    const compact = compactCapturedTimeline(timeline, _hygiene_fixturePath("repo"))
    useAppStore.setState({ sessions: [agent('one'), agent('two')], timelines: { one: compact } })
    await render()
    const clip = container.querySelector<HTMLButtonElement>('.recent-focus__working')!
    expect(clip.textContent).toBe('Original message snapshot')
    expect(clip.getAttribute('aria-label')).toContain('Reply snapshot (author unknown)')
    await act(async () => clip.focus())
    const preview = document.getElementById(clip.getAttribute('aria-describedby')!)!
    expect(preview.textContent).toContain('Author unknown')
    expect(preview.textContent).toContain('Original message snapshot')
    expect(preview.querySelector('[data-cue-source]')).toBeNull()
    const frames = vi.fn(() => [])
    const records = projectConversationRecords({ agentSessionId: 'one', timeline })
    const cues = focusClipCues(records, 'one', frames)
    expect(frames).not.toHaveBeenCalled()
    expect(cues.map(cue => cue.text)).toEqual(['earlier', 'snapshot', 'boundary'].map(id => 'Original message ' + id))
    expect(focusMessageCues(cues).size).toBe(0)
    const span = { startAt: ago(1), endAt: end, end: 'state-change' as const, run: { runId: 'one' } }
    const story = matchFocusClipCues([span], cues, NOW).get(span)!
    expect(story.text).toBe(clip.textContent)
    expect(story.dialogue).toEqual([])
    expect(story.counts.Reply).toBe(0)
    for (const source of ['Query', 'Reply'] as const) {
      const spoken = { ...cues[0]!, source, text: 'Attributed' }
      expect(focusClipStory([spoken, ...cues])?.text).toBe(spoken.text)
    }
  })

  it.each([4, 198])('keeps %i unrelated tool bodies out of clip projection during updates', count => {
    let reads = 0
    const tools = Array.from({ length: count }, (_, i) => ({
      ...message('step' + i, 'one', NOW - count + i, 'tool_call'),
      get content() { reads++; return 'tool output' }
    }))
    const select = createFocusClipSelector()
    const prompt = { ...message('real'), authorHuman: true as const }
    const timeline = { agentSessionId: 'one', items: [prompt, ...tools], revision: 1 }
    const before = select(timeline)
    expect(before.cues[0]?.text).toBe(prompt.content)
    expect(select({ ...timeline, revision: 2, items: [prompt, ...tools.slice(1)] })).toBe(before)
    const changed = select({ ...timeline, revision: 3, items: [{ ...prompt, content: 'Revised' }, ...tools] })
    expect(changed.cues[0]?.text).toBe('Revised')
    expect(reads).toBe(0)
  })

  it('typesets bounded Markdown in a clip and its preview without adding actions or parsing on each zoom', async () => {
    const content = '**Performance 这次确实重做了。** 之前优化 `A_B`。\n\n[查看细节](https://example.org/review) 与 ~~旧结论~~'
    expect(markdown.looksLikeMarkdown('*这次确实重做了*。')).toBe(true)
    const items: AgentTimelineItem[] = [activity('start', 1, 'working'),
      { ...message('recap', 'one', ago(.75), 'assistant_message'), source: 'native-hook', authorAgentSessionId: 'one', updatedAt: ago(.75), content },
      activity('done', .5, 'done', 'start')]
    useAppStore.setState({ sessions: [agent('one'), agent('two')], timelines: { one: { agentSessionId: 'one', revision: 1, items } } })
    const parse = vi.spyOn(markdown, 'parseAgentMarkdown')
    const onSelect = vi.fn()
    try {
      await render(onSelect)
      const clip = container.querySelector<HTMLButtonElement>('.recent-focus__working')!
      expect(clip.querySelector('strong')?.textContent).toBe('Performance 这次确实重做了。')
      expect(clip.querySelector('code')?.textContent).toBe('A_B')
      expect(clip.querySelector('del')?.textContent).toBe('旧结论')
      expect(clip.querySelector('a, button, img, [tabindex]')).toBeNull()
      expect(clip.textContent).toContain('查看细节')
      expect(clip.getAttribute('aria-label')).toContain('Performance 这次确实重做了。 之前优化 A_B。')
      expect(clip.textContent).not.toMatch(/\*\*|https:|`/)
      const before = parse.mock.calls.filter(([value]) => value === content).length
      expect(before).toBe(1)
      await click('Zoom in Focus timeline')
      await click('Zoom out Focus timeline')
      expect(parse.mock.calls.filter(([value]) => value === content)).toHaveLength(before)
      await act(async () => clip.focus())
      const reading = document.getElementById(clip.getAttribute('aria-describedby')!)!
      expect(reading.querySelector('.recent-focus__event-excerpt strong')?.textContent).toBe('Performance 这次确实重做了。')
      await act(async () => clip.click())
      expect(onSelect).toHaveBeenCalledWith('one')
      expect(items[1]!.content).toBe(content)
    } finally { parse.mockRestore() }
  })

  it('uses only the recorded identity for silent clips and preserves work addresses and focus visits', async () => {
    const items: AgentTimelineItem[] = [
      activity('start', 2.75, 'working'),
      { ...message('setup', 'one', ago(2.6)), authorHuman: true },
      { ...message('recap', 'one', ago(2.25), 'assistant_message'), source: 'native-hook', authorAgentSessionId: 'one', updatedAt: ago(2.25) },
      activity('done', 1.75, 'done', 'start'),
      activity('silent', 1.5, 'working', 'done'), activity('stop', .75, 'done', 'silent')
    ]
    useAppStore.setState({ sessions: [agent('one'), agent('two')], timelines: { one: { agentSessionId: 'one', revision: 1, items } } })
    const onSelect = vi.fn()
    await render(onSelect)
    const row = container.querySelector<HTMLElement>('[data-focus-timeline-id="one"]')!
    const clips = [...row.querySelectorAll<HTMLButtonElement>('.recent-focus__working')]
    expect(clips).toHaveLength(2)
    const { dateClock } = createFocusTimeFormatters('system')
    expect(clips[0]!.getAttribute('aria-label')).toContain('Reply during this interval, Original message recap')
    expect(clips[1]!.getAttribute('aria-label')).toContain(`started ${dateClock(ago(1.5))}, through ${dateClock(ago(.75))}`)
    expect(row.querySelector('.recent-focus__segment')?.getAttribute('aria-label')).toContain(`focused at ${dateClock(ago(2))}`)
    expect(clips.map(clip => clip.textContent)).toEqual(['Original message recap', 'one'])
    expect(clips[1]!.dataset.clipSource).toBeUndefined()
    expect(clips[1]!.getAttribute('aria-label')).toContain('recorded Context one')
    expect(clips[1]!.getAttribute('aria-label')).not.toContain('Original message recap')
    for (const clip of clips) expect(clip.querySelector('svg, [data-semantic-icon], time')).toBeNull()
    await act(async () => clips[1]!.click())
    expect(onSelect).toHaveBeenCalledWith('one')
  })

  it.each(['history', 'current', 'film'])('adds a distinct earlier prompt only when the reply has room (%s)', async kind => {
    const measure = observeRulerWidth()
    const prompt = 'Check **alignment**'
    const photo = kind === 'film' ? ' @' + _hygiene_fixturePath('film-owner') + '/.agentmux/pasted/layout.png' : ''
    const query = { ...message('request', 'one', ago(.95)), authorHuman: true as const, content: prompt + photo }
    const reply: AgentTimelineItem = { ...message('answer', 'one', ago(.3), 'assistant_message'), updatedAt: ago(.3),
      source: 'native-hook', authorAgentSessionId: 'one', content: 'Verified `spacing`' }
    const current = kind === 'current'
    const timeline = (revision: number, request: AgentTimelineItem) => ({ one: { agentSessionId: 'one', revision,
      items: current ? [request, reply] : [activity('start', 1.25, 'working'), request, reply, activity('end', .25, 'done', 'start')] } })
    const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: NOW, stateEnteredAt: ago(1) }
    const session = current ? { ...agent('one'), status, semanticStatus: status } : agent('one')
    useAppStore.setState({ sessions: [session, agent('two')], agentNames: { one: 'Layout' }, timelines: timeline(1, query) })
    const parse = vi.spyOn(markdown, 'parseAgentMarkdown')
    const promptParses = () => parse.mock.calls.filter(([text]) => text === prompt).length
    const onSelect = vi.fn()
    const tracks = contexts().map(context => current && context.id === 'one'
      ? { ...context, state: 'working' as const, activitySemantic: 'active' as const, workingEnteredAt: ago(1) } : context)
    await act(async () => root.render(<RecentFocusTimeline contexts={tracks} entries={[]} currentSessionId="two" onSelect={onSelect} />))
    await act(async () => measure(640))
    const clip = container.querySelector<HTMLButtonElement>('[data-focus-timeline-id="one"] .recent-focus__working')!
    const body = () => clip.querySelector('.recent-focus__clip-body')!
    const cover = clip.querySelector('[data-film-source="Query"]')
    if (photo) expect(cover).not.toBeNull()
    expect(clip.classList.contains('is-current')).toBe(current)
    expect(body().textContent).toBe('Verified spacing')
    expect(promptParses()).toBe(0)
    await act(async () => measure(2000))
    expect(body().querySelector('strong')?.textContent).toBe('alignment')
    expect(body().querySelector('code')?.textContent).toBe('spacing')
    expect(clip.getAttribute('aria-label')).toContain('Query during this interval, Check alignment, Reply during this interval')
    expect(clip.querySelector('a, button, [tabindex]')).toBeNull()
    expect(promptParses()).toBe(1)
    await act(async () => measure(960))
    if (photo) expect(body().textContent).toBe('Verified spacing')
    await act(async () => measure(640))
    expect(body().textContent).toBe('Verified spacing')
    await act(async () => measure(2000))
    expect(body().querySelector('strong')?.textContent).toBe('alignment')
    expect(promptParses()).toBe(1)
    if (photo) expect(clip.querySelector('[data-film-source="Query"]')).toBe(cover)
    await act(async () => useAppStore.setState({ timelines: timeline(2, { ...query, contentEligibility: 'private' }) }))
    expect(body().textContent).toBe('Verified spacing')
    expect(clip.getAttribute('aria-label')).not.toContain('Check alignment')
    await act(async () => clip.click())
    expect(onSelect).toHaveBeenCalledWith('one')
  })

  it('keeps a lone reply when the prompt repeats it or arrived later in the interval', async () => {
    const measure = observeRulerWidth()
    const items: AgentTimelineItem[] = [2.75, 1.5].flatMap((start, i) => [
      activity('start' + i, start, 'working', i ? 'end0' : undefined),
      { ...message('input' + i, 'one', ago(start - (i ? .8 : .1))), authorHuman: true as const, content: i ? 'Next request' : '**Same**' },
      { ...message('reply' + i, 'one', ago(start - .5), 'assistant_message'), source: 'native-hook' as const,
        updatedAt: ago(start - .5), authorAgentSessionId: 'one', content: i ? 'Earlier work' : 'Same' },
      activity('end' + i, start - 1, 'done', 'start' + i)
    ])
    useAppStore.setState({ sessions: [agent('one'), agent('two')], timelines: { one: { agentSessionId: 'one', revision: 1, items } } })
    await render()
    await act(async () => measure(1600))
    const clips = [...container.querySelectorAll<HTMLButtonElement>('.recent-focus__working')]
    expect(clips.map(clip => clip.textContent)).toEqual(['Same', 'Earlier work'])
    await act(async () => clips[1]!.focus())
    expect(document.getElementById(clips[1]!.getAttribute('aria-describedby')!)?.textContent).toContain('Next request')
  })

  it.each([false, true])('retains source and image cues on a 2× ruler without borrowing evidence for silent work (dense=%s)', async dense => {
    const measure = observeRulerWidth()
    const scale = focusTimeWindow(NOW, 4, 2)
    const at = (percent: number) => Math.round(timeAtPosition(percent, scale))
    const hours = (percent: number) => (NOW - at(percent)) / HOUR_MS
    // Four cuts, each 9px wide at 600px, at different parts of the curve.
    const items: AgentTimelineItem[] = (dense ? [15, 17, 19, 21] : [15, 30, 45, 60]).flatMap((start, index) => {
      const mid = at(start + .75)
      const excerpt: AgentTimelineItem = index === 0
        ? { ...message('prompt', 'one', mid), authorHuman: true, content: 'Review **CSS**' }
        : { ...message('reply' + index, 'one', mid, 'assistant_message'), source: 'native-hook',
            authorAgentSessionId: 'one', updatedAt: mid, content: 'Export PNG', ...(index === 2 && { displayHasImage: true as const }) }
      return [
        activity('start' + index, hours(start), 'working', index ? 'stop' + (index - 1) : undefined),
        ...(index < 3 ? [excerpt] : []),
        activity('stop' + index, hours(start + 1.5), 'done', 'start' + index)
      ]
    })
    useAppStore.setState({ timelineScales: { ...baseline.timelineScales, focus: 2 }, sessions: [agent('one'), agent('two')],
      timelines: { one: { agentSessionId: 'one', revision: 1, items } } })
    const onSelect = vi.fn()
    await render(onSelect, [])
    await act(async () => measure(600))
    const clips = [...container.querySelectorAll<HTMLButtonElement>('[data-focus-timeline-id="one"] .recent-focus__working')]
    const marks = () => clips.map(clip => clip.querySelector('[data-semantic-icon]')?.getAttribute('data-semantic-icon'))
    const labels = () => [...container.querySelectorAll('.recent-focus__shared-caption')].map(label => label.textContent)
    expect(labels()).toEqual(dense ? [] : ['Review CSS', 'Export PNG'])
    expect(marks()).toEqual(dense ? ['conversation.outgoing', 'conversation.incoming', 'file.image', undefined] : [undefined, undefined, 'file.image', undefined])
    expect(clips[0]!.getAttribute('aria-label')).toContain('Query during this interval, Review CSS')
    expect(clips[3]!.getAttribute('aria-label')).not.toContain('Export PNG')
    await act(async () => clips[1]!.focus())
    expect(document.getElementById(clips[1]!.getAttribute('aria-describedby')!)?.textContent).toContain('Export PNG')
    await act(async () => measure(1000))
    expect(labels()).toEqual(dense ? [] : ['Review CSS', 'Export PNG'])
    if (dense) expect(clips.slice(0, 3).map(clip => clip.textContent)).toEqual(['CSS', 'PNG', ''])
    expect(marks()).toEqual([undefined, undefined, 'file.image', undefined])
    expect(document.activeElement).toBe(clips[1])
    await act(async () => clips[1]!.click())
    expect(onSelect).toHaveBeenCalledWith('one')
  })

  it('keeps short text and film cues under a marker that fills the upper gap', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const measure = observeRulerWidth()
    const source = (id: string) => ({ providerId: 'codex', nativeSessionId: 'native-' + id })
    vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
    vi.spyOn(api.sessions, 'historyPage').mockImplementation(async ({ agentSessionId }) => ({
      agentSessionId, source: source(agentSessionId), items: [], nextCursor: null
    }))
    const items: AgentTimelineItem[] = [
      activity('a', 2, 'working'),
      { ...message('caption', 'one', ago(1.875)), authorHuman: true, content: 'Review **CSS**' },
      activity('b', 1.75, 'done', 'a'), activity('c', 1, 'working', 'b'),
      { ...message('photo', 'one', ago(.875)), authorHuman: true, content: 'Layout @' + _hygiene_fixturePath('film-owner') + '/.agentmux/pasted/layout.png' },
      activity('d', .75, 'done', 'c')
    ]
    useAppStore.setState({ sessions: [agent('one')], timelines: { one: { agentSessionId: 'one', revision: 1, items } } })
    await agentCardConversationFixture(control => source(control.agentSessionId))
    await render(vi.fn(), [], 'one')
    await waitForConversation(() => expect(container.querySelector('[data-message-raw-id="photo"]')).not.toBeNull())
    // Each 25px cut has a centered 20px message control.
    await act(async () => measure(400))
    const [caption, film] = [...container.querySelectorAll<HTMLButtonElement>('.recent-focus__working')]
    expect(container.querySelector('.recent-focus__shared-caption')?.textContent).toBe('Review CSS')
    expect(caption!.getAttribute('aria-label')).toContain('Review CSS')
    expect(film!.querySelector('.recent-focus__clip-mark [data-semantic-icon="file.image"]')).not.toBeNull()
    expect(film!.querySelector('.timeline-film-strip')).not.toBeNull()
    expect(container.querySelector('[data-message-raw-id="caption"]')).not.toBeNull()
    await act(async () => film!.focus())
    expect(document.getElementById(film!.getAttribute('aria-describedby')!)?.querySelector('.timeline-film-screen')).not.toBeNull()
    await act(async () => measure(1600))
    expect(caption!.textContent).toBe('Review CSS')
    expect(film!.querySelector('.recent-focus__clip-mark')).toBeNull()
    expect(document.activeElement).toBe(film)
  })

  it.each(['**Build failed**', 'Has the new build failed yet?'])('uses clear space under a message without moving its short work target (%s)', async content => {
    const plain = content.replaceAll('*', '')
    const parse = vi.spyOn(markdown, 'parseAgentMarkdown')
    const measure = observeRulerWidth()
    const at = ago(1.4)
    const items = [
      activity('cut', 1.5, 'working'),
      { ...message('result', 'one', at, 'assistant_message'), updatedAt: at, authorAgentSessionId: 'one',
        content, source: 'native-hook' as const },
      activity('done', 1.3, 'done', 'cut')
    ]
    useAppStore.setState({ sessions: [agent('one')], timelines: { one: { agentSessionId: 'one', revision: 1, items } } })
    await render(vi.fn())
    await act(async () => measure(300))
    const row = container.querySelector<HTMLElement>('[data-focus-timeline-id="one"]')!
    const clip = row.querySelector<HTMLButtonElement>('.recent-focus__working')!
    const label = () => row.querySelector<HTMLElement>('.recent-focus__shared-caption')
    const visible = label()!
    expect(visible?.textContent).toBe(plain)
    if (content.endsWith('?')) expect(visible.querySelector('.recent-focus__question-stem')?.textContent).toBe(plain.slice(0, -1))
    else expect(visible.querySelector('strong')?.textContent).toBe(plain)
    expect(visible.getAttribute('aria-hidden')).toBe('true')
    expect(visible.querySelector('small')).toBeNull()
    expect(parseFloat(clip.style.width)).toBeCloseTo(5)
    expect(parseFloat(visible.style.width)).toBeGreaterThan(15)
    expect(parseFloat(visible.style.left) + parseFloat(visible.style.width) / 2).toBeCloseTo(40)
    expect(row.querySelectorAll('.recent-focus__message')).toHaveLength(1)
    for (const size of [600, 1000]) {
      await act(async () => measure(size))
      expect(label()?.textContent).toBe(plain)
      expect(parseFloat(label()!.style.width) * size / 100).toBeCloseTo(80)
    }
    await act(async () => clip.focus())
    expect(clip.getAttribute('aria-label')).toContain(plain)
    expect(document.getElementById(clip.getAttribute('aria-describedby')!)?.textContent).toContain(plain)
    await act(async () => measure(1600))
    expect(label()).toBeNull()
    expect(clip.textContent).toBe(plain)
    const before = parse.mock.calls.length
    await act(async () => measure(300))
    await act(async () => measure(1600))
    expect(parse.mock.calls.length).toBe(before)
    expect(document.activeElement).toBe(clip)
  })

  const words = ['已确认应用正常启动。', '签名未通过', 'Build failed', '核对时间轴内容']
  const narrow = ['启动', '未通过', 'Build…', '时间轴']
  const changes = ['Fix audio crash', 'Fix video crash', 'Cannot merge', 'Cannot deploy']
  const different = ['audio', 'video', 'Cannot', 'Cannot']
  it.each([
    { name: 'words', text: words, compact: ['正常启动', ...narrow.slice(1)], narrow, short: ['应用正常启动', '签名未通过', 'Build…', '时间轴'], markers: false },
    { name: 'under markers', text: words, compact: narrow, narrow, markers: true },
    { name: 'distinct words', text: changes, compact: ['audio', 'video', 'Cannot…', 'Cannot…'], narrow: different, markers: false },
    { name: 'distinct under markers', text: changes, compact: different, narrow: different, markers: true },
    { name: 'qualifiers', text: ['Do not merge', 'Do not publish', 'Authentication', 'Update Sidebar layout'],
      compact: ['not…', 'not…', 'Authen…', 'Sidebar'], narrow: ['not…', 'not…', 'Authe…', 'Sideb…'], markers: false },
    { name: 'pending and retried work', text: ['等待签名通过', '检查测试是否通过', 'Please check if tests passed', '授权失败后已重试成功'],
      compact: ['等待…', '检查…', 'Please…', '授权…'], narrow: ['等待…', '检查…', 'Pleas…', '授权…'],
      short: ['等待签名通过', '检查测试…', 'Please…', '授权失败后…'], markers: false },
    { name: 'unconfirmed outcomes', text: ['Waiting for Approval', 'Waiting for Rejection', '检查是否 OK', 'Waiting for PASS'],
      compact: ['Waitin…', 'Waitin…', '检查…', 'Waitin…'], narrow: ['Waiti…', 'Waiti…', '检查…', 'Waiti…'],
      short: ['Waiting…', 'Waiting…', '检查是否…', 'Waiting…'], markers: false },
    { name: 'unverified checks', text: ['Check PASS before release', 'Check PASS', 'Check if successful', 'Check if ready'],
      compact: ['Check…', 'Check…', 'Check…', 'Check…'], narrow: ['Check…', 'Check…', 'Check…', 'Check…'],
      short: ['Check…', 'Check PASS', 'Check if…', 'Check if…'], markers: false },
    { name: 'conditions and shared qualifications', text: ['签名通过后再安装', '签名未通过后重试', 'Check passed', 'Check failed'],
      compact: ['签名…', '签名未…', 'Check…', 'Check…'], narrow: ['签名…', '签名…', 'Check…', 'Check…'],
      short: ['签名通过后…', '签名未通过…', 'Check…', 'Check…'], markers: false },
    { name: 'questions', text: ['已完成？尚未。', '通过？没有。', 'Failed to deploy', '确认通过？'],
      compact: ['尚未', '没有', 'Faile…', '？'], narrow: ['尚未', '没有', 'Faile…', '？'], markers: true },
    { name: 'qualified questions', text: ['Cannot merge?', 'Did it not pass?', 'Check 签名未通过？', 'Check 确认通过？'],
      compact: ['?', '?', '？', '？'], narrow: ['?', '?', '？', '？'], short: ['?', '?', '？', '？'], markers: true }
  ])('keeps narrow captions readable without changing the original ($name)', async sample => {
    const measure = observeRulerWidth()
    const items: AgentTimelineItem[] = sample.text.flatMap((content, i) => {
      const start = 2.75 - i * .375
      const at = ago(start - .125)
      return [
        activity('run' + i, start, 'working', i ? 'done' + (i - 1) : undefined),
        { ...message('recap' + i, 'one', at, 'assistant_message'), updatedAt: at, content,
          source: 'native-hook' as const, ...(sample.markers && { authorAgentSessionId: 'one' }) },
        activity('done' + i, start - .3125, 'done', 'run' + i)
      ]
    })
    useAppStore.setState({ sessions: [agent('one'), agent('two')], timelines: { one: { agentSessionId: 'one', revision: 1, items } } })
    await render(vi.fn())
    await act(async () => measure(300))
    const row = container.querySelector<HTMLElement>('[data-focus-timeline-id="one"]')!
    const clips = [...row.querySelectorAll<HTMLButtonElement>('button.recent-focus__working')]
    const titles = () => clips.map(clip => clip.textContent)
    expect(!!row.querySelector('[data-caption-below]')).toBe(sample.markers)
    expect(titles()).toEqual(sample.compact)
    await act(async () => measure(180))
    expect(titles()).toEqual(sample.narrow)
    if (sample.short) {
      await act(async () => measure(400))
      expect(titles()).toEqual(sample.short)
    }
    for (const [index, clip] of clips.entries()) {
      expect(clip.getAttribute('aria-label')).toContain(sample.text[index]!)
      await act(async () => clip.focus())
      expect(document.getElementById(clip.getAttribute('aria-describedby')!)?.textContent).toContain(sample.text[index]!)
    }
    await act(async () => measure(1600))
    expect(titles()).toEqual(sample.text)
    expect(document.activeElement).toBe(clips.at(-1))
  })

  it.each(['same', 'markdown', 'text', 'source', 'image', 'gap', 'prefix', 'long-prefix', 'acronym', 'compact'])('shares a narrow caption only for adjacent identical text clips (%s)', async variant => {
    const measure = observeRulerWidth()
    // At 300 px on the four-hour ruler these clips are 23.4 px wide,
    // with either a 4.7 px seam or a 14.1 px gap.
    const starts = Array.from({ length: 4 }, (_, i) => 2.75 - i * (variant === 'gap' ? .5 : .375))
    const text = variant === 'prefix' ? '已完成索引检查' : '验证会话恢复'
    const compact = ['Render SVGZ', '未提交', 'Patch build', 'Patch token']
    const items: AgentTimelineItem[] = starts.flatMap((start, i) => {
      const alternate = i % 2 === 1
      const at = ago(start - .125)
      const record = variant === 'source' && alternate
        ? { ...message('prompt' + i, 'one', at), authorHuman: true as const }
        : { ...message('recap' + i, 'one', at, 'assistant_message'), source: 'native-hook' as const, authorAgentSessionId: 'one',
            ...(variant === 'image' && alternate && { displayHasImage: true as const }) }
      return [
        activity('run' + i, start, 'working', i ? 'done' + (i - 1) : undefined),
        { ...record, updatedAt: at, content: variant === 'compact' ? compact[i]!
          : variant === 'markdown' ? (alternate ? '*结果*。\n完成' : '*结果*。 完成')
          : variant === 'acronym' ? (alternate ? 'Check `CSS`' : 'Fix **PNG**')
          : variant === 'long-prefix' ? 'Review alignment in ' + (alternate ? 'Sidebar' : 'Editor')
          : variant === 'prefix' && alternate ? '已完成草稿修复'
          : variant === 'text' && alternate ? '检查历史' : text },
        activity('done' + i, start - .3125, 'done', 'run' + i)
      ]
    })
    useAppStore.setState({ sessions: [agent('one'), agent('two')], timelines: { one: { agentSessionId: 'one', revision: 1, items } } })
    const onSelect = vi.fn()
    await render(onSelect)
    await act(async () => measure(300))
    const row = container.querySelector<HTMLElement>('[data-focus-timeline-id="one"]')!
    const shared = () => [...row.querySelectorAll('.recent-focus__shared-caption')]
    const clips = [...row.querySelectorAll<HTMLButtonElement>('button.recent-focus__working')]
    expect(clips).toHaveLength(4)
    if (variant === 'markdown') {
      expect(shared().map(node => node.textContent)).toEqual(['结果。 完成×4'])
      expect(shared()[0]!.querySelector('em')?.textContent).toBe('结果')
      for (const clip of clips) expect(clip.getAttribute('aria-label')).toContain('Reply during this interval, 结果。 完成')
      return
    }
    expect(shared().map(node => node.textContent)).toEqual(variant === 'same' ? [text + '×4'] : [])
    if (variant !== 'same') {
      if (variant === 'compact') {
        const titles = () => clips.map(clip => clip.textContent)
        expect(titles()).toEqual(['SVGZ', '未提交', 'build', 'token'])
        await act(async () => measure(220))
        expect(titles()).toEqual(['SVGZ', '未提交', 'build', 'token'])
        for (const [index, clip] of clips.entries()) {
          expect(clip.getAttribute('aria-label')).toContain(compact[index]!)
          await act(async () => clip.focus())
          expect(document.activeElement).toBe(clip)
          const reading = document.getElementById(clip.getAttribute('aria-describedby')!)
          expect(reading?.textContent).toContain(compact[index]!)
          await act(async () => clip.click())
          expect(onSelect).toHaveBeenNthCalledWith(index + 1, 'one')
        }
        await act(async () => measure(900))
        expect(titles()).toEqual(compact)
        expect(document.activeElement).toBe(clips.at(-1))
      }
      if (variant === 'acronym') {
        await act(async () => measure(180))
        expect(clips.map(clip => clip.textContent)).toEqual(['PNG', 'CSS', 'PNG', 'CSS'])
        expect(clips[0]!.getAttribute('aria-label')).toContain('Fix PNG')
        await act(async () => measure(1600))
        expect(clips[0]!.textContent).toBe('Fix PNG')
        expect(clips[0]!.querySelector('strong')?.textContent).toBe('PNG')
        expect(clips[1]!.querySelector('code')?.textContent).toBe('CSS')
      }
      if (variant === 'prefix') {
        expect(clips.map(clip => clip.textContent)).toEqual(['索引检查', '草稿修复', '索引检查', '草稿修复'])
        expect(clips[1]!.getAttribute('aria-label')).toContain('已完成草稿修复')
      }
      if (variant === 'long-prefix') {
        const ends = ['Editor', 'Sidebar', 'Editor', 'Sidebar']
        await act(async () => measure(800))
        expect(clips.map(clip => clip.textContent)).toEqual(ends)
        expect(clips[1]!.getAttribute('aria-label')).toContain('Review alignment in Sidebar')
        await act(async () => measure(1600))
        expect(clips.map(clip => clip.textContent)).toEqual(ends.map(word => 'Review alignment in ' + word))
      }
      if (variant === 'image') expect(clips[1]!.getAttribute('aria-label')).toContain('with image')
      if (variant === 'source') expect(clips[1]!.dataset.clipSource).toBe('Query')
      if (variant === 'text') expect(clips[1]!.getAttribute('aria-label')).toContain('检查历史')
      return
    }
    expect(shared()[0]!.getAttribute('aria-hidden')).toBe('true')
    const project = row.closest('.recent-focus__project')!
    const summary = project.querySelector('[data-band="working"]')!
    expect(project.querySelectorAll('[data-band="online"]')).toHaveLength(1)
    expect(summary.getAttribute('d')?.match(/M/g)).toHaveLength(4)
    const { dateClock } = createFocusTimeFormatters('system')
    for (const [i, clip] of clips.entries()) {
      const start = ago(starts[i]!), end = ago(starts[i]! - .3125)
      expect(clip.querySelector('.recent-focus__clip-body')).toBeNull()
      expect([Number(clip.dataset.workingEnteredAt), Number(clip.dataset.workingThrough)]).toEqual([start, end])
      expect(clip.getAttribute('aria-label')).toContain(`started ${dateClock(start)}, through ${dateClock(end)}, Reply during this interval, ${text}`)
      await act(async () => clip.click())
      expect(onSelect).toHaveBeenNthCalledWith(i + 1, 'one')
    }
    await act(async () => measure(900))
    expect(shared()).toHaveLength(0)
    for (const clip of clips) {
      expect(row.contains(clip)).toBe(true)
      expect(clip.querySelector('.recent-focus__clip-body')?.textContent).toBe(text)
    }
    const initialPath = summary.getAttribute('d')
    await act(async () => project.querySelector<HTMLButtonElement>('.recent-focus__project-heading')!.click())
    await click('Zoom out Focus timeline')
    expect(summary.getAttribute('d')).not.toBe(initialPath)
    expect(summary.getAttribute('d')?.match(/M/g)).toHaveLength(4)
    await changeDate(ago(24))
    expect(summary.getAttribute('d')).toBe('')
    expect(project.querySelector('[data-band="online"]')?.getAttribute('d')).toBe('')
  })

  function verifyRow(row: HTMLElement, visible: HTMLButtonElement[], compression: number) {
    const [start, end] = range() as [number, number]
    const scale = { start, end, compression, anchor: end - (end - start) / (3 * compression + 1) }
    const x = parseFloat(row.style.left) || 0, width = parseFloat(row.style.width) || 100
    expect(row.style.display === 'grid').toBe(compression > 1)
    const columns = row.style.gridTemplateColumns.split(' ').map(parseFloat)
    for (const clip of visible) {
      expect(row.contains(clip)).toBe(true)
      const line = parseInt(clip.style.gridColumn, 10)
      const column = line < 0 ? columns.length + 1 + line : line - 1
      const origin = row.style.gridTemplateColumns ? columns.slice(0, column).reduce((sum, size) => sum + size, 0) : 0
      const span = row.style.gridTemplateColumns ? columns[column]! : 100
      const left = x + (origin + parseFloat(clip.style.left) * span / 100) * width / 100
      expect(left).toBeCloseTo(timePosition(Math.max(start, Number(clip.dataset.workingEnteredAt)), scale))
      expect(left + parseFloat(clip.style.width) * span * width / 10_000).toBeCloseTo(timePosition(Math.min(end, Number(clip.dataset.workingThrough)), scale))
    }
  }

  it('moves a linear row once during a pan and keeps each observed interval aligned when the scale changes', async () => {
    const items = [2.75, 2, 1.5, 1].flatMap((hours, i) => [
      activity('run' + i, hours, 'working', i ? 'done' + (i - 1) : undefined),
      activity('done' + i, hours - .25, 'done', 'run' + i)
    ])
    useAppStore.setState({ sessions: [agent('one'), agent('two')], timelines: { one: { agentSessionId: 'one', revision: 1, items } } })
    await render()
    const row = container.querySelector<HTMLElement>('[data-focus-timeline-id="one"] .recent-focus__work-row')!
    const clips = [...row.querySelectorAll<HTMLButtonElement>('.recent-focus__working')]
    expect(clips).toHaveLength(4)
    const relative = () => [row.style.gridTemplateColumns, ...clips.map(c => [c.style.left, c.style.width, c.style.gridColumn])]
    const verify = (compression = 1) => verifyRow(row, clips, compression)
    verify()
    const origin = row.style.left, initial = relative()
    const ruler = container.querySelector<HTMLElement>('.recent-focus__time-scale')!
    vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 24))
    await act(async () => { ruler.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: -20 })) })
    expect(row.style.left).not.toBe(origin)
    expect(relative()).toEqual(initial)
    verify()
    await click('Zoom out Focus timeline')
    verify()
    await act(async () => {
      const picker = container.querySelector<HTMLSelectElement>('select[aria-label="Timeline scale"]')!
      picker.value = '3'
      picker.dispatchEvent(new Event('change', { bubbles: true }))
    })
    verify(3)
    expect(clips[0]!.textContent).toBe('Activity')
    const styles = clips.map(clip => clip.style.cssText)
    const columns = row.style.gridTemplateColumns
    await click('Zoom in Focus timeline')
    expect(row.style.gridTemplateColumns).not.toBe(columns)
    expect(clips.map(clip => clip.style.cssText)).toEqual(styles)
    verify(3)
    const offset = row.style.left, curved = relative()
    const move = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: -10 })
    await act(async () => { clips[0]!.dispatchEvent(move) })
    expect(move.defaultPrevented).toBe(true)
    expect(row.style.left).not.toBe(offset)
    expect(relative()).toEqual(curved)
    verify(3)
    await act(async () => {
      const picker = container.querySelector<HTMLSelectElement>('[aria-label="Timeline scale"]')!
      picker.value = '1'
      picker.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(row.style.gridTemplateColumns).toBe('')
    expect(clips.every(clip => !clip.style.gridColumn)).toBe(true)
    verify()
  })

  it('keeps retained buttons in place as earlier cuts cross the window and overscan', async () => {
    const items = [2.75, 2.375, 1, .65, .3].flatMap((hours, i) => [
      activity('run' + i, hours, 'working', i ? 'done' + (i - 1) : undefined),
      activity('done' + i, hours - .25, 'done', 'run' + i)
    ])
    useAppStore.setState({ sessions: [agent('one'), agent('two')], timelines: { one: { agentSessionId: 'one', revision: 1, items } },
      timelineScales: { goal: 1, focus: 3 }, focusTimelineWindow: { hours: 2, anchor: NOW } })
    await render()
    const row = container.querySelector<HTMLElement>('[data-focus-timeline-id="one"] .recent-focus__work-row')!
    const clips = () => [...row.querySelectorAll<HTMLButtonElement>('.recent-focus__working')]
    expect(clips()).toHaveLength(5)
    const retained = clips().slice(-3)
    const before = retained.map(clip => clip.style.cssText)
    for (const [direction, count] of [['in', 4], ['in', 3], ['out', 4], ['out', 5]] as const) {
      await click(`Zoom ${direction} Focus timeline`)
      const visible = clips()
      expect(visible).toHaveLength(count)
      expect(visible.slice(-3).every((clip, i) => clip === retained[i])).toBe(true)
      expect(retained.map(clip => clip.style.cssText)).toEqual(before)
      verifyRow(row, visible, 3)
    }
    // Let the preceding zoom commit before moving the saved anchor.
    // In this history window only the last cut is clipped, then removed.
    await act(async () => { vi.advanceTimersByTime(180) })
    await act(async () => useAppStore.setState({ focusTimelineWindow: { hours: 2, anchor: ago(.625) } }))
    expect(range()).toEqual([ago(5.125), ago(.125)])
    expect(clips()).toHaveLength(5)
    verifyRow(row, clips(), 3)
    const leading = clips().slice(0, 4).map(clip => clip.style.cssText)
    await click('Zoom in Focus timeline')
    expect(range()).toEqual([ago(2.875), ago(.375)])
    expect(clips()).toHaveLength(4)
    expect(clips().map(clip => clip.style.cssText)).toEqual(leading)
    verifyRow(row, clips(), 3)
  })

  it('uses the complete maximum window before clipping a long observation', () => {
    for (const compression of [1, 3, 5]) {
      const capacity = 48 * (compression * .75 + .25)
      for (const hours of [capacity - 2, capacity, capacity + 1]) {
        const start = ago(hours)
        const fitted = focusIntervalWindow(start, NOW, compression)
        expect(fitted.hours).toBe(48)
        const window = focusTimeWindow(fitted.anchor!, fitted.hours, compression)
        expect(window.start).toBeLessThanOrEqual(start)
        expect(window.end >= NOW).toBe(hours <= capacity)
        if (hours === capacity) expect(window.start).toBe(start)
      }
      const point = focusIntervalWindow(NOW, NOW, compression)
      expect(timePosition(NOW, focusTimeWindow(point.anchor!, point.hours, compression))).toBeCloseTo(50, 1)
    }
  })

  it('zooms the live semantic observation alone and keeps the observed cut when its state changes', async () => {
    const initial = NOW - 25 * 60_000
    const show = (live: boolean) => act(async () => root.render(createElement(RecentFocusTimeline, {
      contexts: contexts().map(context => ({ ...context, state: live ? 'working' as const : 'done' as const, activitySemantic: 'active' as const,
        workingEnteredAt: live && context.id === 'one' ? initial : null })), currentSessionId: 'one', entries: [], onSelect: vi.fn()
    })))
    await show(true)
    const button = () => container.querySelector<HTMLButtonElement>('.recent-focus__working.is-current')!
    await act(async () => { button().focus(); button().dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true })) })
    const focused = range()
    expect(focused[1]! - focused[0]!).toBe(HOUR_MS / 2)
    await click('Return to previous timeline view')
    await act(async () => { button().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Observed through')
    await show(false)
    await act(async () => { vi.advanceTimersByTime(3 * 60_000) })
    const action = document.querySelector<HTMLButtonElement>('[aria-label="Zoom to work interval"]')!
    await act(async () => {
      action.focus()
      action.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }))
    })
    expect(range()).toEqual(focused)
  })

  it('frames original work across a clipped start, restores the overview and never selects a Session', async () => {
    const items = [activity('start', 3.2, 'working'), activity('done', 2.9, 'done', 'start')]
    useAppStore.setState({ sessions: [agent('one')], timelines: { one: { agentSessionId: 'one', revision: 1, items } } })
    const select = vi.fn()
    await render(select)
    const before = range()
    const clip = () => container.querySelector<HTMLButtonElement>('.recent-focus__working--history')!
    const key = (ctrlKey: boolean) => act(async () => {
      clip().focus()
      clip().dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey, bubbles: true, cancelable: true }))
    })
    expect(clip().dataset.timelineStart).toBe(String(before[0]))
    await key(true)
    expect(range()).toEqual(before)
    await key(false)
    expect(range()[1]! - range()[0]!).toBe(HOUR_MS / 2)
    expect(range()[0]!).toBeLessThan(ago(3.2))
    expect(range()[1]!).toBeGreaterThan(ago(2.9))
    expect(clip().dataset.timelineStart).toBe(String(ago(3.2)))
    await click('Zoom out Focus timeline')
    await click('Return to previous timeline view')
    await act(async () => vi.advanceTimersByTime(250))
    expect(range()).toEqual(before)
    expect(useAppStore.getState().focusTimelineWindow.anchor).toBeNull()
    expect(container.querySelector('[aria-label="Return to previous timeline view"]')).toBeNull()
    expect(select).not.toHaveBeenCalled()
  })

  it('returns from the interval dialog to the pending historical zoom and restores its scale', async () => {
    const items = [activity('start', 1.25, 'working'), activity('done', 1, 'done', 'start')]
    useAppStore.setState({ sessions: [agent('one')], timelines: { one: { agentSessionId: 'one', revision: 1, items } },
      focusTimelineWindow: { hours: 4, anchor: ago(1) }, timelineScales: { goal: 1, focus: 5 } })
    const select = vi.fn()
    await render(select)
    await click('Zoom out Focus timeline')
    const overview = range()
    const clip = container.querySelector<HTMLButtonElement>('.recent-focus__working--history')!
    await act(async () => { clip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Zoom to work interval"]')!.click())
    const choice = useAppStore.getState().focusTimelineWindow
    expect(choice.hours).toBe(.5)
    const ruler = { start: range()[0]!, end: range()[1]!, anchor: choice.anchor!, compression: 5 }
    expect(timePosition(ago(1.25), ruler)).toBeGreaterThan(5)
    expect(timePosition(ago(1.25), ruler) + timePosition(ago(1), ruler)).toBeCloseTo(100, 1)
    await act(async () => { useAppStore.getState().setTimelineScale('focus', 1) })
    await click('Return to previous timeline view')
    expect(range()).toEqual(overview)
    expect(useAppStore.getState().timelineScales.focus).toBe(5)
    expect(useAppStore.getState().focusTimelineWindow).toEqual({ hours: 6, anchor: ago(1) })
    expect(select).not.toHaveBeenCalled()
  })

  it('shows confirmed local speakers on unopened tracks and removes private or replaced bubbles', async () => {
    const items: AgentTimelineItem[] = [
      activity('start', 2, 'working'),
      { ...message('prompt', 'one', ago(1.8)), authorHuman: true },
      { ...message('response', 'one', ago(1.3), 'assistant_message'), authorAgentSessionId: 'one' },
      { ...message('peer', 'one', ago(1)), authorAgentSessionId: 'two' },
      { ...message('private', 'one', ago(.9)), authorHuman: true, contentEligibility: 'private' },
      { ...message('unattributed', 'one', ago(.8), 'assistant_message'), source: 'native-hook' },
      activity('end', .5, 'done', 'start')
    ]
    const set = (revision: number, items: AgentTimelineItem[]) => useAppStore.setState({ timelines: { one: { agentSessionId: 'one', revision, items } } })
    useAppStore.setState({ sessions: [agent('one'), agent('two')] })
    set(1, items)
    const select = vi.fn()
    await render(select)
    const bubbles = () => [...container.querySelectorAll<HTMLElement>('[data-focus-timeline-id="one"] .recent-focus__message')]
    const ids = () => bubbles().flatMap(button => JSON.parse(button.dataset.messageRawIds!))
    expect(ids()).toEqual(['prompt', 'response', 'peer'])
    await act(async () => { set(2, items.map(item => item.id === 'prompt' ? { ...item, contentEligibility: 'private' } : item)) })
    expect(ids()).toEqual(['response', 'peer'])
    const peer = bubbles()[1]!
    expect(peer.getAttribute('aria-label')).toContain('Agent input')
    await act(async () => peer.focus())
    expect(document.getElementById(peer.getAttribute('aria-describedby')!)?.textContent).toContain('Original message peer')
    expect(select).not.toHaveBeenCalled()
    await act(async () => bubbles()[0]!.click())
    expect(select).toHaveBeenCalledWith('one')
  })

  it('keeps a group preview through a position change and retires it when the group splits', async () => {
    const measure = observeRulerWidth()
    const items = [3, 2.9].map((hours, i) => ({ ...message('request-' + i, 'one', ago(hours)), authorHuman: true as const }))
    useAppStore.setState({ sessions: [agent('one')], timelines: { one: { agentSessionId: 'one', revision: 1, items } } })
    await render()
    await act(async () => measure(300))
    const group = container.querySelector<HTMLButtonElement>('[data-excerpt][data-record-count="2"]')!
    const hover = () => act(async () => { group.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    await hover()
    await act(async () => measure(1600))
    await act(async () => { vi.advanceTimersByTime(200) })
    expect(document.querySelector('[data-nearby-record="group"]')).toBeNull()
    await act(async () => measure(300))
    expect(container.querySelector('[data-record-count="2"]')).toBe(group)
    await hover()
    await act(async () => { vi.advanceTimersByTime(200) })
    const preview = () => document.querySelector('[data-nearby-record="group"]')
    expect(preview()?.textContent).toContain('Original message')
    await act(async () => measure(400))
    expect(preview()?.textContent).toContain('Original message')
    await act(async () => measure(1600))
    expect(container.querySelectorAll('[data-record-count="1"]')).toHaveLength(2)
    expect(preview()).toBeNull()
    await act(async () => measure(300))
    await act(async () => group.focus())
    expect(preview()).not.toBeNull()
    const revised = items.map(item => ({ ...item, content: 'Corrected ' + item.id }))
    await act(async () => useAppStore.setState({ timelines: { one: { agentSessionId: 'one', revision: 2, items: revised } } }))
    expect(preview()).toBeNull()
  })

  it.each(['group', 'excerpt'])('opens the chosen original from a compact %s without selecting unrelated records', async trigger => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const measure = observeRulerWidth()
    const source = (id: string) => ({ providerId: 'codex', nativeSessionId: 'native-' + id })
    vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
    vi.spyOn(api.sessions, 'historyPage').mockImplementation(async ({ agentSessionId }) => ({
      agentSessionId, source: source(agentSessionId), items: [], nextCursor: null
    }))
    const items = ['first', 'second', 'elsewhere'].map((id, i) => ({
      ...message(id, 'one', ago(i < 2 ? 3 : .5)), authorHuman: true as const
    }))
    useAppStore.setState({ sessions: [agent('one'), agent('two')], timelines: { one: { agentSessionId: 'one', revision: 1, items } } })
    await agentCardConversationFixture(control => source(control.agentSessionId))
    const select = vi.fn()
    await render(select)
    await act(async () => measure(310))
    const group = container.querySelector<HTMLElement>('[data-excerpt][data-record-count="2"]')
    expect(group).toBeTruthy()
    const reads = vi.mocked(api.conversation.readAgentConversation).mock.calls.length
    if (trigger === 'excerpt') {
      await act(async () => group!.focus())
      const row = document.querySelector<HTMLButtonElement>('[data-nearby-record="group"]')!
      expect(row.textContent).toContain('Original message first')
      expect(select).not.toHaveBeenCalled()
      expect(vi.mocked(api.conversation.readAgentConversation).mock.calls).toHaveLength(reads)
      await act(async () => row.click())
    } else await act(async () => group!.click())
    const choices = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] [data-record-raw-id]')]
    await waitForConversation(() => expect(choices().map(row => row.dataset.recordRawId)).toEqual(['first', 'second']))
    const expected = trigger === 'group' ? 'second' : 'first'
    expect(choices().find(row => row.getAttribute('aria-pressed') === 'true')?.dataset.recordRawId).toBe(expected)
    expect(document.querySelector('[data-record-preview-id]')?.textContent).toContain(`Original message ${expected}`)
    const other = choices().find(row => row.dataset.recordRawId !== expected)!
    await act(async () => other.click())
    expect(document.querySelector('[data-record-preview-id]')?.textContent).toContain(`Original message ${other.dataset.recordRawId}`)
  })

  it('shows each original query in its own work clip, including a clipped start on an unopened track', async () => {
    const prompt = (id: string, hours: number) => ({ ...message(id, 'one', ago(hours)), authorHuman: true as const })
    const items = [
      activity('start', 5, 'working'), prompt('offscreen query', 4), prompt('later prompt', 2.8),
      activity('end', 2, 'done', 'start'), prompt('outside work', 1.8),
      activity('next', 1.5, 'working', 'end'), prompt('second query', 1), activity('stop', .5, 'done', 'next')
    ]
    useAppStore.setState({ sessions: [agent('one'), agent('two')], timelines: { one: { agentSessionId: 'one', revision: 1, items } } })
    const onSelect = vi.fn()
    await render(onSelect)
    const clips = () => [...container.querySelectorAll<HTMLButtonElement>('[data-focus-timeline-id="one"] .recent-focus__working')]
    const titles = () => clips().map(clip => clip.querySelector('.recent-focus__clip-body')?.textContent)
    expect(titles()).toEqual(['Original message offscreen query', 'Original message second query'])
    expect(clips()[0]!.style.left).toBe('0%')
    expect(clips()[1]!.querySelector('svg, [data-semantic-icon]')).toBeNull()
    expect(clips()[1]!.getAttribute('aria-label')).toContain('Query during this interval, Original message second query')
    await act(async () => {
      const select = container.querySelector<HTMLSelectElement>('[aria-label="Focus window size"]')!
      select.value = '12'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(titles()).toEqual(['Original message offscreen query', 'Original message second query'])
    await act(async () => useAppStore.setState({ timelines: { one: { agentSessionId: 'one', revision: 2,
      items: items.map(item => item.id === 'offscreen query' ? { ...item, contentEligibility: 'private' as const } : item) } } }))
    expect(titles()).toEqual(['Original message later prompt', 'Original message second query'])
    await act(async () => clips()[1]!.click())
    expect(onSelect).toHaveBeenCalledWith('one')
  })

  it('exposes only attributed message excerpts and image presence without fetching attachment bodies', () => {
    const query = { ...message('layout'), authorHuman: true as const }
    const records = projectConversationRecords({ agentSessionId: 'one', timeline: { agentSessionId: 'one', revision: 1, items: [
      message('unknown author'), query, { ...message('notice', 'one', NOW, 'system_message'), authorHuman: true },
      { ...query, id: 'private', contentEligibility: 'private' }, { ...query, id: 'unconfirmed', contentEligibility: 'unconfirmed' },
      { ...message('reply', 'one', NOW, 'assistant_message'), authorAgentSessionId: 'one' }
    ] } })
    const first = records.find(record => record.rawId === 'layout')!
    expect(focusClipCues([...records, { ...first, agentSessionId: 'other' }, { ...first, recordedAt: NaN },
      { ...first, contentParts: [{ kind: 'text', contentRole: 'reasoning', text: 'hidden' }] }], 'one')).toEqual([
      expect.objectContaining({ source: 'Query', text: 'Original message layout', image: false }),
      expect.objectContaining({ source: 'Reply', text: 'Original message reply' })
    ])
    const body = 'Read the original layout '.repeat(80)
    const framed = { ...first, content: `<amux><msg h2a id="Ls1A9IoBX6Ku">\n${body}\n</msg></amux>` }
    expect(focusClipCues([framed], 'one')[0]?.text).toMatch(/^Read the original layout .*…$/u)
    const compact = compactCapturedTimeline({ agentSessionId: 'one', revision: 1, items: [
      { ...query, content: framed.content }, { ...query, id: 'private', content: framed.content, contentEligibility: 'private' }
    ] }, _hygiene_fixturePath("repo"))
    expect(createFocusClipSelector()(compact).cues.map(cue => cue.text)).toEqual([focusClipCues([framed], 'one')[0]?.text])
    const image = { ...first, content: '', contentParts: [{ kind: 'resource' as const, resourceType: 'image' as const, reference: 'attachment-reference' }] }
    expect(focusClipCues([image], 'one')).toEqual([expect.objectContaining({ source: 'Query', image: true, text: 'Image attachment' })])
  })

  it('keeps private and unconfirmed bodies out of card and resume excerpts without changing the reader source', () => {
    const first = { ...message('visible'), authorHuman: true as const }
    const full = { agentSessionId: 'one', revision: 1, items: [first,
      { ...first, id: 'internal', contentEligibility: 'private' as const, content: 'Private prompt' },
      { ...message('draft', 'one', NOW, 'assistant_message'), contentEligibility: 'unconfirmed' as const, content: 'Unconfirmed draft' }
    ] }
    const records = projectConversationRecords({ agentSessionId: 'one', timeline: full })
    expect(focusConversationReading(records, 'draft').latest?.rawId).toBe(first.id)
    expect(launcherTimelineRecap(records)?.reading?.text).toBe(first.content)
    const candidate = { agentSessionId: 'one', hostId: 'local', providerId: 'codex', executorId: 'codex',
      workspacePath: _hygiene_fixturePath('repo'), label: 'Saved work', createdAt: first.createdAt, updatedAt: NOW }
    for (const snapshot of [full, compactCapturedTimeline(full, candidate.workspacePath)]) {
      expect(focusTimelineReadingFacts(snapshot).recap?.reading?.text).toBe(first.content)
      const rows = launcherResumeRows({ candidates: [candidate], config: null, timelines: { one: { ...snapshot, sourceHostId: 'local' } },
        agentNames: {}, sessions: [], nativeRecaps: {} })
      expect(rows[0]?.recap?.reading?.text).toBe(first.content)
      expect(snapshot.items).toHaveLength(3)
    }
    expect(full.items[1]?.content).toBe('Private prompt')
  })

  it.each(['private', 'unconfirmed'] as const)('keeps an earlier recap without treating it as a current result after a %s input', contentEligibility => {
    const reply = { ...message('reply', 'one', NOW - 1000, 'assistant_message'), source: 'native-hook' as const, authorAgentSessionId: 'one' }
    const newest = { ...message('next', 'one', NOW), contentEligibility, authorHuman: true as const }
    const read = (items: AgentTimelineItem[]) => focusConversationReading(projectConversationRecords({ agentSessionId: 'one',
      timeline: { agentSessionId: 'one', revision: 1, items } }))
    expect(read([reply]).currentResult).toBe(true)
    const reading = read([reply, newest])
    expect(reading.recap?.reading?.text).toBe(reply.content)
    expect(reading.currentResult).toBe(false)
  })

  it('preserves a quoted message inside a compacted human input', () => {
    const literal = '<amux><msg h2a id="Ls1A9IoBX6Ku">\nQuoted question\n</msg></amux>'
    const item = { ...message('quote'), authorHuman: true as const,
      content: `<amux><msg h2a id="Fg8L2InT3sO2">\n${literal}\n</msg></amux>` }
    const full = { agentSessionId: 'one', revision: 1, items: [item] }
    for (const snapshot of [full, compactCapturedTimeline(full, _hygiene_fixturePath("repo"))]) {
      expect(createFocusClipSelector()(snapshot).cues[0]?.text).toBe(literal.replace(/\s+/gu, ' '))
      expect(focusTimelineReadingFacts(snapshot).recap?.reading?.text).toBe(literal)
      const records = projectConversationRecords({ agentSessionId: 'one', timeline: { ...snapshot, items: timelineSummaryItems(snapshot)! } })
      expect(launcherTimelineRecap(records)?.reading?.text).toBe(literal)
    }
  })

  it('removes a pasted path that straddles the compact excerpt boundary', () => {
    const prefix = 'x'.repeat(760)
    const item = { ...message('paste'), authorHuman: true as const,
      content: `${prefix} @${_hygiene_fixturePath('repo')}/.agentmux/pasted/paste-abcdefghijklmnop.png` }
    const full = { agentSessionId: 'one', revision: 1, items: [item] }
    for (const snapshot of [full, compactCapturedTimeline(full, _hygiene_fixturePath('repo'))]) {
      expect(createFocusClipSelector()(snapshot).cues[0]?.text).toBe(prefix)
    }
  })

  it('keeps the original Run and image presence through compaction without retaining an upload or replaying automatic inputs', () => {
    const inputRef = { agentSessionId: 'one', expectedRun: { runId: 'original' }, kind: 'prompt' as const, submissionId: 'submitted' }
    const upload = { hostId: 'local', agentSessionId: 'one', expectedRun: inputRef.expectedRun, operationId: 'image',
      name: 'layout.png', mimeType: 'image/png', byteLength: 12, revision: '1'.repeat(64) }
    const item = { ...message('layout'), inputRef, authorHuman: true as const,
      inputImages: [{ start: 0, end: 4, bodyRevision: '2'.repeat(64), upload }] }
    const snapshot = compactCapturedTimeline({ agentSessionId: 'one', revision: 1, items: [
      item, { ...item, id: 'automatic', declaredTrigger: 'heartbeat' as const },
      { ...item, id: 'wrong session', inputRef: { ...inputRef, agentSessionId: 'other' } }
    ] }, _hygiene_fixturePath("repo"))
    expect(snapshot.items[0]?.inputImages).toBeUndefined()
    expect(snapshot.items[0]?.inputRef).toBeUndefined()
    const select = createFocusClipSelector()
    const selected = select(snapshot)
    const { cues } = selected
    expect(cues).toEqual([expect.objectContaining({ source: 'Query', image: true, runId: 'original' })])
    expect(select({ ...snapshot, revision: 2, items: [...snapshot.items] })).toBe(selected)
    expect(matchFocusClipCues([{ startAt: 0, endAt: null, end: 'current', run: { runId: 'replacement' } }], cues, NOW).size).toBe(0)
  })

  it('keeps the first caption, but collects at most six distinct frames from the same observed interval', () => {
    const span = { startAt: 0, endAt: 11, end: 'state-change' as const, run: { runId: 'one' } }
    const load = vi.fn(async () => null)
    const caption = { at: 1, source: 'Query' as const, runId: 'one', text: 'Compare layouts', image: false }
    const frame = (at: number, key: string, runId = 'one') => ({
      ...caption, at, runId, text: 'Later message', image: true, frames: [{ key, label: 'Image', load }]
    })
    const cues = [caption, frame(1, 'foreign', 'two'), frame(2, 'first'), frame(3, 'first'),
      ...Array.from({ length: 7 }, (_, index) => frame(4 + index, String(index)))]
    const result = matchFocusClipCues([span], cues, 12).get(span)
    expect(result?.text).toBe(caption.text)
    expect(result?.frames?.map(item => item.key)).toEqual(['first', '0', '1', '2', '3', '4'])
    expect(load).not.toHaveBeenCalled()
    expect(matchFocusClipCues([span], [caption, frame(11, 'boundary')], 12).get(span)?.frames).toBeUndefined()
  })

  it.each([0, 1])('keeps a reply before a follow-up question in a short clip (offset %i)', offset => {
    const clip = focusClipStory([
      { source: 'Reply', text: 'Draft ready', runId: undefined, image: false, at: NOW },
      { source: 'Query', text: 'What changed?', runId: undefined, image: false, at: NOW + offset }
    ])!
    const details = focusClipDetails(clip, createFocusTimeFormatters('UTC'))
    expect(details.lines?.map(line => line.text)).toEqual(['Draft ready', 'What changed?'])
  })

  it('keeps distinct image messages addressable and labels their own frames while scrubbing the same interval', () => {
    const load = vi.fn(async () => null)
    const cue = (recordId: string, at: number, source: FocusClipCue['source'], ...keys: string[]): FocusClipCue => ({
      recordId, runId: 'one', at, source, text: recordId, image: !!keys.length,
      ...(keys.length && { frames: keys.map(key => ({ key, label: key, load })) })
    })
    const input = cue('compare', 2, 'Query', 'a', 'b'), second = cue('zoom', 3, 'Query', 'c')
    const response = cue('zoomed view', 4, 'Reply', 'd')
    const cues = [cue('auto', 1, 'Keyframe', 'snapshot'), input, second, response]
    const indexed = focusMessageCues(cues)
    expect([...indexed.keys()]).toEqual(['compare', 'zoom', 'zoomed view'])
    expect(focusClipStory([indexed.get('zoom')!])?.frames?.map(f => f.key)).toEqual(['c'])
    const clip = focusClipStory(cues)!
    expect(clip.text).toBe('zoomed view')
    expect(focusClipStory([input, { ...response, attachmentOnly: true }])?.text).toBe('compare')
    expect(clip.cover).toEqual({ source: 'Query', slots: [1, 2, 3] })
    expect(clip.frames?.map(f => f.key)).toEqual(['snapshot', 'a', 'b', 'c', 'd'])
    const details = focusClipDetails(clip, createFocusTimeFormatters('UTC'))
    expect(details.lines?.map(line => [line.source, line.text, line.count])).toEqual([['Query', 'compare', 2], ['Reply', 'zoomed view', 1]])
    expect(details.dialogue?.map(line => line.text)).toEqual(['compare', 'zoom', 'zoomed view'])
    const long = focusClipStory(Array.from({ length: 20 }, (_, i) => cue(String(i), i, i % 2 ? 'Reply' : 'Query')))!
    const preview = focusClipDetails(long, createFocusTimeFormatters('UTC'))
    expect(preview.omitted).toBe(8)
    expect(preview.dialogue?.map(line => line.text)).toEqual(['0', '9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19'])
    expect(details.frames?.[3]?.label).toContain('zoom')
    const rich = focusClipStory([input, cue('**放大** `API`', 5, 'Query', 'crop')])!
    expect(focusClipDetails(rich, createFocusTimeFormatters('UTC')).frames?.at(-1)?.label).toMatch(/放大 API$/)
    expect(details.frames?.[4]?.label).toContain('Reply')
    expect(focusClipStory([cue('plain question', 1, 'Query'), response])?.cover).toEqual({ source: 'Reply', slots: [0] })
    expect(focusClipStory([response, cue('equal time', 4, 'Query', 'last')])?.cover).toEqual({ source: 'Query', slots: [1] })
    expect(focusClipStory([cues[0]!])?.cover?.source).toBe('Keyframe')
    const crowded = focusClipStory([cues[0]!, cue('large', 3, 'Query', '1', '2', '3', '4', '5', '6'), response])!
    expect(crowded.frames?.map(f => f.key)).toEqual(['1', '2', '3', '4', '5', 'd'])
    expect(load).not.toHaveBeenCalled()
  })

  it('resolves adjacent boundaries and Run overlaps, ignores gaps and never borrows a future or unrelated recap', () => {
    const first = { startAt: 0, endAt: 10, end: 'state-change' as const, run: { runId: 'one' } }
    const next = { ...first, startAt: 10, endAt: 20 }
    const other = { ...first, startAt: 12, endAt: 20, run: { runId: 'two' } }
    const gap = { ...first, startAt: 20, endAt: 30, end: 'observation-gap' as const }
    const live = { ...first, startAt: 30, endAt: null, end: 'current' as const }
    const spans = [next, other, first, gap, live]
    const cue = (at: number, source: 'Query' | 'Reply' = 'Query', runId?: string) => ({ at, runId, source, text: String(at), image: false })
    const matches = matchFocusClipCues(spans, [cue(1, 'Reply'), cue(5, 'Reply'), cue(10), cue(12), cue(13, 'Query', 'two'),
      cue(21), cue(31, 'Query', 'two'), cue(32, 'Reply'), cue(33)], 32)
    expect(matches.get(first)?.text).toBe('5')
    expect(matches.get(next)?.text).toBe('10')
    expect(matches.get(other)?.text).toBe('13')
    expect(matches.has(gap)).toBe(false)
    expect(matches.get(live)?.text).toBe('32')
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

  it('expands history without moving Now, reads true guide time and persists scale independently of Goal', async () => {
    const onSelect = vi.fn()
    const config = await api.config.get()
    const older = NOW - 6 * HOUR_MS
    await render(onSelect, [visit('one', older), visit('two', older + HOUR_MS), visit('one', NOW - HOUR_MS)])
    const entry = () => container.querySelector<HTMLElement>('.recent-focus__segment[data-focused-at="' + older + '"]')
    expect(entry()).toBeNull()
    const change = (value: string) => act(async () => {
      const picker = container.querySelector<HTMLSelectElement>('select[aria-label="Timeline scale"]')!
      picker.value = value
      picker.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await change('3')
    expect(range()).toEqual([NOW - 9 * HOUR_MS, NOW + HOUR_MS])
    expect(container.querySelector<HTMLElement>('.recent-focus__playhead')!.style.left).toBe('75%')
    const left = parseFloat(entry()!.style.left)
    expect(left).toBeGreaterThan(0)
    expect(left).toBeLessThan(15)
    const viewport = container.querySelector<HTMLElement>('.recent-focus__viewport')!
    const ruler = container.querySelector<HTMLElement>('.recent-focus__time-scale')!
    const guide = ruler.querySelector<HTMLElement>('.timeline-guide')!
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1024, 180))
    vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 18))
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => window.setTimeout(() => callback(performance.now()), 1))
    await act(async () => {
      ruler.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: left * 10 }))
      await vi.advanceTimersByTimeAsync(20)
    })
    const clock = createFocusTimeFormatters('system').clock(older)
    expect(guide.dataset.clock).toContain(clock)
    await act(async () => { entry()!.focus(); await vi.advanceTimersByTimeAsync(20) })
    expect(parseFloat(guide.style.left)).toBeCloseTo(left)
    expect(guide.dataset.clock).toContain(clock)
    await click('Previous focus window')
    expect(range()).toEqual([NOW - 19 * HOUR_MS, NOW - 9 * HOUR_MS])
    await click('Next focus window')
    const saved = useAppStore.persist.getOptions().partialize!(useAppStore.getState())
    expect(restorePersistedUiState(config, JSON.parse(JSON.stringify(saved))).timelineScales).toEqual({ focus: 3, goal: 1 })
    await change('1')
    expect(range()).toEqual([NOW - 3 * HOUR_MS, NOW + HOUR_MS])
    expect(entry()).toBeNull()
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('saves only the final window of a mixed zoom and pan, including on pagehide', async () => {
    const save = vi.spyOn(useAppStore.getState(), 'setFocusTimelineWindow')
    await render()
    const ruler = container.querySelector<HTMLElement>('.recent-focus__time-scale')!
    vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 24))
    await click('Zoom out Focus timeline')
    const summary = container.querySelector<HTMLElement>('.recent-focus__project-summary')!
    await act(async () => { summary.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: -100 })) })
    await click('Zoom in Focus timeline')
    expect(range()).toEqual([NOW - 3.75 * HOUR_MS, NOW + .25 * HOUR_MS])
    expect(save).not.toHaveBeenCalled()
    await act(async () => { window.dispatchEvent(new Event('pagehide')) })
    await act(async () => vi.advanceTimersByTime(250))
    expect(save.mock.calls).toEqual([[{ hours: 4, anchor: NOW - .75 * HOUR_MS }]])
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

  it('paints only the last ruler sample per frame and cancels pending inspection on exit', async () => {
    await render()
    const viewport = container.querySelector<HTMLElement>('.recent-focus__viewport')!
    const scale = container.querySelector<HTMLElement>('.recent-focus__time-scale')!
    const guide = scale.querySelector<HTMLElement>('.timeline-guide')!
    const tick = scale.querySelector<HTMLElement>('[data-tick-at] time')!
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 512, 180))
    const measure = vi.spyOn(scale, 'getBoundingClientRect').mockReturnValue(new DOMRect(112, 0, 400, 18))
    vi.spyOn(tick, 'getBoundingClientRect').mockReturnValue(new DOMRect(250, 0, 36, 14))
    const beforeHeightRead: string[] = []
    vi.spyOn(viewport, 'clientHeight', 'get').mockImplementation(() => {
      beforeHeightRead.push(guide.style.left)
      return 180
    })
    const frames = new Map<number, FrameRequestCallback>()
    let scheduled = 0
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      frames.set(scheduled, callback)
      return scheduled++
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id) })
    const paint = () => {
      for (const [id, callback] of [...frames]) {
        frames.delete(id)
        callback(0)
      }
    }
    const move = (clientX: number) => scale.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX }))
    for (let x = 213; x <= 312; ++x) move(x)
    expect(scheduled).toBe(1)
    expect(measure).not.toHaveBeenCalled()
    paint()
    expect(beforeHeightRead).toEqual([''])
    expect(guide.style.left).toBe('50%')
    expect(guide.style.height).toBe('180px')
    expect(tick.style.opacity).toBe('0')
    const write = vi.spyOn(guide.style, 'setProperty')
    move(312)
    paint()
    expect(write).not.toHaveBeenCalled()
    for (const event of ['scroll', 'pointerleave', 'pointercancel', 'focusout']) {
      move(412)
      viewport.dispatchEvent(new Event(event))
      expect(frames.size).toBe(0)
      paint()
      expect(guide.hidden).toBe(true)
      expect(tick.style.opacity).toBe('')
      move(312)
      paint()
      expect(guide.hidden).toBe(false)
      expect(tick.style.opacity).toBe('0')
    }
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

  it('gives each visible image prompt a source-specific preview and opens its own message even without work history', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const source = (id: string) => ({ providerId: 'codex', nativeSessionId: 'native-' + id })
    vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
    const history = vi.spyOn(api.sessions, 'historyPage').mockImplementation(async ({ agentSessionId }) => ({
      agentSessionId, source: source(agentSessionId), items: [], nextCursor: null
    }))
    const photo = (id: string, at: number) => ({ ...message(id, 'one', at), authorHuman: true as const,
      content: id + ' @' + _hygiene_fixturePath('film-owner') + '/.agentmux/pasted/' + id + '.png' })
    const items = [photo('before', NOW - 2 * HOUR_MS), photo('after', NOW - HOUR_MS)]
    useAppStore.setState({ sessions: [agent('one')], timelines: { one: { agentSessionId: 'one', revision: 1, items } } })
    await agentCardConversationFixture(control => source(control.agentSessionId))
    const onSelect = vi.fn()
    await render(onSelect, [], 'one')
    const markers = () => [...container.querySelectorAll<HTMLButtonElement>('.recent-focus__message[data-image-source="Query"]')]
    await waitForConversation(() => expect(markers().length).toBe(2))
    const before = history.mock.calls.length, second = markers()[1]!
    expect(markers().map(m => m.dataset.messageRawId)).toEqual(['before', 'after'])
    expect(second.querySelector('.recent-focus__image-cut .timeline-film-still')).not.toBeNull()
    expect(second.querySelector('.recent-focus__voice-icon')).not.toBeNull()
    await act(async () => second.focus())
    const preview = document.querySelector('[role="tooltip"].recent-focus__event-preview')!
    expect(preview.querySelector('[data-cue-source="Query"] p')?.textContent).toBe('after')
    expect(preview.querySelector('.timeline-film-screen')).not.toBeNull()
    expect(preview.textContent).not.toContain('.agentmux/pasted')
    expect(history.mock.calls.length).toBe(before)
    expect(onSelect).not.toHaveBeenCalled()
    await act(async () => second.click())
    expect(document.querySelector('[role="dialog"][aria-label="Message"]')?.textContent).toContain('after')
  })

  it('places original messages at creation, previews without selection and selects the exact recipient on click', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const measure = observeRulerWidth()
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
    const tip = () => document.querySelector('[role="tooltip"].recent-focus__message-preview')
    expect(tip()?.textContent).toContain('Original message first')
    await act(async () => measure(34))
    expect(container.querySelector('[data-record-count="2"]')).not.toBeNull()
    expect(tip()).toBeNull()
    await act(async () => measure(300))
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
