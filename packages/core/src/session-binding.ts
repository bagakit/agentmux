import type { AgentSessionHistoryDescriptor } from './types.js'
import type { SpaceAuthoritySource } from './space-authority.js'

/** Evidence within one original execution authority. A route label or a
 * matching SID on a different Runtime cannot qualify a binding. */
export type SessionBinding = {
  authority: SpaceAuthoritySource
  agentSessionId: string
  runId?: string | null
}
type Session = { hostId: string; agentSessionId: string; run: { runId: string }; retiredRuns?: readonly { runId: string }[] }

export function sameSessionAuthority(expected: SpaceAuthoritySource, observed: SpaceAuthoritySource) {
  return !!expected.runtimeId && !!expected.ownerInstanceId && expected.runtimeId === observed.runtimeId &&
    expected.ownerInstanceId === observed.ownerInstanceId
}

/** A Session observation is not a process-liveness or input receipt. In
 * particular an as-yet unbound creation cannot adopt a Run from a catalogue. */
export function sessionRunBinding(expected: SessionBinding, observed: { authority: SpaceAuthoritySource; session: Session }) {
  const { session, authority } = observed
  if (!sameSessionAuthority(expected.authority, authority)) return 'otherAuthority'
  return sessionRunAtSource(expected, session)
}

/** Use only inside one qualified original route. */
export function sessionRunAtSource(expected: Pick<SessionBinding, 'agentSessionId' | 'runId'>, session: Session) {
  if (!expected.agentSessionId || session.hostId !== 'local' || expected.agentSessionId !== session.agentSessionId) return 'otherSession'
  if (!expected.runId || !session.run?.runId) return 'sessionOnly'
  if (expected.runId === session.run.runId) return 'matched'
  // Layout retains the creation Run across resume/reopen. Only the original
  // Session's own lineage can account for a prior Run without adopting it.
  return session.retiredRuns?.some(run => run.runId === expected.runId) ? 'priorRun' : 'otherRun'
}

/** Public discovery returns a separate Run and Session scoped to one route.
 * A missing or crossed pair must not be promoted to a current Run. */
export function catalogSessionRun(session: Session, run: { agentSessionId: string; runId: string } | null | undefined) {
  return !!run && sessionRunAtSource(run, session) === 'matched'
}

type Retirement = Pick<AgentSessionHistoryDescriptor, 'hostId' | 'agentSessionId' | 'state' | 'retiredAt' | 'pendingReopen' | 'history'>
type Stop = Pick<import('./agent-stop-receipt.js').AgentMuxAgentStopInspection, 'phase' | 'agentSessionId' | 'expectedRun' | 'retiredAt'>

/** History, a missing catalogue entry or an exited process do not establish
 * retirement. The caller still owns view retention and must check the same
 * authority and revision before consuming this evidence. */
export function retiredSessionBinding(expected: Pick<SessionBinding, 'agentSessionId' | 'runId'>,
  source: Retirement, stop?: Stop | null) {
  const { agentSessionId, runId } = expected
  if (!agentSessionId || !runId || source.hostId !== 'local' || source.agentSessionId !== agentSessionId ||
      source.state !== 'retired' || source.pendingReopen || !Number.isSafeInteger(source.retiredAt)) return 'unconfirmed'
  if (source.history?.creation?.createdRun?.runId === runId) return 'createdRun'
  if (stop === undefined) return 'inspectStop'
  return stop?.phase === 'retired' && stop.agentSessionId === agentSessionId && stop.expectedRun.runId === runId &&
    stop.retiredAt === source.retiredAt ? 'finalRun' : 'unconfirmed'
}
