import { lstatSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { compressCapturedFrame, decodeCapturedFrame, maxFrameBytes } from './captured-body.js'
import { coldPath, coldUnavailable, isColdFrame, locatorBytes, packFrames, persistSegment, referencesSegment,
  resolveColdBody, segmentLimit, unlinkSegment, warmSegment, type ColdSegmentRef } from './captured-cold-file.js'
import { conversationRevision } from './conversation-stream.js'
import { capturedConversationProcessHeader } from './conversation-process-detail.js'
import { normalizeAgentTimelineItem } from './session-timeline.js'
import type { AgentTimelineItem } from './types.js'

export type { ColdSegmentRef } from './captured-cold-file.js'

const maxMembers = 256
const directory = `CREATE TABLE IF NOT EXISTS captured_cold_segments (
  session_id TEXT NOT NULL, epoch TEXT NOT NULL, first_sequence INTEGER NOT NULL,
  sequences TEXT NOT NULL, digest TEXT NOT NULL, intent TEXT NOT NULL, file_bytes INTEGER NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('reserved','cold','inline')),
  PRIMARY KEY(session_id,epoch,first_sequence)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS captured_warmed_segments ON captured_cold_segments(session_id,epoch,first_sequence)
    WHERE phase<>'cold'`
const has = (db: DatabaseSync, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)

type Member = {
  sequence: number; record_id: string; revision: string; timeline_revision: number; item_json: Uint8Array
  first_sequence: number; raw_bytes: number; created_at: number
}
type Selected = Member & { original: Buffer; summaryRevision: string }
export type ColdSegment = NonNullable<ReturnType<typeof packFrames>> & {
  members: Selected[]; cut: number; frameBytes: number; registrationBytes: number
}

const toolFields = new Set<string>([
  'id', 'agentSessionId', 'kind', 'source', 'status', 'createdAt', 'updatedAt', 'title',
  'content', 'contentEligibility', 'eventName', 'toolName', 'toolInput', 'toolOutput', 'conversation'
] satisfies (keyof AgentTimelineItem)[])

export function coldSummaryRevision(original: AgentTimelineItem, item: AgentTimelineItem) {
  if (item.kind !== 'tool_call' || (item.status !== 'complete' && item.status !== 'failed') || item.source === 'user' ||
      Object.keys(original).some(key => !toolFields.has(key)) ||
      Object.keys(original.conversation ?? {}).some(key => key !== 'invocations' && key !== 'nativeInvocationScope')) return
  return conversationRevision(capturedConversationProcessHeader(item))
}

function eligible(id: string, row: Member) {
  if (isColdFrame(row.item_json)) return
  const body = decodeCapturedFrame(row.item_json, row.revision)
  const original = JSON.parse(body.toString('utf8'))
  const item = normalizeAgentTimelineItem(original)
  const summaryRevision = coldSummaryRevision(original, item)
  if (summaryRevision && item.agentSessionId === id && item.id === row.record_id && item.createdAt === row.created_at &&
    body.length === row.raw_bytes && conversationRevision(item) === row.revision) return { body, summaryRevision }
}

// An unavailable segment must not take away the folded event. Require the
// original version's own readable summary only for a new handover, never for
// warming or reclaiming an already retained segment.
export function coldSummaryReader(db: DatabaseSync) {
  if (!has(db, 'captured_process_headers')) return
  const read = db.prepare(`SELECT header_json FROM captured_process_headers
    WHERE session_id=? AND epoch=? AND sequence=? AND record_id=? AND revision=? AND header_revision=?
      AND octet_length(header_json) BETWEEN 1 AND ${maxFrameBytes}`)
  return (sessionId: string, epoch: string, row: Pick<Member, 'sequence' | 'record_id' | 'revision'>, expected: string) => {
    const value = read.get(sessionId, epoch, row.sequence, row.record_id, row.revision, expected)?.header_json
    try {
      const json = value instanceof Uint8Array ? decodeCapturedFrame(value, expected).toString('utf8') : value
      return typeof json === 'string' && conversationRevision(JSON.parse(json)) === expected
    } catch { return false }
  }
}

function stream(db: DatabaseSync, id: string) {
  return db.prepare(`SELECT incarnation, s.epoch, s.sequence, c.after_sequence AS cut FROM identity
    CROSS JOIN captured_streams s JOIN captured_retirement_cuts c USING(session_id,epoch)
    WHERE s.session_id=? AND s.state='ready' AND typeof(c.after_sequence)='integer'
      AND c.after_sequence BETWEEN 0 AND s.sequence`).get(id) as
    { incarnation: string; epoch: string; sequence: number; cut: number } | undefined
}

function readHead(db: DatabaseSync) {
  return db.prepare(`SELECT v.sequence,v.record_id,v.revision,v.timeline_revision,v.item_json,
    h.first_sequence,f.raw_bytes,f.created_at FROM captured_record_versions v
    JOIN captured_tool_frames f USING(session_id,epoch,sequence)
    JOIN captured_record_heads h USING(session_id,epoch,record_id)
    WHERE v.session_id=? AND v.epoch=? AND v.sequence=? AND typeof(v.item_json)='blob'
      AND octet_length(v.item_json)<=? AND h.latest_sequence=v.sequence AND h.kind='tool_call'
      AND h.activity=0 AND h.first_sequence BETWEEN 1 AND v.sequence`)
}

// Bound the indexed walk before eligibility checks. Nothing here creates a
// directory or takes the Store writer. The caller selects a retired Session.
export function prepareColdSegment(db: DatabaseSync, sessionId: string, throughSequence: number, afterSequence = 0):
  { nextSequence: number | null; segment?: ColdSegment } {
  const done = { nextSequence: null }
  if (!has(db, 'captured_tool_frames') || !has(db, 'captured_retirement_cuts')) return done
  const current = stream(db, sessionId)
  if (!current) return done
  const { epoch, cut, incarnation } = current
  const readable = coldSummaryReader(db)
  if (!readable) return done
  const window = db.prepare(`SELECT sequence FROM captured_tool_frames WHERE session_id=? AND epoch=?
    AND sequence>? AND sequence<=? ORDER BY sequence LIMIT ?`).all(sessionId, epoch,
    Math.max(cut, afterSequence), Math.min(throughSequence, current.sequence), maxMembers + 1)
  const get = readHead(db)
  const members: Selected[] = []
  let frameBytes = 0, rawBytes = 0, cursor = afterSequence, nextSequence: number | null = null
  for (const [i, { sequence }] of window.entries()) {
    if (i === maxMembers || rawBytes > 8 * segmentLimit - maxFrameBytes || frameBytes > segmentLimit - maxFrameBytes) {
      nextSequence = cursor
      break
    }
    cursor = Number(sequence)
    const row = get.get(sessionId, epoch, cursor, maxFrameBytes) as Member | undefined
    if (!row) continue
    rawBytes += row.raw_bytes
    const candidate = eligible(sessionId, row)
    if (!candidate) continue
    if (!readable(sessionId, epoch, row, candidate.summaryRevision)) continue
    members.push({ ...row, original: candidate.body, summaryRevision: candidate.summaryRevision })
    frameBytes += row.item_json.length
  }
  const pageSize = Number(db.prepare('PRAGMA page_size').get()!.page_size)
  if (frameBytes < 2 * pageSize) return { nextSequence }
  const packed = packFrames(db, incarnation, sessionId, epoch, members)
  if (!packed || frameBytes < packed.data.length + members.length * locatorBytes + pageSize) return { nextSequence }
  return { nextSequence, segment: { ...packed, members, cut, frameBytes, registrationBytes: 0 } }
}

function usedBytes(db: DatabaseSync) {
  return Number(db.prepare(`SELECT page_size*(page_count-freelist_count) AS used
    FROM pragma_page_size,pragma_page_count,pragma_freelist_count`).get()!.used)
}

const skipped = { frames: 0, frameBytes: 0, locatorBytes: 0, segmentBytes: 0, reusableBytes: 0, allocatedBytes: 0 }

function checkOwner(db: DatabaseSync, segment: ColdSegment) {
  const current = stream(db, segment.sessionId)
  if (!db.isTransaction || !current || current.incarnation !== segment.incarnation || current.epoch !== segment.epoch ||
      current.cut !== segment.cut || segment.path !== coldPath(db, segment.digest)) coldUnavailable()
  return current.sequence
}

const matching = `session_id=? AND epoch=? AND first_sequence=? AND sequences=? AND digest=? AND intent=? AND file_bytes=?`
function key(ref: ColdSegmentRef) {
  return [ref.sessionId, ref.epoch, ref.sequences[0]!, JSON.stringify(ref.sequences), ref.digest, ref.intent, ref.fileBytes]
}

// The Store commits and confirms this transaction before any file creation.
// After a crash, the original Session owns both the live frames and the
// exact private name that may have been written by the interrupted writer.
export function registerColdSegment(db: DatabaseSync, segment: ColdSegment) {
  checkOwner(db, segment)
  if (lstatSync(segment.path, { throwIfNoEntry: false })) coldUnavailable()
  const before = usedBytes(db)
  db.exec(directory)
  if (db.prepare("INSERT INTO captured_cold_segments VALUES (?,?,?,?,?,?,?,'reserved')").run(...key(segment)).changes !== 1)
    coldUnavailable()
  segment.registrationBytes = Math.max(0, usedBytes(db) - before)
}

// Caller holds the original writer in a later transaction. Losing the
// registration race aborts before file I/O. Count both transactions' pages.
export function publishColdSegment(db: DatabaseSync, segment: ColdSegment) {
  const { members, data, frameBytes } = segment
  const through = checkOwner(db, segment)
  if (!has(db, 'captured_cold_segments')) coldUnavailable()
  const before = usedBytes(db) - segment.registrationBytes
  db.exec('SAVEPOINT captured_cold_publish')
  let keep = false
  try {
    const owned = db.prepare(`UPDATE captured_cold_segments SET phase='cold' WHERE ${matching} AND phase='reserved'`)
    if (owned.run(...key(segment)).changes !== 1) coldUnavailable()
    stage(db, segment, through)
    const reusableBytes = before - usedBytes(db)
    if (reusableBytes <= data.length) return skipped
    const cache = persistSegment(segment)
    const { allocatedBytes } = cache
    if (!allocatedBytes || reusableBytes <= allocatedBytes) return skipped
    // Verify every stored locator through the production reader, byte for byte.
    const stored = originals(db, segment)
    if (stored.length !== members.length) coldUnavailable()
    for (const [i, row] of stored.entries()) {
      const member = members[i]!
      if (row.sequence !== member.sequence || !(row.item_json instanceof Uint8Array) ||
          !referencesSegment(row.item_json, segment) ||
          !member.original.equals(resolveColdBody(db, row.item_json, member.revision, cache))) coldUnavailable()
    }
    keep = true
    return { frames: members.length, frameBytes, locatorBytes: members.length * locatorBytes,
      segmentBytes: data.length, reusableBytes, allocatedBytes }
  } finally {
    if (db.isTransaction) {
      if (!keep) db.exec('ROLLBACK TO captured_cold_publish')
      db.exec('RELEASE captured_cold_publish')
    }
  }
}

function stage(db: DatabaseSync, segment: ColdSegment, through: number) {
  const { sessionId, epoch, members, cut, sequences, locators } = segment
  const get = readHead(db)
  const readable = coldSummaryReader(db)
  if (!readable) coldUnavailable()
  const put = db.prepare(`UPDATE captured_record_versions SET item_json=? WHERE session_id=? AND epoch=? AND sequence=?
    AND record_id=? AND revision=? AND timeline_revision=? AND item_json=?`)
  for (const [i, member] of members.entries()) {
    const seq = member.sequence
    const row = get.get(sessionId, epoch, seq, maxFrameBytes)
    if (!row || seq <= cut || seq > through || seq !== sequences[i] || row.first_sequence !== member.first_sequence ||
        row.raw_bytes !== member.raw_bytes || row.created_at !== member.created_at ||
        !readable(sessionId, epoch, member, member.summaryRevision) ||
        put.run(locators[i]!, sessionId, epoch, seq, member.record_id, member.revision,
          member.timeline_revision, member.item_json).changes !== 1) coldUnavailable()
  }
}

export function collectColdSegments(db: DatabaseSync, sessionId?: string, limit = -1, warmedOnly = false): ColdSegmentRef[] {
  if (!has(db, 'captured_cold_segments')) return []
  const selected = sessionId === undefined ? [] : [sessionId]
  const rows = db.prepare(`SELECT * FROM captured_cold_segments CROSS JOIN identity
    WHERE ${selected.length ? 'session_id=?' : '1'} ${warmedOnly ? "AND phase<>'cold'" : ''}
    ORDER BY session_id,epoch,first_sequence LIMIT ?`).all(...selected, limit)
  return rows.map(row => {
    const sequences: number[] = JSON.parse(String(row.sequences))
    const digest = String(row.digest), intent = String(row.intent), fileBytes = Number(row.file_bytes)
    if (!/^[a-f0-9]{64}$/.test(intent) || !Number.isSafeInteger(fileBytes) || fileBytes <= 32 || fileBytes > segmentLimit)
      coldUnavailable()
    if (!Array.isArray(sequences) || !sequences.length || sequences.length > maxMembers || sequences[0] !== row.first_sequence ||
        sequences.some((n, i) => !Number.isSafeInteger(n) || n <= (sequences[i - 1] ?? 0))) coldUnavailable()
    return { incarnation: String(row.incarnation), sessionId: String(row.session_id), epoch: String(row.epoch), sequences, intent, fileBytes, digest, path: coldPath(db, digest) }
  })
}

// The ordered membership survives partial cleanRecord batches. Query only
// these primary keys, including when a first publication was rolled back.
function originals(db: DatabaseSync, ref: ColdSegmentRef) {
  const rows = db.prepare(`SELECT v.sequence,v.record_id,v.revision,v.item_json,f.raw_bytes,f.created_at FROM json_each(?) m
    CROSS JOIN captured_record_versions v ON v.session_id=? AND v.epoch=? AND v.sequence=m.value
    LEFT JOIN captured_tool_frames f USING(session_id,epoch,sequence) ORDER BY m.key`)
    .all(JSON.stringify(ref.sequences), ref.sessionId, ref.epoch)
  // Only an explicit, ongoing deletion of this exact Session may have
  // removed some of the versions ahead of the segment cleanup batch.
  if (rows.length !== ref.sequences.length && (!has(db, 'retired_sessions') ||
      !db.prepare(`SELECT 1 FROM retired_sessions WHERE id=? AND json_extract(json,'$.recordDeletion.phase')='pending'`)
        .get(ref.sessionId))) coldUnavailable()
  return rows
}

function state(db: DatabaseSync, ref: ColdSegmentRef) {
  const row = db.prepare(`SELECT phase FROM captured_cold_segments WHERE ${matching}`).get(...key(ref))
  if (!row) coldUnavailable()
  return row.phase
}

// Deletion may already have removed some rows, and retired bodies lose their
// frame index. Any surviving replacement must still decode at the original
// revision before we release the alternative copy or seal an inline backup.
function referenced(db: DatabaseSync, ref: ColdSegmentRef, phase: unknown) {
  for (const row of originals(db, ref)) {
    if (row.item_json === 'null' && row.raw_bytes === null) continue
    if (phase === 'cold') return true
    if (!(row.item_json instanceof Uint8Array) || !eligible(ref.sessionId, row as Member)) coldUnavailable()
  }
  return false
}

export function removeUnusedColdSegments(db: DatabaseSync, refs: ColdSegmentRef[]) {
  for (const ref of refs) {
    if (ref.path !== coldPath(db, ref.digest) ||
        db.prepare('SELECT incarnation FROM identity').get()?.incarnation !== ref.incarnation) coldUnavailable()
    const phase = state(db, ref)
    if (!referenced(db, ref, phase)) unlinkSegment(ref, phase === 'reserved')
  }
}

export function forgetColdSegments(db: DatabaseSync, refs: ColdSegmentRef[]) {
  for (const ref of refs) {
    if (!db.isTransaction || referenced(db, ref, state(db, ref))) coldUnavailable()
    if (db.prepare(`DELETE FROM captured_cold_segments WHERE ${matching}`).run(...key(ref)).changes !== 1) coldUnavailable()
  }
}

// Backup only changes the private snapshot. In-place warming leaves the
// directory as a retryable GC queue until after confirmed SQLite publication.
export function warmColdFrames(db: DatabaseSync, sessionId?: string, sourcePath?: string, limit = -1) {
  const refs = collectColdSegments(db, sessionId, limit)
  if (!refs.length) return 0
  if (!db.isTransaction) coldUnavailable()
  const put = db.prepare(`UPDATE captured_record_versions SET item_json=? WHERE session_id=? AND epoch=?
    AND sequence=? AND revision=? AND item_json=?`)
  let frames = 0
  for (const ref of refs) {
    const rows = originals(db, ref).filter(row => row.item_json !== 'null' || row.raw_bytes !== null)
    if (state(db, ref) !== 'cold') continue
    const cache = rows.length ? warmSegment(db, ref, sourcePath) : undefined
    for (const row of rows) {
      const body = row.item_json
      if (!(body instanceof Uint8Array) || !referencesSegment(body, ref)) coldUnavailable()
      const revision = String(row.revision)
      const original = resolveColdBody(db, body, revision, cache, sourcePath)
      if (original.length !== row.raw_bytes) coldUnavailable()
      const frame = compressCapturedFrame(original, revision)
      if (!original.equals(decodeCapturedFrame(frame, revision))) coldUnavailable()
      if (put.run(frame, ref.sessionId, ref.epoch, row.sequence!, row.revision!, body).changes !== 1) coldUnavailable()
      frames++
    }
    if (db.prepare(`UPDATE captured_cold_segments SET phase='inline' WHERE ${matching}`).run(...key(ref)).changes !== 1)
      coldUnavailable()
  }
  if (sourcePath !== undefined) forgetColdSegments(db, refs)
  return frames
}
