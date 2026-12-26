import { configureSessionDatabase } from './agent-session-database.js'
import { capturedBodyBytes, decodeCapturedFrame, encodeCapturedBody, capturedFrameWriter, parseCapturedBody, retireCapturedFrame } from './captured-body.js'
import { encodeHeader } from './captured-header-repack.js'
import { capturedOrderWriteMode } from './captured-order-format.js'
import { coldUnavailable, isColdFrame, type ColdFrameCache } from './captured-cold-file.js'
import { encodeCapturedDirectoryItem } from './session-directory-store.js'
import { mintObjectId } from './object-id.js'
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { AgentMuxError } from './errors.js';
import { CONVERSATION_DEFAULT_READ_BYTES } from './conversation-changes.js'
import { conversationRevision } from './conversation-stream.js';
import { canReadCapturedProcessHeader, capturedConversationProcessHeader, type CapturedConversationProcessHeader } from './conversation-process-detail.js'
import { CAPTURE_ORDER_UNAVAILABLE, capturedOrderUpdate, canRetireCapturedVersion, capturedOrderCut, hasCapturedOrderSeed, selectCapturedOrder, type CapturedOrderMaintenance } from './captured-history-order.js'
import { capturedOrderWork, capturedOrderTimes, type CapturedOrderPosition, type CapturedProcessVersion,
  type ConversationVersion, type CapturedConversationPage, type CapturedHistoryOpening, type CapturedInputProjection, type CapturedNonInput, type CapturedUserPage } from './captured-history-contract.js'
import { normalizeAgentTimelineItem } from './session-timeline.js';
import { applyNormalizedTimelineMutation, MAX_TIMELINE_ITEMS_PER_WINDOW, TIMELINE_ACTIVITY_STATE_KIND, timelineItemKinds } from './session-timeline-reducer.js';
import { parseAgentInputJournalCut, type AgentInputJournalCut } from './agent-input-conversation.js'
import type { AgentCapturedTimelinePage, AgentCapturedTimelineRead, AgentCapturedTimelineRecord, AgentCapturedTimelineStream, AgentTimelineCommit, AgentTimelineItem, AgentTimelineItemKind, AgentTimelineMutation, AgentTimelinePreview } from './types.js';
export { capturedOrderTimes, capturedOrderWork, readCapturedProcessHistory, readCommittedCapturedRecord,
  readCapturedHistoryOpening, readConversationDuringCapturedWrite, type CapturedConversationPage,
  type CapturedHistoryOpening, type CapturedProcessVersion } from './captured-history-contract.js'

// These are tables in the original Session database, under its original transaction/flock.
// Original headers survive body retirement. Heads and recent windows are indexes/queries.
// Each Session has just one captured_streams row. Its epoch is immutable, and
// cleanRecord removes heads and versions before the stream. Check the epoch
// on the original rows. The directory itself is the first-sequence index.
// The virtual rowid is the address used by older Session-scoped deletion
// batches. It takes no space and is not a cross-Session identity.
// The head indexes grow in insertion order and support
// reverse seeks for newest-first pages. Keep record_id even for exact reads:
// a revision may recur many times on a different record from the requested one.
export const capturedHistorySchema = `
 CREATE TABLE IF NOT EXISTS captured_streams (
  session_id TEXT PRIMARY KEY, epoch TEXT NOT NULL, sequence INTEGER NOT NULL,
  revision INTEGER NOT NULL, state TEXT NOT NULL, origin TEXT NOT NULL,
  gaps_json TEXT NOT NULL, source_witness TEXT, import_ack TEXT, import_index INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS captured_record_heads (
  session_id TEXT NOT NULL, epoch TEXT NOT NULL, record_id TEXT NOT NULL,
  first_sequence INTEGER NOT NULL, latest_sequence INTEGER NOT NULL,
  kind TEXT NOT NULL, activity INTEGER NOT NULL,
  rowid TEXT GENERATED ALWAYS AS (epoch || ':' || first_sequence) VIRTUAL,
  PRIMARY KEY(session_id,epoch,first_sequence), UNIQUE(session_id,epoch,record_id)) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS captured_recent ON captured_record_heads(session_id,epoch,activity,kind,first_sequence);
 CREATE TABLE IF NOT EXISTS captured_record_versions (
  session_id TEXT NOT NULL, epoch TEXT NOT NULL, sequence INTEGER NOT NULL,
  record_id TEXT NOT NULL, revision TEXT NOT NULL, timeline_revision INTEGER NOT NULL,
  item_json TEXT NOT NULL, PRIMARY KEY(session_id,epoch,sequence));
 CREATE INDEX IF NOT EXISTS captured_record_version ON captured_record_versions(session_id,record_id,sequence DESC);
 CREATE INDEX IF NOT EXISTS captured_exact_version ON captured_record_versions(session_id,record_id,revision,sequence);
`;
type StreamRow = {
  epoch: string;
  sequence: number;
  revision: number;
  state: string;
  origin: AgentCapturedTimelineStream['origin'];
  gaps_json: string;
  source_witness: string | null;
  import_ack: string | null;
  import_index: number;
};
type RetiredSummary = Pick<CapturedProcessVersion, 'recordId' | 'sequence' | 'revision'>
export type CapturedProcessRepair = (epoch: string, version: CapturedProcessVersion | RetiredSummary) => void

const processHeaderTable = `CREATE TABLE IF NOT EXISTS captured_process_headers (
  session_id TEXT NOT NULL, epoch TEXT NOT NULL, sequence INTEGER NOT NULL,
  record_id TEXT NOT NULL, revision TEXT NOT NULL, header_json TEXT NOT NULL, header_revision TEXT NOT NULL,
  PRIMARY KEY(session_id,epoch,sequence))`

type HeaderStorage = 'text' | 'compact' | 'progress'
export type CapturedMaintenance = CapturedOrderMaintenance & { retired?: RetiredSummary; headerStorage: HeaderStorage }

// Only a failed projection or a selected historical gap can supply a hint. Do
// not scan the much larger set of ordinary retirements to find rare misses.
export class RetiredProcessHeaders {
  private readonly pending: Array<RetiredSummary & { incarnation: string; id: string; epoch: string }> = []

  remember(db: DatabaseSync, id: string, epoch: string, version: RetiredSummary) {
    if (this.pending.length >= 2 || this.pending.some(v => v.id === id && v.epoch === epoch && v.sequence === version.sequence)) return
    try {
      const incarnation = db.prepare('SELECT incarnation FROM identity').get()?.incarnation
      if (typeof incarnation === 'string') this.pending.push({ ...version, incarnation, id, epoch })
    } catch { /* A maintenance hint cannot take the original read or commit away. */ }
  }

  take() {
    const candidate = this.pending.shift()
    if (!candidate) return
    return (db: DatabaseSync) => {
      const { incarnation, id, epoch, sequence, recordId, revision } = candidate
      // A restored body, another incarnation, or a mismatched successor
      // invalidates the hint. Keep the original rows and all ordering facts.
      db.prepare(`DELETE FROM captured_process_headers AS p
        WHERE p.session_id=? AND p.epoch=? AND p.sequence=? AND p.record_id=? AND p.revision=?
          AND (SELECT incarnation FROM identity)=?
          AND EXISTS (SELECT 1 FROM captured_record_versions v
            JOIN captured_streams s USING (session_id,epoch)
            JOIN captured_retirement_cuts c USING (session_id,epoch)
            JOIN captured_record_heads h USING (session_id,epoch,record_id)
            CROSS JOIN captured_record_versions n ON n.session_id=h.session_id AND n.epoch=h.epoch
              AND n.sequence=h.latest_sequence AND n.record_id=h.record_id
            WHERE v.session_id=p.session_id AND v.epoch=p.epoch AND v.sequence=p.sequence
              AND v.record_id=p.record_id AND v.revision=p.revision AND v.item_json='null'
              AND s.state='ready' AND typeof(c.after_sequence)='integer' AND c.after_sequence>=0
              AND v.sequence>c.after_sequence AND h.first_sequence<=v.sequence
              AND n.sequence>v.sequence AND n.sequence<=s.sequence AND octet_length(n.item_json)>4)`)
        .run(id, epoch, sequence, recordId, revision, incarnation)
    }
  }
}

// A short live invocation cannot move to a cold segment. Its inline original
// fits the minimum public read budget, including when stored as a Zstd frame.
// Without reader admission, keep text summaries for larger originals and
// frames that could turn cold. A missing segment must leave a readable header.
const inlineHeaderBudget = 4096

function headerStorage(item: AgentTimelineItem, body: unknown, inlineFrameBytes?: number): HeaderStorage {
  const text = typeof body === 'string'
  const small = text ? body.length <= inlineHeaderBudget && Buffer.byteLength(body) <= inlineHeaderBudget
    : inlineFrameBytes !== undefined && inlineFrameBytes <= inlineHeaderBudget
  if (!small) return 'text'
  if (item.kind === 'tool_call' && item.status === 'streaming' && item.conversation?.invocations?.length) return 'progress'
  return text ? 'compact' : 'text'
}

function headerText(value: unknown, revision: string) {
  if (value instanceof Uint8Array) return decodeCapturedFrame(value, revision).toString('utf8')
  return String(value)
}

function putProcessHeader(db: DatabaseSync, id: string, epoch: string, sequence: number, recordId: string,
  revision: string, header: CapturedConversationProcessHeader, summaryRevision: string, compact?: boolean) {
  const json = JSON.stringify(header)
  // A replay or a repair can meet a valid projection from either writer.
  // Compare the decoded representation without recompressing or converting it.
  if (compact === undefined) {
    const current = db.prepare(`SELECT header_json FROM captured_process_headers WHERE session_id=? AND epoch=?
      AND sequence=? AND record_id=? AND revision=? AND header_revision=?`)
      .get(id, epoch, sequence, recordId, revision, summaryRevision)
    try {
      if (current && headerText(current.header_json, summaryRevision) === json) return
    } catch { /* Repair damaged derived bytes using the verified original. */ }
  }
  db.prepare(`INSERT INTO captured_process_headers VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(session_id,epoch,sequence) DO UPDATE SET record_id=excluded.record_id,revision=excluded.revision,
    header_json=excluded.header_json,header_revision=excluded.header_revision
    WHERE record_id<>excluded.record_id OR revision<>excluded.revision OR header_json<>excluded.header_json
      OR header_revision<>excluded.header_revision`)
    .run(id, epoch, sequence, recordId, revision, compact ? encodeHeader(json, summaryRevision) : json, summaryRevision)
}

/** The read snapshot has closed. Recheck original membership and retirement under the derived writer. */
export function repairCapturedProcessHeaders(db: DatabaseSync, id: string, epoch: string, versions: readonly CapturedProcessVersion[]) {
  db.exec('BEGIN IMMEDIATE')
  db.exec(processHeaderTable)
  const live = db.prepare(`SELECT 1 FROM captured_record_versions WHERE session_id=? AND epoch=? AND sequence=?
    AND record_id=? AND revision=? AND octet_length(item_json)>4`)
  for (const v of versions) {
    if (live.get(id, epoch, v.sequence, v.recordId, v.revision))
      putProcessHeader(db, id, epoch, v.sequence, v.recordId, v.revision, v.processHeader, v.summaryRevision)
  }
  db.exec('COMMIT')
}

function admitsToolHeader(db: DatabaseSync) {
  try { return capturedOrderWriteMode(db) === 'checkpoints-v1' }
  catch { return false } // An unavailable ordering projection still permits the text summary.
}

function updateProcessHeader(db: DatabaseSync, { id, stream, version, retired, change, headerStorage }: CapturedMaintenance, eligible: boolean) {
  const { sequence, revision, item } = version
  db.exec(processHeaderTable)
  if (retired) db.prepare('DELETE FROM captured_process_headers WHERE session_id=? AND epoch=? AND sequence=?')
    .run(id, stream.epoch, retired.sequence)
  if (eligible) {
    const header = capturedConversationProcessHeader(item)
    const compact = change && (headerStorage === 'compact' || item.kind === 'tool_call' && admitsToolHeader(db))
    putProcessHeader(db, id, stream.epoch, sequence, item.id, revision, header, conversationRevision(header), compact)
  }
}

// The original commit is already durable. Share one derived journal and sync,
// but roll a statement failure back to its own projection before continuing.
export function maintainCapturedProjections(db: DatabaseSync, work: CapturedMaintenance,
  withProjection: (write: (projection: DatabaseSync) => void) => void, cleanup: RetiredProcessHeaders,
  pack?: (db: DatabaseSync) => void): void {
  const { id, stream, version, retired } = work
  const headerUnavailable = 'AGENT_CONVERSATION_PROCESS_HEADER_UNAVAILABLE'
  const cleanupFailed = 'AGENT_CAPTURE_HEADER_CLEANUP_FAILED'
  function warn(cause: unknown, code: string) {
    const detail = cause instanceof AgentMuxError && cause.detail ? cause.detail : String(cause)
    const message = code === cleanupFailed ? 'Retired process summary cleanup failed'
      : `Captured projection unavailable for ${id} at ${stream.epoch}/${version.sequence}`
    process.emitWarning(`${message}: ${detail}`, { code })
  }
  let order: ReturnType<typeof capturedOrderUpdate>
  try { order = capturedOrderUpdate(db, work) } catch (cause) { warn(cause, CAPTURE_ORDER_UNAVAILABLE) }
  const live = work.headerStorage === 'progress'
  const eligible = canReadCapturedProcessHeader(version.item) && !live
  const header = retired !== undefined || eligible
  // A legacy stream may still have no ordering index. A changed live tool
  // must keep its opportunity to publish a prepared pack or a cleanup hint.
  if (!order && !header && !(live && work.change)) return
  let headerCommitted = false
  try {
    withProjection(projection => {
      configureSessionDatabase(projection)
      function apply(name: string, write: (db: DatabaseSync) => void, code: string) {
        if (!projection.isTransaction) projection.exec('BEGIN')
        projection.exec('SAVEPOINT ' + name)
        try {
          write(projection)
          projection.exec('RELEASE ' + name)
          return true
        }
        catch (cause) {
          warn(cause, code)
          if (projection.isTransaction) projection.exec('ROLLBACK TO ' + name + '; RELEASE ' + name)
          return false
        }
      }
      // Share this existing post-commit journal. Run first so even a whole-transaction
      // rollback during optional packing cannot undo either projection.
      const clean = work.change && version.item.kind === 'tool_call' && !version.item.inputOrigin && cleanup.take()
      if (clean) apply('clean_retired_header', clean, cleanupFailed)
      if (pack) apply('pack_captured_frames', pack, 'AGENT_CAPTURE_COMPRESSION_FAILED')
      const ordered = order && apply('advance_captured_order', order, CAPTURE_ORDER_UNAVAILABLE) ? order : undefined
      let headerApplied = false
      if (header) {
        headerApplied = apply('write_process_header', db => updateProcessHeader(db, work, eligible), headerUnavailable)
        // SQLITE_FULL and RAISE(ROLLBACK) can undo the entire transaction.
        // Reapply only a previously successful sibling after confirmed rollback.
        if (ordered && !projection.isTransaction) apply('advance_captured_order', ordered, CAPTURE_ORDER_UNAVAILABLE)
      }
      if (projection.isTransaction) {
        projection.exec('COMMIT')
        headerCommitted = headerApplied
      }
    })
  } catch (cause) {
    if (order) warn(cause, CAPTURE_ORDER_UNAVAILABLE)
    if (header) warn(cause, headerUnavailable)
  }
  if (retired && !headerCommitted) cleanup.remember(db, id, stream.epoch, retired)
}

export function capturedStream(db: DatabaseSync, id: string): StreamRow | undefined {
  return db.prepare('SELECT * FROM captured_streams WHERE session_id=?').get(id) as StreamRow | undefined;
}
export function beginCapturedStream(db: DatabaseSync, id: string, witness: string | null): StreamRow {
  db.prepare("INSERT OR IGNORE INTO captured_streams VALUES (?,?,0,0,'preparing',?,'[]',?,NULL,0)")
    .run(id, mintObjectId(), witness === null ? 'beginning' : 'retained-prefix', witness);
  return capturedStream(db, id)!;
}
export function readyCapturedStream(db: DatabaseSync, id: string, witness: string | null, revision: number, gaps: AgentCapturedTimelineStream['gaps']): void {
  const stream = capturedStream(db, id)!;
  if (stream.source_witness !== witness)
    throw new AgentMuxError('Original captured source changed during handover.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED');
  db.prepare("UPDATE captured_streams SET state='ready',revision=?,gaps_json=?,import_ack=? WHERE session_id=?")
    .run(revision, JSON.stringify(gaps), witness ?? 'new-stream', id);
}
function accepted(db: DatabaseSync, id: string): StreamRow {
  const row = capturedStream(db, id);
  if (!row || row.state !== 'ready')
    throw new AgentMuxError('Captured history handover is unconfirmed; retain the original read and retry.', 'AGENT_SESSION_HISTORY_CAPTURE_UNCONFIRMED');
  return row;
}
const missingColdBody = Symbol('missingColdBody')
const missingProcessFrame = Symbol('missingProcessFrame')

function versionHeader(row: Record<string, unknown>) {
  return { firstSequence: Number(row.first_sequence), sequence: Number(row.sequence), revision: String(row.revision) }
}

function unavailableProcessFrame(row: Record<string, unknown>) {
  return { ...versionHeader(row), item: null, recordId: String(row.record_id), [missingProcessFrame]: true }
}

function versionDecoder(db: DatabaseSync, onInlineFrame?: (rawBytes: number) => void) {
  // A single selected page can share a block. A new read must recheck the file.
  const cache: ColdFrameCache = {}
  return (row: Record<string, unknown>): AgentCapturedTimelineRecord & { [missingColdBody]?: true } => {
    const header = versionHeader(row), body = row.item_json
    if (body === 'null' || body === null) return { ...header, item: null, recordId: String(row.record_id) }
    try {
      return { ...header, item: normalizeAgentTimelineItem(parseCapturedBody(db, row, cache, onInlineFrame)) }
    } catch (cause) {
      if (!(body instanceof Uint8Array) || !isColdFrame(body) ||
          !(cause instanceof AgentMuxError) || cause.code !== 'AGENT_CONVERSATION_VERSION_UNAVAILABLE') throw cause
      return { ...header, item: null, recordId: String(row.record_id), [missingColdBody]: true }
    }
  }
}
function requireHead(record: ConversationVersion) {
  if (!('item' in record) || record.item === null) throw new AgentMuxError('The current captured head body is unavailable. Retain its original stream.', 'INVALID_AGENT_TIMELINE');
  return record;
}

function capturedHead(db: DatabaseSync, id: string, epoch: string, recordId: string, activityOnly = false) {
  const row = db.prepare(`SELECT v.*,h.first_sequence,h.kind,h.activity FROM captured_record_heads h LEFT JOIN captured_record_versions v
  ON v.session_id=h.session_id AND v.epoch=h.epoch AND v.record_id=h.record_id AND v.sequence=h.latest_sequence
  WHERE h.session_id=? AND h.epoch=? AND h.record_id=?${activityOnly ? ' AND h.activity=1' : ''}`).get(id, epoch, recordId);
  if (row === undefined) return undefined;
  let frameBytes: number | undefined
  const current = versionDecoder(db, bytes => { frameBytes = bytes })(row)
  if (current[missingColdBody]) coldUnavailable()
  const record = requireHead(current);
  if (record.item.id !== recordId || record.item.agentSessionId !== id)
    throw new AgentMuxError('The current captured head body disagrees with its original record identity.', 'INVALID_AGENT_TIMELINE');
  return { ...record, compressed: row.item_json instanceof Uint8Array, headerStorage: headerStorage(record.item, row.item_json, frameBytes), kind: row.kind, activity: row.activity };
}

export function hasCapturedActivity(db: DatabaseSync, id: string, epoch: string, recordId: string): boolean {
  return capturedHead(db, id, epoch, recordId, true)?.item.activityState !== undefined;
}
/** Read-local disclosure, never one persistent gap per retired version. */
export function capturedBodyGaps(records: readonly (ConversationVersion | CapturedNonInput)[]): AgentCapturedTimelineStream['gaps'] {
  if (!records.some(record => 'item' in record && record.item === null)) return []
  const cold = records.find(record => missingColdBody in record)
  if (cold) return [{ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE',
    message: `Original captured segment unavailable at sequence ${cold.sequence}. Retain the original positions, restore the segment and retry this read.` }]
  const frame = records.find(record => missingProcessFrame in record)
  if (frame) return [{ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE',
    message: `Original captured frame or length unconfirmed at sequence ${frame.sequence}. Retain the original positions, verify the frame and retry this read.` }]
  return [{ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE',
    message: 'Selected captured versions are unavailable because their bodies have retired. Their headers and positions remain. Later content cannot replace them.' }]
}
export function capturedStreamMetadata(db: DatabaseSync, id: string, cut?: number): AgentCapturedTimelineStream {
  const row = accepted(db, id), sequence = cut ?? row.sequence;
  const version = sequence === row.sequence ? row.revision : Number(db.prepare('SELECT timeline_revision FROM captured_record_versions WHERE session_id=? AND epoch=? AND sequence<=? ORDER BY sequence DESC LIMIT 1').get(id, row.epoch, sequence)?.timeline_revision ?? 0);
  return { epoch: row.epoch, sequence, revision: version, origin: row.origin, gaps: JSON.parse(row.gaps_json) };
}
export function commitCapturedMutation(db: DatabaseSync, mutation: AgentTimelineMutation, preparing = false,
  afterCommit?: (work: CapturedMaintenance) => void): AgentTimelineCommit {
  const id = mutation.agentSessionId, stream = preparing ? capturedStream(db, id)! : accepted(db, id);
  const recordId = mutation.type === 'update' ? mutation.itemId : mutation.item.id;
  const head = capturedHead(db, id, stream.epoch, recordId);
  const previous = head?.item;
  const items = previous ? [previous] : [];
  const next = applyNormalizedTimelineMutation(items, mutation);
  const changed = next !== items;
  const header = { epoch: stream.epoch, sequence: stream.sequence, revision: stream.revision, origin: stream.origin, gaps: JSON.parse(stream.gaps_json) };
  if (!changed) {
    afterCommit?.({ id, stream, version: head!, headerStorage: head!.headerStorage })
    return { agentSessionId: id, revision: stream.revision, changed: false, mutation, stream: header,
      position: { id: recordId, firstSequence: head!.firstSequence, sequence: head!.sequence, revision: head!.revision } };
  }
  if (!Number.isSafeInteger(stream.sequence + 1) || !Number.isSafeInteger(stream.revision + 1))
    throw new AgentMuxError('Captured stream sequence limit reached.', 'AGENT_TIMELINE_REVISION_LIMIT');
  const item = next[0]!, sequence = stream.sequence + 1, revision = stream.revision + 1, itemRevision = conversationRevision(item);
  let retirementAfter: number | undefined;
  if (!preparing) {
    // Keep the original stream's schema intact. One immutable cut belongs
    // to this original stream, under the same writer/SAVEPOINT as the new version.
    db.exec(`CREATE TABLE IF NOT EXISTS captured_retirement_cuts (
      session_id TEXT NOT NULL, epoch TEXT NOT NULL, after_sequence INTEGER NOT NULL,
      PRIMARY KEY(session_id,epoch))`);
    const cut = db.prepare('SELECT after_sequence FROM captured_retirement_cuts WHERE session_id=? AND epoch=?').get(id, stream.epoch);
    const after = cut ? cut.after_sequence : stream.sequence;
    if (typeof after !== 'number' || !Number.isSafeInteger(after) || after < 0 || after > stream.sequence)
      throw new AgentMuxError('The original captured retirement cut is unconfirmed. Retain its records.', 'AGENT_SESSION_HISTORY_CAPTURE_UNCONFIRMED');
    retirementAfter = after;
    if (!cut) db.prepare('INSERT INTO captured_retirement_cuts VALUES (?,?,?)').run(id, stream.epoch, retirementAfter);
  }
  if (item.inputOrigin) {
    initializeInputProjection(db)
    if (item.inputRef && item.inputSubmission && (item.inputSubmission.status === 'waiting' || item.inputSubmission.status === 'unknown' || item.inputSubmission.observation === 'owned'))
      db.prepare('INSERT INTO captured_input_pending VALUES (?,?,?) ON CONFLICT(session_id,record_id) DO UPDATE SET key_json=excluded.key_json').run(id, recordId, JSON.stringify(item.inputRef))
    else db.prepare('DELETE FROM captured_input_pending WHERE session_id=? AND record_id=?').run(id, recordId)
  } else if (previous?.inputOrigin) db.prepare('DELETE FROM captured_input_pending WHERE session_id=? AND record_id=?').run(id, recordId)
  const itemJson = encodeCapturedDirectoryItem(db, id, stream.epoch, item);
  // Free eligible overflow pages before allocating the replacement. The original
  // write transaction rolls the retirement back if the replacement cannot commit.
  const retire = head && retirementAfter !== undefined && head.sequence > retirementAfter &&
    canRetireCapturedVersion(db, id, stream, head)
  const body = preparing ? itemJson : encodeCapturedBody(item, itemJson, itemRevision, retire ? db : undefined)
  if (retire) {
    db.prepare("UPDATE captured_record_versions SET item_json='null' WHERE session_id=? AND epoch=? AND sequence=?")
      .run(id, stream.epoch, head.sequence);
    if (head.compressed) retireCapturedFrame(db, id, stream.epoch, head.sequence)
  }
  db.prepare('INSERT INTO captured_record_versions VALUES (?,?,?,?,?,?,?)')
    .run(id, stream.epoch, sequence, recordId, itemRevision, revision, body);
  const frameBytes = typeof body === 'string' ? undefined : Buffer.byteLength(itemJson)
  if (frameBytes !== undefined) capturedFrameWriter(db)(id, stream.epoch, sequence, frameBytes, item.createdAt)
  // Updating unchanged index columns still journals captured_recent on tool completion.
  const activity = Number(item.activityState !== undefined)
  const reclassify = head?.kind === item.kind && head.activity === activity ? '' : ',kind=excluded.kind,activity=excluded.activity'
  db.prepare(`INSERT INTO captured_record_heads VALUES (?,?,?,?,?,?,?) ON CONFLICT(session_id,epoch,record_id)
  DO UPDATE SET latest_sequence=excluded.latest_sequence${reclassify}`)
    .run(id, stream.epoch, recordId, sequence, sequence, item.kind, activity);
  db.prepare('UPDATE captured_streams SET sequence=?,revision=? WHERE session_id=?').run(sequence, revision, id);
  const firstSequence = head?.firstSequence ?? sequence
  afterCommit?.({ id, stream, version: { sequence, revision: itemRevision, firstSequence, item }, change: { previous },
    headerStorage: headerStorage(item, body, frameBytes),
    ...(retire && canReadCapturedProcessHeader(head.item)
      ? { retired: { sequence: head.sequence, recordId, revision: head.revision } } : {}) })
  return { agentSessionId: id, revision, changed: true, mutation, stream: { ...header, sequence, revision },
    position: { id: recordId, firstSequence, sequence, revision: itemRevision } };
}
export function readCapturedInputProjection(db: DatabaseSync, id: string, after = ''): CapturedInputProjection {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='captured_input_projection'").get()) return { cut: null, pending: [], next: null }
  const row = db.prepare('SELECT cut_json FROM captured_input_projection WHERE session_id=?').get(id)
  const pending = db.prepare('SELECT record_id,key_json FROM captured_input_pending WHERE session_id=? AND record_id>? ORDER BY record_id LIMIT 101').all(id, after)
  return { cut: row ? parseAgentInputJournalCut(JSON.parse(String(row.cut_json))) : null,
    pending: pending.slice(0, 100).map(row => ({ recordId: String(row.record_id), key: JSON.parse(String(row.key_json)) as import('./agent-prompt-condition.js').AgentPromptInputKey })),
    next: pending.length > 100 ? String(pending[99]!.record_id) : null }
}
function initializeInputProjection(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS captured_input_projection (session_id TEXT PRIMARY KEY, cut_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS captured_input_pending (session_id TEXT NOT NULL, record_id TEXT NOT NULL, key_json TEXT NOT NULL, PRIMARY KEY(session_id,record_id));`)
}
export function writeCapturedInputProjection(db: DatabaseSync, id: string, value: AgentInputJournalCut): void {
  initializeInputProjection(db)
  const cut = parseAgentInputJournalCut(value), row = db.prepare('SELECT cut_json FROM captured_input_projection WHERE session_id=?').get(id)
  const previous = row ? parseAgentInputJournalCut(JSON.parse(String(row.cut_json))) : null
  if (previous && (previous.queueId !== cut.queueId || previous.incarnation !== cut.incarnation)) throw new AgentMuxError('The original input projection journal changed.', 'AGENT_INPUT_READ_UNCONFIRMED')
  if (!previous || previous.sequence < cut.sequence) db.prepare('INSERT INTO captured_input_projection VALUES (?,?) ON CONFLICT(session_id) DO UPDATE SET cut_json=excluded.cut_json').run(id, JSON.stringify(cut))
}
function selectCapturedPage(db: DatabaseSync, id: string, input: AgentCapturedTimelineRead, processDetails?: 'deferred' | 'user-messages') {
  const stream = accepted(db, id), cut = input.throughSequence ?? stream.sequence, limit = input.limit ?? 100;
  if (input.epoch !== undefined && input.epoch !== stream.epoch || !Number.isSafeInteger(cut) || cut < 0 || cut > stream.sequence || !Number.isSafeInteger(limit) || limit < 1 || limit > 200 ||
    [input.beforeFirstSequence, input.afterSequence].some(v => v !== undefined && (!Number.isSafeInteger(v) || v < 0)) || input.recordRevision !== undefined && !input.recordId) {
    throw new AgentMuxError('Captured continuation does not identify this original stream/cut.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED');
  }
  const order = input.order
  if (order && (!Number.isSafeInteger(order.through) || order.through < 0 || order.through > cut))
    throw new AgentMuxError('Captured continuation does not identify this original stream/cut.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
  const ordered = order && selectCapturedOrder(db, id, stream, order.through, order.before, limit)
  const result = (rows: Record<string, unknown>[]) => {
    if (ordered && rows.length !== ordered.records.length)
      throw new AgentMuxError('A selected original captured version is missing.', 'AGENT_CONVERSATION_VERSION_UNAVAILABLE')
    const orderPage = ordered && { next: ordered.next,
      times: new Map(ordered.records.map(member => [member.first_sequence, member.recorded_at])) }
    return { cut, rows, limit, epoch: stream.epoch, orderPage }
  }
  let from: string, where: string, parameters: Array<number | string>
  if (order && ordered) {
    // Both projections materialize only these selected members at the body cut.
    from = `json_each(?) member CROSS JOIN captured_record_versions v
      ON v.session_id=? AND v.epoch=? AND v.sequence=(SELECT MAX(x.sequence) FROM captured_record_versions x
        WHERE x.session_id=? AND x.epoch=? AND x.record_id=json_extract(member.value,'$[0]') AND x.sequence<=?)
      CROSS JOIN captured_record_heads h ON h.session_id=v.session_id AND h.epoch=v.epoch AND h.record_id=v.record_id
        AND h.first_sequence=json_extract(member.value,'$[1]')`
    where = 'h.first_sequence<=? ORDER BY CAST(member.key AS INTEGER)'
    parameters = [JSON.stringify(ordered.records.map(member => [member.record_id, member.first_sequence])),
      id, stream.epoch, id, stream.epoch, cut, order.through]
  } else if (input.afterSequence !== undefined) {
    from = 'captured_record_versions v JOIN captured_record_heads h USING(session_id,epoch,record_id)'
    where = 'v.session_id=? AND v.epoch=? AND v.sequence>? AND v.sequence<=? ORDER BY v.sequence LIMIT ?'
    parameters = [id, stream.epoch, input.afterSequence, cut, limit + 1]
  } else if (input.recordId !== undefined && input.recordRevision !== undefined) {
    from = 'captured_record_versions v INDEXED BY captured_exact_version JOIN captured_record_heads h USING(session_id,epoch,record_id)'
    where = 'v.session_id=? AND v.epoch=? AND v.record_id=? AND v.revision=? AND v.sequence<=? ORDER BY v.sequence DESC LIMIT 1'
    parameters = [id, stream.epoch, input.recordId, input.recordRevision, cut]
  } else {
    from = `captured_record_heads h JOIN captured_record_versions v
      ON v.session_id=h.session_id AND v.epoch=h.epoch AND v.sequence=(SELECT MAX(x.sequence) FROM captured_record_versions x
        WHERE x.session_id=h.session_id AND x.epoch=h.epoch AND x.record_id=h.record_id AND x.sequence<=?)`
    where = `h.session_id=? AND h.epoch=? AND h.first_sequence<? ${input.recordId === undefined ? '' : 'AND h.record_id=?'}
      ORDER BY h.first_sequence DESC LIMIT ?`
    parameters = [cut, id, stream.epoch, Math.min(input.beforeFirstSequence ?? Number.MAX_SAFE_INTEGER, cut + 1),
      ...(input.recordId === undefined ? [] : [input.recordId]), limit + 1]
  }
  return result(selectCapturedVersions(db, from, where, sql => db.prepare(sql).all(...parameters), processDetails))
}

function selectCapturedVersions(db: DatabaseSync, from: string, where: string,
  query: (sql: string) => Record<string, unknown>[], processDetails?: 'deferred' | 'user-messages') {
  // All user messages are inline. Keep the original scan positions and the
  // literal retirement marker, even when the latest head changed kind.
  if (processDetails === 'user-messages')
    return query(`SELECT v.sequence,v.record_id,v.revision,h.first_sequence,
      CASE WHEN typeof(v.item_json)='text' AND (octet_length(v.item_json)<=4
        OR h.latest_sequence<>v.sequence OR h.kind='user_message') THEN v.item_json END AS item_json FROM ${from} WHERE ${where}`)
  let rows: Record<string, unknown>[] | undefined
  if (processDetails === 'deferred') {
    // A current non-process kind belongs to this version only at the exact latest sequence.
    // For any other version, inspect the SQLite record header before requesting original JSON.
    const selected = `v.sequence,v.record_id,v.revision,h.first_sequence,${capturedBodyBytes(db)} AS body_bytes,
      CASE WHEN (typeof(v.item_json)='text' AND octet_length(v.item_json)<=4)
        OR (h.latest_sequence=v.sequence AND h.kind NOT IN ('tool_call','lifecycle')) THEN v.item_json END AS item_json`
    try {
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='captured_process_headers'").get())
        rows = query(`SELECT ${selected},p.header_json,p.header_revision
          FROM ${from} LEFT JOIN captured_process_headers p ON p.session_id=v.session_id AND p.epoch=v.epoch
            AND p.sequence=v.sequence AND p.record_id=v.record_id AND p.revision=v.revision
          WHERE ${where}`)
    } catch { /* The original selection still owns the physical cost of recovery. */ }
    rows ??= query(`SELECT ${selected} FROM ${from} WHERE ${where}`)
  }
  return rows ?? query(`SELECT v.*,h.first_sequence FROM ${from} WHERE ${where}`)
}
function processVersionDecoder(db: DatabaseSync, id: string, epoch: string, remaining: number, repair?: CapturedProcessRepair) {
  const decode = versionDecoder(db)
  let originalQuery: StatementSync | undefined
  return (row: Record<string, unknown>): ConversationVersion => {
    const hasHeader = typeof row.header_json === 'string' || row.header_json instanceof Uint8Array
    if (row.item_json !== null) {
      const original = decode(row)
      if (row.item_json === 'null' && hasHeader) {
        repair?.(epoch, { sequence: original.sequence, recordId: String(row.record_id), revision: original.revision })
      }
      return original
    }
    const sequence = Number(row.sequence), recordId = String(row.record_id), revision = String(row.revision)
    if (hasHeader) {
      try {
        const header = JSON.parse(headerText(row.header_json, String(row.header_revision))) as CapturedConversationProcessHeader
        if (header.kind === 'captured' && header.item.agentSessionId === id && header.item.id === recordId &&
            conversationRevision(header) === row.header_revision)
          return { sequence, recordId, revision, firstSequence: Number(row.first_sequence), processHeader: header, summaryRevision: String(row.header_revision) }
      } catch { /* A damaged projection cannot take away the selected original. */ }
    }
    // Only a frame without its length index yields NULL here. Never spend an
    // unknown amount of the page budget or infer an old version's kind from
    // its current head. Keep this exact position and continue with neighbors.
    if (row.body_bytes === null) return unavailableProcessFrame(row)
    const firstSequence = Number(row.first_sequence), bodyBytes = Number(row.body_bytes)
    if (bodyBytes > remaining) return { recordId, firstSequence, sequence, revision, bodyBytes }
    remaining -= bodyBytes
    originalQuery ??= db.prepare('SELECT item_json FROM captured_record_versions WHERE session_id=? AND epoch=? AND sequence=? AND record_id=? AND revision=?')
    const value = originalQuery.get(id, epoch, sequence, recordId, revision)
    if (!value) throw new AgentMuxError('The selected original captured version is unavailable.', 'AGENT_CONVERSATION_VERSION_UNAVAILABLE')
    let original
    try { original = decode({ ...row, ...value }) }
    catch (cause) {
      if (bodyBytes > inlineHeaderBudget || !(value.item_json instanceof Uint8Array) ||
          isColdFrame(value.item_json) || !(cause instanceof AgentMuxError) || cause.code !== 'AGENT_CONVERSATION_VERSION_UNAVAILABLE') throw cause
      return unavailableProcessFrame(row)
    }
    if (!original.item || !canReadCapturedProcessHeader(original.item)) return original
    if (original.item.id !== recordId || original.item.agentSessionId !== id || conversationRevision(original.item) !== revision)
      throw new AgentMuxError('The original captured process body disagrees with its selected identity or revision.', 'AGENT_CONVERSATION_VERSION_UNAVAILABLE')
    const processHeader = capturedConversationProcessHeader(original.item)
    const projected = { recordId, firstSequence, sequence, revision, processHeader, summaryRevision: conversationRevision(processHeader) }
    if (headerStorage(original.item, value.item_json, bodyBytes) !== 'progress') repair?.(epoch, projected)
    return projected
  }
}
function capturedPage<Record extends ConversationVersion | CapturedNonInput>(id: string, stream: AgentCapturedTimelineStream,
  records: Record[], more: boolean, forward: boolean, orderPage?: { next: CapturedOrderPosition | null; times: ReadonlyMap<number, number | null> }) {
  return { agentSessionId: id, stream: { ...stream, gaps: [...stream.gaps, ...capturedBodyGaps(records)] }, records,
    nextBeforeFirstSequence: more && !forward && !orderPage ? records.at(-1)!.firstSequence : null,
    more: orderPage ? orderPage.next !== null : more, ...(orderPage ? { nextOrderBefore: orderPage.next, [capturedOrderTimes]: orderPage.times } : {}) };
}
export function readCapturedPage(db: DatabaseSync, id: string, input: AgentCapturedTimelineRead = {}): AgentCapturedTimelinePage {
  const { cut, rows, limit, orderPage } = selectCapturedPage(db, id, input);
  const records = rows.slice(0, limit).map(versionDecoder(db));
  return capturedPage(id, capturedStreamMetadata(db, id, cut), records, rows.length > limit, input.afterSequence !== undefined, orderPage);
}

export function readCapturedUserPage(db: DatabaseSync, id: string, input: AgentCapturedTimelineRead): CapturedUserPage {
  const { cut, rows, limit, orderPage } = selectCapturedPage(db, id, input, 'user-messages')
  const decode = versionDecoder(db)
  const records = rows.slice(0, limit).map(row => row.item_json === null ? { ...versionHeader(row), item: undefined } : decode(row))
  return capturedPage(id, capturedStreamMetadata(db, id, cut), records, rows.length > limit, input.afterSequence !== undefined, orderPage)
}

export function readCapturedProcessPage(db: DatabaseSync, id: string, input: AgentCapturedTimelineRead = {},
  maxBytes = CONVERSATION_DEFAULT_READ_BYTES, repair?: CapturedProcessRepair): CapturedConversationPage {
  const { cut, rows, limit, epoch, orderPage } = selectCapturedPage(db, id, input, 'deferred')
  const read = processVersionDecoder(db, id, epoch, maxBytes, repair)
  const records: ConversationVersion[] = []
  const frozen = !orderPage && input.afterSequence !== undefined && input.throughSequence !== undefined
  for (const row of rows.slice(0, limit)) {
    const record = read(row)
    // Frozen changes need the original input membership. If the next version
    // fits a fresh page, keep its sequence for that page, not a permanent gap.
    if (frozen && records.length && 'bodyBytes' in record && record.bodyBytes <= maxBytes) break
    records.push(record)
  }
  return capturedPage(id, capturedStreamMetadata(db, id, cut), records, rows.length > records.length, input.afterSequence !== undefined, orderPage)
}

export function readCapturedOpening(db: DatabaseSync, id: string, requestedLimit: number, processDetails?: 'deferred',
  maxBytes = CONVERSATION_DEFAULT_READ_BYTES, repair?: CapturedProcessRepair): CapturedHistoryOpening {
  const original = accepted(db, id);
  let orderPending = false;
  try {
    const index = capturedOrderCut(db, id, original)
    orderPending = original.sequence > 0 && (!index || index.indexed_through < original.sequence)
    if (index && !orderPending) {
      const read = processDetails === 'deferred' ? readCapturedProcessPage : readCapturedPage
      const page = read(db, id, { limit: requestedLimit, order: { through: original.sequence, before: [] } }, maxBytes, repair);
      return { page: hasCapturedOrderSeed(db, id, original) ? { ...page, [capturedOrderWork]: 'cleanup' } : page };
    }
  } catch (error) {
    if (!(error instanceof AgentMuxError) || error.code !== CAPTURE_ORDER_UNAVAILABLE)
      return { stream: capturedStreamMetadata(db, id), error, ordered: true };
    orderPending = true;
  }
  const { cut, rows, limit, epoch } = selectCapturedPage(db, id, { limit: requestedLimit }, processDetails);
  const read = processDetails === 'deferred' ? processVersionDecoder(db, id, epoch, maxBytes, repair) : versionDecoder(db);
  // Preserve the original narrow probe's proof. Only later rows can fail after it.
  const first = rows[0] ? read(rows[0]) : undefined;
  const stream = capturedStreamMetadata(db, id, cut);
  try {
    const records = first ? [first, ...rows.slice(1, limit).map(read)] : [];
    const page = capturedPage(id, stream, records, rows.length > limit, false);
    return { page: orderPending ? { ...page, [capturedOrderWork]: 'pending' } : page };
  } catch (error) {
    return { stream, error };
  }
}
// The recent index can seek directly to one kind. A shared top-N window only
// needs the top N heads of each of its kinds. State records are lifecycle items.
function recentKindHeads(activity: 0 | 1, kind: AgentTimelineItemKind): string {
  return `SELECT first_sequence,latest_sequence,kind FROM (
    SELECT first_sequence,latest_sequence,kind FROM captured_record_heads INDEXED BY captured_recent
    WHERE session_id=$id AND epoch=$epoch AND activity=${activity} AND kind='${kind}'
    ORDER BY first_sequence DESC LIMIT ${MAX_TIMELINE_ITEMS_PER_WINDOW})`;
}
const otherRecentHeads = timelineItemKinds.filter(kind => kind !== 'user_message').map(kind => recentKindHeads(0, kind)).join(' UNION ALL ');
// Drive the version lookup from the bounded head set, avoiding a scan of the
// original Session's accumulated heads to check membership in that set.
const recentCapturedSql = `WITH recent AS MATERIALIZED (
  ${recentKindHeads(1, TIMELINE_ACTIVITY_STATE_KIND)}
  UNION ALL ${recentKindHeads(0, 'user_message')}
  UNION ALL SELECT * FROM (${otherRecentHeads} ORDER BY first_sequence DESC LIMIT ${MAX_TIMELINE_ITEMS_PER_WINDOW})
)`;

export function readRecentCaptured(db: DatabaseSync, id: string, processDetails?: 'deferred', repair?: CapturedProcessRepair): AgentTimelinePreview {
  const stream = capturedStreamMetadata(db, id);
  const rows = selectCapturedVersions(db, 'recent h CROSS JOIN captured_record_versions v',
    'v.session_id=$id AND v.epoch=$epoch AND v.sequence=h.latest_sequence ORDER BY h.first_sequence',
    sql => db.prepare(`${recentCapturedSql}\n${sql}`).all({ $id: id, $epoch: stream.epoch }), processDetails)
  // Recent windows require every selected head, including originals without a usable header.
  const read = processDetails ? processVersionDecoder(db, id, stream.epoch, Infinity, repair) : versionDecoder(db)
  const positions: NonNullable<AgentTimelinePreview['stream']>['positions'] = []
  const items: AgentTimelinePreview['items'] = []
  let incomplete: ConversationVersion | undefined
  for (const row of rows) {
    const version = read(row), { firstSequence, sequence, revision } = version
    if (missingColdBody in version || missingProcessFrame in version) {
      incomplete ??= version
      continue
    }
    const item = 'processHeader' in version ? version.processHeader : requireHead(version).item
    positions.push({ id: item.kind === 'captured' ? item.item.id : item.id, firstSequence, sequence, revision })
    items.push(item)
  }
  if (incomplete) stream.gaps.push(...capturedBodyGaps([incomplete]))
  return { agentSessionId: id, revision: stream.revision, items, stream: { ...stream, positions } }
}
