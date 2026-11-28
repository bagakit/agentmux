import type { ISelectionSnapshot, Terminal } from '@xterm/xterm'
import type { AgentMuxTerminalReadPosition } from '@agentmux/core'
import type { TerminalReadingRequest } from '../../../shared/contracts'
import { api } from './api'
import type { TerminalRegionReadingRecord } from '../../../shared/workbench-user-state'
import { rememberTerminalViewport, type TerminalViewportMemory } from './terminal-viewport-memory'

export type TerminalReadingPlacement = { tabId: string; regionId: string; workbenchSessionId: string; runtimeId: string }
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

export async function loadTerminalRegionReading(regionId: string, source: ReadingSource, current: () => boolean): Promise<TerminalRegionReadingRecord | null> {
  const saved = await api.ui.readTerminalRegionReading(regionId)
  if (!current() || !saved || !sameSource(saved.source, source)) return null
  if (!checkpoints.has(regionId)) {
    const { source, seedId, throughByte, resizeRevision, cols, rows, historyRows, line } = saved
    checkpoints.set(regionId, {
      source, seedId, throughByte, resizeRevision, cols, rows, historyRows,
      viewport: { kind: 'line', line }, selection: undefined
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
    const code = (error as { code?: string })?.code
    if (!request || interrupted?.() || code !== 'TERMINAL_READ_POSITION_UNAVAILABLE') throw error
    onUnavailable?.()
    return await attach()
  }
}
export function rememberTerminalRegionReading(
  regionId: string,
  source: ReadingSource,
  cursor: ReadingCursor,
  terminal: Terminal
): TerminalRegionReadingRecord | null {
  checkpoints.delete(regionId)
  const buffer = terminal.buffer.active
  if (buffer.type !== 'normal') return null
  const viewport = rememberTerminalViewport(buffer.viewportY, buffer.baseY)
  let selection = terminal.getSelectionSnapshot()
  if (selection?.selectAll) {
    // Freeze the selection's end so output while the Region is cold never becomes selected.
    const selected = terminal.getSelectionPosition()!
    selection = { anchor: selected.start, active: selected.end, mode: 'normal', selectAll: false }
  }
  if (viewport.kind === 'latest' && !selection) return null

  checkpoints.set(regionId, {
    source, ...cursor, viewport, selection, cols: terminal.cols, rows: terminal.rows,
    historyRows: buffer.baseY
  })
  if (viewport.kind !== 'line' || !cursor.seedId) return null
  return { source, ...cursor, seedId: cursor.seedId,
    cols: terminal.cols, rows: terminal.rows, historyRows: buffer.baseY, line: viewport.line }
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
  if (!sameSource(checkpoint.source, source) || checkpoint.seedId !== cursor.seedId || checkpoint.throughByte !== cursor.throughByte ||
    checkpoint.resizeRevision !== cursor.resizeRevision || checkpoint.cols !== terminal.cols ||
    checkpoint.rows !== terminal.rows || buffer.type !== 'normal' || checkpoint.historyRows !== buffer.baseY) return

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
        markers.every(marker => marker && !marker.isDisposed && marker.line < buffer.baseY)
    }
  }
}

export function pruneTerminalRegionReading(live: ReadonlySet<string>): void {
  for (const regionId of checkpoints.keys()) {
    if (!live.has(regionId)) checkpoints.delete(regionId)
  }
}
