import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { afterEach, expect, test, vi } from 'vitest'
import type { ContextSignal, ContextSource, UserContextChannel } from '@agentmux/core'
import { messagePage } from '../../../packages/connectors/src/human/feishu-history.js'
import { openHistoryWindow } from '../../../packages/connectors/src/human/history.js'
import { parseAround, parseAroundResult, parseQuery, parseQueryResult } from '../../../packages/core/src/context/query.js'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { ContextMux } from '../src/context/amux/index.js'
import { around, query } from '../src/context/human/query.js'
import { historyPage } from '../src/context/human/signals.js'
import { sourceKey } from '../src/context/human/sources.js'
import { ContextStore } from '../src/context/store.js'

const one = { adapterId:'archive', accountId:'local', channelId:'one' }
const two = { ...one, accountId:'another' }
const other = { ...one, channelId:'other' }
const sources = [one,two]
const person = { assertCurrent:async () => {} }
const agent = { ...person, agent:{ hostId:'local',agentSessionId:'worker' } }
const target = { spaceId:'mote', zoneId:'home', expectedResource:{ hostId:'local',workspaceId:'homes',workspacePath:'/home' } }
const grant = { userId:'local' as const,source:one,target,subscriptionId:'shared' }
const message = (id:string, extra:Partial<ContextSignal> = {}): ContextSignal =>
  ({ id,senderId:'author',kind:'text',at:10,text:'original '+id,...extra })
const dispose: Array<() => unknown> = []
afterEach(async () => { for (const close of dispose.splice(0).reverse()) await close() })

async function fixture(channel:Pick<UserContextChannel,'nativeAccount'> = {}) {
  const root = mkdtempSync(join(tmpdir(),'query-')), path = join(root,'archive.sqlite')
  dispose.push(() => rmSync(root,{ recursive:true,force:true }))
  const collect = vi.fn<UserContextChannel['collect']>()
  const open = () => new ContextMux({ path, channels:[{ adapterId:one.adapterId,account:async () => one.accountId,collect,...channel }],
    profile:async () => undefined, authorize:async () => target.spaceId })
  let owner = open()
  dispose.push(() => owner.close())
  for (const source of sources) await owner.call('context.source',{ source,enabled:true,retention:'full' },person)
  let cursor = 0
  const page = (source: ContextSource, events: ContextSignal[], more = false) => {
    collect.mockResolvedValueOnce({ events,more,cursor:'private-'+ ++cursor })
    return owner.call('context.collect',{ source },person)
  }
  return { root,path,collect,page,get owner() { return owner },restart() { owner.close(); owner = open() } }
}

test.each(['live','dated'] as const)('keeps reply links out of metadata-only withdrawals under a full %s grant', async mode => {
  const sample = await fixture()
  const range = { from:1000,to:2000 }
  const scope = { read:'full' as const,...(mode === 'dated' && { range }) }
  const request = { subscriptionId:grant.subscriptionId }
  await sample.owner.call('context.source',{ source:one,enabled:true,retention:'metadata' },person)
  await sample.owner.call('context.subscribe',{ ...grant,scope },person)
  const decoder = messagePage(one,openHistoryWindow(one,null,range))
  const row = { message_id:'om_reply',chat_id:one.channelId,create_time:String(range.from),sender:{ id:'ou_writer' },
    msg_type:'text',parent_id:'om_parent',root_id:'om_root',body:{ content:JSON.stringify({ text:'reply' }) } }
  async function collect(deleted:boolean) {
    const { events } = decoder.decode({ items:[{ ...row,deleted,...(deleted && { update_time:'2001' }) }],has_more:false })
    expect(events).toMatchObject([{ parentId:row.parent_id,threadId:row.root_id }])
    if (mode === 'dated') return sample.page(one,events)
    sample.collect.mockResolvedValueOnce({ events,more:false,cursor:deleted ? 'withdrawn' : 'original' })
    return sample.owner.call('context.sync',request,person)
  }
  await collect(false)
  const first = await sample.owner.call('context.events',request,agent)
  expect(first.events).toMatchObject([{ id:row.message_id,retained:'metadata',text:'' }])
  expect(first.events[0]).not.toHaveProperty('parentId')
  expect(first.events[0]).not.toHaveProperty('threadId')
  await collect(true)
  sample.restart()
  const page = await sample.owner.call('context.events',request,agent)
  expect(page.events).toHaveLength(1)
  const { sequence } = page.events[0]!
  const detail = await sample.owner.call('context.read',{ ...request,sequence },agent)
  const database = new DatabaseSync(sample.path,{ readOnly:true })
  dispose.push(() => database.close())
  const table = mode === 'dated' ? 'personal_signals' : 'signals'
  const stored = database.prepare(`SELECT data FROM ${table} WHERE source=? AND seq=?`).get(sourceKey(one),sequence)
  for (const record of [JSON.parse(String(stored!.data)),page.events[0],detail.event]) {
    expect(record).toMatchObject({ id:row.message_id,at:range.from,senderId:row.sender.id,updatedAt:2001,deleted:true,text:'' })
    expect.soft(record).not.toHaveProperty('parentId')
    expect.soft(record).not.toHaveProperty('threadId')
  }
})

async function startCli({ root,owner }:{ root:string; owner:ContextMux }) {
  const server = new AgentMuxControlServer({ socketPath:join(root,'cli.sock'),coreClients:() => [],userContext:owner })
  await server.start()
  dispose.push(() => server.stop())
  return async (name:string,input:unknown) => {
    const result = await runCompiledObjectCli(['--endpoint','unix:'+server.path,'context',name,'--input','-'],
      objectCliEnvironment(root),JSON.stringify(input),30000)
    expect(result.code,result.stdout+result.stderr).toBe(0)
    expect(result.stdout).not.toContain('private-')
    return JSON.parse(result.stdout).result
  }
}

test('compiled query and around preserve the original reference across the local RPC and leave review untouched', async () => {
  const sample = await fixture()
  await sample.page(one,[message('same'),message('neighbor')])
  await sample.page(two,[message('same',{ at:4 })],true)
  await sample.owner.call('context.subscribe',grant,person)
  sample.collect.mockResolvedValueOnce({ events:[message('shared')],more:false,cursor:'private-sync' })
  await sample.owner.call('context.sync',{ subscriptionId:grant.subscriptionId },person)
  const cli = await startCli(sample)
  const request = { sources,after:1 }
  const page = parseQueryResult(await cli('query',request),request)
  expect(page.sources).toMatchObject([{ source:one,coverage:'unknown' },{ source:two,coverage:'partial',more:true }])
  expect(page.items.map(item => item.ref)).toEqual([{ source:one,sequence:2 },{ source:two,sequence:3 },{ source:one,sequence:4 }])
  expect(page).toMatchObject({ through:4,more:false })
  const ref = page.items[0]!.ref
  const neighbors = parseAroundResult(await cli('around',{ ref }),{ ref })
  expect(neighbors.items.map(item => item.event.id)).toEqual(['same','neighbor','shared'])
  expect((await sample.owner.call('context.item',ref,person)).event).toEqual(message('neighbor'))
  expect((await sample.owner.call('context.events',{ subscriptionId:grant.subscriptionId },agent)).subscription)
    .toMatchObject({ reviewed:0,pending:true })
  expect(sample.collect).toHaveBeenCalledTimes(3)
},60000)

const nativeAccount = () => ({ namespace:'archive',accountId:'member' })

test('collapses equal replies across CLI pages only after completing the earlier original in place', async () => {
  const sample = await fixture({ nativeAccount })
  const complete = message('reply',{ parentId:'parent',threadId:'topic' })
  const references = [{ source:one,sequence:1 },{ source:two,sequence:2 }]
  await sample.page(one,[message('reply',{ threadId:'topic' })])
  await sample.page(two,[complete])
  const partial = await sample.owner.call('context.query',{ sources },person)
  expect(partial.items.map(item => item.ref)).toEqual(references)
  await sample.page(one,[complete])
  sample.restart()
  for (const ref of references) {
    const original = await sample.owner.call('context.item',ref,person)
    expect(original.event).toStrictEqual(complete)
  }
  const cli = await startCli(sample)
  for (const selected of [sources,[two,one]]) {
    const request = { sources:selected,limit:1,parentId:'parent' }
    const first = parseQueryResult(await cli('query',request),request)
    expect(first).toMatchObject({ items:[{ ref:references[0] }],through:1,more:true })
    const next = { ...request,after:first.through }
    expect(parseQueryResult(await cli('query',next),next)).toMatchObject({ items:[],copies:1,through:2,more:false })
  }
  const single = await sample.owner.call('context.query',{ sources:[two] },person)
  expect(single.items.map(item => item.ref)).toEqual([references[1]])
})

test('keeps different revisions, resource order and unpreviewed text apart even under metadata projection', async () => {
  const sample = await fixture({ nativeAccount })
  const prefix = 'x'.repeat(240)
  await sample.page(one,[message('version',{ updatedAt:11 }),message('files',{ resources:['first','last'] }),
    message('body',{ text:prefix+'first' })])
  await sample.page(two,[message('version',{ updatedAt:12 }),message('files',{ resources:['last','first'] }),
    message('body',{ text:prefix+'last' })])
  const page = await sample.owner.call('context.query',{ sources,read:'metadata' },person)
  expect(page.items.map(item => item.ref.sequence)).toEqual([1,2,3,4,5,6])
  expect(page.copies).toBeUndefined()
})

test('exact references, original half-open time and arrival sequence survive edits, withdrawal and reopen', async () => {
  const f = await fixture()
  const links = { mentions:['target'],parentId:'parent',threadId:'topic' }
  const filter = { sources,range:{ from:5,to:11 },mention:'target',parentId:'parent',threadId:'topic',read:'full' as const }
  await f.page(one,[message('literal',{ ...links,mentions:[],text:'@target' }),
    message('wrong-parent',{ ...links,parentId:'other' }),message('wrong-topic',{ ...links,threadId:'other' }),
    message('upper',{ ...links,at:11 }),message('first',{ ...links,text:'x'.repeat(300) })])
  await f.page(two,[message('late',{ ...links,at:5 }),message('earlier',{ ...links,at:4 })])
  const first = await f.owner.call('context.query',{ ...filter,limit:1 },person)
  expect(first).toMatchObject({ items:[{ event:{ id:'first',text:'x'.repeat(240) },truncated:true }],through:5,more:true })
  const ref = first.items[0]!.ref
  expect((await f.owner.call('context.item',ref,person)).event.text).toHaveLength(300)
  f.restart()
  const second = await f.owner.call('context.query',{ ...filter,after:first.through },person)
  expect(second).toMatchObject({ items:[{ event:{ id:'late' } }],through:7,more:false })
  await f.page(one,[message('first',{ ...links,at:25,updatedAt:30,text:'edited' })])
  await expect(f.owner.call('context.around',{ ref },person)).rejects.toMatchObject({ code:'INVALID_CONTROL_REQUEST' })
  const edit = await f.owner.call('context.query',{ ...filter,after:second.through },person)
  expect(edit).toMatchObject({ items:[{ ref:{ source:one,sequence:8 },event:{ at:10,text:'edited' } }],through:8 })
  await f.page(one,[message('first',{ deleted:true,text:'',updatedAt:31 })])
  expect(await f.owner.call('context.query',{ sources,after:8 },person)).toMatchObject({
    items:[{ event:{ id:'first',deleted:true,text:'' } }],more:false,through:9 })
  expect(await f.owner.call('context.query',{ ...filter,after:8 },person)).toMatchObject({ items:[],more:false,through:9 })
  expect(await f.owner.call('context.query',{ sources,after:9 },person)).toMatchObject({ items:[],through:9,more:false })
})

test('the local reader rejects agents and unconfigured sources and validates projections and page receipts', async () => {
  const f = await fixture()
  await f.page(one,[message('ref',{ mentions:['target'],resources:['file'],parentId:'parent' }),
    message('plain',{ text:'x'.repeat(250) }),message('media',{ kind:'card' })])
  const ref = { source:one,sequence:2 }
  await expect(f.owner.call('context.query',{ sources },agent)).rejects.toMatchObject({ code:'CONTROL_PERMISSION_DENIED' })
  await expect(f.owner.call('context.around',{ ref },agent)).rejects.toMatchObject({ code:'CONTROL_PERMISSION_DENIED' })
  await expect(f.owner.call('context.query',{ sources:[one,other] },person)).rejects.toThrow()
  await expect(f.owner.call('context.around',{ ref:{ source:two,sequence:2 } },person)).rejects.toThrow()
  const page = await f.owner.call('context.query',{ sources },person)
  expect(page.items.map(row => row.event.text)).toEqual(['','x'.repeat(240),''])
  expect(page.items[0]!.event).toEqual({ id:'ref',senderId:'author',kind:'text',at:10,text:'' })
  const metadata = await f.owner.call('context.query',{ sources,read:'metadata' },person)
  expect(metadata.items.every(row => !row.event.text && !row.truncated)).toBe(true)
  const limited = await f.owner.call('context.around',{ ref,before:0,after:0 },person)
  expect(limited).toMatchObject({ items:[{ ref }],moreBefore:true,moreAfter:true })
  for (const input of [{ sources:[] },{ sources:[one,{ channelId:'one',adapterId:'archive',accountId:'local' }] },
    { sources:Array.from({ length:9 },(_,i) => ({ ...one,channelId:String(i) })) },
    { sources,after:-1 },{ sources,limit:21 },{ sources,read:'raw' },{ sources,mention:'' },{ sources,cursor:'raw' }])
    expect(() => parseQuery(input)).toThrow()
  for (const input of [{ ref,before:6 },{ ref,after:-1 },{ ref:{ ...ref,sequence:0 } },{ ref,read:'full' }])
    expect(() => parseAround(input)).toThrow()
  for (const override of [{ sources:page.sources.slice().reverse() },{ items:page.items.slice().reverse() },
    { through:1 },{ through:4 },{ items:[{ ref:{ source:other,sequence:3 },event:message('bad'),truncated:false }] },
    { items:[{ ref:{ source:one,sequence:3 },event:message('bad',{ mentions:['private'] }),truncated:false }] }])
    expect(() => parseQueryResult({ ...page,...override },{ sources })).toThrow()
  expect(() => parseQueryResult(page,{ sources,read:'metadata' })).toThrow()
  expect(() => parseQueryResult({ ...page,items:[],more:true,through:0 },{ sources,mention:'missing' })).toThrow()
  expect(() => parseAroundResult(limited,{ ref })).toThrow()
  expect(() => parseAroundResult({ ...limited,items:[] },{ ref })).toThrow()
})

test('shared neighbors stay in the live index and within the requested field scope', async () => {
  const f = await fixture()
  await f.owner.call('context.subscribe',grant,person)
  const sync = async (events:ContextSignal[]) => {
    f.collect.mockResolvedValueOnce({ events,more:false,cursor:'sync-'+events[0]!.id })
    await f.owner.call('context.sync',{ subscriptionId:grant.subscriptionId },person)
  }
  await sync([message('first'),message('center',{ mentions:['hidden'] })])
  await f.page(one,[message('personal')])
  await sync([message('last')])
  const db = new DatabaseSync(f.path,{ readOnly:true })
  dispose.push(() => db.close())
  const ref = { source:one,sequence:2 }
  const input = { ref,before:1,after:1 }
  const shared = around(db,input,{ read:'summary' })
  expect(parseAroundResult(shared,input,'summary').items.map(row => row.event.text))
    .toEqual(['original first','','original last'])
  expect(JSON.stringify(shared)).not.toContain('hidden')
  expect(() => parseAroundResult(shared,input,'metadata')).toThrow()
  const only = around(db,{ ref },{ read:'metadata' })
  expect(parseAroundResult(only,{ ref },'metadata')).toMatchObject({
    items:[{ ref,event:{ id:'center',text:'' } }],moreBefore:true,moreAfter:true })
  expect(() => around(db,{ ref:{ source:one,sequence:3 } },{ read:'full' })).toThrow()
  const local = await f.owner.call('context.around',input,person)
  expect(local.items.map(row => row.event.id)).toEqual(['first','center','personal'])
  expect(() => parseAroundResult(local,input,'summary')).toThrow()
})

function observedArchive(observe:(source:string,sequence:number) => void) {
  const root = mkdtempSync(join(tmpdir(),'cost-')), path = join(root,'context.sqlite')
  dispose.push(() => rmSync(root,{ recursive:true,force:true }))
  const store = new ContextStore(path)
  dispose.push(() => store.close())
  for (const source of [...sources,other]) store.sources.configure({ source,enabled:true,retention:'full' })
  const db = new DatabaseSync(path)
  dispose.push(() => db.close())
  // Count actual payloads fetched by SQLite, including lookahead in a merge. The
  // temporary views keep the product's source and sequence columns indexed.
  db.function('observe',(source,sequence,data) => {
    observe(String(source),Number(sequence))
    return data
  })
  for (const table of ['signals','personal_signals']) db.exec(`CREATE TEMP VIEW ${table} AS
    SELECT seq,source,native,observe(source,seq,data) AS data FROM main.${table}`)
  const insert = db.prepare('INSERT INTO main.personal_signals(seq,source,native,data) VALUES(?,?,?,?)')
  return { db,insert,info:(source:ContextSource) => store.sources.info(source) }
}

test('resolves a local reply from the original source without decoding the intervening archive', () => {
  const reads = new Set<number>()
  const {db,insert} = observedArchive((_source,sequence) => reads.add(sequence))
  const key = sourceKey(one)
  insert.run(1,key,'root',JSON.stringify(message('root')))
  insert.run(2,sourceKey(other),'photo',JSON.stringify(message('photo',{text:'wrong source'})))
  insert.run(3,key,'reply',JSON.stringify(message('reply',{parentId:'photo',threadId:'root'})))
  const request = {source:one,order:'sent',recent:true,bodies:true,rich:'styled',referencesOf:3} as const
  function read() {
    reads.clear()
    return historyPage(db,key,undefined,10,undefined,request).events.map(record=>record.sequence)
  }
  expect(read()).toEqual([3,1])
  expect([...reads].sort()).toEqual([1,3])
  db.prepare(`INSERT INTO main.signals(seq,source,native,data) VALUES(?,?,?,?)`)
    .run(4,key,'photo',JSON.stringify(message('photo',{kind:'image',resources:['img']})))
  db.prepare(`WITH RECURSIVE seq(position) AS (VALUES(5) UNION ALL SELECT position+1 FROM seq WHERE position<3005)
    INSERT INTO main.personal_signals(seq,source,native,data)
    SELECT position,?,position,json_set(?,'$.id',CAST(position AS TEXT)) FROM seq`).run(key,JSON.stringify(message('other')))
  expect(read()).toEqual([4,3,1])
  expect([...reads].sort()).toEqual([1,3,4])
  db.exec(`UPDATE main.personal_signals SET data=json_set(data,'$.threadId','different') WHERE seq=1`)
  expect(read()).toEqual([4,3])
  expect(() => historyPage(db,sourceKey(other),undefined,10,undefined,request)).toThrow()
})

test('seeks both native keys before sorting a reply group on the real archive indexes', async () => {
  const sample = await fixture()
  await sample.page(one,[message('root',{at:20}),message('reply',{at:30,parentId:'photo',threadId:'root'})])
  const db = new DatabaseSync(sample.path)
  dispose.push(() => db.close())
  db.prepare('INSERT INTO signals(seq,source,native,data) VALUES(3,?,?,?)')
    .run(sourceKey(one),'photo',JSON.stringify(message('photo',{at:20})))
  for (const [offset,table] of ['signals','personal_signals'].entries())
    db.prepare(`WITH RECURSIVE noise(seq) AS (VALUES(?) UNION ALL SELECT seq+2 FROM noise WHERE seq+2<=50003)
      INSERT INTO ${table}(seq,source,native,data)
      SELECT seq,?,seq,json_object('id',CAST(seq AS TEXT),'at',seq) FROM noise`).run(4+offset,sourceKey(one))
  const trace = vi.spyOn(StatementSync.prototype,'all')
  try {
    const page = await sample.owner.call('context.history',
      {source:one,order:'sent',recent:true,bodies:true,rich:'styled',referencesOf:2},person)
    expect(page.events.map(event => event.sequence)).toEqual([2,3,1])
    const queries = trace.mock.contexts.filter(statement => statement instanceof StatementSync)
      .map(statement => statement.expandedSQL).filter(sql => /\b(?:personal_)?signals\b/.test(sql))
    const plan = queries.flatMap(sql => db.prepare('EXPLAIN QUERY PLAN '+sql).all().map(step => String(step.detail)))
    for (const table of ['signals','personal_signals'])
      expect(plan).toContainEqual(expect.stringMatching(new RegExp(`SEARCH ${table} .*\\(source=\\? AND native=\\?\\)`)))
  } finally { trace.mockRestore() }
})

test('copy checks fetch only the selected earlier native candidate as unrelated history grows', () => {
  const reads:number[] = []
  const { db,insert,info } = observedArchive((_source,sequence) => reads.push(sequence))
  const reply = message('reply',{ parentId:'parent',threadId:'topic' })
  insert.run(1,sourceKey(one),reply.id,JSON.stringify(reply))
  insert.run(5002,sourceKey(other),reply.id,JSON.stringify(reply))
  insert.run(5003,sourceKey(two),reply.id,JSON.stringify(message('reply',{ threadId:'topic',parentId:'parent' })))
  const check = () => {
    reads.length = 0
    const page = query(db,{ sources,after:5002,limit:1 },info,nativeAccount)
    expect(page).toMatchObject({ items:[],through:5003,copies:1,more:false })
    expect(reads).toEqual([5003,1])
  }
  check()
  db.prepare(`WITH RECURSIVE seq(position) AS (VALUES(2) UNION ALL SELECT position+1 FROM seq WHERE position<=5000)
    INSERT INTO main.signals(seq,source,native,data) SELECT position,?,position,json_set(?,'$.id',CAST(position AS TEXT)) FROM seq`)
    .run(sourceKey(one),JSON.stringify(reply))
  check()
  db.exec(`UPDATE main.personal_signals SET data='{' WHERE seq=1`)
  const uncertain = query(db,{ sources,after:5002,limit:1 },info,nativeAccount)
  expect(uncertain.items.map(item => item.ref)).toEqual([{ source:two,sequence:5003 }])
  expect(uncertain.copies).toBeUndefined()
})

test('a sparse page inspects a bounded prefix, resumes after a miss and reads no unrelated bodies', () => {
  let reads = 0, unrelated = 0
  const { db,insert,info } = observedArchive(source => {
    reads++
    if (source === sourceKey(other)) unrelated++
  })
  for (let i=1;i<=101;i++) {
    const event = message(String(i),i === 101 ? { mentions:['hit'] } : {})
    insert.run(i,sourceKey(i%2 ? one : two),event.id,JSON.stringify(event))
  }
  const check = () => {
    reads = unrelated = 0
    const page = query(db,{ sources,mention:'hit' },info)
    expect(page).toMatchObject({ items:[],through:100,more:true })
    expect(reads).toBeGreaterThanOrEqual(100)
    expect(reads).toBeLessThanOrEqual(104)
    reads = 0
    const next = query(db,{ sources,mention:'hit',after:page.through,limit:1 },info)
    expect(next).toMatchObject({ items:[{ ref:{ source:one,sequence:101 } }],through:101 })
    expect(reads).toBeLessThanOrEqual(5)
    reads = 0
    const window = around(db,{ ref:next.items[0]!.ref,before:1,after:0 })
    expect(window.items.map(row => row.ref.sequence)).toEqual([99,101])
    expect(reads).toBeLessThanOrEqual(6)
    expect(unrelated).toBe(0)
  }
  check()
  for (const [start,source] of [[101,other],[5101,one]] as const) {
    db.prepare(`WITH RECURSIVE seq(n) AS (VALUES(?) UNION ALL SELECT n+1 FROM seq WHERE n<?)
      INSERT INTO main.signals(seq,source,native,data) SELECT n,?,n,? FROM seq`)
      .run(start+1,start+5000,sourceKey(source),JSON.stringify(message('tail')))
    check()
  }
})

test('collapse only confirmed copies across profiles, regardless of selection order and page boundaries', async () => {
  const root = mkdtempSync(join(tmpdir(),'query-copies-'))
  dispose.push(() => rmSync(root,{recursive:true,force:true}))
  const collect = vi.fn<UserContextChannel['collect']>()
  const channels: UserContextChannel[] = ['cli','api','other','unknown'].map(adapterId => ({
    adapterId,collect,account:async () => 'person',
    nativeAccount(accountId) {
      if (adapterId === 'unknown') return
      return {namespace:adapterId === 'other' ? 'elsewhere' : 'platform',accountId:accountId.split('/')[0]!}
    }
  }))
  const owner = new ContextMux({path:join(root,'store.sqlite'),channels,profile:async () => undefined,authorize:async () => target.spaceId})
  dispose.push(() => owner.close())
  const first = {adapterId:'cli',accountId:'user/first',channelId:'channel'}
  const second = {...first,accountId:'user/second'}
  const direct = {...first,adapterId:'api',accountId:'user'}
  const item = message('original')
  async function add(source: ContextSource, event = item, retention: 'metadata' | 'full' = 'full') {
    await owner.call('context.source',{source,retention,enabled:true},person)
    collect.mockResolvedValueOnce({events:[event],more:false,cursor:'next'})
    await owner.call('context.collect',{source},person)
  }
  await add(first)
  await add(second)
  await add(direct)
  for (const sources of [[first,second,direct],[direct,second,first],[second,first]]) {
    const request = {sources,limit:1}
    const page = await owner.call('context.query',request,person)
    expect(page).toMatchObject({through:1,more:true,items:[{ref:{source:first,sequence:1}}]})
    const rest = await owner.call('context.query',{...request,after:1},person)
    expect(rest).toEqual(expect.objectContaining({through:sources.length,copies:sources.length-1,items:[],more:false}))
    for (const copies of [0,-1,1.5,sources.length])
      expect(() => parseQueryResult({...rest,copies},{...request,after:1})).toThrow()
  }
  expect((await owner.call('context.query',{sources:[direct]},person)).items[0]?.ref).toEqual({source:direct,sequence:3})
  const distinct = [{...direct,accountId:'another'},{...direct,channelId:'other'},{...direct,adapterId:'other'},
    {...direct,adapterId:'unknown'},{...first,accountId:'user/limited'}]
  for (const source of distinct) await add(source,item,source.accountId === 'user/limited' ? 'metadata' : 'full')
  const sources = [first,second,direct,...distinct]
  const refs = async () => (await owner.call('context.query',{sources},person)).items.map(r => r.ref.source)
  expect(await refs()).toEqual([first,...distinct])
  await add(first,message('original',{updatedAt:11,text:'edited'}))
  expect(await refs()).toEqual([second,...distinct,first])
  await add(second,message('original',{updatedAt:12,text:'',deleted:true}))
  expect(await refs()).toEqual([direct,...distinct,first,second])
})
