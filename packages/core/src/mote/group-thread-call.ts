import { createHash } from 'node:crypto'
import { validateAgentPromptInputKey, type AgentPromptInputKey } from '../agent-prompt-condition.js'
import { AgentMuxError } from '../errors.js'
import { parseHostRouteIdentity, type HostRouteIdentity } from '../host-route.js'
import { rpcRecord, rpcString } from '../rpc-data.js'
import { parseMoteGroupMemberPin, type MoteGroupMemberPin } from './group-member-origin.js'
import { parseMoteGroupParams, type MoteGroupParamsMap, type MoteGroupResultMap } from './group.js'

export const MOTE_GROUP_THREAD_CALL = 'space.mote.group.thread.call'
export type MoteGroupThreadMethod = 'space.mote.group.inspect' | 'space.mote.group.reply' | 'space.mote.group.members.leave'
export const isMoteGroupThreadMethod = (method: unknown): method is MoteGroupThreadMethod =>
  method === 'space.mote.group.inspect' || method === 'space.mote.group.reply' || method === 'space.mote.group.members.leave'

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
export type MoteGroupThreadRequest = { [M in MoteGroupThreadMethod]: { method: M; params: MoteGroupParamsMap[M] } }[MoteGroupThreadMethod]
export type MoteGroupThreadProof = MoteGroupRemoteActorProof & {
  schema: 'agentmux.mote-group-thread-call.v1'
  purpose: 'mote-group-thread-call'
  target: HostRouteIdentity
  agentSessionId: string
  runId: string
  method: MoteGroupThreadMethod
  requestDigest: string
  signature: string
}
export type MoteGroupThreadCall = { proof: MoteGroupThreadProof; request: MoteGroupThreadRequest }
export type MoteGroupThreadResult = MoteGroupResultMap[MoteGroupThreadMethod]

export function parseMoteGroupThreadRequest(method: unknown, params: unknown): MoteGroupThreadRequest {
  if (method === 'space.mote.group.inspect') {
    const input = parseMoteGroupParams(method, params)
    if (input.sourceMote !== undefined) throw new AgentMuxError('A Group Thread cannot act as a Mote Main.', 'CONTROL_PERMISSION_DENIED')
    return { method, params: input }
  }
  if (method === 'space.mote.group.reply') return { method, params: parseMoteGroupParams(method, params) }
  if (method === 'space.mote.group.members.leave') return { method, params: parseMoteGroupParams(method, params) }
  throw new AgentMuxError('This proof names an unsupported Group Thread operation.', 'CONTROL_PERMISSION_DENIED')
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
  if (p.schema !== 'agentmux.mote-group-thread-call.v1' || p.purpose !== 'mote-group-thread-call' || !isMoteGroupThreadMethod(p.method) ||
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
