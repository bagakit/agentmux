import { isDeepStrictEqual } from 'node:util'
import type { DeliveryFailure } from './delivery-attempt.js'
import type { AgentInputWaitReason } from './agent-input-wait.js'

const fast = [500, 1_000, 2_000, 4_000, 8_000]
const unavailable = new Set(['CTXMUX_UNAVAILABLE', 'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED',
  'EHOSTUNREACH', 'ENETDOWN', 'ENETUNREACH', 'EAI_AGAIN', 'EPIPE'])

/** Only for read-only observations. A network error says nothing about a write. */
export function isTransportUnavailable(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error &&
    typeof error.code === 'string' && unavailable.has(error.code)
}

function observation({ logId: _id, stack: _stack, cause, ...facts }: DeliveryFailure): unknown {
  return { ...facts, ...(cause && { cause: observation(cause) }) }
}

/** Keep the first diagnostic for an unchanged outage. Each invocation still
 * has its own delivery log, but its stack and log id aren't journal changes. */
export function stableObservation(previous: AgentInputWaitReason | undefined, next: AgentInputWaitReason): AgentInputWaitReason {
  if (previous?.phase === 'service' && next.phase === 'service' &&
      isDeepStrictEqual(observation(previous.failure), observation(next.failure)) &&
      isDeepStrictEqual({ ...next, failure: previous.failure }, previous)) return previous
  return next
}

/** One slow probe per recipient. A failed probe goes to the tail when its
 * fresh observation parks again. Connection events and explicit wakes bypass
 * timers and still enter the same serialized recipient scheduler. */
export class InputRechecks<T extends { targetRetries?: number; transportRetries?: number }> {
  private readonly short = new Map<T, ReturnType<typeof setTimeout>>()
  private readonly native = new Set<T>()
  private preferNative = false
  // Only these waits can benefit from a different carrier succeeding.
  // Native listeners already have an index for their exact Run.
  private readonly runtime = new Set<T>()
  private timer?: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly wake: (context: T) => void) {}

  cancel(context: T): void {
    clearTimeout(this.short.get(context))
    this.short.delete(context)
    this.runtime.delete(context)
    this.native.delete(context)
    if (this.timer && !this.runtime.size && !this.native.size) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  schedule(context: T, mode: 'bounded' | 'transport' | 'native' | 'offline'): boolean {
    // A stale snapshot on reconnect still gets its own bounded probes.
    // Alternating failure classes cannot refill either budget.
    const budget = mode === 'bounded' ? 'targetRetries' : 'transportRetries'
    const retries = context[budget] ?? 0
    const delay = mode === 'offline' ? undefined : fast[retries]
    if (delay !== undefined) {
      context[budget] = retries + 1
      this.short.set(context, setTimeout(() => {
        this.short.delete(context)
        this.wake(context)
      }, delay).unref())
    } else if (mode !== 'bounded') {
      const queue = mode === 'native' ? this.native : this.runtime
      queue.add(context)
      this.arm()
    } else return false
    return true
  }

  runtimeRecovered(): void {
    for (const pending of this.runtime) {
      this.cancel(pending)
      this.wake(pending)
    }
  }

  private arm(): void {
    if (this.timer || !this.runtime.size && !this.native.size) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      // A backlog on one transport cannot postpone the other indefinitely.
      const queue = this.native.size && (this.preferNative || !this.runtime.size) ? this.native : this.runtime
      const head = queue.values().next()
      if (head.done) return
      this.preferNative = queue === this.runtime
      queue.delete(head.value)
      this.wake(head.value)
      this.arm()
    }, 75_000 + Math.floor(Math.random() * 15_000)).unref()
  }
}
