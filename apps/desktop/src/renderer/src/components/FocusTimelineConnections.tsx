import { memo, useContext, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useCommunicationTrace } from './FocusCommunicationTrace'
import { FocusRelations } from './FocusCardRelations'
import { FocusConnectionDrawing, hasReturnArrow, sameEndpoints, type Connection, type FocusCardConnection } from './FocusConnectionDrawing'
import { timePosition, type TimeWindow } from '../lib/timeline-scale'
import { relationPathData, relationTerminal, type RelationPoint, type RelationSegment } from '../lib/relation-curve'
import { TIMELINE_MARKER_RADIUS, TIMELINE_MARKER_SIZE } from '../lib/timeline-marker-layout'
import { indexAnchors } from '../lib/focus-timeline-anchors'
import { projectTimelineMessages } from '../lib/focus-timeline-messages'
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

// Follow the rounded silhouette, including a first-work start at x=left.
// Half a pixel inside the curve keeps the terminal on the clickable face.
function clipInset(box: DOMRect, x: number, radius = 4) {
  radius = Math.min(radius, box.height / 2, box.width / 2)
  const edge = Math.min(x - box.left, box.right - x)
  if (edge >= radius) return .5
  const dx = radius - Math.max(0, edge)
  return .5 + radius - Math.sqrt(radius * radius - dx * dx)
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
  // A clip cannot extend beyond its row. Querying an offscreen button
  // would force Chromium to lay out a content-visibility subtree.
  const inView = (from: Track, to: Track) => {
    const min = offset + layer.top + Math.max(from.top, to.top) - viewport.bottom
    const max = offset + layer.top + Math.min(2 * from.center - from.top, 2 * to.center - to.top) - top
    if (min <= offset && offset <= max) return true
    checks.push({ min, max, visible: false })
    return false
  }
  const project = (edge: FocusCardConnection, from: Track, to: Track) => {
    if (edge.kind === 'path' || !edge.origin || scale.width <= 0 || viewport.height <= 0) return
    const { at } = edge.origin
    if (at < range.start || at > range.end) return
    const down = from.center < to.center
    const a = (from.anchors ??= indexAnchors(from.node)).work(at)
    const sourceRun = edge.kind === 'communication' ? edge.origin.message?.senderRunId : edge.origin.parentRunId
    if (!a || sourceRun && a.dataset.runId !== sourceRun) return
    const anchors = to.anchors ??= indexAnchors(to.node)
    const destination = edge.kind === 'communication'
      ? edge.origin.message && anchors.recipient(edge.origin.message) : anchors.child(at, edge.origin.childRunId)
    if (!destination) return
    const { node: b, target } = destination
    if (target.at < range.start || target.at > range.end) return
    const first = measure(a), last = measure(b)
    const x = scale.left + timePosition(at, range) * scale.width / 100
    const toX = target.at === at ? x : scale.left + timePosition(target.at, range) * scale.width / 100
    // DOMRect rounding can differ from the ruler by a fraction of a pixel.
    if (!first.width || !last.width || !first.height || !last.height || x < viewport.left || toX > viewport.right ||
        x < first.left - .5 || x > first.right + .5 || toX < last.left - .5 || toX > last.right + .5) return
    const start = down ? first.bottom - clipInset(first, x) : first.top + clipInset(first, x)
    const inset = clipInset(last, toX, b.dataset.directMessageId ? TIMELINE_MARKER_RADIUS : 4)
    const end = down ? last.top + inset : last.bottom - inset
    const min = offset + Math.max(start, end) - viewport.bottom + 4, max = offset + Math.min(start, end) - top - 4
    const visible = offset >= min && offset <= max
    checks.push({ min, max, visible })
    if (!visible) return
    // The lane and ruler share their left edge. Reuse the measured row top
    // for passive hit testing in its empty seam, even while scrolling.
    // Index the hit surface itself. Its containing track can have an
    // intermediate paint boundary, and pointer movement needs no DOM walk.
    const source = a.closest('.recent-focus__lane'), targetLane = b.closest('.recent-focus__lane')
    if (source) lanes.set(source, { x: scale.left - layer.left, y: from.top })
    if (targetLane) lanes.set(targetLane, { x: scale.left - layer.left, y: to.top })
    return { from: a, to: b, target, draw: (link: FocusCardConnection, nextGap?: number): Connection => ({
      ...link, timelineAt: at, timelineToAt: target.at, clips: { from: a, to: b, height: Math.max(first.height, last.height) },
      ...between(from.index, to.index)(x - layer.left, start - layer.top, end - layer.top, link.kind === 'communication',
        b.dataset.directMessageId && !down ? 2 * to.center - to.top - 1 : undefined, nextGap, toX - layer.left, hasReturnArrow(link))
    }) }
  }
  return { project, checks, inView, width: scale.width }
}

type TimelineScope = {
  onRecipients?: (keys: ReadonlySet<string> | null) => void
  range: TimeWindow
  onFrame?: (start: number, through: number) => void
  formatEventTime?: ((at: number) => string) | undefined
}

const TimelineDrawing = memo(FocusConnectionDrawing)

// The same curve can gain a confirmed receipt or exchange a bundled member.
// Each set of immutable source messages lives for one edges effect.
function sameProjection(path: Connection, next: Connection) {
  if (path.path !== next.path || path.timelineToAt !== next.timelineToAt || !sameEndpoints(path, next) ||
      path.clips?.from !== next.clips?.from || path.clips?.to !== next.clips?.to || path.clips?.height !== next.clips?.height) return false
  if (path.kind !== 'communication' || next.kind !== 'communication') return true
  const members = next.members
  return path.sent === next.sent && path.received === next.received && path.members?.length === members?.length &&
    (!path.members || path.members.every(({ message, target }, i) => {
      const other = members![i]!
      return message === other.message && target.kind === other.target.kind && target.at === other.target.at
    }))
}

function TrackLinks({ edges, range, formatEventTime, onFrame, onRecipients }: TimelineScope & { edges: readonly FocusCardConnection[] }) {
  const svg = useRef<SVGSVGElement>(null)
  const lanes = useRef(new Map<Element, RelationPoint>())
  const [paths, setPaths] = useState<readonly Connection[]>([])
  const rowsRef = useRef(new Map<string, Track | null>())
  const trace = useCommunicationTrace(svg, edges, paths, range, formatEventTime, onFrame, onRecipients, step => {
    const from = step.from && rowsRef.current.get(step.from)
    const to = step.to && rowsRef.current.get(step.to)
    const port = svg.current?.closest<HTMLElement>('.recent-focus__viewport')
    if (port && from && to) {
      const box = port.getBoundingClientRect()
      const top = port.querySelector('.recent-focus__time-scale')?.getBoundingClientRect().bottom ?? box.top
      const a = from.node.getBoundingClientRect(), b = to.node.getBoundingClientRect()
      const first = Math.min(a.top, b.top), last = Math.max(a.bottom, b.bottom)
      // Reveal both rows when possible, otherwise start with the sender.
      if (first < top || last > box.bottom) {
        port.scrollTop += last - first <= box.bottom - top ? (first < top ? first - top : last - box.bottom) : a.top - top
      }
    }
    if (to) return (to.anchors ??= indexAnchors(to.node)).arrival(step.message)?.target
    // A project outside this time window still holds its loaded inputs.
    // Only explicit navigation may consult a hidden row, never draw it.
    if (step.to && to !== null) {
      const tracks = svg.current?.parentElement
      const matches = Array.from(tracks?.querySelectorAll<HTMLElement>('[data-focus-timeline-key]') ?? [])
        .filter(track => track.dataset.focusTimelineKey === step.to)
      if (matches.length === 1) return indexAnchors(matches[0]!).arrival(step.message)?.target
    }
    return step.message.arrival
  })
  const selected = useRef(trace.selectedKey)
  const currentRange = useRef(range)
  const refresh = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => {
    selected.current = trace.selectedKey
    currentRange.current = range
    refresh.current?.()
  }, [range, trace.selectedKey])
  useLayoutEffect(() => {
    const layer = svg.current, tracks = layer?.parentElement
    if (!tracks || !layer) return
    const keys = new Set(edges.flatMap(edge => [edge.from, edge.to]))
    const timed = edges.some(edge => edge.kind === 'communication' ? edge.origin || edge.messages?.length : edge.kind !== 'path' && edge.origin)
    const port = timed ? tracks.closest<HTMLElement>('.recent-focus__viewport') : null
    const ruler = port?.querySelector<HTMLElement>('.recent-focus__time-scale')
    const rows = rowsRef.current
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
        if (clips && !clips.inView(from, to)) return [route(edge, from.center, to.center)]
        if (edge.kind === 'communication' && edge.messages?.length && clips && clips.width > 0) {
          return projectTimelineMessages<Connection>(edge, currentRange.current, clips.width,
            message => message.from === edge.from ? clips.project(message, from, to) : clips.project(message, to, from),
            rest => rest.from === edge.from ? route(rest, from.center, to.center) : route(rest, to.center, from.center), selected.current)
        }
        return [clips?.project(edge, from, to)?.draw(edge) ?? route(edge, from.center, to.center)]
      })
      checks = clips?.checks ?? []
      if (previous && previous.length === next.length && previous.every((path, i) => sameProjection(path, next[i]!))) return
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
    const invalidate = (records: MutationRecord[]) => {
      let changed = false
      for (const change of records) {
        const target = change.target as Element
        if (change.type === 'childList' && ![...change.addedNodes, ...change.removedNodes].some(node =>
          node instanceof Element && node.matches('.recent-focus__work-row, .recent-focus__working, .recent-focus__message, .recent-focus__message--group'))) continue
        if (change.attributeName === 'class' && !target.matches('.recent-focus__working, .recent-focus__message, .recent-focus__message--group')) continue
        if (change.attributeName === 'data-display-fraction') {
          if (target.hasAttribute('data-direct-message-id')) changed = true
          continue
        }
        const key = target.closest<HTMLElement>('[data-focus-timeline-key]')?.dataset.focusTimelineKey
        if (!key) continue
        const row = rows.get(key)
        if (row) delete row.anchors
        changed = true
      }
      return changed
    }
    const clips = new MutationObserver(records => { if (invalidate(records)) schedule() })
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
          attributeFilter: ['data-direct-inputs', 'data-first-work-at', 'data-clips-deferred', 'data-display-fraction', 'data-working-entered-at', 'data-working-through', 'data-work-end', 'data-run-id', 'data-message-at', 'data-message-through', 'data-record-count', 'data-direct-message-id', 'data-direct-sender', 'data-direct-recipient', 'data-direct-run', 'class'] })
      }
    }
    index()
    measure()
    const structureChanged = (records: MutationRecord[]) => records.some(record =>
      (record.target as Element).matches('.recent-focus__tracks, .recent-focus__project, .recent-focus__project-tracks, .recent-focus__track'))
    const observer = new MutationObserver(records => {
      if (!structureChanged(records)) return
      // A presence update can hide a whole project in a second commit
      // without changing the range. Re-index before this frame paints.
      if (frame) cancelAnimationFrame(frame)
      index()
      flushSync(measure)
    })
    observer.observe(tracks, { attributes: true, attributeFilter: ['hidden', 'data-collapsed', 'data-focus-timeline-key'], childList: true, subtree: true })
    const size = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    size?.observe(tracks)
    if (port && ruler) {
      // React has committed every clip, but mutation callbacks run later.
      // Consume this commit once so the ruler, tracks and SVG paint together.
      refresh.current = () => {
        if (frame) cancelAnimationFrame(frame)
        if (structureChanged(observer.takeRecords())) index()
        else invalidate(clips.takeRecords())
        measure()
      }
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
  return <>
    <TimelineDrawing timeline formatEventTime={formatEventTime} laneOrigins={lanes} svg={svg} paths={paths}
      onTrace={trace.begin} pinned={trace.path} />
    {trace.panel}
  </>
}

export function FocusTimelineConnections(props: TimelineScope) {
  const scope = useContext(FocusRelations)
  const setTracks = scope?.setTracks
  useLayoutEffect(() => {
    setTracks?.(true)
    return () => setTracks?.(false)
  }, [setTracks])
  return scope && <>
    {(scope.edges.length > 0 || !!scope.unplaced?.length) && <TrackLinks edges={scope.edges} {...props} />}
    {!scope.cards && scope.notice}
  </>
}
