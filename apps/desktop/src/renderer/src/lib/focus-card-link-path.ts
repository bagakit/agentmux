type Point = { x: number; y: number }
type Box = Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom'>
type Segment = { end: Point; controls?: [Point, Point] }
type Port = { tip: Point; normal: Point }

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const contains = (box: Box, point: Point) => point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom
const clamp = (value: number, start: number, end: number) => Math.max(start, Math.min(end, value))
const mix = (a: Point, b: Point, fraction: number): Point => ({ x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction })
const outward = ({ tip, normal }: Port, reach: number): Point => ({ x: tip.x + normal.x * reach, y: tip.y + normal.y * reach })

function connectionPorts(box: Box, other: Box, view: Box): Port[] {
  const across = (start: number, end: number, center: number) => {
    const inset = Math.min(9, (end - start) / 2)
    return clamp(center, start + inset, end - inset)
  }
  const x = across(Math.max(box.left, view.left), Math.min(box.right, view.right), (other.left + other.right) / 2)
  const y = across(Math.max(box.top, view.top), Math.min(box.bottom, view.bottom), (other.top + other.bottom) / 2)
  const ports = [
    { tip: { x: box.left, y }, normal: { x: -1, y: 0 } },
    { tip: { x: box.right, y }, normal: { x: 1, y: 0 } },
    { tip: { x, y: box.top }, normal: { x: 0, y: -1 } },
    { tip: { x, y: box.bottom }, normal: { x: 0, y: 1 } },
  ]
  return ports.filter(port => contains(view, outward(port, 1)))
}

function arrowFits({ tip, normal }: Port, view: Box) {
  const tail = outward({ tip, normal }, 4.5)
  return contains(view, { x: tail.x - 2.5 * normal.y, y: tail.y - 2.5 * normal.x }) &&
    contains(view, { x: tail.x + 2.5 * normal.y, y: tail.y + 2.5 * normal.x })
}

// Score the painted curve rather than giving a straight corner a clear route it never paints.
function sampledRoute(start: Point, segments: readonly Segment[]) {
  const points = [start]
  for (const { end, controls } of segments) {
    if (controls) {
      const from = points.at(-1)!, [first, second] = controls
      for (let step = 1; step < 12; step++) {
        const t = step / 12
        const a = mix(from, first, t), b = mix(first, second, t), c = mix(second, end, t)
        points.push(mix(mix(a, b, t), mix(b, c, t), t))
      }
    }
    points.push(end)
  }
  return points
}

function insideFraction(a: Point, b: Point, box: Box) {
  let start = 0, end = 1
  for (const [from, to, min, max] of [[a.x, b.x, box.left, box.right], [a.y, b.y, box.top, box.bottom]] as const) {
    if (from === to) {
      if (from <= min || from >= max) return 0
      continue
    }
    const first = (min - from) / (to - from), second = (max - from) / (to - from)
    start = Math.max(start, Math.min(first, second))
    end = Math.min(end, Math.max(first, second))
    if (end <= start) return 0
  }
  return end - start
}

function roundTurns(points: readonly Point[]) {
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
    const entry = mix(point, before, radius / incoming), exit = mix(point, after, radius / outgoing)
    segments.push({ end: entry }, { end: exit, controls: [mix(entry, point, .55), mix(exit, point, .55)] })
  }
  segments.push({ end: route.at(-1)! })
  return segments
}

/** Prefer space around the cards, with stronger protection for the text than for the card edges. */
export function focusCardLinkPath(from: Box, to: Box, origin: Box, view: Box, obstacles: readonly Box[], content: readonly Box[] = []): string | null {
  const starts = connectionPorts(from, to, view), ends = connectionPorts(to, from, view).filter(port => arrowFits(port, view))
  const surfaces = [...new Set([from, to, ...obstacles])]
  let best: { start: Point; segments: Segment[]; clearCurve: boolean } | undefined, bestScore = Infinity
  const consider = (start: Point, segments: Segment[], detourCost = 0) => {
    const tip = segments.at(-1)!.end, chord = distance(start, tip)
    if (chord < 8) return
    const points = sampledRoute(start, segments)
    let length = 0, extent = 0
    const steps = points.slice(1).map((point, index) => {
      const previous = points[index]!, step = distance(previous, point)
      length += step
      extent = Math.max(extent, Math.abs((tip.x - start.x) * (point.y - start.y) - (tip.y - start.y) * (point.x - start.x)) / chord)
      return { previous, point, step }
    })
    const score = length + detourCost + Math.max(0, 6 - extent) * 6
    if (score >= bestScore) return
    let overlap = 0
    for (const { previous, point, step } of steps) {
      for (const box of content) overlap += step * insideFraction(previous, point, box) * 6
      for (const box of surfaces) overlap += step * insideFraction(previous, point, box) * .2
      if (score + overlap >= bestScore) return
    }
    bestScore = score + overlap
    best = { start, segments, clearCurve: overlap < .01 && extent >= 5 }
  }

  for (const start of starts) for (const end of ends) {
    const reach = clamp(distance(start.tip, end.tip) * .34, 14, 96)
    const inView = (point: Point) => ({ x: clamp(point.x, view.left, view.right), y: clamp(point.y, view.top, view.bottom) })
    const aligned = start.tip.y === end.tip.y && start.normal.x && end.normal.x
      || start.tip.x === end.tip.x && start.normal.y && end.normal.y
    for (const length of new Set([Math.min(24, reach), reach, Math.min(128, reach * 1.6)])) {
      const first = outward(start, length), last = inView(outward(end, length))
      // Facing ports otherwise produce a flat line. A small bow can lean to either side.
      for (const bow of aligned ? [-22, 22] : [0]) {
        const departure = inView({ x: first.x + bow * start.normal.y, y: first.y + bow * start.normal.x })
        consider(start.tip, [{ end: end.tip, controls: [departure, last] }])
      }
    }
  }

  // A rail gives a curve another way around content when the direct ports are crowded.
  if (!best?.clearCurve) {
    const xRails = [from.left - 14, from.right + 14, to.left - 14, to.right + 14,
      (from.left + from.right + to.left + to.right) / 4, view.left + 1, view.right - 1]
    const yRails = [from.top - 14, from.bottom + 14, to.top - 14, to.bottom + 14,
      (from.top + from.bottom + to.top + to.bottom) / 4, view.top + 1, view.bottom - 1]
    for (const start of starts) for (const end of ends) {
      const a = outward(start, 1), b = outward(end, 1)
      const via = (turns: Point[]) => {
        const segments = roundTurns([start.tip, a, ...turns, b, end.tip])
        if (segments && turns.every(point => contains(view, point))) consider(start.tip, segments, 8 * turns.length)
      }
      via([{ x: a.x, y: b.y }])
      via([{ x: b.x, y: a.y }])
      for (const x of xRails) via([{ x, y: a.y }, { x, y: b.y }])
      for (const y of yRails) via([{ x: a.x, y }, { x: b.x, y }])
    }
  }
  if (!best) return null
  const xy = (point: Point) => `${point.x - origin.left} ${point.y - origin.top}`
  return `M ${xy(best.start)}` + best.segments.map(({ end, controls }) =>
    controls ? ` C ${xy(controls[0])} ${xy(controls[1])} ${xy(end)}` : ` L ${xy(end)}`).join('')
}
