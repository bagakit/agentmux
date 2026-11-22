import type { MoteMainSnapshot } from '@agentmux/core/mote-dialogue'
import { sameMoteDefaultConversation, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'

type Agent = { hostId: string; agentSessionId: string }
export const moteTargetKey = ({ spaceId, zoneId, expectedResource: { hostId, workspaceId, workspacePath } }: MotePreferencesTarget) =>
  JSON.stringify([spaceId, zoneId, hostId, workspaceId, workspacePath])
const agentKey = (hostId: string, sessionId: string) => JSON.stringify([hostId, sessionId])
type RoleSource = { target: MotePreferencesTarget; mapping: string }
type TargetObservation = { source: RoleSource; revision: symbol; main?: MoteMainSnapshot }

/** An in-memory index of observed roles. The original MOTE file still qualifies authority. */
export function createMoteMainObservation() {
  const targets = new Map<string, TargetObservation>()
  const pending = new Set<string>()
  const candidates = new Map<string, ReadonlyMap<string, MoteMainSnapshot>>()
  let discovered = false

  function updateCandidate(target: string, main: MoteMainSnapshot, add: boolean) {
    if (!main.current) return
    const key = agentKey(main.current.hostId, main.current.sessionId)
    const next = new Map(candidates.get(key))
    if (add) next.set(target, main)
    else next.delete(target)
    if (next.size) candidates.set(key, next)
    else candidates.delete(key)
  }

  const issue = () => !discovered || pending.size ? 'Some original Mote roles could not be confirmed yet.' : undefined

  return {
    setTargets(sources: readonly RoleSource[], observed = true) {
      const next = new Map(sources.map(source => [moteTargetKey(source.target), source]))
      const removed: MotePreferencesTarget[] = []
      for (const [key, observation] of targets) if (!next.has(key)) {
        if (observation.main) updateCandidate(key, observation.main, false)
        targets.delete(key)
        pending.delete(key)
        removed.push(observation.source.target)
      }
      const changed: MotePreferencesTarget[] = []
      for (const [key, source] of next) {
        const previous = targets.get(key)
        if (previous?.source.mapping === source.mapping) continue
        if (previous?.main) updateCandidate(key, previous.main, false)
        targets.set(key, { source, revision: Symbol() })
        pending.add(key)
        changed.push(source.target)
      }
      discovered = observed
      return { changed, removed }
    },
    invalidateTargets() { discovered = false },
    invalidate(target: MotePreferencesTarget) {
      const key = moteTargetKey(target), observation = targets.get(key)
      if (!observation) return
      if (observation.main) updateCandidate(key, observation.main, false)
      targets.set(key, { source: observation.source, revision: Symbol() })
      pending.add(key)
    },
    begin(target: MotePreferencesTarget) {
      const key = moteTargetKey(target), revision = targets.get(key)?.revision
      return (main: MoteMainSnapshot, observed = true) => {
        const previous = targets.get(key)
        if (!previous || previous.revision !== revision || main.status !== 'ready') return
        if (observed) pending.delete(key)
        else pending.add(key)
        // Routine maintenance rechecks don't invalidate readers of an unchanged role.
        if (previous.main?.roleRevision === main.roleRevision &&
            previous.main?.identity?.moteId === main.identity?.moteId &&
            sameMoteDefaultConversation(previous.main?.current ?? undefined, main.current ?? undefined)) return
        if (previous.main) updateCandidate(key, previous.main, false)
        targets.set(key, { source: previous.source, revision: Symbol(), main })
        updateCandidate(key, main, true)
      }
    },
    forAgent(agent: Agent) {
      const key = agentKey(agent.hostId, agent.agentSessionId), selected = candidates.get(key)
      return {
        targets: selected,
        issue: issue(),
        isCurrent: () => candidates.get(key) === selected,
        coverageIssue: issue
      }
    }
  }
}
