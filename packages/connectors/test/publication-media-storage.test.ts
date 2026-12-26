import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryItem } from '@agentmux/core'
import { publicationPage } from './fixtures/publication-page.js'
import { publicationPartKey } from '../src/publication-content.js'
import { publicationEffectContext, publicationFile, publicationImage, publicationResourceDescriptor } from '../src/publication-resource.js'
import { PublicationStore, publicDelivery, type PublicationBoundary, type PublicationOperation } from '../src/publication-store.js'
import type { PublicationPreparer } from '../src/publication-wire.js'

const close: Array<() => void> = []
afterEach(() => { for (const cleanup of close.splice(0).reverse()) cleanup() })
const native = { agentSessionId: 'session', source: { providerId: 'claude', nativeSessionId: 'original' }, cursor: 'origin' }
const boundary: PublicationBoundary = {
  bindingId: 'room', revision: 1, connectionId: 'connection', application: { domain: 'chat.example', appId: 'app' },
  executionHostId: 'local', agentSessionId: 'session', externalConversationId: 'room', sourceCheckpoints: [native],
  scope: { input: 'mentions-and-replies', publication: 'future-shared-conversation' },
}
const adapter: PublicationPreparer = {
  adapterId: 'fixture', renderVersion: 'v1', supportedRenderVersions: ['v1'],
  prepare: operation => ({ adapterId: 'fixture', renderVersion: 'v1', requestKey: operation.operationId,
    request: { method: operation.effect === 'withdraw' ? 'DELETE' : 'POST', path: '/messages', body: JSON.stringify({ key: operation.uploads?.at(-1), label: '确认' }) } }),
}
const allow = () => true
const bytesOf = (operation: PublicationOperation) => publicationEffectContext(operation).readResource(publicationResourceDescriptor(operation))
function resource(kind: 'image' | 'file', bytes: Buffer) {
  const body = { dataBase64: bytes.toString('base64'), byteLength: bytes.length }
  return kind === 'image'
    ? { kind, image: publicationImage({ status: 'read', ...body, mimeType: 'image/png', width: 256, height: 256 }) }
    : { kind, file: publicationFile({ status: 'file', ...body, mimeType: 'application/octet-stream', label: '原件.bin' }) }
}

function fixture(kind: 'image' | 'file', size = 96 * 1024) {
  const directory = mkdtempSync(join(tmpdir(), 'publication-media-')), path = join(directory, 'connections.sqlite')
  close.push(() => rmSync(directory, { recursive: true, force: true }))
  const open = () => {
    const database = new DatabaseSync(path)
    close.push(() => { if (database.isOpen) database.close() })
    database.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=0')
    return new PublicationStore(database)
  }
  const store = open(), bytes = randomBytes(size)
  let sequence = 0
  const page = (content: Buffer | null, caption: boolean, audience = boundary) => {
    const item: AgentSessionHistoryItem = { id: 'reply', kind: 'assistant-message', messagePhase: 'final',
      contentParts: [...(content ? [{ kind: 'resource' as const, resourceType: kind, reference: 'original-ref', contentEligibility: 'public' as const }] : []),
        ...(caption ? [{ kind: 'text' as const, text: 'trailing text', contentEligibility: 'public' as const }] : [])] }
    const result = publicationPage(audience, { ...native, cursor: `cut-${++sequence}` }, [item])
    if (content) {
      const unit = result.units[0]!, record = unit.records[0]!
      const key = publicationPartKey({ record: record.reference!, selector: unit.event.content[0]!.selector })
      result.resolvedText.set(key, resource(kind, content))
    }
    return result
  }
  const commit = (owner: PublicationStore, content: Buffer | null, caption = false, audience = boundary) => {
    const result = page(content, caption, audience)
    owner.commitPage(audience, owner.checkpoint(audience, 'local'), result.page, allow, result)
    return result
  }
  const qualify = (owner: PublicationStore, operation: PublicationOperation) =>
    owner.qualifyPending(boundary, operation, new Map(), owner.checkpoint(boundary, 'local'))
  const upload = kind === 'image' ? { state: 'confirmed' as const, imageKey: 'image-key' }
    : { state: 'confirmed' as const, fileKey: 'file-key' }
  const wal = () => statSync(path + '-wal').size
  const retained = (owner: PublicationStore) => owner.database.prepare(`SELECT COUNT(*) AS copies,
    coalesce(sum(length(CAST(operation_json AS BLOB))),0) AS bytes FROM connector_publication_operation
    WHERE binding_id=? AND binding_revision=? AND json_extract(operation_json,'$.payload.kind')=?`)
    .get(boundary.bindingId, boundary.revision, kind)!
  return { store, open, bytes, page, commit, qualify, upload, wal, retained }
}

function measuredMediaRows(store: PublicationStore, minimumSize: number, run: () => void) {
  const prepare = store.database.prepare.bind(store.database)
  let materialized = 0
  const observed = vi.spyOn(store.database, 'prepare').mockImplementation(sql => {
    const statement = prepare(sql)
    const all = statement.all.bind(statement)
    statement.all = (...args: Parameters<typeof all>) => {
      const rows = all(...args)
      materialized += rows.filter(row => typeof row.operation_json === 'string' && row.operation_json.length > minimumSize).length
      return rows
    }
    return statement
  })
  try { run() } finally { observed.mockRestore() }
  return materialized
}

function nativeMediaPage(kind: 'image' | 'file', bytes: Array<Buffer | null>, cursor = 'multi') {
  const page = publicationPage(boundary, { ...native, cursor }, [{
    id: 'multi', kind: 'assistant-message', messagePhase: 'final',
    contentParts: bytes.map(() => ({ kind: 'resource', resourceType: kind,
      reference: 'same-bytes-at-different-positions', contentEligibility: 'public' })),
  }])
  const unit = page.units[0]!
  for (const [index, slot] of unit.event.content.entries()) {
    const key = publicationPartKey({ record: unit.records[0]!.reference!, selector: slot.selector })
    const value = bytes[index]
    page.resolvedText.set(key, value ? resource(kind, value) : { kind: `${kind}-unavailable` })
  }
  return page
}

function retainUnqualifiedContributor(store: PublicationStore, original: PublicationOperation) {
  const prior = { kind: 'legacy-representation', projectionId: original.projectionId,
    record: { ...original.reference, source: { kind: 'captured', recordId: 'missing-contribution' } },
    operations: [], text: '' }
  store.database.prepare(`INSERT INTO connector_publication_decision
    (binding_id,binding_revision,source_key,record_id,source_revision,reason,decision_json)
    VALUES (?,?,'unified','legacy-contribution','current','content-accounted',?)`)
    .run(boundary.bindingId, boundary.revision, JSON.stringify(prior))
}

for (const kind of ['image', 'file'] as const) {
  it(`${kind} successive exact part recovery keeps one operation per distinct original`, () => {
    const { store, bytes, qualify, retained, upload } = fixture(kind, 24 * 1024)
    const count = 6
    const page = nativeMediaPage(kind, Array(count).fill(null)), unit = page.units[0]!
    store.commitPage(boundary, store.checkpoint(boundary, 'local'), page.page, allow, page)
    const ids: string[] = []
    for (let index = 0; index < count; index++) {
      const gap = store.recoverableGaps(boundary, 0)[0]!.gap
      const parts = new Map(page.resolvedText)
      parts.set(publicationPartKey(gap.part!), resource(kind, bytes))
      expect(store.recoverPart(boundary, gap, unit, parts, allow, 4096)).toBe(true)
      const active = store.list(boundary).filter(operation => operation.state === 'pending')
      expect(active).toHaveLength(index + 1)
      expect(active.slice(0, index).map(value => value.operationId), 'unchanged prefix retains its original operation IDs').toEqual(ids)
      ids.push(active.at(-1)!.operationId)
      expect(store.recoverPart(boundary, gap, unit, parts, allow, 4096)).toBe(false)
    }
    expect(retained(store).copies).toBe(count)
    expect(store.recoverableGaps(boundary, 0)).toEqual([])
    for (const id of ids) {
      const next = store.next(boundary)!
      expect(next.operationId).toBe(id)
      const rows = measuredMediaRows(store, bytes.length, () => expect(qualify(store, next)).toBe('qualified'))
      expect(rows, 'a complete current prefix needs no historical media reads').toBeLessThanOrEqual(count)
      store.claimResourceUpload(id, allow)
      store.settleResourceUpload(id, 1, upload)
      expect(store.claimNext(boundary, id, allow, adapter)?.operationId).toBe(id)
      store.settle(id, 1, { state: 'confirmed', mapping: { messageId: id } })
    }
    expect(store.list(boundary).every(value => value.state === 'confirmed')).toBe(true)
    console.info({ kind, recoveredParts: count, retained: retained(store) })
  })

  it(`${kind} reuses the unattempted second part when the first recovers across a restart`, () => {
    const { store, open, bytes, qualify, retained, upload } = fixture(kind, 128 * 1024)
    const page = nativeMediaPage(kind, [null, bytes])
    store.commitPage(boundary, store.checkpoint(boundary, 'local'), page.page, allow, page)
    const original = store.next(boundary)!
    expect(original.fragment).toEqual({ ordinal: 0, count: 1 })
    expect(qualify(store, original)).toBe('qualified')
    const gap = store.recoverableGaps(boundary)[0]!.gap
    const parts = new Map(page.resolvedText).set(publicationPartKey(gap.part!), resource(kind, bytes))
    store.database.close()
    const owner = open()
    expect(owner.recoverPart(boundary, gap, page.units[0]!, parts, allow, 4096)).toBe(true)
    expect(owner.recoverPart(boundary, gap, page.units[0]!, parts, allow, 4096)).toBe(false)
    expect(qualify(owner, original), 'the former single-part snapshot cannot qualify the updated pair').toBe('unavailable')
    const history = owner.list(boundary)
    expect(history.map(value => value.state)).toEqual(['pending', 'pending'])
    expect(history[0]).toEqual({ ...original, fragment: { ordinal: 1, count: 2 }, sourceRevision: history[1]!.sourceRevision })
    expect(history[1]).toMatchObject({ fragment: { ordinal: 0, count: 2 }, payload: { kind, part: { selector: { partIndex: 0 } } } })
    expect(retained(owner).copies).toBe(2)
    expect(owner.database.prepare('SELECT fragment_ordinal,source_revision FROM connector_publication_operation WHERE operation_id=?')
      .get(original.operationId)).toEqual({ fragment_ordinal: 1, source_revision: history[1]!.sourceRevision })
    const repeat = nativeMediaPage(kind, [bytes, bytes], 'repeat')
    owner.commitPage(boundary, owner.checkpoint(boundary, 'local'), repeat.page, allow, repeat)
    expect(owner.list(boundary)).toEqual(history)
    owner.database.close()
    const reopened = open()
    for (const value of history) {
      const next = reopened.next(boundary)!
      expect(next.operationId).toBe(value.operationId)
      expect(qualify(reopened, next)).toBe('qualified')
      reopened.claimResourceUpload(value.operationId, allow)
      reopened.settleResourceUpload(value.operationId, 1, upload)
      reopened.claimNext(boundary, value.operationId, allow, adapter)
      reopened.settle(value.operationId, 1, { state: 'confirmed', mapping: { messageId: value.operationId } })
    }
    expect(reopened.list(boundary).map(value => value.state)).toEqual(['confirmed', 'confirmed'])
    expect(retained(reopened).copies).toBe(2)
  })

  it(`${kind} does not reuse a pending second part with different admission evidence`, () => {
    const { store, bytes } = fixture(kind)
    const page = nativeMediaPage(kind, [null, bytes])
    store.commitPage(boundary, store.checkpoint(boundary, 'local'), page.page, allow, page)
    const original = store.next(boundary)!
    const changed = store.database.prepare(`UPDATE connector_publication_operation
      SET operation_json=json_set(operation_json,'$.sourceProofs[0].revision','another-observation') WHERE operation_id=?`).run(original.operationId)
    expect(changed.changes).toBe(1)
    const gap = store.recoverableGaps(boundary)[0]!.gap
    const parts = new Map(page.resolvedText).set(publicationPartKey(gap.part!), resource(kind, bytes))
    expect(store.recoverPart(boundary, gap, page.units[0]!, parts, allow, 4096)).toBe(true)
    expect(store.inspect(original.operationId)).toMatchObject({ fragment: original.fragment, sourceRevision: original.sourceRevision, state: 'superseded' })
    const replacement = store.next(boundary)!
    expect(replacement.state).toBe('pending')
    expect(replacement.operationId).not.toBe(original.operationId)
  })

  it.each(['caption', 'replacement'] as const)(`${kind} keeps the second recovered upload across a %s`, change => {
    const { store, qualify, upload } = fixture(kind)
    const media = [Buffer.from('A'), Buffer.from('B')]
    const observe = (updated: boolean) => {
      const caption = updated && change === 'caption'
      const resources = updated && change === 'replacement' ? [Buffer.from('C'), media[1]!] : media
      const page = publicationPage(boundary, { ...native, cursor: caption ? 'caption' : 'media' }, [{
        id: 'reply', kind: 'assistant-message', messagePhase: 'final',
        contentParts: [...resources.map(bytes => ({ kind: 'resource' as const, resourceType: kind,
          reference: `original-${bytes.toString()}`, contentEligibility: 'public' as const })),
          ...(caption ? [{ kind: 'text' as const, text: 'caption', contentEligibility: 'public' as const }] : [])],
      }])
      const unit = page.units[0]!
      for (const [index, bytes] of resources.entries()) {
        const key = publicationPartKey({ record: unit.records[0]!.reference!, selector: unit.event.content[index]!.selector })
        page.resolvedText.set(key, updated ? resource(kind, bytes) : { kind: `${kind}-unavailable` })
      }
      store.commitPage(boundary, store.checkpoint(boundary, 'local'), page.page, allow, page)
      return page
    }
    const page = observe(false)
    for (const bytes of media) {
      const gap = store.recoverableGaps(boundary, 0)[0]!.gap
      const parts = new Map(page.resolvedText).set(publicationPartKey(gap.part!), resource(kind, bytes))
      expect(store.recoverPart(boundary, gap, page.units[0]!, parts, allow, 4096)).toBe(true)
    }
    for (const index of [0, 1]) {
      const next = store.next(boundary)!
      expect(qualify(store, next)).toBe('qualified')
      store.claimResourceUpload(next.operationId, allow)
      if (index === 1 && change === 'replacement') {
        store.settleResourceUpload(next.operationId, 1, { state: 'unknown' })
        observe(true)
        const request = { operationId: next.operationId, source: { kind: 'content-upload' as const, attempt: 1 } }
        const retry = store.retry(request, allow)
        expect(retry.accepted).toBe(true)
        expect(qualify(store, retry.operation), 'replacement preserves the original upload retry').toBe('qualified')
        expect(store.retry(request, allow).accepted).toBe(false)
        expect(store.recoverableGaps(boundary, 0)).toEqual([])
        return
      }
      const uploaded = store.settleResourceUpload(next.operationId, 1, upload)
      if (index === 1) {
        observe(true)
        expect(qualify(store, uploaded), 'an appended caption preserves the frozen media prefix').toBe('qualified')
      }
      expect(store.claimNext(boundary, next.operationId, allow, adapter)?.operationId).toBe(next.operationId)
      store.settle(next.operationId, 1, { state: 'confirmed', mapping: { messageId: next.operationId } })
    }
    const caption = store.next(boundary)!
    expect(caption.payload).toMatchObject({ kind: 'speech', text: 'caption' })
    expect(qualify(store, caption)).toBe('qualified')
    expect(store.recoverableGaps(boundary, 0)).toEqual([])
  })

  it.each(['confirmed', 'unknown', 'leading', 'middle', 'mismatch', 'wrong-source'] as const)(`${kind} verifies a second attachment after a caption edit (%s)`, state => {
    const { store, open, qualify, retained, upload } = fixture(kind)
    const media = [Buffer.from('first'), Buffer.from('second')]
    const observe = (caption: string, complete: boolean) => {
      const attachments = media.map(bytes => ({ kind: 'resource' as const, resourceType: kind,
        reference: bytes.toString(), contentEligibility: 'public' as const }))
      const position = state === 'leading' ? 0 : state === 'middle' ? 1 : 2
      const text = { kind: 'text' as const, text: caption, contentEligibility: 'public' as const }
      const page = publicationPage(boundary, { ...native, cursor: caption }, [{
        id: 'mixed', kind: 'assistant-message', messagePhase: 'final',
        contentParts: [...attachments.slice(0, position), text, ...attachments.slice(position)],
      }])
      const unit = page.units[0]!
      for (const [index, bytes] of media.entries()) {
        const key = publicationPartKey({ record: unit.records[0]!.reference!, selector: unit.event.content[index < position ? index : index + 1]!.selector })
        page.resolvedText.set(key, complete || index === 0 ? resource(kind, bytes) : { kind: `${kind}-unavailable` })
      }
      store.commitPage(boundary, store.checkpoint(boundary, 'local'), page.page, allow, page)
      return page
    }
    const page = observe('caption', false)
    const prefix = state === 'leading' ? ['speech', kind] : state === 'middle' ? [kind, 'speech'] : [kind]
    for (const expected of prefix) {
      const first = store.next(boundary)!
      expect(first.payload.kind).toBe(expected)
      expect(qualify(store, first)).toBe('qualified')
      if (expected === kind) {
        store.claimResourceUpload(first.operationId, allow)
        store.settleResourceUpload(first.operationId, 1, upload)
      }
      expect(store.claimNext(boundary, first.operationId, allow, adapter)?.operationId).toBe(first.operationId)
      store.settle(first.operationId, 1, { state: 'confirmed', mapping: { messageId: first.operationId } })
    }
    const gap = store.recoverableGaps(boundary, 0)[0]!.gap
    const parts = new Map(page.resolvedText).set(publicationPartKey(gap.part!), resource(kind, media[1]!))
    expect(store.recoverPart(boundary, gap, page.units[0]!, parts, allow, 4096)).toBe(true)
    const second = store.next(boundary)!
    expect(second.payload.kind).toBe(kind)
    expect(qualify(store, second)).toBe('qualified')
    store.claimResourceUpload(second.operationId, allow)
    store.settleResourceUpload(second.operationId, 1, state === 'unknown' ? { state } : upload)
    observe('new caption', true)
    store.database.close()
    const owner = open()
    const request = { operationId: second.operationId, source: { kind: 'content-upload' as const, attempt: 1 } }
    const next = state === 'unknown' ? owner.retry(request, allow).operation : owner.next(boundary)!
    expect(next.operationId).toBe(second.operationId)
    if (state === 'mismatch' || state === 'wrong-source') {
      const changed = owner.database.prepare(`UPDATE connector_publication_operation
        SET operation_json=json_set(operation_json,?,'wrong')
        WHERE source_revision=? AND fragment_ordinal=2 AND state='superseded'`)
        .run(state === 'mismatch' ? '$.payload.text' : '$.sourceProofs[0].revision', second.sourceRevision)
      expect(changed.changes).toBe(1)
      expect(qualify(owner, next)).toBe('cancelled')
      return
    }
    expect(qualify(owner, next), 'the later caption cannot cancel the original media').toBe('qualified')
    expect(owner.recoverableGaps(boundary, 0)).toEqual([])
    expect(retained(owner).copies).toBe(2)
    if (state === 'unknown') {
      expect(owner.retry(request, allow).accepted).toBe(false)
      owner.claimResourceUpload(next.operationId, allow)
      owner.settleResourceUpload(next.operationId, 2, upload)
    }
    expect(owner.claimNext(boundary, next.operationId, allow, adapter)?.operationId).toBe(second.operationId)
    owner.settle(next.operationId, 1, { state: 'confirmed', mapping: { messageId: next.operationId } })
    const caption = owner.next(boundary)!
    expect(caption.payload).toMatchObject({ kind: 'speech', text: 'new caption' })
    expect(qualify(owner, caption)).toBe('qualified')
  })

  it(`${kind} authorization withdrawal retains the unknown attempt without granting a retry`, () => {
    const { store, commit, bytes } = fixture(kind)
    commit(store, bytes)
    const original = store.next(boundary)!
    store.claimResourceUpload(original.operationId, allow)
    store.settleResourceUpload(original.operationId, 1, { state: 'unknown' })
    const request = { operationId: original.operationId, source: { kind: 'content-upload' as const, attempt: 1 } }
    commit(store, null)
    expect(store.delivery(store.inspect(original.operationId)!).retrySource, 'a withdrawn resource cannot authorize a retry').toBeUndefined()
    expect(() => store.retry(request, allow), 'a withdrawn resource cannot authorize a retry').toThrow()
    expect(store.next(boundary)).toBeNull()
    commit(store, bytes)
    expect(store.next(boundary)).toBeNull()
    expect(store.retry(request, allow).accepted).toBe(true)
    expect(store.next(boundary)?.operationId).toBe(original.operationId)
  })

  it(`${kind} keeps one failed qualification until the same source can recover`, () => {
    const { store, open, page: nextPage, commit, qualify, bytes, retained, wal } = fixture(kind, 512 * 1024)
    const page = commit(store, bytes, true)
    const original = store.next(boundary)!
    // A previous writer retained another contribution without a qualified
    // original. Reading this attachment cannot repair that missing proof.
    retainUnqualifiedContributor(store, original)
    expect(qualify(store, original)).toBe('cancelled')
    const cancelled = store.list(boundary)
    expect(cancelled.map(o => [o.state, o.reason, o.attempt])).toEqual([
      ['cancelled', 'version-unavailable', undefined], ['cancelled', 'version-unavailable', undefined],
    ])
    const gaps = store.recoverableGaps(boundary)
    expect(gaps.length).toBeGreaterThan(0)
    const gap = gaps[0]!.gap
    expect(gap.code).toBe('PUBLICATION_PENDING_CONTENT_UNCONFIRMED')
    store.database.close()
    const owner = open(), before = retained(owner), start = wal()
    const retry = () => owner.recoverPart(boundary, gap, page.units[0]!, page.resolvedText, allow, 4096)
    for (let count = 0; count < 5; count++) {
      expect(retry(), 'the same unqualified source cannot wake another delivery').toBe(false)
      expect(owner.next(boundary)).toBeNull()
    }
    expect(retained(owner)).toEqual(before)
    expect(owner.list(boundary)).toEqual(cancelled)
    expect(owner.recoverableGaps(boundary)).toEqual(gaps)
    const repeatWriteBytes = wal() - start
    expect(repeatWriteBytes, 'unchanged recovery must not persist the media again').toBe(0)
    console.info({ kind, repeatedUnqualifiedReads: 5, repeatWriteBytes, retained: before })

    // A deferred page and then an unsuccessful anchored read must each
    // retain the existing retry target, including its original ordinal.
    const refresh = nextPage(bytes, true), key = publicationPartKey(gap.part!)
    refresh.resolvedText.set(key, { kind: 'resource-deferred' })
    owner.commitPage(boundary, owner.checkpoint(boundary, 'local'), refresh.page, allow, refresh)
    expect(owner.recoverableGaps(boundary)).toEqual(gaps)
    const unavailable = new Map(page.resolvedText).set(key, { kind: kind === 'image' ? 'image-unavailable' : 'file-unavailable' })
    const priorRead = wal()
    expect(owner.recoverPart(boundary, gap, page.units[0]!, unavailable, allow, 4096)).toBe(false)
    expect(wal() - priorRead).toBe(0)
    expect(owner.recoverableGaps(boundary)).toEqual(gaps)
    expect(owner.list(boundary)).toEqual(cancelled)

    // Release just the injected old-source fault. No new body, revision, or
    // attempt is supplied to recovery. A blanket revision ban would fail here.
    owner.database.prepare("DELETE FROM connector_publication_decision WHERE record_id='legacy-contribution'").run()
    // A single observed part can cover older cancellation attempts. It
    // cannot clear a different event or record revision in this Binding.
    const historical = [
      { ...gap, gapId: 'same-version' },
      { ...gap, gapId: 'later-read', code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' },
      { ...gap, gapId: 'other-event', event: { ...gap.event!, revision: 'later' } },
      { ...gap, gapId: 'other-part', part: { ...gap.part!, recordRevision: 'later' } },
    ]
    for (const entry of historical) owner.database.prepare(`INSERT INTO connector_publication_decision
      (binding_id,binding_revision,source_key,record_id,source_revision,reason,decision_json)
      VALUES (?,?,'unified',?,?,'content-accounted',?)`)
      .run(boundary.bindingId, boundary.revision, entry.gapId, entry.part!.recordRevision, JSON.stringify({ kind: 'gap', gap: entry, state: 'unresolved' }))
    expect(retry(), 'the original gap must recover once the complete version qualifies').toBe(true)
    expect(owner.recoverableGaps(boundary).map(row => row.gap.gapId)).toEqual(['other-event', 'other-part'])
    const restored = owner.next(boundary)!
    expect(restored.sourceRevision).toBe(original.sourceRevision)
    expect(restored.operationId).not.toBe(original.operationId)
    expect(qualify(owner, restored)).toBe('qualified')
    expect(Buffer.from(bytesOf(restored)).equals(bytes)).toBe(true)
    expect(owner.inspect(original.operationId)).toEqual(cancelled[0])
    expect(retry()).toBe(false)
    expect(retained(owner).copies).toBe(2)
  })

  it(`${kind} keeps a cancelled resource on its exact gap across late reply metadata`, () => {
    const { store, open, bytes, qualify, retained, wal, upload } = fixture(kind, 128 * 1024)
    const reply: AgentSessionHistoryItem = {
      id: 'reply', kind: 'assistant-message', messagePhase: 'final', turnId: 'turn', contentParts: [
        { kind: 'resource', resourceType: kind, reference: 'original', contentEligibility: 'public' },
        { kind: 'text', text: 'caption', contentEligibility: 'public' },
      ],
    }
    const page = publicationPage(boundary, { ...native, cursor: 'reply' }, [reply])
    const unit = page.units[0]!, part = { record: unit.records[0]!.reference!, selector: unit.event.content[0]!.selector }
    page.resolvedText.set(publicationPartKey(part), resource(kind, bytes))
    store.commitPage(boundary, store.checkpoint(boundary, 'local'), page.page, allow, { ...page, replyMetadata: true })
    const original = store.next(boundary)!
    retainUnqualifiedContributor(store, original)
    expect(qualify(store, original)).toBe('cancelled')
    const cancelled = store.list(boundary), gaps = store.recoverableGaps(boundary)
    store.database.close()
    const owner = open(), before = retained(owner)
    const recover = () => owner.recoverPart(boundary, gaps[0]!.gap, unit, page.resolvedText, allow, 4096, undefined, undefined, true)
    // The same attachment and missing contribution survive a later usage snapshot.
    const writes: number[] = []
    let repeatedRecoveryWriteBytes = 0
    for (const outputTokens of [11, 22]) {
      const usage = publicationPage(boundary, { ...native, cursor: 'usage-' + outputTokens }, [{
        id: 'usage', kind: 'activity', turnId: 'turn', contentParts: [], metrics: { scope: 'turn', usage: { outputTokens } },
      }])
      owner.commitPage(boundary, owner.checkpoint(boundary, 'local'), usage.page, allow, { ...usage, replyMetadata: true })
      const start = wal()
      if (outputTokens === 22) {
        const refresh = publicationPage(boundary, { ...native, cursor: 'deferred' }, [reply])
        refresh.resolvedText.set(publicationPartKey(part), { kind: 'resource-deferred' })
        owner.commitPage(boundary, owner.checkpoint(boundary, 'local'), refresh.page, allow, { ...refresh, replyMetadata: true })
        expect(owner.next(boundary), 'a deferred refresh must keep the original qualification gap').toBeNull()
      }
      const reads = vi.spyOn(owner.database, 'prepare')
      const progressed = recover(), statements = reads.mock.calls.map(([sql]) => sql)
      reads.mockRestore()
      expect(progressed, 'late reply metadata cannot requeue a still unqualified attachment').toBe(false)
      const plans = statements.filter(sql => /^SELECT\b/iu.test(sql))
        .flatMap(sql => owner.database.prepare('EXPLAIN QUERY PLAN ' + sql).all().map(row => String(row.detail)))
      const seek = plans.find(detail => /SEARCH .*connector_publication_gap_part.*<expr>=\?/u.test(detail))
      expect(seek, 'the recovery probe must seek this part within the original binding').toBeDefined()
      if (outputTokens === 11) console.info({ kind, seek })
      writes.push(wal() - start)
      expect(writes.at(-1)).toBeLessThan(bytes.length)
      const replay = wal()
      expect(recover()).toBe(false)
      repeatedRecoveryWriteBytes += wal() - replay
      expect(repeatedRecoveryWriteBytes).toBe(0)
      expect(owner.recoverableGaps(boundary)).toEqual(gaps)
      expect(owner.list(boundary)).toEqual(cancelled)
      expect(retained(owner)).toEqual(before)
    }
    console.info({ kind, resourceBytes: bytes.length, writes, repeatedRecoveryWriteBytes, retained: before })
    owner.database.prepare("DELETE FROM connector_publication_decision WHERE record_id='legacy-contribution'").run()
    expect(recover()).toBe(true)
    const restored = owner.next(boundary)!
    expect(restored.sourceRevision).not.toBe(original.sourceRevision)
    expect(qualify(owner, restored)).toBe('qualified')
    expect(Buffer.from(bytesOf(restored)).equals(bytes)).toBe(true)
    owner.claimResourceUpload(restored.operationId, allow)
    owner.settleResourceUpload(restored.operationId, 1, upload)
    owner.claimNext(boundary, restored.operationId, allow, adapter)
    owner.settle(restored.operationId, 1, { state: 'confirmed', mapping: { messageId: 'delivered' } })
    expect(owner.next(boundary)?.payload).toMatchObject({ kind: 'speech', replyMetadata: { metrics: { usage: { outputTokens: 22 } } } })
    expect(recover()).toBe(false)
    expect(owner.inspect(original.operationId)).toEqual(cancelled[0])
    expect(owner.recoverableGaps(boundary)).toEqual([])
    expect(retained(owner).copies).toBe(2)
  })

  it(`${kind} does not rematerialize a cancelled version with an unconfirmed frozen reply snapshot`, () => {
    const { store, bytes, qualify, retained, wal } = fixture(kind, 160 * 1024)
    const result = publicationPage(boundary, { ...native, cursor: 'replay' }, [{
      id: 'frozen', kind: 'assistant-message', messagePhase: 'final', contentParts: [
        { kind: 'resource', resourceType: kind, reference: 'original', contentEligibility: 'public' },
        { kind: 'text', text: 'caption', contentEligibility: 'public' },
      ],
    }])
    const unit = result.units[0]!, part = { record: unit.records[0]!.reference!, selector: unit.event.content[0]!.selector }
    result.resolvedText.set(publicationPartKey(part), resource(kind, bytes))
    store.commitPage(boundary, store.checkpoint(boundary, 'local'), result.page, allow, { ...result, replyMetadata: true })
    const original = store.next(boundary)!
    const snapshot = store.database.prepare("SELECT rowid,decision_json FROM connector_publication_decision WHERE json_extract(decision_json,'$.kind')='reply-snapshot'").get()!
    // Native replay must use its frozen witnesses. An unrelated metadata
    // snapshot cannot authorize this same group of attachment and caption.
    store.database.prepare("UPDATE connector_publication_decision SET decision_json=json_set(decision_json,'$.metadata.agentSessionId','wrong') WHERE rowid=?").run(Number(snapshot.rowid))
    expect(qualify(store, original)).toBe('cancelled')
    const gaps = store.recoverableGaps(boundary), gap = gaps[0]!.gap
    const after = store.checkpoint(boundary, 'local')
    const range = { from: native, through: { ...native, cursor: 'replay' } }
    // Replay the same page over an existing qualification gap. The Store
    // must attach the replay identity to the original, not a second gap.
    store.database.prepare('INSERT INTO connector_publication_native_recovery VALUES(?,?,?)')
      .run(boundary.bindingId, boundary.revision, JSON.stringify({ id: 'earlier-replay', phase: 'replaying',
        original: after, checkpoint: after, range, effectAfter: 0, validatedAfter: 0 }))
    const resolvedText = new Map(result.resolvedText).set(publicationPartKey(part), { kind: 'resource-deferred' })
    store.commitPage(boundary, after, { ...result.page, nativeRecoveryRange: range }, allow, { ...result, resolvedText, replyMetadata: true })
    expect(store.recoverableGaps(boundary)).toEqual(gaps)
    expect(store.database.prepare("SELECT json_extract(decision_json,'$.nativeRecoveryId') AS replay FROM connector_publication_decision WHERE record_id=?")
      .get(gap.gapId)?.replay).toBe('earlier-replay')
    const recover = () => store.recoverPart(boundary, gap, unit, result.resolvedText, allow, 4096)
    const before = retained(store), start = wal()
    expect(recover(), 'incomplete whole-version proof must retain the same gap').toBe(false)
    expect(wal() - start).toBe(0)
    expect(retained(store)).toEqual(before)
    store.database.prepare('UPDATE connector_publication_decision SET decision_json=? WHERE rowid=?').run(String(snapshot.decision_json), Number(snapshot.rowid))
    expect(recover()).toBe(true)
    const next = store.next(boundary)!
    expect(next.operationId).not.toBe(original.operationId)
    expect(next.sourceRevision).toBe(original.sourceRevision)
    expect(qualify(store, next)).toBe('qualified')
  })

  it(`${kind} old cancelled payload history does not multiply the frozen cohort read`, () => {
    const { store, commit, bytes, qualify, upload } = fixture(kind)
    commit(store, bytes)
    const originals: string[] = []
    for (let index = 0; index < 8; index++) {
      const prior = store.next(boundary)!
      originals.push(prior.operationId)
      store.database.exec(`UPDATE connector_publication_decision SET decision_json=json_remove(decision_json,'$.purpose')
        WHERE json_extract(decision_json,'$.kind')='representation'`)
      expect(qualify(store, prior)).toBe('cancelled')
      commit(store, bytes)
    }
    const current = store.next(boundary)!
    store.claimResourceUpload(current.operationId, allow)
    const uploaded = store.settleResourceUpload(current.operationId, 1, upload)
    commit(store, bytes, true)
    expect(store.next(boundary)?.operationId).toBe(current.operationId)
    const materialized = measuredMediaRows(store, bytes.length, () => expect(qualify(store, uploaded)).toBe('qualified'))
    expect(materialized, 'historical bodies must stay outside the returned SQL rows').toBe(2)
    expect(originals.every(id => store.inspect(id)?.state === 'cancelled')).toBe(true)
  })

  it(`${kind} shrink retires only the obsolete tail and repeated observations stay bounded`, () => {
    const { store, bytes, commit, qualify, retained, wal } = fixture(kind)
    commit(store, bytes, true)
    const tail = store.list(boundary).at(-1)!
    expect(tail.payload.kind).toBe('speech')
    commit(store, bytes)
    const current = store.next(boundary)!
    expect(store.inspect(tail.operationId)).toMatchObject({ state: 'cancelled', reason: 'original-speech-withdrawn' })
    expect(qualify(store, current), 'retired tail cannot cancel a valid replacement').toBe('qualified')
    const before = retained(store), start = wal()
    for (let index = 0; index < 8; index++) {
      commit(store, bytes)
      expect(store.next(boundary)?.operationId, 'an unchanged pending original must keep its operation').toBe(current.operationId)
    }
    expect(retained(store)).toEqual(before)
    expect(Number(before.copies)).toBeLessThanOrEqual(2)
    const repeatWriteBytes = wal() - start
    expect(repeatWriteBytes, 'replay must not write another resource').toBeLessThan(bytes.length)
    expect(store.recoverableGaps(boundary, 0)).toEqual([])
    console.info({ kind, observations: 8, repeatWriteBytes, retainedBytes: before.bytes, copies: before.copies })
    expect(qualify(store, current)).toBe('qualified')
    expect(Buffer.from(bytesOf(store.inspect(current.operationId)!)).equals(bytes)).toBe(true)
    commit(store, bytes, true)
    const restored = store.list(boundary).at(-1)!
    expect(restored.operationId).not.toBe(tail.operationId)
    expect(restored).toMatchObject({ state: 'pending', payload: { kind: 'speech', text: 'trailing text' } })
    expect(qualify(store, restored)).toBe('qualified')
  })

  it(`${kind} preserves actual cancelled originals and admits newly qualified identical bytes`, () => {
    const { store, open, bytes, commit, qualify } = fixture(kind)
    commit(store, bytes)
    const original = store.next(boundary)!
    store.database.exec(`UPDATE connector_publication_decision SET decision_json=json_remove(decision_json,'$.purpose','$.contentEligibility')
      WHERE json_extract(decision_json,'$.kind')='representation'`)
    expect(qualify(store, original)).toBe('cancelled')
    store.database.close()
    const reopened = open()
    commit(reopened, bytes)
    const restored = reopened.next(boundary)
    expect(restored, 'a new valid observation must recover the cancelled media').toBeTruthy()
    expect(restored!.operationId).not.toBe(original.operationId)
    expect(qualify(reopened, restored!)).toBe('qualified')
    expect(reopened.inspect(original.operationId)).toMatchObject({ state: 'cancelled', payload: original.payload })
  })

  it(`${kind} identical decisions stay untouched while real changes still reach the original projection`, () => {
    const { store, bytes, commit, qualify, upload, retained } = fixture(kind)
    commit(store, bytes)
    const first = store.next(boundary)!
    expect(qualify(store, first)).toBe('qualified')
    store.claimResourceUpload(first.operationId, allow)
    store.settleResourceUpload(first.operationId, 1, upload)
    store.claimNext(boundary, first.operationId, allow, adapter)
    store.settle(first.operationId, 1, { state: 'confirmed', mapping: { messageId: 'original' } })
    store.database.exec(`CREATE TEMP TABLE observed_updates(identical INTEGER);
      CREATE TEMP TRIGGER observe_updates AFTER UPDATE ON connector_publication_decision
      BEGIN INSERT INTO observed_updates VALUES (OLD.decision_json IS NEW.decision_json AND OLD.reason IS NEW.reason); END`)
    commit(store, bytes)
    expect(store.database.prepare('SELECT * FROM observed_updates').all(), 'unchanged decisions cannot be rewritten').toEqual([])
    expect(retained(store).copies).toBe(1)
    const next = Buffer.from(bytes)
    next[next.length - 1] ^= 1
    commit(store, next)
    expect(store.database.prepare('SELECT 1 FROM observed_updates WHERE identical=0').get()).toBeDefined()
    let replacement = store.next(boundary)!
    if (kind === 'file') {
      expect(replacement).toMatchObject({ effect: 'withdraw', predecessorOperationId: first.operationId })
      expect(store.claimNext(boundary, replacement.operationId, allow, adapter)?.prepared?.request.method).toBe('DELETE')
      store.settle(replacement.operationId, 1, { state: 'confirmed', mapping: { messageId: 'original' } })
      const withdrawal = replacement
      replacement = store.next(boundary)!
      expect(replacement.predecessorOperationId).toBe(withdrawal.operationId)
    }
    expect(replacement.effect).toBe('upsert')
    expect(qualify(store, replacement)).toBe('qualified')
    expect(Buffer.from(bytesOf(replacement)).equals(next)).toBe(true)
    expect(Buffer.from(bytesOf(store.inspect(first.operationId)!)).equals(bytes)).toBe(true)
    expect(() => publicationEffectContext(replacement).readResource(publicationResourceDescriptor(first))).toThrow()
    expect(retained(store).copies).toBe(2)
  })

  it(`${kind} upload and dispatch retain the exact resource through retry and reopen`, () => {
    const { store, open, bytes, commit, upload, qualify, wal, retained } = fixture(kind, 512 * 1024)
    const initial = wal()
    commit(store, bytes)
    const operation = store.next(boundary)!, id = operation.operationId
    const writes = [wal() - initial]
    expect(qualify(store, operation)).toBe('qualified')
    const other = open()
    const change = (action: () => unknown) => {
      const start = wal()
      action()
      writes.push(wal() - start)
      expect(retained(other).copies).toBe(1)
      const row = other.database.prepare('SELECT operation_json,state FROM connector_publication_operation WHERE operation_id=?').get(id)!
      const decoded = JSON.parse(String(row.operation_json)) as PublicationOperation
      expect(decoded.state).toBe(row.state)
      expect(JSON.stringify(decoded)).toBe(row.operation_json)
      expect(decoded).toEqual(store.inspect(id))
      expect(Buffer.from(bytesOf(decoded)).equals(bytes)).toBe(true)
      expect(JSON.stringify(publicDelivery(decoded))).not.toContain(bytes.toString('base64').slice(0, 128))
    }
    other.database.exec('BEGIN IMMEDIATE')
    try {
      expect(() => store.claimResourceUpload(id, allow)).toThrowError(expect.objectContaining({ code: 'PUBLICATION_STORAGE_UNCONFIRMED' }))
      expect(other.inspect(id)).toEqual(operation)
    } finally { other.database.exec('ROLLBACK') }
    store.database.exec(`CREATE TEMP TRIGGER fail_upload BEFORE UPDATE ON connector_publication_operation
      BEGIN SELECT RAISE(ABORT, 'controlled storage failure'); END`)
    expect(() => store.claimResourceUpload(id, allow)).toThrowError(expect.objectContaining({ code: 'PUBLICATION_STORAGE_UNCONFIRMED' }))
    store.database.exec('DROP TRIGGER fail_upload')
    expect(other.inspect(id)).toEqual(operation)
    change(() => expect(store.claimResourceUpload(id, allow)).toBeTruthy())
    const start = wal()
    expect(other.claimResourceUpload(id, allow)).toBeNull()
    expect(wal() - start).toBe(0)
    change(() => store.settleResourceUpload(id, 1, { state: 'unknown' }))
    const request = { operationId: id, source: { kind: 'content-upload' as const, attempt: 1 } }
    expect(() => other.retry(request, () => false)).toThrow()
    change(() => expect(other.retry(request, allow).accepted).toBe(true))
    const replay = wal()
    expect(store.retry(request, allow).accepted).toBe(false)
    expect(wal() - replay).toBe(0)
    change(() => store.claimResourceUpload(id, allow))
    change(() => store.settleResourceUpload(id, 2, upload))
    change(() => expect(store.claimNext(boundary, id, allow, adapter)).toBeTruthy())
    change(() => store.settle(id, 1, { state: 'confirmed', mapping: { messageId: 'delivered' } }))
    store.database.close()
    other.database.close()
    const reopened = open()
    expect(reopened.inspect(id)).toMatchObject({ state: 'confirmed', mapping: { messageId: 'delivered' }, uploads: [{ state: 'unknown' }, upload] })
    expect(Buffer.from(bytesOf(reopened.inspect(id)!)).equals(bytes)).toBe(true)
    expect(reopened.next(boundary)).toBeNull()
    const retainedBytes = Number(retained(reopened).bytes)
    console.info({ kind, writes, retainedBytes })
    expect(retainedBytes).toBeLessThan(bytes.toString('base64').length + 8 * 1024)
  })
}

it('shares only the exact first cancelled image and expands every original byte before downgrade', () => {
  const { store, open, bytes, commit, qualify, retained, wal } = fixture('image', 128 * 1024)
  const cancel = () => {
    commit(store, bytes)
    const pending = store.next(boundary)!
    store.database.exec(`UPDATE connector_publication_decision SET decision_json=json_remove(decision_json,'$.purpose','$.contentEligibility')
      WHERE json_extract(decision_json,'$.kind')='representation'`)
    expect(qualify(store, pending)).toBe('cancelled')
    expect(store.inspect(pending.operationId)).toEqual({ ...pending, state: 'cancelled', reason: 'version-unavailable' })
    return pending.operationId
  }
  const head = cancel(), second = cancel(), third = cancel()
  const saved = (s: PublicationStore, id: string) => String(s.database.prepare(
    'SELECT operation_json FROM connector_publication_operation WHERE operation_id=?').get(id)!.operation_json)
  const sharedBytes = Number(retained(store).bytes)
  expect(sharedBytes).toBeLessThan(bytes.toString('base64').length + 24 * 1024)
  expect([second, third].map(id => JSON.parse(saved(store, id)).cancelledImageV1)).toEqual([head, head])
  const originals = [head, second, third].map(id => JSON.stringify(store.inspect(id)))
  expect(store.rewriteCancelledImage(second, 'inline')).toBe(true)
  expect(store.rewriteCancelledImage(third, 'inline')).toBe(true)
  expect([head, second, third].map(id => saved(store, id))).toEqual(originals)
  const before = Number(retained(store).bytes)
  expect(store.rewriteCancelledImage(head, 'shared-v1')).toBe(false)
  const changeRevision = store.database.prepare(
    'UPDATE connector_publication_operation SET binding_revision=? WHERE operation_id=?')
  changeRevision.run(boundary.revision + 1, head)
  expect(store.rewriteCancelledImage(second, 'shared-v1')).toBe(false)
  changeRevision.run(boundary.revision, head)
  store.database.prepare('INSERT INTO connector_publication_attempt(operation_id,attempt) VALUES(?,1)').run(head)
  expect(store.rewriteCancelledImage(second, 'shared-v1')).toBe(false)
  store.database.prepare('DELETE FROM connector_publication_attempt WHERE operation_id=?').run(head)
  expect(store.rewriteCancelledImage(second, 'shared-v1')).toBe(true)
  expect(store.rewriteCancelledImage(third, 'shared-v1')).toBe(true)
  const after = Number(retained(store).bytes)
  expect(before - after).toBeGreaterThan(bytes.length * 2)
  expect(saved(store, head)).toBe(originals[0])
  const start = wal()
  expect(store.rewriteCancelledImage(second, 'shared-v1')).toBe(false)
  expect(wal()).toBe(start)
  store.database.close()
  const reopened = open()
  expect(reopened.list(boundary)).toEqual(originals.map(raw => JSON.parse(raw)))
  expect(Buffer.from(bytesOf(reopened.inspect(third)!))).toEqual(bytes)
  expect(reopened.next(boundary)).toBeNull()
  const replace = (raw: string) => reopened.database.prepare(
    'UPDATE connector_publication_operation SET operation_json=? WHERE operation_id=?').run(raw, head)
  const original = JSON.parse(originals[0]!)
  replace(JSON.stringify({ ...original, target: { ...original.target, application: { ...original.target.application, issuer: 'other' } } }))
  expect(() => reopened.inspect(third)).toThrow(/original cancelled image/)
  expect(() => reopened.rewriteCancelledImage(second, 'inline')).toThrow(/original cancelled image/)
  original.payload.image.dataBase64 = randomBytes(bytes.length).toString('base64')
  replace(JSON.stringify(original))
  expect(() => reopened.inspect(second)).toThrow(/original cancelled image/)
  replace(originals[0]!)
  expect(reopened.rewriteCancelledImage(second, 'inline')).toBe(true)
  expect(reopened.rewriteCancelledImage(third, 'inline')).toBe(true)
  expect([head, second, third].map(id => saved(reopened, id))).toEqual(originals)
  reopened.database.prepare('INSERT INTO connector_publication_attempt(operation_id,attempt) VALUES(?,1)').run(third)
  expect(reopened.rewriteCancelledImage(third, 'shared-v1')).toBe(false)
  console.info({ before, after, imageBytes: bytes.length })
})


it('keeps receipts and independent speech available when a cancelled original image is damaged', () => {
  const { store, commit, bytes, qualify } = fixture('image')
  const originals = []
  for (let i = 0; i < 2; i++) {
    commit(store, bytes)
    const pending = store.next(boundary)!
    store.database.exec(`UPDATE connector_publication_decision SET decision_json=json_remove(decision_json,'$.purpose','$.contentEligibility')
      WHERE json_extract(decision_json,'$.kind')='representation'`)
    expect(qualify(store, pending)).toBe('cancelled')
    originals.push({ ...pending, state: 'cancelled' as const, reason: 'version-unavailable' as const })
  }
  const receipts = originals.map(operation => publicDelivery(operation))
  store.database.prepare(`UPDATE connector_publication_operation SET operation_json=json_set(operation_json,'$.payload.image.dataBase64',?)
    WHERE operation_id=?`).run(randomBytes(bytes.length).toString('base64'), originals[0]!.operationId)
  expect(() => store.inspect(originals[1]!.operationId)).toThrow(/original cancelled image/)
  expect(store.deliveries(boundary)).toEqual(receipts)
  expect(store.inspectDelivery(originals[1]!.operationId)).toEqual(receipts[1])
  const next = publicationPage(boundary, { ...native, cursor: 'independent' }, [
    { id: 'reply', kind: 'assistant-message', messagePhase: 'final', contentParts: [
      { kind: 'resource', resourceType: 'image', reference: 'original-ref', contentEligibility: 'public' }] },
    { id: 'independent', kind: 'assistant-message', messagePhase: 'final', contentParts: [
      { kind: 'text', text: 'Independent speech', contentEligibility: 'public' }] },
  ])
  store.commitPage(boundary, store.checkpoint(boundary, 'local'), next.page, allow, next)
  expect(store.next(boundary)?.payload).toMatchObject({ kind: 'speech', text: 'Independent speech' })
  expect(store.checkpoint(boundary, 'local')).toEqual(next.page.checkpoint)
  expect(() => store.inspect(originals[1]!.operationId)).toThrow(/original cancelled image/)
})
