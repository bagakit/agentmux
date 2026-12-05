import { type CSSProperties, type RefObject, useCallback, useContext, memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useStore, useStoreApi } from '@xyflow/react'
import { useShallow } from 'zustand/react/shallow'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { focusRelationStyle } from '../lib/focus-relation-style'
import type { CollaborationArea } from '../lib/agent-collaboration'
import type { CollaborationLayoutBox } from '../lib/collaboration-layout-engine'
import { CollaborationBoundsIndex, collaborationBoundsOverlap, type CollaborationBounds } from '../lib/collaboration-spatial-index'
import { CollaborationFocusRegions, CollaborationMapPreferences } from '../lib/collaboration-map-preferences'
import { collaborationVisibleHitBounds } from '../lib/collaboration-map-lod'
import { createCollaborationHierarchy } from '../lib/collaboration-hierarchy'
import { collaborationAreaNode } from '../lib/collaboration-presentation'
import { COLLABORATION_OVERVIEW_ZOOM } from '../lib/collaboration-map-camera'
import { PointerRestGateContext } from '../lib/pointer-rest-gate'
import { hostIdentityProjection } from '../lib/region-execution-host'
import { useAppStore } from '../store'
import { HostBadge } from './HostBadge'
import { SpaceObjectIcon } from './SpaceObjectIcon'

export const COLLABORATION_AREA_KINDS = {
  project: { icon: 'object.project', label: 'Project' }, topic: { icon: 'object.topic', label: 'Topic' }, category: { icon: 'object.topic', label: 'Category' },
  mote: { icon: 'object.mote', label: 'Mote' }, unplaced: { icon: 'object.topology', label: 'Unplaced' }
} as const
type Region = { box: Extract<CollaborationLayoutBox, { kind: 'area' }>; area: CollaborationArea; folded: boolean; totalMembers: number; childCount: number; depth: number
  activity?: { pulse: { kind: 'communication' | 'supervision' } } | undefined
  internal: readonly unknown[]; onInspect(): void; onLocate(): void; onToggle(anchor?: { x: number; y: number }): void }
const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((value, index) => value === b[index])
type LabelSearchPoint = { key: string; x: number; y: number; distance: number; order: number }
function compareLabelSearchPoints(a: LabelSearchPoint, b: LabelSearchPoint) { return a.distance - b.distance || a.order - b.order }

/** One screen-space identity layer. Natural text size is observed only when it
 * changes; camera movement projects the same boxes without measuring the world. */
export const CollaborationRegionLabels = memo(function CollaborationRegionLabels({ areas, geometry, selectedAgent, locatedAreas, active, hud, contextControl, readingProxies, minimap, selectedBoxes }: {
  minimap: boolean; selectedBoxes: ReadonlyMap<string, CollaborationLayoutBox>
  areas: readonly { data: Region }[]; geometry: ReadonlyMap<string, CollaborationLayoutBox>
  selectedAgent?: string | undefined; locatedAreas?: readonly string[] | undefined; active: boolean; hud: RefObject<HTMLDivElement | null>
  contextControl: RefObject<HTMLButtonElement | null> | null
  readingProxies: readonly HTMLElement[]
}) {
  const preferences = useContext(CollaborationMapPreferences), focus = useContext(CollaborationFocusRegions)
  // Placement reads the camera except while it moves; then names keep their slot and travel
  // with their territory, and are placed once it rests or the zoom enters another level.
  const gate = useContext(PointerRestGateContext), moving = useSyncExternalStore(gate.subscribe, gate.moving)
  const camera = usePlacementCamera(moving)
  const store = useStoreApi(), root = useRef<HTMLDivElement>(null)
  const [sizes, setSizes] = useState<ReadonlyMap<string, { budget: number; width: number; height: number; summaryHeight: number; inset: number }>>(new Map())
  const [occlusion, setOcclusion] = useState<readonly CollaborationBounds[]>([])
  const topology = useRef<readonly CollaborationArea[]>([]), original = areas.map(({ data }) => data.area)
  if (!same(topology.current, original)) topology.current = original
  const hierarchy = useMemo(() => createCollaborationHierarchy(topology.current), [topology.current])
  const originalAreaIds = useMemo(() => new Map(topology.current.map(area => [collaborationAreaNode(area.id), area.id])), [topology.current])
  const currentAreas = useMemo(() => new Set(selectedAgent
    ? [...hierarchy.members].flatMap(([id, members]) => members.includes(selectedAgent) ? [id] : [])
    : locatedAreas), [hierarchy, selectedAgent, locatedAreas])
  const obstacles = useMemo(() => new CollaborationBoundsIndex([...geometry.values()].flatMap(box => box.kind !== 'agent' ? [] : [{ box,
    x: box.x - box.width / 2, y: box.y - box.height / 2, width: box.width * 2, height: box.height * 2 }])), [geometry])
  const labels = useMemo(() => {
    const [panX = 0, panY = 0, zoom = 1, width = 0, height = 0] = camera
    if (width < 80 || height < 80) return []
    const overview = zoom < COLLABORATION_OVERVIEW_ZOOM
    const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high))
    const visible = (box: CollaborationBounds) => box.x * zoom + panX < width && (box.x + box.width) * zoom + panX > 0 && box.y * zoom + panY < height && (box.y + box.height) * zoom + panY > 0
    const visibleAreas = new Set(obstacles.query({ x: -panX / zoom, y: -panY / zoom, width: width / zoom, height: height / zoom }).flatMap(({ box }) => {
      if (!visible(box)) return []
      const id = originalAreaIds.get(box.areaId)
      return [box.areaId, ...(id ? hierarchy.ancestors.get(id) ?? [] : []).map(collaborationAreaNode)]
    }))
    const candidates = areas.flatMap(({ data }) => {
      const { box, area } = data
      if (!visible(box)) return []
      const left = (box.x + box.heading.x) * zoom + panX, top = (box.y + box.heading.y) * zoom + panY
      const headingVisible = left >= 8 && left + box.heading.width * zoom <= width - 8 && top >= 8 && top + box.heading.height * zoom <= height - 8
      if (!overview && !headingVisible && !visibleAreas.has(box.id) && !data.folded) return []
      const current = currentAreas.has(area.id)
      // A responsive text column, never a character-count approximation. The
      // browser wraps the complete name and supplies its actual block height.
      const breadcrumb = current && !overview && !headingVisible && currentAreas.size > 1 && !data.folded
      const compact = (breadcrumb || overview && zoom < .1 && !data.folded && data.totalMembers > 0) && area.kind !== 'unplaced'
      const budget = Math.min(width - 24, compact ? width <= 510 ? 122 : 190 : current || area.kind === 'project' && data.totalMembers ? 320 : 260)
      const measured = sizes.get(area.id), labelWidth = measured?.budget === budget ? measured.width : Math.min(180, budget)
      const labelHeight = measured?.budget === budget ? measured.height : 44
      const summaryHeight = measured?.budget === budget ? measured.summaryHeight : 44, inset = measured?.budget === budget ? measured.inset : 0
      const rowY = clamp(top + box.heading.height * zoom - summaryHeight - inset, 8, height - summaryHeight - inset - 8)
      const internalAbove = data.folded && data.internal.length > 0 && rowY + labelHeight > height - 8
      const summaryBottom = internalAbove ? labelHeight - inset : summaryHeight + inset
      // At whole-world scale a heading can sit over the previous cluster.
      // Put each leaf beside its own footprint, level with the inspected member.
      let x = left, y = top + box.heading.height * zoom - summaryBottom
      if (compact && overview && !data.childCount) {
        const right = (box.x + box.width) * zoom + panX
        const member = current && [...selectedBoxes.values()].find(item => item.areaId === box.id)
        const mid = member || box
        x = right + labelWidth + 20 <= width ? right + 8 : box.x * zoom + panX - labelWidth - 8
        y = (mid.y + mid.height / 2) * zoom + panY - labelHeight / 2
      }
      return [{ data, budget, breadcrumb, compact, width: labelWidth, height: labelHeight, x: clamp(x, 12, width - labelWidth - 12),
        y: clamp(y, 8, height - labelHeight - 8), summaryBottom, summaryTop: summaryBottom - summaryHeight, internalAbove, current, context: !headingVisible }]
    }).sort((a, b) => Number(b.breadcrumb) - Number(a.breadcrumb) || Number(b.current) - Number(a.current) || Number(!a.data.totalMembers) - Number(!b.data.totalMembers) || b.data.totalMembers - a.data.totalMembers || a.data.depth - b.data.depth || a.y - b.y || a.x - b.x || a.data.area.id.localeCompare(b.data.area.id))
    const placed: typeof candidates = [], clearance = 6
    // A reading card can extend well outside the tiny indexed slot of a historical Agent.
    const pinned = [...selectedBoxes.values()].map(box => ({ box }))
    const blockingAgents = (label: CollaborationBounds) => {
      const padded = { x: label.x - clearance, y: label.y - clearance, width: label.width + clearance * 2, height: label.height + clearance * 2 }
      const nearby = obstacles.query({ x: (padded.x - panX) / zoom, y: (padded.y - panY) / zoom, width: padded.width / zoom, height: padded.height / zoom })
      return [...pinned, ...nearby.filter(({ box }) => !selectedBoxes.has(box.id))].flatMap(({ box }) => {
        const hit = collaborationVisibleHitBounds(box, zoom, preferences)
        const screen = { x: hit.x * zoom + panX, y: hit.y * zoom + panY, width: hit.width * zoom, height: hit.height * zoom }
        return collaborationBoundsOverlap(padded, screen) ? [screen] : []
      })
    }
    let trailX = 12, trailY = 8, row = 0
    for (const candidate of candidates) {
      if (candidate.breadcrumb) {
        if (width <= 510 && placed.at(-1)?.breadcrumb) {
          trailX = 12; trailY = placed.at(-1)!.y + placed.at(-1)!.height + clearance
        } else if (trailX + candidate.width > width - 12) { trailX = 12; trailY += row + clearance; row = 0 }
        candidate.x = trailX; candidate.y = trailY
        trailX += candidate.width + clearance
        row = Math.max(row, candidate.height)
      }
      const pending = new Map<string, LabelSearchPoint>(), seen = new Set<string>()
      let order = 0
      const enqueue = (x: number, y: number) => {
        const actualX = clamp(x, 12, width - candidate.width - 12), actualY = clamp(y, 8, height - candidate.height - 8)
        const key = `${Math.round(actualX * 2)},${Math.round(actualY * 2)}`
        if (seen.has(key)) return
        // Keep the original proposal priority even when viewport clamping maps
        // several proposals to one cell; stable ties retain their first offer.
        const point = { key, x: actualX, y: actualY, distance: (x - candidate.x) ** 2 + (y - candidate.y) ** 2, order: order++ }
        const old = pending.get(key)
        if (!old || compareLabelSearchPoints(point, old) < 0) pending.set(key, point)
      }
      enqueue(candidate.x, candidate.y)
      let resolved = false
      for (let attempts = 0; pending.size && attempts < 64; attempts++) {
        let next: LabelSearchPoint | undefined
        for (const point of pending.values()) if (!next || compareLabelSearchPoints(point, next) < 0) next = point
        const { key, x, y } = next!
        pending.delete(key); seen.add(key)
        const label = { x, y, width: candidate.width, height: candidate.height }
        const padded = { x: x - clearance, y: y - clearance, width: label.width + clearance * 2, height: label.height + clearance * 2 }
        const blockers = [...placed.filter(other => collaborationBoundsOverlap(padded, other)), ...occlusion.filter(other => collaborationBoundsOverlap(padded, other)), ...blockingAgents(label)]
        if (!blockers.length) { placed.push({ ...candidate, x, y }); resolved = true; break }
        const left = Math.min(...blockers.map(box => box.x)), right = Math.max(...blockers.map(box => box.x + box.width))
        const top = Math.min(...blockers.map(box => box.y)), bottom = Math.max(...blockers.map(box => box.y + box.height))
        enqueue(left - label.width - clearance, y); enqueue(right + clearance, y)
        enqueue(x, top - label.height - clearance); enqueue(x, bottom + clearance)
      }
      if (!resolved) {
        // A distant dense neighborhood can occupy every local candidate. Give
        // its real identity a bounded screen gutter instead of silently losing it.
        const rows = [candidate.y, 12, height - candidate.height - 12,
          ...placed.map(box => box.y + box.height + clearance * 2),
          ...occlusion.map(box => box.y + box.height + clearance * 2)]
        // A busy cluster may have hundreds of close, conflicting labels.
        // Check its flanks before falling back to the distant screen gutter.
        const columns = [12, width - candidate.width - 12]
        if (overview) {
          const area = candidate.data.box
          columns.push(area.x * zoom + panX - candidate.width - clearance, (area.x + area.width) * zoom + panX + clearance)
          rows.push(candidate.y - candidate.height - clearance, candidate.y + candidate.height + clearance)
        }
        const gutters = columns.map(x => clamp(x, 12, width - candidate.width - 12)).flatMap(x => rows.map(y => ({ x, y: clamp(y, 12, height - candidate.height - 12) })))
          .sort((a, b) => (a.x - candidate.x) ** 2 + (a.y - candidate.y) ** 2 - (b.x - candidate.x) ** 2 - (b.y - candidate.y) ** 2)
        for (const point of gutters) {
          const label = { ...point, width: candidate.width, height: candidate.height }
          const padded = { x: label.x - clearance, y: label.y - clearance, width: label.width + clearance * 2, height: label.height + clearance * 2 }
          if ([...placed, ...occlusion].some(box => collaborationBoundsOverlap(padded, box)) || blockingAgents(label).length) continue
          placed.push({ ...candidate, ...point }); break
        }
      }
    }
    return placed
  }, [areas, camera, obstacles, sizes, occlusion, hierarchy, currentAreas, originalAreaIds, preferences, selectedBoxes])
  const mounted = labels.map(({ data, budget }) => `${data.area.id}:${budget}`).sort().join('\n')
  const readingCamera = readingProxies.length ? camera : null
  useLayoutEffect(() => {
    if (!active || !root.current) return
    const observer = new ResizeObserver(entries => setSizes(previous => {
      const next = new Map(previous)
      let changed = false
      for (const entry of entries) {
        const element = entry.target as HTMLElement, id = element.dataset.regionId!, size = entry.borderBoxSize[0]
        if (!size || !size.inlineSize || !size.blockSize) continue
        const budget = Number.parseFloat(element.style.maxWidth)
        const width = Math.ceil(size.inlineSize), height = Math.ceil(size.blockSize), old = previous.get(id)
        const summary = element.querySelector<HTMLElement>('.collaboration-area__summary')?.getBoundingClientRect()
        // Only the stable identity/action row anchors a fold. The complete
        // label still reserves room for its separately disclosed internal links.
        const summaryHeight = summary?.height ? Math.ceil(summary.height) : height
        const label = summary?.height ? element.getBoundingClientRect() : null
        const inset = label && summary ? Math.max(0, Math.round(element.dataset.internalAbove === 'true' ? label.bottom - summary.bottom : summary.top - label.top)) : 0
        if (old?.budget !== budget || old.width !== width || old.height !== height || old.summaryHeight !== summaryHeight || old.inset !== inset) { next.set(id, { budget, width, height, summaryHeight, inset }); changed = true }
      }
      return changed ? next : previous
    }))
    const window = root.current.ownerDocument.defaultView!
    const frame = window.requestAnimationFrame(() => { for (const element of root.current?.children ?? []) observer.observe(element) })
    return () => { window.cancelAnimationFrame(frame); observer.disconnect() }
  }, [mounted, active])
  useLayoutEffect(() => {
    const element = hud.current
    if (!active || !element) return
    const navigator = minimap ? element.parentElement!.querySelector('.collaboration-minimap') : null
    const update = () => {
      const canvas = element.parentElement!.getBoundingClientRect()
      const surfaces = [...element.children].filter(child => child.classList.contains('collaboration-canvas__controls') || child.classList.contains('collaboration-canvas__legend') || child.classList.contains('collaboration-canvas__issue'))
      if (contextControl?.current) surfaces.push(contextControl.current)
      if (navigator) surfaces.push(navigator)
      surfaces.push(...readingProxies)
      const next = surfaces.map(child => {
        const box = child.getBoundingClientRect()
        return { x: box.x - canvas.x, y: box.y - canvas.y, width: box.width, height: box.height }
      })
      setOcclusion(previous => previous.length === next.length && previous.every((box, index) => {
        const other = next[index]!; return box.x === other.x && box.y === other.y && box.width === other.width && box.height === other.height
      }) ? previous : next)
    }
    // Only held readers add camera-dependent measurement. Their actual screen
    // footprints include the inverse-zoom transform and can change with text.
    if (readingProxies.length || minimap) update()
    const dock = navigator && new MutationObserver(update)
    if (navigator && dock) dock.observe(navigator, { attributes: true, attributeFilter: ['data-dock'] })
    const observer = new ResizeObserver(update), window = element.ownerDocument.defaultView!
    const frame = window.requestAnimationFrame(() => { update(); observer.observe(element.parentElement!); observer.observe(element); for (const child of element.children) observer.observe(child); if (contextControl?.current) observer.observe(contextControl.current); for (const proxy of readingProxies) observer.observe(proxy) })
    return () => { window.cancelAnimationFrame(frame); observer.disconnect(); dock?.disconnect() }
  }, [active, hud, contextControl, readingProxies, readingCamera, minimap])
  // Labels were placed for the held camera. Until the next placement each keeps its slot and
  // travels with its own heading's world point, through direct style writes, never a React
  // render or a placement pass. A name pinned to the edge because its heading is off-screen
  // stays on the screen and off the screen-fixed controls while it travels.
  useLayoutEffect(() => {
    const element = root.current
    if (!element) return
    const [placedX = 0, placedY = 0, placedZoom = 1] = camera
    const anchors = labels.flatMap(({ data, x, y, width, height, context, breadcrumb }, index) => {
      const label = element.children[index] as HTMLElement | undefined
      return label ? [{ label, worldX: data.box.x + data.box.heading.x, worldY: data.box.y + data.box.heading.y + data.box.heading.height, x, y, width, height, context, breadcrumb }] : []
    })
    const follow = ({ transform: [x, y, zoom], width, height }: { transform: [number, number, number]; width: number; height: number }) => {
      for (const anchor of anchors) {
        if (anchor.breadcrumb) { anchor.label.style.translate = ''; continue }
        let dx = anchor.worldX * (zoom - placedZoom) + x - placedX, dy = anchor.worldY * (zoom - placedZoom) + y - placedY
        if (anchor.context) {
          const left = Math.max(12, Math.min(anchor.x + dx, width - anchor.width - 12))
          let top = Math.max(8, Math.min(anchor.y + dy, height - anchor.height - 8))
          for (const box of occlusion) if (collaborationBoundsOverlap({ x: left, y: top, width: anchor.width, height: anchor.height }, box)) {
            const above = box.y - anchor.height - 6
            top = above >= 8 ? above : Math.min(box.y + box.height + 6, height - anchor.height - 8)
          }
          dx = left - anchor.x; dy = top - anchor.y
        }
        anchor.label.style.translate = dx || dy ? `${dx}px ${dy}px` : ''
      }
    }
    follow(store.getState())
    return store.subscribe(follow)
  }, [store, camera, labels, occlusion])
  // Names live inside the camera surface, so wheel, pinch and drag over them move the map.
  const surface = useStore(state => state.domNode?.querySelector<HTMLElement>('.react-flow__renderer') ?? null)
  const layer = <div ref={root} className="collaboration-region-labels">{labels.map(({ data, x, y, budget, width, height, summaryBottom, summaryTop, internalAbove, context, current, breadcrumb, compact }) => <div key={data.area.id} className="collaboration-area__overview-label" data-region-id={data.area.id} data-area-id={data.box.id} data-kind={data.area.kind} data-depth={data.depth} data-empty={!data.totalMembers && !data.childCount || undefined} data-context={context || undefined} data-compact={compact || undefined} data-breadcrumb={breadcrumb || undefined} data-current={current || undefined} data-recede={focus !== null && !focus.has(data.area.id) || undefined} data-internal-above={internalAbove || undefined} data-label-width={width} data-label-height={height} style={{ left: x, top: y, maxWidth: budget, '--collaboration-summary-bottom': `${summaryBottom}px`, '--collaboration-summary-top': `${summaryTop}px` } as CSSProperties}>
    <RegionIdentity data={data} compact={compact} hasChildren={data.childCount > 0} onToggle={() => data.onToggle({ x, y: y + summaryBottom })} />
  </div>)}</div>
  return surface ? createPortal(layer, surface) : layer
})

/** The camera that label placement reads. While the camera moves (a direct gesture or an
 * animated move) it holds the last placed camera, so names are never re-placed per frame. A
 * resize, the rest, an instant move, and a zoom into or out of the overview level, where the
 * set of names changes, are taken at once. */
function usePlacementCamera(moving: boolean) {
  // While held the selector returns the held array, so the layer does not even re-render per
  // frame; the follow effect moves names by direct style writes instead.
  const held = useRef<readonly number[] | null>(null)
  const select = useCallback((state: { transform: [number, number, number]; width: number; height: number }) => {
    const next = [...state.transform, state.width, state.height], old = held.current
    if (moving && old && old[3] === next[3] && old[4] === next[4] && (old[2]! < COLLABORATION_OVERVIEW_ZOOM) === (next[2]! < COLLABORATION_OVERVIEW_ZOOM)) return old
    return held.current = next
  }, [moving])
  return useStore(select, same)
}

function RegionIdentity({ data, compact, hasChildren, onToggle }: { data: Region; compact: boolean; hasChildren: boolean; onToggle(): void }) {
  const { area } = data, target = area.iconTarget
  const { manualIcon, configuredHost } = useAppStore(useShallow(state => ({
    manualIcon: target ? state.spaceObjectIcons[target.key] ?? null : null,
    configuredHost: state.config?.hosts.find(host => host.id === area.hostId)
  })))
  const host = hostIdentityProjection(area.hostId, configuredHost)
  return <>
    <button type="button" className="collaboration-area__summary nodrag" aria-label={`Locate ${area.name} · ${data.totalMembers} Agents${hasChildren ? ' including subspaces' : ''}`} onClick={data.onLocate} title={area.issue ?? `${COLLABORATION_AREA_KINDS[area.kind].label} · ${area.name}`}>
      <span className="collaboration-area__identity" aria-hidden="true">{target ? <SpaceObjectIcon kind={target.kind} name={target.name} manualIcon={manualIcon}
        {...(area.workspaceId ? { workspaceId: area.workspaceId } : {})} folderIdentityKey={target.kind === 'folder' ? target.key : undefined}
        avatarWorkspaceId={target.avatarTarget?.workspaceId} avatarTopicId={target.avatarTarget?.topicId} avatarObjectKey={target.avatarTarget?.objectKey}
        imageTarget={target.imageTarget} visible={false} /> : <SemanticIcon name={COLLABORATION_AREA_KINDS[area.kind].icon} size={18} />}</span>
      <span className="collaboration-area__name"><strong>{area.name}</strong><span className="collaboration-area__meta"><em>{COLLABORATION_AREA_KINDS[area.kind].label}</em><small>{data.totalMembers}{compact ? null : <> {data.totalMembers === 1 ? 'Agent' : 'Agents'}{hasChildren ? ' incl. subspaces' : ''}</>}</small>{host.kind !== 'local' ? <HostBadge host={host} context="Host" /> : null}</span></span>
      <i className="collaboration-area__activity" style={data.activity && { backgroundColor: focusRelationStyle(data.activity.pulse.kind).color }} data-kind={data.activity?.pulse.kind} aria-hidden={!data.activity || undefined} aria-label={data.activity ? data.activity.pulse.kind === 'communication' ? 'Recent message activity' : 'Recent dispatch update' : undefined} />
    </button>
    {data.folded && data.internal.length ? <button type="button" className="collaboration-area__internal nodrag" aria-label={`${area.name}: ${data.internal.length} internal connections`} onClick={data.onInspect}>{data.internal.length} internal connections<SemanticIcon name="navigation.next" size={11} /></button> : null}
    {data.totalMembers || hasChildren ? <button type="button" className="collaboration-area__fold nodrag" aria-label={`${data.folded ? 'Expand' : 'Collapse'} ${area.name}`} aria-expanded={!data.folded} onClick={onToggle}><SemanticIcon name={data.folded ? 'navigation.next' : 'navigation.down'} size={12} /></button> : null}
  </>
}
