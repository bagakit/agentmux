import{afterEach,expect,it,vi}from'vitest'
import{mkdtemp,rm,writeFile}from'node:fs/promises'
import{tmpdir}from'node:os'
import{join}from'node:path'
import{DatabaseSync,type SQLInputValue}from'node:sqlite'
import{execFileSync}from'node:child_process'
import{AgentMuxFileAgentSessionStore}from'../src/agent-session-store.js'
import{commitCapturedMutation}from'../src/captured-history.js'
import{capturedOrderCut,rebuildCapturedOrder}from'../src/captured-history-order.js'
import{capturedStorageSession,mixedToolOutput}from'./helpers/captured-history-fixture.js'
const closes:Array<()=>Promise<void>|void>=[]
afterEach(async()=>{vi.restoreAllMocks();for(const close of closes.splice(0).reverse())await close()})

it.each([false, true])('reuses overflow pages on a committed large replacement (prepared order: %s)', async prepared => {
 const root = await mkdtemp(join(tmpdir(), 'captured-overflow-reuse-'))
 closes.push(() => rm(root, { recursive: true, force: true }))
 const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite'))
 const session = capturedStorageSession(root)
 await store.compareAndSwap(null, session)
 const item = { id: 'large-tool-result', agentSessionId: session.agentSessionId, kind: 'tool_call' as const,
  source: 'native-hook' as const, status: 'streaming' as const, title: 'Original tool', createdAt: 1, updatedAt: 1 }
 const write = (output: string, updatedAt: number) => store.applyTimelineMutation({
  type: 'upsert', agentSessionId: session.agentSessionId, item: { ...item, toolOutput: output, updatedAt }
 })
 const allocation = () => {
  const db = new DatabaseSync(store.path, { readOnly: true })
  try {
   const row = db.prepare(`SELECT page_count, page_size, freelist_count,
     (SELECT max(octet_length(item_json)) FROM captured_record_versions) AS bytes
     FROM pragma_page_count, pragma_page_size, pragma_freelist_count`).get()!
   return { pages: Number(row.page_count), used: Number(row.page_count) - Number(row.freelist_count),
    bodyPages: Number(row.bytes) / Number(row.page_size) }
  }
  finally { db.close() }
 }
 const empty = allocation()
 const original = mixedToolOutput('original', 1536)
 await store.readCapturedHistory(session.agentSessionId, { limit: 1 })
 const db = new DatabaseSync(store.path)
 closes.push(() => db.close())
 // Model a pre-index stream as well as a normal FileStore with a published cut.
 const first = prepared ? await write(original, 1) : commitCapturedMutation(db, {
  type: 'upsert', agentSessionId: session.agentSessionId, item: { ...item, toolOutput: original }
 })
 expect((await store.readCapturedHistory(session.agentSessionId, { limit: 1 })).records).toEqual([{
  item: { ...item, toolOutput: original }, firstSequence: 1, sequence: 1, revision: first.position.revision
 }])
 if (prepared) rebuildCapturedOrder(db, session.agentSessionId)
 expect(Boolean(capturedOrderCut(db, session.agentSessionId, first.stream))).toBe(prepared)
 const before = allocation()
 expect(before.used - empty.used).toBeGreaterThan(2)
 expect(before.bodyPages).toBeGreaterThan(before.pages - before.used + 3)
 const cap = before.pages + 2
 let transactionsUnderCap = 0
 const exec = DatabaseSync.prototype.exec
 vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
  if (sql === 'BEGIN IMMEDIATE') {
   expect(this.prepare(`PRAGMA max_page_count = ${cap}`).get()!.max_page_count).toBe(cap)
   transactionsUnderCap++
  }
  return exec.call(this, sql)
 })
 const replacement = 'changed result 中🙂\n' + mixedToolOutput('replacement', 1536)
 const latest = await write(replacement, 2)
 expect(transactionsUnderCap).toBeGreaterThan(0)
 // An index or table leaf can split. A second set of overflow pages cannot fit
 // in this allowance if the original body is retired after the INSERT.
 const after = allocation()
 expect(after.bodyPages).toBeGreaterThan(before.pages - before.used + 3)
 expect(after.pages - before.pages, 'captured-overflow-pages-reused').toBeLessThanOrEqual(2)
 expect(latest.position).toMatchObject({ id: item.id, firstSequence: 1, sequence: 2 })
 const reopened = new AgentMuxFileAgentSessionStore(store.path)
 const exact = (commit: typeof first) => reopened.readCapturedHistory(session.agentSessionId, {
  epoch: commit.stream.epoch, throughSequence: commit.stream.sequence, recordId: item.id, recordRevision: commit.position.revision
 })
 expect((await exact(first)).records).toEqual([{
  item: null, recordId: item.id, firstSequence: 1, sequence: 1, revision: first.position.revision
 }])
 expect((await exact(latest)).records).toEqual([{
  item: { ...item, toolOutput: replacement, updatedAt: 2 }, firstSequence: 1, sequence: 2, revision: latest.position.revision
 }])
})

it('actual retirement and unavailable exact-version seeks remain indexed as retained headers grow while only one eligible head body remains',async()=>{
 const root=await mkdtemp(join(tmpdir(),'captured-g-cost-'));closes.push(()=>rm(root,{recursive:true,force:true}))
 const store=new AgentMuxFileAgentSessionStore(join(root,'sessions.sqlite')),session=capturedStorageSession(root)
 await store.compareAndSwap(null,session)
 const item={id:'growing-head',agentSessionId:session.agentSessionId,kind:'tool_call' as const,source:'native-hook' as const,status:'streaming' as const,title:'Original process',content:'a'.repeat(4096),createdAt:1,updatedAt:1}
 // Seed the same unprepared stream as the batched writer below. A FileStore
 // first append would publish ordering witnesses that raw commits cannot advance.
 await store.readCapturedHistory(session.agentSessionId, { limit: 1 })
 const db=new DatabaseSync(store.path);closes.push(()=>db.close())
 db.exec('BEGIN')
 const first=commitCapturedMutation(db,{type:'upsert',agentSessionId:session.agentSessionId,item})
 db.exec('COMMIT')
 const observed:Array<{kind:string;sql:string;parameters:SQLInputValue[]}>=[],prepare=DatabaseSync.prototype.prepare
 vi.spyOn(DatabaseSync.prototype,'prepare').mockImplementation(function(this:DatabaseSync,sql:string){
  const statement=prepare.call(this,sql),kind=sql.startsWith("UPDATE captured_record_versions SET item_json='null'")?'retirement':sql.includes('INDEXED BY captured_exact_version')?'exact':undefined
  if(kind){
   if(kind==='retirement'){const run=statement.run.bind(statement);statement.run=(...args)=>{observed.push({kind,sql,parameters:args as SQLInputValue[]});return Reflect.apply(run,statement,args) as ReturnType<typeof run>}}
   else{const all=statement.all.bind(statement);statement.all=(...args)=>{observed.push({kind,sql,parameters:args as SQLInputValue[]});return Reflect.apply(all,statement,args) as ReturnType<typeof all>}}
  }
  return statement
 })
 const costs:unknown[]=[];let revision=0
 for(const grow of[1,128,896]){
  // Only bulk history is seeded in one transaction. Measure the actual
  // FileStore replacement and its own SQL at every checkpoint.
  const next = () => ({type:'upsert' as const,agentSessionId:session.agentSessionId,item:{...item,content:String(++revision).padEnd(4096,'x')}})
  db.exec('BEGIN')
  for(let index=1;index<grow;index++)commitCapturedMutation(db,next())
  db.exec('COMMIT')
  observed.length = 0
  const change = next()
  const latest = await store.applyTimelineMutation(change)
  expect(latest.position).toMatchObject({ firstSequence: 1, sequence: revision + 1 })
  const head = await store.readCapturedHistory(session.agentSessionId, { limit: 1 })
  expect(head.records).toEqual([{ item: change.item, firstSequence: 1, sequence: revision + 1, revision: latest.position.revision }])
  const page=await store.readCapturedHistory(session.agentSessionId,{epoch:first.stream.epoch,recordId:item.id,recordRevision:first.position.revision})
  expect(page.records).toMatchObject([{item:null,recordId:item.id,sequence:1}])
  const queries=['retirement','exact'].map(kind=>[...observed].reverse().find(query=>query.kind===kind)!)
  const sample=JSON.parse(execFileSync('python3',['-c',`import json,sqlite3,sys
x=json.load(sys.stdin);c=sqlite3.connect('file:'+x['path']+'?mode=ro',uri=True);costs=[]
for query in x['queries']:
 n=[0]
 def tick():
  n[0]+=1
  return 0
 # EXPLAIN is the exact selected UPDATE plan, without applying any mutation.
 if query['kind']=='retirement':
  plan=c.execute('EXPLAIN QUERY PLAN '+query['sql'],query['parameters']).fetchall();costs.append({'kind':query['kind'],'plan':plan});continue
 c.set_progress_handler(tick,1);rows=c.execute(query['sql'],query['parameters']).fetchall();c.set_progress_handler(None,0)
 costs.append({'kind':query['kind'],'steps':n[0],'rows':len(rows),'plan':c.execute('EXPLAIN QUERY PLAN '+query['sql'],query['parameters']).fetchall()})
 print('',end='')
print(json.dumps(costs));c.close()`],{input:JSON.stringify({path:store.path,queries}),encoding:'utf8'}))
  const bodies=prepare.call(db,"SELECT COUNT(*) AS versions,SUM(item_json!='null') AS bodies,SUM(item_json='null') AS retired,SUM(CASE WHEN item_json='null' THEN 0 ELSE octet_length(item_json) END) AS storedBodyBytes FROM captured_record_versions WHERE session_id=? AND epoch=?").get(session.agentSessionId,first.stream.epoch)!
  expect(bodies.versions).toBe(revision+1);expect(bodies.bodies).toBe(1)
  expect(bodies.retired).toBe(revision)
  expect(sample.find((row:{kind:string})=>row.kind==='retirement').plan.some((row:unknown[])=>String(row[3]).includes('(session_id=? AND epoch=? AND sequence=?)'))).toBe(true)
  expect(sample.find((row:{kind:string})=>row.kind==='exact').plan.some((row:unknown[])=>String(row[3]).includes('captured_exact_version'))).toBe(true)
  costs.push({revision,queries,sample,bodies})
 }
 const exactSteps=costs.map(row=>(row as{sample:Array<{kind:string;steps:number}>}).sample.find(row=>row.kind==='exact')!.steps)
 expect(exactSteps.at(-1)!).toBeLessThanOrEqual(exactSteps[0]!*1.2)
 if(process.env.CAPTURED_G_COST_FACTS)await writeFile(process.env.CAPTURED_G_COST_FACTS,JSON.stringify({costs,boundary:'Actual current FileStore writer/read SQL; Python readonly VM steps and actual query plans, stored body bytes excluding retired versions. Not whole-App timings or physical reclaim.'},null,2)+'\n')
})
