import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import type { AutomationHookParamsMap, ContinuousProgressLoop, UserContextChannel } from '@agentmux/core'
import { motePresenceSourceId, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { createHostContext } from '../src/context/index.js'

const target = { spaceId: 'space', zoneId: 'home', expectedResource: { hostId: 'local', workspaceId: 'motes', workspacePath: '/homes' } }
const other = { ...target, spaceId: 'other' }
const source = { adapterId: 'fixture', accountId: 'person', channelId: 'room' }
const ref = { subscriptionId: 'first' }
const person = { assertCurrent: async () => {} }
const identity = { hostId: 'local', moteId: 'original' }
const main = { hostId: 'local', sessionId: 'private', displayWorkspaceId: 'space', groupId: 'group', tabId: 'tab', regionId: 'region' }
const managedSource = { sourceId: motePresenceSourceId(identity), revision: 'current' }
const cleanup: (() => void)[] = []
afterEach(() => { vi.restoreAllMocks(); for (const close of cleanup.splice(0)) close() })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'host-automation-')), path = join(root,'context.sqlite')
  let batch: string[] = [], mote = identity.moteId
  const collect = vi.fn<UserContextChannel['collect']>(async (_source, cursor, check) => {
    await check()
    return { cursor: String(Number(cursor)+1), more: false, events: batch.map(id =>
      ({ id, kind: 'text' as const, senderId: 'sender', at: 1, text: 'private body' })) }
  })
  const assertOwnAgent = vi.fn(async () => {})
  const send = vi.fn(async () => { throw new Error('No message dispatch') })
  const open = () => createHostContext({
    path, configurationPath: join(root,'configuration.json'), agentAudience: async () => ({ assertOwnAgent }),
    channels: [{ adapterId: source.adapterId, account: async () => source.accountId, collect, send }],
    main: {
      async readCurrentMoteMain(home) {
        return { target: home, identity: { ...identity, moteId: mote }, status: 'ready', current: main, roleRevision: managedSource.revision,
          documentRevision: null, resource: null, issue: null }
      },
      async assertCurrent() {}
    }
  })
  let host = open()
  cleanup.push(() => { host.close(); rmSync(root,{recursive:true,force:true}) })
  return {
    get host() { return host }, path, collect, send, assertOwnAgent,
    batch(...ids: string[]) { batch = ids },
    changeMote(id: string) { mote = id },
    reopen() { host.close(); host = open() },
    grant(subscriptionId = ref.subscriptionId, channelId = source.channelId, home = target) {
      return host.owner.call('context.subscribe', { subscriptionId, target: home, source: { ...source, channelId }, userId:'local' }, person)
    },
    sync() { return host.owner.call('context.sync', ref, person) },
    set(enabled: boolean, subscriptionId = ref.subscriptionId, home: MotePreferencesTarget = target) {
      return host.automationHooks.call('automation.hook', { target: home, subscriptionId, enabled }, person)
    },
    history(options: Partial<AutomationHookParamsMap['automation.history']> = {}) {
      return host.automationHooks.call('automation.history',{ target, from: 0, to: Number.MAX_SAFE_INTEGER, ...options },person)
    },
    tick(submissionId: string, override: Partial<ContinuousProgressLoop> = {}) {
      return host.heartbeat(target,{ loopId: 'schedule', status: 'active', hostId:'local', agentSessionId: main.sessionId, managedSource,
        lastOutcome:'sent', lastInputRef:{ managedSource, inputKey: { agentSessionId: main.sessionId, submissionId } },
        ...override } as ContinuousProgressLoop)
    }
  }
}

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
    source: { ...source, channelId: 'room-60' } }], next: null })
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
    expect(queries).toHaveLength(3)
    for (const sql of queries) {
      const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all()
      expect(plan.some(row=>String(row.detail).includes('SEARCH context_ready USING') && String(row.detail).includes('context_ready_window'))).toBe(true)
    }
    db.exec("CREATE TRIGGER no_update BEFORE UPDATE ON context_hooks BEGIN SELECT RAISE(ABORT,'unexpected write'); END")
    const before = db.prepare('PRAGMA page_count').get()
    await f.tick('same-content')
    expect(db.prepare('SELECT count(*) AS n FROM context_ready').get()?.n).toBe(2003)
    expect(db.prepare('PRAGMA page_count').get()).toEqual(before)
    expect((await f.history()).events.map(event => event.at)).toEqual([35,20,10])
  } finally { db.close() }
})
