import { Fragment, useMemo } from 'react'
import type { GoalPlanNodeState } from '@agentmux/demand/goal-plan'
import { goalPlanEdgePath } from '../lib/goal-plan-routing'
import type { DemandProjection } from '../lib/global-demand-board'
import type { GoalStage } from '../lib/goal-presentation'

type GraphNode = { id: string; column: number; state: GoalPlanNodeState | null; dependsOn: readonly string[] }

function wholeGoalNodeState(stage?: GoalStage, cancelled = false): GoalPlanNodeState | null {
  if (cancelled) return 'cancelled'
  if (stage === 'finished') return 'done'
  if (stage === 'you' || stage === 'attention') return 'review'
  if (stage === 'agents') return 'ready'
  return null
}

function thumbnail(nodes: readonly GraphNode[]) {
  const counts = new Map<number, number>()
  let lastColumn = 0, rows = 0
  for (const { column } of nodes) {
    const count = (counts.get(column) ?? 0) + 1
    counts.set(column, count)
    rows = Math.max(rows, count)
    lastColumn = Math.max(lastColumn, column)
  }
  // Fit tall fan-outs into a band of dots. The last lane of each level
  // remains distinct from the first lane of the next one, even at card size.
  const lanes = Math.max(1, Math.min(rows, 4))
  const height = lanes <= 1 ? 16 : lanes * 12
  const offsets: number[] = []
  let width = 12
  for (let level = 0; level <= lastColumn; level++) {
    offsets.push(width + 18)
    width += 24 + (Math.ceil((counts.get(level) ?? 1) / lanes) - 1) * 12
  }
  width += 24
  const positions = new Map<number, number>()
  const points = nodes.map(node => {
    const index = positions.get(node.column) ?? 0
    positions.set(node.column, index + 1)
    const lane = index % lanes, start = index - lane
    const size = Math.min(lanes, counts.get(node.column)! - start)
    return { ...node, x: offsets[node.column]! + start / lanes * 12, y: height / 2 + (lane - (size - 1) / 2) * 12 }
  })
  const byId = new Map(points.map(point => [point.id, point]))
  const predecessors = new Set(nodes.flatMap(node => node.dependsOn))
  const start = { x: 6, y: height / 2 }, finish = { x: width - 6, y: height / 2 }
  const edges = points.flatMap(point => {
    const incoming = point.dependsOn.length
      ? point.dependsOn.flatMap(id => { const source = byId.get(id); return source ? [goalPlanEdgePath(source, point)] : [] })
      : [goalPlanEdgePath(start, point)]
    return predecessors.has(point.id) ? incoming : [...incoming, goalPlanEdgePath(point, finish)]
  })
  return { width, height, wide: rows > lanes, singleRow: rows <= 1, points, edges: edges.join(' '), start, finish }
}

/** The thumbnail reads the owner layout directly, without mounting the interactive detail graph. */
export function GoalPlanThumbnail({ demand: { plan, planState }, stage, cancelled = false, highlightedTickets, activeTicket }: {
  demand: Pick<DemandProjection, 'plan' | 'planState'>
  stage?: GoalStage
  cancelled?: boolean
  highlightedTickets?: ReadonlySet<string>
  activeTicket?: string | undefined
}) {
  const graph = useMemo(() => {
    if (!plan?.nodes.length) return thumbnail([{ id: '', column: 0, state: wholeGoalNodeState(stage, cancelled), dependsOn: [] }])
    if (!planState) return null
    const states = new Map(planState.nodes.map(node => [node.id, node]))
    const nodes: GraphNode[] = []
    for (const node of plan.nodes) {
      const state = states.get(node.id)
      if (!state) return null
      nodes.push({ id: node.id, column: state.column, state: state.state, dependsOn: node.dependsOn })
    }
    return thumbnail(nodes)
  }, [plan, planState, stage, cancelled])
  if (!graph) return null
  return <svg className={`goal-card-workflow${graph.singleRow ? ' goal-card-workflow--single' : graph.wide ? ' goal-card-workflow--wide' : ''}`} data-goal-workflow-preview role="img"
    aria-label={highlightedTickets ? 'Goal workflow with this Agent’s Tickets highlighted' : plan?.nodes.length ? 'Goal workflow preview' : 'Single-step Goal workflow'}
    viewBox={`0 0 ${graph.width} ${graph.height}`} preserveAspectRatio="xMinYMid meet">
    <path d={graph.edges} className="goal-card-workflow__edges" />
    <circle cx={graph.start.x} cy={graph.start.y} r="2" className="goal-card-workflow__boundary" />
    {graph.points.map(node => <Fragment key={node.id}>
      {highlightedTickets?.has(node.id) ? <circle cx={node.x} cy={node.y} r="5.2" className="goal-card-workflow__highlight"
        data-ticket-highlight={node.id === activeTicket ? 'active' : 'assigned'} aria-hidden="true" /> : null}
      {!highlightedTickets && node.state === 'working' ? <circle cx={node.x} cy={node.y} r="4.7" className="goal-card-workflow__pulse" aria-hidden="true" /> : null}
      <circle cx={node.x} cy={node.y} r="3.2" data-ticket-state={node.state ?? 'whole-goal'} data-ticket-node={highlightedTickets ? node.id : undefined} />
    </Fragment>)}
    <rect x={graph.finish.x - 2} y={graph.finish.y - 2} width="4" height="4" rx=".5" className="goal-card-workflow__boundary" data-finish-state={stage === 'finished' && !cancelled ? 'done' : undefined} />
  </svg>
}
