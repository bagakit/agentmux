type ReplayChunk = { startByte: number; endByte: number; dataBytes: Uint8Array }

/** A resize through byte N precedes the next byte. Return the final byte cursor
 * so the caller can check it against the owner's snapshot. */
export function* interleaveTerminalReplay<R extends { throughByte: number }>(
  startByte: number,
  chunks: readonly ReplayChunk[],
  resizes: readonly R[],
  { invalidOrder, onResize }: { invalidOrder(): never; onResize(resize: R): void }
): Generator<({ type: 'data' } & ReplayChunk) | ({ type: 'resized' } & R), number> {
  let cursor = startByte
  let resizeIndex = 0
  function* resizeAtCursor(): Generator<{ type: 'resized' } & R> {
    while (resizeIndex < resizes.length) {
      const resize = resizes[resizeIndex]!
      if (resize.throughByte < cursor) invalidOrder()
      if (resize.throughByte !== cursor) break
      onResize(resize)
      resizeIndex += 1
      yield { type: 'resized', ...resize }
    }
  }
  for (const chunk of chunks) {
    if (chunk.startByte !== cursor || chunk.endByte - chunk.startByte !== chunk.dataBytes.byteLength) invalidOrder()
    yield* resizeAtCursor()
    while (cursor < chunk.endByte) {
      const nextResize = resizes[resizeIndex]
      const endByte = nextResize ? Math.min(chunk.endByte, nextResize.throughByte) : chunk.endByte
      if (endByte <= cursor) invalidOrder()
      yield {
        type: 'data', startByte: cursor, endByte,
        dataBytes: chunk.dataBytes.subarray(cursor - chunk.startByte, endByte - chunk.startByte)
      }
      cursor = endByte
      yield* resizeAtCursor()
    }
  }
  yield* resizeAtCursor()
  if (resizeIndex !== resizes.length) invalidOrder()
  return cursor
}
