import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { AgentMuxFileAgentSessionStore, agentSessionRetirementRevision } from '../src/agent-session-store.js'
import { readCapturedProcessHistory } from '../src/captured-history-contract.js'
import { capturedStorageRecords, capturedStorageSession, mixedToolOutput } from './helpers/captured-history-fixture.js'

const owned: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const path of owned.splice(0)) await rm(path, { recursive: true, force: true })
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'amx-tier-'))
  owned.push(root)
  const file = join(root, 'original.sqlite'), cold = file + '.cold'
  const store = new AgentMuxFileAgentSessionStore(file)
  const session = capturedStorageSession(root), id = session.agentSessionId
  await store.compareAndSwap(null, session)
  const records = capturedStorageRecords(14)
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
