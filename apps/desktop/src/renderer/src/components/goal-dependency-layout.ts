import { goalPlanEdgePath, type GoalPlanEdge } from '../lib/goal-plan-routing'
import type { GoalPlanNodeView } from './GoalPlanGraph'

// A column spans 100 horizontal units. SVG and CSS use the same column widths
// and fixed row pitches, so wrapping, window resizing and pointer movement
// never require measuring the individual cards or re-routing the graph.
const columnWidth = 100, cardWidth = 68, margin = 24

export function goalDependencyLayout(columns: GoalPlanNodeView[][], enlarged: boolean) {
  let count = 0
  const rows = columns.map(items => {
    const pitch = Math.max(enlarged ? 62 : 16, Math.min(96, Math.floor(560 / items.length)))
    const offset = count
    count += items.length
    return { pitch, height: pitch * items.length, offset }
  })
  const height = margin * 2 + rows.reduce((max, row) => Math.max(max, row.height), 144)
  const positions = new Map<string, { x: number; y: number; column: number }>()
  columns.forEach((items, column) => {
    const row = rows[column]!
    const x = columnWidth * (column + .5)
    const top = (height - row.height) / 2
    items.forEach(({ node }, index) => positions.set(node.id, { column, x, y: top + (index + .5) * row.pitch }))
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
      const lane = 7 + (target.column % 4) * 4
      const turn = start.y < height / 2 ? -6 : 6
      const y = turn < 0 ? lane : height - lane
      const d = target.column === source.column + 1 ? goalPlanEdgePath(start, end)
        : `M ${start.x} ${start.y} q 12 0 12 ${turn} V ${y - turn} q 0 ${turn} 12 ${turn} H ${end.x - 24} q 12 0 12 ${-turn} V ${end.y + turn} q 0 ${-turn} 12 ${-turn}`
      edges.push({ from, to, d, live: item.state === 'ready' || item.state === 'changes' })
    }
  }
  return { height, rows, edges, width: columns.length * columnWidth, cardWidth }
}
