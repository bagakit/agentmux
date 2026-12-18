import type { AgentSessionRecoveryCandidate, RuntimeEvent, RuntimeSnapshot, SessionControl, SessionSnapshot } from '../../../shared/contracts'
import { configValuesEqual } from '../../../shared/config-edit'
import { pickNativeSourceFacts } from '../../../shared/agent-native-source'
import { agentSessionPresentationIndex } from './session-presentation'

type Candidates = AgentSessionRecoveryCandidate[]
type CandidateIndex = {
  sessions: Map<string, AgentSessionRecoveryCandidate>
  directories: Map<string, Set<AgentSessionRecoveryCandidate>>
}
const indexes = new WeakMap<Candidates, CandidateIndex>()
const address = (hostId: string, agentSessionId: string) => JSON.stringify([hostId, agentSessionId])

function addCandidate(index: CandidateIndex, candidate: AgentSessionRecoveryCandidate) {
  const { hostId, agentSessionId, workspacePath } = candidate
  index.sessions.set(address(hostId, agentSessionId), candidate)
  const path = address(hostId, workspacePath)
  let rows = index.directories.get(path)
  if (!rows) index.directories.set(path, rows = new Set())
  rows.add(candidate)
}

function indexOfCandidates(candidates: Candidates): CandidateIndex {
  const cached = indexes.get(candidates)
  if (cached) return cached
  const index: CandidateIndex = { sessions: new Map(), directories: new Map() }
  for (const candidate of candidates) addCandidate(index, candidate)
  indexes.set(candidates, index)
  return index
}

function updateIndex(before: Candidates, after: Candidates, previous: AgentSessionRecoveryCandidate, next?: AgentSessionRecoveryCandidate) {
  const index = indexes.get(before)
  if (!index) return
  indexes.delete(before)
  const key = address(previous.hostId, previous.workspacePath)
  const rows = index.directories.get(key)!
  rows.delete(previous)
  if (!rows.size) index.directories.delete(key)
  index.sessions.delete(address(previous.hostId, previous.agentSessionId))
  if (next) addCandidate(index, next)
  indexes.set(after, index)
}

export function createRecoveryCandidateSelector(hostId: string, paths: readonly string[], ids: readonly string[]) {
  const directories = paths.map(path => address(hostId, path))
  const subjects = ids.map(id => address(hostId, id))
  let previous: Candidates | undefined
  let selected: Candidates = []
  return ({ recoveryCandidates }: { recoveryCandidates: Candidates }) => {
    if (previous === recoveryCandidates || !directories.length && !subjects.length) return selected
    previous = recoveryCandidates
    const index = indexOfCandidates(recoveryCandidates)
    const own = new Set<AgentSessionRecoveryCandidate>()
    for (const key of directories) for (const row of index.directories.get(key) ?? []) own.add(row)
    for (const key of subjects) {
      const row = index.sessions.get(key)
      if (row) own.add(row)
    }
    selected = [...own]
    return selected
  }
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
  if (control.kind !== 'agent' || !candidates.length) return candidates
  const key = address(control.hostId, control.agentSessionId)
  const candidate = indexOfCandidates(candidates).sessions.get(key)
  if (!candidate) return candidates
  const superseded = observed && original && candidate.workspacePath === observed.workspacePath &&
    candidate.updatedAt <= observed.agentSessionUpdatedAt &&
    indexOfCandidates(original).sessions.get(key) === candidate
  if (candidate.run.runId !== control.run.runId && candidate.run.runId !== observed?.control.run.runId && !superseded) return candidates
  const next = candidates.filter(row => row !== candidate)
  updateIndex(candidates, next, candidate)
  return next
}

export function advanceRecoveryCandidate(candidates: Candidates, previous: SessionControl, session: Extract<SessionSnapshot, { kind: 'agent' }>): Candidates {
  const { hostId, agentSessionId, run } = session.control
  const candidate = indexOfCandidates(candidates).sessions.get(address(hostId, agentSessionId))
  if (!candidate || candidate.run.runId !== previous.run.runId || candidate.updatedAt > session.agentSessionUpdatedAt) return candidates
  const next = candidates.slice()
  const position = candidates.indexOf(candidate)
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
  updateIndex(candidates, next, candidate, next[position])
  return next
}

export function observeRecoveryCandidate(candidates: Candidates, { hostId, event }: RuntimeEvent): Candidates {
  if (event.type !== 'run-removed' && event.type !== 'process-state') return candidates
  if (!event.agentSessionId || event.type === 'process-state' && event.state !== 'running') return candidates
  return settleRecoveryCandidate(candidates, { kind: 'agent', hostId, agentSessionId: event.agentSessionId, run: event.run })
}
