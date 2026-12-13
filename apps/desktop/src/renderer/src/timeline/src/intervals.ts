/** A snapshot of inclusive time ranges. Matches keep input order and object identity. */
export interface TimelineIntervalIndex<T> {
  intersects(window: { start: number; end: number }): boolean
  query(window: { start: number; end: number }): T[]
}

/**
 * Index endpoints once per data revision. Adjacent leaves share a bounding
 * range, so a query can skip whole runs without sorting the caller's data.
 * Chronological, disjoint intervals take O(log n + matches) to query.
 * Interleaved or deeply overlapping ranges can require O(n) visits.
 */
export function createTimelineIntervalIndex<T>(
  records: readonly T[], startOf: (record: T) => number, endOf: (record: T) => number
): TimelineIntervalIndex<T> {
  const items = records.slice()
  let base = 1
  while (base < items.length) base *= 2
  const starts = new Float64Array(2 * base).fill(Infinity)
  const ends = new Float64Array(2 * base).fill(-Infinity)
  for (let i = 0; i < items.length; i++) {
    const start = startOf(items[i]!), end = endOf(items[i]!)
    if (!Number.isFinite(start) || !(end >= start)) throw new RangeError('Invalid interval at index ' + i)
    starts[base + i] = start
    ends[base + i] = end
  }
  for (let i = base - 1; i > 0; i--) {
    starts[i] = Math.min(starts[i * 2]!, starts[i * 2 + 1]!)
    ends[i] = Math.max(ends[i * 2]!, ends[i * 2 + 1]!)
  }
  function search({ start, end }: { start: number; end: number }, result?: T[]) {
    function visit(node: number): boolean {
      if (starts[node]! > end || ends[node]! < start) return false
      if (node < base) return visit(node * 2) || visit(node * 2 + 1)
      // A presence query stops at the first hit. Collection visits both sides.
      if (!result) return true
      result.push(items[node - base]!)
      return false
    }
    return Number.isFinite(start) && Number.isFinite(end) && start <= end && visit(1)
  }
  return {
    intersects: window => search(window),
    query(window) {
      const result: T[] = []
      search(window, result)
      return result
    }
  }
}
