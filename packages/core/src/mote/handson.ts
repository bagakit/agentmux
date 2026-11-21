import { AgentMuxError } from '../errors.js'
import { rpcRecord } from '../rpc-data.js'
import type { AgentMuxSpaceAddress } from '../space-control.js'
import type { AgentMuxSpatialAgentOpenRequest } from '../spatial-agent-open-contract.js'
import type { AgentMuxRpcResult } from '../public-rpc.js'
import { parseMotePreferencesTarget, sameMotePreferencesTarget, type MotePreferencesTarget } from './preferences.js'

export type MoteHandsonProject = { spaceId: string; zoneId: string; displayWorkspaceId: string; groupId: string | null }
export type MoteHandsonAgent = { hostId: string; agentSessionId: string }
export type MoteHandsonCreate = {
  kind: 'create'; target: MotePreferencesTarget; operationId: string; title: string; prompt: string; executorId: string; project: MoteHandsonProject
}
export type MoteHandsonOpen = MoteHandsonCreate | { kind: 'continue'; target: MotePreferencesTarget; operationId: string }
export type MoteHandsonList = { target: MotePreferencesTarget; operationId?: string; before?: number; limit?: number }
export type MoteHandsonOrigins = { agent: MoteHandsonAgent; before?: number; limit?: number }
export type MoteHandsonThread = {
  sequence: number; target: MotePreferencesTarget; operationId: string; title: string; project: MoteHandsonProject
  state: 'pending' | 'unconfirmed' | 'link-pending' | 'ready' | 'rejected'; address: AgentMuxSpaceAddress | null; agent: MoteHandsonAgent | null; issue: string | null
}
export type MoteHandsonPage = { threads: MoteHandsonThread[]; next: number | null }
export type MoteHandsonParamsMap = {
  'space.mote.dialogue.handson.open': MoteHandsonOpen
  'space.mote.dialogue.handson.list': MoteHandsonList
  'space.mote.dialogue.handson.origins': MoteHandsonOrigins
}
export type MoteHandsonResultMap = {
  'space.mote.dialogue.handson.open': MoteHandsonThread
  'space.mote.dialogue.handson.list': MoteHandsonPage
  'space.mote.dialogue.handson.origins': MoteHandsonPage
}
export type MoteHandsonMethod = keyof MoteHandsonParamsMap
export const MOTE_HANDSON_METHODS = { 'space.mote.dialogue.handson.open': 'long', 'space.mote.dialogue.handson.list': 'short', 'space.mote.dialogue.handson.origins': 'short' } as const
export function isMoteHandsonMethod(method: string): method is MoteHandsonMethod { return Object.hasOwn(MOTE_HANDSON_METHODS, method) }

const invalid = (code: string): never => { throw new AgentMuxError('The Handson Thread requires its exact Mote, project and operation or Agent reference.', code) }
function text(value: unknown, code: string, multiline = false): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || !multiline && /[\r\n]/u.test(value)) return invalid(code)
  return value
}
function positive(value: unknown, code: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) return invalid(code)
  return Number(value)
}
function project(value: unknown, code: string): MoteHandsonProject {
  const fields = ['spaceId', 'zoneId', 'displayWorkspaceId', 'groupId'] as const, record = rpcRecord(value, fields, code)
  return { spaceId: text(record.spaceId, code), zoneId: text(record.zoneId, code),
    displayWorkspaceId: text(record.displayWorkspaceId, code), groupId: record.groupId === null ? null : text(record.groupId, code) }
}
function agent(value: unknown, code: string): MoteHandsonAgent {
  const record = rpcRecord(value, ['hostId', 'agentSessionId'], code)
  return { hostId: text(record.hostId, code), agentSessionId: text(record.agentSessionId, code) }
}
export function sameHandsonProject(a: MoteHandsonProject, b: MoteHandsonProject | AgentMuxSpaceAddress): boolean {
  return a.spaceId === b.spaceId && a.zoneId === b.zoneId && a.displayWorkspaceId === b.displayWorkspaceId && a.groupId === b.groupId
}
export function matchesHandsonAddress(project: MoteHandsonProject, address: AgentMuxSpaceAddress): boolean {
  return sameHandsonProject(project.groupId === null ? { ...project, groupId: address.groupId } : project, address)
}
export function sameHandsonAgent(a: MoteHandsonAgent, b: MoteHandsonAgent): boolean {
  return a.hostId === b.hostId && a.agentSessionId === b.agentSessionId
}

/** Only the Host's qualified Handson admission can attach a background placement to this creation. */
export type MoteHandsonPlacement = { creationId: string; project: MoteHandsonProject }
export function handsonBackgroundCandidate(request: AgentMuxSpatialAgentOpenRequest, authority: MoteHandsonPlacement | undefined): AgentMuxSpatialAgentOpenRequest {
  const { destination } = request
  if (!authority || request.requestId !== authority.creationId || destination.spaceId !== authority.project.spaceId ||
    destination.zoneId !== authority.project.zoneId || destination.displayWorkspaceId !== authority.project.displayWorkspaceId ||
    destination.groupId !== authority.project.groupId) return request
  const { displayWorkspaceId: _display, groupId: _group, ...execution } = destination
  return { ...request, destination: execution }
}

export function parseMoteHandsonParams<M extends MoteHandsonMethod>(method: M, value: unknown): MoteHandsonParamsMap[M] {
  const code = 'INVALID_CONTROL_REQUEST'
  if (method === 'space.mote.dialogue.handson.open') {
    const base = rpcRecord(value, undefined, code)
    const p = rpcRecord(value, base.kind === 'create' ? ['kind', 'target', 'operationId', 'title', 'prompt', 'executorId', 'project'] : ['kind', 'target', 'operationId'], code)
    const target = parseMotePreferencesTarget(p.target, code), operationId = text(p.operationId, code)
    if (p.kind === 'continue') return { kind: p.kind, target, operationId } as MoteHandsonParamsMap[M]
    if (p.kind !== 'create') return invalid(code)
    return { kind: p.kind, target, operationId, title: text(p.title, code), prompt: text(p.prompt, code, true),
      executorId: text(p.executorId, code), project: project(p.project, code) } as MoteHandsonParamsMap[M]
  }
  const p = rpcRecord(value, method === 'space.mote.dialogue.handson.list' ? ['target', 'operationId', 'before', 'limit'] : ['agent', 'before', 'limit'], code)
  const pagination = { ...(p.before === undefined ? {} : { before: positive(p.before, code) }), ...(p.limit === undefined ? {} : { limit: positive(p.limit, code) }) }
  if (pagination.limit !== undefined && pagination.limit > 100) return invalid(code)
  if (method === 'space.mote.dialogue.handson.origins') return { agent: agent(p.agent, code), ...pagination } as MoteHandsonParamsMap[M]
  return { target: parseMotePreferencesTarget(p.target, code), ...(p.operationId === undefined ? {} : { operationId: text(p.operationId, code) }), ...pagination } as MoteHandsonParamsMap[M]
}

export function parseMoteHandsonThread(value: unknown): MoteHandsonThread {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const p = rpcRecord(value, ['sequence', 'target', 'operationId', 'title', 'project', 'state', 'address', 'agent', 'issue'], code)
  const targetProject = project(p.project, code)
  let address: AgentMuxSpaceAddress | null = null
  if (p.address !== null) {
    const { workspaceId, tabId, regionId, ...placement } = rpcRecord(p.address, ['spaceId', 'zoneId', 'displayWorkspaceId', 'groupId', 'workspaceId', 'tabId', 'regionId'], code)
    address = { ...project(placement, code), groupId: text(placement.groupId, code), workspaceId: text(workspaceId, code),
      tabId: text(tabId, code), regionId: text(regionId, code) }
    if (!matchesHandsonAddress(targetProject, address)) return invalid(code)
  }
  const receiver = p.agent === null ? null : agent(p.agent, code)
  const state = p.state
  if (state !== 'pending' && state !== 'unconfirmed' && state !== 'link-pending' && state !== 'ready' && state !== 'rejected' ||
    (state === 'ready' || state === 'link-pending') && (!address || !receiver) ||
    (state === 'pending' || state === 'rejected') && (address || receiver) ||
    (state === 'ready' || state === 'pending') !== (p.issue === null)) return invalid(code)
  return { sequence: positive(p.sequence, code), target: parseMotePreferencesTarget(p.target, code), operationId: text(p.operationId, code), title: text(p.title, code),
    project: targetProject, state, address, agent: receiver, issue: p.issue === null ? null : text(p.issue, code, true) }
}

export function parseMoteHandsonResult<M extends MoteHandsonMethod>(method: M, value: unknown, input: MoteHandsonParamsMap[M]): MoteHandsonResultMap[M] {
  const code = 'CONTROL_PROTOCOL_ERROR'
  if (method === 'space.mote.dialogue.handson.open') {
    const thread = parseMoteHandsonThread(value), request = input as MoteHandsonOpen
    if (thread.operationId !== request.operationId || !sameMotePreferencesTarget(thread.target, request.target) ||
      request.kind === 'create' && (!sameHandsonProject(request.project, thread.project) || request.title !== thread.title)) return invalid(code)
    return thread as MoteHandsonResultMap[M]
  }
  const body = rpcRecord(value, ['threads', 'next'], code), request = input as MoteHandsonList | MoteHandsonOrigins
  if (!Array.isArray(body.threads) || body.threads.length > (request.limit ?? 50)) return invalid(code)
  const threads = body.threads.map(parseMoteHandsonThread)
  let previous = request.before ?? Infinity
  for (const thread of threads) {
    if (thread.sequence >= previous || ('target' in request
      ? !sameMotePreferencesTarget(request.target, thread.target) || (request.operationId === undefined ? thread.state === 'rejected' : thread.operationId !== request.operationId)
      : !thread.agent || !sameHandsonAgent(request.agent, thread.agent))) return invalid(code)
    previous = thread.sequence
  }
  if (body.next !== null && (!threads.length || body.next !== previous)) return invalid(code)
  return { threads, next: body.next as number | null } as MoteHandsonResultMap[M]
}

/** The original creation owner retains commands and input receipts. A Thread owns the relationship. */
export type MoteHandsonCallContext = {
  actor: string
  caller?: MoteHandsonAgent
  signal?: AbortSignal
  assertCurrent(): Promise<void>
  open(request: MoteHandsonCreate, creationId: string, assertProject: () => Promise<void>): Promise<AgentMuxRpcResult<'agent.open'>>
  inspect(creationId: string): Promise<AgentMuxRpcResult<'agent.open'> | null>
}
export interface MoteHandsonPort {
  open(input: MoteHandsonOpen, context: MoteHandsonCallContext): Promise<MoteHandsonThread>
  list(input: MoteHandsonList, context: MoteHandsonCallContext): Promise<MoteHandsonPage>
  origins(input: MoteHandsonOrigins, context: MoteHandsonCallContext): Promise<MoteHandsonPage>
}
