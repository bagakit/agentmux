import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { appendSignals, historyPage, signalSchema } from '../src/context/human/signals.js'
import { parseHumanSourceParams, parseHumanSourceResult } from '../../../packages/core/src/context/human-sources.js'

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
