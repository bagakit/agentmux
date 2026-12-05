import { layoutFocusCardLinks, type CardLinkLayout } from '../lib/focus-card-link-layout'
import { CollaborationBoundsIndex } from '../lib/collaboration-spatial-index'
import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { focusPathDetail, type FocusCreationEdge, type FocusCreationPort } from '../lib/focus-agent-creations'
import { collaborationPathTitle, COLLABORATION_LABELS } from '../lib/collaboration-relation-presentation'
import { focusRelationStroke, focusRelationStyle } from '../lib/focus-relation-style'
import { FocusDirectionHead, FocusRelationSymbol } from './FocusRelationMark'
import { type CardPortSide, FOCUS_RELATION_ARROW_LENGTH, FOCUS_RELATION_ARROW_HEIGHT, FocusCardLinkObstacles, type FocusCardLink } from '../lib/focus-card-link-path'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'

const FOCUS_CREATION_RING_RADIUS = 7.5
const FOCUS_MESSAGE_RING_RADIUS = 3.5
const ringRadius = (message: boolean) => message ? FOCUS_MESSAGE_RING_RADIUS : FOCUS_CREATION_RING_RADIUS

const CreatedOthersIcon = semanticIconComponent('object.agent-created-others')
const linkObstacles = '[data-focus-card-key], .focus-context-group__bucket, .focus-context-group__count, .focus-context-group__pending, .focus-project-lanes__axis, .focus-project-frame__title > :is(button, span), .focus-topic-section'
const linkContent = '.focus-context__copy, .focus-creation-mark, .focus-context-group__bucket, .focus-project-lanes__axis, .focus-topic-section'
const linkGeometry = `${linkObstacles}, ${linkContent}`

type RingCenter = { x: number; y: number }
export type FocusMessageConnection = { kind: 'communication'; from: string; to: string; sender: string; recipient: string; sent: number; received: number; coverage: string }
type FocusCardConnection = FocusCreationEdge | FocusMessageConnection
type Connection = FocusCardConnection & FocusCardLink & { outgoing: RingCenter; incoming: RingCenter }
type ConnectionPreview = { edge: Connection; x: number; y: number; placement: 'right-start' | 'top' }

function hasReturnArrow(edge: FocusCardConnection) {
  return edge.kind === 'communication' && edge.received > 0
}

function sameEndpoints(first: FocusCardConnection, second: FocusCardConnection) {
  return first.kind === second.kind && first.from === second.from && first.to === second.to
}

function sameRelation(first: FocusCardConnection, second: FocusCardConnection) {
  if (!sameEndpoints(first, second)) return false
  if (first.kind === 'communication') return second.kind === 'communication' && first.sender === second.sender && first.recipient === second.recipient &&
    first.sent === second.sent && first.received === second.received && first.coverage === second.coverage
  return second.kind !== 'communication' && first.creator === second.creator && first.child === second.child && first.via === second.via
}

function relationKey(edge: FocusCardConnection) {
  return JSON.stringify([edge.kind, edge.from, edge.to])
}

function messageDirection(sender: string, recipient: string, count: number) {
  return `${sender} → ${recipient} · ${count} observed ${count === 1 ? 'message' : 'messages'}`
}

function connectionLabel(edge: FocusCardConnection) {
  if (edge.kind === 'path') return `${collaborationPathTitle(edge.via.hops)} · ${edge.creator} → ${edge.child}`
  if (edge.kind === 'creation') return `${edge.creator} created ${edge.child}`
  if (edge.kind === 'derivation') return `${edge.child} derived from ${edge.creator}`
  const forward = messageDirection(edge.sender, edge.recipient, edge.sent)
  const reverse = edge.received ? ` · ${messageDirection(edge.recipient, edge.sender, edge.received)}` : ''
  return `${forward}${reverse}`
}

const openedPlacement = new WeakMap<HTMLElement, WeakRef<HTMLElement>>()

/** A card can open its session without moving keyboard focus, before any edges are mounted. */
export function rememberFocusCardPlacement(event: MouseEvent<HTMLElement>) {
  const card = (event.target as Element).closest('button.focus-context')?.closest<HTMLElement>('[data-focus-card-key]')
  const port = card?.closest<HTMLElement>('.focus-project-lanes__rows')
  if (card && port && event.currentTarget.contains(port)) openedPlacement.set(port, new WeakRef(card))
}

export function FocusCreationMarks({ incoming, createdAgents }: {
  incoming?: FocusCreationPort | undefined
  createdAgents?: string | undefined
}) {
  if (!incoming && !createdAgents) return null
  return <span className="focus-creation-marks" aria-hidden="true">
    {createdAgents ? <span className="focus-creation-mark" data-focus-creation-port="outgoing" title={createdAgents}><CreatedOthersIcon size={12} strokeWidth={2} /></span> : null}
    {incoming ? <span className="focus-creation-mark" data-focus-creation-port="incoming" title={incoming.title}><FocusRelationSymbol kind={incoming.kind} /></span> : null}
  </span>
}

function keyboardPreview(edge: Connection, line: SVGPathElement): ConnectionPreview {
  const middle = line.getTotalLength() / 2
  const { x, y } = line.getPointAtLength(middle)
  const nearby = line.getPointAtLength(middle + 2)
  return { edge, x, y, placement: Math.abs(nearby.y - y) > Math.abs(nearby.x - x) ? 'right-start' : 'top' }
}

function CreationDistance({ path, hops }: { path: string; hops: number }) {
  const label = useRef<SVGTextElement>(null)
  useLayoutEffect(() => {
    const text = label.current!, line = text.parentElement!.querySelector<SVGPathElement>('.focus-creation-line')!
    const point = line.getPointAtLength(line.getTotalLength() / 2)
    text.setAttribute('x', String(point.x))
    text.setAttribute('y', String(point.y))
  }, [path])
  return <text ref={label} aria-hidden="true" className="focus-creation-hops">{hops} 跳</text>
}

function CardConnectionHint({ edge, x, y, placement }: ConnectionPreview) {
  const anchor = useRef<SVGRectElement>(null)
  const pad = FOCUS_RELATION_ARROW_LENGTH + 2
  const left = Math.min(edge.outgoing.x, edge.incoming.x) - pad, right = Math.max(edge.outgoing.x, edge.incoming.x) + pad
  const top = Math.min(edge.outgoing.y, edge.incoming.y) - pad, bottom = Math.max(edge.outgoing.y, edge.incoming.y) + pad
  // The tooltip can flip to the opposite side of this rect while leaving both arrowheads readable.
  const outside = edge.kind === 'communication'
  const anchorX = outside && placement === 'right-start' ? left : x
  const anchorY = outside && placement === 'top' ? top : y
  const anchorWidth = outside && placement === 'right-start' ? right - left : 1
  const anchorHeight = outside && placement === 'top' ? bottom - top : 1
  const detail = edge.kind === 'communication' ? [messageDirection(edge.sender, edge.recipient, edge.sent),
    edge.received ? messageDirection(edge.recipient, edge.sender, edge.received) : '', edge.coverage].filter(Boolean).join('\n')
    : edge.kind === 'path' ? focusPathDetail(edge.via) : connectionLabel(edge)
  const title = edge.kind === 'path' ? collaborationPathTitle(edge.via.hops) : COLLABORATION_LABELS[edge.kind]
  const tooltip = useWorkbenchNameTooltip(title, detail, false, { placement, pointerPassThrough: true })
  const show = useRef(tooltip.showFor)
  show.current = tooltip.showFor
  useLayoutEffect(() => { if (anchor.current) show.current(anchor.current) }, [anchorX, anchorY, anchorWidth, anchorHeight])
  return <><rect ref={anchor} x={anchorX} y={anchorY} width={anchorWidth} height={anchorHeight} fill="none" aria-hidden="true" />{tooltip.content}</>
}

/** Read visible cards and their text bounds while a selected relationship can be drawn. */
export function FocusCardConnections({ edges, requirePinnedEndpoint = false }: {
  edges: readonly FocusCardConnection[]
  requirePinnedEndpoint?: boolean
}) {
  const svg = useRef<SVGSVGElement>(null)
  const updateRelations = useRef<(edges: readonly FocusCardConnection[], requirePin: boolean) => void>(null)
  const markerId = useId()
  const [paths, setPaths] = useState<readonly Connection[]>([])
  const [pointer, setPointer] = useState<ConnectionPreview | null>(null)
  const [keyboard, setKeyboard] = useState<ConnectionPreview | null>(null)
  useLayoutEffect(() => {
    const layer = svg.current, port = layer?.parentElement
    if (!layer || !port) return
    const window = port.ownerDocument.defaultView!
    let pairs: readonly FocusCardConnection[] = [], requirePin = false
    let endpointKeys = new Set<string>()
    let nodes = new Map<string, HTMLElement[]>(), frame = 0
    let routes: CardLinkLayout = new Map()
    let inspecting: HTMLElement | null = null
    const duplicates = new Set<HTMLElement>()
    const pinnedKeys = new Set<string>()
    const observe = typeof window.ResizeObserver === 'undefined' ? null : new window.ResizeObserver(schedule)
    const tracked = new Set<Element>()
    const awaitingGeometry = new Set<Element>()
    const intersectingGeometry = new Set<Element>()
    // The slot observer stops on first mount. Routing needs entry and exit
    // for retained cards and headings in this exact scrollport.
    const geometry = new window.IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!tracked.has(target)) continue
        awaitingGeometry.delete(target)
        if (isIntersecting) intersectingGeometry.add(target)
        else intersectingGeometry.delete(target)
      }
      schedule()
    }, { root: port })
    const intersecting = (box: DOMRect, view: DOMRect) => box.width > 0 && box.height > 0 &&
      box.right > view.left && box.bottom > view.top && box.left < view.right && box.top < view.bottom
    function selectedOpening() {
      const opened = port && openedPlacement.get(port)?.deref()
      if (!opened || !duplicates.has(opened)) return null
      const sameAgent = nodes.get(opened.dataset.focusCardKey!)
      return sameAgent?.some(slot => slot.hasAttribute('data-focus-agent-selected')) ? opened : null
    }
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
      const opened = selectedOpening()
      const endpoint = (key: string, direction: 'incoming' | 'outgoing', message: boolean) => {
        const slots = nodes.get(key) ?? []
        const preferred = inspecting && slots.includes(inspecting) ? inspecting
          : opened && slots.includes(opened) ? opened : null
        const visible = (preferred ? [preferred] : slots).flatMap(node => {
          const rect = box(node)
          if (!intersecting(rect, view)) return []
          const mark = message ? null : node.querySelector(`.focus-creation-marks [data-focus-creation-port="${direction}"]`)
          const markBox = mark && box(mark)
          if (!message && (!markBox || !markBox.width || !markBox.height)) return []
          const badge = markBox ? { x: markBox.left + markBox.width / 2, y: markBox.top + markBox.height / 2 }
            : { x: rect.left + Math.min(20, rect.width / 2), y: rect.bottom - FOCUS_MESSAGE_RING_RADIUS - 1.5 }
          const clearance = ringRadius(message) + 1
          const pinMode = node.dataset.pinMode
          const strip = pinMode ? node.parentElement : null
          const clip = strip ? box(strip) : view
          const fits = badge.x - clearance >= Math.max(view.left, clip.left) && badge.x + clearance <= Math.min(view.right, clip.right) &&
            badge.y - clearance >= Math.max(view.top, clip.top) && badge.y + clearance <= Math.min(view.bottom, clip.bottom)
          // Keep the side facing a second badge or the message card's status free of arrows.
          const sides: CardPortSide[] = ['bottom']
          if (mark && !mark.nextElementSibling) sides.push('right')
          if (!mark?.previousElementSibling) sides.push('left')
          return fits ? [{ rect, badge, pinMode, sides }] : []
        })
        if (visible.length <= 1) return visible[0]
        // Without an explicit occurrence a “both” shortcut defers to its ordinary card.
        // Multiple independent group placements still have no unique endpoint.
        const primary = visible.filter(({ pinMode }) => pinMode !== 'both')
        return primary.length === 1 ? primary[0] : undefined
      }
      const visible = pairs.flatMap(pair => {
        if (requirePin && !pinnedKeys.has(pair.from) && !pinnedKeys.has(pair.to)) return []
        const from = endpoint(pair.from, 'outgoing', pair.kind === 'communication'), to = endpoint(pair.to, 'incoming', pair.kind === 'communication')
        return from && to && (!requirePin || from.pinMode || to.pinMode) ? [{ pair, from, to }] : []
      })
      // Wait for new cards and text before rerouting. A clipped endpoint still leaves immediately.
      if (awaitingGeometry.size) {
        retainPaths(path => visible.some(({ pair }) => sameEndpoints(pair, path)))
        return
      }
      const obstacles: DOMRect[] = []
      const content: DOMRect[] = []
      if (visible.length) for (const element of intersectingGeometry) {
        const bounds = box(element)
        if (!intersecting(bounds, view)) continue
        if (element.matches(linkObstacles)) obstacles.push(bounds)
        if (element.matches(linkContent)) content.push(bounds)
      }
      // Message ports have no DOM glyph. Reserve them like the measured creation icons,
      // including when a message arrives after the other routes are already cached.
      const protectedPorts = new Set<string>()
      for (const { pair, from, to } of visible) {
        if (pair.kind !== 'communication') continue
        for (const [key, { badge }] of [[pair.from, from], [pair.to, to]] as const) {
          if (protectedPorts.has(key)) continue
          protectedPorts.add(key)
          const radius = FOCUS_MESSAGE_RING_RADIUS
          content.push(new window.DOMRect(badge.x - radius, badge.y - radius, 2 * radius, 2 * radius))
        }
      }
      const links = visible.map(({ pair, from, to }) => {
        const message = pair.kind === 'communication'
        return { pair, key: relationKey(pair), from, to, radius: ringRadius(message),
          bidirectional: hasReturnArrow(pair), dashed: message }
      })
      routes = layoutFocusCardLinks(links, origin, view, new FocusCardLinkObstacles(obstacles, content), routes)
      const next = links.flatMap(({ pair, key }) => {
        const link = routes.get(key)
        return link ? [{ ...pair, ...link.route, outgoing: link.outgoing, incoming: link.incoming }] : []
      })
      setPaths(previous => previous.length === next.length &&
        previous.every((item, index) => {
          const current = next[index]
          return current && sameRelation(item, current) && item.path === current.path && item.terminals === current.terminals &&
            item.outgoing.x === current.outgoing.x && item.outgoing.y === current.outgoing.y &&
            item.incoming.x === current.incoming.x && item.incoming.y === current.incoming.y
        }) ? previous : next)
    }
    function retainPaths(matches: (path: Connection) => boolean) {
      setPaths(previous => {
        const retained = previous.filter(matches)
        return retained.length === previous.length ? previous : retained
      })
    }
    function schedule() { if (!frame) frame = window.requestAnimationFrame(measure) }
    function duplicateAt(target: EventTarget | null) {
      if (!duplicates.size || !(target instanceof window.Element)) return null
      const slot = target.closest<HTMLElement>('[data-focus-card-key]')
      return slot && duplicates.has(slot) ? slot : null
    }
    function inspect(target: EventTarget | null) {
      const next = duplicateAt(target)
      if (next !== inspecting) { inspecting = next; schedule() }
    }
    const enter = (event: Event) => inspect(event.target)
    const leave = (event: PointerEvent | FocusEvent) => inspect(event.relatedTarget)
    function refresh() {
      if (!port) return
      observe?.disconnect()
      observe?.observe(port)
      nodes = new Map()
      duplicates.clear()
      pinnedKeys.clear()
      for (const key of endpointKeys) {
        const slots = [...port.querySelectorAll<HTMLElement>(`[data-focus-card-key="${window.CSS.escape(key)}"]`)]
        const targets = slots.filter(slot => slot.querySelector('button.focus-context'))
        nodes.set(key, targets)
        for (const target of targets) {
          if (targets.length > 1) duplicates.add(target)
          if (target.dataset.pinMode) pinnedKeys.add(key)
          observe?.observe(target)
          const group = target.closest('.focus-project-lanes__groups')
          if (group) observe?.observe(group)
        }
      }
      if (!inspecting || !duplicates.has(inspecting)) inspecting = selectedOpening() ? null : duplicateAt(port.ownerDocument.activeElement)
      schedule()
    }
    function track(element: Element) {
      if (!port!.contains(element) || !element.matches(linkGeometry) || tracked.has(element)) return
      tracked.add(element)
      awaitingGeometry.add(element)
      geometry.observe(element)
    }
    function untrack(element: Element) {
      if (port!.contains(element) || !tracked.delete(element)) return
      awaitingGeometry.delete(element)
      intersectingGeometry.delete(element)
      geometry.unobserve(element)
    }
    function visitGeometry(node: Node, visit: (element: Element) => void) {
      if (!(node instanceof window.Element)) return
      visit(node)
      for (const child of node.querySelectorAll(linkGeometry)) visit(child)
    }
    const mutations = new window.MutationObserver(records => {
      const changes = records.filter(change => !layer.contains(change.target))
      if (!changes.length) return
      for (const { addedNodes, removedNodes } of changes) {
        for (const node of removedNodes) visitGeometry(node, untrack)
        for (const node of addedNodes) visitGeometry(node, track)
      }
      const targetsChanged = changes.some(change => {
        if (change.type === 'attributes') {
          if (change.attributeName === 'data-pin-mode') return endpointKeys.has((change.target as HTMLElement).dataset.focusCardKey ?? '')
          return change.attributeName === 'hidden' || change.attributeName === 'data-collapsed'
        }
        return [...change.addedNodes, ...change.removedNodes].some(node => {
          if (!(node instanceof window.Element)) return false
          const slot = node.closest<HTMLElement>('[data-focus-card-key]')
          return slot ? endpointKeys.has(slot.dataset.focusCardKey ?? '') : Boolean(node.querySelector('[data-focus-card-key]'))
        })
      })
      if (targetsChanged) refresh()
      else schedule()
    })
    for (const element of port.querySelectorAll(linkGeometry)) track(element)
    mutations.observe(port, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['hidden', 'data-collapsed', 'data-focus-card-slots', 'data-pin-mode', 'data-focus-agent-selected', 'style'] })
    port.addEventListener('scroll', schedule, { passive: true, capture: true })
    port.addEventListener('pointerover', enter)
    port.addEventListener('pointerout', leave)
    port.addEventListener('focusin', enter)
    port.addEventListener('focusout', leave)
    port.addEventListener('click', enter)
    // Relationship refreshes can reuse the measurements in this scrollport.
    updateRelations.current = (next, pin) => {
      if (requirePin === pin && pairs.length === next.length && pairs.every((pair, index) => sameRelation(pair, next[index]!))) return
      const enteringList = pin && !requirePin
      requirePin = pin
      pairs = next
      const keys = new Set(next.flatMap(edge => [edge.from, edge.to]))
      const endpointsChanged = keys.size !== endpointKeys.size || [...keys].some(key => !endpointKeys.has(key))
      if (endpointsChanged) {
        endpointKeys = keys
        refresh()
      }
      retainPaths(path => !enteringList && next.some(pair => sameEndpoints(pair, path)))
      schedule()
    }
    return () => {
      updateRelations.current = null
      window.cancelAnimationFrame(frame)
      port.removeEventListener('scroll', schedule, true)
      port.removeEventListener('pointerover', enter)
      port.removeEventListener('pointerout', leave)
      port.removeEventListener('focusin', enter)
      port.removeEventListener('focusout', leave)
      port.removeEventListener('click', enter)
      observe?.disconnect()
      geometry.disconnect()
      mutations.disconnect()
    }
  }, [])

  useLayoutEffect(() => { updateRelations.current?.(edges, requirePinnedEndpoint) }, [edges, requirePinnedEndpoint])

  useLayoutEffect(() => {
    const layer = svg.current, port = layer?.parentElement
    setPointer(null)
    if (!port || !layer || !paths.length) { setKeyboard(null); return }
    // Observe the gutters through the scrollport. The SVG never intercepts card input.
    const targets = Array.from(layer.querySelectorAll<SVGPathElement>('.focus-creation-hit'))
    const hitIndex = new CollaborationBoundsIndex(paths.map((edge, order) => ({ ...edge.bounds, order, edge, path: targets[order]! })))
    // Routing can change without a new focus event. Read the focused edge in
    // this document and move its hint along the newly rendered curve.
    const focused = layer.ownerDocument.activeElement
    const focusedIndex = targets.findIndex(path => path.parentElement === focused)
    const focusedEdge = paths[focusedIndex]
    const focusedLine = focusedEdge && focused?.querySelector<SVGPathElement>('.focus-creation-line')
    setKeyboard(focusedEdge && focusedLine ? keyboardPreview(focusedEdge, focusedLine) : null)
    const leave = () => setPointer(null)
    const move = (event: PointerEvent) => {
      const target = event.target as Element
      if (event.pointerType === 'touch' || event.buttons || target.closest('[data-focus-card-key], button, a, .focus-context-group__bucket, .focus-project-lanes__axis')) {
        if (target.closest('.focus-goal__trigger')) setKeyboard(null)
        leave()
        return
      }
      const origin = layer.getBoundingClientRect()
      const x = event.clientX - origin.left, y = event.clientY - origin.top
      const point = layer.createSVGPoint()
      point.x = x; point.y = y
      const found = hitIndex.query({ x: x - .5, y: y - .5, width: 1, height: 1 })
        .sort((first, second) => first.order - second.order).find(candidate => candidate.path.isPointInStroke(point))
      if (!found) { leave(); return }
      const { path: hit, edge } = found
      point.y = y - 8
      const above = hit.isPointInStroke(point)
      point.y = y + 8
      const placement = above || hit.isPointInStroke(point) ? 'right-start' : 'top'
      setPointer(previous => previous?.edge === edge ? previous : { edge, x, y, placement })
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
  const active = preview && paths.find(edge => sameEndpoints(edge, preview.edge))
  const rings = new Map<string, { card: string; direction: 'incoming' | 'outgoing'; center: RingCenter
    emphasized: boolean; kind: FocusCardConnection['kind'] | undefined }>()
  for (const edge of paths) for (const [direction, card, center] of [
    ['outgoing', edge.from, edge.outgoing], ['incoming', edge.to, edge.incoming]
  ] as const) {
    const message = edge.kind === 'communication'
    const key = JSON.stringify([card, message ? 'communication' : direction])
    // A single source can have children of different kinds. Keep its ring
    // neutral unless a specific relationship is being inspected.
    const prior = rings.get(key)
    if (prior?.emphasized) continue
    const kind = prior && prior.kind !== edge.kind && active !== edge ? undefined : edge.kind
    rings.set(key, { card, direction, center, emphasized: active === edge, kind })
  }
  return <svg ref={svg} className="focus-creation-connections" data-preview={Boolean(active) || undefined}
    aria-label="Agent relationships" aria-hidden={paths.length ? undefined : true}>
    <defs>
      {(['creation', 'derivation', 'path', 'communication'] as const).map(kind => {
        const { head, color } = focusRelationStyle(kind)
        return <marker key={kind} id={`${markerId}-${kind}`} viewBox="0 0 8 6" refX="8" refY="3"
          markerWidth={FOCUS_RELATION_ARROW_LENGTH} markerHeight={FOCUS_RELATION_ARROW_HEIGHT} orient="auto-start-reverse" markerUnits="userSpaceOnUse">
          <FocusDirectionHead head={head} ink={color} />
        </marker>
      })}
    </defs>
    {paths.map(edge => <path key={relationKey(edge)} className="focus-creation-underlay" d={edge.path} aria-hidden="true" />)}
    {paths.map(edge => {
      const { from, to, path } = edge
      const message = edge.kind === 'communication'
      const arrow = `${markerId}-${edge.kind}`
      const usableLength = edge.length - (hasReturnArrow(edge) ? FOCUS_RELATION_ARROW_LENGTH + 2 : 0)
      const { stroke, strokeDasharray } = focusRelationStroke(edge.kind, usableLength)
      return <g key={relationKey(edge)} className="focus-creation-edge" role="img" tabIndex={0}
        color={stroke} data-focus-message-edge={message || undefined}
        aria-label={connectionLabel(edge)} aria-description={message ? edge.coverage : undefined} data-preview={active === edge || undefined}
        onFocus={event => {
          const line = event.currentTarget.querySelector<SVGPathElement>('.focus-creation-line')!
          setKeyboard(keyboardPreview(edge, line))
        }}
        onBlur={() => setKeyboard(null)}>
        <path className="focus-creation-hit" d={path} />
        <path data-focus-creation-from={message ? undefined : from} data-focus-creation-to={message ? undefined : to}
          data-focus-message-from={message ? from : undefined} data-focus-message-to={message ? to : undefined}
          className="focus-creation-line" d={path} strokeDasharray={strokeDasharray} markerEnd={`url(#${arrow})`}
          markerStart={hasReturnArrow(edge) ? `url(#${arrow})` : undefined} />
        {edge.kind === 'path' ? <CreationDistance path={path} hops={edge.via.hops} /> : null}
        {edge.terminals ? <path className="focus-message-terminal" d={edge.terminals} aria-hidden="true" /> : null}
        {active === edge && !message ? <path className="focus-creation-pulse" d={path} pathLength="100" /> : null}
      </g>
    })}
    {[...rings].map(([key, { card, direction, center, emphasized, kind }]) => {
      const message = kind === 'communication'
      return <circle key={key} className="focus-creation-ring" color={kind && focusRelationStyle(kind).color}
        data-focus-creation-ring={message ? undefined : direction} data-focus-creation-ring-card={message ? undefined : card}
        data-focus-message-port={message || undefined} data-preview={emphasized || undefined}
        cx={center.x} cy={center.y} r={ringRadius(message)} aria-hidden="true" />
    })}
    {active && preview ? <CardConnectionHint key={relationKey(active)} edge={active}
      x={preview.x} y={preview.y} placement={preview.placement} /> : null}
  </svg>
}
