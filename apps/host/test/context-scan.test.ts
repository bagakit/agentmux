import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import type { ContextSignal, UserContextParamsMap } from '@agentmux/core'
import { fixture, person, ref, source, target } from './helpers/context-heartbeat.js'

const main = { ...person, agent: { hostId:'local', agentSessionId:'private' } }
const scan = { ...ref, stream:'personal-trajectory' }
const denied = { code:'CONTROL_PERMISSION_DENIED' }
const changed = { code:'INVALID_CONTROL_REQUEST' }
const message = (id:string,at:number,changes?:Partial<ContextSignal>):ContextSignal =>
  ({ id, at, kind:'text',text:id,senderId:'sender',...changes })

function archive() {
  const f = fixture()
  let page = 0
  const read = (more: Partial<UserContextParamsMap['context.scan']> = {}) =>
    f.host.owner.call('context.scan',{...scan,...more},main)
  const commit = (input:UserContextParamsMap['context.commit-scan']) => f.host.owner.call('context.commit-scan',input,main)
  const grant = (subscriptionId:string, channelId = source.channelId, read:'full'|'metadata' = 'full') =>
    f.host.owner.call('context.subscribe',{ subscriptionId, source:{...source,channelId}, userId:'local',target,
      scope:{ read,range:{from:1,to:1000} } },person)
  async function append(events:ContextSignal[], channelId = source.channelId) {
    const original = {...source,channelId}
    await f.host.owner.call('context.source',{source:original,enabled:true,retention:'full',createOnly:true},person)
    f.collect.mockResolvedValueOnce({events,cursor:String(++page),more:false})
    expect((await f.host.owner.call('context.collect',{source:original},person)).issue).toBeNull()
  }
  return { f, read, commit, grant, append }
}

it('scans arrivals instead of sent time, even for a later grant over an earlier archive and after review', async () => {
  const {f,read,commit,grant,append} = archive()
  await append([message('earliest-archive',2)],'new')
  await append([message('yesterday',800),message('today',900),message('outside',1000)])
  await grant(ref.subscriptionId)
  const reviewed = await f.host.owner.call('context.events',{...ref,after:0},main)
  const mark = reviewed.events.at(-1)!.sequence
  await f.host.owner.call('context.review',{...ref,sequence:mark},main)
  const first = await read({limit:1})
  expect(first.subscription.pending).toBe(false)
  expect(first.progress).toBe(0)
  expect(first.events.map(e=>e.id)).toEqual(['yesterday'])
  expect((await read({limit:1})).receipt).toEqual(first.receipt)
  const second = await read({after:first.next!})
  expect(second.events.map(e=>e.id)).toEqual(['today'])
  await expect(commit(second.receipt!)).rejects.toMatchObject(changed)
  const saved = await commit(first.receipt!)
  expect(await commit(first.receipt!)).toEqual(saved)
  await expect(commit({...first.receipt!,count:2})).rejects.toMatchObject(changed)
  await expect(commit({...first.receipt!,after:1})).rejects.toMatchObject(changed)
  f.changeMain('private')
  await expect(commit(first.receipt!)).rejects.toMatchObject(changed)
  const refreshed = await read()
  f.reopen()
  expect((await read()).events).toEqual(second.events)
  await commit(refreshed.receipt!)
  expect(await read()).toMatchObject({progress:mark,events:[],receipt:null})
  await append([message('old-backfill',20),message('today',900)])
  const older = await read()
  expect(older.events.map(e=>e.id)).toEqual(['old-backfill'])
  expect(older.receipt!.through).toBeGreaterThan(mark)
  await commit(older.receipt!)
  expect((await read()).subscription.reviewed).toBe(mark)
  expect((await read({stream:'independent'})).events).toHaveLength(3)
  await grant('another','new')
  const later = await read({subscriptionId:'another'})
  expect(later.events[0]!.id).toBe('earliest-archive')
  expect(later.receipt!.through).toBeLessThan(mark)
  expect(f.collect).toHaveBeenCalledTimes(3)
  expect(f.send).not.toHaveBeenCalled()
})

it('rejects altered and stale pages, then revisits edits and recalls without redelivering duplicates', async () => {
  const {read,commit,grant,append} = archive()
  await grant(ref.subscriptionId)
  await append([message('a',40),message('b',80)])
  const first = (await read()).receipt!
  await expect(commit({...first,stream:'other'})).rejects.toMatchObject(changed)
  await expect(commit({...first,through:first.through+1})).rejects.toMatchObject(changed)
  await append([message('a',40,{text:'revision',updatedAt:90,edited:true})])
  await expect(commit(first)).rejects.toMatchObject(changed)
  const edited = await read()
  expect(edited.events.map(e=>e.id)).toEqual(['b','a'])
  await commit(edited.receipt!)
  await append([message('a',40,{text:'revision',updatedAt:90,edited:true})])
  expect((await read()).receipt).toBeNull()
  await append([message('a',40,{text:'',deleted:true,updatedAt:95})])
  expect((await read()).events).toMatchObject([{id:'a',deleted:true}])
})

it('respects private Main, pause and revoke, and exposes only the granted detail', async () => {
  const {f,read,commit,grant,append} = archive()
  await grant(ref.subscriptionId,source.channelId,'metadata')
  await append([message('item',12,{text:'private-content'})])
  const page = await read()
  expect(JSON.stringify(page)).not.toContain('private-content')
  const receipt = page.receipt!
  const owner = f.host.owner
  for (const caller of [person,{...main,agent:{...main.agent,agentSessionId:'thread'}}]) {
    await expect(owner.call('context.scan',scan,caller)).rejects.toMatchObject(denied)
    await expect(owner.call('context.commit-scan',receipt,caller)).rejects.toMatchObject(denied)
  }
  f.changeMain('private')
  await expect(commit(receipt)).rejects.toMatchObject(changed)
  const current = await read()
  await owner.call('context.delivery',{...ref,target,expectedRevision:0,receiving:false},person)
  await expect(read()).rejects.toMatchObject(denied)
  await expect(commit(current.receipt!)).rejects.toMatchObject(denied)
  await owner.call('context.delivery',{...ref,target,expectedRevision:1,receiving:true},person)
  await expect(commit(current.receipt!)).rejects.toMatchObject(denied)
  const final = await read()
  expect(final.progress).toBe(0)
  await owner.call('context.revoke',ref,person)
  await expect(commit(final.receipt!)).rejects.toMatchObject(denied)
  await expect(read()).rejects.toMatchObject(denied)
})

it('does not lose a page on quota rollback, or allow competing processing to skip work', async () => {
  const {f,read,commit,grant,append} = archive()
  await grant(ref.subscriptionId)
  await append(Array.from({length:25},(_,i)=>message('id-'+i,100+i)))
  const page = await read({limit:20})
  const competing = await read({limit:1})
  f.reopen(1)
  await expect(commit(page.receipt!)).rejects.toMatchObject({code:'CONTROL_UNAVAILABLE'})
  expect((await read()).progress).toBe(0)
  f.reopen()
  const outcomes = await Promise.allSettled([commit(competing.receipt!),commit(page.receipt!)])
  expect(outcomes.map(r=>r.status).sort()).toEqual(['fulfilled','rejected'])
  const position = (await read()).progress
  expect(position).toBe(outcomes[0]!.status==='fulfilled' ? competing.receipt!.through : page.receipt!.through)
})

it('restarts subscription discovery on every pass and stores only one checkpoint per independent stream', async () => {
  const {f,read,grant,append,commit} = archive()
  const list = (after?:string) => f.host.owner.call('context.ls',{target,...(after && {after})},main)
  await append([message('older',1)],'older')
  for (let n=0;n<51;n++) await grant('s-'+n,'room-'+n)
  const page = await list()
  expect(page.subscriptions).toHaveLength(50)
  expect((await list(page.next!)).subscriptions).toHaveLength(1)
  await grant('a-new','older')
  expect((await list()).subscriptions[0]!.subscriptionId).toBe('a-new')
  const prior = await read({subscriptionId:'a-new'})
  expect(prior.events).toHaveLength(1)
  await commit(prior.receipt!)
  await grant(ref.subscriptionId)
  for (let batch=0;batch<3;batch++) {
    await append(Array.from({length:20},(_,i)=>message('item-'+batch+'-'+i,100+i)))
    const latest = await read({limit:20})
    expect(latest.events).toHaveLength(20)
    expect(latest.contexts).toHaveLength(20)
    expect(latest.next).toBeNull()
    await commit(latest.receipt!)
  }
  const db = new DatabaseSync(f.path,{readOnly:true})
  try {
    expect(db.prepare('SELECT COUNT(*) AS n FROM context_scans').get()?.n).toBe(2)
  } finally { db.close() }
  expect(f.collect).toHaveBeenCalledTimes(4)
})
