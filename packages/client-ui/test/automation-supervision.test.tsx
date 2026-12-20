import { fixtureEpoch, fixtureClock } from '../../../test/fixture-values.mjs'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { Row } from '@agentmux/automation'
import { AutomationWorkbench, type AutomationWorkbenchProps } from '../src/automation'

const now = fixtureEpoch(20815, 28800)
const goal: Row = {
  ref: { kind: 'progress', hostId: 'local', agentId: 'agent', loopId: 'first' },
  target: { kind: 'agent', id: 'agent', label: 'Editorial' }, title: 'Proofread', origin: 'goal', goalId: 'proof',
  state: 'active', basis: '1', ruleLabel: 'Every hour', nextEligibleAt: now, actions: ['inspect'],
}

let root: ReturnType<typeof createRoot>
let element: HTMLDivElement

function show(rows: Row[], overrides: Partial<AutomationWorkbenchProps> = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
  act(() => root.render(<AutomationWorkbench
    hosts={[{ hostId: 'local', label: 'Desktop', page: { rows, coverage: [{ source: 'rules', state: 'complete' }], asOf: now } }]}
    calendarTimeZone="UTC" renderCalendar={() => null}
    onRefresh={vi.fn()} onManage={vi.fn()} onCreate={vi.fn()} {...overrides}
  />))
  act(() => element.querySelector<HTMLButtonElement>('[data-view="checks"]')!.click())
  return Array.from(element.querySelectorAll<HTMLButtonElement>('.aw-rule'))
}

afterEach(() => {
  act(() => root.unmount())
  element.remove()
  vi.unstubAllGlobals()
})

it('groups actual check times ahead of paused goals without losing uncertainty or the earlier receipt', () => {
  const paused: Row = { ...goal, state: 'paused', title: 'Publish', goalId: 'publish',
    ref: { kind: 'progress', hostId: 'local', agentId: 'agent', loopId: 'second' } }
  const rules = show([paused, { ...goal, inputUnconfirmed: true, last: { kind: 'delivered', at: now - 3600000 } }])
  const groups = element.querySelectorAll('.aw-results .aw-check-group')
  expect(Array.from(groups, el => el.textContent)).toEqual(['Goal supervision 2'])
  expect(rules[0]!.textContent).toMatch(new RegExp(`${fixtureClock(8, 0)}.*Proofread.*Input unconfirmed.*Delivered.*${fixtureClock(7, 0)}`))
  expect(rules[1]!.textContent).toMatch(/Paused.*Publish.*No record/)
  expect(rules[1]!.textContent).not.toContain(fixtureClock(8, 0))
  expect(rules[0]!.title).toContain('Goal loop')
  expect(rules[0]!.textContent).not.toContain('Goal loop')
  expect(rules[0]!.getAttribute('aria-description')).toBe('Goal loop')
})

it('retains recording versus delivery semantics within the shared event group and keyboard path', () => {
  const base: Row = {
    title: 'Watch', origin: 'subscription', homeRef: 'team', target: { kind: 'mote', id: 'team', label: 'Team' },
    ref: { kind: 'recording', hostId: 'local', homeRef: 'team', subscriptionId: 'rec' },
    ruleLabel: 'Mention', basis: '1', state: 'active', actions: ['inspect'],
  }
  const [record, message] = show([base, { ...base, title: 'Tell me',
    ref: { kind: 'event', hostId: 'local', homeRef: 'team', subscriptionId: 'send', event: 'mention' } }], { locale: 'zh-CN' })
  expect(element.querySelector('.aw-check-group')!.textContent).toBe('事件触发和记录 2')
  expect(record!.textContent).toMatch(/事件触发.*仅记录.*Watch/)
  expect(message!.textContent).toMatch(/事件触发.*事件规则.*Tell me/)
  expect(record!.hasAttribute('aria-description')).toBe(false)
  act(() => {
    record!.focus()
    record!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  })
  expect(document.activeElement).toBe(message)
})

it.each([true, false])('exposes one actionable identity with role-specific detail %s', (custom) => {
  const open = vi.fn()
  const link = (row: Row) => <button onClick={() => open(row.ref)}>{row.target.label}</button>
  const [rule] = show([goal], {
    renderAgentLink: link,
    renderDetail: custom ? row => <section>Receiver {link(row)}</section> : undefined,
  })
  expect(rule!.getAttribute('aria-description')).toBe('Editorial · Goal loop')
  act(() => rule!.click())
  const detail = element.querySelector('.aw-detail')!
  const entries = Array.from(detail.querySelectorAll('button')).filter(button => button.textContent === 'Editorial')
  expect(entries).toHaveLength(1)
  if (custom) expect(detail.textContent).toContain('Receiver Editorial')
  act(() => entries[0]!.click())
  expect(open).toHaveBeenCalledWith(goal.ref)
})
