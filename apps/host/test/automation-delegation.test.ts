import { DatabaseSync, StatementSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import type { UserContextCaller } from '@agentmux/core'
import { fixture, person, ref, source, target } from './helpers/context-heartbeat.js'

afterEach(() => vi.useRealTimers())
const main = { ...person, agent: { hostId: 'local', agentSessionId: 'private' } }
const denied = { code: 'CONTROL_PERMISSION_DENIED' }
const settings = { target, ...ref, enabled: true }
const fields = {
  event: 'mention', prompt: 'Review the request',
  revision: 0, debounceMs: 1000, maxWaitMs: 30000
} as const
const rule = { ...fields, thread: 'reuse' } as const
const self = { ...fields, destination: { kind: 'mote' } } as const
const hits = { ...rule, access: 'hits' } as const
const around = { ...rule, access: 'around' } as const
const delegate = { ...settings, delegated: true }

it.each([
  { scope: 'main', allowed: self, forbidden: [hits, around] },
  { scope: 'hits', allowed: hits, forbidden: [self, around] },
  { scope: 'around', allowed: around, forbidden: [self] }
] as const)('allows only the named $scope observation and protects the human takeover', async ({ scope, allowed, forbidden }) => {
  const f = fixture(true)
  await f.grant()
  const update = { ...delegate, delegatedObservation: scope }
  const hooks = f.host.automationHooks
  await expect(hooks.call('automation.hook', update, main)).rejects.toMatchObject(denied)
  expect((await hooks.call('automation.hook', update, person)).delegatedObservation).toBe(scope)
  for (const attempt of forbidden)
    await expect(hooks.call('automation.hook', { ...settings, rule: attempt }, main)).rejects.toMatchObject(denied)
  const saved = await hooks.call('automation.hook', { ...settings, rule: allowed }, main)
  expect(saved.rules).toEqual([{ ...allowed, enabled: true, revision: 1, managedByMain: true }])
  f.reopen()
  const reopened = f.host.automationHooks
  expect((await reopened.call('automation.hooks', { target, ...ref }, main)).hooks).toEqual([saved])
  const changed = { ...allowed, revision: 1, prompt: 'Stop until reviewed' }
  const off = await reopened.call('automation.hook', { ...settings, enabled: false, rule: changed }, main)
  expect(off.rules).toEqual([{ ...changed, enabled: false, revision: 2, managedByMain: true }])
  const taken = await reopened.call('automation.hook', { ...settings, rule: { ...hits, revision: 2 } }, person)
  expect(taken.rules).toEqual([{ ...hits, enabled: true, revision: 3 }])
  for (const replacement of [allowed, rule]) {
    await expect(reopened.call('automation.hook', { ...settings, rule: { ...replacement, revision: 3 } }, main))
      .rejects.toMatchObject(denied)
  }
  expect((await reopened.call('automation.hook', { ...settings, delegated: false }, person)).rules).toEqual(taken.rules)
})

it('never looks up another destination for Main and verifies the current private role for self', async () => {
  const f = fixture(true)
  const threads = { dispatch: vi.fn(), validateDestination: vi.fn(), isDispatching: () => false,
    inspectOccurrence: vi.fn(), reconcileOccurrence: vi.fn(), readHistory: vi.fn() }
  f.host.runner.start({ threads, resource: async () => ({ path: '/homes' }) })
  await f.grant()
  const hooks = f.host.automationHooks
  await hooks.call('automation.hook', { ...delegate, delegatedObservation: 'main' }, person)
  for (const destination of [{ kind: 'agent', agentId: 'member' }, { kind: 'thread', threadId: 'private' }] as const)
    await expect(hooks.call('automation.hook', { ...settings, rule: { ...fields, destination } }, main)).rejects.toMatchObject(denied)
  await expect(hooks.call('automation.hook', { ...settings, rule: self }, {
    ...person, agent: { hostId: 'local', agentSessionId: 'worker' }
  })).rejects.toMatchObject(denied)
  f.assertOwnAgent.mockRejectedValueOnce(Error('no longer private'))
  await expect(hooks.call('automation.hook', { ...settings, rule: self }, main)).rejects.toThrow('no longer private')
  expect(threads.validateDestination).not.toHaveBeenCalled()
  expect((await hooks.call('automation.hooks', { target }, person)).hooks[0]?.rules).toEqual([])
})

it('narrows only the affected Main rules and unsent batches, preserving count-only and narrower grants', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const f = fixture(true)
  const threads = { dispatch: vi.fn(), isDispatching: () => false, inspectOccurrence: vi.fn(), reconcileOccurrence: vi.fn(), readHistory: vi.fn() }
  f.host.runner.start({ threads, resource: async () => ({ path: '/homes' }) })
  await f.grant()
  const hooks = f.host.automationHooks
  await hooks.call('automation.hook', { ...delegate, delegatedObservation: 'around' }, person)
  const group = { ...hits, event: 'group' } as const, direct = { ...rule, event: 'direct' } as const
  for (const entry of [around, group, direct]) await hooks.call('automation.hook', { ...settings, rule: entry }, main)
  vi.setSystemTime(Date.now() + 5)
  f.collect.mockResolvedValueOnce({ cursor: '1', more: false, events: [around, group, direct].map(({ event }) =>
    ({ kind: 'text', senderId: 'author', id: event, at: Date.now(), text: 'request', automationEvent: event })) })
  await f.host.runner.poll()
  const states = async () => Object.fromEntries((await f.history()).events.map(({ execution }) => [execution!.event, execution!.status]))
  expect(await states()).toEqual({ mention: 'pending', group: 'pending', direct: 'pending' })
  const lower = await hooks.call('automation.hook', { ...delegate, delegatedObservation: 'hits' }, person)
  expect(lower.rules).toEqual(expect.arrayContaining([
    { ...around, enabled: false, revision: 2, managedByMain: true },
    { ...group, enabled: true, revision: 1, managedByMain: true },
    { ...direct, enabled: true, revision: 1 }
  ]))
  expect(await states()).toEqual({ mention: 'cancelled', group: 'pending', direct: 'pending' })
  const count = await hooks.call('automation.hook', delegate, person)
  expect(count).not.toHaveProperty('delegatedObservation')
  expect(await states()).toEqual({ mention: 'cancelled', group: 'cancelled', direct: 'pending' })
  await hooks.call('automation.hook', { ...settings, delegated: false }, person)
  expect(await states()).toEqual({ mention: 'cancelled', group: 'cancelled', direct: 'cancelled' })
  const restored = await hooks.call('automation.hook', { ...delegate, delegatedObservation: 'around' }, person)
  expect(restored.rules?.map(r => [r.enabled, r.revision])).toEqual([[false, 2], [false, 2], [false, 2]])
})

it('retires the accepted input on downgrade without erasing its receipt', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const f = fixture(true)
  const worker: UserContextCaller = { ...person, agent: { hostId: 'local', agentSessionId: 'worker', runId: 'run' } }
  const threads = {
    async dispatch(_work: unknown, _note: string, tick: { operationId: string }) {
      worker.agent!.submissionId = tick.operationId
      return { conversationId: 'thread', agentSessionId: 'worker', messageId: tick.operationId }
    },
    ownsInput: () => true, isDispatching: () => false, inspectOccurrence: vi.fn(), reconcileOccurrence: vi.fn(), readHistory: vi.fn(),
    executionFacts: async () => ({ delivery: 'terminal-confirmed', nativeResult: { state: 'unknown' } } as const)
  }
  f.host.runner.start({ threads, resource: async () => ({ path: '/homes' }) })
  await f.grant()
  const hooks = f.host.automationHooks
  const scope = { ...delegate, delegatedObservation: 'hits' } as const
  await hooks.call('automation.hook', scope, person)
  await hooks.call('automation.hook', { ...settings, rule: { ...hits, debounceMs: 0 } }, main)
  vi.setSystemTime(Date.now() + 1)
  f.collect.mockResolvedValueOnce({ cursor: '1', more: false, events: [
    { kind: 'text', senderId: 'author', id: 'a', at: Date.now(), text: 'body', automationEvent: 'mention' }
  ] })
  await f.host.runner.poll()
  await f.host.runner.poll()
  const latest = async () => (await f.host.owner.call('context.sharing', { source }, person)).items[0]!.latest!
  const receipt = await latest()
  expect(receipt.execution?.status).toBe('accepted')
  const read = () => hooks.call('automation.hit', { target, receiptId: receipt.id, sequence: 1 }, worker)
  expect((await read()).event?.text).toBe('body')
  await hooks.call('automation.hook', delegate, person)
  await expect(read()).rejects.toMatchObject(denied)
  await hooks.call('automation.hook', scope, person)
  await hooks.call('automation.hook', { ...settings, rule: { ...hits, revision: 2 } }, main)
  await expect(read()).rejects.toMatchObject(denied)
  expect(await latest()).toEqual(receipt)
})

it('opens an old count-only grant without a migration and removes the extension with its parent', async () => {
  const f = fixture(true)
  await f.grant()
  await f.host.automationHooks.call('automation.hook', delegate, person)
  const count = await f.host.automationHooks.call('automation.hook', { ...settings, rule }, main)
  const original = new DatabaseSync(f.path)
  try { original.exec('DROP TABLE hook_observation') } finally { original.close() }
  f.reopen()
  const hooks = f.host.automationHooks
  expect((await hooks.call('automation.hooks', { target }, main)).hooks).toEqual([count])
  const db = new DatabaseSync(f.path)
  try {
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name='hook_observation'").get()).toBeUndefined()
    for (const extra of [self, hits, around])
      await expect(hooks.call('automation.hook', { ...settings, rule: { ...extra, revision: 1 } }, main)).rejects.toMatchObject(denied)
    const scope = { ...delegate, delegatedObservation: 'main' } as const
    await hooks.call('automation.hook', scope, person)
    await hooks.call('automation.hook', { ...settings, rule: { ...self, revision: 1 } }, main)
    const revoked = await hooks.call('automation.hook', { ...settings, delegated: false }, person)
    expect(revoked.rules).toEqual([{ ...self, revision: 3, enabled: false, managedByMain: true }])
    expect(db.prepare('SELECT 1 FROM hook_observation').get()).toBeUndefined()
    await hooks.call('automation.hook', scope, person)
    await f.host.owner.call('context.revoke', ref, person)
    expect(db.prepare('SELECT 1 FROM hook_observation').get()).toBeUndefined()
  } finally { db.close() }
})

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
    const original = choice === 'hits' || choice === 'around' ? { ...rule, access: choice } : {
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
  await hooks.call('automation.hook', { ...delegate, delegatedObservation: 'around' }, person)
  await hooks.call('automation.hook', { ...settings, rule: hits }, main)
  const read = async () => {
    const get = vi.spyOn(StatementSync.prototype, 'get')
    const all = vi.spyOn(StatementSync.prototype, 'all')
    try {
      const page = await hooks.call('automation.hooks', { target, ...ref }, main)
      expect(page.hooks.map(h => h.subscriptionId)).toEqual([ref.subscriptionId])
      expect(page.hooks[0]).toMatchObject({ delegatedObservation: 'around', rules: [{ prompt: rule.prompt, managedByMain: true }] })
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
    const delegated = db.prepare('INSERT INTO hook_delegates VALUES (?)')
    const scoped = db.prepare("INSERT INTO hook_observation VALUES (?, 'main')")
    for (let i = 0; i < 5000; i++) {
      grant.run('unrelated-' + i, 'home-' + i, ref.subscriptionId)
      delegated.run('unrelated-' + i)
      scoped.run('unrelated-' + i)
      copy.run('other-' + i, 'unrelated-' + i, ref.subscriptionId)
    }
    db.exec('COMMIT')
    expect(await read()).toEqual(baseline)
    const trace = vi.spyOn(DatabaseSync.prototype, 'prepare')
    const lower = await hooks.call('automation.hook', delegate, person)
    const writes = trace.mock.calls.map(([sql]) => sql).filter(sql => /^\s*UPDATE\s+hook_batches\b/iu.test(sql))
    trace.mockRestore()
    expect(lower.rules).toMatchObject([{ enabled: false, revision: 2 }])
    const plan = writes.flatMap(sql => db.prepare('EXPLAIN QUERY PLAN ' + sql).all().map(row => String(row.detail)))
    const batches = plan.filter(step => /\bhook_batches\b/u.test(step))
    expect(batches.length).toBeGreaterThan(0)
    expect(batches.every(step => /SEARCH hook_batches .*rule=\?/u.test(step))).toBe(true)
  } finally { db.close() }
})
