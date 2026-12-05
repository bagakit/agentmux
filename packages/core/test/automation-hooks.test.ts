import { expect, it } from 'vitest'
import { AGENTMUX_CLI_SKILL, agentMuxCliGroupHelp, agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { agentMuxModuleSkill } from '../src/agentmux-cli-module-skills.js'
import { parseAutomationHookParams as request, parseAutomationHookResult as receipt } from '../src/automation-hooks.js'

const target = { spaceId: 'space', zoneId: 'home', expectedResource: {
  workspaceId: '__scratch__', workspacePath: '/home/scratch', hostId: 'local'
} }
const interval = { target, from: 10, to: 50 }
const rule = { target, subscriptionId: 'alpha', enabled: true }
const applied = { subscriptionId: 'alpha', enabled: true, source: { adapterId: 'example', accountId: 'user', channelId: 'channel' } }
const event = { id: 3, at: 20, subscriptionId: 'alpha', through: 17, scheduleId: 'original', submissionId: 'input' }

it('discovers separate Automation controls and the read-only calendar projection', () => {
  expect(AGENTMUX_CLI_SKILL).toContain('automation')
  expect(agentMuxModuleSkill('automation')).toContain('amux schedule --skill')
  for (const action of ['hooks', 'hook', 'history']) {
    expect(agentMuxCliGroupHelp('automation')).toContain('automation ' + action)
    expect(agentMuxCommandHelp('automation.' + action)).toContain('--input FILE|-')
  }
  expect(agentMuxCommandHelp('automation.hook', 'full')).toContain('Local user only')
})

it('binds the returned rule to the requested subscription and rejects grants or forged receipts', () => {
  expect(request('automation.hook', rule)).toEqual(rule)
  for (const extra of [{ enabled: 1 }, { source: applied.source }, { caller: 'user' }, { text: 'act' },
    { target: { ...target, expectedResource: { ...target.expectedResource, hostId: 'remote' } } }])
    expect(() => request('automation.hook', { ...rule, ...extra })).toThrow()
  expect(receipt('automation.hook', applied, rule)).toEqual(applied)
  for (const extra of [{ subscriptionId: 'other' }, { enabled: false }, { secret: 'token' }])
    expect(() => receipt('automation.hook', { ...applied, ...extra }, rule)).toThrow()
  expect(receipt('automation.hooks', { hooks: [applied], next: 'alpha' }, { target }).hooks).toEqual([applied])
  expect(() => receipt('automation.hooks', { hooks: [applied], next: 'alpha' }, { target, after: 'alpha' })).toThrow()
})

it('preserves exact half-open windows and bounds per-page events without mixing counts and details', () => {
  const input = { ...interval, before: 4, limit: 1 }
  expect(request('automation.history', input)).toEqual(input)
  const page = { events: [event], next: 3, buckets: [] }
  expect(receipt('automation.history', page, input)).toEqual(page)
  for (const extra of [{ to: 10 }, { limit: 51 }, { before: 0 }, { bucketStarts: [10], before: 5 },
    { bucketStarts: [10, 10] }, { bucketStarts: [10, 50] }, { bucketStarts: [20] }, { bucketStarts: [] }])
    expect(() => request('automation.history', { ...interval, ...extra })).toThrow()
  for (const extra of [{ id: 4 }, { at: 50 }, { at: 9 }, { subscriptionId: '' }, { through: 0 }, { text: 'private' }])
    expect(() => receipt('automation.history', { ...page, events: [{ ...event, ...extra }] }, input)).toThrow()
  expect(() => receipt('automation.history', { ...page, next: 2 }, input)).toThrow()
  const summary = request('automation.history', { ...interval, bucketStarts: [10, 30] })
  const bucket = { from: 10, count: 2, firstAt: 10, lastAt: 29 }
  const counts = { events: [], next: null, buckets: [bucket] }
  expect(receipt('automation.history', counts, summary)).toEqual(counts)
  expect(() => receipt('automation.history', counts, input)).toThrow()
  expect(() => receipt('automation.history', page, summary)).toThrow()
  for (const extra of [{ from: 11 }, { count: 0 }, { lastAt: 30 }, { firstAt: 9 }])
    expect(() => receipt('automation.history', { ...counts, buckets: [{ ...bucket, ...extra }] }, summary)).toThrow()
})
