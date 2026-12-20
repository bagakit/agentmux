// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentTimelineItem } from '@agentmux/core'
import { FocusRelations } from '../src/renderer/src/components/FocusCardRelations'
import { RecentFocusTimeline } from '../src/renderer/src/components/RecentFocusTimeline'
import { api } from '../src/renderer/src/lib/api'
import { compactCapturedTimeline } from '../src/renderer/src/lib/captured-timeline-presentation'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { focusContextIdentityKey } from '../src/renderer/src/lib/focus-context-identity'
import { HOUR_MS } from '../src/renderer/src/lib/focus-time-window'
import type { FocusTimelineMail } from '../src/renderer/src/lib/focus-timeline-mail'
import { matchFocusClipMail } from '../src/renderer/src/lib/focus-work-clips'
import type { FocusWorkInterval } from '../src/renderer/src/lib/focus-work-history'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

const span: FocusWorkInterval = { startAt: 10, endAt: 30, end: 'state-change', startKnown: true, run: { runId: 'original' } }
function sent(at: number, runId = 'original'): FocusTimelineMail {
  return { direction: 'sent', at, runId, peer: 'Review', excerpt: 'Revision ' + at, key: String(at) }
}

it('requires an exact Run and unique known interval, including the start but excluding the end', () => {
  const next: FocusWorkInterval = { ...span, end: 'run-ended', startAt: 30, endAt: 70 }
  const messages = [sent(9), sent(10), sent(20, 'wrong'), sent(21, ''), sent(30), sent(51), sent(NaN)]
  const matched = matchFocusClipMail([next, span], messages, 50)
  expect(matched.get(span)?.entries).toEqual([sent(10)])
  expect(matched.get(next)?.entries).toEqual([sent(30)])
  expect(matchFocusClipMail([span, { ...span, startAt: 9 }], messages, 50).has(span)).toBe(false)
  for (const end of ['current', 'unknown', 'observation-gap'] as const) {
    expect(matchFocusClipMail([{ ...span, end }], messages, 50).size).toBe(0)
  }
  expect(matchFocusClipMail([{ ...span, startKnown: false }], messages, 50).size).toBe(0)
})

it('keeps the latest outgoing excerpt and a bounded reading order even when the last record was incoming', () => {
  const messages = Array.from({ length: 18 }, (_, i) => sent(10 + i)).reverse()
  const receipt = { ...sent(29), direction: 'received' as const, excerpt: 'From another agent' }
  const clip = matchFocusClipMail([span], [receipt, ...messages], 50).get(span)!
  expect(clip.count).toBe(18)
  expect(clip.latest).toEqual(sent(27))
  expect(clip.entries.map(entry => entry.at)).toEqual([10, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27])
})

describe('mail on an otherwise empty work clip', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const dom = composerDOM()
  const sender = { ...composerSession('builder'), label: 'Build' }
  const peer = { ...composerSession('reviewer'), label: 'Review' }
  const sessions = [sender, peer], agentNames = { [sender.id]: sender.label, [peer.id]: peer.label }
  const now = Date.now(), start = now - 2.5 * HOUR_MS, receivedAt = now - HOUR_MS
  const messageId = 'Fg24QwfXd001'
  const input: AgentTimelineItem = {
    id: 'request', agentSessionId: peer.id, authorAgentSessionId: sender.id, publicContent: 'confirmed',
    kind: 'user_message', source: 'user', status: 'complete', createdAt: receivedAt, updatedAt: receivedAt,
    title: 'Input', content: 'Check **alignment**',
    inputRef: { kind: 'message', messageId, agentSessionId: peer.id, expectedRun: peer.control.run }
  }
  function work(session: typeof sender, at: number, items: AgentTimelineItem[] = []) {
    const agentSessionId = session.id
    const event = (state: 'working' | 'done', time: number): AgentTimelineItem => ({
      agentSessionId, id: state, title: state, kind: 'lifecycle', status: 'complete', source: 'acp',
      createdAt: time, updatedAt: time, activityState: { state, run: session.control.run, stateEnteredAt: time,
        ...(state === 'done' && { previousObservationId: 'working' }) }
    })
    return { agentSessionId, revision: 1, items: [event('working', at), ...items, event('done', at + HOUR_MS)] }
  }
  const clip = (id: string) => dom.container.querySelector<HTMLButtonElement>(`[data-focus-timeline-id="${id}"] .recent-focus__working`)!
  const preview = (button: HTMLButtonElement) => document.getElementById(button.getAttribute('aria-describedby')!)!

  async function show() {
    const from = focusContextIdentityKey(sender.hostId, sender.id), to = focusContextIdentityKey(peer.hostId, peer.id)
    const run = vi.fn(() => sender.control.run.runId)
    const message = { from, key: 'original', messageId, at: start, senderSessionId: sender.id,
      recipientSessionId: peer.id, get senderRunId() { return run() } }
    const edges = [{ kind: 'communication' as const, from, to, sender: sender.label, recipient: peer.label,
      sent: 1, received: 0, messages: [message], coverage: 'Loaded message window' }]
    const timelines = { [sender.id]: work(sender, start), [peer.id]: work(peer, receivedAt - HOUR_MS / 4, [input]) }
    const contexts = createFocusProjectionSelector()({ sessions, timelines, agentNames, config: composerConfig, scratchTopicSnapshots: {} }).contexts
    useAppStore.setState({ sessions, timelines, agentNames, focusTimelineWindow: { hours: 4, anchor: now } })
    vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
    const onSelect = vi.fn(), read = vi.spyOn(api.sessions, 'readMessage')
    await dom.render(<FocusRelations.Provider value={{ edges, cards: true, notice: null, setTracks() {} }}>
      <RecentFocusTimeline contexts={contexts} entries={[]} currentSessionId={null} onSelect={onSelect} />
    </FocusRelations.Provider>)
    return { onSelect, read, run, timelines }
  }
  it('distinguishes a delayed receipt, keeps focus through narrowing and never reads a body during inspection', async () => {
    let resize: (width: number) => void
    vi.stubGlobal('ResizeObserver', class {
      private elements = new Set<Element>()
      constructor(private callback: ResizeObserverCallback) {}
      observe(element: Element) {
        this.elements.add(element)
        if (element.matches('.recent-focus__time-scale')) resize = width => {
          const entries = [...this.elements].map(target => ({
            target, borderBoxSize: [{ inlineSize: target === element ? width : 48, blockSize: 18 }]
          })) as unknown as ResizeObserverEntry[]
          this.callback(entries, this as unknown as ResizeObserver)
        }
      }
      unobserve(target: Element) { this.elements.delete(target) }
      disconnect() { this.elements.clear() }
    })
    const { onSelect, read, run } = await show()
    await act(async () => resize(1000))
    const outgoing = clip(sender.id), incoming = clip(peer.id)
    expect(outgoing.textContent).toContain('Check alignment')
    expect(outgoing.querySelector('strong')?.textContent).toBe('alignment')
    expect(incoming.textContent).toBe('1 received')
    expect(incoming.getAttribute('aria-label')).not.toContain('alignment')
    await act(async () => incoming.focus())
    expect(preview(incoming).textContent).toContain('Received from Build')
    expect(preview(incoming).textContent).toContain('Check alignment')
    expect(preview(incoming).querySelector('.recent-focus__story-recap')).toBeNull()
    await act(async () => outgoing.focus())
    expect(preview(outgoing).textContent).toContain('Sent to Review')
    expect(preview(outgoing).textContent).toContain('Check alignment')
    const reads = run.mock.calls.length
    expect(reads).toBeGreaterThan(0)
    await act(async () => resize(310))
    expect(outgoing.textContent).toBe('Check alignment')
    expect(incoming.textContent).toBe('1')
    await act(async () => resize(120))
    expect(outgoing.textContent).toBe('1')
    expect(outgoing.querySelector('[data-semantic-icon="conversation.outgoing"]')).not.toBeNull()
    await act(async () => resize(24))
    expect(outgoing.childElementCount).toBe(0)
    expect(document.activeElement).toBe(outgoing)
    expect(outgoing.getAttribute('aria-label')).toContain('1 sent message')
    expect(preview(outgoing).textContent).toContain('Check alignment')
    expect(run.mock.calls.length).toBe(reads)
    expect(read).not.toHaveBeenCalled()
    expect(onSelect).not.toHaveBeenCalled()
    await act(async () => outgoing.click())
    expect(onSelect).toHaveBeenCalledWith(sender.id)
  })

  it('retains original content priority and drops a stale paired excerpt when the input is no longer eligible', async () => {
    const { timelines } = await show()
    const outgoing = clip(sender.id)
    expect(outgoing.textContent).toContain('Check alignment')
    const prompt: AgentTimelineItem = { id: 'question', agentSessionId: sender.id, kind: 'user_message', source: 'user',
      authorHuman: true, status: 'complete', title: 'Question', content: 'Original question', createdAt: start + 1, updatedAt: start + 1 }
    await act(async () => useAppStore.setState({ timelines: { ...timelines,
      [sender.id]: { ...work(sender, start, [prompt]), revision: 2 } } }))
    expect(outgoing.textContent).toBe('Original question')
    await act(async () => outgoing.focus())
    expect(preview(outgoing).textContent).not.toContain('Check alignment')
    await act(async () => useAppStore.setState({ timelines }))
    expect(outgoing.textContent).toContain('Check alignment')
    await act(async () => { outgoing.blur(); outgoing.focus() })
    expect(preview(outgoing).textContent).toContain('Check alignment')
    const replacement = { ...work(peer, receivedAt - HOUR_MS / 4, [{ ...input }]), revision: 2 }
    await act(async () => useAppStore.setState({ timelines: { ...timelines, [peer.id]: replacement } }))
    expect(preview(outgoing).textContent).toContain('Check alignment')
    const compact = compactCapturedTimeline({ ...timelines[peer.id]!, revision: 3 }, peer.workspacePath)
    await act(async () => useAppStore.setState({ timelines: { ...timelines, [peer.id]: compact } }))
    expect(outgoing.textContent).toBe('Activity')
    expect(outgoing.getAttribute('aria-describedby')).toBeNull()
    expect(clip(peer.id).textContent).toBe('Activity')
  })
})
