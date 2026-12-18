import { fixtureClock as _hygiene_fixtureClock, fixtureIso as _hygiene_fixtureIso, fixtureTime as _hygiene_fixtureTime } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { chooseField } from './helpers/selection-field'
import { act, createElement } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, expect, it, vi } from 'vitest'
import { createFocusRulerCalendar, focusDateCandidates, focusRulerTicks, createFocusTimeFormatters, DEFAULT_FOCUS_RULER, type FocusRulerPreferences } from '../src/renderer/src/lib/focus-timeline-ruler'
import { useAppStore, restorePersistedUiState } from '../src/renderer/src/store'
import { composerConfig } from './helpers/composer-dom-fixture'
import { FocusTimelineRulerSettings } from '../src/renderer/src/components/FocusTimelineRulerSettings'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { api } from '../src/renderer/src/lib/api'
import { EMPTY_AGENT_FOCUS } from '../src/renderer/src/lib/agent-focus'
import { AgentMuxClient, AgentMuxFileAgentSessionStore, type AgentMuxStoredAgentSession } from '@agentmux/core'
import * as Conversation from '@agentmux/client-ui/conversation-records'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { waitForConversation as wait } from './helpers/wait-for-conversation'
import { observeTimelineReader } from './helpers/focus-timeline-reader'
import { recordTotal, scanRecords, scrollRecords } from './helpers/focus-conversation-list'
import { focusContextIdentityKey } from '../src/renderer/src/lib/focus-context-identity'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const baseline = useAppStore.getState()
const roots: Root[] = [], containers: HTMLElement[] = []
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  for (const node of containers.splice(0)) node.remove()
  for (const clean of cleanups.splice(0)) await clean()
  useAppStore.setState(baseline, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
  document.getElementById('agentmux-window-overlay-host')?.remove()
})
const prefs = (timeZone: string, extra: Partial<FocusRulerPreferences> = {}): FocusRulerPreferences => ({ ...DEFAULT_FOCUS_RULER, timeZone, ...extra })
const range = (start: string, end: string) => ({ start: Date.parse(start), end: Date.parse(end) })
const ticks = (start: string, end: string, settings: FocusRulerPreferences) => focusRulerTicks(range(start, end), settings)

it('publishes midnight-based four-tier calendar marks on both local dates and retains an honestly empty aligned short window', () => {
  const grid = ticks(_hygiene_fixtureIso(23814000000, "minute"), _hygiene_fixtureIso(23839200000, "minute"), prefs('Asia/Shanghai'))
  const clock = createFocusTimeFormatters('Asia/Shanghai', 'en-GB')
  expect(grid.map(tick => [clock.clock(tick.instant), tick.tier])).toEqual([
    [_hygiene_fixtureClock(23, 15, 0), 'fine'], [_hygiene_fixtureClock(0, 0, 0), 'major'], [_hygiene_fixtureClock(0, 45, 0), 'fine'], [_hygiene_fixtureClock(1, 30, 0), 'shorter'],
    [_hygiene_fixtureClock(2, 15, 0), 'fine'], [_hygiene_fixtureClock(3, 0, 0), 'short'], [_hygiene_fixtureClock(3, 45, 0), 'fine'], [_hygiene_fixtureClock(4, 30, 0), 'shorter'], [_hygiene_fixtureClock(5, 15, 0), 'fine'], [_hygiene_fixtureClock(6, 0, 0), 'major']
  ])
  expect(ticks(_hygiene_fixtureIso(23846460000, "minute"), _hygiene_fixtureIso(23848260000, "minute"), prefs('UTC'))).toEqual([])
  const free = ticks(_hygiene_fixtureIso(23850060000, "minute"), _hygiene_fixtureIso(23851860000, "minute"), prefs('UTC', { mode: 'free' }))
  expect(free.map(tick => new Date(tick.instant).toISOString())).toEqual([
    _hygiene_fixtureIso(23850060000), _hygiene_fixtureIso(23850510000), _hygiene_fixtureIso(23850960000), _hygiene_fixtureIso(23851410000), _hygiene_fixtureIso(23851860000)
  ])
})

it('keeps non-day-divisor civil phase stable while panning across different viewport dates', () => {
  const settings = prefs('UTC', { mode: 'uniform', intervalMinutes: 420 })
  const left = ticks(_hygiene_fixtureIso(0, "minute"), _hygiene_fixtureIso(172800000, "minute"), settings)
  const right = ticks(_hygiene_fixtureIso(86400000, "minute"), _hygiene_fixtureIso(259200000, "minute"), settings)
  const overlap = (items: typeof left) => items.filter(item => item.instant >= Date.parse(_hygiene_fixtureIso(86400000, "minute")) && item.instant <= Date.parse(_hygiene_fixtureIso(172800000, "minute")))
  expect(overlap(left).map(item => new Date(item.instant).toISOString())).toEqual([
    _hygiene_fixtureIso(108000000), _hygiene_fixtureIso(133200000), _hygiene_fixtureIso(158400000)
  ])
  expect(overlap(right)).toEqual(overlap(left))
})

it('skips New York gaps, preserves both repeated offsets and handles Lord Howe half-hour transitions', () => {
  expect(focusDateCandidates(_hygiene_fixtureIso(5711400000, "local-minute"), 'America/New_York')).toEqual([])
  expect(focusDateCandidates(_hygiene_fixtureIso(26271000000, "local-minute"), 'America/New_York')).toEqual([
    { instant: Date.parse(_hygiene_fixtureIso(26285400000, "minute")), offset: -240 }, { instant: Date.parse(_hygiene_fixtureIso(26289000000, "minute")), offset: -300 }
  ])
  expect(focusDateCandidates(_hygiene_fixtureIso(23854500000, "local-minute"), 'Australia/Lord_Howe')).toEqual([])
  expect(focusDateCandidates(_hygiene_fixtureIso(8127900000, "local-minute"), 'Australia/Lord_Howe')).toEqual([
    { instant: Date.parse(_hygiene_fixtureIso(8088300000, "minute")), offset: 660 }, { instant: Date.parse(_hygiene_fixtureIso(8090100000, "minute")), offset: 630 }
  ])
  const settings = prefs('America/New_York', { mode: 'uniform' })
  expect(ticks(_hygiene_fixtureIso(26280000000, "minute"), _hygiene_fixtureIso(26301600000, "minute"), settings).map(item => [new Date(item.instant).toISOString(), item.offset, item.repeated])).toEqual([
    [_hygiene_fixtureIso(26283600000), -240, true], [_hygiene_fixtureIso(26287200000), -300, true],
    [_hygiene_fixtureIso(26294400000), -300, false], [_hygiene_fixtureIso(26301600000), -300, false]
  ])
})

it('thins dense mathematical grid lines without moving their phase and keeps all source instants immutable', () => {
  const grid = ticks(_hygiene_fixtureIso(0, "minute"), _hygiene_fixtureIso(172800000, "minute"), prefs('UTC', { mode: 'uniform', intervalMinutes: 1 }))
  expect(grid.length).toBeGreaterThan(0); expect(grid.length).toBeLessThanOrEqual(512)
  for (const tick of grid) expect(tick.instant % 60_000).toBe(0)
  const input = Date.parse(_hygiene_fixtureIso(26285400000, "minute"))
  expect(createFocusTimeFormatters('America/New_York', 'en-GB').dateInput(input)).toBe(_hygiene_fixtureIso(26271000000, "local-minute"))
  expect(createFocusTimeFormatters('Asia/Shanghai', 'en-GB').dateInput(input)).toBe(_hygiene_fixtureIso(26314200000, "local-minute"))
  expect(input).toBe(_hygiene_fixtureTime(26285400000))
  expect(createFocusTimeFormatters('Asia/Shanghai', 'en-GB')).toBe(createFocusTimeFormatters('Asia/Shanghai', 'en-GB'))
})

it('reuses local ticks across pans but separates time zones, civil phases and stride changes', () => {
  const calendar = createFocusRulerCalendar()
  const view = { start: 0, end: 12 * 60 * 60 * 1000 }
  const daily = prefs('UTC')
  const first = calendar(view, daily)
  const moved = calendar({ ...view, start: 1 }, daily)
  expect(moved.length).toBe(first.length - 1)
  expect(moved.every((tick, i) => tick === first[i + 1])).toBe(true)
  for (const zone of ['UTC', 'Asia/Kathmandu', 'America/New_York']) {
    for (const phaseMinutes of [0, 23]) {
      const settings = prefs(zone, { mode: 'uniform', intervalMinutes: 17, phaseMinutes })
      for (const limit of [3, 512]) expect(calendar(view, settings, limit)).toEqual(focusRulerTicks(view, settings, limit))
    }
  }
  const day = 24 * 60 * 60 * 1000
  for (let i = 1; i <= 12; i++) calendar({ start: i * day, end: i * day + 1 }, daily)
  expect(calendar(view, daily)[0]).not.toBe(first[0])
})

it('persists ruler preferences through the existing Store projection and skips same-value or invalid updates', () => {
  const settings = prefs('America/New_York', { mode: 'uniform', intervalMinutes: 7, phaseMinutes: 77 })
  const updates = vi.fn(), stop = useAppStore.subscribe(updates)
  useAppStore.getState().setFocusTimelineRuler(settings)
  expect(useAppStore.getState().focusTimelineRuler).toEqual(settings)
  const count = updates.mock.calls.length
  useAppStore.getState().setFocusTimelineRuler({ ...settings })
  useAppStore.getState().setFocusTimelineRuler({ ...settings, intervalMinutes: 0 })
  expect(updates.mock.calls.length).toBe(count); stop()
  const partialize = useAppStore.persist.getOptions().partialize!
  const saved = partialize(useAppStore.getState())
  expect(saved.focusTimelineRuler).toEqual(settings)
  expect(restorePersistedUiState(composerConfig, saved).focusTimelineRuler).toEqual(settings)
})

it('lets the actual shared dialog choose all three modes, minute limits, offset and selected time zone without an extra toolbar row', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const element = document.createElement('div'); document.body.append(element); containers.push(element)
  const root = createRoot(element); roots.push(root)
  const change = vi.fn(), cancel = vi.fn()
  await act(async () => root.render(createElement(FocusTimelineRulerSettings, { preferences: DEFAULT_FOCUS_RULER, onChange: change, dateChoice: null, onSelectDate: vi.fn(), onCancelDate: cancel })))
  await act(async () => element.querySelector<HTMLButtonElement>('[aria-label="Focus timeline settings"]')!.click())
  expect([...document.querySelectorAll<HTMLInputElement>('[name="focus-ruler-mode"]')].map(input => input.value)).toEqual(['daily', 'uniform', 'free'])
  await act(async () => document.querySelector<HTMLInputElement>('[name="focus-ruler-mode"][value="uniform"]')!.click())
  const input = document.querySelector<HTMLInputElement>('[aria-label="Time ruler interval in minutes"]')!
  expect(input.value).toBe('120')
  const phase = document.querySelector<HTMLInputElement>('[aria-label="Time ruler clock offset"]')!; expect(phase.value).toBe(_hygiene_fixtureClock(23, 0))
  await act(async () => { const zone = document.querySelector<HTMLButtonElement>('[aria-label="Focus timeline time zone"]')!; await chooseField(zone, 'America/New_York') })
  const apply = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Apply')!; expect(apply).toBeDefined()
  await act(async () => apply.click())
  expect(change.mock.calls).toEqual([[prefs('America/New_York', { mode: 'uniform' })]])
  expect(document.querySelector('[aria-label="Focus timeline time zone"]')).toBeNull()
})

/** Real retired FileStore/Claude reader; only the desktop transport is isolated. */
async function mountedTimeline() {
  const now = Date.parse(_hygiene_fixtureIso(23803200000, "second")), recordedAt = now - 3_600_000
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.spyOn(Date, 'now').mockReturnValue(now)
  vi.stubGlobal('ResizeObserver', class {
    private targets = new Set<Element>()
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      this.targets.add(target)
      queueMicrotask(() => {
        if (!this.targets.has(target)) return
        const contentRect = target.getBoundingClientRect()
        const size = [{ inlineSize: contentRect.width, blockSize: contentRect.height }]
        this.callback([{ target, contentRect, borderBoxSize: size, contentBoxSize: size, devicePixelContentBoxSize: size }], this)
      })
    }
    unobserve(target: Element) { this.targets.delete(target) }
    disconnect() { this.targets.clear() }
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.classList.contains('recent-focus__time-scale') ? 640
      : this.classList.contains('recent-focus__gutter') ? 160 : this.tagName === 'TIME' ? 50 : 800
    const height = this.classList.contains('recent-focus__header') ? 28
      : this.classList.contains('recent-focus__input-list') ? 120 : this.getAttribute('role') === 'listitem' ? 58 : 24
    return new DOMRect(0, 0, width, height)
  })
  const directory = await mkdtemp(join(tmpdir(), 'focus-ruler-')), path = join(directory, 'native.jsonl')
  await writeFile(path, Array.from({ length: 330 }, (_, i) => JSON.stringify({ sessionId: 'native-ruler', uuid: `raw-${i}`, type: 'user', message: { role: 'user', content: `Original task ${i}` }, timestamp: new Date(recordedAt).toISOString() })).join('\n') + '\n')
  const store = new AgentMuxFileAgentSessionStore(join(directory, 'sessions.json'))
  const session: AgentMuxStoredAgentSession = { kind: 'agent', agentSessionId: 'retired-ruler', providerId: 'claude', executorId: 'private', hostId: 'local', workspacePath: directory,
    run: { runId: 'not-a-live-run' }, retiredRuns: [], hookBindingId: 'private', hookToken: 'private', createdAt: 1, updatedAt: 1,
    nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'native-ruler', transcriptPath: path } }
  await store.compareAndSwap(null, session)
  const reservation = { kind: 'stop' as const, reservationId: 'retire', ownerId: 'private', ownerPid: process.pid, agentSessionId: session.agentSessionId, expectedRun: session.run,
    operationId: 'retire', expiresAt: now + 60_000, stopOperation: { daemonInstance: 'no-runtime', operationKey: 'not-a-stop', runId: session.run.runId } }
  await store.reserveLifecycle(reservation); await store.commitLifecycle(reservation, null)
  const client = new AgentMuxClient({ store }), pending = new Set<Promise<unknown>>()
  function read<T>(promise: Promise<T>) { pending.add(promise); void promise.then(() => pending.delete(promise), () => pending.delete(promise)); return promise }
  const closes: Array<() => unknown | Promise<unknown>> = []
  cleanups.push(async () => {
    for (const close of closes.reverse()) await close()
    await Promise.allSettled([...pending])
    expect(pending.size).toBe(0)
    await client.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  const connect = vi.spyOn(client, 'connect').mockRejectedValue(new Error('No Runtime is permitted'))
  const hostId = 'private-host'
  const catalog = vi.spyOn(api.sessions, 'historySources').mockImplementation(async () => ({
    sources: (await read(client.sessionHistorySources())).map(source => ({ ...source, hostId })), warnings: []
  }))
  const oldPage = vi.spyOn(api.sessions, 'historyPage'), timeline = vi.spyOn(api.sessions, 'timeline')
  const projector = vi.spyOn(Conversation, 'describeConversationWindow')
  const settled = observeTimelineReader()
  await desktopConversationReadBridge({ root: directory, client }, closes, () => [{ hostId, client }])
  const page = vi.mocked(api.conversation.readAgentConversation)
  useAppStore.setState({ mainSurface: 'agents', focusView: 'list', config: null, sessions: [], tabs: {}, layouts: {}, timelines: {}, focusTimelineRuler: prefs('UTC'), agentFocus: EMPTY_AGENT_FOCUS,
    agentComposerDrafts: { original: 'Keep this draft' } })
  const element = document.createElement('div'); document.body.append(element); containers.push(element)
  const root = createRoot(element); roots.push(root)
  await act(async () => root.render(createElement(GlobalFocusSurface)))
  const click = async (label: string) => act(async () => { const node = element.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!; expect(node).not.toBeNull(); node.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, cancelable: true })); node.click() })
  const range = () => { const node = element.querySelector<HTMLElement>('.recent-focus')!; expect(node).not.toBeNull(); return [Number(node.dataset.windowStart), Number(node.dataset.windowEnd)] }
  const changeDate = async (value: string) => act(async () => { const node = element.querySelector<HTMLInputElement>('[aria-label="Focus history date and time"]')!; const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; setter.call(node, value); node.dispatchEvent(new Event('input', { bubbles: true })); node.dispatchEvent(new Event('change', { bubbles: true })) })
  const counts = () => [catalog.mock.calls.length, page.mock.calls.length, oldPage.mock.calls.length, timeline.mock.calls.length, projector.mock.calls.length]
  const choose = async () => {
    await click('View conversation records')
    const select = () => document.querySelector<HTMLSelectElement>('[aria-label="Conversation records Context"]')!
    const key = focusContextIdentityKey(hostId, session.agentSessionId)
    await wait(() => expect([...select().options].some(option => option.value === key)).toBe(true))
    await act(async () => { select().value = key; select().dispatchEvent(new Event('change', { bubbles: true })) })
    await wait(() => expect(recordTotal()).toBe(200))
    await settled(session.agentSessionId)
    const earlier = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === 'Read earlier records')!
    expect(earlier.disabled).toBe(false)
    await act(async () => earlier.click())
    await wait(() => expect(recordTotal()).toBe(300))
    await settled(session.agentSessionId)
    const reads = await Promise.all(page.mock.results.map(result => result.value))
    // A wire continuation finishes the same window. A new turn can use
    // a different opaque cursor after the reader catches up with a watch.
    expect(reads.filter(read => read.window.complete).map(read => read.window.itemCount)).toEqual([100, 200, 300])
    for (const [index, [request]] of page.mock.calls.entries()) {
      const previous = reads[index - 1]
      expect(request.agentSessionId).toBe(session.agentSessionId)
      expect(request.limit).toBe(100)
      if (!previous) expect(request.cursor).toBeUndefined()
      else if (!previous.window.complete) expect(request.cursor).toBe(previous.nextCursor)
      else expect(typeof request.cursor).toBe('string')
    }
    expect(new Set(page.mock.calls.map(([request]) => request.cursor)).size).toBe(reads.length)
    expect(oldPage).not.toHaveBeenCalled()
    expect(timeline).not.toHaveBeenCalled()
    expect(projector).toHaveBeenCalled()
    const record = await scrollRecords(0)
    expect(record.dataset.recordRawId).toBe('raw-30')
    await act(async () => record.click())
    const body = document.querySelector<HTMLElement>('.recent-focus__message-body')!
    expect(body).not.toBeNull()
    expect(body.textContent).toContain('Original task 30')
    return body
  }
  return { element, now, recordedAt, wait, click, range, changeDate, counts, choose, page, connect }
}

it('uses all three actual Global timeline modes without shifting the selected range or raw instants', async () => {
  const h = await mountedTimeline(), original = h.range()
  const marks = () => [...h.element.querySelectorAll<HTMLElement>('[data-tick-at]')].map(node => Number(node.dataset.tickAt))
  expect(h.element.querySelector('.recent-focus')!.getAttribute('data-ruler-mode')).toBe('daily')
  expect(marks().length).toBeGreaterThan(0)
  expect(marks().map(instant => instant % (45 * 60_000))).toEqual(marks().map(() => 0))
  await h.click('Focus timeline settings')
  await act(async () => document.querySelector<HTMLInputElement>('[name="focus-ruler-mode"][value="uniform"]')!.click())
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === 'Apply')!.click())
  expect(useAppStore.getState().focusTimelineRuler).toEqual(prefs('UTC', { mode: 'uniform' }))
  expect(marks()).toEqual([Date.parse(_hygiene_fixtureIso(23792400000, "minute")), Date.parse(_hygiene_fixtureIso(23799600000, "minute")), Date.parse(_hygiene_fixtureIso(23806800000, "minute"))])
  await act(async () => useAppStore.getState().setFocusTimelineRuler(prefs('UTC', { mode: 'free' })))
  expect(marks()).toEqual(Array.from({ length: 5 }, (_, index) => original[0]! + (original[1]! - original[0]!) * index / 4))
  expect(h.range()).toEqual(original); expect(h.connect.mock.calls).toEqual([])
})

it('rejects actual selected-zone gaps without moving the window and resolves both fold offsets explicitly', async () => {
  const h = await mountedTimeline(), original = h.range()
  await act(async () => useAppStore.getState().setFocusTimelineRuler(prefs('America/New_York')))
  await h.changeDate(_hygiene_fixtureIso(5711400000, "local-minute"))
  expect(h.element.querySelector('input[aria-invalid="true"]')).not.toBeNull()
  expect(h.element.querySelector('.recent-focus__date-error[role="status"]')!.textContent).toContain('does not exist')
  expect(h.range()).toEqual(original)
  await h.changeDate(_hygiene_fixtureIso(26271000000, "local-minute"))
  const choices = [...document.querySelectorAll<HTMLButtonElement>('.focus-ruler-settings__dates button')]
  expect(choices.map(node => node.textContent!.slice(0, 9))).toEqual(['UTC−04:00', 'UTC−05:00'])
  expect(h.range()).toEqual(original)
  await act(async () => choices[1]!.click())
  expect(h.range()).toEqual([Date.parse(_hygiene_fixtureIso(26278200000, "minute")), Date.parse(_hygiene_fixtureIso(26292600000, "minute"))])
  expect([...h.element.querySelectorAll<HTMLElement>('[data-tick-at]')].map(node => Number(node.dataset.tickAt)).filter(instant => instant === Date.parse(_hygiene_fixtureIso(26285400000, "minute")) || instant === Date.parse(_hygiene_fixtureIso(26289000000, "minute")))).toEqual([Date.parse(_hygiene_fixtureIso(26285400000, "minute")), Date.parse(_hygiene_fixtureIso(26289000000, "minute"))])
  expect(document.querySelector('.focus-ruler-settings__dates')).toBeNull()
  await act(async () => useAppStore.getState().setFocusTimelineRuler(prefs('Australia/Lord_Howe')))
  const before = h.range(); await h.changeDate(_hygiene_fixtureIso(23854500000, "local-minute"))
  expect(h.range()).toEqual(before); expect(h.element.querySelector('input[aria-invalid="true"]')).not.toBeNull()
})

it('keeps the minute ruler titles warm across an entire seven-hour window', () => {
  const marks = focusRulerTicks({ start: 0, end: 420 * 60_000 }, prefs('UTC', { mode: 'uniform', intervalMinutes: 1 }))
  expect(marks).toHaveLength(421)
  const time = createFocusTimeFormatters('UTC', 'en-CA')
  const labels = () => marks.map(mark => time.detailed(mark.instant))
  // Intl exposes a getter returning a bound function. Count formatter
  // lookups without replacing the native function or changing its receiver.
  const prototype: { readonly format: unknown } = Intl.DateTimeFormat.prototype
  const read = vi.spyOn(prototype, 'format', 'get')
  const initial = labels()
  expect(new Set(initial).size).toBe(marks.length)
  expect(read).toHaveBeenCalled()
  read.mockClear()
  expect(labels()).toEqual(initial)
  expect(read).not.toHaveBeenCalled()
})

it('reuses the date at a fixed zoom anchor and still formats a changed anchor', async () => {
  const h = await mountedTimeline()
  const field = h.element.querySelector<HTMLInputElement>('[aria-label="Focus history date and time"]')!
  const original = field.value, range = h.range()
  const format = vi.spyOn(createFocusTimeFormatters('UTC'), 'dateInput')
  await h.click('Zoom out Focus timeline')
  expect(h.range()).not.toEqual(range)
  await h.click('Zoom in Focus timeline')
  expect(h.range()).toEqual(range)
  expect(field.value).toBe(original)
  expect(format).not.toHaveBeenCalled()
  await h.changeDate(_hygiene_fixtureIso(23792400000, "local-minute"))
  expect(field.value).not.toBe(original)
  expect(format).toHaveBeenCalledWith(Date.parse(_hygiene_fixtureIso(23792400000, "minute")))
})

it('keeps one resolved System time zone across the ruler and date input after an operating-system zone change', async () => {
  const priorZone = process.env.TZ
  try {
    process.env.TZ = 'UTC'
    const h = await mountedTimeline()
    await act(async () => useAppStore.getState().setFocusTimelineRuler(prefs('system')))
    expect(h.element.querySelector('.recent-focus')!.getAttribute('data-time-zone')).toBe('UTC')
    const initialRange = h.range(), initialCounts = h.counts()
    process.env.TZ = 'Asia/Kathmandu'
    const currentSystemZone = new Intl.DateTimeFormat().resolvedOptions().timeZone
    expect(currentSystemZone).not.toBe('UTC')
    await act(async () => {
      const size = h.element.querySelector<HTMLSelectElement>('[aria-label="Focus window size"]')!
      size.value = '6'; size.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(h.element.querySelector('.recent-focus')!.getAttribute('data-time-zone')).toBe(currentSystemZone)
    expect(h.element.querySelector<HTMLInputElement>('[aria-label="Focus history date and time"]')!.value).toBe(_hygiene_fixtureIso(23823900000, "local-minute"))
    const tickInstants = [...h.element.querySelectorAll<HTMLElement>('[data-tick-at]')].map(node => Number(node.dataset.tickAt))
    expect(tickInstants.length).toBeGreaterThan(0)
    for (const instant of tickInstants) expect(createFocusTimeFormatters('Asia/Kathmandu', 'en-GB').clock(instant).slice(-5)).toMatch(/^(00|15|30|45):00$/)
    await h.changeDate(_hygiene_fixtureIso(23824800000, "local-minute"))
    expect(h.range()).toEqual([Date.parse(_hygiene_fixtureIso(23787900000, "minute")), Date.parse(_hygiene_fixtureIso(23809500000, "minute"))])
    expect(initialRange).toEqual([Date.parse(_hygiene_fixtureIso(23792400000, "minute")), Date.parse(_hygiene_fixtureIso(23806800000, "minute"))])
    expect(h.counts()).toEqual(initialCounts)
    expect(h.connect.mock.calls).toEqual([])
  } finally {
    if (priorZone === undefined) delete process.env.TZ
    else process.env.TZ = priorZone
  }
})

// Inspect each virtual row, preserving both the original input identity
// and the source's raw order independently of DOM recycling.
const inputRecords = () => scanRecords(row => ({ input: row.dataset.inputMessageId, raw: row.dataset.recordRawId }))
const expectedInputs = (start: number) => Array.from({ length: 330 - start }, (_, i) => ({ input: expect.any(String), raw: `raw-${i + start}` }))

it('keeps three full pages of real reader records, original body/Range and opaque reading scope through two hundred viewport/grid/zone changes', async () => {
  const h = await mountedTimeline()
  const body = await h.choose(), text = body.querySelector('.log-turn__text')!.firstChild!
  const selection = document.createRange(); selection.selectNodeContents(text); document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(selection)
  const selected = document.getSelection()!.toString(); expect(selected).toContain('Original task 30')
  const viewport = h.element.querySelector<HTMLElement>('.recent-focus__viewport')!; viewport.scrollTop = 37; viewport.scrollLeft = 23
  const before = h.counts(), initialRange = h.range(), initialRecords = await inputRecords()
  expect(initialRecords).toEqual(expectedInputs(30))
  for (let index = 0; index < 200; index++) await act(async () => {
    useAppStore.getState().setFocusTimelineRuler(prefs(index % 2 ? 'Asia/Shanghai' : 'America/New_York', { mode: index % 3 === 0 ? 'free' : index % 3 === 1 ? 'uniform' : 'daily' }))
    const select = h.element.querySelector<HTMLSelectElement>('[aria-label="Focus window size"]')!; select.value = index % 2 ? '4' : '6'; select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(h.counts()).toEqual(before)
  expect(document.querySelector('.recent-focus__message-body')).toBe(body)
  expect(document.getSelection()!.getRangeAt(0)).toBe(selection)
  expect(document.getSelection()!.toString()).toBe(selected)
  expect(await inputRecords()).toEqual(initialRecords)
  expect(body.querySelector('.log-turn__time')!.textContent).toBe(createFocusTimeFormatters('Asia/Shanghai').clock(h.recordedAt))
  expect(viewport.scrollTop).toBe(37); expect(viewport.scrollLeft).toBe(23); expect(h.range()).toEqual(initialRange)
  expect(useAppStore.getState().agentComposerDrafts).toEqual({ original: 'Keep this draft' }); expect(h.connect.mock.calls).toEqual([])
})


it('joins real name-width gestures, eleven window presets and three settings modes without losing bounded reading or selected text', async () => {
  const h = await mountedTimeline()
  await act(async () => useAppStore.getState().setFocusTimelineNameWidth(112))
  const body = await h.choose()
  const text = body.querySelector('.log-turn__text')!.firstChild!, originalRange = document.createRange()
  originalRange.selectNodeContents(text); document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(originalRange)
  const selected = document.getSelection()!.toString(); expect(selected).toContain('Original task 30')
  const viewport = h.element.querySelector<HTMLElement>('.recent-focus__viewport')!
  viewport.scrollTop = 37; viewport.scrollLeft = 23
  const before = h.counts(), initialRecords = await inputRecords()
  expect(initialRecords).toEqual(expectedInputs(30))
  const preserve = () => {
    expect(document.querySelector('.recent-focus__message-body')).toBe(body)
    expect(document.getSelection()!.getRangeAt(0)).toBe(originalRange)
    expect(document.getSelection()!.toString()).toBe(selected)
    expect(viewport.scrollTop).toBe(37); expect(viewport.scrollLeft).toBe(23)
    expect(useAppStore.getState().agentComposerDrafts).toEqual({ original: 'Keep this draft' })
    expect(h.connect.mock.calls).toEqual([])
  }
  const apply = async (mode: FocusRulerPreferences['mode'], zone: string) => {
    await h.click('Focus timeline settings')
    await act(async () => document.querySelector<HTMLInputElement>(`[name="focus-ruler-mode"][value="${mode}"]`)!.click())
    await act(async () => {
      const input = document.querySelector<HTMLButtonElement>('[aria-label="Focus timeline time zone"]')!
      await chooseField(input, zone)
    })
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === 'Apply')!.click())
    expect(useAppStore.getState().focusTimelineRuler).toEqual(prefs(zone, { mode }))
  }
  const separator = h.element.querySelector<HTMLElement>('[aria-label="Resize timeline names"]')!
  expect(separator).not.toBeNull()
  await act(async () => separator.dispatchEvent(new MouseEvent('mousedown', { clientX: 112, button: 0, bubbles: true, cancelable: true })))
  await act(async () => { window.dispatchEvent(new MouseEvent('mousemove', { clientX: 244 })); await new Promise(requestAnimationFrame) })
  expect(useAppStore.getState().focusTimelineNameWidth).toBe(112)
  await act(async () => window.dispatchEvent(new MouseEvent('mouseup')))
  expect(useAppStore.getState().focusTimelineNameWidth).toBe(244); preserve()
  const sizes = h.element.querySelector<HTMLSelectElement>('[aria-label="Focus window size"]')!
  const values = ['0.5', '1', '2', '4', '6', '8', '12', '18', '24', '36', '48']
  expect([...sizes.options].map(option => option.value)).toEqual(values)
  for (const [mode, zone] of [['daily', 'UTC'], ['uniform', 'America/New_York'], ['free', 'Asia/Shanghai']] as const) {
    await apply(mode, zone); preserve()
    for (const value of values) {
      await act(async () => { sizes.value = value; sizes.dispatchEvent(new Event('change', { bubbles: true })) })
      expect(Number(h.range()[1]) - Number(h.range()[0])).toBe(Number(value) * 3_600_000)
      expect(sizes.value).toBe(value); expect(useAppStore.getState().focusTimelineNameWidth).toBe(244)
      expect(useAppStore.getState().focusTimelineRuler).toEqual(prefs(zone, { mode }))
      expect(h.counts()).toEqual(before); preserve()
    }
  }
  expect(await inputRecords()).toEqual(initialRecords)
  const earlier = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === 'Read earlier records')!
  expect(earlier).not.toBeNull(); expect(earlier.disabled).toBe(false)
  const priorCount = h.page.mock.calls.length
  const priorCursor = h.page.mock.calls.at(-1)![0].cursor
  expect(typeof priorCursor).toBe('string')
  await act(async () => earlier.click())
  await h.wait(() => expect(h.page.mock.calls.length).toBeGreaterThan(priorCount))
  await h.wait(() => expect(recordTotal()).toBe(330))
  expect(typeof h.page.mock.calls[priorCount]![0].cursor).toBe('string')
  expect(h.page.mock.calls[priorCount]![0].cursor).not.toBe(priorCursor)
  const extended = await inputRecords()
  expect(extended).toEqual(expectedInputs(0))
  expect(extended.slice(30)).toEqual(initialRecords)
  preserve()
})
