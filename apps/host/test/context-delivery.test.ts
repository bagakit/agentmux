import { afterEach, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { AgentMuxControlServer, parseUserContextParams, parseUserContextResult, type UserContextResultMap } from '@agentmux/core'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { fixture, identity, other, person, ref, source, target } from './helpers/context-heartbeat.js'

const main = { ...person, agent: {hostId:'local',agentSessionId:'private'} }
const deny = {code:'CONTROL_PERMISSION_DENIED'}
const grant = {target,...ref,userId:'local' as const,source}
const change = (receiving:boolean,expectedRevision:number) => ({target,...ref,receiving,expectedRevision})
const rule = {event:'mention',thread:'reuse',access:'hits',prompt:'Review privately',revision:0,debounceMs:200,maxWaitMs:1000} as const
const message = (id:string,at=Date.now())=>({id,at,kind:'text' as const,senderId:'other',text:'confidential',automationEvent:'mention' as const})
afterEach(()=>vi.useRealTimers())

it('uses the compiled CLI and Unix server to grant without starting, inspect all Homes and activate just one',async()=>{
  const f=fixture(true)
  const dir=dirname(f.path)
  const server=new AgentMuxControlServer({socketPath:join(dir,'control.sock'),userContext:f.host.owner,automationHooks:f.host.automationHooks})
  await server.start()
  try {
    const cli=async(method:string,body:unknown)=>{
      const result=await runCompiledObjectCli(['--endpoint','unix:'+server.path,'context',method,'--input','-'],
        objectCliEnvironment(dir),JSON.stringify(body),30000)
      expect(result.code,result.stdout+result.stderr).toBe(0)
      return JSON.parse(result.stdout).result
    }
    expect(await cli('subscribe',{...grant,receiving:false})).toMatchObject({active:true,receiving:false,deliveryRevision:0})
    await f.grant('other',source.channelId,other)
    const page=await cli('sharing',{source})
    expect(page.items).toMatchObject([{subscription:{...ref,receiving:false,target}},{subscription:{target:other,receiving:true}}])
    expect(await cli('delivery',change(true,0))).toMatchObject({receiving:true,deliveryRevision:1})
    expect(await cli('ls',{target,...ref})).toMatchObject({subscriptions:[{...ref,receiving:true,deliveryRevision:1}]})
    expect(f.collect).not.toHaveBeenCalled()
    expect(f.send).not.toHaveBeenCalled()
    expect(f.assertOwnAgent).not.toHaveBeenCalled()
  } finally {await server.stop()}
},40000)

it('fences stale writes, user-only controls and replaced Homes, but still permits stopping the original grant',async()=>{
  const f=fixture()
  await f.grant()
  const call=f.host.owner.call.bind(f.host.owner)
  await expect(call('context.sharing',{},main)).rejects.toMatchObject(deny)
  await expect(call('context.delivery',change(false,0),main)).rejects.toMatchObject(deny)
  await expect(call('context.delivery',{...change(false,0),target:other},person)).rejects.toMatchObject(deny)
  f.changeMote('replacement')
  expect((await call('context.sharing',{},person)).items).toHaveLength(1)
  await call('context.delivery',change(false,0),person)
  await expect(call('context.delivery',change(true,1),person)).rejects.toMatchObject(deny)
  f.changeMote(identity.moteId)
  expect((await call('context.delivery',change(false,0),person)).deliveryRevision).toBe(1)
  await expect(call('context.delivery',change(true,0),person)).rejects.toMatchObject({code:'INVALID_CONTROL_REQUEST'})
  await call('context.delivery',change(true,1),person)
  await expect(call('context.delivery',change(false,0),person)).rejects.toThrow()
  await call('context.revoke',ref,person)
  await expect(call('context.delivery',change(true,2),person)).rejects.toMatchObject(deny)
  expect((await call('context.sharing',{},person)).items).toEqual([])
  expect((await f.grant()).active).toBe(false)
  expect(()=>parseUserContextParams('context.sharing',{target})).toThrow()
  expect(()=>parseUserContextParams('context.ls',{target,...ref,after:'a'})).toThrow()
  expect(()=>parseUserContextParams('context.delivery',{...change(true,1),receiving:'yes'})).toThrow()
})

it('suspends reads and heartbeat intake while keeping the personal source, another Mote and review position intact',async()=>{
  const f=fixture()
  await f.grant()
  await f.grant('second',source.channelId,other)
  await f.set(true)
  f.batch('one')
  await f.tick('first')
  await f.host.owner.call('context.review',{...ref,sequence:1},main)
  await f.host.owner.call('context.delivery',change(false,0),person)
  f.reopen()
  expect(await f.tick('paused')).toBe(false)
  for (const input of [{target},{target,...ref}]) {
    expect((await f.host.owner.call('context.ls',input,main)).subscriptions).toEqual([])
    expect((await f.host.automationHooks.call('automation.hooks',input,main)).hooks).toEqual([])
    expect((await f.host.owner.call('context.ls',input,person)).subscriptions).toMatchObject([{receiving:false}])
  }
  await expect(f.sync()).rejects.toMatchObject(deny)
  await expect(f.host.owner.call('context.events',ref,main)).rejects.toMatchObject(deny)
  await expect(f.host.owner.call('context.read',{...ref,sequence:1},main)).rejects.toMatchObject(deny)
  expect(f.collect).toHaveBeenCalledTimes(1)
  f.batch('two')
  await f.host.owner.call('context.sync',{subscriptionId:'second'},person)
  await f.host.owner.call('context.source',{source,retention:'metadata',enabled:true,displayName:'Private label'},person)
  f.batch('personal')
  await f.host.owner.call('context.collect',{source},person)
  const summary=await f.host.owner.call('context.sharing',{source},person)
  expect(summary.items[0]).toMatchObject({subscription:{receiving:false,reviewed:1},personal:{retention:'metadata',displayName:'Private label'},
    latest:{submissionId:'first'},hook:{enabled:true,context:{retention:'metadata',receiving:false}}})
  expect(summary.items[1]?.subscription).toMatchObject({receiving:true,reviewed:0})
  expect(JSON.stringify(summary)).not.toContain('private body')
  const resumed=await f.host.owner.call('context.delivery',change(true,1),person)
  expect(resumed).toMatchObject({reviewed:1,pending:true,receiving:true})
  const shared=await f.host.owner.call('context.ls',{target,...ref},main)
  expect(shared.subscriptions).toMatchObject([{source}])
  expect(JSON.stringify(shared)).not.toContain('Private label')
  expect((await f.host.owner.call('context.events',ref,main)).events.map(x=>x.id)).toEqual(['two'])
  f.batch() // Do not introduce another message through shared collection.
  await f.tick('after')
  expect((await f.history()).events).toHaveLength(1)
})

function traceSignalSteps(path:string) {
  const queries:string[]=[]
  const reads=(['get','all'] as const).map(method=>{
    const read=StatementSync.prototype[method]
    return vi.spyOn(StatementSync.prototype,method).mockImplementation(function(this:StatementSync,...args:unknown[]){
      const result=Reflect.apply(read,this,args)
      if (/\b(?:personal_)?signals\b/.test(this.sourceSQL)) queries.push(this.expandedSQL)
      return result
    })
  })
  function steps() {
    expect(queries.length).toBeGreaterThan(0)
    const report=execFileSync('sqlite3',['-batch','-bail','-readonly',path],
      {input:'.mode off\n.stats vmstep\n'+queries.join(';\n')+';\n',encoding:'utf8'})
    const counts=Array.from(report.matchAll(/^VM-steps:\s+(\d+)/gm),match=>Number(match[1]))
    expect(counts).toHaveLength(queries.length)
    queries.length=0
    return counts.reduce((sum,count)=>sum+count,0)
  }
  return {steps,stop(){for (const read of reads) read.mockRestore()}}
}

it('keeps dated heartbeat and page reads independent of out-of-window bodies in both archives',async()=>{
  const sample=fixture()
  const call=sample.host.owner.call.bind(sample.host.owner)
  await call('context.source',{source,enabled:true,retention:'full'},person)
  await call('context.subscribe',{...grant,scope:{read:'summary',range:{from:100,to:200}}},person)
  const trace=vi.spyOn(DatabaseSync.prototype,'prepare')
  await call('context.ls',{target},main)
  const reader=trace.mock.contexts[0] as DatabaseSync
  trace.mockRestore()
  const database=new DatabaseSync(sample.path)
  try {
    const extract=database.prepare('SELECT json_extract(?,?) AS field')
    let decoded=0
    reader.function('json_extract',{deterministic:true},(data,field)=>{
      if (field==='$.at') decoded++
      return extract.get(data,field)!.field ?? null
    })
    const grow=(first:number,last:number)=>{
      for (const [parity,table] of ['signals','personal_signals'].entries())
        database.prepare(`WITH RECURSIVE noise(position) AS (VALUES(?) UNION ALL SELECT position+2 FROM noise WHERE position+2<=?)
          INSERT INTO ${table}(seq,source,native,data)
          SELECT position,?,'noise-'||position,json_object('id','noise-'||position,'senderId','author','kind','text','at',20,'text','unrelated')
          FROM noise`).run(first+parity,last,JSON.stringify(source))
    }
    async function measure(size:number) {
      decoded=0
      const cost=traceSignalSteps(sample.path)
      try {
        expect(await sample.tick('empty-'+size)).toBe(true)
        const heartbeat=decoded
        const page=await call('context.events',{...ref,limit:1},main)
        expect(page).toMatchObject({events:[],next:null,subscription:{pending:false,reviewed:0}})
        return {heartbeat,page:decoded-heartbeat,steps:cost.steps()}
      } finally {cost.stop()}
    }
    grow(1,50)
    expect(reader.prepare("SELECT json_extract(data,'$.at') AS saved FROM signals WHERE seq=1").get()?.saved).toBe(20)
    expect(decoded).toBe(1)
    const small=await measure(50)
    grow(51,5000)
    const large=await measure(5000)
    console.log(JSON.stringify({probe:'dated-context-decoding',small,large}))
    expect.soft(large).toEqual(small)
    expect.soft(large).toMatchObject({heartbeat:0,page:0})
    await sample.set(true)
    sample.collect.mockResolvedValueOnce({cursor:'in-range',more:false,events:[
      {id:'arrival',kind:'text',senderId:'author',at:100,text:'visible'}]})
    await call('context.collect',{source},person)
    decoded=0
    await sample.tick('arrival')
    expect((await sample.history()).events).toMatchObject([{through:5001}])
    expect(await call('context.events',ref,main)).toMatchObject({
      events:[{sequence:5001,text:'visible'}],subscription:{pending:true,reviewed:0}})
    expect(decoded).toBe(0)
    expect(sample.collect).toHaveBeenCalledOnce()
  } finally {database.close()}
})

it('bounds dated pending, heartbeat and tail reads as reviewed history grows in both archives',async()=>{
  const sample=fixture()
  const call=sample.host.owner.call.bind(sample.host.owner)
  const range={from:100,to:200}
  await call('context.source',{source,enabled:true,retention:'full'},person)
  await call('context.subscribe',{...grant,scope:{read:'full',range}},person)
  await sample.set(true)
  const database=new DatabaseSync(sample.path)
  try {
    database.prepare(`INSERT INTO signals(seq,source,native,data) VALUES
      (50001,?,'early','{"at":99}'),(50003,?,'damaged','{')`).run(JSON.stringify(source),JSON.stringify(source))
    database.prepare(`INSERT INTO personal_signals(seq,source,native,data) VALUES
      (50002,?,'late','{"at":200}')`).run(JSON.stringify(source))
    async function measure(first:number,last:number) {
      for (const [offset,table] of ['signals','personal_signals'].entries())
        database.prepare(`WITH RECURSIVE arrivals(seq) AS (VALUES(?) UNION ALL SELECT seq+2 FROM arrivals WHERE seq+2<=?)
          INSERT INTO ${table}(seq,source,native,data)
          SELECT seq,?,seq,json_object('id',CAST(seq AS TEXT),'at',100+(seq*37)%100,'kind','text','senderId','author','text','saved')
          FROM arrivals`).run(first+offset,last,JSON.stringify(source))
      expect(await sample.tick('arrived-'+last)).toBe(true)
      expect((await sample.history()).events[0]?.through).toBe(last)
      await call('context.review',{...ref,sequence:last},main)
      const cost=traceSignalSteps(sample.path)
      try {
        expect((await call('context.ls',{target,...ref},main)).subscriptions).toMatchObject([{pending:false,reviewed:last}])
        const pending=cost.steps()
        expect(await sample.tick('reviewed-'+last)).toBe(true)
        const heartbeat=cost.steps()
        const page=await call('context.events',{...ref,after:last-2,limit:2},main)
        expect(page).toMatchObject({events:[{sequence:last-1},{sequence:last}],next:null})
        const tail=cost.steps()
        const recent=await call('context.history',{source,range,recent:true,limit:2},person)
        expect(recent).toMatchObject({events:[{sequence:last},{sequence:last-1}],next:last-1})
        return {pending,heartbeat,tail,recent:cost.steps()}
      } finally {cost.stop()}
    }
    const small=await measure(1,50)
    const large=await measure(51,50000)
    console.log(JSON.stringify({probe:'dated-context-vm-steps',small,large}))
    for (const name of ['pending','heartbeat','tail','recent'] as const)
      expect.soft(large[name],name).toBeLessThanOrEqual(small[name]*2)
    expect((await sample.history()).events).toMatchObject([{through:50000},{through:50}])
  } finally {database.close()}
})

it('preserves dated sequence order and independent review across damaged rows, pause and reopen',async()=>{
  const sample=fixture()
  const range={from:100,to:200}
  const second={subscriptionId:'live'}
  const saved=(id:string,at:number)=>({id,at,kind:'text' as const,senderId:'author',text:id})
  const call=sample.host.owner.call.bind(sample.host.owner)
  await call('context.source',{source,enabled:true,retention:'full'},person)
  await call('context.subscribe',{...grant,scope:{read:'full',range}},person)
  await sample.grant(second.subscriptionId,source.channelId,other)
  sample.collect.mockResolvedValueOnce({cursor:'private',more:false,events:[saved('before',99),saved('late',199),saved('end',200)]})
  await call('context.collect',{source},person)
  sample.collect.mockResolvedValueOnce({cursor:'shared',more:false,events:[saved('start',100),saved('outside',20)]})
  await call('context.sync',second,person)
  const first=await call('context.events',{...ref,limit:1},main)
  expect(first).toMatchObject({events:[{sequence:2,text:'late'}],next:2})
  expect(await call('context.events',{...ref,after:first.next!},main)).toMatchObject({events:[{sequence:4,text:'start'}],next:null})
  expect((await call('context.history',{source,range,recent:true},person)).events.map(item=>item.sequence)).toEqual([4,2])
  await expect(call('context.review',{...ref,sequence:3},main)).rejects.toMatchObject(deny)
  await expect(call('context.read',{...ref,sequence:3},main)).rejects.toMatchObject(deny)
  await expect(call('context.read',{...second,sequence:2},main)).rejects.toMatchObject(deny)
  expect(await call('context.read',{...ref,sequence:2},main)).toMatchObject({event:{text:'late'}})
  expect(await call('context.review',{...ref,sequence:4},main)).toMatchObject({pending:false,reviewed:4})
  const database=new DatabaseSync(sample.path)
  try {
    database.exec("UPDATE signals SET data='{' WHERE seq=5; UPDATE personal_signals SET data='{' WHERE seq=1")
  } finally {database.close()}
  await expect(call('context.delivery',change(false,0),main)).rejects.toMatchObject(deny)
  expect(await call('context.delivery',change(false,0),person)).toMatchObject({receiving:false,reviewed:4,deliveryRevision:1})
  sample.reopen()
  await expect(sample.host.owner.call('context.events',ref,main)).rejects.toMatchObject(deny)
  expect(await sample.host.owner.call('context.delivery',change(true,1),person)).toMatchObject({receiving:true,reviewed:4,pending:false})
  expect((await sample.host.owner.call('context.events',{...ref,after:0},main)).events.map(item=>item.sequence)).toEqual([2,4])
  expect((await sample.host.owner.call('context.ls',{target:other},main)).subscriptions).toMatchObject([{...second,reviewed:0,pending:true}])
})

it('does not commit a delayed sync across a pause and immediate restart',async()=>{
  const f=fixture()
  await f.grant()
  f.collect.mockImplementationOnce(async(_source,_cursor,check)=>{
    await check()
    await f.host.owner.call('context.delivery',change(false,0),person)
    await f.host.owner.call('context.delivery',change(true,1),person)
    return {cursor:'late',more:false,events:[message('late')]}
  })
  await expect(f.sync()).rejects.toMatchObject(deny)
  expect((await f.host.owner.call('context.events',ref,person)).events).toEqual([])
  await f.sync()
  expect(f.collect.mock.calls[1]?.[1]).toBeNull()
})

it('keeps saved rules while off, fences the in-flight cut and pending batch, and resumes only on new native events',async()=>{
  vi.useFakeTimers()
  const f=fixture(true)
  const dispatch=vi.fn(async()=>({conversationId:'thread',agentSessionId:'worker',messageId:'input'}))
  const start=()=>f.host.runner.start({threads:{dispatch,validateDestination:vi.fn(),isDispatching:()=>false,
    inspectOccurrence:vi.fn(),reconcileOccurrence:vi.fn(),readHistory:vi.fn()},resource:async()=>({path:'/homes'})})
  const toggle=(on:boolean,revision:number)=>f.host.owner.call('context.delivery',change(on,revision),person)
  const poll=async(ms=1)=>{vi.setSystemTime(Date.now()+ms);await f.host.runner.poll()}
  start()
  await f.host.owner.call('context.subscribe',{...grant,receiving:false},person)
  const saved=await f.host.automationHooks.call('automation.hook',{target,...ref,enabled:true,rule},person)
  expect(saved).toMatchObject({context:{receiving:false},rules:[{enabled:true}]})
  await poll()
  expect(f.collect).not.toHaveBeenCalled()
  await toggle(true,0)
  f.collect.mockImplementationOnce(async()=>{
    await toggle(false,1)
    await toggle(true,2)
    return {cursor:'stale',events:[message('stale')],more:false}
  })
  await poll()
  expect((await f.history()).events).toEqual([])
  f.collect.mockResolvedValueOnce({cursor:'pending',events:[message('pending',Date.now()+1)],more:false})
  await poll(5)
  expect((await f.history()).events[0]?.execution?.status).toBe('pending')
  await toggle(false,3)
  f.reopen(); start()
  await poll(20000)
  expect(dispatch).not.toHaveBeenCalled()
  const old=message('during-pause')
  const info=await f.host.owner.call('context.sharing',{},person)
  expect(info.items[0]).toMatchObject({latest:{execution:{status:'cancelled'}},hook:{rules:[{enabled:true,access:'hits'}]}})
  vi.setSystemTime(Date.now()+50)
  await toggle(true,4)
  f.collect.mockResolvedValueOnce({cursor:'new',events:[old,message('new',Date.now()+1)],more:false})
  await poll(5);await poll(500)
  expect(dispatch).toHaveBeenCalledTimes(1)
  const latest=(await f.host.owner.call('context.sharing',{},person)).items[0]?.latest
  expect(latest?.execution).toMatchObject({status:'accepted',count:1})
  await toggle(false,5)
  expect((await f.history()).events[0]?.execution?.status).toBe('accepted')
})

it('bounds filtered inventory and exact grant lookups independently of unrelated Homes, checks cross-wired receipts',async()=>{
  const f=fixture(true)
  await f.grant()
  await f.set(true)
  const read=async()=>{
    const rows=vi.spyOn(StatementSync.prototype,'all')
    const gets=vi.spyOn(StatementSync.prototype,'get')
    const writes=vi.spyOn(StatementSync.prototype,'run')
    try {
      const page=await f.host.owner.call('context.sharing',{source},person)
      expect(page.items).toHaveLength(1)
      expect((await f.host.owner.call('context.ls',{target,...ref},person)).subscriptions).toHaveLength(1)
      expect((await f.host.automationHooks.call('automation.hooks',{target,...ref},person)).hooks).toHaveLength(1)
      const returned=rows.mock.results.flatMap(r=>r.value)
      const reads=gets.mock.results.map(r=>r.value)
      expect(writes.mock.calls).toHaveLength(0)
      return {page,cost:{rows:returned.length,reads:reads.length,
        bytes:Buffer.byteLength(JSON.stringify([returned,reads])),reply:Buffer.byteLength(JSON.stringify(page))}}
    } finally {rows.mockRestore(); gets.mockRestore(); writes.mockRestore()}
  }
  const first=await read()
  for(let n=0;n<102;n++) await f.grant('s-'+String(n).padStart(3,'0'),'channel-'+n,other)
  const later=await read()
  console.log(JSON.stringify({probe:'context-sharing',unrelated:102,baseline:first.cost,after:later.cost}))
  expect(later.cost).toEqual(first.cost)
  expect(later.page).toEqual(first.page)
  await f.host.owner.call('context.delivery',change(false,0),person)
  expect((await read()).page.items[0]?.subscription.receiving).toBe(false)
  const rows:string[]=[]
  let after:string|null=null
  do {
    const page: UserContextResultMap['context.sharing']=await f.host.owner.call('context.sharing',after?{after}:{},person)
    rows.push(...page.items.map(x=>x.subscription.subscriptionId))
    after=page.next
  } while (after)
  expect(new Set(rows).size).toBe(103)
  expect(rows).toHaveLength(103)
  const invalid=structuredClone(later.page)
  invalid.items[0]!.hook.subscriptionId='different'
  expect(()=>parseUserContextResult('context.sharing',invalid,{source})).toThrow()
  expect(f.collect).not.toHaveBeenCalled()
})
