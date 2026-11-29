/** One horizontal target budget for both consumers; glyphs remain 16px. */
export const TIMELINE_MARKER_SIZE = 20
export const TIMELINE_MARKER_HEIGHT = 24
export const TIMELINE_MARKER_MAX_OFFSET = TIMELINE_MARKER_SIZE / 2

export type TimelineMarker<T> = { fraction: number; member: T }
export type TimelineMarkerGroup<T> = { fraction: number; anchorFraction: number; members: T[] }

/** Disposable screen geometry. Fractions and member records are never rewritten. */
export function layoutTimelineMarkers<T>(markers: readonly TimelineMarker<T>[], width: number): TimelineMarkerGroup<T>[] {
  if (!Number.isFinite(width) || width <= 0 || markers.some(mark => !Number.isFinite(mark.fraction))) {
    return markers.map(mark => ({ fraction: mark.fraction, anchorFraction: mark.fraction, members: [mark.member] }))
  }
  const half = Math.min(TIMELINE_MARKER_SIZE / 2, width / 2)
  const positioned = markers.map((mark, index) => ({ ...mark, index, raw: Math.max(0, Math.min(width, mark.fraction * width)),
    center: Math.max(half, Math.min(width - half, mark.fraction * width)) }))
    .sort((a, b) => a.center - b.center || a.index - b.index)
  const blocks: typeof positioned[] = []
  for (const mark of positioned) {
    const block = blocks.at(-1)
    // Even maximal local movement cannot collide across this empty gap.
    if (block && mark.center - block.at(-1)!.center < TIMELINE_MARKER_SIZE + 2 * TIMELINE_MARKER_MAX_OFFSET) block.push(mark)
    else blocks.push([mark])
  }
  const output: TimelineMarkerGroup<T>[] = []
  for (const block of blocks) {
    if (!block.some((mark, i) => i > 0 && mark.center - block[i - 1]!.center < TIMELINE_MARKER_SIZE)) {
      for (const mark of block) output.push({ fraction: mark.center / width, anchorFraction: mark.fraction, members: [mark.member] })
      continue
    }
    // Adjacent merges always leave contiguous ranges in screen order. Removing
    // a start extends its left neighbour without touching pending records.
    const starts: number[] = [], centers: number[] = [], closest: number[] = []
    const anchor = (index: number) => block[starts[index]!]!
    const gap = (index: number) => anchor(index).center - anchor(index - 1).center
    for (let next = 0; next < block.length; next++) {
      starts.push(next)
      while (centers.length < starts.length) {
        const index = centers.length, mark = anchor(index)
        const left = Math.max(half, mark.raw - TIMELINE_MARKER_MAX_OFFSET)
        const right = Math.min(width - half, mark.raw + TIMELINE_MARKER_MAX_OFFSET)
        const center = Math.max(left, index ? centers[index - 1]! + TIMELINE_MARKER_SIZE : left)
        // Store the right index of each prefix's closest pair. On a tie
        // the newest pair wins. Only the suffix after a merge is rebuilt.
        let remove = index
        if (index > 1) {
          const previous = closest[index - 1]!
          if (gap(previous) < gap(index)) remove = previous
        }
        if (center <= right) {
          centers.push(center)
          closest[index] = remove
          continue
        }
        starts.splice(remove, 1)
        centers.length = remove
      }
    }
    // Centre the feasible local arrangement near its actual event anchors.
    const shifts = starts.map((start, index) => block[start]!.center - centers[index]!).sort((a, b) => a - b)
    const middle = Math.floor(shifts.length / 2)
    const preferred = shifts.length % 2 ? shifts[middle]! : (shifts[middle - 1]! + shifts[middle]!) / 2
    const slack = starts.reduce((min, start, index) =>
      Math.min(min, Math.min(width - half, block[start]!.raw + TIMELINE_MARKER_MAX_OFFSET) - centers[index]!), Infinity)
    const shift = Math.max(0, Math.min(slack, preferred))
    starts.forEach((start, index) => {
      const end = starts[index + 1] ?? block.length
      const members = end === start + 1 ? [block[start]!.member]
        : block.slice(start, end).sort((a, b) => a.index - b.index).map(entry => entry.member)
      output.push({ fraction: (centers[index]! + shift) / width, anchorFraction: block[start]!.fraction, members })
    })
  }
  return output
}
