import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError, type AutomationHookRule, type ContextSignal } from '@agentmux/core'
import type { HookDestination } from '../src/automation-hook-runner.js'
import { fixture, person, ref, target, source } from './helpers/context-heartbeat.js'

afterEach(() => {vi.useRealTimers()})
const group:AutomationHookRule = { event:'group',prompt:'Review changes',thread:'shared',debounceMs:30000,maxWaitMs:40000,revision:0 }
const privateFields = {
  senderId:'private-sender-179', id:'private-message-291', text:'private-body-901',
  channelId:'private-chat-418', accountId:'private-account-783'
}
function live(accountId=source.accountId) {
  vi.useFakeTimers({toFake:['Date']})
  const f = fixture(true,accountId)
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
  expect(f.collect.mock.calls[0]![4]).toEqual({automation:true})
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
  expect(body).toContain('2 messages')
  const history = await f.history()
  expect(history.events.map(e=>e.execution?.status)).toEqual(['accepted','accepted'])
  expect(f.collect.mock.calls[0]![0]).toMatchObject({accountId:privateFields.accountId,channelId:privateFields.channelId})
  for (const value of Object.values(privateFields)) {
    for (const [,input] of threads.dispatch.mock.calls) expect(input).not.toContain(value)
    expect(JSON.stringify(history)).not.toContain(value)
  }
  expect(f.send).not.toHaveBeenCalled()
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
    args[10]!(ref)
    throw new Error('ack lost')
  })
  threads.inspectOccurrence.mockReturnValue(ref)
  await poll()
  f.reopen(); start()
  await poll()
  const receipt = (await f.history()).events[0]!
  expect(receipt.execution).toMatchObject({status:'unknown',threadId:'original'})
  threads.reconcileOccurrence.mockResolvedValue({...ref,accepted:true})
  threads.readHistory.mockResolvedValue({entries:[{operationId:receipt.submissionId,agentSessionId:'worker',nativeResult:{state:'completed'}}]})
  expect((await f.history()).events[0]!.execution?.status).toBe('completed')
  expect(threads.reconcileOccurrence).toHaveBeenLastCalledWith(receipt.scheduleId,receipt.at)
  expect(threads.dispatch).toHaveBeenCalledTimes(1)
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
    args[10]!({threadId:'retained',agentSessionId:'exact'})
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
    agentSessionId:'worker',destination:direct.destination})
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
      args[10]!({agentSessionId:'worker'})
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
    args[10]!({threadId:'original',agentSessionId:'worker'})
    if (reason==='permission') throw new AgentMuxError('Check permission','CONTROL_PERMISSION_DENIED')
    throw Error('Lost acknowledgement')
  })
  await poll()
  f.reopen();start()
  await poll(20000)
  expect(threads.dispatch).toHaveBeenCalledTimes(1)
  expect((await f.history()).events[0]?.execution).toMatchObject({status:'unknown',threadId:'original',agentSessionId:'worker'})
})
