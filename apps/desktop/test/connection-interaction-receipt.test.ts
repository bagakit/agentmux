import { expect, it } from 'vitest'
import { normalizeInteractionOperationReceipt } from '../../../packages/core/src/agent-session-codec.js'
import { readConnectionDiagnosis } from '../../../packages/core/src/connection-diagnosis.js'
import { parseConnectionDiagnosis } from '../../../packages/core/src/connection-diagnosis-codec.js'
import { agentInteractionIntentDigest } from '../../../packages/core/src/external-author.js'
import { parseIngressResult } from '../../../packages/core/src/ingress-codec.js'
import { connectorIntakeExplanation } from '../src/renderer/src/lib/connector-diagnosis-explanation'

it('reads a native permission write through ingress and group diagnosis without claiming Agent acceptance', async () => {
  const target = { executionHostId: 'host', agentSessionId: 'agent', bindingId: 'binding', bindingRevision: 1 }
  const application = { domain: 'example.org', appId: 'app' }
  const audience = { application, externalConversationId: 'room', connectionId: 'connection' }
  const action = { actor: { application, idType: 'member', userId: 'private-member' }, actionRef: 'private-action',
    sourceMessageId: 'private-message', externalConversationId: audience.externalConversationId, connectionId: audience.connectionId }
  const author = { ...action, kind: 'external-action', bindingId: target.bindingId, bindingRevision: 1, grantId: 'private-grant', grantRevision: 1 }
  const run = { runId: 'original' }, agentSessionId = target.agentSessionId, operationId = 'answer'
  const request = { id: 'request', agentSessionId, kind: 'permission', title: 'private-title',
    options: [{ id: 'accept', kind: 'allow-once', label: 'Allow once' }], evidence: { source: 'native-rpc', run,
      observedAt: 1, nativeProtocolId: 'protocol', nativeActorId: 'private-actor', nativeSessionId: 'private-session' } }
  const original = { agentSessionId, operationId, run, expectedRequest: request, externalAction: author,
    response: { kind: 'permission', requestId: request.id, decision: { outcome: 'selected', optionId: 'accept' } },
    delivery: 'native-rpc-written', nativeAdoption: 'unknown' }
  const normalized = normalizeInteractionOperationReceipt(original)
  const { delivery, nativeAdoption } = normalized
  expect(() => normalizeInteractionOperationReceipt({ ...original, delivery: 'acp-acknowledged' }))
    .toThrow(expect.objectContaining({ code: 'INVALID_AGENT_SESSION_STORE' }))

  const ingress = { kind: 'action', state: 'claimed', ingressId: 'event', eventId: 'event', application, ...action,
    input: { author, hostId: target.executionHostId, agentSessionId, expectedRun: run, operationId, intentDigest: agentInteractionIntentDigest({ ...normalized, expectedRun: run }) } }
  const receipt = { agentSessionId, operationId, run, delivery, nativeAdoption }
  const inspect = (interactionReceipt: unknown) => parseIngressResult('connection.ingress.inspect',
    { ingress, inputReceipt: null, observation: 'observed', interactionReceipt }, { ingressId: ingress.ingressId })
  const inspection = inspect(receipt)
  expect(inspection.interactionReceipt).toEqual(receipt)
  for (const invalid of [{ run: { runId: 'another' } }, { nativeAdoption: 'accepted' }, { delivery: 'invalid' }, { delivery: [delivery] }])
    expect(() => inspect({ ...receipt, ...invalid })).toThrow(expect.objectContaining({ code: 'INVALID_CONNECTION_INGRESS' }))

  const binding = { ...target, ...audience, revision: 1, state: 'active',
    scope: { input: 'all-messages', publication: 'future-shared-conversation' } }
  const owner = {
    bindings: { inspect: async () => ({ binding, grants: [] }) },
    ingress: { listAudience: async () => ({ ingresses: [inspection.ingress], nextBeforeIngressId: null }), inspect: async () => inspection }
  } as unknown as Parameters<typeof readConnectionDiagnosis>[0]
  const diagnosis = parseConnectionDiagnosis(await readConnectionDiagnosis(owner, target), target)
  const row = diagnosis.groups.value!.items[0]!.incoming.value!.rows[0]!
  expect(row).toMatchObject({ inputOperationId: operationId, coreStatus: 'native-rpc-written', nativeAdoption: 'unknown', coreObservation: 'observed' })
  expect(JSON.stringify(diagnosis)).not.toContain('private-')
  expect(connectorIntakeExplanation(row)).toEqual({ title: 'Response written to Provider RPC', detail: 'Agent acceptance is not yet confirmed.' })

  const message = { ...row, ingressId: 'message', inputOperationId: 'send', kind: 'message' as const, nativeAdoption: null }
  const decode = (rows: unknown[]) => {
    const wire = structuredClone(diagnosis)
    Object.assign(wire.groups.value!.items[0]!.incoming.value!, { rows })
    return parseConnectionDiagnosis(wire, target).groups.value!.items[0]!.incoming.value!.rows
  }
  const mixed = [row, { ...message, coreStatus: 'unknown' as const },
    { ...message, ingressId: 'accepted', inputOperationId: 'send2', coreStatus: 'admitted' as const },
    { ...row, ingressId: 'unreadable', inputOperationId: 'answer2', coreObservation: 'unavailable' as const, coreStatus: null, nativeAdoption: null }]
  expect(decode(mixed)).toEqual(mixed)
  for (const invalid of [{ ...row, coreStatus: 'admitted' }, message, { ...row, nativeAdoption: 'accepted' }])
    expect(() => decode([invalid])).toThrow(expect.objectContaining({ code: 'INVALID_CONNECTION_DIAGNOSIS' }))
})
