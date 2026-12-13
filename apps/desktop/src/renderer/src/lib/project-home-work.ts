import type { AgentSessionRecoveryCandidate, ScratchTopicSnapshot, SessionSnapshot } from '../../../shared/contracts'

const ACTIVE_SESSION_STATES = new Set(['starting', 'running', 'working'])

/** Only unambiguous Topic aliases supplied by topicSessionPaths can associate a
 * session with a Topic. Catalog order alone says nothing about recent activity. */
export function projectHomeWork(
  hostId: string,
  topics: readonly ScratchTopicSnapshot[],
  paths: ReadonlyMap<string, readonly string[]>,
  sessions: readonly SessionSnapshot[],
  candidates: readonly AgentSessionRecoveryCandidate[]
) {
  type Work = { topic: ScratchTopicSnapshot; active: boolean; latest: number }
  const byPath = new Map<string, Work>()
  const work = topics.map(topic => {
    const item = { topic, active: false, latest: 0 }
    for (const path of paths.get(topic.id) ?? []) byPath.set(path, item)
    return item
  })
  for (const session of sessions) {
    if (session.hostId !== hostId || session.kind !== 'agent') continue
    const item = byPath.get(session.workspacePath)
    if (!item) continue
    item.latest = Math.max(item.latest, session.updatedAt)
    if (session.processState === 'running' && ACTIVE_SESSION_STATES.has(session.status.state)) item.active = true
  }

  let recovery: { candidate: AgentSessionRecoveryCandidate; topic: ScratchTopicSnapshot } | undefined
  for (const candidate of candidates) {
    if (candidate.hostId !== hostId || (recovery && candidate.updatedAt <= recovery.candidate.updatedAt)) continue
    const item = byPath.get(candidate.workspacePath)
    if (item) recovery = { candidate, topic: item.topic }
  }

  const ordered = work.filter(item => item.active || item.latest > 0)
    .sort((a, b) => Number(b.active) - Number(a.active) || b.latest - a.latest || a.topic.title.localeCompare(b.topic.title))
  const lead = recovery ? undefined : ordered[0]
  const recent = ordered.filter(item => item !== lead && (item.active || item.topic !== recovery?.topic)).slice(0, 3)
  return { recovery, lead, recent }
}
