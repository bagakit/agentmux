import type { ISelectionSnapshot, Terminal } from '@xterm/xterm'
import type { AgentMuxTerminalReadPosition } from '@agentmux/core'
import { observeRead } from '@agentmux/core/observation-read'
import type { TerminalReadingRequest } from '../../../shared/contracts'
import { api } from './api'
import { terminalObservationErrorCode } from './terminal-attach-recovery'
import { TERMINAL_REVEAL_DEADLINE_MS } from './terminal-reveal'
import type { TerminalRegionReadingRecord } from '../../../shared/workbench-user-state'
import { rememberTerminalViewport, type TerminalViewportMemory } from './terminal-viewport-memory'

export type TerminalReadingPlacement = { tabId: string; regionId: string; workbenchSessionId: string; runtimeId: string }
type SavedReading = TerminalRegionReadingRecord | null | undefined
export type InitialTerminalReading = { regionId: string; signal: AbortSignal; saved: Promise<SavedReading> }
type ReadingSource = { hostId: string; sessionId: string; runId: string; runtimeId?: string | undefined }
type ReadingCursor = { throughByte: number; resizeRevision: number; seedId?: string }
type Reading = { viewport: TerminalViewportMemory; selection: ISelectionSnapshot | undefined }
type ReadingCheckpoint = Reading & ReadingCursor & {
  source: ReadingSource
  cols: number
  rows: number
  historyRows: number
}

const checkpoints = new Map<string, ReadingCheckpoint>()

export function hasTerminalRegionReading(regionId: string): boolean {
  return checkpoints.has(regionId)
}

function sameSource(a: ReadingSource, b: ReadingSource): boolean {
  return a.hostId === b.hostId && a.sessionId === b.sessionId && a.runtimeId === b.runtimeId && a.runId === b.runId
}

/** The first attachment owns this optional read. A member acquires it before
 * mounting xterm, so only that path needs to start the reveal budget here. */
export async function readTerminalRegionPreference(regionId: string, signal?: AbortSignal,
  revealDeadline?: Promise<undefined>): Promise<SavedReading> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const deadline = revealDeadline ?? new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), TERMINAL_REVEAL_DEADLINE_MS)
    })
    return await observeRead(Promise.race([api.ui.readTerminalRegionReading(regionId), deadline]), signal)
  } catch { return undefined }
  finally { if (timer !== undefined) clearTimeout(timer) }
}

export async function loadTerminalRegionReading(regionId: string, source: ReadingSource, current: () => boolean,
  preference = readTerminalRegionPreference(regionId)): Promise<SavedReading> {
  const saved = await preference
  if (saved === undefined) return undefined
  if (!current() || !saved || !sameSource(saved.source, source)) return null
  if (!checkpoints.has(regionId)) {
    const { source, seedId, throughByte, resizeRevision, cols, rows, historyRows, line } = saved
    checkpoints.set(regionId, {
      source, seedId, throughByte, resizeRevision, cols, rows, historyRows,
      viewport: line === null ? { kind: 'latest' } : { kind: 'line', line }, selection: saved.selection
    })
  }
  return saved
}

export function terminalRegionReadPosition(regionId: string, source: ReadingSource): AgentMuxTerminalReadPosition | undefined {
  const checkpoint = checkpoints.get(regionId)
  if (checkpoint?.seedId && sameSource(checkpoint.source, source)) {
    return { seedId: checkpoint.seedId, throughByte: checkpoint.throughByte, resizeRevision: checkpoint.resizeRevision }
  }
}

/** A missing old position still leaves the original current screen readable. */
export async function attachTerminalReading<T>(request: TerminalReadingRequest | undefined,
  attach: (reading?: TerminalReadingRequest) => Promise<T>, interrupted?: () => boolean,
  onUnavailable?: () => void): Promise<T> {
  try { return await attach(request) }
  catch (error) {
    if (!request || interrupted?.() || terminalObservationErrorCode(error) !== 'TERMINAL_READ_POSITION_UNAVAILABLE') throw error
    onUnavailable?.()
    // Try the Run's current cut after an expired one. Only rejection of a
    // position-free read establishes that a plain attachment is needed.
    return request.position ? attachTerminalReading({ kind: 'terminal-read' }, attach, interrupted) : attach()
  }
}
/** Keep an in-place parser repair local to this reader, outside the retired Region map. */
export function captureTerminalReading(terminal: Terminal) {
  const buffer = terminal.buffer.active
  if (buffer.type !== 'normal') return null
  const viewport = rememberTerminalViewport(buffer.viewportY, buffer.baseY)
  let selection = terminal.getSelectionSnapshot()
  if (selection?.selectAll) {
    // Freeze the selection's end so output while the Region is cold never becomes selected.
    const selected = terminal.getSelectionPosition()!
    const last = buffer.getLine(selected.end.y)!
    const cell = buffer.getNullCell()
    let x = selected.end.x
    // The right margin contains unwritten cells. Keep real spaces and both
    // columns of a wide glyph without copying any selected text.
    while (x > 0 && last.getCell(x - 1, cell)?.getCode() === 0 && cell.getWidth() === 1) x--
    selection = { anchor: selected.start, active: { x, y: selected.end.y }, mode: 'normal', selectAll: false }
  }
  // A narrowed, non-reflowing cursor group can encode a minimum beyond
  // the buffer. Freeze its actual last cell while the original cut is live.
  if (selection?.minimumEnd && selection.minimumEnd.y >= buffer.length) {
    selection = { ...selection, minimumEnd: { x: terminal.cols, y: buffer.length - 1 } }
  }
  if (viewport.kind === 'latest' && !selection) return null

  return { viewport, selection, cols: terminal.cols, rows: terminal.rows, historyRows: buffer.baseY }
}

function readingFitsTerminal(reading: NonNullable<ReturnType<typeof captureTerminalReading>>, terminal: Terminal) {
  const buffer = terminal.buffer.active
  return reading.cols === terminal.cols && reading.rows === terminal.rows &&
    buffer.type === 'normal' && reading.historyRows === buffer.baseY
}

/** A partial write may have scrolled before rejecting. Follow only its replay
 * from the confirmed byte cut, so xterm itself applies all subsequent trims. */
export function followTerminalReadingCut(terminal: Terminal, reading: NonNullable<ReturnType<typeof captureTerminalReading>>,
  beforeLine: number | undefined, observedLine: number | undefined, restore: (reading: Reading) => void) {
  const origin = terminal.buffer.active
  const full = reading.historyRows === terminal.options.scrollback
  const marker = full && beforeLine !== undefined && observedLine !== undefined &&
    beforeLine >= observedLine && beforeLine < origin.length
    ? terminal.registerMarker(beforeLine - origin.baseY - origin.cursorY) : undefined
  let active = true
  const visit = () => {
    if (!active || origin !== terminal.buffer.active || !readingFitsTerminal(reading, terminal) ||
        (full && (!marker || marker.isDisposed || marker.line !== observedLine))) return
    dispose()
    restore(reading)
  }
  const scroll = terminal.onScroll(visit)
  const screen = terminal.buffer.onBufferChange(() => dispose())
  function dispose() {
    if (!active) return
    active = false
    scroll.dispose()
    screen.dispose()
    marker?.dispose()
  }
  visit()
  return dispose
}

export function rememberTerminalRegionReading(
  regionId: string,
  source: ReadingSource,
  cursor: ReadingCursor,
  terminal: Terminal
): TerminalRegionReadingRecord | null {
  checkpoints.delete(regionId)
  const reading = captureTerminalReading(terminal)
  if (!reading) return null
  const { viewport, selection, cols, rows, historyRows } = reading
  checkpoints.set(regionId, { source, ...cursor, ...reading })
  if (!cursor.seedId) return null
  return { source, seedId: cursor.seedId, throughByte: cursor.throughByte, resizeRevision: cursor.resizeRevision, cols, rows, historyRows,
    line: viewport.kind === 'line' ? viewport.line : null, ...(selection && { selection }) }
}

export function takeTerminalRegionReading(
  regionId: string,
  source: ReadingSource,
  cursor: ReadingCursor,
  terminal: Terminal
): Reading | undefined {
  const checkpoint = checkpoints.get(regionId)
  if (!checkpoint) return
  // The same byte and resize cut can reproduce the original row coordinates. A later
  // seed may have reused every coordinate, including rows with identical text.
  if (!sameSource(checkpoint.source, source) || checkpoint.seedId !== cursor.seedId || checkpoint.throughByte !== cursor.throughByte ||
    checkpoint.resizeRevision !== cursor.resizeRevision || !readingFitsTerminal(checkpoint, terminal)) return

  checkpoints.delete(regionId)
  return { viewport: checkpoint.viewport, selection: checkpoint.selection }
}

/** Prove that a selection still addresses original cells while replay advances past its saved cut. */
export function trackTerminalReadingSelection(terminal: Terminal) {
  const selection = terminal.getSelectionPosition()
  if (!selection) return
  const cols = terminal.cols
  const origin = terminal.buffer.active
  const markers = [selection.start.y, selection.end.y].map(line =>
    terminal.registerMarker(line - origin.baseY - origin.cursorY))
  const dispose = () => markers.forEach(marker => marker?.dispose())
  return {
    dispose,
    isRetained(): boolean {
      const buffer = terminal.buffer.active
      return terminal.cols === cols && buffer === origin && buffer.type === 'normal' &&
        markers.every(marker => marker && !marker.isDisposed && (terminal.isSelectionProtected || marker.line < buffer.baseY))
    }
  }
}

export function pruneTerminalRegionReading(live: ReadonlySet<string>): void {
  for (const regionId of checkpoints.keys()) {
    if (!live.has(regionId)) checkpoints.delete(regionId)
  }
}
