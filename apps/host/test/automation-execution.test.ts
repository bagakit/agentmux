import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError, type AutomationHookRule, type ContextSignal } from '@agentmux/core'
import type { HookDestination } from '../src/automation-hook-runner.js'
import { fixture, person, ref, target, source } from './helpers/context-heartbeat.js'

afterEach(() => {vi.useRealTimers()})
const group:AutomationHookRule = { event:'group',prompt:'Review changes',thread:'shared',debounceMs:30000,maxWaitMs:40000,revision:0 }
function live() {
  vi.useFakeTimers({toFake:['Date']})
  const f = fixture(true)
  const dispatch = vi.fn<HookDestination['threads']['dispatch']>(async (_,__,tick,current,_report,_path,_authorize,_original,_agent,verify) => {
    await current()
    await verify!('worker')
    return {conversationId:'thread',agentSessionId:'worker',messageId:tick.operationId}
  })
  const threads = {dispatch,isDispatching:vi.fn(()=>false),inspectOccurrence:vi.fn(),reconcileOccurrence:vi.fn(),readHistory:vi.fn()}
  const start = () => f.host.runner.start({threads,resource:async()=>({path:'/homes'})})
  const edit = (rule:AutomationHookRule=group,enabled=true) =>
    f.host.automationHooks.call('automation.hook',{...ref,target,enabled,rule},person)
  const advance = (ms:number) => vi.setSystemTime(Date.now()+ms)
  const poll = async(ms=0) => {advance(ms);await f.host.runner.poll()}
  const page = (events:ContextSignal[],more=false) =>
    f.collect.mockResolvedValueOnce({cursor:String(Date.now()),events,more})
  const message = (id:string,fields:Partial<ContextSignal>={}):ContextSignal => ({
    id,senderId:'sender',kind:'text',text:'DO NOT SEND',automationEvent:'group',at:Date.now(),...fields})
  start()
  return {f,threads,start,edit,advance,poll,page,message}
}

it('keeps approved native hits independent of history, Main heartbeat and review, with bounded debounce and restart',async()=>{
  const {f,threads,start,edit,advance,poll,page,message} = live()
  await f.grant()
  await edit()
  await edit({...group,event:'mention',thread:'reuse',debounceMs:0})
  expect(f.collect).not.toHaveBeenCalled()
  advance(100)
  const first = message('first')
  page([message('old',{at:1}),message('mine',{senderId:source.accountId}),first,first,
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
  expect(body).not.toMatch(/DO NOT SEND|sender-id-raw|room/i)
  expect((await f.history()).events.map(e=>e.execution?.status)).toEqual(['accepted','accepted'])
  expect(f.send).not.toHaveBeenCalled()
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
    page([{id:signal.id,at:signal.at,senderId:'sender',text:'',kind:'text',deleted:true}])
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
  threads.dispatch.mockRejectedValueOnce(new Error('ack lost'))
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
