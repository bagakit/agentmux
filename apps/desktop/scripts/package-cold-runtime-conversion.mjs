import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, cp, lstat, mkdir, mkdtemp, open, readdir, readlink, realpath, rename, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { probeSocketLiveness } from '../../../packages/core/src/socket-liveness.ts'

const requireNative = createRequire(typeof AGENTMUX_PACKAGED_INSTALLER === 'undefined'
  ? new URL('../../../packages/core/package.json', import.meta.url) : import.meta.resolve('@agentmux/core'))
const STATE_LOCK = 'state.lock'
const RENAME_SWAP = 0x00000002 // macOS <sys/stdio.h>
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const byteOffset = value => Number.isSafeInteger(value) && value >= 0

function sameFile(left, right) { return left.dev === right.dev && left.ino === right.ino }

async function lease(directory) {
  const root = await lstat(directory, { bigint: true })
  assert(root.isDirectory() && root.uid === BigInt(process.getuid()) && await realpath(directory) === directory,
    'A cold conversion requires an original, locally owned state directory.')
  const file = await open(join(directory, STATE_LOCK), constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const lock = await file.stat({ bigint: true })
    assert(lock.isFile() && lock.uid === root.uid, 'The original state lock file is unavailable.')
    assert(requireNative('fs-native-extensions').tryLock(file.fd),
      'A state directory still has a Native writer. The cold conversion was not installed.')
    return { root, lock, file }
  } catch (error) {
    await file.close()
    throw error
  }
}

async function confirmLease(directory, owner) {
  assert(sameFile(await lstat(directory, { bigint: true }), owner.root) &&
    sameFile(await lstat(join(directory, STATE_LOCK), { bigint: true }), owner.lock),
  'A state directory or its Native lock changed during cold installation.')
}

async function seal(directory, nativeOnly = false) {
  const hash = createHash('sha256')
  async function visit(parent, prefix) {
    const entries = await readdir(parent, { withFileTypes: true })
    entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
    for (const entry of entries) {
      const path = join(parent, entry.name), name = prefix + entry.name
      if (nativeOnly && name === 'hooks') continue // Core-owned, never opened or moved by a same-schema restart.
      if (entry.isDirectory()) {
        hash.update(JSON.stringify(['directory', name]))
        await visit(path, name + '/')
      } else if (entry.isSymbolicLink() && prefix.startsWith('hooks/hook-runtime/interpreters/')) {
        // Managed macOS frameworks contain relative links. Seal only their
        // literal values, never resolve or traverse them while verifying Native.
        const target = await readlink(path)
        assert(!target.startsWith('/') && !target.split('/').includes('..'), 'Unexpected managed framework link.')
        hash.update(JSON.stringify(['link', name, target]))
      } else {
        assert(entry.isFile(), 'The sealed Runtime contains an unsupported filesystem entry.')
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
        try {
          assert((await file.stat()).isFile(), 'A sealed Runtime file changed during verification.')
          const content = createHash('sha256')
          for await (const bytes of file.createReadStream({ autoClose: false })) content.update(bytes)
          hash.update(JSON.stringify(['file', name, content.digest('hex')]))
        } finally { await file.close() }
      }
    }
  }
  await visit(directory, '')
  return hash.digest('hex')
}

/** A review producer uses the same seal only after the Native writer has exited. */
export async function sealColdRuntimeDirectory(directory) {
  const path = await realpath(directory)
  const owner = await lease(path)
  try {
    const result = await seal(path)
    await confirmLease(path, owner)
    return result
  } finally { await owner.file.close() }
}

/** Detach the exact uninstalled copy while the Native exchange lock still holds. */
export async function discardColdRuntimeCopy(directory, expectedSeal) {
  const owner = await lease(directory)
  let detached
  try {
    assert(await seal(directory) === expectedSeal,
      'The cancelled conversion differs from the prepared copy and has been retained.')
    detached = await mkdtemp(join(dirname(directory), '.repair-discard-'))
    await confirmLease(directory, owner)
    await rename(directory, join(detached, 'state'))
  } finally {
    try { await owner.file.close() }
    finally {
      if (detached) await rm(detached, { recursive: true })
    }
  }
}

function coldDatabaseMetadata(database) {
  const db = new DatabaseSync(database, { readOnly: true })
  try {
    const { user_version: schema } = db.prepare('PRAGMA user_version').get()
    const metadata = db.prepare('SELECT schema_version, runtime_id FROM runtime_meta WHERE singleton = 1').get()
    assert(Number.isSafeInteger(schema) && schema > 0 && metadata?.schema_version === schema &&
      typeof metadata.runtime_id === 'string' && metadata.runtime_id, 'The original Native state identity is unavailable.')
    return { schema, runtimeId: metadata.runtime_id }
  } finally { db.close() }
}

/** Read the Native database's versioned metadata without letting SQLite create
 *  shared-memory files or checkpoint the original database. */
export async function readColdRuntimeState(directory) {
  const source = await realpath(directory)
  const owner = await lease(source)
  let temporary
  try {
    const databaseName = 'state.sqlite3'
    const database = join(source, databaseName), wal = database + '-wal'
    const ownerFile = async (path, optional = false) => {
      const entry = await lstat(path).catch(error => {
        if (optional && error.code === 'ENOENT') return null
        throw error
      })
      if (entry) assert(entry.isFile() && BigInt(entry.uid) === owner.root.uid, 'The original Runtime database files are unavailable.')
      return entry
    }
    await ownerFile(database)
    const walEntry = await ownerFile(wal, true)
    if (!walEntry?.size) {
      // Immutable mode reads only the checkpointed database and creates no SQLite sidecars.
      const uri = pathToFileURL(database)
      uri.searchParams.set('immutable', '1')
      const metadata = coldDatabaseMetadata(uri.href)
      await confirmLease(source, owner)
      return { directory: source, ...metadata }
    }
    temporary = await mkdtemp(join(tmpdir(), 'amxdb-'))
    await copyFile(database, join(temporary, databaseName), constants.COPYFILE_FICLONE)
    await copyFile(wal, join(temporary, databaseName + '-wal'), constants.COPYFILE_FICLONE)
    const metadata = coldDatabaseMetadata(join(temporary, databaseName))
    await confirmLease(source, owner)
    return { directory: source, ...metadata }
  } finally {
    await owner.file.close()
    if (temporary) await rm(temporary, { recursive: true })
  }
}

async function copySealedStore(source, copy, owner, expectedSeal) {
  await mkdir(copy, { mode: 0o700 })
  await cp(source, copy, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
  assert(await seal(copy) === expectedSeal, 'A Runtime state directory does not match its verified cold conversion seal.')
  await confirmLease(source, owner)
}

/** Seal the exact source and create a private copy for the old daemon's recovery checks. */
export async function copyColdRuntimeState(directory, copy) {
  const source = await realpath(directory)
  const owner = await lease(source)
  try {
    const digest = await seal(source)
    await copySealedStore(source, copy, owner, digest)
    return digest
  } finally { await owner.file.close() }
}

function validateReview(review, old, candidate) {
  assert(old && old.socketPath === candidate.socketPath && old.stateDirectory === candidate.stateDirectory,
    'A cold conversion must keep the original configured Runtime address.')
  assert(review?.schema === 'agentmux.cold-runtime-conversion.v1' &&
    (review.source?.verifier === 'ctxmux.convert-state'
      ? review.source.manifestSha256 === undefined && old.manifestSha256 === candidate.manifestSha256
      : review.source?.manifestSha256 === old.manifestSha256 && old.manifestSha256 !== candidate.manifestSha256) &&
    review.target?.manifestSha256 === candidate.manifestSha256 &&
    digest(review.source.stateSha256) && digest(review.target.stateSha256) &&
    typeof review.target.stateDirectory === 'string' && review.target.stateDirectory,
  'The cold conversion review does not match the selected outgoing and incoming Runtime artifacts.')
  const { conversion, runs } = review
  assert(Number.isSafeInteger(conversion?.source_schema) && conversion.source_schema > 0 &&
    Number.isSafeInteger(conversion.destination_schema) && conversion.destination_schema > 0 &&
    conversion.source_schema !== conversion.destination_schema &&
    typeof conversion.runtime_id === 'string' && conversion.runtime_id &&
    Array.isArray(runs) && conversion.runs === runs.length &&
    byteOffset(conversion.retained_bytes) && byteOffset(conversion.terminal_checkpoints),
  'The successful Native conversion receipt and original Run inventory are required.')
  assert(review.source.runtimeId === conversion.runtime_id && review.target.runtimeId === conversion.runtime_id,
    'The outgoing and verified converted directories must name the same original Runtime as the Native receipt.')
  const ids = new Set()
  for (const run of runs) {
    assert(typeof run?.id === 'string' && run.id && !ids.has(run.id) &&
      ['exited', 'interrupted'].includes(run.state) &&
      byteOffset(run.published) && run.committed === run.published,
    'The original Runtime has a missing, active or unsettled Run in the conversion review.')
    ids.add(run.id)
  }
}

export async function prepareColdRuntimeConversion(old, candidate, review, verifyInventory) {
  validateReview(review, old, candidate)
  assert(process.platform === 'darwin', 'The cold Runtime directory exchange requires macOS.')
  assert(await probeSocketLiveness(old.socketPath) === 'dead',
    'An existing or unconfirmed listener prevents a cold Runtime conversion.')
  const source = join(await realpath(dirname(old.stateDirectory)), basename(old.stateDirectory))
  const staged = resolve(review.target.stateDirectory)
  assert(dirname(staged) === dirname(source) && staged !== source,
    'The verified converted state must be a separate sibling of the original Runtime directory.')
  const plan = { kind: 'cold-conversion', old, candidate, runtimeId: review.conversion.runtime_id, review, source, staged, owners: [], swapped: false }
  try {
    plan.owners.push(await lease(source))
    plan.owners.push(await lease(staged))
    assert(!sameFile(plan.owners[0].root, plan.owners[1].root), 'The converted and original state are the same directory.')
    const temporary = await mkdtemp('/private/tmp/amx-cold-check-')
    try {
      const sourceCopy = join(temporary, 'source'), targetCopy = join(temporary, 'target')
      await copySealedStore(source, sourceCopy, plan.owners[0], review.source.stateSha256)
      await copySealedStore(staged, targetCopy, plan.owners[1], review.target.stateSha256)
      const sourceMetadata = coldDatabaseMetadata(join(sourceCopy, 'state.sqlite3'))
      const targetMetadata = coldDatabaseMetadata(join(targetCopy, 'state.sqlite3'))
      assert(sourceMetadata.runtimeId === review.conversion.runtime_id && sourceMetadata.schema === review.conversion.source_schema &&
        targetMetadata.runtimeId === sourceMetadata.runtimeId && targetMetadata.schema === review.conversion.destination_schema,
      'The cold review does not match the original Runtime database identity and schemas.')
      plan.originalRuns = await verifyInventory(sourceCopy, targetCopy, temporary)
    } finally { await rm(temporary, { recursive: true }) }
    const { dev, ino } = plan.owners[1].lock
    plan.targetLock = { device: dev.toString(), inode: ino.toString() }
    return plan
  } catch (error) {
    await releaseColdRuntimeConversion(plan)
    throw error
  }
}

// A rejected exec handoff says nothing about opening a stopped database.
// Keep the canonical directory and its Core-owned hooks in place. The backup
// and each verifier get separate inodes, including their own Native lock.
export async function prepareColdRuntimeRestart(old, candidate, schema, verifyInventory) {
  assert(old.stateDirectory === candidate.stateDirectory && old.socketPath === candidate.socketPath &&
    await probeSocketLiveness(old.socketPath) === 'dead', 'The original Runtime address is still in use or changed.')
  const source = join(await realpath(dirname(old.stateDirectory)), basename(old.stateDirectory))
  const owner = await lease(source)
  const plan = { kind: 'cold-conversion', restart: true, old, candidate, source, owners: [owner], swapped: false,
    targetLock: { device: String(owner.lock.dev), inode: String(owner.lock.ino) } }
  try {
    plan.digest = await seal(source, true)
    plan.staged = await mkdtemp(join(dirname(source), '.ctxmux-backup-'))
    const options = { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE }
    await cp(source, plan.staged, { ...options, filter: path => path !== join(source, 'hooks') })
    assert(await seal(plan.staged) === plan.digest, 'The original Runtime backup differs from the stopped store.')
    const temporary = await mkdtemp('/private/tmp/amx-restart-')
    try {
      const left = join(temporary, 'source'), right = join(temporary, 'target')
      for (const directory of [left, right]) {
        await cp(plan.staged, directory, options)
        assert(await seal(directory) === plan.digest, 'A private restart copy differs from the stopped store.')
      }
      const metadata = coldDatabaseMetadata(join(left, 'state.sqlite3'))
      assert(metadata.schema === schema, 'The stopped Runtime requires a Native schema conversion.')
      plan.runtimeId = metadata.runtimeId
      plan.originalRuns = await verifyInventory(left, right, temporary, metadata.runtimeId)
    } finally { await rm(temporary, { recursive: true, force: true }) }
    await confirmLease(source, owner)
    return plan
  } catch (error) {
    await owner.file.close()
    if (plan.staged) await rm(plan.staged, { recursive: true, force: true })
    throw error
  }
}

/** Swap under both Native locks. The canonical address never names an empty path. */
export async function exchangeColdRuntimeState(plan) {
  assert(await probeSocketLiveness(plan.old.socketPath) === 'dead',
    'A Runtime listener appeared before exchanging the reviewed state directories.')
  const [source, staged] = plan.swapped ? [...plan.owners].reverse() : plan.owners
  await confirmLease(plan.source, source)
  if (plan.restart) {
    assert(await seal(plan.source, true) === plan.digest && await seal(plan.staged) === plan.digest,
      'The stopped Runtime or its backup changed after verification.')
    await confirmLease(plan.source, source)
    return
  }
  await confirmLease(plan.staged, staged)
  // Hooks belong to Core, outside the Native converter's schema. Carry
  // them forward only after the old Host has closed, never overwrite the
  // retained original on rollback or follow framework links into another tree.
  if (!plan.swapped) {
    const hooks = join(plan.source, 'hooks')
    const present = await lstat(hooks).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (present) {
      assert(present.isDirectory(), 'The managed Hook directory changed during conversion.')
      const next = join(plan.staged, 'hooks')
      await mkdir(next, { mode: 0o700 })
      await cp(hooks, next, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
      assert(await probeSocketLiveness(plan.old.socketPath) === 'dead', 'Runtime returned during Hook transfer.')
      await confirmLease(plan.source, source)
      if (plan.restart) {
    assert(await seal(plan.source, true) === plan.digest && await seal(plan.staged) === plan.digest,
      'The stopped Runtime or its backup changed after verification.')
    await confirmLease(plan.source, source)
    return
  }
  await confirmLease(plan.staged, staged)
    }
  }
  const koffi = requireNative('koffi')
  const system = koffi.load('/usr/lib/libSystem.B.dylib')
  try {
    const swap = system.func('int renamex_np(const char *from, const char *to, unsigned int flags)')
    assert(swap(plan.source, plan.staged, RENAME_SWAP) === 0,
      `Could not exchange the two reviewed Runtime state directories (errno ${koffi.errno()}).`)
    plan.swapped = !plan.swapped
  } finally { system.unload() }
  const parent = await open(dirname(plan.source), constants.O_RDONLY)
  try { await parent.sync() } finally { await parent.close() }
}

export async function releaseColdRuntimeConversion(plan) {
  await Promise.all(plan.owners.splice(0).map(owner => owner.file.close()))
}
