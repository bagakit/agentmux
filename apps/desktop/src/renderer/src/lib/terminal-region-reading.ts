import type { ISelectionSnapshot, Terminal } from '@xterm/xterm'
import { rememberTerminalViewport, type TerminalViewportMemory } from './terminal-viewport-memory'

export type TerminalReadingPlacement = { tabId: string; regionId: string; workbenchSessionId: string; runtimeId: string }
type ReadingSource = { hostId: string; sessionId: string; runId: string; runtimeId?: string | undefined }
type ReadingCursor = { throughByte: number; resizeRevision: number }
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

export function rememberTerminalRegionReading(
  regionId: string,
  source: ReadingSource,
  cursor: ReadingCursor,
  terminal: Terminal
): void {
  checkpoints.delete(regionId)
  const buffer = terminal.buffer.active
  if (buffer.type !== 'normal') return
  const viewport = rememberTerminalViewport(buffer.viewportY, buffer.baseY)
  let selection = terminal.getSelectionSnapshot()
  if (selection?.selectAll) {
    // Freeze the selection's end so output while the Region is cold never becomes selected.
    const selected = terminal.getSelectionPosition()!
    selection = { anchor: selected.start, active: selected.end, mode: 'normal', selectAll: false }
  }
  if (viewport.kind === 'latest' && !selection) return

  checkpoints.set(regionId, {
    source, ...cursor, viewport, selection, cols: terminal.cols, rows: terminal.rows,
    historyRows: buffer.baseY
  })
}

export function takeTerminalRegionReading(
  regionId: string,
  source: ReadingSource,
  cursor: ReadingCursor,
  terminal: Terminal
): Reading | undefined {
  const checkpoint = checkpoints.get(regionId)
  if (!checkpoint) return
  const buffer = terminal.buffer.active
  // The same byte and resize cut can reproduce the original row coordinates. A later
  // seed may have reused every coordinate, including rows with identical text.
  if (checkpoint.source.hostId !== source.hostId || checkpoint.source.sessionId !== source.sessionId ||
    checkpoint.source.runtimeId !== source.runtimeId ||
    checkpoint.source.runId !== source.runId || checkpoint.throughByte !== cursor.throughByte ||
    checkpoint.resizeRevision !== cursor.resizeRevision || checkpoint.cols !== terminal.cols ||
    checkpoint.rows !== terminal.rows || buffer.type !== 'normal' || checkpoint.historyRows !== buffer.baseY) return

  checkpoints.delete(regionId)
  return { viewport: checkpoint.viewport, selection: checkpoint.selection }
}

export function pruneTerminalRegionReading(live: ReadonlySet<string>): void {
  for (const regionId of checkpoints.keys()) {
    if (!live.has(regionId)) checkpoints.delete(regionId)
  }
}
