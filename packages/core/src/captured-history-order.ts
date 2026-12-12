import type { DatabaseSync } from 'node:sqlite'
import { capturedFrameField, parseCapturedBody } from './captured-body.js'
import { configureSessionDatabase } from './agent-session-database.js'
import { AgentMuxError } from './errors.js'
import { capturedOrderLane, conversationOrderTime, conversationTailTimeComesAfter, mergeConversationOrderStreams } from './conversation-stream.js'
import { CapturedOrderTree, capturedOrderTreeSchema, type CapturedOrderInsertion, type CapturedOrderMember, type CapturedOrderRoot } from './captured-order-tree.js'
import type { AgentTimelineItem } from './types.js'

import type { CapturedOrderPosition } from './captured-history-contract.js'

type Capture = { epoch: string; sequence: number }
type IndexCut = { baseline: number; indexed_through: number }
type OrderFact = { lane: string; position: number; recordedAt: number | null }
type Version = { sequence: number; revision: string; firstSequence: number; item: AgentTimelineItem }
export const CAPTURE_ORDER_UNAVAILABLE = 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE'
const orderingSchema = `
 CREATE TABLE IF NOT EXISTS captured_order_cuts (
  session_id TEXT NOT NULL, epoch TEXT NOT NULL, baseline INTEGER NOT NULL, indexed_through INTEGER NOT NULL,
  PRIMARY KEY(session_id,epoch,baseline),
  FOREIGN KEY(session_id) REFERENCES captured_streams(session_id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS captured_order_roots (
  session_id TEXT NOT NULL, epoch TEXT NOT NULL, through_sequence INTEGER NOT NULL, root_id INTEGER,
  PRIMARY KEY(session_id,epoch,through_sequence),
  FOREIGN KEY(session_id) REFERENCES captured_streams(session_id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS captured_order_witnesses (
  session_id TEXT NOT NULL, epoch TEXT NOT NULL, sequence INTEGER NOT NULL,
  record_id TEXT NOT NULL, revision TEXT NOT NULL, lane TEXT NOT NULL, position INTEGER NOT NULL, recorded_at REAL,
  PRIMARY KEY(session_id,epoch,sequence),
  FOREIGN KEY(session_id,epoch,sequence) REFERENCES captured_record_versions(session_id,epoch,sequence) ON DELETE CASCADE
 ) WITHOUT ROWID;
 ${capturedOrderTreeSchema}`

function failure(cause?: unknown) {
  return new AgentMuxError('The original captured ordering index is unconfirmed. Retain the accepted page and retry after the index is rebuilt.',
    CAPTURE_ORDER_UNAVAILABLE, cause === undefined ? undefined : String(cause))
}

export function capturedOrderCut(db: DatabaseSync, id: string, stream: Capture): IndexCut | undefined {
  try {
    const tables = db.prepare(`SELECT name FROM sqlite_schema WHERE type='table'
      AND name IN ('captured_order_cuts','captured_order_roots')`).all()
    const cut = tables.some(table => table.name === 'captured_order_cuts')
      ? db.prepare(`SELECT baseline,indexed_through FROM captured_order_cuts
        WHERE session_id=? AND epoch=? ORDER BY baseline DESC LIMIT 1`).get(id, stream.epoch) as IndexCut | undefined
      : undefined
    if (cut && (!Number.isSafeInteger(cut.baseline) || !Number.isSafeInteger(cut.indexed_through) ||
      cut.baseline < 0 || cut.indexed_through < cut.baseline)) throw failure()
    // A published root distinguishes lost coverage from a stream that has never been prepared.
    if (!cut && tables.some(table => table.name === 'captured_order_roots') &&
      db.prepare('SELECT 1 FROM captured_order_roots WHERE session_id=? AND epoch=? LIMIT 1').get(id, stream.epoch)) throw failure()
    return cut
  } catch (cause) { throw failure(cause) }
}

function orderOf(item: Pick<AgentTimelineItem, 'inputOrigin' | 'createdAt'>, first: number): OrderFact {
  const origin = item.inputOrigin
  return { lane: origin ? capturedOrderLane(origin) : '', position: origin ? origin.sequence : first,
    recordedAt: conversationOrderTime(item.createdAt) ?? null }
}

function readWitness(db: DatabaseSync, id: string, epoch: string, row: Record<string, unknown>, first: number): OrderFact | undefined {
  const witness = db.prepare(`SELECT lane,position,recorded_at FROM captured_order_witnesses
    WHERE session_id=? AND epoch=? AND sequence=? AND record_id=? AND revision=?`)
    .get(id, epoch, Number(row.sequence), String(row.record_id), String(row.revision))
  if (!witness) return
  const { lane, position, recorded_at: recordedAt } = witness
  if (typeof lane !== 'string' || typeof position !== 'number' || !Number.isSafeInteger(position) || position < 1 ||
      (lane === '' && position !== first) ||
      (recordedAt !== null && (typeof recordedAt !== 'number' || conversationOrderTime(recordedAt) === undefined))) return
  return { lane, position, recordedAt }
}

function witnessWriter(db: DatabaseSync) {
  const insert = db.prepare(`INSERT INTO captured_order_witnesses
    SELECT session_id,epoch,sequence,record_id,revision,?,?,? FROM captured_record_versions
    WHERE session_id=? AND epoch=? AND sequence=? AND record_id=? AND revision=?
    ON CONFLICT(session_id,epoch,sequence) DO UPDATE
      SET record_id=excluded.record_id,revision=excluded.revision,lane=excluded.lane,
        position=excluded.position,recorded_at=excluded.recorded_at`)
  return (id: string, epoch: string, sequence: number, recordId: string, revision: string, order: OrderFact) => {
    const written = insert.run(order.lane, order.position, order.recordedAt, id, epoch, sequence, recordId, revision)
    if (Number(written.changes) !== 1) throw failure()
  }
}

function hasCurrentWitness(db: DatabaseSync, id: string, epoch: string, version: Version): boolean {
  const witness = readWitness(db, id, epoch,
    { sequence: version.sequence, record_id: version.item.id, revision: version.revision }, version.firstSequence)
  const original = orderOf(version.item, version.firstSequence)
  return witness?.lane === original.lane && witness.position === original.position && witness.recordedAt === original.recordedAt
}

/** A prepared stream needs an already durable ordering fact before replacing its original body. */
export function canRetireCapturedVersion(db: DatabaseSync, id: string, stream: Capture, version: Version): boolean {
  try {
    return !capturedOrderCut(db, id, stream) || hasCurrentWitness(db, id, stream.epoch, version)
  } catch (cause) {
    // The next original mutation remains available if the optional index cannot be read.
    if (!db.isTransaction) throw cause
    return false
  }
}

function orderOfVersion(db: DatabaseSync, row: Record<string, unknown>, id: string, epoch: string, first: number): OrderFact | undefined {
  if (row.item_json === 'null') return readWitness(db, id, epoch, row, first)
  const item = parseCapturedBody(row)
  if (!item || item.id !== row.record_id || item.agentSessionId !== id) throw failure()
  return orderOf(item, first)
}

function headOrderFacts(db: DatabaseSync) {
  return `CASE WHEN typeof(v.item_json)='blob'
    THEN json_array(v.record_id,v.session_id,${capturedFrameField(db, 'created_at')},NULL)
    ELSE json_extract(v.item_json,'$.id','$.agentSessionId','$.createdAt','$.inputOrigin') END`
}

function orderOfHead(row: Record<string, unknown>, id: string, first: number): OrderFact {
  const [recordId, sessionId, createdAt, inputOrigin] = JSON.parse(String(row.facts))
  if (recordId !== row.record_id || sessionId !== id || typeof createdAt !== 'number') throw failure()
  return orderOf({ createdAt, inputOrigin }, first)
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

function publishBaseline(db: DatabaseSync, id: string, stream: Capture, root: CapturedOrderRoot): void {
  publishRoot(db, id, stream.epoch, stream.sequence, root)
  const written = db.prepare('INSERT INTO captured_order_cuts VALUES (?,?,?,?)').run(id, stream.epoch, stream.sequence, stream.sequence)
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
  const heads = db.prepare(`SELECT h.first_sequence,h.record_id,v.sequence,v.revision,
    CASE WHEN octet_length(v.item_json)>4 THEN ${headOrderFacts(db)} END AS facts
    FROM captured_record_heads h LEFT JOIN captured_record_versions v
      ON v.session_id=h.session_id AND v.epoch=h.epoch AND v.record_id=h.record_id AND v.sequence=h.latest_sequence
    WHERE h.session_id=? AND h.epoch=?`).iterate(id, stream.epoch)
  const members: CapturedOrderMember[] = []
  const remember = witnessWriter(db)
  for (const head of heads) {
    const first = head.first_sequence
    if (typeof first !== 'number' || !Number.isSafeInteger(first) || first <= 0 || first > stream.sequence) throw failure()
    const order = head.facts === null ? readWitness(db, id, stream.epoch, head, first) : orderOfHead(head, id, first)
    if (!order) throw failure()
    remember(id, stream.epoch, Number(head.sequence), String(head.record_id), String(head.revision), order)
    members.push(member(String(head.record_id), first, order))
  }
  if (!members.length && stream.sequence > 0) throw failure()
  publishBaseline(db, id, stream, tree.rebuild(members))
}

// Replay only the original versions between the last confirmed root and this operation's cut.
function catchUpCapturedOrder(db: DatabaseSync, id: string, stream: Capture, existing: IndexCut,
  tree: CapturedOrderTree, root: CapturedOrderRoot): boolean {
  const missing = db.prepare(`SELECT v.sequence,v.revision,v.record_id,v.item_json,h.first_sequence
    FROM captured_record_versions v LEFT JOIN captured_record_heads h
      ON h.session_id=v.session_id AND h.epoch=v.epoch AND h.record_id=v.record_id
    WHERE v.session_id=? AND v.epoch=? AND v.sequence>? AND v.sequence<=? ORDER BY v.sequence`)
    .iterate(id, stream.epoch, existing.indexed_through, stream.sequence)
  const priorVersion = db.prepare(`SELECT sequence,revision,record_id,item_json FROM captured_record_versions
    WHERE session_id=? AND epoch=? AND record_id=? AND sequence<? ORDER BY sequence DESC LIMIT 1`)
  const remember = witnessWriter(db)
  let confirmed = existing.indexed_through
  let unknownOrder = false
  for (const version of missing) {
    const sequence = confirmed + 1
    if (version.sequence !== sequence) throw failure()
    const first = version.first_sequence, recordId = String(version.record_id)
    if (typeof first !== 'number' || !Number.isSafeInteger(first) || first <= 0 || first > sequence) throw failure()
    const order = orderOfVersion(db, version, id, stream.epoch, first)
    const prior = first === sequence ? undefined : priorVersion.get(id, stream.epoch, recordId, sequence)
    if (first !== sequence && !prior) throw failure()
    const previous = prior && orderOfVersion(db, prior, id, stream.epoch, first)
    if (!order || (prior && !previous)) { unknownOrder = true; break }
    remember(id, stream.epoch, sequence, recordId, String(version.revision), order)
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
  configureSessionDatabase(db)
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
  version: Version
  change?: { previous: AgentTimelineItem | undefined }
}

// A hot append can advance by one known delta. A missed append joins the same original
// suffix proof, bounded per write so a large backlog cannot occupy the writer indefinitely.
const MAX_ORDER_CATCH_UP = 64

const seedSchema = `
 CREATE TABLE IF NOT EXISTS captured_order_seeds (
  session_id TEXT NOT NULL, epoch TEXT NOT NULL, scanned INTEGER NOT NULL, root_id INTEGER, finished INTEGER NOT NULL,
  PRIMARY KEY(session_id,epoch),
  FOREIGN KEY(session_id) REFERENCES captured_streams(session_id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS captured_order_seed_members (
  session_id TEXT NOT NULL, epoch TEXT NOT NULL, first_sequence INTEGER NOT NULL, sequence INTEGER NOT NULL,
  PRIMARY KEY(session_id,epoch,first_sequence),
  FOREIGN KEY(session_id) REFERENCES captured_streams(session_id) ON DELETE CASCADE) WITHOUT ROWID;`

// Read at most one original interval inside each write transaction. A version
// skipped because it was replaced has a successor in a later interval. A
// head already inserted can also change between intervals, including through
// a writer without this index. Keep its staged key to replace exactly once.
type OrderSeed = { scanned: number; root_id: CapturedOrderRoot; finished: number }

function readOrderSeed(db: DatabaseSync, id: string, stream: Capture): OrderSeed | undefined {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE name='captured_order_seeds'").get()
    ? db.prepare('SELECT scanned,root_id,finished FROM captured_order_seeds WHERE session_id=? AND epoch=?').get(id, stream.epoch) as OrderSeed | undefined
    : undefined
}

export function hasCapturedOrderSeed(db: DatabaseSync, id: string, stream: Capture): boolean {
  try { return readOrderSeed(db, id, stream) !== undefined }
  catch (cause) {
    process.emitWarning(`Captured ordering cleanup state could not be read: ${String(cause)}`, { code: CAPTURE_ORDER_UNAVAILABLE })
    return false
  }
}

function continueOrderSeed(db: DatabaseSync, id: string, stream: Capture, seed: OrderSeed | undefined): boolean {
  if (!seed) db.exec(seedSchema)
  const scanned = seed?.scanned ?? 0
  const through = Math.min(scanned + MAX_ORDER_CATCH_UP, stream.sequence)
  const versions = db.prepare(`SELECT v.sequence,v.record_id,v.revision,h.first_sequence,h.latest_sequence,
    CASE WHEN v.sequence=h.latest_sequence THEN ${headOrderFacts(db)} END AS facts
    FROM captured_record_versions v LEFT JOIN captured_record_heads h
      ON h.session_id=v.session_id AND h.epoch=v.epoch AND h.record_id=v.record_id
    WHERE v.session_id=? AND v.epoch=? AND v.sequence>? AND v.sequence<=? ORDER BY v.sequence`)
  const head = db.prepare('SELECT record_id FROM captured_record_versions WHERE session_id=? AND epoch=? AND sequence=?')
  const prior = db.prepare(`SELECT w.record_id,w.lane,w.position,w.recorded_at AS recordedAt FROM captured_order_seed_members m
    LEFT JOIN captured_order_witnesses w USING (session_id,epoch,sequence)
    WHERE m.session_id=? AND m.epoch=? AND m.first_sequence=?`)
  const stage = db.prepare(`INSERT INTO captured_order_seed_members VALUES (?,?,?,?)
    ON CONFLICT(session_id,epoch,first_sequence) DO UPDATE SET sequence=excluded.sequence`)
  const remember = witnessWriter(db)
  const tree = new CapturedOrderTree(db, id, stream.epoch)
  const changes: CapturedOrderInsertion[] = []
  let confirmed = scanned
  for (const version of versions.iterate(id, stream.epoch, scanned, through)) {
    const sequence = ++confirmed, first = version.first_sequence, latest = version.latest_sequence
    if (version.sequence !== sequence || typeof first !== 'number' || first < 1 || first > sequence ||
      typeof latest !== 'number' || latest < sequence || latest > stream.sequence) throw failure()
    if (latest !== sequence) {
      if (first === sequence && head.get(id, stream.epoch, latest)?.record_id !== version.record_id) throw failure()
      continue
    }
    const recordId = String(version.record_id)
    const fact = orderOfHead(version, id, first)
    const previous = prior.get(id, stream.epoch, first) as (OrderFact & { record_id: string | null }) | undefined
    if (previous && previous.record_id !== recordId) throw failure()
    const replace = previous && (previous.lane !== fact.lane || previous.position !== fact.position)
      ? member(recordId, first, previous) : undefined
    changes.push({ member: member(recordId, first, fact), replace })
    remember(id, stream.epoch, sequence, recordId, String(version.revision), fact)
    if (Number(stage.run(id, stream.epoch, first, sequence).changes) !== 1) throw failure()
  }
  if (confirmed !== through) throw failure()
  const root = tree.insertBatch(seed?.root_id ?? null, changes)
  const finished = through === stream.sequence
  const written = db.prepare(`INSERT INTO captured_order_seeds VALUES (?,?,?,?,?)
    ON CONFLICT(session_id,epoch) DO UPDATE SET scanned=excluded.scanned,root_id=excluded.root_id,finished=excluded.finished`)
    .run(id, stream.epoch, through, root, Number(finished))
  if (Number(written.changes) !== 1) throw failure()
  if (!finished) return false
  if (root === null) throw failure()
  publishBaseline(db, id, stream, root)
  return true
}

function cleanOrderSeed(db: DatabaseSync, id: string, stream: Capture): boolean {
  db.prepare('UPDATE captured_order_seeds SET finished=1 WHERE session_id=? AND epoch=? AND finished=0').run(id, stream.epoch)
  const removed = db.prepare(`DELETE FROM captured_order_seed_members WHERE session_id=? AND epoch=? AND first_sequence IN (
    SELECT first_sequence FROM captured_order_seed_members WHERE session_id=? AND epoch=? ORDER BY first_sequence LIMIT ?)`)
    .run(id, stream.epoch, id, stream.epoch, MAX_ORDER_CATCH_UP)
  if (Number(removed.changes) === MAX_ORDER_CATCH_UP) return true
  db.prepare('DELETE FROM captured_order_seeds WHERE session_id=? AND epoch=?').run(id, stream.epoch)
  return false
}

/** Advance the optional original order without holding the foreground behind a full stream. */
export function prepareCapturedOrder(db: DatabaseSync, id: string, epoch: string): { ready: boolean; pending: boolean } {
  configureSessionDatabase(db)
  db.exec('BEGIN IMMEDIATE')
  const stream = db.prepare("SELECT epoch,sequence FROM captured_streams WHERE session_id=? AND epoch=? AND state='ready'").get(id, epoch) as Capture | undefined
  let ready = false, pending = false
  if (stream && stream.sequence > 0) {
    const cut = capturedOrderCut(db, id, stream)
    const seed = readOrderSeed(db, id, stream)
    ready = cut?.indexed_through === stream.sequence
    if (seed && (ready || seed.finished)) {
      pending = cleanOrderSeed(db, id, stream) || !ready
    } else if (seed) {
      ready = continueOrderSeed(db, id, stream, seed)
      pending = true
    } else if (!cut && stream.sequence <= MAX_ORDER_CATCH_UP) {
      db.exec(orderingSchema)
      seedCurrentOrder(db, new CapturedOrderTree(db, id, stream.epoch), id, stream)
      ready = true
    } else if (!cut) {
      db.exec(orderingSchema)
      ready = continueOrderSeed(db, id, stream, undefined)
      pending = true
    } else if (!ready) {
      const sequence = Math.min(stream.sequence, cut.indexed_through + MAX_ORDER_CATCH_UP)
      const root = rootAt(db, id, stream.epoch, cut.indexed_through)
      const unknown = catchUpCapturedOrder(db, id, { epoch: stream.epoch, sequence }, cut,
        new CapturedOrderTree(db, id, stream.epoch), root)
      // An old writer can have retired an uncovered body. Its latest head can
      // still be ordered without promoting any of the uncovered old cuts.
      if (unknown) {
        db.exec(seedSchema)
        const written = db.prepare('INSERT INTO captured_order_seeds VALUES (?,?,0,NULL,0)').run(id, stream.epoch)
        if (Number(written.changes) !== 1) throw failure()
      }
      ready = !unknown && sequence === stream.sequence
      pending = unknown || !ready
    }
  }
  db.exec('COMMIT')
  return { ready, pending }
}

/** The original writer calls this under its lock, after the captured write is durable. */
export function advanceCapturedOrder(db: DatabaseSync, { id, stream, version, change }: CapturedOrderMaintenance,
  withProjection: (write: (projection: DatabaseSync) => void) => void): void {
  const through = stream.sequence + (change ? 1 : 0)
  try {
    const cut = capturedOrderCut(db, id, stream)
    if (!cut) {
      if (through === 1 && change) withProjection(projection => {
        configureSessionDatabase(projection)
        projection.exec('BEGIN IMMEDIATE')
        if (!capturedOrderCut(projection, id, stream)) {
          projection.exec(orderingSchema)
          const { item, firstSequence, sequence, revision } = version
          const fact = orderOf(item, firstSequence)
          witnessWriter(projection)(id, stream.epoch, sequence, item.id, revision, fact)
          const tree = new CapturedOrderTree(projection, id, stream.epoch)
          publishBaseline(projection, id, { epoch: stream.epoch, sequence }, tree.insert(null, member(item.id, firstSequence, fact)))
        }
        projection.exec('COMMIT')
      })
      return
    }
    if (cut.indexed_through > through) throw failure()
    const needsWitness = change !== undefined || !hasCurrentWitness(db, id, stream.epoch, version)
    if (cut.indexed_through === through && !needsWitness) return
    let unknownOrder = false
    withProjection(projection => {
      configureSessionDatabase(projection)
      projection.exec('SAVEPOINT advance_captured_order')
      const { sequence, item, revision, firstSequence } = version
      const fact = orderOf(item, firstSequence)
      if (needsWitness) witnessWriter(projection)(id, stream.epoch, sequence, item.id, revision, fact)
      if (cut.indexed_through < through) {
        const tree = new CapturedOrderTree(projection, id, stream.epoch)
        const root = rootAt(projection, id, stream.epoch, cut.indexed_through)
        if (change && cut.indexed_through === stream.sequence) {
          const { previous } = change
          const updated = changeMember(tree, root, item.id, firstSequence, fact, previous && orderOf(previous, firstSequence))
          publishRoot(projection, id, stream.epoch, through, updated)
          advanceCoverage(projection, id, stream.epoch, cut, through)
        } else {
          const sequence = Math.min(through, cut.indexed_through + MAX_ORDER_CATCH_UP)
          unknownOrder = catchUpCapturedOrder(projection, id, { epoch: stream.epoch, sequence }, cut, tree, root)
        }
      }
      projection.exec('RELEASE advance_captured_order')
    })
    if (unknownOrder) throw failure()
  } catch (cause) {
    const detail = cause instanceof AgentMuxError && cause.detail ? cause.detail : String(cause)
    process.emitWarning(`Captured ordering maintenance failed for ${id} at ${stream.epoch}/${through}: ${detail}`,
      { code: CAPTURE_ORDER_UNAVAILABLE })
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
