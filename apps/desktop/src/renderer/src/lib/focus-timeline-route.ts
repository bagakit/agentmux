import { FOCUS_RELATION_ARROW_LENGTH } from './focus-card-link-path'
import { relationPathData, relationTerminal, type RelationSegment } from './relation-curve'

export type TimelineObstacle = { left: number; right: number }

const shoulder = FOCUS_RELATION_ARROW_LENGTH + 2
const radius = 5

// Choose one straight crossing for all intervening rows. The 8px inset
// outside either end of the scale is available even with full-width work.
function crossing(x: number, left: number, right: number, prefer: number, occupied: TimelineObstacle[]) {
  let before = x - shoulder - radius, after = x + shoulder + radius
  occupied.sort((a, b) => a.left - b.left)
  for (const box of occupied) {
    if (box.left - radius > after) break
    if (box.right + radius > after) after = box.right + radius
  }
  for (let i = occupied.length - 1; i >= 0; i--) {
    const box = occupied[i]!
    if (box.left - radius <= before && before < box.right + radius) before = box.left - radius
  }
  // Keep short turns inside the time surface. Use the extra inset only
  // for a row that actually reaches the boundary.
  if (x - left < shoulder + radius + 2) return after
  if (right - x < shoulder + radius + 2) return before
  const difference = (after - x) - (x - before)
  return Math.abs(difference) < 1 ? (prefer > 0 ? after : before) : difference < 0 ? after : before
}

// Only the stem moves. Both tips remain at the event time. Approach the
// receiving clip at an angle so the arrow points into it, not along its edge.
export function timelineClipRoute(x: number, from: number, to: number, left: number, right: number,
  message: boolean, occupied: TimelineObstacle[], targetSeam?: number) {
  const outgoing = { x, y: from }, incoming = { x, y: to }
  const dy = Math.sign(to - from), height = Math.abs(to - from)
  const stem = crossing(x, left, right, message ? 1 : -1, occupied)
  const side = Math.sign(stem - x)
  const join = x + side * shoulder, inset = dy * Math.min(3.5, height / 3)
  // A receipt can sit above the captions of its neighbours. Finish the
  // horizontal run in the seam, then turn toward that receipt alone.
  const head = { x: join, y: targetSeam ?? to - inset }
  const segments: RelationSegment[] = []
  if (Math.abs(head.y - from) < 2 * radius + Math.abs(inset)) {
    segments.push({ end: head, controls: [{ x: x + side * 17, y: from }, { x: x + side * 17, y: head.y - dy * 2 }] })
  } else {
    const corner = stem - side * radius
    const first = from + inset, last = head.y
    const step = dy * radius
    segments.push({ end: { x: join, y: first } })
    if (corner !== join) segments.push({ end: { x: corner, y: first } })
    segments.push(
      { end: { x: stem, y: first + step }, controls: [{ x: stem - side * 2, y: first }, { x: stem, y: first + dy * 2 }] },
      { end: { x: stem, y: last - step } },
      { end: { x: corner, y: last }, controls: [{ x: stem, y: last - dy * 2 }, { x: stem - side * 2, y: last }] })
    if (corner !== join) segments.push({ end: head })
  }
  segments.push({ end: incoming })
  return {
    outgoing, incoming, path: relationPathData(outgoing, segments),
    terminals: message ? relationTerminal(outgoing, segments, shoulder, false) : '',
    length: height + 2 * Math.abs(stem - x),
    bounds: { x: Math.min(stem, x) - 5, y: Math.min(from, to) - 5, width: Math.abs(stem - x) + 10, height: height + 10 }
  }
}
