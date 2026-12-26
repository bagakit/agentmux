import { issueCode, providerSource, sessionSource, type RecoveryGap, type RecoverySource, type RecoverySubscription } from './storage-snapshot.js'

const captureDelay = 30_000
const maximumRetryDelay = 300_000
// A clone still feeds its entire history through the digest. Keep the
// ordinary 1 MiB/s window, but do not let the retry ceiling make multi-GiB
// reads effectively unmetered. Use the SQLite copy budget (4 MiB/s) for
// that tail, with a bounded catch-up even under continuous writes.
const digestBytesPerSecond = 1024 * 1024
const largeDigestBytesPerSecond = 4 * digestBytesPerSecond
const maximumDigestDelay = 30 * 60_000
export const digestPacedSources: readonly string[] = [providerSource, sessionSource, 'core.message-intents']
export type CaptureCost = { elapsedMs: number; hashedBytes: number; archiveReadBytes?: number }
// A busy SQLite writer may rewind an entire online copy. After repeated
// restarts, limit background full retries to two per hour per source.
const stalledDatabaseDelay = 30 * 60_000
const retryableCaptureIssues = new Set([
  'RECOVERY_SPACE_UNAVAILABLE', 'ENOSPC', 'EDQUOT',
  'RECOVERY_SQLITE_UNCONFIRMED', 'RECOVERY_SQLITE_TIMEOUT', 'RECOVERY_SQLITE_STALLED',
  'RECOVERY_SOURCE_CHANGED', 'RECOVERY_NATIVE_COHORT_CHANGED'
])
type CaptureRetry = { due: number; delay: number }
type CaptureSchedule = CaptureRetry | { due: number; cooldown: number }
type Subscription = { stop: RecoverySubscription; attempt?: object }
function digestDelay(id: string, bytes: number): number {
  if (!digestPacedSources.includes(id)) return 0
  const ordinary = Math.min(bytes * 1000 / digestBytesPerSecond, maximumRetryDelay)
  const largeDelay = bytes * 1000 / largeDigestBytesPerSecond
  return Math.max(ordinary, Math.min(largeDelay, maximumDigestDelay))
}
function deferCaptureRetry(previous?: CaptureSchedule, maximum = maximumRetryDelay, cost = 0): CaptureRetry {
  // Backoff and the cost already paid have separate bounds. A failed
  // publication cannot make a completed read free or raise the retry cap.
  const delay = Math.min(maximum, Math.max(cost, previous && 'delay' in previous ? previous.delay * 2 : captureDelay))
  return { delay, due: performance.now() + Math.max(delay, cost) }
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
  private readonly sourceSchedule = new Map<string, CaptureSchedule>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private maintenanceTimer: ReturnType<typeof setTimeout> | undefined
  private maintenanceDue = false
  private timerDue = 0
  private ownerRetry: CaptureRetry | undefined
  private running = false
  private disposed = false

  constructor(private readonly sources: ReadonlyMap<string, RecoverySource>, private readonly trigger: () => void) {}

  get pending(): boolean { return this.dirtySources.size > 0 }
  pendingSource(id: string): boolean { return this.dirtySources.has(id) }
  deferred(id: string): boolean { return this.pendingSource(id) || this.sourceDue(id) > performance.now() }

  watch(): void {
    for (const source of this.sources.values()) this.attachSource(source)
    if (!this.disposed) this.changed()
  }

  private attachSource(source: RecoverySource): void {
    if (this.disposed || !source.subscribe) return
    const old = this.subscriptions.get(source.id)
    if (old) {
      this.subscriptions.delete(source.id)
      try { old.stop() }
      catch (error) {
        if (!this.disposed) this.subscriptions.set(source.id, old)
        this.failedSubscriptions.set(source.id, issueCode(error))
        return
      }
      if (this.disposed) return
    }
    const subscription: Subscription = { stop: () => {} }
    this.subscriptions.set(source.id, subscription); this.failedSubscriptions.delete(source.id)
    try {
      subscription.stop = source.subscribe(() => {
        if (this.subscriptions.get(source.id) === subscription) this.changed(source.id)
      }, issue => {
        if (this.subscriptions.get(source.id) !== subscription) return
        delete subscription.attempt
        this.failedSubscriptions.set(source.id, issue.code); this.changed(source.id)
      })
      // The source may have disabled scheduling before returning its stop handle.
      if (this.disposed) subscription.stop()
    }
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

  // The Session binding and its native history can alternate pending cuts
  // indefinitely. Join them only if another full interval would overlap.
  private sourceDue(id: string): number {
    const own = this.sourceSchedule.get(id)
    if (!own) return 0
    if (!('cooldown' in own) || (id !== sessionSource && id !== providerSource)) return own.due
    const peerId = id === sessionSource ? providerSource : sessionSource
    const peer = this.dirtySources.has(peerId) && this.sourceSchedule.get(peerId)
    if (!peer || !('cooldown' in peer)) return own.due
    const first = own.due < peer.due ? own : peer
    const last = first === own ? peer : own
    if (first.due + first.cooldown <= last.due) return own.due
    // Never advance a multi-GiB read to meet a cheaper peer's retry limit.
    // The first source waits less than one extra interval to align their cuts.
    if (first.cooldown > maximumRetryDelay || last.cooldown > maximumRetryDelay) return last.due
    return Math.min(last.due, first.due - first.cooldown + maximumRetryDelay)
  }

  private scheduleCapture(): void {
    if (this.running || !this.pending) return
    const now = performance.now()
    let firstSourceDue = Infinity
    for (const id of this.dirtySources) firstSourceDue = Math.min(firstSourceDue, this.sourceDue(id))
    // A new dirty peer can change the joint deadline, not restart the batch.
    const batchDue = this.timer ? Math.min(this.timerDue, now + captureDelay) : now + captureDelay
    const due = Math.max(batchDue, this.ownerRetry?.due ?? 0, firstSourceDue)
    if (this.timer && this.timerDue === due) return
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
      ? new Set([...this.dirtySources].filter(id => !automatic || this.sourceDue(id) <= now))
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
      const elapsed = Math.min(elapsedMs, resourceGaps.get(id) ?? maximumRetryDelay)
      const cost = Math.max(elapsed, digestDelay(id, hashedBytes))
      if (resourceGaps.has(id)) {
        this.sourceSchedule.set(id, deferCaptureRetry(this.sourceSchedule.get(id), resourceGaps.get(id), cost))
        this.dirtySources.add(id)
      } else {
        // Never schedule work solely because a cooldown has elapsed.
        const cooldown = cost
        if (cooldown > captureDelay) this.sourceSchedule.set(id, { cooldown, due: performance.now() + cooldown })
        else this.sourceSchedule.delete(id)
      }
    }
  }

  failed(selected: ReadonlySet<string> | undefined, costs: ReadonlyMap<string, CaptureCost>, hasBaseline: boolean): void {
    let ownerCost = 0
    for (const id of selected ?? this.sources.keys()) {
      this.dirtySources.add(id)
      const cost = digestDelay(id, costs.get(id)?.hashedBytes ?? 0)
      // Without a baseline the next attempt has to capture every owner.
      // Otherwise only the source that paid for the read needs to wait.
      if (!hasBaseline) ownerCost = Math.max(ownerCost, cost)
      else if (cost > captureDelay)
        this.sourceSchedule.set(id, deferCaptureRetry(this.sourceSchedule.get(id), maximumRetryDelay, cost))
    }
    this.ownerRetry = deferCaptureRetry(this.ownerRetry, maximumRetryDelay, ownerCost)
  }

  finish(verification?: { selected: ReadonlySet<string>; costs: ReadonlyMap<string, CaptureCost> }): void {
    // Publication can recheck an unselected source's retained bytes even
    // if the capture eventually fails. Pace its next change without making
    // it dirty or moving a pending capture or retry repeatedly into the future.
    if (verification) for (const [id, cost] of verification.costs) {
      if (verification.selected.has(id) || !this.sources.has(id)) continue
      const cooldown = digestDelay(id, cost.hashedBytes)
      if (cooldown <= captureDelay) continue
      const previous = this.sourceSchedule.get(id)
      const due = performance.now() + cooldown
      if (previous && ('delay' in previous || this.dirtySources.has(id) || previous.due >= due)) continue
      this.sourceSchedule.set(id, { cooldown, due })
    }
    this.running = false
    this.scheduleCapture()
  }

  scheduleMaintenance(work: () => void, bytes: number): void {
    if (this.maintenanceTimer) return
    // Leave room before a fresh capture batch. A long digest may still
    // overlap it. Preserve elapsed waiting time through that capture.
    const delay = this.maintenanceDue ? 0 : Math.min(maximumRetryDelay, Math.max(captureDelay / 2, bytes * 1000 / digestBytesPerSecond))
    this.maintenanceTimer = setTimeout(() => {
      this.maintenanceTimer = undefined
      this.maintenanceDue = this.running || (!!this.timer && this.timerDue <= performance.now())
      if (!this.maintenanceDue) work()
    }, delay)
    this.maintenanceTimer.unref()
  }

  dispose(): string | undefined {
    this.disposed = true
    let issue: string | undefined
    if (this.timer) clearTimeout(this.timer)
    if (this.maintenanceTimer) clearTimeout(this.maintenanceTimer)
    const subscriptions = [...this.subscriptions.values()]
    this.subscriptions.clear()
    for (const subscription of subscriptions) {
      try { subscription.stop() } catch (error) { issue ??= issueCode(error) }
    }
    this.dirtySources.clear()
    return issue
  }
}
