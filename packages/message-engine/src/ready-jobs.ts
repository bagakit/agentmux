import type { ScheduledJob, SchedulerAdapter } from './scheduler.js'

// Bound contention in advances, independent of queue depth and wall time.
const maxPriorityBurst = 8

type Entry<J> = {
  job: J
  sequence: number
  ordinal: number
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
  private readonly ordinary: Entry<J>[] = []
  private readonly priority: Entry<J>[] = []
  private readonly fences: Entry<J>[] = []
  private readonly entries = new WeakMap<J, Entry<J>>()
  private ordinal = 0

  constructor(private readonly host: SchedulerAdapter<J>, private readonly recipient: string, jobs: Iterable<J>) {
    for (const job of jobs) this.update(job)
  }

  knows(job: J): boolean { return this.entries.has(job) }

  get pending(): boolean { return !!(this.ordinary.length || this.priority.length || this.fences.length) }

  private removed(job: J): boolean {
    return this.host.cancelled(job) || !!this.host.incremental && this.host.incremental.has(this.recipient, job) !== true
  }

  update(job: J): void {
    let entry = this.entries.get(job)
    if (entry && entry.index >= 0) remove(entry)
    if (this.removed(job)) return
    if (!entry) {
      // Equal sequences follow registration order, even for a sleeping job
      // that will only become a barrier after another job starts.
      entry = { job, ordinal: this.ordinal++, sequence: job.sequence, heap: this.ordinary, index: -1 }
      this.entries.set(job, entry)
    } else entry.sequence = job.sequence
    const blocked = this.host.blocked(job)
    if (!job.requested && !blocked) return
    entry.heap = blocked || job.continueGate || job.backgroundOrder === 'protected' ? this.fences :
      job.backgroundOrder === 'priority' ? this.priority : this.ordinary
    insertAt(entry.heap, entry.heap.length, entry)
  }

  take(turn: { priorities: number }): J | undefined {
    for (;;) {
      const fence = this.fences[0], priority = this.priority[0], ordinary = this.ordinary[0]
      const canPrioritize = priority && (!fence || earlier(priority, fence))
      const canServeOrdinary = ordinary && (!fence || earlier(ordinary, fence))
      const head = canPrioritize && (!canServeOrdinary || turn.priorities < maxPriorityBurst) ? priority :
        canServeOrdinary ? ordinary : fence
      if (!head) return
      const { job } = head
      if (this.removed(job)) { remove(head); continue }
      if (this.host.blocked(job)) return
      remove(head)
      if (!job.requested) continue
      turn.priorities = head === priority && canServeOrdinary ? turn.priorities + 1 : 0
      return job
    }
  }
}
