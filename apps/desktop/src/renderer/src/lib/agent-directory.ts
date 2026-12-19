import { originalTimelineTimes, timelineBelongsToHost } from './captured-timeline-presentation'
import { currentSourceTimes } from './focus-source-model'
import { formatHostAddress, formatSessionAddress } from '@agentmux/core/sharing'
import type { AgentProviderId } from '@agentmux/core'
import type { AppState } from '../store'
import { createConversationSpeakerMetadataReader } from './conversation-sender-details'
import { createAgentDirectoryInputs, type DirectorySource, type DirectoryReadings } from './agent-directory-inputs'
import { nativeActivityConflicted } from '../../../shared/agent-native-source'
import { mergeTaskTimes, originalSessionNameMetadata, originalTaskTimes, sessionTaskTimes, type TaskTimes } from './session-name-metadata'
import { uniqueSessionPresentation } from './session-presentation'
import { savedMeshDevices } from './saved-mesh-devices'

type Metadata = NonNullable<ReturnType<ReturnType<typeof createConversationSpeakerMetadataReader>>>
export type AgentDirectoryEntry = {
  presentationSessionId: string; hostId: string; runtimeId: string | null; agentSessionId: string
  name: string; hostLabel: string; projectName: string; workspacePath: string
  pinned: boolean; priority: 0 | 1; lastActivityAt: number | null; lastCompletedAt: number | null; recap: string | null; reference: string | null
  origin: 'session' | 'source'
  providerId: AgentProviderId | undefined; project: Metadata['project']; mote: Metadata['mote']; searchText: string
}

const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0

type Agent = Extract<AppState['sessions'][number], { kind: 'agent' }>
type Row = { identity: readonly unknown[]; metadata: Metadata | undefined; entry: AgentDirectoryEntry; live?: TaskTimes | undefined }
const order = (a: AgentDirectoryEntry, b: AgentDirectoryEntry) => a.priority - b.priority ||
  (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0) || compare(a.name, b.name) || compare(a.hostId, b.hostId) || compare(a.agentSessionId, b.agentSessionId)

function sourceRow(source: DirectorySource, readings: DirectoryReadings, old: Row | undefined,
  { pinned, reference, hostLabel }: Pick<AgentDirectoryEntry, 'pinned' | 'reference' | 'hostLabel'>): Row {
  const { locations, times, ...agent } = source
  let current = times
  let recap: string | null = null
  // Keep the original occurrence order for text and the latest activity across the exact Runtime/SID.
  for (const { space, key } of locations) {
    const reading = readings.get(space)?.get(key)
    if (reading) {
      agent.name = reading.name
      recap = reading.recap
      current = currentSourceTimes(current, reading)
    }
  }
  const lastCompletedAt = current?.lastCompletedAt ?? null
  const lastActivityAt = Math.max(current?.lastActivityAt ?? 0, lastCompletedAt ?? 0) || null
  const identity = [agent.name, agent.providerId, agent.projectName, agent.workspacePath, recap, lastActivityAt, lastCompletedAt,
    pinned, reference, hostLabel]
  if (old && same(identity, old.identity)) return old
  const entry: AgentDirectoryEntry = { ...agent, origin: 'source', recap, lastActivityAt, lastCompletedAt, hostLabel, pinned, priority: pinned ? 0 : 1,
    reference, project: undefined, mote: undefined,
    searchText: [agent.name, agent.agentSessionId, agent.hostId, agent.runtimeId, hostLabel, agent.projectName, agent.workspacePath, agent.providerId].join(' ') }
  return { identity, metadata: undefined, entry }
}

/** The caller subscribes only while reading. Each timeline provides its own previously loaded text and activity. */
export function createAgentDirectorySelector() {
  let previous: readonly unknown[] = [], entries: AgentDirectoryEntry[] = []
  let rows = new Map<string, Row>()
  const project = createAgentDirectoryInputs()
  let previousReadings: DirectoryReadings | undefined
  let previousNames: AppState['sessionNameMetadata'] | undefined
  const times = new WeakMap<AppState['timelines'][string], { stamp: readonly unknown[]; value: ReturnType<typeof originalTimelineTimes> }>()
  return (state: AppState): readonly AgentDirectoryEntry[] => {
    const { sources, readings, pinned, timelineReading, runtimeKey } = project(state)
    const sameSources = previous[0] === sources
    const deps = [sources, state.sessions, state.timelines, state.agentNames, pinned, state.config?.hosts, state.config?.workspaces,
      state.scratchTopicSnapshots, state.spaceZoneBindings, state.spaceObjectIcons, state.hostTransports, state.meshDeviceLinks]
    const names = state.sessionNameMetadata, heldNames = previousNames
    const heldReadings = previousReadings
    previousNames = names
    previousReadings = readings
    const sameInputs = heldReadings && same(deps, previous)
    if (sameInputs && readings === heldReadings && names === heldNames) return entries
    const now = Date.now()
    if (sameInputs && (names === heldNames || !state.sessions.some(agent => agent.kind === 'agent' &&
      originalSessionNameMetadata(names, agent.control)?.promptTitle !== originalSessionNameMetadata(heldNames, agent.control)?.promptTitle))) {
      const replacements = new Map<AgentDirectoryEntry, AgentDirectoryEntry>()
      let reorder = false
      // A retained snapshot can arrive or disappear without a new timeline or a title change.
      if (names !== heldNames) for (const [key, old] of rows) {
        if (!old.live || names?.[key] === heldNames?.[key]) continue
        const { lastActivityAt, lastCompletedAt } = mergeTaskTimes(old.live, originalTaskTimes(names, old.entry, now))
        if (lastActivityAt === old.entry.lastActivityAt && lastCompletedAt === old.entry.lastCompletedAt) continue
        const entry = { ...old.entry, lastActivityAt, lastCompletedAt }
        rows.set(key, { ...old, entry })
        replacements.set(old.entry, entry)
        if (lastActivityAt !== old.entry.lastActivityAt) reorder = true
      }
      if (readings !== heldReadings) for (const source of sources.changedSources(heldReadings, readings)) {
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
    const subjects = new Map<string, Agent>(), hosts = new Map<string, Set<string>>()
    const represented = new Set<string>()
    const timelines: AppState['timelines'] = {}
    for (const agent of state.sessions) {
      if (agent.kind !== 'agent') continue
      const { hostId, agentSessionId } = agent.control
      const key = JSON.stringify([hostId, agentSessionId])
      const runtimeId = sources.runtimeByHost.get(hostId)
      if (runtimeId) represented.add(runtimeKey(runtimeId, agentSessionId))
      const prior = subjects.get(key)
      if (!prior || compare(agent.id, prior.id) < 0) subjects.set(key, agent)
      const owners = hosts.get(agentSessionId) ?? new Set()
      owners.add(hostId); hosts.set(agentSessionId, owners)
      const timeline = state.timelines[agent.id]
      if (timeline?.agentSessionId === agentSessionId && timelineBelongsToHost(timeline, hostId) &&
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
    for (const [key, agent] of subjects) {
      const { hostId, agentSessionId } = agent.control, old = rows.get(key), timeline = timelines[agent.id]
      const reading = timeline ? timelineReading(timeline) : undefined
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
      const recap = reading?.recap ?? null
      let history: ReturnType<typeof originalTimelineTimes> | undefined
      if (timeline) {
        const stamp = [hostId, agentSessionId, agent.taskHistoryRunId, timeline.sourceHostId, timeline.routeHostId, timeline.items, timeline.revision, timeline.stream]
        let held = times.get(timeline)
        if (!held || !same(held.stamp, stamp)) {
          held = { stamp, value: originalTimelineTimes(agent, timeline, now) }
          times.set(timeline, held)
        }
        history = held.value
      }
      // Undefined also prevents a late metadata-only publication from reviving a conflicted clock.
      const current = nativeActivityConflicted(agent) ? undefined : mergeTaskTimes(sessionTaskTimes(agent, now), history)
      const live = agent.taskHistoryRunId ? undefined : current
      const { lastActivityAt, lastCompletedAt } = live ? mergeTaskTimes(live, originalTaskTimes(names, agent.control, now))
        : current ?? { lastActivityAt: null, lastCompletedAt: null }
      if (old && same(identity, old.identity) && old.metadata === metadata && old.entry.hostLabel === hostLabel && old.entry.runtimeId === runtimeId &&
        old.entry.reference === reference && old.entry.pinned === isPinned && old.entry.lastActivityAt === lastActivityAt &&
        old.entry.lastCompletedAt === lastCompletedAt && old.entry.recap === recap) {
        next.set(key, old.live?.lastActivityAt === live?.lastActivityAt && old.live?.lastCompletedAt === live?.lastCompletedAt ? old : { ...old, live }); continue
      }
      const entry: AgentDirectoryEntry = { origin: 'session', presentationSessionId: agent.id, hostId, agentSessionId, runtimeId, name, hostLabel, projectName, workspacePath: agent.workspacePath,
        pinned: isPinned, priority: isPinned ? 0 : 1, lastActivityAt, lastCompletedAt, recap, reference, providerId: agent.providerId,
        project: metadata?.project, mote: metadata?.mote, searchText: [name, agentSessionId, hostId, hostLabel, projectName, agent.workspacePath, agent.providerId].join(' ') }
      changed = true
      if (!old || order(old.entry, entry) !== 0) orderChanged = true
      next.set(key, { identity, metadata, entry, live })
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

export function filterAgentDirectory<T extends Pick<AgentDirectoryEntry, 'name' | 'agentSessionId' | 'searchText'>>(
  entries: readonly T[], query: string
): readonly T[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return entries
  const ranks: T[][] = [[], [], []]
  for (const entry of entries) {
    const name = entry.name.toLowerCase(), id = entry.agentSessionId.toLowerCase()
    if (name === needle || id === needle) ranks[0]!.push(entry)
    else if (name.startsWith(needle) || id.startsWith(needle)) ranks[1]!.push(entry)
    else if (entry.searchText.toLowerCase().includes(needle)) ranks[2]!.push(entry)
  }
  return ranks.flat()
}
