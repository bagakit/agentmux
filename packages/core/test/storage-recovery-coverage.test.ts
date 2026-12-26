import { appendFile, copyFile, lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxFileAgentSessionStore, normalizeStoredAgentSession } from '../src/agent-session-store.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxStorageRecovery, recoveryDirectorySource, snapshotRecoveryFile } from '../src/storage-recovery.js'
import { planRecoveryCoverage } from '../src/storage-recovery-coverage.js'
import { startAgentMuxStorageRecovery } from '../src/storage-recovery-maintenance.js'
import { sessionRecoverySource } from '../src/storage-recovery-sources.js'
import { captureRecoveryFile, directoryRevision, recoveryDigest, recoveryFileRevision, recoverySourceCapture, type RecoveryCaptureMember } from '../src/storage-snapshot.js'
import { deriveObjectId } from '../src/object-id.js'
import type { AgentMuxStoredAgentSession } from '../src/types.js'
import { grokChunk, grokDone, grokUpdate, grokUser } from './fixtures/grok-updates.js'
import { runStorageSourceCli } from './helpers/storage-recovery-source-cli.js'

const cleanups: Array<() => Promise<unknown>> = []
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>() }))
const fault = vi.hoisted(() => ({ directory: '', supplemental: '', beforeOpen: undefined as ((path: string) => void) | undefined }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, open: async (...args: Parameters<typeof fs.open>) => {
    fault.beforeOpen?.(String(args[0]))
    const file = await fs.open(...args)
    if (args[0] === fault.directory && fault.supplemental && existsSync(fault.supplemental))
      file.sync = async () => { throw Object.assign(new Error('fixture lost manifest directory ACK'), { code: 'EIO' }) }
    return file
  } }
})
afterEach(async () => {
  fault.directory = ''; fault.supplemental = ''; fault.beforeOpen = undefined
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllEnvs()
})

const fileFlags = (path: string) => execFileSync('/usr/bin/stat', ['-f', '%Sf', path], { encoding: 'utf8' }).trim()

// Check the scheduled start against the virtual clock, then join the real
// filesystem operation without repeatedly spawning stat while ditto is running.
async function expectScheduledCompression(path: string, advance: number) {
  const attempt = vi.spyOn(await import('../src/storage-recovery-compression.js'), 'compactRecoveryObject')
  try {
    await vi.advanceTimersByTimeAsync(advance)
    await vi.waitFor(() => expect(attempt.mock.calls[0]?.[0]).toBe(path))
    await attempt.mock.results[0]!.value
    expect(fileFlags(path)).toContain('compressed')
  } finally { attempt.mockRestore() }
}

async function flagFixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-clone-flags-')))
  const original = join(root, 'original'), output = join(root, 'private'), candidate = join(output, 'candidate')
  const setFlags = (path: string, flags: string) => execFileSync('/usr/bin/chflags', [flags, path])
  cleanups.push(async () => {
    for (const file of [original, candidate]) if (existsSync(file)) setFlags(file, 'nouchg,nouappnd')
    await rm(root, { recursive: true, force: true })
  })
  const bytes = randomBytes(128 * 1024)
  await writeFile(original, bytes, { mode: 0o640 })
  return { original, output, candidate, setFlags, flags: fileFlags, bytes }
}

it.runIf(process.platform === 'darwin').each(['uchg', 'uappnd'])('copies a protected APFS original with %s without inheriting the flag', async flag => {
  const f = await flagFixture()
  f.setFlags(f.original, flag)
  await snapshotRecoveryFile(f.original, f.candidate)
  expect((await lstat(f.candidate)).mode & 0o777).toBe(0o600)
  expect(f.flags(f.candidate)).not.toContain(flag)
  expect(await readFile(f.candidate)).toEqual(f.bytes)
  await unlink(f.candidate)
  expect((await lstat(f.original)).mode & 0o777).toBe(0o640)
  expect(f.flags(f.original)).toContain(flag)
  expect(await readFile(f.original)).toEqual(f.bytes)
})

it.runIf(process.platform === 'darwin')('cleans an APFS clone when the source becomes locked during capture', async () => {
  const f = await flagFixture()
  fault.beforeOpen = path => {
    if (path !== f.output) return
    fault.beforeOpen = undefined
    f.setFlags(f.original, 'uchg')
  }
  await expect(snapshotRecoveryFile(f.original, f.candidate)).rejects.toMatchObject({ code: 'RECOVERY_SOURCE_CHANGED' })
  await expect(lstat(f.candidate)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(f.flags(f.original)).toContain('uchg')
  expect(await readFile(f.original)).toEqual(f.bytes)
  await snapshotRecoveryFile(f.original, f.candidate)
  expect(await readFile(f.candidate)).toEqual(f.bytes)
  expect(f.flags(f.candidate)).not.toContain('uchg')
})

it.runIf(process.platform === 'darwin')('does not share one original’s APFS extended attributes with another matching body', async () => {
  const f = await flagFixture(), other = join(f.output, '..', 'other-original')
  const attribute = 'user.agentmux-fixture', resourceFork = 'com.apple.ResourceFork'
  const xattr = (...args: string[]) => execFileSync('/usr/bin/xattr', args, { encoding: 'utf8' }).trim()
  await writeFile(other, f.bytes, { mode: 0o640 })
  xattr('-w', attribute, 'first original label', f.original)
  xattr('-w', attribute, 'second original label', other)
  xattr('-w', resourceFork, 'original resource fork', other)
  const directory = join(f.output, 'recovery')
  const source = {
    id: 'fixture', async capture(output: string) {
      const file = join(output, 'body'), revision = await snapshotRecoveryFile(target, file)
      return { revision, members: [{ id: 'body', file, target, kind: 'file' as const, capturedAt: Date.now(), revision }], gaps: [] }
    }
  }
  let target = f.original
  const owner = new AgentMuxStorageRecovery(directory, 'original-runtime', [source], 2)
  cleanups.push(() => owner.dispose())
  const first = await owner.capture()
  target = other
  const second = await owner.capture()
  const members = await Promise.all([first, second].map(async generation => {
    expect(generation.gaps).toEqual([])
    const { manifest } = await owner.readManifest(generation.generationId, true)
    return manifest.sources[0]!.members[0]!
  }))
  expect(members.map(member => member.target)).toEqual([f.original, other])
  expect(members[0]!.sha256).toBe(members[1]!.sha256)
  const blob = owner.blobPath(members[0]!.sha256)
  expect(await readFile(blob)).toEqual(f.bytes)
  expect(xattr(blob)).not.toContain(attribute)
  expect(xattr(blob)).not.toContain(resourceFork)
  expect(xattr('-p', attribute, f.original)).toBe('first original label')
  expect(xattr('-p', attribute, other)).toBe('second original label')
  expect(xattr('-p', resourceFork, other)).toBe('original resource fork')
})

it.runIf(process.platform === 'darwin')('shares the original Provider prefix across appended backup generations on APFS', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-clone-cov-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(root, 'state'))
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'queue.ndjson'))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite'))
  const client = new AgentMuxClient({ store, controlSocketPath: join(root, 'control.sock') })
  cleanups.push(() => client.dispose())
  const cohort = join(root, 'native'), target = join(cohort, 'updates.jsonl'), nativeSessionId = 'original-native', agentSessionId = 'original-agent'
  await mkdir(cohort, { mode: 0o700 })
  const lines = (records: unknown[]) => records.map(record => JSON.stringify(record)).join('\n') + '\n'
  const padding = lines(Array.from({ length: 1024 }, () => grokUpdate(nativeSessionId, {
    sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: randomBytes(3000).toString('base64') }
  }, 'private-padding')))
  const original = padding + lines([grokUser(nativeSessionId, 'original question'), grokChunk(nativeSessionId, 'original answer'), grokDone(nativeSessionId)])
  const appended = lines([grokUser(nativeSessionId, 'later question', 'prompt-2'), grokChunk(nativeSessionId, 'later answer', 'prompt-2'), grokDone(nativeSessionId, 'prompt-2')])
  await writeFile(target, original, { mode: 0o600 })
  await writeFile(join(cohort, 'summary.json'), JSON.stringify({ info: { id: nativeSessionId, cwd: root } }), { mode: 0o600 })
  await store.compareAndSwap(null, normalizeStoredAgentSession({ kind: 'agent', agentSessionId, providerId: 'grok', executorId: 'grok', hostId: 'local',
    workspacePath: root, run: { runId: 'original-run' }, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'original-binding',
    hookToken: 'original-token', nativeHandle: { kind: 'provider', providerId: 'grok', sessionId: nativeSessionId, transcriptPath: target } }))
  const native = client.storageRecoverySources().find(source => source.id === 'provider.native')!
  const directory = join(root, 'recovery'), namespace = 'original-runtime'
  const owner = new AgentMuxStorageRecovery(directory, namespace, [native], 2)
  cleanups.push(() => owner.dispose())
  const socketPath = join(root, 'backup.sock'), server = new AgentMuxControlServer({ socketPath, storageRecovery: owner })
  await server.start(); cleanups.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
  cleanups.push(() => rpc.dispose())
  const capture = async () => {
    const { generation } = await rpc.call('storage.backup.create', {})
    expect(generation.gaps).toEqual([])
    return generation
  }
  const first = await capture()
  await appendFile(target, appended)
  const second = await capture()
  const cold = new AgentMuxStorageRecovery(directory, namespace, [native])
  cleanups.push(() => cold.dispose())
  const blob = async (generation: typeof first) => {
    const { manifest, hash } = await cold.readManifest(generation.generationId, true)
    expect(hash).toBe(generation.manifestHash)
    const member = manifest.sources.find(source => source.id === native.id)!.members.find(value => value.target === target)!
    return cold.blobPath(member.sha256)
  }
  const [earlier, later] = await Promise.all([blob(first), blob(second)])
  expect(earlier).not.toBe(later)
  const originalOffsets = await deviceOffsets(target)
  expect(await deviceOffsets(earlier)).toEqual(originalOffsets)
  expect(await deviceOffsets(later)).toEqual(originalOffsets)
  expect(new Set((await Promise.all([earlier, later, target].map(path => lstat(path)))).map(file => file.ino)).size).toBe(3)
  expect((await readFile(earlier)).equals(Buffer.from(original))).toBe(true)
  expect((await readFile(later)).equals(Buffer.from(original + appended))).toBe(true)
  await unlink(target)
  await copyFile(later, target)
  const page = await client.sessionHistoryPage(agentSessionId)
  expect(page.source.nativeSessionId).toBe(nativeSessionId)
  expect(JSON.stringify(page.items)).toContain('later answer')
})

async function deviceOffsets(filePath: string, offsets = [0n, 1024n * 1024n, 3n * 1024n * 1024n]) {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi')
  const fcntl = koffi.load('/usr/lib/libSystem.B.dylib').func('int fcntl(int fd, int command, ...)')
  const F_LOG2PHYS_EXT = 65
  const file = await open(filePath, 'r')
  try {
    return offsets.map(offset => {
      const extent = Buffer.alloc(20)
      extent.writeBigInt64LE(4096n, 4); extent.writeBigInt64LE(offset, 12)
      expect(fcntl(file.fd, F_LOG2PHYS_EXT, 'void *', extent)).toBe(0)
      return extent.readBigInt64LE(12)
    })
  } finally { await file.close() }
}

async function objectStorage(path: string) {
  const { ino, ctimeNs, size, blocks, mode } = await lstat(path, { bigint: true })
  return { ino, ctimeNs, bytes: Number(size), allocated: Number(blocks * 512n), mode: Number(mode & 0o7777n) }
}

async function physicalStorageFixture(bodies: Buffer[], shared = false, retention = 2, sparse = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-physical-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const identity = (name: string) => ({ id: JSON.stringify(['original-agent', name]), target: join(root, name), kind: 'file' as const })
  const originals = bodies.map((bytes, index) => ({ bytes, member: identity(`history-${index}.jsonl`) }))
  const note = identity('note')
  await writeFile(note.target, 'before', { mode: 0o600 })
  for (const { bytes, member } of originals) await writeFile(member.target, bytes, { mode: 0o640 })
  let carried: RecoveryCaptureMember[] | undefined
  const native = { id: 'provider.native', ...recoverySourceCapture(async (output, reuse) => {
    const members: RecoveryCaptureMember[] = carried?.slice() ?? []
    if (!carried) for (const { member, bytes } of originals) {
      const file = join(output, recoveryDigest(member.id))
      if (reuse || shared) members.push(await captureRecoveryFile(member, file, 'file', reuse))
      else {
        const revision = await recoveryFileRevision(member.target)
        if (!revision) throw Error('Missing original Provider file revision')
        if (sparse) {
          const empty = await open(file, 'wx', 0o600)
          try { await empty.truncate(bytes.length) } finally { await empty.close() }
        } else await writeFile(file, await readFile(member.target), { mode: 0o600 })
        members.push({ ...member, file, revision, capturedAt: Date.now() })
      }
    }
    members.push(await captureRecoveryFile(note, join(output, 'note'), 'file', reuse))
    return { members, revision: directoryRevision(members), gaps: [] }
  }) }
  const owner = new AgentMuxStorageRecovery(join(root, 'recovery'), 'original-runtime', [native], retention)
  const attempts = vi.spyOn(await import('node:child_process'), 'spawn')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  cleanups.push(async () => { attempts.mockRestore(); vi.useRealTimers() }, () => owner.dispose())
  owner.start({ automatic: true })
  const automatic = async () => {
    owner.changed(native.id)
    vi.advanceTimersByTime(30_000)
    expect(owner.status().state).toBe('capturing')
    const point = await owner.capture({ changedOnly: true })
    expect(point.gaps).toEqual([])
    expect(owner.status().pending).toBe(false)
    expect(await readdir(join(owner.directory, 'pending'))).toEqual([])
    return point
  }
  const first = await automatic()
  expect(attempts).not.toHaveBeenCalled()
  const original = await owner.readManifest(first.generationId)
  expect(original.hash).toBe(first.manifestHash)
  expect(original.manifest.schema).toBe('agentmux.recovery-generation.v1')
  const retained = original.manifest.sources.find(source => source.id === native.id)!.members
  const objects = await Promise.all(originals.map(async ({ bytes, member }) => {
    const sha256 = recoveryDigest(bytes), path = owner.blobPath(sha256), before = await objectStorage(path)
    expect(retained).toContainEqual(expect.objectContaining({ ...member, sha256, bytes: bytes.length, revision: await recoveryFileRevision(member.target) }))
    expect(before).toMatchObject({ bytes: bytes.length, mode: 0o600 })
    if (sparse) expect(before.allocated).toBeLessThan(bytes.length)
    else expect(before.allocated).toBeGreaterThanOrEqual(bytes.length)
    return { path, target: member.target, before }
  }))
  const publish = async (change: 'reuse' | 'retire' | 'cached' | 'manual') => {
    if (change === 'retire') carried = []
    if (change === 'cached') carried = retained.filter(member => member.id !== note.id)
    await appendFile(note.target, ' after')
    const prior = owner.status().lastGeneration!
    const next = change === 'manual' ? await owner.capture() : await automatic()
    expect(next.gaps).toEqual([])
    expect(next.generationId).not.toBe(prior.generationId)
    expect(next.memberCount).toBe(change === 'retire' ? 1 : originals.length + 1)
    return next
  }
  const reopen = async () => {
    await owner.dispose()
    const cold = new AgentMuxStorageRecovery(owner.directory, owner.namespace, [])
    cleanups.push(() => cold.dispose())
    expect(await cold.readManifest(first.generationId, true)).toEqual(original)
    for (const { bytes } of originals) expect((await readFile(cold.blobPath(recoveryDigest(bytes)))).equals(bytes)).toBe(true)
  }
  const unchanged = async () => {
    for (const { path, before } of objects) expect(await objectStorage(path)).toEqual(before)
  }
  return { owner, first, objects, attempts, automatic, publish, reopen, unchanged }
}

describe.runIf(process.platform === 'darwin')('explicit native optimization', () => {
  const history = Buffer.alloc(2 * 1024 * 1024 + 37, '{"text":"kept"}\n')
  function manualOwner(directory: string, sources: Parameters<typeof recoveryDirectorySource>[] = []) {
    const owner = new AgentMuxStorageRecovery(directory, 'original-runtime', sources.map(args => recoveryDirectorySource(...args)), 3)
    owner.start({ automatic: false })
    cleanups.push(() => owner.dispose())
    return owner
  }
  it('joins independent retained versions after retirement and honors a prepared restore across reopen', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-retained-')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const input = join(root, 'input'), target = join(input, 'history'), directory = join(root, 'recovery')
    const openOwner = () => manualOwner(directory, [['provider.native', input, { restoreInertFiles: true }]])
    const original = randomBytes(history.length), longer = Buffer.concat([original, randomBytes(24576)])
    await mkdir(input, { mode: 0o700 })
    await writeFile(target, original, { mode: 0o600 })
    const writer = openOwner(), first = await writer.capture()
    await appendFile(target, longer.subarray(original.length))
    const second = await writer.capture()
    await unlink(target)
    const third = await writer.capture()
    expect([first.gaps, second.gaps, third.gaps]).toEqual([[], [], []])
    const old = writer.blobPath(recoveryDigest(original)), donor = writer.blobPath(recoveryDigest(longer))
    // Make the earlier archival copy independent of all clones.
    await writeFile(old + '.private', original, { mode: 0o600 })
    await rename(old + '.private', old)
    const pin = { operationId: 'retained', generationId: first.generationId, manifestHash: first.manifestHash }
    await expect(writer.restorePreflight(pin)).resolves.toMatchObject({ state: 'prepared', items: [{ state: 'missing' }] })
    const before = await objectStorage(old), offsets = Array.from({ length: 512 }, (_, i) => BigInt(4096 * i))
    const physical = await deviceOffsets(donor, offsets)
    expect(new Set([...physical, ...await deviceOffsets(old, offsets)]).size).toBe(1024)
    await writer.dispose()
    const cold = openOwner()
    const result = await cold.optimizeNativeHistory()
    expect(result).toEqual({ outcome: 'shared', probed: 1, hashedBytes: 2 * original.length, archiveReadBytes: 0, nextCursor: expect.any(String) })
    expect(await deviceOffsets(old, offsets)).toEqual(physical)
    const after = await objectStorage(old)
    expect(new Set([before.ino, after.ino, (await objectStorage(donor)).ino]).size).toBe(3)
    expect(after.allocated).toBeLessThanOrEqual(before.allocated)
    expect(after.mode).toBe(0o600)
    expect(existsSync(target)).toBe(false)
    expect(cold.status()).toMatchObject({ pending: false, issue: null })
    await cold.dispose()
    const reopened = openOwner()
    const reads = vi.spyOn(await import('../src/storage-snapshot.js'), 'hashRecoveryFile')
    try {
      expect(await reopened.optimizeNativeHistory({ cursor: result.nextCursor! })).toEqual({
        outcome: 'skipped', probed: 1, hashedBytes: 0, archiveReadBytes: 0, nextCursor: null })
      expect(await reopened.optimizeNativeHistory()).toEqual({
        outcome: 'skipped', probed: 2, hashedBytes: 0, archiveReadBytes: 0, nextCursor: null })
      expect(reads).not.toHaveBeenCalled()
    } finally { reads.mockRestore() }
    for (const point of [first, second, third]) expect((await reopened.inspect(point.generationId)).manifestHash).toBe(point.manifestHash)
    expect(await reopened.list()).toHaveLength(3)
    await expect(reopened.restoreApply(pin.operationId)).resolves.toMatchObject({ state: 'complete', items: [{ state: 'restored' }] })
    expect((await readFile(target)).equals(original)).toBe(true)
    await writeFile(target, 'new original')
    expect((await readFile(old)).equals(original)).toBe(true)
    expect((await readFile(donor)).equals(longer)).toBe(true)
  })

  it('defers compression of a rewritten prefix to a separate cursor and never reuses stale progress', async () => {
    const f = await physicalStorageFixture([history], false, 3)
    f.owner.start({ automatic: false })
    const { path, target, before } = f.objects[0]!
    const changed = Buffer.concat([history, Buffer.from('later')])
    changed[49152] = 1
    await writeFile(target, changed)
    await f.publish('manual')
    const first = await f.owner.optimizeNativeHistory()
    expect(first).toEqual({ outcome: 'prefix-miss', probed: 1, hashedBytes: history.length, archiveReadBytes: 0, nextCursor: expect.any(String) })
    await f.unchanged()
    expect(f.attempts).not.toHaveBeenCalled()
    await f.owner.dispose()
    const cold = manualOwner(f.owner.directory)
    const second = await cold.optimizeNativeHistory({ cursor: first.nextCursor! })
    expect(second).toEqual({ outcome: 'compressed', probed: 1, hashedBytes: history.length * 2,
      archiveReadBytes: history.length, nextCursor: expect.any(String) })
    expect(second.nextCursor).not.toBe(first.nextCursor)
    expect(f.attempts).toHaveBeenCalledTimes(1)
    const after = await objectStorage(path)
    expect(after.allocated).toBeLessThan(before.allocated)
    expect(fileFlags(path)).toContain('compressed')
    expect((await readFile(target)).equals(changed)).toBe(true)
    await cold.capture()
    await expect(cold.optimizeNativeHistory({ cursor: second.nextCursor! })).rejects.toMatchObject({ code: 'RECOVERY_OPTIMIZATION_CURSOR_STALE' })
    await vi.advanceTimersByTimeAsync(90_000)
    expect(f.attempts).toHaveBeenCalledTimes(1)
    expect(cold.status().pending).toBe(false)
    await f.reopen()
  })

  it('bounds metadata probes, deduplicates repeated cuts and skips all shared bodies', async () => {
    const f = await physicalStorageFixture(Array.from({ length: 17 }, (_, i) => Buffer.alloc(1024 * 1024, i + 1)), true)
    await f.publish('manual')
    await f.owner.dispose()
    const cold = manualOwner(f.owner.directory)
    await vi.waitFor(() => expect(cold.status().lastGeneration).not.toBeNull())
    const reads = vi.spyOn(await import('../src/storage-snapshot.js'), 'hashRecoveryFile')
    const files = vi.spyOn(await import('node:fs/promises'), 'readFile')
    const manifests = () => files.mock.calls.filter(([file]) => String(file).includes('/generations/'))
    try {
      const first = await cold.optimizeNativeHistory()
      expect(first).toEqual({ outcome: 'skipped', probed: 16, hashedBytes: 0, archiveReadBytes: 0, nextCursor: expect.any(String) })
      expect(manifests()).toHaveLength(2)
      files.mockClear()
      expect(await cold.optimizeNativeHistory({ cursor: first.nextCursor! })).toEqual({
        outcome: 'skipped', probed: 1, hashedBytes: 0, archiveReadBytes: 0, nextCursor: null })
      expect(manifests()).toHaveLength(0)
      const fresh = await cold.optimizeNativeHistory()
      expect(manifests()).toHaveLength(2)
      await appendFile(join(cold.directory, 'generations', f.first.generationId + '.json'), ' ')
      await expect(cold.optimizeNativeHistory({ cursor: fresh.nextCursor! })).rejects.toMatchObject({ code: 'RECOVERY_OPTIMIZATION_CURSOR_STALE' })
      expect(reads).not.toHaveBeenCalled()
      expect(f.attempts).not.toHaveBeenCalled()
    } finally { reads.mockRestore(); files.mockRestore() }
    await f.unchanged()
  })

  it('yields before replacement to a full foreground capture and leaves no continuation', async () => {
    const f = await physicalStorageFixture([history])
    f.owner.start({ automatic: false })
    const native = await import('../src/native-file-clone.js'), openCandidate = native.openDarwinFileAt
    let foreground: ReturnType<typeof f.owner.capture> | undefined
    const interrupt = vi.spyOn(native, 'openDarwinFileAt').mockImplementationOnce(async (...args) => {
      foreground = f.owner.capture()
      return openCandidate(...args)
    })
    try { await expect(f.owner.optimizeNativeHistory()).rejects.toMatchObject({ name: 'AbortError' }) }
    finally { interrupt.mockRestore() }
    expect(foreground).toBeDefined()
    await expect(foreground).resolves.toMatchObject({ gaps: [] })
    await vi.advanceTimersByTimeAsync(90_000)
    expect(f.attempts).toHaveBeenCalledTimes(1)
    expect(await readdir(join(f.owner.directory, 'pending'))).toEqual([])
    await f.unchanged()
    await f.reopen()
  })

  it.each(['missing', 'corrupt', 'low space on admission', 'low space during compression'] as const)('continues with the next object after %s', async failure => {
    const small = history.subarray(0, 1024 * 1024)
    const f = await physicalStorageFixture([small, history])
    f.owner.start({ automatic: false })
    const first = f.objects[0]!, second = f.objects[1]!
    const wrong = Buffer.alloc(small.length, 77)
    if (failure === 'missing') await unlink(first.path)
    if (failure === 'corrupt') await writeFile(first.path, wrong)
    const snapshot = await import('../src/storage-snapshot.js')
    const reserve = vi.spyOn(snapshot, 'requireRecoverySpace')
    if (failure === 'low space during compression') reserve.mockResolvedValueOnce(undefined)
    if (failure.startsWith('low space')) reserve.mockRejectedValueOnce(Object.assign(Error('headroom'), { code: 'RECOVERY_SPACE_UNAVAILABLE' }))
    const result = await f.owner.optimizeNativeHistory().finally(() => reserve.mockRestore())
    expect(result).toMatchObject({ outcome: failure.startsWith('low space') ? 'insufficient-space' : 'unavailable',
      probed: 1, hashedBytes: failure === 'corrupt' ? small.length : 0, archiveReadBytes: 0, nextCursor: expect.any(String) })
    expect(await f.owner.optimizeNativeHistory({ cursor: result.nextCursor! })).toMatchObject({ outcome: 'compressed', probed: 1, nextCursor: null })
    expect((await readFile(second.path)).equals(history)).toBe(true)
    if (failure === 'missing') await expect(lstat(first.path)).rejects.toMatchObject({ code: 'ENOENT' })
    else expect((await readFile(first.path)).equals(failure === 'corrupt' ? wrong : small)).toBe(true)
    expect(f.attempts).toHaveBeenCalledTimes(1)
  })

  it('reconfirms an uncertain replacement in one explicit call without repeating the write', async () => {
    const f = await physicalStorageFixture([history])
    f.owner.start({ automatic: false })
    const directory = await import('../src/directory-write.js'), sync = directory.syncDirectoryWriteParent
    const lost = vi.spyOn(directory, 'syncDirectoryWriteParent').mockImplementation(async parent => {
      if (parent.realpath === join(f.owner.directory, 'objects')) throw Object.assign(Error('lost directory ACK'), { code: 'EIO' })
      await sync(parent)
    })
    try { await expect(f.owner.optimizeNativeHistory()).rejects.toMatchObject({ code: 'RECOVERY_COMPACTION_UNCONFIRMED' }) }
    finally { lost.mockRestore() }
    expect(f.owner.status().issue).toBe('RECOVERY_COMPACTION_UNCONFIRMED')
    const current = await objectStorage(f.objects[0]!.path)
    expect(current.allocated).toBeLessThan(f.objects[0]!.before.allocated)
    expect(await f.owner.optimizeNativeHistory()).toMatchObject({ outcome: 'confirmed', nextCursor: expect.any(String), hashedBytes: history.length, archiveReadBytes: 0 })
    expect(f.owner.status().issue).toBeNull()
    expect(await objectStorage(f.objects[0]!.path)).toEqual(current)
    expect(f.attempts).toHaveBeenCalledTimes(1)
    await f.reopen()
  })
})

describe.runIf(process.platform === 'darwin')('automatic Provider storage', () => {
  const history = Buffer.alloc(2 * 1024 * 1024, '{"text":"kept"}\n')
  const offsets = [0n, 1024n * 1024n, BigInt(history.length - 4096)]

  it.each(['append', 'rewrite then append'] as const)('shares only a verified archived prefix after %s', async change => {
    const old = randomBytes(2 * 1024 * 1024 + 37)
    const fixture = await physicalStorageFixture([old])
    const { target, path, before } = fixture.objects[0]!
    const next = Buffer.concat([old, randomBytes(16384)])
    if (change === 'rewrite then append') next[123456] = next[123456]! ^ 1
    await writeFile(target, next)
    const second = await fixture.publish('reuse')
    const newer = fixture.owner.blobPath(recoveryDigest(next))
    const current = await objectStorage(path)
    expect(fixture.attempts).not.toHaveBeenCalled()
    expect((await readFile(path)).equals(old)).toBe(true)
    if (change === 'append') {
      expect(current.allocated).toBeLessThanOrEqual(before.allocated)
      expect(current.ino).not.toBe(before.ino)
      expect(current.ino).not.toBe((await objectStorage(newer)).ino)
      expect(await deviceOffsets(path, offsets)).toEqual(await deviceOffsets(newer, offsets))
    } else {
      expect(current).toEqual(before)
    }
    await writeFile(target, 'replacement')
    expect((await readFile(newer)).equals(next)).toBe(true)
    expect((await fixture.owner.readManifest(second.generationId, true)).hash).toBe(second.manifestHash)
    await fixture.reopen()
  })

  it('preserves a sparse old file when the same prefix is dense in the new archive', async () => {
    const old = Buffer.alloc(history.length + 37)
    const fixture = await physicalStorageFixture([old], false, 2, true)
    const { target } = fixture.objects[0]!
    const next = Buffer.concat([old, randomBytes(16384)])
    await writeFile(target, next)
    await fixture.publish('reuse')
    expect((await objectStorage(fixture.owner.blobPath(recoveryDigest(next)))).allocated).toBeGreaterThanOrEqual(next.length)
    await fixture.unchanged()
    await fixture.reopen()
  })

  it('requires physical sharing after truncation and retries a transient failure', async () => {
    const old = randomBytes(history.length + 37)
    const fixture = await physicalStorageFixture([old], false, 3)
    const { target, path } = fixture.objects[0]!
    const next = Buffer.concat([old, randomBytes(16384)])
    await writeFile(target, next)
    const proof = vi.spyOn(await import('../src/native-file-clone.js'), 'sharesFirstDarwinBlock').mockReturnValue(false)
    try {
      await fixture.publish('reuse')
      await fixture.unchanged()
      expect(proof).toHaveBeenCalled()
    } finally { proof.mockRestore() }
    await fixture.publish('reuse')
    expect(await deviceOffsets(path, offsets)).toEqual(await deviceOffsets(fixture.owner.blobPath(recoveryDigest(next)), offsets))
    await fixture.reopen()
  })

  it('bounds a failed prefix proof to one full read candidate per turn', async () => {
    const fixture = await physicalStorageFixture([randomBytes(history.length), randomBytes(history.length)])
    for (const { target } of fixture.objects) await appendFile(target, randomBytes(8192))
    const proof = vi.spyOn(await import('../src/native-file-clone.js'), 'sharesFirstDarwinBlock').mockReturnValue(false)
    try {
      await fixture.publish('reuse')
      expect(proof).toHaveBeenCalledTimes(1)
      await fixture.unchanged()
    } finally { proof.mockRestore() }
    await fixture.reopen()
  })

  it('reconsiders a prefix mismatch when a different archive extends the original', async () => {
    const old = randomBytes(history.length + 37)
    const fixture = await physicalStorageFixture([old], false, 3)
    const { target, path } = fixture.objects[0]!
    const next = Buffer.concat([old, randomBytes(16384)])
    await writeFile(target, randomBytes(next.length))
    await fixture.publish('reuse')
    await fixture.unchanged()
    await writeFile(target, next)
    await fixture.publish('reuse')
    expect(await deviceOffsets(path, offsets)).toEqual(await deviceOffsets(fixture.owner.blobPath(recoveryDigest(next)), offsets))
    await fixture.reopen()
  })

  it('shares a reused original on APFS and preserves the old bytes after a live write', async () => {
    const fixture = await physicalStorageFixture([history])
    const { target, path, before } = fixture.objects[0]!
    const original = await objectStorage(target), extents = await deviceOffsets(target, offsets)
    expect(await deviceOffsets(path, offsets)).not.toEqual(extents)
    await fixture.publish('reuse')
    const after = await objectStorage(path)
    expect(after.ino).not.toBe(before.ino)
    expect(after.ino).not.toBe(original.ino)
    expect(after).toMatchObject({ bytes: history.length, mode: 0o600 })
    expect(fileFlags(path)).not.toContain('compressed')
    expect(await deviceOffsets(path, offsets)).toEqual(extents)
    expect(await objectStorage(target)).toEqual(original)
    const reads = vi.spyOn(await import('../src/storage-snapshot.js'), 'hashRecoveryFile')
    try {
      await fixture.automatic()
      expect(reads).not.toHaveBeenCalledWith(path)
      await fixture.owner.inspect(fixture.first.generationId)
      expect(reads).toHaveBeenCalledWith(path)
    } finally { reads.mockRestore() }
    await writeFile(target, 'live replacement')
    expect(await readFile(target, 'utf8')).toBe('live replacement')
    await fixture.reopen()
  })

  it('rejects a same-byte rewrite after Provider reuse has confirmed the file revision', async () => {
    const fixture = await physicalStorageFixture([history])
    const { target, path } = fixture.objects[0]!
    const revision = await recoveryFileRevision(target)
    fault.beforeOpen = file => {
      if (file !== path) return
      fault.beforeOpen = undefined
      writeFileSync(target, history)
    }
    await fixture.publish('reuse')
    expect(await recoveryFileRevision(target)).not.toBe(revision)
    await fixture.unchanged()
    await fixture.reopen()
  })

  it.each(['retire', 'cached'] as const)('compresses without reopening a previously reused Provider path (%s)', async change => {
    const fixture = await physicalStorageFixture([history])
    const { target, path, before } = fixture.objects[0]!
    expect((await fixture.automatic()).generationId).toBe(fixture.first.generationId)
    expect(fixture.attempts).not.toHaveBeenCalled()
    const opened: string[] = []
    fault.beforeOpen = file => { if (file === target) opened.push(file) }
    await fixture.publish(change)
    expect.soft(opened).toEqual([])
    const after = await objectStorage(path)
    expect.soft(after.allocated).toBeLessThan(before.allocated)
    expect.soft(fileFlags(path)).toContain('compressed')
    expect(after).toMatchObject({ bytes: history.length, mode: 0o600 })
    expect((await readFile(target)).equals(history)).toBe(true)
    await fixture.reopen()
  })

  it('leaves a shared APFS clone intact without a current Provider reference', async () => {
    const fixture = await physicalStorageFixture([history], true)
    const { target, path, before } = fixture.objects[0]!
    const extents = await deviceOffsets(target, offsets)
    expect(before.ino).not.toBe((await objectStorage(target)).ino)
    expect(await deviceOffsets(path, offsets)).toEqual(extents)
    await fixture.publish('retire')
    await fixture.unchanged()
    expect(await deviceOffsets(path, offsets)).toEqual(extents)
    await fixture.reopen()
  })

  it('rechecks transient sharing after a later publication without rehashing shared objects', async () => {
    const fixture = await physicalStorageFixture([history], false, 3)
    const { path } = fixture.objects[0]!
    const sharing = vi.spyOn(await import('../src/native-file-clone.js'), 'nativeFileAllocation')
      .mockReturnValueOnce({ kind: 'shared', cloneId: 1n })
    const reads = vi.spyOn(await import('../src/storage-snapshot.js'), 'hashRecoveryFile')
    try {
      await fixture.publish('retire')
      expect(sharing).toHaveBeenCalled()
      expect(reads).not.toHaveBeenCalledWith(path)
      expect(fixture.attempts).not.toHaveBeenCalled()
    } finally {
      sharing.mockRestore()
      reads.mockRestore()
    }
    await fixture.publish('retire')
    expect(fileFlags(path)).toContain('compressed')
    await fixture.reopen()
  })

  it('avoids repeating a no-gain compression when the live clone is unavailable', async () => {
    const fixture = await physicalStorageFixture([randomBytes(history.length)], false, 3)
    const support = vi.spyOn(await import('../src/native-file-clone.js'), 'canCloneDarwinData').mockReturnValue(false)
    try {
      await fixture.publish('reuse')
      expect(fixture.attempts).toHaveBeenCalledTimes(1)
      support.mockClear()
      await fixture.publish('reuse')
      expect(support).toHaveBeenCalled()
      expect(fixture.attempts).toHaveBeenCalledTimes(1)
      await fixture.unchanged()
    } finally { support.mockRestore() }
    await fixture.reopen()
  })

  it('attempts at most one incompressible object per publication without growing either', async () => {
    const fixture = await physicalStorageFixture([randomBytes(history.length), randomBytes(history.length)])
    await fixture.publish('retire')
    expect(fixture.attempts).toHaveBeenCalledTimes(1)
    await fixture.unchanged()
    await fixture.reopen()
  })

  it.each(['private', 'shared', 'corrupt'] as const)('rediscovers older %s history on an unchanged restart without scanning its contents on startup', async mode => {
    const fixture = await physicalStorageFixture([history], mode === 'shared')
    const { path, before } = fixture.objects[0]!
    await fixture.owner.dispose()
    const directory = fixture.owner.directory
    const source = { id: 'provider.native', capture: async () => ({ members: [], revision: 'retired', gaps: [] }) }
    const writer = new AgentMuxStorageRecovery(directory, fixture.owner.namespace, [source], 2)
    vi.advanceTimersByTime(1)
    const latest = await writer.capture()
    await writer.dispose()
    if (mode === 'corrupt') await writeFile(path, Buffer.alloc(history.length, 42))
    const cold = new AgentMuxStorageRecovery(directory, fixture.owner.namespace, [source], 2)
    cleanups.push(() => cold.dispose())
    const reads = vi.spyOn(await import('../src/storage-snapshot.js'), 'hashRecoveryFile')
    cleanups.push(async () => { reads.mockRestore() })
    cold.start({ automatic: false })
    await vi.waitFor(() => expect(cold.status().lastGeneration?.generationId).toBe(latest.generationId))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads).not.toHaveBeenCalledWith(path)
    expect(fixture.attempts).not.toHaveBeenCalled()
    cold.start({ automatic: true })
    vi.advanceTimersByTime(30_000)
    expect(cold.status().state).toBe('capturing')
    expect((await cold.capture({ changedOnly: true })).generationId).toBe(latest.generationId)
    expect(reads).not.toHaveBeenCalledWith(path)
    const probed: string[] = []
    fault.beforeOpen = candidate => { if (candidate === path) probed.push(candidate) }
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() => expect(probed).toContain(path))
    await vi.waitFor(async () => expect(await readdir(join(directory, 'pending'))).toEqual([]))
    if (mode === 'private') {
      expect(fileFlags(path)).toContain('compressed')
      expect((await objectStorage(path)).allocated).toBeLessThan(before.allocated)
    } else {
      expect(fixture.attempts).not.toHaveBeenCalled()
      if (mode === 'shared') {
        expect(reads).not.toHaveBeenCalledWith(path)
        await fixture.unchanged()
      } else {
        expect((await readFile(path)).equals(Buffer.alloc(history.length, 42))).toBe(true)
        await expect(cold.inspect(fixture.first.generationId)).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
      }
    }
    expect(await cold.list()).toHaveLength(2)
    if (mode !== 'corrupt') await fixture.reopen()
  })

  it('advances retained history before another unchanged notification can take the next capture slot', async () => {
    const f = await physicalStorageFixture([history, Buffer.alloc(history.length, 'second')])
    const point = await f.publish('retire')
    f.owner.changed('provider.native')
    const due = Date.now() + 30_000
    await expectScheduledCompression(f.objects[1]!.path, 20_000)
    await vi.waitFor(async () => expect(await readdir(join(f.owner.directory, 'pending'))).toEqual([]))
    expect(f.owner.status().pending).toBe(true)
    vi.advanceTimersByTime(due - Date.now())
    expect(f.owner.status().state).toBe('capturing')
    expect((await f.owner.capture({ changedOnly: true })).generationId).toBe(point.generationId)
    await f.reopen()
  })

  it('compresses only a superseded private Session database and reopens both SQLite cuts', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-old-database-')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const target = join(root, 'live.sqlite')
    const live = new DatabaseSync(target)
    try { live.exec('CREATE TABLE saved(id INTEGER PRIMARY KEY, body BLOB); INSERT INTO saved VALUES(1,zeroblob(2097152))') }
    finally { live.close() }
    const archive = async (output: string) => {
      const file = join(output, 'session.sqlite')
      await writeFile(file, await readFile(target), { mode: 0o600 })
      const revision = recoveryDigest(await readFile(file))
      return { members: [{ id: 'database', target, file, revision, kind: 'session-database' as const, capturedAt: Date.now() }], revision, gaps: [] }
    }
    const owner = new AgentMuxStorageRecovery(join(root, 'recovery'), 'session-owner', [{ id: 'core.sessions', capture: archive }], 2)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
    cleanups.push(async () => { await owner.dispose(); vi.useRealTimers() })
    owner.start({ automatic: true })
    const cut = async () => {
      owner.changed()
      vi.advanceTimersByTime(30_000)
      expect(owner.status().state).toBe('capturing')
      const point = await owner.capture({ changedOnly: true })
      expect(point.gaps).toEqual([])
      return { point, path: owner.blobPath(recoveryDigest(await readFile(target))) }
    }
    const first = await cut()
    expect(fileFlags(first.path)).not.toContain('compressed')
    const changed = new DatabaseSync(target)
    try { changed.exec('UPDATE saved SET id=2') } finally { changed.close() }
    const second = await cut()
    await expectScheduledCompression(first.path, 30_000)
    await vi.waitFor(async () => expect(await readdir(join(owner.directory, 'pending'))).toEqual([]))
    expect(fileFlags(second.path)).not.toContain('compressed')
    await owner.dispose()
    const cold = new AgentMuxStorageRecovery(owner.directory, owner.namespace, [])
    cleanups.push(() => cold.dispose())
    for (const [i, item] of [first, second].entries()) {
      expect((await cold.inspect(item.point.generationId)).manifestHash).toBe(item.point.manifestHash)
      const db = new DatabaseSync(item.path, { readOnly: true })
      try {
        expect(db.prepare('PRAGMA quick_check').get()?.quick_check).toBe('ok')
        expect(db.prepare('SELECT id, length(body) AS bytes FROM saved').get()).toMatchObject({ id: i + 1, bytes: 2097152 })
      } finally { db.close() }
    }
  })

  it('drains retained objects without new captures and keeps the next idle observation quiet', async () => {
    const fixture = await physicalStorageFixture([history, Buffer.alloc(history.length, 'second')])
    const published = await fixture.publish('reuse')
    const [first, second] = fixture.objects
    expect((await objectStorage(first!.path)).ino).not.toBe(first!.before.ino)
    expect(await objectStorage(second!.path)).toEqual(second!.before)
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(async () => expect((await objectStorage(second!.path)).ino).not.toBe(second!.before.ino))
    await vi.waitFor(async () => expect(await readdir(join(fixture.owner.directory, 'pending'))).toEqual([]))
    const after = await Promise.all(fixture.objects.map(object => objectStorage(object.path)))
    expect((await fixture.owner.list()).map(point => point.generationId)).toEqual([published.generationId, fixture.first.generationId])
    expect((await fixture.automatic()).generationId).toBe(published.generationId)
    expect(await Promise.all(fixture.objects.map(object => objectStorage(object.path)))).toEqual(after)
    expect(fixture.attempts).not.toHaveBeenCalled()
    await fixture.reopen()
  })

  it('skips objects below one MiB, manual backups and repeated notifications', async () => {
    const limit = 1024 * 1024
    const fixture = await physicalStorageFixture([history.subarray(0, limit - 1), history.subarray(0, limit), randomBytes(limit)])
    const manual = await fixture.publish('manual')
    expect((await fixture.automatic()).generationId).toBe(manual.generationId)
    expect(fixture.attempts).not.toHaveBeenCalled()
    await fixture.unchanged()
    await fixture.publish('reuse')
    expect(fixture.attempts).not.toHaveBeenCalled()
    const replaced = []
    for (const { path, before } of fixture.objects) {
      const after = await objectStorage(path)
      if (after.ino !== before.ino) replaced.push(after.bytes)
      else expect(after).toEqual(before)
    }
    expect(replaced).toEqual([limit])
  })

  it('keeps the old object when retention cannot be confirmed', async () => {
    const fixture = await physicalStorageFixture([history])
    fault.directory = fault.supplemental = join(fixture.owner.directory, 'retention.json')
    await fixture.publish('retire')
    expect(fixture.owner.status().issue).toBe('RECOVERY_RETENTION_UNCONFIRMED')
    expect(fixture.attempts).not.toHaveBeenCalled()
    await fixture.unchanged()
    await fixture.reopen()
  })

  it('preserves both points and retries candidate failure behind the next object', async () => {
    const fixture = await physicalStorageFixture([history, Buffer.alloc(history.length, 'other')])
    const { owner, objects } = fixture
    const tried: string[] = []
    let lockIssue: string | undefined
    const openCandidate = vi.spyOn(await import('../src/native-file-clone.js'), 'openDarwinFileAt').mockImplementationOnce(async (parent, name) => {
      tried.push(join(parent.realpath, name))
      await owner.inventory({ requireIdle: true }).catch(error => { lockIssue = error.code })
      throw Object.assign(Error('fixture failed candidate verification'), { code: 'EIO' })
    })
    try {
      const next = await fixture.publish('retire')
      expect(tried).toHaveLength(1)
      expect(lockIssue).toBe('STORAGE_RECOVERY_BUSY')
      expect(tried[0]!.startsWith(join(owner.directory, 'pending', next.generationId) + '/')).toBe(true)
      expect(fixture.attempts).toHaveBeenCalledTimes(1)
      expect((await owner.inspect(next.generationId)).manifestHash).toBe(next.manifestHash)
      await fixture.unchanged()
    } finally { openCandidate.mockRestore() }
    for (const object of [...objects].reverse()) {
      await vi.advanceTimersByTimeAsync(30_000)
      await vi.waitFor(async () => expect((await objectStorage(object.path)).allocated).toBeLessThan(object.before.allocated))
      await vi.waitFor(async () => expect(await readdir(join(owner.directory, 'pending'))).toEqual([]))
    }
    await fixture.reopen()
  })

  it('reconfirms a lost replacement directory acknowledgement without publishing another generation', async () => {
    const fixture = await physicalStorageFixture([history])
    const { owner, objects } = fixture
    const directory = await import('../src/directory-write.js')
    const sync = directory.syncDirectoryWriteParent
    const fault = vi.spyOn(directory, 'syncDirectoryWriteParent').mockImplementation(async parent => {
      if (parent.realpath === join(owner.directory, 'objects')) throw Object.assign(Error('lost directory ACK'), { code: 'EIO' })
      await sync(parent)
    })
    try { await fixture.publish('retire') } finally { fault.mockRestore() }
    expect(owner.status().issue).toBe('RECOVERY_COMPACTION_UNCONFIRMED')
    const replaced = await objectStorage(objects[0]!.path)
    expect(replaced.allocated).toBeLessThan(objects[0]!.before.allocated)
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() => expect(owner.status().issue).toBeNull())
    expect(await objectStorage(objects[0]!.path)).toEqual(replaced)
    expect(await owner.list()).toHaveLength(2)
    expect(fixture.attempts).toHaveBeenCalledTimes(1)
    await fixture.reopen()
  })

  it('cancels before committing a candidate on shutdown', async () => {
    const fixture = await physicalStorageFixture([history])
    const native = await import('../src/native-file-clone.js')
    const openFile = native.openDarwinFileAt
    let closing: Promise<void> | undefined
    const inspect = vi.spyOn(native, 'openDarwinFileAt').mockImplementationOnce(async (...args) => {
      closing = fixture.owner.dispose()
      return openFile(...args)
    })
    try { await fixture.publish('retire') } finally { inspect.mockRestore() }
    expect(closing).toBeDefined()
    await closing
    await fixture.unchanged()
    await fixture.reopen()
  })
})

async function nativeCoverageFixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-cov-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(root, 'state'))
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'messages.ndjson'))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite'))
  const client = new AgentMuxClient({ store, controlSocketPath: join(root, 'control.sock') })
  cleanups.push(() => client.dispose())
  const native = client.storageRecoverySources().find(source => source.id === 'provider.native')!
  const notes = join(root, 'notes'), note = join(notes, 'original')
  await mkdir(notes, { mode: 0o700 })
  const sources = [sessionRecoverySource(store), native, recoveryDirectorySource('original-notes', notes, { restoreInertFiles: true })]
  const open = () => {
    const owner = new AgentMuxStorageRecovery(join(root, 'recovery'), 'original-runtime', sources, 5)
    cleanups.push(() => owner.dispose())
    return owner
  }
  const owner = open()
  const addSession = async (id: string) => {
    const directory = join(root, id), nativeSessionId = 'native-' + id
    await mkdir(directory, { mode: 0o700 })
    const transcriptPath = join(directory, 'updates.jsonl')
    const body = [grokUser(nativeSessionId, 'original input'), grokChunk(nativeSessionId, 'original result'), grokDone(nativeSessionId)]
    await writeFile(transcriptPath, body.map(value => JSON.stringify(value)).join('\n') + '\n', { mode: 0o600 })
    await writeFile(join(directory, 'summary.json'), JSON.stringify({ info: { id: nativeSessionId, cwd: root } }), { mode: 0o600 })
    await writeFile(join(directory, 'chat_history.jsonl.gz'), gzipSync('original compressed cohort fixture\n'), { mode: 0o600 })
    const session = normalizeStoredAgentSession({ kind: 'agent', agentSessionId: id, providerId: 'grok', executorId: 'grok', hostId: 'local',
      workspacePath: root, run: { runId: 'original-run-' + id }, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'binding-' + id,
      hookToken: 'token-' + id, nativeHandle: { kind: 'provider', providerId: 'grok', sessionId: nativeSessionId, transcriptPath } })
    await store.compareAndSwap(null, session)
    return { directory, session, nativeSessionId }
  }
  return { root, store, client, owner, open, note, addSession, native }
}

it('keeps the original Grok stream gap and reuses its healthy peers until the exact file returns', async () => {
  const { owner, addSession, client } = await nativeCoverageFixture()
  const { directory, session } = await addSession('original')
  const stream = join(directory, 'updates.jsonl')
  const memberId = (name: string) => JSON.stringify([session.agentSessionId, name])
  const files = ['chat_history.jsonl.gz', 'summary.json']
  const capture = async () => {
    const generation = await owner.capture()
    const { manifest } = await owner.readManifest(generation.generationId)
    const members = manifest.sources.find(source => source.id === 'provider.native')!.members
    return { generation, members }
  }
  const first = await capture()
  expect(first.generation.gaps).toEqual([])
  const original = first.members.find(member => member.target === stream)!
  const savedOutside = join(directory, '..', 'saved-updates')
  await rename(stream, savedOutside)
  const expected = [{ sourceId: 'provider.native', memberId: memberId('updates.jsonl'), code: 'ENOENT' }]
  const partial = await capture()
  expect(partial.generation.gaps).toEqual(expected)
  expect(partial.members).toEqual(first.members.filter(member => member.target !== stream))
  expect(await readFile(owner.blobPath(original.sha256))).toEqual(await readFile(savedOutside))
  for (const name of Array.from({ length: 12 }, (_, i) => 'extra-' + i)) {
    files.push(name)
    await writeFile(join(directory, name), name)
  }
  const expanded = await capture()
  expect(expanded.generation.gaps).toEqual(expected)
  expect(expanded.members.map(member => member.id).sort()).toEqual(files.map(memberId).sort())
  const staged = new Set(files.map(name => recoveryDigest(memberId(name))))
  const reopened: string[] = []
  fault.beforeOpen = path => { if (staged.has(path.split('/').at(-1)!)) reopened.push(path) }
  const scan = vi.spyOn(await import('node:fs/promises'), 'readdir')
  try {
    const again = await capture()
    expect(again.generation.gaps).toEqual(expected)
    expect(again.members).toEqual(expanded.members)
    expect(scan.mock.calls.filter(([path]) => path === directory)).toHaveLength(2)
  } finally { scan.mockRestore() }
  await rename(savedOutside, stream)
  const repaired = await capture()
  expect(repaired.generation.gaps).toEqual([])
  expect(repaired.members.find(member => member.target === stream)?.sha256).toBe(original.sha256)
  expect(reopened).toEqual([])
  expect(JSON.stringify((await client.sessionHistoryPage(session.agentSessionId)).items)).toContain('original result')
})

it('rolls back a changed middle Provider cohort without reparsing earlier members', async () => {
  const { root, client, native, addSession } = await nativeCoverageFixture()
  for (const id of ['one', 'two', 'three']) await addSession(id)
  const sessions = (await client.sessionHistorySources()).map(source => source.agentSessionId)
  expect(sessions).toHaveLength(3)
  const middle = sessions[1]!
  const ids = (id: string) => ['chat_history.jsonl.gz', 'summary.json', 'updates.jsonl'].map(name => JSON.stringify([id, name]))
  const earlier = new Set(ids(sessions[0]!))
  // Add a real file while syncing the last staged member, after Provider enumeration.
  const staged = '/' + recoveryDigest(JSON.stringify([middle, 'updates.jsonl']))
  fault.beforeOpen = path => {
    if (!path.endsWith(staged)) return
    fault.beforeOpen = undefined
    writeFileSync(join(root, middle, 'late-member'), 'late', { mode: 0o600 })
  }
  const directory = await mkdtemp(join(root, 'capture-'))
  const parse = vi.spyOn(JSON, 'parse')
  try {
    const { members, gaps } = await native.capture(directory)
    expect(gaps).toEqual([{ sourceId: 'provider.native', memberId: middle, code: 'RECOVERY_NATIVE_COHORT_CHANGED' }])
    expect(members.map(member => member.id).sort()).toEqual([...earlier, ...ids(sessions[2]!)].sort())
    expect(parse.mock.calls.filter(([value]) => earlier.has(value))).toHaveLength(0)
  } finally { parse.mockRestore() }
})

async function coverageFixture() {
  const { root, store, client, owner, open, note, addSession } = await nativeCoverageFixture()
  const capture = async () => {
    // Old v1 writers sort equal dates by ID. Keep these fixture cuts physically ordered.
    await new Promise(resolve => setTimeout(resolve, 2))
    return owner.capture()
  }
  const first = await addSession('first')
  await writeFile(note, 'original complete note', { mode: 0o600 })
  const complete = await capture()
  expect(complete.gaps).toEqual([])
  await rename(first.directory, first.directory + '-absent')
  await writeFile(note, 'pinned original note', { mode: 0o600 })
  const pinned = await capture()
  await unlink(note)
  const pin = { generationId: pinned.generationId, manifestHash: pinned.manifestHash, operationId: 'restore-pinned-original',
    selectors: [{ sourceId: 'original-notes', memberId: 'original' }] }
  await expect(owner.restorePreflight(pin)).resolves.toMatchObject({ operationId: pin.operationId, state: 'prepared' })
  const second = await addSession('second')
  const original = await capture(), originalManifest = (await owner.readManifest(original.generationId)).manifest
  expect(original.gaps).toContainEqual(expect.objectContaining({ sourceId: 'provider.native', memberId: 'first' }))
  const database = originalManifest.sources.find(source => source.id === 'core.sessions')!.members.find(member => member.id === 'database')!
  const cohort = originalManifest.sources.find(source => source.id === 'provider.native')!
  expect(cohort.members.map(member => JSON.parse(member.id)[1]).sort()).toEqual(['chat_history.jsonl.gz', 'summary.json', 'updates.jsonl'])
  await rename(second.directory, second.directory + '-absent')
  let current: AgentMuxStoredAgentSession = first.session
  for (let index = 0; index < 3; index++) {
    const next = { ...current, updatedAt: current.updatedAt + 1 }
    await store.compareAndSwap(current, next)
    current = next
    await capture()
  }
  return { root, store, client, owner, open, note, complete, pinned, pin, second, original, database, cohort }
}

it('keeps the same Provider cohort through a projected v1 point, releases its unrelated SQLite, and restores a pinned original', async () => {
  const f = await coverageFixture()
  const plan = await f.owner.retentionPreview({ ordinaryGenerations: 2 })
  expect(plan.removeGenerations).toContainEqual(expect.objectContaining({ generationId: f.original.generationId }))
  expect(plan.extraRetainedGenerations).toContainEqual(expect.objectContaining({ generationId: f.complete.generationId,
    reasons: expect.arrayContaining(['latest-complete', 'source-coverage']) }))
  expect(plan.extraRetainedGenerations).toContainEqual(expect.objectContaining({ generationId: f.pinned.generationId,
    reasons: expect.arrayContaining(['restore-operation']) }))
  expect(plan.extraRetainedGenerations).toContainEqual(expect.objectContaining({
    generationId: deriveObjectId('storage-recovery-provider-coverage', f.original.manifestHash), proposed: true, reasons: ['member-coverage'],
    sources: [{ sourceId: 'provider.native', latestComplete: false, memberCount: 3 }] }))
  expect(plan.reclaimableBytes).toBeGreaterThanOrEqual(f.database.bytes)
  expect((await f.owner.inspect(f.original.generationId)).manifestHash).toBe(f.original.manifestHash)
  const result = await f.owner.retentionApply({ ordinaryGenerations: 2, planHash: plan.planHash })
  expect(result.reclaimedBytes).toBe(plan.reclaimableBytes)
  await expect(lstat(f.owner.blobPath(f.database.sha256))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(f.owner.inspect(f.original.generationId)).rejects.toMatchObject({ code: 'ENOENT' })
  await f.owner.dispose()
  const cold = f.open(), socket = join(f.root, 'cold.sock')
  const server = new AgentMuxControlServer({ socketPath: socket, storageRecovery: cold })
  await server.start(); cleanups.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socket } })
  cleanups.push(() => rpc.dispose())
  const listed = (await rpc.call('storage.backup.list', {})).generations
  const projected = listed.find(generation => generation.gaps.some(gap => gap.code === 'RECOVERY_RETAINED_PARTIAL_COVERAGE'))!
  expect(projected).toBeDefined()
  expect(listed[0]!.generationId).not.toBe(projected.generationId)
  const inspection = (await rpc.call('storage.backup.inspect', { generationId: projected.generationId })).generation
  expect(inspection.verification).toBe('members')
  expect(inspection.gaps).toEqual(expect.arrayContaining(f.original.gaps))
  const { manifest } = await cold.readManifest(projected.generationId)
  expect(manifest.retainedProviderCoverage).toEqual({ generationId: f.original.generationId, manifestHash: f.original.manifestHash })
  expect(manifest.sources).toEqual([f.cohort])
  expect((await cold.inspect(f.complete.generationId)).gaps).toEqual([])
  const unavailable = (await rpc.call('storage.restore.preflight', { operationId: 'provider-owner-unavailable', generationId: inspection.generationId,
    manifestHash: inspection.manifestHash, selectors: f.cohort.members.map(member => ({ sourceId: f.cohort.id, memberId: member.id })) })).operation
  expect(unavailable.state).toBe('unavailable')
  expect(unavailable.items.every(item => item.code === 'RECOVERY_ORIGINAL_OWNER_UNAVAILABLE')).toBe(true)
  const restored = await runStorageSourceCli(f.root, socket, ['storage', 'restore', 'apply', '--operation', f.pin.operationId])
  expect(restored.code, restored.stderr).toBe(0)
  expect(JSON.parse(restored.stdout).result.operation).toMatchObject({ state: 'complete', manifestHash: f.pinned.manifestHash })
  expect(await readFile(f.note, 'utf8')).toBe('pinned original note')
  // The original Provider's real reader checks the fixture material after reconstruction.
  await mkdir(f.second.directory, { mode: 0o700 })
  for (const member of f.cohort.members) await copyFile(cold.blobPath(member.sha256), member.target)
  const page = await f.client.sessionHistoryPage(f.second.session.agentSessionId)
  expect(page.source.nativeSessionId).toBe(f.second.nativeSessionId)
  expect(JSON.stringify(page.items)).toContain('original input')
  expect(JSON.stringify(page.items)).toContain('original result')
}, 30_000)

it('keeps the full cut and stale confirmation when the original Session binding cannot be read', async () => {
  const f = await coverageFixture()
  const optimistic = await f.owner.retentionPreview({ ordinaryGenerations: 2 })
  expect(optimistic.removeGenerations).toContainEqual(expect.objectContaining({ generationId: f.original.generationId }))
  const absent = f.store.path + '-absent'
  await rename(f.store.path, absent)
  try {
    await expect(f.owner.retentionApply({ ordinaryGenerations: 2, planHash: optimistic.planHash })).rejects.toMatchObject({ code: 'RECOVERY_RETENTION_PLAN_STALE' })
    const confirmed = await f.owner.retentionPreview({ ordinaryGenerations: 2 })
    expect(confirmed.extraRetainedGenerations).toContainEqual(expect.objectContaining({ generationId: f.original.generationId }))
    await f.owner.retentionApply({ ordinaryGenerations: 2, planHash: confirmed.planHash })
    await expect(lstat(f.store.path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await lstat(f.owner.blobPath(f.database.sha256))).toMatchObject({ size: f.database.bytes })
    expect((await f.owner.inspect(f.original.generationId)).manifestHash).toBe(f.original.manifestHash)
  } finally { await rename(absent, f.store.path) }
})

it('keeps a visible unconfirmed supplement and the original until the same publication can be confirmed', async () => {
  const f = await coverageFixture()
  const plan = await f.owner.retentionPreview({ ordinaryGenerations: 2 })
  const supplemental = deriveObjectId('storage-recovery-provider-coverage', f.original.manifestHash)
  fault.directory = join(f.owner.directory, 'generations')
  fault.supplemental = join(fault.directory, supplemental + '.json')
  await expect(f.owner.retentionApply(plan)).rejects.toMatchObject({ code: 'RECOVERY_RETENTION_UNCONFIRMED' })
  const visible = await f.owner.inspect(supplemental)
  const cold = f.open()
  await expect(cold.retentionApply(await cold.retentionPreview({ ordinaryGenerations: 2 }))).rejects.toMatchObject({ code: 'RECOVERY_RETENTION_UNCONFIRMED' })
  await expect(cold.inspect(f.original.generationId)).resolves.toMatchObject({ manifestHash: f.original.manifestHash })
  expect(await lstat(f.owner.blobPath(f.database.sha256))).toMatchObject({ size: f.database.bytes })
  fault.directory = ''
  await expect(cold.retentionApply(await cold.retentionPreview({ ordinaryGenerations: 2 }))).resolves.toMatchObject({ removedGenerationIds: expect.arrayContaining([f.original.generationId]) })
  expect((await cold.inspect(supplemental)).manifestHash).toBe(visible.manifestHash)
  await expect(lstat(f.owner.blobPath(f.database.sha256))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('reports omitted original sources as gaps during real data-only maintenance and retains their recovery evidence', async () => {
  const f = await coverageFixture()
  await f.owner.retentionApply(await f.owner.retentionPreview({ ordinaryGenerations: 2 }))
  const projected = (await f.owner.list()).find(generation => generation.gaps.some(gap => gap.code === 'RECOVERY_RETAINED_PARTIAL_COVERAGE'))!
  expect(projected).toBeDefined()
  await f.owner.dispose()
  const socketPath = join(f.root, 'maintenance.sock')
  const maintenance = await startAgentMuxStorageRecovery({ stateDirectory: f.root, storePath: f.store.path, socketPath })
  cleanups.push(() => maintenance.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
  cleanups.push(() => rpc.dispose())
  const observation = (await rpc.call('storage.backup.create', {})).generation
  for (const sourceId of ['provider.native', 'original-notes'])
    expect(observation.gaps).toContainEqual({ sourceId, code: 'RECOVERY_SOURCE_UNAVAILABLE' })
  expect(observation.gaps).not.toContainEqual(expect.objectContaining({ sourceId: 'recovery.coverage' }))
  expect((await maintenance.recovery.inspect(f.complete.generationId)).manifestHash).toBe(f.complete.manifestHash)
  const stored = await maintenance.recovery.readManifest(projected.generationId)
  expect(stored.hash).toBe(projected.manifestHash)
  expect(stored.manifest.sources).toEqual([f.cohort])
})

it.each([false, true])('narrows a published supplement after one Session returns, unless pinned by restore (pinned = %s)', async pinned => {
  const f = await nativeCoverageFixture()
  const first = await f.addSession('first')
  const complete = await f.owner.capture()
  expect(complete.gaps).toEqual([])
  await rename(first.directory, first.directory + '-absent')
  const wanted = await f.addSession('wanted'), peer = await f.addSession('peer')
  const original = await f.owner.capture()
  await rename(wanted.directory, wanted.directory + '-absent')
  await rename(peer.directory, peer.directory + '-absent')
  await f.owner.capture()
  const policy = { ordinaryGenerations: 1 }
  await f.owner.retentionApply(await f.owner.retentionPreview(policy))
  const parent = await f.owner.inspect(deriveObjectId('storage-recovery-provider-coverage', original.manifestHash))
  const source = (await f.owner.readManifest(parent.generationId)).manifest.sources[0]!
  const remaining = source.members.filter(member => member.target.startsWith(wanted.directory + '/'))
  const superseded = source.members.find(member => member.target === join(peer.directory, 'updates.jsonl'))!
  expect(source.members).toHaveLength(6)
  expect(remaining).toHaveLength(3)
  expect((await f.owner.retentionPreview(policy)).removeGenerations).toEqual([])
  if (pinned) {
    const operation = await f.owner.restorePreflight({ operationId: 'pin-peer', generationId: parent.generationId, manifestHash: parent.manifestHash,
      selectors: [{ sourceId: source.id, memberId: superseded.id }] })
    expect(operation.state).toBe('unavailable')
  }

  await rename(peer.directory + '-absent', peer.directory)
  await appendFile(superseded.target, JSON.stringify(grokUser(peer.nativeSessionId, 'new message', 'prompt-2')) + '\n')
  const childId = deriveObjectId('storage-recovery-provider-coverage', parent.manifestHash)
  fault.directory = join(f.owner.directory, 'generations')
  fault.supplemental = join(fault.directory, childId + '.json')
  const latest = await f.owner.capture()
  await f.owner.dispose()
  const cold = f.open()
  await expect(cold.inspect(parent.generationId)).resolves.toMatchObject({ manifestHash: parent.manifestHash })
  if (pinned) {
    expect((await cold.retentionPreview(policy)).extraRetainedGenerations).toContainEqual(expect.objectContaining({
      generationId: parent.generationId, reasons: expect.arrayContaining(['restore-operation']) }))
    await expect(cold.inspect(childId)).rejects.toMatchObject({ code: 'ENOENT' })
    return
  }
  expect((await cold.list()).map(point => point.generationId)).toContain(childId)
  const { manifest, hash } = await cold.readManifest(childId, true)
  expect(manifest.gaps).toEqual(parent.gaps)
  expect(manifest.sources).toEqual([{ ...source, members: remaining, bindingDigests: { wanted: source.bindingDigests!.wanted } }])
  expect(manifest.retainedProviderCoverage).toEqual({ generationId: parent.generationId, manifestHash: parent.manifestHash })
  // The directory can return either ID first after the lost acknowledgement.
  const newest = await cold.readManifest(latest.generationId), before = await cold.readManifest(parent.generationId)
  const confirm = vi.fn(async () => true)
  for (const pair of [[before, { manifest, hash }], [{ manifest, hash }, before]]) {
    const retained = new Set([latest.generationId])
    const retry = await planRecoveryCoverage([newest, ...pair], retained, confirm)
    expect(retry.publications).toEqual([manifest])
    expect([...retained]).toEqual([latest.generationId, childId])
  }
  expect(confirm).not.toHaveBeenCalled()
  await expect(cold.retentionApply(await cold.retentionPreview(policy))).rejects.toMatchObject({ code: 'RECOVERY_RETENTION_UNCONFIRMED' })
  await expect(cold.inspect(parent.generationId)).resolves.toMatchObject({ manifestHash: parent.manifestHash })
  fault.directory = ''
  const socketPath = join(f.root, 'supplement.sock'), server = new AgentMuxControlServer({ socketPath, storageRecovery: cold })
  await server.start(); cleanups.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
  cleanups.push(() => rpc.dispose())
  const { plan } = await rpc.call('storage.retention.preview', policy)
  expect(plan.reclaimableBytes).toBeGreaterThanOrEqual(superseded.bytes)
  const { receipt } = await rpc.call('storage.retention.apply', { ...policy, planHash: plan.planHash })
  expect(receipt.removedGenerationIds).toContain(parent.generationId)
  await expect(lstat(cold.blobPath(superseded.sha256))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(cold.inspect(childId)).resolves.toMatchObject({ manifestHash: hash, memberCount: 3 })
  await expect(cold.inspect(complete.generationId)).resolves.toMatchObject({ manifestHash: complete.manifestHash })
  expect((await cold.retentionPreview(policy)).removeGenerations).toEqual([])
})

it.runIf(process.platform === 'darwin').each(['grok', 'claude'] as const)('shares one private %s history through automatic native capture', async provider => {
  const { jsonl, nativeHistoryFixture } = await import('./fixtures/native-history-session.js')
  const { root, owner, open: reopen, native, note, store, addSession } = await nativeCoverageFixture()
  const active = await addSession('active'), stream = join(active.directory, 'updates.jsonl')
  const histories: { target: string; agentSessionId: string; nativeSessionId: string }[] = []
  if (provider === 'grok') {
    for (const agentSessionId of ['saved', 'peer']) {
      const { directory, nativeSessionId } = await addSession(agentSessionId)
      const target = join(directory, 'updates.jsonl')
      const padding = grokUpdate(nativeSessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'x'.repeat(4096) } })
      await writeFile(target, jsonl([padding]).repeat(256) + await readFile(target, 'utf8'))
      histories.push({ target, agentSessionId, nativeSessionId })
    }
  } else {
    vi.stubEnv('TMPDIR', root)
    const single = await nativeHistoryFixture(provider, cwd => jsonl(Array.from({ length: 257 }, (_, index) => ({
      type: 'user', uuid: `row-${index}`, sessionId: 'native-main', isSidechain: false, cwd,
      message: { role: 'user', content: index === 256 ? 'original result' : 'x'.repeat(4096) }
    }))), { relativePath: 'projects/project/native-main.jsonl' })
    cleanups.push(single.close)
    vi.stubEnv('CLAUDE_CONFIG_DIR', single.root)
    await store.compareAndSwap(null, single.session)
    histories.push({ target: single.path, agentSessionId: single.session.agentSessionId, nativeSessionId: 'native-main' })
  }
  const members = async (id: string) => (await owner.readManifest(id)).manifest.sources.find(source => source.id === native.id)!.members
  owner.start({ automatic: true })
  const first = await owner.capture()
  expect(first.gaps).toEqual([])
  const initial = await members(first.generationId)
  expect(initial).toHaveLength(provider === 'grok' ? 9 : 4)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  cleanups.push(async () => { vi.useRealTimers() })
  const opened = new Set<string>()
  fault.beforeOpen = path => { opened.add(path) }
  const automatic = async (source: string) => {
    opened.clear()
    owner.changed(source)
    vi.advanceTimersByTime(30_000)
    expect(owner.status().state).toBe('capturing')
    const point = await owner.capture({ changedOnly: true })
    expect(point.gaps).toEqual([])
    expect(owner.status().issue).toBeNull()
    return point
  }
  await writeFile(note, 'unrelated change')
  expect((await automatic('original-notes')).generationId).not.toBe(first.generationId)
  expect(initial.filter(item => opened.has(item.target))).toEqual([])

  const offsets = [0n, 512n * 1024n, 1024n * 1024n]
  const replace = async (path: string) => {
    await writeFile(path + '.private', await readFile(path), { flag: 'wx', mode: 0o600 })
    await rename(path + '.private', path)
  }
  const objects = await Promise.all(histories.map(async history => {
    const member = initial.find(item => item.target === history.target)!, path = owner.blobPath(member.sha256)
    await replace(path)
    if (provider === 'claude') await replace(history.target)
    const original = await deviceOffsets(history.target, offsets)
    expect(await deviceOffsets(path, offsets)).not.toEqual(original)
    return { ...history, member, path, original, before: await objectStorage(path) }
  }))
  await appendFile(stream, jsonl([grokUser(active.nativeSessionId, 'later input', 'prompt-2')]))
  const next = await automatic(native.id), current = await members(next.generationId)
  fault.beforeOpen = undefined
  expect(current.find(item => item.target === stream)?.sha256).toBe(recoveryDigest(await readFile(stream)))
  let shared = 0
  for (const { target, path, original, member, before } of objects) {
    const captured = current.find(item => item.id === member.id)!
    expect(captured).toMatchObject({ target, sha256: member.sha256, revision: await recoveryFileRevision(target) })
    expect(opened.has(target)).toBe(true)
    const staged = '/' + recoveryDigest(member.id)
    expect([...opened].some(file => file.endsWith(staged))).toBe(provider === 'claude')
    const after = await objectStorage(path)
    if (after.ino === before.ino) { expect(after).toEqual(before); continue }
    shared++
    expect(after.ino).not.toBe((await objectStorage(target)).ino)
    expect(fileFlags(path)).not.toContain('compressed')
    expect(await deviceOffsets(target, offsets)).toEqual(original)
    expect(await deviceOffsets(path, offsets)).toEqual(original)
  }
  expect(shared).toBe(1)
  await owner.dispose()
  for (const { target } of objects) await writeFile(target, 'live replacement')
  const cold = reopen()
  const client = new AgentMuxClient({ store: new AgentMuxFileAgentSessionStore(store.path), controlSocketPath: join(root, 'cold.sock') })
  cleanups.push(() => client.dispose())
  for (const point of [first, next]) expect((await cold.inspect(point.generationId)).manifestHash).toBe(point.manifestHash)
  for (const { target, path, agentSessionId, nativeSessionId } of objects) {
    await unlink(target)
    await copyFile(path, target)
    const page = await client.sessionHistoryPage(agentSessionId)
    expect(page.source.nativeSessionId).toBe(nativeSessionId)
    expect(JSON.stringify(page.items)).toContain('original result')
  }
})
