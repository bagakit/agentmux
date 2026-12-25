import { isBrowserProfileStorageOperation } from './browser-profile-storage.js'
import { assertSpaceTitlePreview } from './space-title-preview.js'
import { demandAgentReferenceKey } from '@agentmux/demand/relations'
import { continuousProgressRequestDigest } from './continuous-progress-scheduler.js'
import { currentGoalConfirmationNotice } from '@agentmux/demand/goal-patrol'
import { isBrowserProfileCookieFileOperation } from './browser-profile-cookie-files.js'
import { isBrowserProfileBookmarkOperation } from './browser-profile-bookmarks.js'
import { isBrowserProfileExtensionOperation } from './browser-profile-extensions.js'
import { mintObjectId } from './object-id.js'
import { goalLinkMatchesAddress, parseGoalLink } from './sharing.js'
import { parseRendererAllocationsResult } from './renderer-allocations.js'
import { parseRendererSceneCaptureResult, parseRendererSceneInspection } from './renderer-performance-scene.js'
import { parseRendererV8ProfileResult } from './renderer-v8-profile.js'
import { parseRendererCacheResult } from './renderer-cache.js'
import { parseRendererMemoryResult } from './renderer-memory.js'
import { parseRendererWorkerMemoryResult } from './renderer-worker-memory.js'
import { parseRendererHeapSnapshotResult, parseRendererHeapSnapshotInspection } from './renderer-heap-snapshot.js'
import { parseRendererAnimationsResult } from './renderer-animations.js'
import { parseRendererTraceResult } from './renderer-trace.js'
import { isDeepStrictEqual } from 'node:util'
import { parseGitOpenResult } from './public-rpc-git.js'
import { AGENTMUX_CONTROL_SCHEMA_VERSION, type AgentMuxControlRequest, type AgentMuxDemand,
  type AgentMuxControlResult, type AgentMuxControlCaller } from './control.js'
import { parseAgentMuxControlRequest, parseAgentMuxControlReceipt } from './control-codec.js'
import { AgentMuxError } from './errors.js'
import { isToolkitRequest, assertToolkitResultTarget, type ToolkitResult } from './toolkit.js'
import { resolveAgentSessionId } from './agent-session-id.js'
import { isBrowserTaskControlOperation, parseBrowserTaskControlPayload, parseBrowserTaskControlResult, assertBrowserTaskControlTarget } from './browser-task-control.js'
import { isBrowserProfileControlOperation, assertBrowserProfileControlTarget, type BrowserProfileControlPayload, type BrowserProfileControlResult } from './browser-profile-control.js'
import { AGENTMUX_RPC_CONTROL_METHODS, type AgentMuxRpcMethod } from './public-rpc.js'

import { parseMotePreferencesReadResult, parseMotePreferencesSaveResult } from './mote/preferences.js'
import { parseClientNotificationsObservation } from './client-notifications.js'
import { rpcRecord, rpcString, rpcCount } from './rpc-data.js'
export { rpcRecord, rpcString, rpcCount } from './rpc-data.js'

const SETTINGS_RESOURCE_METHOD = /^settings\.(executors|prompts|themes|derived-actions)\.(ls|inspect|create|update|delete)$/u

export function rpcText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || Buffer.byteLength(value) > 16 * 1024 * 1024) {
    throw new AgentMuxError(`${label} is invalid.`, 'INVALID_CONTROL_REQUEST')
  }
  return value
}
/** Adapt public named params into the original owner DTO, never an old wire. */
export function rpcControlRequest(method: keyof typeof AGENTMUX_RPC_CONTROL_METHODS,
  value: unknown, caller?: AgentMuxControlCaller): AgentMuxControlRequest {
  const source = rpcRecord(value, method === 'system.metrics.storage.inspect' ? ['refresh'] : undefined)
  if (['schemaVersion', 'requestId', 'operation', 'caller', 'resource'].some(key => Object.hasOwn(source, key))) {
    throw new AgentMuxError('RPC business parameters cannot contain an internal Control envelope.', 'INVALID_CONTROL_REQUEST')
  }
  const operation = AGENTMUX_RPC_CONTROL_METHODS[method]
  if (method === 'goal.discuss' && source.verificationTarget !== undefined && typeof source.operationId !== 'string')
    throw new AgentMuxError('Selecting a verifier requires the original operationId.', 'INVALID_CONTROL_REQUEST')
  if ((method === 'goal.close' || method === 'goal.accept' && source.finish === true || method === 'goal.discuss' && source.mode === 'closeout') && typeof source.operationId !== 'string') {
    throw new AgentMuxError('Goal closure requires its original explicit operationId.', 'INVALID_CONTROL_REQUEST')
  }
  if (method === 'goal.patrol.all' && typeof source.operationId !== 'string') {
    throw new AgentMuxError('Global inspection requires its original explicit operationId.', 'INVALID_CONTROL_REQUEST')
  }
  if (method === 'goal.decision' && typeof source.operationId !== 'string') {
    throw new AgentMuxError('Goal decision requires the original explicit operationId.', 'INVALID_CONTROL_REQUEST')
  }
  if ((method === 'goal.activity.append' || method === 'goal.activity.inspect') && typeof source.operationId !== 'string') {
    throw new AgentMuxError('Goal activity append/check requires the original explicit operationId.', 'INVALID_CONTROL_REQUEST')
  }
  if ((method === 'settings.hosts.install' || method === 'settings.hosts.install-inspect' || method === 'settings.hosts.upgrade' || method === 'settings.hosts.upgrade-inspect' || method === 'settings.hosts.upgrade-reconnect') && typeof source.operationId !== 'string') {
    throw new AgentMuxError('Core maintenance requires the original explicit operationId.', 'INVALID_CONTROL_REQUEST')
  }
  if (method === 'space.mote.preferences.save' && typeof source.operationId !== 'string') {
    throw new AgentMuxError('Mote preference saves require the original explicit operationId.', 'INVALID_CONTROL_REQUEST')
  }
  if (method.startsWith('goal.')) {
    const oldKeys = (value: Record<string, unknown>): boolean =>
      Object.keys(value).some(key => ['demandId', 'parentDemandId', 'demand', 'demands'].includes(key)) ||
      ['patch', 'decision'].some(key => value[key] && typeof value[key] === 'object' && oldKeys(rpcRecord(value[key])))
    if (oldKeys(source)) throw new AgentMuxError('Public Goal parameters require canonical Goal names.', 'INVALID_CONTROL_REQUEST')
  }
  if (method === 'space.inspect' && source.target && typeof source.target === 'object' && Object.hasOwn(source.target, 'requestId')) {
    throw new AgentMuxError('Public inspection uses operationId, independent of JSON-RPC id.', 'INVALID_CONTROL_REQUEST')
  }
  if (method === 'space.inspect' && source.presentation === 'appearance' && Object.hasOwn(source, 'operationId'))
    throw new AgentMuxError('Space appearance accepts only a Space target.', 'INVALID_CONTROL_REQUEST')
  const { operationId, ...originalBody } = source
  const body = method.startsWith('goal.') ? goalKeys(originalBody, true) : originalBody
  const explicitId = operationId === undefined ? undefined : rpcString(operationId, 'Operation ID')
  // Inspect/stop address an existing Browser operation. Their observation/command must not
  // occupy the in-flight run's original request slot or replace its business identity.
  const addressesBrowserOperation = operation === 'browser.operation' || operation === 'browser.stop'
  const requestId = explicitId === undefined || addressesBrowserOperation || isBrowserProfileStorageOperation(operation) || (isBrowserProfileExtensionOperation(operation) || (isBrowserProfileBookmarkOperation(operation) || isBrowserProfileCookieFileOperation(operation))) ? mintObjectId() : explicitId
  if (method === 'space.inspect' && body.target && typeof body.target === 'object' &&
    Object.hasOwn(body.target, 'operationId')) {
    const target = rpcRecord(body.target, ['operationId'])
    body.target = { requestId: rpcString(target.operationId, 'Operation ID') }
  }
  if (method === 'goal.focus') {
    const p = rpcRecord(source, ['goalId', 'runtimeId', 'namespace', 'section', 'nodeId', 'bound', 'input', 'operationId'])
    delete body.demandId; delete body.input
    body.target = { kind: 'goal', goalId: rpcString(p.goalId, 'Goal ID'), ...(p.runtimeId === undefined ? {} : { runtimeId: p.runtimeId }), ...(p.namespace === undefined ? {} : { namespace: p.namespace }), ...(p.section === undefined ? {} : { section: p.section }), ...(p.nodeId === undefined ? {} : { nodeId: p.nodeId }), ...(p.bound === undefined ? {} : { bound: p.bound }) }; delete body.runtimeId; delete body.namespace; delete body.section; delete body.nodeId; delete body.bound
    body.inputPolicy = p.input ?? 'preserve'
  }
  const resource = SETTINGS_RESOURCE_METHOD.exec(method)
  if (resource) body.resource = resource[1]
  if (method.endsWith('.update') && resource || method === 'toolkit.update') {
    const p = rpcRecord(body.input, ['changes', 'expected'])
    delete body.input; Object.assign(body, p)
  } else if (method.endsWith('.delete') && resource || method === 'toolkit.delete') {
    const p = body.input === undefined ? {} : rpcRecord(body.input, ['expected'])
    delete body.input; Object.assign(body, p)
  }
  if (method === 'settings.browser-links.forget') {
    const p = rpcRecord(body.input, ['scheme']); delete body.input; Object.assign(body, p)
  }
  if (method === 'toolkit.stop' && body.input !== undefined) {
    const p = rpcRecord(body.input, ['executionId', 'cancelPendingLaunch', 'releasePendingLaunch']); delete body.input; Object.assign(body, p)
  }
  if ((isBrowserProfileStorageOperation(operation) || isBrowserProfileExtensionOperation(operation) || (isBrowserProfileBookmarkOperation(operation) || isBrowserProfileCookieFileOperation(operation))) && operationId !== undefined) body.operationId = operationId
  if (operation !== 'browser.restore' && operation !== 'browser.release' && operation !== 'browser.agent-workspace.prepare' &&
    (!isBrowserProfileControlOperation(operation) || operation === 'browser.profile.network.probe' || operation === 'browser.profile.network.history' || operation === 'browser.profile.creation.inspect' || ['browser.profile.create','browser.profile.copy','browser.profile.folder.create','browser.profile.view.create','browser.profile.proxy.create'].includes(operation)) &&
    operation.startsWith('browser.') && operationId !== undefined) body.operationId = operationId
  const usesCaller = ['inspect.region', 'inspect.tab', 'open.terminal', 'open.browser', 'send',
    'arrange', 'promote.region', 'interrupt', 'resume', 'stop', 'demand.start', 'demand.continuation-action', 'browser.run', 'browser.replay',
    'browser.profile.bookmark.open', 'browser.stop', 'browser.create', 'browser.close', 'agent.open', 'demand.patrol-all', 'browser.task.run', 'browser.task.batch', 'browser.task.parallel', 'browser.task.parallel-continue'].includes(operation)
  const input = { ...body, schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation,
    ...(caller && usesCaller ? { caller } : {}) }
  const parsed = parseAgentMuxControlRequest(input)
  // The original parser is the schema owner. Do not silently drop fields that it
  // did not consume: a CLI raw carrier and a typed SDK share this check.
  if (Object.keys(input).some(key => !Object.hasOwn(parsed, key))) {
    throw new AgentMuxError('RPC parameters contain an unsupported business field.', 'INVALID_CONTROL_REQUEST')
  }
  return parsed
}

function goalKeys(value: Record<string, unknown>, inverse: boolean): Record<string, unknown> {
  const pairs = inverse ? { goalIds: 'demandIds', goalId: 'demandId', parentGoalId: 'parentDemandId', goal: 'demand', goals: 'demands' }
    : { demandIds: 'goalIds', demandId: 'goalId', parentDemandId: 'parentGoalId', demand: 'goal', demands: 'goals' }
  return Object.fromEntries(Object.entries(value).map(([key, data]) => [
    (pairs as Record<string, string>)[key] ?? key,
    ['receipt', 'goal', 'demand', 'patch'].includes(key) && data && typeof data === 'object' ? goalKeys(data as Record<string, unknown>, inverse)
      : ['decisions', 'goals', 'demands', 'groups'].includes(key) && Array.isArray(data) ? data.map(item => goalKeys(item, inverse)) : data
  ]))
}
function operationKeys(value: Record<string, unknown>, inverse: boolean): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).map(([key, data]) => [
    key === (inverse ? 'operationId' : 'requestId') ? (inverse ? 'requestId' : 'operationId') : key,
    (key === 'request' || key === 'report' || key === 'binding' || key === 'receipt') && data && typeof data === 'object'
      ? operationKeys(data as Record<string, unknown>, inverse) : data
  ]))
}

export function rpcControlResult(method: AgentMuxRpcMethod, result: AgentMuxControlResult): Record<string, unknown> {
  const { operation: _operation, ...body } = result
  const canonical = method.startsWith('goal.') && method !== 'goal.focus' ? goalKeys(body, false) : body
  return operationKeys(canonical, false)
}

function readGoalResult(method: AgentMuxRpcMethod, body: Record<string, unknown>): Record<string, unknown> {
  if (method === 'goal.decision') {
    // Reject internal aliases before the public keys are mapped to the owner DTO.
    rpcRecord(body, ['goal', 'receipt'], 'CONTROL_PROTOCOL_ERROR')
    rpcRecord(body.receipt, ['goalId', 'operationId', 'decisionId'], 'CONTROL_PROTOCOL_ERROR')
  }
  return operationKeys(goalKeys(body, true), true)
}

/** Client adaptation for the existing Goal contract; domain writes stay in its original Host. */
export async function callPublicGoalControl(request: AgentMuxControlRequest,
  call: (method: AgentMuxRpcMethod, params: unknown) => Promise<unknown>): Promise<AgentMuxControlResult> {
  if (!request.operation.startsWith('demand.')) throw new AgentMuxError('Only Goal business requests belong to this owner.', 'INVALID_CONTROL_REQUEST')
  const entry = Object.entries(AGENTMUX_RPC_CONTROL_METHODS).find(([, operation]) => operation === request.operation)
  if (!entry) throw new AgentMuxError('This Goal capability has no public operation.', 'CONTROL_UNAVAILABLE')
  const method = entry[0] as AgentMuxRpcMethod
  const { schemaVersion: _schema, operation: _operation, requestId, caller: _caller, ...body } = request as AgentMuxControlRequest & { caller?: unknown }
  const params: Record<string, unknown> = { ...goalKeys(body, false), ...(method === 'goal.ls' ? { all: true } : { operationId: requestId }) }
  if ((method === 'goal.create' || method === 'goal.update') && params.decision && typeof params.decision === 'object') {
    const { recordedAt: _at, sourceSessionId: _source, ...decision } = params.decision as Record<string, unknown>
    params.decision = decision
  }
  const result = readGoalResult(method, rpcRecord(await call(method, params)))
  const receipt = parseAgentMuxControlReceipt({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true,
    operation: request.operation, result })
  if (!receipt.ok) throw new AgentMuxError('The original Goal result was not confirmed.', 'CONTROL_PROTOCOL_ERROR')
  const outcome = { operation: request.operation, ...receipt.result } as AgentMuxControlResult
  assertControlResultTarget(request, outcome)
  return outcome
}

/** The original DTO owns identities. Validate a result against that same admitted request. */
export function assertControlResultTarget(request: AgentMuxControlRequest, result: AgentMuxControlResult): void {
  const fail = () => { throw new AgentMuxError('Business result belongs to another target.', 'CONTROL_PROTOCOL_ERROR') }
  if ((request.operation === 'demand.show' || request.operation === 'demand.delete' || request.operation === 'demand.decision') &&
      'expectedOwner' in request && request.expectedOwner && 'demand' in result && result.demand) {
    const { address } = result.demand
    if (address?.runtimeId !== request.expectedOwner.runtimeId || address.namespace !== request.expectedOwner.namespace) return fail()
  }
  const sessionMatches = (selector: string, actual: unknown) => {
    if (typeof actual !== 'string') return false
    try { return resolveAgentSessionId(selector, [actual]) === actual } catch { return false }
  }
  if (request.operation !== result.operation) fail()
  if (request.operation === 'browser.operation' && result.operation === 'browser.operation' && request.resultRead) {
    const read = result.resultRead
    if (read?.status === 'available') {
      if (read.sequence !== request.resultRead.sequence) return fail()
      const chunk = read.chunk
      if (!chunk || chunk.offset !== (request.resultRead.offset ?? 0) || chunk.reference.operationId !== request.operationId ||
          chunk.returnedBytes > (request.resultRead.maxBytes ?? 16384)) return fail()
    } else if (read && read.sequence !== null && read.sequence !== request.resultRead.sequence) return fail()
  }
  if (isToolkitRequest(request)) { assertToolkitResultTarget(request, result as ToolkitResult); return }
  if (isBrowserTaskControlOperation(request.operation)) {
    assertBrowserTaskControlTarget(parseBrowserTaskControlPayload(request), parseBrowserTaskControlResult(request.operation, result))
  }
  if (isBrowserProfileControlOperation(request.operation)) {
    assertBrowserProfileControlTarget(request as BrowserProfileControlPayload, result as BrowserProfileControlResult)
    return
  }
  const actual = result as unknown as Record<string, unknown>
  if (request.operation === 'demand.create' || request.operation === 'demand.update') {
    const refs = request.operation === 'demand.create' ? request.contentRefs : request.patch.contentRefs
    const demand = (result as Extract<AgentMuxControlResult, { operation: 'demand.create' | 'demand.update' }>).demand
    if (refs?.some(ref => !demand.contentRefs?.some(saved => saved.hostId === ref.hostId && saved.workspaceId === ref.workspaceId && saved.zoneId === ref.zoneId))) fail()
  }
  switch (request.operation) {
    case 'inspect.notifications':
      parseClientNotificationsObservation(actual.observation, request.target, request.includeRaw)
      break
    case 'demand.patrol-all':
      if (actual.requestId !== request.requestId || actual.agent &&
        (actual.agent as Record<string, unknown>).createOperationId !== request.requestId) fail()
      break
    case 'space.mote.preferences.read': {
      const { operation: _operation, ...body } = result as Extract<AgentMuxControlResult, { operation: 'space.mote.preferences.read' }>
      parseMotePreferencesReadResult(body, request)
      break
    }
    case 'space.mote.preferences.save': {
      const { operation: _operation, requestId, ...body } = result as Extract<AgentMuxControlResult, { operation: 'space.mote.preferences.save' }>
      parseMotePreferencesSaveResult({ ...body, operationId: requestId }, { ...request, operationId: request.requestId })
      break
    }
    case 'open.git': {
      const { operation: _operation, ...body } = result as Extract<AgentMuxControlResult, { operation: 'open.git' }>
      parseGitOpenResult(body, request)
      break
    }
    case 'demand.create': {
      const goal = actual.demand as AgentMuxDemand
      if ((actual.receipt as Record<string, unknown>).demandId !== goal.id ||
          request.requestId && goal.creationOrigin?.operationId !== request.requestId) fail()
      break
    }
    case 'demand.decision': {
      if (result.operation !== 'demand.decision') return fail()
      const { demand, receipt } = result
      const { action } = request
      const decisionId = action.kind === 'ask' ? request.requestId : action.decisionId
      const saved = demand.decisionRequests?.find(item => item.id === decisionId)
      if (!saved || demand.id !== request.demandId || receipt.demandId !== demand.id ||
          receipt.requestId !== request.requestId || receipt.decisionId !== decisionId) return fail()
      if (action.kind === 'ask') {
        if (saved.basis !== action.basis || saved.question !== action.question || saved.context !== action.context ||
            saved.recommendedId !== action.recommendedId || !isDeepStrictEqual(saved.options, action.options)) fail()
      } else {
        const answer = saved.resolution
        if (answer?.kind !== action.kind || answer.operationId !== request.requestId ||
            action.kind === 'answer' && (answer.kind !== 'answer' || answer.optionId !== action.optionId)) fail()
      }
      break
    }
    case 'demand.activity.append': {
      const activity = actual.activity as import('./control.js').AgentMuxDemandActivity
      const receipt = actual.receipt as Record<string, unknown>
      const demand = actual.demand as import('./control.js').AgentMuxDemand
      if (demand.id !== request.demandId || receipt.demandId !== request.demandId || receipt.requestId !== request.requestId || receipt.activityId !== activity.id ||
          activity.operationId !== request.requestId || activity.kind !== request.kind || activity.message !== request.message ||
          !demand.activities?.some(saved => isDeepStrictEqual(saved, activity))) fail()
      break
    }
    case 'demand.activity.inspect':
      if (actual.demandId !== request.demandId || actual.requestId !== request.requestId || actual.activity && (actual.activity as Record<string, unknown>).operationId !== request.requestId) fail()
      break
    case 'message.pending.ls': case 'message.pending.edit': case 'message.pending.send': case 'message.pending.stop':
    case 'message.pending.archive': case 'message.pending.restore':
      if (actual.agentSessionId !== request.agentSessionId) fail()
      if (request.operation === 'message.pending.ls') {
        const occupation = actual.occupation as { runId?: string; operationId?: string } | undefined
        if (request.closeoutRunId !== occupation?.runId || request.closeout?.operationId !== occupation?.operationId) fail()
      }
      if ((request.operation === 'message.pending.edit' || request.operation === 'message.pending.stop' || request.operation === 'message.pending.archive' || request.operation === 'message.pending.restore') &&
          (actual.message as { pendingId?: string })?.pendingId !== request.pendingId) fail()
      if (request.operation === 'message.pending.send' && actual.pendingId !== request.pendingId) fail()
      break
    case 'browser.create': case 'browser.close': {
      const receipt = actual.receipt as import('./browser-lifecycle.js').AgentMuxBrowserLifecycleReceipt
      if (receipt?.operationId !== request.operationId || receipt.intent.kind !== (request.operation === 'browser.create' ? 'create' : 'close')) fail()
      if (request.operation === 'browser.close' && (receipt.browserId !== request.browserId || receipt.intent.kind !== 'close' || receipt.intent.navigationId !== request.navigationId)) fail()
      break
    }
    case 'browser.agent-workspace.prepare': {
      const source = (result as Extract<AgentMuxControlResult, { operation: 'browser.agent-workspace.prepare' }>).source
      if (source.browserId !== request.browserId || request.expected && (source.workspaceId !== request.expected.workspaceId ||
        source.mode !== request.expected.mode || source.profileId !== request.expected.profileId)) fail()
      break
    }
    case 'browser.restore':
      if ((actual.target as { id?: string })?.id !== request.browserId) fail()
      break
    case 'browser.release': {
      const receipt = actual.receipt as { browserId?: string; navigationId?: string }
      if (receipt?.browserId !== request.browserId || receipt.navigationId !== request.navigationId) fail()
      break
    }
    case 'browser.targets':
      if (request.workspaceId && (result as Extract<AgentMuxControlResult, { operation: 'browser.targets' }>).targets.some(target => target.workspaceId !== request.workspaceId)) fail()
      break
    case 'agent.view':
      if (actual.agentSessionId !== request.agentSessionId || request.runtimeId !== undefined && actual.runtimeId !== request.runtimeId) fail()
      break
    case 'agent.rename': case 'agent.inspect':
      if (actual.agentSessionId !== request.agentSessionId) fail()
      break
    case 'space.agent-order':
      if (actual.displayWorkspaceId !== request.displayWorkspaceId) fail()
      break
    case 'interrupt': case 'resume': case 'stop':
      if (request.operation === 'interrupt' && request.expectedRun &&
          (result.operation !== 'interrupt' || result.runId !== request.expectedRun.runId || result.promptOperationId !== request.promptOperationId)) fail()
      if (request.operation === 'resume' && result.operation === 'resume' && result.resolution && ![result.resolution.operationId, result.resolution.originalOperationId].includes(request.requestId)) fail()
      // A new Stop answers with this request's identity; a retained or joined original Stop answers with its own.
      if (result.operation === 'stop' && result.receipt && (result.receipt.agentSessionId !== actual.agentSessionId ||
        result.receipt.admission === 'new' && result.receipt.operationId !== request.requestId || request.operation === 'stop' && request.expectedRun && result.receipt.expectedRun.runId !== request.expectedRun.runId)) fail()
      if ((request.target.kind === 'agent-session' || request.target.kind === 'agent-run') && !sessionMatches(request.target.agentSessionId, actual.agentSessionId)) fail()
      break
    case 'file.build':
      if (actual.regionId !== request.regionId || actual.buildId !== request.requestId) fail()
      break
    case 'file.build.inspect': case 'file.build.cancel':
      if (actual.regionId !== request.regionId || actual.buildId !== request.buildId) fail()
      break
    case 'space.view': case 'file.format': if (actual.regionId !== request.regionId) fail(); break
    case 'space.swap':
      if (actual.regionId !== request.regionId || actual.withRegionId !== request.withRegionId) fail()
      break
    case 'space.rename': if (actual.tabId !== request.tabId) fail(); break
    case 'open.file': {
      if (actual.requestedPath !== request.path) fail()
      const resource = actual.resource as Record<string, unknown> | null
      if (resource && resource.zoneId !== request.zoneId) fail()
      if (request.tabId) {
        const placement = (result as Extract<AgentMuxControlResult, { operation: 'open.file' }>).placement
        if (placement.tabId !== null && placement.tabId !== request.tabId) fail()
        if ((placement.status === 'created' || placement.status === 'reused') && (placement.tabId !== request.tabId || placement.regionId === null)) fail()
        if (placement.locations.some(location => location.tabId !== request.tabId || location.regionId !== placement.regionId)) fail()
        if ((placement.status === 'created' || placement.status === 'reused') && !placement.locations.some(location =>
          location.displayWorkspaceId === request.displayWorkspaceId && location.groupId === request.groupId)) fail()
      }
      break
    }
    case 'agent.open': case 'space.mv': case 'space.bind': case 'space.unbind':
      if (actual.requestId !== request.requestId) fail()
      if (request.operation === 'space.mv') {
        const from = actual.from as Record<string, unknown> | null, agent = actual.agent as Record<string, unknown> | null
        if (from && from.regionId !== request.fromRegionId || agent && agent.agentSessionId !== request.expectedAgentSessionId) fail()
      }
      if (request.operation === 'agent.open' && request.content.kind === 'agent-session' && request.content.reference) {
        const association = actual.association as Record<string, unknown> | undefined
        if (!association || actual.agent !== null || association.operationId !== request.requestId || !isDeepStrictEqual(association.reference, request.content.reference) || !isDeepStrictEqual(association.resource, request.content.expectedResource)) fail()
      }
      if (request.operation === 'agent.open' && actual.agent) {
        const agent = actual.agent as Record<string, unknown>
        if (request.content.kind === 'agent-session' && agent.agentSessionId !== request.content.agentSessionId ||
          request.content.kind === 'new-agent' && agent.executorId !== null && agent.executorId !== request.content.executorId) fail()
        if (request.content.kind === 'new-agent' && request.content.executorRevision !== undefined &&
            (agent.executorRevision !== undefined || actual.outcome === 'opened') && agent.executorRevision !== request.content.executorRevision) fail()
        if (request.content.kind === 'new-agent' && request.content.toolWorkspaceId !== undefined && !agent.toolExecution) fail()
        if (actual.sourceStop) {
          const source = (agent.takeover as import('./agent-takeover.js').AgentTakeoverProvenance | undefined)?.source
          if (request.content.kind !== 'takeover-agent' || !source?.closeOperationId ||
              source.closeOperationId !== request.content.source.closeOperationId || source.hostId !== request.content.source.hostId ||
              source.agentSessionId !== request.content.source.agentSessionId || source.run?.runId !== request.content.source.expectedRun?.runId ||
              request.content.source.expectedRuntimeId && source.runtimeId !== request.content.source.expectedRuntimeId) fail()
        }
        if (actual.automationTransfer) {
          const source = (agent.takeover as import('./agent-takeover.js').AgentTakeoverProvenance | undefined)?.source
          if (request.content.kind !== 'takeover-agent' || !source?.automationOperationId ||
              source.automationOperationId !== request.content.source.automationOperationId || source.hostId !== request.content.source.hostId ||
              source.agentSessionId !== request.content.source.agentSessionId ||
              request.content.source.expectedRuntimeId && source.runtimeId !== request.content.source.expectedRuntimeId) fail()
        }
        if (request.content.kind === 'fork-agent') {
          const origin = agent.forkedFrom as typeof request.content.source | undefined, expected = request.content.source
          if (agent.agentSessionId === expected.agentSessionId || !origin || origin.agentSessionId !== expected.agentSessionId ||
            origin.expectedRun.runId !== expected.expectedRun.runId || origin.expectedNativeHandle.providerId !== expected.expectedNativeHandle.providerId ||
            origin.expectedNativeHandle.sessionId !== expected.expectedNativeHandle.sessionId || origin.expectedNativeHandle.transcriptPath !== expected.expectedNativeHandle.transcriptPath) fail()
        }
      }
      break
    case 'space.inspect':
      if ('requestId' in request.target && (actual.request as Record<string, unknown> | undefined)?.requestId !== request.target.requestId) fail()
      break
    case 'focus': {
      const nav = actual.navigation as Record<string, unknown>
      const target = nav.requested as Record<string, unknown>
      if (!isDeepStrictEqual(target, request.target) ||
        (actual.input as Record<string, unknown>).policy !== request.inputPolicy ||
        nav.expectedAgentSessionId !== request.expectedAgentSessionId) fail()
      break
    }
    case 'promote.region': if (request.target.kind === 'region' && actual.regionId !== request.target.regionId) fail(); break
    case 'inspect.region': if (request.target.kind === 'region' && (actual.region as Record<string, unknown>).regionId !== request.target.regionId) fail(); break
    case 'inspect.tab': case 'arrange': if (request.target.kind === 'tab' && (actual.tab as Record<string, unknown>).tabId !== request.target.tabId) fail(); break
    case 'settings.set': if ((actual.entry as Record<string, unknown>).key !== request.key || actual.requestId !== undefined && actual.requestId !== request.requestId) fail(); break
    case 'settings.hosts.create': case 'settings.hosts.configure': {
      const host = actual.host as Record<string, unknown>, expected = request.operation === 'settings.hosts.create' ? request.value : request.candidate
      // The original connection may learn a Runtime binding while saving; caller fields stay exact.
      const { runtimeId: _learned, ...fields } = host
      const { runtimeId: binding, ...requested } = expected
      if (host.id !== request.id || !isDeepStrictEqual(fields, requested) || binding !== undefined && host.runtimeId !== binding) fail()
      break
    }
    case 'settings.hosts.delete': if (actual.id !== request.id || actual.removed !== true) fail(); break
    case 'settings.hosts.update': if (!isDeepStrictEqual(actual.host, request.candidate) || (actual.host as Record<string, unknown>).id !== request.id) fail(); break
    case 'settings.hosts.install-check': case 'settings.hosts.upgrade-check': {
      const check = actual.check as { input: Record<string, unknown> }
      if (request.id !== undefined ? check.input.id !== request.id : !isDeepStrictEqual(check.input, request.input)) fail()
      break
    }
    case 'settings.hosts.install': case 'settings.hosts.install-inspect': case 'settings.hosts.upgrade': case 'settings.hosts.upgrade-inspect': case 'settings.hosts.upgrade-reconnect': {
      const receipt = actual.receipt as { input: { id: string }; operationId: string; expected: unknown } | null
      if ((request.operation === 'settings.hosts.install' || request.operation === 'settings.hosts.upgrade') && !receipt) fail()
      if (receipt && (receipt.input.id !== request.id || receipt.operationId !== request.requestId ||
        (request.operation === 'settings.hosts.install' || request.operation === 'settings.hosts.upgrade') && !isDeepStrictEqual(receipt.expected, request.expected))) fail()
      break
    }
    case 'settings.browser.links.forget': if (actual.scheme !== request.scheme) fail(); break
    case 'settings.resource.get': {
      const item = actual.item as Record<string, unknown>
      if (actual.resource !== request.resource || (request.keyword === undefined
        ? item.id !== request.id
        : (item.value as Record<string, unknown>).keyword !== request.keyword)) fail()
      break
    }
    case 'settings.resource.add': case 'settings.resource.update':
      if (actual.resource !== request.resource || (actual.item as Record<string, unknown>).id !== request.id) fail()
      break
    case 'settings.resource.remove': if (actual.resource !== request.resource || actual.id !== request.id) fail(); break
    case 'settings.channels.header.inspect': case 'settings.channels.header.configure': {
      const rows = actual.adapters as Array<{ adapterId: string; authored: boolean | null }>
      if (request.adapterId !== undefined && (rows.length !== 1 || rows[0]!.adapterId !== request.adapterId)) fail()
      if (request.operation === 'settings.channels.header.configure' && rows[0]!.authored !== request.visible) fail()
      break
    }
    case 'settings.goals.common-actions.configure': {
      if (JSON.stringify(actual.directory) !== JSON.stringify(request.directory)) fail()
      break
    }
    case 'demand.activity.collection': {
      const groups = actual.groups as Array<{ demandId: string }>
      if (groups.length !== request.demandIds.length || groups.some((group, index) => group.demandId !== request.demandIds[index])) fail()
      break
    }
    case 'demand.show':
      if (request.link !== undefined) {
        const target = parseGoalLink(request.link), goal = actual.demand as AgentMuxDemand | null
        if (!goal?.address || !goalLinkMatchesAddress(target, goal.id, goal.address) ||
            target.nodeId !== undefined && !goal.plan?.nodes.some(node => node.id === target.nodeId)) fail()
        break
      }
      if (actual.demand) {
        const goal = actual.demand as AgentMuxDemand
        if (request.creationOperationId !== undefined ? goal.creationOrigin?.operationId !== request.creationOperationId : goal.id !== request.demandId) fail()
      }
      break
    case 'demand.discuss': case 'demand.confirm': case 'demand.accept': case 'demand.close':
    case 'demand.activity.read': case 'demand.continuation-action': case 'demand.update': case 'demand.assign': case 'demand.start': case 'demand.handoff':
    case 'demand.delete': case 'demand.link-session': case 'demand.link-project': case 'demand.decision-log':
      if (actual.demand && (actual.demand as Record<string, unknown>).id !== request.demandId ||
        actual.demandId !== undefined && actual.demandId !== request.demandId ||
        actual.receipt && (actual.receipt as Record<string, unknown>).demandId !== request.demandId) fail()
      if (request.operation === 'demand.discuss' && ((actual.receipt as Record<string, unknown>).requestId !== request.requestId || (actual.receipt as Record<string, unknown>).mode !== request.mode)) fail()
      if (request.operation === 'demand.discuss' && request.verificationTarget) {
        const target = request.verificationTarget, receipt = actual.receipt as Record<string, unknown>
        if (receipt.route !== 'rejected' && (receipt.route !== 'discussion' || !receipt.hostId || !receipt.agentSessionId ||
            target.kind === 'agent' && (receipt.hostId !== target.hostId || receipt.agentSessionId !== target.agentSessionId ||
              receipt.tabId !== target.tabId || receipt.regionId !== target.regionId))) fail()
      }
      if (request.operation === 'demand.discuss' && request.mode === 'closeout') {
        const goal = actual.demand as AgentMuxDemand, receipt = actual.receipt as Record<string, unknown>
        const handoff = goal.closeoutHandoff
        const finished = goal.closures?.find(item => item.by.kind === 'agent' && item.by.handoffOperationId === request.requestId)
        if (receipt.route !== 'discussion' || !(handoff?.operationId === request.requestId && handoff.basis === request.expectedCloseoutBasis &&
          handoff.hostId === receipt.hostId && handoff.agentSessionId === receipt.agentSessionId && handoff.delivery === 'confirmed' ||
          finished?.by.kind === 'agent' && finished.by.id === receipt.agentSessionId && finished.by.hostId === receipt.hostId)) fail()
      }
      if (request.operation === 'demand.confirm') {
        const goal = actual.demand as AgentMuxDemand
        const receipt = actual.receipt as Record<string, unknown>
        if (receipt.confirmedRevision !== request.expectedRevision || goal.alignment?.revision !== request.expectedRevision || goal.alignment.confirmedAt !== receipt.confirmedAt || !(Number(receipt.confirmedAt) > 0)) fail()
        if (request.continueWith) {
          const notice = currentGoalConfirmationNotice(goal)
          if (notice?.supervisorAgentSessionId !== request.continueWith.agentSessionId || notice.recipientHostId !== request.continueWith.hostId) fail()
        }
      }
      if (request.operation === 'demand.close') {
        const goal = actual.demand as AgentMuxDemand
        const receipt = actual.receipt as { closure: import('@agentmux/demand/goals').GoalClosure }
        const saved = goal.closures?.find(closure => closure.operationId === request.requestId)
        if (!saved || !isDeepStrictEqual(receipt.closure, saved) || saved.expectedBasis !== request.expectedBasis ||
            saved.reason !== request.reason.trim() || saved.activityId !== request.activityId) fail()
      }
      if (request.operation === 'demand.accept') {
        const goal = actual.demand as AgentMuxDemand
        const receipt = actual.receipt as Extract<AgentMuxControlResult, { operation: 'demand.accept' }>['receipt']
        if (receipt.alignmentRevision !== request.expectedAlignmentRevision || receipt.submissionId !== request.expectedSubmissionId || receipt.acceptedAt <= 0 || receipt.acceptedWithGaps && !request.acceptGaps) fail()
        if (request.finish) {
          const original = goal.closures?.find(item => item.operationId === request.requestId)
          const saved = original?.result
          if (!saved || !isDeepStrictEqual(receipt.closure, original) || saved.expectedWorkRound !== request.expectedWorkRound ||
              (original?.by.kind === 'agent' ? original.by.handoffOperationId : undefined) !== request.handoffOperationId ||
              saved.alignmentRevision !== receipt.alignmentRevision || saved.submissionId !== receipt.submissionId ||
              saved.acceptedAt !== receipt.acceptedAt || saved.acceptedWithGaps !== receipt.acceptedWithGaps || saved.acceptGaps !== request.acceptGaps ||
              !isDeepStrictEqual(saved.unknownResults, request.unknownResults)) fail()
        } else if (receipt.closure || goal.alignment?.revision !== receipt.alignmentRevision || goal.grounding?.alignmentRevision !== receipt.alignmentRevision ||
          goal.grounding.submissionId !== receipt.submissionId || goal.grounding.acceptedAt !== receipt.acceptedAt ||
          receipt.acceptedWithGaps !== goal.grounding.checks.some(check => check.outcome === 'gap')) fail()
      }
      if (actual.goalContinuations && (actual.goalContinuations as import('./continuous-progress-scheduler.js').ContinuousProgressLoop[]).some(loop => loop.taskSource?.kind !== 'goal' || loop.taskSource.goalId !== request.demandId)) fail()
      if (request.operation === 'demand.start' && Boolean(request.continuation) !== Boolean(actual.continuation)) fail()
      if (request.operation === 'demand.start') {
        const receipt = actual.receipt as Record<string, unknown>
        if (Boolean(request.agentReference) !== Boolean(receipt.agentReference)) fail()
        if (request.agentReference) {
          const goal = actual.demand as import('./control.js').AgentMuxDemand
          const original = goal.dispatches?.find(item => item.operationId === request.requestId)
          if (!original || !('target' in original) || demandAgentReferenceKey(original.target) !== demandAgentReferenceKey(request.agentReference) ||
              JSON.stringify(receipt.agentReference) !== JSON.stringify(original.target) ||
              (receipt.run as { runId: string }).runId !== original.runId || receipt.startedAt !== original.preparedAt) fail()
        }
      }
      if (actual.continuation) {
        const loop = actual.continuation as import('./continuous-progress-scheduler.js').ContinuousProgressLoop
        if (loop.taskSource?.kind !== 'goal' || loop.taskSource.goalId !== request.demandId) fail()
        if (request.operation === 'demand.continuation-action' && (loop.loopId !== request.loopId || loop.lastMutation?.operationId !== request.requestId || loop.lastMutation?.action !== request.action || loop.lastMutation?.expectedRevision !== request.expectedRevision || loop.revision !== request.expectedRevision + 1)) fail()
        if (request.operation === 'demand.continuation-action' && request.action === 'update' &&
            (loop.lastMutation?.requestDigest !== continuousProgressRequestDigest(request.definition) ||
             request.definition.intervalMs !== undefined && loop.intervalMs !== request.definition.intervalMs ||
             request.definition.instruction !== undefined && loop.goalInstruction !== request.definition.instruction)) fail()
        if (request.operation === 'demand.start' && request.continuation &&
            (loop.agentSessionId !== request.sessionId || loop.creationOperationId !== request.requestId || loop.taskSource?.kind !== 'goal' ||
             loop.taskSource.alignmentRevision !== request.continuation.alignmentRevision ||
             (loop.creationRequestDigest ? loop.creationRequestDigest !== continuousProgressRequestDigest(request.continuation)
               : loop.intervalMs !== request.continuation.intervalMs))) fail()
      }
      break
    case 'metrics.allocations.capture':
      parseRendererAllocationsResult(actual.capture, request)
      break
    case 'metrics.scene.capture':
      parseRendererSceneCaptureResult(actual.capture, request)
      break
    case 'metrics.scene.inspect':
      parseRendererSceneInspection(actual.inspection, request)
      break
    case 'metrics.animations.inspect':
      parseRendererAnimationsResult(actual.observation, request)
      break
    case 'metrics.cache.inspect':
    case 'metrics.cache.reclaim':
      parseRendererCacheResult(actual.observation, request, request.operation === 'metrics.cache.inspect' ? 'inspect' : 'reclaim')
      break
    case 'metrics.memory.workers.inspect':
      parseRendererWorkerMemoryResult(actual.observation, request)
      break
    case 'metrics.memory.inspect':
      parseRendererMemoryResult(actual.observation, request)
      break
    case 'metrics.heap.capture':
      parseRendererHeapSnapshotResult(actual.capture, request)
      break
    case 'metrics.heap.inspect':
      parseRendererHeapSnapshotInspection(actual.inspection, request)
      break
    case 'metrics.profile.capture':
      parseRendererV8ProfileResult(actual.capture, request)
      break
    case 'metrics.trace.capture':
      parseRendererTraceResult(actual.capture, request)
      break
    case 'browser.operation': case 'browser.stop':
      if (actual.runOperation && (actual.runOperation as Record<string, unknown>).id !== request.operationId) fail()
      break
  }
}

/** Real client consumption of the original strict result codec. */
export function parseRpcControlResult(method: keyof typeof AGENTMUX_RPC_CONTROL_METHODS,
  value: unknown, params?: unknown): Record<string, unknown> {
  const source = rpcRecord(value, undefined, 'CONTROL_PROTOCOL_ERROR')
  const hasPresentation = method === 'space.inspect' || method === 'space.ls'
  const presentation = hasPresentation ? source.presentation : undefined
  const body = { ...source }
  if (hasPresentation) delete body.presentation
  if (['schemaVersion', 'requestId', 'operation'].some(key => Object.hasOwn(body, key))) {
    throw new AgentMuxError('RPC result contains an internal Control envelope.', 'CONTROL_PROTOCOL_ERROR')
  }
  // Business receipts already own operationId; it is not a Control requestId.
  const legacy = method === 'agent.stop' || isBrowserProfileStorageOperation(method) || (isBrowserProfileExtensionOperation(method) || (isBrowserProfileBookmarkOperation(method) || isBrowserProfileCookieFileOperation(method))) || method === 'browser.create' || method === 'browser.close' || method === 'settings.hosts.install' || method === 'settings.hosts.install-inspect' || method === 'settings.hosts.upgrade' || method === 'settings.hosts.upgrade-inspect' || method === 'settings.hosts.upgrade-reconnect' ? body
    : method.startsWith('goal.') && method !== 'goal.focus' ? readGoalResult(method, body) : operationKeys(body, true)
  const operation = AGENTMUX_RPC_CONTROL_METHODS[method]
  // The spatial owner validates this envelope against the same durable business
  // ID. JSON-RPC's correlation ID is deliberately absent from this DTO.
  const requestId = legacy.requestId ?? (params && rpcRecord(params).operationId) ?? mintObjectId()
  const receipt = parseAgentMuxControlReceipt({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
    requestId, ok: true, operation, result: legacy })
  if (!receipt.ok) throw new AgentMuxError('RPC result is not a successful business body.', 'CONTROL_PROTOCOL_ERROR')
  const result = { operation, ...receipt.result } as AgentMuxControlResult
  if (params !== undefined) {
    // Read-only requests may omit an operation ID; compare write identity only when supplied.
    const p = rpcRecord(params), identity = method.startsWith('goal.') ? goalKeys(p, true) : { ...p }
    if (result.operation === 'space.inspect' && p.presentation === 'appearance') {
      const { catalog } = result, spaceId = rpcRecord(p.target).spaceId
      const bound = new Set(catalog.bindings.map(binding => binding.zoneId))
      if (presentation !== undefined || result.request || catalog.tabs.length || catalog.regions.length || catalog.locations.length ||
          catalog.projectGroups || catalog.agentPresentation || catalog.motePresentation || catalog.survey ||
          catalog.bindings.some(binding => binding.spaceId !== spaceId) || catalog.zones.length !== bound.size || catalog.zones.some(zone => !bound.has(zone.zoneId)) ||
          catalog.spaces.length !== 1 || catalog.spaces[0]?.spaceId !== spaceId || catalog.appearance?.length !== 1 ||
          catalog.appearance[0]?.spaceId !== spaceId || catalog.appearance[0]?.activities)
        throw new AgentMuxError('The original device returned unrelated data for a Space appearance request.', 'CONTROL_PROTOCOL_ERROR')
    }
    if (result.operation === 'space.ls' && p.presentation === 'titles') assertSpaceTitlePreview(result)
    if (result.operation === 'space.ls' && p.directory === true &&
        (result.catalog.tabs.length || result.catalog.regions.length || result.catalog.locations.length || presentation !== undefined)) {
      throw new AgentMuxError('The original device returned workface data for a Space directory request. Check the AgentMux version on that device.', 'CONTROL_PROTOCOL_ERROR')
    }
    if (method === 'goal.focus') { identity.target = { kind: 'goal', goalId: p.goalId, ...(p.runtimeId === undefined ? {} : { runtimeId: p.runtimeId }), ...(p.namespace === undefined ? {} : { namespace: p.namespace }), ...(p.section === undefined ? {} : { section: p.section }), ...(p.nodeId === undefined ? {} : { nodeId: p.nodeId }), ...(p.bound === undefined ? {} : { bound: p.bound }) }; delete identity.runtimeId; delete identity.namespace; delete identity.section; delete identity.nodeId; delete identity.bound; identity.inputPolicy = p.input ?? 'preserve' }
    if (method === 'space.inspect' && identity.target && Object.hasOwn(identity.target as object, 'operationId')) identity.target = operationKeys(identity.target as Record<string, unknown>, true)
    const resource = SETTINGS_RESOURCE_METHOD.exec(method)
    if (resource) identity.resource = resource[1]
    if (method === 'settings.browser-links.forget') identity.scheme = rpcRecord(p.input).scheme
    const request = { ...identity, operation, requestId: p.operationId ?? ('requestId' in result ? result.requestId : '') } as AgentMuxControlRequest
    if (request.operation === 'browser.operation' && result.operation === 'browser.operation' && request.resultRead && !result.resultRead) {
      result.resultRead = { sequence: null, status: 'unavailable', warning: 'The original operation was read, but its optional step-result observation is unavailable. No page was read again.' }
    }
    assertControlResultTarget(request, result)
  }
  const canonical = rpcControlResult(method, result)
  if (presentation !== undefined) {
    const observed = rpcRecord(presentation, ['region', 'tab', 'unavailable'], 'CONTROL_PROTOCOL_ERROR')
    for (const kind of ['region', 'tab'] as const) if (observed[kind] !== null) {
      const receipt = parseAgentMuxControlReceipt({ schemaVersion: 5, requestId: mintObjectId(), ok: true,
        operation: `inspect.${kind}`, result: { [kind]: observed[kind] } })
      if (!receipt.ok) throw new AgentMuxError('Invalid space presentation.', 'CONTROL_PROTOCOL_ERROR')
      const target = params === undefined ? undefined : rpcRecord(rpcRecord(params).target)
      if (target && target[`${kind}Id`] && target[`${kind}Id`] !== 'self' &&
        (observed[kind] as Record<string, unknown>)[`${kind}Id`] !== target[`${kind}Id`]) {
        throw new AgentMuxError('Space presentation belongs to another target.', 'CONTROL_PROTOCOL_ERROR')
      }
    }
    if (!Array.isArray(observed.unavailable)) throw new AgentMuxError('Space presentation availability is invalid.', 'CONTROL_PROTOCOL_ERROR')
    for (const item of observed.unavailable) {
      const issue = rpcRecord(item, ['code', 'message', 'recovery'], 'CONTROL_PROTOCOL_ERROR')
      if (['code', 'message', 'recovery'].some(key => typeof issue[key] !== 'string' || !issue[key])) throw new AgentMuxError('Invalid presentation issue.', 'CONTROL_PROTOCOL_ERROR')
    }
    canonical.presentation = observed
  }
  return canonical
}
