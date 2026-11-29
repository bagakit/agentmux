import type { CollaborationAgent, CollaborationArea } from './agent-collaboration'
import type { CollaborationLayoutBox } from './collaboration-layout-engine'
import { createCollaborationHierarchy } from './collaboration-hierarchy'
import { collaborationAgentNode, collaborationAreaNode, type CollaborationConnection } from './collaboration-presentation'
import { DEFAULT_FOCUS_MAP_PREFERENCES, type FocusMapPreferences } from '../../../shared/focus-map-preferences'

export const COLLABORATION_OVERVIEW_ZOOM = .45
export const COLLABORATION_READING_ZOOM = .7

export type CollaborationLocate = { token: object; neighborhood?: boolean; agentId?: string; areaIds?: readonly string[] }

/** A reading destination in the existing world, never a filter or a second spatial identity. */
export function collaborationCameraTarget(
  geometry: ReadonlyMap<string, CollaborationLayoutBox>, areas: readonly CollaborationArea[],
  agents: ReadonlyMap<string, CollaborationAgent>, viewport: { width: number; height: number },
  locate?: CollaborationLocate,
  preferences: FocusMapPreferences = DEFAULT_FOCUS_MAP_PREFERENCES,
  connections: readonly Pick<CollaborationConnection, 'source' | 'target'>[] = [],
) {
  const readable = Math.max(COLLABORATION_READING_ZOOM, preferences.levels.find(level => level.information === 'summary')?.to ?? preferences.levels.find(level => level.form !== 'point')?.to ?? COLLABORATION_READING_ZOOM)
  const occurrence = (area: CollaborationArea, id: string) => geometry.get(collaborationAgentNode(area.id, id))
  if (locate?.agentId) {
    for (const area of areas) {
      if (!area.members.includes(locate.agentId)) continue
      const box = occurrence(area, locate.agentId)
      if (box) {
        const x = box.x + box.width / 2, y = box.y + box.height / 2
        let zoom = Math.max(1, readable)
        // Only an implicit Focus entry frames peers. Explicit Locate always opens the readable card.
        if (locate.neighborhood) {
          let fit = zoom
          for (const edge of connections) {
            const peerId = edge.source === box.id ? edge.target : edge.target === box.id ? edge.source : undefined
            const peer = peerId && geometry.get(peerId)
            if (peer && peer.id !== box.id) {
              fit = Math.min(fit, (viewport.width / 2 - 16) / Math.max(x - peer.x, peer.x + peer.width - x),
                (viewport.height / 2 - 64) / Math.max(y - peer.y, peer.y + peer.height - y))
            }
          }
          // Stop on a fully drawn level, even when distant peers extend far beyond the viewport.
          const compact = preferences.levels.filter(level => level.form === 'compact' && level.to <= readable).at(-1)
          if (fit >= readable) zoom = fit
          else if (compact) zoom = compact.to
        }
        return { x, y, zoom, anchor: box.id }
      }
    }
    return null
  }
  // This census belongs to an explicit reading destination, never a camera frame.
  const hierarchy = createCollaborationHierarchy(areas)
  const members = (area: CollaborationArea) => hierarchy.members.get(area.id)!
  const requested = locate?.areaIds?.length ? new Set(locate.areaIds) : null
  const candidates = areas.filter(area => (!requested || requested.has(area.id)) && geometry.has(collaborationAreaNode(area.id)))
  // Only already-known tiers participate. Unknown activity is not evidence that an Agent is idle or closed.
  const activeCount = (area: CollaborationArea) => members(area).reduce((count, id) => count + Number(agents.get(id)?.tier === 'active'), 0)
  let area: CollaborationArea | undefined, bestActive = -1
  for (const candidate of candidates) {
    const active = activeCount(candidate)
    if (!area || active > bestActive || active === bestActive && members(candidate).length > members(area).length) {
      area = candidate; bestActive = active
    }
  }
  if (!area) return null
  const box = geometry.get(collaborationAreaNode(area.id))!
  const zoom = Math.min(.95, (viewport.width - 96) / box.width, (viewport.height - 112) / box.height)
  if (zoom >= readable || !members(area).length || box.folded) {
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, zoom: Math.max(COLLABORATION_READING_ZOOM, zoom) }
  }
  // A large region's geometric center may be empty. Center a real readable occurrence instead.
  // Resolve an existing occurrence in this subtree; inherited membership does
  // not create a synthetic Agent occurrence on its parent or another Host.
  const subtreeId = area.id
  const descendants = areas.filter(owner => owner.id === subtreeId || hierarchy.ancestors.get(owner.id)!.includes(subtreeId))
  const occurrences = descendants.flatMap(owner => owner.members.flatMap(id => {
    const box = occurrence(owner, id)
    return box ? [{ id, box }] : []
  }))
  const foldedSummary = descendants.map(owner => geometry.get(collaborationAreaNode(owner.id))).find(b => b?.folded)
  // Prefer active first; among equals, prefer the occurrence closest to the area's centroid
  // so the camera lands near the main cluster rather than the first node in layout order.
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2
  const dist = (b: CollaborationLayoutBox) => (b.x + b.width / 2 - cx) ** 2 + (b.y + b.height / 2 - cy) ** 2
  let nearest: typeof occurrences[number] | undefined
  for (const candidate of occurrences) {
    const active = agents.get(candidate.id)?.tier === 'active', previousActive = nearest && agents.get(nearest.id)?.tier === 'active'
    if (!nearest || active && !previousActive || active === previousActive && dist(candidate.box) < dist(nearest.box)) nearest = candidate
  }
  const anchor = nearest?.box ?? foldedSummary
  return anchor ? { x: anchor.x + anchor.width / 2, y: anchor.y + anchor.height / 2, zoom: Math.max(.85, readable), anchor: anchor.id } : null
}
