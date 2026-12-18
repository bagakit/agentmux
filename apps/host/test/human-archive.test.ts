import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { ContextSignal } from '@agentmux/core'
import { appendSignals, historyPage, signalSchema } from '../src/context/human/signals.js'
import { parseHumanSourceParams, parseHumanSourceResult } from '../../../packages/core/src/context/human-sources.js'
import { fixture, person, ref, source as chat, target } from './helpers/context-heartbeat.js'

const source = { adapterId:'synthetic',accountId:'me',channelId:'chat' }
const read = { source, recent:true, order:'sent', bodies:true } as const
const owner = { source, generation:1, retention:'full' } as const
function archive() {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE channels(source TEXT PRIMARY KEY);
    INSERT INTO channels VALUES ('here'),('there');
    CREATE TABLE signals(seq INTEGER PRIMARY KEY,source TEXT,native TEXT,data TEXT,UNIQUE(source,native));
    CREATE TABLE personal_sources(source TEXT,retention TEXT);
    ${signalSchema}`)
  return db
}
function row(id:string,at:number,threadId?:string) {
  return { id, at, text:'fixture',kind:'text' as const,senderId:'writer',...(threadId && {threadId}) }
}

it.each(['personal','shared'])('retains only version facts on first and later %s withdrawals under metadata', async writer => {
  const sample = fixture()
  const original = { ...row('reply',10,'root'),parentId:'parent' }
  const withdrawn = { ...original,text:'',deleted:true as const,updatedAt:20,updatedAtUs:20001 }
  const first = { ...withdrawn,id:'first',edited:true as const }
  const request = { source:chat }
  await sample.host.owner.call('context.source',{ ...request,enabled:true,retention:'metadata' },person)
  await sample.grant()
  async function collect(cursor:string, events:ContextSignal[]) {
    sample.collect.mockResolvedValueOnce({cursor,events,more:false})
    if (writer === 'shared') await sample.sync()
    else await sample.host.owner.call('context.collect',request,person)
  }
  await collect('initial',[original,first])
  await collect('withdrawn',[{...withdrawn,at:11}])
  sample.reopen()
  await collect('stale',[original,{...original,id:'first'},first])
  const expected = { id:'reply',kind:'text',senderId:'writer',at:10,text:'',deleted:true,updatedAt:20,updatedAtUs:20001 }
  const history = await sample.host.owner.call('context.history',request,person)
  expect(history.events).toEqual([
    { ...expected,id:'first',sequence:2,truncated:false },
    { ...expected,sequence:3,truncated:false }
  ])
  const topic = await sample.host.owner.call('context.history',{ ...read,source:chat,topicId:'root' },person)
  expect(topic.events).toEqual([])
  const db = new DatabaseSync(sample.path,{readOnly:true})
  try {
    const table = writer === 'shared' ? 'signals' : 'personal_signals'
    expect(db.prepare(`SELECT data FROM ${table} ORDER BY seq`).all().map(record => JSON.parse(String(record.data))))
      .toEqual([{...expected,id:'first',edited:true},expected])
    expect(db.prepare('SELECT seq,data FROM past_signals').all().map(record => [record.seq,JSON.parse(String(record.data))]))
      .toEqual([[1,{id:'reply',kind:'text',senderId:'writer',at:10,text:'',retained:'metadata'}]])
  } finally { db.close() }
})

it('keeps full reply evidence when retention changes and archives the original on withdrawal', async () => {
  const sample = fixture()
  const original = { ...row('reply',10,'root'),parentId:'parent' }
  const withdrawn = { ...original,text:'',deleted:true as const }
  const first = { ...withdrawn,id:'first' }
  const request = { source:chat,enabled:true }
  await sample.host.owner.call('context.source',{...request,retention:'full'},person)
  sample.collect.mockResolvedValueOnce({ cursor:'full',events:[original,first],more:false })
  await sample.host.owner.call('context.collect',{source:chat},person)
  await sample.host.owner.call('context.source',{...request,retention:'metadata'},person)
  await sample.grant()
  sample.collect.mockResolvedValueOnce({ cursor:'confirmed',events:[original],more:false })
  await sample.sync()
  expect((await sample.host.owner.call('context.read',{...ref,sequence:3},person)).event).toEqual(original)
  sample.collect.mockResolvedValueOnce({ cursor:'retracted',events:[withdrawn],more:false })
  await sample.sync()
  sample.reopen()
  expect((await sample.host.owner.call('context.item',{source:chat,sequence:2},person)).event).toEqual(first)
  expect((await sample.host.owner.call('context.read',{...ref,sequence:4},person)).event)
    .toEqual({id:'reply',kind:'text',senderId:'writer',at:10,text:'',deleted:true})
  const db = new DatabaseSync(sample.path,{readOnly:true})
  try {
    expect(JSON.parse(String(db.prepare('SELECT data FROM past_signals WHERE seq=3').get()!.data))).toEqual(original)
  } finally { db.close() }
})

it.each([undefined,1])('applies disabled source retention to Hook pages with quota %s', async quota => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const sample = fixture(true,chat.accountId,quota)
  const threads = {dispatch:vi.fn(),isDispatching:()=>false,inspectOccurrence:vi.fn(),reconcileOccurrence:vi.fn(),readHistory:vi.fn()}
  sample.host.runner.start({threads,resource:async()=>({path:target.expectedResource.workspacePath})})
  await sample.host.owner.call('context.source',{source:chat,enabled:false,retention:'metadata'},person)
  await sample.grant()
  await sample.host.automationHooks.call('automation.hook',{target,...ref,enabled:true,
    rule:{event:'mention',thread:'shared',prompt:'Read',debounceMs:0,maxWaitMs:30000,revision:0}},person)
  const at = Date.now()
  const reply = { ...row('reply',at,'root'),parentId:'parent' }
  sample.collect.mockResolvedValueOnce({cursor:'mixed',more:false,events:[
    { ...reply,id:'removed',text:'',deleted:true },{ ...reply,automationEvent:'mention' }
  ]})
  await sample.host.runner.poll()
  sample.reopen()
  const { events } = await sample.host.owner.call('context.events',ref,person)
  const base = {kind:'text',senderId:'writer',at,text:'',truncated:false}
  expect(events).toEqual([
    {...base,id:'removed',deleted:true,sequence:1},
    ...(!quota ? [{...base,id:reply.id,retained:'metadata',sequence:2}] : [])
  ])
  const db = new DatabaseSync(sample.path,{readOnly:true})
  try {
    expect(db.prepare('SELECT cursor,issue FROM hook_watches').get()).toEqual(quota
      ? {cursor:null,issue:expect.stringMatching(/quota/i)} : {cursor:'mixed',issue:null})
    expect(db.prepare('SELECT seq FROM hook_hits').all()).toEqual(quota ? [] : [{seq:2}])
  } finally { db.close() }
  expect(threads.dispatch).not.toHaveBeenCalled()
})

it('reads a sparse topic across both archives in sent order, independent of unrelated rows and ties', () => {
  const db = archive()
  try {
    appendSignals(db,'here',owner,[row('root',10),row('second',15,'root')])
    appendSignals(db,'there',owner,[row('unrelated',16,'root')])
    appendSignals(db,'here',{ source, subscriptionId:'s' },[
      row('third',15,'root'),...Array.from({ length: 2500 }, (_,i)=>row('other'+i,20+i)),
      {...row('direct',14),parentId:'root'},row('last',5000,'root')])
    const input = { ...read,topicId:'root',limit:2 }
    const first = historyPage(db,'here',undefined,2,undefined,input)
    expect(first.events.map(e=>e.id)).toEqual(['last','third'])
    const second = historyPage(db,'here',first.next!,2,undefined,{...input,beforeAt:15,after:first.next!})
    expect(second.events.map(e=>e.id)).toEqual(['second','direct'])
    const tail = historyPage(db,'here',second.next!,2,undefined,{...input,beforeAt:14,after:second.next!})
    expect(tail.events.map(e=>e.id)).toEqual(['root'])
    expect(tail.next).toBeNull()
    expect(() => parseHumanSourceParams('context.history',input)).not.toThrow()
    expect(() => parseHumanSourceResult('context.history',{...first,source},input)).not.toThrow()
    expect(() => parseHumanSourceParams('context.history',{source,topicId:'root'})).toThrow()
    expect(() => parseHumanSourceResult('context.history',{...first,source},{...input,topicId:'wrong'})).toThrow()
  } finally { db.close() }
})

it('centers a hit on the exact current version and handles a full millisecond of ties', () => {
  const db = archive()
  try {
    appendSignals(db,'here',owner,Array.from({length:50},(_,i)=>row('m'+i,50)))
    const request = { ...read,anchor:23,limit:5 }
    const page = historyPage(db,'here',undefined,5,undefined,request)
    expect(page.events.map(e=>e.sequence)).toEqual([25,24,23,22,21])
    expect(page.next).toBe(21)
    expect(()=>historyPage(db,'there',undefined,5,undefined,request)).toThrow()
    expect(()=>parseHumanSourceParams('context.history',{...request,after:22,beforeAt:50})).toThrow()
    expect(()=>parseHumanSourceResult('context.history',{...page,source},{...request,anchor:2})).toThrow()
  } finally { db.close() }
})

it('completes display labels only on personal full records and omits them from shared reads and previews', () => {
  const db = archive()
  try {
    const original = {...row('mention',55),text:'@_user_1',mentions:['id']}
    const richer = {...original,mentionLabels:[{key:'@_user_1',name:'Private label'}]}
    appendSignals(db,'here',owner,[original])
    expect(appendSignals(db,'here',owner,[richer])).toBe(1)
    expect(historyPage(db,'here',undefined,5,undefined,read).events[0]).toMatchObject({sequence:1,mentionLabels:richer.mentionLabels})
    expect(JSON.stringify(historyPage(db,'here',0,5,{read:'full',range:{from:1,to:99}}))).not.toContain('Private label')
    appendSignals(db,'here',{source,subscriptionId:'live'},[richer])
    expect(db.prepare('SELECT data FROM signals').get()!.data).not.toContain('Private label')
  } finally {db.close()}
})

it('binds a topic import to a specific version and independent receipt, excluding regular and date requests',()=>{
  const request = {source,topic:{anchor:34},expectedRevision:'v4'}
  const saved = {source,revision:'v4',enabled:true,retention:'full',canCollectTopic:true,more:true,issue:'ordinary error',
    coverage:'partial',collectedAt:null,range:null}
  const result = {...saved,topicPage:{anchor:34,received:2,written:1,more:true}}
  expect(parseHumanSourceParams('context.collect',request)).toEqual(request)
  for (const change of [{range:{from:1,to:2}},{restartWindow:true},{expectedRevision:undefined},
    {topic:{anchor:0}},{topic:{anchor:34,threadId:'guessed'}}])
    expect(()=>parseHumanSourceParams('context.collect',{...request,...change})).toThrow()
  expect(parseHumanSourceResult('context.collect',result,request)).toEqual(result)
  for (const change of [{topicPage:{...result.topicPage,anchor:5}},{retention:'metadata'},{page:{received:1,written:1}},
    {topicPage:{...result.topicPage,written:5}}])
    expect(()=>parseHumanSourceResult('context.collect',{...result,...change},request)).toThrow()
  expect(()=>parseHumanSourceResult('context.collect',result,{source})).toThrow()
})
