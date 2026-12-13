import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { FocusRelations } from './FocusCardRelations'
import { FocusConnectionDrawing, hasReturnArrow, type Connection, type FocusCardConnection } from './FocusConnectionDrawing'
import { relationPathData, relationTerminal, type RelationSegment } from '../lib/relation-curve'
import { FOCUS_RELATION_ARROW_LENGTH } from '../lib/focus-card-link-path'

/** Connections describe the agents, not an inferred time. Keep both ends
 * inside the name column and use two separate channels for the same pair. */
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

function TrackLinks({ edges }: { edges: readonly FocusCardConnection[] }) {
  const svg = useRef<SVGSVGElement>(null)
  const [paths, setPaths] = useState<readonly Connection[]>([])
  useLayoutEffect(() => {
    const layer = svg.current, tracks = layer?.parentElement
    if (!tracks || !layer) return
    const keys = new Set(edges.flatMap(edge => [edge.from, edge.to]))
    const measure = () => {
      const rows = new Map<string, number | null>()
      const top = layer.getBoundingClientRect().top
      for (const track of tracks.querySelectorAll<HTMLElement>('[data-focus-timeline-key]')) {
        const key = track.dataset.focusTimelineKey!
        if (!keys.has(key) || track.closest('[hidden], [data-collapsed=true]')) continue
        const box = track.getBoundingClientRect()
        if (!box.height || !box.width) continue
        rows.set(key, rows.has(key) ? null : box.top - top + box.height / 2)
      }
      setPaths(edges.flatMap(edge => {
        const from = rows.get(edge.from), to = rows.get(edge.to)
        return from == null || to == null || from === to ? [] : [route(edge, from, to)]
      }))
    }
    // The overlay scrolls with the rows. Zoom, scrubbing and media loads
    // never change its coordinates, so only react to structural edits.
    measure()
    const observer = new MutationObserver(records => {
      if (records.some(record => (record.target as Element).matches('.recent-focus__tracks, .recent-focus__project, .recent-focus__project-tracks, .recent-focus__track'))) measure()
    })
    observer.observe(tracks, { attributes: true, attributeFilter: ['hidden', 'data-collapsed', 'data-focus-timeline-key'], childList: true, subtree: true })
    const size = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    size?.observe(tracks)
    return () => { observer.disconnect(); size?.disconnect() }
  }, [edges])
  return <FocusConnectionDrawing timeline svg={svg} paths={paths} />
}

export function FocusTimelineConnections() {
  const scope = useContext(FocusRelations)
  const setTracks = scope?.setTracks
  useLayoutEffect(() => {
    setTracks?.(true)
    return () => setTracks?.(false)
  }, [setTracks])
  return scope && <>
    {scope.edges.length > 0 && <TrackLinks edges={scope.edges} />}
    {!scope.cards && scope.notice}
  </>
}
