import type { IBuffer, ISelectionSnapshot, Terminal } from '@xterm/xterm'
import { rememberTerminalViewport, type TerminalViewportMemory } from './terminal-viewport-memory'

type ReadingSource = { hostId: string; sessionId: string; runId: string }
type ReadingCursor = { throughByte: number; resizeRevision: number }
type Reading = { viewport: TerminalViewportMemory; selection: ISelectionSnapshot | undefined }
type ReadingCheckpoint = Reading & ReadingCursor & {
  source: ReadingSource
  cols: number
  rows: number
  throughRow: number
  fingerprint: Promise<string | null>
}

const checkpoints = new Map<string, ReadingCheckpoint>()

function fingerprintPrefix(buffer: IBuffer, throughRow: number): Promise<string | null> {
  if (throughRow >= buffer.length) return Promise.resolve(null)
  // A retained row index can be reused after trimming. Check its whole prefix so a repeated
  // prompt, blank line or adjacent identical output cannot act as the row's identity.
  const lines: string[] = []
  for (let row = 0; row <= throughRow; row++) {
    const line = buffer.getLine(row)!
    lines.push(JSON.stringify([line.isWrapped, line.translateToString(true)]))
  }
  const bytes = new TextEncoder().encode(lines.join('\n'))
  return crypto.subtle.digest('SHA-256', bytes).then(
    digest => new Uint8Array(digest).join(','), () => null
  )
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
  const selected = terminal.getSelectionPosition()
  let selection = terminal.getSelectionSnapshot()
  if (selection?.selectAll && selected) {
    // Freeze the selection's end so output while the Region is cold never becomes selected.
    selection = { anchor: selected.start, active: selected.end, mode: 'normal', selectAll: false }
  }
  if (viewport.kind === 'latest' && !selection) return

  const throughRow = Math.max(
    viewport.kind === 'line' ? Math.min(buffer.length - 1, viewport.line + terminal.rows - 1) : 0,
    selection?.anchor.y ?? 0,
    selection?.active?.y ?? 0,
    Math.min(buffer.length - 1, selected?.end.y ?? 0)
  )
  checkpoints.set(regionId, {
    source, ...cursor, viewport, selection, cols: terminal.cols, rows: terminal.rows,
    throughRow, fingerprint: fingerprintPrefix(buffer, throughRow)
  })
}

export function readTerminalRegionReading(
  regionId: string,
  source: ReadingSource,
  cursor: ReadingCursor,
  terminal: Terminal
): Promise<(Reading & { consume(): void }) | undefined> | undefined {
  const checkpoint = checkpoints.get(regionId)
  if (!checkpoint) return
  if (checkpoint.source.hostId !== source.hostId || checkpoint.source.sessionId !== source.sessionId ||
    checkpoint.source.runId !== source.runId || checkpoint.throughByte > cursor.throughByte ||
    checkpoint.resizeRevision !== cursor.resizeRevision || checkpoint.cols !== terminal.cols ||
    checkpoint.rows !== terminal.rows || terminal.buffer.active.type !== 'normal') return

  return Promise.all([
    checkpoint.fingerprint, fingerprintPrefix(terminal.buffer.active, checkpoint.throughRow)
  ]).then(([before, after]) => {
    if (before === null || before !== after || checkpoints.get(regionId) !== checkpoint) return
    return {
      viewport: checkpoint.viewport,
      selection: checkpoint.selection,
      consume() {
        if (checkpoints.get(regionId) === checkpoint) checkpoints.delete(regionId)
      }
    }
  })
}

export function pruneTerminalRegionReading(live: ReadonlySet<string>): void {
  for (const regionId of checkpoints.keys()) {
    if (!live.has(regionId)) checkpoints.delete(regionId)
  }
}
