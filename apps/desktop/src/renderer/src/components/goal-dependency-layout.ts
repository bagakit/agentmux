import { goalPlanEdgePath, type GoalPlanEdge } from '../lib/goal-plan-routing'
import type { GoalPlanNodeView } from './GoalPlanGraph'

// A column spans 100 horizontal units. SVG and CSS use the same column widths
// and fixed row pitches, so wrapping, window resizing and pointer movement
// never require measuring the individual cards or re-routing the graph.
const columnWidth = 100, cardWidth = 72, margin = 16

// A dense fan shares one stem in the middle of the gutter. Short links stay
// curved, with the two outside tracks left free for links that skip columns.
function fan(start: { x: number; y: number }, end: { x: number; y: number }) {
  const mid = (start.x + end.x) / 2
  const turn = end.y > start.y ? 6 : -6
  return `M ${start.x} ${start.y} H ${mid - 6} q 6 0 6 ${turn} V ${end.y - turn} q 0 ${turn} 6 ${turn} H ${end.x}`
}

export function goalDependencyLayout(columns: GoalPlanNodeView[][], enlarged: boolean) {
  const rows = columns.map(items => {
    const pitch = Math.max(enlarged ? 62 : 16, Math.min(96, Math.floor(560 / items.length)))
    return { pitch, height: pitch * items.length }
  })
  const height = margin * 2 + rows.reduce((max, row) => Math.max(max, row.height), 144)
  const positions = new Map<string, { x: number; y: number; column: number }>()
  const outgoing = new Map<string, number>()
  columns.forEach((items, column) => {
    const row = rows[column]!
    const x = columnWidth * (column + .5)
    const top = (height - row.height) / 2
    items.forEach(({ node }, index) => {
      positions.set(node.id, { column, x, y: top + (index + .5) * row.pitch })
      for (const id of node.dependsOn) outgoing.set(id, (outgoing.get(id) ?? 0) + 1)
    })
  })
  const edges: GoalPlanEdge[] = []
  for (const items of columns) for (const item of items) {
    const to = item.node.id
    const target = positions.get(to)!
    for (const from of item.node.dependsOn) {
      const source = positions.get(from)
      if (!source) continue
      const start = { x: source.x + cardWidth / 2, y: source.y }
      const end = { x: target.x - cardWidth / 2, y: target.y }
      // Bundle long links at the top/bottom by destination, clear of every
      // column. Keep a separate path per original edge for inspection.
      const lane = 4 + (target.column % 4) * 3
      const turn = start.y < height / 2 ? -5 : 5
      const y = turn < 0 ? lane : height - lane
      const bundled = (outgoing.get(from) ?? 0) > 3 || item.node.dependsOn.length > 3
      const d = target.column !== source.column + 1
        ? `M ${start.x} ${start.y} q 7 0 7 ${turn} V ${y - turn} q 0 ${turn} 7 ${turn} H ${end.x - 14} q 7 0 7 ${-turn} V ${end.y + turn} q 0 ${-turn} 7 ${-turn}`
        : bundled && Math.abs(end.y - start.y) > 16 ? fan(start, end) : goalPlanEdgePath(start, end)
      edges.push({ from, to, d, live: item.state === 'ready' || item.state === 'changes' })
    }
  }
  return { height, rows, edges, width: columns.length * columnWidth, cardWidth }
}
