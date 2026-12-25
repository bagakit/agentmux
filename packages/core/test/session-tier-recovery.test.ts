import { afterEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { AgentMuxFileAgentSessionStore, agentSessionRetirementRevision } from '../src/agent-session-store.js'
import { readCapturedProcessHistory } from '../src/captured-history-contract.js'
import { AgentMuxStorageRecovery, hashRecoveryFile, snapshotRecoveryFile } from '../src/storage-recovery.js'
import { sessionRecoverySource } from '../src/storage-recovery-sources.js'
import { holdSessionInputRestore, recoveryInputNamespace } from '../src/session-input-restoration.js'
import { assertInlineSnapshot, inlineSnapshotRevision } from '../src/session-tier-recovery.js'
import { compactSessionDatabase } from '../src/session-compaction.js'
import { isColdFrame } from '../src/captured-cold-file.js'
import { capturedStorageRecords, capturedStorageSession, mixedToolOutput } from './helpers/captured-history-fixture.js'

const owned: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const path of owned.splice(0)) await rm(path, { recursive: true, force: true })
})

async function fixture(legacy = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-tier-')))
  owned.push(root)
  const file = join(root, legacy ? 'agent-sessions.sqlite' : 'original.sqlite'), cold = file + '.cold'
  const store = new AgentMuxFileAgentSessionStore(legacy ? join(root, 'agent-sessions.json') : file)
  const session = capturedStorageSession(root), id = session.agentSessionId
  await store.compareAndSwap(null, session)
  const records = capturedStorageRecords(14)
  if (legacy) {
    await writeFile(join(root, 'semantic-owner.lock'), '', { mode: 0o600 })
    const db = new DatabaseSync(file)
    try {
      db.exec('PRAGMA auto_vacuum=NONE; VACUUM; CREATE TABLE previous_load(x); INSERT INTO previous_load VALUES(zeroblob(4194304)); DROP TABLE previous_load')
    } finally { db.close() }
    const at = records.at(-1)!.updatedAt + 1
    records.push({ id: 'final', agentSessionId: id, kind: 'assistant_message', source: 'native-hook', status: 'complete',
      createdAt: at, updatedAt: at, title: 'Final', content: '  original final reply\n' })
  }
  const output = mixedToolOutput('stable output', 240)
  for (const item of records) {
    if (item.kind === 'tool_call') { item.status = 'complete'; item.toolOutput = output }
    await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item })
  }
  const stop = { kind: 'stop' as const, reservationId: 'closed-record', ownerId: 'tier-test', ownerPid: process.pid,
    agentSessionId: id, expectedRun: session.run, operationId: 'closed-record', expiresAt: Date.now() + 60000,
    stopOperation: { daemonInstance: 'tier-test', operationKey: 'no-runtime', runId: session.run.runId } }
  await store.reserveLifecycle(stop)
  const retired = (await store.commitLifecycle(stop, null))!
  const input = { hostId: 'local', agentSessionId: id, expectedRetiredAt: retired.observedAt,
    expectedRetirementRevision: agentSessionRetirementRevision(retired), tier: 'cold' as const }
  const page = await store.readCapturedHistory(id, { limit: records.length })
  const read = (path = file) => new AgentMuxFileAgentSessionStore(path).readCapturedHistory(id, { limit: records.length })
  const offload = async () => {
    let result = await store.tierRecord(input)
    for (let n = 0; result.nextSequence !== null && n < 64 && !result.frames; n++)
      result = await store.tierRecord({ ...input, afterSequence: result.nextSequence })
    expect(result.frames).toBeGreaterThan(0)
    expect(result.reusableBytes).toBeGreaterThan(result.allocatedBytes)
    return result
  }
  return { root, file, cold, store, id, input, page, read, offload, retired, session, stop }
}

function blocks(file: string) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const page = (name: string) => Number(db.prepare('PRAGMA ' + name).get()![name])
    const used = (page('page_count') - page('freelist_count')) * page('page_size')
    return { used, size: page('page_count') * page('page_size'), rows: db.prepare('SELECT sequence,revision,item_json FROM captured_record_versions ORDER BY sequence').all() }
  } finally { db.close() }
}

it('hands off only closed process details, makes a standalone backup and returns the same physical frames', async ({ task }) => {
  const f = await fixture(), before = blocks(f.file)
  const fileBefore = (await stat(f.file)).blocks * 512
  const old = await f.store[readCapturedProcessHistory](f.id, { limit: 100 })
  const result = await f.offload()
  const after = blocks(f.file), files = await readdir(f.cold)
  const allocated = (await Promise.all(files.map(async name => (await stat(join(f.cold, name))).blocks * 512))).reduce((a,b) => a+b, 0)
  expect(after.used + allocated).toBeLessThan(before.used)
  expect(after.size + allocated).toBeLessThan(before.size)
  const fileAfter = (await stat(f.file)).blocks * 512
  Object.assign(task.meta, { before: before.used, after: after.used, fileBefore, fileAfter, allocated, result })
  expect(await f.read()).toEqual(f.page)
  expect(await f.store[readCapturedProcessHistory](f.id, { limit: 100 })).toEqual(old)
  const saved = await f.store.captureRecovery(join(f.root, 'snapshot'))
  const copy = saved.members.find(m => m.kind === 'session-database')!.file
  expect(blocks(copy).rows).toEqual(before.rows)
  expect(await f.read(copy)).toEqual(f.page)
  expect(await readdir(f.cold)).toEqual(files)
  const warm = { ...f.input, tier: 'inline' as const }
  expect((await f.store.tierRecord(warm)).frames).toBe(result.frames)
  expect(await readdir(f.cold)).toEqual([])
  expect(blocks(f.file).rows).toEqual(before.rows)
  expect((await f.store.tierRecord(warm)).frames).toBe(0)
  expect(await f.read()).toEqual(f.page)
  expect(await f.read(copy)).toEqual(f.page)
})

it.runIf(process.platform === 'darwin')('preserves the cold segment and the original ordered record across an offline legacy rebuild', async ({ task }) => {
  const f = await fixture(true)
  const tier = await f.offload()
  const segment = join(f.cold, (await readdir(f.cold))[0]!)
  const digest = await hashRecoveryFile(segment)
  const before = blocks(f.file)
  const result = await compactSessionDatabase(f.root, true)
  expect(result).toMatchObject({ status: 'compacted', before: { incremental: false }, after: { incremental: true } })
  expect(blocks(f.file).rows).toEqual(before.rows)
  expect(await hashRecoveryFile(segment)).toEqual(digest)
  expect(await f.read()).toEqual(f.page)
  const point = await f.store.captureRecovery(join(f.root, 'independent'))
  const copy = point.members.find(m => m.kind === 'session-database')!.file
  expect((await f.store.tierRecord({ ...f.input, tier: 'inline' })).frames).toBe(tier.frames)
  expect(await readdir(f.cold)).toEqual([])
  expect(await f.read()).toEqual(f.page)
  expect(await f.read(copy)).toEqual(f.page)
  Object.assign(task.meta, { tier, result, records: f.page.records.length })
})

it('qualifies an imported offline database against its own cold details before publishing a standalone restore', async ({ onTestFinished }) => {
  const f = await fixture()
  await f.offload()
  const sourcePath = join(f.root, 'offline.sqlite'), detached = join(f.root, 'detached')
  await rename(f.file, sourcePath)
  await rename(f.cold, detached)
  const owner = new AgentMuxStorageRecovery(join(f.root, 'recovery'), 'tier-test', [sessionRecoverySource(f.store)])
  onTestFinished(() => owner.dispose())
  const { sha256 } = await hashRecoveryFile(sourcePath)
  const { generationId, manifestHash } = await owner.importSessionBackup({ sourcePath, sha256 })
  const request = { generationId, manifestHash, operationId: 'missing-original-segment' }
  const preview = await owner.restorePreflight(request)
  const result = await owner.restoreApply(request.operationId)
  const gap = { state: 'unavailable', items: [{ memberId: 'database', state: 'unavailable', code: 'RECOVERY_SESSION_COLD_SEGMENT_UNAVAILABLE' }] }
  expect(result).toMatchObject(gap)
  expect(preview).toEqual(result)
  await expect(stat(f.file)).rejects.toMatchObject({ code: 'ENOENT' })

  // A matching segment at the original target can complete the private candidate.
  // Neither later publication nor cold reads may still depend on that file.
  await rename(detached, f.cold)
  const operationId = 'confirmed-original-segment'
  expect((await owner.restorePreflight({ ...request, operationId })).state).toBe('prepared')
  await rename(f.cold, detached)
  expect((await owner.restoreApply(operationId)).state).toBe('complete')
  expect(await f.read()).toEqual(f.page)
  expect((await hashRecoveryFile(owner.blobPath(sha256))).sha256).toBe(sha256)
  expect((await hashRecoveryFile(sourcePath)).sha256).toBe(sha256)
})

it('yields after bounded input and visits an inline-only snapshot once', async ({ task }) => {
  const db = new DatabaseSync(':memory:')
  let reads = 0
  try {
    db.function('observed', { deterministic: true }, value => { reads++; return value })
    db.exec(`CREATE TABLE captured_record_versions(raw TEXT, item_json TEXT GENERATED ALWAYS AS (observed(raw)) VIRTUAL);
      WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM seq WHERE x<8193)
        INSERT INTO captured_record_versions(raw) SELECT 'null' FROM seq`)
    reads = 0
    const pending = assertInlineSnapshot(db)
    const first = reads
    await pending
    expect(first).toBe(2048)
    expect(reads).toBe(8193)
    Object.assign(task.meta, { first, reads })
  } finally { db.close() }
})

it('checks the entire signed SQLite rowid range, including a batch boundary above safe integers', async () => {
  const f = await fixture()
  await f.offload()
  const locator = blocks(f.file).rows.find(({ item_json }) => item_json instanceof Uint8Array && isColdFrame(item_json))!.item_json!
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE captured_record_versions(item_json TEXT NOT NULL)')
    const put = db.prepare('INSERT INTO captured_record_versions(rowid,item_json) VALUES (?,?)')
    const gap = { code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' }
    const last = (1n << 63n) - 1n
    for (const rowid of [-(1n << 63n), 0n, last]) {
      put.run(rowid, locator)
      await expect(assertInlineSnapshot(db)).rejects.toMatchObject(gap)
      db.exec('DELETE FROM captured_record_versions')
    }
    db.exec(`WITH RECURSIVE ids(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM ids WHERE id<2047)
      INSERT INTO captured_record_versions SELECT 'null' FROM ids`)
    put.run(last - 1n, 'null')
    put.run(last, locator)
    await expect(assertInlineSnapshot(db)).rejects.toMatchObject(gap)
    db.prepare('DELETE FROM captured_record_versions WHERE rowid=?').run(last - 1n)
    db.prepare('UPDATE captured_record_versions SET item_json=? WHERE rowid=?').run('null', last)
    await expect(assertInlineSnapshot(db)).resolves.toBeUndefined()
  } finally { db.close() }
})

it('refuses a fresh complete capture after losing both the segment registry and directory', async () => {
  const f = await fixture()
  const previous = await f.store.captureRecovery(join(f.root, 'before'))
  const copy = previous.members.find(member => member.kind === 'session-database')!.file
  await f.offload()
  const db = new DatabaseSync(f.file)
  try { db.exec('DROP TABLE captured_cold_segments') } finally { db.close() }
  const detached = join(f.root, 'detached')
  await rename(f.cold, detached)
  const original = await hashRecoveryFile(f.file)
  await expect(sessionRecoverySource(f.store).capture(join(f.root, 'missing-both')))
    .rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' })
  expect(await hashRecoveryFile(f.file)).toEqual(original)
  expect(await f.read(copy)).toEqual(f.page)
  await rename(detached, f.cold)
  expect(await f.read()).toEqual(f.page)
})

it('checks old prepared imports and orphan locators even after losing both the registry and directory', async ({ onTestFinished }) => {
  const f = await fixture()
  await f.offload()
  const sourcePath = join(f.root, 'offline.sqlite'), directory = join(f.root, 'recovery')
  await rename(f.file, sourcePath)
  await rename(f.cold, join(f.root, 'detached'))
  const db = new DatabaseSync(sourcePath)
  try { db.exec('DROP TABLE captured_cold_segments') } finally { db.close() }
  const { sha256 } = await hashRecoveryFile(sourcePath)
  const legacy = sessionRecoverySource(f.store)
  // Previous owners held pending inputs in a private copy, without resolving
  // external frames. Persist that operation through the real preparation journal.
  legacy.prepareRestore = async (members, output) => {
    const member = members[0]!, file = join(output, 'database.sqlite')
    await mkdir(output, { mode: 0o700 })
    await snapshotRecoveryFile(member.file, file)
    const candidate = new DatabaseSync(file)
    try {
      const incarnation = String(candidate.prepare('SELECT incarnation FROM identity').get()!.incarnation)
      candidate.exec('BEGIN IMMEDIATE')
      holdSessionInputRestore(candidate, recoveryInputNamespace(incarnation, member.operationId, member.sha256))
      candidate.exec('COMMIT')
    } finally { candidate.close() }
    const digest = (await hashRecoveryFile(file)).sha256
    expect(digest).not.toBe(member.sha256)
    const stale = member.operationId === 'stale-preparation' ? { revision: inlineSnapshotRevision(member.sha256) } : {}
    return { state: 'prepared', members: [{ ...member, file, sha256: digest, ...stale }] }
  }
  const previous = new AgentMuxStorageRecovery(directory, 'tier-test', [legacy])
  const ids = ['old-preparation', 'stale-preparation']
  const { generationId, manifestHash } = await previous.importSessionBackup({ sourcePath, sha256 })
  const request = { generationId, manifestHash }
  try {
    for (const operationId of ids) expect((await previous.restorePreflight({ ...request, operationId })).state).toBe('prepared')
  } finally { await previous.dispose() }
  const owner = new AgentMuxStorageRecovery(directory, 'tier-test', [sessionRecoverySource(f.store)])
  onTestFinished(() => owner.dispose())
  for (const operationId of ids) expect(await owner.restoreApply(operationId)).toMatchObject({
    state: 'unknown', items: [{ memberId: 'database', code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' }]
  })
  expect(await owner.restorePreflight({ ...request, operationId: 'new-preparation' })).toMatchObject({
    state: 'unavailable', items: [{ memberId: 'database', code: 'RECOVERY_SESSION_COLD_SEGMENT_UNAVAILABLE' }]
  })
  await expect(stat(f.file)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('keeps a missing segment retryable, refuses incomplete capture and clears only the original on deletion', async () => {
  const f = await fixture()
  await f.offload()
  const name = (await readdir(f.cold))[0]!, path = join(f.cold, name), moved = join(f.root, 'detached')
  await rename(path, moved)
  await expect(f.store.captureRecovery(join(f.root, 'incomplete'))).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' })
  await expect(f.store.tierRecord({ ...f.input, tier: 'inline' })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' })
  await rename(moved, path)
  expect(await f.read()).toEqual(f.page)
  let closed = (await f.store.deleteRecord(f.retired, 'delete-after-archive')).retirement
  for (let n = 0; n < 24 && closed.recordDeletion!.phase === 'pending'; n++) closed = await f.store.cleanRecord(closed)
  expect(closed.recordDeletion?.phase).toBe('complete')
  expect(await readdir(f.cold)).toEqual([])
})

it('rejects stale targets, recovers a rolled-back file without the plan and preserves a committed segment after a lost reply', async () => {
  const f = await fixture()
  await expect(f.store.tierRecord({ ...f.input, expectedRetiredAt: 1 })).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
  const writer = f.store as unknown as { commit(signal?: AbortSignal, attempting?: () => void): Promise<void> }
  const original = writer.commit.bind(writer)
  // Let the reservation commit. Simulate process loss just before publication.
  vi.spyOn(writer, 'commit').mockImplementationOnce(original).mockImplementationOnce(async () => { throw new Error('before commit') })
  await expect(f.store.tierRecord(f.input)).rejects.toBeDefined()
  expect(await f.read()).toEqual(f.page)
  expect((await readdir(f.cold)).length).toBe(1)
  const restarted = new AgentMuxFileAgentSessionStore(f.file)
  expect((await restarted.tierRecord({ ...f.input, tier: 'inline' })).frames).toBe(0)
  expect(await readdir(f.cold)).toEqual([])
  vi.spyOn(writer, 'commit').mockImplementationOnce(original).mockImplementationOnce(async (...args) => { await original(...args); throw new Error('reply lost') })
  await expect(f.store.tierRecord(f.input)).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_DURABILITY_UNCONFIRMED' })
  expect((await readdir(f.cold)).length).toBeGreaterThan(0)
  expect(await f.read()).toEqual(f.page)
  const reopen = { kind: 'reopen' as const, reservationId: 'pending', ownerId: 'test', ownerPid: process.pid,
    agentSessionId: f.id, operationId: 'pending', callerOperationId: 'call', expectedRetirement: f.retired, expiresAt: Date.now()+60000 }
  await f.store.reserveLifecycle(reopen)
  await expect(f.store.tierRecord({ ...f.input, tier: 'inline' })).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
})

it('finishes a confirmed return to inline after interruption before handing the same keys off again', async () => {
  const f = await fixture()
  const original = await f.offload()
  const writer = f.store as unknown as { commit(signal?: AbortSignal, attempting?: () => void): Promise<void> }
  const commit = writer.commit.bind(writer)
  vi.spyOn(writer, 'commit').mockImplementationOnce(async (...args) => { await commit(...args); throw new Error('warm response lost') })
  await expect(f.store.tierRecord({ ...f.input, tier: 'inline' })).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_DURABILITY_UNCONFIRMED' })
  expect(await f.read()).toEqual(f.page)
  expect((await readdir(f.cold)).length).toBe(1)
  const reopened = new AgentMuxFileAgentSessionStore(f.file)
  expect((await reopened.tierRecord(f.input)).frames).toBe(original.frames)
  expect((await readdir(f.cold)).length).toBe(1)
  expect(await f.read()).toEqual(f.page)
})

it('does not confirm a standalone snapshot or an inline record when a directory entry was lost', async () => {
  const f = await fixture()
  await f.offload()
  const db = new DatabaseSync(f.file)
  try { db.exec('DELETE FROM captured_cold_segments') } finally { db.close() }
  expect(await f.read()).toEqual(f.page)
  const unavailable = { code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' }
  await expect(f.store.captureRecovery(join(f.root, 'incomplete'))).rejects.toMatchObject(unavailable)
  await expect(f.store.tierRecord({ ...f.input, tier: 'inline' })).rejects.toMatchObject(unavailable)
  const before = blocks(f.file).rows
  let retired = (await f.store.deleteRecord(f.retired, 'missing-directory')).retirement
  await expect((async () => {
    for (let n = 0; n < 24 && retired.recordDeletion!.phase === 'pending'; n++) retired = await f.store.cleanRecord(retired)
  })()).rejects.toBeDefined()
  expect((await f.store.readRetiredAgentSession(f.id))?.recordDeletion?.phase).toBe('pending')
  expect(blocks(f.file).rows).toEqual(before)
  expect((await readdir(f.cold)).length).toBe(1)
})

it('keeps a verified segment if an interrupted return to inline left a damaged original', async () => {
  const f = await fixture()
  await f.offload()
  const writer = f.store as unknown as { commit(signal?: AbortSignal, attempting?: () => void): Promise<void> }
  const commit = writer.commit.bind(writer)
  vi.spyOn(writer, 'commit').mockImplementationOnce(async (...args) => { await commit(...args); throw new Error('interrupted') })
  const target = { ...f.input, tier: 'inline' as const }
  await expect(f.store.tierRecord(target)).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_DURABILITY_UNCONFIRMED' })
  const db = new DatabaseSync(f.file)
  try {
    expect(db.prepare(`UPDATE captured_record_versions SET item_json=zeroblob(90)
      WHERE sequence=(SELECT first_sequence FROM captured_cold_segments LIMIT 1)`).run().changes).toBe(1)
  } finally { db.close() }
  await expect(new AgentMuxFileAgentSessionStore(f.file).tierRecord(target)).rejects.toBeDefined()
  expect((await readdir(f.cold)).length).toBe(1)
})

it('keeps a reopened history available and only accepts the new retirement for a downgrade', async () => {
  const f = await fixture()
  const before = blocks(f.file).rows
  await f.offload()
  const reopen = { kind: 'reopen' as const, reservationId: 'again', ownerId: 'test', ownerPid: process.pid,
    agentSessionId: f.id, operationId: 'again', expectedRetirement: f.retired, expiresAt: Date.now() + 60000 }
  const run = { runId: 'reopened' }
  await f.store.reserveLifecycle(reopen)
  await f.store.commitLifecycle(reopen, { ...f.session, run, retiredRuns: [f.session.run],
    reopenedFrom: { run: f.session.run, source: 'user', observedAt: f.retired.observedAt } })
  const inline = { ...f.input, tier: 'inline' as const }
  await expect(f.store.tierRecord(inline)).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
  expect(await f.read()).toEqual(f.page)
  const snapshot = await f.store.captureRecovery(join(f.root, 'reopened-snapshot'))
  const file = snapshot.members.find(member => member.kind === 'session-database')!.file
  expect(await f.read(file)).toEqual(f.page)
  const stop = { ...f.stop, reservationId: 'new-close', operationId: 'new-close', expectedRun: run,
    stopOperation: { ...f.stop.stopOperation, runId: run.runId, operationKey: 'new-close' } }
  await f.store.reserveLifecycle(stop)
  const retired = (await f.store.commitLifecycle(stop, null))!
  await expect(f.store.tierRecord(inline)).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
  const result = await f.store.tierRecord({ ...inline, expectedRetiredAt: retired.observedAt,
    expectedRetirementRevision: agentSessionRetirementRevision(retired) })
  expect(result.frames).toBeGreaterThan(0)
  expect(blocks(f.file).rows).toEqual(before)
  expect(await readdir(f.cold)).toEqual([])
})

it('keeps a complete cold original when a member row was lost outside record deletion', async () => {
  const f = await fixture()
  await f.offload()
  const db = new DatabaseSync(f.file)
  try {
    expect(db.prepare(`DELETE FROM captured_record_versions
      WHERE sequence=(SELECT first_sequence FROM captured_cold_segments LIMIT 1)`).run().changes).toBe(1)
  } finally { db.close() }
  const unavailable = { code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' }
  await expect(f.store.captureRecovery(join(f.root, 'missing-row'))).rejects.toMatchObject(unavailable)
  await expect(f.store.tierRecord({ ...f.input, tier: 'inline' })).rejects.toMatchObject(unavailable)
  expect((await readdir(f.cold)).length).toBe(1)
})
