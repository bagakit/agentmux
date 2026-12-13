import type { AgentMuxClientEvent, AgentMuxRunAttachment, AgentMuxTerminalReplyProfile, AgentMuxTerminalResize } from '@agentmux/core'

export type TerminalLiveOutputChunk = {
  dataBytes: Uint8Array
  startByte: number
  endByte: number
  unclassifiedNativeReplies?: AgentMuxTerminalReplyProfile
  /** Ordered, exclusive positions in the original Run, shared across queue splits. */
  queryEndBytes?: readonly number[]
  /** Ordered absolute BEL or ESC positions, also shared across splits. */
  cancelBytes?: readonly number[]
}

type TerminalOutput = Extract<AgentMuxClientEvent, { type: 'terminal-output' }>

/** Private admission facts survive snapshot rebuilds and suffix views. */
type QueueMetadata = { replyProfile?: AgentMuxTerminalReplyProfile; packed?: true }

/** Retain only original byte views and their Native ownership through admission and repair. */
export function terminalLiveOutputChunk(event: Pick<TerminalOutput, 'dataBytes' | 'evidence' | 'terminalReplies'>): TerminalLiveOutputChunk {
  const { dataBytes, terminalReplies } = event
  const { startByte, endByte } = event.evidence.outputByteRange
  const chunk: TerminalLiveOutputChunk & QueueMetadata = { dataBytes, startByte, endByte }
  if (terminalReplies) {
    const { queryEndBytes, cancelBytes } = terminalReplies
    if (queryEndBytes === null) chunk.unclassifiedNativeReplies = terminalReplies.profile
    else {
      chunk.replyProfile = terminalReplies.profile
      chunk.queryEndBytes = queryEndBytes
      if (cancelBytes?.length) chunk.cancelBytes = cancelBytes
    }
  }
  return chunk
}

const CAN = 0x18
const ESC = 0x1b
const noMarks: readonly number[] = []

// A single large event may span many writes. Never rescan its consumed marks.
function firstAtLeast(marks: readonly number[], byte: number): number {
  if (!marks.length || marks[0]! >= byte) return 0
  if (marks[marks.length - 1]! < byte) return marks.length
  let lower = 0, upper = marks.length
  while (lower < upper) {
    const mid = (lower + upper) >>> 1
    if (marks[mid]! < byte) lower = mid + 1
    else upper = mid
  }
  return lower
}

/** Project only the selected suffix. Unmarked spans keep the original byte view. */
export function terminalPresentationBytes(chunk: TerminalLiveOutputChunk, startByte: number, endByte: number): Uint8Array {
  const data = startByte === chunk.startByte && endByte === chunk.endByte ? chunk.dataBytes
    : chunk.dataBytes.subarray(startByte - chunk.startByte, endByte - chunk.startByte)
  const { queryEndBytes: ends = noMarks, cancelBytes: cancels = noMarks } = chunk
  if (!ends.length && !cancels.length) return data
  let query = firstAtLeast(ends, startByte + 1)
  let cancel = firstAtLeast(cancels, startByte)
  if ((query === ends.length || ends[query]! > endByte) &&
      (cancel === cancels.length || cancels[cancel]! >= endByte)) return data

  // Only ESC expands the displayed copy. CSI final bytes and BEL become CAN.
  const stop = firstAtLeast(cancels, endByte)
  const presentation = new Uint8Array(data.length + stop - cancel)
  let offset = 0, added = 0
  for (; cancel <= stop; cancel++) {
    const to = cancel === stop ? endByte : cancels[cancel]!
    const limit = to - startByte
    presentation.set(data.subarray(offset, limit), offset + added)
    for (; query < ends.length && ends[query]! <= to; query++) {
      presentation[ends[query]! - startByte - 1 + added] = CAN
    }
    if (to === endByte) break
    presentation[limit + added] = CAN
    if (data[limit] === ESC) {
      added++
      presentation[limit + added] = ESC
    }
    offset = limit + 1
  }
  return data.length + added === presentation.length ? presentation : presentation.subarray(0, data.length + added)
}

/** The presentation queue needs original byte ranges, never a second decoded copy. */
export type TerminalByteSnapshot = Omit<AgentMuxRunAttachment, 'replay'> & {
  replay: Omit<AgentMuxRunAttachment['replay'][number], 'data'>[]
}

/** Unknown snapshots retain metadata only; their historical bytes cannot prove geometry. */
export type TerminalLiveSnapshot = {
  type: 'snapshot'
  snapshot: TerminalByteSnapshot
}

export type TerminalLiveItem = TerminalLiveOutputChunk | AgentMuxTerminalResize | TerminalLiveSnapshot

type SnapshotAdmission = 'replace-covered' | 'preserve-live'

/** A snapshot can supersede prior work, except while the parser cut is
 * unsettled. Then even covered live views retain their original reply owner. */
function admitTerminalLiveSnapshot(
  chunks: readonly TerminalLiveItem[],
  snapshot: TerminalByteSnapshot,
  mode: SnapshotAdmission
): TerminalLiveItem[] {
  const known = snapshot.terminal.type === 'basic-vt'
  const latest = snapshot.run.latestOutputBytes
  // A delayed older snapshot cannot overwrite a newer pending authoritative cut.
  if (known && chunks.some(item => 'snapshot' in item && item.snapshot.terminal.type === 'basic-vt' &&
    item.snapshot.run.latestOutputBytes >= latest && item.snapshot.resizeRevision >= snapshot.resizeRevision)) return [...chunks]
  const retained = chunks.filter(item => {
    if ('snapshot' in item) {
      if (!known) return item.snapshot.terminal.type === 'basic-vt'
      return item.snapshot.run.latestOutputBytes > latest || item.snapshot.resizeRevision > snapshot.resizeRevision
    }
    if (!known || mode === 'preserve-live') return true
    return 'size' in item ? item.throughByte > latest || item.resizeRevision > snapshot.resizeRevision : item.endByte > latest
  })
  const incoming: TerminalLiveSnapshot = { type: 'snapshot',
    snapshot: known ? snapshot : { ...snapshot, replay: [] } }
  // Known restoration precedes uncovered newer live bytes. Unknown restoration leaves older
  // accepted work in order and advances the authoritative snapshot boundary without claiming historical bytes were parsed.
  if (known) return [incoming, ...retained]
  if (mode === 'preserve-live' && !retained.some(item => 'snapshot' in item)) return [incoming, ...retained]
  return [...retained, incoming]
}

/** Keep one visual live-output write bounded while coalescing small RuntimeEvents. */
export const TERMINAL_LIVE_OUTPUT_BATCH_BYTES = 64 * 1024

/**
 * Keep unparsed events bounded at 2 MiB. Overflow drops the oldest queued events, not Runtime
 * history: the drain must recover retained bytes from its last parsed cursor before consuming
 * a discontinuous tail. Only Runtime Gap or failed recovery permits an honest omission notice.
 */
export const TERMINAL_LIVE_OUTPUT_BACKLOG_BYTES = 2 * 1024 * 1024
const MAX_LIVE_ITEMS = 4096

function chunkBytes(chunk: TerminalLiveItem): number {
  if ('size' in chunk || 'snapshot' in chunk) return 0
  return Math.max(0, chunk.endByte - chunk.startByte)
}

type LiveNode = {
  item: TerminalLiveItem & QueueMetadata
  bytes: number
  previous: LiveNode | null
  next: LiveNode | null
  afterSnapshot: LiveNode | null
  queued: boolean
}

function compactable({ item, bytes }: LiveNode): (TerminalLiveOutputChunk & QueueMetadata) | undefined {
  if ('dataBytes' in item && !item.packed && item.queryEndBytes?.length === 0 &&
    !item.cancelBytes?.length && item.unclassifiedNativeReplies === undefined &&
    bytes > 0 && bytes === item.dataBytes.byteLength) return item
}

/** One pending queue. Admission/removal work follows newly added/removed items, not backlog size. */
export class TerminalLiveOutputQueue implements Iterable<TerminalLiveItem> {
  private head: LiveNode | null = null
  private tail: LiveNode | null = null
  private firstOrdinary: LiveNode | null = null
  private lastSnapshot: LiveNode | null = null
  private compactFrom: LiveNode | null = null
  private bytes = 0
  private ordinaryCount = 0
  private count = 0
  private readonly limit: number

  constructor(maxBytes = TERMINAL_LIVE_OUTPUT_BACKLOG_BYTES) {
    this.limit = Math.max(1, Math.floor(maxBytes))
  }

  get length(): number { return this.count }
  /** Raw queued live bytes; snapshots retain their separate Runtime bound. O(1). */
  get byteLength(): number { return this.bytes }
  /** No headroom for another ordinary item, or a complete parser batch is ready. */
  get batchReady(): boolean {
    return this.bytes >= Math.min(this.limit, TERMINAL_LIVE_OUTPUT_BATCH_BYTES) || this.ordinaryCount >= MAX_LIVE_ITEMS
  }

  *[Symbol.iterator](): Iterator<TerminalLiveItem> {
    for (let node = this.head; node; node = node.next) yield node.item
  }

  private append(item: TerminalLiveItem): LiveNode {
    const node: LiveNode = { item, bytes: chunkBytes(item), previous: this.tail,
      next: null, afterSnapshot: this.lastSnapshot, queued: true }
    if (this.tail) this.tail.next = node
    else this.head = node
    this.tail = node
    this.compactFrom ??= node
    this.count += 1
    this.bytes += node.bytes
    if ('snapshot' in item) this.lastSnapshot = node
    else {
      this.ordinaryCount += 1
      this.firstOrdinary ??= node
    }
    return node
  }

  private remove(node: LiveNode): void {
    if (this.compactFrom === node) this.compactFrom = node.next
    if (node.previous) node.previous.next = node.next
    else this.head = node.next
    if (node.next) node.next.previous = node.previous
    else this.tail = node.previous
    node.queued = false
    this.count -= 1
    this.bytes -= node.bytes
    if (this.lastSnapshot === node) this.lastSnapshot = null
    if (!('snapshot' in node.item)) {
      this.ordinaryCount -= 1
      if (this.firstOrdinary === node) {
        this.firstOrdinary = node.next
        while (this.firstOrdinary && 'snapshot' in this.firstOrdinary.item) {
          this.firstOrdinary = this.firstOrdinary.next
        }
      }
    }
    node.previous = node.next = null
  }

  private sameSnapshotSegment(left: LiveNode, right: LiveNode): boolean {
    const before = (node: LiveNode) => node.afterSnapshot?.queued ? node.afterSnapshot : null
    return before(left) === before(right)
  }

  /** Free item slots with at most one batch of raw bytes. Skip examined boundaries
   * on subsequent admissions, including when there is nothing safe to combine. */
  private compactOneBatch(): void {
    const limit = Math.min(this.limit, TERMINAL_LIVE_OUTPUT_BATCH_BYTES)
    while (this.compactFrom?.next) {
      const first = this.compactFrom
      const item = compactable(first)
      this.compactFrom = first.next
      if (!item) continue
      let bytes = first.bytes, endByte = item.endByte
      let parts: Uint8Array[] | undefined
      while (this.compactFrom && bytes + this.compactFrom.bytes <= limit) {
        const next = compactable(this.compactFrom)
        if (!next || next.startByte !== endByte || next.replyProfile !== item.replyProfile) break
        parts ??= [item.dataBytes]
        parts.push(next.dataBytes)
        endByte = next.endByte
        bytes += this.compactFrom.bytes
        this.remove(this.compactFrom)
      }
      if (!parts) continue
      first.item = { ...item, endByte, dataBytes: joinTerminalByteSpans(parts, bytes), packed: true }
      this.bytes += bytes - first.bytes
      first.bytes = bytes
      return
    }
  }

  private trimPrefix(node: LiveNode, remaining: number): number {
    const item = node.item as TerminalLiveOutputChunk
    const endByte = item.startByte + remaining
    node.item = { ...item, dataBytes: item.dataBytes.subarray(remaining), startByte: endByte }
    node.bytes -= remaining
    this.bytes -= remaining
    return endByte
  }

  /** Keep the newest ordinary item; Runtime replay, not client trimming, owns missing history. */
  admit(item: TerminalLiveItem): number {
    this.append(item)
    if (this.ordinaryCount > MAX_LIVE_ITEMS) this.compactOneBatch()
    let droppedBytes = 0
    let droppedGeometry: LiveNode | null = null
    // Synthetic seeds have their own Runtime bound and are never raw-backlog victims.
    while (this.ordinaryCount > 1 && (this.bytes > this.limit || this.ordinaryCount > MAX_LIVE_ITEMS)) {
      const dropped = this.firstOrdinary!
      // A few extra bytes must not force replay of an entire packed batch.
      const excess = this.bytes - this.limit
      if (dropped.item.packed && this.ordinaryCount <= MAX_LIVE_ITEMS && excess < dropped.bytes) {
        this.trimPrefix(dropped, excess)
        droppedBytes += excess
        break
      }
      this.remove(dropped)
      droppedBytes += dropped.bytes
      if ('size' in dropped.item) droppedGeometry = dropped
    }
    let first = this.firstOrdinary
    if (droppedGeometry && first && !('size' in first.item) &&
      this.sameSnapshotSegment(droppedGeometry, first) && this.ordinaryCount === MAX_LIVE_ITEMS) {
      // Reserving the required geometry must not grow the ordinary-item ceiling by one.
      this.remove(first)
      droppedBytes += first.bytes
      first = this.firstOrdinary
    }
    if (droppedGeometry && first && !('size' in first.item) &&
      this.sameSnapshotSegment(droppedGeometry, first)) {
      // Retained raw bytes still require the last geometry from their own snapshot segment.
      const node = droppedGeometry
      node.previous = first.previous
      node.next = first
      node.queued = true
      if (first.previous) first.previous.next = node
      else this.head = node
      first.previous = node
      this.firstOrdinary = node
      this.count += 1
      this.ordinaryCount += 1
    }
    return droppedBytes
  }

  /** Snapshot cuts inspect pending work once; they do not add a second queue owner. */
  admitSnapshot(snapshot: TerminalByteSnapshot, mode: SnapshotAdmission = 'replace-covered'): void {
    const retained = admitTerminalLiveSnapshot([...this], snapshot, mode)
    this.head = this.tail = this.firstOrdinary = this.lastSnapshot = this.compactFrom = null
    this.bytes = this.ordinaryCount = this.count = 0
    for (const item of retained) this.append(item)
  }

  /** Consume the largest original-byte prefix within the visual batch budget. */
  take(maxBytes = TERMINAL_LIVE_OUTPUT_BATCH_BYTES): {
    batch: TerminalLiveOutputChunk[]; resize?: AgentMuxTerminalResize; snapshot?: TerminalLiveSnapshot
    unclassifiedNativeReplies?: AgentMuxTerminalReplyProfile
  } {
    const first = this.head
    if (!first) return { batch: [] }
    if ('snapshot' in first.item) { this.remove(first); return { batch: [], snapshot: first.item } }
    if ('size' in first.item) { this.remove(first); return { batch: [], resize: first.item } }
    const { unclassifiedNativeReplies } = first.item
    const limit = Math.max(1, Math.floor(maxBytes))
    const batch: TerminalLiveOutputChunk[] = []
    let bytes = 0
    while (this.head && !('size' in this.head.item) && !('snapshot' in this.head.item)) {
      const node = this.head
      const remaining = limit - bytes
      if (remaining <= 0) break
      const item = node.item as TerminalLiveOutputChunk
      if (item.unclassifiedNativeReplies !== unclassifiedNativeReplies) break
      // The next batch must recover its own missing prefix. Joining across a hole
      // would let the parser combine control-sequence fragments from either side.
      if (batch.length && item.startByte > batch[batch.length - 1]!.endByte) break
      if (node.bytes > remaining) {
        // Keep the suffix in this same queue node. Views preserve exact bytes (including split
        // UTF8/ANSI) and a later snapshot/admission still sees its real remaining byte range.
        const endByte = this.trimPrefix(node, remaining)
        batch.push({ ...item, dataBytes: item.dataBytes.subarray(0, remaining), endByte })
        break
      }
      bytes += node.bytes
      batch.push(item)
      this.remove(node)
    }
    return unclassifiedNativeReplies === undefined ? { batch } : { batch, unclassifiedNativeReplies }
  }
}

/** Borrow a single original span through the parser callback; merge only separate spans. */
export function joinTerminalByteSpans(parts: readonly Uint8Array[], bytes: number): Uint8Array {
  if (parts.length === 1) return parts[0]!
  const data = new Uint8Array(bytes)
  let offset = 0
  for (const part of parts) {
    data.set(part, offset)
    offset += part.byteLength
  }
  return data
}

/**
 * 取出尚未解析的有序字节视图，并给出写完后的 cursor。
 *
 * 三种重叠关系各有正确处理，缺一个就是一类可见缺陷：
 * - **整块已有**（`endByte <= cursor`）：整块跳过。
 * - **部分已有**（`startByte < cursor < endByte`）：只写 cursor 之后那截，**且不发告示**。
 *   这一支此前不存在，于是落到了「startByte 对不上」的告示分支：终端上凭空多出一条
 *   「earlier bytes are unavailable」——而那些字节其实一个没少——同时 cursor 之前的字节被
 *   **重写一遍**，屏幕上出现一段重复内容。回放交接处必然产生这种块：cursor 先被设成回放的
 *   末字节，随后 attach 前缓冲的 pending 事件才被补送，它们的起点就在那之前。
 * - **真的缺了一段**（`startByte > cursor`）：返回 `gap: true`，再写整块。省略是真的，必须说，
 *   但告示由终端外服务窗承载，不能把诊断文字写进 xterm。
 *
 * 与 CLI 侧的 follow 流同形（core 的 session-output-follow 做的是同样三分），两边不许只有一边对。
 */
export function selectTerminalOutputSpans(
  batch: readonly TerminalLiveOutputChunk[],
  cursor: number,
  throughByte = Infinity
) {
  const parts: Uint8Array[] = []
  let bytes = 0
  let nextCursor = cursor
  let gap = false
  for (const chunk of batch) {
    if (chunk.startByte >= throughByte) break
    const endByte = Math.min(chunk.endByte, throughByte)
    if (endByte <= nextCursor) continue
    if (chunk.startByte > nextCursor) gap = true
    const data = terminalPresentationBytes(chunk, Math.max(nextCursor, chunk.startByte), endByte)
    parts.push(data)
    bytes += data.byteLength
    nextCursor = endByte
  }
  return { parts, bytes, cursor: nextCursor, gap }
}

export function composeTerminalLiveOutputWrite(
  batch: readonly TerminalLiveOutputChunk[],
  cursor: number,
  throughByte = Infinity
): { dataBytes: Uint8Array; cursor: number; gap: boolean } {
  const selected = selectTerminalOutputSpans(batch, cursor, throughByte)
  return { dataBytes: joinTerminalByteSpans(selected.parts, selected.bytes), cursor: selected.cursor, gap: selected.gap }
}

