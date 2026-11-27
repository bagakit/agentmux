import { ViewportPortal, useStore, useViewport, type XYPosition } from '@xyflow/react'
import { SemanticIcon, type SemanticIconId } from '@agentmux/client-ui/icons'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import type { MeshLocation } from '../../../../shared/mesh-map-locations'
import { useHostConnectionHint } from '../HostConnectionTooltip'
import land from './mesh-world.svg'

export const WORLD_WIDTH = 1000
export const WORLD_HEIGHT = WORLD_WIDTH / 2
export function projectMeshLocation({ latitude, longitude }: MeshLocation): XYPosition {
  return { x: (longitude + 180) * WORLD_WIDTH / 360, y: (90 - latitude) * WORLD_HEIGHT / 180 }
}

export function unprojectMeshLocation({ x, y }: XYPosition): MeshLocation {
  return { latitude: 90 - y * 180 / WORLD_HEIGHT, longitude: x * 360 / WORLD_WIDTH - 180 }
}

const meridians = Array.from({ length: 11 }, (_, index) => (index - 5) * 30)
const parallels = meridians.filter(degrees => Math.abs(degrees) < 90)

export function MeshAtlas({ children }: { children?: ReactNode }) {
  return <div className="mesh-geography__atlas" aria-hidden="true">
    <img className="mesh-geography__land" src={land} alt="" draggable={false} />
    <svg className="mesh-geography__grid" viewBox={`0 0 ${WORLD_WIDTH} ${WORLD_HEIGHT}`}>
      {meridians.map(longitude => {
        const { x } = projectMeshLocation({ longitude, latitude: 0 })
        return <line key={longitude} x1={x} x2={x} y1={0} y2={WORLD_HEIGHT} />
      })}
      {parallels.map(latitude => {
        const { y } = projectMeshLocation({ longitude: 0, latitude })
        return <line key={latitude} x1={0} x2={WORLD_WIDTH} y1={y} y2={y} data-equator={latitude === 0 || undefined} />
      })}
      {children}
    </svg>
  </div>
}

export type GeographicNode = {
  id: string
  label: string
  icon: SemanticIconId
  summary: string
  position?: XYPosition | undefined
  location: string
  approximate?: boolean | undefined
  hostId?: string | undefined
  deviceId?: string | undefined
  selected: boolean
  dimmed?: boolean | undefined
  select(): void
}

const MARKER_HEIGHT = 24

export function MeshGeography({ nodes, onSelect }: { nodes: GeographicNode[]; onSelect(node: GeographicNode): void }) {
  const { x, y, zoom } = useViewport()
  const width = useStore(state => state.width)
  const height = useStore(state => state.height)
  const marks: { node: GeographicNode; anchor: XYPosition; left: number; top: number; width: number; west: boolean }[] = []
  for (const node of nodes) {
    if (!node.position) continue
    const anchor = { x: x + node.position.x * zoom, y: y + node.position.y * zoom }
    if (width && height && (anchor.x < 0 || anchor.x > width || anchor.y < 0 || anchor.y > height)) continue
    const markerWidth = Math.min(174, 34 + node.label.length * 9)
    const clampLeft = (left: number) => Math.max(3, Math.min(left, width ? width - markerWidth - 3 : Infinity))
    const east = clampLeft(anchor.x - 13), west = clampLeft(anchor.x - markerWidth - 16)
    const lastTop = height ? height - MARKER_HEIGHT - 3 : Infinity
    const near = Math.max(3, Math.min(anchor.y - MARKER_HEIGHT / 2, lastTop))
    const collides = (left: number, top: number) => marks.some(mark => left < mark.left + mark.width + 3 && left + markerWidth + 3 > mark.left
      && Math.abs(top - mark.top) < MARKER_HEIGHT + 3)
    let placement = { left: east, top: near, west: false }
    // Try both sides of the anchor before offsetting farther from its coordinates.
    for (let step = 0; ; step++) {
      const distance = Math.ceil(step / 2) * (MARKER_HEIGHT + 3)
      if (near + distance > lastTop && near - distance < 3) break
      const top = near + (step % 2 ? distance : -distance)
      if (top < 3 || top > lastTop) continue
      if (!collides(east, top)) { placement = { left: east, top, west: false }; break }
      if (!collides(west, top)) { placement = { left: west, top, west: true }; break }
    }
    marks.push({ node, anchor, ...placement, width: markerWidth })
  }
  return <>
    <ViewportPortal><div className="mesh-geography" aria-hidden="true" style={{ width: WORLD_WIDTH }}><MeshAtlas /></div></ViewportPortal>
    <div className="mesh-geography__overlay">
      <svg className="mesh-geography__leaders" aria-hidden="true">
        {marks.map(({ node, anchor, left, top, width, west }) => {
          const center = { x: left + (west ? width - 13 : 13), y: top + MARKER_HEIGHT / 2 }
          if (Math.hypot(anchor.x - center.x, anchor.y - center.y) < 4) return null
          return <g key={node.id} data-selected={node.selected || undefined}>
            <line x1={anchor.x} y1={anchor.y} x2={center.x} y2={center.y} /><circle cx={anchor.x} cy={anchor.y} r="2.5" />
          </g>
        })}
      </svg>
      {marks.map(({ node, left, top, width, west }) => <button type="button" key={node.id}
        className="mesh-geography__marker nopan nodrag" style={{ left, top, width }}
        data-geographic-point={node.id} data-world-x={node.position?.x} data-world-y={node.position?.y}
        data-approximate={node.approximate || undefined} data-dimmed={node.dimmed || undefined} data-west={west || undefined}
        aria-pressed={node.selected} onClick={() => onSelect(node)} title={node.label}>
        <span className="mesh-geography__marker-icon"><SemanticIcon name={node.icon} size={13} aria-hidden="true" /></span>
        <span>{node.label}</span>
      </button>)}
    </div>
  </>
}

export function MeshGeographyDirectory({ nodes, reveal }: { nodes: GeographicNode[]; reveal: { id: string } | undefined }) {
  const scroll = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const list = scroll.current
    const row = list && Array.from(list.querySelectorAll<HTMLElement>('[data-geography-row]')).find(item => item.dataset.geographyRow === reveal?.id)
    if (!list || !row) return
    const viewport = list.getBoundingClientRect(), target = row.getBoundingClientRect()
    const canvas = list.closest('.mesh-geography__layout')?.querySelector('.mesh-explorer__canvas')?.getBoundingClientRect()
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
    if (canvas && viewport.top >= canvas.bottom && viewport.left < canvas.right) {
      row.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior })
      return
    }
    const top = target.top - viewport.top - 4, bottom = target.bottom - viewport.bottom + 4
    const distance = top < 0 ? top : bottom > 0 ? bottom : 0
    if (distance) list.scrollBy({ top: distance, behavior })
  }, [reveal])
  const ordered = [...nodes].sort((a, b) => Number(Boolean(b.position)) - Number(Boolean(a.position)))
  return <section className="mesh-geography__directory" aria-label="Map nodes">
    <header><h4>Nodes</h4><span>{nodes.length}</span></header>
    <div className="mesh-geography__scroll" ref={scroll}>
      <ul>{ordered.map(node => <GeographicDirectoryRow key={node.id} node={node} />)}</ul>
    </div>
  </section>
}

function GeographicDirectoryRow({ node }: { node: GeographicNode }) {
  const connection = useHostConnectionHint(node.hostId ?? null, node.label)
  const summary = node.hostId ? connection.summary.replace(/^Current: /, '') : node.summary
  const location = node.location || 'Location unknown'
  return <li><button type="button" data-geography-row={node.id} data-host-node={node.hostId} data-mesh-device={node.deviceId}
    aria-pressed={node.selected} data-dimmed={node.dimmed || undefined} onClick={node.select}>
    <SemanticIcon name={node.icon} size={16} aria-hidden="true" />
    <span><strong title={node.label}>{node.label}</strong><small title={summary}>{summary}</small><small title={location}>{location}</small></span>
  </button></li>
}
