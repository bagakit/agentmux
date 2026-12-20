import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { CollaborationBoundsIndex } from '../lib/collaboration-spatial-index'
import { focusPathDetail, type FocusCreationEdge } from '../lib/focus-agent-creations'
import { collaborationPathTitle, COLLABORATION_LABELS } from '../lib/collaboration-relation-presentation'
import { focusRelationStroke, focusRelationStyle } from '../lib/focus-relation-style'
import { FocusDirectionHead } from './FocusRelationMark'
import { FOCUS_RELATION_ARROW_LENGTH, FOCUS_RELATION_ARROW_HEIGHT, type FocusCardLink } from '../lib/focus-card-link-path'
import type { FocusMessageConnection } from '../lib/focus-timeline-messages'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'

const FOCUS_CREATION_RING_RADIUS = 7.5
const FOCUS_MESSAGE_RING_RADIUS = 3.5
export const ringRadius = (message: boolean) => message ? FOCUS_MESSAGE_RING_RADIUS : FOCUS_CREATION_RING_RADIUS

type RingCenter = { x: number; y: number }
export type { FocusMessageConnection }
export type FocusCardConnection = FocusCreationEdge | FocusMessageConnection
export type Connection = FocusCardConnection & Pick<FocusCardLink, 'path' | 'length' | 'terminals' | 'bounds'> & {
  outgoing: RingCenter; incoming: RingCenter; timelineAt?: number; timelineToAt?: number; badge?: RingCenter
  clips?: { from: HTMLElement; to: HTMLElement; height: number; markers?: readonly HTMLElement[] | undefined }
  occlusion?: string
  hidden?: readonly { top: number; bottom: number }[]
}
type ConnectionPreview = { edge: Connection; x: number; y: number; placement: 'right-start' | 'top' }

export function hasReturnArrow(edge: FocusCardConnection) {
  return edge.kind === 'communication' && edge.received > 0
}

function traceable(edge: Connection) {
  return edge.kind === 'communication' && edge.members?.some(member => member.message.trace)
}

function messageKey(edge: FocusCardConnection) {
  return edge.kind === 'communication' ? edge.origin?.message?.key : undefined
}

export function sameEndpoints(first: FocusCardConnection, second: FocusCardConnection) {
  return first.kind === second.kind && first.from === second.from && first.to === second.to && messageKey(first) === messageKey(second)
}

export function relationKey(edge: FocusCardConnection) {
  // The representative can change direction while traversing a bundle.
  // Its DOM focus belongs to the original group, not to a transient step.
  const key = edge.kind === 'communication' ? edge.members?.[0]?.message.key ?? messageKey(edge) : undefined
  return JSON.stringify(key ? [edge.kind, key] : [edge.kind, edge.from, edge.to])
}

function messageDirection(sender: string, recipient: string, count: number) {
  return `${sender} → ${recipient} · ${count} observed ${count === 1 ? 'message' : 'messages'}`
}

function messageDirections(edge: FocusMessageConnection) {
  const lines = [messageDirection(edge.sender, edge.recipient, edge.sent)]
  if (edge.received) lines.push(messageDirection(edge.recipient, edge.sender, edge.received))
  return lines
}

function connectionLabel(edge: FocusCardConnection) {
  if (edge.kind === 'communication') return messageDirections(edge).join(' · ')
  if (edge.kind === 'path') return `${collaborationPathTitle(edge.via.hops)} · ${edge.creator} → ${edge.child}`
  if (edge.kind === 'derivation') return `${edge.child} derived from ${edge.creator}`
  return `${edge.creator} created ${edge.child}`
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
    const text = label.current!, line = text.parentElement!.querySelector<SVGPathElement>('[data-relation-line]')!
    const point = line.getPointAtLength(line.getTotalLength() / 2)
    text.setAttribute('x', String(point.x))
    text.setAttribute('y', String(point.y))
  }, [path])
  return <text ref={label} aria-hidden="true" className="focus-creation-hops">{hops} 跳</text>
}

type FormatTime = (at: number) => string

function timelineDetails(edge: FocusMessageConnection, time: FormatTime) {
  const lines = messageDirections(edge)
  const members = edge.members ?? []
  for (const { message, target } of members.slice(0, 6)) {
    if (members.length === 1 && target.kind === 'concurrent') continue
    const label = { input: 'Input', delivered: 'Delivered', submitted: 'Notification submitted', concurrent: 'Working' }[target.kind]
    const sender = message.from === edge.from ? edge.sender : edge.recipient
    lines.push(`${sender} · ${time(message.at)} → ${label} ${time(target.at)}`)
  }
  if (members.length > 6) lines.push(`+${members.length - 6} more · Zoom in for individual arrows`)
  return [...lines, edge.coverage].join('\n')
}

function CardConnectionHint({ edge, x, y, placement, formatEventTime }: ConnectionPreview & { formatEventTime?: FormatTime | undefined }) {
  // A stem can be several minutes away from the event under the pointer.
  // Leave the two captions visible and let the hint flip below both lanes.
  if (edge.clips) placement = 'top'
  const anchor = useRef<SVGRectElement>(null)
  const pad = edge.clips?.height ?? FOCUS_RELATION_ARROW_LENGTH + 2
  const left = Math.min(edge.outgoing.x, edge.incoming.x) - pad, right = Math.max(edge.outgoing.x, edge.incoming.x) + pad
  const top = Math.min(edge.outgoing.y, edge.incoming.y) - pad, bottom = Math.max(edge.outgoing.y, edge.incoming.y) + pad
  // The tooltip can flip to the opposite side of this rect while leaving both arrowheads readable.
  const outside = edge.kind === 'communication' || !!edge.clips
  const anchorX = outside && placement === 'right-start' ? left : x
  const anchorY = outside && placement === 'top' ? top : y
  const anchorWidth = outside && placement === 'right-start' ? right - left : 1
  const anchorHeight = outside && placement === 'top' ? bottom - top : 1
  const time = formatEventTime ?? String
  const eventTime = edge.timelineAt !== undefined && formatEventTime ? formatEventTime(edge.timelineAt) : undefined
  const detail = edge.kind === 'communication' ? timelineDetails(edge, time)
    : edge.kind === 'path' ? focusPathDetail(edge.via) : edge.timelineToAt !== undefined && edge.timelineAt !== edge.timelineToAt
      ? connectionLabel(edge) + '\nFirst work · ' + time(edge.timelineToAt) : connectionLabel(edge)
  const title = edge.kind === 'path' ? collaborationPathTitle(edge.via.hops) : COLLABORATION_LABELS[edge.kind]
  const hint = edge.kind === 'communication' && edge.members?.some(member => member.message.trace)
    ? detail + '\nClick or press Enter to trace this thread' : detail
  const tooltip = useWorkbenchNameTooltip(eventTime ? title + ' · ' + eventTime : title, hint, false, { placement, pointerPassThrough: true })
  const show = useRef(tooltip.showFor)
  show.current = tooltip.showFor
  useLayoutEffect(() => { if (anchor.current) show.current(anchor.current) }, [anchorX, anchorY, anchorWidth, anchorHeight])
  return <><rect ref={anchor} x={anchorX} y={anchorY} width={anchorWidth} height={anchorHeight} fill="none" aria-hidden="true" />{tooltip.content}</>
}

type LinkKind = FocusCardConnection['kind']

function clearLink(clip: HTMLElement) {
  delete clip.dataset.linkPreview
  clip.style.removeProperty('--focus-link-color')
}

// Several direct routes can share one button. Diff only the lit endpoints
// so panning and zooming do not restyle an unchanged selection each frame.
function useLinkedClips(active: Connection | null | undefined, related: ReadonlySet<Connection>) {
  const painted = useRef(new Map<HTMLElement, LinkKind>())
  useLayoutEffect(() => {
    const previous = painted.current
    if (!previous.size && !active?.clips && !related.size) return
    const next = new Map<HTMLElement, LinkKind>()
    for (const { clips, kind } of active ? [active] : related) {
      if (!clips) continue
      for (const node of [clips.from, clips.to, ...(clips.markers ?? [])]) {
        if (!next.has(node) || kind === 'communication') next.set(node, kind)
      }
    }
    for (const node of previous.keys()) if (!next.has(node)) clearLink(node)
    for (const [node, kind] of next) if (previous.get(node) !== kind) {
      node.dataset.linkPreview = kind
      node.style.setProperty('--focus-link-color', focusRelationStyle(kind).color)
    }
    painted.current = next
  }, [active, related])
  useLayoutEffect(() => () => {
    for (const node of painted.current.keys()) clearLink(node)
    painted.current.clear()
  }, [])
}

/** The owner supplies geometry. Cards and tracks share direction, color, hit
 * testing, keyboard inspection and the same original, scoped evidence. */
export function FocusConnectionDrawing({ svg, paths, timeline = false, laneOrigins, formatEventTime, onTrace, pinned, highlighted, question, questionClip }: {
  onTrace?: (edge: Connection) => void
  pinned?: Connection | undefined
  highlighted?: Connection | undefined
  question?: HTMLElement | undefined
  questionClip?: (marker: HTMLElement) => HTMLElement | undefined
  svg: RefObject<SVGSVGElement | null>
  paths: readonly Connection[]
  timeline?: boolean
  formatEventTime?: ((at: number) => string) | undefined
  laneOrigins?: RefObject<ReadonlyMap<Element, RingCenter>>
}) {
  const markerId = useId()
  const [pointer, setPointer] = useState<ConnectionPreview | null>(null)
  const [keyboard, setKeyboard] = useState<ConnectionPreview | null>(null)
  const [hovered, setHovered] = useState<HTMLElement | null>(null)
  const [focusedClip, setFocusedClip] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const layer = svg.current, port = layer?.parentElement
    setPointer(null)
    if (!port || !layer || !paths.length) { setKeyboard(null); setHovered(null); setFocusedClip(null); return }
    // Zoom replaces paths every frame. Build the spatial index only if
    // a pointer actually uses this projection, then reuse it until it changes.
    const targets = () => Array.from(layer.querySelectorAll<SVGPathElement>('.focus-creation-hit'))
    const buildHits = () => {
      const lines = targets()
      return {
        index: new CollaborationBoundsIndex(paths.map((edge, order) => ({ ...edge.bounds, order, edge, path: lines[order]! }))),
        strokes: timeline && paths.length > 1 ? layer.querySelectorAll<SVGPathElement>('.focus-creation-underlay') : null,
      }
    }
    let hits: ReturnType<typeof buildHits> | undefined
    // Routing can change without a new focus event. Read the focused edge in
    // this document and move its hint along the newly rendered curve.
    const focused = layer.ownerDocument.activeElement
    const endpoint = (target: Element) => target.closest<HTMLElement>(
      '.recent-focus__working, .recent-focus__message[data-direct-message-id], .recent-focus__message[data-message-query="true"]')
    let pointedClip = hovered
    const hover = (next: HTMLElement | null) => {
      if (next === pointedClip) return
      pointedClip = next
      setHovered(next)
    }
    if (timeline) {
      if (pointedClip && !port.contains(pointedClip)) hover(null)
      setFocusedClip(focused && port.contains(focused) && focused.matches(':focus-visible') ? endpoint(focused) : null)
    }
    const focusedIndex = focused && layer.contains(focused) ? Number(focused.getAttribute('data-relation-index') ?? -1) : -1
    const focusedEdge = paths[focusedIndex]
    const focusedLine = focusedEdge && focused?.querySelector<SVGPathElement>('[data-relation-line]')
    setKeyboard(focusedEdge && focusedLine ? keyboardPreview(focusedEdge, focusedLine) : null)
    let pointed: Connection | undefined
    const leaveLine = () => {
      if (!pointed) return
      pointed = undefined
      setPointer(null)
    }
    const leave = () => {
      leaveLine()
      if (timeline) hover(null)
    }
    const scroll = timeline ? port.closest('.recent-focus__viewport') : port
    const hitTest = (event: MouseEvent) => {
      const target = event.target as Element
      if (target.closest('[data-focus-card-key], button, a, .focus-context-group__bucket, .focus-project-lanes__axis')) return
      let x: number, y: number
      const lane = timeline && laneOrigins?.current.get(target)
      if (lane) {
        x = event.offsetX + lane.x
        y = event.offsetY + lane.y
      } else {
        const origin = layer.getBoundingClientRect()
        x = event.clientX - origin.left
        y = event.clientY - origin.top
      }
      const { index, strokes } = hits ??= buildHits()
      const candidates = index.query({ x: x - .5, y: y - .5, width: 1, height: 1 })
      if (!candidates.length) return
      // isPointInStroke ignores SVG clipping. Leave covered parts of a
      // crossing to the row, including captions with pointer-events: none.
      const nearby = timeline ? candidates.filter(({ edge }) =>
        !edge.hidden?.some(band => band.top <= y && y <= band.bottom)) : candidates
      if (!nearby.length) return
      const point = layer.createSVGPoint()
      point.x = x; point.y = y
      nearby.sort((first, second) => first.order - second.order)
      // A tight seam can fit two strokes but not both 10px hit areas.
      // Prefer the solid outline, including the gaps of a dashed message.
      const stroke = strokes && nearby.length > 1 && nearby.find(candidate => strokes[candidate.order]!.isPointInStroke(point))
      const found = stroke || nearby.find(candidate => candidate.path.isPointInStroke(point))
      if (found) return { hit: found.path, edge: found.edge, point, x, y }
    }
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const target = event.target as Element
      if (!laneOrigins?.current.has(target)) return
      const found = hitTest(event)
      if (found && traceable(found.edge)) onTrace?.(found.edge)
    }
    const move = (event: PointerEvent) => {
      if ((event.target as Element).closest('.focus-goal__trigger')) setKeyboard(null)
      const found = event.pointerType !== 'touch' && !event.buttons ? hitTest(event) : undefined
      if (!found) return leaveLine()
      const { hit, edge, point, x, y } = found
      if (pointed === edge) return
      pointed = edge
      point.y = y - 8
      const above = hit.isPointInStroke(point)
      point.y = y + 8
      const placement = above || hit.isPointInStroke(point) ? 'right-start' : 'top'
      setPointer({ edge, x, y, placement })
    }
    // Follow only the name column or an empty part of an endpoint lane.
    // A button keeps its own hover, click and film-scrubbing gestures.
    let surface: HTMLElement | null = null
    const over = (event: PointerEvent) => {
      const target = event.target as HTMLElement
      hover(event.pointerType !== 'touch' && !event.buttons ? endpoint(target) : null)
      const next = laneOrigins?.current.has(target)
        ? target : target.closest<HTMLElement>('.recent-focus__gutter')
      if (next === surface) return
      surface?.removeEventListener('pointermove', move)
      surface = next
      if (surface) surface.addEventListener('pointermove', move, { passive: true })
      else leaveLine()
    }
    const focus = (event: FocusEvent) => {
      const target = event.target as Element
      if (target.matches(':focus-visible')) {
        leave()
        setFocusedClip(endpoint(target))
      }
    }
    const blur = () => setFocusedClip(null)
    if (timeline) {
      port.addEventListener('pointerover', over, { passive: true })
      port.addEventListener('pointercancel', leave)
      port.addEventListener('focusin', focus)
      port.addEventListener('focusout', blur)
    } else port.addEventListener('pointermove', move, { passive: true })
    if (onTrace) port.addEventListener('click', click)
    port.addEventListener('pointerleave', leave)
    scroll?.addEventListener('scroll', leave, { passive: true })
    return () => {
      port.removeEventListener('pointerover', over)
      port.removeEventListener('pointercancel', leave)
      port.removeEventListener('focusin', focus)
      port.removeEventListener('focusout', blur)
      surface?.removeEventListener('pointermove', move)
      port.removeEventListener('pointermove', move)
      port.removeEventListener('click', click)
      port.removeEventListener('pointerleave', leave)
      scroll?.removeEventListener('scroll', leave)
    }
  }, [paths, svg, timeline, laneOrigins, onTrace])

  const preview = pinned ? null : pointer ?? keyboard
  const active = pinned ?? (preview && paths.find(edge => sameEndpoints(edge, preview.edge))) ?? highlighted
  const endpoint = active ? null : hovered ?? focusedClip
  const prompt = active ? null : question ?? (endpoint && questionClip?.(endpoint))
  const inspected = prompt ?? endpoint
  const rings = new Map<string, { card: string; direction: 'incoming' | 'outgoing'; center: RingCenter
    emphasized: boolean; kind: FocusCardConnection['kind'] | undefined }>()
  if (!timeline) for (const edge of paths) for (const [direction, card, center] of [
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
  const masks = new Map<string, string>()
  const related = new Set<Connection>()
  if (timeline) for (const edge of paths) {
    const { occlusion, clips } = edge
    if (occlusion && !masks.has(occlusion)) masks.set(occlusion, `${markerId}-crossing-${masks.size}`)
    if (inspected && clips && (!prompt || edge.kind === 'communication') &&
        (clips.from === inspected || clips.to === inspected || clips.markers?.includes(inspected))) related.add(edge)
  }
  useLinkedClips(active, related)
  const lit = (edge: Connection) => active === edge || related.has(edge)
  const clip = (edge: Connection) => edge.occlusion ? `url(#${masks.get(edge.occlusion)})` : undefined
  return <svg ref={svg} className={timeline ? 'recent-focus__connections' : 'focus-creation-connections'} data-preview={Boolean(active || related.size) || undefined}
    aria-label={timeline ? 'Timeline relationships' : 'Agent relationships'} aria-hidden={paths.length ? undefined : true}>
    <defs>
      {(['creation', 'derivation', 'path', 'communication'] as const).map(kind => {
        const { head, color } = focusRelationStyle(kind)
        return <marker key={kind} id={`${markerId}-${kind}`} viewBox="0 0 8 6" refX="8" refY="3"
          markerWidth={FOCUS_RELATION_ARROW_LENGTH} markerHeight={FOCUS_RELATION_ARROW_HEIGHT} orient="auto-start-reverse" markerUnits="userSpaceOnUse">
          <FocusDirectionHead head={head} ink={color} />
        </marker>
      })}
      {[...masks].map(([d, id]) => <clipPath key={id} id={id} clipPathUnits="userSpaceOnUse"><path d={d} /></clipPath>)}
    </defs>
    {paths.map(edge => <path key={relationKey(edge)} className="focus-creation-underlay" clipPath={clip(edge)} data-preview={timeline && lit(edge) || undefined} d={edge.path} aria-hidden="true" />)}
    {paths.map((edge, index) => {
      const { from, to, path } = edge
      const message = edge.kind === 'communication'
      const count = message && edge.members && edge.members.length > 1 ? edge.members.length : undefined
      const trace = onTrace && traceable(edge) ? onTrace : undefined
      const arrow = `${markerId}-${edge.kind}`
      const usableLength = edge.length - (hasReturnArrow(edge) ? FOCUS_RELATION_ARROW_LENGTH + 2 : 0)
      const { stroke, strokeDasharray } = focusRelationStroke(edge.kind, usableLength)
      return <g key={relationKey(edge)} className="focus-creation-edge" data-relation-index={index} clipPath={clip(edge)} role={trace ? 'button' : 'img'} tabIndex={0}
        aria-pressed={trace ? pinned === edge : undefined}
        onClick={trace ? () => trace(edge) : undefined}
        onKeyDown={trace ? event => {
          if (event.key !== 'Enter' && event.key !== ' ' || event.repeat || event.nativeEvent.isComposing) return
          event.preventDefault()
          event.stopPropagation()
          trace(edge)
        } : undefined} data-clip-link={edge.timelineAt !== undefined || undefined}
        color={stroke} data-focus-message-edge={!timeline && message || undefined}
        aria-label={connectionLabel(edge)} aria-description={trace && message ? 'Trace thread · ' + edge.coverage : message ? edge.coverage : undefined} data-preview={lit(edge) || undefined}
        onFocus={event => {
          const line = event.currentTarget.querySelector<SVGPathElement>('[data-relation-line]')!
          setKeyboard(keyboardPreview(edge, line))
        }}
        onBlur={() => setKeyboard(null)}>
        <path className="focus-creation-hit" d={path} />
        <path data-relation-line={edge.kind} {...(timeline
          ? { 'data-timeline-relation': edge.kind, 'data-timeline-from': from, 'data-timeline-to': to, 'data-timeline-at': edge.timelineAt,
            'data-timeline-to-at': edge.timelineToAt, 'data-timeline-count': count,
            'data-timeline-message-id': message ? edge.origin?.message?.messageId : undefined }
          : message ? { 'data-focus-message-from': from, 'data-focus-message-to': to }
            : { 'data-focus-creation-from': from, 'data-focus-creation-to': to })}
          className={timeline ? 'recent-focus__connection-line' : 'focus-creation-line'} d={path} strokeDasharray={strokeDasharray} markerEnd={`url(#${arrow})`}
          markerStart={pinned !== edge && hasReturnArrow(edge) ? `url(#${arrow})` : undefined} />
        {!timeline && edge.kind === 'path' ? <CreationDistance path={path} hops={edge.via.hops} /> : null}
        {edge.terminals ? <path className="focus-message-terminal" d={edge.terminals} aria-hidden="true" /> : null}
        {edge.timelineAt !== undefined && <circle className="recent-focus__connection-source" cx={edge.outgoing.x} cy={edge.outgoing.y} r={2.4} aria-hidden="true" />}
        {count && edge.badge && <g className="recent-focus__connection-count" aria-hidden="true" transform={`translate(${edge.badge.x} ${edge.badge.y})${edge.occlusion ? ' scale(.8)' : ''}`}>
          <rect x={count > 9 ? -11 : -7} y={-6} width={count > 9 ? 22 : 14} height={12} rx={5} />
          <text textAnchor="middle" dy=".34em">{count}</text>
        </g>}
        {active === edge && (!message || edge.timelineAt !== undefined) ? <path className="focus-creation-pulse" d={path} pathLength="100" /> : null}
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
      formatEventTime={formatEventTime}
      x={preview.x} y={preview.y} placement={preview.placement} /> : null}
  </svg>
}
