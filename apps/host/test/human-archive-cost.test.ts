import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { ContextSignal } from '@agentmux/core'
import { appendSignals, signalSchema } from '../src/context/human/signals.js'

const source = { adapterId:'archive',accountId:'owner',channelId:'room' }
const key = JSON.stringify(source)
const shared = { source,subscriptionId:'live' }
const original = { id:'reply',at:10,senderId:'writer',kind:'post' as const,text:'body',parentId:'parent',threadId:'root' }
const bytes = (record:ContextSignal) => Buffer.byteLength(JSON.stringify(record))

function archive(unrelated:number) {
  const db = new DatabaseSync(':memory:')
  onTestFinished(() => db.close())
  db.exec(`CREATE TABLE channels(source TEXT PRIMARY KEY);
    CREATE TABLE signals(seq INTEGER PRIMARY KEY,source TEXT,native TEXT,data TEXT,UNIQUE(source,native));
    CREATE TABLE personal_sources(source TEXT PRIMARY KEY,retention TEXT);
    ${signalSchema}`)
  db.prepare('INSERT INTO channels VALUES (?)').run(key)
  db.prepare('INSERT INTO personal_sources VALUES (?,?)').run(key,'metadata')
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
  const { db,save } = archive(unrelated)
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
