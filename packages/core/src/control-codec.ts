import { parseBrowserScreenshot } from './browser-screenshot.js'
import { parseProjectMigrationInput, parseProjectMigrationResult } from './project-migration.js'
import { optionalInputEpoch } from './agent-prompt-condition.js'
import { parseFocusParams, parseFocusResult, parseFocusSource } from './focus-control.js'
import { parseGoalAddress, parseGoalLink } from './sharing.js'
import { parseGoalAgentReference, parseGoalAgentReferences, parseGoalQualifiedAccess, parseGoalInspectionAccess, parseGoalRelationAccesses } from './goal-agent-reference.js'
import { demandAgentReferenceKey } from '@agentmux/demand/relations'
import { parseGoalConfirmationRecipient } from '@agentmux/demand/goal-patrol'
import { parseGoalVerificationTarget } from '@agentmux/demand/discussion'
import { parseBrowserAgentWorkspaceParams, parseBrowserAgentWorkspaceResult } from './browser-agent-workspace.js'
import { isSettingsPreferenceMethod, parseSettingsPreferenceParams, parseSettingsPreferenceResult } from './settings-preferences.js'
import { parseBrowserLifecycleIntent, parseBrowserLifecycleReceipt } from './browser-lifecycle.js'
import { parseResumeResolution } from './agent-session-recovery/resume-resolution.js'
import { parseAgentStopReceipt } from './agent-stop-receipt.js'
import { parseRendererAllocationsInput, parseRendererAllocationsResult } from './renderer-allocations.js'
import { isObjectId } from './object-id.js'
import { parseRendererSceneCaptureInput, parseRendererSceneCaptureResult, parseRendererSceneInspectInput, parseRendererSceneInspection } from './renderer-performance-scene.js'
import { parseRendererV8ProfileInput, parseRendererV8ProfileResult } from './renderer-v8-profile.js'
import { parseRendererCacheInput, parseRendererCacheResult } from './renderer-cache.js'
import { parseRendererMemoryInput, parseRendererMemoryResult } from './renderer-memory.js'
import { parseRendererWorkerMemoryInput, parseRendererWorkerMemoryResult } from './renderer-worker-memory.js'
import { parseRendererHeapSnapshotInput, parseRendererHeapSnapshotResult, parseRendererHeapSnapshotInspectInput, parseRendererHeapSnapshotInspection } from './renderer-heap-snapshot.js'
import { parseRendererAnimationsInput, parseRendererAnimationsResult } from './renderer-animations.js'
import { parseRendererTraceInput, parseRendererTraceResult } from './renderer-trace.js'
import { parseConversationConsumerQuery } from './conversation-consumer-query.js'
import { parseBrowserDefaultInspection, parseBrowserDefaultSettingsRequest } from './browser-default.js'
import { isBrowserProfileControlOperation, parseBrowserProfileControlPayload, parseBrowserProfileControlResult } from './browser-profile-control.js'
import { parseDemandPatrols } from '@agentmux/demand/goal-patrol'
import { parseDemandDelegations } from '@agentmux/demand/delegations'
import { parseGoalPlan } from '@agentmux/demand/goal-plan'
import { parseOwnerGoalPlanState } from './goal-plan-state.js'
import { parseDemandDispatches, runBoundDemandDispatch } from '@agentmux/demand/dispatch'
import { parseDemandProgressUpdates } from '@agentmux/demand/responsibility'
import { parseGoalApprovalObservation } from './goal-approval.js'
import { parseDemandParticipations, parseDemandCreationOrigin, parseGoalCloseoutHandoff, parseGoalDecisionAction, parseGoalDecisionRequests, assertGoalDecisionNotices } from '@agentmux/demand/goals'
import type { GoalDiscussionMode } from '@agentmux/demand'
import { parseDemandContentReferences } from '@agentmux/demand/content-references'
import { parseGoalResult } from '@agentmux/demand/goal-grounding'
import { parseGoalContinuationLoop, readGoalLoopSummary } from './continuous-progress-scheduler.js'
import { isPendingMessageOperation, parsePendingMessage } from './pending-message-control.js'
import { parseAcceptedGoalResults, parseAlignment, parseAlignmentProposal, currentGoalClosure, parseGoalClosure, parseGoalClosureRequest, parseGoalClosures, parseGoalWorkRound, parseGroundingProposal, parseUnknownGoalResults } from '@agentmux/demand/goals'
import { validateAgentPromptCondition } from './agent-prompt-condition.js'
import { parseBrowserResultReadInput, parseBrowserResultReadProjection } from './browser-result-read.js'
import { BROWSER_COMPLETION_UNAVAILABLE_WARNING, parseBrowserCompletionFacts } from './browser-completion-facts.js'
import {
  AGENTMUX_CONTROL_ERROR_CODES,
  AGENTMUX_CONTROL_REQUEST_TIMEOUT_MS,
  AGENTMUX_CONTROL_SCHEMA_VERSION,
  agentMuxControlTimeoutMs,
  isAgentMuxControlOperation,
  isAgentMuxExecutorAvailability,
  type AgentMuxArrangeMode,
  type AgentMuxBrowserRegion,
  type AgentMuxControlBrowserRunOutcome,
  type AgentMuxControlBrowserOperation,
  type AgentMuxControlBrowserReplayPlan,
  type AgentMuxControlBrowserEvent,
  type AgentMuxControlBrowserSubscribeRequest,
  type AgentMuxControlBrowserSubscription,
  type AgentMuxControlMetricsRequest,
  type AgentMuxControlHost,
  type AgentMuxControlErrorReceipt,
  type AgentMuxControlErrorCode,
  type AgentMuxControlExecutor,
  type AgentMuxControlProject,
  type AgentMuxControlActiveAgent,
  type AgentMuxControlReceipt,
  type AgentMuxControlRequest,
  type AgentMuxControlResult,
  type AgentMuxControlSettingEntry,
  type AgentMuxControlSettingIssue,
  type AgentMuxControlSettingsResourceRequest,
  type AgentMuxControlSettingsResourceKind,
  type AgentMuxControlSettingsResourceItem,
  type AgentMuxControlThemeIconCatalog,
  AGENTMUX_CONTROL_MAX_MESSAGE_BYTES,
  type AgentMuxControlDemandUpdateRequest,
  AGENTMUX_DEMAND_PRIORITIES,
  AGENTMUX_DEMAND_STATUSES,
  type AgentMuxDemandDecision,
  type AgentMuxDemand,
  type AgentMuxDemandPriority,
  type AgentMuxDemandStatus,
  type AgentMuxControlSuccessReceipt,
  type AgentMuxInspectedRegion,
  type AgentMuxOpenDestination,
  type AgentMuxRegion,
  type AgentMuxRegionAnchor,
  type AgentMuxRegionNeighbor,
  type AgentMuxRegionNeighbors,
  type AgentMuxTabAnchor,
  type AgentMuxTerminalRegion,
  type AgentMuxTerminalViewObservation
} from './control.js'
import { AgentMuxError, parseAgentMuxErrorData } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { parseMetricsObservation, type MetricsObservation, type MetricsSubscription } from './metrics.js'
import { parseStorageObservation } from './storage-observation.js'
import { parseAppMemoryEvidence } from './app-memory-evidence.js'
import { assertToolkitResultTarget, isToolkitOperation, parseToolkitRequest, parseToolkitResult } from './toolkit.js'
import { parseDesktopFocusRequest, parseDesktopFocusSuccessReceipt } from './desktop-focus-parser.js'
import { isBrowserTaskControlOperation, parseBrowserTaskControlPayload, parseBrowserTaskControlResult } from './browser-task-control.js'
import { parseBrowserOpenMismatch, parseBrowserControl, parseBrowserProfileRef, parseBrowserTarget, parseBrowserTargetsResult, parseBrowserReleaseReceipt } from './control-browser-targets.js'
import { isSpaceControlOperation, parseSpaceControlRequest, parseSpaceControlSuccessReceipt, spaceControlId, parseSurveyPageAdmission } from './space-control-parser.js'
import { parseGitOpenParams, parseGitOpenResult } from './public-rpc-git.js'
import { settingsResourceBudget, settingsResourceEnvelope, settingsResourceRecord, settingsResourceValue } from './settings-resource-json.js'
import { parseRemoteCoreInstallCheck, parseRemoteCoreInstallExpected, parseRemoteCoreInstallReceipt } from './remote-core-install-codec.js'
import { parseRemoteCoreUpgradeCheck, parseRemoteCoreUpgradeExpected, parseRemoteCoreUpgradeReceipt } from './remote-core-upgrade-codec.js'
import { isWorkbenchLayoutPreset } from './workbench-layout-preset.js'
import { parseMoteContextEvidenceTarget, parseMoteContextObservation } from './mote/context-observation.js'
import { parseClientNotificationsTarget, parseClientNotificationsObservation } from './client-notifications.js'
import { isSplitDirection } from './split-direction-ssot.js'

const MAX_MESSAGE_BYTES = AGENTMUX_CONTROL_MAX_MESSAGE_BYTES
const MAX_ID_BYTES = 512
const MAX_TAB_REGIONS = 64

function object(value: unknown, message: string, code: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AgentMuxError(message, code)
  return value as Record<string, unknown>
}

function goalOwnerCondition(value: unknown) {
  if (value === undefined) return {}
  const message = 'Expected the original Goal Runtime and storage namespace.'
  const owner = object(value, message, 'INVALID_CONTROL_REQUEST')
  if (Object.keys(owner).some(key => key !== 'runtimeId' && key !== 'namespace'))
    throw new AgentMuxError(message, 'INVALID_CONTROL_REQUEST')
  return { expectedOwner: { runtimeId: id(owner.runtimeId, message, 'INVALID_CONTROL_REQUEST'),
    namespace: id(owner.namespace, message, 'INVALID_CONTROL_REQUEST') } }
}

function id(value: unknown, message: string, code: string): string {
  // 纯空白与空串同罪，且判在**这一处**而不是某一条解析臂里：这个 helper 是全部 id 的必经之路
  // （requestId、regionId、browserId、operationId……），在一条臂上补判等于给别的臂留同一个洞。
  //
  // 为什么空白不是"看起来不好看"而是真缺陷：下游按 `input.id?.trim() || mint()` 消费一个 id 时，
  // `'  '` 会 trim 成空串从而落回铸造——调用方手上的 id 与记录里的那个不是同一个，而两边各自
  // 看起来都正常（MEMORY：读的 key 与写的 key 必须只判一次）。
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > MAX_ID_BYTES || /[\0\r\n]/u.test(value)) {
    throw new AgentMuxError(message, code)
  }
  return value
}

function identity(value: unknown, message: string, code: string): string {
  const result = id(value, message, code)
  if (result === 'self') throw new AgentMuxError(message, code)
  return result
}

function text(value: unknown, label: string, code = 'INVALID_CONTROL_REQUEST'): string {
  if (typeof value !== 'string' || Buffer.byteLength(value) > MAX_MESSAGE_BYTES) {
    throw new AgentMuxError(`${label} is invalid.`, code)
  }
  return value
}

function finiteNumber(value: unknown, message: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new AgentMuxError(message, 'CONTROL_PROTOCOL_ERROR')
  return value
}

function goalLoopDefinition(value: Record<string, unknown>): { intervalMs?: number; instruction?: string } {
  const { intervalMs, instruction } = value
  if (intervalMs !== undefined && (typeof intervalMs !== 'number' || !Number.isFinite(intervalMs) || intervalMs <= 0))
    throw new AgentMuxError('Use a positive Goal Loop interval.', 'INVALID_CONTROL_REQUEST')
  return { ...(typeof intervalMs === 'number' ? { intervalMs } : {}),
    ...(instruction === undefined ? {} : { instruction: text(instruction, 'Goal Loop instruction') }) }
}

function caller(value: unknown): { agentSessionId: string; capability?: string } {
  const source = object(value, 'Control caller is invalid.', 'INVALID_CONTROL_REQUEST')
  const agentSessionId = identity(source.agentSessionId, 'Control caller is invalid.', 'INVALID_CONTROL_REQUEST')
  if (source.capability !== undefined && (typeof source.capability !== 'string' || !source.capability.trim())) {
    throw new AgentMuxError('Control caller capability is invalid.', 'INVALID_CONTROL_REQUEST')
  }
  return { agentSessionId, ...(source.capability === undefined ? {} : { capability: source.capability }) }
}

function optionalCaller(value: unknown): { agentSessionId: string; capability?: string } | undefined {
  return value === undefined ? undefined : caller(value)
}

function regionAnchor(value: unknown): AgentMuxRegionAnchor {
  const source = object(value, 'Region anchor is invalid.', 'INVALID_CONTROL_REQUEST')
  if (source.kind === 'self') return { kind: 'self' }
  if (source.kind === 'region') return { kind: source.kind, regionId: identity(source.regionId, 'Region anchor is invalid.', 'INVALID_CONTROL_REQUEST'),
    ...(source.tabId === undefined ? {} : { tabId: identity(source.tabId, 'Region anchor Tab is invalid.', 'INVALID_CONTROL_REQUEST') }) }
  throw new AgentMuxError('Region anchor is invalid.', 'INVALID_CONTROL_REQUEST')
}

function tabAnchor(value: unknown): AgentMuxTabAnchor {
  const source = object(value, 'Tab anchor is invalid.', 'INVALID_CONTROL_REQUEST')
  if (source.kind === 'self') return { kind: 'self' }
  if (source.kind === 'tab') return { kind: source.kind, tabId: identity(source.tabId, 'Tab anchor is invalid.', 'INVALID_CONTROL_REQUEST') }
  throw new AgentMuxError('Tab anchor is invalid.', 'INVALID_CONTROL_REQUEST')
}

function sessionSelector(value: unknown): { kind: 'self' } | { kind: 'agent-session'; agentSessionId: string } {
  const source = object(value, 'Agent Session target is invalid.', 'INVALID_CONTROL_REQUEST')
  if (source.kind === 'self') return { kind: source.kind }
  if (source.kind === 'agent-session') {
    return {
      kind: source.kind,
      agentSessionId: identity(source.agentSessionId, 'Agent Session target is invalid.', 'INVALID_CONTROL_REQUEST')
    }
  }
  throw new AgentMuxError('Agent Session target is invalid.', 'INVALID_CONTROL_REQUEST')
}

function openDestination(value: unknown): AgentMuxOpenDestination {
  const source = object(value, 'Open destination is invalid.', 'INVALID_CONTROL_REQUEST')
  // 方向的合法性从 SPLIT_DIRECTIONS 派生（isSplitDirection），不再内联 `['left','right','up','down']`——
  // 那份手抄删一档不报错、无红测试（审计实测删 'up' 后 1203 条全绿）。谓词一并把 direction 收窄成
  // SplitDirection，省掉下面的 `as`。
  if (source.kind === 'split' && typeof source.direction === 'string' && isSplitDirection(source.direction)) {
    return { kind: source.kind, region: regionAnchor(source.region), direction: source.direction }
  }
  if (source.kind === 'new-tab') return { kind: source.kind, after: tabAnchor(source.after) }
  if (source.kind === 'launcher') return { kind: source.kind, regionId: identity(source.regionId, 'Open destination is invalid.', 'INVALID_CONTROL_REQUEST') }
  throw new AgentMuxError('Open destination is invalid.', 'INVALID_CONTROL_REQUEST')
}

function destinationUsesSelf(value: AgentMuxOpenDestination): boolean {
  return (value.kind === 'split' && value.region.kind === 'self') || (value.kind === 'new-tab' && value.after.kind === 'self')
}

function arrangeMode(value: unknown): AgentMuxArrangeMode {
  const source = object(value, 'Arrange mode is invalid.', 'INVALID_CONTROL_REQUEST')
  const preset = String(source.preset)
  if (source.kind === 'preset' && isWorkbenchLayoutPreset(preset)) {
    return { kind: source.kind, preset }
  }
  if (source.kind === 'balance' || source.kind === 'active-first') return { kind: source.kind }
  throw new AgentMuxError('Arrange mode is invalid.', 'INVALID_CONTROL_REQUEST')
}

function contentReferences(value: unknown) {
  try { return parseDemandContentReferences(value) } catch (error) {
    throw new AgentMuxError(error instanceof Error ? error.message : String(error), 'INVALID_CONTROL_REQUEST')
  }
}

function demandStatus(value: unknown): AgentMuxDemandStatus {
  if ((AGENTMUX_DEMAND_STATUSES as readonly unknown[]).includes(value)) return value as AgentMuxDemandStatus
  throw new AgentMuxError('Demand status is invalid.', 'INVALID_CONTROL_REQUEST')
}
function demandPriority(value: unknown): AgentMuxDemandPriority {
  if ((AGENTMUX_DEMAND_PRIORITIES as readonly unknown[]).includes(value)) return value as AgentMuxDemandPriority
  throw new AgentMuxError('Demand priority is invalid.', 'INVALID_CONTROL_REQUEST')
}
function arrayOfIds(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length > 128) throw new AgentMuxError(`${label} are invalid.`, 'INVALID_CONTROL_REQUEST')
  return value.map((item) => id(item, `${label} are invalid.`, 'INVALID_CONTROL_REQUEST'))
}

function parseControlProjects(value: unknown): AgentMuxControlProject[] {
  if (!Array.isArray(value)) throw new AgentMuxError('Control projects are invalid.', 'CONTROL_PROTOCOL_ERROR')
  return value.map((item) => {
    const source = object(item, 'Control project is invalid.', 'CONTROL_PROTOCOL_ERROR')
    return {
      projectId: spaceControlId(source.projectId, 'Control project id is invalid.', 'CONTROL_PROTOCOL_ERROR', true),
      name: text(source.name, 'Control project name', 'CONTROL_PROTOCOL_ERROR'),
      hostId: id(source.hostId, 'Control project host is invalid.', 'CONTROL_PROTOCOL_ERROR'),
      path: text(source.path, 'Control project path', 'CONTROL_PROTOCOL_ERROR'),
      kind: text(source.kind, 'Control project kind', 'CONTROL_PROTOCOL_ERROR'),
      repoPath: source.repoPath === null ? null : text(source.repoPath, 'Control project repo path', 'CONTROL_PROTOCOL_ERROR'),
      branch: source.branch === null ? null : text(source.branch, 'Control project branch', 'CONTROL_PROTOCOL_ERROR'),
      activeAgentSessionIds: arrayOfIds(source.activeAgentSessionIds, 'Control project Agent Session ids')
    }
  })
}

function parseControlActiveAgents(value: unknown): AgentMuxControlActiveAgent[] {
  if (!Array.isArray(value)) throw new AgentMuxError('Control active Agents are invalid.', 'CONTROL_PROTOCOL_ERROR')
  return value.map((item) => {
    const source = object(item, 'Control active Agent is invalid.', 'CONTROL_PROTOCOL_ERROR')
    const processState = source.processState
    if (processState !== 'running' && processState !== 'exited' && processState !== 'interrupted') throw new AgentMuxError('Control Agent process state is invalid.', 'CONTROL_PROTOCOL_ERROR')
    const status = source.status
    if (status !== 'active' && status !== 'idle' && status !== 'unknown') throw new AgentMuxError('Control Agent status is invalid.', 'CONTROL_PROTOCOL_ERROR')
    return {
      agentSessionId: id(source.agentSessionId, 'Control Agent Session id is invalid.', 'CONTROL_PROTOCOL_ERROR'),
      ...(source.promptCondition === undefined ? {} : { promptCondition: validateAgentPromptCondition(source.promptCondition) }),
      projectId: source.projectId === null ? null : spaceControlId(source.projectId, 'Control Agent project id is invalid.', 'CONTROL_PROTOCOL_ERROR', true),
      projectName: source.projectName === null ? null : text(source.projectName, 'Control Agent project name', 'CONTROL_PROTOCOL_ERROR'),
      workspacePath: text(source.workspacePath, 'Control Agent workspace path', 'CONTROL_PROTOCOL_ERROR'),
      providerId: id(source.providerId, 'Control Agent provider id is invalid.', 'CONTROL_PROTOCOL_ERROR'),
      executorId: id(source.executorId, 'Control Agent executor id is invalid.', 'CONTROL_PROTOCOL_ERROR'),
      processState,
      status,
      updatedAt: finiteNumber(source.updatedAt, 'Control Agent timestamp is invalid.')
    }
  })
}
function demandDecision(value: unknown): AgentMuxDemandDecision {
  const source = object(value, 'Demand decision is invalid.', 'INVALID_CONTROL_REQUEST')
  const candidates = Array.isArray(source.candidates) ? source.candidates.map((item) => {
    const candidate = object(item, 'Demand decision candidate is invalid.', 'INVALID_CONTROL_REQUEST')
    return { projectId: spaceControlId(candidate.projectId, 'Demand decision project is invalid.', 'INVALID_CONTROL_REQUEST', true), reason: text(candidate.reason, 'Demand decision reason') }
  }) : []
  const risk = source.risk
  if (risk !== 'low' && risk !== 'medium' && risk !== 'high' && risk !== 'unknown') throw new AgentMuxError('Demand decision risk is invalid.', 'INVALID_CONTROL_REQUEST')
  const confirmation = source.confirmation
  if (confirmation !== 'automatic' && confirmation !== 'user' && confirmation !== 'pending') throw new AgentMuxError('Demand decision confirmation is invalid.', 'INVALID_CONTROL_REQUEST')
  return {
    input: text(source.input, 'Demand decision input'), candidates,
    selectedProjectId: source.selectedProjectId === null ? null : spaceControlId(source.selectedProjectId, 'Demand decision project is invalid.', 'INVALID_CONTROL_REQUEST', true),
    risk, confirmation,
    wikiVersion: source.wikiVersion === null || source.wikiVersion === undefined ? null : id(source.wikiVersion, 'Demand decision Wiki version is invalid.', 'INVALID_CONTROL_REQUEST'),
    recordedAt: finiteNumber(source.recordedAt, 'Demand decision timestamp is invalid.'),
    sourceSessionId: source.sourceSessionId === null || source.sourceSessionId === undefined ? null : id(source.sourceSessionId, 'Demand decision Session is invalid.', 'INVALID_CONTROL_REQUEST')
  }
}

export function parseAgentMuxControlRequest(value: unknown): AgentMuxControlRequest {
  const source = object(value, 'Control request is invalid.', 'INVALID_CONTROL_REQUEST')
  const operation = Object.getOwnPropertyDescriptor(source, 'operation')
  if (operation && !('value' in operation)) throw new AgentMuxError('Control operation must be data.', 'INVALID_CONTROL_REQUEST')
  if (isSpaceControlOperation(operation?.value)) return parseSpaceControlRequest(source)
  if (isToolkitOperation(operation?.value)) return parseToolkitRequest(source)
  if (source.schemaVersion !== AGENTMUX_CONTROL_SCHEMA_VERSION) throw new AgentMuxError('Control request version is invalid.', 'INVALID_CONTROL_REQUEST')
  const requestId = id(source.requestId, 'Control request ID is invalid.', 'INVALID_CONTROL_REQUEST')
  if (!isAgentMuxControlOperation(source.operation)) throw new AgentMuxError('Control operation is invalid.', 'INVALID_CONTROL_REQUEST')
  // Toolkit was handled from its own data descriptor above. Reject inherited
  // or inconsistent operation facts and keep the shared parser's exhaustive narrowing.
  if (isToolkitOperation(source.operation)) throw new AgentMuxError('Toolkit operation must be declared as data.', 'INVALID_CONTROL_REQUEST')
  if (isPendingMessageOperation(source.operation)) {
    const code = 'INVALID_CONTROL_REQUEST'
    const fields = ['schemaVersion', 'requestId', 'operation', 'agentSessionId',
      ...(source.operation === 'message.pending.ls' ? ['closeoutRunId', 'closeout'] : ['pendingId']),
      ...(source.operation === 'message.pending.edit' ? ['expectedText', 'text'] :
        source.operation === 'message.pending.archive' || source.operation === 'message.pending.restore' ? ['expectedText'] : [])]
    settingsFields(source, fields, code)
    const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId,
      agentSessionId: identity(source.agentSessionId, 'Pending message Session ID is invalid.', code) }
    if (source.operation === 'message.pending.ls') {
      const runId = source.closeoutRunId === undefined ? undefined : identity(source.closeoutRunId, 'Original pending input Run ID is invalid.', code)
      const closeout = source.closeout === undefined ? undefined : rpcRecord(source.closeout, ['action', 'operationId'], code)
      if (closeout && (!runId || closeout.action !== 'admit' && closeout.action !== 'reconcile'))
        throw new AgentMuxError('Desktop closeout requires its original Run and known action.', code)
      return { ...base, operation: source.operation, ...(runId === undefined ? {} : { closeoutRunId: runId }),
        ...(closeout ? { closeout: { action: closeout.action as 'admit' | 'reconcile', operationId: identity(closeout.operationId, 'Original Stop operation ID is invalid.', code) } } : {}) }
    }
    const pendingId = identity(source.pendingId, 'Pending message ID is invalid.', code)
    if (source.operation === 'message.pending.send' || source.operation === 'message.pending.stop') return { ...base, operation: source.operation, pendingId }
    if (source.operation === 'message.pending.archive' || source.operation === 'message.pending.restore') {
      return { ...base, operation: source.operation, pendingId, expectedText: text(source.expectedText, 'Original message', code) }
    }
    const edited = text(source.text, 'Edited message', code)
    if (!edited.trim() || edited.includes('\0')) throw new AgentMuxError('Edited message is invalid.', code)
    return { ...base, operation: source.operation, pendingId, expectedText: text(source.expectedText, 'Original message', code), text: edited }
  }
  if (source.operation === 'metrics.allocations.capture' || source.operation === 'metrics.scene.capture' || source.operation === 'metrics.scene.inspect') {
    const keys = source.operation === 'metrics.scene.inspect' ? ['captureId'] : source.operation === 'metrics.scene.capture' ? ['target'] : ['target', 'durationMs']
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', ...keys], 'INVALID_CONTROL_REQUEST')
    const body = Object.fromEntries(keys.filter(k => source[k] !== undefined).map(k => [k, source[k]]))
    const input = source.operation === 'metrics.allocations.capture' ? parseRendererAllocationsInput(body) : source.operation === 'metrics.scene.capture' ? parseRendererSceneCaptureInput(body) : parseRendererSceneInspectInput(body)
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, ...input } as AgentMuxControlMetricsRequest
  }
  if (source.operation === 'metrics.trace.capture') {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'target', 'durationMs', 'purpose'], 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      ...parseRendererTraceInput({ target: source.target, durationMs: source.durationMs,
        ...(source.purpose === undefined ? {} : { purpose: source.purpose }) }) }
  }
  if (source.operation === 'metrics.animations.inspect') {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'target'], 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      ...parseRendererAnimationsInput({ target: source.target }) }
  }
  if (source.operation === 'metrics.storage.inspect') {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'refresh'], 'INVALID_CONTROL_REQUEST')
    if (Object.hasOwn(source, 'refresh') && typeof source.refresh !== 'boolean')
      throw new AgentMuxError('Storage refresh must be a boolean.', 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      ...(typeof source.refresh === 'boolean' ? { refresh: source.refresh } : {}) }
  }
  if (source.operation === 'metrics.cache.inspect' || source.operation === 'metrics.cache.reclaim') {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'target'], 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      ...parseRendererCacheInput({ target: source.target }) }
  }
  if (source.operation === 'metrics.memory.workers.inspect') {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'target'], 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      ...parseRendererWorkerMemoryInput({ target: source.target }) }
  }
  if (source.operation === 'metrics.memory.inspect') {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'target'], 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      ...parseRendererMemoryInput({ target: source.target }) }
  }
  if (source.operation === 'metrics.heap.capture') {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'target', 'captureId'], 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      ...parseRendererHeapSnapshotInput({ target: source.target, captureId: source.captureId }) }
  }
  if (source.operation === 'metrics.heap.inspect') {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'captureId'], 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      ...parseRendererHeapSnapshotInspectInput(source.captureId === undefined ? {} : { captureId: source.captureId }) }
  }
  if (source.operation === 'metrics.profile.capture') {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'target', 'durationMs'], 'INVALID_CONTROL_REQUEST')
    const input = parseRendererV8ProfileInput({ target: source.target, durationMs: source.durationMs })
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, ...input }
  }
  if (source.operation === 'metrics.get' || source.operation === 'metrics.watch' || source.operation === 'metrics.app-memory.inspect') {
    if (Object.keys(source).some(key => !['schemaVersion', 'requestId', 'operation'].includes(key))) {
      throw new AgentMuxError('Metrics queries take no data parameters.', 'INVALID_CONTROL_REQUEST')
    }
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation }
  }
  if (isBrowserProfileControlOperation(source.operation)) {
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ...parseBrowserProfileControlPayload(source, ['schemaVersion', 'requestId', 'operation']) }
  }
  if (source.operation === 'settings.browser.default.inspect' || source.operation === 'settings.browser.default.open-settings') {
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'operation'], 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation }
  }
  if (source.operation === 'diagnostics.crash-log.get' || source.operation === 'diagnostics.crash-log.reveal') {
    if (Object.keys(source).some(key => !['schemaVersion', 'requestId', 'operation'].includes(key))) {
      throw new AgentMuxError('Crash log diagnostics take no data parameters.', 'INVALID_CONTROL_REQUEST')
    }
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation }
  }
  if (isSettingsResourceOperation(source.operation)) return settingsResourceRequest(source)
  if (source.operation === 'settings.executors.refresh') {
    const code = 'INVALID_CONTROL_REQUEST'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'operation', 'executorId', 'hostId'], code)
    const executorId = text(source.executorId, 'Executor ID', code), hostId = text(source.hostId, 'Host ID', code)
    if (!executorId.length || !hostId.length) throw new AgentMuxError('Executor Refresh requires exact Executor and Host IDs.', code)
    const request = {
      schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
      requestId,
      operation: source.operation,
      executorId,
      hostId
    }
    settingsResourceBudget(request, code)
    return request
  }
  if (source.operation === 'settings.workspaces.migrate') {
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'operation', 'input'], 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, input: parseProjectMigrationInput(source.input) }
  }
  if (source.operation === 'settings.workspaces.add') {
    const code = 'INVALID_CONTROL_REQUEST'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'operation', 'input'], code)
    if (!Object.hasOwn(source, 'input')) throw new AgentMuxError('Workspace add input is required.', code)
    const request = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      input: settingsResourceRecord(source.input, code) }
    settingsResourceBudget(request, code)
    return request
  }
  if (source.operation === 'settings.hosts.install-check' || source.operation === 'settings.hosts.install' || source.operation === 'settings.hosts.install-inspect') {
    const code = 'INVALID_CONTROL_REQUEST'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'operation', 'id', ...(source.operation === 'settings.hosts.install' ? ['expected'] : [])], code)
    const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, id: text(source.id, 'Host ID', code) }
    return source.operation === 'settings.hosts.install' ? { ...base, operation: source.operation, expected: parseRemoteCoreInstallExpected(source.expected) }
      : { ...base, operation: source.operation }
  }
  if (source.operation === 'settings.hosts.upgrade' || source.operation === 'settings.hosts.upgrade-inspect' || source.operation === 'settings.hosts.upgrade-reconnect') {
    const code = 'INVALID_CONTROL_REQUEST'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'operation', 'id', ...(source.operation === 'settings.hosts.upgrade' ? ['expected'] : [])], code)
    const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, id: text(source.id, 'Host ID', code) }
    return source.operation === 'settings.hosts.upgrade' ? { ...base, operation: source.operation, expected: parseRemoteCoreUpgradeExpected(source.expected) }
      : { ...base, operation: source.operation }
  }
  if (source.operation === 'settings.hosts.create' || source.operation === 'settings.hosts.delete') {
    const code = 'INVALID_CONTROL_REQUEST', field = source.operation === 'settings.hosts.create' ? 'value' : 'expected'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'operation', 'id', field], code)
    const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, id: text(source.id, 'Host ID', code) }
    const request = source.operation === 'settings.hosts.create'
      ? { ...base, operation: source.operation, value: settingsResourceRecord(source.value, code) }
      : { ...base, operation: source.operation, expected: settingsResourceRecord(source.expected, code) }
    settingsResourceBudget(request, code)
    return request
  }
  if (source.operation === 'settings.hosts.update' || source.operation === 'settings.hosts.configure') {
    const code = 'INVALID_CONTROL_REQUEST'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'operation', 'id', 'expected', 'candidate'], code)
    const request = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      id: text(source.id, 'Host ID', code), expected: settingsResourceRecord(source.expected, code), candidate: settingsResourceRecord(source.candidate, code) }
    settingsResourceBudget(request, code)
    return request
  }
  if (source.operation === 'settings.hosts.list' || source.operation === 'settings.hosts.test' || source.operation === 'settings.hosts.upgrade-check') {
    const code = 'INVALID_CONTROL_REQUEST'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'operation', ...(source.operation !== 'settings.hosts.list' ? ['id', 'input'] : [])], code)
    const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId }
    if (source.operation === 'settings.hosts.list') return { ...base, operation: source.operation }
    if (Object.hasOwn(source, 'id') === Object.hasOwn(source, 'input')) throw new AgentMuxError('Host Test requires exactly one ID or input.', code)
    const request = Object.hasOwn(source, 'id')
      ? { ...base, operation: source.operation, id: text(source.id, 'Host ID', code) }
      : { ...base, operation: source.operation, input: settingsResourceRecord(source.input, code) }
    settingsResourceBudget(request, code)
    return request
  }
  if (source.operation === 'settings.browser.links.list' || source.operation === 'settings.browser.links.forget') {
    const code = 'INVALID_CONTROL_REQUEST'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'operation', ...(source.operation === 'settings.browser.links.forget' ? ['scheme'] : [])], code)
    if (source.operation === 'settings.browser.links.forget' && !Object.hasOwn(source, 'scheme')) throw new AgentMuxError('Browser link scheme is required.', code)
    const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId }
    const request = source.operation === 'settings.browser.links.list' ? { ...base, operation: source.operation }
      : { ...base, operation: source.operation, scheme: text(source.scheme, 'Browser link scheme', code) }
    settingsResourceBudget(request, code)
    return request
  }
  if (source.operation === 'focus.ls' || source.operation === 'focus.read' || source.operation === 'focus.agents') {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'input', 'source'], 'INVALID_CONTROL_REQUEST')
    const origin = source.source === undefined ? {} : { source: parseFocusSource(source.source, 'INVALID_CONTROL_REQUEST') }
    if (source.operation === 'focus.agents') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId,
      operation: source.operation, input: parseFocusParams(source.operation, source.input), ...origin }
    return source.operation === 'focus.ls'
      ? { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, input: parseFocusParams('focus.ls', source.input), ...origin }
      : { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, input: parseFocusParams('focus.read', source.input), ...origin }
  }
  if (source.operation === 'inspect.client') {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'conversation', 'browserRestore'], 'INVALID_CONTROL_REQUEST')
    const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation } as const
    if (source.browserRestore !== undefined) {
      if (source.browserRestore !== true || source.conversation !== undefined) {
        throw new AgentMuxError('Browser restore inspection requires browserRestore: true alone.', 'INVALID_CONTROL_REQUEST')
      }
      return { ...base, browserRestore: true }
    }
    return source.conversation === undefined ? base : { ...base, conversation: parseConversationConsumerQuery(source.conversation) }
  }
  if (source.operation === 'inspect.mote-context' || source.operation === 'inspect.notifications') {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'target', 'includeRaw', 'maxBytes'], 'INVALID_CONTROL_REQUEST')
    try {
      if (typeof source.includeRaw !== 'boolean' || !Number.isSafeInteger(source.maxBytes) ||
        (source.maxBytes as number) < 1 || (source.maxBytes as number) > 128 * 1024) throw new Error('Invalid bounds')
      if (source.operation === 'inspect.notifications') return {
        schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
        target: parseClientNotificationsTarget(source.target), includeRaw: source.includeRaw, maxBytes: source.maxBytes as number }
      return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
        target: parseMoteContextEvidenceTarget(source.target), includeRaw: source.includeRaw, maxBytes: source.maxBytes as number }
    } catch { throw new AgentMuxError('Client inspection request is invalid.', 'INVALID_CONTROL_REQUEST') }
  }
  if (source.operation === 'settings.get') {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'target'], 'INVALID_CONTROL_REQUEST')
    return {
      schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      ...(source.target === undefined ? {} : { target: text(source.target, 'Settings target') })
    }
  }
  if (source.operation === 'settings.set') {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'key', 'value'], 'INVALID_CONTROL_REQUEST')
    return {
      schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      key: text(source.key, 'Setting key'), value: text(source.value, 'Setting value')
    }
  }
  if (source.operation === 'inspect.tab') {
    const target = tabAnchor(source.target)
    const owner = optionalCaller(source.caller)
    if (target.kind === 'self' && !owner) throw new AgentMuxError('A self target requires a managed caller.', 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, target, ...(owner ? { caller: owner } : {}) }
  }
  if (source.operation === 'inspect.region') {
    const target = regionAnchor(source.target)
    const owner = optionalCaller(source.caller)
    if (target.kind === 'self' && !owner) throw new AgentMuxError('A self target requires a managed caller.', 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, target, ...(owner ? { caller: owner } : {}) }
  }
  if (source.operation === 'promote.region') {
    const target = regionAnchor(source.target)
    const owner = optionalCaller(source.caller)
    if (target.kind === 'self' && !owner) throw new AgentMuxError('A self target requires a managed caller.', 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, target, ...(owner ? { caller: owner } : {}) }
  }
  if (isSpaceControlOperation(source.operation)) return parseSpaceControlRequest(source)
  if (source.operation === 'open.git') {
    const { schemaVersion: _version, requestId: _requestId, operation: _operation, ...params } = source
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: 'open.git', ...parseGitOpenParams(params) }
  }
  if (source.operation === 'open.terminal' || source.operation === 'open.browser') {
    if (source.operation === 'open.browser' && source.survey !== undefined && source.survey !== true) {
      throw new AgentMuxError('Survey registration must be explicitly true when requested.', 'INVALID_CONTROL_REQUEST')
    }
    if (source.operation === 'open.browser' && source.mode !== undefined && source.mode !== 'normal' && source.mode !== 'private') {
      throw new AgentMuxError('Browser mode must be normal or private.', 'INVALID_CONTROL_REQUEST')
    }
    if (source.operation === 'open.browser' && source.capsuleId !== undefined && (!isObjectId(source.capsuleId) || source.mode === 'private')) {
      throw new AgentMuxError('A Capsule requires its exact object ID and an independent normal Browser container.', 'INVALID_CONTROL_REQUEST')
    }
    if (source.operation === 'open.browser' && source.profileId !== undefined && (source.mode === 'private' || source.capsuleId !== undefined)) {
      throw new AgentMuxError('A Browser Profile applies only to a normal page; a private page or a Capsule keeps its own storage.', 'INVALID_CONTROL_REQUEST')
    }
    const destination = openDestination(source.destination)
    const owner = optionalCaller(source.caller)
    if (destinationUsesSelf(destination) && !owner) throw new AgentMuxError('A self destination requires a managed caller.', 'INVALID_CONTROL_REQUEST')
    return source.operation === 'open.terminal'
      ? {
          schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
          requestId,
          operation: source.operation,
          ...(source.shellCommand === undefined ? {} : { shellCommand: text(source.shellCommand, 'Terminal shell command') }),
          destination,
          ...(owner ? { caller: owner } : {})
        }
      : {
          schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
          requestId,
          operation: source.operation,
          url: text(source.url, 'Browser URL'),
          ...(source.mode === undefined ? {} : { mode: source.mode as 'normal' | 'private' }),
          ...(source.capsuleId === undefined ? {} : { capsuleId: source.capsuleId as string }),
          ...(source.profileId === undefined ? {} : { profileId: identity(source.profileId, 'Browser Profile ID is invalid.', 'INVALID_CONTROL_REQUEST') }),
          ...(source.survey === true ? { survey: true as const } : {}),
          destination,
          ...(owner ? { caller: owner } : {})
        }
  }
  if (source.operation === 'list.agents') {
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation }
  }
  if (source.operation === 'list.projects' || source.operation === 'list.active-agents') {
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      ...(source.operation === 'list.active-agents' && source.agentSessionId !== undefined
        ? { agentSessionId: id(source.agentSessionId, 'Agent Session id is invalid.', 'INVALID_CONTROL_REQUEST') } : {}) }
  }
  if (source.operation === 'demand.list') {
    if (source.activity !== undefined && source.activity !== 'latest') throw new AgentMuxError('Unknown Goal activity list scope.', 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      ...(source.activity ? { activity: source.activity } : {}) }
  }
  if (isSettingsPreferenceMethod(source.operation)) return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, ...parseSettingsPreferenceParams(source.operation, Object.fromEntries(Object.entries(source).filter(([key]) => !['operation', 'schemaVersion', 'requestId'].includes(key)))) } as AgentMuxControlRequest
  if (source.operation === 'demand.activity.collection') {
    if (!Array.isArray(source.demandIds)) throw new AgentMuxError('Activity collection needs unique exact Goal IDs.', 'INVALID_CONTROL_REQUEST')
    const demandIds = source.demandIds.map(value => id(value, 'Activity Goal ID is invalid.', 'INVALID_CONTROL_REQUEST'))
    if (!demandIds.length || new Set(demandIds).size !== demandIds.length) throw new AgentMuxError('Activity collection needs unique exact Goal IDs.', 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, demandIds }
  }
  if (source.operation === 'demand.show') {
    const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation } as const
    if (source.link !== undefined) {
      if (source.demandId !== undefined || source.creationOperationId !== undefined || source.dispatchOperationId !== undefined || source.access !== undefined || source.activity !== undefined || source.expectedOwner !== undefined)
        throw new AgentMuxError('Use the exact Goal link on its own.', 'INVALID_CONTROL_REQUEST')
      const link = id(source.link, 'Goal link is invalid.', 'INVALID_CONTROL_REQUEST')
      try { parseGoalLink(link) } catch { throw new AgentMuxError('Supply the exact original Goal, plan or Ticket link.', 'INVALID_CONTROL_REQUEST') }
      return { ...base, link }
    }
    if (source.activity !== undefined && (source.activity !== 'latest' || source.creationOperationId !== undefined || source.dispatchOperationId !== undefined))
      throw new AgentMuxError('Latest activity applies to reading a Goal by ID.', 'INVALID_CONTROL_REQUEST')
    if (source.creationOperationId !== undefined) {
      if (source.demandId !== undefined || source.dispatchOperationId !== undefined || source.access !== undefined || source.expectedOwner !== undefined)
        throw new AgentMuxError('Choose the original creation operation or a Goal ID and optional Start receipt.', 'INVALID_CONTROL_REQUEST')
      return { ...base, creationOperationId: id(source.creationOperationId, 'Original Goal creation operation is invalid.', 'INVALID_CONTROL_REQUEST') }
    }
    return { ...base, demandId: id(source.demandId, 'Demand id is invalid.', 'INVALID_CONTROL_REQUEST'),
      ...goalOwnerCondition(source.expectedOwner),
      ...(source.activity ? { activity: source.activity } : {}),
      ...(source.dispatchOperationId === undefined ? {} : { dispatchOperationId: id(source.dispatchOperationId, 'Original Goal dispatch operation is invalid.', 'INVALID_CONTROL_REQUEST') }),
      ...(source.access === undefined ? {} : { access: parseGoalInspectionAccess(source.access) }) }
  }
  if (source.operation === 'demand.decision-log' || source.operation === 'demand.activity.inspect' || source.operation === 'demand.activity.read') {
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, demandId: id(source.demandId, 'Demand id is invalid.', 'INVALID_CONTROL_REQUEST') }
  }
  if (source.operation === 'demand.activity.append') {
    if (typeof source.kind !== 'string' || !source.kind.trim() || source.kind === 'name-change' || typeof source.message !== 'string' || !source.message.trim())
      throw new AgentMuxError('Activity needs its original kind and non-empty message; name changes belong to the title owner.', 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      demandId: id(source.demandId, 'Goal id is invalid.', 'INVALID_CONTROL_REQUEST'),
      kind: text(source.kind, 'Activity kind', 'INVALID_CONTROL_REQUEST'), message: text(source.message, 'Activity message', 'INVALID_CONTROL_REQUEST') }
  }
  if (source.operation === 'demand.link-session') {
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, demandId: id(source.demandId, 'Demand id is invalid.', 'INVALID_CONTROL_REQUEST'), sessionId: id(source.sessionId, 'Agent Session id is invalid.', 'INVALID_CONTROL_REQUEST') }
  }
  if (source.operation === 'demand.link-project') {
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, demandId: id(source.demandId, 'Demand id is invalid.', 'INVALID_CONTROL_REQUEST'), projectId: spaceControlId(source.projectId, 'Project id is invalid.', 'INVALID_CONTROL_REQUEST', true) }
  }
  if (['demand.create', 'demand.update', 'demand.assign', 'demand.handoff'].includes(String(source.operation))) {
    if (['assigneeExecutorId', 'executorId', 'participations', 'creationOrigin', 'requesterAsSupervisor', 'requesterParticipationId', 'supervisorDefaultPending'].some(key => Object.hasOwn(source, key))) throw new AgentMuxError('Goal assignment requires accurate Sessions; provenance is authored by the original host.', 'INVALID_CONTROL_REQUEST')
  }
  if (source.operation === 'demand.create') {
    if (['id', 'demandId', 'goalId'].some(key => Object.hasOwn(source, key)))
      throw new AgentMuxError('The original owner allocates Goal IDs. Supply an operation ID to look up this creation.', 'INVALID_CONTROL_REQUEST')
    const title = text(source.title, 'Demand title')
    const sessionIds = source.sessionIds === undefined ? undefined : parseGoalAgentReferences(source.sessionIds)
    return { ...(source.relationAccess === undefined ? {} : { relationAccess: parseGoalRelationAccesses(source.relationAccess) }),
      schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, title,
      ...(source.description === undefined ? {} : { description: text(source.description, 'Demand description') }),
      ...(source.projectId === undefined ? {} : { projectId: spaceControlId(source.projectId, 'Project id is invalid.', 'INVALID_CONTROL_REQUEST', true) }),
      ...(source.priority === undefined ? {} : { priority: demandPriority(source.priority) }),
      ...(source.status === undefined ? {} : { status: demandStatus(source.status) }),
      ...(sessionIds ? { sessionIds } : {}),
      ...(source.assigneeSessionIds === undefined ? {} : { assigneeSessionIds: parseGoalAgentReferences(source.assigneeSessionIds) }),
      ...(source.supervisorSessionId === undefined ? {} : { supervisorSessionId: source.supervisorSessionId === null ? null : parseGoalAgentReference(source.supervisorSessionId) }),
      ...(source.contentRefs === undefined ? {} : { contentRefs: contentReferences(source.contentRefs) }),
      ...(source.tags === undefined ? {} : { tags: arrayOfIds(source.tags, 'Goal tags') }),
      ...(source.plannedStartAt === undefined ? {} : { plannedStartAt: source.plannedStartAt === null ? null : finiteNumber(source.plannedStartAt, 'Goal planned start is invalid.') }),
      ...(source.targetAt === undefined ? {} : { targetAt: source.targetAt === null ? null : finiteNumber(source.targetAt, 'Goal target is invalid.') }),
      ...(source.parentDemandId === undefined ? {} : { parentDemandId: source.parentDemandId === null ? null : id(source.parentDemandId, 'Parent Goal is invalid.', 'INVALID_CONTROL_REQUEST') }),
      ...(source.phaseIndex === undefined ? {} : { phaseIndex: demandPhaseIndex(source.phaseIndex) }),
      ...(source.decision === undefined ? {} : { decision: demandDecision(source.decision) })
    }
  }
  if (source.operation === 'demand.update') {
    const patchSource = object(source.patch, 'Demand patch is invalid.', 'INVALID_CONTROL_REQUEST')
    const allowed = ['title', 'description', 'status', 'priority', 'projectId', 'projectName', 'assigneeSessionIds', 'supervisorSessionId', 'tags', 'plannedStartAt', 'targetAt', 'parentDemandId', 'phaseIndex', 'activityLog', 'sessionIds', 'contentRefs', 'alignment', 'grounding']
    if (Object.keys(patchSource).some(key => !allowed.includes(key))) throw new AgentMuxError('Goal patch contains unsupported or owner-authored fields.', 'INVALID_CONTROL_REQUEST')
    const patch: AgentMuxControlDemandUpdateRequest['patch'] = {}
    for (const key of ['revision', 'submissionId', 'confirmedAt', 'acceptedAt']) {
      if (key in patchSource) throw new AgentMuxError('Agent updates cannot supply acknowledgement fields.', 'INVALID_CONTROL_REQUEST')
    }
    try {
      if (patchSource.alignment !== undefined) patch.alignment = parseAlignmentProposal(patchSource.alignment)
      if (patchSource.grounding !== undefined) patch.grounding = parseGroundingProposal(patchSource.grounding)
    } catch (error) {
      throw new AgentMuxError(error instanceof Error ? error.message : String(error), 'INVALID_CONTROL_REQUEST')
    }
    if (patchSource.title !== undefined) patch.title = text(patchSource.title, 'Demand title')
    if (patchSource.description !== undefined) patch.description = text(patchSource.description, 'Demand description')
    if (patchSource.status !== undefined) patch.status = demandStatus(patchSource.status)
    if (patchSource.priority !== undefined) patch.priority = demandPriority(patchSource.priority)
    if (patchSource.projectId !== undefined) patch.projectId = patchSource.projectId === null ? null : spaceControlId(patchSource.projectId, 'Project id is invalid.', 'INVALID_CONTROL_REQUEST', true)
    if (patchSource.projectName !== undefined) patch.projectName = patchSource.projectName === null ? null : text(patchSource.projectName, 'Project name')
    if (patchSource.assigneeSessionIds !== undefined) patch.assigneeSessionIds = parseGoalAgentReferences(patchSource.assigneeSessionIds)
    if (Object.hasOwn(patchSource, 'supervisorSessionId')) patch.supervisorSessionId = patchSource.supervisorSessionId === null ? null : parseGoalAgentReference(patchSource.supervisorSessionId)
    if (patchSource.activityLog !== undefined) patch.activityLog = arrayOfIds(patchSource.activityLog, 'Goal activities')
    if (patchSource.tags !== undefined) patch.tags = Array.isArray(patchSource.tags) ? patchSource.tags.map((tag) => text(tag, 'Demand tag')) : (() => { throw new AgentMuxError('Demand tags are invalid.', 'INVALID_CONTROL_REQUEST') })()
    if (patchSource.plannedStartAt !== undefined) patch.plannedStartAt = patchSource.plannedStartAt === null ? null : finiteNumber(patchSource.plannedStartAt, 'Demand planned start timestamp is invalid.')
    if (patchSource.targetAt !== undefined) patch.targetAt = patchSource.targetAt === null ? null : finiteNumber(patchSource.targetAt, 'Demand target timestamp is invalid.')
    if (patchSource.parentDemandId !== undefined) patch.parentDemandId = patchSource.parentDemandId === null ? null : id(patchSource.parentDemandId, 'Parent Demand id is invalid.', 'INVALID_CONTROL_REQUEST')
    if (patchSource.phaseIndex !== undefined) patch.phaseIndex = demandPhaseIndex(patchSource.phaseIndex)
    if (patchSource.sessionIds !== undefined) patch.sessionIds = parseGoalAgentReferences(patchSource.sessionIds)
    if (patchSource.contentRefs !== undefined) patch.contentRefs = contentReferences(patchSource.contentRefs)
    if (source.expectedUpdatedAt !== undefined && (!Number.isSafeInteger(source.expectedUpdatedAt) || (source.expectedUpdatedAt as number) < 0)) throw new AgentMuxError('Expected Goal update timestamp is invalid.', 'INVALID_CONTROL_REQUEST')
    return { ...(source.relationAccess === undefined ? {} : { relationAccess: parseGoalRelationAccesses(source.relationAccess) }), schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, demandId: id(source.demandId, 'Demand id is invalid.', 'INVALID_CONTROL_REQUEST'), patch,
      ...(source.expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt: source.expectedUpdatedAt as number }), ...(source.decision === undefined ? {} : { decision: demandDecision(source.decision) }) }
  }
  if (source.operation === 'demand.patrol-all') {
    if (Object.keys(source).some(key => !['schemaVersion', 'requestId', 'operation', 'caller', 'executorId'].includes(key))) {
      throw new AgentMuxError('Global inspection accepts only its original operation identity and caller.', 'INVALID_CONTROL_REQUEST')
    }
    const owner = optionalCaller(source.caller)
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation,
      ...(owner ? { caller: owner } : {}), ...(source.executorId === undefined ? {} : { executorId: id(source.executorId, 'The explicit Agent choice is invalid.', 'INVALID_CONTROL_REQUEST') }) }
  }
  if (source.operation === 'demand.decision') {
    if (Object.keys(source).some(key => !['schemaVersion', 'requestId', 'operation', 'demandId', 'action', 'expectedOwner'].includes(key))) {
      throw new AgentMuxError('Unexpected Goal decision parameters.', 'INVALID_CONTROL_REQUEST')
    }
    try {
      return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, operation: source.operation, requestId,
        demandId: id(source.demandId, 'Goal id is invalid.', 'INVALID_CONTROL_REQUEST'), ...goalOwnerCondition(source.expectedOwner), action: parseGoalDecisionAction(source.action) }
    } catch (error) {
      throw new AgentMuxError(error instanceof Error ? error.message : 'Invalid Goal decision.', 'INVALID_CONTROL_REQUEST')
    }
  }
  if (source.operation === 'demand.close') {
    const { schemaVersion: _schema, operation, demandId, requestId: _request, ...params } = source
    try {
      const { operationId: _id, ...request } = parseGoalClosureRequest({ ...params, operationId: requestId })
      return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, operation, requestId, demandId: id(demandId, 'Goal id is invalid.', 'INVALID_CONTROL_REQUEST'), ...request }
    } catch (error) {
      throw new AgentMuxError(error instanceof Error ? error.message : 'Invalid Goal closure request.', 'INVALID_CONTROL_REQUEST')
    }
  }
  if (source.operation === 'demand.discuss' || source.operation === 'demand.confirm' || source.operation === 'demand.accept') {
    const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, demandId: id(source.demandId, 'Goal id is invalid.', 'INVALID_CONTROL_REQUEST') }
    if (source.operation === 'demand.discuss') {
      if (source.verificationTarget !== undefined) {
        if (source.mode !== 'grounding' || source.executorId !== undefined || source.initialExecutorId !== undefined || source.expectedCloseoutBasis !== undefined)
          throw new AgentMuxError('Only a verification request can select a verifier. Choose its target once.', 'INVALID_CONTROL_REQUEST')
        try { return { ...base, operation: source.operation, mode: 'grounding', verificationTarget: parseGoalVerificationTarget(source.verificationTarget) } }
        catch (error) { throw new AgentMuxError(error instanceof Error ? error.message : 'Invalid verifier.', 'INVALID_CONTROL_REQUEST') }
      }
      if (source.initialExecutorId !== undefined && (source.executorId !== undefined || source.mode === 'plan'))
        throw new AgentMuxError('Choose the first Mote Agent only when no explicit executor is required.', 'INVALID_CONTROL_REQUEST')
      const executorId = source.initialExecutorId !== undefined ? { initialExecutorId: id(source.initialExecutorId, 'The initial Agent choice is invalid.', 'INVALID_CONTROL_REQUEST') }
        : source.executorId === undefined ? {} : { executorId: id(source.executorId, 'The explicit Agent choice is invalid.', 'INVALID_CONTROL_REQUEST') }
      if (source.mode === 'closeout') return { ...base, ...executorId, operation: source.operation, mode: 'closeout',
        expectedCloseoutBasis: id(source.expectedCloseoutBasis, 'Closeout handoff requires the original Goal basis.', 'INVALID_CONTROL_REQUEST') }
      if (source.expectedCloseoutBasis !== undefined) throw new AgentMuxError('A closeout basis requires a closeout handoff.', 'INVALID_CONTROL_REQUEST')
      if (!['open', 'grill', 'grounding', 'plan'].includes(source.mode as string)) throw new AgentMuxError('Goal discussion mode is invalid.', 'INVALID_CONTROL_REQUEST')
      return { ...base, ...executorId, operation: source.operation, mode: source.mode as Exclude<GoalDiscussionMode, 'closeout'> }
    }
    const revision = source.operation === 'demand.confirm' ? source.expectedRevision : source.expectedAlignmentRevision
    if (!Number.isSafeInteger(revision) || (revision as number) < 1) throw new AgentMuxError('The exact positive Goal alignment revision is required.', 'INVALID_CONTROL_REQUEST')
    if (source.operation === 'demand.confirm') {
      let continueWith: ReturnType<typeof parseGoalConfirmationRecipient> | undefined
      if (source.continueWith !== undefined) {
        try { continueWith = parseGoalConfirmationRecipient(source.continueWith) }
        catch { throw new AgentMuxError('Goal continuation requires the exact Supervisor Host and Agent Session.', 'INVALID_CONTROL_REQUEST') }
      }
      return { ...base, operation: source.operation, expectedRevision: revision as number, ...(continueWith ? { continueWith } : {}) }
    }
    if (typeof source.acceptGaps !== 'boolean') throw new AgentMuxError('Result gaps require an explicit acceptance choice.', 'INVALID_CONTROL_REQUEST')
    if (source.finish !== undefined && typeof source.finish !== 'boolean') throw new AgentMuxError('Finishing a Goal requires an explicit boolean choice.', 'INVALID_CONTROL_REQUEST')
    let expectedWorkRound: number | undefined
    try {
      if (source.finish === true) expectedWorkRound = parseGoalWorkRound(source.expectedWorkRound)
      else if (source.expectedWorkRound !== undefined) throw new Error('A work round applies to an explicit finish.')
    } catch (error) { throw new AgentMuxError((error as Error).message, 'INVALID_CONTROL_REQUEST') }
    let unknownResults: ReturnType<typeof parseUnknownGoalResults> | undefined
    if (source.unknownResults !== undefined) {
      if (source.finish !== true) throw new AgentMuxError('An unknown result disposition requires explicitly finishing this Goal.', 'INVALID_CONTROL_REQUEST')
      try { unknownResults = parseUnknownGoalResults(source.unknownResults) }
      catch (error) { throw new AgentMuxError(error instanceof Error ? error.message : 'Invalid unknown result disposition.', 'INVALID_CONTROL_REQUEST') }
    }
    if (source.handoffOperationId !== undefined && (source.finish !== true || source.acceptGaps || unknownResults))
      throw new AgentMuxError('A delegated finish requires an explicit finish and a fully verified result.', 'INVALID_CONTROL_REQUEST')
    const handoffOperationId = source.handoffOperationId === undefined ? {} : { handoffOperationId: id(source.handoffOperationId, 'The original closeout handoff operation is required.', 'INVALID_CONTROL_REQUEST') }
    return { ...base, operation: source.operation, expectedAlignmentRevision: revision as number, expectedSubmissionId: id(source.expectedSubmissionId, 'Goal submission id is invalid.', 'INVALID_CONTROL_REQUEST'), acceptGaps: source.acceptGaps, ...(source.finish === undefined ? {} : { finish: source.finish }), ...(expectedWorkRound === undefined ? {} : { expectedWorkRound }), ...(unknownResults ? { unknownResults } : {}), ...handoffOperationId }
  }
  if (source.operation === 'demand.assign') {
    if (typeof source.start !== 'boolean') throw new AgentMuxError('Demand assignment start flag is invalid.', 'INVALID_CONTROL_REQUEST')
    return { ...(source.relationAccess === undefined ? {} : { relationAccess: parseGoalRelationAccesses(source.relationAccess) }), schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, ...optionalInputEpoch(source.inputEpoch), requestId, operation: source.operation, demandId: id(source.demandId, 'Demand id is invalid.', 'INVALID_CONTROL_REQUEST'), ...(source.projectId === undefined ? {} : { projectId: source.projectId === null ? null : spaceControlId(source.projectId, 'Project id is invalid.', 'INVALID_CONTROL_REQUEST', true) }), ...(source.assigneeSessionIds === undefined ? {} : { assigneeSessionIds: parseGoalAgentReferences(source.assigneeSessionIds) }), ...(source.supervisorSessionId === undefined ? {} : { supervisorSessionId: source.supervisorSessionId === null ? null : parseGoalAgentReference(source.supervisorSessionId) }), ...(source.expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt: finiteNumber(source.expectedUpdatedAt, 'Expected Goal version is invalid.') }), ...(source.sessionId === undefined ? {} : { sessionId: id(source.sessionId, 'Agent Session id is invalid.', 'INVALID_CONTROL_REQUEST') }), start: source.start }
  }
  if (source.operation === 'demand.start') {
    if (source.agentReference !== undefined || source.access !== undefined || source.resumeOriginal !== undefined) {
      const agentReference = parseGoalAgentReference(source.agentReference)
      if (typeof agentReference === 'string' || source.sessionId !== undefined || source.continuation !== undefined || source.resumeOriginal !== undefined && source.resumeOriginal !== true)
        throw new AgentMuxError('A qualified finite Start requires its exact Source reference and access, separately from a legacy Session or continuation.', 'INVALID_CONTROL_REQUEST')
      if (source.expectedUpdatedAt !== undefined && (!Number.isSafeInteger(source.expectedUpdatedAt) || Number(source.expectedUpdatedAt) < 0)) throw new AgentMuxError('Expected Goal version is invalid.', 'INVALID_CONTROL_REQUEST')
      const caller = optionalCaller(source.caller)
      return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, ...optionalInputEpoch(source.inputEpoch), requestId, operation: source.operation, demandId: id(source.demandId, 'Demand id is invalid.', 'INVALID_CONTROL_REQUEST'),
        agentReference, access: parseGoalQualifiedAccess(source.access), ...(source.resumeOriginal === true ? { resumeOriginal: true } : {}),
        ...(source.expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt: Number(source.expectedUpdatedAt) }), ...(caller ? { caller } : {}) }
    }
    let continuation: NonNullable<Extract<AgentMuxControlRequest, { operation: 'demand.start' }>['continuation']> | undefined
    if (source.continuation !== undefined) {
      const c = object(source.continuation, 'Goal continuation is invalid.', 'INVALID_CONTROL_REQUEST')
      if (Object.keys(c).some(key => !['intervalMs', 'instruction', 'alignmentRevision'].includes(key)) || !Number.isSafeInteger(c.alignmentRevision) || (c.alignmentRevision as number) < 1 || source.sessionId === undefined) throw new AgentMuxError('Goal Loop needs the exact Supervisor and confirmed alignment revision.', 'INVALID_CONTROL_REQUEST')
      continuation = { alignmentRevision: c.alignmentRevision as number, ...goalLoopDefinition(c) }
    }
    const owner = optionalCaller(source.caller)
    if (source.expectedUpdatedAt !== undefined && (!Number.isSafeInteger(source.expectedUpdatedAt) || (source.expectedUpdatedAt as number) < 0)) throw new AgentMuxError('Expected Goal version is invalid.', 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, ...optionalInputEpoch(source.inputEpoch), requestId, operation: source.operation, ...(source.expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt: source.expectedUpdatedAt as number }), demandId: id(source.demandId, 'Demand id is invalid.', 'INVALID_CONTROL_REQUEST'), ...(source.sessionId === undefined ? {} : { sessionId: id(source.sessionId, 'Agent Session id is invalid.', 'INVALID_CONTROL_REQUEST') }), ...(continuation ? { continuation } : {}), ...(owner ? { caller: owner } : {}) }
  }
  if (source.operation === 'demand.continuation-action') {
    if (!['pause', 'resume', 'stop', 'check', 'update'].includes(source.action as string) || !Number.isSafeInteger(source.expectedRevision) || (source.expectedRevision as number) < 1) throw new AgentMuxError('Goal continuation action or revision is invalid.', 'INVALID_CONTROL_REQUEST')
    const owner = optionalCaller(source.caller)
    const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, demandId: id(source.demandId, 'Goal id is invalid.', 'INVALID_CONTROL_REQUEST'), loopId: id(source.loopId, 'Loop id is invalid.', 'INVALID_CONTROL_REQUEST'), expectedRevision: source.expectedRevision as number, ...(owner ? { caller: owner } : {}) } as const
    if (source.action === 'update') {
      const fields = object(source.definition, 'Goal Loop update requires its definition.', 'INVALID_CONTROL_REQUEST')
      const definition = goalLoopDefinition(fields)
      if (!Object.keys(definition).length || Object.keys(definition).length !== Object.keys(fields).length) throw new AgentMuxError('Change the Goal Loop interval or instruction.', 'INVALID_CONTROL_REQUEST')
      return { ...base, action: 'update', definition }
    }
    if (source.definition !== undefined) throw new AgentMuxError('Only update takes a Goal Loop definition.', 'INVALID_CONTROL_REQUEST')
    return { ...base, action: source.action as 'pause' | 'resume' | 'stop' | 'check' }
  }
  if (source.operation === 'demand.handoff') {
    return { ...(source.relationAccess === undefined ? {} : { relationAccess: parseGoalRelationAccesses(source.relationAccess) }), schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, demandId: id(source.demandId, 'Demand id is invalid.', 'INVALID_CONTROL_REQUEST'), ...(source.assigneeSessionIds === undefined ? {} : { assigneeSessionIds: parseGoalAgentReferences(source.assigneeSessionIds) }), ...(source.supervisorSessionId === undefined ? {} : { supervisorSessionId: source.supervisorSessionId === null ? null : parseGoalAgentReference(source.supervisorSessionId) }), ...(source.expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt: finiteNumber(source.expectedUpdatedAt, 'Expected Goal version is invalid.') }), ...(source.sessionId === undefined ? {} : { sessionId: id(source.sessionId, 'Agent Session id is invalid.', 'INVALID_CONTROL_REQUEST') }) }
  }
  if (source.operation === 'demand.delete') {
    if (source.confirmation !== 'delete') throw new AgentMuxError('Demand deletion requires explicit confirmation.', 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, demandId: id(source.demandId, 'Demand id is invalid.', 'INVALID_CONTROL_REQUEST'),
      ...goalOwnerCondition(source.expectedOwner), confirmation: 'delete' }
  }
  if (source.operation === 'arrange') {
    const target = tabAnchor(source.target)
    const owner = optionalCaller(source.caller)
    if (target.kind === 'self' && !owner) throw new AgentMuxError('A self target requires a managed caller.', 'INVALID_CONTROL_REQUEST')
    return {
      schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
      requestId,
      operation: source.operation,
      target,
      mode: arrangeMode(source.mode),
      ...(owner ? { caller: owner } : {})
    }
  }
  if (source.operation === 'stop') {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'target', 'caller', 'expectedRun'], 'INVALID_CONTROL_REQUEST')
    const owner = optionalCaller(source.caller)
    if (source.expectedRun !== undefined) {
      const target = rpcRecord(source.target, ['kind', 'agentSessionId']), run = rpcRecord(source.expectedRun, ['runId'])
      if (target.kind !== 'agent-run') throw new AgentMuxError('An exact Stop uses the agent-run target; a current Session target cannot silently consume a Run fence.', 'INVALID_CONTROL_REQUEST')
      return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: 'stop',
        target: { kind: 'agent-run', agentSessionId: identity(target.agentSessionId, 'Keep the exact original Agent Session ID.', 'INVALID_CONTROL_REQUEST') },
        expectedRun: { runId: identity(run.runId, 'Keep the original Stop Run identity.', 'INVALID_CONTROL_REQUEST') }, ...(owner ? { caller: owner } : {}) }
    }
    const target = sessionSelector(source.target)
    if (target.kind === 'self' && !owner) throw new AgentMuxError('A self target requires a managed caller.', 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: 'stop', target, ...(owner ? { caller: owner } : {}) }
  }
  if (source.operation === 'interrupt' && (source.expectedRun !== undefined || source.promptOperationId !== undefined)) {
    settingsFields(source, ['schemaVersion', 'requestId', 'operation', 'target', 'caller', 'expectedRun', 'promptOperationId'], 'INVALID_CONTROL_REQUEST')
    const target = object(source.target, 'The original interrupt target is invalid.', 'INVALID_CONTROL_REQUEST')
    const run = object(source.expectedRun, 'The original interrupt Run is invalid.', 'INVALID_CONTROL_REQUEST')
    settingsFields(target, ['kind', 'agentSessionId'], 'INVALID_CONTROL_REQUEST')
    settingsFields(run, ['runId'], 'INVALID_CONTROL_REQUEST')
    if (target.kind !== 'agent-run') throw new AgentMuxError('Prompt cancellation requires an exact Agent Session and Run.', 'INVALID_CONTROL_REQUEST')
    const owner = optionalCaller(source.caller)
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: 'interrupt',
      target: { kind: 'agent-run', agentSessionId: identity(target.agentSessionId, 'Keep the original Agent Session ID.', 'INVALID_CONTROL_REQUEST') },
      expectedRun: { runId: identity(run.runId, 'Keep the original interrupt Run identity.', 'INVALID_CONTROL_REQUEST') },
      promptOperationId: identity(source.promptOperationId, 'Keep the original prompt operation identity.', 'INVALID_CONTROL_REQUEST'),
      ...(owner ? { caller: owner } : {}) }
  }
  if (source.operation === 'interrupt' || source.operation === 'resume') {
    const target = sessionSelector(source.target), owner = optionalCaller(source.caller)
    if (target.kind === 'self' && !owner) throw new AgentMuxError('A self target requires a managed caller.', 'INVALID_CONTROL_REQUEST')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, target,
      ...(source.operation === 'resume' ? { ...optionalInputEpoch(source.inputEpoch), text: source.text === undefined ? '' : text(source.text, 'Resume text') } : {}), ...(owner ? { caller: owner } : {}) } as AgentMuxControlRequest
  }
  if (source.operation === 'focus') return parseDesktopFocusRequest(source)
  if (source.operation === 'browser.create' || source.operation === 'browser.close') {
    const create = source.operation === 'browser.create'
    settingsFields(source, ['schemaVersion','requestId','operation','operationId','caller', ...(create ? ['url'] : ['browserId','navigationId'])], 'INVALID_CONTROL_REQUEST')
    const owner = optionalCaller(source.caller)
    const common = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId,
      operationId: identity(source.operationId, 'Browser lifecycle requires its original operation identity.', 'INVALID_CONTROL_REQUEST'), ...(owner ? { caller: owner } : {}) }
    if (create) {
      const url = text(source.url, 'Browser URL is invalid.', 'INVALID_CONTROL_REQUEST')
      try { if (!['http:', 'https:', 'about:'].includes(new URL(url).protocol)) throw new Error() }
      catch { throw new AgentMuxError('Browser create requires an HTTP(S) or about URL.', 'INVALID_CONTROL_REQUEST') }
      return { ...common, operation: 'browser.create', url }
    }
    return { ...common, operation: 'browser.close', browserId: identity(source.browserId, 'Browser identity is invalid.', 'INVALID_CONTROL_REQUEST'),
      navigationId: identity(source.navigationId, 'Browser document identity is invalid.', 'INVALID_CONTROL_REQUEST') }
  }
  if (source.operation === 'browser.restore') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId,
    operation: source.operation, browserId: id(source.browserId, 'Browser identity is invalid.', 'INVALID_CONTROL_REQUEST') }
  if (source.operation === 'browser.release') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId,
    operation: source.operation, browserId: id(source.browserId, 'Browser identity is invalid.', 'INVALID_CONTROL_REQUEST'),
    navigationId: id(source.navigationId, 'Browser navigation identity is invalid.', 'INVALID_CONTROL_REQUEST') }
  if (source.operation === 'browser.agent-workspace.prepare') {
    const { operation: _, schemaVersion: _schema, requestId: _request, ...params } = source
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, operation: source.operation, ...parseBrowserAgentWorkspaceParams(params) }
  }
  if (source.operation === 'browser.targets') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId,
    operation: source.operation, ...(source.workspaceId === undefined ? {} : { workspaceId: id(source.workspaceId, 'Browser Workspace is invalid.', 'INVALID_CONTROL_REQUEST') }) }
  if (isBrowserTaskControlOperation(source.operation)) {
    const { caller: rawCaller, ...payload } = source
    const owner = optionalCaller(rawCaller)
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ...parseBrowserTaskControlPayload(payload), ...(owner ? { caller: owner } : {}) }
  }
  if (source.operation === 'browser.run') {
    // caller 是可选的：CLI 直接发一条也合法（那时没有 managed caller）。没有 self 语义，所以不像别的
    // 操作那样需要"self 必须配 caller"那道闸——browserId 永远是显式的。
    const owner = optionalCaller(source.caller)
    // 走 text 而不是 id：程序是多行的，`id` 会因为换行直接拒掉。上限同样是 MAX_MESSAGE_BYTES——
    // 一段 256KB 的调试程序已经远超任何合理规模，再大应该写成文件。
    const code = typeof source.code === 'string' ? text(source.code, 'Browser script') : parseBrowserScreenshot(source.code)
    // **空程序在协议层就拒，不在 CLI 里。** 放它过去的话，回执是一份「跑完了、什么都没发生」的成功，
    // 与真的跑完一段什么都不做的程序在回执上完全无法区分（AGENTS.md《健康能力与未知状态》）。
    // 规则住在这一层，CLI、编辑器、将来任何直连客户端就都经同一条；写在 CLI 里的话，只有走 CLI
    // 那一条路被拦住，别的客户端照旧拿到那次不确定的成功。空白不算内容，所以判的是 trim 之后。
    if (typeof code === 'string' && code.trim() === '') {
      // 文案要对**两种调用方**都可执行，因为这一层两种都服务：走 CLI 的人忘了接管道，直连协议的
      // 客户端把 `code` 设成了空串。给一种人看得懂的话，另一种人就只能猜——所以一句话点两条路。
      throw new AgentMuxError(
        'Browser script is empty. Pipe it in, for example: amux browser run --browser <id> < script.js — or set `code` to the program text.',
        'INVALID_CONTROL_REQUEST'
      )
    }
    return {
      schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
      requestId,
      operation: source.operation,
      browserId: identity(source.browserId, 'Browser target is invalid.', 'INVALID_CONTROL_REQUEST'),
      code,
      // 调用方给的 identity（可选）。给了就用它，因为「在飞期间凭 id 查询/取消」要求调用方在请求发出去
      // 之前就知道这个 id——一问一答的 framing 下，主进程铸的 id 只能随终局回执露出，那时已无可取消。
      // 走 identity() 与 browser.stop / browser.operation 那两条同一条判据：三处读同一个 id，
      // 校验必须只有一份，否则「发得进去但查不出来」这种分岔会静默存在。
      ...(source.operationId === undefined
        ? {}
        : { operationId: identity(source.operationId, 'Browser operation id is invalid.', 'INVALID_CONTROL_REQUEST') }),
      ...(owner ? { caller: owner } : {})
    }
  }
  if (source.operation === 'browser.history') {
    return {
      schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
      requestId,
      operation: source.operation,
      ...(source.browserId === undefined ? {} : { browserId: identity(source.browserId, 'Browser target is invalid.', 'INVALID_CONTROL_REQUEST') })
    }
  }
  if (source.operation === 'browser.replay') {
    const owner = optionalCaller(source.caller)
    const mode = source.mode === undefined ? 'run' : source.mode
    if (mode !== 'preview' && mode !== 'step' && mode !== 'run') {
      throw new AgentMuxError('Browser replay mode is invalid.', 'INVALID_CONTROL_REQUEST')
    }
    // step 的校验**只在这一处**。此前 CLI（agentmux.ts）也用正则各判一遍、拿自己的
    // `INVALID_CLI_ARGUMENT` 拒同一个输入，于是同一个非法 step 经两条路得到两个错误码——机读侧
    // 分不出「这是我给错了」还是「命令打错了」。CLI 现在只做 flag 形状解析（字符串转数字），
    // 取值合法性归这里。
    //
    // 一次判完，不先过 `finiteNumber`：`Number.isInteger` 对 NaN / Infinity 同样为 false，
    // 分两步只会让「非数字」落到 CONTROL_PROTOCOL_ERROR 而「0」落到 INVALID_CONTROL_REQUEST——
    // 同一件事（你给的 step 不能用）长出两个码。
    const step = source.step === undefined ? undefined : source.step
    if (step !== undefined && (typeof step !== 'number' || !Number.isInteger(step) || step < 1)) {
      throw new AgentMuxError('Browser replay step is invalid. It must be a whole number, 1 or greater.', 'INVALID_CONTROL_REQUEST')
    }
    if (mode === 'step' && step === undefined) {
      throw new AgentMuxError('Browser replay step is required for step mode.', 'INVALID_CONTROL_REQUEST')
    }
    return {
      schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
      requestId,
      operation: source.operation,
      browserId: identity(source.browserId, 'Browser target is invalid.', 'INVALID_CONTROL_REQUEST'),
      operationId: identity(source.operationId, 'Browser operation id is invalid.', 'INVALID_CONTROL_REQUEST'),
      mode,
      ...(step === undefined ? {} : { step }),
      ...(owner ? { caller: owner } : {})
    }
  }
  if (source.operation === 'browser.stop') {
    const owner = optionalCaller(source.caller)
    return {
      schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
      requestId,
      operation: source.operation,
      // 没有 browserId：id 本身定位到那一个操作。走 identity() 而不是 text()：id 是一个标识符，
      // 换行和空白在里面没有意义，而 `self` 这类保留选择器同样要被拒——没有哪个操作叫 self。
      operationId: identity(source.operationId, 'Browser operation id is invalid.', 'INVALID_CONTROL_REQUEST'),
      ...(owner ? { caller: owner } : {})
    }
  }
  if (source.operation === 'browser.operation') {
    const resultRead = source.resultRead === undefined ? undefined : parseBrowserResultReadInput(source.resultRead)
    return {
      schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
      requestId,
      operation: source.operation,
      operationId: identity(source.operationId, 'Browser operation id is invalid.', 'INVALID_CONTROL_REQUEST'),
      ...(resultRead ? { resultRead } : {})
    }
  }
  if (source.operation === 'browser.subscribe') {
    // 游标判在这一层，不在承载方：一个负数或小数序号根本不可能对应任何一条事件，让它穿过去的结果是
    // 承载方拿它做比较，于是「从头开始发」和「什么都不发」取决于那边碰巧怎么写比较符——同一个非法
    // 输入在两个实现上给出两种行为。`0` 是合法的（等于"从第一条开始"），所以判的是负与非整数。
    const cursor = source.afterSequence
    if (cursor !== undefined && (typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor < 0)) {
      throw new AgentMuxError('Browser subscribe cursor is invalid.', 'INVALID_CONTROL_REQUEST')
    }
    return {
      schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
      requestId,
      operation: source.operation,
      operationId: identity(source.operationId, 'Browser operation id is invalid.', 'INVALID_CONTROL_REQUEST'),
      ...(cursor === undefined ? {} : { afterSequence: cursor })
    }
  }
  // 穷尽出口。此前 focus 是这条 if 链**没有条件的尾巴**，于是第 14 个操作（已过 membership 闸，因为它
  // 在联合里）会一路落到这里，被当成 focus 解析——回执里的 operation 被静默改写成 'focus'，调用方收到
  // 一份它没请求过的操作的回执。实测过：临时加一个 `probe.fake`（类型 + 联合臂 + 预算键，不加解析臂），
  // core tsc 只在两处**测试锚点**报 TS2741，生产代码一行不报，而
  // `parseAgentMuxControlRequest({operation:'probe.fake', target:{kind:'tab',tabId:'tab-1'}})`
  // 返回 `{"operation":"focus","target":{"kind":"tab","tabId":"tab-1"}}`。
  // 换成 `never` 参数后，同样的遗漏在**生产代码**里就是 TS2345，作者当场就得处理。
  return assertUnhandledOperation(source.operation)
}

/**
 * 控制请求解析的穷尽出口。参数是 `never`：上面的 if 链收窄完所有操作后，能走到这里的只剩空集；
 * 一旦联合多出一个没被处理的成员，它就不是 `never` 了，调用点 TS2345。
 * 运行时的 throw 是兜底——今天不可达，但线上收到一份类型之外的请求时，响亮失败好过静默当成别的操作。
 */
function assertUnhandledOperation(operation: never): never {
  throw new AgentMuxError(`Control operation is not handled: ${String(operation)}`, 'INVALID_CONTROL_REQUEST')
}

function normalized(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new AgentMuxError('Control Region bounds are invalid.', 'CONTROL_PROTOCOL_ERROR')
  return value
}

/**
 * 方向邻居的线上解析。
 *
 * 三种 kind 各自只带自己那一个地址字段，多余的字段一律不透传——邻居答案会被 Agent 直接当作
 * 地址喂回 focus/send，放行未经校验的字段等于放行一个没人验证过的寻址目标。
 */
function parseNeighbor(value: unknown): AgentMuxRegionNeighbor {
  const source = object(value, 'Control Region neighbors are invalid.', 'CONTROL_PROTOCOL_ERROR')
  if (source.kind === 'none') return { kind: 'none' }
  if (source.kind === 'region') return { kind: 'region', regionId: identity(source.regionId, 'Control Region neighbors are invalid.', 'CONTROL_PROTOCOL_ERROR') }
  if (source.kind === 'tab') return { kind: 'tab', tabId: identity(source.tabId, 'Control Region neighbors are invalid.', 'CONTROL_PROTOCOL_ERROR') }
  throw new AgentMuxError('Control Region neighbors are invalid.', 'CONTROL_PROTOCOL_ERROR')
}

function parseNeighbors(value: unknown): AgentMuxRegionNeighbors {
  const source = object(value, 'Control Region neighbors are invalid.', 'CONTROL_PROTOCOL_ERROR')
  const neighbors = {
    left: parseNeighbor(source.left),
    right: parseNeighbor(source.right),
    up: parseNeighbor(source.up),
    down: parseNeighbor(source.down)
  }
  // up/down 落到 Tab 是**语义错误**而不是取值错误：Tab 条没有上下。放行它，Agent 会以为
  // 自己拿到了上方的东西，实际拿到的是左邻那张，且无从发现自己被骗。
  if (neighbors.up.kind === 'tab' || neighbors.down.kind === 'tab') throw new AgentMuxError('Control Region neighbors are invalid.', 'CONTROL_PROTOCOL_ERROR')
  return neighbors
}

function parseTerminalView(value: unknown): AgentMuxTerminalViewObservation {
  const message = 'Control terminal view observation is invalid.'
  const source = object(value, message, 'CONTROL_PROTOCOL_ERROR')
  const grid = object(source.viewGrid, message, 'CONTROL_PROTOCOL_ERROR')
  const rawBuffer = object(source.buffer, message, 'CONTROL_PROTOCOL_ERROR')
  const sampledAt = finiteNumber(source.sampledAt, message)
  const viewGrid = { cols: finiteNumber(grid.cols, message), rows: finiteNumber(grid.rows, message) }
  const bufferType = rawBuffer.type
  const mouseTrackingMode = source.mouseTrackingMode
  const buffer = { baseY: finiteNumber(rawBuffer.baseY, message), viewportY: finiteNumber(rawBuffer.viewportY, message), length: finiteNumber(rawBuffer.length, message) }
  if (sampledAt < 0 ||
    !Number.isSafeInteger(viewGrid.cols) || viewGrid.cols <= 0 ||
    !Number.isSafeInteger(viewGrid.rows) || viewGrid.rows <= 0 ||
    !Number.isSafeInteger(buffer.baseY) || buffer.baseY < 0 ||
    !Number.isSafeInteger(buffer.viewportY) || buffer.viewportY < 0 ||
    !Number.isSafeInteger(buffer.length) || buffer.length <= 0 ||
    buffer.viewportY > buffer.baseY || buffer.baseY >= buffer.length ||
    (bufferType !== 'normal' && bufferType !== 'alternate') ||
    (mouseTrackingMode !== 'none' && mouseTrackingMode !== 'x10' && mouseTrackingMode !== 'vt200' && mouseTrackingMode !== 'drag' && mouseTrackingMode !== 'any') ||
    typeof source.visible !== 'boolean' || typeof source.readOnly !== 'boolean' ||
    typeof source.liveReady !== 'boolean' || typeof source.acceptsInput !== 'boolean') {
    throw new AgentMuxError(message, 'CONTROL_PROTOCOL_ERROR')
  }
  return { runId: id(source.runId, message, 'CONTROL_PROTOCOL_ERROR'), sampledAt,
    visible: source.visible, readOnly: source.readOnly, liveReady: source.liveReady,
    acceptsInput: source.acceptsInput, viewGrid, buffer: { type: bufferType, ...buffer }, mouseTrackingMode }
}

function parseRegion(value: unknown, inspected: true): AgentMuxInspectedRegion
function parseRegion(value: unknown, inspected?: false): AgentMuxRegion
function parseRegion(value: unknown, inspected = false): AgentMuxRegion | AgentMuxInspectedRegion {
  const source = object(value, 'Control Region result is invalid.', 'CONTROL_PROTOCOL_ERROR')
  const base = {
    tabId: identity(source.tabId, 'Control Region result is invalid.', 'CONTROL_PROTOCOL_ERROR'),
    regionId: identity(source.regionId, 'Control Region result is invalid.', 'CONTROL_PROTOCOL_ERROR'),
    workspaceId: id(source.workspaceId, 'Control Region result is invalid.', 'CONTROL_PROTOCOL_ERROR')
  }
  const region: AgentMuxRegion = source.kind === 'agent'
    ? { ...base, kind: source.kind, agentSessionId: identity(source.agentSessionId, 'Control Region result is invalid.', 'CONTROL_PROTOCOL_ERROR'), providerId: id(source.providerId, 'Control Region result is invalid.', 'CONTROL_PROTOCOL_ERROR'), executorId: id(source.executorId, 'Control Region result is invalid.', 'CONTROL_PROTOCOL_ERROR') }
    : source.kind === 'terminal'
      ? { ...base, kind: source.kind, runId: id(source.runId, 'Control Region result is invalid.', 'CONTROL_PROTOCOL_ERROR') }
      : source.kind === 'browser'
        ? { ...base, kind: source.kind, browserId: id(source.browserId, 'Control Region result is invalid.', 'CONTROL_PROTOCOL_ERROR') }
        : source.kind === 'file'
          ? { ...base, kind: source.kind, path: text(source.path, 'File path', 'CONTROL_PROTOCOL_ERROR') }
          : source.kind === 'launcher' || source.kind === 'view'
            ? { ...base, kind: source.kind }
            : (() => { throw new AgentMuxError('Control Region result is invalid.', 'CONTROL_PROTOCOL_ERROR') })()
  if (!inspected) return region
  let terminalView: AgentMuxTerminalViewObservation | undefined
  if (source.terminalView !== undefined) {
    if (region.kind !== 'agent' && region.kind !== 'terminal') throw new AgentMuxError('Only Agent or Terminal Regions can carry a terminal view.', 'CONTROL_PROTOCOL_ERROR')
    terminalView = parseTerminalView(source.terminalView)
    if (region.kind === 'terminal' && terminalView.runId !== region.runId) throw new AgentMuxError('Terminal view Run does not match the Region.', 'CONTROL_PROTOCOL_ERROR')
  }
  const rawBounds = object(source.bounds, 'Control Region bounds are invalid.', 'CONTROL_PROTOCOL_ERROR')
  const bounds = { x: normalized(rawBounds.x), y: normalized(rawBounds.y), width: normalized(rawBounds.width), height: normalized(rawBounds.height) }
  if (bounds.width === 0 || bounds.height === 0 || bounds.x + bounds.width > 1 + Number.EPSILON || bounds.y + bounds.height > 1 + Number.EPSILON) throw new AgentMuxError('Control Region bounds are invalid.', 'CONTROL_PROTOCOL_ERROR')
  return { ...region, bounds, neighbors: parseNeighbors(source.neighbors), ...(terminalView === undefined ? {} : { terminalView }) }
}

function parseTerminalRegion(value: unknown): AgentMuxTerminalRegion {
  const region = parseRegion(value)
  if (region.kind !== 'terminal') throw new AgentMuxError('Control Terminal Region result is invalid.', 'CONTROL_PROTOCOL_ERROR')
  return region
}

function parseBrowserRegion(value: unknown): AgentMuxBrowserRegion {
  const region = parseRegion(value)
  if (region.kind !== 'browser') throw new AgentMuxError('Control Browser Region result is invalid.', 'CONTROL_PROTOCOL_ERROR')
  const source = object(value, 'Control Browser Region result is invalid.', 'CONTROL_PROTOCOL_ERROR')
  if (source.mode !== undefined && source.mode !== 'normal' && source.mode !== 'private') throw new AgentMuxError('Browser mode result is invalid.', 'CONTROL_PROTOCOL_ERROR')
  const profile = source.profile === undefined ? undefined : parseBrowserProfileRef(source.profile)
  const profileId = source.profileId === undefined ? undefined : identity(source.profileId, 'Browser Profile ID is invalid.', 'CONTROL_PROTOCOL_ERROR')
  if ((profile || profileId) && source.mode === 'private' || profile && profileId !== undefined && profile.id !== profileId) {
    throw new AgentMuxError('Browser Profile facts conflict with this page.', 'CONTROL_PROTOCOL_ERROR')
  }
  const profileIssue = source.profileIssue === undefined ? undefined : source.profileIssue
  if (profileIssue !== undefined && (typeof profileIssue !== 'string' || !profileId || profile)) {
    throw new AgentMuxError('Browser Profile label observation is invalid.', 'CONTROL_PROTOCOL_ERROR')
  }
  return { ...region, ...(source.mode === undefined ? {} : { mode: source.mode as 'normal' | 'private' }),
    ...(profileId === undefined ? {} : { profileId }), ...(profileIssue === undefined ? {} : { profileIssue }), ...(profile ? { profile } : {}) }
}

function parseTab(value: unknown) {
  const tab = object(value, 'Control Tab result is invalid.', 'CONTROL_PROTOCOL_ERROR')
  if (!Array.isArray(tab.regions) || tab.regions.length === 0 || tab.regions.length > MAX_TAB_REGIONS) throw new AgentMuxError('Control Tab Regions are invalid.', 'CONTROL_PROTOCOL_ERROR')
  const regions = tab.regions.map((region) => parseRegion(region, true))
  const tabId = identity(tab.tabId, 'Control Tab result is invalid.', 'CONTROL_PROTOCOL_ERROR')
  if (regions.some((region) => region.tabId !== tabId) || new Set(regions.map(({ regionId }) => regionId)).size !== regions.length) throw new AgentMuxError('Control Tab Regions are invalid.', 'CONTROL_PROTOCOL_ERROR')
  return { tabId, workspaceId: id(tab.workspaceId, 'Control Tab result is invalid.', 'CONTROL_PROTOCOL_ERROR'), regions }
}

function parseExecutors(value: unknown): AgentMuxControlExecutor[] {
  if (!Array.isArray(value)) throw new AgentMuxError('Control Executors are invalid.', 'CONTROL_PROTOCOL_ERROR')
  const result = value.map((item) => {
    const source = object(item, 'Control Executor is invalid.', 'CONTROL_PROTOCOL_ERROR')
    if (typeof source.label !== 'string' || !source.label.trim() || !isAgentMuxExecutorAvailability(source.availability)) throw new AgentMuxError('Control Executor is invalid.', 'CONTROL_PROTOCOL_ERROR')
    return { executorId: id(source.executorId, 'Control Executor is invalid.', 'CONTROL_PROTOCOL_ERROR'), label: source.label, providerId: id(source.providerId, 'Control Executor is invalid.', 'CONTROL_PROTOCOL_ERROR'), availability: source.availability }
  })
  if (new Set(result.map(({ executorId }) => executorId)).size !== result.length) throw new AgentMuxError('Control Executor identity is ambiguous.', 'CONTROL_PROTOCOL_ERROR')
  return result
}

function demandPhaseIndex(value: unknown, code: 'INVALID_CONTROL_REQUEST' | 'CONTROL_PROTOCOL_ERROR' = 'INVALID_CONTROL_REQUEST'): number | null {
  if (value === null) return null
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new AgentMuxError('Goal batch must be a non-negative integer or null.', code)
  return value as number
}

function parseGoalStartReceipt(value: unknown): import('./control.js').GoalStartReceipt {
  const receipt = object(value, 'Goal Start receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
  const base = { demandId: id(receipt.demandId, 'Original Goal is invalid.', 'CONTROL_PROTOCOL_ERROR'), startedAt: finiteNumber(receipt.startedAt, 'Original Start timestamp is invalid.') }
  if (receipt.agentReference !== undefined) {
    if (Object.keys(receipt).some(key => !['demandId', 'startedAt', 'agentReference', 'run'].includes(key))) throw new AgentMuxError('Qualified Start receipt has mixed identities.', 'CONTROL_PROTOCOL_ERROR')
    const agentReference = parseGoalAgentReference(receipt.agentReference, 'CONTROL_PROTOCOL_ERROR'), run = object(receipt.run, 'Original Goal Run is invalid.', 'CONTROL_PROTOCOL_ERROR')
    if (typeof agentReference === 'string' || Object.keys(run).some(key => key !== 'runId')) throw new AgentMuxError('Qualified Start receipt lacks its exact Source member.', 'CONTROL_PROTOCOL_ERROR')
    return { ...base, agentReference, run: { runId: id(run.runId, 'Original Goal Run is invalid.', 'CONTROL_PROTOCOL_ERROR') } }
  }
  return { ...base, sessionId: receipt.sessionId === null ? null : id(receipt.sessionId, 'Control demand Session id is invalid.', 'CONTROL_PROTOCOL_ERROR') }
}

function parseDemand(value: unknown): AgentMuxDemand {
  const source = object(value, 'Control demand is invalid.', 'CONTROL_PROTOCOL_ERROR')
  const demandId = id(source.id, 'Control demand id is invalid.', 'CONTROL_PROTOCOL_ERROR')
  if (source.activityScope !== undefined && source.activityScope !== 'latest')
    throw new AgentMuxError('Goal activity coverage is unconfirmed.', 'CONTROL_PROTOCOL_ERROR')
  const sessionIds = parseGoalAgentReferences(source.sessionIds, 'CONTROL_PROTOCOL_ERROR')
  const assigneeSessionIds = parseGoalAgentReferences(source.assigneeSessionIds, 'CONTROL_PROTOCOL_ERROR')
  const supervisorSessionId = source.supervisorSessionId === null ? null : parseGoalAgentReference(source.supervisorSessionId, 'CONTROL_PROTOCOL_ERROR')
  const relatedKeys = new Set(sessionIds.map(demandAgentReferenceKey)), assignedKeys = new Set(assigneeSessionIds.map(demandAgentReferenceKey))
  if (assigneeSessionIds.some(ref => !relatedKeys.has(demandAgentReferenceKey(ref))) || supervisorSessionId !== null && !assignedKeys.has(demandAgentReferenceKey(supervisorSessionId))) throw new AgentMuxError('Control Goal collaboration relations are inconsistent.', 'CONTROL_PROTOCOL_ERROR')
  let participations: AgentMuxDemand['participations'], creationOrigin: AgentMuxDemand['creationOrigin']
  let goalFacts: Pick<AgentMuxDemand, 'alignment' | 'grounding' | 'resultScope' | 'acceptedResults' | 'closures' | 'workRound' | 'cancelledAt' | 'decisionRequests' | 'closureBasis' | 'closeoutHandoff' | 'dispatches' | 'delegations' | 'progressUpdates' | 'patrols' | 'plan'> = {}
  try {
    participations = parseDemandParticipations(source.participations)
    creationOrigin = source.creationOrigin === undefined ? undefined : parseDemandCreationOrigin(source.creationOrigin)
    if (creationOrigin?.requesterParticipationId && !participations.some(item => item.id === creationOrigin!.requesterParticipationId)) throw new Error('Control Goal original requester is absent.')
    goalFacts = {
      ...(source.delegations === undefined ? {} : { delegations: parseDemandDelegations(source.delegations) }),
      ...(source.dispatches === undefined ? {} : { dispatches: parseDemandDispatches(source.dispatches, demandId) }),
      ...(source.progressUpdates === undefined ? {} : { progressUpdates: parseDemandProgressUpdates(source.progressUpdates) }),
      ...(source.patrols === undefined ? {} : { patrols: parseDemandPatrols(source.patrols) }),
      ...(source.plan === undefined ? {} : { plan: parseGoalPlan(source.plan) }),
      ...(source.alignment === undefined ? {} : { alignment: parseAlignment(source.alignment) }),
      ...parseGoalResult(source.grounding, source.resultScope),
      ...(source.acceptedResults === undefined ? {} : { acceptedResults: parseAcceptedGoalResults(source.acceptedResults) }),
      ...(source.closures === undefined ? {} : { closures: parseGoalClosures(source.closures) }),
      ...(source.closeoutHandoff === undefined ? {} : { closeoutHandoff: parseGoalCloseoutHandoff(source.closeoutHandoff) }),
      ...(source.workRound === undefined ? {} : { workRound: parseGoalWorkRound(source.workRound) }),
      ...(source.cancelledAt === undefined ? {} : { cancelledAt: finiteNumber(source.cancelledAt, 'Goal cancellation time is invalid.') }),
      ...(source.decisionRequests === undefined ? {} : { decisionRequests: parseGoalDecisionRequests(source.decisionRequests) }),
      ...(source.closureBasis === undefined ? {} : { closureBasis: id(source.closureBasis, 'Goal closure basis is invalid.', 'CONTROL_PROTOCOL_ERROR') })
    }
    if (goalFacts.decisionRequests || goalFacts.patrols) assertGoalDecisionNotices({ id: demandId, ...goalFacts })
    if (currentGoalClosure(goalFacts.closures) && source.status !== 'done') throw new Error('Goal has a current closure outside Done.')
  } catch (error) {
    throw new AgentMuxError(error instanceof Error ? error.message : 'Control Goal facts are invalid.', 'CONTROL_PROTOCOL_ERROR')
  }
  const planStateRead = parseOwnerGoalPlanState(source.planState, goalFacts.plan, goalFacts.delegations ?? [], source.planStateIssue)
  const goalLoop = readGoalLoopSummary(source.goalLoop)
  let addressRead: Pick<AgentMuxDemand, 'address' | 'addressIssue'> = {}
  try {
    if (source.address !== undefined) {
      const expected = parseGoalAddress(source.address, demandId)
      if (expected.creationOperationId !== undefined && (expected.creationOperationId !== creationOrigin?.operationId || expected.runtimeId !== creationOrigin.inputRuntimeId))
        throw new Error('Goal address does not match the original creation receipt.')
      addressRead = { address: expected }
    } else if (source.addressIssue !== undefined) addressRead = { addressIssue: text(source.addressIssue, 'Goal address observation', 'CONTROL_PROTOCOL_ERROR') }
  } catch (error) { addressRead = { addressIssue: `Goal link source is unconfirmed. ${error instanceof Error ? error.message : String(error)} The original Goal and work are retained.` } }
  let approvalRead: Pick<AgentMuxDemand, 'approvalObservations' | 'approvalObservationIssue'> = {}
  try {
    if (source.approvalObservations !== undefined) {
      if (!Array.isArray(source.approvalObservations)) throw new Error('Invalid permission response observations.')
      const starts = new Map((goalFacts.dispatches ?? []).filter(runBoundDemandDispatch).map(start => [start.operationId, start]))
      const observations = source.approvalObservations.map(parseGoalApprovalObservation)
      for (const { attribution } of observations) {
        const start = starts.get(attribution.dispatchOperationId), key = attribution.inputKey
        if (attribution.goalId !== source.id || !start || !('target' in start) || start.stage !== 'confirmed' ||
            start.receipt?.kind !== 'core-input' || key.attemptId !== undefined || key.submissionId !== start.receipt.inputKey.submissionId ||
            key.agentSessionId !== start.receipt.inputKey.agentSessionId || key.expectedRun.runId !== start.receipt.inputKey.expectedRun.runId)
          throw new Error('A permission response belongs to another original Goal input.')
      }
      approvalRead.approvalObservations = observations
    }
    if (source.approvalObservationIssue !== undefined) approvalRead.approvalObservationIssue = text(source.approvalObservationIssue, 'Approval source observation', 'CONTROL_PROTOCOL_ERROR')
  } catch (error) {
    approvalRead = { approvalObservationIssue: error instanceof Error ? error.message : 'Original permission responses could not be read.' }
  }
  return {
    ...goalFacts, ...planStateRead,
    ...addressRead,
    ...approvalRead,
    ...(goalLoop === undefined ? {} : { goalLoop }),
    id: demandId,
    title: text(source.title, 'Control demand title', 'CONTROL_PROTOCOL_ERROR'),
    description: text(source.description, 'Control demand description', 'CONTROL_PROTOCOL_ERROR'),
    status: demandStatus(source.status) as AgentMuxDemand['status'],
    priority: demandPriority(source.priority) as AgentMuxDemand['priority'],
    projectId: source.projectId === null ? null : spaceControlId(source.projectId, 'Control demand project is invalid.', 'CONTROL_PROTOCOL_ERROR', true),
    projectName: source.projectName === null ? null : text(source.projectName, 'Control demand project name', 'CONTROL_PROTOCOL_ERROR'),
    ...(source.executorId === undefined ? {} : { executorId: source.executorId === null ? null : id(source.executorId, 'Original executor is invalid.', 'CONTROL_PROTOCOL_ERROR') }),
    assigneeSessionIds, supervisorSessionId, participations,
    ...(creationOrigin === undefined ? {} : { creationOrigin }),
    ...(source.discussionOperationId === undefined ? {} : { discussionOperationId: id(source.discussionOperationId, 'Original discussion operation is invalid.', 'CONTROL_PROTOCOL_ERROR') }),
    ...(source.tags === undefined ? {} : { tags: Array.isArray(source.tags) ? source.tags.map((tag) => text(tag, 'Control demand tag', 'CONTROL_PROTOCOL_ERROR')) : (() => { throw new AgentMuxError('Control demand tags are invalid.', 'CONTROL_PROTOCOL_ERROR') })() }),
    ...(source.activityScope === 'latest' ? { activityScope: source.activityScope } : {}),
    ...(source.activityLog === undefined ? {} : { activityLog: Array.isArray(source.activityLog)
      ? source.activityLog.map(item => text(item, 'Control Goal activity', 'CONTROL_PROTOCOL_ERROR'))
      : (() => { throw new AgentMuxError('Control Goal activity is invalid.', 'CONTROL_PROTOCOL_ERROR') })() }),
    ...(source.decisions === undefined ? {} : { decisions: parseDemandDecisions(source.decisions) }),
    ...(source.activities === undefined ? {} : { activities: Array.isArray(source.activities) ? source.activities.map(parseControlDemandActivity)
      : (() => { throw new AgentMuxError('Control Goal activities are invalid.', 'CONTROL_PROTOCOL_ERROR') })() }),
    ...(source.plannedStartAt === undefined ? {} : { plannedStartAt: source.plannedStartAt === null ? null : finiteNumber(source.plannedStartAt, 'Control demand planned start timestamp is invalid.') }),
    ...(source.targetAt === undefined ? {} : { targetAt: source.targetAt === null ? null : finiteNumber(source.targetAt, 'Control demand target timestamp is invalid.') }),
    ...(source.parentDemandId === undefined ? {} : { parentDemandId: source.parentDemandId === null ? null : id(source.parentDemandId, 'Control parent Demand is invalid.', 'CONTROL_PROTOCOL_ERROR') }),
    ...(source.phaseIndex === undefined ? {} : { phaseIndex: demandPhaseIndex(source.phaseIndex, 'CONTROL_PROTOCOL_ERROR') }),
    sessionIds,
    ...(source.contentRefs === undefined ? {} : { contentRefs: contentReferences(source.contentRefs) }),
    createdAt: finiteNumber(source.createdAt, 'Control demand created timestamp is invalid.'),
    updatedAt: finiteNumber(source.updatedAt, 'Control demand updated timestamp is invalid.'),
    source: source.source === 'default-topic' || source.source === 'session' ? source.source : (() => { throw new AgentMuxError('Control demand source is invalid.', 'CONTROL_PROTOCOL_ERROR') })()
  }
}
export function parseControlDemandActivity(value: unknown): import('./control.js').AgentMuxDemandActivity {
  const source = object(value, 'Goal activity is invalid.', 'CONTROL_PROTOCOL_ERROR')
  const createdAt = finiteNumber(source.createdAt, 'Goal activity timestamp is invalid.')
  if (!Number.isSafeInteger(createdAt) || createdAt <= 0) throw new AgentMuxError('Goal activity timestamp is invalid.', 'CONTROL_PROTOCOL_ERROR')
  if (typeof source.kind !== 'string' || !source.kind.trim()) throw new AgentMuxError('Activity kind is invalid.', 'CONTROL_PROTOCOL_ERROR')
  return { id: id(source.id, 'Activity ID is invalid.', 'CONTROL_PROTOCOL_ERROR'), kind: text(source.kind, 'Activity kind', 'CONTROL_PROTOCOL_ERROR'),
    message: text(source.message, 'Activity message', 'CONTROL_PROTOCOL_ERROR'), createdAt,
    actorId: source.actorId === null ? null : id(source.actorId, 'Activity author is invalid.', 'CONTROL_PROTOCOL_ERROR'),
    ...(source.operationId === undefined ? {} : { operationId: id(source.operationId, 'Activity operation is invalid.', 'CONTROL_PROTOCOL_ERROR') }),
    ...(source.nameChangeId === undefined ? {} : { nameChangeId: id(source.nameChangeId, 'Activity name change is invalid.', 'CONTROL_PROTOCOL_ERROR') }) }
}
function parseDemandDecisions(value: unknown): import('@agentmux/demand').DemandDecision[] {
  if (!Array.isArray(value)) throw new AgentMuxError('Original Goal decisions are invalid.', 'CONTROL_PROTOCOL_ERROR')
  return value.map(value => {
    const source = object(value, 'Original Goal decision is invalid.', 'CONTROL_PROTOCOL_ERROR')
    return { id: id(source.id, 'Decision identity is invalid.', 'CONTROL_PROTOCOL_ERROR'),
      question: text(source.question, 'Decision question', 'CONTROL_PROTOCOL_ERROR'),
      decision: text(source.decision, 'Original decision', 'CONTROL_PROTOCOL_ERROR'),
      rationale: text(source.rationale, 'Decision rationale', 'CONTROL_PROTOCOL_ERROR'),
      actorId: source.actorId === null ? null : id(source.actorId, 'Decision actor is invalid.', 'CONTROL_PROTOCOL_ERROR'),
      createdAt: finiteNumber(source.createdAt, 'Decision creation fact is invalid.') }
  })
}

function successReceipt(request: AgentMuxControlRequest, result: AgentMuxControlResult): AgentMuxControlSuccessReceipt {
  if (request.operation !== result.operation) throw new AgentMuxError('Control result operation does not match its request.', 'CONTROL_PROTOCOL_ERROR')
  const { operation, ...body } = result
  return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: request.requestId, ok: true, operation, result: body } as AgentMuxControlSuccessReceipt
}

function settingsFields(source: Record<string, unknown>, allowed: readonly string[], code: string): void {
  if (Object.keys(source).some((key) => !allowed.includes(key))) {
    throw new AgentMuxError('Settings fields are invalid.', code)
  }
}

function resourceKind(value: unknown, code: string): AgentMuxControlSettingsResourceKind {
  if (value !== 'executors' && value !== 'prompts' && value !== 'themes' && value !== 'derived-actions') throw new AgentMuxError('Settings resource is invalid.', code)
  return value
}

function isSettingsResourceOperation(operation: AgentMuxControlRequest['operation']): operation is AgentMuxControlSettingsResourceRequest['operation'] {
  return operation.startsWith('settings.resource.')
}

function settingsResourceRequest(source: Record<string, unknown>): AgentMuxControlSettingsResourceRequest {
  const code = 'INVALID_CONTROL_REQUEST', operation = source.operation
  const common = ['schemaVersion', 'requestId', 'operation', 'resource']
  const fields = operation === 'settings.resource.list' ? common : operation === 'settings.resource.add'
    ? [...common, 'id', 'value'] : operation === 'settings.resource.update'
      ? [...common, 'id', 'changes', 'expected'] : operation === 'settings.resource.remove'
        ? [...common, 'id', 'expected'] : [...common, 'id', 'keyword']
  settingsResourceEnvelope(source, fields, code)
  const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
    requestId: id(source.requestId, 'Control request ID is invalid.', code), resource: resourceKind(source.resource, code) }
  let request: AgentMuxControlSettingsResourceRequest
  if (operation === 'settings.resource.list') request = { ...base, operation }
  else if (operation === 'settings.resource.get' && Object.hasOwn(source, 'keyword')) {
    if (base.resource !== 'prompts' || Object.hasOwn(source, 'id')) throw new AgentMuxError(
      'A Prompt lookup requires either its exact ID or its keyword, never both.', code)
    request = { ...base, resource: 'prompts', operation, keyword: id(source.keyword, 'Prompt keyword is invalid.', code) }
  } else {
    // A retained invalid record still needs an exact deletion target. No other action widens identities.
    const rawRemoval = base.resource === 'themes' && operation === 'settings.resource.remove'
    if (rawRemoval && (typeof source.id !== 'string' || Buffer.byteLength(source.id) > MAX_ID_BYTES)) throw new AgentMuxError('Retained resource identity is invalid.', code)
    const resourceId = rawRemoval ? source.id as string : id(source.id, 'Settings resource ID is invalid.', code)
    if (operation === 'settings.resource.get') request = { ...base, operation, id: resourceId }
    else if (operation === 'settings.resource.add') {
      const value = settingsResourceRecord(source.value, code)
      if (Object.hasOwn(value, 'id') && (base.resource !== 'themes' || value.id !== resourceId)) throw new AgentMuxError('Resource document ID must match its envelope; other resources carry ID only in the envelope.', code)
      request = { ...base, operation, id: resourceId, value }
    } else {
      const expected = Object.hasOwn(source, 'expected') ? { expected: operation === 'settings.resource.remove' && base.resource === 'themes'
        ? settingsResourceValue(source.expected, code) : settingsResourceRecord(source.expected, code) } : {}
      if (operation === 'settings.resource.remove') {
        if (base.resource === 'themes') request = { ...base, resource: 'themes', operation, id: resourceId, ...expected }
        else request = { ...base, resource: base.resource, operation, id: resourceId,
          ...(Object.hasOwn(source, 'expected') ? { expected: settingsResourceRecord(source.expected, code) } : {}) }
      }
      else {
        const changes = settingsResourceRecord(source.changes, code)
        if (Object.hasOwn(changes, 'id') && base.resource === 'themes' && changes.id !== resourceId) throw new AgentMuxError('Resource document ID must match its envelope; other resources carry ID only in the envelope.', code)
        if (Object.keys(changes).length === 0) throw new AgentMuxError('Resource changes are empty.', code)
        request = { ...base, operation: 'settings.resource.update', id: resourceId, changes,
          ...(Object.hasOwn(source, 'expected') ? { expected: settingsResourceRecord(source.expected, code) } : {}) }
      }
    }
  }
  settingsResourceBudget(request, code)
  return request
}

function resourceItem(value: unknown): AgentMuxControlSettingsResourceItem {
  const code = 'CONTROL_PROTOCOL_ERROR', source = settingsResourceEnvelope(value, ['id', 'value', 'readonly', 'document'], code)
  const fields = settingsResourceRecord(source.value, code)
  if (Object.hasOwn(fields, 'id')) throw new AgentMuxError('Resource ID must occur only in the item envelope.', code)
  if (source.readonly !== undefined && typeof source.readonly !== 'boolean') throw new AgentMuxError('Resource readonly metadata is invalid.', code)
  const identity = id(source.id, 'Settings resource item ID is invalid.', code)
  const document = source.document === undefined ? undefined : settingsResourceRecord(source.document, code)
  if (document && document.id !== identity) throw new AgentMuxError('Resource document belongs to another identity.', code)
  return { id: identity, value: fields, ...(document === undefined ? {} : { document }),
    ...(source.readonly === undefined ? {} : { readonly: source.readonly }) }
}

/** A key that is unknown this time is named once, beside the entries that were read. */
function settingIssues(value: unknown): AgentMuxControlSettingIssue[] {
  const code = 'CONTROL_PROTOCOL_ERROR'
  if (!Array.isArray(value) || value.length === 0) throw new AgentMuxError('Setting issues are invalid.', code)
  return value.map(item => {
    const source = object(item, 'Setting issue is invalid.', code)
    settingsFields(source, ['key', 'code', 'message'], code)
    return { key: id(source.key, 'Setting issue key is invalid.', code), code: id(source.code, 'Setting issue code is invalid.', code), message: text(source.message, 'Setting issue message', code) }
  })
}

function resourceIssues(value: unknown): { id: string; message: string }[] {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const issues = settingsResourceValue(value, code)
  if (!Array.isArray(issues)) throw new AgentMuxError('Resource issues are invalid.', code)
  return issues.map(issue => {
    const source = settingsResourceEnvelope(issue, ['id', 'message'], code)
    if (typeof source.id !== 'string') throw new AgentMuxError('Resource issue identity is invalid.', code)
    return { id: source.id, message: text(source.message, 'Resource issue message', code) }
  })
}

function resourceIconCatalog(value: unknown): AgentMuxControlThemeIconCatalog {
  const code = 'CONTROL_PROTOCOL_ERROR'
  // Normalize through the existing JSON boundary before inspecting arrays or fields.
  const source = settingsResourceEnvelope(settingsResourceRecord(value, code), ['groups', 'icons', 'glyphs'], code)
  const list = (raw: unknown, name: string): unknown[] => {
    if (!Array.isArray(raw) || !raw.length) throw new AgentMuxError(`Theme icon catalog ${name} must be a nonempty array.`, code)
    return raw
  }
  const description = (raw: unknown, name: string): string => {
    const value = text(raw, `Theme icon catalog ${name}`, code)
    if (!value.trim()) throw new AgentMuxError(`Theme icon catalog ${name} must not be blank.`, code)
    return value
  }
  const key = (raw: unknown) => id(raw, 'Theme icon catalog identity is invalid.', code)
  const groups = list(source.groups, 'groups').map(raw => {
    const group = settingsResourceEnvelope(raw, ['id', 'label', 'description'], code)
    return { id: key(group.id), label: description(group.label, 'group label'), description: description(group.description, 'group description') }
  })
  const icons = list(source.icons, 'icons').map(raw => {
    const icon = settingsResourceEnvelope(raw, ['id', 'label', 'description', 'groupId', 'defaultGlyph'], code)
    return { id: key(icon.id), label: description(icon.label, 'icon label'), description: description(icon.description, 'icon description'),
      groupId: key(icon.groupId), defaultGlyph: key(icon.defaultGlyph) }
  })
  const glyphs = list(source.glyphs, 'glyphs').map(key)
  const groupIds = new Set(groups.map(group => group.id)), iconIds = new Set(icons.map(icon => icon.id)), glyphIds = new Set(glyphs)
  if (groupIds.size !== groups.length || iconIds.size !== icons.length || glyphIds.size !== glyphs.length) {
    throw new AgentMuxError('Theme icon catalog identities must be unique within each directory.', code)
  }
  if (icons.some(icon => !groupIds.has(icon.groupId) || !glyphIds.has(icon.defaultGlyph))) {
    throw new AgentMuxError('Theme icon catalog references an undiscovered group or default drawing.', code)
  }
  return { groups, icons, glyphs }
}

function resourceReceipt(receipt: AgentMuxControlSuccessReceipt): AgentMuxControlSuccessReceipt {
  settingsResourceBudget(receipt, 'CONTROL_PROTOCOL_ERROR')
  return receipt
}

function settingEntry(value: unknown): AgentMuxControlSettingEntry {
  const source = object(value, 'Setting entry is invalid.', 'CONTROL_PROTOCOL_ERROR')
  settingsFields(source, ['key', 'kind', 'value', 'default', 'enum'], 'CONTROL_PROTOCOL_ERROR')
  const key = id(source.key, 'Setting key is invalid.', 'CONTROL_PROTOCOL_ERROR')
  const kind = source.kind
  if (kind !== 'string' && kind !== 'boolean' && kind !== 'number') {
    throw new AgentMuxError('Setting kind is invalid.', 'CONTROL_PROTOCOL_ERROR')
  }
  const scalar = (item: unknown): item is AgentMuxControlSettingEntry['value'] => (
    typeof item === kind && (typeof item !== 'number' || Number.isFinite(item))
  )
  if (!scalar(source.value) || !scalar(source.default)) {
    throw new AgentMuxError('Setting scalar is invalid.', 'CONTROL_PROTOCOL_ERROR')
  }
  const choices = source.enum
  if (choices !== undefined && (!Array.isArray(choices) || choices.length === 0 ||
    !choices.every(scalar) || !choices.includes(source.value) || !choices.includes(source.default))) {
    throw new AgentMuxError('Setting enum is invalid.', 'CONTROL_PROTOCOL_ERROR')
  }
  // The discriminator and all scalar members were checked together above.
  return { key, kind, value: source.value, default: source.default,
    ...(choices === undefined ? {} : { enum: choices }) } as AgentMuxControlSettingEntry
}

function parseSuccessReceipt(source: Record<string, unknown>): AgentMuxControlSuccessReceipt {
  const requestId = id(source.requestId, 'Control receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
  const result = object(source.result, 'Control receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
  if (!isAgentMuxControlOperation(source.operation)) {
    throw new AgentMuxError('Control receipt operation is invalid.', 'CONTROL_PROTOCOL_ERROR')
  }
  const operation: AgentMuxControlRequest['operation'] = source.operation
  if (operation === 'open.git') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: parseGitOpenResult(result) }
  if (isToolkitOperation(operation)) {
    const parsed = parseToolkitResult(operation, result)
    settingsResourceBudget(source, 'CONTROL_PROTOCOL_ERROR')
    const { operation: _operation, ...payload } = parsed
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: payload } as AgentMuxControlSuccessReceipt
  }
  if (isPendingMessageOperation(operation)) {
    const code = 'CONTROL_PROTOCOL_ERROR'
    settingsFields(result, operation === 'message.pending.ls' ? ['agentSessionId', 'messages', 'occupation']
      : operation !== 'message.pending.send' ? ['agentSessionId', 'message', 'changed']
      : ['agentSessionId', 'pendingId', 'disposition', 'message'], code)
    const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true as const }
    const agentSessionId = identity(result.agentSessionId, 'Pending message Session ID is invalid.', code)
    if (operation === 'message.pending.ls') {
      if (!Array.isArray(result.messages)) throw new AgentMuxError('Pending message list is invalid.', code)
      const messages = result.messages.map(parsePendingMessage)
      if (messages.filter(item => !item.archived).length > 100) throw new AgentMuxError('Active pending message list is invalid.', code)
      if (new Set(messages.map(item => item.pendingId)).size !== messages.length) throw new AgentMuxError('Pending message identities repeat.', code)
      const occupation = result.occupation === undefined ? undefined : rpcRecord(result.occupation, ['runId', 'state', 'operationId'], code)
      if (occupation && (!['clear', 'draft', 'pending', 'unknown'].includes(String(occupation.state)) || messages.length))
        throw new AgentMuxError('Desktop input occupation is unconfirmed.', code)
      return { ...base, operation, result: { agentSessionId, messages, ...(occupation ? { occupation: {
        runId: identity(occupation.runId, 'Original pending input Run ID is invalid.', code), state: occupation.state as import('./pending-message-control.js').AgentMuxDesktopInputOccupation['state'],
        ...(occupation.operationId === undefined ? {} : { operationId: identity(occupation.operationId, 'Original Stop operation ID is invalid.', code) }),
      } } : {}) } }
    }
    if (operation !== 'message.pending.send') {
      if (typeof result.changed !== 'boolean') throw new AgentMuxError('Pending message edit result is invalid.', code)
      const message = parsePendingMessage(result.message)
      if (operation === 'message.pending.stop' && (message.archived || message.storageWait !== 'stopped' &&
          message.preparationWait?.state !== 'stopped' &&
          (!message.inputWait?.stop || message.inputWait.stop.outcome === 'stale-generation'))) {
        throw new AgentMuxError('Pending wait stop result does not describe the retained stopped intent.', code)
      }
      if (operation === 'message.pending.archive' && !message.archived || operation === 'message.pending.restore' && message.archived) {
        throw new AgentMuxError('Pending message archive result does not match the action.', code)
      }
      return { ...base, operation, result: { agentSessionId, message, changed: result.changed } }
    }
    const pendingId = identity(result.pendingId, 'Pending message ID is invalid.', code)
    if (result.disposition !== 'submitted' && result.disposition !== 'unconfirmed') throw new AgentMuxError('Pending message send result is invalid.', code)
    const message = result.message === null ? null : parsePendingMessage(result.message)
    if (message && message.pendingId !== pendingId) throw new AgentMuxError('Pending message send result belongs to another input.', code)
    return { ...base, operation, result: { agentSessionId, pendingId, disposition: result.disposition, message } }
  }
  if (operation === 'metrics.allocations.capture') {
    settingsFields(result, ['capture'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { capture: parseRendererAllocationsResult(result.capture) } }
  }
  if (operation === 'metrics.scene.capture') {
    settingsFields(result, ['capture'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { capture: parseRendererSceneCaptureResult(result.capture) } }
  }
  if (operation === 'metrics.scene.inspect') {
    settingsFields(result, ['inspection'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { inspection: parseRendererSceneInspection(result.inspection) } }
  }
  if (operation === 'metrics.trace.capture') {
    settingsFields(result, ['capture'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { capture: parseRendererTraceResult(result.capture) } }
  }
  if (operation === 'metrics.animations.inspect') {
    settingsFields(result, ['observation'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { observation: parseRendererAnimationsResult(result.observation) } }
  }
  if (operation === 'metrics.storage.inspect') {
    settingsFields(result, ['observation'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { observation: parseStorageObservation(result.observation) } }
  }
  if (operation === 'metrics.cache.inspect' || operation === 'metrics.cache.reclaim') {
    settingsFields(result, ['observation'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { observation: parseRendererCacheResult(result.observation, undefined, operation === 'metrics.cache.inspect' ? 'inspect' : 'reclaim') } }
  }
  if (operation === 'metrics.memory.workers.inspect') {
    settingsFields(result, ['observation'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { observation: parseRendererWorkerMemoryResult(result.observation) } }
  }
  if (operation === 'metrics.memory.inspect') {
    settingsFields(result, ['observation'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { observation: parseRendererMemoryResult(result.observation) } }
  }
  if (operation === 'metrics.heap.capture') {
    settingsFields(result, ['capture'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { capture: parseRendererHeapSnapshotResult(result.capture) } }
  }
  if (operation === 'metrics.heap.inspect') {
    settingsFields(result, ['inspection'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { inspection: parseRendererHeapSnapshotInspection(result.inspection) } }
  }
  if (operation === 'metrics.profile.capture') {
    settingsFields(result, ['capture'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { capture: parseRendererV8ProfileResult(result.capture) } }
  }
  if (operation === 'metrics.get') {
    settingsFields(result, ['observation'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { observation: parseMetricsObservation(result.observation) } }
  }
  if (operation === 'metrics.app-memory.inspect') {
    settingsFields(result, ['evidence'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { evidence: parseAppMemoryEvidence(result.evidence) } }
  }
  if (operation === 'metrics.watch') {
    settingsFields(result, [], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: {} }
  }
  if (operation === 'settings.executors.refresh') {
    const code = 'CONTROL_PROTOCOL_ERROR'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'ok', 'operation', 'result'], code)
    const fields = settingsResourceEnvelope(result, ['input', 'availability', 'executable', 'cause'], code)
    const captured = settingsResourceEnvelope(fields.input, ['executorId', 'providerId', 'command', 'host', 'environmentRevision'], code)
    const input = {
      executorId: text(captured.executorId, 'Executor ID', code),
      providerId: text(captured.providerId, 'Provider ID', code),
      command: text(captured.command, 'Authored command', code),
      host: settingsResourceRecord(captured.host, code),
      ...(captured.environmentRevision === undefined ? {} : { environmentRevision: text(captured.environmentRevision, 'Executable environment revision', code) })
    }
    if (input.environmentRevision !== undefined && !/^[a-f0-9]{64}$/u.test(input.environmentRevision)) {
      throw new AgentMuxError('Executable environment revision is invalid.', code)
    }
    const base = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true as const, operation }
    const executable = Object.hasOwn(fields, 'executable') ? text(fields.executable, 'Resolved executable', code) : undefined
    if (fields.availability !== 'available' && fields.availability !== 'missing' && fields.availability !== 'check-failed') {
      throw new AgentMuxError('Executor Refresh outcome is invalid.', code)
    }
    if (fields.availability === 'available') {
      if (executable === undefined || Object.hasOwn(fields, 'cause')) throw new AgentMuxError('Available executable fact is invalid.', code)
      return resourceReceipt({ ...base, result: { input, executable, availability: fields.availability } })
    }
    const cause = Object.hasOwn(fields, 'cause') ? (() => {
      const value = settingsResourceEnvelope(fields.cause, ['code', 'message'], code)
      return { code: text(value.code, 'Check cause code', code), message: text(value.message, 'Check cause message', code) }
    })() : undefined
    if (fields.availability === 'check-failed') {
      if (!cause) throw new AgentMuxError('A failed executable check requires its cause.', code)
      return resourceReceipt({ ...base, result: { input, availability: fields.availability, cause, ...(executable === undefined ? {} : { executable }) } })
    }
    if (executable === undefined) throw new AgentMuxError('Missing executable fact is invalid.', code)
    return resourceReceipt({ ...base, result: { input, executable, availability: fields.availability, ...(cause ? { cause } : {}) } })
  }
  if (isBrowserProfileControlOperation(operation)) {
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'ok', 'operation', 'result'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: parseBrowserProfileControlResult(operation, source.result) } as AgentMuxControlSuccessReceipt
  }
  if (operation === 'settings.browser.default.inspect' || operation === 'settings.browser.default.open-settings') {
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'ok', 'operation', 'result'], 'CONTROL_PROTOCOL_ERROR')
    if (operation === 'settings.browser.default.inspect') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: parseBrowserDefaultInspection(result) }
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: parseBrowserDefaultSettingsRequest(result) }
  }
  if (operation === 'diagnostics.crash-log.get' || operation === 'diagnostics.crash-log.reveal') {
    const code = 'CONTROL_PROTOCOL_ERROR'
    if (Object.keys(source).some(key => !['schemaVersion', 'requestId', 'ok', 'operation', 'result'].includes(key))) throw new AgentMuxError('Crash log receipt fields are invalid.', code)
    const path = text(result.path, 'Crash log path', code)
    if (operation === 'diagnostics.crash-log.reveal') {
      if (result.requested !== true || Object.keys(result).some(key => !['path', 'requested'].includes(key))) throw new AgentMuxError('Crash log request receipt is invalid.', code)
      return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { path, requested: true } }
    }
    if (result.outcome === 'present' || result.outcome === 'absent') {
      if (Object.keys(result).some(key => !['path', 'outcome'].includes(key))) throw new AgentMuxError('Crash log fact fields are invalid.', code)
      return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { path, outcome: result.outcome } }
    }
    if (result.outcome !== 'check-failed' || Object.keys(result).some(key => !['path', 'outcome', 'cause'].includes(key))) throw new AgentMuxError('Crash log fact is invalid.', code)
    const original = object(result.cause, 'Crash log cause is invalid.', code)
    if (Object.keys(original).some(key => !['code', 'message'].includes(key))) throw new AgentMuxError('Crash log cause fields are invalid.', code)
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { path, outcome: 'check-failed', cause: {
      code: text(original.code, 'Crash log cause code', code), message: text(original.message, 'Crash log cause message', code)
    } } }
  }
  if (operation === 'settings.workspaces.migrate') {
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'ok', 'operation', 'result'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: parseProjectMigrationResult(result) }
  }
  if (operation === 'settings.workspaces.add') {
    const code = 'CONTROL_PROTOCOL_ERROR'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'ok', 'operation', 'result'], code)
    settingsResourceEnvelope(result, ['item', 'changed'], code)
    if (!Object.hasOwn(result, 'item') || !Object.hasOwn(result, 'changed') || typeof result.changed !== 'boolean') {
      throw new AgentMuxError('Workspace add commit is invalid.', code)
    }
    return resourceReceipt({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { item: resourceItem(result.item), changed: result.changed } })
  }
  if (operation === 'settings.hosts.install-check' || operation === 'settings.hosts.install' || operation === 'settings.hosts.install-inspect') {
    const code = 'CONTROL_PROTOCOL_ERROR'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'ok', 'operation', 'result'], code)
    settingsResourceBudget(source, code)
    const fields = settingsResourceRecord(result, code)
    if (operation === 'settings.hosts.install-check') {
      settingsResourceEnvelope(fields, ['check'], code)
      return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { check: parseRemoteCoreInstallCheck(fields.check) } }
    }
    settingsResourceEnvelope(fields, ['receipt'], code)
    if (operation === 'settings.hosts.install') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { receipt: parseRemoteCoreInstallReceipt(fields.receipt) } }
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { receipt: fields.receipt === null ? null : parseRemoteCoreInstallReceipt(fields.receipt) } }
  }
  if (operation === 'settings.hosts.upgrade-check' || operation === 'settings.hosts.upgrade' || operation === 'settings.hosts.upgrade-inspect' || operation === 'settings.hosts.upgrade-reconnect') {
    const code = 'CONTROL_PROTOCOL_ERROR'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'ok', 'operation', 'result'], code)
    settingsResourceBudget(source, code)
    const fields = settingsResourceRecord(result, code)
    if (operation === 'settings.hosts.upgrade-check') {
      settingsResourceEnvelope(fields, ['check'], code)
      return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { check: parseRemoteCoreUpgradeCheck(fields.check) } }
    }
    settingsResourceEnvelope(fields, ['receipt'], code)
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { receipt: fields.receipt === null ? null : parseRemoteCoreUpgradeReceipt(fields.receipt) } }
  }
  if (operation === 'settings.hosts.delete') {
    const code = 'CONTROL_PROTOCOL_ERROR'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'ok', 'operation', 'result'], code)
    const fields = settingsResourceEnvelope(result, ['id', 'removed'], code)
    if (fields.removed !== true) throw new AgentMuxError('Host removal receipt is invalid.', code)
    return resourceReceipt({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { id: text(fields.id, 'Host ID', code), removed: true } })
  }
  if (operation === 'settings.hosts.update' || operation === 'settings.hosts.create' || operation === 'settings.hosts.configure') {
    const code = 'CONTROL_PROTOCOL_ERROR'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'ok', 'operation', 'result'], code)
    const fields = settingsResourceEnvelope(result, ['host'], code)
    return resourceReceipt({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { host: settingsResourceRecord(fields.host, code) } })
  }
  if (operation === 'settings.hosts.list' || operation === 'settings.hosts.test') {
    const code = 'CONTROL_PROTOCOL_ERROR'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'ok', 'operation', 'result'], code)
    if (operation === 'settings.hosts.list') {
      const fields = settingsResourceEnvelope(result, ['hosts'], code)
      if (!Array.isArray(fields.hosts) || Object.getPrototypeOf(fields.hosts) !== Array.prototype ||
        Reflect.ownKeys(fields.hosts).length !== fields.hosts.length + 1) throw new AgentMuxError('Host list is invalid.', code)
      const hosts = Array.from({ length: fields.hosts.length }, (_, index) => {
        const descriptor = Object.getOwnPropertyDescriptor(fields.hosts, String(index))
        if (!descriptor?.enumerable || !('value' in descriptor)) throw new AgentMuxError('Host list is invalid.', code)
        return settingsResourceRecord(descriptor.value, code)
      })
      return resourceReceipt({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { hosts } })
    }
    const fields = settingsResourceEnvelope(result, ['input', 'outcome', 'detail'], code)
    if (fields.outcome !== 'ready' && fields.outcome !== 'unsupported' && fields.outcome !== 'check-failed') throw new AgentMuxError('Host check outcome is invalid.', code)
    return resourceReceipt({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { input: settingsResourceRecord(fields.input, code), outcome: fields.outcome, detail: text(fields.detail, 'Host check detail', code) } })
  }
  if (operation === 'settings.browser.links.list' || operation === 'settings.browser.links.forget') {
    const code = 'CONTROL_PROTOCOL_ERROR'
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'ok', 'operation', 'result'], code)
    const fields = settingsResourceRecord(result, code)
    settingsResourceBudget(source, code)
    if (operation === 'settings.browser.links.list') {
      settingsResourceEnvelope(fields, ['entries'], code)
      if (!Object.hasOwn(fields, 'entries') || !Array.isArray(fields.entries)) throw new AgentMuxError('Browser link entries are invalid.', code)
      const entries = fields.entries.map(value => {
        const entry = settingsResourceEnvelope(value, ['scheme', 'choice'], code)
        if (!Object.hasOwn(entry, 'scheme') || !Object.hasOwn(entry, 'choice')) throw new AgentMuxError('Browser link entry fields are required.', code)
        return { scheme: text(entry.scheme, 'Browser link scheme', code), choice: text(entry.choice, 'Browser link choice', code) }
      })
      if (new Set(entries.map(entry => entry.scheme)).size !== entries.length) throw new AgentMuxError('Browser link schemes are duplicated.', code)
      return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { entries } }
    }
    settingsResourceEnvelope(fields, ['scheme', 'changed'], code)
    if (!Object.hasOwn(fields, 'scheme') || !Object.hasOwn(fields, 'changed') || typeof fields.changed !== 'boolean') throw new AgentMuxError('Browser link change is invalid.', code)
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { scheme: text(fields.scheme, 'Browser link scheme', code), changed: fields.changed } }
  }
  if (isSettingsResourceOperation(operation)) {
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'ok', 'operation', 'result'], 'CONTROL_PROTOCOL_ERROR')
    const code = 'CONTROL_PROTOCOL_ERROR', resource = resourceKind(result.resource, code)
    if (operation === 'settings.resource.list') {
      settingsResourceEnvelope(result, resource === 'themes' ? ['resource', 'items', 'partial', 'issues', 'iconCatalog'] : ['resource', 'items', 'partial', 'issues'], code)
      if (result.partial !== true || !Array.isArray(result.items) || Object.getPrototypeOf(result.items) !== Array.prototype ||
        Reflect.ownKeys(result.items).length !== result.items.length + 1) throw new AgentMuxError('Resource list is invalid.', code)
      const items = Array.from({ length: result.items.length }, (_, index) => {
        const descriptor = Object.getOwnPropertyDescriptor(result.items, String(index))
        if (!descriptor?.enumerable || !('value' in descriptor)) throw new AgentMuxError('Resource list is invalid.', code)
        return resourceItem(descriptor.value)
      })
      if (new Set(items.map(item => item.id)).size !== items.length) throw new AgentMuxError('Resource item IDs are not unique.', code)
      const issues = result.issues === undefined ? undefined : resourceIssues(result.issues)
      if (resource === 'themes') return resourceReceipt({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
        result: { resource, items, partial: true, ...(issues === undefined ? {} : { issues }), iconCatalog: resourceIconCatalog(result.iconCatalog) } })
      return resourceReceipt({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
        result: { resource, items, partial: true, ...(issues === undefined ? {} : { issues }) } })
    }
    if (operation === 'settings.resource.remove') {
      settingsResourceEnvelope(result, ['resource', 'id', 'removed'], code)
      if (result.removed !== true) throw new AgentMuxError('Resource removal is invalid.', code)
      return resourceReceipt({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
        result: { resource, id: resource === 'themes' && typeof result.id === 'string' && Buffer.byteLength(result.id) <= MAX_ID_BYTES
          ? result.id : id(result.id, 'Resource ID is invalid.', code), removed: true } })
    }
    if (operation === 'settings.resource.get') {
      settingsResourceEnvelope(result, ['resource', 'item'], code)
      return resourceReceipt({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { resource, item: resourceItem(result.item) } })
    }
    settingsResourceEnvelope(result, ['resource', 'item', 'changed'], code)
    if (typeof result.changed !== 'boolean') throw new AgentMuxError('Resource commit is invalid.', code)
    const body = { resource, item: resourceItem(result.item), changed: result.changed }
    if (operation === 'settings.resource.add') return resourceReceipt({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: body })
    return resourceReceipt({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation: 'settings.resource.update', result: body })
  }
  if (operation === 'focus.ls' || operation === 'focus.read' || operation === 'focus.agents') {
    settingsFields(result, ['page'], 'CONTROL_PROTOCOL_ERROR')
    if (operation === 'focus.agents') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true,
      operation, result: { page: parseFocusResult(operation, result.page) } }
    return operation === 'focus.ls'
      ? { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { page: parseFocusResult('focus.ls', result.page) } }
      : { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { page: parseFocusResult('focus.read', result.page) } }
  }
  if (operation === 'inspect.client') {
    settingsFields(result, ['observation'], 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { observation: object(result.observation, 'Client observation is invalid.', 'CONTROL_PROTOCOL_ERROR') } }
  }
  if (operation === 'inspect.mote-context') {
    settingsFields(result, ['observation'], 'CONTROL_PROTOCOL_ERROR')
    const observation = object(result.observation, 'Mote context observation is invalid.', 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { observation: parseMoteContextObservation(observation, parseMoteContextEvidenceTarget(observation.target), true) } }
  }
  if (operation === 'inspect.notifications') {
    settingsFields(result, ['observation'], 'CONTROL_PROTOCOL_ERROR')
    const observation = object(result.observation, 'Client notification observation is invalid.', 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { observation: parseClientNotificationsObservation(observation, parseClientNotificationsTarget(observation.target), true) } }
  }
  if (operation === 'settings.get') {
    settingsFields(result, ['entries', 'partial', 'issues'], 'CONTROL_PROTOCOL_ERROR')
    if (result.partial !== true || !Array.isArray(result.entries) || result.entries.length === 0) {
      throw new AgentMuxError('Settings result is invalid.', 'CONTROL_PROTOCOL_ERROR')
    }
    const entries = result.entries.map(settingEntry)
    const issues = result.issues === undefined ? undefined : settingIssues(result.issues)
    const keys = [...entries.map(({ key }) => key), ...(issues ?? []).map(({ key }) => key)]
    if (new Set(keys).size !== keys.length) {
      throw new AgentMuxError('Setting keys are not unique.', 'CONTROL_PROTOCOL_ERROR')
    }
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { entries, partial: true, ...(issues ? { issues } : {}) } }
  }
  if (operation === 'settings.set') {
    settingsFields(result, ['entry', 'requestId'], 'CONTROL_PROTOCOL_ERROR')
    if (result.requestId !== undefined && (typeof result.requestId !== 'string' || !result.requestId.trim())) throw new AgentMuxError('Settings operation identity is invalid.', 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation,
      result: { entry: settingEntry(result.entry), ...(result.requestId === undefined ? {} : { requestId: result.requestId as string }) } }
  }
  if (operation === 'inspect.tab') {
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { tab: parseTab(result.tab) } }
  }
  if (operation === 'inspect.region') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { region: parseRegion(result.region, true) } }
  if (isSpaceControlOperation(operation)) return parseSpaceControlSuccessReceipt(source)
  if (operation === 'open.terminal') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { region: parseTerminalRegion(result.region) } }
  if (operation === 'open.browser') {
    const region = parseBrowserRegion(result.region), survey = parseSurveyPageAdmission(result.survey)
    if (survey.reference && (survey.reference.regionId !== region.regionId || survey.reference.browserId !== region.browserId)) {
      throw new AgentMuxError('Survey admission belongs to another original Browser Region.', 'CONTROL_PROTOCOL_ERROR')
    }
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { region, survey } }
  }
  if (operation === 'focus') return parseDesktopFocusSuccessReceipt(source)
  if (operation === 'arrange') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { tab: parseTab(result.tab) } }
  if (operation === 'promote.region') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { tabId: identity(result.tabId, 'Control promote result is invalid.', 'CONTROL_PROTOCOL_ERROR'), regionId: identity(result.regionId, 'Control promote result is invalid.', 'CONTROL_PROTOCOL_ERROR'), workspaceId: id(result.workspaceId, 'Control promote result is invalid.', 'CONTROL_PROTOCOL_ERROR') } }
  if (operation === 'list.agents') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { agents: parseExecutors(result.agents) } }
  if (operation === 'list.projects') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { projects: parseControlProjects(result.projects) } }
  if (operation === 'list.active-agents') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { agents: parseControlActiveAgents(result.agents) } }
  if (operation === 'interrupt') {
    if ((result.runId === undefined) !== (result.promptOperationId === undefined)) throw new AgentMuxError('Prompt cancellation receipt lacks its original target.', 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: {
      agentSessionId: identity(result.agentSessionId, 'Control interrupt result is invalid.', 'CONTROL_PROTOCOL_ERROR'),
      ...(result.runId === undefined ? {} : { runId: identity(result.runId, 'Control interrupt Run is invalid.', 'CONTROL_PROTOCOL_ERROR'),
        promptOperationId: identity(result.promptOperationId, 'Control interrupt prompt operation is invalid.', 'CONTROL_PROTOCOL_ERROR') })
    } }
  }
  if (operation === 'resume') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { agentSessionId: identity(result.agentSessionId, 'Control resume result is invalid.', 'CONTROL_PROTOCOL_ERROR'), runId: id(result.runId, 'Control resume result is invalid.', 'CONTROL_PROTOCOL_ERROR'), ...(result.resolution === undefined ? {} : { resolution: parseResumeResolution(result.resolution) }) } }
  if (operation === 'stop') {
    const agentSessionId = identity(result.agentSessionId, 'Control stop result is invalid.', 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { agentSessionId,
      ...(result.receipt === undefined ? {} : { receipt: parseAgentStopReceipt(result.receipt, { agentSessionId }) }) } }
  }
  if (operation === 'demand.list') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { demands: Array.isArray(result.demands) ? result.demands.map(parseDemand) : (() => { throw new AgentMuxError('Control demand list is invalid.', 'CONTROL_PROTOCOL_ERROR') })() } }
  if (operation === 'demand.show') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { demand: result.demand === null ? null : parseDemand(result.demand), goalContinuations: Array.isArray(result.goalContinuations) ? result.goalContinuations.map(parseGoalContinuationLoop) : (() => { throw new AgentMuxError('Goal continuations are unconfirmed.', 'CONTROL_PROTOCOL_ERROR') })() } }
  if (operation === 'demand.create' || operation === 'demand.update' || operation === 'demand.assign' || operation === 'demand.start' || operation === 'demand.handoff' || operation === 'demand.delete' || operation === 'demand.link-session' || operation === 'demand.link-project') {
    const demand = parseDemand(result.demand)
    const receipt = object(result.receipt, 'Control demand receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { demand, ...(operation === 'demand.start' && result.continuation !== undefined ? { continuation: parseGoalContinuationLoop(result.continuation) } : {}), receipt: { ...(operation === 'demand.start' ? parseGoalStartReceipt(receipt) : { demandId: id(receipt.demandId, 'Control demand receipt id is invalid.', 'CONTROL_PROTOCOL_ERROR') }), ...(operation === 'demand.link-session' ? { sessionId: id(receipt.sessionId, 'Control demand Session id is invalid.', 'CONTROL_PROTOCOL_ERROR') } : {}), ...(operation === 'demand.link-project' ? { projectId: spaceControlId(receipt.projectId, 'Control demand project id is invalid.', 'CONTROL_PROTOCOL_ERROR', true) } : {}), ...(operation === 'demand.create' ? { createdAt: finiteNumber(receipt.createdAt, 'Control demand receipt timestamp is invalid.') } : {}), ...(operation === 'demand.update' ? { updatedAt: finiteNumber(receipt.updatedAt, 'Control demand receipt timestamp is invalid.') } : {}), ...(operation === 'demand.assign' ? { assignedAt: finiteNumber(receipt.assignedAt, 'Control demand receipt timestamp is invalid.'), startRequested: receipt.startRequested === true } : {}), ...(operation === 'demand.handoff' ? { handedOffAt: finiteNumber(receipt.handedOffAt, 'Control demand receipt timestamp is invalid.'), sessionId: receipt.sessionId === null ? null : id(receipt.sessionId, 'Control demand Session id is invalid.', 'CONTROL_PROTOCOL_ERROR') } : {}), ...(operation === 'demand.delete' ? { deletedAt: finiteNumber(receipt.deletedAt, 'Control demand receipt timestamp is invalid.') } : {}) } } } as AgentMuxControlSuccessReceipt
  }
  if (operation === 'demand.patrol-all') {
    const receipt = parseSpaceControlSuccessReceipt({ ...source, operation: 'agent.open' })
    if (receipt.operation !== 'agent.open') throw new AgentMuxError('Global inspection creation receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
    return { ...receipt, operation }
  }
  if (operation === 'demand.decision') {
    const demand = parseDemand(result.demand)
    const r = object(result.receipt, 'Missing Goal decision receipt.', 'CONTROL_PROTOCOL_ERROR')
    if (Object.keys(r).some(key => !['demandId', 'requestId', 'decisionId'].includes(key))) {
      throw new AgentMuxError('Unexpected Goal decision receipt fields.', 'CONTROL_PROTOCOL_ERROR')
    }
    const receipt = {
      demandId: id(r.demandId, 'Invalid Goal decision target.', 'CONTROL_PROTOCOL_ERROR'),
      requestId: id(r.requestId, 'Invalid Goal decision operation.', 'CONTROL_PROTOCOL_ERROR'),
      decisionId: id(r.decisionId, 'Invalid Goal decision id.', 'CONTROL_PROTOCOL_ERROR')
    }
    if (receipt.demandId !== demand.id || !demand.decisionRequests?.some(item => item.id === receipt.decisionId &&
        (item.id === receipt.requestId || item.resolution && item.resolution.kind !== 'stale' && item.resolution.operationId === receipt.requestId))) {
      throw new AgentMuxError('Goal decision receipt does not match its saved record.', 'CONTROL_PROTOCOL_ERROR')
    }
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { demand, receipt } }
  }
  if (operation === 'demand.close') {
    const demand = parseDemand(result.demand), r = object(result.receipt, 'Goal closure receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
    try {
      const receipt = { demandId: id(r.demandId, 'Goal id is invalid.', 'CONTROL_PROTOCOL_ERROR'), closure: parseGoalClosure(r.closure) }
      return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { demand, receipt } }
    } catch (error) {
      throw new AgentMuxError(error instanceof Error ? error.message : 'Invalid Goal closure receipt.', 'CONTROL_PROTOCOL_ERROR')
    }
  }
  if (operation === 'demand.discuss' || operation === 'demand.confirm' || operation === 'demand.accept') {
    const demand = parseDemand(result.demand), r = object(result.receipt, 'Goal receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
    const demandId = id(r.demandId, 'Goal id is invalid.', 'CONTROL_PROTOCOL_ERROR')
    if (operation === 'demand.discuss') {
      if (!['open', 'grill', 'grounding', 'plan', 'closeout'].includes(r.mode as string)) throw new AgentMuxError('Goal discussion receipt mode is invalid.', 'CONTROL_PROTOCOL_ERROR')
      const agentSessionId = r.agentSessionId === null ? null : id(r.agentSessionId, 'Goal Session is invalid.', 'CONTROL_PROTOCOL_ERROR')
      const hostId = r.hostId === null ? null : id(r.hostId, 'Goal execution Host is invalid.', 'CONTROL_PROTOCOL_ERROR')
      if (r.route === 'rejected') {
        if (r.mode !== 'grounding' || agentSessionId !== null || hostId !== null || r.reason !== 'target-unavailable' && r.reason !== 'executor-conflict' ||
            Object.keys(r).some(name => !['requestId','demandId','mode','route','reason','agentSessionId','hostId'].includes(name)))
          throw new AgentMuxError('Invalid verification refusal.', 'CONTROL_PROTOCOL_ERROR')
        return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { demand, receipt: { demandId,
          requestId: id(r.requestId, 'Goal operation id is invalid.', 'CONTROL_PROTOCOL_ERROR'), route: 'rejected', mode: 'grounding',
          reason: r.reason, hostId: null, agentSessionId: null } } }
      }
      if (r.route === 'supervisor') {
        if (r.mode !== 'plan' || agentSessionId === null || (hostId === null) !== (r.runId === null)) throw new AgentMuxError('Goal planning recipient identity is incomplete.', 'CONTROL_PROTOCOL_ERROR')
        return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { demand, receipt: { demandId,
          requestId: id(r.requestId, 'Goal operation id is invalid.', 'CONTROL_PROTOCOL_ERROR'), route: 'supervisor', mode: 'plan',
          requestOperationId: id(r.requestOperationId, 'Original planning request is invalid.', 'CONTROL_PROTOCOL_ERROR'), agentSessionId, hostId,
          runId: r.runId === null ? null : id(r.runId, 'Goal planning Run is invalid.', 'CONTROL_PROTOCOL_ERROR') } } }
      }
      if (r.route !== 'discussion' || (hostId === null) !== (agentSessionId === null)) throw new AgentMuxError('Goal discussion recipient identity is incomplete.', 'CONTROL_PROTOCOL_ERROR')
      return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { demand, receipt: { demandId, requestId: id(r.requestId, 'Goal operation id is invalid.', 'CONTROL_PROTOCOL_ERROR'), route: 'discussion', mode: r.mode as GoalDiscussionMode, tabId: id(r.tabId, 'Goal Tab is invalid.', 'CONTROL_PROTOCOL_ERROR'), regionId: id(r.regionId, 'Goal Region is invalid.', 'CONTROL_PROTOCOL_ERROR'), hostId, agentSessionId } } }
    }
    const revision = operation === 'demand.confirm' ? r.confirmedRevision : r.alignmentRevision
    if (!Number.isSafeInteger(revision) || (revision as number) < 1) throw new AgentMuxError('Goal receipt revision is invalid.', 'CONTROL_PROTOCOL_ERROR')
    if (operation === 'demand.confirm') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { demand, receipt: { demandId, confirmedRevision: revision as number, confirmedAt: finiteNumber(r.confirmedAt, 'Goal confirmation time is invalid.') } } }
    if (typeof r.acceptedWithGaps !== 'boolean') throw new AgentMuxError('Goal gap receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { demand, receipt: { demandId, alignmentRevision: revision as number, submissionId: id(r.submissionId, 'Goal submission is invalid.', 'CONTROL_PROTOCOL_ERROR'), acceptedAt: finiteNumber(r.acceptedAt, 'Goal acceptance time is invalid.'), acceptedWithGaps: r.acceptedWithGaps, ...(r.closure === undefined ? {} : { closure: parseGoalClosure(r.closure) }) } } }
  }
  if (operation === 'demand.continuation-action') {
    if (result.diskDurability !== 'confirmed') throw new AgentMuxError('Continuation mutation durability is unconfirmed.', 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { demandId: id(result.demandId, 'Goal id is invalid.', 'CONTROL_PROTOCOL_ERROR'), continuation: parseGoalContinuationLoop(result.continuation), diskDurability: 'confirmed' } }
  }
  if (operation === 'demand.activity.append') {
    const receipt = object(result.receipt, 'Activity receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
    if (receipt.diskDurability !== 'confirmed' || typeof receipt.replayed !== 'boolean') throw new AgentMuxError('Activity commit is unconfirmed.', 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { demand: parseDemand(result.demand), activity: parseControlDemandActivity(result.activity),
      receipt: { demandId: id(receipt.demandId, 'Goal ID is invalid.', 'CONTROL_PROTOCOL_ERROR'), requestId: id(receipt.requestId, 'Activity operation is invalid.', 'CONTROL_PROTOCOL_ERROR'),
        activityId: id(receipt.activityId, 'Activity ID is invalid.', 'CONTROL_PROTOCOL_ERROR'), diskDurability: 'confirmed', replayed: receipt.replayed } } }
  }
  if (operation === 'demand.activity.inspect') {
    if (result.diskDurability !== 'confirmed') throw new AgentMuxError('Activity observation is unconfirmed.', 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: {
      demandId: id(result.demandId, 'Goal ID is invalid.', 'CONTROL_PROTOCOL_ERROR'), requestId: id(result.requestId, 'Activity operation is invalid.', 'CONTROL_PROTOCOL_ERROR'),
      activity: result.activity === null ? null : parseControlDemandActivity(result.activity), diskDurability: 'confirmed' } }
  }
  // Narrow each result shape before reconstructing its correlated receipt union.
  if (operation === 'settings.channels.header.inspect' || operation === 'settings.channels.header.configure') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: parseSettingsPreferenceResult(operation, result) }
  if (isSettingsPreferenceMethod(operation)) return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: parseSettingsPreferenceResult(operation, result) }
  if (operation === 'demand.activity.collection') {
    if (result.diskDurability !== 'confirmed' || !Array.isArray(result.groups)) throw new AgentMuxError('Activity collection is unconfirmed.', 'CONTROL_PROTOCOL_ERROR')
    const groups = result.groups.map(value => {
      const group = object(value, 'Activity Goal group is invalid.', 'CONTROL_PROTOCOL_ERROR')
      if (!Array.isArray(group.activities)) throw new AgentMuxError('Original Goal activities are unavailable.', 'CONTROL_PROTOCOL_ERROR')
      return { demandId: id(group.demandId, 'Activity Goal ID is invalid.', 'CONTROL_PROTOCOL_ERROR'), activities: group.activities.map(parseControlDemandActivity) }
    })
    if (new Set(groups.map(group => group.demandId)).size !== groups.length) throw new AgentMuxError('Activity collection repeats a Goal.', 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { groups, diskDurability: 'confirmed' } }
  }
  if (operation === 'demand.activity.read') {
    if (result.diskDurability !== 'confirmed' || !Array.isArray(result.activities)) throw new AgentMuxError('Activity read is unconfirmed.', 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: {
      demandId: id(result.demandId, 'Goal ID is invalid.', 'CONTROL_PROTOCOL_ERROR'), activities: result.activities.map(parseControlDemandActivity), diskDurability: 'confirmed' } }
  }
  if (operation === 'demand.decision-log') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { demandId: id(result.demandId, 'Control demand id is invalid.', 'CONTROL_PROTOCOL_ERROR'), decisions: parseDemandDecisions(result.decisions) } }
  if (operation === 'browser.create' || operation === 'browser.close') {
    const receipt = parseBrowserLifecycleReceipt(result.receipt)
    if (receipt.intent.kind !== (operation === 'browser.create' ? 'create' : 'close')) throw new AgentMuxError('Browser lifecycle receipt belongs to another intent.', 'CONTROL_PROTOCOL_ERROR')
    if (operation === 'browser.close') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { receipt } }
    const target = result.target === undefined ? undefined : parseBrowserTarget(result.target)
    if (target && target.id !== receipt.browserId || receipt.status === 'created' && (!target || target.status !== 'ready')) throw new AgentMuxError('Browser creation has no original target confirmation.', 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { receipt, ...(target ? { target } : {}) } }
  }
  if (operation === 'browser.release') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId,
    ok: true, operation, result: { receipt: parseBrowserReleaseReceipt(result.receipt) } }
  if (operation === 'browser.restore') {
    const target = parseBrowserTarget(result.target)
    if (target.source !== 'embedded' || target.status !== 'ready' || !target.navigationId ||
        target.resource !== undefined && target.resource.state !== 'live') {
      throw new AgentMuxError('The original Browser restoration observation is unconfirmed.', 'CONTROL_PROTOCOL_ERROR')
    }
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { target } }
  }
  if (operation === 'browser.agent-workspace.prepare') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: parseBrowserAgentWorkspaceResult(result) }
  if (operation === 'browser.targets') return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: parseBrowserTargetsResult(result) }
  if (isBrowserTaskControlOperation(operation)) {
    const { operation: _, ...body } = parseBrowserTaskControlResult(operation, result)
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: body } as AgentMuxControlSuccessReceipt
  }
  if (operation === 'browser.run') {
    return {
      schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
      requestId,
      ok: true,
      operation,
      // result 是程序的返回值，**故意不校验形状**——它是 Agent 自己那段程序 return 的东西，我们没有
      // 立场说它该长什么样。缺席（程序什么都没 return）是合法的，收成 undefined。
      result: {
        result: result.result,
        logs: scriptLogs(result.logs),
        outcome: browserRunOutcome(result.outcome),
        runOperation: browserOperation(result.runOperation)
      }
    }
  }
  if (operation === 'browser.history') {
    if (!Array.isArray(result.operations) || result.operations.length > 10_000) throw new AgentMuxError('Control browser history is invalid.', 'CONTROL_PROTOCOL_ERROR')
    return { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId, ok: true, operation, result: { operations: result.operations.map(browserOperation), ...(result.warning === undefined ? {} : { warning: text(result.warning, 'Browser history warning', 'CONTROL_PROTOCOL_ERROR') }) } }
  }
  if (operation === 'browser.replay') {
    if (result.mode === 'preview') {
      return {
        schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
        requestId,
        ok: true,
        operation,
        result: { mode: 'preview', plan: browserReplayPlan(result.plan) }
      }
    }
    const mode = result.mode === 'step' ? 'step' : 'run'
    return {
      schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
      requestId,
      ok: true,
      operation,
      result: { mode, result: result.result, logs: scriptLogs(result.logs), outcome: browserRunOutcome(result.outcome), runOperation: browserOperation(result.runOperation) }
    }
  }
  if (operation === 'browser.stop' || operation === 'browser.operation') {
    const original = result.runOperation === null || result.runOperation === undefined ? null : browserOperation(result.runOperation)
    let resultRead: import('./browser-result-read.js').BrowserResultReadProjection | undefined
    if (operation === 'browser.operation' && result.resultRead !== undefined) {
      try { resultRead = parseBrowserResultReadProjection(result.resultRead, original?.id ?? '', original?.browserId) }
      catch {
        resultRead = { sequence: null, status: 'unavailable', warning: 'The retained result projection could not be verified. The original operation remains available.' }
      }
    }
    // 两条的回执形状相同（一个可为 null 的 operation），所以合成一条臂：分开写两遍同样的解析是
    // 第二份事实，改一处忘另一处时两条会对同一份 wire 数据给出不同答案。
    //
    // `null` 必须是**合法答案**而不是解析失败：查不到那条 id 是一次成功的回答（id 可能来自另一台机器、
    // 或早被日志轮转掉了）。把它读成协议错误会让调用方以为 Browser 坏了——RED-LINES 第 2 类。
    return {
      schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
      requestId,
      ok: true,
      operation,
      result: {
        runOperation: original, ...(resultRead ? { resultRead } : {})
      }
    }
  }
  if (operation === 'browser.subscribe') {
    // 不并进上面那条合成臂，尽管 `runOperation` 的读法一模一样：这一支多一个 `gap`，而 `gap` 的取舍
    // 与 `runOperation` 的相反——缺席的 `runOperation` 是合法的「查不到」，缺席的 `gap` 必须读成
    // `null`（没有缺口）**且不许缺省成一个假的缺口**。合到一起写的话，`gap` 只能靠一个可选字段挂在
    // 那条臂上，于是 `browser.stop` 的回执里凭空出现一个 `gap` 字段——那是把两件事写进一个形状。
    const gap = result.gap
    return {
      schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
      requestId,
      ok: true,
      operation,
      result: {
        runOperation: result.runOperation === null || result.runOperation === undefined
          ? null
          : browserOperation(result.runOperation),
        // 缺席 = 没有缺口。有值时 `droppedThrough` 必须真的读出来并校验：这个数字是客户端判断
        // 「我手上这份时间线不完整」的唯一依据，读不出来时**抛**而不是折成 null——把一个读不懂的
        // 缺口标记折成"没有缺口"，等于替服务端撒一个它没说的谎。
        gap: gap === null || gap === undefined
          ? null
          : { droppedThrough: sequence(object(gap, 'Control browser subscribe gap is invalid.', 'CONTROL_PROTOCOL_ERROR').droppedThrough) }
      }
    }
  }
  return assertUnhandledReceipt(operation)
}

/** 事件序号的线上读法。非安全整数或负数都抛——游标算错的后果是静默丢事件，不是一次显眼的失败。 */
function sequence(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new AgentMuxError('Control browser event sequence is invalid.', 'CONTROL_PROTOCOL_ERROR')
  }
  return value
}

function browserOperation(value: unknown): AgentMuxControlBrowserOperation {
  const source = object(value, 'Control browser operation is invalid.', 'CONTROL_PROTOCOL_ERROR')
  const operator = object(source.operator, 'Control browser operation operator is invalid.', 'CONTROL_PROTOCOL_ERROR')
  if (!Array.isArray(source.steps) || source.steps.length > 10_000) {
    throw new AgentMuxError('Control browser operation steps are invalid.', 'CONTROL_PROTOCOL_ERROR')
  }
  const operationId = identity(source.id, 'Control browser operation id is invalid.', 'CONTROL_PROTOCOL_ERROR')
  const browserId = identity(source.browserId, 'Control browser operation browser id is invalid.', 'CONTROL_PROTOCOL_ERROR')
  let completion: AgentMuxControlBrowserOperation['completion'], completionWarning: string | undefined
  if (source.completion !== undefined) {
    try { completion = parseBrowserCompletionFacts(source.completion, { operationId, browserId }) }
    catch { completionWarning = BROWSER_COMPLETION_UNAVAILABLE_WARNING }
  }
  const lifecycleIntent = source.lifecycleIntent === undefined ? undefined : parseBrowserLifecycleIntent(source.lifecycleIntent)
  const lifecycleReceipt = source.lifecycleReceipt === undefined ? undefined : parseBrowserLifecycleReceipt(source.lifecycleReceipt)
  if (lifecycleReceipt && (lifecycleReceipt.operationId !== operationId || lifecycleReceipt.browserId !== browserId || !lifecycleIntent ||
      JSON.stringify(lifecycleIntent) !== JSON.stringify(lifecycleReceipt.intent))) throw new AgentMuxError('Browser lifecycle receipt belongs to another original operation or intent.', 'CONTROL_PROTOCOL_ERROR')
  const warning = [source.warning === undefined ? undefined : text(source.warning, 'Control browser operation warning is invalid.', 'CONTROL_PROTOCOL_ERROR'),
    completionWarning].filter(Boolean).join(' ')
  return {
    id: operationId,
    browserId,
    operator: {
      id: identity(operator.id, 'Control browser operation operator id is invalid.', 'CONTROL_PROTOCOL_ERROR'),
      name: text(operator.name, 'Control browser operation operator name is invalid.', 'CONTROL_PROTOCOL_ERROR'),
      ...(operator.providerId === undefined ? {} : { providerId: identity(operator.providerId, 'Control browser operation provider id is invalid.', 'CONTROL_PROTOCOL_ERROR') })
    },
    startedAt: finiteNumber(source.startedAt, 'Control browser operation start is invalid.'),
    ...(source.finishedAt === undefined ? {} : { finishedAt: finiteNumber(source.finishedAt, 'Control browser operation finish is invalid.') }),
    phase: text(source.phase, 'Control browser operation phase is invalid.', 'CONTROL_PROTOCOL_ERROR'),
    summary: text(source.summary, 'Control browser operation summary is invalid.', 'CONTROL_PROTOCOL_ERROR'),
    url: text(source.url, 'Control browser operation url is invalid.', 'CONTROL_PROTOCOL_ERROR'),
    steps: source.steps,
    ...(lifecycleIntent ? { lifecycleIntent } : {}),
    ...(lifecycleReceipt ? { lifecycleReceipt } : {}),
    ...(source.replayOf === undefined ? {} : { replayOf: identity(source.replayOf, 'Control browser operation replay id is invalid.', 'CONTROL_PROTOCOL_ERROR') }),
    ...(completion ? { completion } : {}),
    ...(source.control === undefined ? {} : { control: parseBrowserControl(source.control) }),
    ...(warning ? { warning } : {})
  }
}

function browserReplayPlan(value: unknown): AgentMuxControlBrowserReplayPlan {
  const source = object(value, 'Control browser replay plan is invalid.', 'CONTROL_PROTOCOL_ERROR')
  if (source.schema !== 'agentmux.browser-replay.v1') throw new AgentMuxError('Control browser replay plan schema is invalid.', 'CONTROL_PROTOCOL_ERROR')
  if (!Array.isArray(source.steps) || source.steps.length > 10_000) throw new AgentMuxError('Control browser replay plan steps are invalid.', 'CONTROL_PROTOCOL_ERROR')
  return {
    schema: 'agentmux.browser-replay.v1',
    operationId: identity(source.operationId, 'Control browser replay plan operation id is invalid.', 'CONTROL_PROTOCOL_ERROR'),
    url: text(source.url, 'Control browser replay plan url is invalid.', 'CONTROL_PROTOCOL_ERROR'),
    steps: source.steps
  }
}

const MAX_SCRIPT_LOG_LINES = 10_000

function scriptLogs(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_SCRIPT_LOG_LINES) throw new AgentMuxError('Control browser run logs are invalid.', 'CONTROL_PROTOCOL_ERROR')
  return value.map((line) => text(line, 'Browser script log', 'CONTROL_PROTOCOL_ERROR'))
}

/**
 * 四分类结局的线上解析。
 *
 * 这里**不给任何缺省值**：`kind` 认不出来就抛，不折成 `indeterminate`，也不折成 `completed`。
 * 折成 `completed` 显然是在撒谎；折成 `indeterminate` 看起来"保守"，其实是把一个协议缺陷
 * （两侧版本不一致）伪装成一次正常的不确定结局，于是没有人会去修它。
 */
function browserRunOutcome(value: unknown): AgentMuxControlBrowserRunOutcome {
  const source = object(value, 'Control browser run outcome is invalid.', 'CONTROL_PROTOCOL_ERROR')
  if (source.kind === 'completed') return { kind: source.kind }
  if (source.kind === 'script-failed' || source.kind === 'stopped' || source.kind === 'indeterminate') {
    return { kind: source.kind, message: text(source.message, 'Browser run outcome message', 'CONTROL_PROTOCOL_ERROR') }
  }
  throw new AgentMuxError('Control browser run outcome is invalid.', 'CONTROL_PROTOCOL_ERROR')
}

/**
 * 回执解析的穷尽出口。与上面 {@link assertUnhandledOperation} 同形，理由也是同一条：这条 if 链此前
 * 在 `source.operation: unknown` 上比较，永远收窄不到 `never`，尾巴只是一句运行时 throw——往联合里
 * 加一个操作而忘了在这里加解析臂，tsc 全程沉默，要到线上收到那份回执时才炸成 `CONTROL_PROTOCOL_ERROR`，
 * 而且错误信息说的是"回执非法"，不是"我们没实现这一臂"。
 *
 * 修法是先过一次成员判定把 `unknown` 收成联合，后面的比较才真正收窄，遗漏当场就是 TS2345。
 * `browser.run` 是第 14 个操作，正是这条修补想拦住的那类遗漏。
 */
function assertUnhandledReceipt(operation: never): never {
  throw new AgentMuxError(`Control receipt operation is not handled: ${String(operation)}`, 'CONTROL_PROTOCOL_ERROR')
}

function candidates(value: unknown): Array<{ agentSessionId: string; regionIds: string[] }> | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > MAX_TAB_REGIONS) throw new AgentMuxError('Control error candidates are invalid.', 'CONTROL_PROTOCOL_ERROR')
  const result = value.map((item) => {
    const source = object(item, 'Control error candidates are invalid.', 'CONTROL_PROTOCOL_ERROR')
    if (!Array.isArray(source.regionIds) || source.regionIds.length > MAX_TAB_REGIONS) throw new AgentMuxError('Control error candidates are invalid.', 'CONTROL_PROTOCOL_ERROR')
    return { agentSessionId: identity(source.agentSessionId, 'Control error candidates are invalid.', 'CONTROL_PROTOCOL_ERROR'), regionIds: source.regionIds.map((regionId) => identity(regionId, 'Control error candidates are invalid.', 'CONTROL_PROTOCOL_ERROR')) }
  })
  if (new Set(result.map(({ agentSessionId }) => agentSessionId)).size !== result.length) throw new AgentMuxError('Control error candidates are invalid.', 'CONTROL_PROTOCOL_ERROR')
  return result
}

function controlErrorCode(value: unknown): AgentMuxControlErrorCode {
  return (AGENTMUX_CONTROL_ERROR_CODES as readonly unknown[]).includes(value)
    ? value as AgentMuxControlErrorCode
    : 'CONTROL_FAILED'
}

export function parseAgentMuxControlReceipt(value: unknown): AgentMuxControlReceipt {
  const source = object(value, 'Control receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
  const operation = Object.getOwnPropertyDescriptor(source, 'operation')
  if (operation && !('value' in operation)) throw new AgentMuxError('Control receipt operation must be data.', 'CONTROL_PROTOCOL_ERROR')
  if (isToolkitOperation(operation?.value) || operation?.value === 'settings.executors.refresh' ||
    operation?.value === 'settings.hosts.list' || operation?.value === 'settings.hosts.test') {
    // Validate header descriptors before reads; the original typed result codec
    // owns nested payloads, independently of the opaque Settings JSON depth.
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'ok', 'operation', 'result', 'error'], 'CONTROL_PROTOCOL_ERROR')
    settingsResourceEnvelope(source, ['schemaVersion', 'requestId', 'ok', 'operation', source.ok === true ? 'result' : 'error'], 'CONTROL_PROTOCOL_ERROR')
    const { result: _result, ...header } = source
    settingsResourceRecord(header, 'CONTROL_PROTOCOL_ERROR')
  }
  if (isSpaceControlOperation(operation?.value)) {
    const ok = Object.getOwnPropertyDescriptor(source, 'ok')
    if (ok && !('value' in ok)) throw new AgentMuxError('Control receipt status must be data.', 'CONTROL_PROTOCOL_ERROR')
    if (ok?.value === true) return parseSpaceControlSuccessReceipt(source)
  }
  if (operation?.value === 'focus' && Object.getOwnPropertyDescriptor(source, 'ok')?.value === true) return parseDesktopFocusSuccessReceipt(source)
  if (source.schemaVersion !== AGENTMUX_CONTROL_SCHEMA_VERSION) throw new AgentMuxError('Control receipt version is invalid.', 'CONTROL_PROTOCOL_ERROR')
  if (source.ok === true) {
    if (source.error !== undefined) throw new AgentMuxError('Control receipt must contain exactly one result or error.', 'CONTROL_PROTOCOL_ERROR')
    return parseSuccessReceipt(source)
  }
  if (source.ok !== false) throw new AgentMuxError('Control receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
  if (source.result !== undefined) throw new AgentMuxError('Control receipt must contain exactly one result or error.', 'CONTROL_PROTOCOL_ERROR')
  const error = rpcRecord(source.error, ['code', 'message', 'candidates', 'controlFailure', 'cause', 'details'], 'CONTROL_PROTOCOL_ERROR')
  const code = controlErrorCode(error.code)
  if (code === 'CONTROL_FAILED' && error.code !== 'CONTROL_FAILED') throw new AgentMuxError('Control error receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
  const message = text(error.message, 'Control error message', 'CONTROL_PROTOCOL_ERROR')
  if (code === 'MESSAGE_TARGET_NOT_UNIQUE' && (Object.hasOwn(error, 'cause') || Object.hasOwn(error, 'controlFailure') || Object.hasOwn(error, 'details'))) {
    throw new AgentMuxError('Addressing candidates cannot carry input failure facts.', 'CONTROL_PROTOCOL_ERROR')
  }
  const details = error.details
  if (details && typeof details === 'object' && ['browser-open-profile-mismatch', 'browser-open-identity-mismatch'].includes(Object.getOwnPropertyDescriptor(details, 'kind')?.value)) {
    if (code !== 'LAUNCH_RESULT_MISMATCH') throw new AgentMuxError('Browser mismatch facts require their original error code.', 'CONTROL_PROTOCOL_ERROR')
    parseBrowserOpenMismatch(details)
  }
  const cause = error.cause === undefined ? undefined : parseAgentMuxErrorData(error.cause)
  if (cause?.code === 'MESSAGE_TARGET_NOT_UNIQUE') throw new AgentMuxError('Addressing candidates require their original Control union.', 'CONTROL_PROTOCOL_ERROR')
  const controlFailure = error.controlFailure === undefined ? undefined : parseAgentMuxErrorData({ code, message, controlFailure: error.controlFailure }).controlFailure
  if (cause?.controlFailure && controlFailure && (cause.controlFailure.disposition !== controlFailure.disposition ||
      cause.controlFailure.confirmedInputBytes !== controlFailure.confirmedInputBytes)) {
    throw new AgentMuxError('Original input failure facts are inconsistent.', 'CONTROL_PROTOCOL_ERROR')
  }
  const parsedError = code === 'MESSAGE_TARGET_NOT_UNIQUE'
    ? { code, message, candidates: candidates(error.candidates) ?? (() => { throw new AgentMuxError('Control error candidates are required.', 'CONTROL_PROTOCOL_ERROR') })() }
    : !Object.hasOwn(error, 'candidates')
      ? { code, message, ...(details === undefined ? {} : { details }), ...(cause === undefined ? {} : { cause }), ...(controlFailure === undefined ? {} : { controlFailure }) }
      : (() => { throw new AgentMuxError('Control error candidates are invalid.', 'CONTROL_PROTOCOL_ERROR') })()
  return {
    schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
    requestId: source.requestId === null ? null : id(source.requestId, 'Control error receipt is invalid.', 'CONTROL_PROTOCOL_ERROR'),
    ok: false,
    operation: source.operation === null ? null : isAgentMuxControlOperation(source.operation) ? source.operation : (() => { throw new AgentMuxError('Control error receipt is invalid.', 'CONTROL_PROTOCOL_ERROR') })(),
    error: parsedError
  }
}
