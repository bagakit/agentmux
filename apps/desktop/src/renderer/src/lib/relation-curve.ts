export type RelationPoint = { x: number; y: number }
export type RelationCubic = readonly [RelationPoint, RelationPoint, RelationPoint, RelationPoint]
export type RelationSegment = { end: RelationPoint; controls?: [RelationPoint, RelationPoint] }

export function interpolateRelationPoint(a: RelationPoint, b: RelationPoint, t: number): RelationPoint {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
}

export function splitRelationCubic([a, b, c, d]: RelationCubic, t: number): readonly [RelationCubic, RelationCubic] {
  const ab = interpolateRelationPoint(a, b, t), bc = interpolateRelationPoint(b, c, t), cd = interpolateRelationPoint(c, d, t)
  const abc = interpolateRelationPoint(ab, bc, t), bcd = interpolateRelationPoint(bc, cd, t)
  const middle = interpolateRelationPoint(abc, bcd, t)
  return [[a, ab, abc, middle], [middle, bcd, cd, d]]
}

export function relationCubicPoint([a, b, c, d]: RelationCubic, t: number): RelationPoint {
  const u = 1 - t, start = u ** 3, first = 3 * u * u * t, second = 3 * u * t * t, end = t ** 3
  return { x: start * a.x + first * b.x + second * c.x + end * d.x,
    y: start * a.y + first * b.y + second * c.y + end * d.y }
}

export function relationPathData(start: RelationPoint, segments: readonly RelationSegment[]): string {
  const xy = ({ x, y }: RelationPoint) => `${x} ${y}`
  return `M ${xy(start)}` + segments.map(({ end, controls }) =>
    controls ? ` C ${xy(controls[0])} ${xy(controls[1])} ${xy(end)}` : ` L ${xy(end)}`).join('')
}

/** Take an original short terminal span. De Casteljau subdivision preserves the painted tangent. */
export function relationTerminal(start: RelationPoint, segments: readonly RelationSegment[], pixels: number, atStart: boolean) {
  const curves = segments.map(({ controls, end }, index): RelationCubic => {
    const from = segments[index - 1]?.end ?? start
    return [from, controls?.[0] ?? interpolateRelationPoint(from, end, 1 / 3),
      controls?.[1] ?? interpolateRelationPoint(from, end, 2 / 3), end]
  })
  const oriented = atStart ? curves : curves.reverse().map(([a, b, c, d]): RelationCubic => [d, c, b, a])
  const terminal: RelationSegment[] = []
  let remaining = pixels
  for (const curve of oriented) {
    let previous = curve[0]
    // Only sample the near end. Fixed work per segment, independent of the board and the camera.
    for (let step = 1; step <= 16; step++) {
      const t = step / 16, next = relationCubicPoint(curve, t)
      const distance = Math.hypot(next.x - previous.x, next.y - previous.y)
      if (distance >= remaining && distance > 0) {
        const [, first, second, end] = splitRelationCubic(curve, (step - 1 + remaining / distance) / 16)[0]
        terminal.push({ end, controls: [first, second] })
        return relationPathData(oriented[0]![0], terminal)
      }
      remaining -= distance
      previous = next
    }
    terminal.push({ end: curve[3], controls: [curve[1], curve[2]] })
  }
  return terminal.length ? relationPathData(oriented[0]![0], terminal) : ''
}
