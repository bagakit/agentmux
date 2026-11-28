import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError } from './errors.js'
import { capturedOrderLane, conversationOrderTime, conversationTailTimeComesAfter, mergeConversationOrderStreams } from './conversation-stream.js'
import { CapturedOrderTree, capturedOrderTreeSchema, type CapturedOrderMember, type CapturedOrderRoot } from './captured-order-tree.js'
import type { AgentTimelineItem } from './types.js'

/** The lower bound consumed from each original stream, newest first. */
export type CapturedOrderPosition = readonly (readonly [lane: string, position: number, firstSequence: number])[]
type Capture = { epoch: string; sequence: number }
type IndexCut = { baseline: number; indexed_through: number }
type OrderFact = { lane: string; position: number; recordedAt: number | null }
const retiredOrderSchema = `CREATE TABLE IF NOT EXISTS captured_retired_order (
 session_id TEXT NOT NULL, epoch TEXT NOT NULL, sequence INTEGER NOT NULL,
 lane TEXT NOT NULL, position INTEGER NOT NULL, recorded_at REAL,
 PRIMARY KEY(session_id,epoch,sequence))`
const orderingSchema = `
 CREATE TABLE IF NOT EXISTS captured_order_cuts (
  session_id TEXT NOT NULL, epoch TEXT NOT NULL, baseline INTEGER NOT NULL, indexed_through INTEGER NOT NULL,
  PRIMARY KEY(session_id,epoch,baseline));
 CREATE TABLE IF NOT EXISTS captured_order_roots (
  session_id TEXT NOT NULL, epoch TEXT NOT NULL, through_sequence INTEGER NOT NULL, root_id INTEGER,
  PRIMARY KEY(session_id,epoch,through_sequence));
 ${capturedOrderTreeSchema}`

function failure(cause?: unknown) {
  return new AgentMuxError('The original captured ordering index is unconfirmed. Retain the accepted page and retry after the index is rebuilt.',
    'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE', cause === undefined ? undefined : String(cause))
}

export function capturedOrderCut(db: DatabaseSync, id: string, stream: Capture): IndexCut | undefined {
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='captured_order_cuts'").get()) return
    return db.prepare(`SELECT baseline,indexed_through FROM captured_order_cuts
      WHERE session_id=? AND epoch=? ORDER BY baseline DESC LIMIT 1`).get(id, stream.epoch) as IndexCut | undefined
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
    const written = db.prepare('INSERT INTO captured_retired_order VALUES (?,?,?,?,?,?)')
      .run(id, epoch, sequence, order.lane, order.position, order.recordedAt)
    if (Number(written.changes) !== 1) throw failure()
    return true
  } catch (cause) {
    if (!db.isTransaction) throw cause
    process.emitWarning(`Retained original version ${id}/${epoch}/${sequence}: ${String(cause)}`,
      { code: 'AGENT_CONVERSATION_CAPTURE_ORDER_RETIREMENT_DEFERRED' })
    return false
  }
}

function orderOfVersion(row: Record<string, unknown>, id: string, first: number): OrderFact | undefined {
  if (row.item_json === 'null') {
    if (typeof row.lane !== 'string' || typeof row.position !== 'number') return
    return { lane: row.lane, position: row.position, recordedAt: typeof row.recorded_at === 'number' ? row.recorded_at : null }
  }
  const item = JSON.parse(String(row.item_json)) as AgentTimelineItem | null
  if (!item || item.id !== row.record_id || item.agentSessionId !== id) throw failure()
  return orderOf(item, first)
}


function rootAt(db: DatabaseSync, id: string, epoch: string, through: number): CapturedOrderRoot {
  const row = db.prepare(`SELECT root_id FROM captured_order_roots
    WHERE session_id=? AND epoch=? AND through_sequence=?`).get(id, epoch, through)
  const root = row?.root_id
  if (root === null && through === 0) return null
  if (typeof root !== 'number' || !Number.isSafeInteger(root) || root < 1) throw failure()
  return root
}

function publishRoot(db: DatabaseSync, id: string, epoch: string, through: number, root: CapturedOrderRoot): void {
  const written = db.prepare('INSERT INTO captured_order_roots VALUES (?,?,?,?)').run(id, epoch, through, root)
  if (Number(written.changes) !== 1) throw failure()
}

function advanceCoverage(db: DatabaseSync, id: string, epoch: string, cut: IndexCut, through: number): void {
  if (through === cut.indexed_through) return
  const written = db.prepare('UPDATE captured_order_cuts SET indexed_through=? WHERE session_id=? AND epoch=? AND baseline=?')
    .run(through, id, epoch, cut.baseline)
  if (Number(written.changes) !== 1) throw failure()
}

function member(recordId: string, first: number, order: OrderFact): CapturedOrderMember {
  return { lane: order.lane, position: order.position, first_sequence: first, record_id: recordId, recorded_at: order.recordedAt }
}

function changeMember(tree: CapturedOrderTree, root: CapturedOrderRoot, recordId: string, first: number,
  order: OrderFact, previous?: OrderFact): CapturedOrderRoot {
  const samePosition = previous && previous.lane === order.lane && previous.position === order.position
  if (samePosition && previous.recordedAt === order.recordedAt) return root
  return tree.insert(root, member(recordId, first, order),
    previous && !samePosition ? member(recordId, first, previous) : undefined)
}

function seedCurrentOrder(db: DatabaseSync, tree: CapturedOrderTree, id: string, stream: Capture): void {
  const source = db.prepare(`SELECT COUNT(*) AS count,MIN(v.sequence) AS first,MAX(v.sequence) AS last,
    MAX(CASE WHEN h.record_id IS NULL OR h.first_sequence>v.sequence OR h.latest_sequence<v.sequence THEN 1 ELSE 0 END) AS orphan
    FROM captured_record_versions v LEFT JOIN captured_record_heads h
      ON h.session_id=v.session_id AND h.epoch=v.epoch AND h.record_id=v.record_id
    WHERE v.session_id=? AND v.epoch=?`).get(id, stream.epoch)
  if (source?.count !== stream.sequence || stream.sequence > 0 &&
    (source.first !== 1 || source.last !== stream.sequence || source.orphan !== 0)) throw failure()
  const heads = db.prepare(`SELECT h.first_sequence,h.record_id,v.item_json
    FROM captured_record_heads h LEFT JOIN captured_record_versions v
      ON v.session_id=h.session_id AND v.epoch=h.epoch AND v.record_id=h.record_id AND v.sequence=h.latest_sequence
    WHERE h.session_id=? AND h.epoch=?`).iterate(id, stream.epoch)
  const members: CapturedOrderMember[] = []
  for (const head of heads) {
    const first = head.first_sequence
    if (typeof first !== 'number' || !Number.isSafeInteger(first) || first <= 0 || first > stream.sequence) throw failure()
    const order = orderOfVersion(head, id, first)
    if (!order) throw failure()
    members.push(member(String(head.record_id), first, order))
  }
  if (!members.length && stream.sequence > 0) throw failure()
  publishRoot(db, id, stream.epoch, stream.sequence, tree.rebuild(members))
  const written = db.prepare('INSERT INTO captured_order_cuts VALUES (?,?,?,?)').run(id, stream.epoch, stream.sequence, stream.sequence)
  if (Number(written.changes) !== 1) throw failure()
}

// Replay only the original versions between the last confirmed root and this operation's cut.
function catchUpCapturedOrder(db: DatabaseSync, id: string, stream: Capture, existing: IndexCut,
  tree: CapturedOrderTree, root: CapturedOrderRoot): boolean {
  db.exec(retiredOrderSchema)
  const missing = db.prepare(`SELECT v.sequence,v.record_id,v.item_json,h.first_sequence,f.lane,f.position,f.recorded_at
    FROM captured_record_versions v LEFT JOIN captured_record_heads h
      ON h.session_id=v.session_id AND h.epoch=v.epoch AND h.record_id=v.record_id
    LEFT JOIN captured_retired_order f ON f.session_id=v.session_id AND f.epoch=v.epoch AND f.sequence=v.sequence
    WHERE v.session_id=? AND v.epoch=? AND v.sequence>? AND v.sequence<=? ORDER BY v.sequence`)
    .iterate(id, stream.epoch, existing.indexed_through, stream.sequence)
  const priorVersion = db.prepare(`SELECT v.record_id,v.item_json,f.lane,f.position,f.recorded_at
    FROM captured_record_versions v LEFT JOIN captured_retired_order f
      ON f.session_id=v.session_id AND f.epoch=v.epoch AND f.sequence=v.sequence
    WHERE v.session_id=? AND v.epoch=? AND v.record_id=? AND v.sequence<? ORDER BY v.sequence DESC LIMIT 1`)
  let confirmed = existing.indexed_through
  let unknownOrder = false
  for (const version of missing) {
    const sequence = confirmed + 1
    if (version.sequence !== sequence) throw failure()
    const first = version.first_sequence, recordId = String(version.record_id)
    if (typeof first !== 'number' || !Number.isSafeInteger(first) || first <= 0 || first > sequence) throw failure()
    const order = orderOfVersion(version, id, first)
    const prior = first === sequence ? undefined : priorVersion.get(id, stream.epoch, recordId, sequence)
    if (first !== sequence && !prior) throw failure()
    const previous = prior && orderOfVersion(prior, id, first)
    if (!order || (prior && !previous)) { unknownOrder = true; break }
    const next = changeMember(tree, root, recordId, first, order, previous)
    publishRoot(db, id, stream.epoch, sequence, next)
    root = next
    confirmed = sequence
  }
  if (!unknownOrder && confirmed !== stream.sequence) throw failure()
  advanceCoverage(db, id, stream.epoch, existing, confirmed)
  return unknownOrder
}

/** Restore exact covered history from the original versions. A legacy body without
 * ordering evidence leaves an uncovered interval; a current head seed cannot fill it. */
export function rebuildCapturedOrder(db: DatabaseSync, id: string): void {
  db.exec('SAVEPOINT rebuild_captured_order')
  try {
    const stream = db.prepare("SELECT epoch,sequence FROM captured_streams WHERE session_id=? AND state='ready'").get(id) as Capture | undefined
    if (!stream) throw failure()
    const existing = capturedOrderCut(db, id, stream)
    if (!existing) {
      db.exec(orderingSchema)
      seedCurrentOrder(db, new CapturedOrderTree(db, id, stream.epoch), id, stream)
    } else {
      const tables = db.prepare(`SELECT count(*) AS present FROM sqlite_schema WHERE type='table'
        AND name IN ('captured_order_tree_nodes','captured_order_roots')`).get()
      if (tables?.present !== 2) throw failure()
      const tree = new CapturedOrderTree(db, id, stream.epoch)
      const root = rootAt(db, id, stream.epoch, existing.indexed_through)
      if (root !== null && !db.prepare('SELECT 1 FROM captured_order_tree_nodes WHERE node_id=? AND session_id=? AND epoch=?')
        .get(root, id, stream.epoch)) throw failure()
      if (existing.indexed_through < stream.sequence) {
        if (catchUpCapturedOrder(db, id, stream, existing, tree, root)) seedCurrentOrder(db, tree, id, stream)
      } else if (existing.indexed_through !== stream.sequence) throw failure()
    }
    db.exec('RELEASE rebuild_captured_order')
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK TO rebuild_captured_order; RELEASE rebuild_captured_order')
    throw error
  }
}

export type CapturedOrderMaintenance = {
  id: string
  stream: Capture
  change?: { first: number; item: AgentTimelineItem; previous?: AgentTimelineItem }
}

// A hot append can advance by one known delta. A missed append joins the same original
// suffix proof, bounded per write so a large backlog cannot occupy the writer indefinitely.
const MAX_ORDER_CATCH_UP = 64

/** The original writer calls this under its lock, after the captured write is durable. */
export function advanceCapturedOrder(db: DatabaseSync, { id, stream, change }: CapturedOrderMaintenance,
  withProjection: (write: (projection: DatabaseSync) => void) => void): void {
  const through = stream.sequence + (change ? 1 : 0)
  try {
    const cut = capturedOrderCut(db, id, stream)
    if (!cut || cut.indexed_through === through) return
    if (cut.indexed_through > through) throw failure()
    withProjection(projection => {
      projection.exec('SAVEPOINT advance_captured_order')
      const tree = new CapturedOrderTree(projection, id, stream.epoch)
      const root = rootAt(projection, id, stream.epoch, cut.indexed_through)
      if (change && cut.indexed_through === stream.sequence) {
        const { first, item, previous } = change
        const updated = changeMember(tree, root, item.id, first, orderOf(item, first), previous && orderOf(previous, first))
        publishRoot(projection, id, stream.epoch, through, updated)
        advanceCoverage(projection, id, stream.epoch, cut, through)
      } else {
        const sequence = Math.min(through, cut.indexed_through + MAX_ORDER_CATCH_UP)
        if (catchUpCapturedOrder(projection, id, { epoch: stream.epoch, sequence }, cut, tree, root)) throw failure()
      }
      projection.exec('RELEASE advance_captured_order')
    })
  } catch (cause) {
    const detail = cause instanceof AgentMuxError && cause.detail ? cause.detail : String(cause)
    process.emitWarning(`Captured ordering maintenance failed for ${id} at ${stream.epoch}/${through}: ${detail}`,
      { code: 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE' })
  }
}

/** Visit only lanes and ordered positions reachable from the published historical root. */
export function selectCapturedOrder(db: DatabaseSync, id: string, stream: Capture, through: number,
  before: CapturedOrderPosition, limit: number): { records: CapturedOrderMember[]; next: CapturedOrderPosition | null } {
  try {
    if (through > stream.sequence) throw failure()
    const cut = db.prepare(`SELECT baseline,indexed_through FROM captured_order_cuts
      WHERE session_id=? AND epoch=? AND baseline<=? ORDER BY baseline DESC LIMIT 1`).get(id, stream.epoch, through) as IndexCut | undefined
    if (!cut || through > cut.indexed_through) throw failure()
    const root = rootAt(db, id, stream.epoch, through)
    const tree = new CapturedOrderTree(db, id, stream.epoch)
    const floors = new Map(before.map(([source, position, first]) => [source, [position, first] as const]))
    // Preserve the same pairwise merge tree when a lane is exhausted halfway through pagination.
    const lanes = tree.lanes(root)
    if (lanes[0] !== '') lanes.unshift('')
    const tails = lanes.map(lane => {
      const records: CapturedOrderMember[] = []
      for (const record of tree.tail(root, lane, floors.get(lane))) {
        records.push(record)
        if (records.length > limit) break
      }
      return records.reverse()
    })
    const candidates = mergeConversationOrderStreams(tails,
      (a, b) => conversationTailTimeComesAfter(a.recorded_at ?? undefined, b.recorded_at ?? undefined) ?? false)
    const records = candidates.slice(-limit).reverse()
    for (const record of records) floors.set(record.lane, [record.position, record.first_sequence])
    const next = candidates.length > limit ? [...floors].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([source, [position, first]]) => [source, position, first] as const) : null
    return { records, next }
  } catch (cause) {
    if (cause instanceof AgentMuxError) throw cause
    throw failure(cause)
  }
}
