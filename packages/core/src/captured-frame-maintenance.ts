import { statfs } from 'node:fs/promises'
import type { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import { readCurrentSessionDatabase } from './agent-session-database.js'
import { backgroundWriteReserveBytes, darwinMemoryPressure } from './background-resource-pressure.js'
import { capturedFrameWriter, decodeCapturedFrame, encodeCapturedBody, hasCapturedFrames, maxFrameBytes } from './captured-body.js'
import { conversationRevision } from './conversation-stream.js'
import { normalizeAgentTimelineItem } from './session-timeline.js'
import type { AgentTimelineItem } from './types.js'

const interval = 1000
const windowRows = 64
const expires = 15_000
type Progress = { after_id: number; through_id: number; checked_at: number }
export type Original = { rowid: number; session_id: string; epoch: string; sequence: number; record_id: string; revision: string; original: Uint8Array }
type Candidate = Original & { frame: Buffer; createdAt: number }
type Batch = { incarnation: string; prior: Progress | undefined; after: number; through: number; candidates: Candidate[] }

function progress(db: DatabaseSync) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='captured_frame_progress'").get()) return
  return db.prepare('SELECT * FROM captured_frame_progress WHERE singleton=1').get() as Progress | undefined
}

const eligible = `EXISTS (SELECT 1 FROM captured_streams s JOIN captured_retirement_cuts c
  ON c.session_id=s.session_id AND c.epoch=s.epoch WHERE s.session_id=v.session_id AND s.epoch=v.epoch
  AND s.state='ready' AND typeof(c.after_sequence)='integer' AND c.after_sequence>=0
  AND v.sequence>c.after_sequence AND v.sequence<=s.sequence)
  AND NOT EXISTS (SELECT 1 FROM captured_tool_frames f WHERE f.session_id=v.session_id AND f.epoch=v.epoch AND f.sequence=v.sequence)`

// LIMIT precedes every filter. Never seek through a long run of retired
// markers or small records to fill a batch. Keep the read lock only for SQL.
function select(db: DatabaseSync, prior?: Progress) {
  const incarnation = db.prepare('SELECT incarnation FROM identity').get()!.incarnation as string
  const through = prior?.through_id ?? Number(db.prepare('SELECT max(rowid) AS last FROM captured_record_versions').get()!.last)
  const pageSize = Number(db.prepare('PRAGMA page_size').get()!.page_size)
  // Stop fetching leaf pages as soon as the next original has to wait.
  // A sub-page body can spill with its keys. Only in this borderline case
  // consult the exact head before loading a body or charging a batch slot.
  const rows = db.prepare(`SELECT rowid, CASE WHEN typeof(item_json)='text' THEN octet_length(item_json) ELSE 0 END AS bytes,
    CASE WHEN typeof(item_json)='text' AND octet_length(item_json) BETWEEN ? AND ?
      AND octet_length(item_json)+octet_length(record_id)+octet_length(revision)+octet_length(session_id)+octet_length(epoch)>=?
      AND EXISTS (SELECT 1 FROM captured_record_heads h WHERE h.session_id=v.session_id AND h.epoch=v.epoch
        AND h.record_id=v.record_id AND h.latest_sequence=v.sequence
        AND h.kind IN ('tool_call','assistant_message','system_message'))
      THEN 1 ELSE 0 END AS overflow_candidate
    FROM captured_record_versions v WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT ?`)
    .iterate(pageSize / 2, pageSize - 1, pageSize, prior?.after_id ?? 0, through, windowRows)
  const read = db.prepare(`SELECT v.rowid,v.session_id,v.epoch,v.sequence,v.record_id,v.revision,CAST(v.item_json AS BLOB) AS original
    FROM captured_record_versions v WHERE v.rowid=? AND ${eligible}`)
  const originals: Original[] = []
  let remaining = 32 * 1024, after = through, scanned = 0
  for (const row of rows) {
    if (++scanned === windowRows) after = Number(row.rowid)
    const bytes = Number(row.bytes)
    if ((bytes < pageSize && !row.overflow_candidate) || bytes > maxFrameBytes) continue
    // A larger original can only be considered by itself.
    if (originals.length && (originals.length >= 2 || bytes > remaining)) { after = Number(row.rowid) - 1; break }
    const version = read.get(row.rowid!) as Original | undefined
    if (version) { originals.push(version); remaining -= bytes }
  }
  return { incarnation, prior, after, through, pageSize, originals }
}

export function encodeOriginalFrame(version: Original, minimumGain: number,
  offline?: (original: AgentTimelineItem, item: AgentTimelineItem) => boolean): Candidate | undefined {
  const json = Buffer.from(version.original).toString('utf8')
  let original: AgentTimelineItem, item: AgentTimelineItem
  try {
    original = JSON.parse(json)
    item = normalizeAgentTimelineItem(original)
    if (item.kind !== 'tool_call' && item.kind !== 'assistant_message' && item.kind !== 'system_message') return
    // Normalization drops fields unknown to this reader. Never let that
    // qualify an extended message or an imported tool during offline work.
    if ((item.kind !== 'tool_call' || offline) && Object.keys(original).some(key => !Object.hasOwn(item, key))) return
  } catch { return }
  if (item.inputOrigin || item.id !== version.record_id ||
      item.agentSessionId !== version.session_id || conversationRevision(item) !== version.revision) return
  if (offline && !offline(original, item)) return
  const frame = encodeCapturedBody(item, json, version.revision, offline ? 'offline' : undefined)
  if (typeof frame === 'string' || version.original.byteLength - frame.length < minimumGain) return
  if (decodeCapturedFrame(frame, version.revision).equals(version.original)) return { ...version, frame, createdAt: item.createdAt }
}

// This batch belongs to an earlier read. Check the Store, cursor, stream,
// version and bytes again in the existing post-commit projection transaction.
function publish(db: DatabaseSync, { incarnation, prior, after, through, candidates }: Batch) {
  if (db.prepare('SELECT incarnation FROM identity').get()?.incarnation !== incarnation) return
  const current = progress(db)
  if (current?.after_id !== prior?.after_id || current?.through_id !== prior?.through_id ||
      !hasCapturedFrames(db) || !db.prepare('SELECT 1 FROM captured_tool_frames LIMIT 1').get()) return
  if (candidates.length) {
    const update = db.prepare(`UPDATE captured_record_versions AS v SET item_json=?
      WHERE v.rowid=? AND typeof(v.item_json)='text' AND v.session_id=? AND v.epoch=? AND v.sequence=?
      AND v.record_id=? AND v.revision=? AND octet_length(v.item_json)=? AND ${eligible} AND CAST(v.item_json AS BLOB)=?`)
    const index = capturedFrameWriter(db)
    for (const v of candidates) {
      if (update.run(v.frame, v.rowid, v.session_id, v.epoch, v.sequence, v.record_id, v.revision, v.original.byteLength, v.original).changes === 1)
        index(v.session_id, v.epoch, v.sequence, v.original.byteLength, v.createdAt)
    }
  }
  db.exec(`CREATE TABLE IF NOT EXISTS captured_frame_progress (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), after_id INTEGER NOT NULL,
    through_id INTEGER NOT NULL, checked_at INTEGER NOT NULL)`)
  const recorded = db.prepare('INSERT OR REPLACE INTO captured_frame_progress VALUES (1,?,?,?)').run(after, through, Date.now())
  if (recorded.changes !== 1) throw new Error('Cannot confirm the captured frame progress.')
}

async function hasHeadroom(path: string) {
  if (process.platform === 'darwin' && darwinMemoryPressure() !== 1) return false
  const { bavail, bsize } = await statfs(path, { bigint: true })
  return bavail * bsize >= backgroundWriteReserveBytes + 4n * 1024n * 1024n
}

export class CapturedFrameMaintenance {
  private last?: number
  private done = false
  private running = false
  private batch: Batch | undefined
  private expiry?: ReturnType<typeof setTimeout>

  // A changed tool write has released the original lease. Never poll for
  // another chance or create a new write solely for physical maintenance.
  async prepare(path: string, idle: () => boolean) {
    const now = Date.now()
    if (this.done || this.running || this.batch || !idle() ||
        this.last !== undefined && now >= this.last && now - this.last < interval) return
    this.last = now
    this.running = true
    try {
      await setImmediate(undefined, { ref: false })
      if (!idle() || !await hasHeadroom(path) || !idle()) return
      const db = await readCurrentSessionDatabase(path, { readOnly: true })
      if (!db) return
      let selected
      try {
        if (!idle()) return
        db.exec('BEGIN')
        const prior = progress(db)
        if (prior && prior.after_id === prior.through_id) { this.done = true; return }
        if (prior && now >= prior.checked_at && now - prior.checked_at < interval) return
        if (!hasCapturedFrames(db) || !db.prepare('SELECT 1 FROM captured_tool_frames LIMIT 1').get()) return
        selected = select(db, prior)
      } finally { db.close() }
      const { originals, pageSize, ...cursor } = selected
      const candidates: Candidate[] = []
      for (const original of originals) {
        await setImmediate(undefined, { ref: false })
        if (!idle()) return
        const candidate = encodeOriginalFrame(original, pageSize / 2)
        if (candidate) candidates.push(candidate)
      }
      this.batch = { ...cursor, candidates }
      this.expiry = setTimeout(() => { this.batch = undefined }, expires)
      this.expiry.unref()
    } finally { this.running = false }
  }

  // Sample again before trying the original writer lock. The foreground
  // never waits for the probe. A slow, stale or failed observation abstains.
  recheck(path: string) {
    if (!this.batch || this.running) return
    this.running = true
    let confirmed = false
    const started = Date.now()
    void hasHeadroom(path).then(ok => { confirmed = ok }, () => {}).finally(() => { this.running = false })
    return () => confirmed && Date.now() - started < interval
  }

  take(rechecked?: () => boolean) {
    const batch = this.batch
    if (!batch) return
    this.batch = undefined
    clearTimeout(this.expiry)
    const age = Date.now() - this.last!
    if (age >= 0 && age < expires && rechecked?.()) return (db: DatabaseSync) => publish(db, batch)
  }
}
