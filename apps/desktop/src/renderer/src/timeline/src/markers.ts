/** Horizontal hit target and vertical lane budget in CSS pixels. */
export const TIMELINE_MARKER_SIZE = 20
export const TIMELINE_MARKER_HEIGHT = 24
export const TIMELINE_MARKER_MAX_OFFSET = TIMELINE_MARKER_SIZE / 2

export type TimelineMarker<T> = { fraction: number; member: T }
export type TimelineMarkerGroup<T> = { fraction: number; anchorFraction: number; members: T[] }

/** Disposable screen geometry. Fractions and member records are never rewritten. */
export function layoutTimelineMarkers<T>(markers: readonly TimelineMarker<T>[], width: number): TimelineMarkerGroup<T>[] {
  const unplaced = () => markers.map(({ fraction, member }) => ({ fraction, anchorFraction: fraction, members: [member] }))
  if (!Number.isFinite(width) || width <= 0 || !markers.length) return unplaced()
  const half = Math.min(TIMELINE_MARKER_SIZE / 2, width / 2)
  // There is only room for one target. Its anchor is the first leftmost
  // clamped centre, which can differ from both the first and earliest event.
  if (width < 2 * TIMELINE_MARKER_SIZE && half <= width - half) {
    const members: T[] = []
    let first = Infinity, anchorFraction = 0
    for (const { fraction, member } of markers) {
      if (!Number.isFinite(fraction)) return unplaced()
      const center = Math.max(half, Math.min(width - half, fraction * width))
      if (center < first) {
        first = center
        anchorFraction = fraction
      }
      members.push(member)
    }
    return [{ fraction: first / width, anchorFraction, members }]
  }

  let separated = true
  const positioned: { fraction: number; index: number; raw: number; center: number }[] = []
  for (const { fraction } of markers) {
    if (!Number.isFinite(fraction)) return unplaced()
    const raw = Math.max(0, Math.min(width, fraction * width))
    const center = Math.max(half, Math.min(width - half, raw))
    if (positioned.length && center - positioned[positioned.length - 1]!.center < TIMELINE_MARKER_SIZE) separated = false
    positioned.push({ fraction, index: positioned.length, raw, center })
  }
  // Most zoom frames already arrive in screen order with enough space.
  // They need neither a sort nor a collision scan.
  if (separated) return positioned.map(({ center, fraction, index }) =>
    ({ fraction: center / width, anchorFraction: fraction, members: [markers[index]!.member] }))
  positioned.sort((a, b) => a.center - b.center || a.index - b.index)
  const output: TimelineMarkerGroup<T>[] = []
  // Adjacent merges leave contiguous screen ranges. Route only merged
  // records through an index so we never need to sort their members again.
  let destinations: T[][] | undefined
  const append = (from: number, to: number, center: number) => {
    const first = positioned[from]!
    let members: T[]
    if (to === from + 1) members = [markers[first.index]!.member]
    else {
      members = []
      destinations ??= new Array<T[]>(markers.length)
      for (let i = from; i < to; i++) destinations[positioned[i]!.index] = members
    }
    output.push({ fraction: center / width, anchorFraction: first.fraction, members })
  }

  for (let from = 0, end = 0; from < positioned.length; from = end) {
    let crowded = false
    for (end = from + 1; end < positioned.length; end++) {
      const distance = positioned[end]!.center - positioned[end - 1]!.center
      // Maximal local movement cannot collide across this empty gap.
      if (distance >= TIMELINE_MARKER_SIZE + 2 * TIMELINE_MARKER_MAX_OFFSET) break
      if (distance < TIMELINE_MARKER_SIZE) crowded = true
    }
    if (!crowded) {
      for (let i = from; i < end; i++) append(i, i + 1, positioned[i]!.center)
      continue
    }
    // Removing a start extends its left neighbour without touching pending records.
    const starts: number[] = [], centers: number[] = [], closest: number[] = []
    const lastCenter = positioned[end - 1]!.center
    const anchor = (index: number) => positioned[starts[index]!]!
    const gap = (index: number) => anchor(index).center - anchor(index - 1).center
    for (let next = from; next < end; next++) {
      starts.push(next)
      while (centers.length < starts.length) {
        const index = centers.length, mark = anchor(index)
        const left = Math.max(half, mark.raw - TIMELINE_MARKER_MAX_OFFSET)
        const right = Math.min(width - half, mark.raw + TIMELINE_MARKER_MAX_OFFSET)
        const center = Math.max(left, index ? centers[index - 1]! + TIMELINE_MARKER_SIZE : left)
        // Merging earlier helps only if each subsequent anchor can use
        // its predecessor's slot. Otherwise start a new choice here.
        // Prefer the nearest feasible pair, breaking ties toward the newest.
        let remove = index
        if (index > 1 && left <= centers[index - 1]!) {
          const previous = closest[index - 1]!
          if (gap(previous) < gap(index)) remove = previous
        }
        if (center <= right) {
          centers.push(center)
          closest[index] = remove
          continue
        }
        // At the end there are no future slots to protect. Walk the
        // remaining slack backwards once, including at the clipped edge.
        if (mark.center === lastCenter && positioned[next - 1]!.center !== lastCenter) {
          for (let i = index, limit = right; i > 1; i--, limit -= TIMELINE_MARKER_SIZE) {
            if (limit < half || anchor(i).raw - TIMELINE_MARKER_MAX_OFFSET > limit) break
            if (gap(i - 1) < gap(remove)) remove = i - 1
          }
        }
        if (remove === starts.length - 1) starts.pop()
        else {
          starts.splice(remove, 1)
          centers.length = remove
        }
      }
    }
    // A merge can leave all remaining anchors clear, even at an edge.
    if (starts.every((_, i) => !i || gap(i) >= TIMELINE_MARKER_SIZE)) {
      for (let i = 0; i < starts.length; i++) append(starts[i]!, starts[i + 1] ?? end, anchor(i).center)
      continue
    }
    // Centre the feasible local arrangement near its actual event anchors.
    const shifts = starts.map((start, index) => positioned[start]!.center - centers[index]!).sort((a, b) => a - b)
    const middle = Math.floor(shifts.length / 2)
    const preferred = shifts.length % 2 ? shifts[middle]! : (shifts[middle - 1]! + shifts[middle]!) / 2
    const slack = starts.reduce((min, start, index) =>
      Math.min(min, Math.min(width - half, positioned[start]!.raw + TIMELINE_MARKER_MAX_OFFSET) - centers[index]!), Infinity)
    const shift = Math.max(0, Math.min(slack, preferred))
    for (let i = 0; i < starts.length; i++) append(starts[i]!, starts[i + 1] ?? end, centers[i]! + shift)
  }
  if (destinations) {
    for (let i = 0; i < markers.length; i++) destinations[i]?.push(markers[i]!.member)
  }
  return output
}
