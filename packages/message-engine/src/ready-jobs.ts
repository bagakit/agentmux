import { RoundIndex } from './round-index.js'
import type { ScheduledJob, SchedulerAdapter } from './scheduler.js'

// Bound contention in advances, independent of queue depth and wall time.
const maxPriorityBurst = 8

/** A storage interruption reserves order. Only an accepted wake requests work. */
export type PendingCheck = { recipient: string; interrupted: boolean; rejoin: boolean }

type Entry<J> = {
  job: J
  sequence: number
  ordinal: number
  snapshot: number
  blocked: boolean
  round: number
  priority: boolean
  index: RoundIndex<Entry<J>> | undefined
}

type Turn<J> = {
  priorities: number
  cutoff?: { fence: J; ordinary: number; priority: number } | undefined
}

/** One recipient. A priority job can jump ordinary jobs only before the
 * earliest fence. Comparing priorities pairwise would be non-transitive. */
export class ReadyJobs<J extends ScheduledJob> {
  private readonly ordinary = new RoundIndex<Entry<J>>()
  private readonly priority = new RoundIndex<Entry<J>>()
  private readonly fences = new RoundIndex<Entry<J>>()
  private readonly entries = new WeakMap<J, Entry<J>>()
  private snapshot = 0

  constructor(private readonly host: SchedulerAdapter<J>, private readonly recipient: string,
    private readonly register: (job: J) => number, private readonly checks: WeakMap<J, PendingCheck>) {}

  rebuild(jobs: Iterable<J>): void {
    // Re-enumeration proves membership, but must not change tie order or
    // move a waiting job into another round. Old indices are now invalid.
    const prior = this.snapshot++
    this.ordinary.clear()
    this.priority.clear()
    this.fences.clear()
    for (const job of jobs) this.update(job, prior)
  }

  knows(job: J): boolean { return this.entries.get(job)?.snapshot === this.snapshot }

  get pending(): boolean { return this.ordinary.pending || this.priority.pending || this.fences.pending }

  private removed(job: J): boolean {
    if (this.host.cancelled(job)) return true
    if (!this.host.incremental) return false
    const member = this.host.incremental.has(this.recipient, job)
    if (typeof member !== 'boolean') throw new TypeError('Scheduler membership is unknown')
    return !member
  }

  update(job: J, prior = this.snapshot): void {
    let entry = this.entries.get(job)
    const waiting = entry?.index && entry.snapshot >= prior
    if (entry?.index && entry.snapshot === this.snapshot) entry.index.remove(entry)
    if (entry) entry.index = undefined
    const pending = this.checks.get(job)
    const check = pending?.recipient === this.recipient ? pending : undefined
    if (this.removed(job)) {
      if (check) this.checks.delete(job)
      return
    }
    const blocked = this.host.blocked(job), priority = job.backgroundOrder === 'priority'
    const lane = priority ? this.priority : this.ordinary
    if (!entry) {
      // Equal sequences follow registration order, even for a sleeping job
      // that will only become a barrier after another job starts.
      entry = { job, ordinal: this.register(job), sequence: job.sequence, snapshot: this.snapshot,
        blocked, priority, round: lane.next, index: undefined }
      this.entries.set(job, entry)
    } else {
      // Storage interrupts the original turn. Even if the prefix runs many
      // more rounds, the interrupted job and older tail keep their rank.
      if ((!waiting && !blocked) || priority !== entry.priority) entry.round = lane.next
      entry.priority = priority
      entry.blocked = blocked
      entry.sequence = job.sequence
      entry.snapshot = this.snapshot
    }
    // An unreadable index or a parked timer cannot consume an accepted click.
    if (check?.rejoin && !blocked) {
      job.requested = true
      check.rejoin = false
    }
    if (!job.requested && !blocked) {
      if (check) this.checks.delete(job)
      return
    }
    entry.index = blocked || check?.interrupted || job.continueGate || job.backgroundOrder === 'protected'
      ? this.fences : lane
    entry.index.add(entry)
  }

  take(turn: Turn<J>, changed: ReadonlySet<J>): J | undefined {
    for (;;) {
      const fence = this.fences.first
      const runnable = fence && !fence.blocked && fence.job.requested ? fence.job : undefined
      // Close both admission rounds when the earliest fence becomes runnable.
      // Its existing prefix can finish once. A rejoin cannot extend the prefix.
      // While storage is blocked, keep serving earlier work without a cutoff.
      if (turn.cutoff?.fence !== runnable) {
        turn.cutoff = runnable ? { fence: runnable, ordinary: this.ordinary.next++, priority: this.priority.next++ } : undefined
      }
      const ordinary = this.ordinary.before(fence, turn.cutoff?.ordinary)
      const priority = this.priority.before(fence, turn.cutoff?.priority)
      const head = priority && (!ordinary || turn.priorities < maxPriorityBurst) ? priority : ordinary ?? fence
      if (!head) return
      const { job } = head
      const removed = this.removed(job)
      if (!removed && (this.host.blocked(job) || changed.size)) return
      const lane = head.index!
      lane.remove(head)
      head.index = undefined
      if (removed || !job.requested) continue
      if (head === fence) turn.cutoff = undefined
      else if (head.round === lane.next) lane.next++
      turn.priorities = head === priority && ordinary ? turn.priorities + 1 : 0
      return job
    }
  }
}
