import type { AgentMuxSpaceCatalog } from '@agentmux/core'
import type { FocusProjectLane } from './focus-project-lanes'
import type { SpaceZoneBindings } from '../../../shared/space-addresses'
import type { TopicCategory } from '@agentmux/core/control'
import { isScratchWorkspaceId } from '../../../shared/contracts'
import { focusContextIdentityKey, type FocusContextIdentity } from './focus-context-identity'

export const FOCUS_SOURCE_TYPES = ['project', 'topic', 'mote', 'survey', 'unknown'] as const
export type FocusSourceType = typeof FOCUS_SOURCE_TYPES[number]

export type FocusLaneOrigin = {
  kind: 'project' | 'topic' | 'mote' | 'survey' | 'mixed' | 'unknown'
  label: string
  locations: readonly string[]
  addresses: readonly string[]
  /** Per-Context source membership; display kind remains a single heading treatment. */
  contextTypes?: ReadonlyMap<string, readonly FocusSourceType[]>
}

/** A disposable join of original spatial facts, never a content/identity registry.
 * Survey references are display membership and can coexist with Topic/Mote. */
export function focusLaneOrigins(lanes: readonly FocusProjectLane[], catalog: AgentMuxSpaceCatalog,
  survey: readonly { zoneId: string; name: string }[], content: { bindings: SpaceZoneBindings; categories: readonly TopicCategory[] }, identities?: ReadonlyMap<string, FocusContextIdentity>): ReadonlyMap<string, FocusLaneOrigin> {
  const zonesBySession = new Map<string, Set<string>>()
  for (const [key, identity] of identities ?? []) zonesBySession.set(key,
    new Set(identity.locations.occurrences.flatMap(occurrence => occurrence.source.zoneId ? [occurrence.source.zoneId] : [])))
  const spaces = new Map(catalog.spaces.map(space => [space.spaceId, space]))
  const bound = new Map<string, typeof catalog.spaces>()
  const objectZones = new Map<string, Set<string>>()
  let categoryIds: Set<string> | undefined
  const zoneFacts = new Map(catalog.zones.map(zone => [zone.zoneId, zone]))
  const contentZones = new Map<string, Set<string>>()
  for (const [zoneId, binding] of Object.entries(content.bindings)) {
    const zone = zoneFacts.get(zoneId)
    if (!binding.topicId || !zone?.hostId) continue
    const key = JSON.stringify([zone.hostId, binding.workspaceId, binding.topicId]), zones = contentZones.get(key) ?? new Set<string>()
    zones.add(zoneId); contentZones.set(key, zones)
  }
  for (const binding of catalog.bindings) {
    const space = spaces.get(binding.spaceId)
    if (space) {
      bound.set(binding.zoneId, [...(bound.get(binding.zoneId) ?? []), space])
      if ((space.kind === 'topic' || space.kind === 'mote') && space.topicId) {
        const key = JSON.stringify([space.hostId, space.topicId]), zones = objectZones.get(key) ?? new Set<string>()
        zones.add(binding.zoneId); objectZones.set(key, zones)
      }
    }
  }
  const explorations = new Map(survey.map(item => [item.zoneId, item.name]))
  return new Map(lanes.map(lane => {
    const zones = new Set(lane.contextRefs.flatMap(ref => [...(zonesBySession.get(focusContextIdentityKey(ref.hostId, ref.id)) ?? [])]))
    // Topic content identity remains usable when its Session has no open view.
    const contentObjectZones = new Set<string>()
    if (lane.topicId) for (const zone of objectZones.get(JSON.stringify([lane.hostId, lane.topicId])) ?? []) contentObjectZones.add(zone)
    if (lane.topicId) for (const zone of contentZones.get(JSON.stringify([lane.hostId, lane.workspaceId, lane.topicId])) ?? []) contentObjectZones.add(zone)
    for (const zone of contentObjectZones) zones.add(zone)
    const contextTypes = new Map<string, readonly FocusSourceType[]>()
    for (const ref of lane.contextRefs) {
      const key = focusContextIdentityKey(ref.hostId, ref.id)
      const memberZones = new Set(zonesBySession.get(key) ?? [])
      // A content object's exact Zone belongs to its Contexts even without an open
      // view. Ordinary Project lane members never borrow another Session's Zones.
      for (const zone of contentObjectZones) memberZones.add(zone)
      const projectKnown = !lane.topicId && (Boolean(lane.projectWorkspaceId && !isScratchWorkspaceId(lane.projectWorkspaceId))
        || [...memberZones].some(zone => (bound.get(zone) ?? []).some(space => space.hostId === lane.hostId && space.kind === 'folder' && space.projectId !== null)))
      const primary: FocusSourceType = lane.topicId
        ? lane.objectKind === 'topic' || lane.objectKind === 'mote' ? lane.objectKind : 'unknown'
        : projectKnown ? 'project' : 'unknown'
      const types: FocusSourceType[] = [primary]
      // Survey is an additional display relationship, including for an unknown
      // content classification; it cannot establish or erase that classification.
      if ([...memberZones].some(zone => explorations.has(zone))) types.push('survey')
      contextTypes.set(key, types)
    }
    const locations = new Map<string, string>()
    for (const zone of zones) for (const space of bound.get(zone) ?? []) {
      if (space.hostId !== zoneFacts.get(zone)?.hostId) continue
      if ((lane.objectKind === 'mote' && space.kind === 'folder') ||
        (categoryIds ??= new Set(content.categories.map(category => category.spaceId))).has(space.spaceId)) {
        locations.set(space.spaceId, space.name)
      }
    }
    const surveyed = [...zones].filter(zone => explorations.has(zone))
    for (const zone of surveyed) locations.set(zone, lane.objectKind ? `Survey · ${explorations.get(zone)!}` : explorations.get(zone)!)
    const allSurvey = lane.contextRefs.length > 0 && lane.contextRefs.every(ref => {
      const memberZones = zonesBySession.get(focusContextIdentityKey(ref.hostId, ref.id))
      return memberZones !== undefined && memberZones.size > 0 && [...memberZones].every(zone => explorations.has(zone))
    })
    const kind = lane.objectKind === 'topic' || lane.objectKind === 'mote' ? lane.objectKind
      : lane.topicId ? 'unknown' : allSurvey ? 'survey' : surveyed.length ? 'mixed' : 'project'
    const label = kind === 'topic' ? 'Topic' : kind === 'mote' ? 'Mote' : kind === 'survey' ? 'Survey' : kind === 'mixed' ? 'Project · Survey' : kind === 'unknown' ? 'Source unknown' : 'Project'
    return [lane.id, { kind, label, locations: locations.size ? [...locations.values()] : kind === 'topic' ? ['Location unknown'] : [],
      addresses: [...locations].map(([id, name]) => `${name} · ${id}`), contextTypes }]
  }))
}
