// @vitest-environment happy-dom
import { act } from 'react'
import { DateTime } from 'luxon'
import { beforeEach, expect, it, vi } from 'vitest'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { deferred } from './helpers/deferred'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { agentScheduleTarget } from '../src/renderer/src/lib/schedule-draft'
import { AutomationOverview } from '../src/renderer/src/components/automation/AutomationOverview'
import AutomationWindow from '../src/renderer/src/components/automation/AutomationWindow'
import { CreateArrangement } from '../src/renderer/src/components/automation/CreateArrangement'
import { CalendarScheduleControl } from '../src/renderer/src/components/CalendarScheduleControl'

const dom = composerDOM()
const a = composerSession(), b = composerSession('other-agent')
const target = agentScheduleTarget(a)
const key = 'schedule-create:' + JSON.stringify(target)
const draft = () => useLauncherState.getState().drafts[key]?.schedule
const prompt = '[aria-label="Arranged message"]'
const title = '[aria-label="Arrangement title"]'
const picker = '[aria-label="Automation destination"]'
const submit = '.calendar-schedules__form button[type="submit"]'
const retry = '.calendar-schedules__actions button:last-child'
const message = 'Original first line\nLast line of the message.'
const element = <T extends HTMLElement = HTMLButtonElement,>(selector: string) => document.querySelector<T>(selector)!
const click = (selector: string) => act(async () => element(selector).click())
const input = () => element<HTMLTextAreaElement>(prompt)
const refusal = (code: string) => Object.assign(new Error('Original schedule refused.'), { code })
const inspectResult = (schedule: ContinuousProgressLoop) => ({ schedule, executionScope: 'connected-host' as const })
const receipt = (schedule: ContinuousProgressLoop) => ({ ...inspectResult(schedule), diskDurability: 'confirmed' as const })
type Request = Parameters<typeof api.schedule.create>[0]
function saved(request: Request) {
  return receipt({ ...request.target!, loopId: 'saved', status: 'active', creationOperationId: request.operationId,
    ...(request.displayTitle && { displayTitle: request.displayTitle }),
    prompt: request.prompt, nextCheckAt: Date.now() + 300000, revision: 1, futureIntentId: 'original-future',
    intervalMs: 1000, ...(request.calendar ? { calendar: request.calendar } :
      request.afterMs !== undefined ? { afterMs: request.afterMs } : { everyMs: request.everyMs! }) })
}
async function change(selector: string, value: string) {
  const field = element<HTMLTextAreaElement | HTMLSelectElement | HTMLInputElement>(selector)
  await act(async () => {
    const type = field instanceof HTMLSelectElement ? HTMLSelectElement : field instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement
    Object.getOwnPropertyDescriptor(type.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}
beforeEach(() => {
  useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  useAppStore.setState({ sessions: [a, b] })
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
})

it.each(['session', 'global', 'composer'])('reviews the full %s request and invalidates consent after editing', async entry => {
  const create = vi.spyOn(api.schedule, 'create').mockImplementation(async request => saved(request))
  if (entry === 'global') {
    await dom.render(<CreateArrangement onSaved={vi.fn()} />)
    await change(picker, JSON.stringify(target))
  } else {
    await dom.render(<AutomationWindow session={a} draft={entry === 'composer' ? message : undefined}
      opener={null} name={a.label} onClose={vi.fn()} />)
    if (entry === 'session') await click('.calendar-schedules__heading button')
  }
  if (entry !== 'composer') await change(prompt, message)
  await click(submit)
  expect(create).not.toHaveBeenCalled()
  expect(element('.automation-review').textContent).toContain(a.control.agentSessionId)
  expect(element('.automation-review').textContent).toContain(message)
  if (entry === 'composer') {
    expect(element('.automation-review').textContent).toContain('After 5 minutes')
    await click('[aria-label="Arrangement timing"] input[value="calendar"]')
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Arrangement repeat"]')?.value).toBe('once')
    await click('[aria-label="Arrangement timing"] input[value="everyMs"]')
  } else expect(element('.automation-review').textContent).toContain('Every 5 minutes')
  await change('[aria-label="Repeat interval in minutes"]', '12')
  expect(document.querySelector('.automation-review')).toBeNull()
  await click(submit)
  expect(element('.automation-review').textContent).toContain('Every 12 minutes')
  expect(create).not.toHaveBeenCalled()
  await click(submit)
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ target, everyMs: 720000, prompt: message }))
  expect(dom.draft()).toBe('Keep my draft')
})

it('starts a fresh one-time copy after a confirmed repeat for the same Agent', async () => {
  const create = vi.spyOn(api.schedule, 'create').mockImplementation(async request => saved(request))
  const open = (draft: string) => dom.render(<AutomationWindow session={a} draft={draft} opener={null} name={a.label} onClose={vi.fn()} />)
  await open(message)
  await change(title, 'First recurring arrangement')
  await click('[aria-label="Arrangement timing"] input[value="everyMs"]')
  await change('[aria-label="Repeat interval in minutes"]', '12')
  await click(submit)
  await click(submit)
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ target, everyMs: 720000, prompt: message }))
  await dom.render(null)
  await useLauncherState.persist.rehydrate()
  const second = 'A separate one-time message'
  await open(second)
  expect(input().value).toBe(second)
  expect(element<HTMLInputElement>(title).value).toBe('')
  await click(submit)
  expect(create).toHaveBeenCalledOnce()
  expect(element('.automation-review').textContent).toContain('After 5 minutes')
  await click(submit)
  expect(create.mock.calls[1]![0]).toMatchObject({ target, afterMs: 300000, prompt: second })
  expect(create.mock.calls[1]![0].everyMs).toBeUndefined()
  expect(create.mock.calls[1]![0]).not.toHaveProperty('displayTitle')
  expect(dom.draft()).toBe('Keep my draft')
})

it('requires review of a deliberate directory title and keeps it separate from the message on retry', async () => {
  const create = vi.spyOn(api.schedule, 'create').mockRejectedValueOnce(Error('Receipt lost'))
    .mockImplementation(async request => saved(request))
  const form = <CreateArrangement fixed={a} draft={message} onSaved={vi.fn()} />
  await dom.render(form)
  const field = element<HTMLInputElement>(title)
  expect(field.value).toBe('')
  expect(field.placeholder).toBe('Auto-name by Agent and task type')
  expect(document.getElementById(field.getAttribute('aria-describedby')!)?.textContent).toContain('Visible in Automation and the team calendar')
  await change(title, 'Morning notes')
  await click(submit)
  expect(element('.automation-review').textContent).toContain('Morning notes')
  const label = '笔'.repeat(79) + '📎'
  await change(title, label + 'x')
  expect(field.getAttribute('aria-invalid')).toBe('true')
  expect(document.querySelector('.automation-review')).toBeNull()
  await click(submit)
  expect(create).not.toHaveBeenCalled()
  await change(title, '  ' + label + '  ')
  await click(submit)
  expect(element('.automation-review').textContent).toContain(label)
  expect(create).not.toHaveBeenCalled()
  await click(submit)
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ displayTitle: label, prompt: message }))
  await dom.render(null)
  useLauncherState.getState().setScheduleDraft(key, { form: { ...draft()!.form!, displayTitle: 'Later title' } })
  await useLauncherState.persist.rehydrate()
  await dom.render(form)
  expect(element('.calendar-schedules__original').textContent).toContain(label)
  await click(retry)
  expect(create.mock.calls[1]).toEqual(create.mock.calls[0])
  expect(element<HTMLInputElement>(title).value).toBe('Later title')
  expect(input().value).toBe(message)
})

it('omits a blank directory title even for a nonempty message', async () => {
  const create = vi.spyOn(api.schedule, 'create').mockImplementation(async request => saved(request))
  await dom.render(<CreateArrangement fixed={a} draft={message} onSaved={vi.fn()} />)
  await change(title, '   ')
  await click(submit)
  await click(submit)
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: message }))
  expect(create.mock.calls[0]![0]).not.toHaveProperty('displayTitle')
})

it.each(['composer', 'global'].flatMap(entry => [-1, 0, 1].map(offset => ({ entry, offset }))))(
  'offers the next local nine o’clock when choosing Calendar once in $entry at offset $offset ms', async ({ entry, offset }) => {
  const timezone = 'Asia/Shanghai'
  useAppStore.setState({ config: { ...composerConfig, automation: { calendarTimezone: timezone } } })
  const nine = DateTime.now().setZone(timezone).startOf('day').plus({ hours: 9 })
  const clock = vi.spyOn(Date, 'now').mockReturnValue(nine.toMillis() - 1)
  const create = vi.spyOn(api.schedule, 'create').mockImplementation(async request => saved(request))
  const calendar = '[aria-label="Arrangement timing"] input[value="calendar"]'
  const date = '[aria-label="Arrangement date"]'
  const repeat = '[aria-label="Arrangement repeat"]'
  if (entry === 'global') {
    await dom.render(<CreateArrangement onSaved={vi.fn()} />)
    await change(picker, JSON.stringify(target))
    await change(prompt, message)
    await click(calendar)
    expect(element<HTMLSelectElement>(repeat).value).toBe('daily')
  } else await dom.render(<CreateArrangement fixed={a} draft={message} onSaved={vi.fn()} />)
  clock.mockReturnValue(nine.toMillis() + offset)
  if (entry === 'global') await change(repeat, 'once')
  else await click(calendar)
  const expected = (offset < 0 ? nine : nine.plus({ days: 1 })).toISODate()
  expect(element<HTMLInputElement>(date).value).toBe(expected)
  await change(date, nine.plus({ days: 3 }).toISODate()!)
  await change(repeat, 'daily')
  await change(repeat, 'once')
  await click('[aria-label="Arrangement timing"] input[value="afterMs"]')
  await click(calendar)
  await click(submit)
  await click(submit)
  expect(create.mock.calls[0]![0].calendar).toMatchObject({ kind: 'once', date: nine.plus({ days: 3 }).toISODate(), time: nine.toFormat('HH:mm'), timezone })
})

it('requires explicit confirmation for a one-time copy and keeps a saved repeat choice', async () => {
  const create = vi.spyOn(api.schedule, 'create').mockRejectedValue(refusal('SCHEDULE_NO_FUTURE_OCCURRENCE'))
  const open = () => dom.render(<CreateArrangement fixed={a} draft={message} onSaved={vi.fn()} />)
  await open()
  await click(submit)
  expect(create).not.toHaveBeenCalled()
  await click(submit)
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ target, afterMs: 300000, prompt: message }))
  expect(create.mock.calls[0]![0].everyMs).toBeUndefined()
  await click('[aria-label="Arrangement timing"] input[value="everyMs"]')
  await change('[aria-label="Repeat interval in minutes"]', '17')
  await dom.render(<div />)
  await open()
  await click(submit)
  expect(element('.automation-review').textContent).toContain('Every 17 minutes')
  expect(create).toHaveBeenCalledOnce()
})

it('unlocks a rejected creation at its original destination and accepts a newly reviewed correction', async () => {
  const create = vi.spyOn(api.schedule, 'create').mockRejectedValueOnce(refusal('SCHEDULE_NO_FUTURE_OCCURRENCE'))
    .mockImplementation(async request => saved(request))
  const accepted = vi.fn()
  await dom.render(<CreateArrangement fixed={a} draft={message} onSaved={accepted} />)
  await click('[aria-label="Arrangement timing"] input[value="calendar"]')
  await change('[aria-label="Arrangement repeat"]', 'once')
  await change('[aria-label="Arrangement date"]', new Date(0).toISOString().slice(0, 10))
  await click(submit)
  await click(submit)
  expect(create).toHaveBeenCalledOnce()
  expect(accepted).not.toHaveBeenCalled()
  expect(draft()?.pending).toBeUndefined()
  expect(input().disabled).toBe(false)
  expect(input().value).toBe(message)
  expect(dom.container.textContent).toContain('Original schedule refused.')
  await click('[aria-label="Arrangement timing"] input[value="everyMs"]')
  await click(submit)
  expect(create).toHaveBeenCalledOnce()
  await click(submit)
  expect(accepted).toHaveBeenCalledOnce()
  expect(create.mock.calls[1]![0].operationId).not.toBe(create.mock.calls[0]![0].operationId)
  expect(draft()?.form).toBeUndefined()
})

it('returns an undispatched creation to the editable draft even after reopening during a failed checkpoint', async () => {
  const create = vi.spyOn(api.schedule, 'create').mockImplementation(async request => saved(request))
  const accepted = vi.fn()
  const form = <CreateArrangement fixed={a} draft={message} onSaved={accepted} />
  await dom.render(form)
  await click(submit)
  let reject!: (failure: Error) => void
  vi.spyOn(desktopUserFragments, 'checkpoint').mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail }))
  await click(submit)
  const held = draft()?.pending
  expect(held?.action).toBe('create')
  await dom.render(null)
  await useLauncherState.persist.rehydrate()
  await dom.render(form)
  await click(retry)
  expect(create).not.toHaveBeenCalled()
  await act(async () => reject(Error('Local write failed')))
  expect(draft()?.pending).toBeUndefined()
  expect(input().value).toBe(message)
  expect(input().disabled).toBe(false)
  await click(submit)
  expect(create).not.toHaveBeenCalled()
  await click(submit)
  expect(create).toHaveBeenCalledOnce()
  expect(create.mock.calls[0]![0].operationId).not.toEqual(held?.params.operationId)
  expect(accepted).toHaveBeenCalledOnce()
})

it('requires both the original one-time refusal and a matching owner check before releasing an uncertain request', async () => {
  const create = vi.spyOn(api.schedule, 'create').mockRejectedValueOnce(Error('Response lost'))
    .mockRejectedValueOnce(refusal('SCHEDULE_OPERATION_CONFLICT'))
    .mockRejectedValue(refusal('SCHEDULE_NO_FUTURE_OCCURRENCE'))
  const absent = { schedule: null, executionScope: 'connected-host' as const }
  const inspect = vi.spyOn(api.schedule, 'inspect').mockResolvedValue(absent)
  await dom.render(<CreateArrangement fixed={a} draft={message} onSaved={vi.fn()} />)
  await click('[aria-label="Arrangement timing"] input[value="calendar"]')
  await change('[aria-label="Arrangement repeat"]', 'once')
  await click(submit)
  await click(submit)
  const original = create.mock.calls[0]![0]
  await click('.calendar-schedules__actions button:first-child')
  expect(draft()?.pending?.params).toEqual(original)
  vi.spyOn(desktopUserFragments, 'checkpoint').mockRejectedValueOnce(Error('Local retry write failed'))
  await click(retry)
  expect(create).toHaveBeenCalledOnce()
  expect(draft()?.pending?.params).toEqual(original)
  await click(retry)
  expect(inspect).toHaveBeenCalledOnce()
  expect(draft()?.pending?.params).toEqual(original)
  inspect.mockRejectedValueOnce(refusal('CONTROL_PERMISSION_DENIED'))
    .mockResolvedValueOnce({ schedule: saved({ target, everyMs: 300000, operationId: original.operationId, prompt: message }).schedule, executionScope: 'connected-host' })
    .mockResolvedValueOnce({ ...absent, executionScope: 'another-host' } as unknown as typeof absent)
  for (let index = 0; index < 3; index++) {
    await click(retry)
    expect(draft()?.pending?.params).toEqual(original)
    expect(input().disabled).toBe(true)
  }
  await click(retry)
  expect(inspect.mock.calls).toEqual(Array(5).fill([{ operationId: original.operationId }]))
  expect(create.mock.calls).toEqual(Array(6).fill([original]))
  expect(draft()?.pending).toBeUndefined()
  expect(input().disabled).toBe(false)
  expect(input().value).toBe(message)
})

it('keeps the exact unknown request despite similar text and a conflicting retry', async () => {
  const create = vi.spyOn(api.schedule, 'create')
    .mockRejectedValueOnce(Error('SCHEDULE_NO_FUTURE_OCCURRENCE'))
    .mockRejectedValueOnce(refusal('SCHEDULE_NO_FUTURE_OCCURRENCE'))
    .mockImplementation(async request => saved(request))
  const accepted = vi.fn()
  await dom.render(<CreateArrangement fixed={a} draft={message} onSaved={accepted} />)
  await click(submit)
  await click(submit)
  const original = create.mock.calls[0]![0]
  await click(retry)
  expect(draft()?.pending?.params).toEqual(original)
  expect(input().disabled).toBe(true)
  await click(retry)
  expect(create.mock.calls.map(([request]) => request)).toEqual([original, original, original])
  expect(accepted).toHaveBeenCalledOnce()
  expect(draft()?.pending).toBeUndefined()
})

it('checks the original Thread creation without relying on a new list observation', async () => {
  const create = vi.spyOn(api.schedule, 'create').mockRejectedValue(Error('Lost original receipt'))
  await dom.render(<CreateArrangement fixed={a} draft={message} onSaved={vi.fn()} />)
  await click(submit)
  await click(submit)
  const request = create.mock.calls[0]![0]
  const record = { ...saved(request).schedule, targetAgentId: 'persistent-agent' }
  const inspect = vi.spyOn(api.schedule, 'inspect').mockResolvedValue({ schedule: record, executionScope: 'connected-host' })
  await click('.calendar-schedules__actions button:first-child')
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ operationId: request.operationId })
  expect(dom.container.textContent).toContain('Host now shows the requested state')
  expect(draft()?.pending?.params).toEqual(request)
  inspect.mockResolvedValueOnce({ schedule: { ...record, prompt: 'Other message' }, executionScope: 'connected-host' })
  await click('.calendar-schedules__actions button:first-child')
  expect(dom.container.textContent).not.toContain('Host now shows the requested state')
  expect(create).toHaveBeenCalledOnce()
})

it.each([false, true])('reconciles a peer retry before a late failed attempt and preserves edits=%s', async edited => {
  const epoch = deferred<string | null>()
  const first = deferred<ReturnType<typeof saved>>()
  vi.spyOn(api.sessions, 'readInputEpoch').mockReturnValueOnce(epoch.promise)
  const create = vi.spyOn(api.schedule, 'create').mockReturnValueOnce(first.promise).mockImplementation(async request => saved(request))
  const peerSaved = vi.fn()
  await dom.render(<>
    <CreateArrangement fixed={a} draft={message} onSaved={vi.fn()} />
    <section aria-label="Peer"><CreateArrangement fixed={a} draft={message} onSaved={peerSaved} /></section>
  </>)
  await click(submit)
  await click(submit)
  const peer = '[aria-label="Peer"] '
  if (edited) await change(peer + prompt, 'Different draft')
  else {
    await click(peer + submit)
    await click(peer + submit)
  }
  await act(async () => epoch.resolve(null))
  await click(peer + retry)
  expect(create.mock.calls[1]).toEqual(create.mock.calls[0])
  expect(draft()?.pending).toBeUndefined()
  expect(peerSaved).toHaveBeenCalledTimes(edited ? 0 : 1)
  expect(input().disabled).toBe(false)
  expect(input().value).toBe(edited ? 'Different draft' : '')
  await act(async () => first.reject(Error('Late failure from a settled creation')))
  expect(dom.container.textContent).not.toContain('Late failure')
  expect(dom.container.textContent).not.toContain('already being prepared')
  expect(input().value).toBe(edited ? 'Different draft' : '')
  expect(draft()?.form?.prompt).toBe(edited ? 'Different draft' : undefined)
})

it('keeps an edit in the Session while the message copy is waiting for input qualification', async () => {
  const epoch = deferred<string | null>()
  vi.spyOn(api.sessions, 'readInputEpoch').mockReturnValue(epoch.promise)
  const create = vi.spyOn(api.schedule, 'create').mockImplementation(async request => saved(request))
  await dom.render(<>
    <CreateArrangement fixed={a} draft={message} onSaved={vi.fn()} />
    <CalendarScheduleControl target={target} unified />
  </>)
  await click('.calendar-schedules__heading button')
  await click(submit)
  await click(submit)
  await change('.automation-editor [aria-label="Countdown duration"]', '17')
  expect(create).not.toHaveBeenCalled()
  await act(async () => epoch.resolve(null))
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: message, afterMs: 300000 }))
  expect(draft()?.pending).toBeUndefined()
  expect(draft()?.form).toMatchObject({ prompt: message, delay: '17' })
})

it('releases an unsent preparation on close and ignores its late qualification after a new save', async () => {
  const first = deferred<string | null>()
  const replacement = deferred<string | null>()
  const reader = vi.spyOn(api.sessions, 'readInputEpoch').mockReturnValueOnce(first.promise).mockReturnValueOnce(replacement.promise)
  const create = vi.spyOn(api.schedule, 'create').mockImplementation(async request => saved(request))
  const form = <CreateArrangement fixed={a} draft={message} onSaved={vi.fn()} />
  await dom.render(form)
  await click(submit)
  await click(submit)
  await dom.render(null)
  await dom.render(form)
  await change(prompt, 'Updated message')
  await click(submit)
  await click(submit)
  expect(reader).toHaveBeenCalledTimes(2)
  await act(async () => first.resolve(null))
  expect(create).not.toHaveBeenCalled()
  await act(async () => replacement.resolve(null))
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: 'Updated message' }))
  expect(draft()?.pending).toBeUndefined()
})

it.each([false, true])('preserves a newer draft with identical text when another view retries a lost receipt (reload=%s)', async reload => {
  const create = vi.spyOn(api.schedule, 'create').mockRejectedValueOnce(Error('Lost reply'))
    .mockImplementation(async request => saved(request))
  const form = <CreateArrangement fixed={a} draft={message} onSaved={vi.fn()} />
  await dom.render(form)
  await click(submit)
  await click(submit)
  await dom.render(null)
  useLauncherState.getState().setScheduleDraft(key, { form: { ...draft()!.form!, delay: '17' } })
  if (reload) {
    const previous = draft()?.pending
    await useLauncherState.persist.rehydrate()
    expect(draft()?.pending).not.toBe(previous)
    expect(draft()?.pending).toEqual(previous)
  }
  await dom.render(form)
  await click(retry)
  expect(create.mock.calls[1]).toEqual(create.mock.calls[0])
  expect(draft()?.pending).toBeUndefined()
  expect(draft()?.form).toMatchObject({ prompt: message, delay: '17' })
})

it.each(['afterMs', 'everyMs'])('keeps the original %s request when the Host has only prepared the arrangement', async timing => {
  const create = vi.spyOn(api.schedule, 'create').mockImplementation(async request =>
    receipt({ ...saved(request).schedule, status: 'paused', pause: { reason: 'preparation' } }))
  const accepted = vi.fn()
  await dom.render(<CreateArrangement fixed={a} draft={message} onSaved={accepted} />)
  if (timing === 'everyMs') await click('[aria-label="Arrangement timing"] input[value="everyMs"]')
  await click(submit)
  await click(submit)
  expect(accepted).not.toHaveBeenCalled()
  expect(draft()?.pending?.params).toEqual(create.mock.calls[0]![0])
  expect(input().value).toBe(message)
  expect(dom.container.textContent).toContain('still preparing')
})

it('unlocks an unsent pause but keeps the original after a lost receipt and a failed retry checkpoint', async () => {
  const schedule = saved({ target, everyMs: 300000, prompt: message, operationId: 'prior' }).schedule
  vi.mocked(api.schedule.list).mockResolvedValue({ schedules: [schedule], executionScope: 'connected-host' })
  const pause = vi.spyOn(api.schedule, 'pause').mockRejectedValueOnce(Error('Lost reply'))
    .mockImplementation(async request => receipt({ ...schedule, revision: 2, status: 'paused',
      lastMutation: { action: 'pause', operationId: request.operationId, expectedRevision: request.expectedRevision } }))
  await dom.render(<CalendarScheduleControl target={target} unified />)
  const toggle = '.schedule-arrangement__toggle'
  const retryPause = '.calendar-schedules__notice .calendar-schedules__actions button:last-child'
  const checkpoint = vi.spyOn(desktopUserFragments, 'checkpoint').mockRejectedValueOnce(Error('Local write failed'))
  await click(toggle)
  expect(pause).not.toHaveBeenCalled()
  expect(element(toggle).disabled).toBe(false)
  await click(toggle)
  expect(pause).toHaveBeenCalledOnce()
  checkpoint.mockRejectedValueOnce(Error('Local retry write failed'))
  await click(retryPause)
  expect(pause).toHaveBeenCalledOnce()
  expect(element(toggle).disabled).toBe(true)
  await click(retryPause)
  expect(pause.mock.calls[1]).toEqual(pause.mock.calls[0])
  expect(element(toggle).textContent).toBe('Resume')
})

it('rechecks a stale control revision and lets the user explicitly act on the new one', async () => {
  const schedule = saved({ target, everyMs: 300000, prompt: message, operationId: 'creation' }).schedule
  const latest = { ...schedule, revision: 2 }
  vi.mocked(api.schedule.list).mockResolvedValue({ schedules: [schedule], executionScope: 'connected-host' })
  const pause = vi.spyOn(api.schedule, 'pause').mockRejectedValueOnce(refusal('SCHEDULE_REVISION_CONFLICT'))
    .mockImplementation(async request => receipt({ ...latest, revision: 3, status: 'paused',
      lastMutation: { action: 'pause', operationId: request.operationId, expectedRevision: request.expectedRevision } }))
  const inspect = vi.spyOn(api.schedule, 'inspect').mockResolvedValue(inspectResult(latest))
  await dom.render(<CalendarScheduleControl target={target} unified />)
  const toggle = '.schedule-arrangement__toggle'
  await click(toggle)
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ scheduleId: schedule.loopId })
  expect(pause).toHaveBeenCalledOnce()
  expect(element(toggle).disabled).toBe(false)
  await click(toggle)
  expect(pause.mock.calls.map(([request]) => request.expectedRevision)).toEqual([1, 2])
  expect(element(toggle).textContent).toBe('Resume')
})

it.each(['before back', 'after back', 'lost reply', 'manual check', 'conflict', 'late inspection'])('refreshes only the schedule owner on confirmed pause %s', async order => {
  const schedule = { ...saved({ target, everyMs: 300000, prompt: message, operationId: 'creation' }).schedule, targetAgentId: 'durable' }
  const peer = { id: 'peer', kind: 'ssh' as const, hostname: 'remote', label: 'Remote' }
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, peer] },
    hostTransports: { peer: { state: 'connected', transport: 'ssh', fallback: false, observedAt: 2, establishedAt: 1, runtimeId: 'remote' } } })
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  vi.spyOn(api.schedule, 'inspect').mockResolvedValue(inspectResult(schedule))
  const reply = deferred<void>()
  let current = schedule
  const pause = vi.spyOn(api.schedule, 'pause').mockImplementation(async ({ operationId, expectedRevision }) => {
    await reply.promise
    current = { ...schedule, revision: 2, status: 'paused', lastMutation: { operationId, action: 'pause', expectedRevision } }
    return receipt(current)
  })
  const list = vi.spyOn(api.automation, 'workspace').mockImplementation((async host => ({
    asOf: 1, coverage: [], rows: host === 'local' ? [{
      ref: { kind: 'schedule', hostId: 'local', scheduleId: schedule.loopId },
      target: { kind: 'agent', id: schedule.targetAgentId, label: 'Reviewer' }, title: 'Review',
      ruleLabel: 'daily', origin: 'manual', state: current.status, basis: String(current.revision), actions: ['inspect', 'manage']
    }] : []
  })) as typeof api.automation.workspace)
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  await click('.aw-tabs [data-view=all]')
  await click('.aw-rule')
  await click('.aw-detail section button.small-button')
  if (order === 'manual check' || order === 'conflict') {
    current = { ...schedule, revision: 2, status: 'paused' }
    vi.mocked(api.schedule.inspect).mockResolvedValue(inspectResult(current))
    if (order === 'conflict') {
      pause.mockRejectedValueOnce(refusal('SCHEDULE_REVISION_CONFLICT'))
      await click('.schedule-arrangement__toggle')
      expect(pause).toHaveBeenCalledOnce()
    } else {
      await click('.schedule-arrangement__details .calendar-schedules__actions button')
      expect(pause).not.toHaveBeenCalled()
    }
    expect(element('.schedule-arrangement__toggle').textContent).toBe('Resume')
    await click('.automation-window__target header button')
    expect(element('.aw-detail section').textContent).toContain('Paused')
    expect(list.mock.calls.map(([host]) => host)).toEqual(['local', 'peer', 'local'])
    return
  }
  await click('.schedule-arrangement__toggle')
  expect(pause).toHaveBeenCalledOnce()
  const back = () => click('.automation-window__target header button')
  const key = 'schedule-operation:' + JSON.stringify([schedule.hostId, schedule.loopId])
  const pending = () => useLauncherState.getState().drafts[key]?.schedule?.pending
  if (order === 'late inspection') {
    await act(async () => reply.reject(Error('unconfirmed')))
    const { operationId, expectedRevision } = pause.mock.calls[0]![0]
    const inspection = deferred<void>()
    vi.mocked(api.schedule.inspect).mockImplementationOnce(async () => {
      await inspection.promise
      current = { ...schedule, revision: 2, status: 'paused', lastMutation: { operationId, action: 'pause', expectedRevision } }
      return inspectResult(current)
    })
    const check = [...document.querySelectorAll('button')].find(button => button.textContent === 'Check original operation')
    await act(async () => check!.click())
    expect(api.schedule.inspect).toHaveBeenLastCalledWith({ operationId })
    await back()
    expect(element('.aw-detail section').textContent).toContain('Enabled')
    await act(async () => inspection.resolve())
    expect(element('.aw-detail section').textContent).toContain('Paused')
    expect(list.mock.calls.map(([host]) => host)).toEqual(['local', 'peer', 'local'])
    expect(pending()?.params.operationId).toBe(operationId)
    expect(pause).toHaveBeenCalledOnce()
    return
  }
  if (order !== 'before back') await back()
  await act(async () => { if (order === 'lost reply') reply.reject(Error('unconfirmed')); else reply.resolve() })
  if (order === 'before back') await back()
  expect(element('.aw-detail section').textContent).toContain(order === 'lost reply' ? 'Enabled' : 'Paused')
  expect(list.mock.calls.map(([host]) => host)).toEqual(order === 'lost reply' ? ['local', 'peer'] : ['local', 'peer', 'local'])
  if (order === 'lost reply') expect(pending()?.params.operationId).toBe(pause.mock.calls[0]![0].operationId)
  else expect(pending()).toBeUndefined()
})

it.each(['switch', 'back', 'close', 'newer draft'])('settles a late success only at the original destination after %s', async mode => {
  let reply!: () => void
  const create = vi.spyOn(api.schedule, 'create').mockImplementation(request =>
    new Promise(resolve => { reply = () => resolve(saved(request)) }))
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  const read = vi.spyOn(api.automation, 'workspace').mockResolvedValue({ rows: [], coverage: [], asOf: 1 })
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  await click('.aw-create')
  await change(picker, JSON.stringify(target))
  await change(prompt, message)
  await click(submit)
  await click(submit)
  expect(draft()?.pending?.params.operationId).toBe(create.mock.calls[0]![0].operationId)
  if (mode === 'switch') {
    await change(picker, JSON.stringify(agentScheduleTarget(b)))
    await change(prompt, 'Another draft')
  } else if (mode === 'close') await dom.render(null)
  else {
    await click('.automation-window__target header button')
    if (mode === 'newer draft') useLauncherState.getState().setScheduleDraft(key, { form: { ...draft()!.form!, delay: '17' } })
  }
  await act(async () => reply())
  expect(draft()?.pending).toBeUndefined()
  if (mode === 'newer draft') expect(draft()?.form).toMatchObject({ prompt: message, delay: '17' })
  else expect(draft()?.form).toBeUndefined()
  if (mode === 'switch') expect(input().value).toBe('Another draft')
  if (mode !== 'close') expect(element('.automation-result').textContent).toContain(a.control.agentSessionId)
  expect(read).toHaveBeenCalledTimes(mode === 'close' ? 1 : 2)
  expect(create).toHaveBeenCalledOnce()
})

it('leaves IME Escape alone and restores the session overview before closing the window', async () => {
  const close = vi.fn()
  await dom.render(<AutomationWindow session={a} draft={undefined} name={a.label} opener={null} onClose={close} />)
  const open = element('.calendar-schedules__heading button')
  await act(async () => open.click())
  const heading = element('.automation-editor h3')
  const editor = element('.automation-editor')
  expect(element('.automation-editor [aria-label="Back to automations"]').textContent).toBe('Back')
  expect(element('.automation-window__target > header button').textContent).toBe('All automations')
  for (const marker of [{ isComposing: true }, { keyCode: 229 }]) {
    const event = await dom.press('Escape', marker, input())
    expect(event.defaultPrevented).toBe(true)
    expect(editor.hidden).toBe(false)
    expect(close).not.toHaveBeenCalled()
  }
  await dom.press('Escape', {}, heading)
  expect(editor.hidden).toBe(true)
  expect(close).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(document.activeElement).toBe(open))
  await dom.press('Escape', {}, open)
  expect(close).toHaveBeenCalledOnce()
})
