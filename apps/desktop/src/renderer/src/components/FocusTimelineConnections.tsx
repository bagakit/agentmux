import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { FocusRelations } from './FocusCardRelations'
import { FocusConnectionDrawing, hasReturnArrow, sameEndpoints, type Connection, type FocusCardConnection } from './FocusConnectionDrawing'
import { createTimelineIntervalIndex, timePosition, type TimeWindow } from '../lib/timeline-scale'
import { relationPathData, relationTerminal, type RelationPoint, type RelationSegment } from '../lib/relation-curve'
import { TIMELINE_MARKER_RADIUS, TIMELINE_MARKER_SIZE } from '../lib/timeline-marker-layout'
import { projectTimelineMessages, type TimelineMessage } from '../lib/focus-timeline-messages'
import { timelineClipRouter, type TimelineObstacle } from '../lib/focus-timeline-route'
import { FOCUS_RELATION_ARROW_LENGTH } from '../lib/focus-card-link-path'

/** Keep entity relationships with insufficient timing evidence in the name column. */
function route(edge: FocusCardConnection, from: number, to: number): Connection {
  const message = edge.kind === 'communication'
  const x = 2, rail = message ? 17 : 24
  const outgoing = { x, y: from + (message ? 5 : -5) }
  const incoming = { x, y: to + (message ? 5 : -5) }
  const turn = Math.sign(to - from) * 5
  const segments: RelationSegment[] = [
    { end: { x: rail - 5, y: outgoing.y } },
    { end: { x: rail, y: outgoing.y + turn }, controls: [{ x: rail - 2, y: outgoing.y }, { x: rail, y: outgoing.y + turn / 2 }] },
    { end: { x: rail, y: incoming.y - turn } },
    { end: { x: rail - 5, y: incoming.y }, controls: [{ x: rail, y: incoming.y - turn / 2 }, { x: rail - 2, y: incoming.y }] },
    { end: incoming }
  ]
  const terminal = (start: boolean) => relationTerminal(outgoing, segments, FOCUS_RELATION_ARROW_LENGTH + 2, start)
  return { ...edge, outgoing, incoming, path: relationPathData(outgoing, segments),
    terminals: message ? terminal(false) + (hasReturnArrow(edge) ? ' ' + terminal(true) : '') : '',
    length: Math.abs(from - to) + 2 * (rail - x),
    bounds: { x: x - 5, y: Math.min(outgoing.y, incoming.y) - 5, width: rail + 10, height: Math.abs(from - to) + 10 } }
}

// Index each participating track once per observation revision. A captured
// direct message identifies only the recipient; a notification, record ID
// or coincident wall clock does not establish that association.
function indexAnchors(track: HTMLElement) {
  const spans: { node: HTMLElement; start: number; end: number; group: boolean }[] = []
  const direct = new Map<string, HTMLElement | null>()
  for (const element of track.querySelectorAll('.recent-focus__message--group, [data-direct-message-id]')) {
    const node = element as HTMLElement
    const { messageAt, messageThrough, directMessageId } = node.dataset
    if (node.classList.contains('recent-focus__message--group')) {
      spans.push({ node, start: Number(messageAt), end: Number(messageThrough), group: true })
    } else if (directMessageId) direct.set(directMessageId, direct.has(directMessageId) ? null : node)
  }
  for (const element of track.getElementsByClassName('recent-focus__working')) {
    const node = element as HTMLElement
    spans.push({ node, start: Number(node.dataset.workingEnteredAt), end: Number(node.dataset.workingThrough), group: false })
  }
  const index = createTimelineIntervalIndex(spans.filter(s => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end >= s.start),
    s => s.start, s => s.end)
  return (at: number, message?: TimelineMessage, approachFromAbove = false) => {
    let work: HTMLElement | undefined
    for (const { node, end, group } of index.query({ start: at, end: at })) {
      if (group) return
      const { workEnd, runId } = node.dataset
      const current = workEnd === 'current' || !workEnd && node.classList.contains('is-current')
      if (at === end && !current) continue
      if (work || !runId || node.classList.contains('has-unknown-start') ||
          !current && workEnd !== 'state-change' && workEnd !== 'run-ended') return
      work = node
    }
    if (!message || !direct.has(message.messageId)) return work
    const marker = direct.get(message.messageId)
    if (!marker) return
    const { directSender, directRecipient, directRun, messageAt, messageThrough } = marker.dataset
    if (directSender !== message.senderSessionId || directRecipient !== message.recipientSessionId ||
        !directRun || work && work.dataset.runId !== directRun) return
    // From below, use the enclosing clip edge to avoid crossing its recap.
    if (Number(messageAt) === at && Number(messageThrough) === at && (!work || approachFromAbove)) return marker
    return work
  }
}

// Work timestamps and displayed message positions already belong to the
// ruler. Reading these values avoids a layout query for each clip or avatar.
function laneObstacles(lane: Element, range: TimeWindow, left: number, width: number) {
  const spans: TimelineObstacle[] = []
  const add = (a: number, b: number) => {
    if (a < left + width && b > left) spans.push({ left: Math.max(left, a), right: Math.min(left + width, b) })
  }
  const project = (at: number) => left + timePosition(Math.max(range.start, Math.min(range.end, at)), range) * width / 100
  for (const clip of lane.getElementsByClassName('recent-focus__working')) {
    const { workingEnteredAt, workingThrough } = (clip as HTMLElement).dataset
    const start = project(Number(workingEnteredAt))
    const minimum = clip.classList.contains('has-unknown-end') ? 5 : 2
    add(start, Math.max(start + minimum, project(Number(workingThrough))))
  }
  for (const mark of lane.querySelectorAll<HTMLElement>('.recent-focus__live, .recent-focus__work-gap')) {
    const x = project(Number(mark.dataset.timelineAt))
    if (mark.classList.contains('recent-focus__live')) add(x - 5, x + 5)
    else if (mark.dataset.side === 'left') add(x - 12, x)
    else add(x, x + 12)
  }
  for (const caption of lane.getElementsByClassName('recent-focus__shared-caption')) {
    const style = (caption as HTMLElement).style
    const start = left + parseFloat(style.left) * width / 100
    add(start, start + parseFloat(style.width) * width / 100)
  }
  for (const marker of lane.getElementsByClassName('recent-focus__message')) {
    const x = left + Number((marker as HTMLElement).dataset.displayFraction) * width
    const label = marker.querySelector<HTMLElement>('.recent-focus__marker-label')
    const extra = label ? parseFloat(label.style.maxWidth) + 4 : 0
    add(x - TIMELINE_MARKER_SIZE / 2 - (label?.dataset.side === 'left' ? extra : 0),
      x + TIMELINE_MARKER_SIZE / 2 + (label?.dataset.side === 'right' ? extra : 0))
  }
  return spans
}

type Track = { node: HTMLElement; index: number; top: number; center: number; anchors?: ReturnType<typeof indexAnchors> }
type Visibility = { min: number; max: number; visible: boolean }

// Only measure the related tracks. The shared ruler is the horizontal
// origin, including for exponential scales and after a name-column resize.
function clipPaths(range: TimeWindow, layer: DOMRect, port: HTMLElement, ruler: HTMLElement, lanes: Map<Element, RelationPoint>,
  order: HTMLElement[], watch: MutationObserver) {
  const viewport = port.getBoundingClientRect(), scale = ruler.getBoundingClientRect()
  const offset = port.scrollTop, top = Math.max(viewport.top, scale.bottom)
  const checks: Visibility[] = []
  const boxes = new Map<Element, DOMRect>()
  const measure = (node: Element) => {
    let box = boxes.get(node)
    if (!box) { box = node.getBoundingClientRect(); boxes.set(node, box) }
    return box
  }
  const occupied = new Map<HTMLElement, TimelineObstacle[]>()
  const left = scale.left - layer.left
  // Consecutive messages of a pair traverse exactly the same occupied rows.
  let lastCrossing: { low: number; high: number; router: ReturnType<typeof timelineClipRouter> } | undefined
  const between = (from: number, to: number) => {
    const low = Math.min(from, to), high = Math.max(from, to)
    if (lastCrossing?.low === low && lastCrossing.high === high) return lastCrossing.router
    const spans: TimelineObstacle[] = []
    for (let i = low + 1; i < high; i++) {
      const row = order[i]!
      let boxes = occupied.get(row)
      if (!boxes) {
        const lane = row.querySelector<HTMLElement>('.recent-focus__lane')
        if (!lane) continue
        boxes = laneObstacles(lane, range, left, scale.width)
        occupied.set(row, boxes)
        // Outside the scale, the 8px margin belongs to the track content.
        const content = lane.closest('.recent-focus__track-content')
        const box = measure(content ?? lane)
        const y = box.top - layer.top
        lanes.set(lane, { x: left, y })
        if (content) lanes.set(content, { x: box.left - layer.left, y })
        watch.observe(lane, { subtree: true, childList: true, attributes: true,
          attributeFilter: ['data-working-entered-at', 'data-working-through', 'data-display-fraction', 'data-side', 'data-timeline-at', 'class'] })
      }
      spans.push(...boxes)
    }
    const router = timelineClipRouter(left, left + scale.width, spans)
    lastCrossing = { low, high, router }
    return router
  }
  const project = (edge: FocusCardConnection, from: Track, to: Track, nextGap?: number) => {
    if (edge.kind === 'path' || !edge.origin || scale.width <= 0 || viewport.height <= 0) return
    const { at } = edge.origin
    if (at < range.start || at > range.end) return
    const down = from.center < to.center
    const a = (from.anchors ??= indexAnchors(from.node))(at)
    if (!a || edge.kind !== 'communication' && a.dataset.runId !== edge.origin.parentRunId) return
    const b = (to.anchors ??= indexAnchors(to.node))(at, edge.kind === 'communication' ? edge.origin.message : undefined, down)
    if (!b) return
    const first = measure(a), last = measure(b)
    const x = scale.left + timePosition(at, range) * scale.width / 100
    // DOMRect rounding can differ from the ruler by a fraction of a pixel.
    if (!first.width || !last.width || !first.height || !last.height || x < viewport.left || x > viewport.right ||
        x < Math.max(first.left, last.left) - .5 || x > Math.min(first.right, last.right) + .5) return
    // Half a pixel inside the box keeps the tip on the clickable side of
    // the half-open DOM boundary without running the shaft over the label.
    const start = down ? first.bottom - .5 : first.top + .5
    // A displaced marker can meet the event's x in a rounded corner. Follow
    // that corner vertically without changing the time or reading CSS.
    let inset = .5
    if (b.dataset.directMessageId) {
      const radius = TIMELINE_MARKER_RADIUS
      const edge = Math.min(x - last.left, last.right - x)
      if (edge < 0) return
      const dx = Math.max(0, radius - edge)
      inset += radius - Math.sqrt(radius * radius - dx * dx)
    }
    const end = down ? last.top + inset : last.bottom - inset
    const min = offset + Math.max(start, end) - viewport.bottom + 4, max = offset + Math.min(start, end) - top - 4
    const visible = offset >= min && offset <= max
    checks.push({ min, max, visible })
    if (!visible) return
    // The lane and ruler share their left edge. Reuse the measured row top
    // for passive hit testing in its empty seam, even while scrolling.
    // Index the hit surface itself. Its containing track can have an
    // intermediate paint boundary, and pointer movement needs no DOM walk.
    const source = a.closest('.recent-focus__lane'), target = b.closest('.recent-focus__lane')
    if (source) lanes.set(source, { x: scale.left - layer.left, y: from.top })
    if (target) lanes.set(target, { x: scale.left - layer.left, y: to.top })
    return { ...edge, timelineAt: at, clips: { from: a, to: b, height: Math.max(first.height, last.height) },
      ...between(from.index, to.index)(x - layer.left, start - layer.top, end - layer.top, edge.kind === 'communication',
        b.dataset.directMessageId && !down ? 2 * to.center - to.top - 1 : undefined, nextGap) }
  }
  return { project, checks, width: scale.width }
}

type TimelineScope = { range: TimeWindow; formatEventTime?: ((at: number) => string) | undefined }

function TrackLinks({ edges, range, formatEventTime }: TimelineScope & { edges: readonly FocusCardConnection[] }) {
  const svg = useRef<SVGSVGElement>(null)
  const lanes = useRef(new Map<Element, RelationPoint>())
  const [paths, setPaths] = useState<readonly Connection[]>([])
  const currentRange = useRef(range)
  const refresh = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => { currentRange.current = range; refresh.current?.() }, [range])
  useLayoutEffect(() => {
    const layer = svg.current, tracks = layer?.parentElement
    if (!tracks || !layer) return
    const keys = new Set(edges.flatMap(edge => [edge.from, edge.to]))
    const timed = edges.some(edge => edge.kind === 'communication' ? edge.origin || edge.messages?.length : edge.kind !== 'path' && edge.origin)
    const port = timed ? tracks.closest<HTMLElement>('.recent-focus__viewport') : null
    const ruler = port?.querySelector<HTMLElement>('.recent-focus__time-scale')
    const rows = new Map<string, Track | null>()
    const order: HTMLElement[] = []
    const crossings = new MutationObserver(() => schedule())
    let checks: Visibility[] = [], frame = 0
    let previous: Connection[] | undefined
    const measure = () => {
      frame = 0
      const origin = layer.getBoundingClientRect()
      for (const row of rows.values()) if (row) {
        const box = row.node.getBoundingClientRect()
        row.top = box.top - origin.top
        row.center = box.width && box.height ? row.top + box.height / 2 : NaN
      }
      lanes.current.clear()
      crossings.disconnect()
      const clips = port && ruler ? clipPaths(currentRange.current, origin, port, ruler, lanes.current, order, crossings) : undefined
      const next = edges.flatMap(edge => {
        const from = rows.get(edge.from), to = rows.get(edge.to)
        if (!from || !to || !Number.isFinite(from.center) || !Number.isFinite(to.center) || from.center === to.center) return []
        if (edge.kind === 'communication' && edge.messages?.length && clips && clips.width > 0) {
          return projectTimelineMessages<Connection>(edge, currentRange.current, clips.width,
            (message, gap) => message.from === edge.from ? clips.project(message, from, to, gap) : clips.project(message, to, from, gap),
            rest => rest.from === edge.from ? route(rest, from.center, to.center) : route(rest, to.center, from.center))
        }
        return [clips?.project(edge, from, to) ?? route(edge, from.center, to.center)]
      })
      checks = clips?.checks ?? []
      if (previous && previous.length === next.length && previous.every((path, i) => {
        const candidate = next[i]!
        return path.path === candidate.path && sameEndpoints(path, candidate) &&
          (path.kind !== 'communication' || candidate.kind === 'communication' && path.sent === candidate.sent && path.received === candidate.received) &&
          path.clips?.from === candidate.clips?.from && path.clips?.to === candidate.clips?.to && path.clips?.height === candidate.clips?.height
      })) return
      previous = next
      setPaths(next)
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure) }
    // Scrolling moves the layer and both endpoints together. Read no rects
    // until at least one pair crosses the visible ruler or viewport edge.
    const scroll = () => {
      const offset = port!.scrollTop
      if (checks.some(check => check.visible !== (offset >= check.min && offset <= check.max))) schedule()
    }
    const clips = new MutationObserver(records => {
      for (const change of records) {
        const target = change.target as Element
        if (change.type === 'childList' && ![...change.addedNodes, ...change.removedNodes].some(node =>
          node instanceof Element && node.matches('.recent-focus__work-row, .recent-focus__working, .recent-focus__message, .recent-focus__message--group'))) continue
        if (change.attributeName === 'class' && !target.matches('.recent-focus__working, .recent-focus__message, .recent-focus__message--group')) continue
        if (change.attributeName === 'data-display-fraction') {
          if (target.hasAttribute('data-direct-message-id')) schedule()
          continue
        }
        const key = target.closest<HTMLElement>('[data-focus-timeline-key]')?.dataset.focusTimelineKey
        if (!key) continue
        const row = rows.get(key)
        if (row) delete row.anchors
        schedule()
      }
    })
    const index = () => {
      rows.clear()
      order.length = 0
      clips.disconnect()
      for (const item of tracks.getElementsByClassName('recent-focus__track')) {
        const node = item as HTMLElement, key = node.dataset.focusTimelineKey
        if ((!timed && (!key || !keys.has(key))) || node.closest('[hidden], [data-collapsed=true]')) continue
        const index = order.push(node) - 1
        if (!key || !keys.has(key)) continue
        rows.set(key, rows.has(key) ? null : { node, index, top: NaN, center: NaN })
        if (timed) clips.observe(node, { childList: true, subtree: true, attributes: true,
          attributeFilter: ['data-clips-deferred', 'data-display-fraction', 'data-working-entered-at', 'data-working-through', 'data-work-end', 'data-run-id', 'data-message-at', 'data-message-through', 'data-record-count', 'data-direct-message-id', 'data-direct-sender', 'data-direct-recipient', 'data-direct-run', 'class'] })
      }
    }
    index()
    measure()
    const observer = new MutationObserver(records => {
      if (!records.some(record => (record.target as Element).matches('.recent-focus__tracks, .recent-focus__project, .recent-focus__project-tracks, .recent-focus__track'))) return
      index()
      schedule()
    })
    observer.observe(tracks, { attributes: true, attributeFilter: ['hidden', 'data-collapsed', 'data-focus-timeline-key'], childList: true, subtree: true })
    const size = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    size?.observe(tracks)
    if (port && ruler) {
      refresh.current = schedule
      size?.observe(port)
      size?.observe(ruler)
      port.addEventListener('scroll', scroll, { passive: true })
    }
    return () => {
      refresh.current = undefined
      if (frame) cancelAnimationFrame(frame)
      port?.removeEventListener('scroll', scroll)
      observer.disconnect(); clips.disconnect(); crossings.disconnect(); size?.disconnect()
    }
  }, [edges])
  return <FocusConnectionDrawing timeline formatEventTime={formatEventTime} laneOrigins={lanes} svg={svg} paths={paths} />
}

export function FocusTimelineConnections(props: TimelineScope) {
  const scope = useContext(FocusRelations)
  const setTracks = scope?.setTracks
  useLayoutEffect(() => {
    setTracks?.(true)
    return () => setTracks?.(false)
  }, [setTracks])
  return scope && <>
    {scope.edges.length > 0 && <TrackLinks edges={scope.edges} {...props} />}
    {!scope.cards && scope.notice}
  </>
}
