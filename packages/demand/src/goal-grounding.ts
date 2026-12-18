import { deriveObjectId } from '@agentmux/identity'
import type { Demand } from './demand-types.js'
import { projectGoalPlan, type GoalPlanNodeProjection, type GoalPlanProjection } from './goal-plan.js'
import { parseGrounding, goalWorkEnded, isDemandEvidenceReference, type DemandEvidence, type DemandGrounding, type DemandGroundingCheck } from './goals.js'

/** Freeze the Goal facts a person reviews for a closure decision. Activity and link edits are independent. */
export function goalClosureBasis(goal: Demand, grounding: DemandGrounding | null | undefined = currentGoalGrounding(goal)): string {
  return deriveObjectId('agentmux.goal-close-basis.v1', JSON.stringify([
    goal.id, goal.workRound ?? 0, goal.status, goal.projectId, goal.description, goal.alignment?.revision, goal.alignment?.confirmedAt,
    goal.plan?.revision, grounding?.submissionId, grounding?.acceptedAt
  ]))
}

type GoalGroundingFacts = Pick<Demand, 'id' | 'alignment' | 'grounding' | 'groundingWorkRound' | 'acceptedGroundingSource' | 'plan' | 'delegations' | 'patrols' | 'workRound'>

/** Distinguish an original Goal report from the prior flat collection of worker reports. */
export function independentGoalGrounding(goal: GoalGroundingFacts): DemandGrounding | undefined {
  if ((goal.groundingWorkRound ?? 0) !== (goal.workRound ?? 0)) return undefined
  const { alignment, delegations, patrols } = goal
  const grounding = goal.grounding?.acceptedAt != null ? goal.acceptedGroundingSource : goal.grounding
  if (!alignment || !grounding || grounding.alignmentRevision !== alignment.revision || grounding.acceptedAt !== null) return undefined
  if (!delegations?.some(attempt => attempt.collection?.groundingSubmissionId === grounding.submissionId)) return grounding
  // A patrol could attach this same Goal report to a collected worker. The original
  // applied inspection, with its full reported check content, remains on the Goal.
  const { alignmentRevision, summary, checks } = grounding
  return patrols?.some(({ report }) => report?.applied &&
    JSON.stringify(report.grounding) === JSON.stringify({ alignmentRevision, summary, checks })) ? grounding : undefined
}

function independentlyCoveredCriteria(report: DemandGrounding | undefined) {
  return new Set(report?.checks.filter(check => check.outcome === 'met' && check.evidence.length &&
    check.evidence.every(isDemandEvidenceReference)).map(check => check.criterionId))
}

export type GoalResultScope = { submissionId: string; ticketOnly: string[] }

/** The optional provenance travels with its report across full and incremental reads.
 * An unrelated observation must never annotate a different report. */
export function parseGoalResult(value: unknown, scope: unknown): { grounding?: DemandGrounding; resultScope?: GoalResultScope } {
  if (value === undefined) return {}
  const grounding = parseGrounding(value)
  if (grounding.acceptedAt !== null || !scope || typeof scope !== 'object' ||
      !('submissionId' in scope) || scope.submissionId !== grounding.submissionId ||
      !('ticketOnly' in scope) || !Array.isArray(scope.ticketOnly) || !scope.ticketOnly.length ||
      scope.ticketOnly.length > grounding.checks.length) return { grounding }
  const met = new Set(grounding.checks.filter(check => check.outcome === 'met').map(check => check.criterionId))
  if (!scope.ticketOnly.every(id => met.delete(id))) return { grounding }
  return { grounding, resultScope: { submissionId: grounding.submissionId, ticketOnly: [...scope.ticketOnly] } }
}

/** Read-only provenance, bound to the reported result. A signed Ticket verifies
 * its own delivery. It cannot attest to the scope of an independent Goal check. */
export function goalResultScope(goal: GoalGroundingFacts, result: DemandGrounding | undefined): GoalResultScope | undefined {
  if (!goal.plan?.nodes.length || !result || result.acceptedAt !== null ||
      result.alignmentRevision !== goal.alignment?.revision) return
  const covered = independentlyCoveredCriteria(independentGoalGrounding(goal))
  const ticketOnly = result.checks.filter(check => check.outcome === 'met' && !covered.has(check.criterionId))
    .map(check => check.criterionId)
  if (ticketOnly.length) return { submissionId: result.submissionId, ticketOnly }
}

type TicketRow = Pick<GoalPlanNodeProjection, 'node' | 'delegation' | 'review' | 'staleCriteria' | 'unknown'> & {
  state: GoalPlanNodeProjection['state'] | null
}
type TicketContribution = DemandGroundingCheck & {
  nodeId: string; replaces: string[]; operationId: string | undefined; title: string; submittedAt: number; finding: string | undefined
}

function ticketContributions(rows: readonly TicketRow[], findingIds?: ReadonlySet<string>) {
  const byCriterion = new Map<string, TicketContribution[]>()
  const basis = []
  for (const { node, state, delegation, review, staleCriteria, unknown } of rows) {
    if (!state || state === 'cancelled') continue
    const report = delegation?.report
    const deliveryHash = report?.delivery?.hash
    const signedPass = state === 'done' && Boolean(deliveryHash && review?.deliveryHash === deliveryHash && review.completion)
    if (!findingIds) basis.push([node.id, state, delegation?.operationId, deliveryHash, review?.operationId, review?.completion?.hash])
    for (const criterionId of node.criterionIds) {
      if (findingIds && !findingIds.has(criterionId)) continue
      const check = staleCriteria.includes(criterionId) || unknown.includes('predecessors') || !deliveryHash
        ? undefined : report?.grounding.checks.find(result => result.criterionId === criterionId)
      const evidence = (check?.evidence ?? []).filter(isDemandEvidenceReference)
      const met = signedPass && check?.outcome === 'met' && evidence.length > 0
      // A signed audit can pass its own review while identifying a gap in the product.
      const gap = check?.outcome === 'gap' && evidence.length > 0 && Boolean(check.note)
      const outcome = met ? 'met' : gap ? 'gap' : 'unknown'
      // The detail view needs only the original quote. Avoid composing another full report.
      const note = findingIds ? '' : `${node.title} (${node.id})${report ? ` · ${report.replyMessageId}` : ''}: ${outcome === 'unknown'
        ? `Unverified (${state}${staleCriteria.includes(criterionId) ? ', standard changed' : ''}).${check?.note ? ` ${check.note}` : ''}`
        : check!.note || 'Current delivery independently verified.'}`
      const source = { nodeId: node.id, criterionId, outcome, note, evidence,
        operationId: delegation?.operationId, title: node.title, submittedAt: report?.submittedAt ?? 0,
        finding: check?.outcome === outcome ? check.note : undefined,
        replaces: met ? (delegation?.predecessors ?? []).filter(ref => ref.deliveryHash && ref.completionHash).map(ref => ref.nodeId) : [] } as const
      const contributions = byCriterion.get(criterionId)
      if (contributions) contributions.push(source)
      else byCriterion.set(criterionId, [source])
    }
  }
  return { byCriterion, basis }
}

function currentContributions(contributions: TicketContribution[] = []) {
  const resolved = new Set(contributions.flatMap(source => source.replaces))
  return contributions.filter(source => source.outcome !== 'gap' || !resolved.has(source.nodeId))
}

export type GoalTicketFinding = { nodeId: string; operationId: string; title: string; note: string; submittedAt: number }

/** A single attributable example per open check. Never parse the aggregate prose,
 * infer a missing review or cite a predecessor whose gap has been repaired. */
export function goalTicketFindings(rows: readonly TicketRow[], checks: readonly DemandGroundingCheck[]) {
  const findings = new Map<string, GoalTicketFinding>()
  const open = checks.filter(check => check.outcome !== 'met')
  if (!open.length) return findings
  const { byCriterion } = ticketContributions(rows, new Set(open.map(check => check.criterionId)))
  for (const { criterionId, outcome } of open) {
    for (const source of currentContributions(byCriterion.get(criterionId))) {
      if (source.outcome !== outcome || !source.operationId || !source.finding?.trim()) continue
      if ((findings.get(criterionId)?.submittedAt ?? -1) < source.submittedAt)
        findings.set(criterionId, { nodeId: source.nodeId, operationId: source.operationId,
          title: source.title, note: source.finding, submittedAt: source.submittedAt })
    }
  }
  return findings
}

/** Reuse the Demand owner's current attempts and receipts without rewriting original reports. */
export function currentGoalGrounding(goal: GoalGroundingFacts, projection?: GoalPlanProjection): DemandGrounding | undefined {
  const { alignment, grounding, plan, delegations = [] } = goal
  if (!alignment || !plan?.nodes.length) return grounding
  if (!grounding && !delegations.some(attempt => attempt.planNodeId && attempt.report)) return undefined

  const current = projection ?? projectGoalPlan(plan, delegations, alignment.criteria, undefined, alignment.revision)
  const { byCriterion, basis } = ticketContributions(current.nodes)
  const independent = independentGoalGrounding(goal)
  const independentChecks = new Map(independent?.checks.map(check => [check.criterionId, check]))
  const checks = alignment.criteria.map(({ id }): DemandGroundingCheck => {
    const sources: DemandGroundingCheck[] = currentContributions(byCriterion.get(id))
    const check = independentChecks.get(id)
    if (independent && check) {
      const supported = check.evidence.length > 0 && check.evidence.every(isDemandEvidenceReference) &&
        (check.outcome !== 'gap' || Boolean(check.note.trim()))
      sources.push({ ...check, outcome: supported ? check.outcome : 'unknown',
        note: [`Independent Goal report ${independent.submissionId}.`, check.note,
          !supported && check.outcome !== 'unknown' ? 'The reported outcome needs locatable evidence and any gap needs a description.' : ''].filter(Boolean).join(' ') })
    }
    if (!sources.length) return { criterionId: id, outcome: 'unknown', evidence: [], note: 'No current Ticket verifies this success criterion.' }
    const evidence = new Map<string, DemandEvidence>()
    for (const source of sources) for (const ref of source.evidence) evidence.set(JSON.stringify(ref), ref)
    return { criterionId: id,
      outcome: sources.some(source => source.outcome === 'unknown') ? 'unknown' : sources.some(source => source.outcome === 'gap') ? 'gap' : 'met',
      evidence: [...evidence.values()], note: sources.map(source => source.note).join('\n') }
  })
  const summary = independent ? `Current evidence from the original Goal plan.\n${independent.summary}` : 'Current evidence from the original Goal plan.'
  const proposal = { alignmentRevision: alignment.revision, summary, checks }
  const identity = independent ? [goal.id, proposal, basis, independent.submissionId] : [goal.id, proposal, basis]
  const submissionId = deriveObjectId('agentmux.goal-current-grounding.v1', JSON.stringify(identity))
  return grounding?.submissionId === submissionId ? grounding : { ...proposal, submissionId, acceptedAt: null }
}

/** Only the independent report can suggest redundant work. Aggregating this plan's
 * own passes would let one narrow check erase another Ticket on the same criterion. */
export function goalScopeReview(goal: GoalGroundingFacts & Pick<Demand, 'status'>, projection: GoalPlanProjection) {
  const { alignment, plan } = goal
  if (!plan || !alignment?.confirmedAt || plan.alignmentRevision !== alignment.revision || goalWorkEnded(goal.status)) return
  const report = independentGoalGrounding(goal)
  if (!report) return
  const covered = independentlyCoveredCriteria(report)
  if (!covered.size) return
  const claimed = new Set<string>()
  for (const { change } of plan.history) {
    if (!change) continue
    if (change.assignment.kind === 'claim') claimed.add(change.nodeId)
    else claimed.delete(change.nodeId)
  }
  // A current counterexample takes precedence even when other missing checks
  // mask it in the combined Goal outcome.
  for (const row of projection.nodes) {
    if (row.state === 'cancelled') continue
    for (const check of row.delegation?.report?.grounding.checks ?? [])
      if (check.outcome === 'gap') covered.delete(check.criterionId)
  }
  const nodeIds = new Set<string>(), parents = new Map<string, string[]>(), keep: string[] = []
  for (const { node, state, attempts, staleCriteria } of projection.nodes) {
    if (state === 'cancelled') continue
    parents.set(node.id, node.dependsOn)
    if ((state === 'ready' || state === 'waiting') && !attempts && !node.claimOpen && !claimed.has(node.id) &&
        !staleCriteria.length && node.criterionIds.length && node.criterionIds.every(id => covered.has(id))) nodeIds.add(node.id)
    else keep.push(node.id)
  }
  // Propagate the need for a prerequisite backwards once, regardless of plan order.
  for (const id of keep) for (const parent of parents.get(id) ?? []) if (nodeIds.delete(parent)) keep.push(parent)
  return nodeIds.size ? { submissionId: report.submissionId, workRound: goal.groundingWorkRound ?? 0, nodeIds } : undefined
}

/** A deliberate retirement returns to the Goal result even if no live Ticket remains. */
export function goalPlanNeedsResult(goal: GoalGroundingFacts, plan: Pick<GoalPlanProjection, 'done' | 'total'>) {
  return plan.done === plan.total && (plan.total > 0 || Boolean(goal.plan?.history.some(item => item.retiredFor?.workRound === (goal.workRound ?? 0)) && independentGoalGrounding(goal)))
}
