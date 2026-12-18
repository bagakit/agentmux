import type { AgentSessionRecoveryCandidate, RuntimeEvent, RuntimeSnapshot, SessionControl, SessionSnapshot } from '../../../shared/contracts'
import { configValuesEqual } from '../../../shared/config-edit'
import { pickNativeSourceFacts } from '../../../shared/agent-native-source'
import { agentSessionPresentationIndex } from './session-presentation'

type Candidates = AgentSessionRecoveryCandidate[]
const positions = new WeakMap<Candidates, Map<string, number>>()
const address = (hostId: string, agentSessionId: string) => JSON.stringify([hostId, agentSessionId])

function positionOf(candidates: Candidates, hostId: string, agentSessionId: string) {
  if (!candidates.length) return
  let index = positions.get(candidates)
  if (!index) {
    index = new Map(candidates.map((candidate, position) => [address(candidate.hostId, candidate.agentSessionId), position]))
    positions.set(candidates, index)
  }
  return index.get(address(hostId, agentSessionId))
}

export function membershipRecoveryCandidates(previous: Candidates, snapshot: RuntimeSnapshot, sessions: SessionSnapshot[],
  accepts: (hostId: string) => boolean, complete: (hostId: string) => boolean): Candidates {
  if (!previous.length && !snapshot.recoveryCandidates.length) return previous
  const incoming = new Map<string, AgentSessionRecoveryCandidate>()
  const observed = agentSessionPresentationIndex(sessions)
  for (const candidate of snapshot.recoveryCandidates) {
    const { hostId, agentSessionId } = candidate
    if (!accepts(hostId)) continue
    const live = observed.forAgent(hostId, agentSessionId)
    if (live.some(session => !session.runUnobserved && session.processState === 'running' &&
      (session.control.run.runId === candidate.run.runId || session.agentSessionUpdatedAt >= candidate.updatedAt))) continue
    const key = address(hostId, agentSessionId)
    const prior = incoming.get(key)
    if (!prior || prior.updatedAt < candidate.updatedAt) incoming.set(key, candidate)
  }
  const represented = new Set(snapshot.sessions.flatMap(session => session.kind === 'agent' && accepts(session.hostId)
    ? [address(session.control.hostId, session.control.agentSessionId)] : []))
  const next: Candidates = []
  for (const candidate of previous) {
    const key = address(candidate.hostId, candidate.agentSessionId)
    const replacement = incoming.get(key)
    incoming.delete(key)
    if (represented.has(key)) continue
    if (replacement) next.push(replacement.updatedAt < candidate.updatedAt || configValuesEqual(candidate, replacement) ? candidate : replacement)
    else if (!complete(candidate.hostId)) next.push(candidate)
  }
  for (const [key, candidate] of incoming) if (!represented.has(key)) next.push(candidate)
  return previous.length === next.length && next.every((candidate, index) => previous[index] === candidate) ? previous : next
}

export function settleRecoveryCandidate(candidates: Candidates, control: SessionControl,
  observed?: Extract<SessionSnapshot, { kind: 'agent' }>, original?: Candidates): Candidates {
  if (control.kind !== 'agent') return candidates
  const position = positionOf(candidates, control.hostId, control.agentSessionId)
  if (position === undefined) return candidates
  const candidate = candidates[position]!
  const superseded = observed && original && candidate.workspacePath === observed.workspacePath &&
    candidate.updatedAt <= observed.agentSessionUpdatedAt &&
    original[positionOf(original, control.hostId, control.agentSessionId) ?? -1] === candidate
  return candidate.run.runId === control.run.runId || candidate.run.runId === observed?.control.run.runId || superseded
    ? candidates.filter((_, index) => index !== position) : candidates
}

export function advanceRecoveryCandidate(candidates: Candidates, previous: SessionControl, session: Extract<SessionSnapshot, { kind: 'agent' }>): Candidates {
  const { hostId, agentSessionId, run } = session.control
  const position = positionOf(candidates, hostId, agentSessionId)
  if (position === undefined || candidates[position]!.run.runId !== previous.run.runId ||
    candidates[position]!.updatedAt > session.agentSessionUpdatedAt) return candidates
  const next = candidates.slice()
  next[position] = {
    hostId, agentSessionId, run, workspacePath: session.workspacePath, providerId: session.providerId,
    executorId: session.executorId, capabilities: session.capabilities, label: session.label,
    createdAt: session.createdAt, updatedAt: session.agentSessionUpdatedAt, ...pickNativeSourceFacts(session),
    ...(session.inputEpoch !== undefined ? { inputEpoch: session.inputEpoch } : {}),
    ...(session.nativeSessionId ? { nativeSessionId: session.nativeSessionId } : {}),
    ...(session.toolExecution ? { toolExecution: session.toolExecution } : {}),
    ...(session.workPlacement ? { workPlacement: session.workPlacement } : {}),
    ...(session.semanticStatus ? { semanticStatus: session.semanticStatus } : {}),
    ...(session.retainedTaskIdle ? { retainedTaskIdle: true } : {}),
    ...(session.terminalCapability ? { terminalCapability: session.terminalCapability } : {}),
    ...(session.continuity ? { continuity: session.continuity } : {}),
    ...(session.continuityOperations ? { continuityOperations: session.continuityOperations } : {})
  }
  return next
}

export function observeRecoveryCandidate(candidates: Candidates, { hostId, event }: RuntimeEvent): Candidates {
  if (event.type !== 'run-removed' && event.type !== 'process-state') return candidates
  if (!event.agentSessionId || event.type === 'process-state' && event.state !== 'running') return candidates
  return settleRecoveryCandidate(candidates, { kind: 'agent', hostId, agentSessionId: event.agentSessionId, run: event.run })
}
