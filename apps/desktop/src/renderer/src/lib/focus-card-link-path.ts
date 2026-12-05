import { FOCUS_CARD_LINK_SEPARATION, type FocusCardLinkChannels } from './focus-card-link-channels'
import { interpolateRelationPoint as mix, relationCubicPoint, relationPathData, relationTerminal, type RelationPoint as Point, type RelationSegment as Segment } from './relation-curve'
import { CollaborationBoundsIndex, type CollaborationBounds } from './collaboration-spatial-index'

export type CardLinkBox = Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom'>
type Port = { tip: Point; normal: Point }
type RoutePort = Port & { join: Point }
type Arrival = RoutePort & { approachLength: number; approachCost: number; control(reach: number): Point }
export type CardPortSide = 'bottom' | 'left' | 'right'
type Endpoint = { rect: CardLinkBox; badge: Point; sides: readonly CardPortSide[] }
export type CardLinkGeometry = {
  from: Endpoint
  to: Endpoint
  radius: number
  bidirectional: boolean
  dashed: boolean
}
type CardLinkInput = CardLinkGeometry & {
  origin: CardLinkBox
  view: CardLinkBox
  obstacles: FocusCardLinkObstacles
  channels?: FocusCardLinkChannels | undefined
}

export const FOCUS_RELATION_ARROW_LENGTH = 8
export const FOCUS_RELATION_ARROW_HEIGHT = 6
const arrowClearance = FOCUS_RELATION_ARROW_LENGTH + 2

const distance = (a: Point, b: Point) => Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2)
const contains = (box: CardLinkBox, point: Point) => point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom
const clamp = (value: number, start: number, end: number) => Math.max(start, Math.min(end, value))
const outward = ({ tip, normal }: Port, reach: number): Point => ({ x: tip.x + normal.x * reach, y: tip.y + normal.y * reach })
const fromJoin = ({ join, normal }: RoutePort, reach: number) => outward({ tip: join, normal }, reach)

function arrowFits({ tip, normal }: Port, view: CardLinkBox) {
  const tail = outward({ tip, normal }, FOCUS_RELATION_ARROW_LENGTH), half = FOCUS_RELATION_ARROW_HEIGHT / 2
  return contains(view, { x: tail.x - half * normal.y, y: tail.y - half * normal.x }) &&
    contains(view, { x: tail.x + half * normal.y, y: tail.y + half * normal.x })
}

function badgePort(badge: Point, side: CardPortSide, radius: number): Port {
  return side === 'bottom'
    ? { tip: { x: badge.x, y: badge.y + radius }, normal: { x: 0, y: 1 } }
    : { tip: { x: badge.x + (side === 'left' ? -radius : radius), y: badge.y }, normal: { x: side === 'left' ? -1 : 1, y: 0 } }
}

// Score the painted curve rather than giving a straight corner a clear route it never paints.
function sampledRoute(start: Point, segments: readonly Segment[]) {
  const points = [start]
  for (const { end, controls } of segments) {
    if (controls) {
      const from = points.at(-1)!, [first, second] = controls
      for (let step = 1; step < 12; step++) {
        points.push(relationCubicPoint([from, first, second, end], step / 12))
      }
    }
    points.push(end)
  }
  return points
}

function insideFraction(a: Point, b: Point, box: CardLinkBox) {
  if (Math.max(a.x, b.x) <= box.left || Math.min(a.x, b.x) >= box.right ||
      Math.max(a.y, b.y) <= box.top || Math.min(a.y, b.y) >= box.bottom) return 0
  let start = 0, end = 1
  for (const [from, to, min, max] of [[a.x, b.x, box.left, box.right], [a.y, b.y, box.top, box.bottom]] as const) {
    if (from === to) continue
    const first = (min - from) / (to - from), second = (max - from) / (to - from)
    start = Math.max(start, Math.min(first, second))
    end = Math.min(end, Math.max(first, second))
    if (end <= start) return 0
  }
  return end - start
}

function roundTurns(points: readonly Point[], arrival: Arrival): Segment[] | null {
  const route: Point[] = []
  for (const point of points) {
    const previous = route.at(-1), before = route.at(-2)
    if (previous && distance(previous, point) === 0) continue
    if (before && previous && (before.x === previous.x && previous.x === point.x || before.y === previous.y && previous.y === point.y)) {
      if (distance(before, point) < distance(before, previous) + distance(previous, point)) return null
      route.pop()
    }
    route.push(point)
  }
  const segments: Segment[] = []
  for (let index = 1; index < route.length - 1; index++) {
    const point = route[index]!, before = route[index - 1]!, after = route[index + 1]!
    const incoming = distance(before, point), outgoing = distance(point, after)
    const radius = Math.min(14, incoming / 2, outgoing / 2)
    const entry = mix(point, before, radius / incoming)
    if (index === route.length - 2) {
      // Finish the turn at the base of the arrow, tangent to its straight stem.
      segments.push({ end: entry }, { end: after, controls: [mix(entry, point, .55), arrival.control(outgoing * .55)] })
      return segments
    }
    const exit = mix(point, after, radius / outgoing)
    segments.push({ end: entry }, { end: exit, controls: [mix(entry, point, .55), mix(exit, point, .55)] })
  }
  const end = route.at(-1)!, start = route[0]!
  return [{ end, controls: [mix(start, end, 1 / 3), arrival.control(distance(start, end) / 3)] }]
}

/** Prefer space around the cards, with stronger protection for the text than for the card edges. */
type IndexedBox = CollaborationBounds & { box: CardLinkBox; content: boolean }
const indexedBox = (box: CardLinkBox, content: boolean): IndexedBox => ({
  x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top, box, content
})

/** Share the broad phase with Map; keep Cards' measured scroll-space obstacles. */
export class FocusCardLinkObstacles {
  private index: CollaborationBoundsIndex<IndexedBox>

  constructor(surfaces: readonly CardLinkBox[], content: readonly CardLinkBox[]) {
    this.index = new CollaborationBoundsIndex([
      ...surfaces.map(box => indexedBox(box, false)), ...content.map(box => indexedBox(box, true))
    ])
  }

  near(bounds: CardLinkBox) {
    const overlaps = this.index.query(indexedBox(bounds, false))
    return { content: overlaps.filter(item => item.content).map(item => item.box),
      surfaces: overlaps.filter(item => !item.content).map(item => item.box) }
  }
}

/** Candidate lane centers between facing card edges in the current viewport. */
function gutterRails(rails: readonly number[], surfaces: readonly CardLinkBox[], view: CardLinkBox, from: CardLinkBox, to: CardLinkBox, axis: 'x' | 'y') {
  const [low, high, acrossLow, acrossHigh] = axis === 'x'
    ? ['left', 'right', 'top', 'bottom'] as const : ['top', 'bottom', 'left', 'right'] as const
  const start = (from[acrossLow] + from[acrossHigh]) / 2, end = (to[acrossLow] + to[acrossHigh]) / 2
  const positions = new Set<number>()
  const gaps: [number, number][] = []
  const facing = surfaces.slice().sort((a, b) => a[low] - b[low])
  for (const fraction of [.15, .5, .85]) {
    const sample = start + (end - start) * fraction
    let previous: number | undefined
    for (const box of facing) {
      if (sample < box[acrossLow] || sample > box[acrossHigh]) continue
      if (previous !== undefined && box[low] > previous) {
        const leading = Math.max(previous, view[low]), trailing = Math.min(box[low], view[high])
        const width = trailing - leading
        // Keep the 3.25px underlay inside the gap. The visible strokes need
        // their own separation even when the background underlays touch.
        if (width >= 3.25 && width <= 24) {
          gaps.push([leading, trailing])
          const center = (leading + trailing) / 2
          const count = Math.floor((width - 3.25) / FOCUS_CARD_LINK_SEPARATION) + 1
          for (let lane = 0; lane < count; lane++) positions.add(center + (lane - (count - 1) / 2) * FOCUS_CARD_LINK_SEPARATION)
        }
      }
      previous = Math.max(previous ?? box[high], box[high])
    }
  }
  const center = (from[low] + from[high] + to[low] + to[high]) / 4
  const lanes = [...positions].sort((a, b) => Math.abs(a - center) - Math.abs(b - center) || a - b).slice(0, 16)
  // A legacy rail down the middle of a narrow gutter would split its capacity
  // in half. Use the lane positions even when no other visible path got there yet.
  return [...new Set([...lanes, ...rails.filter(rail => !gaps.some(([low, high]) => rail >= low && rail <= high))])]
}

export type FocusCardLink = { path: string; length: number; terminals: string; bounds: CollaborationBounds; samples: readonly Point[] }
export function focusCardLink(input: CardLinkInput): FocusCardLink | null {
  const { origin, view, obstacles, channels, radius, bidirectional } = input
  const from = input.from.rect, to = input.to.rect
  // Keep rail centres inside the visible stroke area, including when a longer approach is clipped.
  const inView = (point: Point) => ({
    x: clamp(point.x, view.left + 1, view.right - 1),
    y: clamp(point.y, view.top + 1, view.bottom - 1)
  })
  // The card owns which sides are exposed. Every arrow occupies its entire straight stem.
  const ports = ({ badge, sides }: Endpoint, arrowed: boolean): RoutePort[] => sides
    .map(side => badgePort(badge, side, radius))
    .filter(port => arrowed ? arrowFits(port, view) : contains(view, outward(port, 1)))
    .map(port => ({ ...port, join: arrowed ? outward(port, FOCUS_RELATION_ARROW_LENGTH) : port.tip }))
  const starts = ports(input.from, bidirectional)
  const near = (bounds: CardLinkBox) => {
    const { surfaces, content } = obstacles.near(bounds)
    const canOverlap = (box: CardLinkBox) => box.left < bounds.right && box.right > bounds.left && box.top < bounds.bottom && box.bottom > bounds.top
    for (const box of [from, to]) if (!surfaces.includes(box) && canOverlap(box)) surfaces.push(box)
    return { surfaces, content }
  }
  const arrival = (entry: RoutePort): Arrival => {
    const { tip } = entry
    const approach = inView(fromJoin(entry, arrowClearance))
    const approachLength = distance(entry.join, approach)
    // A little overlap is acceptable along the route. At the arrow it can make the stem look disconnected.
    const vicinity = { left: Math.min(approach.x, tip.x) - 1, right: Math.max(approach.x, tip.x) + 1,
      top: Math.min(approach.y, tip.y) - 1, bottom: Math.max(approach.y, tip.y) + 1 }
    const overlap = near(vicinity).surfaces.reduce((total, box) => total + insideFraction(approach, tip, box), 0) * distance(tip, approach)
    return { ...entry, approachLength, approachCost: (arrowClearance - approachLength) * 3 + overlap * 3,
      control: reach => inView(fromJoin(entry, reach)) }
  }
  const ends = ports(input.to, true).map(arrival)
  let best: { start: Point; segments: Segment[]; points: readonly Point[]; length: number; clearCurve: boolean } | undefined, bestScore = Infinity
  const consider = (departure: RoutePort, end: Arrival, connector: Segment[], detourCost = 0) => {
    const { tip: start } = departure
    const { tip, approachCost } = end
    const chord = distance(start, tip)
    if (chord < FOCUS_RELATION_ARROW_LENGTH || chord + detourCost + approachCost >= bestScore) return
    // Both direct and detoured candidates are scored with the same painted arrow segments.
    if (detourCost) {
      // Each curve is at least as long as the chord between its endpoints.
      let minimum = detourCost + approachCost + FOCUS_RELATION_ARROW_LENGTH * (bidirectional ? 2 : 1)
      let point = departure.join
      for (const segment of connector) {
        minimum += distance(point, segment.end)
        if (minimum >= bestScore) return
        point = segment.end
      }
    }
    const segments = bidirectional ? [{ end: departure.join }, ...connector, { end: tip }] : [...connector, { end: tip }]
    const points = sampledRoute(start, segments)
    let length = 0, extent = 0
    let { x: left, y: top } = start, right = left, bottom = top
    for (let index = 1; index < points.length; index++) {
      const previous = points[index - 1]!, point = points[index]!
      length += distance(previous, point)
      left = Math.min(left, point.x); right = Math.max(right, point.x)
      top = Math.min(top, point.y); bottom = Math.max(bottom, point.y)
      extent = Math.max(extent, Math.abs((tip.x - start.x) * (point.y - start.y) - (tip.y - start.y) * (point.x - start.x)) / chord)
    }
    const score = length + detourCost + Math.max(0, 6 - extent) * 6 + approachCost
    if (score >= bestScore) return
    // The exact scorer uses these same sampled segments, all within these bounds.
    const { content, surfaces: nearbySurfaces } = near({ left, top, right, bottom })
    let overlap = 0
    for (let index = 1; index < points.length; index++) {
      const previous = points[index - 1]!, point = points[index]!, step = distance(previous, point)
      for (const box of content) overlap += step * insideFraction(previous, point, box) * 6
      for (const box of nearbySurfaces) overlap += step * insideFraction(previous, point, box) * .2
      if (score + overlap >= bestScore) return
    }
    const separation = FOCUS_CARD_LINK_SEPARATION
    const occupied = channels?.overlap(points, { x: left - separation, y: top - separation,
      width: right - left + separation * 2, height: bottom - top + separation * 2 }) ?? 0
    const total = score + overlap + occupied * 2
    if (total >= bestScore) return
    bestScore = total
    best = { start, segments, points, length, clearCurve: overlap < .01 && approachCost < .01 && extent >= 5 && occupied < 1 }
  }

  for (const start of starts) for (const end of ends) {
    const reach = clamp(distance(start.join, end.join) * .34, 14, 96)
    const aligned = start.join.y === end.join.y && start.normal.x && end.normal.x
      || start.join.x === end.join.x && start.normal.y && end.normal.y
    for (const length of new Set([Math.min(24, reach), reach, Math.min(128, reach * 1.6)])) {
      const first = fromJoin(start, length), last = end.control(clamp(length * .72, 6, 36))
      // Facing ports otherwise produce a flat line. A small bow can lean to either side.
      for (const bow of aligned && !bidirectional ? [-22, 22] : [0]) {
        const departure = inView({ x: first.x + bow * start.normal.y, y: first.y + bow * start.normal.x })
        consider(start, end, [{ end: end.join, controls: [departure, last] }])
      }
    }
  }

  // A rail gives a curve another way around content when the direct ports are crowded.
  if (!best?.clearCurve) {
    const surfaces = near({ left: Math.min(from.left, to.left) - 36, top: Math.min(from.top, to.top) - 36,
      right: Math.max(from.right, to.right) + 36, bottom: Math.max(from.bottom, to.bottom) + 36 }).surfaces
    const xRails = gutterRails([from.left - 14, from.right + 14, to.left - 14, to.right + 14,
      from.left - 1, from.right + 1, to.left - 1, to.right + 1,
      (from.left + from.right + to.left + to.right) / 4, view.left + 2, view.right - 1], surfaces, view, from, to, 'x')
    // A return path can pass above the source ring if the row below is full.
    const yRails = gutterRails([from.top - 14, from.bottom + 14, to.top - 14, to.bottom + 14, input.from.badge.y - radius - 2,
      (from.top + from.bottom + to.top + to.bottom) / 4, view.top + 1, view.bottom - 1], surfaces, view, from, to, 'y')
    for (const start of starts) for (const end of ends) for (const reach of [5.5, end.approachLength, end.approachLength * 1.6]) {
      const directCost = distance(start.tip, end.tip) + end.approachCost
      const a = bidirectional ? inView(fromJoin(start, 5.5)) : fromJoin(start, 1), b = end.control(reach)
      const via = (turns: Point[]) => {
        // Straight distance is a lower bound before corner rounding and obstacle scoring.
        const detourCost = 8 * turns.length
        if (directCost + detourCost >= bestScore || !turns.every(point => contains(view, point))) return
        const segments = roundTurns([start.join, a, ...turns, b, end.join], end)
        if (segments) consider(start, end, segments, detourCost)
      }
      via([{ x: a.x, y: b.y }])
      via([{ x: b.x, y: a.y }])
      for (const x of xRails) via([{ x, y: a.y }, { x, y: b.y }])
      for (const y of yRails) via([{ x: a.x, y }, { x: b.x, y }])
      if (end.normal.x) {
        // A right-side badge can also be reached along the footer gutter below its card.
        const y = to.bottom + 1
        for (const x of xRails) via([{ x, y: a.y }, { x, y }, { x: b.x, y }])
      }
      if (end.normal.y) {
        // Stay between rows until the final turn when the scrollbar covers the side gutter.
        const x = to.left - 1, y = to.bottom + 1, turn = b.x - 6
        via([{ x, y: a.y }, { x, y }, { x: turn, y }, { x: turn, y: b.y }])
      }
    }
  }
  if (!best) return null
  const relative = ({ x, y }: Point) => ({ x: x - origin.left, y: y - origin.top })
  const start = relative(best.start)
  const segments = best.segments.map(({ end, controls }): Segment => ({
    end: relative(end), ...(controls ? { controls: [relative(controls[0]), relative(controls[1])] } : {})
  }))
  const points = [start, ...segments.flatMap(({ end, controls }) => controls ? [...controls, end] : [end])]
  const left = Math.min(...points.map(point => point.x)), top = Math.min(...points.map(point => point.y))
  const right = Math.max(...points.map(point => point.x)), bottom = Math.max(...points.map(point => point.y))
  // Cover both direction glyph and hover stroke in the conservative bounds.
  const inset = FOCUS_RELATION_ARROW_LENGTH + 1
  const bounds = { x: left - inset, y: top - inset, width: right - left + inset * 2, height: bottom - top + inset * 2 }
  const path = relationPathData(start, segments)
  const end = input.dashed ? relationTerminal(start, segments, arrowClearance, false) : ''
  const begin = input.dashed && bidirectional ? relationTerminal(start, segments, arrowClearance, true) : ''
  return { path, length: best.length, terminals: begin ? `${end} ${begin}` : end, bounds, samples: best.points.map(relative) }
}
