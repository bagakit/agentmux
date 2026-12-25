// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryPage, AgentTimelineSnapshot } from '@agentmux/core'
import { fixtureData } from '../scripts/lib/fixture-values.mjs'
import { RecentFocusTimeline } from '../src/renderer/src/components/RecentFocusTimeline'
import { api } from '../src/renderer/src/lib/api'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { createFocusPreviewTransit } from '../src/renderer/src/lib/focus-preview-transit'
import { useAppStore } from '../src/renderer/src/store'
import type { AppConfig, SessionSnapshot } from '../src/shared/contracts'
import { agentCardConversationFixture } from './helpers/agent-card-conversation-fixture'
import { composerDOM } from './helpers/composer-dom-fixture'
import { waitForConversation } from './helpers/wait-for-conversation'

const dom = composerDOM()
const data = fixtureData(JSON.parse(readFileSync('apps/desktop/scripts/fixtures/focus-timeline-hover-inspection/public-producer.json', 'utf8'))) as {
  captured: AgentTimelineSnapshot; nativePage: AgentSessionHistoryPage; sessions: SessionSnapshot[]
  config: AppConfig; sessionId: string; now: number
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(data.now)
})
afterEach(() => vi.useRealTimers())
const wait = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const move = (x: number, y: number) => document.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y }))
const mouse = (target: HTMLElement, name: string) => act(async () => {
  target.dispatchEvent(new MouseEvent(name, { bubbles: true, clientX: 480, clientY: 700 }))
})
const popup = () => document.querySelector<HTMLElement>('.recent-focus__message-preview[role="tooltip"]')
const popupBox = () => new DOMRect(300, 110, 400, 290)

it('keeps a real message preview across a slow multi-row crossing, including a competing hover', async () => {
  const { sessionId, captured, nativePage, config, sessions } = data
  const page = vi.spyOn(api.sessions, 'historyPage').mockResolvedValue(nativePage)
  vi.spyOn(api.sessions, 'observeHistory').mockImplementation(async () => ({
    agentSessionId: sessionId, source: nativePage.source, dispose() {}
  }))
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
  vi.spyOn(api.sessions, 'timeline').mockResolvedValue(captured)
  useAppStore.setState({ config, sessions, timelines: { [sessionId]: captured },
    agentFocus: { execution: { sessionId, history: [] }, pmo: { sessionId: null } } })
  await agentCardConversationFixture(() => nativePage.source)
  const contexts = createFocusProjectionSelector()(useAppStore.getState()).contexts
  const onSelect = vi.fn()
  await dom.render(createElement(RecentFocusTimeline, { entries: [], currentSessionId: sessionId, contexts, onSelect }))
  const marker = (role: string) => dom.container.querySelector<HTMLElement>('.recent-focus__message[data-message-author="' + role + '"]')!
  await waitForConversation(() => {
    act(() => { vi.advanceTimersByTime(51) })
    expect(marker('human')).not.toBeNull()
  })
  const human = marker('human'), peer = marker('agent')
  await mouse(human, 'mouseover'); await wait(181)
  const preview = popup()!
  expect(preview.dataset.messageAuthor).toBe('human')
  vi.spyOn(preview, 'getBoundingClientRect').mockImplementation(popupBox)
  const reads = page.mock.calls.length
  await mouse(human, 'mouseout')
  for (let i = 1; i <= 14; i++) {
    if (i === 4) await mouse(peer, 'mouseover')
    if (i === 9) await mouse(peer, 'mouseout')
    move(480 + i * 9, 700 - i * 21)
    await wait(71)
    expect(popup()).toBe(preview)
  }
  await mouse(preview, 'mouseover'); await wait(350)
  expect(popup()).toBe(preview)
  expect(page.mock.calls.length).toBe(reads)
  expect(onSelect).not.toHaveBeenCalled()
  await mouse(preview, 'mouseout'); await wait(161)
  expect(popup()).toBeNull()
}, 20000)

it('lets a horizontal pass, pause or cancellation end protection without repeated layout reads', () => {
  const transit = createFocusPreviewTransit(), close = vi.fn(), open = vi.fn()
  const anchor = document.createElement('button'), preview = document.createElement('div')
  preview.id = 'transit-preview'
  preview.setAttribute('role', 'tooltip')
  anchor.setAttribute('aria-describedby', preview.id)
  dom.container.append(anchor, preview)
  const layout = vi.spyOn(preview, 'getBoundingClientRect').mockImplementation(popupBox)
  const exit = { currentTarget: anchor, clientX: 480, clientY: 700 }
  transit.leave('a', close, exit)
  transit.enter('b', open)
  for (let step = 1; step <= 12; step++) {
    move(480 + step * 10, 700 - step)
    vi.advanceTimersByTime(15)
  }
  expect(open).toHaveBeenCalledOnce()
  expect(close).not.toHaveBeenCalled()
  expect(layout).toHaveBeenCalledOnce()
  transit.leave('b', close, exit)
  vi.advanceTimersByTime(100); move(490, 675); vi.advanceTimersByTime(100)
  expect(close).not.toHaveBeenCalled()
  vi.advanceTimersByTime(61)
  expect(close).toHaveBeenCalledOnce()
  transit.leave('c', close, exit)
  move(500, 660); transit.enter('d', open); transit.cancel()
  vi.advanceTimersByTime(300)
  expect(close).toHaveBeenCalledOnce()
  expect(open).toHaveBeenCalledOnce()
})
