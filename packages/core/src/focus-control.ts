import { AgentMuxError } from './errors.js'
import { parseAmuxObjectLink } from './sharing.js'
import { rpcRecord } from './rpc-data.js'
import { AGENTMUX_RPC_MAX_MESSAGE_BYTES } from './public-rpc-frame.js'

/** Presentation references are not canonical Agent Session identities. */
export type AgentMuxFocusContextReference = { hostId: string; contextId: string }
export type AgentMuxFocusScope =
  | { kind: 'project'; hostId: string; projectSpaceId: string }
  | { kind: 'collection'; hostId: string; categorySpaceIds: readonly string[] }
export type AgentMuxFocusSelection = { kind: 'all' } |
  { kind: 'members'; references: readonly AgentMuxFocusContextReference[] }
export type AgentMuxFocusTaskReference =
  | { scope: AgentMuxFocusScope; selection: Extract<AgentMuxFocusSelection, { kind: 'all' }> }
  | { scope: AgentMuxFocusScope | { kind: 'selection' }; selection: Extract<AgentMuxFocusSelection, { kind: 'members' }> }
export type AgentMuxFocusListParams = { limit?: number; cursor?: string }
export type AgentMuxFocusAgentParams = AgentMuxFocusListParams & { query?: string; includeCompletion?: boolean }
export type AgentMuxFocusAgent = {
  presentationSessionId: string; hostId: string; runtimeId: string | null; agentSessionId: string
  name: string; hostLabel: string; projectName: string; workspacePath: string
  pinned: boolean; priority: 0 | 1; lastActivityAt: number | null
  /** Present only when requested. Null means no confirmed completion is known. */
  lastCompletedAt?: number | null
  recap: string | null; reference: string | null
}
export const FOCUS_AGENT_RECAP_MAX = 180
export type AgentMuxFocusReadParams = AgentMuxFocusTaskReference & AgentMuxFocusListParams
export type AgentMuxFocusSource = { clientId: string; rendererId: string; documentGeneration: number }
export type AgentMuxFocusGroup = { scope: AgentMuxFocusScope; name: string; identityStatus: 'confirmed' | 'unconfirmed'; memberCount: number }
export type AgentMuxFocusMember = {
  reference: AgentMuxFocusContextReference; availability: 'observed' | 'changed' | 'unconfirmed'
  name: string | null; kind: string | null
  /** Saved Focus preference at this source. Omission means it was not confirmed. */
  pinned?: boolean
  state: { process: string | null; semantic: string | null; label: string | null; unobserved: boolean } | null
  agent: { hostId: string; agentSessionId: string; run: { runId: string } } | null
  excerpt: { text: string; truncated: boolean } | null
  locations: { status: 'confirmed' | 'unconfirmed'; occurrences: readonly {
    hostId: string; workspaceId: string; groupId: string; tabId: string; regionId: string
  }[] }
}
export type AgentMuxFocusPage<Item> = {
  schemaVersion: 1; source: AgentMuxFocusSource; readAt: number
  status: 'observed' | 'changed' | 'unconfirmed' | 'unavailable'
  items: readonly Item[]; nextCursor: string | null
  coverage: { complete: boolean; total: number; selected: number; returned: number
    sourceStatuses: readonly { source: string; status: 'observed' | 'unconfirmed' | 'unavailable' }[] }
  issues: readonly { code: string; message: string }[]
}
export type AgentMuxFocusGroupDirectoryPage = AgentMuxFocusPage<AgentMuxFocusGroup>
export type AgentMuxFocusGroupPage = AgentMuxFocusPage<AgentMuxFocusMember> & AgentMuxFocusTaskReference
export const FOCUS_METHODS = { 'focus.ls': 'short', 'focus.read': 'short', 'focus.agents': 'short' } as const
export type FocusMethod = keyof typeof FOCUS_METHODS
export type FocusParams = { 'focus.ls': AgentMuxFocusListParams; 'focus.read': AgentMuxFocusReadParams; 'focus.agents': AgentMuxFocusAgentParams }
export type FocusResults = { 'focus.ls': AgentMuxFocusGroupDirectoryPage; 'focus.read': AgentMuxFocusGroupPage; 'focus.agents': AgentMuxFocusPage<AgentMuxFocusAgent> }
export const FOCUS_READ_MAX_REFERENCES = 256
export const FOCUS_PAGE_DEFAULT = 50
export const FOCUS_PAGE_MAX = 100
export const FOCUS_EXCERPT_MAX = 600

function fail(code: string, message = 'The original Focus read is invalid. Keep its exact scope and existing work.'): never {
  throw new AgentMuxError(message, code)
}
function text(value: unknown, code: string, identity = false): string {
  if (typeof value !== 'string' || value.includes('\0') || identity && !value.trim()) fail(code)
  return value
}
function count(value: unknown, code: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) fail(code)
  return value as number
}
function oneOf<T extends string>(value: unknown, values: readonly T[], code: string): T {
  if (!values.includes(value as T)) fail(code)
  return value as T
}
function list(value: unknown, code: string): unknown[] { if (!Array.isArray(value)) fail(code); return value }
function boolean(value: unknown, code: string): boolean { if (typeof value !== 'boolean') fail(code); return value }
function nullable(value: unknown, code: string): string | null { return value === null ? null : text(value, code) }
function budget(value: unknown, code: string): void {
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > AGENTMUX_RPC_MAX_MESSAGE_BYTES) {
    fail(code, 'This Focus request exceeds the original transport budget. Keep the complete task and read its exact member batches separately; no Agent was changed.')
  }
}
export function parseFocusScope(value: unknown, code = 'INVALID_CONTROL_REQUEST'): AgentMuxFocusScope {
  const p = rpcRecord(value, ['kind', 'hostId', 'projectSpaceId', 'categorySpaceIds'], code)
  const hostId = text(p.hostId, code, true)
  if (p.kind === 'project' && p.categorySpaceIds === undefined) return { kind: 'project', hostId, projectSpaceId: text(p.projectSpaceId, code, true) }
  if (p.kind === 'collection' && p.projectSpaceId === undefined) return { kind: 'collection', hostId,
    categorySpaceIds: [...new Set(list(p.categorySpaceIds, code).map(id => text(id, code, true)))].sort() }
  return fail(code)
}
function reference(value: unknown, code: string): AgentMuxFocusContextReference {
  const p = rpcRecord(value, ['hostId', 'contextId'], code)
  return { hostId: text(p.hostId, code, true), contextId: text(p.contextId, code, true) }
}
export const focusContextReferenceKey = (ref: AgentMuxFocusContextReference): string => JSON.stringify([ref.hostId, ref.contextId])
export function parseFocusTaskReference(value: unknown, code = 'INVALID_CONTROL_REQUEST'): AgentMuxFocusTaskReference {
  const p = rpcRecord(value, ['scope', 'selection'], code), s = rpcRecord(p.selection, ['kind', 'references'], code)
  const explicit = p.scope && typeof p.scope === 'object' && 'kind' in p.scope && p.scope.kind === 'selection'
  if (explicit) rpcRecord(p.scope, ['kind'], code)
  const scope = explicit ? { kind: 'selection' as const } : parseFocusScope(p.scope, code)
  if (s.kind === 'all' && scope.kind !== 'selection' && s.references === undefined) return { scope, selection: { kind: 'all' } }
  if (s.kind !== 'members') return fail(code)
  const refs = list(s.references, code).map(item => reference(item, code))
  const references = [...new Map(refs.map(ref => [focusContextReferenceKey(ref), ref])).entries()]
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, ref]) => ref)
  const result: AgentMuxFocusTaskReference = { scope, selection: { kind: 'members', references } }
  budget(result, code)
  return result
}
export function parseFocusSource(value: unknown, code = 'CONTROL_PROTOCOL_ERROR'): AgentMuxFocusSource {
  const p = rpcRecord(value, ['clientId', 'rendererId', 'documentGeneration'], code)
  return { clientId: text(p.clientId, code, true), rendererId: text(p.rendererId, code, true), documentGeneration: count(p.documentGeneration, code) }
}
export function parseFocusParams<M extends FocusMethod>(method: M, value: unknown, code = 'INVALID_CONTROL_REQUEST'): FocusParams[M] {
  const p = rpcRecord(value, method === 'focus.read' ? ['scope', 'selection', 'limit', 'cursor'] : method === 'focus.agents' ? ['query', 'includeCompletion', 'limit', 'cursor'] : ['limit', 'cursor'], code)
  const limit = p.limit === undefined ? undefined : count(p.limit, code)
  if (limit !== undefined && (limit < 1 || limit > FOCUS_PAGE_MAX)) fail(code)
  const page = { ...(limit === undefined ? {} : { limit }), ...(p.cursor === undefined ? {} : { cursor: text(p.cursor, code, true) }) }
  let result: FocusParams[FocusMethod] = page
  if (method === 'focus.agents') result = { ...page,
    ...(p.query === undefined ? {} : { query: text(p.query, code) }),
    ...(p.includeCompletion === undefined ? {} : { includeCompletion: boolean(p.includeCompletion, code) }) }
  if (method === 'focus.read') {
    const task = parseFocusTaskReference({ scope: p.scope, selection: p.selection }, code)
    if (task.selection.kind === 'members' && task.selection.references.length > FOCUS_READ_MAX_REFERENCES) {
      fail('FOCUS_SELECTION_LIMIT', 'One Focus read accepts at most 256 exact references. Keep the complete selection and read its exact batches; do not truncate or change it to all.')
    }
    result = { ...task, ...page }
  }
  budget(result, code)
  return result as FocusParams[M]
}
function group(value: unknown, code: string): AgentMuxFocusGroup {
  const p = rpcRecord(value, ['scope', 'name', 'identityStatus', 'memberCount'], code)
  const scope = parseFocusScope(p.scope, code), identityStatus = oneOf(p.identityStatus, ['confirmed', 'unconfirmed'], code)
  if (scope.kind === 'collection' && scope.categorySpaceIds.length === 0 && identityStatus === 'confirmed') fail(code)
  return { scope, name: text(p.name, code), identityStatus, memberCount: count(p.memberCount, code) }
}
function member(value: unknown, code: string): AgentMuxFocusMember {
  const p = rpcRecord(value, ['reference', 'availability', 'name', 'kind', 'pinned', 'state', 'agent', 'excerpt', 'locations'], code)
  const state = p.state === null ? null : rpcRecord(p.state, ['process', 'semantic', 'label', 'unobserved'], code)
  const agent = p.agent === null ? null : rpcRecord(p.agent, ['hostId', 'agentSessionId', 'run'], code)
  const excerpt = p.excerpt === null ? null : rpcRecord(p.excerpt, ['text', 'truncated'], code)
  const locations = rpcRecord(p.locations, ['status', 'occurrences'], code)
  const result: AgentMuxFocusMember = { reference: reference(p.reference, code), availability: oneOf(p.availability, ['observed', 'changed', 'unconfirmed'], code),
    name: nullable(p.name, code), kind: nullable(p.kind, code),
    ...(p.pinned !== undefined ? { pinned: boolean(p.pinned, code) } : {}),
    state: state ? { process: nullable(state.process, code), semantic: nullable(state.semantic, code), label: nullable(state.label, code), unobserved: boolean(state.unobserved, code) } : null,
    agent: agent ? { hostId: text(agent.hostId, code, true), agentSessionId: text(agent.agentSessionId, code, true), run: { runId: text(rpcRecord(agent.run, ['runId'], code).runId, code, true) } } : null,
    excerpt: excerpt ? { text: text(excerpt.text, code), truncated: boolean(excerpt.truncated, code) } : null,
    locations: { status: oneOf(locations.status, ['confirmed', 'unconfirmed'], code), occurrences: list(locations.occurrences, code).map(item => {
      const at = rpcRecord(item, ['hostId', 'workspaceId', 'groupId', 'tabId', 'regionId'], code)
      return { hostId: text(at.hostId, code, true), workspaceId: text(at.workspaceId, code, true), groupId: text(at.groupId, code, true), tabId: text(at.tabId, code, true), regionId: text(at.regionId, code, true) }
    }) } }
  if (result.excerpt && result.excerpt.text.length > FOCUS_EXCERPT_MAX) fail(code)
  return result
}
function directoryAgent(value: unknown, code: string): AgentMuxFocusAgent {
  const p = rpcRecord(value, ['presentationSessionId', 'hostId', 'runtimeId', 'agentSessionId', 'name', 'hostLabel', 'projectName', 'workspacePath',
    'pinned', 'priority', 'lastActivityAt', 'lastCompletedAt', 'recap', 'reference'], code)
  const agentSessionId = text(p.agentSessionId, code, true), runtimeId = nullable(p.runtimeId, code)
  const pinned = boolean(p.pinned, code), priority = pinned ? 0 : 1
  const recap = nullable(p.recap, code), reference = nullable(p.reference, code)
  if (p.priority !== priority || recap !== null && recap.length > FOCUS_AGENT_RECAP_MAX) fail(code)
  if (reference !== null) {
    let target
    try { target = parseAmuxObjectLink(reference) } catch { return fail(code) }
    if (!(target.kind === 'agent' && target.agentSessionId === agentSessionId ||
      target.kind === 'host' && runtimeId && target.runtimeId === runtimeId && target.resource?.kind === 'agent' && target.resource.agentSessionId === agentSessionId)) fail(code)
  }
  return { presentationSessionId: text(p.presentationSessionId, code, true), hostId: text(p.hostId, code, true), runtimeId, agentSessionId,
    name: text(p.name, code), hostLabel: text(p.hostLabel, code), projectName: text(p.projectName, code), workspacePath: text(p.workspacePath, code),
    pinned, priority, lastActivityAt: p.lastActivityAt === null ? null : count(p.lastActivityAt, code),
    ...(p.lastCompletedAt === undefined ? {} : { lastCompletedAt: p.lastCompletedAt === null ? null : count(p.lastCompletedAt, code) }), recap, reference }
}

/** Strict public and IPC reply validation; presentation strings grant no control authority. */
export function parseFocusResult<M extends FocusMethod>(method: M, value: unknown, input?: FocusParams[M]): FocusResults[M] {
  const code = 'CONTROL_PROTOCOL_ERROR', p = rpcRecord(value, ['schemaVersion', 'source', 'readAt', 'status', 'items', 'nextCursor', 'coverage', 'issues', ...(method === 'focus.read' ? ['scope', 'selection'] : [])], code)
  if (p.schemaVersion !== 1 || typeof p.readAt !== 'number' || !Number.isFinite(p.readAt) || p.readAt < 0) fail(code)
  const coverage = rpcRecord(p.coverage, ['complete', 'total', 'selected', 'returned', 'sourceStatuses'], code)
  const items = list(p.items, code).map(item => method === 'focus.agents' ? directoryAgent(item, code) : method === 'focus.ls' ? group(item, code) : member(item, code))
  const complete = boolean(coverage.complete, code), nextCursor = p.nextCursor === null ? null : text(p.nextCursor, code, true)
  const total = count(coverage.total, code), selected = count(coverage.selected, code), returned = count(coverage.returned, code)
  if (items.length > (input ? input.limit ?? FOCUS_PAGE_DEFAULT : FOCUS_PAGE_MAX) || items.length !== returned || returned > selected || complete && nextCursor !== null) fail(code)
  const status = oneOf(p.status, ['observed', 'changed', 'unconfirmed', 'unavailable'], code)
  const result = { schemaVersion: 1 as const, source: parseFocusSource(p.source), readAt: p.readAt, status, items, nextCursor,
    coverage: { complete, total, selected, returned, sourceStatuses: list(coverage.sourceStatuses, code).map(value => {
      const entry = rpcRecord(value, ['source', 'status'], code)
      return { source: text(entry.source, code, true), status: oneOf(entry.status, ['observed', 'unconfirmed', 'unavailable'], code) }
    }) }, issues: list(p.issues, code).map(value => {
      const issue = rpcRecord(value, ['code', 'message'], code)
      return { code: text(issue.code, code, true), message: text(issue.message, code) }
    }) }
  if (method === 'focus.agents') {
    const agents = items as AgentMuxFocusAgent[]
    const withCompletion = input ? (input as AgentMuxFocusAgentParams).includeCompletion === true : agents[0]?.lastCompletedAt !== undefined
    if (agents.some(item => (item.lastCompletedAt !== undefined) !== withCompletion)) fail(code)
    if (new Set(agents.map(item => JSON.stringify([item.hostId, item.agentSessionId]))).size !== agents.length) fail(code)
    return result as unknown as FocusResults[M]
  }
  if (method === 'focus.ls') return result as unknown as FocusResults[M]
  const task = parseFocusTaskReference({ scope: p.scope, selection: p.selection }, code)
  if (input && JSON.stringify(task) !== JSON.stringify(parseFocusTaskReference({ scope: (input as AgentMuxFocusReadParams).scope, selection: (input as AgentMuxFocusReadParams).selection }, code))) fail(code)
  const readItems = items as AgentMuxFocusMember[]
  if (new Set(readItems.map(item => focusContextReferenceKey(item.reference))).size !== readItems.length) fail(code)
  if (task.selection.kind === 'members') {
    const keys = new Set(task.selection.references.map(focusContextReferenceKey))
    if (readItems.some(item => !keys.has(focusContextReferenceKey(item.reference)))) fail(code)
  }
  return { ...result, ...task } as FocusResults[M]
}
