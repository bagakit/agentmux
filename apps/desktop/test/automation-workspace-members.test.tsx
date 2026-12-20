// @vitest-environment happy-dom
import { fixtureEpoch, fixtureDay, fixtureClock } from '../../../test/fixture-values.mjs'
import { expect, it, vi } from 'vitest'
import { DateTime } from 'luxon'
import { parseAutomationParams, parseAutomationResult, type Row } from '@agentmux/automation'
import { hourSummary, MemberDay } from '../src/renderer/src/components/automation/MemberDay'
import { teamCalendar, type TeamItem } from '../src/renderer/src/components/automation/team-calendar'
import { AutomationOverview } from '../src/renderer/src/components/automation/AutomationOverview'
import { api } from '../src/renderer/src/lib/api'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const zone = 'Asia/Shanghai'
const start = fixtureEpoch(20817, 9000)
const now = start - 3_600_000
const editor = { kind: 'agent', id: 'editor', label: 'Editorial' } as const

function point(id: string, at = start, overrides: Partial<Row> = {}): TeamItem {
  const slot = { scheduleId: id, at, kind: 'next-due' as const }
  return { slot, key: id, row: {
    ref: { hostId: 'local', kind: 'schedule', scheduleId: id }, target: editor,
    title: id, state: 'active', origin: 'manual', basis: '1', actions: [], ruleLabel: 'Daily',
    nextEligibleAt: at, occurrences: [slot], forecastBlocked: false, ...overrides,
  } }
}

it('distinguishes a busy hour from simultaneous plans and counts each schedule once', () => {
  const review = point('Review'), notes = point('Notes', start - 900_000), other = point('Check')
  const renamed = point('Edit', start, { target: { ...editor, label: 'Proofreader' } })
  expect(hourSummary([notes, review, point('Edit', start + 900_000)], zone, now)).toBeUndefined()
  expect(hourSummary([notes, review, { ...review }], zone, now)).toBeUndefined()
  expect(hourSummary([notes, review, { ...review }, renamed, other], zone, now)).toBe(`${fixtureClock(10, 30)} · 3 same target`)
  expect(hourSummary([review, other], zone, start + 1)).toBeUndefined()
  expect(hourSummary([review, point('Later', start + 1)], zone, now)).toBeUndefined()
})

it('uses exact receivers and active plans, never issuers, original sessions, observations or repeated ranges', () => {
  const one = point('Release')
  const other = point('Archive')
  const mote = { ...editor, kind: 'mote' as const }
  const original = { ...editor, kind: 'legacy' as const }
  for (const candidate of [
    point('Peer', start, { ref: { kind: 'schedule', hostId: 'peer', scheduleId: 'Peer' } }),
    point('Remote', start, { targetHostId: 'studio' }),
    point('Namesake', start, { target: { ...editor, id: 'other' } }),
    point('Other kind', start, { target: mote }),
    point('Unknown', start, { state: 'unknown' }),
    point('Unconfirmed', start, { forecastBlocked: true }),
    point('Missing forecast', start, { forecastBlocked: undefined }),
    point('Preparation', start, { issue: 'preparation-unconfirmed' }),
    point('Heartbeat', start, { origin: 'heartbeat' }),
    { ...other, slot: { ...other.slot, kind: 'skipped' as const } },
    { ...other, slot: { ...other.slot, kind: 'last-accepted' as const } },
    { ...other, slot: { ...other.slot, kind: 'projected' as const, repeat: { everyMs: 60_000, count: 60 } } },
  ]) expect(hourSummary([one, candidate], zone, now), candidate.row.title).toBeUndefined()
  const internal = point('Draft', start, { target: mote })
  const assignment = point('Assign', start, { target: mote, assignment: { kind: 'direct' } })
  expect(hourSummary([internal, assignment], zone, now)).toBeUndefined()
  const projected: TeamItem = { ...other, slot: { ...other.slot, kind: 'projected', originalAt: start - 60_000 } }
  expect(hourSummary([one, projected], zone, now)).toBe(`${fixtureClock(10, 30)} · 2 same target`)
  expect(hourSummary([internal, point('Edit', start, { target: mote })], zone, now)).toBe(`${fixtureClock(10, 30)} · 2 same target`)
  expect(hourSummary([point('A', start, { target: original }), point('B', start, { target: original })], zone, now)).toBeUndefined()
})

it('keeps same-label members separate and opens the exact clicked occurrence', async () => {
  const local = point('Review')
  const second = point('Check')
  const name = point('Notes', start, { target: { ...editor, id: 'other-editor' } })
  const remote = point('Peer', start, { targetHostId: 'studio' })
  const send = point('Send', start, { target: { ...editor, kind: 'mote' }, assignment: { kind: 'group' } })
  const selected = vi.fn()
  await dom.render(<MemberDay items={[local, name, remote, send, second]} zone={zone} now={now}
    onChoose={selected} hostName={() => 'This Mac'} />)
  const rows = Array.from(dom.container.querySelectorAll('section'))
  expect(rows.map(row => row.querySelectorAll('button').length)).toEqual([2, 1, 1, 1])
  expect(rows[0]!.textContent).toMatch(new RegExp(`Editorial.*editor.*${fixtureClock(10, 30)}.*Review.*2 at the same time.*Check`))
  expect(rows[1]!.textContent).toContain('other-editor')
  expect(rows[2]!.textContent).toContain('studio')
  expect(rows[3]!.textContent).toContain('Group assignment by Editorial')
  await dom.click('button[aria-label*="Check"]')
  expect(selected).toHaveBeenCalledOnce()
  expect(selected.mock.calls[0]![0]).toBe(second.row)
  expect(selected.mock.calls[0]![1]).toBe(second.slot)
})

it('shows both offsets across the autumn clock change and preserves non-plan evidence', async () => {
  const first = fixtureEpoch(20758, 19800), second = first + 3_600_000
  const eastern = 'America/New_York'
  const early = point('Early', first), late = point('Late', second)
  expect(hourSummary([early, late], eastern, first - 1)).toBeUndefined()
  await dom.render(<MemberDay items={[early, late, point('Pending', second, { forecastBlocked: true })]}
    zone={eastern} now={first - 1} hostName={row => row.ref.hostId} onChoose={vi.fn()} />)
  const labels = Array.from(dom.container.querySelectorAll('button'), button => button.textContent)
  expect(labels).toEqual([`${fixtureClock(1, 30)} -${fixtureClock(4, 0)}Early`, `${fixtureClock(1, 30)} -${fixtureClock(5, 0)}Late`, `${fixtureClock(1, 30)} -${fixtureClock(5, 0)}PendingUnconfirmed`])
})

it('keeps one visible point and one Host lookup when a compact rule grows to every minute of the day', async () => {
  const date = DateTime.fromMillis(start, { zone }).startOf('day')
  const at = date.toMillis()
  const host = vi.fn(() => 'This Mac')
  const select = vi.fn()
  for (const count of [2, 1440]) {
    const { row, slot } = point('Pulse', at)
    row.occurrences = [{ ...slot, kind: 'projected', repeat: { everyMs: 60_000, count } }]
    const calendar = teamCalendar([row], [date], new Map(), { agent: true, mote: true, original: true, heartbeat: false }, at - 1)
    const day = calendar.days.get(date.toISODate()!)!
    expect(day.planned).toBe(count)
    host.mockClear()
    await dom.render(<MemberDay items={day.items} zone={zone} now={at - 1} hostName={host} onChoose={select} />)
    expect(host).toHaveBeenCalledOnce()
    expect(dom.container.querySelectorAll('button')).toHaveLength(1)
    expect(dom.container.querySelector('button')?.textContent).toContain('×' + count.toLocaleString())
    await dom.click('button')
    expect(select).toHaveBeenLastCalledWith(row, day.items[0]!.slot)
  }
})

it('compares both morning hours from the team week, grouping locally and opening the chosen plan', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(now)
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  useAppStore.setState({ config: { ...composerConfig, automation: { calendarTimezone: zone } } })
  const rows = [
    point('Brief', start - 900_000, { target: { kind: 'mote', id: 'news', label: 'Desk' }, homeRef: 'news' }),
    point('Review'), point('Check'),
    point('Invoice', start + 2_700_000), point('Report', start + 3_600_000), point('Publish', start + 4_500_000),
  ].map(item => item.row)
  const list = vi.spyOn(api.automation, 'workspace').mockImplementation((async (_host, method, input) => {
    if (method !== 'automation.list') throw new Error('Viewing a day must not edit a rule')
    const query = parseAutomationParams('automation.list', input)
    const page = { rows, asOf: now, coverage: [{ source: 'timing', state: 'complete' }] }
    return { ...parseAutomationResult('automation.list', page, query, 'local'), ownerRuntimeId: 'runtime' }
  }) as typeof api.automation.workspace)
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  const ten = `[data-calendar-hour="${fixtureDay(20817)}:10"]`
  const eleven = `[data-calendar-hour="${fixtureDay(20817)}:11"]`
  expect(dom.container.querySelector(ten)?.textContent).toContain(`${fixtureClock(10, 30)} · 2 same target`)
  expect(dom.container.querySelector(eleven)?.textContent).toContain('+2 more')
  await dom.click(ten)
  const members = '[data-surface-mode="members"]'
  await dom.click(members)
  const plans = () => Array.from(dom.container.querySelectorAll('.team-calendar__members button'), item => item.textContent)
  expect(plans()).toEqual([`${fixtureClock(10, 15)}Brief`, `${fixtureClock(10, 30)}Review2 at the same time`, `${fixtureClock(10, 30)}Check2 at the same time`])
  await dom.click('.team-calendar__members button[aria-label*="Check"]')
  const selected = '.team-calendar__members button[aria-pressed=true]'
  expect(dom.container.querySelectorAll(selected)).toHaveLength(1)
  expect(dom.container.querySelector(selected)?.textContent).toContain('Check')
  expect(dom.container.querySelector('.aw-detail')?.textContent).toMatch(new RegExp(`Check.*${fixtureClock(10, 30)}.*Editorial`))
  await dom.click('.aw-detail-back button')
  expect(dom.container.querySelector(selected)).toBeNull()
  await dom.click('.team-calendar__back')
  expect(document.activeElement).toBe(dom.container.querySelector(ten))
  await dom.click(members)
  expect(plans().slice(3)).toEqual([`${fixtureClock(11, 15)}Invoice`, `${fixtureClock(11, 30)}Report`, `${fixtureClock(11, 45)}Publish`])
  expect(list).toHaveBeenCalledOnce()
  expect(dom.draft()).toBe('Keep my draft')
})
