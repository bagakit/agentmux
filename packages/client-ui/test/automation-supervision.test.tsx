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

it('separates a held input from the earlier submission, without warning on an ordinary pause', () => {
  const paused: Row = { ...goal, state: 'paused', title: 'Publish', goalId: 'publish', nextEligibleAt: undefined,
    ref: { kind: 'progress', hostId: 'local', agentId: 'agent', loopId: 'second' } }
  const rules = show([paused, { ...goal, state: 'paused', nextEligibleAt: undefined, checkPause: 'input-unconfirmed',
    last: { kind: 'submitted', at: now - 3600000 } }])
  const groups = element.querySelectorAll('.aw-results .aw-check-group')
  expect(Array.from(groups, el => el.textContent)).toEqual(['Review first 1', 'Goal supervision 1'])
  expect(rules[0]!.textContent).toMatch(new RegExp(`Paused.*Goal loop.*Proofread.*Check input.*Submitted.*${fixtureClock(7, 0)}`))
  expect(rules[1]!.textContent).toMatch(/Paused.*Publish.*No record/)
  expect(rules[1]!.textContent).not.toContain(fixtureClock(8, 0))
  expect(rules[1]!.getAttribute('aria-description')).toBe('Goal loop')
  act(() => rules[0]!.click())
  expect(element.querySelector('.aw-detail')!.textContent).toContain('Check the original input receipt')
})

it('keeps an unresolved first Goal input visible before any check was recorded', () => {
  const [rule] = show([{ ...goal, state: 'paused', nextEligibleAt: undefined, inputUnconfirmed: true }])
  expect(element.querySelector('.aw-check-group')!.textContent).toBe('Review first 1')
  expect(rule!.textContent).toContain('Initial input unconfirmed')
  act(() => rule!.click())
  const detail = element.querySelector('.aw-detail')!
  expect(detail.textContent).toContain('Open the original Goal to verify the first input')
  expect(detail.textContent).toContain('No record')
  expect(detail.textContent).not.toContain('Check due')
})

it('explains actionable pause reasons before the first receipt and keeps intentional pauses out of review', () => {
  const reasons = ['manual', 'goal-wait', 'source-disabled', 'preparation',
    'persistence-unconfirmed', 'execution-ended', 'source-changed', 'input-unconfirmed'] as const
  const rules = show(reasons.map(checkPause => ({ ...goal, title: checkPause, state: 'paused',
    nextEligibleAt: undefined, checkPause, ref: { kind: 'progress', hostId: 'local', agentId: 'agent', loopId: checkPause } })),
    { locale: 'zh-CN' })
  expect(element.querySelector('.aw-check-group')!.textContent).toBe('优先核对 4')
  expect(rules.slice(0, 4).map(rule => rule.querySelector('.aw-outcome')!.textContent))
    .toEqual(['保存结果未确认', '运行已结束', '来源已变更', '核对输入'])
  expect(rules.slice(4).map(rule => rule.querySelector('.aw-eta')!.textContent))
    .toEqual(['手动暂停', '等待目标', '来源已停用', '已暂停'])
  for (const [i, hint] of ['原主机实际保存的内容', '恢复方式', '来源发生了哪些变化', '原输入的接纳回执'].entries()) {
    act(() => rules[i]!.click())
    const detail = element.querySelector('.aw-detail')!
    expect(detail.textContent).toContain(hint)
    expect(detail.textContent).toContain('暂无记录')
    expect(detail.textContent).not.toContain('已到检查时间')
  }
})

it.each([['failed', 'failed attempt'], ['blocked', 'condition that blocked'], ['unknown', 'may have taken effect']] as const)(
  'explains the last %s receipt without declaring the Goal stalled', (kind, hint) => {
    const onManage = vi.fn(), onRefresh = vi.fn()
    const result: Row = { ...goal, last: { kind, at: now - 1 } }
    const [rule] = show([result], { onManage, onRefresh })
    act(() => rule!.click())
    const detail = element.querySelector('.aw-detail')!
    expect(detail.textContent).toContain(hint)
    expect(detail.textContent).not.toMatch(/stalled|succeeded/i)
    const [refresh, source] = detail.querySelectorAll<HTMLButtonElement>('.aw-check-actions button')
    act(() => refresh!.click())
    expect(onRefresh).toHaveBeenCalledOnce()
    expect(onManage).not.toHaveBeenCalled()
    act(() => source!.click())
    expect(onManage).toHaveBeenCalledWith(result)
  })

it('uses only current eligibility, not prior submissions, to label a due check', () => {
  const rows = show([goal, { ...goal, title: 'Upcoming', nextEligibleAt: now + 1, last: { kind: 'submitted', at: now - 1 },
    ref: { ...goal.ref, kind: 'progress', agentId: 'agent', loopId: 'next' } }])
  expect(rows[0]!.textContent).toMatch(/Check due.*Proofread.*No record/)
  expect(rows[1]!.textContent).not.toContain('Check due')
  expect(element.querySelector('.aw-check-group')!.textContent).toBe('Goal supervision 2')
})

it('never carries a due label forward from a Host that failed to refresh', () => {
  const [rule] = show([goal], { hosts: [{ hostId: 'local', label: 'Desktop', issue: 'Unavailable',
    page: { rows: [goal], coverage: [{ source: 'timing', state: 'complete' }], asOf: now + 1 } }] })
  expect(rule!.textContent).not.toContain('Check due')
  expect(rule!.textContent).toContain('No record')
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
