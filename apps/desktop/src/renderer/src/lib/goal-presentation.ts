import { goalText } from './goal-text'
import { demandAgentReferenceKey } from '@agentmux/demand/relations'
import type { DemandSpaceMemberReference } from '@agentmux/demand/relations'
import { pendingGoalDecision, alignmentConfirmationIssue, goalConclusion, goalReviewFacts, groundingAcceptanceIssue, isDemandEvidenceReference } from '@agentmux/demand/goals'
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
  if (patrol.purpose === 'decision') return goalText('Decision notification', '决定通知')
  if (patrol.purpose === 'plan') return goalText('Plan requested', '已请求制定计划')
  if (patrol.purpose === 'confirmation') return goalText('Continuation requested', '已请求继续')
  if (patrol.purpose === 'advance') return goalText('Supervisor reminder prepared', '已准备好提醒负责人')
  return patrol.executions.length ? goalText('Inspection requested', '已请求检查') : goalText('Advancement requested', '已请求推进')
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
  const ownerIssue = !demand.supervisorSessionId || supervisor?.state === 'missing' ? goalText('No Supervisor', '暂无负责人')
    : supervisor?.state === 'ended' ? goalText('Supervisor stopped', '负责人已停止运行') : goalText('Supervisor unconfirmed', '负责人状态未确认')
  const handoffVerification: GoalNextStepFact | undefined = handoff?.delivery === 'confirmed'
    ? { stage: 'agents', text: goalText('Awaiting Mote verification', '等待 Mote 核验'), source: { kind: 'closeout', operationId: handoff.operationId }, action: 'handoff' }
    : undefined
  if (conclusion.kind === 'cancelled') return { stage: 'finished', text: goalText('Cancelled', '已取消'), source: { kind: 'goal' } }
  if (conclusion.kind === 'closed') return { stage: 'finished', text: goalText('Closed', '已关闭'), source: grounding ? resultSource : { kind: 'goal' } }
  if (conclusion.kind === 'finished-unverified') return { stage: 'finished', mark: 'unknown', text: goalText('Closed with unverified results', '已结案，仍有结果未核实'), source: resultSource }
  if (conclusion.kind === 'finished' || conclusion.kind === 'finished-with-gaps') {
    return { stage: 'finished', text: conclusion.kind === 'finished' ? goalText('Accepted · Finished', '已验收并结束') : goalText('Accepted with gaps · Finished', '已带缺口验收并结束'), source: resultSource }
  }
  const decision = pendingGoalDecision(demand)
  if (decision) return { stage: 'you', text: decision.question, action: 'answer', source: { kind: 'decision', decisionId: decision.id } }
  const { gaps, unknown: unverified, planReview, ready: resultReady, ticketOnly, checkScope } = goalReviewFacts(demand)
  const hasGaps = gaps > 0
  if (conclusion.kind === 'accepted-open') return { stage: 'agents',
    text: hasGaps ? goalText('Accepted with gaps · Goal open', '已带缺口验收，目标仍开放') : goalText('Accepted · Goal open', '已验收，目标仍开放'), source: resultSource }
  const unknown = unverified.length
  const reportDecision = demand.status === 'in_review' && (unknown > 0 || resultReady && (!handoff || hasGaps))
  if (handoff?.delivery === 'unconfirmed' && !reportDecision) return { stage: 'attention', text: goalText('Mote handoff unconfirmed', '尚未确认 Mote 收到交接'), source: { kind: 'closeout', operationId: handoff.operationId }, action: 'handoff' }
  if (conclusion.kind === 'marked-done') return handoffVerification ??
    { stage: 'attention', text: grounding ? goalText('Marked done · Result not accepted', '已标记完成，成果未验收') : goalText('Marked done · No verification report', '已标记完成，尚无核验报告'), source: resultSource, action: 'handoff' }
  if (demand.status !== 'done' && !reportDecision) {
    if (retained?.phase === 'selecting-access') return { stage: 'attention', text: goalText('Choose task connections · No task submitted', '请选择任务连接，尚未提交任务'), source: { kind: 'goal' } }
    if (retainedGoalInputHere(retainedInput, demand.id) && !retained) return { stage: 'unknown', text: goalText('Original task input unreadable · Retained', '原任务输入暂不可读，已保留'), source: { kind: 'goal' } }
    const currentStart = goalStartNextRow(demand)
    const retainedReference = retainedStart?.agentReference
    const retainedRecord = retainedReference && demand.dispatches?.find(value => value.operationId === retainedStart?.operationId &&
      'target' in value && demandAgentReferenceKey(value.target) === demandAgentReferenceKey(retainedReference))
    const businessRequest = retainedRecord?.stage === 'requested' && retainedRecord.request.goalUpdatedAt === retainedStart?.expectedUpdatedAt
    const businessRejection = retainedRecord?.stage === 'rejected' && retainedRecord.expectedUpdatedAt === retainedStart?.expectedUpdatedAt
    const historicalRejection = businessRejection && currentStart?.start.operationId !== retainedRecord.operationId
    if ((businessRequest || businessRejection && !historicalRejection) && retainedStart?.agentReference)
      return { stage: 'attention', text: businessRequest ? goalText('Task saved before input preparation · Continue the original request', '任务已保存，请继续原请求') : goalText('Task request rejected · Review before preparing a current task', '任务请求已被拒绝，请核对后再发起'),
        source: { kind: 'start', operationId: retainedStart.operationId, agentReference: retainedStart.agentReference } }
    if (retainedStart && !historicalRejection && retainedStart.goalId === demand.id && !demand.dispatches?.some(start => start.operationId === retainedStart.operationId && start.stage === 'confirmed'))
      return { stage: retainedStart.phase === 'not-attempted' ? 'attention' : 'unknown',
        text: retainedStart.phase === 'not-attempted' ? goalText('Original task retained · Not submitted', '原任务已保留，尚未提交') : goalText('Original task input unconfirmed', '尚未确认原任务输入'),
        source: { kind: 'start', operationId: retainedStart.operationId, ...(retainedStart.agentReference ? { agentReference: retainedStart.agentReference } : { agentSessionId: retainedStart.sessionId }) } }
    const loop = demand.goalLoop
    if (loop?.state === 'waiting' && loop.pauseReason === 'input-unconfirmed') {
      return { stage: 'unknown', text: loop.canCheckDelivery
        ? goalText('Delivery uncertain · Check before sending again', '尚未确认送达，请先核对原请求') : goalText('Automatic progress paused · Check the original request', '自动推进已暂停，请核对原请求'),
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
      const subject = patrol.executions.length ? goalText('Inspection', '检查请求') : goalText('Goal advance request', '目标推进请求')
      const text = { unknown: goalText(`${subject} delivery unconfirmed`, `${subject}尚未确认送达`), missing: goalText(`${subject} saved · Not delivered`, `${subject}已保存，尚未送达`),
        prepared: goalText(`${subject} prepared · Awaiting input`, `${subject}已准备好，等待输入`), delivered: patrol.executions.length ? goalText('Inspection delivered · Awaiting report', '检查请求已送达，等待报告') : goalText('Goal advance request delivered · Supervisor to proceed', '推进请求已送达，等待负责人处理') }[observed.state]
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
        text: supervisorUnavailable ? goalText(`Changes requested · ${ownerIssue}`, `已要求修改，${ownerIssue}`) : delegated.next
      }
      return { stage: DELEGATION_STAGE[state], text: delegated.next, source,
        ...(['question', 'unknown', 'exited'].includes(state) ? { action: 'inspect-work' as const } : {}) }
    }
    const start = currentStart
    if (start) {
      const source: GoalNextStepSource = { kind: 'start', operationId: start.start.operationId, ...('target' in start.start ? { agentReference: start.start.target } : { hostId: start.start.hostId, agentSessionId: start.start.agentSessionId }), ...(start.start.runId === undefined ? {} : { runId: start.start.runId }) }
      if (start.state === 'unknown' && start.observation && start.start.stage === 'confirmed' && supervisorUnavailable) {
        return handoffVerification ?? { stage: START_STAGE[start.state], text: goalText('Original execution unconfirmed · Needs verification', '原执行状态未知，需要核验'), source, action: 'handoff' }
      }
      return { stage: START_STAGE[start.state], text: start.next, source,
        ...(start.state === 'working' ? {} : { action: 'inspect-work' as const }) }
    }
  }
  if (!alignment || alignmentConfirmationIssue(alignment)) return handoffVerification ?? {
    stage: 'define', text: !alignment ? goalText('Goal needs an outline', '请补充目标说明')
      : alignment.openQuestions.length ? goalText('Open questions · Clarify the goal', '仍有疑问，请澄清目标') : goalText('Success criteria needed', '请补充验收标准'),
    source: definitionSource, action: 'clarify'
  }
  if (alignment.confirmedAt === null) {
    if (handoffVerification) return handoffVerification
    if (!demand.supervisorSessionId) return { stage: 'you', text: goalText('Goal ready for confirmation', '需要你确认目标'), source: definitionSource, action: 'review-proposal' }
    return { stage: supervisorUnavailable || supervisor?.state === 'blocked' ? 'attention' : 'agents',
      text: supervisorUnavailable ? goalText(`${ownerIssue} · Review the proposal`, `${ownerIssue}，请审阅提案`) :
        supervisor?.state === 'blocked' ? goalText('Supervisor blocked · Review the proposal', '负责人受阻，请审阅提案') :
        supervisor?.state === 'busy' ? goalText('Supervisor busy · Proposal ready', '负责人正忙，提案已就绪') : goalText('Supervisor can confirm the goal', '等待负责人确认目标'),
      source: definitionSource, action: 'review-proposal' }
  }
  if (!planReview && demand.planStateIssue) return { stage: 'unknown', text: goalText('Plan progress unavailable · Check the original plan', '暂时无法读取进度，请查看原计划'), source: { kind: 'plan' } }
  if (!planReview && demand.status === 'blocked') return handoffVerification ?? {
    stage: 'attention', text: supervisorUnavailable ? goalText(`Work blocked · ${ownerIssue}`, `工作受阻，${ownerIssue}`) : goalText('Work blocked · Review with Supervisor', '工作受阻，请与负责人核对'),
    source: { kind: 'goal' }, ...(supervisorUnavailable ? { action: 'handoff' as const } : {}) }
  const { planState } = demand
  if (planState && demand.status !== 'blocked' && !planReview) {
    const ready = goalReadyTickets(planState)
    const first = ready[0]
    const nextTicket = first && demand.plan?.nodes.find(node => node.id === first.id)
    if (nextTicket) {
      const unrecorded = planState.nodes.every(node => node.attempts === 0) ? goalText(' · No attempts recorded', '，暂无执行记录') : ''
      const blocked = supervisor?.state === 'blocked'
      const needsOwner = !nextTicket.claimOpen && (supervisorUnavailable || blocked)
      const next = nextTicket.claimOpen ? goalText('Open for Agent claim', '可由 Agent 领取')
        : nextTicket.executor ? goalText('Supervisor to dispatch', '等待负责人派发') : goalText('Supervisor to assign', '等待负责人分工')
      if (needsOwner && handoffVerification) return handoffVerification
      return { stage: needsOwner ? 'attention' : 'agents',
        text: needsOwner ? goalText(`${blocked ? 'Supervisor blocked' : ownerIssue} · ${ready.length} ready${unrecorded}`, `${blocked ? '负责人受阻' : ownerIssue}，${ready.length} 项工单就绪${unrecorded}`)
          : goalText(`${ready.length} ${ready.length === 1 ? 'Ticket' : 'Tickets'} ready${unrecorded} · ${next}`, `${ready.length} 项工单就绪${unrecorded}，${next}`),
        source: { kind: 'plan' }, action: needsOwner && (supervisor || !demand.supervisorSessionId) ? 'assign' : 'view-ready' }
    }
  }
  if (!grounding) {
    const needsReport = supervisorUnavailable && (demand.status === 'in_progress' || planReview === 'awaiting-report')
    return handoffVerification ?? { stage: needsReport ? 'attention' : 'agents',
      text: planReview === 'awaiting-report' ? goalText('Plan complete · Awaiting result report', '计划已完成，等待成果报告') : needsReport
        ? goalText(`Goal confirmed · ${ownerIssue}`, `目标已确认，${ownerIssue}`)
        : goalText('Goal agreed · No result report', '目标已确认，尚无成果报告'),
      source: { kind: 'goal' }, ...(needsReport ? { action: 'handoff' as const } : {}) }
  }
  if (grounding.alignmentRevision !== alignment.revision) return handoffVerification ?? {
    stage: 'attention', text: goalText('Results need updating', '成果需要更新'), source: resultSource, ...(supervisorUnavailable ? { action: 'handoff' as const } : {})
  }
  if (resultReady) {
    if (handoffVerification && (!hasGaps || demand.status !== 'in_review'))
      return { ...handoffVerification, source: resultSource, text: hasGaps ? goalText('Mote to check the reported gaps', '等待 Mote 核对报告中的缺口')
        : ticketOnly.length ? goalText('Mote to check coverage', '等待 Mote 核对核验范围') : goalText('Mote to finish the verified result', '等待 Mote 核验后结案') }
    if (checkScope) return { stage: 'attention', text: goalText('Tickets passed · Check the full goal', '工单已通过，请核对整体目标'),
      source: resultSource, action: 'verify-scope' }
    return { stage: 'you', text: hasGaps ? goalText('Your turn · Review reported gaps', '需要你审阅报告中的缺口') : goalText('Your turn · Review results', '需要你审阅成果'), source: resultSource, action: 'review-results' }
  }
  if (unknown) return { stage: 'attention', mark: 'unknown',
    text: hasGaps ? goalText(`${gaps} ${gaps === 1 ? 'gap' : 'gaps'} · ${unknown} unverified`, `${gaps} 项有缺口，${unknown} 项未核实`) : goalText(`${unknown} ${unknown === 1 ? 'result needs' : 'results need'} verification`, `${unknown} 项结果待核实`),
    source: resultSource, action: 'review-results' }
  return handoffVerification ?? { stage: 'attention', text: goalText('Results need checking', '成果需要核对'), source: resultSource,
    ...(supervisorUnavailable && demand.status === 'in_review' ? { action: 'handoff' as const } : {}) }
}

/** Short reading feedback only. Acceptance authority remains in the domain validator. */
export function goalResultExplanation(demand: Pick<DemandRecord, 'alignment' | 'grounding'>): string | null {
  const { alignment, grounding } = demand
  if (!grounding || groundingAcceptanceIssue(alignment, grounding) === null) return null
  if (!alignment || alignment.criteria.length === 0) return goalText('Define the goal and success criteria before accepting this report.', '请先明确目标和验收标准，再验收报告。')
  if (!alignment.confirmedAt) return goalText('Confirm the current goal before accepting these results.', '请先确认当前目标，再验收成果。')
  if (grounding.alignmentRevision !== alignment.revision) return goalText('This report needs checking against the current goal.', '请按当前目标重新核对这份报告。')
  const checks = new Map(grounding.checks.map(check => [check.criterionId, check]))
  if (checks.size !== alignment.criteria.length || alignment.criteria.some(criterion => !checks.has(criterion.id))) return goalText('Some success criteria have no matching result check.', '部分验收标准缺少对应的核验结果。')
  if (grounding.checks.some(check => check.outcome === 'unknown')) return goalText('Some results are still unknown.', '部分结果尚未核实。')
  if (grounding.checks.some(check => !check.evidence.length || check.evidence.some(reference => !isDemandEvidenceReference(reference)))) return goalText('Some checks are missing locatable evidence.', '部分核验结果缺少可定位的证据。')
  if (grounding.checks.some(check => check.outcome === 'gap' && !check.note.trim())) return goalText('A reported gap still needs an explanation.', '报告中的缺口还需要说明。')
  if (grounding.checks.some(check => check.outcome === 'gap')) return goalText('Gaps remain. Accepting this result keeps those gaps in the record.', '成果仍有缺口，验收后会保留缺口记录。')
  return goalText('These results are not ready to accept.', '这些成果尚不具备验收条件。')
}
