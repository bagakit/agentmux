import { issueCode, providerSource, sessionSource, type RecoveryGap, type RecoverySource, type RecoverySubscription } from './storage-snapshot.js'

const captureDelay = 30_000
const maximumRetryDelay = 300_000
// Fast clones and cached reads still feed the entire history through the digest.
// Pace repeated automatic cuts toward 1 MiB/s within the existing delay bounds.
const digestBytesPerSecond = 1024 * 1024
export const digestPacedSources: readonly string[] = [providerSource, sessionSource]
export type CaptureCost = { elapsedMs: number; hashedBytes: number }
// A busy SQLite writer may rewind an entire online copy. After repeated
// restarts, limit background full retries to two per hour per source.
const stalledDatabaseDelay = 30 * 60_000
const retryableCaptureIssues = new Set([
  'RECOVERY_SPACE_UNAVAILABLE', 'ENOSPC', 'EDQUOT',
  'RECOVERY_SQLITE_UNCONFIRMED', 'RECOVERY_SQLITE_TIMEOUT', 'RECOVERY_SQLITE_STALLED', 'RECOVERY_SOURCE_CHANGED'
])
type CaptureRetry = { delay: number; due: number }
type Subscription = { stop: RecoverySubscription; attempt?: object }
function deferCaptureRetry(previous?: CaptureRetry, maximum = maximumRetryDelay, cost = 0): CaptureRetry {
  const delay = Math.min(maximum, Math.max(cost, previous?.delay ? previous.delay * 2 : captureDelay))
  return { delay, due: performance.now() + delay }
}

/**
 * Only automatic work owns subscriptions and retry deadlines. A manual
 * operation can satisfy pending work but cannot turn a data-only owner into
 * a background writer. No archive, Session or restore I/O happens here.
 */
export class BackupScheduler {
  private readonly subscriptions = new Map<string, Subscription>()
  readonly failedSubscriptions = new Map<string, string>()
  private readonly dirtySources = new Set<string>()
  private readonly sourceSchedule = new Map<string, CaptureRetry>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private timerDue = 0
  private ownerRetry: CaptureRetry | undefined
  private running = false

  constructor(private readonly sources: ReadonlyMap<string, RecoverySource>, private readonly trigger: () => void) {}

  get pending(): boolean { return this.dirtySources.size > 0 }
  pendingSource(id: string): boolean { return this.dirtySources.has(id) }
  deferred(id: string): boolean { return this.sourceSchedule.has(id) }

  watch(): void {
    for (const source of this.sources.values()) this.attachSource(source)
    this.changed()
  }

  private attachSource(source: RecoverySource): void {
    if (!source.subscribe) return
    const old = this.subscriptions.get(source.id)
    try { old?.stop() } catch (error) { this.failedSubscriptions.set(source.id, issueCode(error)); return }
    const subscription: Subscription = { stop: () => {} }
    this.subscriptions.set(source.id, subscription); this.failedSubscriptions.delete(source.id)
    try { subscription.stop = source.subscribe(() => { if (this.subscriptions.get(source.id) === subscription) this.changed(source.id) }, issue => {
      if (this.subscriptions.get(source.id) !== subscription) return
      delete subscription.attempt
      this.failedSubscriptions.set(source.id, issue.code); this.changed(source.id)
    }) }
    catch (error) { this.failedSubscriptions.set(source.id, issueCode(error)) }
  }
  private async retryWatch(id: string, subscription: Subscription, retry: () => Promise<void>): Promise<void> {
    const attempt = subscription.attempt = {}
    let issue: string | undefined
    try { await retry() } catch (error) { issue = issueCode(error) }
    // Disposal or a later failure supersedes this observation.
    if (this.subscriptions.get(id) !== subscription || subscription.attempt !== attempt) return
    delete subscription.attempt
    if (this.failedSubscriptions.get(id) !== issue) {
      if (issue) this.failedSubscriptions.set(id, issue)
      else this.failedSubscriptions.delete(id)
      this.changed(id)
    }
  }
  changed(sourceId?: string): void {
    for (const id of sourceId ? [sourceId] : this.sources.keys()) this.dirtySources.add(id)
    this.scheduleCapture()
  }
  private scheduleCapture(): void {
    if (this.running || !this.pending) return
    const now = performance.now()
    let firstSourceDue = Infinity
    for (const id of this.dirtySources) firstSourceDue = Math.min(firstSourceDue, this.sourceSchedule.get(id)?.due ?? now)
    const due = Math.max(now + captureDelay, this.ownerRetry?.due ?? now, firstSourceDue === Infinity ? now : firstSourceDue)
    if (this.timer && this.timerDue <= due) return
    if (this.timer) clearTimeout(this.timer)
    this.timerDue = due
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.trigger()
    }, Math.ceil(due - now))
    this.timer.unref()
  }

  begin(changedOnly: boolean, automatic: boolean): Set<string> | undefined {
    this.running = true
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined }
    for (const [id, issue] of [...this.failedSubscriptions]) {
      const subscription = this.subscriptions.get(id)
      if (subscription?.stop.retry) {
        if (!subscription.attempt) void this.retryWatch(id, subscription, subscription.stop.retry)
      } else {
        this.attachSource(this.sources.get(id)!)
        // A restored watch cannot report writes missed during the outage.
        if (this.failedSubscriptions.get(id) !== issue) this.dirtySources.add(id)
      }
    }
    const now = performance.now()
    const selected = changedOnly
      ? new Set([...this.dirtySources].filter(id => !automatic || (this.sourceSchedule.get(id)?.due ?? now) <= now))
      : undefined
    if (selected) for (const id of selected) this.dirtySources.delete(id)
    else this.dirtySources.clear()
    return selected
  }

  published(selected: ReadonlySet<string> | undefined, gaps: readonly RecoveryGap[], costs: ReadonlyMap<string, CaptureCost>): void {
    this.ownerRetry = undefined
    const resourceGaps = new Map<string, number>()
    for (const { sourceId, code } of gaps) {
      if (!retryableCaptureIssues.has(code)) continue
      const stalled = code === 'RECOVERY_SQLITE_STALLED' || code === 'RECOVERY_SQLITE_TIMEOUT'
      if (stalled || !resourceGaps.has(sourceId)) resourceGaps.set(sourceId, stalled ? stalledDatabaseDelay : maximumRetryDelay)
    }
    for (const id of selected ?? this.sources.keys()) {
      const { elapsedMs = 0, hashedBytes = 0 } = costs.get(id) ?? {}
      const digestDelay = digestPacedSources.includes(id) ? Math.min(hashedBytes * 1000 / digestBytesPerSecond, maximumRetryDelay) : 0
      const cost = Math.max(elapsedMs, digestDelay)
      if (resourceGaps.has(id)) {
        this.sourceSchedule.set(id, deferCaptureRetry(this.sourceSchedule.get(id), resourceGaps.get(id), cost))
        this.dirtySources.add(id)
      } else {
        // Allow an expensive owner to rest for up to one retry window.
        // Never schedule work solely because a cooldown has elapsed.
        if (cost > captureDelay) this.sourceSchedule.set(id, { delay: 0, due: performance.now() + Math.min(cost, maximumRetryDelay) })
        else this.sourceSchedule.delete(id)
      }
    }
  }

  failed(selected: ReadonlySet<string> | undefined): void {
    this.ownerRetry = deferCaptureRetry(this.ownerRetry)
    for (const id of selected ?? this.sources.keys()) this.dirtySources.add(id)
  }

  finish(): void {
    this.running = false
    this.scheduleCapture()
  }

  dispose(): string | undefined {
    let issue: string | undefined
    if (this.timer) clearTimeout(this.timer)
    const subscriptions = [...this.subscriptions.values()]
    this.subscriptions.clear()
    for (const subscription of subscriptions) {
      try { subscription.stop() } catch (error) { issue ??= issueCode(error) }
    }
    this.dirtySources.clear()
    return issue
  }
}
