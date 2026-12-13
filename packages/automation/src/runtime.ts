import { AutomationQueue, type AutomationTarget } from '@agentmux/cadence'
export { AutomationPlans, type Selection } from './runtime-plans.js'
export { selectAutomationPage, type Boundary, type Candidate } from './runtime-catalog.js'

/** A Host owns one wake-up and one set of destination queues. A source asks for
 * another turn only while it has work. No turn waits for unrelated deliveries. */
export class AutomationRuntime {
  private readonly queues = new AutomationQueue()
  private readonly waiting = new Map<() => void, { at: number }>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private next = Infinity

  // Only the wait is monotonic. Original owners interpret wall time on every turn.
  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly onError: (error: unknown) => void = error => console.error('Automation source failed', error)
  ) {}

  wake(turn: () => void, delayMs = 1000): void {
    const at = this.now() + delayMs
    if (!Number.isFinite(at)) throw new RangeError('Expected a finite wake-up time')
    if (at >= (this.waiting.get(turn)?.at ?? Infinity)) return
    this.waiting.set(turn, { at })
    if (at < this.next) this.arm()
  }

  cancel(turn: () => void): void {
    const pending = this.waiting.get(turn)
    if (!pending) return
    this.waiting.delete(turn)
    if (pending.at === this.next) this.arm()
  }

  private arm(): void {
    clearTimeout(this.timer)
    this.next = Infinity
    for (const { at } of this.waiting.values()) this.next = Math.min(this.next, at)
    if (!this.waiting.size) return
    const delay = Math.max(0, Math.ceil(this.next - this.now()))
    this.timer = setTimeout(() => this.drain(), Math.min(delay, 0x7fffffff))
    const background = this.timer as unknown as { unref?: () => void }
    background.unref?.()
  }

  private drain(): void {
    const now = this.now()
    // Re-arm once, after all sources have had a chance to update their requests.
    this.next = -Infinity
    for (const [turn, request] of [...this.waiting]) {
      // A peer may have cancelled or replaced this exact turn in the same tick.
      if (request.at > now || this.waiting.get(turn) !== request) continue
      this.waiting.delete(turn)
      void this.run(turn)
    }
    this.arm()
  }

  private async run(turn: () => void): Promise<void> {
    try { await turn() } catch (error) { this.onError(error) }
  }

  busy(target: AutomationTarget): boolean {
    return this.queues.busy(target)
  }

  dispatch<T>(target: AutomationTarget | undefined, run: () => Promise<T>, signal: AbortSignal): Promise<T | undefined> {
    return this.queues.enqueue(target, run, signal)
  }
}
