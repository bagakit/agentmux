import { focusContextIdentityKey } from '../lib/focus-context-identity'
import { FocusTimelineMatchContext } from './FocusTimelineFind'
import { useMailEdges, useTrackMail } from './FocusTimelineMail'
import { dequal } from 'dequal'
import { memo, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useCommunicationTrace } from './FocusCommunicationTrace'
import { FocusRelations } from './FocusCardRelations'
import { FocusConnectionDrawing, hasReturnArrow, sameEndpoints, type Connection, type FocusCardConnection } from './FocusConnectionDrawing'
import { timePosition, type TimeWindow } from '../lib/timeline-scale'
import type { RelationPoint } from '../lib/relation-curve'
import { TIMELINE_MARKER_RADIUS, TIMELINE_MARKER_SIZE } from '../lib/timeline-marker-layout'
import { indexAnchors } from '../lib/focus-timeline-anchors'
import { firstTimelineMessage, projectTimelineMessages, type TimelineMessage } from '../lib/focus-timeline-messages'
import { timelineClipRouter, timelineObstacleIndex, timelineSeams, type TimelineObstacle, type TimelineCrossing } from '../lib/focus-timeline-route'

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
  return laneMarkers(lane, left, width, spans)
}

function laneMarkers(lane: Element, left: number, width: number, spans: TimelineObstacle[] = []) {
  for (const marker of lane.getElementsByClassName('recent-focus__message')) {
    const x = left + Number((marker as HTMLElement).dataset.displayFraction) * width
    const label = marker.querySelector<HTMLElement>('.recent-focus__marker-label')
    const extra = label ? parseFloat(label.style.maxWidth) + 4 : 0
    const a = x - TIMELINE_MARKER_SIZE / 2 - (label?.dataset.side === 'left' ? extra : 0)
    const b = x + TIMELINE_MARKER_SIZE / 2 + (label?.dataset.side === 'right' ? extra : 0)
    if (a < left + width && b > left) spans.push({ left: Math.max(left, a), right: Math.min(left + width, b), marker: true })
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
  order: HTMLElement[], watch: MutationObserver, selectedKey?: string) {
  const viewport = port.getBoundingClientRect(), scale = ruler.getBoundingClientRect()
  const offset = port.scrollTop, top = Math.max(viewport.top, scale.bottom)
  const checks: Visibility[] = []
  // A verified input can sit on top of its receiving clip. Preserve its
  // individual button even when the route is bundled with a reply.
  const markers = new Map<TimelineMessage, HTMLElement>()
  const inputMarkers = (link: FocusCardConnection) => {
    if (!markers.size || link.kind !== 'communication') return
    // Trace and search select one original, even on a bidirectional bundle.
    const origin = link.origin?.message
    if (!link.members || link.members.length === 1 || origin && origin.key === selectedKey) {
      const marker = origin && markers.get(origin)
      return marker && [marker]
    }
    return link.members.flatMap(({ message }) => markers.get(message) ?? [])
  }
  const boxes = new Map<Element, DOMRect>()
  const measure = (node: Element) => {
    let box = boxes.get(node)
    if (!box) { box = node.getBoundingClientRect(); boxes.set(node, box) }
    return box
  }
  const occupied = new Map<HTMLElement, TimelineCrossing>()
  const left = scale.left - layer.left
  const below = new Map<number, HTMLElement>()
  // Clip tips and markers can coincide in time. Stop at the outer contour
  // without moving the endpoint sideways or reading another DOMRect.
  const markerSpans = new Map<HTMLElement, ReturnType<typeof timelineObstacleIndex>>()
  const topEdge = (row: Track, x: number, face: number) => {
    let spans = markerSpans.get(row.node)
    if (!spans) {
      watch.observe(row.node, { subtree: true, attributes: true, attributeFilter: ['data-display-fraction', 'data-side'] })
      spans = timelineObstacleIndex(laneMarkers(row.node, left, scale.width), 0)
      markerSpans.set(row.node, spans)
    }
    return spans.covers(x - layer.left)
      ? Math.min(face, row.top + layer.top) : face
  }
  const reserve = timelineSeams(y => {
    const row = below.get(y)
    if (!row) return []
    const crossing = occupied.get(row)
    if (crossing) return crossing.obstacles.filter(box => box.marker)
    watch.observe(row, { subtree: true, attributes: true, attributeFilter: ['data-display-fraction', 'data-side'] })
    return markerSpans.get(row)?.blocked ?? laneMarkers(row, left, scale.width)
  })
  // Consecutive messages of a pair traverse exactly the same occupied rows.
  let lastCrossing: { low: number; high: number; router: ReturnType<typeof timelineClipRouter> } | undefined
  const between = (from: Track, to: Track) => {
    const upper = from.index < to.index ? from : to, lower = upper === from ? to : from
    const low = upper.index, high = lower.index
    if (lastCrossing?.low === low && lastCrossing.high === high) return lastCrossing.router
    const spans: TimelineObstacle[] = [], crossings: TimelineCrossing[] = []
    for (let i = low + 1; i < high; i++) {
      const row = order[i]!
      let boxes = occupied.get(row)
      if (!boxes) {
        const lane = row.querySelector<HTMLElement>('.recent-focus__lane')
        if (!lane) continue
        // Outside the scale, the 8px margin belongs to the track content.
        const content = lane.closest('.recent-focus__track-content')
        const box = measure(content ?? lane)
        const y = box.top - layer.top
        boxes = { top: y, bottom: box.bottom - layer.top, obstacles: laneObstacles(lane, range, left, scale.width) }
        occupied.set(row, boxes)
        below.set(y, row)
        lanes.set(lane, { x: left, y })
        if (content) lanes.set(content, { x: box.left - layer.left, y })
        watch.observe(lane, { subtree: true, childList: true, attributes: true,
          attributeFilter: ['data-working-entered-at', 'data-working-through', 'data-display-fraction', 'data-side', 'data-timeline-at', 'class'] })
      }
      crossings.push(boxes)
      spans.push(...boxes.obstacles)
    }
    below.set(lower.top, lower.node)
    const router = timelineClipRouter(left, left + scale.width, spans, crossings,
      { top: 2 * upper.center - upper.top, bottom: lower.top, reserve })
    lastCrossing = { low, high, router }
    return router
  }
  // Only read a row when a relationship falls inside this time window.
  const measureRow = (row: Track) => {
    if (boxes.has(row.node)) return
    const box = measure(row.node)
    row.top = box.top - layer.top
    row.center = box.width && box.height ? row.top + box.height / 2 : NaN
  }
  // A clip cannot extend beyond its row. Querying an offscreen button
  // would force Chromium to lay out a content-visibility subtree.
  const inView = (from: Track, to: Track) => {
    measureRow(from)
    measureRow(to)
    if (!Number.isFinite(from.center) || !Number.isFinite(to.center) || from.center === to.center) return false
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
    const start = down ? first.bottom - clipInset(first, x) : topEdge(from, x, first.top + clipInset(first, x))
    const inset = clipInset(last, toX, b.dataset.directMessageId ? TIMELINE_MARKER_RADIUS : 4)
    const end = !down ? last.bottom - inset : b.dataset.directMessageId
      ? last.top + inset : topEdge(to, toX, last.top + inset)
    const min = offset + Math.max(start, end) - viewport.bottom + 4, max = offset + Math.min(start, end) - top - 4
    const visible = offset >= min && offset <= max
    checks.push({ min, max, visible })
    if (!visible) return
    if ('marker' in destination && destination.marker && edge.kind === 'communication' && edge.origin.message) {
      markers.set(edge.origin.message, destination.marker)
    }
    // The lane and ruler share their left edge. Reuse the measured row top
    // for passive hit testing in its empty seam, even while scrolling.
    // Index the hit surface itself. Its containing track can have an
    // intermediate paint boundary, and pointer movement needs no DOM walk.
    const source = a.closest('.recent-focus__lane'), targetLane = b.closest('.recent-focus__lane')
    if (source) lanes.set(source, { x: scale.left - layer.left, y: from.top })
    if (targetLane) lanes.set(targetLane, { x: scale.left - layer.left, y: to.top })
    return { from: a, to: b, target, draw: (link: FocusCardConnection, nextGap?: number): Connection => ({
      ...link, timelineAt: at, timelineToAt: target.at, clips: { from: a, to: b, height: Math.max(first.height, last.height), markers: inputMarkers(link) },
      ...between(from, to)(x - layer.left, start - layer.top, end - layer.top, link.kind === 'communication',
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
  if (path.badge?.x !== next.badge?.x || path.occlusion !== next.occlusion || path.path !== next.path || path.timelineToAt !== next.timelineToAt || !sameEndpoints(path, next) ||
      path.clips?.from !== next.clips?.from || path.clips?.to !== next.clips?.to || path.clips?.height !== next.clips?.height) return false
  if (path.kind !== 'communication' || next.kind !== 'communication') return true
  const markers = path.clips?.markers, nextMarkers = next.clips?.markers
  if (markers?.length !== nextMarkers?.length || markers?.some((node, i) => node !== nextMarkers?.[i])) return false
  const members = next.members
  return path.sent === next.sent && path.received === next.received && path.members?.length === members?.length &&
    (!path.members || path.members.every(({ message, target }, i) => {
      const other = members![i]!
      return message === other.message && target.kind === other.target.kind && target.at === other.target.at
    }))
}

function TrackLinks({ edges: projected, range, formatEventTime, onFrame, onRecipients }: TimelineScope & { edges: readonly FocusCardConnection[] }) {
  // A fresh Session clock can rebuild the same visible relationships. Retain
  // the drawing and its observers only when every message and origin still
  // matches. Range, selection and DOM changes invalidate geometry separately.
  const committed = useRef(projected)
  const edges = useMemo(() => dequal(committed.current, projected) ? committed.current : projected, [projected])
  useLayoutEffect(() => { committed.current = edges }, [edges])
  const svg = useRef<SVGSVGElement>(null)
  const lanes = useRef(new Map<Element, RelationPoint>())
  const [paths, setPaths] = useState<readonly Connection[]>([])
  const rowsRef = useRef(new Map<string, Track | null>())
  const match = useContext(FocusTimelineMatchContext)
  const recipient = match?.origin?.presentationReference
  const recipientKey = recipient && focusContextIdentityKey(recipient.hostId, recipient.agentSessionId)
  const mail = useTrackMail(recipientKey)
  const matchKey = useMemo(() => {
    if (!match?.current) return
    const arrivals = mail.filter(item => item.direction === 'received' && item.record === match.current)
    return arrivals.length === 1 ? arrivals[0]!.key : undefined
  }, [match?.current, mail])
  const trace = useCommunicationTrace(svg, edges, paths, range, formatEventTime, onFrame, onRecipients, step => {
    // Explicit navigation can address a retained input or a track beyond
    // the warm rows. Neither belongs in the per-frame geometry index.
    let retained: HTMLElement[] | undefined
    const locate = (key: string | undefined) => {
      if (!key) return
      const row = rowsRef.current.get(key)
      if (row !== undefined) return row?.node
      retained ??= Array.from(svg.current?.parentElement?.querySelectorAll<HTMLElement>('[data-focus-timeline-key]') ?? [])
      const matches = retained.filter(node => node.dataset.focusTimelineKey === key)
      return matches.length === 1 ? matches[0] : undefined
    }
    const from = locate(step.from), to = locate(step.to)
    const port = svg.current?.closest<HTMLElement>('.recent-focus__viewport')
    if (port && from && to && !from.closest('[hidden], [data-collapsed=true]') && !to.closest('[hidden], [data-collapsed=true]')) {
      const box = port.getBoundingClientRect()
      const top = port.querySelector('.recent-focus__time-scale')?.getBoundingClientRect().bottom ?? box.top
      const a = from.getBoundingClientRect(), b = to.getBoundingClientRect()
      const first = Math.min(a.top, b.top), last = Math.max(a.bottom, b.bottom)
      // Reveal both rows when possible, otherwise start with the sender.
      if (first < top || last > box.bottom) {
        port.scrollTop += last - first <= box.bottom - top ? (first < top ? first - top : last - box.bottom) : a.top - top
      }
    }
    return to ? indexAnchors(to).arrival(step.message)?.target : step.message.arrival
  }, match?.question ? matchKey : undefined)
  // The find bar owns the button and its keyboard events. Publish only the
  // action for the current verified receipt, independent of arrow geometry.
  const { threadEntry } = trace
  const setThread = match?.setThread
  useLayoutEffect(() => {
    if (!setThread || !threadEntry) return
    setThread(threadEntry)
    return () => setThread(undefined)
  }, [threadEntry, setThread])
  const selectedKey = trace.selectedKey ?? matchKey
  const highlighted = matchKey && !trace.selectedKey
    ? paths.find(path => path.kind === 'communication' && path.origin?.message?.key === matchKey) : undefined
  // A question identifies a time in one track, never a reply. Borrow only
  // that interval's existing communication lines, without moving their tips.
  const questionClip = useCallback((marker: HTMLElement) => {
    const { messageAuthor, messageAt, messageThrough, messageRun, recordCount, recordKind } = marker.dataset
    if (marker.dataset.messageQuery !== 'true' || messageAuthor !== 'human' || recordKind !== 'user-message' || recordCount !== '1' ||
        marker.hasAttribute('data-direct-message-id') || !messageAt || messageAt !== messageThrough) return
    const track = marker.closest<HTMLElement>('[data-focus-timeline-key]')
    const key = track?.dataset.focusTimelineKey
    const row = key && rowsRef.current.get(key)
    if (!row || row.node !== track) return
    const clip = row.anchors?.work(Number(messageAt))
    if (clip && (!messageRun || clip.dataset.runId === messageRun)) return clip
  }, [])
  const [question, setQuestion] = useState<HTMLElement>()
  const questionMarker = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const record = match?.current
    const row = record?.author?.kind === 'human' && !selectedKey && recipientKey && rowsRef.current.get(recipientKey)
    if (!row) {
      if (questionMarker.current) { questionMarker.current = null; setQuestion(undefined) }
      return
    }
    // Keep the current button across geometry-only zoom and scroll updates.
    let marker = questionMarker.current
    if (!marker || marker.dataset.timelineMatch !== 'current' || !row.node.contains(marker)) {
      questionMarker.current = marker = row.node.querySelector<HTMLElement>('[data-timeline-match="current"]')
    }
    setQuestion(marker && marker.dataset.messageId === record?.id ? questionClip(marker) : undefined)
  }, [match?.current, selectedKey, recipientKey, questionClip, paths])
  const selected = useRef(selectedKey)
  const currentRange = useRef(range)
  const refresh = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => {
    selected.current = selectedKey
    currentRange.current = range
    refresh.current?.()
  }, [range, selectedKey])
  useLayoutEffect(() => {
    const layer = svg.current, tracks = layer?.parentElement
    if (!tracks || !layer) return
    const keys = new Set(edges.flatMap(edge => [edge.from, edge.to]))
    const port = tracks.closest<HTMLElement>('.recent-focus__viewport')
    const ruler = port?.querySelector<HTMLElement>('.recent-focus__time-scale')
    if (!port || !ruler || !edges.length) {
      setPaths(previous => previous.length ? [] : previous)
      return
    }
    const rows = rowsRef.current
    const order: HTMLElement[] = []
    const crossings = new MutationObserver(() => schedule())
    let checks: Visibility[] = [], frame = 0
    let previous: Connection[] | undefined
    const measure = () => {
      frame = 0
      const range = currentRange.current
      lanes.current.clear()
      crossings.disconnect()
      let geometry: ReturnType<typeof clipPaths> | undefined
      const next = edges.flatMap(edge => {
        if (edge.kind === 'path') return []
        const from = rows.get(edge.from), to = rows.get(edge.to)
        if (!from || !to) return []
        const journal = edge.kind === 'communication' && edge.messages?.length ? edge : undefined
        let first = 0
        if (journal) {
          first = firstTimelineMessage(journal.messages!, range)
          if (first < 0) return []
        } else if (!edge.origin || edge.origin.at < range.start || edge.origin.at > range.end) return []
        // Read the shared geometry once, only after a pair survives the time
        // and identity checks. Empty frames must still retire the old paths.
        const clips = geometry ??= clipPaths(range, layer.getBoundingClientRect(), port, ruler, lanes.current, order, crossings, selected.current)
        if (clips.width <= 0 || !clips.inView(from, to)) return []
        if (journal) {
          return projectTimelineMessages<Connection>(journal, first, range, clips.width,
            message => message.from === edge.from ? clips.project(message, from, to) : clips.project(message, to, from), selected.current)
        }
        const placement = clips.project(edge, from, to)
        return placement ? [placement.draw(edge)] : []
      })
      checks = geometry?.checks ?? []
      if (previous && previous.length === next.length && previous.every((path, i) => sameProjection(path, next[i]!))) return
      previous = next
      setPaths(next)
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure) }
    // Scrolling moves the layer and both endpoints together. Read no rects
    // until at least one pair crosses the visible ruler or viewport edge.
    const scroll = () => {
      const offset = port.scrollTop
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
        if (node.closest('[hidden], [data-collapsed=true]')) continue
        const index = order.push(node) - 1
        if (!key || !keys.has(key)) continue
        rows.set(key, rows.has(key) ? null : { node, index, top: NaN, center: NaN })
        clips.observe(node, { childList: true, subtree: true, attributes: true,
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
    return () => {
      rows.clear()
      refresh.current = undefined
      if (frame) cancelAnimationFrame(frame)
      port.removeEventListener('scroll', scroll)
      observer.disconnect(); clips.disconnect(); crossings.disconnect(); size?.disconnect()
    }
  }, [edges])
  return <>
    <TimelineDrawing timeline formatEventTime={formatEventTime} laneOrigins={lanes} svg={svg} paths={paths}
      onTrace={trace.begin} pinned={trace.path} highlighted={highlighted} question={question} questionClip={questionClip} />
    {trace.panel}
  </>
}

export function FocusTimelineConnections(props: TimelineScope) {
  const scope = useContext(FocusRelations)
  useMailEdges(scope?.mailEdges ?? scope?.edges)
  const setTracks = scope?.setTracks
  useLayoutEffect(() => {
    setTracks?.(true)
    return () => setTracks?.(false)
  }, [setTracks])
  return scope && <>
    <TrackLinks edges={scope.edges} {...props} />
    {!scope.cards && scope.notice}
  </>
}
