import { observeRead } from './observation-read.js'
import { parseGoalAgentReference } from './goal-agent-reference.js'
import type { DemandSpaceMemberReference } from '@agentmux/demand/relations'
import { isDemandEvidenceReference } from '@agentmux/demand/goals'
import { isClosedGoalPlanAttempt, type GoalPlanAttemptState } from '@agentmux/demand/goal-plan'
import { demandExecutionKey, demandHandoffDestinations, demandProgressBusinessCurrent, latestDemandProgress, sameDemandExecution,
  parseDemandExecutionReference, parseDemandProgress, parseDemandResponsibilityBasis, type DemandExecutionReference,
  type DemandProgress, type DemandResponsibilityBasis } from '@agentmux/demand/responsibility'
import type { Demand } from '@agentmux/demand/types'
import type { AgentMuxAgentRuntimeStatus } from "./client-contract.js";
import type { AgentMuxAgentSession } from './types.js'
import { sessionSemanticResumeSourceRuns } from './agent-session-resume-sources.js'
import { isStartupObservation } from './agent-session-recovery/startup-observation-contract.js'
import { currentAgentSemanticStatus, nativeActivitySourceConflicted } from './agent-status-freshness.js'
import type { AgentObservation } from './agent-status-freshness.js'
import { parseAgentObservation } from './agent-observation-codec.js'
import { AgentMuxError } from './errors.js'

/** Turn-end and a subsequent report/handoff may be separate operations. This only delays a notice. */
export const GOAL_IDLE_GRACE_MS = 60_000
export type GoalSupervisorObservation = {
  agentSessionId: string | null
  agentReference?: DemandSpaceMemberReference
  hostId?: string
  runId?: string
  state: 'available' | 'busy' | 'blocked' | 'ended' | 'unknown' | 'missing'
  reason: string
}
export type GoalResponsibilityPhase = 'executing' | 'idle-grace' | 'stalled' | 'needs-input' | 'blocked' |
  'waiting-external' | 'report-review' | 'result-review' | 'rework' | 'handed-off' | 'ended' | 'unknown' | 'closed'
export type GoalResponsibilityRow = {
  execution: DemandExecutionReference
  binding: 'confirmed' | 'unconfirmed' | 'ambiguous'
  phase: GoalResponsibilityPhase
  reason: string
  nextOwner: { kind: 'worker' | 'manager' | 'human' | 'external'; agentSessionId: string | null; agentReference?: DemandSpaceMemberReference; action: string }
  alert: 'stalled' | 'error' | 'ended' | 'manager-review' | 'unknown' | null
  basis: DemandResponsibilityBasis
  observation?: AgentObservation
  resumedRunId?: string
  stateSince?: number
  nextCheckAt?: number
  progress?: DemandProgress
}
export type GoalResponsibilityObservation = {
  scope: string
  observedAt: number
  supervisor: GoalSupervisorObservation
  executions: GoalResponsibilityRow[]
}
export type GoalExecutionFacts = {
  execution: DemandExecutionReference
  inputConfirmed: boolean
  originalRun?: { runId: string; state: 'running' | 'exited' | 'interrupted' }
  status?: AgentMuxAgentRuntimeStatus
  report?: boolean
  collected?: boolean
  ticketState?: GoalPlanAttemptState
  unknown?: string
}
export function goalExecutionContinuity(agentSessionId: string, runId: string, session: AgentMuxAgentSession): 'original' | 'resumed' | 'unknown' {
  if (session.agentSessionId !== agentSessionId) return 'unknown'
  const recovery = session.continuity
  if (recovery?.previousRun.runId === session.run.runId && (recovery.kind === 'starting' ||
      recovery.kind === 'pending' && (recovery.agentSessionId !== agentSessionId || !isStartupObservation(recovery)))) return 'unknown'
  if (session.run.runId === runId) return 'original'
  return !nativeActivitySourceConflicted(session) && sessionSemanticResumeSourceRuns(session).includes(runId) ? 'resumed' : 'unknown'
}
export type GoalWorkerTarget = { hostId: string; agentSessionId: string; runId: string; runtimeId?: string }
export type GoalWorkerBinding = { hostId: string; agentSessionId: string; runId: string; originalRunId: string; retiredAt?: number }
export type GoalWorkerCheck = { refresh(checkDispatch: (signal: AbortSignal) => Promise<void>, signal?: AbortSignal): Promise<void>; dispose(): void }

/** The terminal Run receipt and the Session's current ownership are distinct.
 * Keep the exact control generation through signing and the writer queue. */
export async function checkEndedGoalWorker(
  client: import('./client.js').AgentMuxClient | import('./hosted-client-contract.js').AgentMuxHostedClient,
  target: GoalWorkerTarget, isCurrent: () => boolean, subscribe?: (check: () => void) => () => void
): Promise<GoalWorkerCheck> {
  const { hostId, agentSessionId, runId } = target
  const unknown = new AgentMuxError('The original worker Session continuity is unconfirmed. Inspect the same Session and retry this Ticket.', 'CONTROL_UNAVAILABLE')
  const connected = client.captureControlConnection()
  let revoked = false
  const checkRoute = () => { if (!isCurrent()) revoked = true }
  const assertCurrent = () => {
    checkRoute()
    if (revoked || !connected()) throw unknown
  }
  const detach = subscribe?.(checkRoute)
  const dispose = () => { revoked = true; detach?.() }
  try {
    const identity = 'runtimeOwnerIdentity' in client ? client.runtimeOwnerIdentity() : await client.agentCreationAuthority()
    if (!identity?.runtimeId || target.runtimeId && identity.runtimeId !== target.runtimeId) throw unknown
    assertCurrent()
    const worker = await client.inspectAgentCreation(agentSessionId)
    if (worker.agentSessionId !== agentSessionId || worker.hostId !== 'local' && worker.hostId !== hostId) throw unknown
    if (worker.kind === 'retired-agent') {
      if (worker.run.runId !== runId || worker.recordDeletion) throw unknown
    } else if (worker.kind === 'agent') {
      const continuity = goalExecutionContinuity(agentSessionId, runId, worker)
      if (continuity === 'unknown') throw unknown
      if (continuity === 'resumed') {
        const { run } = await client.runtimeSubject({ kind: 'terminal-run', runId: worker.run.runId })
        if (run.runId !== worker.run.runId) throw unknown
        if (run.state === 'running') throw new AgentMuxError(
          'The original worker resumed this Session and is still running. Keep this attempt and check its report.', 'CONTROL_REQUEST_CONFLICT')
        if (run.state !== 'interrupted' && run.state !== 'exited') throw unknown
      }
    } else throw unknown
    const binding = { agentSessionId, hostId: worker.hostId, originalRunId: runId, runId: worker.run.runId,
      ...(worker.kind === 'retired-agent' && { retiredAt: worker.observedAt }) }
    assertCurrent()
    return { dispose, refresh: async (checkDispatch, signal) => {
      assertCurrent()
      // One deadline for both original owners. A late reply cannot authorize a write.
      const controller = new AbortController()
      const read = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
      const timeout = 500, deadline = performance.now() + timeout
      const timer = setTimeout(() => controller.abort(), timeout)
      try {
        read.throwIfAborted()
        const [confirmed] = await observeRead(Promise.all([
          client.confirmGoalWorkerBinding(binding, { signal: read }), checkDispatch(read)
        ]), read)
        if (read.aborted || performance.now() >= deadline || confirmed !== true) throw unknown
        assertCurrent()
      } catch { throw unknown } finally { clearTimeout(timer); controller.abort() }
    } }
  } catch (error) {
    dispose()
    if (error instanceof AgentMuxError && error.code === 'CONTROL_REQUEST_CONFLICT') throw error
    throw unknown
  }
}

export function currentGoalExecutionStatus({ execution, originalRun, status }: GoalExecutionFacts): AgentMuxAgentRuntimeStatus | undefined {
  if (!status || 'target' in execution || status.session.agentSessionId !== execution.agentSessionId ||
      status.session.run.runId !== status.run.runId) return
  const sameRun = status.run.runId === execution.runId
  if (originalRun?.runId !== execution.runId || originalRun.state === 'running') return sameRun ? status : undefined
  if (status.run.state !== 'running' && status.runReplacement !== 'none') return
  if (!sameRun && (status.session.hostId !== execution.hostId || status.run.agentSessionId !== execution.agentSessionId)) return
  if (goalExecutionContinuity(execution.agentSessionId, execution.runId, status.session) !== 'unknown') return status
}
export function goalResponsibilityBasis(status: AgentMuxAgentRuntimeStatus | undefined): DemandResponsibilityBasis {
  const state = status?.session.semanticStatus
  return { stateEnteredAt: status?.session.currentActivity ? null : state?.stateEnteredAt ?? null, activityRevision: state?.currentActivityRevision ?? null,
    inputSubmissionId: status?.session.promptCompletionAdmission?.submissionId ?? status?.session.terminalPromptSubmission?.submissionId ?? null }
}
/** Only original Core/domain facts select a phase. Display text never participates. */
export function observeGoalExecution(goal: Demand, facts: GoalExecutionFacts, now: number, ambiguous = false,
  indexed?: { progress: ReadonlyMap<string, DemandProgress>; handoffs: ReadonlyMap<string, DemandExecutionReference | null> }): GoalResponsibilityRow {
  const execution = facts.execution
  const original = facts.originalRun?.runId === execution.runId ? facts.originalRun : undefined
  const ended = original?.state === 'exited' || original?.state === 'interrupted'
  const status = currentGoalExecutionStatus(facts)
  const resumedRunId = status && status.run.runId !== execution.runId ? status.run.runId : undefined
  const basis = goalResponsibilityBasis(status)
  const progress = indexed?.progress ?? latestDemandProgress(goal)
  const update = progress.get(demandExecutionKey(execution))
  const current = update && demandProgressBusinessCurrent(goal, update) ? update : undefined
  const row: GoalResponsibilityRow = { execution, binding: facts.inputConfirmed ? ambiguous ? 'ambiguous' : 'confirmed' : 'unconfirmed',
    phase: 'unknown', reason: facts.unknown ?? 'The original execution observation is unknown.', alert: 'unknown', basis,
    nextOwner: { kind: 'manager', agentSessionId: typeof goal.supervisorSessionId === 'string' ? goal.supervisorSessionId : null, ...(goal.supervisorSessionId && typeof goal.supervisorSessionId !== 'string' ? { agentReference: goal.supervisorSessionId } : {}), action: 'Inspect the original execution and its input.' },
    ...(status ? { observation: status.observation } : {}), ...(resumedRunId ? { resumedRunId } : {}),
    ...(basis.stateEnteredAt ? { stateSince: basis.stateEnteredAt } : {}),
    ...(update ? { progress: update } : {}) }
  const set = (phase: GoalResponsibilityPhase, reason: string, alert: GoalResponsibilityRow['alert'],
    kind: GoalResponsibilityRow['nextOwner']['kind'] = 'manager', action = 'Inspect the original work and record its next responsibility.') => {
    row.phase = phase; row.reason = reason; row.alert = alert
    row.nextOwner = { kind, agentSessionId: kind === 'worker' && !('target' in execution) ? execution.agentSessionId : kind === 'manager' && typeof goal.supervisorSessionId === 'string' ? goal.supervisorSessionId : null,
      ...(kind === 'worker' && 'target' in execution ? { agentReference: execution.target } : kind === 'manager' && goal.supervisorSessionId && typeof goal.supervisorSessionId !== 'string' ? { agentReference: goal.supervisorSessionId } : {}), action }
    return row
  }
  if (goal.status === 'done' || goal.status === 'cancelled') return set('closed', 'This Goal is closed; original execution and evidence are retained.', null)
  if (isClosedGoalPlanAttempt(facts.ticketState)) {
    const reason = { done: 'This Ticket has a signed passing review.', cancelled: 'This Ticket was cancelled.',
      previous: 'This attempt was replaced in the current Ticket plan.' }[facts.ticketState]
    return set('closed', reason, null, 'manager', 'Read the original attempt and its receipts in Goal history.')
  }
  if (facts.ticketState === 'changes') return set('rework', 'An independent review requested changes on this attempt.',
    null, 'manager', 'Read the review and continue this Ticket on the original thread.')
  if (facts.ticketState === 'unknown') return set('unknown', 'The Goal owner could not confirm the current Ticket state.',
    'unknown', 'manager', 'Read the Ticket and reconcile the missing or changed receipts.')
  const grounding = goal.grounding
  if (current?.managerVerified && current.phase === 'review' && current.groundingSubmissionId &&
    grounding?.submissionId === current.groundingSubmissionId && grounding?.alignmentRevision === goal.alignment?.revision)
    if (current.reviewForHuman === true && goal.status !== 'blocked' && goal.alignment && goal.alignment.criteria.length > 0 &&
      grounding.checks.length === goal.alignment.criteria.length && goal.alignment.criteria.every(c => grounding.checks.some(check => check.criterionId === c.id)) &&
      grounding.checks.every(check => check.outcome !== 'unknown' && check.evidence.length > 0 && check.evidence.every(isDemandEvidenceReference) && (check.outcome !== 'gap' || Boolean(check.note.trim()))))
      return set('result-review', current.summary, null, 'human', current.nextAction)
    else return set('result-review', 'The associated result still needs management follow-up for its gaps, unknowns or next responsibility.', 'manager-review', 'manager', current.nextAction)
  if (facts.collected) return set('result-review', 'This original worker report was collected. Management must verify the result and update the next step.', 'manager-review', 'manager', 'Verify the collected evidence and current Goal result; human acceptance is separate.')
  if (facts.report) return set('report-review', 'An original worker report awaits collection and verification.', 'manager-review', 'manager', 'Read and collect this original report, then update this Goal.')
  if (!facts.inputConfirmed) return set('unknown', facts.unknown ?? 'The original input is not confirmed. Keep its identity and inspect it before recovery.', 'unknown')
  if (current?.managerVerified && current.phase === 'handed-off') {
    const destination = (indexed?.handoffs ?? demandHandoffDestinations(goal)).get(demandExecutionKey(execution))
    if (!destination || sameDemandExecution(destination, execution)) return set('unknown', 'The accepted handoff has no confirmed responsible endpoint. Inspect the original Goal handoffs.', 'manager-review')
    const result = set('handed-off', current.summary, null, 'worker', current.nextAction)
    if ('target' in destination) { result.nextOwner.agentSessionId = null; result.nextOwner.agentReference = destination.target }
    else { result.nextOwner.agentSessionId = destination.agentSessionId; delete result.nextOwner.agentReference }
    return result
  }
  if (ended && !status && (facts.status || facts.unknown))
    return set('unknown', facts.unknown ?? 'The original Run ended but its Session continuity is unconfirmed. Check the original Session before reassigning work.', 'unknown')
  if (ended && (!resumedRunId || status?.run.state === 'exited' || status?.run.state === 'interrupted'))
    return set('ended', `The original Run ${original.state} without a collected result or accepted handoff.`, 'ended', 'manager', 'Recover the original Session or record the blocker and next responsibility.')
  if (ambiguous) return set('unknown', 'Several unresolved original executions share this Session and Run. Current task attribution requires management inspection.', 'unknown')
  if (!status || !original || status.run.state !== 'running')
    return set('unknown', facts.unknown ?? 'Current semantic facts are not confirmed on this original Run. Keep the original work and native input.', 'unknown')
  if (current?.phase === 'blocked') return set('blocked', current.summary, 'manager-review', 'manager', current.nextAction)
  if (current && !current.managerVerified && current.phase !== 'executing')
    return set('report-review', 'The worker declared a next step; management has not verified the waiting, result or handoff.', 'manager-review', 'manager', current.nextAction)
  const observation = status.observation, semantic = currentAgentSemanticStatus(status.session.semanticStatus)
  if (observation.semantic === 'unknown' || observation.semantic === 'unsupported' || observation.stale && observation.semantic === 'active')
    return set('unknown', facts.unknown ?? 'Semantic observation is unknown or stale. The original healthy Run and native input remain available.', 'unknown')
  if (semantic?.state === 'error') return set('blocked', 'Core reports an original native error; the uncompleted business responsibility needs follow-up.', 'error')
  if (observation.semantic === 'awaiting-input') return set('needs-input', 'The original Agent is waiting for an answer or permission.', 'manager-review', 'manager', 'Answer the exact original request or coordinate its responsible person.')
  if (observation.readiness === 'pending') return set('unknown', 'Input readiness is not confirmed. Inspect the original request or handshake; native input remains available.', 'unknown')
  if (current?.managerVerified && current.phase === 'waiting-external' && current.waiting && current.evidence.length && JSON.stringify(current.basis) === JSON.stringify(basis))
    return set('waiting-external', `${current.summary} Resume when: ${current.waiting.resumeWhen}`, null, 'external', current.nextAction)
  if (observation.semantic === 'active') return set('executing', row.resumedRunId ? 'Core confirms activity on the semantic continuation of the original execution.' : 'Core confirms activity on this original execution Run.', null, 'worker', 'Continue the original task and report progress, blockers and delivery.')
  if (observation.semantic === 'idle') {
    if (!basis.stateEnteredAt || basis.stateEnteredAt > now) return set('unknown', 'Core confirms idle but its start time and the original task outcome are unconfirmed.', 'unknown')
    const due = basis.stateEnteredAt + GOAL_IDLE_GRACE_MS
    if (now < due) { set('idle-grace', 'The original turn ended; its report or handoff may still be arriving.', null, 'worker', 'Return the original report or declare the next responsibility.'); row.nextCheckAt = due; return row }
    return set('stalled', 'The original Agent remains idle without a verified report, waiting condition or handoff.', 'stalled', 'manager', 'Inspect the original Agent, collect its result or arrange explicit continuation.')
  }
  return row
}

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new AgentMuxError('Invalid Goal responsibility observation.', 'CONTROL_PROTOCOL_ERROR')
  return value as Record<string, unknown>
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new AgentMuxError('Invalid Goal responsibility identity or explanation.', 'CONTROL_PROTOCOL_ERROR')
  return value
}
function time(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new AgentMuxError('Invalid Goal responsibility observation time.', 'CONTROL_PROTOCOL_ERROR')
  return value
}
function qualified(value: Record<string, unknown>): { agentReference?: DemandSpaceMemberReference } {
  if (value.agentReference === undefined) return {}
  const ref = parseGoalAgentReference(value.agentReference, 'CONTROL_PROTOCOL_ERROR')
  if (typeof ref === 'string' || value.agentSessionId !== null) throw new AgentMuxError('Qualified management observation cannot also name a bare Session.', 'CONTROL_PROTOCOL_ERROR')
  return { agentReference: ref }
}
export function parseGoalResponsibility(value: unknown, references: readonly DemandExecutionReference[]): GoalResponsibilityObservation {
  const p = record(value, ['scope', 'observedAt', 'supervisor', 'executions'])
  const s = record(p.supervisor, ['agentSessionId', 'agentReference', 'hostId', 'runId', 'state', 'reason'])
  if (!['available', 'busy', 'blocked', 'ended', 'unknown', 'missing'].includes(String(s.state))) throw new AgentMuxError('Invalid original Supervisor observation.', 'CONTROL_PROTOCOL_ERROR')
  if (!Array.isArray(p.executions)) throw new AgentMuxError('Goal responsibility requires original execution observations.', 'CONTROL_PROTOCOL_ERROR')
  const seen = new Set<string>()
  const executions = p.executions.map(value => {
    const r = record(value, ['execution', 'binding', 'phase', 'reason', 'nextOwner', 'alert', 'basis', 'observation', 'resumedRunId', 'stateSince', 'nextCheckAt', 'progress'])
    const execution = parseDemandExecutionReference(r.execution), key = JSON.stringify(execution)
    if (!references.some(ref => sameDemandExecution(ref, execution)) || seen.has(key)) throw new AgentMuxError('Responsibility belongs to another or duplicate original execution.', 'CONTROL_PROTOCOL_ERROR')
    seen.add(key)
    if (!['confirmed', 'unconfirmed', 'ambiguous'].includes(String(r.binding)) ||
      !['executing', 'idle-grace', 'stalled', 'needs-input', 'blocked', 'waiting-external', 'report-review', 'result-review', 'rework', 'handed-off', 'ended', 'unknown', 'closed'].includes(String(r.phase)) ||
      r.alert !== null && !['stalled', 'error', 'ended', 'manager-review', 'unknown'].includes(String(r.alert))) throw new AgentMuxError('Invalid original responsibility phase.', 'CONTROL_PROTOCOL_ERROR')
    const next = record(r.nextOwner, ['kind', 'agentSessionId', 'agentReference', 'action'])
    if (!['worker', 'manager', 'human', 'external'].includes(String(next.kind))) throw new AgentMuxError('Invalid next responsibility.', 'CONTROL_PROTOCOL_ERROR')
    const resumedRunId = r.resumedRunId === undefined ? undefined : text(r.resumedRunId)
    const observation = r.observation === undefined ? undefined : parseAgentObservation(r.observation, resumedRunId ? { runId: resumedRunId } : execution)
    if (resumedRunId && (resumedRunId === execution.runId || 'target' in execution || !observation ||
        r.phase === 'ended' && observation.process === 'running'))
      throw new AgentMuxError('Invalid semantic continuation Run or conflicting execution state.', 'CONTROL_PROTOCOL_ERROR')
    const progress = r.progress === undefined ? undefined : parseDemandProgress(r.progress)
    if (progress && !sameDemandExecution(progress.execution, execution)) throw new AgentMuxError('Progress belongs to another execution.', 'CONTROL_PROTOCOL_ERROR')
    return { execution, binding: r.binding as GoalResponsibilityRow['binding'], phase: r.phase as GoalResponsibilityPhase,
      reason: text(r.reason), alert: r.alert as GoalResponsibilityRow['alert'], basis: parseDemandResponsibilityBasis(r.basis),
      nextOwner: { kind: next.kind as GoalResponsibilityRow['nextOwner']['kind'], agentSessionId: next.agentSessionId === null ? null : text(next.agentSessionId), ...qualified(next), action: text(next.action) },
      ...(observation ? { observation } : {}), ...(resumedRunId ? { resumedRunId } : {}), ...(r.stateSince === undefined ? {} : { stateSince: time(r.stateSince) }),
      ...(r.nextCheckAt === undefined ? {} : { nextCheckAt: time(r.nextCheckAt) }), ...(progress ? { progress } : {}) }
  })
  if (executions.length !== references.length) throw new AgentMuxError('Original execution observations are incomplete.', 'CONTROL_PROTOCOL_ERROR')
  return { scope: text(p.scope), observedAt: time(p.observedAt), supervisor: { agentSessionId: s.agentSessionId === null ? null : text(s.agentSessionId), ...qualified(s),
    state: s.state as GoalSupervisorObservation['state'], reason: text(s.reason), ...(s.hostId === undefined ? {} : { hostId: text(s.hostId) }), ...(s.runId === undefined ? {} : { runId: text(s.runId) }) }, executions }
}
