import { DatabaseSync } from 'node:sqlite'
import { AgentMuxError } from './errors.js'
import { capturedOrderLane, conversationOrderTime, conversationTailTimeComesAfter, mergeConversationOrderStreams } from './conversation-stream.js'
import type { AgentTimelineItem } from './types.js'

/** The lower bound consumed from each original stream, newest first. */
export type CapturedOrderPosition = readonly (readonly [lane: string, position: number, firstSequence: number])[]
type Capture = { epoch: string; sequence: number }
type Member = { lane: string; position: number; first_sequence: number; record_id: string; recorded_at: number | null }
type IndexCut = { baseline: number; indexed_through: number }
type OrderFact = { lane: string; position: number; recordedAt: number | null }
const retiredOrderSchema = `CREATE TABLE IF NOT EXISTS captured_retired_order (
 session_id TEXT NOT NULL, epoch TEXT NOT NULL, sequence INTEGER NOT NULL,
 lane TEXT NOT NULL, position INTEGER NOT NULL, recorded_at REAL,
 PRIMARY KEY(session_id,epoch,sequence))`
const orderingSchema = `
 CREATE TABLE IF NOT EXISTS captured_order_cuts (
  session_id TEXT NOT NULL, epoch TEXT NOT NULL, baseline INTEGER NOT NULL, indexed_through INTEGER NOT NULL,
  PRIMARY KEY(session_id,epoch));
 CREATE TABLE IF NOT EXISTS captured_order_members (
  session_id TEXT NOT NULL, epoch TEXT NOT NULL, lane TEXT NOT NULL, position INTEGER NOT NULL, first_sequence INTEGER NOT NULL,
  valid_from INTEGER NOT NULL, valid_until INTEGER, record_id TEXT NOT NULL, recorded_at REAL,
  PRIMARY KEY(session_id,epoch,lane,position,first_sequence,valid_from));
 CREATE UNIQUE INDEX IF NOT EXISTS captured_order_active ON captured_order_members(session_id,epoch,record_id) WHERE valid_until IS NULL;`

function failure(cause?: unknown) {
  return new AgentMuxError('The original captured ordering index is unconfirmed. Retain the accepted page and retry after the index is rebuilt.',
    'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE', cause === undefined ? undefined : String(cause))
}

export function capturedOrderCut(db: DatabaseSync, id: string, stream: Capture): IndexCut | undefined {
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='captured_order_cuts'").get()) return
    return db.prepare('SELECT baseline,indexed_through FROM captured_order_cuts WHERE session_id=? AND epoch=?')
      .get(id, stream.epoch) as IndexCut | undefined
  } catch (cause) { throw failure(cause) }
}

function orderOf(item: Pick<AgentTimelineItem, 'inputOrigin' | 'createdAt'>, first: number): OrderFact {
  const origin = item.inputOrigin
  return { lane: origin ? capturedOrderLane(origin) : '', position: origin ? origin.sequence : first,
    recordedAt: conversationOrderTime(item.createdAt) ?? null }
}

/** Retiring a body keeps its original position evidence beside the original version header. */
export function retainCapturedOrderFact(db: DatabaseSync, id: string, epoch: string, sequence: number,
  first: number, item: AgentTimelineItem): boolean {
  const order = orderOf(item, first)
  try {
    db.exec(retiredOrderSchema)
    db.prepare('INSERT INTO captured_retired_order VALUES (?,?,?,?,?,?)')
      .run(id, epoch, sequence, order.lane, order.position, order.recordedAt)
    return true
  } catch (cause) {
    if (!db.isTransaction) throw cause
    process.emitWarning(`Retained original version ${id}/${epoch}/${sequence}: ${String(cause)}`,
      { code: 'AGENT_CONVERSATION_CAPTURE_ORDER_RETIREMENT_DEFERRED' })
    return false
  }
}

function orderOfVersion(row: Record<string, unknown>, id: string, first: number): OrderFact {
  if (row.item_json === 'null') {
    if (typeof row.lane !== 'string' || typeof row.position !== 'number') throw failure()
    return { lane: row.lane, position: row.position, recordedAt: typeof row.recorded_at === 'number' ? row.recorded_at : null }
  }
  const item = JSON.parse(String(row.item_json)) as AgentTimelineItem | null
  if (!item || item.id !== row.record_id || item.agentSessionId !== id) throw failure()
  return orderOf(item, first)
}

function writeMember(db: DatabaseSync, id: string, epoch: string, sequence: number, first: number,
  recordId: string, order: OrderFact): void {
  const active = db.prepare(`SELECT lane,position,recorded_at FROM captured_order_members
    WHERE session_id=? AND epoch=? AND record_id=? AND valid_until IS NULL`).get(id, epoch, recordId)
  if (active && active.lane === order.lane && active.position === order.position && active.recorded_at === order.recordedAt) return
  db.prepare(`UPDATE captured_order_members SET valid_until=?
    WHERE session_id=? AND epoch=? AND record_id=? AND valid_until IS NULL`).run(sequence, id, epoch, recordId)
  db.prepare('INSERT INTO captured_order_members VALUES (?,?,?,?,?,?,NULL,?,?)')
    .run(id, epoch, order.lane, order.position, first, sequence, recordId, order.recordedAt)
}

/** Called by the original writer or explicitly against an isolated database. */
export function rebuildCapturedOrder(db: DatabaseSync, id: string): void {
  db.exec('SAVEPOINT rebuild_captured_order')
  try {
    const stream = db.prepare("SELECT epoch,sequence FROM captured_streams WHERE session_id=? AND state='ready'").get(id) as Capture | undefined
    if (!stream) throw failure()
    const existing = capturedOrderCut(db, id, stream)
    if (existing) {
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='captured_order_members'").get()) throw failure()
      // Preserve the accepted prefix. Only the missing original versions can extend it.
      db.exec(retiredOrderSchema)
      const suffix = db.prepare(`SELECT v.sequence,v.record_id,v.item_json,h.first_sequence,f.lane,f.position,f.recorded_at
        FROM captured_record_versions v JOIN captured_record_heads h
          ON h.session_id=v.session_id AND h.epoch=v.epoch AND h.record_id=v.record_id
        LEFT JOIN captured_retired_order f ON f.session_id=v.session_id AND f.epoch=v.epoch AND f.sequence=v.sequence
        WHERE v.session_id=? AND v.epoch=? AND v.sequence>? AND v.sequence<=? ORDER BY v.sequence`)
        .iterate(id, stream.epoch, existing.indexed_through, stream.sequence)
      let confirmed = existing.indexed_through
      for (const version of suffix) {
        if (version.sequence !== confirmed + 1) throw failure()
        const first = Number(version.first_sequence)
        writeMember(db, id, stream.epoch, ++confirmed, first, String(version.record_id), orderOfVersion(version, id, first))
      }
      if (confirmed !== stream.sequence) throw failure()
      if (confirmed !== existing.indexed_through)
        db.prepare('UPDATE captured_order_cuts SET indexed_through=? WHERE session_id=? AND epoch=?').run(confirmed, id, stream.epoch)
    } else {
      db.exec(orderingSchema)
      const heads = db.prepare(`SELECT h.first_sequence,h.record_id,v.item_json
        FROM captured_record_heads h JOIN captured_record_versions v
          ON v.session_id=h.session_id AND v.epoch=h.epoch AND v.sequence=h.latest_sequence
        WHERE h.session_id=? AND h.epoch=?`).iterate(id, stream.epoch)
      for (const head of heads) {
        const first = Number(head.first_sequence)
        writeMember(db, id, stream.epoch, stream.sequence, first, String(head.record_id), orderOfVersion(head, id, first))
      }
      db.prepare('INSERT INTO captured_order_cuts VALUES (?,?,?,?)').run(id, stream.epoch, stream.sequence, stream.sequence)
    }
    db.exec('RELEASE rebuild_captured_order')
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK TO rebuild_captured_order; RELEASE rebuild_captured_order')
    throw error
  }
}

/** The original writer calls this under its lock, after the captured write is durable. */
export function advanceCapturedOrder(db: DatabaseSync, id: string, stream: Capture, first: number, item: AgentTimelineItem): void {
  const next = stream.sequence + 1
  try {
    const cut = capturedOrderCut(db, id, stream)
    if (!cut || cut.indexed_through !== stream.sequence) return
    const location = db.location()
    if (!location) throw failure()
    // Closing a failed projection rolls it back without touching the original connection.
    const projection = new DatabaseSync(location)
    try {
      projection.exec('SAVEPOINT advance_captured_order')
      writeMember(projection, id, stream.epoch, next, first, item.id, orderOf(item, first))
      projection.prepare('UPDATE captured_order_cuts SET indexed_through=? WHERE session_id=? AND epoch=?').run(next, id, stream.epoch)
      projection.exec('RELEASE advance_captured_order')
    } finally {
      try { if (projection.isTransaction) projection.exec('ROLLBACK') }
      finally { projection.close() }
    }
  } catch (cause) {
    const detail = cause instanceof AgentMuxError && cause.detail ? cause.detail : String(cause)
    process.emitWarning(`Captured ordering maintenance failed for ${id} at ${stream.epoch}/${next}: ${detail}`,
      { code: 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE' })
  }
}

const laneTails = `SELECT lane,position,first_sequence,record_id,recorded_at FROM captured_order_members
 WHERE session_id=? AND epoch=? AND lane=? AND (position,first_sequence)<(?,?)
 AND valid_from<=? AND (valid_until IS NULL OR valid_until>?)
 ORDER BY position DESC,first_sequence DESC LIMIT ?`

/** Original lanes each contribute a bounded tail. The semantic merge owns the cross-lane order. */
export function selectCapturedOrder(db: DatabaseSync, id: string, stream: Capture, through: number,
  before: CapturedOrderPosition, limit: number): { records: Member[]; next: CapturedOrderPosition | null } {
  const cut = capturedOrderCut(db, id, stream)
  if (!cut || through < cut.baseline || through > cut.indexed_through || through > stream.sequence) throw failure()
  // One seek per lane, rather than DISTINCT walking every row of a busy lane.
  const seek = db.prepare(`SELECT lane FROM captured_order_members
    WHERE session_id=? AND epoch=? AND lane>? ORDER BY lane LIMIT 1`)
  const lanes: string[] = ['']
  let lane = seek.get(id, stream.epoch, '')
  while (lane) { lanes.push(String(lane.lane)); lane = seek.get(id, stream.epoch, String(lane.lane)) }
  const floors = new Map(before.map(([source, position, first]) => [source, [position, first] as const]))
  const tail = db.prepare(laneTails)
  const tails = lanes.sort().map(source => {
    const unrestricted = Number.MAX_SAFE_INTEGER + 1
    const floor = floors.get(source) ?? [source === '' ? through + 1 : unrestricted, unrestricted]
    return (tail.all(id, stream.epoch, source, ...floor, through, through, limit + 1) as Member[]).reverse()
  }).filter(members => members.length > 0)
  const candidates = mergeConversationOrderStreams(tails,
    (a, b) => conversationTailTimeComesAfter(a.recorded_at ?? undefined, b.recorded_at ?? undefined) ?? false)
  const records = candidates.slice(-limit).reverse()
  for (const member of records) floors.set(member.lane, [member.position, member.first_sequence])
  const next = candidates.length > limit ? [...floors].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([source, [position, first]]) => [source, position, first] as const) : null
  return { records, next }
}
