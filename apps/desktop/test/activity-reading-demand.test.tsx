import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Root } from 'react-dom/client'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import { createClientUiRoot } from './helpers/client-ui-render'
import { api } from '../src/renderer/src/lib/api'
import * as conversationRecords from '@agentmux/client-ui/conversation-records'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import { markProgrammaticReadingScroll } from '@agentmux/client-ui/reading-scroll'
import { conversationPagePortFixture } from './helpers/conversation-page-port-fixture'
import { inspectConversationConsumers } from '../src/renderer/src/lib/conversation-consumer-observation'

let root: Root, host: HTMLDivElement
const records = [{ id: 'retained-original-input', agentSessionId: 'reading-owner', kind: 'user_message' as const,
  source: 'user' as const, content: 'Original retained input', title: 'Input', status: 'complete' as const, createdAt: 1, updatedAt: 1 }]
const nativeHandle = { kind: 'provider' as const, providerId: 'codex', sessionId: 'source-a', transcriptPath: _hygiene_fixturePath("fixture/source-a") }
const page = { agentSessionId: 'reading-owner', source: { providerId: 'codex', nativeSessionId: 'source-a' }, items: [], nextCursor: null }
const reference = { hostId: 'local', agentSessionId: 'reading-owner', run: { runId: 'original-run' } }
const observerTargets = new Set<Element>()
let observerBuilds = 0
let source: Awaited<ReturnType<typeof conversationPagePortFixture>>
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  observerBuilds = 0; observerTargets.clear()
  vi.stubGlobal('IntersectionObserver', class {
    targets = new Set<Element>()
    constructor() { observerBuilds++ }
    observe(node: Element) { this.targets.add(node); observerTargets.add(node) }
    unobserve(node: Element) { this.targets.delete(node); observerTargets.delete(node) }
    disconnect() { for (const node of this.targets) observerTargets.delete(node); this.targets.clear() }
  })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  source = await conversationPagePortFixture(reference, page.source, async () => page)
  await source.publishCaptured(records)
  Element.prototype.scrollIntoView = vi.fn()
  host = document.createElement('div'); document.body.append(host); root = createClientUiRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); window.getSelection()?.removeAllRanges(); await source.close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function render(enabled: boolean, facts = { nativeHandle }) {
  await act(async () => root.render(<ActivityView sessionId="reading-owner" executionHostId={reference.hostId} capability="complete-events"
    conversationReading={{ reference, identity: 'original-run', enabled, nativeSourceFacts: facts }} />))
  if (enabled) await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve() })
    const original = conversationMessageSourceKey(reference.agentSessionId, { kind: 'captured', recordId: records[0]!.id })
    expect([...host.querySelectorAll<HTMLElement>('[data-message-source-key]')]
      .some(node => node.dataset.messageSourceKey === original)).toBe(true)
    const consumer = inspectConversationConsumers(reference).consumers[0]
    expect(consumer?.loading).toBe(false); expect(consumer?.inFlight).toBe(false)
    expect(consumer?.dirty).toBe(false); expect(consumer?.watch.binding).toBe(false)
    expect(consumer?.watch.bound).toBe(true)
  })
}
it.each([1, 24])('a retained hidden reading body keeps its original DOM and Range without scanning %i captured records or measuring geometry', async count => {
  await source.publishCaptured(Array.from({ length: count - 1 }, (_, i) => ({
    ...records[0]!, id: `sibling-${i}`, content: `Sibling ${i}`, createdAt: i + 2, updatedAt: i + 2,
  })))
  const project = vi.spyOn(conversationRecords, 'projectConversationWindow')
  await render(true)
  const feed = host.querySelector<HTMLElement>('.activity-feed')!
  expect(feed).not.toBeNull(); expect(project).toHaveBeenCalled(); expect(observerBuilds).toBeGreaterThan(0)
  const textWalker = document.createTreeWalker(feed, NodeFilter.SHOW_TEXT)
  let original: Node | null = null
  while (textWalker.nextNode()) if (textWalker.currentNode.textContent?.includes('Original retained input')) { original = textWalker.currentNode; break }
  expect(original).not.toBeNull()
  const range = document.createRange(); range.setStart(original!, 0); range.setEnd(original!, 8); window.getSelection()!.addRange(range)
  feed.scrollTop = 37
  await render(false)
  expect(observerTargets.size).toBe(0)
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
  const add = vi.spyOn(feed, 'addEventListener')
  const reads = vi.mocked(api.conversation.readAgentConversation); reads.mockClear()
  source.nativeRead.mockClear()
  // A lookup of the accepted frame is cheap. Count access to the rows that built it.
  const frame = project.mock.results.at(-1)!.value
  expect(frame.records).toHaveLength(count)
  expect(frame.originalRecords).toHaveLength(count)
  const readsByField = { id: 0, source: 0 }
  for (const field of ['id', 'source'] as const) {
    for (const row of field === 'id' ? frame.records : frame.originalRecords) {
      const value = row[field]
      Object.defineProperty(row, field, { get() { readsByField[field]++; return value } })
    }
  }
  project.mockClear(); const builds = observerBuilds
  // Like the real SessionPane status-only clone, metadata identity may change without new source facts.
  for (let n = 0; n < 12; n++) await render(false, { nativeHandle: { ...nativeHandle } })
  await act(async () => feed.dispatchEvent(new Event('scroll')))
  for (const result of project.mock.results) expect(result.value).toBe(frame)
  expect(readsByField).toEqual({ id: 0, source: 0 })
  expect(geometry).not.toHaveBeenCalled()
  expect(reads).not.toHaveBeenCalled(); expect(source.nativeRead).not.toHaveBeenCalled()
  expect(observerBuilds).toBe(builds); expect(add.mock.calls.filter(([kind]) => kind === 'scroll')).toHaveLength(0)
  expect(feed.scrollTop).toBe(37); expect(original!.isConnected).toBe(true); expect(window.getSelection()!.toString()).toBe('Original')
  await render(true)
  expect(observerBuilds).toBeGreaterThan(builds); expect(geometry).toHaveBeenCalled()
  expect(host.querySelector('.activity-feed')).toBe(feed); expect(original!.isConnected).toBe(true)
  expect(window.getSelection()!.toString()).toBe('Original')
})
it('initially hidden current and historical reading do not acquire feed geometry and record observers', async () => {
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
  const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
  await render(false)
  expect(host.querySelector('.activity-feed')).not.toBeNull(); expect(observerBuilds).toBe(0)
  expect(host.textContent).not.toContain('Original retained input')
  expect(geometry.mock.contexts).toEqual([]); expect(height.mock.contexts.filter(node => node instanceof Element && node.classList.contains('activity-feed'))).toEqual([]); expect(source.nativeRead).not.toHaveBeenCalled()
  await render(false, { nativeHandle: { ...nativeHandle, sessionId: 'source-b' } })
  expect(host.textContent).not.toContain('Original retained input')
  expect(observerBuilds).toBe(0); expect(geometry.mock.contexts).toEqual([]); expect(height.mock.contexts.filter(node => node instanceof Element && node.classList.contains('activity-feed'))).toEqual([]); expect(source.nativeRead).not.toHaveBeenCalled()
  await render(true)
  expect(host.textContent).toContain('Original retained input')
  expect(source.nativeRead).toHaveBeenCalled(); expect(observerBuilds).toBeGreaterThan(0)
})

it('samples the original reading tail once for a completed viewport scroll', async () => {
  await render(true)
  const feed = host.querySelector<HTMLElement>('.activity-feed')!
  const tail = feed.querySelector<HTMLElement>('[data-conversation-reading-tail]')!
  expect(tail).not.toBeNull()
  const measured = vi.spyOn(tail, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 480, 400, 0))
  vi.spyOn(feed, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 300))
  Object.defineProperties(feed, { clientHeight: { configurable: true, value: 300 }, scrollHeight: { configurable: true, value: 1000 } })
  feed.scrollTop = 100
  markProgrammaticReadingScroll(feed)
  await act(async () => feed.dispatchEvent(new Event('scroll')))
  expect(measured).toHaveBeenCalledOnce()
  expect(feed.scrollTop).toBe(100)
  expect(host.textContent).toContain('Original retained input')
})

it('pins the accepted captured append once while still following the Activity tail', async () => {
  await render(true)
  const feed = host.querySelector<HTMLElement>('.activity-feed')!
  const tail = feed.querySelector<HTMLElement>('[data-conversation-reading-tail]')!
  const appended = 'Original appended captured body'
  const height = () => feed.textContent?.includes(appended) ? 1200 : 900
  vi.spyOn(feed, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 300))
  vi.spyOn(tail, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, height() - feed.scrollTop, 400, 0))
  Object.defineProperties(feed, { clientHeight: { configurable: true, value: 300 }, scrollHeight: { configurable: true, get: height } })
  feed.scrollTop = 600
  markProgrammaticReadingScroll(feed)
  await act(async () => feed.dispatchEvent(new Event('scroll')))
  const scroll = vi.spyOn(feed, 'scrollTop', 'set')
  const accepted = await source.publishCaptured([{ ...records[0]!, id: 'appended-original', content: appended, createdAt: 2, updatedAt: 2 }])
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve() })
    expect(source.acceptedCaptured(accepted)).toBe(true)
    expect(feed.textContent).toContain(appended)
    expect(feed.scrollTop).toBe(900)
  })
  expect(scroll.mock.calls).toEqual([[900]])
  expect(feed.textContent).toContain('Original retained input')
  expect(source.controls.flatMap(control => control.mock.calls)).toEqual([])
})
