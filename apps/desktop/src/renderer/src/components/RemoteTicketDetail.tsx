import { useEffect, useState } from 'react'
import { formatAmuxObjectLink, goalLinkMatchesAddress } from '@agentmux/core/sharing'
import type { GoalActivePlanResult, GoalDelegationResult } from '@agentmux/core/goal-delegation'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../lib/api'
import { goalPlanStateLabel } from './GoalPlanState'
import { GoalPlanThumbnail } from './GoalPlanThumbnail'

/** Never put another owner's plan in the local Goal/draft store or mount local write controls. */
export function RemoteTicketDetail({ hostId, device, owner, goalId, nodeId, updatedAt }: {
  hostId: string; device: string; owner: GoalActivePlanResult['owner']; goalId: string; nodeId: string; updatedAt: number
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
            !result.plan?.nodes.some(node => node.id === nodeId) || result.goalUpdatedAt < updatedAt) {
          setRead(previous => ({ ...previous, pending: false, issue: 'The original owner did not confirm this Ticket and plan version.' }))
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
  const attempt = result?.delegations.find(item => item.operationId === status?.attempt?.delegationOperationId)
  const review = plan?.reviews.find(item => item.delegationOperationId === attempt?.operationId)
  const address = formatAmuxObjectLink({ kind: 'goal', goalId, nodeId, ...owner })
  return <section className="goals-ticket-detail" aria-label="Original Ticket" data-ticket-detail={nodeId}>
    {read.pending ? <span role="status">Reading original plan…</span> : null}
    {read.issue ? <div className="goals-service" role="status">{result ? 'Showing the last confirmed plan. ' : null}{read.issue}
      <Button onClick={() => setRetry(value => value + 1)}>Retry plan</Button></div> : null}
    {plan && node && result ? <>
      <div className="goals-ticket-detail__heading"><strong>Plan {plan.revision} · Read only</strong>
        <span>{status ? goalPlanStateLabel(status) : result.planStateIssue ?? 'Ticket state unconfirmed'}</span>
        <GoalPlanThumbnail demand={result} activeTicket={nodeId} />
      </div>
      <p>{node.outcome}</p>
      <dl>
        <dt>Check</dt><dd><code>{node.check}</code></dd>
        {node.dependsOn.length ? <><dt>Depends on</dt><dd>{node.dependsOn.map(id => plan.nodes.find(entry => entry.id === id)?.title ?? id).join(', ')}</dd></> : null}
        {node.executor ? <><dt>Executor</dt><dd>{node.executor.agentSessionId} · {node.executor.hostId === 'local'
          ? device : `${node.executor.hostId} via ${device}`}</dd></> : null}
        {attempt?.report ? <><dt>Report</dt><dd>{attempt.report.grounding.summary}</dd></> : null}
        {review ? <><dt>Review</dt><dd>{review.verdict === 'pass' ? 'Passed' : 'Changes requested'} · {review.reviewer.id} {review.note}</dd></> : null}
      </dl>
    </> : null}
    <details><summary>Original Ticket address</summary><code>{address}</code></details>
  </section>
}
