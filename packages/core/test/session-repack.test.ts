import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi, type TestContext } from 'vitest'
import { AgentMuxFileAgentSessionStore as Store } from '../src/agent-session-store.js'
import * as confirmation from '../src/sqlite-commit-confirmation.js'
import * as clone from '../src/native-file-clone.js'
import * as space from '../src/storage-snapshot.js'
import type { AgentTimelineItem } from '../src/types.js'
import { capturedStorageRecords, capturedStorageSession, capturedStorageSessionId as id } from './helpers/captured-history-fixture.js'

const readers = { direct: [Store], recovery: [Store], rollback: [Store] }
const source = capturedStorageRecords(1)[1]!
const tool = (n: number): AgentTimelineItem => ({
  ...source, id: 'tool-' + String(n).padStart(128, 'x'), title: n % 2 ? '工具'.repeat(300) : 'Tool',
  status: 'complete', toolOutput: 'x'.repeat(n % 2 ? 5100 : 950)
})

function inspect(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return db.prepare(`SELECT incarnation,
      (SELECT count(*) FROM captured_record_versions WHERE typeof(item_json)='blob') AS frames,
      (SELECT count(*) FROM captured_process_headers WHERE typeof(header_json)='blob') AS headers,
      (SELECT count(*) FROM captured_order_tree_nodes WHERE typeof(record_id)='blob') AS refs
      FROM identity`).get()!
  } finally { db.close() }
}

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-session-repack-')))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'sessions.sqlite'), store = new Store(path)
  await store.compareAndSwap(null, capturedStorageSession(root))
  const append = (n: number) => store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: tool(n) })
  for (let n = 0; n < 18; n++) await append(n)
  const expectedIncarnation = String(inspect(path).incarnation)
  const admit = () => store.reconcileCapturedOrderFormat({ expectedIncarnation, readers, checkpoints: true })
  const cut = (reader: Store, through: number) => reader.readCapturedHistory(id,
    { throughSequence: through, order: { through, before: [] }, limit: through })
  const run = (signal?: AbortSignal) => store.repackCapturedHistory(expectedIncarnation, signal)
  return { store, path, expectedIncarnation, root, admit, append, cut, run }
}

it('reuses committed work after interruption and preserves original versions through a portable copy and rollback', async t => {
  const { store, path, expectedIncarnation, root, admit, append, cut, run } = await fixture(t)
  const initial = inspect(path)
  const first = await cut(store, 16)
  await expect(run()).rejects.toThrow(/Admit/)
  await admit()
  await expect(store.repackCapturedHistory('other')).rejects.toThrow(/Admit/)
  await expect(new Store(path).repackCapturedHistory(expectedIncarnation)).rejects.toThrow(/Admit/)
  const interrupted = new AbortController()
  const check = vi.spyOn(space, 'requireRecoverySpace')
  check.mockResolvedValueOnce().mockImplementationOnce(async () => interrupted.abort(new Error('interrupted')))
  try { await expect(run(interrupted.signal)).rejects.toThrow(/interrupted/) }
  finally { check.mockRestore() }
  const partial = inspect(path)
  expect(Number(partial.frames)).toBeGreaterThan(Number(initial.frames))
  expect(partial.headers).toBe(initial.headers)
  expect(await cut(new Store(path), 16)).toEqual(first)
  await append(18)
  const mixed = await cut(store, 19)
  const result = await run()
  Object.assign(t.task.meta, { result })
  expect(result.before.allocatedBytes).toBeGreaterThan(0)
  expect(result.after.volumeAvailableBytes).toBeGreaterThan(0)
  expect(result.frames.changed).toBe(1)
  expect(result.headers.changed).toBeGreaterThan(0)
  expect(result.order.changed).toBeGreaterThan(0)
  expect(result.order.savedPayloadBytes).toBeGreaterThan(0)
  expect(await run()).toMatchObject({ frames: { changed: 0 }, headers: { changed: 0 }, order: { changed: 0 } })
  expect(await cut(new Store(path), 16)).toEqual(first)
  expect(await cut(new Store(path), 19)).toEqual(mixed)
  const copy = await store.captureRecovery(join(root, 'snapshot'))
  expect(copy.gaps).toEqual([])
  const file = copy.members.find(member => member.kind === 'session-database')!.file
  expect(inspect(file)).toMatchObject({ headers: 0, refs: 0 })
  expect(await cut(new Store(file), 19)).toEqual(mixed)
  await store.reconcileCapturedOrderFormat({ expectedIncarnation, readers: { ...readers, rollback: 'inline' } })
  expect(inspect(path)).toMatchObject({ headers: 0, refs: 0 })
  expect(await cut(new Store(path), 16)).toEqual(first)
  expect(await cut(new Store(path), 19)).toEqual(mixed)
})

it('does no maintenance after revocation, insufficient space or shared allocation', async t => {
  const { store, path, expectedIncarnation, admit, run } = await fixture(t)
  await admit()
  const initial = inspect(path)
  if (process.platform === 'darwin') {
    const flag = vi.spyOn(clone, 'nativeFileAllocation')
      .mockReturnValueOnce({ kind: 'shared', cloneId: 1n }).mockReturnValueOnce({ kind: 'ineligible' })
    const shared = vi.spyOn(clone, 'darwinPrivateBytes').mockReturnValueOnce(0n)
    try {
      await expect(run()).rejects.toThrow(/unshared/)
      expect(shared).not.toHaveBeenCalled()
      await expect(run()).rejects.toThrow(/unshared/)
    } finally { flag.mockRestore(); shared.mockRestore() }
  }
  const check = vi.spyOn(space, 'requireRecoverySpace').mockRejectedValueOnce(new Error('no space'))
  try { await expect(run()).rejects.toThrow(/no space/) }
  finally { check.mockRestore() }
  expect(inspect(path)).toEqual(initial)
  await new Store(path).reconcileCapturedOrderFormat({ expectedIncarnation, readers: { ...readers, rollback: 'inline' } })
  await new Store(path).reconcileCapturedOrderFormat({ expectedIncarnation, readers, checkpoints: true })
  await expect(store.repackCapturedHistory(expectedIncarnation)).rejects.toThrow(/authorization/)
  expect(inspect(path)).toEqual(initial)
})

it('reconfirms the file and directory on an unchanged retry after a lost receipt', async t => {
  const { path, admit, run } = await fixture(t)
  await admit()
  const before = inspect(path)
  const failed = vi.spyOn(confirmation, 'confirmSqliteCommit').mockRejectedValue(new Error('receipt lost'))
  try {
    await expect(run()).rejects.toThrow('receipt lost')
    expect(Number(inspect(path).refs)).toBeGreaterThan(Number(before.refs))
    await expect(run()).rejects.toThrow('receipt lost')
  } finally { failed.mockRestore() }
  expect(await run()).toMatchObject({ frames: { changed: 0 }, headers: { changed: 0 }, order: { changed: 0 } })
})

it('withholds compatibility when a direct reader loses an intermediate cut or a copy loses its summary', async t => {
  const { store, expectedIncarnation, path } = await fixture(t)
  const before = inspect(path)
  class LostCut extends Store {
    override async readCapturedHistory(...args: Parameters<Store['readCapturedHistory']>) {
      const page = await super.readCapturedHistory(...args)
      return page.stream.sequence === 4 ? { ...page, records: page.records.slice(1) } : page
    }
  }
  class LostHeader extends Store {
    override async captureRecovery(directory: string) {
      const copy = await super.captureRecovery(directory)
      const db = new DatabaseSync(copy.members.find(m => m.kind === 'session-database')!.file)
      try { db.exec("UPDATE captured_process_headers SET header_json='{}' WHERE sequence=2") }
      finally { db.close() }
      return copy
    }
  }
  for (const Reader of [LostCut, LostHeader]) {
    const builds = [Reader]
    await expect(store.reconcileCapturedOrderFormat({ expectedIncarnation, checkpoints: true,
      readers: { direct: builds, rollback: builds, recovery: builds } }))
      .rejects.toThrow(Reader === LostCut ? /original order/ : /summary/)
    expect(inspect(path)).toEqual(before)
  }
})

it('limits an expansion batch by draft path size and resumes the original cut after a space failure', async t => {
  const { store, path, admit, expectedIncarnation, cut } = await fixture(t)
  await admit()
  for (let n = 0; n < 15; n++) {
    const item = { ...tool(n), id: 'x'.repeat(80000) + n, title: 'Tool', toolOutput: 'ok' }
    await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item })
  }
  const frozen = await cut(store, 33)
  const remaining = () => {
    const db = new DatabaseSync(path, { readOnly: true })
    try { return Number(db.prepare('SELECT count(*) AS n FROM captured_order_roots WHERE root_id<0').get()!.n) }
    finally { db.close() }
  }
  expect(remaining()).toBe(15)
  const rollback = () => store.reconcileCapturedOrderFormat({ expectedIncarnation, readers: { ...readers, rollback: 'inline' } })
  const check = vi.spyOn(space, 'requireRecoverySpace')
  check.mockResolvedValueOnce().mockResolvedValueOnce().mockRejectedValueOnce(new Error('low space'))
  try { await expect(rollback()).rejects.toThrow('low space') }
  finally { check.mockRestore() }
  expect(remaining()).toBeGreaterThan(0)
  expect(remaining()).toBeLessThan(15)
  expect(await cut(new Store(path), 33)).toEqual(frozen)
  await rollback()
  expect(remaining()).toBe(0)
  expect(await cut(new Store(path), 33)).toEqual(frozen)
})
