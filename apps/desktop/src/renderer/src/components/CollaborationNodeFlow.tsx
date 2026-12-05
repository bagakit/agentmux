import { useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react'
import { ReactFlow, useStore, type ReactFlowProps } from '@xyflow/react'
import { CollaborationBoundsIndex, collaborationBoundsOverlap } from '../lib/collaboration-spatial-index'
import { collaborationAgentGlyph, collaborationNodeSize } from '../lib/collaboration-map-presentation'
import { COLLABORATION_OVERVIEW_MARK_SIZE, collaborationMapLod, collaborationVisibleHull } from '../lib/collaboration-map-lod'
import { CollaborationMapPreferences } from '../lib/collaboration-map-preferences'
import type { GraphNode } from './AgentCollaborationGraph'

const card = collaborationNodeSize('active')
const sameNodes = (a: GraphNode[], b: GraphNode[]) => a.length === b.length && a.every((node, i) => node === b[i])

// xyflow publishes its dimensions inside ResizeObserver. Removing observed
// nodes in that same delivery leaves their detach notifications undelivered.
// Admit new pixels immediately and retire the old extent on the next frame.
// Camera transforms still use the live viewport, including during a resize.
function useNodeClipSize() {
  const size = useStore(({ width, height }) => ({ width, height }), (a, b) => a.width === b.width && a.height === b.height)
  const [committed, setCommitted] = useState(size)
  useLayoutEffect(() => {
    if (size === committed) return
    const frame = requestAnimationFrame(() => setCommitted(size))
    return () => cancelAnimationFrame(frame)
  }, [size, committed])
  return { width: Math.max(size.width, committed.width), height: Math.max(size.height, committed.height) }
}

/** xyflow owns the only camera. Limit its per-transform work to the current
 * window, keeping original occurrence order and parent-relative placement. */
export function CollaborationNodeFlow({ nodes, ...props }: ReactFlowProps<GraphNode> & { nodes: GraphNode[] }) {
  const preferences = useContext(CollaborationMapPreferences)
  const world = useMemo(() => {
    const entries = nodes.map((node, order) => ({ ...node.data.box, node, order }))
    const index = new CollaborationBoundsIndex(entries)
    const areas = new Map(entries.filter(item => item.node.type === 'area').map(item => [item.id, item]))
    const hasReader = entries.some(item => item.node.type === 'agent' && item.node.data.readingBox.reading)
    // fitView(includeHiddenNodes) can still frame the entire world, including
    // a Fit requested before the Worker replied. Four real regions suffice.
    const extremes = new Map<number, GraphNode>()
    type Entry = typeof entries[number]
    const edges: ((item: Entry) => number)[] = [a => a.x, a => a.y, a => -a.x - a.width, a => -a.y - a.height]
    for (const edge of edges) {
      let outer: Entry | undefined
      for (const area of areas.values()) if (!outer || edge(area) < edge(outer)) outer = area
      if (outer) extremes.set(outer.order, { ...outer.node, hidden: true })
    }
    return { index, areas, hasReader, extremes }
  }, [nodes])
  const { width, height } = useNodeClipSize()
  const visible = useStore(useCallback(({ transform: [x, y, zoom] }: { transform: [number, number, number] }) => {
    const view = { x: -x / zoom, y: -y / zoom, width: width / zoom, height: height / zoom }
    const { index, areas, hasReader, extremes } = world, extent = index.extent
    if (!extent || view.x <= extent.x && view.y <= extent.y && view.x + view.width >= extent.x + extent.width && view.y + view.height >= extent.y + extent.height) return nodes
    const mounted = new Map(extremes)
    // The slot-sized screen margin covers the reading card's minimum ink at
    // low zoom. Keep repeated occurrences of a selected Agent indexed too.
    const expanded = hasReader && collaborationMapLod(zoom, preferences, true).detail > 0
    const pad = (expanded ? card.width : COLLABORATION_OVERVIEW_MARK_SIZE) / (2 * Math.min(1, zoom))
    const nearby = index.query({ x: view.x - pad, y: view.y - pad, width: view.width + 2 * pad, height: view.height + 2 * pad })
    // A selected point can paint a full card beyond both its slot and its
    // parent. Test overflow against the exact same hull as the card and route.
    for (const item of nearby) {
      const { node, order } = item
      if (!collaborationBoundsOverlap(item, view)) {
        if (node.type !== 'agent') continue
        const { readingBox, agent, step } = node.data, glyph = collaborationAgentGlyph(agent, step)
        const hull = collaborationVisibleHull(readingBox, zoom, glyph.overviewRadius, glyph.pointRadius, preferences, glyph.distant)
        if (!collaborationBoundsOverlap(hull, view)) continue
      }
      const parent = node.parentId && areas.get(node.parentId)
      if (parent) mounted.set(parent.order, parent.node)
      mounted.set(order, node)
    }
    return [...mounted].sort(([a], [b]) => a - b).map(([, node]) => node)
  }, [world, nodes, preferences, width, height]), sameNodes)
  return <ReactFlow<GraphNode> {...props} nodes={visible} />
}
