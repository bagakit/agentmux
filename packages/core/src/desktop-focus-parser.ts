import { isObjectId } from '@agentmux/identity'
import { isGoalTicketHash } from '@agentmux/demand/goal-plan'
import { parseSpaceLinkAddress, parseSpaceLinkTarget } from './space-link.js'
import { AGENTMUX_CONTROL_MAX_MESSAGE_BYTES, type AgentMuxControlFocusRequest, type AgentMuxControlSuccessReceipt } from './control.js'
import { RECALL_LINK_LIBRARY_REQUIRED } from './sharing.js'
import { isNotebookAddressId } from './notebook-catalog.js'
import { AgentMuxError } from './errors.js'
import { settingsResourceEnvelope } from './settings-resource-json.js'
import { parseSpaceControlSelector, spaceControlId } from './space-control-parser.js'
import { parseSurveyPinReference, parseSurveySelection } from './survey-organization.js'
import { desktopMainSurfaces, isDesktopSurface } from './desktop-focus-control.js'
import type {
  AgentMuxDesktopFocusTarget, AgentMuxDesktopFloating, AgentMuxDesktopInput,
  AgentMuxDesktopObservation, AgentMuxDesktopOverlays, AgentMuxDesktopPresentation,
  AgentMuxDesktopSelection, AgentMuxDesktopSpaceSelection, AgentMuxDesktopFocusResult
} from './desktop-focus-control.js'

type Code = 'INVALID_CONTROL_REQUEST' | 'CONTROL_PROTOCOL_ERROR' | 'INVALID_CLI_ARGUMENT'
const fail = (message: string, code: Code): never => { throw new AgentMuxError(message, code) }
const fields = settingsResourceEnvelope
function desktopSurface(value: unknown, code: Code) {
  return isDesktopSurface(value) ? value : fail('Surface is invalid.', code)
}
function member<T extends string>(value: unknown, values: readonly T[], name: string, code: Code): T {
  if (!values.includes(value as T)) fail(`${name} is invalid.`, code)
  return value as T
}
function boolean(value: unknown, name: string, code: Code): boolean {
  if (typeof value !== 'boolean') fail(`${name} must be boolean.`, code)
  return value as boolean
}
const nullableId = (value: unknown, name: string, code: Code, spatial = false) =>
  value === null ? null : spaceControlId(value, name, code, spatial)
const nullableBoolean = (value: unknown, name: string, code: Code) =>
  value === null ? null : boolean(value, name, code)
const provenance = (value: unknown, code: Code) => member(value, ['observed', 'unavailable', 'unknown'], 'Provenance', code)
function list<T>(value: unknown, parse: (item: unknown) => T, code: Code): T[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > 4096 ||
    Reflect.ownKeys(value).length !== value.length + 1) return fail('Desktop fact list is invalid.', code)
  return Array.from({ length: value.length }, (_, index) => {
    const item = Object.getOwnPropertyDescriptor(value, String(index))
    if (!item?.enumerable || !('value' in item)) return fail('Desktop fact list requires data entries.', code)
    return parse(item.value)
  })
}
function text(value: unknown, name: string, code: Code): string {
  if (typeof value !== 'string' || Buffer.byteLength(value) > AGENTMUX_CONTROL_MAX_MESSAGE_BYTES) fail(`${name} is invalid.`, code)
  return value as string
}
/** Goal IDs are opaque record keys; `self` is not a contextual spatial selector here. */
function goalId(value: unknown, name: string, code: Code): string {
  const result = text(value, name, code)
  if (!result.trim() || Buffer.byteLength(result) > 512 || /[\0\r\n]/u.test(result)) fail(`${name} requires an exact ID.`, code)
  return result
}
function budget(value: unknown, code: Code): void {
  if (Buffer.byteLength(JSON.stringify(value)) > AGENTMUX_CONTROL_MAX_MESSAGE_BYTES) fail('Desktop Control exceeds its byte budget.', code)
}

function humanChatAddress(source: Record<string, unknown>, code: Code) {
  const { chatId, messageId } = source
  if (!isObjectId(chatId) || messageId !== undefined && !isObjectId(messageId))
    return fail('Use the original personal archive address.', code)
  return { chatId, ...(messageId === undefined ? {} : { messageId }) }
}

function recallAddress(source: Record<string, unknown>, code: Code) {
  const { libraryId, noteId, blockId } = source
  if (libraryId === undefined) return fail(RECALL_LINK_LIBRARY_REQUIRED, code)
  if (!isNotebookAddressId(libraryId) || !isNotebookAddressId(noteId) || blockId !== undefined && !isNotebookAddressId(blockId))
    return fail('A Recall link needs an exact original library, Note or block address.', code)
  return { libraryId, noteId, ...(blockId === undefined ? {} : { blockId }) }
}

function parseDesktopFocusTarget(value: unknown, code: Code): AgentMuxDesktopFocusTarget {
  const source = fields(value, ['kind', 'spaceId', 'zoneId', 'tabId', 'regionId', 'displayWorkspaceId', 'groupId', 'goalId', 'surface', 'view', 'hostId', 'agentSessionId', 'sectionId', 'eventId', 'runtimeId', 'namespace', 'section', 'nodeId', 'bound', 'selection', 'reference', 'address', 'chatId', 'messageId', 'libraryId', 'noteId', 'blockId'], code)
  if (source.kind === 'survey') {
    fields(source, ['kind', 'selection', 'reference'], code)
    const selection = parseSurveyPinReference(source.selection, code)
    const reference = source.reference === undefined ? undefined : (() => {
      const raw = fields(source.reference, ['displayWorkspaceId', 'groupId', 'tabId', 'regionId'], code)
      return { displayWorkspaceId: spaceControlId(raw.displayWorkspaceId, 'Survey display Workspace', code, true),
        groupId: spaceControlId(raw.groupId, 'Survey Group', code, true), tabId: spaceControlId(raw.tabId, 'Survey Tab', code, true),
        regionId: spaceControlId(raw.regionId, 'Survey Region', code, true) }
    })()
    return { kind: 'survey', selection, ...(reference ? { reference } : {}) }
  }
  if (source.kind === 'space') {
    fields(source, ['kind', 'spaceId', 'zoneId', 'tabId', 'regionId', 'displayWorkspaceId', 'groupId'], code)
    const { kind: _, ...raw } = source
    const target = parseSpaceControlSelector(raw, code)
    if (!Object.keys(target).length) fail('Focus requires a Space/Zone/Tab/Region identity.', code)
    return { kind: 'space', ...target }
  }
  if (source.kind === 'mote') {
    if (Object.hasOwn(source, 'address')) { fields(source, ['kind','address'],code); return {kind:'mote',address:parseSpaceLinkAddress(source.address,code)} }
    fields(source, ['kind', 'spaceId', 'eventId'], code)
    return { kind: 'mote', spaceId: spaceControlId(source.spaceId, 'Mote Space', code, true),
      ...(Object.hasOwn(source, 'eventId') ? { eventId: spaceControlId(source.eventId, 'Mote work event', code, true) } : {}) }
  }
  if (source.kind === 'mote-group') {
    fields(source, ['kind', 'groupId'], code)
    return { kind: 'mote-group', groupId: spaceControlId(source.groupId, 'Mote Group', code, true) }
  }
  if (source.kind === 'settings') {
    fields(source, ['kind', 'sectionId', 'hostId'], code)
    const sectionId = nullableId(source.sectionId, 'Settings section ID', code)
    if (source.hostId !== undefined && sectionId !== 'hosts' && sectionId !== 'network-node') fail('A Host selection requires the original Hosts or Node page.', code)
    return { kind: 'settings', sectionId,
      ...(source.hostId === undefined ? {} : { hostId: spaceControlId(source.hostId, 'Settings Host ID', code) }) }
  }
  if (source.kind === 'human-chat') {
    fields(source, ['kind', 'chatId', 'messageId'], code)
    return { kind: 'human-chat', ...humanChatAddress(source, code) }
  }
  if (source.kind === 'recall') {
    fields(source, ['kind', 'libraryId', 'noteId', 'blockId'], code)
    return { kind: 'recall', ...recallAddress(source, code) }
  }
  if (source.kind === 'goal') {
    fields(source, ['kind', 'goalId', 'runtimeId', 'namespace', 'section', 'nodeId', 'bound'], code)
    if ((source.runtimeId === undefined) !== (source.namespace === undefined)) fail('Goal reading source requires its original Runtime and namespace together.', code)
    const nodeId = source.nodeId
    if (source.bound !== undefined && (source.bound !== true || source.runtimeId !== undefined || nodeId !== undefined)) fail('A short Goal or plan link requires its bound Goal ID.', code)
    if (nodeId !== undefined && (!isGoalTicketHash(nodeId) || source.section !== undefined)) fail('A Goal Ticket requires its exact node ID and no separate section.', code)
    return { kind: 'goal', ...(isGoalTicketHash(nodeId) ? { nodeId } : {}), goalId: goalId(source.goalId, 'Goal ID', code),
      ...(source.runtimeId === undefined ? {} : { runtimeId: spaceControlId(source.runtimeId, 'Goal Runtime', code) }),
      ...(source.namespace === undefined ? {} : { namespace: spaceControlId(source.namespace, 'Goal namespace', code) }),
      ...(source.bound === true ? { bound: true as const } : {}),
      ...(source.section === undefined ? {} : { section: member(source.section, ['plan'] as const, 'Goal reading section', code) }) }
  }
  if (source.kind === 'focus-agent') {
    fields(source, ['kind', 'hostId', 'agentSessionId'], code)
    return { kind: 'focus-agent', hostId: spaceControlId(source.hostId, 'Host ID', code),
      agentSessionId: spaceControlId(source.agentSessionId, 'Agent Session ID', code) }
  }
  if (source.kind === 'surface') {
    const surface = desktopSurface(source.surface, code)
    if (surface === 'focus') {
      fields(source, ['kind', 'surface', 'view'], code)
      return { kind: 'surface', surface, ...(Object.hasOwn(source, 'view') ? { view: member(source.view, ['list', 'map'], 'Focus view', code) } : {}) }
    }
    fields(source, ['kind', 'surface'], code)
    return { kind: 'surface', surface }
  }
  return fail('Focus target is invalid.', code)
}

export function parseDesktopFocusRequest(value: unknown, code: Code = 'INVALID_CONTROL_REQUEST'): AgentMuxControlFocusRequest {
  const source = fields(value, ['schemaVersion', 'requestId', 'operation', 'target', 'inputPolicy', 'expectedAgentSessionId', 'expectedAgentHostId'], code)
  if (source.schemaVersion !== 5 || source.operation !== 'focus') fail('Desktop focus request is invalid.', code)
  const target = parseDesktopFocusTarget(source.target, code)
  const inputPolicy = Object.hasOwn(source, 'inputPolicy')
    ? member(source.inputPolicy, ['preserve', 'target'], 'Input policy', code) : 'preserve'
  if (inputPolicy === 'target' && (target.kind !== 'space' || (!target.tabId && !target.regionId))) {
    fail('Input target requires one exact existing Tab or Region.', code)
  }
  const expectedAgentSessionId = Object.hasOwn(source, 'expectedAgentSessionId')
    ? spaceControlId(source.expectedAgentSessionId, 'Expected Agent Session ID', code) : undefined
  if (expectedAgentSessionId !== undefined && (target.kind !== 'space' || !target.regionId || target.regionId === 'self')) {
    fail('An expected Agent Session requires one exact Region.', code)
  }
  const expectedAgentHostId = source.expectedAgentHostId === undefined ? undefined : spaceControlId(source.expectedAgentHostId, 'Expected Agent Host', code)
  if (expectedAgentHostId !== undefined && expectedAgentSessionId === undefined) fail('An expected Host requires an exact Agent Session condition.', code)
  const request = { schemaVersion: 5 as const, requestId: spaceControlId(source.requestId, 'Request ID', code), operation: 'focus' as const, target, inputPolicy,
    ...(expectedAgentSessionId === undefined ? {} : { expectedAgentSessionId }),
    ...(expectedAgentHostId === undefined ? {} : { expectedAgentHostId }) }
  budget(request, code)
  return request
}

function spaceSelection(value: unknown, code: Code): AgentMuxDesktopSpaceSelection | null {
  if (value === null) return null
  const source = fields(value, ['spaceId', 'zoneId', 'workspaceId', 'tabId', 'groupId', 'regionId', 'topicId'], code)
  const result = { spaceId: nullableId(source.spaceId, 'Space', code, true), zoneId: nullableId(source.zoneId, 'Zone', code, true),
    workspaceId: spaceControlId(source.workspaceId, 'Workspace', code), tabId: nullableId(source.tabId, 'Tab', code),
    groupId: nullableId(source.groupId, 'Tab Group', code), regionId: nullableId(source.regionId, 'Region', code), topicId: nullableId(source.topicId, 'Topic', code) }
  if ((result.tabId === null) !== (result.groupId === null) || (result.regionId !== null && result.tabId === null)) {
    fail('Desktop selection parent identities are incomplete.', code)
  }
  return result
}
function selection(value: unknown, code: Code): AgentMuxDesktopSelection {
  const source = fields(value, ['surface', 'mainSurface', 'focusView', 'space', 'goalId', 'survey'], code)
  const surface = desktopSurface(source.surface, code)
  if (source.mainSurface !== desktopMainSurfaces[surface]) fail('Public and internal Surface disagree.', code)
  const focusView = surface === 'focus' ? member(source.focusView, ['list', 'map'], 'Focus view', code) : null
  if (surface !== 'focus' && source.focusView !== null) fail('A non-Focus Surface cannot select a Focus view.', code)
  return { surface, mainSurface: desktopMainSurfaces[surface], focusView, space: spaceSelection(source.space, code), goalId: source.goalId === null ? null : goalId(source.goalId, 'Selected Goal', code),
    ...(source.survey === undefined ? {} : { survey: parseSurveySelection(source.survey, code) }) }
}
function documentIdentity(source: Record<string, unknown>, required: boolean, code: Code): { windowId?: string; documentGeneration?: string } {
  const hasWindow = Object.hasOwn(source, 'windowId'), hasDocument = Object.hasOwn(source, 'documentGeneration')
  if (hasWindow !== hasDocument || (required && !hasWindow)) fail('Native window and document identities must be paired.', code)
  return hasWindow ? { windowId: spaceControlId(source.windowId, 'Window', code),
    documentGeneration: spaceControlId(source.documentGeneration, 'Document generation', code) } : {}
}
function input(value: unknown, code: Code): AgentMuxDesktopInput {
  const source = fields(value, ['provenance', 'scope', 'ownerKind', 'tabId', 'regionId', 'sessionId', 'connected', 'visible', 'inert', 'windowId', 'documentGeneration'], code)
  return { provenance: provenance(source.provenance, code), scope: member(source.scope, ['main', 'floating', 'window', 'overlay', 'none', 'unknown'], 'Input scope', code),
    ...documentIdentity(source, source.scope === 'window', code),
    ownerKind: source.ownerKind === null ? null : member(source.ownerKind, ['terminal', 'composer', 'editor', 'dialog', 'other'] as const, 'Input owner', code),
    tabId: nullableId(source.tabId, 'Input Tab', code), regionId: nullableId(source.regionId, 'Input Region', code), sessionId: nullableId(source.sessionId, 'Input Session', code),
    connected: nullableBoolean(source.connected, 'Input connected', code), visible: nullableBoolean(source.visible, 'Input visible', code), inert: nullableBoolean(source.inert, 'Input inert', code) }
}
function presentation(value: unknown, code: Code): AgentMuxDesktopPresentation {
  const source = fields(value, ['provenance', 'state', 'tabId', 'regionId', 'blockers', 'windowId', 'documentGeneration', 'surface', 'mote', 'moteGroup', 'recall', 'humanChat', 'goal'], code)
  const surface = source.surface === undefined ? undefined : member(source.surface, ['survey', 'recall'] as const, 'Independent surface', code)
  const mote = Object.hasOwn(source, 'mote') ? (() => {
    const value = fields(source.mote, ['spaceId', 'page', 'eventId'], code)
    const page = member(value.page, ['discussion', 'threads'], 'Mote page', code)
    const eventId = nullableId(value.eventId, 'Mote event', code, true)
    if (page === 'discussion' ? eventId !== null : eventId === null) fail('Mote page and original event disagree.', code)
    return { spaceId: spaceControlId(value.spaceId, 'Presented Mote Space', code, true), page, eventId }
  })() : undefined
  const goal = source.goal === undefined ? undefined : (() => {
    const value = fields(source.goal, ['goalId', 'runtimeId', 'namespace', 'section', 'nodeId'], code)
    const nodeId = value.nodeId
    if (nodeId !== undefined && (!isGoalTicketHash(nodeId) || value.section !== 'plan' || !value.runtimeId || !value.namespace))
      fail('A presented Ticket requires its original Goal owner and visible plan.', code)
    return { ...(isGoalTicketHash(nodeId) ? { nodeId } : {}), goalId: goalId(value.goalId, 'Presented Goal', code), runtimeId: nullableId(value.runtimeId, 'Presented Goal Runtime', code), namespace: nullableId(value.namespace, 'Presented Goal namespace', code),
      section: member(value.section, ['overview', 'plan', 'activity'] as const, 'Presented Goal section', code) }
  })()
  const moteGroup = source.moteGroup === undefined ? undefined : {
    groupId: spaceControlId(fields(source.moteGroup, ['groupId'], code).groupId, 'Presented Mote Group', code, true)
  }
  const recall = source.recall === undefined ? undefined : recallAddress(fields(source.recall, ['libraryId', 'noteId', 'blockId'], code), code)
  const humanChat = source.humanChat === undefined ? undefined : humanChatAddress(fields(source.humanChat, ['chatId', 'messageId'], code), code)
  const result = { ...(humanChat ? { humanChat } : {}), ...(recall ? { recall } : {}), ...(moteGroup ? { moteGroup } : {}), ...(goal ? { goal } : {}), ...(mote ? { mote } : {}), provenance: provenance(source.provenance, code), state: member(source.state, ['main-visible', 'floating', 'window', 'covered', 'pending', 'unknown'], 'Presentation', code),
    ...documentIdentity(source, source.state === 'window' || surface !== undefined, code), ...(surface ? { surface } : {}),
    tabId: nullableId(source.tabId, 'Presented Tab', code), regionId: nullableId(source.regionId, 'Presented Region', code),
    blockers: list(source.blockers, value => member(value, ['settings', 'quick-switcher'] as const, 'Overlay blocker', code), code) }
  if (surface && result.state !== 'window' && result.state !== 'pending' && result.state !== 'unknown') fail('The independent surface requires its original native document.', code)
  if (new Set(result.blockers).size !== result.blockers.length ||
    ((result.state === 'main-visible' || result.state === 'window') && (result.provenance !== 'observed' || result.blockers.length > 0)) ||
    (result.state === 'covered' && result.blockers.length === 0)) fail('Desktop presentation facts disagree.', code)
  return result
}
function floating(value: unknown, code: Code): AgentMuxDesktopFloating {
  const source = fields(value, ['provenance', 'state', 'topicId', 'tabId', 'regionId', 'sessionId', 'presentation'], code)
  return { provenance: provenance(source.provenance, code), state: member(source.state, ['closed', 'preview', 'pinned', 'unknown'], 'Floating state', code),
    topicId: nullableId(source.topicId, 'Floating Topic', code), tabId: nullableId(source.tabId, 'Floating Tab', code),
    regionId: nullableId(source.regionId, 'Floating Region', code), sessionId: nullableId(source.sessionId, 'Floating Session', code),
    presentation: member(source.presentation, ['visible', 'hidden', 'pending', 'unknown'], 'Floating presentation', code) }
}
function overlays(value: unknown, code: Code): AgentMuxDesktopOverlays {
  const source = fields(value, ['provenance', 'settings', 'quickSwitcher', 'settingsPage'], code)
  const page = Object.hasOwn(source, 'settingsPage') ? fields(source.settingsPage, ['sectionIds', 'sectionId', 'visible', 'hostId'], code) : null
  const sectionIds = page ? list(page.sectionIds, value => spaceControlId(value, 'Settings section ID', code), code) : []
  const sectionId = page ? nullableId(page.sectionId, 'Selected Settings section', code) : null
  if (page && (!sectionIds.length || new Set(sectionIds).size !== sectionIds.length || sectionId !== null && !sectionIds.includes(sectionId) ||
    page.visible === true && (source.settings !== true || source.provenance !== 'observed' || sectionId === null))) fail('Settings catalog and selected page disagree.', code)
  return { provenance: provenance(source.provenance, code), settings: nullableBoolean(source.settings, 'Settings', code),
    quickSwitcher: nullableBoolean(source.quickSwitcher, 'Quick switcher', code),
    ...(page ? { settingsPage: { sectionIds, sectionId, visible: nullableBoolean(page.visible, 'Settings page visible', code),
      ...(page.hostId === undefined ? {} : { hostId: nullableId(page.hostId, 'Selected Settings Host', code) }) } } : {}) }
}
function focus(value: unknown, code: Code): AgentMuxDesktopObservation['focus'] {
  const source = fields(value, ['executionSessionId', 'pmoSessionId', 'agent'], code)
  const agent = source.agent === null ? null : fields(source.agent, ['hostId', 'agentSessionId', 'presentationSessionId', 'state'], code)
  const result = { executionSessionId: nullableId(source.executionSessionId, 'Execution focus', code), pmoSessionId: nullableId(source.pmoSessionId, 'PMO focus', code),
    agent: agent === null ? null : { hostId: spaceControlId(agent.hostId, 'Focus Host', code), agentSessionId: spaceControlId(agent.agentSessionId, 'Focus Agent Session', code),
      presentationSessionId: nullableId(agent.presentationSessionId, 'Focus presentation Session', code), state: member(agent.state, ['visible', 'hidden', 'unconfirmed'], 'Focus Agent presentation', code) } }
  if (result.agent?.state === 'visible' && result.agent.presentationSessionId === null) fail('A visible Focus Agent requires its actual presentation identity.', code)
  return result
}
export function parseDesktopFocusSuccessReceipt(value: unknown): AgentMuxControlSuccessReceipt {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const source = fields(value, ['schemaVersion', 'requestId', 'ok', 'operation', 'result'], code)
  if (source.schemaVersion !== 5 || source.operation !== 'focus' || source.ok !== true) fail('Desktop focus receipt is invalid.', code)
  const body = fields(source.result, ['navigation', 'presentation', 'input', 'floating', 'overlays', 'focus', 'partial', 'save', 'issues'], code)
  const nav = fields(body.navigation, ['state', 'requested', 'selection', 'expectedAgentSessionId', 'expectedAgentHostId', 'moteLink'], code)
  const caret = fields(body.input, ['policy', 'outcome', 'before', 'after'], code)
  const saved = fields(body.save, ['layoutApplied', 'clientStateWritten', 'storageFlushRequested', 'diskDurability', 'reason'], code)
  const result: Omit<AgentMuxDesktopFocusResult, 'operation'> = {
    navigation: { state: member(nav.state, ['applied', 'unchanged', 'rejected', 'unconfirmed'], 'Navigation', code),
      requested: parseDesktopFocusTarget(nav.requested, code), selection: selection(nav.selection, code),
      ...(nav.moteLink === undefined ? {} : {moteLink:(()=>{const link=fields(nav.moteLink,['address','target'],code);return {address:parseSpaceLinkAddress(link.address,code),target:parseSpaceLinkTarget(link.target,code)}})()}),
      ...(Object.hasOwn(nav, 'expectedAgentSessionId') ? { expectedAgentSessionId: spaceControlId(nav.expectedAgentSessionId, 'Expected Agent Session ID', code) } : {}),
      ...(nav.expectedAgentHostId === undefined ? {} : { expectedAgentHostId: spaceControlId(nav.expectedAgentHostId, 'Expected Agent Host', code) }) },
    presentation: presentation(body.presentation, code), input: { policy: member(caret.policy, ['preserve', 'target'], 'Input policy', code),
      outcome: member(caret.outcome, ['preserved', 'transferred', 'unavailable', 'unconfirmed'], 'Input outcome', code), before: input(caret.before, code), after: input(caret.after, code) },
    floating: floating(body.floating, code), overlays: overlays(body.overlays, code), focus: focus(body.focus, code), partial: boolean(body.partial, 'Partial', code),
    save: { layoutApplied: boolean(saved.layoutApplied, 'Selection applied', code), clientStateWritten: boolean(saved.clientStateWritten, 'Client state written', code),
      storageFlushRequested: boolean(saved.storageFlushRequested, 'Storage flush', code), diskDurability: member(saved.diskDurability, ['unconfirmed','confirmed'], 'Disk durability', code),
      reason: saved.reason === null ? null : text(saved.reason, 'Save reason', code) },
    issues: list(body.issues, value => {
      const issue = fields(value, ['step', 'code', 'message', 'recovery', 'candidates'], code)
      return { step: text(issue.step, 'Issue step', code), code: text(issue.code, 'Issue code', code), message: text(issue.message, 'Issue message', code), recovery: text(issue.recovery, 'Issue recovery', code),
        ...(Object.hasOwn(issue, 'candidates') ? { candidates: list(issue.candidates, value => parseSpaceControlSelector(value, code), code) } : {}) }
    }, code)
  }
  const { navigation, input: observedInput } = result
  if (navigation.expectedAgentSessionId !== undefined && (navigation.requested.kind !== 'space' || !navigation.requested.regionId || navigation.requested.regionId === 'self')) {
    fail('An expected Agent Session requires one exact Region.', code)
  }
  if (navigation.expectedAgentHostId !== undefined && navigation.expectedAgentSessionId === undefined) fail('Agent Host condition lacks its Session.', code)
  if (observedInput.policy === 'target' && (navigation.requested.kind !== 'space' ||
    (!navigation.requested.tabId && !navigation.requested.regionId))) fail('Input target requires an exact Tab or Region.', code)
  const address = navigation.requested.kind === 'mote' ? navigation.requested.address : undefined
  const link = navigation.moteLink
  if (address && (!link || link.address.runtimeId !== address.runtimeId || link.address.linkId !== address.linkId || link.target.runtimeId !== address.runtimeId))
    fail('The public Mote receipt lost its exact original address binding.', code)
  if (!address && link) fail('An address resolution cannot replace a literal navigation request.', code)
  const independent = result.presentation.surface
  const targetSurface = navigation.requested.kind === 'survey' || navigation.requested.kind === 'recall' ? navigation.requested.kind : navigation.requested.kind === 'surface' ? navigation.requested.surface : undefined
  if (independent && independent !== targetSurface) fail('The independent surface does not match the original navigation target.', code)
  const presentedSurface = independent ?? navigation.selection.surface
  if ((navigation.state === 'applied' || navigation.state === 'unchanged')) {
    const requested = navigation.requested, actual = navigation.selection
    if (requested.kind === 'recall' && (result.presentation.recall?.libraryId !== requested.libraryId ||
      presentedSurface !== 'recall' || !['main-visible', 'window'].includes(result.presentation.state) ||
      result.presentation.recall?.noteId !== requested.noteId || result.presentation.recall.blockId !== requested.blockId))
      fail('Recall receipt does not confirm the exact saved reading target.', code)
    if (requested.kind === 'survey') {
      const selected = actual.survey, target = requested.selection
      if (presentedSurface !== 'survey' || !selected || (target.kind === 'page'
        ? !('kind' in selected) || selected.regionId !== target.regionId || selected.browserId !== target.browserId
        : !('zoneId' in selected) || selected.zoneId !== target.zoneId)) fail('Survey receipt does not confirm the exact saved reference.', code)
    }
    if (requested.kind === 'focus-agent' && (actual.surface !== 'focus' || actual.focusView !== 'list' ||
      result.focus.agent?.hostId !== requested.hostId || result.focus.agent.agentSessionId !== requested.agentSessionId || result.focus.agent.state !== 'visible'))
      fail('Focus Agent receipt is not visibly confirmed for the exact target.', code)
    if (requested.kind === 'settings' && (requested.sectionId === null ? result.overlays.settings !== false :
      result.overlays.settings !== true || result.overlays.settingsPage?.sectionId !== requested.sectionId || result.overlays.settingsPage.visible !== true ||
      requested.hostId !== undefined && result.overlays.settingsPage.hostId !== requested.hostId))
      fail('Settings receipt is not visibly confirmed for the exact registered page.', code)
    if (requested.kind === 'goal' && (actual.goalId !== requested.goalId || actual.surface !== 'goals' ||
      result.presentation.goal !== undefined && result.presentation.goal.goalId !== requested.goalId ||
      requested.runtimeId !== undefined && (result.presentation.goal?.runtimeId !== requested.runtimeId || result.presentation.goal?.namespace !== requested.namespace) ||
      requested.section !== undefined && result.presentation.goal?.section !== requested.section ||
      requested.nodeId !== undefined && result.presentation.goal?.nodeId !== requested.nodeId)) fail('Goal receipt target is mismatched.', code)
    if (requested.kind === 'surface' && (presentedSurface !== requested.surface || requested.surface === 'focus' && requested.view !== undefined && actual.focusView !== requested.view)) fail('Surface receipt target is mismatched.', code)
    if (requested.kind === 'mote') {
      const original=requested.address ? navigation.moteLink?.target : requested
      if (!original || actual.surface !== 'space' || actual.space?.spaceId !== original.spaceId || !result.presentation.mote ||
        result.presentation.mote.spaceId !== original.spaceId || result.presentation.mote.page !== (original.eventId === undefined ? 'discussion' : 'threads') ||
        result.presentation.mote.eventId !== (original.eventId ?? null)) fail('Mote receipt identities or original thread presentation are mismatched.', code)
    }
    if (requested.kind === 'mote-group' && (result.presentation.state !== 'floating' || result.presentation.moteGroup?.groupId !== requested.groupId))
      fail('Mote Group receipt does not confirm the exact visible conversation.', code)
    if (requested.kind === 'space') {
      const { kind: _, ...parent } = requested
      if (actual.surface !== 'space' || !actual.space || Object.entries(parent).some(([key, id]) => actual.space![(key === 'displayWorkspaceId' ? 'workspaceId' : key) as keyof AgentMuxDesktopSpaceSelection] !== id)) {
        fail('Space receipt parent identities are mismatched.', code)
      }
    }
  }
  const shownChat = result.presentation.humanChat, requestedChat = navigation.requested
  if (shownChat && (requestedChat.kind !== 'human-chat' || shownChat.chatId !== requestedChat.chatId ||
    shownChat.messageId !== requestedChat.messageId || result.presentation.state !== 'main-visible' || presentedSurface !== 'human-context') ||
    requestedChat.kind === 'human-chat' && (navigation.state === 'applied' || navigation.state === 'unchanged') && !shownChat)
    fail('The original saved conversation or message was not confirmed.', code)
  const shownRecall = result.presentation.recall, requestedRecall = navigation.requested
  if (shownRecall && (requestedRecall.kind !== 'recall' || shownRecall.libraryId !== requestedRecall.libraryId || shownRecall.noteId !== requestedRecall.noteId ||
    shownRecall.blockId !== requestedRecall.blockId || !['main-visible', 'window'].includes(result.presentation.state)))
    fail('Invalid Recall reading presentation.', code)
  const groupView = result.presentation.moteGroup
  if (result.focus.agent?.state === 'visible' && (navigation.selection.surface !== 'focus' || navigation.selection.focusView !== 'list' || !independent && !groupView && result.presentation.state !== 'main-visible'))
    fail('A visible Focus Agent requires the actual Focus list presentation.', code)
  if (groupView && (navigation.requested.kind !== 'mote-group' || navigation.requested.groupId !== groupView.groupId ||
    result.presentation.state !== 'floating' || result.presentation.provenance !== 'observed' ||
    result.presentation.tabId !== null || result.presentation.regionId !== null)) fail('Invalid floating Group presentation.', code)
  const map = !groupView && presentedSurface === 'focus' && navigation.selection.focusView === 'map'
  if (map && (result.presentation.tabId !== null || result.presentation.regionId !== null || result.presentation.windowId !== undefined ||
    result.presentation.documentGeneration !== undefined || result.presentation.state === 'floating' || result.presentation.state === 'window')) {
    fail('A map presentation cannot identify a retained, borrowed or native Region.', code)
  }
  if (!groupView && (result.presentation.state === 'main-visible' || result.presentation.state === 'floating' || result.presentation.state === 'window')) {
    const survey = navigation.selection.survey
    const presented = presentedSurface === 'space' ? navigation.selection.space
      : presentedSurface === 'survey' && survey ? ('zoneId' in survey ? survey.active
        : survey.presentation ?? { tabId: result.presentation.tabId, regionId: survey.regionId }) : null
    if (result.presentation.provenance !== 'observed' || result.presentation.tabId !== (presented?.tabId ?? null) ||
      result.presentation.regionId !== (presented?.regionId ?? null) ||
      (result.presentation.state === 'floating' && (!presented?.tabId || !presented.regionId))) {
      fail('Desktop presented identities disagree with selection.', code)
    }
  }
  if ((observedInput.outcome === 'preserved' && (observedInput.policy !== 'preserve' || observedInput.before.provenance !== 'observed' ||
    observedInput.after.provenance !== 'observed' || observedInput.after.connected !== true || observedInput.after.visible !== true || observedInput.after.inert !== false ||
    ['scope', 'ownerKind', 'tabId', 'regionId', 'sessionId', 'windowId', 'documentGeneration'].some(key => observedInput.before[key as keyof AgentMuxDesktopInput] !== observedInput.after[key as keyof AgentMuxDesktopInput]))) ||
    (observedInput.outcome === 'transferred' && (observedInput.policy !== 'target' ||
      (navigation.state !== 'applied' && navigation.state !== 'unchanged') || observedInput.after.provenance !== 'observed' ||
      observedInput.after.connected !== true || observedInput.after.visible !== true || observedInput.after.inert !== false ||
      observedInput.after.regionId !== navigation.selection.space?.regionId || observedInput.after.tabId !== navigation.selection.space?.tabId ||
      (result.presentation.state === 'window' && observedInput.after.scope !== 'window') ||
      (result.presentation.windowId !== undefined && (observedInput.after.windowId !== result.presentation.windowId ||
        observedInput.after.documentGeneration !== result.presentation.documentGeneration)))) ||
    (!result.partial && (navigation.state === 'rejected' || navigation.state === 'unconfirmed' || (navigation.requested.kind !== 'settings' && !groupView && result.presentation.state !== 'main-visible' && result.presentation.state !== 'window') ||
      observedInput.outcome === 'unavailable' || observedInput.outcome === 'unconfirmed'))) fail('Focus receipt confirmation is inconsistent.', code)
  const receipt = { schemaVersion: 5 as const, requestId: spaceControlId(source.requestId, 'Receipt Request', code), ok: true as const, operation: 'focus' as const, result }
  budget(receipt, code)
  return receipt
}
