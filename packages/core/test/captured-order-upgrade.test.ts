import { createHash } from 'node:crypto'
import { copyFile, mkdtemp, readFile, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi, type TestContext } from 'vitest'
import * as confirmation from '../src/sqlite-commit-confirmation.js'
import * as snapshot from '../src/storage-snapshot.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import type { CapturedOrderPosition } from '../src/captured-history-contract.js'
import { capturedStorageRecords, capturedStorageSession, capturedStorageSessionId } from './helpers/captured-history-fixture.js'

const builds = [AgentMuxFileAgentSessionStore]
const readers = { direct: builds, rollback: builds, recovery: builds } as const
const inline = { mode: 'inline', writeMode: 'inline', expanded: 0 }
const admitted = { mode: 'reference-v1', writeMode: 'reference-v1', expanded: 0 }
const downgrade = { ...readers, rollback: 'inline' } as const
const id = capturedStorageSessionId
const items = capturedStorageRecords(32).filter(item => item.kind === 'tool_call').map(item => ({
  ...item, id: `${item.id}/${'长标识🙂'.repeat(8)}`
}))

function inspect(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return {
      app: db.prepare('PRAGMA application_id').get()!.application_id,
      version: db.prepare('PRAGMA user_version').get()!.user_version,
      incarnation: String(db.prepare('SELECT incarnation FROM identity').get()!.incarnation),
      roots: db.prepare('SELECT * FROM captured_order_roots ORDER BY through_sequence').all(),
      nodes: db.prepare('SELECT * FROM captured_order_tree_nodes ORDER BY node_id').all()
    }
  } finally { db.close() }
}

type Snapshot = ReturnType<typeof inspect>
const references = (cut: Snapshot) => cut.nodes.filter(node => node.record_id instanceof Uint8Array)

function skipExpansion(db: DatabaseSync, nodeId: number) {
  db.exec(`CREATE TRIGGER skip_expansion BEFORE UPDATE OF record_id ON captured_order_tree_nodes
    WHEN OLD.node_id=${nodeId} BEGIN SELECT RAISE(IGNORE); END`)
}

// Reconstruct every key from the original commits, independently of the reference reader.
function expanded(cut: Snapshot) {
  return { ...cut, app: 0x414d5353,
    nodes: cut.nodes.map(node => ({ ...node, record_id: items[Number(node.first_sequence) - 1]!.id })) }
}

async function append(store: AgentMuxFileAgentSessionStore, start: number, end: number) {
  for (let index = start; index < end; index++) {
    const result = await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: items[index]! })
    expect(result.changed).toBe(true)
    expect(result.position.sequence).toBe(index + 1)
  }
}

async function fixture(onTestFinished: TestContext['onTestFinished']) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-order-upgrade-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'sessions.sqlite')
  const store = new AgentMuxFileAgentSessionStore(path)
  await store.compareAndSwap(null, capturedStorageSession(root))
  await append(store, 0, 6)
  const original = inspect(path)
  expect(original.nodes.length).toBeGreaterThan(6)
  expect(original).toEqual(expanded(original))
  const epoch = (await store.readCapturedHistory(id, { limit: 1 })).stream.epoch
  return { root, path, store, original, epoch, expectedIncarnation: original.incarnation }
}

async function readCut(path: string, epoch: string, through: number) {
  let before: CapturedOrderPosition = []
  const expected = items.slice(0, through).reverse()
  for (let offset = 0; offset < through; offset += 3) {
    const reader = new AgentMuxFileAgentSessionStore(path)
    const page = await reader.readCapturedHistory(id, { epoch, throughSequence: through, order: { through, before }, limit: 3 })
    expect(page.stream).toMatchObject({ epoch, sequence: through, gaps: [] })
    expect(page.records.map(record => record.item)).toEqual(expected.slice(offset, offset + 3))
    expect(page.more).toBe(offset + 3 < through)
    if (page.more) {
      expect(page.nextOrderBefore?.length).toBeGreaterThan(0)
      before = page.nextOrderBefore!
    } else expect(page.nextOrderBefore).toBeNull()
  }
}

it('requires each reader and the exact original incarnation before enabling reference writes', async ({ onTestFinished }) => {
  const { store, path, original, expectedIncarnation } = await fixture(onTestFinished)
  const other = await fixture(onTestFinished)
  expect(other.expectedIncarnation).not.toBe(expectedIncarnation)
  await expect(other.store.reconcileCapturedOrderFormat({ expectedIncarnation, readers })).rejects.toThrow(/incarnation/)
  expect(inspect(other.path)).toEqual(other.original)
  for (const role of ['direct', 'rollback', 'recovery'] as const) {
    const result = await store.reconcileCapturedOrderFormat({ expectedIncarnation, readers: { ...readers, [role]: 'unknown' } })
    expect(result).toEqual(inline)
  }
  expect(await store.reconcileCapturedOrderFormat({ expectedIncarnation, readers: downgrade })).toEqual(inline)
  expect(inspect(path)).toEqual(original)
  await append(store, 6, 10)
  const prior = inspect(path)
  expect(prior).toEqual(expanded(prior))
  expect(await store.reconcileCapturedOrderFormat({ expectedIncarnation, readers })).toEqual(admitted)
  expect(inspect(path)).toEqual({ ...prior, app: 0x414d5352 })
  await append(store, 10, 14)
  const mixed = inspect(path)
  expect(references(mixed).length).toBeGreaterThan(0)
  expect(mixed.nodes.slice(0, prior.nodes.length)).toEqual(prior.nodes)
  expect(mixed.roots.slice(0, prior.roots.length)).toEqual(prior.roots)
  await expect(store.reconcileCapturedOrderFormat({ expectedIncarnation: other.expectedIncarnation, readers: downgrade }))
    .rejects.toThrow(/incarnation/)
  expect(inspect(path)).toEqual(mixed)
  const result = await store.reconcileCapturedOrderFormat({ expectedIncarnation, readers: { ...readers, recovery: 'unknown' } })
  expect(result).toEqual({ ...admitted, writeMode: 'inline' })
  expect(inspect(path)).toEqual(mixed)
  await append(store, 14, 18)
  expect(references(inspect(path))).toEqual(references(mixed))
})

it('reopens mixed roots without inheriting permission and restores an independent inline backup', async ({ onTestFinished }) => {
  const { root, store, path, original, epoch, expectedIncarnation } = await fixture(onTestFinished)
  await store.reconcileCapturedOrderFormat({ expectedIncarnation, readers })
  await append(store, 6, 12)
  const mixed = inspect(path)
  expect(references(mixed).length).toBeGreaterThan(0)
  const reopened = new AgentMuxFileAgentSessionStore(path)
  await append(reopened, 12, 16)
  const live = inspect(path)
  expect(live.nodes.length).toBeGreaterThan(mixed.nodes.length)
  expect(references(live)).toEqual(references(mixed))
  expect(live.version).toBe(original.version)
  expect(live.app).toBe(0x414d5352)
  const capture = await reopened.captureRecovery(join(root, 'private'))
  expect(capture.gaps).toEqual([])
  expect(capture.revision).toBe(expectedIncarnation)
  const member = capture.members.find(entry => entry.kind === 'session-database')!
  expect(member.target).toBe(path)
  expect(inspect(member.file)).toEqual(expanded(live))
  expect(inspect(path)).toEqual(live)
  for (const through of [6, 12, 16]) await readCut(path, epoch, through)

  // Exercise missing-member recovery against the original markers in the private fixture.
  await rename(path, join(root, 'retained.sqlite'))
  const sha256 = createHash('sha256').update(await readFile(member.file)).digest('hex')
  expect(await reopened.restoreRecoveryMember({ ...member, sha256, operationId: 'restore-original' })).toBe('restored')
  expect(inspect(path)).toEqual(expanded(live))
  for (const through of [6, 12, 16]) await readCut(path, epoch, through)
})

it('withholds the old header on failed expansion, then retries and fences a previously admitted writer', async ({ onTestFinished }) => {
  const { path, store, epoch, expectedIncarnation } = await fixture(onTestFinished)
  await store.reconcileCapturedOrderFormat({ expectedIncarnation, readers })
  await append(store, 6, 15)
  const mixed = inspect(path)
  const refs = references(mixed)
  expect(refs.length).toBeGreaterThan(1)
  const rollback = new AgentMuxFileAgentSessionStore(path)
  expect(await rollback.reconcileCapturedOrderFormat({ expectedIncarnation, readers })).toEqual(admitted)
  await append(rollback, 15, 18)
  const beforeFault = inspect(path)
  const beforeRefs = references(beforeFault)
  expect(beforeRefs.length).toBeGreaterThan(refs.length)
  const request = { expectedIncarnation, readers: downgrade }
  const fault = new DatabaseSync(path)
  try {
    skipExpansion(fault, Number(beforeRefs.at(-1)!.node_id))
    await expect(rollback.reconcileCapturedOrderFormat(request)).rejects.toThrow(/unconfirmed/)
    expect(inspect(path)).toEqual(beforeFault)
    fault.exec('DROP TRIGGER skip_expansion')
  } finally { fault.close() }
  await append(rollback, 18, 20)
  await append(store, 20, 22)
  const retry = inspect(path)
  expect(retry.nodes.length).toBeGreaterThan(beforeFault.nodes.length)
  expect(references(retry)).toEqual(beforeRefs)
  await readCut(path, epoch, 22)
  expect(await rollback.reconcileCapturedOrderFormat(request)).toEqual({ ...inline, expanded: beforeRefs.length })
  expect(inspect(path)).toEqual(expanded(retry))
  expect(await rollback.reconcileCapturedOrderFormat(request)).toEqual(inline)
  await append(store, 22, 26)
  const after = inspect(path)
  expect(after).toEqual(expanded(after))
  await readCut(path, epoch, 15)
  await readCut(path, epoch, 26)
  expect(await rollback.reconcileCapturedOrderFormat({ expectedIncarnation, readers })).toEqual(admitted)
  await append(store, 26, 29)
  expect(references(inspect(path))).toHaveLength(0)
  await append(rollback, 29, 32)
  expect(references(inspect(path)).length).toBeGreaterThan(0)
  await readCut(path, epoch, 32)
})

it('keeps a committed expansion batch under the reference header and retries only remaining keys', async ({ onTestFinished }) => {
  const { store, path, epoch, expectedIncarnation } = await fixture(onTestFinished)
  await store.reconcileCapturedOrderFormat({ expectedIncarnation, readers })
  await append(store, 6, 12)
  const request = { expectedIncarnation, readers: downgrade }
  const fault = new DatabaseSync(path)
  try {
    // Repeat a real path copy, preserving its original anchor and every sort fact.
    // This crosses a batch boundary without hundreds of unrelated timeline commits.
    const copied = fault.prepare(`WITH RECURSIVE copies(i) AS (
        VALUES(1) UNION ALL SELECT i+1 FROM copies WHERE i<512)
      INSERT INTO captured_order_tree_nodes
        (session_id,epoch,lane,position,first_sequence,record_id,recorded_at,left_id,right_id,height)
      SELECT session_id,epoch,lane,position,first_sequence,record_id,recorded_at,left_id,right_id,height
        FROM captured_order_tree_nodes CROSS JOIN copies WHERE node_id=(
          SELECT max(node_id) FROM captured_order_tree_nodes WHERE typeof(record_id)='blob')`).run()
    expect(copied.changes).toBe(512)
    const before = inspect(path)
    const pending = before.nodes.slice(0, -512)
    expect(pending.length).toBeGreaterThan(1)
    const remaining = references(before).filter(row => pending.includes(row))
    expect(remaining.length).toBeGreaterThan(0)
    skipExpansion(fault, Number(remaining.at(-1)!.node_id))
    await expect(store.reconcileCapturedOrderFormat(request)).rejects.toThrow(/unconfirmed/)
    const complete = expanded(before)
    expect(inspect(path)).toEqual({ ...before, nodes: [...pending, ...complete.nodes.slice(-512)] })
    await readCut(path, epoch, 12)
    fault.exec('DROP TRIGGER skip_expansion')
    const next = new AgentMuxFileAgentSessionStore(path)
    expect(await next.reconcileCapturedOrderFormat(request)).toEqual({ ...inline, expanded: remaining.length })
    expect(inspect(path)).toEqual(complete)
    await readCut(path, epoch, 12)
  } finally { fault.close() }
})

it.for(['rollback', 'backup'])('rejects an inline header with surviving references during %s', async (operation, { onTestFinished }) => {
  const { root, store, path, epoch, expectedIncarnation } = await fixture(onTestFinished)
  await store.reconcileCapturedOrderFormat({ expectedIncarnation, readers })
  await append(store, 6, 12)
  const mixed = inspect(path)
  expect(references(mixed).length).toBeGreaterThan(0)
  const fault = new DatabaseSync(path)
  try { fault.exec('PRAGMA application_id=0x414d5353') } finally { fault.close() }
  const damaged = { ...mixed, app: 0x414d5353 }
  expect(inspect(path)).toEqual(damaged)
  const reopened = new AgentMuxFileAgentSessionStore(path)
  const attempt = operation === 'backup' ? reopened.captureRecovery(join(root, 'damaged-point'))
    : reopened.reconcileCapturedOrderFormat({ expectedIncarnation, readers: downgrade })
  await expect(attempt).rejects.toThrow(/captured order|reference/i)
  expect(inspect(path)).toEqual(damaged)
  await readCut(path, epoch, 6)
})

it('uses each distinct reader in isolation before admitting its deployment', async ({ onTestFinished }) => {
  const { store, path, expectedIncarnation, original } = await fixture(onTestFinished)
  const paths = new Set<string>()
  class LostCut extends AgentMuxFileAgentSessionStore {
    override async readCapturedHistory(...args: Parameters<AgentMuxFileAgentSessionStore['readCapturedHistory']>) {
      paths.add(this.path)
      const page = await super.readCapturedHistory(...args)
      return page.stream.sequence === 4 ? { ...page, records: page.records.slice(1) } : page
    }
  }
  const request = { expectedIncarnation, readers: { ...readers, direct: [...builds, LostCut] } }
  await expect(store.reconcileCapturedOrderFormat(request)).rejects.toThrow(/original order/)
  expect(paths.size).toBe(1)
  expect(paths.has(path)).toBe(false)
  for (const file of paths) await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(inspect(path)).toEqual(original)
  await append(store, 6, 10)
  expect(references(inspect(path))).toHaveLength(0)
})

it('reconfirms a committed header after a lost sync receipt before admitting writes', async ({ onTestFinished }) => {
  const { store, path, expectedIncarnation } = await fixture(onTestFinished)
  const sync = confirmation.confirmSqliteCommit
  let calls = 0
  const failed = vi.spyOn(confirmation, 'confirmSqliteCommit').mockImplementation(async file => {
    if (file === path && ++calls === 1) throw new Error('receipt lost')
    return sync(file)
  })
  try {
    await expect(store.reconcileCapturedOrderFormat({ expectedIncarnation, readers })).rejects.toThrow('receipt lost')
    expect(inspect(path).app).toBe(0x414d5352)
    await append(store, 6, 9)
    expect(references(inspect(path))).toHaveLength(0)
    const before = calls
    expect(await store.reconcileCapturedOrderFormat({ expectedIncarnation, readers })).toEqual(admitted)
    expect(calls).toBe(before + 1)
    await append(store, 9, 12)
    expect(references(inspect(path)).length).toBeGreaterThan(0)
  } finally { failed.mockRestore() }
})

it('stops rollback before spending the recovery reserve and resumes with the same roots', async ({ onTestFinished }) => {
  const { root, store, path, expectedIncarnation, epoch } = await fixture(onTestFinished)
  await store.reconcileCapturedOrderFormat({ expectedIncarnation, readers })
  await append(store, 6, 13)
  const before = inspect(path)
  const space = snapshot.requireRecoverySpace
  const limited = vi.spyOn(snapshot, 'requireRecoverySpace').mockImplementation(async (dir, bytes) => {
    if (dir === root && bytes >= 2n * 1024n * 1024n) throw new Error('reserve reached')
    return space(dir, bytes)
  })
  const request = { expectedIncarnation, readers: downgrade }
  try {
    await expect(store.reconcileCapturedOrderFormat(request)).rejects.toThrow('reserve reached')
    expect(inspect(path)).toEqual(before)
  } finally { limited.mockRestore() }
  await readCut(path, epoch, 13)
  expect(await store.reconcileCapturedOrderFormat(request)).toEqual({ ...inline, expanded: references(before).length })
  expect(inspect(path)).toEqual(expanded(before))
})

it('refuses mixed recovery copies both in the deployment probe and during direct restoration', async ({ onTestFinished }) => {
  const { root, store, path, expectedIncarnation, original } = await fixture(onTestFinished)
  class RawCopy extends AgentMuxFileAgentSessionStore {
    override async captureRecovery(directory: string) {
      const point = await super.captureRecovery(directory)
      await copyFile(this.path, point.members.find(member => member.kind === 'session-database')!.file)
      return point
    }
  }
  await expect(store.reconcileCapturedOrderFormat({ expectedIncarnation, readers: { ...readers, recovery: [RawCopy] } }))
    .rejects.toThrow(/inline captured order/)
  expect(inspect(path)).toEqual(original)
  await store.reconcileCapturedOrderFormat({ expectedIncarnation, readers })
  await append(store, 6, 10)
  const point = await new RawCopy(path).captureRecovery(join(root, 'mixed'))
  const source = point.members.find(member => member.kind === 'session-database')!
  const sha256 = createHash('sha256').update(await readFile(source.file)).digest('hex')
  await rename(path, join(root, 'retained.sqlite'))
  await expect(store.restoreRecoveryMember({ ...source, sha256, operationId: 'raw-copy' })).rejects.toThrow(/inline captured order/)
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('keeps the original header when activation was skipped', async ({ onTestFinished }) => {
  const { store, path, expectedIncarnation, original } = await fixture(onTestFinished)
  const fault = new DatabaseSync(path)
  try {
    fault.exec('CREATE TRIGGER ignore_activation BEFORE UPDATE ON identity BEGIN SELECT RAISE(IGNORE); END')
    await expect(store.reconcileCapturedOrderFormat({ expectedIncarnation, readers })).rejects.toThrow(/activation is unconfirmed/)
    expect(inspect(path)).toEqual(original)
    fault.exec('DROP TRIGGER ignore_activation')
  } finally { fault.close() }
  await append(store, 6, 9)
  expect(references(inspect(path))).toHaveLength(0)
})
