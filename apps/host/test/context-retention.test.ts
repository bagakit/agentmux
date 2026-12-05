import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { fixture, person, target, other, ref, source } from './helpers/context-heartbeat.js'

afterEach(()=>vi.useRealTimers())
const policy={source,enabled:true,retention:'metadata' as const}
const native=(id:string)=>({kind:'text' as const,senderId:'speaker',id,at:Date.now(),text:'private-body',
  mentions:['person'],resources:['private-resource'],automationEvent:'mention' as const})
const rule={event:'mention',thread:'reuse',access:'hits',prompt:'Read the notification',debounceMs:0,maxWaitMs:30000,revision:0} as const
function setup() {
  vi.useFakeTimers()
  const f=fixture(true)
  const enable=(home=target,id=ref.subscriptionId)=>f.host.automationHooks.call('automation.hook',
    {target:home,subscriptionId:id,enabled:true,rule},person)
  const threads={dispatch:vi.fn(),isDispatching:()=>false,inspectOccurrence:vi.fn(),reconcileOccurrence:vi.fn(),readHistory:vi.fn()}
  f.host.runner.start({threads,resource:async()=>({path:'/homes'})})
  return {f,enable}
}
it('applies the current metadata ceiling before shared and Hook commits, including a stopped personal source',async()=>{
  const {f,enable}=setup()
  await f.grant()
  await enable()
  vi.setSystemTime(Date.now()+1)
  let resolve!:(value:{events:ReturnType<typeof native>[];cursor:string;more:boolean})=>void
  const page=new Promise<{events:ReturnType<typeof native>[];cursor:string;more:boolean}>(done=>{resolve=done})
  f.collect.mockImplementationOnce(async()=>page)
  const polling=f.host.runner.poll()
  await vi.advanceTimersByTimeAsync(0)
  expect(f.collect).toHaveBeenCalledOnce()
  await f.host.owner.call('context.source',{...policy,enabled:false},person)
  resolve({events:[native('hook')],cursor:'first',more:false})
  await polling
  f.batch('shared')
  await f.sync()
  const history=await f.host.owner.call('context.history',{source},person)
  expect(history.events.map(e=>[e.id,e.retained,e.text])).toEqual([['hook','metadata',''],['shared','metadata','']])
  const receiptId=(await f.history()).events[0]!.id
  const hit=await f.host.automationHooks.call('automation.hit',{target,receiptId,sequence:1},person)
  expect(hit.hit.issue).toMatch(/metadata/i)
  expect(hit.event).toBeUndefined()
  const db=new DatabaseSync(f.path)
  try {
    for (const table of ['signals','personal_signals','past_signals'])
      expect(JSON.stringify(db.prepare('SELECT data FROM '+table).all())).not.toMatch(/private|mentions|resources/)
  } finally { db.close() }
})

it('reads only opted-in personal sources without a Home and resumes or disables after reopen',async()=>{
  vi.useFakeTimers()
  const f=fixture()
  const manual=await f.host.owner.call('context.source',policy,person)
  await vi.advanceTimersByTimeAsync(60000)
  expect(f.collect).not.toHaveBeenCalled()
  f.batch('one')
  const auto=await f.host.owner.call('context.source',{...policy,continuous:true,expectedRevision:manual.revision},person)
  expect(auto.revision).not.toEqual(manual.revision)
  await vi.advanceTimersByTimeAsync(1000)
  expect(f.collect).toHaveBeenCalledTimes(1)
  expect((await f.host.owner.call('context.history',{source},person)).events[0]).toMatchObject({id:'one',text:''})
  f.reopen()
  f.batch('two')
  await vi.advanceTimersByTimeAsync(60000)
  expect(f.collect).toHaveBeenCalledTimes(2)
  expect(f.collect.mock.calls[1]![1]).toBe('1')
  await f.host.owner.call('context.source',{...policy,continuous:false},person)
  await vi.advanceTimersByTimeAsync(120000)
  expect(f.collect).toHaveBeenCalledTimes(2)
  expect(f.send).not.toHaveBeenCalled()
})

it('shares only identical in-flight cuts across Homes and keeps both original receipts and reading positions',async()=>{
  const {f,enable}=setup()
  await f.grant()
  await f.grant('second',source.channelId,other)
  await enable(); await enable(other,'second')
  let round=0
  f.collect.mockImplementation(async(_s,cursor,check)=>{
    await check()
    round++
    return {events:[native('shared-'+round)],cursor:String(Number(cursor)+1),more:false}
  })
  vi.setSystemTime(Date.now()+10)
  await f.host.runner.poll()
  expect(f.collect).toHaveBeenCalledTimes(1)
  const a=(await f.history()).events[0]!
  const b=(await f.history({target:other})).events[0]!
  expect(a.through).toBe(b.through)
  expect(b.id).not.toBe(a.id)
  await f.host.owner.call('context.review',{...ref,sequence:a.through},person)
  expect((await f.host.owner.call('context.events',{subscriptionId:'second'},person)).subscription.reviewed).toBe(0)
  await f.host.owner.call('context.revoke',ref,person)
  vi.setSystemTime(Date.now()+16000)
  await f.host.runner.poll()
  expect(f.collect).toHaveBeenCalledTimes(2)
  expect(f.collect.mock.calls[1]![1]).toBe('1')
  expect((await f.history({target:other})).events[0]?.through).toBeGreaterThan(b.through)
})

it('does not let a different activation boundary or account share a first page',async()=>{
  const {f,enable}=setup()
  await f.grant();await enable()
  vi.setSystemTime(Date.now()+1)
  await f.grant('second',source.channelId,other);await enable(other,'second')
  await f.grant('third','another');await enable(target,'third')
  await f.host.runner.poll()
  expect(f.collect).toHaveBeenCalledTimes(3)
})
