import { expect, it } from 'vitest'
import { agentMuxBaseSkill, agentMuxCliGroupHelp, agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { agentMuxModuleSkill } from '../src/agentmux-cli-module-skills.js'
import { parseAutomationHookParams as request, parseAutomationHookResult as receipt } from '../src/automation-hooks.js'

const target = { spaceId: 'space', zoneId: 'home', expectedResource: {
  workspaceId: '__scratch__', workspacePath: '/home/scratch', hostId: 'local'
} }
const interval = { target, from: 10, to: 50 }
const rule = { target, subscriptionId: 'alpha', enabled: true }
const applied = { subscriptionId: 'alpha', enabled: true, source: { adapterId: 'example', accountId: 'user', channelId: 'channel' } }
const event = { id: 3, at: 20, subscriptionId: 'alpha', through: 17, scheduleId: 'original', submissionId: 'input' }

it('discovers separate Automation controls and the read-only calendar projection', () => {
  expect(agentMuxBaseSkill()).toContain('automation')
  expect(agentMuxModuleSkill('automation')).toContain('amux schedule --skill')
  for (const action of ['hooks', 'hook', 'history']) {
    expect(agentMuxCliGroupHelp('automation')).toContain('automation ' + action)
    expect(agentMuxCommandHelp('automation.' + action)).toContain('--input FILE|-')
  }
  const help = agentMuxCommandHelp('automation.hook', 'full')
  expect(help).toContain('delegated private Main')
  expect(help).toContain('when Main changes')
  expect(agentMuxCommandHelp('automation.hooks', 'full')).toContain('subscriptionId, source and enabled')
  expect(agentMuxCommandHelp('automation.history', 'full')).toContain('Local user only')
  for (const method of ['automation.hits','automation.hit']) {
    const access = agentMuxCommandHelp(method, 'full')
    expect(access).toContain('current private Main')
    expect(access).toContain('authorized private execution')
    expect(access).not.toContain('delegated private Main')
  }
})

it('binds the returned rule to the requested subscription and rejects grants or forged receipts', () => {
  expect(request('automation.hook', rule)).toEqual(rule)
  for (const extra of [{ enabled: 1 }, { source: applied.source }, { caller: 'user' }, { text: 'act' },
    { target: { ...target, expectedResource: { ...target.expectedResource, hostId: 'remote' } } }])
    expect(() => request('automation.hook', { ...rule, ...extra })).toThrow()
  expect(receipt('automation.hook', applied, rule)).toEqual(applied)
  for (const extra of [{ subscriptionId: 'other' }, { enabled: false }, { secret: 'token' }])
    expect(() => receipt('automation.hook', { ...applied, ...extra }, rule)).toThrow()
  expect(receipt('automation.hooks', { hooks: [applied], next: 'alpha' }, { target }).hooks).toEqual([applied])
  expect(() => receipt('automation.hooks', { hooks: [applied], next: 'alpha' }, { target, after: 'alpha' })).toThrow()
})

it('preserves exact half-open windows and bounds per-page events without mixing counts and details', () => {
  const input = { ...interval, before: 4, limit: 1 }
  expect(request('automation.history', input)).toEqual(input)
  const page = { events: [event], next: 3, buckets: [] }
  expect(receipt('automation.history', page, input)).toEqual(page)
  const filtered = request('automation.history', { ...input, subscriptionId: event.subscriptionId })
  expect(receipt('automation.history', page, filtered)).toEqual(page)
  expect(() => receipt('automation.history', page, { ...filtered, subscriptionId: 'other' })).toThrow()
  expect(() => request('automation.history', { ...interval, subscriptionId: '' })).toThrow()
  expect(() => request('automation.history', { ...interval, subscriptionId: 'alpha', bucketStarts: [10] })).toThrow()
  for (const extra of [{ to: 10 }, { limit: 51 }, { before: 0 }, { bucketStarts: [10], before: 5 },
    { bucketStarts: [10, 10] }, { bucketStarts: [10, 50] }, { bucketStarts: [20] }, { bucketStarts: [] }])
    expect(() => request('automation.history', { ...interval, ...extra })).toThrow()
  for (const extra of [{ id: 4 }, { at: 50 }, { at: 9 }, { subscriptionId: '' }, { through: 0 }, { text: 'private' }])
    expect(() => receipt('automation.history', { ...page, events: [{ ...event, ...extra }] }, input)).toThrow()
  expect(() => receipt('automation.history', { ...page, next: 2 }, input)).toThrow()
  const summary = request('automation.history', { ...interval, bucketStarts: [10, 30] })
  const bucket = { from: 10, count: 2, firstAt: 10, lastAt: 29 }
  const counts = { events: [], next: null, buckets: [bucket] }
  expect(receipt('automation.history', counts, summary)).toEqual(counts)
  expect(() => receipt('automation.history', counts, input)).toThrow()
  expect(() => receipt('automation.history', page, summary)).toThrow()
  for (const extra of [{ from: 11 }, { count: 0 }, { lastAt: 30 }, { firstAt: 9 }])
    expect(() => receipt('automation.history', { ...counts, buckets: [{ ...bucket, ...extra }] }, summary)).toThrow()
})

it('binds a private rule to the exact revision and receipt without changing calendar consent',()=>{
  const settings = {event:'group' as const,thread:'shared' as const,prompt:'Review',revision:0,debounceMs:30000,maxWaitMs:120000}
  const input = {...rule,rule:settings}
  const saved = {...settings,enabled:true,revision:1}
  const result = {...applied,enabled:false,executable:true,rules:[saved]}
  expect(receipt('automation.hook',result,input)).toEqual(result)
  for(const extra of [{event:'any'},{thread:'main'},{revision:-1},{prompt:' '},{maxWaitMs:100},{debounceMs:-1},{agent:{}}])
    expect(()=>request('automation.hook',{...input,rule:{...settings,...extra}})).toThrow()
  expect(()=>request('automation.hook',{...input,delegated:true})).toThrow()
  for(const extra of [{revision:2},{thread:'reuse'},{prompt:'changed'},{enabled:false}])
    expect(()=>receipt('automation.hook',{...result,rules:[{...saved,...extra}]},input)).toThrow()
  const execution = {event:'group',count:2,status:'accepted',revision:1}
  const page = {events:[{...event,execution}],next:null,buckets:[]}
  expect(()=>receipt('automation.history',page,interval)).toThrow()
  Object.assign(execution,{threadId:'t',agentSessionId:'s'})
  expect(receipt('automation.history',page,interval)).toEqual(page)
})

it('distinguishes the saved conversation from Thread creation policy and execution credentials',()=>{
  const settings = {event:'mention' as const,prompt:'Review',revision:0,debounceMs:0,maxWaitMs:1000}
  const choices = [{kind:'mote' as const},{kind:'agent' as const,agentId:'user-agent'},{kind:'thread' as const,threadId:'original'}]
  for (const destination of choices) {
    const input = {...rule,rule:{...settings,destination}}
    const saved = {...input.rule,enabled:true,revision:1}
    const result = {...applied,executable:true,rules:[saved]}
    expect(request('automation.hook',input)).toEqual(input)
    expect(receipt('automation.hook',structuredClone(result),input)).toEqual(result)
    const wrong = destination.kind==='mote'?choices[1]:{...destination, ...(destination.kind==='agent'?{agentId:'other'}:{threadId:'other'})}
    expect(()=>receipt('automation.hook',{...result,rules:[{...saved,destination:wrong}]},input)).toThrow()
    for (const extra of [{thread:'shared'},{access:'hits'},{destination:{...destination,agentSessionId:'concrete'}}])
      expect(()=>request('automation.hook',{...rule,rule:{...input.rule,...extra}})).toThrow()
  }
  for (const destination of [{kind:'agent'},{kind:'session'},{kind:'thread',threadId:''},{kind:'mote',agentId:'other'}])
    expect(()=>request('automation.hook',{...rule,rule:{...settings,destination}})).toThrow()
  expect(request('automation.hook',{...rule,rule:{...settings,thread:'per-occurrence'}}).rule?.thread).toBe('per-occurrence')
})

it('requires explicit subscription delegation for observation and binds the receipt to that scope', () => {
  const privateRule = {
    event: 'group', thread: 'reuse', prompt: 'Check changes', revision: 1, debounceMs: 30000, maxWaitMs: 120000,
    access: 'hits', enabled: true, managedByMain: true
  }
  for (const delegatedObservation of ['main', 'hits', 'around'] as const) {
    const input = request('automation.hook', { ...rule, delegated: true, delegatedObservation })
    const result = { ...applied, delegated: true, delegatedObservation }
    expect(receipt('automation.hook', result, input)).toEqual(result)
    expect(() => receipt('automation.hook', { ...applied, delegated: true }, input)).toThrow()
    expect(() => receipt('automation.hook', { ...result, delegatedObservation: delegatedObservation === 'hits' ? 'around' : 'hits' }, input)).toThrow()
  }
  for (const fields of [{ delegatedObservation: 'hits' }, { delegated: false, delegatedObservation: 'main' },
    { delegated: true, delegatedObservation: 'any' }, { delegated: true, delegatedObservation: null }]) {
    expect(() => request('automation.hook', { ...rule, ...fields })).toThrow()
    expect(() => receipt('automation.hooks', { hooks: [{ ...applied, ...fields }], next: null }, { target })).toThrow()
  }
  const { enabled, ...write } = privateRule
  expect(() => request('automation.hook', { ...rule, enabled, rule: write })).toThrow()
  const item = { ...applied, delegated: true, delegatedObservation: 'hits', rules: [privateRule] }
  const page = (entry: object) => receipt('automation.hooks', { hooks: [{ ...item, rules: [entry] }], next: null }, { target })
  expect(page(privateRule).hooks[0]).toEqual(item)
  expect(() => page({ ...privateRule, managedByMain: 'yes' })).toThrow()
  const { thread, access, ...managed } = privateRule
  expect(() => page({ ...managed, thread })).toThrow()
  expect(() => page({ ...managed, destination: { kind: 'agent', agentId: 'member' } })).toThrow()
  expect(() => page({ ...managed, destination: { kind: 'mote' } })).not.toThrow()
  expect(agentMuxCommandHelp('automation.hook', 'full')).toContain('delegatedObservation')
})

it('requires the reviewed live context on both sides of a conditional rule creation', () => {
  const settings = { event:'group', thread:'shared', prompt:'Review', revision:0, debounceMs:0, maxWaitMs:1000 }
  const context = { receiving:true, read:'summary', retention:'metadata', archive:false }
  const create = { ...rule, rule:settings, expectedContext:context }
  const input = request('automation.hook', create)
  const saved = { ...applied, enabled:false, rules:[{ ...settings, enabled:true, revision:1 }] }
  expect(input).toEqual(create)
  expect(receipt('automation.hook', { ...saved, context }, input).context).toEqual(context)
  for (const extra of [{ enabled:false }, { rule:{ ...settings, revision:1 } }, { rule:undefined }])
    expect(() => request('automation.hook', { ...create, ...extra })).toThrow()
  for (const extra of [{}, { delegated:true }])
    expect(() => request('automation.hook', { ...rule, expectedContext:context, ...extra })).toThrow()
  for (const extra of [{ receiving:false }, { archive:true }, { retention:'summary' }, { read:undefined }, { unknown:true }])
    expect(() => request('automation.hook', { ...create, expectedContext:{ ...context, ...extra } })).toThrow()
  expect(() => receipt('automation.hook', saved, input)).toThrow()
  for (const change of [{ receiving:false }, { archive:true }, { retention:'full' }, { read:'full' }])
    expect(() => receipt('automation.hook', { ...saved, context:{ ...context, ...change } }, input)).toThrow()
  expect(agentMuxCommandHelp('automation.hook', 'full')).toContain('expectedContext')
})

it('round-trips user-owned shortcuts, refuses implicit or ambiguous routes and verifies the saved policy',()=>{
  const triage={followUpMs:60000,shortcuts:[{key:'!',prompt:'private'},{key:'!swarm',prompt:'compare'}]}
  const settings={event:'command',prompt:'report',debounceMs:0,maxWaitMs:1000,revision:0,destination:{kind:'mote'},triage}
  const input=request('automation.hook',{...rule,rule:settings})
  const saved={...applied,triageSupported:true,eventTypes:['command'],rules:[{...settings,revision:1,enabled:true}]}
  expect(receipt('automation.hook',saved,input)).toEqual(saved)
  for (const invalid of [{followUpMs:0},{...triage,followUpMs:1},{...triage,excludedSenderIds:['a']},
    {...triage,shortcuts:[...triage.shortcuts,...triage.shortcuts]},
    {...triage,shortcuts:[{key:'!swarm more',prompt:'ok'}]}]) {
    expect(()=>request('automation.hook',{...rule,rule:{...settings,triage:invalid}})).toThrow()
  }
  expect(()=>request('automation.hook',{...rule,rule:{...settings,destination:{kind:'agent',agentId:'other'}}})).toThrow()
  expect(()=>receipt('automation.hook',{...saved,rules:[{...saved.rules[0],triage:{...triage,followUpMs:0}}]},input)).toThrow()
  const followUp={receiptId:2,action:'stop'}
  expect(()=>request('automation.hook',{...input,followUp})).toThrow()
  const stop=request('automation.hook',{...rule,followUp})
  expect(receipt('automation.hook',{...applied,enabled:false},stop).enabled).toBe(false)
  const account={adapterId:'chat',accountId:'a',event:'command'}
  const policy={mode:'continuous',revision:0,enabled:true,triage,prompt:'private'}
  const intake=request('automation.intake',{target,...account,policy})
  const result={...account,policy:{...policy,revision:1},supported:true,active:0}
  expect(receipt('automation.intake',result,intake)).toEqual(result)
  expect(()=>receipt('automation.intake',{...result,accountId:'other'},intake)).toThrow()
  expect(()=>request('automation.intake',{target,...account,event:'broadcast',policy})).toThrow()
  expect(()=>request('automation.intake',{target,...account,policy:{...policy,triage:{...triage,followUpMs:0}}})).toThrow()
  expect(agentMuxCommandHelp('automation.intake','full')).toContain('temporary')
})

const suggestion = {
  title: 'Confirm timing', state:'waiting' as const, nextStep:'Check test results',
  commitments:[{id:'answer',owner:'me' as const,text:'Confirm timing',state:'open' as const,dueAt:60000}]
}
const original = { receiptId:5, latestReceiptId:12, event:'mention', subscriptionId:'chat', at:101, latestAt:310,
  revision:2, updatedAt:311,status:'accepted',source:applied.source }
const current = { target, receiptId:5 }
it('binds a follow-up request to its root or exact reply and the committed revision',()=>{
  const input=request('automation.matter',{...current,change:{revision:1,action:'save',plan:suggestion}})
  const row={...original,plan:suggestion}
  expect(receipt('automation.matter',row,input)).toEqual(row)
  for (const bad of [{revision:3},{proposal:suggestion},{receiptId:4},{requestedReceiptId:8},
    {latestReceiptId:4},{plan:{...suggestion,title:'Different'}},{status:'done'}, {plan:{...suggestion,commitments:[]}}])
    expect(()=>receipt('automation.matter',{...row,...bad},input)).toThrow()
  const reply=request('automation.matter',{...current,receiptId:7})
  expect(receipt('automation.matter',{...original,requestedReceiptId:7},reply).receiptId).toBe(5)
  expect(()=>receipt('automation.matter',{...original,requestedReceiptId:8},reply)).toThrow()
  const propose=request('automation.matter',{...current,change:{revision:1,action:'propose',plan:suggestion}})
  expect(receipt('automation.matter',{...original,proposal:suggestion},propose)).toMatchObject({revision:2})
  expect(()=>receipt('automation.matter',{...row,proposal:suggestion},propose)).toThrow()
  for (const action of ['accept','dismiss']) {
    const change={action,revision:1}
    const write=request('automation.matter',{...current,change})
    expect(receipt('automation.matter',row,write)).toEqual(row)
    expect(()=>request('automation.matter',{...current,change:{...change,plan:suggestion}})).toThrow()
    expect(()=>receipt('automation.matter',{...row,proposal:suggestion},write)).toThrow()
  }
})

it('rejects ambiguous promise IDs, invalid owners, impossible dates, hidden fields and false completion',()=>{
  const [item]=suggestion.commitments
  const save=(plan:unknown)=>request('automation.matter',{...current,change:{revision:0,action:'save',plan}})
  for (const extra of [{title:' '},{title:'x'.repeat(161)},{nextStep:'y'.repeat(1001)},{state:'closed'},
    {state:'silent'},{privateText:'secret'},{commitments:[item,item]},
    {commitments:Array.from({length:21},(_,i)=>({...item,id:String(i)}))}])
    expect(()=>save({...suggestion,...extra})).toThrow()
  for (const bad of [{id:'a b'},{id:'a'.repeat(65)},{state:'done'},{owner:'user'},{text:'x'.repeat(501)},
    {dueAt:'tomorrow'},{dueAt:0},{dueAt:1.5},{dueAt:Number.MAX_SAFE_INTEGER},{send:true}])
    expect(()=>save({...suggestion,commitments:[{...item,...bad}]})).toThrow()
  expect(save({...suggestion,state:'closed',commitments:[{...item,state:'kept'}]})).toBeTruthy()
  for (const change of [{action:'send',revision:1},{action:'save',revision:1},{action:'accept'},{action:'dismiss',revision:-1}])
    expect(()=>request('automation.matter',{...current,change})).toThrow()
})

it('keeps follow-up pagination on distinct root receipts and documents both CLI entry points',()=>{
  const query=request('automation.matters',{target,filter:'promises',before:6,limit:1})
  const page={items:[{...original,plan:suggestion}],next:5}
  expect(receipt('automation.matters',page,query)).toEqual(page)
  const future={items:[],next:null,nextDueAt:60000}
  expect(receipt('automation.matters',future,{target,filter:'overdue'})).toEqual(future)
  expect(()=>receipt('automation.matters',future,query)).toThrow()
  expect(()=>receipt('automation.matters',{...future,nextDueAt:-1},{target,filter:'overdue'})).toThrow()
  for(const patch of [{before:0},{limit:51},{filter:'done'},{after:2},{receiptId:2}])
    expect(()=>request('automation.matters',{...query,...patch})).toThrow()
  for(const patch of [{items:[]},{next:3},{items:[{...original,requestedReceiptId:7}]},{items:[{...original,receiptId:6}]}])
    expect(()=>receipt('automation.matters',{...page,...patch},query)).toThrow()
  expect(()=>receipt('automation.matters',{items:[original,original],next:null},{target})).toThrow()
  expect(agentMuxCommandHelp('automation.matters','full')).toContain('overdue')
  expect(agentMuxCommandHelp('automation.matter','full')).toContain('propose')
  expect(agentMuxModuleSkill('automation')).toContain('Private follow-ups and commitments')
})

it('confines preview to one saved subscription and validates exact input, rule, decision and original receipt facts',()=>{
  const sample={event:'reaction' as const,key:'STAR'}
  const query={target,subscriptionId:'alpha',preview:sample}
  expect(request('automation.hooks',query)).toEqual(query)
  expect(agentMuxCommandHelp('automation.hooks','full')).toContain('preview')
  for (const fields of [{subscriptionId:undefined},{after:'x'},{preview:{event:'reaction'}},
    {preview:{...sample,senderId:'someone'}},{preview:{...sample,execute:true}},{preview:{event:'mention',key:'!'}}])
    expect(()=>request('automation.hooks',{...query,...fields})).toThrow()
  const execution={revision:2,event:'reaction',count:1,destination:{kind:'mote'},status:'pending'}
  const latest={revision:2,sequence:9,at:20,key:'STAR',reason:'matched',receiptId:1,execution}
  const saved={...applied,context:{receiving:true,read:'full',retention:'full',archive:false},rules:[{
    event:'reaction',revision:2,prompt:'Read privately',debounceMs:0,maxWaitMs:1000,destination:{kind:'mote'},enabled:true,
    triage:{followUpMs:0,shortcuts:[{key:'STAR',prompt:'Note'}]}}]}
  const page={hooks:[saved],next:null,preview:{ruleEvent:'reaction',outcome:'match',latest}}
  expect(receipt('automation.hooks',page,query)).toEqual(page)
  for(const change of [{revision:1},{sequence:0},{reason:'other'},{reason:'before-start'},{receiptId:0},
    {execution:{...execution,event:'direct'}},{body:'private'}])
    expect(()=>receipt('automation.hooks',{...page,preview:{...page.preview,latest:{...latest,...change}}},query)).toThrow()
  expect(()=>receipt('automation.hooks',page,{target})).toThrow()
})
