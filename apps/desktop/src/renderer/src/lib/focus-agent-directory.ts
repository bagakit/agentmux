import { agentTaskStateTime, projectAgentTimelineTimes } from '@agentmux/core/agent-time'
import type { AgentMuxFocusAgent } from '@agentmux/core/focus-control'
import { formatHostAddress, formatSessionAddress } from '@agentmux/core/sharing'
import type { AgentProviderId } from '@agentmux/core'
import type { AppState } from '../store'
import { createConversationSpeakerMetadataReader } from './conversation-sender-details'
import { savedFocusAgentPinKeys } from './focus-agent-pins'
import { focusTimelineReadingFacts } from './focus-context'
import { focusAgentDirectorySources, type DirectorySource } from './focus-agent-directory-sources'
import { boundedFocusAgentRecap, focusSourceKey } from './focus-source-model'
import { originalSessionNameMetadata } from './session-name-metadata'
import { uniqueSessionPresentation } from './session-presentation'
import { savedMeshDevices } from './saved-mesh-devices'

type Metadata = NonNullable<ReturnType<ReturnType<typeof createConversationSpeakerMetadataReader>>>
export type FocusAgentDirectoryEntry = AgentMuxFocusAgent & {
  providerId: AgentProviderId | undefined; project: Metadata['project']; mote: Metadata['mote']; searchText: string
}

const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0

type Agent = Extract<AppState['sessions'][number], { kind: 'agent' }>
type Row = { identity: readonly unknown[]; metadata: Metadata | undefined; entry: FocusAgentDirectoryEntry }
const order = (a: FocusAgentDirectoryEntry, b: FocusAgentDirectoryEntry) => a.priority - b.priority ||
  (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0) || compare(a.name, b.name) || compare(a.hostId, b.hostId) || compare(a.agentSessionId, b.agentSessionId)

function sourceRow(source: DirectorySource, readings: AppState['focusSourceDirectoryReadings'], old: Row | undefined,
  { pinned, reference, hostLabel }: Pick<FocusAgentDirectoryEntry, 'pinned' | 'reference' | 'hostLabel'>): Row {
  const { locations, ...agent } = source
  let recap: string | null = null
  // Keep the original occurrence order for text and the latest activity across the exact Runtime/SID.
  for (const { space, key } of locations) {
    const reading = readings.get(space)?.get(key)
    if (reading) {
      agent.name = reading.name
      recap = reading.recap
      agent.lastActivityAt = Math.max(agent.lastActivityAt ?? 0, reading.lastActivityAt ?? 0) || null
    }
  }
  const identity = [agent.name, agent.providerId, agent.projectName, agent.workspacePath, recap, agent.lastActivityAt,
    pinned, reference, hostLabel]
  if (old && same(identity, old.identity)) return old
  const entry: FocusAgentDirectoryEntry = { ...agent, recap, hostLabel, pinned, priority: pinned ? 0 : 1,
    reference, project: undefined, mote: undefined,
    searchText: [agent.name, agent.agentSessionId, agent.runtimeId, hostLabel, agent.projectName, agent.workspacePath, agent.providerId].join(' ') }
  return { identity, metadata: undefined, entry }
}

/** The caller subscribes only while reading. Each timeline provides its own previously loaded text and activity. */
export function createFocusAgentDirectorySelector() {
  let previous: readonly unknown[] = [], entries: FocusAgentDirectoryEntry[] = []
  let rows = new Map<string, Row>()
  let sourceDeps: readonly unknown[] = [], sources: ReturnType<typeof focusAgentDirectorySources>
  let previousReadings: AppState['focusSourceDirectoryReadings'] | undefined
  let previousNames: AppState['sessionNameMetadata'] | undefined
  const times = new WeakMap<AppState['timelines'][string], { stamp: readonly unknown[]; at: number | null }>()
  return (state: AppState): readonly FocusAgentDirectoryEntry[] => {
    const sourceInputs = [state.mountedSpaceInputs, state.mountedSpaceObservations, state.mountedSpaceSessions, state.agentFocus.execution.history,
      state.config?.hosts, state.config?.workspaces, state.hostTransports]
    const sameSources = same(sourceDeps, sourceInputs)
    if (!sameSources) {
      sources = focusAgentDirectorySources(state)
      sourceDeps = sourceInputs
    }
    const deps = [sources, state.sessions, state.timelines, state.agentNames, state.pinnedItems, state.config?.hosts, state.config?.workspaces,
      state.scratchTopicSnapshots, state.spaceZoneBindings, state.spaceObjectIcons, state.hostTransports, state.meshDeviceLinks]
    const names = state.sessionNameMetadata, heldNames = previousNames
    const readings = state.focusSourceDirectoryReadings, heldReadings = previousReadings
    previousNames = names
    previousReadings = readings
    if (heldReadings && same(deps, previous) && (names === heldNames || !state.sessions.some(agent => agent.kind === 'agent' &&
      originalSessionNameMetadata(names, agent.control)?.promptTitle !== originalSessionNameMetadata(heldNames, agent.control)?.promptTitle))) {
      if (readings === heldReadings) return entries
      const replacements = new Map<FocusAgentDirectoryEntry, FocusAgentDirectoryEntry>()
      let reorder = false
      for (const source of sources.changedSources(heldReadings, readings)) {
        const key = JSON.stringify([source.hostId, source.agentSessionId]), old = rows.get(key)
        if (!old) continue // A local presentation already represents this Runtime and SID.
        const row = sourceRow(source, readings, old, old.entry)
        if (row === old) continue
        rows.set(key, row)
        replacements.set(old.entry, row.entry)
        if (order(old.entry, row.entry) !== 0) reorder = true
      }
      if (replacements.size) entries = entries.map(entry => replacements.get(entry) ?? entry)
      if (reorder) entries.sort(order)
      return entries
    }
    const pinned = savedFocusAgentPinKeys(state.pinnedItems)
    const subjects = new Map<string, Agent>(), hosts = new Map<string, Set<string>>()
    const represented = new Set<string>()
    const timelines: AppState['timelines'] = {}
    for (const agent of state.sessions) {
      if (agent.kind !== 'agent') continue
      const { hostId, agentSessionId } = agent.control
      const key = JSON.stringify([hostId, agentSessionId])
      const runtimeId = sources.runtimeByHost.get(hostId)
      if (runtimeId) represented.add(focusSourceKey(runtimeId, agentSessionId))
      const prior = subjects.get(key)
      if (!prior || compare(agent.id, prior.id) < 0) subjects.set(key, agent)
      const owners = hosts.get(agentSessionId) ?? new Set()
      owners.add(hostId); hosts.set(agentSessionId, owners)
      const timeline = state.timelines[agent.id]
      if (timeline?.agentSessionId === agentSessionId && (!timeline.sourceHostId || timeline.sourceHostId === hostId) &&
        uniqueSessionPresentation(state.sessions, agent.id)) timelines[agent.id] = timeline
    }
    const sourceOnly = [...sources.members].filter(([identity]) => !represented.has(identity))
    for (const [, source] of sourceOnly) {
      const owners = hosts.get(source.agentSessionId) ?? new Set()
      owners.add(source.hostId)
      hosts.set(source.agentSessionId, owners)
    }
    let readMetadata: ReturnType<typeof createConversationSpeakerMetadataReader> | undefined
    let aliases: Map<string, Set<string>> | undefined
    const publishedAlias = (runtimeId: string | null) => {
      if (!runtimeId) return
      if (!aliases) {
        aliases = new Map()
        for (const device of savedMeshDevices(state.meshDeviceLinks.saved, state.meshDeviceLinks.bindings)) {
          if (!device.runtimeId || !device.alias) continue
          const known = aliases.get(device.runtimeId) ?? new Set()
          known.add(device.alias)
          aliases.set(device.runtimeId, known)
        }
      }
      const known = aliases.get(runtimeId)
      return known?.size === 1 ? [...known][0] : undefined
    }
    const qualifiedReference = (runtimeId: string | null, agentSessionId: string) => {
      const alias = publishedAlias(runtimeId)
      if (alias && runtimeId) {
        try { return formatHostAddress({ alias, runtimeId, resource: { kind: 'agent', agentSessionId } }) }
        catch { /* A saved publication with an invalid alias cannot qualify this subject. */ }
      }
      return null
    }
    const labels = new Map(state.config?.hosts.map(host => [host.id, host.label]))
    const next = new Map<string, Row>()
    let changed = subjects.size + sourceOnly.length !== rows.size, orderChanged = changed
    const now = Date.now()
    for (const [key, agent] of subjects) {
      const { hostId, agentSessionId } = agent.control, old = rows.get(key), timeline = timelines[agent.id]
      const reading = timeline ? focusTimelineReadingFacts(timeline) : undefined
      const unique = Boolean(uniqueSessionPresentation(state.sessions, agent.id))
      const promptTitle = originalSessionNameMetadata(names, agent.control)?.promptTitle
      const identity = [state.config?.workspaces, state.scratchTopicSnapshots, state.spaceObjectIcons, state.spaceZoneBindings,
        unique, agent.id, agent.hostId, agent.workspacePath, agent.providerId, agent.label, state.agentNames[agent.id], promptTitle,
        state.agentNames[agent.id] || promptTitle ? null : reading?.firstPrompt]
      let metadata = old?.metadata
      if (!old || !same(identity, old.identity)) {
        readMetadata ??= createConversationSpeakerMetadataReader({ ...state, timelines, workspaces: state.config?.workspaces ?? [] })
        metadata = unique ? readMetadata(agent.id, promptTitle) : undefined
      }
      const name = metadata?.mote?.name ?? metadata?.label ?? promptTitle ?? agent.label
      const hostLabel = labels.get(hostId) ?? hostId, projectName = metadata?.project?.name ?? agent.workspacePath
      const runtimeId = sources.runtimeByHost.get(hostId) ?? null
      const isPinned = pinned.has(JSON.stringify(['host', hostId, agentSessionId])) ||
        !!runtimeId && pinned.has(JSON.stringify(['runtime', runtimeId, agentSessionId]))
      const reference = hosts.get(agentSessionId)?.size === 1 ? formatSessionAddress(agentSessionId) : qualifiedReference(runtimeId, agentSessionId)
      const raw = reading?.recap?.displayText ?? reading?.recap?.text
      const recap = boundedFocusAgentRecap(raw)
      let timelineAt: number | null = null
      if (timeline) {
        const stamp = [hostId, agentSessionId, timeline.items, timeline.revision, timeline.stream]
        let held = times.get(timeline)
        if (!held || !same(held.stamp, stamp)) {
          held = { stamp, at: projectAgentTimelineTimes(agent.control, timeline, undefined, now).lastActivityAt }
          times.set(timeline, held)
        }
        timelineAt = held.at
      }
      const lastActivityAt = Math.max(timelineAt ?? 0, agentTaskStateTime(agent.semanticStatus, now) ?? 0) || null
      if (old && same(identity, old.identity) && old.metadata === metadata && old.entry.hostLabel === hostLabel && old.entry.runtimeId === runtimeId &&
        old.entry.reference === reference && old.entry.pinned === isPinned && old.entry.lastActivityAt === lastActivityAt && old.entry.recap === recap) {
        next.set(key, old); continue
      }
      const entry: FocusAgentDirectoryEntry = { presentationSessionId: agent.id, hostId, agentSessionId, runtimeId, name, hostLabel, projectName, workspacePath: agent.workspacePath,
        pinned: isPinned, priority: isPinned ? 0 : 1, lastActivityAt, recap, reference, providerId: agent.providerId,
        project: metadata?.project, mote: metadata?.mote, searchText: [name, agentSessionId, hostId, hostLabel, projectName, agent.workspacePath, agent.providerId].join(' ') }
      changed = true
      if (!old || order(old.entry, entry) !== 0) orderChanged = true
      next.set(key, { identity, metadata, entry })
    }
    for (const [, source] of sourceOnly) {
      const { runtimeId, agentSessionId, hostId } = source
      const key = JSON.stringify([hostId, agentSessionId]), old = rows.get(key)
      const route = runtimeId && sources.routeByRuntime.get(runtimeId)
      const isPinned = Boolean(runtimeId && pinned.has(JSON.stringify(['runtime', runtimeId, agentSessionId])) ||
        route && pinned.has(JSON.stringify(['host', route, agentSessionId])))
      const reference = qualifiedReference(runtimeId, agentSessionId)
      const hostLabel = publishedAlias(runtimeId) ?? source.hostLabel
      const row = old && sameSources && readings === heldReadings && old.entry.pinned === isPinned &&
        old.entry.reference === reference && old.entry.hostLabel === hostLabel
        ? old : sourceRow(source, readings, old, { pinned: isPinned, reference, hostLabel })
      if (row !== old) changed = true
      if (!old || order(old.entry, row.entry) !== 0) orderChanged = true
      next.set(key, row)
    }
    previous = deps
    rows = next
    if (orderChanged) entries = [...rows.values()].map(row => row.entry).sort(order)
    else if (changed) entries = entries.map(entry => rows.get(JSON.stringify([entry.hostId, entry.agentSessionId]))!.entry)
    return entries
  }
}

export function filterFocusAgentDirectory(entries: readonly FocusAgentDirectoryEntry[], query: string): readonly FocusAgentDirectoryEntry[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return entries
  const ranks: FocusAgentDirectoryEntry[][] = [[], [], []]
  for (const entry of entries) {
    const name = entry.name.toLowerCase(), id = entry.agentSessionId.toLowerCase()
    if (name === needle || id === needle) ranks[0]!.push(entry)
    else if (name.startsWith(needle) || id.startsWith(needle)) ranks[1]!.push(entry)
    else if (entry.searchText.toLowerCase().includes(needle)) ranks[2]!.push(entry)
  }
  return ranks.flat()
}
