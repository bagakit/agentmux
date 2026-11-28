import { useEffect, useState } from 'react'
import { formatAmuxObjectLink, goalLinkMatchesAddress } from '@agentmux/core/sharing'
import type { GoalActivePlanResult, GoalDelegationResult } from '@agentmux/core/goal-delegation'
import { demandEvidenceLabel, demandEvidenceText } from '@agentmux/demand/goals'
import { delegationWorkerHostId } from '@agentmux/demand/delegations'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../lib/api'
import { goalPlanStateLabel } from './GoalPlanState'
import { GoalPlanThumbnail } from './GoalPlanThumbnail'

/** Never put another owner's plan in the local Goal/draft store or mount local write controls. */
export function RemoteTicketDetail({ hostId, device, owner, goalId, nodeId, updatedAt }: {
  hostId: string; device: string; owner: GoalActivePlanResult['owner']; goalId: string; nodeId: string | undefined; updatedAt: number
}) {
  const [retry, setRetry] = useState(0)
  const [read, setRead] = useState<{ plan?: GoalDelegationResult; issue?: string; pending?: boolean }>({})
  const { runtimeId, namespace } = owner
  useEffect(() => {
    let disposed = false
    setRead(previous => ({ ...previous, pending: true }))
    async function refresh() {
      try {
        const result = await api.demands.delegation('goal.plan', { hostId, goalId, expectedOwner: { runtimeId, namespace } })
        if (disposed) return
        if (!result.address || !goalLinkMatchesAddress({ runtimeId, namespace, goalId }, result.goalId, result.address) ||
            !result.plan || nodeId && !result.plan.nodes.some(node => node.id === nodeId) || result.goalUpdatedAt < updatedAt) {
          setRead(previous => ({ ...previous, pending: false, issue: 'The original owner did not confirm this plan version.' }))
        } else setRead({ plan: result })
      } catch (error) {
        if (!disposed) setRead(previous => ({ ...previous, pending: false, issue: presentError(error).trim() || 'Could not read the original plan.' }))
      }
    }
    void refresh()
    return () => { disposed = true }
  }, [hostId, runtimeId, namespace, goalId, nodeId, updatedAt, retry])

  const result = read.plan, plan = result?.plan, node = plan?.nodes.find(item => item.id === nodeId)
  const status = result?.planState?.nodes.find(item => item.id === nodeId)
  const attempt = result?.delegations.find(item => item.planNodeId === nodeId && item.operationId === status?.attempt?.delegationOperationId)
  const review = plan?.reviews.find(item => item.nodeId === nodeId && item.delegationOperationId === attempt?.operationId)
  const report = nodeId ? attempt?.report?.grounding : result?.grounding
  const alignment = result?.goalState?.alignment
  const criteria = nodeId ? attempt?.capturedCriteria : alignment?.revision === report?.alignmentRevision ? alignment?.criteria : undefined
  const executor = node?.executor ?? (attempt && { agentSessionId: attempt.workerAgentSessionId, hostId: delegationWorkerHostId(attempt) })
  const address = formatAmuxObjectLink({ kind: 'goal', goalId, ...(nodeId ? { nodeId } : {}), ...owner })
  const subject = nodeId ? 'Ticket' : 'Goal'
  return <section className="goals-ticket-detail" aria-label={`Original ${subject}`} data-ticket-detail={nodeId ?? goalId}>
    {read.pending ? <span role="status">Reading original plan…</span> : null}
    {read.issue ? <div className="goals-service" role="status">{result ? 'Showing the last confirmed plan. ' : null}{read.issue}
      <Button onClick={() => setRetry(value => value + 1)}>Retry plan</Button></div> : null}
    {plan && result ? <>
      <div className="goals-ticket-detail__heading"><strong>Plan {plan.revision} · Read only</strong>
        {nodeId ? <span>{status ? goalPlanStateLabel(status) : result.planStateIssue ?? 'Ticket state unconfirmed'}</span> : null}
        <GoalPlanThumbnail demand={result} activeTicket={nodeId} />
        {!nodeId && hostId !== 'local' ? <span>Open the Goal on {device} to take action.</span> : null}
      </div>
      {report ? <div className="goals-ticket-report">
        <strong>{nodeId ? 'Delivery' : 'Goal result'}</strong>
        {!nodeId && alignment?.revision !== report.alignmentRevision ? <span className="goals-service">Current criteria unconfirmed for this report.</span> : null}
        <p>{report.summary}</p>
        {report.checks.map(check => <div key={check.criterionId} className="goals-ticket-check" data-outcome={check.outcome}>
          <strong>{{ met: 'Reported met', gap: 'Reported gap', unknown: 'Unverified' }[check.outcome]}</strong>
          <div>{criteria?.find(item => item.id === check.criterionId)?.text ?? check.criterionId}
            {check.note ? <p>{check.note}</p> : null}
            {!check.evidence.length ? <small>No evidence provided.</small> : null}
            {check.evidence.map((reference, index) => typeof reference === 'string' ? <code key={index}>{reference}</code>
              : <details key={index}><summary>{demandEvidenceLabel(reference)}</summary><code>{demandEvidenceText(reference)}</code></details>)}
          </div>
        </div>)}
      </div> : nodeId ? null : <p>No result report in the original plan.</p>}
      {node ? <dl>
        <dt>Outcome</dt><dd>{node.outcome}</dd>
        <dt>Check</dt><dd><code>{node.check}</code></dd>
        {node.dependsOn.length ? <><dt>Depends on</dt><dd>{node.dependsOn.map(id => plan.nodes.find(entry => entry.id === id)?.title ?? id).join(', ')}</dd></> : null}
        {executor ? <><dt>Executor</dt><dd>{executor.agentSessionId} · {executor.hostId === 'local'
          ? device : `${executor.hostId} via ${device}`}</dd></> : null}
        {attempt?.collection?.workflowReview ? <><dt>Reviewer</dt><dd>{attempt.collection.workflowReview.reviewer.agentSessionId} · {attempt.collection.workflowReview.reviewer.hostId}</dd></> : null}
        {review ? <><dt>Review</dt><dd>{review.verdict === 'pass' ? 'Passed' : 'Changes requested'} · {review.reviewer.id} {review.note}
          <code>{[review.check.command, review.check.result, ...review.check.evidence].join('\n')}</code></dd></> : null}
      </dl> : null}
    </> : null}
    <details className="goals-ticket-address"><summary>Original {subject} address</summary><code>{address}</code>
      {attempt ? <code>Attempt · {attempt.operationId}</code> : null}
      {attempt?.report?.delivery ? <code>Delivery · {attempt.report.delivery.hash}</code> : null}
      {!nodeId && result?.grounding ? <code>Report · {result.grounding.submissionId}</code> : null}
    </details>
  </section>
}
