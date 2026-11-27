import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { AgentMuxMessageJournalRecord } from './agent-global-message-queue.js'
import type { AgentInputWaitJournalRecord } from './agent-input-wait.js'
import type { AgentAuthorProfile } from './author-profile.js'
import { decodeReferencedWaitingStacks, mapWaitingFailure, type StoredWaitingControl } from './agent-message-journal-wait-stacks.js'

const MIN_DETACHED_AVATAR_BYTES = 4096
const payloadTables = ['input_author_avatars', 'input_wait_failure_stacks'] as const
type PayloadTable = typeof payloadTables[number]

type InputIntent = Extract<AgentInputWaitJournalRecord, { kind: 'input-intent' }>
type InputControl = Extract<AgentInputWaitJournalRecord, { kind: 'input-control' }>
type StoredInputIntent = InputIntent & { authorAvatar?: NonNullable<AgentAuthorProfile['avatar']> }
type StoredInputControl = InputControl & { waitingStackRevisions?: Array<string | null> }

function payloadRevision(bytes: Uint8Array): string {
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex')
}

function hasPayloadTable(db: DatabaseSync, table: PayloadTable): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
}

function retainPayload(db: DatabaseSync, table: PayloadTable, revision: string, bytes: Uint8Array): boolean {
  if (!hasPayloadTable(db, table)) {
    db.exec(`CREATE TABLE ${table} (revision TEXT PRIMARY KEY, bytes BLOB NOT NULL)`)
  }
  const inserted = db.prepare(`INSERT INTO ${table} VALUES (?, ?) ON CONFLICT(revision) DO NOTHING`).run(revision, bytes)
  // A corrupt value under this revision cannot own a later input's original bytes.
  return Boolean(inserted.changes || db.prepare(`SELECT 1 FROM ${table} WHERE revision=? AND bytes=?`).get(revision, bytes))
}

export function readOriginalJournalPayload(db: DatabaseSync, table: PayloadTable, revision: string): Uint8Array | undefined {
  try {
    const bytes = db.prepare(`SELECT bytes FROM ${table} WHERE revision=?`).get(revision)?.bytes
    if (bytes instanceof Uint8Array && payloadRevision(bytes) === revision) return bytes
  } catch { /* Optional diagnostic or avatar resources can be unavailable independently of the original input. */ }
}

function detachAuthorAvatar(db: DatabaseSync, record: InputIntent): StoredInputIntent {
  const source = record.intent.source
  if (source.kind !== 'prompt' || !source.authorProfile?.avatar) return record
  const { avatar: { dataBase64, ...authorAvatar }, ...authorProfile } = source.authorProfile
  // Small values can stay inline without allocating a separate SQLite page for the avatar table.
  if (typeof dataBase64 !== 'string' || authorAvatar.byteLength < MIN_DETACHED_AVATAR_BYTES) return record
  const bytes = Buffer.from(dataBase64, 'base64')
  if (bytes.byteLength !== authorAvatar.byteLength || bytes.toString('base64') !== dataBase64 || payloadRevision(bytes) !== authorAvatar.revision ||
      !retainPayload(db, 'input_author_avatars', authorAvatar.revision, bytes)) return record
  return { ...record, intent: { ...record.intent, source: { ...source, authorProfile } }, authorAvatar }
}

function reattachAuthorAvatar(db: DatabaseSync, { authorAvatar, ...record }: StoredInputIntent): InputIntent {
  const source = record.intent.source
  if (!authorAvatar || source.kind !== 'prompt' || !source.authorProfile || Object.hasOwn(source.authorProfile, 'avatar')) return record
  const bytes = readOriginalJournalPayload(db, 'input_author_avatars', authorAvatar.revision)
  if (!bytes || bytes.byteLength !== authorAvatar.byteLength) return record
  const avatar = { ...authorAvatar, dataBase64: Buffer.from(bytes).toString('base64') }
  return { ...record, intent: { ...record.intent, source: { ...source, authorProfile: { ...source.authorProfile, avatar } } } }
}

function reattachWaitingStacks(db: DatabaseSync, { waitingStackRevisions, ...record }: StoredInputControl): InputControl {
  if (!Array.isArray(waitingStackRevisions) || !record.control.waiting) return record
  const waiting = mapWaitingFailure(record.control.waiting, (failure, depth) => {
    const revision = waitingStackRevisions[depth]
    if (typeof revision !== 'string' || failure.stack !== undefined) return failure
    const bytes = readOriginalJournalPayload(db, 'input_wait_failure_stacks', revision)
    if (bytes) try {
      const stack: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'))
      if (typeof stack === 'string') return { ...failure, stack }
    } catch { /* Original log IDs still address the independent delivery evidence. */ }
    return { ...failure, truncated: true }
  })
  return { ...record, control: { ...record.control, waiting } }
}

/** Detach an avatar in the original record's SQLite transaction. */
export function encodeAppendedInputIntent(db: DatabaseSync, record: InputIntent): string {
  return JSON.stringify(detachAuthorAvatar(db, record))
}

export function decodeMessageJournalRecord(db: DatabaseSync, json: string): AgentMuxMessageJournalRecord {
  const record = JSON.parse(json) as AgentMuxMessageJournalRecord | StoredInputIntent | StoredInputControl | StoredWaitingControl
  if (record.kind === 'input-intent' && 'authorAvatar' in record) return reattachAuthorAvatar(db, record)
  if (record.kind === 'input-control' && 'waitingStackSources' in record) return decodeReferencedWaitingStacks(db, record)
  if (record.kind === 'input-control' && 'waitingStackRevisions' in record) return reattachWaitingStacks(db, record)
  return record
}

export function matchesOriginalJournalPayloads(candidate: DatabaseSync, existing: DatabaseSync): boolean {
  for (const table of payloadTables) {
    if (!hasPayloadTable(candidate, table)) continue
    const originals = candidate.prepare(`SELECT revision, bytes FROM ${table}`).iterate()
    const match = hasPayloadTable(existing, table) && existing.prepare(`SELECT 1 FROM ${table} WHERE revision=? AND bytes=?`)
    for (const row of originals) if (!match || !match.get(row.revision!, row.bytes!)) return false
  }
  return true
}
