import { layoutFocusCardLinks, type CardLinkLayout } from '../lib/focus-card-link-layout'
import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { FocusCreationPort } from '../lib/focus-agent-creations'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'
import { FocusRelationSymbol } from './FocusRelationMark'
import { type CardPortSide, FocusCardLinkObstacles } from '../lib/focus-card-link-path'
import { FocusConnectionDrawing, hasReturnArrow, relationKey, ringRadius, sameEndpoints, type Connection, type FocusCardConnection } from './FocusConnectionDrawing'

const CreatedOthersIcon = semanticIconComponent('object.agent-created-others')
const linkObstacles = '[data-focus-card-key], .focus-context-group__bucket, .focus-context-group__count, .focus-context-group__pending, .focus-project-lanes__axis, .focus-project-frame__title > :is(button, span), .focus-topic-section'
const linkContent = '.focus-context__copy, .focus-creation-mark, .focus-context-group__bucket, .focus-project-lanes__axis, .focus-topic-section'
const linkGeometry = `${linkObstacles}, ${linkContent}`

function sameRelation(first: FocusCardConnection, second: FocusCardConnection) {
  if (!sameEndpoints(first, second)) return false
  if (first.kind === 'communication') return second.kind === 'communication' && first.sender === second.sender && first.recipient === second.recipient &&
    first.sent === second.sent && first.received === second.received && first.coverage === second.coverage
  return second.kind !== 'communication' && first.creator === second.creator && first.child === second.child && first.via === second.via
}

const openedPlacement = new WeakMap<HTMLElement, WeakRef<HTMLElement>>()

/** A card can open its session without moving keyboard focus, before any edges are mounted. */
export function rememberFocusCardPlacement(event: MouseEvent<HTMLElement>) {
  const card = (event.target as Element).closest('button.focus-context')?.closest<HTMLElement>('[data-focus-card-key]')
  const port = card?.closest<HTMLElement>('.focus-project-lanes__rows')
  if (card && port && event.currentTarget.contains(port)) openedPlacement.set(port, new WeakRef(card))
}

function relationGap(anchor: Element, placement: string) {
  const card = anchor.closest('[data-focus-card-key]')?.getBoundingClientRect()
  if (!card) return 6
  const mark = anchor.getBoundingClientRect()
  return 6 + (placement.startsWith('top') ? mark.top - card.top : card.bottom - mark.bottom)
}

function CreationMark({ title, incoming, embedded }: { title: string; incoming?: FocusCreationPort['kind']; embedded: boolean }) {
  const hint = useWorkbenchNameTooltip(title, null, false, { placement: 'bottom-end', gap: relationGap, tabIndex: -1, pointerPassThrough: true })
  const props = { className: 'focus-creation-mark', title: '', 'data-focus-creation-port': incoming ? 'incoming' : 'outgoing',
    'aria-label': title, ...hint.props }
  const symbol = incoming ? <FocusRelationSymbol kind={incoming} /> : <CreatedOthersIcon size={12} strokeWidth={2} />
  // List marks are inside the task button. Its accessible description already carries the relationship.
  return <>{embedded ? <span role="img" {...props}>{symbol}</span> :
    <button type="button" {...props} onClick={event => hint.showFor(event.currentTarget)}>{symbol}</button>}{hint.content}</>
}

export function FocusCreationMarks({ incoming, createdAgents, embedded = false }: {
  incoming?: FocusCreationPort | undefined
  createdAgents?: string | undefined
  embedded?: boolean
}) {
  if (!incoming && !createdAgents) return null
  return <span className="focus-creation-marks">
    {createdAgents ? <CreationMark title={createdAgents} embedded={embedded} /> : null}
    {incoming ? <CreationMark title={incoming.title} incoming={incoming.kind} embedded={embedded} /> : null}
  </span>
}

/** Read visible cards and their text bounds while a selected relationship can be drawn. */
export function FocusCardConnections({ edges, requirePinnedEndpoint = false }: {
  edges: readonly FocusCardConnection[]
  requirePinnedEndpoint?: boolean
}) {
  const svg = useRef<SVGSVGElement>(null)
  const updateRelations = useRef<(edges: readonly FocusCardConnection[], requirePin: boolean) => void>(null)
  const [paths, setPaths] = useState<readonly Connection[]>([])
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
            : { x: rect.left + Math.min(20, rect.width / 2), y: rect.bottom - ringRadius(true) - 1.5 }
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
          const radius = ringRadius(true)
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

  return <FocusConnectionDrawing svg={svg} paths={paths} />
}
