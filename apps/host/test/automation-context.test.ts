import type { ContinuousProgressInputFacts } from '@agentmux/core/schedule-rpc'
import { dirname, join } from 'node:path'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { it, expect, vi, afterEach } from 'vitest'
import { type AutomationHookRule, type UserContextCaller, parseAutomationHookParams } from '@agentmux/core'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { readMatches } from '../src/automation-matches.js'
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
  const receipt=(await f.host.owner.call('context.sharing',{source},person)).items[0]!.latest!
  expect(receipt.execution).toMatchObject({status:'accepted',count:2})
  const request={target,receiptId:receipt.id}
  const hit={...request,sequence:3}
  const readHit=()=>hooks().call('automation.hit',hit,worker)
  return {f,facts,worker,events,ownsInput,start,request,hit,readHit,hooks,dispatch,config,threads,receipt}
}

async function mainBatch(read:'full'|'summary'|'metadata'){
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']})
  const f=fixture(true)
  // The original private Main delivered this batch before the current Main took over.
  const main={...person,agent:{hostId:'local',agentSessionId:'private'}}
  const prior={...person,agent:{hostId:'local',agentSessionId:'previous'}}
  f.changeMain('previous')
  const dispatch=vi.fn(async (_work:unknown,_note:string)=>({conversationId:'original',agentSessionId:'previous',messageId:'received'}))
  const threads={dispatch,
    isDispatching:()=>false,inspectOccurrence:vi.fn(),reconcileOccurrence:vi.fn(),readHistory:vi.fn()}
  f.host.runner.start({threads,resource:async()=>({path:'/homes'})})
  await f.host.owner.call('context.subscribe',{...ref,target,source,userId:'local',scope:{read}},person)
  await f.host.automationHooks.call('automation.hook',{target,...ref,enabled:false,delegated:true,delegatedObservation:'main'},person)
  const watch={target,...ref,enabled:true,rule:{event:'mention',destination:{kind:'mote'},
    prompt:'Check the decision privately.',revision:0,debounceMs:0,maxWaitMs:30000}} as const
  await f.host.automationHooks.call('automation.hook',watch,prior)
  f.collect.mockResolvedValueOnce({cursor:'1',more:false,events:Array.from({length:34},(_,i)=>({
    id:'m'+i,at:Date.now()+1,kind:'text',senderId:'a',text:'message '+i,
    automationEvent:i===12||i===33?'mention':'group'
  }))})
  vi.setSystemTime(Date.now()+10)
  await f.host.runner.poll()
  await f.host.runner.poll()
  const receipt=(await f.host.owner.call('context.sharing',{source},person)).items[0]!.latest!
  expect(receipt.execution).toMatchObject({status:'accepted',agentSessionId:'previous',count:2})
  const wire=dispatch.mock.calls[0]![1]
  expect(wire).not.toContain('message 33')
  const input=/amux automation hits --input -[^\n]*\n([^\n]+)/.exec(wire)
  expect(input).toBeTruthy()
  const request=JSON.parse(input![1]!)
  expect(request).toEqual({target,receiptId:receipt.id})
  f.changeMain('private')
  f.reopen()
  return {f,hooks:f.host.automationHooks,request,threads,main,prior,watch}
}

it('checks only the original unconfirmed input and fences a new Main term even for the same Session',async()=>{
  const {f,hooks,request,threads,main}=await mainBatch('full')
  const db=new DatabaseSync(f.path)
  try {db.prepare("UPDATE hook_batches SET status='unknown',due=0 WHERE id=?").run(request.receiptId)} finally {db.close()}
  f.host.runner.start({threads,resource:async()=>({path:'/homes'})})
  const read=()=>hooks.call('automation.hits',request,main)
  for(const reply of [undefined,{accepted:true,agentSessionId:'other'},{accepted:false,agentSessionId:'previous'}]){
    threads.reconcileOccurrence.mockResolvedValueOnce(reply)
    await expect(read()).rejects.toMatchObject(deny)
  }
  threads.reconcileOccurrence.mockImplementationOnce(async()=>{
    f.changeMain('other')
    f.changeMain('private')
    return {accepted:true,agentSessionId:'previous'}
  })
  await expect(read()).rejects.toMatchObject({code:'MOTE_MAIN_CHANGED'})
  expect((await read()).items.map(i=>i.sequence)).toEqual([13,34])
  expect(threads.dispatch).toHaveBeenCalledTimes(1)
  expect(threads.reconcileOccurrence).toHaveBeenCalledTimes(4)
})

it.each(['full','summary','metadata'] as const)('lets only the current private Main read its own %s matches across handoff',async read=>{
  const {f,hooks,request,main,prior,watch}=await mainBatch(read)
  const first=await hooks.call('automation.hits',{...request,limit:1},main)
  expect(first).toMatchObject({items:[{sequence:13}],next:13})
  const last=await hooks.call('automation.hits',{...request,after:first.next!},main)
  expect(last).toMatchObject({items:[{sequence:34}],next:null})
  const hit={...request,sequence:34}
  const current=await hooks.call('automation.hit',hit,main)
  if(read==='full')expect(current.event?.text).toBe('message 33')
  else {
    expect(current.event).toBeUndefined()
    expect(last.items[0]?.preview).toBeUndefined()
  }
  await expect(hooks.call('automation.hit',{...hit,sequence:14},main)).rejects.toMatchObject(deny)
  await expect(hooks.call('automation.hit',{...hit,before:1},main)).rejects.toMatchObject(deny)
  await expect(hooks.call('automation.hit',{...hit,target:other},main)).rejects.toMatchObject(deny)
  await expect(hooks.call('automation.hit',hit,prior)).rejects.toMatchObject(deny)
  expect((await f.host.owner.call('context.events',ref,main)).subscription.reviewed).toBe(0)
  await hooks.call('automation.hook',{...watch,enabled:false,rule:{...watch.rule,revision:1}},main)
  await expect(hooks.call('automation.hit',hit,main)).rejects.toMatchObject(deny)
  expect((await f.host.owner.call('context.events',ref,main)).events).toHaveLength(10)
})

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
  await expect(hooks().call('automation.hit',hit,{...person,agent:{hostId:'local',agentSessionId:'worker',runId:'run1'}})).rejects.toMatchObject(deny)
  for (const changed of [{agentSessionId:'new'},{hostId:'remote'},{submissionId:'earlier'}]) {
    await expect(hooks().call('automation.hit',hit,{...worker,agent:{...worker.agent!,...changed}})).rejects.toMatchObject(deny)
  }
  const db=new DatabaseSync(f.path)
  try { db.exec("UPDATE hook_batches SET status='unknown'") } finally {db.close()}
  await expect(readHit()).rejects.toMatchObject(deny)
  expect(dispatch).toHaveBeenCalledTimes(1)
})

const accepted = {threadId:'thread',agentSessionId:'worker',accepted:true}

async function reopenUnconfirmed() {
  const prepared=await batch('hits')
  const {f,start,receipt}=prepared
  const db=new DatabaseSync(f.path)
  try {db.prepare("UPDATE hook_batches SET status='unknown' WHERE id=?").run(receipt.id)} finally {db.close()}
  f.reopen()
  start()
  return prepared
}

it('retains an unconfirmed submission until the exact private Thread and current input agree',async()=>{
  const {hooks,worker,hit,readHit,threads,receipt,ownsInput,f}=await reopenUnconfirmed()
  const check=threads.reconcileOccurrence
  for (const changed of [{agentSessionId:'new'},{submissionId:'earlier'}]) {
    await expect(hooks().call('automation.hit',hit,{...worker,agent:{...worker.agent!,...changed}})).rejects.toMatchObject(deny)
  }
  expect(check).not.toHaveBeenCalled()
  for (const ref of [undefined,{...accepted,accepted:false},{...accepted,threadId:'other'},{...accepted,agentSessionId:'other'}]) {
    check.mockResolvedValueOnce(ref)
    await expect(readHit()).rejects.toMatchObject(deny)
    expect(check).toHaveBeenLastCalledWith(receipt.scheduleId,receipt.at)
  }
  check.mockResolvedValue(accepted)
  ownsInput.mockReturnValueOnce(false)
  await expect(readHit()).rejects.toMatchObject(deny)
  expect((await f.host.owner.call('context.sharing',{source},person)).items[0]?.latest?.execution?.status).toBe('unknown')
  expect((await readHit()).event?.text).toBe('body-c')
  expect(threads.dispatch).toHaveBeenCalledOnce()
})

for (const status of ['unknown','accepted'] as const) {
  it.each(['delivery','audience','mote'] as const)(`rechecks %s after a delayed ${status} receipt before sharing matches`,async change=>{
    const {f,threads,readHit,facts}=status==='unknown' ? await reopenUnconfirmed() : await batch('hits')
    const changeGrant=async()=>{
      if (change==='delivery') await f.host.owner.call('context.delivery',{target,...ref,receiving:false,expectedRevision:0},person)
      else if (change==='mote') f.changeMote('replacement')
      else f.assertOwnAgent.mockRejectedValue(Object.assign(Error('No longer private'),deny))
    }
    if (status==='unknown') threads.reconcileOccurrence.mockImplementationOnce(async()=>{
      await changeGrant()
      return accepted
    })
    else facts.mockImplementationOnce(async()=>{
      await changeGrant()
      return {delivery:'terminal-confirmed',nativeResult:{state:'unknown'}}
    })
    await expect(readHit()).rejects.toMatchObject(deny)
    expect(status==='unknown' ? threads.reconcileOccurrence : facts).toHaveBeenCalledOnce()
    expect(threads.dispatch).toHaveBeenCalledOnce()
  })
}

it('reconciles one submitted receipt without reading unrelated history or rewriting a confirmed read',async()=>{
  const {f,start,threads,readHit,receipt}=await reopenUnconfirmed()
  threads.reconcileOccurrence.mockResolvedValue(accepted)
  const read=async()=>{
    const rows=vi.spyOn(StatementSync.prototype,'all')
    const gets=vi.spyOn(StatementSync.prototype,'get')
    const writes=vi.spyOn(StatementSync.prototype,'run')
    const start=performance.now()
    try {
      expect((await readHit()).event?.text).toBe('body-c')
      const records=rows.mock.results.flatMap(r=>r.value).concat(gets.mock.results.map(r=>r.value))
      return {cost:{records:records.length,bytes:Buffer.byteLength(JSON.stringify(records)),writes:writes.mock.calls.length},
        ms:performance.now()-start}
    } finally {rows.mockRestore();gets.mockRestore();writes.mockRestore()}
  }
  const first=await read()
  expect(first.cost.writes).toBe(1)
  expect((await read()).cost.writes).toBe(0)
  expect(threads.reconcileOccurrence).toHaveBeenCalledExactlyOnceWith(receipt.scheduleId,receipt.at)
  const db=new DatabaseSync(f.path)
  try {
    db.exec(`INSERT INTO context_ready(scope,at,subscription,schedule,submission,through)
      SELECT original.scope,1,'other','outside',value,value FROM context_ready original CROSS JOIN json_each('[${Array.from({length:2000},(_,i)=>i).join(',')}]') WHERE original.subscription='first';
      INSERT INTO hook_batches(id,rule,event,revision,status,due,size)
      SELECT id,schedule,'group',1,'unknown',0,1 FROM context_ready WHERE subscription='other'`)
    db.prepare("UPDATE hook_batches SET status='unknown' WHERE id=?").run(receipt.id)
  } finally {db.close()}
  f.reopen()
  start()
  const later=await read()
  console.log(JSON.stringify({probe:'original-hook-receipt',unrelated:2000,first,later}))
  expect(later.cost).toEqual(first.cost)
  expect(threads.reconcileOccurrence).toHaveBeenCalledTimes(2)
  expect(threads.readHistory).not.toHaveBeenCalled()
  expect(threads.dispatch).toHaveBeenCalledOnce()
})

it('backs off repeated history observation while retaining an unknown receipt for recovery',async()=>{
  const {f,threads,receipt}=await reopenUnconfirmed()
  threads.reconcileOccurrence.mockResolvedValueOnce(undefined).mockResolvedValue(accepted)
  threads.readHistory.mockResolvedValueOnce({coverage:'unconfirmed',entries:[]}).mockResolvedValue({
    coverage:'recorded-inputs',
    entries:[{operationId:receipt.submissionId,agentSessionId:'worker',nativeResult:{state:'completed'}}]
  })
  const history=()=>f.host.automationHooks.call('automation.history',{target,from:0,to:Number.MAX_SAFE_INTEGER},person)

  const first=await history()
  expect(first.events[0]?.execution).toMatchObject({status:'unknown'})
  await history()
  expect(threads.reconcileOccurrence).toHaveBeenCalledOnce()
  expect(threads.readHistory).not.toHaveBeenCalled()

  vi.setSystemTime(Date.now()+1000)
  const acceptedPage=await history()
  expect(acceptedPage.events[0]?.execution).toMatchObject({status:'accepted',issue:expect.stringContaining('Refresh')})
  expect(threads.reconcileOccurrence).toHaveBeenCalledTimes(2)
  expect(threads.readHistory).toHaveBeenCalledOnce()

  vi.setSystemTime(Date.now()+1999)
  await history()
  expect(threads.readHistory).toHaveBeenCalledOnce()

  vi.setSystemTime(Date.now()+1)
  const completed=await history()
  expect(completed.events[0]?.execution?.status).toBe('completed')
  expect(threads.readHistory).toHaveBeenCalledTimes(2)
})

it('coalesces concurrent history reads for one receipt',async()=>{
  const {f,threads,receipt}=await reopenUnconfirmed()
  let release:(value:typeof accepted)=>void=()=>{}
  threads.reconcileOccurrence.mockImplementation(()=>new Promise<typeof accepted>(resolve=>{release=resolve}))
  threads.readHistory.mockResolvedValue({coverage:'unconfirmed',entries:[]})
  const history=()=>f.host.automationHooks.call('automation.history',{target,from:0,to:Number.MAX_SAFE_INTEGER},person)
  const first=history()
  for (let attempt=0; attempt<20 && !threads.reconcileOccurrence.mock.calls.length; attempt++)
    await new Promise<void>(resolve=>setImmediate(resolve))
  expect(threads.reconcileOccurrence).toHaveBeenCalledOnce()

  const second=history()
  await new Promise<void>(resolve=>setImmediate(resolve))
  expect(threads.reconcileOccurrence).toHaveBeenCalledOnce()
  release(accepted)
  const pages=await Promise.all([first,second])
  expect(pages.every(page=>page.events[0]?.execution?.status==='accepted')).toBe(true)
  expect(threads.readHistory).toHaveBeenCalledOnce()
  expect(receipt.id).toBe(pages[0]!.events[0]!.id)
})

it('limits new external observations to four receipts per history page',async()=>{
  const {f,threads,receipt}=await reopenUnconfirmed()
  threads.reconcileOccurrence.mockResolvedValue(accepted)
  threads.readHistory.mockResolvedValue({coverage:'unconfirmed',entries:[]})
  const events=Array.from({length:50},(_,index)=>({
    ...receipt,
    id:receipt.id+index,
    scheduleId:`schedule-${index}`,
    submissionId:`submission-${index}`,
    execution:{...receipt.execution!,status:'accepted' as const}
  }))

  await f.host.runner.observe(events,person)

  expect(threads.reconcileOccurrence).toHaveBeenCalledTimes(4)
  expect(threads.readHistory).toHaveBeenCalledTimes(4)
  expect(events.slice(4).every(event=>event.execution?.status==='accepted')).toBe(true)
})

it('round-robins eight due receipts across repeated history pages',async()=>{
  const {f,threads,receipt}=await reopenUnconfirmed()
  threads.reconcileOccurrence.mockResolvedValue(undefined)
  const events=Array.from({length:8},(_,index)=>({
    ...receipt,
    id:receipt.id+index,
    scheduleId:`schedule-${index}`,
    submissionId:`submission-${index}`,
    execution:{...receipt.execution!,status:'accepted' as const}
  }))
  const observedSchedules=()=>threads.reconcileOccurrence.mock.calls.map(([schedule])=>schedule)

  for (let round=0; round<5; round++) {
    await f.host.runner.observe(events,person)
    if (round<4) vi.setSystemTime(Date.now()+31000)
  }

  expect(observedSchedules()).toEqual([
    'schedule-0','schedule-1','schedule-2','schedule-3',
    'schedule-4','schedule-5','schedule-6','schedule-7',
    'schedule-0','schedule-1','schedule-2','schedule-3',
    'schedule-4','schedule-5','schedule-6','schedule-7',
    'schedule-0','schedule-1','schedule-2','schedule-3'
  ])
  expect(new Set(observedSchedules())).toHaveLength(8)
})

it('isolates the first cancelled history reader from a shared observation',async()=>{
  const {f,threads,receipt}=await reopenUnconfirmed()
  let release:(value:typeof accepted)=>void=()=>{}
  threads.reconcileOccurrence.mockImplementation(()=>new Promise<typeof accepted>(resolve=>{release=resolve}))
  threads.readHistory.mockResolvedValue({coverage:'unconfirmed',entries:[]})
  let cancelled=false
  const firstCaller={assertCurrent:async()=>{if (cancelled) throw Error('Cancelled reader one')}}
  const secondCaller={assertCurrent:async()=>{}}
  const event={...receipt,execution:{...receipt.execution!,status:'accepted' as const}}
  const first=f.host.runner.observe([{...event}],firstCaller)
  for (let attempt=0; attempt<20 && !threads.reconcileOccurrence.mock.calls.length; attempt++)
    await new Promise<void>(resolve=>setImmediate(resolve))
  const second=f.host.runner.observe([{...event}],secondCaller)
  cancelled=true
  release(accepted)

  await expect(first).rejects.toThrow('Cancelled reader one')
  await expect(second).resolves.toBeUndefined()
  expect(threads.reconcileOccurrence).toHaveBeenCalledOnce()
  expect(threads.readHistory).toHaveBeenCalledOnce()
})

it('isolates the second cancelled history reader from a healthy first reader',async()=>{
  const {f,threads,receipt}=await reopenUnconfirmed()
  let release:(value:typeof accepted)=>void=()=>{}
  threads.reconcileOccurrence.mockImplementation(()=>new Promise<typeof accepted>(resolve=>{release=resolve}))
  threads.readHistory.mockResolvedValue({coverage:'unconfirmed',entries:[]})
  let cancelled=false
  const firstCaller={assertCurrent:async()=>{}}
  const secondCaller={assertCurrent:async()=>{if (cancelled) throw Error('Cancelled reader two')}}
  const event={...receipt,execution:{...receipt.execution!,status:'accepted' as const}}
  const first=f.host.runner.observe([{...event}],firstCaller)
  for (let attempt=0; attempt<20 && !threads.reconcileOccurrence.mock.calls.length; attempt++)
    await new Promise<void>(resolve=>setImmediate(resolve))
  const second=f.host.runner.observe([{...event}],secondCaller)
  cancelled=true
  release(accepted)

  await expect(first).resolves.toBeUndefined()
  await expect(second).rejects.toThrow('Cancelled reader two')
  expect(threads.reconcileOccurrence).toHaveBeenCalledOnce()
  expect(threads.readHistory).toHaveBeenCalledOnce()
})

it('isolates a changed permission reader from a healthy shared observer',async()=>{
  const {f,threads,receipt}=await reopenUnconfirmed()
  let release:(value:typeof accepted)=>void=()=>{}
  threads.reconcileOccurrence.mockImplementation(()=>new Promise<typeof accepted>(resolve=>{release=resolve}))
  threads.readHistory.mockResolvedValue({coverage:'unconfirmed',entries:[]})
  let changed=false
  const changedCaller={assertCurrent:async()=>{if (changed) throw Error('Permission changed')}}
  const healthyCaller={assertCurrent:async()=>{}}
  const event={...receipt,execution:{...receipt.execution!,status:'accepted' as const}}
  const changedRead=f.host.runner.observe([{...event}],changedCaller)
  for (let attempt=0; attempt<20 && !threads.reconcileOccurrence.mock.calls.length; attempt++)
    await new Promise<void>(resolve=>setImmediate(resolve))
  const healthyRead=f.host.runner.observe([{...event}],healthyCaller)
  changed=true
  release(accepted)

  await expect(changedRead).rejects.toThrow('Permission changed')
  await expect(healthyRead).resolves.toBeUndefined()
  expect(threads.reconcileOccurrence).toHaveBeenCalledOnce()
  expect(threads.readHistory).toHaveBeenCalledOnce()
})

it('deduplicates an accepted receipt after a confirmed terminal result',async()=>{
  const {f,threads,receipt}=await reopenUnconfirmed()
  threads.reconcileOccurrence.mockResolvedValue(accepted)
  threads.readHistory.mockResolvedValue({
    coverage:'recorded-inputs',
    entries:[{operationId:receipt.submissionId,agentSessionId:'worker',nativeResult:{state:'completed'}}]
  })
  const first={...receipt,execution:{...receipt.execution!,status:'accepted' as const}}
  await f.host.runner.observe([first],person)
  expect(first.execution?.status).toBe('completed')

  const second={...first,execution:{...first.execution!}}
  await f.host.runner.observe([second],person)
  expect(second.execution?.status).toBe('completed')
  expect(threads.reconcileOccurrence).toHaveBeenCalledOnce()
  expect(threads.readHistory).toHaveBeenCalledOnce()
})

it.each(['unknown','accepted'] as const)('rotates %s receipts across slow periodic history checks',async status=>{
  const {f,threads,receipt}=await reopenUnconfirmed()
  threads.reconcileOccurrence.mockResolvedValue(undefined)
  const events=Array.from({length:8},(_,index)=>({
    ...receipt,
    id:receipt.id+index,
    scheduleId:`job-${index}`,
    submissionId:`run-${index}`,
    execution:{...receipt.execution!,status}
  }))
  for (let round=0; round<5; round++) {
    await f.host.runner.observe(events,person)
    vi.setSystemTime(Date.now()+31000)
  }
  const seen=[...new Set(threads.reconcileOccurrence.mock.calls.map(call=>call[0]))]
  expect(seen).toHaveLength(8)
})

it('isolates cancellation of one history caller',async()=>{
  const {f,threads}=await reopenUnconfirmed()
  const abort=new AbortController()
  const started=Promise.withResolvers<void>()
  const release=Promise.withResolvers<void>()
  threads.reconcileOccurrence.mockImplementation(async()=>{
    started.resolve()
    await release.promise
    return accepted
  })
  threads.readHistory.mockResolvedValue({coverage:'unconfirmed',entries:[]})
  const read=(caller:UserContextCaller)=>f.host.automationHooks.call(
    'automation.history',{target,from:0,to:Number.MAX_SAFE_INTEGER},caller)
  const first=read({...person,signal:abort.signal,async assertCurrent(){abort.signal.throwIfAborted()}})
  await started.promise
  const second=read(person)
  const both=Promise.allSettled([first,second])
  await new Promise<void>(resolve=>setImmediate(resolve))
  abort.abort(new Error('Cancelled reader one'))
  release.resolve()
  const results=await both
  expect(results[1]?.status).toBe('fulfilled')
})

it('coalesces one receipt across concurrent history readers',async()=>{
  const {f,threads}=await reopenUnconfirmed()
  const release=Promise.withResolvers<void>()
  threads.reconcileOccurrence.mockImplementation(async()=>{
    await release.promise
    return undefined
  })
  const read=()=>f.host.automationHooks.call('automation.history',{target,from:0,to:Number.MAX_SAFE_INTEGER},person)
  const both=Promise.all([read(),read()])
  await new Promise<void>(resolve=>setImmediate(resolve))
  expect(threads.reconcileOccurrence).toHaveBeenCalledOnce()
  release.resolve()
  await both
})

it('coalesces every receipt across a concurrent history page',async()=>{
  const {f,threads,receipt}=await reopenUnconfirmed()
  threads.reconcileOccurrence.mockResolvedValue(undefined)
  const events=()=>Array.from({length:4},(_,index)=>({
    ...receipt,
    id:receipt.id+index,
    scheduleId:`job-${index}`,
    submissionId:`run-${index}`,
    execution:{...receipt.execution!,status:'unknown' as const}
  }))
  await Promise.all([f.host.runner.observe(events(),person),f.host.runner.observe(events(),person)])
  const jobs=threads.reconcileOccurrence.mock.calls.map(call=>call[0])
  expect(jobs).toHaveLength(4)
  expect(new Set(jobs).size).toBe(4)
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

it('keeps native mentions out of group summaries on first capture and same-version reread',async()=>{
  vi.useFakeTimers()
  const sample=fixture(true)
  const main={...person,agent:{hostId:'local',agentSessionId:'private'}}
  const threads={dispatch:vi.fn(),isDispatching:()=>false,inspectOccurrence:vi.fn(),reconcileOccurrence:vi.fn(),readHistory:vi.fn()}
  sample.host.runner.start({threads,resource:async()=>({path:'/homes'})})
  await sample.host.owner.call('context.subscribe',{...ref,target,source,userId:'local',scope:{read:'summary'}},person)
  await sample.host.automationHooks.call('automation.hook',{...ref,target,enabled:true,rule:{...rule,event:'group'}},person)
  const original={kind:'text' as const,senderId:'author',at:Date.now(),id:'existing',text:'existing body'}
  sample.collect.mockResolvedValueOnce({cursor:'sync',more:false,events:[original]})
  await sample.sync()
  const mention={...original,automationEvent:'mention' as const}
  sample.collect.mockResolvedValueOnce({cursor:'live',more:false,events:[
    mention,{...mention,id:'new',text:'new body'},{...original,id:'plain',text:'ordinary',automationEvent:'group'}]})
  await sample.host.runner.poll()
  const receipt=(await sample.history()).events[0]!
  expect(receipt.execution).toMatchObject({event:'group',count:3})
  const hits=await sample.host.automationHooks.call('automation.hits',{target,receiptId:receipt.id},person)
  expect.soft(hits.items.map(item=>item.preview)).toEqual([undefined,undefined,'ordinary'])
  sample.reopen()
  const page=await sample.host.owner.call('context.events',ref,main)
  expect.soft(page.events.map(item=>[item.sequence,item.text])).toEqual([[1,''],[2,''],[3,'ordinary']])
  expect(page.subscription.reviewed).toBe(0)
  await expect(sample.host.owner.call('context.read',{...ref,sequence:1},main)).rejects.toMatchObject(deny)
  const full={subscriptionId:'full'}
  await sample.grant(full.subscriptionId,source.channelId,other)
  for (const sequence of [1,2]) {
    const {event}=await sample.host.owner.call('context.read',{...full,sequence},person)
    expect(event.text).toBe(sequence===1 ? 'existing body' : 'new body')
    expect.soft(event).not.toHaveProperty('mentions')
    expect(event).not.toHaveProperty('automationEvent')
  }
  await sample.host.owner.call('context.source',{source,enabled:true,retention:'full'},person)
  const resolved={...original,mentions:[source.accountId]}
  sample.collect.mockResolvedValueOnce({cursor:'resolved',more:false,events:[resolved]})
  await sample.sync()
  sample.reopen()
  const matches=await sample.host.owner.call('context.query',{sources:[source],read:'full',mention:source.accountId},person)
  expect(matches.items).toEqual([{ref:{source,sequence:1},event:resolved,truncated:false}])
  expect((await sample.host.owner.call('context.events',ref,main)).events.map(item=>item.text)).toEqual(['','','ordinary'])
  expect((await sample.history()).events).toHaveLength(1)
  expect(threads.dispatch).not.toHaveBeenCalled()
})

it('protects legacy batch-only mentions in Main and dated summaries after the original grant is revoked',async()=>{
  const {f:sample,events,hit,worker,hooks,start}=await batch('around','summary')
  const main={...person,agent:{hostId:'local',agentSessionId:'private'}}
  const {at,id,text,kind,senderId}=events[2]!
  const database=new DatabaseSync(sample.path)
  try {
    database.prepare('UPDATE signals SET data=? WHERE seq=?').run(JSON.stringify({at,id,text,kind,senderId}),hit.sequence)
    database.exec('DROP TABLE IF EXISTS signal_summary_limits')
  } finally { database.close() }
  sample.reopen()
  start()
  const detail=await hooks().call('automation.hit',{...hit,sequence:1,after:2},worker)
  expect(detail.neighbors?.[1]?.issue).toMatch(/withheld/i)
  const expected=['','body-b','']
  expect.soft((await sample.host.owner.call('context.events',ref,main)).events.map(item=>item.text)).toEqual(expected)
  await sample.host.owner.call('context.revoke',ref,person)
  const archive={subscriptionId:'archive'}
  await sample.host.owner.call('context.subscribe',{...archive,target,source,userId:'local',scope:{read:'summary',range:{from:at,to:at+1}}},person)
  sample.reopen()
  await expect(sample.host.owner.call('context.events',ref,main)).rejects.toMatchObject(deny)
  expect.soft((await sample.host.owner.call('context.events',archive,main)).events.map(item=>item.text)).toEqual(expected)
  const root=dirname(sample.path)
  const server=new AgentMuxControlServer({socketPath:join(root,'archive.sock'),coreClients:()=>[],userContext:sample.host.owner})
  await server.start()
  try {
    const reply=await runCompiledObjectCli(['--endpoint','unix:'+server.path,'context','events','--input','-'],
      objectCliEnvironment(root),JSON.stringify(archive))
    expect(reply.code,reply.stdout+reply.stderr).toBe(0)
    expect(JSON.parse(reply.stdout).result.events.map((item:{text:string})=>item.text)).toEqual(expected)
  } finally { await server.stop() }
})

it('explains both recorded and batch-only mentions as neighbors without hiding the intervening text',async()=>{
  const {worker,hooks,hit,f:sample}=await batch('around','summary')
  const left={...hit,sequence:1,after:2}
  const right={...hit,before:2}
  const first=await hooks().call('automation.hit',left,worker)
  const last=await hooks().call('automation.hit',right,worker)
  const middle={sequence:2,state:'current',preview:'body-b',truncated:false}
  for (const direct of [first.hit,last.hit]) {
    expect(direct).toEqual({sequence:direct.sequence,state:'current',issue:expect.stringMatching(/withheld/i)})
  }
  expect.soft(last.neighbors).toEqual([first.hit,middle])
  expect.soft(first.neighbors).toEqual([middle,last.hit])
  const root=dirname(sample.path)
  const server=new AgentMuxControlServer({socketPath:join(root,'hit.sock'),coreClients:()=>[],automationHooks:hooks()})
  await server.start()
  try {
    const reply=await runCompiledObjectCli(['--endpoint','unix:'+server.path,'automation','hit','--input','-'],
      objectCliEnvironment(root),JSON.stringify(right))
    expect(reply.code,reply.stdout+reply.stderr).toBe(0)
    expect(JSON.parse(reply.stdout).result).toEqual({receiptId:hit.receiptId,source,hit:last.hit,neighbors:[first.hit,middle]})
  } finally { await server.stop() }
})

it('distinguishes empty text and truncated text from restricted summaries in shared neighbors',async()=>{
  const {worker,hooks,hit,f:sample}=await batch('around','summary')
  const plain={kind:'text' as const,at:1,senderId:'sender',text:'private'}
  const prefix='long'.repeat(60)
  sample.collect.mockResolvedValueOnce({cursor:'next',more:false,events:[
    {...plain,id:'empty',text:''},{...plain,id:'attachment',resources:['file']},
    {...plain,id:'unresolved',mentions:[]},{...plain,id:'structured',kind:'card'},
    {...plain,id:'long',text:prefix+'suffix'}]})
  await sample.sync()
  const result=await hooks().call('automation.hit',{...hit,after:5},worker)
  const withheld={state:'current',issue:expect.stringMatching(/withheld/i)}
  expect(result.neighbors).toEqual([
    {sequence:4,state:'current',preview:'',truncated:false},
    {sequence:5,...withheld},{sequence:6,...withheld},{sequence:7,...withheld},
    {sequence:8,state:'current',preview:prefix,truncated:true}
  ])
  expect(result.event).toBeUndefined()
})

it('reports retention and withdrawal separately even when the worker may read full text',async()=>{
  const {worker,hooks,hit,f:sample}=await batch('around')
  await sample.host.owner.call('context.source',{source,enabled:true,retention:'metadata'},person)
  const plain={kind:'text' as const,at:1,senderId:'author'}
  sample.collect.mockResolvedValueOnce({cursor:'next',more:false,events:[
    {...plain,id:'limited',text:'private'},{...plain,id:'gone',deleted:true,text:''}]})
  await sample.sync()
  const result=await hooks().call('automation.hit',{...hit,after:2},worker)
  expect(result.event?.text).toBe('body-c')
  expect(result.neighbors).toEqual([
    {sequence:4,state:'current',issue:expect.stringMatching(/retained/i)},
    {sequence:5,state:'unavailable',issue:expect.stringMatching(/withdrawn/i)}
  ])
})

it('reads just the hit and requested shared neighbors once as unrelated history grows',async()=>{
  const {worker,hooks,hit,f:sample}=await batch('around','summary')
  await sample.host.owner.call('context.source',{source,enabled:true,retention:'full'},person)
  const message={kind:'text' as const,at:1,senderId:'author'}
  sample.collect.mockResolvedValueOnce({cursor:'own',more:false,events:[{...message,id:'own',text:'personal'}]})
  await sample.host.owner.call('context.collect',{source},person)
  sample.collect.mockResolvedValueOnce({cursor:'shared',more:false,events:[{...message,id:'next',text:'shared'}]})
  await sample.sync()
  const input={...hit,before:1,after:1}
  const expected=await hooks().call('automation.hit',input,worker)
  expect(expected.neighbors).toEqual([
    {sequence:2,state:'current',preview:'body-b',truncated:false},
    {sequence:5,state:'current',preview:'shared',truncated:false}
  ])
  const {subscription}=await sample.host.owner.call('context.events',ref,person)
  const database=new DatabaseSync(sample.path)
  try {
    const reads:number[]=[]
    database.function('observe',(sequence,data)=>{ reads.push(Number(sequence)); return data })
    database.exec(`CREATE TEMP VIEW signals AS SELECT seq,source,native,observe(seq,data) AS data FROM main.signals`)
    const check=()=>{
      reads.length=0
      expect(readMatches(database,input,subscription)).toEqual(expected)
      expect(reads.sort()).toEqual([2,3,5])
    }
    check()
    database.exec(`WITH RECURSIVE tail(position) AS (VALUES(6) UNION ALL SELECT position+1 FROM tail WHERE position<2005)
      INSERT INTO main.signals(seq,source,native,data)
      SELECT position,source,position,json_set(data,'$.id',CAST(position AS TEXT)) FROM tail CROSS JOIN main.signals WHERE seq=5`)
    check()
  } finally { database.close() }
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
  expect(page.items).toHaveLength(2)
  expect(page.items.every(i=>i.issue && i.preview===undefined)).toBe(true)
  expect(await readHit()).toMatchObject({hit:{issue:expect.stringMatching(/metadata|withheld/i)}})
  const result=await hooks().call('automation.hit',{...hit,before:1},worker)
  expect(result.event).toBeUndefined()
  expect(JSON.stringify(result)).not.toContain('body-c')
  if(read==='metadata') {
    expect(JSON.stringify(result)).not.toContain('body-b')
    expect(result.neighbors).toEqual([{sequence:2,state:'current',issue:expect.stringMatching(/metadata access/i)}])
  }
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
