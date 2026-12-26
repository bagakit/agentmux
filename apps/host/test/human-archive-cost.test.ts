import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { parseContextSignal, type ContextSignal } from '@agentmux/core'
import { feishuResources } from '../../../packages/connectors/src/human/feishu-content.js'
import { appendSignals, signalSchema } from '../src/context/human/signals.js'

const source = { adapterId:'archive',accountId:'owner',channelId:'room' }
const key = JSON.stringify(source)
const personal = { source,generation:1,retention:'full' } as const
const shared = { source,subscriptionId:'live' }
const original = { id:'reply',at:10,senderId:'writer',kind:'post' as const,text:'body',parentId:'parent',threadId:'root' }
const bytes = (record:ContextSignal) => Buffer.byteLength(JSON.stringify(record))

function archive(unrelated:number, retention:'metadata'|'full') {
  const db = new DatabaseSync(':memory:')
  onTestFinished(() => db.close())
  db.exec(`CREATE TABLE channels(source TEXT PRIMARY KEY);
    CREATE TABLE signals(seq INTEGER PRIMARY KEY,source TEXT,native TEXT,data TEXT,UNIQUE(source,native));
    CREATE TABLE personal_sources(source TEXT PRIMARY KEY,retention TEXT);
    ${signalSchema}`)
  db.prepare('INSERT INTO channels VALUES (?)').run(key)
  db.prepare('INSERT INTO personal_sources VALUES (?,?)').run(key,retention)
  db.prepare(`INSERT INTO personal_signals(source,native,data)
    SELECT ?,value,json_object('id',value,'at',1,'text','other','kind','text','senderId','other') FROM json_each(?)`)
    .run(key,JSON.stringify(Array.from({length:unrelated},(_,index) => 'unrelated-'+index)))
  db.exec('CREATE TEMP TABLE writes(bytes INTEGER)')
  for (const table of ['signals','personal_signals','past_signals']) {
    for (const operation of ['INSERT','UPDATE']) db.exec(`CREATE TEMP TRIGGER measure_${table}_${operation}
      AFTER ${operation} ON ${table} BEGIN INSERT INTO writes VALUES(length(CAST(NEW.data AS BLOB))); END`)
  }
  function save(access:Parameters<typeof appendSignals>[2], item:ContextSignal) {
    db.exec('DELETE FROM writes')
    const parse = vi.spyOn(JSON,'parse')
    try {
      const written = appendSignals(db,key,access,[item])
      const decoded = parse.mock.calls.map(([data]) => Buffer.byteLength(data))
      const writes = db.prepare('SELECT bytes FROM writes').all().map(record => record.bytes)
      return { written,decoded,writes }
    } finally { parse.mockRestore() }
  }
  return { db,save }
}

it.each([0,3000])('writes one metadata withdrawal and no replay with %i unrelated rows', unrelated => {
  const { db,save } = archive(unrelated,'metadata')
  const metadata:ContextSignal = {id:original.id,at:original.at,kind:original.kind,senderId:original.senderId,text:'',retained:'metadata'}
  const removed:ContextSignal = {id:original.id,at:original.at,kind:original.kind,senderId:original.senderId,text:'',deleted:true}
  const withdrawal = { ...original,text:'',deleted:true as const }
  expect(save(shared,original)).toEqual({written:1,decoded:[],writes:[bytes(metadata)]})
  expect(save(shared,withdrawal)).toEqual({written:1,decoded:[bytes(metadata)],writes:[bytes(metadata),bytes(removed)]})
  for (const replay of [withdrawal,original])
    expect(save(shared,replay)).toEqual({written:0,decoded:[bytes(removed)],writes:[]})
  const records = db.prepare('SELECT data FROM past_signals UNION ALL SELECT data FROM signals').all()
  expect(records.map(record => JSON.parse(String(record.data)))).toEqual([metadata,removed])
})

it.each([0,3000])('completes a partial resource list once in place with %i unrelated rows', unrelated => {
  const { db,save } = archive(unrelated,'full')
  const body = {content:[[{tag:'img',image_key:'photo'}]],file_attachments:[{key:'file'}]}
  const partial = { ...original,text:JSON.stringify(body),senderName:'Original',resources:['photo'] }
  const complete = { ...partial,resources:['photo','file'] }
  const reread = { ...partial,senderName:'Renamed',resources:[...feishuResources(partial.kind,body).keys()] }
  expect(save(personal,partial)).toEqual({written:1,decoded:[],writes:[bytes(partial)]})
  expect(save(personal,reread)).toEqual({written:1,decoded:[bytes(partial)],writes:[bytes(complete)]})
  for (const resources of [reread.resources,['file','photo','photo'],['photo'],['unrelated'],['photo','other','conflict']])
    expect(save(personal,{...partial,resources})).toEqual({written:0,decoded:[bytes(complete)],writes:[]})
  const record = db.prepare('SELECT seq,data FROM personal_signals WHERE native=?').get(original.id)!
  expect(record.seq).toBe(unrelated+1)
  expect(JSON.parse(String(record.data))).toEqual(complete)
  expect(db.prepare('SELECT seq FROM past_signals UNION ALL SELECT seq FROM signals').all()).toEqual([])
})

it('isolates partial resources by native revision, original, retention and writer', () => {
  const { db,save } = archive(0,'full')
  const partial = { ...original,updatedAt:20,updatedAtUs:20002,resources:['photo'] }
  const complete = { ...partial,resources:['photo','file'] }
  const unchanged = {written:0,writes:[]}
  save(personal,partial)
  for (const conflict of [{text:'other'},{kind:'card' as const},{at:11},{senderId:'someone'},{updatedAtUs:20001}])
    expect(save(personal,{...complete,...conflict})).toMatchObject(unchanged)
  expect(save({...personal,retention:'metadata'},complete)).toMatchObject(unchanged)
  save(shared,{...partial,id:'shared'})
  for (const writer of [shared,personal])
    expect(save(writer,{...complete,id:'shared'})).toMatchObject(unchanged)
  const rows = db.prepare('SELECT data FROM personal_signals UNION ALL SELECT data FROM signals').all()
  expect(rows.map(record => JSON.parse(String(record.data)))).toEqual([partial,{...partial,id:'shared'}])
})

it('keeps a valid original when the completed projection exceeds the record budget, then accepts a fitting reread', () => {
  const { db,save } = archive(0,'full')
  const body = { ...original,text:'x'.repeat(65536) }
  const longIds = Array.from({length:12},(_,index) => 'a'.repeat(4000)+index)
  const partial = parseContextSignal({...body,mentions:longIds,resources:['photo']})
  const large = parseContextSignal({...body,resources:['photo',...longIds]})
  expect(() => parseContextSignal({...partial,resources:large.resources})).toThrow()
  save(personal,partial)
  expect(save(personal,large)).toEqual({written:0,decoded:[bytes(partial)],writes:[]})
  const fitting = { ...body,resources:['photo','file'] }
  expect(save(personal,fitting).written).toBe(1)
  const saved = db.prepare('SELECT seq,data FROM personal_signals').get()!
  expect(saved.seq).toBe(1)
  expect(JSON.parse(String(saved.data))).toEqual({...partial,resources:fitting.resources})
})

it.each([0,3000])('binds a mention once without rewriting the original or reading any unrelated rows (%i)', unrelated => {
  const {db,save} = archive(unrelated,'full')
  const old = {...original,text:'x'.repeat(60_000)+' token',mentions:['contact'],mentionLabels:[{key:'token',name:'Kai'}]}
  const fresh = {...old,mentionLabels:[{key:'token',name:'Kai',senderId:'contact'}]}
  save(personal,old)
  db.exec('DELETE FROM writes')
  const changes = () => Number(db.prepare('SELECT total_changes() AS n').get()!.n)
  const before = changes()
  expect(save(personal,fresh)).toEqual({written:1,decoded:[bytes(old)],writes:[]})
  const bindings = JSON.stringify([['token','contact']])
  expect(db.prepare('SELECT seq,bindings FROM personal_mention_bindings').all()).toEqual([{seq:unrelated+1,bindings}])
  expect(save(personal,fresh)).toEqual({written:0,decoded:[bytes(old),Buffer.byteLength(bindings)],writes:[]})
  expect(changes()-before).toBe(1)
})

it.each([0,3000])('stores only private display fields on a shared replay with %i unrelated rows', unrelated => {
  const { db,save } = archive(unrelated,'full')
  const body = { ...original,text:'a'.repeat(60_000)+' token',mentions:['contact'] }
  const detail = {mentionLabels:[{key:'token',name:'Private'}],senderName:'Author'}
  const full = { ...body,...detail }
  save(shared,body)
  db.exec('DELETE FROM writes')
  const count = () => Number(db.prepare('SELECT total_changes() AS n').get()!.n)
  const before = count()
  expect(save(personal,full)).toEqual({written:1,decoded:[bytes(body)],writes:[]})
  const record = db.prepare('SELECT seq,hints FROM personal_signal_hints').get()!
  expect(record.seq).toBe(unrelated+1)
  expect(JSON.parse(String(record.hints))).toEqual({...detail,mentions:body.mentions})
  expect(save(personal,full)).toEqual({written:0,decoded:[bytes(body),Buffer.byteLength(String(record.hints))],writes:[]})
  expect(count()-before).toBe(1)
  expect(db.prepare('SELECT count(*) AS n FROM past_signals').get()?.n).toBe(0)
})
