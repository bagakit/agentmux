import { AgentMuxError } from './errors.js'

/** Shared read-side transport facts, independent of the request's authority. */
export function networkReadInterrupted(code: unknown): boolean {
  switch (code) {
    case 'ECONNRESET': case 'ETIMEDOUT': case 'ECONNREFUSED': case 'EHOSTUNREACH':
    case 'ENETDOWN': case 'ENETUNREACH': case 'EAI_AGAIN': case 'EPIPE':
      return true
    default: return false
  }
}

/** A transport failure permits another independent observation. It cannot
 * authorize an input retry. An owner reply, including a refusal, is final. */
export function runtimeReadInterrupted(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) return false
  switch (error.code) {
    case 'CONTROL_UNAVAILABLE': case 'CONTROL_TIMEOUT': case 'CONTROL_CONNECTION_FAILED':
    case 'RUNTIME_UNAVAILABLE': case 'RUNTIME_OWNER_UNCONFIRMED': case 'ENOTFOUND':
      return true
    default: return networkReadInterrupted(error.code)
  }
}

/** End this readonly consumer promptly. The original signal-aware reader owns
 * its resource cleanup; shared openings and admitted operations remain owned. */
export async function observeRead<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return await operation
  let abort!: () => void
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason ?? new AgentMuxError('The original observation reader was cancelled; its Run and admitted operations are retained.', 'CONTROL_CANCELLED'))
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
  try { return await Promise.race([operation, cancelled]) }
  finally { signal.removeEventListener('abort', abort) }
}

/** Bound independent, cancellable observations. The owner validates each result. */
export async function firstAvailableRead<A, T>(addresses: readonly A[], limit: number, signal: AbortSignal,
  check: (address: A, signal: AbortSignal) => Promise<T>): Promise<T> {
  const errors: unknown[] = []
  let next = 0
  async function probe() {
    while (next < addresses.length) {
      signal.throwIfAborted()
      const index = next++
      try { return await check(addresses[index]!, signal) }
      catch (error) { errors[index] = error }
    }
    throw errors.at(-1)
  }
  try { return await Promise.any(Array.from({ length: Math.min(limit, addresses.length) }, probe)) }
  catch { signal.throwIfAborted(); throw new AggregateError(errors) }
}

/** Race only reversible observations. Failed or superseded readers receive their
 * own cancellation. The selected reader keeps the caller's original lifetime.
 * A slow/missing candidate directory never gates the primary. A caller can
 * end discovery on an authoritative refusal, including during a slow opening. */
export async function selectRuntimeRead<A, T>(primary: A, alternatives: () => Promise<readonly A[]>,
  read: (candidate: A, signal: AbortSignal) => Promise<T>, signal?: AbortSignal,
  continueAfterFailure?: (error: unknown) => boolean, primaryHeadStartMs = 350) {
  signal?.throwIfAborted()
  const pending = new Set<AbortController>()
  const discovery = new AbortController()
  const lifetime = signal ? AbortSignal.any([signal, discovery.signal]) : discovery.signal
  let winner: AbortController | undefined
  const attempt = async (candidate: A) => {
    lifetime.throwIfAborted()
    const controller = new AbortController()
    pending.add(controller)
    const own = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    try {
      const result = await observeRead(read(candidate, own), own)
      own.throwIfAborted()
      if (!winner) {
        winner = controller
        discovery.abort()
        for (const other of pending) if (other !== controller) other.abort()
      }
      return result
    } finally {
      pending.delete(controller)
      if (winner !== controller) controller.abort()
    }
  }
  let start!: () => void
  const ready = new Promise<void>(resolve => { start = resolve })
  const timer = setTimeout(start, primaryHeadStartMs)
  try {
    const original = attempt(primary).catch(error => {
      if (!winner && continueAfterFailure && !continueAfterFailure(error)) {
        discovery.abort(error)
        for (const other of pending) other.abort(error)
      }
      start()
      throw error
    })
    const backup = ready.then(async () => {
      lifetime.throwIfAborted()
      return firstAvailableRead(await observeRead(alternatives(), lifetime), 2, lifetime, attempt)
    })
    try { return await Promise.any([original, backup]) }
    catch (failure) {
      signal?.throwIfAborted()
      // Preserve the original contract, including the exact failure code, when
      // this consumer has no usable alternative.
      throw failure instanceof AggregateError ? failure.errors[0] : failure
    }
  } finally {
    clearTimeout(timer)
    discovery.abort()
    start()
  }
}
