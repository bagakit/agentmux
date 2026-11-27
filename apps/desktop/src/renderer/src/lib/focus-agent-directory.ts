import { agentTaskStateTime, projectAgentTimelineTimes } from '@agentmux/core/agent-time'
import { FOCUS_AGENT_RECAP_MAX, type AgentMuxFocusAgent } from '@agentmux/core/focus-control'
import { formatHostAddress, formatSessionAddress } from '@agentmux/core/sharing'
import type { AgentProviderId } from '@agentmux/core'
import type { AppState } from '../store'
import { createConversationSpeakerMetadataReader } from './conversation-sender-details'
import { FOCUS_AGENT_PIN_SCOPE, resolveFocusAgentPins } from './focus-agent-pins'
import { focusTimelineReadingFacts } from './focus-context'
import { uniqueSessionPresentation } from './session-presentation'
import { savedMeshDevices } from './saved-mesh-devices'

type Metadata = NonNullable<ReturnType<ReturnType<typeof createConversationSpeakerMetadataReader>>>
export type FocusAgentDirectoryEntry = AgentMuxFocusAgent & {
  providerId: AgentProviderId; project: Metadata['project']; mote: Metadata['mote']; searchText: string
}

const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0

type Agent = Extract<AppState['sessions'][number], { kind: 'agent' }>
type Row = { identity: readonly unknown[]; metadata: Metadata | undefined; entry: FocusAgentDirectoryEntry }
const order = (a: FocusAgentDirectoryEntry, b: FocusAgentDirectoryEntry) => a.priority - b.priority ||
  (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0) || compare(a.name, b.name) || compare(a.hostId, b.hostId) || compare(a.agentSessionId, b.agentSessionId)

/** The caller subscribes only while reading. Each timeline provides its own previously loaded text and activity. */
export function createFocusAgentDirectorySelector() {
  let previous: readonly unknown[] = [], entries: FocusAgentDirectoryEntry[] = []
  let rows = new Map<string, Row>()
  const times = new WeakMap<AppState['timelines'][string], { stamp: readonly unknown[]; at: number | null }>()
  return (state: AppState): readonly FocusAgentDirectoryEntry[] => {
    const deps = [state.sessions, state.timelines, state.agentNames, state.pinnedItems, state.config?.hosts, state.config?.workspaces,
      state.scratchTopicSnapshots, state.spaceZoneBindings, state.spaceObjectIcons, state.hostTransports, state.meshDeviceLinks]
    if (same(deps, previous)) return entries
    const pinned = new Set<string>()
    for (const [scope, values] of Object.entries(state.pinnedItems)) {
      if (scope === FOCUS_AGENT_PIN_SCOPE || scope.startsWith(FOCUS_AGENT_PIN_SCOPE + ':')) {
        for (const pin of resolveFocusAgentPins(values, [])) pinned.add(pin.key)
      }
    }
    const subjects = new Map<string, Agent>(), hosts = new Map<string, Set<string>>()
    const timelines: AppState['timelines'] = {}
    for (const agent of state.sessions) {
      if (agent.kind !== 'agent') continue
      const { hostId, agentSessionId } = agent.control
      const key = JSON.stringify([hostId, agentSessionId])
      const prior = subjects.get(key)
      if (!prior || compare(agent.id, prior.id) < 0) subjects.set(key, agent)
      const owners = hosts.get(agentSessionId) ?? new Set()
      owners.add(hostId); hosts.set(agentSessionId, owners)
      const timeline = state.timelines[agent.id]
      if (timeline?.agentSessionId === agentSessionId && (!timeline.sourceHostId || timeline.sourceHostId === hostId) &&
        uniqueSessionPresentation(state.sessions, agent.id)) timelines[agent.id] = timeline
    }
    let readMetadata: ReturnType<typeof createConversationSpeakerMetadataReader> | undefined
    let devices: ReturnType<typeof savedMeshDevices> | undefined
    const labels = new Map(state.config?.hosts.map(host => [host.id, host.label]))
    const next = new Map<string, Row>()
    let changed = subjects.size !== rows.size, orderChanged = changed
    const now = Date.now()
    for (const [key, agent] of subjects) {
      const { hostId, agentSessionId } = agent.control, old = rows.get(key), timeline = timelines[agent.id]
      const reading = timeline ? focusTimelineReadingFacts(timeline) : undefined
      const unique = Boolean(uniqueSessionPresentation(state.sessions, agent.id))
      const identity = [state.config?.workspaces, state.scratchTopicSnapshots, state.spaceObjectIcons, state.spaceZoneBindings,
        unique, agent.id, agent.hostId, agent.workspacePath, agent.providerId, agent.label, state.agentNames[agent.id], state.agentNames[agent.id] ? null : reading?.firstPrompt]
      let metadata = old?.metadata
      if (!old || !same(identity, old.identity)) {
        readMetadata ??= createConversationSpeakerMetadataReader({ ...state, timelines, workspaces: state.config?.workspaces ?? [] })
        metadata = unique ? readMetadata(agent.id) : undefined
      }
      const name = metadata?.mote?.name ?? metadata?.label ?? agent.label
      const hostLabel = labels.get(hostId) ?? hostId, projectName = metadata?.project?.name ?? agent.workspacePath
      const runtimeId = state.hostTransports?.[hostId]?.runtimeId ?? null
      const isPinned = pinned.has(JSON.stringify(['host', hostId, agentSessionId])) ||
        !!runtimeId && pinned.has(JSON.stringify(['runtime', runtimeId, agentSessionId]))
      let reference: string | null = null
      if (hosts.get(agentSessionId)?.size === 1) reference = formatSessionAddress(agentSessionId)
      else if (runtimeId) {
        devices ??= savedMeshDevices(state.meshDeviceLinks.saved, state.meshDeviceLinks.bindings)
        const aliases = new Set(devices.filter(device => device.runtimeId === runtimeId && device.alias).map(device => device.alias!))
        if (aliases.size === 1) {
          try { reference = formatHostAddress({ alias: [...aliases][0]!, runtimeId, resource: { kind: 'agent', agentSessionId } }) }
          catch { /* An obsolete saved publication cannot qualify a colliding SID. */ }
        }
      }
      const raw = reading?.recap?.displayText ?? reading?.recap?.text
      const recap = raw && raw.length > FOCUS_AGENT_RECAP_MAX ? raw.slice(0, FOCUS_AGENT_RECAP_MAX - 1).trimEnd() + '…' : raw ?? null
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
