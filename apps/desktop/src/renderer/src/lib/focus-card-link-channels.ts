import { CollaborationBoundsIndex, type CollaborationBounds } from './collaboration-spatial-index'
import type { RelationPoint } from './relation-curve'

export const FOCUS_CARD_LINK_SEPARATION = 2.5

type Direction = 'x' | 'y'
type Section = CollaborationBounds & {
  axis: Direction
  start: RelationPoint
  end: RelationPoint
  cross: Direction
}

function section(a: RelationPoint, b: RelationPoint): Section | undefined {
  const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y)
  const axis = dx >= dy ? 'x' : 'y', cross = axis === 'x' ? 'y' : 'x'
  const [start, end] = a[axis] <= b[axis] ? [a, b] : [b, a]
  // Perpendicular crossings and the diagonal portions of a turn do not use a parallel lane.
  if (end[axis] - start[axis] <= 2 * Math.abs(end[cross] - start[cross])) return
  return { axis, cross, start, end, x: Math.min(a.x, b.x) - FOCUS_CARD_LINK_SEPARATION,
    y: Math.min(a.y, b.y) - FOCUS_CARD_LINK_SEPARATION,
    width: dx + 2 * FOCUS_CARD_LINK_SEPARATION, height: dy + 2 * FOCUS_CARD_LINK_SEPARATION }
}

function crossAt({ axis, cross, start, end }: Section, at: number) {
  return start[cross] + (at - start[axis]) / (end[axis] - start[axis]) * (end[cross] - start[cross])
}

/** Occupancy belongs to the measured, visible routes for this solve. */
export class FocusCardLinkChannels {
  private readonly index = new CollaborationBoundsIndex<Section>([])

  reserve(points: readonly RelationPoint[], origin: { left: number; top: number }) {
    const absolute = points.map(point => ({ x: point.x + origin.left, y: point.y + origin.top }))
    for (let index = 1; index < absolute.length; index++) {
      const span = section(absolute[index - 1]!, absolute[index]!)
      if (span) this.index.add(span)
    }
  }

  overlap(points: readonly RelationPoint[], bounds: CollaborationBounds) {
    const neighbors = this.index.query(bounds)
    if (!neighbors.length) return 0
    let crowded = 0
    for (let index = 1; index < points.length; index++) {
      const span = section(points[index - 1]!, points[index]!)
      if (!span) continue
      const { axis, start, end } = span
      for (const other of neighbors) {
        if (other.axis !== axis) continue
        const from = Math.max(start[axis], other.start[axis]), to = Math.min(end[axis], other.end[axis])
        if (from >= to) continue
        const middle = (from + to) / 2
        const gap = Math.abs(crossAt(span, middle) - crossAt(other, middle))
        crowded += (to - from) * Math.max(0, 1 - gap / FOCUS_CARD_LINK_SEPARATION)
      }
    }
    return crowded
  }
}
