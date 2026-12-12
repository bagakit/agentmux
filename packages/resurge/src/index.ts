export type RecoveryCandidate = Readonly<{
  key: string
  operation: string
  dependency: string
  notBefore?: number
  /** Prefer a due check within its dependency, with a bounded turn for ordinary peers. */
  expedite?: boolean
}>

export type RecoveryCheck = 'waiting' | 'deferred' | 'finished' | 'progress' | 'stalled'

export type RecoveryQueueOptions = Readonly<{
  concurrency: number
  dispatchIntervalMs: number
  quietIntervalMs: number
  progressIntervalMs: number
}>

type RecoverySubject = Pick<RecoveryCandidate, 'key' | 'operation'>

export type RecoveryQueueSample = Readonly<{
  waiting: number
  inFlight: number
  capacity: number
  nextCheckAt: number | null
}>

export type RecoveryQueueEvent = Readonly<{
  at: number
  stage: 'queued' | 'began' | 'released' | 'removed'
  dependency: string
  subject?: RecoverySubject
  waitedMs?: number
  outcome?: RecoveryCheck
  requeued?: boolean
  sample: RecoveryQueueSample
}>

type Waiters = Map<string, { candidate: RecoveryCandidate; due: number; queuedAt: number }>
type Group = {
  ordinary: Waiters
  expedited: Waiters
  consecutiveExpedited: number
  active: boolean
  interval?: number
  nextCheckAt: number
  earliestDue?: number | undefined
}

function hasWaiters(group: Group): boolean {
  return group.ordinary.size + group.expedited.size > 0
}

// A contested dependency gives two turns to urgent work, then one to the oldest
// due ordinary check. Never reserve a turn for a candidate that isn't due.
function turnOrder(group: Group) {
  return group.consecutiveExpedited < 2 ? [group.expedited, group.ordinary] : [group.ordinary, group.expedited]
}

/** In-memory scheduling only. A callback must settle when its actual check releases resources. */
export class RecoveryQueue {
  private readonly candidates = new Map<string, RecoveryCandidate>()
  private readonly groups = new Map<string, Group>()
  private active = 0
  private waiting = 0
  private nextDispatchAt = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private wakeAt: number | undefined
  private closed = false
  private warnedObserverFailure = false
  private readonly schedule: RecoveryQueueOptions

  constructor(
    schedule: RecoveryQueueOptions,
    private readonly check: (candidate: RecoveryCandidate) => Promise<RecoveryCheck>,
    private readonly failed: (candidate: RecoveryCandidate, error: unknown) => void,
    private readonly observe?: (event: RecoveryQueueEvent) => void
  ) {
    if (!Number.isSafeInteger(schedule.concurrency) || schedule.concurrency < 1 ||
        ![schedule.dispatchIntervalMs, schedule.quietIntervalMs, schedule.progressIntervalMs]
          .every(interval => Number.isSafeInteger(interval) && interval > 0) ||
        schedule.progressIntervalMs > schedule.quietIntervalMs) {
      throw new RangeError('Recovery queue requires positive integer concurrency and intervals, with progress no slower than quiet pacing')
    }
    this.schedule = { ...schedule }
  }

  offer(candidate: RecoveryCandidate): void {
    if (this.closed) return
    const prior = this.candidates.get(candidate.key)
    if (prior?.operation === candidate.operation && prior.dependency === candidate.dependency &&
        prior.notBefore === candidate.notBefore && prior.expedite === candidate.expedite) return
    const entry = Object.freeze({ ...candidate })
    if (entry.notBefore !== undefined && (!Number.isSafeInteger(entry.notBefore) || entry.notBefore < 0)) {
      throw new RangeError('Recovery candidate notBefore must be a non-negative integer timestamp')
    }
    if (prior) this.remove(prior.key)
    const now = Date.now()
    const group = this.group(entry.dependency, now, entry.notBefore === undefined ? this.schedule.quietIntervalMs : 0)
    this.candidates.set(entry.key, entry)
    this.addWaiting(group, entry)
    if (!group.active && this.active < this.schedule.concurrency) {
      this.wakeBy(Math.max(group.nextCheckAt, this.nextDispatchAt, entry.notBefore ?? 0))
    }
    this.emit({ stage: 'queued', dependency: entry.dependency, subject: entry })
  }

  /** Reserve a slot for an already-qualified caller without waiting behind other work. */
  tryAcquire(dependency: string, subject?: RecoverySubject): ((result: RecoveryCheck) => void) | undefined {
    if (this.closed || this.active >= this.schedule.concurrency) return
    const now = Date.now(), group = this.groups.get(dependency)
    if (now < this.nextDispatchAt || group && (group.active || hasWaiters(group) || now < group.nextCheckAt)) return
    // A future alarm proves no queued item can start now.
    if (this.wakeAt !== undefined && this.wakeAt <= now && this.next(now).ready) return
    const acquired = this.group(dependency, now)
    this.begin(dependency, acquired)
    this.emit({ stage: 'began', dependency, ...(subject ? { subject } : {}) })
    let held = true
    return result => {
      if (!held) return
      held = false
      this.complete(acquired, result)
      this.emit({ stage: 'released', dependency, outcome: result, ...(subject ? { subject } : {}) })
    }
  }

  pending(key: string): RecoveryCandidate | undefined {
    return this.candidates.get(key)
  }

  current(candidate: RecoveryCandidate): boolean {
    return this.candidates.get(candidate.key) === candidate
  }

  remove(key: string): void {
    const candidate = this.candidates.get(key)
    if (!candidate) return
    this.candidates.delete(key)
    const group = this.groups.get(candidate.dependency)!
    this.removeWaiting(group, candidate)
    if (!group.active && !hasWaiters(group)) {
      if (group.interval === undefined || group.nextCheckAt <= Date.now()) this.groups.delete(candidate.dependency)
      else this.wakeBy(group.nextCheckAt)
    }
    if (!this.groups.size) this.arm(undefined)
    this.emit({ stage: 'removed', dependency: candidate.dependency, subject: candidate })
  }

  snapshot(): RecoveryQueueSample {
    return { waiting: this.waiting, inFlight: this.active, capacity: this.schedule.concurrency, nextCheckAt: this.wakeAt ?? null }
  }

  private emit(event: Omit<RecoveryQueueEvent, 'at' | 'sample'>): void {
    try {
      this.observe?.({ ...event, at: Date.now(), sample: this.snapshot() })
    } catch {
      // An observer is outside the queue's admission and release contract.
      if (!this.warnedObserverFailure) {
        this.warnedObserverFailure = true
        process.emitWarning('Recovery queue observation failed. Recovery work continues.', { code: 'RESURGE_OBSERVER_FAILED' })
      }
    }
  }

  close(): void {
    this.closed = true
    this.candidates.clear()
    this.groups.clear()
    this.waiting = 0
    this.arm(undefined)
  }

  private group(dependency: string, now: number, initialDelay = 0): Group {
    const existing = this.groups.get(dependency)
    if (existing && (existing.active || hasWaiters(existing) || existing.nextCheckAt > now)) return existing
    const group: Group = { ordinary: new Map(), expedited: new Map(), consecutiveExpedited: 0, active: false, nextCheckAt: now + initialDelay }
    this.groups.set(dependency, group)
    return group
  }

  private addWaiting(group: Group, candidate: RecoveryCandidate, due = candidate.notBefore ?? 0): void {
    if (!hasWaiters(group)) group.earliestDue = due
    else if (group.earliestDue !== undefined) group.earliestDue = Math.min(group.earliestDue, due)
    const waiters = candidate.expedite ? group.expedited : group.ordinary
    waiters.set(candidate.key, { candidate, due, queuedAt: Date.now() })
    this.waiting++
  }

  private removeWaiting(group: Group, candidate: RecoveryCandidate) {
    const waiters = candidate.expedite ? group.expedited : group.ordinary
    const entry = waiters.get(candidate.key)
    if (!entry) return
    waiters.delete(candidate.key)
    this.waiting--
    if (entry.due === group.earliestDue) group.earliestDue = undefined
    return entry
  }

  private dueAt(group: Group, now = Date.now()): number {
    if (group.earliestDue !== undefined) return group.earliestDue
    let earliest = Infinity
    for (const waiters of turnOrder(group)) {
      for (const { due } of waiters.values()) {
        // Any due item permits scheduling now. Only cache an exact minimum.
        if (due <= now) return due
        earliest = Math.min(earliest, due)
      }
    }
    group.earliestDue = earliest
    return earliest
  }

  private next(now: number): { ready?: { candidate: RecoveryCandidate; group: Group }; at?: number } {
    let next = Infinity
    const hasCapacity = this.active < this.schedule.concurrency
    for (const [dependency, group] of this.groups) {
      if (group.active) continue
      if (!hasWaiters(group)) {
        if (group.nextCheckAt <= now) this.groups.delete(dependency)
        else next = Math.min(next, group.nextCheckAt)
        continue
      }
      if (!hasCapacity) continue
      const at = Math.max(group.nextCheckAt, this.nextDispatchAt, this.dueAt(group, now))
      if (at <= now) {
        for (const waiters of turnOrder(group)) {
          for (const { candidate, due } of waiters.values()) {
            if (due <= now) return { ready: { candidate, group }, at }
          }
        }
      }
      next = Math.min(next, at)
    }
    return next === Infinity ? {} : { at: next }
  }

  private wake(): void {
    if (!this.closed) this.arm(this.next(Date.now()).at)
  }

  private wakeBy(at: number): void {
    if (this.wakeAt === undefined || at < this.wakeAt) this.arm(at)
  }

  private arm(at: number | undefined): void {
    if (at === this.wakeAt) return
    clearTimeout(this.timer)
    this.wakeAt = at
    if (at === undefined) return
    this.timer = setTimeout(() => {
      this.wakeAt = undefined
      const next = this.next(Date.now())
      if (next.ready) void this.run(next.ready.candidate, next.ready.group)
      else this.arm(next.at)
    }, Math.min(0x7fffffff, Math.max(0, at - Date.now())))
    this.timer.unref()
  }

  private begin(dependency: string, group: Group): void {
    this.active++
    group.active = true
    // Move the selected dependency to the end for other ready groups.
    this.groups.delete(dependency)
    this.groups.set(dependency, group)
    this.nextDispatchAt = Date.now() + this.schedule.dispatchIntervalMs
  }

  private complete(group: Group, result: RecoveryCheck): void {
    const wasFull = this.active === this.schedule.concurrency
    this.active--
    group.active = false
    if (this.closed) return
    if (result !== 'deferred') {
      const interval = group.interval ?? this.schedule.quietIntervalMs
      group.interval = result === 'progress'
        ? Math.max(this.schedule.progressIntervalMs, Math.ceil(interval / 2))
        : result === 'waiting' || result === 'stalled' ? this.schedule.quietIntervalMs : interval
      group.nextCheckAt = Date.now() + group.interval
    }
    if (wasFull) this.wake()
    else if (hasWaiters(group)) this.wakeBy(Math.max(group.nextCheckAt, this.nextDispatchAt, this.dueAt(group)))
    else this.wakeBy(group.nextCheckAt)
  }

  private async run(candidate: RecoveryCandidate, group: Group): Promise<void> {
    const entry = this.removeWaiting(group, candidate)
    group.consecutiveExpedited = candidate.expedite && group.ordinary.size ? group.consecutiveExpedited + 1 : 0
    this.begin(candidate.dependency, group)
    this.wake()
    this.emit({ stage: 'began', dependency: candidate.dependency, subject: candidate,
      ...(entry ? { waitedMs: Math.max(0, Date.now() - entry.queuedAt) } : {}) })
    let outcome: RecoveryCheck = 'waiting'
    try {
      outcome = await this.check(candidate)
    } catch (error) {
      this.failed(candidate, error)
    } finally {
      const current = this.current(candidate)
      if (current) {
        if (outcome === 'waiting') this.addWaiting(group, candidate)
        else if (outcome === 'deferred') this.addWaiting(group, candidate, Date.now() + (group.interval ?? this.schedule.quietIntervalMs))
        else this.candidates.delete(candidate.key)
      }
      this.complete(group, outcome)
      if (!this.closed) this.emit({ stage: 'released', dependency: candidate.dependency, subject: candidate,
        outcome, requeued: current && (outcome === 'waiting' || outcome === 'deferred') })
    }
  }
}
