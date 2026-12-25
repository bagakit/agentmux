import { fixtureData as _hygiene_fixtureData, fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import type { AgentSessionHistoryPage, AgentTimelineSnapshot } from '@agentmux/core'
import type { AppConfig, SessionSnapshot } from '../src/shared/contracts'
import * as UserMessages from '@agentmux/core/session-user-messages'
import { RecentFocusTimeline } from '../src/renderer/src/components/RecentFocusTimeline'
import { AgentAvatar } from '../src/renderer/src/components/AgentAvatar'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import * as MessageContext from '../src/renderer/src/lib/focus-message-context'
import * as RecordSummary from '../src/renderer/src/lib/focus-record-summary'
import * as WorkClips from '../src/renderer/src/lib/focus-work-clips'
import { deriveFocusProjectLanes } from '../src/renderer/src/lib/focus-project-lanes'
import type { AgentFocusHistoryEntry } from '../src/renderer/src/lib/agent-focus'
import { HOUR_MS } from '../src/renderer/src/lib/focus-time-window'
import { composerDOM } from './helpers/composer-dom-fixture'
import { waitForConversation } from './helpers/wait-for-conversation'
import { agentCardConversationFixture } from './helpers/agent-card-conversation-fixture'

const producer = _hygiene_fixtureData(JSON.parse(readFileSync('apps/desktop/scripts/fixtures/focus-timeline-hover-inspection/public-producer.json', 'utf8'))) as {
  schema: string; captured: AgentTimelineSnapshot; nativePage: AgentSessionHistoryPage; sessions: SessionSnapshot[]
  config: AppConfig; sessionId: string; senderId: string; now: number; agentNames: Record<string, string>
}
const dom = composerDOM(), NOW = producer.now, ID = producer.sessionId
const BODY = producer.captured.items[0]!.content!
// The sender has its own human input. Only the recipient's captured records
// have the shared body, and its native input is a separate unknown author.
const recipientMarkers = `[data-focus-timeline-id="${ID}"] .recent-focus__message`
const captured = { human: producer.captured.items[0]!, agent: producer.captured.items[1]!, unknown: producer.captured.items[2]! }
const marker = (role: keyof typeof captured = 'human') => dom.container.querySelector<HTMLButtonElement>(
  `${recipientMarkers}[data-message-raw-id="${captured[role].id}"][data-message-author="${role}"]`)!
const preview = () => document.querySelector<HTMLElement>('.recent-focus__message-preview')
const tooltip = () => document.querySelector<HTMLElement>('.recent-focus__message-preview[role="tooltip"]')
const contextPreview = () => document.querySelector<HTMLElement>('.recent-focus__context-preview')
const wait = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const enter = async (node: HTMLElement) => act(async () => node.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
const leave = async (node: HTMLElement, relatedTarget: EventTarget | null = null) => act(async () => node.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget })))
const click = async (node: HTMLElement) => act(async () => node.click())
const controls = () => [...dom.container.querySelectorAll<HTMLButtonElement>('[data-focus-window-control]')].filter(node => node.tagName === 'BUTTON')
let page: MockInstance<typeof api.sessions.historyPage>, catalog: MockInstance<typeof api.sessions.historySources>, timeline: MockInstance<typeof api.sessions.timeline>, projector: MockInstance<typeof UserMessages.projectSessionUserMessages>, image: MockInstance<typeof api.ui.readPastedImage>
const onSelect = vi.fn()
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); vi.setSystemTime(NOW)
  expect(producer.schema).toBe('agentmux.focus-author-public-producer.v1')
  const projected = UserMessages.projectSessionUserMessages({ agentSessionId: ID, timeline: producer.captured, historyPage: producer.nativePage })
  expect(projected.map(item => item.author.kind)).toEqual(['unknown', 'unknown', 'human', 'agent', 'unknown'])
  expect(new Set(projected.map(item => item.id)).size).toBe(5)
  // The execution MRU can select the sender while the actual main Context
  // remains the recipient. Never answer that Reader with the recipient's page.
  const source = (id: string) => id === ID ? producer.nativePage.source
    : { providerId: producer.nativePage.source.providerId, nativeSessionId: 'native-' + id }
  vi.spyOn(api.sessions, 'observeHistory').mockImplementation(async ({ agentSessionId }) => ({
    agentSessionId, source: source(agentSessionId), dispose() {}
  }))
  catalog = vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
  const sender: AgentTimelineSnapshot = { agentSessionId: producer.senderId, revision: 1, items: [{
    id: 'sender-input', agentSessionId: producer.senderId, kind: 'user_message', status: 'complete', source: 'user',
    createdAt: NOW - HOUR_MS, updatedAt: NOW - HOUR_MS, authorHuman: true, title: 'Sender prompt', content: 'Sender history'
  }] }
  timeline = vi.spyOn(api.sessions, 'timeline').mockImplementation(async ({ agentSessionId }) =>
    agentSessionId === ID ? producer.captured : sender)
  image = vi.spyOn(api.ui, 'readPastedImage').mockResolvedValue(null)
  projector = vi.spyOn(UserMessages, 'projectSessionUserMessages')
  onSelect.mockClear()
  useAppStore.setState({ config: producer.config, sessions: producer.sessions, agentNames: producer.agentNames,
    timelines: { [ID]: producer.captured, [producer.senderId]: sender }, agentComposerDrafts: { [ID]: 'Keep this draft' }, agentFocus: { execution: { sessionId: ID, history: [] }, pmo: { sessionId: null } } })
  // The fixture routes Core's native page reader through this controlled leaf.
  // The public conversation read, changes and observation stay on their real path.
  page = vi.spyOn(api.sessions, 'historyPage').mockImplementation(async ({ agentSessionId }) =>
    agentSessionId === ID ? producer.nativePage : { agentSessionId, source: source(agentSessionId), nextCursor: null, items: [] })
  await agentCardConversationFixture(control => source(control.agentSessionId))
})
// Restoring real time happens after composerDOM unmount has cancelled local timers.
afterEach(() => vi.useRealTimers())
async function render(entries: AgentFocusHistoryEntry[] = [], currentId: string | null = ID) {
  const contexts = createFocusProjectionSelector()(useAppStore.getState()).contexts.map(context => ({ ...context, detail: context.id === ID ? 'Reviewing the timeline interaction' : context.detail }))
  const lanes = deriveFocusProjectLanes(contexts, producer.config).map(lane => ({ ...lane, summary: 'Topic summary from the already-read snapshot' }))
  await dom.render(<><input aria-label="Late active input" defaultValue="Keep input" /><RecentFocusTimeline entries={entries} currentSessionId={currentId} contexts={contexts} lanes={lanes} onSelect={onSelect} /></>)
  // The native and captured openings may arrive in either order. Keep the
  // Reader's scheduled follow-up alive while the real IPC responses arrive.
  await waitForConversation(() => {
    act(() => { vi.advanceTimersByTime(51) })
    const rawId = currentId === ID ? producer.captured.items[0]!.id : 'sender-input'
    const ids = Array.from(dom.container.querySelectorAll<HTMLElement>(`[data-focus-timeline-id="${currentId}"] .recent-focus__message`), node => node.dataset.messageRawId)
    expect(ids).toContain(rawId)
    if (currentId === ID) expect(ids).toContain('native-timed')
    expect(vi.mocked(api.conversation.observeConversation).mock.settledResults.at(-1)?.type).toBe('fulfilled')
    expect(vi.mocked(api.conversation.readConversationChanges).mock.settledResults.at(-1))
      .toMatchObject({ type: 'fulfilled', value: { agentSessionId: currentId, more: false } })
  })
}
function selectedBody() {
  const body = preview()!.querySelector<HTMLElement>('.recent-focus__message-body')!
  expect(body).not.toBeNull()
  const text = body.querySelector('.log-turn__text')!.firstChild!
  const range = document.createRange(); range.selectNodeContents(text)
  document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range)
  expect(document.getSelection()!.toString()).toBe(BODY)
  return { body, range }
}
const counts = () => [page.mock.calls.length, catalog.mock.calls.length, timeline.mock.calls.length, projector.mock.calls.length,
  vi.mocked(api.conversation.readAgentConversation).mock.calls.length, vi.mocked(api.conversation.readConversationChanges).mock.calls.length,
  vi.mocked(api.conversation.observeConversation).mock.calls.length]

it('replaces only Focus avatar disclosure with the current Context/task/Topic facts and keeps default Executor disclosure', async () => {
  await render()
  const avatar = dom.container.querySelector<HTMLElement>(`[data-focus-timeline-id="${ID}"] .agent-avatar`)!
  expect(avatar).not.toBeNull()
  await act(async () => avatar.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })))
  expect(contextPreview()).toBeNull(); await wait(181)
  expect(contextPreview()!.textContent).toContain('Author project')
  expect(contextPreview()!.textContent).toContain('Reviewing the timeline interaction')
  expect(contextPreview()!.textContent).toContain('Topic summary from the already-read snapshot')
  expect(contextPreview()!.getAttribute('role')).toBe('tooltip')
  expect(document.querySelectorAll('.agent-identity-popover')).toHaveLength(1)
  expect(contextPreview()!.querySelectorAll('button, a, input')).toHaveLength(0)
  expect(avatar.getAttribute('aria-describedby')).toBe(contextPreview()!.id)
  await dom.render(<AgentAvatar label="Default consumer" providerId="claude" />)
  await dom.hover('.agent-avatar')
  expect(document.querySelector('[role="dialog"][aria-label="Executor details"]')!.textContent).toContain('Default consumer')
  expect(contextPreview()).toBeNull()
})

it('keeps historical identity and missing project distinct from the live Store Context with the same Session ID', async () => {
  await render([{ sessionId: 'retained-unknown', focusedAt: NOW - HOUR_MS }, { sessionId: producer.senderId, focusedAt: NOW - 2 * HOUR_MS,
    identity: { name: 'Observed archived reviewer', kind: 'agent', providerId: 'claude', hostId: 'local', workspacePath: _hygiene_fixturePath("observed"), project: { id: 'past-project', name: 'Observed project' } } }])
  // Remove only the current display projection; the Store still has the live name.
  const contexts = createFocusProjectionSelector()(useAppStore.getState()).contexts.filter(context => context.id === ID)
  await dom.render(<RecentFocusTimeline entries={[{ sessionId: producer.senderId, focusedAt: NOW - HOUR_MS,
    identity: { name: 'Observed archived reviewer', kind: 'agent', providerId: 'claude', hostId: 'local', workspacePath: _hygiene_fixturePath("observed"), project: { id: 'past-project', name: 'Observed project' } } }]} currentSessionId={ID} contexts={contexts} onSelect={onSelect} />)
  const observed = dom.container.querySelector<HTMLElement>(`[data-focus-timeline-id="${producer.senderId}"] .agent-avatar`)!
  expect(observed.querySelector('[data-agent-provider="claude"]')).not.toBeNull()
  await act(async () => observed.focus())
  expect(contextPreview()!.textContent).toContain('Observed project')
  expect(contextPreview()!.textContent).toContain('Observed archived reviewer')
  await dom.render(<RecentFocusTimeline entries={[{ sessionId: producer.senderId, focusedAt: NOW - HOUR_MS }]} currentSessionId={ID} contexts={contexts} onSelect={onSelect} />)
  const avatar = dom.container.querySelector<HTMLElement>(`[data-focus-timeline-id="${producer.senderId}"] .agent-avatar`)!
  await act(async () => avatar.focus())
  expect(contextPreview()!.textContent).toContain('Project not recorded')
  expect(contextPreview()!.textContent).not.toContain('Author project')
  expect(contextPreview()!.textContent).not.toContain('Known sender')
  expect(contextPreview()!.textContent).toContain('Current state not recorded')
})

it('cancels a fly-by and lets pointer cross to a passive quick summary without stealing focus or fetching content', async () => {
  await render(); const target = marker(), input = dom.container.querySelector<HTMLInputElement>('input[aria-label="Late active input"]')!
  const nearby = vi.spyOn(MessageContext, 'focusMessageContext')
  await act(async () => input.focus()); const before = counts()
  await enter(target); await wait(100); await leave(target); await wait(220)
  expect(tooltip()).toBeNull(); expect(nearby).not.toHaveBeenCalled()
  await enter(target); await wait(181)
  expect(nearby).toHaveBeenCalledTimes(1)
  const quick = tooltip()!; expect(quick).not.toBeNull()
  expect(quick.querySelector('.recent-focus__message-excerpt')?.textContent).toBe(BODY)
  expect(quick.querySelector('.recent-focus__message-caption')?.textContent).toContain('Recipient worker')
  expect(quick.querySelectorAll('.log-turn, button, a, input, [tabindex]')).toHaveLength(0)
  expect(quick.querySelector('header strong')!.textContent).toBe('You')
  expect(quick.querySelectorAll('time')).toHaveLength(1)
  expect(target.getAttribute('aria-describedby')).toBe(quick.id)
  // Chromium dispatches Pointer enter before the marker's Mouse leave.
  // Canceling only on Pointer enter lets that later Mouse leave close the panel.
  await act(async () => {
    target.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: quick }))
    quick.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: target }))
    target.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: quick }))
    quick.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: target }))
  })
  await wait(200); expect(tooltip()).toBe(quick); expect(document.activeElement).toBe(input)
  expect(counts()).toEqual(before); expect(image).not.toHaveBeenCalled()
})

it.for([4, 24])('only prepares the group that opens when crossing %i simultaneous inputs', async (count, { onTestFinished }) => {
  // Give the real ruler a width so that its production marker layout merges the crowded inputs.
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly deliver: ResizeObserverCallback) {}
    observe(target: Element) {
      if (!target.matches('.recent-focus__time-scale, .recent-focus__tick > time')) return
      const size = { inlineSize: target.matches('time') ? 40 : 864, blockSize: 18 }
      this.deliver([{ target, contentRect: new DOMRect(0, 0, size.inlineSize, size.blockSize),
        borderBoxSize: [size], contentBoxSize: [size], devicePixelContentBoxSize: [size] }], this)
    }
    unobserve() {}
    disconnect() {}
  })
  onTestFinished(() => { vi.unstubAllGlobals() })
  const at = NOW - 15 * 60_000
  const inputs = Array.from({ length: count }, (_, i) => ({
    ...producer.captured.items[0]!, id: 'prompt:dense-' + i, content: 'Review input ' + i, createdAt: at, updatedAt: at
  }))
  const captured = { ...producer.captured, revision: producer.captured.revision + count, items: [...producer.captured.items, ...inputs] }
  useAppStore.setState({ timelines: { [ID]: captured } })
  await render()
  const group = dom.container.querySelector<HTMLButtonElement>('.recent-focus__message--group')!
  const size = Number(group.dataset.recordCount)
  expect(size).toBeGreaterThanOrEqual(count - 1)
  const summarize = vi.spyOn(RecordSummary, 'focusReaderExcerpt')
  const nearby = vi.spyOn(MessageContext, 'focusMessageContext')
  const story = vi.spyOn(WorkClips, 'focusClipStory')
  const before = counts()
  for (let i = 0; i < 12; i++) {
    await enter(group); await leave(group)
    await enter(marker()); await leave(marker())
  }
  await enter(group); await wait(179)
  expect(nearby).not.toHaveBeenCalled()
  expect(story).not.toHaveBeenCalled()
  expect(summarize).not.toHaveBeenCalled()
  expect(preview()).toBeNull()
  await wait(2)
  expect(story).not.toHaveBeenCalled()
  expect(nearby).not.toHaveBeenCalled()
  const list = () => document.getElementById(group.getAttribute('aria-controls')!)!
  expect(list().getAttribute('role')).toBe('listbox')
  const rows = list().querySelectorAll('[role="option"]')
  expect(rows.length).toBeGreaterThan(1)
  expect(rows.length).toBeLessThanOrEqual(Math.min(12, size))
  expect(summarize).toHaveBeenCalled()
  expect(new Set(summarize.mock.calls.map(([item]) => item.id)).size).toBeLessThanOrEqual(12)
  const selected = () => document.getElementById(list().getAttribute('aria-activedescendant')!)!
  expect(selected().getAttribute('aria-posinset')).toBe(String(size))
  expect(selected().getAttribute('aria-setsize')).toBe(String(size))
  expect(selected().textContent).toContain('Review input ' + (count - 1))
  expect(counts()).toEqual(before)
  const popover = preview()!
  vi.spyOn(popover, 'getBoundingClientRect').mockReturnValue(new DOMRect(300, 110, 400, 290))
  await act(async () => group.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, clientX: 480, clientY: 700 })))
  for (let y = 660; y > 400; y -= 40) {
    document.dispatchEvent(new PointerEvent('pointermove', { clientX: 480, clientY: y }))
    await wait(64)
    expect(preview()).toBe(popover)
  }
  await enter(popover); await wait(170)
  expect(preview()).toBe(popover)
  await leave(popover); await wait(170)
  expect(preview()).toBeNull()
  const press = (key: string) => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
  await act(async () => group.focus())
  expect(preview()!.dataset.eventKind).toBe('messages')
  await press('ArrowDown')
  expect(document.activeElement).toBe(list())
  expect(selected().getAttribute('aria-posinset')).toBe('1')
  await press('Escape')
  expect(document.activeElement).toBe(group)
  expect(preview()).toBeNull()
  await press('ArrowUp')
  expect(document.activeElement).toBe(list())
  expect(selected().textContent).toContain('Review input ' + (count - 2))
  expect(counts()).toEqual(before)
  await press('Enter')
  expect(preview()!.querySelector('[aria-label="Available conversation records"]')).not.toBeNull()
  expect(preview()!.querySelector('[data-record-preview-id]')!.textContent).toContain('Review input ' + (count - 2))
  await press('Escape')
  expect(document.activeElement).toBe(group)
  expect(preview()).toBeNull()
})

it('shows the configured author and both nearby voices without fetching or activating on hover', async () => {
  const avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAwUBAScY42YAAAAASUVORK5CYII='
  const at = NOW - 20 * 60_000, repliedAt = NOW - 10 * 60_000
  const query = { ...producer.captured.items[0]!, id: 'prompt:review', content: 'Review the release notes', createdAt: at, updatedAt: at }
  const reply = { id: 'review-reply', agentSessionId: ID, kind: 'assistant_message' as const, source: 'native-hook' as const, status: 'complete' as const,
    title: 'Review', content: 'I reviewed the release notes', authorAgentSessionId: ID, createdAt: repliedAt, updatedAt: repliedAt }
  const captured = { ...producer.captured, revision: producer.captured.revision + 2, items: [...producer.captured.items, query, reply] }
  useAppStore.setState({ config: { ...producer.config, profile: { displayName: 'Bao', about: '', shareWithAgents: false, avatar } },
    timelines: { [ID]: captured } })
  await render()
  const target = dom.container.querySelector<HTMLElement>('[data-message-raw-id="prompt:review"]')!
  expect(target.querySelector('.conversation-avatar--human img')?.getAttribute('src')).toBe(avatar)
  const before = counts()
  await enter(target); await wait(181)
  const quick = tooltip()!
  expect(quick.querySelector('header strong')?.textContent).toBe('Bao')
  expect(quick.querySelector('header img')?.getAttribute('src')).toBe(avatar)
  expect(quick.querySelector('.recent-focus__message-excerpt')?.textContent).toBe(query.content)
  const earlier = quick.querySelector('[data-nearby-record="earlier"]')!
  const later = quick.querySelector('[data-nearby-record="later"]')!
  expect(earlier.querySelector('strong')?.textContent).toBe('Bao')
  expect(earlier.querySelector('img')?.getAttribute('src')).toBe(avatar)
  expect(earlier.querySelector('p')?.textContent).toBe(BODY)
  expect([...quick.querySelectorAll('[data-nearby-record] strong')].map(node => node.textContent))
    .toEqual(['Bao', 'Known sender', 'Recipient worker'])
  expect(later.querySelector('strong')?.textContent).toBe('Recipient worker')
  expect(later.querySelector('[data-executor-id="claude"]')).not.toBeNull()
  expect(later.querySelector('p')?.textContent).toBe(reply.content)
  await leave(target, quick); await enter(quick); await wait(250)
  expect(tooltip()).toBe(quick)
  expect(counts()).toEqual(before)
  expect(image).not.toHaveBeenCalled()
  expect(onSelect).not.toHaveBeenCalled()
})

it('pins the common body once, preserves DOM and selection while another marker is hovered, and changes only on explicit click', async () => {
  await render(); const human = marker('human'), agent = marker('agent')
  await click(human); const pinned = preview()!, { body } = selectedBody()
  expect(pinned.getAttribute('role')).toBe('dialog')
  expect(pinned.querySelectorAll('.log-turn__who')).toHaveLength(1)
  expect(pinned.querySelectorAll('.log-turn__time')).toHaveLength(1)
  expect(pinned.querySelectorAll('header time')).toHaveLength(0)
  await enter(agent); await wait(181); await leave(agent); await wait(200)
  expect(preview()).toBe(pinned); expect(pinned.querySelector('.recent-focus__message-body')).toBe(body)
  expect(document.getSelection()!.toString()).toBe(BODY)
  expect(body.dataset.recordPreviewId).toBe(human.dataset.messageId)
  expect(body.dataset.inputPreviewId).toBe(`captured:${human.dataset.messageRawId}`)
  await click(agent)
  const next = preview()!.querySelector<HTMLElement>('.recent-focus__message-body')!
  expect(next.dataset.recordPreviewId).toBe(agent.dataset.messageId)
  expect(next.dataset.inputPreviewId).toBe(`captured:${agent.dataset.messageRawId}`)
})

it('presents all three recorded speakers and uses explicit sender navigation only for an Agent', async () => {
  await render()
  const markers = [...dom.container.querySelectorAll<HTMLButtonElement>(recipientMarkers)]
  expect(markers.map(node => node.dataset.messageRawId)).toEqual([...producer.captured.items.map(item => item.id), 'native-timed'])
  expect(markers.map(node => node.dataset.messageAuthor)).toEqual(['human', 'agent', 'unknown', 'unknown'])
  for (const role of ['human', 'agent', 'unknown'] as const) {
    const target = marker(role)
    await click(target); await wait(1); const node = preview()!
    expect(node.dataset.previewMessageId).toBe(target.dataset.messageId)
    // Recorded identities stay distinct even when several texts are equal.
    expect(node.dataset.messageAuthor).toBe(role)
    expect(node.querySelector('.log-turn')!.getAttribute('data-speaker-role')).toBe(role)
    if (role === 'unknown') expect(node.querySelector('.log-turn__who')!.textContent).toBe('Author unknown')
    expect(node.querySelectorAll('.recent-focus__sender-link')).toHaveLength(role === 'agent' ? 1 : 0)
    if (role === 'agent') {
      expect(node.querySelector('.recent-focus__sender-run')!.textContent).toContain('Sender Run not recorded')
      expect(onSelect.mock.calls.every(([id]) => id === ID)).toBe(true)
      onSelect.mockClear()
      await click(node.querySelector<HTMLElement>('.recent-focus__sender-link')!)
      expect(onSelect).toHaveBeenCalledExactlyOnceWith(producer.senderId)
    }
  }
})

it('shows an image-only raw input as a nonempty quick summary without reading or creating the image', async () => {
  const raw: AgentSessionHistoryPage = { ...producer.nativePage, items: [...producer.nativePage.items, { id: 'resource-only', kind: 'user-message', startedAt: NOW - 12 * 60_000,
    contentParts: [{ kind: 'resource', resourceType: 'image', reference: _hygiene_fixturePath("recorded/design.png"), label: 'Design preview image' }] }] }
  page.mockResolvedValue(raw); await render()
  const target = dom.container.querySelector<HTMLElement>('[data-message-raw-id="resource-only"]')!
  expect(target).not.toBeNull(); await enter(target); await wait(181)
  const excerpt = tooltip()!.querySelector('.recent-focus__message-excerpt')
  expect(excerpt).not.toBeNull(); expect(excerpt!.textContent).toBe('Design preview image')
  expect(tooltip()!.querySelectorAll('img')).toHaveLength(0); expect(image).not.toHaveBeenCalled()
})

it('keyboard inspection is immediate, Escape respects a later active input, and closing cancels a pending open', async () => {
  await render(); const target = marker(), input = dom.container.querySelector<HTMLInputElement>('[aria-label="Late active input"]')!
  await act(async () => target.focus()); expect(tooltip()).not.toBeNull()
  await click(target); expect(preview()!.getAttribute('role')).toBe('dialog')
  await act(async () => input.focus())
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(preview()).toBeNull(); expect(document.activeElement).toBe(input)
  await enter(marker('agent')); await click(controls().find(node => node.getAttribute('aria-label') === 'Next focus window')!)
  await dom.click('[aria-label="Collapse focus history"]'); await wait(200)
  expect(preview()).toBeNull(); expect(useAppStore.getState().agentComposerDrafts[ID]).toBe('Keep this draft')
})

it('Context/Run replacement and unmount discard late quick opens rather than reviving old records', async () => {
  await render(); await enter(marker()); await render([], producer.senderId); await wait(200)
  expect(preview()).toBeNull()
  await render(); await enter(marker())
  await act(async () => useAppStore.setState({ sessions: producer.sessions.map(item => item.kind === 'agent' && item.id === ID ? { ...item, control: { ...item.control, run: { runId: 'new-observed-run' } } } : item) }))
  await render(); await wait(200); expect(preview()).toBeNull()
  await enter(marker()); await dom.render(null); await wait(200); expect(preview()).toBeNull()
})

it('hidden documents and Escape during a pending intent cancel both message and avatar timers', async () => {
  await render(); const target = marker()
  await enter(target)
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await wait(200); expect(preview()).toBeNull()
  const avatar = dom.container.querySelector<HTMLElement>(`[data-focus-timeline-id="${ID}"] .agent-avatar`)!
  await act(async () => avatar.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })))
  await enter(target)
  const original = Object.getOwnPropertyDescriptor(document, 'visibilityState')
  try {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange'))); await wait(200)
    expect(preview()).toBeNull(); expect(contextPreview()).toBeNull()
  } finally {
    if (original) Object.defineProperty(document, 'visibilityState', original)
    else delete (document as unknown as { visibilityState?: string }).visibilityState
  }
})

it('200 quick passes and 200 viewport updates leave catalog/page/timeline/projector counts unchanged and keep the pinned body', async () => {
  await render(); const target = marker(); await click(target); const { body } = selectedBody()
  const nearby = vi.spyOn(MessageContext, 'focusMessageContext')
  const before = counts()
  expect(page.mock.calls.length).toBeGreaterThan(0)
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(ID)
  onSelect.mockClear()
  // Window changes only filter the established Reader frame.
  await click(controls().find(node => node.getAttribute('aria-label') === 'Next focus window')!)
  await click(controls().find(node => node.getAttribute('aria-label') === 'Previous focus window')!); await wait(1)
  expect(counts()).toEqual(before)
  for (let i = 0; i < 200; i++) {
    await enter(marker('agent')); await leave(marker('agent'))
  }
  expect(nearby).not.toHaveBeenCalled()
  for (let i = 0; i < 200; i++) {
    const next = controls().find(node => node.getAttribute('aria-label') === (i % 2 ? 'Previous focus window' : 'Next focus window'))!
    await click(next)
  }
  await wait(200)
  expect(counts()).toEqual(before)
  expect(preview()!.querySelector('.recent-focus__message-body')).toBe(body)
  expect(document.getSelection()!.toString()).toBe(BODY)
  expect(onSelect).not.toHaveBeenCalled(); expect(image).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts[ID]).toBe('Keep this draft')
})
