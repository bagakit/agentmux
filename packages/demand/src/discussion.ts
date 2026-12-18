import { optionalDemandInputEpoch } from './collaboration.js'
import type { Demand } from './demand-types.js'
import { goalConclusion, parseGoalPerson, parseGoalWorkRound, type GoalCloseoutHandoff, type GoalPerson } from './goals.js'

export type GoalDiscussionMode = 'open' | 'grill' | 'grounding' | 'plan' | 'closeout'
export type GoalCloseoutGrant = {
  authorizedBy: GoalPerson
  runtimeId: string
  basis: string
  workRound: number
  projectId: string | null
  confirmedRevision: number | null
  revoked?: true
}
export type DiscussionInputBinding = { runId: string; afterSubmissionId: string | null; inputEpoch?: string }

function object(value: unknown, fields: string[], optional: string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(field => !fields.includes(field) && !optional.includes(field)) || fields.some(field => !Object.hasOwn(value, field)))
    throw new Error('Invalid original Goal closeout handoff.')
  return value as Record<string, unknown>
}
function identity(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || /[\0\r\n]/u.test(value)) throw new Error('Invalid original Goal closeout identity.')
  return value
}
function parseCloseoutGrant(value: unknown): GoalCloseoutGrant {
  const p = object(value, ['authorizedBy', 'runtimeId', 'basis', 'workRound', 'projectId', 'confirmedRevision'], ['revoked'])
  if (p.revoked !== undefined && p.revoked !== true) throw new Error('Invalid Goal closeout revocation.')
  return { authorizedBy: parseGoalPerson(p.authorizedBy), runtimeId: identity(p.runtimeId), basis: identity(p.basis),
    workRound: parseGoalWorkRound(p.workRound),
    projectId: p.projectId === null ? null : identity(p.projectId),
    confirmedRevision: p.confirmedRevision === null ? null : parseGoalWorkRound(p.confirmedRevision), ...(p.revoked ? { revoked: true } : {}) }
}

type CloseoutSource = Pick<Demand, 'status' | 'grounding' | 'alignment' | 'closures' | 'cancelledAt' | 'workRound' | 'discussionInputs' | 'projectId'>

/** A grant follows the exact original work round established at handoff. */
export function currentGoalCloseoutInput(goal: CloseoutSource) {
  const input = latestGoalCloseoutInput(goal), scope = input?.closeout
  if (!input || !scope || scope.revoked || goalConclusion(goal).closed || (goal.workRound ?? 0) !== scope.workRound || goal.projectId !== scope.projectId ||
      (scope.confirmedRevision !== null && goal.alignment?.revision !== scope.confirmedRevision)) return undefined
  return input
}

/** A live Goal keeps its round. A historical Done needs a new verification round. */
export function nextGoalCloseoutWorkRound(goal: Demand): number | undefined {
  if (goalConclusion(goal).closed || currentGoalCloseoutInput(goal)) return undefined
  return (goal.workRound ?? 0) + (goal.status === 'done' ? 1 : 0)
}

function latestGoalCloseoutInput(goal: Pick<Demand, 'discussionInputs'>) {
  const inputs = goal.discussionInputs ?? []
  for (let index = inputs.length - 1; index >= 0; index--) {
    const candidate = inputs[index]!
    if (hasCloseoutGrant(candidate)) return candidate
  }
  return undefined
}

export function revokeGoalCloseoutInput(goal: Demand): void {
  const input = latestGoalCloseoutInput(goal)
  if (input) input.closeout.revoked = true
}

function hasCloseoutGrant(input: DemandDiscussionInput): input is DemandDiscussionInput & { closeout: GoalCloseoutGrant } {
  return input.closeout !== undefined
}

export function goalCloseoutHandoff(goal: CloseoutSource & Pick<Demand, 'participations'>): GoalCloseoutHandoff | undefined {
  const input = currentGoalCloseoutInput(goal)
  if (!input) return undefined
  const delivered = goal.participations.some(item => item.kind === 'discussion' && item.operationId === input.operationId &&
    item.hostId === input.hostId && item.agentSessionId === input.agentSessionId)
  return { operationId: input.operationId, basis: input.closeout.basis, hostId: input.hostId, agentSessionId: input.agentSessionId,
    delivery: delivered ? 'confirmed' : 'unconfirmed' }
}
/** A Goal's immutable business request. Core owns actual spatial and input facts. */
export type DemandDiscussionIntent = {
  inputEpoch?: string
  inputRuntimeId?: string
  requestOperationId: string
  mode: 'open' | 'grill' | 'grounding' | 'plan'
  executorId: string
  spaceId: string
  zoneId: string
  agentMuxNote: string
  callerAgentSessionId?: string
  prompt?: string
}
export function parseDemandDiscussionIntent(value: unknown): DemandDiscussionIntent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The original Goal discussion intent is invalid.')
  const p = value as Record<string, unknown>
  if (Object.keys(p).some(key => !['inputEpoch','inputRuntimeId','requestOperationId','mode','executorId','spaceId','zoneId','agentMuxNote','prompt','callerAgentSessionId'].includes(key)) ||
      typeof p.mode !== 'string' || !['open','grill','grounding','plan'].includes(p.mode) ||
      !['requestOperationId','executorId','spaceId','zoneId','agentMuxNote'].every(key => typeof p[key] === 'string' && (p[key] as string).trim() && !(p[key] as string).includes('\0')) ||
      p.inputRuntimeId !== undefined && (typeof p.inputRuntimeId !== 'string' || !p.inputRuntimeId.trim() || /[\0\r\n]/u.test(p.inputRuntimeId)) ||
      p.prompt !== undefined && (typeof p.prompt !== 'string' || p.prompt.includes('\0')) ||
      p.callerAgentSessionId !== undefined && (typeof p.callerAgentSessionId !== 'string' || !p.callerAgentSessionId.trim() || p.callerAgentSessionId.includes('\0'))) throw new Error('The original Goal discussion intent is invalid.')
  return { ...optionalDemandInputEpoch(p.inputEpoch), ...(p.inputRuntimeId === undefined ? {} : { inputRuntimeId: p.inputRuntimeId as string }), requestOperationId: p.requestOperationId as string, mode: p.mode as DemandDiscussionIntent['mode'], executorId: p.executorId as string, spaceId: p.spaceId as string, zoneId: p.zoneId as string, agentMuxNote: p.agentMuxNote as string,
    ...(p.prompt === undefined ? {} : { prompt: p.prompt as string }), ...(p.callerAgentSessionId === undefined ? {} : { callerAgentSessionId: p.callerAgentSessionId as string }) }
}

export type GoalVerificationTarget =
  | { kind: 'mote'; spaceId: string; zoneId: string }
  | { kind: 'new-agent'; spaceId: string; zoneId: string; executorId: string }
  | { kind: 'agent'; hostId: string; agentSessionId: string; tabId: string; regionId: string }

/** Selecting a verifier neither grants closeout authority nor changes the Goal's original discussion. */
export function parseGoalVerificationTarget(value: unknown): GoalVerificationTarget {
  const invalid = (): never => { throw new Error('Choose one exact Mote, new Agent destination or existing Agent for the check.') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid()
  const p = value as Record<string, unknown>
  const key = (name: string) => {
    const field = p[name]
    return typeof field === 'string' && field.trim() && !/[\0\r\n]/u.test(field) && Object.hasOwn(p, name) ? field : invalid()
  }
  const length = Object.keys(p).length
  if (p.kind === 'agent' && length === 5) return { kind: p.kind, hostId: key('hostId'), agentSessionId: key('agentSessionId'), tabId: key('tabId'), regionId: key('regionId') }
  if (p.kind === 'mote' && length === 3) return { kind: p.kind, spaceId: key('spaceId'), zoneId: key('zoneId') }
  if (p.kind === 'new-agent' && length === 4) return { kind: p.kind, spaceId: key('spaceId'), zoneId: key('zoneId'), executorId: key('executorId') }
  return invalid()
}

export type GoalVerificationCreation = {
  operationId: string
  target: Exclude<GoalVerificationTarget, { kind: 'agent' }>
  authorizedBy: GoalPerson
  intent: DemandDiscussionIntent
}
export function parseVerificationCreation(value: unknown): GoalVerificationCreation {
  const p = object(value, ['operationId', 'target', 'authorizedBy', 'intent'])
  const target = parseGoalVerificationTarget(p.target), intent = parseDemandDiscussionIntent(p.intent)
  if (target.kind === 'agent' || target.spaceId !== intent.spaceId || target.zoneId !== intent.zoneId ||
      target.kind === 'new-agent' && target.executorId !== intent.executorId || intent.mode !== 'grounding' || !intent.prompt || intent.callerAgentSessionId !== undefined)
    throw new Error('The selected verifier does not match its original creation.')
  return { operationId: identity(p.operationId), target, authorizedBy: parseGoalPerson(p.authorizedBy), intent }
}
export function parseVerificationCreations(value: unknown): GoalVerificationCreation[] {
  if (!Array.isArray(value)) throw new Error('Invalid verification creations.')
  const creations = value.map(parseVerificationCreation)
  if (new Set(creations.map(item => item.intent.requestOperationId)).size !== creations.length ||
      new Set(creations.map(item => item.operationId)).size !== creations.length) throw new Error('Duplicate verification creation.')
  return creations
}

type GoalVerification = { target: Extract<GoalVerificationTarget, { kind: 'agent' }>; authorizedBy: GoalPerson; runtimeId: string }
type GoalGroundingDelivery = {
  state: 'prepared' | 'attempted' | 'not-applied'
  discussion?: { tabId: string; regionId: string; runtimeId: string; authorizedBy: GoalPerson | { kind: 'agent'; id: string; runId: string } }
}
function parseVerification(value: unknown, input: Record<string, unknown>): GoalVerification {
  const p = object(value, ['target', 'authorizedBy', 'runtimeId'])
  const target = parseGoalVerificationTarget(p.target)
  if (input.mode !== 'grounding' || input.callerAgentSessionId !== undefined ||
      target.kind !== 'agent' || target.hostId !== input.hostId || target.agentSessionId !== input.agentSessionId)
    throw new Error('The verification request does not match its original recipient.')
  return { target, authorizedBy: parseGoalPerson(p.authorizedBy), runtimeId: identity(p.runtimeId) }
}

function parseGroundingDelivery(value: unknown, input: Record<string, unknown>): GoalGroundingDelivery {
  const { state, discussion } = object(value, ['state'], ['discussion'])
  if (input.mode !== 'grounding' || state !== 'prepared' && state !== 'attempted' && state !== 'not-applied' ||
      (discussion === undefined) !== (input.verification !== undefined) || state === 'not-applied' && input.callerAgentSessionId !== undefined)
    throw new Error('Invalid original verification delivery.')
  if (discussion === undefined) return { state }
  const source = object(discussion, ['tabId', 'regionId', 'runtimeId', 'authorizedBy'])
  const address = { tabId: identity(source.tabId), regionId: identity(source.regionId), runtimeId: identity(source.runtimeId) }
  if (input.callerAgentSessionId === undefined)
    return { state, discussion: { ...address, authorizedBy: parseGoalPerson(source.authorizedBy) } }
  const actor = object(source.authorizedBy, ['kind', 'id', 'runId'])
  if (actor.kind !== 'agent' || actor.id !== input.callerAgentSessionId) throw new Error('The original verification sender changed.')
  return { state, discussion: { ...address, authorizedBy: { kind: 'agent', id: identity(actor.id), runId: identity(actor.runId) } } }
}

/** A later explicit request has its own immutable input, separate from PMO creation. */
export type DemandDiscussionInput = DiscussionInputBinding & { operationId: string; mode: 'grill' | 'grounding' | 'closeout'; hostId: string; agentSessionId: string;
  prompt: string; agentMuxNote: string; callerAgentSessionId?: string; verification?: GoalVerification; grounding?: GoalGroundingDelivery; closeout?: GoalCloseoutGrant; unsubmittedBindings?: DiscussionInputBinding[] }

export function discussionInputBinding({ runId, afterSubmissionId, inputEpoch }: DiscussionInputBinding): DiscussionInputBinding {
  return { runId, afterSubmissionId, ...optionalDemandInputEpoch(inputEpoch) }
}

function parseUnsubmittedBinding(value: unknown): DiscussionInputBinding {
  const p = object(value, ['runId', 'afterSubmissionId'], ['inputEpoch'])
  return { runId: identity(p.runId), afterSubmissionId: p.afterSubmissionId === null ? null : identity(p.afterSubmissionId), ...optionalDemandInputEpoch(p.inputEpoch) }
}
export function parseDemandDiscussionInput(value: unknown): DemandDiscussionInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The original discussion input is invalid.')
  const p = value as Record<string, unknown>
  if (Object.keys(p).some(key => !['operationId','mode','hostId','agentSessionId','runId','prompt','agentMuxNote','afterSubmissionId','inputEpoch','callerAgentSessionId','verification','grounding','closeout','unsubmittedBindings'].includes(key)) ||
      !['operationId','hostId','agentSessionId','runId','prompt','agentMuxNote'].every(key => typeof p[key] === 'string' && (p[key] as string).trim() && !/[\0\r]/u.test(p[key] as string)) ||
      p.mode !== 'grill' && p.mode !== 'grounding' && p.mode !== 'closeout' || p.afterSubmissionId !== null && (typeof p.afterSubmissionId !== 'string' || !p.afterSubmissionId.trim()) ||
      p.callerAgentSessionId !== undefined && (typeof p.callerAgentSessionId !== 'string' || !p.callerAgentSessionId.trim())) throw new Error('The original discussion input is invalid.')
  if ((p.mode === 'closeout') !== (p.closeout !== undefined) || p.mode === 'closeout' && p.callerAgentSessionId !== undefined)
    throw new Error('Closeout requires the original person’s authorization.')
  const grounding = p.grounding === undefined ? undefined : parseGroundingDelivery(p.grounding, p)
  if (p.unsubmittedBindings !== undefined && (!Array.isArray(p.unsubmittedBindings) || p.unsubmittedBindings.length === 0 ||
      p.mode !== 'closeout' && (!grounding || grounding.state === 'prepared' || p.callerAgentSessionId !== undefined)))
    throw new Error('Invalid superseded discussion input bindings.')
  const unsubmittedBindings = p.unsubmittedBindings?.map(parseUnsubmittedBinding)
  if (grounding && unsubmittedBindings?.some(binding => binding.runId !== p.runId || binding.inputEpoch !== p.inputEpoch))
    throw new Error('The original verification Run or input epoch changed.')
  return { ...structuredClone(p) as DemandDiscussionInput, ...optionalDemandInputEpoch(p.inputEpoch),
    ...(p.verification === undefined ? {} : { verification: parseVerification(p.verification, p) }),
    ...(grounding ? { grounding } : {}),
    ...(p.closeout === undefined ? {} : { closeout: parseCloseoutGrant(p.closeout) }),
    ...(unsubmittedBindings ? { unsubmittedBindings } : {}) }
}
export function parseDemandDiscussionInputs(value: unknown): DemandDiscussionInput[] {
  if (!Array.isArray(value)) throw new Error('Original discussion inputs require an array.')
  const values = value.map(parseDemandDiscussionInput)
  if (new Set(values.map(item => item.operationId)).size !== values.length) throw new Error('Original discussion inputs have duplicate operations.')
  return values
}
