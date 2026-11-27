type GridSize = { cols: number; rows: number }

type CheckpointGeometry = {
  restoreSize: GridSize
  size: GridSize
  restoreScrollbackRows: number | null
  resizeAfterRestoreBytes: number
}

type CheckpointTerminal = {
  readonly rows: number
  readonly buffer: { readonly normal: { readonly length: number } }
  options: { scrollback?: number }
  resize(cols: number, rows: number): void
}

/** Apply a validated seed. The caller supplies the owning history policy, parser
 * write completion, and any viewport scheduling or cancellation it needs. */
export async function applyTerminalCheckpoint(
  terminal: CheckpointTerminal,
  checkpoint: CheckpointGeometry,
  restoreBytes: Uint8Array,
  {
    scrollbackRows,
    write,
    resize = size => terminal.resize(size.cols, size.rows),
    isCancelled
  }: {
    scrollbackRows: number
    write(bytes: Uint8Array): Promise<void>
    resize?(size: GridSize): void
    isCancelled?(): boolean
  }
): Promise<void> {
  const setHistoryCapacity = (rows: number): void => {
    // The alternate buffer can be active while restored normal history is longer.
    terminal.options.scrollback = Math.max(rows, terminal.buffer.normal.length - terminal.rows)
  }

  resize(checkpoint.restoreSize)
  setHistoryCapacity(checkpoint.restoreScrollbackRows ?? scrollbackRows)
  try {
    await write(restoreBytes.subarray(0, checkpoint.resizeAfterRestoreBytes))
    if (isCancelled?.()) return
    setHistoryCapacity(scrollbackRows)
    if (checkpoint.size.cols !== checkpoint.restoreSize.cols || checkpoint.size.rows !== checkpoint.restoreSize.rows) {
      resize(checkpoint.size)
    }
    await write(restoreBytes.subarray(checkpoint.resizeAfterRestoreBytes))
  } finally {
    setHistoryCapacity(scrollbackRows)
  }
}
