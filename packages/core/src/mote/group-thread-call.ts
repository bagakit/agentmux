import { createHash } from 'node:crypto'
import { validateAgentPromptInputKey, type AgentPromptInputKey } from '../agent-prompt-condition.js'
import { AgentMuxError } from '../errors.js'
import { parseHostRouteIdentity, type HostRouteIdentity } from '../host-route.js'
import { rpcRecord, rpcString } from '../rpc-data.js'
import { parseMoteGroupMemberPin, type MoteGroupMemberPin } from './group-member-origin.js'
import { parseMoteGroupParams, parseMoteGroupResult, type MoteGroupParamsMap, type MoteGroupResultMap } from './group.js'
import type { AgentMuxRunRef } from '../types.js'

export const MOTE_GROUP_THREAD_CALL = 'space.mote.group.thread.call'
export const MOTE_GROUP_THREAD_DISCUSSION_CLAIM = 'space.mote.group.thread.discussion.claim'
export type MoteGroupThreadMethod = 'space.mote.group.inspect' | 'space.mote.group.progress' | 'space.mote.group.reply' | 'space.mote.group.members.leave'
export const isMoteGroupThreadMethod = (method: unknown): method is MoteGroupThreadMethod =>
  method === 'space.mote.group.inspect' || method === 'space.mote.group.progress' ||
  method === 'space.mote.group.reply' || method === 'space.mote.group.members.leave'

type PromptKey = Extract<AgentPromptInputKey, { kind: 'prompt' }>
export type MoteGroupThreadBinding = {
  member: MoteGroupMemberPin
  groupAuthority: HostRouteIdentity
}
export type MoteGroupReplyInputReceipt = { key: PromptKey; contentDigest: string }
export type MoteGroupRemoteActorProof = {
  member: MoteGroupMemberPin
  source: HostRouteIdentity
  inputReceipt?: MoteGroupReplyInputReceipt
}
export type MoteGroupThreadDiscussionClaim = { groupId: string; messageId: string; recipientMoteId: string; operationId: string; bodyDigest: string }
export type MoteGroupThreadDiscussionPlan = {
  admitNew: boolean
  messageId: string
  operationId: string
  threadId: string
  sourceMessageId: string
  senderMoteId: string
  recipientMoteId: string
  recipient: { agentSessionId: string; authority: HostRouteIdentity; expectedRun: AgentMuxRunRef; inputEpoch?: string }
}
export type MoteGroupThreadRequest = { [M in MoteGroupThreadMethod]: { method: M; params: MoteGroupParamsMap[M] } }[MoteGroupThreadMethod]
  | { method: typeof MOTE_GROUP_THREAD_DISCUSSION_CLAIM; params: MoteGroupThreadDiscussionClaim }
export type MoteGroupThreadProof = MoteGroupRemoteActorProof & {
  schema: 'agentmux.mote-group-thread-call.v1'
  purpose: 'mote-group-thread-call'
  target: HostRouteIdentity
  agentSessionId: string
  runId: string
  method: MoteGroupThreadRequest['method']
  requestDigest: string
  signature: string
}
export type MoteGroupThreadCall = { proof: MoteGroupThreadProof; request: MoteGroupThreadRequest }
export type MoteGroupThreadResult = MoteGroupResultMap[MoteGroupThreadMethod] | MoteGroupThreadDiscussionPlan

export function parseMoteGroupThreadResult(request: MoteGroupThreadRequest, value: unknown): MoteGroupThreadResult {
  return request.method === MOTE_GROUP_THREAD_DISCUSSION_CLAIM ? parseMoteGroupThreadDiscussionPlan(value, request.params)
    : parseMoteGroupResult(request.method, value, request.params)
}

function parseThreadRead<M extends 'space.mote.group.inspect' | 'space.mote.group.progress'>(method: M, params: unknown) {
  const input = parseMoteGroupParams(method, params)
  if (input.sourceMote !== undefined) throw new AgentMuxError('A Group Thread cannot act as a Mote Main.', 'CONTROL_PERMISSION_DENIED')
  return input
}

export function parseMoteGroupThreadRequest(method: unknown, params: unknown): MoteGroupThreadRequest {
  if (method === 'space.mote.group.inspect') return { method, params: parseThreadRead(method, params) }
  if (method === 'space.mote.group.progress') return { method, params: parseThreadRead(method, params) }
  if (method === 'space.mote.group.reply') return { method, params: parseMoteGroupParams(method, params) }
  if (method === 'space.mote.group.members.leave') return { method, params: parseMoteGroupParams(method, params) }
  if (method === MOTE_GROUP_THREAD_DISCUSSION_CLAIM) {
    const p = rpcRecord(params, ['groupId', 'messageId', 'recipientMoteId', 'operationId', 'bodyDigest'])
    return { method, params: { groupId: rpcString(p.groupId, 'Original Group'), messageId: rpcString(p.messageId, 'Public Group message'),
      recipientMoteId: rpcString(p.recipientMoteId, 'Original Group peer'), operationId: rpcString(p.operationId, 'Discussion operation'),
      bodyDigest: digest(p.bodyDigest) } }
  }
  throw new AgentMuxError('This proof names an unsupported Group Thread operation.', 'CONTROL_PERMISSION_DENIED')
}

export function parseMoteGroupThreadDiscussionPlan(value: unknown, claim: MoteGroupThreadDiscussionClaim): MoteGroupThreadDiscussionPlan {
  const p = rpcRecord(value, ['admitNew', 'messageId', 'operationId', 'threadId', 'sourceMessageId', 'senderMoteId', 'recipientMoteId', 'recipient'])
  const target = rpcRecord(p.recipient, ['agentSessionId', 'authority', 'expectedRun', 'inputEpoch'])
  const run = rpcRecord(target.expectedRun, ['runId'])
  if (typeof p.admitNew !== 'boolean' || p.sourceMessageId !== claim.messageId || p.recipientMoteId !== claim.recipientMoteId) return invalid()
  return { admitNew: p.admitNew, messageId: rpcString(p.messageId, 'Original A2A message'), operationId: rpcString(p.operationId, 'Original A2A operation'),
    threadId: rpcString(p.threadId, 'Original A2A Thread'), sourceMessageId: claim.messageId,
    senderMoteId: rpcString(p.senderMoteId, 'Original Group sender'), recipientMoteId: claim.recipientMoteId,
    recipient: { agentSessionId: rpcString(target.agentSessionId, 'Original peer Session'), authority: parseHostRouteIdentity(target.authority),
      expectedRun: { runId: rpcString(run.runId, 'Original peer Run') },
      ...(target.inputEpoch === undefined ? {} : { inputEpoch: rpcString(target.inputEpoch, 'Original peer input epoch') }) } }
}

export function moteGroupDiscussionBodyDigest(body: string): string {
  return createHash('sha256').update(body).digest('hex')
}

export function moteGroupReplyInputDigest(body: string, note: string): string {
  return createHash('sha256').update(JSON.stringify([body, note])).digest('hex')
}

function invalid(): never {
  throw new AgentMuxError('The original Group Thread operation proof is invalid.', 'MOTE_GROUP_THREAD_AUTHORITY_INVALID')
}

function digest(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) return invalid()
  return value
}

export function parseMoteGroupThreadProof(value: unknown): MoteGroupThreadProof {
  const fields = ['schema', 'purpose', 'source', 'target', 'member', 'agentSessionId', 'runId', 'method', 'requestDigest', 'inputReceipt', 'signature']
  const p = rpcRecord(value, fields)
  if (p.schema !== 'agentmux.mote-group-thread-call.v1' || p.purpose !== 'mote-group-thread-call' ||
      !isMoteGroupThreadMethod(p.method) && p.method !== MOTE_GROUP_THREAD_DISCUSSION_CLAIM ||
      typeof p.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/u.test(p.signature)) return invalid()
  const source = parseHostRouteIdentity(p.source), target = parseHostRouteIdentity(p.target)
  const member = parseMoteGroupMemberPin(p.member)
  const agentSessionId = rpcString(p.agentSessionId, 'Original Group Thread Session')
  if (source.runtimeId !== member.mote.runtimeId || target.runtimeId !== member.group.runtimeId || source.runtimeId === target.runtimeId) return invalid()
  let inputReceipt: MoteGroupReplyInputReceipt | undefined
  if (p.inputReceipt !== undefined) {
    const receipt = rpcRecord(p.inputReceipt, ['key', 'contentDigest'])
    const key = validateAgentPromptInputKey(receipt.key)
    if (p.method !== 'space.mote.group.reply' || key.kind !== 'prompt' || key.attemptId !== undefined || key.agentSessionId !== agentSessionId) return invalid()
    inputReceipt = { key, contentDigest: digest(receipt.contentDigest) }
  }
  return { schema: p.schema, purpose: p.purpose, source, target, member, agentSessionId, runId: rpcString(p.runId, 'Original Group Thread Run'),
    method: p.method, requestDigest: digest(p.requestDigest), ...(inputReceipt ? { inputReceipt } : {}), signature: p.signature }
}
