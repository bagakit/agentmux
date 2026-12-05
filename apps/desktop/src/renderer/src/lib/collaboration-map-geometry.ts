import { relationCubicPoint, relationPathData, splitRelationCubic, type RelationCubic, type RelationSegment } from './relation-curve'
import type { CollaborationLayoutBox, CollaborationLayoutPoint, CollaborationPath } from './collaboration-layout-engine'
import { COLLABORATION_ENVELOPE_PAD, collaborationVisibleHull, type CollaborationVisibleHull } from './collaboration-map-lod'
import { DEFAULT_FOCUS_MAP_PREFERENCES, type FocusMapBoundary, type FocusMapPreferences } from '../../../shared/focus-map-preferences'

const cross = (a: CollaborationLayoutPoint, b: CollaborationLayoutPoint, c: CollaborationLayoutPoint) =>
  (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)

/** A presentation envelope of complete rectangles. It neither positions nor groups Agents. */
export function collaborationEnvelope(area: Extract<CollaborationLayoutBox, { kind: 'area' }>, members: readonly CollaborationLayoutBox[], boundary: FocusMapBoundary = 'bezier') {
  const rectangles = [area.heading, ...members.map(box => ({ ...box, x: box.x - area.x, y: box.y - area.y }))]
  const points = rectangles.flatMap(({ x, y, width, height }, index) => {
    const pad = index === 0 ? 8 : COLLABORATION_ENVELOPE_PAD
    return [{ x: x - pad, y: y - pad }, { x: x + width + pad, y: y - pad },
      { x: x + width + pad, y: y + height + pad }, { x: x - pad, y: y + height + pad }]
  }).sort((a, b) => a.x - b.x || a.y - b.y)
  const half = (values: readonly CollaborationLayoutPoint[]) => {
    const result: CollaborationLayoutPoint[] = []
    for (const point of values) {
      while (result.length > 1 && cross(result.at(-2)!, result.at(-1)!, point) <= 0) result.pop()
      result.push(point)
    }
    return result.slice(0, -1)
  }
  const outline = [...half(points), ...half([...points].reverse())]
  if (boundary === 'polygon') return `M ${outline.map(point => `${point.x} ${point.y}`).join(' L ')} Z`
  const towards = (from: CollaborationLayoutPoint, to: CollaborationLayoutPoint, distance: number) => {
    const length = Math.hypot(to.x - from.x, to.y - from.y)
    const ratio = Math.min(distance / length, .25)
    return { x: from.x + (to.x - from.x) * ratio, y: from.y + (to.y - from.y) * ratio }
  }
  const corners = outline.map((point, index) => ({ point,
    start: towards(point, outline[(index + outline.length - 1) % outline.length]!, 16),
    end: towards(point, outline[(index + 1) % outline.length]!, 16) }))
  return `M ${corners[0]!.start.x} ${corners[0]!.start.y} ` + corners.map(({ point, start, end }) =>
    `L ${start.x} ${start.y} Q ${point.x} ${point.y} ${end.x} ${end.y}`).join(' ') + ' Z'
}

/** Keep the original obstacle-safe route; connect its terminal stems to the continuous visible body.
 * This is a cheap projection at the camera layer, never a new Worker route or relationship. */
export function collaborationVisibleRoute(route: CollaborationPath, source: CollaborationLayoutBox, target: CollaborationLayoutBox, zoom: number, sourceRadius: number, targetRadius: number, sourcePointRadius = 6, targetPointRadius = 6, preferences: FocusMapPreferences = DEFAULT_FOCUS_MAP_PREFERENCES, sourceDistant = false, targetDistant = false) {
  const split = (points: readonly CollaborationLayoutPoint[], t: number) => splitRelationCubic(points as RelationCubic, t)
  const projectStart = (points: readonly CollaborationLayoutPoint[], box: CollaborationLayoutBox, radius: number, pointRadius: number, distant: boolean): CollaborationLayoutPoint[] => {
    if (box.kind !== 'agent') return [...points]
    const hull = collaborationVisibleHull(box, zoom, radius, pointRadius, preferences, distant)
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    // Signed distance to the same rounded rectangle used by the visual shell.
    const distance = (point: CollaborationLayoutPoint, body: CollaborationVisibleHull = hull) => {
      const x = Math.abs(point.x - center.x) - body.width / 2 + body.radius
      const y = Math.abs(point.y - center.y) - body.height / 2 + body.radius
      return Math.hypot(Math.max(x, 0), Math.max(y, 0)) + Math.min(Math.max(x, y), 0) - body.radius
    }
    const port = points[0]!
    if (Math.abs(distance(port)) < 1e-7) return [...points]
    if (distance(port) >= 0) {
      let low = 0, high = 1
      for (let iteration = 0; iteration < 32; iteration++) {
        const middle = (low + high) / 2
        const candidate = { x: center.x + (port.x - center.x) * middle, y: center.y + (port.y - center.y) * middle }
        if (distance(candidate) <= 0) low = middle; else high = middle
      }
      const visible = { x: center.x + (port.x - center.x) * low, y: center.y + (port.y - center.y) * low }
      return [visible, visible, port, ...points]
    }
    // A short top/bottom port (and even its 8px stem) can lie inside the
    // overview avatar. Clip that hidden prefix along the original Bezier,
    // preserving its outgoing tangent and every later obstacle detour.
    const exit = (curve: readonly CollaborationLayoutPoint[], low = 0, high = 1, depth = 0): [number, number] | undefined => {
      if (curve.every(point => distance(point) <= 0)) return
      if (depth === 16) return distance(curve[3]!) > 0 ? [low, high] : undefined
      const [left, right] = split(curve, .5), middle = (low + high) / 2
      return exit(left, low, middle, depth + 1) ?? exit(right, middle, high, depth + 1)
    }
    for (let index = 0; index < points.length - 1; index += 3) {
      const curve = points.slice(index, index + 4), bracket = exit(curve)
      if (!bracket) continue
      let [low, high] = bracket
      for (let iteration = 0; iteration < 24; iteration++) {
        const middle = (low + high) / 2
        if (distance(split(curve, middle)[1][0]!) <= 0) low = middle; else high = middle
      }
      return [...split(curve, (low + high) / 2)[1], ...points.slice(index + 4)]
    }
    // No part of this original curve leaves the visible endpoint body.
    return []
  }
  const from = projectStart(route.points, source, sourceRadius, sourcePointRadius, sourceDistant)
  if (!from.length) return { path: '', points: [] }
  const points = projectStart([...from].reverse(), target, targetRadius, targetPointRadius, targetDistant).reverse()
  if (!points.length) return { path: '', points }
  const segments: RelationSegment[] = []
  for (let index = 1; index < points.length; index += 3) {
    segments.push({ controls: [points[index]!, points[index + 1]!], end: points[index + 2]! })
  }
  return { path: relationPathData(points[0]!, segments), points }
}

/** Control-polygon budget shared by captions, static line patterns and motion.
 * Use the already clipped geometry without measuring a mounted SVG. */
export function collaborationRouteLength(points: readonly { x: number; y: number }[]) {
  return points.reduce((total, point, index) => index ? total + Math.hypot(point.x - points[index - 1]!.x, point.y - points[index - 1]!.y) : 0, 0)
}

export function collaborationVisiblePath(...args: Parameters<typeof collaborationVisibleRoute>) {
  return collaborationVisibleRoute(...args).path
}

/** Keep the label on the visible curve even when clipping leaves only a short terminal stub. */
export function collaborationCaptionAnchor(
  points: readonly CollaborationLayoutPoint[], source: CollaborationVisibleHull, target: CollaborationVisibleHull,
  zoom: number, title: string, side: 'above' | 'below' = 'above',
) {
  let best = 0, longest = 0
  for (let i = 0; i + 3 < points.length; i += 3) {
    const a = points[i]!, d = points[i + 3]!
    const span = (d.x - a.x) ** 2 + (d.y - a.y) ** 2
    if (span > longest) { best = i; longest = span }
  }
  const a = points[best]!, b = points[best + 1]!, c = points[best + 2]!, d = points[best + 3]!
  const anchor = relationCubicPoint([a, b, c, d], .5)
  const dx = d.x - a.x, dy = d.y - a.y
  // Reserve a single line at 11px with padding, without measuring DOM during zoom.
  // A long phase description may be wider than the entire remaining gap.
  const halfWidth = (title.length * 3.25 + 5) / zoom
  for (const hull of [source, target]) {
    if (Math.abs(dx) >= Math.abs(dy)) {
      if (anchor.x + halfWidth <= hull.x || anchor.x - halfWidth >= hull.x + hull.width) continue
      const below = side === 'below'
      const top = below ? anchor.y : anchor.y - 24 / zoom
      if (top + 24 / zoom > hull.y && top < hull.y + hull.height) anchor.y = below ? hull.y + hull.height : hull.y
    } else if (anchor.y + 10 / zoom > hull.y && anchor.y - 10 / zoom < hull.y + hull.height) {
      anchor.x = dy > 0 ? Math.max(anchor.x, hull.x + hull.width) : Math.min(anchor.x, hull.x)
    }
  }
  return { ...anchor, dx, dy }
}
