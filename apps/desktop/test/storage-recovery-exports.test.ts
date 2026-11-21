import { afterEach, expect, it, vi } from 'vitest'
import { lstat, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
const copies = vi.hoisted(() => ({ hold: false, markerFailure: false, entered: undefined as (() => void) | undefined, wait: undefined as Promise<void> | undefined,
  beforeBackup: undefined as (() => Promise<void>) | undefined, backups: 0,
  retiring: undefined as { path: string; entered(): void; wait: Promise<void> } | undefined }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, open: async (...args: Parameters<typeof fs.open>) => {
    if (copies.markerFailure && String(args[0]).includes('/lease.json.') && args[1] === 'wx')
      throw Object.assign(Error('controlled lease publication EIO'), { code: 'EIO' })
    return await fs.open(...args)
  }, copyFile: async (...args: Parameters<typeof fs.copyFile>) => {
    if (copies.hold) { copies.entered?.(); await copies.wait }
    return await fs.copyFile(...args)
  }, rm: async (...args: Parameters<typeof fs.rm>) => {
    const retiring = copies.retiring
    if (retiring && String(args[0]) === retiring.path) {
      retiring.entered()
      await retiring.wait
      throw Object.assign(Error('controlled export removal EIO'), { code: 'EIO' })
    }
    return await fs.rm(...args)
  } }
})
vi.mock('node:sqlite', async original => {
  const sqlite = await original<typeof import('node:sqlite')>()
  return { ...sqlite, backup: async (...args: Parameters<typeof sqlite.backup>) => {
    copies.backups++
    await copies.beforeBackup?.()
    return await sqlite.backup(...args)
  } }
})
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { WorkbenchWindowStore } from '../src/main/workbench-window-store'
import { WorkbenchCloseOwner } from '../src/main/workbench-close-owner'
import { DesktopStorageRecoveryExports } from '../src/main/storage-recovery-exports'
import { captureWorkbenchRecoveryFiles } from '../src/main/workbench-recovery-source'
import { createDesktopStorageRecoverySource } from '../../host/src/desktop-storage-recovery'
import { AgentMuxControlServer, hashRecoveryFile, mintObjectId, type RecoveryRestoreMember, type RecoverySource, type StorageRecoveryExport } from '@agentmux/core'
import { runDesktopStorageHostProbe } from './helpers/storage-recovery-host-probe'

const roots: string[] = []
const content = (text: string) => JSON.stringify({ version: 1, state: { agentComposerDrafts: { original: text } } })
afterEach(async () => { copies.hold = false; copies.markerFailure = false; copies.entered = undefined; copies.wait = undefined; copies.beforeBackup = undefined
  copies.retiring = undefined; vi.useRealTimers(); vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }))) })
async function fixture() { const root = await mkdtemp(join(tmpdir(), 'amux-desktop-export-')); roots.push(root); return root }
function savedDraft(file: string): unknown {
  const snapshot = new DatabaseSync(file, { readOnly: true })
  try { return JSON.parse(String(snapshot.prepare("SELECT body FROM document_rows WHERE scope = 'agentComposerDrafts' AND name = 'original'").get()?.body)) }
  finally { snapshot.close() }
}

it('exports exact original Main members once per capture ID and releases only private copies', async () => {
  const root = await fixture(), users = new WorkbenchUserStateStore(join(root, 'users.json')), windows = new WorkbenchWindowStore(join(root, 'windows.json'))
  await users.write(content('Original unsent input'))
  await windows.save({ mainWindowId: 'original-main', windows: [] })
  const close = new WorkbenchCloseOwner(users, {} as never)
  const auxiliary = [users.path + '.object-avatar-requests', users.path + '.file-view-reading', users.path + '.close-operations']
  for (const path of auxiliary) await mkdir(path)
  for (const path of auxiliary) await writeFile(join(path, 'a'.repeat(64) + '.json'), 'Original opaque owner bytes\n')
  await writeFile(join(auxiliary[2]!, 'a'.repeat(64) + '.json.apply'), 'Original apply marker\n')
  await writeFile(join(auxiliary[0]!, 'unrecognized-member'), 'Do not invent its role')
  const owner = new DesktopStorageRecoveryExports(join(root, 'exports'), () => [users.recoverySource(), windows.recoverySource(), close.recoverySource()])
  try {
    const one = owner.capture('original-capture'), same = owner.capture('original-capture')
    expect(same).toBe(one)
    const cut = await one
    expect(cut.members).toHaveLength(6)
    expect(cut.gaps).toContainEqual({ sourceId: 'desktop.user-state', memberId: 'object-avatar-requests/unrecognized-member', code: 'RECOVERY_MEMBER_UNRECOGNIZED' })
    for (const member of cut.members) {
      if (member.target === users.databasePath) expect(savedDraft(member.file)).toBe('Original unsent input')
      else expect(await readFile(member.file)).toEqual(await readFile(member.target))
      expect(member.revision).toBeTypeOf('string')
    }
    expect(await owner.release({ captureId: 'another-capture', leaseId: cut.leaseId })).toEqual({ released: false })
    expect(await owner.release(cut)).toEqual({ released: true })
    for (const member of cut.members) {
      await expect(readFile(member.file)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await readFile(member.target)).toBeDefined()
    }
    expect(await users.read()).toBe(content('Original unsent input'))
    const replacement = await owner.capture('original-capture')
    expect(replacement.leaseId).not.toBe(cut.leaseId)
    expect(await owner.release(cut)).toEqual({ released: false })
    expect(await readFile(replacement.members[0]!.file)).toBeDefined()
    expect(await owner.release(replacement)).toEqual({ released: true })
  } finally { owner.dispose() }
})

it('metadata inspection detects an original WAL-only write without making a backup', async () => {
  const root = await fixture(), users = new WorkbenchUserStateStore(join(root, 'users.json'))
  await users.write(content('First'))
  const owner = new DesktopStorageRecoveryExports(join(root, 'exports'), () => [users.recoverySource()])
  const keeper = new DatabaseSync(users.databasePath)
  try {
    keeper.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0')
    await users.write(content('Previous WAL draft'))
    keeper.exec('BEGIN')
    keeper.prepare('SELECT content_digest FROM metadata WHERE id = 1').get()
    const before = await owner.inspect()
    const stamp = async (path: string) => { const { ino, size, mtimeNs } = await lstat(path, { bigint: true }); return { ino, size, mtimeNs } }
    const main = await stamp(users.databasePath), wal = await stamp(users.databasePath + '-wal'), backups = copies.backups
    expect(await owner.inspect()).toEqual(before)
    await expect(readdir(join(root, 'exports'))).rejects.toMatchObject({ code: 'ENOENT' })
    await users.write(content('Latest'))
    expect(await stamp(users.databasePath)).toEqual(main)
    expect(await stamp(users.databasePath + '-wal')).not.toEqual(wal)
    expect(await owner.inspect()).not.toEqual(before)
    expect(copies.backups).toBe(backups)
    await expect(readdir(join(root, 'exports'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await users.read()).toBe(content('Latest'))
  } finally { owner.dispose(); keeper.close() }
})

it('a held SQLite backup never blocks the original document writer and reports its changed cut', async () => {
  const root = await fixture(), users = new WorkbenchUserStateStore(join(root, 'users.json'))
  await users.write(content('Before capture'))
  let release!: () => void, entered!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { entered = resolve })
  copies.beforeBackup = async () => { entered(); await held }
  const owner = new DesktopStorageRecoveryExports(join(root, 'exports'), () => [users.recoverySource()])
  const capturing = owner.capture('held-original')
  try {
    await started
    let confirmed = false
    const saving = users.write(content('New input remains writable')).then(() => { confirmed = true })
    await vi.waitFor(() => expect(confirmed).toBe(true), { timeout: 5000 })
    expect(await users.read()).toBe(content('New input remains writable'))
    await saving
  } finally { copies.beforeBackup = undefined; release() }
  const cut = await capturing
  expect(cut.gaps).toContainEqual({ sourceId: 'desktop.workbench', code: 'RECOVERY_SOURCE_CHANGED' })
  expect(savedDraft(cut.members.find(member => member.id === 'desktop.user-state/document')!.file)).toBe('New input remains writable')
  await owner.release(cut)
  owner.dispose()
})

it('export cleanup never becomes a controlled-Quit barrier behind a missing read reply', async () => {
  const root = await fixture(); let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const source = { id: 'original-owner', inspect: async () => 'original-revision', capture: async () => { await pending; return { revision: 'original-revision', members: [], gaps: [] } } }
  const owner = new DesktopStorageRecoveryExports(join(root, 'exports'), () => [source])
  const capture = owner.capture('original-capture')
  const directory = join(root, 'exports', 'local-exports')
  await vi.waitFor(async () => expect(await readdir(directory)).toHaveLength(1))
  expect(owner.dispose()).toBeUndefined()
  release()
  await expect(capture).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_UNAVAILABLE' })
  await vi.waitFor(async () => expect(await readdir(directory)).toHaveLength(0))
})

it('a changed original dynamic namespace reports its missing cut without inventing a member', async () => {
  const root = await fixture(), namespace = join(root, 'original-members')
  await mkdir(namespace); await writeFile(join(namespace, 'first.json'), 'Original first member')
  let release!: () => void, entered!: () => void
  copies.wait = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { entered = resolve })
  copies.entered = entered; copies.hold = true
  const capturing = captureWorkbenchRecoveryFiles('original-owner', join(root, 'exports'), [],
    [{ id: 'members', directory: namespace, accepts: name => name.endsWith('.json') }])
  try { await started; await writeFile(join(namespace, 'later.json'), 'Original later member') }
  finally { copies.hold = false; release() }
  const cut = await capturing
  expect(cut.members.map(member => member.id)).toEqual(['members/first.json'])
  expect(cut.gaps).toContainEqual({ sourceId: 'original-owner', memberId: 'members', code: 'RECOVERY_DIRECTORY_CHANGED' })
  expect(await readFile(join(namespace, 'later.json'), 'utf8')).toBe('Original later member')
})

it('Host polling inspects metadata and only dirties changed or recovered sources, with offline errors deduplicated', async () => {
  vi.useFakeTimers(); let current = 'original-revision', unavailable = false
  const call = vi.fn(async (method: string) => {
    expect(method).toBe('storage.source.inspect')
    if (unavailable) throw Object.assign(Error('Private Desktop offline'), { code: 'ECONNREFUSED' })
    return { revision: current }
  }), dispose = vi.fn(async () => {}), changed = vi.fn()
  const source: RecoverySource = createDesktopStorageRecoverySource(async () => ({ call, dispose }) as never)
  const stop = source.subscribe!(changed)
  try {
    await vi.advanceTimersByTimeAsync(30_000); expect(changed).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(30_000); expect(changed).toHaveBeenCalledTimes(1)
    current = 'new-revision'; await vi.advanceTimersByTimeAsync(30_000); expect(changed).toHaveBeenCalledTimes(2)
    unavailable = true; await vi.advanceTimersByTimeAsync(60_000); expect(changed).toHaveBeenCalledTimes(3)
    unavailable = false; await vi.advanceTimersByTimeAsync(30_000); expect(changed).toHaveBeenCalledTimes(4)
  } finally { stop() }
  const before = call.mock.calls.length; await vi.advanceTimersByTimeAsync(60_000)
  expect(call).toHaveBeenCalledTimes(before); expect(dispose).toHaveBeenCalledTimes(before)
})

it('a child owner gap still identifies the outer Host recovery source and its original member', async () => {
  const root = await fixture()
  const call = vi.fn(async (method: string, params: { captureId: string }) => method === 'storage.source.capture'
    ? { captureId: params.captureId, leaseId: '121212121212', revision: 'original-revision', members: [], gaps: [
      { sourceId: 'desktop.user-state', memberId: 'document', code: 'EIO' }, { sourceId: 'desktop.windows', code: 'EACCES' }
    ] } : { released: true })
  const source = createDesktopStorageRecoverySource(async () => ({ call, dispose: async () => {} }) as never)
  const result = await source.capture(join(root, 'output'))
  expect(result.gaps).toEqual([
    { sourceId: source.id, memberId: 'desktop.user-state/document', code: 'EIO' },
    { sourceId: source.id, memberId: 'desktop.windows/', code: 'EACCES' }
  ])
  expect(call).toHaveBeenLastCalledWith('storage.source.release', { captureId: expect.any(String), leaseId: '121212121212' }, expect.anything())
})

it('withholds paths when their original lease cannot be durably published', async () => {
  const root = await fixture(), user = new WorkbenchUserStateStore(join(root, 'original.json'))
  await user.write(content('Private intact document'))
  const exports = new DesktopStorageRecoveryExports(join(root, 'exports'), () => [user.recoverySource()])
  try {
    copies.markerFailure = true
    await expect(exports.capture('unavailable-lease')).rejects.toMatchObject({ code: 'EIO' })
    await vi.waitFor(async () => expect(await readdir(join(root, 'exports', 'local-exports'))).toEqual([]))
    expect(await user.read()).toBe(content('Private intact document'))
  } finally { exports.dispose() }
})

it('new Main preserves a live second-process Host lease and reclaims abandoned cuts at the original deadline', async () => {
  const root = await fixture(), directory = join(root, 'exports'), pending = join(directory, 'pending')
  const windows = new WorkbenchWindowStore(join(root, 'windows.json'))
  await windows.save({ mainWindowId: 'original-main', windows: [] })
  const prior = new DesktopStorageRecoveryExports(directory, () => [windows.recoverySource()], { exclusiveRecoveryOwner: true })
  const socket = join(root, 'd.sock'), server = new AgentMuxControlServer({ socketPath: socket, storageRecoveryExports: prior })
  const paused = { receipt: join(root, 'issued.json'), proceed: join(root, 'continue') }
  const unrelated = join(directory, 'capture-legacy'), abandoned = join(pending, mintObjectId()), unconfirmed = join(pending, mintObjectId())
  let host: ReturnType<typeof runDesktopStorageHostProbe> | undefined
  let replacement: DesktopStorageRecoveryExports | undefined
  try {
    await prior.start()
    await server.start()
    host = runDesktopStorageHostProbe(root, socket, undefined, paused)
    const receipt = await vi.waitFor(async () => JSON.parse(await readFile(paused.receipt, 'utf8')) as StorageRecoveryExport, { timeout: 8_000 })
    const file = receipt.members[0]!.file
    expect(receipt.members[0]?.id).toBe('desktop.windows/document')
    const retained = await readFile(file, 'utf8')
    for (const path of [unrelated, abandoned, unconfirmed]) {
      await mkdir(path, { mode: 0o700 })
      await writeFile(join(path, 'bytes'), 'untouched-evidence')
    }
    await writeFile(join(unconfirmed, 'lease.json'), '{unfinished', { mode: 0o600 })
    prior.dispose()
    await server.stop()
    const unowned = new DesktopStorageRecoveryExports(directory, () => [])
    await unowned.start()
    expect(await readFile(join(abandoned, 'bytes'), 'utf8')).toBe('untouched-evidence')
    unowned.dispose()

    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    replacement = new DesktopStorageRecoveryExports(directory, () => [windows.recoverySource()], { exclusiveRecoveryOwner: true })
    await replacement.start()
    expect(await lstat(abandoned).catch((error: NodeJS.ErrnoException) => error.code)).toBe('ENOENT')
    vi.setSystemTime(Date.now() + 24 * 60 * 60_000)
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1)
    expect(await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => error.code)).toBe(retained)
    await writeFile(paused.proceed, '')
    const copied = await host
    expect(copied.code, copied.stderr).toBe(0)
    expect(copied.stderr).toContain('RECOVERY_DESKTOP_EXPORT_RELEASE_UNCONFIRMED')
    const check = JSON.parse(copied.stdout)
    expect(check.pid).not.toBe(process.pid)
    expect(check.bodies).toEqual([retained])
    expect(check.result.gaps).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    await vi.waitFor(async () => expect(await lstat(file).catch((error: NodeJS.ErrnoException) => error.code)).toBe('ENOENT'))
    for (const path of [unrelated, unconfirmed]) expect(await readFile(join(path, 'bytes'), 'utf8')).toBe('untouched-evidence')
    expect(await readFile(windows.path, 'utf8')).toBe(retained)
  } finally {
    await writeFile(paused.proceed, '').catch(() => {})
    await host?.catch(() => {})
    replacement?.dispose()
    prior.dispose()
    await server.stop()
  }
})

it('keeps verified Host preparation after the original Unix release route closes', async () => {
  const root = await fixture(), file = join(root, 'original.json')
  const original = new WorkbenchWindowStore(file)
  await original.save({ mainWindowId: 'original-main', windows: [] })
  // The cold original owner may prepare against this retained snapshot.
  const source = new WorkbenchWindowStore(file)
  const exports = new DesktopStorageRecoveryExports(join(root, 'exports'), () => [source.recoverySource()])
  const socket = join(root, 'd.sock'), server = new AgentMuxControlServer({ socketPath: socket, storageRecoveryExports: exports })
  const input: RecoveryRestoreMember = { id: 'desktop.windows/document', file, target: file, kind: 'file', operationId: 'source-original',
    capturedAt: 1, sha256: (await hashRecoveryFile(file)).sha256 }
  const paused = { receipt: join(root, 'issued.json'), proceed: join(root, 'continue') }
  let copying: ReturnType<typeof runDesktopStorageHostProbe> | undefined
  try {
    await server.start()
    copying = runDesktopStorageHostProbe(root, socket, [input], paused)
    const receipt = await vi.waitFor(async () => JSON.parse(await readFile(paused.receipt, 'utf8')), { timeout: 8_000 })
    expect(receipt.result.state).toBe('prepared')
    exports.dispose()
    await server.stop()
    await writeFile(paused.proceed, '')
    const copied = await copying
    expect(copied.code, copied.stderr).toBe(0)
    expect(copied.stderr).toContain('RECOVERY_DESKTOP_EXPORT_RELEASE_UNCONFIRMED')
    const proof = JSON.parse(copied.stdout)
    expect(proof.result).toMatchObject({ state: 'prepared', members: [{ id: input.id, operationId: input.operationId, sha256: input.sha256 }] })
    expect(proof.bodies).toEqual([await readFile(file, 'utf8')])
  } finally {
    await writeFile(paused.proceed, '').catch(() => {})
    await copying?.catch(() => {})
    exports.dispose()
    await server.stop()
  }
})

it('keeps the original Host result when release or disposal cannot be confirmed', async () => {
  const root = await fixture(), file = join(root, 'retained'), output = join(root, 'output')
  await writeFile(file, 'qualified bytes', { mode: 0o600 })
  const member: RecoveryRestoreMember = { id: 'desktop.original/document', target: file, file, kind: 'file', operationId: 'original',
    capturedAt: 1, sha256: (await hashRecoveryFile(file)).sha256 }
  const primary = Object.assign(Error('original preparation failed'), { code: 'RECOVERY_SOURCE_UNAVAILABLE' })
  const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
  let failPreparation = false
  const source = createDesktopStorageRecoverySource(async () => ({
    async call(method: string, { captureId }: { captureId: string }) {
      if (method === 'storage.source.release') throw Error('original lease release unavailable')
      if (failPreparation) throw primary
      return { captureId, leaseId: '121212121212', result: { state: 'prepared', members: [member] } }
    },
    async dispose() { throw Error('original connection disposal unavailable') }
  }) as never)
  const prepared = await source.prepareRestore!([member], output).catch(error => ({ state: 'failed', message: (error as Error).message }))
  expect(prepared).toMatchObject({ state: 'prepared', members: [{ sha256: member.sha256 }] })
  expect(warn.mock.calls.map(([, options]) => options)).toEqual([
    { code: 'RECOVERY_DESKTOP_EXPORT_RELEASE_UNCONFIRMED' }, { code: 'RECOVERY_DESKTOP_EXPORT_CONNECTION_UNCONFIRMED' }
  ])
  failPreparation = true
  await expect(source.prepareRestore!([member], output)).rejects.toBe(primary)
})

it.each(['capture', 'prepare'] as const)('retires an exact %s before rm yields and keeps a later lease readable', async method => {
  const root = await fixture(), directory = join(root, 'exports'), file = join(root, 'original.json')
  await new WorkbenchWindowStore(file).save({ mainWindowId: 'original-main', windows: [] })
  const source = new WorkbenchWindowStore(file)
  const exports = new DesktopStorageRecoveryExports(directory, () => [source.recoverySource()])
  const member: RecoveryRestoreMember = { id: 'desktop.windows/document', file, target: file, kind: 'file', operationId: 'original',
    capturedAt: 1, sha256: (await hashRecoveryFile(file)).sha256 }
  const issue = () => method === 'capture' ? exports.capture('shared-capture') : exports.prepare('shared-capture', [member])
  const prior = await issue()
  const retired = join(directory, 'local-exports', prior.leaseId)
  const waiting = Promise.withResolvers<void>(), started = Promise.withResolvers<void>()
  copies.retiring = { path: retired, entered: () => started.resolve(), wait: waiting.promise }
  const release = exports.release(prior)
  const failed = expect(release).rejects.toMatchObject({ code: 'EIO' })
  try {
    await started.promise
    const next = await issue()
    expect(next.leaseId).not.toBe(prior.leaseId)
    copies.retiring = undefined
    waiting.resolve()
    await failed
    expect(await exports.release(prior)).toEqual({ released: true })
    expect(await exports.release(prior)).toEqual({ released: false })
    const current = 'members' in next ? next.members[0] : next.result.state === 'prepared' ? next.result.members[0] : undefined
    expect(current).toBeDefined()
    expect(await readFile(current!.file, 'utf8')).toBe(await readFile(file, 'utf8'))
    expect(await exports.release(next)).toEqual({ released: true })
  } finally {
    copies.retiring = undefined
    waiting.resolve()
    await release.catch(() => {})
    exports.dispose()
  }
})
