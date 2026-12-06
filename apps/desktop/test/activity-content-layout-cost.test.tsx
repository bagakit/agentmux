// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConversationReadingRuler } from '../src/renderer/src/components/ConversationReadingRuler'
import { conversationRulerRecords } from '../src/renderer/src/lib/conversation-ruler'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import type { AgentTimelineItem } from '../src/shared/contracts'
import { createClientUiRoot } from './helpers/client-ui-render'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'
import { conversationPagePortFixture } from './helpers/conversation-page-port-fixture'
import { activityReadingProps } from './helpers/activity-reading-props'
import { inspectConversationConsumers } from '../src/renderer/src/lib/conversation-consumer-observation'
import { api } from '../src/renderer/src/lib/api'


let container: HTMLDivElement, root: ReturnType<typeof createClientUiRoot>
let source: Awaited<ReturnType<typeof conversationPagePortFixture>>
let resizes: { targets: Set<Element>; invoke(entries?: ResizeObserverEntry[]): void }[]
let registered: Element[]
let viewport: { targets: Set<Element>; show(node: Element): void }
const reference = { hostId: 'local', agentSessionId: 'reading-cost' }
const nativeSource = { providerId: 'codex', nativeSessionId: 'reading-cost-native' }
const originalItems: AgentTimelineItem[] = [
  { id: 'original-input', agentSessionId: 'reading-cost', kind: 'user_message', status: 'complete', source: 'user',
    createdAt: _historyFixtureEpoch(0, 0, 1), updatedAt: _historyFixtureEpoch(0, 0, 1), title: 'Original input', content: 'Original reading remains here.' },
  { id: 'original-reply', agentSessionId: 'reading-cost', kind: 'assistant_message', status: 'streaming', source: 'native-hook',
    createdAt: _historyFixtureEpoch(0, 0, 2), updatedAt: _historyFixtureEpoch(0, 0, 2), title: 'Original reply', content: 'The current reply.' }
]
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  resizes = []
  vi.stubGlobal('ResizeObserver', class {
    targets = new Set<Element>()
    constructor(callback: ResizeObserverCallback) { resizes.push({ targets: this.targets, invoke: (entries = []) => callback(entries, this) }) }
    observe(target: Element) { this.targets.add(target) }
    unobserve(target: Element) { this.targets.delete(target) }
    disconnect() { this.targets.clear() }
  })
  registered = []
  vi.stubGlobal('IntersectionObserver', class {
    targets = new Set<Element>()
    constructor(callback: IntersectionObserverCallback, readonly options?: IntersectionObserverInit) {
      if (options?.rootMargin === '-64px 0px 0px 0px') viewport = {
        targets: this.targets,
        show: node => callback([{ target: node, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
      }
    }
    observe(node: Element) {
      this.targets.add(node)
      if (this.options?.rootMargin === '-64px 0px 0px 0px') registered.push(node)
    }
    unobserve(node: Element) { this.targets.delete(node) }
    disconnect() { this.targets.clear() }
  })
  container = document.createElement('div'); document.body.append(container)
  root = createClientUiRoot(container)
  source = await conversationPagePortFixture(reference, nativeSource, async () => ({ agentSessionId: reference.agentSessionId,
    source: nativeSource, items: [], nextCursor: null }))
})
afterEach(async () => {
  await act(async () => root.unmount()); container.remove()
  document.getSelection()?.removeAllRanges()
  // Unmount starts the release. Keep its real RPC transport alive through the reply.
  try {
    await Promise.all(vi.mocked(api.conversation.releaseConversationView).mock.results.map(call => call.value))
  } finally {
    await source.close(); vi.restoreAllMocks(); vi.unstubAllGlobals()
  }
})
async function render(items: AgentTimelineItem[]) {
  const stream = await source.publishCaptured(items)
  await act(async () => root.render(<ActivityView {...activityReadingProps({ control: reference })} />))
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve() })
    expect(source.acceptedCaptured(stream), 'The original Reader must accept the exact persisted captured cut').toBe(true)
    const consumer = inspectConversationConsumers(reference).consumers.find(value => value.accepted?.checkpoint.frontier.cuts.some(cut =>
      cut.kind === 'captured' && cut.epoch === stream.epoch && cut.sequence === stream.sequence))
    expect(consumer).toMatchObject({ loading: false, inFlight: false, dirty: false, watch: { binding: false, bound: true } })
  }, { timeout: 3000, interval: 10 })
  return stream
}
function geometry() {
  const feed = container.querySelector<HTMLElement>('.activity-feed')!
  const tail = feed.querySelector<HTMLElement>('[data-conversation-reading-tail]')!
  expect(feed).not.toBeNull(); expect(tail).not.toBeNull()
  let height = 1000, top = 600, viewport = 400
  const writes: number[] = []
  const readViewportHeight = vi.fn(() => viewport)
  Object.defineProperties(feed, {
    clientHeight: { configurable: true, get: readViewportHeight },
    scrollHeight: { configurable: true, get: () => height },
    scrollTop: { configurable: true, get: () => top, set: value => { top = Math.max(0, Math.min(value, height - viewport)); writes.push(top) } }
  })
  feed.getBoundingClientRect = () => new DOMRect(0, 0, 600, viewport)
  const tailRect = vi.spyOn(tail, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, height - top, 600, 0))
  const scroll = async (position: number) => {
    await act(async () => { feed.scrollTop = position; feed.dispatchEvent(new Event('scroll')) })
  }
  return { feed, tail, tailRect, readViewportHeight, writes, scroll, grow() { height += 200 },
    setHeight(value: number, clientHeight = viewport) {
      height = value
      viewport = clientHeight
      top = Math.max(0, Math.min(top, height - viewport))
    } }
}
function revised(revision: number, content = originalItems[1]!.content) {
  return originalItems.map(item => ({ ...item, updatedAt: revision, ...(item.id === 'original-reply' ? { content } : {}) }))
}

it('does not measure the reading tail for duplicate publications dropped by the Store', async ({ task }) => {
  await render(originalItems)
  const view = geometry()
  const updates = 12
  for (let i = 0; i < updates; i++) await render(revised(3 + i))
  expect(view.tailRect, 'Unchanged content must not force reading layout before the signature decision').not.toHaveBeenCalled()
  expect(view.readViewportHeight, 'Rendering the ruler must reuse the observed reading position').not.toHaveBeenCalled()
  expect(view.writes).toHaveLength(0)
  expect(container.querySelector('.activity-feed')).toBe(view.feed)
  Object.assign(task.meta, { benchmark: { unchanged: {
    updates, viewportReads: view.readViewportHeight.mock.calls.length, tailReads: view.tailRect.mock.calls.length
  } } })
})

async function measureHeader(feed: HTMLElement) {
  const header = feed.querySelector<HTMLElement>('.activity-ruler')!
  const resize = resizes.find(owner => owner.targets.has(header))!
  const sizes = [{ blockSize: 64, inlineSize: 600 }]
  await act(async () => resize.invoke([{ target: header, borderBoxSize: sizes, contentBoxSize: sizes,
    devicePixelContentBoxSize: sizes, contentRect: new DOMRect(0, 0, 600, 64) }]))
}

it.for([0, 18])('keeps ruler registrations for real reply changes with %i earlier messages', async (earlier, { task }) => {
  const history = Array.from({ length: earlier }, (_, i) => ({ ...originalItems[0]!, id: 'prior-' + i, content: 'Earlier input ' + i }))
  let cut = await render([...history, ...originalItems])
  const view = geometry()
  await measureHeader(view.feed)
  const shells = [...view.feed.querySelectorAll<HTMLElement>('[data-segment-key]')]
  expect(shells).toHaveLength(earlier + 2)
  expect(new Set(registered)).toEqual(new Set(shells))
  const reply = shells.at(-1)!
  await act(async () => viewport.show(reply))
  expect(view.feed.querySelector('.activity-ruler__track')?.getAttribute('aria-valuenow')).toBe(String(shells.length))
  registered.length = 0
  const scans = vi.spyOn(view.feed, 'querySelectorAll')
  const write = vi.spyOn(view.feed.style, 'setProperty')
  const remove = vi.spyOn(view.feed.style, 'removeProperty')
  const updates = 3
  for (let update = 0; update < updates; update++) {
    const content = 'The current reply ' + update
    const next = await render([{ ...originalItems[1]!, content, updatedAt: _historyFixtureEpoch(0, 0, 3 + update) }])
    expect(next.epoch).toBe(cut.epoch)
    expect(next.sequence).toBe(cut.sequence + 1)
    expect(reply.textContent).toContain(content)
    expect(reply.isConnected).toBe(true)
    cut = next
  }
  const cost = {
    reobserved: registered.length,
    shellScans: scans.mock.results.filter(result => result.type === 'return' && Array.from(result.value).includes(shells[0]!)).length,
    writes: write.mock.calls.filter(([key]) => key === '--activity-ruler-height').length,
    clears: remove.mock.calls.filter(([key]) => key === '--activity-ruler-height').length
  }
  Object.assign(task.meta, { benchmark: { [`ruler-${shells.length}`]: { shells: shells.length, updates, ...cost } } })
  expect(cost).toEqual({ reobserved: 0, shellScans: 0, writes: 0, clears: 0 })
  expect(view.feed.querySelector('.activity-ruler__track')?.getAttribute('aria-valuenow')).toBe(String(shells.length))
  expect(view.feed.style.getPropertyValue('--activity-ruler-height')).toBe('64px')
})

it('remaps a visible shell without another intersection and retires replaced or hidden observers', async () => {
  const visibleShells = { current: null }
  const records = conversationRulerRecords(reference.agentSessionId, null, originalItems)
  const draw = async (capturedKeys: string[], key = 'original', enabled = true) => {
    await act(async () => root.render(<>
      <ConversationReadingRuler feedEl={container} sessionId={reference.agentSessionId} readingEnabled={enabled}
        rulerRecords={records} capturedKeys={capturedKeys} visibleShells={visibleShells} rulerWindow="all"
        onWindow={() => {}} selectedRecordId={null} selectRulerRecord={() => {}} hasMore={false}
        pending={false} activity={[]} describeSpeaker={undefined} tools={null} />
      <div key={key} data-segment-key="visible" />
    </>))
    return container.querySelector('[data-segment-key]')!
  }
  const ordinal = () => container.querySelector('.activity-ruler__in-view b')?.textContent
  const original = await draw(['visible', 'other'])
  await measureHeader(container)
  const initial = viewport
  expect(initial.targets.has(original)).toBe(true)
  await act(async () => initial.show(original))
  expect(ordinal()).toBe('1')
  const next = ['other', 'visible']
  expect(await draw(next)).toBe(original)
  expect(ordinal()).toBe('2')
  const replacement = await draw(next, 'replacement')
  expect(replacement).not.toBe(original)
  expect(initial.targets.has(original)).toBe(false)
  expect(initial.targets.has(replacement)).toBe(true)
  await act(async () => initial.show(original))
  expect(ordinal()).toBeUndefined()
  await act(async () => initial.show(replacement))
  expect(ordinal()).toBe('2')
  await draw(next, 'replacement', false)
  expect(initial.targets.size).toBe(0)
  expect(await draw(next, 'replacement')).toBe(replacement)
  expect(viewport).not.toBe(initial)
  expect(viewport.targets.has(replacement)).toBe(true)
  expect(ordinal()).toBe('2')
})

it('still measures and pins an actual growing tail while the original reader is following', async ({ task }) => {
  await render(originalItems)
  const view = geometry(); view.grow()
  await render(revised(_historyFixtureEpoch(0, 0, 3), 'The current reply grows in place.'))
  expect(view.feed.scrollTop).toBe(800)
  expect(view.writes).toEqual([800])
  expect(view.readViewportHeight).toHaveBeenCalledTimes(1)
  expect(view.tailRect).toHaveBeenCalledTimes(1)
  const observer = resizes.find(owner => owner.targets.has(view.feed))!
  const resizesAfterGrowth = 8
  for (let resize = 1; resize <= resizesAfterGrowth; resize++) {
    view.grow()
    await act(async () => observer.invoke())
    expect(view.feed.scrollTop).toBe(800 + resize * 200)
    expect(view.readViewportHeight).toHaveBeenCalledTimes(1 + resize)
    expect(view.tailRect).toHaveBeenCalledTimes(1 + resize)
  }
  expect(container.querySelector('.activity-feed')).toBe(view.feed)
  Object.assign(task.meta, { benchmark: { growing: {
    resizesAfterGrowth, viewportReads: view.readViewportHeight.mock.calls.length, tailReads: view.tailRect.mock.calls.length
  } } })
})

it('measures a growing loaded tail after Find stops following, then leaves later detached layout unmeasured', async () => {
  await render(originalItems)
  const view = geometry()
  const find = container.querySelector<HTMLButtonElement>('[aria-label="Find in loaded conversation"]')
  expect(find).not.toBeNull()
  await act(async () => find!.click())
  expect(container.querySelector('input[type="search"]')).not.toBeNull()
  view.tailRect.mockClear(); view.writes.length = 0; view.grow()
  await render(revised(_historyFixtureEpoch(0, 0, 3), 'The reply grows after Find opens.'))
  expect(view.tailRect.mock.calls.length, 'A reader that was still at the loaded tail needs one real layout update').toBeGreaterThan(0)
  expect(view.writes).toHaveLength(0); expect(view.feed.scrollTop).toBe(600)
  expect(container.querySelector('[data-message-tool-control="jump-to-latest"]')).not.toBeNull()
  view.tailRect.mockClear(); view.grow()
  await render(revised(_historyFixtureEpoch(0, 0, 4), 'The detached reply keeps growing while Find is open.'))
  expect(view.tailRect, 'Once detached from the loaded tail, later layout needs no unused tail measurement').not.toHaveBeenCalled()
  expect(view.writes).toHaveLength(0); expect(view.feed.scrollTop).toBe(600)
})

it('keeps an upward reader and original selection without measuring on continuing output', async () => {
  await render(originalItems)
  const view = geometry()
  // Consume the original programmatic mark, then deliver a real upward scroll.
  await view.scroll(600); await view.scroll(100)
  const body = view.feed.querySelector<HTMLElement>('.log-turn__body, .log-row__prose')!
  expect(body).not.toBeNull()
  const text = document.createTreeWalker(body, NodeFilter.SHOW_TEXT).nextNode()!
  const selection = document.getSelection()!, range = document.createRange()
  range.setStart(text, 1); range.setEnd(text, 5); selection.removeAllRanges(); selection.addRange(range)
  const selected = selection.toString(); expect(selected.length).toBeGreaterThan(0)
  view.tailRect.mockClear(); view.writes.length = 0; view.grow()
  for (let revision = 3; revision < 15; revision++) await render(revised(revision, 'The reply continues. '.repeat(revision)))
  expect(view.tailRect, 'Detached content updates must not force unused reading layout').not.toHaveBeenCalled()
  expect(view.writes).toHaveLength(0); expect(view.feed.scrollTop).toBe(100)
  expect(container.querySelector('.activity-feed')).toBe(view.feed)
  expect(selection.anchorNode).toBe(text); expect(selection.toString()).toBe(selected)
  expect(view.feed.querySelector('.log-turn__body, .log-row__prose')).toBe(body)
})

it('rechecks the loaded tail after real resize clamps a detached reader, preserving selection and detached intent', async () => {
  await render(originalItems)
  const view = geometry()
  await view.scroll(600); await view.scroll(100)
  expect(container.querySelector('[data-message-tool-control="jump-to-latest"]')).not.toBeNull()
  const body = view.feed.querySelector<HTMLElement>('.log-turn__body')!
  const text = document.createTreeWalker(body, NodeFilter.SHOW_TEXT).nextNode()!
  const selection = document.getSelection()!, range = document.createRange()
  range.setStart(text, 1); range.setEnd(text, 5); selection.removeAllRanges(); selection.addRange(range)
  const selected = selection.toString()
  const resize = async () => {
    const owners = resizes.filter(observer => observer.targets.has(view.feed))
    expect(owners).toHaveLength(1)
    await act(async () => owners[0]!.invoke())
  }
  const reads = vi.mocked(api.conversation.readAgentConversation).mock.calls.length
  const changes = vi.mocked(api.conversation.readConversationChanges).mock.calls.length
  view.tailRect.mockClear(); view.writes.length = 0; view.setHeight(450)
  await resize()
  expect(inspectConversationConsumers(reference).consumers[0]).toMatchObject({ error: null, sourceError: null, observationError: null })
  expect(view.feed.scrollTop).toBe(50)
  expect(view.tailRect.mock.calls.length).toBeGreaterThan(0)
  expect(container.querySelector('[data-message-tool-control="jump-to-latest"]')).toBeNull()
  view.setHeight(1000); await resize()
  expect(container.querySelector('[data-message-tool-control="jump-to-latest"]')).not.toBeNull()
  expect(vi.mocked(api.conversation.readAgentConversation)).toHaveBeenCalledTimes(reads)
  expect(vi.mocked(api.conversation.readConversationChanges)).toHaveBeenCalledTimes(changes)
  // The last line is still clipped despite being near the physical end.
  view.setHeight(480)
  view.tailRect.mockImplementation(() => new DOMRect(0, view.feed.scrollHeight - view.feed.scrollTop - 16, 600, 0))
  await resize()
  expect(container.querySelector('[data-message-tool-control="jump-to-latest"]')).not.toBeNull()
  // Expanding the viewport reveals the line while the bottom padding remains offscreen.
  view.setHeight(480, 414)
  await resize()
  expect(container.querySelector('[data-message-tool-control="jump-to-latest"]')).toBeNull()
  view.setHeight(1000); await resize()
  expect(container.querySelector('[data-message-tool-control="jump-to-latest"]')).not.toBeNull()
  view.tailRect.mockClear(); view.grow(); await resize()
  expect(view.tailRect, 'A real resize still far from the physical tail needs no loaded-tail measurement').not.toHaveBeenCalled()
  await render(revised(_historyFixtureEpoch(0, 0, 3), 'New output after the physical resize.'))
  expect(view.tailRect).not.toHaveBeenCalled(); expect(view.writes).toHaveLength(0)
  expect(view.feed.scrollTop).toBe(50); expect(selection.anchorNode).toBe(text); expect(selection.toString()).toBe(selected)
})
