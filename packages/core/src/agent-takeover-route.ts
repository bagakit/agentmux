import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { rpcRecord, rpcString } from './rpc-data.js'
import { AgentMuxError } from './errors.js'
import { optionalInputEpoch, validateAgentPromptInputKey } from './agent-prompt-condition.js'
import { matchesTakeoverInputStatus } from './agent-takeover-input-status.js'
import type { AgentTakeoverDeliveryResult, AgentTakeoverQuery } from './agent-takeover.js'
import type { SpaceAuthoritySource } from './space-reference.js'
import type { AgentMuxRunRef } from './types.js'

type SourceActions = { closeOperationId?: string; automationOperationId?: string }
type Endpoints = {
  source: SourceActions & { hostId: string; agentSessionId: string | null; runId: string | null }
  recipient: { hostId: string; agentSessionId: string; runId: string; inputEpoch?: string; terminalEligible: boolean }
}

/** Immutable ingress metadata. Older digest-only routes remain inspectable with the exact original request. */
export type AgentTakeoverRoute = {
  operationId: string
  requestDigest: string
  sourceRuntimeId: string
  recipientRuntimeId: string
  promptDigest: string
} & (Endpoints | { source?: never; recipient?: never })

export type LocatedDelivery = { sequence: number; route: AgentTakeoverRoute & { source: NonNullable<AgentTakeoverRoute['source']> } }
export type DeliverySelection = { routes: LocatedDelivery[]; nextCursor: string | null; unindexed: boolean }

type InputKey = NonNullable<AgentTakeoverDeliveryResult['inputKey']>
export type AgentTakeoverDeliveryRecord = {
  sequence: number
  operationId: string
  source: SourceActions & { hostId: string; runtimeId: string; agentSessionId: string | null; run: AgentMuxRunRef | null }
  recipient: { hostId: string; runtimeId: string; agentSessionId: string; run: AgentMuxRunRef }
  inputKey: InputKey
  handoff: 'confirmed' | 'unconfirmed'
  inputStatus?: AgentTakeoverDeliveryResult['inputStatus']
  issue: string | null
}
export type AgentTakeoverDeliveryPage = Pick<AgentTakeoverQuery, 'direction' | 'subject'> & {
  owner: SpaceAuthoritySource
  records: AgentTakeoverDeliveryRecord[]
  nextCursor: string | null
  coverage: { scope: 'selected-owner'; history: 'recorded-deliveries'; unindexed: boolean }
}

const invalid = (): never => { throw new AgentMuxError('The original delivery route or receipt is unconfirmed.', 'CONTROL_PROTOCOL_ERROR') }
const nullable = (value: unknown, label: string) => value === null ? null : rpcString(value, label)
const run = (value: unknown) => rpcString(rpcRecord(value, ['runId']).runId, 'Original handoff Run')
function sourceActions(p: Record<string, unknown>, operationId: string, runId: string | null): SourceActions {
  if (p.agentSessionId === null && (runId || p.automationOperationId) || p.closeOperationId !== undefined && !runId ||
      p.closeOperationId === operationId || p.automationOperationId === operationId ||
      p.closeOperationId !== undefined && p.closeOperationId === p.automationOperationId) return invalid()
  return {
    ...(p.closeOperationId === undefined ? {} : { closeOperationId: rpcString(p.closeOperationId, 'Original Stop') }),
    ...(p.automationOperationId === undefined ? {} : { automationOperationId: rpcString(p.automationOperationId, 'Original transfer') })
  }
}

export function parseAgentTakeoverRoute(value: unknown): AgentTakeoverRoute {
  const p = rpcRecord(value, ['operationId', 'requestDigest', 'sourceRuntimeId', 'recipientRuntimeId', 'promptDigest', 'source', 'recipient'])
  const digest = (value: unknown) => {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value))
      throw new AgentMuxError('The original handoff digest cannot be verified.', 'CONTROL_PROTOCOL_ERROR')
    return value
  }
  const route = {
    operationId: rpcString(p.operationId, 'Original delivery'),
    requestDigest: digest(p.requestDigest),
    sourceRuntimeId: rpcString(p.sourceRuntimeId, 'Original source Runtime'),
    recipientRuntimeId: rpcString(p.recipientRuntimeId, 'Original receiving Runtime'),
    promptDigest: digest(p.promptDigest)
  }
  if (p.source === undefined && p.recipient === undefined) return route
  const from = rpcRecord(p.source, ['hostId', 'agentSessionId', 'runId', 'closeOperationId', 'automationOperationId'])
  const to = rpcRecord(p.recipient, ['hostId', 'agentSessionId', 'runId', 'inputEpoch', 'terminalEligible'])
  const runId = nullable(from.runId, 'Original source Run')
  if (typeof to.terminalEligible !== 'boolean' ||
      route.sourceRuntimeId === route.recipientRuntimeId && from.agentSessionId === to.agentSessionId) return invalid()
  return {
    ...route,
    source: { hostId: rpcString(from.hostId, 'Original source Host'), agentSessionId: nullable(from.agentSessionId, 'Original source Session'),
      runId, ...sourceActions(from, route.operationId, runId) },
    recipient: { hostId: rpcString(to.hostId, 'Recipient Host'), agentSessionId: rpcString(to.agentSessionId, 'Recipient Session'),
      runId: rpcString(to.runId, 'Recipient Run'), ...optionalInputEpoch(to.inputEpoch), terminalEligible: to.terminalEligible }
  }
}

// Bind continuation to this ingress, direction, participant and original upper bound. The cursor confers no permission.
export function deliveryCursor(query: AgentTakeoverQuery, after: number, through: number) {
  const scope = [query.expectedRuntimeId, query.direction, query.subject.runtimeId, query.subject.agentSessionId, after, through]
  return [after, through, createHash('sha256').update(JSON.stringify(scope)).digest('base64url')].join('.')
}
export function deliveryBounds(query: AgentTakeoverQuery) {
  if (query.cursor === undefined) return { after: 0, through: undefined }
  const [after, through] = query.cursor.split('.').map(Number)
  if (!after || !through || !Number.isSafeInteger(after) || !Number.isSafeInteger(through) || after < 1 || after >= through ||
      deliveryCursor(query, after, through) !== query.cursor)
    throw new AgentMuxError('This cursor does not identify the original handoff participant and direction.', 'INVALID_CONTROL_REQUEST')
  return { after, through }
}

export function parseAgentTakeoverDeliveryPage(value: unknown, query: AgentTakeoverQuery): AgentTakeoverDeliveryPage {
  const p = rpcRecord(value, ['owner', 'direction', 'subject', 'records', 'nextCursor', 'coverage'], 'CONTROL_PROTOCOL_ERROR')
  const owner = rpcRecord(p.owner, ['runtimeId', 'ownerInstanceId'])
  const coverage = rpcRecord(p.coverage, ['scope', 'history', 'unindexed'])
  const limit = query.limit ?? 50
  if (owner.runtimeId !== query.expectedRuntimeId || p.direction !== query.direction || !isDeepStrictEqual(p.subject, query.subject) ||
      coverage.scope !== 'selected-owner' || coverage.history !== 'recorded-deliveries' || typeof coverage.unindexed !== 'boolean' ||
      !Array.isArray(p.records) || p.records.length > limit) return invalid()
  const { after, through } = deliveryBounds(query)
  let previous = after
  const operations = new Set<string>()
  const records = p.records.map((value): AgentTakeoverDeliveryRecord => {
    const row = rpcRecord(value, ['sequence', 'operationId', 'source', 'recipient', 'inputKey', 'handoff', 'inputStatus', 'issue'])
    const from = rpcRecord(row.source, ['hostId', 'runtimeId', 'agentSessionId', 'run', 'closeOperationId', 'automationOperationId'])
    const to = rpcRecord(row.recipient, ['hostId', 'runtimeId', 'agentSessionId', 'run'])
    const operationId = rpcString(row.operationId, 'Original handoff')
    const participant = query.direction === 'incoming' ? to : from
    const sequence = row.sequence
    if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence <= previous || through !== undefined && sequence > through ||
        operations.has(operationId) || participant.runtimeId !== query.subject.runtimeId || participant.agentSessionId !== query.subject.agentSessionId ||
        from.runtimeId === to.runtimeId && from.agentSessionId === to.agentSessionId) return invalid()
    previous = sequence
    operations.add(operationId)
    const recipient = { hostId: rpcString(to.hostId, 'Recipient Host'), runtimeId: rpcString(to.runtimeId, 'Recipient Runtime'),
      agentSessionId: rpcString(to.agentSessionId, 'Recipient Session'), run: { runId: run(to.run) } }
    const key = validateAgentPromptInputKey(row.inputKey)
    const status = row.inputStatus
    if (key.kind !== 'prompt' || key.agentSessionId !== recipient.agentSessionId || key.expectedRun.runId !== recipient.run.runId ||
        key.submissionId !== operationId || key.attemptId !== undefined || !isDeepStrictEqual(row.inputKey, key) ||
        row.handoff !== 'confirmed' && row.handoff !== 'unconfirmed' ||
        !matchesTakeoverInputStatus(row.handoff, status) ||
        row.handoff === 'confirmed' && row.issue !== null ||
        row.handoff === 'unconfirmed' && row.issue === null) return invalid()
    const sourceRun = from.run === null ? null : { runId: run(from.run) }
    return { sequence, operationId, source: { hostId: rpcString(from.hostId, 'Original source Host'), runtimeId: rpcString(from.runtimeId, 'Original source Runtime'),
      agentSessionId: nullable(from.agentSessionId, 'Original source Session'), run: sourceRun, ...sourceActions(from, operationId, sourceRun?.runId ?? null) },
      recipient, inputKey: key, handoff: row.handoff, ...(status === undefined ? {} : { inputStatus: status }), issue: nullable(row.issue, 'Handoff observation') }
  })
  const nextCursor = nullable(p.nextCursor, 'Handoff cursor')
  if (nextCursor !== null) {
    const next = deliveryBounds({ ...query, cursor: nextCursor })
    if (records.length !== limit || next.after !== previous || through !== undefined && next.through !== through) return invalid()
  }
  return { owner: { runtimeId: query.expectedRuntimeId, ownerInstanceId: rpcString(owner.ownerInstanceId, 'Original ingress instance') },
    direction: query.direction, subject: query.subject, records, nextCursor,
    coverage: { scope: 'selected-owner', history: 'recorded-deliveries', unindexed: coverage.unindexed } }
}
