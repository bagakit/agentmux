import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { fixture, identity, other, person, ref, source, target } from './helpers/context-heartbeat.js'

it('coalesces unread arrivals on confirmed heartbeats and persists each receipt without acknowledging or replaying', async () => {
  const f = fixture()
  await f.grant()
  f.batch('old')
  await f.tick('off')
  expect((await f.history()).events).toEqual([])
  await f.set(true)
  await f.tick('already-saved')
  expect((await f.history()).events).toEqual([])
  f.batch('first','second')
  await f.sync()
  await f.set(true) // Repeating enable cannot skip a newly committed page.
  expect((await f.history()).events).toEqual([])
  await Promise.all([f.tick('one'), f.tick('one')])
  const original = (await f.history()).events
  expect(original).toEqual([{ ...ref, scheduleId: 'schedule', submissionId: 'one', id: 1, through: 3, at: expect.any(Number) }])
  expect((await f.host.owner.call('context.events', ref, person)).subscription).toMatchObject({ reviewed: 0, pending: true })
  await f.tick('same-watermark')
  f.reopen()
  f.batch('after-restart')
  await f.tick('one')
  expect((await f.history()).events).toEqual(original)
  await f.tick('two')
  expect((await f.history()).events[0]).toMatchObject({ through: 4, submissionId: 'two' })
  f.batch('already-read')
  await f.sync()
  await f.host.owner.call('context.review',{...ref,sequence:5},person)
  await f.tick('reviewed')
  await f.set(false)
  f.batch('paused')
  await f.tick('off-again')
  await f.set(true)
  await f.tick('new-baseline')
  f.reopen()
  expect((await f.history()).events.map(e => e.through)).toEqual([4,3])
  expect(f.send).not.toHaveBeenCalled()
})

it('lists only active grants on the original Home, even across a full page, without creating a store on empty reads', async () => {
  const f = fixture()
  const list = (after?: string) => f.host.automationHooks.call('automation.hooks', { target, ...(after ? { after } : {}) }, person)
  expect(await list()).toEqual({ hooks: [], next: null })
  expect(await f.history()).toEqual({ events: [], next: null, buckets: [] })
  await expect(f.set(true)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(existsSync(f.path)).toBe(false)
  await f.grant('another', 'room', other)
  for (let i = 10; i <= 60; i++) await f.grant('s-' + i, 'room-' + i)
  await f.set(true, 's-60')
  const page = await list()
  expect(page.hooks).toHaveLength(50)
  expect(page.next).toBe('s-59')
  expect(await list(page.next!)).toEqual({ hooks: [{ subscriptionId: 's-60', enabled: true,
    context:{receiving:true,read:'full',retention:'full',archive:false}, source: { ...source, channelId: 'room-60' } }], next: null })
})

it('binds activation to an exact subscription, Home and local user and retains history after revocation', async () => {
  const f = fixture()
  await f.grant()
  await expect(f.set(true,ref.subscriptionId,other)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  await expect(f.set(true,ref.subscriptionId,{ ...target, expectedResource:{...target.expectedResource,hostId:'remote'} })).rejects.toThrow()
  await expect(f.host.automationHooks.call('automation.hook',{target,...ref,enabled:true},
    { ...person,agent:{hostId:'local',agentSessionId:'private'} })).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  await f.set(true)
  f.batch('candidate')
  expect(await f.tick('unknown',{lastOutcome:'unknown'})).toBe(false)
  expect(await f.tick('stale',{agentSessionId:'wrong'})).toBe(false)
  f.assertOwnAgent.mockRejectedValueOnce(new Error('external audience'))
  await expect(f.tick('private')).rejects.toThrow('external audience')
  expect(f.collect).not.toHaveBeenCalled()
  await f.tick('private')
  const original = await f.history()
  expect(original.events).toHaveLength(1)
  expect((await f.history({target:other})).events).toEqual([])
  f.changeMote('replaced')
  await expect(f.set(false)).rejects.toThrow()
  expect((await f.history()).events).toEqual([])
  f.changeMote(identity.moteId)
  await f.host.owner.call('context.revoke',ref,person)
  const db = new DatabaseSync(f.path)
  try { expect(db.prepare('SELECT subscription FROM context_hooks').all()).toEqual([]) }
  finally { db.close() }
  f.reopen()
  expect((await f.host.automationHooks.call('automation.hooks',{target},person)).hooks).toEqual([])
  await expect(f.set(true)).rejects.toThrow()
  f.batch('after-revocation')
  await f.tick('revoked')
  expect(await f.history()).toEqual(original)
  f.changeMote('replaced')
  expect((await f.history()).events).toEqual([])
})

it('a failed receipt transaction leaves the signal readable, other subscriptions checked and the same tick retryable', async () => {
  const f = fixture()
  await f.grant()
  await f.grant('second','room-2')
  await f.set(true)
  await f.set(true,'second')
  const db = new DatabaseSync(f.path)
  try {
    db.exec("CREATE TRIGGER fail_first BEFORE UPDATE ON context_hooks WHEN NEW.subscription='first' BEGIN SELECT RAISE(ABORT,'blocked position'); END")
    f.batch('a')
    await expect(f.tick('first-check')).rejects.toMatchObject({ code: 'AUTOMATION_HOOK_WRITE_UNCONFIRMED' })
    expect((await f.history()).events.map(event => event.subscriptionId)).toEqual(['second'])
    expect((await f.host.owner.call('context.events',ref,person)).events[0]?.id).toBe('a')
    db.exec('DROP TRIGGER fail_first')
    await f.tick('first-check')
    expect((await f.history()).events.map(event => event.subscriptionId)).toEqual(['first','second'])
  } finally { db.close() }
})

it('reads only the selected Home and visible window, with stable keyset pages and no write for a quiet check', async () => {
  const f = fixture()
  const now = vi.spyOn(Date,'now')
  await f.grant()
  await f.set(true)
  for (const at of [10,20,35]) {
    now.mockReturnValue(at)
    f.batch(String(at))
    await f.tick('tick-' + at)
  }
  const db = new DatabaseSync(f.path)
  try {
    db.exec(`INSERT INTO context_ready(scope,at,subscription,schedule,submission,through)
      SELECT 'unrelated',20,'other','outside',value,value FROM json_each('[${Array.from({length:2000},(_,i)=>i).join(',')}]')`)
    f.reopen()
    const traced = vi.spyOn(DatabaseSync.prototype,'prepare')
    const page = await f.history({from:10,to:35,limit:1})
    expect(page.events.map(event => event.at)).toEqual([20])
    expect(page.next).toBe(page.events[0]?.id)
    expect((await f.history({from:10,to:35,limit:1,before:page.next!})).events.map(event => event.at)).toEqual([10])
    const buckets = await f.history({from:10,to:40,bucketStarts:[10,20,30,32]})
    expect(buckets).toEqual({events:[],next:null,buckets:[
      {from:10,count:1,firstAt:10,lastAt:10},{from:20,count:1,firstAt:20,lastAt:20},{from:32,count:1,firstAt:35,lastAt:35}
    ]})
    const queries = traced.mock.calls.map(([sql])=>sql).filter(sql=>sql.includes('FROM context_ready'))
    traced.mockRestore()
    const plans = queries.map(sql=>db.prepare('EXPLAIN QUERY PLAN ' + sql).all().map(row=>String(row.detail)).join(' '))
    expect(plans).toEqual(['context_ready_page','context_ready_window','context_ready_page','context_ready_window']
      .map(index=>expect.stringMatching(new RegExp('SEARCH context_ready USING .*'+index))))
    expect(plans[0]).not.toContain('TEMP B-TREE')
    db.exec("CREATE TRIGGER no_update BEFORE UPDATE ON context_hooks BEGIN SELECT RAISE(ABORT,'unexpected write'); END")
    const before = db.prepare('PRAGMA page_count').get()
    await f.tick('same-content')
    expect(db.prepare('SELECT count(*) AS n FROM context_ready').get()?.n).toBe(2003)
    expect(db.prepare('PRAGMA page_count').get()).toEqual(before)
    expect((await f.history()).events.map(event => event.at)).toEqual([35,20,10])
  } finally { db.close() }
})

it('pages receipts for one grant within the original Home without reading other chats', async () => {
  const host = fixture()
  await host.grant()
  await host.set(true)
  const now = vi.spyOn(Date, 'now')
  for (const at of [20, 30, 10]) {
    now.mockReturnValue(at)
    host.batch(String(at))
    await host.tick('submission-' + at)
  }
  const database = new DatabaseSync(host.path)
  try {
    database.exec(`WITH RECURSIVE burst(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM burst WHERE n<10000)
      INSERT INTO context_ready(scope,at,subscription,schedule,submission,through)
      SELECT seed.scope,10,'another','many',n,n FROM burst CROSS JOIN (SELECT scope FROM context_ready LIMIT 1) seed`)
    const query = { ...ref, from: 10, to: 30, limit: 1 }
    const trace = vi.spyOn(DatabaseSync.prototype, 'prepare')
    const page = await host.history(query)
    expect(page.events.map(item => item.submissionId)).toEqual(['submission-10'])
    expect(page.next).toBe(page.events[0]!.id)
    const reads = trace.mock.calls.map(([sql]) => sql).filter(sql => sql.includes('FROM context_ready'))
    trace.mockRestore()
    expect(reads.map(sql => database.prepare('EXPLAIN QUERY PLAN ' + sql).all()[0]!.detail))
      .toEqual([expect.stringMatching(/SEARCH context_ready USING INDEX latest_subscription .*subscription=.*id</),
        expect.stringMatching(/SEARCH context_ready USING INDEX context_ready_subscription_window .*subscription=.*at>/)])
    host.reopen()
    const older = await host.history({ ...query, before: page.next! })
    expect(older.events.map(item => item.submissionId)).toEqual(['submission-20'])
    expect(older.next).toBeNull()
    expect((await host.history({ ...query, target: other })).events).toEqual([])
    expect((await host.history({ ...query, subscriptionId: 'missing' })).events).toEqual([])
    await host.host.owner.call('context.revoke', ref, person)
    expect(await host.history(query)).toEqual(page)
  } finally { database.close() }
})

it('seeks old and empty grant windows by time after one bounded page, even on a migrated busy journal', async () => {
  const owner = fixture()
  await owner.grant()
  await owner.set(true)
  owner.batch('seed')
  await owner.tick('seed')
  const database = new DatabaseSync(owner.path)
  try {
    database.exec(`DROP INDEX IF EXISTS context_ready_subscription_window;
      WITH RECURSIVE burst(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM burst WHERE n<10000)
      INSERT INTO context_ready(scope,at,subscription,schedule,submission,through)
      SELECT seed.scope,n,grantId,'busy',n,n FROM burst CROSS JOIN (SELECT scope FROM context_ready LIMIT 1) seed
      CROSS JOIN (SELECT 'first' AS grantId UNION ALL SELECT 'neighbor')`)
    owner.reopen()
    const trace = vi.spyOn(DatabaseSync.prototype, 'prepare')
    const plans = () => {
      const reads = trace.mock.calls.map(([sql]) => sql).filter(sql => sql.startsWith('SELECT') && sql.includes('FROM context_ready'))
      trace.mockClear()
      return reads.map(sql => String(database.prepare('EXPLAIN QUERY PLAN ' + sql).all()[0]!.detail))
    }
    const page = expect.stringMatching(/USING INDEX latest_subscription .*subscription=.*id</)
    const window = expect.stringMatching(/USING INDEX context_ready_subscription_window .*subscription=.*at>.*at</)
    const installed = () => !!database.prepare("SELECT 1 FROM sqlite_master WHERE name='context_ready_subscription_window'").get()
    expect((await owner.history({ ...ref, limit: 5 })).events.map(item => item.at)).toEqual([10000,9999,9998,9997,9996])
    expect(plans()).toEqual([page])
    expect(installed()).toBe(false)
    const query = { ...ref, limit: 5, from: 1, to: 7 }
    const early = await owner.history(query)
    expect(early.events.map(item => item.at)).toEqual([6,5,4,3,2])
    expect(plans()).toEqual([page, window])
    expect(installed()).toBe(true)
    expect((await owner.history({ ...query, before: early.next! })).events.map(item => item.at)).toEqual([1])
    expect(plans()).toEqual([page])
    expect((await owner.history({ ...ref, from: 0, to: 1, limit: 5 })).events).toEqual([])
    expect(plans()).toEqual([page, window])
    expect((await owner.history({ ...query, target: other })).events).toEqual([])
    expect(plans()).toEqual([])
    trace.mockRestore()
  } finally { database.close() }
})

it('seeks a dense receipt page by Home and ID without sorting the rest of the same period', async () => {
  const f = fixture()
  await f.grant()
  await f.set(true)
  f.batch('one')
  await f.tick('first')
  const db = new DatabaseSync(f.path)
  try {
    db.exec(`WITH RECURSIVE burst(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM burst WHERE n<10000)
      INSERT INTO context_ready(scope,at,subscription,schedule,submission,through)
      SELECT seed.scope,100,'first','many',n,n FROM burst CROSS JOIN (SELECT scope FROM context_ready LIMIT 1) seed`)
    const traced = vi.spyOn(DatabaseSync.prototype,'prepare')
    const first = await f.history({from:100,to:101})
    const older = await f.history({from:100,to:101,before:first.next!,limit:1})
    const reads = traced.mock.calls.map(([sql])=>sql).filter(sql=>sql.includes('FROM context_ready'))
    traced.mockRestore()
    expect(first.events).toHaveLength(20)
    expect(older.events.map(row=>row.id)).toEqual([first.next!-1])
    expect(reads).toHaveLength(2)
    for (const sql of reads) {
      const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all().map(step=>String(step.detail))
      expect(plan).toEqual([expect.stringMatching(/SEARCH context_ready USING INDEX context_ready_page .*scope=.*id</)])
    }
  } finally { db.close() }
})
