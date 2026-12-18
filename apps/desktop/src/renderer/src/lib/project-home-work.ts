import { agentTaskStateTime } from '@agentmux/core/agent-time'
import type { ProjectTopicFact } from '@agentmux/core/spatial-graph'
import type { AgentSessionRecoveryCandidate, ScratchTopicSnapshot, SessionSnapshot } from '../../../shared/contracts'
import { observeAgentSession } from './agent-observation'
import type { agentRegionsByZone } from './workspace-agent-scope'

export type HomeTopic = { title: string; summary: string | null; target: ScratchTopicSnapshot | ProjectTopicFact }

export function projectHomeMembership(
  hostId: string,
  topics: readonly ScratchTopicSnapshot[],
  paths: ReadonlyMap<string, readonly string[]>,
  members: readonly ProjectTopicFact[],
  regions: ReturnType<typeof agentRegionsByZone> | null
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
      const id = region.agentSessionId
      const existing = bySession.get(id)
      bySession.set(id, existing === undefined || existing === topic ? topic : null)
    }
  }
  function locate(id: string, path: string, presentationId = id) {
    if (bySession.has(id)) return bySession.get(id)
    if (bySession.has(presentationId)) return bySession.get(presentationId)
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
    const topic = membership.locate(session.control.agentSessionId, session.workspacePath, session.id)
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
