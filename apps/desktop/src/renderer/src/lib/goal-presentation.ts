import { demandAgentReferenceKey } from '@agentmux/demand/relations'
import type { DemandSpaceMemberReference } from '@agentmux/demand/relations'
import { pendingGoalDecision, alignmentConfirmationIssue, goalConclusion, goalPlanReviewState, groundingAcceptanceIssue, isDemandEvidenceReference, isCurrentGroundingAccepted } from '@agentmux/demand/goals'
import { delegationWorkerHostId } from '@agentmux/demand/delegations'
import type { DemandPatrol } from '@agentmux/demand/goal-patrol'
import type { DemandRecord } from './global-demand-board'
import { goalDelegationNextRow, type GoalDelegationRow } from './goal-delegation-presentation'
import { readGoalFiniteStartIntent } from './goal-finite-start'
import { goalStartNextRow, type GoalStartRow } from './goal-start-presentation'

/**
 * Whose turn a Goal is, for grouping and marking the list. Reading projection only: it
 * authorizes no confirmation, acceptance, input or recovery.
 * - define: the target still needs shaping in discussion
 * - you: a person's confirmation or result review is the next step
 * - agents: an Agent owns the next step and nothing is known to be wrong
 * - attention: something stopped, is stale or unverified and needs a decision
 * - unknown: the original observation is missing; nothing is inferred
 * - finished: the Goal has a recorded conclusion
 */
export const GOAL_STAGES = ['you', 'attention', 'define', 'agents', 'unknown', 'finished'] as const
export type GoalStage = (typeof GOAL_STAGES)[number]
export function goalPatrolRequestLabel(patrol: DemandPatrol): string {
  if (patrol.purpose === 'decision') return 'Decision notification'
  if (patrol.purpose === 'plan') return 'Plan requested'
  if (patrol.purpose === 'confirmation') return 'Continuation requested'
  if (patrol.purpose === 'advance') return 'Supervisor reminder prepared'
  return patrol.executions.length ? 'Inspection requested' : 'Advancement requested'
}
export type GoalNextStepSource =
  | { kind: 'definition'; revision: number | null }
  | { kind: 'results'; submissionId: string | null; revision: number | null }
  | ({ kind: 'start'; operationId: string; runId?: string } & ({ hostId?: string; agentSessionId: string; agentReference?: never } | { agentReference: DemandSpaceMemberReference; hostId?: never; agentSessionId?: never }))
  | { kind: 'delegation'; operationId: string; sourceMessageId: string; hostId: string; agentSessionId: string; runId: string; replyMessageId?: string }
  | { kind: 'patrol'; operationId: string }
  | { kind: 'closeout'; operationId: string }
  | { kind: 'decision'; decisionId: string }
  | { kind: 'loop'; loopId: string; revision: number }
  | { kind: 'plan' }
  | { kind: 'goal' }
export type GoalNextStepFact = { stage: GoalStage; text: string; source: GoalNextStepSource; action?: 'answer' | 'assign' | 'handoff' | 'review-results' | 'review-proposal' | 'view-ready' | 'clarify' | 'inspect-work' | 'inspect-loop' | 'verify-scope'; mark?: 'unknown' }
type GoalNextStepInput = Pick<DemandRecord, 'id' | 'decisionRequests' | 'alignment' | 'grounding' | 'closures' | 'status' | 'supervisorSessionId' | 'delegations' | 'delegationObservations' | 'delegationObservationIssue' | 'dispatches' | 'startObservations' | 'patrols' | 'patrolObservations' | 'plan' | 'planState' | 'closeoutHandoff' | 'responsibility' | 'resultScope' | 'goalLoop' | 'planStateIssue'>

/** Navigation only. Neither opening the next step nor reading a report authorizes a write. */
export function goalReadingTarget(action: GoalNextStepFact['action']) {
  switch (action) {
    case 'clarify': case 'review-proposal': return 'definition'
    case 'review-results': case 'verify-scope': return 'results'
    case 'inspect-loop': return 'loop'
    case 'inspect-work': return 'work'
    case 'view-ready': return 'plan'
  }
}

export type GoalReadingTarget = NonNullable<ReturnType<typeof goalReadingTarget>>

/** Provenance follows a single submission. Never infer coverage from the wording of a report. */
function goalTicketOnlyChecks({ grounding, resultScope, alignment }: Pick<DemandRecord, 'grounding' | 'resultScope' | 'alignment'>) {
  return grounding && grounding.acceptedAt === null && grounding.alignmentRevision === alignment?.revision &&
    resultScope?.submissionId === grounding.submissionId ? resultScope.ticketOnly : []
}

/** The report, not the delivery count, determines the review path in every view. */
export function goalReviewFacts(goal: Pick<GoalNextStepInput, 'alignment' | 'grounding' | 'status' | 'resultScope' | 'closeoutHandoff'>) {
  const { alignment, grounding, status, closeoutHandoff } = goal
  const gaps = grounding?.checks.reduce((count, check) => count + Number(check.outcome === 'gap'), 0) ?? 0
  const unknown = goalUnknownResultsForClosure(goal)
  const ticketOnly = goalTicketOnlyChecks(goal)
  const planReview = goalPlanReviewState(status, alignment, grounding)
  const ready = planReview ? planReview === 'awaiting-acceptance'
    : Boolean(status !== 'done' && grounding && groundingAcceptanceIssue(alignment, grounding, true) === null)
  const checkScope = planReview === 'awaiting-acceptance' && !gaps && ticketOnly.length > 0 && !closeoutHandoff
  return { gaps, unknown, ticketOnly, planReview, ready, checkScope }
}

const DELEGATION_STAGE: Record<GoalDelegationRow['state'], GoalStage> = {
  // A worker report is collected and verified by the Supervisor Agent before a person reviews it.
  report: 'agents', collected: 'agents', changes: 'agents', working: 'agents', accepted: 'finished',
  question: 'attention', exited: 'attention', unknown: 'unknown'
}
const START_STAGE: Record<GoalStartRow['state'], GoalStage> = { review: 'attention', continuation: 'attention', working: 'agents', unknown: 'unknown', requested: 'attention', rejected: 'attention' }
function retainedGoalInputHere(value: unknown, goalId: string): boolean {
  if (value === undefined) return false
  if (value && typeof value === 'object' && 'goalId' in value && typeof value.goalId === 'string' && value.goalId !== goalId &&
      readGoalFiniteStartIntent(value, value.goalId)) return false
  return true
}

/** Reading budget only; these retained objects do not grant input or completion. */
export function goalHasOriginalWork(demand: Pick<DemandRecord, 'id' | 'dispatches' | 'delegations' | 'patrols' | 'responsibility'>, retainedStart?: unknown): boolean {
  return Boolean(demand.dispatches?.some(item => item.execution === 'finite') || demand.delegations?.length ||
    readGoalFiniteStartIntent(retainedStart, demand.id)?.phase !== 'selecting-access' && retainedGoalInputHere(retainedStart, demand.id) ||
    demand.patrols?.some(item => item.purpose === undefined) || demand.responsibility?.executions.length)
}

/** Display the owner facts. Business status is not an acknowledgement. */
export function goalNextStep(demand: GoalNextStepInput): string {
  return goalNextStepFact(demand).text
}

export function goalReadyTickets(planState: GoalNextStepInput['planState']) {
  return planState?.nodes.filter(node => node.state === 'ready') ?? []
}

/** One branch decides both the sentence and its stage, so they cannot drift apart. */
export function goalNextStepFact(demand: GoalNextStepInput, retainedInput?: unknown): GoalNextStepFact {
  const retained = readGoalFiniteStartIntent(retainedInput, demand.id)
  const retainedStart = retained?.phase === 'selecting-access' ? undefined : retained
  const { alignment, grounding } = demand
  const resultSource: GoalNextStepSource = { kind: 'results', submissionId: grounding?.submissionId ?? null, revision: alignment?.revision ?? null }
  const definitionSource: GoalNextStepSource = { kind: 'definition', revision: alignment?.revision ?? null }
  const conclusion = goalConclusion(demand)
  const handoff = demand.closeoutHandoff
  const supervisor = demand.responsibility?.supervisor
  const supervisorUnavailable = !demand.supervisorSessionId || !supervisor ||
    supervisor.state === 'unknown' || supervisor.state === 'missing' || supervisor.state === 'ended'
  const ownerIssue = !demand.supervisorSessionId || supervisor?.state === 'missing' ? 'No Supervisor'
    : supervisor?.state === 'ended' ? 'Supervisor stopped' : 'Supervisor unconfirmed'
  const handoffVerification: GoalNextStepFact | undefined = handoff?.delivery === 'confirmed'
    ? { stage: 'agents', text: 'Awaiting Mote verification', source: { kind: 'closeout', operationId: handoff.operationId }, action: 'handoff' }
    : undefined
  if (conclusion.kind === 'cancelled') return { stage: 'finished', text: 'Cancelled', source: { kind: 'goal' } }
  if (conclusion.kind === 'closed') return { stage: 'finished', text: 'Closed', source: grounding ? resultSource : { kind: 'goal' } }
  if (conclusion.kind === 'finished-unverified') return { stage: 'finished', mark: 'unknown', text: 'Closed with unverified results', source: resultSource }
  if (conclusion.kind === 'finished' || conclusion.kind === 'finished-with-gaps') {
    return { stage: 'finished', text: conclusion.kind === 'finished' ? 'Accepted · Finished' : 'Accepted with gaps · Finished', source: resultSource }
  }
  const decision = pendingGoalDecision(demand)
  if (decision) return { stage: 'you', text: decision.question, action: 'answer', source: { kind: 'decision', decisionId: decision.id } }
  const { gaps, unknown: unverified, planReview, ready: resultReady, checkScope } = goalReviewFacts(demand)
  const hasGaps = gaps > 0
  if (conclusion.kind === 'accepted-open') return { stage: 'agents',
    text: hasGaps ? 'Accepted with gaps · Goal open' : 'Accepted · Goal open', source: resultSource }
  const unknown = unverified.length
  const reportDecision = demand.status === 'in_review' && (unknown > 0 || resultReady && (!handoff || hasGaps))
  if (handoff?.delivery === 'unconfirmed' && !reportDecision) return { stage: 'attention', text: 'Mote handoff unconfirmed', source: { kind: 'closeout', operationId: handoff.operationId }, action: 'handoff' }
  if (conclusion.kind === 'marked-done') return handoffVerification ??
    { stage: 'attention', text: grounding ? 'Marked done · Result not accepted' : 'Marked done · No verification report', source: resultSource, action: 'handoff' }
  if (demand.status !== 'done' && !reportDecision) {
    if (retained?.phase === 'selecting-access') return { stage: 'attention', text: 'Choose task connections · No task submitted', source: { kind: 'goal' } }
    if (retainedGoalInputHere(retainedInput, demand.id) && !retained) return { stage: 'unknown', text: 'Original task input unreadable · Retained', source: { kind: 'goal' } }
    const currentStart = goalStartNextRow(demand)
    const retainedReference = retainedStart?.agentReference
    const retainedRecord = retainedReference && demand.dispatches?.find(value => value.operationId === retainedStart?.operationId &&
      'target' in value && demandAgentReferenceKey(value.target) === demandAgentReferenceKey(retainedReference))
    const businessRequest = retainedRecord?.stage === 'requested' && retainedRecord.request.goalUpdatedAt === retainedStart?.expectedUpdatedAt
    const businessRejection = retainedRecord?.stage === 'rejected' && retainedRecord.expectedUpdatedAt === retainedStart?.expectedUpdatedAt
    const historicalRejection = businessRejection && currentStart?.start.operationId !== retainedRecord.operationId
    if ((businessRequest || businessRejection && !historicalRejection) && retainedStart?.agentReference)
      return { stage: 'attention', text: businessRequest ? 'Task saved before input preparation · Continue the original request' : 'Task request rejected · Review before preparing a current task',
        source: { kind: 'start', operationId: retainedStart.operationId, agentReference: retainedStart.agentReference } }
    if (retainedStart && !historicalRejection && retainedStart.goalId === demand.id && !demand.dispatches?.some(start => start.operationId === retainedStart.operationId && start.stage === 'confirmed'))
      return { stage: retainedStart.phase === 'not-attempted' ? 'attention' : 'unknown',
        text: retainedStart.phase === 'not-attempted' ? 'Original task retained · Not submitted' : 'Original task input unconfirmed',
        source: { kind: 'start', operationId: retainedStart.operationId, ...(retainedStart.agentReference ? { agentReference: retainedStart.agentReference } : { agentSessionId: retainedStart.sessionId }) } }
    const loop = demand.goalLoop
    if (loop?.state === 'waiting' && loop.pauseReason === 'input-unconfirmed') {
      return { stage: 'unknown', text: loop.canCheckDelivery
        ? 'Delivery uncertain · Check before sending again' : 'Automatic progress paused · Check the original request',
        source: { kind: 'loop', loopId: loop.loopId, revision: loop.revision }, action: 'inspect-loop' }
    }
    const patrols = demand.patrols ?? []
    let patrol: (typeof patrols)[number] | undefined
    for (let index = patrols.length - 1; index >= 0; index--) {
      const candidate = patrols[index]!
      if (candidate.purpose !== undefined) continue
      patrol = candidate
      break
    }
    const observed = patrol && demand.patrolObservations?.find(item => item.operationId === patrol.operationId)
    if (patrol && !patrol.report && observed && observed.state !== 'stale' && observed.state !== 'reported' && observed.state !== 'planned') {
      const subject = patrol.executions.length ? 'Inspection' : 'Goal advance request'
      const text = { unknown: `${subject} delivery unconfirmed`, missing: `${subject} saved · Not delivered`,
        prepared: `${subject} prepared · Awaiting input`, delivered: patrol.executions.length ? 'Inspection delivered · Awaiting report' : 'Goal advance request delivered · Supervisor to proceed' }[observed.state]
      return { stage: observed.state === 'unknown' ? 'unknown' : observed.state === 'missing' ? 'attention' : 'agents', text,
        source: { kind: 'patrol', operationId: patrol.operationId } }
    }
    const delegated = goalDelegationNextRow(demand)
    if (delegated) {
      const { delegation, state, replyMessageId } = delegated
      const source: GoalNextStepSource = { kind: 'delegation', operationId: delegation.operationId,
        sourceMessageId: delegation.sourceMessageId, hostId: delegationWorkerHostId(delegation),
        agentSessionId: delegation.workerAgentSessionId, runId: delegation.workerRunId, ...(replyMessageId ? { replyMessageId } : {}) }
      if (state === 'changes') return {
        stage: supervisorUnavailable ? 'attention' : 'agents', source, action: 'inspect-work',
        text: supervisorUnavailable ? `Changes requested · ${ownerIssue}` : delegated.next
      }
      return { stage: DELEGATION_STAGE[state], text: delegated.next, source,
        ...(['question', 'unknown', 'exited'].includes(state) ? { action: 'inspect-work' as const } : {}) }
    }
    const start = currentStart
    if (start) {
      const source: GoalNextStepSource = { kind: 'start', operationId: start.start.operationId, ...('target' in start.start ? { agentReference: start.start.target } : { hostId: start.start.hostId, agentSessionId: start.start.agentSessionId }), ...(start.start.runId === undefined ? {} : { runId: start.start.runId }) }
      if (start.state === 'unknown' && start.observation && start.start.stage === 'confirmed' && supervisorUnavailable) {
        return handoffVerification ?? { stage: START_STAGE[start.state], text: 'Original execution unconfirmed · Needs verification', source, action: 'handoff' }
      }
      return { stage: START_STAGE[start.state], text: start.next, source,
        ...(start.state === 'working' ? {} : { action: 'inspect-work' as const }) }
    }
  }
  if (!alignment || alignmentConfirmationIssue(alignment)) return handoffVerification ?? {
    stage: 'define', text: !alignment ? 'Goal needs an outline'
      : alignment.openQuestions.length ? 'Open questions · Clarify the goal' : 'Success criteria needed',
    source: definitionSource, action: 'clarify'
  }
  if (alignment.confirmedAt === null) {
    if (handoffVerification) return handoffVerification
    if (!demand.supervisorSessionId) return { stage: 'you', text: 'Goal ready for confirmation', source: definitionSource, action: 'review-proposal' }
    return { stage: supervisorUnavailable || supervisor?.state === 'blocked' ? 'attention' : 'agents',
      text: supervisorUnavailable ? `${ownerIssue} · Review the proposal` :
        supervisor?.state === 'blocked' ? 'Supervisor blocked · Review the proposal' :
        supervisor?.state === 'busy' ? 'Supervisor busy · Proposal ready' : 'Supervisor can confirm the goal',
      source: definitionSource, action: 'review-proposal' }
  }
  if (!planReview && demand.planStateIssue) return { stage: 'unknown', text: 'Plan progress unavailable · Check the original plan', source: { kind: 'plan' } }
  if (!planReview && demand.status === 'blocked') return handoffVerification ?? {
    stage: 'attention', text: supervisorUnavailable ? `Work blocked · ${ownerIssue}` : 'Work blocked · Review with Supervisor',
    source: { kind: 'goal' }, ...(supervisorUnavailable ? { action: 'handoff' as const } : {}) }
  const { planState } = demand
  if (planState && demand.status !== 'blocked' && !planReview) {
    const ready = goalReadyTickets(planState)
    const first = ready[0]
    const nextTicket = first && demand.plan?.nodes.find(node => node.id === first.id)
    if (nextTicket) {
      const unrecorded = planState.nodes.every(node => node.attempts === 0) ? ' · No attempts recorded' : ''
      const blocked = supervisor?.state === 'blocked'
      const needsOwner = !nextTicket.claimOpen && (supervisorUnavailable || blocked)
      const next = nextTicket.claimOpen ? 'Open for Agent claim'
        : nextTicket.executor ? 'Supervisor to dispatch' : 'Supervisor to assign'
      if (needsOwner && handoffVerification) return handoffVerification
      return { stage: needsOwner ? 'attention' : 'agents',
        text: needsOwner ? `${blocked ? 'Supervisor blocked' : ownerIssue} · ${ready.length} ready${unrecorded}`
          : `${ready.length} ${ready.length === 1 ? 'Ticket' : 'Tickets'} ready${unrecorded} · ${next}`,
        source: { kind: 'plan' }, action: needsOwner && (supervisor || !demand.supervisorSessionId) ? 'assign' : 'view-ready' }
    }
  }
  if (!grounding) {
    const needsReport = supervisorUnavailable && (demand.status === 'in_progress' || planReview === 'awaiting-report')
    return handoffVerification ?? { stage: needsReport ? 'attention' : 'agents',
      text: planReview === 'awaiting-report' ? 'Plan complete · Awaiting result report' : needsReport
        ? `Goal confirmed · ${ownerIssue}`
        : 'Goal agreed · No result report',
      source: { kind: 'goal' }, ...(needsReport ? { action: 'handoff' as const } : {}) }
  }
  if (grounding.alignmentRevision !== alignment.revision) return handoffVerification ?? {
    stage: 'attention', text: 'Results need updating', source: resultSource, ...(supervisorUnavailable ? { action: 'handoff' as const } : {})
  }
  if (resultReady) {
    if (handoffVerification && (!hasGaps || demand.status !== 'in_review'))
      return { ...handoffVerification, text: hasGaps ? 'Mote to check the reported gaps' : 'Mote to finish the verified result', source: resultSource }
    if (checkScope) return { stage: 'attention', text: 'Tickets passed · Check the full goal',
      source: resultSource, action: 'verify-scope' }
    return { stage: 'you', text: hasGaps ? 'Your turn · Review reported gaps' : 'Your turn · Review results', source: resultSource, action: 'review-results' }
  }
  if (unknown) return { stage: 'attention', mark: 'unknown',
    text: hasGaps ? `${gaps} ${gaps === 1 ? 'gap' : 'gaps'} · ${unknown} unverified` : `${unknown} ${unknown === 1 ? 'result needs' : 'results need'} verification`,
    source: resultSource, action: 'review-results' }
  return handoffVerification ?? { stage: 'attention', text: 'Results need checking', source: resultSource,
    ...(supervisorUnavailable && demand.status === 'in_review' ? { action: 'handoff' as const } : {}) }
}

/** A person can decide these outstanding results. The owner validates the actual reasons on write. */
export function goalUnknownResultsForClosure({ status, alignment, grounding }: Pick<DemandRecord, 'status' | 'alignment' | 'grounding'>) {
  if (status !== 'in_review' || !grounding || isCurrentGroundingAccepted(alignment, grounding)) return []
  const unknown = grounding.checks.filter(check => check.outcome === 'unknown')
  return unknown.length && groundingAcceptanceIssue(alignment, grounding, true, unknown.map(({ criterionId }) => ({ criterionId, reason: '' }))) === null ? unknown : []
}

/** Short reading feedback only. Acceptance authority remains in the domain validator. */
export function goalResultExplanation(demand: Pick<DemandRecord, 'alignment' | 'grounding'>): string | null {
  const { alignment, grounding } = demand
  if (!grounding || groundingAcceptanceIssue(alignment, grounding) === null) return null
  if (!alignment || alignment.criteria.length === 0) return 'Define the goal and success criteria before accepting this report.'
  if (!alignment.confirmedAt) return 'Confirm the current goal before accepting these results.'
  if (grounding.alignmentRevision !== alignment.revision) return 'This report needs checking against the current goal.'
  const checks = new Map(grounding.checks.map(check => [check.criterionId, check]))
  if (checks.size !== alignment.criteria.length || alignment.criteria.some(criterion => !checks.has(criterion.id))) return 'Some success criteria have no matching result check.'
  if (grounding.checks.some(check => check.outcome === 'unknown')) return 'Some results are still unknown.'
  if (grounding.checks.some(check => !check.evidence.length || check.evidence.some(reference => !isDemandEvidenceReference(reference)))) return 'Some checks are missing locatable evidence.'
  if (grounding.checks.some(check => check.outcome === 'gap' && !check.note.trim())) return 'A reported gap still needs an explanation.'
  if (grounding.checks.some(check => check.outcome === 'gap')) return 'Gaps remain. Accepting this result keeps those gaps in the record.'
  return 'These results are not ready to accept.'
}
