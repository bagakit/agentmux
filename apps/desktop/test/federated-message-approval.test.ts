import { expect, it, vi } from 'vitest'
import { approveOriginalOutbox } from '../src/main/federated-message-approval'

const reference = { hostId: 'sender-host', agentSessionId: 'sender' }
const envelope = { senderSessionId: 'sender', messageId: 'original-message', operationId: 'original-operation' }
const provenance = {
  schema: 'agentmux.agent-message-admission.v1' as const, purpose: 'agent-message' as const,
  source: { runtimeId: 'sender-runtime', agentSessionId: 'sender', runId: 'sender-run' },
  target: { runtimeId: 'recipient-runtime', agentSessionId: 'recipient', runId: 'recipient-run' },
  sourceKeyFingerprint: 'source-fingerprint',
  targetKeyFingerprint: 'target-fingerprint',
  intentDigest: 'original-intent',
  signature: 'original-signature'
}
const candidate = { packet: { envelope, provenance }, packetDigest: 'original-digest' }
const owner = { runtimeId: 'recipient-runtime', ownerInstanceId: 'recipient-instance' }
const host = { id: 'recipient-host', label: 'Recipient', runtimeId: owner.runtimeId, kind: 'ssh' as const, hostname: 'recipient.invalid' }
const recipientInbox = { messageId: envelope.messageId, operationId: envelope.operationId }

function fixture() {
  const call = vi.fn(async (_host: string, method: string) => {
    if (method === 'message.federation.outbox') return candidate
    if (method === 'runtime.owner.identity') return { owner }
    if (method === 'message.federation.approve') return { recipientInbox }
    throw new Error('Unexpected RPC')
  })
  const confirm = vi.fn(async () => true)
  const record = vi.fn(async () => {})
  const hosts = vi.fn(() => [host])
  const approve = (expected = provenance) => approveOriginalOutbox(reference, { messageId: envelope.messageId, operationId: envelope.operationId, provenance: expected },
    { call: call as unknown as Parameters<typeof approveOriginalOutbox>[2]['call'], confirm, record, hosts })
  return { approve, call, confirm, record, hosts }
}

it('reviews the exact target before forwarding the original one-time approval and recording its receipt', async () => {
  const f = fixture()
  expect(await f.approve()).toEqual({ status: 'saved' })
  expect(f.confirm).toHaveBeenCalledExactlyOnceWith({ host: 'Recipient', sender: 'sender', recipient: 'recipient',
    sourceFingerprint: 'source-fingerprint', targetFingerprint: 'target-fingerprint' })
  expect(f.call.mock.calls).toEqual([
    ['sender-host', 'message.federation.outbox', { messageId: envelope.messageId, operationId: envelope.operationId }, { transport: 'unix' }],
    ['recipient-host', 'runtime.owner.identity', {}, { transport: 'unix' }],
    ['recipient-host', 'message.federation.approve', candidate, { transport: 'unix', runtimeFence: owner }]
  ])
  expect(f.record).toHaveBeenCalledExactlyOnceWith('sender-host', { runtimeId: 'sender-runtime', fingerprint: 'source-fingerprint' }, recipientInbox)
})

it('cancels before any approval write and keeps the original message on an owner mismatch', async () => {
  const f = fixture()
  f.confirm.mockResolvedValueOnce(false)
  expect(await f.approve()).toEqual({ status: 'cancelled' })
  expect(f.call).toHaveBeenCalledTimes(2)
  expect(f.record).not.toHaveBeenCalled()
  f.call.mockClear()
  f.confirm.mockClear()
  f.call.mockResolvedValueOnce(candidate).mockResolvedValueOnce({ owner: { ...owner, runtimeId: 'different-runtime' } })
  await expect(f.approve()).rejects.toMatchObject({ code: 'AGENT_MESSAGE_TARGET_MISMATCH' })
  expect(f.call).toHaveBeenCalledTimes(2)
  expect(f.confirm).not.toHaveBeenCalled()
  expect(f.record).not.toHaveBeenCalled()
})

it('declines another signed body behind an otherwise identical original message selector', async () => {
  const f = fixture()
  await expect(f.approve({ ...provenance, intentDigest: 'other-intent' })).rejects.toMatchObject({ code: 'MESSAGE_PARTICIPANT_MISMATCH' })
  expect(f.call).toHaveBeenCalledTimes(1)
  expect(f.confirm).not.toHaveBeenCalled()
  expect(f.record).not.toHaveBeenCalled()
})
