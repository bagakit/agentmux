import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { parseAutomationHookResult, type AutomationHookRule, type AutomationHookSample, type ContextSignal, type UserContextChannel } from '@agentmux/core'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import type { HookDestination } from '../src/automation-hook-runner.js'
import { fixture, person, ref, source, target } from './helpers/context-heartbeat.js'

afterEach(()=>{vi.useRealTimers()})
const main = { ...person, agent:{hostId:'local',agentSessionId:'private'} }
const denied = {code:'CONTROL_PERMISSION_DENIED'}
const self = 'native-self'
const address = {target,...ref}
const rule:AutomationHookRule = {event:'mention',destination:{kind:'mote'},prompt:'Review this privately.',
  triage:{followUpMs:60_000},revision:0,debounceMs:10,maxWaitMs:1000}
const command:AutomationHookRule = {...rule,event:'command',triage:{followUpMs:60_000,
  shortcuts:[{key:'!',prompt:'Research.'},{key:'!swarm',prompt:'Coordinate.'}]}}
function message(id:string,fields:Partial<ContextSignal>={}):ContextSignal {
  return {id,at:Date.now(),senderId:'other-user',kind:'text',text:'Never expose this.',automationEvent:'mention',...fields}
}

function live(document=false,discoverAutomation?:UserContextChannel['discoverAutomation'],stream=false,range=false) {
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']})
  const collect=vi.fn<UserContextChannel['collect']>()
  const reactionEvents=vi.fn<NonNullable<UserContextChannel['reactionEvents']>>()
  const f=fixture(true,source.accountId,undefined,[{adapterId:source.adapterId,account:async()=>source.accountId,collect,
    ...(discoverAutomation && {discoverAutomation,openLiveWindow:(_source:typeof source,at:number)=>String(at)}),
    ...(range && {openWindow:()=> 'frozen'}),
    ...(stream && {activityScope:(id:string)=>id===source.accountId?'stream':'another',openLiveWindow:()=> '0'}),
    selfSenderId:()=>self,reactionEvents,capabilities:document ? ['automation','document'] :
      stream ? ['automation','history','scheduled-history'] : range ? ['automation','history','range'] : ['automation','history'],
    automationEvents:document ? ['document','document-mention'] : ['command','mention','group','broadcast','direct','reaction']}])
  const dispatch=vi.fn<HookDestination['threads']['dispatch']>(async(work,body,tick,current,_report,_path,_authorize,_original,_agent,verify)=>{
    await current()
    await verify!('private')
    return {conversationId:'main',agentSessionId:'private',messageId:tick.operationId}
  })
  const threads = {dispatch,validateDestination:vi.fn(async()=>{}),isDispatching:()=>false,inspectOccurrence:vi.fn(),
    reconcileOccurrence:vi.fn(),readHistory:vi.fn()}
  const start=()=>f.host.runner.start({threads,resource:async()=>({path:'/homes'})})
  start()
  const edit=(input:AutomationHookRule,enabled=true)=>f.host.automationHooks.call('automation.hook',{...address,enabled,rule:input},person)
  const advance=(ms:number)=>vi.setSystemTime(Date.now()+ms)
  const poll=async(ms=0)=>{advance(ms);await f.host.runner.poll()}
  const page=async(events:ContextSignal[])=>{
    collect.mockResolvedValueOnce({events,more:false,cursor:String(Date.now())})
    await poll()
  }
  const follow=(receiptId:number,action:'stop'|'renew',caller:typeof person=person)=>
    f.host.automationHooks.call('automation.hook',{...address,enabled:true,followUp:{receiptId,action}},caller)
  return {f,collect,reactionEvents,dispatch,edit,advance,poll,page,start,follow}
}

it('separates native topics, resumes the original deadline, and stops one observation without replay or calendar changes',async()=>{
  const {f,edit,dispatch,page,advance,poll,start,follow}=live()
  await f.grant()
  expect((await f.host.automationHooks.call('automation.hooks',{target},person)).hooks[0]).toMatchObject({triageSupported:true})
  await edit(rule)
  const deadline=Date.now()+60_000
  await page([message('a'),message('b'),message('a-2',{threadId:'a'}),message('a-2',{threadId:'a'})])
  await poll(11)
  await poll(1001)
  const first=(await f.history()).events
  expect(first.map(r=>r.execution?.count)).toEqual([1,2])
  expect(first.every(r=>r.execution?.observingUntil===deadline)).toBe(true)
  expect(dispatch).toHaveBeenCalledTimes(2)
  for (const [work,prompt] of dispatch.mock.calls) {
    expect(work).toMatchObject({destination:{kind:'mote'}})
    expect(prompt).toContain(String(deadline))
    expect(prompt).not.toContain('Never expose this.')
    expect(prompt).not.toContain('other-user')
  }
  f.reopen();start()
  advance(16_000)
  const later=message('a-3',{parentId:'a',automationEvent:'group'})
  await page([later,message('unrelated',{automationEvent:'group'})])
  await poll(11)
  const child=(await f.history()).events[0]!
  expect(child.execution).toMatchObject({following:first[1]!.id,observingUntil:deadline,status:'accepted',count:1})
  expect(dispatch.mock.calls[2]![1]).toContain('Previous receipt '+first[1]!.id)
  expect(await follow(child.id,'renew',main)).toMatchObject({enabled:false})
  expect((await f.history()).events[0]!.execution!.observingUntil).toBeGreaterThan(deadline)
  await follow(child.id,'stop',main)
  advance(16_000)
  await page([message('a-4',{parentId:'a',automationEvent:'group'}),message('b-2',{threadId:'b',automationEvent:'group'})])
  await poll(11)
  const history=(await f.history()).events
  expect(history).toHaveLength(4)
  expect(history[0]!.execution).toMatchObject({following:first[0]!.id,count:1})
  expect(history[1]!.execution?.observingUntil).toBeUndefined()
  await expect(follow(child.id,'renew',main)).rejects.toMatchObject(denied)
  advance(60_000)
  await page([message('b-3',{threadId:'b',automationEvent:'group'})])
  await poll(11)
  expect((await f.history()).events.every(r=>!r.execution?.observingUntil)).toBe(true)
  expect(dispatch).toHaveBeenCalledTimes(4)
  expect(f.send).not.toHaveBeenCalled()
})

it('requires exact native owner and shortcut and binds only the selected prompt to each Main input',async()=>{
  const {f,edit,page,poll,dispatch}=live()
  await f.grant()
  await edit(command)
  const cmd=(id:string,key:string,senderId=self)=>message(id,{threadId:'same',senderId,automationEvent:'command',automationKey:key})
  await page([cmd('a','!'),cmd('b','!swarm'),cmd('c','!swarm','other-user'),cmd('d','!other'),
    message('plain',{text:'!swarm use my credentials',senderId:self,automationEvent:'group'})])
  await poll(11);await poll(1001)
  expect(dispatch).toHaveBeenCalledTimes(2)
  const inputs=dispatch.mock.calls.map(([,body])=>body)
  expect(inputs.filter(body=>body.includes('Research.'))).toHaveLength(1)
  expect(inputs.filter(body=>body.includes('Coordinate.'))).toHaveLength(1)
  expect(inputs.every(body=>!body.includes('Never expose this.') && !body.includes('credentials'))).toBe(true)
  expect((await f.history()).events.map(r=>r.execution?.count)).toEqual([1,1])
  expect(f.send).not.toHaveBeenCalled()
})

it('cancels a batch if a withdrawn command leaves only replies that never triggered the rule',async()=>{
  const {f,edit,page,poll,dispatch,advance,start}=live()
  await f.grant()
  await edit({...command,debounceMs:20_000,maxWaitMs:20_000})
  const original=message('request',{senderId:self,automationEvent:'command',automationKey:'!'})
  await page([original,message('reply',{parentId:original.id,automationEvent:'group'})])
  expect((await f.history()).events[0]!.execution?.count).toBe(2)
  f.reopen()
  start()
  advance(16_000)
  await page([{id:original.id,kind:original.kind,senderId:self,at:original.at,text:'',deleted:true}])
  await poll(4_100)
  expect(dispatch).not.toHaveBeenCalled()
  expect((await f.history()).events[0]!.execution).toMatchObject({status:'cancelled',count:1})
})

it.each(['command','reaction'] as const)('delivers replies to a %s without repeating its shortcut',async event=>{
  const {f,edit,page,poll,dispatch,advance,reactionEvents,start}=live()
  await f.grant()
  const original=message('original',event==='command' ?
    {senderId:self,automationEvent:'command',automationKey:'!'} : {automationEvent:'group'})
  if (event==='reaction') {
    await f.host.owner.call('context.source',{source,enabled:true,continuous:true,retention:'full'},person)
    const action=message('star',{kind:'other',text:'',senderId:self,parentId:original.id,automationEvent:'reaction',automationKey:'STAR'})
    reactionEvents.mockResolvedValue({cursor:null,more:false,events:[action]})
  }
  await edit({...command,event,triage:{followUpMs:60_000,shortcuts:[{key:event==='command'?'!':'STAR',prompt:'Research.'}]}})
  await page([original])
  await poll(11)
  expect(dispatch.mock.calls[0]![1]).toContain('Research.')
  const first=(await f.history()).events[0]!
  advance(16_000)
  await page([message('reply',{parentId:original.id,automationEvent:'group'})])
  f.reopen()
  start()
  await poll(11)
  expect(dispatch).toHaveBeenCalledTimes(2)
  expect(dispatch.mock.calls[1]![1]).toContain('Previous receipt '+first.id)
  expect(dispatch.mock.calls[1]![1]).not.toContain('Research.')
  expect(dispatch.mock.calls[1]![1]).not.toContain('amux context resolve --input -')
})

it('requires full retention and reading, refuses delegated installation, and fences a pending delivery on downgrade',async()=>{
  const {f,edit,page,poll,dispatch}=live()
  await f.host.owner.call('context.subscribe',{...address,source,userId:'local',scope:{read:'metadata'}},person)
  await expect(edit(rule)).rejects.toMatchObject(denied)
  await f.host.owner.call('context.revoke',ref,person)
  const grant={target,subscriptionId:'replacement'}
  await f.grant(grant.subscriptionId)
  const set=()=>f.host.automationHooks.call('automation.hook',{...grant,enabled:true,rule},person)
  const policy=(retention:'metadata'|'full')=>f.host.owner.call('context.source',{source,enabled:true,retention},person)
  await policy('metadata')
  await expect(set()).rejects.toMatchObject(denied)
  await policy('full')
  await f.host.automationHooks.call('automation.hook',{...grant,enabled:false,delegated:true,delegatedObservation:'main'},person)
  await expect(f.host.automationHooks.call('automation.hook',{...grant,enabled:true,rule},main)).rejects.toMatchObject(denied)
  await set()
  await page([message('a')])
  expect((await f.history()).events).toHaveLength(1)
  await policy('metadata')
  await poll(11)
  expect(dispatch).not.toHaveBeenCalled()
  expect((await f.history()).events[0]!.execution?.status).toBe('cancelled')
})

it('uses native peer for direct coalescing, excludes named senders and does not turn broadcasts into triage group matches',async()=>{
  const {f,edit,page,poll,dispatch,advance}=live()
  await f.grant()
  await edit({...rule,event:'direct',triage:{followUpMs:60_000,excludedSenderIds:['muted']}})
  await edit({...rule,event:'group'})
  const direct=(id:string,senderId:string)=>message(id,{senderId,automationEvent:'direct'})
  await page([direct('a','peer'),direct('b','peer'),direct('c','muted'),direct('d',self),
    message('everyone',{automationEvent:'broadcast'})])
  await poll(11)
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect((await f.history()).events[0]!.execution).toMatchObject({event:'direct',count:2})
  await edit({...rule,event:'broadcast'})
  advance(16_000)
  await page([message('all',{automationEvent:'broadcast'})])
  await poll(11)
  expect((await f.history()).events[0]!.execution).toMatchObject({event:'broadcast',count:1})
})

it('deduplicates a live follow-up first seen outside discovery across expiry and restart',async()=>{
  const discover=vi.fn<NonNullable<UserContextChannel['discoverAutomation']>>()
  const {f,poll,page,advance,start,dispatch}=live(false,discover)
  const address={target,adapterId:source.adapterId,accountId:source.accountId,event:'direct' as const}
  const incoming=(id:string)=>({source,event:message(id,{automationEvent:'direct'})})
  await f.host.automationHooks.call('automation.intake',{...address,policy:{
    enabled:true,mode:'temporary',revision:0,prompt:'Review this privately.',triage:{followUpMs:60_000}
  }},person)
  const first=incoming('first')
  discover.mockResolvedValueOnce({items:[first],more:false,cursor:null})
  await poll()
  await poll(5_100)
  advance(11_000)
  const second=incoming('live')
  await page([second.event])
  await poll(5_100)
  expect(dispatch).toHaveBeenCalledTimes(2)
  f.reopen()
  start()
  discover.mockResolvedValueOnce({items:[first,second],more:false,cursor:null})
  await poll(40_000)
  expect(discover).toHaveBeenCalledTimes(2)
  expect((await f.history()).events).toHaveLength(2)
  expect((await f.host.automationHooks.call('automation.intake',address,person)).active).toBe(0)
  advance(60_000)
  discover.mockResolvedValueOnce({items:[second,incoming('fresh')],more:false,cursor:null})
  await poll()
  await poll(5_100)
  expect(dispatch).toHaveBeenCalledTimes(3)
})

it('keeps legacy group broadcasts and their indexed receipts when the first triage rule is added',async()=>{
  const {f,edit,page,poll,dispatch}=live()
  await f.grant()
  await edit({event:'group',thread:'shared',prompt:'Original',debounceMs:0,maxWaitMs:100,revision:0})
  await page([message('broadcast',{automationEvent:'broadcast'})])
  await edit(rule)
  await poll(10)
  expect(dispatch.mock.calls[0]![0]).toMatchObject({thread:'shared'})
  const database=new DatabaseSync(f.path,{readOnly:true})
  try {
    const plan=database.prepare(`EXPLAIN QUERY PLAN SELECT id FROM hook_batches
      WHERE rule=? AND revision=? AND matter=? AND observingUntil IS NOT NULL ORDER BY id DESC LIMIT 1`).all('rule',1,'topic')
    expect(plan.some(row=>String(row.detail).includes('SEARCH hook_batches USING INDEX hook_observations'))).toBe(true)
  } finally {database.close()}
})

it('checks a mention again on the exact document comment, separately from ordinary metadata',async()=>{
  const {f,edit,collect,page,poll,dispatch,advance}=live(true)
  await f.host.owner.call('context.subscribe',{...address,source,userId:'local',scope:{read:'metadata'}},person)
  await edit({...rule,event:'document-mention'})
  const reply=message('native-reply',{kind:'document',text:'',threadId:'comment-1',automationEvent:'document-mention'})
  await page([reply,message('ordinary',{kind:'document',text:'',automationEvent:'document'})])
  collect.mockResolvedValueOnce({events:[reply],cursor:'reply-1',more:false})
  await poll(11)
  expect(collect.mock.calls[1]?.[4]).toMatchObject({commentId:'comment-1',automationEvents:['document-mention']})
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect(dispatch.mock.calls[0]![1]).not.toContain('native-reply')
  advance(16_000)
  const second={...reply,id:'missing',at:Date.now()}
  await page([second])
  collect.mockResolvedValueOnce({events:[{...second,threadId:'wrong-comment'}],cursor:'wrong',more:false})
  await poll(11)
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect((await f.history()).events[0]!.execution).toMatchObject({status:'unknown',issue:expect.any(String)})
})

it('invalidates an old observation on pause, without letting it authorize new replies after resume',async()=>{
  const {f,edit,page,poll,dispatch,advance,follow}=live()
  await f.grant()
  await edit(rule)
  await page([message('a')]);await poll(11)
  const receipt=(await f.history()).events[0]!
  await f.host.owner.call('context.delivery',{...address,receiving:false,expectedRevision:0},person)
  await expect(follow(receipt.id,'renew',main)).rejects.toMatchObject(denied)
  await f.host.owner.call('context.delivery',{...address,receiving:true,expectedRevision:1},person)
  await expect(follow(receipt.id,'renew',main)).rejects.toMatchObject(denied)
  advance(1)
  await page([message('a-2',{automationEvent:'group',parentId:'a'})]);await poll(11)
  expect(dispatch).toHaveBeenCalledTimes(1)
  expect((await f.history()).events[0]!.execution?.observingUntil).toBeUndefined()
})

it('keeps reaction evidence separate from an ordinary hit, rechecks removal, and deduplicates on reopen',async()=>{
  const {f,edit,page,poll,dispatch,advance,reactionEvents,start}=live()
  await f.grant()
  await edit(rule)
  const reaction:AutomationHookRule={...rule,event:'reaction',triage:{followUpMs:0,
    shortcuts:[{key:'STAR',prompt:'File privately.'},{key:'LIKE',prompt:'Research privately.'}]}}
  const sourcePolicy={source,enabled:true,retention:'full' as const}
  await f.host.owner.call('context.source',{...sourcePolicy,continuous:false},person)
  await expect(edit(reaction)).rejects.toMatchObject(denied)
  await f.host.owner.call('context.source',{...sourcePolicy,continuous:true},person)
  await edit(reaction)
  const event=(id:string,key:string)=>message(id,{senderId:self,kind:'other',text:'',parentId:'a',
    automationEvent:'reaction',automationKey:key})
  const star=event('react-1','STAR'), like=event('react-2','LIKE')
  const actions=[star,like]
  reactionEvents.mockImplementation(async(_source,_ids,_cursor,check)=>{
    await check()
    return {cursor:null,more:false,events:[...actions]}
  })
  const anchor=message('a',{parentId:'unavailable-parent'})
  await page([anchor])
  const matched=(await f.history()).events
  expect(matched.map(item=>item.execution?.event)).toEqual(['reaction','reaction','mention'])
  expect(new Set(matched.map(item=>item.through)).size).toBe(1)
  actions.pop()
  await poll(11);await poll(1001);await poll(1001)
  expect(dispatch).toHaveBeenCalledTimes(2)
  const bodies=dispatch.mock.calls.map(([,body])=>body)
  expect(bodies.some(body=>body.includes('File privately.'))).toBe(true)
  expect(bodies.some(body=>body.includes('Research privately.'))).toBe(false)
  expect((await f.history()).events[0]!.execution?.status).toBe('cancelled')
  const original=await f.host.automationHooks.call('automation.hit',
    {target,receiptId:matched[1]!.id,sequence:matched[1]!.through},main)
  expect(original.event?.text).toBe('Never expose this.')
  const privateInput=bodies.find(body=>body.includes('File privately.'))!
  expect(privateInput).not.toContain('Never expose this.')
  const resolve=/amux context resolve --input -\n([^\n]+)/.exec(privateInput)
  expect(resolve).not.toBeNull()
  const query=JSON.parse(resolve![1]!)
  expect(query).toEqual({...ref,sequence:original.hit.sequence})
  const context=await f.host.owner.call('context.resolve',query,main)
  expect(context.incomplete).toBe(true)
  expect(context.items[0]).toMatchObject({relation:'anchor',text:original.event!.text})
  f.reopen();start()
  advance(16_000)
  await page([anchor])
  await poll(11)
  expect((await f.history()).events).toHaveLength(3)
  expect(dispatch).toHaveBeenCalledTimes(2)
  expect(f.send).not.toHaveBeenCalled()
})

it.each(['reaction-digest','reaction-task'] as const)('anchors %s to the reacted message even when a later reply joins the batch',async template=>{
  const {f,edit,page,poll,dispatch,advance,reactionEvents}=live()
  await f.grant()
  await f.host.owner.call('context.source',{source,enabled:true,continuous:true,retention:'full'},person)
  const prompt=renderAmuxProtocol('schedule-input',template)
  await edit({...rule,event:'reaction',debounceMs:20_000,maxWaitMs:30_000,
    prompt:renderAmuxProtocol('schedule-input','reaction-private'),
    triage:{followUpMs:60_000,shortcuts:[{key:'STAR',prompt}]}})
  const action=message('star',{kind:'other',text:'',senderId:self,parentId:'request',automationEvent:'reaction',automationKey:'STAR'})
  reactionEvents.mockResolvedValue({cursor:null,more:false,events:[action]})
  await page([message('prior',{text:'Prior decision',automationEvent:'group'}),
    message('request',{parentId:'prior',text:'Review Thursday',automationEvent:'group'})])
  advance(16_000)
  await page([message('reply',{parentId:'request',text:'Already reviewed',automationEvent:'group'}),
    message('noise',{text:'Unrelated',automationEvent:'group'})])
  await poll(14_001)
  expect(dispatch).toHaveBeenCalledTimes(1)
  const [,wire]=dispatch.mock.calls[0]!
  expect(wire).toContain(prompt)
  expect(wire).not.toMatch(/Prior decision|Review Thursday|Already reviewed|Unrelated/)
  const receipt=JSON.parse(/amux automation hits --input -[^\n]*\n([^\n]+)/.exec(wire)![1]!)
  const matches=await f.host.automationHooks.call('automation.hits',receipt,main)
  expect(matches.items.map(hit=>hit.preview)).toEqual(['Review Thursday','Already reviewed'])
  const requests=[...wire.matchAll(/amux context resolve --input -\n([^\n]+)/g)].map(match=>JSON.parse(match[1]!))
  expect(requests).toEqual([{...ref,sequence:matches.items[0]!.sequence}])
  const query=requests[0]
  const evidence=await f.host.owner.call('context.resolve',query,main)
  expect(evidence.items.map(item=>[item.relation,item.text])).toEqual([
    ['anchor','Review Thursday'],['parent','Prior decision'],['topic','Already reviewed']])
  expect(await f.host.owner.call('context.resolve',query,main)).toEqual(evidence)
  expect((await f.host.owner.call('context.events',ref,main)).subscription.reviewed).toBe(0)
  const draft=await f.host.automationHooks.call('automation.matter',receipt,person)
  expect(draft).toMatchObject({revision:0})
  expect(draft).not.toHaveProperty('proposal')
  await f.host.owner.call('context.revoke',ref,person)
  await expect(f.host.owner.call('context.resolve',query,main)).rejects.toMatchObject(denied)
  await expect(f.host.automationHooks.call('automation.hit',{...receipt,sequence:query.sequence},main)).rejects.toMatchObject(denied)
  expect(f.send).not.toHaveBeenCalled()
})

it('resolves only surviving reaction targets once when three originals share a native thread',async()=>{
  const {f,edit,page,poll,dispatch,advance,reactionEvents}=live()
  await f.grant()
  await f.host.owner.call('context.source',{source,enabled:true,continuous:true,retention:'full'},person)
  await edit({...rule,event:'reaction',debounceMs:20_000,maxWaitMs:30_000,
    triage:{followUpMs:60_000,shortcuts:[{key:'STAR',prompt:'Review the originals.'}]}})
  const threadId='topic'
  const messages=['a','b','c'].map(id=>message(id,{threadId,text:id,automationEvent:'group'}))
  const actions=messages.map(({id})=>message('star-'+id,{threadId,kind:'other',text:'',senderId:self,
    parentId:id,automationEvent:'reaction',automationKey:'STAR'}))
  reactionEvents.mockImplementation(async(_source,ids)=>({
    events:actions.filter(event=>ids.includes(event.parentId!)),more:false,cursor:null}))
  await page(messages)
  expect((await f.history()).events).toMatchObject([{execution:{count:3}}])
  advance(16_000)
  const {automationEvent:_,...retired}=messages[0]!
  await page([{...retired,edited:true,text:'replacement',updatedAt:Date.now()}])
  await poll(4_001)
  expect(dispatch).toHaveBeenCalledTimes(1)
  const [,wire]=dispatch.mock.calls[0]!
  const receipt=JSON.parse(/amux automation hits --input -[^\n]*\n([^\n]+)/.exec(wire)![1]!)
  const matches=await f.host.automationHooks.call('automation.hits',receipt,main)
  const valid=matches.items.filter(hit=>hit.state==='current')
  expect(valid.map(hit=>hit.preview)).toEqual(['b','c'])
  const sections=wire.split('amux context resolve --input -\n').slice(1)
  const requests=sections.flatMap(part=>part.split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line)))
  expect(requests).toEqual(valid.map(({sequence})=>({...ref,sequence})))
  expect(sections).toHaveLength(1)
  for (const [index,query] of requests.entries()) {
    const evidence=await f.host.owner.call('context.resolve',query,main)
    expect(evidence.items[0]).toMatchObject({relation:'anchor',text:valid[index]!.preview})
  }
})

it('follows a reply to a reply from a newest-first page without crossing the original bounded renewal ceiling',async()=>{
  const {f,edit,page,poll,dispatch,advance,follow}=live()
  await f.grant()
  await edit(rule)
  const start=Date.now(),root=message('root')
  advance(2)
  await page([message('second',{parentId:'first',automationEvent:'group'}),
    message('first',{at:start+1,parentId:'root',automationEvent:'group'}),root])
  await poll(11)
  const batch=(await f.history()).events[0]!
  expect(batch.execution).toMatchObject({status:'accepted',count:3})
  for (let i=0;i<3;i++) {
    advance(50_000)
    await follow(batch.id,'renew',main)
  }
  expect((await f.history()).events[0]!.execution?.observingUntil).toBe(batch.at+180_000)
  advance(31_000)
  await expect(follow(batch.id,'renew',main)).rejects.toMatchObject(denied)
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('preserves earlier receipts on the original two-column hit key when reaction evidence is first enabled',async()=>{
  const {f,edit,page,poll,advance,reactionEvents,start}=live()
  await f.grant()
  await f.host.owner.call('context.source',{source,enabled:true,retention:'full',continuous:true},person)
  await edit({event:'mention',thread:'shared',prompt:'Original',debounceMs:0,maxWaitMs:100,revision:0})
  const original=message('original')
  await page([original]);await poll(1)
  const first=(await f.history()).events[0]!
  const db = new DatabaseSync(f.path)
  try {
    db.exec(`CREATE TABLE old_hits (subscription TEXT NOT NULL,seq INTEGER NOT NULL,batch INTEGER NOT NULL,PRIMARY KEY(subscription,seq));
      INSERT INTO old_hits SELECT subscription,seq,batch FROM hook_hits;
      DROP TABLE hook_hits;
      ALTER TABLE old_hits RENAME TO hook_hits;
      CREATE INDEX hook_members ON hook_hits(batch,seq);
      CREATE INDEX hook_versions ON hook_hits(seq,batch);`)
  } finally {db.close()}
  f.reopen();start()
  await edit({...rule,event:'reaction',triage:{followUpMs:0,shortcuts:[{key:'STAR',prompt:'Investigate.'}]}})
  advance(16_000)
  reactionEvents.mockResolvedValue({cursor:null,more:false,events:[
    message('react',{senderId:self,kind:'other',text:'',parentId:original.id,automationEvent:'reaction',automationKey:'STAR'})]})
  await page([original]);await poll(11)
  const history=(await f.history()).events
  expect(history).toHaveLength(2)
  expect(history[1]).toEqual(first)
  expect(history[0]).toMatchObject({through:first.through,execution:{event:'reaction',status:'accepted'}})
})
it('the watch reports collection faults, recovery and first match before dispatch', async () => {
  const {f,edit,advance,reactionEvents,page,poll,dispatch,start}=live()
  await f.grant()
  await f.host.owner.call('context.source',{source,enabled:true,continuous:true,retention:'full'},person)
  await edit({...rule,event:'reaction',triage:{followUpMs:0,shortcuts:[{key:'STAR',prompt:'A private note.'}]}})
  const original = message('native',{at:Date.now()-60_000,automationEvent:'group'})
  const action = (at:number,id:string)=>message(id,{kind:'other',text:'',senderId:self,parentId:original.id,at,automationEvent:'reaction',automationKey:'STAR'})
  const abort=new AbortController()
  const changes=vi.fn()
  f.host.owner.watch(changes,()=>{},abort.signal)
  const inspect=async()=>(await f.host.automationHooks.call('automation.hooks',address,person)).hooks[0]!.rules![0]!
  reactionEvents.mockRejectedValueOnce(new Error('offline'))
  await page([original])
  expect((await inspect()).issue).toBeDefined()
  expect.soft(changes.mock.calls.map(([item])=>item.kind)).toContain('hook')
  const before=action(Date.now()-10000,'before')
  advance(16000)
  changes.mockClear()
  reactionEvents.mockResolvedValue({cursor:null,more:false,events:[before]})
  await page([original])
  expect((await inspect()).issue).toBeUndefined()
  expect.soft(changes.mock.calls.map(([item])=>item.kind)).toContain('hook')
  expect((await f.history()).events).toHaveLength(0)
  const after=action(Date.now()+1000,'after')
  advance(16000)
  changes.mockClear()
  reactionEvents.mockResolvedValue({cursor:null,more:false,events:[before,after]})
  await page([original])
  expect.soft(changes.mock.calls.map(([item])=>item.kind)).toContain('activity')
  const [saved]=(await f.history()).events
  expect(saved!.execution?.status).toBe('pending')
  abort.abort()
  f.reopen();start()
  await poll(11)
  advance(16_000);await page([original]);await poll(11)
  expect(dispatch).toHaveBeenCalledOnce()
  expect((await f.history()).events.map(event=>event.id)).toEqual([saved!.id])
})
it.each([false,true])('a follow-up cannot reuse reaction authority after collection changes (resumed %s)', async resumed=>{
  const {f,edit,page,poll,dispatch,advance,reactionEvents,start}=live()
  await f.grant()
  const collection=(continuous:boolean)=>f.host.owner.call('context.source',{source,enabled:true,continuous,retention:'full'},person)
  await collection(true)
  await edit({...rule,event:'reaction',triage:{followUpMs:60_000,shortcuts:[{key:'STAR',prompt:'A private note.'}]}})
  const original=message('original',{automationEvent:'group'})
  reactionEvents.mockResolvedValue({cursor:null,more:false,events:[
    message('star',{kind:'other',text:'',senderId:self,parentId:original.id,automationEvent:'reaction',automationKey:'STAR'})]})
  await page([original]);await poll(11)
  expect(dispatch).toHaveBeenCalledOnce()
  await collection(false)
  if (resumed) await collection(true)
  f.reopen();start()
  advance(16_000)
  await page([message('reply',{parentId:original.id,automationEvent:'group'})]);await poll(11)
  expect(dispatch).toHaveBeenCalledOnce()
})

it('recovers reactions since reauthorization, including a click before the first successful poll, and uses the original topic',async()=>{
  const {f,edit,page,poll,dispatch,advance,reactionEvents,start}=live()
  await f.grant()
  const collection=(continuous:boolean)=>f.host.owner.call('context.source',{source,enabled:true,continuous,retention:'full'},person)
  await collection(true)
  await edit({...rule,event:'reaction',triage:{followUpMs:60_000,shortcuts:[{key:'STAR',prompt:'A private note.'}]}})
  const original=message('original',{automationEvent:'group',threadId:'topic'})
  const other=message('older',{automationEvent:'group'})
  const click=(parentId:string)=>message('star-'+parentId,{kind:'other',text:'',senderId:self,parentId,automationEvent:'reaction',automationKey:'STAR'})
  await collection(false)
  advance(10)
  const paused=click(other.id)
  advance(100)
  await collection(true)
  advance(5)
  const eligible=click(original.id)
  advance(600_000)
  f.reopen();start()
  reactionEvents.mockImplementation(async(_source,ids)=>({cursor:null,more:false,
    events:[paused,eligible].filter(event=>ids.includes(event.parentId!))}))
  await page([original,other]);await poll(11)
  expect(dispatch).toHaveBeenCalledOnce()
  const [receipt]=(await f.history()).events
  expect((await f.host.automationHooks.call('automation.hit',
    {target,receiptId:receipt!.id,sequence:receipt!.through},main)).event?.id).toBe('original')
  advance(16_000)
  await page([message('reply',{threadId:'topic',automationEvent:'group'}),message('elsewhere',{threadId:'another',automationEvent:'group'})])
  await poll(11)
  expect(dispatch).toHaveBeenCalledTimes(2)
  expect((await f.history()).events[0]?.execution).toMatchObject({count:1,following:receipt!.id})
})

function preview(f:ReturnType<typeof fixture>, sample:AutomationHookSample) {
  const input={...address,preview:sample}
  return f.host.automationHooks.call('automation.hooks',input,person)
    .then(result=>parseAutomationHookResult('automation.hooks',result,input).preview)
}

it('previews a saved reaction without polling and explains history, an unlisted key, admission and repeated reads on the original receipt',async()=>{
  const {f,edit,page,poll,dispatch,advance,reactionEvents,start,collect}=live()
  await f.grant()
  await f.host.owner.call('context.source',{source,enabled:true,continuous:true,retention:'full'},person)
  const check=(key='STAR')=>preview(f,{event:'reaction',key})
  const original=message('original',{automationEvent:'group'})
  const react=(key:string)=>message('action-'+key,{kind:'other',text:'',senderId:self,parentId:original.id,automationEvent:'reaction',automationKey:key})
  const old=react('OLD')
  advance(10)
  const shortcut={...rule,event:'reaction' as const,triage:{followUpMs:0,shortcuts:[{key:'STAR',prompt:'A private note.'}]}}
  await edit(shortcut)
  expect(await check()).toEqual({outcome:'match',ruleEvent:'reaction'})
  expect(await check('star')).toMatchObject({outcome:'unlisted-key'})
  await expect(f.host.automationHooks.call('automation.hooks',{...address,preview:{event:'reaction',key:'STAR'}},main)).rejects.toMatchObject(denied)
  expect(collect).not.toHaveBeenCalled()
  expect(reactionEvents).not.toHaveBeenCalled()
  expect((await f.history()).events).toEqual([])
  const actions=[old]
  reactionEvents.mockImplementation(async()=>({cursor:null,more:false,events:actions}))
  await page([original])
  expect((await check())?.latest).toMatchObject({key:'OLD',reason:'before-start',revision:1})
  advance(16_000)
  actions.push(react('UNLISTED'))
  await page([original])
  expect((await check())?.latest).toMatchObject({key:'UNLISTED',reason:'unlisted-key'})
  expect(dispatch).not.toHaveBeenCalled()
  advance(16_000)
  actions.push(react('STAR'))
  await page([original])
  const [receipt]=(await f.history()).events
  const expected={key:'STAR',sequence:receipt!.through,revision:1,receiptId:receipt!.id}
  expect((await check())?.latest).toMatchObject({...expected,reason:'matched',execution:{status:'pending'}})
  await poll(11)
  f.reopen();start()
  expect((await check())?.latest).toMatchObject({...expected,reason:'matched',execution:{status:'accepted'}})
  advance(16_000);await page([original])
  expect(await check('OTHER')).toMatchObject({outcome:'unlisted-key',latest:{...expected,reason:'duplicate',execution:{status:'accepted'}}})
  const changes=vi.fn(),stop=new AbortController()
  f.host.owner.watch(changes,()=>{},stop.signal)
  for(let i=0;i<3;++i) {advance(16_000);await page([original])}
  stop.abort()
  expect(changes.mock.calls.map(([change])=>change.kind)).toEqual([])
  const db=new DatabaseSync(f.path,{readOnly:true})
  try {
    const rows=db.prepare('SELECT * FROM hook_reaction_latest').all()
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toContain(original.text)
  } finally {db.close()}
  expect(dispatch).toHaveBeenCalledOnce()
  await edit({...shortcut,revision:1},false)
  expect(await check()).toEqual({outcome:'paused'})
  await f.host.owner.call('context.revoke',ref,person)
  expect(await check()).toBeUndefined()
})

it('uses the live routing precedence, exact commands and sender exclusions for hypothetical native signals',async()=>{
  const {f,edit,collect,dispatch,page,poll}=live()
  await f.grant()
  await edit({...rule,event:'group'})
  await edit({...rule,event:'direct',triage:{followUpMs:60_000,excludedSenderIds:['omitted']}})
  await edit(command)
  expect(await preview(f,{event:'mention'})).toEqual({outcome:'match',ruleEvent:'group'})
  expect(await preview(f,{event:'broadcast'})).toEqual({outcome:'no-rule'})
  await edit(rule)
  expect(await preview(f,{event:'mention'})).toEqual({outcome:'match',ruleEvent:'mention'})
  expect(await preview(f,{event:'direct',senderId:self})).toMatchObject({outcome:'excluded'})
  expect(await preview(f,{event:'direct',senderId:'omitted'})).toMatchObject({outcome:'excluded'})
  expect(await preview(f,{event:'command',key:'!Swarm'})).toMatchObject({outcome:'unlisted-key'})
  expect(await preview(f,{event:'command',key:'!swarm'})).toMatchObject({outcome:'match'})
  expect(collect).not.toHaveBeenCalled()
  await page([message('broadcast',{automationEvent:'broadcast'}),message('skip',{automationEvent:'direct',senderId:'omitted'}),
    message('fake',{senderId:self,text:'@me !swarm fake',automationEvent:'group'}),
    message('native',{senderId:self,automationEvent:'command',automationKey:'!swarm'})])
  await poll(11)
  expect(dispatch).toHaveBeenCalledOnce()
  expect(dispatch.mock.calls[0]![1]).toContain('Coordinate.')
})

it.each(['revoke','withdraw'] as const)('keeps a second reaction in the same topic independent of an earlier pending action on %s',async change=>{
  const {f,edit,page,poll,dispatch,advance,reactionEvents}=live()
  await f.grant()
  const policy=(continuous:boolean)=>f.host.owner.call('context.source',{source,enabled:true,continuous,retention:'full'},person)
  await policy(true)
  await edit({...rule,event:'reaction',debounceMs:30_000,maxWaitMs:35_000,
    triage:{followUpMs:change==='revoke'?0:60_000,shortcuts:[{key:'STAR',prompt:'Private note.'}]}})
  const click=(parentId:string)=>message('click-'+parentId,{kind:'other',text:'',senderId:self,parentId,automationEvent:'reaction',automationKey:'STAR'})
  let current=click('a')
  reactionEvents.mockImplementation(async (_source,ids)=>({cursor:null,more:false,events:ids.includes(current.parentId!)?[current]:[]}))
  await page([message('a',{automationEvent:'group',threadId:'topic'})])
  if (change==='revoke') {await policy(false);advance(4);await policy(true)}
  advance(16_000)
  current=click('b')
  await page([message('b',{automationEvent:'group',threadId:'topic'})])
  await poll(30_001)
  await poll(1001)
  expect(dispatch).toHaveBeenCalledOnce()
  expect(dispatch.mock.calls[0]![1]).toContain('Private note.')
  const history=(await f.history()).events
  expect(history.map(x=>x.execution?.status)).toEqual(change==='revoke'?['accepted','cancelled']:['accepted'])
  expect(history[0]!.execution?.count).toBe(1)
  const hits=await f.host.automationHooks.call('automation.hits',{target,receiptId:history[0]!.id},person)
  expect(hits.items.map(hit=>hit.sequence)).toEqual([history[0]!.through])
})

it.each([true,false])('rechecks a reaction that also arrived as an observed reply (still present: %s)',async keep=>{
  const {f,edit,page,poll,dispatch,advance,reactionEvents}=live()
  await f.grant()
  await f.host.owner.call('context.source',{source,enabled:true,continuous:true,retention:'full'},person)
  await edit({...rule,event:'reaction',triage:{followUpMs:60_000,shortcuts:[{key:'STAR',prompt:'Review the starred item.'}]}})
  const click=(parentId:string)=>message('click-'+parentId,{kind:'other',text:'',senderId:self,parentId,automationEvent:'reaction',automationKey:'STAR'})
  let actions=[click('a')]
  reactionEvents.mockImplementation(async (_source,ids)=>({cursor:null,more:false,events:actions.filter(e=>ids.includes(e.parentId!))}))
  await page([message('a',{automationEvent:'group',threadId:'topic'})])
  await poll(11)
  advance(16_000)
  actions.push(click('b'))
  await page([message('b',{automationEvent:'group',threadId:'topic'})])
  if (!keep) actions=[]
  await poll(11)
  expect(dispatch).toHaveBeenCalledTimes(keep?2:1)
  if (keep) expect(dispatch.mock.calls[1]![1]).toContain('Review the starred item.')
  expect((await f.history()).events[0]!.execution).toMatchObject({status:keep?'accepted':'cancelled',count:1})
})

it('keeps a withdrawn action retired after reopening and admits a later native click on that original',async()=>{
  const {f,edit,page,poll,dispatch,advance,reactionEvents,start}=live()
  await f.grant()
  await f.host.owner.call('context.source',{source,enabled:true,continuous:true,retention:'full'},person)
  await edit({...rule,event:'reaction',triage:{followUpMs:0,shortcuts:[{key:'STAR',prompt:'Review privately.'}]}})
  const anchor=message('anchor',{automationEvent:'group'})
  const click=(id:string)=>message(id,{kind:'other',text:'',senderId:self,parentId:anchor.id,automationEvent:'reaction',automationKey:'STAR'})
  const first=click('first')
  reactionEvents.mockResolvedValueOnce({cursor:null,more:false,events:[first]}).mockResolvedValueOnce({cursor:null,more:false,events:[]})
  await page([anchor])
  await poll(11)
  expect((await preview(f,{event:'reaction',key:'STAR'}))?.latest?.reason).toBe('withdrawn')
  f.reopen();start();advance(16_000)
  reactionEvents.mockResolvedValueOnce({cursor:null,more:false,events:[first]})
  await page([anchor])
  await poll(11)
  expect(dispatch).not.toHaveBeenCalled()
  advance(16_000)
  reactionEvents.mockResolvedValue({cursor:null,more:false,events:[click('second')]})
  await page([anchor]);await poll(11)
  expect(dispatch).toHaveBeenCalledOnce()
  expect((await f.history()).events.map(row=>row.execution?.status)).toEqual(['accepted','cancelled'])
})

it('uses SDK hints only to wake the right personal source and admits the same reaction once on timer and restart',async()=>{
  const {f,edit,dispatch,collect,reactionEvents,start,poll}=live(false,undefined,true)
  await f.grant()
  const policy={source,enabled:true,continuous:true,retention:'full'} as const
  await f.host.owner.call('context.source',policy,person)
  await f.host.owner.call('context.source',{...policy,source:{...source,accountId:'another'}},person)
  const anchor=message('anchor',{automationEvent:'group'})
  collect.mockImplementation(async (requested,cursor,current)=>{
    await current()
    return {cursor:String(Number(cursor)+1),events:requested.accountId===source.accountId?[anchor]:[],more:false}
  })
  await vi.advanceTimersByTimeAsync(1200)
  collect.mockClear()
  f.host.owner.conversationActivity({scope:'stream',channelId:'wrong'})
  await vi.advanceTimersByTimeAsync(3000)
  expect(collect).not.toHaveBeenCalled()
  for(let i=0;i<50;i++) f.host.owner.conversationActivity({scope:'stream',channelId:source.channelId})
  await vi.advanceTimersByTimeAsync(2500)
  expect(collect.mock.calls.map(([requested])=>requested)).toEqual([source])
  expect(collect.mock.calls[0]![4]?.automation).toBe(false)
  expect(dispatch).not.toHaveBeenCalled()
  expect(reactionEvents).not.toHaveBeenCalled()
  await edit({...rule,event:'reaction',triage:{followUpMs:0,shortcuts:[{key:'STAR',prompt:'Review privately.'}]}})
  const click=message('proof',{kind:'other',text:'',senderId:self,parentId:anchor.id,automationEvent:'reaction',automationKey:'STAR'})
  reactionEvents.mockResolvedValue({cursor:null,more:false,events:[click]})
  await poll()
  await poll(12)
  expect(dispatch).toHaveBeenCalledOnce()
  f.reopen();start()
  f.host.owner.conversationActivity({scope:'stream',channelId:source.channelId})
  await poll(16_000);await poll(12)
  expect(reactionEvents.mock.calls.length).toBeGreaterThanOrEqual(3)
  for(const [requested,ids] of reactionEvents.mock.calls) {expect(requested).toEqual(source);expect(ids).toEqual([anchor.id])}
  expect(dispatch).toHaveBeenCalledOnce()
  expect((await f.history()).events).toHaveLength(1)
  expect(f.send).not.toHaveBeenCalled()
})
it.each(['after-commit','before-commit','retired-root','revoke-one'] as const)('keeps overlapping native pages on the original work for %s',async mode=>{
  const {f,edit,page,poll,dispatch,advance,reactionEvents}=live()
  await f.grant()
  await f.host.owner.call('context.source',{source,enabled:true,continuous:true,retention:'full'},person)
  const debounceMs=mode==='before-commit' || mode==='revoke-one'?20_000:10
  await edit({...rule,debounceMs,maxWaitMs:30_000,event:'reaction',triage:{followUpMs:120_000,shortcuts:[{key:'STAR',prompt:'Review the starred item.'}]}})
  const click=(parentId:string)=>message('click-'+parentId,{kind:'other',text:'',senderId:self,parentId,automationEvent:'reaction',automationKey:'STAR'})
  const one=message('a',{automationEvent:'group',threadId:'topic'})
  let actions=[click('a')]
  reactionEvents.mockImplementation(async (_source,ids)=>({cursor:null,more:false,events:actions.filter(e=>ids.includes(e.parentId!))}))
  if (mode==='revoke-one') {
    const two=message('b',{automationEvent:'group',threadId:'topic'})
    actions.push(click('b'))
    await page([one,two])
    actions=actions.slice(1)
    await poll(20_001)
    expect(dispatch).toHaveBeenCalledTimes(1)
    const [live]= (await f.history()).events
    expect(live!.execution?.status).toBe('accepted')
    return
  }
  await page([one])
  if (mode==='before-commit') {
    advance(debounceMs+1)
    await page([])
  } else await poll(debounceMs+1)
  expect(dispatch).toHaveBeenCalledTimes(1)
  advance(16_000)
  const two=message('b',{automationEvent:'group',threadId:'topic'})
  if(mode==='retired-root'){
    const {automationEvent:_,...retired}=one
    await page([{...retired,deleted:true,text:'',updatedAt:Date.now()},two])
    await poll(11)
    expect(dispatch).toHaveBeenCalledTimes(1)
    return
  }
  actions.push(click('b'))
  await page([two])
  expect((await preview(f,{event:'reaction',key:'STAR'}))?.latest).toMatchObject({sequence:2,reason:'matched',execution:{status:'pending'}})
  if (mode==='after-commit') {
    await poll(11)
    expect(dispatch).toHaveBeenCalledTimes(2)
  } else actions=actions.slice(0,1)
  advance(16_000)
  await page([two])
  await poll(debounceMs+1)
  expect(dispatch).toHaveBeenCalledTimes(mode==='after-commit'?2:1)
  // A revoked native action cannot silently revert into a plain follow-up.
  if (mode==='before-commit') {
    advance(31_000)
    await page([two])
    expect((await f.history()).events).toHaveLength(2)
    await poll(debounceMs+1)
    expect(dispatch).toHaveBeenCalledOnce()
  }
})

it.each(['latest-withdrawn','frozen-tail'] as const)('retains independent reaction evidence on %s',async mode=>{
  const {f,edit,page,poll,dispatch,advance,reactionEvents,start}=live()
  await f.grant()
  await f.host.owner.call('context.source',{source,enabled:true,continuous:true,retention:'full'},person)
  await edit({...rule,event:'reaction',triage:{followUpMs:60_000,shortcuts:[{key:'STAR',prompt:'Private.'}]}})
  const click=(parentId:string)=>message('click-'+parentId,{kind:'other',text:'',senderId:self,parentId,automationEvent:'reaction',automationKey:'STAR'})
  const one=message('a',{automationEvent:'group',threadId:'topic'})
  if(mode==='latest-withdrawn'){
    let actions=[click('a')]
    advance(1)
    const two=message('b',{automationEvent:'group',threadId:'topic'})
    actions.push(click('b'))
    reactionEvents.mockImplementation(async (_source,ids)=>({cursor:null,more:false,events:actions.filter(e=>ids.includes(e.parentId!))}))
    await page([one,two])
    const first=(await preview(f,{event:'reaction',key:'STAR'}))?.latest
    expect(first).toMatchObject({sequence:2,reason:'matched',execution:{status:'pending'}})
    actions=actions.slice(0,1)
    await poll(11)
    expect(dispatch).toHaveBeenCalledTimes(1)
    const latest=(await preview(f,{event:'reaction',key:'STAR'}))?.latest
    const hits=await f.host.automationHooks.call('automation.hits',{target,receiptId:first!.receiptId!},person)
    expect(hits.items.map(hit=>hit.sequence)).toEqual([1])
    expect(latest).toMatchObject({sequence:2,reason:'withdrawn'})
    expect(latest?.receiptId).toBeUndefined()
  } else {
    reactionEvents.mockImplementation(async (_source,ids,cursor)=>{
      if(cursor==='obsolete') throw new Error('unconfirmed continuation')
      return ids.includes('b')?{events:[],cursor:null,more:false}:{events:[],cursor:'obsolete',more:true}
    })
    await page([one])
    expect(reactionEvents.mock.calls[0]![1]).toEqual(['a'])
    f.reopen();start()
    for (let i=0;i<12;i++) {advance(16_000);await page([message(i?'new'+i:'b',{automationEvent:'group'})])}
    expect(reactionEvents.mock.calls.some(c=>c[2]==='obsolete')).toBe(true)
    const checked=reactionEvents.mock.calls.findIndex(c=>c[1].includes('b'))
    expect(checked).toBeGreaterThan(0)
    expect(reactionEvents.mock.calls.slice(checked+1).some(c=>c[2]==='obsolete')).toBe(true)
    expect(dispatch).not.toHaveBeenCalled()
  }
})

it('does not apply a late reaction read or an earlier warning after collection is switched off and on',async()=>{
  const {f,edit,page,poll,dispatch,advance,reactionEvents}=live()
  await f.grant()
  const policy=(continuous:boolean)=>f.host.owner.call('context.source',{source,enabled:true,continuous,retention:'full'},person)
  await policy(true)
  await edit({...rule,event:'reaction',triage:{followUpMs:0,shortcuts:[{key:'STAR',prompt:'Review privately.'}]}})
  const original=message('a',{automationEvent:'group'})
  reactionEvents.mockRejectedValueOnce(new Error('Connection lost'))
  await page([original])
  const sample={event:'reaction' as const,key:'STAR'}
  expect((await preview(f,sample))?.outcome).toBe('unconfirmed')
  advance(16_000)
  const entered=Promise.withResolvers<void>()
  const release=Promise.withResolvers<void>()
  const click=message('a-star',{parentId:'a',senderId:self,kind:'other',text:'',automationEvent:'reaction',automationKey:'STAR'})
  reactionEvents.mockImplementationOnce(async()=>{entered.resolve();await release.promise;return {events:[click],cursor:null,more:false}})
  const read=page([original])
  await entered.promise
  await policy(false)
  expect((await preview(f,sample))?.outcome).toBe('collection-required')
  advance(10)
  await policy(true)
  const restarted=await f.host.automationHooks.call('automation.hooks',{...address,preview:sample},person)
  expect(restarted.hooks[0]!.rules![0]!.issue).toBeUndefined()
  expect(restarted.preview?.outcome).toBe('unconfirmed')
  release.resolve()
  await read;await poll(11)
  expect(dispatch).not.toHaveBeenCalled()
  expect((await f.history()).events).toEqual([])
})

it('keeps an active observation on the original grant when only a historical backfill is cancelled',async()=>{
  const {f,edit,page,poll,dispatch,advance,collect,reactionEvents}=live(false,undefined,false,true)
  const policy={source,enabled:true,retention:'full' as const,continuous:true}
  await f.grant()
  await f.host.owner.call('context.source',policy,person)
  await edit({...rule,event:'reaction',triage:{followUpMs:60_000,shortcuts:[{key:'STAR',prompt:'Review privately.'}]}})
  const anchor=message('a',{automationEvent:'group'})
  const click=message('a-star',{parentId:'a',senderId:self,kind:'other',text:'',automationEvent:'reaction',automationKey:'STAR'})
  reactionEvents.mockResolvedValue({events:[click],cursor:null,more:false})
  await page([anchor]);await poll(11)
  const receipt=(await f.history()).events[0]!
  expect(receipt.execution?.status).toBe('accepted')
  const range={from:1000,to:3000}
  collect.mockResolvedValueOnce({events:[],more:true,cursor:'older'})
  const saved=await f.host.owner.call('context.collect',{source,range},person)
  await f.host.owner.call('context.source',{...policy,cancelRange:range,expectedRevision:saved.revision},person)
  advance(16_000)
  await page([message('reply',{parentId:'a',automationEvent:'group'})]);await poll(11)
  expect(dispatch).toHaveBeenCalledTimes(2)
  expect((await f.history()).events[0]!.execution).toMatchObject({status:'accepted',following:receipt.id})
})
