import { goalText } from '../lib/goal-text'
import { goalKeyframeOwner, goalKeyframeSource } from '../lib/goal-film-frames'
import { useReportKeyframe } from '../lib/use-timeline-keyframe'
import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { compactReferenceId } from '@agentmux/client-ui/display-name'
import { mintObjectId } from '@agentmux/core/object-id'
import { matchesGoalPlanReviewInput, parseGoalPlanReviewInput, type GoalPlanReview, type GoalPlanReviewInput } from '@agentmux/demand/goal-plan'
import { delegationWorkerHostId, type DemandDelegation, type GoalWorkflowReviewIssue } from '@agentmux/demand/delegations'
import { Button } from '@agentmux/client-ui/components/Button'
import type { DemandProjection } from '../lib/global-demand-board'
import type { DemandEvidence } from '@agentmux/demand/goals'
import { api } from '../lib/api'
import { applyGoalDelegationResult, beginGoalDelegationRead } from '../lib/goal-delegation-work'
import { useGoalAgentName } from '../lib/goal-discussion-recipient'
import type { GoalPlanNodeView } from './GoalPlanGraph'
import { GoalEvidence } from './GoalEvidence'
import { GoalPlanThread } from './GoalPlanThread'
import { SettingsNavigation } from './SettingsNavigation'
import type { GoalPlanReviewDraft as RetainedGoalPlanReviewDraft } from '../lib/goal-edit-drafts'

/** UI draft only. The original Goal owner alone stores and derives review facts. */
export type GoalPlanReviewDraft = RetainedGoalPlanReviewDraft & { pending?: boolean | undefined; issue?: string | undefined; reread?: boolean | undefined }

function originalReview(reviews: readonly GoalPlanReview[] | undefined, request: GoalPlanReviewDraft['request']) {
  if (!request) return undefined
  return reviews?.find(review => matchesGoalPlanReviewInput(review, request.review))
}

function DeliveryEvidence({ evidence, criterion }: { evidence: readonly DemandEvidence[]; criterion: string }) {
  const references = <GoalEvidence evidence={evidence} criterion={criterion} />
  return evidence.length > 1 ? <details className="goal-delivery__evidence">
    <summary>{evidence.length} {goalText('evidence references', '条证据引用')}</summary>
    {references}
  </details> : references
}

function DeliveryReport({ demand, delegation }: { demand: DemandProjection; delegation: DemandDelegation }) {
  const region = useRef<HTMLDivElement>(null)
  useReportKeyframe(region, goalKeyframeOwner(demand), goalKeyframeSource(delegation))
  const report = delegation.report
  if (!report) return <p className="goals-caption">{goalText('No report recorded for this attempt.', '本次执行没有报告记录。')}</p>
  const criteria = new Map(delegation.capturedCriteria.map(criterion => [criterion.id, criterion.text]))
  return <div ref={region} className="goal-delivery__report" data-goal-delivery-report={report.operationId}>
    <p className="goal-delivery__summary">{report.grounding.summary}</p>
    <ul className="goal-delivery__checks">{report.grounding.checks.map(check => <li key={check.criterionId}>
      <div><strong>{criteria.get(check.criterionId) ?? check.criterionId}</strong><span data-goal-delivery-check={check.outcome}>{check.outcome === 'met' ? goalText('Reported met', '报告称已满足') : check.outcome === 'gap' ? goalText('Reported gap', '报告指出有差距') : goalText('Unknown', '未知')}</span></div>
      {check.note ? <p>{check.note}</p> : null}
      {check.evidence.length ? <DeliveryEvidence evidence={check.evidence} criterion={check.criterionId} /> : <p className="goals-caption">{goalText('No evidence reported.', '未提交证据。')}</p>}
    </li>)}</ul>
  </div>
}

function PreviousAttemptAuthor({ attempt }: { attempt: DemandDelegation }) {
  const name = useGoalAgentName(attempt.workerAgentSessionId, delegationWorkerHostId(attempt))
  return <h4>{name ?? `Agent · ${compactReferenceId(attempt.workerAgentSessionId)}`}</h4>
}

const reviewIssueReasons: Record<GoalWorkflowReviewIssue, string> = {
  get 'configuration-unavailable'() { return goalText('Workflow settings were unavailable.', '无法读取工作流设置。') },
  get 'reviewer-incomplete'() { return goalText('The reviewer’s identity was incomplete.', '核验人身份信息不完整。') },
  get 'reviewer-is-worker'() { return goalText('The selected reviewer submitted this report.', '所选核验人提交了这份报告。') }
}

function ManualReviewNotice({ issue }: { issue: GoalWorkflowReviewIssue }) {
  const navigation = useContext(SettingsNavigation)
  return <div className="goal-delivery__manual" data-goal-workflow-review={issue}>
    <p role="status"><strong>{goalText('Report saved · Automatic review not scheduled', '已保存报告 · 未安排自动核验')}</strong>{' '}
      {reviewIssueReasons[issue]} {goalText('Record an independent review below.', '请在下方记录独立核验结果。')}</p>
    {navigation ? <Button onClick={() => navigation.open('goals', undefined, 'goal-workflow-reviewer')}>{goalText('Set reviewer for future reports', '为后续报告设置核验人')}</Button> : null}
  </div>
}

/** Human review reaches the existing public owner; no command is executed here. */
export function GoalPlanDelivery({ demand, item, historical, author, context, draft, onDraft, previousDrafts, onReadGoal, onConfirmed }: { demand: DemandProjection; item: GoalPlanNodeView; historical: boolean; author: ReactNode; context: ReactNode;
  draft?: GoalPlanReviewDraft | undefined; onDraft(value: GoalPlanReviewDraft): void; previousDrafts: Readonly<Record<string, GoalPlanReviewDraft>>; onReadGoal(): void; onConfirmed(request: NonNullable<GoalPlanReviewDraft['request']>): void }) {
  const delegation = item.delegation, report = delegation?.report
  const current = draft ?? { command: item.node.check, result: '', evidence: '', note: '' }
  const [showPrevious, setShowPrevious] = useState(false)
  const request = current.request, submitted = useRef(request), busy = useRef(false), requested = useRef(false), receipt = useRef<HTMLParagraphElement>(null)
  const recorded = originalReview(demand.plan?.reviews, request ?? submitted.current)
  useLayoutEffect(() => {
    if (recorded && requested.current) { requested.current = false; receipt.current?.focus() }
    if (recorded && request) onConfirmed(request)
  }, [recorded, request, onConfirmed])
  if (!delegation || !report) return null
  const collection = !historical && item.state === 'review' ? delegation.collection : undefined
  const workflowReview = collection?.workflowReview
    ? demand.delegationObservations?.find(observation => observation.operationId === delegation.operationId)?.workflowReview : undefined
  const previous = historical ? [] : (demand.delegations ?? []).filter(attempt => attempt.planNodeId === item.node.id && attempt.operationId !== delegation.operationId)
  async function submit(verdict?: GoalPlanReviewInput['verdict']) {
    if (busy.current || current.pending) return
    let original = request
    if (!original) {
      try { original = { goalId: demand.id, review: parseGoalPlanReviewInput({ operationId: mintObjectId(), nodeId: item.node.id,
        ...(item.delegation?.report?.delivery ? { deliveryHash: item.delegation.report.delivery.hash } : {}),
        delegationOperationId: delegation!.operationId, verdict, check: { command: current.command, result: current.result,
          evidence: current.evidence.split('\n').map(line => line.trim()).filter(Boolean) }, note: current.note }) } }
      catch (error) { onDraft({ ...current, issue: error instanceof Error ? error.message : String(error) }); return }
    }
    const frozen = { ...current, request: original, pending: true, issue: undefined, reread: false }
    busy.current = true; requested.current = true; submitted.current = original; onDraft(frozen)
    const cut = beginGoalDelegationRead()
    try {
      const result = await api.demands.delegation('goal.plan.review', original)
      if (result.goalId !== original.goalId) throw new Error(goalText('The review receipt belongs to another Goal. Keep the original request and read its Goal again.', '核验回执属于其他目标。请保留原请求并重新读取对应目标。'))
      applyGoalDelegationResult(result, cut)
      const saved = Boolean(originalReview(result.plan?.reviews, original))
      if (saved) onConfirmed(original)
      else onDraft({ ...frozen, pending: false, issue: goalText('The review receipt is unconfirmed. Read the original Goal before another action.', '核验回执尚未确认。请先重新读取原目标。') })
    } catch (error) { onDraft({ ...frozen, pending: false, issue: error instanceof Error ? error.message : String(error) }) }
    finally { busy.current = false }
  }
  async function readOriginal() {
    if (!request || busy.current || current.pending) return
    busy.current = true; requested.current = true; submitted.current = request; onDraft({ ...current, pending: true })
    const cut = beginGoalDelegationRead()
    try {
      const result = await api.demands.delegation('goal.delegations', { goalId: request.goalId })
      if (result.goalId !== request.goalId) throw new Error(goalText('The observation belongs to another Goal. The original review request is retained.', '读取的记录属于其他目标。已保留原核验请求。'))
      applyGoalDelegationResult(result, cut)
      const saved = Boolean(originalReview(result.plan?.reviews, request))
      if (saved) onConfirmed(request)
      else onDraft({ ...current, pending: false, reread: true, issue: goalText('This review is not recorded in the original Goal. Its exact request is retained.', '原目标中没有这次核验记录。已完整保留原请求。') })
    } catch (error) { onDraft({ ...current, pending: false, issue: error instanceof Error ? error.message : String(error) }) }
    finally { busy.current = false }
  }
  const acknowledged = Boolean(recorded)
  return <section className="goal-delivery" aria-label={goalText(`Delivery for ${item.node.title}`, `${item.node.title} 的交付`)} data-goal-delivery={delegation.operationId}>
    <DeliveryReport demand={demand} delegation={delegation} />
    {item.review ? <div className="goal-delivery__verdict" data-goal-plan-verdict={item.review.verdict}>
      {item.staleCriteria.length ? <p className="goals-caption">{goalText('Previous review · criteria changed', '此前核验 · 标准已变更')}</p> : null}<strong>{item.review.verdict === 'pass' ? goalText('Passed', '已通过') : goalText('Changes requested', '需修改')}</strong><span> {goalText('by', '· 核验人')} {item.review.reviewer.id}</span>
      {item.review.note ? <p>{item.review.note}</p> : null}
      {item.review.check.command ? <p><code>{item.review.check.command}</code> → {item.review.check.result}</p> : null}
      {item.review.check.evidence.length ? <DeliveryEvidence evidence={item.review.check.evidence} criterion={goalText('Independent review', '独立核验')} /> : null}
    </div> : null}
    {acknowledged ? <p ref={receipt} tabIndex={-1} role="status" className="goal-delivery__receipt">{goalText('Review saved ·', '已保存核验结果 ·')} {recorded?.verdict === 'pass' ? goalText('Node passed', '节点通过') : goalText('Changes requested', '需修改')}{goalText('. Goal acceptance remains separate.', '。目标仍需单独验收。')}</p> : null}
    {!historical && item.state === 'review' || request ? <div className="goal-delivery__review" aria-label={goalText('Independent node review', '节点独立核验')}>
      {collection?.workflowReviewIssue && !request ? <ManualReviewNotice issue={collection.workflowReviewIssue} /> : null}
      {workflowReview ? <p className={workflowReview.state === 'confirmed' ? 'goals-caption' : 'goals-service'} role="status"
        data-goal-workflow-review={workflowReview.state}>{workflowReview.reason}</p> : null}
      {!acknowledged && request ? <div className="goals-service" role="status">
        {current.pending ? goalText('Saving or reading the original review…', '正在保存或读取原核验记录…') : current.issue ?? goalText('Original review request retained.', '已保留原核验请求。')}
        <div className="goals-inline-actions"><Button type="button" disabled={current.pending} onClick={() => void readOriginal()}>{goalText('Read original Goal', '读取原目标')}</Button>
          {!historical && current.reread && item.state === 'review' && delegation.operationId === request.review.delegationOperationId ? <Button type="button" disabled={current.pending} onClick={() => void submit()}>{goalText('Submit original review', '提交原核验结果')}</Button> : null}</div>
      </div> : current.issue ? <p className="goals-service" role="status">{current.issue}</p> : null}
      {!historical ? <details className="goal-delivery__form"><summary>{goalText('Record review', '记录核验结果')}</summary>
      <p className="goals-caption">{goalText('Run the declared check independently and record what you observed. This reviews this attempt only.', '请独立执行指定的检查并记录实际结果。本次核验仅针对这次执行。')}</p>
      <label>{goalText('Check performed', '已执行的检查')}<input aria-label={goalText('Review check performed', '核验时执行的检查')} value={current.command} readOnly={Boolean(request)} onChange={event => onDraft({ ...current, command: event.target.value })} /></label>
      <label>{goalText('Observed result', '实际结果')}<textarea aria-label={goalText('Review observed result', '核验实际结果')} rows={2} value={current.result} readOnly={Boolean(request)} onChange={event => onDraft({ ...current, result: event.target.value })} /></label>
      <label>{goalText('Evidence locations', '证据位置')} <small>{goalText('One per line', '每行一条')}</small><textarea aria-label={goalText('Review evidence locations', '核验证据位置')} rows={2} value={current.evidence} readOnly={Boolean(request)} onChange={event => onDraft({ ...current, evidence: event.target.value })} /></label>
      <label>{goalText('Review note', '核验备注')}<textarea aria-label={goalText('Review note', '核验备注')} rows={2} value={current.note} readOnly={Boolean(request)} onChange={event => onDraft({ ...current, note: event.target.value })} /></label>
      {!request ? <div className="goals-inline-actions"><Button type="button" variant="primary" onClick={() => void submit('pass')}>{goalText('Pass node', '通过此节点')}</Button><Button type="button" onClick={() => void submit('changes')}>{goalText('Request changes', '要求修改')}</Button></div> : null}
      </details> : null}
      {request ? <details><summary>{goalText('Original review request', '原核验请求')}</summary><pre>{JSON.stringify(request, null, 2)}</pre></details> : null}
    </div> : null}
    <details className="goal-delivery__source"><summary>{goalText('Original attempt', '原执行记录')}</summary>
      <div className="goal-delivery__byline">{goalText('Report by', '报告提交人')} {author}<span>{goalText(`Attempt ${item.attempts}`, `第 ${item.attempts} 次执行`)}</span></div>
      {context}<GoalPlanThread delegation={delegation} />
    </details>
    {previous.length ? <details className="goal-delivery__history" open={showPrevious} onToggle={event => setShowPrevious(event.currentTarget.open)}>
      <summary>{goalText('Previous attempts ·', '此前执行 ·')} {previous.length}</summary>{showPrevious ? previous.map(attempt => <article key={attempt.operationId} data-goal-delivery-history={attempt.operationId}>
      <PreviousAttemptAuthor attempt={attempt} /><DeliveryReport demand={demand} delegation={attempt} />
      {(demand.plan?.reviews ?? []).filter(review => review.delegationOperationId === attempt.operationId).map(review => <div key={review.operationId}>
        <p>{review.verdict === 'pass' ? goalText('Passed', '已通过') : goalText('Changes requested', '需修改')} {goalText('by', '· 核验人')} {review.reviewer.id}{review.note ? ` · ${review.note}` : ''}</p>
        {review.check.command ? <p><code>{review.check.command}</code> → {review.check.result}</p> : null}
        {review.check.evidence.length ? <DeliveryEvidence evidence={review.check.evidence} criterion={goalText('Previous independent review', '此前的独立核验')} /> : null}
      </div>)}
      {previousDrafts[attempt.operationId]?.request ? <details><summary>{goalText('Original review request', '原核验请求')}</summary><pre>{JSON.stringify(previousDrafts[attempt.operationId]!.request, null, 2)}</pre>
        {previousDrafts[attempt.operationId]?.issue ? <p className="goals-service">{previousDrafts[attempt.operationId]!.issue}</p> : null}<Button type="button" onClick={onReadGoal}>{goalText('Read original Goal', '读取原目标')}</Button>
      </details> : null}
      <GoalPlanThread delegation={attempt} />
    </article>) : null}</details> : null}
  </section>
}
