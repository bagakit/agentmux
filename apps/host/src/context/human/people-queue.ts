import type { ContextSource, UserContextChannel } from '@agentmux/core'
import { sourceKey } from './sources.js'

export type ProfileJob = {
  source: ContextSource
  account: string
  channel: UserContextChannel
  generation: number
  scheduled: boolean
  // Only originally observed author/message pairs, never bodies or credentials.
  hints: Map<string, string>
}

type Task = { job: ProfileJob; after: number }
type Dispatch = (job: ProfileJob, signal: AbortSignal) => Promise<number | undefined>

const parallel = 2

// Schedule by source, serialize background lookups per account. DB claims
// deduplicate the actual authors, including across conversations and hosts.
export class ProfileQueue {
  private readonly pending = new Map<string, Task>()
  private readonly active = new Map<AbortController, ProfileJob>()
  private timer?: NodeJS.Timeout
  private wakeAt = Infinity

  constructor(private readonly stop: AbortSignal, private readonly dispatch: Dispatch) {
    stop.addEventListener('abort', () => {
      clearTimeout(this.timer)
      this.pending.clear()
      for (const controller of this.active.keys()) controller.abort()
    }, { once:true })
  }

  cancel(source: ContextSource) {
    const key = sourceKey(source)
    for (const [id,{ job }] of this.pending) if (sourceKey(job.source) === key) this.pending.delete(id)
    for (const [controller,job] of this.active) if (sourceKey(job.source) === key) controller.abort()
  }

  enqueue(job: ProfileJob) {
    if (this.stop.aborted) return
    const key = (job.scheduled ? 'auto/' : 'manual/') + sourceKey(job.source)
    const prior = this.pending.get(key)
    if (prior && prior.job.generation === job.generation) {
      // A busy feed needs only a bounded fast path. The durable scan sees all
      // remaining automatic authors even when a page hint has been displaced.
      for (const [id, author] of job.hints) {
        prior.job.hints.set(id, author)
        if (prior.job.hints.size > 50) prior.job.hints.delete(prior.job.hints.keys().next().value!)
      }
      return
    }
    this.pending.set(key, { job, after:0 })
    this.pump()
  }

  private wake(after: number) {
    if (after >= this.wakeAt || this.stop.aborted) return
    clearTimeout(this.timer)
    this.wakeAt = after
    this.timer = setTimeout(() => {
      this.wakeAt = Infinity
      this.pump()
    }, Math.min(60_000, Math.max(1, after - Date.now())))
    this.timer.unref()
  }

  private pump() {
    if (this.stop.aborted) return
    for (const [key, task] of this.pending) {
      if (this.active.size >= parallel) return
      const { job, after } = task
      if (job.scheduled && [...this.active.values()].some(entry => entry.account === job.account)) continue
      if (after > Date.now()) { this.wake(after); continue }
      this.pending.delete(key)
      const controller = new AbortController()
      this.active.set(controller, job)
      void this.run(key, job, controller)
    }
  }

  private async run(key: string, job: ProfileJob, controller: AbortController) {
    // A non-cooperative connector cannot own a slot indefinitely.
    const deadline = setTimeout(() => controller.abort(new DOMException('Profile lookup timed out', 'TimeoutError')), 30_000)
    deadline.unref()
    try {
      const after = await this.dispatch(job, controller.signal)
      if (after !== undefined && !this.stop.aborted && !this.pending.has(key))
        this.pending.set(key, { job, after })
    } catch { /* A failed optional read cannot own the worker. Automatic checks rediscover durable work. */ }
    finally {
      clearTimeout(deadline)
      this.active.delete(controller)
      this.pump()
    }
  }
}
