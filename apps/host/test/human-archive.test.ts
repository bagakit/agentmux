import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { ContextSignal, UserContextChannel } from '@agentmux/core'
import { appendSignals, historyPage, signalSchema } from '../src/context/human/signals.js'
import { historyChanges } from '../src/context/human/history-changes.js'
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

it.each([false,true])('keeps native mention bindings private to the exact stored version and rollback-safe (shared=%s)', shared => {
  const db = archive()
  onTestFinished(() => db.close())
  const grant = {source,subscriptionId:'shared'}
  const original = {...row('message',10), mentions:['first','second'], mentionLabels:[{key:'token',name:'Kai'}]}
  const bind = (senderId:string) => ({...original, mentionLabels:[{key:'token',name:'Kai',senderId}]})
  const current = () => historyPage(db,'here',undefined,5,undefined,
    {...read,rich:'structured',presentation:'identified'}).events[0] as ContextSignal & { sequence:number }
  appendSignals(db,'here',shared ? grant : owner,[original])
  appendSignals(db,'here',owner,[original])
  expect(current().mentionLabels).toEqual(original.mentionLabels)
  expect(appendSignals(db,'here',owner,[bind('first')])).toBe(1)
  expect(current().mentionLabels).toEqual(bind('first').mentionLabels)
  expect(appendSignals(db,'here',owner,[bind('second')])).toBe(0)
  expect(current().mentionLabels).toEqual(bind('first').mentionLabels)
  if (!shared) appendSignals(db,'here',grant,[original])
  expect(current().mentionLabels).toEqual(bind('first').mentionLabels)
  const binding = db.prepare('SELECT seq,source,native FROM personal_mention_bindings').all()
  expect(binding).toEqual([{seq:current().sequence,source:'here',native:original.id}])
  expect(JSON.parse(String(db.prepare('SELECT hints FROM personal_signal_hints').get()?.hints)).mentionLabels).toEqual(original.mentionLabels)
  appendSignals(db,'here',owner,[{...original,text:'next version',updatedAt:30}])
  expect(current().mentionLabels).toEqual(original.mentionLabels)
  for (const entry of db.prepare('SELECT data FROM past_signals UNION ALL SELECT data FROM signals UNION ALL SELECT data FROM personal_signals').all())
    expect(JSON.parse(String(entry.data)).mentionLabels?.[0]?.senderId).toBeUndefined()
  expect(db.prepare('SELECT seq FROM personal_mention_bindings').all()).toEqual([])
  appendSignals(db,'here',owner,[{...bind('second'),updatedAt:40}])
  expect(current().mentionLabels).toEqual(bind('second').mentionLabels)
  appendSignals(db,'here',owner,[{...row('message',10),deleted:true,text:'',updatedAt:50}])
  expect(db.prepare('SELECT seq FROM personal_mention_bindings').all()).toEqual([])
  expect(current()).not.toHaveProperty('mentionLabels')
})

it('keeps the readable original if only the optional identity relation cannot be written', () => {
  const db = archive()
  onTestFinished(() => db.close())
  const label = {key:'token',name:'Kai'}
  const original = {...row('message',10),mentions:['peer'],mentionLabels:[{...label,senderId:'peer'}]}
  db.exec("CREATE TEMP TRIGGER unavailable BEFORE INSERT ON personal_mention_bindings BEGIN SELECT RAISE(ABORT,'full'); END; BEGIN")
  expect(appendSignals(db,'here',owner,[original])).toBe(1)
  db.exec('COMMIT')
  const page = historyPage(db,'here',undefined,5,undefined,{...read,rich:'structured',presentation:'identified'})
  expect(page.events[0]).toMatchObject({text:original.text,mentions:['peer'],mentionLabels:[label]})
  expect(db.prepare('SELECT seq FROM personal_mention_bindings').all()).toEqual([])
})

it('bounds versioned history changes across writers, edits, late inserts and withdrawal, forgetting proofs on reopen', async () => {
  const sample = fixture()
  await sample.host.owner.call('context.source',{source:chat,enabled:true,retention:'full'},person)
  await sample.grant()
  const history = (checkpoint:true|string) => sample.host.owner.call('context.history',{...read,source:chat,checkpoint},person)
  async function collect(cursor:string, events:ContextSignal[], shared=false) {
    sample.collect.mockResolvedValueOnce({cursor,events,more:false})
    if (shared) await sample.sync()
    else await sample.host.owner.call('context.collect',{source:chat},person)
  }
  const original = row('A',25)
  await collect('first',[original,row('B',40)])
  const before = await history(true)
  expect(before.checkpoint).toMatch(/^[a-f0-9]{64}$/)
  expect(await history(before.checkpoint!)).toMatchObject({changed:null})
  await collect('append',[row('C',70)])
  const appended = await history(before.checkpoint!)
  expect(appended.changed).toEqual({from:70,to:70})
  await collect('edit',[{...original,text:'changed',updatedAt:80}],true)
  const edited = await history(appended.checkpoint!)
  expect(edited.changed).toEqual({from:25,to:25})
  expect(edited.events.find(r=>r.id==='A')?.text).toBe('changed')
  await collect('late',[row('late',10),{...original,text:'',deleted:true,updatedAt:90}])
  const removed = await history(edited.checkpoint!)
  expect(removed.changed).toEqual({from:10,to:25})
  expect(removed.events.find(r=>r.id==='A')?.deleted).toBe(true)
  expect((await history(before.checkpoint!)).changed).toEqual({from:10,to:70})
  sample.reopen()
  const fresh = await history(removed.checkpoint!)
  expect(fresh.checkpoint).toBeTruthy()
  expect(fresh.changed).toBeUndefined()
  expect(fresh.events).toEqual(removed.events)
})

it('records in-place changes transactionally and discards incomplete or unrelated history proofs', () => {
  const db = archive()
  try {
    db.exec(`ALTER TABLE personal_sources ADD COLUMN generation INTEGER DEFAULT 1;
      ALTER TABLE personal_sources ADD COLUMN enabled INTEGER DEFAULT 1;
      INSERT INTO personal_sources(source,retention) VALUES('here','full'),('there','full');
      CREATE TABLE personal_reactions(seq INTEGER PRIMARY KEY,source TEXT,data TEXT);
      CREATE TABLE personal_signatures(account TEXT,sender TEXT,name TEXT,sent INTEGER);`)
    appendSignals(db,'here',owner,[row('first',10)])
    const check = (checkpoint:string|true, key='here') => historyChanges(db,key,{...read,checkpoint})!
    const initial = check(true).checkpoint
    appendSignals(db,'there',owner,[row('elsewhere',9)])
    expect(check(initial).changed).toBeNull()
    expect(check(initial,'there').changed).toBeUndefined()
    db.exec("BEGIN; INSERT INTO personal_reactions VALUES(1,'here','[]'); ROLLBACK")
    db.exec("INSERT INTO personal_reactions VALUES(1,'here',NULL); DELETE FROM personal_reactions")
    expect(check(initial).changed).toBeNull()
    db.exec("INSERT INTO personal_reactions VALUES(1,'here','[]')")
    expect(check(initial).changed).toEqual({from:10,to:10})
    const bindings = check(true).checkpoint
    db.exec("INSERT INTO personal_mention_bindings VALUES(1,'here','first','[]')")
    expect(check(bindings).changed).toEqual({from:10,to:10})
    const profile = check(true).checkpoint
    db.prepare('INSERT INTO personal_signatures VALUES (?,?,?,?)').run(JSON.stringify(['synthetic','me']),'writer','Alias',90)
    expect(check(profile).changed).toBeUndefined()
    const policy = check(true).checkpoint
    db.exec("UPDATE personal_sources SET enabled=0 WHERE source='here'")
    expect(check(policy).changed).toBeUndefined()
    const before = check(true).checkpoint
    appendSignals(db,'here',owner,Array.from({length:257},(_,i)=>row('late-'+i,30+i)))
    expect(check(before).changed).toBeUndefined()
    expect(check(check(true).checkpoint).changed).toBeNull()

    // A previous optional schema, an unreadable row and a table dropped by
    // migration must not let a diagnostic trigger abort application writes.
    db.exec('CREATE TABLE personal_message_details(legacy TEXT)')
    const legacy = check(true).checkpoint
    db.exec("INSERT INTO personal_message_details VALUES('saved')")
    expect(check(legacy).changed).toBeUndefined()
    db.exec(`ALTER TABLE personal_message_details RENAME TO old_details;
      CREATE TABLE personal_message_details(seq INTEGER PRIMARY KEY,data TEXT)`)
    const migrated = check(true).checkpoint
    db.exec("INSERT INTO personal_message_details VALUES(1,'[]')")
    expect(check(migrated).changed).toEqual({from:10,to:10})
    const moved = check(true).checkpoint
    db.exec("UPDATE personal_signals SET data=json_set(data,'$.at',30) WHERE seq=1")
    expect(check(moved).changed).toEqual({from:10,to:30})
    const priorSource = check(true).checkpoint
    const otherSource = check(true,'there').checkpoint
    db.exec("UPDATE personal_signals SET source='there',seq=1001 WHERE seq=1")
    expect(check(priorSource).changed).toEqual({from:30,to:30})
    expect(check(otherSource,'there').changed).toEqual({from:30,to:30})
    const broken = check(true).checkpoint
    db.exec("INSERT INTO signals VALUES(999,'here','corrupt','not json')")
    expect(check(broken).changed).toBeUndefined()
    db.exec("DROP TABLE signals; DELETE FROM personal_reactions")
    expect(db.prepare('SELECT count(*) AS remaining FROM personal_reactions').get()?.remaining).toBe(0)
  } finally { db.close() }
})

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

it('archives observed edits once across restarts and exposes only the current message in the chat', async () => {
  const sample = fixture()
  const original = row('report',10)
  const change = (updatedAt: number, text: string) => ({ ...original, updatedAt, text })
  await sample.host.owner.call('context.source',{source:chat,enabled:true,retention:'full'},person)
  async function collect(cursor:string,...events:ContextSignal[]) {
    sample.collect.mockResolvedValueOnce({cursor,events,more:false})
    await sample.host.owner.call('context.collect',{source:chat},person)
  }
  await collect('first',original,change(20,'second'))
  sample.reopen()
  await collect('replay',change(20,'second'),change(40,'last'),change(30,'late'))
  sample.reopen()
  const page = await sample.host.owner.call('context.history',{...read,source:chat},person)
  expect(page.events.map(({sequence,text}) => [sequence,text])).toEqual([[3,'last']])
  const db = new DatabaseSync(sample.path,{readOnly:true})
  try {
    const past = db.prepare('SELECT seq,data FROM past_signals ORDER BY seq').all()
    expect(past.map(record => [record.seq,JSON.parse(String(record.data))])).toEqual([
      [1,original],[2,change(20,'second')]
    ])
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

it('continues a located chat towards newer messages across time ties without changing the older cursor', () => {
  const db = archive()
  try {
    appendSignals(db,'here',owner,[row('latest',55),row('older',42),row('hit',50),row('third',50)])
    appendSignals(db,'there',owner,[row('another chat',51)])
    appendSignals(db,'here',{ source,subscriptionId:'shared' },[row('fourth',50),row('after',54)])
    const request = {...read,anchor:3,limit:2,newer:true} as const
    const first = historyPage(db,'here',undefined,2,undefined,request)
    expect(first).toMatchObject({next:3,newer:{at:50,sequence:4}})
    expect(first.events.map(e=>e.id)).toEqual(['third','hit'])
    const second = historyPage(db,'here',undefined,2,undefined,{...request,newer:first.newer!})
    expect(second.events.map(e=>e.id)).toEqual(['after','fourth'])
    expect(second).toMatchObject({next:null,newer:{at:54,sequence:7}})
    const last = historyPage(db,'here',undefined,2,undefined,{...request,newer:second.newer!})
    expect(last.events.map(e=>e.id)).toEqual(['latest'])
    expect(last).toMatchObject({next:null,newer:null})
    expect(historyPage(db,'here',3,2,undefined,{...read,after:3,beforeAt:50}).events.map(e=>e.id)).toEqual(['older'])
    expect(historyPage(db,'here',undefined,1,undefined,{...request,limit:1})).toMatchObject({newer:{at:50,sequence:3}})
    expect(historyPage(db,'here',undefined,2,undefined,{...read,anchor:3})).not.toHaveProperty('newer')
    expect(()=>historyPage(db,'here',undefined,2,undefined,{...request,newer:{at:42,sequence:2}})).toThrow()
    expect(()=>historyPage(db,'there',undefined,2,undefined,{...request,newer:first.newer!})).toThrow()
  } finally { db.close() }
})

it('decodes only one newer page far inside a dense sent-time tie', () => {
  const db = archive()
  try {
    const insert = db.prepare('INSERT INTO personal_signals VALUES (?,?,?,?)')
    for (let i=1; i<=30000; i++) {
      const id = 'position-' + i
      insert.run(i,i%3 ? 'here' : 'there',id,JSON.stringify(row(id,50)))
    }
    const parse = JSON.parse
    let decoded = 0
    const spy = vi.spyOn(JSON,'parse').mockImplementation((value:string) => {
      if (value.includes('position-')) decoded++
      return parse(value)
    })
    try {
      const page = historyPage(db,'here',undefined,20,undefined,{...read,anchor:1,newer:{at:50,sequence:21001}})
      expect(page.newer).toEqual({at:50,sequence:21031})
      expect(page.events.at(-1)?.sequence).toBe(21002)
      expect(decoded).toBe(20)
    } finally { spy.mockRestore() }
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

const label = { key: 'token', name: 'Private contact' }
const plain = { ...row('entry', 40), text: 'hello token' }
const labeled: ContextSignal = { ...plain, mentions: ['contact'], mentionLabels: [label], senderName: 'Private author' }

it.each([true,false])('keeps a same-version personal projection through a shared observation (shared first %s)', async sharedFirst => {
  const collect = vi.fn<UserContextChannel['collect']>()
  const sample = fixture(false,chat.accountId,undefined,[{
    adapterId:chat.adapterId, account:async()=>chat.accountId, collect, structuredParts:true,
    messageParts(event) {
      const name = event.mentionLabels?.[0]?.name
      if (name) return [{kind:'text',text:'@'+name,style:{role:'mention'}}]
    }
  }])
  await sample.host.owner.call('context.source',{source:chat,enabled:true,retention:'full'},person)
  await sample.grant()
  async function personal() {
    collect.mockResolvedValueOnce({cursor:'local',events:[labeled],more:false})
    return sample.host.owner.call('context.collect',{source:chat},person)
  }
  async function shared() {
    collect.mockResolvedValueOnce({cursor:'live',events:[plain],more:false})
    await sample.sync()
  }
  const old = { ...row('older',30),text:'hello' }
  collect.mockResolvedValueOnce({cursor:'initial',events:[old],more:false})
  await sample.sync()
  if (sharedFirst) {
    await shared()
    const input = {sources:[chat],text:'hello',limit:1}
    const page = await sample.host.owner.call('context.search',input,person)
    expect(page.next).toBeTruthy()
    expect((await personal()).page?.written).toBe(1)
    await expect(sample.host.owner.call('context.search',{...input,cursor:page.next!},person))
      .rejects.toMatchObject({code:'INVALID_CONTROL_REQUEST'})
    const original = page.items[0]!
    await expect(sample.host.owner.call('context.item',{...original.ref,expectedVersion:original.version},person))
      .rejects.toMatchObject({code:'INVALID_CONTROL_REQUEST'})
  } else {
    expect((await personal()).page?.written).toBe(1)
    await shared()
  }
  sample.reopen()
  const mux = sample.host.owner
  const request = {source:chat,rich:'structured'} as const
  const sequence = sharedFirst ? 2 : 3
  const parts = [{kind:'text',text:'@Private contact',style:{role:'mention'}}]
  const history = await mux.call('context.history',{ ...read,...request },person)
  expect(history.events[0]).toMatchObject({ sequence,parts,senderName:labeled.senderName })
  expect(history.events[0]).not.toHaveProperty('mentionLabels')
  expect(history.people).toContainEqual(expect.objectContaining({senderId:'writer',name:labeled.senderName}))
  const directory = await mux.call('context.sources',{...request,previews:true},person)
  expect(directory.sources[0]?.latest).toMatchObject({sequence,text:'@Private contact'})
  const found = await mux.call('context.search',{sources:[chat],text:'Private contact'},person)
  expect(found.items).toMatchObject([{ ref:{sequence},field:'body' }])
  const item = await mux.call('context.item',{...request,sequence,expectedVersion:found.items[0]!.version},person)
  expect(item.parts).toEqual(parts)
  expect(item.event).not.toHaveProperty('mentionLabels')
  expect((await personal()).page?.written).toBe(0)
  for (const result of [
    await mux.call('context.read',{...ref,sequence},person),
    await mux.call('context.events',ref,person)
  ]) expect(JSON.stringify(result)).not.toMatch(/Private|mentionLabels/u)
})

it('does not borrow author names, native types or mention labels from stale or conflicting originals', () => {
  const db = archive()
  try {
    const shared = {source,subscriptionId:'live'}
    const current = () => historyPage(db,'here',undefined,5,undefined,read).events[0]!
    const original = { ...plain,kind:'other' as const,updatedAt:50 }
    const richer = { ...labeled,...original,nativeType:'rich-note' }
    appendSignals(db,'here',shared,[original])
    for (const change of [{text:'different'},{at:41},{senderId:'other'},{updatedAt:49},{kind:'post' as const}])
      expect(appendSignals(db,'here',owner,[{...richer,...change}])).toBe(0)
    expect(appendSignals(db,'here',{...owner,retention:'metadata'},[richer])).toBe(0)
    expect(current()).not.toHaveProperty('mentionLabels')
    expect(appendSignals(db,'here',owner,[richer])).toBe(1)
    expect(current()).toMatchObject({sequence:1,mentionLabels:[label],senderName:labeled.senderName,nativeType:'rich-note'})
    expect(appendSignals(db,'here',owner,[{...richer,senderName:'other',mentionLabels:[{...label,name:'other'}]}])).toBe(0)
    expect(current()).toMatchObject({mentionLabels:[label]})
    const sharedPreview = historyPage(db,'here',0,5,{read:'full',range:{from:1,to:100}})
    expect(JSON.stringify(sharedPreview)).not.toMatch(/Private|rich-note/u)
    appendSignals(db,'here',shared,[{...original,updatedAt:51}])
    expect(current()).toMatchObject({sequence:2,text:plain.text})
    expect(JSON.stringify(current())).not.toMatch(/Private|rich-note/u)
    expect(appendSignals(db,'here',owner,[richer])).toBe(0)
    expect(appendSignals(db,'here',owner,[{...richer,updatedAt:51}])).toBe(1)
    appendSignals(db,'here',shared,[{...original,text:'',deleted:true,updatedAt:52}])
    expect(current().deleted).toBe(true)
    expect(JSON.stringify(current())).not.toMatch(/Private|rich-note/u)
    expect(db.prepare('SELECT count(*) AS n FROM personal_signal_hints').get()?.n).toBe(0)
  } finally { db.close() }
})

it('keeps short mention text projectable after the personal history body budget is exhausted', async () => {
  const collect = vi.fn<UserContextChannel['collect']>()
  const sample = fixture(false, chat.accountId, undefined, [{
    adapterId:chat.adapterId, account:async()=>chat.accountId, collect, structuredParts:true,
    messageParts(event) { if (event.mentionLabels) return [{kind:'text',text:'@Private contact'}] }
  }])
  const mux = sample.host.owner
  await mux.call('context.source',{source:chat,enabled:true,retention:'full'},person)
  const large = Array.from({length:9},(_,i)=>({...row(String(i),50+i),text:'a'.repeat(60_000)}))
  collect.mockResolvedValueOnce({cursor:'one',events:[labeled,...large],more:false})
  await mux.call('context.collect',{source:chat},person)
  const page = await mux.call('context.history',{...read,source:chat,rich:'structured'},person)
  expect(page.events[8]).toMatchObject({truncated:true})
  expect(page.events[9]).toMatchObject({id:plain.id,truncated:false,parts:[{kind:'text',text:'@Private contact'}]})
  expect(page.events[9]).not.toHaveProperty('mentionLabels')
})

it.each([owner,{source,subscriptionId:'live'}])('never labels a contradictory native mention list', writer => {
  const db = archive()
  try {
    appendSignals(db,'here',writer,[{...plain,mentions:['different']}])
    const { senderName: _, ...hint } = labeled
    expect(appendSignals(db,'here',owner,[hint])).toBe(0)
    const page = historyPage(db,'here',undefined,5,undefined,read)
    expect(page.events[0]).toMatchObject({mentions:['different']})
    expect(page.events[0]).not.toHaveProperty('mentionLabels')
  } finally { db.close() }
})

it.each([false,true])('extends only an exact subset of personal mention labels on the original revision (shared %s)', shared => {
  const db = archive()
  try {
    const live = {source,subscriptionId:'live'}
    const prior = {...labeled,mentions:['contact','other'],updatedAt:50}
    const extra = {key:'contact',name:'Private contact'}
    const richer = {...prior,mentionLabels:[extra,label]}
    const current = () => historyPage(db,'here',undefined,5,undefined,read).events[0]!
    appendSignals(db,'here',owner,[prior])
    if (shared) {
      const {senderName:_,mentionLabels:__,...publicItem} = prior
      appendSignals(db,'here',live,[publicItem])
      expect(appendSignals(db,'here',live,[richer])).toBe(0)
    }
    const sequence = shared ? 2 : 1
    expect(current()).toMatchObject({sequence,mentionLabels:[label]})
    for (const change of [{mentions:['other','contact']},{updatedAt:49},{text:'changed'},
      {mentionLabels:[{...label,name:'Changed'},extra]},{mentionLabels:[{key:'unrelated',name:'Other'},extra]}])
      expect(appendSignals(db,'here',owner,[{...richer,...change}])).toBe(0)
    expect(appendSignals(db,'here',{...owner,retention:'metadata'},[richer])).toBe(0)
    expect(current()).toMatchObject({sequence,mentionLabels:[label]})
    expect(appendSignals(db,'here',owner,[richer])).toBe(1)
    expect(current()).toMatchObject({sequence,mentionLabels:[extra,label]})
    expect(appendSignals(db,'here',owner,[prior,richer])).toBe(0)
    expect(current()).toMatchObject({sequence,mentionLabels:[extra,label]})
    const preview = historyPage(db,'here',0,5,{read:'full',range:{from:1,to:99}})
    expect(JSON.stringify(preview)).not.toMatch(/Private contact|mentionLabels/u)
    if (shared) expect(db.prepare('SELECT data FROM signals').get()!.data).not.toMatch(/Private|mentionLabels/u)
  } finally { db.close() }
})

it('keeps the saved label and author when combining two valid personal observations would exceed the record limit', () => {
  const db = archive()
  try {
    const prior = {...labeled,senderName:'A'.repeat(256),mentions:Array.from({length:31},(_,i)=>String(i).padEnd(4096,'x')),text:''}
    prior.text = 'x'.repeat(131000 - JSON.stringify(prior).length)
    const {senderName:_, ...partial} = prior
    const richer = {...partial,mentionLabels:[label,{key:'contact',name:'B'.repeat(200)}]}
    expect(JSON.stringify(richer).length).toBeLessThan(131072)
    expect(JSON.stringify({...prior,...richer}).length).toBeGreaterThan(131072)
    appendSignals(db,'here',owner,[prior])
    expect(appendSignals(db,'here',owner,[richer])).toBe(0)
    const row = db.prepare('SELECT data FROM personal_signals').get()!
    expect(JSON.parse(String(row.data))).toEqual(prior)
  } finally { db.close() }
})
