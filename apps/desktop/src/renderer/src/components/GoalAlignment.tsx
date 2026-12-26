import { goalLanguage, goalText } from '../lib/goal-text'
import companions from '@agentmux/client-ui/brand/illustrations/goals/goals-companions-header.png'
import type { GoalTicketFinding } from '@agentmux/demand/goal-grounding'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useRef, useState, type ReactNode } from 'react'
import { alignmentConfirmationIssue, goalConclusion, goalReviewFacts, groundingAcceptanceIssue, isCurrentGroundingAccepted, type DemandGroundingCheck, type UnknownGoalResult } from '@agentmux/demand/goals'
import { currentGoalConfirmationNotice, type GoalConfirmationRecipient } from '@agentmux/demand/goal-patrol'
import { Button } from '@agentmux/client-ui/components/Button'
import { useAppStore } from '../store'
import type { DemandProjection } from '../lib/global-demand-board'
import { useIconFeedback } from '../lib/use-icon-feedback'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { goalNextStepFact, goalResultExplanation } from '../lib/goal-presentation'
import { GoalEvidence } from './GoalEvidence'
import { GoalConfirmationSupervisorAvatar, useGoalConfirmationSupervisor } from './GoalAgentGroup'
import { refreshGoalDelegations } from '../lib/goal-delegation-work'
import { goalDiscussionRequestKey, type RequestGoalVerification, type GoalVerificationReceipt } from '../lib/goal-discussion-request'
import { GoalVerificationRequest } from './GoalVerificationRequest'
import { useGoalDiscussionRecipient } from '../lib/goal-discussion-recipient'
import { ConfirmationDialog } from './ConfirmationDialog'
import '../styles/goal-review.css'

const ThemeObjectGoalIcon = semanticIconComponent('object.goal')
const ThemeActionConfirmIcon = semanticIconComponent('action.confirm')
const ThemeActionAcceptResultsIcon = semanticIconComponent('action.accept-results')
const ThemeStatusCompletedIcon = semanticIconComponent('status.completed')
const ThemeStatusGapIcon = semanticIconComponent('status.gap')
const ThemeStatusUnknownIcon = semanticIconComponent('status.unknown')


type RevealAttempt = (nodeId: string, operationId: string, trigger: HTMLButtonElement) => void
type Acknowledgement = { kind: 'confirm'; revision: number; continueWith?: GoalConfirmationRecipient } | { kind: 'accept'; revision: number; submissionId: string; gaps: boolean; finish?: boolean; workRound?: number; unknownResults?: UnknownGoalResult[] }
type CloseoutDraft = { revision: number; submissionId: string; workRound: number; gaps: boolean; checks: { criterionId: string; text: string; note: string; reason: string }[] }
export type GoalAcknowledgementFeedback = {
  verification?: { review: string; receipt: GoalVerificationReceipt } | null
  pending: boolean; failure: { attempt: Acknowledgement; message: string } | null; reloadError: string | null }
export const EMPTY_GOAL_ACKNOWLEDGEMENT: GoalAcknowledgementFeedback = { pending: false, failure: null, reloadError: null }
export function GoalAcknowledgementRecovery({ goalId, feedback, onFeedbackChange }: {
  goalId: string; feedback: GoalAcknowledgementFeedback; onFeedbackChange: (patch: Partial<GoalAcknowledgementFeedback>) => void
}) {
  const refreshDemand = useAppStore(state => state.refreshDemand)
  const { failure, pending, reloadError } = feedback
  const acknowledgementPending = useRef(false)
  async function reload() {
    if (pending || acknowledgementPending.current) return
    acknowledgementPending.current = true; onFeedbackChange({ pending: true, reloadError: null })
    try { await refreshDemand(goalId); onFeedbackChange({ failure: null }) }
    catch (error) { onFeedbackChange({ reloadError: error instanceof Error ? error.message : String(error) }) }
    finally { acknowledgementPending.current = false; onFeedbackChange({ pending: false }) }
  }
  return failure ? <div className="goals-service" role="status" data-goal-acknowledgement-failure>{failure.attempt.kind === 'confirm' ? goalText('Goal confirmation', '目标确认') : goalText('Result acceptance', '成果验收')} {goalText('is unconfirmed. Your goal and current work are kept.', '尚无回执，目标和当前工作已保留。')} <span>{failure.message}</span><Button type="button" variant="primary" disabled={pending} onClick={() => void reload()}>{goalText('Reload current proposal', '重新加载当前提案')}</Button>{reloadError ? <span>{goalText('Reload failed:', '重新加载失败')} {reloadError}</span> : null}</div> : null
}

export function GoalAlignment({ demand, renderReportTools, findings, onRevealAttempt, emphasis, onGrill, onGrounding, motePending = null, closeoutFirst = false, feedback, onFeedbackChange }: { demand: DemandProjection; renderReportTools?: ((primary: boolean) => ReactNode) | undefined; onRevealAttempt?: RevealAttempt; findings?: ReadonlyMap<string, GoalTicketFinding> | undefined; emphasis?: 'definition' | 'results' | null; onGrill: () => void; onGrounding: RequestGoalVerification; motePending?: 'open' | 'grill' | 'grounding' | 'plan' | null; closeoutFirst?: boolean; feedback: GoalAcknowledgementFeedback; onFeedbackChange: (patch: Partial<GoalAcknowledgementFeedback>) => void }) {
  const confirmDemandGoal = useAppStore((state) => state.confirmDemandGoal)
  const acceptDemandResult = useAppStore((state) => state.acceptDemandResult)
  const recipient = useGoalDiscussionRecipient(demand.id)
  const alignment = demand.alignment, grounding = demand.grounding
  const conclusion = goalConclusion(demand)
  const active = useWorkbenchPresentationActive()
  const heading = useRef<HTMLHeadingElement>(null)
  const resultSection = useRef<HTMLElement>(null)
  const cue = useIconFeedback(JSON.stringify([demand.id, alignment?.revision]), active, heading)
  const focus = emphasis === undefined ? goalNextStepFact(demand).source.kind : emphasis
  const confirmIssue = alignmentConfirmationIssue(alignment)
  const supervisor = useGoalConfirmationSupervisor(demand, active && Boolean(demand.address && alignment && !alignment.confirmedAt && !confirmIssue &&
    demand.status !== 'done' && demand.status !== 'cancelled'))
  const confirmation = currentGoalConfirmationNotice(demand)
  const notification = confirmation && demand.patrolObservations?.find(item => item.operationId === confirmation.operationId)
  const gapIssue = groundingAcceptanceIssue(alignment, grounding, true)
  const stale = Boolean(alignment && grounding && grounding.alignmentRevision !== alignment.revision)
  const accepted = isCurrentGroundingAccepted(alignment, grounding)
  const { gaps, unknown, ticketOnly, checkScope, step } = goalReviewFacts(demand)
  const hasGaps = gaps > 0
  const canCloseWithUnknown = unknown.length > 0
  const [closing, setClosing] = useState(false)
  const [closeout, setCloseout] = useState<CloseoutDraft>()
  const workRound = demand.workRound ?? 0
  const currentCloseout = canCloseWithUnknown && closeout?.workRound === workRound && closeout?.revision === alignment?.revision && closeout?.submissionId === grounding?.submissionId
  function openCloseout() {
    if (!canCloseWithUnknown || !alignment || !grounding) return
    if (!currentCloseout) setCloseout({ revision: alignment.revision, submissionId: grounding.submissionId, workRound, gaps: hasGaps,
      checks: unknown.map(check => ({ criterionId: check.criterionId, note: check.note, reason: '',
        text: alignment.criteria.find(item => item.id === check.criterionId)!.text })) })
    setClosing(true)
  }
  const { pending, failure } = feedback
  const acknowledgementPending = useRef(false)
  async function acknowledge(attempt: Acknowledgement) {
    if (failure || pending || acknowledgementPending.current) return
    acknowledgementPending.current = true; onFeedbackChange({ pending: true, failure: null, reloadError: null })
    try {
      if (attempt.kind === 'confirm') {
        await confirmDemandGoal(demand.id, attempt.revision, attempt.continueWith)
        const confirmed = useAppStore.getState().demands[demand.id]?.alignment
        // Decoration consumes the original owner result; it never grants confirmation.
        if (confirmed?.revision === attempt.revision && confirmed.confirmedAt != null) {
          cue.play(JSON.stringify([demand.id, attempt.revision]), 'confirm')
        }
      }
      else await acceptDemandResult(demand.id, attempt.revision, attempt.submissionId, attempt.gaps, attempt.finish, attempt.unknownResults, attempt.workRound)
    } catch (error) { onFeedbackChange({ failure: { attempt, message: error instanceof Error ? error.message : String(error) } }) }
    finally { acknowledgementPending.current = false; onFeedbackChange({ pending: false }) }
  }
  const checks = new Map(grounding?.checks.map(check => [check.criterionId, check]) ?? [])
  const currentReport = Boolean(alignment && grounding && !stale)
  const compactAgreement = Boolean(alignment?.confirmedAt && !confirmIssue && !grounding && demand.status !== 'done' && !failure)
  const agentConfirmer = alignment?.confirmedBy?.kind === 'agent' ? alignment.confirmedBy : undefined
  const criterionIds = new Set(alignment?.criteria.map(criterion => criterion.id))
  const extraChecks = grounding?.checks.filter(check => !criterionIds.has(check.criterionId)) ?? []
  const resultExplanation = goalResultExplanation(demand)
  const missingDoneReport = conclusion.kind === 'marked-done' && !grounding
  const needsDefinition = focus === 'definition' || focus === 'results' && missingDoneReport && !alignment?.confirmedAt
  const useBrief = missingDoneReport && !alignment && Boolean(demand.description.trim())
  const clarify = !conclusion.closed && !alignment?.confirmedAt && Boolean(confirmIssue)
  const goalRequestButton = conclusion.closed ? null : <button type="button" className={!closeoutFirst && !failure && needsDefinition && (!alignment || confirmIssue) ? 'primary-button' : 'small-button'} data-goal-grill disabled={Boolean(motePending)} onClick={onGrill}>{motePending === 'grill' ? goalText('Sending request…', '正在发送请求…') : useBrief ? goalText('Draft criteria from brief', '根据说明拟定验收标准')
    : clarify && alignment?.openQuestions.length && recipient.kind === 'new' ? goalText('Ask Mote to clarify', '请 Mote 澄清') : recipient.requestLabel('grill')}</button>
  const goalRequestNote = conclusion.closed ? null : <span className="goals-request-action goals-caption">{recipient.description}</span>
  const ticketIds = new Set(ticketOnly)
  const prioritizeEvidence = (canCloseWithUnknown || checkScope) && !failure
  const review = JSON.stringify([demand.id, alignment?.revision, grounding?.submissionId])
  const verification = !conclusion.closed && alignment?.confirmedAt ? <GoalVerificationRequest
    key={review} receipt={feedback.verification?.review === review ? feedback.verification.receipt : undefined}
    onReceipt={receipt => onFeedbackChange({ verification: receipt ? { review, receipt } : null })}
    goalId={demand.id} original={recipient} scope={checkScope} paused={demand.goalLoop?.pauseReason === 'source-changed'}
    primary={prioritizeEvidence || !closeoutFirst && !failure && focus === 'results' && demand.status === 'done' && !grounding}
    busy={Boolean(motePending)} sending={motePending === 'grounding'} onRequest={onGrounding} /> : null
  const pendingCheck = useAppStore(state => Boolean(state.goalDiscussionRequests[goalDiscussionRequestKey(demand.id, 'grounding')]))
  const resultRequest = verification && demand.closeoutHandoff && !prioritizeEvidence ? <details className="goal-separate-check">
    <summary>{goalLanguage() === 'zh'
      ? pendingCheck ? '另一次单独核验 · 尚无回执' : '单独核验（不授予结案权限）'
      : pendingCheck ? 'Other request · Awaiting a separate verification receipt' : 'Separate verification without permission to close'}</summary>
    {verification}
  </details> : verification
  const unknownDecision = grounding?.unknownDecision
  const closingReasons = new Map(unknownDecision?.checks.map(check => [check.criterionId, check.reason]))
  const needsDecision = step === 'awaiting-acceptance'
  const delegatedResult = accepted && demand.closures?.some(closure => closure.by.kind === 'agent' &&
    closure.result?.submissionId === grounding?.submissionId && closure.result?.acceptedAt === grounding?.acceptedAt)
  const zh = goalLanguage() === 'zh'
  // A reopened goal can retain an accepted report without exposing its submission round.
  const reportHeading = !currentReport ? '以往成果' : workRound ? '目标成果' : '本轮成果'
  const reportCaption = zh && accepted ? unknownDecision ? '已结案，部分结果未核实' : hasGaps ? '已验收，仍有缺口' : delegatedResult ? 'Mote 已核验' : workRound ? '已验收' : '本轮已验收'
    : accepted ? unknownDecision ? 'Closed with unverified results' : hasGaps ? 'Accepted with gaps' :
    delegatedResult ? 'Verified by Mote' : 'Accepted by you'
    : stale ? goalText('Report needs updating', '报告需要更新') : step === 'awaiting-decision' ? goalText('Decision needed', '等待决定')
    : step === 'mote-verifying' ? goalText('Mote verifying', 'Mote 正在核验') : step === 'handoff-unconfirmed' ? goalText('Handoff unconfirmed', '交接未确认')
    : canCloseWithUnknown ? goalText('Evidence needed', '需要补充证据') : checkScope ? goalText('Scope to check', '需要核对范围') : needsDecision ? zh ? '等待你验收' : 'Ready for your review' : goalText('Agent report · Not accepted yet', 'Agent 已提交报告，等待验收')
  const reportState = accepted ? unknownDecision ? 'closed-unverified' : hasGaps ? 'accepted-with-gaps' : 'accepted' : stale ? 'stale' : 'reported'
  const ready = !failure && !!alignment && gapIssue === null
  const canAccept = ready && !accepted
  const canFinish = ready && !conclusion.closed && demand.status !== 'done'
  const primaryReview = canFinish && !accepted && !closeoutFirst && focus === 'results' && (needsDecision || !step)
  const keepLabel = !canFinish
    ? hasGaps ? zh ? '带缺口验收' : 'Accept results, keep gaps' : zh ? '验收成果' : 'Accept results'
    : hasGaps ? zh ? '带缺口验收并保持开放' : 'Accept gaps and keep open' : zh ? '验收并保持开放' : 'Accept and keep open'
  const finishLabel = accepted ? zh ? '结束目标' : 'Finish goal'
    : hasGaps ? zh ? '带缺口验收并结束' : 'Accept with gaps and finish' : zh ? '验收并结束' : 'Accept and finish'
  const reportActions = !grounding || canCloseWithUnknown ? null : <>
    {!accepted && !stale && resultExplanation ? <p className="goals-condition">{resultExplanation}</p> : null}
    {accepted && hasGaps ? <p className="goals-condition">{goalText('You accepted this result with the reported gaps. Those gaps remain part of the record.', '已带缺口验收，缺口仍保留在记录中。')}</p> : null}
    {accepted ? <p className="goals-caption" data-goal-completion-state>{demand.status === 'done' ? zh ? '目标已结束，成果和原记录均已保留。' : 'Goal finished · Results and original work are kept.' : zh ? '结果已验收，目标仍在进行。' : 'Results accepted · Goal remains open.'}</p> : null}
    <div className="goals-inline-actions">
      {canAccept || canFinish ? <div className="goal-review__approval">
        {canAccept ? <button type="button"
          className={!closeoutFirst && focus === 'results' && demand.status === 'done' ? 'primary-button' : 'small-button'}
          {...(hasGaps ? { 'data-goal-accept-gaps': true } : { 'data-goal-accept': true })} disabled={pending}
          onClick={() => void acknowledge({ kind: 'accept', revision: alignment.revision, submissionId: grounding.submissionId, gaps: hasGaps })}>
          {pending ? zh ? '保存中…' : 'Saving…' : keepLabel}<ThemeActionAcceptResultsIcon size={13} />
        </button> : null}
        {canFinish ? <button type="button" className={accepted && focus === 'results' ? 'primary-button' : 'small-button'} data-goal-finish disabled={pending}
          onClick={() => void acknowledge({ kind: 'accept', revision: alignment.revision, submissionId: grounding.submissionId, gaps: hasGaps, finish: true, workRound })}>
          {pending ? zh ? '保存中…' : 'Saving…' : finishLabel}<ThemeActionAcceptResultsIcon size={13} />
        </button> : null}
        {canAccept && canFinish ? <p className="goals-caption">{zh ? '审阅可展开证据，结束目标会停止跟进。' : 'Review opens the evidence. Finishing stops follow-up.'}</p> : null}
      </div> : null}
      {checkScope ? null : resultRequest}
    </div>
  </>
  const definitionActions = <div className="goals-inline-actions">
    {!conclusion.closed && !failure && alignment && !alignment.confirmedAt && !confirmIssue ? <button type="button" className={!closeoutFirst && needsDefinition ? 'primary-button' : 'small-button'} data-goal-confirm disabled={pending}
      aria-label={pending || !supervisor ? undefined : goalText(`Confirm goal and let ${supervisor.name ?? supervisor.label} continue`, `确认目标并让 ${supervisor.name ?? supervisor.label} 继续`)}
      onClick={() => {
        const target = supervisor?.subject
        void acknowledge({ kind: 'confirm', revision: alignment.revision, ...(target ? { continueWith: { hostId: target.hostId, agentSessionId: target.agentSessionId } } : {}) })
      }}>{pending ? goalText('Saving…', '正在保存…') : supervisor ? <>{goalText('Confirm goal and let', '确认目标并让')} <GoalConfirmationSupervisorAvatar face={supervisor} /> {goalText('continue', '继续')}</>
        : <>{goalText('Confirm goal', '确认目标')}<ThemeActionConfirmIcon size={13} /></>}</button> : null}
    {goalRequestButton}{goalRequestNote}
  </div>
  const clarification = clarify && alignment ? <div className="goal-review__clarify" data-goal-clarification tabIndex={-1}>
    {alignment.openQuestions.length ? <div className="goals-open-questions">
      <h3>{goalText('Questions to clarify', '待澄清的问题')}</h3><ul>{alignment.openQuestions.map((question, i) => <li key={i}>{question}</li>)}</ul>
      <p className="goals-condition">{goalText('Ask the Agent to check the facts and bring back any choices that need you.', '请 Agent 核对事实，列出需要你决定的选项。')}</p>
    </div> : <p className="goals-condition">{goalText('Describe what you want or give an example. The Agent can draft the criteria.', '描述预期成果或举个例子，Agent 可据此拟定验收标准。')}</p>}
    {definitionActions}
  </div> : null
  const resultChecks = alignment && currentReport ? alignment.criteria.map((criterion, index) => ({ ...criterion, number: index + 1, check: checks.get(criterion.id) })) : []
  const reportedGaps = resultChecks.filter(item => item.check?.outcome === 'gap')
  const unchecked = resultChecks.filter(item => !item.check || item.check.outcome === 'unknown')
  const met = resultChecks.filter(item => item.check?.outcome === 'met')
  const ticketEvidence = met.filter(item => ticketIds.has(item.id)).length
  const otherChecks = resultChecks.filter(item => item.check?.outcome !== 'gap' && (!canCloseWithUnknown || item.check?.outcome === 'met'))
  function showUnchecked() {
    const item = resultSection.current?.querySelector<HTMLElement>('[data-goal-outcome="unknown"], [data-goal-outcome="missing"]')
    if (!item) return
    const details = item.closest('details')
    if (details) details.open = true
    item.scrollIntoView({ block: 'center' })
    item.focus({ preventScroll: true })
  }
  function returnToRequest() {
    const button = resultSection.current?.querySelector<HTMLButtonElement>('[data-goal-grounding]')
    button?.scrollIntoView({ block: 'center' })
    button?.focus({ preventScroll: true })
  }
  const counts = currentReport && resultChecks.length ? <p className="goal-review__counts">
    {reportedGaps.length ? <span><ThemeStatusGapIcon size={13} aria-hidden="true" />{reportedGaps.length} {goalText(reportedGaps.length === 1 ? 'reported gap' : 'reported gaps', '项报告有缺口')}</span> : null}
    {unchecked.length ? <button type="button" onClick={showUnchecked} data-goal-show-unverified>
      <ThemeStatusUnknownIcon size={13} aria-hidden="true" />{unchecked.length} {unknownDecision || canCloseWithUnknown ? goalText('unverified', '项未核实') : goalText('need checking', '项待核验')}
    </button> : null}
    {ticketEvidence ? <span>{ticketEvidence} {goalText('with Ticket evidence only', '项仅有工单证据')}</span> : null}
    {met.length > ticketEvidence ? <span><ThemeStatusCompletedIcon size={13} aria-hidden="true" />{met.length - ticketEvidence}{zh ? ' 项达标（据报告）' : ' reported met'}</span> : null}
  </p> : null
  const summary = grounding ? <p className="goals-proposal goal-review__summary" data-goal-result-summary>{grounding.summary}</p> : null
  const spotlight = canCloseWithUnknown && Boolean(demand.plan)
  const report = grounding ? <section ref={resultSection} data-goal-reading-section="results" className="goals-grounding goal-review goal-review--report" aria-label={goalText('Goal result', '目标成果')} tabIndex={-1}
    data-goal-id={demand.id} data-goal-alignment-revision={currentReport ? alignment!.revision : undefined}
    data-goal-confirmation-state={currentReport ? alignment!.confirmedAt ? 'confirmed' : 'unconfirmed' : undefined}
    data-goal-grounding-submission={grounding.submissionId} data-goal-result-state={reportState}>
    <header className="goal-review__cover" data-goal-scope-review={checkScope || undefined}>
      <div className="goal-review__art" aria-hidden="true">
        <svg viewBox="0 0 178 132" fill="none">
          <g stroke="currentColor" strokeWidth=".8">
            <ellipse cx="89" cy="79" rx="75" ry="29" transform="rotate(-15 89 79)" strokeDasharray="2 4" />
            <path d="M7 59Q54 4 135 30M11 113Q49 137 149 101" opacity=".45"/>
            <circle cx="38" cy="32" r="3" /><circle cx="148" cy="96" r="2" />
          </g>
          <path fill="var(--amber-text)" d="M133 9q1 9 8 10-7 1-8 10-1-9-8-10 7-1 8-10M22 85q1 5 5 6-4 1-5 6-1-5-5-6 4-1 5-6" />
        </svg>
        <img src={companions} alt="" />
      </div>
      <div className="goal-review__lead">
        <div className="goals-section-heading"><h2 ref={currentReport ? heading : undefined}><ThemeObjectGoalIcon key={cue.key} size={15} aria-hidden="true" animation={cue.animation} onAnimationEnd={cue.stop} />{zh ? reportHeading : 'Goal result'}</h2><span className="goal-review__status">{reportCaption}</span></div>
        {stale ? <p className="goals-condition">{goalText(`This report checked goal v${grounding.alignmentRevision}. The previous acceptance does not apply to goal v${alignment!.revision}.`, `这份报告核验的是目标 v${grounding.alignmentRevision}，原验收不适用于当前版本 v${alignment!.revision}。`)}</p>
          : checkScope ? <>
            <h3>{goalText('Check the full goal', '核对完整目标')}</h3>
            <p className="goal-review__scope">{zh ? `有 ${ticketOnly.length} 项标准仅核对过单个工单，请先核验完整目标再验收。` : <>{ticketOnly.length === 1 ? 'One criterion has' : `${ticketOnly.length} criteria have`} only been checked through individual Tickets. Verify the original goal before accepting.</>}</p>
          </> : spotlight ? <h3>{demand.planState?.total && demand.planState.done === demand.planState.total
            ? goalText('All Tickets passed. The goal still needs verification.', '工单均已通过，仍需核验整体目标。') : goalText('Verify the goal before finishing.', '结束前请核验目标。')}</h3> : summary}
        {!checkScope ? counts : null}
        {renderReportTools?.(primaryReview)}
      </div>
      {canCloseWithUnknown || checkScope ? <div className="goal-review__request" data-goal-evidence-next={canCloseWithUnknown || undefined}>
        <div className="goal-review__request-action">
          {resultRequest}
        </div>
        {canCloseWithUnknown && !failure ? <details className="goal-review__early">
          <summary>{goalText('End follow-up early', '提前结束跟进')}</summary>
          <p>{goalText('Finishing now stops follow-up and keeps these results unverified. Give a reason for each unverified result.', '现在结束会停止跟进，保留未核实的结果。请逐项说明原因。')}</p>
          <Button type="button" disabled={pending} onClick={openCloseout}>{goalText('Finish with unverified results', '结束并保留未核实的结果')}</Button>
        </details> : null}
      </div> : null}
    </header>
    {currentReport ? clarification : null}
    {reportedGaps.length || canCloseWithUnknown ? <section className="goal-review__reported-gaps" aria-label={goalText('Checks needing attention', '需要关注的核验项')}>
      {[...reportedGaps, ...(canCloseWithUnknown ? unchecked : [])].map(criterion =>
        <GoalResultCheck number={criterion.number} finding={findings?.get(criterion.id)} onRevealAttempt={onRevealAttempt} showNote={!demand.plan}
          onReturn={canCloseWithUnknown && criterion.check?.outcome === 'unknown' ? returnToRequest : undefined}
          key={criterion.id} criterionId={criterion.id} criterion={criterion.text} check={criterion.check} stale={false} currentCriterion />)}
    </section> : null}
    {demand.status === 'in_review' && !canCloseWithUnknown ? reportActions : null}
    <details className={`goal-review__disclosure${stale ? ' goals-previous-report' : ''}`}>
      <summary>{stale ? goalText(`Previous report · v${grounding.alignmentRevision}`, `以往报告 · v${grounding.alignmentRevision}`) : currentReport && !alignment!.confirmedAt ? goalText('Review success criteria', '审阅验收标准') : zh ? '验收标准与证据' : 'Criteria and evidence'}</summary>
      <div className="goal-review__body">
        {spotlight || checkScope ? summary : null}
        {currentReport ? <p className="goals-proposal" data-goal-summary>{alignment!.summary}</p> : stale ? <p className="goals-proposal">{grounding.summary}</p> : null}
        {currentReport ? <>
          <div className="goals-result-checks">{otherChecks.map(criterion => <GoalResultCheck ticketOnly={ticketIds.has(criterion.id)} key={criterion.id} criterionId={criterion.id} criterion={criterion.text} check={criterion.check} stale={false} currentCriterion closingReason={closingReasons.get(criterion.id)} />)}</div>
          {extraChecks.length ? <div className="goal-review__extra-checks"><h3>{goalText('Additional reported checks', '额外核验项')}</h3>{extraChecks.map(check => <GoalResultCheck key={check.criterionId} criterionId={check.criterionId} criterion={goalText(`Reported criterion: ${check.criterionId}`, `报告中的标准 ${check.criterionId}`)} check={check} stale={false} />)}</div> : null}
          {!clarify && definitionActions}
        </> : grounding.checks.map(check => <GoalResultCheck key={check.criterionId} criterionId={check.criterionId} criterion={goalText(`Reported criterion: ${check.criterionId}`, `报告中的标准 ${check.criterionId}`)} check={check} stale={false} closingReason={closingReasons.get(check.criterionId)} />)}
      </div>
    </details>
    {demand.status !== 'in_review' ? reportActions : null}
  </section> : null
  const noResults = <div className={`goals-no-results${compactAgreement ? ' goal-review__no-results--compact' : ''}`} data-goal-result-state="missing">
    {!compactAgreement && !missingDoneReport ? <div className="goals-section-heading"><h2>{goalText('Results review', '成果验收')}</h2><span className="goals-caption">{goalText('No report yet', '尚无报告')}</span></div> : null}
    {conclusion.closed || demand.closeoutHandoff ? null : missingDoneReport ? <p className="goals-muted">{goalText('Ask the agent to check the finished work against the confirmed criteria.', '请 Agent 按已确认的标准核验完成的工作。')}</p>
      : !confirmation ? <p className="goals-muted">{goalText('When the work is ready, ask for a check against the goal.', '工作就绪后，可请求按目标核验。')}</p> : null}
    {resultRequest ? <div className="goals-inline-actions">{resultRequest}</div> : null}
  </div>
  return <>
    {closing && closeout ? <ConfirmationDialog open title={goalText('Finish with unverified results?', '仍有结果未核实，确定结束吗？')} intent="neutral" busy={pending}
      description={closeout.gaps ? goalText('This ends follow-up. The completed work, recorded gaps and unverified results stay in the Goal.', '结束后停止跟进。目标会保留已完成的工作、缺口和未核实的结果。') : goalText('This ends follow-up. The completed work and unverified results stay in the Goal.', '结束后停止跟进。目标会保留已完成的工作和未核实的结果。')}
      confirmLabel={goalText('Finish and keep unverified results', '结束并保留未核实的结果')} cancelLabel={goalText('Cancel', '取消')} confirmDisabled={!currentCloseout || Boolean(failure) || closeout.checks.some(check => !check.reason.trim())}
      onCancel={() => setClosing(false)} onConfirm={() => {
        if (!currentCloseout) return
        const unknownResults = closeout.checks.map(({ criterionId, reason }) => ({ criterionId, reason: reason.trim() }))
        void acknowledge({ kind: 'accept', revision: closeout.revision, submissionId: closeout.submissionId, gaps: closeout.gaps, finish: true, workRound: closeout.workRound, unknownResults })
          .finally(() => {
            setClosing(false)
            requestAnimationFrame(() => resultSection.current?.focus({ preventScroll: true }))
          })
      }} feedback={<div className="goal-closeout__checks">
        {!currentCloseout && !pending ? <p role="status">{goalText('The report changed. Return to results to review the current version.', '报告有更新，请返回成果区审阅最新版本。')}</p> : null}
        {closeout.checks.map(check => <div key={check.criterionId}>
          <strong>{check.text}</strong>
          {check.note ? <details className="goal-closeout__evidence"><summary>{goalText('Recorded verification notes', '核验记录')}</summary><p>{check.note}</p></details> : null}
          <label>{goalText('Why can’t this be verified? (required)', '无法核实的原因（必填）')}<textarea required aria-label={goalText(`Why this criterion cannot be verified: ${check.text}`, `无法核实此项的原因：${check.text}`)} rows={2} disabled={pending || !currentCloseout}
            value={check.reason} onChange={event => {
              const reason = event.target.value
              setCloseout(draft => draft && { ...draft, checks: draft.checks.map(item => item.criterionId === check.criterionId ? { ...item, reason } : item) })
            }} /></label>
        </div>)}
      </div>} /> : null}
    {!conclusion.closed && confirmation ? <div className="goal-review__notification" data-goal-confirmation-notification={notification?.state ?? 'checking'}>
      <span role="status" title={notification?.reason}>{notification?.state === 'delivered' ? goalText(notification.reason, '目标已确认，通知已送达负责人')
        : notification?.state === 'stale' ? notification.reason
        : notification?.state === 'unknown' || demand.delegationObservationIssue ? goalText('Goal confirmed · Supervisor notification unconfirmed', '目标已确认，尚未确认负责人收到通知')
        : goalText('Goal confirmed · Waiting to notify Supervisor', '目标已确认，等待通知负责人')}</span>
      {notification?.state !== 'delivered' && notification?.state !== 'stale' ? <Button type="button" onClick={() => void refreshGoalDelegations(demand.id)}>{goalText('Check notification', '核对通知')}</Button> : null}
    </div> : null}
    {currentReport ? report : alignment ? <section className={`goals-alignment goal-review${compactAgreement ? ' goal-review--compact' : ''}`} aria-label={goalText('Goal definition', '目标定义')} data-goal-id={demand.id} data-goal-alignment-revision={alignment.revision} data-goal-confirmation-state={alignment.confirmedAt ? 'confirmed' : 'unconfirmed'}>
      {clarification}
      <details className="goal-review__disclosure" open={!compactAgreement}>
      <summary className="goals-section-heading">
        <h2 ref={heading}><ThemeObjectGoalIcon key={cue.key} size={14} aria-hidden="true" animation={cue.animation} onAnimationEnd={cue.stop} />{goalText('Goal definition', '目标定义')}</h2>
        <span className="goals-caption" title={agentConfirmer ? goalText(`Confirmed by Agent ${agentConfirmer.id} on ${agentConfirmer.hostId}`, `已由 ${agentConfirmer.hostId} 上的 Agent ${agentConfirmer.id} 确认`) : undefined}>
          {alignment.confirmedAt ? goalText(
            `${agentConfirmer ? 'Confirmed by Agent' : 'Goal confirmed'} · ${alignment.criteria.length} success ${alignment.criteria.length === 1 ? 'criterion' : 'criteria'}`,
            `${agentConfirmer ? 'Agent 已确认' : '目标已确认'} · ${alignment.criteria.length} 项验收标准`
          ) : confirmIssue ? alignment.openQuestions.length ? goalText('Questions to clarify', '待澄清的问题') : goalText('Define success criteria', '请明确验收标准')
            : demand.responsibility?.supervisor.state === 'available' ? goalText('Ready for Supervisor confirmation', '等待负责人确认') : goalText('Ready for confirmation', '等待确认')}
        </span>
      </summary>
      <div className="goal-review__body">
      <p className="goals-proposal" data-goal-summary>{alignment.summary}</p>
      {alignment.criteria.length ? grounding ? <div className="goals-result-checks">{alignment.criteria.map(criterion => <GoalResultCheck key={criterion.id} criterionId={criterion.id} criterion={criterion.text} check={stale ? undefined : checks.get(criterion.id)} stale={stale} currentCriterion />)}</div>
        : <ol className="goals-criteria">{alignment.criteria.map(criterion => <li key={criterion.id} data-goal-success-criterion={criterion.id}>{criterion.text}</li>)}</ol> : <p className="goals-muted">{goalText('Define how to recognize success before confirming this goal.', '确认目标前，请说明如何判断目标达成。')}</p>}
      {!clarify && definitionActions}
      </div></details>
      {compactAgreement ? noResults : null}
    </section> : <div className="goals-clarification" aria-label={goalText('Clarify goal', '澄清目标')} data-goal-id={demand.id} data-goal-confirmation-state="unconfirmed">
      <div className="goal-agreement__prompt"><span>{goalText('Success criteria haven’t been set.', '尚未设定验收标准。')}</span>{goalRequestButton}</div>
      {goalRequestNote}
    </div>}
    {grounding && !currentReport ? report : !grounding && !compactAgreement && alignment?.confirmedAt ? noResults : null}
  </>

}

function GoalResultCheck({ number, finding, onRevealAttempt, onReturn, criterionId, criterion, check, stale, closingReason, ticketOnly = false, showNote = false, currentCriterion = false }: { number?: number; onRevealAttempt?: RevealAttempt | undefined; finding?: GoalTicketFinding | undefined; onReturn?: (() => void) | undefined; showNote?: boolean; ticketOnly?: boolean; criterionId: string; criterion: string; check: DemandGroundingCheck | undefined; stale: boolean; closingReason?: string | undefined; currentCriterion?: boolean }) {
  const [evidenceRead, setEvidenceRead] = useState(false)
  const outcome = stale ? 'stale' : check?.outcome ?? 'missing'
  const Icon = outcome === 'met' ? ThemeStatusCompletedIcon : outcome === 'gap' ? ThemeStatusGapIcon : ThemeStatusUnknownIcon
  const label = { met: ticketOnly ? goalText('Ticket evidence only', '仅有工单证据') : goalText('Reported met', '报告称已达标'), gap: goalText('Reported gap', '报告指出缺口'), unknown: goalText('Unverified', '未核实'), missing: goalText('Missing check', '缺少核验'), stale: goalText('Needs current check', '需要重新核验') }[outcome]
  const standard = <strong {...(currentCriterion ? { 'data-goal-success-criterion': criterionId } : {})}>{criterion}</strong>
  return <div className="goals-result-check" tabIndex={-1} data-goal-criterion-id={criterionId} data-goal-outcome={outcome}>
    <div className="goals-result-check__heading"><span><Icon size={12} />{label}</span>
      {finding && onRevealAttempt ? <>
        <strong className="goal-review__criterion-title">{goalText('Criterion', '验收标准')} {number}</strong>
        <button type="button" className="goal-review-link" onClick={event => onRevealAttempt(finding.nodeId, finding.operationId, event.currentTarget)}>{goalText('Ticket ·', '工单 ·')} {finding.title} ↗</button>
      </> : standard}
    </div>
    {finding && onRevealAttempt ? <>
      <p className="goal-review__finding">{finding.note}</p>
      <details className="goal-review__notes"><summary>{goalText('Success criterion', '验收标准')}</summary>{standard}</details>
    </> : null}
    {check?.note && showNote ? <p className="goals-result-note">{check.note}</p>
      : check?.note ? <details className="goal-review__notes">
      <summary>{goalText('Verification notes', '核验说明')}</summary><p className="goals-result-note">{check.note}</p>
    </details> : null}
    {closingReason ? <p className="goals-result-note"><strong>{goalText('Reason for closing', '结束原因')}</strong> {closingReason}</p> : null}
    {check?.evidence.length ? <details className="goal-review__evidence" onToggle={event => { if (event.currentTarget.open) setEvidenceRead(true) }}>
      <summary>{check.evidence.length} {goalText(check.evidence.length === 1 ? 'evidence reference' : 'evidence references', '条证据引用')}</summary>
      {evidenceRead ? <GoalEvidence evidence={check.evidence} criterion={criterion} /> : null}
    </details> : check ? <p className="goals-result-note goals-result-note--missing">{goalText('No evidence provided.', '未提供证据。')}</p> : null}
    {onReturn ? <button type="button" className="goal-review-link" data-goal-return-to-request onClick={onReturn}>{goalText('Back to verification request ↑', '返回核验请求 ↑')}</button> : null}
  </div>
}
