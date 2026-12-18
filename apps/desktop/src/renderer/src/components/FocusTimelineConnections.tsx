import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { FocusRelations } from './FocusCardRelations'
import { FocusConnectionDrawing, hasReturnArrow, sameEndpoints, type Connection, type FocusCardConnection } from './FocusConnectionDrawing'
import { timePosition, type TimeWindow } from '../lib/timeline-scale'
import { relationPathData, relationTerminal, type RelationPoint, type RelationSegment } from '../lib/relation-curve'
import { TIMELINE_MARKER_SIZE } from '../lib/timeline-marker-layout'
import { timelineClipRoute, type TimelineObstacle } from '../lib/focus-timeline-route'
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

// A grouped marker has no unique screen location for one member. A gap,
// an ambiguous overlap or an unknown boundary cannot supply an endpoint.
function uniqueWorkAt(track: HTMLElement, at: number) {
  for (const node of track.getElementsByClassName('recent-focus__message--group')) {
    const { messageAt, messageThrough } = (node as HTMLElement).dataset
    if (Number(messageAt) <= at && at <= Number(messageThrough)) return
  }
  let match: HTMLElement | undefined
  for (const element of track.getElementsByClassName('recent-focus__working')) {
    const node = element as HTMLElement
    const { workingEnteredAt, workingThrough, workEnd, runId } = node.dataset
    const through = Number(workingThrough)
    const current = workEnd === 'current' || !workEnd && node.classList.contains('is-current')
    if (!(Number(workingEnteredAt) <= at && (at < through || current && at === through))) continue
    if (match || !runId || node.classList.contains('has-unknown-start') ||
        !current && workEnd !== 'state-change' && workEnd !== 'run-ended') return
    match = node
  }
  return match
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

type Track = { node: HTMLElement; index: number; top: number; center: number; anchors: Map<number, HTMLElement | null> }
type Visibility = { min: number; max: number; visible: boolean }

// Bound this cache to the selected edges. Panning can move the same clips
// for many frames without adding or changing a work or message observation.
function workAt(row: Track, at: number) {
  let clip = row.anchors.get(at)
  if (clip === undefined) {
    clip = uniqueWorkAt(row.node, at) ?? null
    row.anchors.set(at, clip)
  }
  return clip
}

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
  const between = (from: number, to: number) => {
    const spans: TimelineObstacle[] = []
    for (let i = Math.min(from, to) + 1; i < Math.max(from, to); i++) {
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
    return spans
  }
  const project = (edge: FocusCardConnection, from: Track, to: Track) => {
    if (edge.kind === 'path' || !edge.origin || scale.width <= 0 || viewport.height <= 0) return
    const { at } = edge.origin
    if (at < range.start || at > range.end) return
    const a = workAt(from, at)
    if (!a || edge.kind !== 'communication' && a.dataset.runId !== edge.origin.parentRunId) return
    const b = workAt(to, at)
    if (!b) return
    const first = measure(a), last = measure(b)
    const x = scale.left + timePosition(at, range) * scale.width / 100
    // DOMRect rounding can differ from the ruler by a fraction of a pixel.
    if (!first.width || !last.width || !first.height || !last.height || x < viewport.left || x > viewport.right ||
        x < Math.max(first.left, last.left) - .5 || x > Math.min(first.right, last.right) + .5) return
    const down = from.center < to.center
    // Half a pixel inside the box keeps the tip on the clickable side of
    // the half-open DOM boundary without running the shaft over the label.
    const start = down ? first.bottom - .5 : first.top + .5, end = down ? last.top + .5 : last.bottom - .5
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
      ...timelineClipRoute(x - layer.left, start - layer.top, end - layer.top, left, left + scale.width,
        edge.kind === 'communication', between(from.index, to.index)) }
  }
  return { project, checks }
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
    const timed = edges.some(edge => edge.kind !== 'path' && edge.origin)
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
        return [clips?.project(edge, from, to) ?? route(edge, from.center, to.center)]
      })
      checks = clips?.checks ?? []
      if (previous && previous.length === next.length && previous.every((path, i) =>
        path.path === next[i]!.path && path.clips?.from === next[i]!.clips?.from &&
        path.clips?.to === next[i]!.clips?.to && path.clips?.height === next[i]!.clips?.height && sameEndpoints(path, next[i]!))) return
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
          node instanceof Element && node.matches('.recent-focus__work-row, .recent-focus__working, .recent-focus__message--group'))) continue
        if (change.attributeName === 'class' && !target.matches('.recent-focus__working')) continue
        const key = target.closest<HTMLElement>('[data-focus-timeline-key]')?.dataset.focusTimelineKey
        if (!key) continue
        rows.get(key)?.anchors.clear()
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
        rows.set(key, rows.has(key) ? null : { node, index, top: NaN, center: NaN, anchors: new Map() })
        if (timed) clips.observe(node, { childList: true, subtree: true, attributes: true,
          attributeFilter: ['data-clips-deferred', 'data-working-entered-at', 'data-working-through', 'data-work-end', 'data-run-id', 'data-message-at', 'data-message-through', 'data-record-count', 'class'] })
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
