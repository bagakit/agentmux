import { TIMELINE_LINK_HIT_WIDTH } from './focus-timeline-messages'
import { FOCUS_RELATION_ARROW_LENGTH } from './focus-card-link-path'
import { relationPathData, relationTerminal, type RelationSegment } from './relation-curve'
import { TIMELINE_MARKER_HEIGHT } from './timeline-marker-layout'

export type TimelineObstacle = { left: number; right: number; marker?: boolean }
export type TimelineCrossing = { top: number; bottom: number; obstacles: readonly TimelineObstacle[] }

const shoulder = FOCUS_RELATION_ARROW_LENGTH + 2
const radius = 5
const reach = shoulder + radius

function obstacleIndex(occupied: TimelineObstacle[]) {
  const blocked: TimelineObstacle[] = []
  for (const box of occupied.sort((a, b) => a.left - b.left)) {
    const last = blocked.at(-1)
    if (last && box.left - radius <= last.right) last.right = Math.max(last.right, box.right + radius)
    else blocked.push({ left: box.left - radius, right: box.right + radius })
  }
  const firstObstacle = (x: number) => {
    let low = 0, high = blocked.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (blocked[mid]!.right <= x) low = mid + 1
      else high = mid
    }
    return low
  }
  return { blocked, firstObstacle, covers: (x: number) => (blocked[firstObstacle(x)]?.left ?? Infinity) < x }
}

// A long clip can fill the whole ruler. Pass behind its face, leaving the
// 5px seams visible. Markers start at the very top of the row.
function crossingIndex(rows: readonly TimelineCrossing[]) {
  return rows.map(({ top, bottom, obstacles }) => ({
    top, bottom,
    work: obstacleIndex(obstacles.filter(box => !box.marker)).covers,
    marker: obstacleIndex(obstacles.filter(box => box.marker)).covers
  }))
}

function passBehind(rows: ReturnType<typeof crossingIndex>, left: number, right: number, stem: number,
  route: ReturnType<typeof timelineClipRoute>) {
  const hidden: { top: number; bottom: number }[] = []
  for (const row of rows) {
    if (row.bottom <= row.top) continue
    const work = row.work(stem), marker = row.marker(stem)
    if (!work && !marker) continue
    const top = marker ? row.top : row.top + 5
    const bottom = work ? row.bottom - 5 : row.top + TIMELINE_MARKER_HEIGHT
    if (bottom > top) hidden.push({ top, bottom })
  }
  if (!hidden.length) return route
  // Clip the single continuous path so dashes and the inspection pulse
  // preserve their phase. Keep the count in the closest visible seam.
  const middle = route.badge.y
  const first = Math.min(route.outgoing.y, route.incoming.y), last = Math.max(route.outgoing.y, route.incoming.y)
  let start = route.bounds.y - 8, occlusion = '', distance = Infinity
  const show = (end: number) => {
    if (end <= start) return
    occlusion += `M ${left - 16} ${start} H ${right + 16} V ${end} H ${left - 16} Z`
    const y = Math.max(start + 5, Math.min(end - 5, middle))
    const cost = Math.abs(y - middle) + (y - 4 < first || y + 4 > last ? route.bounds.height : 0)
    if (end - start >= 10 && cost < distance) {
      route.badge.y = y
      distance = cost
    }
  }
  for (const { top, bottom } of hidden) {
    show(top)
    start = bottom
  }
  show(route.bounds.y + route.bounds.height + 8)
  return { ...route, occlusion, hidden }
}

// Plan once per visible track pair. Only index individual rows when
// neither nearby bend can clear all the intervening clips.
export function timelineClipRouter(left: number, right: number, occupied: TimelineObstacle[], rows: readonly TimelineCrossing[]) {
  const { blocked, firstObstacle } = obstacleIndex(occupied)
  const budget = Math.max(2 * reach, Math.min(6 * reach, (right - left) / 5))
  let crossing: ReturnType<typeof crossingIndex> | undefined
  const uses = new Map<number, number>()
  let previousRight = -Infinity
  return (x: number, from: number, to: number, message: boolean, targetSeam?: number, nextGap = Infinity, targetX = x, reverse = false) => {
    // A delayed receipt may legitimately span the ruler. Limit the
    // additional excursion beyond both event times, never their distance.
    const nearLeft = Math.max(left, Math.min(x, targetX) - budget)
    const nearRight = Math.min(right, Math.max(x, targetX) + budget)
    // Leave a full hit stroke between the facing bends of nearby events.
    // For a shared detour, fan the stems out in the same gap and stagger
    // the two horizontal runs within the empty seam.
    const choice = (side: number, local: boolean) => {
      const bend = x + side * reach
      const index = local ? 0 : firstObstacle(bend)
      const box = local ? undefined : blocked[index]
      const wall = box && box.left <= bend ? box : undefined
      const base = wall ? (side < 0 ? wall.left : wall.right) : bend
      // Nest two turns without crossing. Time runs left to right, so
      // only a left detour needs the outer slot reserved first.
      const count = uses.get(base) ?? 0
      const second = count % 2 === 1
      const paired = second || wall && bend + nextGap <= wall.right
      const lane = paired && side < 0 ? count + (second ? -1 : 1) : count
      const parallel = base + side * lane * TIMELINE_LINK_HIT_WIDTH
      const start = Math.max(nearLeft, blocked[index - 1]?.right ?? left)
      const end = local ? nearRight : Math.min(nearRight, blocked[wall ? index + 1 : index]?.left ?? right)
      const fits = parallel >= start && parallel <= end
      const stem = fits ? parallel : base
      const crowded = side < 0 ? previousRight + TIMELINE_LINK_HIT_WIDTH > stem : stem + reach + TIMELINE_LINK_HIT_WIDTH > x + nextGap
      // A narrow empty slot can fit one stem but not two. Charge the
      // occupied side so the second line can take a clear outside bend.
      const overlap = count && (stem === base && lane !== 0 || second && lane === 0 && base - start < TIMELINE_LINK_HIT_WIDTH)
      const cost = (overlap ? right - left : 0) + (Math.abs(stem - x) + Math.abs(stem - targetX)) / 2 + (crowded ? reach : 0) + (count ? reach : 0)
      return { base, count, stem, cost, inset: paired && lane % 2 === 0 ? 6 : 3.5 }
    }
    const choose = (local: boolean) => {
      const before = choice(-1, local), after = choice(1, local)
      const difference = after.cost - before.cost
      if (x - left < reach + 2 || before.stem < nearLeft) return after
      if (right - x < reach + 2 || after.stem > nearRight) return before
      return (Math.abs(difference) < 1 ? message : difference < 0) ? after : before
    }
    let turn = choose(false)
    const local = turn.stem < nearLeft || turn.stem > nearRight
    if (local) turn = choose(true)
    previousRight = Math.max(previousRight, x, turn.stem)
    uses.set(turn.base, turn.count + 1)
    const route = timelineClipRoute(x, from, to, turn.stem, message, turn.inset, targetSeam, targetX, reverse)
    return local ? passBehind(crossing ??= crossingIndex(rows), left, right, turn.stem, route) : route
  }
}

// Each tip stays at its own fact time. Approach the
// receiving clip at an angle so the arrow points into it, not along its edge.
function timelineClipRoute(x: number, from: number, to: number, stem: number,
  message: boolean, offset: number, targetSeam: number | undefined, targetX: number, reverse: boolean) {
  const outgoing = { x, y: from }, incoming = { x: targetX, y: to }
  const dy = Math.sign(to - from), height = Math.abs(to - from)
  const side = Math.sign(stem - x)
  const join = x + side * shoulder, inset = dy * Math.min(offset, height / 3)
  // A receipt can sit above the captions of its neighbours. Finish the
  // horizontal run in the seam, then turn toward that receipt alone.
  const approach = Math.sign(stem - targetX) || side
  const run = Math.abs(stem - targetX)
  const head = { x: targetX + approach * Math.min(shoulder, run * shoulder / reach), y: targetSeam ?? to - inset }
  const segments: RelationSegment[] = []
  const shallow = Math.abs(head.y - from) < 2 * radius + Math.abs(inset)
  const across = shallow && Math.abs(targetX - x) >= 2 * reach
  if (across) {
    const travel = Math.sign(targetX - x)
    segments.push({ end: { x: x + travel * shoulder, y: from + inset } },
      { end: { x: targetX - travel * shoulder, y: head.y } })
  } else if (shallow) {
    segments.push({ end: head, controls: [{ x: x + side * 17, y: from }, { x: x + side * 17, y: head.y - dy * 2 }] })
  } else {
    const corner = stem - side * radius
    const turn = Math.min(radius, Math.abs(stem - head.x))
    const exit = stem - approach * turn
    const first = from + inset, last = head.y
    const step = dy * radius
    segments.push({ end: { x: join, y: first } })
    if (corner !== join) segments.push({ end: { x: corner, y: first } })
    segments.push(
      { end: { x: stem, y: first + step }, controls: [{ x: stem - side * 2, y: first }, { x: stem, y: first + dy * 2 }] },
      { end: { x: stem, y: last - dy * turn } },
      { end: { x: exit, y: last }, controls: [{ x: stem, y: last - dy * turn * .4 }, { x: stem - approach * turn * .4, y: last }] })
    if (exit !== head.x) segments.push({ end: head })
  }
  segments.push({ end: incoming })
  const left = Math.min(stem, x, targetX), right = Math.max(stem, x, targetX)
  const terminal = (start: boolean) => relationTerminal(outgoing, segments, shoulder, start)
  return {
    badge: { x: across ? (x + targetX) / 2 : stem, y: (from + (targetSeam ?? to)) / 2 },
    outgoing, incoming, path: relationPathData(outgoing, segments),
    terminals: message ? terminal(false) + (reverse ? ' ' + terminal(true) : '') : '',
    length: height + Math.abs(stem - x) + Math.abs(stem - targetX),
    bounds: { x: left - 5, y: Math.min(from, to) - 5, width: right - left + 10, height: height + 10 }
  }
}
