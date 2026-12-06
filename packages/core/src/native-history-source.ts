import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, stat, type FileHandle } from 'node:fs/promises'
import { AgentMuxError } from './errors.js'
import { NativeText, nativeStringMetadata, appendNativeStringMetadata, type NativeTextValue } from './native-history-value.js'

export type NativeContentExtent = { snapshot?: string; path: string; dev: number; ino: number; cut: number; head: string; tail: string }
export type NativeContentRange = NativeContentExtent & { start: number; end: number }
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
function changed(message: string): never { throw new AgentMuxError(message, 'AGENT_SESSION_HISTORY_SOURCE_CHANGED') }

function openNativeRange(range: NativeContentRange, signal: AbortSignal): Promise<FileHandle> {
  signal.throwIfAborted()
  return open(range.path, constants.O_RDONLY | constants.O_NONBLOCK)
}

async function verifyNativeRangeIdentity(file: FileHandle, range: NativeContentRange) {
  const current = await file.stat(), named = await stat(range.path)
  if (!current.isFile() || current.dev !== range.dev || current.ino !== range.ino || current.size < range.cut ||
    named.dev !== current.dev || named.ino !== current.ino) changed('The original native content file was replaced or truncated.')
}

async function readExactNativeBytes(file: FileHandle, range: NativeContentRange, offset: number, length: number, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted()
  await verifyNativeRangeIdentity(file, range)
  const witnessBytes = Math.min(128, range.cut), head = Buffer.alloc(witnessBytes), tail = Buffer.alloc(witnessBytes)
  const first = await file.read(head, 0, witnessBytes, 0), last = await file.read(tail, 0, witnessBytes, range.cut - witnessBytes)
  signal.throwIfAborted()
  if (first.bytesRead !== witnessBytes || last.bytesRead !== witnessBytes || digest(head) !== range.head || digest(tail) !== range.tail)
    changed('The original native content boundary changed.')
  const data = Buffer.alloc(length), read = await file.read(data, 0, length, range.start + offset)
  signal.throwIfAborted()
  if (read.bytesRead !== length) changed('The original native content changed during reading.')
  await verifyNativeRangeIdentity(file, range)
  return data
}

export async function nativeRangeBytes(range: NativeContentRange, offset: number, length: number, signal: AbortSignal): Promise<Buffer> {
  const file = await openNativeRange(range, signal)
  try { return await readExactNativeBytes(file, range, offset, length, signal) }
  finally { await file.close() }
}

/** A contiguous read owns one descriptor, including while the consumer processes a block. */
async function* nativeRangeBlocks(range: NativeContentRange, signal: AbortSignal): AsyncGenerator<Buffer> {
  const size = range.end - range.start
  if (size === 0) return
  const file = await openNativeRange(range, signal)
  try {
    for (let offset = 0; offset < size; offset += 64 * 1024) {
      yield await readExactNativeBytes(file, range, offset, Math.min(64 * 1024, size - offset), signal)
    }
  } finally { await file.close() }
}

/** Last safe split in the interior of a JSON string, excluding its quotes. */
export function completeJsonStringEnd(raw: string): number {
  let end = raw.length
  const slash = raw.lastIndexOf('\\')
  if (slash !== -1) {
    let run = 1
    while (raw[slash - run] === '\\') run++
    if (run % 2 && (slash === raw.length - 1 || raw[slash + 1] === 'u' && raw.length - slash < 6)) end = slash
  }
  // Keep an escaped high surrogate with the following code unit. JSON formatting
  // and UTF-8/Base64 encoding then see the same pair as JSON.parse of the full value.
  const high = raw.slice(0, end).match(/\\u[dD][89aAbB][a-fA-F0-9]{2}$/u)
  if (high) {
    let slashes = 1
    while (raw[end - 6 - slashes] === '\\') slashes++
    if (slashes % 2) end -= 6
  }
  return end
}

/** Decode bounded, complete string lexemes using JSON.parse; retain at most one split escape. */
export async function* nativeStringChunks(range: NativeContentRange, signal: AbortSignal): AsyncGenerator<{ range: NativeContentRange; raw: string; text: string }> {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let pending = '', start = range.start, physicalEnd = start
  for await (const block of nativeRangeBlocks(range, signal)) {
    physicalEnd += block.byteLength
    const last = physicalEnd === range.end
    let raw = pending + decoder.decode(block, { stream: !last })
    const end = last ? raw.length : completeJsonStringEnd(raw)
    pending = raw.slice(end); raw = raw.slice(0, end)
    if (!raw) continue
    const bytes = Buffer.byteLength(raw)
    let text: string
    try { text = JSON.parse('"' + raw + '"') as string }
    catch { changed('The original native string changed during reading.') }
    yield { range: { ...range, start, end: start + bytes }, raw, text: text! }
    start += bytes
  }
  if (pending || start !== range.end) changed('The original native string has an incomplete extent.')
}

function rawIndex(raw: string, decodedIndex: number): number {
  let at = 0, decoded = 0
  while (decoded < decodedIndex && at < raw.length) {
    at += raw[at] === '\\' ? raw[at + 1] === 'u' ? 6 : 2 : 1
    decoded++
  }
  return at
}

/** Resolve a Provider-selected UTF-16 interval to its exact physical JSON string body. */
export async function nativeStringRange(source: NativeContentRange, start: number, end: number, total: number, signal: AbortSignal): Promise<NativeContentRange> {
  const body = { ...source, start: source.start + 1, end: source.end - 1 }
  if (start === 0 && end === total) return body
  let position = 0, from: number | undefined, to: number | undefined
  for await (const chunk of nativeStringChunks(body, signal)) {
    if (from === undefined && start <= position + chunk.text.length)
      from = chunk.range.start + Buffer.byteLength(chunk.raw.slice(0, rawIndex(chunk.raw, start - position)))
    if (end <= position + chunk.text.length) {
      to = chunk.range.start + Buffer.byteLength(chunk.raw.slice(0, rawIndex(chunk.raw, end - position))); break
    }
    position += chunk.text.length
  }
  if (from === undefined || to === undefined || from > to) changed('The native string selection is invalid.')
  return { ...body, start: from!, end: to! }
}

/** Provider supplies delimiters; physical reading knows no vendor protocol. */
export async function nativeTextBetween(value: NativeTextValue, opening: string, closing: string, signal: AbortSignal): Promise<NativeTextValue> {
  if (typeof value === 'string') {
    const found = value.indexOf(opening), start = found === -1 ? 0 : found + opening.length
    const end = found === -1 ? -1 : value.indexOf(closing, start)
    return end === -1 ? value.slice(start) : value.slice(start, end)
  }
  const segment = value.segments[0]
  if (value.segments.length !== 1 || !segment || 'literal' in segment || segment.start || segment.end !== segment.metadata.length)
    throw new TypeError('Delimited selection requires an original native string.')
  let overlap = '', position = 0, start: number | undefined, end: number | undefined
  for await (const chunk of nativeStringChunks({ ...segment.source, start: segment.source.start + 1, end: segment.source.end - 1 }, signal)) {
    const combined = overlap + chunk.text, origin = position - overlap.length
    if (start === undefined) {
      const found = combined.indexOf(opening)
      if (found !== -1) start = origin + found + opening.length
    }
    if (start !== undefined) {
      const found = combined.indexOf(closing, Math.max(0, start - origin))
      if (found !== -1) { end = origin + found; break }
    }
    position += chunk.text.length
    overlap = combined.slice(-Math.max(opening.length, closing.length))
  }
  if (start === undefined) return value
  const from = start, to = end ?? segment.metadata.length
  const range = await nativeStringRange(segment.source, from, to, segment.metadata.length, signal)
  const metadata = nativeStringMetadata()
  for await (const chunk of nativeStringChunks(range, signal)) appendNativeStringMetadata(metadata, chunk.text)
  // Keep the original full-string extent and express the selected interval in its units.
  return new NativeText([{ ...segment, start: from, end: to, metadata: { ...segment.metadata,
    trimmedStart: from + metadata.trimmedStart, trimmedEnd: from + metadata.trimmedEnd } }])
}
