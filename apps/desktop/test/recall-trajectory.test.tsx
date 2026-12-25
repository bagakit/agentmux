// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { applyNotebookChange, DEFAULT_NOTEBOOK_ID, emptyNotebookState } from '@agentmux/core/notebook-catalog'
import type { ContinuousProgressLoop, ScheduleCatalogEntry } from '@agentmux/core'
import { scheduleRequestDigest, type TimelineEntry } from '@agentmux/core/schedule-rpc'
import { DesktopClientUiProvider } from '../src/renderer/src/components/DesktopClientUiProvider'
import { GlobalRecallSurface } from '../src/renderer/src/components/GlobalRecallSurface'
import { api } from '../src/renderer/src/lib/api'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { useNotebookLibrary } from '../src/renderer/src/lib/notebook-library'
import { recallDailyAddress } from '../src/renderer/src/lib/recall-daily'
import { useAppStore } from '../src/renderer/src/store'
import { defaultAgent, defaultTab, moteTopics, scratchWorkspace, seedMoteWorkface } from './fixtures/mote-workface'
import { composerDOM } from './helpers/composer-dom-fixture'
import { installNoteCanvasGeometry } from './helpers/note-canvas-dom'

vi.mock('../src/renderer/src/monaco', () => ({}))

const dom = composerDOM()
const today = recallDailyAddress().day
const day = recallDailyAddress(new Date(Date.now() - 30 * 86_400_000)).day
const reference = { scheduleId: 'scheduled-timeline', occurrenceAt: Date.now() - 60_000, inputOperationId: 'original-tick' }
const observer = { hostId: 'local', sessionId: defaultAgent.id, displayWorkspaceId: scratchWorkspace.id,
  groupId: 'mote-group', tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId }
const definition: ScheduleCatalogEntry = {
  reference: { pluginId: 'agentmux.builtins', scheduleId: 'personal-trajectory', digest: 'c'.repeat(64), version: '2.0.0' },
  title: 'Personal timeline', description: 'Daily observations', source: 'official', defaultTiming: { everyMs: 86_400_000 }
}
const observation: TimelineEntry = { reference, day, publishedAt: Date.now(), index: 0, sources: ['account-independent-record/v3'],
  text: 'She prepared a revised prototype.', kind: 'observation' }
const older = 'c'.repeat(64) + ':' + day + ':5:6'

beforeEach(() => {
  installNoteCanvasGeometry()
  seedMoteWorkface()
  useAppStore.setState({ loading: false, mainSurface: 'recall', recallNotebookId: DEFAULT_NOTEBOOK_ID, recallNoteId: null,
    recallZoneSelection: null, recallSidebarCollapsed: false, spaceZoneBindings: {}, notebookRecoveries: [], refreshScratchTopics: vi.fn() })
  useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  useNotebookLibrary.setState({ state: emptyNotebookState(), issue: null })
  vi.spyOn(api.schedule, 'timeline').mockResolvedValue({ entries: [observation] })
  vi.spyOn(api.schedule, 'catalog').mockResolvedValue({ definitions: [definition], issues: [], executionScope: 'connected-host' })
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  vi.spyOn(api.schedule, 'subscribe').mockRejectedValue(Error('Connection interrupted'))
  vi.spyOn(api.sessions, 'readInputEpoch').mockResolvedValue(null)
  vi.spyOn(api.moteDialogue, 'read').mockImplementation(async ({ target }) => ({
    main: { target, identity: { hostId: 'local', moteId: moteTopics[0]!.id }, status: 'ready', resource: null,
      documentRevision: 'original-file', roleRevision: 'original-role', current: observer, issue: null },
    links: [], incarnation: 'original-links', throughSequence: 0, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null
  }))
})

async function mount() {
  await dom.render(<DesktopClientUiProvider>
    <GlobalRecallSurface catalog={null} projection={null} selection={null} />
  </DesktopClientUiProvider>)
  expect(api.schedule.timeline).not.toHaveBeenCalled()
  await dom.click('[aria-label="Personal timeline"]')
}

async function click(label: string) {
  const button = [...dom.container.querySelectorAll('button')].find(item => item.textContent?.trim() === label)
  expect(button, label).toBeDefined()
  await act(async () => button!.click())
}

async function choose(selector: string, value?: string) {
  const element = dom.container.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!
  await act(async () => {
    const select = element instanceof HTMLSelectElement
    Object.getOwnPropertyDescriptor(select ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(element,
      value ?? (element as HTMLSelectElement).options[1]!.value)
    element.dispatchEvent(new Event(select ? 'change' : 'input', { bubbles: true }))
  })
}

it('reads bounded event-day pages and the exact original report only on demand', async () => {
  const saved = vi.spyOn(api.schedule, 'readResult').mockResolvedValue({ record: { reference, publishedAt: observation.publishedAt,
    result: { kind: 'summary', summary: 'Original observation report', sources: observation.sources, observations: [{ day, kind: 'correction', text: 'A corrected account', sources: observation.sources }] },
    definition: definition.reference, author: { hostId: 'local', agentSessionId: defaultAgent.id, runId: 'agent-run' } } })
  vi.mocked(api.schedule.timeline).mockResolvedValueOnce({ entries: [observation], nextCursor: older })
    .mockResolvedValueOnce({ entries: [{ ...observation, kind: 'correction', text: 'A corrected account', index: 1 }] })
  await mount()
  expect(api.schedule.timeline).toHaveBeenCalledExactlyOnceWith({})
  expect(dom.container.textContent).toContain(observation.text)
  expect(saved).not.toHaveBeenCalled()
  await click('Older')
  expect(api.schedule.timeline).toHaveBeenLastCalledWith({ cursor: older })
  expect(dom.container.textContent).toContain('A corrected account')
  expect(dom.container.textContent).not.toContain(observation.text)
  expect(dom.container.textContent).toContain('Correction')
  await act(async () => {
    const details = dom.container.querySelector<HTMLDetailsElement>('.trajectory-day details')!
    details.open = true; details.dispatchEvent(new Event('toggle'))
  })
  expect(saved).toHaveBeenCalledExactlyOnceWith(reference)
  expect(dom.container.textContent).toContain('Original observation report')
  expect(api.schedule.catalog).not.toHaveBeenCalled()
  expect(api.schedule.list).not.toHaveBeenCalled()
})

it('keeps late, failed and malformed pages out of a different date without changing any grants', async () => {
  let finish!: (page: { entries: TimelineEntry[] }) => void
  vi.mocked(api.schedule.timeline).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockRejectedValueOnce(Error('Unavailable now')).mockResolvedValueOnce({ entries: [observation] })
  await mount()
  await choose('input[type="date"]', today)
  expect(api.schedule.timeline).toHaveBeenLastCalledWith({ from: today, to: today })
  await act(async () => finish({ entries: [observation] }))
  expect(dom.container.textContent).toContain('Unavailable now')
  expect(dom.container.textContent).not.toContain(observation.text)
  await click('Retry')
  expect(dom.container.textContent).toContain('does not match')
  expect(dom.container.textContent).not.toContain(observation.text)
  await click('All dates')
  expect(dom.container.textContent).toContain(observation.text)
  expect(api.schedule.subscribe).not.toHaveBeenCalled()
})

it('returns to the same journal day without creating a note or modifying the notebook', async () => {
  const apply = vi.spyOn(api.notebooks, 'apply')
  const book = emptyNotebookState()
  const { hostId, id: workspaceId, path: workspacePath } = scratchWorkspace
  const catalog = applyNotebookChange(book, { expectedRevision: book.revision, operationId: 'daily-registration',
    change: { kind: 'register', noteId: 'journal', title: 'My journal', notebookId: DEFAULT_NOTEBOOK_ID,
      journalDay: day, resource: { hostId, workspaceId, workspacePath, path: 'entry.recall.md' },
      workface: { workspaceId, zoneId: 'local-notebook' } } }, { kind: 'user', id: 'local' }, Date.now())
  useNotebookLibrary.setState({ state: catalog })
  await mount()
  await dom.click('[aria-label^="Open Daily for"]')
  expect(dom.container.querySelector('[data-recall-view="daily"]')).not.toBeNull()
  const heading = dom.container.querySelector(`time[datetime="${day}"]`)!.closest('header')!
  await act(async () => heading.querySelector<HTMLButtonElement>('[aria-label^="Timeline for"]')!.click())
  expect(api.schedule.timeline).toHaveBeenLastCalledWith({ from: day, to: day })
  expect(apply).not.toHaveBeenCalled()
})

it('subscribes the confirmed direct Main with the selected cadence, then pauses and resumes the same saved schedule', async () => {
  let record: ContinuousProgressLoop
  const reply = () => ({ schedule: record, diskDurability: 'confirmed' as const, executionScope: 'connected-host' as const })
  vi.mocked(api.schedule.subscribe).mockImplementation(async params => {
    record = { ...params.target!, loopId: reference.scheduleId, creationOperationId: params.operationId,
      ...params.timing, intervalMs: 60_000, futureIntentId: 'first-tick', revision: 1, prompt: 'Summarize new observations.', status: 'active',
      nextCheckAt: Date.now() + 86_400_000, subscription: { definition, requestDigest: scheduleRequestDigest(params) } }
    return reply()
  })
  const pause = vi.spyOn(api.schedule, 'pause').mockImplementation(async params => {
    record = { ...record, status: 'paused', revision: 2, lastMutation: { action: 'pause', operationId: params.operationId, expectedRevision: 1 } }
    return reply()
  })
  const resume = vi.spyOn(api.schedule, 'resume').mockImplementation(async params => {
    record = { ...record, status: 'active', revision: 3, lastMutation: { action: 'resume', operationId: params.operationId, expectedRevision: 2 } }
    return reply()
  })
  await mount()
  await click('Configure')
  await choose('.trajectory-settings select')
  await choose('[aria-label="Repeat frequency"]', 'daily')
  await click('Subscribe with these settings')
  const saved = vi.mocked(api.schedule.subscribe).mock.calls[0]![0]
  expect(saved.target).toMatchObject({ agentSessionId: defaultAgent.id, hostId: 'local' })
  expect(saved.definition).toEqual(definition.reference)
  expect(saved.mote).toBeUndefined()
  expect(saved.timing).toMatchObject({ calendar: { kind: 'daily' } })
  await vi.waitFor(() => expect(dom.container.textContent).toContain('Pause'))
  await click('Pause')
  expect(pause).toHaveBeenCalledWith(expect.objectContaining({ scheduleId: reference.scheduleId, expectedRevision: 1 }))
  await click('Resume')
  expect(resume).toHaveBeenCalledWith(expect.objectContaining({ scheduleId: reference.scheduleId, expectedRevision: 2 }))
})

it('never follows a changed Main into a different direct subscription', async () => {
  await mount()
  await click('Configure')
  await choose('.trajectory-settings select')
  const previous = await vi.mocked(api.moteDialogue.read).mock.results[0]!.value
  vi.mocked(api.moteDialogue.read).mockResolvedValueOnce({ ...previous, main: { ...previous.main, roleRevision: 'changed-role' } })
  await click('Subscribe with these settings')
  expect(api.schedule.subscribe).not.toHaveBeenCalled()
  expect(dom.container.textContent).toContain('Main changed')
})

it('retains an interrupted request with its original operation and target across reopening settings', async () => {
  await mount()
  await click('Configure')
  await choose('.trajectory-settings select')
  await click('Subscribe with these settings')
  expect(dom.container.textContent).toContain('Connection interrupted')
  await click('History')
  await click('Configure')
  await choose('.trajectory-settings select')
  expect(api.schedule.subscribe).toHaveBeenCalledTimes(1)
  await click('Retry original operation')
  expect(api.schedule.subscribe).toHaveBeenCalledTimes(2)
  const calls = vi.mocked(api.schedule.subscribe).mock.calls
  expect(calls[1]![0]).toEqual(calls[0]![0])
})
