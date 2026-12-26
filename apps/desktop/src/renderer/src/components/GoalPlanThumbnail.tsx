import { goalText } from '../lib/goal-text'
import { Fragment, useMemo } from 'react'
import type { GoalPlanNodeState } from '@agentmux/demand/goal-plan'
import { goalPlanEdgePath } from '../lib/goal-plan-routing'
import type { DemandProjection } from '../lib/global-demand-board'

type GraphNode = { id: string; column: number; state: GoalPlanNodeState; dependsOn: readonly string[] }

// Reserve room for each real depth before distributing the remaining width.
// A wide parallel layer can occupy multiple tracks without pushing its peers
// into the next layer. The depth, order and links all come from the owner.
function thumbnail(nodes: readonly GraphNode[]) {
  const counts = new Map<number, number>()
  for (const { column } of nodes) counts.set(column, (counts.get(column) ?? 0) + 1)
  const pitch = 12
  const lanes = Math.min(Math.max(...counts.values()), nodes.length > 36 ? 6 : 4)
  const height = Math.max(20, lanes * pitch + 2)
  const offsets: number[] = []
  let tracks = 0
  for (let level = 0; level < counts.size; level++) {
    const count = counts.get(level)
    if (!count) return null
    offsets.push(tracks * pitch)
    tracks += Math.ceil(count / lanes) - 1
  }
  const gap = Math.max(16, (240 - tracks * pitch) / (counts.size + 1))
  const width = 16 + gap * (counts.size + 1) + tracks * pitch
  const positions = new Map<number, number>()
  const points = nodes.map(node => {
    const index = positions.get(node.column) ?? 0
    positions.set(node.column, index + 1)
    const lane = index % lanes, start = index - lane
    const size = Math.min(lanes, counts.get(node.column)! - start)
    return { ...node, x: 8 + offsets[node.column]! + (node.column + 1) * gap + start / lanes * pitch, y: height / 2 + (lane - (size - 1) / 2) * pitch }
  })
  const byId = new Map(points.map(point => [point.id, point]))
  const predecessors = new Set(nodes.flatMap(node => node.dependsOn))
  const start = { x: 8, y: height / 2 }, finish = { x: width - 8, y: height / 2 }
  const edges = []
  for (const point of points) {
    if (!point.dependsOn.length) edges.push(goalPlanEdgePath(start, point))
    for (const id of point.dependsOn) {
      const source = byId.get(id)
      if (!source || source.column >= point.column) return null
      edges.push(goalPlanEdgePath(source, point))
    }
    if (!predecessors.has(point.id)) edges.push(goalPlanEdgePath(point, finish))
  }
  return { width, height, wide: tracks > 0, points, edges: edges.join(' '), start, finish }
}

/** The thumbnail reads the owner layout directly, without mounting the interactive detail graph. */
export function GoalPlanThumbnail({ demand: { plan, planState }, highlightedTickets, activeTicket }: {
  demand: Pick<DemandProjection, 'plan' | 'planState'>
  highlightedTickets?: ReadonlySet<string>
  activeTicket?: string | undefined
}) {
  const graph = useMemo(() => {
    if (!plan?.nodes.length || !planState || planState.revision !== plan.revision) return null
    const states = new Map(planState.nodes.map(node => [node.id, node]))
    const nodes: GraphNode[] = []
    for (const node of plan.nodes) {
      const state = states.get(node.id)
      if (!state) return null
      nodes.push({ id: node.id, column: state.column, state: state.state, dependsOn: node.dependsOn })
    }
    return thumbnail(nodes)
  }, [plan, planState])
  if (!graph) return null
  return <svg className={`goal-card-workflow${graph.wide ? ' goal-card-workflow--wide' : ''}`} data-goal-workflow-preview role="img"
    aria-label={highlightedTickets ? goalText('Goal workflow with this Agent’s Tickets highlighted', '目标工作流，已突出显示此 Agent 的工单') : goalText('Goal workflow preview', '目标工作流预览')}
    viewBox={`0 0 ${graph.width} ${graph.height}`}>
    <path d={graph.edges} className="goal-card-workflow__edges" />
    <circle cx={graph.start.x} cy={graph.start.y} r="2.4" className="goal-card-workflow__boundary" />
    {graph.points.map(node => <Fragment key={node.id}>
      {highlightedTickets?.has(node.id) ? <circle cx={node.x} cy={node.y} r="5.2" className="goal-card-workflow__highlight"
        data-ticket-highlight={node.id === activeTicket ? 'active' : 'assigned'} aria-hidden="true" /> : null}
      {!highlightedTickets && node.state === 'working' ? <circle cx={node.x} cy={node.y} r="4.7" className="goal-card-workflow__pulse" aria-hidden="true" /> : null}
      <circle cx={node.x} cy={node.y} r="3.2" data-ticket-state={node.state} data-ticket-node={highlightedTickets ? node.id : undefined} />
    </Fragment>)}
    <rect x={graph.finish.x - 2.5} y={graph.finish.y - 2.5} width="5" height="5" rx=".6"
      transform={`rotate(45 ${graph.finish.x} ${graph.finish.y})`} className="goal-card-workflow__boundary" />
  </svg>
}
