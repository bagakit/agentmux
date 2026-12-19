import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { ContextSignal, UserContextChannel } from '@agentmux/core'
import { appendSignals, historyPage, signalSchema } from '../src/context/human/signals.js'
import { parseHumanSourceParams, parseHumanSourceResult } from '../../../packages/core/src/context/human-sources.js'
import { feishuMessageParts, feishuResourceType } from '../../../packages/connectors/src/human/feishu-content.js'
import { createFeishuContextChannel } from '../../../packages/connectors/src/human/feishu.js'
import { createFeishuCliContextChannel } from '../../../packages/connectors/src/human/feishu-cli.js'
import { messagePage } from '../../../packages/connectors/src/human/feishu-history.js'
import { openHistoryWindow } from '../../../packages/connectors/src/human/history.js'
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

it('restores only visible native attachments on a personal reread and keeps the original references after reopen', async () => {
  const collect = vi.fn<UserContextChannel['collect']>()
  const resource = vi.fn<NonNullable<UserContextChannel['resource']>>(async (_source,event,resourceId,current) => {
    await current()
    return Buffer.from(feishuResourceType(event,resourceId))
  })
  const sample = fixture(false,chat.accountId,undefined,[{
    adapterId:chat.adapterId,account:async()=>chat.accountId,collect,resource,messageParts:feishuMessageParts,
    capabilities:['history','range'],openWindow:openHistoryWindow
  }])
  const range = {from:1000,to:2000}
  const image = {tag:'img',image_key:'img_keep'}
  const post = {zh_cn:{content:[[image,image]],file_attachments:[{key:'file_old',name:'Report.pdf'}]},
    en_us:{content:[[{tag:'img',image_key:'img_other'}]]}}
  const card = {elements:[image,{tag:'button',text:{tag:'plain_text',content:'Read'},
    value:{tag:'img',img_key:'img_callback'}},{tag:'img',img_key:'img_second'}]}
  const decoder = messagePage(chat,openHistoryWindow(chat,null,range))
  const native = {chat_id:chat.channelId,sender:{id:'ou_writer'},create_time:String(range.from)}
  const {events} = decoder.decode({has_more:false,items:[
    {...native,message_id:'om_post',msg_type:'post',body:{content:JSON.stringify(post)}},
    {...native,message_id:'om_card',msg_type:'interactive',body:{content:JSON.stringify(card)}}
  ]})
  expect(events.map(event => event.resources)).toEqual([['img_keep','file_old'],['img_keep','img_second']])
  await sample.host.owner.call('context.source',{source:chat,enabled:true,retention:'full'},person)
  await sample.grant()
  async function backfill(cursor:string, items:ContextSignal[]) {
    collect.mockResolvedValueOnce({cursor,events:items,more:false})
    return (await sample.host.owner.call('context.collect',{source:chat,range},person)).page
  }
  expect(await backfill('partial',events.map(event => ({...event,resources:['img_keep']})))).toEqual({received:2,written:2})
  const download = (sequence:number,resourceId:string) =>
    sample.host.owner.call('context.resource',{source:chat,sequence,resourceId},person)
  const denied = {code:'CONTROL_PERMISSION_DENIED'}
  await expect(download(1,'file_old')).rejects.toMatchObject(denied)
  expect(await backfill('complete',events)).toEqual({received:2,written:2})
  sample.reopen()
  expect(await backfill('replay',events)).toEqual({received:2,written:0})
  const history = await sample.host.owner.call('context.history',{...read,source:chat,rich:'styled'},person)
  expect(history.events.map(event => event.sequence)).toEqual([2,1])
  for (const [index,event] of events.entries()) {
    const sequence = index+1
    const item = await sample.host.owner.call('context.item',{source:chat,sequence,rich:'styled'},person)
    expect(item.event).toEqual(event)
    expect(history.events.find(record => record.sequence === sequence)?.parts).toEqual(item.parts)
    expect(item.parts?.flatMap(part => 'resourceId' in part ? [part.resourceId] : []))
      .toEqual(index === 0 ? ['img_keep','img_keep','file_old'] : ['img_keep','img_second'])
  }
  expect((await sample.host.owner.call('context.events',ref,person)).events).toEqual([])
  await expect(sample.host.owner.call('context.read',{...ref,sequence:1},person)).rejects.toMatchObject(denied)
  await expect(download(1,'img_other')).rejects.toMatchObject(denied)
  await expect(download(2,'img_callback')).rejects.toMatchObject(denied)
  await expect(download(2,'file_old')).rejects.toMatchObject(denied)
  expect(resource).not.toHaveBeenCalled()
  expect(await download(1,'file_old')).toMatchObject({base64:Buffer.from('file').toString('base64')})
  expect(await download(2,'img_second')).toMatchObject({base64:Buffer.from('image').toString('base64')})
  expect(resource).toHaveBeenCalledTimes(2)
})

it.each([createFeishuContextChannel(),createFeishuCliContextChannel()])('rechecks a conflicting personal resource list from the same original with $adapterId', async channel => {
  const collect = vi.fn<UserContextChannel['collect']>()
  const resource = vi.fn<NonNullable<UserContextChannel['resource']>>(async (_source, event, key) => Buffer.from(feishuResourceType(event,key)))
  const sample = fixture(false,chat.accountId,undefined,[{
    adapterId:chat.adapterId, account:async()=>chat.accountId, collect, resource,
    messageParts:channel.messageParts!, resourceKeys:channel.resourceKeys!
  }])
  const content = JSON.stringify({i18n_elements:{
    zh_cn:[{tag:'select_img',options:[{img_key:'img_zh',value:{img_key:'img_private'}}]}],
    en_us:[{tag:'img',img_key:'img_en'}]
  }})
  const source = chat
  const record = {...row('om_pick',100), kind:'card' as const, text:content}
  const call = sample.host.owner.call.bind(sample.host.owner)
  const save = async (cursor:string, resources:string[]) => {
    collect.mockResolvedValueOnce({cursor,more:false,events:[{...record,resources}]})
    return (await call('context.collect',{source},person)).page?.written
  }
  await call('context.source',{source,enabled:true,retention:'full'},person)
  expect(await save('previous',['img_en'])).toBe(1)
  expect(await save('unverified',['img_private'])).toBe(0)
  expect(await save('verified',['img_zh'])).toBe(1)
  expect(await save('repeat',['img_zh'])).toBe(0)
  sample.reopen()
  const reopen = sample.host.owner.call.bind(sample.host.owner)
  const item = await reopen('context.item',{source,sequence:1,rich:'styled'},person)
  expect(item.event).toEqual({...record,resources:['img_zh']})
  expect(item.parts).toEqual([{kind:'image',resourceId:'img_zh'}])
  for (const resourceId of ['img_en','img_private'])
    await expect(reopen('context.resource',{source,sequence:1,resourceId},person)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
  expect(resource).not.toHaveBeenCalled()
  await expect(reopen('context.resource',{source,sequence:1,resourceId:'img_zh'},person)).resolves.toMatchObject({resourceId:'img_zh'})
  expect(resource).toHaveBeenCalledOnce()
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
