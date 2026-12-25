// @vitest-environment happy-dom
import { fixtureEpoch, fixtureDay, fixtureClock } from '../../../test/fixture-values.mjs'
import { act } from 'react'
import { DateTime } from 'luxon'
import { beforeEach, expect, it, vi } from 'vitest'
import { parseAutomationParams, parseAutomationResult, type Page, type Query, type Row } from '@agentmux/automation'
import { AutomationOverview } from '../src/renderer/src/components/automation/AutomationOverview'
import { teamCalendar } from '../src/renderer/src/components/automation/team-calendar'
import { calendarHourWindows } from '../src/renderer/src/lib/calendar-windows'
import { api } from '../src/renderer/src/lib/api'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { deferred } from './helpers/deferred'

const dom = composerDOM()
const from = fixtureEpoch(20815)
const hour = 3_600_000
const peer = { id: 'studio', kind: 'ssh' as const, label: 'Studio', hostname: 'studio' }
const grid = '.team-calendar'
const text = (selector = grid) => dom.container.querySelector(selector)?.textContent
const mode = (value: string) => dom.click('[data-surface-mode="' + value + '"]')
const viewRules = () => dom.click('.aw-tabs [data-view=all]')

function schedule(id: string, title: string, at: number, kind: 'agent' | 'mote' = 'agent'): Row {
  return { ref: { kind: 'schedule', scheduleId: id, hostId: 'local' },
    title, target: { kind, id: 'team', label: 'Editorial' }, ...(kind === 'mote' && { homeRef: 'team' }),
    origin: 'manual', state: 'active', nextEligibleAt: at, ruleLabel: 'Daily', basis: 'original', actions: ['inspect'],
    forecastBlocked: false, occurrences: [{ kind: 'next-due', scheduleId: id, revision: 4, at }] }
}

function page(rows: Row[], nextCursor?: string): Page {
  return { rows, asOf: from, coverage: [{ source: 'timing', state: 'complete' }], nextCursor }
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(from + hour)
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  useAppStore.setState({ config: { ...composerConfig, automation: { calendarTimezone: 'UTC' } } })
})

async function open(read: (host: string, input: Query) => Page | Promise<Page>) {
  const request = vi.spyOn(api.automation, 'workspace').mockImplementation((async (host, method, input) => {
    if (method !== 'automation.list') throw new Error('A calendar must not perform mutations')
    const parsed = parseAutomationParams('automation.list', input)
    return { ...parseAutomationResult('automation.list', await read(host, parsed), parsed, 'local'), ownerRuntimeId: 'original' }
  }) as typeof api.automation.workspace)
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  return request
}

function withPeer(connected: boolean) {
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, peer], automation: { calendarTimezone: 'UTC' } },
    hostTransports: connected ? { studio: { state: 'connected', runtimeId: 'original', transport: 'ssh',
      fallback: false, observedAt: 1, establishedAt: 1 } } : {} })
}

it('retains the complete numbered title in the week cell, hover, accessible description and selected detail', async () => {
  const title = '发布助手的LOOP任务-102'
  const loop = schedule('loop', title, from + 11 * hour)
  loop.target.label = '发布助手'
  const review = schedule('review', `核对发布 ${fixtureDay(20820)}`, from + 12 * hour)
  review.target.label = '核对'
  await open(() => page([loop, review]))
  const custom = dom.container.querySelector<HTMLElement>(`[data-calendar-hour="${fixtureDay(20815)}:12"] strong`)!
  expect(custom.title).toBe(review.title)
  expect(custom.hasAttribute('data-repeat-target')).toBe(false)
  const cell = `[data-calendar-hour="${fixtureDay(20815)}:11"]`
  const button = dom.container.querySelector(cell)!
  const caption = button.querySelector('strong bdi')!
  expect(caption.textContent).toBe(title)
  expect(caption.querySelector('span')?.textContent).toBe('发布助手的')
  expect(caption.lastChild?.textContent).toBe('LOOP任务-102')
  expect(button.querySelector('strong')?.hasAttribute('data-repeat-target')).toBe(true)
  expect(button.querySelector('strong')?.title).toBe(title)
  expect(button.getAttribute('aria-description')).toContain(title)
  await dom.click(cell)
  expect(text('.aw-detail')).toContain(title)
})

it('shows a precise one-shot duration consistently in the agenda and the original rule', async () => {
  const once = { ...schedule('one', 'Hand off', from + 12 * hour), ruleLabel: 'once · 151342.243 s' }
  const read = await open(() => page([once]))
  await mode('agenda')
  const label = 'once · 42 h 2 min 22.243 s'
  expect(text('.team-calendar__source')).toContain(label)
  await dom.click('.team-calendar__event')
  expect(text('.aw-detail')).toContain(label)
  expect(once.ruleLabel).toBe('once · 151342.243 s')
  expect(read).toHaveBeenCalledOnce()
})

it('keeps a drilled hour across workspaces and returns focus from the toolbar one level at a time', async () => {
  const at = from + 11 * hour
  const read = await open(() => page([schedule('a', 'Editorial plan', at), schedule('b', 'Launch', at)]))
  const cell = `[data-calendar-hour="${fixtureDay(20815)}:11"]`
  const tab = '.aw-tabs [data-view=calendar]'
  const escapeFromTab = () => act(async () => {
    const origin = dom.container.querySelector<HTMLButtonElement>(tab)!
    origin.focus()
    origin.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await dom.click(cell)
  await mode('members')
  await dom.click('.aw-tabs [data-view=checks]')
  await viewRules()
  await dom.click(tab)
  expect(text('.team-calendar__nav')).toContain(fixtureClock(11, 0))
  expect(text('.team-calendar__members')).toContain('Launch')
  await mode('time')
  await dom.click('.team-calendar__event')
  expect(text('.aw-detail')).toContain('Editorial plan')
  await escapeFromTab()
  expect(text('.aw-detail')).toBeUndefined()
  expect(text('.team-calendar__nav')).toContain(fixtureClock(11, 0))
  await escapeFromTab()
  expect(document.activeElement).toBe(dom.container.querySelector(cell))
  expect(text('.team-calendar__back')).toBeUndefined()
  expect(read).toHaveBeenCalledOnce()
})

it('opens the team week at the public directory, preserving every receiver, override and draft', async () => {
  const original = from + 10 * hour
  const moved = schedule('editor', 'Review', original + hour)
  moved.occurrences![0]!.originalAt = original
  moved.occurrences!.push({ scheduleId: 'editor', kind: 'skipped', at: original + 24 * hour },
    { scheduleId: 'editor', kind: 'projected', at: original + 48 * hour })
  const care = { ...schedule('care', 'Care', original, 'mote'), origin: 'heartbeat' as const }
  const read = await open(() => page([moved, schedule('digest', 'Digest', original + hour, 'mote'), care]))
  expect(read).toHaveBeenCalledWith('local', 'automation.list', expect.objectContaining({
    window: { from, to: from + 168 * hour }, scope: { kind: 'authorized' }
  }))
  expect(text('.team-calendar__legend')).toContain('3 planned')
  const cell = `[data-calendar-hour="${fixtureDay(20815)}:11"]`
  expect(text(cell)).toContain('+1 more')
  await dom.click(cell)
  expect(text('.team-calendar__agenda')).toContain('Digest')
  await dom.click('.team-calendar__event[data-kind=agent]')
  expect(text('.aw-detail')).toMatch(new RegExp(`Next due${fixtureClock(11, 0)}Time zoneUTC`))
  expect(text('.aw-detail')).toMatch(new RegExp(`Review.*Originally.*${fixtureClock(10, 0)}.*Moved`))
  await dom.click('.aw-detail-back button')
  await dom.click('.team-calendar__back')
  await dom.click('.team-calendar__legend [data-kind=mote] input')
  expect(text(cell)).not.toContain('more')
  await dom.click('.team-calendar__legend [data-kind=mote] input')
  await dom.click('.team-calendar__legend [data-kind=heartbeat] input')
  expect(text('.team-calendar__legend')).toContain('4 planned')
  await mode('agenda')
  expect(text('.team-calendar__agenda')).toContain('Skipped')
  expect(text('.team-calendar__agenda')).toContain('Care')
  expect(read).toHaveBeenCalledOnce()
  expect(dom.draft()).toBe('Keep my draft')
})

it('keeps equal Host-local schedule IDs distinct and opens only the originally selected peer', async () => {
  withPeer(true)
  const inspect = vi.spyOn(api.schedule, 'inspect').mockResolvedValue({ executionScope: 'connected-host', schedule: null })
  const read = await open(host => page([schedule('shared', 'Release', from + (host === 'local' ? 9 : 12) * hour)]))
  expect(text('.team-calendar__legend')).toContain('2 planned')
  const targets = Array.from(dom.container.querySelectorAll<HTMLButtonElement>('.aw-directory button[data-level=item]'))
  expect(targets).toHaveLength(2)
  await act(async () => targets.find(item => item.title.includes('Studio'))!.click())
  expect(text(`[data-calendar-hour="${fixtureDay(20815)}:9"]`)).toBe('')
  await dom.click(`[data-calendar-hour="${fixtureDay(20815)}:12"]`)
  expect(text('.aw-detail-back')).toContain('Studio')
  await dom.click('.aw-detail section button.small-button')
  expect(inspect).toHaveBeenCalledWith({ scheduleId: 'shared' }, expect.objectContaining({ host: peer, runtimeId: 'original' }))
  expect(read).toHaveBeenCalledTimes(2)
})

it('keeps next checks, unknown delivery, subscriptions and dormant rules out of the forecast', async () => {
  const base = { title: 'Check draft', target: { kind: 'agent' as const, id: 'team', label: 'Editorial' },
    state: 'active' as const, basis: '1', actions: [], ruleLabel: '30 min', nextEligibleAt: from + hour * 3 }
  const progress = { ...base, ref: { kind: 'progress' as const, hostId: 'local', agentId: 'team', loopId: 'one' }, origin: 'manual' as const }
  const event: Row = { ...base, title: 'On mention', origin: 'subscription', homeRef: 'home',
    ref: { kind: 'event', homeRef: 'home', subscriptionId: 'sub', event: 'mention', hostId: 'local' } }
  await open(() => page([progress, event, { ...progress, origin: 'goal', goalId: 'goal', ref: { ...progress.ref, loopId: 'two' } },
    { ...schedule('hold', 'Checking delivery', from + 6 * hour), forecastBlocked: true },
    { ...schedule('paused', 'Paused rule', from + hour), state: 'paused', forecastBlocked: true }]))
  expect(text('.team-calendar__legend')).toContain('0 planned')
  expect(text('.team-calendar__checks')).toMatch(/Continuous.*Goal loop.*Event rules · 1/)
  expect(text('.team-calendar__canvas')).not.toMatch(/Check draft|On mention|Paused rule/)
  expect(text(`[data-calendar-hour="${fixtureDay(20815)}:6"]`)).toContain('Unconfirmed')
  await dom.click('.team-calendar__checks button:last-child')
  expect(dom.container.querySelectorAll('.aw-rule')).toHaveLength(1)
  expect(text('.aw-rule')).toContain('On mention')
})

it('separates pending input, original targets and published assignments from member delivery', async () => {
  const at = from + 6 * hour
  const original = { kind: 'legacy' as const, id: 'old', label: 'Original session' }
  const pending = { ...schedule('checking', 'Check receipt', at), state: 'paused' as const, forecastBlocked: true,
    inputUnconfirmed: true as const }
  const sent = schedule('post', 'Dispatch', from, 'mote')
  sent.assignment = { kind: 'group', publishedAt: from }
  sent.occurrences = [{ scheduleId: 'post', kind: 'last-accepted', at: from }]
  await open(() => page([pending, sent, { ...schedule('old', 'Archive', at + hour), target: original },
    { ...schedule('care', 'Care', at + 2 * hour), origin: 'heartbeat', target: original },
    { ...schedule('check', 'Older check', at), target: original, occurrences: undefined, forecastBlocked: undefined,
      ref: { hostId: 'local', kind: 'legacy', scopeRef: 'old', sourceRef: 'check' } }]))
  expect(text('.team-calendar__legend')).toContain('1 planned')
  expect(text('.team-calendar__checks')).toContain('Original session')
  expect(text(`[data-calendar-hour="${fixtureDay(20815)}:6"]`)).toContain('Unconfirmed')
  await dom.click('.team-calendar__legend [data-kind=original] input')
  expect(text('.team-calendar__canvas')).not.toMatch(/Archive|Care/)
  expect(text('.team-calendar__checks')).not.toContain('Original session')
  await dom.click('.team-calendar__legend [data-kind=heartbeat] input')
  expect(text('.team-calendar__canvas')).toContain('Care')
  await dom.click(`[data-calendar-hour="${fixtureDay(20815)}:0"]`)
  expect(text('.aw-detail')).toMatch(/Assignment published.*Assigned by.*Editorial.*AudienceGroup/)
  expect(text('.aw-detail')).not.toContain('Input accepted')
})

it('identifies days with only accepted input without counting them as future plans', async () => {
  await open((_host, input) => {
    if (input.window!.from === from) return page([])
    const at = from - hour
    const rule = schedule('accepted', 'Review', at)
    rule.occurrences = [{ scheduleId: 'accepted', kind: 'last-accepted', at }]
    return page([rule])
  })
  await mode('month')
  const day = `[data-calendar-date="${fixtureDay(20814)}"]`
  expect(dom.container.querySelector(day)?.getAttribute('aria-label')).toContain('0 planned · Input accepted')
  expect(text('.team-calendar__legend')).toContain('0 planned')
  await dom.click(day)
  expect(text('.team-calendar__agenda')).toContain('Input accepted')
})

it('keeps paging inside its range and discards superseded responses when browsing months', async () => {
  const pending = deferred<Page>()
  const inputs: Query[] = []
  const read = await open((_host, input) => {
    inputs.push(input)
    if (inputs.length === 3) return pending.promise
    const start = input.window!.from
    if (inputs.length === 4) return page([schedule('january', 'January', start + 120 * hour), schedule('overflow', 'December', start + 9 * hour)])
    return input.cursor ? page([schedule('2', 'Second', start + 10 * hour)]) : page([schedule('1', 'First', start + 9 * hour)], 'next')
  })
  expect(text('.team-calendar__legend')).toContain('Loaded only')
  await dom.click('.aw-calendar-more button')
  expect(inputs[1]).toMatchObject({ cursor: 'next', window: inputs[0]!.window })
  expect(text()).toContain('Second')
  await mode('month')
  expect(text()).not.toContain('Second')
  await dom.click('[aria-label="Next period"]')
  expect(text('.team-calendar__legend')).toContain('1 planned')
  expect(text()).toContain('January')
  await act(async () => pending.resolve(page([schedule('late', 'Stale result', from + 3 * hour)])))
  expect(text()).not.toContain('Stale result')
  expect(read).toHaveBeenCalledTimes(4)
})

it('retains missing coverage from an earlier page until that source is read again', async () => {
  await open((_host, input) => {
    if (input.cursor) return page([schedule('two', 'Second', from + 4 * hour)])
    const first = page([schedule('one', 'First', from + 3 * hour)], 'next')
    first.coverage = [{ source: 'subscriptions', state: 'partial', issue: 'subscription-read-unconfirmed' }]
    return first
  })
  await dom.click('.aw-calendar-more button')
  expect(text('.team-calendar__legend')).toContain('Loaded only · 2 planned')
  await dom.click('.aw-coverage')
  expect(document.body.textContent).toContain('subscription-read-unconfirmed')
})

it('explains missing search matches while retaining the available timing rule', async () => {
  const partial = page([schedule('one', `Daily · ${fixtureClock(10, 45)}`, from + 3 * hour)])
  partial.coverage.push({ source: 'agent-names', state: 'partial', issue: 'agent-names-unconfirmed' })
  await open(() => partial)
  expect(text('.team-calendar')).toContain(`Daily · ${fixtureClock(10, 45)}`)
  await dom.click('.aw-coverage')
  expect(document.body.textContent).toContain('Agent names · Partial · Refresh to search by the latest names.')
})

it('still serves the original rules on older peers without inventing a recurring calendar', async () => {
  withPeer(false)
  const read = await open((_host, input) => {
    if (input.window) throw Error('Unsupported parameter')
    const { occurrences, forecastBlocked, ...row } = schedule('original', 'Retained', from + 9 * hour)
    return page([row])
  })
  expect(read).toHaveBeenCalledTimes(2)
  expect(text()).toContain('Calendar unavailable on local')
  expect(text('.aw-coverage')).toContain('1 unavailable')
  expect(text('.team-calendar__canvas')).not.toContain('Retained')
  await viewRules()
  expect(text('.aw-rule')).toContain('Retained')
})

it('keeps a missing window visible even if the fallback directory is empty', async () => {
  await open((_host, input) => {
    if (input.window) throw Error('Older host')
    return page([])
  })
  expect(text()).toContain('Calendar unavailable on local')
  expect(text()).not.toContain('No schedules in this period')
})

it('retains the calendar and original cursor scope on a Host without check pause details', async () => {
  const inputs: Query[] = []
  await open((_host, input) => {
    inputs.push(input)
    if (input.includeCheckPause) throw Object.assign(new Error('Older Host'), { code: 'INVALID_CONTROL_REQUEST' })
    return input.cursor ? page([schedule('two', 'Second', from + 4 * hour)])
      : page([schedule('one', 'First', from + 3 * hour)], 'next')
  })
  expect(text()).toContain('First')
  await dom.click('.aw-calendar-more button')
  expect(inputs.map(input => input.includeCheckPause)).toEqual([true, undefined, undefined])
  expect(inputs[0]?.window).toEqual({ from, to: from + 168 * hour })
  expect(inputs[1]).toEqual({ ...inputs[0], includeCheckPause: undefined })
  expect(inputs[2]).toEqual({ ...inputs[1], cursor: 'next' })
  expect(text()).toContain('Second')
  expect(text('.team-calendar__legend')).toContain('2 planned')
})

it.each([false, true])('stops at a denied owner even after an older Host response (%s)', async older => {
  const read = await open((_, input) => {
    if (older && input.includeCheckPause) throw Object.assign(new Error('Older Host'), { code: 'INVALID_CONTROL_REQUEST' })
    throw Object.assign(new Error('Denied'), { code: 'CONTROL_PERMISSION_DENIED' })
  })
  expect(read).toHaveBeenCalledTimes(older ? 2 : 1)
  expect(text('.aw-coverage')).toContain('1 unavailable')
})

it('buckets compact repeats across the fold by actual elapsed time and bounds work by visible slots', () => {
  const day = DateTime.fromISO(fixtureDay(20758), { zone: 'America/New_York' })
  const durations = calendarHourWindows(day)
  const hours = new Map([...durations].map(([h, range]) => [String(h), range]))
  const at = day.toMillis()
  for (const everyMs of [60_000, 1_000]) {
    const row = schedule('fast', 'Frequent', at)
    row.occurrences = [{ scheduleId: 'fast', at, kind: 'projected', repeat: { everyMs, count: 25 * hour / everyMs } }]
    const result = teamCalendar([row], [day], hours, { mote: true, agent: true, original: true, heartbeat: true }, at)
    expect(result.days.get(fixtureDay(20758))?.planned).toBe(25 * hour / everyMs)
    expect(result.hourly.get('1')?.planned).toBe(2 * hour / everyMs)
    expect([...result.hourly.values()].flatMap(group => group.items)).toHaveLength(24)
    const later = teamCalendar([row], [day], hours, { mote: true, agent: true, original: true, heartbeat: true }, at + hour + 1)
    expect(later.days.get(fixtureDay(20758))?.planned).toBe(24 * hour / everyMs - 1)
    expect(later.hourly.has('0')).toBe(false)
    expect(later.hourly.get('1')?.items[0]?.slot.at).toBe(at + hour + everyMs)
  }
})

async function pickFilter(name: string, ...values: string[]) {
  const trigger = '.aw-filter-choice[aria-label="' + name + '"]'
  await dom.click(trigger)
  const choice = (value: string) => document.querySelector<HTMLButtonElement>('.aw-filter-options [data-value="' + value + '"]')!
  await act(async () => choice('').click())
  for (const value of values.filter(Boolean)) {
    await act(async () => choice(value).click())
    expect(choice(value).getAttribute('aria-selected')).toBe('true')
  }
  await dom.click(trigger)
}

it('honors an explicit heartbeat query without overwriting the original calendar layers', async () => {
  const at = from + 7 * hour
  const pulse = schedule('care', 'Care', at, 'mote')
  pulse.origin = 'heartbeat'
  pulse.occurrences!.push({ scheduleId: 'care', at: at + hour, kind: 'projected', repeat: { everyMs: hour, count: 17 } })
  const read = await open(() => page([pulse, schedule('normal', 'Other', at + 20 * hour),
    schedule('hidden', 'Hidden', at + hour, 'mote')]))
  await dom.click('.team-calendar__legend [data-kind=mote] input')
  await dom.click('.aw-filter-button')
  await pickFilter('Type', 'heartbeat')
  expect(text('.team-calendar__legend')).toMatch(/1 rule.*18 planned/)
  expect(text('.team-calendar__canvas')).toContain('Care')
  expect(text()).not.toContain('No schedules')
  await pickFilter('Type', 'schedule', 'heartbeat')
  expect(text('.team-calendar__legend')).toContain('19 planned')
  expect(text('.team-calendar__canvas')).toContain('Care')
  expect(text('.team-calendar__canvas')).toContain('Other')
  expect(text('.team-calendar__canvas')).not.toContain('Hidden')
  await pickFilter('Type', '')
  expect(text('.team-calendar__canvas')).not.toContain('Care')
  expect(dom.container.querySelector<HTMLInputElement>('[data-kind=mote] input')!.checked).toBe(false)
  expect(text('.team-calendar__legend')).toContain('1 planned')
  expect(read).toHaveBeenCalledOnce()
})

it('reviews unresolved checks once across purposes without mixing calendar or paused-only rules', async () => {
  const progress: Row = { title: 'Normal loop', target: { kind: 'agent', id: 'team', label: 'Editorial' },
    ref: { kind: 'progress', hostId: 'local', agentId: 'team', loopId: 'ordinary' },
    state: 'active', basis: '1', actions: ['inspect'], ruleLabel: '30 min', nextEligibleAt: from + hour, origin: 'manual' }
  const loop = (id: string): Row['ref'] => ({ kind: 'progress', hostId: 'local', agentId: 'team', loopId: id })
  const event = (event: string): Row => ({ ...progress, title: 'Event ' + event, origin: 'subscription', homeRef: 'home',
    nextEligibleAt: undefined, ref: { kind: 'event', hostId: 'local', homeRef: 'home', subscriptionId: 'watch', event },
    last: { kind: event, at: from } })
  const read = await open(() => page([
    progress, event('completed'), event('pending'), event('cancelled'),
    { ...progress, title: 'Resting', state: 'paused', ref: loop('paused'), nextEligibleAt: undefined },
    { ...schedule('message', 'Timed message', from + hour), last: { at: from, kind: 'failed' } },
    { ...progress, ref: loop('goal'), goalId: 'audit', origin: 'goal', title: 'Ordinary goal' },
    { ...progress, ref: loop('blocked'), title: 'Report', state: 'paused', issue: 'preparation-unconfirmed',
      nextEligibleAt: undefined, last: { at: from, kind: 'blocked' } },
    event('unknown'),
  ]))
  await dom.click('.aw-tabs [data-view=checks]')
  const headings = Array.from(dom.container.querySelectorAll('.aw-check-group'), el => el.textContent)
  expect(headings[0]).toMatch(/Review first\s*2/)
  expect(headings.slice(1).join(' ')).toMatch(/Goal supervision.*Continuous progress.*Event triggers/)
  const shown = Array.from(dom.container.querySelectorAll<HTMLButtonElement>('.aw-rule'), el => el.title.split(' · ')[0])
  expect(shown.slice(0, 2).sort()).toEqual(['Event unknown', 'Report'])
  expect(shown).toHaveLength(8)
  expect(new Set(shown).size).toBe(8)
  expect(shown).not.toContain('Timed message')
  expect(text('.aw-results')).toMatch(/Continuous.*Report.*Preparation unconfirmed/)
  expect(text('.aw-results')).toMatch(/Event.*Event unknown.*Unconfirmed/)
  expect(text('.aw-results')).toContain('Turn ended')
  expect(text('.aw-results')).toContain('Pending')
  expect(text('.aw-results')).toContain('Cancelled')
  await dom.click('.aw-rule[title^="Event unknown"]')
  expect(text('.aw-detail')).toContain('The action may have taken effect')
  await dom.click('.aw-detail-back button')
  await dom.click('.aw-rule[title^="Report"]')
  expect(text('.aw-detail')).toContain('Preparation unconfirmed')
  await dom.click('.aw-detail-back button')
  await dom.click('.aw-filter-button')
  await pickFilter('Type', 'goal')
  expect(text('.aw-results')).not.toContain('Review first')
  expect(text('.aw-results')).toContain('Ordinary goal')
  expect(read).toHaveBeenCalledOnce()
})

it('shows an unconfirmed initial Goal input and an unconfirmed save independently of deliberate pauses', async () => {
  const check = (checkPause: 'persistence-unconfirmed' | 'manual'): Row => ({
    title: checkPause, target: { kind: 'agent', id: 'team', label: 'Editorial' },
    ref: { kind: 'progress', hostId: 'local', agentId: 'team', loopId: checkPause },
    state: 'paused', checkPause, basis: '1', actions: ['inspect'], ruleLabel: '30 min', origin: 'manual' })
  const goal: Row = { title: 'Initial Goal', target: { kind: 'agent', id: 'team', label: 'Editorial' },
    ref: { kind: 'progress', hostId: 'local', agentId: 'team', loopId: 'initial' },
    state: 'paused', basis: '1', actions: ['inspect'], ruleLabel: '30 min', origin: 'goal',
    goalId: 'review', inputUnconfirmed: true }
  const read = await open(() => page([check('manual'), check('persistence-unconfirmed'), goal]))
  await dom.click('.aw-tabs [data-view=checks]')
  expect(text('.aw-results')).toMatch(/Review first 2.*Save unconfirmed.*Initial input unconfirmed.*Continuous progress 1.*Paused manually/)
  await dom.click('.aw-rule[title^="persistence-unconfirmed"]')
  expect(text('.aw-detail')).toContain('verify what the original Host saved')
  expect(text('.aw-detail')).toContain('No record')
  await dom.click('.aw-detail-back button')
  await dom.click('.aw-tabs [data-view=attention]')
  expect(text('.aw-results')).toContain('Save unconfirmed')
  expect(text('.aw-results')).not.toContain('Paused manually')
  await dom.click('.aw-rule[title^="Initial Goal"]')
  expect(text('.aw-detail')).toContain('Open the original Goal to verify the first input')
  expect(text('.aw-detail')).toContain('No record')
  expect(read).toHaveBeenCalledOnce()
})

it('uses the owning Host clock for a due check and refreshes without starting work or treating a receipt as progress', async () => {
  withPeer(true)
  const due = from + hour / 2
  const loop: Row = { title: 'Monitor', target: { kind: 'agent', id: 'team', label: 'Editorial' },
    ref: { kind: 'progress', hostId: 'local', agentId: 'team', loopId: 'advance' },
    state: 'active', basis: '1', actions: ['inspect'], ruleLabel: '30 min', nextEligibleAt: due, origin: 'manual' }
  let refreshed = false
  const read = await open(host => host === 'local' ? page([{ ...loop, title: 'Later' }])
    : { ...page([{ ...loop, nextEligibleAt: refreshed ? due + hour : due,
      last: { at: from, kind: 'submitted' } }]), asOf: due })
  await dom.click('.aw-tabs [data-view=checks]')
  expect(text('.aw-rule[title^="Later"]')).toContain('No record')
  expect(text('.aw-rule[title^="Later"]')).not.toContain('Check due')
  expect(text('.aw-rule[title^="Monitor"]')).toMatch(/Check due.*Submitted/)
  expect(text('.aw-results')).not.toContain('Review first')
  await dom.click('.aw-rule[title^="Monitor"]')
  expect(text('.aw-detail')).toContain('Refresh to see whether a new check was recorded')
  expect(text('.aw-detail')).not.toMatch(/stalled|succeeded|overdue/i)
  expect(read).toHaveBeenCalledTimes(2)
  refreshed = true
  await dom.click('.aw-check-actions button')
  expect(read).toHaveBeenCalledTimes(4)
  expect(text('.aw-detail')).not.toContain('Check due')
  expect(text('.aw-detail')).toContain('Submitted')
  expect(dom.draft()).toBe('Keep my draft')
})

it('does not advance an earlier check when only the next page is read later', async () => {
  const loop: Row = { title: 'Earlier', target: { kind: 'agent', id: 'team', label: 'Editorial' },
    ref: { kind: 'progress', hostId: 'local', agentId: 'team', loopId: 'first' },
    state: 'active', basis: '1', actions: ['inspect'], ruleLabel: '30 min', nextEligibleAt: from + hour, origin: 'manual' }
  const read = await open((_, query) => query.cursor ? { ...page([schedule('tail', 'Later', from + hour)]), asOf: from + 2 * hour }
    : page([loop], 'tail'))
  await dom.click('.aw-tabs [data-view=checks]')
  expect(text('.aw-rule')).not.toContain('Check due')
  await dom.click('.aw-results > button.agent-button')
  expect(read).toHaveBeenCalledTimes(2)
  expect(text('.aw-rule')).toContain('Earlier')
  expect(text('.aw-rule')).not.toContain('Check due')
})

it('keeps supervision discoverable across calendar periods, without forecasting checks or triggering an action', async () => {
  const progress: Row = { title: 'Draft review', target: { kind: 'agent', id: 'team', label: 'Editorial' },
    ref: { kind: 'progress', hostId: 'local', agentId: 'team', loopId: 'advance' },
    state: 'active', basis: '1', actions: ['inspect'], ruleLabel: '30 min', nextEligibleAt: from + 3 * hour, origin: 'manual' }
  const goal: Row = { ...progress, title: 'Launch readiness', state: 'paused', goalId: 'goal', origin: 'goal',
    nextEligibleAt: undefined, ref: { kind: 'progress', hostId: 'local', agentId: 'team', loopId: 'follow' } }
  const read = await open(() => page([progress, goal, schedule('normal', 'Ordinary reminder', from + hour)]))
  await dom.click('.aw-filter-button')
  await pickFilter('Type', 'goal')
  expect(text('.aw-results')).toMatch(/Goal supervision.*Paused.*Launch readiness/)
  expect(text('.aw-results')).not.toContain('Draft review')
  await dom.click('.aw-tabs [data-view=calendar]')
  expect(text('.team-calendar__notice')).toContain('View checks')
  expect(text('.team-calendar__checks')).not.toContain('Event rules')
  await dom.click('.team-calendar__notice button')
  expect(text('.aw-results')).toContain('Launch readiness')
  expect(text('.aw-results')).not.toContain('Draft review')
  await dom.click('.aw-rule')
  expect(text('.aw-detail')).toContain('The supervisor checks this Goal')
  await dom.click('.aw-detail-back button')
  await pickFilter('Type', '')
  expect(text('.aw-results')).toContain('Draft review')
  expect(text('.aw-results')).not.toContain('Ordinary reminder')
  await dom.click('.aw-tabs button:first-child')
  await dom.click('.team-calendar__open-checks')
  expect(text('.aw-results')).toContain('Next check')
  expect(text('.aw-results')).toMatch(new RegExp(`Continuous progress.*${fixtureClock(3, 0)}`))
  expect(read).toHaveBeenCalledOnce()
})

it('puts the selected occurrence before the rule deadline and distinguishes sender from receiver', async () => {
  const at = from + 4 * hour
  const direct: Row = { ...schedule('assign', 'Review', at, 'mote'), assignment: { kind: 'direct' } }
  direct.occurrences!.push({ kind: 'projected', at: at + 48 * hour, scheduleId: 'assign' })
  const read = await open(() => page([direct, schedule('receive', 'Receive', at, 'mote')]))
  await dom.click('.aw-filter-button')
  await pickFilter('Target role', 'assigned')
  expect(text('.team-calendar__canvas')).not.toContain('Receive')
  await dom.click(`[data-calendar-hour="${fixtureDay(20817)}:4"]`)
  expect(text('.aw-detail')).toMatch(new RegExp(`Selected occurrence.*Dec 30.*Assigned by.*Direct.*Rule details.*Next due${fixtureClock(4, 0)}`))
  await dom.click('.aw-detail-back button')
  await pickFilter('Target role', 'receiver', 'assigned')
  expect(text('.team-calendar__legend')).toContain('3 planned')
  await dom.click(`[data-calendar-hour="${fixtureDay(20815)}:4"]`)
  expect(text('.team-calendar__agenda')).toContain('Review')
  expect(text('.team-calendar__agenda')).toContain('Receive')
  await dom.click('.team-calendar__back')
  await pickFilter('Target role', 'receiver')
  expect(text('.team-calendar__canvas')).toContain('Receive')
  expect(text('.team-calendar__canvas')).not.toContain('Review')
  expect(read).toHaveBeenCalledOnce()
})

it('surfaces the original unresolved input in review even without a last tick, never a normal paused schedule', async () => {
  const at = from + hour * 4
  const pending: Row = { ...schedule('pending', 'Confirm source', at), inputUnconfirmed: true, forecastBlocked: true, state: 'paused' }
  const invalid: Row = { ...schedule('both', 'Confirm timing', at), issue: 'invalid-time',
    inputUnconfirmed: true, forecastBlocked: true, state: 'paused' }
  const other: Row = { ...schedule('stopped', 'Normal pause', at), state: 'paused', forecastBlocked: true }
  await open(() => page([pending, invalid, other]))
  await dom.click('.aw-tabs [data-view=attention]')
  expect(text('.aw-rule[title^="Confirm source"]')).toContain('Input unconfirmed')
  expect(text('.aw-results')).not.toContain('Normal pause')
  await dom.click('.aw-rule[title^="Confirm timing"]')
  expect(text('.aw-detail')).toContain('Check timing · Input unconfirmed')
  expect(text('.aw-detail')).toContain('Check its receipt')
})

it('leaves the role unknown on a rules-only Mote response and never infers a receiver', async () => {
  const read = await open((_host, input) => {
    if (input.window) throw Error('Unsupported parameter')
    const { occurrences, forecastBlocked, ...unknown } = schedule('unknown', 'Unclassified', from + 9 * hour, 'mote')
    return page([unknown])
  })
  await viewRules()
  await dom.click('.aw-rule')
  expect(text('.aw-detail')).toContain('Role unconfirmed')
  expect(text('.aw-detail')).not.toContain('Receiver')
  await dom.click('.aw-detail-back button')
  await dom.click('.aw-filter-button')
  for (const role of ['receiver', 'assigned']) {
    await pickFilter('Target role', role)
    expect(text('.aw-results')).not.toContain('Unclassified')
  }
  await pickFilter('Target role', 'receiver', 'assigned')
  expect(text('.aw-results')).not.toContain('Unclassified')
  await pickFilter('Target role', '')
  expect(text('.aw-rule')).toContain('Unclassified')
  expect(read).toHaveBeenCalledTimes(2)
})

it('limits empty claims to the selected hour and loaded part of each day', async () => {
  const read = await open(() => page([schedule('one', 'Later', from + 9 * hour)], 'more'))
  await dom.click(`[data-calendar-hour="${fixtureDay(20815)}:8"]`)
  expect(text('.team-calendar__agenda')).toContain('No loaded schedules for this hour')
  await dom.click('.team-calendar__back')
  await mode('members')
  expect(text('.team-calendar__members')).toContain('Later')
  await dom.click('button[aria-label="Next period"]')
  expect(text('.team-calendar__agenda')).toContain('No loaded schedules for this day')
  expect(read).toHaveBeenCalledOnce()
})
