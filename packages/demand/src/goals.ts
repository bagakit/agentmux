/** Pure Goal facts and validation. Safe to consume from a browser. */
import { deriveObjectId } from '@agentmux/identity'
import { parseDemandEvidence, type DemandEvidence } from './evidence.js'
import type { Demand, DemandStatus } from './demand-types.js'
import { pendingGoalDecision } from './goal-decision.js'
export { parseDemandEvidence, demandEvidenceText, demandEvidenceLabel, type DemandEvidence, type DemandFileEvidence } from './evidence.js'
export * from './goal-decision.js'
export type DemandCriterion = { id: string; text: string }
export function deriveBoundGoalId(runtimeId: string, namespace: string, creationOperationId: string): string {
  return deriveObjectId('agentmux.goal-root.v1', JSON.stringify([runtimeId, namespace, creationOperationId]))
}
/** Directional examples are preserved alongside their ordinary signable criteria. */
export type GoalBoundary = { id: string; is?: string; isNot?: string }
export type DemandAlignmentProposal = {
  boundaries?: GoalBoundary[]
  summary: string
  criteria: DemandCriterion[]
  openQuestions: string[]
}
export type DemandAlignmentConfirmer =
  | { kind: 'agent'; id: string; hostId: string; runtimeId: string }
  | { kind: 'user' | 'device'; id: string }
export type DemandAlignmentInput = DemandAlignmentProposal | {
  summary: string
  boundaries: GoalBoundary[]
  criteria?: DemandAlignmentProposal['criteria']
  openQuestions?: string[]
}

export type DemandAlignment = DemandAlignmentProposal & {
  revision: number
  confirmedAt: number | null
  confirmedBy?: DemandAlignmentConfirmer
}
export type DemandGroundingCheck = {
  criterionId: string
  outcome: 'met' | 'gap' | 'unknown'
  evidence: DemandEvidence[]
  note: string
}
export type DemandGroundingProposal = {
  alignmentRevision: number
  summary: string
  checks: DemandGroundingCheck[]
}
export type UnknownGoalResult = { criterionId: string; reason: string }
export type UnknownGoalResultDecision = { by: { kind: 'user' | 'device'; id: string }; checks: UnknownGoalResult[] }
export type DemandGrounding = DemandGroundingProposal & {
  submissionId: string
  acceptedAt: number | null
  unknownDecision?: UnknownGoalResultDecision
}

export type GoalClosureRequest = {
  operationId: string
  expectedBasis: string
  reason: string
  activityId?: string
}

export type GoalPerson = { kind: 'user' | 'device'; id: string }
export type GoalCloseoutHandoff = {
  operationId: string
  basis: string
  hostId: string
  agentSessionId: string
  delivery: 'unconfirmed' | 'confirmed'
}

export function parseGoalCloseoutHandoff(value: unknown): GoalCloseoutHandoff {
  const p = record(value, 'Goal closeout handoff', ['operationId', 'basis', 'hostId', 'agentSessionId', 'delivery'])
  if (p.delivery !== 'confirmed' && p.delivery !== 'unconfirmed') throw new Error('Invalid Goal closeout delivery state.')
  return { operationId: closureIdentity(p.operationId, 'Handoff operation'), basis: closureIdentity(p.basis, 'Handoff basis'),
    hostId: closureIdentity(p.hostId, 'Recipient Host'), agentSessionId: closureIdentity(p.agentSessionId, 'Recipient Agent'), delivery: p.delivery }
}

export type GoalCloseoutAgent = { kind: 'agent'; id: string; hostId: string; runtimeId: string; handoffOperationId: string; authorizedBy: GoalPerson }
export type GoalFinishRequest = { operationId: string; expectedWorkRound: number; by: GoalPerson | GoalCloseoutAgent }
export type FinishedGoalResult = {
  expectedWorkRound: number
  alignmentRevision: number
  submissionId: string
  acceptedAt: number
  acceptGaps: boolean
  acceptedWithGaps: boolean
  unknownResults?: UnknownGoalResult[]
}

export type GoalClosure = Omit<GoalClosureRequest, 'expectedBasis'> & {
  expectedBasis?: string
  expectedUpdatedAt: number
  by: GoalFinishRequest['by']
  recordedAt: number
  originalAt?: number
  reopenedAt?: number
  result?: FinishedGoalResult
}

export function parseGoalClosureRequest(value: unknown): GoalClosureRequest {
  const source = record(value, 'Goal closure request', ['operationId', 'expectedBasis', 'reason'], ['activityId'])
  return {
    operationId: closureIdentity(source.operationId, 'Closure operation ID'),
    expectedBasis: closureIdentity(source.expectedBasis, 'Original Goal closure basis'),
    reason: text(source.reason, 'Closure reason'),
    ...(source.activityId === undefined ? {} : { activityId: closureIdentity(source.activityId, 'Original activity ID') }),
  }
}

export function parseGoalPerson(value: unknown): GoalPerson {
  const actor = record(value, 'Goal author', ['kind', 'id'])
  if (actor.kind !== 'user' && actor.kind !== 'device') throw new Error('Invalid Goal author')
  return { kind: actor.kind, id: closureIdentity(actor.id, 'Goal author ID') }
}

function parseGoalFinishAuthor(value: unknown): GoalFinishRequest['by'] {
  if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'agent') return parseGoalPerson(value)
  const actor = record(value, 'Goal closeout Agent', ['kind', 'id', 'hostId', 'runtimeId', 'handoffOperationId', 'authorizedBy'])
  return { kind: 'agent', id: closureIdentity(actor.id, 'Agent ID'), hostId: closureIdentity(actor.hostId, 'Agent Host'),
    runtimeId: closureIdentity(actor.runtimeId, 'Agent Runtime'), handoffOperationId: closureIdentity(actor.handoffOperationId, 'Handoff operation'),
    authorizedBy: parseGoalPerson(actor.authorizedBy) }
}

export function parseGoalClosure(value: unknown): GoalClosure {
  const { by, recordedAt, originalAt, reopenedAt, result, expectedUpdatedAt, expectedBasis, operationId, reason, activityId } = record(value, 'Goal closure',
    ['operationId', 'expectedUpdatedAt', 'reason', 'by', 'recordedAt'], ['activityId', 'originalAt', 'reopenedAt', 'result', 'expectedBasis'])
  const actor = parseGoalFinishAuthor(by)
  const previousSave = revision(expectedUpdatedAt, 'Previous Goal save time')
  const parsed = { operationId: closureIdentity(operationId, 'Closure operation ID'),
    reason: text(reason, 'Closure reason'), expectedUpdatedAt: previousSave,
    ...(expectedBasis === undefined ? {} : { expectedBasis: closureIdentity(expectedBasis, 'Original Goal closure basis') }),
    ...(activityId === undefined ? {} : { activityId: closureIdentity(activityId, 'Original activity ID') }) }
  const savedAt = revision(recordedAt, 'Closure timestamp')
  const original = originalAt === undefined ? undefined : revision(originalAt, 'Original activity timestamp')
  const reopened = reopenedAt === undefined ? undefined : revision(reopenedAt, 'Reopened timestamp')
  if (savedAt <= parsed.expectedUpdatedAt || (parsed.activityId === undefined) !== (original === undefined) ||
    original !== undefined && original > savedAt || reopened !== undefined && reopened <= savedAt) throw new Error('Invalid Goal closure chronology')
  const finished = result === undefined ? undefined : parseFinishedGoalResult(result)
  if (finished && (original !== undefined || finished.acceptedAt > savedAt)) throw new Error('Invalid Goal finish chronology')
  if (actor.kind === 'agent' && (!finished || finished.acceptGaps || finished.unknownResults)) throw new Error('A delegated finish requires a fully verified result')
  return { ...parsed, by: actor, recordedAt: savedAt,
    ...(original === undefined ? {} : { originalAt: original }), ...(reopened === undefined ? {} : { reopenedAt: reopened }),
    ...(finished === undefined ? {} : { result: finished }) }
}

function parseFinishedGoalResult(value: unknown): FinishedGoalResult {
  const source = record(value, 'Finished Goal result',
    ['expectedWorkRound', 'alignmentRevision', 'submissionId', 'acceptedAt', 'acceptGaps', 'acceptedWithGaps'], ['unknownResults'])
  if (typeof source.acceptGaps !== 'boolean' || typeof source.acceptedWithGaps !== 'boolean' || source.acceptedWithGaps && !source.acceptGaps)
    throw new Error('Invalid finish decision about gaps')
  return { expectedWorkRound: parseGoalWorkRound(source.expectedWorkRound),
    alignmentRevision: revision(source.alignmentRevision, 'Goal alignment revision'),
    submissionId: closureIdentity(source.submissionId, 'Original Goal result submission'),
    acceptedAt: revision(source.acceptedAt, 'Original result acceptance time'),
    acceptGaps: source.acceptGaps, acceptedWithGaps: source.acceptedWithGaps,
    ...(source.unknownResults === undefined ? {} : { unknownResults: parseUnknownGoalResults(source.unknownResults) }) }
}

export function parseGoalWorkRound(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Expected the original non-negative Goal work round')
  return value
}

/** Ended work stops automatic progression and new admissions. Verification remains readable. */
export function goalWorkEnded(status: DemandStatus): boolean {
  return status === 'done' || status === 'cancelled'
}

function closureIdentity(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || /[\0\r\n]/u.test(value)) throw new Error(`${label} must identify the original record`)
  return value
}

export function parseGoalClosures(value: unknown): GoalClosure[] {
  if (!Array.isArray(value)) throw new Error('Goal closures must be an array')
  const closures = value.map(parseGoalClosure)
  if (new Set(closures.map(closure => closure.operationId)).size !== closures.length ||
    closures.slice(0, -1).some(closure => closure.reopenedAt === undefined)) throw new Error('Invalid Goal closure history')
  return closures
}

export function currentGoalClosure(closures: readonly GoalClosure[] | undefined): GoalClosure | undefined {
  const latest = closures?.at(-1)
  return latest?.reopenedAt === undefined ? latest : undefined
}

/** One conclusion shared by the board, History, detail, Mote and Mobile. */
export function goalConclusion(goal: {
  status: DemandStatus
  alignment?: DemandAlignment
  grounding?: DemandGrounding
  closures?: readonly GoalClosure[]
  cancelledAt?: number
}) {
  if (goal.status === 'cancelled') return { kind: 'cancelled', closed: true, endedAt: goal.cancelledAt } as const
  const accepted = isCurrentGroundingAccepted(goal.alignment, goal.grounding)
  if (goal.status !== 'done') return { kind: accepted ? 'accepted-open' : 'open', closed: false } as const
  const closure = currentGoalClosure(goal.closures)
  if (closure?.result) {
    const result = closure.result
    return { kind: result.unknownResults ? 'finished-unverified' : result.acceptedWithGaps ? 'finished-with-gaps' : 'finished',
      closed: true, endedAt: closure.recordedAt } as const
  }
  if (closure) return { kind: 'closed', closed: true, closure } as const
  if (!accepted) return { kind: 'marked-done', closed: false } as const
  if (goal.grounding?.unknownDecision) return { kind: 'finished-unverified', closed: true } as const
  const withGaps = goal.grounding?.checks.some(check => check.outcome === 'gap')
  return { kind: withGaps ? 'finished-with-gaps' : 'finished', closed: true } as const
}

export function parseUnknownGoalResults(value: unknown): UnknownGoalResult[] {
  if (!Array.isArray(value) || !value.length) throw new Error('Name each unverified criterion and why its evidence cannot be recovered')
  const checks = value.map(item => {
    const p = record(item, 'Unknown result disposition', ['criterionId', 'reason'])
    return { criterionId: text(p.criterionId, 'Criterion ID'), reason: text(p.reason, 'Reason') }
  }).sort((left, right) => left.criterionId < right.criterionId ? -1 : left.criterionId === right.criterionId ? 0 : 1)
  if (new Set(checks.map(check => check.criterionId)).size !== checks.length) throw new Error('Use one disposition per criterion')
  return checks
}

export function parseUnknownGoalResultDecision(value: unknown): UnknownGoalResultDecision {
  const p = record(value, 'Unknown result decision', ['by', 'checks'])
  const by = record(p.by, 'Original decision author', ['kind', 'id'])
  if (by.kind !== 'user' && by.kind !== 'device') throw new Error('Only an authenticated person or device can close with an unknown result')
  return { by: { kind: by.kind, id: text(by.id, 'Original decision author ID') }, checks: parseUnknownGoalResults(p.checks) }
}

export function parseAcceptedGoalResults(value: unknown): DemandGrounding[] {
  if (!Array.isArray(value)) throw new Error('Accepted Goal results must be an array')
  const results = value.map(parseGrounding)
  if (results.some(result => result.acceptedAt === null) || new Set(results.map(result => result.submissionId)).size !== results.length)
    throw new Error('Accepted Goal results need distinct, accepted submissions')
  return results
}

/** The next result step once the original owner confirms the plan's work has passed. */
export function goalPlanReviewState(status: DemandStatus,
  alignment: DemandAlignment | undefined, grounding: DemandGrounding | undefined) {
  if (status !== 'in_review') return undefined
  if (isCurrentGroundingAccepted(alignment, grounding)) return 'accepted'
  if (!grounding) return 'awaiting-report'
  return groundingAcceptanceIssue(alignment, grounding, true) ? 'awaiting-evidence' : 'awaiting-acceptance'
}

type GoalReviewInput = Pick<Demand, 'decisionRequests'> & {
  status: DemandStatus
  alignment?: DemandAlignment | undefined
  grounding?: DemandGrounding | undefined
  resultScope?: import('./goal-grounding.js').GoalResultScope | undefined
  closeoutHandoff?: GoalCloseoutHandoff | undefined
}

/** A person can decide these outstanding results. The owner validates the actual reasons on write. */
export function goalUnknownResultsForClosure({ status, alignment, grounding }: GoalReviewInput) {
  if (status !== 'in_review' || !grounding || isCurrentGroundingAccepted(alignment, grounding)) return []
  const unknown = grounding.checks.filter(check => check.outcome === 'unknown')
  return unknown.length && groundingAcceptanceIssue(alignment, grounding, true, unknown.map(({ criterionId }) => ({ criterionId, reason: '' }))) === null ? unknown : []
}

/** Provenance follows a single submission. Never infer coverage from the wording of a report. */
function goalTicketOnlyChecks({ grounding, resultScope, alignment }: GoalReviewInput) {
  return grounding && grounding.acceptedAt === null && grounding.alignmentRevision === alignment?.revision &&
    resultScope?.submissionId === grounding.submissionId ? resultScope.ticketOnly : []
}

/** The report, not the delivery count, determines the review path in every view. */
export function goalReviewFacts(goal: GoalReviewInput) {
  const { alignment, grounding, status, closeoutHandoff } = goal
  const gaps = grounding?.checks.reduce((count, check) => count + Number(check.outcome === 'gap'), 0) ?? 0
  const unknown = goalUnknownResultsForClosure(goal)
  const ticketOnly = goalTicketOnlyChecks(goal)
  const planReview = goalPlanReviewState(status, alignment, grounding)
  const ready = planReview ? planReview === 'awaiting-acceptance'
    : Boolean(status !== 'done' && grounding && groundingAcceptanceIssue(alignment, grounding, true) === null)
  // A pending decision or an existing handoff changes what to show, never what the owner may accept.
  const step = !planReview || planReview === 'accepted' ? planReview
    : pendingGoalDecision(goal) ? 'awaiting-decision'
    : planReview !== 'awaiting-acceptance' || gaps ? planReview
    : closeoutHandoff ? closeoutHandoff.delivery === 'confirmed' ? 'mote-verifying' : 'handoff-unconfirmed'
    : ticketOnly.length ? 'verify-scope' : planReview
  return { gaps, unknown, ticketOnly, planReview, ready, step, checkScope: step === 'verify-scope' } as const
}

function record(value: unknown, label: string, keys: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`)
  const source = value as Record<string, unknown>
  for (const key of Object.keys(source)) if (!keys.includes(key) && !optional.includes(key)) throw new Error(`${label} has unknown field ${key}`)
  for (const key of keys) if (!(key in source)) throw new Error(`${label} is missing ${key}`)
  return source
}

function text(value: unknown, label: string, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) throw new Error(`${label} must be a ${allowEmpty ? '' : 'non-empty '}string`)
  return value.trim()
}

function revision(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error(`${label} must be a positive integer`)
  return value
}

function acknowledgement(value: unknown, label: string): number | null {
  if (value === null) return null
  return revision(value, label)
}

function texts(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`)
  return value.map((entry, index) => text(entry, `${label}[${index}]`))
}

export function parseAlignmentProposal(value: unknown): DemandAlignmentProposal {
  const source = record(value, 'alignment', ['summary'], ['criteria', 'openQuestions', 'boundaries'])
  const directional = source.boundaries !== undefined
  const raw = directional && source.criteria === undefined ? [] : source.criteria
  if (!Array.isArray(raw)) throw new Error('alignment.criteria must be an array')
  const criteria = raw.map((value, index) => {
    const entry = record(value, `alignment.criteria[${index}]`, ['id', 'text'])
    return { id: text(entry.id, 'criterion.id'), text: text(entry.text, 'criterion.text') }
  })
  if (new Set(criteria.map(entry => entry.id)).size !== criteria.length) throw new Error('alignment criteria IDs must be unique')
  const openQuestions = directional && source.openQuestions === undefined ? [] : texts(source.openQuestions, 'alignment.openQuestions')
  const summary = text(source.summary, 'alignment.summary')
  if (!directional) return { summary, criteria, openQuestions }
  if (!Array.isArray(source.boundaries) || !source.boundaries.length) throw new Error('Give at least one Goal boundary.')
  const byId = new Map(criteria.map(c => [c.id, c.text]))
  const seen = new Set<string>()
  const boundaries = source.boundaries.map(value => {
    const entry = record(value, 'Goal boundary', ['id'], ['is', 'isNot'])
    const id = text(entry.id, 'boundary.id')
    const yes = entry.is === undefined ? undefined : text(entry.is, 'boundary.is')
    const no = entry.isNot === undefined ? undefined : text(entry.isNot, 'boundary.isNot')
    if (seen.has(id) || (!yes && !no)) throw new Error('Each distinct Goal boundary needs an example or counterexample.')
    seen.add(id)
    // The existing Ticket, message and review protocols sign the entire statement. Never parse it back.
    const statement = [yes && 'Seek ' + JSON.stringify(yes), no && 'Avoid ' + JSON.stringify(no)].filter(Boolean).join(' · ')
    if (byId.has(id) && byId.get(id) !== statement) throw new Error('A Goal boundary conflicts with a different criterion. Keep distinct IDs.')
    if (!byId.has(id)) criteria.push({ id, text: statement })
    return { id, ...(yes ? { is: yes } : {}), ...(no ? { isNot: no } : {}) }
  })
  return { summary, criteria, openQuestions, boundaries }
}

export function parseAlignment(value: unknown): DemandAlignment {
  const source = record(value, 'alignment', ['summary', 'criteria', 'openQuestions', 'revision', 'confirmedAt'], ['confirmedBy', 'boundaries'])
  const proposal = parseAlignmentProposal({ summary: source.summary, criteria: source.criteria, openQuestions: source.openQuestions, ...(source.boundaries === undefined ? {} : { boundaries: source.boundaries }) })
  const result: DemandAlignment = { ...proposal, revision: revision(source.revision, 'alignment.revision'), confirmedAt: acknowledgement(source.confirmedAt, 'alignment.confirmedAt') }
  if (source.confirmedBy !== undefined) {
    const actor = record(source.confirmedBy, 'alignment confirmer', ['kind', 'id'], ['hostId', 'runtimeId'])
    const id = text(actor.id, 'alignment confirmer id')
    if (result.confirmedAt === null) throw new Error('An unconfirmed alignment cannot have a confirmer')
    if (actor.kind === 'agent') {
      result.confirmedBy = { kind: actor.kind, id, hostId: text(actor.hostId, 'confirmer Host'), runtimeId: text(actor.runtimeId, 'confirmer Runtime') }
    } else {
      if ((actor.kind !== 'user' && actor.kind !== 'device') || actor.hostId !== undefined || actor.runtimeId !== undefined) throw new Error('Invalid alignment confirmer')
      result.confirmedBy = { kind: actor.kind, id }
    }
  }
  if (result.confirmedAt !== null && alignmentConfirmationIssue(result)) throw new Error('alignment acknowledgement does not match a confirmable proposal')
  return result
}

export function parseGroundingProposal(value: unknown): DemandGroundingProposal {
  const source = record(value, 'grounding', ['alignmentRevision', 'summary', 'checks'])
  if (!Array.isArray(source.checks)) throw new Error('grounding.checks must be an array')
  const checks: DemandGroundingCheck[] = source.checks.map((value, index) => {
    const entry = record(value, `grounding.checks[${index}]`, ['criterionId', 'outcome', 'evidence', 'note'])
    if (entry.outcome !== 'met' && entry.outcome !== 'gap' && entry.outcome !== 'unknown') throw new Error('grounding outcome must be met, gap or unknown')
    if (!Array.isArray(entry.evidence)) throw new Error('check.evidence must be an array')
    return { criterionId: text(entry.criterionId, 'check.criterionId'), outcome: entry.outcome, evidence: entry.evidence.map(parseDemandEvidence), note: text(entry.note, 'check.note', true) }
  })
  if (new Set(checks.map(entry => entry.criterionId)).size !== checks.length) throw new Error('grounding criterion IDs must be unique')
  return { alignmentRevision: revision(source.alignmentRevision, 'grounding.alignmentRevision'), summary: text(source.summary, 'grounding.summary'), checks }
}

export function parseGrounding(value: unknown): DemandGrounding {
  const source = record(value, 'grounding', ['alignmentRevision', 'summary', 'checks', 'submissionId', 'acceptedAt'], ['unknownDecision'])
  const proposal = parseGroundingProposal({ alignmentRevision: source.alignmentRevision, summary: source.summary, checks: source.checks })
  const acceptedAt = acknowledgement(source.acceptedAt, 'grounding.acceptedAt')
  const unknownDecision = source.unknownDecision === undefined ? undefined : parseUnknownGoalResultDecision(source.unknownDecision)
  const unknown = new Set(proposal.checks.filter(check => check.outcome === 'unknown').map(check => check.criterionId))
  if (acceptedAt !== null && unknown.size && !unknownDecision ||
      unknownDecision && (acceptedAt === null || unknownDecision.checks.length !== unknown.size ||
        unknownDecision.checks.some(check => !unknown.has(check.criterionId))))
    throw new Error('The decision must cover the exact accepted unknown results')
  return { ...proposal, submissionId: text(source.submissionId, 'grounding.submissionId'), acceptedAt, ...(unknownDecision ? { unknownDecision } : {}) }
}

/** A location is not a proof: callers still show the Agent's claim and its source. */
export function isDemandEvidenceReference(value: DemandEvidence): boolean {
  if (typeof value !== 'string') { try { parseDemandEvidence(value); return true } catch { return false } }
  const reference = value.trim()
  if (!reference || /[\r\n]/u.test(reference)) return false
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(reference)) {
    try { const location = new URL(reference); return location.pathname.length > 0 || location.hostname.length > 0 } catch { return false }
  }
  return (reference.includes('/') && !reference.endsWith('/')) || /^(?:[^\s/:]+\.[^\s/:]+(?::[1-9]\d*(?::[1-9]\d*)?)?|[^\s/:]+:[1-9]\d*(?::[1-9]\d*)?)$/u.test(reference)
}

/** Saved human acceptance is a fact; later readiness checks cannot revoke it. */
export function isCurrentGroundingAccepted(alignment: DemandAlignment | undefined, grounding: DemandGrounding | undefined): boolean {
  return Boolean(alignment && alignment.confirmedAt !== null && grounding && grounding.acceptedAt !== null && grounding.alignmentRevision === alignment.revision)
}

export function alignmentConfirmationIssue(alignment: DemandAlignment | undefined): string | null {
  if (!alignment?.summary.trim()) return 'Ask Mote to propose the goal first.'
  if (alignment.criteria.length === 0) return 'The goal needs at least one success criterion.'
  if (alignment.openQuestions.length > 0) return 'Resolve the open questions before confirming the goal.'
  return null
}

export function groundingAcceptanceIssue(alignment: DemandAlignment | undefined, grounding: DemandGrounding | undefined, acceptGaps = false,
  dispositions: readonly UnknownGoalResult[] = []): string | null {
  const goalIssue = alignmentConfirmationIssue(alignment)
  if (goalIssue) return goalIssue
  if (!alignment || alignment.confirmedAt === null) return 'Confirm the current goal before accepting results.'
  if (!grounding) return 'Ask Mote to ground the results first.'
  if (grounding.alignmentRevision !== alignment.revision) return 'These results refer to an earlier goal. Ask Mote to check the current goal.'
  const checks = new Map(grounding.checks.map(check => [check.criterionId, check]))
  if (checks.size !== alignment.criteria.length || grounding.checks.length !== checks.size) return 'Every current success criterion needs exactly one result check.'
  const resolved = new Set(dispositions.map(item => item.criterionId))
  if (dispositions.some(item => checks.get(item.criterionId)?.outcome !== 'unknown'))
    return 'Each disposition must name a currently unknown result.'
  for (const criterion of alignment.criteria) {
    const check = checks.get(criterion.id)
    if (!check) return `Missing result for: ${criterion.text}`
    if (check.outcome === 'unknown') {
      if (!resolved.has(criterion.id)) return `Result is still unknown: ${criterion.text}`
      continue
    }
    if (check.evidence.length === 0 || !check.evidence.every(isDemandEvidenceReference)) return `Missing locatable evidence for: ${criterion.text}`
    if (check.outcome === 'gap' && !check.note.trim()) return `Describe the remaining gap: ${criterion.text}`
    if (check.outcome === 'gap' && !acceptGaps) return 'There are remaining gaps. Review them and explicitly accept with gaps.'
  }
  return null
}

export { parseDemandParticipations, parseDemandCreationOrigin } from './collaboration.js'
