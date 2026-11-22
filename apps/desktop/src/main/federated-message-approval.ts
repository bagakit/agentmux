import { isDeepStrictEqual } from 'node:util'
import { AgentMuxError, type AgentMuxRpcCallContext, type AgentMuxRpcMethod, type AgentMuxRpcParams, type AgentMuxRpcResult } from '@agentmux/core'
import type { HostConfig, OriginalOutboxApproval, SessionHistoryReference } from '../shared/contracts.js'

type Ports = {
  hosts(): readonly HostConfig[]
  call<M extends AgentMuxRpcMethod>(hostId: string, method: M, params: AgentMuxRpcParams<M>, context: AgentMuxRpcCallContext): Promise<AgentMuxRpcResult<M>>
  record(hostId: string, source: { runtimeId: string; fingerprint: string }, receipt: NonNullable<AgentMuxRpcResult<'message.federation.approve'>['recipientInbox']>): Promise<unknown>
  confirm(review: { host: string; sender: string; recipient: string; sourceFingerprint: string; targetFingerprint: string }): Promise<boolean>
}

export async function approveOriginalOutbox(reference: SessionHistoryReference, original: OriginalOutboxApproval, ports: Ports) {
  const { messageId, operationId } = original
  const context = { transport: 'unix' as const }
  const candidate = await ports.call(reference.hostId, 'message.federation.outbox', { messageId, operationId }, context)
  const { envelope, provenance } = candidate.packet
  if (envelope.senderSessionId !== reference.agentSessionId || envelope.messageId !== messageId || envelope.operationId !== operationId ||
      !isDeepStrictEqual(provenance, original.provenance))
    throw new AgentMuxError('The original outbox does not belong to this Agent and operation.', 'MESSAGE_PARTICIPANT_MISMATCH')

  const hosts = ports.hosts().filter(host => host.kind === 'ssh' && host.runtimeId === provenance.target.runtimeId)
  const host = hosts.length === 1 ? hosts[0] : undefined
  if (!host) throw new AgentMuxError('The receiving Runtime needs one saved connection before this original message can be reviewed.', 'CONTROL_UNAVAILABLE')
  const { owner } = await ports.call(host.id, 'runtime.owner.identity', {}, context)
  if (owner.runtimeId !== provenance.target.runtimeId)
    throw new AgentMuxError('The saved connection reports a different Runtime. The original message is retained.', 'AGENT_MESSAGE_TARGET_MISMATCH')
  const confirmed = await ports.confirm({ host: host.label, sender: provenance.source.agentSessionId,
    recipient: provenance.target.agentSessionId, sourceFingerprint: provenance.sourceKeyFingerprint,
    targetFingerprint: provenance.targetKeyFingerprint })
  if (!confirmed) return { status: 'cancelled' as const }

  const receipt = await ports.call(host.id, 'message.federation.approve', candidate,
    { ...context, runtimeFence: { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId } })
  if (!receipt.recipientInbox)
    throw new AgentMuxError('Inbox approval has no signed receipt. Check the same original message.', 'CONTROL_UNAVAILABLE')
  await ports.record(reference.hostId, { runtimeId: provenance.source.runtimeId, fingerprint: provenance.sourceKeyFingerprint }, receipt.recipientInbox)
  return { status: 'saved' as const }
}
