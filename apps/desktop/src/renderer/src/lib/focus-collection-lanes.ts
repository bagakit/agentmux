import type { ProjectOverview } from './project-topic-navigation'
import type { SpaceIconChoice } from './space-object-appearance'
import type { ReactNode } from 'react'
import type { AgentMuxSpaceCatalog, TopicCategory } from '@agentmux/core/control'
import { isFolderWorkspaceZone } from '@agentmux/core/space-folder'
import { homeZoneId, type SpaceZoneBindings } from '../../../shared/space-addresses'
import type { FocusContext } from './focus-context'
import { confirmedFocusProjectKey, focusLaneProjectKey, focusProjectKey, includeFocusLaneOrder, type FocusProjectLane } from './focus-project-lanes'
import { focusContextIdentityKey } from './focus-context-identity'
import { focusCollectionPreferenceKey } from '../../../shared/focus-project-preferences'

export type FocusTopicHeading = { id: string; manualIcon?: SpaceIconChoice; name: string; summary: string | null; kind?: 'worktree'; members?: readonly FocusTopicHeading[]; content?: ReactNode; tagContent?: ReactNode; notice?: ReactNode }
export type FocusGroupTime = {
  lastActivityAt: number | null
  interactionAt?: number | undefined
  delivery?: import('./focus-project-order').FocusDelivery | null
}
type FocusProjectCategory = ProjectOverview & { folderProjectId?: string }
export type FocusScanMember = FocusProjectLane & { currentGroup?: FocusScanLane }
export type FocusScanLane = FocusProjectLane & {
  segments?: readonly FocusScanMember[]
  /** The project keeps its full clock when filters leave just one of its sections. */
  orderTime?: FocusGroupTime & { topics?: FocusGroupTime | undefined }
  /** The preference that put this combined project in the pinned section. */
  orderPinKey?: string
  /** Original worktree lanes, held by one stable project scan in either organization mode. */
  zones?: readonly FocusProjectLane[]
  zoneHeadings?: ReadonlyMap<string, FocusTopicHeading>
  zonePresentation?: import('../../../shared/focus-preferences').FocusTopicPresentation
  collection?: { categories: readonly FocusProjectCategory[]; topics: readonly FocusScanMember[]; confirmed: boolean; pending?: boolean }
}
export const focusTopicContextKey = focusContextIdentityKey

export function focusScanMembers(lane: FocusScanLane): readonly FocusScanMember[] {
  return lane.collection?.topics ?? lane.segments ?? [lane]
}

/** The same confirmed ordinary project owns its frame and any attached history. */
export function focusScanProjectKey(lane: FocusScanLane): string | undefined {
  return lane.collection ? undefined : confirmedFocusProjectKey(lane)
}

/** The heading owns its original Project scope even when search hides every directory card. */
export function focusScanProjectSpaceIds(lane: FocusScanLane): readonly string[] {
  if (!lane.collection) return lane.projectSpaceId && focusScanProjectKey(lane) ? [lane.projectSpaceId] : []
  const { confirmed, categories } = lane.collection
  return confirmed && categories.every(category => category.hostId === lane.hostId)
    ? categories.map(category => category.spaceId) : []
}

/** Only confirmed original container identities can own a saved personal preference. */
export function focusScanPreferenceKey(lane: FocusScanLane): string | undefined {
  if (!lane.collection) return focusScanProjectKey(lane)
  const ids = focusScanProjectSpaceIds(lane)
  return ids.length ? focusCollectionPreferenceKey(lane.hostId, ids) : undefined
}

export const focusScanOrderKey = (lane: FocusScanLane) => focusScanPreferenceKey(lane) ?? lane.id

export type FocusProjectContent = { bindings: SpaceZoneBindings; categories: readonly TopicCategory[] }

/** Disposable lookup built from the same immutable spatial facts as the catalog. */
export function createFocusCollectionIndex(catalog: AgentMuxSpaceCatalog,
  content: FocusProjectContent) {
  const zones = new Map(catalog.zones.map(zone => [zone.zoneId, zone]))
  const spaces = new Map(catalog.spaces.map(space => [space.spaceId, space]))
  const categories = new Map<string, FocusProjectCategory>(content.categories.map(category => [JSON.stringify([category.hostId, category.spaceId]), category]))
  // Folder projects can own managed Topics without a separate category file.
  for (const space of spaces.values()) {
    if (space.kind !== 'folder' || !space.projectId || !space.directoryPath || space.topicId !== undefined) continue
    const key = JSON.stringify([space.hostId, space.spaceId])
    if (!categories.has(key)) categories.set(key, { hostId: space.hostId, spaceId: space.spaceId,
      directoryPath: space.directoryPath, title: space.name })
  }
  const originalZones = new Map<string, string[]>()
  for (const [zoneId, binding] of Object.entries(content.bindings)) {
    const zone = zones.get(zoneId)
    if (!binding.topicId || binding.contentKind === 'mote' || !zone?.hostId || zone.workspaceId !== binding.workspaceId || zoneId !== homeZoneId(binding.spaceId)) continue
    const key = JSON.stringify([zone.hostId, binding.workspaceId, binding.topicId])
    const values = originalZones.get(key) ?? []; values.push(zoneId); originalZones.set(key, values)
  }
  const categoryBindings = new Map<string, string[]>()
  const directories = new Map<string, string | null>()
  for (const binding of catalog.bindings) {
    const space = spaces.get(binding.spaceId)
    const zone = zones.get(binding.zoneId)
    if (space?.kind === 'folder' && space.projectId && zone?.kind === 'directory' && !zone.issue &&
        space.directoryPath === zone.directoryPath && isFolderWorkspaceZone(space, zone)) {
      const key = focusProjectKey(space.hostId, space.spaceId)
      const previous = directories.get(key)
      directories.set(key, previous === undefined || previous === zone.workspaceId ? zone.workspaceId : null)
    }
    if (content.bindings[binding.zoneId]?.relations?.[binding.spaceId] !== true) continue
    if (space && space.kind !== 'container' && space.kind !== 'folder') continue
    const values = categoryBindings.get(binding.zoneId) ?? []; values.push(binding.spaceId); categoryBindings.set(binding.zoneId, values)
  }
  for (const [key, category] of categories) {
    const space = spaces.get(category.spaceId)
    if (space?.kind !== 'folder' || !space.projectId || space.hostId !== category.hostId) continue
    // With only worktrees registered the Folder's Space ID is also the project ID.
    const folderProjectId = directories.has(key) ? directories.get(key) : space.spaceId
    if (folderProjectId) categories.set(key, { ...category, folderProjectId })
  }
  return { spaces, zones, categories, originalZones, categoryBindings }
}

/** Join only original Topic home Zones. Display Tabs, Survey and title strings do not grant membership. */
export function deriveFocusCollectionLanes(lanes: readonly FocusProjectLane[], catalog: AgentMuxSpaceCatalog,
  content: FocusProjectContent): FocusScanLane[] {
  return projectFocusCollectionLanes(lanes, createFocusCollectionIndex(catalog, content))
}

/** A Tab and an Agent card use the same original Home and complete project membership. */
export function focusTopicMembership(index: ReturnType<typeof createFocusCollectionIndex>, hostId: string,
  workspaceId: string, topicId: string, locationUnconfirmed = false) {
  const { spaces, categories, originalZones, categoryBindings } = index
  const source = originalZones.get(JSON.stringify([hostId, workspaceId, topicId])) ?? []
  const ids = source.length === 1 ? [...new Set(categoryBindings.get(source[0]!) ?? [])].sort() : []
  const members = ids.flatMap(id => {
    const category = categories.get(JSON.stringify([hostId, id]))
    return category && spaces.get(id)?.hostId === hostId ? [category] : []
  })
  const confirmed = !locationUnconfirmed && source.length === 1 && ids.length > 0 && members.length === ids.length
  const key = JSON.stringify(['focus-collection', hostId, confirmed ? ids : 'unknown'])
  const name = confirmed ? members.length === 1 ? members[0]!.title : `Multiple projects · ${members.map(member => member.title).join(' / ')}` : 'Project not confirmed'
  return { key, name, hostId, members, confirmed, spaceIds: confirmed ? ids : [] }
}

export function focusCollectionMembers(group: FocusScanLane, members: readonly FocusScanMember[]): FocusScanLane {
  const { orderPriority: _priority, openingActivityAt: _opening, collection, ...scope } = group
  const result: FocusScanLane = { ...scope, activeAgentRefs: [], contextRefs: [], lastActivityAt: null }
  const active = new Set<string>(), contexts = new Set<string>()
  for (const topic of members) {
    includeFocusLaneOrder(result, topic)
    for (const ref of topic.activeAgentRefs) {
      const key = focusTopicContextKey(ref.hostId, ref.id)
      if (!active.has(key)) { active.add(key); result.activeAgentRefs.push(ref) }
    }
    for (const ref of topic.contextRefs) {
      const key = focusTopicContextKey(ref.hostId, ref.id)
      if (!contexts.has(key)) { contexts.add(key); result.contextRefs.push(ref) }
    }
  }
  if (collection) result.collection = { ...collection, topics: members, pending: members.some(topic => !!topic.currentGroup) }
  else result.segments = members
  return result
}

export function projectFocusCollectionLanes(lanes: readonly FocusProjectLane[], index: ReturnType<typeof createFocusCollectionIndex>): FocusScanLane[] {
  const { spaces } = index
  const result: FocusScanLane[] = []
  const collections = new Map<string, { lane: FocusScanLane; topics: FocusProjectLane[]; issues: Set<string> }>()
  for (const lane of lanes) {
    if (lane.objectKind !== 'topic' || !lane.topicId) { result.push(lane); continue }
    const { key, name, members, confirmed } = focusTopicMembership(index, lane.hostId, lane.workspaceId, lane.topicId, lane.locationUnconfirmed)
    let entry = collections.get(key)
    if (!entry) {
      const topics: FocusProjectLane[] = []
      const group: FocusScanLane = { id: key, workspaceId: '', projectId: '', projectWorkspaceId: null, name, labels: [name], path: '', hostId: lane.hostId,
        topicId: null, recovery: null, summary: null, activeAgentRefs: [], contextRefs: [], lastActivityAt: null,
        collection: { categories: members, topics, confirmed } }
      entry = { lane: group, topics, issues: new Set() }
      collections.set(key, entry); result.push(group)
    }
    for (const category of members) {
      for (const issue of [category.readError, spaces.get(category.spaceId)?.issue]) if (issue) entry.issues.add(`${category.title || category.spaceId}: ${issue}`)
    }
    entry.lane.summary = entry.issues.size ? [...entry.issues].join('\n') : null
    entry.topics.push(lane)
  }
  return result.map(lane => lane.collection ? focusCollectionMembers(lane, lane.collection.topics) : lane)
}

/** Associate a Space with the worktree project only if all original lanes agree. */
function projectLanesBySpace(lanes: readonly FocusScanLane[]) {
  const bySpace = new Map<string, FocusScanLane | null>()
  for (const lane of lanes) {
    if (!lane.projectSpaceId || !focusScanProjectKey(lane)) continue
    const space = focusProjectKey(lane.hostId, lane.projectSpaceId)
    const prior = bySpace.get(space)
    bySpace.set(space, prior === undefined || prior?.projectId === lane.projectId ? lane : null)
  }
  return bySpace
}

/** The menu, its counts and the visible cards use the same membership. A shared
 * Topic matches either project but keeps one card in its own original group. */
export function focusScanProjectFilters(lanes: readonly FocusScanLane[]) {
  const options = new Map<string, { id: string; name: string; hostId: string }>()
  const byLane = new Map<string, readonly string[]>()
  const byGroup = new Map<FocusScanLane, string[]>()
  function keysFor(lane: FocusScanLane) {
    const known = byGroup.get(lane)
    if (known) return known
    const projects = lane.collection?.confirmed ? lane.collection.categories.map(project => ({
      id: focusProjectKey(project.hostId, project.folderProjectId ?? project.spaceId),
      name: project.title, hostId: project.hostId
    })) : [{ id: lane.collection ? lane.id : focusLaneProjectKey(lane), name: lane.labels[0]!, hostId: lane.hostId }]
    for (const project of projects) options.set(project.id, project)
    const keys = projects.map(project => project.id)
    byGroup.set(lane, keys)
    return keys
  }
  for (const lane of lanes) {
    for (const member of focusScanMembers(lane)) byLane.set(member.id, keysFor(member.currentGroup ?? lane))
  }
  return { options, byLane }
}

type FocusFrame = { key: string; project: boolean; lanes: FocusScanLane[]; topics?: FocusFrame; folderKey?: string }

/** A project can have both checkouts and managed Topics. Only the exact original
 * Space on the same Host joins them. Keep each section's own task and pin scope. */
export function focusProjectFrames(lanes: readonly FocusScanLane[]): FocusFrame[] {
  const frames: FocusFrame[] = []
  const projects = new Map<string, FocusFrame>()
  const bySpace = projectLanesBySpace(lanes)
  for (const lane of lanes) {
    const key = focusScanProjectKey(lane)
    let frame = key === undefined ? undefined : projects.get(key)
    if (!frame) {
      frame = { key: key ?? lane.id, project: key !== undefined, lanes: [] }
      frames.push(frame)
      if (key !== undefined) projects.set(key, frame)
    }
    frame.lanes.push(lane)
  }
  // The first ranked section sets the combined position, including an existing topic pin.
  const parents = new Map<FocusFrame, FocusFrame>()
  for (const frame of frames) {
    const topics = frame.lanes[0]!.collection
    if (!topics?.confirmed || topics.categories.length !== 1) continue
    const project = topics.categories[0]!
    const original = bySpace.get(focusProjectKey(project.hostId, project.spaceId))
    const parent = original && projects.get(focusLaneProjectKey(original))
    if (!parent) {
      if (project.folderProjectId) {
        const folder = focusProjectKey(project.hostId, project.folderProjectId)
        if (!projects.has(folder)) frame.folderKey = folder
      }
      continue
    }
    parent.topics = frame
    parents.set(frame, parent)
  }
  return parents.size ? [...new Set(frames.map(frame => parents.get(frame) ?? frame))] : frames
}

export function focusCollectionTopicCount(lane: FocusScanLane): number {
  return new Set(lane.collection?.topics.map(topic => JSON.stringify([topic.hostId, topic.workspaceId, topic.topicId])) ?? []).size
}

/** Filter the visible cohort without recomputing its original scope, rank or activity. */
export function filterFocusScanLanes(lanes: readonly FocusScanLane[], matches: (lane: FocusProjectLane) => boolean,
  references: ReadonlySet<string>): FocusScanLane[] {
  const trim = (lane: FocusScanMember): FocusScanMember[] => {
    if (!matches(lane)) return []
    const contextRefs = lane.contextRefs.filter(ref => references.has(focusTopicContextKey(ref.hostId, ref.id)))
    if (contextRefs.length === 0) return []
    return [{ ...lane, contextRefs, activeAgentRefs: lane.activeAgentRefs.filter(ref => references.has(focusTopicContextKey(ref.hostId, ref.id))) }]
  }
  return lanes.flatMap(lane => {
    if (!lane.collection && !lane.segments) return trim(lane)
    const members = focusScanMembers(lane).flatMap(trim)
    if (members.length === 0) return []
    const shown = new Set(members.flatMap(member => member.contextRefs.map(ref => focusTopicContextKey(ref.hostId, ref.id))))
    return [{ ...lane, ...(lane.collection ? { collection: { ...lane.collection, topics: members } } : { segments: members }),
      contextRefs: lane.contextRefs.filter(ref => shown.has(focusTopicContextKey(ref.hostId, ref.id))),
      activeAgentRefs: lane.activeAgentRefs.filter(ref => shown.has(focusTopicContextKey(ref.hostId, ref.id))) }]
  })
}

/** Original Context references and Topic titles; no reader, navigation choice or duplicated Session. */
export function focusCollectionTopics(lane: FocusScanLane, icons?: Readonly<Record<string, SpaceIconChoice>>,
  previous?: ReadonlyMap<string, FocusTopicHeading>): ReadonlyMap<string, FocusTopicHeading> {
  const result = new Map<string, FocusTopicHeading>()
  const memberships = new Map<string, FocusTopicHeading[]>()
  for (const topic of lane.zones ?? lane.collection?.topics ?? []) {
    if (lane.zones?.length === 1 && topic.labels.length === 1) continue
    const view = lane.zoneHeadings?.get(topic.id)
    const manualIcon = topic.objectIconKey && icons?.[topic.objectIconKey]
    const heading: FocusTopicHeading = view ?? { id: lane.zones ? topic.id : JSON.stringify([topic.hostId, topic.workspaceId, topic.topicId]),
      name: lane.zones ? topic.labels.slice(1).join(' / ') || 'Root' : topic.labels.at(-1) ?? topic.name,
      ...(manualIcon ? { manualIcon } : {}),
      summary: topic.summary, ...(lane.zones ? { kind: 'worktree' as const } : {}) }
    for (const ref of topic.contextRefs) {
      const key = focusTopicContextKey(ref.hostId, ref.id), held = memberships.get(key) ?? []
      if (!held.some(item => item.id === heading.id)) held.push(heading)
      memberships.set(key, held)
    }
  }
  for (const [key, held] of memberships) {
    if (held.length === 1) {
      result.set(key, held[0]!)
      continue
    }
    const prior = previous?.get(key)
    if (prior?.members?.length === held.length && held.every((heading, index) => heading === prior.members![index])) {
      result.set(key, prior)
      continue
    }
    result.set(key, {
      members: held, id: JSON.stringify(held.map(item => item.id)), name: held.map(item => item.name).join(' / '),
      summary: held.map(item => item.summary).filter(Boolean).join('\n') || null,
      ...(lane.zones ? { kind: 'worktree' as const, content: held.map(item => item.content), tagContent: held.map(item => item.tagContent),
        ...(held.some(item => item.notice !== undefined) ? { notice: held.map(item => item.notice) } : {}) } : {})
    })
  }
  return result
}

/** Explicit section presentation groups a state while retaining the incoming card order within each section. */
export function focusTopicSections(contexts: readonly FocusContext[], topics: ReadonlyMap<string, FocusTopicHeading>) {
  const grouped = new Map<string, FocusContext[]>()
  for (const context of contexts) {
    const key = topics.get(focusTopicContextKey(context.hostId, context.id))?.id ?? JSON.stringify(['context', context.hostId, context.id])
    const group = grouped.get(key) ?? []; group.push(context); grouped.set(key, group)
  }
  const sections = new Map<string, FocusTopicHeading>()
  for (const group of grouped.values()) {
    const first = group[0]!, key = focusTopicContextKey(first.hostId, first.id), topic = topics.get(key)
    if (topic) sections.set(key, topic)
  }
  return { contexts: [...grouped.values()].flat(), sections }
}
