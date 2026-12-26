import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import type { AgentSessionHistoryItem } from '@agentmux/core'
import { publicationPage } from './fixtures/publication-page.js'
import { publicationPartKey } from '../src/publication-content.js'
import { PublicationStore, type PublicationBoundary } from '../src/publication-store.js'

const native = { agentSessionId: 'session', source: { providerId: 'codex', nativeSessionId: 'original' }, cursor: 'origin' }
const boundary: PublicationBoundary = {
  bindingId: 'binding', revision: 1, connectionId: 'connection', application: { domain: 'chat.example', appId: 'app' },
  executionHostId: 'local', agentSessionId: 'session', externalConversationId: 'room', sourceCheckpoints: [native],
  scope: { input: 'mentions-and-replies', publication: 'future-shared-conversation' },
}
const cleanup: Array<() => void> = []
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close() })
const speech = (text: string): AgentSessionHistoryItem => ({ id: 'reply', kind: 'assistant-message', contentParts: [{ kind: 'text', text, contentEligibility: 'public' }] })
const hidden = (text: string): AgentSessionHistoryItem => ({ id: 'hidden', kind: 'system-message', contentParts: [{ kind: 'text', text, contentEligibility: 'private' }] })
const allow = () => true

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'publication-decisions-')), path = join(directory, 'connections.sqlite')
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const open = () => {
    const database = new DatabaseSync(path)
    cleanup.push(() => { if (database.isOpen) database.close() })
    database.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA synchronous=FULL')
    return new PublicationStore(database)
  }
  let store = open(), sequence = 0
  const commit = (items: AgentSessionHistoryItem[], cursor = 'cut-' + ++sequence) => {
    const result = publicationPage(boundary, { ...native, cursor }, items)
    for (const unit of result.units) for (const record of unit.records) {
      if (record.original.kind === 'native' && record.original.item.contentParts[0]?.kind === 'resource')
        result.resolvedText.set(publicationPartKey({ record: record.reference!, selector: unit.event.content[0]!.selector }), { kind: 'resource-deferred' })
    }
    store.commitPage(boundary, store.checkpoint(boundary, 'local'), result.page, allow, result)
    return result
  }
  const decisions = (kind: string) => store.database.prepare(`SELECT rowid,record_id,source_revision,decision_json
    FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified'
    AND json_extract(decision_json,'$.kind')=? ORDER BY rowid DESC`).all(boundary.bindingId, boundary.revision, kind)
  const latest = () => JSON.parse(String(decisions('event-representation')[0]?.decision_json))
  store.checkpoint(boundary, 'local')
  return { commit, decisions, latest, wal: () => statSync(path + '-wal').size, get store() { return store },
    reopen() { store.database.close(); store = open() } }
}

it('keeps a single event mapping across revisions, replay and a return to the first source version', () => {
  const f = fixture(), start = f.wal()
  const first = f.commit([speech('original')], 'initial').units[0]!, original = f.store.next(boundary)!
  const writeBytes = f.wal() - start
  const replayStart = f.wal()
  f.commit([speech('original')], 'initial')
  const replayWriteBytes = f.wal() - replayStart
  expect(writeBytes).toBeGreaterThan(0)
  expect(replayWriteBytes).toBe(0)
  f.store.database.exec(`CREATE TEMP TABLE event_writes(action TEXT);
    CREATE TEMP TRIGGER new_mapping AFTER INSERT ON connector_publication_decision
      WHEN json_extract(NEW.decision_json,'$.kind')='event-representation'
      BEGIN INSERT INTO event_writes VALUES ('insert'); END;
    CREATE TEMP TRIGGER changed_mapping AFTER UPDATE ON connector_publication_decision
      WHEN json_extract(NEW.decision_json,'$.kind')='event-representation'
      BEGIN INSERT INTO event_writes VALUES ('update'); END`)
  const samples = []
  for (const count of [1, 16, 64]) {
    for (let i = 0; i < count; i++) f.commit([{ ...speech('original'), title: 'Observation ' + count + '-' + i }])
    const rows = f.decisions('event-representation')
    const retainedBytes = rows.reduce((sum, row) => sum + Buffer.byteLength(String(row.decision_json)), 0)
    samples.push({ count, rows: rows.length, retainedBytes })
  }
  console.info({ writeBytes, replayWriteBytes, samples, boundary: 'SQLite WAL deltas and live event decision JSON bytes' })
  expect(samples.map(sample => sample.rows)).toEqual([1, 1, 1])
  expect(samples.map(sample => sample.retainedBytes)).toEqual(Array(3).fill(samples[0]!.retainedBytes))
  expect(f.store.database.prepare('SELECT count(*) AS writes FROM event_writes').get()!.writes).toBe(0)
  expect(f.decisions('scope')).toHaveLength(0)
  expect(f.store.list(boundary)).toEqual([original])
  f.commit([speech('changed')])
  expect(f.store.next(boundary)?.payload).toMatchObject({ text: 'changed' })
  f.reopen()
  f.commit([speech('original')])
  expect(f.latest()).toMatchObject({ event: { id: first.event.id, revision: first.event.revision }, projectionId: original.projectionId })
  expect(f.store.next(boundary)?.payload).toMatchObject({ text: 'original' })
  expect(f.decisions('event-representation')).toHaveLength(1)
})

it('coalesces an initially empty event with a separate public contribution and keeps the associated projection', () => {
  const f = fixture(), empty: AgentSessionHistoryItem = { id: 'canonical', kind: 'activity', contentParts: [] }
  f.commit([empty])
  expect(f.decisions('event-representation')).toHaveLength(0)
  f.commit([speech('established reply')])
  const first = f.store.next(boundary)!
  f.reopen()
  const contributor: AgentSessionHistoryItem = { ...speech('established reply'), conversation: { sameEvent: {
    hostId: 'local', agentSessionId: 'session', source: { kind: 'native', ...native.source, recordId: empty.id } } } }
  const joined = f.commit([empty, contributor])
  expect(joined.units).toHaveLength(1)
  expect(joined.units[0]!.event.coalesces).toHaveLength(1)
  expect(f.latest()).toMatchObject({ event: { id: joined.units[0]!.event.id }, projectionId: first.projectionId })
  f.reopen()
  f.commit([{ ...speech('canonical text'), id: empty.id }, contributor])
  expect(f.store.next(boundary)?.payload).toMatchObject({ text: expect.stringContaining('canonical text') })
  expect(f.store.list(boundary).every(operation => operation.projectionId === first.projectionId)).toBe(true)
})

it('records only real scope exclusions, with no phantom projections or duplicate witnesses for unchanged parts', () => {
  const f = fixture()
  const empty = Array.from({ length: 60 }, (_, i): AgentSessionHistoryItem => ({ id: 'activity-' + i, kind: 'activity', contentParts: [] }))
  const page = f.commit(empty)
  expect(f.store.retainedCheckpoint(boundary)).toEqual(page.page.checkpoint)
  expect(f.decisions('scope')).toHaveLength(0)
  expect(f.decisions('event-representation')).toHaveLength(0)
  const privatePage = f.commit([hidden('private context')])
  expect(f.decisions('event-representation')).toHaveLength(0)
  expect(f.store.list(boundary)).toEqual([])
  const part = privatePage.units[0]!.records[0]!
  const scopes = () => f.decisions('scope').map(row => JSON.parse(String(row.decision_json)))
  expect(scopes()).toMatchObject([{ excluded: [{ record: part.reference, recordRevision: part.revision }] }])
  f.commit([hidden('new private context')])
  f.commit([hidden('private context')])
  expect(scopes()).toHaveLength(2)
  const contributor: AgentSessionHistoryItem = { ...hidden('separate context'), conversation: { sameEvent: {
    hostId: 'local', agentSessionId: 'session', source: { kind: 'native', ...native.source, recordId: 'reply' } } } }
  for (let i = 0; i < 8; i++) {
    const mixed = f.commit([speech('public ' + i), contributor])
    expect(mixed.units).toHaveLength(1)
    expect(f.store.next(boundary)?.payload).toMatchObject({ text: 'public ' + i })
  }
  expect(scopes()).toHaveLength(3)
  expect(JSON.stringify(scopes())).not.toContain('context')
})

it('reuses the exact legacy decisions unchanged after upgrade and retains later exclusion evidence', () => {
  const f = fixture(), mixed = speech('public')
  mixed.contentParts.push({ kind: 'text', text: 'private', contentEligibility: 'private' })
  f.commit([mixed])
  f.store.database.exec(`UPDATE connector_publication_decision SET source_revision=json_extract(decision_json,'$.event.revision')
    WHERE json_extract(decision_json,'$.kind') IN ('event-representation','scope')`)
  const events = f.decisions('event-representation'), scopes = f.decisions('scope')
  expect(events).toHaveLength(1)
  expect(scopes).toHaveLength(1)
  f.reopen()
  f.commit([mixed])
  expect(f.decisions('event-representation')).toEqual(events)
  expect(f.decisions('scope')).toEqual(scopes)
  f.commit([{ ...mixed, title: 'revised original' }])
  expect(f.decisions('scope')).toHaveLength(2)
  expect(f.decisions('scope')).toContainEqual(scopes[0])
  expect(f.decisions('event-representation')).toContainEqual(events[0])
})

it('recovers a gap after an old writer supersedes a new mapping, including a failed commit and a return to the first version', () => {
  const f = fixture(), old = fixture()
  const body = { kind: 'text' as const, text: 'recovered original' }, encoded = JSON.stringify(body)
  const resource = (reference: string): AgentSessionHistoryItem => ({ id: 'reply', kind: 'assistant-message',
    contentParts: [{ kind: 'resource', resourceType: 'text', reference, contentEligibility: 'public',
      content: { kind: 'text', encoding: 'json-utf8', byteLength: Buffer.byteLength(encoded), sha256: createHash('sha256').update(encoded).digest('hex') } }] })
  const first = f.commit([resource('resource-a')]), unit = first.units[0]!
  const gap = f.store.recoverableGaps(boundary)[0]!.gap
  expect(f.store.list(boundary)).toEqual([])
  const second = old.commit([resource('resource-b')]).units[0]!
  const retained = old.decisions('event-representation')[0]!
  // The previous writer used source revisions as primary keys. Its reader takes
  // the last inserted mapping, even if another row now holds the same version.
  f.store.database.prepare(`INSERT INTO connector_publication_decision
    (binding_id,binding_revision,source_key,record_id,source_revision,reason,decision_json)
    VALUES (?,?,'unified',?,?,'content-accounted',?)`)
    .run(boundary.bindingId, boundary.revision, retained.record_id!, second.event.revision, retained.decision_json!)
  expect(f.latest().event.revision).toBe(second.event.revision)
  f.reopen()
  f.store.database.exec(`CREATE TEMP TRIGGER reject_frontier BEFORE UPDATE ON connector_publication_frontier
    BEGIN SELECT RAISE(ABORT, 'failed frontier'); END`)
  expect(() => f.commit([resource('resource-a')])).toThrow(/could not confirm the original page/)
  f.reopen()
  expect(f.latest().event.revision).toBe(second.event.revision)
  expect(f.store.retainedCheckpoint(boundary)).toEqual(first.page.checkpoint)
  expect(f.store.recoverableGaps(boundary)[0]?.gap).toEqual(gap)
  f.commit([resource('resource-a')])
  f.reopen()
  expect(f.latest()).toMatchObject({ event: { revision: unit.event.revision }, sourceProofs: [{ revision: unit.records[0]!.revision }] })
  expect(f.decisions('event-representation')).toHaveLength(2)
  expect(f.decisions('event-representation')[1]?.decision_json).toBe(retained.decision_json)
  const resolved = new Map([[publicationPartKey(gap.part!), body]])
  expect(f.store.recoverPart(boundary, gap, unit, resolved, allow, 4096)).toBe(true)
  expect(f.store.recoverPart(boundary, gap, unit, resolved, allow, 4096)).toBe(false)
  expect(f.store.list(boundary)).toMatchObject([{ projectionId: f.latest().projectionId,
    event: { revision: unit.event.revision }, payload: { text: 'recovered original' } }])
  expect(f.store.recoverableGaps(boundary)).toEqual([])
})

it('updates the original admission proofs without retaining extra event mappings per missing part version', () => {
  const f = fixture()
  for (let i = 0; i < 12; i++) {
    const result = f.commit([{ id: 'reply', kind: 'assistant-message', contentParts: [
      { kind: 'resource', resourceType: 'image', reference: 'image-' + i, contentEligibility: 'public' },
    ] }])
    const unit = result.units[0]!
    expect(f.latest()).toMatchObject({ event: { revision: unit.event.revision }, sourceProofs: [{ revision: unit.records[0]!.revision }] })
  }
  expect(f.decisions('event-representation')).toHaveLength(1)
  expect(f.store.list(boundary)).toEqual([])
  expect(f.store.recoverableGaps(boundary)).toHaveLength(1)
})
