import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { openDemandStore } from '../src/demand-store.js'
import { seedStoredDemand } from '../../../test/fixtures/stored-demand.mjs'
import type { DemandStoreSnapshot, UpdateDemandInput } from '../src/demand-types.js'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })))
})
async function fixture(count = 1) {
  const root = await fs.mkdtemp(join(tmpdir(), 'amux-demand-point-read-')); roots.push(root)
  const store = openDemandStore({ root })
  await seedStoredDemand(store, { id: 'goal-0', title: 'Before', description: 'Original description' })
  const raw = JSON.parse(await fs.readFile(store.storePath, 'utf8')) as DemandStoreSnapshot
  raw.demands = Array.from({ length: count }, (_, index) => ({ ...structuredClone(raw.demands[0]!), id: 'goal-' + index }))
  await fs.writeFile(store.storePath, JSON.stringify(raw, null, 2) + '\n')
  return { root, store }
}
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

it('keeps repeated exact Goal read work bounded with 1 or 1000 original Goals', async () => {
  const costs: Array<{ goals: number; fileReads: number; versionReads: number; snapshotParses: number; individualGoalClones: number }> = []
  for (const count of [1, 1000]) {
    const { store } = await fixture(count)
    expect((await store.get('goal-0'))?.title).toBe('Before')
    const read = vi.spyOn(fs, 'readFile'), stat = vi.spyOn(fs, 'stat'), parse = vi.spyOn(JSON, 'parse')
    const goal = await store.get('goal-0')
    expect(goal?.id).toBe('goal-0')
    const parsed = parse.mock.results.filter(result => result.type === 'return').map(result => result.value)
    costs.push({ goals: count, fileReads: read.mock.calls.length, versionReads: stat.mock.calls.length,
      snapshotParses: parsed.filter(value => value && Array.isArray(value.demands)).length,
      individualGoalClones: parsed.filter(value => value && typeof value.id === 'string' && value.id.startsWith('goal-')).length })
    read.mockRestore(); stat.mockRestore(); parse.mockRestore()
  }
  expect(costs).toHaveLength(2)
  for (const cost of costs) {
    expect(cost.fileReads).toBe(0)
    expect(cost.versionReads).toBe(1)
    expect(cost.snapshotParses).toBe(0)
    expect(cost.individualGoalClones).toBe(1)
  }
  if (process.env.AGENTMUX_DEMAND_READ_COST_EVIDENCE) await fs.writeFile(process.env.AGENTMUX_DEMAND_READ_COST_EVIDENCE, JSON.stringify(costs, null, 2) + '\n')
})

it('copies only the latest activity and decision during a warm summary read', async () => {
  const { store } = await fixture()
  const archived = 'Archived activity body and decision rationale '.repeat(256)
  for (let index = 0; index < 16; index++) {
    await store.addActivity('goal-0', { id: 'old-activity-' + index, kind: 'note', message: archived, actorId: null })
    await store.addDecision('goal-0', { id: 'old-decision-' + index, question: 'Original question', decision: 'Choice', rationale: archived, actorId: null })
  }
  await store.addDecision('goal-0', { id: 'latest-decision', question: 'Current question', decision: 'New choice', rationale: 'Current rationale', actorId: null })
  await store.update('goal-0', { title: 'Original renamed Goal' }, { operationId: 'latest-rename' })
  const full = (await store.get('goal-0'))!
  expect(full.activities.length).toBeGreaterThan(16)
  expect(full.decisions).toHaveLength(17)

  const stringify = vi.spyOn(JSON, 'stringify')
  const point = await store.get('goal-0', { activity: 'latest' })
  const [listed] = await store.list({ activity: 'latest' })
  const serialized = stringify.mock.results.flatMap(result => result.type === 'return' && typeof result.value === 'string' ? [result.value] : [])
  stringify.mockRestore()
  expect(point).toEqual({ ...full, activities: full.activities.slice(-1), decisions: full.decisions.slice(-1) })
  expect(listed).toEqual(point)
  expect(point?.activities[0]?.nameChange?.operationId).toBe('latest-rename')
  expect(serialized).not.toHaveLength(0)
  expect(serialized.some(value => value.includes('Archived activity body and decision rationale'))).toBe(false)
  point!.activities[0]!.nameChange!.actual = 'Consumer edit'
  expect(await store.get('goal-0')).toEqual(full)
})

it('coalesces concurrent cold reads of the same original file instead of parsing it per consumer', async () => {
  const { root } = await fixture(1000), store = openDemandStore({ root })
  const started = deferred(), release = deferred(), actualRead = fs.readFile.bind(fs)
  const read = vi.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
    const result = await actualRead(...args)
    started.resolve(); await release.promise
    return result
  }) as typeof fs.readFile)
  const pending = Array.from({ length: 16 }, (_, index) => store.get('goal-' + index))
  await started.promise; release.resolve()
  const goals = await Promise.all(pending)
  expect(goals.map(goal => goal?.id)).toEqual(Array.from({ length: 16 }, (_, index) => 'goal-' + index))
  expect(read).toHaveBeenCalledOnce()
})

it('invalidates for another original Store writer and for same revision, inode and size edits', async () => {
  const { root, store } = await fixture()
  await store.get('goal-0')
  await openDemandStore({ root }).update('goal-0', { title: 'After!' }, { operationId: 'external-original-write' })
  const updated = (await store.get('goal-0'))!
  expect(updated.title).toBe('After!')
  expect(updated.activities.at(-1)?.nameChange?.operationId).toBe('external-original-write')
  const revision = (await store.snapshot()).revision
  const raw = await fs.readFile(store.storePath, 'utf8')
  const before = await fs.stat(store.storePath, { bigint: true })
  // Edit the existing bytes without reformatting the surrounding snapshot.
  await fs.writeFile(store.storePath, raw.replace('"Original description"', '"External description"'))
  const after = await fs.stat(store.storePath, { bigint: true })
  expect(after.ino).toBe(before.ino); expect(after.size).toBe(before.size)
  expect((await store.get('goal-0'))?.description).toBe('External description')
  expect((await store.snapshot()).revision).toBe(revision)
})

it('isolates returned records, projections and failed mutable transactions from retained file facts', async () => {
  const { store } = await fixture()
  await store.update('goal-0', { title: 'Chosen' }, { operationId: 'original-name' })
  const original = (await store.get('goal-0'))!, bytes = await fs.readFile(store.storePath)
  const edited = (await store.get('goal-0'))!
  edited.title = 'Reader edit'; edited.activities[0]!.nameChange!.actual = 'Reader projection edit'
  const snapshot = await store.snapshot(); snapshot.demands[0]!.description = 'Reader snapshot edit'
  const history = await store.listNameChanges('goal-0'); history.records[0]!.actual = 'Reader history edit'
  await expect(store.update('goal-0', { description: 'Uncommitted mutation', status: 'invalid' } as unknown as UpdateDemandInput)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect(await store.get('goal-0')).toEqual(original)
  expect(await fs.readFile(store.storePath)).toEqual(bytes)
})

it('reports unavailable or damaged original files without returning cached normal facts or changing data', async () => {
  const { store } = await fixture()
  const original = (await store.get('goal-0'))!, bytes = await fs.readFile(store.storePath)
  const stat = vi.spyOn(fs, 'stat').mockRejectedValueOnce(Object.assign(new Error('Original metadata unavailable'), { code: 'EACCES' }))
  await expect(store.get('goal-0')).rejects.toMatchObject({ code: 'READ_FAILED', phase: 'read' })
  stat.mockRestore()
  expect(await fs.readFile(store.storePath)).toEqual(bytes)
  expect(await store.get('goal-0')).toEqual(original)
  await fs.writeFile(store.storePath, '{damaged original file')
  await expect(store.get('goal-0')).rejects.toMatchObject({ code: 'INVALID_SNAPSHOT', phase: 'read' })
  expect(await fs.readFile(store.storePath, 'utf8')).toBe('{damaged original file')
  await fs.writeFile(store.storePath, bytes)
  expect(await store.get('goal-0')).toEqual(original)
})

it('invalidates after explicit original file deletion and reads a later recreation at the same path', async () => {
  const { root, store } = await fixture()
  await store.get('goal-0')
  await fs.unlink(store.storePath)
  expect(await store.get('goal-0')).toBeNull()
  await seedStoredDemand(openDemandStore({ root }), { id: 'goal-0', title: 'Explicitly recreated original path' })
  expect((await store.get('goal-0'))?.title).toBe('Explicitly recreated original path')
})

it.each(['atomic-replacement', 'in-place-edit'] as const)('keeps the original read protocol during a concurrent %s', async mode => {
  const { root } = await fixture(), reader = openDemandStore({ root })
  const started = deferred(), release = deferred(), actualRead = fs.readFile.bind(fs)
  let held = false
  const read = vi.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
    const result = await actualRead(...args)
    if (!held) { held = true; started.resolve(); await release.promise }
    return result
  }) as typeof fs.readFile)
  const pending = reader.get('goal-0')
  // Attach the rejection observer before the deliberately overlapping file mutation.
  const observed = pending.then(value => ({ value }), error => ({ error }))
  await started.promise
  if (mode === 'atomic-replacement') await openDemandStore({ root }).update('goal-0', { description: 'Writer committed next snapshot' })
  else {
    const raw = JSON.parse(await actualRead(join(root, 'store.json'), 'utf8')) as DemandStoreSnapshot
    raw.demands[0]!.description = 'External in-place next snapshot'
    await fs.writeFile(join(root, 'store.json'), JSON.stringify(raw, null, 2) + '\n')
  }
  release.resolve(); const result = await observed
  read.mockRestore()
  if (mode === 'atomic-replacement') expect(result).toMatchObject({ value: { description: 'Original description' } })
  else expect(result).toMatchObject({ error: { code: 'READ_FAILED', phase: 'read' } })
  const latest = await reader.get('goal-0')
  expect(latest?.description).toBe(mode === 'atomic-replacement' ? 'Writer committed next snapshot' : 'External in-place next snapshot')
})

it('projects only the requested receipt and copies unrelated history once per full reader', async ({ task }) => {
  const { root, store } = await fixture()
  const unrelated = 'unrelated history '.repeat(4096)
  await store.update('goal-0', { description: unrelated })
  await seedStoredDemand(store, { id: 'active', title: 'Active' })
  const rename = () => store.update('active', { title: 'Renamed' }, { operationId: 'rename' })
  const append = () => store.appendActivity('active', { kind: 'note', message: 'Acknowledged', operationId: 'note', actorId: null })
  const stringify = vi.spyOn(JSON, 'stringify')
  const copies = () => {
    const count = stringify.mock.results.filter(r => r.type === 'return' && typeof r.value === 'string' && r.value.includes(unrelated)).length
    stringify.mockClear()
    return count
  }
  const title = await rename(), renamed = copies()
  const note = await append(), appended = copies()
  const replay = await append(), repeated = copies()
  const titleReplay = await rename(), titleRepeated = copies()
  const inspection = await store.inspectActivity('active', 'note')
  const page = await store.listNameChanges('active', { limit: 1 })
  const dispatch = await store.inspectDispatch('active', 'missing')
  const delegation = await store.inspectDelegation('active', 'missing')
  const inspected = copies()
  const full = await store.snapshot(), explicitlyRead = copies()
  full.demands[0]!.description = 'edited by reader'
  const cold = await store.get('goal-0')
  stringify.mockClear()
  let observed: string | undefined
  const off = store.subscribe(snapshot => {
    observed = snapshot.demands[0]!.description
    snapshot.demands[0]!.description = 'edited by observer'
    snapshot.demands[1]!.activities.length = 0
  })
  const changed = await store.update('active', { description: 'Changed' })
  off()
  const published = copies()
  stringify.mockRestore()

  Object.assign(task.meta, { benchmark: { projection: {
    unrelatedBytes: Buffer.byteLength(unrelated), renamed, appended, repeated, titleRepeated, inspected, explicitlyRead, published
  } } })
  // Allow a mutable transaction copy, a durable encoding, and one copy per full reader.
  expect(renamed).toBeLessThanOrEqual(2)
  expect(appended).toBeLessThanOrEqual(2)
  expect({ repeated, titleRepeated, inspected }).toEqual({ repeated: 0, titleRepeated: 0, inspected: 0 })
  expect(explicitlyRead).toBeLessThanOrEqual(1)
  expect(published).toBeLessThanOrEqual(3)
  expect(observed).toBe(unrelated)
  expect(replay).toEqual({ ...note, replayed: true })
  expect(titleReplay.demand.activities.find(item => item.kind === 'name-change')?.nameChange).toEqual(title.nameChange)
  expect(inspection.activity).toEqual(note.demand.activities.at(-1))
  expect(page.records).toEqual([title.nameChange])
  expect([dispatch, delegation]).toEqual([null, null])
  expect(changed.demand.activities).toEqual(note.demand.activities)
  expect(await openDemandStore({ root }).get('active')).toEqual(changed.demand)
  expect(cold?.description).toBe(unrelated)
})
