export type RecoveryCandidate = Readonly<{
  key: string
  operation: string
  dependency: string
  notBefore?: number
}>

export type RecoveryCheck = 'waiting' | 'finished' | 'progress'

export type RecoverySchedule = Readonly<{
  concurrency: number
  dispatchIntervalMs: number
  quietIntervalMs: number
  progressIntervalMs: number
}>

type Group = {
  waiting: Map<string, RecoveryCandidate>
  active: boolean
  interval: number
  nextCheckAt: number
}

/** In-memory scheduling only. A callback must settle when its actual check releases resources. */
export class RecoveryScheduler {
  private readonly candidates = new Map<string, RecoveryCandidate>()
  private readonly groups = new Map<string, Group>()
  private active = 0
  private nextDispatchAt = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private wakeAt: number | undefined
  private closed = false

  constructor(
    private readonly schedule: RecoverySchedule,
    private readonly check: (candidate: RecoveryCandidate) => Promise<RecoveryCheck>,
    private readonly failed: (candidate: RecoveryCandidate, error: unknown) => void
  ) {}

  offer(candidate: RecoveryCandidate): void {
    if (this.closed) return
    const prior = this.candidates.get(candidate.key)
    if (prior?.operation === candidate.operation && prior.dependency === candidate.dependency &&
        prior.notBefore === candidate.notBefore) return
    if (prior) this.remove(prior.key)
    const group = this.groups.get(candidate.dependency) ?? {
      waiting: new Map(), active: false, interval: this.schedule.quietIntervalMs,
      nextCheckAt: Date.now() + this.schedule.quietIntervalMs
    }
    this.groups.set(candidate.dependency, group)
    this.candidates.set(candidate.key, candidate)
    group.waiting.set(candidate.key, candidate)
    if (!group.active && this.active < this.schedule.concurrency) {
      const at = Math.max(group.nextCheckAt, this.nextDispatchAt, candidate.notBefore ?? 0)
      if (this.wakeAt === undefined || at < this.wakeAt) this.arm(at)
    }
  }

  current(candidate: RecoveryCandidate): boolean {
    return this.candidates.get(candidate.key) === candidate
  }

  remove(key: string): void {
    const candidate = this.candidates.get(key)
    if (!candidate) return
    this.candidates.delete(key)
    const group = this.groups.get(candidate.dependency)!
    group.waiting.delete(key)
    this.releaseGroup(candidate.dependency, group)
    if (!this.candidates.size) this.arm(undefined)
  }

  close(): void {
    this.closed = true
    this.candidates.clear()
    this.groups.clear()
    clearTimeout(this.timer)
  }

  private releaseGroup(dependency: string, group: Group): void {
    if (!group.active && !group.waiting.size) this.groups.delete(dependency)
  }

  private next(now: number): { candidate: RecoveryCandidate; group: Group; at: number } | undefined {
    let next: { candidate: RecoveryCandidate; group: Group; at: number } | undefined
    if (this.active >= this.schedule.concurrency) return
    for (const group of this.groups.values()) {
      if (group.active) continue
      const oldest = group.waiting.values().next().value
      if (!oldest) continue
      const at = Math.max(group.nextCheckAt, this.nextDispatchAt)
      if (at <= now && (oldest.notBefore ?? 0) <= now) return { candidate: oldest, group, at }
      if (oldest.notBefore === undefined) {
        if (!next || at < next.at) next = { candidate: oldest, group, at }
        continue
      }
      for (const candidate of group.waiting.values()) {
        const due = Math.max(at, candidate.notBefore ?? 0)
        if (due <= now) return { candidate, group, at: due }
        if (!next || due < next.at) next = { candidate, group, at: due }
      }
    }
    return next
  }

  private wake(): void {
    if (!this.closed) this.arm(this.next(Date.now())?.at)
  }

  private arm(at: number | undefined): void {
    if (at === this.wakeAt) return
    clearTimeout(this.timer)
    this.wakeAt = at
    if (at === undefined) return
    this.timer = setTimeout(() => {
      this.wakeAt = undefined
      const now = Date.now(), due = this.next(now)
      if (due && due.at <= now) void this.run(due.candidate, due.group)
      else this.wake()
    }, Math.min(0x7fffffff, Math.max(0, at - Date.now())))
    this.timer.unref()
  }

  private async run(candidate: RecoveryCandidate, group: Group): Promise<void> {
    this.active++
    group.active = true
    group.waiting.delete(candidate.key)
    // Move the selected dependency to the end for other ready groups.
    this.groups.delete(candidate.dependency)
    this.groups.set(candidate.dependency, group)
    this.nextDispatchAt = Date.now() + this.schedule.dispatchIntervalMs
    this.wake()
    let outcome: RecoveryCheck = 'waiting'
    try {
      outcome = await this.check(candidate)
    } catch (error) {
      this.failed(candidate, error)
    } finally {
      this.active--
      group.active = false
      if (!this.closed) {
        if (this.current(candidate)) {
          if (outcome === 'waiting') group.waiting.set(candidate.key, candidate)
          else this.candidates.delete(candidate.key)
        }
        group.interval = outcome === 'progress'
          ? Math.max(this.schedule.progressIntervalMs, Math.ceil(group.interval / 2))
          : outcome === 'waiting' ? this.schedule.quietIntervalMs : group.interval
        group.nextCheckAt = Date.now() + group.interval
        this.releaseGroup(candidate.dependency, group)
        this.wake()
      }
    }
  }
}
