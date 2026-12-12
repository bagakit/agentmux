/** Real scheduling can delay a correct operation. The caller still checks its outcome. */
export function warnIfSlow(operation: string, elapsedMs: number, estimateMs: number) {
  if (elapsedMs >= estimateMs)
    console.warn(`[slow operation] ${operation} took ${Math.round(elapsedMs)} ms (expected under ${estimateMs} ms)`)
}
