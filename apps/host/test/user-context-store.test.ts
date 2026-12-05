import { afterEach, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ContextSignal, UserContextCaller, UserContextChannel } from '@agentmux/core'
import { UserContext } from '../src/user-context.js'

const target = { spaceId: 'mote', zoneId: 'home', expectedResource: { hostId: 'local', workspaceId: 'homes', workspacePath: '/home' } }
const person = { assertCurrent: async () => {} }
const agent = { ...person, agent: { hostId: 'local',agentSessionId: 'private' } }
const source = { adapterId: 'test', accountId: 'alice', channelId: 'chat' }
const grant = { userId: 'local' as const, subscriptionId: 'one', source, target }
const ref = { subscriptionId: 'one' }
const op = { ...ref, operationId: 'approved' }
const message = (id: string): ContextSignal => ({ id, kind: 'text', senderId: 'bob', at: 1, text: 'a'.repeat(400) })
const page = (cursor: string, ...ids: string[]) => ({ cursor, more: false, events: ids.map(message) })
const disposers: (() => void)[] = []
afterEach(() => { for (const dispose of disposers.splice(0).reverse()) dispose() })
function fixture() {
  const root = mkdtempSync(join(tmpdir(),'user-context-')), path = join(root,'context.sqlite')
  disposers.push(() => rmSync(root,{ force: true, recursive: true }))
  const collect = vi.fn<UserContextChannel['collect']>().mockResolvedValue(page('p1','a','b'))
  const send = vi.fn<UserContextChannel['send']>(async (_source,_input,current) => {
    await current()
    return { messageId:'sent' }
  })
  let profile = { displayName: 'Alice', about: 'original', shareWithAgents: false }
  const open = () => new UserContext({ path, channels: [{ adapterId: 'test', collect, send }],
    authorize: async (t, c: UserContextCaller) => {
      if (c.agent && c.agent.agentSessionId !== 'private') throw new Error('external')
      return t.spaceId
    }, profile: async () => profile })
  let owner = open()
  disposers.push(() => owner.close())
  return { path, collect, send, get owner() { return owner }, share() { profile = { ...profile, shareWithAgents: true } },
    restart() { owner.close(); owner = open() } }
}

test('a durable page precedes its cursor, duplicates are ignored, independent consumption survives restart and source failure', async () => {
  const f = fixture()
  await f.owner.call('context.subscribe',grant,person)
  await f.owner.call('context.subscribe',{ ...grant,subscriptionId: 'two',target: { ...target,spaceId: 'another' } },person)
  await Promise.all([f.owner.call('context.sync',ref,agent),f.owner.call('context.sync',ref,agent)])
  expect(f.collect).toHaveBeenCalledTimes(1)
  const p = await f.owner.call('context.events',{ ...ref,limit: 1 },agent)
  expect(p.events[0]).toMatchObject({ id: 'a',text: 'a'.repeat(240),truncated: true })
  const sequence = p.next!
  expect((await f.owner.call('context.read',{ ...ref,sequence },agent)).event).toEqual(message('a'))
  await f.owner.call('context.review',{ ...ref,sequence },agent)
  f.restart()
  f.collect.mockRejectedValueOnce(new Error('secret provider failure')).mockResolvedValueOnce(page('p2','b','c'))
  expect((await f.owner.call('context.sync',ref,agent)).issue).toMatch(/unconfirmed/)
  expect((await f.owner.call('context.sync',ref,agent)).issue).toBeNull()
  expect(f.collect.mock.calls.map(x => x[1])).toEqual([null,'p1','p1'])
  expect((await f.owner.call('context.events',ref,agent)).events.map(e => e.id)).toEqual(['b','c'])
  expect((await f.owner.call('context.events',{ subscriptionId: 'two' },agent)).events.map(e => e.id)).toEqual(['a','b','c'])
  expect((await f.owner.call('context.ls',{target},agent)).subscriptions).toHaveLength(1)
  await expect(f.owner.call('context.review',{ ...ref, sequence: 900 },agent)).rejects.toThrow()
})

test('profile sharing, collection, grants and approval have separate authority. Revocation fences a late page and never revives on retry', async () => {
  const f = fixture()
  await expect(f.owner.call('context.subscribe',grant,agent)).rejects.toThrow()
  await f.owner.call('context.subscribe',grant,person)
  expect((await f.owner.call('context.profile',ref,agent)).profile).toBeNull()
  f.share()
  expect((await f.owner.call('context.profile',ref,agent)).profile?.displayName).toBe('Alice')
  await expect(f.owner.call('context.approve',{ ...op,source,text:'no' },agent)).rejects.toThrow()
  await expect(f.owner.call('context.approve',{ ...op,source:{ ...source,accountId:'different' },text:'no' },person)).rejects.toThrow()
  await expect(f.owner.call('context.send',op,agent)).rejects.toThrow()
  await f.owner.call('context.approve',{ ...op,source,text:'ok' },person)
  f.collect.mockImplementationOnce(async () => {
    await f.owner.call('context.revoke',ref,person)
    return page('bad','private')
  })
  await expect(f.owner.call('context.sync',ref,agent)).rejects.toThrow()
  expect((await f.owner.call('context.subscribe',grant,person)).active).toBe(false)
  expect((await f.owner.call('context.inspect',op,person)).status).toBe('revoked')
  await expect(f.owner.call('context.events',ref,agent)).rejects.toThrow()
  expect(f.send).not.toHaveBeenCalled()
  const db = new DatabaseSync(f.path,{readOnly:true})
  try { expect(db.prepare('SELECT count(*) AS n FROM signals').get()?.n).toBe(0) } finally { db.close() }
})

test('bind exact approved content and persist uncertainty before external I/O, including concurrent calls', async () => {
  const f = fixture()
  await f.owner.call('context.subscribe',grant,person)
  await f.owner.call('context.approve',{ ...op,source,text:'ok' },person)
  await expect(f.owner.call('context.approve',{ ...op,source,text:'changed' },person)).rejects.toThrow()
  f.send.mockRejectedValueOnce(new Error('expired credential'))
  await expect(f.owner.call('context.send',op,agent)).rejects.toThrow('No message was submitted')
  expect((await f.owner.call('context.inspect',op,person)).status).toBe('approved')
  const external = vi.fn()
  f.send.mockClear()
  f.send.mockImplementation(async (_source,_input,current) => {
    await current(); external()
    throw new Error('transport lost')
  })
  await Promise.all([f.owner.call('context.send',op,agent), f.owner.call('context.send',op,agent)])
  f.restart()
  expect((await f.owner.call('context.send',op,agent)).status).toBe('unknown')
  expect(external).toHaveBeenCalledTimes(1)
  expect(f.send.mock.calls[0]!.slice(0,2)).toEqual([source,{ operationId: op.operationId,text:'ok' }])
  f.send.mockImplementation(async (_source,_input,current) => {
    await current(); external()
    return { messageId:'sent' }
  })
  const second = { ...ref,operationId:'second' }
  await f.owner.call('context.approve',{ ...second,source,text:'new' },person)
  expect((await f.owner.call('context.send',second,agent)).messageId).toBe('sent')
  expect((await f.owner.call('context.send',second,agent)).status).toBe('sent')
  expect(external).toHaveBeenCalledTimes(2)
})

test('unrelated history remains off the page read and review write path', async () => {
  const f = fixture()
  await f.owner.call('context.subscribe',grant,person)
  await f.owner.call('context.sync',ref,agent)
  const db = new DatabaseSync(f.path)
  try {
    db.exec(`INSERT INTO channels(source) VALUES ('another');
      INSERT INTO signals(source,native,data) SELECT 'another',value,'unrelated'
      FROM json_each('[${Array.from({length:2000},(_,i)=>i).join(',')}]')`)
    const traced = vi.spyOn(DatabaseSync.prototype, 'prepare')
    const reads = await f.owner.call('context.events',ref,agent)
    const statements = traced.mock.calls.map(([sql]) => sql)
    traced.mockRestore()
    const pages = statements.filter(sql => sql.includes('FROM signals WHERE'))
    expect(pages).toHaveLength(1)
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + pages[0]).all('another',0,11)
    expect(plan.some(row => String(row.detail).includes('SEARCH signals USING INDEX by_channel'))).toBe(true)
    expect(reads.events).toHaveLength(2)
    await expect(f.owner.call('context.read',{ ...ref,sequence: 500 },agent)).rejects.toThrow()
    const before = db.prepare('PRAGMA page_count').get()
    await f.owner.call('context.review',{ ...ref,sequence: reads.events[1]!.sequence },agent)
    expect(db.prepare('PRAGMA page_count').get()).toEqual(before)
    expect(db.prepare('SELECT count(*) AS n FROM signals').get()?.n).toBe(2002)
    f.restart()
    expect((await f.owner.call('context.events',ref,agent)).subscription.pending).toBe(false)
    expect((await f.owner.call('context.events',{ ...ref,after:0 },agent)).events).toHaveLength(2)
  } finally { db.close() }
})
