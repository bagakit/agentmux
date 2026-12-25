import { closeSync, fstatSync, openSync, type BigIntStats } from 'node:fs'
import { darwinCompressed, readDarwinExtent } from './native-file-clone.js'

const block = 4096
// 64 KiB per occupied 2 GiB device interval. Leave untracked regions at
// their allocated size if the scan reaches its own 32 MiB memory limit.
const chunkBytes = 64 * 1024
const blocksPerChunk = chunkBytes * 8
const eventOnlyNoFollow = 0x8000 | 0x20000000 // O_EVTONLY | O_NOFOLLOW_ANY

/** A single scan, never a cache of physical addresses across observations. */
export class StorageBlocks {
  private chunkCount = 0
  private readonly links = new Set<string>()
  private readonly extent = Buffer.alloc(20)
  private readonly blockMap = new Map<bigint, Map<number, Uint8Array>>()

  private visit(device: bigint, first: number, count: number) {
    let repeated = 0, measured = 0
    let map = this.blockMap.get(device)
    if (!map) this.blockMap.set(device, map = new Map())
    for (let i = first; i < first + count;) {
      const index = Math.floor(i / blocksPerChunk)
      let chunk = map.get(index)
      if (!chunk) {
        if (this.chunkCount >= 512) break
        chunk = new Uint8Array(chunkBytes)
        this.chunkCount++
        map.set(index, chunk)
      }
      const end = Math.min(first + count, (index + 1) * blocksPerChunk)
      for (; i < end; i++) {
        const offset = i % blocksPerChunk, byte = offset >>> 3, mask = 1 << (offset & 7)
        if (chunk[byte]! & mask) repeated += block
        else chunk[byte] = chunk[byte]! | mask
        measured += block
      }
    }
    return { repeated, measured }
  }

  measure(path: string, stat: BigIntStats) {
    const allocated = typeof stat.blocks === 'bigint' && stat.blocks >= 0n ? Number(stat.blocks) * 512 : Number(stat.size)
    if (stat.nlink > 1n) {
      const key = stat.dev + '/' + stat.ino
      if (this.links.has(key)) return { allocated, shared: allocated, fallback: 0 }
      if (this.links.size >= 100_000) return { allocated, shared: 0, fallback: allocated }
      this.links.add(key)
    }
    let mapped = 0, shared = 0
    if (process.platform !== 'darwin' || stat.size < 65536n || !allocated) return { allocated, shared, fallback: allocated }
    let fd: number | undefined
    try {
      fd = openSync(path, eventOnlyNoFollow)
      const compressed = darwinCompressed(fd)
      if (compressed === undefined) return { allocated, shared, fallback: allocated }
      if (compressed) {
        const original = fd
        fd = undefined
        closeSync(original)
        fd = openSync(path + '/..namedfork/rsrc', eventOnlyNoFollow)
      }
      const file = fstatSync(fd, { bigint: true })
      if (stat.ino !== file.ino || stat.dev !== file.dev || !file.isFile()) return { allocated, shared, fallback: allocated }
      const length = Number(file.size)
      for (let offset = 0; offset < length && mapped < allocated;) {
        if (!readDarwinExtent(fd, this.extent, offset, Math.min(length - offset, 64 * 1024 * 1024))) break
        const bytes = Math.min(length - offset, Number(this.extent.readBigInt64LE(4)))
        const physical = Number(this.extent.readBigInt64LE(12))
        if (bytes <= 0 || physical <= 0 || !Number.isSafeInteger(physical) ||
          physical % block || (bytes % block && offset + bytes < length)) break
        const count = Math.min(Math.ceil(bytes / block), Math.floor((allocated - mapped) / block))
        const result = this.visit(file.dev, physical / block, count)
        mapped += result.measured
        shared += result.repeated
        if (result.measured < count * block) break
        offset += bytes
      }
    } catch { /* Missing extent support keeps the unmeasured allocation visible. */ }
    finally { if (fd !== undefined) closeSync(fd) }
    return { allocated, shared, fallback: allocated - mapped }
  }
}
