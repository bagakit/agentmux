import { parseAgentStopReceipt } from './agent-stop-receipt.js'
import { parseAgentTakeoverSource, parseAgentTakeoverProvenance, parseTakeoverAutomationReceipt } from './agent-takeover.js'
import { isExecutionDiagnosticCode, type AgentExecutionSourceDiagnostics } from './agent-execution-source-diagnostics.js'
import { parseAgentToolExecutionBinding } from './agent-tool-execution.js'
import { parseAdoptedHostRoute } from './host-route.js'
import { parseSurveyOrganization, parseSurveyCollectionChange, parseSurveyZoneIds, parseSurveyPageReferences, parseSurveySelection, parseSurveyProfileView, parseSurveyPinChange, parseSurveyPinnedReferences } from './survey-organization.js'
import { AGENTMUX_CONTROL_MAX_MESSAGE_BYTES, type AgentMuxControlSuccessReceipt } from './control.js'
import { AgentMuxError, parseAgentExecutionReference, parseAgentExecutionFailure } from './errors.js'
import { parseAgentExecutionInspection } from './public-rpc-agent-execution.js'
import { parseAgentForkSource } from './agent-fork.js'
import { parseAgentSpawnCreator } from './agent-spawn.js'
import { parseAgentNativeResumeSource } from './agent-native-sessions.js'
import { parseMoteMainCreationIntent } from './spatial-agent-open-contract.js'
import { AGENT_OPEN_LAUNCH_FIELDS, parseAgentOpenLaunchFields, parseCoordinatorAgentReference, parseAgentAssociationResource } from './agent-open-contract.js'
import { parseNameChangeRecord } from './display-label.js'
import { settingsResourceEnvelope } from './settings-resource-json.js'
import { SPLIT_DIRECTIONS, isSplitDirection } from './split-direction-ssot.js'
import { parseAgentMuxCreationOrigin } from './agent-creation-admission.js'
import { parseMoteQuickDefaults, parseMoteDefaultConversation, parseMotePreferencesReadInput, parseMotePreferencesSaveInput,
  parseMotePreferencesReadResult, parseMotePreferencesSaveResult, moteExecutorPriority } from './mote/preferences.js'
import { AGENTMUX_AGENT_RECOVERY_PRESENTATIONS, AGENTMUX_AGENT_PRESENTATION_NAME_SOURCES, type AgentMuxAgentPresentationNameSource, type AgentMuxSpaceAddress, type AgentMuxSpaceCatalog, type AgentMuxSpaceControlRequest, type AgentMuxSpaceControlResult,
  type AgentMuxSpaceDestination, type AgentMuxSpaceMutationReport, type AgentMuxSpaceSelector, type AgentMuxSpatialSave, type AgentMuxSpaceBindingTarget, type AgentMuxSpaceBindingReport, type AgentMuxSpaceRegionFact, type AgentMuxMotePresentation, type AgentMuxMoteConversationReference, type AgentMuxSurveyOrganization
} from './space-control.js'

import { isProjectTopicZone } from './project-topic.js'
const MAX_SPATIAL_ID_BYTES = 16 * 1024
const MAX_ITEMS = 4096
type Code = 'INVALID_CONTROL_REQUEST' | 'CONTROL_PROTOCOL_ERROR' | 'INVALID_CLI_ARGUMENT'
const fail = (message: string, code: Code): never => { throw new AgentMuxError(message, code) }
const fields = (value: unknown, allowed: readonly string[], code: Code) => settingsResourceEnvelope(value, allowed, code)

function string(value: unknown, name: string, code: Code, max = AGENTMUX_CONTROL_MAX_MESSAGE_BYTES): string {
  if (typeof value !== 'string' || Buffer.byteLength(value) > max) return fail(`${name} is invalid.`, code)
  return value
}
/** Validate only the finite safe metadata exposed by the original Source. */
function executionSourceDiagnostics(value: unknown, expected: { sourceRuntimeId: string; reference: ReturnType<typeof parseAgentExecutionReference> }, code: Code): AgentExecutionSourceDiagnostics {
  const item = fields(value, ['sourceRuntimeId', 'reference', 'state', 'helpers', 'failure', 'connection', 'lastCreationFailure', 'notices'], code)
  const reference = parseAgentExecutionReference(item.reference)
  if (item.sourceRuntimeId !== expected.sourceRuntimeId || reference.bindingId !== expected.reference.bindingId || reference.agentSessionId !== expected.reference.agentSessionId || reference.createOperationId !== expected.reference.createOperationId)
    fail('Source diagnostics identify another original operation.', code)
  const helpers = fields(item.helpers, ['frontend', 'executor'], code)
  const helper = (value: unknown): AgentExecutionSourceDiagnostics['helpers']['executor'] => {
    const h = fields(value, ['start', 'cursor', 'ownerInstanceId'], code), start = fields(h.start, ['outcome', 'runId'], code)
    const outcome = member(start.outcome, ['confirmed', 'unknown', 'not-submitted'], 'Helper start', code)
    if (outcome !== 'confirmed' && start.runId !== null) fail('An unconfirmed helper cannot claim a Run.', code)
    return { start: { outcome, runId: outcome === 'confirmed' ? spaceControlId(start.runId, 'Helper Run', code) : null },
      cursor: h.cursor === null ? null : nameRevision(h.cursor, code), ownerInstanceId: nullableId(h.ownerInstanceId, 'Native instance', code) }
  }
  const failure = item.failure === undefined ? undefined : (() => {
    const f = fields(item.failure, ['hostId', 'role', 'stage', 'code', 'frame'], code)
    const frame = (() => {
      const b = fields(f.frame, ['startByte', 'endByte', 'bytes', 'sha256', 'syntax'], code)
      const startByte = nameRevision(b.startByte, code), endByte = nameRevision(b.endByte, code), bytes = nameRevision(b.bytes, code)
      if (endByte <= startByte || bytes !== endByte - startByte - 1 || typeof b.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(b.sha256)) fail('Protocol frame provenance is invalid.', code)
      return { startByte, endByte, bytes, sha256: b.sha256 as string, syntax: member(b.syntax, ['invalid-json'], 'Frame syntax', code) }
    })()
    return { hostId: spaceControlId(f.hostId, 'Failure Host', code), role: member(f.role, ['frontend', 'executor'], 'Failure role', code),
      stage: member(f.stage, ['attach'], 'Failure stage', code),
      code: member(f.code, ['EXECUTION_PROTOCOL_INVALID_FRAME'], 'Failure code', code), frame }
  })()
  const diagnosticCode = (value: unknown) => isExecutionDiagnosticCode(value) ? value : fail('Source diagnostic code is invalid.', code)
  const connection = item.connection === undefined ? undefined : (() => {
    const view = fields(item.connection, ['state','code'], code)
    const state = member(view.state, ['connected', 'unconfirmed', 'unavailable'], 'Original connection state', code)
    if (state === 'connected') {
      if (Object.hasOwn(view, 'code')) fail('A connected observation cannot claim a connection fault.', code)
      return { state }
    }
    return { state, code: diagnosticCode(view.code) }
  })()
  const lastCreationFailure = item.lastCreationFailure === undefined ? undefined : (() => {
    const view = fields(item.lastCreationFailure, ['hostId', 'role', 'stage', 'code'], code)
    return { hostId: spaceControlId(view.hostId, 'Failure Host', code),
      role: member(view.role, ['agent', 'frontend', 'executor'], 'Failure role', code),
      stage: member(view.stage, ['resolve', 'inventory', 'prepare', 'start', 'attach', 'create'], 'Failure stage', code),
      code: diagnosticCode(view.code) }
  })()
  const notices = item.notices === undefined ? undefined : unique(list(item.notices, value => {
    const view = fields(value, ['role', 'capability', 'state', 'code'], code)
    return { role: member(view.role, ['frontend', 'executor'], 'Notice role', code),
      capability: member(view.capability, ['hooks', 'skills', 'mcp', 'agent-control'], 'Notice capability', code),
      state: member(view.state, ['unqualified', 'unverified', 'unsupported', 'unconfigured'], 'Notice state', code),
      ...(view.code === undefined ? {} : { code: diagnosticCode(view.code) }) }
  }, 'Source notices', code), notice => JSON.stringify([notice.role, notice.capability]), 'Source notices', code)
  const state = member(item.state, ['matched', 'unconfirmed'], 'Source diagnostic scope', code)
  const executionHelpers = { frontend: helper(helpers.frontend), executor: helper(helpers.executor) }
  if (state === 'unconfirmed' && (failure || connection || lastCreationFailure || notices || Object.values(executionHelpers).some(helper =>
    helper.start.outcome !== 'unknown' || helper.cursor !== null || helper.ownerInstanceId !== null)))
    fail('Unconfirmed Source identity cannot claim helper or failure facts.', code)
  return { sourceRuntimeId: expected.sourceRuntimeId, reference, state, helpers: executionHelpers, ...(failure ? { failure } : {}),
    ...(connection ? { connection } : {}), ...(lastCreationFailure ? { lastCreationFailure } : {}), ...(notices ? { notices } : {}) }
}

/** Spatial IDs may contain a directory or canonical File path; Session/Run IDs retain their smaller bound. */
export function spaceControlId(value: unknown, name: string, code: Code, spatial = false): string {
  const result = string(value, name, code, spatial ? MAX_SPATIAL_ID_BYTES : 512)
  if (!result.trim() || result === 'self' || /[\0\r\n]/u.test(result)) return fail(`${name} requires an exact ID.`, code)
  return result
}
function bool(value: unknown, name: string, code: Code): boolean {
  if (typeof value !== 'boolean') return fail(`${name} must be boolean.`, code)
  return value
}
function member<T extends string>(value: unknown, members: readonly T[], name: string, code: Code): T {
  if (members.includes(value as T)) return value as T
  return fail(`${name} is invalid.`, code)
}
function list<T>(value: unknown, parse: (item: unknown) => T, name: string, code: Code): T[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > MAX_ITEMS ||
    Reflect.ownKeys(value).length !== value.length + 1) return fail(`${name} is invalid.`, code)
  return Array.from({ length: value.length }, (_, index) => {
    const entry = Object.getOwnPropertyDescriptor(value, String(index))
    if (!entry?.enumerable || !('value' in entry)) return fail(`${name} is invalid.`, code)
    return parse(entry.value)
  })
}
function unique<T>(values: T[], key: (item: T) => string, name: string, code: Code): T[] {
  if (new Set(values.map(key)).size !== values.length) return fail(`${name} contains duplicate IDs.`, code)
  return values
}
function budget(value: unknown, code: Code): void {
  if (Buffer.byteLength(JSON.stringify(value)) > AGENTMUX_CONTROL_MAX_MESSAGE_BYTES) fail('Space Control envelope exceeds its byte budget.', code)
}
function nullableString(value: unknown, name: string, code: Code): string | null {
  return value === null ? null : string(value, name, code)
}
function nameRevision(value: unknown, code: Code): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail('An exact nonnegative name revision is required.', code)
  return value as number
}
function derivedNameSource(value: unknown, code: Code): { nameSource?: 'derived' } {
  return value === undefined ? {} : { nameSource: member(value, ['derived'], 'Name source', code) }
}
function nullableId(value: unknown, name: string, code: Code, spatial = false): string | null {
  return value === null ? null : spaceControlId(value, name, code, spatial)
}
function agentOrder(value: unknown, code: Code) {
  return unique(list(value, entry => {
    const item = fields(entry, ['hostId', 'agentSessionId'], code)
    return { hostId: spaceControlId(item.hostId, 'Host', code), agentSessionId: spaceControlId(item.agentSessionId, 'Agent Session', code) }
  }, 'Agent order', code), item => JSON.stringify([item.hostId, item.agentSessionId]), 'Agent order', code)
}

export function parseSpaceControlSelector(value: unknown, code: Code): AgentMuxSpaceSelector {
  const source = fields(value, ['spaceId', 'zoneId', 'tabId', 'regionId', 'displayWorkspaceId', 'groupId'], code)
  const target: AgentMuxSpaceSelector = {}
  for (const key of ['spaceId', 'zoneId', 'tabId', 'regionId', 'displayWorkspaceId', 'groupId'] as const) {
    if (Object.hasOwn(source, key)) target[key] = spaceControlId(source[key], key, code, key === 'spaceId' || key === 'zoneId' || key === 'tabId' || key === 'regionId')
  }
  return target
}
const selector = parseSpaceControlSelector
function destination(value: unknown, code: Code): AgentMuxSpaceDestination {
  const source = fields(value, ['spaceId', 'zoneId', 'tabId', 'regionId', 'displayWorkspaceId', 'groupId', 'newTab', 'split', 'newZone'], code)
  const selected = Object.fromEntries(['spaceId', 'zoneId', 'tabId', 'regionId', 'displayWorkspaceId', 'groupId'].filter(key => Object.hasOwn(source, key)).map(key => [key, source[key]]))
  const result: AgentMuxSpaceDestination = selector(selected, code)
  if (Object.hasOwn(source, 'newTab') && bool(source.newTab, 'newTab', code)) result.newTab = true
  if (Object.hasOwn(source, 'split')) result.split = member(source.split, SPLIT_DIRECTIONS, 'split', code)
  if (result.split && !result.regionId) fail('Split requires an exact Region; discover it with amux space ls --zone <zone-id>.', code)
  if (result.newTab && (result.tabId || result.regionId || result.split)) fail('New Tab cannot also target a Tab or Region.', code)
  if (Object.hasOwn(source, 'newZone')) {
    const resource = fields(source.newZone, ['kind', 'projectId', 'sourceWorkspaceId', 'path', 'branch', 'createBranch', 'registerExisting'], code)
    const projectId = spaceControlId(resource.projectId, 'Resource Project', code, true)
    const sourceWorkspace = Object.hasOwn(resource, 'sourceWorkspaceId')
      ? { sourceWorkspaceId: spaceControlId(resource.sourceWorkspaceId, 'Resource Workspace', code) } : {}
    const path = string(resource.path, 'Zone directory', code, MAX_SPATIAL_ID_BYTES)
    if (!path.length || path.includes('\0')) fail('Zone directory is invalid.', code)
    if (resource.kind === 'directory') {
      fields(resource, ['kind', 'projectId', 'sourceWorkspaceId', 'path'], code)
      result.newZone = { kind: 'directory', projectId, ...sourceWorkspace, path }
    } else if (resource.kind === 'worktree') {
      const branch = string(resource.branch, 'Worktree branch', code, MAX_SPATIAL_ID_BYTES)
      if (!branch.length || branch.includes('\0')) fail('Worktree branch is invalid.', code)
      const createBranch = bool(resource.createBranch, 'createBranch', code)
      const registerExisting = Object.hasOwn(resource, 'registerExisting')
        ? bool(resource.registerExisting, 'registerExisting', code)
        : undefined
      if (registerExisting && createBranch) fail('registerExisting cannot be combined with createBranch.', code)
      result.newZone = { kind: 'worktree', projectId, ...sourceWorkspace, path, branch, createBranch,
        ...(registerExisting === undefined ? {} : { registerExisting }) }
    } else fail('New Zone resource is invalid.', code)
    if (!result.spaceId || result.zoneId || result.tabId || result.regionId || result.split) fail('New Zone requires only an exact parent Space; discover it with amux space ls.', code)
    // Every new Zone opens its first Tab, whether the caller spells out --new-tab or not.
    result.newTab = true
  }
  if (!result.spaceId && !result.zoneId && !result.tabId && !result.regionId) {
    fail('A spatial target is required before opening or moving. Run amux space ls, then amux space ls --space <space-id>.', code)
  }
  if (!result.tabId && !result.regionId) result.newTab = true
  return result
}

export function isSpaceControlOperation(value: unknown): value is AgentMuxSpaceControlRequest['operation'] {
  if (value === 'space.agent-order' || value === 'space.survey-list') return true
  if (value === 'space.mote.preferences.read' || value === 'space.mote.preferences.save') return true
  return value === 'agent.open' || value === 'space.ls' || value === 'space.inspect' || value === 'space.mv' ||
    value === 'agent.rename' || value === 'agent.inspect' || value === 'space.rename' ||
    value === 'space.bind' || value === 'space.unbind' || value === 'open.file' ||
    value === 'agent.view' || value === 'space.view' || value === 'space.swap' || value === 'file.format' || value === 'file.build' || value === 'file.build.inspect' || value === 'file.build.cancel'
}

export function parseSpaceControlRequest(value: unknown, code: Code = 'INVALID_CONTROL_REQUEST'): AgentMuxSpaceControlRequest {
  const source = fields(value, ['schemaVersion', 'requestId', 'operation', 'target', 'presentation', 'directory', 'content', 'destination', 'focus', 'caller', 'fromRegionId', 'expectedAgentSessionId', 'agentSessionId', 'runtimeId', 'tabId', 'name', 'expectedNameRevision', 'fromLocation', 'binding', 'regionId', 'withRegionId', 'mode', 'path', 'zoneId', 'spaceId', 'displayWorkspaceId', 'groupId', 'split', 'buildId', 'kind', 'baseline', 'values', 'includeChoices', 'nameSource', 'order', 'expectedOrder', 'organization', 'expected', 'collection', 'pin', 'moteMain'], code)
  if (source.schemaVersion !== 5 || !isSpaceControlOperation(source.operation)) fail('Space Control request is invalid.', code)
  const operation = source.operation as AgentMuxSpaceControlRequest['operation']
  const base = { schemaVersion: 5 as const, requestId: spaceControlId(source.requestId, 'Request ID', code) }
  let request: AgentMuxSpaceControlRequest
  if (operation === 'space.survey-list') {
    fields(source, ['schemaVersion', 'requestId', 'operation', 'organization', 'expected', 'collection', 'pin'], code)
    if (Object.hasOwn(source, 'organization') !== Object.hasOwn(source, 'expected')) fail('Survey list writes require organization and its exact expected original value.', code)
    request = { ...base, operation, ...(Object.hasOwn(source, 'organization') ? {
      organization: parseSurveyOrganization(source.organization, code), expected: parseSurveyOrganization(source.expected, code) } : {}),
      ...(Object.hasOwn(source, 'collection') ? { collection: parseSurveyCollectionChange(source.collection, code) } : {}),
      ...(Object.hasOwn(source, 'pin') ? { pin: parseSurveyPinChange(source.pin, code) } : {}) }
  } else if (operation === 'space.agent-order') {
    fields(source, ['schemaVersion', 'requestId', 'operation', 'displayWorkspaceId', 'order', 'expectedOrder'], code)
    if (Object.hasOwn(source, 'expectedOrder') && !Object.hasOwn(source, 'order')) fail('Expected order requires an explicit order change.', code)
    request = { ...base, operation, displayWorkspaceId: spaceControlId(source.displayWorkspaceId, 'Display Workspace', code),
      ...(Object.hasOwn(source, 'order') ? { order: agentOrder(source.order, code) } : {}),
      ...(Object.hasOwn(source, 'expectedOrder') ? { expectedOrder: agentOrder(source.expectedOrder, code) } : {}) }
  } else if (operation === 'space.mote.preferences.read' || operation === 'space.mote.preferences.save') {
    const { schemaVersion: _schema, requestId: _id, operation: _operation, ...input } = source
    request = operation === 'space.mote.preferences.read'
      ? { ...base, operation, ...parseMotePreferencesReadInput(input, code) }
      : { ...base, operation, ...parseMotePreferencesSaveInput(input, code) }
  } else if (operation === 'agent.view' || operation === 'space.view') {
    const target = operation === 'agent.view' ? 'agentSessionId' : 'regionId'
    fields(source, ['schemaVersion', 'requestId', 'operation', target, 'mode', ...(operation === 'agent.view' ? ['runtimeId'] : [])], code)
    const mode = Object.hasOwn(source, 'mode') ? (operation === 'agent.view'
      ? member(source.mode, ['terminal', 'activity'] as const, 'Agent view mode', code)
      : member(source.mode, ['source', 'diff', 'preview'] as const, 'File view mode', code)) : undefined
    request = operation === 'agent.view'
      ? { ...base, operation, agentSessionId: spaceControlId(source.agentSessionId, 'Agent Session', code),
        ...(Object.hasOwn(source, 'runtimeId') ? { runtimeId: spaceControlId(source.runtimeId, 'Runtime', code) } : {}),
        ...(mode === undefined ? {} : { mode: mode as 'terminal' | 'activity' }) }
      : { ...base, operation, regionId: spaceControlId(source.regionId, 'File Region', code, true), ...(mode === undefined ? {} : { mode: mode as 'source' | 'diff' | 'preview' }) }
  } else if (operation === 'file.build.inspect' || operation === 'file.build.cancel') {
    fields(source, ['schemaVersion', 'requestId', 'operation', 'regionId', 'buildId'], code)
    request = { ...base, operation, regionId: spaceControlId(source.regionId, 'File Region', code, true), buildId: spaceControlId(source.buildId, 'File build', code) }
  } else if (operation === 'file.format' || operation === 'file.build') {
    fields(source, ['schemaVersion', 'requestId', 'operation', 'regionId'], code)
    request = { ...base, operation, regionId: spaceControlId(source.regionId, 'File Region', code, true) }
  } else if (operation === 'space.swap') {
    fields(source, ['schemaVersion', 'requestId', 'operation', 'regionId', 'withRegionId'], code)
    request = { ...base, operation, regionId: spaceControlId(source.regionId, 'Region', code, true), withRegionId: spaceControlId(source.withRegionId, 'Other Region', code, true) }
  } else if (operation === 'open.file') {
    fields(source, ['schemaVersion', 'requestId', 'operation', 'path', 'zoneId', 'spaceId', 'displayWorkspaceId', 'groupId', 'tabId', 'regionId', 'split', 'focus'], code)
    const path = string(source.path, 'Zone-relative file path', code, MAX_SPATIAL_ID_BYTES)
    if (!path.length || /[\0\r\n]/u.test(path)) fail('File path requires literal Zone-relative data.', code)
    if (Object.hasOwn(source, 'displayWorkspaceId') !== Object.hasOwn(source, 'groupId')) fail('File display placement requires both Workspace and Group IDs.', code)
    const regionPlacement = ['tabId', 'regionId', 'split'].some(key => Object.hasOwn(source, key))
    if (regionPlacement && !['tabId', 'regionId', 'split', 'displayWorkspaceId', 'groupId'].every(key => Object.hasOwn(source, key))) {
      fail('File Region placement requires an exact Tab, anchor Region, split direction, Display Workspace and Group.', code)
    }
    const split = source.split
    if (regionPlacement && (typeof split !== 'string' || !isSplitDirection(split))) fail('File split must be left, right, up or down.', code)
    request = { ...base, operation, path, zoneId: spaceControlId(source.zoneId, 'Zone', code, true), focus: bool(source.focus, 'focus', code),
      ...(Object.hasOwn(source, 'spaceId') ? { spaceId: spaceControlId(source.spaceId, 'Space', code, true) } : {}),
      ...(Object.hasOwn(source, 'displayWorkspaceId') ? { displayWorkspaceId: spaceControlId(source.displayWorkspaceId, 'Display Workspace', code), groupId: spaceControlId(source.groupId, 'Group', code) } : {}),
      ...(regionPlacement ? { tabId: spaceControlId(source.tabId, 'File Tab', code, true), regionId: spaceControlId(source.regionId, 'File anchor Region', code, true), split: split as import('./split-direction-ssot.js').SplitDirection } : {}) }
  } else if (operation === 'agent.rename') {
    fields(source, ['schemaVersion', 'requestId', 'operation', 'agentSessionId', 'name', 'expectedNameRevision', 'nameSource'], code)
    request = { ...base, operation, agentSessionId: spaceControlId(source.agentSessionId, 'Agent Session', code), name: nullableString(source.name, 'Display name', code), expectedNameRevision: nameRevision(source.expectedNameRevision, code), ...derivedNameSource(source.nameSource, code) }
  } else if (operation === 'space.rename') {
    fields(source, ['schemaVersion', 'requestId', 'operation', 'tabId', 'name', 'expectedNameRevision', 'nameSource'], code)
    request = { ...base, operation, tabId: spaceControlId(source.tabId, 'Tab', code, true), name: nullableString(source.name, 'Display name', code), expectedNameRevision: nameRevision(source.expectedNameRevision, code), ...derivedNameSource(source.nameSource, code) }
  } else if (operation === 'agent.inspect') {
    fields(source, ['schemaVersion', 'requestId', 'operation', 'agentSessionId'], code)
    request = { ...base, operation, agentSessionId: spaceControlId(source.agentSessionId, 'Agent Session', code) }
  } else if (operation === 'space.inspect' && source.presentation === 'appearance') {
    fields(source, ['schemaVersion', 'requestId', 'operation', 'target', 'presentation'], code)
    const target = fields(source.target, ['spaceId'], code)
    request = { ...base, operation, presentation: 'appearance', target: { spaceId: spaceControlId(target.spaceId, 'Space', code, true) } }
  } else if (operation === 'space.ls' || operation === 'space.inspect') {
    fields(source, ['schemaVersion', 'requestId', 'operation', 'target', 'presentation', ...(operation === 'space.ls' ? ['directory'] : [])], code)
    if (source.directory !== undefined && (source.directory !== true || source.presentation !== undefined)) fail('A Space directory read cannot include workface presentation.', code)
    const directory = source.directory === true ? { directory: true as const } : {}
    const titles = operation === 'space.ls' && source.presentation === 'titles'
    const presentation = !titles && Object.hasOwn(source, 'presentation') ? { presentation: source.presentation === 'status' ? 'status' as const : bool(source.presentation, 'presentation', code) } : {}
    if (operation === 'space.inspect' && source.target && typeof source.target === 'object' && Object.hasOwn(source.target, 'requestId')) {
      const target = fields(source.target, ['requestId'], code)
      request = { ...base, operation, target: { requestId: spaceControlId(target.requestId, 'Inspected Request ID', code) }, ...presentation }
    } else {
      const target = selector(source.target, code)
      if (operation === 'space.inspect' && !['spaceId', 'zoneId', 'tabId', 'regionId'].some(key => Object.hasOwn(target, key))) fail('Space inspect requires one exact Space, Zone, Tab, Region, or Request.', code)
      if (operation === 'space.ls' && (target.tabId || target.regionId || Object.keys(target).length > 1)) fail('Space ls accepts one Space or Zone filter.', code)
      request = operation === 'space.ls' ? { ...base, operation, target, ...(titles ? { presentation: 'titles' as const } : presentation), ...directory }
        : { ...base, operation, target, ...presentation }
    }
  } else if (operation === 'space.bind' || operation === 'space.unbind') {
    fields(source, ['schemaVersion', 'requestId', 'operation', 'binding'], code)
    request = { ...base, operation, binding: bindingTarget(source.binding, code) }
  } else if (operation === 'agent.open') {
    fields(source, ['schemaVersion', 'requestId', 'operation', 'content', 'destination', 'focus', 'caller', 'moteMain'], code)
    const input = fields(source.content, ['kind', 'reference', 'expectedResource', 'executorId', 'executorRevision', 'agentTarget', 'executionWorkspaceId', 'toolWorkspaceId', 'nativeResumeSource', 'prompt', 'agentSessionId', 'source', 'sourceRegion', 'derivedFrom', 'actionId', ...AGENT_OPEN_LAUNCH_FIELDS], code)
    const target = destination(source.destination, code)
    let content!: Extract<AgentMuxSpaceControlRequest, { operation: 'agent.open' }>['content']
    if (input.kind === 'new-agent') {
      fields(input, ['kind', 'executorId', 'executorRevision', 'agentTarget', 'executionWorkspaceId', 'toolWorkspaceId', 'nativeResumeSource', 'prompt', 'derivedFrom', ...AGENT_OPEN_LAUNCH_FIELDS], code)
      if (input.agentTarget !== undefined && (input.executionWorkspaceId !== undefined || input.toolWorkspaceId !== undefined || input.nativeResumeSource !== undefined || target.newZone || source.focus !== false)) fail('A source-owned Agent target uses an existing project Zone and background creation, without another Workspace or native-resume intent.', code)
      const agentTarget = input.agentTarget === undefined ? undefined : (() => {
        const target = fields(input.agentTarget, ['hostId', 'runtimeId', 'adoptedRoute'], code)
        return { hostId: spaceControlId(target.hostId, 'Agent Host', code), runtimeId: spaceControlId(target.runtimeId, 'Agent Runtime', code),
          ...(target.adoptedRoute === undefined ? {} : { adoptedRoute: parseAdoptedHostRoute(target.adoptedRoute) }) }
      })()
      if (Object.hasOwn(input, 'toolWorkspaceId') && (!Object.hasOwn(input, 'executionWorkspaceId') || Object.hasOwn(input, 'nativeResumeSource') || target.newZone)) fail('A tool Workspace requires an explicit execution Workspace for a new Agent, without native resume or new Zone resources.', code)
      if (target.newZone && Object.hasOwn(input, 'executionWorkspaceId')) fail('An execution Workspace cannot be combined with new Zone resources.', code)
      if (target.newZone && Object.hasOwn(input, 'nativeResumeSource')) fail('Native resume retains its original execution directory; select an existing execution Workspace.', code)
      const derivation = input.derivedFrom === undefined ? undefined : fields(input.derivedFrom, ['agentSessionId', 'expectedRun'], code)
      const derivedFrom = derivation && {
        agentSessionId: spaceControlId(derivation.agentSessionId, 'Source Session', code),
        expectedRun: { runId: spaceControlId(fields(derivation.expectedRun, ['runId'], code).runId, 'Source Run', code) }
      }
      if (derivedFrom && (target.newZone || agentTarget || input.executionWorkspaceId || input.toolWorkspaceId || input.nativeResumeSource)) {
        fail('A derived Agent uses the original source execution resource.', code)
      }
      content = { kind: 'new-agent', executorId: spaceControlId(input.executorId, 'Executor', code), ...parseAgentOpenLaunchFields(input, code),
        ...(input.executorRevision === undefined ? {} : { executorRevision: spaceControlId(input.executorRevision, 'Executor revision', code) }),
        ...(derivedFrom ? { derivedFrom } : {}),
        ...(agentTarget ? { agentTarget } : {}),
        ...(Object.hasOwn(input, 'executionWorkspaceId') ? { executionWorkspaceId: spaceControlId(input.executionWorkspaceId, 'Execution Workspace', code) } : {}),
        ...(Object.hasOwn(input, 'toolWorkspaceId') ? { toolWorkspaceId: spaceControlId(input.toolWorkspaceId, 'Tool Workspace', code) } : {}),
        ...(Object.hasOwn(input, 'nativeResumeSource') ? { nativeResumeSource: parseAgentNativeResumeSource(input.nativeResumeSource) } : {}),
        ...(Object.hasOwn(input, 'prompt') ? { prompt: string(input.prompt, 'Initial prompt', code) } : {}) }
    } else if (input.kind === 'takeover-agent') {
      fields(input, ['kind', 'executorId', 'agentTarget', 'source', ...AGENT_OPEN_LAUNCH_FIELDS], code)
      if (target.newZone) fail('Takeover requires an exact existing destination; new resources have their original owner.', code)
      const originalTarget = input.agentTarget === undefined ? undefined : fields(input.agentTarget, ['hostId', 'runtimeId', 'adoptedRoute'], code)
      const agentTarget = originalTarget && { hostId: spaceControlId(originalTarget.hostId, 'Agent Host', code), runtimeId: spaceControlId(originalTarget.runtimeId, 'Agent Runtime', code), ...(originalTarget.adoptedRoute === undefined ? {} : { adoptedRoute: parseAdoptedHostRoute(originalTarget.adoptedRoute) }) }
      content = { ...(agentTarget ? { agentTarget } : {}), kind: 'takeover-agent', executorId: spaceControlId(input.executorId, 'Executor', code), source: parseAgentTakeoverSource(input.source), ...parseAgentOpenLaunchFields(input, code) }
    } else if (input.kind === 'fork-agent') {
      fields(input, ['kind', 'source', 'sourceRegion', 'prompt', 'inputEpoch', 'inputRuntimeId'], code)
      if (target.newZone) fail('Fork preserves its source execution directory; select an existing destination.', code)
      const region = input.sourceRegion === undefined ? undefined : fields(input.sourceRegion, ['tabId', 'regionId', 'displayWorkspaceId', 'groupId'], code)
      content = { kind: 'fork-agent', ...parseAgentOpenLaunchFields(input, code), source: parseAgentForkSource(input.source),
        ...(region ? { sourceRegion: { tabId: spaceControlId(region.tabId, 'Source Tab', code), regionId: spaceControlId(region.regionId, 'Source Region', code),
          displayWorkspaceId: spaceControlId(region.displayWorkspaceId, 'Source display Workspace', code), groupId: spaceControlId(region.groupId, 'Source Group', code) } } : {}),
        ...(Object.hasOwn(input, 'prompt') ? { prompt: string(input.prompt, 'Initial prompt', code) } : {}) }
    } else if (input.kind === 'derived-action') {
      fields(input, ['kind', 'actionId', 'source', 'executorId', 'inputEpoch', 'inputRuntimeId'], code)
      if (target.newZone) fail('A derived action keeps its source execution directory; select an existing destination.', code)
      const origin = fields(input.source, ['agentSessionId'], code)
      content = { kind: 'derived-action', ...parseAgentOpenLaunchFields(input, code), actionId: spaceControlId(input.actionId, 'Derived action', code), source: { agentSessionId: spaceControlId(origin.agentSessionId, 'Source Session', code) },
        ...(Object.hasOwn(input, 'executorId') ? { executorId: spaceControlId(input.executorId, 'Executor', code) } : {}) }
    } else if (input.kind === 'agent-session') {
      if (Object.hasOwn(input, 'reference')) {
        fields(input, ['kind','reference','expectedResource'], code)
        if (source.focus !== false || !target.spaceId || !target.zoneId || target.newZone || target.split || target.displayWorkspaceId || target.groupId ||
            !(target.newTab === true && !target.tabId && !target.regionId || !target.newTab && target.tabId && target.regionId)) fail('External association requires an exact Source Zone and a background new Tab or empty Region.', code)
        content = { kind: 'agent-session', reference: parseCoordinatorAgentReference(input.reference), expectedResource: parseAgentAssociationResource(input.expectedResource) }
      } else {
        fields(input, ['kind', 'agentSessionId'], code)
        if (target.newZone) fail('Existing Session display cannot create a Zone.', code)
        content = { kind: 'agent-session', agentSessionId: spaceControlId(input.agentSessionId, 'Agent Session', code) }
      }
    } else fail('Agent content is invalid.', code)
    const caller = Object.hasOwn(source, 'caller') ? (() => {
      const owner = fields(source.caller, ['agentSessionId', 'capability'], code)
      return { agentSessionId: spaceControlId(owner.agentSessionId, 'Caller Session', code),
        ...(Object.hasOwn(owner, 'capability') ? { capability: spaceControlId(owner.capability, 'Caller capability', code) } : {}) }
    })() : undefined
    const moteMain = Object.hasOwn(source, 'moteMain') ? parseMoteMainCreationIntent(source.moteMain, code, content.kind === 'takeover-agent' ? 'takeover' : undefined) : undefined
    if (moteMain) {
      if (source.focus !== false || !target.newTab || target.newZone || target.split ||
        target.spaceId !== moteMain.target.spaceId || target.zoneId !== moteMain.target.zoneId)
        fail('Main creation requires the exact original Mote home and a background new Tab.', code)
      if (content.kind === 'takeover-agent') {
        if (content.agentTarget)
          fail('Takeover can initialize only an unbound Main at its original local Mote home.', code)
      } else if (content.kind !== 'new-agent' || !moteExecutorPriority(moteMain.baseline.defaults).includes(content.executorId) ||
        content.prompt !== undefined || content.agentTarget !== undefined || content.executionWorkspaceId !== undefined ||
        content.toolWorkspaceId !== undefined || content.nativeResumeSource !== undefined ||
        target.displayWorkspaceId !== undefined || target.groupId !== undefined)
        fail('Main creation retains its configured default and no-input background admission.', code)
    }
    request = { ...base, operation, content, destination: target, focus: bool(source.focus, 'focus', code), ...(caller ? { caller } : {}), ...(moteMain ? { moteMain } : {}) }
  } else {
    fields(source, ['schemaVersion', 'requestId', 'operation', 'fromRegionId', 'expectedAgentSessionId', 'destination', 'focus', 'fromLocation'], code)
    const target = destination(source.destination, code)
    if (target.newZone) fail('Space move cannot create a Zone.', code)
    request = { ...base, operation, fromRegionId: spaceControlId(source.fromRegionId, 'Source Region', code, true),
      expectedAgentSessionId: spaceControlId(source.expectedAgentSessionId, 'Expected Session', code), destination: target, focus: bool(source.focus, 'focus', code),
      ...(Object.hasOwn(source, 'fromLocation') ? { fromLocation: selector(fields(source.fromLocation, ['spaceId', 'displayWorkspaceId', 'groupId'], code), code) } : {}) }
  }
  budget(request, code)
  return request
}

function bindingTarget(value: unknown, code: Code): AgentMuxSpaceBindingTarget {
  const source = fields(value, ['kind', 'zoneId', 'spaceId', 'tabId', 'displayWorkspaceId', 'groupId'], code)
  if (source.kind === 'zone-space') {
    fields(source, ['kind', 'zoneId', 'spaceId'], code)
    return { kind: 'zone-space', zoneId: spaceControlId(source.zoneId, 'Zone', code, true), spaceId: spaceControlId(source.spaceId, 'Space', code, true) }
  }
  if (source.kind === 'tab-group') {
    fields(source, ['kind', 'tabId', 'displayWorkspaceId', 'groupId'], code)
    return { kind: 'tab-group', tabId: spaceControlId(source.tabId, 'Tab', code, true),
      displayWorkspaceId: spaceControlId(source.displayWorkspaceId, 'Display Workspace', code), groupId: spaceControlId(source.groupId, 'Group', code) }
  }
  return fail('Binding target is invalid.', code)
}
function address(value: unknown, code: Code): AgentMuxSpaceAddress {
  const source = fields(value, ['spaceId', 'zoneId', 'workspaceId', 'displayWorkspaceId', 'groupId', 'tabId', 'regionId'], code)
  return { spaceId: nullableId(source.spaceId, 'Space', code, true), zoneId: nullableId(source.zoneId, 'Zone', code, true),
    workspaceId: spaceControlId(source.workspaceId, 'Resource Workspace', code),
    displayWorkspaceId: spaceControlId(source.displayWorkspaceId, 'Display Workspace', code), groupId: spaceControlId(source.groupId, 'Group', code),
    tabId: spaceControlId(source.tabId, 'Tab', code, true), regionId: spaceControlId(source.regionId, 'Region', code, true) }
}
function regionFact(value: unknown, code: Code): AgentMuxSpaceRegionFact {
    const item = fields(value, ['tabId', 'regionId', 'kind', 'agentSessionId', 'creationOperationId', 'association', 'runId', 'execution', 'browserId', 'file'], code)
    const execution = item.execution === null ? null : (() => {
      const location = fields(item.execution, ['hostId', 'cwd', 'runtimeId'], code)
      return { hostId: spaceControlId(location.hostId, 'Execution Host', code), cwd: string(location.cwd, 'Execution cwd', code),
        ...(location.runtimeId === undefined ? {} : { runtimeId: spaceControlId(location.runtimeId, 'Execution Runtime', code) }) }
    })()
    if (item.association !== undefined && (item.kind !== 'agent' || item.agentSessionId !== null || item.runId !== null || item.execution !== null || item.creationOperationId !== undefined)) fail('An external association cannot impersonate a local Agent or creation.', code)
    return { ...(item.association === undefined ? {} : { association: (() => { const ref = fields(item.association, ['operationId'], code); return { operationId: spaceControlId(ref.operationId, 'Original association operation', code) } })() }), tabId: spaceControlId(item.tabId, 'Tab', code, true), regionId: spaceControlId(item.regionId, 'Region', code, true),
      kind: member(item.kind, ['agent', 'terminal', 'browser', 'file', 'git', 'git-diff', 'launcher'], 'Region kind', code),
      agentSessionId: nullableId(item.agentSessionId, 'Agent Session', code), runId: nullableId(item.runId, 'Run', code), execution,
      ...(item.creationOperationId === undefined ? {} : { creationOperationId: spaceControlId(item.creationOperationId, 'Original creation operation', code) }),
      ...(Object.hasOwn(item, 'browserId') ? { browserId: spaceControlId(item.browserId, 'Browser', code, true) } : {}),
      ...(Object.hasOwn(item, 'file') ? { file: (() => { const file = fields(item.file, ['workspaceId', 'path', 'zoneRelativePath', 'issue'], code); return { workspaceId: spaceControlId(file.workspaceId, 'File Workspace', code), path: string(file.path, 'File path', code), ...(Object.hasOwn(file, 'zoneRelativePath') ? { zoneRelativePath: string(file.zoneRelativePath, 'Zone-relative file path', code) } : {}), ...(Object.hasOwn(file, 'issue') ? { issue: string(file.issue, 'File resource issue', code) } : {}) } })() } : {}) }

}
function catalog(value: unknown, code: Code): AgentMuxSpaceCatalog {
  const source = fields(value, ['projectGroups', 'spaces', 'zones', 'tabs', 'regions', 'bindings', 'locations', 'appearance', 'agentPresentation', 'motePresentation', 'survey'], code)
  const projectGroups = Object.hasOwn(source, 'projectGroups') ? unique(list(source.projectGroups, value => {
    const item = fields(value, ['groupId', 'name', 'projectIds'], code)
    const name = string(item.name, 'Project group name', code)
    if (!name.trim()) fail('A project group needs a name.', code)
    const projectIds = unique(list(item.projectIds, value => spaceControlId(value, 'Project', code, true), 'Project IDs', code), value => value, 'Project IDs', code)
    if (projectIds.length < 2) fail('A project group needs at least two Projects.', code)
    return { groupId: spaceControlId(item.groupId, 'Project group', code), name, projectIds }
  }, 'Project groups', code), item => item.groupId, 'Project groups', code) : undefined
  const spaces = unique(list(source.spaces, value => {
    const item = fields(value, ['spaceId', 'kind', 'name', 'hostId', 'directoryPath', 'projectId', 'topicId', 'issue'], code)
    return { spaceId: spaceControlId(item.spaceId, 'Space', code, true), kind: member(item.kind, ['folder', 'topic', 'mote', 'container'], 'Space kind', code),
      name: string(item.name, 'Space name', code), hostId: spaceControlId(item.hostId, 'Host', code), directoryPath: string(item.directoryPath, 'Directory', code),
      projectId: nullableId(item.projectId, 'Project', code, true),
      ...(Object.hasOwn(item, 'topicId') ? { topicId: spaceControlId(item.topicId, 'Topic', code) } : {}),
      ...(Object.hasOwn(item, 'issue') ? { issue: string(item.issue, 'Space issue', code) } : {}) }
  }, 'Spaces', code), item => item.spaceId, 'Spaces', code)
  const zones = unique(list(source.zones, value => {
    const item = fields(value, ['zoneId', 'workspaceId', 'kind', 'hostId', 'directoryPath', 'branch', 'issue', 'projectTopic'], code)
    return { zoneId: spaceControlId(item.zoneId, 'Zone', code, true), workspaceId: spaceControlId(item.workspaceId, 'Workspace', code),
      kind: member(item.kind, ['directory', 'worktree', 'home', 'unknown'], 'Zone kind', code), hostId: nullableId(item.hostId, 'Host', code),
      directoryPath: nullableString(item.directoryPath, 'Directory', code), branch: nullableString(item.branch, 'Branch', code),
      ...(Object.hasOwn(item, 'projectTopic') ? { projectTopic: isProjectTopicZone(item.projectTopic, item.zoneId, item.kind) ? item.projectTopic : fail('Invalid project Topic.', code) } : {}),
      ...(Object.hasOwn(item, 'issue') ? { issue: string(item.issue, 'Zone issue', code) } : {}) }
  }, 'Zones', code), item => item.zoneId, 'Zones', code)
  const tabs = unique(list(source.tabs, value => {
    const item = fields(value, ['zoneId', 'workspaceId', 'tabId', 'name', 'nameRevision', 'regionIds', 'issue'], code)
    return { zoneId: nullableId(item.zoneId, 'Zone', code, true), workspaceId: spaceControlId(item.workspaceId, 'Workspace', code),
      tabId: spaceControlId(item.tabId, 'Tab', code, true), name: nullableString(item.name, 'Tab name', code),
      ...(Object.hasOwn(item, 'nameRevision') ? { nameRevision: nameRevision(item.nameRevision, code) } : {}),
      regionIds: unique(list(item.regionIds, value => spaceControlId(value, 'Region', code, true), 'Region IDs', code), value => value, 'Region IDs', code), ...(Object.hasOwn(item, 'issue') ? { issue: string(item.issue, 'Tab issue', code) } : {}) }
  }, 'Tabs', code), item => item.tabId, 'Tabs', code)
  const regions = unique(list(source.regions, value => regionFact(value, code), 'Regions', code), item => item.regionId, 'Regions', code)
  const bindings = unique(list(source.bindings, value => {
    const item = fields(value, ['zoneId', 'spaceId'], code)
    return { zoneId: spaceControlId(item.zoneId, 'Zone', code, true), spaceId: spaceControlId(item.spaceId, 'Space', code, true) }
  }, 'Bindings', code), item => JSON.stringify([item.zoneId, item.spaceId]), 'Bindings', code)
  const locations = unique(list(source.locations, value => address(value, code), 'Locations', code), item => JSON.stringify(item), 'Locations', code)
  const moteConversation = (value: unknown): AgentMuxMoteConversationReference => parseMoteDefaultConversation(value, code)
  const motePresentation = Object.hasOwn(source, 'motePresentation') ? unique(list(source.motePresentation, value => {
    const item = fields(value, ['spaceId', 'content', 'quickMode', 'conversation', 'issue'], code)
    const spaceId = spaceControlId(item.spaceId, 'Mote Space', code, true)
    if (!spaces.some(space => space.spaceId === spaceId && space.kind === 'mote')) fail('Mote presentation belongs to an unknown Mote.', code)
    const content = item.content === null ? null : (() => {
      const resource = fields(item.content, ['zoneId', 'hostId', 'workspaceId', 'workspacePath'], code)
      return { zoneId: spaceControlId(resource.zoneId, 'Mote content Zone', code, true), hostId: spaceControlId(resource.hostId, 'Mote content Host', code),
        workspaceId: spaceControlId(resource.workspaceId, 'Mote content Workspace', code), workspacePath: string(resource.workspacePath, 'Mote content Workspace path', code) }
    })()
    const raw = fields(item.quickMode, ['status', 'defaults', 'version', 'message'], code)
    let quickMode: AgentMuxMotePresentation['quickMode']
    if (raw.status === 'saved') {
      fields(raw, ['status', 'defaults', 'version'], code)
      quickMode = { status: 'saved', version: string(raw.version, 'Mote preferences version', code),
        defaults: parseMoteQuickDefaults(raw.defaults, code) }
    } else if (raw.status === 'missing') {
      fields(raw, ['status'], code); quickMode = { status: 'missing' }
    } else if (raw.status === 'unconfirmed') {
      fields(raw, ['status', 'message'], code); quickMode = { status: 'unconfirmed', message: string(raw.message, 'Mote preferences issue', code) }
    } else return fail('Mote preferences status is invalid.', code)
    if (content && !zones.some(zone => zone.zoneId === content.zoneId && zone.kind === 'home' && zone.hostId === content.hostId && zone.workspaceId === content.workspaceId &&
      bindings.some(binding => binding.spaceId === spaceId && binding.zoneId === zone.zoneId))) fail('Mote content belongs to another resource.', code)
    const conversation = item.conversation === null ? null : moteConversation(item.conversation)
    const saved = quickMode.status === 'saved' ? quickMode.defaults.conversation : undefined
    if (conversation && (!saved || Object.keys(conversation).some(key => conversation[key as keyof typeof conversation] !== saved[key as keyof typeof saved]))) {
      fail('Confirmed Mote conversation differs from its saved reference.', code)
    }
    return { spaceId, content, quickMode, conversation,
      ...(Object.hasOwn(item, 'issue') ? { issue: string(item.issue, 'Mote presentation issue', code) } : {}) }
  }, 'Mote presentation', code), item => item.spaceId, 'Mote presentation', code) : undefined
  const appearance = Object.hasOwn(source, 'appearance') ? unique(list(source.appearance, value => {
    const item = fields(value, ['spaceId', 'glyph', 'parts', 'image', 'issue', 'preset', 'expression', 'activities'], code)
    const spaceId = spaceControlId(item.spaceId, 'Space appearance', code, true)
    if (!spaces.some(space => space.spaceId === spaceId)) fail('Appearance belongs to an unknown Space.', code)
    let parts: Record<string, string> | undefined
    if (Object.hasOwn(item, 'parts')) {
      const keys = item.parts && typeof item.parts === 'object' ? Object.keys(item.parts) : []
      if (keys.length > 16 || keys.some(key => !/^[a-zA-Z][a-zA-Z0-9]*$/.test(key) || key.length > 64)) fail('Appearance parts are invalid.', code)
      const raw = fields(item.parts, keys, code)
      parts = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, string(value, 'Appearance part', code, 64)]))
    }
    let image: { dataUrl: string | null; revision?: string } | undefined
    if (Object.hasOwn(item, 'image')) {
      const raw = fields(item.image, ['dataUrl', 'revision'], code)
      const dataUrl = nullableString(raw.dataUrl, 'Appearance image', code)
      if (dataUrl !== null && (!/^data:image\/(?:png|jpeg|gif|webp|svg\+xml|x-icon);base64,[A-Za-z0-9+/=]+$/.test(dataUrl) || dataUrl.length > 700000)) fail('Appearance image is invalid.', code)
      image = { dataUrl, ...(Object.hasOwn(raw, 'revision') ? { revision: string(raw.revision, 'Image revision', code, 128) } : {}) }
    }
    return { spaceId, ...(parts ? { parts } : {}), ...(image ? { image } : {}),
      ...(Object.hasOwn(item, 'preset') ? { preset: string(item.preset, 'Appearance preset', code, 64) } : {}),
      ...(Object.hasOwn(item, 'activities') ? { activities: unique(list(item.activities, value => {
        const activity = fields(value, ['agentSessionId', 'runId', 'expression', 'hostId', 'activeForMs'], code)
        if (Object.hasOwn(activity, 'activeForMs') && (typeof activity.activeForMs !== 'number' || !Number.isFinite(activity.activeForMs) || activity.activeForMs < 0)) fail('Appearance activity validity is invalid.', code)
        return { agentSessionId: spaceControlId(activity.agentSessionId, 'Appearance Session', code), runId: spaceControlId(activity.runId, 'Appearance Run', code), expression: string(activity.expression, 'Appearance expression', code, 64),
          ...(Object.hasOwn(activity, 'hostId') ? { hostId: spaceControlId(activity.hostId, 'Appearance Host', code) } : {}),
          ...(Object.hasOwn(activity, 'activeForMs') ? { activeForMs: activity.activeForMs as number } : {}) }
      }, 'Appearance activity', code), value => value.agentSessionId, 'Appearance activity', code) } : {}),
      ...(Object.hasOwn(item, 'expression') ? { expression: string(item.expression, 'Appearance expression', code, 64) } : {}),
      ...(Object.hasOwn(item, 'glyph') ? { glyph: string(item.glyph, 'Appearance glyph', code, 64) } : {}),
      ...(Object.hasOwn(item, 'issue') ? { issue: string(item.issue, 'Appearance issue', code) } : {}) }
  }, 'Appearance', code), item => item.spaceId, 'Appearance', code) : undefined
  const agentPresentation = Object.hasOwn(source, 'agentPresentation') ? unique(list(source.agentPresentation, value => {
    const item = fields(value, ['hostId', 'agentSessionId', 'name', 'nameSource', 'project', 'detail', 'group', 'state', 'providerId', 'recap', 'avatar', 'stateMark', 'stateLabel', 'recovery', 'presenceUnknown', 'lastActivityAt', 'projectGroup'], code)
    const recap = item.recap === null ? null : fields(item.recap, ['text', 'source'], code)
    const avatar = Object.hasOwn(item, 'avatar') ? fields(item.avatar, ['tint', 'badge'], code) : undefined
    const grouping = Object.hasOwn(item, 'projectGroup') ? fields(item.projectGroup, ['key', 'projectId', 'hostId', 'name', 'spaceId'], code) : undefined
    if (Object.hasOwn(item, 'nameSource') && (typeof item.nameSource !== 'string' || !(AGENTMUX_AGENT_PRESENTATION_NAME_SOURCES as readonly string[]).includes(item.nameSource))) fail('Agent presentation name source is invalid.', code)
    if (Object.hasOwn(item, 'stateMark') && (typeof item.stateMark !== 'string' || !['error', 'attention', 'working', 'results', 'unknown', 'interrupted', 'recovery', 'idle'].includes(item.stateMark))) fail('Agent presentation state mark is invalid.', code)
    if (Object.hasOwn(item, 'recovery') && (typeof item.recovery !== 'string' || !(AGENTMUX_AGENT_RECOVERY_PRESENTATIONS as readonly string[]).includes(item.recovery))) fail('Agent recovery presentation is invalid.', code)
    if (Object.hasOwn(item, 'presenceUnknown') && typeof item.presenceUnknown !== 'boolean') fail('Agent presence presentation is invalid.', code)
    if (Object.hasOwn(item, 'lastActivityAt') && item.lastActivityAt !== null && (typeof item.lastActivityAt !== 'number' || !Number.isFinite(item.lastActivityAt) || item.lastActivityAt <= 0)) fail('Agent task activity time is invalid.', code)

    return { ...(Object.hasOwn(item, 'hostId') ? { hostId: item.hostId === null ? null : spaceControlId(item.hostId, 'Execution Host', code) } : {}),
      agentSessionId: spaceControlId(item.agentSessionId, 'Agent presentation', code),
      name: string(item.name, 'Agent name', code),
      ...(Object.hasOwn(item, 'nameSource') ? { nameSource: item.nameSource as AgentMuxAgentPresentationNameSource } : {}),
      project: string(item.project, 'Project name', code),
      detail: string(item.detail, 'Activity detail', code), group: string(item.group, 'Presentation group', code),
      state: string(item.state, 'Presentation state', code), providerId: string(item.providerId, 'Provider', code),
      recap: recap ? { text: string(recap.text, 'Recap excerpt', code), source: string(recap.source, 'Recap source', code) } : null,
      ...(Object.hasOwn(item, 'stateMark') ? { stateMark: item.stateMark as NonNullable<import('./space-control.js').AgentMuxAgentPresentation['stateMark']> } : {}),
      ...(Object.hasOwn(item, 'stateLabel') ? { stateLabel: string(item.stateLabel, 'State label', code) } : {}),
      ...(Object.hasOwn(item, 'recovery') ? { recovery: item.recovery as NonNullable<import('./space-control.js').AgentMuxAgentPresentation['recovery']> } : {}),
      ...(Object.hasOwn(item, 'presenceUnknown') ? { presenceUnknown: item.presenceUnknown as boolean } : {}),
      ...(Object.hasOwn(item, 'lastActivityAt') ? { lastActivityAt: item.lastActivityAt as number | null } : {}),
      ...(grouping ? { projectGroup: { key: spaceControlId(grouping.key, 'Project group key', code, true), projectId: spaceControlId(grouping.projectId, 'Project identity', code, true), hostId: spaceControlId(grouping.hostId, 'Project Host', code), name: string(grouping.name, 'Project group name', code), spaceId: grouping.spaceId === null ? null : spaceControlId(grouping.spaceId, 'Project Space', code, true) } } : {}),

      ...(avatar ? { avatar: { ...(Object.hasOwn(avatar, 'tint') ? { tint: string(avatar.tint, 'Avatar tint', code) } : {}), ...(Object.hasOwn(avatar, 'badge') ? { badge: string(avatar.badge, 'Avatar badge', code) } : {}) } } : {}) }
  }, 'Agent presentation', code), item => JSON.stringify([item.hostId ?? null, item.agentSessionId]), 'Agent presentation', code) : undefined
  const survey = Object.hasOwn(source, 'survey') ? (() => {
    const raw = fields(source.survey, ['items', 'pages', 'selection', 'issue', 'organization', 'profileView', 'pinnedReferences'], code)
    const selection = parseSurveySelection(raw.selection, code)
    const pages = unique(list(raw.pages, value => {
      const item = fields(value, ['regionId', 'browserId', 'name', 'profileId', 'issue'], code)
      const page = parseSurveyPageReferences([{ regionId: item.regionId, browserId: item.browserId }], code)[0]!
      return { ...page, name: string(item.name, 'Survey page name', code),
        ...(Object.hasOwn(item, 'profileId') ? { profileId: spaceControlId(item.profileId, 'Survey Profile', code) } : {}),
        ...(Object.hasOwn(item, 'issue') ? { issue: string(item.issue, 'Survey page issue', code) } : {}) }
    }, 'Survey pages', code), page => page.regionId, 'Survey pages', code)
    return {
      profileView: raw.profileView === null ? null : parseSurveyProfileView(raw.profileView, code),
      ...(Object.hasOwn(raw, 'organization') ? { organization: parseSurveyOrganization(raw.organization, code) } : {}),
      ...(Object.hasOwn(raw, 'pinnedReferences') ? { pinnedReferences: parseSurveyPinnedReferences(raw.pinnedReferences, code) } : {}),
      items: unique(list(raw.items, value => {
        const item = fields(value, ['zoneId', 'name', 'issue'], code)
        return { zoneId: spaceControlId(item.zoneId, 'Survey Zone', code, true), name: string(item.name, 'Survey name', code),
          ...(Object.hasOwn(item, 'issue') ? { issue: string(item.issue, 'Survey item issue', code) } : {}) }
      }, 'Survey items', code), item => item.zoneId, 'Survey items', code),
      pages, selection,
      ...(Object.hasOwn(raw, 'issue') ? { issue: string(raw.issue, 'Survey issue', code) } : {})
    }
  })() : undefined
  return { ...(motePresentation ? { motePresentation } : {}), ...(survey ? { survey } : {}), ...(agentPresentation ? { agentPresentation } : {}), ...(appearance ? { appearance } : {}), ...(projectGroups === undefined ? {} : { projectGroups }), spaces, zones, tabs, regions, bindings, locations }
}
function issues(value: unknown, code: Code): AgentMuxSpaceBindingReport['issues'] {
  return list(value, value => {
    const item = fields(value, ['step', 'code', 'message', 'recovery', 'candidates', 'executionFailure'], code)
    return { step: string(item.step, 'Issue step', code), code: string(item.code, 'Issue code', code), message: string(item.message, 'Issue message', code), recovery: string(item.recovery, 'Issue recovery', code),
      ...(Object.hasOwn(item, 'candidates') ? { candidates: list(item.candidates, value => selector(value, code), 'Spatial candidates', code) } : {}),
      ...(item.executionFailure === undefined ? {} : { executionFailure: parseAgentExecutionFailure(item.executionFailure) }) }
  }, 'Issues', code)
}

function save(value: unknown, code: Code): AgentMuxSpatialSave {
  const saved = fields(value, ['layoutApplied', 'clientStateWritten', 'storageFlushRequested', 'diskDurability', 'reason'], code)
  return { layoutApplied: bool(saved.layoutApplied, 'layoutApplied', code), clientStateWritten: bool(saved.clientStateWritten, 'clientStateWritten', code),
    storageFlushRequested: bool(saved.storageFlushRequested, 'storageFlushRequested', code), diskDurability: member(saved.diskDurability, ['unconfirmed','confirmed'], 'Disk durability', code),
    reason: nullableString(saved.reason, 'Save reason', code) }
}
function report(value: unknown, code: Code): AgentMuxSpaceMutationReport {
  const source = fields(value, ['requestId', 'outcome', 'from', 'to', 'agent', 'execution', 'resource', 'association', 'sourceStop', 'automationTransfer', 'save', 'issues'], code)
  const agent = source.agent === null ? null : (() => {
    const item = fields(source.agent, ['agentSessionId', 'runId', 'providerId', 'executorId', 'hostId', 'cwd', 'createOperationId', 'initialPrompt', 'agentMuxContext', 'forkedFrom', 'creationPersistence', 'creationFailure', 'executorRevision', 'initialMessageOrigin', 'createdBy', 'createdRun', 'initialMessageId', 'retirement', 'toolExecution', 'takeover', 'takeoverRecipient', 'parent'], code)
    const parent = item.parent === undefined ? undefined : parseAgentCreationParent(item.parent)
    if (parent && parent.createOperationId !== item.createOperationId) fail('The parent belongs to another original creation.', code)
    const createdRun = item.createdRun === undefined ? undefined : {
      runId: spaceControlId(fields(item.createdRun, ['runId'], code).runId, 'Creation Run', code),
    }
    const takeoverRecipient = item.takeoverRecipient === undefined ? undefined : (() => {
      const observation = fields(item.takeoverRecipient, ['run', 'nativeIdentity', 'initialInput', 'handoff'], code)
      const run = fields(observation.run, ['runId', 'state', 'exitCode', 'exitSignal'], code)
      const runId = spaceControlId(run.runId, 'Takeover creation Run', code)
      const state = member(run.state, ['running', 'exited', 'interrupted'], 'Takeover Run state', code)
      if (observation.handoff === 'confirmed' &&
          (state !== 'running' || observation.initialInput === 'not-applied' || observation.initialInput === 'unknown'))
        fail('Takeover confirmation requires a running recipient and original input evidence.', code)
      if (item.takeover === undefined || item.retirement !== undefined || source.requestId !== item.createOperationId ||
          runId !== createdRun?.runId || runId !== item.runId ||
          state !== 'exited' && (run.exitCode !== undefined || run.exitSignal !== undefined) ||
          run.exitCode !== undefined && !Number.isSafeInteger(run.exitCode)) fail('Takeover observation does not match the original creation Run.', code)
      return { run: { runId, state,
        ...(run.exitCode === undefined ? {} : { exitCode: run.exitCode as number }),
        ...(run.exitSignal === undefined ? {} : { exitSignal: string(run.exitSignal, 'Exit signal', code, 64) }) },
      nativeIdentity: member(observation.nativeIdentity, ['confirmed', 'observed', 'unconfirmed'], 'Native conversation identity', code),
      ...(observation.handoff === undefined ? {} : { handoff: member(observation.handoff, ['confirmed', 'unconfirmed'], 'Takeover handoff', code) }),
      initialInput: member(observation.initialInput, ['launch-carried', 'terminal-confirmed', 'native-admitted', 'not-applied', 'unknown'], 'Takeover initial input', code) }
    })()
    return { ...(parent ? { parent } : {}), agentSessionId: spaceControlId(item.agentSessionId, 'Agent Session', code), runId: nullableId(item.runId, 'Run', code),
      providerId: nullableId(item.providerId, 'Provider', code), executorId: nullableId(item.executorId, 'Executor', code), hostId: spaceControlId(item.hostId, 'Host', code),
      cwd: string(item.cwd, 'Execution cwd', code), createOperationId: nullableId(item.createOperationId, 'Creation operation', code),
      initialPrompt: member(item.initialPrompt, ['not-requested', 'confirmed', 'unconfirmed', 'unknown'], 'Initial prompt', code),
      ...(item.retirement === undefined ? {} : { retirement: (() => {
        const retirement = fields(item.retirement, ['source', 'observedAt'], code)
        if (typeof retirement.observedAt !== 'number' || !Number.isFinite(retirement.observedAt) || retirement.observedAt < 0) fail('Retirement observation time is invalid.', code)
        return { source: member(retirement.source, ['user'], 'Retirement source', code), observedAt: retirement.observedAt as number }
      })() }),
      ...(item.agentMuxContext === undefined ? {} : { agentMuxContext: member(item.agentMuxContext, ['confirmed', 'unconfirmed', 'unknown'], 'AgentMux identity reminder', code) }),
      ...(item.creationPersistence === undefined ? {} : { creationPersistence: member(item.creationPersistence, ['unconfirmed'], 'Creation persistence', code) }),
      ...(item.executorRevision === undefined ? {} : { executorRevision: string(item.executorRevision, 'Executor revision', code, 256) }),
      ...(item.initialMessageOrigin === undefined ? {} : { initialMessageOrigin: parseAgentMuxCreationOrigin(item.initialMessageOrigin) }),
      ...(item.takeover === undefined ? {} : { takeover: parseAgentTakeoverProvenance(item.takeover) }),
      ...(item.createdBy === undefined ? {} : { createdBy: parseAgentSpawnCreator(item.createdBy) }),
      ...(createdRun ? { createdRun } : {}),
      ...(takeoverRecipient ? { takeoverRecipient } : {}),
      ...(item.initialMessageId === undefined ? {} : { initialMessageId: spaceControlId(item.initialMessageId, 'Initial message', code) }),
      ...(item.creationFailure === undefined ? {} : { creationFailure: (() => {
        const failure = fields(item.creationFailure, ['step', 'code', 'message'], code)
        return { step: member(failure.step, ['session-commit', 'hook-bind', 'handshake'], 'Creation step', code),
          code: string(failure.code, 'Creation failure code', code), message: string(failure.message, 'Creation failure message', code) }
      })() }),
      ...(item.toolExecution === undefined ? {} : { toolExecution: parseAgentToolExecutionBinding(item.toolExecution) }),
      ...(item.forkedFrom === undefined ? {} : { forkedFrom: parseAgentForkSource(item.forkedFrom) }) }
  })()
  if ((source.outcome === 'retired') !== Boolean(agent?.retirement) || agent?.retirement && (!agent.runId || !agent.createOperationId)) {
    fail('A retired creation requires its original Session, Run and creation operation facts.', code)
  }
  const resource = source.resource === null ? null : (() => {
    const item = fields(source.resource, ['projectId', 'sourceWorkspaceId', 'hostId', 'path', 'workspaceId', 'kind', 'branch'], code)
    return { projectId: nullableId(item.projectId, 'Resource Project', code, true), sourceWorkspaceId: nullableId(item.sourceWorkspaceId, 'Resource Workspace', code), hostId: spaceControlId(item.hostId, 'Resource Host', code), path: string(item.path, 'Resource directory', code),
      workspaceId: nullableId(item.workspaceId, 'Workspace', code), kind: member(item.kind, ['directory', 'worktree'], 'Resource kind', code), branch: nullableString(item.branch, 'Branch', code) }
  })()
  const association = source.association === undefined ? undefined : (() => {
    const value = fields(source.association, ['operationId','reference','resource'], code)
    if (value.operationId !== source.requestId || agent !== null || source.from !== null || source.resource !== null) fail('A Source association receipt cannot claim another creation or execution.', code)
    return { operationId: spaceControlId(value.operationId, 'Association operation', code), reference: parseCoordinatorAgentReference(value.reference), resource: parseAgentAssociationResource(value.resource) }
  })()
  const execution = source.execution === undefined ? undefined : (() => {
    const item = fields(source.execution, ['coordinatorRuntimeId', 'reference', 'inspection', 'diagnostics', 'placement'], code)
    const reference = parseAgentExecutionReference(item.reference)
    if (reference.createOperationId !== source.requestId || agent && reference.agentSessionId !== agent.agentSessionId || association)
      fail('Execution observation identifies another original creation.', code)
    const inspection = item.inspection === null ? null : parseAgentExecutionInspection(item.inspection, { bindingId: reference.bindingId, agentSessionId: reference.agentSessionId })
    if (inspection?.continuation && (inspection.continuation.createOperationId !== reference.createOperationId || inspection.continuation.bindingId !== reference.bindingId || inspection.continuation.agentSessionId !== reference.agentSessionId))
      fail('Execution continuation identifies another original creation.', code)
    const coordinatorRuntimeId = spaceControlId(item.coordinatorRuntimeId, 'Original Coordinator Runtime', code)
    const diagnostics = item.diagnostics === undefined ? undefined : item.diagnostics === null ? null
      : executionSourceDiagnostics(item.diagnostics, { sourceRuntimeId: coordinatorRuntimeId, reference }, code)
    const placement = item.placement === undefined ? undefined : member(item.placement, ['retained', 'unconfirmed'], 'Original Source placement', code)
    if (placement === 'unconfirmed' && (agent || source.to !== null || inspection || diagnostics?.state !== 'matched'))
      fail('An unconfirmed Source placement cannot claim an Agent or location.', code)
    return { coordinatorRuntimeId, reference, inspection, ...(diagnostics === undefined ? {} : { diagnostics }), ...(placement ? { placement } : {}) }
  })()
  const sourceStop = source.sourceStop === undefined ? undefined : parseAgentStopReceipt(source.sourceStop)
  if (sourceStop) {
    const original = agent?.takeover?.source
    if (!original?.closeOperationId || sourceStop.agentSessionId !== original.agentSessionId ||
        sourceStop.expectedRun.runId !== original.run?.runId ||
        sourceStop.admission === 'new' && sourceStop.operationId !== original.closeOperationId)
      fail('The Stop receipt belongs to another Takeover source or operation.', code)
  }
  const automationTransfer = source.automationTransfer === undefined ? undefined : parseTakeoverAutomationReceipt(source.automationTransfer, code)
  if (automationTransfer && (!agent?.takeover?.source.automationOperationId || automationTransfer.operationId !== agent.takeover.source.automationOperationId ||
      automationTransfer.sourceSessionId !== agent.takeover.source.agentSessionId || automationTransfer.recipientSessionId !== agent.agentSessionId))
    fail('The Automation transfer receipt belongs to another Takeover source or operation.', code)
  return { ...(sourceStop ? { sourceStop } : {}), ...(automationTransfer ? { automationTransfer } : {}), ...(association ? { association } : {}), ...(execution ? { execution } : {}), requestId: spaceControlId(source.requestId, 'Mutation Request', code), outcome: member(source.outcome, ['opened', 'moved', 'unchanged', 'partial', 'unknown', 'retired'], 'Mutation outcome', code),
    from: source.from === null ? null : address(source.from, code), to: source.to === null ? null : address(source.to, code), agent, resource,
    save: save(source.save, code),
    issues: list(source.issues, value => {
      const item = fields(value, ['step', 'code', 'message', 'recovery', 'candidates', 'executionFailure'], code)
      const executionFailure = item.executionFailure === undefined ? undefined : parseAgentExecutionFailure(item.executionFailure)
      if (executionFailure && (executionFailure.reference.createOperationId !== source.requestId || agent && executionFailure.reference.agentSessionId !== agent.agentSessionId || execution &&
        (executionFailure.reference.bindingId !== execution.reference.bindingId || executionFailure.reference.agentSessionId !== execution.reference.agentSessionId))) fail('Execution failure identifies another original creation.', code)
      return { step: string(item.step, 'Issue step', code), code: string(item.code, 'Issue code', code), message: string(item.message, 'Issue message', code), recovery: string(item.recovery, 'Issue recovery', code),
        ...(Object.hasOwn(item, 'candidates') ? { candidates: list(item.candidates, value => selector(value, code), 'Spatial candidates', code) } : {}),
        ...(executionFailure ? { executionFailure } : {}) }
    }, 'Issues', code) }
}

function locations(value: unknown, code: Code) {
  return unique(list(value, item => address(item, code), 'Locations', code), item => JSON.stringify(item), 'Locations', code)
}
function workfaceCommon(body: Record<string, unknown>, code: Code) {
  return { changed: bool(body.changed, 'Changed', code), save: body.save === null ? null : save(body.save, code), issues: issues(body.issues, code) }
}
export function parseSurveyPageAdmission(value: unknown, code: Code = 'CONTROL_PROTOCOL_ERROR'): import('./space-control.js').AgentMuxSurveyPageAdmission {
  const raw = fields(value, ['outcome', 'reference', 'save', 'issues'], code)
  const outcome = member(raw.outcome, ['not-requested', 'registered', 'partial', 'unknown'] as const, 'Survey page admission', code)
  const reference = Object.hasOwn(raw, 'reference') ? parseSurveyPageReferences([raw.reference], code)[0]! : undefined
  const saved = raw.save === null ? null : save(raw.save, code), observed = issues(raw.issues, code)
  if (outcome === 'not-requested' ? reference !== undefined || saved !== null || observed.length > 0 : reference === undefined) {
    fail('Survey admission does not match its original page intent.', code)
  }
  if (outcome === 'registered' && (!saved || !saved.clientStateWritten || saved.reason !== null) ||
    ['partial', 'unknown'].includes(outcome) && !observed.length) fail('Survey admission completion is unconfirmed.', code)
  return { outcome, ...(reference ? { reference } : {}), save: saved, issues: observed }
}
const WORKFACE_FIELDS = ['outcome', 'changed', 'save', 'issues']
const VIEW_OUTCOMES = ['read', 'changed', 'unchanged', 'partial', 'unknown', 'refused'] as const
function workfaceReport(operation: 'agent.view' | 'space.view' | 'space.swap' | 'open.file', value: unknown, code: Code): AgentMuxSpaceControlResult {
  if (operation === 'agent.view') {
    const body = fields(value, [...WORKFACE_FIELDS, 'scope', 'agentSessionId', 'runtimeId', 'storedOverride', 'effectiveMode', 'sessionFacts', 'regions', 'locations'], code)
    return { operation, scope: member(body.scope, ['agent-session'], 'View scope', code), agentSessionId: spaceControlId(body.agentSessionId, 'Agent Session', code),
      ...(Object.hasOwn(body, 'runtimeId') ? { runtimeId: spaceControlId(body.runtimeId, 'Runtime', code) } : {}),
      storedOverride: body.storedOverride === null ? null : member(body.storedOverride, ['terminal', 'activity'] as const, 'Stored view mode', code),
      effectiveMode: body.effectiveMode === null ? null : member(body.effectiveMode, ['terminal', 'activity'] as const, 'Effective view mode', code),
      sessionFacts: member(body.sessionFacts, ['known', 'unconfirmed'], 'Session facts', code),
      regions: unique(list(body.regions, item => regionFact(item, code), 'Regions', code), item => item.regionId, 'Regions', code),
      locations: locations(body.locations, code), outcome: member(body.outcome, VIEW_OUTCOMES, 'View outcome', code), ...workfaceCommon(body, code) }
  }
  if (operation === 'space.view') {
    const body = fields(value, [...WORKFACE_FIELDS, 'scope', 'regionId', 'tabId', 'workspaceId', 'storedOverride', 'effectiveMode', 'supportedModes', 'data', 'content', 'locations'], code)
    const content = fields(body.content, ['status', 'reason'], code)
    return { operation, scope: member(body.scope, ['file-region'], 'View scope', code), regionId: spaceControlId(body.regionId, 'File Region', code, true),
      tabId: nullableId(body.tabId, 'Tab', code, true), workspaceId: nullableId(body.workspaceId, 'Workspace', code),
      storedOverride: body.storedOverride === null ? null : member(body.storedOverride, ['source', 'diff', 'preview'] as const, 'Stored view mode', code),
      effectiveMode: body.effectiveMode === null ? null : member(body.effectiveMode, ['source', 'diff', 'preview'] as const, 'Effective view mode', code),
      supportedModes: body.supportedModes === null ? null : unique(list(body.supportedModes, item => member(item, ['source', 'diff', 'preview'] as const, 'Supported mode', code), 'Supported modes', code), item => item, 'Supported modes', code),
      data: member(body.data, ['text', 'media-preview', 'binary-preview', 'failed', 'unconfirmed'], 'File data', code),
      content: { status: member(content.status, ['available', 'loading', 'failed', 'unconfirmed'], 'Content status', code), reason: nullableString(content.reason, 'Content reason', code) },
      locations: locations(body.locations, code), outcome: member(body.outcome, VIEW_OUTCOMES, 'View outcome', code), ...workfaceCommon(body, code) }
  }
  if (operation === 'space.swap') {
    const body = fields(value, [...WORKFACE_FIELDS, 'scope', 'regionId', 'withRegionId', 'tabId', 'workspaceId', 'beforeOrder', 'afterOrder', 'activeRegionId', 'locations'], code)
    const order = (value: unknown) => unique(list(value, item => spaceControlId(item, 'Region', code, true), 'Region order', code), item => item, 'Region order', code)
    return { operation, scope: member(body.scope, ['tab-layout'], 'Swap scope', code), regionId: spaceControlId(body.regionId, 'Region', code, true), withRegionId: spaceControlId(body.withRegionId, 'Other Region', code, true),
      tabId: nullableId(body.tabId, 'Tab', code, true), workspaceId: nullableId(body.workspaceId, 'Workspace', code), beforeOrder: order(body.beforeOrder), afterOrder: order(body.afterOrder),
      activeRegionId: nullableId(body.activeRegionId, 'Active Region', code, true), locations: locations(body.locations, code),
      outcome: member(body.outcome, ['swapped', 'unchanged', 'partial', 'unknown', 'refused'], 'Swap outcome', code), ...workfaceCommon(body, code) }
  }
  const body = fields(value, [...WORKFACE_FIELDS, 'requestedPath', 'resource', 'placement', 'data', 'navigation'], code)
  const resource = body.resource === null ? null : (() => {
    const item = fields(body.resource, ['hostId', 'workspaceId', 'workspacePath', 'zoneId', 'zonePath', 'path'], code)
    return { hostId: spaceControlId(item.hostId, 'Host', code), workspaceId: spaceControlId(item.workspaceId, 'Workspace', code), workspacePath: string(item.workspacePath, 'Workspace path', code),
      zoneId: spaceControlId(item.zoneId, 'Zone', code, true), zonePath: string(item.zonePath, 'Zone path', code), path: string(item.path, 'Workspace-relative path', code) }
  })()
  const placement = fields(body.placement, ['status', 'tabId', 'regionId', 'locations'], code)
  const data = fields(body.data, ['kind', 'reason'], code)
  return { operation, requestedPath: string(body.requestedPath, 'Requested file path', code), resource,
    placement: { status: member(placement.status, ['created', 'reused', 'none', 'unconfirmed'], 'File placement', code), tabId: nullableId(placement.tabId, 'Tab', code, true), regionId: nullableId(placement.regionId, 'File Region', code, true), locations: locations(placement.locations, code) },
    data: { kind: member(data.kind, ['text', 'media-preview', 'binary-preview', 'not-file', 'failed', 'unconfirmed'], 'File data', code), reason: nullableString(data.reason, 'Data reason', code) },
    navigation: member(body.navigation, ['background', 'applied', 'cancelled', 'unconfirmed'], 'File navigation', code),
    outcome: member(body.outcome, ['opened', 'unchanged', 'partial', 'unknown', 'refused'], 'File outcome', code), ...workfaceCommon(body, code) }
}

export function parseSpaceControlSuccessReceipt(value: unknown): AgentMuxControlSuccessReceipt {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const source = fields(value, ['schemaVersion', 'requestId', 'ok', 'operation', 'result'], code)
  if (source.schemaVersion !== 5 || source.ok !== true || !isSpaceControlOperation(source.operation)) fail('Space Control receipt is invalid.', code)
  const operation = source.operation as AgentMuxSpaceControlRequest['operation']
  const requestId = spaceControlId(source.requestId, 'Receipt Request', code)
  let result: AgentMuxSpaceControlResult
  if (operation === 'space.survey-list') {
    const body = fields(source.result, [...WORKFACE_FIELDS, 'scope', 'collectedZoneIds', 'pageReferences', 'pinnedReferences', 'storedOrganization', 'effectiveOrganization'], code)
    result = { operation, scope: member(body.scope, ['survey-list'], 'Survey list scope', code),
      collectedZoneIds: parseSurveyZoneIds(body.collectedZoneIds, code),
      pageReferences:parseSurveyPageReferences(body.pageReferences,code),
      ...(Object.hasOwn(body, 'pinnedReferences') ? { pinnedReferences: parseSurveyPinnedReferences(body.pinnedReferences, code) } : {}),
      storedOrganization: parseSurveyOrganization(body.storedOrganization, code), effectiveOrganization: parseSurveyOrganization(body.effectiveOrganization, code),
      outcome: member(body.outcome, VIEW_OUTCOMES, 'Survey list outcome', code), ...workfaceCommon(body, code) }
  } else if (operation === 'space.agent-order') {
    const body = fields(source.result, [...WORKFACE_FIELDS, 'scope', 'displayWorkspaceId', 'storedOrder', 'effectiveOrder'], code)
    result = { operation, scope: member(body.scope, ['workspace-agent-list'], 'Agent list scope', code),
      displayWorkspaceId: spaceControlId(body.displayWorkspaceId, 'Display Workspace', code), storedOrder: agentOrder(body.storedOrder, code),
      effectiveOrder: agentOrder(body.effectiveOrder, code), outcome: member(body.outcome, VIEW_OUTCOMES, 'Agent order outcome', code), ...workfaceCommon(body, code) }
  } else if (operation === 'space.mote.preferences.read') {
    result = { operation, ...parseMotePreferencesReadResult(source.result) }
  } else if (operation === 'space.mote.preferences.save') {
    const body = fields(source.result, ['kind', 'target', 'requestId', 'status', 'source', 'message', 'maintenanceAdoption'], code)
    if (body.requestId !== requestId) fail('Mote preferences receipt Request ID is mismatched.', code)
    const { requestId: _request, ...publicBody } = body
    const { operationId: _id, ...parsed } = parseMotePreferencesSaveResult({ ...publicBody, operationId: requestId })
    result = { operation, requestId, ...parsed }
  } else if (operation === 'agent.view' || operation === 'space.view' || operation === 'space.swap' || operation === 'open.file') {
    result = workfaceReport(operation, source.result, code)
  } else if (operation === 'file.format') {
    const body = fields(source.result, ['regionId', 'status', 'message'], code)
    result = { operation, regionId: spaceControlId(body.regionId, 'File Region', code, true),
      status: member(body.status, ['formatted', 'unchanged', 'unsupported', 'unavailable', 'stale', 'cancelled', 'failed'] as const, 'Format status', code),
      message: nullableString(body.message, 'Format message', code) }
  } else if (operation === 'file.build' || operation === 'file.build.inspect' || operation === 'file.build.cancel') {
    const body = fields(source.result, ['regionId', 'buildId', 'status', 'message', 'log', 'artifact'], code)
    let artifact: { kind: 'pdf'; byteLength: number } | null = null
    if (body.artifact !== null) {
      const item = fields(body.artifact, ['kind', 'byteLength'], code)
      if (item.kind !== 'pdf' || !Number.isSafeInteger(item.byteLength) || (item.byteLength as number) <= 0) fail('Build artifact is invalid.', code)
      artifact = { kind: 'pdf', byteLength: item.byteLength as number }
    }
    const status = member(body.status, ['running', 'succeeded', 'failed', 'cancelled', 'unavailable', 'unknown', 'stale', 'missing', 'unsupported'] as const, 'Build status', code)
    if ((status === 'succeeded') !== (artifact !== null)) fail('Build artifact disagrees with its completion status.', code)
    const report = { regionId: spaceControlId(body.regionId, 'File Region', code, true), buildId: spaceControlId(body.buildId, 'File build', code),
      status, message: nullableString(body.message, 'Build message', code), log: string(body.log, 'Build log', code), artifact }
    result = operation === 'file.build' ? { operation, ...report } : operation === 'file.build.inspect' ? { operation, ...report } : { operation, ...report }
  } else if (operation === 'agent.inspect') {
    const body = fields(source.result, ['agentSessionId', 'override'], code)
    result = { operation, agentSessionId: spaceControlId(body.agentSessionId, 'Agent Session', code), override: nullableString(body.override, 'Display override', code) }
  } else if (operation === 'agent.rename' || operation === 'space.rename') {
    const target = operation === 'agent.rename' ? 'agentSessionId' : 'tabId'
    const body = fields(source.result, [target, 'override', 'changed', 'outcome', 'save', 'nameRevision', 'record'], code)
    const actual = { override: nullableString(body.override, 'Display override', code), changed: bool(body.changed, 'Changed', code),
      outcome: member(body.outcome, ['renamed', 'unchanged', 'partial'], 'Rename outcome', code), save: save(body.save, code),
      nameRevision: nameRevision(body.nameRevision, code), record: parseNameChangeRecord(body.record) }
    if (actual.record.target.kind !== (operation === 'agent.rename' ? 'agent-session' : 'tab') || actual.record.target.id !== body[target]) fail('Name record belongs to a different target.', code)
    result = operation === 'agent.rename'
      ? { operation, agentSessionId: spaceControlId(body.agentSessionId, 'Agent Session', code), ...actual }
      : { operation, tabId: spaceControlId(body.tabId, 'Tab', code, true), ...actual }
  } else if (operation === 'space.ls') {
    const body = fields(source.result, ['catalog'], code)
    result = { operation, catalog: catalog(body.catalog, code) }
  } else if (operation === 'space.inspect') {
    const body = fields(source.result, ['catalog', 'request'], code)
    const request = Object.hasOwn(body, 'request') ? (() => {
      const item = fields(body.request, ['requestId', 'known', 'report', 'observationIssue'], code)
      const id = spaceControlId(item.requestId, 'Inspected Request', code)
      const actual = item.report === null ? null : report(item.report, code)
      const known = bool(item.known, 'Known request', code)
      if ((!known && actual !== null) || (actual && actual.requestId !== id)) fail('Inspected Request report is mismatched.', code)
      const observationIssue = item.observationIssue === undefined ? undefined : (() => {
        const issue = fields(item.observationIssue, ['code', 'message'], code)
        const issueCode = member(issue.code, ['EXECUTION_DIAGNOSTIC_SCOPE_UNCONFIRMED', 'EXECUTION_DIAGNOSTIC_UNAVAILABLE'], 'Source observation code', code)
        if (known || actual) fail('A Source lookup issue cannot claim a known operation.', code)
        return { code: issueCode, message: string(issue.message, 'Source observation issue', code) }
      })()
      return { requestId: id, known, report: actual, ...(observationIssue ? { observationIssue } : {}) }
    })() : undefined
    result = { operation, catalog: catalog(body.catalog, code), ...(request ? { request } : {}) }
  } else if (operation === 'space.bind' || operation === 'space.unbind') {
    const body = fields(source.result, ['requestId', 'outcome', 'binding', 'catalog', 'save', 'issues'], code)
    if (body.requestId !== requestId) fail('Binding receipt Request ID is mismatched.', code)
    result = { operation, requestId, outcome: member(body.outcome, ['linked', 'unlinked', 'unchanged', 'unknown'], 'Binding outcome', code),
      binding: bindingTarget(body.binding, code), catalog: catalog(body.catalog, code), save: save(body.save, code), issues: issues(body.issues, code) }
  } else {
    const actual = report(source.result, code)
    if (actual.requestId !== requestId) fail('Mutation receipt Request ID is mismatched.', code)
    result = operation === 'agent.open' ? { operation, ...actual } : { operation, ...actual }
  }
  const { operation: resultOperation, ...body } = result
  const receipt = { schemaVersion: 5 as const, requestId, ok: true as const, operation: resultOperation, result: body }
  budget(receipt, code)
  return receipt as AgentMuxControlSuccessReceipt
}
import { parseAgentCreationParent } from './agent-child-relation.js'
