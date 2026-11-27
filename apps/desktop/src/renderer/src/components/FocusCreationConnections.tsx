import { useId, useLayoutEffect, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { FocusCreationEdge } from '../lib/focus-agent-creations'
import { FOCUS_CREATION_RING_RADIUS, focusCardLinkPath } from '../lib/focus-card-link-path'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'

const CreatedByIcon = semanticIconComponent('object.agent-created-by')
const CreatedOthersIcon = semanticIconComponent('object.agent-created-others')
const linkObstacles = '[data-focus-card-key], .focus-context-group__bucket, .focus-context-group__count, .focus-context-group__pending, .focus-project-lanes__axis, .focus-project-frame__title > :is(button, span), .focus-topic-section'
const linkContent = '[data-focus-scan-card] .focus-context__copy, [data-focus-card-footer] .focus-creation-mark, .focus-context-group__bucket, .focus-project-lanes__axis, .focus-topic-section'

type RingCenter = { x: number; y: number }
type Connection = FocusCreationEdge & { path: string; outgoing: RingCenter; incoming: RingCenter }
type ConnectionPreview = { index: number; x: number; y: number; placement: 'right-start' | 'top' }

export function FocusCreationMarks({ createdBy, createdAgents }: {
  createdBy?: string | undefined
  createdAgents?: string | undefined
}) {
  if (!createdBy && !createdAgents) return null
  return <span className="focus-creation-marks" aria-hidden="true">
    {createdAgents ? <span className="focus-creation-mark" data-focus-creation-port="outgoing" title={createdAgents}><CreatedOthersIcon size={12} strokeWidth={2} /></span> : null}
    {createdBy ? <span className="focus-creation-mark" data-focus-creation-port="incoming" title={createdBy}><CreatedByIcon size={12} strokeWidth={2} /></span> : null}
  </span>
}

function CreationConnectionHint({ edge, x, y, placement }: Omit<ConnectionPreview, 'index'> & { edge: Connection }) {
  const anchor = useRef<SVGRectElement>(null)
  const tooltip = useWorkbenchNameTooltip(edge.creator, `Created ${edge.child}`, false, { placement, pointerPassThrough: true })
  const show = useRef(tooltip.showFor)
  show.current = tooltip.showFor
  useLayoutEffect(() => { if (anchor.current) show.current(anchor.current) }, [x, y])
  return <><rect ref={anchor} x={x} y={y} width="1" height="1" fill="none" aria-hidden="true" />{tooltip.content}</>
}

/** Read visible cards and their text bounds while a selected relationship can be drawn. */
export function FocusCreationConnections({ edges }: {
  edges: readonly FocusCreationEdge[]
}) {
  const svg = useRef<SVGSVGElement>(null)
  const arrow = useId()
  const [paths, setPaths] = useState<readonly Connection[]>([])
  const [pointer, setPointer] = useState<ConnectionPreview | null>(null)
  const [keyboard, setKeyboard] = useState<ConnectionPreview | null>(null)
  useLayoutEffect(() => {
    const layer = svg.current, port = layer?.parentElement
    if (!layer || !port) return
    const window = port.ownerDocument.defaultView!
    const endpointKeys = new Set(edges.flatMap(edge => [edge.from, edge.to]))
    let nodes = new Map<string, HTMLElement[]>(), frame = 0
    const observe = typeof window.ResizeObserver === 'undefined' ? null : new window.ResizeObserver(schedule)
    const intersecting = (box: DOMRect, view: DOMRect) => box.width > 0 && box.height > 0 &&
      box.right > view.left && box.bottom > view.top && box.left < view.right && box.top < view.bottom
    function measure() {
      if (!port || !layer || !window) return
      frame = 0
      const origin = layer.getBoundingClientRect(), bounds = port.getBoundingClientRect()
      // A thin overlay scrollbar covers the gutter without reducing clientWidth.
      const overlayInset = port.scrollHeight > port.clientHeight && port.offsetWidth === port.clientWidth ? 7 : 0
      const view = new window.DOMRect(bounds.left, bounds.top, port.clientWidth - overlayInset, port.clientHeight)
      const boxes = new Map<Element, DOMRect>()
      const box = (node: Element) => {
        const previous = boxes.get(node)
        if (previous) return previous
        const bounds = node.getBoundingClientRect()
        boxes.set(node, bounds)
        return bounds
      }
      const endpoint = (key: string, direction: 'incoming' | 'outgoing') => (nodes.get(key) ?? []).flatMap(node => {
        const rect = box(node)
        const mark = node.querySelector(`[data-focus-card-footer] [data-focus-creation-port="${direction}"]`)
        if (!mark || !intersecting(rect, view)) return []
        const markBox = box(mark)
        const badge = { x: markBox.left + markBox.width / 2, y: markBox.top + markBox.height / 2 }
        const clearance = FOCUS_CREATION_RING_RADIUS + 1
        const strip = node.hasAttribute('data-focus-agent-pin') ? node.parentElement : null
        const clip = strip ? box(strip) : view
        const fits = badge.x - clearance >= Math.max(view.left, clip.left) && badge.x + clearance <= Math.min(view.right, clip.right) &&
          badge.y - clearance >= Math.max(view.top, clip.top) && badge.y + clearance <= Math.min(view.bottom, clip.bottom)
        return fits && markBox.width > 0 && markBox.height > 0 ? [{ rect, badge, lastMark: !mark.nextElementSibling }] : []
      })
      const visible = edges.flatMap(pair => {
        const from = endpoint(pair.from, 'outgoing'), to = endpoint(pair.to, 'incoming')
        return from.length === 1 && to.length === 1 ? [{ pair, from: from[0]!, to: to[0]! }] : []
      })
      const obstacles: DOMRect[] = []
      const content: DOMRect[] = []
      if (visible.length) for (const lane of port.children) {
        if (lane === layer || !intersecting(box(lane), view)) continue
        if (lane.matches(linkObstacles)) obstacles.push(box(lane))
        for (const element of lane.querySelectorAll(linkObstacles)) {
          const bounds = box(element)
          if (intersecting(bounds, view)) obstacles.push(bounds)
        }
        for (const element of lane.querySelectorAll(linkContent)) {
          const bounds = box(element)
          if (intersecting(bounds, view)) content.push(bounds)
        }
      }
      const relativeCenter = ({ x, y }: RingCenter) => ({ x: x - origin.left, y: y - origin.top })
      const next = visible.flatMap(({ pair, from, to }) => {
        const path = focusCardLinkPath(from.rect, to.rect, origin, view, obstacles, content, {
          outgoing: from.badge, incoming: to.badge, outgoingAtRight: from.lastMark
        })
        return path ? [{ ...pair, path, outgoing: relativeCenter(from.badge), incoming: relativeCenter(to.badge) }] : []
      })
      setPaths(previous => previous.length === next.length &&
        previous.every((item, index) => {
          const current = next[index]
          return current && item.from === current.from && item.to === current.to && item.path === current.path &&
            item.creator === current.creator && item.child === current.child &&
            item.outgoing.x === current.outgoing.x && item.outgoing.y === current.outgoing.y &&
            item.incoming.x === current.incoming.x && item.incoming.y === current.incoming.y
        }) ? previous : next)
    }
    function schedule() { if (!frame) frame = window.requestAnimationFrame(measure) }
    function refresh() {
      if (!port) return
      observe?.disconnect()
      observe?.observe(port)
      nodes = new Map()
      for (const key of endpointKeys) {
        const slots = [...port.querySelectorAll<HTMLElement>(`[data-focus-card-key="${window.CSS.escape(key)}"]`)]
        const targets = slots.filter(slot => slot.querySelector('button.focus-context, button.focus-agent-pin__open'))
        nodes.set(key, targets)
        for (const target of targets) {
          observe?.observe(target)
          const group = target.closest('.focus-project-lanes__groups')
          if (group) observe?.observe(group)
        }
      }
      schedule()
    }
    const mutations = new window.MutationObserver(records => {
      const changes = records.filter(change => !layer.contains(change.target))
      if (!changes.length) return
      const targetsChanged = changes.some(change => {
        if (change.type === 'attributes') return change.attributeName === 'hidden' || change.attributeName === 'data-collapsed'
        return [...change.addedNodes, ...change.removedNodes].some(node => {
          if (!(node instanceof window.Element)) return false
          const slot = node.closest<HTMLElement>('[data-focus-card-key]')
          return slot ? endpointKeys.has(slot.dataset.focusCardKey ?? '') : Boolean(node.querySelector('[data-focus-card-key]'))
        })
      })
      if (targetsChanged) refresh()
      else schedule()
    })
    mutations.observe(port, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'data-collapsed', 'data-focus-card-slots', 'style'] })
    port.addEventListener('scroll', schedule, { passive: true, capture: true })
    refresh()
    return () => {
      window.cancelAnimationFrame(frame)
      port.removeEventListener('scroll', schedule, true)
      observe?.disconnect()
      mutations.disconnect()
    }
  }, [edges])

  useLayoutEffect(() => {
    const layer = svg.current, port = layer?.parentElement
    setPointer(null)
    setKeyboard(null)
    if (!port || !layer || !paths.length) return
    // Observe the gutters through the scrollport. The SVG never intercepts card input.
    const targets = Array.from(layer.querySelectorAll<SVGPathElement>('.focus-creation-hit'))
    const leave = () => setPointer(null)
    const move = (event: PointerEvent) => {
      const target = event.target as Element
      if (event.pointerType === 'touch' || event.buttons || target.closest('[data-focus-card-key], button, a, .focus-context-group__bucket, .focus-project-lanes__axis')) {
        leave()
        return
      }
      const origin = layer.getBoundingClientRect()
      const x = event.clientX - origin.left, y = event.clientY - origin.top
      const point = layer.createSVGPoint()
      point.x = x; point.y = y
      const index = targets.findIndex(path => path.isPointInStroke(point))
      const hit = targets[index]
      if (!hit) { leave(); return }
      point.y = y - 8
      const above = hit.isPointInStroke(point)
      point.y = y + 8
      const placement = above || hit.isPointInStroke(point) ? 'right-start' : 'top'
      setPointer(previous => previous?.index === index ? previous : { index, x, y, placement })
    }
    port.addEventListener('pointermove', move, { passive: true })
    port.addEventListener('pointerleave', leave)
    port.addEventListener('scroll', leave, { passive: true })
    return () => {
      port.removeEventListener('pointermove', move)
      port.removeEventListener('pointerleave', leave)
      port.removeEventListener('scroll', leave)
    }
  }, [paths])

  const preview = pointer ?? keyboard
  const active = preview && paths[preview.index]
  const rings = new Map<string, { card: string; direction: 'incoming' | 'outgoing'; center: RingCenter; emphasized: boolean }>()
  for (const edge of paths) for (const [direction, card, center] of [
    ['outgoing', edge.from, edge.outgoing], ['incoming', edge.to, edge.incoming]
  ] as const) {
    const key = JSON.stringify([card, direction])
    rings.set(key, { card, direction, center, emphasized: active === edge || rings.get(key)?.emphasized === true })
  }
  return <svg ref={svg} className="focus-creation-connections" data-preview={Boolean(active) || undefined}
    aria-label="Agent creation relationships" aria-hidden={paths.length ? undefined : true}>
    <defs>
      <marker id={arrow} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto" markerUnits="userSpaceOnUse">
        <path className="focus-creation-arrow" d="M 1 1 L 7 4 L 1 7 Z" />
      </marker>
    </defs>
    {paths.map(({ from, to, path }) => <path key={JSON.stringify([from, to])} className="focus-creation-underlay" d={path} aria-hidden="true" />)}
    {paths.map((edge, index) => {
      const { from, to, path } = edge
      return <g key={JSON.stringify([from, to])} className="focus-creation-edge" role="img" tabIndex={0}
        aria-label={`${edge.creator} created ${edge.child}`} data-preview={preview?.index === index || undefined}
        onFocus={event => {
          const line = event.currentTarget.querySelector<SVGPathElement>('.focus-creation-line')!
          const middle = line.getTotalLength() / 2
          const { x, y } = line.getPointAtLength(middle)
          const nearby = line.getPointAtLength(middle + 2)
          setKeyboard({ index, x, y, placement: Math.abs(nearby.y - y) > Math.abs(nearby.x - x) ? 'right-start' : 'top' })
        }}
        onBlur={() => setKeyboard(null)}>
        <path className="focus-creation-hit" d={path} />
        <path data-focus-creation-from={from} data-focus-creation-to={to} className="focus-creation-line" d={path}
          markerEnd={`url(#${arrow})`} />
        {preview?.index === index ? <path className="focus-creation-pulse" d={path} pathLength="100" /> : null}
      </g>
    })}
    {[...rings].map(([key, { card, direction, center, emphasized }]) => <circle key={key} className="focus-creation-ring"
      data-focus-creation-ring={direction} data-focus-creation-ring-card={card} data-preview={emphasized || undefined}
      cx={center.x} cy={center.y} r={FOCUS_CREATION_RING_RADIUS} aria-hidden="true" />)}
    {active && preview ? <CreationConnectionHint key={JSON.stringify([active.from, active.to])} edge={active}
      x={preview.x} y={preview.y} placement={preview.placement} /> : null}
  </svg>
}
