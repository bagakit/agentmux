import type { ContextSource, HumanSource } from '@agentmux/core'
import type { ContextStore } from '../store.js'
import type { HumanContext } from './index.js'
import { sourceKey } from './sources.js'
import { interval, pageDelay } from './check-progress.js'

const concurrency = 4
const accountKey = (source: ContextSource) => JSON.stringify([source.adapterId, source.accountId])

/** Durable opt-in belongs to the personal source. A manual backfill owns its frozen window. */
export class PersonalChecks {
  private closed = false
  private timer?: NodeJS.Timeout
  private wakeAt = Infinity
  private readonly active = new Map<string, {
    account: string; stop: AbortController; startedAt: number; retention: HumanSource['retention']
  }>()

  constructor(private readonly store: ContextStore, private readonly human: HumanContext) {}

  statuses(rows: HumanSource[]) {
    const keys = rows.filter(row => row.enabled && row.continuous).map(row => sourceKey(row.source))
    return this.store.sources.progress.statuses(keys, key => {
      const task = this.active.get(key)
      return task && !task.stop.signal.aborted ? task.startedAt : undefined
    })
  }

  changed(saved: HumanSource) {
    this.human.changed(saved)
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

  // Look only one batch ahead. Prefer accounts without a running read,
  // then fill the remaining slots in due order, including same-account work.
  private ready() {
    const busy = new Set(Array.from(this.active.values(), task => task.account))
    const first: ContextSource[] = [], rest: ContextSource[] = []
    for (const source of this.store.sources.due(Date.now(), concurrency * 2)) {
      if (this.active.has(sourceKey(source))) continue
      const account = accountKey(source)
      if (busy.has(account)) rest.push(source)
      else { busy.add(account); first.push(source) }
    }
    return [...first, ...rest].slice(0, concurrency - this.active.size)
  }

  private tick() {
    if (this.closed || !this.store.exists || this.active.size >= concurrency) return
    const sources = this.store.sources
    for (const source of this.ready()) {
      const key = sourceKey(source)
      // Persist a retry time even if the Host exits before the page receipt.
      sources.delay(source, Date.now() + interval)
      const observed = sources.info(source)
      if (!observed.continuous || !observed.enabled) continue
      const stop = new AbortController()
      this.active.set(key, { account: accountKey(source), stop, startedAt: Date.now(), retention: observed.retention })
      // The status is queryable immediately. Only announce ongoing work if
      // it stays active, so quick checks need just the completion notice.
      const progress = setTimeout(() => {
        if (!this.closed && !stop.signal.aborted) this.store.changes.publish({ kind: 'collection', source })
      }, 500)
      progress.unref()
      const clear = () => clearTimeout(progress)
      stop.signal.addEventListener('abort',clear,{once:true})
      void this.check(observed, stop.signal).catch(() => this.retry()).finally(() => {
        stop.signal.removeEventListener('abort',clear)
        clear()
        this.active.delete(key)
        if (!this.closed) this.store.changes.publish({ kind: 'collection', source })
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
      await this.human.personal({ source, expectedRevision: revision }, {
        signal: AbortSignal.any([stopped, deadline.signal]), assertCurrent: async () => stopped.throwIfAborted()
      }, 'scheduled')
    } catch {
      if (stopped.aborted) return
      // A changed policy, manual check or backfill owns its own receipt. Report only our unchanged page.
      const sources = this.store.sources
      if (sources.info(source).revision === revision) {
        const { cursor, replay } = sources.checkpoint(source)
        const issue = 'Scheduled check unavailable. Check the account and source settings.'
        if (!replay) sources.commit(source, cursor, undefined, issue)
        sources.progress.unavailable(sourceKey(source), issue)
      }
    } finally { clearTimeout(timer) }
  }
}
