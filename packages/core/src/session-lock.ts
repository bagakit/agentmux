// A short jitter spreads competing readers and writers over the commit interval.
export const LOCK_ATTEMPTS = 300
const LOCK_RETRY_MIN_MS = 5
const LOCK_RETRY_JITTER_MS = 10

/** SQLITE_BUSY: another connection holds the lock this step needs; nothing was applied. */
export function sqliteBusy(error: unknown): boolean {
  return (error as { errcode?: unknown } | null)?.errcode === 5
}

/**
 * Repeat one side-effect-free read step while another connection holds the lock it needs. A
 * rollback-journal writer refuses new readers while it commits, from the first validation PRAGMA;
 * the writer's COMMIT already waits out readers, and a read waits out the writer on the same
 * budget. Only pure reads go through here: a write keeps its own single retry budget.
 */
export async function whileBusy<T>(step: () => T | Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    signal?.throwIfAborted()
    try { return await step() } catch (error) {
      // A failed cleanup leaves the original connection unconfirmed; opening another reader
      // cannot confirm that release or make its failure disappear.
      if (!sqliteBusy(error) || (error as { cleanup?: unknown[] } | null)?.cleanup?.length || attempt >= LOCK_ATTEMPTS) throw error
      await waitForSessionLock(signal)
    }
  }
}

export function waitForSessionLock(signal?: AbortSignal): Promise<void> {
  const milliseconds = LOCK_RETRY_MIN_MS + Math.random() * LOCK_RETRY_JITTER_MS
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, milliseconds)
    signal?.addEventListener('abort', abort, { once: true })
  })
}
