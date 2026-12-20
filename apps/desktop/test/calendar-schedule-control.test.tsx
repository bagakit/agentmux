import { fixtureEpoch as _batchFixtureEpoch } from "../../../test/fixture-values.mjs"
import { fixtureCivil as _hygiene_fixtureCivil, fixtureClock as _hygiene_fixtureClock, fixtureIso as _hygiene_fixtureIso, fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContinuousProgressLoop } from '@agentmux/core'
import { moteScheduleInputOperationId, parseScheduleRecord, type ScheduleHistoryEntry, type ScheduleHistoryPage } from '@agentmux/core/schedule-rpc'
import { CalendarScheduleControl } from '../src/renderer/src/components/CalendarScheduleControl'
import { MoteCalendar } from '../src/renderer/src/components/MoteCalendar'
import { ScheduleArrangementRow } from '../src/renderer/src/components/ScheduleArrangementRow'
import { defaultAgent, defaultTab, moteTopics, neighborAgent, scratchWorkspace, seedMoteWorkface } from './fixtures/mote-workface'
import { ContinuousProgressControl } from '../src/renderer/src/components/ContinuousProgressControl'
import { api } from '../src/renderer/src/lib/api'
import { DEFAULT_AGENT_SCHEDULE_CHECK_IN } from '@agentmux/core/schedule'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { useAppStore } from '../src/renderer/src/store'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import * as automationPreferences from '../src/shared/automation-preferences'

const dom = composerDOM()
const target = { hostId: 'local', agentSessionId: 'native-agent', providerId: 'codex', workspacePath: _hygiene_fixturePath("repo") }
const calendar = { kind: 'daily' as const, timezone: 'America/New_York', time: _hygiene_fixtureClock(9, 0), policies: { gap: 'skip' as const, fold: 'earlier' as const, monthEnd: 'clamp' as const, overdue: 'latest' as const } }
const saved = (overrides: Partial<ContinuousProgressLoop> = {}): ContinuousProgressLoop => ({ ...target, loopId: 'saved-calendar', intervalMs: 60000, calendar, prompt: 'Ask one original question.\nKeep this entire saved message.', status: 'active', nextCheckAt: Date.parse(_hygiene_fixtureIso(26316000000, "minute")), revision: 1, creationOperationId: 'created-calendar', futureIntentId: 'intent-1', ...overrides })
const receipt = (schedule: ContinuousProgressLoop) => ({ schedule, diskDurability: 'confirmed' as const, executionScope: 'connected-host' as const })
function creationReceipt(params: Parameters<typeof api.schedule.create>[0], loopId = 'saved-calendar') {
  const { calendar: _default, ...base } = saved()
  return receipt({ ...base, ...params.target, loopId, prompt: params.prompt, creationOperationId: params.operationId,
    ...(params.calendar ? { calendar: params.calendar } : {}),
    ...(params.checkIn ? { checkIn: params.checkIn } : {}),
    ...(params.afterMs !== undefined ? { afterMs: params.afterMs } : {}),
    ...(params.everyMs !== undefined ? { everyMs: params.everyMs } : {}) })
}
beforeEach(() => {
  useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
})
async function mount(schedule?: ContinuousProgressLoop) {
  if (schedule) vi.mocked(api.schedule.list).mockResolvedValue({ schedules: [schedule], executionScope: 'connected-host' })
  await dom.render(<CalendarScheduleControl target={target} />)
  await vi.waitFor(() => schedule ? expect(dom.container.querySelector('[data-schedule-id]')).not.toBeNull() : expect(dom.container.querySelector('[data-schedule-state]')!.getAttribute('data-schedule-state')).toBe('not-configured'))
}
async function edit(selector: string, text: string) {
  const input = dom.container.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(selector)!
  await act(async () => {
    const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}
async function openForm() {
  await act(async () => { const details = dom.container.querySelector<HTMLDetailsElement>('.calendar-schedules > details')!; details.open = true; details.dispatchEvent(new Event('toggle')) })
}
async function clickText(text: string) {
  await act(async () => { [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === text)!.click() })
}
async function refreshVisible() {
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
}

it.each(['overview', 'calendar', 'list'])('keeps controls and adjacent schedules when %s dates are unrepresentable', async mode => {
  const { calendar: _calendar, ...base } = saved()
  const broken = parseScheduleRecord({ ...base, afterMs: 60000, nextCheckAt: Number.MAX_SAFE_INTEGER, lastOccurrenceAt: Number.MAX_SAFE_INTEGER - 1 })
  const neighbor = saved({ loopId: 'healthy' })
  const pause = vi.spyOn(api.schedule, 'pause').mockImplementation(async ({ operationId, expectedRevision }) =>
    receipt({ ...broken, status: 'paused', revision: 2, lastMutation: { operationId, expectedRevision, action: 'pause' } }))
  const accepted = vi.fn()
  const props = { timezone: calendar.timezone, now: neighbor.nextCheckAt, onReceipt: accepted,
    quickActions: mode === 'overview', calendarSummary: mode === 'calendar' }
  await dom.render(<ol>
    <ScheduleArrangementRow schedule={broken} {...props} />
    <ScheduleArrangementRow schedule={neighbor} {...props} />
  </ol>)
  const row = dom.container.querySelector('[data-schedule-id="saved-calendar"]')!
  expect(row.textContent).toContain('Time unavailable')
  expect(row.querySelector('time')).toBeNull()
  expect(row.textContent).not.toMatch(/left|Invalid Date/)
  expect(dom.container.querySelector('[data-schedule-id="healthy"] time')?.getAttribute('datetime')).toBe(new Date(neighbor.nextCheckAt).toISOString())
  await clickText(props.quickActions ? 'Pause' : 'Pause arrangement')
  await vi.waitFor(() => expect(accepted).toHaveBeenCalledWith(expect.objectContaining({ loopId: broken.loopId, status: 'paused' })))
  expect(pause).toHaveBeenCalledWith(expect.objectContaining({ scheduleId: broken.loopId, expectedRevision: broken.revision }))
})

describe('read-only arrangement review', () => {
  const at = saved().nextCheckAt
  const prepared = parseScheduleRecord(saved({ status: 'paused', pause: { reason: 'preparation' }, lastOutcome: 'unknown' }))
  const operationId = 'original-tick'
  const reference = {
    inputKey: { kind: 'prompt' as const, agentSessionId: target.agentSessionId, submissionId: operationId, expectedRun: { runId: 'original-run' } },
    futureIntent: { intentId: prepared.futureIntentId!, occurrenceAt: at },
    definitionOperationId: prepared.creationOperationId!, preparedAt: at
  }
  const held = parseScheduleRecord({ ...prepared, pause: { reason: 'input-unconfirmed' }, lastInputRef: reference,
    lastTickId: operationId, lastTickAt: at, pendingCompletion: { operationId, id: operationId, futureIntent: reference.futureIntent,
      condition: { expectedRun: reference.inputKey.expectedRun, afterSubmissionId: null } } })
  const show = (schedule: ContinuousProgressLoop, onReceipt = vi.fn()) =>
    dom.render(<ol><ScheduleArrangementRow schedule={schedule} quickActions now={at} timezone="UTC" onReceipt={onReceipt} /></ol>)
  const visibleButtons = () => [...dom.container.querySelectorAll<HTMLButtonElement>('.schedule-arrangement button')]
    .filter(node => !node.closest('details:not([open])'))
  const inspect = 'Check original arrangement'

  it('offers a read-only preparation check before resume and keeps the original action after failure', async () => {
    const read = vi.spyOn(api.schedule, 'inspect').mockRejectedValueOnce(Error('Host offline'))
      .mockResolvedValue({ schedule: prepared, executionScope: 'connected-host' })
    const resume = vi.spyOn(api.schedule, 'resume').mockImplementation(async ({ operationId, expectedRevision }) =>
      receipt(saved({ revision: 2, lastMutation: { operationId, expectedRevision, action: 'resume' } })))
    const accepted = vi.fn()
    await show(prepared, accepted)
    expect(dom.container.textContent).toContain('Preparation unconfirmed')
    expect(dom.container.textContent).not.toContain('Delivery unconfirmed')
    expect(dom.container.textContent).toContain('Due messages may be sent immediately')
    expect(visibleButtons().map(node => node.textContent)).toEqual([inspect, 'Resume'])
    expect(read).not.toHaveBeenCalled()
    await clickText(inspect)
    expect(dom.container.textContent).toContain('Host offline')
    expect(visibleButtons()[1]!.disabled).toBe(false)
    expect(accepted).not.toHaveBeenCalled()
    await clickText(inspect)
    expect(read).toHaveBeenCalledTimes(2)
    expect(read).toHaveBeenLastCalledWith({ scheduleId: prepared.loopId })
    expect(accepted).toHaveBeenCalledExactlyOnceWith(prepared)
    expect(dom.container.textContent).toContain('cannot confirm delivery or completed work')
    expect(dom.container.textContent).not.toMatch(/Host offline|Input accepted|Agent turn completed/)
    expect(resume).not.toHaveBeenCalled()
    await clickText('Resume')
    await vi.waitFor(() => expect(resume).toHaveBeenCalledWith(expect.objectContaining({
      scheduleId: prepared.loopId, expectedRevision: prepared.revision })))
  })

  it('exposes the check in the Agent overview without mistaking a save issue for an input failure', async () => {
    const schedule = parseScheduleRecord({ ...held, pause: { reason: 'persistence-unconfirmed' } })
    vi.mocked(api.schedule.list).mockResolvedValue({ schedules: [schedule], executionScope: 'connected-host' })
    const read = vi.spyOn(api.schedule, 'inspect').mockResolvedValue({ schedule, executionScope: 'connected-host',
      input: { reference, status: 'confirmed', delivery: 'not-applied', nativeResult: { state: 'unknown' } } })
    await dom.render(<CalendarScheduleControl target={target} unified />)
    await vi.waitFor(() => expect(visibleButtons()[0]?.textContent).toBe(inspect))
    await clickText(inspect)
    expect(read).toHaveBeenCalledExactlyOnceWith({ scheduleId: schedule.loopId })
    expect(dom.container.textContent).toContain('Save unconfirmed')
    expect(dom.container.textContent).toContain('Not sent')
    expect(dom.container.textContent).not.toContain('Delivery unconfirmed')
  })

  it('distinguishes transport, input acceptance and a confirmed turn on the same saved input', async () => {
    const response = { schedule: held, executionScope: 'connected-host' as const }
    const input = { reference, status: 'confirmed' as const, delivery: 'native-admitted' as const, nativeResult: { state: 'unknown' as const } }
    const read = vi.spyOn(api.schedule, 'inspect')
      .mockResolvedValueOnce({ ...response, input: { ...input, delivery: 'terminal-confirmed' } })
      .mockResolvedValueOnce({ ...response, input })
      .mockResolvedValueOnce({ ...response, input: { ...input, nativeResult: { state: 'completed', observedAt: at + 1 } } })
      .mockResolvedValueOnce({ ...response, input })
      .mockRejectedValueOnce(Error('Host offline'))
    const history = vi.spyOn(api.schedule, 'history')
    const resume = vi.spyOn(api.schedule, 'resume')
    await show(held)
    expect(dom.container.textContent).toContain('Delivery unconfirmed')
    await clickText(inspect)
    expect(dom.container.textContent).toContain('Sent to terminal · acceptance unconfirmed')
    expect(dom.container.textContent).not.toContain('Input accepted')
    await clickText(inspect)
    expect(dom.container.textContent).toContain('Input accepted · Agent turn unconfirmed')
    await clickText(inspect)
    expect(dom.container.textContent).toContain('Agent turn completed')
    expect(dom.container.textContent).toContain('Check the original work for results')
    await clickText(inspect)
    expect(dom.container.textContent).toContain('Showing the last confirmed receipt')
    expect(dom.container.textContent).toContain('Agent turn completed')
    await clickText(inspect)
    expect(dom.container.textContent).toContain('Host offline')
    expect(dom.container.textContent).toContain('Agent turn completed')
    expect(read).toHaveBeenCalledTimes(5)
    expect(history).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
  })

  it('does not apply a previous input or late read to a different due time', async () => {
    const result = { schedule: held, executionScope: 'connected-host' as const,
      input: { reference, status: 'confirmed' as const, delivery: 'native-admitted' as const, nativeResult: { state: 'unknown' as const } } }
    const { pendingCompletion: _pending, ...prior } = held
    const next = { ...prior, nextCheckAt: at + 60_000 }
    let finish!: (response: typeof result) => void
    vi.spyOn(api.schedule, 'inspect').mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce({ ...result, schedule: next })
    const accepted = vi.fn()
    await show(held, accepted)
    await clickText(inspect)
    await show(next, accepted)
    await act(async () => finish(result))
    expect(accepted).not.toHaveBeenCalled()
    await show(held, accepted)
    expect(visibleButtons()[0]?.textContent).toBe(inspect)
    expect(visibleButtons()[0]?.disabled).toBe(false)
    await show(next, accepted)
    await clickText(inspect)
    expect(accepted).toHaveBeenCalledExactlyOnceWith(next)
    expect(dom.container.textContent).not.toContain('Input accepted')
  })

  it.each(['assignment', 'agent', 'one-shot'] as const)('keeps the checked %s receipt when the overview adopts the settled schedule', async kind => {
    const mote = { spaceId: 'home', zoneId: 'zone', expectedResource: {
      hostId: target.hostId, workspaceId: 'workspace', workspacePath: target.workspacePath } }
    const assignment = kind === 'assignment'
    const ended = kind === 'one-shot'
    const id = assignment ? `scheduled/${held.loopId}/${at}` : operationId
    const { futureIntentId: _intent, ...base } = saved()
    const { calendar: _calendar, ...single } = held
    const initial = assignment ? parseScheduleRecord({ ...base, lastOutcome: 'unknown', lastTickAt: at, lastTickId: id,
      pendingCompletion: { id, operationId: id, prompt: base.prompt }, moteWork: { kind: 'group',
        mote, groupId: 'work-group', recipients: [{ moteId: 'peer', generation: 'original' }] } })
      : ended ? parseScheduleRecord({ ...single, afterMs: 60_000 }) : held
    const { pendingCompletion: _pending, pause: _pause, ...original } = initial
    const nextCheckAt = ended ? at : at + 86_400_000
    const settled = parseScheduleRecord({ ...original, lastOccurrenceAt: at, nextCheckAt, lastOutcome: 'sent',
      status: ended ? 'stopped' : 'active', ...(assignment ? { lastMotePublication: {
        operationId: id, occurrenceAt: at, conversationId: 'work-group', messageId: 'original-assignment' } } : { lastCompletionId: id }) })
    const read = vi.spyOn(api.schedule, 'inspect').mockResolvedValue({ schedule: settled, executionScope: 'connected-host',
      ...(!assignment && { input: { reference, status: 'confirmed', delivery: 'native-admitted', nativeResult: { state: 'unknown' } } }) })
    vi.mocked(api.schedule.list).mockResolvedValueOnce({ schedules: [initial], executionScope: 'connected-host' })
      .mockResolvedValue({ schedules: [settled], executionScope: 'connected-host' })
    await dom.render(assignment ? <CalendarScheduleControl mote={{ target: mote, title: 'My Mote' }} unified />
      : <CalendarScheduleControl target={target} unified />)
    await vi.waitFor(() => expect(visibleButtons()[0]?.textContent).toBe(inspect))
    await clickText(inspect)
    expect(read).toHaveBeenCalledExactlyOnceWith({ scheduleId: held.loopId })
    const row = dom.container.querySelector('.schedule-arrangement')!
    const when = row.querySelector('.schedule-arrangement__when')!
    expect(when.querySelector('time')?.dateTime).toBe(new Date(nextCheckAt).toISOString())
    expect(when.querySelector('span')?.textContent).toMatch(ended ? /^Ended$/ : /^(Active|Due)$/)
    const checked = row.querySelector(':scope > [role="status"]')
    expect(checked?.textContent).toContain(assignment ? 'Assignment published. Check the conversation for member delivery.'
      : 'Input accepted · Agent turn unconfirmed')
    expect(checked?.querySelector('time')?.dateTime).toBe(new Date(at).toISOString())
    expect(row.querySelector('.schedule-arrangement__identity')?.textContent).toContain(id)
  })

  it.each(['one-shot', 'repeating'])('keeps the completed %s receipt on a weaker or missing recheck', async mode => {
    const ended = mode === 'one-shot'
    const { calendar: _calendar, ...base } = held
    const initial = ended ? parseScheduleRecord({ ...base, afterMs: 60_000 }) : held
    const { pendingCompletion: _pending, pause: _pause, ...original } = initial
    const settled = parseScheduleRecord({ ...original, lastOccurrenceAt: at, lastOutcome: 'sent', lastCompletionId: operationId,
      status: ended ? 'stopped' : 'active', nextCheckAt: ended ? at : at + 86_400_000 })
    const response = { schedule: settled, executionScope: 'connected-host' as const }
    const input = { reference, status: 'confirmed' as const, delivery: 'native-admitted' as const }
    const read = vi.spyOn(api.schedule, 'inspect')
      .mockResolvedValueOnce({ ...response, input: { ...input, nativeResult: { state: 'completed', observedAt: at + 1 } } })
      .mockResolvedValueOnce({ ...response, input: { ...input, nativeResult: { state: 'unknown' } } })
      .mockResolvedValueOnce(response)
    vi.mocked(api.schedule.list).mockResolvedValueOnce({ schedules: [initial], executionScope: 'connected-host' })
      .mockResolvedValue({ schedules: [settled], executionScope: 'connected-host' })
    await dom.render(<CalendarScheduleControl target={target} unified />)
    await vi.waitFor(() => expect(visibleButtons()[0]?.textContent).toBe(inspect))
    await clickText(inspect)
    const row = dom.container.querySelector('.schedule-arrangement')!
    const details = row.querySelector('details')!
    await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
    for (let i = 0; i < 2; i++) {
      await clickText(inspect)
      expect(row.querySelector(':scope > [role="status"]')?.textContent).toContain('Agent turn completed')
      expect(row.textContent).toContain('Showing the last confirmed receipt')
      expect(row.querySelector(':scope > [role="status"] time')?.getAttribute('datetime')).toBe(new Date(at).toISOString())
      expect(row.querySelector('.schedule-arrangement__when span')?.textContent).toMatch(ended ? /^Ended$/ : /^(Active|Due)$/)
    }
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('distinguishes an unconfirmed assignment from member delivery', async () => {
    const { futureIntentId: _intent, ...base } = saved()
    const mote = { spaceId: 'home', zoneId: 'zone', expectedResource: {
      hostId: target.hostId, workspaceId: 'workspace', workspacePath: target.workspacePath } }
    const schedule = parseScheduleRecord({ ...base, lastOutcome: 'unknown', lastTickAt: at, moteWork: { kind: 'group',
      mote, groupId: 'work-group', recipients: [{ moteId: 'peer', generation: 'original' }] } })
    vi.spyOn(api.schedule, 'inspect').mockResolvedValue({ schedule, executionScope: 'connected-host' })
    await show(schedule)
    expect(dom.container.textContent).toContain('Publication unconfirmed')
    await clickText(inspect)
    expect(dom.container.textContent).toContain('cannot confirm member delivery')
    expect(dom.container.textContent).not.toMatch(/Input accepted|Delivery unconfirmed|Assignment published/)
  })
})

describe('original Thread occurrence', () => {
  const mote = { spaceId: 'home', zoneId: 'home-zone', expectedResource: {
    hostId: target.hostId, workspaceId: 'workspace', workspacePath: target.workspacePath } }
  const scheduleId = 'schedule-thread'
  const at = saved().nextCheckAt
  const operation = (time: number) => `opaque-operation-${time}`
  const input = (time: number) => moteScheduleInputOperationId(scheduleId, time)
  function held(time = at) {
    const prior = time - 60_000
    return parseScheduleRecord({ loopId: scheduleId, hostId: target.hostId, workspacePath: target.workspacePath,
      providerId: '', agentSessionId: '', moteWork: { kind: 'internal', thread: 'per-occurrence', mote },
      prompt: 'Future instruction', creationOperationId: 'initial-arrangement', intervalMs: 1000, everyMs: 60_000, revision: 3, status: 'stopped',
      subscription: { requestDigest: 'a'.repeat(64), definition: { title: 'Daily check', description: 'Check changes',
        source: 'official', defaultTiming: { everyMs: 60_000 },
        reference: { pluginId: 'fixture', scheduleId: 'original', version: '1', digest: 'b'.repeat(64) } } },
      lastOccurrenceAt: prior, lastMotePublication: { occurrenceAt: prior, operationId: `scheduled/${scheduleId}/${prior}`, messageId: input(prior),
        conversationId: 'previous-thread', agentSessionId: 'previous-session', runId: 'previous-run' },
      nextCheckAt: time, lastTickId: operation(time), lastTickAt: time + 500, lastOutcome: 'unknown',
      pendingCompletion: { id: operation(time), operationId: operation(time), prompt: 'Original instruction' } })
  }
  const entry: ScheduleHistoryEntry = { occurrenceAt: at, operationId: input(at), threadId: 'exact-thread',
    agentSessionId: 'exact-session', runId: 'exact-run', delivery: 'native-admitted', nativeResult: { state: 'unknown' },
    recap: { text: 'Original instruction', truncated: false } }
  const page = (...entries: ScheduleHistoryEntry[]): ScheduleHistoryPage => ({ scheduleId, from: at, to: at + 1,
    executionScope: 'connected-host', coverage: 'recorded-inputs', nextCursor: null, entries })
  beforeEach(() => {
    vi.spyOn(api.schedule, 'inspect').mockResolvedValue({ schedule: held(), executionScope: 'connected-host' })
  })
  async function expand() {
    const details = dom.container.querySelector<HTMLDetailsElement>('.schedule-arrangement__details')!
    await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
    return details
  }

  function frozen(session = entry.agentSessionId!, run = entry.runId) {
    const operationId = `scheduled/${scheduleId}/${at}`
    const threadInput = { kind: 'prompt', agentSessionId: session, expectedRun: { runId: run }, submissionId: input(at) }
    return parseScheduleRecord({ ...held(), lastTickId: operationId, pendingCompletion: { id: operationId, operationId, threadInput } })
  }

  it.each(['session', 'run'] as const)('requires the frozen Thread %s before exposing or opening an occurrence', async mismatch => {
    const schedule = frozen()
    vi.mocked(api.schedule.inspect).mockResolvedValue({ schedule, executionScope: 'connected-host' })
    const other = mismatch === 'session' ? { agentSessionId: 'other-session' } : { runId: 'other-run' }
    vi.spyOn(api.schedule, 'history').mockResolvedValueOnce(page({ ...entry, ...other })).mockResolvedValueOnce(page(entry))
    const report = vi.spyOn(api.schedule, 'readResult').mockResolvedValue({ record: null })
    const open = vi.fn()
    await dom.render(<ol><ScheduleArrangementRow schedule={schedule} quickActions timezone="UTC" now={at}
      onReceipt={vi.fn()} onOpenDiscussion={open} /></ol>)
    await clickText('Check original occurrence')
    expect(dom.container.textContent).toContain('The original input receipt is still unconfirmed')
    const details = await expand()
    expect(details.textContent).not.toMatch(/Input accepted|Open original Thread|other-session|other-run/)
    expect(report).not.toHaveBeenCalled()
    await clickText('Check original occurrence')
    await clickText('Open original Thread')
    expect(open).toHaveBeenCalledExactlyOnceWith(schedule, expect.objectContaining({ agentSessionId: entry.agentSessionId, runId: entry.runId }))
    expect(report).toHaveBeenCalledExactlyOnceWith({ scheduleId, occurrenceAt: at, inputOperationId: input(at) })
  })

  it('drops an earlier Thread result if the same occurrence acquires another frozen Run', async () => {
    const original = frozen()
    const later = frozen(entry.agentSessionId, 'new-run')
    vi.mocked(api.schedule.inspect).mockResolvedValueOnce({ schedule: original, executionScope: 'connected-host' })
      .mockResolvedValueOnce({ schedule: later, executionScope: 'connected-host' })
    vi.spyOn(api.schedule, 'history').mockResolvedValueOnce(page(entry)).mockResolvedValueOnce(page({ ...entry, runId: 'new-run' }))
    vi.spyOn(api.schedule, 'readResult').mockResolvedValue({ record: null })
    const open = vi.fn()
    const render = (schedule: ContinuousProgressLoop) => dom.render(<ol><ScheduleArrangementRow schedule={schedule} timezone="UTC" now={at}
      onReceipt={vi.fn()} onOpenDiscussion={open} /></ol>)
    await render(original)
    await expand()
    await clickText('Check original occurrence')
    expect(dom.container.textContent).toContain(entry.runId)
    await render(later)
    expect(dom.container.textContent).not.toMatch(/exact-run|Input accepted|Open original Thread/)
    await clickText('Check original occurrence')
    await clickText('Open original Thread')
    expect(open).toHaveBeenCalledExactlyOnceWith(later, expect.objectContaining({ runId: 'new-run' }))
  })

  it('keeps the original Thread controls when the embedded report has an unrepresentable occurrence', async () => {
    const { pendingCompletion: _pending, ...record } = held(Number.MAX_SAFE_INTEGER - 1000)
    const schedule = parseScheduleRecord({ ...record, lastOutcome: 'sent', status: 'paused' })
    const report = vi.spyOn(api.schedule, 'readResult').mockRejectedValue(Error('Occurrence unavailable'))
    const open = vi.fn()
    await dom.render(<ol><ScheduleArrangementRow schedule={schedule} timezone="UTC" now={at}
      onOpenDiscussion={open} onReceipt={vi.fn()} /></ol>)
    expect(report).not.toHaveBeenCalled()
    const details = await expand()
    const result = details.querySelector('[aria-label="Schedule business result"]')!
    expect(result.textContent).toContain('Time unavailable')
    expect(result.textContent).toContain('Occurrence unavailable')
    expect(report).toHaveBeenCalledExactlyOnceWith({ scheduleId, occurrenceAt: schedule.lastOccurrenceAt,
      inputOperationId: schedule.lastMotePublication!.messageId })
    await clickText('Open original Thread')
    expect(open).toHaveBeenCalledExactlyOnceWith(schedule)
  })

  it('checks only the stopped occurrence and keeps input acceptance separate from the turn and report', async () => {
    const schedule = held()
    vi.mocked(api.schedule.list).mockResolvedValue({ schedules: [schedule], executionScope: 'connected-host' })
    const history = vi.spyOn(api.schedule, 'history').mockResolvedValueOnce(page(entry)).mockRejectedValueOnce(Error('History offline'))
    const report = vi.spyOn(api.schedule, 'readResult').mockResolvedValue({ record: null })
    const resume = vi.spyOn(api.schedule, 'resume')
    await dom.render(<CalendarScheduleControl mote={{ target: mote, title: 'My Mote' }} />)
    const details = await expand()
    expect(history).not.toHaveBeenCalled()
    expect(api.schedule.inspect).not.toHaveBeenCalled()
    expect(report).not.toHaveBeenCalled()
    expect(details.textContent).toContain(operation(at))
    expect(details.textContent).not.toContain('previous-thread')
    await clickText('Check original occurrence')
    expect(api.schedule.inspect).toHaveBeenCalledExactlyOnceWith({ operationId: operation(at) })
    expect(history).toHaveBeenCalledExactlyOnceWith({ scheduleId, from: at, to: at + 1, limit: 1 })
    expect(report).toHaveBeenCalledExactlyOnceWith({ scheduleId, occurrenceAt: at, inputOperationId: entry.operationId })
    expect(details.textContent).toContain('Arrangement stopped')
    for (const fact of [entry.operationId, 'exact-thread', 'exact-session', 'exact-run', 'Input accepted', 'Agent turn unconfirmed'])
      expect(details.textContent).toContain(fact)
    expect(details.textContent).not.toContain('Agent turn completed')
    expect(details.textContent).toContain('No result has been saved')
    await clickText('Check again')
    expect(report).toHaveBeenCalledTimes(2)
    expect(history).toHaveBeenCalledOnce()
    await clickText('Check original occurrence')
    expect(details.textContent).toContain('History offline')
    expect(details.textContent).toContain('exact-thread')
    expect(resume).not.toHaveBeenCalled()
  })

  it('rejects missing and mismatched receipts and opens only the verified occurrence Session', async () => {
    const schedule = held(), open = vi.fn()
    const history = vi.spyOn(api.schedule, 'history').mockResolvedValueOnce(page())
      .mockResolvedValueOnce(page({ ...entry, operationId: input(at - 60_000), threadId: 'wrong-thread' }))
      .mockResolvedValueOnce(page({ ...entry, occurrenceAt: at + 1, threadId: 'wrong-thread' }))
      .mockResolvedValueOnce(page({ ...entry, nativeResult: { state: 'completed', observedAt: at + 700 } }))
      .mockResolvedValueOnce({ ...page(entry), coverage: 'unconfirmed' })
    const report = vi.spyOn(api.schedule, 'readResult').mockResolvedValue({ record: null })
    await dom.render(<ol><ScheduleArrangementRow schedule={schedule} timezone="UTC" now={at} calendarSummary
      onReceipt={vi.fn()} onOpenDiscussion={open} /></ol>)
    const details = await expand()
    for (let attempt = 0; attempt < 3; attempt++) {
      await clickText('Check original occurrence')
      expect(details.textContent).not.toMatch(/wrong-thread|previous-thread|Open original Thread|Input accepted/)
      expect(details.textContent).toContain(operation(at))
      expect(report).not.toHaveBeenCalled()
    }
    await clickText('Check original occurrence')
    expect(details.textContent).toContain('Agent turn completed')
    await clickText('Check original occurrence')
    expect(details.textContent).toContain('Some history is unavailable')
    expect(details.textContent).toContain('Agent turn completed')
    await clickText('Open original Thread')
    expect(open).toHaveBeenCalledExactlyOnceWith(schedule, expect.objectContaining({ agentSessionId: 'exact-session' }))
    expect(history).toHaveBeenCalledTimes(5)
  })

  it('does not substitute the next due time for the retained operation', async () => {
    const history = vi.spyOn(api.schedule, 'history')
    const schedule = { ...held(), nextCheckAt: at + 60_000 }
    await dom.render(<ol><ScheduleArrangementRow schedule={schedule} timezone="UTC" now={at} onReceipt={vi.fn()} /></ol>)
    const details = await expand()
    await clickText('Check original occurrence')
    expect(details.textContent).toContain(operation(at))
    expect(details.textContent).toContain('Check the original arrangement')
    expect(history).not.toHaveBeenCalled()
  })

  it('opens the original Calendar Thread when the operation has left the current schedule snapshot', async () => {
    seedMoteWorkface()
    const path = defaultAgent.workspacePath
    const topic = { ...moteTopics[0]!, physicalDirectoryPath: path, identityDirectoryPath: path, confirmedDirectoryPaths: [path] }
    const original = held()
    const record = { ...original, workspacePath: path, lastMotePublication: { ...original.lastMotePublication!,
      agentSessionId: neighborAgent.control.agentSessionId, runId: neighborAgent.control.run.runId } }
    vi.spyOn(api.automation, 'call').mockResolvedValue({ events: [], next: null, buckets: [] })
    vi.mocked(api.schedule.list).mockResolvedValue({ schedules: [record], executionScope: 'connected-host' })
    vi.mocked(api.schedule.inspect).mockResolvedValue({ schedule: null, executionScope: 'connected-host' })
    vi.spyOn(api.schedule, 'readResult').mockResolvedValue({ record: null })
    const history = vi.spyOn(api.schedule, 'history').mockImplementation(async query => query.bucketStarts
      ? { scheduleId, from: query.from, to: query.to, executionScope: 'connected-host', coverage: 'recorded-inputs', entries: [], buckets: [], nextCursor: null }
      : page({ ...entry, agentSessionId: defaultAgent.control.agentSessionId, runId: defaultAgent.control.run.runId }))
    const open = vi.fn(() => true)
    await dom.render(<MoteCalendar scope={{ workspace: scratchWorkspace, topic, rootPath: path }} reference={null} active onSelectDiscussion={open} />)
    await clickText('Upcoming')
    await dom.click('.mote-calendar__ended input')
    await expand()
    await clickText('Check original occurrence')
    expect(api.schedule.inspect).toHaveBeenCalledWith({ operationId: operation(at) })
    expect(history).toHaveBeenLastCalledWith({ scheduleId, from: at, to: at + 1, limit: 1 })
    await clickText('Open original Thread')
    expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tabId: defaultTab.id, regionId: 'default-region' }))
  })

  it('discards a late receipt after the same arrangement selects another occurrence', async () => {
    const next = at + 60_000
    let release!: (page: ScheduleHistoryPage) => void
    vi.spyOn(api.schedule, 'history').mockImplementationOnce(() => new Promise(resolve => { release = resolve })).mockResolvedValueOnce({
      ...page({ ...entry, occurrenceAt: next, operationId: input(next), threadId: 'next-thread',
        agentSessionId: 'next-session', runId: 'next-run', delivery: 'terminal-confirmed', nativeResult: { state: 'unsupported' } }),
      from: next, to: next + 1 })
    const report = vi.spyOn(api.schedule, 'readResult').mockResolvedValue({ record: null })
    const show = (time: number) => dom.render(<ol><ScheduleArrangementRow schedule={held(time)} timezone="UTC"
      now={time} calendarSummary onReceipt={vi.fn()} /></ol>)
    await show(at)
    await expand()
    await clickText('Check original occurrence')
    await show(next)
    vi.mocked(api.schedule.inspect).mockResolvedValue({ schedule: held(next), executionScope: 'connected-host' })
    await clickText('Check original occurrence')
    await act(async () => release(page(entry)))
    expect(dom.container.textContent).toContain(operation(next))
    expect(dom.container.textContent).toContain('next-thread')
    expect(dom.container.textContent).toContain('Sent to terminal')
    expect(dom.container.textContent).not.toMatch(/exact-thread|previous-thread|Input accepted/)
    expect(report).toHaveBeenCalledExactlyOnceWith({ scheduleId, occurrenceAt: next, inputOperationId: input(next) })
  })
})

describe('original calendar control', () => {
  it('lists all arrangements directly for the exact Agent', async () => {
    await mount()
    expect(dom.container.textContent).not.toContain('Personal calendar')
    vi.mocked(api.schedule.list).mockResolvedValue({
      schedules: [saved({ loopId: 'personal', createdByAgent: { hostId: target.hostId, agentSessionId: target.agentSessionId } }), saved({ loopId: 'manually-added' })],
      executionScope: 'connected-host'
    })
    await refreshVisible()
    await vi.waitFor(() => expect(dom.container.querySelector('[data-schedule-id="personal"]')).toBeTruthy())
    expect(dom.container.querySelector('[data-schedule-id="manually-added"]')).toBeTruthy()
    expect(dom.container.querySelector('[data-schedule-state]')?.getAttribute('data-schedule-state')).toBe('active')
    expect(dom.container.textContent).not.toContain('Personal calendar')
  })

  it('keeps an original scheduled message save visible after Back and retries only the original request', async () => {
    const create = vi.spyOn(api.schedule, 'create').mockRejectedValueOnce(new Error('The save reply was lost'))
    const inspect = vi.spyOn(api.schedule, 'inspect').mockResolvedValue({ schedule: null, executionScope: 'connected-host' })
    await dom.render(<CalendarScheduleControl target={target} unified />)
    const overview = dom.container.querySelector<HTMLElement>('[data-automation-view="overview"]')!
    await clickText('New automation')
    await edit('[aria-label="Repeat interval in minutes"]', '20')
    await edit('[aria-label="Arranged message"]', 'Keep the original scheduled message')
    await clickText('Review arrangement')
    expect(create).not.toHaveBeenCalled()
    await clickText('Create and enable')
    expect(create).toHaveBeenCalledTimes(1)
    const original = create.mock.calls[0]![0]
    expect(original).toMatchObject({ target, prompt: 'Keep the original scheduled message', everyMs: 1_200_000 })

    await dom.click('[aria-label="Back to automations"]')
    expect(overview.hidden).toBe(false)
    expect(overview.textContent).toContain('Scheduled message save unconfirmed')
    expect(overview.textContent).not.toContain('Schedule a message for this Agent')
    await refreshVisible()
    expect(overview.textContent).toContain('Scheduled message save unconfirmed')
    await clickText('Review original request')
    const editor = dom.container.querySelector<HTMLElement>('[data-automation-view="editor"]')!
    expect(editor.querySelector('h3')?.textContent).toBe('Original request')
    expect(editor.querySelector('.calendar-schedules__original')?.textContent).toContain(original.prompt)
    expect(editor.querySelector('.calendar-schedules__original')?.textContent).toContain('Every 20 minutes')
    expect(editor.querySelector<HTMLFormElement>('.calendar-schedules__form')?.hidden).toBe(true)
    await clickText('Check original operation')
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ operationId: original.operationId })
    expect(create).toHaveBeenCalledTimes(1)

    const { calendar: _calendar, ...arrangement } = saved()
    create.mockResolvedValueOnce(receipt({ ...arrangement, everyMs: 1_200_000, intervalMs: 1000,
      prompt: original.prompt, creationOperationId: original.operationId }))
    await clickText('Retry original operation')
    expect(create).toHaveBeenNthCalledWith(2, original)
    expect(editor.querySelector('.schedule-create__confirmation')?.textContent).toBe('Arrangement saved.')
    expect(editor.querySelector<HTMLFormElement>('.calendar-schedules__form')?.hidden).toBe(true)
    await dom.click('[aria-label="Back to automations"]')
    expect(overview.textContent).not.toContain('Scheduled message save unconfirmed')
    expect(overview.querySelector('[data-schedule-id="saved-calendar"]')?.textContent).toContain(original.prompt)
    expect(dom.draft()).toBe('Keep my draft')
  })

  it('exposes the complete single-line prompt in compact arrangement details', async () => {
    const prompt = 'Keep this original full message readable. '.repeat(18) + 'The final instruction remains available.'
    vi.mocked(api.schedule.list).mockResolvedValue({ schedules: [saved({ prompt })], executionScope: 'connected-host' })
    await dom.render(<CalendarScheduleControl target={target} unified />)
    await vi.waitFor(() => expect(dom.container.querySelector('[data-schedule-id="saved-calendar"]')).not.toBeNull())
    const row = dom.container.querySelector<HTMLElement>('[data-schedule-id="saved-calendar"]')!
    const details = row.querySelector<HTMLDetailsElement>('.schedule-arrangement__details')!
    await act(async () => { details.querySelector<HTMLElement>('summary')!.click() })
    expect(details.open).toBe(true)
    expect(details.querySelector('.calendar-schedules__context')!.textContent).toBe(prompt)
    expect(row.querySelector('.schedule-arrangement__message')!.textContent).toBe(prompt)
    expect(row.closest('[hidden]')).toBeNull()
  })

  it('keeps one schedule draft while the isolated editor exposes repeat, calendar and countdown timing', async () => {
    const create = vi.spyOn(api.schedule, 'create')
    await dom.render(<CalendarScheduleControl target={target} unified />)
    const overview = dom.container.querySelector<HTMLElement>('[data-automation-view="overview"]')!
    const editor = dom.container.querySelector<HTMLElement>('[data-automation-view="editor"]')!
    const entry = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'New automation')!
    expect(overview.hidden).toBe(false); expect(editor.hidden).toBe(true)
    await act(async () => entry.click())
    const message = editor.querySelector<HTMLTextAreaElement>('[aria-label="Arranged message"]')!
    expect(message.closest('[hidden]')).toBeNull()
    expect(overview.hidden).toBe(true); expect(editor.hidden).toBe(false)
    await edit('[aria-label="Arranged message"]', 'Keep this same timing draft')
    const choices = [...editor.querySelectorAll<HTMLInputElement>('[aria-label="Arrangement timing"] input[type="radio"]')]
    expect(choices.map(choice => choice.value)).toEqual(['everyMs', 'calendar', 'afterMs'])
    expect(choices.filter(choice => choice.checked).map(choice => choice.value)).toEqual(['everyMs'])
    await dom.click('[aria-label="Arrangement timing"] input[value="calendar"]')
    expect(editor.querySelector('[aria-label="Arrangement local time"]')!.closest('[hidden]')).toBeNull()
    expect(editor.querySelector('[aria-label="Repeat interval in minutes"]')).toBeNull()
    await dom.click('[aria-label="Arrangement timing"] input[value="afterMs"]')
    expect(editor.querySelector('[aria-label="Countdown duration"]')!.closest('[hidden]')).toBeNull()
    await dom.click('[aria-label="Arrangement timing"] input[value="everyMs"]')
    expect(editor.querySelector('[aria-label="Repeat interval in minutes"]')!.closest('[hidden]')).toBeNull()
    expect(editor.querySelector('[aria-label="Arranged message"]')).toBe(message)
    expect(message.value).toBe('Keep this same timing draft')
    await dom.click('[aria-label="Back to automations"]')
    expect(overview.hidden).toBe(false); expect(editor.hidden).toBe(true)
    await vi.waitFor(() => expect(document.activeElement).toBe(entry))
    await act(async () => entry.click())
    expect(editor.querySelector('[aria-label="Arranged message"]')).toBe(message)
    expect(message.value).toBe('Keep this same timing draft')
    expect(create).not.toHaveBeenCalled(); expect(api.schedule.list).toHaveBeenCalledTimes(1)
    expect(dom.draft()).toBe('Keep my draft')
  })

  it.each([1, 32])('keeps %i hidden forms without starting schedule readers or repeated timezone work', async count => {
    const timezone = vi.spyOn(automationPreferences, 'automationCalendarTimezone')
    const targets = Array.from({ length: count }, (_, index) => ({ ...target, agentSessionId: `retained-arrangement-${index}` }))
    const status = vi.fn()
    const render = () => dom.render(<>{targets.map(exact => <CalendarScheduleControl key={exact.agentSessionId}
      target={exact} presented={false} onStatusChange={status} />)}</>)
    await render()
    expect(dom.container.querySelectorAll('[data-schedule-state="checking"]')).toHaveLength(count)
    expect(api.schedule.list).not.toHaveBeenCalled()
    expect(dom.container.querySelectorAll('textarea')).toHaveLength(count)
    const input = dom.container.querySelector('textarea')
    timezone.mockClear()
    for (let index = 0; index < 10; index++) await render()
    expect(timezone).not.toHaveBeenCalled()
    expect(status).toHaveBeenLastCalledWith('checking')
    expect(dom.container.querySelector('textarea')).toBe(input)
    expect(timezone).not.toHaveBeenCalled()
    expect(dom.draft()).toBe('Keep my draft')
  })
  it('resolves current display timezone once for actual saved rows and keeps the original form on reveal', async () => {
    vi.mocked(api.schedule.list).mockResolvedValue({ schedules: [saved(), saved({ loopId: 'second-arrangement' })], executionScope: 'connected-host' })
    const timezone = vi.spyOn(automationPreferences, 'automationCalendarTimezone'), status = vi.fn()
    await dom.render(<CalendarScheduleControl target={target} presented={false} onStatusChange={status} />)
    expect(api.schedule.list).not.toHaveBeenCalled()
    const input = dom.container.querySelector('textarea')
    await act(async () => useAppStore.setState({ config: { ...useAppStore.getState().config!, automation: { calendarTimezone: 'Asia/Tokyo' } } }))
    timezone.mockClear()
    await dom.render(<CalendarScheduleControl target={target} onStatusChange={status} />)
    expect(dom.container.querySelectorAll('[data-schedule-id]')).toHaveLength(2)
    expect(timezone.mock.calls.length).toBeGreaterThan(0)
    expect(timezone.mock.calls.every(([value]) => value.calendarTimezone === 'Asia/Tokyo')).toBe(true)
    // The original presentation clock refreshes on reveal; measure one subsequent render.
    timezone.mockClear()
    await dom.render(<CalendarScheduleControl target={target} onStatusChange={status} />)
    expect(timezone).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ calendarTimezone: 'Asia/Tokyo' }))
    const expectedDate = new Intl.DateTimeFormat(undefined, { timeZone: 'Asia/Tokyo', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(saved().nextCheckAt)
    expect([...dom.container.querySelectorAll('.schedule-arrangement__when time')].map(time => time.textContent)).toEqual([expectedDate, expectedDate])
    expect(dom.container.querySelector('textarea')).toBe(input)
    timezone.mockClear()
    await dom.render(<CalendarScheduleControl target={target} presented={false} onStatusChange={status} />)
    expect(timezone).not.toHaveBeenCalled()
    expect(dom.container.querySelectorAll('[data-schedule-id]')).toHaveLength(0)
  })
  it.each([false, true])('replaces loading with a retryable read failure and preserves input and original arrangements (retained: %s)', async retained => {
    let reject!: (error: Error) => void
    if (retained) await mount(saved())
    vi.mocked(api.schedule.list).mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
    const create = vi.spyOn(api.schedule, 'create')
    await dom.render(<CalendarScheduleControl target={target} />)
    if (retained) await refreshVisible()
    else expect(dom.container.textContent).toContain('Reading arrangements…')
    await openForm(); await edit('textarea', 'Keep this unsaved arrangement')
    const input = dom.container.querySelector<HTMLTextAreaElement>('textarea')!
    await act(async () => reject(new Error('Calendar source unavailable')))
    expect(dom.container.querySelector('[role="status"]')!.textContent).toContain('Calendar source unavailable')
    expect([...dom.container.querySelectorAll('button')].some(button => button.textContent === 'Retry arrangements')).toBe(true)
    expect(dom.container.textContent).not.toContain('Reading arrangements…')
    expect(dom.container.textContent).not.toContain('No saved arrangements for this Agent.')
    expect(dom.container.querySelectorAll('[data-schedule-id]')).toHaveLength(retained ? 1 : 0)
    if (retained) expect(dom.container.querySelector('[data-schedule-id] .calendar-schedules__context')!.textContent).toBe(saved().prompt)
    expect(input.disabled).toBe(false); expect(input.value).toBe('Keep this unsaved arrangement')
    expect(dom.draft()).toBe('Keep my draft')
    vi.mocked(api.schedule.list).mockResolvedValue({ schedules: [saved({ revision: 2, status: 'paused' })], executionScope: 'connected-host' })
    await clickText('Retry arrangements')
    expect(api.schedule.list).toHaveBeenCalledTimes(retained ? 3 : 2)
    expect(dom.container.querySelector('[data-schedule-state]')!.getAttribute('data-schedule-state')).toBe('paused')
    expect(dom.container.querySelector('.calendar-schedules__heading')!.textContent).toContain('1 saved')
    expect(dom.container.textContent).not.toContain('Calendar source unavailable')
    expect(dom.container.textContent).not.toContain('Reading arrangements…')
    expect(dom.container.querySelector('textarea')).toBe(input)
    expect(input.disabled).toBe(false); expect(input.value).toBe('Keep this unsaved arrangement')
    expect(dom.container.querySelector('[data-schedule-id] .calendar-schedules__context')!.textContent).toBe(saved().prompt)
    expect(create).not.toHaveBeenCalled(); expect(dom.draft()).toBe('Keep my draft')
  })
  it('folding preserves a draft while a confirmed creation gives the next form current defaults', async () => {
    useAppStore.setState({ config: { ...useAppStore.getState().config!, automation: { calendarTimezone: 'Europe/Berlin', checkInDailyBudget: 2 } } })
    await mount(); await openForm(); await edit('textarea', 'Keep this draft'); await edit('[aria-label="Arrangement time zone"]', 'America/New_York')
    await act(async () => { const details = dom.container.querySelector<HTMLDetailsElement>('.calendar-schedules > details')!; details.open = false; details.dispatchEvent(new Event('toggle')) })
    await act(async () => useAppStore.setState({ config: { ...useAppStore.getState().config!, automation: { calendarTimezone: 'Asia/Tokyo', checkInDailyBudget: 3 } } }))
    await openForm()
    expect(dom.container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Keep this draft')
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Arrangement time zone"]')!.value).toBe('America/New_York')
    vi.spyOn(api.schedule, 'create').mockImplementation(async params => creationReceipt(params))
    await clickText('Save arrangement'); expect(dom.container.querySelector<HTMLDetailsElement>('.schedule-create')!.open).toBe(false)
    await openForm()
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Arrangement time zone"]')!.value).toBe('Asia/Tokyo')
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Enable quiet follow-up"]')!.checked).toBe(false)
    await dom.click('[aria-label="Enable quiet follow-up"]'); expect(dom.container.textContent).toContain('3 attempts per local day')
    expect(dom.container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('')
  })
  it('freezes saved timezone and quiet defaults for a new original creation while preserving explicit message and pending operation', async () => {
    useAppStore.setState({ config: { ...useAppStore.getState().config!, automation: { calendarTimezone: 'Europe/Berlin', progressPrompt: 'Must not replace a sourced message',
      checkInQuietStart: new Date(_batchFixtureEpoch(0, 23 * 60 * 60 + 15 * 60)).toISOString().slice(11, 16), checkInQuietEnd: new Date(_batchFixtureEpoch(0, 7 * 60 * 60 + 45 * 60)).toISOString().slice(11, 16), checkInSilenceMs: 7200000, checkInMinIntervalMs: 10800000, checkInDailyBudget: 2 } } })
    await dom.render(<CalendarScheduleControl target={target} initialMessage="Original sourced topic" initialMessageContext="Original frozen context" />)
    await vi.waitFor(() => expect(dom.container.querySelector('form')).not.toBeNull())
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Arrangement time zone"]')!.value).toBe('Europe/Berlin')
    expect(dom.container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Original sourced topic')
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Enable quiet follow-up"]')!.checked).toBe(false)
    const create = vi.spyOn(api.schedule, 'create').mockRejectedValue(new Error('Original result is unknown'))
    await dom.click('[aria-label="Enable quiet follow-up"]')
    await act(async () => useAppStore.setState({ config: { ...useAppStore.getState().config!, automation: { calendarTimezone: 'Asia/Tokyo', checkInDailyBudget: 3 } } }))
    await dom.render(<CalendarScheduleControl target={{ ...target }} initialMessage="Later seed" initialMessageContext="Later context" />)
    await clickText('Save arrangement')
    const original = create.mock.calls[0]![0]
    expect(original).toMatchObject({ target, calendar: { timezone: 'Europe/Berlin' }, prompt: 'Original sourced topic\n\nOriginal frozen context',
      checkIn: { silenceMs: 7200000, minIntervalMs: 10800000, dailyBudget: 2, quiet: { start: new Date(_batchFixtureEpoch(0, 23 * 60 * 60 + 15 * 60)).toISOString().slice(11, 16), end: new Date(_batchFixtureEpoch(0, 7 * 60 * 60 + 45 * 60)).toISOString().slice(11, 16) } } })
    await clickText('Retry original operation')
    expect(create.mock.calls[1]![0]).toEqual(original)
    expect(dom.draft()).toBe('Keep my draft')
  })
  it('new exact targets initialize current defaults while same-target edited forms keep their own values', async () => {
    useAppStore.setState({ config: { ...useAppStore.getState().config!, automation: { calendarTimezone: 'Europe/Berlin' } } })
    await mount(); await openForm(); await edit('[aria-label="Arrangement time zone"]', 'America/New_York'); await edit('textarea', 'An edited original draft')
    await act(async () => useAppStore.setState({ config: { ...useAppStore.getState().config!, automation: { calendarTimezone: 'Asia/Tokyo' } } }))
    await dom.render(<CalendarScheduleControl target={{ ...target }} />)
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Arrangement time zone"]')!.value).toBe('America/New_York')
    expect(dom.container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('An edited original draft')
    await dom.render(<CalendarScheduleControl target={{ ...target, agentSessionId: 'another-exact-agent' }} />); await openForm()
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Arrangement time zone"]')!.value).toBe('Asia/Tokyo')
    expect(dom.container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('')
  })
  it('starts a one-time date on the local civil day across a UTC day boundary', async () => {
    vi.stubEnv('TZ', 'Asia/Shanghai'); vi.useFakeTimers(); vi.setSystemTime(new Date(_hygiene_fixtureIso(24165000000, "minute")))
    try {
      await mount(); await openForm(); await edit('[aria-label="Arrangement repeat"]', 'once')
      expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Arrangement date"]')!.value).toBe(_hygiene_fixtureCivil(10, 8))
    } finally { vi.useRealTimers(); vi.unstubAllEnvs() }
  })
  it('consumes the exact control identity for both calendar and interval rather than its display id', async () => {
    const session = { ...composerSession('display-region'), control: { ...composerSession().control, agentSessionId: target.agentSessionId } }
    const interval = vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
    await dom.render(<ContinuousProgressControl session={session} />)
    expect(api.schedule.list).toHaveBeenCalledExactlyOnceWith({ target })
    expect(interval).toHaveBeenCalledExactlyOnceWith(target)
  })
  it('shows full saved message, civil due and actual status and uses the original three mutations', async () => {
    await mount(saved())
    expect(dom.container.querySelector('.calendar-schedules__context')!.textContent).toBe(saved().prompt)
    expect(dom.container.textContent).toContain('America/New_York')
    expect(dom.container.querySelector('time')!.dateTime).toBe(new Date(saved().nextCheckAt).toISOString())
    expect(dom.container.textContent).not.toContain('Check now')
    const pause = vi.spyOn(api.schedule, 'pause').mockImplementation(async params => receipt(saved({ revision: 2, status: 'paused', lastMutation: { operationId: params.operationId, expectedRevision: params.expectedRevision, action: 'pause' } })))
    const resume = vi.spyOn(api.schedule, 'resume').mockImplementation(async params => receipt(saved({ revision: 3, lastMutation: { operationId: params.operationId, expectedRevision: params.expectedRevision, action: 'resume' } })))
    const cancel = vi.spyOn(api.schedule, 'cancel').mockImplementation(async params => receipt(saved({ revision: 4, status: 'stopped', lastMutation: { operationId: params.operationId, expectedRevision: params.expectedRevision, action: 'cancel' } })))
    await clickText('Pause arrangement'); await clickText('Resume arrangement'); await clickText('Cancel arrangement')
    expect([pause, resume, cancel].map(call => call.mock.calls[0]![0])).toEqual([1, 2, 3].map(expectedRevision => ({ scheduleId: 'saved-calendar', expectedRevision, operationId: expect.any(String) })))
    expect(dom.container.textContent).toContain('Ended')
    expect([...dom.container.querySelectorAll('button')].some(button => button.textContent === 'Resume arrangement')).toBe(false)
  })
  it.each(['once', 'daily', 'weekly', 'monthly', 'yearly'] as const)('saves %s with explicit civil policies through the real typed create API', async kind => {
    await mount(); await openForm()
    const create = vi.spyOn(api.schedule, 'create').mockImplementation(async params => creationReceipt(params))
    await edit('[aria-label="Arrangement repeat"]', kind)
    await edit('[aria-label="Arrangement time zone"]', 'Europe/Berlin')
    await edit('[aria-label="Arrangement local time"]', _hygiene_fixtureClock(8, 30))
    await edit('textarea', 'Keep my exact original instruction.\nSecond line.')
    if (kind === 'once') await edit('[aria-label="Arrangement date"]', _hygiene_fixtureCivil(2, 14, 1))
    if (kind === 'weekly') await edit('[aria-label="Arrangement weekday"]', '5')
    if (kind === 'monthly' || kind === 'yearly') await edit('[aria-label="Arrangement day"]', '31')
    if (kind === 'yearly') await edit('[aria-label="Arrangement month"]', '2')
    await clickText('Save arrangement')
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0]![0]).toEqual({ target, prompt: 'Keep my exact original instruction.\nSecond line.', operationId: expect.any(String), calendar: { kind, timezone: 'Europe/Berlin', time: _hygiene_fixtureClock(8, 30), policies: calendar.policies, ...(kind === 'once' ? { date: _hygiene_fixtureCivil(2, 14, 1) } : {}), ...(kind === 'weekly' ? { weekday: 5 } : {}), ...(kind === 'monthly' || kind === 'yearly' ? { day: 31 } : {}), ...(kind === 'yearly' ? { month: 2 } : {}) } })
    expect(dom.container.querySelector<HTMLDetailsElement>('.schedule-create')!.open).toBe(false)
  })
  it('retains an uncertain creation and retries the same original operation without a second intent', async () => {
    await mount(); await openForm(); await edit('textarea', 'Original unsent instruction')
    const create = vi.spyOn(api.schedule, 'create').mockRejectedValueOnce(new Error('Receipt unavailable')).mockImplementation(async params => creationReceipt(params))
    await clickText('Save arrangement')
    const original = create.mock.calls[0]![0]
    expect(dom.container.querySelector('textarea')!.value).toBe('Original unsent instruction')
    expect(dom.container.querySelector('textarea')!.disabled).toBe(true)
    expect(dom.container.textContent).toContain('Manual messages remain available.')
    await clickText('Retry original operation')
    expect(create.mock.calls.map(call => call[0])).toEqual([original, original])
    expect(dom.draft()).toBe('Keep my draft')
  })
  it('keeps the same creation when the connected Host has not found its operation', async () => {
    await mount(); await openForm(); await edit('textarea', 'Original unsent request')
    const create = vi.spyOn(api.schedule, 'create').mockRejectedValueOnce(new Error('Receipt unavailable')).mockImplementation(async params => creationReceipt(params))
    vi.spyOn(api.schedule, 'inspect').mockResolvedValue({ schedule: null, executionScope: 'connected-host' })
    await clickText('Save arrangement'); await clickText('Check original operation')
    expect(dom.container.querySelector('textarea')!.value).toBe('Original unsent request')
    expect(dom.container.textContent).toContain('retry uses the same request')
    expect([...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Retry original operation')).toBeDefined()
    await clickText('Retry original operation')
    expect(create.mock.calls.map(call => call[0])).toEqual([create.mock.calls[0]![0], create.mock.calls[0]![0]])
    expect(dom.draft()).toBe('Keep my draft')
  })
  it('does not confirm a creation with the same operation but a different saved message', async () => {
    await mount(); await openForm(); await edit('textarea', 'My original idea direction')
    const create = vi.spyOn(api.schedule, 'create').mockRejectedValue(new Error('Receipt unavailable'))
    vi.spyOn(api.schedule, 'inspect').mockImplementation(async params => {
      const operationId = create.mock.calls[0]![0].operationId
      expect(params.operationId).toBe(operationId)
      return receipt(saved({ prompt: 'Another saved instruction', creationOperationId: operationId }))
    })
    await clickText('Save arrangement'); await clickText('Check original operation')
    expect(dom.container.querySelector('textarea')).not.toBeNull()
    expect(dom.container.querySelector('textarea')!.value).toBe('My original idea direction')
    expect(dom.container.textContent).toContain('original operation is still unconfirmed')
    await clickText('Retry original operation')
    expect(create.mock.calls[1]![0]).toEqual(create.mock.calls[0]![0])
  })
  it('quiet follow-up controls require explicit opt-in and preserve the editable original topic', async () => {
    await mount(); await openForm()
    const create = vi.spyOn(api.schedule, 'create').mockImplementation(async params => creationReceipt(params))
    const checkbox = dom.container.querySelector<HTMLInputElement>('[aria-label="Enable quiet follow-up"]')!
    expect(checkbox.checked).toBe(false)
    expect(api.schedule.create).not.toHaveBeenCalled()
    await dom.click('[aria-label="Enable quiet follow-up"]'); await edit('textarea', 'Ask about my confirmed design decision')
    expect(dom.container.textContent).toContain('at least 18h silence')
    await clickText('Save arrangement')
    expect(create.mock.calls[0]![0]).toMatchObject({ prompt: 'Ask about my confirmed design decision', checkIn: DEFAULT_AGENT_SCHEDULE_CHECK_IN })
    expect(dom.draft()).toBe('Keep my draft')
  })
  it('quiet follow-up controls distinguish accepted, unconfirmed and skipped attempts using the saved policy', async () => {
    const checkInState = { budgetDate: _hygiene_fixtureCivil(10, 7), budgetUsed: 1, unanswered: { humanId: 'real-human', humanCreatedAt: _batchFixtureEpoch(0, 0, 1), claimAt: _batchFixtureEpoch(0, 0, 2) } }
    await mount(saved({ checkIn: DEFAULT_AGENT_SCHEDULE_CHECK_IN, checkInState, lastOutcome: 'unknown', status: 'paused' }))
    expect(dom.container.textContent).toContain('Previous follow-up is unconfirmed')
    expect(dom.container.textContent).not.toContain('Waiting for your next confirmed reply')
    await dom.render(<CalendarScheduleControl target={{ ...target }} />)
    expect(api.schedule.list).toHaveBeenCalledTimes(1)
    vi.mocked(api.schedule.list).mockResolvedValue({ schedules: [saved({ checkIn: DEFAULT_AGENT_SCHEDULE_CHECK_IN, checkInState, lastOutcome: 'sent', revision: 2 })], executionScope: 'connected-host' })
    await refreshVisible()
    await vi.waitFor(() => expect(dom.container.textContent).toContain('Waiting for your next confirmed reply'))
    vi.mocked(api.schedule.list).mockResolvedValue({ schedules: [saved({ checkIn: DEFAULT_AGENT_SCHEDULE_CHECK_IN, checkInState: { budgetDate: _hygiene_fixtureCivil(10, 7), budgetUsed: 1 }, lastOutcome: 'skipped', lastDecision: 'No new question was delivered', revision: 3 })], executionScope: 'connected-host' })
    await refreshVisible()
    await vi.waitFor(() => expect(dom.container.textContent).toContain('No new question was delivered'))
    expect(dom.container.textContent).not.toContain('Waiting for your next confirmed reply')
  })
  it('quiet follow-up controls preserve a known paused arrangement and the new topic until its original cancellation', async () => {
    await mount(saved({ checkIn: DEFAULT_AGENT_SCHEDULE_CHECK_IN, status: 'paused' })); await openForm()
    const create = vi.spyOn(api.schedule, 'create').mockImplementation(async params => creationReceipt(params, 'next-follow-up'))
    const cancel = vi.spyOn(api.schedule, 'cancel').mockImplementation(async params => receipt(saved({ status: 'stopped', checkIn: DEFAULT_AGENT_SCHEDULE_CHECK_IN, revision: 2, lastMutation: { operationId: params.operationId, expectedRevision: params.expectedRevision, action: 'cancel' } })))
    await dom.click('[aria-label="Enable quiet follow-up"]'); await edit('textarea', 'Keep this next topic until I decide')
    await clickText('Save arrangement')
    expect(create).not.toHaveBeenCalled()
    expect(dom.container.textContent).toContain('A quiet follow-up is already saved for this Agent')
    expect(dom.container.querySelector('[data-schedule-state]')!.getAttribute('data-schedule-state')).toBe('paused')
    expect(dom.container.querySelector('textarea')!.value).toBe('Keep this next topic until I decide')
    expect(dom.container.querySelector('textarea')!.disabled).toBe(false)
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Enable quiet follow-up"]')!.disabled).toBe(false)
    expect([...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Resume arrangement')!.disabled).toBe(false)
    await clickText('Cancel arrangement'); await clickText('Save arrangement')
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledExactlyOnceWith({ target, calendar: expect.any(Object), prompt: 'Keep this next topic until I decide', checkIn: DEFAULT_AGENT_SCHEDULE_CHECK_IN, operationId: expect.any(String) })
    expect(dom.draft()).toBe('Keep my draft')
  })
  it('does not let a late creation clear the new target or its later instruction', async () => {
    await mount(); await openForm(); await edit('textarea', 'Old target instruction')
    let finish!: (result: ReturnType<typeof receipt>) => void
    const create = vi.spyOn(api.schedule, 'create').mockImplementation(() => new Promise(resolve => { finish = resolve }))
    await clickText('Save arrangement')
    const next = { ...target, hostId: 'another-host', agentSessionId: 'new-native-agent' }
    await dom.render(<CalendarScheduleControl target={next} />); await openForm(); await edit('textarea', 'Later instruction for the new target')
    await act(async () => { finish(receipt(saved())) })
    expect(create).toHaveBeenCalledTimes(1)
    expect(dom.container.querySelector('textarea')).not.toBeNull()
    expect(dom.container.querySelector('textarea')!.value).toBe('Later instruction for the new target')
    expect(dom.container.querySelectorAll('[data-schedule-id]')).toHaveLength(0)
    expect(api.schedule.list).toHaveBeenLastCalledWith({ target: next })
  })
  it('inspects the original operation after a missing receipt and displays its durable result', async () => {
    await mount(saved())
    const pause = vi.spyOn(api.schedule, 'pause').mockRejectedValue(new Error('Receipt unknown'))
    const inspect = vi.spyOn(api.schedule, 'inspect').mockImplementation(async params => receipt(saved({ status: 'paused', revision: 2, lastMutation: { operationId: params.operationId!, expectedRevision: 1, action: 'pause' } })))
    await clickText('Pause arrangement'); await clickText('Check original operation')
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ operationId: pause.mock.calls[0]![0].operationId })
    expect(dom.container.textContent).toContain('Paused')
    expect(dom.container.textContent).toContain('Retry original operation')
    expect(dom.container.textContent).toContain('save receipt is still unconfirmed')
  })
  it('keeps the original retry when inspection has only an attempted mutation rather than its confirmed state', async () => {
    await mount(saved({ status: 'paused' }))
    const resume = vi.spyOn(api.schedule, 'resume').mockRejectedValue(new Error('Core intent save unknown'))
    vi.spyOn(api.schedule, 'inspect').mockImplementation(async params => receipt(saved({ status: 'paused', revision: 2, lastMutation: { operationId: params.operationId!, expectedRevision: 1, action: 'resume' } })))
    await clickText('Resume arrangement'); await clickText('Check original operation')
    expect([...dom.container.querySelectorAll('button')].some(button => button.textContent === 'Retry original operation')).toBe(true)
    await clickText('Retry original operation')
    expect(resume.mock.calls[1]![0]).toEqual(resume.mock.calls[0]![0])
    expect(dom.container.textContent).toContain('Manual messages remain available.')
  })
  it('keeps a confirmed creation when the original empty list returns late', async () => {
    let finish!: (value: Awaited<ReturnType<typeof api.schedule.list>>) => void
    vi.mocked(api.schedule.list).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    await dom.render(<CalendarScheduleControl target={target} initialMessage="A confirmed new idea" />)
    const create = vi.spyOn(api.schedule, 'create').mockImplementation(async params => creationReceipt(params))
    await clickText('Save arrangement')
    expect(create).toHaveBeenCalledTimes(1)
    expect(dom.container.querySelectorAll('[data-schedule-id]')).toHaveLength(1)
    await act(async () => finish({ schedules: [], executionScope: 'connected-host' }))
    expect(dom.container.querySelectorAll('[data-schedule-id]')).toHaveLength(1)
    expect(dom.container.querySelector('.schedule-arrangement__message')!.textContent).toBe('A confirmed new idea')
    expect(dom.draft()).toBe('Keep my draft')
  })
  it('keeps a confirmed action when a list returns late and rejects a different target', async () => {
    await mount(saved())
    let finish!: (value: Awaited<ReturnType<typeof api.schedule.list>>) => void
    vi.mocked(api.schedule.list).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await refreshVisible()
    vi.spyOn(api.schedule, 'pause').mockImplementation(async params => receipt(saved({ revision: 2, status: 'paused', lastMutation: { operationId: params.operationId, expectedRevision: params.expectedRevision, action: 'pause' } })))
    await clickText('Pause arrangement')
    await act(async () => finish({ schedules: [saved()], executionScope: 'connected-host' }))
    expect(dom.container.querySelector('[data-schedule-state]')!.getAttribute('data-schedule-state')).toBe('paused')
    expect(dom.container.querySelectorAll('[data-schedule-id]')).toHaveLength(1)
    const resume = vi.spyOn(api.schedule, 'resume').mockResolvedValue(receipt(saved({ hostId: 'foreign', revision: 3 })))
    await clickText('Resume arrangement')
    expect(resume).toHaveBeenCalledTimes(1)
    expect(dom.container.textContent).toContain('Schedule mutation receipt does not match')
    expect(dom.container.querySelector('.calendar-schedules__context')!.textContent).toBe(saved().prompt)
  })
})
