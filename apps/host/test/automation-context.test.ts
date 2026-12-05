import type { ContinuousProgressInputFacts } from '@agentmux/core/schedule-rpc'
import { DatabaseSync } from 'node:sqlite'
import { it, expect, vi, afterEach } from 'vitest'
import { type AutomationHookRule, type UserContextCaller, parseAutomationHookParams } from '@agentmux/core'
import { fixture, source, ref, person, target, other } from './helpers/context-heartbeat.js'

afterEach(()=>vi.useRealTimers())
const deny={code:'CONTROL_PERMISSION_DENIED'}
const rule={event:'mention',thread:'reuse',prompt:'Inspect the request',debounceMs:0,maxWaitMs:30000,revision:0} as const
async function batch(access?:AutomationHookRule['access'], read:'metadata'|'summary'|'full'='full') {
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']})
  const f=fixture(true)
  const runId='run1'
  const worker:UserContextCaller={...person,agent:{hostId:'local',agentSessionId:'worker',runId}}
  const ownsInput=vi.fn(()=>true)
  const dispatch=vi.fn(async (_work:unknown,_note:string,tick:{operationId:string;occurrenceAt:number})=>{
    worker.agent!.submissionId=tick.operationId
    return {conversationId:'thread',agentSessionId:'worker',messageId:tick.operationId}
  })
  const facts=vi.fn(async():Promise<ContinuousProgressInputFacts|undefined>=>({delivery:'terminal-confirmed',nativeResult:{state:'unknown'}}))
  const threads={dispatch,ownsInput,isDispatching:()=>false,inspectOccurrence:vi.fn(),reconcileOccurrence:vi.fn(),readHistory:vi.fn(),executionFacts:facts}
  const start=()=>f.host.runner.start({threads,resource:async()=>({path:'/homes'})})
  start()
  const grant={...ref,target,source,userId:'local' as const,scope:{read}}
  await f.host.owner.call('context.subscribe',grant,person)
  const hooks=()=>f.host.automationHooks
  const config={target,...ref,enabled:true,rule:{...rule,...(access && {access})}}
  await hooks().call('automation.hook',config,person)
  const events=['a','b','c'].map((id,i)=>({kind:'text' as const,id,at:Date.now()+1,text:'body-'+id,senderId:'sender',
    ...(i===1 ? {automationEvent:'group' as const} : {...(i===0 ? {mentions:[source.accountId]} : {}),automationEvent:'mention' as const})}))
  f.collect.mockResolvedValueOnce({cursor:'1',more:false,events})
  vi.setSystemTime(Date.now()+10)
  await f.host.runner.poll()
  await f.host.runner.poll()
  const receipt=(await f.history()).events[0]!
  expect(receipt.execution).toMatchObject({status:'accepted',count:2})
  const request={target,receiptId:receipt.id}
  const hit={...request,sequence:3}
  const readHit=()=>hooks().call('automation.hit',hit,worker)
  return {f,facts,worker,events,ownsInput,start,request,hit,readHit,hooks,dispatch,config}
}

it('binds only A and C to a paged receipt, keeps B unread, and rechecks access on reopen',async()=>{
  const {f,facts,worker,ownsInput,start,request,readHit,hooks,dispatch,hit}=await batch('hits')
  expect(dispatch.mock.calls[0]?.[1]).toContain('amux automation hits')
  expect(dispatch.mock.calls[0]?.[1]).not.toContain('body-a')
  const first=await hooks().call('automation.hits',{...request,limit:1},worker)
  expect(first).toMatchObject({next:1,items:[{sequence:1,preview:'body-a'}]})
  expect(await hooks().call('automation.hits',{...request,after:first.next!},worker)).toMatchObject({next:null,items:[{sequence:3}]})
  expect((await readHit()).event?.text).toBe('body-c')
  await expect(hooks().call('automation.hit',{...hit,sequence:2},worker)).rejects.toMatchObject(deny)
  await expect(hooks().call('automation.hit',{...hit,before:1},worker)).rejects.toMatchObject(deny)
  await expect(hooks().call('automation.hit',{...hit,target:other},worker)).rejects.toMatchObject(deny)
  expect((await f.host.owner.call('context.events',ref,person)).subscription.reviewed).toBe(0)
  await expect(f.host.owner.call('context.events',ref,worker)).rejects.toMatchObject(deny)
  f.reopen(); start()
  expect((await readHit()).event?.text).toBe('body-c')
  for (const end of [
    undefined,
    {delivery:'unconfirmed',nativeResult:{state:'unknown'}},
    {delivery:'native-admitted',nativeResult:{state:'completed',observedAt:Date.now()}},
    {delivery:'terminal-confirmed',nativeResult:{state:'unknown'},returnedIdle:{state:'returned-idle',observedAt:Date.now()}}
  ] as const) {
    facts.mockResolvedValueOnce(end)
    await expect(readHit()).rejects.toMatchObject(deny)
  }
  ownsInput.mockReturnValueOnce(false)
  await expect(readHit()).rejects.toMatchObject(deny)
  f.assertOwnAgent.mockRejectedValueOnce(Error('audience changed'))
  await expect(readHit()).rejects.toThrow('audience changed')
  for (const changed of [{agentSessionId:'new'},{hostId:'remote'},{submissionId:'earlier'}]) {
    await expect(hooks().call('automation.hit',hit,{...worker,agent:{...worker.agent!,...changed}})).rejects.toMatchObject(deny)
  }
  const db=new DatabaseSync(f.path)
  try { db.exec("UPDATE hook_batches SET status='unknown'") } finally {db.close()}
  await expect(readHit()).rejects.toMatchObject(deny)
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('does not restore a worker’s earlier access when the user reopens the subscription',async()=>{
  const {f,readHit,hit,hooks}=await batch('hits')
  expect((await readHit()).event?.text).toBe('body-c')
  for (const [expectedRevision,receiving] of [false,true].entries()) {
    await f.host.owner.call('context.delivery',{target,...ref,receiving,expectedRevision},person)
    await expect(readHit()).rejects.toMatchObject(deny)
  }
  expect((await hooks().call('automation.hit',hit,person)).event?.text).toBe('body-c')
})

it('allows explicit local inspection, never gives default, shared or delegated access',async()=>{
  const {hooks,readHit,hit,request}=await batch()
  await expect(readHit()).rejects.toMatchObject(deny)
  expect((await hooks().call('automation.hit',hit,person)).event?.text).toBe('body-c')
  expect(()=>parseAutomationHookParams('automation.hook',{target,...ref,enabled:true,rule:{...rule,access:'hits',thread:'shared'}})).toThrow()
  const main={...person,agent:{hostId:'local',agentSessionId:'private'}}
  await hooks().call('automation.hook',{target,...ref,enabled:false,delegated:true},person)
  await expect(hooks().call('automation.hook',{target,...ref,enabled:true,rule:{...rule,revision:1,access:'hits'}},main)).rejects.toMatchObject(deny)
  await expect(hooks().call('automation.hits',request,main)).rejects.toMatchObject(deny)
})

it('limits expansion to five shared neighbors, and a rule edit or grant revocation fences the old delivery',async()=>{
  const {worker,readHit,hooks,hit,config,f}=await batch('around')
  expect((await hooks().call('automation.hit',{...hit,before:1},worker)).neighbors).toEqual([
    {sequence:2,state:'current',preview:'body-b',truncated:false}])
  await expect(hooks().call('automation.hit',{...hit,before:6},worker)).rejects.toThrow()
  await hooks().call('automation.hook',{...config,rule:{...config.rule,revision:1,prompt:'Changed'}},person)
  await expect(readHit()).rejects.toMatchObject(deny)
  await f.host.owner.call('context.revoke',ref,person)
  await expect(hooks().call('automation.hit',hit,person)).rejects.toMatchObject(deny)
})

it.each(['metadata','summary'] as const)('does not disclose mentions or originals in %s',async read=>{
  const {readHit,hit,hooks,worker}=await batch('around',read)
  const page=await hooks().call('automation.hits',{target,receiptId:hit.receiptId},worker)
  expect(page.items.every(i=>i.issue && i.preview===undefined)).toBe(true)
  expect(await readHit()).toMatchObject({hit:{issue:expect.stringMatching(/metadata|withheld/i)}})
  const result=await hooks().call('automation.hit',{...hit,before:1},worker)
  expect(result.event).toBeUndefined()
  expect(JSON.stringify(result)).not.toContain('body-c')
  if(read==='metadata') expect(JSON.stringify(result)).not.toContain('body-b')
})

it('returns no substitute for an edited or withdrawn hit',async()=>{
  const {f,events,hooks,request,worker,readHit}=await batch('around')
  const at=events[0]!.at
  f.collect.mockResolvedValueOnce({cursor:'2',more:false,events:[
    {kind:'text',id:'a',at,senderId:'sender',text:'edited',updatedAt:at+1},
    {kind:'text',id:'c',at,senderId:'sender',text:'',deleted:true}]})
  await f.sync()
  expect((await hooks().call('automation.hits',request,worker)).items.map(i=>i.state)).toEqual(['unavailable','unavailable'])
  expect((await readHit()).event).toBeUndefined()
})
