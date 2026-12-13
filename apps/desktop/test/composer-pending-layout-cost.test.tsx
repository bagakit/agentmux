// @vitest-environment happy-dom
import { act } from 'react'
import type { Editor } from '@tiptap/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'


afterEach(() => vi.unstubAllGlobals())
afterEach(() => expect(ancestorReveals).toEqual([]))
const dom = composerDOM()
const observers = new Set<{ targets: Set<Element>; callback: ResizeObserverCallback }>()
const sizes = new Map<string, number>()
const ancestorReveals: string[] = []
let offsetReads = 0, cardObserverRegistrations = 0
const entries = () => ['first', 'middle', 'last'].map(operationId => ({ operationId, runId: 'run-agent-1', text: 'Original ' + operationId, status: 'queued' as const, promptCondition: null }))
const cards = () => [...document.querySelectorAll<HTMLElement>('.composer-pending__card')]
const card = (id: string) => cards().find(node => node.dataset.operationId === id)!
const editor = () => dom.container.querySelector<HTMLElement>('[role="textbox"]')!
const render = async () => dom.render(<AgentSessionComposer sessionId="agent-1" />)
function viewport(height = 84) {
  const list = cards()[0]!.parentElement!
  const writes: number[] = []
  let top = 0
  Object.defineProperties(list, {
    clientHeight: { configurable: true, value: height },
    scrollTop: { configurable: true, get: () => top, set: (value: number) => { writes.push(value); top = value } }
  })
  return { list, writes }
}
async function resize(target: Element) {
  await act(async () => {
    for (const observer of observers) if (observer.targets.has(target)) observer.callback([], observer as unknown as ResizeObserver)
  })
}

beforeEach(() => {
  observers.clear(); sizes.clear(); offsetReads = 0; cardObserverRegistrations = 0
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  useAppStore.setState({ agentSteerQueues: { 'agent-1': entries() }, agentSteerInFlight: {}, agentSteerInFlightPhase: {}, timelines: {}, noticeReadReceipts: {} })
  vi.stubGlobal('ResizeObserver', class {
    targets = new Set<Element>()
    constructor(readonly callback: ResizeObserverCallback) { observers.add(this) }
    observe(target: Element) { this.targets.add(target); if (target.classList.contains('composer-pending__card')) cardObserverRegistrations++ }
    unobserve(target: Element) { this.targets.delete(target) }
    disconnect() { this.targets.clear(); observers.delete(this) }
  })
  ancestorReveals.length = 0
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value(this: HTMLElement) {
    const row = this.closest<HTMLElement>('.composer-pending__card')
    if (row) ancestorReveals.push(row.dataset.operationId!)
  } })
  for (const property of ['offsetLeft', 'offsetTop', 'offsetWidth', 'offsetHeight'] as const) {
    vi.spyOn(HTMLElement.prototype, property, 'get').mockImplementation(function (this: HTMLElement) {
      if (!this.classList.contains('composer-pending__card')) return 0
      offsetReads++
      return property === 'offsetHeight' ? sizes.get(this.dataset.operationId!) ?? 28 : property === 'offsetWidth' ? 300 : property === 'offsetTop' ? [...this.parentElement!.children].indexOf(this) * 28 : 0
    })
  }
})
const prepare = (operationId: string) => act(async () => useAppStore.setState({
  agentSteerInFlight: { 'agent-1': operationId }, agentSteerInFlightPhase: { 'agent-1': 'preparing' }
}))

it('shows the first pending operation without scrolling the workface on each preparation', async () => {
  useAppStore.setState({ agentSteerQueues: {} })
  await render()
  const original = editor()
  await act(async () => original.focus())
  await act(async () => useAppStore.setState({ agentSteerQueues: { 'agent-1': [entries()[0]!] } }))
  const { writes } = viewport(28)
  offsetReads = 0
  await prepare('first')
  expect(card('first').dataset.busy).toBe('true')
  expect(card('first').textContent).toContain('Original first')
  expect(document.activeElement).toBe(original)
  expect(dom.draft()).toBe('Keep my draft')
  const rich = dom.container.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!.editor
  await act(async () => {
    rich.commands.setTextSelection(rich.state.doc.content.size - 1)
    rich.commands.insertContent(' while preparing')
  })
  expect(dom.draft()).toBe('Keep my draft while preparing')
  expect(offsetReads).toBe(0)
  expect(writes).toEqual([])
  vi.spyOn(api.ui, 'chooseFiles').mockRejectedValueOnce(new Error('Picker unavailable'))
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Reference files for the Agent to read"]')
  expect(card('first').parentElement!.querySelector('.composer-pending__notice')?.textContent).toContain('Picker unavailable')
  // The only visible row fits the notice. Automatic queue scrolling would hide the error.
  expect(writes).toEqual([])
  await resize(card('first'))
  expect(writes).toEqual([])
})

it('reveals a long queue target once and leaves keyboard reading in place through other preparations', async () => {
  const queue = Array.from({ length: 25 }, (_, i) => ({ ...entries()[0]!, operationId: 'row-' + i }))
  useAppStore.setState({ agentSteerQueues: { 'agent-1': queue } })
  await render()
  const { list, writes } = viewport()
  offsetReads = 0
  await prepare('row-21')
  expect(writes).toEqual([532])
  expect(offsetReads).toBe(2)
  await act(async () => card('row-21').focus())
  expect(offsetReads).toBe(2)
  writes.length = 0
  await dom.press('End', {}, card('row-21'))
  expect(document.activeElement).toBe(card('row-24'))
  expect(writes).toEqual([616])
  offsetReads = 0
  await prepare('row-1')
  expect(card('row-1').dataset.busy).toBe('true')
  expect(document.activeElement).toBe(card('row-24'))
  expect(offsetReads).toBe(0)
  expect(writes).toEqual([616])
  list.scrollTop = 0
  writes.length = 0
  await dom.press('End', {}, card('row-24'))
  expect(writes).toEqual([616])
  await act(async () => editor().focus())
  expect(writes).toEqual([616, 28])
  expect(document.activeElement).toBe(editor())
})

it('reaches Home after End using the final row position even during its transform transition', async () => {
  const queue = Array.from({ length: 25 }, (_, i) => ({ ...entries()[0]!, operationId: 'row-' + i }))
  useAppStore.setState({ agentSteerQueues: { 'agent-1': queue } })
  await render()
  const { list, writes } = viewport()
  const first = card('row-0')
  await act(async () => first.focus())
  await dom.press('End', {}, first)
  expect(list.scrollTop).toBe(616)
  vi.spyOn(first, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 12, 300, 22))
  await dom.press('Home', {}, card('row-24'))
  expect(document.activeElement).toBe(first)
  expect(writes).toEqual([616, 0])
})

it.each(['removed', 'resolved'])('resumes following the active queue row after the expanded operation is %s', async change => {
  const queue = Array.from({ length: 25 }, (_, i) => ({ ...entries()[0]!, operationId: 'row-' + i }))
  const failed = { ...entries()[0]!, status: 'failed' as const, error: 'Delivery failed' }
  useAppStore.setState({ agentSteerQueues: { 'agent-1': [failed, ...queue] } })
  await render()
  const { writes } = viewport()
  const disclosure = card('first').querySelector<HTMLButtonElement>('.composer-pending__disclosure')!
  await act(async () => { disclosure.focus(); disclosure.click() })
  await act(async () => editor().focus())
  await prepare('row-21')
  expect(disclosure.getAttribute('aria-expanded')).toBe('true')
  expect(writes).toEqual([])
  const remaining = change === 'removed' ? queue : [entries()[0]!, ...queue]
  await act(async () => useAppStore.setState({ agentSteerQueues: { 'agent-1': remaining } }))
  expect(disclosure.isConnected).toBe(false)
  await prepare('row-24')
  expect(writes).toEqual(change === 'removed' ? [532, 616] : [560, 644])
  expect(document.activeElement).toBe(editor())
  expect(dom.draft()).toBe('Keep my draft')
  await act(async () => useAppStore.setState({ agentSteerQueues: { 'agent-1': [failed, ...queue] } }))
  expect(card('first').querySelector('.composer-pending__disclosure')?.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(editor())
})

it('does not reopen a removed editor over the current draft when the operation returns', async () => {
  await render()
  const edit = card('first').querySelector<HTMLButtonElement>('.composer-pending__preview')!
  await act(async () => edit.click())
  expect(document.activeElement).toBe(card('first').querySelector('textarea'))
  await act(async () => editor().focus())
  await act(async () => useAppStore.setState({ agentSteerQueues: { 'agent-1': entries().slice(1) } }))
  expect(card('first')).toBeUndefined()
  await act(async () => useAppStore.setState({ agentSteerQueues: { 'agent-1': entries() } }))
  expect(document.activeElement).toBe(editor())
  expect(card('first').querySelector('textarea')).toBeNull()
  expect(dom.draft()).toBe('Keep my draft')
})

it('keeps the in-progress edit in its own list when the original operation becomes locked', async () => {
  await render()
  await act(async () => card('first').querySelector<HTMLButtonElement>('.composer-pending__preview')!.click())
  const field = card('first').querySelector('textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'My unsaved edit')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await prepare('first')
  expect(card('first').textContent).toContain('编辑稿仍可复制')
  expect(document.activeElement).toBe(field)
  expect(field.value).toBe('My unsaved edit')
  expect(dom.draft()).toBe('Keep my draft')
})

it('reads the scrollport before writing its shared pivot on resize and native scrolling', async () => {
  await render()
  const list = card('first').parentElement!
  const writes = vi.spyOn(list.style, 'setProperty')
  const reads: number[] = []
  for (const key of ['offsetHeight', 'clientHeight', 'scrollTop'] as const) {
    Object.defineProperty(list, key, { configurable: true, get() {
      reads.push(writes.mock.calls.length)
      return key === 'scrollTop' ? 17 : 60
    } })
  }
  await resize(list)
  expect(list.style.getPropertyValue('--queue-viewport-height')).toBe('60px')
  expect(list.style.getPropertyValue('--queue-scroll-y')).toBe('17px')
  expect(reads).toEqual([0, 0, 0])
  writes.mockClear(); reads.length = 0; offsetReads = 0
  list.dispatchEvent(new Event('scroll'))
  expect(reads).toEqual([0, 0])
  expect(writes).toHaveBeenCalledTimes(2)
  expect(offsetReads).toBe(0)
})

it('actual Composer queue projections do not remeasure or reconnect unchanged original cards on activity and content updates', async () => {
  await render()
  const originalCards = cards(), originalEditor = editor()
  expect(offsetReads).toBeGreaterThan(0)
  expect(cardObserverRegistrations).toBe(3)
  offsetReads = 0; cardObserverRegistrations = 0
  await act(async () => useAppStore.setState({ sessions: [{ ...composerSession(), latestOutputBytes: 400, updatedAt: _historyFixtureEpoch(0, 0, 2) }] }))
  await act(async () => useAppStore.setState({ agentSteerQueues: { 'agent-1': entries().map(entry => entry.operationId === 'middle' ? { ...entry, text: 'Changed original body' } : entry) } }))
  expect(card('middle').textContent).toContain('Changed original body')
  expect(offsetReads, 'Unchanged operations must not synchronously read every card offset').toBe(0)
  expect(cardObserverRegistrations, 'Unchanged operations must retain the native size observers').toBe(0)
  expect(cards()).toEqual(originalCards)
  expect(editor()).toBe(originalEditor); expect(dom.draft()).toBe('Keep my draft')
})

it('native size notifications and real membership/order changes still update the original card geometry', async () => {
  await render()
  const middle = card('middle'), originalEditor = editor()
  offsetReads = 0; cardObserverRegistrations = 0
  await act(async () => useAppStore.setState({ agentSteerQueues: { 'agent-1': entries().map(entry => entry.operationId === 'middle' ? { ...entry, status: 'failed', error: 'Original delivery failed' } : entry) } }))
  expect(middle.querySelector('.composer-pending__disclosure')?.getAttribute('aria-expanded')).toBe('false')
  expect(middle.querySelector('.composer-pending__details')).toBeNull()
  expect(offsetReads).toBe(0)
  sizes.set('middle', 70); await resize(middle)
  expect(offsetReads).toBeGreaterThan(0); expect(middle.style.getPropertyValue('--queue-card-height')).toBe('70px')
  expect(cardObserverRegistrations).toBe(0)
  offsetReads = 0
  await act(async () => useAppStore.setState({ agentSteerQueues: { 'agent-1': [entries()[2]!, entries()[1]!, entries()[0]!, { ...entries()[0]!, operationId: 'new' }] } }))
  expect(cards().map(node => node.dataset.operationId)).toEqual(['last', 'middle', 'first', 'new'])
  expect(offsetReads).toBeGreaterThan(0); expect(cardObserverRegistrations).toBe(4)
  expect(card('middle')).toBe(middle); expect(editor()).toBe(originalEditor); expect(dom.draft()).toBe('Keep my draft')
})

it('changes hovered selection without remeasuring cards and still observes the original editor size', async () => {
  await render()
  const last = card('last'), originalEditor = editor()
  const { writes } = viewport(70)
  offsetReads = 0
  cardObserverRegistrations = 0
  await act(async () => last.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })))
  expect(last.dataset.selected).toBe('true')
  expect({ offsetReads, cardObserverRegistrations }).toEqual({ offsetReads: 0, cardObserverRegistrations: 0 })
  await act(async () => last.querySelector<HTMLButtonElement>('.composer-pending__preview')!.click())
  expect(last.dataset.editing).toBe('true'); expect(last.querySelector('textarea')).not.toBeNull(); expect(offsetReads).toBeGreaterThan(0)
  expect(writes).toEqual([14])
  sizes.set('last', 130); await resize(last)
  expect(last.style.getPropertyValue('--queue-card-height')).toBe('130px')
  expect(writes).toEqual([14, 56])
  expect(card('last')).toBe(last); expect(editor()).toBe(originalEditor); expect(dom.draft()).toBe('Keep my draft')
})

it('reveals a new tool failure above the active queue without scrolling the workface or overriding subsequent reading', async () => {
  await render()
  const { list, writes } = viewport(28)
  await prepare('last')
  expect(list.scrollTop).toBeGreaterThan(0)
  writes.length = 0
  vi.spyOn(api.ui, 'chooseFiles').mockRejectedValueOnce(new Error('Picker offline'))
  await dom.click('.composer-tool--mode')
  await dom.click('[aria-label="Reference files for the Agent to read"]')
  const notice = list.querySelector<HTMLElement>('.composer-pending__notice')!
  expect(notice.textContent).toContain('Picker offline')
  expect(writes).toEqual([0])
  list.scrollTop = 12
  await resize(notice)
  expect(list.scrollTop).toBe(12)
  await act(async () => card('last').focus())
  await dom.press('Home', {}, card('last'))
  expect(document.activeElement).toBe(card('first'))
  expect(list.scrollTop).toBe(28)
  expect(ancestorReveals).toEqual([])
})
