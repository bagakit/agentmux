import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { AgentMuxError } from './errors.js'
import { maxFrameBytes } from './captured-body.js'
import { MAX_STORED_TEXT_BYTES } from './prompt-submission-record.js'
import { AgentMuxFileAgentSessionStore } from './agent-session-store.js'
import { sessionDatabaseFile } from './agent-session-database.js'
import { archiveSessionSource, type archiveSource, type ArchiveRecord } from './session-archive-source.js'
import { writeNewCliFile } from './cli-atomic-file.js'
import { syncDatabasePath } from './sqlite-commit-confirmation.js'

// Independently seekable Zstd blocks, followed by a UTF-8 index, its SHA-256
// and its byte length. Only the index and requested blocks are needed to read a page.
const format = 'agentmux.session-history.v1'
// Decoder allocation bound, also enforced before publishing. A single receipt
// may include the prompt, user text, system context and native locator, each
// expanding up to sixfold when serialized to JSON, plus receipt metadata.
const maxPartBytes = 32 * MAX_STORED_TEXT_BYTES
const recordsPerBlock = 64
type Block = { offset: number; bytes: number; rawBytes: number; through: number; sha256: string }
type Index = {
  format: typeof format; scope: 'history-only'; session: ReturnType<typeof archiveSource>['metadata']
  records: number; gaps: number; blocks: Block[]
}
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
function invalid(): never {
  throw new AgentMuxError('The selected archive or page is incomplete or invalid. Keep the original history and check the file.', 'STORAGE_RECOVERY_INVALID')
}
function absolute(path: string) {
  if (!isAbsolute(path)) throw new AgentMuxError('Use absolute local paths for Session history.', 'INVALID_CLI_ARGUMENT')
}

async function privateFile(path: string) {
  const file = await lstat(path, { bigint: true })
  if (!file.isFile() || Number(file.uid) !== process.getuid?.() || file.mode & 0o077n)
    throw new AgentMuxError('Select a private file owned by the original local user.', 'CONTROL_PERMISSION_DENIED')
  return file
}

export async function openPrivateFile(path: string) {
  const original = await privateFile(path)
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const current = await handle.stat({ bigint: true })
    if (current.ino !== original.ino || current.dev !== original.dev || current.ctimeNs !== original.ctimeNs) invalid()
    return handle
  } catch (error) { await handle.close(); throw error }
}

async function originalDatabase(path: string) {
  // A read-only SQLite connection can still create WAL sidecars. Inspect
  // the original rollback format before opening a connection in this CLI.
  const physical = await sessionDatabaseFile(path)
  const source = await openPrivateFile(physical)
  try {
    const before = await source.stat({ bigint: true })
    if ((await readBytes(source, 18, 2)).readUInt16BE() !== 0x0101)
      throw new AgentMuxError('Select the original rollback-journal Session database.', 'AGENT_SESSION_STORE_UNAVAILABLE')
    for (const suffix of ['.sqlite-identity', '.sqlite-identity.original']) {
      const marker = await privateFile(path + suffix).catch(error => { if (error.code !== 'ENOENT') throw error })
      if (marker && marker.size > 256n) invalid()
    }
    return before
  } finally { await source.close() }
}

export async function createSessionArchive(directory: string, id: string, output: string) {
  absolute(directory)
  absolute(output)
  const root = await realpath(directory), parent = await realpath(dirname(output))
  const outside = relative(root, parent)
  if (outside !== '..' && !outside.startsWith('..' + sep))
    throw new AgentMuxError('Choose a new archive file outside the original state directory.', 'INVALID_CLI_ARGUMENT')
  const destination = join(parent, basename(output))
  const existing = await lstat(destination).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (existing) throw new AgentMuxError('The archive destination already exists. Keep it and choose a new file.', 'EEXIST')
  const logical = join(root, 'agent-sessions.json')
  const before = await originalDatabase(logical)
  const source = await new AgentMuxFileAgentSessionStore(logical)[archiveSessionSource](id)
  try {
    const index: Index = { format, scope: 'history-only', session: source.metadata, records: 0, gaps: source.metadata.gaps.length, blocks: [] }
    const hash = createHash('sha256')
    let indexSha256: string
    const receipt = await writeNewCliFile(destination, async write => {
      let offset = 0
      const send = async (bytes: Buffer) => { hash.update(bytes); await write(bytes); offset += bytes.length }
      let batch: string[] = [], bytes = 0
      const flush = async () => {
        if (!batch.length) return
        const raw = Buffer.from('[' + batch.join(',') + ']')
        if (raw.length > maxPartBytes) invalid()
        const frame = zstdCompressSync(raw)
        if (frame.length > maxPartBytes) invalid()
        if (!zstdDecompressSync(frame, { maxOutputLength: raw.length }).equals(raw)) invalid()
        index.blocks.push({ offset, bytes: frame.length, rawBytes: raw.length, through: index.records, sha256: digest(frame) })
        await send(frame)
        batch = []
        bytes = 0
      }
      for (const record of source.records) {
        if (record.kind === 'gap' || record.gap) index.gaps++
        const json = JSON.stringify({ ordinal: ++index.records, ...record })
        batch.push(json)
        bytes += Buffer.byteLength(json)
        // A larger individual input remains whole and readable.
        if (batch.length >= recordsPerBlock || bytes >= maxFrameBytes) await flush()
      }
      await flush()
      const after = await privateFile(await sessionDatabaseFile(logical))
      if (!source.unchanged() || before.dev !== after.dev || before.ino !== after.ino)
        throw new AgentMuxError('The original Session database changed during export. Retry this archive from the same source.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
      const body = Buffer.from(JSON.stringify(index))
      if (body.length > maxPartBytes) invalid()
      const footer = Buffer.alloc(40)
      indexSha256 = digest(body)
      footer.write(indexSha256, 'hex')
      footer.writeBigUInt64LE(BigInt(body.length), 32)
      await send(body)
      await send(footer)
    })
    await syncDatabasePath(parent)
    const sha256 = hash.digest('hex')
    const published = await openPrivateFile(destination)
    try {
      const check = createHash('sha256')
      for await (const chunk of published.createReadStream({ autoClose: false })) check.update(chunk)
      if (check.digest('hex') !== sha256) invalid()
    } finally { await published.close() }
    const { blocks, ...summary } = index
    return { ...summary, ...receipt, sha256, indexSha256: indexSha256! }
  } finally { source.close() }
}

async function readBytes(file: FileHandle, offset: number, size: number): Promise<Buffer> {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size <= 0 || size > maxPartBytes) invalid()
  const result = Buffer.allocUnsafe(size)
  for (let at = 0; at < size;) {
    const { bytesRead } = await file.read(result, at, size - at, offset + at)
    if (!bytesRead) invalid()
    at += bytesRead
  }
  return result
}

export async function readSessionArchive(path: string, after = 0, limit = 50, expectedIndex?: string) {
  absolute(path)
  if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200)
    throw new AgentMuxError('Use a nonnegative archive position and a page limit of 1 to 200.', 'INVALID_CLI_ARGUMENT')
  const file = await openPrivateFile(path)
  try {
    const end = (await file.stat()).size - 40
    const footer = await readBytes(file, end, 40)
    const length = Number(footer.readBigUInt64LE(32))
    const bytes = await readBytes(file, end - length, length)
    const indexSha256 = digest(bytes)
    if (indexSha256 !== footer.subarray(0, 32).toString('hex')) invalid()
    if (expectedIndex !== undefined && expectedIndex !== indexSha256)
      throw new AgentMuxError('The selected archive differs from the original index. Check the file before continuing.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
    const { blocks, ...summary } = JSON.parse(bytes.toString('utf8')) as Index
    if (summary.format !== format || summary.scope !== 'history-only' || !summary.session?.agentSessionId ||
        !Array.isArray(blocks) || !Number.isSafeInteger(summary.gaps) || summary.gaps < 0 ||
        !Number.isSafeInteger(summary.records) || after > summary.records) invalid()
    const items: ArchiveRecord[] = []
    let previous = 0, offset = 0, decodedBytes = 0
    for (const block of blocks) {
      if (!block || block.offset !== offset || !Number.isSafeInteger(block.bytes) || block.bytes <= 0 || block.bytes > maxPartBytes ||
          !Number.isSafeInteger(block.rawBytes) || block.rawBytes <= 0 || block.rawBytes > maxPartBytes ||
          typeof block.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(block.sha256) || block.through - previous > recordsPerBlock ||
          !Number.isSafeInteger(block.through) || block.through <= previous || block.through > summary.records ||
          (offset += block.bytes) > end - length) invalid()
      // A page of unusually large prompts can stop before its row limit.
      // Once the byte limit is reached, never skip ahead to a smaller block.
      if (block.through > after && items.length < limit && (decodedBytes += block.rawBytes) <= maxPartBytes) {
        const frame = await readBytes(file, block.offset, block.bytes)
        if (digest(frame) !== block.sha256) invalid()
        const raw = zstdDecompressSync(frame, { maxOutputLength: block.rawBytes })
        if (raw.length !== block.rawBytes) invalid()
        const records = JSON.parse(raw.toString('utf8')) as ArchiveRecord[]
        if (!Array.isArray(records) || records.length !== block.through - previous) invalid()
        for (const [i, item] of records.entries()) {
          const ordinal = previous + i + 1
          if (item.ordinal !== ordinal || !['input', 'event', 'gap'].includes(item.kind)) invalid()
          if (ordinal > after && items.length < limit) items.push(item)
        }
      }
      previous = block.through
    }
    if (previous !== summary.records || offset !== end - length) invalid()
    const last = after + items.length
    return { ...summary, indexSha256, items, nextAfter: last < summary.records ? last : null }
  } finally { await file.close() }
}
