export { takeoverCancellationRecord } from './agent-takeover-cancellation-record.js'
export * from './agent-takeover-cancellation.js'
import { sameAgentInputKey } from './agent-input-identity.js'
import { matchesTakeoverInputStatus } from './agent-takeover-input-status.js'
import { parseAgentNativeResumeSource } from './agent-native-sessions.js'
import type { AgentNativeResumeSource } from './types.js'
import { AgentMuxError } from './errors.js'
import { validateAgentPromptInputKey, optionalInputEpoch, type AgentPromptInputKey } from './agent-prompt-condition.js'
import { parseAgentStopIdentity, parseAgentStopReceipt, type AgentMuxAgentStopReceipt } from './agent-stop-receipt.js'
import { safeId } from './agent-identifiers.js'
import { rpcRecord, rpcString } from './rpc-data.js'
import { parseSpaceAuthorityRef, type SpaceAuthorityRef, type SpaceAuthoritySource } from './space-reference.js'
import type { AgentMuxRunRef } from './types.js'
import type { AgentMuxSpaceAddress } from './space-control.js'

/** The selected source is a locator. The original Core verifies membership and freezes its facts. */
export type AgentTakeoverSource = { hostId: string; expectedRuntimeId?: string; agentSessionId?: string; expectedRun?: AgentMuxRunRef; closeOperationId?: string; automationOperationId?: string; nativeSource?: AgentNativeResumeSource; executorId?: string; organization: SpaceAuthorityRef | null }
export type TakeoverAutomationIdentity = { operationId: string; sourceSessionId: string; recipientSessionId: string }
export type TakeoverAutomationReceipt = TakeoverAutomationIdentity & { sourceAgentId: string; recipientAgentId: string; arrangementIds: string[] }
export function parseTakeoverAutomationReceipt(value: unknown, code = 'CONTROL_PROTOCOL_ERROR'): TakeoverAutomationReceipt {
  const p = rpcRecord(value, ['operationId', 'sourceSessionId', 'recipientSessionId', 'sourceAgentId', 'recipientAgentId', 'arrangementIds'], code)
  const sourceSessionId = rpcString(p.sourceSessionId, 'Transfer source Session'), recipientSessionId = rpcString(p.recipientSessionId, 'Transfer destination Session')
  const sourceAgentId = rpcString(p.sourceAgentId, 'Transfer source Agent'), recipientAgentId = rpcString(p.recipientAgentId, 'Transfer destination Agent')
  if (sourceSessionId === recipientSessionId || sourceAgentId === recipientAgentId || !Array.isArray(p.arrangementIds))
    return invalid('Automation transfer requires distinct original Agents and its saved arrangements.', code)
  const arrangementIds = p.arrangementIds.map(id => rpcString(id, 'Original arrangement'))
  if (new Set(arrangementIds).size !== arrangementIds.length) return invalid('Automation transfer arrangement IDs are duplicated.', code)
  return { operationId: rpcString(p.operationId, 'Automation transfer operation'), sourceSessionId, recipientSessionId, sourceAgentId, recipientAgentId, arrangementIds }
}
export type AgentTakeoverOrganization = { reference: SpaceAuthorityRef; kind: 'project' | 'mote'; organizationId: string; title: string }
export type AgentTakeoverNature = 'takeover' | 'promotion' | 'handson' | 'transfer'
export type AgentTakeoverRecipientObservation = {
  run: Pick<import('./types.js').AgentMuxRun, 'runId' | 'state' | 'exitCode' | 'exitSignal'>
  nativeIdentity: 'confirmed' | 'observed' | 'unconfirmed'
  initialInput: 'launch-carried' | 'terminal-confirmed' | 'native-admitted' | 'not-applied' | 'unknown'
  /** Whether the execution owner can advance the selected source actions on this Run. */
  handoff?: 'confirmed' | 'unconfirmed'
}

/** Launch and PTY receipts prove transport only. A recoverable Provider also needs its durable conversation identity. */
export function takeoverTransportConfirmed(input: {
  requiresNativeAdmission: boolean
  durableNativeIdentity: boolean
  resumeStrategy(): import('./types.js').AgentResumeStrategy['kind'] | undefined
}): boolean {
  return !input.requiresNativeAdmission && (input.durableNativeIdentity || input.resumeStrategy() === 'none')
}

/** A confirmed first Run exit with no native recovery or admission evidence. */
export function takeoverRecipientExited(observation: AgentTakeoverRecipientObservation | undefined): boolean {
  return Boolean(observation && (observation.run.state === 'exited' || observation.run.state === 'interrupted') &&
    observation.nativeIdentity === 'unconfirmed' && observation.initialInput !== 'native-admitted')
}
export type AgentTakeoverProvenance = {
  source: { hostId: string; runtimeId: string; agentSessionId: string | null; run: AgentMuxRunRef | null; closeOperationId?: string; automationOperationId?: string; organization: AgentTakeoverOrganization | null; organizationIssue?: string; nativeSource?: AgentNativeResumeSource; executorId?: string }
  destination: { owner: { runtimeId: string }; address: AgentMuxSpaceAddress; organization: AgentTakeoverOrganization | null }
  nature: AgentTakeoverNature | null
}
/** Source/destination qualification before the original spatial owner allocates the actual address. */
export type AgentTakeoverPreparation = Omit<AgentTakeoverProvenance, 'destination'> & {
  destination: Omit<AgentTakeoverProvenance['destination'], 'address'>
}
export type AgentTakeoverQuery = { expectedRuntimeId: string; direction: 'incoming' | 'outgoing'; subject: { runtimeId: string; agentSessionId: string }; cursor?: string; limit?: number }
export type AgentTakeoverRecord = {
  requestId: string
  agent: { hostId: string; runtimeId: string | null; agentSessionId: string; run: AgentMuxRunRef | null }
  takeover: AgentTakeoverProvenance
  phase: 'prepared' | 'active' | 'retired' | 'unconfirmed'
  issue: string | null
}
export type AgentTakeoverPage = {
  owner: SpaceAuthoritySource; direction: AgentTakeoverQuery['direction']; subject: AgentTakeoverQuery['subject']; records: AgentTakeoverRecord[]; nextCursor: string | null
  coverage: { scope: 'selected-owner'; history: 'recorded-takeovers'; audience?: 'recipient' | 'source' }
}
export const AGENT_TAKEOVER_METHODS = { 'agent.takeover.ls': 'short', 'agent.takeover.deliver': 'long', 'agent.takeover.deliver.inspect': 'short', 'agent.takeover.deliver.ls': 'short' } as const
const invalid = (message: string, code = 'INVALID_CONTROL_REQUEST'): never => { throw new AgentMuxError(message, code) }
const run = (value: unknown): AgentMuxRunRef => { const p = rpcRecord(value, ['runId']); return { runId: rpcString(p.runId, 'Original Takeover Run') } }
export function parseAgentTakeoverSource(value: unknown): AgentTakeoverSource {
  const p = rpcRecord(value, ['hostId', 'expectedRuntimeId', 'agentSessionId', 'expectedRun', 'closeOperationId', 'automationOperationId', 'organization', 'nativeSource', 'executorId'])
  if (p.closeOperationId !== undefined) parseAgentStopIdentity({ agentSessionId: p.agentSessionId, expectedRun: p.expectedRun, operationId: p.closeOperationId })
  if (p.agentSessionId === undefined && (!p.nativeSource || !p.executorId || p.organization !== null || p.expectedRun !== undefined)) invalid('A native-only Takeover retains its exact native locator and Executor, without a fabricated Agent or organization.')
  return { ...automationTransferIntent(p), ...(p.closeOperationId === undefined ? {} : { closeOperationId: rpcString(p.closeOperationId, 'Original source Stop operation') }),
    ...(p.expectedRuntimeId === undefined ? {} : { expectedRuntimeId: rpcString(p.expectedRuntimeId, 'Original Takeover source Runtime') }), hostId: rpcString(p.hostId, 'Original Takeover Host'), ...(p.agentSessionId === undefined ? {} : { agentSessionId: rpcString(p.agentSessionId, 'Original Takeover Session') }),
    ...(p.nativeSource === undefined ? {} : { nativeSource: parseAgentNativeResumeSource(p.nativeSource) }), ...(p.executorId === undefined ? {} : { executorId: rpcString(p.executorId, 'Original history Executor') }),
    organization: p.organization === null ? null : parseSpaceAuthorityRef(p.organization), ...(p.expectedRun === undefined ? {} : { expectedRun: run(p.expectedRun) }) }
}
function automationTransferIntent(input: Record<string, unknown>): { automationOperationId?: string } {
  if (input.automationOperationId === undefined) return {}
  const id = rpcString(input.automationOperationId, 'Original Automation transfer operation')
  if (typeof input.agentSessionId !== 'string' || id === input.closeOperationId)
    return invalid('Automation transfer requires the original managed Agent and a distinct operation.')
  return { automationOperationId: id }
}
export function agentTakeoverNature(source: AgentTakeoverOrganization | null, target: AgentTakeoverOrganization | null): AgentTakeoverNature | null {
  if (!source || !target) return null
  if (source.kind === 'project' && target.kind === 'mote') return 'promotion'
  if (source.kind === 'mote' && target.kind === 'project') return 'takeover'
  return source.reference.runtimeId === target.reference.runtimeId && source.kind === target.kind && source.organizationId === target.organizationId ? 'takeover' : 'transfer'
}
export function parseAgentTakeoverProvenance(value: unknown): AgentTakeoverProvenance {
  return parseTakeoverRelation(value, false)
}

function parseTakeoverRelation(value: unknown, participantOnly: boolean): AgentTakeoverProvenance {
  const p = rpcRecord(value, ['source', 'destination', 'nature'])
  const relationFields = ['hostId', 'runtimeId', 'agentSessionId', 'run', 'closeOperationId', 'automationOperationId', 'organization']
  const source = rpcRecord(p.source, participantOnly ? relationFields : [...relationFields, 'organizationIssue', 'nativeSource', 'executorId'])
  const destination = rpcRecord(p.destination, ['owner', 'address', 'organization'])
  const organization = (value: unknown): AgentTakeoverOrganization | null => {
    if (value === null) return null
    const q = rpcRecord(value, ['reference', 'kind', 'organizationId', 'title'])
    if (q.kind !== 'project' && q.kind !== 'mote' || typeof q.title !== 'string') invalid('The original Takeover organization is unconfirmed.')
    return { reference: parseSpaceAuthorityRef(q.reference), kind: q.kind as 'project' | 'mote', organizationId: rpcString(q.organizationId, 'Original organization identity'), title: q.title as string }
  }
  const origin = organization(source.organization), target = organization(destination.organization), ownerRecord = rpcRecord(destination.owner, ['runtimeId']), owner = { runtimeId: rpcString(ownerRecord.runtimeId, 'Original Takeover admission Runtime') }
  const address = rpcRecord(destination.address, ['spaceId', 'zoneId', 'workspaceId', 'displayWorkspaceId', 'groupId', 'tabId', 'regionId'])
  const location = Object.fromEntries(['spaceId', 'zoneId', 'workspaceId', 'displayWorkspaceId', 'groupId', 'tabId', 'regionId'].map(key => [key, (key === 'spaceId' || key === 'zoneId') && address[key] === null ? null : rpcString(address[key], 'Original Takeover address')])) as AgentMuxSpaceAddress
  // Existing creation records retain their original label. New Handson work uses Mote Threads.
  const retainedProjectTakeover = p.nature === 'handson' && origin?.kind === 'mote' && target?.kind === 'project'
  if (target && (target.reference.runtimeId !== owner.runtimeId) || !retainedProjectTakeover && p.nature !== agentTakeoverNature(origin, target))
    invalid('Takeover nature or destination disagrees with its original organization facts.')
  if (source.closeOperationId !== undefined) parseAgentStopIdentity({ agentSessionId: source.agentSessionId, expectedRun: source.run, operationId: source.closeOperationId })
  if (source.agentSessionId === null && (source.run !== null || origin !== null || !participantOnly && (!source.nativeSource || !source.executorId))) invalid('The native-only source cannot claim a Session, Run or organization.')
  if (source.organizationIssue !== undefined && (typeof source.organizationIssue !== 'string' || !source.organizationIssue || origin !== null)) invalid('An original organization observation issue must keep its organization unknown.')
  return { source: { ...automationTransferIntent(source), ...(source.closeOperationId === undefined ? {} : { closeOperationId: rpcString(source.closeOperationId, 'Original source Stop operation') }), ...(source.organizationIssue === undefined ? {} : { organizationIssue: source.organizationIssue as string }), ...(source.nativeSource === undefined ? {} : { nativeSource: parseAgentNativeResumeSource(source.nativeSource) }), ...(source.executorId === undefined ? {} : { executorId: rpcString(source.executorId, 'Original history Executor') }), hostId: rpcString(source.hostId, 'Original Takeover Host'), runtimeId: rpcString(source.runtimeId, 'Original Takeover Runtime'),
    agentSessionId: source.agentSessionId === null ? null : rpcString(source.agentSessionId, 'Original Takeover Session'), run: source.run === null ? null : run(source.run), organization: origin },
    destination: { owner, address: location, organization: target }, nature: p.nature as AgentTakeoverNature | null }
}
export function parseAgentTakeoverQuery(value: unknown): AgentTakeoverQuery {
  const p = rpcRecord(value, ['expectedRuntimeId', 'direction', 'subject', 'cursor', 'limit']), source = rpcRecord(p.subject, ['runtimeId', 'agentSessionId'])
  if (p.direction !== 'incoming' && p.direction !== 'outgoing') invalid('Takeover query requires its exact incoming or outgoing relation.')
  if (p.limit !== undefined && (!Number.isSafeInteger(p.limit) || Number(p.limit) < 1 || Number(p.limit) > 100)) invalid('Takeover query limit must be between one and one hundred.')
  return { expectedRuntimeId: rpcString(p.expectedRuntimeId, 'Original Takeover admission Runtime'), direction: p.direction as 'incoming' | 'outgoing', subject: { runtimeId: rpcString(source.runtimeId, 'Original Takeover source Runtime'), agentSessionId: rpcString(source.agentSessionId, 'Original Takeover source Session') },
    ...(p.cursor === undefined ? {} : { cursor: rpcString(p.cursor, 'Original Takeover cursor') }), ...(p.limit === undefined ? {} : { limit: Number(p.limit) }) }
}

/** Organization identities are original Core facts; directory and presentation names never choose them. */
export function takeoverOrganization(space: import('./space-control.js').AgentMuxSpaceFact | null | undefined, runtimeId: string): AgentTakeoverOrganization | null {
  if (!space || space.issue) return null
  if (space.kind === 'mote' && space.topicId) return { reference: { runtimeId, spaceId: space.spaceId }, kind: 'mote', organizationId: space.topicId, title: space.name }
  if (space.kind === 'folder' && space.projectId) return { reference: { runtimeId, spaceId: space.spaceId }, kind: 'project', organizationId: space.projectId, title: space.name }
  return null
}
export function parseAgentTakeoverPage(value: unknown, input: AgentTakeoverQuery): AgentTakeoverPage {
  const p = rpcRecord(value, ['owner', 'direction', 'subject', 'records', 'nextCursor', 'coverage'], 'CONTROL_PROTOCOL_ERROR')
  const owner = rpcRecord(p.owner, ['runtimeId', 'ownerInstanceId']), source = rpcRecord(p.subject, ['runtimeId', 'agentSessionId']), coverage = rpcRecord(p.coverage, ['scope', 'history', 'audience'])
  const audience = input.direction === 'incoming' ? 'recipient' : 'source'
  const participantOnly = coverage.audience === audience
  if (owner.runtimeId !== input.expectedRuntimeId || p.direction !== input.direction || source.runtimeId !== input.subject.runtimeId || source.agentSessionId !== input.subject.agentSessionId ||
    (coverage.audience !== undefined && !participantOnly) ||
    coverage.scope !== 'selected-owner' || coverage.history !== 'recorded-takeovers' || !Array.isArray(p.records) || p.records.length > (input.limit ?? 50)) invalid('The Takeover page belongs to another original owner or source.', 'CONTROL_PROTOCOL_ERROR')
  let previous = ''
  const records = (p.records as unknown[]).map(value => {
    const row = rpcRecord(value, ['requestId', 'agent', 'takeover', 'phase', 'issue']), agent = rpcRecord(row.agent, ['hostId', 'runtimeId', 'agentSessionId', 'run'])
    const requestId = rpcString(row.requestId, 'Original Takeover operation'), takeover = parseTakeoverRelation(row.takeover, participantOnly)
    if (requestId <= previous || !['prepared', 'active', 'retired', 'unconfirmed'].includes(String(row.phase)) || row.issue !== null && typeof row.issue !== 'string' ||
      (input.direction === 'outgoing' ? takeover.source.runtimeId !== input.subject.runtimeId || takeover.source.agentSessionId !== input.subject.agentSessionId : agent.runtimeId !== input.subject.runtimeId || agent.agentSessionId !== input.subject.agentSessionId) || takeover.destination.owner.runtimeId !== input.expectedRuntimeId) invalid('The Takeover record changed its original source or order.', 'CONTROL_PROTOCOL_ERROR')
    previous = requestId
    return { requestId, agent: { hostId: rpcString(agent.hostId, 'Created Takeover Host'), runtimeId: agent.runtimeId === null ? null : rpcString(agent.runtimeId, 'Created Takeover Runtime'), agentSessionId: rpcString(agent.agentSessionId, 'Created Takeover Session'), run: agent.run === null ? null : run(agent.run) },
      takeover, phase: row.phase as AgentTakeoverRecord['phase'], issue: row.issue as string | null }
  })
  return { owner: { runtimeId: input.expectedRuntimeId, ownerInstanceId: rpcString(owner.ownerInstanceId, 'Original Takeover owner instance') }, direction: input.direction, subject: input.subject,
    records, nextCursor: p.nextCursor === null ? null : rpcString(p.nextCursor, 'Original Takeover cursor'), coverage: { scope: 'selected-owner', history: 'recorded-takeovers', ...(participantOnly ? { audience } : {}) } }
}

/** Verify the selected original organization against exact execution identity, never Host aliases or cwd. */
export function qualifyTakeoverOrganization(graph: Pick<import('./spatial-graph.js').AgentMuxSpatialGraph, 'spaces' | 'bindings' | 'tabs' | 'regions'>, reference: SpaceAuthorityRef,
  source: { runtimeId: string; agentSessionId: string | null }): AgentTakeoverOrganization | null {
  const zones = new Set(graph.bindings.filter(value => value.spaceId === reference.spaceId).map(value => value.zoneId))
  const tabs = new Set(graph.tabs.filter(value => value.zoneId && zones.has(value.zoneId)).map(value => value.tabId))
  if (!source.agentSessionId || !graph.regions.some(value => tabs.has(value.tabId) && value.kind === 'agent' && value.agentSessionId === source.agentSessionId &&
    (value.execution?.runtimeId === source.runtimeId || source.runtimeId === reference.runtimeId && value.execution?.hostId === 'local' && value.execution.runtimeId === undefined))) invalid('The selected source organization does not contain that exact original Agent.', 'AGENT_TAKEOVER_SOURCE_CHANGED')
  return takeoverOrganization(graph.spaces.find(value => value.spaceId === reference.spaceId), reference.runtimeId)
}
export const sameTakeoverOrganization = (a: AgentTakeoverOrganization | null, b: AgentTakeoverOrganization | null): boolean =>
  a === null || b === null ? a === b : a.reference.runtimeId === b.reference.runtimeId && a.reference.spaceId === b.reference.spaceId && a.kind === b.kind && a.organizationId === b.organizationId

/** A presentation container may share the original Zone with a Club. Every binding remains membership. */
export function takeoverDestinationOrganizations(graph: Pick<import('./spatial-graph.js').AgentMuxSpatialGraph, 'spaces' | 'bindings'>, address: Pick<AgentMuxSpaceAddress, 'spaceId' | 'zoneId'>, runtimeId: string): AgentTakeoverOrganization[] {
  const spaces = new Set(address.zoneId ? graph.bindings.filter(value => value.zoneId === address.zoneId).map(value => value.spaceId) : address.spaceId ? [address.spaceId] : [])
  return graph.spaces.filter(value => spaces.has(value.spaceId)).flatMap(value => { const organization = takeoverOrganization(value, runtimeId); return organization ? [organization] : [] })
}
export function takeoverDestinationOrganization(graph: Pick<import('./spatial-graph.js').AgentMuxSpatialGraph, 'spaces' | 'bindings'>, address: Pick<AgentMuxSpaceAddress, 'spaceId' | 'zoneId'>, runtimeId: string): AgentTakeoverOrganization | null {
  const organizations = takeoverDestinationOrganizations(graph, address, runtimeId)
  return organizations.length === 1 ? organizations[0]! : null
}
export function takeoverRequiresPromotion(graph: Pick<import('./spatial-graph.js').AgentMuxSpatialGraph, 'spaces' | 'bindings'>, address: Pick<AgentMuxSpaceAddress, 'spaceId' | 'zoneId'>, source: AgentTakeoverProvenance['source']): boolean {
  return source.organization?.kind !== 'mote' && graph.bindings.some(binding => binding.zoneId === address.zoneId && graph.spaces.some(space => space.spaceId === binding.spaceId && space.kind === 'mote'))
}

/** An existing recipient keeps its own creation, execution directory, parent and conversation. */
export type AgentTakeoverDelivery = {
  operationId: string
  source: AgentTakeoverSource
  recipient: { hostId: string; agentSessionId: string; expectedRun: AgentMuxRunRef; expectedRuntimeId?: string; inputEpoch?: string }
}

export type AgentTakeoverDeliveryResult = AgentTakeoverDelivery & {
  handoff: 'confirmed' | 'unconfirmed' | 'not-found'
  inputKey?: Extract<AgentPromptInputKey, { kind: 'prompt' }>
  inputStatus?: import('./agent-input-wait.js').AgentInputSubmissionReceipt['status']
  automationTransfer?: TakeoverAutomationReceipt
  sourceStop?: AgentMuxAgentStopReceipt
  issues: string[]
}

/** An input read can explain an existing delivery. It cannot confirm the handoff,
 * authorize source actions or establish completion of the transferred work. */
export function takeoverConversationProgress(result: AgentTakeoverDeliveryResult,
  input: import('./agent-input-wait.js').AgentInputSubmissionReceipt | null) {
  const key = result.inputKey
  if (!key || result.handoff !== 'confirmed' || !input || input.persistence !== 'confirmed' ||
      !sameAgentInputKey(input.key, key) || !sameAgentInputKey(input.ref.key, key) ||
      input.status !== result.inputStatus) return 'unconfirmed'
  if (input.nativeAdoption?.state === 'observed') return 'observed'
  const record = input.admission, claim = record?.admission
  if (input.status === 'admitted' && record?.agentSessionId === key.agentSessionId && record.run.runId === key.expectedRun.runId &&
      claim?.submissionId === key.submissionId && claim.transport === 'native' && claim.acknowledged &&
      claim.native.outcome === 'admitted' && claim.native.queuedSubmissionId && claim.native.plan.operation === 'queue-idle') {
    const native = record.nativeResult
    if (native && 'correlation' in native && native.correlation.kind === 'native-adoption' &&
        native.correlation.queuedSubmissionId === claim.native.queuedSubmissionId) return 'observed'
    return 'queued-for-idle'
  }
  return 'unconfirmed'
}

export function parseAgentTakeoverDelivery(value: unknown): AgentTakeoverDelivery {
  const p = rpcRecord(value, ['operationId', 'source', 'recipient'])
  const source = parseAgentTakeoverSource(p.source)
  const target = rpcRecord(p.recipient, ['hostId', 'agentSessionId', 'expectedRun', 'expectedRuntimeId', 'inputEpoch'])
  const operationId = safeId(rpcString(p.operationId, 'Takeover delivery operation'), 'Takeover delivery operation')
  const recipient = {
    hostId: rpcString(target.hostId, 'Recipient Host'),
    agentSessionId: rpcString(target.agentSessionId, 'Recipient Session'),
    expectedRun: run(target.expectedRun),
    ...optionalInputEpoch(target.inputEpoch),
    ...(target.expectedRuntimeId === undefined ? {} : { expectedRuntimeId: rpcString(target.expectedRuntimeId, 'Recipient Runtime') })
  }
  validateAgentPromptInputKey({
    kind: 'prompt',
    agentSessionId: recipient.agentSessionId,
    expectedRun: recipient.expectedRun,
    submissionId: operationId
  })
  if (
    (source.hostId === recipient.hostId && source.agentSessionId === recipient.agentSessionId) ||
    operationId === source.closeOperationId ||
    operationId === source.automationOperationId
  )
    invalid('Choose a different recipient and distinct delivery and source operations.')
  return { operationId, source, recipient }
}

export function parseAgentTakeoverDeliveryResult(value: unknown, expected: AgentTakeoverDelivery): AgentTakeoverDeliveryResult {
  const p = rpcRecord(
    value,
    ['operationId', 'source', 'recipient', 'handoff', 'inputKey', 'inputStatus', 'automationTransfer', 'sourceStop', 'issues'],
    'CONTROL_PROTOCOL_ERROR'
  )
  const original = parseAgentTakeoverDelivery({ operationId: p.operationId, source: p.source, recipient: p.recipient })
  const { source, recipient } = original
  if (
    JSON.stringify(original) !== JSON.stringify(parseAgentTakeoverDelivery(expected)) ||
    !Array.isArray(p.issues) ||
    (p.handoff !== 'confirmed' && p.handoff !== 'unconfirmed' && p.handoff !== 'not-found')
  )
    return invalid('The delivery receipt does not match the original handoff.', 'CONTROL_PROTOCOL_ERROR')
  const status = p.inputStatus
  if (!matchesTakeoverInputStatus(p.handoff, status))
    return invalid('This handoff has no matching original input status.', 'CONTROL_PROTOCOL_ERROR')
  const key = p.inputKey === undefined ? undefined : validateAgentPromptInputKey(p.inputKey)
  const transfer = p.automationTransfer === undefined ? undefined : parseTakeoverAutomationReceipt(p.automationTransfer)
  const stop = p.sourceStop === undefined ? undefined : parseAgentStopReceipt(p.sourceStop)
  if (
    (p.handoff === 'not-found' && (transfer || stop)) ||
    (p.handoff === 'not-found') !== (key === undefined) ||
    (key &&
      (key.kind !== 'prompt' ||
        key.submissionId !== original.operationId ||
        key.agentSessionId !== recipient.agentSessionId ||
        key.expectedRun.runId !== recipient.expectedRun.runId ||
        key.attemptId !== undefined)) ||
    (transfer &&
      (transfer.operationId !== source.automationOperationId ||
        transfer.sourceSessionId !== source.agentSessionId ||
        transfer.recipientSessionId !== recipient.agentSessionId)) ||
    (stop &&
      (stop.operationId !== source.closeOperationId ||
        stop.agentSessionId !== source.agentSessionId ||
        stop.expectedRun.runId !== source.expectedRun?.runId))
  )
    return invalid('A source action or recipient belongs to another Takeover.', 'CONTROL_PROTOCOL_ERROR')
  return {
    ...original,
    handoff: p.handoff,
    issues: p.issues.map(issue => rpcString(issue, 'Takeover issue')),
    ...(key ? { inputKey: key } : {}),
    ...(status === undefined ? {} : { inputStatus: status }),
    ...(transfer ? { automationTransfer: transfer } : {}),
    ...(stop ? { sourceStop: stop } : {})
  }
}
