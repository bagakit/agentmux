import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import type { AutomationHookRule, ContextSignal, UserContextChannel } from '@agentmux/core'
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

function live(document=false,discoverAutomation?:UserContextChannel['discoverAutomation']) {
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']})
  const collect=vi.fn<UserContextChannel['collect']>()
  const reactionEvents=vi.fn<NonNullable<UserContextChannel['reactionEvents']>>()
  const f=fixture(true,source.accountId,undefined,[{adapterId:source.adapterId,account:async()=>source.accountId,collect,
    ...(discoverAutomation && {discoverAutomation,openLiveWindow:(_source:typeof source,at:number)=>String(at)}),
    selfSenderId:()=>self,reactionEvents,capabilities:document ? ['automation','document'] : ['automation','history'],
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
