import { afterEach, expect, it, vi } from 'vitest'
import type { AutomationIntakePolicy, ContextSignal, UserContextChannel } from '@agentmux/core'
import type { HookDestination } from '../src/automation-hook-runner.js'
import { fixture, person, source, target } from './helpers/context-heartbeat.js'

afterEach(()=>{vi.useRealTimers()})
const direct={target,adapterId:source.adapterId,accountId:source.accountId,event:'direct' as const}
const policy:AutomationIntakePolicy={enabled:true,mode:'temporary',revision:0,prompt:'Ask privately',
  triage:{followUpMs:60_000,excludedSenderIds:['blocked']}}
const denied={code:'CONTROL_PERMISSION_DENIED'}
function incoming(id:string, fields:Partial<ContextSignal>={}) {
  return {source,event:{kind:'text',senderId:'peer',id,at:Date.now(),text:'private message',automationEvent:'direct',...fields} as ContextSignal}
}
function intake() {
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']})
  const discover=vi.fn<NonNullable<UserContextChannel['discoverAutomation']>>()
  const collect=vi.fn<UserContextChannel['collect']>(async(_s,cursor,check)=>{
    await check()
    return {cursor:String(cursor)+'+',events:[],more:false}
  })
  const f=fixture(true,source.accountId,undefined,[{adapterId:source.adapterId,account:async()=>source.accountId,
    automationEvents:['command','direct'],capabilities:['automation','history','all-history'],
    openLiveWindow:(_,at)=>String(at),openWindow:(_,c)=>c??'0',discoverAutomation:discover,collect}])
  const dispatch=vi.fn<HookDestination['threads']['dispatch']>(async(_work,_body,tick,check,_report,_path,_authorize,_original,_agent,verify)=>{
    await check()
    await verify!('private')
    return {conversationId:'main',agentSessionId:'private',messageId:tick.operationId}
  })
  const start=()=>f.host.runner.start({threads:{dispatch,validateDestination:vi.fn(async()=>{}),isDispatching:()=>false,
    inspectOccurrence:vi.fn(),reconcileOccurrence:vi.fn(),readHistory:vi.fn()},resource:async()=>({path:'/homes'})})
  start()
  discover.mockResolvedValue({items:[],more:false,cursor:null})
  const poll=async(ms=0)=>{vi.setSystemTime(Date.now()+ms);await f.host.runner.poll()}
  const view=()=>f.host.automationHooks.call('automation.intake',direct,person)
  const edit=(p:AutomationIntakePolicy)=>f.host.automationHooks.call('automation.intake',{...direct,policy:p},person)
  return {f,dispatch,discover,collect,poll,view,edit,start}
}

it('admits only new nonexcluded DMs, reopens without replay, expires at use and follows a later distinct request',async()=>{
  const {f,dispatch,discover,collect,poll,view,edit,start}=intake()
  expect(await view()).toMatchObject({supported:true,active:0})
  await poll()
  expect(discover).not.toHaveBeenCalled()
  await expect(f.host.automationHooks.call('automation.intake',{...direct,policy},
    {...person,agent:{hostId:'local',agentSessionId:'private'}})).rejects.toMatchObject(denied)
  await edit(policy)
  await expect(edit(policy)).rejects.toMatchObject({code:'INVALID_CONTROL_REQUEST'})
  const old=incoming('yesterday',{at:Date.now()-10})
  const message=incoming('m')
  discover.mockResolvedValue({items:[old,incoming('deny',{senderId:'blocked'}),message,message],more:false,cursor:null})
  await poll()
  const history=await f.history()
  expect(history.events).toHaveLength(1)
  const {id,subscriptionId}=history.events[0]!
  expect((await view()).active).toBe(1)
  const evidence=await f.host.owner.call('context.events',{subscriptionId},person)
  expect(evidence.events).toMatchObject([{id:'m',senderId:'peer'}])
  expect((await f.host.owner.call('context.sources',{},person)).sources).toEqual([])
  expect(collect).not.toHaveBeenCalled()
  f.reopen()
  start()
  await poll(5100)
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(dispatch.mock.calls[0]![1]).not.toContain('private message')
  expect((await f.history()).events[0]?.execution?.status).toBe('accepted')
  vi.setSystemTime(Date.now()+60_000)
  await expect(f.host.automationHooks.call('automation.hits',{target,receiptId:id},
    {...person,agent:{hostId:'local',agentSessionId:'private'}})).rejects.toMatchObject(denied)
  expect(f.host.owner.receiving(subscriptionId)).toBe(false)
  expect((await f.host.owner.call('context.ls',{target},person)).subscriptions).toEqual([])
  expect((await f.host.owner.call('context.sharing',{source},person)).items).toEqual([])
  await expect(f.host.owner.call('context.events',{subscriptionId},person)).rejects.toMatchObject(denied)
  await poll()
  expect((await view()).active).toBe(0)
  expect((await f.history()).events).toHaveLength(1)
  discover.mockResolvedValueOnce({items:[incoming('new')],more:false,cursor:null})
  await poll(60_000)
  expect((await f.history()).events).toHaveLength(2)
  const later=(await f.history()).events[0]!
  expect(later.subscriptionId).not.toBe(subscriptionId)
  await edit({...policy,enabled:false,revision:1})
  expect(f.host.owner.receiving(later.subscriptionId)).toBe(false)
  await poll()
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('does not override a revoked grant or a manual source, and retains position on invalid discovery',async()=>{
  const {f,discover,poll,view,edit}=intake()
  await f.grant()
  await f.host.owner.call('context.revoke',{subscriptionId:'first'},person)
  const manual={...source,channelId:'manual'}
  await f.host.owner.call('context.source',{source:manual,enabled:true,retention:'full',continuous:false},person)
  await edit(policy)
  const mismatch={...source,accountId:'changed'}
  discover.mockResolvedValueOnce({items:[{...incoming('wrong'),source:mismatch}],more:false,cursor:null})
  await poll()
  expect((await view()).issue).toBeTruthy()
  discover.mockResolvedValueOnce({items:[incoming('revoked'),{...incoming('manual'),source:manual}],more:false,cursor:null})
  await poll(60_000)
  expect(discover.mock.calls[0]![2]).toBe(discover.mock.calls[1]![2])
  expect((await view()).issue).toBeUndefined()
  expect((await f.history()).events).toEqual([])
})

it.each(['continuous','snapshot'] as const)('starts only the registered owner command and backfills %s independently',async(mode)=>{
  const {f,discover,poll,dispatch,collect}=intake()
  const owner={...direct,event:'command' as const,policy:{...policy,mode,triage:{followUpMs:60000,shortcuts:[{key:'!swarm',prompt:'Compare.'}]}}}
  await f.host.automationHooks.call('automation.intake',owner,person)
  const command={automationEvent:'command' as const,senderId:source.accountId}
  discover.mockResolvedValueOnce({items:[incoming('no',{...command,automationKey:'!no'}),
    incoming('yes',{...command,automationKey:'!swarm'})],more:false,cursor:null})
  await poll()
  await poll(10)
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(dispatch.mock.calls[0]![1]).toContain('Compare.')
  const saved=(await f.host.owner.call('context.sources',{},person)).sources
  expect(saved).toHaveLength(1)
  expect(!!saved[0]?.continuous).toBe(mode==='continuous')
  if (mode==='snapshot') expect(collect.mock.calls.some(call=>call[1]==='0')).toBe(true)
  expect((await f.history()).events).toHaveLength(1)
  expect(f.send).not.toHaveBeenCalled()
})

it.each(['temporary','continuous','revoke','pause'] as const)('does not start an obsolete snapshot after %s',async(change)=>{
  const {f,edit,discover,collect,poll}=intake()
  await edit({...policy,mode:'snapshot'})
  discover.mockResolvedValueOnce({items:[incoming('first')],more:false,cursor:null})
  await poll()
  const {subscriptionId}=(await f.history()).events[0]!
  if (change==='revoke') await f.host.owner.call('context.revoke',{subscriptionId},person)
  else if (change==='pause') await f.host.owner.call('context.delivery',{target,subscriptionId,receiving:false,expectedRevision:0},person)
  else await edit({...policy,revision:1,mode:change})
  await poll(1000)
  expect((await f.host.owner.call('context.sources',{},person)).sources).toHaveLength(0)
  expect(collect).not.toHaveBeenCalled()
  if (change==='pause' || change==='revoke') {
    discover.mockResolvedValueOnce({items:[incoming('again')],more:false,cursor:null})
    await poll(60_000)
    expect((await f.history()).events).toHaveLength(1)
  }
})

it('rechecks the policy after a delayed response and does not restart the paused page',async()=>{
  const {f,edit,discover,collect,poll,start}=intake()
  await edit({...policy,mode:'snapshot'})
  discover.mockResolvedValueOnce({items:[incoming('first')],more:false,cursor:null})
  await poll()
  collect.mockImplementationOnce(async()=>{
    await edit({...policy,revision:1,mode:'temporary'})
    return {events:[incoming('old').event],cursor:'page2',more:true}
  })
  await poll(100)
  f.reopen()
  start()
  await poll(65_000)
  expect(collect).toHaveBeenCalledTimes(1)
  expect((await f.host.owner.call('context.history',{source},person)).events.map(x=>x.id)).not.toContain('old')
})

it('allows stopping one original and renews only within the original horizon',async()=>{
  const {f,edit,discover,view,poll}=intake()
  await edit(policy)
  discover.mockResolvedValueOnce({items:[incoming('urgent')],more:false,cursor:null})
  await poll()
  await poll(10_000)
  const {id:receiptId,subscriptionId}=(await f.history()).events[0]!
  const update=(action:'stop'|'renew')=>f.host.automationHooks.call('automation.hook',
    {target,subscriptionId,enabled:true,followUp:{receiptId,action}},person)
  await update('renew')
  await poll(51_000)
  expect((await view()).active).toBe(1)
  await update('stop')
  expect(f.host.owner.receiving(subscriptionId)).toBe(false)
  await expect(update('renew')).rejects.toMatchObject(denied)
  await poll()
  expect((await view()).active).toBe(0)
})

it('keeps a private event search page pending across a restart and only advances after verification',async()=>{
  const {f,edit,discover,start,poll}=intake()
  await edit(policy)
  const page=Array.from({length:50},(_,i)=>incoming('deny-'+i,{senderId:'blocked'}))
  discover.mockResolvedValueOnce({items:page,more:true,cursor:'continue'})
  await poll()
  expect((await f.history()).events).toHaveLength(0)
  f.reopen()
  start()
  discover.mockResolvedValueOnce({items:[incoming('wanted')],more:false,cursor:null})
  await poll(600_000)
  expect(discover.mock.calls[1]![3]).toBe('continue')
  expect((await f.history()).events).toHaveLength(1)
})

it('keeps new arrivals during a ten minute paged scan and bounds overlap to one dispatch per native message',async()=>{
  const {f,edit,discover,poll,start,dispatch}=intake()
  await edit(policy)
  const since=Date.now()
  discover.mockResolvedValueOnce({items:[],more:true,cursor:'next'})
  await poll()
  f.reopen()
  start()
  const later=incoming('after-start',{at:since+30_000})
  await poll(600_000)
  discover.mockResolvedValue({items:Array.from({length:50},()=>later),more:false,cursor:null})
  await poll(60_000)
  expect(discover.mock.calls[2]![2]).toBe(since)
  await poll(10_000)
  await poll(61_000)
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect((await f.history()).events).toHaveLength(1)
})

it('admits a later owner command on the same discovered generation after a direct observation ends',async()=>{
  const {f,edit,discover,poll,dispatch}=intake()
  await edit({...policy,mode:'snapshot'})
  discover.mockResolvedValueOnce({items:[incoming('first')],more:false,cursor:null})
  await poll()
  await poll(6000)
  await poll(61000)
  await f.host.automationHooks.call('automation.intake',{...direct,event:'command',policy:{
    ...policy,triage:{followUpMs:60000,shortcuts:[{key:'!',prompt:'Act privately.'}]}}},person)
  discover.mockResolvedValueOnce({items:[incoming('cmd',{senderId:source.accountId,automationEvent:'command',automationKey:'!'})],
    more:false,cursor:null})
  await poll()
  await poll(1000)
  expect(dispatch).toHaveBeenCalledTimes(2)
  expect(dispatch.mock.calls[1]![1]).toContain('Act privately.')
  expect((await f.host.owner.call('context.sources',{},person)).sources).toHaveLength(1)
})
