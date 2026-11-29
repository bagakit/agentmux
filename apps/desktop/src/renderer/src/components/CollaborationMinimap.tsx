import { memo, useContext, useLayoutEffect, useMemo, useRef, type PointerEvent } from 'react'
import { useReactFlow, useStoreApi } from '@xyflow/react'
import { PointerRestGateContext } from '../lib/pointer-rest-gate'
import type { CollaborationLayoutBox } from '../lib/collaboration-layout-engine'

const width = 168, height = 108, inset = 8
type Area = { data: { box: CollaborationLayoutBox; envelope: string; depth: number } }

/** Fit the original world once. Only the window outline follows camera frames. */
export function minimapWorld(geometry: ReadonlyMap<string, CollaborationLayoutBox>) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const box of geometry.values()) {
    left = Math.min(left, box.x); top = Math.min(top, box.y)
    right = Math.max(right, box.x + box.width); bottom = Math.max(bottom, box.y + box.height)
  }
  const scale = Math.min((width - inset * 2) / Math.max(1, right - left), (height - inset * 2) / Math.max(1, bottom - top))
  const x = (width - (left + right) * scale) / 2, y = (height - (top + bottom) * scale) / 2
  const point = (box: CollaborationLayoutBox) => ({ x: x + (box.x + box.width / 2) * scale, y: y + (box.y + box.height / 2) * scale })
  let nodes = ''
  for (const box of geometry.values()) if (box.kind === 'agent') {
    const p = point(box)
    nodes += 'M' + p.x.toFixed(1) + ' ' + p.y.toFixed(1) + 'h.01'
  }
  return { x, y, scale, nodes, point, left, top, right, bottom }
}

export const CollaborationMinimap = memo(function CollaborationMinimap({ geometry, areas, selected, onMove }: {
  geometry: ReadonlyMap<string, CollaborationLayoutBox>; areas: readonly Area[]
  selected: CollaborationLayoutBox | undefined; onMove(): void
}) {
  const store = useStoreApi(), flow = useReactFlow()
  const world = useMemo(() => minimapWorld(geometry), [geometry])
  const panel = useRef<HTMLDivElement>(null), frame = useRef<SVGRectElement>(null)
  const gate = useContext(PointerRestGateContext)
  const drag = useRef<{ id: number; x: number; y: number; bounds: DOMRect } | null>(null)
  const finish = () => {
    drag.current = null
    gate.end('minimap')
  }
  const release = (event: PointerEvent<SVGSVGElement>) => {
    if (drag.current?.id === event.pointerId) finish()
  }
  useLayoutEffect(() => finish, [gate])
  const pin = selected && world.point(selected)
  useLayoutEffect(() => {
    const rect = frame.current!, element = panel.current!
    const paint = ({ transform: [x, y, zoom], width: w, height: h }: ReturnType<typeof store.getState>) => {
      // Keep the inspected card clear without moving its camera. Never move
      // the navigator from under a captured pointer.
      if (!drag.current) {
        const cx = selected ? (selected.x + selected.width / 2) * zoom + x : Infinity
        const cy = selected ? (selected.y + selected.height / 2) * zoom + y : Infinity
        const near = cx >= -120 && cx <= Math.min(w / 2, 194 + Math.max(101, 125 * zoom))
          && cy >= h - 132 - Math.max(39, 47 * zoom) && cy <= h + 60
        const dock = near ? 'right' : 'left'
        if (element.dataset.dock !== dock) element.dataset.dock = dock
      }
      const ratio = world.scale / zoom
      const left = world.x - x * ratio, top = world.y - y * ratio
      const bounded = (v: number, limit: number) => Math.min(limit - 2, Math.max(2, v))
      // Even at close zoom keep the drag handle around, not under, its pin.
      const sizeX = Math.max(12, w * ratio), sizeY = Math.max(10, h * ratio)
      const l = bounded(left + (w * ratio - sizeX) / 2, width)
      const t = bounded(top + (h * ratio - sizeY) / 2, height)
      rect.setAttribute('x', String(l)); rect.setAttribute('y', String(t))
      rect.setAttribute('width', String(Math.max(2, bounded(left + (w * ratio + sizeX) / 2, width) - l)))
      rect.setAttribute('height', String(Math.max(2, bounded(top + (h * ratio + sizeY) / 2, height) - t)))
    }
    paint(store.getState())
    return store.subscribe(paint)
  }, [store, world, selected])
  const move = (event: PointerEvent<SVGSVGElement>, start: boolean) => {
    const svg = event.currentTarget, bounds = drag.current?.bounds ?? svg.getBoundingClientRect()
    const x = ((event.clientX - bounds.left) * width / bounds.width - world.x) / world.scale
    const y = ((event.clientY - bounds.top) * height / bounds.height - world.y) / world.scale
    const { width: w, height: h, transform: [panX, panY, zoom] } = store.getState()
    if (start) {
      const hold = event.target === frame.current
      drag.current = { id: event.pointerId, bounds, x: hold ? (w / 2 - panX) / zoom - x : 0, y: hold ? (h / 2 - panY) / zoom - y : 0 }
      svg.setPointerCapture(event.pointerId)
      gate.begin('minimap')
      onMove()
    }
    const delta = drag.current
    if (delta?.id === event.pointerId) {
      const cx = Math.min(world.right, Math.max(world.left, x + delta.x))
      const cy = Math.min(world.bottom, Math.max(world.top, y + delta.y))
      void flow.setViewport({ x: w / 2 - cx * zoom, y: h / 2 - cy * zoom, zoom })
    }
  }
  return <div ref={panel} className="collaboration-minimap nopan nowheel" title="Click to move · Drag the viewport · Arrow keys to pan">
    <svg viewBox="0 0 168 108" tabIndex={0} role="group" aria-label="Map navigator" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
      onPointerDown={event => { if (event.isPrimary && event.button === 0) move(event, true) }}
      onPointerMove={event => { if (drag.current?.id === event.pointerId) move(event, false) }}
      onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
      onKeyDown={event => {
        const { width: w, height: h, transform: [x, y, zoom] } = store.getState()
        const step = { ArrowLeft: [w, 0], ArrowRight: [-w, 0], ArrowUp: [0, h], ArrowDown: [0, -h] }[event.key]
        if (step) {
          event.preventDefault(); event.stopPropagation(); onMove()
          void flow.setViewport({ x: x + step[0]! / 3, y: y + step[1]! / 3, zoom })
        }
      }}>
      <g transform={`translate(${world.x},${world.y}) scale(${world.scale})`}>
        {areas.map(({ data }) => <path key={data.box.id} d={data.envelope} transform={`translate(${data.box.x},${data.box.y})`}
          className="collaboration-minimap__land" vectorEffect="non-scaling-stroke" />)}
      </g>
      <path d={world.nodes} stroke="var(--text-2)" strokeWidth="1.7" strokeLinecap="round" opacity=".72" />
      <rect ref={frame} className="collaboration-minimap__window" rx="2" />
      {pin ? <circle cx={pin.x} cy={pin.y} r="2.9" fill="var(--green)" stroke="var(--surface-0)" strokeWidth="1.4" pointerEvents="none" /> : null}
    </svg>
  </div>
})
