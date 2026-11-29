import type { Demand } from './demand-types.js'
import { projectGoalPlan, type GoalPlan, type GoalPlanReviewer, type GoalRecheckReceipt, type GoalTicketRecheck } from './goal-plan.js'
import { assertIssuedGoalTicket } from './goal-ticket-issuance.js'
import type { GoalTicketSigner } from './goal-ticket-proof.js'
import { goalWorkEnded } from './goals.js'

/** Live observations are supplied by the original Host, never accepted in a plan payload. */
export type GoalEndedExecution = { delegationOperationId: string; workerRunId: string; state: 'interrupted' | 'exited' }

/** Resolve the exact cut while holding the original store lock. Keep every previous attempt and proof. */
export function prepareGoalRecheck(goal: Demand, plan: GoalPlan, target: GoalTicketRecheck, author: GoalPlanReviewer,
  signer: GoalTicketSigner, ended?: GoalEndedExecution): GoalRecheckReceipt {
  if (goalWorkEnded(goal.status) || !goal.alignment || goal.alignment.confirmedAt === null)
    throw new Error('Recheck work on an open Goal with its current confirmed direction. Original receipts remain available.')
  const projection = projectGoalPlan(plan, goal.delegations ?? [], goal.alignment.criteria, undefined, goal.alignment.revision)
  const root = projection.nodes.find(item => item.node.id === target.nodeId)
  if (!root || root.node.cancelled) throw new Error('Read the current live Ticket before requesting a recheck.')
  assertIssuedGoalTicket(signer, goal.id, plan, target.nodeId)
  const attempt = root.delegation
  if (target.kind === 'existing-work') {
    if (attempt || root.recheck || root.state !== 'ready' && root.state !== 'waiting')
      throw new Error('Use the original pending check or attempt to verify parallel work. Do not replace it.')
    return { target, affected: [] }
  }
  if (!attempt || attempt.operationId !== target.delegationOperationId || attempt.linkedAt === undefined)
    throw new Error('Reconcile the exact original dispatch before changing responsibility.')
  const affected = [{ nodeId: root.node.id, delegationOperationId: attempt.operationId }]
  if (target.kind === 'dependency-changed') {
    if (!root.unknown.includes('predecessors') || attempt.report?.delivery?.hash !== target.deliveryHash || root.review?.verdict === 'pass')
      throw new Error('Reconcile the original report against its changed predecessors before retrying.')
    return { target, affected }
  }
  if (target.kind !== 'delivery-lost') {
    if (target.workerRunId !== attempt.workerRunId || root.review?.verdict === 'pass' ||
        attempt.report && !root.review)
      throw new Error('The original Run or delivery changed. Collect and review any current result first.')
    if (target.kind === 'takeover' ? author.kind === 'agent' :
        ended?.delegationOperationId !== attempt.operationId || ended.workerRunId !== attempt.workerRunId ||
        (ended.state !== 'exited' && ended.state !== 'interrupted'))
      throw new Error('An ended attempt needs its original Run receipt. Only a person may explicitly take over unresolved work.')
    return { target, affected, ...(target.kind === 'execution-ended' ? { ended: ended!.state } : {}) }
  }

  const completion = root.review?.completion
  if (root.review?.verdict !== 'pass' || !completion || completion.hash !== target.completionHash ||
      completion.record.kind !== 'completed' || completion.record.ticketId !== target.nodeId ||
      completion.record.scope.goalId !== goal.id || completion.record.attemptId !== attempt.operationId ||
      completion.record.deliveryHash !== attempt.report?.delivery?.hash)
    throw new Error('Recheck the current signed completion of this Ticket. Earlier verdicts remain in history.')
  signer.verify(completion)

  // Walk signed dependencies, not today's editable graph. Live consumers retain their exact
  // operation and become unknown until reconciled. Never reissue an in-flight input here.
  const claims = new Map(plan.history.flatMap(entry => entry.claim ? [[entry.operationId, entry.claim.proof] as const] : []))
  const consumers = new Map<string, typeof projection.nodes>()
  for (const item of projection.nodes) {
    if (item.node.cancelled || !item.review?.completion || item.review.verdict !== 'pass') continue
    const attempt = item.delegation!
    const proof = attempt.dispatchProof ?? claims.get(attempt.claimOperationId ?? '')
    if (!proof || proof.record.kind !== 'claim' && proof.record.kind !== 'dispatch') continue
    for (const ref of proof.record.predecessors) {
      const list = consumers.get(ref.completionHash) ?? []
      list.push(item)
      consumers.set(ref.completionHash, list)
    }
  }
  const visited = new Set([target.nodeId]), frontier = [target.completionHash]
  for (const hash of frontier) for (const item of consumers.get(hash) ?? []) {
    if (visited.has(item.node.id)) continue
    const attempt = item.delegation!, signed = item.review!.completion!
    const execution = attempt.dispatchProof ?? claims.get(attempt.claimOperationId ?? '')!
    signer.verify(signed)
    signer.verify(execution)
    if (signed.record.kind !== 'completed' || signed.record.scope.goalId !== goal.id || signed.record.ticketId !== item.node.id ||
        signed.record.attemptId !== attempt.operationId || signed.record.executionHash !== execution.hash ||
        signed.record.deliveryHash !== attempt.report?.delivery?.hash)
      throw new Error('Reconcile the affected Ticket with its original signed execution before retrying.')
    visited.add(item.node.id)
    affected.push({ nodeId: item.node.id, delegationOperationId: item.delegation!.operationId })
    frontier.push(item.review!.completion!.hash)
  }
  return { target, affected }
}
