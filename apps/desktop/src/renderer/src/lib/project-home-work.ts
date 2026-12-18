import { agentTaskStateTime } from '@agentmux/core/agent-time'
import type { ProjectTopicFact } from '@agentmux/core/spatial-graph'
import type { AgentSessionRecoveryCandidate, ScratchTopicSnapshot, SessionSnapshot } from '../../../shared/contracts'
import { observeAgentSession } from './agent-observation'
import { sessionPresentationReplacementOwner, uniqueSessionPresentation } from './session-presentation'
import type { agentRegionsByZone } from './workspace-agent-scope'

export type HomeTopic = { title: string; summary: string | null; target: ScratchTopicSnapshot | ProjectTopicFact }

type Regions = ReturnType<typeof agentRegionsByZone>
type Region = NonNullable<ReturnType<Regions['get']>>[number]

export function createHomeRegionSelector(hostId: string, members: readonly ProjectTopicFact[], regions: Regions | null,
  resolve: (region: Region) => { hostId: string; agentSessionId: string | null } | undefined) {
  const references = members.flatMap(member => member.hostId === hostId && !member.archived ? regions?.get(member.zoneId) ?? [] : [])
  const ids = new Set(references.map(region => region.agentSessionId))
  let previous: readonly SessionSnapshot[] | undefined
  let binding: object | null = null
  let selected = new Map<Region, string>()
  return (sessions: readonly SessionSnapshot[], graph: object | null) => {
    if (!references.length || previous === sessions && binding === graph) return selected
    const owner = previous && sessionPresentationReplacementOwner(previous, sessions)
    previous = sessions
    if (binding === graph && owner !== undefined && !ids.has(owner)) return selected
    binding = graph
    selected = new Map()
    for (const region of references) {
      const original = resolve(region)
      const view = uniqueSessionPresentation(sessions, region.agentSessionId)
      if (view === null || view && (view.kind !== 'agent' || view.hostId !== hostId || view.control.hostId !== hostId)) continue
      const control = view?.kind === 'agent' ? view.control : undefined
      if (original && (original.hostId !== hostId || control && original.agentSessionId !== control.agentSessionId)) continue
      const id = original?.agentSessionId ?? control?.agentSessionId ?? (region.executionHostId === hostId ? region.agentSessionId : undefined)
      if (id) selected.set(region, id)
    }
    return selected
  }
}

export function projectHomeMembership(
  hostId: string,
  topics: readonly ScratchTopicSnapshot[],
  paths: ReadonlyMap<string, readonly string[]>,
  members: readonly ProjectTopicFact[],
  regions: Regions | null,
  identities: ReadonlyMap<Region, string> | null
) {
  const managed = new Map(topics.map(topic => [topic.id, { title: topic.title, summary: topic.summary, target: topic }]))
  const byPath = new Map<string, HomeTopic>()
  const bySession = new Map<string, HomeTopic | null>()
  for (const [id, topic] of managed) {
    for (const path of paths.get(id) ?? []) byPath.set(path, topic)
  }
  for (const member of members) {
    if (member.hostId !== hostId) continue
    const topic = member.source === 'managed' ? managed.get(member.topicId)
      : { title: member.title || member.topicId, summary: member.directoryPath, target: member }
    if (!topic || member.archived) continue
    for (const region of regions?.get(member.zoneId) ?? []) {
      if (region.executionHostId && region.executionHostId !== hostId) continue
      const id = identities?.get(region)
      if (!id) continue
      const existing = bySession.get(id)
      bySession.set(id, existing === undefined || existing === topic ? topic : null)
    }
  }
  function locate(id: string, path: string) {
    if (bySession.has(id)) return bySession.get(id)
    return byPath.get(path)
  }
  return { hostId, paths: [...byPath.keys()], ids: [...bySession.keys()], locate }
}

type Membership = ReturnType<typeof projectHomeMembership>

export function projectHomeRecovery(membership: Membership, candidates: readonly AgentSessionRecoveryCandidate[]) {
  let recovery: { candidate: AgentSessionRecoveryCandidate; topic: HomeTopic } | undefined
  for (const candidate of candidates) {
    if (candidate.hostId !== membership.hostId || (recovery && candidate.updatedAt <= recovery.candidate.updatedAt)) continue
    const topic = membership.locate(candidate.agentSessionId, candidate.workspacePath)
    if (topic) recovery = { candidate, topic }
  }
  return recovery
}

export function projectHomeWork(
  membership: Membership,
  sessions: readonly SessionSnapshot[],
  recovery: ReturnType<typeof projectHomeRecovery>,
  retained: readonly (number | undefined)[],
  now: number
) {
  type Work = { topic: HomeTopic; active: boolean; latest: number }
  const work = new Map<HomeTopic, Work>()
  for (const [index, session] of sessions.entries()) {
    if (session.kind !== 'agent' || session.hostId !== membership.hostId || session.control.hostId !== membership.hostId) continue
    const topic = membership.locate(session.control.agentSessionId, session.workspacePath)
    if (!topic) continue
    const active = !session.runUnobserved && observeAgentSession(session, now).semantic === 'active'
    const latest = Math.max(agentTaskStateTime(session.semanticStatus ?? session.status, now) ?? 0, retained[index] ?? 0)
    if (!active && !latest) continue
    const prior = work.get(topic)
    work.set(topic, { topic, active: active || Boolean(prior?.active), latest: Math.max(latest, prior?.latest ?? 0) })
  }

  const ordered = [...work.values()]
    .sort((a, b) => Number(b.active) - Number(a.active) || b.latest - a.latest || a.topic.title.localeCompare(b.topic.title))
  const lead = recovery ? undefined : ordered[0]
  const recent = ordered.filter(item => item !== lead && (item.active || item.topic !== recovery?.topic)).slice(0, 3)
  return { lead, recent }
}
