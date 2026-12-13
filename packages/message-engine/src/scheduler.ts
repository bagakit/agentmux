import { ReadyJobs, type PendingCheck } from './ready-jobs.js'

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
  /** Opt in only if every change, including removal, is notified. Targeted
   * wakes then start from the known blocked work instead of reading jobs().
   * Check the exact object in the recipient's live index with
   * bounded work independent of the number of unrelated jobs. */
  incremental?: { has(recipient: string, job: J): boolean }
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
  private readonly running = new Map<string, { drain: Drain; changed: Set<J> }>()
  // A null entry requires a full read after a failed index operation.
  private readonly parked = new Map<string, ReadyJobs<J> | null>()
  // Failed reads release the selection lock before notifying the host. Keep
  // the pending diagnostics visible to waitForIdle and shutdown observers.
  private readonly reporting = new Set<Drain>()
  private readonly rejoins = new WeakSet<J>()
  // Keep the original recipient's rechecks and tie positions even if a failed
  // read discards the entire index. Neither map owns a live job.
  private readonly checks = new WeakMap<J, PendingCheck>()
  private readonly ordinals = new WeakMap<J, number>()
  private ordinal = 0
  private readonly register = (job: J): number => {
    const known = this.ordinals.get(job)
    if (known !== undefined) return known
    const ordinal = this.ordinal++
    this.ordinals.set(job, ordinal)
    return ordinal
  }
  constructor(private readonly host: SchedulerAdapter<J>) {}

  /** A click belongs to this active job only. Never transfer it to a
   * replacement job or re-enable a cancelled one. */
  requestRejoin(job: J): void {
    if (job.active && !this.host.cancelled(job)) this.rejoins.add(job)
  }
  hasRejoin(job: J): boolean { return this.rejoins.has(job) || this.checks.get(job)?.rejoin === true }
  clearRejoin(job: J): void {
    this.rejoins.delete(job)
    const check = this.checks.get(job)
    if (check) check.rejoin = false
  }

  get(recipient: string): Readonly<Drain> | undefined { return this.running.get(recipient)?.drain }
  *values(): IterableIterator<Readonly<Drain>> {
    for (const { drain } of this.running.values()) yield drain
    yield* this.reporting
  }

  /** Wait for live drains, including any wakes they schedule. Does not fire parked timers. */
  async waitForIdle(): Promise<void> {
    let failure: PromiseRejectedResult | undefined
    while (this.running.size || this.reporting.size) {
      const results = await Promise.allSettled(Array.from(this.values(), drain => drain.pending))
      failure ??= results.find(result => result.status === 'rejected')
    }
    if (failure) throw failure.reason
  }

  /** Notify each changed job before the next selection. Untargeted wakes
   * read the recipient once at start or reconcile at the batch boundary.
   * With incremental membership the first targeted wake starts empty. */
  schedule(recipient: string, changed?: J): Promise<void> {
    const running = this.running.get(recipient)
    if (running) {
      if (changed) running.changed.add(changed)
      else running.drain.again = true
      return running.drain.pending
    }
    const dirty = new Set<J>()
    if (changed) dirty.add(changed)
    const state = { again: !changed || !this.host.incremental || this.parked.get(recipient) === null, pending: Promise.resolve() }
    state.pending = Promise.resolve().then(async () => {
      const reportFailures: unknown[] = []
      try {
        // A new admission can rebuild the indices on every advance. Keep the
        // fairness count across those snapshots, local to this recipient.
        const turn = { priorities: 0 }
        const ready = this.parked.get(recipient) ?? new ReadyJobs(this.host, recipient, this.register, this.checks)
        this.parked.delete(recipient)
        const snapshot = () => {
          // A synchronous adapter read can notify a change itself. Consume
          // only notifications that preceded this snapshot.
          dirty.clear()
          state.again = false
          ready.rebuild(this.host.jobs(recipient))
        }
        if (state.again) snapshot()
        for (;;) {
          for (const job of dirty) {
            dirty.delete(job)
            // Without a membership index a new object is only a hint. Read
            // the authoritative list before letting it join this recipient.
            if (!this.host.incremental && !ready.knows(job)) {
              snapshot()
              break
            }
            ready.update(job)
          }
          if (dirty.size) continue
          const job = ready.take(turn, dirty)
          if (!job) {
            if (dirty.size) continue
            if (state.again) {
              snapshot()
              continue
            }
            // Only an actual storage barrier retains a queue across drains.
            if (this.host.incremental && ready.pending) this.parked.set(recipient, ready)
            break
          }
          if (this.checks.get(job)?.recipient === recipient) this.checks.delete(job)
          let interrupted = false
          job.requested = false
          job.active = true
          try {
            await this.host.advance(job)
          } catch (error) {
            if (!this.host.cancelled(job)) {
              try { await this.host.failed(job, error) }
              catch (failure) {
                // A timer can release the storage barrier while report awaits.
                // Remember only an interruption the host actually confirmed.
                try { interrupted = !this.host.cancelled(job) && this.host.blocked(job) }
                finally {
                  try { await this.host.report(recipient, failure) }
                  catch (reportError) { reportFailures.push(reportError) }
                }
              }
              interrupted ||= !this.host.cancelled(job) && this.host.blocked(job)
            }
          } finally {
            job.active = false
            const rejoin = this.rejoins.delete(job)
            if (interrupted || rejoin) this.checks.set(job, { recipient, interrupted, rejoin })
          }
          // The active job may have been parked, cancelled or requested
          // again, including while the failure handler was reporting.
          dirty.add(job)
        }
      } catch (error) {
        if (this.host.incremental) this.parked.set(recipient, null)
        // This drain cannot select again. An explicit recovery wake from
        // report() must be able to take a fresh snapshot, even if awaited.
        this.running.delete(recipient)
        this.reporting.add(state)
        try { await this.host.report(recipient, error) }
        catch (reportError) { reportFailures.push(reportError) }
        throw reportFailures.length ? new AggregateError([error, ...reportFailures], 'Scheduler drain failed') : error
      } finally {
        // No asynchronous gap between the final wake check and releasing ownership.
        if (this.running.get(recipient)?.drain === state) this.running.delete(recipient)
        else this.reporting.delete(state)
      }
      if (reportFailures.length) throw new AggregateError(reportFailures, 'Scheduler diagnostics failed')
    })
    this.running.set(recipient, { drain: state, changed: dirty })
    return state.pending
  }
}
