// @vitest-environment happy-dom
import { act, Profiler } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { ContinuousProgressLoop } from '@agentmux/core'
import { MoteCalendar } from '../src/renderer/src/components/MoteCalendar'
import { directoryIdentity, homeZoneId } from '../src/shared/space-addresses'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { composerDOM } from './helpers/composer-dom-fixture'
import { seedMoteWorkface, defaultAgent, neighborAgent, executionAgent, defaultTab, scratchWorkspace, moteTopics } from './fixtures/mote-workface'
import { scratchTopicDirectoryName } from '@agentmux/host/mote-model'
import type { MoteWorkfaceScope } from '../src/renderer/src/lib/mote-workface'
import * as calendarRange from '../src/renderer/src/lib/mote-calendar-range'

const dom = composerDOM()
const topic = { ...moteTopics[0]!, physicalDirectoryPath: defaultAgent.workspacePath, identityDirectoryPath: defaultAgent.workspacePath, confirmedDirectoryPaths: [defaultAgent.workspacePath] }
const scope: MoteWorkfaceScope = { workspace: scratchWorkspace, topic, rootPath: scratchTopicDirectoryName(topic.id) }
const spaceId = directoryIdentity(scratchWorkspace.hostId, topic.identityDirectoryPath)
const mote = { spaceId, zoneId: homeZoneId(spaceId), expectedResource: { hostId: scratchWorkspace.hostId, workspaceId: scratchWorkspace.id, workspacePath: scratchWorkspace.path } }
const reference = { displayWorkspaceId: scratchWorkspace.id, groupId: 'mote-group', tabId: defaultTab.id, regionId: 'default-region' }
const target = { hostId: defaultAgent.hostId, providerId: defaultAgent.providerId, workspacePath: defaultAgent.workspacePath, agentSessionId: defaultAgent.control.agentSessionId }
const saved = (): ContinuousProgressLoop => ({ ...target, loopId: 'own-arrangement', afterMs: 90_000, intervalMs: 1_000,
  nextCheckAt: Date.now() + 90_000, prompt: 'Original arranged input', status: 'active', revision: 1,
  creationOperationId: 'original-create', futureIntentId: 'original-future' })
beforeEach(() => {
  vi.spyOn(api.automation, 'call').mockResolvedValue({ events: [], next: null, buckets: [] })
  seedMoteWorkface(); useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  vi.spyOn(api.schedule, 'list').mockImplementation(async () => ({ schedules: [saved()], executionScope: 'connected-host',
    moteScope: { status: 'confirmed', moteId: topic.id, directoryPaths: [target.workspacePath] } }))
  vi.spyOn(api.schedule, 'history').mockImplementation(async ({ scheduleId, from, to, bucketStarts }) => ({
    scheduleId, from, to, executionScope: 'connected-host', coverage: 'recorded-inputs', entries: [], nextCursor: null, ...(bucketStarts ? { buckets: [] } : {}),
  }))
})
async function mounted() {
  let commits = 0
  await dom.render(<Profiler id="calendar" onRender={() => { commits++ }}><MoteCalendar scope={scope} reference={reference} active /></Profiler>)
  await act(async () => [...dom.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent === 'Upcoming')!.click())
  await vi.waitFor(() => expect(dom.container.querySelector('[data-schedule-id="own-arrangement"]')).not.toBeNull())
  expect(dom.container.textContent).toContain(defaultAgent.label)
  return { commits: () => commits }
}
async function foreignStatus(index: number) {
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: executionAgent.hostId, event: {
    type: 'agent-status', agentSessionId: executionAgent.id, state: index % 2 ? 'working' : 'done',
    evidence: { source: 'native-hook', observedAt: Date.now() + index + 1 }
  } }))
}
it('keeps original confirmation and Calendar rendering out of unrelated accepted Session updates', async () => {
  let foreignIdentityReads = 0
  const foreign = Array.from({ length: 64 }, (_, index) => {
    const id = `unrelated-${index}`
    return { ...executionAgent, id, control: { ...executionAgent.control, agentSessionId: id,
      get kind() { foreignIdentityReads++; return 'agent' as const } } }
  })
  useAppStore.setState(state => ({ sessions: [...state.sessions, ...foreign] }))
  const h = await mounted(), commits = h.commits(), reads = vi.mocked(api.schedule.list).mock.calls.length
  expect(foreignIdentityReads).toBeGreaterThanOrEqual(foreign.length)
  foreignIdentityReads = 0
  const calendar = dom.container.querySelector('[aria-label="Mote calendar"]')!
  const row = dom.container.querySelector('[data-schedule-id="own-arrangement"]')!, range = document.createRange()
  range.selectNodeContents(row.querySelector('p') ?? row); const selection = document.getSelection()!
  selection.removeAllRanges(); selection.addRange(range); const selected = selection.toString()
  expect(selected.length).toBeGreaterThan(0)
  for (let index = 0; index < 40; index++) await foreignStatus(index)
  expect(useAppStore.getState().sessions.find(session => session.id === executionAgent.id)!.status.state).toBe('working')
  expect(foreignIdentityReads).toBe(0)
  expect(api.automation.call).toHaveBeenCalledTimes(1)
  expect(vi.mocked(api.schedule.list).mock.calls).toHaveLength(reads)
  expect.soft(h.commits() - commits).toBe(0)
  expect(dom.container.querySelector('[aria-label="Mote calendar"]')).toBe(calendar)
  expect(dom.container.querySelector('[data-schedule-id="own-arrangement"]')).toBe(row)
  expect(selection.toString()).toBe(selected); expect(selection.getRangeAt(0)).toBe(range)
  expect(useAppStore.getState().agentComposerDrafts[defaultAgent.id]).toBe('Default unsent')
})
it('reads the same target label once for many arrangements when another Session changes', async () => {
  let labelReads = 0
  const target = { ...defaultAgent, get label() { labelReads++; return defaultAgent.label } }
  useAppStore.setState(state => ({ sessions: state.sessions.map(session => session === defaultAgent ? target : session) }))
  const list = vi.mocked(api.schedule.list).getMockImplementation()!
  vi.mocked(api.schedule.list).mockImplementation(async (...args) => {
    const result = await list(...args)
    return { ...result, schedules: [saved(), ...Array.from({ length: 31 }, (_, index) => ({ ...saved(), loopId: 'same-target-' + index }))] }
  })
  const h = await mounted()
  expect(dom.container.querySelectorAll('[data-schedule-id]')).toHaveLength(32)
  const renders = h.commits()
  labelReads = 0
  for (let index = 0; index < 5; index++) await foreignStatus(index)
  expect(labelReads).toBe(5)
  expect(h.commits()).toBe(renders)
})

it('one late receipt updates only its own preview in a dense day', async () => {
  const observedAt = Date.now() - 1000
  const readList = vi.mocked(api.schedule.list).getMockImplementation()!
  const records = Array.from({ length: 48 }, (_, index) => ({ ...saved(), loopId: 'dense-' + index, status: 'stopped' as const, lastOccurrenceAt: observedAt }))
  vi.mocked(api.schedule.list).mockImplementation(async (...args) => ({ ...await readList(...args), schedules: records }))
  const held = Promise.withResolvers<void>()
  vi.mocked(api.schedule.history).mockImplementation(async ({ scheduleId, from, to, bucketStarts }) => {
    const late = scheduleId === 'dense-47'
    if (late) await held.promise
    const index = bucketStarts?.findIndex((start, i) => start <= observedAt && observedAt < (bucketStarts[i + 1] ?? to)) ?? -1
    return { scheduleId, from, to, executionScope: 'connected-host', coverage: 'recorded-inputs', entries: [], nextCursor: null, buckets:
      index < 0 || !bucketStarts ? [] : [{ from: bucketStarts[index]!, to: bucketStarts[index + 1] ?? to,
        groups: [{ delivery: late ? 'unconfirmed' : 'native-admitted', nativeState: 'unknown',
          count: 2, originalLabel: late ? 'Late original receipt' : 'Confirmed original receipt', firstAt: observedAt - 1, lastAt: observedAt }] }] }
  })
  const projection = vi.spyOn(calendarRange, 'calendarCellContribution')
  try {
    await dom.render(<MoteCalendar scope={scope} reference={reference} active />)
    const checked = () => vi.mocked(api.schedule.history).mock.calls.length
    await vi.waitFor(() => {
      expect(checked()).toBe(48)
      expect(dom.container.textContent).toContain('Reading recorded events')
      expect(dom.container.textContent).toContain('Confirmed original receipt')
      expect(dom.container.textContent).toContain('+45 more')
    })
    projection.mockClear()
    await act(async () => held.resolve())
    await vi.waitFor(() => expect(dom.container.textContent).toContain('Late original receipt'))
    expect(projection.mock.calls.map(([record]) => record.loopId)).toEqual(['dense-47'])
    expect(dom.container.textContent).toContain('+45 more')
    expect(checked()).toBe(48)
  } finally { held.resolve(); projection.mockRestore() }
})

it('updates exact discussion labels and ambiguity without rebuilding spatial confirmation', async () => {
  await mounted()
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === defaultAgent.id ? { ...session, label: 'Changed original discussion' } : session) })))
  expect(dom.container.textContent).toContain('Changed original discussion')
  await act(async () => useAppStore.setState(state => ({ sessions: [...state.sessions, {
    ...defaultAgent, id: 'other-presentation', hostId: 'other-host', label: 'Discussion on another Host',
    control: { ...defaultAgent.control, hostId: 'other-host' },
  }] })))
  expect(dom.container.textContent).toContain('Changed original discussion')
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === 'other-presentation'
    ? { ...defaultAgent, id: session.id, label: 'Ambiguous original discussion' } : session) })))
  expect(dom.container.textContent).toContain('Original discussion unconfirmed')
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.filter(session => session.id !== 'other-presentation') })))
  expect(dom.container.textContent).toContain('Changed original discussion')
})
it('keeps the logical Mote when the selected Region and executor presentation change', async () => {
  const h = await mounted(), before = h.commits()
  await act(async () => useAppStore.setState(state => ({ tabs: { ...state.tabs, [defaultTab.id]: { ...state.tabs[defaultTab.id]!, regions: {
    ...state.tabs[defaultTab.id]!.regions, [reference.regionId]: { ...state.tabs[defaultTab.id]!.regions[reference.regionId]!, sessionId: neighborAgent.id }
  } } } })))
  expect(h.commits()).toBe(before)
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === neighborAgent.id && session.kind === 'agent'
    ? { ...session, control: { ...session.control, hostId: 'unconfirmed-control-host' } } : session) })))
  const create = vi.spyOn(api.schedule, 'create').mockRejectedValue(new Error('Original request kept for consumer inspection'))
  await dom.click('button[aria-label="New arrangement"]')
  const input = dom.container.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Keep the original Mote')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(create).toHaveBeenCalledTimes(1)
  expect(create.mock.calls[0]![0]).toMatchObject({ mote: { target: mote, thread: 'reuse' } })
  expect(create.mock.calls[0]![0]).not.toHaveProperty('target')
  expect(input.value).toBe('Keep the original Mote')
  expect(useAppStore.getState().agentComposerDrafts[defaultAgent.id]).toBe('Default unsent')
})
