import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { AgentMuxMessageJournalRecord } from './agent-global-message-queue.js'
import type { AgentInputWaitJournalRecord, AgentInputWaitReason } from './agent-input-wait.js'
import type { AgentAuthorProfile } from './author-profile.js'
import type { DeliveryFailure } from './delivery-attempt.js'

const MIN_DETACHED_AVATAR_BASE64_LENGTH = 4096
const MIN_DETACHED_STACK_LENGTH = 256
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
    db.exec(`CREATE TABLE ${table} (revision TEXT PRIMARY KEY, bytes BLOB NOT NULL) WITHOUT ROWID`)
  }
  const inserted = db.prepare(`INSERT INTO ${table} VALUES (?, ?) ON CONFLICT(revision) DO NOTHING`).run(revision, bytes)
  // A corrupt value under this revision cannot own a later input's original bytes.
  return Boolean(inserted.changes || db.prepare(`SELECT 1 FROM ${table} WHERE revision=? AND bytes=?`).get(revision, bytes))
}

function readPayload(db: DatabaseSync, table: PayloadTable, revision: string): Uint8Array | undefined {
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
  if (typeof dataBase64 !== 'string' || dataBase64.length < MIN_DETACHED_AVATAR_BASE64_LENGTH) return record
  const bytes = Buffer.from(dataBase64, 'base64')
  if (bytes.byteLength !== authorAvatar.byteLength || bytes.toString('base64') !== dataBase64 || payloadRevision(bytes) !== authorAvatar.revision ||
      !retainPayload(db, 'input_author_avatars', authorAvatar.revision, bytes)) return record
  return { ...record, intent: { ...record.intent, source: { ...source, authorProfile } }, authorAvatar }
}

function reattachAuthorAvatar(db: DatabaseSync, { authorAvatar, ...record }: StoredInputIntent): InputIntent {
  const source = record.intent.source
  if (!authorAvatar || source.kind !== 'prompt' || !source.authorProfile || Object.hasOwn(source.authorProfile, 'avatar')) return record
  const bytes = readPayload(db, 'input_author_avatars', authorAvatar.revision)
  if (!bytes || bytes.byteLength !== authorAvatar.byteLength) return record
  const avatar = { ...authorAvatar, dataBase64: Buffer.from(bytes).toString('base64') }
  return { ...record, intent: { ...record.intent, source: { ...source, authorProfile: { ...source.authorProfile, avatar } } } }
}

function mapWaitingFailure(waiting: AgentInputWaitReason, map: (failure: DeliveryFailure, depth: number) => DeliveryFailure): AgentInputWaitReason {
  const visit = (failure: DeliveryFailure, depth = 0): DeliveryFailure => {
    const current = map(failure, depth)
    return failure.cause && depth < 2 ? { ...current, cause: visit(failure.cause, depth + 1) } : current
  }
  if (waiting.phase === 'native-environment' && waiting.observation) {
    return { ...waiting, observation: { ...waiting.observation, failure: visit(waiting.observation.failure) } }
  }
  if ('failure' in waiting && waiting.failure) return { ...waiting, failure: visit(waiting.failure) }
  return waiting
}

function detachWaitingStacks(db: DatabaseSync, record: InputControl): StoredInputControl {
  if (!record.control.waiting) return record
  // The array position identifies the top-level failure and each matching cause depth.
  const waitingStackRevisions: Array<string | null> = []
  const waiting = mapWaitingFailure(record.control.waiting, (failure, depth) => {
    const { stack, ...facts } = failure
    if (typeof stack !== 'string' || stack.length < MIN_DETACHED_STACK_LENGTH) return failure
    // JSON preserves all original string code units, including lone surrogates.
    const bytes = Buffer.from(JSON.stringify(stack)), revision = payloadRevision(bytes)
    if (!retainPayload(db, 'input_wait_failure_stacks', revision, bytes)) return failure
    waitingStackRevisions[depth] = revision
    return facts
  })
  return waitingStackRevisions.length ? { ...record, control: { ...record.control, waiting }, waitingStackRevisions } : record
}

function reattachWaitingStacks(db: DatabaseSync, { waitingStackRevisions, ...record }: StoredInputControl): InputControl {
  if (!Array.isArray(waitingStackRevisions) || !record.control.waiting) return record
  const waiting = mapWaitingFailure(record.control.waiting, (failure, depth) => {
    const revision = waitingStackRevisions[depth]
    if (typeof revision !== 'string' || failure.stack !== undefined) return failure
    const bytes = readPayload(db, 'input_wait_failure_stacks', revision)
    if (bytes) try {
      const stack: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'))
      if (typeof stack === 'string') return { ...failure, stack }
    } catch { /* Original log IDs still address the independent delivery evidence. */ }
    return { ...failure, truncated: true }
  })
  return { ...record, control: { ...record.control, waiting } }
}

/** Detach only immutable optional data, in the original record's SQLite transaction. */
export function encodeAppendedInputRecord(db: DatabaseSync, record: AgentInputWaitJournalRecord): string {
  if (record.kind === 'input-intent') return JSON.stringify(detachAuthorAvatar(db, record))
  if (record.kind === 'input-control') return JSON.stringify(detachWaitingStacks(db, record))
  return JSON.stringify(record)
}

export function decodeMessageJournalRecord(db: DatabaseSync, json: string): AgentMuxMessageJournalRecord {
  const record = JSON.parse(json) as AgentMuxMessageJournalRecord | StoredInputIntent | StoredInputControl
  if (record.kind === 'input-intent' && 'authorAvatar' in record) return reattachAuthorAvatar(db, record)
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
