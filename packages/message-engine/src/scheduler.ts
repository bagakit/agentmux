/** Mutable, process-local scheduling state. Only the host retains live authority. */
export type ScheduledJob = {
  sequence: number
  backgroundOrder: 'ordinary' | 'priority' | 'protected'
  continueGate?: boolean
  requested: boolean
  active: boolean
}

export interface SchedulerAdapter<J extends ScheduledJob> {
  jobs(recipient: string): Iterable<J>
  cancelled(job: J): boolean
  blocked(job: J): boolean
  advance(job: J): Promise<void>
  failed(job: J, error: unknown): Promise<void>
  report(recipient: string, error: unknown): void | Promise<void>
}

type Drain = { again: boolean; pending: Promise<void> }

/** Single flight per recipient. A storage retry is a barrier, even while its
 * timer is parked. Priority can only move within an unprotected segment. */
export class RecipientScheduler<J extends ScheduledJob> {
  private readonly running = new Map<string, Drain>()
  private readonly rejoins = new WeakSet<J>()
  constructor(private readonly host: SchedulerAdapter<J>) {}

  /** A click belongs to this active job only. Never transfer it to a
   * replacement job or re-enable a cancelled one. */
  requestRejoin(job: J): void {
    if (job.active && !this.host.cancelled(job)) this.rejoins.add(job)
  }
  hasRejoin(job: J): boolean { return this.rejoins.has(job) }
  clearRejoin(job: J): void { this.rejoins.delete(job) }

  get(recipient: string): Readonly<Drain> | undefined { return this.running.get(recipient) }
  values(): IterableIterator<Readonly<Drain>> { return this.running.values() }

  /** Wait for live drains, including any wakes they schedule. Does not fire parked timers. */
  async waitForIdle(): Promise<void> {
    while (this.running.size) await Promise.all([...this.running.values()].map(state => state.pending))
  }

  private ordered(recipient: string): J[] {
    const eligible = []
    for (const job of this.host.jobs(recipient)) {
      if (!this.host.cancelled(job) && (job.requested || this.host.blocked(job))) eligible.push(job)
    }
    eligible.sort((a, b) => a.sequence - b.sequence)
    const ordered: J[] = [], ordinary: J[] = []
    const flush = () => {
      for (const job of ordinary) ordered.push(job)
      ordinary.length = 0
    }
    for (const job of eligible) {
      if (job.continueGate || this.host.blocked(job) || job.backgroundOrder === 'protected') {
        flush()
        ordered.push(job)
      } else if (job.backgroundOrder === 'priority') ordered.push(job)
      else ordinary.push(job)
    }
    flush()
    return ordered
  }

  schedule(recipient: string): Promise<void> {
    const running = this.running.get(recipient)
    if (running) { running.again = true; return running.pending }
    const state = { again: false, pending: Promise.resolve() }
    state.pending = Promise.resolve().then(async () => {
      const reportFailures: unknown[] = []
      try {
        do {
          state.again = false
          for (const job of this.ordered(recipient)) {
            if (this.host.cancelled(job)) continue
            if (this.host.blocked(job)) break
            job.requested = false
            job.active = true
            try {
              await this.host.advance(job)
            } catch (error) {
              if (!this.host.cancelled(job)) {
                try { await this.host.failed(job, error) }
                catch (failure) {
                  // The host may already have cancelled or parked this job before
                  // a diagnostic failed. Keep the joined drain and its barriers.
                  try { await this.host.report(recipient, failure) }
                  catch (reportError) { reportFailures.push(reportError) }
                }
              }
            } finally {
              job.active = false
              if (this.rejoins.delete(job)) {
                if (!this.host.cancelled(job) && !this.host.blocked(job)) {
                  job.requested = true
                  state.again = true
                }
              }
            }
            if (state.again || !this.host.cancelled(job) && this.host.blocked(job)) break
          }
        } while (state.again)
      } catch (error) {
        // An unreadable index cannot be drained safely. Surface it to the
        // caller as well as the host, even if the diagnostic is successful.
        try { await this.host.report(recipient, error) }
        catch (reportError) { reportFailures.push(reportError) }
        throw reportFailures.length ? new AggregateError([error, ...reportFailures], 'Scheduler drain failed') : error
      } finally {
        // No asynchronous gap between the final wake check and releasing ownership.
        this.running.delete(recipient)
      }
      if (reportFailures.length) throw new AggregateError(reportFailures, 'Scheduler diagnostics failed')
    })
    this.running.set(recipient, state)
    return state.pending
  }
}
