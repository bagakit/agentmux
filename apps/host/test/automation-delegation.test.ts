import { DatabaseSync, StatementSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { fixture, person, ref, target } from './helpers/context-heartbeat.js'

afterEach(() => vi.useRealTimers())
const main = { ...person, agent: { hostId: 'local', agentSessionId: 'private' } }
const denied = { code: 'CONTROL_PERMISSION_DENIED' }
const settings = { target, ...ref, enabled: true }
const rule = {
  event: 'mention', thread: 'reuse', prompt: 'Review the request',
  revision: 0, debounceMs: 1000, maxWaitMs: 30000
} as const

it.each(['hits', 'around', 'agent', 'mote', 'thread'] as const)(
  'preserves the human choice of %s and its pending event when Main sends a replacement without it',
  async choice => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const f = fixture(true)
    const threads = { dispatch: vi.fn(), validateDestination: vi.fn(), isDispatching: () => false,
      inspectOccurrence: vi.fn(), reconcileOccurrence: vi.fn(), readHistory: vi.fn() }
    f.host.runner.start({ threads, resource: async () => ({ path: '/homes' }) })
    await f.grant()
    const hooks = f.host.automationHooks
    await hooks.call('automation.hook', { ...settings, delegated: true }, person)
    const { thread, ...fields } = rule
    const original = choice === 'hits' || choice === 'around' ? { ...fields, thread, access: choice } : {
      ...fields, destination: choice === 'agent' ? { kind: choice, agentId: 'member-1' } :
        choice === 'thread' ? { kind: choice, threadId: 'internal-1' } : { kind: choice }
    }
    const saved = await hooks.call('automation.hook', { ...settings, rule: original }, person)
    vi.setSystemTime(Date.now() + 20)
    f.collect.mockResolvedValueOnce({ cursor: '1', more: false, events: [
      { kind: 'text', senderId: 'author', id: 'a', at: Date.now(), text: 'request', automationEvent: 'mention' }
    ] })
    await f.host.runner.poll()
    const before = await f.history()
    expect(before.events[0]?.execution?.status).toBe('pending')
    for (const enabled of [true, false]) {
      await expect(hooks.call('automation.hook', { ...settings, enabled,
        rule: { ...rule, revision: 1, prompt: 'Replacement' } }, main)).rejects.toMatchObject(denied)
    }
    expect((await hooks.call('automation.hooks', { target }, person)).hooks).toEqual([saved])
    expect(await f.history()).toEqual(before)
    const replaced = await hooks.call('automation.hook', { ...settings, rule: { ...rule, revision: 1 } }, person)
    expect(replaced.rules).toEqual([{ ...rule, enabled: true, revision: 2 }])
    expect((await f.history()).events[0]?.execution?.status).toBe('cancelled')
  })

it('checks only the named grant when unrelated conversations and rules accumulate', async () => {
  const f = fixture(true)
  await f.grant()
  const hooks = f.host.automationHooks
  await hooks.call('automation.hook', { ...settings, delegated: true }, person)
  await hooks.call('automation.hook', { ...settings, rule }, main)
  const read = async () => {
    const get = vi.spyOn(StatementSync.prototype, 'get')
    const all = vi.spyOn(StatementSync.prototype, 'all')
    try {
      const page = await hooks.call('automation.hooks', { target, ...ref }, main)
      expect(page.hooks.map(h => h.subscriptionId)).toEqual([ref.subscriptionId])
      expect(page.hooks[0]?.rules?.[0]?.prompt).toBe(rule.prompt)
      const rows = [...get.mock.results, ...all.mock.results].flatMap(r => r.value ? [r.value].flat() : [])
      return { rows: rows.length, bytes: Buffer.byteLength(JSON.stringify(rows)), queries: get.mock.calls.length + all.mock.calls.length }
    } finally { all.mockRestore(); get.mockRestore() }
  }
  const baseline = await read()
  expect(baseline.rows).toBeGreaterThan(0)
  const db = new DatabaseSync(f.path)
  try {
    db.exec('BEGIN')
    const grant = db.prepare(`INSERT INTO subscriptions(id,target,mote,source,grant_json)
      SELECT ?,?,mote,source,grant_json FROM subscriptions WHERE id=?`)
    const copy = db.prepare(`INSERT INTO hook_rules(id,subscription,event,body,start,managed)
      SELECT ?,?,event,body,start,managed FROM hook_rules WHERE subscription=?`)
    for (let i = 0; i < 5000; i++) {
      grant.run('unrelated-' + i, 'home-' + i, ref.subscriptionId)
      copy.run('other-' + i, 'unrelated-' + i, ref.subscriptionId)
    }
    db.exec('COMMIT')
  } finally { db.close() }
  expect(await read()).toEqual(baseline)
})
