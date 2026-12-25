import { fixtureDay, fixtureClock } from '../../../test/fixture-values.mjs'
import { expect, it } from 'vitest'
import type { ContinuousProgressLoop } from '@agentmux/core'
import { automationDefaultName } from '../src/automation-default-name.js'
import { arrangement } from './automation-workspace-fixture.js'

it('keeps the complete task type and number within the public title limit', () => {
  const loop = arrangement('loop')
  const suffix = '的LOOP任务-100'
  const title = automationDefaultName(loop, '🔧'.repeat(80), 100)
  expect(title).toBe('🔧'.repeat(79 - Array.from(suffix).length) + '…' + suffix)
  expect(automationDefaultName(loop, '  发布助手  ', 2)).toBe('发布助手的LOOP任务-02')
  expect(automationDefaultName(loop, '~发布助手', 1)).toBe('~发布助手的LOOP任务-01')
  expect(automationDefaultName(loop, '发布助手', undefined)).toBeUndefined()
  expect(automationDefaultName({ ...loop, displayTitle: '核对发布说明' }, '发布助手', 1)).toBeUndefined()
  for (const label of [loop.loopId, loop.targetAgentId, loop.agentSessionId, loop.workspacePath,
    'file:///private/path', '~/workspace', 'C:\\private', '\\\\server\\team\\project', '..\\project', 'a\nb', '  ']) {
    expect(automationDefaultName(loop, label, 1)).toBeUndefined()
  }
})

it('distinguishes each historical calendar recurrence by its original civil date or cadence', () => {
  const loop = arrangement('calendar', { createdByAgent: { hostId: 'local', agentSessionId: 'creator' } })
  delete loop.everyMs
  const caption = (rule: Pick<NonNullable<ContinuousProgressLoop['calendar']>, 'kind' | 'date' | 'weekday' | 'day' | 'month'>) =>
    automationDefaultName({ ...loop, calendar: { ...rule, time: fixtureClock(9, 30), timezone: 'Asia/Shanghai',
      policies: { gap: 'skip', fold: 'earlier', monthEnd: 'clamp', overdue: 'latest' } } }, '发布助手', undefined)
  expect(caption({ kind: 'once', date: fixtureDay(20868) })).toBe(`发布助手 · ${fixtureDay(20868)} ${fixtureClock(9, 30)}`)
  expect(caption({ kind: 'daily' })).toBe(`发布助手 · 每天 ${fixtureClock(9, 30)}`)
  expect(caption({ kind: 'weekly', weekday: 7 })).toBe(`发布助手 · 每周日 ${fixtureClock(9, 30)}`)
  expect(caption({ kind: 'monthly', day: 31 })).toBe(`发布助手 · 每月31日 ${fixtureClock(9, 30)}`)
  expect(caption({ kind: 'yearly', month: 2, day: 29 })).toBe(`发布助手 · 每年2月29日 ${fixtureClock(9, 30)}`)
})
