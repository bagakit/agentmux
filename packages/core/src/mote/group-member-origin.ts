import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { MOTE_GROUP_MAX_BODY_LENGTH, type MoteGroupDiscussion, type MoteGroupRemoteThread } from './group.js'
import { AgentMuxError } from '../errors.js'
import { rpcRecord, rpcString } from '../rpc-data.js'
import { parseSpaceAuthorityRef, type SpaceAuthorityRef } from '../space-reference.js'
import { validateAgentPromptInputKey, type AgentPromptInputKey } from '../agent-prompt-condition.js'
import { validateAgentInputWaitRef, type AgentInputSubmissionReceipt, type AgentInputWaitRef } from '../agent-input-wait.js'
import type { AgentMuxRunRef } from '../types.js'

export const MOTE_GROUP_MEMBER_ORIGIN = 'space.mote.group.member.origin'
const digestTuple = (value: unknown[]): string => bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))))

/** The original Group owner supplies the membership generation. The target Base owns its Thread and Run. */
export type MoteGroupMemberPin = {
  group: { runtimeId: string; groupId: string }
  mote: SpaceAuthorityRef
  generation: string
}
export function moteGroupLinkedThreadIdentity({ group, mote }: MoteGroupMemberPin): { agentSessionId: string; createOperationId: string } {
  const digest = digestTuple([group.runtimeId, group.groupId, mote.spaceId])
  return { agentSessionId: `mote-group-agent-${digest}`, createOperationId: `mote-group-create-${digest}` }
}
export type MoteGroupInputClaim = { source: { kind: 'message'; id: string } | { kind: 'invitation' }; digest: string }
export type MoteGroupRoutedInput = { key: InputKey; body: string; note: string; inputEpoch?: string; authorHuman?: boolean }
export function groupRoutedInputDigest(input: MoteGroupRoutedInput): string {
  return digestTuple([input.key.agentSessionId, input.key.expectedRun.runId, input.key.submissionId,
    input.body, input.note, input.inputEpoch ?? null, input.authorHuman ?? null])
}
type InputKey = Extract<AgentPromptInputKey, { kind: 'prompt' }>
export type MoteGroupDiscussionOriginRef = {
  messageId: string; operationId: string; threadId: string; sourceMessageId: string
  senderMoteId: string; recipientMoteId: string; sender: MoteGroupRemoteThread; recipient: MoteGroupRemoteThread
  recipientRunId: string; recipientKeyFingerprint: string; bodyDigest: string
}
export type MoteGroupMemberOriginAction =
  | { action: 'resolve' | 'prepare' | 'session' }
  | { action: 'inspect-discussion'; discussion: MoteGroupDiscussionOriginRef }
  | { action: 'inspect-input'; key: InputKey; claim: MoteGroupInputClaim }
  | ({ action: 'submit-input'; claim: MoteGroupInputClaim } & MoteGroupRoutedInput)
  | { action: 'rejoin-input'; ref: AgentInputWaitRef; claim: MoteGroupInputClaim; scope?: 'wake-only' }
export type MoteGroupMemberOriginParams = { member: MoteGroupMemberPin } & MoteGroupMemberOriginAction
export type MoteGroupMemberOriginResult =
  | { kind: 'mote'; name: string; reference: SpaceAuthorityRef }
  | { kind: 'thread'; agentSessionId: string; run: AgentMuxRunRef; inputEpoch?: string }
  | { kind: 'input'; receipt: AgentInputSubmissionReceipt | null }
  | { kind: 'discussion'; state: Extract<MoteGroupDiscussion['state'], 'queued' | 'unconfirmed'> }

export function parseMoteGroupMemberPin(value: unknown): MoteGroupMemberPin {
  const entry = rpcRecord(value, ['group', 'mote', 'generation'])
  const group = rpcRecord(entry.group, ['runtimeId', 'groupId'])
  return {
    group: { runtimeId: rpcString(group.runtimeId, 'Original Group Runtime'), groupId: rpcString(group.groupId, 'Original Group') },
    mote: parseSpaceAuthorityRef(entry.mote),
    generation: rpcString(entry.generation, 'Original Group member generation')
  }
}

function promptKey(value: unknown): InputKey {
  const key = validateAgentPromptInputKey(value)
  if (key.kind !== 'prompt' || key.attemptId !== undefined)
    throw new AgentMuxError('A Group member input needs its original prompt operation.', 'INVALID_CONTROL_REQUEST')
  return key
}

function inputClaim(value: unknown): MoteGroupInputClaim {
  const entry = rpcRecord(value, ['source', 'digest'])
  const source = rpcRecord(entry.source)
  if (typeof entry.digest !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.digest))
    throw new AgentMuxError('The original Group input claim needs its frozen digest.', 'INVALID_CONTROL_REQUEST')
  if (source.kind === 'message') {
    const message = rpcRecord(entry.source, ['kind', 'id'])
    return { source: { kind: 'message', id: rpcString(message.id, 'Original Group message') }, digest: entry.digest }
  }
  if (source.kind === 'invitation') {
    rpcRecord(entry.source, ['kind'])
    return { source: { kind: 'invitation' }, digest: entry.digest }
  }
  throw new AgentMuxError('The original Group input claim has no source.', 'INVALID_CONTROL_REQUEST')
}

export function parseMoteGroupMemberOrigin(value: unknown): MoteGroupMemberOriginParams {
  const { action } = rpcRecord(value)
  if (action === 'resolve' || action === 'prepare' || action === 'session') {
    const entry = rpcRecord(value, ['member', 'action'])
    return { member: parseMoteGroupMemberPin(entry.member), action }
  }
  if (action === 'inspect-discussion') {
    const entry = rpcRecord(value, ['member', 'action', 'discussion'])
    const d = rpcRecord(entry.discussion, ['messageId', 'operationId', 'threadId', 'sourceMessageId', 'senderMoteId', 'recipientMoteId', 'sender', 'recipient',
      'recipientRunId', 'recipientKeyFingerprint', 'bodyDigest'])
    const thread = (value: unknown): MoteGroupRemoteThread => {
      const party = rpcRecord(value, ['runtimeId', 'agentSessionId'])
      return { runtimeId: rpcString(party.runtimeId, 'Original discussion Runtime'), agentSessionId: rpcString(party.agentSessionId, 'Original discussion Session') }
    }
    if (typeof d.bodyDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(d.bodyDigest) ||
        typeof d.recipientKeyFingerprint !== 'string' || !/^[a-f0-9]{64}$/u.test(d.recipientKeyFingerprint))
      throw new AgentMuxError('The original discussion needs its body digest and exact peer key.', 'INVALID_CONTROL_REQUEST')
    return { member: parseMoteGroupMemberPin(entry.member), action, discussion: {
      messageId: rpcString(d.messageId, 'Original A2A message'), operationId: rpcString(d.operationId, 'Original A2A operation'),
      threadId: rpcString(d.threadId, 'Original A2A Thread'), sourceMessageId: rpcString(d.sourceMessageId, 'Public Group message'),
      senderMoteId: rpcString(d.senderMoteId, 'Original Group sender'), recipientMoteId: rpcString(d.recipientMoteId, 'Original Group peer'),
      sender: thread(d.sender), recipient: thread(d.recipient),
      recipientRunId: rpcString(d.recipientRunId, 'Original peer Run'), recipientKeyFingerprint: d.recipientKeyFingerprint, bodyDigest: d.bodyDigest
    } }
  }
  if (action === 'inspect-input') {
    const entry = rpcRecord(value, ['member', 'action', 'key', 'claim'])
    return { member: parseMoteGroupMemberPin(entry.member), action, key: promptKey(entry.key), claim: inputClaim(entry.claim) }
  }
  if (action === 'rejoin-input') {
    const entry = rpcRecord(value, ['member', 'action', 'ref', 'claim', 'scope'])
    const ref = validateAgentInputWaitRef(entry.ref)
    promptKey(ref.key)
    if (entry.scope !== undefined && entry.scope !== 'wake-only') throw new AgentMuxError('Invalid Group input continuation scope.', 'INVALID_CONTROL_REQUEST')
    return { member: parseMoteGroupMemberPin(entry.member), action, ref, claim: inputClaim(entry.claim), ...(entry.scope ? { scope: entry.scope } : {}) }
  }
  if (action === 'submit-input') {
    const entry = rpcRecord(value, ['member', 'action', 'key', 'claim', 'body', 'note', 'inputEpoch', 'authorHuman'])
    if (typeof entry.body !== 'string' || entry.body.length > MOTE_GROUP_MAX_BODY_LENGTH || entry.body.includes('\0') || typeof entry.note !== 'string' ||
        entry.note.length > 6 * MOTE_GROUP_MAX_BODY_LENGTH + 16_384 || entry.note.includes('\0') || !entry.note || (entry.authorHuman !== undefined && typeof entry.authorHuman !== 'boolean'))
      throw new AgentMuxError('A Group member input needs its original text and protocol context.', 'INVALID_CONTROL_REQUEST')
    return { member: parseMoteGroupMemberPin(entry.member), action, key: promptKey(entry.key), claim: inputClaim(entry.claim), body: entry.body, note: entry.note,
      ...(entry.inputEpoch === undefined ? {} : { inputEpoch: rpcString(entry.inputEpoch, 'Original input epoch') }),
      ...(entry.authorHuman === undefined ? {} : { authorHuman: entry.authorHuman }) }
  }
  throw new AgentMuxError('Unsupported operation at the original Group member Base.', 'INVALID_CONTROL_REQUEST')
}
