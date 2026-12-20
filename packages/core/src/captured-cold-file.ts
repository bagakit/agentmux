import { createHash, randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { canonicalSessionFile } from './agent-session-database.js'
import { AgentMuxError } from './errors.js'

// Old frames always have Zstd magic at offset 4, after their revision CRC.
// A locator holds the segment id, two ranges and an independent integrity tag.
const magic = Buffer.from('AMUXcold')
const zstdMagic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const idEnd = magic.length + 32
const tagStart = idEnd + 16
export const locatorBytes = tagStart + 16
export const segmentLimit = 1024 * 1024
const blockLimit = 128 * 1024

export type ColdSegmentRef = {
  incarnation: string; sessionId: string; epoch: string; sequences: number[]; digest: string; path: string
  intent: string; fileBytes: number
}

export function coldUnavailable(): never {
  throw new AgentMuxError('Cannot confirm the original captured segment. Retain the history and retry with its original files.',
    'AGENT_CONVERSATION_VERSION_UNAVAILABLE')
}

export function isColdFrame(body: Uint8Array): boolean {
  // Either intact half can identify a damaged locator. A genuine old
  // frame can have any CRC, including the first four bytes of this magic.
  if (body[4] === magic[4] && magic.subarray(4).equals(body.subarray(4, 8))) return true
  return body.length === locatorBytes && body[0] === magic[0] && magic.subarray(0, 4).equals(body.subarray(0, 4)) &&
    !zstdMagic.equals(body.subarray(4, 8))
}

function digest(owner: Pick<ColdSegmentRef, 'incarnation' | 'sessionId' | 'epoch' | 'sequences'>, data: Uint8Array) {
  return createHash('sha256').update(JSON.stringify([owner.incarnation, owner.sessionId, owner.epoch, owner.sequences])).update(data).digest('hex')
}

export function coldDirectory(file: string) {
  return (canonicalSessionFile(file) ?? file) + '.cold'
}

export function coldPath(db: DatabaseSync, hash: string, source?: string) {
  const file = source ?? db.location()
  if (!file || !/^[a-f0-9]{64}$/.test(hash)) coldUnavailable()
  return join(coldDirectory(file), hash)
}

function checksum(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest()
}

function tag(locator: Buffer, revision: string, blockHash: Uint8Array, original: Uint8Array) {
  return createHash('sha256').update(locator.subarray(0, tagStart)).update(revision)
    .update(blockHash).update(original).digest().subarray(0, 16)
}

type Frame = { sequence: number; revision: string; original: Buffer }

// Share compression across adjacent original JSON bodies. Packing the
// individually compressed frames misses common text. Never reserialize JSON
// or split one record across blocks.
export function packFrames(db: DatabaseSync, incarnation: string, sessionId: string, epoch: string, frames: Frame[]) {
  const owner = { incarnation, sessionId, epoch, sequences: frames.map(f => f.sequence) }
  // The random prefix also changes the digest path for each registration.
  // If interrupted, even the prefix of a partial write has a private witness.
  const token = randomBytes(32)
  const blocks: Buffer[] = []
  const locators: Buffer[] = []
  const hashes = new Map<number, Buffer>()
  let offset = 0, index = 0
  while (index < frames.length) {
    const start = index
    let length = 0
    while (index < frames.length && length + frames[index]!.original.length <= blockLimit)
      length += frames[index++]!.original.length
    if (index === start) coldUnavailable()
    const members = frames.slice(start, index)
    const original = Buffer.concat(members.map(f => f.original))
    const compressed = zstdCompressSync(original)
    const block = offset ? compressed : Buffer.concat([token, compressed])
    if (offset + block.length > segmentLimit) return
    let at = 0
    for (const member of members) {
      const locator = Buffer.alloc(locatorBytes)
      locator.set(magic)
      locator.writeUInt32LE(offset, idEnd)
      locator.writeUInt32LE(block.length, idEnd + 4)
      locator.writeUInt32LE(at, idEnd + 8)
      locator.writeUInt32LE(member.original.length, idEnd + 12)
      locators.push(locator)
      at += member.original.length
    }
    hashes.set(offset, checksum(block))
    blocks.push(block)
    offset += block.length
  }
  const data = Buffer.concat(blocks)
  const hash = digest(owner, data)
  for (const [i, locator] of locators.entries()) {
    locator.write(hash, magic.length, 'hex')
    const start = locator.readUInt32LE(idEnd)
    locator.set(tag(locator, frames[i]!.revision, hashes.get(start)!, frames[i]!.original), tagStart)
  }
  return { ...owner, intent: token.toString('hex'), fileBytes: data.length, digest: hash, path: coldPath(db, hash), data, locators }
}

function privateDirectory(dir: string) {
  const stat = lstatSync(dir)
  if (!stat.isDirectory() || stat.mode & 0o077 || process.getuid && stat.uid !== process.getuid()) coldUnavailable()
}

function syncDirectory(dir: string) {
  const fd = openSync(dir, constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

function readSegment(path: string, range?: { offset: number; length: number }) {
  privateDirectory(dirname(path))
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > segmentLimit || stat.mode & 0o077 ||
        process.getuid && stat.uid !== process.getuid()) coldUnavailable()
    const { offset, length } = range ?? { offset: 0, length: stat.size }
    if (offset + length > stat.size || range && length === 0) coldUnavailable()
    const data = Buffer.allocUnsafe(length)
    for (let read = 0; read < length;) {
      const bytes = readSync(fd, data, read, length - read, offset + read)
      if (!bytes) coldUnavailable()
      read += bytes
    }
    return { data, allocatedBytes: stat.blocks * 512 }
  } finally { closeSync(fd) }
}

// Scope this single-block cache to one page/transaction. Never let a prior
// read conceal a subsequently unavailable file.
export type ColdFrameCache = {
  verified?: { path: string; data: Buffer }
  last?: { path: string; offset: number; bytes: number; blockHash: Buffer; block: Buffer }
}
export function coldLocatorDigest(body: Uint8Array): string {
  if (body.length !== locatorBytes || !magic.equals(body.subarray(0, magic.length))) coldUnavailable()
  return Buffer.from(body.buffer, body.byteOffset, body.length).toString('hex', magic.length, idEnd)
}

export function resolveColdBody(db: DatabaseSync, body: Uint8Array, revision: string,
  cache?: ColdFrameCache, sourcePath?: string): Buffer {
  const locator = Buffer.from(body.buffer, body.byteOffset, body.length)
  try {
    const path = coldPath(db, coldLocatorDigest(locator), sourcePath)
    const offset = locator.readUInt32LE(idEnd), bytes = locator.readUInt32LE(idEnd + 4)
    let hit = cache?.last
    if (!hit || hit.path !== path || hit.offset !== offset || hit.bytes !== bytes) {
      const data = cache?.verified?.path === path ? cache.verified.data.subarray(offset, offset + bytes)
        : readSegment(path, { offset, length: bytes }).data
      if (data.length !== bytes) coldUnavailable()
      hit = { path, offset, bytes, blockHash: checksum(data), block: zstdDecompressSync(offset ? data : data.subarray(32), { maxOutputLength: blockLimit }) }
      if (cache) cache.last = hit
    }
    const { block, blockHash } = hit
    const at = locator.readUInt32LE(idEnd + 8), length = locator.readUInt32LE(idEnd + 12)
    const original = block.subarray(at, at + length)
    if (length === original.length && tag(locator, revision, blockHash, original).equals(locator.subarray(tagStart))) return original
  } catch { /* Never include a storage path or body in a public diagnostic. */ }
  coldUnavailable()
}

export function referencesSegment(body: Uint8Array, ref: ColdSegmentRef) {
  return isColdFrame(body) && coldLocatorDigest(body) === ref.digest
}

// Handover and reclamation additionally prove the complete membership and
// owner. The verified bytes serve all range reads within this transaction.
function verified(ref: ColdSegmentRef, path: string) {
  const { data, allocatedBytes } = readSegment(path)
  if (ref.fileBytes !== data.length || !data.subarray(0, 32).equals(Buffer.from(ref.intent, 'hex')) ||
      digest(ref, data) !== ref.digest) coldUnavailable()
  return { allocatedBytes, verified: { path, data } }
}

export function warmSegment(db: DatabaseSync, ref: ColdSegmentRef, sourcePath?: string): ColdFrameCache {
  try { return verified(ref, coldPath(db, ref.digest, sourcePath)) }
  catch { coldUnavailable() }
}

// The writer commits the private intent first. Only a successful SQLite
// handover makes this path readable, so no second staging name is needed.
export function persistSegment(ref: ColdSegmentRef & { data: Buffer }) {
  const { path, data } = ref, dir = dirname(path)
  mkdirSync(dir, { mode: 0o700, recursive: true })
  privateDirectory(dir)
  const fd = openSync(path, 'wx', 0o600)
  try { writeFileSync(fd, data); fsyncSync(fd) } finally { closeSync(fd) }
  const actual = verified(ref, path)
  if (!data.equals(actual.verified.data)) coldUnavailable()
  syncDirectory(dir)
  syncDirectory(dirname(dir))
  return actual
}

export function unlinkSegment(ref: ColdSegmentRef, reserved: boolean) {
  try {
    const { data } = readSegment(ref.path)
    // Only an unpublished, exclusively created file can be short. The
    // pre-existing commitment covers even a crash before the first write.
    if (reserved && data.length < ref.fileBytes) {
      const prefix = Math.min(data.length, 32)
      if (!data.subarray(0, prefix).equals(Buffer.from(ref.intent, 'hex').subarray(0, prefix))) coldUnavailable()
    } else if (data.length !== ref.fileBytes || digest(ref, data) !== ref.digest) coldUnavailable()
    unlinkSync(ref.path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  try { syncDirectory(dirname(ref.path)) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
}
