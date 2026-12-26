import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { AgentMuxError } from './errors.js'
import { rpcRecord, rpcString } from './rpc-data.js'

export type MountedTerminalRequest = {
  operationId: string
  regionId: string
  expectedRuntimeId: string
  program: string
}
export type MountedTerminalReview = { operationId: string; requestDigest: string; decision: 'approve' | 'reject' }
export type MountedTerminalInput = MountedTerminalRequest | MountedTerminalReview | { operationId: string }
export type MountedTerminalMethod = 'terminal.mounted.request' | 'terminal.mounted.inspect' | 'terminal.mounted.review'
export function isMountedTerminalMethod(value: string): value is MountedTerminalMethod {
  return value === 'terminal.mounted.request' || value === 'terminal.mounted.inspect' || value === 'terminal.mounted.review'
}

export type MountedTerminalProposal = {
  request: MountedTerminalRequest
  requester: { runtimeId: string; agentSessionId: string; runId: string }
  target: {
    hostId: string; ownerInstanceId: string; spaceId: string; zoneId: string; workspaceId: string
    workspacePath: string; tabId: string; regionId: string; agentSessionId: string | null; runId: string | null
  }
  terminal: { tabId: string; regionId: string; createOperationId: string }
}

export type MountedTerminalRecord = MountedTerminalProposal & { requestDigest: string } & (
  | { state: 'pending' | 'executing' | 'rejected' }
  | { state: 'started'; runId: string; programReadiness: 'unknown' }
  | { state: 'unconfirmed'; errorCode: string }
)

function invalid(): never {
  throw new AgentMuxError('The original Terminal request, target or decision does not match.', 'INVALID_CONTROL_REQUEST')
}
function digest(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) invalid()
  return value
}

export function parseMountedTerminalInput(method: MountedTerminalMethod, value: unknown): MountedTerminalInput {
  const fields = method === 'terminal.mounted.request' ? ['regionId', 'expectedRuntimeId', 'program']
    : method === 'terminal.mounted.review' ? ['requestDigest', 'decision'] : []
  const p = rpcRecord(value, ['operationId', ...fields])
  const operationId = rpcString(p.operationId, 'Terminal request ID')
  if (method === 'terminal.mounted.inspect') return { operationId }
  if (method === 'terminal.mounted.review') {
    if (p.decision !== 'approve' && p.decision !== 'reject') invalid()
    return { operationId, requestDigest: digest(p.requestDigest), decision: p.decision }
  }
  const program = rpcString(p.program, 'Program name')
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/u.test(program)) throw new AgentMuxError(
    'Choose one program name without a path, arguments or shell syntax.', 'INVALID_CONTROL_REQUEST')
  return { operationId, regionId: rpcString(p.regionId, 'Mounted Region'),
    expectedRuntimeId: rpcString(p.expectedRuntimeId, 'Project Runtime'), program }
}

function strings<K extends string>(value: unknown, fields: readonly K[], extra: string[] = []): Record<K, string> {
  const p = rpcRecord(value, [...fields, ...extra])
  return Object.fromEntries(fields.map(key => [key, rpcString(p[key], key)])) as Record<K, string>
}

// Use one field order for storage, review and RPC, regardless of JSON key order.
function parseProposal(p: Record<string, unknown>): MountedTerminalProposal {
  const request = parseMountedTerminalInput('terminal.mounted.request', p.request)
  if (!('program' in request)) invalid()
  const requester = strings(p.requester, ['runtimeId', 'agentSessionId', 'runId'])
  const binding = strings(p.target, ['hostId', 'ownerInstanceId', 'spaceId', 'zoneId', 'workspaceId',
    'workspacePath', 'tabId', 'regionId'], ['agentSessionId', 'runId'])
  const { agentSessionId, runId } = rpcRecord(p.target)
  const target = { ...binding, agentSessionId: agentSessionId === null ? null : rpcString(agentSessionId, 'Member Session'),
    runId: runId === null ? null : rpcString(runId, 'Member Run') }
  const terminal = strings(p.terminal, ['tabId', 'regionId', 'createOperationId'])
  if (requester.runtimeId === request.expectedRuntimeId || target.tabId === terminal.tabId ||
      target.regionId === terminal.regionId) invalid()
  return { request, requester, target, terminal }
}

export function mountedTerminalDigest(value: MountedTerminalProposal): string {
  return createHash('sha256').update('agentmux.mounted-terminal.v1\0').update(JSON.stringify(parseProposal(value))).digest('hex')
}

export function parseMountedTerminalRecord(value: unknown, input: MountedTerminalInput, callerId?: string): MountedTerminalRecord {
  const p = rpcRecord(value)
  const state = p.state
  rpcRecord(p, ['request', 'requester', 'target', 'terminal', 'requestDigest', 'state',
    ...(state === 'started' ? ['runId', 'programReadiness'] : state === 'unconfirmed' ? ['errorCode'] : [])])
  const plan = parseProposal(p)
  const requestDigest = digest(p.requestDigest)
  if (requestDigest !== mountedTerminalDigest(plan) || input.operationId !== plan.request.operationId ||
      callerId !== undefined && plan.requester.agentSessionId !== callerId ||
      'program' in input && !isDeepStrictEqual(input, plan.request) ||
      'decision' in input && (requestDigest !== input.requestDigest || state === 'pending' ||
        (state === 'rejected') !== (input.decision === 'reject'))) invalid()
  const record = { ...plan, requestDigest }
  if (state === 'pending' || state === 'rejected' || state === 'executing') return { ...record, state }
  if (state === 'started' && p.programReadiness === 'unknown')
    return { ...record, state, runId: rpcString(p.runId, 'Terminal Run'), programReadiness: p.programReadiness }
  if (state === 'unconfirmed') return { ...record, state, errorCode: rpcString(p.errorCode, 'Launch error') }
  return invalid()
}
