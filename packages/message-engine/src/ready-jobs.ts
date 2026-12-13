import type { ScheduledJob, SchedulerAdapter } from './scheduler.js'

// Bound contention in advances, independent of queue depth and wall time.
const maxPriorityBurst = 8

type Entry<J> = {
  job: J
  sequence: number
  ordinal: number
  snapshot: number
  round: Entry<J>[]
  heap: Entry<J>[]
  index: number
}

function earlier<J>(a: Entry<J>, b: Entry<J>): boolean {
  return a.sequence < b.sequence || a.sequence === b.sequence && a.ordinal < b.ordinal
}

function place<J>(heap: Entry<J>[], index: number, entry: Entry<J>): void {
  entry.index = index
  heap[index] = entry
}

// Indexed heaps allow cancellation and reprioritization without searching for
// the old entry or retaining stale copies under long bursts of updates.
function insertAt<J>(heap: Entry<J>[], index: number, entry: Entry<J>): void {
  while (index > 0) {
    const parent = (index - 1) >>> 1
    if (!earlier(entry, heap[parent]!)) break
    place(heap, index, heap[parent]!)
    index = parent
  }
  place(heap, index, entry)
}

function remove<J>(entry: Entry<J>): void {
  const heap = entry.heap, last = heap.pop()!
  let index = entry.index
  entry.index = -1
  if (last === entry) return
  while (2 * index + 1 < heap.length) {
    let child = 2 * index + 1
    if (child + 1 < heap.length && earlier(heap[child + 1]!, heap[child]!)) child++
    if (!earlier(heap[child]!, last)) break
    place(heap, index, heap[child]!)
    index = child
  }
  insertAt(heap, index, last)
}

/** One recipient. A priority job can jump ordinary jobs only before the
 * earliest fence. Comparing priorities pairwise would be non-transitive. */
export class ReadyJobs<J extends ScheduledJob> {
  // Close each ordinary round on its first selection. New requests and
  // reentries cannot displace a peer still waiting in the current round.
  private ordinary: Entry<J>[] = []
  private next: Entry<J>[] = []
  private readonly priority: Entry<J>[] = []
  private readonly fences: Entry<J>[] = []
  private readonly entries = new WeakMap<J, Entry<J>>()
  private snapshot = 0

  constructor(private readonly host: SchedulerAdapter<J>, private readonly recipient: string,
    private readonly register: (job: J) => number) {}

  rebuild(jobs: Iterable<J>): void {
    // Re-enumeration proves membership, but must not change tie order or
    // move a waiting job into another round. Old indices are now invalid.
    const prior = this.snapshot++
    this.ordinary.length = this.next.length = this.priority.length = this.fences.length = 0
    for (const job of jobs) this.update(job, prior)
  }

  knows(job: J): boolean { return this.entries.get(job)?.snapshot === this.snapshot }

  get pending(): boolean { return !!(this.ordinary.length || this.next.length || this.priority.length || this.fences.length) }

  private removed(job: J): boolean {
    if (this.host.cancelled(job)) return true
    if (!this.host.incremental) return false
    const member = this.host.incremental.has(this.recipient, job)
    if (typeof member !== 'boolean') throw new TypeError('Scheduler membership is unknown')
    return !member
  }

  update(job: J, prior = this.snapshot): void {
    let entry = this.entries.get(job)
    const waiting = entry && entry.index >= 0 && entry.snapshot >= prior && entry.heap !== this.priority
    if (entry && entry.snapshot === this.snapshot && entry.index >= 0) remove(entry)
    if (this.removed(job)) return
    if (!entry) {
      // Equal sequences follow registration order, even for a sleeping job
      // that will only become a barrier after another job starts.
      entry = { job, ordinal: this.register(job), sequence: job.sequence, snapshot: this.snapshot,
        heap: this.next, round: this.next, index: -1 }
      this.entries.set(job, entry)
    } else {
      entry.sequence = job.sequence
      entry.snapshot = this.snapshot
      entry.index = -1
    }
    const blocked = this.host.blocked(job)
    if (!job.requested && !blocked) return
    // A storage failure interrupts the original turn. Releasing the fence
    // must restore its place relative to peers, unlike a fresh reentry.
    if (blocked || job.continueGate || job.backgroundOrder === 'protected') entry.heap = this.fences
    else if (job.backgroundOrder === 'priority') entry.heap = this.priority
    else {
      if (!waiting) entry.round = this.next
      entry.heap = entry.round
    }
    insertAt(entry.heap, entry.heap.length, entry)
  }

  take(turn: { priorities: number }, changed: ReadonlySet<J>): J | undefined {
    for (;;) {
      const fence = this.fences[0], priority = this.priority[0]
      const current = this.ordinary[0], next = this.next[0]
      const ordinary = current && (!fence || earlier(current, fence)) ? current :
        next && (!fence || earlier(next, fence)) ? next : undefined
      const head = priority && (!fence || earlier(priority, fence)) &&
        (!ordinary || turn.priorities < maxPriorityBurst) ? priority : ordinary ?? fence
      if (!head) return
      const { job } = head
      if (this.removed(job)) { remove(head); continue }
      if (this.host.blocked(job) || changed.size) return
      remove(head)
      if (!job.requested) continue
      if (head.heap === this.next) {
        const prior = this.ordinary
        this.ordinary = this.next
        this.next = prior
      }
      turn.priorities = head === priority && ordinary ? turn.priorities + 1 : 0
      return job
    }
  }
}
