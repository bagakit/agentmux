import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { parseAutomationHookResult, type AutomationHookRule, type AutomationMatterPlan, type AutomationMatterQuery,
  type AutomationMatterRequest, type ContextSignal, type UserContextCaller, type UserContextChannel } from '@agentmux/core'
import type { HookDestination } from '../src/automation-hook-runner.js'
import { matterPage } from '../src/automation-matters.js'
import { fixture, other, person, ref, source, target } from './helpers/context-heartbeat.js'

afterEach(()=>{vi.useRealTimers()})
const main = {...person,agent:{hostId:'local',agentSessionId:'private'}}
const denied={code:'CONTROL_PERMISSION_DENIED'}
const conflict={code:'INVALID_CONTROL_REQUEST'}
const prompt='Review only'
const home={...ref,target}
const suggestion:AutomationMatterPlan={title:'Check the release',state:'working',commitments:[]}
const plan:AutomationMatterPlan={title:'Private decision',state:'waiting',nextStep:'Ask the owner',commitments:[
  {id:'decision',owner:'me',text:'Confirm the date',state:'open'}]}
const originalText='Secret native text for the original reader'

function message(id:string,parentId?:string):ContextSignal {
  return {id,senderId:'peer',kind:'text',text:originalText,at:Date.now(),
    ...(parentId ? {parentId,automationEvent:'group'} : {automationEvent:'mention'})}
}

async function setup(followUpMs=60_000) {
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']})
  const collect=vi.fn<UserContextChannel['collect']>()
  const f=fixture(true,source.accountId,undefined,[{
    adapterId:source.adapterId,account:async(_signal,id)=>id??source.accountId,collect,
    capabilities:['history','automation'],automationEvents:['mention','group']}])
  const dispatch=vi.fn<HookDestination['threads']['dispatch']>(async(_work,_body,tick,check,_report,_path,_authorize,_original,_agent,verify)=>{
    await check()
    await verify!('private')
    return {conversationId:'main',agentSessionId:'private',messageId:tick.operationId}
  })
  const start=()=>f.host.runner.start({threads:{dispatch,isDispatching:()=>false,validateDestination:vi.fn(async()=>{}),
    inspectOccurrence:vi.fn(),reconcileOccurrence:vi.fn(),readHistory:vi.fn()},resource:async()=>({path:'/homes'})})
  const reopen=()=>{f.reopen();start()}
  start()
  await f.grant()
  const rule:AutomationHookRule={event:'mention',prompt,destination:{kind:'mote'},revision:0,
    debounceMs:0,maxWaitMs:1_000,triage:{followUpMs}}
  await f.host.automationHooks.call('automation.hook',{...home,enabled:true,rule},person)
  const poll=async(events?:ContextSignal[])=>{
    if (events) collect.mockResolvedValueOnce({cursor:String(Date.now()),events,more:false})
    await f.host.runner.poll()
  }
  const list=async(query:AutomationMatterQuery={})=>{
    const input={target,...query}
    return parseAutomationHookResult('automation.matters',await f.host.automationHooks.call('automation.matters',input,person),input)
  }
  const item=async(receiptId:number,change?:AutomationMatterRequest['change'],caller:UserContextCaller=person)=>{
    const input={target,receiptId,...(change&&{change})}
    return parseAutomationHookResult('automation.matter',await f.host.automationHooks.call('automation.matter',input,caller),input)
  }
  const arrive=async()=>{
    await poll([message('new')]);await poll()
    const root=(await f.history()).events[0]!
    expect(root.execution?.status).toBe('accepted')
    return root.id
  }
  return {f,start,reopen,poll,arrive,item,list,dispatch,collect,rule}
}

it('discovers earlier roots on reopen, folds replies into one item and never copies a native body',async()=>{
  const {f,reopen,poll,arrive,item,list,collect}=await setup()
  const receiptId=await arrive()
  const trigger=(await f.history()).events[0]!
  reopen()
  const before=await list()
  expect(before).toMatchObject({items:[{receiptId,source,event:'mention',at:trigger.at,
    status:'accepted',subscriptionId:ref.subscriptionId,revision:0,latestReceiptId:receiptId}],next:null})
  expect(JSON.stringify(before)).not.toContain(originalText)
  expect((await list({filter:'review'})).items).toEqual(before.items)
  expect((await list({filter:'open'})).items).toEqual(before.items)
  vi.setSystemTime(Date.now()+16_000)
  await poll([message('reply','new')])
  const child=(await f.history()).events[0]!
  expect(child.execution?.following).toBe(receiptId)
  expect((await list()).items).toMatchObject([{receiptId,latestReceiptId:child.id,status:'pending'}])
  await poll()
  const requested=await item(child.id,undefined,main)
  expect(requested).toMatchObject({requestedReceiptId:child.id,receiptId,latestAt:child.at,status:'accepted'})
  expect(requested).not.toHaveProperty('source')
  await item(child.id,{action:'save',plan,revision:0})
  reopen()
  const latest=await item(receiptId)
  expect(latest).toMatchObject({receiptId,plan,revision:1,latestReceiptId:child.id})
  expect(latest).not.toHaveProperty('requestedReceiptId')
  expect((await list()).items).toEqual([latest])
  expect(collect).toHaveBeenCalledTimes(2)
  const db=new DatabaseSync(f.path,{readOnly:true})
  try {expect(JSON.stringify(db.prepare('SELECT * FROM hook_matters').all())).not.toContain(originalText)}
  finally {db.close()}
})

it('authorizes only the current private Main on its delivered receipt and never projects private decisions to it',async()=>{
  const {f,poll,list,item}=await setup()
  await poll([message('new')])
  const id=(await f.history()).events[0]!.id
  await expect(item(id,undefined,main)).rejects.toMatchObject(denied)
  await poll()
  const proposal={revision:0,action:'propose' as const,plan:suggestion}
  await expect(f.host.automationHooks.call('automation.matters',{target},main)).rejects.toMatchObject(denied)
  await expect(item(id,proposal)).rejects.toMatchObject(denied)
  await expect(item(id,{revision:0,action:'save',plan},main)).rejects.toMatchObject(denied)
  await expect(item(id,proposal,{...main,agent:{...main.agent,agentSessionId:'foreign'}})).rejects.toMatchObject(denied)
  expect(await item(id,proposal,main)).toMatchObject({revision:1,proposal:suggestion})
  for (const action of ['accept','dismiss'] as const)
    await expect(item(id,{action,revision:1},main)).rejects.toMatchObject(denied)
  expect(await item(id,{revision:1,action:'accept'})).toMatchObject({revision:2,plan:suggestion})
  expect((await list({filter:'review'})).items).toHaveLength(0)
  expect((await list({filter:'working'})).items).toHaveLength(1)
  await item(id,{revision:2,action:'save',plan})
  const proposed=await item(id,{...proposal,revision:3},main)
  expect(proposed).not.toHaveProperty('plan')
  expect(proposed).not.toHaveProperty('source')
  expect(JSON.stringify(await item(id,undefined,main))).not.toContain(plan.nextStep)
  expect(await item(id)).toMatchObject({revision:4,plan,proposal:suggestion})
  await expect(item(id,{action:'accept',revision:4})).rejects.toMatchObject(conflict)
  expect((await list({filter:'review'})).items).toHaveLength(1)
  expect(await item(id,{action:'dismiss',revision:4})).toMatchObject({revision:5,plan})
  expect(await item(id)).not.toHaveProperty('proposal')
  expect((await list({filter:'waiting'})).items).toHaveLength(1)
  expect(f.send).not.toHaveBeenCalled()
})

it('retains commitment identities and uses only confirmed outstanding deadlines across expiry, completion and reopen',async()=>{
  const {f,list,item,arrive,reopen}=await setup()
  const id=await arrive(),dueAt=Date.now()+60_000
  const active={...plan,commitments:[{...plan.commitments[0]!,dueAt}]}
  await item(id,{action:'propose',revision:0,plan:active},main)
  expect((await list({filter:'promises'})).items).toHaveLength(0)
  await item(id,{action:'accept',revision:1})
  expect((await list({filter:'promises'})).items).toHaveLength(1)
  await expect(item(id,{action:'save',revision:2,plan:suggestion})).rejects.toMatchObject(conflict)
  await expect(item(id,{action:'save',revision:2,plan:{...active,state:'closed'}})).rejects.toMatchObject(conflict)
  vi.setSystemTime(dueAt-1)
  expect(await list({filter:'overdue'})).toEqual({items:[],next:null,nextDueAt:dueAt})
  expect(await list({filter:'active'})).not.toHaveProperty('nextDueAt')
  vi.setSystemTime(dueAt)
  reopen()
  await expect(item(id,undefined,main)).rejects.toMatchObject(denied)
  await expect(item(id,{action:'propose',revision:2,plan:suggestion},main)).rejects.toMatchObject(denied)
  const overdue=(await list({filter:'overdue'})).items
  expect(overdue).toMatchObject([{receiptId:id,status:'accepted',plan:active,revision:2}])
  expect(overdue[0]).not.toHaveProperty('observingUntil')
  vi.setSystemTime(dueAt-1)
  expect((await list({filter:'overdue'})).items).toHaveLength(0)
  vi.setSystemTime(dueAt+1)
  await f.host.owner.call('context.revoke',ref,person)
  const kept:AutomationMatterPlan={...active,state:'closed',commitments:[{...active.commitments[0]!,state:'kept'}]}
  await item(id,{action:'save',revision:2,plan:kept})
  expect((await list()).items).toHaveLength(0)
  expect((await list({filter:'promises'})).items).toHaveLength(0)
  expect((await list({filter:'overdue'})).items).toHaveLength(0)
  expect((await list({filter:'closed'})).items).toMatchObject([{receiptId:id,plan:kept}])
  await item(id,{action:'save',revision:3,plan:active})
  reopen()
  expect((await list()).items).toMatchObject([{receiptId:id,plan:active,revision:4}])
  expect((await list({filter:'overdue'})).items).toHaveLength(1)
})

it('uses compare-and-swap for personal edits and proposals and keeps unrelated Homes and Mote identities separate',async()=>{
  const {f,item,list,arrive,reopen}=await setup()
  const id=await arrive()
  const writes=await Promise.allSettled([
    item(id,{action:'save',revision:0,plan}),
    item(id,{action:'propose',revision:0,plan:suggestion},main)
  ])
  expect(writes.filter(write=>write.status==='fulfilled')).toHaveLength(1)
  expect(writes.filter(write=>write.status==='rejected')).toMatchObject([{reason:conflict}])
  expect((await item(id)).revision).toBe(1)
  await item(id,{action:'save',revision:1,plan})
  await expect(item(id,{action:'save',revision:1,plan})).rejects.toMatchObject(conflict)
  await expect(f.host.automationHooks.call('automation.matter',{target:other,receiptId:id},person)).rejects.toMatchObject(denied)
  expect((await f.host.automationHooks.call('automation.matters',{target:other},person)).items).toEqual([])
  f.changeMote('replacement')
  reopen()
  await expect(item(id)).rejects.toMatchObject(denied)
  await expect(item(id,undefined,main)).rejects.toMatchObject(denied)
  expect((await list()).items).toEqual([])
  f.changeMote('original')
  expect((await list()).items).toMatchObject([{receiptId:id,revision:2,plan}])
  f.changeMain('successor')
  await expect(item(id,undefined,main)).rejects.toMatchObject(denied)
  const successor={...main,agent:{...main.agent,agentSessionId:'successor'}}
  expect(await item(id,undefined,successor)).not.toHaveProperty('plan')
})

it('keeps identical room and native IDs separate across accounts and revokes just the original receipt',async()=>{
  const {f,poll,list,item,rule,collect}=await setup()
  const second={...home,subscriptionId:'other-account'}
  const another={...source,accountId:'another'}
  await f.host.owner.call('context.subscribe',{...second,source:another,userId:'local'},person)
  await f.host.automationHooks.call('automation.hook',{...second,rule,enabled:true},person)
  collect.mockResolvedValue({cursor:'live',events:[message('same')],more:false})
  await poll();await poll()
  vi.setSystemTime(Date.now()+1_001)
  await poll()
  const items=(await list()).items
  expect(items).toHaveLength(2)
  const first=items.find(entry=>entry.subscriptionId===ref.subscriptionId)!
  const peer=items.find(entry=>entry.subscriptionId===second.subscriptionId)!
  expect(first.source).toEqual(source)
  expect(peer.source).toEqual(another)
  await item(first.receiptId,{action:'save',revision:0,plan})
  await f.host.owner.call('context.revoke',ref,person)
  await expect(item(first.receiptId,undefined,main)).rejects.toMatchObject(denied)
  expect(await item(peer.receiptId,undefined,main)).toMatchObject({receiptId:peer.receiptId,revision:0})
  expect(await item(peer.receiptId)).not.toHaveProperty('plan')
})

it.each(['stop','pause','revoke','retention','revision'] as const)('fences Main access on %s while preserving personal work',async action=>{
  const {f,item,arrive,rule,reopen}=await setup()
  const id=await arrive()
  await item(id,{action:'save',revision:0,plan})
  if (action==='stop') await f.host.automationHooks.call('automation.hook',
    {...home,enabled:true,followUp:{receiptId:id,action:'stop'}},person)
  if (action==='pause') await f.host.owner.call('context.delivery',{...home,expectedRevision:0,receiving:false},person)
  if (action==='revoke') await f.host.owner.call('context.revoke',ref,person)
  if (action==='retention') await f.host.owner.call('context.source',{source,enabled:true,retention:'metadata'},person)
  if (action==='revision') await f.host.automationHooks.call('automation.hook',
    {...home,enabled:true,rule:{...rule,prompt:'A different intent',revision:1}},person)
  reopen()
  await expect(item(id,undefined,main)).rejects.toMatchObject(denied)
  await expect(item(id,{action:'propose',revision:1,plan:suggestion},main)).rejects.toMatchObject(denied)
  expect(await item(id)).toMatchObject({plan,revision:1})
  expect((await item(id)).observingUntil).toBeUndefined()
})

it('accepts a delivered one-shot proposal with no live observation and rejects a non-triage receipt',async()=>{
  const {f,arrive,poll,item,list}=await setup(0)
  const root=await arrive()
  expect(await item(root,undefined,main)).not.toHaveProperty('observingUntil')
  await item(root,{action:'propose',plan:suggestion,revision:0},main)
  await f.host.automationHooks.call('automation.hook',{...home,enabled:true,rule:{
    event:'group',destination:{kind:'mote'},prompt,revision:0,debounceMs:0,maxWaitMs:1_000}},person)
  vi.setSystemTime(Date.now()+16_000)
  await poll([{...message('ordinary'),automationEvent:'group'}])
  await poll()
  const plain=(await f.history()).events[0]!
  expect(plain.execution).toMatchObject({event:'group',status:'accepted'})
  await expect(item(plain.id)).rejects.toMatchObject(denied)
  await expect(item(plain.id,undefined,main)).rejects.toMatchObject(denied)
  expect((await list()).items.map(row=>row.receiptId)).toEqual([root])
})

it('pages new arrivals by root, hides unedited cancellations and preserves explicitly saved decisions',async()=>{
  const {f,poll,list,item,reopen}=await setup()
  expect((await list()).items).toEqual([])
  await poll(Array.from({length:25},(_,n)=>message('topic-'+n)))
  const page=await list()
  expect(page.items).toHaveLength(20)
  expect(page.next).toBe(page.items.at(-1)!.receiptId)
  const next=await list({before:page.next!})
  expect(next.items).toHaveLength(5)
  expect(next.next).toBeNull()
  const roots=[...page.items,...next.items].map(row=>row.receiptId)
  expect(roots).toEqual(Array.from({length:25},(_,i)=>25-i))
  const selected=roots[9]!
  await item(selected,{action:'save',revision:0,plan})
  await f.host.owner.call('context.revoke',ref,person)
  reopen()
  expect((await list({filter:'all'})).items).toMatchObject([{receiptId:selected,plan,status:'cancelled'}])
  expect((await item(roots[0]!)).status).toBe('cancelled')
})

it('seeks only due open commitments even with thousands of future deadlines and retains root ordering',async()=>{
  const {f,poll,item,list}=await setup()
  await poll([message('a'),message('b'),message('c')])
  const now=Date.now()
  for (const [index,dueAt] of [now-10,now,now-20].entries()) {
    await item(index+1,{action:'save',revision:0,plan:{...plan,commitments:[{...plan.commitments[0]!,dueAt}]}})
  }
  const db=new DatabaseSync(f.path)
  try {
    const scope=String(db.prepare('SELECT scope FROM hook_matters WHERE root=1').get()!.scope)
    // Use real SQLite indexes and the production insertion trigger. These
    // unrelated future commitments have no dispatchable messages or actions.
    db.exec(`BEGIN;
      WITH RECURSIVE ids(n) AS (SELECT 4 UNION ALL SELECT n+1 FROM ids WHERE n<2003)
      INSERT INTO context_ready(id,scope,at,subscription,schedule,submission,through)
        SELECT n,scope,at+n,subscription,schedule,'future-'||n,through FROM ids CROSS JOIN context_ready WHERE id=1;
      INSERT INTO hook_batches(id,rule,event,revision,status,due,size,matter,destination)
        SELECT r.id,b.rule,b.event,b.revision,'accepted',0,1,'future-'||r.id,b.destination
        FROM context_ready r CROSS JOIN hook_batches b WHERE b.id=1 AND r.id>=4;`)
    db.prepare('UPDATE hook_matters SET plan=?,promises=1,due=? WHERE root>=4')
      .run(JSON.stringify({...plan,commitments:[{...plan.commitments[0]!,dueAt:now+1_000_000}]}),now+1_000_000)
    db.exec('COMMIT')
    expect(db.prepare('SELECT count(*) AS n FROM hook_matters').get()?.n).toBe(2003)
    for (const filter of ['all','active','review','working','open','waiting','closed','promises','overdue'] as const) {
      const steps=db.prepare('EXPLAIN QUERY PLAN '+matterPage(filter))
        .all(scope,Number.MAX_SAFE_INTEGER,...(filter==='overdue'?[now]:[]),51).map(row=>String(row.detail)).join(' ')
      expect(steps).toContain('SEARCH hook_matters USING INDEX matter_')
      if (filter==='overdue') expect(steps).toMatch(/matter_due .*scope=.*due</)
      else expect(steps).not.toContain('TEMP B-TREE')
    }
  } finally {db.close()}
  const first=await list({filter:'overdue',limit:2})
  expect(first.items.map(row=>row.receiptId)).toEqual([3,2])
  expect(first.next).toBe(2)
  const second=await list({filter:'overdue',before:first.next!,limit:2})
  expect(second.items.map(row=>row.receiptId)).toEqual([1])
  expect(second.next).toBeNull()
  expect((await list({filter:'promises',limit:1})).items[0]?.receiptId).toBe(2003)
})

it('uses the exact local source name on the personal board and keeps private labels out of Main receipts',async()=>{
  const {f,arrive,item,list}=await setup()
  const name='Release review'
  await f.host.owner.call('context.source',{source,enabled:true,displayName:name,continuous:false,retention:'full'},person)
  const id=await arrive()
  const settings=await f.host.automationHooks.call('automation.hooks',{target},person)
  expect(settings.hooks[0]).toMatchObject({displayName:name,source})
  expect((await list()).items[0]).toMatchObject({displayName:name,source,receiptId:id})
  expect(await item(id)).toMatchObject({displayName:name})
  const restricted=await f.host.automationHooks.call('automation.hooks',{target},main)
  expect(restricted.hooks[0]).not.toHaveProperty('displayName')
  expect(await item(id,undefined,main)).not.toHaveProperty('displayName')
})
