import { afterEach, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

const control = vi.hoisted(() => ({
  root: '',
  notify: undefined as ((event: string, filename: string | null) => void) | undefined,
  afterSnapshot: undefined as ((source: string) => Promise<void> | void) | undefined,
  unknown: '',
  sqliteCopies: 0,
  snapshots: [] as string[],
  observations: [] as string[],
}))
vi.mock('node:sqlite', async original => {
  const sqlite = await original<typeof import('node:sqlite')>()
  return { ...sqlite, backup(...args: Parameters<typeof sqlite.backup>) {
    control.sqliteCopies++
    return sqlite.backup(...args)
  } }
})
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  type Listener = NonNullable<typeof control.notify>
  return { ...fs, watch(path: string, options: Listener | { recursive: boolean }, listener?: Listener) {
    if (path !== control.root) return typeof options === 'function' ? fs.watch(path, options) : fs.watch(path, options, listener!)
    const watcher = new EventEmitter()
    control.notify = typeof options === 'function' ? options : listener
    return Object.assign(watcher, { close: () => { control.notify = undefined } })
  } }
})
vi.mock('../src/storage-snapshot.js', async original => {
  const recovery = await original<typeof import('../src/storage-snapshot.js')>()
  return { ...recovery, async snapshotRecoveryFile(source: string, destination: string) {
    const revision = await recovery.snapshotRecoveryFile(source, destination)
    control.snapshots.push(source)
    await control.afterSnapshot?.(source)
    return revision
  }, async recoveryFileRevision(target: string) {
    try { return target === control.unknown ? undefined : await recovery.recoveryFileRevision(target) }
    finally { control.observations.push(target) }
  } }
})

import { AgentMuxStorageRecovery, type RecoveryGeneration } from '../src/storage-recovery.js'
import { coreJournalRecoverySource } from '../src/storage-recovery-sources.js'
import { AgentMuxSpatialStateStore, type AgentMuxSpatialGraph } from '../src/spatial-state.js'
import { createWorkbenchViewLayout, createWorkspaceLayout } from '../src/spatial-layout.js'

let root = '', owner: AgentMuxStorageRecovery | undefined
const paths = (store: AgentMuxSpatialStateStore) => [store.path, store.path + '.previous']

function layout(directory: string, draft: string, unrelated = 0): AgentMuxSpatialGraph {
  const tabs = Array.from({ length: unrelated + 1 }, (_, index) => `tab-${index}`)
  return {
    spaces: [{ spaceId: 'space', kind: 'topic', name: 'Original', hostId: 'host', directoryPath: directory, projectId: null }],
    zones: [{ zoneId: 'zone', workspaceId: 'workspace', kind: 'directory', hostId: 'host', directoryPath: directory, branch: null }],
    tabs: tabs.map(tabId => ({ tabId, zoneId: 'zone', workspaceId: 'workspace', name: null, regionIds: [`region-${tabId}`] })),
    regions: tabs.map(tabId => ({ tabId, regionId: `region-${tabId}`, kind: 'launcher', agentSessionId: null, runId: null, execution: null })),
    bindings: [{ zoneId: 'zone', spaceId: 'space' }],
    layouts: { workspace: createWorkspaceLayout('group', tabs) },
    tabLayouts: Object.fromEntries(tabs.map(tabId => [tabId, createWorkbenchViewLayout(`region-${tabId}`)])),
    resources: { draft },
  }
}

async function setup(unrelated = 0, controlWatch = true) {
  root = await realpath(await mkdtemp(join(tmpdir(), 'amux-spatial-idle-')))
  if (controlWatch) control.root = root
  const store = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  await store.commit({ expectedRevision: 0, graph: layout(root, 'original draft', unrelated) })
  const saved = await store.commit({ expectedRevision: 1, graph: layout(root, 'next draft', unrelated) })
  const recovery = owner = new AgentMuxStorageRecovery(join(root, 'backups'), 'original-runtime', [store.storageRecoverySource()])
  recovery.start({ automatic: true })
  return { store, saved, recovery }
}

async function awaitNextCapture(recovery: AgentMuxStorageRecovery, previous: RecoveryGeneration) {
  await vi.waitFor(() => expect(recovery.status().pending).toBe(true))
  vi.advanceTimersByTime(30_001)
  // Assert the real scheduler fired before joining its operation. A polling
  // timeout cannot establish whether the filesystem finished publication.
  expect(recovery.status().state).toBe('capturing')
  const published = await recovery.capture({ changedOnly: true })
  expect(recovery.status().state).not.toBe('capturing')
  expect(recovery.status().lastGeneration?.generationId).toBe(published.generationId)
  expect(published.generationId).not.toBe(previous.generationId)
  return published
}

afterEach(async () => {
  try { await owner?.dispose() }
  finally {
    if (root) await rm(root, { recursive: true, force: true })
    root = ''; owner = undefined
    control.root = ''; control.notify = undefined; control.afterSnapshot = undefined; control.unknown = ''
    control.sqliteCopies = 0; control.snapshots.length = 0; control.observations.length = 0
    vi.useRealTimers()
  }
})

it.each([0, 240])('does not re-snapshot when snapshots themselves notify with %i unrelated tabs', async unrelated => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { store, saved, recovery } = await setup(unrelated)
  control.afterSnapshot = source => { control.notify!('change', basename(source)); control.notify!('change', basename(source)) }
  const initial = await recovery.capture()
  expect(initial).toMatchObject({ memberCount: 2, gaps: [] })
  expect(recovery.status().pending).toBe(false)
  await vi.waitFor(() => expect(control.observations).toHaveLength(4))
  // Observe a filename-less notification after publication as well.
  control.notify!('change', null)
  await vi.waitFor(() => expect(control.observations).toHaveLength(6))
  for (let period = 0; period < 3; period++) await vi.advanceTimersByTimeAsync(30_001)
  expect(recovery.status().pending).toBe(false)
  expect(control.snapshots).toEqual(paths(store))
  expect((await recovery.list()).map(point => point.generationId)).toEqual([initial.generationId])
  expect(await new AgentMuxSpatialStateStore(store.path).read()).toEqual(saved)
})

it('observes a real filesystem commit and then settles after its snapshots', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { store, recovery } = await setup(0, false)
  const initial = await recovery.capture()
  expect(initial).toMatchObject({ memberCount: 2, gaps: [] })
  const writer = new AgentMuxSpatialStateStore(store.path)
  await writer.commit({ expectedRevision: 2, graph: layout(root, 'filesystem edit') })
  const updated = await awaitNextCapture(recovery, initial)
  expect(updated).toMatchObject({ memberCount: 2, gaps: [] })
  for (let period = 0; period < 3; period++) await vi.advanceTimersByTimeAsync(30_001)
  expect(recovery.status().pending).toBe(false)
  expect(control.snapshots).toEqual([...paths(store), ...paths(store)])
  expect((await recovery.list()).map(point => point.generationId)).toEqual([updated.generationId])
})

it.each([true, false])('covers an independent commit after the first snapshot with notification %s', async notify => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { store, recovery } = await setup()
  const otherWriter = new AgentMuxSpatialStateStore(store.path)
  control.afterSnapshot = async source => {
    if (source !== store.path) return
    control.afterSnapshot = undefined
    await otherWriter.commit({ expectedRevision: 2, graph: layout(root, 'concurrent draft') })
    if (notify) for (const path of paths(store)) control.notify!('rename', basename(path))
  }
  const interrupted = await recovery.capture()
  expect(interrupted.gaps).toContainEqual({ sourceId: 'core.spatial', memberId: 'original', code: 'RECOVERY_SOURCE_CHANGED' })
  const saved = await otherWriter.read()
  const latest = await awaitNextCapture(recovery, interrupted)
  expect(latest).toMatchObject({ memberCount: 2, gaps: [] })

  await unlink(store.path)
  const request = { operationId: 'restore-concurrent-spatial', generationId: latest.generationId, manifestHash: latest.manifestHash,
    selectors: [{ sourceId: 'core.spatial', memberId: 'original' }] }
  expect((await recovery.restorePreflight(request)).state).toBe('prepared')
  expect((await recovery.restoreApply(request.operationId)).state).toBe('complete')
  expect(saved).toMatchObject({ revision: 3, graph: { resources: { draft: 'concurrent draft' } } })
  expect(await new AgentMuxSpatialStateStore(store.path).read()).toEqual(saved)
})

it('sees same-path replacements and deletions and preserves unknown observations as a reason to retry', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { store, recovery } = await setup()
  const initial = await recovery.capture()
  const replacement = join(root, 'replacement.json')
  // Replacement has the same spatial revision, shape and length as the old file.
  const original = await readFile(store.path, 'utf8')
  await writeFile(replacement, original.replace('next draft', 'newer edit'), { mode: 0o600 })
  await rename(replacement, store.path)
  control.notify!('rename', basename(store.path))
  const replaced = await awaitNextCapture(recovery, initial)
  expect(replaced.gaps).toEqual([])
  expect(await new AgentMuxSpatialStateStore(store.path).read()).toMatchObject({ revision: 2, graph: { resources: { draft: 'newer edit' } } })

  await unlink(store.path + '.previous')
  control.notify!('rename', basename(store.path) + '.previous')
  const absent = await awaitNextCapture(recovery, replaced)
  expect(absent.gaps).toContainEqual({ sourceId: 'core.spatial', memberId: 'previous', code: 'ENOENT' })
  expect(recovery.status().pending).toBe(false)
  control.notify!('rename', basename(store.path) + '.previous')
  const checks = control.observations.length
  await vi.waitFor(() => expect(control.observations.length).toBeGreaterThan(checks))
  expect(recovery.status().pending).toBe(false)

  control.unknown = store.path
  control.notify!('change', basename(store.path))
  await vi.waitFor(() => expect(recovery.status().pending).toBe(true))
  control.unknown = ''
  // An unconfirmed snapshot must not cause a subsequent same-version notification to be discarded.
  control.afterSnapshot = source => {
    if (source !== store.path) return
    control.afterSnapshot = undefined
    control.notify!('change', basename(source))
    throw Object.assign(Error('snapshot sync unconfirmed'), { code: 'EIO' })
  }
  const unconfirmed = await awaitNextCapture(recovery, absent)
  expect(unconfirmed.gaps).toContainEqual({ sourceId: 'core.spatial', memberId: 'original', code: 'EIO' })
  const retried = await awaitNextCapture(recovery, unconfirmed)
  expect(retried).toMatchObject({ memberCount: 1, gaps: [{ sourceId: 'core.spatial', memberId: 'previous', code: 'ENOENT' }] })
})

it('publishes both recovery targets from one staged previous version when the current file is missing', async () => {
  const { store, recovery } = await setup()
  await unlink(store.path)
  const first = await recovery.capture()
  expect(first.memberCount).toBe(2)
  expect(first.gaps).toEqual([{ sourceId: 'core.spatial', memberId: 'original', code: 'ENOENT' }])
  const { manifest } = await recovery.readManifest(first.generationId, true)
  const members = manifest.sources[0]!.members
  expect(members.map(member => member.target)).toEqual(paths(store))
  expect(members[0]!.sha256).toBe(members[1]!.sha256)
  const request = { generationId: first.generationId, manifestHash: first.manifestHash, operationId: 'restore-shared-original',
    selectors: [{ sourceId: 'core.spatial', memberId: 'original' }] }
  expect((await recovery.restorePreflight(request)).state).toBe('prepared')
  expect((await recovery.restoreApply(request.operationId)).state).toBe('complete')
  expect((await store.read())?.graph.resources.draft).toBe('original draft')
})

it('rechecks a new cut once when the closing version is unknown and no event arrived', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { store, recovery } = await setup()
  control.unknown = store.path
  const original = await recovery.capture()
  expect(original.gaps).toContainEqual({ sourceId: 'core.spatial', memberId: 'original', code: 'RECOVERY_SOURCE_CHANGED' })
  const next = await awaitNextCapture(recovery, original)
  expect(next.memberCount).toBe(2)
  expect(recovery.status().pending).toBe(false)
})

it('rechecks a previously confirmed version if a silent replacement races the closing observation', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { store, recovery } = await setup()
  const baseline = await recovery.capture()
  expect(baseline.gaps).toEqual([])
  control.afterSnapshot = async source => {
    if (source !== store.path + '.previous') return
    control.afterSnapshot = undefined
    const replacement = join(root, 'external.json')
    await writeFile(replacement, (await readFile(store.path, 'utf8')).replace('next draft', 'late draft'), { mode: 0o600 })
    await rename(replacement, store.path)
    control.unknown = store.path
  }
  const raced = await recovery.capture()
  expect(raced.gaps).toContainEqual({ sourceId: 'core.spatial', memberId: 'original', code: 'RECOVERY_SOURCE_CHANGED' })
  control.unknown = ''
  const settled = await awaitNextCapture(recovery, raced)
  const { manifest } = await recovery.readManifest(settled.generationId, true)
  const primary = manifest.sources[0]!.members.find(member => member.id === 'original')!
  expect(await readFile(recovery.blobPath(primary.sha256), 'utf8')).toContain('late draft')
  expect(recovery.status().pending).toBe(false)
})

it('keeps an absent journal subscribed to its own creation without following unrelated siblings', async () => {
  root = control.root = await realpath(await mkdtemp(join(tmpdir(), 'amux-journal-idle-')))
  const target = join(root, 'terminal-recoveries')
  const source = coreJournalRecoverySource('core.journals', [target])
  const changed = vi.fn()
  const stop = source.subscribe!(changed)
  try {
    await vi.waitFor(() => expect(control.notify).toBeTypeOf('function'))
    for (let i = 0; i < 100; i++) control.notify!('rename', 'unrelated-' + i)
    control.notify!('change', 'recovery.owner.lock')
    expect(changed).not.toHaveBeenCalled()
    await mkdir(target)
    await writeFile(join(target, 'original'), 'confirmed receipt')
    control.notify!('rename', basename(target))
    expect(changed).toHaveBeenCalledOnce()
    const cut = await source.capture(join(root, 'output'))
    expect(cut.members.map(member => member.target)).toEqual([join(target, 'original')])
  } finally { stop() }
})

it('opens the real stores in a cold process without loading automatic backup, retention or restore services', async () => {
  const { store, saved, recovery } = await setup()
  await recovery.dispose()
  const loads = join(root, 'loads.jsonl')
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--experimental-loader', join(import.meta.dirname, 'helpers/prompt-receipt-source-loader.mjs'), '--input-type=module', '-e',
    `import { AgentMuxSpatialStateStore } from './spatial-state.ts'
     import { AgentMuxFileAgentSessionStore } from './agent-session-store.ts'
     import { DurableAgentMuxMessageQueue } from './agent-global-message-queue.ts'
     const spatial = await new AgentMuxSpatialStateStore(process.argv[1]).read()
     const sessions = new AgentMuxFileAgentSessionStore(process.argv[2])
     await sessions.loadMetadata()
     const queue = new DurableAgentMuxMessageQueue(process.argv[3])
     console.log(JSON.stringify({spatial, queue:queue.path}))`,
    store.path, join(root, 'sessions.sqlite'), join(root, 'messages')
  ], { cwd: join(import.meta.dirname, '../src'), env: { ...process.env, HOME: root, AGENTMUX_TEST_RECEIPT_SOURCE_LOADS: loads } })
  expect(JSON.parse(stdout)).toEqual({ spatial: saved, queue: join(root, 'messages') })
  const files = (await readFile(loads, 'utf8')).trim().split('\n').map(line => basename(JSON.parse(line).path))
  expect(files).toEqual(expect.arrayContaining(['spatial-state.ts', 'agent-session-store.ts', 'agent-global-message-queue.ts']))
  expect(files.filter(file => ['storage-recovery.ts', 'storage-backup-scheduler.ts', 'storage-recovery-coverage.ts', 'storage-restore.ts'].includes(file))).toEqual([])
}, 30000)

it.each([1, 18])('reuses %i idle journal databases and captures only a replaced original', async count => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'amux-journal-db-')))
  const directory = join(root, 'journal')
  await mkdir(directory)
  const create = (path: string, value: number) => {
    const db = new DatabaseSync(path)
    try { db.exec('CREATE TABLE receipt (value INTEGER)'); db.prepare('INSERT INTO receipt VALUES (?)').run(value) }
    finally { db.close() }
  }
  for (let i = 0; i < count; i++) create(join(directory, i + '.sqlite'), 1)
  const source = coreJournalRecoverySource('core.journals', [directory])
  const recovery = owner = new AgentMuxStorageRecovery(join(root, 'backups'), 'runtime', [source], 8)
  const initial = await recovery.capture()
  expect(initial.memberCount).toBe(count)
  expect(control.sqliteCopies).toBe(count)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  recovery.start({ automatic: true })
  const automatic = () => {
    recovery.changed(source.id)
    vi.advanceTimersByTime(30_001)
    expect(recovery.status().state).toBe('capturing')
    return recovery.capture({ changedOnly: true })
  }
  const read = async (generation: RecoveryGeneration) => {
    const { manifest } = await recovery.readManifest(generation.generationId, true)
    const member = manifest.sources[0]!.members.find(item => item.id === '0/0.sqlite')!
    const db = new DatabaseSync(recovery.blobPath(member.sha256), { readOnly: true })
    try { return db.prepare('SELECT value FROM receipt').get()?.value }
    finally { db.close() }
  }
  for (let i = 0; i < 3; i++) {
    expect((await automatic()).generationId).toBe(initial.generationId)
    expect(control.sqliteCopies).toBe(count)
  }
  create(join(root, 'replace'), 2)
  const target = join(directory, '0.sqlite')
  await rename(join(root, 'replace'), target)
  const changed = await automatic()
  expect(control.sqliteCopies).toBe(count + 1)
  expect(await read(changed)).toBe(2)
  expect(await read(initial)).toBe(1)
  const writer = new DatabaseSync(target)
  try {
    writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; UPDATE receipt SET value=3')
    const wal = await automatic()
    expect(await read(wal)).toBe(3)
    expect((await automatic()).generationId).toBe(wal.generationId)
    writer.exec('UPDATE receipt SET value=4')
    const later = await automatic()
    expect(control.sqliteCopies).toBe(count + 4)
    expect(await read(later)).toBe(4)
    expect(await read(wal)).toBe(3)
    expect(await read(initial)).toBe(1)
  } finally { writer.close() }
  const manual = await recovery.capture()
  expect(control.sqliteCopies).toBe(2 * count + 4)
  expect(await read(manual)).toBe(4)
  expect(await recovery.list()).toHaveLength(5)
})
