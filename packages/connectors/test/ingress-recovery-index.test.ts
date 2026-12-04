import { afterEach, expect, it, vi } from 'vitest'
import { DurableIngressHost } from '../src/durable-ingress.js'
import { ingressFixture } from './fixtures/ingress.js'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanup.splice(0).reverse()) await close() })

it('the actual recovery query searches unfinished intake indexes instead of settled connection history', async () => {
  const f = await ingressFixture(); cleanup.push(() => f.close())
  const original = await f.receive()
  const db = f.connections.database
  // Start with the installed index, which also treated completed Mote intake as missing ordinary group capture.
  const installed = `(json_extract(record_json,'$.state')='received' OR (COALESCE(json_extract(record_json,'$.code'),'')!='INGRESS_CONTENT_UNSUPPORTED' AND json_extract(record_json,'$.group.target.agentSessionId') IS NOT NULL AND json_extract(record_json,'$.group.recorded') IS NULL AND COALESCE(json_extract(record_json,'$.group.recording.state'),'')!='refused'))`
  db.exec(`DROP INDEX IF EXISTS connection_ingress_pending_group_or_message;
    DROP INDEX IF EXISTS connection_ingress_unfinished_action;
    CREATE INDEX IF NOT EXISTS connection_ingress_unfinished_message ON connection_ingress_message(connection_id,sequence) WHERE ${installed};
    CREATE INDEX connection_ingress_unfinished_action ON connection_ingress_event(connection_id,intake_sequence) WHERE record_json IS NOT NULL AND ${installed}`)
  const raw = db.prepare('SELECT * FROM connection_ingress_message WHERE ingress_id=?').get(original.ingress.ingressId)!
  const insert = db.prepare('INSERT INTO connection_ingress_message (sequence,ingress_id,domain,app_id,message_id,connection_id,event_json,record_json,input_settled) VALUES (?,?,?,?,?,?,?,?,1)')
  db.exec('BEGIN IMMEDIATE')
  try {
    for (let index = 0; index < 1000; index++) {
      const key = 'settled-' + index
      insert.run(index + 2, key, raw.domain, raw.app_id, key, raw.connection_id, raw.event_json, JSON.stringify({ ...original.ingress, ingressId: key, externalMessageId: key,
        conversationKind: 'group', state: 'claimed', group: { target: { agentSessionId: 'retained' }, mote: { spaceId: 'original' } } }))
    }
    db.exec('COMMIT')
  } catch (error) { db.exec('ROLLBACK'); throw error }
  const execute = db.exec.bind(db)
  const full = vi.spyOn(db, 'exec').mockImplementation(sql => {
    if (sql.includes('CREATE INDEX IF NOT EXISTS connection_ingress_pending_group_or_message')) throw Error('Derived index storage unavailable')
    return execute(sql)
  })
  const degraded = new DurableIngressHost(f.options)
  let extracts = 0
  db.function('json_extract', { deterministic: true }, (value, path) => {
    extracts++
    const item = String(path).slice(2).split('.').reduce((entry, part) => entry?.[part], JSON.parse(String(value)))
    return item == null ? null : typeof item === 'object' ? JSON.stringify(item) : item
  })
  const head = degraded.received(String(raw.connection_id))
  expect(head.ingressIds).toEqual([original.ingress.ingressId])
  expect(extracts).toBeLessThan(200)
  const tail = await f.receive({ eventId: 'retained-tail', messageId: 'retained-tail' })
  const later: string[] = []
  let cursor = head.nextAfterIngressId, pages = 1
  while (cursor && pages <= 41) {
    extracts = 0
    const page = degraded.received(String(raw.connection_id), cursor)
    expect(extracts).toBeLessThan(200)
    later.push(...page.ingressIds)
    cursor = page.nextAfterIngressId
    pages++
  }
  expect(pages).toBe(41)
  expect(cursor).toBeNull()
  expect(later).toEqual([tail.ingress.ingressId])
  expect((await degraded.inspect({ ingressId: original.ingress.ingressId })).ingress).toEqual(original.ingress)
  full.mockRestore()
  const owner = new DurableIngressHost(f.options)
  const schema = () => db.prepare('PRAGMA schema_version').get()
  const prepared = schema()
  const reopened = new DurableIngressHost(f.options)
  expect(schema()).toEqual(prepared)
  const prepare = db.prepare.bind(db), queries: string[] = []
  vi.spyOn(db, 'prepare').mockImplementation(sql => { queries.push(sql); return prepare(sql) })
  expect(owner.received(String(raw.connection_id))).toEqual({ ingressIds: [original.ingress.ingressId, tail.ingress.ingressId], nextAfterIngressId: null })
  expect(reopened.received(String(raw.connection_id))).toEqual({ ingressIds: [original.ingress.ingressId, tail.ingress.ingressId], nextAfterIngressId: null })
  const query = queries.find(sql => sql.includes('UNION ALL') && sql.includes('ORDER BY sequence LIMIT'))!
  expect(query).toBeDefined()
  const details = prepare('EXPLAIN QUERY PLAN ' + query).all(String(raw.connection_id), 0, 26).map(row => String(row.detail))
  expect(details.some(detail => detail.includes('connection_ingress_pending_group_or_message'))).toBe(true)
  expect(details.some(detail => detail.includes('connection_ingress_unfinished_action'))).toBe(true)
  expect(details.some(detail => /USING INDEX connection_ingress_(message_connection|action_connection) /u.test(detail))).toBe(false)
})
