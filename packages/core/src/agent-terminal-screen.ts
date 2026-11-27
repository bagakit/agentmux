import { activateTerminalUnicodeWidth, applyTerminalCheckpoint, terminalGridMatches, TERMINAL_PARSER_OPTIONS, UNICODE_WIDTH_VERSION } from '@agentmux/terminal-semantics'
import { Terminal, type HeadlessTerminal } from '@agentmux/terminal-semantics/headless'
import {
  AGENT_COMPOSER_SCAN_BACK_ROWS,
  AGENT_SCREEN_SCROLLBACK_ROWS
} from './agent-prompt-budget.js'
import { AgentMuxError, agentMuxCancellationError } from './errors.js'
import { assertTerminalCheckpointRestore, terminalCheckpointHistoryPolicy } from './terminal-continuation.js'
import type { AgentMuxTerminalCheckpoint, AgentTerminalScreenSnapshot } from './types.js'


export type AgentTerminalScreenChunk = {
  startByte: number
  endByte: number
  dataBytes: Uint8Array
}

type AgentTerminalLine = {
  length: number
  getCell(column: number): { getChars(): string } | undefined
  translateToString(trimRight: boolean, startColumn?: number, endColumn?: number): string
}

function lineText(line: AgentTerminalLine, end?: number): string {
  let start = 0
  const limit = end ?? line.length
  while (start < limit && line.getCell(start)?.getChars() === '') start += 1
  return line.translateToString(true, start, end)
}

export class AgentTerminalScreen {
  private readonly terminal: HeadlessTerminal
  readonly unicodeWidthVersion: string
  private nextByte = 0
  private trusted: boolean
  private resizeRevision: number
  private ownerSize: { cols: number; rows: number }
  private exactGrid: boolean

  constructor(cols: number, rows: number, initialByte = 0, authoritative = initialByte === 0, resizeRevision = 0) {
    this.nextByte = initialByte
    this.trusted = authoritative
    this.resizeRevision = resizeRevision
    this.ownerSize = { cols, rows }
    this.terminal = new Terminal({
      cols,
      rows,
      scrollback: AGENT_SCREEN_SCROLLBACK_ROWS,
      ...TERMINAL_PARSER_OPTIONS,
      logLevel: 'off'
    })
    this.exactGrid = terminalGridMatches(this.terminal, this.ownerSize)
    this.unicodeWidthVersion = activateTerminalUnicodeWidth(this.terminal)
    // A retained suffix does not contain the terminal's earlier modes or cursor state.
    // Only a real terminal reset restores that authority; a synchronized update/clear
    // alone is not a full reset. Use xterm's parser so split control sequences work.
    this.terminal.parser.registerEscHandler({ final: 'c' }, () => {
      this.trusted = true
      this.exactGrid = terminalGridMatches(this.terminal, this.ownerSize)
      return false
    })
  }

  get authoritative(): boolean { return this.trusted && this.exactGrid && this.unicodeWidthVersion === UNICODE_WIDTH_VERSION }

  get geometryKnown(): boolean { return this.exactGrid }

  get geometryRevision(): number { return this.resizeRevision }

  get throughByte(): number {
    return this.nextByte
  }

  /** Import an owner-confirmed seed without claiming that it is original PTY output. */
  async restore(checkpoint: AgentMuxTerminalCheckpoint, restoreBytes: Uint8Array): Promise<void> {
    assertTerminalCheckpointRestore(checkpoint, restoreBytes)
    const policy = terminalCheckpointHistoryPolicy(checkpoint)
    if (policy.status !== 'observed') throw new AgentMuxError(policy.message, 'TERMINAL_HISTORY_POLICY_UNAVAILABLE')
    this.exactGrid = await applyTerminalCheckpoint(this.terminal, checkpoint, restoreBytes, {
      scrollbackRows: policy.scrollbackRows,
      write: bytes => new Promise<void>(resolve => this.terminal.write(bytes, resolve))
    })
    this.ownerSize = checkpoint.size
    this.nextByte = checkpoint.throughByte
    this.resizeRevision = checkpoint.resizeRevision
    this.trusted = true
  }

  resize(cols: number, rows: number, throughByte: number, resizeRevision: number): void {
    if (throughByte !== this.nextByte || resizeRevision !== this.resizeRevision + 1) {
      throw new AgentMuxError('Terminal geometry did not follow the observed output fence.', 'TERMINAL_GEOMETRY_CHANGED')
    }
    this.terminal.resize(cols, rows)
    this.ownerSize = { cols, rows }
    this.exactGrid &&= terminalGridMatches(this.terminal, this.ownerSize)
    this.resizeRevision = resizeRevision
  }

  async write(chunk: AgentTerminalScreenChunk): Promise<void> {
    if (chunk.startByte !== this.nextByte || chunk.endByte - chunk.startByte !== chunk.dataBytes.byteLength) {
      throw new AgentMuxError(
        'Terminal screen replay is not one contiguous authoritative byte stream.',
        'OUTPUT_GAP'
      )
    }
    await new Promise<void>((resolve) => this.terminal.write(chunk.dataBytes, resolve))
    this.nextByte = chunk.endByte
  }

  composerText(marker: string, maxHardLineBreaks = 0): string | null {
    const buffer = this.terminal.buffer.active
    const cursorLine = buffer.baseY + buffer.cursorY
    const firstTrackedLine = Math.max(0, cursorLine - AGENT_COMPOSER_SCAN_BACK_ROWS - 1)
    let remainingHardLineBreaks = maxHardLineBreaks
    for (let row = cursorLine; row >= firstTrackedLine; row -= 1) {
      const line = buffer.getLine(row)
      if (!line) return null
      const text = line.translateToString(false)
      const firstCell = text.search(/\S/u)
      const markerEnd = firstCell + marker.length
      if (firstCell >= 0 && text.startsWith(marker, firstCell) && (row < cursorLine || buffer.cursorX >= markerEnd)) {
        let result = line.translateToString(true, markerEnd, row === cursorLine ? buffer.cursorX : undefined).trimStart()
        for (let continuation = row + 1; continuation <= cursorLine; continuation += 1) {
          const next = buffer.getLine(continuation)
          if (!next) return null
          const end = continuation === cursorLine ? buffer.cursorX : undefined
          result += next.isWrapped ? next.translateToString(true, 0, end) : `\n${lineText(next, end)}`
        }
        return result
      }
      // The wrap flag describes the link to the preceding row, not the next one.
      if (!line.isWrapped) {
        if (remainingHardLineBreaks === 0) break
        remainingHardLineBreaks -= 1
      }
    }
    return null
  }

  /** Complete viewport, including cells after the cursor and below its row. */
  snapshot(): AgentTerminalScreenSnapshot {
    const buffer = this.terminal.buffer.active
    return {
      cols: this.terminal.cols, rows: this.terminal.rows,
      cursor: { row: buffer.cursorY, column: buffer.cursorX },
      lines: Array.from({ length: this.terminal.rows }, (_, row) => {
        const line = buffer.getLine(buffer.baseY + row)
        return {
          text: line?.translateToString(true) ?? '', wrapped: line?.isWrapped === true,
          cells: Array.from({ length: this.terminal.cols }, (_, column) => {
            const cell = line?.getCell(column)
            return { chars: cell?.getChars() ?? '', dim: Boolean(cell?.isDim()) }
          })
        }
      })
    }
  }

  dispose(): void {
    this.terminal.dispose()
  }
}

export type AgentTerminalFrameMarkers = { start: string; end: string }
type FrameMarkerBytes = { start: Buffer; end: Buffer }

export type AgentTerminalScreenEvidenceEvent =
  | { type: 'restore'; checkpoint: AgentMuxTerminalCheckpoint; restoreBytes: Uint8Array }
  | { type: 'frame-history'; chunks: readonly AgentTerminalScreenChunk[]; resizeRevision: number; geometryBoundaryByte: number | undefined }
  | { type: 'data'; startByte: number; endByte: number; dataBytes: Uint8Array }
  | { type: 'gap' }
  | { type: 'exit' }
  | { type: 'resized'; cols: number; rows: number; throughByte: number; resizeRevision: number }
  | { type: 'error'; error: Error }

export type AgentTerminalScreenWait = {
  boundaryByte: number
  requireOutputAfterBoundary: boolean
  /** 只有 initial-composer readiness 需要：boundary 之后必须观察到一个完整的同步更新帧。 */
  requireFrameAfterBoundary?: boolean
  /** Never decode a half-written synchronized update. */
  requireCompleteFrame?: boolean
  predicate: (screen: AgentTerminalScreen) => boolean
  timeoutMs?: number
  timeoutMessage: string
  terminalMessage: string
  signal?: AbortSignal
}

type AgentTerminalScreenFailure =
  | { kind: 'gap' }
  | { kind: 'exit' }
  | { kind: 'error'; error: Error }

/**
 * 一个 Run 的长命增量屏幕证据。ctxmux 仍是唯一的字节权威：这里只有一块随事件流增量推进的
 * xterm 屏幕、一个已消费字节游标和帧标记游标，**没有第二份 Run 字节史**（帧扫描的跨块进位
 * 至多保留 marker 长度减一个字节）。
 *
 * 同一 Session 的提交/readiness 观察共享这一份屏幕：已消费的前缀不再重放，验证路径的重放
 * 字节量相对会话历史长度有界。gap、Run 退出、观察错误都会让证据失效——失效是粘性的，
 * 挂起与后续的 wait 都会拿到对应错误，由持有者丢弃并重建。
 */
export class AgentTerminalScreenEvidence {
  private readonly screen: AgentTerminalScreen
  private readonly frameMarkers: FrameMarkerBytes | null
  private readonly listeners = new Set<() => void>()
  private tail = Promise.resolve()
  private frameCarry = Buffer.alloc(0)
  private pendingFrameStartByte: number | null = null
  private completeFrame: { startByte: number; endByte: number } | null = null
  private geometryOutputBoundary: number
  private failure: AgentTerminalScreenFailure | null = null
  private disposed = false
  private disposalReason: Error | undefined

  constructor(cols: number, rows: number, frame: AgentTerminalFrameMarkers | null, initialByte = 0,
    authoritative = initialByte === 0, resizeRevision = 0) {
    this.screen = new AgentTerminalScreen(cols, rows, initialByte, authoritative, resizeRevision)
    this.geometryOutputBoundary = initialByte
    this.frameMarkers = frame ? { start: Buffer.from(frame.start), end: Buffer.from(frame.end) } : null
  }

  get throughByte(): number {
    return this.screen.throughByte
  }

  get failed(): boolean {
    return this.failure !== null || this.disposed
  }

  get lastCompleteFrame(): { startByte: number; endByte: number } | null {
    return this.completeFrame
  }

  /** Join historical frame metadata only if the original bytes still cover the
   * current grid at the checkpoint revision. Do not delay the grid or write the
   * history into it again. A frame already observed live takes precedence. */
  private seedFrameEvidence({ chunks, resizeRevision, geometryBoundaryByte }: Extract<AgentTerminalScreenEvidenceEvent, { type: 'frame-history' }>): void {
    if (this.completeFrame || this.screen.geometryRevision !== resizeRevision || !chunks.length) return
    const throughByte = this.screen.throughByte
    const prefix: AgentTerminalScreenChunk[] = []
    let cursor = chunks[0]!.startByte
    for (const chunk of chunks) {
      if (cursor === throughByte) break
      if (chunk.startByte !== cursor || chunk.endByte - cursor !== chunk.dataBytes.byteLength || cursor > throughByte) return
      const endByte = Math.min(chunk.endByte, throughByte)
      prefix.push({ startByte: cursor, endByte, dataBytes: chunk.dataBytes.subarray(0, endByte - cursor) })
      cursor = endByte
    }
    if (cursor !== throughByte || !prefix.length) return
    this.frameCarry = Buffer.alloc(0)
    this.pendingFrameStartByte = null
    for (const chunk of prefix) this.scanFrames(chunk)
    // A historical closure alone cannot associate the drawing with this geometry.
    if (geometryBoundaryByte !== undefined) this.geometryOutputBoundary = geometryBoundaryByte
    this.notify()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  accept(event: AgentTerminalScreenEvidenceEvent): void {
    if (this.disposed || this.failure) return
    if (event.type === 'gap') return this.fail({ kind: 'gap' })
    if (event.type === 'exit') return this.fail({ kind: 'exit' })
    if (event.type === 'error') return this.fail({ kind: 'error', error: event.error })
    this.tail = this.tail.then(async () => {
      if (this.disposed || this.failure) return
      if (event.type === 'restore') {
        await this.screen.restore(event.checkpoint, event.restoreBytes)
        this.notify()
        return
      }
      if (event.type === 'resized') {
        this.screen.resize(event.cols, event.rows, event.throughByte, event.resizeRevision)
        // Reflow preserves the authoritative current cells and sync closure.
        // Keep open/partial markers, but old drawing cannot satisfy a new-frame wait.
        this.geometryOutputBoundary = event.throughByte
        this.notify()
        return
      }
      if (event.type === 'frame-history') {
        this.seedFrameEvidence(event)
        return
      }
      // 重放与在线事件可能在边界处重叠：完全落在已消费游标之前的块直接跳过；
      // 部分重叠仍由 AgentTerminalScreen 的连续性断言 fail-closed。
      if (event.endByte <= this.screen.throughByte) return
      this.scanFrames(event)
      await this.screen.write(event)
      this.notify()
    })
    void this.tail.catch((error) => {
      this.fail(
        error instanceof AgentMuxError && error.code === 'OUTPUT_GAP'
          ? { kind: 'gap' }
          : { kind: 'error', error: error instanceof Error ? error : new Error(String(error)) }
      )
    })
  }

  async wait(options: AgentTerminalScreenWait): Promise<number> {
    const pendingWrites = this.tail
    return await new Promise<number>((resolve, reject) => {
      let settled = false
      let replayFlushed = false
      let timer: ReturnType<typeof setTimeout> | null = null
      let unsubscribe: () => void = () => {}
      const abort = (): void => fail(agentMuxCancellationError(
        'Terminal screen observation was cancelled.',
        'AGENT_PROMPT_READINESS_CANCELLED', options.signal?.aborted ? options.signal.reason : undefined
      ))
      const cleanup = (): void => {
        if (timer) clearTimeout(timer)
        options.signal?.removeEventListener('abort', abort)
        unsubscribe()
      }
      const fail = (error: Error): void => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
      const inspect = (): void => {
        if (settled) return
        if (options.signal?.aborted) return abort()
        if (this.failure) return fail(this.failureError(this.failure, options))
        if (this.disposed) return this.disposalReason ? fail(this.disposalReason) : abort()
        if (!replayFlushed) return
        if (this.screen.unicodeWidthVersion !== UNICODE_WIDTH_VERSION) return fail(new AgentMuxError(
          'Terminal Unicode width initialization failed; this screen observation is unverified.',
          'TERMINAL_WIDTH_UNAVAILABLE'
        ))
        if (!this.screen.geometryKnown) return fail(new AgentMuxError(
          'The terminal parser could not represent the original grid; this screen observation is unverified.',
          'TERMINAL_SIZE_UNKNOWN'
        ))
        if (!this.screen.authoritative) return fail(new AgentMuxError(
          'Earlier terminal output is no longer retained; the current screen cannot be fully reconstructed yet.',
          'OUTPUT_GAP'
        ))
        const crossedBoundary = options.requireOutputAfterBoundary
          ? this.screen.throughByte > options.boundaryByte
          : this.screen.throughByte >= options.boundaryByte
        const frameObserved = !options.requireFrameAfterBoundary ||
          this.frameMarkers === null ||
          (this.completeFrame !== null && this.completeFrame.startByte >= options.boundaryByte &&
            this.completeFrame.startByte >= this.geometryOutputBoundary)
        if (crossedBoundary && frameObserved && (!options.requireCompleteFrame ||
          this.frameClosed) && options.predicate(this.screen)) {
          settled = true
          cleanup()
          resolve(this.screen.throughByte)
        }
      }
      unsubscribe = this.subscribe(inspect)
      options.signal?.addEventListener('abort', abort, { once: true })
      if (options.signal?.aborted) return abort()
      if (options.timeoutMs !== undefined) {
        timer = setTimeout(() => fail(new AgentMuxError(
          options.timeoutMessage,
          'AGENT_PROMPT_RENDER_TIMEOUT'
        )), options.timeoutMs)
      }
      inspect()
      void pendingWrites.finally(() => { replayFlushed = true; inspect() }).catch(() => {})
    })
  }

  dispose(reason?: Error): void {
    if (this.disposed) return
    this.disposed = true
    this.disposalReason = reason
    this.notify()
    this.screen.dispose()
  }

  private failureError(failure: AgentTerminalScreenFailure, options: AgentTerminalScreenWait): Error {
    if (failure.kind === 'gap') {
      return new AgentMuxError(
        'Terminal screen evidence was evicted from CtxMux replay.',
        'OUTPUT_GAP'
      )
    }
    if (failure.kind === 'exit') {
      return new AgentMuxError(options.terminalMessage, 'AGENT_PROMPT_RENDER_FAILED')
    }
    return failure.error
  }

  private fail(failure: AgentTerminalScreenFailure): void {
    if (this.disposed || this.failure) return
    this.failure = failure
    this.notify()
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener()
  }

  private get frameClosed(): boolean {
    if (!this.completeFrame || this.pendingFrameStartByte !== null) return false
    // A split start marker is still a pending update, including across resize.
    const start = this.frameMarkers?.start
    if (start) for (let length = 1; length < start.byteLength; length++) {
      if (this.frameCarry.byteLength >= length && this.frameCarry.subarray(-length).equals(start.subarray(0, length))) return false
    }
    return true
  }

  /**
   * 帧标记按字节流连续扫描（marker 是 ASCII 逃逸序列，直接在字节层 indexOf，位置字节精确）。
   * 只记录游标：最近一个未闭合帧的起点和最近一个完整帧的起止字节，不留字节内容。
   */
  private scanFrames(event: { startByte: number; dataBytes: Uint8Array }): void {
    const markers = this.frameMarkers
    if (!markers) return
    const chunk = Buffer.from(event.dataBytes.buffer, event.dataBytes.byteOffset, event.dataBytes.byteLength)
    const keep = Math.max(markers.start.byteLength, markers.end.byteLength) - 1
    const carryLength = this.frameCarry.byteLength
    // Only markers beginning before the chunk boundary can need both buffers.
    const seam = carryLength ? Buffer.concat([this.frameCarry, chunk.subarray(0, keep)]) : null
    const seamEnd = seam ? this.scanFrameMarkers(markers, seam, event.startByte - carryLength, 0, carryLength) : 0
    const cursor = this.scanFrameMarkers(markers, chunk, event.startByte, Math.max(0, seamEnd - carryLength))
    const tail = seam && chunk.byteLength <= keep && cursor === 0 ? seam.subarray(seamEnd) : chunk.subarray(cursor)
    this.frameCarry = Buffer.from(tail.subarray(Math.max(0, tail.byteLength - keep)))
  }

  private scanFrameMarkers(markers: FrameMarkerBytes, buffer: Buffer, baseByte: number, cursor: number,
    limit = buffer.byteLength): number {
    for (;;) {
      const marker = this.pendingFrameStartByte === null ? markers.start : markers.end
      const index = buffer.indexOf(marker, cursor)
      if (index < 0 || index >= limit) return cursor
      if (this.pendingFrameStartByte === null) {
        this.pendingFrameStartByte = baseByte + index
      } else {
        this.completeFrame = {
          startByte: this.pendingFrameStartByte,
          endByte: baseByte + index + marker.byteLength
        }
        this.pendingFrameStartByte = null
      }
      cursor = index + marker.byteLength
    }
  }
}
