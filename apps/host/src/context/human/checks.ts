import type { HumanSource } from '@agentmux/core'
import type { ContextStore } from '../store.js'
import type { HumanContext } from './index.js'
import { sourceKey } from './sources.js'

const interval = 60_000
const pageDelay = 1_000
const concurrency = 4

/** Durable opt-in belongs to the personal source. A manual backfill owns its frozen window. */
export class PersonalChecks {
  private closed = false
  private timer?: NodeJS.Timeout
  private wakeAt = Infinity
  private readonly active = new Map<string, { stop: AbortController; retention: HumanSource['retention'] }>()

  constructor(private readonly store: ContextStore, private readonly human: HumanContext) {}

  changed(saved: HumanSource) {
    const task = this.active.get(sourceKey(saved.source))
    if (task && (!saved.continuous || !saved.enabled || task.retention !== saved.retention)) task.stop.abort()
    if (saved.continuous) this.wake()
  }

  wake(ms = pageDelay) {
    const at = Date.now() + ms
    // A burst of source saves must not keep postponing an earlier check.
    if (this.closed || at >= this.wakeAt) return
    clearTimeout(this.timer)
    this.wakeAt = at
    this.timer = setTimeout(() => {
      this.wakeAt = Infinity
      try { this.tick() } catch { this.retry() }
    }, ms)
    this.timer.unref()
  }

  close() {
    this.closed = true
    clearTimeout(this.timer)
    for (const task of this.active.values()) task.stop.abort()
  }

  private retry() {
    if (this.closed) return
    console.warn('Personal collection unconfirmed. Keeping saved positions for the next check.')
    this.wake(interval)
  }

  private schedule() {
    if (this.closed || this.active.size >= concurrency) return
    try {
      const next = this.store.sources.nextCheck()
      if (next !== undefined) this.wake(Math.min(interval, Math.max(pageDelay, next - Date.now())))
    } catch { this.retry() }
  }

  private tick() {
    if (this.closed || !this.store.exists || this.active.size >= concurrency) return
    const sources = this.store.sources
    for (const source of sources.due(Date.now(), concurrency - this.active.size)) {
      const key = sourceKey(source)
      if (this.active.has(key)) continue
      // Persist a retry time even if the Host exits before the page receipt.
      sources.delay(source, Date.now() + interval)
      const observed = sources.info(source)
      if (!observed.continuous || !observed.enabled || observed.range && observed.coverage === 'partial') continue
      const stop = new AbortController()
      this.active.set(key, { stop, retention: observed.retention })
      void this.check(observed, stop.signal).catch(() => this.retry()).finally(() => {
        this.active.delete(key)
        // A slow sibling must not hold a ready continuation or the next due source.
        this.schedule()
      })
    }
    this.schedule()
  }

  private async check(observed: HumanSource, stopped: AbortSignal) {
    const { source, revision } = observed
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), 30_000)
    timer.unref()
    try {
      const result = await this.human.personal({ source, expectedRevision: revision }, {
        signal: AbortSignal.any([stopped, deadline.signal]), assertCurrent: async () => stopped.throwIfAborted()
      }, 'scheduled')
      if (result.more && !result.issue && !stopped.aborted) this.store.sources.delay(source, Date.now() + pageDelay)
    } catch {
      if (stopped.aborted) return
      // A changed policy, manual check or backfill owns its own receipt. Report only our unchanged page.
      const sources = this.store.sources
      if (sources.info(source).revision === revision) {
        const { cursor } = sources.checkpoint(source)
        sources.commit(source, cursor, undefined, 'Scheduled check unavailable. Check the account and source settings.')
      }
    } finally { clearTimeout(timer) }
  }
}
