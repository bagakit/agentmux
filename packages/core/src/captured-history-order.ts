import { DatabaseSync } from 'node:sqlite'
import { AgentMuxError } from './errors.js'
import { capturedOrderLane, conversationOrderTime, conversationTailTimeComesAfter, mergeConversationOrderStreams } from './conversation-stream.js'
import type { AgentTimelineItem } from './types.js'

/** The lower bound consumed from each original stream, newest first. */
export type CapturedOrderPosition = readonly (readonly [lane: string, position: number, firstSequence: number])[]
type Capture = { epoch: string; sequence: number }
type Member = { lane: string; position: number; first_sequence: number; record_id: string; recorded_at: number | null }
type IndexCut = { baseline: number; indexed_through: number }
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

function orderOf(item: Pick<AgentTimelineItem, 'inputOrigin' | 'createdAt'>, first: number) {
  const origin = item.inputOrigin
  return { lane: origin ? capturedOrderLane(origin) : '', position: origin ? origin.sequence : first,
    recordedAt: conversationOrderTime(item.createdAt) ?? null }
}

/** Called by the original writer or explicitly against an isolated database. */
export function rebuildCapturedOrder(db: DatabaseSync, id: string): void {
  db.exec('SAVEPOINT rebuild_captured_order')
  try {
    const stream = db.prepare("SELECT epoch,sequence FROM captured_streams WHERE session_id=? AND state='ready'").get(id) as Capture | undefined
    if (!stream) throw failure()
    const existing = capturedOrderCut(db, id, stream)
    if (existing?.indexed_through === stream.sequence && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='captured_order_members'").get()) {
      db.exec('RELEASE rebuild_captured_order')
      return
    }
    db.exec(orderingSchema)
    db.prepare('DELETE FROM captured_order_members WHERE session_id=? AND epoch=?').run(id, stream.epoch)
    const heads = db.prepare(`SELECT h.first_sequence,h.record_id,v.item_json
      FROM captured_record_heads h JOIN captured_record_versions v
        ON v.session_id=h.session_id AND v.epoch=h.epoch AND v.sequence=h.latest_sequence
      WHERE h.session_id=? AND h.epoch=?`).iterate(id, stream.epoch)
    const insert = db.prepare(`INSERT INTO captured_order_members
      VALUES (?,?,?,?,?,?,NULL,?,?)`)
    for (const head of heads) {
      const body = JSON.parse(String(head.item_json)) as AgentTimelineItem | null
      if (!body || body.id !== head.record_id || body.agentSessionId !== id) throw failure()
      const first = Number(head.first_sequence), order = orderOf(body, first)
      insert.run(id, stream.epoch, order.lane, order.position, first, stream.sequence, body.id, order.recordedAt)
    }
    db.prepare(`INSERT INTO captured_order_cuts VALUES (?,?,?,?) ON CONFLICT(session_id,epoch)
      DO UPDATE SET baseline=excluded.baseline,indexed_through=excluded.indexed_through`).run(id, stream.epoch, stream.sequence, stream.sequence)
    db.exec('RELEASE rebuild_captured_order')
  } catch (error) {
    db.exec('ROLLBACK TO rebuild_captured_order; RELEASE rebuild_captured_order')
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
      const order = orderOf(item, first)
      const active = projection.prepare(`SELECT lane,position,recorded_at FROM captured_order_members
        WHERE session_id=? AND epoch=? AND record_id=? AND valid_until IS NULL`).get(id, stream.epoch, item.id)
      if (!active || active.lane !== order.lane || active.position !== order.position || active.recorded_at !== order.recordedAt) {
        projection.prepare(`UPDATE captured_order_members SET valid_until=?
          WHERE session_id=? AND epoch=? AND record_id=? AND valid_until IS NULL`).run(next, id, stream.epoch, item.id)
        projection.prepare('INSERT INTO captured_order_members VALUES (?,?,?,?,?,?,NULL,?,?)')
          .run(id, stream.epoch, order.lane, order.position, first, next, item.id, order.recordedAt)
      }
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
  if (!cut || through < cut.baseline || through > cut.indexed_through || stream.sequence !== cut.indexed_through) throw failure()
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
