import { fixtureEpoch as _batchFixtureEpoch } from "../../../test/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createDefaultAgentMuxPluginRegistry, type ContinuousProgressLoop, type ScheduleResultRecord } from '@agentmux/core'
import type { FileListParams, FileListResult } from '@agentmux/core/files'
import { moteScheduleInputOperationId, type ScheduleHistoryEntry } from '@agentmux/core/schedule-rpc'
import type { FutureProgressInputOwner } from '@agentmux/host/continuous-progress-loop-manager'
import { DateTime } from 'luxon'
import * as scheduleClock from '../src/renderer/src/lib/schedule-clock'
import * as scheduleCalendar from '@agentmux/core/schedule-calendar'
import { MoteCalendarOccurrenceEditor } from '../src/renderer/src/components/MoteCalendarOccurrenceEditor'
import { MoteCalendar } from '../src/renderer/src/components/MoteCalendar'
import { SettingsNavigation } from '../src/renderer/src/components/SettingsNavigation'
import { motePresenceSourceId } from '@agentmux/core/mote-preferences'
import { MoteUpcoming } from '../src/renderer/src/components/MoteUpcoming'
import { MoteDetailsPanel } from '../src/renderer/src/components/MoteDetailsPanel'
import { MoteWorkface } from '../src/renderer/src/components/MoteWorkface'
import { moteEntryDraftKey } from '../src/renderer/src/lib/mote-entry-hold'
import { CalendarScheduleControl } from '../src/renderer/src/components/CalendarScheduleControl'
import { api } from '../src/renderer/src/lib/api'
import * as calendarWindows from '../src/renderer/src/lib/calendar-windows'
import { useAppStore } from '../src/renderer/src/store'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { observeScheduleChanges } from '../src/renderer/src/lib/schedule-controller'
import { scheduleDefinitionKey, scheduleDraftFor } from '../src/renderer/src/lib/schedule-draft'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { deferred } from './helpers/deferred'
import { composerDOM } from './helpers/composer-dom-fixture'
import { createScheduleRpcFixture } from './helpers/schedule-rpc-fixture'
import { seedMoteWorkface, defaultAgent, neighborAgent, defaultTab, neighborTab, scratchWorkspace, moteDirectoryListing, moteTopics } from './fixtures/mote-workface'
import { scratchTopicDirectoryName } from '@agentmux/host/mote-model'
import type { MoteWorkfaceScope } from '../src/renderer/src/lib/mote-workface'
import { directoryIdentity, homeZoneId } from '../src/shared/space-addresses'
import { readWorkspaceDirectory } from '../src/renderer/src/lib/source-files-discovery'

const dom = composerDOM()
const now = _batchFixtureEpoch(20748, 0, 36000000)
const target = { hostId: defaultAgent.hostId, providerId: defaultAgent.providerId, workspacePath: defaultAgent.workspacePath, agentSessionId: defaultAgent.control.agentSessionId }
const topic = { ...moteTopics[0]!, physicalDirectoryPath: defaultAgent.workspacePath, identityDirectoryPath: defaultAgent.workspacePath, confirmedDirectoryPaths: [defaultAgent.workspacePath] }
const scope: MoteWorkfaceScope = { workspace: scratchWorkspace, topic, rootPath: scratchTopicDirectoryName(topic.id) }
const moteSpaceId = directoryIdentity(scratchWorkspace.hostId, topic.identityDirectoryPath)
const moteTarget = { spaceId: moteSpaceId, zoneId: homeZoneId(moteSpaceId), expectedResource: { hostId: scratchWorkspace.hostId, workspaceId: scratchWorkspace.id, workspacePath: scratchWorkspace.path } }
const reference = { displayWorkspaceId: scratchWorkspace.id, groupId: 'mote-group', tabId: defaultTab.id, regionId: 'default-region' }
const ideaEntry = (rootPath: string, name: string) => ({ name, path: rootPath + '/' + name, isDirectory: false, isSymlink: false, mtimeMs: now })
const saved = (id: string, patch: Partial<ContinuousProgressLoop> = {}): ContinuousProgressLoop => ({ ...target, loopId: id, afterMs: 90000, intervalMs: 1000,
  nextCheckAt: now + 90000, prompt: 'Original countdown ' + id, status: 'active', revision: 1, creationOperationId: 'created-' + id, ...(!patch.moteWork ? { futureIntentId: 'future-' + id } : {}), ...patch })
let fixture: Awaited<ReturnType<typeof createScheduleRpcFixture>> | undefined
beforeEach(() => {
  vi.spyOn(api.automation, 'call').mockResolvedValue({ events: [], next: null, buckets: [] })
  seedMoteWorkface(); useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  useAppStore.setState({ config: { ...useAppStore.getState().config!, automation: { calendarTimezone: 'UTC' } } })
  vi.spyOn(Date, 'now').mockReturnValue(now)
})
afterEach(async () => { await fixture?.dispose(); fixture = undefined })
const idleThread = {
  readInputEpoch: async () => undefined,
  dispatch: async () => { throw new Error('Calendar has no live Thread executor.') },
  reportingInput: async () => null,
  isDispatching: () => false,
  yieldToInput: () => {},
  inspectOccurrence: () => undefined,
  reconcileOccurrence: async () => undefined
}

async function owner(records: ContinuousProgressLoop[], readHistory?: FutureProgressInputOwner['readHistory']) {
  fixture = await createScheduleRpcFixture({ records, now: () => now, futureInputs: { authorizeFutureIntent: async () => {}, saveFutureIntent: async () => {}, ...(readHistory ? { readHistory } : {}) } })
  const rpc = fixture.rpc, manager = fixture.manager
  manager.setMoteScheduleScope(async () => ({ moteId: topic.id, directoryPaths: [target.workspacePath] }))
  manager.setMoteScheduleThreads({
    resource: async () => ({ path: target.workspacePath, executors: () => [] }),
    ...idleThread,
    readHistory: async query => ({ coverage: 'recorded-inputs', entries: [], nextCursor: null, ...(query.bucketStarts ? { buckets: [] } : {}) })
  })
  vi.spyOn(api.schedule, 'catalog').mockImplementation(() => rpc.call('schedule.catalog', {}))
  vi.spyOn(api.schedule, 'subscribe').mockImplementation(params => rpc.call('schedule.subscribe', params))
  vi.spyOn(api.schedule, 'list').mockImplementation(params => rpc.call('schedule.list', params))
  vi.spyOn(api.schedule, 'history').mockImplementation(params => rpc.call('schedule.history', params))
  vi.spyOn(api.schedule, 'inspect').mockImplementation(params => rpc.call('schedule.inspect', params))
  vi.spyOn(api.schedule, 'create').mockImplementation(params => rpc.call('schedule.create', params))
  vi.spyOn(api.schedule, 'editOccurrence').mockImplementation(params => rpc.call('schedule.occurrence.edit', params))
  vi.spyOn(api.schedule, 'pause').mockImplementation(params => rpc.call('schedule.pause', params))
  vi.spyOn(api.schedule, 'resume').mockImplementation(params => rpc.call('schedule.resume', params))
  vi.spyOn(api.schedule, 'cancel').mockImplementation(params => rpc.call('schedule.cancel', params))
  return vi.spyOn(manager, 'call')
}
async function button(text: string) {
  const found = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === text)
  expect(found, text).toBeDefined(); await act(async () => found!.click())
}
async function edit(label: string, value: string, within: ParentNode = dom.container) {
  const input = within.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('[aria-label="' + label + '"]')!
  expect(input, label).not.toBeNull()
  await act(async () => {
    const prototype = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}
async function openForm() {
  if (dom.container.querySelector('button[aria-label="New arrangement"]')) { await button('New arrangement'); return }
  await act(async () => { const disclosure = dom.container.querySelector<HTMLDetailsElement>('.schedule-create')!; disclosure.open = true; disclosure.dispatchEvent(new Event('toggle')) })
}

describe('Calendar Automation hook history', () => {
  const day = calendarWindows.calendarDayWindow(DateTime.fromMillis(now, { zone: 'UTC' }))
  const receipts = Array.from({ length: 21 }, (_, index) => ({
    id: 21 - index, at: now - (index + 1) * 60_000, scheduleId: 'original-heartbeat',
    subscriptionId: 'original-grant', submissionId: 'original-tick-' + index, through: 50 - index
  }))
  const bucket = { count: receipts.length, firstAt: receipts.at(-1)!.at, lastAt: receipts[0]!.at }
  const month = { buckets: [{ ...bucket, from: day.from }], events: [], next: null }
  const latest = { buckets: [], events: receipts.slice(0, 20), next: 2 }

  it('fills a gap after a burst and continues below the already opened Hook pages', async () => {
    await owner([])
    const row = (n: number) => ({
      ...receipts[0]!, id: 3 * n, through: n, at: now - (142 - n) * 1000, submissionId: 'tick-' + n
    })
    // Other Homes can consume IDs between consecutive receipts for this Mote.
    const all = Array.from({ length: 120 }, (_, index) => row(120 - index))
    let reads = 0
    vi.mocked(api.automation.call).mockImplementation(async (_, input) => {
      if ('bucketStarts' in input) return {
        buckets: [{ from: day.from, count: all.length, firstAt: all.at(-1)!.at, lastAt: all[0]!.at }],
        events: [], next: null
      }
      if (!('from' in input)) throw new Error('Expected a history read')
      reads++
      const { before, limit = 20 } = input
      const rows = all.filter(item => before === undefined || item.id < before)
      const events = rows.slice(0, limit)
      return { events, next: rows.length > limit ? events.at(-1)!.id : null, buckets: [] }
    })
    const timeline = () => [...dom.container.querySelectorAll<HTMLElement>('[data-event-kind="hook"] [data-event-occurrence]')]
      .map(node => Number(node.dataset.eventOccurrence))
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await dom.click('button[data-hook]')
    for (let i = 0; i < 4; i++) await button('Earlier hooks')
    const opened = all.slice(0, 100).reverse().map(item => item.at)
    expect(timeline()).toEqual(opened)

    // The refreshed first page leaves one unseen receipt above the five open pages.
    all.unshift(...Array.from({ length: 21 }, (_, index) => row(141 - index)))
    reads = 0
    await button('Refresh hooks')
    expect(timeline()).toEqual(expect.arrayContaining(opened))
    for (let i = 0; i < 2 && timeline().length < all.length; i++) {
      const count = timeline().length
      await button('Earlier hooks')
      expect(timeline().length).toBeGreaterThan(count)
    }
    expect(timeline()).toEqual(all.map(item => item.at).reverse())
    expect(dom.container.textContent).not.toContain('Earlier hooks')
    expect(reads).toBeLessThanOrEqual(3)
  })

  it('scopes a single grid read, then pages, retries and merges original hooks with scheduled events', async () => {
    await owner([saved('calendar-reminder')])
    const read = vi.mocked(api.automation.call).mockResolvedValueOnce(month).mockResolvedValueOnce(latest)
      .mockRejectedValueOnce(new Error('Read interrupted')).mockResolvedValueOnce({ buckets: [], events: receipts.slice(20), next: null })
    await dom.render(<MoteCalendar scope={scope} reference={reference} active={false} />)
    expect(read).not.toHaveBeenCalled()
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await vi.waitFor(() => expect(dom.container.querySelector('[data-calendar-schedule-id="calendar-reminder"]')).not.toBeNull())
    expect(read).toHaveBeenCalledTimes(1)
    const days = [...dom.container.querySelectorAll<HTMLElement>('[data-mote-date]')].map(cell => DateTime.fromISO(cell.dataset.moteDate!, { zone: 'UTC' }).toMillis())
    expect(read).toHaveBeenCalledWith('automation.history', { target: moteTarget, from: days[0], to: days.at(-1)! + 86_400_000, bucketStarts: days })
    const point = dom.container.querySelector<HTMLButtonElement>('button[data-hook]')!
    expect(point?.title).toContain('Hook · Chat events ×21')
    await act(async () => point.click())
    expect(read).toHaveBeenLastCalledWith('automation.history', { target: moteTarget, ...day })
    const selected = dom.container.querySelector<HTMLButtonElement>('[data-focus-event]')!
    expect(selected.textContent).toContain('Context ready')
    expect(selected.textContent).not.toContain('Edit once')
    await act(async () => selected.click())
    const focus = dom.container.querySelector('.mote-calendar__focus')!
    for (const value of ['original-grant', 'original-heartbeat', 'original-tick-0']) expect(focus.textContent).toContain(value)
    expect(api.schedule.editOccurrence).not.toHaveBeenCalled()
    const timeline = () => [...dom.container.querySelectorAll<HTMLElement>('[data-event-occurrence]')].map(node => Number(node.dataset.eventOccurrence))
    expect(timeline()).toEqual([...latest.events.map(item => item.at).reverse(), now + 90_000])
    await button('Earlier hooks')
    expect(dom.container.textContent).toContain('Hook history unavailable')
    expect(timeline()).toHaveLength(21)
    await button('Retry hooks')
    expect(read.mock.calls.slice(2)).toEqual(Array(2).fill(['automation.history', { target: moteTarget, ...day, before: 2 }]))
    expect(timeline()).toEqual([...receipts.map(item => item.at).reverse(), now + 90_000])
    expect(dom.container.textContent).not.toContain('Earlier hooks')
    await button('Upcoming')
    expect(dom.container.textContent).not.toContain('Context ready')
    await dom.click('[aria-label="Search and filter arrangements"]')
    await edit('Search arrangements', 'hook')
    expect(dom.container.textContent).toContain('No matching arrangements')
    expect(read).toHaveBeenCalledTimes(4)
  })

  it('refreshes unfinished older receipts without walking settled or unopened history', async () => {
    await owner([])
    const row = (id: number, status: 'accepted' | 'pending' | 'unknown' | 'completed') => ({
      ...receipts[0]!, id, at: now - (2001 - id) * 1000, submissionId: 'entry-' + id,
      execution: { event: 'group' as const, status, revision: 1, count: 1, threadId: 'original', agentSessionId: 'worker' }
    })
    const all = Array.from({ length: 2000 }, (_, i) => row(2000 - i,
      i === 19 ? 'unknown' : i === 43 ? 'pending' : i === 44 || i >= 80 ? 'accepted' : 'completed'))
    const calls: { before?: number; limit?: number }[] = []
    let fail = false
    const read = vi.mocked(api.automation.call).mockImplementation(async (_, input) => {
      if ('bucketStarts' in input) return month
      if (!('from' in input)) throw new Error('Expected a history read')
      const { before, limit = 20 } = input
      calls.push({ ...(before && { before }), limit })
      if (fail && before && before < 1980) throw new Error('Interrupted earlier page')
      const rows = all.filter(entry => !before || entry.id < before)
      return { events: structuredClone(rows.slice(0, limit)), next: rows.length > limit ? rows[limit - 1]!.id : null, buckets: [] }
    })
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await dom.click('button[data-hook]')
    await button('Earlier hooks')
    await button('Earlier hooks')
    const states = () => [...dom.container.querySelectorAll('[data-event-kind=hook] button.mote-calendar__event small')].map(node => node.textContent)
    expect(states()).toHaveLength(60)
    expect(states()).toEqual(expect.arrayContaining(['Input accepted', 'Outcome unknown', 'Matched · Pending']))

    // One fresh arrival pushes an unresolved original just outside the first page.
    for (const i of [19, 43, 44]) all[i]!.execution.status = 'completed'
    all.unshift(row(2001, 'completed'))
    calls.length = 0
    fail = true
    await button('Refresh hooks')
    expect(states()).toHaveLength(61)
    expect(states()).not.toContain('Outcome unknown')
    expect(states()).toEqual(expect.arrayContaining(['Input accepted', 'Matched · Pending']))
    expect(dom.container.textContent).toContain('Hook history unavailable')
    expect(calls).toHaveLength(3)
    expect(read.mock.calls.at(-1)?.[1]).toMatchObject({ ...day, target: moteTarget })
    fail = false
    await button('Earlier hooks')
    expect(calls.at(-1)).toEqual({ before: 1941, limit: 20 })
    expect(states()).toHaveLength(81)
    expect(dom.container.textContent).toContain('Hook history unavailable')
    calls.length = 0
    await button('Retry hooks')
    expect(states()).toEqual(Array(81).fill('Completed'))
    expect(dom.container.textContent).not.toContain('Hook history unavailable')
    expect(calls.length).toBeLessThanOrEqual(2)
    calls.length = 0
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(calls).toEqual([{ limit: 20 }])
    await button('Earlier hooks')
    expect(calls.at(-1)).toEqual({ before: 1921, limit: 20 })
    expect(states()).toHaveLength(101)
    expect(states().filter(value => value === 'Input accepted')).toHaveLength(20)
  })

  it('keeps the last open receipt while refreshing and retires its check on leaving Calendar history', async () => {
    await owner([])
    const tail = (status: 'accepted' | 'completed') => ({ next: null, buckets: [], events: [{ ...receipts.at(-1)!,
      execution: { event: 'group' as const, status, count: 1, revision: 1, threadId: 'original', agentSessionId: 'worker' } }] })
    let resolve!: (page: ReturnType<typeof tail>) => void
    const delayed = new Promise<ReturnType<typeof tail>>(done => { resolve = done })
    let rechecking = false
    const read = vi.mocked(api.automation.call).mockImplementation(async (_, input) => {
      if ('bucketStarts' in input) return month
      if (!('before' in input)) return latest
      return rechecking ? delayed : tail('accepted')
    })
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await dom.click('button[data-hook]')
    await button('Earlier hooks')
    expect(dom.container.textContent).toContain('Input accepted')
    expect(dom.container.textContent).not.toContain('Earlier hooks')
    rechecking = true
    await button('Refresh hooks')
    expect(read).toHaveBeenLastCalledWith('automation.history', { target: moteTarget, ...day, before: 2, limit: 1 })
    expect(dom.container.textContent).toContain('Input accepted')
    await button('Upcoming')
    await act(async () => resolve(tail('completed')))
    expect(dom.container.querySelector('[data-event-kind=hook]')).toBeNull()
    expect(read).toHaveBeenCalledTimes(6)
  })

  it('shows a persistent Agent separately from the Session that received the original event',async()=>{
    await owner([])
    const open = vi.fn(()=>true)
    const events = [{...receipts[0]!,execution:{event:'group' as const,status:'accepted' as const,revision:1,count:1,
      destination:{kind:'agent' as const,agentId:'persistent-member'},agentSessionId:defaultAgent.control.agentSessionId}}]
    vi.mocked(api.automation.call).mockResolvedValueOnce(month).mockResolvedValueOnce({events,next:null,buckets:[]})
    await dom.render(<MoteCalendar scope={scope} reference={reference} active onSelectDiscussion={open}/>)
    await dom.click('button[data-hook]')
    await dom.click('[data-event-kind=hook] button.mote-calendar__event')
    expect(dom.container.textContent).toContain('persistent-member')
    expect(dom.container.textContent).toContain(defaultAgent.control.agentSessionId)
    await button('Open original discussion')
    expect(open).toHaveBeenCalledWith(expect.objectContaining({tabId:defaultTab.id}))
  })

  it('keeps matched, merged, accepted and unknown separate and opens only the original Hook Session', async () => {
    await owner([])
    const open = vi.fn(() => true)
    const states = ['accepted', 'pending', 'unknown', 'cancelled', 'failed', 'completed'] as const
    const events = states.map((status, index) => ({
      ...receipts[index]!, scheduleId: 'group-automation',
      execution: { event: 'group' as const, status, revision: 3, count: 8, threadId: 'shared-automation',
        ...(status === 'accepted' ? { agentSessionId: defaultAgent.control.agentSessionId } :
          status === 'unknown' ? { agentSessionId: 'unconfirmed-session', issue: 'Awaiting original result' } : {}) }
    }))
    const read = vi.mocked(api.automation.call).mockResolvedValueOnce(month).mockResolvedValueOnce({ events, next: null, buckets: [] })
    await dom.render(<MoteCalendar scope={scope} reference={reference} active onSelectDiscussion={open} />)
    await dom.click('button[data-hook]')
    const rows = [...dom.container.querySelectorAll<HTMLButtonElement>('[data-event-kind=hook] button.mote-calendar__event')]
    expect(rows.map(row => row.querySelector('small')?.textContent)).toEqual(
      ['Completed', 'Failed', 'Cancelled', 'Outcome unknown', 'Matched · Pending', 'Input accepted'].map(label => label + ' · 8 merged'))
    await act(async () => rows[3]!.click())
    expect(dom.container.textContent).toContain('Awaiting original result')
    await button('Open original Thread')
    expect(open).not.toHaveBeenCalled()
    expect(dom.container.textContent).toContain('The original Thread is unavailable')
    await act(async () => rows[5]!.click())
    const details = rows[5]!.parentElement!.textContent
    for (const value of ['Rule v3', 'shared-automation', 'group-automation', defaultAgent.control.agentSessionId]) expect(details).toContain(value)
    await button('Open original Thread')
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ tabId: defaultTab.id }))
    expect(read).toHaveBeenCalledTimes(2)
    expect(api.schedule.create).not.toHaveBeenCalled()
  })

  it.each([1, 20])('reads only the explicitly opened matches among %i receipts and retries the same page', async count => {
    await owner([])
    const events = receipts.slice(0, count).map(receipt => ({ ...receipt,
      execution: { event: 'group' as const, status: 'completed' as const, revision: 1, count: 4 } }))
    const receiptId = events[0]!.id
    const source = { adapterId: 'fixture', accountId: 'local', channelId: 'room' }
    const read = vi.mocked(api.automation.call).mockResolvedValueOnce(month).mockResolvedValueOnce({ events, next: null, buckets: [] })
      .mockResolvedValueOnce({ receiptId, source, items: [
        { sequence: 42, state: 'current', preview: '<b>Preview</b>', truncated: true },
        { sequence: 43, state: 'unavailable', issue: 'Deleted message' },
        { sequence: 45, state: 'current', issue: 'Only metadata was retained.' }
      ], next: 45 }).mockRejectedValueOnce(new Error('Interrupted')).mockResolvedValueOnce({ receiptId, source,
        items: [{ sequence: 49, state: 'current', preview: 'Last match' }], next: null })
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await dom.click('button[data-hook]')
    await dom.click('[data-focus-event]')
    expect(read).toHaveBeenCalledTimes(2)
    await button('Show matches')
    const params = { target: moteTarget, receiptId, limit: 3 }
    expect(read.mock.calls[2]).toEqual(['automation.hits', params])
    for (const text of ['<b>Preview</b>…', 'Deleted message', 'Only metadata was retained.']) expect(dom.container.textContent).toContain(text)
    await button('Next matches')
    await button('Retry matches')
    expect(read.mock.calls.slice(3)).toEqual(Array(2).fill(['automation.hits', { ...params, after: 45 }]))
    expect(dom.container.textContent).toContain('Last match')
    expect(dom.container.textContent).not.toContain('Next matches')
    await button('Hide matches')
    expect(dom.container.textContent).not.toContain('Last match')
    expect(read).toHaveBeenCalledTimes(5)
  })

  it('keeps match pages on the opened receipt and its first confirmed source, including on retry', async () => {
    await owner([])
    const receipt = { ...receipts[0]!, execution: { event: 'direct' as const, status: 'completed' as const, revision: 1, count: 4 } }
    const source = { adapterId: 'fixture', accountId: 'work', channelId: 'room' }
    const last = { receiptId: receipt.id, source, items: [{ sequence: 4, state: 'current' as const, preview: 'Correct match' }], next: null }
    const wrong = [{ sequence: 4, state: 'current' as const, preview: 'Wrong match' }]
    const read = vi.mocked(api.automation.call).mockResolvedValueOnce(month)
      .mockResolvedValueOnce({ events: [receipt], next: null, buckets: [] })
      .mockResolvedValueOnce({ ...last, receiptId: receipt.id + 1, items: wrong })
      .mockResolvedValueOnce({ ...last, items: [{ sequence: 3, state: 'current', preview: 'First page' }], next: 3 })
      .mockResolvedValueOnce({ ...last, source: { ...source, accountId: 'personal' }, items: wrong })
      .mockResolvedValueOnce(last)
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await dom.click('button[data-hook]')
    await dom.click('[data-focus-event]')
    await button('Show matches')
    expect(dom.container.textContent).not.toContain('Wrong match')
    await button('Retry matches')
    expect(dom.container.textContent).toContain('First page')
    await button('Next matches')
    expect(dom.container.textContent).not.toMatch(/Wrong match|First page/)
    await button('Retry matches')
    expect(dom.container.textContent).toContain('Correct match')
    const params = { target: moteTarget, receiptId: receipt.id, limit: 3 }
    expect(read.mock.calls.slice(2)).toEqual([params, params, { ...params, after: 3 }, { ...params, after: 3 }]
      .map(input => ['automation.hits', input]))
  })

  it('retires an outstanding match read when the receipt is closed', async () => {
    await owner([])
    const events = [{ ...receipts[0]!, execution: { event: 'direct' as const, status: 'accepted' as const, revision: 1, count: 1 } }]
    const pending = deferred<Awaited<ReturnType<typeof api.automation.call>>>()
    const read = vi.mocked(api.automation.call).mockResolvedValueOnce(month).mockResolvedValueOnce({ events, next: null, buckets: [] })
      .mockReturnValueOnce(pending.promise)
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await dom.click('button[data-hook]')
    await dom.click('[data-focus-event]')
    await button('Show matches')
    expect(read).toHaveBeenCalledTimes(3)
    await dom.click('[data-focus-event]')
    await dom.click('[data-focus-event]')
    await act(async () => pending.resolve({ receiptId: events[0]!.id, source: { adapterId: 'fixture', accountId: 'local', channelId: 'room' },
      items: [{ sequence: 42, state: 'current', preview: 'Late preview' }], next: null }))
    expect(dom.container.textContent).not.toContain('Late preview')
    expect(dom.container.textContent).toContain('Show matches')
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('ignores late replies after moving off the exact local Home and never reads a remote one', async () => {
    await owner([])
    const pending = deferred<typeof month>()
    const read = vi.mocked(api.automation.call).mockReturnValueOnce(pending.promise)
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    expect(read).toHaveBeenCalledTimes(1)
    const remote = { ...scope, workspace: { ...scope.workspace, hostId: 'remote' } }
    await dom.render(<MoteCalendar scope={remote} reference={reference} active />)
    await act(async () => { pending.resolve(month); await pending.promise })
    expect(dom.container.querySelector('[data-hook]')).toBeNull()
    expect(read).toHaveBeenCalledTimes(1)
    const { identityDirectoryPath: _, ...unreadable } = topic
    const uncertain = { ...scope, issue: 'Directory unavailable', topic: { ...unreadable, readError: 'Read interrupted' } }
    await act(async () => useAppStore.setState({ spaceZoneBindings: {} }))
    await dom.render(<MoteCalendar scope={uncertain} reference={reference} active />)
    expect(read).toHaveBeenCalledTimes(1)
    await act(async () => useAppStore.setState({ spaceZoneBindings: {
      [moteTarget.zoneId]: { spaceId: moteTarget.spaceId, workspaceId: scope.workspace.id, topicId: topic.id }
    } }))
    expect(read).toHaveBeenCalledTimes(2)
    expect(read.mock.calls[1]).toEqual(read.mock.calls[0])
  })

  it('refreshes the grid and open period on request without rereading either on Calendar clock ticks', async () => {
    await owner([])
    const clock = vi.spyOn(scheduleClock, 'useScheduleClock').mockReturnValue(now)
    const read = vi.mocked(api.automation.call).mockResolvedValueOnce(month).mockResolvedValueOnce(latest)
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await dom.click('button[data-hook]')
    expect(read).toHaveBeenCalledTimes(2)
    for (let minute = 1; minute <= 3; minute++) {
      clock.mockReturnValue(now + minute * 60_000)
      await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    }
    expect(read).toHaveBeenCalledTimes(2)
    await button('Refresh hooks')
    expect(read).toHaveBeenCalledTimes(4)
    expect(read.mock.calls.slice(2)).toEqual(expect.arrayContaining(read.mock.calls.slice(0, 2)))
    await button('Upcoming')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(read).toHaveBeenCalledTimes(4)
  })

  it.each([false, true])('keeps an unavailable history distinct from an empty grid (filtered %s)', async filtered => {
    await owner(filtered ? [saved('unrelated')] : [])
    const pending = deferred<typeof month>()
    const read = vi.mocked(api.automation.call).mockReturnValueOnce(pending.promise)
    const empty = filtered ? 'No matching arrangements' : 'No arrangements yet'
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    if (filtered) {
      await dom.click('[aria-label="Search and filter arrangements"]')
      await edit('Search arrangements', 'hook')
    }
    expect(dom.container.textContent).not.toContain(empty)
    await act(async () => pending.reject(new Error('No observation')))
    expect(dom.container.textContent).toContain('Hook history unavailable')
    expect(dom.container.textContent).not.toContain(empty)
    await button('Retry hooks')
    await vi.waitFor(() => expect(dom.container.textContent).toContain(empty))
    expect(read.mock.calls[1]).toEqual(read.mock.calls[0])
  })

  it('keeps confirmed hooks on refresh failure and opens the real hour even without a schedule list', async () => {
    await owner([])
    vi.mocked(api.schedule.list).mockRejectedValue(new Error('Schedule list unavailable'))
    const hour = now - 3_600_000
    const read = vi.mocked(api.automation.call).mockResolvedValueOnce(month).mockRejectedValueOnce(new Error('Lost observation'))
      .mockResolvedValueOnce(month).mockResolvedValueOnce({ ...month, buckets: [{ ...bucket, from: hour }] }).mockResolvedValueOnce(latest)
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    const marker = () => dom.container.querySelector<HTMLElement>('[data-hook]')
    expect(marker()).not.toBeNull()
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(dom.container.textContent).toContain('Hook history unavailable')
    expect(marker()).not.toBeNull()
    await button('Retry hooks')
    expect(read.mock.calls[2]).toEqual(read.mock.calls[0])
    expect(dom.container.textContent).not.toContain('Hook history unavailable')
    await button('Day')
    expect(read).toHaveBeenLastCalledWith('automation.history', { target: moteTarget, ...day,
      bucketStarts: Array.from({ length: 24 }, (_, index) => day.from + index * 3_600_000) })
    expect(marker()?.closest('button')?.getAttribute('aria-label')).toContain('21 recorded')
    await act(async () => marker()!.closest('button')!.click())
    expect(read).toHaveBeenLastCalledWith('automation.history', { target: moteTarget, from: hour, to: now })
    expect(dom.container.querySelectorAll('[data-event-kind="hook"]')).toHaveLength(20)
    expect(dom.container.textContent).toContain('Retry arrangements')
  })
})

describe('Mote calendar original schedule consumer', () => {


  it('keeps a confirmed page when a later schedule read fails and retries through the original scope', async () => {
    const records = Array.from({ length: 65 }, (_, index) => saved('paged-' + index))
    await owner(records)
    const call = vi.mocked(api.schedule.list).getMockImplementation()!
    const held = deferred<void>()
    let fail = true
    vi.mocked(api.schedule.list).mockImplementation(async params => {
      if (params.cursor && fail) { await held.promise; throw new Error('Continuation could not be confirmed') }
      return call(params)
    })
    try {
      await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
      await button('Upcoming')
      await vi.waitFor(() => expect(dom.container.querySelector('[data-schedule-id="paged-0"]')).not.toBeNull())
      expect(dom.container.querySelectorAll('[data-schedule-id]')).toHaveLength(64)
      expect(dom.container.querySelector('[data-schedule-id="paged-64"]')).toBeNull()
      await act(async () => held.resolve())
      await vi.waitFor(() => expect(dom.container.textContent).toContain('Continuation could not be confirmed'))
      expect(dom.container.querySelectorAll('[data-schedule-id]')).toHaveLength(64)
      fail = false
      await button('Retry arrangements')
      await vi.waitFor(() => expect(dom.container.querySelector('[data-schedule-id="paged-64"]')).not.toBeNull())
      expect(dom.container.querySelectorAll('[data-schedule-id]')).toHaveLength(65)
      expect(api.schedule.list).toHaveBeenLastCalledWith(expect.objectContaining({ mote: moteTarget, cursor: expect.any(String) }))
    } finally { held.resolve() }
  })

  it('keeps a fresh occurrence edit when the original succeeds before the reopened retry', async () => {
    const { afterMs: _, ...base } = saved('reopened-series', { nextCheckAt: now + 300_000 })
    const record = { ...base, everyMs: 3_600_000 }
    await owner([record])
    const editOccurrence = vi.mocked(api.schedule.editOccurrence)
    const write = editOccurrence.getMockImplementation()!
    const first = deferred<void>(), retry = deferred<void>()
    for (const release of [first, retry]) editOccurrence.mockImplementationOnce(async params => {
      const receipt = await write(params)
      await release.promise
      return receipt
    })
    const editor = <MoteCalendarOccurrenceEditor record={record} originalAt={record.nextCheckAt} timezone="UTC" now={now}
      accept={vi.fn()} close={vi.fn()} openSeries={vi.fn()} />
    const local = (offset: number) => DateTime.fromMillis(record.nextCheckAt + offset, { zone: 'UTC' }).toFormat("yyyy-MM-dd'T'HH:mm")
    const input = () => dom.container.querySelector<HTMLInputElement>('[aria-label="Move to"]')!
    try {
      await dom.render(editor)
      await edit('Move to', local(600_000))
      await button('Save new time')
      await vi.waitFor(() => expect(editOccurrence).toHaveBeenCalledOnce())
      await dom.render(null)
      await dom.render(editor)
      await button('Retry original operation')
      await vi.waitFor(() => expect(editOccurrence).toHaveBeenCalledTimes(2))
      expect(editOccurrence.mock.calls[1]).toEqual(editOccurrence.mock.calls[0])
      await act(async () => { first.resolve(); await editOccurrence.mock.results[0]!.value })
      expect(input().disabled).toBe(false)
      const fresh = local(1_200_000)
      await edit('Move to', fresh)
      await act(async () => { retry.resolve(); await editOccurrence.mock.results[1]!.value })
      expect(input().value).toBe(fresh)
      expect(editOccurrence).toHaveBeenCalledTimes(2)
    } finally { first.resolve(); retry.resolve() }
  })

  it('edits, skips and restores the same future occurrence inside the selected calendar period', async () => {
    const { afterMs: _, ...base } = saved('editable-series', { prompt: 'Review upcoming work', nextCheckAt: now + 300_000 })
    const record = { ...base, everyMs: 3_600_000 }
    const calls = await owner([record])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    const target = () => dom.container.querySelector<HTMLButtonElement>('[data-calendar-schedule-id="editable-series"]')
    await vi.waitFor(() => expect(target()).not.toBeNull())
    await act(async () => target()!.click())
    const focused = dom.container.querySelector<HTMLButtonElement>('[data-focus-event]')
    expect(focused).not.toBeNull()
    await act(async () => focused!.click())
    const editor = dom.container.querySelector<HTMLElement>('.mote-calendar__occurrence-editor')!
    expect(editor).not.toBeNull()
    expect(editor.textContent).toContain('This occurrence')
    expect(editor.textContent).toContain('Original time')
    expect(editor.textContent).toContain('UTC')
    const shifted = record.nextCheckAt + 600_000
    const local = DateTime.fromMillis(shifted, { zone: 'UTC' }).toFormat("yyyy-MM-dd'T'HH:mm")
    await edit('Move to', local, editor)
    const send = vi.mocked(api.schedule.editOccurrence).getMockImplementation()!
    vi.mocked(api.schedule.editOccurrence).mockImplementationOnce(async params => {
      await send(params)
      throw new Error('Lost occurrence confirmation')
    })
    await button('Save new time')
    await vi.waitFor(() => expect(editor.textContent).toContain('Lost occurrence confirmation'))
    expect(editor.textContent).toContain('Move to')
    await act(async () => editor.querySelector<HTMLButtonElement>('[aria-label="Close occurrence editor"]')!.click())
    await button('Upcoming')
    await vi.waitFor(() => expect(dom.container.querySelector('[data-schedule-id="editable-series"]')?.textContent).toContain('Original time'))
    await button('Retry original operation')
    await vi.waitFor(() => expect(dom.container.querySelector('[data-schedule-id="editable-series"]')?.textContent).not.toContain('Retry original operation'))
    await button('Month')
    await vi.waitFor(() => expect(target()).not.toBeNull())
    await act(async () => target()!.click())
    await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-focus-event]')!.click())
    const afterMove = dom.container.querySelector<HTMLElement>('.mote-calendar__occurrence-editor')!
    expect(afterMove.querySelector<HTMLInputElement>('input')?.value).toBe(local)
    const writes = () => calls.mock.calls.filter(([method]) => method === 'schedule.occurrence.edit')
    expect(writes().slice(0, 2).map(([, input]) => input)).toEqual([writes()[0]![1], writes()[0]![1]])
    expect(writes()[0]![1]).toMatchObject({ scheduleId: record.loopId, originalAt: record.nextCheckAt, change: { kind: 'move', at: shifted } })
    await button('Skip once')
    await vi.waitFor(() => expect(afterMove.textContent).toContain('This occurrence will be skipped.'))
    await button('Restore original time')
    await vi.waitFor(() => expect(afterMove.textContent).toContain('Original time restored.'))
    expect((await fixture!.store.load())[0]).toMatchObject({ loopId: record.loopId, everyMs: record.everyMs,
      nextCheckAt: record.nextCheckAt, occurrenceOverrides: { entries: [] } })
    expect(writes().map(([, input]) => (input as { originalAt: number }).originalAt)).toEqual(Array(4).fill(record.nextCheckAt))
  })

  it('keeps a proposed occurrence time editable when another client has saved a newer revision', async () => {
    const { afterMs: _, ...base } = saved('occurrence-conflict', { nextCheckAt: now + 300_000 })
    const original = { ...base, everyMs: 3_600_000 }
    await owner([original])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    const target = () => dom.container.querySelector<HTMLButtonElement>('[data-calendar-schedule-id="occurrence-conflict"]')
    await vi.waitFor(() => expect(target()).not.toBeNull())
    await act(async () => target()!.click())
    await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-focus-event]')!.click())
    const editor = dom.container.querySelector<HTMLElement>('.mote-calendar__occurrence-editor')!
    const shifted = original.nextCheckAt + 600_000
    const local = DateTime.fromMillis(shifted, { zone: 'UTC' }).toFormat("yyyy-MM-dd'T'HH:mm")
    await edit('Move to', local, editor)
    await fixture!.rpc.call('schedule.update', { scope: 'future', scheduleId: original.loopId, expectedRevision: 1, operationId: 'other-client-update', everyMs: 7_200_000 })
    await button('Save new time')
    await vi.waitFor(() => expect(editor.textContent).toContain('The original edit was not applied'))
    expect(editor.textContent).not.toContain('Retry original operation')
    expect(editor.querySelector<HTMLInputElement>('input')?.value).toBe(local)
    await button('Save new time')
    await vi.waitFor(() => expect(editor.textContent).toContain('Moved to'))
    expect((await fixture!.store.load())[0]).toMatchObject({ revision: 3, nextCheckAt: shifted, everyMs: 7_200_000 })
  })

  it('confirms the original request while showing a later edit to the same occurrence', async () => {
    const { afterMs: _, ...base } = saved('superseded-occurrence', { nextCheckAt: now + 300_000 })
    const record = { ...base, everyMs: 3_600_000 }
    await owner([record])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    const target = () => dom.container.querySelector<HTMLButtonElement>('[data-calendar-schedule-id="superseded-occurrence"]')
    await vi.waitFor(() => expect(target()).not.toBeNull())
    await act(async () => target()!.click())
    await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-focus-event]')!.click())
    const editor = dom.container.querySelector<HTMLElement>('.mote-calendar__occurrence-editor')!
    const local = (at: number) => DateTime.fromMillis(at, { zone: 'UTC' }).toFormat("yyyy-MM-dd'T'HH:mm")
    const shift = record.nextCheckAt + 600_000, later = shift + 300_000
    await edit('Move to', local(shift), editor)
    const send = vi.mocked(api.schedule.editOccurrence).getMockImplementation()!
    vi.mocked(api.schedule.editOccurrence).mockImplementationOnce(async request => {
      await send(request)
      throw new Error('Original acknowledgement lost')
    })
    await button('Save new time')
    await vi.waitFor(() => expect(editor.textContent).toContain('Original acknowledgement lost'))
    await fixture!.rpc.call('schedule.occurrence.edit', { scheduleId: record.loopId, expectedRevision: 2,
      operationId: 'later-edit', originalAt: record.nextCheckAt, change: { kind: 'move', at: later } })
    await button('Check original operation')
    await vi.waitFor(() => expect(editor.textContent).toContain('The original edit was recorded. The current arrangement is shown.'))
    await button('Retry original operation')
    await vi.waitFor(() => expect(editor.textContent).toContain('Original edit confirmed. Current time is'))
    expect(editor.querySelector('input')?.value).toBe(local(later))
  })

  it('keeps the rejected request visible when retried from the arrangement list', async () => {
    const { afterMs: _, ...base } = saved('rejected-occurrence', { nextCheckAt: now + 300_000 })
    const record = { ...base, everyMs: 3_600_000 }
    await owner([record])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    const target = () => dom.container.querySelector<HTMLButtonElement>('[data-calendar-schedule-id="rejected-occurrence"]')
    await vi.waitFor(() => expect(target()).not.toBeNull())
    await act(async () => target()!.click())
    await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-focus-event]')!.click())
    const editor = dom.container.querySelector<HTMLElement>('.mote-calendar__occurrence-editor')!
    const moved = DateTime.fromMillis(record.nextCheckAt + 600_000, { zone: 'UTC' })
    await edit('Move to', moved.toFormat("yyyy-MM-dd'T'HH:mm"), editor)
    vi.mocked(api.schedule.editOccurrence).mockRejectedValueOnce(new Error('Original request did not reach Host'))
    await button('Save new time')
    await vi.waitFor(() => expect(editor.textContent).toContain('Original request did not reach Host'))
    await fixture!.rpc.call('schedule.update', { scope: 'future', scheduleId: record.loopId, expectedRevision: 1,
      operationId: 'new-series-rule', everyMs: 7_200_000 })
    await button('Upcoming')
    await vi.waitFor(() => expect(dom.container.querySelector('[data-schedule-id="rejected-occurrence"]')).not.toBeNull())
    await button('Retry original operation')
    const row = dom.container.querySelector('[data-schedule-id="rejected-occurrence"]')!
    await vi.waitFor(() => expect(row.textContent).toContain('The original edit was not applied'))
    expect(row.textContent).toContain('Move to ' + moved.toFormat('ccc, LLL d · HH:mm ZZZZ'))
    expect(row.textContent).not.toContain('Retry original operation')
    expect(fixture!.manager.inspectLoop(record.loopId)).toMatchObject({ everyMs: 7_200_000, revision: 2 })
  })

  it('focuses the calendar arrangement that was clicked', async () => {
    const first = saved('earlier', { prompt: 'Review earlier evidence', nextCheckAt: now + 60000 })
    const selected = saved('selected', { prompt: 'Review selected evidence', nextCheckAt: now + 120000 })
    await owner([first, selected])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    const target = () => dom.container.querySelector<HTMLButtonElement>('[data-calendar-schedule-id="selected"]')
    await vi.waitFor(() => expect(target()).toBeTruthy())
    await act(async () => target()!.click())
    await vi.waitFor(() => expect(dom.container.querySelector('.mote-calendar__highlight')?.textContent).toContain('Review selected evidence'))
  })

  it('shows the fifth confirmed history row while the first schedule read is held', async () => {
    const held = deferred<void>()
    const ids = ['01-held', '02-ready', '03-ready', '04-ready', '05-ready']
    const occurrenceAt = now - 60000
    await owner(ids.map(id => saved(id, { lastOccurrenceAt: occurrenceAt, lastOutcome: 'sent' })), async (loop, query) => {
      if (query.bucketStarts) return { coverage: 'recorded-inputs', entries: [], buckets: [], nextCursor: null }
      if (loop.loopId === ids[0]) await held.promise
      return { coverage: 'recorded-inputs', nextCursor: null, entries: [{
        operationId: 'original-' + loop.loopId, occurrenceAt, runId: 'original-run', delivery: 'terminal-confirmed',
        nativeResult: { state: 'unknown' }, recap: { text: 'Original input for ' + loop.loopId, truncated: false }
      }] }
    })
    try {
      await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
      await vi.waitFor(() => expect(api.schedule.list).toHaveBeenCalled())
      const date = DateTime.fromMillis(now, { zone: 'UTC' }).toISODate()
      await act(async () => dom.container.querySelector<HTMLButtonElement>(`[data-mote-date="${date}"]`)!.click())
      const event = (id: string) => dom.container.querySelector(`[data-event-kind="recorded"] [data-event-schedule="${id}"]`)
      await vi.waitFor(() => expect(event(ids[4]!)).toBeTruthy())
      expect(event(ids[0]!)).toBeNull()
      await act(async () => held.resolve())
      await vi.waitFor(() => expect(event(ids[0]!)).toBeTruthy())
    } finally { held.resolve() }
  })

  it.each([true, false])('opens an earlier internal occurrence only with its own Thread identity (%s)', async hasOriginal => {
    const day = DateTime.fromMillis(now, { zone: 'UTC' })
    const occurrenceAt = day.startOf('day').plus({ hours: 1 }).toMillis()
    const later = occurrenceAt + 3600_000, scheduleId = 'internal-history'
    const { futureIntentId: _, ...base } = saved(scheduleId)
    await owner([{ ...base, agentSessionId: '', providerId: '', moteWork: { kind: 'internal', mote: moteTarget, thread: 'per-occurrence' },
      lastMotePublication: { occurrenceAt: later, conversationId: 'later-thread', messageId: moteScheduleInputOperationId(scheduleId, later),
        operationId: `scheduled/${scheduleId}/${later}`, agentSessionId: neighborAgent.control.agentSessionId, runId: neighborAgent.control.run.runId },
      lastOccurrenceAt: later, lastOutcome: 'sent', prompt: 'Review original occurrence', revision: 2,
      threadPromptRevisions: [{ operationId: 'new-body', expectedRevision: 1, recordedAt: later, requestDigest: 'a'.repeat(64),
        actor: { kind: 'user', id: 'person' }, prompt: 'Entirely different future work', selection: { scope: 'all' } }] }])
    const original: ScheduleHistoryEntry = {
      occurrenceAt, operationId: moteScheduleInputOperationId(scheduleId, occurrenceAt), runId: defaultAgent.control.run.runId,
      delivery: 'native-admitted', nativeResult: { state: 'completed', observedAt: occurrenceAt + 1000 },
      recap: { text: 'First original instruction', truncated: false },
      ...(hasOriginal ? { threadId: 'original-thread', agentSessionId: defaultAgent.control.agentSessionId } : {})
    }
    vi.spyOn(api.schedule, 'history').mockImplementation(async query => ({
      scheduleId: query.scheduleId, from: query.from, to: query.to, executionScope: 'connected-host',
      coverage: 'recorded-inputs', nextCursor: null,
      entries: !query.bucketStarts && occurrenceAt >= query.from && occurrenceAt < query.to ? [original] : [],
      ...(query.bucketStarts ? { buckets: [] } : {})
    }))
    const open = vi.fn(() => true)
    await dom.render(<MoteCalendar scope={scope} reference={reference} active onSelectDiscussion={open} />)
    const selected = () => dom.container.querySelector<HTMLButtonElement>(`[data-mote-date="${day.toISODate()}"]`)
    await vi.waitFor(() => expect(selected()).not.toBeNull())
    await act(async () => selected()!.click())
    const event = () => dom.container.querySelector<HTMLButtonElement>('button[data-event-schedule="internal-history"]')
    await vi.waitFor(() => expect(event()?.textContent).toContain('First original instruction'))
    expect(event()!.textContent).not.toContain('Entirely different future work')
    await act(async () => event()!.click())
    expect(dom.container.textContent).toContain('First original instruction')
    await button(hasOriginal ? 'Open original Thread' : 'Open original discussion')
    if (hasOriginal) expect(open).toHaveBeenCalledWith(expect.objectContaining({ tabId: defaultTab.id }))
    else {
      expect(open).not.toHaveBeenCalled()
      expect(dom.container.textContent).toContain('The original Thread is unavailable in this workface')
    }
  })

  it('reads a cancelled subscription result only when its original Calendar occurrence is opened', async () => {
    const acceptedAt = now - 60_000
    const { afterMs: _, ...base } = saved('dreaming-result')
    const definition = createDefaultAgentMuxPluginRegistry().scheduleCatalog().find(entry => entry.reference.scheduleId === 'dreaming-rsi')!
    const record = { ...base, everyMs: 604_800_000, status: 'stopped' as const, lastOccurrenceAt: acceptedAt, lastOutcome: 'sent' as const,
      subscription: { definition, requestDigest: '0'.repeat(64) } }
    const source = { scheduleId: record.loopId, occurrenceAt: acceptedAt, inputOperationId: 'dreaming-original-input' }
    const result: ScheduleResultRecord = { reference: source, definition: definition.reference, publishedAt: acceptedAt + 1000,
      author: { hostId: target.hostId, agentSessionId: target.agentSessionId, runId: 'original-dreaming-run' },
      result: { kind: 'method-candidate', problem: 'The active work used an old decision.',
        method: 'Look up the latest confirmed decision for this workface.', scope: 'Decisions recorded in this workface.',
        falsifier: 'A similar decision in another workface leaves this work unchanged.', sources: ['work-evidence.md#decision-3'] } }
    await owner([record], async (_loop, query) => ({ coverage: 'recorded-inputs', nextCursor: null,
      entries: !query.bucketStarts && acceptedAt >= query.from && acceptedAt < query.to ? [
        { occurrenceAt: acceptedAt, operationId: source.inputOperationId, runId: result.author.runId, delivery: 'native-admitted',
          nativeResult: { state: 'completed', observedAt: acceptedAt + 1000 }, recap: { text: 'Review the original evidence.', truncated: false } }
      ] : [], ...(query.bucketStarts ? { buckets: [] } : {}) }))
    await fixture!.store.publishResult(result, async () => {})
    const read = vi.spyOn(api.schedule, 'readResult').mockImplementation(input => fixture!.rpc.call('schedule.result.read', input))
    read.mockRejectedValueOnce(new Error('The original report cannot be read right now.'))
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    const date = DateTime.fromMillis(acceptedAt, { zone: 'UTC' }).toISODate()
    const day = () => dom.container.querySelector<HTMLButtonElement>(`[data-mote-date="${date}"]`)
    await vi.waitFor(() => expect(day()).not.toBeNull())
    await act(async () => { day()!.click() })
    const event = () => dom.container.querySelector<HTMLButtonElement>(
      `[data-event-kind="recorded"] [data-event-schedule="${record.loopId}"][data-event-occurrence="${acceptedAt}"]`)
    await vi.waitFor(() => expect(event()).not.toBeNull())
    expect(read).not.toHaveBeenCalled()
    await act(async () => { event()!.click() })
    await vi.waitFor(() => expect(dom.container.textContent).toContain('The original report cannot be read'))
    await button('Retry result')
    await vi.waitFor(() => expect(dom.container.querySelector('.schedule-result-panel')?.textContent).toContain('Look up the latest confirmed decision'))
    expect(read.mock.calls).toEqual([[source], [source]])
    expect(dom.container.querySelector('.schedule-result-panel')?.textContent).toContain('Proposed')
    expect(dom.container.querySelector('.schedule-result-panel header time')?.getAttribute('datetime')).toBe(new Date(acceptedAt).toISOString())
    expect(dom.container.querySelector('.schedule-result-panel')?.textContent).toContain('work-evidence.md#decision-3')
    expect(dom.container.textContent).toContain('Original input')
  })

  it('subscribes from the real Calendar and changes visibility without pausing the original schedule', async () => {
    const calls = await owner([])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Subscribe')
    const dialog = () => document.body.querySelector<HTMLElement>('.schedule-subscription-dialog')
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('DreamingRSI'))
    await edit('Search schedules', 'No definition with this name', dialog()!)
    expect(dialog()?.querySelector('.schedule-subscription-dialog__message[role="status"]')?.textContent).toBe('No matching schedules.')
    await edit('Search schedules', '', dialog()!)
    expect(calls.mock.calls.some(([method]) => method === 'schedule.subscribe')).toBe(false)
    expect(dialog()!.textContent).toContain('New subscriptions reuse a dedicated thread by default')
    const pick = dialog()!.querySelector<HTMLButtonElement>('[aria-label="Subscribe to DreamingRSI"]')!
    expect(pick.closest('li')?.textContent).toContain('Every week')
    expect(dialog()!.querySelector('form')).toBeNull()
    const calendarMode = () => dom.container.querySelector('[role="tab"][aria-selected="true"]')?.textContent
    expect(calendarMode()).toBe('Month')
    await act(async () => { pick.click() })
    const view = () => dialog()?.querySelector<HTMLButtonElement>('[aria-label="View DreamingRSI subscription"]')
    await vi.waitFor(() => expect(view()).toBeTruthy())
    expect(dialog()!.textContent).toContain('Subscribed')
    expect(calendarMode()).toBe('Month')
    expect(calls.mock.calls.filter(([method]) => method === 'schedule.subscribe')).toHaveLength(1)
    await act(async () => { view()!.click() })
    await vi.waitFor(() => expect(dom.container.querySelector('[aria-label="Show DreamingRSI on calendar"]')).not.toBeNull())
    expect(calendarMode()).toBe('Upcoming')
    const request = calls.mock.calls.find(([method]) => method === 'schedule.subscribe')?.[1]
    expect(request).not.toHaveProperty('target')
    expect(request).toMatchObject({ mote: { target: moteTarget, thread: 'reuse' }, definition: { scheduleId: 'dreaming-rsi', pluginId: 'agentmux.builtins' } })
    const [record] = fixture!.manager.list()
    const row = () => dom.container.querySelector(`[data-schedule-id="${record!.loopId}"]`)
    await vi.waitFor(() => expect(row()?.textContent).toContain('DreamingRSI'))
    const visibility = dom.container.querySelector<HTMLInputElement>('[aria-label="Show DreamingRSI on calendar"]')!
    await act(async () => { visibility.click() })
    expect(row()).toBeNull()
    expect(calls.mock.calls.some(([method]) => method === 'schedule.pause')).toBe(false)
    expect(fixture!.manager.list()[0]?.status).toBe('active')
    await act(async () => { visibility.click() })
    expect(row()?.textContent).toContain('DreamingRSI')
    const cancel = [...row()!.querySelectorAll('button')].find(button => button.textContent === 'Cancel subscription')!
    await act(async () => { cancel.click() })
    await vi.waitFor(() => expect(fixture!.manager.list()[0]?.status).toBe('stopped'))
    expect(fixture!.manager.list()[0]?.loopId).toBe(record!.loopId)
  })

  it('filters the real Host schedule catalog by purpose', async () => {
    await owner([])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Subscribe')
    const dialog = () => document.body.querySelector<HTMLElement>('.schedule-subscription-dialog')!
    const subscribe = (title: string) => dialog()?.querySelector('[aria-label="Subscribe to ' + title + '"]')
    await vi.waitFor(() => expect(subscribe('Goal progress check')).toBeTruthy())
    const filter = (label: string) => [...dialog().querySelectorAll<HTMLButtonElement>('[aria-label="Schedule category"] button')]
      .find(control => control.textContent === label)!
    await act(async () => { filter('AgentMux').click() })
    expect(subscribe('Goal progress check')).not.toBeNull()
    expect(subscribe('DreamingRSI')).toBeNull()
    await act(async () => { filter('General').click() })
    expect(subscribe('DreamingRSI')).not.toBeNull()
    expect(subscribe('Goal progress check')).toBeNull()
    expect(fixture!.manager.list()).toHaveLength(0)
  })

  it('opens the original care settings from the official schedule catalog', async () => {
    await owner([])
    const read = vi.spyOn(api.motePreferences, 'read').mockImplementation(async input => {
      if (input.kind !== 'quick') throw new Error('Expected quick preferences')
      return { kind: input.kind, target: input.target, status: 'unconfirmed', source: null, defaults: null, choices: null, main: null,
        issue: 'Fixture keeps original preferences unavailable.' }
    })
    try {
      await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
      await button('Subscribe')
      const manage = () => document.querySelector<HTMLButtonElement>('[aria-label="Manage automatic care"]')
      await vi.waitFor(() => expect(manage()).toBeTruthy())
      expect(manage()!.closest('li')?.querySelector('[aria-label="Subscribe to Automatic care (Heartbeat)"]')).toBeNull()
      await act(async () => { manage()!.click() })
      await vi.waitFor(() => expect(document.querySelector('.mote-quick-mode-dialog .mote-quick-mode__heartbeat')).toBeTruthy())
      expect(read).toHaveBeenCalledWith({ kind: 'quick', target: moteTarget, includeChoices: false })
      expect(read.mock.calls.every(([input]) => input.kind === 'quick' && input.includeChoices === false)).toBe(true)
      expect(document.querySelector('.mote-quick-mode-dialog [aria-label="Conversation settings"]')).toBeNull()
      expect(api.schedule.subscribe).not.toHaveBeenCalled()
      expect(fixture!.manager.list()).toHaveLength(0)
      await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Close automatic care"]')!.click() })
      expect(document.querySelector('.mote-quick-mode-dialog')).toBeNull()
      expect(manage()).toBeTruthy()
    } finally {
      read.mockRestore()
    }
  })

  it('filters ordinary arrangements through a single Mote personal calendar', async () => {
    const author = { hostId: neighborAgent.hostId, agentSessionId: neighborAgent.control.agentSessionId }
    const sourceId = 'mote-main:' + createHash('sha256').update(JSON.stringify({ hostId: scope.workspace.hostId, moteId: topic.id })).digest('hex')
    const { futureIntentId: _groupIntent, ...group } = saved('original-group', {
      workspacePath: scratchWorkspace.path + '/original-group-home',
      moteWork: { kind: 'group', mote: moteTarget, groupId: 'original-group', recipients: [{ moteId: 'peer', generation: 'original' }] }
    })
    const { afterMs: _oneShot, ...recurring } = saved('plugin-subscription', { createdByAgent: author })
    const definition = createDefaultAgentMuxPluginRegistry().scheduleCatalog().find(entry => entry.reference.scheduleId === 'dreaming-rsi')!
    await owner([
      saved('fixed-care', { managedSource: { sourceId, revision: 'original' } }),
      saved('authored-by-neighbor', { createdByAgent: author }),
      saved('original-directory'),
      group,
      { ...recurring, everyMs: 604_800_000, subscription: { definition, requestDigest: '0'.repeat(64) } }
    ])
    const quickRead = vi.spyOn(api.motePreferences, 'read').mockImplementation(async input => {
      if (input.kind !== 'quick') throw new Error('Expected quick preferences')
      return { kind: input.kind, target: input.target, status: 'unconfirmed', source: null, defaults: null, choices: null, main: null,
        issue: 'Fixture keeps original preferences unavailable.' }
    })
    try {
      await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
      await button('Upcoming')
      const row = (id: string) => dom.container.querySelector('[data-schedule-id="' + id + '"]')
      await vi.waitFor(() => expect(row('original-group')).toBeTruthy())
      expect(quickRead).not.toHaveBeenCalled()
      await act(async () => dom.container.querySelector<HTMLButtonElement>('.mote-calendar__saved-button')!.click())
      const pane = dom.container.querySelector('[aria-label="Subscribed schedules"]')!
      const personalSources = pane.querySelectorAll<HTMLInputElement>('[aria-label^="Show Personal calendar"]')
      expect(personalSources).toHaveLength(1)
      const personal = personalSources[0]!
      expect(personal.getAttribute('aria-label')).toBe('Show Personal calendar for ' + topic.title)
      expect(personal.checked).toBe(true)
      const care = pane.querySelector<HTMLInputElement>('[aria-label="Show Automatic care on calendar"]')!
      await act(async () => personal.click())
      expect(row('authored-by-neighbor')).toBeNull()
      expect(row('original-directory')).toBeNull()
      expect(row('original-group')).toBeNull()
      expect(row('fixed-care')).toBeTruthy()
      expect(row('plugin-subscription')).toBeTruthy()
      await act(async () => care.click())
      await dom.render(<MoteCalendar scope={scope} reference={reference} active openRequest={{ scheduleId: 'original-directory' }} />)
      await vi.waitFor(() => expect(row('original-directory')?.querySelector('details')?.open).toBe(true))
      expect(personal.checked).toBe(true)
      expect(row('original-group')).toBeTruthy()
      expect(care.checked).toBe(false)
      expect(row('fixed-care')).toBeNull()
      await act(async () => care.click())
      expect(row('fixed-care')).toBeTruthy()
      expect(row('fixed-care')?.textContent).not.toContain('Cancel arrangement')
      const plugin = pane.querySelector<HTMLInputElement>('[aria-label="Show ' + definition.title + ' on calendar"]')!
      await act(async () => { personal.click(); care.click(); plugin.click() })
      expect([personal, care, plugin].every(input => !input.checked)).toBe(true)
      await act(async () => dom.container.querySelector<HTMLButtonElement>('.mote-calendar__saved-button')!.click())
      expect(row('original-directory')).toBeNull()
      await act(async () => dom.container.querySelector<HTMLButtonElement>('.mote-calendar__saved-button')!.click())
      expect(row('plugin-subscription')).toBeNull()
      await dom.render(<MoteCalendar scope={scope} reference={reference} active={false} />)
      await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
      await vi.waitFor(() => {
        expect(row('original-directory')).toBeTruthy()
        expect(row('fixed-care')).toBeTruthy()
        expect(row('plugin-subscription')).toBeTruthy()
      })
      expect([...dom.container.querySelectorAll<HTMLInputElement>('[aria-label="Subscribed schedules"] input[type=checkbox]')]
        .map(input => input.checked)).toEqual([true, true, true])
      expect(fixture!.manager.list().every(record => record.status === 'active')).toBe(true)
      const manage = dom.container.querySelector<HTMLButtonElement>('[aria-label="Manage automatic care"]')!
      await act(async () => { manage.click() })
      await vi.waitFor(() => expect(document.querySelector('.mote-quick-mode-dialog .mote-quick-mode__heartbeat')).toBeTruthy())
      expect(quickRead).toHaveBeenCalledWith({ kind: 'quick', target: moteTarget, includeChoices: false })
      await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Close automatic care"]')!.click() })
      expect(dom.container.querySelector('[aria-label="Subscribed schedules"]')?.contains(manage)).toBe(true)
      expect(api.schedule.pause).not.toHaveBeenCalled()
      expect(api.schedule.resume).not.toHaveBeenCalled()
      expect(api.schedule.cancel).not.toHaveBeenCalled()
    } finally {
      quickRead.mockRestore()
    }
  })

  it('keeps a keyboard user’s new focus while their original subscription saves', async () => {
    await owner([])
    const send = vi.mocked(api.schedule.subscribe).getMockImplementation()!
    const held = deferred<void>()
    vi.mocked(api.schedule.subscribe).mockImplementation(async params => { await held.promise; return send(params) })
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Subscribe')
    const options = () => document.querySelector<HTMLButtonElement>('[aria-label="Options for Daily work plan"]')
    try {
      await vi.waitFor(() => expect(options()).not.toBeNull())
      await act(async () => options()!.click())
      const submit = document.querySelector<HTMLButtonElement>('form[aria-label="Customize Daily work plan"] button[type="submit"]')!
      await act(async () => { submit.focus(); submit.click() })
      await vi.waitFor(() => expect(submit.getAttribute('aria-busy')).toBe('true'))
      const search = document.querySelector<HTMLInputElement>('[aria-label="Search schedules"]')!
      await act(async () => { search.focus(); held.resolve() })
      await vi.waitFor(() => expect(document.querySelector('[aria-label="View Daily work plan subscription"]')).not.toBeNull())
      expect(document.activeElement).toBe(search)
    } finally { held.resolve() }
  })

  it('customizes the subscription inline and saves the exact timing and Thread policy', async () => {
    await owner([])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Subscribe')
    const dialog = () => document.body.querySelector<HTMLElement>('.schedule-subscription-dialog')!
    const options = () => dialog()?.querySelector<HTMLButtonElement>('[aria-label="Options for Daily work plan"]')
    await vi.waitFor(() => expect(options()).toBeTruthy())
    await act(async () => { options()!.click() })
    const form = dialog().querySelector<HTMLFormElement>('form[aria-label="Customize Daily work plan"]')!
    expect(form.closest('li')?.querySelector('h4')?.textContent).toBe('Daily work plan')
    const offered = createDefaultAgentMuxPluginRegistry().scheduleCatalog().find(entry => entry.reference.scheduleId === 'daily-work-plan')!
    expect(form.textContent).toContain(`Definition v${offered.reference.version}`)
    expect(dialog().textContent).toContain('DreamingRSI')
    expect(api.schedule.subscribe).not.toHaveBeenCalled()
    const thumbnail = form.closest('li')!.querySelector('[data-schedule-thumbnail="official"]')!
    expect(thumbnail.querySelectorAll('[data-beat]')).toHaveLength(7)
    await edit('Repeat frequency', 'weekly', form)
    expect(thumbnail.querySelectorAll('[data-beat]')).toHaveLength(1)
    expect(thumbnail.querySelector('strong')?.textContent).toBe('09:00')
    await edit('Schedule Thread', 'per-occurrence', form)
    const entry = scheduleDefinitionKey(offered.reference)
    const originalDraft = () => Object.values(useLauncherState.getState().drafts)
      .map(draft => scheduleDraftFor(draft.schedule, entry)).find(Boolean)
    expect(originalDraft()?.subscriptionForm).toMatchObject({ cadence: 'weekly', thread: 'per-occurrence' })
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!
    await act(async () => { submit.focus(); submit.click() })
    await vi.waitFor(() => expect(document.activeElement).toBe(dialog().querySelector('[aria-label="View Daily work plan subscription"]')))
    expect(vi.mocked(api.schedule.subscribe).mock.calls[0]?.[0]).toMatchObject({ mote: { target: moteTarget, thread: 'per-occurrence' },
      definition: { scheduleId: 'daily-work-plan' }, timing: { calendar: { kind: 'weekly', weekday: 1, time: '09:00', timezone: 'UTC' } } })
    expect(dialog().querySelector('form')).toBeNull()
    expect(originalDraft()).toBeUndefined()

    const savedId = fixture!.manager.list()[0]!.loopId
    await act(async () => dialog().querySelector<HTMLButtonElement>('[aria-label="Add another Daily work plan subscription"]')!.click())
    const another = dialog().querySelector<HTMLFormElement>('form')!
    const preview = another.closest('li')!.querySelector('[data-schedule-thumbnail="official"]')!
    expect(preview.querySelectorAll('[data-beat]')).toHaveLength(7)
    expect(another.closest('li')?.textContent).toContain('Official')
    await edit('Repeat frequency', 'every', another)
    const interval = another.querySelector<HTMLInputElement>('input[type="number"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(interval, '')
      interval.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(another.closest('li')?.textContent).toContain('Check timing')
    expect(preview.querySelector('[data-beat]')).toBeNull()
    await edit('Repeat frequency', 'default', another)
    await act(async () => another.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    await vi.waitFor(() => expect(dialog().querySelector('[aria-label="Choose Daily work plan subscription"]')).toBeTruthy())
    const view = dialog().querySelector<HTMLButtonElement>('[aria-label="View Daily work plan subscription"]')!
    expect(view.disabled).toBe(false)
    await edit('Choose Daily work plan subscription', '', dialog())
    expect(view.disabled).toBe(true)
    expect(view.closest('li')?.querySelector('[data-beat]')).toBeNull()
    await edit('Choose Daily work plan subscription', savedId, dialog())
    await act(async () => view.click())
    await vi.waitFor(() => expect(dom.container.querySelector(`[data-schedule-id="${savedId}"]`)).not.toBeNull())
  })

  it('keeps separate subscription options through collapse, other entries and a reopened Calendar', async () => {
    await owner([])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Subscribe')
    const dialog = () => document.body.querySelector<HTMLElement>('.schedule-subscription-dialog')!
    const option = (name: string) => dialog()?.querySelector<HTMLButtonElement>(`[aria-label="Options for ${name}"]`)
    await vi.waitFor(() => expect(option('Daily work plan')).toBeTruthy())
    await act(async () => option('Daily work plan')!.click())
    await edit('Repeat frequency', 'weekly', dialog())
    await edit('Schedule Thread', 'per-occurrence', dialog())
    await act(async () => option('Daily work plan')!.click())
    expect(dialog().querySelector('form')).toBeNull()
    await act(async () => option('DreamingRSI')!.click())
    await edit('Repeat frequency', 'every', dialog())
    await act(async () => dialog().querySelector<HTMLButtonElement>('[aria-label="Close schedule subscriptions"]')!.click())
    await button('Subscribe')
    await vi.waitFor(() => expect(option('Daily work plan')).toBeTruthy())
    await act(async () => option('Daily work plan')!.click())
    expect(dialog().querySelector<HTMLSelectElement>('[aria-label="Repeat frequency"]')?.value).toBe('weekly')
    expect(dialog().querySelector<HTMLSelectElement>('[aria-label="Schedule Thread"]')?.value).toBe('per-occurrence')
    await act(async () => option('DreamingRSI')!.click())
    expect(dialog().querySelector<HTMLSelectElement>('[aria-label="Repeat frequency"]')?.value).toBe('every')
    expect(api.schedule.subscribe).not.toHaveBeenCalled()
  })

  it('retains an existing unknown subscription when its definition disappears and another definition saves', async () => {
    await owner([])
    const definition = createDefaultAgentMuxPluginRegistry().scheduleCatalog().find(entry => entry.reference.scheduleId === 'dreaming-rsi')!
    const original = { mote: { target: moteTarget, thread: 'reuse' as const }, definition: definition.reference, operationId: 'lost-original-subscription' }
    await fixture!.rpc.call('schedule.subscribe', original)
    const key = 'mote-schedule-subscribe:' + JSON.stringify([scope.workspace.hostId, scope.workspace.id, scope.workspace.path, scope.topic.id])
    useLauncherState.getState().setScheduleDraft(key, { pending: { action: 'subscribe', params: original } })
    const catalog = await fixture!.rpc.call('schedule.catalog', {})
    vi.mocked(api.schedule.catalog).mockResolvedValue({ ...catalog, definitions: catalog.definitions.filter(entry => entry.reference.scheduleId !== 'dreaming-rsi') })
    vi.mocked(api.schedule.list).mockRejectedValueOnce(new Error('Original subscriptions are unavailable'))
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Subscribe')
    const dialog = () => document.body.querySelector<HTMLElement>('.schedule-subscription-dialog')!
    const control = (name: string) => [...dialog().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === name)
    await vi.waitFor(() => expect(dialog().querySelector('[aria-label="Add a new Daily work plan subscription"]')).toBeTruthy())
    expect(control('Check subscriptions')).toBeDefined()
    await act(async () => dialog().querySelector<HTMLButtonElement>('[aria-label="Add a new Daily work plan subscription"]')!.click())
    await vi.waitFor(() => expect(dialog().querySelector('[aria-label="View Daily work plan subscription"]')).toBeTruthy())
    expect(vi.mocked(api.schedule.subscribe).mock.calls).toHaveLength(1)
    expect(control('Check original operation')).toBeDefined()
    await act(async () => control('Check original operation')!.click())
    await vi.waitFor(() => expect(dialog().textContent).toContain('save receipt is still unconfirmed'))
    await act(async () => control('Retry original operation')!.click())
    await vi.waitFor(() => expect(control('Check original operation')).toBeUndefined())
    expect(vi.mocked(api.schedule.subscribe).mock.calls[1]).toEqual([original])
    expect(await fixture!.store.load()).toHaveLength(2)
  })

  it('blocks another view during the first subscription checkpoint and releases only the unsent subscription', async () => {
    await owner([])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Subscribe')
    const dialog = () => document.querySelector<HTMLElement>('.schedule-subscription-dialog')!
    const action = () => dialog()?.querySelector<HTMLButtonElement>('[aria-label="Subscribe to DreamingRSI"]')
    const retry = () => [...dialog().querySelectorAll<HTMLButtonElement>('button')].find(control => control.textContent === 'Retry original operation')
    await vi.waitFor(() => expect(action()).toBeTruthy())
    const held = deferred<void>()
    vi.spyOn(desktopUserFragments, 'checkpoint').mockReturnValueOnce(held.promise)
    try {
      await act(async () => action()!.click())
      await act(async () => dialog().querySelector<HTMLButtonElement>('[aria-label="Close schedule subscriptions"]')!.click())
      await button('Subscribe')
      await vi.waitFor(() => expect(retry()).toBeTruthy())
      await act(async () => retry()!.click())
      expect(api.schedule.subscribe).not.toHaveBeenCalled()
      await act(async () => held.reject(Error('First checkpoint failed')))
      await vi.waitFor(() => expect(retry()).toBeUndefined())
      await act(async () => action()!.click())
      await vi.waitFor(() => expect(dialog().querySelector('[aria-label="View DreamingRSI subscription"]')).toBeTruthy())
      expect(api.schedule.subscribe).toHaveBeenCalledOnce()
      expect(await fixture!.store.load()).toHaveLength(1)
    } finally { held.resolve() }
  })

  it.each([false, true])('inspects an older subscription without locking or reporting into the independent request, saved=%s', async saved => {
    await owner([])
    const subscribe = vi.mocked(api.schedule.subscribe)
    subscribe.mockImplementationOnce(async params => {
      if (saved) await fixture!.rpc.call('schedule.subscribe', params)
      throw Error('Original save unknown')
    }).mockRejectedValueOnce(Error('Independent save unknown'))
    const waiting = deferred<void>()
    const inspect = vi.mocked(api.schedule.inspect)
    const read = inspect.getMockImplementation()!
    inspect.mockImplementationOnce(async params => { await waiting.promise; return read(params) })
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Subscribe')
    const dialog = () => document.querySelector<HTMLElement>('.schedule-subscription-dialog')!
    const add = () => dialog()?.querySelector<HTMLButtonElement>('[aria-label="Subscribe to DreamingRSI"]')
    const control = (label: string) => [...dialog().querySelectorAll('button')].find(item => item.textContent === label)
    await vi.waitFor(() => expect(add()).toBeTruthy())
    await act(async () => add()!.click())
    await vi.waitFor(() => expect(control('Keep original and subscribe separately')).toBeTruthy())
    const original = subscribe.mock.calls[0]![0]
    await act(async () => control('Keep original and subscribe separately')!.click())
    const changed = vi.fn()
    const stop = observeScheduleChanges(changed)
    try {
      await act(async () => control('Check saved request')!.click())
      expect(inspect).toHaveBeenCalledExactlyOnceWith({ operationId: original.operationId })
      expect(add()?.getAttribute('aria-disabled')).toBeNull()
      await act(async () => add()!.click())
      await vi.waitFor(() => expect(dialog().textContent).toContain('Independent save unknown'))
      await act(async () => { waiting.resolve(); await inspect.mock.results[0]!.value })
      expect(dialog().textContent).toContain('Independent save unknown')
      expect(control('Check saved request')!.parentElement?.textContent).toContain(saved ? 'matching arrangement' : 'still unconfirmed')
      expect(changed).toHaveBeenCalledTimes(saved ? 1 : 0)
      expect(subscribe).toHaveBeenCalledTimes(2)
    } finally { stop(); waiting.resolve() }
  })

  it('keeps an uncertain subscription for inspection while independently subscribing to the same definition', async () => {
    await owner([])
    const subscribe = vi.mocked(api.schedule.subscribe)
    subscribe.mockRejectedValueOnce(Object.assign(Error('Input storage changed'), { code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' }))
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Subscribe')
    const dialog = () => document.querySelector<HTMLElement>('.schedule-subscription-dialog')!
    const add = () => dialog()?.querySelector<HTMLButtonElement>('[aria-label="Subscribe to DreamingRSI"]')
    const control = (label: string) => [...dialog().querySelectorAll('button')].find(item => item.textContent === label)
    await vi.waitFor(() => expect(add()).toBeTruthy())
    await act(async () => add()!.click())
    await vi.waitFor(() => expect(control('Keep original and subscribe separately')).toBeTruthy())
    const original = subscribe.mock.calls[0]![0]
    await act(async () => control('Keep original and subscribe separately')!.click())
    expect(subscribe).toHaveBeenCalledOnce()
    expect(add()?.disabled).toBe(false)
    await act(async () => add()!.click())
    await vi.waitFor(() => expect(dialog().querySelector('[aria-label="View DreamingRSI subscription"]')).toBeTruthy())
    expect(subscribe).toHaveBeenCalledTimes(2)
    expect(subscribe.mock.calls[1]![0].operationId).not.toBe(original.operationId)
    expect(subscribe.mock.calls[1]![0].definition).toEqual(original.definition)
    await act(async () => dialog().querySelector<HTMLButtonElement>('[aria-label="Close schedule subscriptions"]')!.click())
    await act(async () => { await useLauncherState.persist.rehydrate() })
    await button('Subscribe')
    await vi.waitFor(() => expect(control('Check saved request')).toBeTruthy())
    await act(async () => control('Check saved request')!.click())
    await vi.waitFor(() => expect(api.schedule.inspect).toHaveBeenCalledWith({ operationId: original.operationId }))
    expect(subscribe).toHaveBeenCalledTimes(2)
    expect(await fixture!.store.load()).toHaveLength(1)
  })

  it('retries the same one-click subscription after losing its confirmed save response', async () => {
    await owner([])
    const subscribe = vi.mocked(api.schedule.subscribe).mockImplementationOnce(async params => {
      await fixture!.rpc.call('schedule.subscribe', params)
      throw new Error('The original subscription response was lost.')
    })
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Subscribe')
    const dialog = () => document.body.querySelector<HTMLElement>('.schedule-subscription-dialog')!
    const action = () => dialog()?.querySelector<HTMLButtonElement>('[aria-label="Subscribe to DreamingRSI"]')
    await vi.waitFor(() => expect(action()).toBeTruthy())
    await act(async () => { action()!.click() })
    await vi.waitFor(() => expect(dialog().textContent).toContain('original subscription response was lost'))
    const original = subscribe.mock.calls[0]![0]
    await act(async () => { dialog().querySelector<HTMLButtonElement>('[aria-label="Close schedule subscriptions"]')!.click() })
    await button('Subscribe')
    const control = (text: string) => [...dialog().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === text)!
    await vi.waitFor(() => expect(control('Check original operation')).toBeTruthy())
    await act(async () => { control('Check original operation').click() })
    await vi.waitFor(() => expect(dialog().textContent).toContain('save receipt is still unconfirmed'))
    await act(async () => { control('Retry original operation').click() })
    await vi.waitFor(() => expect(dialog().querySelector('[aria-label="View DreamingRSI subscription"]')).not.toBeNull())
    expect(subscribe.mock.calls.map(([request]) => request)).toEqual([original, original])
    const stored = await fixture!.store.load()
    expect(stored).toHaveLength(1)
    expect(stored[0]!.creationOperationId).toBe(original.operationId)
  })

  it('compresses only the heartbeat issued for this Mote and keeps its original delivery description', async () => {
    // Persisted source IDs were issued with the original Host SHA-256 encoding.
    const source = (moteId: string) => ({ sourceId: 'mote-main:' + createHash('sha256')
      .update(JSON.stringify({ hostId: scope.workspace.hostId, moteId })).digest('hex'), revision: 'prior-role' })
    await owner([
      saved('care', { prompt: 'Edited reminder', managedSource: source(topic.id) }),
      saved('other', { prompt: 'Other automation', managedSource: source('another-mote') }),
      saved('manual', { prompt: 'Mote heartbeat' })
    ])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    const point = (id: string) => dom.container.querySelector<HTMLElement>(`[data-calendar-schedule-id="${id}"]`)
    await vi.waitFor(() => expect(point('care')?.querySelector('[data-semantic-icon="object.heartbeat"]')).toBeTruthy())
    expect(point('care')!.getAttribute('aria-label')).toContain('Mote heartbeat')
    expect(point('care')!.textContent).not.toContain('Mote heartbeat')
    expect(point('other')).toBeNull()
    expect(point('manual')?.textContent).toContain('Mote heartbeat')
    expect(point('manual')?.hasAttribute('data-heartbeat')).toBe(false)
    await button('Day')
    await vi.waitFor(() => expect(dom.container.querySelector('.mote-calendar__rate[data-heartbeat] svg')).toBeTruthy())
    await button('Upcoming')
    await vi.waitFor(() => expect(dom.container.querySelector('[data-schedule-id="care"] .schedule-arrangement__mark svg')?.getAttribute('data-semantic-icon')).toBe('object.heartbeat'))
    expect(dom.container.querySelector('[data-schedule-id="other"]')).toBeNull()
  })

  it('filters selected-period receipt actions and reads along with their original schedules', async () => {
    const readHistory = vi.fn<NonNullable<FutureProgressInputOwner['readHistory']>>(async (record, query) => {
      if (query.bucketStarts) return { coverage: 'recorded-inputs', entries: [], buckets: [], nextCursor: null }
      return { coverage: record.loopId === 'fault' ? 'unconfirmed' : 'recorded-inputs', entries: [],
        nextCursor: record.loopId === 'pages' ? 'original-cursor' : null }
    })
    await owner([saved('fault'), saved('pages'), saved('visible')], readHistory)
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await vi.waitFor(() => expect(readHistory).toHaveBeenCalledTimes(3))
    await dom.click('[data-mote-date="' + DateTime.fromMillis(now, { zone: 'UTC' }).toISODate() + '"]')
    const detail = () => dom.container.querySelector('.mote-calendar__events')!
    await vi.waitFor(() => {
      expect(detail().textContent).toContain('Retry')
      expect(detail().textContent).toContain('Earlier events')
    })
    readHistory.mockClear()
    await dom.click('[aria-label="Search and filter arrangements"]')
    await edit('Search arrangements', 'visible')
    expect(detail().textContent).toContain('visible')
    expect(detail().textContent).not.toContain('Retry')
    expect(detail().textContent).not.toContain('Earlier events')
    expect(readHistory).not.toHaveBeenCalled()
  })

  it('keeps an earlier completed event with its frozen recap after the latest input moves', async () => {
    const selectedDate = DateTime.fromMillis(now, { zone: 'UTC' }).minus({ days: 1 })
    const range = calendarWindows.calendarDayWindow(selectedDate)
    const { afterMs: _, ...original } = saved('archived-heartbeat', { status: 'stopped', lastOutcome: 'sent', lastOccurrenceAt: now, prompt: 'New future instruction' })
    const other = { ...original, status: 'active' as const, loopId: 'another-arrangement', creationOperationId: 'another-create',
      futureIntentId: 'another-intent', lastOccurrenceAt: range.from + 7200000 }
    const frozenInput = 'Original patrol. Review current work against the open commitments in automation/checkpoints/commitments.json.'
    let firstNext = true
    const readHistory = vi.fn<NonNullable<FutureProgressInputOwner['readHistory']>>(async (loop, query) => {
      if (query.bucketStarts) return { coverage: 'recorded-inputs', entries: [], nextCursor: null, buckets: [] }
      if (query.from !== range.from) return { coverage: 'recorded-inputs', entries: [], nextCursor: null }
      const earlier = loop.loopId === original.loopId
      if (!query.cursor) return { coverage: 'recorded-inputs', entries: [{ operationId: 'original-input-' + loop.loopId, runId: 'recorded-run',
        recap: { text: earlier ? frozenInput : 'Another original input', truncated: false },
        occurrenceAt: range.from + (earlier ? 3600000 : 7200000), delivery: 'native-admitted',
        nativeResult: { state: 'completed', observedAt: range.from + 7200001 } }], nextCursor: earlier ? 'earlier-cursor' : null }
      if (firstNext) { firstNext = false; return { coverage: 'unconfirmed', entries: [], nextCursor: null } }
      return { coverage: 'recorded-inputs', entries: [{ operationId: 'older-original-input', runId: 'previous-run', recap: null,
        occurrenceAt: range.from + 60000, delivery: 'unconfirmed', nativeResult: { state: 'unknown' } }], nextCursor: null }
    })
    const calls = await owner([{ ...original, everyMs: 60000 }, { ...other, everyMs: 120000 }], readHistory)
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await vi.waitFor(() => expect(readHistory).toHaveBeenCalledTimes(2))
    const before = dom.container.querySelector<HTMLButtonElement>(`[data-mote-date="${selectedDate.toISODate()}"]`)!
    await act(async () => before.click())
    const entries = () => dom.container.querySelector('[aria-label="Calendar events"]')
    await vi.waitFor(() => {
      expect(entries()?.textContent ?? '').toContain('01:00Original patrolAgent turn completed')
      expect(entries()?.textContent).toContain('02:00Another original inputAgent turn completed')
    })
    expect(entries()?.textContent).not.toContain('automation/checkpoints')
    await act(async () => entries()!.querySelector<HTMLButtonElement>('button[data-event-schedule="archived-heartbeat"]')!.click())
    expect(entries()?.querySelector('.mote-calendar__original-input')?.textContent).toBe(frozenInput)
    expect(entries()?.textContent).not.toContain('New future instruction')
    expect(entries()?.textContent).toContain('Open original discussion')
    await dom.render(<MoteCalendar scope={{ ...scope, issue: 'Original directory temporarily unconfirmed' }} reference={reference} active />)
    expect(entries()?.textContent).toContain('Review current work against the open commitments')
    expect(readHistory).toHaveBeenCalledTimes(4)
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    const query = { scheduleId: original.loopId, ...range, limit: 12 }
    expect(calls).toHaveBeenCalledWith('schedule.history', query, expect.objectContaining({ transport: 'unix' }))
    expect(readHistory).toHaveBeenCalledWith(expect.objectContaining({ loopId: other.loopId }), { ...query, scheduleId: other.loopId }, expect.anything())
    await vi.waitFor(() => expect(dom.container.querySelector('.mote-calendar__events')?.getAttribute('aria-busy')).toBe('false'))
    await button('Earlier events')
    await vi.waitFor(() => expect(dom.container.textContent).toContain('Some events could not be checked.'))
    expect(entries()?.textContent).toContain('Review current work against the open commitments')
    await button('Retry')
    await vi.waitFor(() => expect(entries()?.textContent).toContain('Delivery unconfirmed'))
    expect(readHistory).toHaveBeenLastCalledWith(expect.objectContaining({ loopId: original.loopId }), { ...query, cursor: 'earlier-cursor' }, expect.anything())
    await button('Today')
    const today = calendarWindows.calendarDayWindow(DateTime.fromMillis(now, { zone: 'UTC' }))
    await vi.waitFor(() => expect(readHistory).toHaveBeenCalledWith(expect.objectContaining({ loopId: other.loopId }), { ...today, scheduleId: other.loopId, limit: 12 }, expect.anything()))
    expect(entries()?.textContent).not.toContain('Original patrol')
    expect(calls.mock.calls.every(([method]) => method === 'schedule.list' || method === 'schedule.history')).toBe(true)
    expect((await fixture!.store.load()).find(loop => loop.loopId === original.loopId)).toMatchObject({ status: 'stopped', revision: original.revision })
  })

  it('opens the exact earlier assignment from the calendar instead of its latest publication', async () => {
    const day = DateTime.fromMillis(now, { zone: 'UTC' })
    const firstAt = day.startOf('day').plus({ hours: 1 }).toMillis()
    const work = { kind: 'group' as const, mote: moteTarget, groupId: 'work-group', recipients: [{ moteId: 'peer', generation: 'original' }] }
    const publication = (occurrenceAt: number, messageId: string) => ({ conversationId: work.groupId, messageId, occurrenceAt,
      operationId: `scheduled/assignment/${occurrenceAt}` })
    const first = publication(firstAt, 'morning-assignment'), second = publication(firstAt + 3600000, 'later-assignment')
    const { futureIntentId: _nativeInput, ...assignment } = saved('assignment', {
      moteWork: work, prompt: '核对发布稿', lastOccurrenceAt: second.occurrenceAt, lastMotePublication: second
    })
    await owner([assignment])
    vi.spyOn(api.schedule, 'history').mockImplementation(async query => ({
      scheduleId: query.scheduleId, from: query.from, to: query.to, entries: [], executionScope: 'connected-host',
      coverage: 'recorded-publications', nextCursor: null,
      ...(query.bucketStarts ? { buckets: [], publicationBuckets: query.bucketStarts.flatMap((from, index, starts) => {
        const to = starts[index + 1] ?? query.to
        const times = [first.occurrenceAt, second.occurrenceAt].filter(at => at >= from && at < to)
        return times.length ? [{ from, to, firstAt: times[0]!, lastAt: times.at(-1)!, count: times.length }] : []
      }) } : { publications: [second, first].filter(item => item.occurrenceAt >= query.from && item.occurrenceAt < query.to) })
    }))
    const read = vi.spyOn(api.moteGroup, 'call').mockRejectedValue(new Error('Original fixture ends at the owner read'))
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await vi.waitFor(() => expect(dom.container.querySelector(`[data-mote-date="${day.toISODate()}"]`)).not.toBeNull())
    await vi.waitFor(() => expect(dom.container.querySelector('[data-calendar-schedule-id="assignment"][title*="published"]')?.textContent)
      .toContain('核对发布稿2 published'))
    await act(async () => dom.container.querySelector<HTMLButtonElement>(`[data-mote-date="${day.toISODate()}"]`)!.click())
    const rows = () => [...dom.container.querySelectorAll<HTMLButtonElement>('button[data-event-schedule="assignment"]')]
    await vi.waitFor(() => expect(rows().filter(item => item.textContent?.includes('Assignment published'))).toHaveLength(2))
    await act(async () => rows().find(item => item.textContent?.includes('01:00'))!.click())
    await button('查看作业与回报')
    await vi.waitFor(() => expect(read).toHaveBeenCalledWith('space.mote.group.inspect', { groupId: work.groupId, messageId: first.messageId }))
    expect(read).not.toHaveBeenCalledWith('space.mote.group.inspect', { groupId: work.groupId, messageId: second.messageId })
  })

  it('counts earlier recorded inputs across summary pages in the grid and opens the same hour', async () => {
    const day = DateTime.fromMillis(now, { zone: 'UTC' })
    const start = day.startOf('hour').minus({ hours: 1 })
    const times = [4, 21, 51].map(minutes => start.plus({ minutes }).toMillis())
    const history: ScheduleHistoryEntry[] = times.map((occurrenceAt, index) => ({
      operationId: 'recorded-' + index, occurrenceAt, runId: 'original-run', delivery: index === 0 ? 'native-admitted' : 'terminal-confirmed',
      nativeResult: index === 0 ? { state: 'failed', observedAt: occurrenceAt } : { state: 'unsupported' },
      recap: { text: 'Frozen input ' + index, truncated: false },
    }))
    let unavailable = true
    const reader = vi.fn<NonNullable<FutureProgressInputOwner['readHistory']>>(async (record, query) => {
      const entries = history.filter((entry, index) => (record.loopId === 'patrol') === (index === 0) && entry.occurrenceAt >= query.from && entry.occurrenceAt < query.to)
      const bounds = query.bucketStarts
      if (!bounds) return { entries: entries.reverse(), coverage: 'recorded-inputs', nextCursor: null }
      if (record.loopId === 'patrol' && unavailable) return { buckets: [], entries: [], coverage: 'unconfirmed', nextCursor: null }
      const receipt = entries[query.cursor ? 1 : 0]!
      const index = bounds.findIndex((at, i) => receipt.occurrenceAt >= at && receipt.occurrenceAt < (bounds[i + 1] ?? query.to))
      const buckets = [{ from: bounds[index]!, to: bounds[index + 1] ?? query.to, groups: [{ count: 1, originalLabel: receipt.recap!.text, delivery: receipt.delivery,
        nativeState: receipt.nativeResult.state, firstAt: receipt.occurrenceAt, lastAt: receipt.occurrenceAt }] }]
      return { entries: [], buckets, coverage: 'recorded-inputs', nextCursor: entries.length > 1 && !query.cursor ? 'next-original' : null }
    })
    await owner([saved('patrol'), saved('heartbeat', { lastOccurrenceAt: now })], reader)
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Week')
    const key = day.toISODate() + ':' + start.hour
    const cell = dom.container.querySelector<HTMLButtonElement>(`[data-calendar-hour="${key}"]`)!
    await vi.waitFor(() => expect(cell.textContent).toContain('Sent to terminal ×2'))
    expect(dom.container.textContent).toContain('Recorded events partially available')
    unavailable = false; await button('Retry calendar')
    await vi.waitFor(() => expect(cell.firstElementChild?.textContent).toContain('Agent turn failed'))
    expect(cell.getAttribute('aria-label')).toContain('3 recorded')
    expect(cell.textContent).toContain('Frozen input 0')
    expect(cell.textContent).toContain('Scheduled input')
    expect(cell.textContent).not.toContain('Original countdown')
    expect(dom.container.querySelector('[aria-label="Selected day arrangements"]')).toBeNull()
    const summaryCalls = reader.mock.calls.filter(([, query]) => query.bucketStarts).length
    await act(async () => cell.click())
    await vi.waitFor(() => expect(dom.container.querySelectorAll('[aria-label="Calendar events"] li')).toHaveLength(3))
    expect(reader.mock.calls.filter(([, query]) => query.bucketStarts)).toHaveLength(summaryCalls)
    expect(reader.mock.calls.filter(([, query]) => !query.bucketStarts).every(([, query]) => query.from === start.toMillis() && query.to === start.plus({ hours: 1 }).toMillis())).toBe(true)
    await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-event-schedule="patrol"]')!.click())
    expect(dom.container.querySelector('.mote-calendar__recap')?.textContent).toContain('Frozen input 0')
    await dom.click('[aria-label="Close period details"]')
    expect(document.activeElement).toBe(cell)
    expect(api.schedule.create).not.toHaveBeenCalled()
  })
  it('only reads exact event receipts while the period is visible', async () => {
    const readHistory = vi.fn<NonNullable<FutureProgressInputOwner['readHistory']>>(async (_loop, query) => ({ coverage: 'recorded-inputs', entries: [], nextCursor: null, ...(query.bucketStarts ? { buckets: [] } : {}) }))
    const original = saved('only-original-countdown')
    await owner([original], readHistory)
    await dom.render(<MoteCalendar scope={scope} reference={reference} active={false} />)
    expect(readHistory).not.toHaveBeenCalled()
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await vi.waitFor(() => expect(readHistory).toHaveBeenCalledTimes(1))
    expect(readHistory.mock.calls[0]![1].bucketStarts!.length).toBeGreaterThan(7)
    expect(dom.container.querySelector('[aria-label="Selected day arrangements"]')).toBeNull()
    await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-mote-date][aria-pressed="true"]')!.click())
    await vi.waitFor(() => expect(dom.container.querySelector('[aria-label="Calendar events"]')?.textContent).toContain('Planned'))
    const query = { scheduleId: original.loopId, ...calendarWindows.calendarDayWindow(DateTime.fromMillis(now, { zone: 'UTC' })), limit: 12 }
    expect(readHistory).toHaveBeenCalledWith(expect.objectContaining({ loopId: original.loopId }), query, expect.anything())
  })

  it('groups the actual elapsed hours without duplicating or dropping DST minutes', () => {
    const zone = 'America/New_York'
    for (const [day, missing, folded, total] of [[21983, 2, undefined, 23], [22221, undefined, 1, 25]] as const) {
      const date = DateTime.fromMillis(_batchFixtureEpoch(day, 43200), { zone })
      const windows = calendarWindows.calendarHourWindows(date)
      const ordered = [...windows.values()]
      const bounds = calendarWindows.calendarDayWindow(date)
      expect(ordered[0]?.from).toBe(bounds.from)
      expect(ordered.at(-1)?.to).toBe(bounds.to)
      expect(ordered.slice(1).map(window => window.from)).toEqual(ordered.slice(0, -1).map(window => window.to))
      expect(ordered.reduce((sum, window) => sum + window.to - window.from, 0)).toBe(total * 3_600_000)
      if (missing !== undefined) expect(windows.has(missing)).toBe(false)
      if (folded !== undefined) expect(windows.get(folded)!.to - windows.get(folded)!.from).toBe(7_200_000)
    }
  })
  it('uses one original Mote scope for Calendar and Coming up', async () => {
    const alias = target.workspacePath + '-confirmed-alias'
    const otherMote = { ...moteTarget, spaceId: 'other-mote', zoneId: 'other-home' }
    const work = { kind: 'internal' as const, mote: moteTarget, thread: 'reuse' as const }
    const source = (moteId: string) => ({ sourceId: motePresenceSourceId({ hostId: target.hostId, moteId }), revision: 'binding' })
    await owner([
      saved('original-group-session', { workspacePath: alias, prompt: 'Original group session' }),
      saved('explicit-original', { workspacePath: target.workspacePath + '-elsewhere', agentSessionId: '', providerId: '', moteWork: work, prompt: 'Explicit original Mote' }),
      saved('foreign-shared-directory', { agentSessionId: '', providerId: '', moteWork: { ...work, mote: otherMote }, prompt: 'Foreign Mote' }),
      saved('foreign-care', { managedSource: source('other-mote') }),
      saved('own-care', { workspacePath: target.workspacePath + '-elsewhere', managedSource: source(topic.id) }),
      saved('other-host', { hostId: 'other-host', workspacePath: alias }),
      saved('prefix-only', { workspacePath: alias + '/child' })
    ])
    fixture!.manager.setMoteScheduleScope(async () => ({ moteId: topic.id, directoryPaths: [target.workspacePath, alias] }))
    const query = { mote: moteTarget }
    const expected = ['explicit-original', 'original-group-session', 'own-care']
    expect((await fixture!.rpc.call('schedule.list', query)).schedules.map(record => record.loopId).sort()).toEqual(expected)
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Upcoming')
    await vi.waitFor(() => expect([...dom.container.querySelectorAll<HTMLElement>('[data-schedule-id]')].map(row => row.dataset.scheduleId).sort()).toEqual(expected))
    await dom.render(<MoteUpcoming scope={scope} active onOpenCalendar={vi.fn()} />)
    await vi.waitFor(() => expect([...dom.container.querySelectorAll<HTMLElement>('[data-upcoming-id]')].map(row => row.dataset.upcomingId).sort()).toEqual(expected))
    expect(vi.mocked(api.schedule.list).mock.calls.map(([selected]) => selected)).toEqual([query, query])
  })
  it('actual Mote Renderer list and original control traverse typed API, public RPC, Main and private Store', async () => {
    const calls = await owner([saved('countdown'), saved('other-discussion', { agentSessionId: neighborAgent.control.agentSessionId }), saved('neighbor', { workspacePath: target.workspacePath + '-other' }), saved('remote', { hostId: 'another-host' })])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Upcoming')
    await vi.waitFor(() => expect(dom.container.querySelectorAll('[data-schedule-id]')).toHaveLength(2))
    expect(api.schedule.list).toHaveBeenCalledWith({ mote: moteTarget })
    expect(calls).toHaveBeenCalledWith('schedule.list', { mote: moteTarget }, expect.objectContaining({ transport: 'unix' }))
    expect(dom.container.textContent).toContain('Countdown')
    await button('Pause arrangement')
    await vi.waitFor(() => expect(dom.container.textContent).toContain('Paused'))
    await vi.waitFor(() => expect([...dom.container.querySelectorAll<HTMLButtonElement>('[data-schedule-id="countdown"] button')].find(button => button.textContent === 'Resume arrangement')?.disabled).toBe(false))
    const original = vi.mocked(api.schedule.pause).mock.calls[0]![0]
    expect(original).toMatchObject({ scheduleId: 'countdown', expectedRevision: 1 })
    expect((await fixture!.store.load()).find(item => item.loopId === 'countdown')).toMatchObject({ status: 'paused', revision: 2, nextCheckAt: now + 90000, lastMutation: { operationId: original.operationId } })
    await button('Resume arrangement'); await vi.waitFor(async () => expect((await fixture!.store.load()).find(item => item.loopId === 'countdown')?.revision).toBe(3))
    await vi.waitFor(() => expect(dom.container.querySelector<HTMLButtonElement>('[data-schedule-id="countdown"] button[disabled]')).toBeNull())
    await button('Cancel arrangement'); await vi.waitFor(async () => expect((await fixture!.store.load()).find(item => item.loopId === 'countdown')?.status).toBe('stopped'))
    expect(useAppStore.getState().agentComposerDrafts[defaultAgent.id]).toBe('Default unsent')
  })
  it('Month selects a real original countdown day with keyboard and distinguishes plan from acceptance', async () => {
    const { afterMs: _, ...calendar } = saved('daily')
    await owner([saved('countdown'), { ...calendar, nextCheckAt: now + 300000, calendar: { kind: 'daily', timezone: 'UTC', time: (new Date(_batchFixtureEpoch(0, 36300)).toISOString().slice(11, 16)), policies: { gap: 'skip', fold: 'earlier', monthEnd: 'clamp', overdue: 'latest' } }, lastOccurrenceAt: now - 86400000 }])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await vi.waitFor(() => expect(dom.container.querySelector('[data-calendar-schedule-id="countdown"]')).not.toBeNull())
    await button('Month')
    const day = dom.container.querySelector<HTMLButtonElement>(("[data-mote-date=\"" + (new Date(_batchFixtureEpoch(20748, 0, 0)).toISOString().slice(0, 10)) + "\"]"))!
    await act(async () => day.click())
    expect(dom.container.querySelector('[aria-label="Selected day arrangements"] [data-event-schedule="countdown"]')).not.toBeNull()
    await act(async () => day.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
    expect(dom.container.querySelector(("[data-mote-date=\"" + (new Date(_batchFixtureEpoch(20749, 0, 0)).toISOString().slice(0, 10)) + "\"]"))?.getAttribute('aria-pressed')).toBe('true')
    expect(dom.container.querySelector('[aria-label="Selected day arrangements"] .mote-calendar__plan-total')?.textContent).toBe('1 planned')
    await act(async () => dom.container.querySelector<HTMLButtonElement>(("[data-mote-date=\"" + (new Date(_batchFixtureEpoch(20747, 0, 0)).toISOString().slice(0, 10)) + "\"]"))!.click())
    expect(dom.container.querySelector('[aria-label="Selected date"]')?.textContent).toContain('Input accepted')
    expect(dom.container.querySelectorAll('[aria-label="Calendar events"] [data-event-schedule="daily"]')).toHaveLength(1)
  })
  it('date and hour keep confirmed ended input while Upcoming independently filters ended arrangements', async () => {
    const acceptedAt = now - 15 * 60_000
    const accepted = DateTime.fromMillis(acceptedAt, { zone: 'UTC' })
    const completed = saved('completed', { status: 'stopped', lastOccurrenceAt: acceptedAt, lastOutcome: 'sent', nextCheckAt: acceptedAt })
    const cancelled = saved('cancelled', { status: 'stopped', lastOutcome: 'unknown', nextCheckAt: now + 3_600_000 })
    await owner([completed, cancelled])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    const marker = () => dom.container.querySelector('[data-calendar-schedule-id="completed"]')
    await vi.waitFor(() => expect(marker()?.getAttribute('aria-label')).toContain('Input accepted'))
    expect(dom.container.querySelector('[data-calendar-schedule-id="cancelled"]')).toBeNull()
    expect(dom.container.textContent).not.toContain('Show ended')
    expect(dom.container.querySelector('.mote-calendar__legend')?.textContent).toContain('Events by day')
    await button('Day')
    const hour = dom.container.querySelector<HTMLButtonElement>(`[data-calendar-hour="${accepted.toISODate()}:${accepted.hour}"]`)!
    expect(hour.getAttribute('aria-label')).toContain('0 planned, 1 recorded')
    await act(async () => hour.click())
    expect(dom.container.querySelector('[aria-label="Selected hour"] [aria-label="Calendar events"]')?.textContent).toContain('Input accepted')
    await button('Upcoming')
    expect(dom.container.querySelector('[data-schedule-id="completed"]')).toBeNull()
    await act(async () => dom.container.querySelector<HTMLInputElement>('.mote-calendar__ended input')!.click())
    expect(dom.container.querySelector('[data-schedule-id="completed"]')).not.toBeNull()
    expect(dom.container.querySelector('[data-schedule-id="cancelled"]')).not.toBeNull()
    await button('Month')
    expect(marker()).not.toBeNull()
    expect(dom.container.querySelector('[data-calendar-schedule-id="cancelled"]')).toBeNull()
    expect(api.schedule.resume).not.toHaveBeenCalled()
  })
  it('opens the exact original Main Mote discussion through existing spatial navigation without changing the execution lane', async () => {
    await owner([saved('main-discussion')])
    const initial = useAppStore.getState(), execution = initial.agentFocus.execution, sessions = initial.sessions, drafts = initial.agentComposerDrafts
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Upcoming')
    await vi.waitFor(() => expect(dom.container.querySelector('[data-schedule-id="main-discussion"]')).not.toBeNull())
    await button('Open original discussion')
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ workspaceId: reference.displayWorkspaceId, groupId: reference.groupId, tabId: reference.tabId, regionId: reference.regionId })
    expect(useAppStore.getState().mainSurface).toBe('workbench')
    expect(useAppStore.getState().agentFocus.execution).toEqual(execution)
    expect(useAppStore.getState().sessions).toBe(sessions); expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
    expect(dom.container.textContent).not.toContain('could not be focused')
    // A stale presentation Host cannot stand in for the exact native control Host.
    const originalChoice = useAppStore.getState().workbenchSpaceSelection
    await act(async () => useAppStore.setState({ sessions: sessions.map(session => session.id === defaultAgent.id && session.kind === 'agent'
      ? { ...session, control: { ...session.control, hostId: 'another-control-host' } } : session) }))
    await button('Open original discussion')
    expect(dom.container.textContent).toContain('The original discussion is unconfirmed')
    expect(useAppStore.getState().workbenchSpaceSelection).toBe(originalChoice)
    await openForm(); await edit('Arranged message', 'Keep this draft while the original control Host is unknown'); await button('Save arrangement')
    await vi.waitFor(() => expect(api.schedule.create).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.schedule.create).mock.calls[0]![0]).toMatchObject({ mote: { target: moteTarget, thread: 'reuse' } })
  })
  it('hidden Calendar performs no reads; unknown directory retains confirmed rows and drafts', async () => {
    await owner([saved('countdown')])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active={false} />)
    expect(api.schedule.list).not.toHaveBeenCalled()
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await vi.waitFor(() => expect(dom.container.querySelector('[data-calendar-schedule-id="countdown"]')).not.toBeNull())
    await openForm(); await edit('Arranged message', 'Keep my arrangement draft')
    fixture!.manager.setMoteScheduleScope(async () => { throw new Error('Directory unavailable') })
    await dom.render(<MoteCalendar scope={{ ...scope, issue: 'Directory unavailable' }} reference={reference} active />)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await vi.waitFor(() => expect(dom.container.textContent).toContain('Directory unavailable'))
    expect(dom.container.querySelector('[data-calendar-schedule-id="countdown"]')).not.toBeNull()
    expect(dom.container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Keep my arrangement draft')
    expect(dom.container.textContent).toContain('Directory unavailable')
  })
  it('keeps a healthy Calendar scope updating when original directories are unconfirmed', async () => {
    const alias = target.workspacePath + '-alias'
    await owner([saved('original-directory'), saved('original-alias', { workspacePath: alias })])
    const rpc = fixture!.rpc
    const issue = 'Original directory reader is temporarily unavailable'
    let directories: string[] | undefined = [target.workspacePath, alias]
    fixture!.manager.setMoteScheduleScope(async () => {
      if (!directories) throw new Error(issue)
      return { moteId: topic.id, directoryPaths: directories }
    })
    const row = (id: string) => dom.container.querySelector('[data-schedule-id="' + id + '"]')
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Upcoming')
    await vi.waitFor(() => expect(row('original-alias')).toBeTruthy())

    directories = undefined
    const { schedule } = await rpc.call('schedule.create', {
      operationId: 'explicit-during-partial', mote: { target: moteTarget, thread: 'reuse' },
      afterMs: 90_000, prompt: 'Follow up in the original Mote'
    })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await vi.waitFor(() => expect(row(schedule.loopId)).toBeTruthy())
    expect(row('original-directory')).toBeTruthy()
    expect(row('original-alias')).toBeTruthy()
    expect(dom.container.textContent).toContain(issue)

    directories = [target.workspacePath]
    await button('Retry arrangements')
    await vi.waitFor(() => expect(dom.container.textContent).not.toContain(issue))
    expect(row('original-directory')).toBeTruthy()
    expect(row(schedule.loopId)).toBeTruthy()
    expect(row('original-alias')).toBeNull()
  })
  it('a draft written before first home discovery survives confirmed metadata and a remount', async () => {
    await owner([])
    const { physicalDirectoryPath: _, confirmedDirectoryPaths: __, ...unconfirmed } = topic
    await dom.render(<MoteCalendar scope={{ ...scope, topic: unconfirmed, issue: 'Home discovery pending' }} reference={null} active />)
    await openForm(); await edit('Arranged message', 'Keep this cold-start reminder draft')
    await dom.render(<MoteCalendar scope={{ ...scope, topic: { ...topic, identityDirectoryPath: target.workspacePath } }} reference={reference} active />)
    expect(dom.container.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')!.value).toBe('Keep this cold-start reminder draft')
    await dom.render(<div />)
    await dom.render(<MoteCalendar scope={{ ...scope, topic: { ...topic, identityDirectoryPath: target.workspacePath } }} reference={reference} active />)
    expect(dom.container.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')!.value).toBe('Keep this cold-start reminder draft')
    expect(api.schedule.create).not.toHaveBeenCalled()
  })
  it('original Session Arrangements creates afterMs over real RPC and recovers a lost ack with the same operation', async () => {
    await owner([])
    const create = vi.mocked(api.schedule.create).mockImplementationOnce(async params => { await fixture!.rpc.call('schedule.create', params); throw new Error('Private transport lost only the acknowledgment') })
    await dom.render(<CalendarScheduleControl target={target} />)
    await openForm(); await edit('Arrangement timing', 'afterMs'); await edit('Countdown duration', '7'); await edit('Countdown unit', 'minutes'); await edit('Arranged message', 'Return to my original idea')
    await edit('Arrangement title', '  Idea follow-up  ')
    await button('Save arrangement'); await vi.waitFor(() => expect(dom.container.textContent).toContain('acknowledgment'))
    const original = create.mock.calls[0]![0]
    expect(original).toMatchObject({ target, afterMs: 420000, prompt: 'Return to my original idea', displayTitle: 'Idea follow-up' })
    await dom.render(null)
    await useLauncherState.persist.rehydrate()
    await dom.render(<CalendarScheduleControl target={target} />)
    await button('Check original operation')
    await vi.waitFor(() => expect(dom.container.textContent).toContain('save receipt is still unconfirmed'))
    await button('Retry original operation')
    await vi.waitFor(() => expect(dom.container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe(''))
    expect(create.mock.calls.map(call => call[0])).toEqual([original, original])
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Arrangement title"]')!.value).toBe('')
    const stored = await fixture!.store.load()
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ creationOperationId: original.operationId, afterMs: 420000, nextCheckAt: now + 420000,
      displayTitle: 'Idea follow-up', prompt: 'Return to my original idea' })
  })
  it('the actual details Calendar mode suspends knowledge reads and preserves the form across mode changes', async () => {
    await owner([saved('countdown')])
    const tree = vi.spyOn(api.files, 'listPublic').mockImplementation(async params => moteDirectoryListing(params, scope.rootPath, []))
    vi.spyOn(api.files, 'observe').mockResolvedValue(undefined); vi.spyOn(api.files, 'unobserve').mockResolvedValue(undefined)
    const read = vi.spyOn(api.files, 'read').mockResolvedValue({ status: 'deleted' })
    await dom.render(<MoteDetailsPanel scope={scope} reference={reference} onOpenPath={async () => {}} />)
    await button('Calendar'); await vi.waitFor(() => expect(dom.container.querySelector('[data-calendar-schedule-id="countdown"]')).not.toBeNull())
    const before = [tree.mock.calls.length, read.mock.calls.length]
    await openForm(); await edit('Arranged message', 'My calendar draft')
    await act(async () => useAppStore.setState({ workspaceFileRevisions: { [scratchWorkspace.id]: 1234 } }))
    expect([tree.mock.calls.length, read.mock.calls.length]).toEqual(before)
    await button('Profile'); await button('Calendar')
    expect(dom.container.querySelector<HTMLTextAreaElement>('.mote-calendar textarea')!.value).toBe('My calendar draft')
    expect(useAppStore.getState().agentComposerDrafts[defaultAgent.id]).toBe('Default unsent')
  })
  it('lists the exact Club Ideas directory alongside an unresolved Scratch Files selection and retries the same directory', async () => {
    const spaceId = directoryIdentity(scratchWorkspace.hostId, topic.directoryPath), zoneId = homeZoneId(spaceId)
    const originalSelection = { workspace: scratchWorkspace, target: { hostId: scratchWorkspace.hostId,
      reference: { runtimeId: 'other-runtime', spaceId: 'other-space' } },
      selection: { kind: 'directory' as const, path: scratchWorkspace.path + '/other-source' } }
    const held = { selections: { [scratchWorkspace.id]: originalSelection }, pending: {}, creations: {}, folderRequests: {} }
    useAppStore.setState({ sourceFilesInputs: held })
    await expect(readWorkspaceDirectory(scratchWorkspace.id, scope.rootPath, useAppStore.getState)).rejects.toThrow('Source directory is unconfirmed')
    const read = vi.spyOn(api.files, 'listPublic')
      .mockImplementationOnce(async params => moteDirectoryListing(params, scope.rootPath, [ideaEntry(scope.rootPath, 'confirmed-thought.md')], false))
      .mockResolvedValueOnce({ resource: null, result: { status: 'unknown', code: 'FILE_LIST_UNCONFIRMED', message: 'Original folder temporarily unavailable' } })
      .mockImplementationOnce(async params => moteDirectoryListing(params, scope.rootPath, []))
    const drafts = useAppStore.getState().agentComposerDrafts
    await dom.render(<MoteDetailsPanel scope={scope} reference={reference} onOpenPath={async () => {}} />)
    await button('Ideas')
    const ideas = dom.container.querySelector<HTMLElement>('.mote-details__ideas')!
    expect(ideas.querySelector('.mote-details__notes')?.textContent).toContain('confirmed-thought')
    expect(ideas.querySelector('.mote-ideas__heading small')).toBeNull()
    expect(ideas.textContent).toContain('partial list')
    await dom.click('.mote-details__ideas .mote-ideas__service button')
    expect(ideas.querySelector('.mote-details__notes')?.textContent).toContain('confirmed-thought')
    expect(ideas.querySelector('.mote-ideas__heading small')).toBeNull()
    expect(ideas.textContent).toContain('Original folder temporarily unavailable')
    await dom.click('.mote-details__ideas .mote-ideas__service button')
    expect(ideas.querySelector('.mote-ideas__heading small')?.textContent).toBe('0')
    expect(ideas.querySelector('.mote-details__notes')?.textContent).toBe('')
    expect(ideas.textContent).toContain('No notes yet')
    expect(read.mock.calls).toEqual(Array.from({ length: 3 }, () => [{
      spaceId, zoneId, path: '.', mode: 'directory',
      expectedResource: { hostId: scratchWorkspace.hostId, workspaceId: scratchWorkspace.id, workspacePath: scratchWorkspace.path }
    }]))
    expect(useAppStore.getState().sourceFilesInputs).toBe(held)
    expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
  })
  it('does not show a delayed Ideas listing in a different Club on the same Scratch workspace', async () => {
    const otherTopic = moteTopics[1]!, otherRoot = scratchTopicDirectoryName(otherTopic.id)
    const otherScope = { workspace: scope.workspace, topic: otherTopic, rootPath: otherRoot }
    let finish!: () => void
    const read = vi.spyOn(api.files, 'listPublic')
      .mockImplementationOnce(params => new Promise<FileListResult>(resolve => {
        finish = () => resolve(moteDirectoryListing(params, scope.rootPath, [ideaEntry(scope.rootPath, 'old-club-note.md')]))
      }))
      .mockImplementationOnce(async params => moteDirectoryListing(params, otherRoot, [ideaEntry(otherRoot, 'current-club-note.md')]))
    const mountDetails = (nextScope: MoteWorkfaceScope) => dom.render(<MoteDetailsPanel scope={nextScope} onOpenPath={async () => {}} />)
    await mountDetails(scope); await button('Ideas')
    await mountDetails(otherScope)
    const notes = () => dom.container.querySelector('.mote-details__ideas .mote-details__notes')?.textContent
    expect(notes()).toContain('current-club-note')
    await act(async () => finish())
    expect(notes()).toContain('current-club-note')
    expect(notes()).not.toContain('old-club-note')
    expect(read.mock.calls.map(([params]: [FileListParams]) => params.zoneId)).toEqual([topic, otherTopic]
      .map(item => homeZoneId(directoryIdentity(scratchWorkspace.hostId, item.directoryPath))))
  })
  it('a newly visible list replaces same-version cached delivery facts from before it was hidden', async () => {
    await owner([saved('countdown', { lastTickAt: now, lastOutcome: 'unknown', status: 'paused' })])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await vi.waitFor(() => expect(dom.container.textContent).toContain('Delivery unconfirmed'))
    await dom.render(<MoteCalendar scope={scope} reference={reference} active={false} />)
    // A later authoritative snapshot can finish delivery without a control-revision bump.
    vi.mocked(api.schedule.list).mockImplementation(async () => ({ schedules: [saved('countdown', { status: 'stopped', lastTickAt: now, lastOutcome: 'sent' })],
      executionScope: 'connected-host', moteScope: { status: 'confirmed', moteId: topic.id, directoryPaths: [target.workspacePath] } }))
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Upcoming')
    await vi.waitFor(() => expect(dom.container.textContent).toContain('Show ended (1)'))
    expect(dom.container.querySelector('[data-schedule-id="countdown"]')).toBeNull()
  })
  it('Ideas keeps an edited frozen arrangement and its unknown operation reachable across Calendar and remount', async () => {
    await owner([])
    vi.spyOn(api.files, 'listPublic').mockImplementation(async params => moteDirectoryListing(params, scope.rootPath, []))
    vi.spyOn(api.files, 'observe').mockResolvedValue(undefined); vi.spyOn(api.files, 'unobserve').mockResolvedValue(undefined)
    vi.spyOn(api.files, 'read').mockResolvedValue({ status: 'deleted' })
    const sources = vi.spyOn(api.files, 'readPublic').mockImplementation(async params => ({ resource: { ...params.expectedResource, zoneId: params.zoneId,
      zonePath: target.workspacePath, path: scope.rootPath + '/' + params.path }, result: { status: 'read', document: { path: scope.rootPath + '/' + params.path,
        content: '# Original saved profile', revision: 'sha256:' + 'a'.repeat(64) } } }))
    const create = vi.mocked(api.schedule.create).mockImplementationOnce(async params => { await fixture!.rpc.call('schedule.create', params); throw new Error('Original receipt lost') })
    const panel = <MoteDetailsPanel scope={scope} reference={reference} onOpenPath={async () => {}} />
    await dom.render(panel); await button('Ideas'); await edit('Idea direction', 'Find a useful original idea')
    await dom.click('[aria-label="Arrange sourced ideas"]')
    await vi.waitFor(() => expect(dom.container.querySelector('.mote-idea-controls__arrangement textarea')).not.toBeNull())
    await edit('Arranged message', 'An edited sourced direction'); await button('Save arrangement')
    await vi.waitFor(() => expect(dom.container.textContent).toContain('Original receipt lost'))
    const original = create.mock.calls[0]![0], readCount = sources.mock.calls.length
    expect(original).not.toHaveProperty('target')
    expect(original).toMatchObject({ mote: { target: moteTarget, thread: 'reuse' } })
    await button('Calendar'); await button('Ideas')
    expect(dom.container.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')!.value).toBe('An edited sourced direction')
    expect(dom.container.textContent).toContain('Retry original operation')
    expect(sources).toHaveBeenCalledTimes(readCount)
    sources.mockRejectedValue(new Error('The original source is now unavailable'))
    await dom.render(<div />); await dom.render(panel); await button('Ideas')
    expect(dom.container.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')!.value).toBe('An edited sourced direction')
    await button('Retry original operation')
    await vi.waitFor(() => expect(dom.container.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')!.value).toBe(''))
    expect(create.mock.calls.map(call => call[0])).toEqual([original, original])
    expect(await fixture!.store.load()).toHaveLength(1)
  })
  it('keyboard date movement keeps focus in the original Calendar when two workfaces are mounted', async () => {
    await owner([])
    const calendars = (firstActive: boolean) => <><MoteCalendar scope={scope} reference={reference} active={firstActive} /><MoteCalendar scope={scope} reference={reference} active /></>
    await dom.render(calendars(true))
    for (const element of dom.container.querySelectorAll<HTMLElement>('[aria-label="Mote calendar"]'))
      await act(async () => [...element.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent === 'Month')!.click())
    await dom.render(calendars(false))
    const second = dom.container.querySelectorAll('[aria-label="Mote calendar"]')[1]!
    const date = second.querySelector<HTMLButtonElement>(("[data-mote-date=\"" + (new Date(_batchFixtureEpoch(20748, 0, 0)).toISOString().slice(0, 10)) + "\"]"))!
    await act(async () => { date.focus(); date.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    await vi.waitFor(() => expect(document.activeElement).toBe(second.querySelector(("[data-mote-date=\"" + (new Date(_batchFixtureEpoch(20749, 0, 0)).toISOString().slice(0, 10)) + "\"]"))))
  })
  it('skips nonexistent civil hours with arrow keys without opening an arrangement', async () => {
    const zone = 'America/New_York', instant = _batchFixtureEpoch(21983, 43200)
    vi.mocked(Date.now).mockReturnValue(instant)
    useAppStore.setState({ config: { ...useAppStore.getState().config!, automation: { calendarTimezone: zone } } })
    await owner([])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Week')
    const date = DateTime.fromMillis(instant, { zone }).toISODate()!
    const hour = (value: number) => dom.container.querySelector<HTMLButtonElement>(`[data-calendar-hour="${date}:${value}"]`)!
    expect(hour(2).disabled).toBe(true)
    expect(hour(2).textContent).toContain('Skipped hour')
    await act(async () => { hour(1).focus(); hour(1).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(hour(3).getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(hour(3))
    expect(dom.container.querySelector('[aria-label="Selected day arrangements"]')).toBeNull()
    expect(dom.container.querySelector('[aria-label="Arranged message"]')).toBeNull()
    expect(api.schedule.create).not.toHaveBeenCalled()
  })
  it('keeps the same civil grid when only the selected hour or day changes', async () => {
    await owner([])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    const windows = vi.spyOn(calendarWindows, 'calendarHourWindows')
    await button('Week')
    expect(windows).toHaveBeenCalledTimes(7)
    const day = DateTime.fromMillis(now, { zone: 'UTC' }).startOf('week')
    const cell = (date: DateTime, hour: number) => dom.container.querySelector<HTMLButtonElement>(`[data-calendar-hour="${date.toISODate()}:${hour}"]`)!
    const start = cell(day, 8)
    await act(async () => { start.focus(); start.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    const nextDay = day.plus({ days: 1 })
    expect(document.activeElement).toBe(cell(nextDay, 8))
    await act(async () => { cell(nextDay, 8).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(document.activeElement).toBe(cell(nextDay, 9))
    expect(windows).toHaveBeenCalledTimes(7)
    await dom.click('button[aria-label="Next week"]')
    expect(cell(day.plus({ weeks: 1 }), 9).getAttribute('aria-pressed')).toBe('true')
    expect(windows).toHaveBeenCalledTimes(14)
  })
  it('starts in Month and opens shared original details from bounded calendar previews', async () => {
    await owner(Array.from({ length: 5 }, (_, index) => saved('preview-' + index, { nextCheckAt: now + (index + 1) * 60000, prompt: 'Original full message ' + index + '\nExact request context' })))
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await vi.waitFor(() => expect(dom.container.querySelectorAll('.mote-calendar__point')).toHaveLength(3))
    expect(dom.container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Month')
    expect(dom.container.querySelectorAll('.mote-calendar__cell')).toHaveLength(35)
    await button('+2 more')
    expect(dom.container.querySelectorAll('[aria-label="Calendar events"] [data-event-schedule]')).toHaveLength(5)
    const point = dom.container.querySelector<HTMLButtonElement>('[data-calendar-schedule-id="preview-1"]')!
    expect(point.textContent).toContain((new Date(_batchFixtureEpoch(0, 36120)).toISOString().slice(11, 16)))
    await act(async () => point.click())
    await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-event-schedule="preview-1"]')!.click())
    await vi.waitFor(() => expect(dom.container.querySelector<HTMLDetailsElement>('[data-schedule-id="preview-1"] details')?.open).toBe(true))
    expect(dom.container.querySelector('[data-schedule-id="preview-1"]')?.textContent).toContain('Exact request context')
    expect(api.schedule.create).not.toHaveBeenCalled()
  })
  it('Week projects only seven civil days and a time shortcut creates through the original public owner', async () => {
    const today = DateTime.fromMillis(now, { zone: 'UTC' }), tomorrow = today.plus({ days: 1 })
    await owner([saved('early', { nextCheckAt: today.set({ hour: 8, minute: 15 }).toMillis() }), saved('later', { nextCheckAt: today.set({ hour: 17, minute: 45 }).toMillis() }), saved('outside', { nextCheckAt: today.plus({ weeks: 1 }).toMillis() })])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Week')
    await vi.waitFor(() => expect(dom.container.querySelectorAll('.mote-calendar__bucket .mote-calendar__rate')).toHaveLength(2))
    expect(dom.container.querySelectorAll('[data-mote-date]')).toHaveLength(7)
    const hourly = (hour: number) => dom.container.querySelector(`[data-calendar-hour="${today.toISODate()}:${hour}"]`)
    expect(hourly(8)?.textContent).toContain('Original countdown early')
    expect(hourly(17)?.textContent).toContain('Original countdown later')
    expect(dom.container.querySelector('.mote-calendar__week-timeline')?.textContent).not.toContain('Original countdown outside')
    const slot = [...dom.container.querySelectorAll<HTMLButtonElement>('.mote-calendar__slot')].find(item => item.getAttribute('aria-label') === 'Prepare arrangement ' + tomorrow.toFormat('cccc, LLLL d') + (" at " + new Date(_batchFixtureEpoch(0, 50400)).toISOString().slice(11, 16)))!
    await act(async () => slot.click())
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Arrangement date"]')!.value).toBe(tomorrow.toISODate())
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Arrangement local time"]')!.value).toBe((new Date(_batchFixtureEpoch(0, 50400)).toISOString().slice(11, 16)))
    expect(api.schedule.create).not.toHaveBeenCalled()
    await edit('Arranged message', 'A point in my original discussion'); await button('Save arrangement')
    await vi.waitFor(() => expect(api.schedule.create).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.schedule.create).mock.calls[0]![0]).toMatchObject({ mote: { target: moteTarget, thread: 'reuse' }, prompt: 'A point in my original discussion', calendar: { kind: 'once', date: tomorrow.toISODate(), time: (new Date(_batchFixtureEpoch(0, 50400)).toISOString().slice(11, 16)), timezone: 'UTC' } })
    await vi.waitFor(async () => expect(await fixture!.store.load()).toHaveLength(4))
    await vi.waitFor(() => expect(dom.container.querySelector('.schedule-create__confirmation')?.textContent).toContain('Arrangement saved.'))
    const created = (await fixture!.store.load()).find(item => item.prompt === 'A point in my original discussion')!
    await button('View arrangement')
    expect(dom.container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Upcoming')
    await vi.waitFor(() => expect(dom.container.querySelector<HTMLDetailsElement>('[data-schedule-id="' + created.loopId + '"] details')?.open).toBe(true))
  })
  it('aggregates minute cadences by date and hour and opens a bounded page for the original schedules', async () => {
    const day = DateTime.fromMillis(now, { zone: 'UTC' }).plus({ days: 1 }).startOf('day')
    const date = day.toISODate()!
    const { afterMs: _afterMs, ...original } = saved('minute', { nextCheckAt: now + 60_000, lastOccurrenceAt: now - 60_000 })
    const everyMinute = { ...original, everyMs: 60_000 }
    const everyTwo = { ...original, loopId: 'two-minutes', creationOperationId: 'created-twice', futureIntentId: 'future-twice', everyMs: 120_000 }
    await owner([everyMinute, everyTwo])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await vi.waitFor(() => expect(dom.container.querySelector('[data-calendar-schedule-id="minute"]')).not.toBeNull())
    await act(async () => dom.container.querySelector<HTMLButtonElement>(`[data-mote-date="${date}"]`)!.click())
    expect(dom.container.querySelector('.mote-calendar__plan-total strong')?.textContent?.replace(/\D/g, '')).toBe('2160')
    expect(dom.container.querySelectorAll('.mote-calendar__cell[data-selected="true"] [data-calendar-schedule-id]')).toHaveLength(2)
    expect(dom.container.querySelector('[aria-label="Calendar events"]')?.textContent).toContain('planned')
    await button('3 Days')
    expect(dom.container.querySelectorAll('[data-calendar-hour]')).toHaveLength(72)
    expect(dom.container.querySelectorAll('[data-occurrence-kind]')).toHaveLength(0)
    await act(async () => dom.container.querySelector<HTMLButtonElement>(`[data-calendar-hour="${date}:20"]`)!.click())
    expect(dom.container.querySelector('.mote-calendar__plan-total strong')?.textContent).toBe('90')
    const details = dom.container.querySelector<HTMLDetailsElement>('.mote-calendar__time-details')!
    await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
    await vi.waitFor(() => expect(details.querySelectorAll('li[data-occurrence-kind="projected"]')).toHaveLength(12))
    expect(details.textContent).toContain('1–12 / 90')
    await button('Next')
    expect(details.textContent).toContain('13–24 / 90')
    expect(details.querySelectorAll('li[data-occurrence-kind="projected"]')).toHaveLength(12)
    expect(dom.container.querySelectorAll('[aria-label="Selected hour"] [data-event-schedule]')).toHaveLength(2)
    expect(api.schedule.create).not.toHaveBeenCalled()
    await button('Day')
    expect(dom.container.querySelectorAll('[data-calendar-hour]')).toHaveLength(24)
    expect(dom.container.querySelector('[data-mote-date]')?.getAttribute('data-mote-date')).toBe(date)
  })
  it('opens at the selected hour, returns focus, and only moves a kept draft on request', async () => {
    await owner([])
    const day = DateTime.fromMillis(now, { zone: 'UTC' }).plus({ days: 1 })
    const date = day.toISODate()!
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Week')
    const slot = dom.container.querySelector<HTMLButtonElement>(`[data-calendar-hour="${date}:14"]`)!
    await act(async () => slot.click())
    const trigger = dom.container.querySelector<HTMLButtonElement>('[aria-label="New arrangement"]')!
    await act(async () => trigger.click())
    const dialog = () => dom.container.querySelector<HTMLElement>('[role="dialog"][aria-label="New arrangement"]')
    expect(dialog()!.querySelector<HTMLInputElement>('input[type="time"]')!.value).toBe('14:00')
    expect(dialog()!.querySelector<HTMLInputElement>('input[type="date"]')!.value).toBe(date)
    await edit('Arranged message', 'Keep my request')
    const message = dialog()!.querySelector('textarea')!
    await act(async () => { message.focus(); message.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })) })
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(trigger)
    const next = dom.container.querySelector<HTMLButtonElement>(`[data-calendar-hour="${date}:16"]`)!
    await act(async () => next.click())
    await act(async () => trigger.click())
    expect(dialog()!.textContent).toContain('Existing draft')
    expect(dialog()!.querySelector<HTMLInputElement>('input[type="time"]')!.value).toBe('14:00')
    const move = [...dialog()!.querySelectorAll('button')].find(button => button.textContent?.startsWith('Move draft to'))!
    await act(async () => move.click())
    expect(dialog()!.querySelector<HTMLInputElement>('input[type="time"]')!.value).toBe('16:00')
    expect(dialog()!.querySelector('textarea')!.value).toBe('Keep my request')
    expect(api.schedule.create).not.toHaveBeenCalled()
  })
  it('date shortcuts keep edited timing, message and a pending original creation intact', async () => {
    await owner([])
    const today = DateTime.fromMillis(now, { zone: 'UTC' }), firstDate = today.plus({ days: 1 }).toISODate()!, nextDate = today.plus({ days: 2 }).toISODate()!
    const create = vi.mocked(api.schedule.create).mockImplementationOnce(async params => { await fixture!.rpc.call('schedule.create', params); throw new Error('Original creation acknowledgment unavailable') })
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-mote-date="' + firstDate + '"]')!.click())
    await button('New arrangement')
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Arrangement date"]')!.value).toBe(firstDate)
    await edit('Arrangement local time', (new Date(_batchFixtureEpoch(0, 48000)).toISOString().slice(11, 16)))
    await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-mote-date="' + nextDate + '"]')!.click())
    await button('New arrangement')
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Arrangement date"]')!.value).toBe(firstDate)
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Arrangement local time"]')!.value).toBe((new Date(_batchFixtureEpoch(0, 48000)).toISOString().slice(11, 16)))
    await edit('Arranged message', 'Keep this exact arrangement draft'); await button('Save arrangement')
    await vi.waitFor(() => expect(dom.container.textContent).toContain('acknowledgment unavailable'))
    expect(dom.container.querySelector('.schedule-create__confirmation')).toBeNull()
    const original = create.mock.calls[0]![0], pending = Object.values(useLauncherState.getState().drafts).find(draft => draft.schedule?.pending)?.schedule?.pending
    await button('Today'); await button('New arrangement')
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Arrangement date"]')!.value).toBe(firstDate)
    expect(dom.container.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')!.value).toBe('Keep this exact arrangement draft')
    expect(Object.values(useLauncherState.getState().drafts).find(draft => draft.schedule?.pending)?.schedule?.pending).toEqual(pending)
    expect(create).toHaveBeenCalledTimes(1)
    await button('Check original operation')
    await vi.waitFor(() => expect(dom.container.textContent).toContain('save receipt is still unconfirmed'))
    expect(dom.container.querySelector('.schedule-create__confirmation')).toBeNull()
    await button('Retry original operation')
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2))
    expect(create.mock.calls.map(call => call[0])).toEqual([original, original])
  })
  it('hidden and unrelated work neither projects occurrences nor starts presentation clocks', async () => {
    await owner([saved('countdown')])
    const projection = vi.spyOn(scheduleCalendar, 'projectScheduleOccurrences'), intervals = vi.spyOn(globalThis, 'setInterval'), clearing = vi.spyOn(globalThis, 'clearInterval')
    await dom.render(<MoteCalendar scope={scope} reference={reference} active={false} />)
    expect(projection).not.toHaveBeenCalled()
    expect(intervals.mock.calls.filter(call => call[1] === 60000)).toHaveLength(0)
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await vi.waitFor(() => expect(dom.container.querySelector('[data-calendar-schedule-id="countdown"]')).not.toBeNull())
    const projected = projection.mock.calls.length, reads = vi.mocked(api.schedule.list).mock.calls.length
    const presentationClocks = intervals.mock.calls.flatMap((call, index) => call[1] === 60000 ? [intervals.mock.results[index]!.value] : [])
    expect(projected).toBeGreaterThan(0); expect(presentationClocks).toHaveLength(1)
    await act(async () => useAppStore.setState({ sessions: [...useAppStore.getState().sessions, { ...neighborAgent, id: 'unrelated-presentation' }] }))
    expect(projection).toHaveBeenCalledTimes(projected)
    await dom.render(<MoteCalendar scope={scope} reference={reference} active={false} />)
    expect(projection).toHaveBeenCalledTimes(projected)
    expect(api.schedule.list).toHaveBeenCalledTimes(reads)
    expect(clearing).toHaveBeenCalledWith(presentationClocks[0])
  })
  it('Week restores its user scroll across view changes and hidden re-entry', async () => {
    await owner([saved('countdown')])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await button('Week')
    await vi.waitFor(() => expect(dom.container.querySelector('.mote-calendar__bucket .mote-calendar__rate')).not.toBeNull())
    const scroller = dom.container.querySelector<HTMLDivElement>('.mote-calendar__week-scroll')!
    await act(async () => { scroller.scrollTop = 190; scroller.dispatchEvent(new Event('scroll')) })
    await button('Month'); await button('Week')
    expect(dom.container.querySelector<HTMLDivElement>('.mote-calendar__week-scroll')!.scrollTop).toBe(190)
    await dom.render(<MoteCalendar scope={scope} reference={reference} active={false} />)
    dom.container.querySelector<HTMLDivElement>('.mote-calendar__week-scroll')!.scrollTop = 0
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    expect(dom.container.querySelector<HTMLDivElement>('.mote-calendar__week-scroll')!.scrollTop).toBe(190)
  })
  it.each([false, true].flatMap(remount => (['per-occurrence', 'shared'] as const).map(thread => ({ remount, thread }))))(
    'a date shortcut preserves an explicitly chosen Thread policy after focus changes (remount=$remount, policy=$thread)', async ({ remount, thread }) => {
    await owner([])
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    await openForm()
    await edit('Schedule Thread', thread)
    const otherReference = { ...reference, tabId: neighborTab.id, regionId: 'neighbor-region' }
    if (remount) await dom.render(<div />)
    await dom.render(<MoteCalendar scope={scope} reference={otherReference} active />)
    const date = DateTime.fromMillis(now, { zone: 'UTC' }).plus({ days: 1 }).toISODate()!
    await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-mote-date="' + date + '"]')!.click())
    await button('New arrangement')
    expect(dom.container.querySelector<HTMLSelectElement>('[aria-label="Schedule Thread"]')?.value).toBe(thread)
    await edit('Arrangement timing', 'afterMs')
    await edit('Arranged message', 'Follow up in this Mote'); await button('Save arrangement')
    await vi.waitFor(() => expect(api.schedule.create).toHaveBeenCalledTimes(1))
    const request = vi.mocked(api.schedule.create).mock.calls[0]![0]
    expect(request).not.toHaveProperty('target')
    expect(request.mote).toEqual({ target: moteTarget, thread })
    await vi.waitFor(async () => expect(await fixture!.store.load()).toMatchObject([{ moteWork: { kind: 'internal', thread } }]))
  })
})


it('the floating page bar opens its original calendar in place and restores the existing conversation', async () => {
  await owner([saved('floating-calendar')])
  const topics = [topic, ...moteTopics.slice(1)]
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(topics)
  vi.spyOn(api.scratch, 'readTopic').mockImplementation(async (_workspace, id) => topics.find(item => item.id === id) ?? null)
  useAppStore.setState(state => ({ scratchTopicSnapshots: { ...state.scratchTopicSnapshots,
    [scratchWorkspace.id]: { ...state.scratchTopicSnapshots[scratchWorkspace.id]!, topics } } }))
  const select = vi.fn(() => true)
  const inspect = vi.spyOn(api.moteDialogue, 'inspectRecovery')
  const recovery = vi.spyOn(api.moteDialogue, 'ensureRecovery')
  const draftKey = moteEntryDraftKey(scope)
  useLauncherState.getState().setDraft(draftKey, 'prompt', 'Original unsent message')
  const render = (visible: boolean) => dom.render(<MoteWorkface floating workspaceId={scratchWorkspace.id} topicId={topic.id}
    visible={visible} reference={reference} onReferenceSelect={select}><input aria-label="Retained conversation field" /></MoteWorkface>)
  await render(true)
  const field = dom.container.querySelector<HTMLInputElement>('input[aria-label="Retained conversation field"]')!
  field.value = 'Original member reading'
  const before = useAppStore.getState().workbenchSpaceSelection
  const nav = (value: string) => dom.click(`[role="tablist"][aria-label="Mote 内容"] [data-surface-mode="${value}"]`)
  expect(dom.container.querySelector('[aria-label="Mote calendar"]')).toBeNull()
  expect(api.schedule.list).not.toHaveBeenCalled()
  await nav('calendar')
  await button('Upcoming')
  await vi.waitFor(() => expect(dom.container.querySelector('[data-schedule-id="floating-calendar"]')).not.toBeNull())
  expect(api.schedule.list).toHaveBeenCalledWith({ mote: moteTarget })
  expect(field.closest('.mote-composer-stage')?.hasAttribute('hidden')).toBe(true)
  expect(dom.container.querySelector('.mote-composer-surface')?.hasAttribute('hidden')).toBe(true)
  expect(dom.container.querySelector('.mote-main-slot')).toBeNull()
  await nav('discussion')
  expect(field.closest('.mote-composer-stage')?.hasAttribute('hidden')).toBe(false)
  expect(dom.container.querySelector('input[aria-label="Retained conversation field"]')).toBe(field)
  expect(field.value).toBe('Original member reading')
  expect(useLauncherState.getState().drafts[draftKey]?.prompt).toBe('Original unsent message')
  expect(select).not.toHaveBeenCalled()
  expect(inspect).not.toHaveBeenCalled()
  expect(recovery).not.toHaveBeenCalled()
  await nav('calendar')
  await button('Open original discussion')
  expect(select).toHaveBeenCalledExactlyOnceWith(reference, 'member')
  expect(dom.container.querySelector('[data-surface-mode="threads"]')?.getAttribute('aria-selected')).toBe('true')
  await nav('calendar'); await nav('threads')
  expect(select).toHaveBeenCalledTimes(1)
  expect(field.closest('.mote-workface__original')?.hasAttribute('hidden')).toBe(false)
  expect(field.closest('.mote-composer-stage')?.hasAttribute('hidden')).toBe(false)
  expect(useAppStore.getState().workbenchSpaceSelection).toBe(before)
  expect(api.schedule.create).not.toHaveBeenCalled()
  await render(false)
})

it('combines calendar filters across views and restores original arrangements without changing them', async () => {
  const sourceId = 'mote-main:' + createHash('sha256').update(JSON.stringify({ hostId: scope.workspace.hostId, moteId: topic.id })).digest('hex')
  await owner([
    saved('care', { managedSource: { sourceId, revision: 'original' }, prompt: '巡检' }),
    saved('manual', { prompt: 'Mote heartbeat 巡检' }),
    saved('paused', { status: 'paused', prompt: 'Pause for approval 巡检' }),
    saved('ended', { status: 'stopped', prompt: 'Ended patrol' })
  ])
  await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
  const cell = (id: string) => dom.container.querySelector('[data-calendar-schedule-id="' + id + '"]')
  const ids = () => [...dom.container.querySelectorAll<HTMLElement>('[data-schedule-id]')].map(row => row.dataset.scheduleId).sort()
  await vi.waitFor(() => expect(cell('care')).toBeTruthy())
  await dom.click('[aria-label="Hide heartbeats"]')
  expect(cell('care')).toBeNull()
  expect(cell('manual')).toBeTruthy()
  await dom.click('[aria-label="Search and filter arrangements"]')
  await edit('Search arrangements', '巡检')
  await button('Upcoming')
  await vi.waitFor(() => expect(ids()).toEqual(['manual', 'paused']))
  await edit('Arrangement status', 'paused')
  expect(ids()).toEqual(['paused'])
  await edit('Search arrangements', 'nothing matches')
  expect(ids()).toEqual([])
  expect(dom.container.querySelector('.mote-calendar__filter-empty')?.textContent).toContain('No matching arrangements')
  await button('Clear filters')
  expect(ids()).toEqual(['care', 'manual', 'paused'])
  await edit('Arrangement status', 'stopped')
  expect(ids()).toEqual(['ended'])
  expect(api.schedule.create).not.toHaveBeenCalled()
  expect(api.schedule.pause).not.toHaveBeenCalled()
  expect(api.schedule.resume).not.toHaveBeenCalled()
  expect(api.schedule.cancel).not.toHaveBeenCalled()
})

describe('Mote calendar Human Context', () => {
  const subscription = {
    userId:'local' as const, target:moteTarget, source:{ adapterId:'chat',accountId:'work',channelId:'design' },
    subscriptionId:'design-access', active:true, pending:true, reviewed:42, more:false, collectedAt:null, issue:null,
    scope:{ read:'metadata' as const }
  }
  const dialog = () => document.querySelector<HTMLElement>('.mote-context')!
  const toggle = () => dialog().querySelector<HTMLInputElement>('[role=switch]')!
  const click = async (title:string) => {
    const control = [...dialog().querySelectorAll('button')].find(el => el.textContent?.trim() === title)
    expect(control,title).toBeDefined()
    await act(async () => control!.click())
  }
  async function calendarWithSettings() {
    const open = vi.fn()
    await dom.render(<SettingsNavigation.Provider value={{ open, openToolkit:vi.fn(), openHost:vi.fn(), openChannel:vi.fn(),
      channelEntries:[],channelPresentation:() => null,openMoteConnection:vi.fn(),chooseAgent:vi.fn() }}>
      <MoteCalendar scope={scope} reference={reference} active />
    </SettingsNavigation.Provider>)
    return open
  }

  it('opens hooks for the chosen live grant even when paused, without changing delivery or offering hooks on history', async () => {
    await owner([])
    const paused = { ...subscription, source:{ ...subscription.source, accountId:'personal' }, subscriptionId:'personal-design', receiving:false }
    const archive = { ...subscription, subscriptionId:'past-design', scope:{ ...subscription.scope, range:{ from:2100, to:4800 } } }
    const call = vi.spyOn(api.userContext,'call').mockResolvedValueOnce({ subscriptions:[subscription, archive, paused], next:null })
    const open = await calendarWithSettings()
    await button('Context')
    const hooks = [...dialog().querySelectorAll<HTMLButtonElement>('button')].filter(el => el.textContent === 'Hooks & activity')
    expect(hooks.map(el => el.getAttribute('aria-label'))).toEqual([
      expect.stringContaining('work · design'), expect.stringContaining('personal · design')
    ])
    await act(async () => hooks[1]!.click())
    expect(dialog()).toBeNull()
    expect(open.mock.calls).toEqual([['automation-hooks', undefined, JSON.stringify({ target:moteTarget, subscriptionId:paused.subscriptionId })]])
    expect(call.mock.calls).toEqual([['context.ls', { target:moteTarget }]])
  })

  it('keeps a pending pause across refresh and updates only delivery fields', async () => {
    await owner([])
    const receipt = { ...subscription, receiving:false, deliveryRevision:1 }
    const late = deferred<typeof receipt>()
    const call = vi.spyOn(api.userContext,'call').mockResolvedValueOnce({ subscriptions:[subscription],next:null })
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce({ subscriptions:[{ ...subscription,reviewed:73 }],next:null })
    await dom.render(<MoteCalendar scope={scope} active />)
    await button('Context')
    expect(dialog().textContent).not.toContain('Hooks & activity')
    await act(async () => toggle().click())
    await click('Refresh')
    expect(toggle().disabled).toBe(true)
    await act(async () => late.resolve(receipt))
    expect(toggle().checked).toBe(false)
    expect(toggle().disabled).toBe(false)
    expect(dialog().textContent).toContain('Reviewed through #73')
    expect(call).toHaveBeenCalledTimes(3)
  })

  it('reads only on demand and uses the confirmed delivery revision and exact Home without changing schedules', async () => {
    await owner([saved('scheduled')])
    const call = vi.spyOn(api.userContext,'call').mockResolvedValueOnce({ subscriptions:[subscription],next:null })
      .mockResolvedValueOnce({ ...subscription,receiving:false,deliveryRevision:1 })
      .mockRejectedValueOnce(new Error('Subscription changed'))
      .mockResolvedValueOnce({ subscriptions:[{ ...subscription,receiving:false,deliveryRevision:3 }],next:null })
      .mockResolvedValueOnce({ ...subscription,receiving:true,deliveryRevision:4 })
    const open = await calendarWithSettings()
    expect(call).not.toHaveBeenCalled()
    const schedules = vi.mocked(api.schedule.list).mock.calls.length
    await button('Context')
    expect(call.mock.calls).toEqual([['context.ls',{ target:moteTarget }]])
    expect(toggle().checked).toBe(true)
    expect(dialog().textContent).toContain('Metadata only')
    await act(async () => toggle().click())
    expect(call).toHaveBeenLastCalledWith('context.delivery',{ target:moteTarget,subscriptionId:'design-access',receiving:false,expectedRevision:0 })
    expect(toggle().checked).toBe(false)
    expect(dialog().textContent).toContain('Reviewed through #42')
    await act(async () => toggle().click())
    expect(call).toHaveBeenLastCalledWith('context.delivery',{ target:moteTarget,subscriptionId:'design-access',receiving:true,expectedRevision:1 })
    expect(toggle().checked).toBe(false)
    expect(dialog().querySelector('[role=alert]')?.textContent).toContain('Refresh')
    await click('Refresh')
    await act(async () => toggle().click())
    expect(call).toHaveBeenLastCalledWith('context.delivery',{ target:moteTarget,subscriptionId:'design-access',receiving:true,expectedRevision:3 })
    expect(toggle().checked).toBe(true)
    await click('Manage access')
    expect(open).toHaveBeenCalledWith('context-access',undefined,JSON.stringify({ target:moteTarget }))
    expect(dialog()).toBeNull()
    expect(call).toHaveBeenCalledTimes(5)
    expect(api.schedule.list).toHaveBeenCalledTimes(schedules)
  })

  it('allows an archived Mote to pause and restores the resume action when its original Home returns', async () => {
    await owner([])
    const archived = { ...scope,topic:{ ...scope.topic,moteArchive:{ state:'archived' as const,version:'v2' } } }
    const call = vi.spyOn(api.userContext,'call').mockResolvedValueOnce({ subscriptions:[subscription],next:null })
      .mockResolvedValueOnce({ ...subscription,receiving:false,deliveryRevision:1 })
    await dom.render(<MoteCalendar scope={archived} active />)
    await button('Context')
    expect(toggle().disabled).toBe(false)
    await act(async () => toggle().click())
    expect(toggle().disabled).toBe(true)
    expect(dialog().textContent).toContain('Restore this archived Mote')
    await dom.render(<MoteCalendar scope={scope} active />)
    expect(toggle().disabled).toBe(false)
    expect(toggle().checked).toBe(false)
    expect(call).toHaveBeenCalledTimes(2)
  })

  it('keeps a failed page retryable and retires its response on a Home change', async () => {
    await owner([])
    const late = deferred<{ subscriptions:typeof subscription[]; next:null }>()
    const call = vi.spyOn(api.userContext,'call')
      .mockResolvedValueOnce({ subscriptions:[subscription],next:subscription.subscriptionId })
      .mockRejectedValueOnce(new Error('Read interrupted')).mockReturnValueOnce(late.promise)
    await dom.render(<MoteCalendar scope={scope} active />)
    await button('Context')
    await click('Next page')
    expect(dialog().querySelector('[role=alert]')).not.toBeNull()
    await click('Refresh')
    expect(call.mock.calls.slice(1)).toEqual(Array(2).fill(['context.ls',{ target:moteTarget,after:'design-access' }]))
    await dom.render(<MoteCalendar scope={{ ...scope,workspace:{ ...scope.workspace,hostId:'remote' } }} active />)
    await act(async () => { late.resolve({ subscriptions:[subscription],next:null }); await late.promise })
    expect(dialog()).toBeNull()
    await button('Context')
    expect(dialog().textContent).toContain('original local Home')
    expect(dialog().querySelector('[role=switch]')).toBeNull()
    expect(call).toHaveBeenCalledTimes(3)
  })
})
