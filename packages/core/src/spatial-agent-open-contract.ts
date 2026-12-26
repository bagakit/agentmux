import { parseAgentTakeoverProvenance } from './agent-takeover.js'
import { safeId } from './agent-identifiers.js'
import { deriveObjectId } from './object-id.js'
import { parseMoteMainRolloverDecision, type MoteMainRolloverDecision } from './mote/main-period.js'
import { optionalInputEpoch, validateAgentPromptInputKey } from './agent-prompt-condition.js'
import { parseAgentInputSubmit } from './agent-input-submit.js'
import type { AgentMuxAgentSession } from './types.js'
import type { AgentMuxSpaceAgentFact, AgentMuxSpaceAddress, AgentMuxSpaceControlRequest } from './space-control.js'
import type { AgentMuxSpatialGraph } from './spatial-graph.js'
import { parseMotePreferencesTarget, parseMoteDefaultConversation, parseMoteQuickBaseline, parseMotePreferencesSaveResult, sameMoteQuickDefaults, sameMotePreferencesTarget, moteExecutorPriority, effectiveMoteQuickSave, moteChangedMainRoleRevision, type MotePreferencesTarget, type MoteQuickBaseline, type MoteQuickPreferencesSaveParams, type MoteQuickPreferencesSaveResult } from './mote/preferences.js'
import { parseCoordinatorAgentReference, type CoordinatorAgentReference } from './agent-open-contract.js'
import { rpcRecord } from './rpc-data.js'
import { AgentMuxError } from './errors.js'
import type { FileReadResource } from './public-rpc-files.js'
import type { MoteDefaultConversation } from './mote/preferences.js'

/** Correlation on the original creation admission. It grants no Main role or input authority. */
export type MoteMainBaseline = Omit<MoteQuickBaseline, 'document'> & { documentRevision: string | null }
export const moteMainBaseline = (baseline: MoteQuickBaseline): MoteMainBaseline => ({ resource: baseline.resource, documentRevision: baseline.document?.revision ?? null, defaults: baseline.defaults })
export function parseMoteMainBaseline(value: unknown, target: MotePreferencesTarget, code: 'INVALID_CONTROL_REQUEST' | 'CONTROL_PROTOCOL_ERROR' | 'INVALID_CLI_ARGUMENT' = 'INVALID_CONTROL_REQUEST'): MoteMainBaseline {
  const p = rpcRecord(value, ['resource','documentRevision','defaults'], code)
  // Structural resource/default parsing does not record a File observation.
  const parsed = parseMoteQuickBaseline({ resource: p.resource, document: null, defaults: p.defaults }, target, code)
  if (p.documentRevision !== null && (typeof p.documentRevision !== 'string' || !p.documentRevision || /[\0\r\n]/u.test(p.documentRevision))) throw new AgentMuxError('The original MOTE revision is invalid.', code)
  return { resource: parsed.resource, defaults: parsed.defaults, documentRevision: p.documentRevision as string | null }
}
export function sameMoteMainBaseline(a: MoteMainBaseline, b: MoteMainBaseline): boolean {
  return a.documentRevision === b.documentRevision && sameMoteQuickDefaults(a.defaults, b.defaults) &&
    Object.keys(a.resource).length === Object.keys(b.resource).length && Object.entries(a.resource).every(([key,value]) => b.resource[key as keyof typeof b.resource] === value)
}
/** A read snapshot and a writer's source association prove different original facts. */
export type MoteMainBindingObservation = {kind:'preferences';source:MoteMainBaseline} |
  {kind:'source';operationId:string;file:{resource:FileReadResource;revision:string};reference:MoteDefaultConversation;roleRevision:string}
export type MoteMainBindingReceipt = { operationId: string; status: MoteQuickPreferencesSaveResult['status']; source: MoteMainBaseline | null; message: string | null }
export type MoteMainFollowUpInput = { requestId: string; step: 'source' | 'binding'; receipt?: MoteQuickPreferencesSaveResult; baselineChanged?: MoteMainBaseline }
export type MoteMainDeferredInput = Pick<import('./agent-input-submit.js').AgentInputSubmit,'operationId'|'prompt'|'sourceChannel'|'inputImages'|'focusTask'>
export type MoteMainCreationIntent = { target: MotePreferencesTarget; baseline: MoteMainBaseline;
  expectedRoleRevision: string | null; sourceOperationId: string; bindOperationId: string; deferredInput?: MoteMainDeferredInput; handover?: true; rollover?:MoteMainRolloverDecision }
export function parseMoteMainCreationIntent(value: unknown, code: 'INVALID_CONTROL_REQUEST' | 'CONTROL_PROTOCOL_ERROR' | 'INVALID_CLI_ARGUMENT' = 'INVALID_CONTROL_REQUEST',
  mode?: 'takeover'): MoteMainCreationIntent {
  const p = rpcRecord(value, ['target','baseline','expectedRoleRevision','sourceOperationId','bindOperationId','deferredInput','handover','rollover'], code)
  const target = parseMotePreferencesTarget(p.target, code), baseline = parseMoteMainBaseline(p.baseline, target, code)
  for (const key of ['sourceOperationId','bindOperationId','expectedRoleRevision']) {
    if (key === 'expectedRoleRevision' && p[key] === null) continue
    if (typeof p[key] !== 'string' || !(p[key] as string).trim() || /[\0\r\n]/u.test(p[key] as string)) throw new AgentMuxError('The original Main creation references are invalid.', code)
  }
  if (baseline.defaults.conversation && !p.expectedRoleRevision || !mode && !baseline.defaults.executorId || p.sourceOperationId === p.bindOperationId)
    throw new AgentMuxError('Main creation requires the original role generation and distinct operations.', code)
  if (mode === 'takeover' && (target.expectedResource.hostId !== 'local' || baseline.defaults.conversation ||
    p.deferredInput !== undefined || p.handover !== undefined || p.rollover !== undefined))
    throw new AgentMuxError('Takeover can initialize only an unbound Main at its original local Mote home.', code)
  let deferredInput: MoteMainDeferredInput | undefined
  if (p.deferredInput !== undefined) {
    const d=rpcRecord(p.deferredInput,['operationId','prompt','sourceChannel','inputImages','focusTask'],code)
    const parsed=parseAgentInputSubmit({...d,agentSessionId:'deferred-main',expectedRun:{runId:'deferred-main'},afterSubmissionId:null})
    safeId(parsed.operationId,'Agent prompt operation id')
    deferredInput={operationId:parsed.operationId,prompt:parsed.prompt,...(parsed.sourceChannel ? {sourceChannel:parsed.sourceChannel} : {}),...(parsed.inputImages ? {inputImages:parsed.inputImages} : {}),...(parsed.focusTask ? {focusTask:parsed.focusTask} : {})}
    if ([p.sourceOperationId,p.bindOperationId].includes(deferredInput.operationId)) throw new AgentMuxError('The deferred input keeps a distinct original operation.',code)
  }
  if(p.handover !== undefined && (p.handover !== true || !baseline.defaults.conversation)) throw new AgentMuxError('Main handover requires the original predecessor role.',code)
  const rollover=p.rollover===undefined?undefined:parseMoteMainRolloverDecision(p.rollover,code)
  if(rollover&&(!sameMotePreferencesTarget(rollover.target,target)||rollover.expectedRoleRevision!==p.expectedRoleRevision||!deferredInput||deferredInput.operationId!==rollover.queryOperationId))throw new AgentMuxError('The rollover belongs to another original Query or Mote.',code)
  if(rollover?.policy.kind==='executor-change'&&!moteExecutorPriority(baseline.defaults).includes(rollover.policy.executorId))throw new AgentMuxError('The Executor change belongs to another saved choice. Keep its original Query.',code)
  return { ...(rollover?{rollover}:{}), ...(deferredInput ? {deferredInput} : {}), ...(p.handover ? {handover:true as const} : {}), target, baseline, expectedRoleRevision: p.expectedRoleRevision as string | null,
    sourceOperationId: p.sourceOperationId as string, bindOperationId: p.bindOperationId as string }
}

export const AGENTMUX_SPATIAL_AGENT_OPEN_RESOURCE = 'core:agent-open'
export type AgentMuxSpatialAgentOpenRequest = Extract<AgentMuxSpaceControlRequest, { operation: 'agent.open' }>
export function isLocalSpatialDerivation(request: AgentMuxSpatialAgentOpenRequest, graph?: Pick<AgentMuxSpatialGraph, 'zones' | 'tabs' | 'regions'> | null): boolean {
  if (request.content.kind !== 'fork-agent' && !(request.content.kind === 'new-agent' && request.content.derivedFrom)) return false
  if (request.content.kind === 'fork-agent' && request.content.sourceRegion) {
    const source = request.content.sourceRegion
    const region = graph?.regions.find(reference => reference.tabId === source.tabId && reference.regionId === source.regionId)
    if (region?.execution?.hostId && region.execution.hostId !== 'local') return false
  }
  const target = request.destination
  const tabId = target.tabId ?? graph?.regions.find(region => region.regionId === target.regionId)?.tabId
  const zoneId = target.zoneId ?? graph?.tabs.find(tab => tab.tabId === tabId)?.zoneId
  return !graph?.zones.some(zone => zone.zoneId === zoneId && zone.hostId && zone.hostId !== 'local')
}
/** A background local creation has no native focus, resource creation or cross-Workspace launch effect.
 * Only a confirmed foreign Zone retains its Desktop owner; an observation gap never changes owner. */
export function isBackgroundLocalAgentOpen(request: { operation: string; content?: unknown; destination?: unknown; focus?: unknown }, graph?: Pick<AgentMuxSpatialGraph, 'zones'> | null): request is
  Omit<AgentMuxSpatialAgentOpenRequest, 'content'> & { content: Extract<AgentMuxSpatialAgentOpenRequest['content'], { kind: 'new-agent' }> } {
  if (request.operation !== 'agent.open' || request.focus !== false || !request.content || typeof request.content !== 'object' ||
      !request.destination || typeof request.destination !== 'object') return false
  const content = request.content as Record<string, unknown>, destination = request.destination as Record<string, unknown>
  return !graph?.zones.some(zone => zone.zoneId === destination.zoneId && zone.hostId && zone.hostId !== 'local') &&
    content.kind === 'new-agent' && content.agentTarget === undefined && content.executionWorkspaceId === undefined && content.toolWorkspaceId === undefined && content.nativeResumeSource === undefined &&
    typeof destination.spaceId === 'string' && typeof destination.zoneId === 'string' && destination.newZone === undefined && destination.split === undefined &&
    destination.displayWorkspaceId === undefined && destination.groupId === undefined &&
    (destination.newTab === true && destination.tabId === undefined && destination.regionId === undefined ||
      destination.newTab === undefined && typeof destination.tabId === 'string' && typeof destination.regionId === 'string')
}
/** An explicit target stays at the Space's headless owner, never a focused Desktop.
 * Target identity is validated again by its original execution owner before admission. */
export function isHeadlessSpatialAgentOpen(request: { operation: string; content?: unknown; destination?: unknown; focus?: unknown }, graph?: Pick<AgentMuxSpatialGraph, 'zones'> | null): request is
  Omit<AgentMuxSpatialAgentOpenRequest, 'content'> & { content: Extract<AgentMuxSpatialAgentOpenRequest['content'], { kind: 'new-agent' }> } {
  if (isBackgroundLocalAgentOpen(request, graph)) return true
  if (!request.content || typeof request.content !== 'object' || !('agentTarget' in request.content)) return false
  // The original local predicate owns destination eligibility; only the explicit
  // execution choice differs. This does not claim that a foreign resource is local.
  const { agentTarget, ...content } = request.content as Record<string, unknown>
  return !!agentTarget && isBackgroundLocalAgentOpen({ ...request, content }, graph)
}
/** Spatial intent only. Creation, input and Run facts remain with the original Core Session. */
export type AgentMuxSpatialAgentOpenRecord = {
  /** Last Source checkpoint. Neither value authorizes dispatch or proves a Core Start. */
  localDispatch?: 'placed' | 'claimed'
  forkSource?: import('./agent-fork.js').AgentMuxAgentForkSource
  derivation?: import('./agent-child-relation.js').AgentMuxAgentDerivation
  takeover?: import('./agent-takeover.js').AgentTakeoverProvenance
  takeoverRequestDigest?: string
  /** Dispatch qualification only. The original Stop owner keeps the Run and its receipt. */
  takeoverSourceStopStarted?: true
  /** Private frozen invocation. Public relation reads expose only the qualified facts. */
  takeoverSourceAgentMuxNote?: string
  takeoverOptionalContext?: readonly import('./agent-outbound-message.js').AgentMuxOptionalContext[]
  takeoverContent?: Extract<AgentMuxSpatialAgentOpenRequest['content'], {kind:'new-agent'}>
  requestId: string; digest: string; agentSessionId: string; executorId: string; address: AgentMuxSpaceAddress
  execution: { inputEpoch?: string; hostId: string; workspacePath: string; workspaceId: string | null; runtimeId?: string; executorRevision?: string; adoptedRoute?: import('./host-route.js').AdoptedHostRoute }
  /** Source-owned resource/placement; an execution home is never its substitute. */
  placement?: { runtimeId: string; hostId: string; workspacePath: string; workspaceId: string }
  executionBinding?: import('./agent-execution-contract.js').AgentExecutionReference
  moteMain?: MoteMainCreationIntent
  /** Dispatch markers only. Actual outcomes are read from the original source and Files owners. */
  moteMainFollowUps?: { sourceStarted?: true; bindStarted?: true; bindingReceipt?: MoteMainBindingReceipt; refusedBeforeBinding?: MoteMainBaseline; bindingObserved?: MoteMainBindingObservation; deferredInputObserved?:'admitted'|'terminal-confirmed'|'not-applied'; deferredInputKey?: Extract<import('./agent-prompt-condition.js').AgentPromptInputKey,{kind:'prompt'}>; handoverInputKey?: Extract<import('./agent-prompt-condition.js').AgentPromptInputKey,{kind:'prompt'}> }
}
/** B's immutable membership association L. A retains its original Coordinator C. */
export type AgentMuxSpatialAgentAssociationRecord = {
  kind: 'association'; requestId: string; digest: string; address: AgentMuxSpaceAddress
  reference: CoordinatorAgentReference
  placement: { runtimeId: string; hostId: string; workspaceId: string; workspacePath: string }
}
export type AgentMuxSpatialAgentAssociationRequest = Omit<AgentMuxSpatialAgentOpenRequest, 'content'> & {
  content: Extract<AgentMuxSpatialAgentOpenRequest['content'], { kind: 'agent-session'; reference: CoordinatorAgentReference }>
}
export function isSpatialAgentAssociation(request: { operation: string; content?: unknown }): request is AgentMuxSpatialAgentAssociationRequest {
  return request.operation === 'agent.open' && !!request.content && typeof request.content === 'object' &&
    'kind' in request.content && request.content.kind === 'agent-session' && 'reference' in request.content
}
/** Original creation reference, never current-role authority. */
export function moteMainCreatedReference(record: AgentMuxSpatialAgentOpenRecord) {
  const { displayWorkspaceId, groupId, tabId, regionId } = record.address
  return { hostId: record.execution.hostId, sessionId: record.agentSessionId, displayWorkspaceId, groupId, tabId, regionId }
}
export function moteMainBindingDefaults(record: AgentMuxSpatialAgentOpenRecord) {
  const intent = record.moteMain!
  return { ...intent.baseline.defaults,
    executorId: intent.baseline.defaults.executorId ?? record.executorId,
    conversation: moteMainCreatedReference(record), conversationRevision: moteChangedMainRoleRevision(intent.target.spaceId, intent.bindOperationId, intent.baseline.documentRevision) }
}
/** Original CAS, using full bytes only from a fresh read of that same original revision. */
export function moteMainBindingInput(record: AgentMuxSpatialAgentOpenRecord, baseline: MoteQuickBaseline): MoteQuickPreferencesSaveParams {
  const intent = record.moteMain
  if (!intent || !sameMoteMainBaseline(intent.baseline, moteMainBaseline(baseline))) throw new AgentMuxError('The original MOTE baseline changed before binding. The created Agent is retained.', 'MOTE_MAIN_BASELINE_CHANGED')
  const { displayWorkspaceId, groupId, tabId, regionId } = record.address
  return { kind: 'quick', target: intent.target, operationId: intent.bindOperationId, baseline,
    values: moteMainBindingDefaults(record), destination: { kind: 'occurrence', displayWorkspaceId, groupId, tabId, regionId } }
}
export function retainedMoteMainBindingReceipt(record: AgentMuxSpatialAgentOpenRecord, raw: MoteQuickPreferencesSaveResult): MoteMainBindingReceipt {
  const result = parseMotePreferencesSaveResult(raw)
  if (result.kind !== 'quick' || result.operationId !== record.moteMain!.bindOperationId || !sameMotePreferencesTarget(result.target,record.moteMain!.target))
    throw new AgentMuxError('Another original Main binding receipt was returned.', 'CONTROL_PROTOCOL_ERROR')
  const retained = { operationId: result.operationId, status: result.status, source: result.source ? moteMainBaseline(result.source) : null, message: result.message }
  validateMoteMainBindingReceipt(record, retained)
  return retained
}
export function validateMoteMainBindingReceipt(record: AgentMuxSpatialAgentOpenRecord, value: MoteMainBindingReceipt) {
  const p = rpcRecord(value, ['operationId','status','source','message'], 'CONTROL_PROTOCOL_ERROR')
  const source = p.source === null ? null : parseMoteMainBaseline(p.source, record.moteMain!.target, 'CONTROL_PROTOCOL_ERROR')
  if (p.operationId !== record.moteMain!.bindOperationId || !['saved','unchanged','refused-before-write','unconfirmed'].includes(String(p.status)) ||
    p.message !== null && typeof p.message !== 'string' ||
    (p.status === 'saved' || p.status === 'unchanged' ? !source?.documentRevision || !sameMoteQuickDefaults(source.defaults, moteMainBindingDefaults(record)) : source !== null || !p.message))
    throw new AgentMuxError('The original Main binding receipt references are invalid.', 'CONTROL_PROTOCOL_ERROR')
}
/** Original unfinished first creation, independent of unrelated MOTE edits or client-local pointers. */
export function pendingMoteMainCreation(graph: AgentMuxSpatialGraph, target: MotePreferencesTarget, expectedRoleRevision?:string|null): AgentMuxSpatialAgentOpenRecord | null {
  const matches = Object.keys(spatialAgentOpenDocument(graph).requests).flatMap(id => {
    const record = spatialAgentOpenRecord(graph, id)
    if (!record) return []
    const intent = record.moteMain, receipt = record.moteMainFollowUps?.bindingReceipt
    if (!intent || expectedRoleRevision!==undefined&&intent.expectedRoleRevision!==expectedRoleRevision || record.moteMainFollowUps?.refusedBeforeBinding || receipt && receipt.status !== 'unconfirmed' || record.moteMainFollowUps?.bindingObserved) return []
    const original = intent.target
    return original.spaceId === target.spaceId && original.zoneId === target.zoneId &&
      original.expectedResource.hostId === target.expectedResource.hostId && original.expectedResource.workspaceId === target.expectedResource.workspaceId &&
      original.expectedResource.workspacePath === target.expectedResource.workspacePath ? [record] : []
  })
  if (matches.length > 1) throw new AgentMuxError('Several original Main creations remain unconfirmed. Keep every Agent and inspect their original requests.', 'MOTE_MAIN_CREATION_CONFLICT')
  return matches[0] ?? null
}

export function spatialAgentFact(session: Pick<AgentMuxAgentSession, 'agentSessionId' | 'run' | 'providerId' | 'executorId' | 'workspacePath' | 'creation' | 'forkedFrom' | 'toolExecution'>, hostId: string, executionRuntimeId?: string): AgentMuxSpaceAgentFact {
  const parent = agentCreationParent(session, executionRuntimeId)
  return { ...(parent ? { parent } : {}), ...(session.creation?.takeover ? { takeover: session.creation.takeover } : {}), agentSessionId: session.agentSessionId, runId: session.run.runId, providerId: session.providerId,
    executorId: session.executorId, hostId, cwd: session.workspacePath,
    createOperationId: session.creation?.createOperationId ?? null, initialPrompt: session.creation?.initialPrompt ?? 'unknown',
    ...(session.creation?.executorRevision ? { executorRevision: session.creation.executorRevision } : {}),
    ...(session.creation?.initialMessageOrigin ? { initialMessageOrigin: session.creation.initialMessageOrigin } : {}),
    ...(session.creation?.createdBy ? { createdBy: session.creation.createdBy } : {}),
    ...(session.creation?.createdRun ? { createdRun: session.creation.createdRun } : {}),
    ...(session.creation?.initialMessageId ? { initialMessageId: session.creation.initialMessageId } : {}),
    ...(session.creation?.agentMuxContext ? { agentMuxContext: session.creation.agentMuxContext } : {}),
    ...(session.creation?.persistence ? { creationPersistence: session.creation.persistence } : {}),
    ...(session.creation?.failure ? { creationFailure: session.creation.failure } : {}),
    ...(session.toolExecution ? { toolExecution: structuredClone(session.toolExecution) } : {}),
    ...(session.forkedFrom ? { forkedFrom: session.forkedFrom } : {}) }
}

type Document = { schema: 'agentmux.spatial-agent-open.v1'; requests: Record<string, AgentMuxSpatialAgentOpenRecord | AgentMuxSpatialAgentAssociationRecord> }
export function spatialAgentOpenDocument(graph: AgentMuxSpatialGraph): Document {
  const stored = graph.resources[AGENTMUX_SPATIAL_AGENT_OPEN_RESOURCE]
  if (stored === undefined) return { schema: 'agentmux.spatial-agent-open.v1', requests: {} }
  if (!stored || typeof stored !== 'object' || Array.isArray(stored) || stored.schema !== 'agentmux.spatial-agent-open.v1' ||
      !stored.requests || typeof stored.requests !== 'object' || Array.isArray(stored.requests)) throw new AgentMuxError(
    'The original spatial creation associations are unreadable. Keep their graph and inspect the original operation.', 'SPATIAL_CREATION_UNCONFIRMED')
  return stored as unknown as Document
}
export function spatialAgentAssociationRecord(graph: AgentMuxSpatialGraph, requestId: string): AgentMuxSpatialAgentAssociationRecord | null {
  const requests = spatialAgentOpenDocument(graph).requests
  const raw = Object.hasOwn(requests, requestId) ? requests[requestId] : undefined
  if (!raw || !('kind' in raw) || raw.kind !== 'association') return null
  const fail = () => { throw new AgentMuxError('The original Source association is unreadable. Keep L and the original Coordinator reference.', 'SPATIAL_ASSOCIATION_UNCONFIRMED') }
  try {
    const p = rpcRecord(raw, ['kind','requestId','digest','address','reference','placement']), address = rpcRecord(p.address, ['spaceId','zoneId','workspaceId','displayWorkspaceId','groupId','tabId','regionId']), placement = rpcRecord(p.placement, ['runtimeId','hostId','workspaceId','workspacePath'])
    if (p.requestId !== requestId || typeof p.digest !== 'string' || !p.digest || Object.values(address).length !== 7 ||
        Object.values(address).some(value => typeof value !== 'string' || !value || /[\0\r\n]/u.test(value)) ||
        Object.values(placement).length !== 4 || Object.values(placement).some(value => typeof value !== 'string' || !value || /[\0\r\n]/u.test(value)) || placement.workspaceId !== address.workspaceId) fail()
    parseCoordinatorAgentReference(p.reference)
  } catch { fail() }
  return structuredClone(raw)
}
function originalSpatialAgentOpen(graph: AgentMuxSpatialGraph, requestId: string): AgentMuxSpatialAgentOpenRecord | null {
  const requests = spatialAgentOpenDocument(graph).requests
  const original = Object.hasOwn(requests, requestId) ? requests[requestId] : undefined
  if (!original) return null
  if ('kind' in original) { if (original.kind === 'association') { spatialAgentAssociationRecord(graph, requestId); return null } throw new AgentMuxError('The original admission kind is unconfirmed.', 'SPATIAL_CREATION_UNCONFIRMED') }
  if (original.requestId !== requestId || typeof original.digest !== 'string' || typeof original.agentSessionId !== 'string' ||
      !original.address || !original.execution || typeof original.execution.hostId !== 'string' || typeof original.execution.workspacePath !== 'string') throw new AgentMuxError(
    'The exact spatial creation association is unconfirmed. Keep its Session and original request.', 'SPATIAL_CREATION_UNCONFIRMED')
  optionalInputEpoch(original.execution.inputEpoch)
  if (original.forkSource) parseAgentForkSource(original.forkSource)
  if (original.derivation) parseAgentDerivation(original.derivation)
  if (original.placement && (typeof original.placement.runtimeId !== 'string' || !original.placement.runtimeId || typeof original.placement.hostId !== 'string' || !original.placement.hostId ||
      typeof original.placement.workspaceId !== 'string' || !original.placement.workspaceId || typeof original.placement.workspacePath !== 'string' ||
      !original.placement.workspacePath || !original.execution.runtimeId || !original.execution.executorRevision) ||
      original.executionBinding && (original.executionBinding.agentSessionId !== original.agentSessionId ||
        original.executionBinding.createOperationId !== original.requestId || !original.executionBinding.bindingId)) throw new AgentMuxError(
    'The original split execution reference is unconfirmed. Keep its Session, placement and operation.', 'SPATIAL_CREATION_UNCONFIRMED')
  if (original.takeover) { parseAgentTakeoverProvenance(original.takeover); if (original.takeoverSourceAgentMuxNote !== undefined && typeof original.takeoverSourceAgentMuxNote !== 'string' || !original.takeoverContent || original.takeoverContent.kind !== 'new-agent' || original.takeoverContent.executorId !== original.executorId) throw new AgentMuxError('The original frozen Takeover invocation is unconfirmed.', 'SPATIAL_CREATION_UNCONFIRMED'); if (typeof original.takeoverRequestDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(original.takeoverRequestDigest)) throw new AgentMuxError('The original Takeover request digest is unconfirmed.', 'SPATIAL_CREATION_UNCONFIRMED') }
  if (original.takeoverOptionalContext !== undefined) {
    if (!original.takeover || typeof original.takeoverSourceAgentMuxNote !== 'string' || !Array.isArray(original.takeoverOptionalContext)) throw new AgentMuxError('The original frozen Takeover context is unconfirmed.', 'SPATIAL_CREATION_UNCONFIRMED')
    for (const source of original.takeoverOptionalContext) {
      const context = rpcRecord(source, ['text', 'compactText', 'omittedText'], 'SPATIAL_CREATION_UNCONFIRMED')
      if (typeof context.text !== 'string' || typeof context.omittedText !== 'string' ||
        (context.compactText !== undefined && typeof context.compactText !== 'string')) throw new AgentMuxError('The original frozen Takeover context is unconfirmed.', 'SPATIAL_CREATION_UNCONFIRMED')
    }
  }
  validateMoteMainFollowUps(original, original.takeover ? 'takeover' : undefined)
  return original
}
export function spatialAgentOpenRecord(graph: AgentMuxSpatialGraph, requestId: string): AgentMuxSpatialAgentOpenRecord | null {
  const original = originalSpatialAgentOpen(graph, requestId)
  return original && structuredClone(original)
}

/** A split-execution Takeover keeps its provenance on the Source. Join only a confirmed child from its original execution Runtime. */
export function agentCreationParentAtSource(graph: AgentMuxSpatialGraph, executionRuntimeId: string,
  child: Pick<AgentMuxAgentSession, 'agentSessionId' | 'creation' | 'forkedFrom' | 'executorId' | 'workspacePath' | 'toolExecution'>) {
  if (!child.creation || child.creation.persistence === 'unconfirmed') return null
  const original = originalSpatialAgentOpen(graph, child.creation.createOperationId)
  if (!original?.takeover || !original.executionBinding || original.execution.runtimeId !== executionRuntimeId ||
    child.toolExecution?.bindingId !== original.executionBinding.bindingId || original.agentSessionId !== child.agentSessionId || original.executorId !== child.executorId ||
    original.execution.workspacePath !== child.workspacePath || original.execution.executorRevision !== child.creation.executorRevision) return null
  return agentCreationParent({ ...child, creation: { ...child.creation, takeover: original.takeover } }, executionRuntimeId)
}

/** One revision's Main setup records. Ordinary admissions retain only their occupied ID.
 * An unreadable row affects that key alone; an unreadable document cannot prove any absence. */
export function indexMoteMainAdmissions(graph: AgentMuxSpatialGraph) {
  type Selection = { record: AgentMuxSpatialAgentOpenRecord | null; occupied: boolean }
  let requests: Document['requests']
  try { requests = spatialAgentOpenDocument(graph).requests }
  catch (cause) { return (_id: string): Selection => { throw cause } }
  const rows = new Map<string, AgentMuxSpatialAgentOpenRecord | true>(), errors = new Map<string, unknown>()
  for (const id of Object.keys(requests)) {
    try {
      if (!requests[id]) throw new AgentMuxError('The original spatial admission is unreadable. Keep its request.', 'SPATIAL_CREATION_UNCONFIRMED')
      const record = originalSpatialAgentOpen(graph, id)
      // A validated Source association also occupies its original request ID.
      rows.set(id, record?.moteMain ? record : true)
    } catch (cause) { errors.set(id, cause) }
  }
  return (id: string): Selection => {
    if (errors.has(id)) throw errors.get(id)
    const row = rows.get(id)
    return { record: row && row !== true ? structuredClone(row) : null, occupied: row !== undefined }
  }
}

/** Both the durable record and its public Main receipt validate the same follow-ups. */
export function validateMoteMainFollowUps(original: AgentMuxSpatialAgentOpenRecord, mode?: 'takeover'): void {
  if (original.moteMain) parseMoteMainCreationIntent(original.moteMain, 'CONTROL_PROTOCOL_ERROR', mode)
  if (original.moteMainFollowUps && Object.entries(original.moteMainFollowUps).some(([key,value]) => !['sourceStarted','bindStarted','bindingReceipt','refusedBeforeBinding','bindingObserved','deferredInputKey','handoverInputKey','deferredInputObserved'].includes(key) || !['bindingReceipt','refusedBeforeBinding','bindingObserved','deferredInputKey','handoverInputKey','deferredInputObserved'].includes(key) && value !== true))
    throw new AgentMuxError('The original Main follow-up admission is unreadable.', 'SPATIAL_CREATION_UNCONFIRMED')
  if(original.moteMainFollowUps?.deferredInputObserved&&!original.moteMainFollowUps.deferredInputKey)throw new AgentMuxError('An input observation needs its exact original input key.','SPATIAL_CREATION_UNCONFIRMED')
  if(original.moteMainFollowUps?.deferredInputObserved&&!['admitted','terminal-confirmed','not-applied'].includes(original.moteMainFollowUps.deferredInputObserved))throw new AgentMuxError('The original Main input observation is invalid.','SPATIAL_CREATION_UNCONFIRMED')
  for (const field of ['deferredInputKey','handoverInputKey'] as const) {
    const value=original.moteMainFollowUps?.[field]
    if(value) {const key=validateAgentPromptInputKey(value);if(key.kind!=='prompt'||key.agentSessionId!==original.agentSessionId||key.submissionId!==(field==='deferredInputKey'?original.moteMain?.deferredInput?.operationId:moteMainHandoverInputId(original.requestId)))throw new AgentMuxError('The original Main input key belongs to another admission.','SPATIAL_CREATION_UNCONFIRMED')}
  }
  if (original.moteMainFollowUps?.bindingReceipt) validateMoteMainBindingReceipt(original, original.moteMainFollowUps.bindingReceipt)
  if (original.moteMainFollowUps?.bindingObserved) validateMoteMainBindingObservation(original, original.moteMainFollowUps.bindingObserved)
  if (original.moteMainFollowUps?.refusedBeforeBinding) {
    const observed = parseMoteMainBaseline(original.moteMainFollowUps.refusedBeforeBinding, original.moteMain!.target, 'CONTROL_PROTOCOL_ERROR')
    if (original.moteMainFollowUps.bindStarted || sameMoteMainBaseline(observed, original.moteMain!.baseline)) throw new AgentMuxError('The original pre-submission refusal is invalid.', 'CONTROL_PROTOCOL_ERROR')
  }
}

/** Actual writer input must still match every original target, baseline, role and occurrence. */
export function matchesMoteMainBindingInput(record: AgentMuxSpatialAgentOpenRecord, input: MoteQuickPreferencesSaveParams): boolean {
  if (!record.moteMain || input.operationId !== record.moteMain.bindOperationId || !sameMotePreferencesTarget(input.target,record.moteMain.target) ||
    !sameMoteMainBaseline(moteMainBaseline(input.baseline), record.moteMain.baseline) || !sameMoteQuickDefaults(effectiveMoteQuickSave(input),moteMainBindingDefaults(record))) return false
  const ref = moteMainCreatedReference(record), destination = input.destination
  return destination?.kind === 'occurrence' && destination.displayWorkspaceId === ref.displayWorkspaceId && destination.groupId === ref.groupId && destination.tabId === ref.tabId && destination.regionId === ref.regionId
}
export function validateMoteMainBindingObservation(record: AgentMuxSpatialAgentOpenRecord, value: MoteMainBindingObservation): void {
  const code = 'CONTROL_PROTOCOL_ERROR', raw = rpcRecord(value,undefined,code), expected = moteMainBindingDefaults(record)
  if (raw.kind === 'preferences') {
    rpcRecord(raw,['kind','source'],code)
    const source = parseMoteMainBaseline(raw.source,record.moteMain!.target,code)
    if (source.documentRevision && sameMoteQuickDefaults(source.defaults,expected)) return
  } else if (raw.kind === 'source') {
    rpcRecord(raw,['kind','operationId','file','reference','roleRevision'],code)
    const file = rpcRecord(raw.file,['resource','revision'],code)
    const source = parseMoteMainBaseline({resource:file.resource,documentRevision:file.revision,defaults:expected},record.moteMain!.target,code)
    const reference = parseMoteDefaultConversation(raw.reference,code)
    if (source.documentRevision && raw.operationId === record.moteMain!.bindOperationId && raw.roleRevision === expected.conversationRevision &&
      sameMoteQuickDefaults({conversation:reference},{conversation:expected.conversation})) return
  }
  throw new AgentMuxError('The observed Main writer role belongs to another original operation.', code)
}

/** Original started first Query, including a bound role whose input is not yet inspected. */
export function retainedMoteMainStarts(graph: AgentMuxSpatialGraph, target: MotePreferencesTarget): AgentMuxSpatialAgentOpenRecord[] {
  const matches=Object.keys(spatialAgentOpenDocument(graph).requests).flatMap(id=>{const record=spatialAgentOpenRecord(graph,id);return record?[record]:[]}).filter(record=>record.moteMain?.deferredInput&&sameMotePreferencesTarget(record.moteMain.target,target))
  return matches
}

/** Related original starts still awaiting an accepted input observation; never choose by array position. */
export function pendingMoteMainStarts(graph:AgentMuxSpatialGraph,target:MotePreferencesTarget):AgentMuxSpatialAgentOpenRecord[] {
 return retainedMoteMainStarts(graph,target).filter(record=>!record.moteMainFollowUps?.deferredInputObserved&&!record.moteMainFollowUps?.refusedBeforeBinding&&record.moteMainFollowUps?.bindingReceipt?.status!=='refused-before-write')
}

export function moteMainHandoverInputId(requestId:string):string {return 'mote-main-handover-'+deriveObjectId('mote-main-handover',requestId)}
import { agentCreationParent, parseAgentDerivation } from './agent-child-relation.js'
import { parseAgentForkSource } from './agent-fork.js'
