import type { ContextSource, HumanSource, UserContextChannel } from '@agentmux/core'
import type { ConversationActivity } from '@agentmux/connectors'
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
  private immediate = false
  private readonly pending = new Map<string, ConversationActivity>()
  private flush: NodeJS.Immediate | undefined
  private readonly active = new Map<string, {
    account: string; stop: AbortController; startedAt: number; retention: HumanSource['retention']; notified?: boolean
  }>()

  constructor(private readonly store: ContextStore, private readonly human: HumanContext) {}

  // Keep SDK delivery independent of disk, queue pressure and user credentials. Overflow
  // drops only an acceleration hint. The ordinary check still owns the complete cursor.
  notify({ scope, channelId }: ConversationActivity, channel: (adapterId: string, mode: 'scheduled') => UserContextChannel) {
    if (this.closed || !scope || !channelId || this.pending.size >= 256) return
    this.pending.set(JSON.stringify([scope, channelId]), { scope, channelId })
    this.flush ??= setImmediate(() => {
      this.flush = undefined
      try {
        if (this.closed || !this.store.exists) return
        for (const hint of this.pending.values()) {
          for (const { source, key } of this.store.sources.activityTargets(hint.channelId)) {
            try {
              const mounted = channel(source.adapterId, 'scheduled')
              if (mounted.activityScope?.(source.accountId) !== hint.scope) continue
              const reading = this.active.get(key)
              if (reading) reading.notified = true
              else this.advance(key)
            } catch { /* An unavailable mount must not mask a different original. */ }
          }
        }
      } catch { /* A storage interruption leaves every existing timer and cursor intact. */ }
      finally { this.pending.clear() }
    }).unref()
  }

  private advance(key: string) {
    if (this.store.sources.progress.request(key, Date.now() + pageDelay) || this.wakeAt < Date.now()) this.wake()
  }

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
    const now = Date.now()
    const at = now + ms
    // A burst of source saves must not keep postponing an earlier check.
    if (this.closed || this.immediate || at >= this.wakeAt && this.wakeAt >= now) return
    // A timer can still have time left after the system wakes. Run the overdue
    // check on the next turn without letting a burst postpone it again.
    this.immediate = this.wakeAt < now
    clearTimeout(this.timer)
    this.wakeAt = this.immediate ? now : at
    this.timer = setTimeout(() => {
      this.immediate = false
      this.wakeAt = Infinity
      try { this.tick() } catch { this.retry() }
    }, this.immediate ? 0 : ms)
    this.timer.unref()
  }

  close() {
    this.closed = true
    clearImmediate(this.flush)
    this.pending.clear()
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
      const next = this.store.sources.nextCheck([...this.active.keys()])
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
      // A running check is local to this Host. Leave its committed due
      // untouched so an interrupted page is ready on the next cold start.
      const observed = sources.find(source)
      if (!observed?.continuous || !observed.enabled) {
        sources.delay(source, Date.now() + interval)
        continue
      }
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
        const notified = this.active.get(key)?.notified
        this.active.delete(key)
        if (notified && !this.closed && !stop.signal.aborted) {
          try { this.advance(key) } catch { /* Resume the regular check below. */ }
        }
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
        sources.delay(source, Date.now() + interval)
        const { cursor, replay } = sources.checkpoint(source)
        const issue = 'Scheduled check unavailable. Check the account and source settings.'
        if (!replay) sources.commit(source, cursor, undefined, issue)
        sources.progress.unavailable(sourceKey(source), issue)
      }
    } finally { clearTimeout(timer) }
  }
}
