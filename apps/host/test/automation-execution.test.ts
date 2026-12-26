import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ContinuousProgressLoopManager } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'
import { arrangement } from './automation-workspace-fixture.js'
import { createMoteScheduleThreads } from '../src/mote-schedule-threads.js'
import { AutomationRuntime } from '@agentmux/automation/runtime'
import { AutomationCatalog } from '../src/automation-catalog.js'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError, type AutomationHookRule, type ContextSignal } from '@agentmux/core'
import type { HookDestination } from '../src/automation-hook-runner.js'
import { fixture, other, person, ref, target, source } from './helpers/context-heartbeat.js'

afterEach(() => {vi.useRealTimers()})
const group:AutomationHookRule = { event:'group',prompt:'Review changes',thread:'shared',debounceMs:30000,maxWaitMs:40000,revision:0 }
const originalInput = (submissionId:string,agentSessionId='worker') =>
  ({ kind:'prompt' as const, agentSessionId, expectedRun:{runId:'original-run'}, submissionId })
const privateFields = {
  senderId:'private-sender-179', id:'private-message-291', text:'private-body-901',
  channelId:'private-chat-418', accountId:'private-account-783'
}
function live(accountId=source.accountId, runtime?: AutomationRuntime, channels?: Parameters<typeof fixture>[3]) {
  vi.useFakeTimers({toFake:['Date']})
  const f = fixture(true,accountId,undefined,channels,runtime)
  const dispatch = vi.fn<HookDestination['threads']['dispatch']>(async (_,__,tick,current,_report,_path,_authorize,_original,_agent,verify) => {
    await current()
    await verify!('worker')
    return {conversationId:'thread',agentSessionId:'worker',messageId:tick.operationId}
  })
  const threads = {dispatch,validateDestination:vi.fn(async()=>{}),isDispatching:vi.fn(()=>false),inspectOccurrence:vi.fn(),reconcileOccurrence:vi.fn(),readHistory:vi.fn()}
  const start = () => f.host.runner.start({threads,resource:async()=>({path:'/homes'})})
  const edit = (rule:AutomationHookRule=group,enabled=true) =>
    f.host.automationHooks.call('automation.hook',{...ref,target,enabled,rule},person)
  const advance = (ms:number) => vi.setSystemTime(Date.now()+ms)
  const poll = async(ms=0) => {advance(ms);await f.host.runner.poll()}
  const page = (events:ContextSignal[],more=false) =>
    f.collect.mockResolvedValueOnce({cursor:String(Date.now()),events,more})
  const message = (id:string,fields:Partial<ContextSignal>={}):ContextSignal => ({
    id,senderId:privateFields.senderId,kind:'text',text:privateFields.text,automationEvent:'group',at:Date.now(),...fields})
  start()
  return {f,threads,start,edit,advance,poll,page,message}
}

it('rejects document events on chat subscriptions before collection', async () => {
  const { f, edit } = live()
  await f.grant(ref.subscriptionId, privateFields.channelId)
  await expect(edit({ ...group, event: 'document' })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(f.collect).not.toHaveBeenCalled()
})

it('keeps approved native hits independent of history, Main heartbeat and review, with bounded debounce and restart',async()=>{
  const {f,threads,start,edit,advance,poll,page,message} = live(privateFields.accountId)
  await f.grant(ref.subscriptionId,privateFields.channelId)
  await edit()
  await edit({...group,event:'mention',thread:'reuse',debounceMs:0})
  expect(f.collect).not.toHaveBeenCalled()
  advance(100)
  const first = message(privateFields.id)
  page([message('old',{at:1}),message('mine',{senderId:privateFields.accountId}),first,first,
    message('native',{automationEvent:'mention'}),{id:'ignored',senderId:'other',text:'',kind:'text',at:Date.now()}],true)
  await poll()
  expect(f.collect.mock.calls[0]![4]).toEqual({automation:true,automationEvents:['group','mention']})
  const initial = (await f.history()).events
  expect(initial.map(e=>e.execution?.count)).toEqual([1,1])
  expect(threads.dispatch).not.toHaveBeenCalled()
  await f.host.owner.call('context.review',{...ref,sequence:initial[0]!.through},person)
  advance(20000)
  page([first,message('second')])
  await poll()
  expect(threads.dispatch.mock.calls[0]![0].thread).toBe('reuse')
  expect(threads.dispatch.mock.calls[0]![1]).toContain('mention')
  f.reopen(); start()
  page([])
  await poll(19999)
  expect(threads.dispatch).toHaveBeenCalledTimes(1)
  await poll(1)
  expect(threads.dispatch).toHaveBeenCalledTimes(2)
  const body = threads.dispatch.mock.calls[1]![1]
  expect(body).toContain(group.prompt)
  expect(body).toContain('2 events')
  const history = await f.history()
  expect(history.events.map(e=>e.execution?.status)).toEqual(['accepted','accepted'])
  expect(f.collect.mock.calls[0]![0]).toMatchObject({accountId:privateFields.accountId,channelId:privateFields.channelId})
  for (const value of Object.values(privateFields)) {
    for (const [,input] of threads.dispatch.mock.calls) expect(input).not.toContain(value)
    expect(JSON.stringify(history)).not.toContain(value)
  }
  expect(f.send).not.toHaveBeenCalled()
})

it.each(['live','sync','personal'])('does not fire a native message twice when %s collection restores the body', async path=>{
  const {f,threads,start,edit,advance,message,page,poll} = live()
  const policy = (retention:'metadata'|'full') => f.host.owner.call('context.source',{source,enabled:true,retention},person)
  const rule = {...group,thread:'reuse',event:'mention',debounceMs:0} as const
  await policy('metadata')
  // The same source is also watched by a second Home, whose next check is not due yet.
  await f.grant('second',source.channelId,other)
  await f.host.automationHooks.call('automation.hook',{target:other,subscriptionId:'second',enabled:true,rule},person)
  page([])
  await poll()
  await f.grant()
  await edit(rule)
  advance(20)
  const original = message('same',{automationEvent:'mention'})
  page([original])
  await poll()
  await poll()
  const [first] = (await f.history()).events
  expect(first?.execution).toMatchObject({status:'accepted',count:1})
  expect((await f.history({target:other})).events).toEqual([])
  expect((await f.host.owner.call('context.events',ref,person)).events).toMatchObject([{id:'same',text:'',retained:'metadata'}])
  await policy('full')
  if (path !== 'live') {
    const {automationEvent:_,...item} = original
    page([item])
    if (path === 'sync') await f.sync()
    else await f.host.owner.call('context.collect',{source},person)
  }
  f.reopen();start()
  advance(16000)
  const fresh = message('fresh',{automationEvent:'mention'})
  f.collect.mockResolvedValue({events:[original,fresh],more:false,cursor:'next'})
  await poll()
  await poll()
  const events = (await f.history()).events
  expect(events.map(e=>e.execution?.count)).toEqual([1,1])
  expect(events[1]).toEqual(first)
  expect((await f.history({target:other})).events.map(e=>e.execution?.count)).toEqual([2])
  const history = (await f.host.owner.call('context.events',ref,person)).events
  expect(history).toMatchObject([{id:'same',text:original.text},{id:'fresh',text:fresh.text}])
  expect(history[0]!.sequence).toBeGreaterThan(first!.through)
  const hits = (receiptId:number) => f.host.automationHooks.call('automation.hits',{target,receiptId},person)
  expect((await hits(first!.id)).items).toEqual([{sequence:first!.through,state:'unavailable',issue:expect.any(String)}])
  expect((await hits(events[0]!.id)).items).toMatchObject([{sequence:history[1]!.sequence,state:'current'}])
  expect(threads.dispatch).toHaveBeenCalledTimes(3)
})

it.each(['group','mention'] as const)('retains the %s batch mention restriction on restore but releases a plain edit', async event=>{
  const {f:sample,edit,advance,message,page,poll}=live()
  const main={...person,agent:{hostId:'local',agentSessionId:'private'}}
  await sample.host.owner.call('context.source',{source,enabled:true,retention:'metadata'},person)
  await sample.host.owner.call('context.subscribe',{...ref,source,target,userId:'local',scope:{read:'summary'}},person)
  await edit({...group,event})
  advance(10)
  const original=message('restored',{automationEvent:'mention'})
  page([original])
  await poll()
  const seen=await sample.host.owner.call('context.events',ref,main)
  expect(seen.events[0]).toMatchObject({sequence:1,retained:'metadata',text:''})
  expect((await sample.history()).events[0]?.execution).toMatchObject({event,count:1})
  if (event==='mention') {
    const legacy=new DatabaseSync(sample.path)
    try { legacy.exec('DROP TABLE IF EXISTS signal_summary_limits') } finally { legacy.close() }
  }
  sample.reopen()
  await sample.host.owner.call('context.source',{source,enabled:true,retention:'full'},person)
  const plain={...original}
  delete plain.automationEvent
  page([plain])
  await sample.sync()
  sample.reopen()
  const restored=await sample.host.owner.call('context.events',ref,main)
  expect.soft(restored.events[0]).toMatchObject({sequence:2,text:''})
  expect.soft((await sample.host.owner.call('context.item',{source,sequence:2},person)).event).toEqual(plain)
  page([{...plain,text:'edited',edited:true,updatedAt:original.at+1}])
  await sample.sync()
  expect((await sample.host.owner.call('context.events',ref,main)).events).toMatchObject([{sequence:3,text:'edited'}])
})

it('protects existing summaries and withdrawals before a Hook epoch read settles', async () => {
  const { f:sample, threads, edit, advance, page, poll, message } = live()
  const main = { ...person, agent: { hostId: 'local', agentSessionId: 'private' } }
  const read = async () => (await sample.host.owner.call('context.events',ref,main)).events
  await sample.host.owner.call('context.source',{source,enabled:true,retention:'full'},person)
  await sample.host.owner.call('context.subscribe',{...ref,source,target,userId:'local',scope:{read:'summary'}},person)
  await edit()
  advance(10)
  const shared = { id:'shared', at:Date.now(), kind:'text' as const, senderId:'writer', text:'shared text' }
  const removed = { ...shared, id:'removed', text:'withdrawn text' }
  const edited = { ...shared, id:'edited' }
  page([shared,removed,edited])
  await sample.sync()
  expect((await read()).map(row => row.text)).toEqual([shared.text,removed.text,edited.text])
  const entered = Promise.withResolvers<void>(), epoch = Promise.withResolvers<string>()
  const readInputEpoch = vi.fn(async () => 'current').mockImplementationOnce(() => {
    entered.resolve()
    return epoch.promise
  })
  Object.assign(threads,{readInputEpoch})
  const changes = vi.fn()
  const stop = new AbortController()
  sample.host.owner.watch(changes,() => {},stop.signal)
  const events: ContextSignal[] = [message('new'),{...shared,automationEvent:'mention'},
    {...removed,text:'',deleted:true},{...edited,text:'corrected',edited:true,updatedAt:edited.at+1}]
  page(events)
  const collecting = poll()
  try {
    await Promise.race([entered.promise,collecting.then(() => { throw Error('Missing input epoch observation') })])
    expect(await read()).toMatchObject([{id:'shared',text:''},{id:'removed',deleted:true,text:''},{id:'edited',text:'corrected'}])
    expect(changes).toHaveBeenCalledExactlyOnceWith({kind:'collection',source})
    expect((await sample.history()).events).toEqual([])
  } finally {
    epoch.reject(Error('Input store unavailable'))
    await collecting
    stop.abort()
  }
  expect(threads.dispatch).not.toHaveBeenCalled()
  const prior = sample.collect.mock.calls.at(-1)![1]
  page(events)
  await poll(30_000)
  expect(sample.collect.mock.calls.at(-1)![1]).toBe(prior)
  expect(readInputEpoch).toHaveBeenCalledTimes(2)
  expect((await sample.history()).events).toMatchObject([{execution:{count:2,status:'pending'}}])
  await poll(30_000)
  expect(threads.dispatch).toHaveBeenCalledOnce()
  expect(threads.dispatch.mock.calls[0]![2].inputEpoch).toBe('current')
})

it('retires private originals without publishing personal history while the Hook input store is unavailable', async () => {
  const { f, threads, edit, advance, page, poll, message } = live()
  await f.host.owner.call('context.source',{source,enabled:true,retention:'full'},person)
  await f.grant()
  await edit()
  advance(10)
  const removed = { id:'withdrawn', at:Date.now(), kind:'text' as const, senderId:'writer', text:'private text' }
  const edited = { ...removed, id:'edited' }
  page([removed,edited])
  await f.host.owner.call('context.collect',{source},person)
  const personal = async () => (await f.host.owner.call('context.history',{source},person)).events
  const shared = async () => (await f.host.owner.call('context.events',ref,person)).events
  const previous = await personal()
  expect(previous.map(row => row.id)).toEqual([removed.id,edited.id])
  expect(await shared()).toEqual([])
  const readInputEpoch = vi.fn().mockRejectedValueOnce(Error('Unavailable'))
  Object.assign(threads,{readInputEpoch})
  const events = [{...removed,text:'',deleted:true as const},{...edited,text:'corrected',edited:true as const,updatedAt:edited.at+1},message('new')]
  page(events)
  await poll()
  expect(readInputEpoch).toHaveBeenCalledOnce()
  expect(await personal()).toMatchObject([{id:removed.id,deleted:true,text:''},{id:edited.id,text:'corrected'}])
  for (const {sequence} of previous)
    await expect(f.host.owner.call('context.item',{source,sequence},person)).rejects.toMatchObject({code:'INVALID_CONTROL_REQUEST'})
  expect(await shared()).toEqual([])
  expect((await f.history()).events).toEqual([])
  page(events)
  await poll(30_000)
  expect(await shared()).toMatchObject([{id:removed.id,deleted:true},{id:edited.id,text:'corrected'},{id:'new'}])
  expect((await f.history()).events).toMatchObject([{execution:{count:1}}])
})

it.each(['edit','arrival'])('keeps a mixed live edit under the Context quota when the %s exceeds it, retaining withdrawal and cursor', async oversized => {
  const { f, start, edit, advance, page, poll, message } = live()
  await f.grant()
  await edit()
  advance(10)
  const edited = { id:'edited', at:Date.now(), kind:'text' as const, senderId:'writer', text:'original' }
  const removed = { ...edited, id:'withdrawn' }
  page([edited,removed])
  await f.sync()
  const quota = (await stat(f.path)).size + 8192
  f.reopen(quota)
  start()
  const large = 'x'.repeat(65536)
  const events = [{...edited,text:oversized==='edit' ? large : 'corrected',edited:true as const,updatedAt:edited.at+1},
    {...removed,text:'',deleted:true as const},message('new',{text:oversized==='arrival' ? large : 'fresh'})]
  page(events)
  await poll()
  const read = async () => (await f.host.owner.call('context.events',ref,person)).events
  expect(await read()).toMatchObject([{id:edited.id,text:edited.text},{id:removed.id,deleted:true,text:''}])
  expect((await stat(f.path)).size).toBeLessThanOrEqual(quota)
  expect((await f.history()).events).toEqual([])
  const prior = f.collect.mock.calls.at(-1)![1]
  f.reopen()
  start()
  page(events)
  await poll(30_000)
  expect(f.collect.mock.calls.at(-1)![1]).toBe(prior)
  expect(await read()).toMatchObject([{id:removed.id,deleted:true},
    {id:edited.id,...(oversized==='edit' ? {truncated:true} : {text:'corrected'})},{id:'new'}])
  expect((await f.history()).events).toMatchObject([{execution:{count:1}}])
})

it('keeps existing originals when a metadata group check confirms mentions on both archives',async()=>{
  const {f:sample,edit,advance,page,poll}=live()
  await sample.host.owner.call('context.source',{source,enabled:true,retention:'full'},person)
  await sample.host.owner.call('context.subscribe',{...ref,source,target,userId:'local',scope:{read:'summary'}},person)
  await edit()
  advance(10)
  const shared={id:'shared',at:Date.now(),kind:'text' as const,senderId:'writer',text:'shared text'}
  const personal={...shared,id:'personal',text:'personal text'}
  page([shared])
  await sample.sync()
  page([personal])
  await sample.host.owner.call('context.collect',{source},person)
  await sample.host.owner.call('context.source',{source,enabled:true,retention:'metadata'},person)
  page([{...shared,automationEvent:'mention',mentions:[source.accountId]},{...personal,automationEvent:'mention'}])
  await poll()
  const receipt=(await sample.history()).events[0]!
  expect(receipt.execution).toMatchObject({event:'group',count:2})
  sample.reopen()
  const events=await sample.host.owner.call('context.events',ref,person)
  expect.soft(events.events.map(row=>[row.sequence,row.text])).toEqual([[1,''],[3,'']])
  const hits=await sample.host.automationHooks.call('automation.hits',{target,receiptId:receipt.id},person)
  expect.soft(hits.items.map(hit=>hit.issue)).toEqual([expect.stringMatching(/withheld/i),expect.stringMatching(/withheld/i)])
  for (const [sequence,original] of [[1,shared],[3,personal]] as const)
    expect((await sample.host.owner.call('context.item',{source,sequence},person)).event).toEqual(original)
})

it('keeps a full-budget original and a same-page withdrawal when a private mention becomes shared',async()=>{
  const sample=fixture()
  await sample.host.owner.call('context.source',{source,enabled:true,retention:'full'},person)
  await sample.host.owner.call('context.subscribe',{...ref,source,target,userId:'local',scope:{read:'summary'}},person)
  const original={id:'large',at:10,kind:'text' as const,senderId:'writer',text:''}
  const restored={...original,senderName:'A'.repeat(100)}
  const remaining=131072-JSON.stringify(restored).length
  restored.text='"'.repeat(Math.floor(remaining/2))+'x'.repeat(remaining%2)
  expect(JSON.stringify(restored)).toHaveLength(131072)
  const prior={...original,text:restored.text,mentions:[source.accountId]}
  const removed={...original,id:'withdrawn',text:'previous'}
  sample.collect.mockResolvedValueOnce({cursor:'personal',more:false,events:[prior]})
  await sample.host.owner.call('context.collect',{source},person)
  sample.collect.mockResolvedValueOnce({cursor:'shared',more:false,events:[removed]})
  await sample.sync()
  sample.collect.mockResolvedValueOnce({cursor:'restored',more:false,events:[{...removed,text:'',deleted:true},restored]})
  await sample.sync()
  sample.reopen()
  const page=await sample.host.owner.call('context.events',ref,person)
  expect(page.events).toMatchObject([{id:removed.id,sequence:3,deleted:true,text:''},{id:original.id,sequence:4,text:'',truncated:false}])
  expect((await sample.host.owner.call('context.item',{source,sequence:4},person)).event).toEqual(restored)
  await expect(sample.host.owner.call('context.item',{source,sequence:2},person)).rejects.toMatchObject({code:'INVALID_CONTROL_REQUEST'})
})

it('checks retired versions by native identity even after unrelated history grows', async()=>{
  const {f,edit,advance,message,page,poll} = live()
  await f.grant()
  await edit(group)
  await f.host.owner.call('context.source',{source,enabled:true,retention:'metadata'},person)
  advance(20)
  const first = message('same')
  page([first])
  await poll()
  await f.host.owner.call('context.source',{source,enabled:true,retention:'full'},person)
  const db = new DatabaseSync(f.path)
  try {
    const sample = async (size:number) => {
      advance(16000)
      page([first,message('fresh-'+size)])
      const trace = vi.spyOn(DatabaseSync.prototype,'prepare')
      await poll()
      const reads = trace.mock.calls.map(([sql])=>sql).filter(sql=>/^\s*SELECT\b/iu.test(sql) && /\bpast_signals\b/iu.test(sql))
      trace.mockRestore()
      const plan = reads.flatMap(sql=>db.prepare('EXPLAIN QUERY PLAN '+sql).all().map(row=>String(row.detail)))
      expect(plan).toContainEqual(expect.stringMatching(/SEARCH past_signals .*source=\? AND <expr>=\?/u))
      expect(plan.some(step=>step.startsWith('SCAN '))).toBe(false)
      return reads.length
    }
    const before = await sample(0)
    db.exec(`WITH RECURSIVE noise(n) AS (VALUES(10001) UNION ALL SELECT n+1 FROM noise WHERE n<20000)
      INSERT INTO past_signals(seq,source,data) SELECT n,source,json_object('id','past-'||n,'retained','metadata')
      FROM noise CROSS JOIN subscriptions`)
    expect(await sample(10000)).toBe(before)
    const [receipt] = (await f.history()).events
    expect(receipt?.execution?.count).toBe(3)
    expect((await f.host.automationHooks.call('automation.hits',{target,receiptId:receipt!.id},person)).items.map(hit=>hit.state))
      .toEqual(['unavailable','current','current'])
  } finally {db.close()}
})

it('revokes only the last Main edits while the user rule and calendar remain active until unsubscribe',async()=>{
  const {f,threads,advance,poll,page,message,edit} = live()
  await f.grant()
  await f.set(true)
  const main = {...person,agent:{agentSessionId:'private',hostId:'local'}}
  const delegate = (delegated:boolean) => f.host.automationHooks.call('automation.hook',{target,...ref,enabled:true,delegated},person)
  const mention = {...group,event:'mention' as const,thread:'reuse' as const}
  await delegate(true)
  // Both rules change hands. Only the last writer determines what gets paused.
  await f.host.automationHooks.call('automation.hook',{target,...ref,enabled:true,rule:group},main)
  await edit(mention)
  await edit({...group,revision:1})
  await f.host.automationHooks.call('automation.hook',{target,...ref,enabled:true,rule:{...mention,revision:1}},main)
  advance(10)
  page([message('ordinary'),message('addressed',{automationEvent:'mention'})])
  await poll()
  const states = async () => (await f.history()).events.map(({execution})=>[execution?.event,execution?.status])
  expect(await states()).toEqual(expect.arrayContaining([['mention','pending'],['group','pending']]))
  const revoked = await delegate(false)
  expect(revoked.enabled).toBe(true)
  expect(revoked.rules).toHaveLength(2)
  expect(revoked.rules).toEqual(expect.arrayContaining([{...mention,enabled:false,revision:3},{...group,enabled:true,revision:2}]))
  expect(await f.host.automationHooks.call('automation.hooks',{target},main)).toEqual({hooks:[{...ref,source,enabled:true}],next:null})
  expect(await states()).toEqual(expect.arrayContaining([['mention','cancelled'],['group','pending']]))
  expect((await delegate(true)).rules).toEqual(revoked.rules)
  await poll(30000)
  expect(threads.dispatch).toHaveBeenCalledTimes(1)
  expect(threads.dispatch.mock.calls[0]![1]).toContain('group')
  page([message('later')])
  await poll(15000)
  expect(await states()).toContainEqual(['group','pending'])
  await f.host.owner.call('context.revoke',ref,person)
  const checks = f.collect.mock.calls.length
  await poll(60000)
  expect(await f.host.automationHooks.call('automation.hooks',{target},person)).toEqual({hooks:[],next:null})
  expect(await states()).toEqual(expect.arrayContaining([['mention','cancelled'],['group','accepted'],['group','cancelled']]))
  expect(threads.dispatch).toHaveBeenCalledTimes(1)
  expect(f.collect).toHaveBeenCalledTimes(checks)
})

it.each(['pause','withdraw','revoke','audience','replace'] as const)('fences %s before a pending input',async action=>{
  const {f,threads,edit,advance,poll,page,message} = live()
  await f.grant()
  await edit()
  advance(10)
  const signal = message('first')
  page([signal])
  await poll()
  if(action==='pause') await edit({...group,revision:1},false)
  if(action==='withdraw') {
    page([{id:signal.id,at:signal.at,senderId:privateFields.senderId,text:'',kind:'text',deleted:true}])
    await poll(15000)
  }
  if(action==='revoke') await f.host.owner.call('context.revoke',ref,person)
  if(action==='replace') f.changeMote('different')
  if(action==='audience') f.assertOwnAgent.mockRejectedValueOnce(new AgentMuxError('External','CONTROL_PERMISSION_DENIED'))
  await poll(30000)
  if(action==='replace') f.changeMote('original')
  expect((await f.history()).events[0]?.execution?.status).toBe('cancelled')
  if(action!=='audience') expect(threads.dispatch).not.toHaveBeenCalled()
  else expect(f.assertOwnAgent).toHaveBeenCalled()
})

it('retains unconfirmed claims across reopening, reads only exact receipts and projects proven outcomes',async()=>{
  const {f,threads,start,edit,advance,poll,page,message} = live()
  await f.grant()
  await edit({...group,debounceMs:0})
  advance(10)
  page([message('first')])
  await poll()
  const ref = {agentSessionId:'worker',threadId:'original',accepted:false}
  threads.dispatch.mockImplementationOnce(async (...args) => {
    args[10]!({ threadId:ref.threadId, inputKey:originalInput(args[2].operationId) })
    throw new Error('ack lost')
  })
  threads.inspectOccurrence.mockReturnValue(ref)
  await poll()
  f.reopen(); start()
  await poll()
  const receipt = (await f.history()).events[0]!
  expect(receipt.execution).toMatchObject({status:'unknown',threadId:'original'})
  threads.reconcileOccurrence.mockResolvedValue({...ref,accepted:true})
  threads.readHistory.mockResolvedValueOnce({coverage:'unconfirmed',entries:[]})
  vi.setSystemTime(Date.now()+1000)
  expect((await f.history()).events[0]!.execution).toMatchObject({status:'accepted',issue:expect.stringContaining('Refresh')})
  threads.readHistory.mockRejectedValueOnce(Error('Unavailable'))
  vi.setSystemTime(Date.now()+2000)
  expect((await f.history()).events[0]!.execution).toMatchObject({status:'accepted',issue:expect.stringContaining('Refresh')})
  threads.readHistory.mockResolvedValue({entries:[{operationId:receipt.submissionId,agentSessionId:'worker',nativeResult:{state:'completed'}}]})
  vi.setSystemTime(Date.now()+4000)
  expect((await f.history()).events[0]!.execution?.status).toBe('completed')
  expect(threads.reconcileOccurrence).toHaveBeenLastCalledWith(receipt.scheduleId,receipt.at,
    { threadId:ref.threadId, agentSessionId:ref.agentSessionId, inputKey:originalInput(receipt.submissionId) })
  expect(threads.dispatch).toHaveBeenCalledTimes(1)
})

it('splits pending events on recovery and freezes each epoch before the first dispatch', async () => {
  const { f, threads, edit, advance, page, poll, message, start } = live()
  const readInputEpoch = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce('current')
  Object.assign(threads, { readInputEpoch })
  await f.grant()
  await edit()
  advance(10)
  page([message('original')], true)
  await poll()
  advance(10)
  page([message('next')])
  await poll()
  expect(threads.dispatch).not.toHaveBeenCalled()
  f.reopen()
  start()
  await poll(40000)
  await poll(16000)
  expect(readInputEpoch).toHaveBeenCalledTimes(2)
  expect(threads.dispatch.mock.calls.map(([, , tick]) => tick.inputEpoch)).toEqual([undefined, 'current'])
  expect((await f.history()).events.map(event => event.execution?.count)).toEqual([1, 1])
})

it.each([false, true])('keeps a due Hook eligible after a deferral race (epoch changed: %s)', async changed => {
  const { f, threads, edit, advance, page, poll, message } = live(source.accountId, new AutomationRuntime(() => 0))
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<boolean>()
  const readInputEpoch = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(changed ? 'next' : undefined)
  const waitingForInput = vi.fn(async () => false).mockImplementationOnce(() => {
    entered.resolve()
    return resume.promise
  })
  Object.assign(threads, { readInputEpoch, waitingForInput })
  await f.grant()
  await edit({ ...group, debounceMs: 0 })
  advance(1)
  page([message('first')])
  await poll()
  const first = (await f.history()).events[0]!
  const deferring = poll(1)
  try {
    await Promise.race([entered.promise, deferring.then(() => { throw Error('Missing wait for the original recipient') })])
    advance(17000)
    page([message('second')])
    await poll()
  } finally {
    resume.resolve(true)
    await deferring
  }
  expect(readInputEpoch).toHaveBeenCalledTimes(2)
  expect(threads.dispatch).not.toHaveBeenCalled()
  const batches = (await f.history()).events
  expect(batches.map(row => row.execution?.count)).toEqual(changed ? [1, 1] : [2])
  await poll(20000)
  await poll(20000)
  const attempts = threads.dispatch.mock.calls.map(([, , tick]) => [tick.operationId, tick.inputEpoch])
  expect(attempts).toEqual(changed ? [[first.submissionId, undefined], [batches[0]!.submissionId, 'next']] : [[first.submissionId, undefined]])
})

it.each(['busy', 'read-failed'])('keeps the updated debounce window after a same-epoch deferral race (%s)', async mode => {
  const { f, threads, edit, advance, page, poll, message, start } = live(source.accountId, new AutomationRuntime(() => 0))
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<boolean>()
  const waitingForInput = vi.fn(async () => false).mockImplementationOnce(() => {
    entered.resolve()
    return resume.promise
  })
  Object.assign(threads, { waitingForInput })
  await f.grant()
  await edit({ ...group, maxWaitMs: 120000 })
  advance(1)
  page([message('first')])
  await poll()
  const first = (await f.history()).events[0]!
  await poll(17000)
  const deferring = poll(13000)
  try {
    await Promise.race([entered.promise, deferring.then(() => { throw Error('Missing wait for the original recipient') })])
    advance(3000)
    page([message('second')])
    await poll()
  } finally {
    if (mode==='busy') resume.resolve(true)
    else resume.reject(Error('Recipient observation failed'))
    await deferring
  }
  expect(threads.dispatch).not.toHaveBeenCalled()
  f.reopen()
  start()
  expect((await f.history()).events).toMatchObject([{ submissionId:first.submissionId,execution:{status:'pending',count:2} }])
  await poll(29999)
  expect(threads.dispatch).not.toHaveBeenCalled()
  await poll(1)
  expect(threads.dispatch.mock.calls.map(([, , tick]) => tick.operationId)).toEqual([first.submissionId])
})

it.each(['unsubmitted', 'already submitted', 'saved key', 'disabled', 'old key', 'old epoch', 'empty old columns'] as const)(
  'checks the original evidence of an interrupted positive deadline after reopen (%s)', async state => {
    const { f, threads, edit, advance, page, poll, message, start } = live()
    Object.assign(threads, { readInputEpoch: async () => 'original' })
    await f.grant()
    await edit({ ...group, debounceMs: 0 })
    advance(1)
    page([message('first')])
    await poll()
    const first = (await f.history()).events[0]!
    const db = new DatabaseSync(f.path)
    try {
      db.prepare("UPDATE hook_batches SET status='unknown',due=?,agentSessionId=? WHERE id=?")
        .run(Date.now() + 1000, state === 'already submitted' ? 'worker' : null, first.id)
      if (state === 'saved key') db.prepare('UPDATE hook_inputs SET inputKey=? WHERE id=?')
        .run(JSON.stringify(originalInput(first.submissionId!)), first.id)
      if (state === 'disabled') db.exec('DELETE FROM hook_watches')
      if (state === 'old key' || state === 'empty old columns') db.exec('ALTER TABLE hook_batches ADD COLUMN inputKey TEXT')
      if (state === 'old key') db.prepare('UPDATE hook_batches SET inputKey=?').run(JSON.stringify(originalInput(first.submissionId!)))
      if (state === 'old epoch') db.exec("ALTER TABLE hook_batches ADD COLUMN inputEpoch TEXT; UPDATE hook_batches SET inputEpoch='other'")
    } finally { db.close() }
    f.reopen()
    start()
    await poll()
    expect(threads.dispatch).not.toHaveBeenCalled()
    await poll(1000)
    await poll(1000)
    expect(threads.dispatch.mock.calls.map(([, , tick]) => [tick.operationId, tick.inputEpoch]))
      .toEqual(state === 'unsubmitted' || state === 'empty old columns' ? [[first.submissionId, 'original']] : [])
  })

it('checks only enabled subscriptions, merges while busy and recovers a preparation interrupted before input',async()=>{
  const {f,threads,start,edit,advance,poll,page,message} = live()
  await f.grant()
  for(let i=0;i<100;i++) await f.grant('inactive'+i,'other'+i)
  await edit({...group,debounceMs:0})
  advance(10)
  page([message('one')],true)
  await poll()
  advance(10)
  threads.isDispatching.mockReturnValue(true)
  page([message('two')])
  await poll()
  expect(f.collect).toHaveBeenCalledTimes(2)
  expect(threads.dispatch).not.toHaveBeenCalled()
  expect((await f.history()).events[0]!.execution?.count).toBe(2)
  const db = new DatabaseSync(f.path)
  try { db.exec("UPDATE hook_batches SET status='unknown',due=-1") } finally { db.close() }
  f.reopen(); start()
  threads.isDispatching.mockReturnValue(false)
  await poll()
  await poll(15000)
  expect(threads.dispatch).toHaveBeenCalledTimes(1)
  expect(f.collect.mock.calls.map(c=>c[0].channelId)).toEqual(['room','room','room'])
})

it('preserves the cursor on classification failure and refuses archive execution',async()=>{
  const {f,edit,poll} = live()
  await f.host.owner.call('context.subscribe',{...ref,target,source,userId:'local',scope:{read:'full',range:{from:1,to:10}}},person)
  await expect(edit()).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  await poll()
  expect(f.collect).not.toHaveBeenCalled()
  const other = live()
  await other.f.grant()
  await other.edit()
  other.f.collect.mockResolvedValueOnce({events:[],more:false,cursor:'not-valid',automationIssue:'metadata'})
  await other.poll()
  expect((await other.f.host.automationHooks.call('automation.hooks',{target},person)).hooks[0]?.rules?.[0]?.issue).toBeTruthy()
  await other.poll(60000)
  expect(other.f.collect.mock.calls[1]![1]).toBeNull()
})

it('does not retry after binding the exact destination even if the Thread journal is unavailable after restart',async()=>{
  const {f,threads,edit,advance,message,page,poll,start}=live()
  await f.grant()
  await edit({...group,debounceMs:0})
  advance(10)
  page([message('one')])
  await poll()
  threads.dispatch.mockImplementationOnce(async (...args) => {
    args[10]!({threadId:'retained',inputKey:originalInput(args[2].operationId,'exact')})
    f.reopen()
    throw new Error('process stopped after submit')
  })
  await poll()
  start()
  await poll(20000)
  expect(threads.dispatch).toHaveBeenCalledTimes(1)
  expect((await f.history()).events[0]?.execution).toMatchObject({status:'unknown',threadId:'retained',agentSessionId:'exact'})
})


it('retains the saved destination across edits and reopen without activating it in a legacy reader',async()=>{
  const {f,threads,start,edit,advance,poll,page,message} = live()
  await f.grant()
  await f.set(true)
  const {thread:_,...fields} = group
  const direct = {...fields,destination:{kind:'agent' as const,agentId:'member-x'},debounceMs:0}
  const input = {...ref,target,enabled:true}
  await f.host.automationHooks.call('automation.hook',{...input,delegated:true},person)
  await expect(f.host.automationHooks.call('automation.hook',{...input,rule:direct},
    {...person,agent:{hostId:'local',agentSessionId:'private'}})).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  expect(threads.validateDestination).not.toHaveBeenCalled()
  await edit(direct)
  expect(threads.validateDestination).toHaveBeenCalledTimes(1)
  await edit({...group,event:'direct',thread:'per-occurrence'})
  await edit({...group,event:'mention'})
  const db = new DatabaseSync(f.path,{readOnly:true})
  try {
    const legacy = db.prepare('SELECT body FROM hook_rules').all().map(r=>JSON.parse(String(r.body)))
    expect(legacy.filter(r=>r.enabled).map(r=>r.event)).toEqual(['mention'])
  } finally {db.close()}
  advance(100)
  page([message('first')])
  await poll()
  await poll()
  expect(threads.dispatch.mock.calls[0]?.[0]).toEqual({kind:'internal',mote:target,destination:direct.destination})
  await edit({...group,revision:1})
  f.reopen();start()
  expect((await f.history()).events[0]?.execution).toEqual({event:'group',revision:1,count:1,status:'accepted',
    agentSessionId:'worker',destination:direct.destination,issue:expect.stringContaining('Refresh')})
  await poll()
  expect(threads.dispatch).toHaveBeenCalledTimes(1)
})


it('recovers a frozen preparation after a transient failure without merging later matches or reopening a marked input', async()=>{
  const {f,threads,edit,advance,message,page,poll,start}=live()
  await f.grant()
  const {thread:_,...base}=group
  await edit({...base,destination:{kind:'mote'},debounceMs:0})
  advance(10)
  page([message('one')],true)
  await poll()
  const first = (await f.history()).events[0]!
  threads.inspectOccurrence.mockImplementation((_,at)=>at===first.at ? {agentSessionId:'worker',accepted:false} : undefined)
  threads.dispatch.mockRejectedValueOnce(new Error('Temporary preparation error'))
  await poll()
  f.reopen();start()
  advance(10)
  page([message('two')])
  await poll()
  const retried = vi.fn()
  threads.dispatch.mockImplementation(async (...args)=>{
    const tick=args[2]
    if (tick.occurrenceAt===first.at) {
      retried(tick.operationId,args[1])
      args[10]!({inputKey:originalInput(tick.operationId)})
      throw Error('No acknowledgement')
    }
    return {conversationId:'other',agentSessionId:'worker',messageId:tick.operationId}
  })
  await poll(15000)
  f.reopen();start()
  await poll(30000)
  expect(retried).toHaveBeenCalledTimes(1)
  expect(retried).toHaveBeenCalledWith(first.submissionId,threads.dispatch.mock.calls[0]![1])
  expect((await f.history()).events.map(row=>[row.execution?.status,row.execution?.count])).toEqual([['accepted',1],['unknown',1]])
})

it.each(['temporary','permission'])('never reopens a marked batch when its Thread journal becomes unavailable (%s)', async reason=>{
  const {f,threads,edit,advance,message,page,poll,start}=live()
  await f.grant()
  await edit({...group,debounceMs:0})
  advance(10)
  page([message('one')])
  await poll()
  threads.dispatch.mockImplementationOnce(async (...args)=>{
    args[10]!({threadId:'original',inputKey:originalInput(args[2].operationId)})
    if (reason==='permission') throw new AgentMuxError('Check permission','CONTROL_PERMISSION_DENIED')
    throw Error('Lost acknowledgement')
  })
  await poll()
  f.reopen();start()
  await poll(20000)
  expect(threads.dispatch).toHaveBeenCalledTimes(1)
  expect((await f.history()).events[0]?.execution).toMatchObject({status:'unknown',threadId:'original',agentSessionId:'worker'})
})

it.each(['pause','edit'])('keeps the activation boundary and the original mention priority across a %s and reopen', async action=>{
  const {f,threads,start,edit,advance,poll,page,message}=live()
  const mention={...group,event:'mention' as const,prompt:'Initial mention',debounceMs:0}
  await f.grant()
  await edit({...group,debounceMs:0})
  const boundary=message('boundary')
  await edit(mention)
  advance(10)
  const previous=message('before',{automationEvent:'mention'})
  advance(10)
  await edit({...mention,revision:1,prompt:'Replacement'},action==='edit')
  f.reopen();start()
  advance(10)
  page([boundary,previous,message('after',{automationEvent:'mention'})])
  await poll()
  await poll()
  const rows=(await f.history()).events.map(e=>[e.execution?.event,e.execution?.count])
  expect(rows.sort()).toEqual(action==='pause' ? [['group',2]] : [['group',1],['mention',1]])
  // Both rules address the same shared conversation. The second keeps its
  // original batch and becomes eligible on the next turn.
  expect(threads.dispatch).toHaveBeenCalledTimes(1)
  await poll(1000)
  expect(threads.dispatch).toHaveBeenCalledTimes(rows.length)
  expect((await f.history()).events.every(event => event.execution?.status === 'accepted')).toBe(true)
})

it('retires a known withdrawal on a page where another item cannot be classified',async()=>{
  const {f,threads,edit,advance,poll,page,message}=live()
  await f.grant();await edit()
  advance(10)
  const {automationEvent:_,...original}=message('original')
  page([{...original,automationEvent:'group'}])
  await poll()
  f.collect.mockResolvedValueOnce({events:[{...original,text:'',deleted:true},{...original,id:'other'}],
    more:false,cursor:'unconfirmed',automationIssue:'metadata'})
  await poll(15000)
  await poll(15000)
  expect(threads.dispatch).not.toHaveBeenCalled()
  expect((await f.history()).events[0]?.execution?.status).toBe('cancelled')
})

it('freezes the latest count at max wait even when every page arrives during a Home read',async()=>{
  const {f,threads,edit,advance,poll,page,message}=live()
  await f.grant();await edit({...group,debounceMs:1000,maxWaitMs:2000})
  f.host.runner.start({threads,resource:async()=>{
    await new Promise<void>(resolve=>process.nextTick(resolve))
    return {path:'/homes'}
  }})
  for (let i=1;i<=6;i++) {
    advance(1000)
    page([message(String(i))],true)
    await poll()
    expect(threads.dispatch).toHaveBeenCalledTimes(Math.floor(i/3))
  }
  expect((await f.history()).events.map(e=>e.execution?.count)).toEqual([3,3])
})

it('admits another conversation past four event rules contending with a scheduled turn', async () => {
  const runtime = new AutomationRuntime()
  const { f, poll, threads, message } = live(source.accountId, runtime)
  const { thread: _, ...fields } = group
  for (let i = 0; i < 5; i++) {
    const subscriptionId = 's' + i
    await f.grant(subscriptionId, 'channel-' + i)
    await f.host.automationHooks.call('automation.hook', { target, subscriptionId, enabled: true,
      rule: { ...fields, debounceMs: 200, destination: { kind: 'thread', threadId: i < 4 ? 'busy' : 'independent' } } }, person)
  }
  f.collect.mockImplementation(async channel => ({ events: [message(channel.channelId)], cursor: '1', more: false }))
  await poll(1)
  await poll(1)
  expect(f.collect).toHaveBeenCalledTimes(5)
  const hold = Promise.withResolvers<void>()
  const scheduled = runtime.dispatch(['mote-schedule-thread','local','busy'], () => hold.promise, new AbortController().signal)
  const ready = poll(250)
  try {
    await vi.waitFor(() => expect(threads.dispatch).toHaveBeenCalledOnce(), { timeout: 1000 })
    expect(threads.dispatch.mock.calls[0]![0]).toMatchObject({ destination: { threadId: 'independent' } })
  } finally { hold.resolve(); await scheduled; await ready }
  await poll(1000)
  // Only one of the four duplicate destinations can occupy a slot per turn.
  expect(threads.dispatch).toHaveBeenCalledTimes(2)
  expect(threads.dispatch.mock.calls[1]![0]).toMatchObject({ destination: { threadId: 'busy' } })
})

it.each([false,true])('recovers the first Hook beyond a full retry window (same deadline: %s)', async tied => {
  const runtime = new AutomationRuntime(() => 0)
  const { f, threads, start, poll, message } = live(source.accountId, runtime)
  const { thread: _, ...fields } = group
  const send = threads.dispatch.getMockImplementation()!
  threads.dispatch.mockRejectedValue(Object.assign(Error('Temporary failure before submission'),
    tied ? { retryAt: Date.now() + 15000 } : {}))
  for (let i = 0; i <= 8; i++) {
    const subscriptionId = 'room-' + i
    await f.grant(subscriptionId, subscriptionId)
    await f.host.automationHooks.call('automation.hook', { target, subscriptionId, enabled: true,
      rule: { ...fields, debounceMs: 0, destination: { kind: 'thread', threadId: i ? 'busy' : 'independent' } } }, person)
    f.collect.mockResolvedValueOnce({ events: [message(subscriptionId)], cursor: '1', more: false })
    await poll(1)
    await poll(1)
  }
  expect(threads.dispatch).toHaveBeenCalledTimes(9)
  const original = threads.dispatch.mock.calls[0]![2].operationId
  f.reopen()
  start()
  threads.dispatch.mockClear().mockImplementation(send)
  const hold = Promise.withResolvers<void>()
  const busy = runtime.dispatch(['mote-schedule-thread','local','busy'], () => hold.promise, new AbortController().signal)
  try {
    await poll(20000)
    expect(threads.dispatch).toHaveBeenCalledOnce()
    await poll(1001)
    expect(threads.dispatch).toHaveBeenCalledOnce()
    expect(threads.dispatch.mock.calls[0]![2].operationId).toBe(original)
    const history = (await f.history()).events
    expect(history.find(row => row.submissionId === original)?.execution?.status).toBe('accepted')
    expect(history.filter(row => row.execution?.status === 'unknown')).toHaveLength(8)
  } finally { hold.resolve(); await busy }
})

function rechecking(pages: (channel: string) => number) {
  const checked = new Map<string, number>()
  const liveHooks = live(source.accountId, new AutomationRuntime(() => 0), [{
    adapterId: source.adapterId, capabilities: ['history','automation','range','edits','deletions'],
    account: async () => source.accountId,
    openWindow: (_source, _previous, range) => range ? '1' : 'live',
    async collect({ channelId: id }, cursor, current, _signal, options) {
      await current()
      const event = { at, id, senderId: 'peer', kind: 'text' as const, text: 'test' }
      if (options?.automation) return { cursor: 'next', more: false, events: [{ ...event, automationEvent: 'group' as const }] }
      checked.set(id, (checked.get(id) ?? 0) + 1)
      const length = pages(id)
      if (!length) throw Object.assign(Error('Try again later'), { retryAt: Date.now() + 1000 })
      const page = Number(cursor)
      return { cursor: String(page + 1), more: page < length, events: page === 1 ? [event] : [] }
    }
  }])
  const at = Date.now() + 1
  const subscribe = async (subscriptionId: string, rule: AutomationHookRule) => {
    await liveHooks.f.grant(subscriptionId, subscriptionId)
    await liveHooks.f.host.automationHooks.call('automation.hook', { target, subscriptionId, enabled: true, rule }, person)
  }
  return { ...liveHooks, checked, subscribe }
}

it.each(['retry-after', 'pagination'])('admits a new Hook while four older deliveries keep rechecking originals via %s', async mode => {
  const { f, threads, poll, edit, checked, subscribe } = rechecking(id => id === source.channelId ? 1 : mode === 'retry-after' ? 0 : 150)
  const rule = { ...group, thread: 'reuse' as const, debounceMs: 0 }
  for (const id of ['a','b','c','d']) await subscribe(id, rule)
  await poll(1)
  await f.grant()
  await edit(rule)
  await poll(1001)
  expect(checked.size).toBe(4)
  await poll(1001)
  await poll(1001)
  const history = (await f.history()).events
  const healthy = history.find(row => row.subscriptionId === ref.subscriptionId)!
  expect(threads.dispatch).toHaveBeenCalledOnce()
  expect(threads.dispatch.mock.calls[0]![2].operationId).toBe(healthy.submissionId)
  expect(healthy.execution?.status).toBe('accepted')
  expect(history.filter(row => row.execution?.status === 'unknown')).toHaveLength(4)
  expect(checked.get(source.channelId)).toBe(1)
})

it.each([
  { pages: 33, step: 1001, turns: 25 },
  { pages: 193, step: 15500, turns: 100 }
])('finishes twenty checks of $pages pages past a full window of sixteen continuations', async ({ pages, step, turns }) => {
  const { threads, poll, checked, subscribe } = rechecking(() => pages)
  for (let i = 0; i < 20; i++) await subscribe('room-' + i, { ...group, thread: 'reuse', debounceMs: 6000 })
  for (let i = 0; i < 5; i++) await poll(1)
  await poll(7000)
  for (let i = 0; i < turns && threads.dispatch.mock.calls.length < 20; i++) await poll(step)
  expect(threads.dispatch).toHaveBeenCalledTimes(20)
  expect(new Set(threads.dispatch.mock.calls.map(call => call[2].operationId)).size).toBe(20)
  if (pages === 33) expect(Math.max(...checked.values())).toBeLessThanOrEqual(65)
}, 60000)

it('never assigns an old event receipt to a new destination on the same grant', async () => {
  const { f, edit, page, poll, message, advance } = live()
  await f.grant()
  const { thread: _, ...fields } = group
  const rule = { ...fields, debounceMs: 0, destination: { kind: 'agent' as const, agentId: 'agent-A' } }
  await edit(rule)
  advance(1)
  page([message('for-A')])
  await poll()
  await poll(1)
  const catalog = new AutomationCatalog(() => undefined, f.host.readSharing)
  const item = () => catalog.list('owner', { scope: { kind: 'authorized' }, view: 'all', kind: 'event' }, Date.now()).rows[0]!
  expect(item()).toMatchObject({ target: { id: 'agent-A' }, last: { kind: 'submitted' } })
  await edit({ ...rule, revision: 1, destination: { kind: 'agent', agentId: 'agent-B' } })
  expect(item().target.id).toBe('agent-B')
  expect(item().last).toBeUndefined()
})

it.each(['Progress','Schedule'])('defers only Hooks for the Agent holding a real %s check and resumes their original batch', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'automation-queue-'))
  const store = ContinuousProgressLoopStore.forUserData(root)
  const { everyMs, futureIntentId, ...original } = arrangement('busy', { workspacePath: '/homes' })
  const loop = kind === 'Progress' ? original : { ...original, everyMs: 60000, threadSpace: target }
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const hold = async () => {
    entered.resolve()
    await release.promise
    throw new Error('End the isolated check without input')
  }
  const manager = new ContinuousProgressLoopManager(store, async () => 'skipped', () => 100, hold)
  manager.setMoteScheduleThreads(createMoteScheduleThreads({ path: join(root, 'threads.sqlite'),
    resource: hold, client: () => { throw new Error('No client') }, launch: async () => { throw new Error('No launch') } }))
  manager.setAutomationAgentOwner({
    async resolve() { return { target: loop, agentId: loop.targetAgentId!, retired: false as const, run: { runId: 'active' } } },
    async readScope() { return { target: loop, agentId: loop.targetAgentId! } },
    async readIdentity() { throw new Error('No live identity lookup') }
  })
  const { f, poll, threads, message } = live(source.accountId, manager.automation)
  const { thread: _, ...fields } = group
  const agents = [loop.targetAgentId!, 'independent']
  const checks: string[] = []
  f.host.runner.start({ threads, resource: async work => {
    if (work.destination?.kind === 'agent') checks.push(work.destination.agentId)
    return { path: '/homes' }
  } })
  let checking: Promise<void> | undefined
  try {
    await store.save([loop])
    await manager.start()
    checking = manager.check(loop.nextCheckAt)
    await entered.promise
    for (const agentId of agents) {
      await f.grant(agentId, agentId)
      await f.host.automationHooks.call('automation.hook', { target, subscriptionId: agentId, enabled: true,
        rule: { ...fields, debounceMs: 0, destination: { kind: 'agent', agentId } } }, person)
    }
    f.collect.mockImplementation(async channel => ({ events: [message(channel.channelId)], cursor: '1', more: false }))
    await poll(1)
    await poll(1)
    const original = (await f.history()).events.find(event => event.subscriptionId === agents[0])!
    expect(checks).toEqual(['independent'])
    expect(original.execution?.status).toBe('pending')
    expect(threads.dispatch).toHaveBeenCalledOnce()
    release.resolve()
    await checking
    await poll(1000)
    expect(checks).toEqual(['independent', agents[0]])
    expect(threads.dispatch).toHaveBeenCalledTimes(2)
    expect((await f.history()).events.find(event => event.id === original.id)?.execution?.status).toBe('accepted')
  } finally {
    release.resolve()
    await checking
    await manager.stop()
    await rm(root, { recursive: true, force: true })
  }
})
